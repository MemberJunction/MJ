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

    it('CreateSubscription checks GET /server for conflicts, embeds Basic Auth userinfo, and strips secrets from Result', async () => {
        // No auth in URL, credentials, or ClientState -> fails fast before network call
        const noAuth = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'https://api.example.com/comms/inbound/postmark/cred-1',
            ChangeTypes: ['created'],
            ClientState: '',
        });
        expect(noAuth.Success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();

        // Active subscription for a different domain -> refuses without calling PUT /server
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    ID: 123,
                    InboundDomain: 'other.example.com',
                    InboundHookUrl: 'https://postmark:old@api.example.com/comms/inbound/postmark/cred-0',
                }),
                { status: 200 }
            )
        );
        const conflict = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'https://api.example.com/comms/inbound/postmark/cred-1',
            ChangeTypes: ['created'],
            ClientState: 'test-client-state',
        });
        expect(conflict.Success).toBe(false);
        expect(conflict.ErrorMessage).toContain('other.example.com');
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Pre-read failure (429/500) -> fails closed instead of overwriting server config
        fetchMock.mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
        const preReadFail = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'https://api.example.com/comms/inbound/postmark/cred-1',
            ChangeTypes: ['created'],
            ClientState: 'test-client-state',
        });
        expect(preReadFail.Success).toBe(false);
        expect(preReadFail.ErrorMessage).toContain('429');
        expect(fetchMock).toHaveBeenCalledTimes(2);

        // Server has InboundHookUrl but no InboundDomain -> clear actionable Postmark error message
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    ID: 123,
                    InboundDomain: '',
                    InboundHookUrl: 'https://postmark:old@other.example.com/hook',
                }),
                { status: 200 }
            )
        );
        const orphanHook = await provider.CreateSubscription({
            Identifier: 'inbound.example.com',
            NotificationUrl: 'https://api.example.com/comms/inbound/postmark/cred-1',
            ChangeTypes: ['created'],
            ClientState: 'test-client-state',
        });
        expect(orphanHook.Success).toBe(false);
        expect(orphanHook.ErrorMessage).toContain('Clear the Inbound Webhook URL in Postmark');
        expect(fetchMock).toHaveBeenCalledTimes(3);

        // No conflict -> GET /server then PUT /server; Result excludes ApiTokens and InboundHookUrl
        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ ID: 123, InboundDomain: '', InboundHookUrl: '' }), { status: 200 })
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        ID: 123,
                        Name: 'Prod Server',
                        ApiTokens: ['secret-server-token'],
                        InboundAddress: 'abc@inbound.postmarkapp.com',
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
        expect(res.Result).toEqual({
            ID: 123,
            Name: 'Prod Server',
            InboundDomain: 'inbound.example.com',
            InboundAddress: 'abc@inbound.postmarkapp.com',
        });
        expect((res.Result as Record<string, unknown>)['ApiTokens']).toBeUndefined();
        expect((res.Result as Record<string, unknown>)['InboundHookUrl']).toBeUndefined();

        const [url, init] = fetchMock.mock.calls[4] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/server');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body as string)).toEqual({
            InboundDomain: 'inbound.example.com',
            InboundHookUrl: 'https://postmark:test-client-state@api.example.com/comms/inbound/postmark/cred-1',
        });
    });

    it('CreateSubscription refuses URL userinfo that matches no secret the inbound handler can verify', async () => {
        const url = 'https://postmark:S3cret@api.example.com/comms/inbound/postmark/cred-1';
        const base = { Identifier: 'inbound.example.com', NotificationUrl: url, ChangeTypes: ['created' as const] };

        // serverToken-only credential and no ClientState: the embedded secret is unverifiable.
        const unverifiable = await provider.CreateSubscription(
            { ...base, ClientState: '' },
            { serverToken: 'tok' }
        );
        expect(unverifiable.Success).toBe(false);
        expect(unverifiable.ErrorMessage).toContain('does not match any webhook secret');

        // A different secret on the credential does not vouch for the one in the URL.
        const mismatch = await provider.CreateSubscription(
            { ...base, ClientState: '' },
            { serverToken: 'tok', webhookSecret: 'other-secret' }
        );
        expect(mismatch.Success).toBe(false);

        // Basic Auth credentials must match on both username and password.
        const wrongUser = await provider.CreateSubscription(
            { ...base, ClientState: '' },
            { serverToken: 'tok', webhookBasicAuthUsername: 'hook', webhookBasicAuthPassword: 'S3cret' }
        );
        expect(wrongUser.Success).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();

        const okResponses = (): void => {
            fetchMock
                .mockResolvedValueOnce(
                    new Response(JSON.stringify({ ID: 1, InboundDomain: '', InboundHookUrl: '' }), { status: 200 })
                )
                .mockResolvedValueOnce(
                    new Response(JSON.stringify({ ID: 1, InboundDomain: 'inbound.example.com' }), { status: 200 })
                );
        };

        okResponses();
        const viaSecret = await provider.CreateSubscription(
            { ...base, ClientState: '' },
            { serverToken: 'tok', webhookSecret: 'S3cret' }
        );
        expect(viaSecret.Success).toBe(true);

        okResponses();
        const viaBasic = await provider.CreateSubscription(
            { ...base, ClientState: '' },
            { serverToken: 'tok', webhookBasicAuthUsername: 'postmark', webhookBasicAuthPassword: 'S3cret' }
        );
        expect(viaBasic.Success).toBe(true);

        okResponses();
        const viaClientState = await provider.CreateSubscription(
            { ...base, ClientState: 'S3cret' },
            { serverToken: 'tok' }
        );
        expect(viaClientState.Success).toBe(true);
        const [, init] = fetchMock.mock.calls[5] as [string, RequestInit];
        expect(JSON.parse(init.body as string).InboundHookUrl).toBe(url);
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
            From: 'alice@sender.example.com',
            FromFull: { Email: 'alice@sender.example.com', Name: 'Alice' },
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
                    Value: 'evil.example; dmarc=pass header.from=sender.example.com',
                },
                {
                    Name: 'Authentication-Results',
                    Value: 'mx.postmarkapp.com; dmarc=pass header.from=sender.example.com; dkim=pass header.d=sender.example.com',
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
        expect(n.Message?.From).toBe('alice@sender.example.com');
        // Message.To routes on OriginalRecipient even when To header lists multiple addresses;
        // ToRecipients preserves the full To header list.
        expect(n.Message?.To).toBe('support@example.com');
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
        // Never hoist sender-supplied Authentication-Results headers (fail-closed)
        expect((n.RawData as Record<string, unknown>)['Authentication-Results']).toBeUndefined();
    });

    it('ParseNotification truncates oversized multibyte inbound bodies by UTF-8 JSON byte length', async () => {
        // 150,000 Cyrillic chars = 300,000 UTF-8 bytes (> 180,000-byte cap even though < 180,000 UTF-16 chars)
        const multibyteBody = 'Д'.repeat(150_000);
        const res = await provider.ParseNotification({
            RawBody: JSON.stringify({
                From: 'alice@sender.example.com',
                To: 'someone@example.com',
                Cc: 'agent@example.com',
                OriginalRecipient: 'agent@example.com',
                Subject: 'Huge Cyrillic email',
                MessageID: 'pm-huge-1',
                HtmlBody: multibyteBody,
            }),
            Headers: { 'content-type': 'application/json' },
            QueryParams: {},
        });

        expect(res.Success).toBe(true);
        const n = res.Notifications[0];
        expect(n.Message?.To).toBe('agent@example.com');
        expect(Buffer.byteLength(JSON.stringify(n.Message?.Body), 'utf8')).toBeLessThanOrEqual(180_000);
        expect((n.RawData as Record<string, unknown>)['bodyTruncated']).toBe(true);
        expect((n.RawData as Record<string, unknown>)['originalBodyBytes']).toBeGreaterThan(299_000);
    });

    it('ParseNotification reports SignatureValid without 401 short-circuit on inbound email so CommsInboundHandler can check ClientStateHash', async () => {
        const payload = {
            From: 'alice@sender.example.com',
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
