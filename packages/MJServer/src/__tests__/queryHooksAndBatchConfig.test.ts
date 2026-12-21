import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
    process.env.DB_HOST = process.env.DB_HOST || 'localhost';
    process.env.DB_DATABASE = process.env.DB_DATABASE || 'test_db';
    process.env.DB_USERNAME = process.env.DB_USERNAME || 'test_user';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'test_pass';
});

import { ClearAllDataHooks, GetDataHooks, type RunQueryParams, type RunQueryResult, type UserInfo } from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';
import { GenericDatabaseProvider, RenderPipeline } from '@memberjunction/generic-database-provider';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { BaseServerMiddleware, RegisterMiddlewareDataHooks } from '../middleware/BaseServerMiddleware';
import { MJTenantFilterMiddleware } from '../middleware/MJTenantFilterMiddleware';
import { configInfo, DatabaseSettingsInfoSchema, DEFAULT_SERVER_CONFIG, type MultiTenancyConfig } from '../config';
import { CreateTenantPreRunQueryHook } from '../multiTenancy/index';
import { EnsureImpersonationDataHooksRegistered, ImpersonationPreRunQueryHook, RunWithImpersonationSession } from '../auth/impersonationGuard';

class MinimalMiddleware extends BaseServerMiddleware {
    public get Name(): string {
        return 'MinimalMiddleware';
    }
}

