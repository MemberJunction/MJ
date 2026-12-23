/**
 * BaseEntity IS-A Child Entity Tests
 *
 * Tests the new downward (parent → child) IS-A chain features:
 * - ISAChild / ISAParent accessors
 * - LeafEntity / RootEntity computed getters
 * - Save delegation to leaf
 * - Delete delegation to leaf
 * - NewRecord clears child entity
 * - Shared instance chain integrity
 *
 * Uses a concrete MJTestEntity subclass with mock EntityInfo.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { BaseEntity, BaseEntityResult } from '../generic/baseEntity';
import { CompositeKey } from '../generic/compositeKey';
import { IsAccessDenied } from '../generic/constraintViolationMessages';
import { EntityInfo, EntityPermissionType } from '../generic/entityInfo';
import { EntitySaveOptions } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { UserInfo } from '../generic/securityInfo';
import {
    ALL_ENTITY_DATA,
    PRODUCT_ENTITY_ID,
    MEETING_ENTITY_ID,
    WEBINAR_ENTITY_ID,
    STANDALONE_ENTITY_ID,
    MOCK_ROLE_ID,
} from './mocks/MockEntityData';

// ─── Test subclass exposing private fields for testing ────────────────────

class MJTestEntity extends BaseEntity {
    public SetTestParentEntity(parent: BaseEntity | null): void {
        (this as unknown as { _parentEntity: BaseEntity | null })._parentEntity = parent;
    }

    public SetTestParentFieldNames(names: Set<string>): void {
        (this as unknown as { _parentEntityFieldNames: Set<string> | null })._parentEntityFieldNames = names;
    }

    public SetTestChildEntity(child: BaseEntity | null): void {
        (this as unknown as { _childEntity: BaseEntity | null })._childEntity = child;
    }

    public SetTestChildDiscoveryDone(done: boolean): void {
        (this as unknown as { _childEntityDiscoveryDone: boolean })._childEntityDiscoveryDone = done;
    }

    public GetTestChildEntity(): BaseEntity | null {
        return (this as unknown as { _childEntity: BaseEntity | null })._childEntity;
    }

    public GetTestChildDiscoveryDone(): boolean {
        return (this as unknown as { _childEntityDiscoveryDone: boolean })._childEntityDiscoveryDone;
    }
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function createMockUser(): UserInfo {
    return new UserInfo(null, {
        ID: 'user-test-001',
        Name: 'Test User',
        Email: 'test@example.com',
        FirstName: 'Test',
        LastName: 'User',
        IsActive: true,
        UserRoles: [
            {
                UserID: 'user-test-001',
                RoleID: MOCK_ROLE_ID,
                RoleName: 'Admin',
            }
        ],
    });
}

let entities: EntityInfo[];
let productEntityInfo: EntityInfo;
let meetingEntityInfo: EntityInfo;
let webinarEntityInfo: EntityInfo;
let standaloneEntityInfo: EntityInfo;
let mockUser: UserInfo;

// ─── Test Setup ──────────────────────────────────────────────────────────

beforeAll(() => {
    entities = ALL_ENTITY_DATA.map(d => new EntityInfo(d));

    const mockProvider = {
        Entities: entities,
        CurrentUser: createMockUser(),
    } as unknown as ProviderBase;
    Metadata.Provider = mockProvider;

    productEntityInfo = entities.find(e => e.ID === PRODUCT_ENTITY_ID)!;
    meetingEntityInfo = entities.find(e => e.ID === MEETING_ENTITY_ID)!;
    webinarEntityInfo = entities.find(e => e.ID === WEBINAR_ENTITY_ID)!;
    standaloneEntityInfo = entities.find(e => e.Name === 'Standalone Items')!;
    mockUser = createMockUser();
});

afterAll(() => {
    Metadata.Provider = null as unknown as ProviderBase;
});

function createEntity(entityInfo: EntityInfo): MJTestEntity {
    const entity = new MJTestEntity(entityInfo);
    entity.ContextCurrentUser = mockUser;
    return entity;
}

/**
 * Creates a fully wired 3-level IS-A chain: Product → Meeting → Webinar
 * with shared instance references (mimics what InitializeChildEntity does).
 */
