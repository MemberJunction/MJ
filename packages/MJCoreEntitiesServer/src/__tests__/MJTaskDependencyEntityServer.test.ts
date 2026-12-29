/**
 * `MJTaskDependencyEntityServer`: a workflow's edges are the task-graph service's. An edge touching a workflow step
 * is created, changed or deleted only inside the dispatcher's runtime-security scope; edges between other tasks are
 * left alone. The base entity and the workflow lookups are stubbed, so only the guard runs.
 */
import { describe, it, expect, vi } from 'vitest';
import {
    BaseEntity,
    ServerOperationScopeManager,
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    TransactionVariable,
    ValidationResult,
} from '@memberjunction/core';
import { TASK_GRAPH_RUNTIME_SECURITY_OPERATION } from '@memberjunction/ai-core-plus';

const STEP = '00000000-0000-4000-8000-0000000000a1';
const OTHER_STEP = '00000000-0000-4000-8000-0000000000a2';
const TODO = '00000000-0000-4000-8000-0000000000b1';
const OTHER_TODO = '00000000-0000-4000-8000-0000000000b2';
const USER = { ID: '00000000-0000-4000-8000-0000000000c1' };

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('../custom/MJTaskEntityServer.server', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../custom/MJTaskEntityServer.server')>();
    return {
        ...actual,
        ResolveWorkflowTaskTypeID: async () => 'workflow-type',
        // IDs compare case-insensitively, as the database does.
        IsWorkflowStepTask: async (_provider: unknown, _user: unknown, taskID: string) => [STEP, OTHER_STEP].some((id) => id.toLowerCase() === taskID.toLowerCase()),
    };
});

type StubFieldState = { Value: unknown; OldValue: unknown };
/** The `EntityField` members a transaction group and the guard use. */
type StubField = StubFieldState & { Name: string; GetState(): StubFieldState; RestoreState(state: StubFieldState): void };

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    class MockMJTaskDependencyEntity {
        public TaskID: string | null = null;
        public DependsOnTaskID: string | null = null;
        public IsSaved = false;
        public ContextCurrentUser: { ID: string } | undefined = USER;
        public TransactionGroup: TransactionGroupBase | null = null;
        public RunViewProviderToUse = {};
        public ResultHistory: Array<{ Message: string }> = [];
        private storedValues = new Map<string, unknown>();
        public Set(name: string, value: unknown): void {
            const record = this as unknown as Record<string, unknown>;
            if (!this.storedValues.has(name)) {
                this.storedValues.set(name, record[name]);
            }
            record[name] = value;
        }
        public GetFieldByName(name: string): StubField {
            const record = this as unknown as Record<string, unknown>;
            const value = record[name];
            const oldValue = this.storedValues.has(name) ? this.storedValues.get(name) : value;
            const state = { Value: value, OldValue: oldValue };
            return {
                ...state,
                Name: name,
                GetState: () => state,
                RestoreState: (before) => {
                    record[name] = before.Value;
                    this.storedValues.set(name, before.OldValue);
                },
            };
        }
        public Validate(): ValidationResult {
            const result = new ValidationResult();
            result.Success = true;
            return result;
        }
        public async Save(): Promise<boolean> {
            return this.Validate().Success;
        }
        public async Delete(): Promise<boolean> {
            return true;
        }
    }
    class MockMJTaskEntity {
        public ID = TODO;
        public SecurityEnvelope: string | null = null;
        public Configuration: string | null = null;
        public StepType: string | null = null;
        public ParentID: string | null = null;
        public TypeID: string | null = 'ordinary-type';
        public UserID: string | null = null;
        public Type: string | null = null;
        public Status = 'Pending';
        public IsSaved = false;
        public ContextCurrentUser: { ID: string } | undefined = USER;
        public TransactionGroup: TransactionGroupBase | null = null;
        public RunViewProviderToUse = {};
        protected FlushJSONFieldObjects(): void {}
        public GetFieldByName(name: string): { Dirty: boolean; Value: unknown; OldValue: unknown } {
            const value = (this as unknown as Record<string, unknown>)[name];
            return { Dirty: false, Value: value, OldValue: value };
        }
        public Validate(): ValidationResult {
            const result = new ValidationResult();
            result.Success = true;
            return result;
        }
        public async Save(): Promise<boolean> {
            return this.Validate().Success;
        }
    }
    return { ...(await importOriginal<object>()), MJTaskDependencyEntity: MockMJTaskDependencyEntity, MJTaskEntity: MockMJTaskEntity };
});

