import { describe, it, expect, vi, beforeEach } from 'vitest';

const UUID_OWNER = '10000000-0000-4000-8000-000000000001';
const UUID_CALLER = '10000000-0000-4000-8000-000000000002';
const UUID_GRANTEE = '10000000-0000-4000-8000-000000000003';
const UUID_OTHER = '10000000-0000-4000-8000-000000000004';
const UUID_ENTITY = '20000000-0000-4000-8000-000000000001';
const UUID_OTHER_ENTITY = '20000000-0000-4000-8000-000000000002';
const UUID_RECORD = '30000000-0000-4000-8000-000000000001';
const UUID_OTHER_RECORD = '30000000-0000-4000-8000-000000000002';

const mocks = vi.hoisted(() => ({
    superSave: vi.fn(),
    superDelete: vi.fn(),
    runView: vi.fn(),
    logError: vi.fn(),
    createShareNotification: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => <T extends object>(target: T) => target,
    };
});

interface MockEntityMeta {
    ID: string;
    Name: string;
    Fields?: Array<{ Name: string; RelatedEntity?: string; IsPrimaryKey?: boolean }>;
}

interface MockProviderLike {
    ProviderType: string;
    Entities?: MockEntityMeta[];
    EntityByID?: (id: string) => MockEntityMeta | undefined;
}

vi.mock('@memberjunction/core', () => {
    class MockBaseEntityResult {
        Success: boolean;
        Type: 'create' | 'update' | 'delete';
        Message: string;
        Error: Error | string | null = null;
        Errors: Array<Error | string> = [];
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
        static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        RunView(params: Record<string, unknown>, contextUser?: unknown) {
            return mocks.runView(params, contextUser);
        }
    }
    return {
        BaseEntity: class MockBaseEntity {},
        BaseEntityResult: MockBaseEntityResult,
        EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
        EntitySaveOptions: class {},
        EntityDeleteOptions: class {},
        UserInfo: class {
            ID = '';
            Type = 'User';
            UserRoles: Array<{ RoleID: string }> = [];
        },
        RunView: MockRunView,
        LogError: mocks.logError,
        WellKnownUserSource: { Instance: { GetSystemUser: vi.fn(() => null) } },
    };
});

vi.mock('../generated/entity_subclasses', () => {
    class MockAccessControlRuleBase {
        ID = '90000000-0000-4000-8000-000000000001';
        EntityID = UUID_ENTITY;
        RecordID = UUID_RECORD;
        GranteeType: 'User' | 'Role' | 'Everyone' | 'Public' = 'User';
        GranteeID: string | null = UUID_GRANTEE;
        GrantedByUserID: string | null = null;
        CanRead = true;
        CanCreate = false;
        CanUpdate = false;
        CanDelete = false;
        CanShare = false;
        ExpiresAt: Date | null = null;
        IsSaved = false;
        ContextCurrentUser: { ID: string; Type?: string; UserRoles?: Array<{ RoleID: string }> } | null = null;
        OldValues: Record<string, unknown> = {};
        ResultHistory: unknown[] = [];
        ProviderToUse: MockProviderLike = {
            ProviderType: 'Database',
            Entities: [
                {
                    ID: UUID_ENTITY,
                    Name: 'Test Records',
                    Fields: [
                        { Name: 'ID', IsPrimaryKey: true },
                        { Name: 'UserID', RelatedEntity: 'MJ: Users' },
                    ],
                },
            ],
            EntityByID(id: string) {
                return this.Entities?.find((e) => e.ID.toLowerCase() === id.toLowerCase());
            },
        };

        get ActiveUser() {
            return this.ContextCurrentUser;
        }

        GetFieldByName(name: string) {
            const self = this as unknown as Record<string, unknown>;
            const hasOld = Object.prototype.hasOwnProperty.call(this.OldValues, name);
            return {
                Name: name,
                Value: self[name],
                OldValue: hasOld ? this.OldValues[name] : self[name],
                Dirty: hasOld && this.OldValues[name] !== self[name],
            };
        }

        RegisterResultHistoryEntry(entry: unknown) {
            this.ResultHistory.push(entry);
        }

        CheckPermissions(): boolean {
            return false;
        }

        Validate() {
            return { Success: true, Errors: [] as Array<{ Source: string; Message: string; Value: unknown }> };
        }

        async Save(): Promise<boolean> {
            return mocks.superSave(this);
        }

        async Delete(): Promise<boolean> {
            return mocks.superDelete(this);
        }
    }
    return {
        MJAccessControlRuleEntity: MockAccessControlRuleBase,
    };
});

vi.mock('../custom/Permissions/shareNotification', () => ({
    CreateShareNotification: (...args: unknown[]) => mocks.createShareNotification(...args),
}));

import { EntityPermissionType, type UserInfo } from '@memberjunction/core';
import { MJAccessControlRuleEntityExtended } from '../custom/Permissions/MJAccessControlRuleEntityExtended';

function makeUser(id: string, type = 'User', roles: string[] = []): UserInfo {
    return { ID: id, Type: type, UserRoles: roles.map((RoleID) => ({ RoleID })) } as unknown as UserInfo;
}

