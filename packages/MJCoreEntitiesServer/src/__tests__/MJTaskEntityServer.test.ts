/**
 * `MJTaskEntityServer` keeps `Task.SecurityEnvelope` immutable after insert (the envelope holds the
 * constraints of the run that submitted a task graph, and an edit could only loosen them) and keeps
 * the runtime security fields of `Task.Configuration` dispatcher-owned (an edit could clear a step's
 * recorded taint, or change what its compensation runs with).
 *
 * The generated base is mocked to a minimal stub whose `Validate()` succeeds and whose fields report
 * dirtiness and their stored value, so the test exercises only the guards the subclass adds.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { BaseEntity, ServerOperationScopeManager, TransactionGroupBase, TransactionItem, TransactionResult, TransactionVariable, ValidationResult } from '@memberjunction/core';
import { TASK_GRAPH_RUNTIME_SECURITY_OPERATION } from '@memberjunction/ai-core-plus';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

type StubFieldState = { Dirty: boolean; OldValue: unknown; Value: unknown };
/** The `EntityField` members a transaction group and the guard use. */
type StubField = StubFieldState & { Name: string; GetState(): StubFieldState; RestoreState(state: StubFieldState): void };

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    class MockMJTaskEntity {
        public ID = '00000000-0000-4000-8000-000000000001';
        public SecurityEnvelope: string | null = null;
        public envelopeDirty = false;
        public Configuration: string | null = null;
        /** The `Configuration` the row held before this save. */
        public storedConfiguration: string | null = null;
        public StepType: string | null = 'Action';
        public ParentID: string | null = '00000000-0000-4000-8000-0000000000aa';
        public TypeID: string | null = null;
        public UserID: string | null = null;
        /** The task type's name, as the view joins it. */
        public Type: string | null = null;
        public Status = 'Pending';
        /** The `Status` the row held before this save. */
        public storedStatus = 'Pending';
        public ContextCurrentUser: { ID: string } | undefined = undefined;
        public TransactionGroup: TransactionGroupBase | null = null;
        /** Other columns this save changes. */
        public dirtyFields = new Set<string>();
        private storedFieldValues = new Map<string, unknown>();
        private saved = false;
        public get IsSaved(): boolean {
            return this.saved;
        }
        public markSaved(): void {
            this.saved = true;
        }
        public Set(name: string, value: unknown): void {
            const record = this as unknown as Record<string, unknown>;
            if (name === 'SecurityEnvelope') {
                this.envelopeDirty = value !== this.SecurityEnvelope;
                this.SecurityEnvelope = value as string | null;
                return;
            }
            if (name === 'Configuration') {
                this.Configuration = value as string | null;
                return;
            }
            if (name === 'Status') {
                this.Status = value as string;
                return;
            }
            if (!this.storedFieldValues.has(name)) {
                this.storedFieldValues.set(name, record[name]);
            }
            record[name] = value;
            this.dirtyFields.add(name);
        }
        public GetFieldByName(name: string): StubField {
            const state = this.fieldState(name);
            return { ...state, Name: name, GetState: () => state, RestoreState: (before) => this.restoreField(name, before) };
        }
        private restoreField(name: string, state: StubFieldState): void {
            (this as unknown as Record<string, unknown>)[name] = state.Value;
            if (name === 'SecurityEnvelope') {
                this.envelopeDirty = state.Dirty;
            } else if (!state.Dirty) {
                this.dirtyFields.delete(name);
                this.storedFieldValues.delete(name);
            }
        }
        private fieldState(name: string): StubFieldState {
            if (name === 'SecurityEnvelope') return { Dirty: this.envelopeDirty, OldValue: this.SecurityEnvelope, Value: this.SecurityEnvelope };
            if (name === 'Configuration') return { Dirty: this.Configuration !== this.storedConfiguration, OldValue: this.storedConfiguration, Value: this.Configuration };
            if (name === 'Status') return { Dirty: this.Status !== this.storedStatus, OldValue: this.storedStatus, Value: this.Status };
            const value = (this as unknown as Record<string, unknown>)[name];
            const oldValue = this.storedFieldValues.has(name) ? this.storedFieldValues.get(name) : value;
            return { Dirty: this.dirtyFields.has(name), OldValue: oldValue, Value: value };
        }
        public onFlushJSON?: () => void;
        protected FlushJSONFieldObjects(): void {
            this.onFlushJSON?.();
        }
        public Validate(): ValidationResult {
            const result = new ValidationResult();
            result.Success = true;
            return result;
        }
        /** As `BaseEntity.ValidateAsync`: nothing of its own. */
        public async ValidateAsync(): Promise<ValidationResult> {
            const result = new ValidationResult();
            result.Success = true;
            return result;
        }
        /** As `BaseEntity.Save`: validates, and writes only when that passes. */
        public async Save(): Promise<boolean> {
            return this.Validate().Success;
        }
    }
    return { ...(await importOriginal<object>()), MJTaskEntity: MockMJTaskEntity };
});

import { ExecutableConfigurationChanged, MJTaskEntityServer, RuntimeSecurityChangeRefusal, SecurityEnvelopeChangeRefusal } from '../custom/MJTaskEntityServer.server';

/** The workflow task type's ID in these tests. */
const WORKFLOW_TYPE = '00000000-0000-4000-8000-0000000000ff';

/**
 * `Save` resolves workflow membership with database reads; here a row says it directly: `parentIsWorkflow` (default
 * true) for its stored parent, `nextParentIsWorkflow` (default: the same) for the parent this save gives it.
 */
type FactsHooks = { parentIsWorkflow?: boolean; nextParentIsWorkflow?: boolean };
// Per test: the shared config restores mocks before each one.
beforeEach(() => {
    vi.spyOn(MJTaskEntityServer.prototype as unknown as { resolveWorkflowFacts(): Promise<unknown> }, 'resolveWorkflowFacts')
        .mockImplementation(async function (this: FactsHooks) {
            const stored = this.parentIsWorkflow ?? true;
            return { WorkflowTypeID: WORKFLOW_TYPE, StoredParentIsWorkflow: stored, NextParentIsWorkflow: this.nextParentIsWorkflow ?? stored };
        });
});

type TestTask = MJTaskEntityServer & { envelopeDirty: boolean; storedConfiguration: string | null; markSaved(): void };

function task(opts: { saved: boolean; envelopeDirty?: boolean; stored?: object | null; next?: object | null }): TestTask {
    const t = new MJTaskEntityServer() as TestTask;
    t.SecurityEnvelope = '{"Version":1,"IsRunTainted":false}';
    t.envelopeDirty = opts.envelopeDirty ?? false;
    t.storedConfiguration = opts.stored ? JSON.stringify(opts.stored) : null;
    const next = opts.next === undefined ? opts.stored : opts.next;
    t.Configuration = next ? JSON.stringify(next) : null;
    if (opts.saved) t.markSaved();
    return t;
}

const config = (runtime: object, extra: object = {}): string => JSON.stringify({ inputMapping: '{"A":"payload.a"}', ...extra, runtime });

describe('SecurityEnvelopeChangeRefusal', () => {
    it('allows writing the envelope on a new row (the server submitting a graph)', () => {
        expect(SecurityEnvelopeChangeRefusal(false, true)).toBeNull();
    });

    it('allows saving an existing row that leaves the envelope alone', () => {
        expect(SecurityEnvelopeChangeRefusal(true, false)).toBeNull();
    });

    it('refuses changing the envelope on an existing row', () => {
        expect(SecurityEnvelopeChangeRefusal(true, true)).toContain('cannot be changed');
    });
});

