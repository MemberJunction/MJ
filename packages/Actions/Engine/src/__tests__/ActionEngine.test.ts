import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================================================
// Mocks - must be declared before imports that use them
// ============================================================================

// Mock @memberjunction/core — use real module for transitive imports from
// RuntimeActionBridge (pulled in via the ActionEngine module graph) and only
// override the specific constructors / functions these tests exercise.
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    const mockLogEntity = {
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
        get ActionID() { return ''; },
        set ActionID(_v: string) {},
        get StartedAt() { return null; },
        set StartedAt(_v: Date | null) {},
        get EndedAt() { return null; },
        set EndedAt(_v: Date | null) {},
        get UserID() { return ''; },
        set UserID(_v: string) {},
        get Params() { return ''; },
        set Params(_v: string) {},
        get ResultCode() { return ''; },
        set ResultCode(_v: string | undefined) {},
        get Message() { return ''; },
        set Message(_v: string | undefined) {},
        get LatestResult() { return null; },
    };

    return {
        ...actual,
        // Override the specific exports these tests depend on behaviorally.
        Metadata: vi.fn(function() {
            return { GetEntityObject: vi.fn().mockResolvedValue(mockLogEntity) };
        }),
        LogError: vi.fn(),
        LogErrorEx: vi.fn(),
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn(),
        LogVerbose: vi.fn(),
        // RunView is overridden so tests don't hit the real data provider.
        RunView: vi.fn(),
        // RunQuery pulled in transitively by RuntimeActionBridge — stub so
        // nothing blows up at module init.
        RunQuery: vi.fn(),
        // Override BaseEngine with a simple shell so ActionEngineServer's
        // singleton path works under the mock.
        BaseEngine: class MockBaseEngine<T> {
            protected static getInstance<U>(_key?: string): U {
                return {} as U;
            }
            protected ContextUser = { ID: 'test-user-id', Name: 'Test User' };
            protected Loaded = true;
            protected async Load() {}
            protected async AdditionalLoading() {}
            protected HandleSingleViewResult() {}
            protected RunViewProviderToUse = undefined;
        }
    };
});

// Mock @memberjunction/core-entities — use the REAL module so transitive
// imports from RuntimeActionBridge (entity class references pulled in via
// `@memberjunction/ai-prompts` and `@memberjunction/aiengine`) resolve
// correctly. We only override `Metadata` calls through the core module
// mock above, which is the actual surface the ActionEngine tests care about.
vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return actual;
});

// Mock @memberjunction/global
const { mockClassFactory } = vi.hoisted(() => ({
    mockClassFactory: {
        CreateInstance: vi.fn(),
        GetAllRegistrations: vi.fn().mockReturnValue([]),
        GetRegistration: vi.fn().mockReturnValue(null),
    },
}));
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        MJGlobal: {
            Instance: {
                ClassFactory: mockClassFactory,
            },
        },
        SafeJSONParse: vi.fn((str: string) => {
            try {
                return JSON.parse(str);
            } catch {
                return null;
            }
        }),
        RegisterClass: () => (target: Function) => target,
        // No-op decorator factory — some classes in the ActionEngine module graph declare
        // `@RequiresSubclass()`; the mock must expose it or module init throws on the missing export.
        RequiresSubclass: () => (target: Function) => target,
        // Case-insensitive UUID equality. Used by ActionEngineServer when
        // matching action result codes and by EntityActionInvocation*.MapParams.
        UUIDsEqual: (a: unknown, b: unknown): boolean =>
            typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(),
        NormalizeUUID: (value: unknown): string =>
            typeof value === 'string' ? value.toLowerCase() : String(value),
        IsValidUUID: (id: string) => /^[0-9a-f-]{36}$/i.test(id),
        // Minimal BaseSingleton — transitive dep from @memberjunction/action-runtime
        // which is pulled in as part of the ActionEngine module graph even though
        // the existing tests don't exercise Runtime actions directly.
        BaseSingleton: class BaseSingletonMock<T> {
            protected constructor() {}
            protected static getInstance<U>(this: new () => U): U {
                return new this();
            }
        },
    };
});

// Mock @memberjunction/actions-base
vi.mock('@memberjunction/actions-base', async (importOriginal) => {
    // The audience helpers are the real ones: the gate under test is the engine's use of them.
    const actual = await importOriginal<typeof import('@memberjunction/actions-base')>();
    class MockActionEngineBase {
        private _Actions: Array<Record<string, unknown>> = [];
        private _ActionCategories: Array<Record<string, unknown>> = [];
        private _Filters: Array<Record<string, unknown>> = [];
        private _Params: Array<Record<string, unknown>> = [];
        private _ActionResultCodes: Array<Record<string, unknown>> = [];
        private _ActionLibraries: Array<Record<string, unknown>> = [];
        public ContextUser = { ID: 'test-user-id', Name: 'Test User' };
        public Loaded = true;

        // ActionEngineServer now COMPOSES the base via `ActionEngineBase.Instance`, so the mock must
        // expose a singleton `Instance` accessor (cached) in addition to `getInstance`.
        private static _inst: MockActionEngineBase | undefined;
        static get Instance(): MockActionEngineBase {
            return (MockActionEngineBase._inst ??= new MockActionEngineBase());
        }
        static getInstance<T>(): T {
            return MockActionEngineBase.Instance as unknown as T;
        }

        get Actions() { return this._Actions; }
        get ActionCategories() { return this._ActionCategories; }
        get ActionParams() { return this._Params; }
        get ActionFilters() { return this._Filters; }
        get ActionResultCodes() { return this._ActionResultCodes; }
        get ActionLibraries() { return this._ActionLibraries; }

        async Config() {}
        async Load() {}
        protected async LoadMultipleEntityConfigs() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;
        protected async AdditionalLoading() {}
    }

    class MockEntityActionEngineBase {
        static get Instance() { return new MockEntityActionEngineBase(); }
        static getInstance<T>(): T { return new MockEntityActionEngineBase() as unknown as T; }
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;
    }

    return {
        CheckActionRunAuthorization: async () => null,
        ActionEngineBase: MockActionEngineBase,
        ActionPromptRun: actual.ActionPromptRun,
        // The real schema and builder token: RunRuntimeAction validates the configuration before building handlers.
        RuntimeActionConfigurationSchema: actual.RuntimeActionConfigurationSchema,
        RuntimeActionBridgeBuilder: actual.RuntimeActionBridgeBuilder,
        ActionClassAuthorizesCaller: actual.ActionClassAuthorizesCaller,
        MJActionEntityExtended: class {
            Params: Array<Record<string, unknown>> = [];
            Name = '';
            ID = '';
            DriverClass = '';
        },
        ActionParam: class { Name = ''; Value: unknown = null; Type: string = 'Input'; },
        ActionResult: class {},
        ActionResultSimple: class { Success = false; ResultCode = ''; Message = ''; },
        RunActionParams: class {
            Action: Record<string, unknown> = {};
            ContextUser: Record<string, unknown> = {};
            Filters: Array<Record<string, unknown>> = [];
            Params: Array<Record<string, unknown>> = [];
            SkipActionLog = false;
        },
        EntityActionEngineBase: MockEntityActionEngineBase,
        EntityActionInvocationParams: class {},
        EntityActionResult: class {},
        ActionInvocationProvenance: class {
            EntityActionID?: string;
            EntityActionInvocationTypeID?: string;
            TargetEntityID?: string;
            TargetRecordID?: string;
            LoggingMode?: string;
            EntityActionParams?: Array<Record<string, unknown>>;
        },
        // Stand-in for the real redactor: these tests are about the engine's log lifecycle, not about
        // redaction rules (those are covered exhaustively in actions-base/ParamRedaction.test.ts). The
        // engine's own use of the redactor — snapshot-at-call-time, Params vs ResultParams, provenance,
        // LoggingMode — is covered in ActionEngine.logging.test.ts.
        RedactParamsToJSON: (params: unknown[] | null | undefined) => JSON.stringify(params ?? []),
        // The real field-security projection the engine applies before redaction; its behaviour is
        // covered in actions-base/ActionParamFieldSecurity.test.ts and ActionEngine.logging.test.ts.
        ProjectActionParamValuesForUser: actual.ProjectActionParamValuesForUser,
        ActionAudienceReaders: actual.ActionAudienceReaders,
        ActionAudienceAddsReader: actual.ActionAudienceAddsReader,
        AUDIENCE_UNSUPPORTED_RESULT_CODE: actual.AUDIENCE_UNSUPPORTED_RESULT_CODE,
        EnforceServerBoundHiddenScopeParams: actual.EnforceServerBoundHiddenScopeParams,
        RequiresReceiptOnlyChatReturn: actual.RequiresReceiptOnlyChatReturn,
        ShapeActionReturnForChat: actual.ShapeActionReturnForChat,
    };
});