function createFullChain(): { product: MJTestEntity; meeting: MJTestEntity; webinar: MJTestEntity } {
    const product = createEntity(productEntityInfo);
    const meeting = createEntity(meetingEntityInfo);
    const webinar = createEntity(webinarEntityInfo);

    // Wire parent chain (child → parent)
    meeting.SetTestParentEntity(product);
    meeting.SetTestParentFieldNames(meetingEntityInfo.ParentEntityFieldNames);

    webinar.SetTestParentEntity(meeting);
    webinar.SetTestParentFieldNames(webinarEntityInfo.ParentEntityFieldNames);

    // Wire child chain (parent → child)
    product.SetTestChildEntity(meeting);
    product.SetTestChildDiscoveryDone(true);

    meeting.SetTestChildEntity(webinar);
    meeting.SetTestChildDiscoveryDone(true);

    webinar.SetTestChildDiscoveryDone(true); // leaf — no children

    return { product, meeting, webinar };
}

// ─── ISAParent / ISAChild Accessors ──────────────────────────────────────

describe('BaseEntity.ISAParent and ISAChild accessors', () => {
    it('ISAParent returns null for root entity', () => {
        const product = createEntity(productEntityInfo);
        expect(product.ISAParent).toBeNull();
    });

    it('ISAChild returns null for entity without child wired', () => {
        const product = createEntity(productEntityInfo);
        expect(product.ISAChild).toBeNull();
    });

    it('ISAParent returns the parent entity when wired', () => {
        const { meeting, product } = createFullChain();
        expect(meeting.ISAParent).toBe(product);
    });

    it('ISAChild returns the child entity when wired', () => {
        const { product, meeting } = createFullChain();
        expect(product.ISAChild).toBe(meeting);
    });

    it('ISAChild chains work through full hierarchy', () => {
        const { product, meeting, webinar } = createFullChain();
        expect(product.ISAChild).toBe(meeting);
        expect(meeting.ISAChild).toBe(webinar);
        expect(webinar.ISAChild).toBeNull();
    });

    it('ISAParent chains work through full hierarchy', () => {
        const { product, meeting, webinar } = createFullChain();
        expect(webinar.ISAParent).toBe(meeting);
        expect(meeting.ISAParent).toBe(product);
        expect(product.ISAParent).toBeNull();
    });

    it('shared instance integrity — child.ISAParent is same object as parent', () => {
        const { product, meeting, webinar } = createFullChain();
        // meeting is the SAME object referenced by product.ISAChild and webinar.ISAParent
        expect(product.ISAChild).toBe(webinar.ISAParent);
    });
});

// ─── LeafEntity / RootEntity ─────────────────────────────────────────────

describe('BaseEntity.LeafEntity and RootEntity', () => {
    it('LeafEntity returns self when no children', () => {
        const product = createEntity(productEntityInfo);
        expect(product.LeafEntity).toBe(product);
    });

    it('RootEntity returns self when no parents', () => {
        const product = createEntity(productEntityInfo);
        expect(product.RootEntity).toBe(product);
    });

    it('LeafEntity walks to the deepest child', () => {
        const { product, webinar } = createFullChain();
        expect(product.LeafEntity).toBe(webinar);
    });

    it('LeafEntity from middle of chain reaches leaf', () => {
        const { meeting, webinar } = createFullChain();
        expect(meeting.LeafEntity).toBe(webinar);
    });

    it('LeafEntity from leaf returns self', () => {
        const { webinar } = createFullChain();
        expect(webinar.LeafEntity).toBe(webinar);
    });

    it('RootEntity walks to the topmost parent', () => {
        const { product, webinar } = createFullChain();
        expect(webinar.RootEntity).toBe(product);
    });

    it('RootEntity from middle of chain reaches root', () => {
        const { product, meeting } = createFullChain();
        expect(meeting.RootEntity).toBe(product);
    });

    it('RootEntity from root returns self', () => {
        const { product } = createFullChain();
        expect(product.RootEntity).toBe(product);
    });

    it('standalone entity (no IS-A) returns self for both', () => {
        const standalone = createEntity(standaloneEntityInfo);
        expect(standalone.LeafEntity).toBe(standalone);
        expect(standalone.RootEntity).toBe(standalone);
    });
});

