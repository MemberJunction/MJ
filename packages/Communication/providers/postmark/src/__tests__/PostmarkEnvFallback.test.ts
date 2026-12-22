/**
 * Pins that PostmarkProvider HONOURS `disableEnvironmentFallback`: per-credential webhook routes
 * and credential-linked sending domains must never be satisfied by the deployment-wide
 * environment secret or account token. (Callers are separately tested for passing the flag.)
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
    WEBHOOK_SECRET: 'env-postmark-webhook-secret',
}));

vi.mock('@memberjunction/network-utils', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/network-utils');
    return {
        ...actual,
        DrainResponseBody: (...args: unknown[]) => drainResponseBodyMock(...args),
    };
});

import { PostmarkProvider, VerifyPostmarkWebhookAuth } from '../PostmarkProvider.js';

describe('PostmarkProvider — disableEnvironmentFallback is honoured', () => {
    const fetchMock = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('VerifyPostmarkWebhookAuth accepts the environment webhook secret only when fallback is enabled', () => {
        const headers = { 'x-mj-webhook-secret': 'env-postmark-webhook-secret' };

        const withFallback = VerifyPostmarkWebhookAuth(headers, {});
        expect(withFallback.Configured).toBe(true);
        expect(withFallback.Valid).toBe(true);

        const withoutFallback = VerifyPostmarkWebhookAuth(headers, { disableEnvironmentFallback: true });
        expect(withoutFallback.Configured).toBe(false);
        expect(withoutFallback.Valid).toBe(false);
    });

    it('ParseNotification rejects an event webhook carrying the environment secret on a per-credential route', async () => {
        const provider = new PostmarkProvider();
        const res = await provider.ParseNotification(
            {
                RawBody: JSON.stringify({
                    RecordType: 'Delivery',
                    MessageID: 'pm-1',
                    Recipient: 'user@example.com',
                    DeliveredAt: '2026-12-20T12:00:00Z',
                }),
                Headers: {
                    'content-type': 'application/json',
                    'x-mj-webhook-secret': 'env-postmark-webhook-secret',
                },
                QueryParams: {},
            },
            { disableEnvironmentFallback: true }
        );
        expect(res.Success).toBe(false);
        expect(res.SignatureValid).toBe(false);
        expect(res.SuggestedResponseStatus).toBe(401);
    });

    it('domain operations do not use the environment account token when fallback is disabled', async () => {
        const provider = new PostmarkProvider();
        const creds = { serverToken: 'pm-server-token', disableEnvironmentFallback: true };

        const created = await provider.CreateDomainAuthentication({ Domain: 'example.com' }, creds);
        expect(created.Success).toBe(false);
        expect(created.ErrorMessage).toContain('accountToken');

        const verified = await provider.VerifyDomainAuthentication(
            { ProviderDomainID: '36737', Domain: 'example.com' },
            creds
        );
        expect(verified.Success).toBe(false);

        const deleted = await provider.DeleteDomainAuthentication({ ProviderDomainID: '36737' }, creds);
        expect(deleted.Success).toBe(false);

        expect(fetchMock).not.toHaveBeenCalled();
    });
});
