/**
 * Unit tests for PostmarkProvider's DryRun path: credential validation and payload construction run,
 * but the Postmark HTTP transport is never invoked.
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
    WEBHOOK_SECRET: undefined,
}));

import { PostmarkProvider } from '../PostmarkProvider.js';
import type { ProcessedMessage } from '@memberjunction/communication-types';

const createMessage = (overrides: Partial<ProcessedMessage> = {}): ProcessedMessage =>
    ({
        From: 'sender@example.com',
        FromName: 'Test Sender',
        To: 'recipient@example.com',
        ProcessedSubject: 'Dry Run Email',
        ProcessedBody: 'Plain text body',
        ProcessedHTMLBody: '<p>HTML body</p>',
        ...overrides,
    }) as unknown as ProcessedMessage;

describe('PostmarkProvider DryRun', () => {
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

    it('does NOT invoke fetch when DryRun is true', async () => {
        const result = await provider.SendSingleMessage(createMessage({ DryRun: true }));

        expect(fetchMock).not.toHaveBeenCalled();
        expect(result.Success).toBe(true);
        expect(result.DryRun).toBe(true);
        expect(result.Error).toBe('');
    });

    it('still validates required credentials before returning DryRun result', async () => {
        await expect(
            provider.SendSingleMessage(createMessage({ DryRun: true }), {
                disableEnvironmentFallback: true,
            })
        ).rejects.toThrow(/Missing required credential: serverToken/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
