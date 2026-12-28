import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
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
    FieldPermissionAccess,
    IMetadataProvider,
    Metadata,
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    ProviderBase,
    ProviderType,
    QueryInfo,
    RecordDependency,
    RecordMergeRequest,
    RecordMergeResult,
    RegisterDataHook,
    ClearAllDataHooks,
    SaveContext,
    SaveSQLResult,
    TransactionGroupBase,
    UserInfo,
} from '../index';

const ADMIN_ROLE_ID = '11111111-1111-1111-1111-111111111111';
const LIMITED_ROLE_ID = '22222222-2222-2222-2222-222222222222';
const PARENT_ENTITY_ID = 'aaaa0001-0000-0000-0000-000000000001';
const CHILD_ENTITY_ID = 'aaaa0002-0000-0000-0000-000000000002';
const RECORD_ENTITY_ID = 'aaaa0003-0000-0000-0000-000000000003';

const ALLOW = FieldPermissionAccess.Allow;
const DENY = FieldPermissionAccess.Deny;

function openFieldRules(fieldId: string, roles: string[] = [ADMIN_ROLE_ID, LIMITED_ROLE_ID]): Record<string, unknown>[] {
    return roles.map((roleId, i) => ({
        ID: `${fieldId}-rule-${i}`,
        EntityFieldID: fieldId,
        RoleID: roleId,
        ReadAccess: ALLOW,
        CreateAccess: ALLOW,
        UpdateAccess: ALLOW,
    }));
}

function makeUser(id: string, roleId: string, name: string): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: name,
        Email: `${id}@example.com`,
        FirstName: name,
        LastName: 'User',
        IsActive: true,
        UserRoles: [{ UserID: id, RoleID: roleId, RoleName: name }],
    });
}

class FieldStateTestEntity extends BaseEntity {
    public AsyncValidateHook: (() => Promise<void>) | null = null;

    public SetTestParentEntity(parent: BaseEntity | null): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
    }
    public SetTestParentFieldNames(names: Set<string>): void {
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames = names;
    }
    public SetTestChildEntity(child: BaseEntity | null): void {
        (this as unknown as { _childEntity: BaseEntity | null })._childEntity = child;
    }
    public SetTestEverSaved(val: boolean): void {
        (this as unknown as { _everSaved: boolean })._everSaved = val;
    }
    public ReadJsonObject(fieldName: string): Record<string, unknown> | null {
        return this.GetJSONFieldObject<Record<string, unknown>>(fieldName);
    }
    public CaptureSnapshotForTest(): unknown {
        return (BaseEntity as unknown as { captureChains(roots: BaseEntity[]): unknown[] })
            .captureChains([this])[0];
    }
    public RestoreSnapshotForTest(snapshot: unknown): void {
        (this as unknown as { restoreSnapshot(s: unknown): void }).restoreSnapshot(snapshot);
    }
    public FinalizeSaveForTest(
        data: Record<string, unknown>,
        subType: 'create' | 'update',
        options?: EntitySaveOptions
    ): boolean {
        return (this as unknown as {
            finalizeSave(d: Record<string, unknown>, s: 'create' | 'update', o?: EntitySaveOptions): boolean;
        }).finalizeSave(data, subType, options);
    }

    public override async ValidateAsync() {
        if (this.AsyncValidateHook) {
            await this.AsyncValidateHook();
        }
        return super.ValidateAsync();
    }
}

class DatestampsOnlyTestProvider extends DatabaseProviderBase {
    public LastSavedRow: Record<string, unknown> | null = null;
    public ExecutedSQL: string[] = [];

