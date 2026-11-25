import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The Entity Action workflow extensions as seen from the invocation layer: the new
 * `'Entity Object Data'` param value type, the provenance object handed to `RunAction`, and the
 * scope gate that stops a narrowed binding from firing on records outside its scope.
 */

const { mockClassFactory, mockIsEntityActionInScope, mockRunAction, mockIsActionHostedHere, actionFilters, durableRegistry, mockRedactParamsToRecord, liveActionParams, wellKnownUsers } = vi.hoisted(() => ({
    // Whether this process registers the action's class. Hosted by default, as on MJAPI.
    mockIsActionHostedHere: vi.fn().mockReturnValue(true),
    mockClassFactory: { CreateInstance: vi.fn(), GetAllRegistrations: vi.fn().mockReturnValue([]) },
    mockIsEntityActionInScope: vi.fn(),
    mockRunAction: vi.fn(),
    // Mutable so a test can populate the engine's filter cache and then assert what the invocation
    // layer resolved out of it.
    actionFilters: [] as Array<{ ID: string; Code: string }>,
    // Mutable so a test can install a submitter and `beforeEach` can reset it to `null` — the shape
    // `DurableEntityActionRegistry.Instance` actually has, not a fresh object per test.
    durableRegistry: { Submitter: null as null | { Submit: ReturnType<typeof vi.fn> }, Register: vi.fn() },
    mockRedactParamsToRecord: vi.fn(),
    // The engine's live ActionParam list — what ActionExecutionLog.Params redaction reads. Mutable so a
    // test can make it disagree with the per-action `Params.Items` collection, which can go stale.
    liveActionParams: [] as Array<{ ID: string; ActionID: string; Name: string; Type: string; LogValue?: boolean }>,
    // The server's well-known-user source, which resolves a binding's RunAsUserID.
    wellKnownUsers: { GetServicePrincipal: vi.fn() },
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    MJLruCache: (await importOriginal<typeof import('@memberjunction/global')>()).MJLruCache,
    MJGlobal: { Instance: { ClassFactory: mockClassFactory } },
    RegisterClass: () => (target: Function) => target,
    RequiresSubclass: () => (target: Function) => target,
    SafeJSONParse: vi.fn((str: string) => {
        try { return JSON.parse(str); } catch { return null; }
    }),
    UUIDsEqual: (a: unknown, b: unknown): boolean =>
        typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(),
    NormalizeUUID: (value: unknown): string => (typeof value === 'string' ? value.toLowerCase() : String(value)),
    BaseSingleton: class BaseSingletonMock<T> {
        protected constructor() {}
        protected static getInstance<U>(this: new () => U): U { return new this(); }
    }
}));

vi.mock('@memberjunction/core', () => ({
    BaseEntity: class {},
    DatabaseProviderBase: class {},
    Metadata: vi.fn(),
    RunView: vi.fn(),
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    UserInfo: class {},
    WellKnownUserSource: { Instance: wellKnownUsers },
    BaseEnginePropertyConfig: class {},
    IMetadataProvider: class {},
    CodeNameFromString: (s: string) => s.replace(/\s/g, '_'),
    BaseEngine: class {
        static getInstance() { return new this(); }
        protected ContextUser = { ID: 'test-user' };
        protected Loaded = true;
        async Config() {}
        async Load() {}
    }
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJActionParamEntity: class {},
    MJEntityActionParamEntity: class {}
}));

vi.mock('@memberjunction/actions-base', () => ({
    ActionEngineBase: class {
        static get Instance() { return new this(); }
        static getInstance() { return new this(); }
    },
    EntityActionEngineBase: class {
        static get Instance() { return new this(); }
        static getInstance() { return new this(); }
    },
    MJActionEntityExtended: class {},
    MJEntityActionEntityExtended: class {},
    ActionParam: class {},
    ActionResult: class {},
    ActionResultSimple: class {},
    ActionInvocationProvenance: class {},
    RunActionParams: class {},
    EntityActionInvocationParams: class {},
    EntityActionResult: class {},
    IsEntityActionInScope: mockIsEntityActionInScope,
    // The real resolver factory reads the global ClassFactory; the invocation layer only passes it
    // through to IsEntityActionInScope, which is stubbed here, so an identity stand-in is enough.
    ResolveEntityActionScopeResolver: vi.fn(() => ({ IsInScope: vi.fn() })),
    DurableEntityActionRegistry: { Instance: durableRegistry },
    RedactParamsToRecord: mockRedactParamsToRecord,
}));

