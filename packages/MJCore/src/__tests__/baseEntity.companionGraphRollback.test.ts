import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseEntity } from '../generic/baseEntity';
import { BaseRemotableOperation } from '../generic/baseRemotableOperation';
import { EntityInfo } from '../generic/entityInfo';
import {
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    ProviderConfigDataBase,
    ProviderType,
} from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import {
    SAVE_ENTITY_GRAPH_OPERATION_KEY,
    type SaveEntityGraphInput,
    type SaveEntityGraphOutput,
} from '../generic/saveEntityGraphOperation';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import { TransactionGroupBase, TransactionResult } from '../generic/transactionGroup';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

const ROLE_ID = 'role-graph-fixes-1';
const ORDER_ENTITY_ID = 'bbbb0001-0000-4000-8000-000000000001';
const LINE_ENTITY_ID = 'bbbb0001-0000-4000-8000-000000000002';
const ALLOC_ENTITY_ID = 'bbbb0001-0000-4000-8000-000000000003';
const PEER_ENTITY_ID = 'bbbb0001-0000-4000-8000-000000000004';
const ISA_PARENT_ID = 'bbbb0001-0000-4000-8000-000000000005';
const ISA_CHILD_ID = 'bbbb0001-0000-4000-8000-000000000006';

function makeUser(): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-graph-fix';
    u.Name = 'Graph Tester';
    u.Email = 'graph@example.com';
    u.IsActive = true;
    const role = new UserRoleInfo({ UserID: 'user-graph-fix', RoleID: ROLE_ID, Role: 'Admin' });
    (u as unknown as Record<string, unknown>)['_UserRoles'] = [role];
    return u;
}