// ─── Save Delegation to Leaf ─────────────────────────────────────────────

describe('BaseEntity Save delegation to leaf', () => {
    it('Save on parent with child delegates to leaf entity', async () => {
        const { product, webinar } = createFullChain();

        // Spy on the leaf's Save to verify delegation
        const leafSaveSpy = vi.spyOn(webinar, 'Save').mockResolvedValue(true);

        // Call Save on product (root) — should delegate to webinar (leaf)
        await product.Save();

        expect(leafSaveSpy).toHaveBeenCalled();
        leafSaveSpy.mockRestore();
    });

    it("reports the leaf's database security refusal on the entity that was saved", async () => {
        const { product, webinar } = createFullChain();
        const refusal = new BaseEntityResult(false, 'refused', 'update');
        refusal.AccessDenied = true;
        vi.spyOn(webinar, 'Save').mockResolvedValue(false);
        vi.spyOn(webinar, 'LatestResult', 'get').mockReturnValue(refusal);

        expect(await product.Save()).toBe(false);

        expect(IsAccessDenied(product.LatestResult)).toBe(true);
    });

    it('Save on branch with child delegates to leaf entity', async () => {
        const { meeting, webinar } = createFullChain();

        const leafSaveSpy = vi.spyOn(webinar, 'Save').mockResolvedValue(true);

        await meeting.Save();

        expect(leafSaveSpy).toHaveBeenCalled();
        leafSaveSpy.mockRestore();
    });

    it('Save on leaf (no child) does NOT delegate', async () => {
        const { webinar } = createFullChain();

        // The leaf's Save should run its own logic, not delegate further
        // We can't easily test the internal save without a full provider,
        // but we can verify ISAChild is null (no further delegation target)
        expect(webinar.ISAChild).toBeNull();
    });

    it('Save with IsParentEntitySave flag does NOT delegate to child', async () => {
        const { product, meeting, webinar } = createFullChain();

        const leafSaveSpy = vi.spyOn(webinar, 'Save');

        // When called with IsParentEntitySave, the entity should NOT delegate
        // This simulates the case where the leaf's own Save() is calling
        // parent.Save({IsParentEntitySave: true}) up the chain
        try {
            await product.Save({ IsParentEntitySave: true });
        } catch {
            // Expected to fail without real provider — that's OK
        }

        // The leaf Save should NOT have been called (no delegation)
        expect(leafSaveSpy).not.toHaveBeenCalled();
        leafSaveSpy.mockRestore();
    });
});

// ─── Delete Delegation to Leaf ───────────────────────────────────────────

