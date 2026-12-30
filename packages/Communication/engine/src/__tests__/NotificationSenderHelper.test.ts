import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

const { getCredentialByIdMock, configMock } = vi.hoisted(() => ({
    getCredentialByIdMock: vi.fn(),
    configMock: vi.fn(),
}));

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            Config: configMock,
            GetCredential: getCredentialByIdMock,
        },
    },
}));

import { ResolveNotificationCommunicationSender } from '../NotificationSenderHelper.js';

const SENDER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROVIDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CRED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CTX_USER = { ID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' } as unknown as UserInfo;

function createProvider(senderRow: Record<string, unknown> | null, commProviderRow: Record<string, unknown> | null) {
    return {
        async RunView(params: { EntityName: string }) {
            if (params.EntityName === 'MJ: Communication Senders') {
                return { Success: true, Results: senderRow ? [senderRow] : [] };
            }
            if (params.EntityName === 'MJ: Communication Providers') {
                return { Success: true, Results: commProviderRow ? [commProviderRow] : [] };
            }
            return { Success: true, Results: [] };
        },
    } as unknown as IMetadataProvider;
}

describe('ResolveNotificationCommunicationSender', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        configMock.mockResolvedValue(undefined);
    });

    it('resolves active sender + decrypted credential and enforces disableEnvironmentFallback: true', async () => {
        getCredentialByIdMock.mockResolvedValue({
            values: { tenantId: 't-1', clientId: 'c-1', clientSecret: 's-1' },
        });
        const provider = createProvider(
            {
                ID: SENDER_ID,
                Name: 'ICF Notifications',
                Status: 'Active',
                FromEmail: 'notifications@icf-example.org',
                FromName: 'ICF Alerts',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: CRED_ID,
            },
            { ID: PROVIDER_ID, Name: 'MSGraph' }
        );

        const res = await ResolveNotificationCommunicationSender(SENDER_ID, provider, CTX_USER);
        expect(res.Success).toBe(true);
        expect(res.ProviderName).toBe('MSGraph');
        expect(res.FromEmail).toBe('notifications@icf-example.org');
        expect(res.Credentials?.disableEnvironmentFallback).toBe(true);
        expect(res.Credentials?.['tenantId']).toBe('t-1');
    });

    it('fails closed when active sender has null/missing CredentialID (zero env fallback)', async () => {
        const provider = createProvider(
            {
                ID: SENDER_ID,
                Name: 'No-Cred Sender',
                Status: 'Active',
                FromEmail: 'notifications@icf-example.org',
                FromName: null,
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
            },
            { ID: PROVIDER_ID, Name: 'SendGrid' }
        );

        const res = await ResolveNotificationCommunicationSender(SENDER_ID, provider, CTX_USER);
        expect(res.Success).toBe(false);
        expect(res.Credentials).toBeUndefined();
        expect(res.ErrorMessage).toContain('CredentialID');
    });

    it('fails closed when sender is inactive or credential decryption fails', async () => {
        const inactiveProvider = createProvider(
            {
                ID: SENDER_ID,
                Name: 'Disabled Sender',
                Status: 'Disabled',
                FromEmail: 'notifications@icf-example.org',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: CRED_ID,
            },
            { ID: PROVIDER_ID, Name: 'MSGraph' }
        );
        const r1 = await ResolveNotificationCommunicationSender(SENDER_ID, inactiveProvider, CTX_USER);
        expect(r1.Success).toBe(false);

        getCredentialByIdMock.mockRejectedValue(new Error('vault offline'));
        const activeProvider = createProvider(
            {
                ID: SENDER_ID,
                Name: 'Active Sender',
                Status: 'Active',
                FromEmail: 'notifications@icf-example.org',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: CRED_ID,
            },
            { ID: PROVIDER_ID, Name: 'MSGraph' }
        );
        const r2 = await ResolveNotificationCommunicationSender(SENDER_ID, activeProvider, CTX_USER);
        expect(r2.Success).toBe(false);
        expect(r2.ErrorMessage).toContain('vault offline');
    });

    it('rejects provider credential missing required provider-specific fields (e.g. SendGrid without apiKey)', async () => {
        getCredentialByIdMock.mockResolvedValue({ values: { unrelated: 'value' } });
        const provider = createProvider(
            {
                ID: SENDER_ID,
                Name: 'Misconfigured SendGrid',
                Status: 'Active',
                FromEmail: 'alerts@icf-example.org',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: CRED_ID,
            },
            { ID: PROVIDER_ID, Name: 'SendGrid' }
        );
        const res = await ResolveNotificationCommunicationSender(SENDER_ID, provider, CTX_USER);
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('apiKey');
    });
});