function buildGraphMetadata() {
    const entities = [
        {
            ID: PEER_ENTITY_ID,
            Name: 'GraphPeers',
            SchemaName: 'dbo',
            BaseTable: 'GraphPeer',
            BaseView: 'vwGraphPeers',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'gp-1', EntityID: PEER_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'gp-2', EntityID: PEER_ENTITY_ID, Name: 'Label', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: PEER_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: ORDER_ENTITY_ID,
            Name: 'GraphOrders',
            SchemaName: 'dbo',
            BaseTable: 'GraphOrder',
            BaseView: 'vwGraphOrders',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'go-1', EntityID: ORDER_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'go-2', EntityID: ORDER_ENTITY_ID, Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'go-3', EntityID: ORDER_ENTITY_ID, Name: 'PeerID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: ORDER_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: LINE_ENTITY_ID,
            Name: 'GraphLines',
            SchemaName: 'dbo',
            BaseTable: 'GraphLine',
            BaseView: 'vwGraphLines',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'gl-1', EntityID: LINE_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'gl-2', EntityID: LINE_ENTITY_ID, Name: 'OrderID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'gl-3', EntityID: LINE_ENTITY_ID, Name: 'PeerID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'gl-4', EntityID: LINE_ENTITY_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: LINE_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: ALLOC_ENTITY_ID,
            Name: 'GraphAllocs',
            SchemaName: 'dbo',
            BaseTable: 'GraphAlloc',
            BaseView: 'vwGraphAllocs',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'ga-1', EntityID: ALLOC_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'ga-2', EntityID: ALLOC_ENTITY_ID, Name: 'LineID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'ga-3', EntityID: ALLOC_ENTITY_ID, Name: 'Amount', Type: 'int', IsPrimaryKey: false, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: ALLOC_ENTITY_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: ISA_PARENT_ID,
            Name: 'ScopeParents',
            SchemaName: 'dbo',
            BaseTable: 'ScopeParent',
            BaseView: 'vwScopeParents',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'sp-1', EntityID: ISA_PARENT_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'sp-2', EntityID: ISA_PARENT_ID, Name: 'Label', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: ISA_PARENT_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
        {
            ID: ISA_CHILD_ID,
            Name: 'ScopeChildren',
            ParentID: ISA_PARENT_ID,
            SchemaName: 'dbo',
            BaseTable: 'ScopeChild',
            BaseView: 'vwScopeChildren',
            IncludeInAPI: true,
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [
                { ID: 'sc-1', EntityID: ISA_CHILD_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
                { ID: 'sc-2', EntityID: ISA_CHILD_ID, Name: 'Extra', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowsNull: true, AllowUpdateAPI: true },
                { ID: 'sc-3', EntityID: ISA_CHILD_ID, Name: 'Label', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, Sequence: 3, AllowsNull: true, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                { EntityID: ISA_CHILD_ID, RoleID: ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            ],
        },
    ];

    return {
        Applications: [],
        Entities: entities,
        get EntityFields() { return entities.flatMap(e => e.EntityFields || []); },
        get EntityPermissions() { return entities.flatMap(e => e.EntityPermissions || []); },
        EntityFieldValues: [],
        EntityRelationships: [],
        EntitySettings: [],
        ApplicationEntities: [],
        ApplicationSettings: [],
        Roles: [{ ID: ROLE_ID, Name: 'Admin' }],
        RowLevelSecurityFilters: [],
        AuditLogTypes: [],
        Authorizations: [],
        AuthorizationRoles: [],
        QueryCategories: [],
        Queries: [],
        QueryFields: [],
        QueryPermissions: [],
        QueryEntities: [],
        QueryParameters: [],
        EntityDocumentTypes: [],
        Libraries: [],
        ExplorerNavigationItems: [],
    };
}

class GraphLineEntity extends BaseEntity {
    public readonly Allocs = this.DeclareRelatedRecords<BaseEntity>({
        Name: 'Allocs',
        RelatedEntity: 'GraphAllocs',
        ForeignKeyField: 'LineID',
        OnRemove: 'delete',
        Load: 'explicit',
    });

    public readonly PeerEmb = this.DeclareEmbeddedRecord<BaseEntity>({
        ForeignKeyField: 'PeerID',
        RelatedEntity: 'GraphPeers',
        OnClear: 'delete',
    });
}

class GraphOrderEntity extends BaseEntity {
    public readonly Lines = this.DeclareRelatedRecords<GraphLineEntity>({
        Name: 'Lines',
        RelatedEntity: 'GraphLines',
        ForeignKeyField: 'OrderID',
        OnRemove: 'delete',
        Load: 'explicit',
    });

    public readonly PeerEmb = this.DeclareEmbeddedRecord<BaseEntity>({
        ForeignKeyField: 'PeerID',
        RelatedEntity: 'GraphPeers',
        OnClear: 'delete',
    });
}

class SimpleMockTxGroup extends TransactionGroupBase {
    protected override async HandleSubmit(): Promise<TransactionResult[]> {
        return this.PendingTransactions.map(t => new TransactionResult(t, t.BaseEntity.GetAll(), true));
    }
}

class GraphTestProvider extends TestMetadataProvider {
    public SupportsTx = true;
    public TxDepth = 0;
    public OpenScopes = 0;
    public RollbackThrows = false;
    public FailSavePredicate: ((entity: BaseEntity) => boolean) | null = null;
    public FailDeletePredicate: ((entity: BaseEntity) => boolean) | null = null;
    public FailGetEntityObjectName: string | null = null;
    public OnSaveDelay: ((entity: BaseEntity) => Promise<void>) | null = null;
    public OnDeleteDelay: ((entity: BaseEntity) => Promise<void>) | null = null;
    public DeletedEntities: string[] = [];

    public get SupportsEntityTransactions(): boolean {
        return this.SupportsTx;
    }

    public override get ProviderType(): ProviderType {
        return this.SupportsTx ? ProviderType.Database : ProviderType.Network;
    }

    public async BeginEntityTransaction() {
        this.TxDepth++;
        this.OpenScopes++;
        let settled = false;
        return {
            IsNested: this.TxDepth > 1,
            Commit: async () => {
                if (settled) return;
                settled = true;
                this.TxDepth--;
                this.OpenScopes--;
            },
            Rollback: async () => {
                if (settled) return;
                settled = true;
                this.TxDepth--;
                this.OpenScopes--;
                if (this.RollbackThrows) {
                    throw new Error('rollback failed: connection dropped');
                }
            },
        };
    }

    public async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        return new SimpleMockTxGroup();
    }

    public override async GetEntityObject<T extends BaseEntity = BaseEntity>(
        entityName: string,
        contextUser?: UserInfo
    ): Promise<T> {
        if (this.FailGetEntityObjectName === entityName) {
            throw new Error(`GetEntityObject failed for ${entityName}`);
        }
        const info = this.EntityByName(entityName);
        if (!info) throw new Error(`Unknown entity '${entityName}'`);
        let instance: BaseEntity;
        if (entityName === 'GraphOrders') {
            instance = new GraphOrderEntity(info, this as unknown as IEntityDataProvider);
        } else if (entityName === 'GraphLines') {
            instance = new GraphLineEntity(info, this as unknown as IEntityDataProvider);
        } else {
            instance = new (BaseEntity as unknown as new (info: EntityInfo, provider: IEntityDataProvider) => BaseEntity)(
                info,
                this as unknown as IEntityDataProvider
            );
        }
        if (contextUser) instance.ContextCurrentUser = contextUser;
        await instance.InitializeParentEntity();
        await instance.InitializeEmbeddedRecords();
        return instance as T;
    }

    public async Save(entity: BaseEntity, _user: UserInfo, _options: EntitySaveOptions): Promise<Record<string, unknown> | null> {
        if (this.OnSaveDelay) await this.OnSaveDelay(entity);
        if (this.FailSavePredicate?.(entity)) {
            return null;
        }
        if (entity.TransactionGroup) {
            entity.TransactionGroup.AddTransaction(
                new (await import('../generic/transactionGroup')).TransactionItem(
                    entity,
                    entity.IsSaved ? 'Update' : 'Create',
                    '',
                    null,
                    {},
                    () => {}
                )
            );
            return entity.GetAll();
        }
        return entity.GetAll();
    }

    public async Delete(entity: BaseEntity, _options: EntityDeleteOptions): Promise<boolean> {
        if (this.OnDeleteDelay) await this.OnDeleteDelay(entity);
        if (this.FailDeletePredicate?.(entity)) {
            return false;
        }
        this.DeletedEntities.push(entity.EntityInfo.Name);
        if (entity.TransactionGroup) {
            entity.TransactionGroup.AddTransaction(
                new (await import('../generic/transactionGroup')).TransactionItem(
                    entity,
                    'Delete',
                    '',
                    null,
                    {},
                    () => {}
                )
            );
            return true;
        }
        return true;
    }

    public async FindISAChildEntity(): Promise<null> {
        return null;
    }
}

async function setupGraphProvider(supportsTx = true) {
    const provider = new GraphTestProvider();
    provider.SupportsTx = supportsTx;
    provider.setMockDelay(0);
    provider.setMockMetadata(buildGraphMetadata());
    await provider.Config(new ProviderConfigDataBase({}, '__mj', [], [], true));
    Metadata.Provider = provider as unknown as IMetadataProvider;
    BaseEntity.Provider = provider as unknown as IEntityDataProvider;
    return provider;
}

describe('BaseEntity companion graph, UnitOfWork, and scope fixes (PR B)', () => {
    let user: UserInfo;

    beforeEach(() => {
        user = makeUser();
    });

    afterEach(() => {
        // Restore any stubbed remote op
    });

    // BE-S3-001
    it('BE-S3-001: nested UnitOfWork sharing an already-finalized entity does not overwrite rollback back to saved state', async () => {
        const provider = await setupGraphProvider(true);
        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        order.NewRecord();
        order.Set('Title', 'Order 1');

        // Shared peer embedded on Order AND referenced on Line1 (nested graph!)
        const sharedPeer = order.PeerEmb.Ensure();
        sharedPeer.Set('Label', 'Shared');

        const line1 = await order.Lines.Create();
        line1.Set('Name', 'Line 1');
        // Point line1's embedded record at the SAME sharedPeer instance so nested graph re-captures it after outer finalized it!
        (line1.PeerEmb as unknown as { instance: BaseEntity; exposed: boolean }).instance = sharedPeer;
        (line1.PeerEmb as unknown as { instance: BaseEntity; exposed: boolean }).exposed = true;
        // Make sharedPeer dirty again inside line1's nested graph by adding an alloc on line1
        const alloc = await line1.Allocs.Create();
        alloc.Set('Amount', 5);

        const line2 = await order.Lines.Create();
        line2.Set('Name', 'FailLine');

        provider.FailSavePredicate = (e) => e.EntityInfo.Name === 'GraphLines' && e.Get('Name') === 'FailLine';

        // Trigger: Order saves sharedPeer (now gen=1, IsSaved=true), then Order saves, then Line1 enters nested executeGraphLocal
        // with IgnoreDirtyState=true which re-captures sharedPeer at gen=1, commits nested savepoint, then Line2 fails and outer rolls back!
        const opts = new EntitySaveOptions();
        opts.IgnoreDirtyState = true;
        const ok = await order.Save(opts);
        expect(ok).toBe(false);
        expect(sharedPeer.IsSaved).toBe(false);
        expect(order.IsSaved).toBe(false);
    });

    // BE-S3-002
    it('BE-S3-002: nested executeGraphLocal defers acceptCompanionChanges until outer UnitOfWork commits', async () => {
        const provider = await setupGraphProvider(true);
        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        await order.LoadFromData({ ID: '11111111-1111-4111-8111-111111111111', Title: 'Order' });

        const line1 = await provider.GetEntityObject<GraphLineEntity>('GraphLines', user);
        await line1.LoadFromData({ ID: '22222222-2222-4222-8222-222222222221', OrderID: order.Get('ID'), Name: 'L1' });

        const alloc = await provider.GetEntityObject<BaseEntity>('GraphAllocs', user);
        await alloc.LoadFromData({ ID: '33333333-3333-4333-8333-333333333331', LineID: line1.Get('ID'), Amount: 10 });
        line1.Allocs.SetLoadedItems([alloc]);
        line1.Allocs.Remove(alloc); // queued for deletion in nested graph

        const line2 = await provider.GetEntityObject<GraphLineEntity>('GraphLines', user);
        await line2.LoadFromData({ ID: '22222222-2222-4222-8222-222222222222', OrderID: order.Get('ID'), Name: 'L2-Fail' });
        line2.Set('Name', 'L2-Fail-Edited');

        order.Lines.SetLoadedItems([line1, line2]);

        provider.FailSavePredicate = (e) => e.EntityInfo.Name === 'GraphLines' && e.Get('Name') === 'L2-Fail-Edited';

        const ok = await order.Save();
        expect(ok).toBe(false);
        // Outer transaction rolled back, so line1.Allocs.Removed MUST still retain the pending removal!
        expect(line1.Allocs.Removed).toHaveLength(1);
        expect(line1.Allocs.Dirty).toBe(true);
    });

    // BE-S3-003
    it('BE-S3-003: executeGraphLocal preserves real node failure message when scope.Rollback() throws on !result.Success path', async () => {
        const provider = await setupGraphProvider(true);
        provider.RollbackThrows = true;

        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        order.NewRecord();
        order.Set('Title', 'Order');
        const line = await order.Lines.Create();
        line.Set('Name', 'BadLine');

        provider.FailSavePredicate = (e) => e.EntityInfo.Name === 'GraphLines';

        const graphEvents: Array<{ Success: boolean; Error?: string }> = [];
        order.RegisterEventHandler(e => {
            if (e.type === 'graph_save') graphEvents.push(e.payload as { Success: boolean; Error?: string });
        });

        const ok = await order.Save();
        expect(ok).toBe(false);
        expect(order.LatestResult?.Message).not.toContain('connection dropped');
        expect(order.LatestResult?.Message).toContain('GraphLines');
        expect(graphEvents[0]?.Error).toContain('GraphLines');
    });

    // BE-S3-004
    it('BE-S3-004: concurrent Save() and Delete() on an IS-A entity do not overwrite/leak transaction scopes', async () => {
        const provider = await setupGraphProvider(true);
        const child = await provider.GetEntityObject<BaseEntity>('ScopeChildren', user);
        await child.LoadFromData({ ID: '44444444-4444-4444-8444-444444444441', Label: 'P', Extra: 'C' });
        child.Set('Extra', 'C-edited');

        let releaseSave!: () => void;
        const saveGate = new Promise<void>(r => { releaseSave = r; });
        let releaseDelete!: () => void;
        const deleteGate = new Promise<void>(r => { releaseDelete = r; });

        provider.OnSaveDelay = async (e) => {
            if (e.EntityInfo.Name === 'ScopeChildren') await saveGate;
        };
        provider.OnDeleteDelay = async (e) => {
            if (e.EntityInfo.Name === 'ScopeChildren') await deleteGate;
        };

        const pSave = child.Save();
        const pDelete = child.Delete();
        await new Promise(r => setTimeout(r, 15));

        releaseSave();
        releaseDelete();
        await Promise.all([pSave, pDelete]);

        // Both transaction scopes MUST be cleanly settled (0 leaked scopes!)
        expect(provider.OpenScopes).toBe(0);
        expect(provider.TxDepth).toBe(0);
    });

    // BE-S3-006
    it('BE-S3-006: batched leaf deletes inside executeGraphLocal defer delete events and NewRecord until outer UoW commits', async () => {
        const provider = await setupGraphProvider(true);
        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        await order.LoadFromData({ ID: '55555555-5555-4555-8555-555555555551', Title: 'Order' });

        // Create 2 leaf lines (plain BaseEntity prototype Delete so CanBatchLeaf is true and batch size >= 2)
        const line1 = await provider.GetEntityObject<BaseEntity>('GraphLines', user);
        await line1.LoadFromData({ ID: '55555555-5555-4555-8555-555555555552', OrderID: order.Get('ID'), Name: 'L1' });
        const line2 = await provider.GetEntityObject<BaseEntity>('GraphLines', user);
        await line2.LoadFromData({ ID: '55555555-5555-4555-8555-555555555553', OrderID: order.Get('ID'), Name: 'L2' });
        order.Lines.SetLoadedItems([line1 as GraphLineEntity, line2 as GraphLineEntity]);

        const deleteEvents: string[] = [];
        const newRecordEvents: string[] = [];
        for (const l of [line1, line2]) {
            l.RegisterEventHandler(e => {
                if (e.type === 'delete') deleteEvents.push(String(l.Get('Name')));
                if (e.type === 'new_record') newRecordEvents.push(String(l.Get('Name')));
            });
        }

        // Fail root Order delete AFTER the batched leaf deletes succeed in their inner batch tx!
        provider.FailDeletePredicate = (e) => e.EntityInfo.Name === 'GraphOrders';

        const ok = await order.Delete();
        expect(ok).toBe(false);
        // Because outer graph rolled back, batched leaf deletes must NOT have emitted 'delete' or called NewRecord()!
        expect(deleteEvents).toEqual([]);
        expect(newRecordEvents).toEqual([]);
        expect(line1.IsSaved).toBe(true);
        expect(line2.IsSaved).toBe(true);
    });

    // BE-S3-007
    it('BE-S3-007: executeGraphRemote + applyGraphResult preserve concurrent local root edits and companion additions made during RPC', async () => {
        const provider = await setupGraphProvider(false); // Network / remote graph path
        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        order.NewRecord();
        order.Set('Title', 'V1');
        const line1 = await order.Lines.Create();
        line1.Set('Name', 'Line 1');

        let releaseRpc!: () => void;
        const rpcGate = new Promise<void>(r => { releaseRpc = r; });

        class StubSaveGraphOp extends BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput> {
            public readonly OperationName = SAVE_ENTITY_GRAPH_OPERATION_KEY;
            public override async Execute(input: SaveEntityGraphInput) {
                await rpcGate;
                return {
                    Success: true,
                    Output: {
                        Success: true,
                        Fields: { ...input.Fields },
                        Companions: input.Companions,
                    },
                };
            }
            protected override async InternalExecute(input: SaveEntityGraphInput): Promise<SaveEntityGraphOutput> {
                return { Success: true, Fields: { ...input.Fields }, Companions: input.Companions };
            }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, StubSaveGraphOp, SAVE_ENTITY_GRAPH_OPERATION_KEY, 999, true);

        const savePromise = order.Save();
        // Wait for RPC to start
        await new Promise(r => setTimeout(r, 10));

        // Concurrently edit root and add Line 2 while RPC is in flight
        order.Set('Title', 'V2');
        const line2 = await order.Lines.Create();
        line2.Set('Name', 'Line 2');

        releaseRpc();
        expect(await savePromise).toBe(true);

        // Concurrent edits MUST survive!
        expect(order.Get('Title')).toBe('V2');
        expect(order.Dirty).toBe(true);
        expect(order.Lines.Items).toHaveLength(2);
        expect(order.Lines.Items.map(i => i.Get('Name'))).toEqual(['Line 1', 'Line 2']);
    });

    // BE-S3-008
    it('BE-S3-008: applyGraphResult stages companion hydration so a throw on a later companion does not leave root and earlier companion in split-brain state', async () => {
        const provider = await setupGraphProvider(false);
        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        order.NewRecord();
        order.Set('Title', 'Atomic Order');
        const line1 = await order.Lines.Create();
        line1.Set('Name', 'Line 1');
        const peer = order.PeerEmb.Ensure();
        peer.Set('Label', 'Peer 1');

        class StubSaveGraphOp extends BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput> {
            public readonly OperationName = SAVE_ENTITY_GRAPH_OPERATION_KEY;
            public override async Execute(input: SaveEntityGraphInput) {
                provider.FailGetEntityObjectName = 'OtherPeerSubtype';
                const companions = (input.Companions ?? []).map(c => {
                    if (c.Name === 'PeerID_Object') {
                        return { ...c, Data: { ...(c.Data as Record<string, unknown>), EntityName: 'OtherPeerSubtype' } };
                    }
                    return c;
                });
                return {
                    Success: true,
                    Output: {
                        Success: true,
                        Fields: { ...input.Fields },
                        Companions: companions,
                    },
                };
            }
            protected override async InternalExecute(input: SaveEntityGraphInput): Promise<SaveEntityGraphOutput> {
                return { Success: true, Fields: { ...input.Fields }, Companions: input.Companions };
            }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, StubSaveGraphOp, SAVE_ENTITY_GRAPH_OPERATION_KEY, 999, true);

        const ok = await order.Save();
        expect(ok).toBe(false);
        // Must NOT be in split-brain (root saved + line1 saved + peer unsaved)!
        expect(order.IsSaved).toBe(false);
        expect(order.Lines.Items[0].IsSaved).toBe(false);
        expect(peer.IsSaved).toBe(false);
    });

    // BE-S3-009
    it('BE-S3-009: remote EmbeddedRecord.Clear() + Save() with OnClear:delete resets client instance so subsequent owner.Delete() does not delete already-deleted peer', async () => {
        const provider = await setupGraphProvider(false);
        const order = await provider.GetEntityObject<GraphOrderEntity>('GraphOrders', user);
        const peerId = '66666666-6666-4666-8666-666666666661';
        const orderId = '66666666-6666-4666-8666-666666666662';

        const peer = order.PeerEmb.Ensure();
        await peer.LoadFromData({ ID: peerId, Label: 'Existing Peer' });
        await order.LoadFromData({ ID: orderId, Title: 'Order', PeerID: peerId });
        (order.PeerEmb as unknown as { exposed: boolean }).exposed = true;
        expect(peer.IsSaved).toBe(true);

        class StubClearGraphOp extends BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput> {
            public readonly OperationName = SAVE_ENTITY_GRAPH_OPERATION_KEY;
            public override async Execute(input: SaveEntityGraphInput) {
                return {
                    Success: true,
                    Output: {
                        Success: true,
                        Fields: { ...input.Fields, PeerID: null },
                        Companions: [],
                    },
                };
            }
            protected override async InternalExecute(input: SaveEntityGraphInput): Promise<SaveEntityGraphOutput> {
                return { Success: true, Fields: { ...input.Fields, PeerID: null }, Companions: [] };
            }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, StubClearGraphOp, SAVE_ENTITY_GRAPH_OPERATION_KEY, 999, true);

        order.PeerEmb.Clear();
        expect(await order.Save()).toBe(true);
        // Client embedded instance must no longer claim IsSaved === true
        expect(peer.IsSaved).toBe(false);

        provider.DeletedEntities = [];
        expect(await order.Delete()).toBe(true);
        // Only GraphOrders should be deleted — NOT the already-deleted GraphPeers!
        expect(provider.DeletedEntities).toEqual(['GraphOrders']);
    });
});
