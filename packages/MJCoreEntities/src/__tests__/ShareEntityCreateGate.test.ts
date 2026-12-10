import { describe, it, expect, vi, beforeEach } from 'vitest';

const UUID_OWNER = '10000000-0000-4000-8000-000000000001';
const UUID_CALLER = '10000000-0000-4000-8000-000000000002';
const UUID_GRANTEE = '10000000-0000-4000-8000-000000000003';
const UUID_OTHER = '10000000-0000-4000-8000-000000000004';
const UUID_COLL = '20000000-0000-4000-8000-000000000001';
const UUID_OTHER_COLL = '20000000-0000-4000-8000-000000000002';
const UUID_ART = '30000000-0000-4000-8000-000000000001';
const UUID_OTHER_ART = '30000000-0000-4000-8000-000000000002';

/**
 * Regression tests for the share-save gate on the Collection / Artifact
 * permission entities (PR #3266, extended for updates):
 *
 *  1. The gate's RunViews MUST run against the entity's own provider with the
 *     caller passed as contextUser — the server's global provider has no
 *     CurrentUser, so an unscoped RunView fails there and every share was
 *     rejected (even for the resource owner).
 *  2. When the gate blocks BEFORE super.Save(), failSave must still record the
 *     reason (LatestResult is null until a save attempt exists) so the client
 *     sees the real message instead of "Unknown error creating record".
 */