vi.mock('../generic/ActionEngine', () => ({
    ActionEngineServer: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Actions: [{ ID: 'ACTION-1', Name: 'Notify', Params: { Items: [{ ID: 'p1', Name: 'Record', Type: 'Input' }] } }],
            ActionFilters: actionFilters,
            ActionParams: liveActionParams,
            RunAction: mockRunAction,
            IsActionHostedHere: mockIsActionHostedHere
        }
    }
}));

import { EntityActionInvocationSingleRecord } from '../entity-actions/EntityActionInvocationTypes';
import type { EntityActionInvocationParams } from '@memberjunction/actions-base';
import { LogError, LogStatus } from '@memberjunction/core';

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────

const ENTITY_ACTION_ID = 'EA000000-0000-0000-0000-000000000001';
const INVOCATION_TYPE_ID = '17000000-0000-0000-0000-000000000002';
const TARGET_ENTITY_ID = 'E7000000-0000-0000-0000-000000000003';

/**
 * A stand-in record whose fields are GETTERS, exactly like a generated entity class — which is the
 * whole reason `'Entity Object Data'` exists. `Object.keys()` / spread on this object yields the
 * private backing store, not the columns.
 */
class RecordLikeEntity {
    private _data: Record<string, unknown>;
    constructor(data: Record<string, unknown>) { this._data = data; }
    public get ID(): unknown { return this._data['ID']; }
    public get Amount(): unknown { return this._data['Amount']; }
    public GetAll(): Record<string, unknown> { return { ...this._data }; }
    public get PrimaryKey(): { ToString: () => string; ToConcatenatedString: () => string } {
        return {
            ToString: () => `ID=${String(this._data['ID'])}`,
            ToConcatenatedString: () => `ID|${String(this._data['ID'])}`
        };
    }
}

function invocationParams(overrides: Record<string, unknown> = {}): EntityActionInvocationParams {
    return {
        EntityAction: {
            ID: ENTITY_ACTION_ID,
            ActionID: 'ACTION-1',
            EntityID: TARGET_ENTITY_ID,
            LoggingMode: 'All',
            Params: [{ ActionParamID: 'p1', ValueType: 'Entity Object Data', Value: '' }],
            // Read on the dispatch path; an absent array is not the same as an empty one.
            Filters: []
        },
        InvocationType: { ID: INVOCATION_TYPE_ID, Name: 'Single Record' },
        ContextUser: { ID: 'test-user' },
        EntityObject: new RecordLikeEntity({ ID: 'rec-1', Amount: 42 }),
        ...overrides
    } as unknown as EntityActionInvocationParams;
}

beforeEach(() => {
    actionFilters.length = 0;
    mockIsEntityActionInScope.mockReset();
    mockIsEntityActionInScope.mockResolvedValue(true);
    mockRunAction.mockReset();
    mockRunAction.mockResolvedValue({ Success: true, Message: 'OK', RunParams: {}, LogEntry: null });
    // No queue submitter by default — each 'with a queue submitter' test installs its own and this
    // guarantees it doesn't leak into a test that runs after it, regardless of file order.
    durableRegistry.Submitter = null;
    mockRedactParamsToRecord.mockReset();
    wellKnownUsers.GetServicePrincipal.mockReset();
    // Hosted by default, as on MJAPI. Re-armed per test: the shared config's `restoreMocks` strips the
    // return value given in vi.hoisted, which left every durable test without a submitter on NOT_HOSTED.
    mockIsActionHostedHere.mockReturnValue(true);
    // The live list holds the same definition the cached `Params.Items` above does — both come from the
    // same ActionParam rows. Tests that exercise a stale cache replace it.
    liveActionParams.splice(0, liveActionParams.length, { ID: 'p1', ActionID: 'ACTION-1', Name: 'Record', Type: 'Input' });
});

// ── 'Entity Object Data' ─────────────────────────────────────────────────────────────────────────

