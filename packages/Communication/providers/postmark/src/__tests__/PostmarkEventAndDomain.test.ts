/**
 * Unit tests for PostmarkProvider compliance, event webhook normalization,
 * domain authentication (DKIM + Return-Path + DMARC), and suppression removal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockResolveTxt, drainResponseBodyMock } = vi.hoisted(() => ({
    mockResolveTxt: vi.fn(),
    drainResponseBodyMock: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({
    default: {
        resolveTxt: mockResolveTxt,
    },
    resolveTxt: mockResolveTxt,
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

import {
    NormalizePostmarkWebhookEvents,
    PostmarkProvider,
    VerifyPostmarkWebhookAuth,
} from '../PostmarkProvider.js';
import type { ProcessedMessage } from '@memberjunction/communication-types';

function createMessage(overrides: Partial<ProcessedMessage> = {}): ProcessedMessage {
    return {
        From: 'sender@example.com',
        FromName: 'Test Sender',
        To: 'recipient@example.com',
        ProcessedSubject: 'Compliance Test',
        ProcessedBody: 'Plain text',
        ProcessedHTMLBody: '<p>HTML</p>',
        ...overrides,
    } as unknown as ProcessedMessage;
}

describe('PostmarkProvider — Outbound compliance & tracking', () => {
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

    it('passes Headers verbatim, disables Postmark tracking when DisableProviderTracking is true, and sets mj_log_id Metadata', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ MessageID: 'pm-1', ErrorCode: 0, Message: 'OK' }), {
                status: 200,
            })
        );

        await provider.SendSingleMessage(
            createMessage({
                Headers: {
                    'List-Unsubscribe': '<https://api.example.com/comms/unsubscribe?token=abc>',
                    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
                DisableProviderTracking: true,
                CorrelationLogID: 'log-uuid-123',
            })
        );

        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(body['Headers']).toEqual([
            { Name: 'List-Unsubscribe', Value: '<https://api.example.com/comms/unsubscribe?token=abc>' },
            { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
        ]);
        expect(body['TrackOpens']).toBe(false);
        expect(body['TrackLinks']).toBe('None');
        expect(body['Metadata']).toEqual({ mj_log_id: 'log-uuid-123' });
    });
});

describe('PostmarkProvider — Event Webhook authentication & normalization', () => {
    let provider: PostmarkProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        provider = new PostmarkProvider();
    });

    it('fails closed (401) when no webhook auth secret is configured on Event Webhooks', async () => {
        const res = await provider.ParseNotification({
            RawBody: JSON.stringify({
                RecordType: 'Delivery',
                MessageID: 'pm-1',
                Recipient: 'user@example.com',
                DeliveredAt: '2026-12-20T12:00:00Z',
            }),
            Headers: { 'content-type': 'application/json' },
            QueryParams: {},
        });

        expect(res.Success).toBe(false);
        expect(res.SignatureValid).toBe(false);
        expect(res.SuggestedResponseStatus).toBe(401);
    });

    it('rejects Basic Auth bypass when webhookBasicAuthPassword is empty or whitespace', () => {
        const emptyPassHeader = `Basic ${Buffer.from('postmark:').toString('base64')}`;
        const emptyResult = VerifyPostmarkWebhookAuth(
            { authorization: emptyPassHeader },
            { webhookBasicAuthUsername: 'postmark', webhookBasicAuthPassword: '' }
        );
        expect(emptyResult.Valid).toBe(false);
        expect(emptyResult.Configured).toBe(false);

        const whitespacePassHeader = `Basic ${Buffer.from('postmark:   ').toString('base64')}`;
        const whitespaceResult = VerifyPostmarkWebhookAuth(
            { authorization: whitespacePassHeader },
            { webhookBasicAuthUsername: 'postmark', webhookBasicAuthPassword: '   ' }
        );
        expect(whitespaceResult.Valid).toBe(false);
        expect(whitespaceResult.Configured).toBe(false);
    });

    it('rejects HTTP Basic Auth with the right username but a wrong password, or a wrong username', () => {
        const creds = { webhookBasicAuthUsername: 'pmuser', webhookBasicAuthPassword: 'pmpass' };
        const basic = (userPass: string): string => `Basic ${Buffer.from(userPass).toString('base64')}`;

        const wrongPassword = VerifyPostmarkWebhookAuth({ authorization: basic('pmuser:not-the-password') }, creds);
        expect(wrongPassword.Configured).toBe(true);
        expect(wrongPassword.Valid).toBe(false);

        const emptyPassword = VerifyPostmarkWebhookAuth({ authorization: basic('pmuser:') }, creds);
        expect(emptyPassword.Valid).toBe(false);

        const wrongUser = VerifyPostmarkWebhookAuth({ authorization: basic('someone-else:pmpass') }, creds);
        expect(wrongUser.Valid).toBe(false);

        expect(VerifyPostmarkWebhookAuth({ authorization: basic('pmuser:pmpass') }, creds).Valid).toBe(true);
    });

    it('verifies HTTP Basic Auth and normalizes Delivery, Bounce, SpamComplaint, Open, Click, and SubscriptionChange', async () => {
        const basicHeader = `Basic ${Buffer.from('pmuser:pmpass').toString('base64')}`;
        const auth = VerifyPostmarkWebhookAuth(
            { authorization: basicHeader },
            { webhookBasicAuthUsername: 'pmuser', webhookBasicAuthPassword: 'pmpass' }
        );
        expect(auth.Valid).toBe(true);

        const deliveryRes = await provider.ParseNotification(
            {
                RawBody: JSON.stringify({
                    RecordType: 'Delivery',
                    MessageID: 'pm-deliv-1',
                    Recipient: 'User@Example.com',
                    DeliveredAt: '2026-12-20T12:00:00Z',
                    Metadata: { mj_log_id: 'log-42' },
                }),
                Headers: { 'content-type': 'application/json', authorization: basicHeader },
                QueryParams: {},
            },
            { webhookBasicAuthUsername: 'pmuser', webhookBasicAuthPassword: 'pmpass' }
        );

        expect(deliveryRes.Success).toBe(true);
        expect(deliveryRes.SignatureValid).toBe(true);
        expect(deliveryRes.Notifications).toHaveLength(1);
        const activity = deliveryRes.Notifications[0].ActivityEvents?.[0];
        expect(activity?.EventType).toBe('Delivered');
        expect(activity?.NormalizedAddress).toBe('user@example.com');
        expect(activity?.CommunicationLogID).toBe('log-42');
        expect(activity?.ProviderMessageID).toBe('pm-deliv-1');
    });

    it('maps Postmark RecordTypes, official Bounce TypeCodes, SubscriptionChange SuppressionReason, and per-recipient Event IDs accurately', () => {
        const events = NormalizePostmarkWebhookEvents([
            {
                RecordType: 'Bounce',
                ID: 1001,
                Type: 'HardBounce',
                TypeCode: 1,
                Email: 'hard@example.com',
                MessageID: 'm1',
                Description: 'Unknown user',
                Content: 'raw-200kb-bounce-dump-content',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Bounce',
                ID: 1002,
                Type: 'SoftBounce',
                TypeCode: 4096,
                Email: 'soft@example.com',
                MessageID: 'm2',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                // TypeCode 512 is SpamNotification (filter rejection), NOT a recipient SpamComplaint (100001)
                RecordType: 'Bounce',
                ID: 10025,
                Type: 'SpamNotification',
                TypeCode: 512,
                Email: 'filter@example.com',
                MessageID: 'm2b',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Bounce',
                ID: 10026,
                Type: 'Blocked',
                TypeCode: 100004,
                Email: 'blocked@example.com',
                MessageID: 'm2c',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Bounce',
                ID: 10027,
                Type: 'DMARCPolicy',
                TypeCode: 100009,
                Email: 'dmarc@example.com',
                MessageID: 'm2d',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                // Informational NDRs (AutoResponder, Subscribe, AddressChange, ChallengeVerification, Unknown) must be ignored
                RecordType: 'Bounce',
                ID: 10028,
                Type: 'Unknown',
                TypeCode: 2048,
                Email: 'unknown@example.com',
                MessageID: 'm2e',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Bounce',
                ID: 10029,
                Type: 'AutoResponder',
                TypeCode: 64,
                Email: 'ooo@example.com',
                MessageID: 'm2f',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'SpamComplaint',
                ID: 1003,
                Type: 'SpamComplaint',
                TypeCode: 100001,
                Email: 'spam@example.com',
                MessageID: 'm3',
                BouncedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Open',
                Recipient: 'open@example.com',
                MessageID: 'm4',
                UserAgent: 'Mozilla/5.0',
                ReceivedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Click',
                Recipient: 'click@example.com',
                MessageID: 'm5',
                OriginalLink: 'https://example.com/offer',
                ReceivedAt: '2026-12-20T12:00:00Z',
            },
            {
                // Recipient-initiated ManualSuppression -> Unsubscribed
                RecordType: 'SubscriptionChange',
                Recipient: 'unsub@example.com',
                MessageID: 'm6',
                SuppressSending: true,
                SuppressionReason: 'ManualSuppression',
                Origin: 'Recipient',
                ChangedAt: '2026-12-20T12:00:00Z',
            },
            {
                // Admin/Customer ManualSuppression -> NOT a recipient opt-out (ignored)
                RecordType: 'SubscriptionChange',
                Recipient: 'admin-suppressed@example.com',
                MessageID: 'm6b',
                SuppressSending: true,
                SuppressionReason: 'ManualSuppression',
                Origin: 'Customer',
                ChangedAt: '2026-12-20T12:00:00Z',
            },
            {
                // HardBounce / SpamComplaint on SubscriptionChange are ignored (dedicated webhooks handle them)
                RecordType: 'SubscriptionChange',
                Recipient: 'hb-sub@example.com',
                MessageID: 'm7',
                SuppressSending: true,
                SuppressionReason: 'HardBounce',
                Origin: 'Recipient',
                ChangedAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'SubscriptionChange',
                Recipient: 'sc-sub@example.com',
                MessageID: 'm8',
                SuppressSending: true,
                SuppressionReason: 'SpamComplaint',
                Origin: 'Recipient',
                ChangedAt: '2026-12-20T12:00:00Z',
            },
            {
                // Reactivation (SuppressSending: false) must not emit an opt-out
                RecordType: 'SubscriptionChange',
                Recipient: 'reactivated@example.com',
                MessageID: 'm9',
                SuppressSending: false,
                SuppressionReason: 'ManualSuppression',
                Origin: 'Customer',
                ChangedAt: '2026-12-20T12:00:00Z',
            },
        ]);

        expect(events.map((e) => e.EventType)).toEqual([
            'Hard Bounce',
            'Soft Bounce',
            'Soft Bounce',
            'Dropped',
            'Dropped',
            'Spam Complaint',
            'Opened',
            'Clicked',
            'Unsubscribed',
        ]);
        expect(events[0].BounceCode).toBe('1');
        expect(events[0].BounceReason).toBe('Unknown user');
        // Raw bounce Content dump is stripped from RawPayload to stay under WorkQueue's 256 KB envelope limit
        expect((events[0].RawPayload as Record<string, unknown>)['Content']).toBeUndefined();
        expect((events[0].RawPayload as Record<string, unknown>)['contentOmitted']).toBe(true);
        expect(events[7].TargetURL).toBe('https://example.com/offer');

        // Two recipients of the same message in the same second get distinct ProviderEventIDs
        const multiRecipient = NormalizePostmarkWebhookEvents([
            {
                RecordType: 'Delivery',
                MessageID: 'shared-msg',
                Recipient: 'alice@example.com',
                DeliveredAt: '2026-12-20T12:00:00Z',
            },
            {
                RecordType: 'Delivery',
                MessageID: 'shared-msg',
                Recipient: 'bob@example.com',
                DeliveredAt: '2026-12-20T12:00:00Z',
            },
        ]);
        expect(multiRecipient[0].ProviderEventID).not.toBe(multiRecipient[1].ProviderEventID);
    });
});

describe('PostmarkProvider — Domain Authentication & Suppression Sync', () => {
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

    it('CreateDomainAuthentication registers domain with Account Token and maps DKIM + ReturnPath DNS records', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    ID: 36737,
                    Name: 'example.com',
                    DKIMVerified: false,
                    DKIMPendingHost: '20261220pm._domainkey.example.com',
                    DKIMPendingTextValue: 'k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC',
                    ReturnPathDomain: 'pm-bounces.example.com',
                    ReturnPathDomainVerified: false,
                    ReturnPathDomainCNAMEValue: 'pm.mtasv.net',
                }),
                { status: 200 }
            )
        );

        const res = await provider.CreateDomainAuthentication({ Domain: 'example.com' });

        expect(res.Success).toBe(true);
        expect(res.ProviderDomainID).toBe('36737');
        expect(res.DNSRecords).toEqual([
            {
                Type: 'TXT',
                Purpose: 'DKIM',
                Host: '20261220pm._domainkey.example.com',
                Value: 'k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC',
                Validated: false,
            },
            {
                Type: 'CNAME',
                Purpose: 'ReturnPath',
                Host: 'pm-bounces.example.com',
                Value: 'pm.mtasv.net',
                Validated: false,
            },
        ]);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/domains');
        expect((init.headers as Record<string, string>)['X-Postmark-Account-Token']).toBe(
            'env-postmark-account-token'
        );
    });

    it('CreateDomainAuthentication looks up an already-existing domain via GET /domains on ErrorCode 512', async () => {
        fetchMock
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ ErrorCode: 512, Message: 'Domain already exists' }), {
                    status: 422,
                })
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        TotalCount: 1,
                        Domains: [{ ID: 81605, Name: 'example.com' }],
                    }),
                    { status: 200 }
                )
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        ID: 81605,
                        Name: 'example.com',
                        DKIMVerified: true,
                        DKIMHost: '2026pm._domainkey.example.com',
                        DKIMTextValue: 'k=rsa; p=EXISTING',
                        ReturnPathDomain: 'pm-bounces.example.com',
                        ReturnPathDomainVerified: true,
                        ReturnPathDomainCNAMEValue: 'pm.mtasv.net',
                    }),
                    { status: 200 }
                )
            );

        const res = await provider.CreateDomainAuthentication({ Domain: 'example.com' });
        expect(res.Success).toBe(true);
        // A pre-existing Postmark domain is marked adopted so MJ never deletes it from the account.
        expect(res.ProviderDomainID).toBe('adopted:81605');
        expect(res.DNSRecords).toHaveLength(2);
        expect(res.DNSRecords[0].Validated).toBe(true);
        // An existing Return-Path is left untouched: POST, list, detail and no PUT.
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    const duplicateDomainResponse = (): Response =>
        new Response(JSON.stringify({ ErrorCode: 512, Message: 'Domain already exists' }), { status: 422 });
    const domainListResponse = (): Response =>
        new Response(JSON.stringify({ TotalCount: 1, Domains: [{ ID: 81605, Name: 'example.com' }] }), {
            status: 200,
        });

    it('CreateDomainAuthentication adds a Return-Path to an adopted domain that has none', async () => {
        fetchMock
            .mockResolvedValueOnce(duplicateDomainResponse())
            .mockResolvedValueOnce(domainListResponse())
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        ID: 81605,
                        Name: 'example.com',
                        DKIMVerified: true,
                        DKIMHost: '2026pm._domainkey.example.com',
                        DKIMTextValue: 'k=rsa; p=EXISTING',
                        ReturnPathDomain: '',
                        ReturnPathDomainVerified: false,
                    }),
                    { status: 200 }
                )
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        ID: 81605,
                        Name: 'example.com',
                        DKIMVerified: true,
                        DKIMHost: '2026pm._domainkey.example.com',
                        DKIMTextValue: 'k=rsa; p=EXISTING',
                        ReturnPathDomain: 'pm-bounces.example.com',
                        ReturnPathDomainVerified: false,
                        ReturnPathDomainCNAMEValue: 'pm.mtasv.net',
                    }),
                    { status: 200 }
                )
            );

        const res = await provider.CreateDomainAuthentication({ Domain: 'example.com' });
        expect(res.Success).toBe(true);
        expect(res.ProviderDomainID).toBe('adopted:81605');
        expect(res.DNSRecords).toContainEqual({
            Type: 'CNAME',
            Purpose: 'ReturnPath',
            Host: 'pm-bounces.example.com',
            Value: 'pm.mtasv.net',
            Validated: false,
        });
        const [url, init] = fetchMock.mock.calls[3] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/domains/81605');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body as string)).toEqual({ ReturnPathDomain: 'pm-bounces.example.com' });
    });

    it('CreateDomainAuthentication fails when an adopted domain has no Return-Path and setting one is rejected', async () => {
        fetchMock
            .mockResolvedValueOnce(duplicateDomainResponse())
            .mockResolvedValueOnce(domainListResponse())
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ ID: 81605, Name: 'example.com', DKIMVerified: true }), { status: 200 })
            )
            .mockResolvedValueOnce(new Response('{"ErrorCode":505,"Message":"invalid"}', { status: 422 }));

        const res = await provider.CreateDomainAuthentication({ Domain: 'example.com' });
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('no Return-Path');
        expect(res.ProviderDomainID).toBeUndefined();
    });

    it('CreateDomainAuthentication keeps created status when re-run for a domain MJ already created', async () => {
        const existingDetail = (): Response =>
            new Response(
                JSON.stringify({
                    ID: 81605,
                    Name: 'example.com',
                    ReturnPathDomain: 'pm-bounces.example.com',
                }),
                { status: 200 }
            );
        fetchMock
            .mockResolvedValueOnce(duplicateDomainResponse())
            .mockResolvedValueOnce(domainListResponse())
            .mockResolvedValueOnce(existingDetail());
        const created = await provider.CreateDomainAuthentication({
            Domain: 'example.com',
            ExistingProviderDomainID: '81605',
        });
        expect(created.ProviderDomainID).toBe('81605');

        fetchMock
            .mockResolvedValueOnce(duplicateDomainResponse())
            .mockResolvedValueOnce(domainListResponse())
            .mockResolvedValueOnce(existingDetail());
        const adopted = await provider.CreateDomainAuthentication({
            Domain: 'example.com',
            ExistingProviderDomainID: 'adopted:81605',
        });
        expect(adopted.ProviderDomainID).toBe('adopted:81605');

        // A tracked ID for a different Postmark domain does not vouch for this one.
        fetchMock
            .mockResolvedValueOnce(duplicateDomainResponse())
            .mockResolvedValueOnce(domainListResponse())
            .mockResolvedValueOnce(existingDetail());
        const other = await provider.CreateDomainAuthentication({
            Domain: 'example.com',
            ExistingProviderDomainID: '999',
        });
        expect(other.ProviderDomainID).toBe('adopted:81605');
    });

    it('CreateDomainAuthentication pages through GET /domains to find an existing domain', async () => {
        const filler = Array.from({ length: 500 }, (_, i) => ({ ID: i + 1, Name: `d${i}.example.net` }));
        fetchMock
            .mockResolvedValueOnce(duplicateDomainResponse())
            .mockResolvedValueOnce(new Response(JSON.stringify({ TotalCount: 501, Domains: filler }), { status: 200 }))
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ TotalCount: 501, Domains: [{ ID: 81605, Name: 'example.com' }] }),
                    { status: 200 }
                )
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({ ID: 81605, Name: 'example.com', ReturnPathDomain: 'pm-bounces.example.com' }),
                    { status: 200 }
                )
            );

        const res = await provider.CreateDomainAuthentication({ Domain: 'example.com' });
        expect(res.Success).toBe(true);
        expect(res.ProviderDomainID).toBe('adopted:81605');
        expect((fetchMock.mock.calls[2] as [string])[0]).toBe(
            'https://api.postmarkapp.com/domains?count=500&offset=500'
        );
    });

    it('DeleteDomainAuthentication never deletes an adopted domain from Postmark', async () => {
        const res = await provider.DeleteDomainAuthentication({ ProviderDomainID: 'adopted:81605' });
        expect(res.Success).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('VerifyDomainAuthentication uses the Postmark domain ID of an adopted domain', async () => {
        fetchMock.mockResolvedValue(new Response('{"ErrorCode":510,"Message":"nope"}', { status: 422 }));
        await provider.VerifyDomainAuthentication({ ProviderDomainID: 'adopted:81605', Domain: 'example.com' });
        const urls = fetchMock.mock.calls.map((c) => (c as [string])[0]);
        expect(urls).toContain('https://api.postmarkapp.com/domains/81605/verifyDKIM');
        expect(urls).toContain('https://api.postmarkapp.com/domains/81605/verifyReturnPath');
    });

    it('VerifyDomainAuthentication verifies DKIM, Return-Path, and _dmarc TXT record', async () => {
        const verifiedDomain = {
            ID: 36737,
            Name: 'example.com',
            DKIMVerified: true,
            DKIMHost: '20261220pm._domainkey.example.com',
            DKIMTextValue: 'k=rsa; p=KEY',
            ReturnPathDomain: 'pm-bounces.example.com',
            ReturnPathDomainVerified: true,
            ReturnPathDomainCNAMEValue: 'pm.mtasv.net',
        };
        fetchMock
            .mockResolvedValueOnce(new Response(JSON.stringify(verifiedDomain), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify(verifiedDomain), { status: 200 }));
        mockResolveTxt.mockResolvedValue([['v=DMARC1; p=quarantine;']]);

        const res = await provider.VerifyDomainAuthentication({
            ProviderDomainID: '36737',
            Domain: 'example.com',
        });

        expect(res.Success).toBe(true);
        expect(res.Verified).toBe(true);
        expect(res.DNSRecords).toHaveLength(3);
        expect(res.DNSRecords.find((r) => r.Purpose === 'DMARC')?.Validated).toBe(true);
    });

    it('DeleteDomainAuthentication is idempotent on 404 and drains response body', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 404 }));

        const res = await provider.DeleteDomainAuthentication({ ProviderDomainID: '36737' });
        expect(res.Success).toBe(true);
        expect(drainResponseBodyMock).toHaveBeenCalledTimes(1);
    });

    it('RemoveSuppression calls POST /message-streams/:stream/suppressions/delete and checks entry status', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    Suppressions: [{ EmailAddress: 'bounced@example.com', Status: 'Deleted', Message: 'OK' }],
                }),
                { status: 200 }
            )
        );

        const okRes = await provider.RemoveSuppression('Bounced@Example.com', 'bounces');
        expect(okRes.Success).toBe(true);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://api.postmarkapp.com/message-streams/outbound/suppressions/delete');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({
            Suppressions: [{ EmailAddress: 'bounced@example.com' }],
        });

        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    Suppressions: [
                        {
                            EmailAddress: 'spam@example.com',
                            Status: 'Failed',
                            Message: 'SpamComplaint suppressions cannot be deleted via API',
                        },
                    ],
                }),
                { status: 200 }
            )
        );

        const failedRes = await provider.RemoveSuppression('spam@example.com', 'spam_reports');
        expect(failedRes.Success).toBe(false);
        expect(failedRes.ErrorMessage).toContain('SpamComplaint');
    });
});
