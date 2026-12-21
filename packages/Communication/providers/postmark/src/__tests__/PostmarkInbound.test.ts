/**
 * Unit tests for PostmarkProvider Inbound Webhook subscription management and inline JSON parsing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { drainResponseBodyMock } = vi.hoisted(() => ({
    drainResponseBodyMock: vi.fn(),
}));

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
    WEBHOOK_SECRET: undefined,
}));

vi.mock('@memberjunction/network-utils', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/network-utils');
    return {
        ...actual,
        DrainResponseBody: (...args: unknown[]) => drainResponseBodyMock(...args),
    };
});

import { PostmarkProvider } from '../PostmarkProvider.js';

describe('PostmarkProvider — Inbound Subscriptions & Parsing', () => {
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

    it('returns inline, non-expiring subscription capabilities', () => {
        expect(provider.GetSubscriptionCapabilities()).toEqual({
            MaxLifetimeMinutes: undefined,
            SupportedChangeTypes: ['created'],
            RequiresEndpointValidation: false,
            SupportsSubscriptionManagement: true,
            DeliversPayloadInline: true,
        });
    });

    it('CreateSubscription embeds Basic Auth userinfo into InboundHookUrl and fails fast if no auth is available', async () => {
        // No auth in URL, credentials, or ClientState -> fails fast before network call
        const noAuth = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'https://api.example.com/comms/inbound/postmark/cred-1',
            ChangeTypes: ['created'],
            ClientState: '',
        });
        expect(noAuth.Success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    ID: 123,
                    InboundDomain: 'inbound.example.com',
                    InboundHookUrl: 'https://postmark:test-client-state@api.example.com/comms/inbound/postmark/cred-1',
                }),
                { status: 200 }
            )
        );

        const res = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'https://api.example.com/comms/inbound/postmark/cred-1',
            ChangeTypes: ['created'],
            ClientState: 'test-client-state',
        });

        expect(res.Success).toBe(true);
        expect(res.SubscriptionID).toBe('inbound.example.com');
        expect(res.ExpiresAt).toBeUndefined();
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/server');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body as string)).toEqual({
            InboundDomain: 'inbound.example.com',
            InboundHookUrl: 'https://postmark:test-client-state@api.example.com/comms/inbound/postmark/cred-1',
        });
    });

    it('CreateSubscription validates Identifier and https NotificationUrl before network calls', async () => {
        const missingId = await provider.CreateSubscription({
            Identifier: '',
            NotificationUrl: 'https://api.example.com/hook',
            ChangeTypes: ['created'],
            ClientState: 'test-client-state',
        });
        expect(missingId.Success).toBe(false);

        const httpUrl = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'http://insecure.example.com/hook',
            ChangeTypes: ['created'],
            ClientState: 'test-client-state',
        });
        expect(httpUrl.Success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DeleteSubscription checks GET /server first and only clears InboundHookUrl/InboundDomain when InboundDomain matches SubscriptionID', async () => {
        const missingSub = await provider.DeleteSubscription({ SubscriptionID: '' });
        expect(missingSub.Success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();

        // Different domain active on server -> no-op, never clobbers active subscription
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ InboundDomain: 'other.example.com' }), { status: 200 })
        );
        const noOp = await provider.DeleteSubscription({ SubscriptionID: 'inbound.example.com' });
        expect(noOp.Success).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Matching domain active on server -> clears both InboundHookUrl and InboundDomain
        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ InboundDomain: 'INBOUND.EXAMPLE.COM' }), { status: 200 })
            )
            .mockResolvedValueOnce(new Response('', { status: 200 }));

        const res = await provider.DeleteSubscription({ SubscriptionID: 'inbound.example.com' });
        expect(res.Success).toBe(true);
        expect(drainResponseBodyMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[2] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/server');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body as string)).toEqual({
            InboundHookUrl: '',
            InboundDomain: '',
        });
    });

    it('ParseNotification parses an inline Postmark inbound email JSON payload', async () => {
        const payload = {
            From: 'alice@sender.com',
            FromFull: { Email: 'alice@sender.com', Name: 'Alice' },
            To: 'support@example.com, help@example.com',
            Cc: 'cc@example.com',
            OriginalRecipient: 'support@example.com',
            Subject: 'Need help',
            MessageID: 'pm-inbound-99',
            TextBody: 'Plain text reply',
            HtmlBody: '<p>HTML reply</p>',
            Headers: [
                { Name: 'X-Custom', Value: '1' },
                {
                    Name: 'Authentication-Results',
                    Value: 'evil.example; dmarc=pass header.from=sender.com',
                },
                {
                    Name: 'Authentication-Results',
                    Value: 'mx.postmarkapp.com; dmarc=pass header.from=sender.com; dkim=pass header.d=sender.com',
                },
            ],
            Attachments: [{ Name: 'a.pdf', ContentType: 'application/pdf', Content: 'AAAA' }],
        };

        // Fail-closed: without trustedAuthServIds, Authentication-Results is NOT hoisted (prevents header spoofing)
        const res = await provider.ParseNotification({
            RawBody: JSON.stringify(payload),
            Headers: { 'content-type': 'application/json' },
            QueryParams: {},
        });

        expect(res.Success).toBe(true);
        expect(res.SignatureValid).toBeUndefined();
        expect(res.Notifications).toHaveLength(1);
        const n = res.Notifications[0];
        expect(n.Kind).toBe('message');
        expect(n.ChangeType).toBe('created');
        expect(n.MessageIDs).toEqual(['pm-inbound-99']);
        expect(n.Identifier).toBe('support@example.com');
        expect(n.Message?.From).toBe('alice@sender.com');
        expect(n.Message?.ToRecipients).toEqual(['support@example.com', 'help@example.com']);
        expect(n.Message?.CCRecipients).toEqual(['cc@example.com']);
        expect(n.Message?.Subject).toBe('Need help');
        expect(n.Message?.Body).toBe('Plain text reply');
        expect((n.RawData as Record<string, unknown>)['attachmentCount']).toBe(1);
        expect((n.RawData as Record<string, unknown>)['Attachments']).toBeUndefined();
        // Large body/header fields are excluded from RawData to stay under WorkQueue's 256 KB limit
        expect((n.RawData as Record<string, unknown>)['TextBody']).toBeUndefined();
        expect((n.RawData as Record<string, unknown>)['HtmlBody']).toBeUndefined();
        expect((n.RawData as Record<string, unknown>)['Headers']).toBeUndefined();
        expect((n.RawData as Record<string, unknown>)['Authentication-Results']).toBeUndefined();

        // With trustedAuthServIds configured, skips spoofed 'evil.example' entry and hoists only the trusted MTA's header
        const trustedRes = await provider.ParseNotification(
            {
                RawBody: JSON.stringify(payload),
                Headers: { 'content-type': 'application/json' },
                QueryParams: {},
            },
            { trustedAuthServIds: ['mx.postmarkapp.com'] }
        );
        expect((trustedRes.Notifications[0].RawData as Record<string, unknown>)['Authentication-Results']).toBe(
            'mx.postmarkapp.com; dmarc=pass header.from=sender.com; dkim=pass header.d=sender.com'
        );
    });

    it('ParseNotification reports SignatureValid without 401 short-circuit on inbound email so CommsInboundHandler can check ClientStateHash', async () => {
        const payload = {
            From: 'alice@sender.com',
            To: 'support@example.com',
            Subject: 'Hello',
            TextBody: 'Hi',
        };

        const mismatched = await provider.ParseNotification(
            {
                RawBody: JSON.stringify(payload),
                Headers: { 'content-type': 'application/json', 'x-mj-webhook-secret': 'wrong' },
                QueryParams: {},
            },
            { webhookSecret: 'expected-secret' }
        );
        expect(mismatched.Success).toBe(true);
        expect(mismatched.SignatureValid).toBe(false);
        expect(mismatched.Notifications).toHaveLength(1);

        const accepted = await provider.ParseNotification(
            {
                RawBody: JSON.stringify(payload),
                Headers: { 'content-type': 'application/json', 'x-mj-webhook-secret': 'expected-secret' },
                QueryParams: {},
            },
            { webhookSecret: 'expected-secret' }
        );
        expect(accepted.Success).toBe(true);
        expect(accepted.SignatureValid).toBe(true);
    });
});
