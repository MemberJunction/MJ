import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BuildInboundLogIngressAttestation,
    BuildSignedAgentOutboundEmailHeaders,
    ClassifySmsComplianceKeyword,
    ComputeAgentOriginHeaderValue,
    EvaluateInboundEmailSenderAuth,
    ExtractTwilioMediaAttachments,
    InboundCommsProcessor,
    IsEndpointSuppressedForChannel,
    NormalizeInboundAddress,
    ResolveDefaultTrustedAuthservIdsForProvider,
    VerifyAgentOriginHeaderValue,
    VerifyInboundLogIngressAttestation,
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

        let failSuppressionSave = false;

        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Communication Logs') {
                    const match = savedLogs.find(
                        (l) => params.ExtraFilter?.includes(String(l.ProviderMessageID))
                    );
                    return { Success: true, Results: match ? [match] : [] };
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
                        Status: 'Pending',
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            if (!savedLogs.includes(row)) {
                                savedLogs.push(row);
                            }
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
                            if (failSuppressionSave) {
                                return false;
                            }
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

        // 6. Transient router failure leaves log In-Progress so retry is NOT swallowed by dedup
        let attempts = 0;
        const flakyRouter = vi.fn(async () => {
            attempts++;
            if (attempts === 1) {
                throw new Error('Transient DB timeout during wake scheduling');
            }
            return { Routed: true, ReasonCode: 'WAKE_SCHEDULED', Message: 'routed on retry' };
        });
        const retryPayload = {
            ProviderKey: 'twilio',
            CommunicationProviderID: PROVIDER_ID,
            CredentialID: null,
            BaseMessageTypeID: SMS_TYPE_ID,
            Channel: 'SMS' as const,
            ReceivedAtISO: '2026-12-05T00:03:00Z',
            Notification: {
                Kind: 'message' as const,
                ChangeType: 'created' as const,
                MessageIDs: ['SM0004'],
                Identifier: '+15550001111',
                Message: { From: '+15559998888', To: '+15550001111', Body: 'Retry me safely' },
            },
        };
        await expect(
            InboundCommsProcessor.Instance.ProcessInboundWorkItem(retryPayload, systemUser, {
                provider: md,
                router: flakyRouter,
            })
        ).rejects.toThrow(/Transient DB timeout/);
        // Attempt 2 must NOT be deduplicated; it reuses the In-Progress log and routes successfully!
        const retryOk = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(retryPayload, systemUser, {
            provider: md,
            router: flakyRouter,
        });
        expect(retryOk.Success).toBe(true);
        expect(retryOk.Deduplicated).toBe(false);
        expect(retryOk.RouteResult?.Routed).toBe(true);
        expect(flakyRouter).toHaveBeenCalledTimes(2);
        // Attempt 3 AFTER Complete IS deduplicated!
        const afterCompleteDup = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            retryPayload,
            systemUser,
            { provider: md, router: flakyRouter }
        );
        expect(afterCompleteDup.Deduplicated).toBe(true);
        expect(flakyRouter).toHaveBeenCalledTimes(2);

        // 7. Failed SMS STOP suppression Save fails closed (returns Success=false so WorkQueue retries)
        failSuppressionSave = true;
        const failedStopPayload = {
            ProviderKey: 'twilio',
            CommunicationProviderID: PROVIDER_ID,
            CredentialID: null,
            BaseMessageTypeID: SMS_TYPE_ID,
            Channel: 'SMS' as const,
            ReceivedAtISO: '2026-12-05T00:04:00Z',
            Notification: {
                Kind: 'message' as const,
                ChangeType: 'created' as const,
                MessageIDs: ['SM0005'],
                Identifier: '+15550001111',
                Message: { From: '+15559998888', To: '+15550001111', Body: 'STOP' },
            },
        };
        const failedStopRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            failedStopPayload,
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(failedStopRes.Success).toBe(false);
        expect(failedStopRes.HandledByCompliance).toBe(false);

        // Retry after DB recovers succeeds and records the suppression
        failSuppressionSave = false;
        const recoveredStopRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            failedStopPayload,
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(recoveredStopRes.Success).toBe(true);
        expect(recoveredStopRes.HandledByCompliance).toBe(true);
        expect(recoveredStopRes.Deduplicated).toBe(false);
    });

    it('strictly validates email sender auth and rejects mixed pass/fail, prefix-domain, and cross-clause dmarc=fail spoofs', () => {
        // SendGrid attack 1: mixed pass/fail
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', {
                SPF: 'pass',
                dkim: '{@evil.com : pass, @victim.com : fail}',
            }).Verified
        ).toBe(false);

        // SendGrid attack 2: prefix-domain spoof
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', {
                SPF: 'pass',
                dkim: '{@victim.com.evil.com : pass}',
            }).Verified
        ).toBe(false);

        // SendGrid legitimate exact domain pass
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', {
                SPF: 'pass',
                dkim: '{@victim.com : pass}',
            }).Verified
        ).toBe(true);

        // Authentication-Results attack 3: cross-clause dkim=pass + dmarc=fail for victim
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; spf=pass smtp.mailfrom=evil.com; dkim=pass header.d=evil.com; dmarc=fail header.from=victim.com',
            }).Verified
        ).toBe(false);

        // Authentication-Results attack 4: prefix-domain spoof in header.d
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results': 'mx.google.com; dkim=pass header.d=victim.com.evil.com',
            }).Verified
        ).toBe(false);

        // Authentication-Results legitimate exact aligned dmarc=pass
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dkim=pass header.d=victim.com; dmarc=pass header.from=victim.com',
            }).Verified
        ).toBe(true);

        // Missing auth -> fail closed
        expect(EvaluateInboundEmailSenderAuth('alice@victim.com').Verified).toBe(false);
    });

    it('F-32: enforces trusted authserv-id allowlist (via options or MJ_TRUSTED_EMAIL_AUTHSERV_IDS) and fails closed on spoofed/unrecognized MTAs', () => {
        const spoofedHeader = {
            'Authentication-Results':
                'evil.attacker.invalid; dmarc=pass header.from=victim.com; dkim=pass header.d=victim.com',
        };
        const googleHeader = {
            'Authentication-Results':
                'mx.google.com; dmarc=pass header.from=victim.com; dkim=pass header.d=victim.com',
        };
        const outlookHeader = {
            'Authentication-Results':
                'nam11-dm6-obe.outbound.protection.outlook.com; dmarc=pass header.from=victim.com',
        };

        // Explicit allowlist rejects spoofed authserv-id fail-closed
        const spoofedRes = EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, spoofedHeader, {
            TrustedAuthservIds: ['mx.google.com', '.protection.outlook.com'],
        });
        expect(spoofedRes.Verified).toBe(false);
        expect(spoofedRes.Detail).toContain('not in the trusted allowlist');

        // Explicit allowlist accepts exact match and leading-dot subdomain match
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, googleHeader, {
                TrustedAuthservIds: ['mx.google.com', '.protection.outlook.com'],
            }).Verified
        ).toBe(true);
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, outlookHeader, {
                TrustedAuthservIds: ['mx.google.com', '.protection.outlook.com'],
            }).Verified
        ).toBe(true);

        // Missing authserv-id or empty allowlist fails closed
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results': '; dmarc=pass header.from=victim.com',
            }, {
                TrustedAuthservIds: ['mx.google.com'],
            }).Verified
        ).toBe(false);
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, googleHeader, {
                TrustedAuthservIds: [],
            }).Verified
        ).toBe(false);
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, googleHeader, {
                RequireTrustedAuthservId: true,
            }).Verified
        ).toBe(false);

        // Environment variable MJ_TRUSTED_EMAIL_AUTHSERV_IDS enforces allowlist automatically
        const prevEnv = process.env['MJ_TRUSTED_EMAIL_AUTHSERV_IDS'];
        try {
            process.env['MJ_TRUSTED_EMAIL_AUTHSERV_IDS'] = 'mx.google.com, .protection.outlook.com';
            expect(EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, spoofedHeader).Verified).toBe(false);
            expect(EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, googleHeader).Verified).toBe(true);
            expect(EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, outlookHeader).Verified).toBe(true);
        } finally {
            if (prevEnv === undefined) {
                delete process.env['MJ_TRUSTED_EMAIL_AUTHSERV_IDS'];
            } else {
                process.env['MJ_TRUSTED_EMAIL_AUTHSERV_IDS'] = prevEnv;
            }
        }
    });

    it('IsEndpointSuppressedForChannel fails closed when endpoint lookup errors or throws', async () => {
        const failingProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => ({
                Success: false,
                Results: [],
                ErrorMessage: 'Transient database error',
            })),
        } as unknown as IMetadataProvider;

        const failedRes = await IsEndpointSuppressedForChannel(
            failingProvider,
            SMS_TYPE_ID,
            'SMS',
            '+15559998888',
            systemUser
        );
        expect(failedRes.Suppressed).toBe(true);
        expect(failedRes.Reason).toContain('failed closed');

        const throwingProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => {
                throw new Error('Connection reset');
            }),
        } as unknown as IMetadataProvider;

        const threwRes = await IsEndpointSuppressedForChannel(
            throwingProvider,
            SMS_TYPE_ID,
            'SMS',
            '+15559998888',
            systemUser
        );
        expect(threwRes.Suppressed).toBe(true);
        expect(threwRes.Reason).toContain('failed closed');

        // Positive control: empty endpoint lookup succeeds and returns Suppressed: false
        const emptyProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [],
            })),
        } as unknown as IMetadataProvider;

        const notFoundRes = await IsEndpointSuppressedForChannel(
            emptyProvider,
            SMS_TYPE_ID,
            'SMS',
            '+15559998888',
            systemUser
        );
        expect(notFoundRes.Suppressed).toBe(false);
    });

    it('signs and verifies ingress attestation with dedicated MJ_COMMS_ATTESTATION_SECRET and rejects tampered MACs', () => {
        const prevAttestation = process.env.MJ_COMMS_ATTESTATION_SECRET;
        const prevHmac = process.env.MJ_COMMS_HMAC_SECRET;
        try {
            process.env.MJ_COMMS_ATTESTATION_SECRET = 'dedicated-attestation-secret-1';
            delete process.env.MJ_COMMS_HMAC_SECRET;

            const attestation = BuildInboundLogIngressAttestation({
                CommunicationProviderID: PROVIDER_ID,
                ProviderKey: 'twilio',
                ProviderMessageID: 'SM-ATT-001',
                Channel: 'SMS',
                FromNormalized: '+15559998888',
                ToNormalized: '+15550001111',
                SenderAuthVerified: true,
                RecordedAtISO: '2026-12-06T00:00:00.000Z',
            });
            expect(attestation.AttestationMac).toMatch(/^[0-9a-f]{64}$/);

            const validLog = {
                Direction: 'Receiving' as const,
                CommunicationProviderID: PROVIDER_ID,
                ProviderMessageID: 'SM-ATT-001',
                ComplianceDecision: JSON.stringify(attestation),
            };
            expect(VerifyInboundLogIngressAttestation(validLog, '+15559998888', '+15550001111').Valid).toBe(true);

            // Tampered MAC fails closed
            const tamperedLog = {
                ...validLog,
                ComplianceDecision: JSON.stringify({ ...attestation, AttestationMac: '0'.repeat(64) }),
            };
            expect(VerifyInboundLogIngressAttestation(tamperedLog, '+15559998888', '+15550001111').Valid).toBe(false);

            // Unsigned attestation fails closed when MJ_COMMS_ATTESTATION_SECRET is configured
            const unsignedLog = {
                ...validLog,
                ComplianceDecision: JSON.stringify({ ...attestation, AttestationMac: undefined }),
            };
            expect(VerifyInboundLogIngressAttestation(unsignedLog, '+15559998888', '+15550001111').Valid).toBe(false);
        } finally {
            if (prevAttestation === undefined) {
                delete process.env.MJ_COMMS_ATTESTATION_SECRET;
            } else {
                process.env.MJ_COMMS_ATTESTATION_SECRET = prevAttestation;
            }
            if (prevHmac === undefined) {
                delete process.env.MJ_COMMS_HMAC_SECRET;
            } else {
                process.env.MJ_COMMS_HMAC_SECRET = prevHmac;
            }
        }
    });

    it('routes on envelope.to DeliveryRecipients (even when CCed) to every agent while preserving To/CC headers and StoredAttachments', async () => {
        const EMAIL_TYPE_ID = 'F9A5CCEC-6A37-EF11-86D4-000D3A4E707E';
        const savedLogs: Array<Record<string, unknown>> = [];
        const routedMessages: Array<Record<string, unknown>> = [];

        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Communication Logs') {
                    const match = savedLogs.find((l) => params.ExtraFilter?.includes(`'${String(l.ProviderMessageID)}'`));
                    return { Success: true, Results: match ? [match] : [] };
                }
                if (params.EntityName === 'MJ: Communication Endpoints') {
                    return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                }
                if (params.EntityName === 'MJ: Communication Provider Message Types') {
                    return { Success: true, Results: [{ ID: PMT_ID }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    ID: `${LOG_ID.slice(0, -1)}${savedLogs.length + 1}`,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (!savedLogs.includes(row)) savedLogs.push(row);
                        return true;
                    }),
                };
                return row;
            }),
        } as unknown as IMetadataProvider;

        const routerSpy = vi.fn(async (msg) => {
            routedMessages.push(msg as unknown as Record<string, unknown>);
            return { Routed: true, ReasonCode: 'ROUTED', Message: 'ok' };
        });

        const payload = {
            ProviderKey: 'sendgrid',
            CommunicationProviderID: PROVIDER_ID,
            CredentialID: null,
            BaseMessageTypeID: EMAIL_TYPE_ID,
            Channel: 'Email' as const,
            ReceivedAtISO: '2026-12-30T10:00:00Z',
            Notification: {
                Kind: 'message' as const,
                ChangeType: 'created' as const,
                MessageIDs: ['<multi-rcpt-1@icf-demo.org>'],
                Identifier: 'assistant@agents.icf-demo.org',
                DeliveryRecipients: ['assistant@agents.icf-demo.org', 'analyst@agents.icf-demo.org'],
                StoredAttachments: [
                    {
                        FileID: 'file-pdf-1',
                        FileName: 'brief.pdf',
                        ContentType: 'application/pdf',
                        SizeBytes: 1234,
                        Sha256Hex: 'a'.repeat(64),
                    },
                ],
                Message: {
                    From: 'Alex <alex@icf-demo.org>',
                    To: 'client@morecheese.example',
                    ToRecipients: ['client@morecheese.example'],
                    CCRecipients: ['assistant@agents.icf-demo.org', 'analyst@agents.icf-demo.org'],
                    Subject: 'Review project timeline',
                    Body: 'Please coordinate next steps.',
                    InternetMessageID: '<multi-rcpt-1@icf-demo.org>',
                    InReplyTo: '<parent-0@icf-demo.org>',
                    References: ['<parent-0@icf-demo.org>'],
                    Headers: {
                        'message-id': '<multi-rcpt-1@icf-demo.org>',
                        'auto-submitted': 'no',
                    },
                },
                RawData: {
                    SPF: 'pass',
                    dkim: '{@icf-demo.org : pass}',
                    envelopeFrom: 'alex@icf-demo.org',
                },
            },
        };

        const res = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(payload, systemUser, {
            provider: md,
            router: routerSpy,
        });
        expect(res.Success).toBe(true);
        expect(routerSpy).toHaveBeenCalledTimes(2);
        expect(routedMessages.map((m) => m.To)).toEqual([
            'assistant@agents.icf-demo.org',
            'analyst@agents.icf-demo.org',
        ]);
        expect(routedMessages[0].ToRecipients).toEqual(['client@morecheese.example']);
        expect(routedMessages[0].CCRecipients).toEqual(['assistant@agents.icf-demo.org', 'analyst@agents.icf-demo.org']);
        expect(routedMessages[0].SenderAuthVerified).toBe(true);
        expect(routedMessages[0].Attachments).toEqual([
            {
                FileID: 'file-pdf-1',
                FileName: 'brief.pdf',
                ContentType: 'application/pdf',
                SizeBytes: 1234,
                Sha256Hex: 'a'.repeat(64),
            },
        ]);

        // Re-delivering the exact same webhook deduplicates BOTH recipients
        const dupRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(payload, systemUser, {
            provider: md,
            router: routerSpy,
        });
        expect(dupRes.Success).toBe(true);
        expect(dupRes.Deduplicated).toBe(true);
        expect(routerSpy).toHaveBeenCalledTimes(2);
    });

    it('stores two identical replies with distinct Message-IDs separately and deduplicates repeated deliveries', async () => {
        const EMAIL_TYPE_ID = 'F9A5CCEC-6A37-EF11-86D4-000D3A4E707E';
        const savedLogs: Array<Record<string, unknown>> = [];
        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Communication Logs') {
                    const match = savedLogs.find((l) => params.ExtraFilter?.includes(`'${String(l.ProviderMessageID)}'`));
                    return { Success: true, Results: match ? [match] : [] };
                }
                if (params.EntityName === 'MJ: Communication Endpoints') {
                    return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                }
                if (params.EntityName === 'MJ: Communication Provider Message Types') {
                    return { Success: true, Results: [{ ID: PMT_ID }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    ID: `${LOG_ID.slice(0, -1)}${savedLogs.length + 1}`,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (!savedLogs.includes(row)) savedLogs.push(row);
                        return true;
                    }),
                };
                return row;
            }),
        } as unknown as IMetadataProvider;

        const routerSpy = vi.fn(async () => ({ Routed: true, ReasonCode: 'ROUTED', Message: 'ok' }));
        const makePayload = (msgId: string) => ({
            ProviderKey: 'sendgrid',
            CommunicationProviderID: PROVIDER_ID,
            CredentialID: null,
            BaseMessageTypeID: EMAIL_TYPE_ID,
            Channel: 'Email' as const,
            ReceivedAtISO: '2026-12-30T10:05:00Z',
            Notification: {
                Kind: 'message' as const,
                ChangeType: 'created' as const,
                MessageIDs: [msgId],
                Identifier: 'assistant@agents.icf-demo.org',
                DeliveryRecipients: ['assistant@agents.icf-demo.org'],
                Message: {
                    From: 'alex@icf-demo.org',
                    To: 'assistant@agents.icf-demo.org',
                    Subject: 'Re: Status',
                    Body: 'Sounds good.',
                    InternetMessageID: msgId,
                },
                RawData: { SPF: 'pass', dkim: '{@icf-demo.org : pass}' },
            },
        });

        const r1 = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(makePayload('<reply-a@icf-demo.org>'), systemUser, { provider: md, router: routerSpy });
        const r2 = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(makePayload('<reply-b@icf-demo.org>'), systemUser, { provider: md, router: routerSpy });
        const r2Dup = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(makePayload('<reply-b@icf-demo.org>'), systemUser, { provider: md, router: routerSpy });

        expect(r1.Deduplicated).toBe(false);
        expect(r2.Deduplicated).toBe(false);
        expect(r2Dup.Deduplicated).toBe(true);
        expect(savedLogs).toHaveLength(2);
        expect(routerSpy).toHaveBeenCalledTimes(2);
    });

    it('suppresses RFC 3834 auto-replies, bounces, and mailing lists (stores log, zero router wake) and signs/verifies X-MJ-Agent-Origin', async () => {
        const EMAIL_TYPE_ID = 'F9A5CCEC-6A37-EF11-86D4-000D3A4E707E';
        const savedLogs: Array<Record<string, unknown>> = [];
        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Communication Endpoints') return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                if (params.EntityName === 'MJ: Communication Provider Message Types') return { Success: true, Results: [{ ID: PMT_ID }] };
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    ID: `${LOG_ID.slice(0, -1)}${savedLogs.length + 1}`,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (!savedLogs.includes(row)) savedLogs.push(row);
                        return true;
                    }),
                };
                return row;
            }),
        } as unknown as IMetadataProvider;

        const routerSpy = vi.fn(async () => ({ Routed: true, ReasonCode: 'ROUTED', Message: 'ok' }));

        const autoRes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'sendgrid',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: EMAIL_TYPE_ID,
                Channel: 'Email',
                ReceivedAtISO: '2026-12-30T10:10:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['<ooo-1@icf-demo.org>'],
                    Identifier: 'assistant@agents.icf-demo.org',
                    DeliveryRecipients: ['assistant@agents.icf-demo.org'],
                    Message: {
                        From: 'alex@icf-demo.org',
                        To: 'assistant@agents.icf-demo.org',
                        Subject: 'Automatic reply: Out of Office',
                        Body: 'I am away until Monday.',
                        InternetMessageID: '<ooo-1@icf-demo.org>',
                        Headers: { 'auto-submitted': 'auto-replied' },
                    },
                    RawData: { SPF: 'pass', dkim: '{@icf-demo.org : pass}' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );

        expect(autoRes.Success).toBe(true);
        expect(autoRes.Message?.LoopSuppressed).toBe(true);
        expect(autoRes.RouteResult?.Routed).toBe(false);
        expect(autoRes.RouteResult?.ReasonCode).toBe('LOOP_SUPPRESSED');
        expect(routerSpy).not.toHaveBeenCalled();
        expect(savedLogs).toHaveLength(1);
        expect(savedLogs[0].Status).toBe('Complete');

        // Signed X-MJ-Agent-Origin round-trip + tamper rejection
        const secret = 'test-agent-origin-hmac-secret';
        const headers = BuildSignedAgentOutboundEmailHeaders({
            MessageID: '<agent-out-1@agents.icf-demo.org>',
            InReplyTo: '<parent-1@icf-demo.org>',
            References: ['<parent-1@icf-demo.org>'],
            AgentID: 'agent-uuid-1',
            ThreadHash: 'thread-hash-abc',
            HmacSecret: secret,
        });
        expect(headers['Auto-Submitted']).toBe('auto-replied');
        expect(headers['X-Auto-Response-Suppress']).toBe('All');
        const verified = VerifyAgentOriginHeaderValue(headers['X-MJ-Agent-Origin'], secret);
        expect(verified).toEqual({ Valid: true, AgentID: 'agent-uuid-1', ThreadHash: 'thread-hash-abc' });

        // Tampering with agentId or secret fails verification
        const forged = ComputeAgentOriginHeaderValue('agent-uuid-2', 'thread-hash-abc', 'wrong-secret');
        expect(VerifyAgentOriginHeaderValue(forged, secret).Valid).toBe(false);
        expect(VerifyAgentOriginHeaderValue(headers['X-MJ-Agent-Origin'].replace('agent-uuid-1', 'agent-uuid-9'), secret).Valid).toBe(false);
    });

    it('deduplicates Email deliveries identically whether grouped with other recipients or delivered solo, and scopes self-send suppression per recipient', async () => {
        const EMAIL_TYPE_ID = 'F9A5CCEC-6A37-EF11-86D4-000D3A4E707E';
        const savedLogs: Array<Record<string, unknown>> = [];
        const routedTo: string[] = [];

        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Communication Logs') {
                    const match = savedLogs.find((l) => params.ExtraFilter?.includes(`'${String(l.ProviderMessageID)}'`));
                    return { Success: true, Results: match ? [match] : [] };
                }
                if (params.EntityName === 'MJ: Communication Endpoints') return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                if (params.EntityName === 'MJ: Communication Provider Message Types') return { Success: true, Results: [{ ID: PMT_ID }] };
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async () => {
                const row: Record<string, unknown> = {
                    ID: `${LOG_ID.slice(0, -1)}${savedLogs.length + 1}`,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (!savedLogs.includes(row)) savedLogs.push(row);
                        return true;
                    }),
                };
                return row;
            }),
        } as unknown as IMetadataProvider;

        const routerSpy = vi.fn(async (msg) => {
            routedTo.push(msg.To);
            return { Routed: true, ReasonCode: 'ROUTED', Message: 'ok' };
        });

        // 1. Grouped delivery of <group-msg-1@icf-demo.org> to [agentA, agentB]
        await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'sendgrid',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: EMAIL_TYPE_ID,
                Channel: 'Email',
                ReceivedAtISO: '2026-12-30T11:00:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['<group-msg-1@icf-demo.org>'],
                    Identifier: 'agenta@agents.icf-demo.org',
                    DeliveryRecipients: ['agenta@agents.icf-demo.org', 'agentb@agents.icf-demo.org'],
                    Message: {
                        From: 'alex@icf-demo.org',
                        To: 'agenta@agents.icf-demo.org, agentb@agents.icf-demo.org',
                        Subject: 'Grouped delivery',
                        Body: 'Hello both',
                        InternetMessageID: '<group-msg-1@icf-demo.org>',
                    },
                    RawData: { SPF: 'pass', dkim: '{@icf-demo.org : pass}' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(routedTo).toEqual(['agenta@agents.icf-demo.org', 'agentb@agents.icf-demo.org']);

        // 2. Solo redelivery of the exact same Message-ID to ONLY [agentA] MUST deduplicate cleanly!
        const soloRedelivery = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'sendgrid',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: EMAIL_TYPE_ID,
                Channel: 'Email',
                ReceivedAtISO: '2026-12-30T11:00:05Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['<group-msg-1@icf-demo.org>'],
                    Identifier: 'agenta@agents.icf-demo.org',
                    DeliveryRecipients: ['agenta@agents.icf-demo.org'],
                    Message: {
                        From: 'alex@icf-demo.org',
                        To: 'agenta@agents.icf-demo.org, agentb@agents.icf-demo.org',
                        Subject: 'Grouped delivery',
                        Body: 'Hello both',
                        InternetMessageID: '<group-msg-1@icf-demo.org>',
                    },
                    RawData: { SPF: 'pass', dkim: '{@icf-demo.org : pass}' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(soloRedelivery.Deduplicated).toBe(true);
        expect(routedTo).toEqual(['agenta@agents.icf-demo.org', 'agentb@agents.icf-demo.org']);

        // 3. Self-send suppression: From=agentA delivered to [agentA, agentB] suppresses ONLY agentA and STILL routes agentB!
        routedTo.length = 0;
        const selfAndPeer = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'sendgrid',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: EMAIL_TYPE_ID,
                Channel: 'Email',
                ReceivedAtISO: '2026-12-30T11:05:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['<self-plus-peer@icf-demo.org>'],
                    Identifier: 'agenta@agents.icf-demo.org',
                    DeliveryRecipients: ['agenta@agents.icf-demo.org', 'agentb@agents.icf-demo.org'],
                    Message: {
                        From: 'agenta@agents.icf-demo.org',
                        To: 'agenta@agents.icf-demo.org, agentb@agents.icf-demo.org',
                        Subject: 'Handoff',
                        Body: 'Please review',
                        InternetMessageID: '<self-plus-peer@icf-demo.org>',
                    },
                    RawData: { SPF: 'pass', dkim: '{@agents.icf-demo.org : pass}' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(selfAndPeer.Success).toBe(true);
        expect(routedTo).toEqual(['agentb@agents.icf-demo.org']);
    });

    it('does NOT intercept bare "yes" as CTIA START when sender is not suppressed, and DOES revoke suppression when opted out', async () => {
        const savedLogs: Array<Record<string, unknown>> = [];
        const activeSuppressions: Array<{
            ID: string;
            Status: string;
            RevokedAt: Date | null;
            RevokedByUserID: string | null;
            Save: () => Promise<boolean>;
        }> = [];

        const md = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Communication Logs') {
                    const match = savedLogs.find((l) => params.ExtraFilter?.includes(`'${String(l.ProviderMessageID)}'`));
                    return { Success: true, Results: match ? [match] : [] };
                }
                if (params.EntityName === 'MJ: Communication Endpoints') return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                if (params.EntityName === 'MJ: Communication Provider Message Types') return { Success: true, Results: [{ ID: PMT_ID }] };
                if (params.EntityName === 'MJ: Communication Suppressions') {
                    return { Success: true, Results: activeSuppressions.filter((s) => s.Status === 'Active') };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Communication Suppressions') {
                    const supp = {
                        ID: 'supp-yes-1',
                        Status: 'Active',
                        RevokedAt: null as Date | null,
                        RevokedByUserID: null as string | null,
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            if (!activeSuppressions.includes(supp)) activeSuppressions.push(supp);
                            return true;
                        }),
                    };
                    return supp;
                }
                const row: Record<string, unknown> = {
                    ID: `${LOG_ID.slice(0, -1)}${savedLogs.length + 1}`,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (!savedLogs.includes(row)) savedLogs.push(row);
                        return true;
                    }),
                };
                return row;
            }),
        } as unknown as IMetadataProvider;

        const routerSpy = vi.fn(async () => ({ Routed: true, ReasonCode: 'ROUTED', Message: 'ok' }));

        // 1. Not suppressed: bare "yes" must NOT trigger CTIA resubscribe; routes normally
        const notSuppressed = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-30T12:00:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM-YES-1'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'yes' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(notSuppressed.HandledByCompliance).toBe(false);
        expect(notSuppressed.ComplianceReplyText).toBeNull();
        expect(routerSpy).toHaveBeenCalledTimes(1);

        // 2. After STOP creates an active suppression, bare "yes" DOES act as CTIA START and revokes it
        await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-30T12:01:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM-STOP-1'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'STOP' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(activeSuppressions[0].Status).toBe('Active');

        const suppressedYes = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
            {
                ProviderKey: 'twilio',
                CommunicationProviderID: PROVIDER_ID,
                CredentialID: null,
                BaseMessageTypeID: SMS_TYPE_ID,
                Channel: 'SMS',
                ReceivedAtISO: '2026-12-30T12:02:00Z',
                Notification: {
                    Kind: 'message',
                    ChangeType: 'created',
                    MessageIDs: ['SM-YES-2'],
                    Identifier: '+15550001111',
                    Message: { From: '+15559998888', To: '+15550001111', Body: 'yes' },
                },
            },
            systemUser,
            { provider: md, router: routerSpy }
        );
        expect(suppressedYes.HandledByCompliance).toBe(true);
        expect(suppressedYes.ComplianceAction).toBe('START');
        expect(activeSuppressions[0].Status).toBe('Revoked');
        expect(routerSpy).toHaveBeenCalledTimes(1);
    });

    it('ignores expired or other-sender suppressions for bare "yes" (does not intercept or revoke)', async () => {
        const otherSenderId = '99999999-9999-4999-8999-999999999999';
        const expiredSuppression = {
            ID: 'supp-expired',
            CommunicationEndpointID: 'ep-1',
            CommunicationSenderID: null,
            BaseMessageTypeID: 'sms-type',
            Reason: 'User Unsubscribe',
            Status: 'Active',
            ExpiresAt: new Date(Date.now() - 60_000),
            Save: vi.fn().mockResolvedValue(true),
        };
        const otherSenderSuppression = {
            ID: 'supp-other-sender',
            CommunicationEndpointID: 'ep-1',
            CommunicationSenderID: otherSenderId,
            BaseMessageTypeID: 'sms-type',
            Reason: 'User Unsubscribe',
            Status: 'Active',
            ExpiresAt: null,
            Save: vi.fn().mockResolvedValue(true),
        };
        const md = {
            async RunView(params: { EntityName: string }) {
                if (params.EntityName === 'MJ: Communication Suppressions') {
                    return { Success: true, Results: [expiredSuppression, otherSenderSuppression] };
                }
                if (params.EntityName === 'MJ: Communication Senders') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as import('@memberjunction/core').IMetadataProvider;
        const processor = InboundCommsProcessor.Instance as unknown as {
            handleSmsComplianceKeyword: (
                md: unknown,
                kw: string,
                bmt: string,
                ep: unknown,
                logId: string | null,
                user: unknown,
                isYes: boolean,
                providerId: string | null,
                dest: string | null
            ) => Promise<{ Success: boolean; Handled: boolean; ReplyText: string }>;
        };
        const res = await processor.handleSmsComplianceKeyword(
            md,
            'START',
            'sms-type',
            { ID: 'ep-1' },
            'log-1',
            { ID: 'user-1' },
            true,
            'prov-1',
            '+15550001111'
        );
        expect(res.Success).toBe(true);
        expect(res.Handled).toBe(false);
        expect(expiredSuppression.Save).not.toHaveBeenCalled();
        expect(otherSenderSuppression.Save).not.toHaveBeenCalled();
    });

    it('P1-9: strips RFC 5322 comments, uses lastIndexOf(@), and binds authserv-id to provider defaults/overrides in InboundCommsProcessor', async () => {
        // 1. RFC 5322 comments inside Authentication-Results cannot spoof alignment or inject synthetic clauses
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dmarc=pass (header.from=victim.com) header.from=evil.com',
            }).Verified
        ).toBe(false);
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dkim=pass (outer (header.d=victim.com) outer) header.d=evil.com',
            }).Verified
        ).toBe(false);
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; spf=pass (comment; dmarc=pass header.from=victim.com) smtp.mailfrom=evil.com',
            }).Verified
        ).toBe(false);

        // 2. Multi-@ local part extracts trailing domain via lastIndexOf('@')
        expect(
            EvaluateInboundEmailSenderAuth('"alice@victim.com"@evil.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dmarc=pass header.from=victim.com',
            }).Verified
        ).toBe(false);
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dmarc=pass header.from="alice@victim.com"@evil.com',
            }).Verified
        ).toBe(false);

        // 3. InboundCommsProcessor enforces provider-specific authserv-id binding & fails closed on empty/unset unknown providers
        const EMAIL_TYPE_ID = 'F9A5CCEC-6A37-EF11-86D4-000D3A4E707E';
        const makeEmailMd = () =>
            ({
                ProviderType: 'Database',
                RunView: vi.fn(async (params: { EntityName: string }) => {
                    if (params.EntityName === 'MJ: Communication Endpoints') return { Success: true, Results: [{ ID: ENDPOINT_ID }] };
                    if (params.EntityName === 'MJ: Communication Provider Message Types') return { Success: true, Results: [{ ID: PMT_ID }] };
                    return { Success: true, Results: [] };
                }),
                GetEntityObject: vi.fn(async () => ({
                    ID: LOG_ID,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => true),
                })),
            }) as unknown as IMetadataProvider;

        const runInboundEmail = async (
            providerKey: string,
            authResultsHeader: string,
            msgId: string,
            trustedAuthservIds?: readonly string[]
        ) => {
            const routerSpy = vi.fn(async () => ({ Routed: true, ReasonCode: 'ROUTED', Message: 'ok' }));
            const res = await InboundCommsProcessor.Instance.ProcessInboundWorkItem(
                {
                    ProviderKey: providerKey,
                    CommunicationProviderID: PROVIDER_ID,
                    CredentialID: null,
                    BaseMessageTypeID: EMAIL_TYPE_ID,
                    Channel: 'Email',
                    ReceivedAtISO: '2027-01-02T12:00:00Z',
                    Notification: {
                        Kind: 'message',
                        ChangeType: 'created',
                        MessageIDs: [msgId],
                        Identifier: 'agent@corp.example',
                        DeliveryRecipients: ['agent@corp.example'],
                        Message: {
                            From: 'alice@partner.example',
                            To: 'agent@corp.example',
                            Subject: 'Hello',
                            Body: 'Test',
                            InternetMessageID: msgId,
                            Headers: { 'authentication-results': authResultsHeader },
                        },
                    },
                },
                systemUser,
                { provider: makeEmailMd(), router: routerSpy, trustedAuthservIds }
            );
            return res.Message?.SenderAuthVerified;
        };

        // Gmail accepts mx.google.com, rejects spoofed MTA and Outlook MTA
        expect(
            await runInboundEmail('gmail', 'mx.google.com; dmarc=pass header.from=partner.example', '<p19-1@ex>')
        ).toBe(true);
        expect(
            await runInboundEmail('gmail', 'evil.attacker.invalid; dmarc=pass header.from=partner.example', '<p19-2@ex>')
        ).toBe(false);
        expect(
            await runInboundEmail(
                'gmail',
                'nam11.outbound.protection.outlook.com; dmarc=pass header.from=partner.example',
                '<p19-3@ex>'
            )
        ).toBe(false);

        // MSGraph accepts *.protection.outlook.com, rejects mx.google.com
        expect(
            await runInboundEmail(
                'msgraph',
                'nam11.outbound.protection.outlook.com; dmarc=pass header.from=partner.example',
                '<p19-4@ex>'
            )
        ).toBe(true);
        expect(
            await runInboundEmail('msgraph', 'mx.google.com; dmarc=pass header.from=partner.example', '<p19-5@ex>')
        ).toBe(false);

        // Explicit empty trustedAuthservIds fails closed even on Gmail; unknown provider without allowlist fails closed
        expect(
            await runInboundEmail('gmail', 'mx.google.com; dmarc=pass header.from=partner.example', '<p19-6@ex>', [])
        ).toBe(false);
        expect(
            await runInboundEmail('custom-smtp', 'relay.custom.example; dmarc=pass header.from=partner.example', '<p19-7@ex>')
        ).toBe(false);
        expect(
            await runInboundEmail(
                'custom-smtp',
                'relay.custom.example; dmarc=pass header.from=partner.example',
                '<p19-8@ex>',
                ['relay.custom.example']
            )
        ).toBe(true);
    });

    it('P1-8: rejects RFC 8601 quoted semicolon forgery and resolves Microsoft Graph / MS Graph / Google Mail authserv-id aliases', () => {
        // 1. Provider aliases resolve to expected default trusted authserv-id allowlists
        expect(ResolveDefaultTrustedAuthservIdsForProvider('Microsoft Graph')).toEqual([
            '.protection.outlook.com',
            '.outlook.com',
        ]);
        expect(ResolveDefaultTrustedAuthservIdsForProvider('microsoft graph')).toEqual([
            '.protection.outlook.com',
            '.outlook.com',
        ]);
        expect(ResolveDefaultTrustedAuthservIdsForProvider('MS Graph')).toEqual([
            '.protection.outlook.com',
            '.outlook.com',
        ]);
        expect(ResolveDefaultTrustedAuthservIdsForProvider('Google Mail')).toEqual([
            'mx.google.com',
            '.google.com',
        ]);
        expect(ResolveDefaultTrustedAuthservIdsForProvider('google mail')).toEqual([
            'mx.google.com',
            '.google.com',
        ]);

        // 2. Quoted semicolon inside smtp.mailfrom cannot forge a synthetic dkim=pass or dmarc=pass clause
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; spf=pass smtp.mailfrom="x; dkim=pass header.d=victim.com x"@evil.com',
            }, { ProviderKey: 'Google Mail', RequireTrustedAuthservId: true }).Verified
        ).toBe(false);

        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'nam11-dm6-obe.outbound.protection.outlook.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=victim.com x"@evil.com',
            }, { ProviderKey: 'Microsoft Graph', RequireTrustedAuthservId: true }).Verified
        ).toBe(false);

        // 3. Backslash-escaped quote inside quoted string cannot close the quote early to inject a clause
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; spf=pass smtp.mailfrom="x\\"; dkim=pass header.d=victim.com x"@evil.com',
            }, { ProviderKey: 'Gmail', RequireTrustedAuthservId: true }).Verified
        ).toBe(false);

        // 4. Quoted token containing a spoofed property assignment cannot spoof header.d
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dkim=pass header.i="x header.d=victim.com x"@evil.com',
            }, { ProviderKey: 'Gmail', RequireTrustedAuthservId: true }).Verified
        ).toBe(false);

        // 5. Unclosed double quote cannot swallow a subsequent dmarc=fail clause
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; dkim=pass header.d=victim.com; spf=pass smtp.mailfrom="unclosed; dmarc=fail header.from=victim.com',
            }, { ProviderKey: 'Gmail', RequireTrustedAuthservId: true }).Verified
        ).toBe(false);

        // 6. Positive controls: legitimate headers with escaped backslash before closing quote and provider aliases succeed
        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'mx.google.com; spf=pass smtp.mailfrom="x\\\\"; dkim=pass header.d=victim.com',
            }, { ProviderKey: 'Google Mail', RequireTrustedAuthservId: true }).Verified
        ).toBe(true);

        expect(
            EvaluateInboundEmailSenderAuth('alice@victim.com', undefined, {
                'Authentication-Results':
                    'nam11-dm6-obe.outbound.protection.outlook.com; dmarc=pass header.from=victim.com',
            }, { ProviderKey: 'Microsoft Graph', RequireTrustedAuthservId: true }).Verified
        ).toBe(true);
    });
});
