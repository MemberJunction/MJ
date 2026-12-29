import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DatabaseProviderBase,
    RunView,
    UserInfo,
    type EntityTransactionScope,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import type { MJTaskDependencyEntity, MJTaskEntity } from '@memberjunction/core-entities';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { TaskNode, type TaskGraphSpec } from '@memberjunction/ai-core-plus';
import { TaskGraphService, type TaskGraphSubmitContext } from '../TaskGraphService';
import { TaskGraphCallerNotificationService, type TaskGraphQueuedSubmissionSnapshot } from '../queue-dispatch';
import * as KickModule from '../task-graph-kick';

const TEST_USER = new UserInfo(null, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Owner',
    Type: 'Owner',
});
const ENV_ID = '22222222-2222-4222-8222-222222222222';
const TYPE_ID = '33333333-3333-4333-8333-333333333333';
const ACTION_ID = '44444444-4444-4444-8444-444444444444';
const PARENT_ID = '55555555-5555-4555-8555-555555555555';

interface StoredTask {
    ID: string;
    ParentID: string | null;
    TypeID: string;
    EnvironmentID: string;
    Name: string;
    Description: string | null;
    Status: MJTaskEntity['Status'];
    StepType: MJTaskEntity['StepType'];
    ActionID: string | null;
    AgentID: string | null;
    PromptID: string | null;
    UserID: string | null;
    AgentRunID: string | null;
    ConversationDetailID: string | null;
    ClaimedBy: string | null;
    CompletedAt: Date | null;
    PercentComplete: number;
    ErrorMessage: string | null;
    InputPayload: string | null;
    OutputPayload: string | null;
    Configuration: string | null;
    SecurityEnvelope: string | null;
}

function createQueuedSpec(): TaskGraphSpec {
    return {
        workflowName: 'Queued Test Workflow',
        dispatch: 'Queue',
        tasks: [
            TaskNode.Action(
                { tempId: 's1', name: 'Step 1', description: 'First step', dependsOn: [] },
                { actionName: 'DoWork' },
            ),
            TaskNode.Action(
                { tempId: 's2', name: 'Step 2', description: 'Second step', dependsOn: ['s1'] },
                { actionName: 'DoWork' },
            ),
        ],
    };
}

