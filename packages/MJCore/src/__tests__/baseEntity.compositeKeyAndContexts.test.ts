import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { BaseEntity, CloneContext, SyncContext } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { EntityInfo } from '../generic/entityInfo';
import { IEntityDataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { UserInfo } from '../generic/securityInfo';
import {
    ALL_ENTITY_DATA,
    MEETING_ENTITY_ID,
    MOCK_ROLE_ID,
    MOCK_USER_ID,
    PRODUCT_ENTITY_ID,
    STANDALONE_ENTITY_ID,
} from './mocks/MockEntityData';

const TEST_USER = {
    ID: MOCK_USER_ID,
    Name: 'Test User',
    Email: 'test@example.com',
    UserRoles: [{ RoleID: MOCK_ROLE_ID, Role: 'Admin' }],
} as unknown as UserInfo;

const SAMPLE_SYNC: SyncContext = {
    OriginDeploymentID: 'dep-1',
    PairingID: 'pair-1',
    RunID: 'run-1',
    OriginChangeIDs: ['chg-1'],
};

const SAMPLE_CLONE: CloneContext = {
    CloneLogID: 'clone-1',
    SourceRecordID: 'src-1',
    RootEntityName: 'Products',
};

class TestEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
    public WireParent(parent: BaseEntity): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames =
            this.EntityInfo.ParentEntityFieldNames;
        (parent as unknown as { _childEntity: BaseEntity | null })._childEntity = this;
    }
}

let productInfo: EntityInfo;
let meetingInfo: EntityInfo;
let standaloneInfo: EntityInfo;