describe('MJAccessControlRuleEntityExtended authorization checks', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
        mocks.runView.mockResolvedValue({ Success: true, Results: [] });
    });

    it('declares EnforceSyncValidateOnTransactionVariable for post-substitution validation', () => {
        const rule = new MJAccessControlRuleEntityExtended();
        expect(rule.EnforceSyncValidateOnTransactionVariable).toBe(true);
    });

    it('rejects creating a rule when the caller neither owns the record nor holds CanShare', async () => {
        const rule = new MJAccessControlRuleEntityExtended();
        rule.ContextCurrentUser = makeUser(UUID_CALLER);
        rule.EntityID = UUID_ENTITY;
        rule.RecordID = UUID_RECORD;
        rule.GranteeType = 'User';
        rule.GranteeID = UUID_GRANTEE;
        rule.CanRead = true;

        const saved = await rule.Save();

        expect(saved).toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('allows creating a rule when the caller owns the target record and defaults GrantedByUserID', async () => {
        mocks.runView.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'Test Records') {
                return { Success: true, Results: [{ ID: UUID_RECORD, UserID: UUID_OWNER }] };
            }
            return { Success: true, Results: [] };
        });

        const rule = new MJAccessControlRuleEntityExtended();
        rule.ContextCurrentUser = makeUser(UUID_OWNER);
        rule.EntityID = UUID_ENTITY;
        rule.RecordID = UUID_RECORD;
        rule.GranteeType = 'User';
        rule.GranteeID = UUID_GRANTEE;
        rule.CanRead = true;

        const saved = await rule.Save();

        expect(saved).toBe(true);
        expect(rule.GrantedByUserID).toBe(UUID_OWNER);
        expect(mocks.superSave).toHaveBeenCalledTimes(1);
    });

    it('allows a caller with an active CanShare rule to grant up to their own rights, and blocks exceeding them', async () => {
        mocks.runView.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Access Control Rules') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'existing-1',
                            GranteeType: 'User',
                            GranteeID: UUID_CALLER,
                            CanRead: true,
                            CanCreate: false,
                            CanUpdate: false,
                            CanDelete: false,
                            CanShare: true,
                            ExpiresAt: null,
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const withinCeiling = new MJAccessControlRuleEntityExtended();
        withinCeiling.ContextCurrentUser = makeUser(UUID_CALLER);
        withinCeiling.EntityID = UUID_ENTITY;
        withinCeiling.RecordID = UUID_RECORD;
        withinCeiling.GranteeType = 'User';
        withinCeiling.GranteeID = UUID_GRANTEE;
        withinCeiling.CanRead = true;
        withinCeiling.CanUpdate = false;

        await expect(withinCeiling.Save()).resolves.toBe(true);

        mocks.superSave.mockClear();
        const aboveCeiling = new MJAccessControlRuleEntityExtended();
        aboveCeiling.ContextCurrentUser = makeUser(UUID_CALLER);
        aboveCeiling.EntityID = UUID_ENTITY;
        aboveCeiling.RecordID = UUID_RECORD;
        aboveCeiling.GranteeType = 'User';
        aboveCeiling.GranteeID = UUID_GRANTEE;
        aboveCeiling.CanRead = true;
        aboveCeiling.CanDelete = true;

        await expect(aboveCeiling.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('rejects changing EntityID or RecordID on an existing rule', async () => {
        const rule = new MJAccessControlRuleEntityExtended() as MJAccessControlRuleEntityExtended & { OldValues: Record<string, unknown> };
        rule.ContextCurrentUser = makeUser(UUID_OWNER, 'Owner');
        rule.IsSaved = true;
        rule.EntityID = UUID_OTHER_ENTITY;
        rule.RecordID = UUID_OTHER_RECORD;
        rule.GranteeType = 'User';
        rule.GranteeID = UUID_GRANTEE;
        rule.GrantedByUserID = UUID_OWNER;
        rule.OldValues = {
            EntityID: UUID_ENTITY,
            RecordID: UUID_RECORD,
            GranteeType: 'User',
            GranteeID: UUID_GRANTEE,
            GrantedByUserID: UUID_OWNER,
        };

        await expect(rule.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('allows a user grantee to delete their own rule while blocking unrelated callers', async () => {
        const ownRule = new MJAccessControlRuleEntityExtended() as MJAccessControlRuleEntityExtended & { OldValues: Record<string, unknown> };
        ownRule.ContextCurrentUser = makeUser(UUID_GRANTEE);
        ownRule.IsSaved = true;
        ownRule.EntityID = UUID_ENTITY;
        ownRule.RecordID = UUID_RECORD;
        ownRule.GranteeType = 'User';
        ownRule.GranteeID = UUID_GRANTEE;
        ownRule.GrantedByUserID = UUID_OWNER;
        ownRule.OldValues = {
            EntityID: UUID_ENTITY,
            RecordID: UUID_RECORD,
            GranteeType: 'User',
            GranteeID: UUID_GRANTEE,
            GrantedByUserID: UUID_OWNER,
        };

        expect(ownRule.CheckPermissions(EntityPermissionType.Delete, false)).toBe(true);
        await expect(ownRule.Delete()).resolves.toBe(true);

        mocks.superDelete.mockClear();
        const otherRule = new MJAccessControlRuleEntityExtended() as MJAccessControlRuleEntityExtended & { OldValues: Record<string, unknown> };
        otherRule.ContextCurrentUser = makeUser(UUID_OTHER);
        otherRule.IsSaved = true;
        otherRule.EntityID = UUID_ENTITY;
        otherRule.RecordID = UUID_RECORD;
        otherRule.GranteeType = 'User';
        otherRule.GranteeID = UUID_GRANTEE;
        otherRule.GrantedByUserID = UUID_OWNER;
        otherRule.OldValues = {
            EntityID: UUID_ENTITY,
            RecordID: UUID_RECORD,
            GranteeType: 'User',
            GranteeID: UUID_GRANTEE,
            GrantedByUserID: UUID_OWNER,
        };

        await expect(otherRule.Delete()).resolves.toBe(false);
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });
});
