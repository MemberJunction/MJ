/**
 * Unit tests for PostmarkProvider core sending, credential resolution, and unsupported mailbox operations.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@memberjunction/communication-types', async () => ({
    ...(await vi.importActual<{ ParseEmailAddressList: (headerValue: string | null | undefined) => string[] }>(
        '../../../../base-types/src/AddressUtils'
    )),
    BaseCommunicationProvider: class {
        getSupportedOperations() {
            return [];
        }
    },
    resolveCredentialValue: (
        requestVal: string | undefined,
        envVal: string | undefined,
        disableFallback: boolean
    ) => {
        if (requestVal) return requestVal;
        if (!disableFallback && envVal) return envVal;
        return undefined;
    },
    validateRequiredCredentials: (
        creds: Record<string, unknown>,
        required: string[],
        provider: string
    ) => {
        for (const key of required) {
            if (!creds[key]) {
                throw new Error(`${provider}: Missing required credential: ${key}`);
            }
        }
    },
}));

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
}));

vi.mock('dotenv', () => ({
    default: { config: vi.fn() },
}));

vi.mock('../config.js', () => ({
    SERVER_TOKEN: 'env-postmark-server-token',
    ACCOUNT_TOKEN: 'env-postmark-account-token',
    MESSAGE_STREAM: undefined,
    WEBHOOK_SECRET: 'env-postmark-webhook-secret',
}));

import { PostmarkProvider } from '../PostmarkProvider.js';
import type { ProcessedMessage } from '@memberjunction/communication-types';

function createMessage(overrides: Partial<ProcessedMessage> = {}): ProcessedMessage {
    return {
        From: 'sender@example.com',
        FromName: 'Test Sender',
        To: 'recipient@example.com',
        ProcessedSubject: 'Hello Postmark',
        ProcessedBody: 'Plain text body',
        ProcessedHTMLBody: '<p>HTML body</p>',
        ...overrides,
    } as unknown as ProcessedMessage;
}

describe('PostmarkProvider', () => {
    let provider: PostmarkProvider;
    const fetchMock = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('fetch', fetchMock);
        provider = new PostmarkProvider();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('reports the exact SendGrid-peer set of supported operations', () => {
        expect(provider.getSupportedOperations()).toEqual([
            'SendSingleMessage',
            'CreateSubscription',
            'DeleteSubscription',
            'ParseNotification',
            'CreateDomainAuthentication',
            'VerifyDomainAuthentication',
            'DeleteDomainAuthentication',
        ]);
    });

    it('sends a single email with env server token and captures ProviderMessageID', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    To: 'recipient@example.com',
                    MessageID: 'pm-msg-123',
                    ErrorCode: 0,
                    Message: 'OK',
                }),
                { status: 200 }
            )
        );

        const result = await provider.SendSingleMessage(
            createMessage({
                CCRecipients: ['cc1@example.com', 'cc2@example.com'],
                BCCRecipients: ['bcc@example.com'],
            })
        );

        expect(result.Success).toBe(true);
        expect(result.Error).toBe('');
        expect(result.ProviderMessageID).toBe('pm-msg-123');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/email');
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>)['X-Postmark-Server-Token']).toBe(
            'env-postmark-server-token'
        );
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(body).toEqual({
            From: '"Test Sender" <sender@example.com>',
            To: 'recipient@example.com',
            Cc: 'cc1@example.com, cc2@example.com',
            Bcc: 'bcc@example.com',
            Subject: 'Hello Postmark',
            TextBody: 'Plain text body',
            HtmlBody: '<p>HTML body</p>',
            MessageStream: 'outbound',
        });
    });

    it('supports per-request serverToken, apiKey alias, and custom messageStream', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ MessageID: 'pm-msg-456', ErrorCode: 0, Message: 'OK' }), {
                status: 200,
            })
        );

        const result = await provider.SendSingleMessage(createMessage(), {
            apiKey: 'request-api-key',
            messageStream: 'broadcast',
        });

        expect(result.Success).toBe(true);
        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect((init.headers as Record<string, string>)['X-Postmark-Server-Token']).toBe('request-api-key');
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(body['MessageStream']).toBe('broadcast');
    });

    it('returns Success: false when Postmark rejects the email with non-2xx or non-zero ErrorCode', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    ErrorCode: 406,
                    Message: 'You tried to send to a recipient that has been marked as inactive.',
                }),
                { status: 422 }
            )
        );

        const result = await provider.SendSingleMessage(createMessage());

        expect(result.Success).toBe(false);
        expect(result.Error).toContain('422');
        expect(result.Error).toContain('406');
        expect(result.Error).toContain('inactive');
    });

    it('returns Success: false on network failure', async () => {
        fetchMock.mockRejectedValue(new Error('ECONNRESET'));

        const result = await provider.SendSingleMessage(createMessage());

        expect(result.Success).toBe(false);
        expect(result.Error).toContain('ECONNRESET');
    });

    it('throws when credentials are missing and env fallback is disabled', async () => {
        await expect(
            provider.SendSingleMessage(createMessage(), { disableEnvironmentFallback: true })
        ).rejects.toThrow(/Missing required credential: serverToken/);
    });

    it('rejects unsupported mailbox operations consistently with SendGrid', async () => {
        await expect(provider.GetMessages({ NumMessages: 10 })).rejects.toThrow(
            'PostmarkProvider does not support fetching messages'
        );
        expect(() => provider.ForwardMessage({ MessageID: '1', ToRecipients: ['a@example.com'] })).toThrow(
            'PostmarkProvider does not support forwarding messages'
        );
        expect(() => provider.ReplyToMessage({ MessageID: '1', Message: createMessage() })).toThrow(
            'PostmarkProvider does not support replying to messages'
        );
        const draftResult = await provider.CreateDraft({ Message: createMessage() });
        expect(draftResult.Success).toBe(false);
        expect(draftResult.ErrorMessage).toContain('Postmark does not support creating draft messages');
    });
});
