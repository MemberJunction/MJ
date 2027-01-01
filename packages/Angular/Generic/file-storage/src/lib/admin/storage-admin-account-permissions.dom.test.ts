/**
 * Saving the storage account editor must change only the account's Everyone grant and Role-type
 * grants, atomically, and must report a refused or failed write instead of announcing success.
 *
 * The editor shows an Everyone checkbox and a role checklist, so those are the only grants it
 * manages. User-type grants on the same account are made elsewhere; a save of the editor must leave
 * them exactly as they were. An Everyone grant that stays checked is left untouched as well.
 *
 * The adds and removes go through one transaction group. Inside a group, a `Save()` or
 * `Delete()` that returns `false` is a client-side refusal (that row is never queued), and
 * `Submit()` returning `false` is the server rejecting the whole group. Either case must surface
 * as an error notification carrying the records' own reasons, and must not emit `AccountsChanged`
 * or a success notification.
 *
 * The provider is a plain `@Input`, so the fake provider below supplies `GetEntityObject` and
 * `CreateTransactionGroup` without module mocking. Grants are minimal stand-ins holding only the
 * members the save path touches.
 */
import { describe, it, expect, vi, afterEach, type MockInstance } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJDialogComponent, MJDialogActionsComponent, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { CredentialsModule } from '@memberjunction/ng-credentials';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CreateFakeProvider, ExpectConsoleLines, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { TransactionGroupBase } from '@memberjunction/core';
import { FileStorageEngineBase, MJFileStorageAccountEntity, MJFileStorageAccountPermissionEntity, MJRoleEntity } from '@memberjunction/core-entities';
import { StorageAdminDialogComponent } from './storage-admin-dialog.component';

const MOD = {
  imports: [CommonModule, FormsModule, MJDialogComponent, MJDialogActionsComponent, MJEmptyStateComponent, SharedGenericModule, CredentialsModule],
  declarations: [StorageAdminDialogComponent],
};

ExpectConsoleLines({
  error: [/^\[StorageAdminDialogComponent\] Error saving account: Error: Access was not changed\./],
});

const ACCOUNT_ID = 'acct-1';
const ROLES = [
  { ID: 'role-admin', Name: 'Admin' },
  { ID: 'role-finance', Name: 'Finance' },
  { ID: 'role-sales', Name: 'Sales' },
] as unknown as MJRoleEntity[];

type GrantType = MJFileStorageAccountPermissionEntity['Type'];

/** Stand-in for one `MJ: File Storage Account Permissions` row. */
interface FakeGrant {
  ID: string;
  FileStorageAccountID: string;
  Type: GrantType;
  RoleID: string | null;
  UserID: string | null;
  CanRead: boolean;
  CanWrite: boolean;
  TransactionGroup: TransactionGroupBase | null;
  LatestResult: { CompleteMessage: string } | null;
  Save: ReturnType<typeof vi.fn>;
  Delete: ReturnType<typeof vi.fn>;
}

interface GrantOptions {
  type: GrantType;
  roleId?: string | null;
  userId?: string | null;
  canWrite?: boolean;
  /** What `Save()`/`Delete()` return; `false` models a client-side refusal. */
  writeReturns?: boolean;
  /** The reason the record carries after its write (refused or failed). */
  message?: string;
}

function makeGrant(id: string, opts: GrantOptions): FakeGrant {
  const writeReturns = opts.writeReturns ?? true;
  return {
    ID: id,
    FileStorageAccountID: ACCOUNT_ID,
    Type: opts.type,
    RoleID: opts.roleId ?? null,
    UserID: opts.userId ?? null,
    CanRead: true,
    CanWrite: opts.canWrite ?? false,
    TransactionGroup: null,
    LatestResult: opts.message ? { CompleteMessage: opts.message } : null,
    Save: vi.fn().mockResolvedValue(writeReturns),
    Delete: vi.fn().mockResolvedValue(writeReturns),
  };
}

function asGrants(grants: FakeGrant[]): MJFileStorageAccountPermissionEntity[] {
  return grants as unknown as MJFileStorageAccountPermissionEntity[];
}

function makeAccount(id: string | null): MJFileStorageAccountEntity {
  const account = { ID: id ?? 'acct-new', Name: 'Corporate S3', Save: vi.fn().mockResolvedValue(true) };
  return account as unknown as MJFileStorageAccountEntity;
}

interface Harness {
  component: StorageAdminDialogComponent;
  tg: { Submit: ReturnType<typeof vi.fn> };
  provider: { GetEntityObject: ReturnType<typeof vi.fn>; CreateTransactionGroup: ReturnType<typeof vi.fn> };
  notify: MockInstance<MJNotificationService['CreateSimpleNotification']>;
  changed: MockInstance<StorageAdminDialogComponent['AccountsChanged']['emit']>;
}

