/**
 * Regression test for GitHub Issue #6800:
 * Metadata snapshot cache keys on database providers must be scoped by database identity
 * (`InstanceConnectionString`) so multiple server processes connected to different databases
 * sharing one Redis logical database cannot overwrite or read each other's snapshots.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
    DatabaseProviderBase,
    type DeleteSQLResult,
    type SaveSQLResult,
} from '../generic/databaseProviderBase';
import {
    AllMetadata,
    type DatasetItemFilterType,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityRecordNameInput,
    type EntityRecordNameResult,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type LocalStorageWriteOptions,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    type RunQueryResult,
} from '../generic/interfaces';
import { EntityInfo, type RecordDependency, type RecordMergeRequest, type RecordMergeResult } from '../generic/entityInfo';
import { type CompositeKey } from '../generic/compositeKey';
import { type QueryExecutionSpec } from '../generic/queryExecutionSpec';
import { type CacheChangedEvent, CacheCategory } from '../generic/localCacheManager';
import { type ScoredCandidate } from '../generic/scoring/ReciprocalRankFusion';
import { UserInfo } from '../generic/securityInfo';
import { type RunViewParams, type RunViewResult } from '../views/runView';
import { type TransactionGroupBase } from '../generic/transactionGroup';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

const SNAPSHOT_ROOT = '___MJCore_Metadata';
const SNAPSHOT_SUFFIXES = [
    `${SNAPSHOT_ROOT}_Timestamps`,
    `${SNAPSHOT_ROOT}_AllMetadata`,
    `${SNAPSHOT_ROOT}_Format`,
    `${SNAPSHOT_ROOT}_DatasetMembership`,
    `${SNAPSHOT_ROOT}_DatasetItems`,
] as const;

/**
 * In-memory shared storage that records every key written in the default category,
 * modeling two server processes connected to the same Redis logical database.
 */
class SharedKeyRecordingStore implements ILocalStorageProvider {
    public readonly SupportsCrossProcessPersistence = true;
    private readonly data = new Map<string, string>();

    public get DefaultKeys(): string[] {
        const prefix = `${CacheCategory.Default}:`;
        return [...this.data.keys()]
            .filter(key => key.startsWith(prefix))
            .map(key => key.slice(prefix.length));
    }

    public HasKey(key: string, category: string = CacheCategory.Default): boolean {
        return this.data.has(`${category}:${key}`);
    }

    public async GetItem<T = unknown>(key: string, category?: string): Promise<T | null> {
        const value = this.data.get(`${category || CacheCategory.Default}:${key}`);
        return (value ?? null) as T | null;
    }

    public async GetItems<T = unknown>(keys: string[], category?: string): Promise<Map<string, T | null>> {
        const out = new Map<string, T | null>();
        for (const key of keys) {
            out.set(key, await this.GetItem<T>(key, category));
        }
        return out;
    }

    public async SetItem<T = unknown>(key: string, value: T, category?: string, _options?: LocalStorageWriteOptions): Promise<void> {
        this.data.set(`${category || CacheCategory.Default}:${key}`, typeof value === 'string' ? value : JSON.stringify(value));
    }

    public async Remove(key: string, category?: string): Promise<void> {
        this.data.delete(`${category || CacheCategory.Default}:${key}`);
    }

    public async ClearCategory(category: string): Promise<void> {
        const prefix = `${category}:`;
        for (const key of [...this.data.keys()]) {
            if (key.startsWith(prefix)) {
                this.data.delete(key);
            }
        }
    }

    public async GetCategoryKeys(category: string): Promise<string[]> {
        const prefix = `${category}:`;
        return [...this.data.keys()]
            .filter(key => key.startsWith(prefix))
            .map(key => key.slice(prefix.length));
    }
}

/**
 * Minimal concrete DatabaseProviderBase subclass whose connection string and shared store
 * are controlled directly by the test.
 */