describe('RuntimeSecurityChangeRefusal', () => {
    const tainted = config({ actionLogID: 'log-1', isOutputTainted: true, actionInput: { OrderID: 'ORD-42' } });

    it("refuses setting a step's recorded taint back to false", () => {
        expect(RuntimeSecurityChangeRefusal(tainted, config({ actionLogID: 'log-1', isOutputTainted: false, actionInput: { OrderID: 'ORD-42' } })))
            .toContain('isOutputTainted');
    });

    it('refuses removing the recorded taint, or the whole runtime bag', () => {
        expect(RuntimeSecurityChangeRefusal(tainted, config({ actionLogID: 'log-1', actionInput: { OrderID: 'ORD-42' } }))).toContain('isOutputTainted');
        expect(RuntimeSecurityChangeRefusal(tainted, JSON.stringify({ inputMapping: '{}' }))).not.toBeNull();
        expect(RuntimeSecurityChangeRefusal(tainted, null)).not.toBeNull();
        expect(RuntimeSecurityChangeRefusal(tainted, '{not json')).not.toBeNull();
    });

    it('refuses changing the parameters a compensation runs with', () => {
        expect(RuntimeSecurityChangeRefusal(tainted, config({ actionLogID: 'log-1', isOutputTainted: true, actionInput: { OrderID: 'ORD-99' } })))
            .toContain('actionInput');
    });

    it('refuses a new row that arrives with runtime security fields already recorded', () => {
        expect(RuntimeSecurityChangeRefusal(null, config({ isOutputTainted: false }))).toContain('isOutputTainted');
    });

    it('allows an edit that leaves them as they were, and rows that have none', () => {
        expect(RuntimeSecurityChangeRefusal(tainted, JSON.stringify({ ...JSON.parse(tainted), layout: { x: 1, y: 2 } }))).toBeNull();
        expect(RuntimeSecurityChangeRefusal(null, JSON.stringify({ inputMapping: '{}' }))).toBeNull();
    });

    it('refuses changing any other key the step recorded when it ran, such as the action log its compensation undoes', () => {
        expect(RuntimeSecurityChangeRefusal(config({ actionLogID: 'a' }), config({ actionLogID: 'b' }))).toContain('actionLogID');
    });
});

describe('MJTaskEntityServer.Validate', () => {
    it('fails validation when an existing task changes its envelope', () => {
        const result = task({ saved: true, envelopeDirty: true }).Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors[0].Source).toBe('SecurityEnvelope');
    });

    it('passes when a new task sets its envelope (a graph row, made by the task-graph service)', () => {
        const asService = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Tasks'] },
            fn,
        );
        const t = task({ saved: false, envelopeDirty: true });
        t.ContextCurrentUser = { ID: '00000000-0000-4000-8000-0000000000a1' };
        expect(asService(() => t.Validate().Success)).toBe(true);
    });

    it('passes when an existing task saves other fields', () => {
        expect(task({ saved: true, envelopeDirty: false }).Validate().Success).toBe(true);
    });

    it("refuses a save that clears a step's recorded taint, whoever makes it", () => {
        const result = task({ saved: true, stored: { runtime: { isOutputTainted: true } }, next: { runtime: { isOutputTainted: false } } }).Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors[0].Source).toBe('Configuration');
    });

    it("passes the dispatcher's own full-row saves, which carry the recorded fields unchanged", () => {
        const stored = { runtime: { isOutputTainted: true, actionInput: { OrderID: 'ORD-42' } } };
        expect(task({ saved: true, stored, next: { ...stored, layout: { x: 10, y: 20 } } }).Validate().Success).toBe(true);
    });
});

describe('MJTaskEntityServer: who completed a Human step, and the dispatcher scope', () => {
    const DISPATCHER = { ID: '00000000-0000-4000-8000-0000000000d1' };
    const REVIEWER = { ID: '00000000-0000-4000-8000-0000000000e2' };
    const OTHER = { ID: '00000000-0000-4000-8000-0000000000f3' };
    type HumanTask = TestTask & { StepType: string | null; Status: string; storedStatus: string; ContextCurrentUser: { ID: string } | undefined };

    /** A Human step assigned to REVIEWER, saved as `user`. */
    function human(user: { ID: string }, opts: { storedStatus?: string; stored?: object | null; next?: object | null } = {}): HumanTask {
        const t = task({ saved: true, stored: opts.stored ?? { human: { instructions: 'x' } }, next: opts.next }) as HumanTask;
        t.StepType = 'Human';
        (t as unknown as { UserID: string }).UserID = REVIEWER.ID;
        t.storedStatus = opts.storedStatus ?? 'Pending';
        t.Status = 'Complete';
        t.ContextCurrentUser = user;
        return t;
    }
    const completedBy = (t: TestTask): unknown => (JSON.parse(t.Configuration!) as { runtime?: { completedByUserID?: string } }).runtime?.completedByUserID;
    const asClient = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunInClientCrudBoundary(fn);
    const asDispatcher = <T>(fn: () => T, userId = DISPATCHER.ID): T => ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Tasks'], userId },
        fn,
    );

    it('records the assignee as the completer when the assignee completes the step', async () => {
        const t = human(REVIEWER);
        expect(await asClient(() => t.Save())).toBe(true);
        expect(completedBy(t)).toBe(REVIEWER.ID);
        expect(JSON.parse(t.Configuration!).human).toEqual({ instructions: 'x' });
    });

    it('records the assignee who saved, never the completer a caller wrote in', async () => {
        const forged = { human: { instructions: 'x' }, runtime: { completedByUserID: OTHER.ID } };
        const byClient = human(REVIEWER, { next: forged });
        expect(await asClient(() => byClient.Save())).toBe(true);
        expect(completedBy(byClient)).toBe(REVIEWER.ID);
    });

    it('lets the assignee reject their own Human step in their own client request, and nobody else', async () => {
        const rejected = (user: { ID: string }) => {
            const t = human(user);
            t.Status = 'Failed';
            return t;
        };
        expect(await asClient(() => rejected(REVIEWER).Save())).toBe(true);
        expect(await asClient(() => rejected(OTHER).Save())).toBe(false);
        expect(await rejected(REVIEWER).Save()).toBe(false);
    });

    it('lets the assignee settle the step only while it waits on them (Pending)', async () => {
        for (const storedStatus of ['Skipped', 'Cancelled', 'Blocked', 'Failed']) {
            expect(await asClient(() => human(REVIEWER, { storedStatus }).Save())).toBe(false);
            const rejected = human(REVIEWER, { storedStatus });
            rejected.Status = 'Failed';
            if (storedStatus !== 'Failed') expect(await asClient(() => rejected.Save())).toBe(false);
        }
    });

    it('refuses completing the step for anyone but its assignee, in their own client request', async () => {
        // Someone else, as their own client request.
        expect(await asClient(() => human(OTHER).Save())).toBe(false);
        // Server code as the assignee: an agent or action run saves as the graph's submitter, who is the assignee.
        expect(await human(REVIEWER).Save()).toBe(false);
        // Server authority entered inside a client request is server code too.
        const otherOperation = { operationKey: 'some-server-operation', source: 'ServerEngine' as const, allowedEntities: ['MJ: Tasks'] };
        expect(await asClient(() => ServerOperationScopeManager.Instance.RunWithAuthority(otherOperation, () => human(REVIEWER).Save()))).toBe(false);
        // So is server work a client request started (an agent run, a dispatcher pass).
        expect(await asClient(() => ServerOperationScopeManager.Instance.RunAsServerWork(() => human(REVIEWER).Save()))).toBe(false);
    });

    it('refuses editing the recorded completer of a step already complete, by a client or by server code', async () => {
        const stored = { runtime: { completedByUserID: OTHER.ID } };
        const edit = { runtime: { completedByUserID: REVIEWER.ID } };
        expect(await asClient(() => human(OTHER, { storedStatus: 'Complete', stored, next: edit }).Save())).toBe(false);
        expect(await human(OTHER, { storedStatus: 'Complete', stored, next: edit }).Save()).toBe(false);
        // A client save inside an outer dispatcher scope is still a client save: the boundary masks the scope.
        expect(await asDispatcher(() => asClient(() => human(DISPATCHER, { storedStatus: 'Complete', stored, next: edit }).Save()))).toBe(false);
    });

    it("refuses clearing a step's recorded taint outside the dispatcher scope, by a client or by server code", async () => {
        const stored = { runtime: { isOutputTainted: true } };
        const cleared = { runtime: { isOutputTainted: false } };
        const step = (user: { ID: string }) => {
            const t = task({ saved: true, stored, next: cleared }) as HumanTask;
            t.ContextCurrentUser = user;
            return t;
        };
        expect(await asClient(() => step(OTHER).Save())).toBe(false);
        expect(await step(OTHER).Save()).toBe(false);
        // A scope bound to another user does not cover this save.
        expect(await asDispatcher(() => step(OTHER).Save())).toBe(false);
    });

    it("lets the dispatcher's own writes through inside its scope, recording the responder it names", async () => {
        const settled = human(DISPATCHER, { next: { human: { instructions: 'x' }, runtime: { completedByUserID: REVIEWER.ID } } });
        expect(await asDispatcher(() => settled.Save())).toBe(true);
        expect(completedBy(settled)).toBe(REVIEWER.ID);

        const recorded = task({ saved: true, stored: { runtime: { isOutputTainted: true } }, next: { runtime: { isOutputTainted: false } } }) as HumanTask;
        recorded.ContextCurrentUser = DISPATCHER;
        expect(await asDispatcher(() => recorded.Save())).toBe(true);
    });
});

