/**
 * Deleting a storage account from the admin dialog deletes only the account. The server removes
 * the account's access grants together with the account, in one transaction, so the dialog must
 * not delete grants one by one first: a caller may not be allowed to remove some grants (an
 * `Everyone` grant, or a grant wider than their own), and removing their own grant first would
 * leave them with an account they can no longer reach.
 *
 * A refused delete must surface as an error notification carrying the server's reason, without a
 * success notification or `AccountsChanged`.
 */
import { describe, it, expect, vi, afterEach, type MockInstance } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJDialogComponent, MJDialogActionsComponent, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { CredentialsModule } from '@memberjunction/ng-credentials';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CreateFakeProvider, ExpectConsoleLines, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { FileStorageEngineBase, MJFileStorageAccountEntity, MJFileStorageAccountPermissionEntity } from '@memberjunction/core-entities';
import { StorageAdminDialogComponent } from './storage-admin-dialog.component';

const MOD = {
  imports: [CommonModule, FormsModule, MJDialogComponent, MJDialogActionsComponent, MJEmptyStateComponent, SharedGenericModule, CredentialsModule],
  declarations: [StorageAdminDialogComponent],
};

ExpectConsoleLines({
  error: [/^\[StorageAdminDialogComponent\] Delete error: Error: The storage account was not deleted/],
});

const ACCOUNT_ID = 'acct-1';

/** Stand-in for one grant on the account; only `Delete` matters here. */
function makeGrant(id: string, userId: string | null): { ID: string; FileStorageAccountID: string; UserID: string | null; Delete: ReturnType<typeof vi.fn> } {
  return { ID: id, FileStorageAccountID: ACCOUNT_ID, UserID: userId, Delete: vi.fn().mockResolvedValue(false) };
}

function makeAccount(deleteReturns: boolean, reason?: string): MJFileStorageAccountEntity {
  const account = {
    ID: ACCOUNT_ID,
    Name: 'Corporate S3',
    Delete: vi.fn().mockResolvedValue(deleteReturns),
    LatestResult: reason ? { CompleteMessage: reason } : null,
  };
  return account as unknown as MJFileStorageAccountEntity;
}

interface Harness {
  component: StorageAdminDialogComponent;
  notify: MockInstance<MJNotificationService['CreateSimpleNotification']>;
  changed: MockInstance<StorageAdminDialogComponent['AccountsChanged']['emit']>;
}

function setup(account: MJFileStorageAccountEntity, grants: ReturnType<typeof makeGrant>[]): Harness {
  vi.spyOn(FileStorageEngineBase.Instance, 'Config').mockResolvedValue(undefined);
  const f = renderComponentFixture(StorageAdminDialogComponent, {
    ...MOD,
    inputs: { Provider: CreateFakeProvider() },
    setup: (c) => {
      c.AccountPermissions = grants as unknown as MJFileStorageAccountPermissionEntity[];
    },
  });
  const component = f.componentInstance;
  vi.spyOn(component, 'LoadAllData').mockResolvedValue();
  component.ConfirmDeleteAccount(account);
  const notify = vi.spyOn(f.debugElement.injector.get(MJNotificationService), 'CreateSimpleNotification');
  const changed = vi.spyOn(component.AccountsChanged, 'emit');
  return { component, notify, changed };
}

function notificationsOfStyle(notify: Harness['notify'], style: string): string[] {
  return notify.mock.calls.filter((call) => call[1] === style).map((call) => String(call[0]));
}

describe('StorageAdminDialogComponent.ExecuteDeleteAccount', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deletes only the account and leaves its grants to the server', async () => {
    const ownGrant = makeGrant('g-own', 'user-dev');
    const sharedGrant = makeGrant('g-bob', 'user-bob');
    const account = makeAccount(true);
    const h = setup(account, [ownGrant, sharedGrant]);

    await h.component.ExecuteDeleteAccount();

    expect(account.Delete).toHaveBeenCalledOnce();
    expect(ownGrant.Delete).not.toHaveBeenCalled();
    expect(sharedGrant.Delete).not.toHaveBeenCalled();
    expect(h.changed).toHaveBeenCalledOnce();
    expect(h.component.AccountToDelete).toBeNull();
  });

  it('reports the server reason when the delete is refused', async () => {
    const account = makeAccount(false, 'You do not have permission to delete this record');
    const h = setup(account, [makeGrant('g-all', null)]);

    await h.component.ExecuteDeleteAccount();

    const errors = notificationsOfStyle(h.notify, 'error');
    expect(errors).toEqual(['The storage account was not deleted: You do not have permission to delete this record']);
    expect(notificationsOfStyle(h.notify, 'info')).toHaveLength(0);
    expect(h.changed).not.toHaveBeenCalled();
  });
});