/**
 * Renders the dialog over `existing` grants with `selected` roles checked. `GetEntityObject`
 * hands out `created` in order (the new account first when `newAccount` is set, then new grants).
 */
function setup(opts: {
  existing: FakeGrant[];
  selected: string[];
  created?: Array<FakeGrant | MJFileStorageAccountEntity>;
  newAccount?: boolean;
  submitReturns?: boolean;
  /** The editor's Everyone checkbox; defaults to whether `existing` holds an Everyone grant, as when the editor opens. */
  grantEveryone?: boolean;
}): Harness {
  vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockResolvedValue(undefined);
  const tg = { Submit: vi.fn().mockResolvedValue(opts.submitReturns ?? true) };
  const queue = [...(opts.created ?? [])];
  const provider = {
    GetEntityObject: vi.fn().mockImplementation(async () => queue.shift()),
    CreateTransactionGroup: vi.fn().mockResolvedValue(tg),
  };
  const f = renderComponentFixture(StorageAdminDialogComponent, {
    ...MOD,
    inputs: { Provider: Object.assign(CreateFakeProvider(), provider) },
    setup: (c) => {
      c.Roles = ROLES;
      c.AccountPermissions = asGrants(opts.existing);
    },
  });
  const component = f.componentInstance;
  vi.spyOn(component, 'LoadAllData').mockResolvedValue();
  component.IsEditingAccount = true;
  component.EditingAccount = opts.newAccount ? null : makeAccount(ACCOUNT_ID);
  component.EditingAccountName = 'Corporate S3';
  component.EditingAccountProviderID = 'prov-1';
  component.EditingAccountSelectedRoleIDs = [...opts.selected];
  component.EditingAccountGrantEveryone = opts.grantEveryone ?? opts.existing.some((g) => g.Type === 'Everyone');
  const notify = vi.spyOn(f.debugElement.injector.get(MJNotificationService), 'CreateSimpleNotification');
  const changed = vi.spyOn(component.AccountsChanged, 'emit');
  return { component, tg, provider, notify, changed };
}

function notificationsOfStyle(notify: Harness['notify'], style: string): string[] {
  return notify.mock.calls.filter((call) => call[1] === style).map((call) => String(call[0]));
}

function expectReportedFailure(h: Harness, reason: RegExp): void {
  const errors = notificationsOfStyle(h.notify, 'error');
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatch(reason);
  expect(errors[0]).not.toMatch(/unknown error/i);
  expect(notificationsOfStyle(h.notify, 'success')).toHaveLength(0);
  expect(h.changed).not.toHaveBeenCalled();
  expect(h.component.IsEditingAccount).toBe(true);
}

describe('StorageAdminDialogComponent.SaveAccount — non-Role grants survive', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps User-type grants and a still-checked Everyone grant when the role selection changes', async () => {
    const userGrant = makeGrant('g-user', { type: 'User', userId: 'user-1', canWrite: true });
    const everyoneGrant = makeGrant('g-everyone', { type: 'Everyone' });
    const keptRole = makeGrant('g-admin', { type: 'Role', roleId: 'role-admin', canWrite: false });
    const droppedRole = makeGrant('g-finance', { type: 'Role', roleId: 'role-finance' });
    const added = makeGrant('g-new', { type: 'Role' });
    const h = setup({
      existing: [userGrant, everyoneGrant, keptRole, droppedRole],
      selected: ['role-admin', 'role-sales'],
      created: [added],
    });

    await h.component.SaveAccount();

    for (const untouched of [userGrant, everyoneGrant, keptRole]) {
      expect(untouched.Delete).not.toHaveBeenCalled();
      expect(untouched.Save).not.toHaveBeenCalled();
    }
    expect(keptRole.CanWrite).toBe(false);
    expect(droppedRole.Delete).toHaveBeenCalledOnce();
    expect(added).toMatchObject({ Type: 'Role', RoleID: 'role-sales', FileStorageAccountID: ACCOUNT_ID });
    expect(added.Save).toHaveBeenCalledOnce();
    expect(h.tg.Submit).toHaveBeenCalledOnce();
    expect(notificationsOfStyle(h.notify, 'success')).toHaveLength(1);
    expect(h.changed).toHaveBeenCalledOnce();
  });

  it('deletes nothing when the account has only User/Everyone grants, no roles are selected and Everyone stays checked', async () => {
    const userGrant = makeGrant('g-user', { type: 'User', userId: 'user-1' });
    const everyoneGrant = makeGrant('g-everyone', { type: 'Everyone' });
    const h = setup({ existing: [userGrant, everyoneGrant], selected: [] });

    await h.component.SaveAccount();

    expect(userGrant.Delete).not.toHaveBeenCalled();
    expect(everyoneGrant.Delete).not.toHaveBeenCalled();
    expect(h.provider.CreateTransactionGroup).not.toHaveBeenCalled();
    expect(notificationsOfStyle(h.notify, 'success')).toHaveLength(1);
  });
});