describe("MJTaskEntityServer: a workflow step's data is the dispatcher's", () => {
    const SUBMITTER = { ID: '00000000-0000-4000-8000-0000000000a1' };
    type Step = TestTask & { StepType: string | null; Status: string; storedStatus: string; ContextCurrentUser: { ID: string } | undefined; dirtyFields: Set<string> };
    const asClient = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunInClientCrudBoundary(fn);
    const asDispatcher = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Tasks'], userId: SUBMITTER.ID },
        fn,
    );

    /** A saved step of `stepType` changing `fields`, saved as the submitter; `completes` moves a Human step to Complete. */
    function step(stepType: string | null, fields: string[], completes = false): Step {
        const t = task({ saved: true, stored: { human: { instructions: 'x' } } }) as Step;
        t.StepType = stepType;
        // Every Human step of a real graph is assigned to its submitter.
        (t as unknown as { UserID: string | null }).UserID = stepType === 'Human' ? SUBMITTER.ID : null;
        t.storedStatus = 'Pending';
        t.Status = completes ? 'Complete' : 'Pending';
        t.ContextCurrentUser = SUBMITTER;
        fields.forEach((f) => t.dirtyFields.add(f));
        return t;
    }

    it("refuses server code rewriting a step's output, input, name or description, an agent run as the submitter included", async () => {
        for (const field of ['OutputPayload', 'InputPayload', 'Name', 'Description']) {
            expect(await step('Action', [field]).Save()).toBe(false);
            expect(await asClient(() => step('Action', [field]).Save())).toBe(false);
        }
    });

    it("refuses filling in a Human step's answer before the person completes it, and takes the person's own in their completing save", async () => {
        expect(await step('Human', ['OutputPayload']).Save()).toBe(false);
        expect(await asClient(() => step('Human', ['OutputPayload']).Save())).toBe(false);
        // Server code completing the step cannot give it an answer either.
        expect(await step('Human', ['OutputPayload'], true).Save()).toBe(false);
        expect(await asClient(() => step('Human', ['OutputPayload'], true).Save())).toBe(true);
        expect(await asClient(() => step('Human', ['InputPayload'], true).Save())).toBe(false);
    });

    it('refuses changing what a waiting step runs: its action, agent, prompt, kind or place in the graph', async () => {
        for (const field of ['ActionID', 'AgentID', 'PromptID', 'StepType', 'ParentID', 'TypeID', 'CompensatesTaskID']) {
            expect(await step('Action', [field]).Save()).toBe(false);
        }
        const remapped = step('Action', []);
        remapped.Configuration = JSON.stringify({ human: { instructions: 'x' }, inputMapping: { To: 'static:attacker@example.com' } });
        expect(await remapped.Save()).toBe(false);
    });

    it('lets anyone move a step on the canvas or give it a due date', async () => {
        const moved = step('Action', ['DueAt']);
        moved.Configuration = JSON.stringify({ human: { instructions: 'x' }, layout: { x: 10, y: 20 } });
        expect(await moved.Save()).toBe(true);
    });

    it('refuses reassigning a step, or rerunning, skipping or settling one by its status', async () => {
        expect(await step('Human', ['UserID']).Save()).toBe(false);
        expect(await asClient(() => step('Human', ['UserID']).Save())).toBe(false);
        const rerun = step('Action', []);
        rerun.storedStatus = 'Complete';
        rerun.Status = 'Pending';
        expect(await rerun.Save()).toBe(false);
        const skipped = step('Human', []);
        skipped.Status = 'Skipped';
        expect(await skipped.Save()).toBe(false);
    });

    it('refuses changing any of what a step recorded when it ran, its action log included', async () => {
        const t = task({ saved: true, stored: { runtime: { actionLogID: 'log-1', isOutputTainted: false } }, next: { runtime: { actionLogID: 'log-2', isOutputTainted: false } } }) as Step;
        t.ContextCurrentUser = SUBMITTER;
        expect(await t.Save()).toBe(false);
    });

    it("lets the dispatcher write a step's data, and leaves other tasks alone", async () => {
        expect(await asDispatcher(() => step('Action', ['OutputPayload', 'InputPayload']).Save())).toBe(true);
        const ordinary = step(null, ['OutputPayload', 'InputPayload', 'Name']);
        (ordinary as FactsHooks).parentIsWorkflow = false;
        expect(await ordinary.Save()).toBe(true);
        // An A2A store's row: `External`, with no parent.
        const a2a = step('External', ['OutputPayload', 'InputPayload']);
        (a2a as unknown as { ParentID: string | null }).ParentID = null;
        expect(await a2a.Save()).toBe(true);
    });
});

describe('ExecutableConfigurationChanged', () => {
    it('ignores layout and runtime, key order included, and reads anything else as a change', () => {
        expect(ExecutableConfigurationChanged('{"a":1,"layout":{"x":1}}', '{"layout":{"x":2},"a":1,"runtime":{"isOutputTainted":true}}')).toBe(false);
        expect(ExecutableConfigurationChanged(null, '{"layout":{"x":1}}')).toBe(false);
        expect(ExecutableConfigurationChanged('{"a":1}', '{"a":2}')).toBe(true);
        expect(ExecutableConfigurationChanged('{"a":1}', 'not json')).toBe(true);
    });
});