// ============================================================================
// Now import the modules under test
// ============================================================================
import { ACTION_PREVENTED_BY_FILTER_MESSAGE, ActionEngineServer, ENGINE_RESULT_CODES } from '../generic/ActionEngine';
import { GetCurrentObjectiveProgressPolicy, RegisterObjectiveProgressAction, RunWithObjectiveProgressPolicy, RunWithObjectiveProgressGuard } from '../generic/ObjectiveProgressPolicy';
import { BaseAction } from '../generic/BaseAction';
import { Metadata, LogError, LogErrorEx, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { ActionEngineBase, ActionPromptRun, RunActionParams } from '@memberjunction/actions-base';
import type { MJAIPromptRunEntity } from '@memberjunction/core-entities';

// ============================================================================
// Create a concrete subclass of BaseAction for testing
// ============================================================================
class TestAction extends BaseAction {
    public mockResult = { Success: true, ResultCode: 'SUCCESS', Message: 'Test passed' };
    protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string; Message: string }> {
        return this.mockResult;
    }
}

class FailingAction extends BaseAction {
    protected async InternalRunAction(): Promise<never> {
        throw new Error('Action blew up');
    }
}

/** An action that declares it can honour an audience, and records the params it ran with. */
class AudienceAwareAction extends BaseAction {
    public ranWith: Array<Record<string, unknown>> = [];
    public override get SupportsAudience(): boolean {
        return true;
    }
    protected async InternalRunAction(params: unknown): Promise<{ Success: boolean; ResultCode: string; Message: string }> {
        this.ranWith.push(params as Record<string, unknown>);
        return { Success: true, ResultCode: 'SUCCESS', Message: 'ran' };
    }
}

// ============================================================================
// Tests
// ============================================================================