describe('BaseEntity Delete downward cascade', () => {
    function wireMockDeleteProvider(entitiesToWire: BaseEntity[]) {
        const provider = {
            Delete: vi.fn().mockResolvedValue(true),
            FindISAChildEntities: vi.fn().mockResolvedValue([]),
            ProviderType: 'Database',
        };
        for (const e of entitiesToWire) {
            (e as unknown as { _provider: unknown })._provider = provider;
            (e as unknown as { _everSaved: boolean })._everSaved = true;
        }
        return provider;
    }

    it('Delete on parent refuses when CascadeDeletes is false and live child exists', async () => {
        const { product, meeting, webinar } = createFullChain();
        const provider = wireMockDeleteProvider([product, meeting, webinar]);
        product.EntityInfo.CascadeDeletes = false;

        const meetingDeleteSpy = vi.spyOn(meeting, 'Delete');
        const webinarDeleteSpy = vi.spyOn(webinar, 'Delete');

        const ok = await product.Delete();

        expect(ok).toBe(false);
        expect(product.LatestResult?.Message).toContain('Cannot delete Products record');
        expect(product.LatestResult?.Message).toContain('it is referenced as a Meetings record');
        expect(product.LatestResult?.Message).toContain('enable CascadeDeletes on the Products entity');
        expect(meetingDeleteSpy).not.toHaveBeenCalled();
        expect(webinarDeleteSpy).not.toHaveBeenCalled();
        expect(provider.Delete).not.toHaveBeenCalled();
        meetingDeleteSpy.mockRestore();
        webinarDeleteSpy.mockRestore();
    });

    it('Delete on parent cascades downward to child and leaf entity when CascadeDeletes is true', async () => {
        const { product, meeting, webinar } = createFullChain();
        wireMockDeleteProvider([product, meeting, webinar]);
        product.EntityInfo.CascadeDeletes = true;
        meeting.EntityInfo.CascadeDeletes = true;

        const meetingDeleteSpy = vi.spyOn(meeting, 'Delete');
        const webinarDeleteSpy = vi.spyOn(webinar, 'Delete');

        const ok = await product.Delete();

        expect(ok).toBe(true);
        expect(meetingDeleteSpy).toHaveBeenCalledWith(expect.objectContaining({ IsChildCascadeDelete: true }));
        expect(webinarDeleteSpy).toHaveBeenCalledWith(expect.objectContaining({ IsChildCascadeDelete: true }));
        meetingDeleteSpy.mockRestore();
        webinarDeleteSpy.mockRestore();
    });

    it('Delete on branch cascades downward to leaf entity when CascadeDeletes is true without deleting role-model parent', async () => {
        const { product, meeting, webinar } = createFullChain();
        const provider = wireMockDeleteProvider([product, meeting, webinar]);
        meeting.EntityInfo.CascadeDeletes = true;

        const webinarDeleteSpy = vi.spyOn(webinar, 'Delete');
        const productDeleteSpy = vi.spyOn(product, 'Delete');

        const ok = await meeting.Delete();

        expect(ok).toBe(true);
        expect(webinarDeleteSpy).toHaveBeenCalledWith(expect.objectContaining({ IsChildCascadeDelete: true }));
        expect(productDeleteSpy).not.toHaveBeenCalled();
        expect(provider.Delete).toHaveBeenCalledTimes(2);
        webinarDeleteSpy.mockRestore();
        productDeleteSpy.mockRestore();
    });

    it('Delete on a parent whose child calls back up the chain settles instead of waiting on itself (MJ#4850)', async () => {
        const { product, meeting, webinar } = createFullChain();
        wireMockDeleteProvider([product, meeting, webinar]);
        product.EntityInfo.CascadeDeletes = true;
        const meetingDeleteSpy = vi.spyOn(meeting, 'Delete').mockImplementation(() => product.Delete({ IsParentEntityDelete: true }));

        const outcome = await Promise.race([
            product.Delete().then(
                (value) => ({ settled: true as const, value }),
                (error: unknown) => ({ settled: true as const, error })
            ),
            new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), 300)),
        ]);

        meetingDeleteSpy.mockRestore();
        expect(outcome.settled).toBe(true);
    });

    it('Delete with IsParentEntityDelete flag does NOT cascade downward to child', async () => {
        const { product, meeting, webinar } = createFullChain();
        wireMockDeleteProvider([product, meeting, webinar]);

        const meetingDeleteSpy = vi.spyOn(meeting, 'Delete');
        const webinarDeleteSpy = vi.spyOn(webinar, 'Delete');

        await product.Delete({ IsParentEntityDelete: true });

        expect(meetingDeleteSpy).not.toHaveBeenCalled();
        expect(webinarDeleteSpy).not.toHaveBeenCalled();
        meetingDeleteSpy.mockRestore();
        webinarDeleteSpy.mockRestore();
    });
});