describe("MapParams — 'Entity Object Data'", () => {
    const invocation = new EntityActionInvocationSingleRecord();

    it('passes the field values as a plain object, not the live entity', async () => {
        const record = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 });
        const result = await invocation.MapParams(
            [{ ID: 'p1', Name: 'Record', Type: 'Input' }] as never,
            [{ ActionParamID: 'p1', ValueType: 'Entity Object Data', Value: '' }] as never,
            record as unknown as Record<string, Function>
        );

        expect(result[0].Value).toEqual({ ID: 'rec-1', Amount: 42 });
        expect(result[0].Value).not.toBe(record);
    });

    it('survives JSON serialization — the reason the value type exists at all', async () => {
        const record = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 });

        const asObject = await invocation.MapParams(
            [{ ID: 'p1', Name: 'Record', Type: 'Input' }] as never,
            [{ ActionParamID: 'p1', ValueType: 'Entity Object', Value: '' }] as never,
            record as unknown as Record<string, Function>
        );
        const asData = await invocation.MapParams(
            [{ ID: 'p1', Name: 'Record', Type: 'Input' }] as never,
            [{ ActionParamID: 'p1', ValueType: 'Entity Object Data', Value: '' }] as never,
            record as unknown as Record<string, Function>
        );

        // Spreading the live record loses every column (they are getters on the prototype).
        expect({ ...(asObject[0].Value as object) }).not.toHaveProperty('Amount');
        expect(JSON.parse(JSON.stringify(asData[0].Value))).toEqual({ ID: 'rec-1', Amount: 42 });
    });

    it('hands back an independent copy — mutating it cannot corrupt the record', async () => {
        const record = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 });
        const result = await invocation.MapParams(
            [{ ID: 'p1', Name: 'Record', Type: 'Input' }] as never,
            [{ ActionParamID: 'p1', ValueType: 'Entity Object Data', Value: '' }] as never,
            record as unknown as Record<string, Function>
        );

        (result[0].Value as Record<string, unknown>)['Amount'] = 999;
        expect(record.Amount).toBe(42);
    });
});

// ── Provenance ───────────────────────────────────────────────────────────────────────────────────

describe('BuildProvenance', () => {
    const invocation = new EntityActionInvocationSingleRecord();

    it('carries the binding, invocation type, target entity, target record and LoggingMode', () => {
        const params = invocationParams();
        const provenance = invocation.BuildProvenance(params, params.EntityObject);

        expect(provenance).toEqual({
            EntityActionID: ENTITY_ACTION_ID,
            EntityActionInvocationTypeID: INVOCATION_TYPE_ID,
            TargetEntityID: TARGET_ENTITY_ID,
            // MJ's canonical serialized record-ID format, not the display form.
            TargetRecordID: 'ID|rec-1',
            LoggingMode: 'All',
            EntityActionParams: params.EntityAction.Params
        });
    });

    it('leaves TargetRecordID undefined when the dispatch has no record yet', () => {
        const provenance = invocation.BuildProvenance(invocationParams(), undefined);
        expect(provenance.TargetRecordID).toBeUndefined();
        expect(provenance.EntityActionID).toBe(ENTITY_ACTION_ID);
    });

    it('is threaded into RunAction so the log row can be stamped', async () => {
        await invocation.InvokeAction(invocationParams());

        expect(mockRunAction).toHaveBeenCalledTimes(1);
        const runArgs = mockRunAction.mock.calls[0][0] as { Provenance: Record<string, unknown> };
        expect(runArgs.Provenance.EntityActionID).toBe(ENTITY_ACTION_ID);
        expect(runArgs.Provenance.TargetRecordID).toBe('ID|rec-1');
        expect(runArgs.Provenance.LoggingMode).toBe('All');
        // The bindings travel with the provenance so the redactor can honour per-binding LogValue.
        expect(runArgs.Provenance.EntityActionParams).toHaveLength(1);
    });
});

// ── Scope gate ───────────────────────────────────────────────────────────────────────────────────

describe('InvokeAction — scope gate', () => {
    const invocation = new EntityActionInvocationSingleRecord();

    it('runs the action when the record is in scope', async () => {
        const result = await invocation.InvokeAction(invocationParams());
        expect(mockRunAction).toHaveBeenCalledTimes(1);
        expect(result?.Success).toBe(true);
    });

    it('does NOT run the action, and returns null, when the record is out of scope', async () => {
        mockIsEntityActionInScope.mockResolvedValue(false);
        const result = await invocation.InvokeAction(invocationParams());

        expect(mockRunAction).not.toHaveBeenCalled();
        // null means "never ran", which is distinct from a failed run — callers must not report it
        // as a failure.
        expect(result).toBeNull();
    });

    it('checks scope BEFORE doing any work — no params mapped, no action resolved', async () => {
        mockIsEntityActionInScope.mockResolvedValue(false);
        const mapSpy = vi.spyOn(invocation, 'MapParams');

        await invocation.InvokeAction(invocationParams());

        expect(mapSpy).not.toHaveBeenCalled();
        mapSpy.mockRestore();
    });

    it('asks about the binding and the subject record it is dispatching for', async () => {
        const params = invocationParams();
        await invocation.InvokeAction(params);

        expect(mockIsEntityActionInScope).toHaveBeenCalledTimes(1);
        const [binding, subject] = mockIsEntityActionInScope.mock.calls[0];
        expect(binding).toBe(params.EntityAction);
        expect(subject).toBe(params.EntityObject);
    });
});

// ── Filter resolution ────────────────────────────────────────────────────────────────────────────

