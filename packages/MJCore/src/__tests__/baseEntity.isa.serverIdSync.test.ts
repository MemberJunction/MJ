import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo, EntityFieldInfo } from '../generic/entityInfo';
import { IEntityDataProvider, IMetadataProvider, EntitySaveOptions } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { UserInfo } from '../generic/securityInfo';
import { CompositeKey } from '../generic/compositeKey';

const ROOT_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const MID_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const LEAF_ENTITY_ID = '33333333-3333-4333-8333-333333333333';

function makeField(spec: {
    EntityID: string;
    Name: string;
    Type: string;
    Sequence: number;
    IsPrimaryKey?: boolean;
    AllowsNull?: boolean;
    AllowUpdateAPI?: boolean;
    IsVirtual?: boolean;
    DefaultValue?: string | null;
}): Record<string, unknown> {
    return {
        ID: `EF-${spec.EntityID}-${spec.Sequence}`,
        EntityID: spec.EntityID,
        Name: spec.Name,
        Type: spec.Type,
        Length: null,
        IsPrimaryKey: spec.IsPrimaryKey ?? false,
        AllowsNull: spec.AllowsNull ?? true,
        AllowUpdateAPI: spec.AllowUpdateAPI ?? false,
        DefaultValue: spec.DefaultValue ?? null,
        AutoIncrement: false,
        IsVirtual: spec.IsVirtual ?? false,
        Sequence: spec.Sequence,
        Status: 'Active',
    };
}

class TestISASyncEntity extends BaseEntity {
    public WireParent(parent: BaseEntity): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames =
            this.EntityInfo.ParentEntityFieldNames;
        (parent as unknown as { _childEntity: BaseEntity | null })._childEntity = this;
    }

    public override CheckPermissions(): boolean {
        return true;
    }
}