describe('MJServer PreRunQuery/PostRunQuery middleware defaults and batch query concurrency config', () => {
    it('BaseServerMiddleware passes through PreRunQuery and PostRunQuery unchanged by default', () => {
        const mw = new MinimalMiddleware();
        const params: RunQueryParams = { QueryID: 'q-1', Parameters: { a: '1' } };
        const result: RunQueryResult = {
            Success: true,
            QueryID: 'q-1',
            QueryName: 'Q1',
            Results: [{ x: 1 }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 5,
            ErrorMessage: '',
        };
        const user = { ID: 'u-1', Email: 'u@example.com' } as unknown as UserInfo;

        expect(mw.PreRunQuery(params, user)).toBe(params);
        expect(mw.PostRunQuery(params, result, user)).toBe(result);
    });

    it('databaseSettingsInfoSchema defaults maxConcurrentBatchQueries to 5 and validates positive integers', () => {
        const baseSettings = {
            connectionTimeout: 30000,
            requestTimeout: 30000,
            metadataCacheRefreshInterval: 180000,
        };
        const parsedDefault = DatabaseSettingsInfoSchema.parse(baseSettings);
        expect(parsedDefault.maxConcurrentBatchQueries).toBe(5);
        expect(DEFAULT_SERVER_CONFIG.databaseSettings?.maxConcurrentBatchQueries).toBe(5);

        const parsedCustom = DatabaseSettingsInfoSchema.parse({ ...baseSettings, maxConcurrentBatchQueries: 8 });
        expect(parsedCustom.maxConcurrentBatchQueries).toBe(8);

        expect(() => DatabaseSettingsInfoSchema.parse({ ...baseSettings, maxConcurrentBatchQueries: 0 })).toThrow();
        expect(() => DatabaseSettingsInfoSchema.parse({ ...baseSettings, maxConcurrentBatchQueries: -2 })).toThrow();
        expect(() => DatabaseSettingsInfoSchema.parse({ ...baseSettings, maxConcurrentBatchQueries: 2.5 })).toThrow();
    });

    it('CreateTenantPreRunQueryHook stamps ServerParameters, strips spoofed tenant param, and refuses ad-hoc SQL', () => {
        const mtConfig: MultiTenancyConfig = {
            enabled: true,
            defaultTenantColumn: 'OrganizationID',
            contextSource: 'header',
            tenantHeader: 'x-tenant-id',
            scopingStrategy: 'denylist',
            scopedEntities: [],
            autoExcludeCoreEntities: true,
            entityColumnMappings: {},
            adminRoles: ['Administrator'],
            writeProtection: 'strict',
        };
        const hook = CreateTenantPreRunQueryHook(mtConfig);

        const tenantUser = {
            ID: 'u-tenant',
            Email: 'member@tenant.example',
            UserRoles: [{ Role: 'UI' }],
            TenantContext: { TenantID: 'ORG-REAL', Source: 'header' },
        } as unknown as UserInfo;

        const adminUser = {
            ID: 'u-admin',
            Email: 'admin@example',
            UserRoles: [{ Role: 'Administrator' }],
            TenantContext: { TenantID: 'ORG-REAL', Source: 'header' },
        } as unknown as UserInfo;

        const scoped = hook(
            { QueryID: 'q-1', Parameters: { organizationId: 'ORG-SPOOFED', Days: '30' } },
            tenantUser,
        ) as RunQueryParams;
        expect(scoped.ServerParameters).toEqual({ OrganizationID: 'ORG-REAL' });
        expect(scoped.Parameters).toEqual({ Days: '30' });

        // Ad-hoc SQL is refused for non-admin tenant users
        expect(() => hook({ SQL: 'SELECT * FROM Orders' }, tenantUser)).toThrow('Ad-hoc SQL');

        // Admin users bypass tenant query restriction
        const adminParams: RunQueryParams = { SQL: 'SELECT 1' };
        expect(hook(adminParams, adminUser)).toBe(adminParams);
    });

    afterEach(() => {
        ClearAllDataHooks();
        vi.restoreAllMocks();
        delete process.env.MJ_ENABLE_USER_IMPERSONATION;
    });

    it('CreateTenantPreRunQueryHook refuses unscoped, optional-param, bogus-CategoryPath, and transitively unscoped Definer queries, and stamps exact declared parameter casing', () => {
        const mtConfig: MultiTenancyConfig = {
            enabled: true,
            defaultTenantColumn: 'OrganizationID',
            contextSource: 'header',
            tenantHeader: 'x-tenant-id',
            scopingStrategy: 'denylist',
            scopedEntities: [],
            autoExcludeCoreEntities: true,
            entityColumnMappings: {},
            adminRoles: ['Administrator'],
            writeProtection: 'strict',
        };
        const hook = CreateTenantPreRunQueryHook(mtConfig);
        const tenantUser = {
            ID: 'u-tenant-2',
            Email: 'member@tenant.example',
            UserRoles: [{ Role: 'UI' }],
            TenantContext: { TenantID: 'ORG-REAL', Source: 'header' },
        } as unknown as UserInfo;

        const unscopedDefiner = {
            ID: 'Q-DEF-UNSCOPED',
            Name: 'GlobalAnalytics',
            CategoryPath: 'Ops/Admin',
            SQL: 'SELECT * FROM __mj.vwUsers',
            SecurityMode: 'Definer',
            UsesTemplate: false,
            QueryParameters: [],
        };
        const sameNameScoped = {
            ID: 'Q-DEF-SUMMARY-SCOPED',
            Name: 'Summary',
            CategoryPath: 'Tenants/Scoped',
            SQL: 'SELECT * FROM __mj.vwUsers WHERE OrganizationID = {{ OrganizationID | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'OrganizationID', IsServerSet: true, IsRequired: true }],
        };
        const sameNameUnscoped = {
            ID: 'Q-DEF-SUMMARY-GLOBAL',
            Name: 'Summary',
            CategoryPath: 'Ops/Admin/Global',
            SQL: 'SELECT * FROM __mj.vwUsers',
            SecurityMode: 'Definer',
            UsesTemplate: false,
            QueryParameters: [],
        };
        const nonServerSetDefiner = {
            ID: 'Q-DEF-CLIENTPARAM',
            Name: 'ClientParamAnalytics',
            CategoryPath: '',
            SQL: 'SELECT * FROM __mj.vwUsers WHERE OrganizationID = {{ OrganizationID | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'OrganizationID', IsServerSet: false, IsRequired: true }],
        };
        const optionalParamDefiner = {
            ID: 'Q-DEF-OPTIONAL',
            Name: 'OptionalParamAnalytics',
            CategoryPath: '',
            SQL: 'SELECT * FROM __mj.vwUsers',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'OrganizationID', IsServerSet: true, IsRequired: false }],
        };
        const scopedCamelDefiner = {
            ID: 'Q-DEF-SCOPED',
            Name: 'OrgScopedAnalytics',
            CategoryPath: '',
            // Includes SQL line comment containing a fake template string to confirm comments are ignored
            SQL: '-- {{query: comment example\nSELECT * FROM __mj.vwUsers WHERE OrganizationID = {{ organizationId | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'organizationId', IsServerSet: true, IsRequired: true }],
        };
        const outerWhitespaceComp = {
            ID: 'Q-DEF-OUTER-WS',
            Name: 'OuterWhitespaceComp',
            CategoryPath: '',
            SQL: 'SELECT * FROM {{ query : "Ops/Admin/GlobalAnalytics" }} WHERE OrganizationID = {{ OrganizationID | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'OrganizationID', IsServerSet: true, IsRequired: true }],
        };
        const outerTrimDashComp = {
            ID: 'Q-DEF-OUTER-TRIM',
            Name: 'OuterTrimDashComp',
            CategoryPath: '',
            SQL: 'SELECT * FROM {{- query:"Ops/Admin/GlobalAnalytics" -}} WHERE OrganizationID = {{ OrganizationID | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'OrganizationID', IsServerSet: true, IsRequired: true }],
        };
        const outerPartialPathComp = {
            ID: 'Q-DEF-OUTER-PARTIAL',
            Name: 'OuterPartialPathComp',
            CategoryPath: '',
            // Resolves to sameNameUnscoped (matches[1]) via MatchCompositionPath PartialPath, NOT matches[0]
            SQL: 'SELECT * FROM {{query:"Admin/Global/Summary"}} WHERE OrganizationID = {{ OrganizationID | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            QueryParameters: [{ Name: 'OrganizationID', IsServerSet: true, IsRequired: true }],
        };
        const allQueries = [
            sameNameScoped,
            sameNameUnscoped,
            unscopedDefiner,
            nonServerSetDefiner,
            optionalParamDefiner,
            scopedCamelDefiner,
            outerWhitespaceComp,
            outerTrimDashComp,
            outerPartialPathComp,
        ];
        const mockEngine = {
            Queries: allQueries,
            QuerySQLs: [],
            SQLDialects: [],
            Dependencies: [],
            GetQueryParameters: (id: string) => allQueries.find(q => q.ID === id)?.QueryParameters ?? [],
            ResolveQuery: QueryEngine.prototype.ResolveQuery,
        };
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue(mockEngine as unknown as QueryEngine);

        expect(() => hook({ QueryID: unscopedDefiner.ID }, tenantUser)).toThrow("SecurityMode = 'Definer'");
        // Bogus CategoryPath cannot bypass lookup when QueryName uniquely resolves
        expect(() => hook({ QueryName: 'GlobalAnalytics', CategoryPath: 'NonExistent' }, tenantUser)).toThrow("SecurityMode = 'Definer'");
        expect(() => hook({ QueryID: nonServerSetDefiner.ID }, tenantUser)).toThrow("SecurityMode = 'Definer'");
        expect(() => hook({ QueryID: optionalParamDefiner.ID }, tenantUser)).toThrow("SecurityMode = 'Definer'");
        // Whitespace before `:`, trim dashes `{{- ... -}}`, and PartialPath suffix matches are all caught via SQLParser
        expect(() => hook({ QueryID: outerWhitespaceComp.ID }, tenantUser)).toThrow("SecurityMode = 'Definer'");
        expect(() => hook({ QueryID: outerTrimDashComp.ID }, tenantUser)).toThrow("SecurityMode = 'Definer'");
        expect(() => hook({ QueryID: outerPartialPathComp.ID }, tenantUser)).toThrow("SecurityMode = 'Definer'");

        // Exact parameter casing (`organizationId`) is stamped alongside `OrganizationID`; SQL comments do not false-fail
        const ok = hook({ QueryID: scopedCamelDefiner.ID, Parameters: { OrganizationID: 'SPOOF' } }, tenantUser) as RunQueryParams;
        expect(ok.ServerParameters).toEqual({ OrganizationID: 'ORG-REAL', organizationId: 'ORG-REAL' });
        expect(ok.Parameters).toEqual({});
    });

    it('ImpersonationPreRunQueryHook refuses Definer, forbidden SQL, and composed forbidden queries via ALS fallback even on unstamped UserCache UserInfo or mismatched CategoryPath', () => {
        process.env.MJ_ENABLE_USER_IMPERSONATION = 'true';
        const targetUserId = '11111111-1111-1111-1111-111111111111';
        const freshCacheUser = {
            ID: targetUserId,
            Email: 'target@example.com',
            UserRoles: [{ Role: 'UI' }],
        } as unknown as UserInfo;

        const definerQuery = {
            ID: '22222222-2222-2222-2222-222222222222',
            Name: 'OrgDefinerSummary',
            CategoryPath: 'Analytics',
            SQL: 'SELECT 1',
            SecurityMode: 'Definer',
            QueryEntities: [],
        };
        const forbiddenSqlInvoker = {
            ID: '22222222-2222-2222-2222-222222222223',
            Name: 'SecretSQLInvoker',
            CategoryPath: 'Admin',
            SQL: 'SELECT ID FROM __mj.vwCredentials',
            SecurityMode: 'Invoker',
            QueryEntities: [],
        };
        const outerComposingForbidden = {
            ID: '22222222-2222-2222-2222-222222222224',
            Name: 'OuterInvoker',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM {{ query : "Admin/SecretSQLInvoker" }}',
            SecurityMode: 'Invoker',
            QueryEntities: [],
        };
        const allQueries = [definerQuery, forbiddenSqlInvoker, outerComposingForbidden];
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
            Queries: allQueries,
            QueryEntities: [],
            QuerySQLs: [],
            SQLDialects: [],
            Dependencies: [],
            ResolveQuery: QueryEngine.prototype.ResolveQuery,
        } as unknown as QueryEngine);

        const providerStub = {
            Entities: [{ Name: 'MJ: Credentials', SchemaName: '__mj', BaseView: 'vwCredentials', BaseTable: 'Credential' }],
            EntityByName: () => undefined,
        } as unknown as Parameters<typeof ImpersonationPreRunQueryHook>[2];

        const session = {
            sessionId: 'sess-1',
            actorUserId: '33333333-3333-3333-3333-333333333333',
            actorEmail: 'admin@example.com',
            targetUserId,
            targetEmail: 'target@example.com',
            mode: 'ViewAs' as const,
            readOnly: true,
            startedAt: new Date(),
        };

        RunWithImpersonationSession(session, () => {
            expect(() => ImpersonationPreRunQueryHook({ QueryID: definerQuery.ID }, freshCacheUser, providerStub)).toThrow("SecurityMode = 'Definer'");
            expect(() => ImpersonationPreRunQueryHook({ QueryName: 'OrgDefinerSummary', CategoryPath: 'WrongPath' }, freshCacheUser, providerStub)).toThrow("SecurityMode = 'Definer'");
            expect(() => ImpersonationPreRunQueryHook({ QueryID: forbiddenSqlInvoker.ID }, freshCacheUser, providerStub)).toThrow('restricted entity');
            expect(() => ImpersonationPreRunQueryHook({ QueryID: outerComposingForbidden.ID }, freshCacheUser, providerStub)).toThrow('restricted entity');
            expect(() => ImpersonationPreRunQueryHook({ SQL: 'SELECT 1' }, freshCacheUser, providerStub)).toThrow('Ad-hoc SQL');
        });
    });

    it('CreateTenantPreRunQueryHook stamps differently-cased non-server-set required, optional, and composed Invoker parameters so real QueryParameterProcessor never fails or drops tenant filter', () => {
        const mtConfig: MultiTenancyConfig = {
            enabled: true,
            defaultTenantColumn: 'OrganizationID',
            contextSource: 'header',
            tenantHeader: 'x-tenant-id',
            scopingStrategy: 'denylist',
            scopedEntities: [],
            autoExcludeCoreEntities: true,
            entityColumnMappings: {},
            adminRoles: ['Administrator'],
            writeProtection: 'strict',
        };
        const hook = CreateTenantPreRunQueryHook(mtConfig);
        const tenantUser = {
            ID: 'u-tenant-invoker',
            Email: 'member@tenant.example',
            UserRoles: [{ Role: 'UI' }],
            TenantContext: { TenantID: 'ORG-REAL', Source: 'header' },
        } as unknown as UserInfo;

        const requiredCamelInvoker = {
            ID: 'Q-INV-REQ-CAMEL',
            Name: 'OrdersByRequiredCamel',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM Orders WHERE OrganizationID = {{ organizationId | sqlString }}',
            SecurityMode: 'Invoker',
            UsesTemplate: true,
            Status: 'Approved',
            QueryParameters: [{ Name: 'organizationId', Type: 'string', IsRequired: true, IsServerSet: false, ValidationFilters: null }],
            GetPlatformSQL: () => 'SELECT * FROM Orders WHERE OrganizationID = {{ organizationId | sqlString }}',
        };
        const optionalCamelInvoker = {
            ID: 'Q-INV-OPT-CAMEL',
            Name: 'OrdersByOptionalCamel',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM Orders{% if organizationId %} WHERE OrganizationID = {{ organizationId | sqlString }}{% endif %}',
            SecurityMode: 'Invoker',
            UsesTemplate: true,
            Reusable: true,
            IsApproved: true,
            Status: 'Approved',
            QueryParameters: [{ Name: 'organizationId', Type: 'string', IsRequired: false, IsServerSet: false, ValidationFilters: null }],
            GetPlatformSQL: () => 'SELECT * FROM Orders{% if organizationId %} WHERE OrganizationID = {{ organizationId | sqlString }}{% endif %}',
            UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
        };
        const serverSetCamelInvoker = {
            ID: 'Q-INV-SERVERSET-CAMEL',
            Name: 'OrdersByServerSetCamel',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM Orders WHERE OrganizationID = {{ organizationId | sqlString }}',
            SecurityMode: 'Invoker',
            UsesTemplate: true,
            Reusable: true,
            IsApproved: true,
            Status: 'Approved',
            QueryParameters: [{ Name: 'organizationId', Type: 'string', IsRequired: true, IsServerSet: true, ValidationFilters: null }],
            GetPlatformSQL: () => 'SELECT * FROM Orders WHERE OrganizationID = {{ organizationId | sqlString }}',
            UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
        };
        const composedOuterPassThrough = {
            ID: 'Q-INV-COMPOSED-PASSTHROUGH',
            Name: 'OuterOrdersPassThrough',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM {{query:"Reports/OrdersByOptionalCamel(organizationId=organizationId)"}}',
            SecurityMode: 'Invoker',
            UsesTemplate: true,
            Status: 'Approved',
            QueryParameters: [],
            GetPlatformSQL: () => 'SELECT * FROM {{query:"Reports/OrdersByOptionalCamel(organizationId=organizationId)"}}',
        };
        const composedOuterServerSet = {
            ID: 'Q-INV-COMPOSED-SERVERSET',
            Name: 'OuterOrdersServerSet',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM {{query:"Reports/OrdersByServerSetCamel"}}',
            SecurityMode: 'Invoker',
            UsesTemplate: false,
            Status: 'Approved',
            QueryParameters: [],
            GetPlatformSQL: () => 'SELECT * FROM {{query:"Reports/OrdersByServerSetCamel"}}',
        };
        const definerAdminTenant = {
            ID: 'Q-DEF-ADMIN-TENANT',
            Name: 'DefinerAdminTenant',
            CategoryPath: 'Reports',
            SQL: 'SELECT * FROM Orders WHERE OrganizationID = {{ organizationId | sqlString }}',
            SecurityMode: 'Definer',
            UsesTemplate: true,
            Status: 'Approved',
            QueryParameters: [{ Name: 'organizationId', Type: 'string', IsRequired: true, IsServerSet: true, ValidationFilters: null }],
            GetPlatformSQL: () => 'SELECT * FROM Orders WHERE OrganizationID = {{ organizationId | sqlString }}',
        };
        const allQueries = [
            requiredCamelInvoker,
            optionalCamelInvoker,
            serverSetCamelInvoker,
            composedOuterPassThrough,
            composedOuterServerSet,
            definerAdminTenant,
        ];
        vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue({
            Queries: allQueries,
            QuerySQLs: [],
            SQLDialects: [],
            Dependencies: [],
            GetQueryParameters: (id: string) => allQueries.find(q => q.ID === id)?.QueryParameters ?? [],
            ResolveQuery: QueryEngine.prototype.ResolveQuery,
        } as unknown as QueryEngine);

        // 1. Required non-server-set differently-cased parameter (`organizationId`): caller's spoofed value
        // is stripped, session tenant ID is stamped under exact declared casing, and real RenderPipeline/QueryParameterProcessor succeeds
        const scopedReq = hook(
            { QueryID: requiredCamelInvoker.ID, Parameters: { organizationId: 'ORG-SPOOFED' } },
            tenantUser,
        ) as RunQueryParams;
        expect(scopedReq.Parameters).toEqual({});
        expect(scopedReq.ServerParameters).toEqual({ OrganizationID: 'ORG-REAL', organizationId: 'ORG-REAL' });
        const renderedReq = RenderPipeline.Run(requiredCamelInvoker.SQL, {
            Platform: 'sqlserver',
            QueryID: requiredCamelInvoker.ID,
            QueryName: requiredCamelInvoker.Name,
            ContextUser: tenantUser,
            Parameters: scopedReq.Parameters,
            ServerParameters: scopedReq.ServerParameters,
            UsesTemplate: true,
            QueryInfo: {
                SQL: requiredCamelInvoker.SQL,
                UsesTemplate: true,
                Parameters: requiredCamelInvoker.QueryParameters,
            },
            SkipRelationAllowList: true,
        });
        expect(renderedReq.FinalSQL).toBe("SELECT * FROM Orders WHERE OrganizationID = 'ORG-REAL'");

        // 2. Optional non-server-set differently-cased parameter (`organizationId`): tenant filter MUST NOT be stripped
        const scopedOpt = hook(
            { QueryID: optionalCamelInvoker.ID, Parameters: { organizationId: 'ORG-SPOOFED' } },
            tenantUser,
        ) as RunQueryParams;
        expect(scopedOpt.Parameters).toEqual({});
        expect(scopedOpt.ServerParameters).toEqual({ OrganizationID: 'ORG-REAL', organizationId: 'ORG-REAL' });
        const renderedOpt = RenderPipeline.Run(optionalCamelInvoker.SQL, {
            Platform: 'sqlserver',
            QueryID: optionalCamelInvoker.ID,
            QueryName: optionalCamelInvoker.Name,
            ContextUser: tenantUser,
            Parameters: scopedOpt.Parameters,
            ServerParameters: scopedOpt.ServerParameters,
            UsesTemplate: true,
            QueryInfo: {
                SQL: optionalCamelInvoker.SQL,
                UsesTemplate: true,
                Parameters: optionalCamelInvoker.QueryParameters,
            },
            SkipRelationAllowList: true,
        });
        expect(renderedOpt.FinalSQL).toBe("SELECT * FROM Orders WHERE OrganizationID = 'ORG-REAL'");

        // 3a. Composed Invoker query passing differently-cased non-server-set `organizationId` through:
        // hook walks composed dependency and stamps `organizationId` so pass-through renders the tenant filter
        const scopedPassThrough = hook(
            { QueryID: composedOuterPassThrough.ID, Parameters: { organizationId: 'ORG-SPOOFED' } },
            tenantUser,
        ) as RunQueryParams;
        expect(scopedPassThrough.Parameters).toEqual({});
        expect(scopedPassThrough.ServerParameters).toEqual({ OrganizationID: 'ORG-REAL', organizationId: 'ORG-REAL' });
        const renderedPassThrough = RenderPipeline.Run(composedOuterPassThrough.SQL, {
            Platform: 'sqlserver',
            QueryID: composedOuterPassThrough.ID,
            QueryName: composedOuterPassThrough.Name,
            ContextUser: tenantUser,
            Parameters: scopedPassThrough.Parameters,
            ServerParameters: scopedPassThrough.ServerParameters,
            UsesTemplate: true,
            QueryInfo: {
                SQL: composedOuterPassThrough.SQL,
                UsesTemplate: true,
                Parameters: composedOuterPassThrough.QueryParameters,
            },
            SkipRelationAllowList: true,
        });
        expect(renderedPassThrough.FinalSQL).toContain("WHERE OrganizationID = 'ORG-REAL'");

        // 3b. Composed Invoker query referencing a child with a differently-cased `IsServerSet` parameter
        // (no explicit argument on the outer composition tag): hook walks dependency and stamps `organizationId`
        const scopedCompServerSet = hook(
            { QueryID: composedOuterServerSet.ID },
            tenantUser,
        ) as RunQueryParams;
        expect(scopedCompServerSet.ServerParameters).toEqual({ OrganizationID: 'ORG-REAL', organizationId: 'ORG-REAL' });
        const renderedCompServerSet = RenderPipeline.Run(composedOuterServerSet.SQL, {
            Platform: 'sqlserver',
            QueryID: composedOuterServerSet.ID,
            QueryName: composedOuterServerSet.Name,
            ContextUser: tenantUser,
            Parameters: scopedCompServerSet.Parameters,
            ServerParameters: scopedCompServerSet.ServerParameters,
            UsesTemplate: false,
            QueryInfo: {
                SQL: composedOuterServerSet.SQL,
                UsesTemplate: false,
                Parameters: composedOuterServerSet.QueryParameters,
            },
            SkipRelationAllowList: true,
        });
        expect(renderedCompServerSet.FinalSQL).toContain("WHERE OrganizationID = 'ORG-REAL'");

        // 4. Non-Owner adminRoles user carrying TenantContext on a Definer query still receives stamped
        // ServerParameters (preventing lockout by GenericDatabaseProvider's TenantContext Definer guard)
        // while staying unrestricted on Invoker queries and ad-hoc SQL
        const adminTenantUser = {
            ID: 'u-admin-tenant',
            Email: 'admin@tenant.example',
            Type: 'User',
            UserRoles: [{ Role: 'Administrator' }],
            TenantContext: { TenantID: 'ORG-ADMIN', Source: 'header' },
        } as unknown as UserInfo;

        const adminDefinerParams = hook(
            {
                QueryID: definerAdminTenant.ID,
                Parameters: { organizationId: 'ORG-SPOOFED' },
                ServerParameters: { ORGANIZATIONID: 'ORG-STALE' },
            },
            adminTenantUser,
        ) as RunQueryParams;
        expect(adminDefinerParams.Parameters).toEqual({});
        expect(adminDefinerParams.ServerParameters).toEqual({ OrganizationID: 'ORG-ADMIN', organizationId: 'ORG-ADMIN' });
        // Ad-hoc SQL remains allowed for adminRoles
        const adminAdHoc = hook({ SQL: 'SELECT 1' }, adminTenantUser) as RunQueryParams;
        expect(adminAdHoc.SQL).toBe('SELECT 1');
    });

    it('RegisterMiddlewareDataHooks registers PreRunQuery/PostRunQuery only when overridden, and EnsureImpersonationDataHooksRegistered wires impersonation PreRunQuery + Definer confinement', () => {
        ClearAllDataHooks();

        // 1. MinimalMiddleware inherits pass-through defaults: must register 0 query hooks
        RegisterMiddlewareDataHooks(new MinimalMiddleware());
        expect(GetDataHooks('PreRunView')).toHaveLength(1);
        expect(GetDataHooks('PostRunView')).toHaveLength(1);
        expect(GetDataHooks('PreSave')).toHaveLength(1);
        expect(GetDataHooks('PreRunQuery')).toHaveLength(0);
        expect(GetDataHooks('PostRunQuery')).toHaveLength(0);

        // 2. MJTenantFilterMiddleware overrides PreRunQuery (not PostRunQuery): must register PreRunQuery only
        ClearAllDataHooks();
        const prevMT = configInfo.multiTenancy;
        configInfo.multiTenancy = {
            enabled: true,
            defaultTenantColumn: 'OrganizationID',
            contextSource: 'header',
            tenantHeader: 'x-tenant-id',
            scopingStrategy: 'denylist',
            scopedEntities: [],
            autoExcludeCoreEntities: true,
            entityColumnMappings: {},
            adminRoles: ['Administrator'],
            writeProtection: 'strict',
        };
        try {
            RegisterMiddlewareDataHooks(new MJTenantFilterMiddleware());
            const preHooks = GetDataHooks('PreRunQuery');
            expect(preHooks).toHaveLength(1);
            expect(GetDataHooks('PostRunQuery')).toHaveLength(0);

            const tenantUser = {
                ID: 'u-mt-wire',
                Email: 'member@tenant.example',
                UserRoles: [{ Role: 'UI' }],
                TenantContext: { TenantID: 'ORG-WIRE', Source: 'header' },
            } as unknown as UserInfo;
            expect(() => preHooks[0]({ SQL: 'SELECT 1' }, tenantUser)).toThrow('Ad-hoc SQL');
        } finally {
            configInfo.multiTenancy = prevMT;
        }

        // 3. A middleware overriding PostRunQuery registers PostRunQuery (and not PreRunQuery)
        ClearAllDataHooks();
        class PostOnlyMiddleware extends BaseServerMiddleware {
            public get Name(): string { return 'PostOnlyMiddleware'; }
            public override PostRunQuery(_params: RunQueryParams, results: RunQueryResult): RunQueryResult {
                return results;
            }
        }
        RegisterMiddlewareDataHooks(new PostOnlyMiddleware());
        expect(GetDataHooks('PreRunQuery')).toHaveLength(0);
        expect(GetDataHooks('PostRunQuery')).toHaveLength(1);

        // 4. EnsureImpersonationDataHooksRegistered wires ImpersonationPreRunQueryHook and registers Definer confinement check
        ClearAllDataHooks();
        const store = GetGlobalObjectStore();
        const regKey = '___MJServer___ImpersonationDataHooksRegistered';
        const prevRegistered = store?.[regKey];
        if (store) {
            delete store[regKey];
        }
        const confinementSpy = vi.spyOn(GenericDatabaseProvider, 'RegisterDefinerConfinementCheck');
        try {
            EnsureImpersonationDataHooksRegistered();
            expect(GetDataHooks('PreRunQuery')).toContain(ImpersonationPreRunQueryHook);
            expect(confinementSpy).toHaveBeenCalledOnce();
            // Idempotent on second call
            EnsureImpersonationDataHooksRegistered();
            expect(GetDataHooks('PreRunQuery').filter(h => h === ImpersonationPreRunQueryHook)).toHaveLength(1);
        } finally {
            if (store) {
                if (prevRegistered === undefined) delete store[regKey];
                else store[regKey] = prevRegistered;
            }
        }
    });
});
