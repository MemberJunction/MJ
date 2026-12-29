import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    RunView,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import {
    TaskClaimStore,
    type TaskGraphDebugFieldWrite,
} from '../TaskClaimStore';
import { TaskGraphGovernanceCoordinator } from '../TaskGraphGovernanceCoordinator';
import { ParseTaskGraphDebugState } from '../debug-state';
import type { TaskGraphObserver } from '../types';

const TEST_USER = new UserInfo(null, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Test Owner',
    Email: 'owner@example.com',
    Type: 'Owner',
});
const GRAPH_ID = '22222222-2222-4222-8222-222222222222';
const NODE_ID = '33333333-3333-4333-8333-333333333333';
const TYPE_ID = '44444444-4444-4444-8444-444444444444';

interface FakeParentRow {
    ID: string;
    ParentID: string | null;
    TypeID: string;
    AgentRunID: string | null;
    AgentID: string | null;
    UserID: string | null;
    Name: string;
    Status: string;
    InputPayload: string;
    Configuration: string;
}

function createDeferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

function applyDebugFieldsToPayload(inputPayload: string, fields: readonly TaskGraphDebugFieldWrite[]): string {
    const parsed = JSON.parse(inputPayload || '{}') as Record<string, unknown>;
    const debug = (parsed.debug && typeof parsed.debug === 'object' ? parsed.debug : {}) as Record<string, unknown>;
    for (const field of fields) {
        const key = field.Path.replace(/^\$\.debug\./, '');
        if (field.Value.Kind === 'null') {
            delete debug[key];
        } else if (field.Value.Kind === 'json') {
            debug[key] = JSON.parse(field.Value.Value);
        } else {
            debug[key] = field.Value.Value;
        }
    }
    parsed.debug = debug;
    return JSON.stringify(parsed);
}

