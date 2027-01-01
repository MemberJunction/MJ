import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BuildPoliteDeclineHeaders,
    EvaluatePoliteDeclineEligibility,
    ExecutePoliteDeclineIfEligible,
    POLITE_DECLINE_FIXED_BODY,
    POLITE_DECLINE_FIXED_SUBJECT,
    type PoliteDeclineDispatchPayload,
} from '../helpers/AgentPoliteDeclineService';
import { ResolveColleagueStatusForSender } from '../helpers/AgentInboxOrgPolicyHelper';
import { AgentChannelSafetyGuard } from '../AgentChannelSafetyGuard';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const MOCK_USER = { ID: OWNER_ID, Name: 'Owner', Email: 'owner@team.example.org', IsActive: true } as unknown as UserInfo;

function makeInMemoryLedgerProvider() {
    interface LedgerRow {
        AgentID: string;
        OwnerUserID: string;
        ChannelKey: string;
        BucketType: string;
        BucketKey: string;
        WindowStart: Date;
        WindowEnd: Date;
        EventCount: number;
        SpendUSD: number;
        NewRecord: () => void;
        Save: () => Promise<boolean>;
    }
    const rows: LedgerRow[] = [];
    const provider = {
        ProviderType: 'Database',
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Agent Channel Rate Ledgers') {
                const filter = params.ExtraFilter ?? '';
                const matched = rows.filter((r) => {
                    const keyMatch = filter.match(/BucketKey\s*=\s*'([^']+)'/i);
                    const winMatch = filter.match(/WindowStart\s*=\s*'([^']+)'/i);
                    const keyOk = !keyMatch || keyMatch[1].toLowerCase() === r.BucketKey.toLowerCase();
                    const winOk = !winMatch || winMatch[1].toLowerCase() === r.WindowStart.toISOString().toLowerCase();
                    return keyOk && winOk;
                });
                return { Success: true, Results: matched };
            }
            return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => {
            const rec: LedgerRow = {
                AgentID: '',
                OwnerUserID: '',
                ChannelKey: '',
                BucketType: '',
                BucketKey: '',
                WindowStart: new Date(0),
                WindowEnd: new Date(0),
                EventCount: 0,
                SpendUSD: 0,
                NewRecord: () => {},
                Save: async () => {
                    const dup = rows.find(
                        (e) =>
                            e !== rec &&
                            e.AgentID.toLowerCase() === rec.AgentID.toLowerCase() &&
                            e.OwnerUserID.toLowerCase() === rec.OwnerUserID.toLowerCase() &&
                            e.ChannelKey.toLowerCase() === rec.ChannelKey.toLowerCase() &&
                            e.BucketType === rec.BucketType &&
                            e.BucketKey.toLowerCase() === rec.BucketKey.toLowerCase() &&
                            e.WindowStart.toISOString() === rec.WindowStart.toISOString(),
                    );
                    if (dup) {
                        throw new Error('Violation of UNIQUE KEY constraint UQ_AIAgentChannelRateLedger_Scope');
                    }
                    if (!rows.includes(rec)) rows.push(rec);
                    return true;
                },
            };
            return rec;
        }),
    } as unknown as IMetadataProvider;
    return { provider, rows };
}