describe('ResolveFilters — which gates actually gate', () => {
    const invocation = new EntityActionInvocationSingleRecord();

    const binding = (over: Record<string, unknown> = {}) => ({
        ID: 'B1', EntityActionID: ENTITY_ACTION_ID, ActionFilterID: 'F1', Sequence: 1, Status: 'Active', ...over
    });

    it('resolves an active binding to its filter row', async () => {
        actionFilters.push({ ID: 'F1', Code: 'return true;' });
        await invocation.InvokeAction(invocationParams({
            EntityAction: { ...invocationParams().EntityAction, Filters: [binding()] }
        }));

        const runArgs = mockRunAction.mock.calls[0][0] as { Filters: Array<{ ID: string }> };
        expect(runArgs.Filters.map((f) => f.ID)).toEqual(['F1']);
    });

    it('SKIPS a Disabled binding', async () => {
        // Not a cosmetic detail: filters fail closed, so honouring a disabled binding would not make
        // it inert — it would permanently block the action, and the only symptom is a trigger that
        // quietly stopped firing.
        actionFilters.push({ ID: 'F1', Code: 'return true;' });
        await invocation.InvokeAction(invocationParams({
            EntityAction: { ...invocationParams().EntityAction, Filters: [binding({ Status: 'Disabled' })] }
        }));

        const runArgs = mockRunAction.mock.calls[0][0] as { Filters: unknown[] };
        expect(runArgs.Filters).toEqual([]);
    });

    it('still honours a Pending binding — Pending is the column default', () => {
        // Treating the default as inert would silently open every gate nobody explicitly activated.
        actionFilters.push({ ID: 'F1', Code: 'return true;' });
        const resolved = invocation.ResolveFilters(invocationParams({
            EntityAction: { ...invocationParams().EntityAction, Filters: [binding({ Status: 'Pending' })] }
        }));
        expect(resolved.Filters.map((f) => f.ID)).toEqual(['F1']);
    });

    it('orders filters by Sequence, not by however the rows came back', () => {
        actionFilters.push({ ID: 'F1', Code: 'return true;' }, { ID: 'F2', Code: 'return true;' });
        const resolved = invocation.ResolveFilters(invocationParams({
            EntityAction: {
                ...invocationParams().EntityAction,
                Filters: [binding({ ID: 'B2', ActionFilterID: 'F2', Sequence: 2 }), binding({ Sequence: 1 })]
            }
        }));
        expect(resolved.Filters.map((f) => f.ID)).toEqual(['F1', 'F2']);
    });

    it('REFUSES to run when a binding points at a filter the engine cannot see', async () => {
        // Running unfiltered would ignore the narrowing the row exists to express — the worst
        // available reading of a misconfiguration.
        const result = await invocation.InvokeAction(invocationParams({
            EntityAction: { ...invocationParams().EntityAction, Filters: [binding({ ActionFilterID: 'GHOST' })] }
        }));

        expect(mockRunAction).not.toHaveBeenCalled();
        expect(result?.Success).toBe(false);
        expect(result?.Message).toContain('GHOST');
    });
});

// ── Change context ───────────────────────────────────────────────────────────────────────────────

describe('InvokeAction — the change context reaches the filter layer', () => {
    const invocation = new EntityActionInvocationSingleRecord();

    it('threads EntityChange into RunAction', async () => {
        // Filters decide on the transition, not the end state, and only the dispatcher can capture
        // it — by the time a filter runs, the entity has been reloaded and its OldValues reset.
        const change = {
            OldValues: { Status: 'Pending' },
            NewValues: { Status: 'Approved' },
            ChangedFields: ['Status'],
            IsCreate: false
        };
        await invocation.InvokeAction(invocationParams({ EntityChange: change }));

        const runArgs = mockRunAction.mock.calls[0][0] as { EntityChange: typeof change };
        expect(runArgs.EntityChange).toBe(change);
    });

    it('passes undefined when there is no save behind the invocation', async () => {
        await invocation.InvokeAction(invocationParams());
        const runArgs = mockRunAction.mock.calls[0][0] as { EntityChange?: unknown };
        expect(runArgs.EntityChange).toBeUndefined();
    });
});