class ScopedDatabaseProvider extends DatabaseProviderBase {
    private static readonly uuidPattern = /^\s*newid\s*\(\s*\)\s*$/i;
    private static readonly defaultPattern = /^\s*getdate\s*\(\s*\)\s*$/i;

    constructor(
        private readonly connectionStringOrThrow: string | (() => string),
        private readonly store: ILocalStorageProvider,
    ) {
        super();
    }

    public get PrefixForTest(): string {
        return this.LocalStoragePrefix;
    }

    public SeedSnapshotState(entityName: string, memberEntities: string[], itemCode: string): void {
        const md = new AllMetadata();
        md.AllEntities = [
            new EntityInfo({
                ID: `entity-${entityName}`,
                Name: entityName,
                SchemaName: 'dbo',
                BaseTable: entityName,
                BaseView: `vw${entityName}`,
                EntityFields: [
                    { ID: `pk-${entityName}`, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                ],
            }),
        ];
        this.UpdateLocalMetadata(md);
        this.setInternalMetadataFields(memberEntities, [
            {
                Code: itemCode,
                EntityName: entityName,
                EntityID: `entity-${entityName}`,
                RowCount: 1,
                LatestUpdateDate: new Date('2026-12-01T00:00:00.000Z'),
            },
        ]);
    }

    private setInternalMetadataFields(
        memberEntities: string[],
        datasetItems: Array<{ Code: string; EntityName: string; EntityID?: string; RowCount?: number; LatestUpdateDate?: Date }>,
    ): void {
        const target = this as unknown as {
            _metadataDatasetEntityNames: Set<string>;
            _metadataDatasetItems: typeof datasetItems;
            _latestLocalMetadataTimestamps: Array<{ ID: string; Type: string; UpdatedAt: string; RowCount: number }>;
        };
        target._metadataDatasetEntityNames = new Set(memberEntities);
        target._metadataDatasetItems = datasetItems;
        target._latestLocalMetadataTimestamps = [
            { ID: 'ts-1', Type: 'All Entity Metadata', UpdatedAt: '2026-12-01T00:00:00.000Z', RowCount: 1 },
        ];
    }

    public async LoadSnapshotForTest(): Promise<void> {
        await this.LoadLocalMetadataFromStorage();
    }

    public override get InstanceConnectionString(): string {
        return typeof this.connectionStringOrThrow === 'function'
            ? this.connectionStringOrThrow()
            : this.connectionStringOrThrow;
    }

    public override get LocalStorageProvider(): ILocalStorageProvider {
        return this.store;
    }

    public override get DatabaseConnection(): Record<string, never> {
        return {};
    }

    protected override get AllowRefresh(): boolean {
        return false;
    }

    protected override get Metadata(): IMetadataProvider {
        return this;
    }

    protected override get UUIDFunctionPattern(): RegExp {
        return ScopedDatabaseProvider.uuidPattern;
    }

    protected override get DBDefaultFunctionPattern(): RegExp {
        return ScopedDatabaseProvider.defaultPattern;
    }

    public QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }

    public QuoteSchemaAndView(schema: string, obj: string): string {
        return `[${schema}].[${obj}]`;
    }

    protected BuildChildDiscoverySQL(): string {
        return '';
    }

    protected BuildHardLinkDependencySQL(): string {
        return '';
    }

    protected BuildSoftLinkDependencySQL(): string {
        return '';
    }

    protected async GenerateSaveSQL(): Promise<SaveSQLResult> {
        return { fullSQL: '' };
    }

    protected GenerateDeleteSQL(): DeleteSQLResult {
        return { fullSQL: '' };
    }

    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null {
        return null;
    }

    protected BuildSiblingRecordChangeSQL(): string {
        return '';
    }

    public async ExecuteSQL<T>(): Promise<Array<T>> {
        return [];
    }

    public async BeginTransaction(): Promise<void> {}
    public async CommitTransaction(): Promise<void> {}
    public async RollbackTransaction(): Promise<void> {}