function createQueuedParentStore(options?: {
    initialStatus?: MJTaskEntity['Status'];
    delayChildSaveMs?: number;
    useSqlProvider?: boolean;
}) {
    const tasks = new Map<string, StoredTask>();
    const deps: Array<{ ID: string; TaskID: string; DependsOnTaskID: string }> = [];
    const sqlLog: Array<{ sql: string; params: unknown[] }> = [];
    const parentSaveCalls: Array<{ status: string; inputPayload: string | null }> = [];
    const spec = createQueuedSpec();
    const snapshot: TaskGraphQueuedSubmissionSnapshot = {
        Spec: spec,
        EnvironmentID: ENV_ID,
        ConversationDetailID: null,
        AgentRunID: null,
        AgentID: null,
        RoutineID: null,
        ReinvokeDepth: 0,
        SubmittedByUserID: TEST_USER.ID,
        Topic: 'mj.taskgraph.runs',
        Isolation: 'Worker',
        SubmittedAt: new Date().toISOString(),
    };
    tasks.set(PARENT_ID.toLowerCase(), {
        ID: PARENT_ID,
        ParentID: null,
        TypeID: TYPE_ID,
        EnvironmentID: ENV_ID,
        Name: spec.workflowName,
        Description: null,
        Status: options?.initialStatus ?? 'Pending',
        StepType: 'Action',
        ActionID: null,
        AgentID: null,
        PromptID: null,
        UserID: TEST_USER.ID,
        AgentRunID: null,
        ConversationDetailID: null,
        ClaimedBy: null,
        CompletedAt: null,
        PercentComplete: 0,
        ErrorMessage: null,
        InputPayload: JSON.stringify({
            submittedByUserID: TEST_USER.ID,
            isolation: 'Worker',
            callerNotification: {
                NotificationID: `${PARENT_ID}:init`,
                ParentTaskID: PARENT_ID,
                WorkflowName: spec.workflowName,
                Status: options?.initialStatus === 'Cancelled' ? 'Ready' : 'Pending',
                ...(options?.initialStatus === 'Cancelled' ? { TerminalOutcome: 'Cancelled' } : {}),
                CreatedAt: new Date().toISOString(),
            },
        }),
        OutputPayload: null,
        Configuration: JSON.stringify({ queuedSubmission: snapshot }),
        SecurityEnvelope: null,
    });

    const wrapTask = (initial?: StoredTask): MJTaskEntity => {
        const local: StoredTask = initial
            ? { ...initial }
            : {
                  ID: '',
                  ParentID: null,
                  TypeID: TYPE_ID,
                  EnvironmentID: ENV_ID,
                  Name: '',
                  Description: null,
                  Status: 'Pending',
                  StepType: 'Action',
                  ActionID: null,
                  AgentID: null,
                  PromptID: null,
                  UserID: null,
                  AgentRunID: null,
                  ConversationDetailID: null,
                  ClaimedBy: null,
                  CompletedAt: null,
                  PercentComplete: 0,
                  ErrorMessage: null,
                  InputPayload: null,
                  OutputPayload: null,
                  Configuration: null,
                  SecurityEnvelope: null,
              };
        return {
            get ID() { return local.ID; },
            set ID(v: string) { local.ID = v; },
            get ParentID() { return local.ParentID; },
            set ParentID(v: string | null) { local.ParentID = v; },
            get TypeID() { return local.TypeID; },
            set TypeID(v: string) { local.TypeID = v; },
            get EnvironmentID() { return local.EnvironmentID; },
            set EnvironmentID(v: string) { local.EnvironmentID = v; },
            get Name() { return local.Name; },
            set Name(v: string) { local.Name = v; },
            get Description() { return local.Description; },
            set Description(v: string | null) { local.Description = v; },
            get Status() { return local.Status; },
            set Status(v: MJTaskEntity['Status']) { local.Status = v; },
            get StepType() { return local.StepType; },
            set StepType(v: MJTaskEntity['StepType']) { local.StepType = v; },
            get ActionID() { return local.ActionID; },
            set ActionID(v: string | null) { local.ActionID = v; },
            get AgentID() { return local.AgentID; },
            set AgentID(v: string | null) { local.AgentID = v; },
            get PromptID() { return local.PromptID; },
            set PromptID(v: string | null) { local.PromptID = v; },
            get UserID() { return local.UserID; },
            set UserID(v: string | null) { local.UserID = v; },
            get AgentRunID() { return local.AgentRunID; },
            set AgentRunID(v: string | null) { local.AgentRunID = v; },
            get ConversationDetailID() { return local.ConversationDetailID; },
            set ConversationDetailID(v: string | null) { local.ConversationDetailID = v; },
            get ClaimedBy() { return local.ClaimedBy; },
            set ClaimedBy(v: string | null) { local.ClaimedBy = v; },
            get CompletedAt() { return local.CompletedAt; },
            set CompletedAt(v: Date | null) { local.CompletedAt = v; },
            get PercentComplete() { return local.PercentComplete; },
            set PercentComplete(v: number) { local.PercentComplete = v; },
            get ErrorMessage() { return local.ErrorMessage; },
            set ErrorMessage(v: string | null) { local.ErrorMessage = v; },
            get InputPayload() { return local.InputPayload; },
            set InputPayload(v: string | null) { local.InputPayload = v; },
            get OutputPayload() { return local.OutputPayload; },
            set OutputPayload(v: string | null) { local.OutputPayload = v; },
            get Configuration() { return local.Configuration; },
            set Configuration(v: string | null) { local.Configuration = v; },
            get SecurityEnvelope() { return local.SecurityEnvelope; },
            set SecurityEnvelope(v: string | null) { local.SecurityEnvelope = v; },
            LatestResult: { CompleteMessage: '' },
            NewRecord: () => {
                if (!local.ID) local.ID = randomUUID();
                return true;
            },
            Load: async (id: string) => {
                const found = tasks.get(id.toLowerCase());
                if (!found) return false;
                Object.assign(local, found);
                return true;
            },
            Save: async () => {
                if (!local.ID) local.ID = randomUUID();
                if (local.ParentID && options?.delayChildSaveMs) {
                    await new Promise<void>((r) => setTimeout(r, options.delayChildSaveMs));
                }
                if (local.ID.toLowerCase() === PARENT_ID.toLowerCase()) {
                    parentSaveCalls.push({ status: local.Status, inputPayload: local.InputPayload });
                }
                tasks.set(local.ID.toLowerCase(), { ...local });
                return true;
            },
        } as unknown as MJTaskEntity;
    };

    const runViewImpl = (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Task Types') {
            return { Success: true, Results: [{ ID: TYPE_ID, Name: 'Orchestrated Workflow' }] };
        }
        if (params.EntityName === 'MJ: Actions') {
            return { Success: true, Results: [{ ID: ACTION_ID, Name: 'DoWork', Status: 'Active' }] };
        }
        if (params.EntityName === 'MJ: Tasks') {
            const filter = params.ExtraFilter ?? '';
            const parentMatch = /ParentID='([^']+)'/i.exec(filter);
            if (parentMatch?.[1]) {
                const pid = parentMatch[1].toLowerCase();
                const rows = [...tasks.values()].filter((t) => t.ParentID?.toLowerCase() === pid);
                return {
                    Success: true,
                    Results: params.ResultType === 'simple' ? rows : rows.map((r) => wrapTask(r)),
                };
            }
        }
        return { Success: true, Results: [] };
    };

    const executeSQLImpl = async (sql: string, params: unknown[] = []) => {
        sqlLog.push({ sql, params });
        if (sql.includes('sp_getapplock')) {
            return [{ LockResult: 0 }];
        }
        if (sql.includes('spTaskGraphUpdateParentProgress')) {
            const [parentId, status, pct] = params as [string, MJTaskEntity['Status'], number];
            const row = tasks.get(parentId.toLowerCase());
            if (!row || ['Complete', 'Failed', 'Cancelled', 'Skipped', 'Blocked'].includes(row.Status)) {
                return [{ AffectedRows: 0 }];
            }
            row.Status = status;
            row.PercentComplete = pct;
            return [{ AffectedRows: 1 }];
        }
        if (sql.includes('spTaskGraphCancelTask')) {
            const [taskId] = params as [string];
            const row = tasks.get(taskId.toLowerCase());
            if (!row || ['Complete', 'Failed', 'Cancelled', 'Skipped', 'Blocked'].includes(row.Status)) {
                return [{ AffectedRows: 0 }];
            }
            row.Status = 'Cancelled';
            return [{ AffectedRows: 1 }];
        }
        return [{ AffectedRows: 1 }];
    };

    const dialect = new SQLServerDialect();
    const provider: IMetadataProvider = options?.useSqlProvider
        ? (() => {
              const db: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
              Object.defineProperty(db, 'PlatformKey', { value: 'sqlserver' });
              Object.defineProperty(db, 'MJCoreSchemaName', { value: '__mj' });
              Object.defineProperty(db, 'Dialect', { value: dialect });
              const scope: EntityTransactionScope = {
                  IsNested: false,
                  Commit: async () => undefined,
                  Rollback: async () => undefined,
              };
              Object.assign(db, {
                  BuildParameterPlaceholder: (i: number) => `@p${i}`,
                  BeginEntityTransaction: async () => scope,
                  ExecuteSQL: executeSQLImpl,
                  RunView: async (params: RunViewParams) => runViewImpl(params),
                  GetEntityObject: async <T>(entityName: string): Promise<T> => {
                      if (entityName === 'MJ: Tasks') return wrapTask() as unknown as T;
                      if (entityName === 'MJ: Task Dependencies') {
                          const dep = { ID: '', TaskID: '', DependsOnTaskID: '' };
                          return {
                              ...dep,
                              set TaskID(v: string) { dep.TaskID = v; },
                              set DependsOnTaskID(v: string) { dep.DependsOnTaskID = v; },
                              set DependencyType(_v: string) {},
                              set Condition(_v: string | null) {},
                              set ExclusiveGroup(_v: string | null) {},
                              set Priority(_v: number) {},
                              set Sequence(_v: number) {},
                              LatestResult: { CompleteMessage: '' },
                              NewRecord: () => { dep.ID = randomUUID(); return true; },
                              Save: async () => { deps.push({ ...dep }); return true; },
                          } as unknown as MJTaskDependencyEntity as unknown as T;
                      }
                      throw new Error(`Unexpected entity ${entityName}`);
                  },
              });
              return db;
          })()
        : ({
              MJCoreSchemaName: '__mj',
              PlatformKey: 'sqlserver',
              Dialect: dialect,
              BuildParameterPlaceholder: (i: number) => `@p${i}`,
              ExecuteSQL: executeSQLImpl,
              RunView: async (params: RunViewParams) => runViewImpl(params),
              GetEntityObject: async <T>(entityName: string): Promise<T> => {
                  if (entityName === 'MJ: Tasks') return wrapTask() as unknown as T;
                  if (entityName === 'MJ: Task Dependencies') {
                      const dep = { ID: '', TaskID: '', DependsOnTaskID: '' };
                      return {
                          ...dep,
                          set TaskID(v: string) { dep.TaskID = v; },
                          set DependsOnTaskID(v: string) { dep.DependsOnTaskID = v; },
                          set DependencyType(_v: string) {},
                          set Condition(_v: string | null) {},
                          set ExclusiveGroup(_v: string | null) {},
                          set Priority(_v: number) {},
                          set Sequence(_v: number) {},
                          LatestResult: { CompleteMessage: '' },
                          NewRecord: () => { dep.ID = randomUUID(); return true; },
                          Save: async () => { deps.push({ ...dep }); return true; },
                      } as unknown as MJTaskDependencyEntity as unknown as T;
                  }
                  throw new Error(`Unexpected entity ${entityName}`);
              },
          } as unknown as IMetadataProvider);

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
        const res = runViewImpl(params);
        return { Success: res.Success, Results: res.Results as T[], RowCount: res.Results.length, ExecutionTime: 0, ErrorMessage: '' };
    });

    return {
        tasks,
        deps,
        sqlLog,
        parentSaveCalls,
        provider,
        getParent: () => tasks.get(PARENT_ID.toLowerCase())!,
        getChildren: () => [...tasks.values()].filter((t) => t.ParentID?.toLowerCase() === PARENT_ID.toLowerCase()),
        context: (): TaskGraphSubmitContext => ({
            EnvironmentID: ENV_ID,
            ContextUser: TEST_USER,
            Provider: provider,
        }),
    };
}

