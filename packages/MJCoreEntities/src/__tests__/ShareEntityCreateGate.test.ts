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
const GRANT_1 = '90000000-0000-4000-8000-000000000002';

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
        /** Stored values for an already-saved row; fields missing here read as unchanged. */
        OldValues: Record<string, unknown> = {};
        GetFieldByName(name: string): { OldValue: unknown; Value: unknown } | null {
            if (!(name in this)) return null;
            const value = (this as unknown as Record<string, unknown>)[name];
            return { OldValue: name in this.OldValues ? this.OldValues[name] : value, Value: value };
        }
        get ActiveUser(): { ID: string } | null {
            return this.ContextCurrentUser;
        }
        /** Role-level entity permissions: none, so only the share-specific relaxations can allow. */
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
    OldValues: Record<string, unknown>;
    CanRead: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
    CanShare: boolean;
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

describe('MJCollectionPermissionEntityExtended — share-create gate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeEntity(): MutableShareEntity {
        const entity = new MJCollectionPermissionEntityExtended() as unknown as MutableShareEntity;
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
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([{ ID: GRANT_1, CanRead: true, CanShare: true }])]);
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

    it('runs the gate on updates to already-saved rows too', async () => {
        mocks.runViews.mockResolvedValue([ownerRow(USER_2), grantRows([])]);
        const entity = makeEntity();
        entity.IsSaved = true;
        entity.CanEdit = true;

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
        mocks.runView.mockResolvedValue({ Success: true, Results: [{ ID: ART_1, Name: 'Test Artifact' }] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    function makeEntity(): MutableShareEntity {
        const entity = new MJArtifactPermissionEntityExtended() as unknown as MutableShareEntity;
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
});

/** Share rows as the caller holds them, keyed by entity under test. */
const SHARE_ENTITIES = [
    {
        label: 'collection',
        make: (): MutableShareEntity => new MJCollectionPermissionEntityExtended() as unknown as MutableShareEntity,
        targetField: 'CollectionID' as const,
        ownerResult: (ownerId: string) => ({ Success: true, Results: [{ ID: COLL_1, OwnerID: ownerId }] }),
    },
    {
        label: 'artifact',
        make: (): MutableShareEntity => new MJArtifactPermissionEntityExtended() as unknown as MutableShareEntity,
        targetField: 'ArtifactID' as const,
        ownerResult: (ownerId: string) => ({ Success: true, Results: [{ ID: ART_1, UserID: ownerId }] }),
    },
];

describe.each(SHARE_ENTITIES)('$label permission — save gate on updates and grant ceiling', ({ make, targetField, ownerResult }) => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [] });
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    /** A saved row that USER_2 granted to GRANTEE_1, now being edited by USER_1. */
    function savedRowGrantedByOther(): MutableShareEntity {
        const entity = make();
        entity[targetField] = targetField === 'CollectionID' ? COLL_1 : ART_1;
        entity.UserID = GRANTEE_1;
        entity.SharedByUserID = USER_2;
        entity.ContextCurrentUser = { ID: USER_1, Email: 'caller@test.com' };
        entity.IsSaved = true;
        return entity;
    }

    it('decides the grantor relaxation from the stored grantor, not an edited one', () => {
        const entity = savedRowGrantedByOther();
        entity.OldValues = { SharedByUserID: USER_2 };
        entity.SharedByUserID = USER_1; // caller rewrites the grantor to themselves

        expect(entity.CheckPermissions('Update', false)).toBe(false);
        expect(entity.CheckPermissions('Delete', false)).toBe(false);
    });

    it('still lets the stored grantor manage their own row', () => {
        const entity = savedRowGrantedByOther();
        entity.ContextCurrentUser = { ID: USER_2 };

        expect(entity.CheckPermissions('Update', false)).toBe(true);
    });

    it('refuses rewriting SharedByUserID on an existing row', async () => {
        mocks.runViews.mockResolvedValue([ownerResult(USER_1), grantRows([])]);
        const entity = savedRowGrantedByOther();
        entity.OldValues = { SharedByUserID: USER_2 };
        entity.SharedByUserID = USER_1;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
        expect(entity.LatestResult?.CompleteMessage).toContain('Cannot reassign SharedByUserID');
    });

    it('refuses re-pointing an existing row at another user or resource', async () => {
        mocks.runViews.mockResolvedValue([ownerResult(USER_1), grantRows([])]);
        const entity = savedRowGrantedByOther();
        entity.OldValues = { UserID: GRANTEE_1 };
        entity.UserID = USER_2;

        await expect(entity.Save()).resolves.toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toContain('Cannot reassign UserID');

        const other = savedRowGrantedByOther();
        other.OldValues = { [targetField]: other[targetField] };
        other[targetField] = COLL_2;
        await expect(other.Save()).resolves.toBe(false);
        expect(other.LatestResult?.CompleteMessage).toContain(`Cannot reassign ${targetField}`);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses an update by a caller without Share on the resource', async () => {
        mocks.runViews.mockResolvedValue([ownerResult(USER_2), grantRows([{ ID: GRANT_1, CanRead: true, CanEdit: true }])]);
        const entity = savedRowGrantedByOther();
        entity.CanEdit = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses a create whose SharedByUserID is someone other than the caller', async () => {
        mocks.runViews.mockResolvedValue([ownerResult(USER_1), grantRows([])]);
        const entity = savedRowGrantedByOther();
        entity.IsSaved = false;

        await expect(entity.Save()).resolves.toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toContain('SharedByUserID must match the calling user');
    });

    it('fills SharedByUserID with the caller when a create leaves it empty', async () => {
        mocks.runViews.mockResolvedValue([ownerResult(USER_1), grantRows([])]);
        const entity = savedRowGrantedByOther();
        entity.IsSaved = false;
        entity.SharedByUserID = null;

        await expect(entity.Save()).resolves.toBe(true);
        expect(entity.SharedByUserID).toBe(USER_1);
    });

    it('caps a grant at the caller\'s own rights', async () => {
        // Caller holds Read + Share only, and tries to hand out Delete.
        mocks.runViews.mockResolvedValue([ownerResult(USER_2), grantRows([{ ID: GRANT_1, CanRead: true, CanShare: true }])]);
        const entity = savedRowGrantedByOther();
        entity.IsSaved = false;
        entity.SharedByUserID = USER_1;
        entity.CanDelete = true;

        await expect(entity.Save()).resolves.toBe(false);
        expect(entity.LatestResult?.CompleteMessage).toContain('exceed the caller');
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('allows a grant within the caller\'s rights, and the owner may grant anything', async () => {
        mocks.runViews.mockResolvedValue([ownerResult(USER_2), grantRows([{ ID: GRANT_1, CanRead: true, CanEdit: true, CanShare: true }])]);
        const within = savedRowGrantedByOther();
        within.IsSaved = false;
        within.SharedByUserID = USER_1;
        within.CanEdit = true;
        await expect(within.Save()).resolves.toBe(true);

        mocks.runViews.mockResolvedValue([ownerResult(USER_1), grantRows([])]);
        const owner = savedRowGrantedByOther();
        owner.CanEdit = true;
        owner.CanDelete = true;
        owner.CanShare = true;
        await expect(owner.Save()).resolves.toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(2);
    });

    it('refuses identifiers that are not UUIDs before querying', async () => {
        const entity = savedRowGrantedByOther();
        entity.IsSaved = false;
        entity.SharedByUserID = USER_1;
        entity[targetField] = "x' OR 1=1 --";

        await expect(entity.Save()).resolves.toBe(false);
        expect(mocks.runViews).not.toHaveBeenCalled();
    });

    it('lets a grantee leave, lets a Share holder revoke, and blocks anyone else', async () => {
        const leave = savedRowGrantedByOther();
        leave.ContextCurrentUser = { ID: GRANTEE_1 };
        expect(leave.CheckPermissions('Delete', false)).toBe(true);
        await expect(leave.Delete()).resolves.toBe(true);
        expect(mocks.runViews).not.toHaveBeenCalled();

        mocks.runViews.mockResolvedValue([ownerResult(USER_2), grantRows([{ ID: GRANT_1, CanRead: true, CanShare: true }])]);
        await expect(savedRowGrantedByOther().Delete()).resolves.toBe(true);

        mocks.superDelete.mockClear();
        mocks.runViews.mockResolvedValue([ownerResult(USER_2), grantRows([{ ID: GRANT_1, CanRead: true }])]);
        const outsider = savedRowGrantedByOther();
        await expect(outsider.Delete()).resolves.toBe(false);
        expect(outsider.LatestResult?.CompleteMessage).toContain('can revoke this share');
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });
});