describe('ActionEngineServer', () => {
    let engine: ActionEngineServer;

    beforeEach(() => {
        vi.clearAllMocks();
        Object.defineProperty(Metadata, 'Provider', { configurable: true, get: () => new Metadata() });
        // Create a fresh instance by calling the constructor directly
        engine = new ActionEngineServer();
        // These tests supply the trusted action fixture directly and exercise the subsequent gates.
        Object.defineProperty(engine, 'resolveExecutionAction', { configurable: true, value: async (action: object) => action });
        // Set up internal state
        (engine as Record<string, unknown>)['ContextUser'] = { ID: 'test-user-id', Name: 'Test User' };
    });

    describe('RunAction', () => {
        it('should return failure when ValidateInputs returns false', async () => {
            const validateSpy = vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(false as never);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestDriver', Status: 'Active' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [{ Name: 'input1', Value: 'val', Type: 'Input' }],
                SkipActionLog: true,
            };

            const result = await engine.RunAction(params as unknown as Record<string, Function>);

            expect(result.Success).toBe(false);
            expect(result.Message).toContain('Input validation failed');
            // #4690: the log row carries why the action did not run, not NULL.
            expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.InputValidationFailed);
            expect(validateSpy).toHaveBeenCalledWith(expect.objectContaining(params));
        });

        it('should log when SkipActionLog is false and validation fails', async () => {
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(false as never);
            const startAndEndSpy = vi.spyOn(engine as never, 'StartAndEndActionLog' as never).mockResolvedValue({} as unknown as Record<string, Function>);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestDriver', Status: 'Active' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: false,
            };

            const result = await engine.RunAction(params as unknown as Record<string, Function>);

            expect(result.Success).toBe(false);
            expect(startAndEndSpy).toHaveBeenCalled();
        });

        it('should NOT log when SkipActionLog is true and validation fails', async () => {
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(false as never);
            const startAndEndSpy = vi.spyOn(engine as never, 'StartAndEndActionLog' as never);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestDriver', Status: 'Active' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            await engine.RunAction(params as unknown as Record<string, Function>);

            expect(startAndEndSpy).not.toHaveBeenCalled();
        });

        it('should call InternalRunAction when inputs valid and filters pass', async () => {
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(true as never);
            const internalSpy = vi.spyOn(engine as never, 'InternalRunAction' as never).mockResolvedValue({
                Success: true,
                Message: 'Done',
                Params: [],
                RunParams: {},
            } as unknown as Record<string, Function>);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestDriver', Status: 'Active' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            const result = await engine.RunAction(params as unknown as Record<string, Function>);

            // The second argument is the input-parameter snapshot RunAction takes before the action can
            // mutate its params — here an empty param set, so the redacted JSON is "[]".
            expect(internalSpy).toHaveBeenCalledWith(expect.objectContaining(params), '[]');
            expect(result.Success).toBe(true);
        });

        it('must NOT run the action when filters refuse', async () => {
            // The regression this exists for: the refusal branch built a result, logged it, and then
            // fell through to execute the action anyway. Every filter recorded that it had prevented
            // something while preventing nothing — and the log row made the mechanism look like it
            // worked, which is exactly why it survived. Asserting on the returned message alone would
            // NOT have caught it; the assertion that matters is that execution never happened.
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(false as never);
            const internalSpy = vi.spyOn(engine as never, 'InternalRunAction' as never);
            const timeoutSpy = vi.spyOn(engine as never, 'RunActionWithTimeout' as never);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestDriver', Status: 'Active' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [{ ID: 'f1' }],
                Params: [],
                SkipActionLog: true,
            };

            const result = await engine.RunAction(params as unknown as Record<string, Function>);

            expect(internalSpy).not.toHaveBeenCalled();
            expect(timeoutSpy).not.toHaveBeenCalled();
            // Prevented is a SUCCESS: a filter saying "not this time" is the mechanism working, not
            // an error, and callers must not treat it as a failure to retry.
            expect(result.Success).toBe(true);
            expect(result.Message).toBe(ACTION_PREVENTED_BY_FILTER_MESSAGE);
            expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.PreventedByFilter);
        });

        it('runs a deferral in place of the action, but only after filters pass', async () => {
            // Durable dispatch hangs on this seam. If a deferral could run before the gates, a scoped
            // or filtered durable binding would fire on every record and every save.
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(false as never);
            const defer = vi.fn().mockResolvedValue({ Success: true, ResultCode: 'SUBMITTED', Message: 'submitted' });

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestDriver', Status: 'Active' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [{ ID: 'f1' }],
                Params: [],
                SkipActionLog: true,
                DeferExecution: defer,
            };

            await engine.RunAction(params as unknown as Record<string, Function>);
            expect(defer).not.toHaveBeenCalled();
        });
    });

    describe('audience gate (RunActionParams.Audience)', () => {
        const caller = { ID: 'USER-1', Name: 'Caller' };
        const reader = { ID: 'reader-2', Name: 'Reader', UserRoles: [] };
        type GateParams = Record<string, unknown> & { Audience?: { Readers: Array<Record<string, unknown>> } };
        const paramsFor = (audience: unknown, extra: Record<string, unknown> = {}): GateParams => ({
            Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestAction', Type: 'Custom', Status: 'Active' },
            ContextUser: caller,
            Filters: [],
            Params: [],
            SkipActionLog: false,
            Audience: audience,
            ...extra,
        }) as GateParams;
        const run = (params: GateParams) => engine.RunAction(params as unknown as RunActionParams);

        it('refuses a class-based action that does not declare SupportsAudience: AUDIENCE_UNSUPPORTED, not run, no log row', async () => {
            const action = new TestAction();
            const runSpy = vi.spyOn(action, 'Run');
            mockClassFactory.CreateInstance.mockReturnValue(action);
            const validateSpy = vi.spyOn(engine as never, 'ValidateInputs' as never);
            const startLogSpy = vi.spyOn(engine as never, 'StartActionLog' as never);
            const startAndEndSpy = vi.spyOn(engine as never, 'StartAndEndActionLog' as never);

            const result = await run(paramsFor({ Readers: [reader] }));

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('AUDIENCE_UNSUPPORTED');
            expect(result.Message).toMatch(/Test Action.*not available/);
            expect(result.LogEntry).toBeUndefined();
            expect(runSpy).not.toHaveBeenCalled();
            expect(validateSpy).not.toHaveBeenCalled();
            expect(startLogSpy).not.toHaveBeenCalled();
            expect(startAndEndSpy).not.toHaveBeenCalled();
        });

        it('refuses when no class is registered for the action', async () => {
            mockClassFactory.CreateInstance.mockReturnValue(null);
            const result = await run(paramsFor({ Readers: [reader] }));
            expect(result.ResultCode).toBe('AUDIENCE_UNSUPPORTED');
        });

        it('refuses a runtime-defined action outright, without asking the class factory', async () => {
            const params = paramsFor({ Readers: [reader] });
            params.Action = { ID: 'action-1', Name: 'Runtime Action', Type: 'Runtime', Status: 'Active', Code: 'return 1;' };
            const runtimeSpy = vi.spyOn(engine as never, 'RunRuntimeAction' as never);

            const result = await run(params);

            expect(result.ResultCode).toBe('AUDIENCE_UNSUPPORTED');
            expect(result.Message).toMatch(/runtime-defined/);
            expect(runtimeSpy).not.toHaveBeenCalled();
            expect(mockClassFactory.CreateInstance).not.toHaveBeenCalled();
        });

        it('refuses a deferred run outright, even for an action that supports an audience', async () => {
            mockClassFactory.CreateInstance.mockReturnValue(new AudienceAwareAction());
            const defer = vi.fn().mockResolvedValue({ Success: true, ResultCode: 'SUBMITTED', Message: 'submitted' });

            const result = await run(paramsFor({ Readers: [reader] }, { DeferExecution: defer }));

            expect(result.ResultCode).toBe('AUDIENCE_UNSUPPORTED');
            expect(result.Message).toMatch(/deferred/);
            expect(defer).not.toHaveBeenCalled();
        });

        it('treats a malformed audience as adding a reader: an unsupporting action is refused', async () => {
            mockClassFactory.CreateInstance.mockReturnValue(new TestAction());
            expect((await run(paramsFor({ Readers: 'everyone' }))).ResultCode).toBe('AUDIENCE_UNSUPPORTED');
            expect((await run(paramsFor({ Readers: [{ Name: 'no id' }] }))).ResultCode).toBe('AUDIENCE_UNSUPPORTED');
        });

        it.each<[string, unknown]>([
            ['null', null],
            ['Readers not an array', { Readers: 'everyone' }],
            ['a reader with no ID', { Readers: [{ Name: 'no id' }] }],
            ['a null reader', { Readers: [null] }],
        ])('refuses a malformed audience (%s) even for an action that supports one: it never runs and is never handed it', async (_label, audience) => {
            const action = new AudienceAwareAction();
            mockClassFactory.CreateInstance.mockReturnValue(action);
            const validateSpy = vi.spyOn(engine as never, 'ValidateInputs' as never);

            const result = await run(paramsFor(audience));

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('AUDIENCE_UNSUPPORTED');
            expect(result.Message).toMatch(/malformed/);
            expect(action.ranWith).toHaveLength(0);
            expect(validateSpy).not.toHaveBeenCalled();
        });

        it('lets an action that declares SupportsAudience run, with the audience normalized to the distinct readers beyond the caller', async () => {
            const action = new AudienceAwareAction();
            mockClassFactory.CreateInstance.mockReturnValue(action);
            vi.spyOn(engine as never, 'StartActionLog' as never).mockResolvedValue({} as never);
            vi.spyOn(engine as never, 'EndActionLog' as never).mockResolvedValue(undefined as never);
            const params = paramsFor({ Readers: [{ ID: 'user-1', Name: 'Caller again', UserRoles: [] }, reader, { ...reader, ID: 'READER-2' }] });

            const result = await run(params);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
            expect(action.ranWith).toHaveLength(1);
            expect(result.RunParams.Audience).toEqual({ Readers: [reader] });
        });

        it('has no effect when the only reader is the caller: the audience is cleared and any action runs', async () => {
            const action = new TestAction();
            const runSpy = vi.spyOn(action, 'Run');
            mockClassFactory.CreateInstance.mockReturnValue(action);
            vi.spyOn(engine as never, 'StartActionLog' as never).mockResolvedValue({} as never);
            vi.spyOn(engine as never, 'EndActionLog' as never).mockResolvedValue(undefined as never);
            const params = paramsFor({ Readers: [{ ID: 'user-1', Name: 'Caller', UserRoles: [] }] });

            const result = await run(params);

            expect(result.Success).toBe(true);
            expect(runSpy).toHaveBeenCalledOnce();
            expect(result.RunParams.Audience).toBeUndefined();
        });

        it('has no effect without an audience (the action is not even instantiated for the gate)', async () => {
            mockClassFactory.CreateInstance.mockReturnValue(new TestAction());
            vi.spyOn(engine as never, 'StartActionLog' as never).mockResolvedValue({} as never);
            vi.spyOn(engine as never, 'EndActionLog' as never).mockResolvedValue(undefined as never);

            const result = await run(paramsFor(undefined));

            expect(result.Success).toBe(true);
            expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(1);
        });

        it('enforces SupportsAudience when IsStructuralAudience=true even without enumerated Readers', async () => {
            const unsupported = new TestAction();
            mockClassFactory.CreateInstance.mockReturnValue(unsupported);
            const refused = await run(paramsFor(undefined, { IsStructuralAudience: true }));
            expect(refused.Success).toBe(false);
            expect(refused.ResultCode).toBe('AUDIENCE_UNSUPPORTED');

            const supported = new AudienceAwareAction();
            mockClassFactory.CreateInstance.mockReturnValue(supported);
            vi.spyOn(engine as never, 'StartActionLog' as never).mockResolvedValue({} as never);
            vi.spyOn(engine as never, 'EndActionLog' as never).mockResolvedValue(undefined as never);
            const allowed = await run(paramsFor(undefined, { IsStructuralAudience: true }));
            expect(allowed.Success).toBe(true);
            expect(supported.ranWith).toHaveLength(1);
        });
    });

    describe('ValidateInputs', () => {
        it('should return true by default', async () => {
            const result = await (engine as unknown as Record<string, Function>)['ValidateInputs']({} as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });
    });

    describe('RunFilters', () => {
        it('should return true when no filters are provided', async () => {
            const params = { Filters: undefined };
            const result = await (engine as unknown as Record<string, Function>)['RunFilters'](params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });

        it('should return true when filters array is empty', async () => {
            const params = { Filters: [] };
            const result = await (engine as unknown as Record<string, Function>)['RunFilters'](params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });

        it('should return true when all filters pass', async () => {
            vi.spyOn(engine as never, 'RunSingleFilter' as never).mockResolvedValue(true as never);

            const params = { Filters: [{ ID: 'f1' }, { ID: 'f2' }] };
            const result = await (engine as unknown as Record<string, Function>)['RunFilters'](params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });

        it('should return false when any filter fails', async () => {
            vi.spyOn(engine as never, 'RunSingleFilter' as never)
                .mockResolvedValueOnce(true as never)
                .mockResolvedValueOnce(false as never);

            const params = { Filters: [{ ID: 'f1' }, { ID: 'f2' }] };
            const result = await (engine as unknown as Record<string, Function>)['RunFilters'](params as unknown as Record<string, Function>);
            expect(result).toBe(false);
        });

        it('should short-circuit on first failing filter', async () => {
            const singleFilterSpy = vi.spyOn(engine as never, 'RunSingleFilter' as never)
                .mockResolvedValueOnce(false as never);

            const params = { Filters: [{ ID: 'f1' }, { ID: 'f2' }, { ID: 'f3' }] };
            await (engine as unknown as Record<string, Function>)['RunFilters'](params as unknown as Record<string, Function>);
            expect(singleFilterSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('RunSingleFilter', () => {
        // Minimal filter-row shape the engine reads: ID, Code, __mj_UpdatedAt.
        const makeFilter = (code: string, id = 'filter-1') => ({
            ID: id,
            Code: code,
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
        });
        const runFilter = (filter: Record<string, unknown>, params: Record<string, unknown> = {}) =>
            (engine as unknown as Record<string, Function>)['RunSingleFilter'](params, filter);

        it('should allow the action when filter code returns true', async () => {
            await expect(runFilter(makeFilter('return true;'))).resolves.toBe(true);
        });

        it('should prevent the action when filter code returns false', async () => {
            await expect(runFilter(makeFilter('return false;'))).resolves.toBe(false);
        });

        it('should read the verdict from ActionFilterContext.result when code does not return', async () => {
            await expect(runFilter(makeFilter('ActionFilterContext.result = true;'))).resolves.toBe(true);
        });

        it('should expose params and filter on the execution context', async () => {
            const params = { Action: { Name: 'Test Action' } };
            const code = 'return ActionFilterContext.params.Action.Name === "Test Action" && ActionFilterContext.filter.ID === "filter-1";';
            await expect(runFilter(makeFilter(code), params)).resolves.toBe(true);
        });

        it('should support async filter code', async () => {
            await expect(runFilter(makeFilter('return await Promise.resolve(true);'))).resolves.toBe(true);
        });

        it('should fail closed and log when filter code throws', async () => {
            await expect(runFilter(makeFilter('throw new Error("boom");'))).resolves.toBe(false);
            expect(LogErrorEx).toHaveBeenCalled();
        });

        it('should fail closed and log on a non-boolean verdict', async () => {
            await expect(runFilter(makeFilter('return "yes";'))).resolves.toBe(false);
            expect(LogError).toHaveBeenCalled();
        });

        it('should fail closed and log when Code is empty and no subclass is registered', async () => {
            await expect(runFilter(makeFilter('   '))).resolves.toBe(false);
            expect(LogError).toHaveBeenCalled();
        });

        it('should recompile when the filter row version changes', async () => {
            const first = makeFilter('return true;', 'filter-2');
            await expect(runFilter(first)).resolves.toBe(true);
            const edited = { ...first, Code: 'return false;', __mj_UpdatedAt: new Date('2026-02-01T00:00:00Z') };
            await expect(runFilter(edited)).resolves.toBe(false);
        });

        it('should serve the cached compilation for an unchanged row version', async () => {
            const filter = makeFilter('return true;', 'filter-3');
            await expect(runFilter(filter)).resolves.toBe(true);
            // Same ID + same __mj_UpdatedAt → the cached compilation runs even though Code text changed.
            const sameVersion = { ...filter, Code: 'return false;' };
            await expect(runFilter(sameVersion)).resolves.toBe(true);
        });

        it('should let a registered BaseActionFilter subclass win over inline Code', async () => {
            const subclassRun = vi.fn().mockResolvedValue(false);
            mockClassFactory.GetAllRegistrations.mockReturnValueOnce([{ SubClass: class {} }]);
            mockClassFactory.CreateInstance.mockReturnValueOnce({ Run: subclassRun });

            await expect(runFilter(makeFilter('return true;', 'filter-4'))).resolves.toBe(false);
            expect(subclassRun).toHaveBeenCalled();
        });

        it('should coerce a non-boolean subclass verdict to false', async () => {
            mockClassFactory.GetAllRegistrations.mockReturnValueOnce([{ SubClass: class {} }]);
            mockClassFactory.CreateInstance.mockReturnValueOnce({ Run: vi.fn().mockResolvedValue('truthy') });

            await expect(runFilter(makeFilter('return true;', 'filter-5'))).resolves.toBe(false);
        });
    });

    describe('GetActionParamsForAction', () => {
        it('should map Scalar ValueType to default value directly', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [{ Name: 'param1', ValueType: 'Scalar', DefaultValue: 'hello', Type: 'Input' }] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([{ Name: 'param1', Value: 'hello', Type: 'Input' }]);
        });

        it('should parse JSON for Simple Object ValueType', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [{ Name: 'param1', ValueType: 'Simple Object', DefaultValue: '{"key":"val"}', Type: 'Input' }] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([{ Name: 'param1', Value: { key: 'val' }, Type: 'Input' }]);
        });

        it('should use raw string for Simple Object when JSON parse fails', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [{ Name: 'param1', ValueType: 'Simple Object', DefaultValue: 'not-json', Type: 'Input' }] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([{ Name: 'param1', Value: 'not-json', Type: 'Input' }]);
        });

        it('should pass through BaseEntity Sub-Class ValueType', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [{ Name: 'param1', ValueType: 'BaseEntity Sub-Class', DefaultValue: 'entity-ref', Type: 'Input' }] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([{ Name: 'param1', Value: 'entity-ref', Type: 'Input' }]);
        });

        it('should pass through Other ValueType', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [{ Name: 'param1', ValueType: 'Other', DefaultValue: 'other-val', Type: 'Both' }] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([{ Name: 'param1', Value: 'other-val', Type: 'Both' }]);
        });

        it('should log error and use default for unknown ValueType', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [{ Name: 'param1', ValueType: 'UnknownType', DefaultValue: 'fallback', Type: 'Output' }] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([{ Name: 'param1', Value: 'fallback', Type: 'Output' }]);
            expect(LogError).toHaveBeenCalledWith(expect.stringContaining('Unknown ValueType'));
        });

        it('should handle multiple params', () => {
            const action = {
                Name: 'TestAction',
                Params: { Items: [
                    { Name: 'p1', ValueType: 'Scalar', DefaultValue: 'a', Type: 'Input' },
                    { Name: 'p2', ValueType: 'Scalar', DefaultValue: 'b', Type: 'Output' },
                ] },
            };

            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toHaveLength(2);
            expect(result[0].Name).toBe('p1');
            expect(result[1].Name).toBe('p2');
        });

        it('should handle empty params array', () => {
            const action = { Name: 'TestAction', Params: { Items: [] } };
            const result = (engine as unknown as Record<string, Function>)['GetActionParamsForAction'](action as unknown as Record<string, Function>);
            expect(result).toEqual([]);
        });
    });

    describe('InternalRunAction', () => {
        it('preserves prompt references from compiled drivers without exposing the private log or trusting deferred claims', async () => {
            const action = new TestAction();
            const prompt = new ActionPromptRun({ ID: 'run-1', Messages: 'private' } as MJAIPromptRunEntity);
            const result = { ...action.mockResult, PromptRuns: [prompt] };
            action.mockResult = result;
            mockClassFactory.CreateInstance.mockReturnValue(action);
            const params = new RunActionParams();
            params.Action = { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestAction', Type: 'Custom', Status: 'Active' } as RunActionParams['Action'];
            params.ContextUser = { ID: 'user-1', Name: 'Test' } as UserInfo;
            params.SkipActionLog = true;
            const completed = await engine.RunAction(params);
            expect(completed.PromptRuns?.[0]).toBe(prompt);
            expect(JSON.stringify(completed.PromptRuns)).toBe('[{"ID":"run-1"}]');

            params.DeferExecution = async () => result;
            expect((await engine.RunAction(params)).PromptRuns).toBeUndefined();
        });

        it('should create action via ClassFactory and run it', async () => {
            const testAction = new TestAction();
            mockClassFactory.CreateInstance.mockReturnValue(testAction);

            // Set up the engine's ActionResultCodes
            // Result-code metadata now lives on the composed base (ActionEngineBase.Instance), which
            // ActionEngineServer proxies — seed it there, not on the server instance.
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] =[
                { ActionID: 'action-1', ResultCode: 'SUCCESS' },
            ];

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestAction' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [{ Name: 'input1', Value: 'val', Type: 'Input' }],
                SkipActionLog: true,
            };

            const result = await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);

            expect(result.Success).toBe(true);
            expect(mockClassFactory.CreateInstance).toHaveBeenCalledWith(
                BaseAction, 'TestAction', { ID: 'user-1', Name: 'Test' }
            );
        });

        it('should throw when ClassFactory returns null', async () => {
            mockClassFactory.CreateInstance.mockReturnValue(null);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestAction' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            const result = await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);
            expect(result.Success).toBe(false);
            expect(result.Message).toContain('Could not find a class for action');
        });

        it('should throw when ClassFactory returns base BaseAction', async () => {
            // Create a plain BaseAction-like object whose constructor === BaseAction
            const baseAction = Object.create(BaseAction.prototype);
            Object.defineProperty(baseAction, 'constructor', { value: BaseAction });
            mockClassFactory.CreateInstance.mockReturnValue(baseAction);

            const params = {
                Action: { ID: 'action-1', Name: 'Test Action', DriverClass: 'TestAction' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            const result = await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);
            expect(result.Success).toBe(false);
            expect(result.Message).toContain('Could not find a class');
        });

        it('should catch errors from action execution', async () => {
            const failAction = new FailingAction();
            mockClassFactory.CreateInstance.mockReturnValue(failAction);

            const params = {
                Action: { ID: 'action-1', Name: 'Failing Action', DriverClass: 'FailAction' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            const result = await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);
            expect(result.Success).toBe(false);
            expect(result.Message).toContain('Action blew up');
            expect(LogErrorEx).toHaveBeenCalled();
        });

        it('should use Action.Name when DriverClass is not provided', async () => {
            const testAction = new TestAction();
            mockClassFactory.CreateInstance.mockReturnValue(testAction);

            // Result-code metadata now lives on the composed base (ActionEngineBase.Instance), which
            // ActionEngineServer proxies — seed it there, not on the server instance.
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] =[];

            const params = {
                Action: { ID: 'action-1', Name: 'FallbackName', DriverClass: '' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);
            expect(mockClassFactory.CreateInstance).toHaveBeenCalledWith(
                BaseAction, 'FallbackName', expect.anything()
            );
        });

        it('should match result codes case-insensitively', async () => {
            const testAction = new TestAction();
            testAction.mockResult = { Success: true, ResultCode: 'success', Message: 'ok' };
            mockClassFactory.CreateInstance.mockReturnValue(testAction);

            // Result-code metadata now lives on the composed base (ActionEngineBase.Instance), which
            // ActionEngineServer proxies — seed it there, not on the server instance.
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] =[
                { ActionID: 'action-1', ResultCode: '  SUCCESS  ' },
            ];

            const params = {
                Action: { ID: 'action-1', Name: 'Test', DriverClass: 'TestAction' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
            };

            const result = await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);
            expect(result.Result).toBeDefined();
            expect(result.Result.ResultCode).toBe('  SUCCESS  ');
        });

        it('should create and end action log when SkipActionLog is false', async () => {
            const testAction = new TestAction();
            mockClassFactory.CreateInstance.mockReturnValue(testAction);
            // Result-code metadata now lives on the composed base (ActionEngineBase.Instance), which
            // ActionEngineServer proxies — seed it there, not on the server instance.
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] =[];

            const startSpy = vi.spyOn(engine as never, 'StartActionLog' as never).mockResolvedValue({
                Save: vi.fn().mockResolvedValue(true),
            } as unknown as Record<string, Function>);
            const endSpy = vi.spyOn(engine as never, 'EndActionLog' as never).mockResolvedValue(undefined as never);

            const params = {
                Action: { ID: 'action-1', Name: 'Test', DriverClass: 'TestAction' },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: false,
            };

            await (engine as unknown as Record<string, Function>)['InternalRunAction'](params as unknown as Record<string, Function>);
            expect(startSpy).toHaveBeenCalled();
            expect(endSpy).toHaveBeenCalled();
        });
    });

    describe('StartActionLog', () => {
        it('should create and save a log entity', async () => {
            const mockEntity = {
                NewRecord: vi.fn(),
                Save: vi.fn().mockResolvedValue(true),
                set ActionID(_v: string) {},
                set StartedAt(_v: Date) {},
                set UserID(_v: string) {},
                set Params(_v: string) {},
            };
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function() {
                return { GetEntityObject: vi.fn().mockResolvedValue(mockEntity) };
            });

            const params = {
                Action: { ID: 'action-1', Name: 'Test' },
                Params: [{ Name: 'p1', Value: 'v1' }],
            };

            const logEntry = await (engine as unknown as Record<string, Function>)['StartActionLog'](params as never, true);

            expect(mockEntity.NewRecord).toHaveBeenCalled();
            expect(logEntry).toBe(mockEntity);
            // Save is queued fire-and-forget — it runs on the microtask queue, not synchronously.
            await vi.waitFor(() => expect(mockEntity.Save).toHaveBeenCalled());
        });

        it("REGRESSION: stamps UserID with the run's user, not the engine's", async () => {
            let stampedUserID = '';
            const mockEntity = {
                NewRecord: vi.fn(),
                Save: vi.fn().mockResolvedValue(true),
                set ActionID(_v: string) {},
                set StartedAt(_v: Date) {},
                set UserID(v: string) { stampedUserID = v; },
                set Params(_v: string) {},
            };
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function() {
                return { GetEntityObject: vi.fn().mockResolvedValue(mockEntity) };
            });
            const engineUser = engine.ContextUser;
            engine.ContextUser = { ID: 'alice-id', Name: 'Alice' } as never;
            try {
                const params = { Action: { ID: 'a1', Name: 'Test' }, Params: [], ContextUser: { ID: 'bob-id', Name: 'Bob' } };
                await (engine as unknown as Record<string, Function>)['StartActionLog'](params as never, false);
                expect(stampedUserID).toBe('bob-id');

                await (engine as unknown as Record<string, Function>)['StartActionLog']({ Action: { ID: 'a1', Name: 'Test' }, Params: [] } as never, false);
                expect(stampedUserID).toBe('alice-id');
            } finally {
                engine.ContextUser = engineUser;
            }
        });

        it('should not save when saveRecord is false', async () => {
            const mockEntity = {
                NewRecord: vi.fn(),
                Save: vi.fn().mockResolvedValue(true),
                set ActionID(_v: string) {},
                set StartedAt(_v: Date) {},
                set UserID(_v: string) {},
                set Params(_v: string) {},
            };
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function() {
                return { GetEntityObject: vi.fn().mockResolvedValue(mockEntity) };
            });

            const params = {
                Action: { ID: 'action-1', Name: 'Test' },
                Params: [],
            };

            await (engine as unknown as Record<string, Function>)['StartActionLog'](params as never, false);

            expect(mockEntity.NewRecord).toHaveBeenCalled();
            expect(mockEntity.Save).not.toHaveBeenCalled();
        });

        it('should log error when save fails', async () => {
            const mockEntity = {
                NewRecord: vi.fn(),
                Save: vi.fn().mockResolvedValue(false),
                LatestResult: { Message: 'DB error' },
                set ActionID(_v: string) {},
                set StartedAt(_v: Date) {},
                set UserID(_v: string) {},
                set Params(_v: string) {},
            };
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function() {
                return { GetEntityObject: vi.fn().mockResolvedValue(mockEntity) };
            });

            const params = { Action: { ID: 'a1', Name: 'Test' }, Params: [] };
            await (engine as unknown as Record<string, Function>)['StartActionLog'](params as never, true);

            // The save is fire-and-forget (queued); the failed INSERT surfaces in the queue's flush
            // diagnostics (the queue logs via core's own LogError, not the package-level mock).
            const flush = await (engine as unknown as { _logQueue: { Flush(): Promise<{ failures: number }> } })._logQueue.Flush();
            expect(flush.failures).toBeGreaterThan(0);
        });
    });

    describe('EndActionLog', () => {
        it('should set end time and save', async () => {
            const logEntity = {
                Save: vi.fn().mockResolvedValue(true),
                set EndedAt(_v: Date) {},
                set Params(_v: string) {},
                set ResultCode(_v: string | undefined) {},
                set Message(_v: string | undefined) {},
            };

            const params = { Params: [{ Name: 'p1', Value: 'v1' }] };
            const result = { Result: { ResultCode: 'OK' }, Message: 'Done' };

            await (engine as unknown as Record<string, Function>)['EndActionLog'](logEntity as never, params as never, result as unknown as Record<string, Function>);

            // Save is queued fire-and-forget — assert it runs on the microtask queue.
            await vi.waitFor(() => expect(logEntity.Save).toHaveBeenCalled());
        });

        it('logs the action\'s own result code when it matches none of the metadata result codes', async () => {
            let loggedCode: string | undefined;
            const logEntity = {
                Save: vi.fn().mockResolvedValue(true),
                set EndedAt(_v: Date) {},
                set Params(_v: string) {},
                set ResultCode(v: string | undefined) { loggedCode = v; },
                set Message(_v: string | undefined) {},
            };

            const params = { Params: [] };
            const result = { Result: undefined, ResultCode: 'CUSTOM_CODE', Message: 'Done' };

            await (engine as unknown as Record<string, Function>)['EndActionLog'](logEntity as never, params as never, result as unknown as Record<string, Function>);

            await vi.waitFor(() => expect(logEntity.Save).toHaveBeenCalled());
            expect(loggedCode).toBe('CUSTOM_CODE');
        });

        it('should log error when save fails', async () => {
            const logEntity = {
                Save: vi.fn().mockResolvedValue(false),
                LatestResult: { Message: 'save error' },
                set EndedAt(_v: Date) {},
                set Params(_v: string) {},
                set ResultCode(_v: string | undefined) {},
                set Message(_v: string | undefined) {},
            };

            const params = { Action: { Name: 'Test' }, Params: [] };
            const result = { Result: undefined, Message: 'fail' };

            await (engine as unknown as Record<string, Function>)['EndActionLog'](logEntity as never, params as never, result as unknown as Record<string, Function>);

            // Save is queued fire-and-forget; the failed UPDATE surfaces in the queue's flush diagnostics.
            const flush = await (engine as unknown as { _logQueue: { Flush(): Promise<{ failures: number }> } })._logQueue.Flush();
            expect(flush.failures).toBeGreaterThan(0);
        });
    });

    describe('action-execution log saves (fire-and-forget, per-invocation)', () => {
        // Fake log entity whose Save() records call order AND whether EndedAt was set at save time —
        // so a test can prove the End UPDATE only runs after the Start INSERT, with EndedAt populated.
        function fakeLog(saveLog: string[], failOn: number[] = []) {
            const fails = new Set(failOn);
            let idx = 0;
            let endedAt: Date | undefined;
            return {
                ID: 'log-1',
                NewRecord: vi.fn(),
                LatestResult: { CompleteMessage: 'err' },
                set ActionID(_v: string) {},
                set StartedAt(_v: Date) {},
                set UserID(_v: string) {},
                set Params(_v: string) {},
                set ResultCode(_v: string | undefined) {},
                set Message(_v: string | undefined) {},
                set EndedAt(v: Date) { endedAt = v; },
                get EndedAt(): Date | undefined { return endedAt; },
                async Save() {
                    const n = ++idx;
                    saveLog.push(`start:${n}(ended=${endedAt !== undefined})`);
                    await new Promise((r) => setTimeout(r, 5));
                    saveLog.push(`end:${n}`);
                    return !fails.has(n);
                },
            };
        }
        const mockMetaReturning = (entity: unknown) =>
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
                return { GetEntityObject: vi.fn().mockResolvedValue(entity) };
            });
        const start = (params: unknown) => (engine as unknown as Record<string, Function>)['StartActionLog'](params as never, true);
        const end = (entity: unknown, params: unknown, result: unknown) =>
            (engine as unknown as Record<string, Function>)['EndActionLog'](entity as never, params as never, result as never);

        it('runs the End UPDATE only AFTER the Start INSERT commits, with EndedAt set (no silent no-op)', async () => {
            const log: string[] = [];
            const entity = fakeLog(log);
            mockMetaReturning(entity);
            const params = { Action: { ID: 'a1', Name: 'T' }, Params: [] };
            const result = { Result: { ResultCode: 'OK' }, Message: 'Done' };

            await start(params);
            await end(entity, params, result);

            // INSERT (ended=false) fully completes before the UPDATE (ended=true) even starts — so the End
            // mutation is a genuine dirty change against the committed row, never absorbed into a no-op.
            await vi.waitFor(() => expect(log).toEqual(['start:1(ended=false)', 'end:1', 'start:2(ended=true)', 'end:2']));
        });

        it('isolates parallel invocations: each End awaits its OWN Start INSERT', async () => {
            const logA: string[] = [];
            const logB: string[] = [];
            const a = fakeLog(logA);
            const b = fakeLog(logB);
            const pa = { Action: { ID: 'a', Name: 'A' }, Params: [] };
            const pb = { Action: { ID: 'b', Name: 'B' }, Params: [] };
            const res = { Result: { ResultCode: 'OK' }, Message: 'd' };

            mockMetaReturning(a);
            await start(pa);
            mockMetaReturning(b);
            await start(pb);
            await end(a, pa, res);
            await end(b, pb, res);

            await vi.waitFor(() => {
                expect(logA).toEqual(['start:1(ended=false)', 'end:1', 'start:2(ended=true)', 'end:2']);
                expect(logB).toEqual(['start:1(ended=false)', 'end:1', 'start:2(ended=true)', 'end:2']);
            });
        });

        it('logs (never swallows) a failed save', async () => {
            const entity = fakeLog([], [1]); // the INSERT fails
            mockMetaReturning(entity);
            await start({ Action: { ID: 'a1', Name: 'T' }, Params: [] });
            // The failed INSERT is surfaced (not swallowed) as a failure in the queue's flush diagnostics.
            const flush = await (engine as unknown as { _logQueue: { Flush(): Promise<{ failures: number }> } })._logQueue.Flush();
            expect(flush.failures).toBeGreaterThan(0);
        });
    });

    describe('LogEntryPersisted (#6014)', () => {
        /** A log entity whose every Save waits on `gate`, so a test controls when the row "lands". */
        function gatedLog(gate: Promise<void>, saves: string[]) {
            return {
                ID: 'log-1',
                NewRecord: vi.fn(),
                LatestResult: { CompleteMessage: '' },
                set ActionID(_v: string) {},
                set StartedAt(_v: Date) {},
                set UserID(_v: string) {},
                set Params(_v: string) {},
                set ResultParams(_v: string) {},
                set ResultCode(_v: string | undefined) {},
                set Message(_v: string | undefined) {},
                set EndedAt(_v: Date) {},
                set RetentionPeriod(_v: unknown) {},
                async Save() {
                    await gate;
                    saves.push('saved');
                    return true;
                },
            };
        }
        const params = (skip: boolean) => ({
            Action: { ID: 'action-1', Name: 'Test', DriverClass: 'TestAction', Status: 'Active' },
            ContextUser: { ID: 'user-1', Name: 'Test' },
            Filters: [],
            Params: [],
            SkipActionLog: skip,
        });
        const isSettled = async (p: Promise<void>) => {
            let done = false;
            void p.then(() => { done = true; });
            await new Promise((r) => setTimeout(r, 5));
            return done;
        };

        it('resolves only after the log entity\'s Save resolved, on the normal path', async () => {
            let release!: () => void;
            const gate = new Promise<void>((r) => { release = r; });
            const saves: string[] = [];
            const entity = gatedLog(gate, saves);
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
                return { GetEntityObject: vi.fn().mockResolvedValue(entity) };
            });
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(true as never);
            mockClassFactory.CreateInstance.mockReturnValue(new TestAction());
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] = [];

            const result = await engine.RunAction(params(false) as never);

            expect(result.LogEntry).toBe(entity);
            expect(result.LogEntryPersisted).toBeInstanceOf(Promise);
            expect(await isSettled(result.LogEntryPersisted!)).toBe(false);
            expect(saves).toEqual([]);

            release();
            await result.LogEntryPersisted;
            // Both the 'started' INSERT and the 'ended' UPDATE have landed.
            expect(saves).toEqual(['saved', 'saved']);
        });

        it('is set on the validation-failure path (StartAndEndActionLog)', async () => {
            let release!: () => void;
            const gate = new Promise<void>((r) => { release = r; });
            const saves: string[] = [];
            const entity = gatedLog(gate, saves);
            (Metadata as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
                return { GetEntityObject: vi.fn().mockResolvedValue(entity) };
            });
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(false as never);

            const result = await engine.RunAction(params(false) as never);

            expect(result.Success).toBe(false);
            expect(result.LogEntry).toBe(entity);
            expect(result.LogEntryPersisted).toBeInstanceOf(Promise);
            expect(await isSettled(result.LogEntryPersisted!)).toBe(false);

            release();
            await result.LogEntryPersisted;
            // The single force-persisted UPDATE is the write that creates the row.
            expect(saves).toEqual(['saved']);
        });

        it('is absent when SkipActionLog is true', async () => {
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(true as never);
            mockClassFactory.CreateInstance.mockReturnValue(new TestAction());
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] = [];

            const result = await engine.RunAction(params(true) as never);

            expect(result.Success).toBe(true);
            expect(result.LogEntry).toBeUndefined();
            expect(result.LogEntryPersisted).toBeUndefined();
        });

        it('is absent when FailuresOnly drops the LogEntry of a successful run', async () => {
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'ResolveLoggingMode' as never).mockReturnValue('FailuresOnly' as never);
            mockClassFactory.CreateInstance.mockReturnValue(new TestAction());
            ((engine as unknown as { base: Record<string, unknown> }).base)['_ActionResultCodes'] = [];

            const result = await engine.RunAction(params(false) as never);

            expect(result.Success).toBe(true);
            expect(result.LogEntry).toBeUndefined();
            expect(result.LogEntryPersisted).toBeUndefined();
        });
    });

    describe('StartAndEndActionLog', () => {
        it('should call StartActionLog with saveRecord=false then EndActionLog', async () => {
            const mockLogEntity = { Save: vi.fn().mockResolvedValue(true) };
            const startSpy = vi.spyOn(engine as never, 'StartActionLog' as never).mockResolvedValue(mockLogEntity as unknown as Record<string, Function>);
            const endSpy = vi.spyOn(engine as never, 'EndActionLog' as never).mockResolvedValue(undefined as never);

            const params = { Action: { ID: 'a1', Name: 'Test' }, Params: [] };
            const result = { Message: 'ok' };

            const logEntry = await (engine as unknown as Record<string, Function>)['StartAndEndActionLog'](params as never, result as unknown as Record<string, Function>);

            // Called without a pre-taken snapshot here, so StartActionLog takes its own.
            expect(startSpy).toHaveBeenCalledWith(params, false, undefined);
            expect(endSpy).toHaveBeenCalledWith(mockLogEntity, params, result);
            expect(logEntry).toBe(mockLogEntity);
        });
    });

    describe('Instance (singleton)', () => {
        it('should return an instance from static getter', () => {
            const instance = ActionEngineServer.Instance;
            expect(instance).toBeDefined();
        });
    });

    // ========================================================================
    // Actions that authorize their own caller
    // ========================================================================
    describe('ActionAuthorizesCaller', () => {
        class SelfAuthorizingAction extends BaseAction {
            public static readonly AuthorizesCaller = true;
            protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string }> {
                return { Success: true, ResultCode: 'SUCCESS' };
            }
        }

        const action = (fields: { Name: string; DriverClass?: string | null; Type?: string }) =>
            ({ ID: 'action-1', DriverClass: null, Type: 'Custom', ...fields }) as unknown as Parameters<ActionEngineServer['ActionAuthorizesCaller']>[0];

        it('is true when the class that runs the action declares AuthorizesCaller', () => {
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: SelfAuthorizingAction });

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Create Entity' }))).toBe(true);
        });

        it('is false for an action class that does not declare it', () => {
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: TestAction });

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Calculate Expression' }))).toBe(false);
        });

        it('is false when no class is registered for the action', () => {
            mockClassFactory.GetRegistration.mockReturnValue(null);

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Unregistered' }))).toBe(false);
        });

        it('is false for a Runtime action, which has no class', () => {
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: SelfAuthorizingAction });

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Create Entity', Type: 'Runtime' }))).toBe(false);
        });

        it('looks the class up by DriverClass, falling back to the action name, as RunAction does', () => {
            mockClassFactory.GetRegistration.mockReturnValue(null);

            engine.ActionAuthorizesCaller(action({ Name: 'Calculate Expression', DriverClass: '__CalculateExpression' }));
            engine.ActionAuthorizesCaller(action({ Name: 'Create Entity' }));

            expect(mockClassFactory.GetRegistration).toHaveBeenNthCalledWith(1, BaseAction, '__CalculateExpression');
            expect(mockClassFactory.GetRegistration).toHaveBeenNthCalledWith(2, BaseAction, 'Create Entity');
        });

        it('is false for an override of a marked action that does not declare the marker itself', () => {
            class UnmarkedOverride extends SelfAuthorizingAction {}
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: UnmarkedOverride });

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Create Entity' }))).toBe(false);
        });

        it('is true for an override that declares the marker itself', () => {
            class MarkedOverride extends SelfAuthorizingAction {
                public static readonly AuthorizesCaller = true;
            }
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: MarkedOverride });

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Create Entity' }))).toBe(true);
        });

        it('is not switched on for unmarked actions when BaseAction.AuthorizesCaller is changed at run time', () => {
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: TestAction });
            Reflect.set(BaseAction, 'AuthorizesCaller', true);
            try {
                expect(engine.ActionAuthorizesCaller(action({ Name: 'Calculate Expression' }))).toBe(false);
            } finally {
                Reflect.set(BaseAction, 'AuthorizesCaller', false);
            }
        });

        it('is true for a marked class built on another loaded copy of BaseAction', () => {
            // ClassFactory matches base classes by name, so it also returns classes that extend a second copy of this package
            class SecondCopyBaseAction {}
            class SecondCopyMarkedAction extends SecondCopyBaseAction {
                public static readonly AuthorizesCaller = true;
            }
            mockClassFactory.GetRegistration.mockReturnValue({ SubClass: SecondCopyMarkedAction });

            expect(engine.ActionAuthorizesCaller(action({ Name: 'Create Entity' }))).toBe(true);
        });
    });

    // ========================================================================
    // The host's checks for SQL a caller wrote
    // ========================================================================
    describe('AdhocSQLAuthorizer', () => {
        const authorizer = { Authorize: vi.fn().mockReturnValue(null), ClampTimeoutSeconds: vi.fn().mockReturnValue(30) };

        it('is null until the host registers one', () => {
            expect(engine.AdhocSQLAuthorizer).toBeNull();
        });

        it('returns the authorizer the host registered', () => {
            engine.SetAdhocSQLAuthorizer(authorizer);

            expect(engine.AdhocSQLAuthorizer).toBe(authorizer);
        });

        it('keeps the first authorizer: a second registration throws and changes nothing', () => {
            const replacement = { Authorize: vi.fn().mockReturnValue(null), ClampTimeoutSeconds: vi.fn().mockReturnValue(600) };
            engine.SetAdhocSQLAuthorizer(authorizer);

            expect(() => engine.SetAdhocSQLAuthorizer(replacement)).toThrow(/already registered/i);
            expect(engine.AdhocSQLAuthorizer).toBe(authorizer);
        });
    });

    // ========================================================================
    // The host's read-only provider, for actions that run caller-supplied SQL
    // ========================================================================
    describe('GetReadOnlyProvider', () => {
        const readOnlyProvider = { RunQuery: vi.fn(), RunQueries: vi.fn(), RunQueriesWithCacheCheck: vi.fn(), Config: vi.fn() };

        it('resolves null until the host registers a factory', async () => {
            expect(await engine.GetReadOnlyProvider()).toBeNull();
        });

        it('opens a provider through the registered factory on every call', async () => {
            const factory = vi.fn().mockResolvedValue(readOnlyProvider);
            engine.SetReadOnlyProviderFactory(factory);

            expect(await engine.GetReadOnlyProvider()).toBe(readOnlyProvider);
            expect(await engine.GetReadOnlyProvider()).toBe(readOnlyProvider);
            expect(factory).toHaveBeenCalledTimes(2);
        });

        it('resolves null when the host has no read-only login', async () => {
            engine.SetReadOnlyProviderFactory(vi.fn().mockResolvedValue(null));

            expect(await engine.GetReadOnlyProvider()).toBeNull();
        });

        it('keeps the first factory: a second registration throws and changes nothing', async () => {
            engine.SetReadOnlyProviderFactory(vi.fn().mockResolvedValue(readOnlyProvider));

            expect(() => engine.SetReadOnlyProviderFactory(vi.fn().mockResolvedValue(null))).toThrow(/already registered/i);
            expect(await engine.GetReadOnlyProvider()).toBe(readOnlyProvider);
        });
    });

    // ========================================================================
    // Universal MaxExecutionTimeMS + AbortSignal (Phase 1b)
    // ========================================================================
    describe('RunActionWithTimeout', () => {
        // Stand-up helpers: bypass validation/filter plumbing so tests only
        // exercise the timeout wrapper.
        beforeEach(() => {
            vi.spyOn(engine as never, 'ValidateInputs' as never).mockResolvedValue(true as never);
            vi.spyOn(engine as never, 'RunFilters' as never).mockResolvedValue(true as never);
        });

        function buildParams(
            overrides: Partial<{ MaxExecutionTimeMS: number | null; AbortSignal: AbortSignal; Name: string }> = {}
        ) {
            return {
                Action: {
                    ID: 'action-1',
                    Name: overrides.Name ?? 'Slow Test Action',
                    DriverClass: 'TestDriver',
                    Status: 'Active',
                    MaxExecutionTimeMS: overrides.MaxExecutionTimeMS ?? null
                },
                ContextUser: { ID: 'user-1', Name: 'Test' },
                Filters: [],
                Params: [],
                SkipActionLog: true,
                AbortSignal: overrides.AbortSignal
            };
        }

        it('propagates params.AbortSignal to InternalRunAction', async () => {
            let observedSignal: AbortSignal | undefined;
            const internalSpy = vi
                .spyOn(engine as never, 'InternalRunAction' as never)
                .mockImplementation(async (passedParams: never) => {
                    observedSignal = (passedParams as { AbortSignal?: AbortSignal }).AbortSignal;
                    return {
                        Success: true,
                        Message: 'ok',
                        LogEntry: null,
                        Params: [],
                        RunParams: passedParams
                    } as never;
                });

            const params = buildParams();
            await engine.RunAction(params as unknown as Record<string, Function>);

            expect(internalSpy).toHaveBeenCalledTimes(1);
            expect(observedSignal).toBeInstanceOf(AbortSignal);
            expect(observedSignal?.aborted).toBe(false);
        });

        it('returns Success=false and a timeout message when MaxExecutionTimeMS fires first', async () => {
            // InternalRunAction sleeps far longer than the timeout — the wrapper
            // should race ahead and return a TIMEOUT-style result.
            vi.spyOn(engine as never, 'InternalRunAction' as never).mockImplementation(
                () =>
                    new Promise((resolve) => {
                        setTimeout(() => {
                            resolve({ Success: true, Message: 'late', LogEntry: null, Params: [], RunParams: null } as never);
                        }, 500);
                    })
            );

            const params = buildParams({ MaxExecutionTimeMS: 50, Name: 'Times Out' });
            const result = await engine.RunAction(params as unknown as Record<string, Function>);

            expect(result.Success).toBe(false);
            expect(result.Message).toMatch(/MaxExecutionTimeMS \(50ms\)/);
            expect(result.Message).toContain('Times Out');
            expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
        });

        it('returns Success=false with the upstream reason when the caller aborts via params.AbortSignal', async () => {
            const upstream = new AbortController();
            vi.spyOn(engine as never, 'InternalRunAction' as never).mockImplementation(
                () =>
                    new Promise((resolve) => {
                        setTimeout(() => {
                            resolve({ Success: true, Message: 'late', LogEntry: null, Params: [], RunParams: null } as never);
                        }, 500);
                    })
            );

            const params = buildParams({ AbortSignal: upstream.signal });
            // Fire the upstream abort shortly after the call starts.
            setTimeout(() => upstream.abort('user-initiated cancel'), 20);
            const result = await engine.RunAction(params as unknown as Record<string, Function>);

            expect(result.Success).toBe(false);
            expect(result.Message).toBe('user-initiated cancel');
            expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        });

        it('does not corrupt caller-visible params after the run', async () => {
            vi.spyOn(engine as never, 'InternalRunAction' as never).mockResolvedValue({
                Success: true,
                Message: 'ok',
                LogEntry: null,
                Params: [],
                RunParams: null
            } as never);

            const upstream = new AbortController();
            const params = buildParams({ AbortSignal: upstream.signal });
            await engine.RunAction(params as unknown as Record<string, Function>);

            // The wrapper should have restored the original AbortSignal (or undefined)
            // on `params` so callers don't see our internal merged signal leaked.
            expect(params.AbortSignal).toBe(upstream.signal);
        });
    });
});