beforeAll(() => {
    const entities = ALL_ENTITY_DATA.map((d) => new EntityInfo(d));
    productInfo = entities.find((e) => e.ID === PRODUCT_ENTITY_ID)!;
    meetingInfo = entities.find((e) => e.ID === MEETING_ENTITY_ID)!;
    standaloneInfo = entities.find((e) => e.ID === STANDALONE_ENTITY_ID)!;

    Metadata.Provider = {
        Entities: entities,
        CurrentUser: TEST_USER,
    } as unknown as ProviderBase;
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

describe('BaseEntity PrimaryKey cache, LoadFromData slow path, provenance contexts, and saved state', () => {
    it('invalidates _compositeKey on Set(PK), SetMany(PK), LoadFromData slow path, and Revert()', async () => {
        // After NewRecord(), UUID PK has _neverSet reset so Set(PK) and SetMany(PK) update it
        const entity = new TestEntity(standaloneInfo);
        entity.NewRecord();
        const generatedId = entity.PrimaryKey.Values();
        expect(generatedId).toBeTruthy();

        // Set(PK) updates PK and invalidates cached _compositeKey
        entity.Set('ID', '22222222-2222-2222-2222-222222222222');
        expect(entity.PrimaryKey.Values()).toBe('22222222-2222-2222-2222-222222222222');

        // SetMany(PK) after ResetNeverSetFlag invalidates cached _compositeKey
        entity.GetFieldByName('ID')!.ResetNeverSetFlag();
        entity.SetMany({ ID: '33333333-3333-3333-3333-333333333333' }, true, false, true);
        expect(entity.PrimaryKey.Values()).toBe('33333333-3333-3333-3333-333333333333');

        // Revert() invalidates cached _compositeKey when a PK reverts to OldValue
        const idField = entity.GetFieldByName('ID')!;
        idField.RestoreOldValue('11111111-1111-1111-1111-111111111111');
        idField.ResetNeverSetFlag();
        entity.Set('Name', 'DirtySoRevertRuns');
        expect(entity.PrimaryKey.Values()).toBe('33333333-3333-3333-3333-333333333333');
        entity.Revert();
        expect(entity.PrimaryKey.Values()).toBe('11111111-1111-1111-1111-111111111111');

        // LoadFromData slow path invalidates cached _compositeKey
        await entity.LoadFromData({ ID: '44444444-4444-4444-4444-444444444444', Name: 'Four' });
        expect(entity.PrimaryKey.Values()).toBe('44444444-4444-4444-4444-444444444444');
    });

    it('LoadFromData slow path updates ReadOnly PK on cross-record reuse, clears _compositeKey, and leaves fields clean', async () => {
        const entity = new TestEntity(productInfo);
        // First load (fast path), omits Price so Price is NotLoaded
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'First' });
        expect(entity.PrimaryKey.Values()).toBe('11111111-1111-1111-1111-111111111111');
        expect(entity.GetFieldByName('Price')!.NotLoaded).toBe(true);

        // Second load (slow path) for a DIFFERENT record with ReadOnly PK and previously-NotLoaded Price
        await entity.LoadFromData({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Second', Price: 42 });

        expect(entity.Get('ID')).toBe('22222222-2222-2222-2222-222222222222');
        expect(entity.PrimaryKey.Values()).toBe('22222222-2222-2222-2222-222222222222');
        expect(entity.Get('Name')).toBe('Second');
        expect(entity.Get('Price')).toBe(42);
        expect(entity.GetFieldByName('Price')!.NotLoaded).toBe(false);
        expect(entity.GetFieldByName('Price')!.Dirty).toBe(false);
        expect(entity.Dirty).toBe(false);
    });

    it('LoadFromData with new values for the same record leaves them dirty, so the next save writes them', async () => {
        const writes: Array<Record<string, unknown>> = [];
        const provider = {
            CurrentUser: TEST_USER,
            Save: async (e: BaseEntity) => {
                writes.push({ Name: e.Get('Name'), Price: e.Get('Price') });
                return e.GetAll();
            },
        } as unknown as IEntityDataProvider;
        const id = 'abcdef11-1111-1111-1111-111111111111';

        const loaded = new TestEntity(productInfo, provider);
        await loaded.LoadFromData({ ID: id, Name: 'v1', Price: 10 });
        await loaded.LoadFromData({ ID: id.toUpperCase(), Name: 'v2', Price: 10 });
        expect(loaded.Dirty).toBe(true);
        expect(loaded.GetFieldByName('Name')!.OldValue).toBe('v1');
        expect(await loaded.Save()).toBe(true);

        // Price was never loaded, so there is no stored value to compare the new one with
        const partial = new TestEntity(productInfo, provider);
        await partial.LoadFromData({ ID: id, Name: 'v1' });
        await partial.LoadFromData({ ID: id, Name: 'v1', Price: 42 });
        expect(partial.Dirty).toBe(true);
        expect(await partial.Save()).toBe(true);

        expect(writes).toEqual([
            { Name: 'v2', Price: 10 },
            { Name: 'v1', Price: 42 },
        ]);
    });

    it('provenance contexts clear across record resets, enforce mutual exclusion, and propagate across IS-A chains', async () => {
        const provider = {
            CurrentUser: TEST_USER,
            Load: async () => ({ ID: '22222222-2222-2222-2222-222222222222', Name: 'Loaded' }),
            Delete: async () => true,
            Save: async (e: BaseEntity) => e.GetAll(),
        } as unknown as IEntityDataProvider;

        const entity = new TestEntity(standaloneInfo, provider);
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'R1' }, true);

        // Mutual exclusion: setting one clears the others
        entity.SetSyncContext(SAMPLE_SYNC);
        expect(entity.SyncContext).toEqual(SAMPLE_SYNC);
        entity.SetRestoreContext('chg-restore-1', 'reason');
        expect(entity.RestoreContext?.SourceChangeID).toBe('chg-restore-1');
        expect(entity.SyncContext).toBeNull();
        expect(entity.CloneContext).toBeNull();
        entity.SetCloneContext(SAMPLE_CLONE);
        expect(entity.CloneContext).toEqual(SAMPLE_CLONE);
        expect(entity.RestoreContext).toBeNull();
        expect(entity.SyncContext).toBeNull();

        // Cleared on NewRecord
        entity.NewRecord();
        expect(entity.CloneContext).toBeNull();

        // Cleared on Hydrate
        entity.SetSyncContext(SAMPLE_SYNC);
        entity.Hydrate({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Hydrated' });
        expect(entity.SyncContext).toBeNull();

        // Cleared on LoadFromData
        entity.SetRestoreContext('chg-2');
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'LFD' });
        expect(entity.RestoreContext).toBeNull();

        // Cleared on InnerLoad
        entity.SetCloneContext(SAMPLE_CLONE);
        await entity.InnerLoad(CompositeKey.FromID('22222222-2222-2222-2222-222222222222'));
        expect(entity.CloneContext).toBeNull();

        // Cleared on From
        entity.SetSyncContext(SAMPLE_SYNC);
        entity.From({ Name: 'FromData' });
        expect(entity.SyncContext).toBeNull();

        // Cleared on Delete -> NewRecord
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Del' }, true);
        entity.SetSyncContext(SAMPLE_SYNC);
        expect(await entity.Delete()).toBe(true);
        expect(entity.SyncContext).toBeNull();

        // IS-A chain propagation (both immediate and when child is linked after SetSyncContext)
        const observedContexts: Array<{ entity: string; sync: SyncContext | null }> = [];
        const isaProvider = {
            CurrentUser: TEST_USER,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => {},
                Rollback: async () => {},
            }),
            Save: async (e: BaseEntity) => {
                observedContexts.push({ entity: e.EntityInfo.Name, sync: e.SyncContext });
                return e.GetAll();
            },
        } as unknown as IEntityDataProvider;

        const parent = new TestEntity(productInfo, isaProvider);
        const child = new TestEntity(meetingInfo, isaProvider);
        parent.NewRecord();
        parent.Set('Name', 'Summit');
        // Set context on parent BEFORE linking child
        parent.SetSyncContext(SAMPLE_SYNC);
        child.WireParent(parent);
        child.Set('MaxAttendees', 50);

        expect(await parent.Save()).toBe(true);
        expect(observedContexts).toEqual([
            { entity: 'Products', sync: SAMPLE_SYNC },
            { entity: 'Meetings', sync: SAMPLE_SYNC },
        ]);

        // Clearing on child clears parent too
        child.ClearSyncContext();
        expect(parent.SyncContext).toBeNull();
        expect(child.SyncContext).toBeNull();
    });

    it('SetMany(..., true) after NewRecord does not mark unsaved record IsSaved, and Hydrate/From without PK clear _everSaved', async () => {
        const entity = new TestEntity(productInfo);
        entity.NewRecord();
        // NewRecord auto-generated a UUID PK, but the record has never been saved
        expect(entity.Get('ID')).toBeTruthy();
        expect(entity.IsSaved).toBe(false);

        entity.SetMany({ Name: 'Unsaved Product' }, false, true);
        expect(entity.IsSaved).toBe(false);
        expect(entity.RecordLoaded).toBe(false);

        // Now load a saved record and re-hydrate / From without a PK
        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Saved' }, true);
        expect(entity.IsSaved).toBe(true);

        entity.Hydrate({ Name: 'NoPkHydrate' });
        expect(entity.Get('ID')).toBeNull();
        expect(entity.IsSaved).toBe(false);
        expect(entity.RecordLoaded).toBe(false);

        await entity.LoadFromData({ ID: '11111111-1111-1111-1111-111111111111', Name: 'SavedAgain' }, true);
        expect(entity.IsSaved).toBe(true);

        entity.From({ Name: 'NoPkFrom' });
        expect(entity.Get('ID')).toBeNull();
        expect(entity.IsSaved).toBe(false);
        expect(entity.RecordLoaded).toBe(false);
    });
});
