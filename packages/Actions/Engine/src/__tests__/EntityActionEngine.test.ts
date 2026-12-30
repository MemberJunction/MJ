import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MJLruCache } from '@memberjunction/global';

// Mock MJGlobal
const { mockClassFactory } = vi.hoisted(() => ({
    mockClassFactory: {
        CreateInstance: vi.fn(),
        GetAllRegistrations: vi.fn().mockReturnValue([]),
    },
}));
vi.mock('@memberjunction/global', async (importOriginal) => ({
    // Real MJLruCache — EntityActionInvocationTypes' script cache (and its caching tests) need the real one.
    MJLruCache: (await importOriginal<typeof import('@memberjunction/global')>()).MJLruCache,
    MJGlobal: {
        Instance: {
            ClassFactory: mockClassFactory,
        },
    },
    RegisterClass: () => (target: Function) => target,
    // No-op decorator factory — some classes in the ActionEngine module graph declare
    // `@RequiresSubclass()`; the mock must expose it or module init throws on the missing export.
    RequiresSubclass: () => (target: Function) => target,
    SafeJSONParse: vi.fn((str: string) => {
        try { return JSON.parse(str); } catch { return null; }
    }),
    // Case-insensitive UUID equality used by
    // EntityActionInvocation*.MapParams to correlate params by ID.
    UUIDsEqual: (a: unknown, b: unknown): boolean =>
        typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(),
    NormalizeUUID: (value: unknown): string =>
        typeof value === 'string' ? value.toLowerCase() : String(value),
    EscapeSQLString: (s: string) => s.replace(/'/g, "''"),
    // EntityActionEngineServer now composes the base via BaseSingleton instead of extending it.
    BaseSingleton: class BaseSingletonMock<T> {
        protected constructor() {}
        protected static getInstance<U>(this: new () => U): U {
            return new this();
        }
    },
    // Bounded LRU cache backing EntityActionInvocation*._scriptCache (field initializer
    // runs in the constructor, so the mock MUST export it or every invocation construct throws).
    // Map-backed with PascalCase methods to match the real MJLruCache API the source calls.
    MJLruCache: class MJLruCacheMock<K, V> {
        private store = new Map<K, V>();
        constructor(_opts?: unknown) {}
        Get(key: K): V | undefined { return this.store.get(key); }
        Set(key: K, value: V): void { this.store.set(key, value); }
        Has(key: K): boolean { return this.store.has(key); }
        Delete(key: K): boolean { return this.store.delete(key); }
        Clear(): void { this.store.clear(); }
    },
}));

// Mock @memberjunction/core
vi.mock('@memberjunction/core', () => ({
    BaseEntity: class {},
    Metadata: vi.fn(),
    RunView: vi.fn(),
    LogError: vi.fn(),
    BaseEngine: class {
        static getInstance() { return new this(); }
        protected ContextUser = { ID: 'test-user' };
        protected Loaded = true;
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;
    },
    UserInfo: class {},
    BaseEnginePropertyConfig: class {},
    CodeNameFromString: (s: string) => s.replace(/\s/g, '_'),
    IMetadataProvider: class {},
    WellKnownUserSource: {
        Instance: {
            IsSystemUser: () => false,
            GetSystemUser: async () => undefined,
        },
    },
}));

// Mock @memberjunction/core-entities
vi.mock('@memberjunction/core-entities', () => ({
    MJActionParamEntity: class { ID = ''; Name = ''; ValueType = ''; Value = ''; Type = ''; ActionID = ''; },
    MJEntityActionParamEntity: class { ActionParamID = ''; ValueType = ''; Value = ''; EntityActionID = ''; },
    MJActionResultCodeEntity: class {},
    MJActionExecutionLogEntity: class {},
    MJActionFilterEntity: class {},
    MJActionCategoryEntity: class {},
    MJActionEntity: class {},
    MJActionLibraryEntity: class {},
    MJEntityActionFilterEntity: class {},
    MJEntityActionInvocationEntity: class {},
    MJEntityActionInvocationTypeEntity: class {},
    MJEntityActionEntity: class {},
}));

// Mock @memberjunction/actions-base
vi.mock('@memberjunction/actions-base', () => ({
    ActionEngineBase: class {
        static get Instance() { return new this(); }
        static getInstance() { return new this(); }
        get Actions() { return []; }
        get ActionParams() { return []; }
        get ActionResultCodes() { return []; }
        get ActionFilters() { return []; }
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;
    },
    EntityActionEngineBase: class {
        static get Instance() { return new this(); }
        static getInstance() { return new this(); }
        get EntityActions() { return []; }
        get Filters() { return []; }
        get Invocations() { return []; }
        get Params() { return []; }
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;
    },
    MJActionEntityExtended: class { ID = ''; Name = ''; DriverClass = ''; Params = []; },
    MJEntityActionEntityExtended: class { ID = ''; ActionID = ''; Filters = []; Params = []; },
    ActionParam: class { Name = ''; Value: unknown = null; Type = 'Input'; },
    ActionResult: class {},
    ActionResultSimple: class { Success = false; ResultCode = ''; Message = ''; },
    RunActionParams: class {},
    EntityActionInvocationParams: class {},
    EntityActionResult: class {},
    IsOwner: (u: { Type?: string }) => u?.Type?.trim().toLowerCase() === 'owner',
    EvaluateActionRunAuthorization: () => ({ Allowed: true, Reason: 'mocked' }),
}));

// Mock ActionEngineServer (from own package)
vi.mock('../generic/ActionEngine', () => ({
    ActionEngineServer: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Actions: [],
            ActionFilters: [],
            ActionAuthorizesCaller: vi.fn().mockReturnValue(false),
            RunAction: vi.fn().mockResolvedValue({
                Success: true,
                Message: 'OK',
                RunParams: {},
                LogEntry: null,
            }),
        },
    },
}));