describe('ActionEngineServer.RunRuntimeAction: the bridge context carries the calling run', () => {
    it("passes the run's RunScope and Audience to the bridge builder", async () => {
        const engine = new ActionEngineServer();
        const seen: Array<{ runScope?: unknown; audience?: unknown }> = [];
        mockClassFactory.CreateInstance.mockReturnValue({
            BuildHandlers: (ctx: { runScope?: unknown; audience?: unknown }) => {
                seen.push(ctx);
                throw new Error('stop after BuildHandlers');
            },
            GetPreamble: () => '',
        });
        const runScope = { PrimaryScopeEntityName: 'Tenants', PrimaryScopeRecordID: 'tenant-1', SecondaryScopes: null };
        const audience = { Readers: [{ ID: 'reader-1' }] };
        const params = {
            Action: {
                ID: 'runtime-1',
                Name: 'Runtime Action',
                Type: 'Runtime',
                Code: 'return 1;',
                RuntimeActionConfigurationObject: { permissions: { allowedActions: [], allowedAgents: [], allowedEntities: [] } },
            },
            ContextUser: { ID: 'user-1' },
            Params: [],
            Filters: [],
            RunScope: runScope,
            Audience: audience,
        } as unknown as RunActionParams;

        const runtime = engine as unknown as { RunRuntimeAction(p: RunActionParams): Promise<unknown> };
        await runtime.RunRuntimeAction(params).catch(() => undefined);

        expect(seen).toHaveLength(1);
        expect(seen[0].runScope).toBe(runScope);
        expect(seen[0].audience).toBe(audience);
    });

    it('sets trustAllowedActionsAsNested only for stored, active, approved Runtime actions', async () => {
        const engine = new ActionEngineServer();
        const seen: Array<{ trustAllowedActionsAsNested?: boolean }> = [];
        mockClassFactory.CreateInstance.mockReturnValue({
            BuildHandlers: (ctx: { trustAllowedActionsAsNested?: boolean }) => {
                seen.push(ctx);
                throw new Error('stop after BuildHandlers');
            },
            GetPreamble: () => '',
        });
        const runtime = engine as unknown as { RunRuntimeAction(p: RunActionParams): Promise<unknown> };
        const runWith = (actionOverrides: Record<string, unknown>) =>
            runtime.RunRuntimeAction({
                Action: {
                    ID: 'runtime-1',
                    Name: 'Runtime Action',
                    Type: 'Runtime',
                    Status: 'Active',
                    CodeApprovalStatus: 'Approved',
                    IsSaved: true,
                    Code: 'return 1;',
                    RuntimeActionConfigurationObject: { permissions: { allowedActions: [], allowedAgents: [], allowedEntities: [] } },
                    ...actionOverrides,
                },
                ContextUser: { ID: 'user-1' },
                Params: [],
                Filters: [],
            } as unknown as RunActionParams).catch(() => undefined);

        await runWith({});
        await runWith({ IsSaved: false });
        await runWith({ CodeApprovalStatus: 'Pending' });
        await runWith({ Status: 'Disabled' });

        expect(seen.map((c) => c.trustAllowedActionsAsNested)).toEqual([true, false, false, false]);
    });
});

