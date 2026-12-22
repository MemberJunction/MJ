import { afterEach, describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseEntity,
    EntityInfo,
    EntitySubtypeDriverBase,
    IEntityDataProvider,
    IMetadataProvider,
    Metadata,
    ProviderType,
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    TransactionVariable,
    UserInfo,
} from '../index';

class DeferredSubmitTransactionGroup extends TransactionGroupBase {
    public OnHandleSubmitStarted: (() => void) | null = null;
    public ReleaseHandleSubmit: (() => void) | null = null;
    public ExecutedCount = 0;

    protected override async HandleSubmit(): Promise<TransactionResult[]> {
        this.ExecutedCount = this.PendingTransactions.length;
        this.OnHandleSubmitStarted?.();
        if (this.ReleaseHandleSubmit) {
            await new Promise<void>(resolve => {
                const prev = this.ReleaseHandleSubmit;
                this.ReleaseHandleSubmit = () => {
                    prev?.();
                    resolve();
                };
            });
        }
        return this.PendingTransactions.map(item => new TransactionResult(item, { ID: 'ok' }, true));
    }
}

function makeDummyEntity(name: string): BaseEntity {
    const info = new EntityInfo({
        ID: `entity-${name}`,
        Name: name,
        SchemaName: 'dbo',
        BaseTable: name,
        BaseView: `vw${name}`,
        Fields: [{ ID: `f-${name}`, EntityID: `entity-${name}`, Sequence: 1, Name: 'ID', Entity: name, Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
    return new BaseEntity(info);
}

function makeItem(entity: BaseEntity): TransactionItem {
    return new TransactionItem(entity, 'Create', 'INSERT', null, {}, async () => {});
}

describe('TransactionGroupBase status enrollment guards', () => {
    it('rejects AddTransaction, AddVariable, RegisterPreprocessing, and RegisterInTransactionAfterSave while In Progress and after Complete', async () => {
        const group = new DeferredSubmitTransactionGroup();
        const e1 = makeDummyEntity('Alpha');
        const e2 = makeDummyEntity('Beta');

        group.AddTransaction(makeItem(e1));

        let releaseSubmit!: () => void;
        let inHandleSubmit!: () => void;
        const reachedHandleSubmit = new Promise<void>(resolve => {
            inHandleSubmit = resolve;
        });

        group.OnHandleSubmitStarted = () => inHandleSubmit();
        group.ReleaseHandleSubmit = () => {};
        const submitPromise = group.Submit();
        await reachedHandleSubmit;

        expect(group.Status).toBe('In Progress');
        expect(() => group.AddTransaction(makeItem(e2))).toThrow(/In Progress/i);
        expect(() => group.AddVariable(new TransactionVariable('v1', e2, 'ID', 'Define'))).toThrow(/In Progress/i);
        expect(() => group.RegisterPreprocessing(e2)).toThrow(/In Progress/i);
        expect(() => group.RegisterInTransactionAfterSave(e2, async () => {})).toThrow(/In Progress/i);

        releaseSubmit = group.ReleaseHandleSubmit!;
        releaseSubmit();
        const ok = await submitPromise;
        expect(ok).toBe(true);
        expect(group.Status).toBe('Complete');
        expect(group.ExecutedCount).toBe(1);

        expect(() => group.AddTransaction(makeItem(e2))).toThrow(/Complete/i);
        expect(() => group.AddVariable(new TransactionVariable('v2', e2, 'ID', 'Define'))).toThrow(/Complete/i);
        expect(() => group.RegisterPreprocessing(e2)).toThrow(/Complete/i);
        expect(() => group.RegisterInTransactionAfterSave(e2, async () => {})).toThrow(/Complete/i);
    });

    it('still allows an entity registered for preprocessing before Submit() to finish adding its transaction during waitForPreprocessing', async () => {
        const group = new DeferredSubmitTransactionGroup();
        const e1 = makeDummyEntity('PreRegistered');
        const e2 = makeDummyEntity('Unregistered');

        group.RegisterPreprocessing(e1);
        const submitPromise = group.Submit();

        // Unregistered entity must be rejected even while waiting for preprocessing
        expect(() => group.AddTransaction(makeItem(e2))).toThrow(/In Progress/i);

        // Pre-registered entity completes preprocessing and enqueues before policy/submit phases
        group.AddTransaction(makeItem(e1));
        e1.RaiseReadyForTransaction();

        const ok = await submitPromise;
        expect(ok).toBe(true);
        expect(group.ExecutedCount).toBe(1);
    });

    describe('un-awaited grouped save of a subtype-driver entity', () => {
        const roleId = '33333333-3333-3333-3333-333333333333';
        const kindId = 'bbbb0001-0000-4000-8000-000000000001';
        const previousProvider = Metadata.Provider;

        afterEach(() => {
            Metadata.Provider = previousProvider;
            BaseEntity.ClearSubtypeLookupCache();
        });

        /** Returns each item's own row, as a database does. */
        class RowReturningTransactionGroup extends TransactionGroupBase {
            protected override async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map(item => new TransactionResult(item, { ...item.Vars }, true));
            }
        }

        function makeEntityInfo(id: string, name: string, fields: Array<{ Name: string; RelatedEntityID?: string; RelatedEntity?: string }>, subtypeSelector?: object): EntityInfo {
            return new EntityInfo({
                ID: id,
                Name: name,
                SchemaName: 'dbo',
                BaseTable: name,
                BaseView: `vw${name}`,
                IncludeInAPI: true,
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                SubtypeSelector: subtypeSelector ? JSON.stringify(subtypeSelector) : null,
                Permissions: [{ EntityID: id, RoleID: roleId, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true }],
                Fields: fields.map((f, i) => ({
                    ID: `${id}-${f.Name}`,
                    EntityID: id,
                    Entity: name,
                    Sequence: i + 1,
                    Type: f.Name.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
                    Length: 200,
                    IsPrimaryKey: f.Name === 'ID',
                    AllowsNull: f.Name !== 'ID',
                    AllowUpdateAPI: true,
                    RelatedEntityFieldName: f.RelatedEntity ? 'ID' : null,
                    ...f,
                })),
            });
        }

        it('reports success, runs the driver AfterSave and writes the row once when Submit() is called before the save settles', async () => {
            const afterSaveEntities: string[] = [];
            class EnrollmentDriver extends EntitySubtypeDriverBase {
                public override async AfterSave(): Promise<void> {
                    afterSaveEntities.push('Driven');
                }
            }
            MJGlobal.Instance.ClassFactory.Register(EntitySubtypeDriverBase, EnrollmentDriver, 'EnrollmentDriver');

            const kindEntityId = 'aaaa0006-0000-4000-8000-000000000006';
            const entities = [
                makeEntityInfo(kindEntityId, 'Kind', [{ Name: 'ID' }, { Name: 'DriverClass' }, { Name: 'Ext' }]),
                makeEntityInfo(
                    'aaaa0007-0000-4000-8000-000000000007',
                    'Driven',
                    [{ Name: 'ID' }, { Name: 'KindID', RelatedEntityID: kindEntityId, RelatedEntity: 'Kind' }],
                    { Path: 'KindID.Ext', Driver: { Path: 'KindID.DriverClass', BaseClass: 'EntitySubtypeDriverBase' } }
                ),
            ];
            const user = new UserInfo(null, {
                ID: 'u1', Name: 'u1', Email: 'u1@example.com', IsActive: true,
                UserRoles: [{ UserID: 'u1', RoleID: roleId, RoleName: 'r' }],
            });
            const written: string[] = [];
            let registered!: () => void;
            const reachedRegistration = new Promise<void>(resolve => { registered = resolve; });

            const provider = {
                ProviderType: ProviderType.Database,
                Entities: entities,
                CurrentUser: user,
                EntityByName: (name: string) => entities.find(e => e.Name === name),
                GetEntityObject: async (name: string) => {
                    const related = new BaseEntity(entities.find(e => e.Name === name)!, provider);
                    related.ContextCurrentUser = user;
                    return related;
                },
                Load: async () => ({ ID: kindId, DriverClass: 'EnrollmentDriver', Ext: null }),
                // Registers, prepares asynchronously, then signals ready and queues, as DatabaseProviderBase.Save does.
                Save: async (entity: BaseEntity) => {
                    entity.RegisterTransactionPreprocessing();
                    registered();
                    await new Promise(resolve => setTimeout(resolve, 5));
                    const row = entity.GetAll();
                    entity.RaiseReadyForTransaction();
                    entity.TransactionGroup!.AddTransaction(new TransactionItem(entity, 'Create', 'INSERT', row, {}, (_result, success) => {
                        if (success) {
                            written.push(entity.EntityInfo.Name);
                        }
                    }));
                    return true;
                },
            } as unknown as IEntityDataProvider & IMetadataProvider;
            Metadata.Provider = provider;

            const entity = new BaseEntity(entities[1], provider);
            entity.ContextCurrentUser = user;
            entity.NewRecord();
            entity.Set('KindID', kindId);
            const group = new RowReturningTransactionGroup();
            entity.TransactionGroup = group;

            const saving = entity.Save();
            await reachedRegistration;
            const submitted = await group.Submit();
            const saved = await saving;

            expect({ submitted, saved, isSaved: entity.IsSaved, written, afterSaveEntities }).toEqual({
                submitted: true,
                saved: true,
                isSaved: true,
                written: ['Driven'],
                afterSaveEntities: ['Driven'],
            });
        });
    });
});