import { EntityActionEngineServer } from '../entity-actions/EntityActionEngine';
import {
    EntityActionInvocationBase,
    EntityActionInvocationSingleRecord,
    EntityActionInvocationMultipleRecords,
    EntityActionInvocationValidate,
} from '../entity-actions/EntityActionInvocationTypes';

describe('EntityActionEngineServer', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('RunEntityAction', () => {
        it('should throw when EntityAction is not provided', async () => {
            const engine = new EntityActionEngineServer();
            const params = { EntityAction: null, InvocationType: { Name: 'Read' } };

            await expect(engine.RunEntityAction(params as unknown as Record<string, Function>)).rejects.toThrow('EntityAction is required');
        });

        it('should throw when InvocationType is not provided', async () => {
            const engine = new EntityActionEngineServer();
            const params = { EntityAction: { ID: 'ea-1' }, InvocationType: null };

            await expect(engine.RunEntityAction(params as unknown as Record<string, Function>)).rejects.toThrow('Invalid invocation type');
        });

        it('should throw when ClassFactory fails to create invocation instance', async () => {
            mockClassFactory.CreateInstance.mockReturnValue(null);

            const engine = new EntityActionEngineServer();
            const params = {
                EntityAction: { ID: 'ea-1' },
                InvocationType: { Name: 'Read' },
            };

            await expect(engine.RunEntityAction(params as unknown as Record<string, Function>)).rejects.toThrow('Error creating instance');
        });

        it('should invoke action on the created instance', async () => {
            const mockInvocation = {
                InvokeAction: vi.fn().mockResolvedValue({ Success: true, Message: 'OK' }),
            };
            mockClassFactory.CreateInstance.mockReturnValue(mockInvocation);

            const engine = new EntityActionEngineServer();
            const params = {
                EntityAction: { ID: 'ea-1' },
                InvocationType: { Name: 'SingleRecord' },
                ContextUser: { ID: 'owner-1', Type: 'Owner' },
            };

            const result = await engine.RunEntityAction(params as unknown as Record<string, Function>);

            expect(mockInvocation.InvokeAction).toHaveBeenCalledWith(params);
            expect(result.Success).toBe(true);
        });

        // Round 16 memory-leak fix: RunEntityAction() previously asked ClassFactory.CreateInstance for
        // a brand-new EntityActionInvocationBase instance on EVERY dispatch, discarding it immediately —
        // so an invocation type's own bounded cache (e.g. the Script type's _scriptCache) was rebuilt
        // from empty and thrown away before a second lookup could ever hit it. Fixed by caching the
        // instance keyed by InvocationType.Name, mirroring CommunicationEngine._providerInstanceCache.
        describe('invocation instance caching (Round 16 leak fix)', () => {
            it('reuses the same invocation instance across repeated calls with the same InvocationType.Name', async () => {
                const mockInvocation = {
                    InvokeAction: vi.fn().mockResolvedValue({ Success: true, Message: 'OK' }),
                };
                mockClassFactory.CreateInstance.mockReturnValue(mockInvocation);

                const engine = new EntityActionEngineServer();
                const ownerUser = { ID: 'owner-1', Type: 'Owner' };
                const params1 = { EntityAction: { ID: 'ea-1' }, InvocationType: { Name: 'SingleRecord' }, ContextUser: ownerUser };
                const params2 = { EntityAction: { ID: 'ea-2' }, InvocationType: { Name: 'SingleRecord' }, ContextUser: ownerUser };

                await engine.RunEntityAction(params1 as unknown as Record<string, Function>);
                await engine.RunEntityAction(params2 as unknown as Record<string, Function>);

                // Only the FIRST call asked ClassFactory for a new instance — the second reused the cache.
                expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(1);
                expect(mockInvocation.InvokeAction).toHaveBeenCalledTimes(2);
                expect(mockInvocation.InvokeAction).toHaveBeenNthCalledWith(1, params1);
                expect(mockInvocation.InvokeAction).toHaveBeenNthCalledWith(2, params2);
            });

            it('caches distinct instances per distinct InvocationType.Name', async () => {
                const singleRecordInvocation = { InvokeAction: vi.fn().mockResolvedValue({ Success: true }) };
                const listInvocation = { InvokeAction: vi.fn().mockResolvedValue({ Success: true }) };
                mockClassFactory.CreateInstance.mockImplementation((_base: unknown, name: string) =>
                    name === 'SingleRecord' ? singleRecordInvocation : listInvocation
                );

                const engine = new EntityActionEngineServer();
                const ownerUser = { ID: 'owner-1', Type: 'Owner' };
                await engine.RunEntityAction({ EntityAction: { ID: 'ea-1' }, InvocationType: { Name: 'SingleRecord' }, ContextUser: ownerUser } as unknown as Record<string, Function>);
                await engine.RunEntityAction({ EntityAction: { ID: 'ea-2' }, InvocationType: { Name: 'MultipleRecords' }, ContextUser: ownerUser } as unknown as Record<string, Function>);
                await engine.RunEntityAction({ EntityAction: { ID: 'ea-3' }, InvocationType: { Name: 'SingleRecord' }, ContextUser: ownerUser } as unknown as Record<string, Function>);

                expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(2); // one per distinct name
                expect(singleRecordInvocation.InvokeAction).toHaveBeenCalledTimes(2);
                expect(listInvocation.InvokeAction).toHaveBeenCalledTimes(1);
            });

            it('does not poison the cache when ClassFactory fails to create an instance', async () => {
                mockClassFactory.CreateInstance.mockReturnValueOnce(null);
                const engine = new EntityActionEngineServer();
                const params = { EntityAction: { ID: 'ea-1' }, InvocationType: { Name: 'SingleRecord' }, ContextUser: { ID: 'owner-1', Type: 'Owner' } };

                await expect(engine.RunEntityAction(params as unknown as Record<string, Function>)).rejects.toThrow('Error creating instance');

                // A retry after the failure asks ClassFactory again rather than being stuck on a cached failure.
                const mockInvocation = { InvokeAction: vi.fn().mockResolvedValue({ Success: true }) };
                mockClassFactory.CreateInstance.mockReturnValueOnce(mockInvocation);
                const result = await engine.RunEntityAction(params as unknown as Record<string, Function>);

                expect(mockClassFactory.CreateInstance).toHaveBeenCalledTimes(2);
                expect(result.Success).toBe(true);
            });
        });
    });
});