import { MJTaskDependencyEntityServer } from '../custom/MJTaskDependencyEntityServer.server';
import { MJTaskEntityServer } from '../custom/MJTaskEntityServer.server';

type Edge = MJTaskDependencyEntityServer & { IsSaved: boolean; ResultHistory: Array<{ Message: string }> };

function edge(taskID: string, dependsOn: string, saved = false): Edge {
    const e = new MJTaskDependencyEntityServer() as Edge;
    e.TaskID = taskID;
    e.DependsOnTaskID = dependsOn;
    e.IsSaved = saved;
    return e;
}

const asService = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunWithAuthority(
    { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Task Dependencies'], userId: USER.ID },
    fn,
);

describe("MJTaskDependencyEntityServer: a workflow's edges are the task-graph service's", () => {
    it('refuses adding, changing or deleting an edge that gates a workflow step, with the reason', async () => {
        const added = edge(STEP, OTHER_STEP);
        expect(await added.Save()).toBe(false);
        expect(added.ResultHistory.at(-1)?.Message).toContain('written only by the task-graph service');
        expect(await edge(STEP, TODO, true).Save()).toBe(false);
        expect(await edge(STEP, TODO, true).Delete()).toBe(false);
    });

    it('leaves an ordinary task waiting on a workflow step alone: the dispatcher never reads that edge', async () => {
        expect(await edge(TODO, STEP).Save()).toBe(true);
        expect(await edge(TODO, STEP, true).Delete()).toBe(true);
    });

    it('lets the task-graph service write them', async () => {
        expect(await asService(() => edge(STEP, OTHER_STEP).Save())).toBe(true);
        expect(await asService(() => edge(STEP, OTHER_STEP, true).Delete())).toBe(true);
    });

    it('leaves edges between ordinary tasks alone', async () => {
        expect(await edge(TODO, OTHER_TODO).Save()).toBe(true);
        expect(await edge(TODO, OTHER_TODO, true).Delete()).toBe(true);
    });
});

describe('MJTaskDependencyEntityServer: transaction-group variables at Submit()', () => {
    class TestDependencyGroup extends TransactionGroupBase {
        public failNextSubmit = false;
        protected override async HandleSubmit(): Promise<TransactionResult[]> {
            const results: TransactionResult[] = [];
            for (const item of this.PendingTransactions) {
                this.SetEntityValuesFromVariables(item.BaseEntity);
                if (this.failNextSubmit) {
                    this.failNextSubmit = false;
                    results.push(new TransactionResult(item, new Error('transient failure'), false));
                    return results;
                }
                const row = (item.ExtraData as { row?: Record<string, unknown> } | undefined)?.row ?? {};
                this.SetVariableValuesFromEntity(item.BaseEntity, row);
                results.push(new TransactionResult(item, row, true));
            }
            return results;
        }
    }

    it('opts in to EnforceSyncValidateOnTransactionVariable', () => {
        expect(edge(TODO, OTHER_TODO).EnforceSyncValidateOnTransactionVariable).toBe(true);
    });

    it('refuses TransactionVariables repointing TaskID to a workflow step at Submit() (including after detach and Submit(true) retry)', async () => {
        for (const detach of [false, true]) {
            const tg = new TestDependencyGroup();
            const donor = {} as BaseEntity;
            const dep = edge(TODO, OTHER_TODO);
            dep.TransactionGroup = tg;
            expect(await dep.Save()).toBe(true);
            tg.AddVariable(new TransactionVariable('targetStep', donor, 'Description', 'Define'));
            tg.AddVariable(new TransactionVariable('targetStep', dep as unknown as BaseEntity, 'TaskID', 'Use'));
            tg.AddTransaction(new TransactionItem(donor, 'Update', '', null, { row: { Description: STEP } }, () => {}));
            tg.AddTransaction(new TransactionItem(dep as unknown as BaseEntity, 'Create', '', null, { row: {} }, () => {}));
            if (detach) {
                dep.TransactionGroup = null;
            }
            expect(await tg.Submit(), `detach=${detach} must refuse`).toBe(false);
            expect(await tg.Submit(true), `detach=${detach} retry must still refuse`).toBe(false);
        }
    });

    it('allows linking a new dependency to a new ordinary MJTaskEntityServer in the same TransactionGroup (including Submit(true) retry)', async () => {
        vi.spyOn(MJTaskEntityServer.prototype as unknown as { resolveWorkflowFacts(): Promise<unknown> }, 'resolveWorkflowFacts')
            .mockResolvedValue({ WorkflowTypeID: 'workflow-type', StoredParentIsWorkflow: false, NextParentIsWorkflow: false });

        const tg = new TestDependencyGroup();
        tg.failNextSubmit = true;

        const ordTask = new MJTaskEntityServer();
        ordTask.TransactionGroup = tg;
        expect(await ordTask.Save()).toBe(true);

        const dep = edge('', OTHER_TODO);
        dep.TaskID = null as unknown as string;
        dep.TransactionGroup = tg;
        expect(await dep.Save()).toBe(true);

        tg.AddVariable(new TransactionVariable('newTaskId', ordTask as unknown as BaseEntity, 'ID', 'Define'));
        tg.AddVariable(new TransactionVariable('newTaskId', dep as unknown as BaseEntity, 'TaskID', 'Use'));
        tg.AddTransaction(new TransactionItem(ordTask as unknown as BaseEntity, 'Create', '', null, { row: { ID: TODO } }, () => {}));
        tg.AddTransaction(new TransactionItem(dep as unknown as BaseEntity, 'Create', '', null, { row: {} }, () => {}));

        expect(await tg.Submit()).toBe(false);
        expect(tg.Status).toBe('Failed');
        expect(await tg.Submit(true)).toBe(true);
        expect(tg.Status).toBe('Complete');
        expect(dep.TaskID).toBe(TODO);
    });

    it('keeps tg1 TaskID check intact after detach + second direct Save() or second TG commit', async () => {
        // 1. Detach + benign direct Save() does not clear tg1's TaskID verification.
        const tg1 = new TestDependencyGroup();
        const donor1 = {} as BaseEntity;
        const dep1 = edge(TODO, OTHER_TODO, true);
        dep1.TransactionGroup = tg1;
        expect(await dep1.Save()).toBe(true);
        tg1.AddVariable(new TransactionVariable('targetStep', donor1, 'Description', 'Define'));
        tg1.AddVariable(new TransactionVariable('targetStep', dep1 as unknown as BaseEntity, 'TaskID', 'Use'));
        tg1.AddTransaction(new TransactionItem(donor1, 'Update', '', null, { row: { Description: STEP } }, () => {}));
        tg1.AddTransaction(new TransactionItem(dep1 as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));

        dep1.TransactionGroup = null;
        expect(await dep1.Save()).toBe(true);
        expect(await tg1.Submit()).toBe(false);

        // 2. Enrolling in tg2 and committing tg2 does not clear tg1's TaskID verification.
        const tgA = new TestDependencyGroup();
        const tgB = new TestDependencyGroup();
        const donorA = {} as BaseEntity;
        const dep2 = edge(TODO, OTHER_TODO, true);
        dep2.TransactionGroup = tgA;
        expect(await dep2.Save()).toBe(true);
        tgA.AddVariable(new TransactionVariable('targetStep', donorA, 'Description', 'Define'));
        tgA.AddVariable(new TransactionVariable('targetStep', dep2 as unknown as BaseEntity, 'TaskID', 'Use'));
        tgA.AddTransaction(new TransactionItem(donorA, 'Update', '', null, { row: { Description: STEP } }, () => {}));
        tgA.AddTransaction(new TransactionItem(dep2 as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));

        dep2.TransactionGroup = tgB;
        expect(await dep2.Save()).toBe(true);
        tgB.AddTransaction(new TransactionItem(dep2 as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));
        expect(await tgB.Submit()).toBe(true);
        expect(await tgA.Submit()).toBe(false);
    });
});
