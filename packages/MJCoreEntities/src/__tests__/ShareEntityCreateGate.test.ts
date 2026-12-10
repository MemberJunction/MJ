import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Regression tests for the share-create gate on the Collection / Artifact
 * permission entities (PR #3266):
 *
 *  1. The gate's RunViews MUST run against the entity's own provider with the
 *     caller passed as contextUser — the server's global provider has no
 *     CurrentUser, so an unscoped RunView fails there and every share was
 *     rejected (even for the resource owner).
 *  2. When the gate blocks BEFORE super.Save(), failSave must still record the
 *     reason (LatestResult is null until a save attempt exists) so the client
 *     sees the real message instead of "Unknown error creating record".
 */

const USER_1 = '10000000-0000-4000-8000-000000000001';
const USER_2 = '10000000-0000-4000-8000-000000000002';
const GRANTEE_1 = '10000000-0000-4000-8000-000000000003';
const COLL_1 = '20000000-0000-4000-8000-000000000001';
const COLL_2 = '20000000-0000-4000-8000-000000000002';
const ART_1 = '30000000-0000-4000-8000-000000000001';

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
        EntityDeleteOptions: class MockEntityDeleteOptions {},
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
        /** Stored values, as BaseEntity keeps them in each field's OldValue once a row is loaded. */
        OldValues: Record<string, unknown> = {};
        GetFieldByName(name: string): { OldValue: unknown; Value: unknown } | null {
            if (!(name in this)) return null;
            const value = (this as unknown as Record<string, unknown>)[name];
            return { OldValue: name in this.OldValues ? this.OldValues[name] : value, Value: value };
        }
        get ActiveUser(): { ID: string } | null {
            return this.ContextCurrentUser;
        }
        CheckPermissions(_type: string, _throwError: boolean): boolean {
            return false;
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
    Save(options?: unknown): Promise<boolean>;
    Delete(options?: unknown): Promise<boolean>;
    CheckPermissions(type: string, throwError: boolean): boolean;
    readonly LatestResult: { Success: boolean; Message: string; CompleteMessage: string } | null;
    readonly ResultHistory: unknown[];
}

function ownerRow(ownerId: string): { Success: boolean; Results: Array<{ ID: string; OwnerID: string }> } {
    return { Success: true, Results: [{ ID: COLL_1, OwnerID: ownerId }] };
}

type GrantRow = { ID: string; CanRead?: boolean; CanEdit?: boolean; CanDelete?: boolean; CanShare?: boolean };
function grantRows(rows: GrantRow[]): { Success: boolean; Results: GrantRow[] } {
    return { Success: true, Results: rows };
}

/** A grant row carrying Share (plus Read) and nothing else. */
const SHARE_ONLY_GRANT: GrantRow = { ID: 'GRANT-1', CanRead: true, CanShare: true };

/** Mark the entity as a loaded row whose stored values are its current values. */
function markLoaded(entity: MutableShareEntity): void {
    entity.IsSaved = true;
    entity.OldValues = {
        CollectionID: entity.CollectionID,
        ArtifactID: entity.ArtifactID,
        UserID: entity.UserID,
        SharedByUserID: entity.SharedByUserID,
    };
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
        mocks.superDelete.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeEntity(): MutableShareEntity {
        const entity = bare(MJCollectionPermissionEntityExtended) as unknown as MutableShareEntity;
        entity.CollectionID = COLL_1;
        entity.UserID = GRANTEE_1;
        entity.SharedByUserID = USER_1;
        entity.ContextCurrentUser = { ID: USER_1, Email: 'owner@test.com' };
        return entity;
    }

    it('allows the collection owner to create a share', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_1), grantRows([])]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('runs the gate queries against the entity provider with the caller as contextUser', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_1), grantRows([])]);
        const entity = makeEntity();

        await entity.Save();

        // The original bug: gate queries ran on the global provider with no
        // contextUser, which always fails server-side.
        expect(mocks.fromProvider).toHaveBeenCalledWith(entity.ProviderToUse);
        expect(mocks.runViews).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ ID: USER_1 })
        );
    });

    it('blocks a non-owner without a Share grant and records the reason on LatestResult', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([])]);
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
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([SHARE_ONLY_GRANT])]);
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

    it('gates updates to already-saved rows: a caller without Share cannot edit a share', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([])]);
        const entity = makeEntity();
        markLoaded(entity);
        entity.CanEdit = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('update this share');
    });

    it('allows the owner to update an existing share', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_1), grantRows([])]);
        const entity = makeEntity();
        markLoaded(entity);
        entity.CanEdit = true;

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('refuses to move an existing share to another grantor, grantee or collection', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_1), grantRows([])]);
        for (const [field, value] of [['SharedByUserID', USER_2], ['UserID', USER_2], ['CollectionID', COLL_2]] as const) {
            mocks.superSave.mockClear();
            const entity = makeEntity();
            markLoaded(entity);
            (entity as unknown as Record<string, string>)[field] = value;

            await expect(entity.Save()).resolves.toBe(false);
            expect(mocks.superSave).not.toHaveBeenCalled();
            expect(entity.LatestResult?.CompleteMessage).toContain(`Cannot reassign ${field}`);
        }
    });

    it('requires SharedByUserID to be the caller on create', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_1), grantRows([])]);
        const entity = makeEntity();
        entity.SharedByUserID = USER_2;

        await expect(entity.Save()).resolves.toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toContain('SharedByUserID must match');
    });

    it('stamps the caller as grantor when SharedByUserID is empty on create', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_1), grantRows([])]);
        const entity = makeEntity();
        entity.SharedByUserID = null;

        await expect(entity.Save()).resolves.toBe(true);
        expect(entity.SharedByUserID).toBe(USER_1);
    });

    it('caps a grant at the caller’s own rights', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([SHARE_ONLY_GRANT])]);
        const entity = makeEntity();
        entity.CanDelete = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('exceed');
    });

    it('checks Update/Delete rights against the stored grantor, not an edited one', () => {
        const entity = makeEntity();
        markLoaded(entity);
        entity.OldValues.SharedByUserID = USER_2;
        entity.SharedByUserID = USER_1;

        expect(entity.CheckPermissions('Update', false)).toBe(false);
        entity.SharedByUserID = USER_2;
        entity.ContextCurrentUser = { ID: USER_2 };
        expect(entity.CheckPermissions('Update', false)).toBe(true);
    });

    it('blocks revoking a share for a caller without Share who is not the grantee', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([])]);
        const entity = makeEntity();
        markLoaded(entity);

        await expect(entity.Delete()).resolves.toBe(false);
        expect(mocks.superDelete).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('revoke this share');
    });

    it('lets the grantee leave a share', async () => {
        const entity = makeEntity();
        entity.UserID = USER_1;
        markLoaded(entity);

        await expect(entity.Delete()).resolves.toBe(true);
        expect(mocks.superDelete).toHaveBeenCalledTimes(1);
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
        mocks.superDelete.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [{ ID: ART_1, Name: 'Test Artifact' }] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeEntity(): MutableShareEntity {
        const entity = bare(MJArtifactPermissionEntityExtended) as unknown as MutableShareEntity;
        entity.ArtifactID = ART_1;
        entity.UserID = GRANTEE_1;
        entity.SharedByUserID = USER_1;
        entity.ContextCurrentUser = { ID: USER_1, Email: 'owner@test.com' };
        return entity;
    }

    it('allows the artifact owner to create a share, passing the caller as contextUser', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: ART_1, UserID: USER_1 }] },
            grantRows([]),
        ]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(true);
        expect(mocks.fromProvider).toHaveBeenCalledWith(entity.ProviderToUse);
        expect(mocks.runViews).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ ID: USER_1 })
        );
    });

    it('blocks a non-owner without a Share grant and records the reason', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: ART_1, UserID: USER_2 }] },
            grantRows([]),
        ]);
        const entity = makeEntity();

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
        expect(entity.LatestResult).not.toBeNull();
        expect(entity.LatestResult!.CompleteMessage).toContain('Only the artifact owner');
    });

    it('gates updates and caps grants for artifact shares', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: ART_1, UserID: USER_2 }] },
            grantRows([SHARE_ONLY_GRANT]),
        ]);
        const entity = makeEntity();
        markLoaded(entity);
        entity.CanEdit = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('exceed');
    });

    it('refuses to move an existing artifact share to another artifact', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: ART_1, UserID: USER_1 }] },
            grantRows([]),
        ]);
        const entity = makeEntity();
        markLoaded(entity);
        entity.ArtifactID = '30000000-0000-4000-8000-000000000002';

        await expect(entity.Save()).resolves.toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toContain('Cannot reassign ArtifactID');
    });

    it('blocks revoking an artifact share for a caller without Share who is not the grantee', async () => {
        mocks.runViews.mockResolvedValue([
            { Success: true, Results: [{ ID: ART_1, UserID: USER_2 }] },
            grantRows([]),
        ]);
        const entity = makeEntity();
        markLoaded(entity);

        await expect(entity.Delete()).resolves.toBe(false);
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });
});
