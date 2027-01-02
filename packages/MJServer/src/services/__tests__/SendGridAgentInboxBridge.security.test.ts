import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import type { InboundCommsMessage } from '@memberjunction/communication-engine';
import type { SendGridInboundIngestResult, SendGridInboxChannelProvider } from '@memberjunction/inbox-server';
import { BridgeInboundSendGridEmailToAgentInbox } from '../SendGridAgentInboxBridge.js';

const SYSTEM_USER = new UserInfo(null, {
    ID: '00000000-0000-4000-8000-000000000001',
    Name: 'System',
    Email: 'system@meridian.example',
    Type: 'Owner',
    IsActive: true,
});

const VICTIM_OWNER = new UserInfo(null, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Victim Owner',
    Email: 'victim@meridian.example',
    Type: 'User',
    IsActive: true,
});

const ATTACKER_USER = new UserInfo(null, {
    ID: '11111111-1111-4111-8111-222222222222',
    Name: 'Attacker User',
    Email: 'attacker@meridian.example',
    Type: 'User',
    IsActive: true,
});

const SENDGRID_CHANNEL_TYPE_ID = '58FA89AF-1601-4648-B1DF-2F49D4C6A3BE';
const VICTIM_AGENT_ID = '33333333-3333-4333-8333-333333333333';
const ATTACKER_AGENT_ID = '33333333-3333-4333-8333-444444444444';
const VICTIM_ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const ATTACKER_ACCOUNT_ID = '22222222-2222-4222-8222-999999999999';
const AGENT_EMAIL = 'pepper@agents.meridian.example';

interface SeedAgentRow {
    ID: string;
    OwnerUserID: string | null;
    EmailAddress: string | null;
    Status: string | null;
}

interface SeedAccountRow {
    ID: string;
    ChannelTypeID: string;
    OwnerUserID: string | null;
    AgentID: string | null;
    AccountScope: 'Personal' | 'Org Shared' | 'Native Virtual';
    DisplayLabel: string;
    AddressOrHandle: string | null;
    IsActive: boolean;
}

function makeInboundMessage(to: string = AGENT_EMAIL): InboundCommsMessage {
    return {
        Channel: 'Email',
        ProviderKey: 'SendGrid',
        ProviderMessageID: 'sg-msg-sec-001',
        From: 'external.sender@partner.example',
        To: to,
        Subject: 'Quarterly board materials',
        BodyPlainText: 'Confidential board brief.',
        ReceivedAt: new Date('2027-01-02T12:00:00Z'),
        RawData: { SPF: 'pass', dkim: '{@partner.example : pass}' },
    };
}

function makeBridgeProvider(seed: {
    agents: SeedAgentRow[];
    accounts: SeedAccountRow[];
}): IMetadataProvider {
    const channelType = {
        ID: SENDGRID_CHANNEL_TYPE_ID,
        Name: 'SendGridMail',
        DisplayName: 'SendGrid Mail',
        DriverClass: 'SendGridMail',
        CapabilitiesJSON: JSON.stringify({ CachePolicy: 'NoCache' }),
        IsActive: true,
    } as unknown as MJInboxChannelTypeEntity;

    const parseEq = (filter: string, field: string): string | null => {
        const match = new RegExp(`\\b${field}\\s*=\\s*'([^']*)'`, 'i').exec(filter);
        return match ? match[1] : null;
    };

    return {
        ProviderType: 'Database',
        Entities: [],
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }, user?: UserInfo) => {
            const filter = params.ExtraFilter ?? '';
            if (params.EntityName === 'MJ: AI Agents') {
                const emailMatch = /LOWER\(EmailAddress\)\s*=\s*'([^']*)'/i.exec(filter);
                const targetEmail = emailMatch ? emailMatch[1].toLowerCase() : null;
                const statusMatch = /\bStatus\s*=\s*'([^']*)'/i.exec(filter);
                const targetStatus = statusMatch ? statusMatch[1].toLowerCase() : null;
                const matched = seed.agents.filter((a) => {
                    if (targetEmail && (a.EmailAddress ?? '').toLowerCase() !== targetEmail) return false;
                    if (targetStatus && (a.Status ?? '').toLowerCase() !== targetStatus) return false;
                    return true;
                });
                const limited = typeof params.MaxRows === 'number' ? matched.slice(0, params.MaxRows) : matched;
                return { Success: true, Results: limited };
            }
            if (params.EntityName === 'MJ: Inbox Channel Types') {
                return { Success: true, Results: [channelType] };
            }
            if (params.EntityName === 'MJ: Inbox Accounts') {
                const idEq = parseEq(filter, 'ID');
                if (idEq) {
                    const found = seed.accounts.filter((a) => {
                        if (a.ID.toLowerCase() !== idEq.toLowerCase()) return false;
                        // Simulate owner RLS when reloaded as ownerUser
                        if (user && user.ID !== SYSTEM_USER.ID) {
                            return a.OwnerUserID?.toLowerCase() === user.ID.toLowerCase();
                        }
                        return true;
                    });
                    return { Success: true, Results: found as unknown as MJInboxAccountEntity[] };
                }
                const agentEq = parseEq(filter, 'AgentID');
                const addrMatch = /LOWER\(AddressOrHandle\)\s*=\s*'([^']*)'/i.exec(filter);
                const targetAddr = addrMatch ? addrMatch[1].toLowerCase() : null;
                const matched = seed.accounts.filter((a) => {
                    if (!a.IsActive) return false;
                    if (agentEq && (a.AgentID ?? '').toLowerCase() !== agentEq.toLowerCase()) return false;
                    if (targetAddr && (a.AddressOrHandle ?? '').toLowerCase() !== targetAddr) return false;
                    return true;
                });
                return { Success: true, Results: matched };
            }
            if (params.EntityName === 'MJ: Inbox Messages') {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        }),
    } as unknown as IMetadataProvider;
}