    protected override async GetCurrentUser(): Promise<UserInfo> {
        const user = new UserInfo();
        user.ID = 'test-user-id';
        user.Name = 'Test User';
        return user;
    }

    protected override async InternalGetEntityRecordName(): Promise<string> {
        return '';
    }

    protected override async InternalGetEntityRecordNames(_info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> {
        return [];
    }

    public override async GetRecordFavoriteStatus(): Promise<boolean> {
        return false;
    }

    public override async SetRecordFavoriteStatus(): Promise<void> {}

    protected override async InternalRunView<T = Record<string, unknown>>(_params: RunViewParams): Promise<RunViewResult<T>> {
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    }

    protected override async InternalRunViews<T = Record<string, unknown>>(_params: RunViewParams[]): Promise<RunViewResult<T>[]> {
        return [];
    }

    protected override async InternalRunQuery(): Promise<RunQueryResult> {
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', QueryID: '', QueryName: '' };
    }

    protected override async InternalRunQueries(): Promise<RunQueryResult[]> {
        return [];
    }

    protected override async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }

    public override async GetRecordDependencies(_entityName: string, _compositeKey: CompositeKey): Promise<RecordDependency[]> {
        return [];
    }

    public override async GetRecordDuplicates(_params: PotentialDuplicateRequest): Promise<PotentialDuplicateResponse> {
        return new PotentialDuplicateResponse();
    }

    public override async MergeRecords(request: RecordMergeRequest): Promise<RecordMergeResult> {
        return { Success: true, OverallStatus: 'Success', RecordStatus: [], RecordMergeLogID: null, Request: request };
    }

    public override async GetDatasetByName(datasetName: string, _itemFilters?: DatasetItemFilterType[]): Promise<DatasetResultType> {
        return { DatasetID: 'ds-1', DatasetName: datasetName, Success: true, Status: 'Ready', LatestUpdateDate: new Date(), Results: [] };
    }

    public override async GetDatasetStatusByName(datasetName: string, _itemFilters?: DatasetItemFilterType[]): Promise<DatasetStatusResultType> {
        return { DatasetID: 'ds-1', DatasetName: datasetName, Success: true, Status: 'Ready', LatestUpdateDate: new Date(), EntityUpdateDates: [] };
    }

    public override async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('Not supported.');
    }

    protected override async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
        return [];
    }
}

class UnscopedProvider extends TestMetadataProvider {
    public get PrefixForTest(): string {
        return this.LocalStoragePrefix;
    }
}