const mocks = vi.hoisted(() => ({
    superSave: vi.fn(),
    superDelete: vi.fn(),
    runViews: vi.fn(),
    runView: vi.fn(),
    fromProvider: vi.fn(),
    logError: vi.fn(),
    createShareNotification: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});

vi.mock('@memberjunction/core', () => {
    class MockBaseEntityResult {
        Success: boolean;
        Type: 'create' | 'update' | 'delete';
        Message: string;
        Error: unknown = null;
        Errors: unknown[] = [];
        StartedAt = new Date();
        EndedAt = new Date();
        constructor(success?: boolean, message?: string, type?: 'create' | 'update' | 'delete') {
            this.Success = success ?? false;
            this.Message = message ?? '';
            this.Type = type ?? 'create';
        }
        get CompleteMessage(): string {
            return this.Message;
        }
    }
    class MockRunView {
        static FromMetadataProvider(provider: unknown): MockRunView {
            mocks.fromProvider(provider);
            return new MockRunView();
        }
        RunViews(...args: unknown[]): unknown {
            return mocks.runViews(...args);
        }
        RunView(...args: unknown[]): unknown {
            return mocks.runView(...args);
        }
    }
    return {
        BaseEntity: class MockBaseEntity {},
        BaseEntityResult: MockBaseEntityResult,
        RunView: MockRunView,
        LogError: mocks.logError,
        EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
        EntitySaveOptions: class MockEntitySaveOptions {},
    };
});

vi.mock('../generated/entity_subclasses', () => {
    class MockPermissionEntityBase {
        ID = 'PERM-1';
        CollectionID = '';
        ArtifactID = '';
        UserID = '';
        SharedByUserID: string | null = null;
        CanRead = true;
        CanShare = false;
        CanEdit = false;
        CanDelete = false;
        Collection: string | null = null;
        IsSaved = false;
        ContextCurrentUser: { ID: string; Email?: string; Name?: string } | null = null;
        ProviderToUse: { ProviderType: string } = { ProviderType: 'Database' };
        private _resultHistory: unknown[] = [];
        get ResultHistory(): unknown[] {
            return this._resultHistory;
        }
        get LatestResult(): unknown {
            return this._resultHistory.length > 0 ? this._resultHistory[this._resultHistory.length - 1] : null;
        }
        OldValues: Record<string, unknown> = {};
        GetFieldByName(name: string): { OldValue: unknown; Value: unknown } | null {
            const cur = (this as unknown as Record<string, unknown>)[name];
            if (cur === undefined && !(name in this.OldValues)) return null;
            return { OldValue: name in this.OldValues ? this.OldValues[name] : cur, Value: cur };
        }
        get ActiveUser(): { ID: string } | null {
            return this.ContextCurrentUser;
        }
        CheckPermissions(_type: string, _throwError: boolean): boolean {
            return false; // role-level permission denied; only the share relaxation can allow
        }
        async Save(options?: unknown): Promise<boolean> {
            return mocks.superSave(options) as Promise<boolean>;
        }
        async Delete(options?: unknown): Promise<boolean> {
            return mocks.superDelete(options) as Promise<boolean>;
        }
    }
    return {
        MJCollectionPermissionEntity: class extends MockPermissionEntityBase {},
        MJArtifactPermissionEntity: class extends MockPermissionEntityBase {},
    };
});

vi.mock('../custom/Permissions/shareNotification', () => ({
    CreateShareNotification: mocks.createShareNotification,
}));

import { MJCollectionPermissionEntityExtended } from '../custom/Permissions/MJCollectionPermissionEntityExtended';
import { MJArtifactPermissionEntityExtended } from '../custom/Permissions/MJArtifactPermissionEntityExtended';

/** Writable view of the mocked entity surface the tests interact with. */
interface MutableShareEntity {
    CollectionID: string;
    ArtifactID: string;
    UserID: string;
    SharedByUserID: string | null;
    ContextCurrentUser: { ID: string; Email?: string; Name?: string } | null;
    ProviderToUse: { ProviderType: string };
    IsSaved: boolean;
    CanRead: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
    CanShare: boolean;
    OldValues: Record<string, unknown>;
    CheckPermissions(type: string, throwError: boolean): boolean;
    Delete(): Promise<boolean>;
    Save(options?: unknown): Promise<boolean>;
    readonly LatestResult: { Success: boolean; Message: string; CompleteMessage: string } | null;
    readonly ResultHistory: unknown[];
}

function ownerRow(ownerId: string): { Success: boolean; Results: Array<{ ID: string; OwnerID: string }> } {
    return { Success: true, Results: [{ ID: UUID_COLL, OwnerID: ownerId }] };
}

type GrantRow = { ID: string; CanRead?: boolean; CanEdit?: boolean; CanDelete?: boolean; CanShare?: boolean };
function grantRows(rows: GrantRow[]): { Success: boolean; Results: GrantRow[] } {
    return { Success: true, Results: rows };
}

/**
 * Constructs a bare entity instance for pure getter/setter tests.
 *
 * `BaseEntity`'s constructor takes an `EntityInfo`, which these tests have no use for — they
 * exercise logic that never touches metadata, and the runtime has always been fine. The assertion
 * states that intent instead of fabricating an `EntityInfo` the test would then have to keep
 * accurate.
 *
 * Worth flagging rather than hiding: the codebase's own rule is that entity subclasses are created
 * through `Metadata.GetEntityObject()`, never `new`. These call sites predate the typecheck being
 * switched on and are left structurally as they were; moving them onto the metadata path is a
 * larger change than making the type checker honest, and belongs with whoever owns these tests.
 */
function bare<T>(ctor: new (...args: never[]) => T): T {
    return new (ctor as unknown as new () => T)();
}

describe('MJCollectionPermissionEntityExtended — share-create gate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeEntity(): MutableShareEntity {
        const entity = bare(MJCollectionPermissionEntityExtended) as unknown as MutableShareEntity;
        entity.CollectionID = UUID_COLL;
        entity.UserID = UUID_GRANTEE;
        entity.SharedByUserID = UUID_OWNER;
        entity.ContextCurrentUser = { ID: UUID_OWNER, Email: 'owner@test.com' };
        return entity;
    }

    it('allows the collection owner to create a share', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OWNER), grantRows([])]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('runs the gate queries against the entity provider with the caller as contextUser', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OWNER), grantRows([])]);
        const entity = makeEntity();

        await entity.Save();

        // The original bug: gate queries ran on the global provider with no
        // contextUser, which always fails server-side.
        expect(mocks.fromProvider).toHaveBeenCalledWith(entity.ProviderToUse);
        expect(mocks.runViews).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ ID: UUID_OWNER })
        );
    });

    it('blocks a non-owner without a Share grant and records the reason on LatestResult', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OTHER), grantRows([])]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();

        // failSave else-branch: LatestResult was null (no save attempt yet), so a
        // result must be pushed — otherwise the client sees "Unknown error creating record"
        expect(entity.LatestResult).not.toBeNull();
        expect(entity.LatestResult!.Success).toBe(false);
        expect(entity.LatestResult!.CompleteMessage).toContain('Only the collection owner');
    });

    it('allows a non-owner who holds an existing CanShare grant', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OTHER), grantRows([{ ID: 'GRANT-1', CanRead: true, CanShare: true }])]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('still records the reason when the gate queries themselves fail', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: false, Results: [] },
            { Success: false, Results: [] },
        ]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toContain('Only the collection owner');
    });

    it('runs the gate for updates to already-saved rows too', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OTHER), grantRows([])]);
        const entity = makeEntity();
        entity.IsSaved = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.runViews).toHaveBeenCalledTimes(1);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('skips the gate on non-Database (client-side) providers', async () => {
        const entity = makeEntity();
        entity.ProviderToUse = { ProviderType: 'Network' };

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.runViews).not.toHaveBeenCalled();
    });
});