describe('Slice 3A RFC 3834 Fixed-Template Polite Decline & ColleagueDomains Resolver', () => {
    it('blocks polite decline under Mode=None, unauthenticated senders, newsletters, bounces, auto-replies, noreply@, and self', () => {
        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'None',
                SenderAddress: 'outsider@example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
            }),
        ).toEqual({ Eligible: false, SkipReason: 'mode_none' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'spoofed@example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: false,
            }),
        ).toEqual({ Eligible: false, SkipReason: 'unauthenticated_sender' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'news@digest.example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
                InboundHeaders: { 'List-Unsubscribe': '<mailto:unsub@digest.example.org>' },
            }),
        ).toEqual({ Eligible: false, SkipReason: 'automated_header' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'promo@digest.example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
                InboundHeaders: { Precedence: 'bulk' },
            }),
        ).toEqual({ Eligible: false, SkipReason: 'automated_header' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'dsn-sender@example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
                InboundHeaders: { 'Return-Path': '<>' },
            }),
        ).toEqual({ Eligible: false, SkipReason: 'automated_header' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'ooo@example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
                InboundHeaders: { 'Auto-Submitted': 'auto-replied' },
            }),
        ).toEqual({ Eligible: false, SkipReason: 'automated_header' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'no-reply@vendor.example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
            }),
        ).toEqual({ Eligible: false, SkipReason: 'automated_sender_address' });

        expect(
            EvaluatePoliteDeclineEligibility({
                Mode: 'PoliteDecline',
                SenderAddress: 'assistant@agents.example.org',
                AgentEmailAddress: 'assistant@agents.example.org',
                SenderAuthVerified: true,
            }),
        ).toEqual({ Eligible: false, SkipReason: 'self_sender' });
    });

    it('enforces real AgentChannelSafetyGuard UTC-day ledger cap (1/day/sender, distinct senders allowed, next UTC day allowed)', async () => {
        const { provider, rows } = makeInMemoryLedgerProvider();
        const guard = new AgentChannelSafetyGuard();
        const sentPayloads: PoliteDeclineDispatchPayload[] = [];
        const day1 = new Date('2026-12-30T14:00:00.000Z');
        const day2 = new Date('2026-12-31T01:00:00.000Z');

        const first = await ExecutePoliteDeclineIfEligible({
            Mode: 'PoliteDecline',
            SenderAddress: 'External Person <prospect@client.example.org>',
            AgentEmailAddress: 'assistant@agents.example.org',
            SenderAuthVerified: true,
            InboundHeaders: { 'Auto-Submitted': 'no' },
            InboundInternetMessageID: '<msg-1@client.example.org>',
            Provider: provider,
            ContextUser: MOCK_USER,
            AgentID: AGENT_ID,
            OwnerUserID: OWNER_ID,
            Now: day1,
            SafetyGuard: guard,
            SendDecline: async (payload) => {
                sentPayloads.push(payload);
            },
        });
        expect(first.Sent).toBe(true);
        expect(rows).toHaveLength(1);
        expect(sentPayloads).toHaveLength(1);
        expect(sentPayloads[0].ToAddress).toBe('prospect@client.example.org');
        expect(sentPayloads[0].Subject).toBe(POLITE_DECLINE_FIXED_SUBJECT);
        expect(sentPayloads[0].BodyPlainText).toBe(POLITE_DECLINE_FIXED_BODY);
        expect(sentPayloads[0].Headers['Auto-Submitted']).toBe('auto-replied');
        expect(sentPayloads[0].Headers['X-Auto-Response-Suppress']).toBe('All');
        expect(sentPayloads[0].Headers['In-Reply-To']).toBe('<msg-1@client.example.org>');

        // Same sender same UTC day -> blocked by durable ledger row!
        const secondSameDay = await ExecutePoliteDeclineIfEligible({
            Mode: 'PoliteDecline',
            SenderAddress: 'prospect@client.example.org',
            AgentEmailAddress: 'assistant@agents.example.org',
            SenderAuthVerified: true,
            Provider: provider,
            ContextUser: MOCK_USER,
            AgentID: AGENT_ID,
            OwnerUserID: OWNER_ID,
            Now: day1,
            SafetyGuard: guard,
            SendDecline: async (payload) => {
                sentPayloads.push(payload);
            },
        });
        expect(secondSameDay.Sent).toBe(false);
        expect(sentPayloads).toHaveLength(1);

        // Different sender same UTC day -> allowed!
        const otherSender = await ExecutePoliteDeclineIfEligible({
            Mode: 'PoliteDecline',
            SenderAddress: 'another@partner.example.org',
            AgentEmailAddress: 'assistant@agents.example.org',
            SenderAuthVerified: true,
            Provider: provider,
            ContextUser: MOCK_USER,
            AgentID: AGENT_ID,
            OwnerUserID: OWNER_ID,
            Now: day1,
            SafetyGuard: guard,
            SendDecline: async (payload) => {
                sentPayloads.push(payload);
            },
        });
        expect(otherSender.Sent).toBe(true);
        expect(sentPayloads).toHaveLength(2);

        // Original sender next UTC day -> allowed again!
        const nextUtcDay = await ExecutePoliteDeclineIfEligible({
            Mode: 'PoliteDecline',
            SenderAddress: 'prospect@client.example.org',
            AgentEmailAddress: 'assistant@agents.example.org',
            SenderAuthVerified: true,
            Provider: provider,
            ContextUser: MOCK_USER,
            AgentID: AGENT_ID,
            OwnerUserID: OWNER_ID,
            Now: day2,
            SafetyGuard: guard,
            SendDecline: async (payload) => {
                sentPayloads.push(payload);
            },
        });
        expect(nextUtcDay.Sent).toBe(true);
        expect(sentPayloads).toHaveLength(3);

        const hdrs = BuildPoliteDeclineHeaders({
            InboundInternetMessageID: '<abc@example.org>',
            InboundReferences: '<root@example.org>',
        });
        expect(hdrs['References']).toBe('<root@example.org> <abc@example.org>');
    });

    it('resolves colleague status strictly from persisted org ColleagueDomains and fails closed when unauthenticated or DB fails', async () => {
        const providerOk = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [{ Value: JSON.stringify({ ColleagueDomains: ['team.example.org'] }) }],
            })),
        } as unknown as IMetadataProvider;

        const okColleague = await ResolveColleagueStatusForSender(providerOk, MOCK_USER, 'colleague@team.example.org', true);
        expect(okColleague.IsColleague).toBe(true);

        const unauthColleague = await ResolveColleagueStatusForSender(providerOk, MOCK_USER, 'colleague@team.example.org', false);
        expect(unauthColleague.IsColleague).toBe(false);

        const providerErr = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'DB down', Results: [] })),
        } as unknown as IMetadataProvider;
        const failed = await ResolveColleagueStatusForSender(providerErr, MOCK_USER, 'colleague@team.example.org', true);
        expect(failed.IsColleague).toBe(false);
    });
});