describe('ActionEngineServer.Config system-user preservation', () => {
    it('does not downgrade ContextUser to a restricted UI caller once ActionEngineBase resolved the system user', async () => {
        const engine = ActionEngineServer.Instance;
        const base = ActionEngineBase.Instance;
        const systemUser = { ID: 'sys-0001', Name: 'System', Type: 'Owner' } as unknown as UserInfo;
        const uiUser = { ID: 'ui-0002', Name: 'Sarah Connor', Type: 'User' } as unknown as UserInfo;
        const origConfig = base.Config;
        const origBaseUser = base.ContextUser;
        const origEngineUser = engine.ContextUser;

        try {
            // Simulate BaseEngine.ResolveContextUser() locking base.ContextUser to the system user
            // even when a subsequent Config(false, uiUser) arrives for a non-Owner UI caller.
            (base as { ContextUser: UserInfo }).ContextUser = systemUser;
            base.Config = vi.fn().mockResolvedValue(undefined);

            await engine.Config(false, systemUser);
            expect(engine.ContextUser).toBe(systemUser);

            await engine.Config(false, uiUser);
            expect(engine.ContextUser).toBe(systemUser);
        } finally {
            base.Config = origConfig;
            (base as { ContextUser: UserInfo }).ContextUser = origBaseUser;
            engine.ContextUser = origEngineUser;
        }
    });
});