afterEach(() => {
    vi.restoreAllMocks();
    TaskGraphCallerNotificationService.Instance.ResetInMemoryState();
});

describe('TaskGraphService.MaterializeQueuedGraph — cancellation safety & concurrent delivery deduplication', () => {
    it('aborts without inserting children or resurrecting parent when parent is already Cancelled', async () => {
        const store = createQueuedParentStore({ initialStatus: 'Cancelled' });
        const kickSpy = vi.spyOn(KickModule, 'KickTaskGraphDispatchers').mockImplementation(() => undefined);

        const res = await new TaskGraphService().MaterializeQueuedGraph(PARENT_ID, store.context());

        expect(res.Success).toBe(false);
        expect(store.getChildren()).toHaveLength(0);
        expect(store.getParent().Status).toBe('Cancelled');
        expect(kickSpy).not.toHaveBeenCalled();
    });

    it('never resurrects a queued parent cancelled mid-materialization or erases its callerNotification', async () => {
        const store = createQueuedParentStore();
        const kickSpy = vi.spyOn(KickModule, 'KickTaskGraphDispatchers').mockImplementation(() => undefined);
        const svc = new TaskGraphService();

        // Pause materialization AFTER parent.Load() & initial loadChildren(), BEFORE transaction commit,
        // so Cancel runs against the empty queued parent in between.
        let enteredActions = false;
        const actionsEntered = new Promise<void>((resolve) => {
            // The store already mocked RunView, and spying again returns that same mock, so take its implementation.
            const storeRunView = vi.mocked(RunView.prototype.RunView).getMockImplementation()!;
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView, params: RunViewParams, user?: UserInfo) {
                if (params.EntityName === 'MJ: Actions' && !enteredActions) {
                    enteredActions = true;
                    resolve();
                    await cancelFinished;
                }
                return storeRunView.call(this, params, user);
            });
        });

        let finishCancel!: () => void;
        const cancelFinished = new Promise<void>((r) => {
            finishCancel = r;
        });

        const materializePromise = svc.MaterializeQueuedGraph(PARENT_ID, store.context());
        await actionsEntered;

        const cancelRes = await svc.Cancel(PARENT_ID, store.context());
        expect(cancelRes.Success).toBe(true);
        expect(store.getParent().Status).toBe('Cancelled');
        finishCancel();

        const matRes = await materializePromise;

        expect(matRes.Success).toBe(false);
        expect(store.getChildren()).toHaveLength(0);
        expect(store.getParent().Status).toBe('Cancelled');
        const payload = JSON.parse(store.getParent().InputPayload ?? '{}') as {
            callerNotification?: { Status?: string; TerminalOutcome?: string };
        };
        expect(payload.callerNotification?.Status).toBe('Ready');
        expect(payload.callerNotification?.TerminalOutcome).toBe('Cancelled');
        // KickTaskGraphDispatchers was only called by Cancel, not by aborted MaterializeQueuedGraph.
        expect(kickSpy).toHaveBeenCalledTimes(1);
    });

    it('serializes concurrent WorkQueue deliveries so children are materialized exactly once (no duplicates)', async () => {
        const store = createQueuedParentStore({ delayChildSaveMs: 15 });
        vi.spyOn(KickModule, 'KickTaskGraphDispatchers').mockImplementation(() => undefined);
        const svc = new TaskGraphService();

        const [r1, r2] = await Promise.all([
            svc.MaterializeQueuedGraph(PARENT_ID, store.context()),
            svc.MaterializeQueuedGraph(PARENT_ID, store.context()),
        ]);

        expect(r1.Success).toBe(true);
        expect(r2.Success).toBe(true);
        expect([r1.AlreadyMaterialized, r2.AlreadyMaterialized].sort()).toEqual([false, true]);
        expect(store.getChildren()).toHaveLength(2);
        expect(store.deps).toHaveLength(1);
        expect(store.getParent().Status).toBe('In Progress');
    });

    it('takes a transaction-scoped lock and uses guarded spTaskGraphUpdateParentProgress instead of full-row parent.Save()', async () => {
        const store = createQueuedParentStore({ useSqlProvider: true });
        vi.spyOn(KickModule, 'KickTaskGraphDispatchers').mockImplementation(() => undefined);

        const res = await new TaskGraphService().MaterializeQueuedGraph(PARENT_ID, store.context());

        expect(res.Success).toBe(true);
        expect(res.AlreadyMaterialized).toBe(false);
        expect(store.sqlLog.some((s) => s.sql.includes('sp_getapplock'))).toBe(true);
        expect(store.sqlLog.some((s) => s.sql.includes('spTaskGraphUpdateParentProgress'))).toBe(true);
        expect(store.parentSaveCalls).toHaveLength(0);
        expect(store.getParent().Status).toBe('In Progress');
        expect(store.getChildren()).toHaveLength(2);
    });
});
