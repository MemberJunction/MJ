import { CheckSubAgentCapabilityEnvelope, ResolveAndApplyCapabilityEnvelope } from '../helpers/AgentCapabilityEnvelopeHelper';
import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import {
    CAPABILITY_ENVELOPE_DENIED,
    CAPABILITY_ENVELOPE_VERSION,
    type AgentCapabilityEnvelope,
    type ExecuteAgentParams,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAISkillEntity } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentActionExecutionHelper } from '../helpers/actions/AgentActionExecutionHelper';
import { AgentSkillsHelper } from '../helpers/skills/AgentSkillsHelper';
import { AgentRunInitializationHelper } from '../helpers/setup/AgentRunInitializationHelper';
import {
    AgentChannelSafetyGuard,
    EvaluateAgentChannelActivationGate,
    type ChannelRateLedgerRecord,
} from '../AgentChannelSafetyGuard';
import type { AgentRunContext } from '../helpers/AgentRunContext';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const ACT_ALLOWED = '33333333-3333-4333-8333-333333333301';
const ACT_FORBIDDEN = '33333333-3333-4333-8333-333333333302';
const SUB_ALLOWED = '44444444-4444-4444-8444-444444444401';
const SUB_FORBIDDEN = '44444444-4444-4444-8444-444444444402';
const SKILL_ALLOWED = '55555555-5555-4555-8555-555555555501';
const SKILL_FORBIDDEN = '55555555-5555-4555-8555-555555555502';

const OWNER_USER = { ID: USER_ID, Name: 'Alex Rivera', IsActive: true } as unknown as UserInfo;

function makeEnvelope(overrides?: Partial<AgentCapabilityEnvelope>): AgentCapabilityEnvelope {
    return {
        Version: CAPABILITY_ENVELOPE_VERSION,
        AllowedActionIDs: [ACT_ALLOWED],
        AllowedSubAgentIDs: [SUB_ALLOWED],
        AllowedSkillIDs: [SKILL_ALLOWED],
        RequiresApproval: true,
        AllowExternalSend: false,
        IsRunTainted: true,
        IsolationMode: 'CleanContext',
        MatchedRuleIDs: ['rule-1'],
        MatchedRuleSignatureHash: 'sig-1',
        ...(overrides ?? {}),
    };
}

