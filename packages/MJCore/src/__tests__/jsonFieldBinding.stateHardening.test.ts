import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { BaseEntity } from '../generic/baseEntity';
import { EntityInfo } from '../generic/entityInfo';
import { IEntityDataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { JSONFieldBinding } from '../generic/jsonFieldBinding';
import { PRODUCT_ENTITY_ID, STANDALONE_ENTITY_ID } from './mocks/MockEntityData';
import { buildJsonEntityInfos, JsonStubProvider, JSON_MOCK_USER } from './mocks/JsonFieldMock';

interface IConfig {
    Pct: number;
    Items: Array<{ Name: string }>;
}

class ConfigEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
    get Config(): string | null {
        return this.Get('Config');
    }
    set Config(value: string | null) {
        this.Set('Config', value);
    }
    get ConfigObject(): IConfig | null {
        return this.GetJSONFieldObject<IConfig>('Config');
    }
    set ConfigObject(value: IConfig | null) {
        this.SetJSONFieldObject<IConfig>('Config', value);
    }
}

class ThrowingConfigEntity extends ConfigEntity {
    public BlockWrite = false;
    override set Config(value: string | null) {
        if (this.BlockWrite) {
            throw new Error('field write blocked');
        }
        this.Set('Config', value);
    }
    override get Config(): string | null {
        return this.Get('Config');
    }
}

class ParentWithJsonChildren extends ConfigEntity {
    public readonly Children = this.DeclareRelatedRecords<ConfigEntity>({
        Name: 'Children',
        RelatedEntity: 'Standalone Items',
        RelatedEntityJoinField: 'Name',
    });
}

let productInfo: EntityInfo;
let childInfo: EntityInfo;
let stubProvider: JsonStubProvider;

beforeAll(() => {
    const entities = buildJsonEntityInfos();
    productInfo = entities.find((e) => e.ID === PRODUCT_ENTITY_ID)!;
    const baseStandalone = entities.find((e) => e.ID === STANDALONE_ENTITY_ID)!;
    // Clone Standalone Items metadata with a JSON Config field so companion children can hold JSONType fields
    const rawChildFields = baseStandalone.Fields.map((f) => ({
        ID: f.ID,
        EntityID: f.EntityID,
        Name: f.Name,
        Type: f.Type,
        Length: f.Length,
        IsPrimaryKey: f.IsPrimaryKey,
        AllowsNull: f.AllowsNull,
        AutoIncrement: f.AutoIncrement,
        IsVirtual: f.IsVirtual,
        IsNameField: f.IsNameField,
        AllowUpdateAPI: f.AllowUpdateAPI,
        ValueListType: 'None',
        Sequence: f.Sequence,
        Status: 'Active',
        Entity: 'Standalone Items',
        EntityFieldValues: [],
    }));
    rawChildFields.push({
        ID: 'f-standalone-config',
        EntityID: STANDALONE_ENTITY_ID,
        Name: 'Config',
        Type: 'nvarchar',
        Length: -1,
        IsPrimaryKey: false,
        AllowsNull: true,
        AutoIncrement: false,
        IsVirtual: false,
        IsNameField: false,
        AllowUpdateAPI: true,
        ValueListType: 'None',
        Sequence: 99,
        Status: 'Active',
        Entity: 'Standalone Items',
        EntityFieldValues: [],
    });
    childInfo = new EntityInfo({
        ID: STANDALONE_ENTITY_ID,
        Name: 'Standalone Items',
        BaseTable: 'StandaloneItem',
        BaseView: 'vwStandaloneItems',
        SchemaName: 'dbo',
        VirtualEntity: false,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        IncludeInAPI: true,
        ParentID: null,
        Status: 'Active',
        EntityFields: rawChildFields,
        EntityPermissions: [],
        EntityRelationships: [],
        EntitySettings: [],
    });

    const allWithChild = entities.map((e) => (e.ID === STANDALONE_ENTITY_ID ? childInfo : e));
    Metadata.Provider = {
        Entities: allWithChild,
        CurrentUser: JSON_MOCK_USER,
    } as unknown as ProviderBase;
});

