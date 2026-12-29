import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
    process.env.DB_HOST = process.env.DB_HOST || 'localhost';
    process.env.DB_DATABASE = process.env.DB_DATABASE || 'mj_unit_test';
    process.env.DB_USERNAME = process.env.DB_USERNAME || 'mj_unit_test_user';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'mj_unit_test_pw';
});

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, Subscription: noopDecorator,
        ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
        Args: noopDecorator, Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
        createUnionType: () => class {},
        AuthorizationError: class AuthorizationError extends Error {
            constructor(message?: string) {
                super(message);
                this.name = 'AuthorizationError';
            }
        },
        AuthenticationError: class AuthenticationError extends Error {
            constructor(message?: string) {
                super(message);
                this.name = 'AuthenticationError';
            }
        },
        Float: class {}, Int: class {}, ID: class {},
    };
});

vi.mock('../generated/generated.js', async () => {
    const { ResolverBase } = await import('../generic/ResolverBase.js');
    return {
        MJEntity_: class {},
        MJEntityResolverBase: ResolverBase,
    };
});

import {
    ClearAllDataHooks,
    ClearPreRunViewProtectedEntities,
    EntityInfo,
    EntityPermissionInfo,
    GetPreRunViewProtectedEntities,
    RegisterDataHook,
    RegisterPreRunViewProtectedEntity,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type DatabaseProviderBase,
    type RunViewParams,
} from '@memberjunction/core';
import { EntityResolver } from '../resolvers/EntityResolver.js';
import { EntityRecordNameResolver } from '../resolvers/EntityRecordNameResolver.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { BaseServerMiddleware } from '../middleware/BaseServerMiddleware.js';
import {
    ConfigureRecordDataBroadcast,
    MayBroadcastRecordData,
    ReadIsRowFiltered,
    ShapeCacheInvalidationEvent,
    type CacheInvalidationPayload,
} from '../generic/CacheInvalidationResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const ROLE_UI = 'role-ui-sec02';
const RECORD_ID = '11111111-1111-4111-8111-111111111111';

const USER = new UserInfo(null, {
    ID: 'user-ui-sec02',
    Name: 'Alice',
    Email: 'alice@tenant-a.example',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'user-ui-sec02', RoleID: ROLE_UI })],
});

function makeEntity(name = 'Content Items'): EntityInfo {
    return new EntityInfo({
        ID: 'ent-content-items',
        Name: name,
        SchemaName: 'dbo',
        BaseTable: 'ContentItem',
        BaseView: 'vwContentItems',
        TrackRecordChanges: false,
        Fields: [
            {
                ID: 'fld-id',
                EntityID: 'ent-content-items',
                Sequence: 1,
                Name: 'ID',
                Entity: name,
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'fld-title',
                EntityID: 'ent-content-items',
                Sequence: 2,
                Name: 'Title',
                Entity: name,
                Type: 'nvarchar',
                IsPrimaryKey: false,
            },
        ],
        Permissions: [
            new EntityPermissionInfo({
                EntityID: 'ent-content-items',
                RoleID: ROLE_UI,
                CanRead: true,
                CanUpdate: true,
                ReadRLSFilterID: null,
                UpdateRLSFilterID: null,
            }),
        ],
    });
}

class TestEntityResolver extends EntityResolver {
    public readonly ScopeChecks: Array<{ scopePath: string; resource: string }> = [];
    public RejectScopeCheck = false;

    protected override CheckUserReadPermissions(): void {
        // Bypass UserCache lookup in isolated unit tests
    }

    protected override async CheckAPIKeyScopeAuthorization(
        scopePath: string,
        resource: string,
        _userPayload: UserPayload
    ): Promise<void> {
        this.ScopeChecks.push({ scopePath, resource });
        if (this.RejectScopeCheck) {
            throw new Error(`API key lacks required scope '${scopePath}' on '${resource}'`);
        }
    }

    protected override GetUserFromPayload(userPayload: UserPayload): UserInfo {
        return userPayload.userRecord!;
    }

    protected override async MapFieldNamesToCodeNames(
        _entityName: string,
        dataObject: unknown
    ): Promise<unknown> {
        return dataObject;
    }
}