describe('StorageAdminDialogComponent.SaveAccount — the Everyone checkbox', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds one Everyone grant with read + write and no role or user when the box is checked', async () => {
    const added = makeGrant('g-new', { type: 'Role' });
    const h = setup({ existing: [], selected: [], created: [added], grantEveryone: true });

    await h.component.SaveAccount();

    expect(added).toMatchObject({ Type: 'Everyone', RoleID: null, UserID: null, CanRead: true, CanWrite: true, FileStorageAccountID: ACCOUNT_ID });
    expect(added.Save).toHaveBeenCalledOnce();
    expect(h.tg.Submit).toHaveBeenCalledOnce();
    expect(notificationsOfStyle(h.notify, 'success')).toHaveLength(1);
  });

  it('removes the Everyone grant, and only it, when the box is cleared', async () => {
    const userGrant = makeGrant('g-user', { type: 'User', userId: 'user-1' });
    const everyoneGrant = makeGrant('g-everyone', { type: 'Everyone' });
    const h = setup({ existing: [userGrant, everyoneGrant], selected: [], grantEveryone: false });

    await h.component.SaveAccount();

    expect(everyoneGrant.Delete).toHaveBeenCalledOnce();
    expect(userGrant.Delete).not.toHaveBeenCalled();
    expect(h.tg.Submit).toHaveBeenCalledOnce();
  });

  it('opens the editor with the box reflecting the account\'s Everyone grant', () => {
    const everyoneGrant = makeGrant('g-everyone', { type: 'Everyone' });
    const h = setup({ existing: [everyoneGrant], selected: [], grantEveryone: false });
    h.component.StartEditAccount(makeAccount(ACCOUNT_ID));
    expect(h.component.EditingAccountGrantEveryone).toBe(true);
    h.component.StartCreateAccount();
    expect(h.component.EditingAccountGrantEveryone).toBe(false);
  });

  it('reports a refused Everyone removal by name and does not submit the group', async () => {
    const refused = makeGrant('g-everyone', { type: 'Everyone', writeReturns: false, message: 'You may not revoke this grant.' });
    const h = setup({ existing: [refused], selected: [], grantEveryone: false });

    await h.component.SaveAccount();

    expect(h.tg.Submit).not.toHaveBeenCalled();
    expectReportedFailure(h, /everyone.*You may not revoke this grant/);
  });
});

describe('StorageAdminDialogComponent.SaveAccount — refused or failed role writes are reported', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports a refused role removal and does not submit the group', async () => {
    const refused = makeGrant('g-finance', {
      type: 'Role',
      roleId: 'role-finance',
      writeReturns: false,
      message: 'You may not revoke this grant.',
    });
    const h = setup({ existing: [refused], selected: [] });

    await h.component.SaveAccount();

    expect(refused.Delete).toHaveBeenCalledOnce();
    expect(h.tg.Submit).not.toHaveBeenCalled();
    expectReportedFailure(h, /Finance.*You may not revoke this grant/);
  });

  it('reports a refused role addition and does not submit the other queued change alone', async () => {
    const removal = makeGrant('g-finance', { type: 'Role', roleId: 'role-finance' });
    const refusedAdd = makeGrant('g-new', { type: 'Role', writeReturns: false, message: 'RoleID is required.' });
    const h = setup({ existing: [removal], selected: ['role-sales'], created: [refusedAdd] });

    await h.component.SaveAccount();

    expect(refusedAdd.Save).toHaveBeenCalledOnce();
    expect(h.tg.Submit).not.toHaveBeenCalled();
    expectReportedFailure(h, /Sales.*RoleID is required/);
  });

  it('reports a failed Submit with the server reason and detaches the grants from the dead group', async () => {
    const removal = makeGrant('g-finance', {
      type: 'Role',
      roleId: 'role-finance',
      message: 'The DELETE statement conflicted with a REFERENCE constraint.',
    });
    const h = setup({ existing: [removal], selected: [], submitReturns: false });

    await h.component.SaveAccount();

    expect(h.tg.Submit).toHaveBeenCalledOnce();
    expectReportedFailure(h, /REFERENCE constraint/);
    expect(removal.TransactionGroup).toBeNull();
  });

  it('keeps a newly created account in the editor after a failed role sync, so a retry updates it', async () => {
    const account = makeAccount(null);
    const h = setup({
      existing: [],
      selected: ['role-sales'],
      newAccount: true,
      created: [account, makeGrant('g-new', { type: 'Role' })],
      submitReturns: false,
    });

    await h.component.SaveAccount();

    expectReportedFailure(h, /server rejected the change/);
    expect(h.component.EditingAccount).toBe(account);
  });
});