describe('BaseEntity IS-A post-save server-minted PK & read-only field sync', () => {
    let previousProvider: IMetadataProvider;
    let rootInfo: EntityInfo;
    let midInfo: EntityInfo;
    let leafInfo: EntityInfo;
    let serverMintedId: string;
    let serverCorrelationId: string;
    let provider: IEntityDataProvider & IMetadataProvider;

    beforeEach(() => {
        serverMintedId = '9492EEA7-D85D-4B04-BEE8-08B10BA6B7F8';
        serverCorrelationId = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';

        rootInfo = new EntityInfo({
            ID: ROOT_ENTITY_ID,
            Name: 'MJ: Conversations',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            SchemaName: '__mj',
            Status: 'Active',
            ParentID: null,
            AllowMultipleSubtypes: false,
            EntityFields: [
                makeField({ EntityID: ROOT_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 }),
                makeField({ EntityID: ROOT_ENTITY_ID, Name: 'Name', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 }),
                makeField({ EntityID: ROOT_ENTITY_ID, Name: 'CorrelationID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: false, Sequence: 3 }),
                makeField({ EntityID: ROOT_ENTITY_ID, Name: 'ParentOnlyVirtual', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: false, IsVirtual: true, Sequence: 4 }),
            ],
        });

        midInfo = new EntityInfo({
            ID: MID_ENTITY_ID,
            Name: 'MJ: Comments',
            BaseTable: 'Comment',
            BaseView: 'vwComments',
            SchemaName: '__mj',
            Status: 'Active',
            ParentID: ROOT_ENTITY_ID,
            AllowMultipleSubtypes: false,
            EntityFields: [
                makeField({ EntityID: MID_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 }),
                makeField({ EntityID: MID_ENTITY_ID, Name: 'CommentBody', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 }),
                makeField({ EntityID: MID_ENTITY_ID, Name: 'Name', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: true, Sequence: 3 }),
                makeField({ EntityID: MID_ENTITY_ID, Name: 'CorrelationID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: false, IsVirtual: true, Sequence: 4 }),
            ],
        });

        leafInfo = new EntityInfo({
            ID: LEAF_ENTITY_ID,
            Name: 'MJ: Field Suggestions',
            BaseTable: 'FieldSuggestion',
            BaseView: 'vwFieldSuggestions',
            SchemaName: '__mj',
            Status: 'Active',
            ParentID: MID_ENTITY_ID,
            AllowMultipleSubtypes: false,
            EntityFields: [
                makeField({ EntityID: LEAF_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Sequence: 1 }),
                makeField({ EntityID: LEAF_ENTITY_ID, Name: 'SuggestedValue', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, Sequence: 2 }),
                makeField({ EntityID: LEAF_ENTITY_ID, Name: 'CommentBody', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: true, Sequence: 3 }),
                makeField({ EntityID: LEAF_ENTITY_ID, Name: 'Name', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: true, Sequence: 4 }),
                makeField({ EntityID: LEAF_ENTITY_ID, Name: 'CorrelationID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: false, IsVirtual: true, Sequence: 5 }),
            ],
        });

        // Simulate GraphQLDataProvider behavior: IsParentEntitySave returns current in-memory values
        // (with client-minted ID), while the leaf save returns the server-minted ID and server-computed columns.
        provider = {
            Entities: [rootInfo, midInfo, leafInfo],
            CurrentUser: new UserInfo(undefined, { ID: 'USER-1', Name: 'Test', Email: 'test@example.com' }),
            Save: async (entity: BaseEntity, _user: UserInfo, options: EntitySaveOptions) => {
                if (options?.IsParentEntitySave) {
                    return entity.GetAll();
                }
                return {
                    ...entity.GetAll(),
                    ID: serverMintedId,
                    CorrelationID: serverCorrelationId,
                };
            },
            Load: async () => null,
            Delete: async () => true,
            FindISAChildEntity: async () => null,
            FindISAChildEntities: async () => [],
            SetCachedRecordName: () => undefined,
        } as unknown as IEntityDataProvider & IMetadataProvider;

        previousProvider = Metadata.Provider;
        Metadata.Provider = provider;
    });

    afterEach(() => {
        Metadata.Provider = previousProvider;
    });

    it('2-level parent.Save() delegating to child syncs server-minted PK, invalidates cached PrimaryKey, and preserves parent-only columns', async () => {
        const parent = new TestISASyncEntity(rootInfo, provider);
        parent.NewRecord();
        const clientMintedId = parent.Get('ID') as string;
        expect(clientMintedId).toBeTruthy();
        expect(clientMintedId).not.toBe(serverMintedId);
        // Prime cached PrimaryKey with the client-minted key before save
        expect(parent.PrimaryKey.Values()).toBe(clientMintedId);

        parent.Set('Name', 'Field Comment');
        parent.Set('ParentOnlyVirtual', 'keep-me');

        const child = new TestISASyncEntity(midInfo, provider);
        child.WireParent(parent);
        child.Set('ID', clientMintedId);
        child.Set('CommentBody', 'Hello');

        const saved = await parent.Save();
        expect(saved).toBe(true);

        expect(parent.Get('ID')).toBe(serverMintedId);
        expect(parent.PrimaryKey.Values()).toBe(serverMintedId);
        expect(parent.Get('CorrelationID')).toBe(serverCorrelationId);
        expect(parent.Get('ParentOnlyVirtual')).toBe('keep-me');
        expect(parent.Dirty).toBe(false);
        expect(parent.IsSaved).toBe(true);

        expect(child.Get('ID')).toBe(serverMintedId);
        expect(child.PrimaryKey.Values()).toBe(serverMintedId);
        expect(child.Get('CorrelationID')).toBe(serverCorrelationId);
        expect(child.Dirty).toBe(false);
        expect(child.IsSaved).toBe(true);
    });

    it('3-level IS-A chain (FieldSuggestion -> Comment -> Conversation) syncs server-minted PK through all levels', async () => {
        const root = new TestISASyncEntity(rootInfo, provider);
        const mid = new TestISASyncEntity(midInfo, provider);
        const leaf = new TestISASyncEntity(leafInfo, provider);
        mid.WireParent(root);
        leaf.WireParent(mid);
        leaf.NewRecord();

        const clientMintedId = root.Get('ID') as string;
        expect(clientMintedId).not.toBe(serverMintedId);

        leaf.Set('Name', 'Priority');
        leaf.Set('CommentBody', 'Suggest High');
        leaf.Set('SuggestedValue', 'High');

        const saved = await leaf.Save();
        expect(saved).toBe(true);

        for (const level of [root, mid, leaf]) {
            expect(level.Get('ID')).toBe(serverMintedId);
            expect(level.PrimaryKey.Values()).toBe(serverMintedId);
            expect(level.Get('CorrelationID')).toBe(serverCorrelationId);
            expect(level.Dirty).toBe(false);
            expect(level.IsSaved).toBe(true);
        }
        expect(root.PrimaryKey).toBeInstanceOf(CompositeKey);
        expect(root.EntityInfo.Fields.find(f => f.Name === 'ID')).toBeInstanceOf(EntityFieldInfo);
    });
});
