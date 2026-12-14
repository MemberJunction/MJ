/**
 * Tests for the ListSharing service. Same mocking strategy as
 * `ListOperations.io.test.ts`: stub `@memberjunction/core` and
 * `@memberjunction/core-entities` so we can exercise the sharing flows
 * without a real database.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunViewImpl = vi.fn();
const mockGetEntityObject = vi.fn();
const mockGetSystemUser = vi.fn();
const mockEntities: Array<{ ID: string; Name: string }> = [];
const mockCreateShareNotification = vi.fn();

// Stand-in UUIDs for the rows the sharing surface looks up by name. The
// production seed UUIDs aren't relevant here — we just need the
// `ResourceTypeEngine.ByName` / `AuditLogTypeEngine.ByName` mocks below to
// return stable values the assertions can compare against.
const TEST_LIST_RESOURCE_TYPE_ID = '11111111-1111-1111-1111-111111111111';
const TEST_AUDIT_LOG_TYPE_IDS: Record<string, string> = {
  'List Shared':              '22222222-2222-2222-2222-222222222221',
  'List Unshared':            '22222222-2222-2222-2222-222222222222',
  'List Invitation Sent':     '22222222-2222-2222-2222-222222222223',
  'List Invitation Accepted': '22222222-2222-2222-2222-222222222224',
  'List Invitation Revoked':  '22222222-2222-2222-2222-222222222225',
};

type MockFieldValue = string | number | boolean | Date | null | undefined;

interface MockShareNotificationArg {
  Provider?: object;
  ContextUser?: object;
  GrantorUserID?: string;
  GranteeUserID?: string;
  ResourceTypeLabel?: string;
  ResourceTypeName?: string;
  ResourceName?: string | null;
  ResourceRecordID?: string;
  PermissionLevel?: string;
  ActionsSummary?: string;
  ExtraConfiguration?: Record<string, MockFieldValue>;
}

interface MockRunViewParams {
  EntityName?: string;
  ExtraFilter?: string;
  Fields?: string[];
  ResultType?: string;
}

interface MockUser {
  ID: string;
  Name?: string | null;
  Email?: string | null;
  Type?: string | null;
  UserRoles?: Array<{ RoleID?: string; Role?: string }>;
}

vi.mock('@memberjunction/core', () => {
  class CompositeKey {
    KeyValuePairs: Array<{ FieldName: string; Value: MockFieldValue }> = [];
    ToConcatenatedString() {
      return this.KeyValuePairs.map((kv) => `${kv.FieldName}|${kv.Value}`).join('||');
    }
  }
  class UserRoleInfo {
    UserID: string | null = null;
    RoleID: string | null = null;
    Role: string | null = null;
    constructor(initData?: Record<string, unknown>) {
      if (initData) {
        Object.assign(this, initData);
      }
    }
  }
  class UserInfo {
    ID: string = '';
    Name: string | null = null;
    Email: string | null = null;
    Type: string | null = null;
    UserRoles: UserRoleInfo[] = [];
    constructor(_md?: unknown, initData?: Record<string, unknown>) {
      if (initData) {
        const { UserRoles, ...rest } = initData;
        Object.assign(this, rest);
        if (Array.isArray(UserRoles)) {
          this.UserRoles = UserRoles as UserRoleInfo[];
        }
      }
    }
  }
  class RunView {
    constructor(_p?: object) {}
    static FromMetadataProvider() {
      return new RunView();
    }
    static async GetEntityNameFromRunViewParams() {
      return 'Contacts';
    }
    RunView(params: MockRunViewParams, contextUser?: MockUser) {
      return mockRunViewImpl(params, contextUser);
    }
  }
  class Metadata {
    static Provider = { ProviderType: 'Database' };
    get Entities() {
      return mockEntities;
    }
    EntityByName(name: string) {
      return mockEntities.find((e) => e.Name === name);
    }
    EntityByID(id: string) {
      return mockEntities.find((e) => e.ID === id);
    }
    GetEntityObject(entityName: string, contextUser?: MockUser) {
      return mockGetEntityObject(entityName, contextUser);
    }
  }
  const WellKnownUserSource = {
    Instance: {
      GetSystemUser: (provider: unknown) => mockGetSystemUser(provider),
    },
  };
  return {
    CompositeKey,
    Metadata,
    RunView,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    LogError: () => {},
    LogStatus: () => {},
  };
});

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return actual;
});

const mockConsumeEntityShareNotificationDispatched = vi.fn().mockReturnValue(false);

vi.mock('@memberjunction/core-entities', () => ({
  MJAuditLogEntity: class {},
  MJListEntity: class {},
  MJListInvitationEntity: class {},
  MJResourcePermissionEntity: class {},
  MJUserEntity: class {},
  ConsumeEntityShareNotificationDispatched: (entity: object) => mockConsumeEntityShareNotificationDispatched(entity),
  CreateShareNotification: (input: MockShareNotificationArg) => mockCreateShareNotification(input),
  // ListSharing resolves resource-type / audit-log-type IDs by name through
  // these singleton engines. The mocks return test stand-in IDs so
  // assertions compare against deterministic values without pulling in the
  // real BaseEngine machinery.
  ResourceTypeEngine: {
    Instance: {
      Config: async () => {},
      ByName: (name: string) =>
        name === 'Lists' ? { ID: TEST_LIST_RESOURCE_TYPE_ID, Name: 'Lists' } : undefined,
    },
  },
  AuditLogTypeEngine: {
    Instance: {
      Config: async () => {},
      ByName: (name: string) =>
        TEST_AUDIT_LOG_TYPE_IDS[name] ? { ID: TEST_AUDIT_LOG_TYPE_IDS[name], Name: name } : undefined,
    },
  },
}));

import { ListSharing } from '../ListSharing';

const CTX_USER = { ID: 'user-grantor', Name: 'Grantor', Email: 'grantor@x', UserRoles: [] };
const LIST_ENTITY = { ID: 'list-entity-id', Name: 'MJ: Lists' };

interface MockPermissionState {
  ID: string;
  ResourceTypeID: string;
  ResourceRecordID: string;
  Type: string;
  UserID: string | null;
  RoleID: string | null;
  PermissionLevel: string | null;
  Status: string;
  SharedByUserID: string | null;
  __mj_CreatedAt: Date;
}

function makeMockPermission(overrides: Partial<MockPermissionState> = {}) {
  const state: MockPermissionState = {
    ID: 'perm-new',
    ResourceTypeID: '',
    ResourceRecordID: '',
    Type: '',
    UserID: null,
    RoleID: null,
    PermissionLevel: null,
    Status: 'Requested',
    SharedByUserID: null,
    __mj_CreatedAt: new Date(),
    ...overrides,
  };
  return {
    NewRecord: vi.fn(),
    Load: vi.fn().mockResolvedValue(true),
    Save: vi.fn().mockResolvedValue(true),
    LatestResult: { CompleteMessage: '' },
    get ID() { return state.ID; },
    get ResourceTypeID() { return state.ResourceTypeID; },
    set ResourceTypeID(v: string) { state.ResourceTypeID = v; },
    get ResourceRecordID() { return state.ResourceRecordID; },
    set ResourceRecordID(v: string) { state.ResourceRecordID = v; },
    get Type() { return state.Type; },
    set Type(v: string) { state.Type = v; },
    get UserID() { return state.UserID; },
    set UserID(v: string | null) { state.UserID = v; },
    get RoleID() { return state.RoleID; },
    set RoleID(v: string | null) { state.RoleID = v; },
    get PermissionLevel() { return state.PermissionLevel; },
    set PermissionLevel(v: string | null) { state.PermissionLevel = v; },
    get Status() { return state.Status; },
    set Status(v: string) { state.Status = v; },
    get SharedByUserID() { return state.SharedByUserID; },
    set SharedByUserID(v: string | null) { state.SharedByUserID = v; },
    get __mj_CreatedAt() { return state.__mj_CreatedAt; },
    _state: state,
  };
}

interface MockInvitationState {
  ID: string;
  ListID: string;
  Email: string;
  Role: string;
  Token: string;
  ExpiresAt: Date;
  CreatedByUserID: string;
  Status: string;
}

function makeMockInvitation(overrides: Partial<MockInvitationState> = {}) {
  const state: MockInvitationState = {
    ID: 'inv-new',
    ListID: '',
    Email: '',
    Role: 'Viewer',
    Token: '',
    ExpiresAt: new Date(Date.now() + 86400000),
    CreatedByUserID: '',
    Status: 'Pending',
    ...overrides,
  };
  return {
    NewRecord: vi.fn(),
    Load: vi.fn().mockResolvedValue(true),
    Save: vi.fn().mockResolvedValue(true),
    LatestResult: { CompleteMessage: '' },
    get ID() { return state.ID; },
    get ListID() { return state.ListID; },
    set ListID(v: string) { state.ListID = v; },
    get Email() { return state.Email; },
    set Email(v: string) { state.Email = v; },
    get Role() { return state.Role; },
    set Role(v: string) { state.Role = v; },
    get Token() { return state.Token; },
    set Token(v: string) { state.Token = v; },
    get ExpiresAt() { return state.ExpiresAt; },
    set ExpiresAt(v: Date) { state.ExpiresAt = v; },
    get CreatedByUserID() { return state.CreatedByUserID; },
    set CreatedByUserID(v: string) { state.CreatedByUserID = v; },
    get Status() { return state.Status; },
    set Status(v: string) { state.Status = v; },
    _state: state,
  };
}

function makeMockAuditLog() {
  return {
    NewRecord: vi.fn(),
    Save: vi.fn().mockResolvedValue(true),
    LatestResult: { CompleteMessage: '' },
    UserID: '',
    AuditLogTypeID: '',
    Status: '',
    Description: '',
    Details: '',
    EntityID: '',
    RecordID: '',
  };
}

describe('ListSharing', () => {
  beforeEach(() => {
    mockRunViewImpl.mockReset();
    mockGetEntityObject.mockReset();
    mockGetSystemUser.mockReset();
    mockGetSystemUser.mockResolvedValue(null);
    mockEntities.length = 0;
    mockEntities.push(LIST_ENTITY);
    mockCreateShareNotification.mockReset();
    mockCreateShareNotification.mockResolvedValue(true);
    mockConsumeEntityShareNotificationDispatched.mockReset();
    mockConsumeEntityShareNotificationDispatched.mockReturnValue(false);
  });

  describe('Share', () => {
    it('creates a new user permission and emits audit log + notification', async () => {
      const auditLog = makeMockAuditLog();
      const list = { Load: vi.fn().mockResolvedValue(true), Name: 'VIPs' };
      const permission = makeMockPermission();
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Lists') return list;
        if (entityName === 'MJ: Resource Permissions') return permission;
        throw new Error(`unexpected ${entityName}`);
      });
      // No existing permission found.
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [], RowCount: 0 });

      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Share({
        ListID: 'list-1',
        Target: { kind: 'user', userId: 'recipient-user' },
        PermissionLevel: 'Edit',
      });

      expect(result.Success).toBe(true);
      expect(result.ResultCode).toBe('SUCCESS');
      expect(permission._state.ResourceTypeID).toBe(TEST_LIST_RESOURCE_TYPE_ID);
      expect(permission._state.ResourceRecordID).toBe('list-1');
      expect(permission._state.Type).toBe('User');
      expect(permission._state.UserID).toBe('recipient-user');
      expect(permission._state.PermissionLevel).toBe('Edit');
      expect(permission._state.Status).toBe('Approved');
      expect(auditLog.AuditLogTypeID).toBe(TEST_AUDIT_LOG_TYPE_IDS['List Shared']);
      expect(mockCreateShareNotification).toHaveBeenCalledTimes(1);
      expect(mockCreateShareNotification.mock.calls[0][0]).toMatchObject({
        GrantorUserID: CTX_USER.ID,
        GranteeUserID: 'recipient-user',
        ResourceTypeName: 'Lists',
        PermissionLevel: 'Edit',
      });
    });

    it('skips duplicate dispatch when MJResourcePermissionEntityExtended.Save already emitted the notification', async () => {
      const auditLog = makeMockAuditLog();
      const permission = makeMockPermission();
      mockConsumeEntityShareNotificationDispatched.mockReturnValueOnce(true);
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Resource Permissions') return permission;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [], RowCount: 0 });

      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Share({
        ListID: 'list-1',
        Target: { kind: 'user', userId: 'recipient-user' },
        PermissionLevel: 'View',
      });

      expect(result.Success).toBe(true);
      expect(mockCreateShareNotification).not.toHaveBeenCalled();
    });

    it('reuses an existing permission row (idempotent)', async () => {
      const auditLog = makeMockAuditLog();
      const existingPermission = makeMockPermission({
        ID: 'perm-existing',
        ResourceTypeID: TEST_LIST_RESOURCE_TYPE_ID,
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: 'recipient',
        PermissionLevel: 'View',
        Status: 'Approved',
      });
      const list = { Load: vi.fn().mockResolvedValue(true), Name: 'L' };
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Lists') return list;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockResolvedValue({
        Success: true,
        Results: [existingPermission],
        RowCount: 1,
      });

      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Share({
        ListID: 'list-1',
        Target: { kind: 'user', userId: 'recipient' },
        PermissionLevel: 'Edit',
      });
      expect(result.Success).toBe(true);
      expect(result.PermissionID).toBe('perm-existing');
      // Level was promoted from View to Edit, no new permission row was created.
      expect(existingPermission._state.PermissionLevel).toBe('Edit');
    });

    it('creates a Role-type share when target is a role', async () => {
      const auditLog = makeMockAuditLog();
      const permission = makeMockPermission();
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Resource Permissions') return permission;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [], RowCount: 0 });

      const sharing = new ListSharing(CTX_USER as never);
      await sharing.Share({
        ListID: 'list-1',
        Target: { kind: 'role', roleId: 'role-x' },
        PermissionLevel: 'View',
      });
      expect(permission._state.Type).toBe('Role');
      expect(permission._state.RoleID).toBe('role-x');
      // Role shares do NOT fire a per-user notification (role fan-out is a separate job).
      expect(mockCreateShareNotification).not.toHaveBeenCalled();
    });

    it('does not dispatch notification when sharing with self', async () => {
      const auditLog = makeMockAuditLog();
      const permission = makeMockPermission();
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Resource Permissions') return permission;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [] });

      const sharing = new ListSharing(CTX_USER as never);
      await sharing.Share({
        ListID: 'list-1',
        Target: { kind: 'user', userId: CTX_USER.ID },
        PermissionLevel: 'Owner',
      });
      expect(mockCreateShareNotification).not.toHaveBeenCalled();
    });
  });

  describe('Unshare', () => {
    it('sets permission Status to Revoked', async () => {
      const auditLog = makeMockAuditLog();
      const permission = makeMockPermission({
        ID: 'perm-1',
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: 'recipient',
        Status: 'Approved',
      });
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Resource Permissions') return permission;
        throw new Error(`unexpected ${entityName}`);
      });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Unshare('perm-1');
      expect(result.Success).toBe(true);
      expect(permission._state.Status).toBe('Revoked');
      expect(auditLog.AuditLogTypeID).toBe(TEST_AUDIT_LOG_TYPE_IDS['List Unshared']);
    });

    it('returns PERMISSION_NOT_FOUND when load fails', async () => {
      mockGetEntityObject.mockResolvedValue({
        Load: vi.fn().mockResolvedValue(false),
        LatestResult: { CompleteMessage: '' },
      });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Unshare('missing');
      expect(result.ResultCode).toBe('PERMISSION_NOT_FOUND');
    });
  });

  describe('Invite', () => {
    it('creates a pending invitation with a token + expiry', async () => {
      const auditLog = makeMockAuditLog();
      const invitation = makeMockInvitation();
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: List Invitations') return invitation;
        throw new Error(`unexpected ${entityName}`);
      });

      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Invite({
        ListID: 'list-1',
        Email: 'alice@example.com',
        Role: 'Editor',
      });
      expect(result.Success).toBe(true);
      expect(result.Token).toBeDefined();
      expect(result.Token?.length).toBeGreaterThan(20);
      expect(result.ExpiresAt).toBeInstanceOf(Date);
      expect(invitation._state.ListID).toBe('list-1');
      expect(invitation._state.Email).toBe('alice@example.com');
      expect(invitation._state.Role).toBe('Editor');
      expect(invitation._state.Status).toBe('Pending');
      expect(auditLog.AuditLogTypeID).toBe(TEST_AUDIT_LOG_TYPE_IDS['List Invitation Sent']);
    });

    it('rejects when Email is invalid', async () => {
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.Invite({
        ListID: 'list-1',
        Email: 'not-an-email',
        Role: 'Viewer',
      });
      expect(result.Success).toBe(false);
      expect(result.ResultCode).toBe('INVALID_PARAMETER');
    });

    it('respects custom TTL', async () => {
      const auditLog = makeMockAuditLog();
      const invitation = makeMockInvitation();
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: List Invitations') return invitation;
        throw new Error(`unexpected ${entityName}`);
      });
      const sharing = new ListSharing(CTX_USER as never);
      const before = Date.now();
      const result = await sharing.Invite({
        ListID: 'list-1',
        Email: 'x@y.com',
        Role: 'Viewer',
        TtlMs: 60 * 1000, // 1 minute
      });
      const expiresAt = (result.ExpiresAt as Date).getTime();
      expect(expiresAt - before).toBeGreaterThanOrEqual(60 * 1000 - 100);
      expect(expiresAt - before).toBeLessThanOrEqual(60 * 1000 + 5000);
    });
  });

  describe('AcceptInvitation', () => {
    it('promotes pending invitation into a permission and marks accepted', async () => {
      const auditLog = makeMockAuditLog();
      const permission = makeMockPermission();
      const invitation = makeMockInvitation({
        ID: 'inv-1',
        ListID: 'list-1',
        Email: 'grantor@x',
        Role: 'Editor',
        Status: 'Pending',
        ExpiresAt: new Date(Date.now() + 60_000),
      });
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Resource Permissions') return permission;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockImplementation(async (params: { EntityName?: string }) => {
        if (params.EntityName === 'MJ: List Invitations') {
          return { Success: true, Results: [invitation], RowCount: 1 };
        }
        // For Share's existence check
        return { Success: true, Results: [], RowCount: 0 };
      });

      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.AcceptInvitation('some-token');
      expect(result.Success).toBe(true);
      expect(result.ListID).toBe('list-1');
      expect(invitation._state.Status).toBe('Accepted');
      expect(permission._state.PermissionLevel).toBe('Edit');
    });

    it('returns INVITATION_NOT_FOUND on unknown token', async () => {
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [], RowCount: 0 });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.AcceptInvitation('bogus');
      expect(result.ResultCode).toBe('INVITATION_NOT_FOUND');
    });

    it('returns INVITATION_EXPIRED for past-due invitations and marks expired', async () => {
      const invitation = makeMockInvitation({
        Email: 'grantor@x',
        ExpiresAt: new Date(Date.now() - 60_000),
        Status: 'Pending',
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [invitation] });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.AcceptInvitation('t');
      expect(result.ResultCode).toBe('INVITATION_EXPIRED');
      expect(invitation._state.Status).toBe('Expired');
    });

    it('returns INVITATION_ALREADY_USED on accepted invitation', async () => {
      const invitation = makeMockInvitation({
        Email: 'grantor@x',
        Status: 'Accepted',
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [invitation] });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.AcceptInvitation('t');
      expect(result.ResultCode).toBe('INVITATION_ALREADY_USED');
    });

    it('returns INVITATION_REVOKED on revoked invitation', async () => {
      const invitation = makeMockInvitation({
        Email: 'grantor@x',
        Status: 'Revoked',
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [invitation] });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.AcceptInvitation('t');
      expect(result.ResultCode).toBe('INVITATION_REVOKED');
    });

    it('refuses when invitation email does not match caller', async () => {
      const invitation = makeMockInvitation({
        Email: 'someone-else@x',
        Status: 'Pending',
        ExpiresAt: new Date(Date.now() + 60_000),
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [invitation] });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.AcceptInvitation('t');
      expect(result.ResultCode).toBe('EMAIL_RECIPIENT_NOT_FOUND');
    });

    it('upgrades an existing permission row as the inviter so the resource-permission owner gate allows the save', async () => {
      const ownerId = '10000000-0000-4000-8000-000000000010';
      const invitee: MockUser = {
        ID: '10000000-0000-4000-8000-000000000020',
        Name: 'Invitee User',
        Email: 'invitee@example.com',
        Type: 'User',
        UserRoles: [],
      };
      const auditLog = makeMockAuditLog();
      const existingPermission = makeMockPermission({
        ID: 'perm-existing-1',
        ResourceTypeID: TEST_LIST_RESOURCE_TYPE_ID,
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: invitee.ID,
        PermissionLevel: 'View',
        Status: 'Approved',
        SharedByUserID: ownerId,
      });
      let permissionSaveContextUser: MockUser | undefined;
      existingPermission.Save.mockImplementation(async () => {
        const isListOwner = permissionSaveContextUser?.ID === ownerId;
        const isOwnerType = permissionSaveContextUser?.Type?.toLowerCase() === 'owner';
        if (!isListOwner && !isOwnerType) {
          existingPermission.LatestResult = { CompleteMessage: 'Only the owner can share this resource.' };
          return false;
        }
        return true;
      });
      const invitation = makeMockInvitation({
        ID: 'inv-upgrade-1',
        ListID: 'list-1',
        Email: 'invitee@example.com',
        Role: 'Editor',
        Status: 'Pending',
        CreatedByUserID: ownerId,
        ExpiresAt: new Date(Date.now() + 60_000),
      });

      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockImplementation(async (params: MockRunViewParams, contextUser?: MockUser) => {
        if (params.EntityName === 'MJ: List Invitations') {
          return { Success: true, Results: [invitation], RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Users') {
          return {
            Success: true,
            Results: [{ ID: ownerId, Name: 'List Owner', Email: 'owner@example.com', Type: 'User' }],
            RowCount: 1,
          };
        }
        if (params.EntityName === 'MJ: User Roles') {
          return {
            Success: true,
            Results: [{ UserID: ownerId, RoleID: 'role-ui', Role: 'UI' }],
            RowCount: 1,
          };
        }
        if (params.EntityName === 'MJ: Resource Permissions') {
          permissionSaveContextUser = contextUser;
          return { Success: true, Results: [existingPermission], RowCount: 1 };
        }
        return { Success: true, Results: [], RowCount: 0 };
      });

      const sharing = new ListSharing(invitee as never);
      const result = await sharing.AcceptInvitation('upgrade-token');

      expect(result.Success).toBe(true);
      expect(result.PermissionID).toBe('perm-existing-1');
      expect(permissionSaveContextUser?.ID).toBe(ownerId);
      expect(existingPermission._state.PermissionLevel).toBe('Edit');
      expect(existingPermission._state.Status).toBe('Approved');
      expect(invitation._state.Status).toBe('Accepted');
      expect(mockCreateShareNotification).not.toHaveBeenCalled();
    });

    it('creates a new permission row as the inviter with SharedByUserID set to the inviter', async () => {
      const ownerId = '10000000-0000-4000-8000-000000000010';
      const invitee: MockUser = {
        ID: '10000000-0000-4000-8000-000000000020',
        Name: 'Invitee User',
        Email: 'invitee@example.com',
        Type: 'User',
        UserRoles: [],
      };
      const auditLog = makeMockAuditLog();
      const newPermission = makeMockPermission();
      let createContextUser: MockUser | undefined;
      newPermission.Save.mockImplementation(async () => {
        if (createContextUser?.ID !== ownerId) {
          newPermission.LatestResult = { CompleteMessage: 'Only the owner can share this resource.' };
          return false;
        }
        return true;
      });
      const invitation = makeMockInvitation({
        ID: 'inv-create-1',
        ListID: 'list-1',
        Email: 'invitee@example.com',
        Role: 'Viewer',
        Status: 'Pending',
        CreatedByUserID: ownerId,
        ExpiresAt: new Date(Date.now() + 60_000),
      });

      mockGetEntityObject.mockImplementation(async (entityName: string, contextUser?: MockUser) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: Resource Permissions') {
          createContextUser = contextUser;
          return newPermission;
        }
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockImplementation(async (params: MockRunViewParams) => {
        if (params.EntityName === 'MJ: List Invitations') {
          return { Success: true, Results: [invitation], RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Users') {
          return {
            Success: true,
            Results: [{ ID: ownerId, Name: 'List Owner', Email: 'owner@example.com', Type: 'User' }],
            RowCount: 1,
          };
        }
        if (params.EntityName === 'MJ: User Roles') {
          return {
            Success: true,
            Results: [{ UserID: ownerId, RoleID: 'role-ui', Role: 'UI' }],
            RowCount: 1,
          };
        }
        return { Success: true, Results: [], RowCount: 0 };
      });

      const sharing = new ListSharing(invitee as never);
      const result = await sharing.AcceptInvitation('create-token');

      expect(result.Success).toBe(true);
      expect(createContextUser?.ID).toBe(ownerId);
      expect(newPermission._state.SharedByUserID).toBe(ownerId);
      expect(newPermission._state.UserID).toBe(invitee.ID);
      expect(newPermission._state.PermissionLevel).toBe('View');
      expect(invitation._state.Status).toBe('Accepted');
      expect(mockCreateShareNotification).not.toHaveBeenCalled();
    });

    it('falls back to the system user when updating an existing permission row if the inviter record cannot be loaded', async () => {
      const ownerId = '10000000-0000-4000-8000-000000000010';
      const systemUser: MockUser = {
        ID: '10000000-0000-4000-8000-000000000099',
        Name: 'System',
        Email: 'system@example.com',
        Type: 'Owner',
        UserRoles: [],
      };
      const invitee: MockUser = {
        ID: '10000000-0000-4000-8000-000000000020',
        Name: 'Invitee User',
        Email: 'invitee@example.com',
        Type: 'User',
        UserRoles: [],
      };
      const auditLog = makeMockAuditLog();
      const existingPermission = makeMockPermission({
        ID: 'perm-existing-2',
        ResourceTypeID: TEST_LIST_RESOURCE_TYPE_ID,
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: invitee.ID,
        PermissionLevel: 'View',
        Status: 'Revoked',
      });
      let permissionSaveContextUser: MockUser | undefined;
      existingPermission.Save.mockImplementation(async () => {
        if (permissionSaveContextUser?.Type?.toLowerCase() !== 'owner') {
          existingPermission.LatestResult = { CompleteMessage: 'Only the owner can share this resource.' };
          return false;
        }
        return true;
      });
      const invitation = makeMockInvitation({
        ID: 'inv-fallback-1',
        ListID: 'list-1',
        Email: 'invitee@example.com',
        Role: 'Editor',
        Status: 'Pending',
        CreatedByUserID: ownerId,
        ExpiresAt: new Date(Date.now() + 60_000),
      });

      mockGetSystemUser.mockResolvedValue(systemUser);
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockImplementation(async (params: MockRunViewParams, contextUser?: MockUser) => {
        if (params.EntityName === 'MJ: List Invitations') {
          return { Success: true, Results: [invitation], RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Resource Permissions') {
          permissionSaveContextUser = contextUser;
          return { Success: true, Results: [existingPermission], RowCount: 1 };
        }
        return { Success: true, Results: [], RowCount: 0 };
      });

      const sharing = new ListSharing(invitee as never);
      const result = await sharing.AcceptInvitation('fallback-token');

      expect(result.Success).toBe(true);
      expect(permissionSaveContextUser?.ID).toBe(systemUser.ID);
      expect(existingPermission._state.PermissionLevel).toBe('Edit');
      expect(existingPermission._state.Status).toBe('Approved');
      expect(invitation._state.Status).toBe('Accepted');
    });

    it('keeps a higher existing Approved permission level instead of downgrading when accepting a lower-role invitation', async () => {
      const ownerId = '10000000-0000-4000-8000-000000000010';
      const invitee: MockUser = {
        ID: '10000000-0000-4000-8000-000000000020',
        Name: 'Invitee User',
        Email: 'invitee@example.com',
        Type: 'User',
        UserRoles: [],
      };
      const auditLog = makeMockAuditLog();
      const existingPermission = makeMockPermission({
        ID: 'perm-existing-edit',
        ResourceTypeID: TEST_LIST_RESOURCE_TYPE_ID,
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: invitee.ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      });
      const invitation = makeMockInvitation({
        ID: 'inv-lower-1',
        ListID: 'list-1',
        Email: 'invitee@example.com',
        Role: 'Viewer',
        Status: 'Pending',
        CreatedByUserID: ownerId,
        ExpiresAt: new Date(Date.now() + 60_000),
      });

      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        throw new Error(`unexpected ${entityName}`);
      });
      mockRunViewImpl.mockImplementation(async (params: MockRunViewParams) => {
        if (params.EntityName === 'MJ: List Invitations') {
          return { Success: true, Results: [invitation], RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Users') {
          return {
            Success: true,
            Results: [{ ID: ownerId, Name: 'List Owner', Email: 'owner@example.com', Type: 'User' }],
            RowCount: 1,
          };
        }
        if (params.EntityName === 'MJ: User Roles') {
          return { Success: true, Results: [{ UserID: ownerId, RoleID: 'role-ui', Role: 'UI' }], RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Resource Permissions') {
          return { Success: true, Results: [existingPermission], RowCount: 1 };
        }
        return { Success: true, Results: [], RowCount: 0 };
      });

      const sharing = new ListSharing(invitee as never);
      const result = await sharing.AcceptInvitation('lower-role-token');

      expect(result.Success).toBe(true);
      expect(existingPermission._state.PermissionLevel).toBe('Edit');
      expect(existingPermission._state.Status).toBe('Approved');
      expect(invitation._state.Status).toBe('Accepted');
    });
  });

  describe('RevokeInvitation', () => {
    it('marks the invitation Revoked', async () => {
      const auditLog = makeMockAuditLog();
      const invitation = makeMockInvitation({ ID: 'inv-1', ListID: 'list-1', Status: 'Pending' });
      mockGetEntityObject.mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Audit Logs') return auditLog;
        if (entityName === 'MJ: List Invitations') return invitation;
        throw new Error(`unexpected ${entityName}`);
      });
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.RevokeInvitation('inv-1');
      expect(result.Success).toBe(true);
      expect(invitation._state.Status).toBe('Revoked');
    });

    it('refuses to revoke an already-accepted invitation', async () => {
      const invitation = makeMockInvitation({ Status: 'Accepted' });
      mockGetEntityObject.mockResolvedValue(invitation);
      const sharing = new ListSharing(CTX_USER as never);
      const result = await sharing.RevokeInvitation('inv-1');
      expect(result.Success).toBe(false);
      expect(result.ResultCode).toBe('INVITATION_ALREADY_USED');
    });
  });

  describe('GetSharesForList / GetListsSharedWithUser', () => {
    it('GetSharesForList returns a typed summary array', async () => {
      const perm1 = makeMockPermission({
        ID: 'p1',
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: 'u1',
        PermissionLevel: 'Edit',
        Status: 'Approved',
        SharedByUserID: CTX_USER.ID,
      });
      mockRunViewImpl.mockResolvedValue({ Success: true, Results: [perm1] });
      const sharing = new ListSharing(CTX_USER as never);
      const shares = await sharing.GetSharesForList('list-1');
      expect(shares).toHaveLength(1);
      expect(shares[0]).toMatchObject({
        PermissionID: 'p1',
        ListID: 'list-1',
        Target: { kind: 'user', userId: 'u1' },
        PermissionLevel: 'Edit',
        Status: 'Approved',
      });
    });

    it('GetListsSharedWithUser joins list names via a single RunView', async () => {
      const perm1 = makeMockPermission({
        ID: 'p1',
        ResourceRecordID: 'list-1',
        Type: 'User',
        UserID: CTX_USER.ID,
        PermissionLevel: 'View',
        Status: 'Approved',
      });
      mockRunViewImpl.mockImplementation(async (params: { EntityName?: string }) => {
        if (params.EntityName === 'MJ: Resource Permissions') {
          return { Success: true, Results: [perm1] };
        }
        if (params.EntityName === 'MJ: Lists') {
          return { Success: true, Results: [{ ID: 'list-1', Name: 'My List' }] };
        }
        return { Success: true, Results: [] };
      });
      const sharing = new ListSharing(CTX_USER as never);
      const summaries = await sharing.GetListsSharedWithUser();
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({
        ListID: 'list-1',
        ListName: 'My List',
        PermissionLevel: 'View',
      });
    });

    it('GetListsSharedWithUser matches list names across mixed-case UUIDs', async () => {
      const listIdUpper = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
      const perm1 = makeMockPermission({
        ID: 'p-case',
        ResourceRecordID: listIdUpper.toLowerCase(),
        Type: 'User',
        UserID: CTX_USER.ID,
        PermissionLevel: 'Edit',
        Status: 'Approved',
      });
      mockRunViewImpl.mockImplementation(async (params: { EntityName?: string }) => {
        if (params.EntityName === 'MJ: Resource Permissions') {
          return { Success: true, Results: [perm1] };
        }
        if (params.EntityName === 'MJ: Lists') {
          return { Success: true, Results: [{ ID: listIdUpper, Name: 'Case Matched List' }] };
        }
        return { Success: true, Results: [] };
      });
      const sharing = new ListSharing(CTX_USER as never);
      const summaries = await sharing.GetListsSharedWithUser();
      expect(summaries).toHaveLength(1);
      expect(summaries[0].ListName).toBe('Case Matched List');
    });
  });
});
