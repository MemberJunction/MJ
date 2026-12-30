import { describe, it, expect, vi } from 'vitest';
import {
    BaseEntity,
    DatabaseProviderBase,
    EntityInfo,
    EntitySaveOptions,
    EntityTransactionScope,
    ExecuteSQLOptions,
    ProviderConfigDataBase,
    ProviderType,
    RunQueryParams,
    RunQueryResult,
    RunViewParams,
    RunViewResult,
    SaveContext,
    SaveSQLResult,
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    UserInfo,
} from '../index';

class TestTransactionGroup extends TransactionGroupBase {
    private scope: EntityTransactionScope | null = null;

    constructor(private readonly provider: EnlistmentTestProvider) {
        super();
    }

    protected override BeginGroupTransaction(): Promise<void> {
        return this.provider.BeginEntityTransaction().then((s) => {
            this.scope = s;
        });
    }

    protected override async CommitGroupTransaction(): Promise<void> {
        const s = this.scope;
        this.scope = null;
        if (s) {
            await s.Commit();
        }
    }

    protected override async RollbackGroupTransaction(): Promise<void> {
        const s = this.scope;
        this.scope = null;
        if (s) {
            await s.Rollback();
        }
    }

    protected async HandleSubmit(): Promise<TransactionResult[]> {
        return this.PendingTransactions.map((item) => {
            this.provider.RecordGroupSql();
            return new TransactionResult(item, { ID: 'db-generated-id-99', Name: 'Saved Order' }, true);
        });
    }
}

class EnlistmentTestProvider extends DatabaseProviderBase {
    public EnlistSave = false;
    public FailDurableHook = false;
    public SqlError: Error | null = null;
    /** The insert runs, but no row comes back: what a policy that hides the new row looks like. */
    public ReturnNoRow = false;
    public readonly Events: string[] = [];
    public ObservedPkInDurableHook: string | null = null;
    private txDepth = 0;

    public RecordGroupSql(): void {
        this.Events.push(`group-sql:tx=${this.txDepth}`);
    }

    protected get ProviderType(): ProviderType { return ProviderType.Database; }
    protected get AllowRefresh(): boolean { return false; }
    public override get InstanceConnectionString(): string { return 'test://durable'; }
    protected async ConfigCheck(): Promise<boolean> { return true; }

    public override async BeginTransaction(): Promise<void> {
        this.txDepth++;
        this.Events.push(`begin:${this.txDepth}`);
    }
    public override async CommitTransaction(): Promise<void> {
        this.Events.push(`commit:${this.txDepth}`);
        this.txDepth--;
    }
    public override async RollbackTransaction(): Promise<void> {
        this.Events.push(`rollback:${this.txDepth}`);
        this.txDepth--;
    }

    public override async BeginEntityTransaction(): Promise<EntityTransactionScope> {
        await this.BeginTransaction();
        let settled = false;
        return {
            IsNested: this.txDepth > 1,
            Commit: async () => {
                if (!settled) {
                    settled = true;
                    await this.CommitTransaction();
                }
            },
            Rollback: async () => {
                if (!settled) {
                    settled = true;
                    await this.RollbackTransaction();
                }
            },
        };
    }

    protected override async ShouldEnlistSaveInTransaction(): Promise<boolean> {
        return this.EnlistSave;
    }

    protected override async OnDurableAfterSaveExecute(
        entity: BaseEntity,
        _user: UserInfo,
        _options: EntitySaveOptions,
        _context: SaveContext,
    ): Promise<void> {
        this.ObservedPkInDurableHook = entity.PrimaryKey.ToConcatenatedString();
        this.Events.push(`durable-after-save:tx=${this.txDepth}`);
        if (this.FailDurableHook) {
            throw new Error('durable outbox write failed');
        }
    }

    protected override OnAfterSaveExecute(): void {
        this.Events.push(`inline-after-save:tx=${this.txDepth}`);
    }

    protected override async GenerateSaveSQL(): Promise<SaveSQLResult> {
        return { fullSQL: 'INSERT INTO Orders OUTPUT INSERTED.* VALUES (@p0)', parameters: ['val'] };
    }

    protected override GenerateDeleteSQL(): { fullSQL: string } {
        return { fullSQL: 'DELETE FROM Orders' };
    }

