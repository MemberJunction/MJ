/**
 * Regression suite verifying:
 *   1. Direct `.Load(id)` delegation to `this.InnerLoad(...)` on all 7 `MJCoreEntitiesServer`
 *      security subclasses so generated `MJ*Entity.prototype.Load(ID)` (`super.InnerLoad(...)`)
 *      never bypasses server read-security overrides:
 *        - `MJRecordChangeEntityServer`
 *        - `MJAIAgentNoteEntityServer`
 *        - `MJUserConnectedAccountEntityServer`
 *        - `MJUserConnectedAccountTokenEntityServer`
 *        - `MJUserConnectedAccountBindingEntityServer`
 *        - `MJWorkActivityEntityServer`
 *        - `MJUserWorkSurfacePreferenceEntityServer`
 *   2. Declarative dual-dialect Row-Level Security metadata for `MJ: User Views` on the `UI` role
 *      (including the 5 baseline seeded system relationship views) and unfiltered CRUD grant for
 *      the `System` role.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionInfo,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJAIAgentNoteEntityServer } from '../custom/MJAIAgentNoteEntityServer.server';
import { MJRecordChangeEntityServer } from '../custom/MJRecordChangeEntityServer.server';
import { MJUserConnectedAccountBindingEntityServer } from '../custom/MJUserConnectedAccountBindingEntityServer.server';
import { MJUserConnectedAccountEntityServer } from '../custom/MJUserConnectedAccountEntityServer.server';
import { MJUserConnectedAccountTokenEntityServer } from '../custom/MJUserConnectedAccountTokenEntityServer.server';
import { MJUserWorkSurfacePreferenceEntityServer } from '../custom/MJUserWorkSurfacePreferenceEntityServer.server';
import { MJWorkActivityEntityServer } from '../custom/MJWorkActivityEntityServer.server';

const __dirname_ = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname_, '../../../..');

const ALICE_ID = 'A1111111-1111-4111-8111-111111111111';
const BOB_ID = 'B2222222-2222-4222-8222-222222222222';
const ADMIN_ID = 'C3333333-3333-4333-8333-333333333333';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const RECORD_ID = 'D4444444-4444-4444-8444-444444444444';
const ROLE_UI_ID = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const FILTER_OWN_ID = '91AF2B42-1D3F-4785-9E66-5B640A2EF30F';
const ENT_ROUTINES_ID = 'E1111111-1111-4111-8111-111111111111';
const TARGET_RECORD_ID = 'F5555555-5555-4555-8555-555555555555';

const UPPERCASE_UUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

function makeUser(id: string, type: 'User' | 'Owner', roles: Array<{ id: string; name: string }> = []): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id.slice(0, 8)}`,
        Email: `${id.slice(0, 8).toLowerCase()}@example.test`,
        Type: type,
        IsActive: true,
        UserRoles: roles.map((r, idx) => ({
            ID: `00000000-0000-4000-8000-00000000000${idx + 1}`,
            UserID: id,
            RoleID: r.id,
            Role: r.name,
        })),
    });
}

function stubSystemUser(): UserInfo {
    const sysUser = makeUser(SYSTEM_USER_ID, 'Owner');
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sysUser);
    vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
        (u) => Boolean(u && UUIDsEqual(u.ID, SYSTEM_USER_ID)),
    );
    return sysUser;
}

interface PrototypeWithUserField {
    ContextCurrentUser: UserInfo | undefined;
    ProviderToUse: IMetadataProvider | null;
    NewRecord: () => boolean;
    UserID?: string | null;
    AgentID?: string | null;
    OwnerUserID?: string;
    ID?: string;
    EntityID?: string;
    RecordID?: string;
    ChangesJSON?: string | null;
    FullRecordJSON?: string | null;
}

function buildBareInstance<T extends object>(
    ctor: { prototype: T },
    props: Partial<PrototypeWithUserField>,
): { instance: T; newRecordSpy: ReturnType<typeof vi.fn> } {
    const instance = Object.create(ctor.prototype) as T;
    const newRecordSpy = vi.fn(() => true);
    const propEntries = Object.entries(props);
    const descriptors: PropertyDescriptorMap = {
        NewRecord: { value: newRecordSpy, writable: true, configurable: true },
        GetFieldByName: {
            value: (fieldName: string) => {
                const match = propEntries.find(([k]) => k.toLowerCase() === fieldName.toLowerCase());
                return match ? { Name: match[0], Value: match[1] } : undefined;
            },
            writable: true,
            configurable: true,
        },
    };
    for (const [key, value] of propEntries) {
        descriptors[key] = { value, writable: true, configurable: true };
    }
    Object.defineProperties(instance, descriptors);
    return { instance, newRecordSpy };
}

function buildRecordChangeProvider(): IMetadataProvider {
    const routineEntity = new EntityInfo({
        ID: ENT_ROUTINES_ID,
        Name: 'MJ: User Routines',
        BaseTable: 'UserRoutine',
        BaseView: 'vwUserRoutines',
        Fields: [
            new EntityFieldInfo({
                ID: 'E1111111-0000-4000-8000-000000000001',
                EntityID: ENT_ROUTINES_ID,
                Name: 'ID',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                Sequence: 1,
            }),
        ],
        Permissions: [
            new EntityPermissionInfo({
                EntityID: ENT_ROUTINES_ID,
                RoleID: ROLE_UI_ID,
                Type: 'Allow',
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
                ReadRLSFilterID: FILTER_OWN_ID,
            }),
        ],
    });
    const entities = [routineEntity];
    const provider = Object.create(DatabaseProviderBase.prototype) as IMetadataProvider & {
        QuoteIdentifier: (col: string) => string;
    };
    Object.defineProperties(provider, {
        ProviderType: { value: 'Database', enumerable: true },
        Entities: { value: entities, enumerable: true },
        EntityByName: {
            value: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            enumerable: true,
        },
        EntityByID: {
            value: (id: string) => entities.find((e) => UUIDsEqual(e.ID, id)),
            enumerable: true,
        },
        QuoteIdentifier: {
            value: (col: string) => `[${col}]`,
            enumerable: true,
        },
    });
    return provider;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Server subclass Load(ID) delegation to InnerLoad()', () => {
    it('MJRecordChangeEntityServer.Load(ID) routes through InnerLoad() and enforces target-record visibility', async () => {
        stubSystemUser();
        const provider = buildRecordChangeProvider();
        const bob = makeUser(BOB_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);

        const baseInnerLoadSpy = vi
            .spyOn(BaseEntity.prototype, 'InnerLoad')
            .mockResolvedValue(true);

        const runViewsSpy = vi.fn().mockResolvedValue([
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 },
        ]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: runViewsSpy,
        } as unknown as RunView);

        // Unauthorized caller (Bob cannot see Alice's routine row) -> Load(ID) MUST return false and reset
        const denied = buildBareInstance(MJRecordChangeEntityServer, {
            ID: RECORD_ID,
            EntityID: ENT_ROUTINES_ID,
            RecordID: `ID|${TARGET_RECORD_ID}`,
            ChangesJSON: '{"Name":"secret"}',
            FullRecordJSON: '{"Name":"secret"}',
            ContextCurrentUser: bob,
            ProviderToUse: provider,
        });
        const innerLoadSpy = vi.spyOn(denied.instance, 'InnerLoad');

        const deniedResult = await denied.instance.Load(RECORD_ID, ['RelatedA']);
        expect(innerLoadSpy).toHaveBeenCalledTimes(1);
        const [forwardedKey, forwardedRels] = innerLoadSpy.mock.calls[0];
        expect(forwardedKey).toBeInstanceOf(CompositeKey);
        expect(forwardedKey.GetValueByIndex(0)).toBe(RECORD_ID);
        expect(forwardedRels).toEqual(['RelatedA']);
        expect(deniedResult).toBe(false);
        expect(denied.newRecordSpy).toHaveBeenCalledTimes(1);

        // Authorized caller (RunViews returns matching target record) -> Load(ID) succeeds
        runViewsSpy.mockResolvedValueOnce([
            { Success: true, Results: [{ ID: TARGET_RECORD_ID }], RowCount: 1, TotalRowCount: 1 },
        ]);
        const allowed = buildBareInstance(MJRecordChangeEntityServer, {
            ID: RECORD_ID,
            EntityID: ENT_ROUTINES_ID,
            RecordID: `ID|${TARGET_RECORD_ID}`,
            ChangesJSON: '{}',
            FullRecordJSON: '{}',
            ContextCurrentUser: bob,
            ProviderToUse: provider,
        });
        const allowedResult = await allowed.instance.Load(RECORD_ID);
        expect(allowedResult).toBe(true);
        expect(allowed.newRecordSpy).not.toHaveBeenCalled();
        expect(baseInnerLoadSpy).toHaveBeenCalledTimes(2);
    });

    it('MJAIAgentNoteEntityServer.Load(ID) routes through InnerLoad() and enforces personal note visibility', async () => {
        const sysUser = stubSystemUser();
        const provider = buildRecordChangeProvider();
        const alice = makeUser(ALICE_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);
        const bob = makeUser(BOB_ID, 'User', [{ id: ROLE_UI_ID, name: 'UI' }]);

        vi.spyOn(BaseEntity.prototype, 'InnerLoad').mockResolvedValue(true);

        // Bob attempting to load Alice's personal agent note via Load(ID) -> DENIED
        const crossUser = buildBareInstance(MJAIAgentNoteEntityServer, {
            ID: RECORD_ID,
            UserID: ALICE_ID,
            AgentID: null,
            ContextCurrentUser: bob,
            ProviderToUse: provider,
        });
        const innerLoadSpy = vi.spyOn(crossUser.instance, 'InnerLoad');
        expect(await crossUser.instance.Load(RECORD_ID, ['Agent'])).toBe(false);
        expect(innerLoadSpy).toHaveBeenCalledTimes(1);
        expect(innerLoadSpy.mock.calls[0][0].GetValueByIndex(0)).toBe(RECORD_ID);
        expect(innerLoadSpy.mock.calls[0][1]).toEqual(['Agent']);
        expect(crossUser.newRecordSpy).toHaveBeenCalledTimes(1);

        // Alice loading her own personal agent note -> ALLOWED
        const ownRead = buildBareInstance(MJAIAgentNoteEntityServer, {
            ID: RECORD_ID,
            UserID: ALICE_ID,
            AgentID: null,
            ContextCurrentUser: alice,
            ProviderToUse: provider,
        });
        expect(await ownRead.instance.Load(RECORD_ID)).toBe(true);
        expect(ownRead.newRecordSpy).not.toHaveBeenCalled();

        // System user -> ALLOWED
        const sysRead = buildBareInstance(MJAIAgentNoteEntityServer, {
            ID: RECORD_ID,
            UserID: ALICE_ID,
            AgentID: null,
            ContextCurrentUser: sysUser,
            ProviderToUse: provider,
        });
        expect(await sysRead.instance.Load(RECORD_ID)).toBe(true);
    });

    it('MJUserConnectedAccountEntityServer.Load(ID) routes through InnerLoad() and enforces owner/System-only read', async () => {
        const sysUser = stubSystemUser();
        const alice = makeUser(ALICE_ID, 'User');
        const bob = makeUser(BOB_ID, 'User');
        const humanOwner = makeUser(ADMIN_ID, 'Owner');

        vi.spyOn(BaseEntity.prototype, 'InnerLoad').mockResolvedValue(true);

        const crossUser = buildBareInstance(MJUserConnectedAccountEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: bob,
        });
        const innerLoadSpy = vi.spyOn(crossUser.instance, 'InnerLoad');
        expect(await crossUser.instance.Load(RECORD_ID, ['Tokens'])).toBe(false);
        expect(innerLoadSpy).toHaveBeenCalledTimes(1);
        expect(innerLoadSpy.mock.calls[0][0].GetValueByIndex(0)).toBe(RECORD_ID);
        expect(innerLoadSpy.mock.calls[0][1]).toEqual(['Tokens']);
        expect(crossUser.newRecordSpy).toHaveBeenCalledTimes(1);

        // Even human Owner/admin is denied on another user's connected account
        const adminRead = buildBareInstance(MJUserConnectedAccountEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: humanOwner,
        });
        expect(await adminRead.instance.Load(RECORD_ID)).toBe(false);
        expect(adminRead.newRecordSpy).toHaveBeenCalledTimes(1);

        // Owner and System succeed
        const ownRead = buildBareInstance(MJUserConnectedAccountEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: alice,
        });
        expect(await ownRead.instance.Load(RECORD_ID)).toBe(true);

        const sysRead = buildBareInstance(MJUserConnectedAccountEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: sysUser,
        });
        expect(await sysRead.instance.Load(RECORD_ID)).toBe(true);
    });

    it('MJUserConnectedAccountTokenEntityServer.Load(ID) routes through InnerLoad() and denies all non-System callers before DB load', async () => {
        const sysUser = stubSystemUser();
        const alice = makeUser(ALICE_ID, 'User');
        const humanOwner = makeUser(ADMIN_ID, 'Owner');

        const baseInnerLoadSpy = vi
            .spyOn(BaseEntity.prototype, 'InnerLoad')
            .mockResolvedValue(true);

        for (const caller of [alice, humanOwner, undefined]) {
            const denied = buildBareInstance(MJUserConnectedAccountTokenEntityServer, {
                ContextCurrentUser: caller,
            });
            const innerLoadSpy = vi.spyOn(denied.instance, 'InnerLoad');
            expect(await denied.instance.Load(RECORD_ID, ['Account'])).toBe(false);
            expect(innerLoadSpy).toHaveBeenCalledTimes(1);
            expect(innerLoadSpy.mock.calls[0][0].GetValueByIndex(0)).toBe(RECORD_ID);
            expect(innerLoadSpy.mock.calls[0][1]).toEqual(['Account']);
            expect(denied.newRecordSpy).toHaveBeenCalledTimes(1);
        }
        // Fail-closed BEFORE calling BaseEntity.prototype.InnerLoad for non-System callers
        expect(baseInnerLoadSpy).not.toHaveBeenCalled();

        const sysRead = buildBareInstance(MJUserConnectedAccountTokenEntityServer, {
            ContextCurrentUser: sysUser,
        });
        expect(await sysRead.instance.Load(RECORD_ID)).toBe(true);
        expect(baseInnerLoadSpy).toHaveBeenCalledTimes(1);
    });

    it('MJUserConnectedAccountBindingEntityServer.Load(ID) routes through InnerLoad() and enforces owner/System-only read', async () => {
        const sysUser = stubSystemUser();
        const alice = makeUser(ALICE_ID, 'User');
        const bob = makeUser(BOB_ID, 'User');

        vi.spyOn(BaseEntity.prototype, 'InnerLoad').mockResolvedValue(true);

        const crossUser = buildBareInstance(MJUserConnectedAccountBindingEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: bob,
        });
        const innerLoadSpy = vi.spyOn(crossUser.instance, 'InnerLoad');
        expect(await crossUser.instance.Load(RECORD_ID, ['Rel'])).toBe(false);
        expect(innerLoadSpy).toHaveBeenCalledTimes(1);
        expect(innerLoadSpy.mock.calls[0][0].GetValueByIndex(0)).toBe(RECORD_ID);
        expect(innerLoadSpy.mock.calls[0][1]).toEqual(['Rel']);
        expect(crossUser.newRecordSpy).toHaveBeenCalledTimes(1);

        const ownRead = buildBareInstance(MJUserConnectedAccountBindingEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: alice,
        });
        expect(await ownRead.instance.Load(RECORD_ID)).toBe(true);

        const sysRead = buildBareInstance(MJUserConnectedAccountBindingEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: sysUser,
        });
        expect(await sysRead.instance.Load(RECORD_ID)).toBe(true);
    });

    it('MJWorkActivityEntityServer.Load(ID) routes through InnerLoad() and enforces strict owner/System-only read', async () => {
        const sysUser = stubSystemUser();
        const alice = makeUser(ALICE_ID, 'User');
        const bob = makeUser(BOB_ID, 'User');
        const humanOwner = makeUser(ADMIN_ID, 'Owner');

        vi.spyOn(BaseEntity.prototype, 'InnerLoad').mockResolvedValue(true);

        const crossUser = buildBareInstance(MJWorkActivityEntityServer, {
            OwnerUserID: ALICE_ID,
            ContextCurrentUser: bob,
        });
        const innerLoadSpy = vi.spyOn(crossUser.instance, 'InnerLoad');
        expect(await crossUser.instance.Load(RECORD_ID, ['Surface'])).toBe(false);
        expect(innerLoadSpy).toHaveBeenCalledTimes(1);
        expect(innerLoadSpy.mock.calls[0][0].GetValueByIndex(0)).toBe(RECORD_ID);
        expect(innerLoadSpy.mock.calls[0][1]).toEqual(['Surface']);
        expect(crossUser.newRecordSpy).toHaveBeenCalledTimes(1);

        const adminRead = buildBareInstance(MJWorkActivityEntityServer, {
            OwnerUserID: ALICE_ID,
            ContextCurrentUser: humanOwner,
        });
        expect(await adminRead.instance.Load(RECORD_ID)).toBe(false);
        expect(adminRead.newRecordSpy).toHaveBeenCalledTimes(1);

        const ownRead = buildBareInstance(MJWorkActivityEntityServer, {
            OwnerUserID: ALICE_ID,
            ContextCurrentUser: alice,
        });
        expect(await ownRead.instance.Load(RECORD_ID)).toBe(true);

        const sysRead = buildBareInstance(MJWorkActivityEntityServer, {
            OwnerUserID: ALICE_ID,
            ContextCurrentUser: sysUser,
        });
        expect(await sysRead.instance.Load(RECORD_ID)).toBe(true);
    });

    it('MJUserWorkSurfacePreferenceEntityServer.Load(ID) routes through InnerLoad() and enforces strict owner/System-only read', async () => {
        const sysUser = stubSystemUser();
        const alice = makeUser(ALICE_ID, 'User');
        const bob = makeUser(BOB_ID, 'User');
        const humanOwner = makeUser(ADMIN_ID, 'Owner');

        vi.spyOn(BaseEntity.prototype, 'InnerLoad').mockResolvedValue(true);

        const crossUser = buildBareInstance(MJUserWorkSurfacePreferenceEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: bob,
        });
        const innerLoadSpy = vi.spyOn(crossUser.instance, 'InnerLoad');
        expect(await crossUser.instance.Load(RECORD_ID, ['SurfaceType'])).toBe(false);
        expect(innerLoadSpy).toHaveBeenCalledTimes(1);
        expect(innerLoadSpy.mock.calls[0][0].GetValueByIndex(0)).toBe(RECORD_ID);
        expect(innerLoadSpy.mock.calls[0][1]).toEqual(['SurfaceType']);
        expect(crossUser.newRecordSpy).toHaveBeenCalledTimes(1);

        const adminRead = buildBareInstance(MJUserWorkSurfacePreferenceEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: humanOwner,
        });
        expect(await adminRead.instance.Load(RECORD_ID)).toBe(false);
        expect(adminRead.newRecordSpy).toHaveBeenCalledTimes(1);

        const ownRead = buildBareInstance(MJUserWorkSurfacePreferenceEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: alice,
        });
        expect(await ownRead.instance.Load(RECORD_ID)).toBe(true);

        const sysRead = buildBareInstance(MJUserWorkSurfacePreferenceEntityServer, {
            UserID: ALICE_ID,
            ContextCurrentUser: sysUser,
        });
        expect(await sysRead.instance.Load(RECORD_ID)).toBe(true);
    });
});

interface RlsFilterMetadataRecord {
    fields: {
        Name: string;
        Description: string;
        FilterText: string;
        PlatformVariants?: {
            FilterText?: { postgresql?: string };
            _meta?: { translatedBy?: string; sourceDialect?: string; verified?: boolean };
        };
    };
    primaryKey: { ID: string };
}

interface EntityPermissionMetadataRecord {
    fields: {
        EntityID: string;
        RoleID: string;
        Type: string;
        CanRead: boolean;
        CanCreate: boolean;
        CanUpdate: boolean;
        CanDelete: boolean;
        ReadRLSFilterID?: string;
        CreateRLSFilterID?: string;
        UpdateRLSFilterID?: string;
        DeleteRLSFilterID?: string;
    };
    primaryKey: { ID: string };
}

const SEEDED_SYSTEM_RELATIONSHIP_VIEW_IDS = [
    '20B0CCEC-6A37-EF11-86D4-000D3A4E707E', // _Entity_Form_Entity_Fields
    '3CB0CCEC-6A37-EF11-86D4-000D3A4E707E', // _All_Employees
    '56B0CCEC-6A37-EF11-86D4-000D3A4E707E', // _Entity_Form_Entity_Relationships
    '78B0CCEC-6A37-EF11-86D4-000D3A4E707E', // _Entities_EntityFields_Tab
    '9CB0CCEC-6A37-EF11-86D4-000D3A4E707E', // _Entity_Form_Entity_Permissions
] as const;

describe('MJ: User Views Row-Level Security metadata', () => {
    it('defines dual-dialect SQL Server and PostgreSQL Read RLS filter with uppercase UUID and 5 seeded system relationship views', () => {
        const filtersPath = join(REPO_ROOT, 'metadata/row-level-security-filters/.user-views-rls-filters.json');
        const filters = JSON.parse(readFileSync(filtersPath, 'utf8')) as RlsFilterMetadataRecord[];

        const readFilter = filters.find((f) => f.fields.Name === 'UI: Own or Shared User Views');
        expect(readFilter).toBeDefined();
        expect(readFilter!.primaryKey.ID).toMatch(UPPERCASE_UUID_RE);

        // SQL Server predicate allows own views, shared views (bit = 1), and the 5 seeded system relationship views
        const expectedSqlServerIn = SEEDED_SYSTEM_RELATIONSHIP_VIEW_IDS.map((id) => `'${id}'`).join(', ');
        expect(readFilter!.fields.FilterText).toBe(
            `([UserID] = '{{UserID}}' OR [IsShared] = 1 OR [ID] IN (${expectedSqlServerIn}))`,
        );

        // PostgreSQL predicate uses boolean TRUE (never = 1 on PG boolean) and lowercase UUIDs
        const expectedPgIn = SEEDED_SYSTEM_RELATIONSHIP_VIEW_IDS.map((id) => `'${id.toLowerCase()}'`).join(', ');
        expect(readFilter!.fields.PlatformVariants?.FilterText?.postgresql).toBe(
            `("UserID" = '{{UserID}}' OR "IsShared" = TRUE OR "ID" IN (${expectedPgIn}))`,
        );
        expect(readFilter!.fields.PlatformVariants?._meta?.verified).toBe(true);
    });

    it('wires Read (own or shared) and Create/Update/Delete (own) RLS filters for UI role and unfiltered CRUD for System role', () => {
        const permsPath = join(REPO_ROOT, 'metadata/entity-permissions/.user-views-permissions.json');
        const perms = JSON.parse(readFileSync(permsPath, 'utf8')) as EntityPermissionMetadataRecord[];

        const uiPerm = perms.find(
            (p) =>
                p.fields.EntityID === '@lookup:MJ: Entities.Name=MJ: User Views' &&
                p.fields.RoleID === '@lookup:MJ: Roles.Name=UI',
        );
        expect(uiPerm).toBeDefined();
        expect(uiPerm!.fields.Type).toBe('Allow');
        expect(uiPerm!.fields.CanRead).toBe(true);
        expect(uiPerm!.fields.CanCreate).toBe(true);
        expect(uiPerm!.fields.CanUpdate).toBe(true);
        expect(uiPerm!.fields.CanDelete).toBe(true);
        expect(uiPerm!.fields.ReadRLSFilterID).toBe(
            '@lookup:MJ: Row Level Security Filters.Name=UI: Own or Shared User Views',
        );
        expect(uiPerm!.fields.CreateRLSFilterID).toBe(
            '@lookup:MJ: Row Level Security Filters.Name=UI: Own Rows by UserID',
        );
        expect(uiPerm!.fields.UpdateRLSFilterID).toBe(
            '@lookup:MJ: Row Level Security Filters.Name=UI: Own Rows by UserID',
        );
        expect(uiPerm!.fields.DeleteRLSFilterID).toBe(
            '@lookup:MJ: Row Level Security Filters.Name=UI: Own Rows by UserID',
        );
        expect(uiPerm!.primaryKey.ID).toBe(
            '@lookup:MJ: Entity Permissions.EntityID=@lookup:MJ: Entities.Name=MJ: User Views&RoleID=@lookup:MJ: Roles.Name=UI&Type=Allow?create',
        );

        const systemPerm = perms.find(
            (p) =>
                p.fields.EntityID === '@lookup:MJ: Entities.Name=MJ: User Views' &&
                p.fields.RoleID === '@lookup:MJ: Roles.Name=System',
        );
        expect(systemPerm).toBeDefined();
        expect(systemPerm!.fields.Type).toBe('Allow');
        expect(systemPerm!.fields.CanRead).toBe(true);
        expect(systemPerm!.fields.CanCreate).toBe(true);
        expect(systemPerm!.fields.CanUpdate).toBe(true);
        expect(systemPerm!.fields.CanDelete).toBe(true);
        expect(systemPerm!.fields.ReadRLSFilterID).toBeUndefined();
        expect(systemPerm!.fields.CreateRLSFilterID).toBeUndefined();
        expect(systemPerm!.fields.UpdateRLSFilterID).toBeUndefined();
        expect(systemPerm!.fields.DeleteRLSFilterID).toBeUndefined();
        expect(systemPerm!.primaryKey.ID).toBe(
            '@lookup:MJ: Entity Permissions.EntityID=@lookup:MJ: Entities.Name=MJ: User Views&RoleID=@lookup:MJ: Roles.Name=System&Type=Allow?create',
        );

        // Verify the referenced shared write filter exists in committed RLS filter metadata
        const phase1FiltersPath = join(
            REPO_ROOT,
            'metadata/row-level-security-filters/.phase1-sensitive-rls-filters.json',
        );
        const phase1Filters = JSON.parse(readFileSync(phase1FiltersPath, 'utf8')) as RlsFilterMetadataRecord[];
        const ownRowsFilter = phase1Filters.find((f) => f.fields.Name === 'UI: Own Rows by UserID');
        expect(ownRowsFilter).toBeDefined();
        expect(ownRowsFilter!.fields.FilterText).toBe("[UserID] = '{{UserID}}'");
        expect(ownRowsFilter!.fields.PlatformVariants?.FilterText?.postgresql).toBe('"UserID" = \'{{UserID}}\'');
    });
});