describe('Issue #6800: DatabaseProviderBase metadata snapshot cache key scoping', () => {
    let sharedStore: SharedKeyRecordingStore;

    beforeEach(() => {
        sharedStore = new SharedKeyRecordingStore();
    });

    it('writes all five metadata snapshot keys under distinct database-scoped prefixes for SQL Server providers', async () => {
        const serverA = new ScopedDatabaseProvider('mssql://localhost:1433/db_546', sharedStore);
        const serverB = new ScopedDatabaseProvider('mssql://localhost:1433/db_505', sharedStore);

        serverA.SeedSnapshotState('EntityOnlyInA', ['MJ: Entities'], 'EntitiesA');
        await serverA.SaveLocalMetadataToStorage();
        const keysAfterA = new Set(sharedStore.DefaultKeys);

        serverB.SeedSnapshotState('EntityOnlyInB', ['MJ: Entities'], 'EntitiesB');
        await serverB.SaveLocalMetadataToStorage();
        const keysAfterB = new Set(sharedStore.DefaultKeys);

        expect(serverA.PrefixForTest).not.toBe('');
        expect(serverB.PrefixForTest).not.toBe('');
        expect(serverA.PrefixForTest).not.toBe(serverB.PrefixForTest);

        // Every one of the 5 snapshot keys must exist independently for both databases.
        for (const suffix of SNAPSHOT_SUFFIXES) {
            const keyA = serverA.PrefixForTest + suffix;
            const keyB = serverB.PrefixForTest + suffix;
            expect(keyA).not.toBe(keyB);
            expect(keyA).toContain(SNAPSHOT_ROOT);
            expect(keyB).toContain(SNAPSHOT_ROOT);
            expect(keyA.endsWith(suffix)).toBe(true);
            expect(keyB.endsWith(suffix)).toBe(true);
            expect(keysAfterA.has(keyA)).toBe(true);
            expect(keysAfterB.has(keyB)).toBe(true);
        }

        expect(keysAfterA.size).toBe(SNAPSHOT_SUFFIXES.length);
        expect(keysAfterB.size).toBe(SNAPSHOT_SUFFIXES.length * 2);

        // Reloading on fresh providers targeting each DB restores ONLY that DB's metadata.
        const readerA = new ScopedDatabaseProvider('mssql://localhost:1433/db_546', sharedStore);
        const readerB = new ScopedDatabaseProvider('mssql://localhost:1433/db_505', sharedStore);
        await readerA.LoadSnapshotForTest();
        await readerB.LoadSnapshotForTest();

        expect(readerA.Entities.map(e => e.Name)).toEqual(['EntityOnlyInA']);
        expect(readerB.Entities.map(e => e.Name)).toEqual(['EntityOnlyInB']);
    });

    it('isolates PostgreSQL providers connected to different databases sharing the same store', async () => {
        const pgA = new ScopedDatabaseProvider('postgresql://mj@localhost:5432/tenant_alpha', sharedStore);
        const pgB = new ScopedDatabaseProvider('postgresql://mj@localhost:5432/tenant_beta', sharedStore);

        pgA.SeedSnapshotState('PgEntityA', ['MJ: Entities'], 'ItemsA');
        pgB.SeedSnapshotState('PgEntityB', ['MJ: Entities'], 'ItemsB');
        await pgA.SaveLocalMetadataToStorage();
        await pgB.SaveLocalMetadataToStorage();

        expect(pgA.PrefixForTest).not.toBe(pgB.PrefixForTest);
        expect(sharedStore.DefaultKeys.length).toBe(SNAPSHOT_SUFFIXES.length * 2);

        const reloadA = new ScopedDatabaseProvider('postgresql://mj@localhost:5432/tenant_alpha', sharedStore);
        const reloadB = new ScopedDatabaseProvider('postgresql://mj@localhost:5432/tenant_beta', sharedStore);
        await reloadA.LoadSnapshotForTest();
        await reloadB.LoadSnapshotForTest();

        expect(reloadA.Entities.map(e => e.Name)).toEqual(['PgEntityA']);
        expect(reloadB.Entities.map(e => e.Name)).toEqual(['PgEntityB']);
    });

    it('prevents collisions between database names differing only by punctuation vs underscore', () => {
        const hyphenDb = new ScopedDatabaseProvider('mssql://localhost:1433/app-db', sharedStore);
        const underscoreDb = new ScopedDatabaseProvider('mssql://localhost:1433/app_db', sharedStore);
        const dotDb = new ScopedDatabaseProvider('mssql://localhost:1433/app.db', sharedStore);

        expect(hyphenDb.PrefixForTest).not.toBe(underscoreDb.PrefixForTest);
        expect(hyphenDb.PrefixForTest).not.toBe(dotDb.PrefixForTest);
        expect(underscoreDb.PrefixForTest).not.toBe(dotDb.PrefixForTest);
    });

    it('shares snapshot keys between two server processes connected to the same database', async () => {
        const conn = 'mssql://prod-sql:1433/shared_mj';
        const writer = new ScopedDatabaseProvider(conn, sharedStore);
        const reader = new ScopedDatabaseProvider(conn, sharedStore);

        writer.SeedSnapshotState('SharedEntity', ['MJ: Entities'], 'SharedItems');
        await writer.SaveLocalMetadataToStorage();
        await reader.LoadSnapshotForTest();

        expect(writer.PrefixForTest).toBe(reader.PrefixForTest);
        expect(reader.Entities.map(e => e.Name)).toEqual(['SharedEntity']);
    });

    it('matches IsMetadataChangeNotice only for the matching database timestamps key', () => {
        const serverA = new ScopedDatabaseProvider('mssql://localhost:1433/db_a', sharedStore);
        const serverB = new ScopedDatabaseProvider('mssql://localhost:1433/db_b', sharedStore);

        const noticeForB: CacheChangedEvent = {
            CacheKey: `${serverB.PrefixForTest}${SNAPSHOT_ROOT}_Timestamps`,
            Category: CacheCategory.Default,
            Action: 'set',
            Timestamp: Date.now(),
            SourceServerId: 'server-b',
        };

        expect(serverA.IsMetadataChangeNotice(noticeForB)).toBe(false);
        expect(serverB.IsMetadataChangeNotice(noticeForB)).toBe(true);
    });

    it('removes only the calling database snapshot on RemoveLocalMetadataFromStorage', async () => {
        const serverA = new ScopedDatabaseProvider('mssql://localhost:1433/db_a', sharedStore);
        const serverB = new ScopedDatabaseProvider('mssql://localhost:1433/db_b', sharedStore);

        serverA.SeedSnapshotState('EntityA', ['MJ: Entities'], 'ItemsA');
        serverB.SeedSnapshotState('EntityB', ['MJ: Entities'], 'ItemsB');
        await serverA.SaveLocalMetadataToStorage();
        await serverB.SaveLocalMetadataToStorage();

        await serverA.RemoveLocalMetadataFromStorage();

        for (const suffix of SNAPSHOT_SUFFIXES) {
            expect(sharedStore.HasKey(serverA.PrefixForTest + suffix)).toBe(false);
            expect(sharedStore.HasKey(serverB.PrefixForTest + suffix)).toBe(true);
        }
    });

    it('degrades safely to an empty prefix when InstanceConnectionString is empty, whitespace, or throws', () => {
        const emptyProvider = new ScopedDatabaseProvider('', sharedStore);
        const whitespaceProvider = new ScopedDatabaseProvider('   ', sharedStore);
        const throwingProvider = new ScopedDatabaseProvider(() => {
            throw new Error('Pool not initialized');
        }, sharedStore);

        expect(emptyProvider.PrefixForTest).toBe('');
        expect(whitespaceProvider.PrefixForTest).toBe('');
        expect(throwingProvider.PrefixForTest).toBe('');
    });

    it('keeps GetDatasetCacheKey unique across databases and datasets', () => {
        const serverA = new ScopedDatabaseProvider('mssql://localhost:1433/db_a', sharedStore);
        const serverB = new ScopedDatabaseProvider('mssql://localhost:1433/db_b', sharedStore);

        const keyA = serverA.GetDatasetCacheKey('MJ_Metadata');
        const keyB = serverB.GetDatasetCacheKey('MJ_Metadata');

        expect(keyA).not.toBe(keyB);
        expect(keyA).toContain(SNAPSHOT_ROOT);
        expect(keyA).toContain('__DATASET__MJ_Metadata');
        expect(keyB).toContain('__DATASET__MJ_Metadata');
    });

    it('strips credentials from URI and ADO.NET connection strings so secrets never enter cache keys', () => {
        // SQL Server ADO.NET style (User ID / Password)
        const adoA = new ScopedDatabaseProvider(
            'Server=db-a.example.com,1433;Database=MJProd;User ID=svc_admin;Password=SuperSecretA!;Encrypt=true',
            sharedStore,
        );
        const adoB = new ScopedDatabaseProvider(
            'Server=db-a.example.com,1433;Database=MJProd;Uid=other_user;Pwd=DifferentSecretB!',
            sharedStore,
        );
        const adoOtherDb = new ScopedDatabaseProvider(
            'Server=db-a.example.com,1433;Database=MJStaging;User ID=svc_admin;Password=SuperSecretA!;Encrypt=true',
            sharedStore,
        );

        for (const leaked of ['svc_admin', 'SuperSecretA', 'other_user', 'DifferentSecretB']) {
            expect(adoA.GetSafeConnectionIdentifier()).not.toContain(leaked);
            expect(adoA.PrefixForTest).not.toContain(leaked);
            expect(adoB.GetSafeConnectionIdentifier()).not.toContain(leaked);
            expect(adoB.PrefixForTest).not.toContain(leaked);
        }
        expect(adoA.GetSafeConnectionIdentifier()).toContain('db-a.example.com');
        expect(adoA.GetSafeConnectionIdentifier()).toContain('MJProd');
        expect(adoA.PrefixForTest).not.toBe(adoOtherDb.PrefixForTest);

        // PostgreSQL URI with user:secret@ and sensitive query params
        const pgSecret = new ScopedDatabaseProvider(
            'postgresql://mj_secret_user:TopSecretPass99@pg.internal:5432/tenant_alpha?password=QueryPass&access_token=Tok123&sslmode=require',
            sharedStore,
        );
        const pgRotated = new ScopedDatabaseProvider(
            'postgresql://mj_other_user:RotatedPass42@pg.internal:5432/tenant_alpha?sslmode=require',
            sharedStore,
        );
        const pgBeta = new ScopedDatabaseProvider(
            'postgresql://mj_secret_user:TopSecretPass99@pg.internal:5432/tenant_beta?sslmode=require',
            sharedStore,
        );

        for (const leaked of ['mj_secret_user', 'TopSecretPass99', 'QueryPass', 'Tok123', 'mj_other_user', 'RotatedPass42']) {
            expect(pgSecret.GetSafeConnectionIdentifier()).not.toContain(leaked);
            expect(pgSecret.PrefixForTest).not.toContain(leaked);
            expect(pgRotated.GetSafeConnectionIdentifier()).not.toContain(leaked);
            expect(pgRotated.PrefixForTest).not.toContain(leaked);
        }
        expect(pgSecret.GetSafeConnectionIdentifier()).toBe('postgresql://pg.internal:5432/tenant_alpha?sslmode=require');
        expect(pgSecret.PrefixForTest).toBe(pgRotated.PrefixForTest);
        expect(pgSecret.PrefixForTest).not.toBe(pgBeta.PrefixForTest);

        // ADO.NET quoted semicolon inside password must not leak trailing password fragment
        const quotedPwd = new ScopedDatabaseProvider(
            'Server=sql.internal;Database=AppDB;Pwd="abc;SecretTail99";Access Token=BearerXYZ;AccountKey=KeyABC',
            sharedStore,
        );
        for (const leaked of ['abc', 'SecretTail99', 'BearerXYZ', 'KeyABC']) {
            expect(quotedPwd.GetSafeConnectionIdentifier()).not.toContain(leaked);
            expect(quotedPwd.PrefixForTest).not.toContain(leaked);
        }
        expect(quotedPwd.GetSafeConnectionIdentifier()).toBe('Server=sql.internal;Database=AppDB');
    });

    it('strips username from PostgreSQLDataProvider-style user@host strings while keeping distinct DBs isolated', () => {
        const pg1 = new ScopedDatabaseProvider('postgresql://app_user_a@localhost:5432/db_one', sharedStore);
        const pg2 = new ScopedDatabaseProvider('postgresql://app_user_b@localhost:5432/db_one', sharedStore);
        const pg3 = new ScopedDatabaseProvider('postgresql://app_user_a@localhost:5432/db_two', sharedStore);

        expect(pg1.GetSafeConnectionIdentifier()).toBe('postgresql://localhost:5432/db_one');
        expect(pg1.PrefixForTest).toBe(pg2.PrefixForTest);
        expect(pg1.PrefixForTest).not.toBe(pg3.PrefixForTest);
    });

    it('leaves base ProviderBase.LocalStoragePrefix as empty string for non-database subclasses', () => {
        const unscoped = new UnscopedProvider();
        expect(unscoped.PrefixForTest).toBe('');
    });
});
