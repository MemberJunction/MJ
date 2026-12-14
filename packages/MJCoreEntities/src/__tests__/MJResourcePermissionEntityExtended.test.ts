/**
 * Unit tests for the update and delete authorization of `MJResourcePermissionEntityExtended`.
 * The generated base entity, the permission engines and the share notification are replaced
 * with small fakes; the code under test is the real subclass.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { UUID_OWNER, UUID_CALLER, UUID_GRANTEE, UUID_RESOURCE_TYPE, UUID_RESOURCE, mocks, fakeProvider } = vi.hoisted(() => {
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
        UUID_RESOURCE: '30000000-0000-4000-8000-000000000001',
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
    Value: FieldValue;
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
        TransactionGroup: object | null = null;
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
            return { Name: name, Dirty: old !== this[key], OldValue: old, Value: this[key] };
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
        Validate(): { Success: boolean; Errors: Array<{ Source: string }> } {
            return { Success: true, Errors: [] };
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
        ResourceTypes: [{ ID: UUID_RESOURCE_TYPE, Name: 'Projects', Entity: 'MJ: Projects' }],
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
    CreateShareNotification: mocks.createShareNotification,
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
function storedGrant(granteeId: string, status: MJResourcePermissionEntity['Status'], caller: UserInfo): TestEntity {
    const entity = new MJResourcePermissionEntityExtended(new EntityInfo()) as TestEntity;
    entity.Type = 'User';
    entity.UserID = granteeId;
    entity.Status = status;
    entity.PermissionLevel = 'View';
    entity.MarkStored();
    entity.ContextCurrentUser = caller;
    return entity;
}

const regularCaller = makeUser(UUID_CALLER, 'User');

describe('MJResourcePermissionEntityExtended update and delete authorization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
    });

    it('lets only a grant holder approve an access request', async () => {
        const entity = storedGrant(UUID_CALLER, 'Requested', regularCaller);
        entity.Status = 'Approved';
        entity.PermissionLevel = 'Owner';

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('lets only a grant holder change the grantee of a grant', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller);
        entity.UserID = UUID_CALLER;

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('lets only the owner, the grantor or the grantee delete a grant', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller);

        const deleted = await entity.Delete();

        expect(deleted).toBe(false);
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });

    it('lets only a grant holder change the time window of a grant', async () => {
        const entity = storedGrant(UUID_GRANTEE, 'Approved', regularCaller);
        entity.EndSharingAt = new Date('2099-01-01T00:00:00Z');

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('keeps the time window of a grant unchanged when its grantee edits it', async () => {
        const entity = storedGrant(UUID_CALLER, 'Approved', regularCaller);
        entity.EndSharingAt = new Date('2099-01-01T00:00:00Z');

        const saved = await entity.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });
});

/** A new grant to UUID_GRANTEE created by `caller`, enlisted in a transaction group. */
function newGrantInGroup(caller: UserInfo): TestEntity {
    const entity = new MJResourcePermissionEntityExtended(new EntityInfo()) as TestEntity;
    entity.Type = 'User';
    entity.UserID = UUID_GRANTEE;
    entity.Status = 'Approved';
    entity.PermissionLevel = 'View';
    entity.SharedByUserID = caller.ID;
    entity.ContextCurrentUser = caller;
    (entity as unknown as { TransactionGroup: object | null }).TransactionGroup = {};
    return entity;
}

describe('MJResourcePermissionEntityExtended transaction variables', () => {
    const resourceOwner = makeUser(UUID_OWNER, 'User');
    const ownerTypeUser = makeUser(UUID_OWNER, 'Owner');

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.createShareNotification.mockResolvedValue(undefined);
    });

    it('opts into re-validation after transaction-variable substitution', () => {
        expect(storedGrant(UUID_GRANTEE, 'Approved', regularCaller).EnforceSyncValidateOnTransactionVariable).toBe(true);
    });

    it('refuses grant fields or ID set by a transaction variable after a save by a caller who is not an Owner-type user', async () => {
        const entity = newGrantInGroup(resourceOwner);
        await expect(entity.Save()).resolves.toBe(true);

        entity.UserID = UUID_CALLER;
        entity.PermissionLevel = 'Owner';
        entity.ID = '90000000-0000-4000-8000-000000000002';
        const result = entity.Validate();

        expect(result.Success).toBe(false);
        expect(result.Errors.map((e) => e.Source).sort()).toEqual(['ID', 'PermissionLevel', 'UserID']);
    });

    it('accepts a grant saved in a transaction group when no transaction variable changes it', async () => {
        const entity = newGrantInGroup(resourceOwner);
        await expect(entity.Save()).resolves.toBe(true);

        expect(entity.Validate().Success).toBe(true);
    });

    it('lets an Owner-type user set grant fields from a transaction variable', async () => {
        const entity = newGrantInGroup(ownerTypeUser);
        await expect(entity.Save()).resolves.toBe(true);

        entity.UserID = UUID_CALLER;
        entity.ResourceRecordID = '30000000-0000-4000-8000-000000000002';

        expect(entity.Validate().Success).toBe(true);
    });

    it('records nothing to re-check for a save outside a transaction group', async () => {
        const entity = newGrantInGroup(resourceOwner);
        (entity as unknown as { TransactionGroup: object | null }).TransactionGroup = null;
        await expect(entity.Save()).resolves.toBe(true);

        entity.UserID = UUID_CALLER;

        expect(entity.Validate().Success).toBe(true);
    });
});