    protected get UUIDPattern(): RegExp {
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    }
    protected get DBDefaultPattern(): RegExp {
        return /^\s*\(?\s*(newid|newsequentialid)\s*\(\s*\)\s*\)?\s*$/i;
    }
    public get InstanceConnectionString(): string {
        return 'test://datestamps-only';
    }
    protected get AllowRefresh(): boolean {
        return true;
    }
    public get ConfigData(): { TrustLocalCacheCompletely: boolean } {
        return { TrustLocalCacheCompletely: false };
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchema(sql: string): string {
        return sql;
    }
    public override async ExecuteSQL<T>(query: string, _params?: unknown[], _options?: ExecuteSQLOptions): Promise<Array<T>> {
        this.ExecutedSQL.push(query);
        const row = {
            ID: '11111111-2222-3333-4444-555555555555',
            __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
        };
        this.LastSavedRow = row;
        return [row] as unknown as Array<T>;
    }
    public override async BeginTransaction(): Promise<void> {}
    public override async CommitTransaction(): Promise<void> {}
    public override async RollbackTransaction(): Promise<void> {}
    public override async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('not used');
    }
    public override async GetRecordDependencies(): Promise<RecordDependency[]> {
        return [];
    }
    public override async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        return { Status: 'Success', ErrorMessage: '', PotentialDuplicateResult: [] };
    }
    public override async MergeRecords(): Promise<RecordMergeResult> {
        return { Success: true, OverallStatus: 'Success', RecordStatus: [] };
    }
    public override async GetEntityRecordName(): Promise<string> {
        return '';
    }
    public override async GetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
        return [];
    }
    protected override async CheckCreateRLS(): Promise<boolean> {
        return true;
    }
    protected override async GenerateSaveSQL(entity: BaseEntity, isNew: boolean): Promise<SaveSQLResult> {
        return {
            fullSQL: isNew ? 'INSERT INTO [dbo].[Records]' : 'UPDATE [dbo].[Records]',
            simpleSQL: 'SAVE',
            parameters: [],
        };
    }
    protected override GenerateDeleteSQL(): DeleteSQLResult {
        return { fullSQL: 'DELETE', simpleSQL: 'DELETE', parameters: [] };
    }
    protected override async InternalRunQuery(): Promise<{ Success: boolean; Results: unknown[]; RowCount: number; TotalRowCount: number; ExecutionTime: number; ErrorMessage: string; QueryID: string; QueryName: string }> {
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', QueryID: '', QueryName: '' };
    }
}

let adminUser: UserInfo;
let limitedUser: UserInfo;
let parentInfo: EntityInfo;
let childInfo: EntityInfo;
let recordInfo: EntityInfo;

