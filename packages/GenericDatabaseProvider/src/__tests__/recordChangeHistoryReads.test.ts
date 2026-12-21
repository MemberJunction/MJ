/**
 * Record Changes reads through the provider: the values of a target entity's encrypted fields come
 * back masked on every read, a read that lists its columns also gets EntityID, and server code that
 * rewrites history can read it as stored.
 */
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
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import {
    ClearAllDataHooks,
    CompositeKey,
    EntityInfo,
    UserInfo,
    ReadStoredRecordChangePayloads,
    SetSystemUserLookup,
    type DeleteSQLResult,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type SaveSQLResult,
} from '@memberjunction/core';

const SECRETS_ID = 'E6000000-0000-0000-0000-000000000001';
const CLEAR = 'clear-marker-value';

/** Runs the real view path over fixed rows and records the SQL it runs. */
class HistoryTestProvider extends GenericDatabaseProvider {
    private static readonly _uuidPattern = /^\s*newid\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*getdate\s*\(\s*\)\s*$/i;
    public readonly ExecutedSQL: string[] = [];

    constructor(private readonly testEntities: EntityInfo[], private readonly rows: Record<string, unknown>[]) {
        super();
    }

    public override get Entities(): EntityInfo[] { return this.testEntities; }
    public override EntityByID(id: string): EntityInfo { return this.testEntities.find(e => e.ID === id) as EntityInfo; }

    public override async ExecuteSQL<T>(sql: string): Promise<Array<T>> {
        this.ExecutedSQL.push(sql);
        return sql.startsWith('SELECT COUNT') ? [] : (this.rows.map(r => ({ ...r })) as T[]);
    }

    public RunViewAs(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        return this.InternalRunView(params, user);
    }

    public LoadRowsAs(rows: Record<string, unknown>[], entity: EntityInfo, user: UserInfo): Promise<Record<string, unknown>[]> {
        return this.PostProcessRows(rows, entity, user);
    }

    protected get UUIDFunctionPattern(): RegExp { return HistoryTestProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return HistoryTestProvider._defaultPattern; }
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

function field(name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { ID: `f-${name}`, Name: name, Type: 'nvarchar', Length: -1, AllowsNull: true, Status: 'Active', ...extra };
}

function secretsEntity(): EntityInfo {
    return new EntityInfo({
        ID: SECRETS_ID, Name: 'Secrets', SchemaName: '__mj', BaseTable: 'Secret', BaseView: 'vwSecrets', Status: 'Active',
        EntityFields: [field('Name'), field('Values', { Encrypt: true, EncryptionKeyID: 'k', AllowDecryptInAPI: true })],
    });
}

/** The history entity, readable by the caller. */
function recordChangesEntity(): EntityInfo {
    const fields = ['ID', 'EntityID', 'ChangesJSON', 'ChangesDescription', 'FullRecordJSON']
        .map(name => ({ Name: name, CodeName: name }));
    return {
        ID: 'E6000000-0000-0000-0000-0000000000RC',
        Name: 'MJ: Record Changes',
        SchemaName: '__mj',
        BaseView: 'vwRecordChanges',
        Fields: fields,
        PrimaryKeys: [fields[0]],
        FirstPrimaryKey: fields[0],
        FieldByName: (n: string) => fields.find(f => f.Name.toLowerCase() === n.trim().toLowerCase()),
        DatetimeFields: [],
        ExternalDataSourceID: null,
        UserViewMaxRows: 0,
        AuditViewRuns: false,
        GetUserPermisions: () => ({ CanRead: true }),
        GetUserRowLevelSecurityWhereClause: () => '',
    } as unknown as EntityInfo;
}

function storedRow(): Record<string, unknown> {
    return {
        ID: 'rc-1',
        EntityID: SECRETS_ID,
        ChangesJSON: JSON.stringify({ Values: { field: 'Values', oldValue: 'a', newValue: CLEAR } }),
        ChangesDescription: `Values changed from a to ${CLEAR}`,
        FullRecordJSON: JSON.stringify({ Name: 'n', Values: CLEAR }),
    };
}

const user = () => new UserInfo(null as unknown as IMetadataProvider, { ID: 'U1', Email: 'u1@example.com' });

describe('GenericDatabaseProvider — Record Changes reads', () => {
    beforeEach(() => ClearAllDataHooks());
    afterEach(() => {
        ClearAllDataHooks();
        SetSystemUserLookup(null);
    });

    it('masks encrypted field values in a RunView of history', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);

        const result = await provider.RunViewAs({ EntityName: 'MJ: Record Changes' }, user());

        expect(result.Success).toBe(true);
        expect(JSON.stringify(result.Results)).not.toContain(CLEAR);
        expect(JSON.parse(result.Results[0].FullRecordJSON)).toEqual({ Name: 'n', Values: ENCRYPTED_SENTINEL });
    });

