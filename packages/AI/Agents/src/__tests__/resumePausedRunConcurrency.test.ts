import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CODE_FALLBACK_LIMITS, DatabaseProviderBase, type EntitySaveOptions, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    AttachRunawayCheckpointToRunData,
    ExtractRunawayCheckpointFromRunData,
    type ExecuteAgentParams,
    type LimitsResumePausedRunInput,
    type MJAIAgentEntityExtended,
    type MJAIAgentRunEntityExtended,
    type RunawayCheckpointState,
} from '@memberjunction/ai-core-plus';

const h = vi.hoisted(() => ({ Worker: null as null | { ResumePausedRun: (p: ExecuteAgentParams) => Promise<object> } }));
vi.mock('../agent-instance', () => ({ CreateAgentInstance: vi.fn(async () => h.Worker) }));

import { ActiveRunGovernanceRegistry } from '../ActiveRunGovernanceRegistry';
import { CreateDefaultResumeContinuationDispatcher } from '../DefaultResumeContinuationDispatcher';
import { RunawayCheckpointManager } from '../RunawayCheckpointManager';
import { AgentRunInitializationHelper } from '../helpers/setup/AgentRunInitializationHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import { LimitsResumePausedRunServerOperation } from '../operations/LimitsOperations';

const RUN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const AGENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', Name: 'Owner', Type: 'Owner', Email: 'o@example.com', UserRoles: [] } as Partial<UserInfo> as UserInfo;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function checkpoint(): RunawayCheckpointState {
    return {
        SchemaVersion: 'mj-runaway-checkpoint/v1', CheckpointID: 'cp-race', AgentRunID: RUN_ID, AgentID: AGENT_ID, AgentName: 'A',
        UserID: USER.ID, RoutineID: null, PausedAtISO: '2026-11-21T10:00:00.000Z', PausedAtMs: Date.UTC(2026, 10, 21, 10),
        PauseReason: 'BudgetExceeded', Summary: 's', CompletedStepCount: 1, CompletedStepIDs: ['s1'], CompletedPromptTurns: 1,
        CompletedNodeIDs: [], ConversationMessages: [], InFlightPayload: {}, Scratchpad: { notes: '', tasks: [] },
        NextStepSummary: 'n', Evidence: { RecentStepSummaries: [] },
        CumulativeLedger: {
            RunCostUsd: 1, RunWallClockMs: 1, RunTokens: 1, RoutineCostUsd: 1, RoutineWallClockMs: 1, UserDailyCostUsd: 1,
            UserDailyWallClockMs: 1, PausedWallClockMs: 0, PausedIntervals: [{ PausedAtMs: Date.UTC(2026, 10, 21, 10), ResumedAtMs: null }],
            DayBucketUTC: '2026-11-21', DayBoundaryTimezone: 'UTC', AsOfISO: '2026-11-21T10:00:00.000Z',
        },
        HumanApproval: { Status: 'Approved', ApprovedByUserID: USER.ID, ApprovedAtISO: '2026-11-21T10:00:01.000Z' },
    };
}

interface StoredRow { Status: string; Data: string | null }

/** The transaction that is open on one provider, shared by every save that began while it is open. */
interface OpenTransaction { Row: StoredRow; Saves: number; Locked: Promise<void>; Unlock: () => void }
interface Connection { Transaction: OpenTransaction | null }

/**
 * One stored row. Reads see the last committed values. A save locks the row, compares like DetectFieldConcurrencyConflicts,
 * writes, then commits. As in the database providers, saves that overlap on one provider share its transaction, and a
 * refused save undoes everything written there since it began.
 */
class Store {
    /** Called after each commit that changed the row. */
    public OnCommit: ((row: StoredRow) => void) | null = null;
    public Row: StoredRow = { Status: 'Paused', Data: AttachRunawayCheckpointToRunData(null, checkpoint()) };
    private lock: Promise<void> = Promise.resolve();
    constructor(private readonly readMs: number, private readonly saveMs: number) {}

