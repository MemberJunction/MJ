import { describe, it, expect, beforeEach } from 'vitest';
import {
    BaseEntity,
    BaseEntityResult,
    DatabaseProviderBase,
    DeleteSQLResult,
    EntityDeleteOptions,
    EntityInfo,
    EntityMergeOptions,
    EntityMergeResult,
    EntityPermissionType,
    EntityRecordNameInput,
    EntityRecordNameResult,
    EntitySaveOptions,
    ExecuteSQLOptions,
    IMetadataProvider,
    Metadata,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    QueryInfo,
    RunQuerySQLFilterManager,
    SaveContext,
    SaveSQLResult,
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    TransactionVariable,
    UserInfo,
} from '../index';

const testUser = new UserInfo(null, {
    ID: 'user-tx-fix',
    Name: 'Tx Tester',
    Email: 'tx@example.com',
    UserRoles: [],
});

function makeEntityInfo(name: string, autoIncrement = false): EntityInfo {
    return new EntityInfo({
        ID: `id-${name}`,
        Name: name,
        SchemaName: 'dbo',
        BaseTable: name,
        BaseView: `vw${name}`,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EntityFields: [
            {
                ID: `${name}-f1`,
                EntityID: `id-${name}`,
                Name: 'ID',
                Type: autoIncrement ? 'int' : 'uniqueidentifier',
                IsPrimaryKey: true,
                AutoIncrement: autoIncrement,
                ReadOnly: autoIncrement,
                AllowsNull: false,
                Sequence: 1,
            },
            {
                ID: `${name}-f2`,
                EntityID: `id-${name}`,
                Name: 'Name',
                Type: 'nvarchar',
                IsPrimaryKey: false,
                AllowsNull: true,
                AllowUpdateAPI: true,
                Sequence: 2,
            },
            {
                ID: `${name}-f3`,
                EntityID: `id-${name}`,
                Name: 'ParentID',
                Type: 'int',
                IsPrimaryKey: false,
                AllowsNull: true,
                AllowUpdateAPI: true,
                Sequence: 3,
            },
        ],
    });
}

class TestTxEntity extends BaseEntity {
    public override CheckPermissions(_type: EntityPermissionType, _throwError: boolean): boolean {
        return true;
    }
}

class HarnessTxGroup extends TransactionGroupBase {
    public Events: string[] = [];
    public HandleSubmitImpl: () => Promise<TransactionResult[]> = async () =>
        this.PendingTransactions.map(t => new TransactionResult(t, { ID: 101, Name: 'OK' }, true));
    public CommitError: Error | null = null;

    protected override BeginGroupTransaction(): Promise<void> {
        this.Events.push('begin');
        return Promise.resolve();
    }

    protected override async HandleSubmit(): Promise<TransactionResult[]> {
        this.Events.push('execute');
        return this.HandleSubmitImpl();
    }

    protected override async CommitGroupTransaction(): Promise<void> {
        if (this.CommitError) {
            throw this.CommitError;
        }
        this.Events.push('commit');
    }

    protected override async RollbackGroupTransaction(): Promise<void> {
        this.Events.push('rollback');
    }

    public InvokeSetEntityValuesFromVariables(entity: BaseEntity): number {
        return this.SetEntityValuesFromVariables(entity);
    }

    public InvokeSetVariableValuesFromEntity(entity: BaseEntity, queryResults: unknown): number {
        return this.SetVariableValuesFromEntity(entity, queryResults);
    }
}

class TxTestDatabaseProvider extends DatabaseProviderBase {
    public Group = new HarnessTxGroup();
    public HookEvents: Array<{ hook: string; pk: unknown }> = [];
    public DurableError: Error | null = null;