    it('selects EntityID for a read that lists only payload columns', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);

        const result = await provider.RunViewAs({ EntityName: 'MJ: Record Changes', Fields: ['FullRecordJSON'] }, user());

        expect(provider.ExecutedSQL[0]).toContain('[EntityID]');
        expect(JSON.parse(result.Results[0].FullRecordJSON)).toEqual({ Name: 'n', Values: ENCRYPTED_SENTINEL });
    });

    it('masks rows that a single-record load post-processes', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], []);

        const rows = await provider.LoadRowsAs([storedRow()], recordChangesEntity(), user());

        expect(JSON.stringify(rows)).not.toContain(CLEAR);
    });

    it('masks the rows of a record history lookup', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);

        const rows = await provider.GetRecordChanges('Secrets', CompositeKey.FromID('s-1'), user());

        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain(CLEAR);
    });

    it('reads history as stored through the public RunView for server code that asks for it', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);
        const params = { EntityName: 'MJ: Record Changes', ResultType: 'simple', [ReadStoredRecordChangePayloads]: true } as RunViewParams;

        const result = await provider.RunView(params, user());

        expect(result.Success).toBe(true);
        expect(result.Results[0].FullRecordJSON).toBe(storedRow().FullRecordJSON);
    });

    it('reads history as stored for server code that asks for it', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);
        const params = { EntityName: 'MJ: Record Changes', [ReadStoredRecordChangePayloads]: true } as RunViewParams;

        const result = await provider.RunViewAs(params, user());

        expect(result.Results[0].FullRecordJSON).toBe(storedRow().FullRecordJSON);
    });

    it('refuses aggregates on history for a caller other than the system user', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);
        const params = { EntityName: 'MJ: Record Changes', Aggregates: [{ expression: 'MAX(FullRecordJSON)', alias: 'Latest' }] } as RunViewParams;

        const result = await provider.RunViewAs(params, user());

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain("Aggregates are not available on entity 'MJ: Record Changes'");
        expect(provider.ExecutedSQL).toHaveLength(0);
    });

    it('refuses aggregates on history through the cache-check read', async () => {
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);
        const params = { EntityName: 'MJ: Record Changes', Aggregates: [{ expression: 'MAX(FullRecordJSON)', alias: 'Latest' }] } as RunViewParams;

        const response = await provider.RunViewsWithCacheCheck([{ params }], user());

        expect(response.results[0].status).toBe('error');
        expect(response.results[0].errorMessage).toContain("Aggregates are not available on entity 'MJ: Record Changes'");
        expect(provider.ExecutedSQL.join('\n')).not.toContain('MAX(');
    });

    it('runs aggregates on history for the system user', async () => {
        const system = user();
        SetSystemUserLookup(() => system);
        const provider = new HistoryTestProvider([recordChangesEntity(), secretsEntity()], [storedRow()]);
        const params = { EntityName: 'MJ: Record Changes', Aggregates: [{ expression: 'COUNT(*)', alias: 'Total' }] } as RunViewParams;

        const result = await provider.RunViewAs(params, system);

        expect(result.ErrorMessage ?? '').not.toContain('Aggregates are not available');
        expect(provider.ExecutedSQL.some(sql => sql.includes('COUNT(*)'))).toBe(true);
    });
});