    public Provider(): IMetadataProvider {
        const connection: Connection = { Transaction: null };
        return Object.setPrototypeOf({
            Authorizations: [],
            GetEntityObject: vi.fn(async () => this.entity(connection)),
            RunView: vi.fn(async (p: { EntityName: string }) => ({
                Success: true, Results: p.EntityName === 'MJ: AI Agents' ? [{ ID: AGENT_ID, Name: 'A' }] : [],
            })),
            CreateIndependentInstance: async () => this.Provider(),
            ReleaseIndependentInstance: async () => undefined,
        }, DatabaseProviderBase.prototype);
    }

    public Claim() {
        return ExtractRunawayCheckpointFromRunData(this.Row.Data)?.HumanApproval.ResumeClaim;
    }

    private begin(connection: Connection): OpenTransaction {
        if (connection.Transaction) {
            connection.Transaction.Saves++;
            return connection.Transaction;
        }
        let unlock = () => {};
        const free = this.lock;
        this.lock = new Promise<void>((resolve) => { unlock = resolve; });
        const tx: OpenTransaction = { Row: this.Row, Saves: 1, Locked: free.then(() => { tx.Row = this.Row; }), Unlock: unlock };
        connection.Transaction = tx;
        return tx;
    }

    private end(connection: Connection, tx: OpenTransaction): void {
        if (--tx.Saves > 0) return;
        connection.Transaction = null;
        if (tx.Row !== this.Row) {
            this.Row = tx.Row;
            this.OnCommit?.(this.Row);
        }
        tx.Unlock();
    }

    private static conflict(opts: EntitySaveOptions | undefined, stored: StoredRow, next: StoredRow): string | undefined {
        const base = opts?.ConcurrencyCheck === 'enforce' ? opts.ConcurrencyBaseline : undefined;
        return base && (['Status', 'Data'] as const).find((k) => base[k] !== next[k] && stored[k] !== base[k] && stored[k] !== next[k]);
    }

    private entity(connection: Connection): MJAIAgentRunEntityExtended {
        const store = this;
        const e = {
            ID: RUN_ID, AgentID: AGENT_ID, UserID: USER.ID, Status: '', Data: null as string | null, RunawayCheckpoint: null as RunawayCheckpointState | null,
            CompletedAt: null, Success: null, ErrorMessage: null, Message: null, LatestResult: { CompleteMessage: '' },
            async Load() {
                await sleep(store.readMs);
                e.Status = store.Row.Status; e.Data = store.Row.Data;
                e.RunawayCheckpoint = ExtractRunawayCheckpointFromRunData(e.Data);
                return true;
            },
            async Save(opts?: EntitySaveOptions) {
                const next = { Status: e.Status, Data: e.Data };
                const tx = store.begin(connection);
                await tx.Locked;
                const savepoint = tx.Row;
                await sleep(store.saveMs / 2);
                const conflict = Store.conflict(opts, tx.Row, next);
                if (conflict) {
                    e.LatestResult.CompleteMessage = `Concurrent modification conflict for ${conflict}`;
                }
                tx.Row = conflict ? savepoint : next;
                await sleep(conflict ? 0 : store.saveMs / 2);
                store.end(connection, tx);
                return !conflict;
            },
        };
        return e as Partial<MJAIAgentRunEntityExtended> as MJAIAgentRunEntityExtended;
    }
}

interface WorkerPlan {
    /** Time before the worker loads the run row. */
    PreludeMs: number;
    FailBeforeLoad?: boolean;
    FailBeforeStarted?: boolean;
    /** Runs after the claim is marked Started, before the worker returns. */
    Finish?: () => void;
}