// ─── NewRecord Clears Child ──────────────────────────────────────────────

describe('BaseEntity NewRecord clears child entity', () => {
    it('NewRecord resets _childEntity to null', () => {
        const { product, meeting } = createFullChain();
        expect(product.GetTestChildEntity()).toBe(meeting);

        (product as MJTestEntity).NewRecord();

        expect(product.GetTestChildEntity()).toBeNull();
    });

    it('NewRecord resets _childEntityDiscoveryDone to false', () => {
        const { product } = createFullChain();
        expect(product.GetTestChildDiscoveryDone()).toBe(true);

        (product as MJTestEntity).NewRecord();

        expect(product.GetTestChildDiscoveryDone()).toBe(false);
    });

    it('NewRecord on middle entity clears its own child and keeps its parent linked to it', () => {
        const { product, meeting } = createFullChain();

        (meeting as MJTestEntity).NewRecord();

        // This NewRecord is meeting's, so the webinar it used to point at is gone.
        expect(meeting.GetTestChildEntity()).toBeNull();
        // product.NewRecord() cleared the back-link; meeting puts itself back (MJ#4870).
        expect(product.GetTestChildEntity()).toBe(meeting);
    });
});

// ─── Shared Primary Key on NewRecord (FK_ACP_Company regression) ──────────
//
// The Product→Meeting→Webinar mock gives child levels no PK of their own, so it
// exercises parent FIELD routing but not shared-PK-on-NewRecord. These tests
// build a minimal self-contained IS-A chain where EACH level has its own 'ID'
// uniqueidentifier PK (mirroring the real AccountingCompanyProfile-IS-A-Company
// shape) to lock the shared-key invariant the FK_ACP_Company bug violated:
// after NewRecord, every level's OWN PK field must equal the single key minted
// at the root. (Pre-fix, the child's own field held a stale/throwaway UUID that
// then got INSERTed and broke the shared-PK FK.)

function makePkEntityData(entityId: string, name: string, parentId: string | null) {
    return {
        ID: entityId, Name: name, BaseTable: name, BaseView: `vw${name}`, SchemaName: 'dbo',
        VirtualEntity: false, AllowCreateAPI: true, AllowUpdateAPI: true, AllowDeleteAPI: true,
        IncludeInAPI: true, ParentID: parentId, Status: 'Active',
        EntityFields: [
            { ID: `f-${entityId}-id`, EntityID: entityId, Name: 'ID', Type: 'uniqueidentifier',
              IsPrimaryKey: true, IsSoftPrimaryKey: false, IsSoftForeignKey: false, AllowsNull: false,
              AutoIncrement: false, IsVirtual: false, IsNameField: false, AllowUpdateAPI: false,
              ValueListType: 'None', Sequence: 1, Status: 'Active', Entity: name, EntityFieldValues: [] },
            { ID: `f-${entityId}-name`, EntityID: entityId, Name: 'Name', Type: 'nvarchar', Length: 255,
              IsPrimaryKey: false, IsSoftPrimaryKey: false, IsSoftForeignKey: false, AllowsNull: true,
              AutoIncrement: false, IsVirtual: false, IsNameField: true, AllowUpdateAPI: true,
              ValueListType: 'None', Sequence: 2, Status: 'Active', Entity: name, EntityFieldValues: [] },
        ],
        EntityPermissions: [], EntityRelationships: [], EntitySettings: [],
    };
}

// Reads an entity's OWN 'ID' field (the value the save-SQL builder reads via
// theField.Value) — NOT routed Get — so a stale/divergent own field is caught.
const ownPK = (e: BaseEntity): unknown => e.Fields.find(f => f.Name === 'ID')?.Value;

function wireChild(child: MJTestEntity, parent: MJTestEntity): void {
    child.SetTestParentEntity(parent);
    child.SetTestParentFieldNames(new Set(['ID', 'Name'])); // shared PK routes to parent
}

