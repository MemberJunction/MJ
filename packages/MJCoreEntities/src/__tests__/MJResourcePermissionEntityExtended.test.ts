/**
 * Unit tests for the update and delete authorization of `MJResourcePermissionEntityExtended`.
 * The generated base entity, the permission engines and the share notification are replaced
 * with small fakes; the code under test is the real subclass.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
    UUID_OWNER,
    UUID_CALLER,
    UUID_GRANTEE,
    UUID_RESOURCE_TYPE,
    UUID_OTHER_RESOURCE_TYPE,
    UUID_RESOURCE,
    UUID_OTHER_RESOURCE,
    mocks,
    fakeProvider,
} = vi.hoisted(() => {
    const owner = '10000000-0000-4000-8000-000000000001';
    /** Resource record returned by the fake provider: its owner is always `owner`. */
    const resourceRecord = {
        InnerLoad: async (): Promise<boolean> => true,
        Get: (fieldName: string): string => (fieldName === 'OwnerUserID' ? owner : 'Shared resource'),
        GetFieldByName: (fieldName: string): { Value: string } => ({
            Value: fieldName === 'OwnerUserID' ? owner : 'Shared resource',
        }),
    };
    return {
        UUID_OWNER: owner,
        UUID_CALLER: '10000000-0000-4000-8000-000000000002',
        UUID_GRANTEE: '10000000-0000-4000-8000-000000000003',
        UUID_RESOURCE_TYPE: '20000000-0000-4000-8000-000000000001',
        UUID_OTHER_RESOURCE_TYPE: '20000000-0000-4000-8000-000000000002',
        UUID_RESOURCE: '30000000-0000-4000-8000-000000000001',
        UUID_OTHER_RESOURCE: '30000000-0000-4000-8000-000000000002',
        mocks: {
            superSave: vi.fn(),
            superDelete: vi.fn(),
            createShareNotification: vi.fn(),
        },
        fakeProvider: {
            ProviderType: 'Database',
            GetEntityObject: async (): Promise<typeof resourceRecord> => resourceRecord,
        },
    };
});

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => <T extends object>(target: T) => target,
    };
});

type FieldValue = string | Date | null;

interface FakeUser {
    ID: string;
    Type: string | null;
}

interface FakeField {
    Name: string;
    Dirty: boolean;
    OldValue: FieldValue;
}

vi.mock('../generated/entity_subclasses', () => {
    const fieldNames = [
        'ID', 'ResourceTypeID', 'ResourceRecordID', 'Type', 'UserID', 'RoleID',
        'PermissionLevel', 'Status', 'SharedByUserID', 'StartSharingAt', 'EndSharingAt',
    ] as const;
    type FieldName = typeof fieldNames[number];

    class MockResourcePermissionEntity {
        ID: FieldValue = '90000000-0000-4000-8000-000000000001';
        ResourceTypeID: FieldValue = UUID_RESOURCE_TYPE;
        ResourceRecordID: FieldValue = UUID_RESOURCE;
        Type: FieldValue = 'User';
        UserID: FieldValue = null;
        RoleID: FieldValue = null;
        PermissionLevel: FieldValue = 'View';
        Status: FieldValue = 'Approved';
        SharedByUserID: FieldValue = null;
        StartSharingAt: FieldValue = null;
        EndSharingAt: FieldValue = null;
        ResourceType = 'Projects';
        IsSaved = false;
        ContextCurrentUser: FakeUser | null = null;
        ProviderToUse = fakeProvider;
        ResultHistory: Array<{ Success: boolean; Message: string }> = [];
        private stored: Partial<Record<FieldName, FieldValue>> = {};

        /** Marks the current values as the stored row. */
        MarkStored(): void {
            for (const name of fieldNames) {
                this.stored[name] = this[name];
            }
            this.IsSaved = true;
        }
        get Fields(): FakeField[] {
            return fieldNames.map((name) => this.GetFieldByName(name));
        }
        GetFieldByName(name: string): FakeField {
            const key = name as FieldName;
            const old = key in this.stored ? (this.stored[key] ?? null) : this[key];
            return { Name: name, Dirty: old !== this[key], OldValue: old };
        }
        get ActiveUser(): FakeUser | null {
            return this.ContextCurrentUser;
        }
        get LatestResult(): { Success: boolean; Message: string } | undefined {
            return this.ResultHistory[this.ResultHistory.length - 1];
        }
        RegisterResultHistoryEntry(result: { Success: boolean; Message: string }): void {
            this.ResultHistory.push(result);
        }
        CheckPermissions(): boolean {
            return true;
        }
        async Save(): Promise<boolean> {
            return mocks.superSave();
        }
        async Delete(): Promise<boolean> {
            return mocks.superDelete();
        }
    }
    return {
        MJResourcePermissionEntity: MockResourcePermissionEntity,
        MJUserEntity: class MockUserEntity {},
    };
});

vi.mock('../custom/ResourcePermissions/ResourcePermissionEngine', () => {
    const engine = {
        Config: async (): Promise<void> => undefined,
        ResourceTypes: [
            { ID: UUID_RESOURCE_TYPE, Name: 'Projects', Entity: 'MJ: Projects' },
            { ID: UUID_OTHER_RESOURCE_TYPE, Name: 'Lists', Entity: 'MJ: Lists' },
        ],
        GetResourceTypeInfoFields: () => ({
            NameFieldName: 'Name',
            OwnerIDFieldName: 'OwnerUserID',
            PrimaryKeyFieldName: 'ID',
        }),
        GetUserAvailableResources: (): [] => [],
        Permissions: [],
    };
    return {
        ResourcePermissionEngine: {
            GetProviderInstance: () => engine,
            Instance: engine,
        },
    };
});