describe('Durable AfterCreate without a queue submitter', () => {
    const invocation = new EntityActionInvocationSingleRecord();

    type DeferredRunArgs = {
        DeferExecution?: (p: unknown) => Promise<{ ResultCode: string; Message?: string }>;
        Params?: unknown;
    };

    /** Invoke a Durable AfterCreate binding against an entity whose provider is `provider`. */
    async function invokeDurable(provider: object, postCommitToken?: { Epoch: number; FrameIds: number[] }): Promise<DeferredRunArgs> {
        const entity = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 }) as unknown as Record<string, unknown>;
        (entity as { ProviderToUse: object }).ProviderToUse = provider;
        (entity as { EntityInfo: { ID: string; Name: string } }).EntityInfo = { ID: TARGET_ENTITY_ID, Name: 'People' };
        await invocation.InvokeAction(invocationParams({
            InvocationType: { ID: INVOCATION_TYPE_ID, Name: 'AfterCreate' },
            EntityAction: { ...invocationParams().EntityAction, RunMode: 'Durable' },
            EntityObject: entity,
            PostCommitToken: postCommitToken,
        }));
        const runArgs = mockRunAction.mock.calls[0][0] as DeferredRunArgs;
        expect(typeof runArgs.DeferExecution).toBe('function');
        return runArgs;
    }

    it('hands the run to the provider post-commit queue instead of polling or nesting', async () => {
        const queued: Array<{ task: () => Promise<void>; description: string }> = [];
        const provider = {
            TransactionDepth: 1,
            RunAfterCommit: vi.fn((task: () => Promise<void>, description: string, _token?: object) => { queued.push({ task, description }); }),
        };
        const runArgs = await invokeDurable(provider);

        const simple = await runArgs.DeferExecution!(runArgs);
        expect(simple.ResultCode).toBe('DEFERRED_LOCAL');
        expect(simple.Message).toMatch(/commits.*rolls back/);
        expect(provider.RunAfterCommit).toHaveBeenCalledTimes(1);
        expect(provider.RunAfterCommit.mock.calls[0][2]).toBeUndefined();
        await new Promise<void>((resolve) => setImmediate(resolve));
        // Nothing runs until the provider decides the transaction committed.
        expect(mockRunAction).toHaveBeenCalledTimes(1);

        await queued[0].task();
        expect(mockRunAction).toHaveBeenCalledTimes(2);
        const deferredRun = mockRunAction.mock.calls[1][0] as DeferredRunArgs;
        expect(deferredRun.DeferExecution).toBeUndefined();
        expect(deferredRun.Params).toBe(runArgs.Params);
    });

    it('hands the provider the token the dispatcher captured, so a rolled-back save drops the run', async () => {
        const token = { Epoch: 7, FrameIds: [11, 12] };
        const provider = { RunAfterCommit: vi.fn() };
        const runArgs = await invokeDurable(provider, token);
        await runArgs.DeferExecution!(runArgs);
        expect(provider.RunAfterCommit).toHaveBeenCalledWith(
            expect.any(Function),
            expect.stringContaining('Durable entity action'),
            token,
        );
    });

    it('a failing deferred run is logged, not thrown into the post-commit drain', async () => {
        let queuedTask: (() => Promise<void>) | undefined;
        const provider = { RunAfterCommit: (task: () => Promise<void>) => { queuedTask = task; } };
        const runArgs = await invokeDurable(provider);
        await runArgs.DeferExecution!(runArgs);
        mockRunAction.mockRejectedValueOnce(new Error('action blew up'));
        await expect(queuedTask!()).resolves.toBeUndefined();
        expect(vi.mocked(LogError)).toHaveBeenCalledWith(expect.stringContaining('action blew up'));
    });

    it('does not run an action this process does not host: NOT_HOSTED, nothing scheduled, reported once per binding', async () => {
        // A process that loads only some apps (a CLI, a check harness) saves a record that fires another app's
        // durable binding: there is no queue to hand it to and no class to run it with.
        mockIsActionHostedHere.mockReturnValue(false);
        vi.mocked(LogError).mockClear();
        try {
            const provider = { RunAfterCommit: vi.fn() };
            const first = await invokeDurable(provider);
            const result = await first.DeferExecution!(first);
            expect(result).toMatchObject({ Success: false, ResultCode: 'NOT_HOSTED' });
            expect(result.Message).toMatch(/not registered here/);
            expect(provider.RunAfterCommit).not.toHaveBeenCalled();

            mockRunAction.mockClear();
            const second = await invokeDurable(provider);
            await second.DeferExecution!(second);
            const reports = vi.mocked(LogStatus).mock.calls.filter((c) => String(c[0]).includes('did not run in this process'));
            expect(reports).toHaveLength(1);
            expect(vi.mocked(LogError)).not.toHaveBeenCalledWith(expect.stringContaining('failed after deferral'));
        } finally {
            mockIsActionHostedHere.mockReturnValue(true);
        }
    });

    it('falls back to running on the next tick when the provider has no post-commit queue', async () => {
        const runArgs = await invokeDurable({ TransactionDepth: 0 });
        const simple = await runArgs.DeferExecution!(runArgs);
        expect(simple.ResultCode).toBe('DEFERRED_LOCAL');
        expect(mockRunAction).toHaveBeenCalledTimes(1);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(mockRunAction).toHaveBeenCalledTimes(2);
        expect((mockRunAction.mock.calls[1][0] as DeferredRunArgs).DeferExecution).toBeUndefined();
    });
});