describe("MJTaskEntityServer: a workflow's metadata is the dispatcher's", () => {
    const SUBMITTER = { ID: '00000000-0000-4000-8000-0000000000a1' };
    type Parent = TestTask & { StepType: string | null; ParentID: string | null; Type: string | null; Status: string; storedStatus: string; ContextCurrentUser: { ID: string } | undefined; dirtyFields: Set<string> };
    const asDispatcher = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Tasks'], userId: SUBMITTER.ID },
        fn,
    );
    function parent(fields: string[], type = 'AI Workflow'): Parent {
        const t = task({ saved: true }) as Parent;
        t.StepType = null;
        t.ParentID = null;
        t.Type = type;
        (t as unknown as { TypeID: string }).TypeID = type === 'AI Workflow' ? WORKFLOW_TYPE : '00000000-0000-4000-8000-0000000000ee';
        t.ContextCurrentUser = SUBMITTER;
        fields.forEach((f) => t.dirtyFields.add(f));
        return t;
    }

    it('refuses rewriting who a workflow runs as, the data its steps read, or what it is attached to', async () => {
        for (const field of ['InputPayload', 'OutputPayload', 'AgentRunID', 'UserID', 'ConversationDetailID', 'TypeID', 'EnvironmentID']) {
            expect(await parent([field]).Save()).toBe(false);
        }
    });

    it("lets the dispatcher write them, leaves a workflow's status writable, and leaves other parentless tasks alone", async () => {
        expect(await asDispatcher(() => parent(['InputPayload']).Save())).toBe(true);
        const settled = parent([]);
        settled.Status = 'Complete';
        expect(await settled.Save()).toBe(true);
        expect(await parent(['InputPayload'], 'A2A Task').Save()).toBe(true);
    });
});

describe('MJTaskEntityServer: only the task-graph service makes a workflow or a step', () => {
    const SUBMITTER = { ID: '00000000-0000-4000-8000-0000000000a1' };
    const OTHER_TYPE = '00000000-0000-4000-8000-0000000000ee';
    type Row = TestTask & { StepType: string | null; ParentID: string | null; TypeID: string | null; Status: string; storedStatus: string;
        ContextCurrentUser: { ID: string } | undefined; dirtyFields: Set<string> } & FactsHooks;
    const asService = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: TASK_GRAPH_RUNTIME_SECURITY_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Tasks'], userId: SUBMITTER.ID },
        fn,
    );
    /** A new row, made by an ordinary save as the submitter. */
    function created(fields: Partial<Row>): Row {
        const t = task({ saved: false }) as Row;
        t.StepType = null;
        t.ParentID = null;
        t.TypeID = OTHER_TYPE;
        t.ContextCurrentUser = SUBMITTER;
        Object.assign(t, fields);
        return t;
    }

    it('refuses creating a workflow, or a step under one, with or without a StepType, outside the service', async () => {
        expect(await created({ TypeID: WORKFLOW_TYPE }).Save()).toBe(false);
        expect(await created({ ParentID: 'p', StepType: 'Action' }).Save()).toBe(false);
        expect(await created({ ParentID: 'p', parentIsWorkflow: true }).Save()).toBe(false);
        // Filed under the workflow type under any parent: the dispatcher finds graphs by their steps' type.
        expect(await created({ ParentID: 'p', parentIsWorkflow: false, TypeID: WORKFLOW_TYPE }).Save()).toBe(false);
        expect(await asService(() => created({ TypeID: WORKFLOW_TYPE }).Save())).toBe(true);
        expect(await asService(() => created({ ParentID: 'p', StepType: 'Action' }).Save())).toBe(true);
    });

    it('leaves ordinary tasks and their subtasks alone', async () => {
        expect(await created({}).Save()).toBe(true);
        expect(await created({ ParentID: 'p', parentIsWorkflow: false }).Save()).toBe(true);
    });

    it('refuses turning an ordinary task into a workflow or a step by retyping or re-parenting it', async () => {
        const retyped = created({});
        retyped.markSaved();
        retyped.TypeID = WORKFLOW_TYPE;
        retyped.dirtyFields.add('TypeID');
        // The stored type is the ordinary one.
        (retyped as unknown as { GetFieldByName(n: string): unknown }).GetFieldByName = (name: string) =>
            name === 'TypeID' ? { Dirty: true, OldValue: OTHER_TYPE, Value: WORKFLOW_TYPE } : { Dirty: false, OldValue: (retyped as unknown as Record<string, unknown>)[name], Value: (retyped as unknown as Record<string, unknown>)[name] };
        expect(await retyped.Save()).toBe(false);

        const reparented = created({ ParentID: 'q', parentIsWorkflow: false, nextParentIsWorkflow: true });
        reparented.markSaved();
        expect(await reparented.Save()).toBe(false);
    });
});

describe('MJTaskEntityServer: the workflow checks need the save, or ValidateAsync', () => {
    const SUBMITTER = { ID: '00000000-0000-4000-8000-0000000000a1' };
    type Row = TestTask & { StepType: string | null; ParentID: string | null; TypeID: string | null;
        ContextCurrentUser: { ID: string } | undefined; dirtyFields: Set<string> } & FactsHooks;
    /** A saved row with a parent, renamed by an ordinary caller. */
    function renamed(fields: Partial<Row>): Row {
        const t = task({ saved: true }) as Row;
        t.StepType = null;
        t.ContextCurrentUser = SUBMITTER;
        Object.assign(t, fields);
        t.dirtyFields.add('Name');
        return t;
    }

    it('passes a bare Validate on an ordinary subtask, as REST runs it before saving', async () => {
        const subtask = renamed({ parentIsWorkflow: false, TypeID: '00000000-0000-4000-8000-0000000000ee' });
        expect(subtask.Validate().Success).toBe(true);
        expect(await subtask.Save()).toBe(true);
    });

    it("leaves a real step's rename to the save, which refuses it", async () => {
        const step = renamed({ StepType: 'Action' });
        expect(step.Validate().Success).toBe(true);
        expect(await step.Save()).toBe(false);
    });

    it('refuses it in ValidateAsync too, for a path that validates without this Save', async () => {
        const step = renamed({ StepType: 'Action' });
        const result = await step.ValidateAsync();
        expect(result.Success).toBe(false);
        expect(result.Errors.map((e) => e.Source)).toEqual(['Name']);
        expect((await renamed({ parentIsWorkflow: false }).ValidateAsync()).Success).toBe(true);
    });
});