beforeAll(() => {
    adminUser = makeUser('u-admin', ADMIN_ROLE_ID, 'Admin');
    limitedUser = makeUser('u-limited', LIMITED_ROLE_ID, 'Limited');

    parentInfo = new EntityInfo({
        ID: PARENT_ENTITY_ID,
        Name: 'BaseItems',
        SchemaName: 'dbo',
        BaseTable: 'BaseItem',
        BaseView: 'vwBaseItems',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: PARENT_ENTITY_ID, RoleID: ADMIN_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: PARENT_ENTITY_ID, RoleID: LIMITED_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'p-id', EntityID: PARENT_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'BaseItems', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'p-name', EntityID: PARENT_ENTITY_ID, Sequence: 2, Name: 'Name', Entity: 'BaseItems', Type: 'nvarchar', EntityFieldPermissions: openFieldRules('p-name') },
        ],
    });

    childInfo = new EntityInfo({
        ID: CHILD_ENTITY_ID,
        Name: 'SpecialItems',
        SchemaName: 'dbo',
        BaseTable: 'SpecialItem',
        BaseView: 'vwSpecialItems',
        ParentID: PARENT_ENTITY_ID,
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: CHILD_ENTITY_ID, RoleID: ADMIN_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: CHILD_ENTITY_ID, RoleID: LIMITED_ROLE_ID, CanCreate: false, CanRead: true, CanUpdate: false, CanDelete: false },
        ],
        Fields: [
            { ID: 'c-id', EntityID: CHILD_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'SpecialItems', Type: 'uniqueidentifier', IsPrimaryKey: true },
            {
                ID: 'c-notes',
                EntityID: CHILD_ENTITY_ID,
                Sequence: 2,
                Name: 'InternalNotes',
                Entity: 'SpecialItems',
                Type: 'nvarchar',
                EntityFieldPermissions: [
                    { ID: 'c-notes-a', EntityFieldID: 'c-notes', RoleID: ADMIN_ROLE_ID, ReadAccess: ALLOW, CreateAccess: ALLOW, UpdateAccess: ALLOW },
                    { ID: 'c-notes-l', EntityFieldID: 'c-notes', RoleID: LIMITED_ROLE_ID, ReadAccess: DENY, CreateAccess: DENY, UpdateAccess: DENY },
                ],
            },
        ],
    });

    recordInfo = new EntityInfo({
        ID: RECORD_ENTITY_ID,
        Name: 'Records',
        SchemaName: 'dbo',
        BaseTable: 'Record',
        BaseView: 'vwRecords',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        Configuration: JSON.stringify({ SaveReturnMode: 'datestamps_only' }),
        EnableFieldLevelSecurity: true,
        Permissions: [
            { EntityID: RECORD_ENTITY_ID, RoleID: ADMIN_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
            { EntityID: RECORD_ENTITY_ID, RoleID: LIMITED_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
            { ID: 'r-id', EntityID: RECORD_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Records', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'r-title', EntityID: RECORD_ENTITY_ID, Sequence: 2, Name: 'Title', Entity: 'Records', Type: 'nvarchar', AllowUpdateAPI: true, EntityFieldPermissions: openFieldRules('r-title') },
            {
                ID: 'r-bonus',
                EntityID: RECORD_ENTITY_ID,
                Sequence: 3,
                Name: 'Bonus',
                Entity: 'Records',
                Type: 'nvarchar',
                AllowUpdateAPI: true,
                EntityFieldPermissions: [
                    { ID: 'r-bonus-a', EntityFieldID: 'r-bonus', RoleID: ADMIN_ROLE_ID, ReadAccess: ALLOW, CreateAccess: ALLOW, UpdateAccess: ALLOW },
                    { ID: 'r-bonus-l', EntityFieldID: 'r-bonus', RoleID: LIMITED_ROLE_ID, ReadAccess: ALLOW, CreateAccess: DENY, UpdateAccess: DENY },
                ],
            },
            {
                ID: 'r-hidden',
                EntityID: RECORD_ENTITY_ID,
                Sequence: 4,
                Name: 'HiddenCode',
                Entity: 'Records',
                Type: 'nvarchar',
                AllowUpdateAPI: true,
                DefaultValue: 'DEFAULT-CODE',
                EntityFieldPermissions: [
                    { ID: 'r-hidden-a', EntityFieldID: 'r-hidden', RoleID: ADMIN_ROLE_ID, ReadAccess: ALLOW, CreateAccess: ALLOW, UpdateAccess: ALLOW },
                    { ID: 'r-hidden-l', EntityFieldID: 'r-hidden', RoleID: LIMITED_ROLE_ID, ReadAccess: DENY, CreateAccess: DENY, UpdateAccess: DENY },
                ],
            },
            {
                ID: 'r-config',
                EntityID: RECORD_ENTITY_ID,
                Sequence: 5,
                Name: 'ConfigJSON',
                Entity: 'Records',
                Type: 'nvarchar',
                AllowUpdateAPI: true,
                EntityFieldPermissions: [
                    { ID: 'r-cfg-a', EntityFieldID: 'r-config', RoleID: ADMIN_ROLE_ID, ReadAccess: ALLOW, CreateAccess: ALLOW, UpdateAccess: ALLOW },
                    { ID: 'r-cfg-l', EntityFieldID: 'r-config', RoleID: LIMITED_ROLE_ID, ReadAccess: DENY, CreateAccess: DENY, UpdateAccess: DENY },
                ],
            },
            {
                ID: 'r-opt',
                EntityID: RECORD_ENTITY_ID,
                Sequence: 6,
                Name: 'OptionalNote',
                Entity: 'Records',
                Type: 'nvarchar',
                AllowUpdateAPI: true,
                AllowsNull: true,
                EntityFieldPermissions: openFieldRules('r-opt'),
            },
        ],
    });

    Metadata.Provider = {
        Entities: [parentInfo, childInfo, recordInfo],
        EntityByName: (name: string) => [parentInfo, childInfo, recordInfo].find(e => e.Name === name),
        CurrentUser: adminUser,
        ProviderType: ProviderType.Database,
    } as unknown as ProviderBase;
});

afterEach(() => {
    ClearAllDataHooks();
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('BaseEntity context propagation and field state consistency', () => {
    it('propagates ContextCurrentUser downward to attached IS-A child and narrows child fields', async () => {
        const providerSave = vi.fn().mockResolvedValue({ ID: 'item-1', Name: 'Updated', InternalNotes: 'keep' });
        const mockProvider = {
            ProviderType: ProviderType.Database,
            Entities: [parentInfo, childInfo, recordInfo],
            CurrentUser: adminUser,
            Save: providerSave,
            Delete: vi.fn().mockResolvedValue(true),
            SetCachedRecordName: () => undefined,
        } as unknown as IMetadataProvider;

        const parent = new FieldStateTestEntity(parentInfo, mockProvider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        const child = new FieldStateTestEntity(childInfo, mockProvider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        parent.ContextCurrentUser = adminUser;
        child.ContextCurrentUser = adminUser;
        child.SetTestParentEntity(parent);
        child.SetTestParentFieldNames(childInfo.ParentEntityFieldNames);
        parent.SetTestChildEntity(child);

        await parent.LoadFromData({ ID: 'item-1', Name: 'Original' });
        await child.LoadFromData({ ID: 'item-1', InternalNotes: 'restricted-value' });
        parent.SetTestEverSaved(true);
        child.SetTestEverSaved(true);

        parent.ContextCurrentUser = limitedUser;

        expect(child.ContextCurrentUser).toBe(limitedUser);
        expect(child.GetAll()).not.toHaveProperty('InternalNotes');

        parent.Set('Name', 'Updated');
        const saved = await parent.Save();
        expect(saved).toBe(false);
        expect(providerSave).not.toHaveBeenCalled();
    });

    it('excludes create-suppressed fields from datestamps_only post-save state merge', async () => {
        const dbProvider = new DatestampsOnlyTestProvider();
        (dbProvider as unknown as { _Entities: EntityInfo[] })._Entities = [recordInfo];

        const entity = new FieldStateTestEntity(recordInfo, dbProvider);
        entity.ContextCurrentUser = limitedUser;
        entity.NewRecord();
        entity.Set('Title', 'New Record');
        entity.Set('Bonus', '99999');

        const created = await entity.Save();
        expect(created).toBe(true);

        const bonusField = entity.GetFieldByName('Bonus')!;
        expect(bonusField.NotLoaded).toBe(true);
        expect(bonusField.Value).toBeNull();
        expect(entity.GetAll()).not.toHaveProperty('Bonus');

        // Also verify BaseEntity.finalizeSave directly when provider does not pre-merge
        const entity2 = new FieldStateTestEntity(recordInfo);
        entity2.ContextCurrentUser = limitedUser;
        entity2.NewRecord();
        entity2.Set('Title', 'Direct Finalize');
        entity2.Set('Bonus', '88888');
        entity2.GetFieldByName('Bonus')!.SetCreateSuppressed(true);

        const ok = entity2.FinalizeSaveForTest(
            { ID: '22222222-2222-3333-4444-555555555555' },
            'create',
            new EntitySaveOptions()
        );
        expect(ok).toBe(true);
        expect(entity2.GetFieldByName('Bonus')!.NotLoaded).toBe(true);
        expect(entity2.GetFieldByName('Bonus')!.Value).toBeNull();
    });

    it('normalizes fields, NotLoaded state, and _everSaved in BaseEntity.From()', () => {
        const entity = new FieldStateTestEntity(recordInfo);
        entity.ContextCurrentUser = limitedUser;
        entity.SetTestEverSaved(true);

        const applied = entity.From({
            Title: 'Loaded Via From',
            HiddenCode: 'should-be-omitted',
        });

        expect(applied).toBe(true);
        expect(entity.IsSaved).toBe(false);
        expect(entity.Get('Title')).toBe('Loaded Via From');
        expect(entity.GetFieldByName('HiddenCode')!.NotLoaded).toBe(true);
        expect(entity.GetFieldByName('HiddenCode')!.Value).toBeNull();
        expect(entity.GetFieldByName('OptionalNote')!.NotLoaded).toBe(true);
        expect(entity.GetAll()).not.toHaveProperty('HiddenCode');
    });

    it('clears cached JSON field bindings when ContextCurrentUser narrows raw-mode fields', async () => {
        const saveSpy = vi.fn().mockResolvedValue({
            ID: 'rec-json-1',
            Title: 'Updated Title',
            Bonus: '10',
            OptionalNote: 'ok',
        });
        const mockProvider = {
            ProviderType: ProviderType.Database,
            Entities: [recordInfo],
            CurrentUser: adminUser,
            Save: saveSpy,
            SetCachedRecordName: () => undefined,
        } as unknown as IMetadataProvider;

        const entity = new FieldStateTestEntity(recordInfo, mockProvider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        entity.ContextCurrentUser = adminUser;
        await entity.LoadFromData({
            ID: 'rec-json-1',
            Title: 'Initial Title',
            Bonus: '10',
            ConfigJSON: '{"mode":"admin"}',
            OptionalNote: 'ok',
        });

        // Materialize JSON binding while still in raw mode (_fieldsHydrated === false)
        const parsed = entity.ReadJsonObject('ConfigJSON');
        expect(parsed).toEqual({ mode: 'admin' });

        // Narrow to limitedUser who cannot read ConfigJSON
        entity.ContextCurrentUser = limitedUser;

        // Editing an allowed field and calling Validate/Save must not throw from flushing the stale binding
        entity.Set('Title', 'Updated Title');
        expect(() => entity.Validate()).not.toThrow();
        const saved = await entity.Save();
        expect(saved).toBe(true);
        expect(saveSpy).toHaveBeenCalledTimes(1);
    });

    it('omits defaults for read-denied fields during lazy hydration on an uninitialized entity', () => {
        // Simulates GetEntityObject(name, { SkipNewRecord: true }, limitedUser)
        const entity = new FieldStateTestEntity(recordInfo);
        entity.ContextCurrentUser = limitedUser;

        const all = entity.GetAll();
        expect(all).not.toHaveProperty('HiddenCode');
        expect(entity.GetFieldByName('HiddenCode')!.NotLoaded).toBe(true);
        expect(entity.GetFieldByName('HiddenCode')!.Value).toBeNull();
    });

    it('preserves WrittenAfterNotLoaded when restoring a snapshot over a dirty field', async () => {
        const entity = new FieldStateTestEntity(recordInfo);
        entity.ContextCurrentUser = adminUser;
        await entity.LoadFromData({
            ID: 'rec-uow-1',
            Title: 'Before Save',
            Bonus: '10',
            // OptionalNote intentionally omitted -> NotLoaded=true
        });
        expect(entity.GetFieldByName('OptionalNote')!.NotLoaded).toBe(true);

        const snapshot = entity.CaptureSnapshotForTest();

        // Simulate finalizeSave hydrating OptionalNote from DB row
        entity.FinalizeSaveForTest(
            { ID: 'rec-uow-1', Title: 'Before Save', Bonus: '10', OptionalNote: 'from-db' },
            'update'
        );
        expect(entity.GetFieldByName('OptionalNote')!.NotLoaded).toBe(false);
        expect(entity.GetFieldByName('OptionalNote')!.Value).toBe('from-db');

        // Post-finalize explicit null write makes the field dirty
        entity.Set('OptionalNote', null);
        expect(entity.GetFieldByName('OptionalNote')!.Dirty).toBe(true);

        // Unit-of-work rollback restores snapshot
        entity.RestoreSnapshotForTest(snapshot);

        // Explicit null write onto a previously not-loaded field must remain dirty
        expect(entity.GetFieldByName('OptionalNote')!.Dirty).toBe(true);
        expect(entity.GetFieldByName('OptionalNote')!.GetState().WrittenAfterNotLoaded).toBe(true);

        // Reverting must return it to NotLoaded=true instead of loaded null
        entity.Revert();
        expect(entity.GetFieldByName('OptionalNote')!.NotLoaded).toBe(true);
        expect(entity.GetFieldByName('OptionalNote')!.Dirty).toBe(false);
    });

    it('re-validates field update permissions right before provider Save after async pre-save yields', async () => {
        const saveSpy = vi.fn().mockResolvedValue({
            ID: 'rec-async-1',
            Title: 'Edited',
            Bonus: '500',
            OptionalNote: 'ok',
        });
        const mockProvider = {
            ProviderType: ProviderType.Database,
            Entities: [recordInfo],
            CurrentUser: limitedUser,
            Save: saveSpy,
            SetCachedRecordName: () => undefined,
        } as unknown as IMetadataProvider;

        const entity = new FieldStateTestEntity(recordInfo, mockProvider as unknown as ConstructorParameters<typeof BaseEntity>[1]);
        entity.ContextCurrentUser = limitedUser;
        await entity.LoadFromData({
            ID: 'rec-async-1',
            Title: 'Initial',
            Bonus: '100',
            OptionalNote: 'ok',
        });
        entity.SetTestEverSaved(true);
        entity.Set('Title', 'Edited');

        // Mutate a non-updatable field during ValidateAsync (after initial pre-save check)
        entity.AsyncValidateHook = async () => {
            entity.Set('Bonus', '500');
        };

        const saved = await entity.Save();
        expect(saved).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();

        // Also verify mutation inside OnValidated callback is caught before provider Save
        entity.Revert();
        entity.AsyncValidateHook = null;
        entity.Set('Title', 'Edited Again');

        const opts = new EntitySaveOptions();
        opts.OnValidated = (e) => {
            e.Set('Bonus', '999');
        };
        const savedAfterOnValidated = await entity.Save(opts);
        expect(savedAfterOnValidated).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();

        // Also verify mutation inside PreSave hook is caught before provider Save
        entity.Revert();
        entity.Set('Title', 'Edited Third');
        RegisterDataHook('PreSave', (e) => {
            e.Set('Bonus', '777');
            return true;
        });
        const savedAfterPreSave = await entity.Save();
        expect(savedAfterPreSave).toBe(false);
        expect(saveSpy).not.toHaveBeenCalled();
    });
});