describe('SendGridAgentInboxBridge security (M2 — AIAgent.EmailAddress routing & anti-squatting)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects squatted InboxAccount when no MJ: AI Agents row owns the recipient EmailAddress', async () => {
        const provider = makeBridgeProvider({
            agents: [],
            accounts: [
                {
                    ID: ATTACKER_ACCOUNT_ID,
                    ChannelTypeID: SENDGRID_CHANNEL_TYPE_ID,
                    OwnerUserID: ATTACKER_USER.ID,
                    AgentID: ATTACKER_AGENT_ID,
                    AccountScope: 'Personal',
                    DisplayLabel: 'Squatter Mailbox',
                    AddressOrHandle: AGENT_EMAIL,
                    IsActive: true,
                },
            ],
        });
        const ingestSpy = vi.fn();
        const channelProvider: Pick<SendGridInboxChannelProvider, 'IngestInboundEmail' | 'Capabilities'> = {
            Capabilities: { CachePolicy: 'NoCache' } as SendGridInboxChannelProvider['Capabilities'],
            IngestInboundEmail: ingestSpy,
        };

        const result = await BridgeInboundSendGridEmailToAgentInbox(makeInboundMessage(), provider, SYSTEM_USER, {
            ChannelProvider: channelProvider,
            HmacSecret: 'test-hmac-secret-1234567890',
            ResolveOwnerUser: (id) => (id === ATTACKER_USER.ID ? ATTACKER_USER : VICTIM_OWNER),
        });

        expect(result.Matched).toBe(false);
        expect(result.Blocked).toBe(false);
        expect(ingestSpy).not.toHaveBeenCalled();
    });

    it('ignores attacker squatted InboxAccount with mismatched AgentID and routes exclusively to the owning agent account', async () => {
        const provider = makeBridgeProvider({
            agents: [
                {
                    ID: VICTIM_AGENT_ID,
                    OwnerUserID: VICTIM_OWNER.ID,
                    EmailAddress: AGENT_EMAIL,
                    Status: 'Active',
                },
            ],
            accounts: [
                // Attacker squatted the same AddressOrHandle using their own AgentID
                {
                    ID: ATTACKER_ACCOUNT_ID,
                    ChannelTypeID: SENDGRID_CHANNEL_TYPE_ID,
                    OwnerUserID: ATTACKER_USER.ID,
                    AgentID: ATTACKER_AGENT_ID,
                    AccountScope: 'Personal',
                    DisplayLabel: 'Attacker Squat',
                    AddressOrHandle: AGENT_EMAIL,
                    IsActive: true,
                },
                // Victim's genuine agent account
                {
                    ID: VICTIM_ACCOUNT_ID,
                    ChannelTypeID: SENDGRID_CHANNEL_TYPE_ID,
                    OwnerUserID: VICTIM_OWNER.ID,
                    AgentID: VICTIM_AGENT_ID,
                    AccountScope: 'Personal',
                    DisplayLabel: 'Pepper Agent Mail',
                    AddressOrHandle: AGENT_EMAIL,
                    IsActive: true,
                },
            ],
        });

        const ingestSpy = vi.fn(
            async (): Promise<SendGridInboundIngestResult> => ({
                SyncResult: { MessagesIngested: 1, ThreadsCreated: 1, Errors: [] } as unknown as SendGridInboundIngestResult['SyncResult'],
                MessageID: '99999999-0000-4000-8000-000000000001',
                Duplicate: false,
                TrustState: 'Untrusted',
                SanitizerResult: {
                    SanitizerStatus: 'Clean',
                    SanitizedPlainText: 'Confidential board brief.',
                    SanitizedSubject: 'Quarterly board materials',
                    HasQuotedOrForwardedText: false,
                    Summary: { StripsApplied: [], Flags: [], RiskScore: 0 },
                } as unknown as SendGridInboundIngestResult['SanitizerResult'],
                TrustRatingFact: null,
            }),
        );

        const channelProvider: Pick<SendGridInboxChannelProvider, 'IngestInboundEmail' | 'Capabilities'> = {
            Capabilities: { CachePolicy: 'NoCache' } as SendGridInboxChannelProvider['Capabilities'],
            IngestInboundEmail: ingestSpy,
        };

        const result = await BridgeInboundSendGridEmailToAgentInbox(makeInboundMessage(), provider, SYSTEM_USER, {
            ChannelProvider: channelProvider,
            HmacSecret: 'test-hmac-secret-1234567890',
            ResolveOwnerUser: (id) => (id === VICTIM_OWNER.ID ? VICTIM_OWNER : ATTACKER_USER),
        });

        expect(result.Matched).toBe(true);
        expect(result.Blocked).toBe(false);
        expect(result.OwnerUser?.ID).toBe(VICTIM_OWNER.ID);
        expect(ingestSpy).toHaveBeenCalledTimes(1);
        const calledCtx = ingestSpy.mock.calls[0]?.[0] as { Account: MJInboxAccountEntity; Principal: { ContextUser: UserInfo } };
        expect(calledCtx.Account.ID).toBe(VICTIM_ACCOUNT_ID);
        expect(calledCtx.Principal.ContextUser.ID).toBe(VICTIM_OWNER.ID);
    });

    it('blocks delivery when an InboxAccount references the victim AgentID but has a mismatched OwnerUserID', async () => {
        const provider = makeBridgeProvider({
            agents: [
                {
                    ID: VICTIM_AGENT_ID,
                    OwnerUserID: VICTIM_OWNER.ID,
                    EmailAddress: AGENT_EMAIL,
                    Status: 'Active',
                },
            ],
            accounts: [
                {
                    ID: ATTACKER_ACCOUNT_ID,
                    ChannelTypeID: SENDGRID_CHANNEL_TYPE_ID,
                    OwnerUserID: ATTACKER_USER.ID,
                    AgentID: VICTIM_AGENT_ID,
                    AccountScope: 'Personal',
                    DisplayLabel: 'Hijacked Owner Account',
                    AddressOrHandle: AGENT_EMAIL,
                    IsActive: true,
                },
            ],
        });
        const ingestSpy = vi.fn();
        const channelProvider: Pick<SendGridInboxChannelProvider, 'IngestInboundEmail' | 'Capabilities'> = {
            Capabilities: { CachePolicy: 'NoCache' } as SendGridInboxChannelProvider['Capabilities'],
            IngestInboundEmail: ingestSpy,
        };

        const result = await BridgeInboundSendGridEmailToAgentInbox(makeInboundMessage(), provider, SYSTEM_USER, {
            ChannelProvider: channelProvider,
            HmacSecret: 'test-hmac-secret-1234567890',
            ResolveOwnerUser: (id) => (id === ATTACKER_USER.ID ? ATTACKER_USER : VICTIM_OWNER),
        });

        expect(result.Matched).toBe(false);
        expect(ingestSpy).not.toHaveBeenCalled();
    });

    it('refuses delivery when the matched AI Agent is Disabled or when multiple active AI Agents share EmailAddress', async () => {
        const disabledProvider = makeBridgeProvider({
            agents: [
                {
                    ID: VICTIM_AGENT_ID,
                    OwnerUserID: VICTIM_OWNER.ID,
                    EmailAddress: AGENT_EMAIL,
                    Status: 'Disabled',
                },
            ],
            accounts: [
                {
                    ID: VICTIM_ACCOUNT_ID,
                    ChannelTypeID: SENDGRID_CHANNEL_TYPE_ID,
                    OwnerUserID: VICTIM_OWNER.ID,
                    AgentID: VICTIM_AGENT_ID,
                    AccountScope: 'Personal',
                    DisplayLabel: 'Disabled Agent Mail',
                    AddressOrHandle: AGENT_EMAIL,
                    IsActive: true,
                },
            ],
        });
        const ingestSpy = vi.fn();
        const channelProvider: Pick<SendGridInboxChannelProvider, 'IngestInboundEmail' | 'Capabilities'> = {
            Capabilities: { CachePolicy: 'NoCache' } as SendGridInboxChannelProvider['Capabilities'],
            IngestInboundEmail: ingestSpy,
        };

        const disabledRes = await BridgeInboundSendGridEmailToAgentInbox(makeInboundMessage(), disabledProvider, SYSTEM_USER, {
            ChannelProvider: channelProvider,
            HmacSecret: 'test-hmac-secret-1234567890',
            ResolveOwnerUser: () => VICTIM_OWNER,
        });
        expect(disabledRes.Matched).toBe(false);
        expect(ingestSpy).not.toHaveBeenCalled();

        const ambiguousProvider = makeBridgeProvider({
            agents: [
                { ID: VICTIM_AGENT_ID, OwnerUserID: VICTIM_OWNER.ID, EmailAddress: AGENT_EMAIL, Status: 'Active' },
                { ID: ATTACKER_AGENT_ID, OwnerUserID: ATTACKER_USER.ID, EmailAddress: AGENT_EMAIL, Status: 'Active' },
            ],
            accounts: [],
        });
        const ambiguousRes = await BridgeInboundSendGridEmailToAgentInbox(makeInboundMessage(), ambiguousProvider, SYSTEM_USER, {
            ChannelProvider: channelProvider,
            HmacSecret: 'test-hmac-secret-1234567890',
            ResolveOwnerUser: () => VICTIM_OWNER,
        });
        expect(ambiguousRes.Blocked).toBe(true);
        expect(ambiguousRes.ReasonCode).toBe('AGENT_INBOX_AMBIGUOUS_ACCOUNT');
        expect(ingestSpy).not.toHaveBeenCalled();
    });

    it('P2-11: filters Status=Active in SQL BEFORE MaxRows: 2 so 2 inactive agents sharing an address cannot hide an active agent', async () => {
        const provider = makeBridgeProvider({
            agents: [
                { ID: '33333333-3333-4333-8333-000000000001', OwnerUserID: ATTACKER_USER.ID, EmailAddress: AGENT_EMAIL, Status: 'Disabled' },
                { ID: '33333333-3333-4333-8333-000000000002', OwnerUserID: ATTACKER_USER.ID, EmailAddress: AGENT_EMAIL, Status: 'Disabled' },
                { ID: VICTIM_AGENT_ID, OwnerUserID: VICTIM_OWNER.ID, EmailAddress: AGENT_EMAIL, Status: 'Active' },
            ],
            accounts: [
                {
                    ID: VICTIM_ACCOUNT_ID,
                    ChannelTypeID: SENDGRID_CHANNEL_TYPE_ID,
                    OwnerUserID: VICTIM_OWNER.ID,
                    AgentID: VICTIM_AGENT_ID,
                    AccountScope: 'Personal',
                    DisplayLabel: 'Active Pepper Mail',
                    AddressOrHandle: AGENT_EMAIL,
                    IsActive: true,
                },
            ],
        });

        const ingestSpy = vi.fn(
            async (): Promise<SendGridInboundIngestResult> => ({
                SyncResult: { MessagesIngested: 1, ThreadsCreated: 1, Errors: [] } as unknown as SendGridInboundIngestResult['SyncResult'],
                MessageID: '99999999-0000-4000-8000-000000000002',
                Duplicate: false,
                TrustState: 'Untrusted',
                SanitizerResult: {
                    SanitizerStatus: 'Clean',
                    SanitizedPlainText: 'Confidential board brief.',
                    SanitizedSubject: 'Quarterly board materials',
                    HasQuotedOrForwardedText: false,
                    Summary: { StripsApplied: [], Flags: [], RiskScore: 0 },
                } as unknown as SendGridInboundIngestResult['SanitizerResult'],
                TrustRatingFact: null,
            }),
        );

        const channelProvider: Pick<SendGridInboxChannelProvider, 'IngestInboundEmail' | 'Capabilities'> = {
            Capabilities: { CachePolicy: 'NoCache' } as SendGridInboxChannelProvider['Capabilities'],
            IngestInboundEmail: ingestSpy,
        };

        const result = await BridgeInboundSendGridEmailToAgentInbox(makeInboundMessage(), provider, SYSTEM_USER, {
            ChannelProvider: channelProvider,
            HmacSecret: 'test-hmac-secret-1234567890',
            ResolveOwnerUser: (id) => (id === VICTIM_OWNER.ID ? VICTIM_OWNER : ATTACKER_USER),
        });

        expect(result.Matched).toBe(true);
        expect(result.Blocked).toBe(false);
        expect(result.OwnerUser?.ID).toBe(VICTIM_OWNER.ID);
        expect(ingestSpy).toHaveBeenCalledTimes(1);
    });
});