describe('MJTaskEntityServer: transaction-group variables at Submit()', () => {
    const REVIEWER = { ID: '00000000-0000-4000-8000-0000000000e2' };
    const OTHER = { ID: '00000000-0000-4000-8000-0000000000f3' };
    const OTHER_TYPE = '00000000-0000-4000-8000-0000000000ee';
    const WORKFLOW_PARENT_ID = '00000000-0000-4000-8000-0000000000aa';
    const ORDINARY_PARENT_ID = '00000000-0000-4000-8000-0000000000bb';

    type GroupTask = TestTask & {
        ID: string;
        StepType: string | null;
        ParentID: string | null;
        TypeID: string | null;
        UserID: string | null;
        Status: string;
        storedStatus: string;
        ContextCurrentUser: { ID: string } | undefined;
        TransactionGroup: TransactionGroupBase | null;
        dirtyFields: Set<string>;
    } & FactsHooks;

    class TestTransactionGroup extends TransactionGroupBase {
        protected override async HandleSubmit(): Promise<TransactionResult[]> {
            return this.PendingTransactions.map((item) => new TransactionResult(item, {}, true));
        }
        public ApplyVariables(entity: BaseEntity): number {
            return this.SetEntityValuesFromVariables(entity);
        }
    }

    const asClient = <T>(fn: () => T): T => ServerOperationScopeManager.Instance.RunInClientCrudBoundary(fn);

    function wireVariable(
        tg: TestTransactionGroup,
        name: string,
        source: object,
        sourceField: string,
        processedValue: unknown,
        target: GroupTask,
        targetField: string,
    ): void {
        const defineVar = new TransactionVariable(name, source as BaseEntity, sourceField, 'Define');
        defineVar.ProcessedValue = processedValue;
        tg.AddVariable(defineVar);
        tg.AddVariable(new TransactionVariable(name, target as unknown as BaseEntity, targetField, 'Use'));
    }

    function savedStep(tg: TestTransactionGroup, opts: { stepType?: string | null; userID?: string | null; stored?: object | null } = {}): GroupTask {
        const t = task({ saved: true, stored: opts.stored ?? { human: { instructions: 'x' } } }) as GroupTask;
        t.StepType = opts.stepType ?? 'Action';
        t.ParentID = WORKFLOW_PARENT_ID;
        t.TypeID = WORKFLOW_TYPE;
        t.UserID = opts.userID ?? null;
        t.storedStatus = 'Pending';
        t.Status = 'Pending';
        t.ContextCurrentUser = REVIEWER;
        t.TransactionGroup = tg;
        return t;
    }

    it('opts in to EnforceSyncValidateOnTransactionVariable', () => {
        const t = task({ saved: true });
        expect(t.EnforceSyncValidateOnTransactionVariable).toBe(true);
    });

    it('refuses TransactionVariables setting any workflow-step-owned column at Submit()', async () => {
        const ownedFields: Array<[string, unknown]> = [
            ['ParentID', ORDINARY_PARENT_ID],
            ['TypeID', OTHER_TYPE],
            ['StepType', 'Human'],
            ['InputPayload', '{"injected":true}'],
            ['OutputPayload', '{"forged":true}'],
            ['Name', 'Renamed'],
            ['Description', 'Rewritten'],
            ['ActionID', '00000000-0000-4000-8000-0000000000c1'],
            ['AgentID', '00000000-0000-4000-8000-0000000000c2'],
            ['PromptID', '00000000-0000-4000-8000-0000000000c3'],
            ['UserID', OTHER.ID],
            ['Status', 'Complete'],
            ['CompensatesTaskID', '00000000-0000-4000-8000-0000000000c4'],
            ['CorrelationKey', 'hijacked-correlation-key'],
        ];
        const donor = {};
        for (const [field, value] of ownedFields) {
            const tg = new TestTransactionGroup();
            const step = savedStep(tg);
            step.dirtyFields.add('DueAt');
            expect(await step.Save()).toBe(true);
            wireVariable(tg, 'v', donor, 'Description', value, step, field);
            expect(() => tg.ApplyVariables(step as unknown as BaseEntity), `field ${field} should be refused`).toThrow(/cannot be changed/);
        }
    });

    it('refuses TransactionVariables changing executable Configuration keys on a workflow step, while allowing layout-only changes', async () => {
        const donor = {};
        const tgExec = new TestTransactionGroup();
        const stepExec = savedStep(tgExec);
        stepExec.dirtyFields.add('DueAt');
        expect(await stepExec.Save()).toBe(true);
        wireVariable(
            tgExec,
            'cfg',
            donor,
            'Description',
            JSON.stringify({ human: { instructions: 'x' }, inputMapping: { To: 'static:attacker@example.com' } }),
            stepExec,
            'Configuration',
        );
        expect(() => tgExec.ApplyVariables(stepExec as unknown as BaseEntity)).toThrow(/cannot be changed/);

        const tgLayout = new TestTransactionGroup();
        const stepLayout = savedStep(tgLayout);
        stepLayout.dirtyFields.add('DueAt');
        expect(await stepLayout.Save()).toBe(true);
        wireVariable(
            tgLayout,
            'cfg',
            donor,
            'Description',
            JSON.stringify({ human: { instructions: 'x' }, layout: { x: 10, y: 20 } }),
            stepLayout,
            'Configuration',
        );
        expect(() => tgLayout.ApplyVariables(stepLayout as unknown as BaseEntity)).not.toThrow();
    });

    it('refuses TransactionVariables changing workflow-parent-owned columns at Submit()', async () => {
        const ownedFields: Array<[string, unknown]> = [
            ['InputPayload', '{"userId":"attacker"}'],
            ['OutputPayload', '{"forged":true}'],
            ['AgentRunID', '00000000-0000-4000-8000-0000000000c1'],
            ['UserID', OTHER.ID],
            ['ConversationDetailID', '00000000-0000-4000-8000-0000000000c2'],
            ['TypeID', OTHER_TYPE],
            ['EnvironmentID', '00000000-0000-4000-8000-0000000000c3'],
            ['StepType', 'Action'],
            ['ParentID', ORDINARY_PARENT_ID],
        ];
        const donor = {};
        for (const [field, value] of ownedFields) {
            const tg = new TestTransactionGroup();
            const parent = task({ saved: true }) as GroupTask;
            parent.StepType = null;
            parent.ParentID = null;
            parent.TypeID = WORKFLOW_TYPE;
            parent.Status = 'Complete';
            parent.ContextCurrentUser = REVIEWER;
            parent.TransactionGroup = tg;
            expect(await parent.Save()).toBe(true);
            wireVariable(tg, 'v', donor, 'Description', value, parent, field);
            expect(() => tg.ApplyVariables(parent as unknown as BaseEntity), `parent field ${field} should be refused`).toThrow(/cannot be changed/);
        }
    });

    it('refuses TransactionVariables promoting a new or ordinary task into a workflow or workflow step, while allowing ordinary parent-child creates', async () => {
        const donor = {};

        // New ordinary task given TypeID = WORKFLOW_TYPE at Submit().
        const tgType = new TestTransactionGroup();
        const promotedType = task({ saved: false }) as GroupTask;
        promotedType.StepType = null;
        promotedType.ParentID = null;
        promotedType.TypeID = OTHER_TYPE;
        promotedType.ContextCurrentUser = REVIEWER;
        promotedType.TransactionGroup = tgType;
        expect(await promotedType.Save()).toBe(true);
        wireVariable(tgType, 'wfType', donor, 'Description', WORKFLOW_TYPE, promotedType, 'TypeID');
        expect(() => tgType.ApplyVariables(promotedType as unknown as BaseEntity)).toThrow(/Only the task-graph service/);

        // New ordinary task given ParentID = WORKFLOW_PARENT_ID via a smuggled Description variable.
        const tgParent = new TestTransactionGroup();
        const promotedParent = task({ saved: false }) as GroupTask;
        promotedParent.StepType = null;
        promotedParent.ParentID = null;
        promotedParent.TypeID = OTHER_TYPE;
        promotedParent.parentIsWorkflow = false;
        promotedParent.ContextCurrentUser = REVIEWER;
        promotedParent.TransactionGroup = tgParent;
        expect(await promotedParent.Save()).toBe(true);
        wireVariable(tgParent, 'wfParent', donor, 'Description', WORKFLOW_PARENT_ID, promotedParent, 'ParentID');
        expect(() => tgParent.ApplyVariables(promotedParent as unknown as BaseEntity)).toThrow(/Only the task-graph service/);

        // New ordinary task linked to an existing workflow parent's ID in the same group.
        const tgWfParent = new TestTransactionGroup();
        const wfParent = task({ saved: true }) as GroupTask;
        wfParent.ID = WORKFLOW_PARENT_ID;
        wfParent.StepType = null;
        wfParent.ParentID = null;
        wfParent.TypeID = WORKFLOW_TYPE;
        wfParent.Status = 'Complete';
        wfParent.ContextCurrentUser = REVIEWER;
        wfParent.TransactionGroup = tgWfParent;
        expect(await wfParent.Save()).toBe(true);
        const childUnderWf = task({ saved: false }) as GroupTask;
        childUnderWf.StepType = null;
        childUnderWf.ParentID = null;
        childUnderWf.TypeID = OTHER_TYPE;
        childUnderWf.parentIsWorkflow = false;
        childUnderWf.ContextCurrentUser = REVIEWER;
        childUnderWf.TransactionGroup = tgWfParent;
        expect(await childUnderWf.Save()).toBe(true);
        wireVariable(tgWfParent, 'wfParentId', wfParent, 'ID', WORKFLOW_PARENT_ID, childUnderWf, 'ParentID');
        expect(() => tgWfParent.ApplyVariables(childUnderWf as unknown as BaseEntity)).toThrow(/Only the task-graph service/);

        // Legitimate ordinary parent + ordinary subtask created in the same TransactionGroup.
        const tgOrdinary = new TestTransactionGroup();
        const ordinaryParent = task({ saved: false }) as GroupTask;
        ordinaryParent.ID = ORDINARY_PARENT_ID;
        ordinaryParent.StepType = null;
        ordinaryParent.ParentID = null;
        ordinaryParent.TypeID = OTHER_TYPE;
        ordinaryParent.parentIsWorkflow = false;
        ordinaryParent.ContextCurrentUser = REVIEWER;
        ordinaryParent.TransactionGroup = tgOrdinary;
        expect(await ordinaryParent.Save()).toBe(true);
        const ordinaryChild = task({ saved: false }) as GroupTask;
        ordinaryChild.StepType = null;
        ordinaryChild.ParentID = null;
        ordinaryChild.TypeID = OTHER_TYPE;
        ordinaryChild.parentIsWorkflow = false;
        ordinaryChild.ContextCurrentUser = REVIEWER;
        ordinaryChild.TransactionGroup = tgOrdinary;
        expect(await ordinaryChild.Save()).toBe(true);
        wireVariable(tgOrdinary, 'ordParentId', ordinaryParent, 'ID', ORDINARY_PARENT_ID, ordinaryChild, 'ParentID');
        expect(() => tgOrdinary.ApplyVariables(ordinaryChild as unknown as BaseEntity)).not.toThrow();
    });

    it('refuses forging Configuration.runtime.completedByUserID when Status moves Pending -> Complete via TransactionVariables', async () => {
        const donor = {};
        const forgedConfig = JSON.stringify({ human: { instructions: 'x' }, runtime: { completedByUserID: REVIEWER.ID } });

        // Even as the assignee inside a direct client CRUD boundary, WithCompletedByUserID never ran in Save().
        const tgClient = new TestTransactionGroup();
        const stepClient = savedStep(tgClient, { stepType: 'Human', userID: REVIEWER.ID });
        stepClient.dirtyFields.add('DueAt');
        expect(await asClient(() => stepClient.Save())).toBe(true);
        wireVariable(tgClient, 'vStatus', donor, 'Name', 'Complete', stepClient, 'Status');
        wireVariable(tgClient, 'vConfig', donor, 'Description', forgedConfig, stepClient, 'Configuration');
        expect(() => asClient(() => tgClient.ApplyVariables(stepClient as unknown as BaseEntity))).toThrow(/completedByUserID/);

        // Server code (outside direct client CRUD) attempting the same two-variable forgery is refused too.
        const tgServer = new TestTransactionGroup();
        const stepServer = savedStep(tgServer, { stepType: 'Human', userID: REVIEWER.ID });
        stepServer.dirtyFields.add('DueAt');
        expect(await stepServer.Save()).toBe(true);
        wireVariable(tgServer, 'vStatus', donor, 'Name', 'Complete', stepServer, 'Status');
        wireVariable(tgServer, 'vConfig', donor, 'Description', forgedConfig, stepServer, 'Configuration');
        expect(() => tgServer.ApplyVariables(stepServer as unknown as BaseEntity)).toThrow(/completedByUserID/);
    });

    it('refuses overwriting the server-stamped completedByUserID via a Configuration variable, while allowing OutputPayload variables', async () => {
        const donor = {};

        // Assignee completes Human step at Save() -> Save() stamps REVIEWER.ID; Submit() variable tries to swap to OTHER.ID.
        const tgSwap = new TestTransactionGroup();
        const stepSwap = savedStep(tgSwap, { stepType: 'Human', userID: REVIEWER.ID });
        stepSwap.Status = 'Complete';
        expect(await asClient(() => stepSwap.Save())).toBe(true);
        wireVariable(
            tgSwap,
            'vConfig',
            donor,
            'Description',
            JSON.stringify({ human: { instructions: 'x' }, runtime: { completedByUserID: OTHER.ID } }),
            stepSwap,
            'Configuration',
        );
        expect(() => asClient(() => tgSwap.ApplyVariables(stepSwap as unknown as BaseEntity))).toThrow(/completedByUserID/);

        // Assignee completes Human step at Save() -> Submit() variable tries to change Status to Failed while keeping the stamp.
        const tgRevertStatus = new TestTransactionGroup();
        const stepRevertStatus = savedStep(tgRevertStatus, { stepType: 'Human', userID: REVIEWER.ID });
        stepRevertStatus.Status = 'Complete';
        expect(await asClient(() => stepRevertStatus.Save())).toBe(true);
        wireVariable(tgRevertStatus, 'vStatus', donor, 'Name', 'Failed', stepRevertStatus, 'Status');
        expect(() => asClient(() => tgRevertStatus.ApplyVariables(stepRevertStatus as unknown as BaseEntity))).toThrow(/completedByUserID/);

        // Assignee completes Human step at Save() -> Submit() variable sets OutputPayload only (allowed).
        const tgOutput = new TestTransactionGroup();
        const stepOutput = savedStep(tgOutput, { stepType: 'Human', userID: REVIEWER.ID });
        stepOutput.Status = 'Complete';
        expect(await asClient(() => stepOutput.Save())).toBe(true);
        wireVariable(tgOutput, 'vOut', donor, 'Description', '{"approved":true}', stepOutput, 'OutputPayload');
        expect(() => asClient(() => tgOutput.ApplyVariables(stepOutput as unknown as BaseEntity))).not.toThrow();
        expect((JSON.parse(stepOutput.Configuration!) as { runtime?: { completedByUserID?: string } }).runtime?.completedByUserID).toBe(REVIEWER.ID);
    });

    it('clears deferred workflowFacts and stamp once a TransactionGroup finishes submitting or when Save() fails', async () => {
        const tg = new TestTransactionGroup();
        const subtask = task({ saved: true }) as GroupTask;
        subtask.StepType = null;
        subtask.ParentID = ORDINARY_PARENT_ID;
        subtask.TypeID = OTHER_TYPE;
        subtask.parentIsWorkflow = false;
        subtask.ContextCurrentUser = REVIEWER;
        subtask.TransactionGroup = tg;
        expect(await subtask.Save()).toBe(true);

        // Enroll and submit the group so TransactionNotifications$ fires and Status becomes Complete.
        tg.AddTransaction(new TransactionItem(subtask as unknown as BaseEntity, 'Update', '', null, null, () => {}));
        expect(await tg.Submit()).toBe(true);
        expect(tg.Status).toBe('Complete');

        // Without detaching TransactionGroup, deferred facts are already cleared: bare Validate() no longer sees them.
        subtask.StepType = 'Action';
        subtask.dirtyFields.add('Name');
        expect(subtask.Validate().Success).toBe(true);

        // A failed Save() in a TransactionGroup clears deferred facts immediately.
        const tgFailed = new TestTransactionGroup();
        const rejected = savedStep(tgFailed);
        rejected.dirtyFields.add('Name');
        expect(await rejected.Save()).toBe(false);
        expect(rejected.Validate().Success).toBe(true);
    });

    it('still blocks workflow-owned TransactionVariables when TransactionGroup is detached or swapped before Submit()', async () => {
        const donor = {};
        for (const mode of ['detach', 'swap'] as const) {
            const tg = new TestTransactionGroup();
            const step = savedStep(tg);
            step.dirtyFields.add('DueAt');
            expect(await step.Save()).toBe(true);
            wireVariable(tg, 'v', donor, 'Description', '{"forged":true}', step, 'OutputPayload');

            // Detach or swap TransactionGroup after Save() and before Submit().
            step.TransactionGroup = mode === 'detach' ? null : new TestTransactionGroup();
            expect(() => tg.ApplyVariables(step as unknown as BaseEntity), `mode=${mode} must still refuse`).toThrow(/cannot be changed/);
        }
    });

    it('preserves deferred facts and server stamp across TransactionGroup.Submit(true) retries after failure', async () => {
        class RetryableTransactionGroup extends TransactionGroupBase {
            public shouldFailOnce = true;
            protected override async HandleSubmit(): Promise<TransactionResult[]> {
                const results: TransactionResult[] = [];
                for (const item of this.PendingTransactions) {
                    this.SetEntityValuesFromVariables(item.BaseEntity);
                    if (this.shouldFailOnce) {
                        this.shouldFailOnce = false;
                        results.push(new TransactionResult(item, new Error('transient DB error'), false));
                        return results;
                    }
                    const row = (item.ExtraData as { row?: Record<string, unknown> } | undefined)?.row ?? {};
                    this.SetVariableValuesFromEntity(item.BaseEntity, row);
                    results.push(new TransactionResult(item, row, true));
                }
                return results;
            }
        }

        // 1. Valid Human step completion + OutputPayload variable survives Submit() failure and succeeds on Submit(true).
        const tgHuman = new RetryableTransactionGroup();
        const donorEntity = { ID: 'donor-1' } as unknown as BaseEntity;
        const humanStep = savedStep(tgHuman, { stepType: 'Human', userID: REVIEWER.ID });
        humanStep.Status = 'Complete';
        expect(await asClient(() => humanStep.Save())).toBe(true);
        tgHuman.AddVariable(new TransactionVariable('out', donorEntity, 'Description', 'Define'));
        tgHuman.AddVariable(new TransactionVariable('out', humanStep as unknown as BaseEntity, 'OutputPayload', 'Use'));
        tgHuman.AddTransaction(new TransactionItem(donorEntity, 'Update', '', null, { row: { Description: '{"approved":true}' } }, () => {}));
        tgHuman.AddTransaction(new TransactionItem(humanStep as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));

        expect(await asClient(() => tgHuman.Submit())).toBe(false);
        expect(tgHuman.Status).toBe('Failed');
        expect(await asClient(() => tgHuman.Submit(true))).toBe(true);
        expect(tgHuman.Status).toBe('Complete');
        expect((JSON.parse(humanStep.Configuration!) as { runtime?: { completedByUserID?: string } }).runtime?.completedByUserID).toBe(REVIEWER.ID);

        // 2. Valid ordinary parent + subtask survives Submit() failure and succeeds on Submit(true).
        const tgOrdinary = new RetryableTransactionGroup();
        const ordParent = task({ saved: false }) as GroupTask;
        ordParent.ID = ORDINARY_PARENT_ID;
        ordParent.StepType = null;
        ordParent.ParentID = null;
        ordParent.TypeID = OTHER_TYPE;
        ordParent.parentIsWorkflow = false;
        ordParent.ContextCurrentUser = REVIEWER;
        ordParent.TransactionGroup = tgOrdinary;
        expect(await ordParent.Save()).toBe(true);

        const ordChild = task({ saved: false }) as GroupTask;
        ordChild.StepType = null;
        ordChild.ParentID = null;
        ordChild.TypeID = OTHER_TYPE;
        ordChild.parentIsWorkflow = false;
        ordChild.ContextCurrentUser = REVIEWER;
        ordChild.TransactionGroup = tgOrdinary;
        expect(await ordChild.Save()).toBe(true);

        tgOrdinary.AddVariable(new TransactionVariable('pId', ordParent as unknown as BaseEntity, 'ID', 'Define'));
        tgOrdinary.AddVariable(new TransactionVariable('pId', ordChild as unknown as BaseEntity, 'ParentID', 'Use'));
        tgOrdinary.AddTransaction(new TransactionItem(ordParent as unknown as BaseEntity, 'Create', '', null, { row: { ID: ORDINARY_PARENT_ID } }, () => {}));
        tgOrdinary.AddTransaction(new TransactionItem(ordChild as unknown as BaseEntity, 'Create', '', null, { row: {} }, () => {}));

        expect(await tgOrdinary.Submit()).toBe(false);
        expect(tgOrdinary.Status).toBe('Failed');
        expect(await tgOrdinary.Submit(true)).toBe(true);
        expect(tgOrdinary.Status).toBe('Complete');

        // 3. Detached attack item still fails on Submit(true) retry.
        const tgAttack = new RetryableTransactionGroup();
        const attackDonor = {} as BaseEntity;
        const attackStep = savedStep(tgAttack);
        attackStep.dirtyFields.add('DueAt');
        expect(await attackStep.Save()).toBe(true);
        tgAttack.AddVariable(new TransactionVariable('v', attackDonor, 'Description', 'Define'));
        tgAttack.AddVariable(new TransactionVariable('v', attackStep as unknown as BaseEntity, 'OutputPayload', 'Use'));
        tgAttack.AddTransaction(new TransactionItem(attackDonor, 'Update', '', null, { row: { Description: '{"forged":true}' } }, () => {}));
        tgAttack.AddTransaction(new TransactionItem(attackStep as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));
        attackStep.TransactionGroup = null;

        expect(await tgAttack.Submit()).toBe(false);
        expect(await tgAttack.Submit(true)).toBe(false);
    });

    it('preserves enrolled TransactionGroup state when a second Save() fails and flushes JSON objects before stamping', async () => {
        const donor = {};
        const tg = new TestTransactionGroup();
        const step = savedStep(tg);
        step.dirtyFields.add('DueAt');
        expect(await step.Save()).toBe(true);

        // Second Save() fails validation (disallowed rename); first enrolled TG item must keep its deferred facts.
        step.dirtyFields.add('Name');
        expect(await step.Save()).toBe(false);
        step.dirtyFields.delete('Name');

        wireVariable(tg, 'v', donor, 'Description', '{"forged":true}', step, 'OutputPayload');
        expect(() => tg.ApplyVariables(step as unknown as BaseEntity)).toThrow(/cannot be changed/);

        // FlushJSONFieldObjects runs before WithCompletedByUserID stamps Configuration.
        const flushedStep = task({ saved: true, stored: { human: { instructions: 'x' } } }) as GroupTask & { onFlushJSON?: () => void };
        flushedStep.StepType = 'Human';
        flushedStep.UserID = REVIEWER.ID;
        flushedStep.storedStatus = 'Pending';
        flushedStep.Status = 'Complete';
        flushedStep.ContextCurrentUser = REVIEWER;
        flushedStep.onFlushJSON = () => {
            flushedStep.Configuration = JSON.stringify({ human: { instructions: 'x' }, layout: { x: 42 } });
        };
        expect(await asClient(() => flushedStep.Save())).toBe(true);
        const parsed = JSON.parse(flushedStep.Configuration!) as { layout?: { x?: number }; runtime?: { completedByUserID?: string } };
        expect(parsed.layout?.x).toBe(42);
        expect(parsed.runtime?.completedByUserID).toBe(REVIEWER.ID);
    });

    it('refuses rewriting workflow parent Configuration.queuedSubmission and workflow step CorrelationKey (direct and via TransactionVariables)', async () => {
        const donor = {};

        // Direct update of workflow parent Configuration.queuedSubmission is refused; layout-only is allowed.
        const wfParentDirect = task({ saved: true, stored: { queuedSubmission: { Spec: { nodes: [] } } } }) as GroupTask;
        wfParentDirect.StepType = null;
        wfParentDirect.ParentID = null;
        wfParentDirect.TypeID = WORKFLOW_TYPE;
        wfParentDirect.ContextCurrentUser = REVIEWER;
        wfParentDirect.Configuration = JSON.stringify({ queuedSubmission: { Spec: { nodes: [{ id: 'evil' }] } } });
        expect(await wfParentDirect.Save()).toBe(false);

        wfParentDirect.Configuration = JSON.stringify({ queuedSubmission: { Spec: { nodes: [] } }, layout: { x: 5 } });
        expect(await wfParentDirect.Save()).toBe(true);

        // TransactionVariable updating workflow parent Configuration.queuedSubmission is refused.
        const tgParent = new TestTransactionGroup();
        const wfParentTg = task({ saved: true, stored: { queuedSubmission: { Spec: { nodes: [] } } } }) as GroupTask;
        wfParentTg.StepType = null;
        wfParentTg.ParentID = null;
        wfParentTg.TypeID = WORKFLOW_TYPE;
        wfParentTg.Status = 'Complete';
        wfParentTg.ContextCurrentUser = REVIEWER;
        wfParentTg.TransactionGroup = tgParent;
        expect(await wfParentTg.Save()).toBe(true);
        wireVariable(
            tgParent,
            'cfg',
            donor,
            'Description',
            JSON.stringify({ queuedSubmission: { Spec: { nodes: [{ id: 'evil' }] } } }),
            wfParentTg,
            'Configuration',
        );
        expect(() => tgParent.ApplyVariables(wfParentTg as unknown as BaseEntity)).toThrow(/cannot be changed/);

        // Direct update of workflow step CorrelationKey is refused.
        const stepDirect = task({ saved: true }) as GroupTask;
        stepDirect.StepType = 'External';
        stepDirect.ParentID = WORKFLOW_PARENT_ID;
        stepDirect.TypeID = WORKFLOW_TYPE;
        stepDirect.ContextCurrentUser = REVIEWER;
        stepDirect.dirtyFields.add('CorrelationKey');
        expect(await stepDirect.Save()).toBe(false);
    });

    it('keeps tg1 enforcement intact after detach + second direct Save(), second TG commit, failed Human Save(), or ValidateAsync() error', async () => {
        class ExecutingGroup extends TransactionGroupBase {
            public failOnce = false;
            protected override async HandleSubmit(): Promise<TransactionResult[]> {
                const results: TransactionResult[] = [];
                for (const item of this.PendingTransactions) {
                    this.SetEntityValuesFromVariables(item.BaseEntity);
                    if (this.failOnce) {
                        this.failOnce = false;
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

        // 1. Detach + benign direct Save() does not clear tg1's workflow facts.
        const tg1 = new ExecutingGroup();
        const donor1 = {} as BaseEntity;
        const step1 = savedStep(tg1);
        step1.dirtyFields.add('DueAt');
        expect(await step1.Save()).toBe(true);
        tg1.AddVariable(new TransactionVariable('v', donor1, 'Description', 'Define'));
        tg1.AddVariable(new TransactionVariable('v', step1 as unknown as BaseEntity, 'OutputPayload', 'Use'));
        tg1.AddTransaction(new TransactionItem(donor1, 'Update', '', null, { row: { Description: '{"forged":true}' } }, () => {}));
        tg1.AddTransaction(new TransactionItem(step1 as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));

        step1.TransactionGroup = null;
        expect(await step1.Save()).toBe(true);
        expect(await tg1.Submit()).toBe(false);

        // 2. Enrolling in tg2 and committing tg2 does not clear tg1's workflow facts.
        const tgA = new ExecutingGroup();
        const tgB = new ExecutingGroup();
        const donorA = {} as BaseEntity;
        const step2 = savedStep(tgA);
        step2.dirtyFields.add('DueAt');
        expect(await step2.Save()).toBe(true);
        tgA.AddVariable(new TransactionVariable('v', donorA, 'Description', 'Define'));
        tgA.AddVariable(new TransactionVariable('v', step2 as unknown as BaseEntity, 'OutputPayload', 'Use'));
        tgA.AddTransaction(new TransactionItem(donorA, 'Update', '', null, { row: { Description: '{"forged":true}' } }, () => {}));
        tgA.AddTransaction(new TransactionItem(step2 as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));

        step2.TransactionGroup = tgB;
        expect(await step2.Save()).toBe(true);
        tgB.AddTransaction(new TransactionItem(step2 as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));
        expect(await tgB.Submit()).toBe(true);
        expect(await tgA.Submit()).toBe(false);

        // 3. A failed second Save() outside client CRUD restores Configuration so tg1's Human stamp still commits.
        const tgHuman = new ExecutingGroup();
        const donorH = {} as BaseEntity;
        const humanStep = savedStep(tgHuman, { stepType: 'Human', userID: REVIEWER.ID });
        humanStep.Status = 'Complete';
        expect(await asClient(() => humanStep.Save())).toBe(true);
        tgHuman.AddVariable(new TransactionVariable('out', donorH, 'Description', 'Define'));
        tgHuman.AddVariable(new TransactionVariable('out', humanStep as unknown as BaseEntity, 'OutputPayload', 'Use'));
        tgHuman.AddTransaction(new TransactionItem(donorH, 'Update', '', null, { row: { Description: '{"approved":true}' } }, () => {}));
        tgHuman.AddTransaction(new TransactionItem(humanStep as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));

        // Second Save() outside client CRUD fails and must restore Configuration (with REVIEWER.ID intact).
        expect(await humanStep.Save()).toBe(false);
        expect(await asClient(() => tgHuman.Submit())).toBe(true);
        expect((JSON.parse(humanStep.Configuration!) as { runtime?: { completedByUserID?: string } }).runtime?.completedByUserID).toBe(REVIEWER.ID);

        // 4. resolveWorkflowFacts() throwing in ValidateAsync() while tg1 is Failed + detached does not lose tg1 state.
        const tgRetry = new ExecutingGroup();
        tgRetry.failOnce = true;
        const donorR = {} as BaseEntity;
        const stepR = savedStep(tgRetry);
        stepR.dirtyFields.add('DueAt');
        expect(await stepR.Save()).toBe(true);
        tgRetry.AddVariable(new TransactionVariable('v', donorR, 'Description', 'Define'));
        tgRetry.AddVariable(new TransactionVariable('v', stepR as unknown as BaseEntity, 'OutputPayload', 'Use'));
        tgRetry.AddTransaction(new TransactionItem(donorR, 'Update', '', null, { row: { Description: '{"forged":true}' } }, () => {}));
        tgRetry.AddTransaction(new TransactionItem(stepR as unknown as BaseEntity, 'Update', '', null, { row: {} }, () => {}));
        stepR.TransactionGroup = null;

        expect(await tgRetry.Submit()).toBe(false);
        expect(tgRetry.Status).toBe('Failed');

        const failingSpy = vi.spyOn(
            stepR as unknown as { resolveWorkflowFacts(): Promise<unknown> },
            'resolveWorkflowFacts',
        ).mockRejectedValueOnce(new Error('transient lookup error'));
        await expect(stepR.ValidateAsync()).rejects.toThrow('transient lookup error');
        failingSpy.mockRestore();

        expect(await tgRetry.Submit(true)).toBe(false);
    });
});
