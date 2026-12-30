import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('sql-formatter', () => ({ format: (sql: string) => sql }));
vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        get Instance() {
            return { Config: vi.fn(), Encrypt: vi.fn(), IsEncrypted: vi.fn().mockReturnValue(false), GetKeyByID: vi.fn() };
        },
    },
}));

import { GenericDatabaseProvider } from '../GenericDatabaseProvider';
import type { SaveCoercedValue, SaveCallBinding, SaveSQLFragment } from '../saveTypes.js';
import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import {
    ClearAllDataHooks,
    RegisterDataHook,
    BaseEntity,
    UserInfo,
    type DeleteSQLResult,
    type EntityInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type SaveSQLResult,
} from '@memberjunction/core';

/**
 * A stored view runs over its own entity. When a caller names a different EntityName alongside the
 * view, the run is refused before any SQL, so PreRunView hooks keyed on EntityName (the tenant
 * filter, for one) always see the entity that actually runs.
 */
class ViewEntityTestProvider extends GenericDatabaseProvider {
    private static readonly _uuidPattern = /^\s*newid\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*getdate\s*\(\s*\)\s*$/i;
    public readonly ExecutedSQL: string[] = [];

    constructor(private readonly testEntities: EntityInfo[]) {
        super();
    }

    public override get PlatformKey(): DatabasePlatform { return 'sqlserver'; }
    public override get Entities(): EntityInfo[] { return this.testEntities; }

    public override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        return [];
    }

    /** PreRunView hooks, then the run itself: the order ProviderBase.RunView uses. */
    public async RunWithHooks(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        const hooked = await this.RunPreRunViewHooks(params, user);
        return this.InternalRunView(hooked, user);
    }

    protected get UUIDFunctionPattern(): RegExp { return ViewEntityTestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return ViewEntityTestProvider._defaultPattern; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string {
        return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
    }
    protected CoerceSaveFieldValue(): SaveCoercedValue { throw new Error('Not supported in this test double'); }
    protected RenderSaveCallBinding(): SaveCallBinding { throw new Error('Not supported in this test double'); }
    protected WrapSaveCallForResult(): SaveSQLFragment { throw new Error('Not supported in this test double'); }
    protected WrapSaveCallWithRecordChange(): SaveSQLFragment { throw new Error('Not supported in this test double'); }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
}

function readableEntity(id: string, name: string, baseView: string): EntityInfo {
    const idField = { Name: 'ID', CodeName: 'ID' };
    return {
        ID: id,
        Name: name,
        SchemaName: 'app',
        BaseView: baseView,
        Fields: [idField],
        PrimaryKeys: [idField],
        FirstPrimaryKey: idField,
        FieldByName: (n: string) => (n.trim().toLowerCase() === 'id' ? idField : undefined),
        DatetimeFields: [],
        ExternalDataSourceID: null,
        UserViewMaxRows: 0,
        AuditViewRuns: false,
        GetUserPermisions: () => ({ CanRead: true }),
        GetUserRowLevelSecurityWhereClause: () => '',
        GetEffectiveRowFilterWhereClause: () => '',
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
}

const SCOPED = readableEntity('11111111-1111-1111-1111-111111111111', 'Customers', 'vwCustomers');
const UNSCOPED = readableEntity('22222222-2222-2222-2222-222222222222', 'Countries', 'vwCountries');
const TENANT_FILTER = "[TenantID] = 't1'";

/** A saved view loaded through the entity system, over `entity`. */
class LoadedSavedView extends BaseEntity {
    constructor(private readonly entity: EntityInfo) {
        super({ Name: 'MJ: User Views', Fields: [] } as unknown as EntityInfo);
    }
    get ID(): string { return '33333333-3333-3333-3333-333333333333'; }
    get Name(): string { return 'All Customers'; }
    get EntityID(): string { return this.entity.ID; }
    get WhereClause(): string { return ''; }
    get CustomWhereClause(): boolean { return false; }
    get OrderByClause(): string { return ''; }
    get Columns(): Array<{ hidden?: boolean; Name?: string }> { return []; }
    get ViewEntityInfo(): EntityInfo { return this.entity; }
}

/** Shaped like the multi-tenancy PreRunView hook: scopes by the request's EntityName. */
function registerTenantShapedHook(): void {
    RegisterDataHook('PreRunView', (params: RunViewParams) => {
        if (params.EntityName !== 'Customers') return params;
        return { ...params, ExtraFilter: TENANT_FILTER };
    });
}

const user = () => new UserInfo(null as unknown as IMetadataProvider, { ID: 'U1', Email: 'u1@example.com' });

describe('GenericDatabaseProvider — a stored view runs only under its own EntityName', () => {
    beforeEach(() => ClearAllDataHooks());
    afterEach(() => ClearAllDataHooks());

    it('refuses an EntityName that differs from the view\'s entity, and runs no SQL', async () => {
        registerTenantShapedHook();
        const provider = new ViewEntityTestProvider([SCOPED, UNSCOPED]);

        const result = await provider.RunWithHooks({ EntityName: 'Countries', ViewEntity: new LoadedSavedView(SCOPED) }, user());

        expect(provider.ExecutedSQL).toEqual([]);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe('The view query failed. Details are in the server log.');
    });

    it('refuses an EntityName that names no entity at all', async () => {
        const provider = new ViewEntityTestProvider([SCOPED, UNSCOPED]);

        const result = await provider.RunWithHooks({ EntityName: 'Nope', ViewEntity: new LoadedSavedView(SCOPED) }, user());

        expect(provider.ExecutedSQL).toEqual([]);
        expect(result.Success).toBe(false);
    });

    it('runs the view when EntityName matches, with the hook\'s filter applied', async () => {
        registerTenantShapedHook();
        const provider = new ViewEntityTestProvider([SCOPED, UNSCOPED]);

        const result = await provider.RunWithHooks({ EntityName: 'Customers', ViewEntity: new LoadedSavedView(SCOPED) }, user());

        expect(result.Success).toBe(true);
        expect(provider.ExecutedSQL).toHaveLength(1);
        expect(provider.ExecutedSQL[0]).toContain('[app].[vwCustomers]');
        expect(provider.ExecutedSQL[0]).toContain(TENANT_FILTER);
    });

    it('runs the view when no EntityName is given', async () => {
        const provider = new ViewEntityTestProvider([SCOPED, UNSCOPED]);

        const result = await provider.RunWithHooks({ ViewEntity: new LoadedSavedView(SCOPED) }, user());

        expect(result.ErrorMessage ?? '').toBe('');
        expect(result.Success).toBe(true);
        expect(provider.ExecutedSQL[0]).toContain('[app].[vwCustomers]');
    });
});