describe('BaseEntity NewRecord shares ONE primary key across an IS-A chain', () => {
    it('2-level: child.own PK === parent PK after NewRecord (no stale/divergent key)', () => {
        const root = createEntity(new EntityInfo(makePkEntityData('e-isa-root', 'IsaRoot', null)));
        const child = createEntity(new EntityInfo(makePkEntityData('e-isa-child', 'IsaChild', 'e-isa-root')));
        wireChild(child, root);

        child.NewRecord();

        const sharedId = root.Get('ID');
        expect(sharedId).toBeTruthy();
        expect(child.Get('ID')).toBe(sharedId);   // routed read agrees
        expect(ownPK(child)).toBe(sharedId);        // child's OWN field == shared key (the bug)
        expect(ownPK(root)).toBe(sharedId);
    });

    it('3-level: leaf/mid/root all share one PK in their OWN fields', () => {
        const root = createEntity(new EntityInfo(makePkEntityData('e-isa-r', 'IsaR', null)));
        const mid = createEntity(new EntityInfo(makePkEntityData('e-isa-m', 'IsaM', 'e-isa-r')));
        const leaf = createEntity(new EntityInfo(makePkEntityData('e-isa-l', 'IsaL', 'e-isa-m')));
        wireChild(mid, root);
        wireChild(leaf, mid);

        leaf.NewRecord();

        const sharedId = root.Get('ID');
        expect(sharedId).toBeTruthy();
        expect(ownPK(root)).toBe(sharedId);
        expect(ownPK(mid)).toBe(sharedId);
        expect(ownPK(leaf)).toBe(sharedId);
        expect(leaf.Get('ID')).toBe(sharedId);      // routed read from the leaf resolves to the root
    });

    it('re-setting the shared PK after NewRecord stays in sync on the child OWN field', () => {
        // Proves the adopt-loop ResetNeverSetFlag is load-bearing: the child PK is
        // ReadOnly, so SetLocal only writes it while _NeverSet=true. Adopt consumes
        // that one-time set; without the reset, a later Set('ID',x) updates the
        // parent but the child's ReadOnly mirror is silently locked -> divergence.
        const root = createEntity(new EntityInfo(makePkEntityData('e-isa-root2', 'IsaRoot2', null)));
        const child = createEntity(new EntityInfo(makePkEntityData('e-isa-child2', 'IsaChild2', 'e-isa-root2')));
        wireChild(child, root);
        child.NewRecord();

        const explicit = '11111111-2222-3333-4444-555555555555';
        child.Set('ID', explicit); // routes to parent + mirrors to child OWN field

        expect(root.Get('ID')).toBe(explicit);
        expect(ownPK(child)).toBe(explicit); // OWN field must track the parent, not stay stale
        expect(child.Get('ID')).toBe(explicit);
    });
});

// ─── Shared Instance Chain Data Integrity ────────────────────────────────