    protected override async CheckRecordRLS(): Promise<boolean> { return true; }
    protected override async CheckCreateRLS(): Promise<boolean> { return true; }
    protected override async CheckUpdateRLSPostImage(): Promise<boolean> { return true; }
    public override QuoteIdentifier(name: string): string { return `[${name}]`; }
    public override QuoteSchemaAndView(schemaName: string, objectName: string): string { return `[${schemaName}].[${objectName}]`; }
    protected override get UUIDFunctionPattern(): RegExp { return /^NEWID\(\)$/i; }
    protected override get DBDefaultFunctionPattern(): RegExp { return /^GETUTCDATE\(\)$/i; }
    protected override async InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
        return { QueryID: '', QueryName: '', Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    }
    protected override BuildChildDiscoverySQL(): string { return ''; }
    protected override BuildHardLinkDependencySQL(): string { return ''; }
    protected override BuildSoftLinkDependencySQL(): string { return ''; }
    protected override BuildRecordChangeSQL(): { sql: string; parameters?: string[] } | null { return null; }
    protected override BuildSiblingRecordChangeSQL(): string { return ''; }

    public override async ExecuteSQL<T>(
        _sql?: string,
        _parameters?: string[] | number[] | boolean[] | null,
        _options?: ExecuteSQLOptions,
        _contextUser?: UserInfo,
    ): Promise<Array<T>> {
        this.Events.push(`sql:tx=${this.txDepth}`);
        if (this.SqlError) {
            throw this.SqlError;
        }
        if (this.ReturnNoRow) return [];
        const row: Record<string, string> = { ID: 'db-generated-id-99', Name: 'Saved Order' };
        return [row as T];
    }

    public override async ExecuteSQLBatch(): Promise<Record<string, string>[][]> { return []; }
    protected async InternalRunView<T>(_params: RunViewParams, _contextUser?: UserInfo): Promise<RunViewResult<T>> {
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    }
    protected async InternalRunViews<T>(_params: RunViewParams[], _contextUser?: UserInfo): Promise<RunViewResult<T>[]> { return []; }
    protected async InternalRunQuery(_params: RunQueryParams, _contextUser?: UserInfo): Promise<RunQueryResult> {
        return { QueryID: '', QueryName: '', Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    }
    protected async InternalRunQueries(_params: RunQueryParams[], _contextUser?: UserInfo): Promise<RunQueryResult[]> { return []; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('unused'); }
    public async ExecuteTransaction(_items: TransactionItem[]): Promise<TransactionResult[]> { return []; }
    public async GetCurrentUser(): Promise<UserInfo> { return new UserInfo(this, { ID: 'u1', Name: 'Test', Email: 't@e.com', UserRoles: [] }); }
    protected createConfigData(): ProviderConfigDataBase { return new ProviderConfigDataBase({}, '__mj'); }
}

class FakeOrderEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
}