describe('Durable AfterCreate with a queue submitter', () => {
    const invocation = new EntityActionInvocationSingleRecord();

    type DeferredRunArgs = {
        DeferExecution?: (p: unknown) => Promise<{ ResultCode: string; Message?: string }>;
    };

    /**
     * Invoke a Durable AfterCreate binding whose `EntityAction.Params` bindings are `entityActionParams`,
     * and hand back the `DeferExecution` closure `RunAction` was called with.
     */
    async function invokeDurable(entityActionParams: Record<string, unknown>[]): Promise<DeferredRunArgs> {
        const entity = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 }) as unknown as Record<string, unknown>;
        (entity as { ProviderToUse: object }).ProviderToUse = { RunAfterCommit: vi.fn() };
        (entity as { EntityInfo: { ID: string; Name: string } }).EntityInfo = { ID: TARGET_ENTITY_ID, Name: 'People' };
        await invocation.InvokeAction(invocationParams({
            InvocationType: { ID: INVOCATION_TYPE_ID, Name: 'AfterCreate' },
            EntityAction: { ...invocationParams().EntityAction, RunMode: 'Durable', Params: entityActionParams },
            EntityObject: entity,
        }));
        const runArgs = mockRunAction.mock.calls[0][0] as DeferredRunArgs;
        expect(typeof runArgs.DeferExecution).toBe('function');
        return runArgs;
    }

    it('submits RedactedParams as the name-keyed record RedactParamsToRecord returns, not an array', async () => {
        mockRedactParamsToRecord.mockReturnValue({ TypeCode: 'SystemEvent' });
        const definition = { ID: 'p1', ActionID: 'ACTION-1', Name: 'Record', Type: 'Input' };
        liveActionParams.splice(0, liveActionParams.length, definition);
        const submit = vi.fn().mockResolvedValue({ Success: true, ParentTaskID: 'T1' });
        durableRegistry.Submitter = { Submit: submit };

        const entityActionParams = [{ ActionParamID: 'p1', ValueType: 'Static', Value: 'SystemEvent' }];
        const deferExecution = (await invokeDurable(entityActionParams)).DeferExecution!;

        const deferredParams = [{ Name: 'TypeCode', Value: 'SystemEvent', Type: 'Input' }];
        const result = await deferExecution({ Params: deferredParams });

        expect(result.ResultCode).toBe('SUBMITTED');
        // The runtime params, the action's param definitions and the binding rows — the same three
        // arguments ActionExecutionLog.Params redaction uses, so the durable path honours the same
        // per-binding LogValue rules.
        expect(mockRedactParamsToRecord).toHaveBeenCalledWith(
            deferredParams,
            [definition],
            entityActionParams,
        );
        expect(submit).toHaveBeenCalledTimes(1);
        const request = submit.mock.calls[0][0] as { RedactedParams: Record<string, string>; Provider?: object };
        expect(Array.isArray(request.RedactedParams)).toBe(false);
        expect(request.RedactedParams).toEqual({ TypeCode: 'SystemEvent' });
        expect(request.Provider).toBeDefined();
    });

    it('still queues an action this process does not host: the process that hosts it runs the queued task', async () => {
        mockRedactParamsToRecord.mockReturnValue({});
        mockIsActionHostedHere.mockReturnValue(false);
        try {
            const submit = vi.fn().mockResolvedValue({ Success: true, ParentTaskID: 'T2' });
            durableRegistry.Submitter = { Submit: submit };
            const deferExecution = (await invokeDurable([])).DeferExecution!;
            const result = await deferExecution({ Params: [] });
            expect(result.ResultCode).toBe('SUBMITTED');
            expect(submit).toHaveBeenCalledTimes(1);
        } finally {
            mockIsActionHostedHere.mockReturnValue(true);
        }
    });

    it('defers inline fallback onto RunAfterCommit instead of nesting when Submit fails inside an open save transaction', async () => {
        mockRedactParamsToRecord.mockReturnValue({});
        durableRegistry.Submitter = { Submit: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'Permission denied on MJ: Tasks' }) };

        const runAfterCommit = vi.fn();
        const entity = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 });
        const entityWithProvider = Object.assign(entity, {
            ProviderToUse: { TransactionDepth: 1, RunAfterCommit: runAfterCommit },
            EntityInfo: { ID: TARGET_ENTITY_ID, Name: 'People' },
        });

        await invocation.InvokeAction(invocationParams({
            InvocationType: { ID: INVOCATION_TYPE_ID, Name: 'AfterCreate' },
            EntityAction: { ...invocationParams().EntityAction, RunMode: 'Durable' },
            EntityObject: entityWithProvider,
        }));
        const deferExecution = (mockRunAction.mock.calls[0][0] as DeferredRunArgs).DeferExecution!;
        const fallbackResult = await deferExecution({ Params: [] });

        expect(fallbackResult).toMatchObject({ ResultCode: 'DEFERRED_LOCAL' });
        expect(runAfterCommit).toHaveBeenCalledTimes(1);
    });

    it('redacts against the engine\'s live ActionParam definitions, not the per-action collection', async () => {
        // An admin set LogValue=0 on a running server: the engine's list (which the log path reads) has
        // the new row, while `action.Params.Items` — a cached collection that only notices a changed
        // array reference or length — still holds the old one. Redacting against the stale copy wrote
        // the now-suppressed value into Task.InputPayload while the log redacted it.
        const live = { ID: 'p1', ActionID: 'ACTION-1', Name: 'Record', Type: 'Input', LogValue: false };
        liveActionParams.splice(0, liveActionParams.length, live, { ID: 'p9', ActionID: 'OTHER-ACTION', Name: 'X', Type: 'Input' });
        mockRedactParamsToRecord.mockReturnValue({});
        durableRegistry.Submitter = { Submit: vi.fn().mockResolvedValue({ Success: true, ParentTaskID: 'T1' }) };

        const entityActionParams = [{ ActionParamID: 'p1', ValueType: 'Static', Value: 'x' }];
        const deferExecution = (await invokeDurable(entityActionParams)).DeferExecution!;
        await deferExecution({ Params: [{ Name: 'Record', Value: 'x', Type: 'Input' }] });

        const definitions = mockRedactParamsToRecord.mock.calls[0][1] as unknown[];
        expect(definitions).toHaveLength(1);
        expect(definitions[0]).toBe(live);
    });

    it('names the runtime params from the same live definitions the redactor matches them against', async () => {
        // An admin renamed a param on a running server. The cached `action.Params.Items` still says
        // 'Record'; the live list says 'TargetRecord'. Redaction looks definitions up BY NAME, so a
        // runtime param named from the stale copy matches nothing, no rule applies (not even the
        // whole-record strip) and the value is written to Task.InputPayload.
        const live = { ID: 'p1', ActionID: 'ACTION-1', Name: 'TargetRecord', Type: 'Input' };
        liveActionParams.splice(0, liveActionParams.length, live);
        durableRegistry.Submitter = { Submit: vi.fn().mockResolvedValue({ Success: true, ParentTaskID: 'T1' }) };

        await invokeDurable([{ ActionParamID: 'p1', ValueType: 'Entity Object Data', Value: '' }]);

        const runtimeParams = (mockRunAction.mock.calls[0][0] as { Params: Array<{ Name: string }> }).Params;
        expect(runtimeParams.map(p => p.Name)).toEqual(['TargetRecord']);
    });
});