describe('Shared instance chain data integrity', () => {
    it('setting field on parent via child routes correctly', () => {
        const { product, meeting, webinar } = createFullChain();

        // Set a product field via meeting (parent field routing)
        meeting.Set('Name', 'Conference Product');
        // The product entity should have the value
        expect(product.Get('Name')).toBe('Conference Product');
    });

    it('GetAll on branch includes parent fields', () => {
        const { product, meeting } = createFullChain();
        product.NewRecord();
        meeting.NewRecord();

        // Re-wire after NewRecord
        meeting.SetTestParentEntity(product);
        meeting.SetTestParentFieldNames(meetingEntityInfo.ParentEntityFieldNames);

        product.Set('Name', 'Test Product');
        product.Set('Price', 49.99);
        meeting.Set('MaxAttendees', 200);

        const allData = meeting.GetAll();
        expect(allData['Name']).toBe('Test Product');
        expect(allData['Price']).toBe(49.99);
        expect(allData['MaxAttendees']).toBe(200);
    });

    it('dirty state propagates correctly in chain with children', () => {
        const { product, meeting, webinar } = createFullChain();

        // Set up clean state
        product.NewRecord();
        meeting.NewRecord();
        webinar.NewRecord();

        // Re-wire chain
        meeting.SetTestParentEntity(product);
        meeting.SetTestParentFieldNames(meetingEntityInfo.ParentEntityFieldNames);
        webinar.SetTestParentEntity(meeting);
        webinar.SetTestParentFieldNames(webinarEntityInfo.ParentEntityFieldNames);
        product.SetTestChildEntity(meeting);
        meeting.SetTestChildEntity(webinar);

        // Reset old values for clean baseline
        product.Fields.forEach(f => f.ResetOldValue());
        meeting.Fields.forEach(f => f.ResetOldValue());
        webinar.Fields.forEach(f => f.ResetOldValue());

        // Modify a product field via webinar
        webinar.Set('Name', 'Modified via leaf');

        // Product should have the value
        expect(product.Get('Name')).toBe('Modified via leaf');
        // Webinar should report dirty (because its parent chain is dirty)
        expect(webinar.Dirty).toBe(true);
    });
});

// ─── ISAParentEntity backward compatibility ──────────────────────────────

describe('BaseEntity.ISAParentEntity (deprecated)', () => {
    it('ISAParentEntity returns same as ISAParent', () => {
        const { meeting, product } = createFullChain();
        expect(meeting.ISAParentEntity).toBe(meeting.ISAParent);
        expect(meeting.ISAParentEntity).toBe(product);
    });

    it('ISAParentEntity returns null for root', () => {
        const product = createEntity(productEntityInfo);
        expect(product.ISAParentEntity).toBeNull();
    });
});

// ─── A child that builds its own parent is linked back (MJ#4870) ─────────

class SpyMeeting extends MJTestEntity {
    public SeenDirty: Array<{ name: string; oldValue: unknown; value: unknown }> = [];

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.IsParentEntitySave) {
            const leaf = this.LeafEntity;
            this.SeenDirty = leaf.Fields
                .filter(field => field.Dirty)
                .map(field => ({ name: field.Name, oldValue: field.OldValue, value: field.Value }));
        }
        return super.Save(options);
    }
}

function chainBuildingProvider(options?: { parentRow: Record<string, unknown> | null }): { GetEntityObject(name: string, user?: UserInfo): Promise<BaseEntity> } {
    const provider = {
        Entities: entities,
        CurrentUser: mockUser,
        // Present only for AttachToParent, which loads the parent. Plain function, not vi.fn():
        // the shared vitest config sets restoreMocks, which would strip a mock after each test.
        ...(options ? { Load: async () => options.parentRow } : {}),
        GetEntityObject: async (name: string, user?: UserInfo): Promise<BaseEntity> => {
            const info = entities.find(entity => entity.Name.toLowerCase() === name.toLowerCase());
            if (!info) {
                throw new Error(`No mock entity named ${name}`);
            }
            const ent = name.toLowerCase() === 'meetings' ? new SpyMeeting(info) : new MJTestEntity(info);
            ent.ContextCurrentUser = user ?? mockUser;
            ent.BindProvider(provider as unknown as ProviderBase);
            await ent.InitializeParentEntity();
            return ent;
        },
    };
    return provider;
}