describe('EntityActionInvocationBase', () => {
    describe('FindActionParam', () => {
        it('should find param by valueType (case insensitive)', () => {
            // We need a concrete class that doesn't use the abstract method
            const invocation = new EntityActionInvocationSingleRecord();

            const params = [
                { ValueType: ' Scalar ', Name: 'p1', ID: '1' },
                { ValueType: 'Simple Object', Name: 'p2', ID: '2' },
                { ValueType: 'BaseEntity Sub-Class', Name: 'p3', ID: '3' },
            ];

            const result = invocation.FindActionParam(params as never, 'Scalar');
            expect(result).toBeDefined();
            expect((result as Record<string, unknown>).Name).toBe('p1');
        });

        it('should return undefined when no match found', () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const params = [{ ValueType: 'Scalar', Name: 'p1', ID: '1' }];

            const result = invocation.FindActionParam(params as never, 'Other');
            expect(result).toBeUndefined();
        });
    });

    describe('MapActionResultToEntityActionResult', () => {
        it('should map fields correctly', () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const actionResult = {
                Success: true,
                Message: 'Done',
                RunParams: { Action: { Name: 'Test' } },
                LogEntry: { ID: 'log-1' },
            };

            const result = invocation.MapActionResultToEntityActionResult(actionResult as unknown as Record<string, Function>);

            expect(result.Success).toBe(true);
            expect(result.Message).toBe('Done');
            expect(result.RunParams).toBe(actionResult.RunParams);
            expect(result.LogEntry).toBe(actionResult.LogEntry);
        });
    });

    describe('MapParams', () => {
        it('should handle Static valueType with JSON', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const params = [{ ID: 'p1', Name: 'param1', Type: 'Input' }];
            const entityActionParams = [
                { ActionParamID: 'p1', ValueType: 'Static', Value: '{"key":"val"}' },
            ];

            const result = await invocation.MapParams(params as never, entityActionParams as never, {} as unknown as Record<string, Function>);

            expect(result).toHaveLength(1);
            expect(result[0].Name).toBe('param1');
            expect(result[0].Value).toEqual({ key: 'val' });
        });

        it('should handle Static valueType with non-JSON string', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const params = [{ ID: 'p1', Name: 'param1', Type: 'Input' }];
            const entityActionParams = [
                { ActionParamID: 'p1', ValueType: 'Static', Value: 'plain-string' },
            ];

            const result = await invocation.MapParams(params as never, entityActionParams as never, {} as unknown as Record<string, Function>);

            expect(result[0].Value).toBe('plain-string');
        });

        it('should handle Entity Object valueType', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const entityObject = { ID: 'entity-1', Name: 'MJTestEntity' };

            const params = [{ ID: 'p1', Name: 'entity', Type: 'Input' }];
            const entityActionParams = [
                { ActionParamID: 'p1', ValueType: 'Entity Object', Value: '' },
            ];

            const result = await invocation.MapParams(params as never, entityActionParams as never, entityObject as unknown as Record<string, Function>);

            expect(result[0].Value).toBe(entityObject);
        });

        it('should handle Entity Field valueType', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const entityObject = { ID: 'entity-1', Name: 'MJTestEntity', Status: 'Active' };

            const params = [{ ID: 'p1', Name: 'status', Type: 'Input' }];
            const entityActionParams = [
                { ActionParamID: 'p1', ValueType: 'Entity Field', Value: 'Status' },
            ];

            const result = await invocation.MapParams(params as never, entityActionParams as never, entityObject as unknown as Record<string, Function>);

            expect(result[0].Value).toBe('Active');
        });

        it('should handle Script valueType', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            // Override SafeEvalScript to avoid actual eval
            vi.spyOn(invocation, 'SafeEvalScript').mockResolvedValue('script-result');

            const params = [{ ID: 'p1', Name: 'computed', Type: 'Input' }];
            const entityActionParams = [
                { ActionParamID: 'p1', ValueType: 'Script', Value: 'return 42', ID: 'eap-1' },
            ];

            const result = await invocation.MapParams(params as never, entityActionParams as never, {} as unknown as Record<string, Function>);

            expect(result[0].Value).toBe('script-result');
        });
    });

    describe('SafeEvalScript', () => {
        it('should execute simple scripts and return result', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const result = await invocation.SafeEvalScript(
                'test-1',
                'EntityActionContext.result = 42;',
                {} as never
            );

            expect(result).toBe(42);
        });

        it('should return null on script error', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const result = await invocation.SafeEvalScript(
                'test-err',
                'throw new Error("boom");',
                {} as never
            );

            expect(result).toBeNull();
        });

        it('should reuse cached compilation when EntityActionID and scriptText are unchanged', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const cache = (invocation as unknown as { _scriptCache: MJLruCache<string, unknown> })['_scriptCache'];
            const setSpy = vi.spyOn(cache, 'Set');
            const script = 'EntityActionContext.result = EntityActionContext.entityObject.Val;';

            const first = await invocation.SafeEvalScript('cache-hit', script, { Val: 10 } as never);
            const second = await invocation.SafeEvalScript('cache-hit', script, { Val: 20 } as never);

            expect(first).toBe(10);
            expect(second).toBe(20);
            expect(setSpy).toHaveBeenCalledTimes(1);
        });

        it('should recompile when scriptText changes for the same EntityActionID', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const first = await invocation.SafeEvalScript('cache-edit', 'EntityActionContext.result = 1;', {} as never);
            const second = await invocation.SafeEvalScript('cache-edit', 'EntityActionContext.result = 2;', {} as never);
            const third = await invocation.SafeEvalScript('cache-edit', 'EntityActionContext.result = 3;', {} as never);

            expect(first).toBe(1);
            expect(second).toBe(2);
            expect(third).toBe(3);
        });

        it('should preserve explicit false return value instead of falling back to null', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const result = await invocation.SafeEvalScript('falsy-false', 'return false;', {} as never);

            expect(result).toBe(false);
        });

        it('should preserve explicit 0 return value', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const result = await invocation.SafeEvalScript('falsy-zero', 'return 0;', {} as never);

            expect(result).toBe(0);
        });

        it('should preserve explicit empty string return value', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const result = await invocation.SafeEvalScript('falsy-empty', 'return "";', {} as never);

            expect(result).toBe('');
        });

        it('should preserve EntityActionContext.result when script assigns false without returning', async () => {
            const invocation = new EntityActionInvocationSingleRecord();

            const result = await invocation.SafeEvalScript('falsy-ctx', 'EntityActionContext.result = false;', {} as never);

            expect(result).toBe(false);
        });

        it('should pass entity object via EntityActionContext', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const entity = { Name: 'MJTestEntity' };

            const result = await invocation.SafeEvalScript(
                'entity-test',
                'EntityActionContext.result = EntityActionContext.entityObject.Name;',
                entity as never
            );

            expect(result).toBe('MJTestEntity');
        });
    });
});