describe('class action objective progress', () => {
    const hour = 60 * 60 * 1000;
    class Probe extends BaseAction {
        public Finish!: () => void;
        public Pin!: (duration: number) => void;
        public Fail!: (error: Error) => void;
        public Report(params: RunActionParams, key: string) {
            return this.ReportObjectiveProgress(params, key);
        }
        protected async InternalRunAction() {
            void new Promise<number>(resolve => { this.Pin = resolve; }).then(async duration => {
                await RunWithObjectiveProgressPolicy({ InactivityTimeoutMs: duration }, async () => {});
                await RunWithObjectiveProgressPolicy({ InactivityTimeoutMs: duration * 2 }, async () => {});
            });
            await new Promise<void>((resolve, reject) => {
                this.Finish = resolve;
                this.Fail = reject;
            });
            return { Success: true, ResultCode: 'SUCCESS', Message: 'finished' };
        }
    }
    class Harness extends ActionEngineServer {
        public readonly action = new Probe();
        public Start(params: RunActionParams) { return this.RunActionWithTimeout(params); }
        protected override GetOrCreateActionInstance() { return this.action; }
        protected override async InternalRunAction(params: RunActionParams) {
            const result = await this.RunClassBasedAction(params);
            return { ...result, RunParams: params, Params: params.Params, LogEntry: null };
        }
    }
    const id = '7e84ba35-4793-418b-93f2-b65064358596';
    const ordinary = '7e84ba35-4793-418b-93f2-b65064358597';
    function launch(duration: number | null = null, signal?: AbortSignal, actionID = id, type = 'Custom') {
        const engine = new Harness();
        const params = Object.assign(new RunActionParams(), {
            Action: { ID: actionID, Type: type, Name: 'Probe', MaxExecutionTimeMS: duration },
            AbortSignal: signal, SkipActionLog: true, Params: []
        });
        const result = engine.Start(params);
        return { result, params, action: engine.action };
    }

    beforeEach(() => {
        vi.useFakeTimers();
        RegisterObjectiveProgressAction(id, { InactivityTimeoutMs: 2 * hour });
    });
    afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

    it('keeps the default two-hour limit without proof', async () => {
        const { action, params, result } = launch(null, undefined, ordinary);
        expect(action.Report(params, 'unauthorized')).toBe(false);
        await vi.advanceTimersByTimeAsync(2 * hour);
        expect((await result).ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
    });
    it('refuses a runtime action and isolates policy overrides across scopes', async () => {
        const runtime = launch(null, undefined, id, 'Runtime');
        expect(runtime.action.Report(runtime.params, 'untrusted')).toBe(false);
        const scoped = RunWithObjectiveProgressPolicy({ InactivityTimeoutMs: 4 * hour }, async () => launch().result);
        await vi.advanceTimersByTimeAsync(2 * hour);
        expect((await runtime.result).Message).toContain('default action timeout');
        await vi.advanceTimersByTimeAsync(2 * hour);
        expect((await scoped).Message).toContain('inactivity window (' + (4 * hour) + 'ms)');
    });
    it('renews a suspended outer run only on new proof and expires on a hung action', async () => {
        const outer = new AbortController();
        await RunWithObjectiveProgressGuard({ InactivityTimeoutMs: hour }, outer, async () => {
            const a = launch(null, outer.signal);
            await vi.advanceTimersByTimeAsync(hour / 2);
            expect(a.action.Report(a.params, 'receipt')).toBe(true);
            a.action.Finish();
            await a.result;
            const b = launch(null, outer.signal);
            await vi.advanceTimersByTimeAsync(hour / 2);
            expect(outer.signal.aborted).toBe(false);
            expect(b.action.Report(b.params, 'receipt')).toBe(true);
            await vi.advanceTimersByTimeAsync(hour / 2);
            expect(outer.signal.aborted).toBe(true);
            expect((await b.result).ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
            b.action.Finish();
            expect(b.action.Report(b.params, 'ignored')).toBe(false);
        });
        expect(vi.getTimerCount()).toBe(0);
    });
    it('binds the durable worker policy once without resetting the original start time', async () => {
        const a = launch();
        await vi.advanceTimersByTimeAsync(hour);
        a.action.Pin(3 * hour);
        await vi.advanceTimersByTimeAsync(2 * hour);
        expect((await a.result).Message).toContain('inactivity window (' + (3 * hour) + 'ms)');
    });
    it('revokes the scope for detached callbacks on return', async () => {
        let observed: number | undefined = 1;
        await RunWithObjectiveProgressPolicy({ InactivityTimeoutMs: hour }, async () => {
            setTimeout(() => { observed = GetCurrentObjectiveProgressPolicy()?.InactivityTimeoutMs; }, 10);
        });
        await vi.advanceTimersByTimeAsync(10);
        expect(observed).toBeUndefined();
    });
    it('renews past 72 hours on distinct completed work, then cleans up', async () => {
        const { action, params, result } = launch();
        for (let i = 0; i < 74; i++) {
            await vi.advanceTimersByTimeAsync(hour);
            expect(action.Report(params, 'slice-' + i)).toBe(true);
        }
        action.Finish();
        expect((await result).Success).toBe(true);
        expect(action.Report(params, 'after')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });
    it('rejects duplicate, blank and cross-invocation reports', async () => {
        const a = launch();
        const b = launch();
        await vi.advanceTimersByTimeAsync(hour);
        expect(a.action.Report(b.params, 'receipt')).toBe(false);
        expect(a.action.Report(a.params, 'receipt')).toBe(true);
        await vi.advanceTimersByTimeAsync(hour);
        expect((await b.result).ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
        expect(b.action.Report(b.params, 'late')).toBe(false);
        expect(a.action.Report(a.params, ' receipt ')).toBe(false);
        expect(a.action.Report(a.params, '  ')).toBe(false);
        await vi.advanceTimersByTimeAsync(hour);
        expect((await a.result).ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
    });
    it('declines a late report before the delayed event loop has fired the timer', async () => {
        const { action, params, result } = launch();
        vi.spyOn(performance, 'now').mockReturnValue(3 * hour);
        expect(action.Report(params, 'late')).toBe(false);
        await vi.advanceTimersByTimeAsync(2 * hour);
        expect((await result).ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
    });
    it('never extends explicit deadlines even when equal to the default', async () => {
        const { action, params, result } = launch(2 * hour);
        await vi.advanceTimersByTimeAsync(hour);
        expect(action.Report(params, 'receipt')).toBe(false);
        await vi.advanceTimersByTimeAsync(hour);
        expect((await result).ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
    });
    it('respects cancellation before dispatch and mid-run and restores the caller signal', async () => {
        const upstream = new AbortController();
        const a = launch(null, upstream.signal);
        upstream.abort('cancelled');
        expect(a.action.Report(a.params, 'late')).toBe(false);
        expect((await a.result).ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        expect(a.params.AbortSignal).toBe(upstream.signal);
        const b = launch(null, upstream.signal);
        expect((await b.result).ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        expect(b.action.Finish).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });
    it('cleans up on an exception', async () => {
        const { action, params, result } = launch();
        action.Fail(new Error('stop'));
        await expect(result).rejects.toThrow('stop');
        expect(action.Report(params, 'late')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });
});