vi.mock('../engines/conversations', () => ({
    ConversationEngine: { Instance: { Conversations: [], Projects: [] } },
}));

vi.mock('../custom/Permissions/shareNotification', () => ({
    CreateShareNotificationAfterCommit: mocks.createShareNotification,
    MarkEntityShareNotificationDispatched: vi.fn(),
}));

import { EntityInfo, UserInfo } from '@memberjunction/core';
import { MJResourcePermissionEntity } from '../generated/entity_subclasses';
import { MJResourcePermissionEntityExtended } from '../custom/ResourcePermissions/MJResourcePermissionEntityExtended';

/** The fake base's test hook, layered over the subclass's typed surface. */
interface FakeHooks {
    MarkStored(): void;
}

type TestEntity = MJResourcePermissionEntityExtended & FakeHooks;

function makeUser(id: string, type: string): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Type = type;
    return user;
}

/** A stored grant row for `granteeId`, with `caller` as the context user. */
function storedGrant(
    granteeId: string,
    status: MJResourcePermissionEntity['Status'],
    caller: UserInfo,
    sharedByUserId: string | null = null,
): TestEntity {
    const entity = new MJResourcePermissionEntityExtended(new EntityInfo()) as TestEntity;
    entity.Type = 'User';
    entity.UserID = granteeId;
    entity.Status = status;
    entity.PermissionLevel = 'View';
    entity.SharedByUserID = sharedByUserId;
    entity.MarkStored();
    entity.ContextCurrentUser = caller;
    return entity;
}

const regularCaller = makeUser(UUID_CALLER, 'User');
const resourceOwner = makeUser(UUID_OWNER, 'User');
const ownerTypeCaller = makeUser(UUID_CALLER, 'Owner');

describe('MJResourcePermissionEntityExtended update and delete authorization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
    });

    it('refuses a requester who approves their own access request', async () => {
        const entity = storedGrant(UUID_CALLER, 'Requested', regularCaller);
        entity.Status = 'Approved';
        entity.PermissionLevel = 'Owner';

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('sends the approval notice through the after-commit path', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Requested', resourceOwner);
        entity.Status = 'Approved';

        expect(await entity.Save()).toBe(true);

        // The mock stands in for CreateShareNotificationAfterCommit; share-notification-after-commit.test.ts covers the wait.
        expect(mocks.createShareNotification).toHaveBeenCalledTimes(1);
        expect(mocks.createShareNotification).toHaveBeenCalledWith(expect.objectContaining({ GranteeUserID: UUID_GRANTEE }));
    });

    it('refuses a user who is not the owner moving another user\'s grant to themselves', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller);
        entity.UserID = UUID_CALLER;

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses a user who is not the owner deleting another user\'s grant', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller);

        const deleted = await entity.Delete();

        expect(deleted).toBe(false);
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });

    it('refuses a user who is not the owner changing the time window of another user\'s grant', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller);
        entity.EndSharingAt = new Date('2099-01-01T00:00:00Z');

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses a grantee extending the time window of their own grant', async () => {
        const entity = storedGrant(UUID_CALLER, 'Approved', regularCaller);
        entity.EndSharingAt = new Date('2099-01-01T00:00:00Z');

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('allows the resource owner to change a grant permission level', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', resourceOwner);
        entity.PermissionLevel = 'Edit';

        const saved = await entity.Save();

        expect(saved).toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('allows a grantee to revoke their own grant', async () => {
        const entity = storedGrant(UUID_CALLER, 'Approved', regularCaller);
        entity.Status = 'Revoked';

        const saved = await entity.Save();

        expect(saved).toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('allows the grantor to revoke a grant they created', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller, UUID_CALLER);
        entity.Status = 'Revoked';

        const saved = await entity.Save();

        expect(saved).toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('allows a grantee to delete their own grant', async () => {
        const entity = storedGrant(UUID_CALLER, 'Approved', regularCaller);

        const deleted = await entity.Delete();

        expect(deleted).toBe(true);
        expect(mocks.superDelete).toHaveBeenCalledTimes(1);
    });

    it('refuses a resource owner moving a saved grant to another resource record', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', resourceOwner);
        entity.ResourceRecordID = UUID_OTHER_RESOURCE;

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses a resource owner moving a saved grant to another resource type', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', resourceOwner);
        entity.ResourceTypeID = UUID_OTHER_RESOURCE_TYPE;

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('exempts an Owner-type user from grant update and delete restrictions', async () => {
        const grantToUpdate = storedGrant(UUID_GRANTEE, 'Approved', ownerTypeCaller);
        grantToUpdate.PermissionLevel = 'Owner';
        const grantToDelete = storedGrant(UUID_GRANTEE, 'Approved', ownerTypeCaller);

        const saved = await grantToUpdate.Save();
        const deleted = await grantToDelete.Delete();

        expect(saved).toBe(true);
        expect(deleted).toBe(true);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
        expect(mocks.superDelete).toHaveBeenCalledTimes(1);
    });
});