describe('EntityActionInvocationSingleRecord', () => {
    describe('ValidateParams', () => {
        it('should throw when EntityObject is null', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const params = { EntityObject: null };

            await expect(invocation.ValidateParams(params as unknown as Record<string, Function>)).rejects.toThrow(
                'EntityObject is required'
            );
        });

        it('should return true when EntityObject is present', async () => {
            const invocation = new EntityActionInvocationSingleRecord();
            const params = { EntityObject: { ID: 'e-1' } };

            const result = await invocation.ValidateParams(params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });
    });
});

describe('EntityActionInvocationMultipleRecords', () => {
    describe('ValidateParams', () => {
        it('should throw when InvocationType=List and no ListID', async () => {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                InvocationType: { Name: 'List' },
                ListID: null,
            };

            await expect(invocation.ValidateParams(params as unknown as Record<string, Function>)).rejects.toThrow(
                'ListID is required'
            );
        });

        it('should throw when InvocationType=View and no ViewID', async () => {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                InvocationType: { Name: 'View' },
                ViewID: null,
            };

            await expect(invocation.ValidateParams(params as unknown as Record<string, Function>)).rejects.toThrow(
                'ViewID is required'
            );
        });

        it('should throw for unsupported invocation types', async () => {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                InvocationType: { Name: 'Unknown' },
            };

            await expect(invocation.ValidateParams(params as unknown as Record<string, Function>)).rejects.toThrow(
                'only supports invocation types of List or View'
            );
        });

        it('should return true for List with valid ListID', async () => {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                InvocationType: { Name: 'List' },
                ListID: 'list-1',
            };

            const result = await invocation.ValidateParams(params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });

        it('should return true for View with valid ViewID', async () => {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                InvocationType: { Name: 'View' },
                ViewID: 'view-1',
            };

            const result = await invocation.ValidateParams(params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });

        it('should be case insensitive for invocation type name', async () => {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                InvocationType: { Name: '  LIST  ' },
                ListID: 'list-1',
            };

            const result = await invocation.ValidateParams(params as unknown as Record<string, Function>);
            expect(result).toBe(true);
        });
    });

    describe('GetRecordList', () => {
        it('should return an empty array for a non-View/List invocation type', async () => {
            // View/List resolution is covered in EntityActionGetRecordList.test.ts; here we confirm
            // the default fall-through for any other invocation type.
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = { InvocationType: { Name: 'SingleRecord' } } as unknown as Record<string, Function>;
            const result = await (invocation as unknown as Record<string, Function>)['GetRecordList'](params);
            expect(result).toEqual([]);
        });
    });
});

describe('EntityActionInvocationValidate', () => {
    it('should extend EntityActionInvocationSingleRecord', () => {
        const invocation = new EntityActionInvocationValidate();
        expect(invocation).toBeInstanceOf(EntityActionInvocationSingleRecord);
    });
});