    protected get UUIDPattern(): RegExp {
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    }
    protected get UUIDDefaultFunctionPattern(): RegExp {
        return /^\s*\(?\s*(newid|newsequentialid)\s*\(\s*\)\s*\)?\s*$/i;
    }
    public get PlatformKey(): 'sqlserver' { return 'sqlserver'; }
    public QuoteIdentifier(n: string): string { return `[${n}]`; }
    public QuoteSchemaAndView(s: string, v: string): string { return `[${s}].[${v}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    public async ExecuteSQL<T>(): Promise<T[]> { return []; }
    public async BeginTransaction(): Promise<void> {}
    public async CommitTransaction(): Promise<void> {}
    public async RollbackTransaction(): Promise<void> {}
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> {
        return { fullSQL: 'EXEC spSave', simpleSQL: 'EXEC spSave', parameters: null };
    }
    protected async GenerateDeleteSQL(): Promise<DeleteSQLResult> {
        return { fullSQL: 'EXEC spDelete', simpleSQL: 'EXEC spDelete', parameters: null };
    }
    public async GetEntityRecordName(): Promise<string> { return ''; }
    public async GetEntityRecordNames(): Promise<EntityRecordNameResult[]> { return []; }
    public async CreateTransactionGroup(): Promise<TransactionGroupBase> { return this.Group; }
    public async GetCurrentUser(): Promise<UserInfo> { return testUser; }
    public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { return new PotentialDuplicateResponse(); }
    public async MergeRecords(_r: unknown, _u?: UserInfo, _o?: EntityMergeOptions): Promise<EntityMergeResult> {
        return new EntityMergeResult();
    }
    protected get QuerySQLFilterManager(): RunQuerySQLFilterManager {
        throw new Error('not needed');
    }
    protected async ExecuteQueryFromSpec(): Promise<{ Results: Record<string, unknown>[]; RowCount: number }> {
        return { Results: [], RowCount: 0 };
    }
    protected async InternalRunQuery(): Promise<{ Results: Record<string, unknown>[]; RowCount: number }> {
        return { Results: [], RowCount: 0 };
    }
    protected override async ShouldEnlistSaveInTransaction(): Promise<boolean> {
        return true;
    }
    protected override async CheckCreateRLS(): Promise<boolean> {
        return true;
    }
    protected override async CheckRecordRLS(): Promise<boolean> {
        return true;
    }
    protected override async CheckUpdateRLSPostImage(): Promise<boolean> {
        return true;
    }
    protected override async OnDurableAfterSaveExecute(entity: BaseEntity): Promise<void> {
        const pk = entity.FirstPrimaryKey?.Value;
        this.HookEvents.push({ hook: 'OnDurableAfterSaveExecute', pk });
        this.Group.Events.push(`durable:${pk}`);
        if (this.DurableError) {
            throw this.DurableError;
        }
    }
    protected override OnAfterSaveExecute(entity: BaseEntity): void {
        const pk = entity.FirstPrimaryKey?.Value;
        this.HookEvents.push({ hook: 'OnAfterSaveExecute', pk });
        this.Group.Events.push(`afterSave:${pk}`);
    }
    protected override OnAfterDeleteExecute(entity: BaseEntity): void {
        const pk = entity.FirstPrimaryKey?.Value;
        this.HookEvents.push({ hook: 'OnAfterDeleteExecute', pk });
        this.Group.Events.push(`afterDelete:${pk}`);
    }
}

describe('TransactionGroupBase state, preprocessing, and retry fixes (PR B)', () => {
    let provider: TxTestDatabaseProvider;

    beforeEach(() => {
        provider = new TxTestDatabaseProvider();
        Metadata.Provider = provider as unknown as IMetadataProvider;
        BaseEntity.Provider = provider;
    });

    // BE-S3-010
    it('BE-S3-010: Submit(true) retry preserves _inTransactionAfterSaveHooks registered before initial failed Submit()', async () => {
        const info = makeEntityInfo('WidgetA');
        const entity = new TestTxEntity(info);
        entity.ContextCurrentUser = testUser;
        entity.NewRecord();

        const tg = provider.Group;
        const hookRuns: unknown[] = [];
        tg.AddTransaction(new TransactionItem(entity, 'Create', 'SQL', null, {}, () => {}));
        tg.RegisterInTransactionAfterSave(entity, async (res) => {
            hookRuns.push(res);
        });

        let attempt = 0;
        tg.HandleSubmitImpl = async () => {
            attempt++;
            if (attempt === 1) {
                return [new TransactionResult(tg['PendingTransactions'][0], new Error('transient fail'), false)];
            }
            return [new TransactionResult(tg['PendingTransactions'][0], { ID: 'ok-2' }, true)];
        };

        expect(await tg.Submit()).toBe(false);
        expect(tg.Status).toBe('Failed');
        expect(hookRuns).toHaveLength(0);

        expect(await tg.Submit(true)).toBe(true);
        expect(tg.Status).toBe('Complete');
        expect(hookRuns).toEqual([{ ID: 'ok-2' }]);
    });

    // BE-S3-012
    it('BE-S3-012: waitForPreprocessing does not wipe concurrently registered preprocessing entities before they finish', async () => {
        const info = makeEntityInfo('PreItem');
        const e1 = new TestTxEntity(info);
        const e2 = new TestTxEntity(info);
        const tg = provider.Group;

        tg.RegisterPreprocessing(e1);
        tg.AddTransaction(new TransactionItem(e1, 'Create', 'SQL1', null, {}, () => {}));

        let e2Ready = false;
        let sawE2ReadyAtHandleSubmit = false;
        tg.HandleSubmitImpl = async () => {
            sawE2ReadyAtHandleSubmit = e2Ready;
            return tg['PendingTransactions'].map(t => new TransactionResult(t, { ID: '1' }, true));
        };

        const submitPromise = tg.Submit();
        await Promise.resolve();

        // While Submit is awaiting e1, register e2 for preprocessing
        tg.RegisterPreprocessing(e2);
        // Complete e1 first
        e1.RaiseReadyForTransaction();
        await new Promise(r => setTimeout(r, 15));

        // Submit must STILL be waiting on e2!
        expect(sawE2ReadyAtHandleSubmit).toBe(false);

        e2Ready = true;
        e2.RaiseReadyForTransaction();
        expect(await submitPromise).toBe(true);
        expect(sawE2ReadyAtHandleSubmit).toBe(true);
    });

    // BE-S3-013
    it('BE-S3-013: preprocessing failure/timeout rejects waitForPreprocessing cleanly and transitions Status to Failed without deadlocking or leaking subscriptions', async () => {
        const info = makeEntityInfo('PreFail');
        const e1 = new TestTxEntity(info);
        const tg = provider.Group;

        tg.AddTransaction(new TransactionItem(e1, 'Create', 'SQL', null, {}, () => {}));
        tg.RegisterPreprocessing(e1);

        const submitPromise = tg.Submit();
        await Promise.resolve();

        // Signal preprocessing failure via FailPreprocessing
        (tg as unknown as { FailPreprocessing: (entity: BaseEntity, err: Error) => void }).FailPreprocessing(
            e1,
            new Error('preprocessing exploded')
        );

        const ok = await submitPromise;
        expect(ok).toBe(false);
        expect(tg.Status).toBe('Failed');

        // Timeout path: also rejects cleanly instead of hanging forever
        const tg2 = new HarnessTxGroup();
        (tg2 as unknown as { PreprocessingTimeoutMs: number }).PreprocessingTimeoutMs = 25;
        const e2 = new TestTxEntity(info);
        tg2.AddTransaction(new TransactionItem(e2, 'Create', 'SQL', null, {}, () => {}));
        tg2.RegisterPreprocessing(e2);

        const ok2 = await tg2.Submit();
        expect(ok2).toBe(false);
        expect(tg2.Status).toBe('Failed');
    });

    // BE-S3-014
    it('BE-S3-014: runInTransactionResults(results, false) isolates throwing failure callbacks so items are not double-invoked', async () => {
        const info = makeEntityInfo('CbItem');
        const e0 = new TestTxEntity(info);
        const e1 = new TestTxEntity(info);
        const tg = provider.Group;

        let e0FailCalls = 0;
        let e1FailCalls = 0;

        tg.AddTransaction(new TransactionItem(e0, 'Create', 'SQL0', null, {}, (_res, success) => {
            if (!success) e0FailCalls++;
        }));
        tg.AddTransaction(new TransactionItem(e1, 'Create', 'SQL1', null, {}, (_res, success) => {
            if (!success) {
                e1FailCalls++;
                throw new Error('item 1 failure callback blew up');
            }
        }));

        tg.HandleSubmitImpl = async () => [
            new TransactionResult(tg['PendingTransactions'][0], { ID: '0' }, true),
            new TransactionResult(tg['PendingTransactions'][1], new Error('sql error'), false),
        ];

        const ok = await tg.Submit();
        expect(ok).toBe(false);
        expect(tg.Status).toBe('Failed');
        expect(e0FailCalls).toBe(1);
        expect(e1FailCalls).toBe(1);
    });

    // BE-S3-015
    it('BE-S3-015: rollback resets TransactionVariable processed state and reverts entity fields mutated by SetEntityValuesFromVariables', async () => {
        const infoA = makeEntityInfo('VarEntityA', true);
        const infoB = makeEntityInfo('VarEntityB', true);
        const entityA = new TestTxEntity(infoA);
        const entityB = new TestTxEntity(infoB);
        entityA.NewRecord();
        entityB.NewRecord();
        expect(entityB.Get('ParentID')).toBeNull();

        const tg = provider.Group;
        const defVar = new TransactionVariable('A_ID', entityA, 'ID', 'Define');
        const useVar = new TransactionVariable('A_ID', entityB, 'ParentID', 'Use');
        tg.AddVariable(defVar);
        tg.AddVariable(useVar);

        tg.AddTransaction(new TransactionItem(entityA, 'Create', 'SQL_A', null, {}, () => {}));
        tg.AddTransaction(new TransactionItem(entityB, 'Create', 'SQL_B', null, {}, () => {}));

        let attempt = 0;
        tg.HandleSubmitImpl = async () => {
            attempt++;
            if (attempt === 1) {
                // Simulate Item 0 succeeding with ID 101, Item 1 consuming variable then failing
                tg.InvokeSetVariableValuesFromEntity(entityA, { ID: 101 });
                tg.InvokeSetEntityValuesFromVariables(entityB);
                expect(entityB.Get('ParentID')).toBe(101);
                return [
                    new TransactionResult(tg['PendingTransactions'][0], { ID: 101 }, true),
                    new TransactionResult(tg['PendingTransactions'][1], new Error('item 1 failed'), false),
                ];
            }
            // Attempt 2: verify variable is NOT still processed from rolled-back attempt 1!
            expect(defVar.IsProcessed).toBe(false);
            expect(() => tg.InvokeSetEntityValuesFromVariables(entityB)).toThrow(/never processed/i);
            tg.InvokeSetVariableValuesFromEntity(entityA, { ID: 202 });
            tg.InvokeSetEntityValuesFromVariables(entityB);
            return [
                new TransactionResult(tg['PendingTransactions'][0], { ID: 202 }, true),
                new TransactionResult(tg['PendingTransactions'][1], { ID: 303, ParentID: 202 }, true),
            ];
        };

        expect(await tg.Submit()).toBe(false);
        // After rollback, variable and entityB.ParentID MUST be reverted!
        expect(defVar.IsProcessed).toBe(false);
        expect(defVar.ProcessedValue).toBeUndefined();
        expect(entityB.Get('ParentID')).toBeNull();

        expect(await tg.Submit(true)).toBe(true);
        expect(entityB.Get('ParentID')).toBe(202);
    });

    // BE-S3-016
    it('BE-S3-016: reverts provider-hydrated PKs on rollback and runs OnAfterSaveExecute only after CommitGroupTransaction succeeds', async () => {
        const info = makeEntityInfo('AutoPkItem', true);
        const entity0 = new TestTxEntity(info);
        entity0.ContextCurrentUser = testUser;
        entity0.NewRecord();
        entity0.Set('Name', 'First');

        const entity1 = new TestTxEntity(info);
        entity1.ContextCurrentUser = testUser;
        entity1.NewRecord();
        entity1.Set('Name', 'Second');

        const tg = provider.Group;
        entity0.TransactionGroup = tg;
        entity1.TransactionGroup = tg;

        expect(await provider.Save(entity0, testUser, new EntitySaveOptions())).toBe(true);
        expect(await provider.Save(entity1, testUser, new EntitySaveOptions())).toBe(true);

        // Attempt 1: commit fails AFTER item 0 and item 1 callbacks hydrated PKs 101 & 102
        tg.HandleSubmitImpl = async () => [
            new TransactionResult(tg['PendingTransactions'][0], { ID: 101, Name: 'First' }, true),
            new TransactionResult(tg['PendingTransactions'][1], { ID: 102, Name: 'Second' }, true),
        ];
        tg.CommitError = new Error('commit failed');

        expect(await tg.Submit()).toBe(false);
        expect(tg.Status).toBe('Failed');
        // OnAfterSaveExecute must NOT have fired for the rolled-back commit!
        expect(provider.HookEvents.filter(h => h.hook === 'OnAfterSaveExecute')).toEqual([]);
        // Hydrated PKs must be reverted back to null!
        expect(entity0.FirstPrimaryKey?.Value).toBeNull();
        expect(entity1.FirstPrimaryKey?.Value).toBeNull();

        // Attempt 2 (retry): DB assigns new PKs 201 & 202 and commits cleanly
        provider.HookEvents = [];
        tg.Events = [];
        tg.CommitError = null;
        tg.HandleSubmitImpl = async () => [
            new TransactionResult(tg['PendingTransactions'][0], { ID: 201, Name: 'First' }, true),
            new TransactionResult(tg['PendingTransactions'][1], { ID: 202, Name: 'Second' }, true),
        ];

        expect(await tg.Submit(true)).toBe(true);
        expect(tg.Status).toBe('Complete');
        // Hooks must observe the NEW committed PKs (201, 202) — never rolled-back 101/102 —
        // and OnAfterSaveExecute must run AFTER commit!
        expect(provider.HookEvents).toEqual([
            { hook: 'OnDurableAfterSaveExecute', pk: 201 },
            { hook: 'OnDurableAfterSaveExecute', pk: 202 },
            { hook: 'OnAfterSaveExecute', pk: 201 },
            { hook: 'OnAfterSaveExecute', pk: 202 },
        ]);
        const commitIdx = tg.Events.indexOf('commit');
        expect(commitIdx).toBeGreaterThan(-1);
        expect(tg.Events.indexOf('afterSave:201')).toBeGreaterThan(commitIdx);
        expect(tg.Events.indexOf('afterSave:202')).toBeGreaterThan(commitIdx);
    });

    it('keeps a Define value the caller set before Submit(), and drops one a failed attempt produced', async () => {
        const source = new TestTxEntity(makeEntityInfo('Source', true));
        const target = new TestTxEntity(makeEntityInfo('Target', true));
        for (const entity of [source, target]) {
            entity.ContextCurrentUser = testUser;
            entity.NewRecord();
        }
        const tg = provider.Group;
        const callerSet = new TransactionVariable('callerSet', source, 'ID', 'Define');
        callerSet.ProcessedValue = 7;
        const produced = new TransactionVariable('produced', source, 'Name', 'Define');
        tg.AddVariable(callerSet);
        tg.AddVariable(produced);
        tg.AddVariable(new TransactionVariable('callerSet', target, 'ParentID', 'Use'));
        tg.AddTransaction(new TransactionItem(target, 'Create', 'SQL', null, {}, () => {}));

        const seenAtStart: Array<{ callerSet: unknown; produced: boolean }> = [];
        tg.HandleSubmitImpl = async () => {
            seenAtStart.push({ callerSet: callerSet.ProcessedValue, produced: produced.IsProcessed });
            tg.InvokeSetEntityValuesFromVariables(target);
            tg.InvokeSetVariableValuesFromEntity(source, { ID: 500, Name: 'from attempt' });
            const succeeds = seenAtStart.length > 1;
            return tg['PendingTransactions'].map(t => new TransactionResult(t, { ID: 1 }, succeeds));
        };

        expect(await tg.Submit()).toBe(false);
        expect(await tg.Submit(true)).toBe(true);
        expect(seenAtStart).toEqual([
            { callerSet: 7, produced: false },
            { callerSet: 7, produced: false },
        ]);
        expect(target.Get('ParentID')).toBe(7);
    });
});