function createFakeNewEntity(provider: DatabaseProviderBase): BaseEntity {
    const entityInfo = new EntityInfo({
        ID: 'ent-orders',
        Name: 'Orders',
        BaseTable: 'Order',
        BaseView: 'vwOrders',
        SchemaName: '__mj',
        TrackRecordChanges: false,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EntityFields: [
            { ID: 'f1', EntityID: 'ent-orders', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
            { ID: 'f2', EntityID: 'ent-orders', Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: false },
        ],
    });
    const entity = new FakeOrderEntity(entityInfo, provider);
    const nameField = entity.GetFieldByName('Name');
    if (nameField) {
        nameField.Value = 'Draft Order';
    }
    return entity;
}

describe('DatabaseProviderBase durable after-save transactional enlistment', () => {
    it('skips BeginEntityTransaction when ShouldEnlistSaveInTransaction returns false', async () => {
        const provider = new EnlistmentTestProvider();
        provider.EnlistSave = false;
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });
        const entity = createFakeNewEntity(provider);

        await provider.Save(entity, user, new EntitySaveOptions());
        expect(provider.Events).toEqual(['sql:tx=0', 'inline-after-save:tx=0']);
    });

    it('wraps ExecuteSQL and OnDurableAfterSaveExecute inside BeginEntityTransaction and populates DB-generated PKs before durable submission', async () => {
        const provider = new EnlistmentTestProvider();
        provider.EnlistSave = true;
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });
        const entity = createFakeNewEntity(provider);

        await provider.Save(entity, user, new EntitySaveOptions());
        expect(provider.Events).toEqual([
            'begin:1',
            'sql:tx=1',
            'durable-after-save:tx=1',
            'commit:1',
            'inline-after-save:tx=0',
        ]);
        expect(provider.ObservedPkInDurableHook).toBe('ID|db-generated-id-99');
    });

    it('hands a failed save SQL call to logSaveFailure, which keeps a duplicate key out of the log as a batch (#7316)', async () => {
        const provider = new EnlistmentTestProvider();
        const failure = new Error('Violation of UNIQUE KEY constraint');
        provider.SqlError = failure;
        const logSaveFailure = vi
            .spyOn(provider as unknown as { logSaveFailure(e: unknown, entity: BaseEntity): void }, 'logSaveFailure')
            .mockImplementation(() => undefined);
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });
        const entity = createFakeNewEntity(provider);

        await expect(provider.Save(entity, user, new EntitySaveOptions())).rejects.toBe(failure);
        expect(logSaveFailure).toHaveBeenCalledTimes(1);
        expect(logSaveFailure).toHaveBeenCalledWith(failure, entity);
    });

    it('marks a create whose row did not come back, because the row may be stored (#7921)', async () => {
        const provider = new EnlistmentTestProvider();
        vi.spyOn(provider as unknown as { logSaveFailure(e: unknown, entity: BaseEntity): void }, 'logSaveFailure').mockImplementation(() => undefined);
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });

        provider.ReturnNoRow = true;
        const hidden = createFakeNewEntity(provider);
        await expect(provider.Save(hidden, user, new EntitySaveOptions())).rejects.toThrow('no rows returned');
        expect(hidden.LatestResult?.CreatedRowNotReturned).toBe(true);

        provider.SqlError = new Error('Timeout');
        const failed = createFakeNewEntity(provider);
        await expect(provider.Save(failed, user, new EntitySaveOptions())).rejects.toThrow('Timeout');
        expect(failed.LatestResult?.CreatedRowNotReturned).toBeFalsy();
    });

    it('rolls back the entity transaction when OnDurableAfterSaveExecute throws', async () => {
        const provider = new EnlistmentTestProvider();
        provider.EnlistSave = true;
        provider.FailDurableHook = true;
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });
        const entity = createFakeNewEntity(provider);

        await expect(provider.Save(entity, user, new EntitySaveOptions())).rejects.toThrow('durable outbox write failed');
        expect(provider.Events).toEqual([
            'begin:1',
            'sql:tx=1',
            'durable-after-save:tx=1',
            'rollback:1',
        ]);
    });

    it('hydrates DB-generated PKs and awaits OnDurableAfterSaveExecute inside a TransactionGroup save callback before OnAfterSaveExecute', async () => {
        const provider = new EnlistmentTestProvider();
        provider.EnlistSave = true;
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });
        const entity = createFakeNewEntity(provider);
        // Memoize entity.PrimaryKey while ID is still null to ensure hydration refreshes it
        expect(entity.PrimaryKey.KeyValuePairs[0]?.Value).toBeNull();

        const tg = new TestTransactionGroup(provider);
        entity.TransactionGroup = tg;

        expect(await provider.Save(entity, user, new EntitySaveOptions())).toBe(true);
        expect(provider.Events).toEqual([]);

        const submitted = await tg.Submit();
        expect(submitted).toBe(true);

        expect(provider.ObservedPkInDurableHook).toBe('ID|db-generated-id-99');
        expect(provider.Events).toEqual([
            'begin:1',
            'group-sql:tx=1',
            'durable-after-save:tx=1',
            'commit:1',
            'inline-after-save:tx=0',
        ]);
        expect(tg.Status).toBe('Complete');
    });

    it('fails TransactionGroup.Submit, skips OnAfterSaveExecute, and rolls back the group transaction when OnDurableAfterSaveExecute throws', async () => {
        const provider = new EnlistmentTestProvider();
        provider.EnlistSave = true;
        provider.FailDurableHook = true;
        const user = new UserInfo(provider, { ID: 'u1', Name: 'Admin', Email: 'admin@example.com', UserRoles: [] });
        const entity = createFakeNewEntity(provider);

        const tg = new TestTransactionGroup(provider);
        entity.TransactionGroup = tg;

        expect(await provider.Save(entity, user, new EntitySaveOptions())).toBe(true);

        const submitted = await tg.Submit();

        expect(submitted).toBe(false);
        expect(tg.Status).toBe('Failed');
        expect(provider.Events).toEqual([
            'begin:1',
            'group-sql:tx=1',
            'durable-after-save:tx=1',
            'rollback:1',
        ]);
        expect(entity.LatestResult?.Success).toBe(false);
        expect(entity.LatestResult?.Message).toBe('The record could not be saved due to a database constraint or write error.');
    });
});