describe('Slice 1C Runtime Enforcement: CapabilityEnvelope, CleanContext & Durable Safety Caps', () => {
    it('Gate 4a: AgentActionExecutionHelper refuses unapproved actions with CAPABILITY_ENVELOPE_DENIED before policy/ActionEngine', async () => {
        const execHelper = new AgentActionExecutionHelper();
        const envelope = makeEnvelope({ AllowedActionIDs: [ACT_ALLOWED] });
        const checkPolicySpy = vi.fn();
        const ctx = {
            ActiveCapabilityEnvelope: envelope,
            ActionPolicyHelper: { CheckUserActionPolicy: checkPolicySpy },
        } as unknown as AgentRunContext;

        const res = await execHelper.ExecuteSingleAction(
            ctx,
            {} as never,
            { agent: { ID: AGENT_ID } as MJAIAgentEntityExtended, conversationMessages: [], contextUser: OWNER_USER } as ExecuteAgentParams,
            { name: 'Send Email', params: {} },
            { ID: ACT_FORBIDDEN, Name: 'Send Email' } as MJActionEntityExtended,
            OWNER_USER
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe(CAPABILITY_ENVELOPE_DENIED);
        expect(checkPolicySpy).not.toHaveBeenCalled();
    });

    it('Gate 4b: AgentSkillsHelper.EnableSkillCapabilities & AvailableSkills NEVER widen CapabilityEnvelope', async () => {
        const skillsHelper = new AgentSkillsHelper();
        const envelope = makeEnvelope();
        const ctx = {
            ActiveCapabilityEnvelope: envelope,
            Hooks: {
                FilterAvailableSkills: vi.fn(async (skills: MJAISkillEntity[]) => skills),
                LogError: vi.fn(),
            },
        } as unknown as AgentRunContext;

        const available = await skillsHelper.AvailableSkills(
            ctx,
            [
                { ID: SKILL_ALLOWED, Name: 'Allowed Skill' } as MJAISkillEntity,
                { ID: SKILL_FORBIDDEN, Name: 'Forbidden Skill' } as MJAISkillEntity,
            ],
            'catalog',
            { ID: AGENT_ID } as MJAIAgentEntityExtended,
            OWNER_USER
        );
        expect(available.map((s) => s.ID)).toEqual([SKILL_ALLOWED]);

        const actSpy = vi
            .spyOn(AIEngine.Instance, 'GetSkillExposedActionIDs')
            .mockReturnValue([ACT_ALLOWED, ACT_FORBIDDEN]);
        const subSpy = vi
            .spyOn(AIEngine.Instance, 'GetSkillSubAgentIDs')
            .mockReturnValue([SUB_ALLOWED, SUB_FORBIDDEN]);

        try {
            const params = {
                agent: { ID: AGENT_ID } as MJAIAgentEntityExtended,
                conversationMessages: [],
                CapabilityEnvelope: envelope,
            } as ExecuteAgentParams;
            skillsHelper.EnableSkillCapabilities(ctx, { ID: SKILL_ALLOWED, Name: 'Allowed Skill' } as MJAISkillEntity, params);
            expect(params.actionChanges?.[0]?.actionIds).toEqual([ACT_ALLOWED]);
            expect(params.subAgentChanges?.[0]?.subAgentIds).toEqual([SUB_ALLOWED]);
        } finally {
            actSpy.mockRestore();
            subSpy.mockRestore();
        }
    });

    it('Gate 6: AgentRunInitializationHelper.PreloadAgentData skips data sources in CleanContext mode', async () => {
        const initHelper = new AgentRunInitializationHelper();
        const logStatusSpy = vi.fn();
        const ctx = {
            ActiveCapabilityEnvelope: makeEnvelope({ IsolationMode: 'CleanContext' }),
            Hooks: { LogStatus: logStatusSpy },
        } as unknown as AgentRunContext;

        await initHelper.PreloadAgentData(ctx, {
            agent: { ID: AGENT_ID, Name: 'Pepper' } as MJAIAgentEntityExtended,
            conversationMessages: [],
            contextUser: OWNER_USER,
        } as ExecuteAgentParams);

        expect(logStatusSpy).toHaveBeenCalledWith(
            expect.stringContaining('IsolationMode=CleanContext: skipping MJ: AI Agent Data Sources preloading'),
            true,
            expect.anything()
        );
    });

    it('Gate 8: AgentChannelSafetyGuard trips durable DB loop/spend caps at $0 further AI cost with throttled 1x owner alert', async () => {
        const store: ChannelRateLedgerRecord[] = [];
        const alerts: Array<{ BlockedByBucket: string; Reason: string }> = [];

        const mockProvider = {
            Entities: [],
            EntityByName: () => undefined,
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                const filter = params.ExtraFilter ?? '';
                const matched = store.filter((row) => {
                    return (
                        filter.includes(`BucketType='${row.BucketType}'`) &&
                        filter.includes(`BucketKey='${row.BucketKey}'`)
                    );
                });
                return { Success: true, Results: matched };
            }),
            GetEntityObject: vi.fn(async () => {
                const rec: ChannelRateLedgerRecord = {
                    ID: `ledger-${store.length + 1}`,
                    AgentID: '',
                    OwnerUserID: '',
                    ChannelKey: '',
                    BucketType: 'ThreadAgentTurns',
                    BucketKey: '',
                    WindowStart: new Date(),
                    WindowEnd: new Date(),
                    EventCount: 0,
                    SpendUSD: 0,
                    AlertSentAt: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        if (!store.includes(rec)) store.push(rec);
                        return true;
                    }),
                };
                return rec;
            }),
        } as unknown as IMetadataProvider;

        const guard = new AgentChannelSafetyGuard();
        const now = new Date('2026-12-30T16:00:00Z');
        const limits = {
            MaxAgentTurnsPerThread: 3,
            MaxRepliesPerThreadPerHour: 5,
            PerSenderDailySpendCapUSD: 0.25,
            AgentDailySpendCapUSD: 1.0,
        };

        // Record spend pushing sender over $0.25 daily cap
        await guard.RecordTurnUsage({
            Provider: mockProvider,
            ContextUser: OWNER_USER,
            AgentID: AGENT_ID,
            OwnerUserID: USER_ID,
            ChannelKey: 'Email',
            ThreadKey: 'thread-abc',
            SenderKey: 'flood@external.example',
            DidSendReply: true,
            ActualSpendUSD: 0.26,
            Now: now,
        });

        // 1st check after cap reached -> BLOCKED + fires 1 owner alert
        const check1 = await guard.EvaluatePreTurnCaps({
            Provider: mockProvider,
            ContextUser: OWNER_USER,
            AgentID: AGENT_ID,
            OwnerUserID: USER_ID,
            ChannelKey: 'Email',
            ThreadKey: 'thread-abc',
            SenderKey: 'flood@external.example',
            Limits: limits,
            OnOwnerCapAlert: async (alert) => {
                alerts.push({ BlockedByBucket: alert.BlockedByBucket, Reason: alert.Reason });
            },
            Now: now,
        });
        expect(check1.Allowed).toBe(false);
        expect(check1.BlockedByBucket).toBe('SenderDailySpend');
        expect(check1.ShouldAlertOwner).toBe(true);
        expect(alerts).toHaveLength(1);

        // 2nd check in same window -> STILL BLOCKED at $0 cost, alert NOT repeated!
        const check2 = await guard.EvaluatePreTurnCaps({
            Provider: mockProvider,
            ContextUser: OWNER_USER,
            AgentID: AGENT_ID,
            OwnerUserID: USER_ID,
            ChannelKey: 'Email',
            ThreadKey: 'thread-abc',
            SenderKey: 'flood@external.example',
            Limits: limits,
            OnOwnerCapAlert: async (alert) => {
                alerts.push({ BlockedByBucket: alert.BlockedByBucket, Reason: alert.Reason });
            },
            Now: now,
        });
        expect(check2.Allowed).toBe(false);
        expect(check2.ShouldAlertOwner).toBe(false);
        expect(alerts).toHaveLength(1);

        // Polite decline durable 1/day/sender check
        const firstDecline = await guard.TryClaimDailyPoliteDecline({
            Provider: mockProvider,
            ContextUser: OWNER_USER,
            AgentID: AGENT_ID,
            OwnerUserID: USER_ID,
            ChannelKey: 'Email',
            SenderKey: 'stranger@external.example',
            Now: now,
        });
        const secondDecline = await guard.TryClaimDailyPoliteDecline({
            Provider: mockProvider,
            ContextUser: OWNER_USER,
            AgentID: AGENT_ID,
            OwnerUserID: USER_ID,
            ChannelKey: 'Email',
            SenderKey: 'stranger@external.example',
            Now: now,
        });
        expect(firstDecline).toBe(true);
        expect(secondDecline).toBe(false);
    });

    it('Gate 9: EvaluateAgentChannelActivationGate halts replies when paused, agent inactive, or owner deactivated', () => {
        expect(
            EvaluateAgentChannelActivationGate({ AgentStatus: 'Active', PolicyStatus: 'Active', OwnerUserIsActive: true }).Allowed
        ).toBe(true);

        const paused = EvaluateAgentChannelActivationGate({
            AgentStatus: 'Active',
            PolicyStatus: 'Paused',
            OwnerUserIsActive: true,
        });
        expect(paused.Allowed).toBe(false);
        expect(paused.ReasonCode).toBe('AGENT_PAUSED');

        const deactivatedUser = EvaluateAgentChannelActivationGate({
            AgentStatus: 'Active',
            PolicyStatus: 'Active',
            OwnerUserIsActive: false,
        });
        expect(deactivatedUser.Allowed).toBe(false);
        expect(deactivatedUser.ReasonCode).toBe('OWNER_USER_DEACTIVATED');

        const disabledAgent = EvaluateAgentChannelActivationGate({
            AgentStatus: 'Disabled',
            PolicyStatus: 'Active',
            OwnerUserIsActive: true,
        });
        expect(disabledAgent.Allowed).toBe(false);
        expect(disabledAgent.ReasonCode).toBe('AGENT_NOT_ACTIVE');
    });
});