function createStandaloneGovernanceHarness(): {
    parentRow: FakeParentRow;
    provider: IMetadataProvider;
    claims: TaskClaimStore;
    debugWriteLog: Array<{ fields: readonly TaskGraphDebugFieldWrite[]; clear: boolean }>;
    firstPauseWriteEntered: ReturnType<typeof createDeferred<void>>;
    releaseFirstPauseWrite: ReturnType<typeof createDeferred<void>>;
    setBlockFirstPauseWrite: (block: boolean) => void;
    setCheckpointSaveFail: (fail: boolean) => void;
    makeParentEntity: () => MJTaskEntity;
    makeCompletedNode: () => MJTaskEntity;
} {
    const parentRow: FakeParentRow = {
        ID: GRAPH_ID,
        ParentID: null,
        TypeID: TYPE_ID,
        AgentRunID: null,
        AgentID: null,
        UserID: TEST_USER.ID,
        Name: 'Standalone Governed Graph',
        Status: 'In Progress',
        InputPayload: JSON.stringify({
            submittedByUserID: TEST_USER.ID,
            limitsOverride: {
                Budgets: {
                    PerRun: { MaxCostUsd: 0.5, MaxWallClockMs: 600_000, WarnAtPercent: 50 },
                    PerRoutine: { MaxCostUsd: 10, MaxWallClockMs: 600_000, WarnAtPercent: 50 },
                    PerUserPerDay: { MaxCostUsd: 10, MaxWallClockMs: 600_000, WarnAtPercent: 50 },
                },
            },
        }),
        Configuration: '{}',
    };

    const debugWriteLog: Array<{ fields: readonly TaskGraphDebugFieldWrite[]; clear: boolean }> = [];
    let blockFirstPauseWrite = false;
    let blockedOnce = false;
    let checkpointSaveFail = false;
    const firstPauseWriteEntered = createDeferred<void>();
    const releaseFirstPauseWrite = createDeferred<void>();

    const makeParentEntity = (): MJTaskEntity => {
        const snapshot = { ...parentRow };
        return {
            get ID() { return snapshot.ID; },
            set ID(v: string) { snapshot.ID = v; },
            get ParentID() { return snapshot.ParentID; },
            get TypeID() { return snapshot.TypeID; },
            get AgentRunID() { return snapshot.AgentRunID; },
            get AgentID() { return snapshot.AgentID; },
            get UserID() { return snapshot.UserID; },
            get Name() { return snapshot.Name; },
            get Status() { return snapshot.Status; },
            get InputPayload() { return snapshot.InputPayload; },
            set InputPayload(v: string) { snapshot.InputPayload = v; },
            get Configuration() { return snapshot.Configuration; },
            set Configuration(v: string) { snapshot.Configuration = v; },
            LatestResult: { CompleteMessage: '' },
            Load: async (id: string) => {
                if (id !== parentRow.ID) return false;
                Object.assign(snapshot, parentRow);
                return true;
            },
            Save: async () => {
                if (checkpointSaveFail) {
                    return false;
                }
                parentRow.Configuration = snapshot.Configuration;
                return true;
            },
        } as unknown as MJTaskEntity;
    };

    const makeCompletedNode = (): MJTaskEntity =>
        ({
            ID: NODE_ID,
            ParentID: GRAPH_ID,
            TypeID: TYPE_ID,
            Name: 'Expensive Step',
            StepType: 'Action',
            Status: 'Complete',
            OutputPayload: '{"ok":true}',
            ErrorMessage: null,
            Configuration: '{}',
        }) as unknown as MJTaskEntity;

    const provider = {
        GetEntityObject: async <T>(entityName: string): Promise<T> => {
            if (entityName === 'MJ: Tasks') {
                return makeParentEntity() as unknown as T;
            }
            throw new Error(`Unexpected entity ${entityName}`);
        },
        RunView: async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Task Types') {
                return { Success: true, Results: [{ ID: TYPE_ID, Name: 'Orchestrated Workflow' }] };
            }
            if (params.EntityName === 'MJ: Tasks') {
                const filter = params.ExtraFilter ?? '';
                if (filter.includes(`ID='${GRAPH_ID}'`)) {
                    return { Success: true, Results: [{ ...parentRow }] };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        },
        RunViews: async (items: RunViewParams[]) => {
            const results: Array<{ Success: boolean; Results: unknown[]; RowCount: number; TotalRowCount: number; ExecutionTime: number; ErrorMessage: string }> = [];
            for (const item of items) {
                if (item.EntityName === 'MJ: Task Types') {
                    results.push({ Success: true, Results: [{ ID: TYPE_ID, Name: 'Orchestrated Workflow' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' });
                } else if (item.EntityName === 'MJ: Tasks' && (item.ExtraFilter ?? '').includes(`ID='${GRAPH_ID}'`)) {
                    results.push({ Success: true, Results: [{ ...parentRow }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' });
                } else {
                    results.push({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' });
                }
            }
            return results;
        },
    } as unknown as IMetadataProvider;

    const claims = new TaskClaimStore('test-gov', 60);
    vi.spyOn(claims, 'TryWriteDebugFields').mockImplementation(async (_p, _id, fields) => {
        const isInitialPauseWrite = fields.some(
            (f) => f.Path === '$.debug.paused' && f.Value.Kind === 'bool' && f.Value.Value === true,
        );
        const isClearWrite = fields.some(
            (f) => f.Path === '$.debug.paused' && f.Value.Kind === 'null',
        );
        if (isInitialPauseWrite && blockFirstPauseWrite && !blockedOnce) {
            blockedOnce = true;
            firstPauseWriteEntered.resolve();
            await releaseFirstPauseWrite.promise;
        }
        debugWriteLog.push({ fields, clear: isClearWrite });
        parentRow.InputPayload = applyDebugFieldsToPayload(parentRow.InputPayload, fields);
        return true;
    });

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
        const res = await (provider as unknown as { RunView: (p: RunViewParams) => Promise<{ Success: boolean; Results: T[] }> }).RunView(params);
        return { ...res, RowCount: res.Results.length, ExecutionTime: 0, ErrorMessage: '' };
    });

    return {
        parentRow,
        provider,
        claims,
        debugWriteLog,
        firstPauseWriteEntered,
        releaseFirstPauseWrite,
        setBlockFirstPauseWrite: (b: boolean) => { blockFirstPauseWrite = b; },
        setCheckpointSaveFail: (f: boolean) => { checkpointSaveFail = f; },
        makeParentEntity,
        makeCompletedNode,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('TaskGraphGovernanceCoordinator — pause persistence vs ApproveAndResumePausedGraph serialization', () => {
    it('does not re-pause or permanently wedge an approved graph when ApproveAndResumePausedGraph races pauseGraphAndPersistCheckpoint', async () => {
        const h = createStandaloneGovernanceHarness();
        h.setBlockFirstPauseWrite(true);

        const coordinator = new TaskGraphGovernanceCoordinator(h.claims, {
            Enabled: true,
            LimitsOverride: { Budgets: { PerRun: { MaxCostUsd: 0.25 } } },
        });
        const pausedFrames: string[] = [];
        const observer: TaskGraphObserver = {
            OnFrame: (frame) => {
                if (frame.Kind === 'GraphPaused') {
                    pausedFrames.push(frame.ParentTaskID);
                }
            },
        };

        // 1. Trigger a budget-breach pause that suspends at the first TryWriteDebugFields await.
        const pausePromise = coordinator.RecordNodeSettlementAndEvaluate({
            Provider: h.provider,
            ContextUser: TEST_USER,
            GraphID: GRAPH_ID,
            Parent: h.makeParentEntity(),
            Task: h.makeCompletedNode(),
            Success: true,
            CostUsd: 1.0,
            TokensUsed: 500,
            Observer: observer,
        });

        await h.firstPauseWriteEntered.promise;

        // 2. While pauseGraphAndPersistCheckpoint is suspended, concurrently approve and resume the graph.
        const approvePromise = coordinator.ApproveAndResumePausedGraph({
            ParentTaskID: GRAPH_ID,
            Provider: h.provider,
            ContextUser: TEST_USER,
            BudgetExtension: { AdditionalCostUsd: 5.0 },
        });

        // Give approvePromise a chance to race while the original pause write is suspended.
        await new Promise<void>((r) => setTimeout(r, 15));
        h.releaseFirstPauseWrite.resolve();

        const [, approveRes] = await Promise.all([pausePromise, approvePromise]);

        expect(approveRes.Success).toBe(true);

        // Approved graph must stay unpaused in DB $.debug (never overwritten back to paused=true).
        const finalDebug = ParseTaskGraphDebugState(h.parentRow.InputPayload);
        expect(finalDebug.paused).not.toBe(true);
        expect(finalDebug.governancePauseActive).not.toBe(true);

        // In-memory state must not remain paused or wedged in PausePersistencePending.
        const diag = coordinator.GetGraphDiagnostics(GRAPH_ID);
        expect(diag?.PausedByGovernance).toBe(false);
        expect(diag?.PausePersistencePending).toBe(false);

        const blocked = await coordinator.IsGraphBlockedByGovernance(
            h.provider,
            GRAPH_ID,
            finalDebug,
            h.makeParentEntity(),
            TEST_USER,
        );
        expect(blocked).toBe(false);

        // Single-flight persistence emits GraphPaused exactly once (never duplicated).
        expect(pausedFrames).toHaveLength(1);
    });

    it('deduplicates concurrent FlushPendingPausePersistence against an in-flight pauseGraphAndPersistCheckpoint', async () => {
        const h = createStandaloneGovernanceHarness();
        h.setBlockFirstPauseWrite(true);

        const coordinator = new TaskGraphGovernanceCoordinator(h.claims, {
            Enabled: true,
            LimitsOverride: { Budgets: { PerRun: { MaxCostUsd: 0.25 } } },
        });
        const pausedFrames: string[] = [];
        const observer: TaskGraphObserver = {
            OnFrame: (frame) => {
                if (frame.Kind === 'GraphPaused') {
                    pausedFrames.push(frame.ParentTaskID);
                }
            },
        };

        const pausePromise = coordinator.RecordNodeSettlementAndEvaluate({
            Provider: h.provider,
            ContextUser: TEST_USER,
            GraphID: GRAPH_ID,
            Parent: h.makeParentEntity(),
            Task: h.makeCompletedNode(),
            Success: true,
            CostUsd: 1.0,
            TokensUsed: 500,
            Observer: observer,
        });

        await h.firstPauseWriteEntered.promise;

        const flushPromise = coordinator.FlushPendingPausePersistence(h.provider, GRAPH_ID, TEST_USER, observer);
        await Promise.resolve();
        h.releaseFirstPauseWrite.resolve();

        const [, flushRes] = await Promise.all([pausePromise, flushPromise]);

        expect(flushRes.Flushed).toBe(true);
        expect(flushRes.PausedByGovernance).toBe(true);
        expect(flushRes.PausePersistencePending).toBe(false);

        const initialPauseWrites = h.debugWriteLog.filter((entry) =>
            entry.fields.some((f) => f.Path === '$.debug.paused' && f.Value.Kind === 'bool' && f.Value.Value === true),
        );
        expect(initialPauseWrites).toHaveLength(1);
        expect(pausedFrames).toHaveLength(1);
    });
});

interface BudgetEvaluator { evaluateBudgetWithState(...args: unknown[]): Promise<unknown> }

describe('TaskGraphGovernanceCoordinator — a budget evaluation that began before an approval', () => {
    it('does not pause the graph again', async () => {
        const h = createStandaloneGovernanceHarness();
        const coordinator = new TaskGraphGovernanceCoordinator(h.claims, {
            Enabled: true,
            LimitsOverride: { Budgets: { PerRun: { MaxCostUsd: 0.25 } } },
        });
        const settle = () => coordinator.RecordNodeSettlementAndEvaluate({
            Provider: h.provider, ContextUser: TEST_USER, Parent: h.makeParentEntity(), Task: h.makeCompletedNode(),
            Success: true, CostUsd: 1.0, TokensUsed: 500,
        });
        // Hold the second node's budget read (a database query in production) across the approval.
        const held = createDeferred();
        const reached = createDeferred();
        const target = coordinator as unknown as BudgetEvaluator;
        const original = target.evaluateBudgetWithState.bind(coordinator);
        let calls = 0;
        vi.spyOn(target, 'evaluateBudgetWithState').mockImplementation(async (...args) => {
            const mine = ++calls;
            const result = await original(...args);
            if (mine === 1) { reached.resolve(); await held.promise; }
            return result;
        });
        const slow = settle();
        await reached.promise;
        await settle();
        expect(coordinator.GetGraphDiagnostics(GRAPH_ID)?.PausedByGovernance).toBe(true);
        const approved = await coordinator.ApproveAndResumePausedGraph({
            ParentTaskID: GRAPH_ID, Provider: h.provider, ContextUser: TEST_USER, BudgetExtension: { AdditionalCostUsd: 5.0 },
        });
        expect(approved.Success).toBe(true);
        held.resolve();
        await slow;
        expect(ParseTaskGraphDebugState(h.parentRow.InputPayload).paused).not.toBe(true);
    });
});