describe('MJArtifactPermissionEntityExtended — share-create gate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [{ ID: UUID_ART, Name: 'Test Artifact' }] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeEntity(): MutableShareEntity {
        const entity = bare(MJArtifactPermissionEntityExtended) as unknown as MutableShareEntity;
        entity.ArtifactID = UUID_ART;
        entity.UserID = UUID_GRANTEE;
        entity.SharedByUserID = UUID_OWNER;
        entity.ContextCurrentUser = { ID: UUID_OWNER, Email: 'owner@test.com' };
        return entity;
    }

    it('allows the artifact owner to create a share, passing the caller as contextUser', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: UUID_ART, UserID: UUID_OWNER }] },
            grantRows([]),
        ]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.fromProvider).toHaveBeenCalledWith(entity.ProviderToUse);
        expect(mocks.runViews).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ ID: UUID_OWNER })
        );
    });

    it('blocks a non-owner without a Share grant and records the reason', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: UUID_ART, UserID: UUID_OTHER }] },
            grantRows([]),
        ]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
        expect(entity.LatestResult).not.toBeNull();
        expect(entity.LatestResult!.CompleteMessage).toContain('Only the artifact owner');
    });
});

describe('share permission entities — update and grant checks', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeArtifactShare(callerId: string): MutableShareEntity {
        const entity = bare(MJArtifactPermissionEntityExtended) as unknown as MutableShareEntity;
        entity.ArtifactID = UUID_ART;
        entity.UserID = UUID_GRANTEE;
        entity.SharedByUserID = callerId;
        entity.ContextCurrentUser = { ID: callerId, Email: 'caller@test.com' };
        return entity;
    }

    function makeCollectionShare(callerId: string): MutableShareEntity {
        const entity = bare(MJCollectionPermissionEntityExtended) as unknown as MutableShareEntity;
        entity.CollectionID = UUID_COLL;
        entity.UserID = UUID_GRANTEE;
        entity.SharedByUserID = callerId;
        entity.ContextCurrentUser = { ID: callerId, Email: 'caller@test.com' };
        return entity;
    }

    /** A stored row granted by UUID_OTHER, loaded by `callerId`, who then edits it. */
    function storedRow(entity: MutableShareEntity, resourceField: 'ArtifactID' | 'CollectionID', resourceId: string): MutableShareEntity {
        entity.IsSaved = true;
        entity.OldValues = { [resourceField]: resourceId, UserID: UUID_GRANTEE, SharedByUserID: UUID_OTHER };
        entity.SharedByUserID = UUID_OTHER;
        return entity;
    }

    it('CheckPermissions judges Update/Delete on the stored grantor, not the edited one', () => {
        for (const [entity, field, id] of [
            [makeArtifactShare(UUID_CALLER), 'ArtifactID', UUID_ART],
            [makeCollectionShare(UUID_CALLER), 'CollectionID', UUID_COLL],
        ] as const) {
            storedRow(entity, field, id);
            entity.SharedByUserID = UUID_CALLER;
            expect(entity.CheckPermissions('Update', false)).toBe(false);
            expect(entity.CheckPermissions('Delete', false)).toBe(false);

            entity.OldValues.SharedByUserID = UUID_CALLER;
            expect(entity.CheckPermissions('Update', false)).toBe(true);
        }
    });

    it('blocks an update that rewrites the grantor, target user, or resource', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_CALLER), grantRows([])]);
        const edits: Array<[keyof MutableShareEntity, string]> = [
            ['SharedByUserID', UUID_CALLER],
            ['UserID', UUID_CALLER],
            ['ArtifactID', UUID_OTHER_ART],
        ];
        for (const [field, value] of edits) {
            const entity = storedRow(makeArtifactShare(UUID_CALLER), 'ArtifactID', UUID_ART);
            (entity as unknown as Record<string, unknown>)[field] = value;
            await expect(entity.Save()).resolves.toBe(false);
            expect(entity.LatestResult?.CompleteMessage).toContain(`Cannot reassign ${field}`);
        }
        const coll = storedRow(makeCollectionShare(UUID_CALLER), 'CollectionID', UUID_COLL);
        coll.CollectionID = UUID_OTHER_COLL;
        await expect(coll.Save()).resolves.toBe(false);
        expect(coll.LatestResult?.CompleteMessage).toContain('Cannot reassign CollectionID');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('blocks an update by a caller with no Share right on the resource', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OWNER), grantRows([{ ID: 'G', CanRead: true, CanEdit: true }])]);
        const entity = storedRow(makeCollectionShare(UUID_CALLER), 'CollectionID', UUID_COLL);
        entity.CanEdit = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('caps a new or updated grant at the caller own rights', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_OWNER), grantRows([{ ID: 'G', CanRead: true, CanShare: true }])]);

        const create = makeArtifactShare(UUID_CALLER);
        create.CanEdit = true;
        await expect(create.Save()).resolves.toBe(false);
        expect(create.LatestResult?.CompleteMessage).toContain('exceed your own permissions');

        const update = storedRow(makeCollectionShare(UUID_CALLER), 'CollectionID', UUID_COLL);
        update.OldValues.SharedByUserID = UUID_CALLER;
        update.SharedByUserID = UUID_CALLER;
        update.CanDelete = true;
        await expect(update.Save()).resolves.toBe(false);

        const within = makeArtifactShare(UUID_CALLER);
        within.CanShare = true;
        await expect(within.Save()).resolves.toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('requires a new share grantor to be the caller, defaulting it when blank', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(UUID_CALLER), grantRows([])]);
        const spoofed = makeCollectionShare(UUID_CALLER);
        spoofed.SharedByUserID = UUID_OTHER;
        await expect(spoofed.Save()).resolves.toBe(false);
        expect(spoofed.LatestResult?.CompleteMessage).toContain('SharedByUserID must match');

        const blank = makeCollectionShare(UUID_CALLER);
        blank.SharedByUserID = null;
        await expect(blank.Save()).resolves.toBe(true);
        expect(blank.SharedByUserID).toBe(UUID_CALLER);
    });

    it('lets a grantee leave, lets a Share holder revoke, and blocks anyone else', async () => {
        mocks.superDelete.mockResolvedValue(true);
        for (const [make, field, id] of [
            [makeArtifactShare, 'ArtifactID', UUID_ART],
            [makeCollectionShare, 'CollectionID', UUID_COLL],
        ] as const) {
            mocks.superDelete.mockClear();
            mocks.runViews.mockReset();

            const leave = storedRow(make(UUID_GRANTEE), field, id);
            expect(leave.CheckPermissions('Delete', false)).toBe(true);
            expect(leave.CheckPermissions('Update', false)).toBe(false);
            await expect(leave.Delete()).resolves.toBe(true);
            expect(mocks.runViews).not.toHaveBeenCalled();

            mocks.runViews.mockResolvedValue([ownerRow(UUID_OTHER), grantRows([{ ID: 'G1', CanRead: true, CanShare: true }])]);
            await expect(storedRow(make(UUID_CALLER), field, id).Delete()).resolves.toBe(true);

            mocks.superDelete.mockClear();
            mocks.runViews.mockResolvedValue([ownerRow(UUID_OTHER), grantRows([{ ID: 'G1', CanRead: true }])]);
            const outsider = storedRow(make(UUID_CALLER), field, id);
            outsider.UserID = UUID_CALLER; // an edited target does not count; the stored one does
            expect(outsider.CheckPermissions('Delete', false)).toBe(false);
            await expect(outsider.Delete()).resolves.toBe(false);
            expect(outsider.LatestResult?.CompleteMessage).toContain('can revoke this share');
            expect(mocks.superDelete).not.toHaveBeenCalled();
        }
    });

    it('rejects non-UUID IDs before building any lookup filter', async () => {
        const entity = makeArtifactShare(UUID_CALLER);
        entity.ArtifactID = "x' OR 1=1 --";
        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.runViews).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('must be valid UUIDs');
    });
});
