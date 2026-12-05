import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ClassifySmsComplianceKeyword,
    ExtractTwilioMediaAttachments,
    InboundCommsProcessor,
    IsEndpointSuppressedForChannel,
    NormalizeInboundAddress,
} from '../index';

const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';
const SMS_TYPE_ID = 'FBA5CCEC-6A37-EF11-86D4-000D3A4E707E';
const PMT_ID = '22222222-2222-4222-8222-222222222222';
const ENDPOINT_ID = '33333333-3333-4333-8333-333333333333';
const LOG_ID = '44444444-4444-4444-8444-444444444444';

const systemUser = { ID: '99999999-9999-4999-8999-999999999999', Name: 'System', Type: 'Owner' } as unknown as UserInfo;

describe('InboundCommsTypes & InboundCommsProcessor', () => {
    it('classifies CTIA SMS compliance keywords accurately without false positives on normal sentences', () => {
        expect(ClassifySmsComplianceKeyword('STOP')).toBe('STOP');
        expect(ClassifySmsComplianceKeyword('  stop! ')).toBe('STOP');
        expect(ClassifySmsComplianceKeyword('unsubscribe')).toBe('STOP');
        expect(ClassifySmsComplianceKeyword('HELP')).toBe('HELP');
        expect(ClassifySmsComplianceKeyword('Start')).toBe('START');
        expect(ClassifySmsComplianceKeyword('Please stop the deploy')).toBeNull();
        expect(ClassifySmsComplianceKeyword('Can you help me with Q3?')).toBeNull();
    });

    it('normalizes Email and E.164 SMS addresses and extracts Twilio MMS media attachments', () => {
        expect(NormalizeInboundAddress('Email', 'Alice Smith <Alice@Example.COM>')).toBe('alice@example.com');
        expect(NormalizeInboundAddress('SMS', '(555) 234-5678')).toBe('+15552345678');
        expect(NormalizeInboundAddress('SMS', '+44 20 7946 0958')).toBe('+442079460958');

        const media = ExtractTwilioMediaAttachments({
            NumMedia: '2',
            MediaUrl0: 'https://api.twilio.com/media/1',
            MediaContentType0: 'image/jpeg',
            MediaUrl1: 'https://api.twilio.com/media/2',
            MediaContentType1: 'application/pdf',
        });
        expect(media).toEqual([
            { Url: 'https://api.twilio.com/media/1', ContentType: 'image/jpeg' },
            { Url: 'https://api.twilio.com/media/2', ContentType: 'application/pdf' },
        ]);
    });

    it('deduplicates by ProviderMessageID, handles SMS STOP/START suppressions before routing, and checks suppression before send', async () => {
        const savedLogs: Array<Record<string, unknown>> = [];
        const savedSuppressions: Array<{
            ID: string;
            CommunicationEndpointID: string;
            BaseMessageTypeID: string | null;
            Reason: string;
            Status: string;
            RevokedAt?: Date | null;
            RevokedByUserID?: string | null;
            Save: () => Promise<boolean>;
        }> = [];

        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Communication Logs') {
                    const match = savedLogs.find(
                        (l) => params.ExtraFilter?.includes(String(l.ProviderMessageID))
                    );
                    return { Success: true, Results: match ? [{ ID: match.ID }] : [] };
                }
                if (params.EntityName === 'MJ: Communication Endpoints') {
                    return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                }
                if (params.EntityName === 'MJ: Communication Provider Message Types') {
                    return { Success: true, Results: [{ ID: PMT_ID }] };
                }
                if (params.EntityName === 'MJ: Communication Suppressions') {
                    const active = savedSuppressions.filter((s) => s.Status === 'Active');
                    return { Success: true, Results: active };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Communication Logs') {
                    const row: Record<string, unknown> = {
                        ID: `${LOG_ID.slice(0, -1)}${savedLogs.length + 1}`,
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            savedLogs.push({ ...row });
                            return true;
                        }),
                    };
                    return row;
                }
                if (entityName === 'MJ: Communication Suppressions') {
                    const supp = {
                        ID: '55555555-5555-4555-8555-555555555555',
                        CommunicationEndpointID: ENDPOINT_ID,
                        BaseMessageTypeID: SMS_TYPE_ID,
                        Reason: 'User Unsubscribe',
                        Status: 'Active',
                        RevokedAt: null as Date | null,
                        RevokedByUserID: null as string | null,
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            if (!savedSuppressions.includes(supp)) {
                                savedSuppressions.push(supp);
                            }
                            return true;
                        }),
                    };
                    return supp;
                }
                return { NewRecord: vi.fn(), Save: vi.fn(async () => true) };
            }),
        } as unknown as IMetadataProvider;

        const routerSpy = vi.fn(async () => ({ Routed: true, ReasonCode: 'ROUTED', Message: 'ok' }));

        // 1. STOP keyword creates suppression and does NOT call router
        const stopRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-05T00:00:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM0001'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'STOP' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(stopRes.Success).toBe(true);
        expect(stopRes.HandledByCompliance).toBe(true);
        expect(stopRes.ComplianceAction).toBe('STOP');
        expect(routerSpy).not.toHaveBeenCalled();
        expect(savedSuppressions).toHaveLength(1);
        expect(savedSuppressions[0].Status).toBe('Active');

        // 2. Outbound SMS suppression check now blocks '+15559998888'
        const suppressedCheck = await IsEndpointSuppressedForChannel(
            md,
            SMS_TYPE_ID,
            'SMS',
            '+15559998888',
            systemUser
        );
        expect(suppressedCheck.Suppressed).toBe(true);

        // 3. Duplicate ProviderMessageID 'SM0001' is deduplicated cleanly
        const dupRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-05T00:00:01Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM0001'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'STOP' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(dupRes.Success).toBe(true);
        expect(dupRes.Deduplicated).toBe(true);

        // 4. START keyword revokes suppression and re-enables outbound SMS
        const startRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-05T00:01:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM0002'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'START' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(startRes.HandledByCompliance).toBe(true);
        expect(startRes.ComplianceAction).toBe('START');
        expect(savedSuppressions[0].Status).toBe('Revoked');

        const afterStart = await IsEndpointSuppressedForChannel(
            md,
            SMS_TYPE_ID,
            'SMS',
            '+15559998888',
            systemUser
        );
        expect(afterStart.Suppressed).toBe(false);

        // 5. Normal SMS routes to the registered router with Direction='Receiving' log ID
        const normalRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-05T00:02:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM0003'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'Move board meeting to Friday' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(normalRes.Success).toBe(true);
        expect(normalRes.HandledByCompliance).toBe(false);
        expect(routerSpy).toHaveBeenCalledTimes(1);
        expect(normalRes.Message?.Body).toBe('Move board meeting to Friday');
        expect(normalRes.CommunicationLogID).toBeTruthy();
    });
});