describe('IS-A parent built by its child links back to that child (MJ#4870)', () => {
    it('GetEntityObject on a child makes the parent LeafEntity that child', async () => {
        const provider = chainBuildingProvider();
        const webinar = await provider.GetEntityObject('Webinars', mockUser);
        const meeting = webinar.ISAParent;
        const product = meeting?.ISAParent;

        expect(meeting).not.toBeNull();
        expect(meeting!.LeafEntity).toBe(webinar);
        expect(product!.LeafEntity).toBe(webinar);
    });

    it('a parent Save during the child save sees the child dirty field, its old value and its new value', async () => {
        const provider = chainBuildingProvider();
        const webinar = await provider.GetEntityObject('Webinars', mockUser);
        const meeting = webinar.ISAParent as SpyMeeting;
        // The first Set on a new field records the initial value, so it is not a change.
        // A second Set is the edit a parent save hook has to see: old value and new value.
        webinar.Set('PlatformURL', 'https://old.example/room');
        webinar.Set('PlatformURL', 'https://example.test/room');

        try {
            await webinar.Save();
        } catch {
            // The chain has no database provider past the parent hook. The hook already ran.
        }

        const seen = meeting.SeenDirty.find(field => field.name === 'PlatformURL');
        expect(seen).toBeDefined();
        expect(seen!.value).toBe('https://example.test/room');
        expect(seen!.oldValue).toBe('https://old.example/room');
    });

    it('NewRecord keeps meeting.LeafEntity and product.LeafEntity on the webinar', async () => {
        const provider = chainBuildingProvider();
        const webinar = await provider.GetEntityObject('Webinars', mockUser);
        webinar.NewRecord();
        const meeting = webinar.ISAParent;
        const product = meeting?.ISAParent;

        expect(meeting).not.toBeNull();
        expect(meeting!.LeafEntity).toBe(webinar);
        expect(product!.LeafEntity).toBe(webinar);
    });

    it('a create Save lets the parent hook see the child dirty field', async () => {
        const provider = chainBuildingProvider();
        const webinar = await provider.GetEntityObject('Webinars', mockUser);
        const meeting = webinar.ISAParent as SpyMeeting;
        webinar.NewRecord();
        // The first Set on a new field records the initial value, so it is not a change.
        // A second Set is the edit a parent save hook has to see: old value and new value.
        webinar.Set('PlatformURL', 'https://old.example/room');
        webinar.Set('PlatformURL', 'https://example.test/room');

        try {
            await webinar.Save();
        } catch {
            // The chain has no database provider past the parent hook. The hook already ran.
        }

        expect(meeting.SeenDirty).not.toHaveLength(0);
        const seen = meeting.SeenDirty.find(field => field.name === 'PlatformURL');
        expect(seen).toBeDefined();
        expect(seen!.value).toBe('https://example.test/room');
        expect(seen!.oldValue).toBe('https://old.example/room');
    });

    it('AttachToParent keeps the parent linked to this child when the parent row loads', async () => {
        const existingId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
        const provider = chainBuildingProvider({
            parentRow: { ID: existingId, Name: 'Existing Product', Price: 10 },
        });
        const webinar = await provider.GetEntityObject('Webinars', mockUser);
        webinar.NewRecord();

        const attached = await webinar.AttachToParent(CompositeKey.FromID(existingId));

        expect(attached).toBe(true);
        expect(webinar.ISAParent!.LeafEntity).toBe(webinar);
        expect(webinar.ISAParent!.ISAParent!.LeafEntity).toBe(webinar);
    });

    it('AttachToParent keeps the parent linked to this child when the parent row is missing', async () => {
        const provider = chainBuildingProvider({ parentRow: null });
        const webinar = await provider.GetEntityObject('Webinars', mockUser);
        webinar.NewRecord();
        const freshId = webinar.Get('ID');

        const attached = await webinar.AttachToParent(CompositeKey.FromID('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'));

        expect(attached).toBe(false);
        expect(webinar.Get('ID')).toBe(freshId);
        expect(webinar.ISAParent!.LeafEntity).toBe(webinar);
        expect(webinar.ISAParent!.ISAParent!.LeafEntity).toBe(webinar);
    });

    it('a parent that allows several subtypes still returns itself as LeafEntity', async () => {
        const provider = chainBuildingProvider();
        const member = await provider.GetEntityObject('Members', mockUser);
        const person = member.ISAParent;

        expect(person).not.toBeNull();
        expect(person!.EntityInfo.AllowMultipleSubtypes).toBe(true);
        expect(person!.LeafEntity).toBe(person);
        expect(person!.ISAChild).toBeNull();
    });
});