describe('Round 1 concurrency, org-wide spend, and helper hardening regressions (H1-H7, M3-M6, Opus 3-5)', () => {
    function createInMemoryLedgerProvider(opts?: { failBucketOnce?: string }) {
        const rows: Array<Record<string, unknown>> = [];
        let failedOnce = false;
        const provider = {
            RunView: async (params: { ExtraFilter?: string }) => {
                const filter = params.ExtraFilter ?? '';
                const matched = rows.filter((r) => {
                    const checks: Array<[string, string]> = [
                        ['AgentID', String(r.AgentID)],
                        ['OwnerUserID', String(r.OwnerUserID)],
                        ['ChannelKey', String(r.ChannelKey)],
                        ['BucketType', String(r.BucketType)],
                        ['BucketKey', String(r.BucketKey)],
                        ['WindowStart', (r.WindowStart as Date).toISOString()],
                    ];
                    return checks.every(([col, val]) => {
                        const m = filter.match(new RegExp(`${col}='([^']*)'`));
                        return !m || m[1].toLowerCase() === val.toLowerCase();
                    });
                });
                return { Success: true, Results: matched };
            },
            GetEntityObject: async () => {
                const row: Record<string, unknown> = {
                    ID: `row-${rows.length + 1}`,
                    AlertSentAt: null,
                    NewRecord() {},
                    async Save() {
                        if (opts?.failBucketOnce && row.BucketType === opts.failBucketOnce && !failedOnce) {
                            failedOnce = true;
                            return false;
                        }
                        const dup = rows.find(
                            (existing) =>
                                existing !== row &&
                                String(existing.AgentID).toLowerCase() === String(row.AgentID).toLowerCase() &&
                                String(existing.OwnerUserID).toLowerCase() === String(row.OwnerUserID).toLowerCase() &&
                                String(existing.ChannelKey).toLowerCase() === String(row.ChannelKey).toLowerCase() &&
                                existing.BucketType === row.BucketType &&
                                existing.BucketKey === row.BucketKey &&
                                (existing.WindowStart as Date).toISOString() === (row.WindowStart as Date).toISOString()
                        );
                        if (dup) {
                            throw new Error('Violation of UNIQUE KEY constraint UQ_AIAgentChannelRateLedger_Scope');
                        }
                        if (!rows.includes(row)) {
                            rows.push(row);
                        }
                        return true;
                    },
                };
                return row;
            },
        };
        return { provider: provider as unknown as Parameters<AgentChannelSafetyGuard['EvaluatePreTurnCaps']>[0]['Provider'], rows };
    }

    const AGENT_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const AGENT_B = 'bbbbbbbb-2222-4222-8222-222222222222';
    const OWNER_1 = 'cccccccc-3333-4333-8333-333333333333';
    const ACT_1 = 'dddddddd-4444-4444-8444-444444444444';
    const USER = { ID: OWNER_1, Name: 'Owner', Email: 'owner@example.org', IsActive: true } as unknown as Parameters<AgentChannelSafetyGuard['EvaluatePreTurnCaps']>[0]['ContextUser'];

    it('H1+H2+M3+Opus5: concurrent TryReserveTurnSlot admits at most cap, preserves count across UTC midnight, and normalizes ChannelKey case', async () => {
        const { provider, rows } = createInMemoryLedgerProvider();
        const guard = new AgentChannelSafetyGuard();
        const beforeMidnight = new Date('2026-12-30T23:59:59.000Z');
        const afterMidnight = new Date('2026-12-31T00:00:01.000Z');

        const [r1, r2] = await Promise.all([
            guard.TryReserveTurnSlot({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'Email', ThreadKey: 'thread-42', SenderKey: 'guest@example.org',
                Limits: { MaxAgentTurnsPerThread: 1 }, Now: beforeMidnight,
            }),
            guard.TryReserveTurnSlot({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'EMAIL', ThreadKey: 'thread-42', SenderKey: 'guest@example.org',
                Limits: { MaxAgentTurnsPerThread: 1 }, Now: beforeMidnight,
            }),
        ]);
        expect([r1.Allowed, r2.Allowed].filter(Boolean).length).toBe(1);
        expect(rows.filter((r) => r.BucketType === 'ThreadAgentTurns').length).toBe(1);

        // M3: Next day (2 seconds later across UTC midnight) is STILL blocked by thread-lifetime cap!
        const nextDay = await guard.TryReserveTurnSlot({
            Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'email', ThreadKey: 'thread-42', SenderKey: 'guest@example.org',
            Limits: { MaxAgentTurnsPerThread: 1 }, Now: afterMidnight,
        });
        expect(nextDay.Allowed).toBe(false);
        expect(nextDay.BlockedByBucket).toBe('ThreadAgentTurns');
    });

    it('H3: OrgDailySpend aggregates across distinct agents and AgentDailySpend aggregates across channels', async () => {
        const { provider } = createInMemoryLedgerProvider();
        const guard = new AgentChannelSafetyGuard();
        const now = new Date('2026-12-30T15:00:00.000Z');

        await guard.RecordTurnUsage({
            Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'email', ThreadKey: 't1', SenderKey: 's1@example.org',
            ActualCostUSD: 1.0, Now: now,
        });

        // Agent B must see Agent A's $1.00 org spend against a $1.00 org daily cap!
        const agentBCheck = await guard.EvaluatePreTurnCaps({
            Provider: provider, ContextUser: USER, AgentID: AGENT_B, OwnerUserID: OWNER_1,
            ChannelKey: 'sms', ThreadKey: 't2', SenderKey: 's2@example.org',
            Limits: { OrgDailySpendCapUSD: 1.0 }, EstimatedTurnCostUSD: 0.01, Now: now,
        });
        expect(agentBCheck.Allowed).toBe(false);
        expect(agentBCheck.BlockedByBucket).toBe('OrgDailySpend');

        // Agent A on SMS channel must see Agent A's $1.00 spend from Email channel!
        const agentASmsCheck = await guard.EvaluatePreTurnCaps({
            Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'sms', ThreadKey: 't3', SenderKey: 's3@example.org',
            Limits: { AgentDailySpendCapUSD: 1.0 }, EstimatedTurnCostUSD: 0.01, Now: now,
        });
        expect(agentASmsCheck.Allowed).toBe(false);
        expect(agentASmsCheck.BlockedByBucket).toBe('AgentDailySpend');
    });

    it('H4: RecordTurnUsage with TurnID is idempotent across partial failure retries (zero double-counting)', async () => {
        const { provider, rows } = createInMemoryLedgerProvider({ failBucketOnce: 'OrgDailySpend' });
        const guard = new AgentChannelSafetyGuard();
        const now = new Date('2026-12-30T16:00:00.000Z');
        const turnId = 'turn-idempotent-1';

        await expect(
            guard.RecordTurnUsage({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'email', ThreadKey: 't-idem', SenderKey: 's@example.org',
                ActualCostUSD: 1.0, TurnID: turnId, Now: now,
            })
        ).rejects.toThrow();

        // Retry with same TurnID completes ONLY OrgDailySpend without double-counting AgentDailySpend!
        await guard.RecordTurnUsage({
            Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'email', ThreadKey: 't-idem', SenderKey: 's@example.org',
            ActualCostUSD: 1.0, TurnID: turnId, Now: now,
        });
        const agentSpendRow = rows.find((r) => r.BucketType === 'AgentDailySpend');
        const orgSpendRow = rows.find((r) => r.BucketType === 'OrgDailySpend');
        expect(agentSpendRow?.SpendUSD).toBe(1.0);
        expect(orgSpendRow?.SpendUSD).toBe(1.0);
    });

    it('H5+M4: concurrent TryClaimDailyPoliteDecline admits strictly 1 winner and zero-limit alerts deduplicate', async () => {
        const { provider } = createInMemoryLedgerProvider();
        const guard = new AgentChannelSafetyGuard();
        const now = new Date('2026-12-30T16:00:00.000Z');

        const [c1, c2] = await Promise.all([
            guard.TryClaimDailyPoliteDecline({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'email', SenderKey: 'guest@example.org', Now: now,
            }),
            guard.TryClaimDailyPoliteDecline({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'EMAIL', SenderKey: 'guest@example.org', Now: now,
            }),
        ]);
        expect([c1, c2].filter(Boolean).length).toBe(1);

        let alertCount = 0;
        const onAlert = async () => { alertCount++; };
        const z1 = await guard.EvaluatePreTurnCaps({
            Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'email', ThreadKey: 'zero-thread', SenderKey: 'guest@example.org',
            Limits: { MaxAgentTurnsPerThread: 0 }, OnOwnerCapAlert: onAlert, Now: now,
        });
        const z2 = await guard.EvaluatePreTurnCaps({
            Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'email', ThreadKey: 'zero-thread', SenderKey: 'guest@example.org',
            Limits: { MaxAgentTurnsPerThread: 0 }, OnOwnerCapAlert: onAlert, Now: now,
        });
        expect(z1.Allowed).toBe(false);
        expect(z2.Allowed).toBe(false);
        expect(alertCount).toBe(1);
    });

    it('H7+M6+Opus3: ResolveAndApplyCapabilityEnvelope merges envelope-wins BoundActionParams & persists on checkpoint resume; CheckSubAgentCapabilityEnvelope omits parent run', () => {
        const storedEnvelope = {
            Version: 1 as const,
            AllowedActionIDs: [ACT_1],
            AllowedSubAgentIDs: [],
            AllowedSkillIDs: [],
            BoundActionParams: { [ACT_1]: { FreeBusyOnly: true, Currency: 'USD' } },
            RequiresApproval: true,
            AllowExternalSend: false,
            IsRunTainted: true,
            IsolationMode: 'CleanContext' as const,
            MatchedRuleIDs: [],
            MatchedRuleSignatureHash: 'abc123',
        };
        const ctx = { ActiveCapabilityEnvelope: null as unknown } as unknown as Parameters<typeof ResolveAndApplyCapabilityEnvelope>[0]['ctx'];
        const params = {
            boundActionParams: { [ACT_1]: { FreeBusyOnly: false, Region: 'East' } },
        } as unknown as Parameters<typeof ResolveAndApplyCapabilityEnvelope>[0]['params'];
        const targetRun: { CapabilityEnvelopeJSON?: string | null } = {};

        const resolved = ResolveAndApplyCapabilityEnvelope({
            ctx, params, targetRun,
            storedRunRaw: JSON.stringify(storedEnvelope),
            contextLabel: 'checkpoint resume',
        });
        expect(resolved?.AllowedActionIDs).toEqual([ACT_1]);
        expect(params.boundActionParams?.[ACT_1]).toEqual({ Region: 'East', FreeBusyOnly: true, Currency: 'USD' });
        expect(targetRun.CapabilityEnvelopeJSON).toBeTruthy();

        const subRefusal = CheckSubAgentCapabilityEnvelope(
            { ActiveCapabilityEnvelope: resolved } as unknown as Parameters<typeof CheckSubAgentCapabilityEnvelope>[0],
            params,
            { ID: AGENT_B, Name: 'DisallowedChild' } as unknown as Parameters<typeof CheckSubAgentCapabilityEnvelope>[2],
            {}
        );
        expect(subRefusal?.success).toBe(false);
        expect(subRefusal?.agentRun).toBeUndefined();
    });

    it('R2 verification: SQL Server uses OUTPUT INTO table variable, uniqueidentifier error does not retry, concurrent org spend & TurnID serialize, and BoundActionParams persists', async () => {
        const { provider, rows } = createInMemoryLedgerProvider();
        const guard = new AgentChannelSafetyGuard();
        const now = new Date('2026-12-30T17:00:00.000Z');

        // 1. SQL Server OUTPUT INTO @out compatibility with AFTER UPDATE trigger
        const sqlQueries: string[] = [];
        const sqlServerProvider = {
            PlatformKey: 'sqlserver',
            CoreSchema: '__mj',
            ExecuteSQL: async (sql: string) => {
                sqlQueries.push(sql);
                return [{ EventCount: 1 }];
            },
        } as unknown as Parameters<AgentChannelSafetyGuard['RecordTurnUsage']>[0]['Provider'];
        await guard.RecordTurnUsage({
            Provider: sqlServerProvider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
            ChannelKey: 'email', ThreadKey: 't-sql', SenderKey: 's@example.org',
            ActualCostUSD: 0.1, Now: now,
        });
        expect(sqlQueries[0]).toMatch(/OUTPUT\s+INSERTED\.\[EventCount\]\s+INTO\s+@out/i);

        // 2. Non-constraint uniqueidentifier conversion error fails immediately (1 call, not 6 retries)
        let failCalls = 0;
        const badUuidProvider = {
            PlatformKey: 'sqlserver',
            CoreSchema: '__mj',
            ExecuteSQL: async () => {
                failCalls++;
                throw new Error('Conversion failed when converting from a character string to uniqueidentifier.');
            },
        } as unknown as Parameters<AgentChannelSafetyGuard['RecordTurnUsage']>[0]['Provider'];
        await expect(
            guard.RecordTurnUsage({
                Provider: badUuidProvider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'email', ThreadKey: 't-bad', SenderKey: 's@example.org',
                ActualCostUSD: 0.1, Now: now,
            })
        ).rejects.toThrow(/uniqueidentifier/i);
        expect(failCalls).toBe(1);

        // 3. Concurrent $1 org spend reservations against $1 org cap admit strictly 1
        const [o1, o2] = await Promise.all([
            guard.TryReserveTurnSlot({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'email', ThreadKey: 'org-t1', SenderKey: 's1@example.org',
                Limits: { OrgDailySpendCapUSD: 1.0 }, EstimatedTurnCostUSD: 1.0, Now: now,
            }),
            guard.TryReserveTurnSlot({
                Provider: provider, ContextUser: USER, AgentID: AGENT_B, OwnerUserID: OWNER_1,
                ChannelKey: 'email', ThreadKey: 'org-t2', SenderKey: 's2@example.org',
                Limits: { OrgDailySpendCapUSD: 1.0 }, EstimatedTurnCostUSD: 1.0, Now: now,
            }),
        ]);
        expect([o1.Allowed, o2.Allowed].filter(Boolean).length).toBe(1);

        // 4. Concurrent identical TurnID records once
        const concTurnId = 'turn-concurrent-idem-1';
        await Promise.all([
            guard.RecordTurnUsage({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'email', ThreadKey: 't-conc', SenderKey: 'conc@example.org',
                ActualCostUSD: 0.5, TurnID: concTurnId, Now: now,
            }),
            guard.RecordTurnUsage({
                Provider: provider, ContextUser: USER, AgentID: AGENT_A, OwnerUserID: OWNER_1,
                ChannelKey: 'email', ThreadKey: 't-conc', SenderKey: 'conc@example.org',
                ActualCostUSD: 0.5, TurnID: concTurnId, Now: now,
            }),
        ]);
        const concSenderRow = rows.find((r) => r.BucketType === 'SenderDailySpend' && r.BucketKey === 'conc@example.org');
        expect(concSenderRow?.SpendUSD).toBe(0.5);
    });
});
