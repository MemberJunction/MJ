import { describe, it, expect } from 'vitest';
import {
    CompositeKey,
    DatabaseProviderBase,
    EntityInfo,
    type DatabasePlatform,
    type ExecuteSQLOptions,
    type IMetadataProvider,
    type PostCommitHookToken,
    type QueryParameterInfo,
    type SQLDialect,
    type SaveSQLResult,
    type UserInfo,
} from '@memberjunction/core';
import { MetadataProviderCapabilities } from '../metadata-provider-capabilities';

class FakeDatabaseProvider extends DatabaseProviderBase {
    public CreatedInstances = 0;
    public ReleasedInstances = 0;
    /** What happened on this provider and its independent instances, in order. */
    public Events: string[] = [];
    private epoch: number | null = null;

    constructor(private readonly platform: DatabasePlatform = 'sqlserver') {
        super();
    }

    public override get PlatformKey(): DatabasePlatform { return this.platform; }
    public override get Dialect(): SQLDialect { throw new Error('unused'); }
    protected override get UUIDFunctionPattern(): RegExp { return /^$/; }
    protected override get DefaultFunctionPattern(): RegExp { return /^$/; }
    public override QuoteIdentifier(name: string): string { return this.platform === 'postgresql' ? `"${name}"` : `[${name}]`; }
    public override QuoteSchemaAndView(schema: string, name: string): string { return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(name)}`; }
    public override BuildParameterPlaceholder(index: number): string { return this.platform === 'postgresql' ? `$${index + 1}` : `@p${index}`; }
    public override EntityByName(name: string): EntityInfo | undefined {
        return name === 'Order Lines'
            ? new EntityInfo({ ID: 'ENT-OL', Name: name, SchemaName: 'sales', BaseTable: 'OrderLine', Fields: [] })
            : undefined;
    }
    public override async ExecuteSQL<T>(query?: string, parameters?: unknown[], _o?: ExecuteSQLOptions, user?: UserInfo): Promise<Array<T>> {
        this.Events.push(`${query} (${parameters?.join(', ')}) as ${user?.ID}`);
        return [];
    }
    public override async BeginTransaction(): Promise<void> { this.epoch = 1; this.Events.push('begin'); }
    public override async CommitTransaction(): Promise<void> { this.epoch = null; this.Events.push('commit'); }
    public override async RollbackTransaction(): Promise<void> { this.epoch = null; this.Events.push('rollback'); }
    public override CapturePostCommitToken(): PostCommitHookToken | null {
        return { Epoch: this.epoch };
    }
    protected override async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected override GenerateDeleteSQL(): string { return ''; }
    protected override BuildChildDiscoverySQL(): string { return ''; }
    protected override BuildHardLinkDependencySQL(): string { return ''; }
    protected override BuildSoftLinkDependencySQL(): string { return ''; }
    protected override async GetViewDefinition(): Promise<string | null> { return null; }
    protected override async GetScopedRecordPermission(): Promise<string | null> { return null; }
    protected override async GetStoredProcedureParameters(): Promise<QueryParameterInfo[]> { return []; }
    public override async CreateIndependentInstance(): Promise<DatabaseProviderBase> {
        this.CreatedInstances++;
        const instance = new FakeDatabaseProvider(this.platform);
        instance.Events = this.Events;
        instance.ReleaseIndependentInstance = async () => {
            this.ReleasedInstances++;
            this.Events.push('release');
        };
        return instance;
    }
}

describe('MetadataProviderCapabilities', () => {
    it('identifies transactional vs non-transactional providers', () => {
        const dbProvider = new FakeDatabaseProvider();
        const clientProvider = {} as IMetadataProvider;
        expect(MetadataProviderCapabilities.IsTransactionalProvider(dbProvider)).toBe(true);
        expect(MetadataProviderCapabilities.IsTransactionalProvider(clientProvider)).toBe(false);
    });

    it('runs isolated work on an independent instance for DatabaseProviderBase when not in a transaction, and releases it', async () => {
        const dbProvider = new FakeDatabaseProvider();
        let seenProvider: IMetadataProvider | undefined;
        const result = await MetadataProviderCapabilities.RunIsolated(dbProvider, async (unit) => {
            seenProvider = unit;
            return 'done';
        });
        expect(result).toBe('done');
        expect(seenProvider).not.toBe(dbProvider);
        expect(dbProvider.CreatedInstances).toBe(1);
        expect(dbProvider.ReleasedInstances).toBe(1);
    });

    it('reuses the caller provider when already inside a transaction or on a non-DatabaseProviderBase', async () => {
        const dbProvider = new FakeDatabaseProvider();
        await dbProvider.BeginTransaction();
        let seenInTx: IMetadataProvider | undefined;
        await MetadataProviderCapabilities.RunIsolated(dbProvider, async (unit) => {
            seenInTx = unit;
        });
        expect(seenInTx).toBe(dbProvider);
        expect(dbProvider.CreatedInstances).toBe(0);
        await dbProvider.CommitTransaction();

        const clientProvider = {} as IMetadataProvider;
        let seenClient: IMetadataProvider | undefined;
        await MetadataProviderCapabilities.RunIsolated(clientProvider, async (unit) => {
            seenClient = unit;
        });
        expect(seenClient).toBe(clientProvider);
    });

    describe('RunWithRowLock', () => {
        const KEY = new CompositeKey([{ FieldName: 'OrderID', Value: 7 }, { FieldName: 'LineNo', Value: 2 }]);
        const USER = { ID: 'user-1' } as UserInfo;
        const SQL_SERVER_LOCK =
            'SELECT [OrderID], [LineNo] FROM [sales].[OrderLine] WITH (UPDLOCK, ROWLOCK) WHERE [OrderID] = @p0 AND [LineNo] = @p1 (7, 2) as user-1';
        const POSTGRESQL_LOCK =
            'SELECT "OrderID", "LineNo" FROM "sales"."OrderLine" WHERE "OrderID" = $1 AND "LineNo" = $2 FOR UPDATE (7, 2) as user-1';

        it.each<[DatabasePlatform, string]>([
            ['sqlserver', SQL_SERVER_LOCK],
            ['postgresql', POSTGRESQL_LOCK],
        ])('locks the row before the work runs, in a transaction of its own (%s)', async (platform, lock) => {
            const dbProvider = new FakeDatabaseProvider(platform);
            const result = await MetadataProviderCapabilities.RunWithRowLock(dbProvider, 'Order Lines', KEY, USER, async (unit) => {
                expect(unit).not.toBe(dbProvider);
                dbProvider.Events.push('work');
                return 'done';
            });
            expect(result).toBe('done');
            expect(dbProvider.Events).toEqual(['begin', lock, 'work', 'commit', 'release']);
        });

        it('rolls back and passes the error on when the work fails', async () => {
            const dbProvider = new FakeDatabaseProvider();
            const work = MetadataProviderCapabilities.RunWithRowLock(dbProvider, 'Order Lines', KEY, USER, async () => {
                throw new Error('not saved');
            });
            await expect(work).rejects.toThrow('not saved');
            expect(dbProvider.Events).toEqual(['begin', SQL_SERVER_LOCK, 'rollback', 'release']);
        });

        it('runs the work on the provider itself when it is not a database provider', async () => {
            const clientProvider = {} as IMetadataProvider;
            const seen = await MetadataProviderCapabilities.RunWithRowLock(clientProvider, 'Order Lines', KEY, USER, async (unit) => unit);
            expect(seen).toBe(clientProvider);
        });
    });
});
