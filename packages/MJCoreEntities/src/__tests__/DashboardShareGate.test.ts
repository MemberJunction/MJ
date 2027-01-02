import { describe, it, expect, vi, beforeEach } from 'vitest';

const UUID_OWNER = '10000000-0000-4000-8000-000000000001';
const UUID_CALLER = '10000000-0000-4000-8000-000000000002';
const UUID_GRANTEE = '10000000-0000-4000-8000-000000000003';
const UUID_OTHER = '10000000-0000-4000-8000-000000000004';
const UUID_DASH = '20000000-0000-4000-8000-000000000001';
const UUID_OTHER_DASH = '20000000-0000-4000-8000-000000000002';

const mocks = vi.hoisted(() => ({
    superSave: vi.fn(),
    superDelete: vi.fn(),
    runView: vi.fn(),
    createShareNotification: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => <T extends object>(target: T) => target };
});

type FieldValue = string | boolean | null | undefined;

vi.mock('@memberjunction/core', () => {
    class MockBaseEntityResult {
        Success: boolean;
        Type: string;
        Message: string;
        Error: Error | string | null = null;
        Errors: Array<Error | string> = [];
        StartedAt = new Date();
        EndedAt = new Date();
        constructor(success?: boolean, message?: string, type?: string) {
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
        RunView(params: { EntityName: string }, user?: { ID: string }) {
            return mocks.runView(params, user);
        }
    }
    return {
        BaseEntity: class {},
        BaseEntityResult: MockBaseEntityResult,
        EntityInfo: class {},
        UserInfo: class { ID = ''; Email = ''; Name = ''; },
        Metadata: class { static Provider = { ProviderType: 'Database' }; },
        RunView: MockRunView,
        ValidationErrorInfo: class { constructor(public Source: string, public Message: string) {} },
        ValidationErrorType: { Failure: 'Failure', Warning: 'Warning' },
        LogError: vi.fn(),
        EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
        WellKnownUserSource: { Instance: { GetSystemUser: vi.fn() } },
    };
});

vi.mock('../engines/dashboards', () => ({
    DashboardEngine: { Instance: { Dashboards: [], DashboardPermissions: [] } },
}));

vi.mock('../custom/Permissions/shareNotification', () => ({
    CreateShareNotificationAfterCommit: mocks.createShareNotification,
}));

vi.mock('../generated/entity_subclasses', () => {
    class MockDashboardPermissionEntity {
        ID = '90000000-0000-4000-8000-000000000001';
        DashboardID = '';
        Dashboard: string | null = 'Sales';
        UserID = '';
        SharedByUserID: string | null = null;
        CanRead = true;
        CanEdit = false;
        CanDelete = false;
        CanShare = false;
        IsSaved = false;
        OldValues: Record<string, FieldValue> = {};
        ContextCurrentUser: { ID: string } | null = null;
        ProviderToUse = { ProviderType: 'Database' };
        ResultHistory: Array<{ CompleteMessage: string }> = [];
        get LatestResult() {
            return this.ResultHistory[this.ResultHistory.length - 1] ?? null;
        }
        get ActiveUser() {
            return this.ContextCurrentUser;
        }
        GetFieldByName(name: string): { OldValue: FieldValue; Value: FieldValue } | null {
            const cur = (this as unknown as Record<string, FieldValue>)[name];
            if (cur === undefined && !(name in this.OldValues)) return null;
            return { OldValue: name in this.OldValues ? this.OldValues[name] : cur, Value: cur };
        }
        TransactionGroup: object | null = null;
        Validate(): { Success: boolean; Errors: Array<{ Source: string; Message: string }> } {
            return { Success: true, Errors: [] };
        }
        CheckPermissions(): boolean {
            return false;
        }
        async Save(): Promise<boolean> {
            return mocks.superSave();
        }
        async Delete(): Promise<boolean> {
            return mocks.superDelete();
        }
    }
    return { MJDashboardPermissionEntity: MockDashboardPermissionEntity };
});

import { EntityInfo, EntityPermissionType, UserInfo } from '@memberjunction/core';
import { MJDashboardPermissionEntityExtended } from '../custom/Permissions/MJDashboardPermissionEntityExtended';

type Share = MJDashboardPermissionEntityExtended & {
    IsSaved: boolean;
    OldValues: Record<string, FieldValue>;
    ContextCurrentUser: UserInfo | null;
};

function setGroup(s: Share, group: object | null): void {
    (s as unknown as { TransactionGroup: object | null }).TransactionGroup = group;
}

function user(id: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    return u;
}

function makeShare(callerId: string, saved = false): Share {
    const s = new MJDashboardPermissionEntityExtended(new EntityInfo()) as Share;
    s.DashboardID = UUID_DASH;
    s.UserID = UUID_GRANTEE;
    s.SharedByUserID = callerId;
    s.ContextCurrentUser = user(callerId);
    s.IsSaved = saved;
    if (saved) s.OldValues = { DashboardID: UUID_DASH, UserID: UUID_GRANTEE, SharedByUserID: callerId };
    return s;
}

/** Dashboard owned by UUID_OWNER; UUID_CALLER holds a Read+Share row; nobody else has rights. */
function seedRights(): void {
    mocks.runView.mockImplementation(async (params: { EntityName: string }, u?: { ID: string }) => {
        if (params.EntityName === 'MJ: Dashboards') {
            return { Success: true, Results: [{ ID: UUID_DASH, UserID: UUID_OWNER }] };
        }
        if (params.EntityName === 'MJ: Dashboard Permissions' && u?.ID === UUID_CALLER) {
            return { Success: true, Results: [{ ID: 'p1', CanRead: true, CanEdit: false, CanDelete: false, CanShare: true }] };
        }
        return { Success: true, Results: [] };
    });
}

describe('MJDashboardPermissionEntityExtended — share authorization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.superSave.mockResolvedValue(true);
        mocks.superDelete.mockResolvedValue(true);
        mocks.createShareNotification.mockResolvedValue(undefined);
        seedRights();
    });

    it('lets the owner create a share and blocks an outsider', async () => {
        await expect(makeShare(UUID_OWNER).Save()).resolves.toBe(true);
        mocks.superSave.mockClear();
        const outsider = makeShare(UUID_OTHER);
        await expect(outsider.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses a new share whose grantor is not the caller', async () => {
        const s = makeShare(UUID_CALLER);
        s.SharedByUserID = UUID_OWNER;
        await expect(s.Save()).resolves.toBe(false);
        expect(s.LatestResult?.CompleteMessage).toContain('SharedByUserID must match');
    });

    it('caps a grant at the caller’s own rights, on create and on update', async () => {
        const create = makeShare(UUID_CALLER);
        create.CanEdit = true;
        await expect(create.Save()).resolves.toBe(false);
        expect(create.LatestResult?.CompleteMessage).toContain('exceed the caller');

        const update = makeShare(UUID_CALLER, true);
        update.CanDelete = true;
        await expect(update.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('gates updates by a caller without Share rights', async () => {
        const s = makeShare(UUID_OTHER, true);
        s.CanShare = true;
        await expect(s.Save()).resolves.toBe(false);
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('refuses re-pointing an existing share at another dashboard, grantee or grantor', async () => {
        for (const [field, value] of [['DashboardID', UUID_OTHER_DASH], ['UserID', UUID_OTHER], ['SharedByUserID', UUID_OTHER]] as const) {
            const s = makeShare(UUID_OWNER, true);
            (s as unknown as Record<string, string>)[field] = value;
            await expect(s.Save()).resolves.toBe(false);
            expect(s.LatestResult?.CompleteMessage).toContain(`Cannot reassign ${field}`);
        }
        expect(mocks.superSave).not.toHaveBeenCalled();
    });

    it('CheckPermissions trusts the stored grantor, not an edited one', () => {
        const s = makeShare(UUID_OTHER, true);
        s.OldValues = { DashboardID: UUID_DASH, UserID: UUID_GRANTEE, SharedByUserID: UUID_OWNER };
        s.SharedByUserID = UUID_OTHER;
        expect(s.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
        expect(s.CheckPermissions(EntityPermissionType.Delete, false)).toBe(false);
    });

    it('CheckPermissions lets a grantee delete (not update) their own share, keyed on the stored UserID', () => {
        const own = makeShare(UUID_GRANTEE, true);
        own.OldValues = { DashboardID: UUID_DASH, UserID: UUID_GRANTEE, SharedByUserID: UUID_OWNER };
        expect(own.CheckPermissions(EntityPermissionType.Delete, false)).toBe(true);
        expect(own.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);

        const tampered = makeShare(UUID_OTHER, true);
        tampered.OldValues = { DashboardID: UUID_DASH, UserID: UUID_GRANTEE, SharedByUserID: UUID_OWNER };
        tampered.UserID = UUID_OTHER;
        expect(tampered.CheckPermissions(EntityPermissionType.Delete, false)).toBe(false);
        expect(tampered.CheckPermissions(EntityPermissionType.Update, false)).toBe(false);
    });

    it('lets a grantee leave, lets a Share holder revoke, and blocks anyone else', async () => {
        const leave = makeShare(UUID_GRANTEE, true);
        leave.OldValues = { DashboardID: UUID_DASH, UserID: UUID_GRANTEE, SharedByUserID: UUID_OWNER };
        await expect(leave.Delete()).resolves.toBe(true);

        const revoke = makeShare(UUID_CALLER, true);
        await expect(revoke.Delete()).resolves.toBe(true);

        mocks.superDelete.mockClear();
        const outsider = makeShare(UUID_OTHER, true);
        outsider.OldValues = { DashboardID: UUID_DASH, UserID: UUID_GRANTEE, SharedByUserID: UUID_OWNER };
        await expect(outsider.Delete()).resolves.toBe(false);
        expect(mocks.superDelete).not.toHaveBeenCalled();
    });

    it('inside a transaction group, refuses share fields changed after Save() authorized them', async () => {
        const s = makeShare(UUID_OWNER);
        setGroup(s, {});
        await expect(s.Save()).resolves.toBe(true);
        expect(s.Validate().Success).toBe(true);

        s.UserID = UUID_OTHER;
        s.CanShare = true;
        const result = s.Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors.map((e) => e.Source).sort()).toEqual(['CanShare', 'UserID']);

        setGroup(s, null);
        expect(s.Validate().Success).toBe(false);
    });

    it('a save outside a transaction group records nothing to re-check', async () => {
        const s = makeShare(UUID_OWNER);
        await expect(s.Save()).resolves.toBe(true);
        s.CanEdit = true;
        expect(s.Validate().Success).toBe(true);
    });

    it('opts into re-validation after transaction-variable substitution', () => {
        expect(makeShare(UUID_OWNER).EnforceSyncValidateOnTransactionVariable).toBe(true);
    });
});