class TestResolverBase extends ResolverBase {
    public callMustLoadTruth(entityInfo: EntityInfo, oldValues: Array<{ Key: string; Value: unknown }>, user: UserInfo): boolean {
        return this.MustLoadTruthFromDatabase(entityInfo, { OldValues___: oldValues }, false, false, user);
    }
}

class TestMiddleware extends BaseServerMiddleware {
    get Label(): string { return 'test-mw'; }
}

describe('SEC-02: EntityResolver, BaseServerMiddleware.PreDelete, MustLoadTruthFromDatabase, and CacheInvalidation', () => {
    let savedPre: string[];

    beforeEach(() => {
        vi.restoreAllMocks();
        savedPre = Array.from(GetPreRunViewProtectedEntities());
        ClearPreRunViewProtectedEntities();
        ClearAllDataHooks();
    });

    afterEach(() => {
        ClearPreRunViewProtectedEntities();
        for (const name of savedPre) {
            RegisterPreRunViewProtectedEntity(name);
        }
        ClearAllDataHooks();
        ConfigureRecordDataBroadcast([]);
    });

    it('GetEntityRecord enforces CheckAPIKeyScopeAuthorization("entity:read", entity.Name, userPayload)', async () => {
        const entity = makeEntity();
        const executeSQL = vi.fn().mockResolvedValue([{ ID: RECORD_ID, Title: 'Secret' }]);
        const provider = {
            EntityByName: () => entity,
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: executeSQL,
        } as unknown as DatabaseProviderBase;

        const resolver = new TestEntityResolver();
        resolver.RejectScopeCheck = true;

        const ctx = {
            providers: [{ type: 'Read-Only', provider }],
            userPayload: { email: USER.Email, userRecord: USER, sessionId: 's1', apiKeyHash: 'hash-1' },
        } as unknown as AppContext;

        await expect(
            resolver.GetEntityRecord('Content Items', [{ FieldName: 'ID', Value: RECORD_ID }], ctx),
        ).rejects.toThrow(/API key lacks required scope 'entity:read' on 'Content Items'/);
        expect(resolver.ScopeChecks).toEqual([{ scopePath: 'entity:read', resource: 'Content Items' }]);
        expect(executeSQL).not.toHaveBeenCalled();
    });

    it('GetEntityRecord routes through RunView when PreRunView hooks are registered so hooks filter or deny access', async () => {
        const entity = makeEntity();
        const executeSQL = vi.fn();
        const runViewCalls: RunViewParams[] = [];
        const provider = {
            EntityByName: () => entity,
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: executeSQL,
            RunView: vi.fn(async (params: RunViewParams) => {
                runViewCalls.push(params);
                // Simulate PreRunView tenant filter excluding cross-tenant row
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
            }),
        } as unknown as DatabaseProviderBase;

        RegisterDataHook('PreRunView', (params: RunViewParams) => ({
            ...params,
            ExtraFilter: `${params.ExtraFilter} AND (OrganizationID = 'org-a')`,
        }));

        const resolver = new TestEntityResolver();
        const ctx = {
            providers: [{ type: 'Read-Only', provider }],
            userPayload: { email: USER.Email, userRecord: USER, sessionId: 's1' },
        } as unknown as AppContext;

        const result = await resolver.GetEntityRecord('Content Items', [{ FieldName: 'ID', Value: RECORD_ID }], ctx);

        expect(result).toBeNull();
        expect(executeSQL).not.toHaveBeenCalled();
        expect(runViewCalls).toHaveLength(1);
        expect(runViewCalls[0].EntityName).toBe('Content Items');
        expect(runViewCalls[0].MaxRows).toBe(1);
        expect(runViewCalls[0].ExtraFilter).toBe(`[ID] = '${RECORD_ID}'`);
        expect(runViewCalls[0].IncludeBinaryFields).toBe(true);
        expect(runViewCalls[0].BypassCache).toBe(true);
    });

    it('GetEntityRecord on MJ: Conversations routes through RunView with [ID] = ... so Support & Compliance hooks can scope and return the row', async () => {
        const convEntity = makeEntity('MJ: Conversations');
        const executeSQL = vi.fn();
        const convId = '7439FD30-B322-4209-BE0E-0C7898F3831B';
        const runViewCalls: RunViewParams[] = [];
        const provider = {
            EntityByName: () => convEntity,
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: executeSQL,
            RunView: vi.fn(async (params: RunViewParams) => {
                runViewCalls.push(params);
                return {
                    Success: true,
                    Results: [{ ID: convId, Name: 'Foreign conversation' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            }),
        } as unknown as DatabaseProviderBase;

        RegisterDataHook('PreRunView', (params: RunViewParams) => params);

        const resolver = new TestEntityResolver();
        const ctx = {
            providers: [{ type: 'Read-Only', provider }],
            userPayload: { email: USER.Email, userRecord: USER, sessionId: 's1' },
        } as unknown as AppContext;

        const result = await resolver.GetEntityRecord('MJ: Conversations', [{ FieldName: 'ID', Value: convId }], ctx);

        expect(executeSQL).not.toHaveBeenCalled();
        expect(runViewCalls).toHaveLength(1);
        expect(runViewCalls[0].EntityName).toBe('MJ: Conversations');
        expect(runViewCalls[0].ExtraFilter).toBe(`[ID] = '${convId}'`);
        expect(result).not.toBeNull();
        expect(result?.EntityName).toBe('MJ: Conversations');
        expect(JSON.parse(result!.Data)).toEqual({ ID: convId, Name: 'Foreign conversation' });
    });

    it('GetEntityRecord formats boolean primary keys as 1/0 (SQL Server safe) when routing via RunView', async () => {
        const boolPkEntity = new EntityInfo({
            ID: 'ent-bool-pk',
            Name: 'Feature Flags',
            SchemaName: 'dbo',
            BaseTable: 'FeatureFlag',
            BaseView: 'vwFeatureFlags',
            TrackRecordChanges: false,
            Fields: [
                {
                    ID: 'fld-flag',
                    EntityID: 'ent-bool-pk',
                    Sequence: 1,
                    Name: 'IsEnabled',
                    Entity: 'Feature Flags',
                    Type: 'bit',
                    IsPrimaryKey: true,
                    NeedsQuotes: false,
                },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: 'ent-bool-pk',
                    RoleID: ROLE_UI,
                    CanRead: true,
                }),
            ],
        });
        const runViewCalls: RunViewParams[] = [];
        const provider = {
            EntityByName: () => boolPkEntity,
            QuoteIdentifier: (n: string) => `[${n}]`,
            RunView: vi.fn(async (params: RunViewParams) => {
                runViewCalls.push(params);
                return { Success: true, Results: [{ IsEnabled: true }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
            }),
        } as unknown as DatabaseProviderBase;

        RegisterDataHook('PreRunView', (params: RunViewParams) => params);

        const resolver = new TestEntityResolver();
        const ctx = {
            providers: [{ type: 'Read-Only', provider }],
            userPayload: { email: USER.Email, userRecord: USER, sessionId: 's1' },
        } as unknown as AppContext;

        await resolver.GetEntityRecord('Feature Flags', [{ FieldName: 'IsEnabled', Value: 'true' }], ctx);
        await resolver.GetEntityRecord('Feature Flags', [{ FieldName: 'IsEnabled', Value: 'false' }], ctx);

        expect(runViewCalls).toHaveLength(2);
        expect(runViewCalls[0].ExtraFilter).toBe('[IsEnabled] = 1');
        expect(runViewCalls[0].IncludeBinaryFields).toBe(true);
        expect(runViewCalls[0].BypassCache).toBe(true);
        expect(runViewCalls[1].ExtraFilter).toBe('[IsEnabled] = 0');
    });

    it('EntityRecordNameResolver enforces RunView visibility for cloned system users with TenantContext.isSystemUser === false', async () => {
        const entity = makeEntity('Content Items');
        RegisterPreRunViewProtectedEntity('Content Items');

        const clonedSystemUser = new UserInfo(null, {
            ID: 'user-sys-cloned',
            Name: 'System',
            Email: 'system@internal.example',
            Type: 'Owner',
            UserRoles: [],
        });
        clonedSystemUser.TenantContext = { isSystemUser: false, organizationID: 'org-a' };
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === clonedSystemUser.ID);

        const runView = vi.fn().mockResolvedValue({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: '',
        });
        const getEntityRecordName = vi.fn().mockResolvedValue('Secret Cross-Tenant Name');
        const provider = {
            Entities: [entity],
            EntityByName: () => entity,
            QuoteIdentifier: (n: string) => `[${n}]`,
            RunView: runView,
            GetEntityRecordName: getEntityRecordName,
        } as unknown as DatabaseProviderBase;

        class TestRecordNameResolver extends EntityRecordNameResolver {
            protected override GetUserFromPayload(userPayload: UserPayload): UserInfo {
                return userPayload.userRecord!;
            }
        }

        const resolver = new TestRecordNameResolver();
        const result = await resolver.InnerGetEntityRecordName(
            provider,
            'Content Items',
            { KeyValuePairs: [{ FieldName: 'ID', Value: RECORD_ID }] },
            { email: clonedSystemUser.Email, userRecord: clonedSystemUser, sessionId: 's-cloned' }
        );

        expect(runView).toHaveBeenCalledTimes(1);
        expect(getEntityRecordName).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('EntitiesBySchemas enforces CheckAPIKeyScopeAuthorization("entity:read", "MJ: Entities", userPayload)', async () => {
        const runView = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        const provider = {
            EntityByName: () => makeEntity('MJ: Entities'),
            RunView: runView,
        } as unknown as DatabaseProviderBase;

        const resolver = new TestEntityResolver();
        resolver.RejectScopeCheck = true;

        const ctx = {
            providers: [{ type: 'Read-Only', provider }],
            userPayload: { email: USER.Email, userRecord: USER, sessionId: 's1', apiKeyHash: 'hash-1' },
        } as unknown as AppContext;

        await expect(resolver.EntitiesBySchemas(ctx)).rejects.toThrow(/entity:read/);
        expect(resolver.ScopeChecks).toEqual([{ scopePath: 'entity:read', resource: 'MJ: Entities' }]);
        expect(runView).not.toHaveBeenCalled();
    });

    it('BaseServerMiddleware exposes PreDelete defaulting to true', () => {
        const mw = new TestMiddleware();
        expect(typeof mw.PreDelete).toBe('function');
        expect(mw.PreDelete({} as never, USER)).toBe(true);
    });

    it('ResolverBase.MustLoadTruthFromDatabase returns true for PreRunView-protected entities', () => {
        const entity = makeEntity('Content Items');
        const resolver = new TestResolverBase();
        const completeOldValues = [
            { Key: 'ID', Value: RECORD_ID },
            { Key: 'Title', Value: 'Old' },
        ];

        expect(resolver.callMustLoadTruth(entity, completeOldValues, USER)).toBe(false);

        RegisterPreRunViewProtectedEntity('Content Items');
        expect(resolver.callMustLoadTruth(entity, completeOldValues, USER)).toBe(true);
    });

    it('CacheInvalidation ReadIsRowFiltered, ShapeCacheInvalidationEvent, and MayBroadcastRecordData honor PreRunView-protected entities', () => {
        const entity = {
            Name: 'Content Items',
            Permissions: [{ RoleID: ROLE_UI, CanRead: true, ReadRLSFilterID: null }],
        };
        const payload: CacheInvalidationPayload = {
            entityName: 'Content Items',
            primaryKeyValues: `ID|${RECORD_ID}`,
            action: 'save',
            sourceServerId: 'srv-1',
            timestamp: new Date(),
            recordData: '{"ID":"secret"}',
        };

        ConfigureRecordDataBroadcast(['*']);
        expect(ReadIsRowFiltered(entity, USER)).toBe(false);
        expect(MayBroadcastRecordData('Content Items')).toBe(true);

        RegisterPreRunViewProtectedEntity('Content Items');

        expect(ReadIsRowFiltered(entity, USER)).toBe(true);
        expect(MayBroadcastRecordData('Content Items')).toBe(false);

        const shaped = ShapeCacheInvalidationEvent(payload, USER, entity);
        expect(shaped.PrimaryKeyValues).toBeUndefined();
        expect(shaped.RecordData).toBeUndefined();
        expect(shaped.EntityName).toBe('Content Items');
    });
});