beforeEach(() => {
    stubProvider = new JsonStubProvider();
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('JSONFieldBinding state hardening and companion flushing', () => {
    it('parent.Save flushes un-flushed adopted JSON edits on companion children before BuildSavePlan', async () => {
        const savedRecords: Array<{ entity: string; config: unknown }> = [];
        const provider = {
            CurrentUser: JSON_MOCK_USER,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => {},
                Rollback: async () => {},
            }),
            Save: async (entity: BaseEntity) => {
                savedRecords.push({ entity: entity.EntityInfo.Name, config: entity.Get('Config') });
                return entity.GetAll();
            },
        } as unknown as IEntityDataProvider;

        const parent = new ParentWithJsonChildren(productInfo, provider);
        await parent.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Parent', Config: null }, true);

        const child = new ConfigEntity(childInfo, provider);
        await child.LoadFromData(
            {
                ID: '22222222-2222-2222-2222-222222222222',
                Name: '11111111-1111-1111-1111-111111111111',
                Config: JSON.stringify({ Pct: 10, Items: [] }),
            },
            true,
        );
        parent.Children.Add(child);

        // Adopt plain object onto child (equal to stored value so child starts clean) then mutate un-proxied ref
        const adopted: IConfig = { Pct: 10, Items: [] };
        child.ConfigObject = adopted;
        expect(child.Dirty).toBe(false);
        adopted.Pct = 55; // un-proxied mutation invisible until flushed

        expect(await parent.Save()).toBe(true);
        const childSave = savedRecords.find((r) => r.entity === 'Standalone Items');
        expect(childSave).toBeDefined();
        expect(JSON.parse(String(childSave!.config)).Pct).toBe(55);
    });

    it('direct BaseEntity.Set raw write is not overwritten by Flush or ignored by GetJSONFieldObject when un-flushed edits exist', async () => {
        const rec = new ConfigEntity(productInfo, stubProvider.Provider);
        await rec.LoadFromData(
            {
                ID: '11111111-1111-1111-1111-111111111111',
                Name: 'Row',
                Config: JSON.stringify({ Pct: 10, Items: [] }),
            },
            true,
        );

        // Trace A: direct Set to same raw text as _rawSeen while adopted object has un-flushed edit
        const mineA: IConfig = { Pct: 10, Items: [] };
        rec.ConfigObject = mineA;
        mineA.Pct = 99; // un-flushed edit
        rec.Set('Config', JSON.stringify({ Pct: 10, Items: [] }));
        rec.Validate(); // calls FlushJSONFieldObjects()
        expect(JSON.parse(rec.Config!).Pct).toBe(10);
        expect(rec.ConfigObject!.Pct).toBe(10);

        // Trace B: direct Set to differently-formatted equivalent JSON while adopted object has un-flushed edit
        const mineB: IConfig = { Pct: 10, Items: [] };
        rec.ConfigObject = mineB;
        mineB.Pct = 88; // un-flushed edit
        rec.Set('Config', JSON.stringify({ Pct: 10, Items: [] }, null, 2));
        expect(rec.ConfigObject!.Pct).toBe(10);
    });

    it('SetJSONFieldObject(null) clears a NotLoaded or empty-string JSON column instead of swallowing the write', async () => {
        // Case A: NotLoaded column
        const partial = new ConfigEntity(productInfo, stubProvider.Provider);
        await partial.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Partial' }, true);
        expect(partial.GetFieldByName('Config')!.NotLoaded).toBe(true);
        expect(partial.ConfigObject).toBeNull(); // materializes binding with _rawSeen=null, _snapshot=null

        partial.ConfigObject = null; // explicit blind clear
        expect(partial.GetFieldByName('Config')!.NotLoaded).toBe(false);
        expect(partial.FieldIsDirty('Config')).toBe(true);

        // Case B: Empty string ''
        const empty = new ConfigEntity(productInfo, stubProvider.Provider);
        await empty.LoadFromData({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Empty', Config: '' }, true);
        expect(empty.ConfigObject).toBeNull(); // materializes binding with _rawSeen='', _snapshot=null

        empty.ConfigObject = null;
        expect(empty.Config).toBeNull();
        expect(empty.FieldIsDirty('Config')).toBe(true);
    });

    it('proxy mutation rollback leaves no phantom edits when writeRaw throws and subsequent Flush does not retry', async () => {
        const rec = new ThrowingConfigEntity(productInfo, stubProvider.Provider);
        await rec.LoadFromData(
            {
                ID: '11111111-1111-1111-1111-111111111111',
                Name: 'Blocked',
                Config: JSON.stringify({ Pct: 10, Items: [{ Name: 'a' }] }),
            },
            true,
        );

        const view = rec.ConfigObject!;
        rec.BlockWrite = true;

        expect(() => {
            view.Pct = 99;
        }).toThrow('field write blocked');

        // Reading back must show clean stored state, not phantom 99
        expect(rec.ConfigObject!.Pct).toBe(10);
        expect(JSON.parse(rec.Config!).Pct).toBe(10);

        // Flush / Validate must not retry the rejected write
        expect(() => rec.Validate()).not.toThrow();

        // Also verify deleteProperty trap rollback
        const view2 = rec.ConfigObject!;
        expect(() => {
            delete (view2 as unknown as { Pct?: number }).Pct;
        }).toThrow('field write blocked');
        expect(rec.ConfigObject!.Pct).toBe(10);

        // Also verify standalone JSONFieldBinding defineProperty rollback
        let raw: string | null = JSON.stringify({ a: 1 });
        let shouldThrow = false;
        const binding = new JSONFieldBinding<{ a: number; b?: number }>(
            'Config',
            () => raw,
            (next) => {
                if (shouldThrow) throw new Error('blocked');
                raw = next;
            },
        );
        const obj = binding.GetValue()!;
        shouldThrow = true;
        expect(() => {
            Object.defineProperty(obj, 'b', { value: 2, enumerable: true, configurable: true, writable: true });
        }).toThrow('blocked');
        expect(binding.GetValue()).toEqual({ a: 1 });
        expect(() => binding.Flush()).not.toThrow();
    });
});