describe('Limits.ResumePausedRun with a store that enforces the concurrency baseline', () => {
    const reg = ActiveRunGovernanceRegistry.Instance;
    let executed = 0;
    let plan: WorkerPlan;

    const useWorker = (provider: IMetadataProvider) => {
        h.Worker = {
            ResumePausedRun: async (params) => {
                await sleep(plan.PreludeMs);
                if (plan.FailBeforeLoad) throw new Error('worker could not start');
                const mgr = new RunawayCheckpointManager();
                const restored = await mgr.PrepareResumeFromCheckpoint({
                    AgentRunID: RUN_ID, BaseBudgets: CODE_FALLBACK_LIMITS.Budgets, Provider: provider, ContextUser: USER,
                    HumanApprovalOverride: params.humanResumeApproval,
                });
                if (plan.FailBeforeStarted) throw new Error('worker setup failed');
                await mgr.MarkResumeStarted(restored.AgentRun);
                executed++;
                plan.Finish?.();
                return { success: true, agentRun: { Status: 'Completed' } };
            },
        };
    };
    const resume = async (provider: IMetadataProvider, input: Partial<LimitsResumePausedRunInput> = {}) =>
        new LimitsResumePausedRunServerOperation().ExecuteServer({ AgentRunID: RUN_ID, ...input }, { provider, user: USER, emitProgress: () => undefined });
    /** Delays the return of the dispatcher, so the worker acts before the operation commits. */
    const delayDispatchReturn = (ms: number) => {
        const inner = CreateDefaultResumeContinuationDispatcher();
        reg.RegisterContinuationDispatcher(async (input) => {
            const result = await inner(input);
            await sleep(ms);
            return result;
        });
    };

    beforeEach(() => {
        executed = 0;
        plan = { PreludeMs: 0 };
        reg.ClearDispatchedClaims();
        reg.RegisterContinuationDispatcher(CreateDefaultResumeContinuationDispatcher());
    });
    afterEach(() => {
        reg.RegisterContinuationDispatcher(null);
        reg.ClearDispatchedClaims();
    });

    it('runs the worker when the operation commits Running after the worker loaded the row', async () => {
        const store = new Store(2, 16);
        const provider = store.Provider();
        plan = { PreludeMs: 2 };
        useWorker(provider);
        const out = await resume(provider);
        await reg.WaitForContinuation(RUN_ID, provider);
        expect(out.Output?.Success).toBe(true);
        expect(executed).toBe(1);
        expect(store.Row.Status).toBe('Running');
        expect(store.Claim()?.Status).toBe('Started');
    });

    it('returns success and keeps the Started claim when the worker commits first', async () => {
        const store = new Store(0, 8);
        const provider = store.Provider();
        useWorker(provider);
        delayDispatchReturn(60);
        const out = await resume(provider);
        expect(executed).toBe(1);
        expect(out.Success && out.Output?.Success).toBe(true);
        expect(out.Output?.Status).toBe('Running');
        expect(store.Claim()?.Status).toBe('Started');
    });

    it('returns the final status when the worker finished before the operation commits', async () => {
        const store = new Store(0, 8);
        const provider = store.Provider();
        plan = { PreludeMs: 0, Finish: () => { store.Row = { ...store.Row, Status: 'Completed' }; } };
        useWorker(provider);
        delayDispatchReturn(60);
        const out = await resume(provider);
        expect(out.Success && out.Output?.Success).toBe(true);
        expect(out.Output?.Status).toBe('Completed');
        expect(store.Row.Status).toBe('Completed');
    });

    it('runs exactly one worker when two replicas load the row at the same time', async () => {
        const store = new Store(2, 16);
        const provider = store.Provider();
        plan = { PreludeMs: 40 };
        useWorker(provider);
        // A second provider has its own scope in the registry, as a second process has its own registry.
        const replica = store.Provider();
        const claims: Array<string | undefined> = [];
        store.OnCommit = () => { claims.push(store.Claim()?.ClaimID); };
        await Promise.all([resume(provider), resume(replica)]);
        await reg.WaitForContinuation(RUN_ID, provider);
        await reg.WaitForContinuation(RUN_ID, replica);
        expect(executed).toBe(1);
        expect(store.Row.Status).toBe('Running');
        expect(store.Claim()?.Status).toBe('Started');
        expect(claims.at(-1)).toBe(store.Claim()?.ClaimID);
    });

    it.each([
        ['before it loads the row', { FailBeforeLoad: true }],
        ['after it commits Running', { FailBeforeStarted: true }],
    ])('leaves the run Paused and resumable when the worker fails %s', async (_name, failure) => {
        const store = new Store(1, 4);
        const provider = store.Provider();
        plan = { PreludeMs: 10, ...failure };
        useWorker(provider);
        await resume(provider);
        await reg.WaitForContinuation(RUN_ID, provider);
        expect(executed).toBe(0);
        expect(store.Row.Status).toBe('Paused');

        plan = { PreludeMs: 10 };
        const second = await resume(provider);
        await reg.WaitForContinuation(RUN_ID, provider);
        expect(second.Output?.Success).toBe(true);
        expect(executed).toBe(1);
        expect(store.Claim()?.Status).toBe('Started');
        const intervals = ExtractRunawayCheckpointFromRunData(store.Row.Data)?.CumulativeLedger.PausedIntervals;
        expect(intervals).toHaveLength(1);
        expect(intervals?.[0].ResumedAtMs).toEqual(expect.any(Number));
    });

    it('keeps the status Paused while the claim is saved and dispatched', async () => {
        const store = new Store(0, 0);
        const provider = store.Provider();
        let seen: { Status: string; Claim?: string } | null = null;
        reg.RegisterContinuationDispatcher(async () => {
            seen = { Status: store.Row.Status, Claim: store.Claim()?.Status };
            return { Dispatched: true, Claimed: true, Status: 'Running' };
        });
        await resume(provider);
        expect(seen).toEqual({ Status: 'Paused', Claim: 'PendingDispatch' });
        expect(store.Row.Status).toBe('Running');
        expect(store.Claim()?.Status).toBe('Dispatched');
    });

    it('MarkResumeStarted throws when the row belongs to another resume', async () => {
        const store = new Store(0, 0);
        const provider = store.Provider();
        const mgr = new RunawayCheckpointManager();
        const restored = await mgr.PrepareResumeFromCheckpoint({
            AgentRunID: RUN_ID, BaseBudgets: CODE_FALLBACK_LIMITS.Budgets, Provider: provider, ContextUser: USER,
        });
        store.Row = { Status: 'Running', Data: AttachRunawayCheckpointToRunData(null, checkpoint()) };
        await expect(mgr.MarkResumeStarted(restored.AgentRun)).rejects.toThrow(/Concurrent modification conflict/);
    });

    it('keeps the run of another resume out of the failure path of a worker that is not marked started', async () => {
        const ctx = CreateMockAgentRunContext({});
        const store = new Store(0, 0);
        const provider = store.Provider();
        ctx.AgentRun = null;
        ctx.CheckpointManager = new RunawayCheckpointManager();
        ctx.Hooks.FlushPendingCheckpointPersistence = vi.fn(async () => null);
        vi.spyOn(ctx.CheckpointManager, 'MarkResumeStarted').mockRejectedValue(new Error('not the owner'));
        const params: ExecuteAgentParams = {
            agent: { ID: AGENT_ID, Name: 'A' } as Partial<MJAIAgentEntityExtended> as MJAIAgentEntityExtended,
            conversationMessages: [], resumeCheckpointRunId: RUN_ID, contextUser: USER,
        };
        await expect(new AgentRunInitializationHelper().RestorePausedRunFromCheckpoint(ctx, params, provider)).rejects.toThrow('not the owner');
        expect(ctx.AgentRun).toBeNull();
    });

    it('says that new approval inputs were not applied to a run that is already running', async () => {
        const store = new Store(0, 0);
        const provider = store.Provider();
        useWorker(provider);
        await resume(provider);
        await reg.WaitForContinuation(RUN_ID, provider);
        const out = await resume(provider, { BudgetExtension: { AdditionalCostUsd: 5 } });
        expect(out.Output?.Status).toBe('Running');
        expect(out.Output?.Message).toContain('were not applied');
        expect((await resume(provider)).Output?.Message).not.toContain('were not applied');
    });
});