// ── RunAsUserID ──────────────────────────────────────────────────────────────────────────────────

describe('InvokeAction — the user a binding runs as', () => {
    const invocation = new EntityActionInvocationSingleRecord();
    const PRINCIPAL_ID = '5E000000-0000-0000-0000-000000000009';
    const principal = { ID: PRINCIPAL_ID, Email: 'automation@test.local' };
    const owningProvider = { Name: 'owning-provider' };

    function withRunAs(runAsUserID: string | null, overrides: Record<string, unknown> = {}): EntityActionInvocationParams {
        const entity = new RecordLikeEntity({ ID: 'rec-1', Amount: 42 }) as unknown as Record<string, unknown>;
        (entity as { ProviderToUse: object }).ProviderToUse = { RunAfterCommit: vi.fn() };
        (entity as { EntityInfo: { ID: string; Name: string; OwningProvider: object } }).EntityInfo = { ID: TARGET_ENTITY_ID, Name: 'People', OwningProvider: owningProvider };
        // A record event by default: what the provider's lifecycle dispatch builds for an AfterUpdate.
        return invocationParams({
            EntityAction: { ...invocationParams().EntityAction, RunAsUserID: runAsUserID },
            EntityObject: entity,
            InvocationType: { ID: INVOCATION_TYPE_ID, Name: 'AfterUpdate' },
            DispatchedByRecordEvent: true,
            ...overrides,
        });
    }

    it('runs as the saving user when no principal is configured, without asking for one', async () => {
        await invocation.InvokeAction(withRunAs(null));

        expect(wellKnownUsers.GetServicePrincipal).not.toHaveBeenCalled();
        expect((mockRunAction.mock.calls[0][0] as { ContextUser: { ID: string } }).ContextUser.ID).toBe('test-user');
    });

    it('runs as the configured principal, resolved on the provider that owns the saved record\'s metadata', async () => {
        wellKnownUsers.GetServicePrincipal.mockResolvedValue(principal);
        const params = withRunAs(PRINCIPAL_ID);

        await invocation.InvokeAction(params);

        expect(wellKnownUsers.GetServicePrincipal).toHaveBeenCalledWith(owningProvider, PRINCIPAL_ID);
        expect((mockRunAction.mock.calls[0][0] as { ContextUser: object }).ContextUser).toBe(principal);
        // The caller's params are not rewritten underneath it.
        expect((params.ContextUser as { ID: string }).ID).toBe('test-user');
    });

    it('REFUSES to run, rather than run as the saving user, when the principal cannot be resolved', async () => {
        wellKnownUsers.GetServicePrincipal.mockResolvedValue(null);

        const result = await invocation.InvokeAction(withRunAs(PRINCIPAL_ID));

        expect(mockRunAction).not.toHaveBeenCalled();
        expect(result?.Success).toBe(false);
        expect(result?.Message).toContain(PRINCIPAL_ID);
        expect(LogError).toHaveBeenCalledWith(expect.stringContaining('never falls back'));
    });

    it('applies the principal to every record-event type: Validate, Before* and After*', async () => {
        wellKnownUsers.GetServicePrincipal.mockResolvedValue(principal);
        for (const name of ['Validate', 'BeforeCreate', 'BeforeUpdate', 'BeforeDelete', 'AfterCreate', 'AfterUpdate', 'AfterDelete']) {
            mockRunAction.mockClear();
            await invocation.InvokeAction(withRunAs(PRINCIPAL_ID, { InvocationType: { ID: INVOCATION_TYPE_ID, Name: name } }));
            expect((mockRunAction.mock.calls[0][0] as { ContextUser: object }).ContextUser).toBe(principal);
        }
    });

    it('runs an interactive invocation (RunEntityAction, a fan-out, a direct call) as its caller, never the principal', async () => {
        wellKnownUsers.GetServicePrincipal.mockResolvedValue(principal);
        for (const name of ['SingleRecord', 'Read', 'List', 'View']) {
            mockRunAction.mockClear();
            await invocation.InvokeAction(withRunAs(PRINCIPAL_ID, {
                InvocationType: { ID: INVOCATION_TYPE_ID, Name: name },
                DispatchedByRecordEvent: undefined,
            }));
            expect((mockRunAction.mock.calls[0][0] as { ContextUser: { ID: string } }).ContextUser.ID).toBe('test-user');
        }
        expect(wellKnownUsers.GetServicePrincipal).not.toHaveBeenCalled();
    });

    it('does not take the principal for a caller who NAMES a record-event type: only the lifecycle dispatch marks one', async () => {
        // RunEntityAction takes the invocation type as GraphQL input, so a caller can send 'AfterCreate'.
        wellKnownUsers.GetServicePrincipal.mockResolvedValue(principal);

        await invocation.InvokeAction(withRunAs(PRINCIPAL_ID, {
            InvocationType: { Name: 'AfterCreate' },
            DispatchedByRecordEvent: undefined,
        }));

        expect(wellKnownUsers.GetServicePrincipal).not.toHaveBeenCalled();
        expect((mockRunAction.mock.calls[0][0] as { ContextUser: { ID: string } }).ContextUser.ID).toBe('test-user');
    });

    it('submits a durable binding\'s task graph as the principal', async () => {
        wellKnownUsers.GetServicePrincipal.mockResolvedValue(principal);
        mockRedactParamsToRecord.mockReturnValue({});
        const submit = vi.fn().mockResolvedValue({ Success: true, ParentTaskID: 'T1' });
        durableRegistry.Submitter = { Submit: submit };
        const params = withRunAs(PRINCIPAL_ID, { InvocationType: { ID: INVOCATION_TYPE_ID, Name: 'AfterCreate' } });
        params.EntityAction = { ...params.EntityAction, RunMode: 'Durable' } as typeof params.EntityAction;

        await invocation.InvokeAction(params);
        const runArgs = mockRunAction.mock.calls[0][0] as { DeferExecution: (p: unknown) => Promise<{ ResultCode: string }> };
        const result = await runArgs.DeferExecution({ Params: [] });

        expect(result.ResultCode).toBe('SUBMITTED');
        expect((submit.mock.calls[0][0] as { ContextUser: object }).ContextUser).toBe(principal);
    });
});
