import {
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  ViewContainerRef,
  inject,
  ChangeDetectorRef,
} from '@angular/core';
import {
  Metadata,
  RunView,
  TransactionGroupBase,
  type IMetadataProvider,
} from '@memberjunction/core';
import {
  FileStorageEngineBase,
  MJFileStorageAccountEntity,
  MJFileStorageProviderEntity,
  MJFileStorageAccountPermissionEntity,
  MJCredentialEntity,
  MJRoleEntity,
} from '@memberjunction/core-entities';
import { ExcludeByUUIDs, GroupByUUID, IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CredentialDialogService } from '@memberjunction/ng-credentials';
import { CountStorageAccountGrants, DescribeStorageAccountAccess, DescribeUneditedStorageGrants } from './storage-account-access';

export type StorageAdminTab = 'accounts' | 'providers';

/** A grant the account editor is about to create: Everyone, or one role. */
interface GrantToAdd {
  Type: Extract<MJFileStorageAccountPermissionEntity['Type'], 'Everyone' | 'Role'>;
  RoleID: string | null;
}

export interface StorageAccountRow {
  account: MJFileStorageAccountEntity;
  provider?: MJFileStorageProviderEntity;
  credentialName?: string;
  /** Who may use the account, e.g. `Everyone · 2 roles`, or `Owner Only (No Grants)` when it has none. */
  accessSummary: string;
}

@Component({
  standalone: false,
  selector: 'mj-storage-admin-dialog',
  templateUrl: './storage-admin-dialog.component.html',
  styleUrls: ['./storage-admin-dialog.component.css'],
})
export class StorageAdminDialogComponent implements OnInit {
  private cdr = inject(ChangeDetectorRef);
  private notifications = inject(MJNotificationService);
  private viewContainerRef = inject(ViewContainerRef);
  private credentialDialog = inject(CredentialDialogService);

  @Input() Visible: boolean = false;
  @Input() ActiveTab: StorageAdminTab = 'accounts';
  @Input() Provider: IMetadataProvider | null = null;

  @Output() Close = new EventEmitter<void>();
  @Output() AccountsChanged = new EventEmitter<void>();

  public get ProviderToUse(): IMetadataProvider {
    return this.Provider ?? Metadata.Provider;
  }

  // ── State ───────────────────────────────────────────────────────────
  public IsLoading: boolean = false;
  public IsSaving: boolean = false;
  public SearchTerm: string = '';

  public Providers: MJFileStorageProviderEntity[] = [];
  public Accounts: MJFileStorageAccountEntity[] = [];
  public Credentials: MJCredentialEntity[] = [];
  public Roles: MJRoleEntity[] = [];
  public AccountPermissions: MJFileStorageAccountPermissionEntity[] = [];

  // ── Account Editor Sub-View / Modal ─────────────────────────────────
  public IsEditingAccount: boolean = false;
  public EditingAccount: MJFileStorageAccountEntity | null = null;
  public EditingAccountName: string = '';
  public EditingAccountDescription: string = '';
  public EditingAccountProviderID: string = '';
  public EditingAccountCredentialID: string = '';
  public EditingAccountIncludeInGlobalSearch: boolean = false;
  public EditingAccountSelectedRoleIDs: string[] = [];
  /** Whether the account being edited grants read + write to every signed-in user. */
  public EditingAccountGrantEveryone: boolean = false;

  // ── Delete Confirmation ─────────────────────────────────────────────
  public AccountToDelete: MJFileStorageAccountEntity | null = null;
  public IsDeleting: boolean = false;

  async ngOnInit(): Promise<void> {
    if (this.Visible) {
      await this.LoadAllData();
    }
  }

  public async Open(tab: StorageAdminTab = 'accounts', accountToEdit?: MJFileStorageAccountEntity | null): Promise<void> {
    this.ActiveTab = tab;
    this.Visible = true;
    this.IsEditingAccount = false;
    this.AccountToDelete = null;
    await this.LoadAllData();

    if (accountToEdit) {
      this.StartEditAccount(accountToEdit);
    }
    this.cdr.markForCheck();
  }

  public async LoadAllData(): Promise<void> {
    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const md = this.ProviderToUse;
      const rv = RunView.FromMetadataProvider(md);

      // Load providers and accounts via FileStorageEngineBase + RunView
      await FileStorageEngineBase.Instance.Config(true);
      this.Providers = [...FileStorageEngineBase.Instance.Providers].sort(
        (a, b) => (a.Priority ?? 0) - (b.Priority ?? 0) || a.Name.localeCompare(b.Name)
      );
      this.Accounts = [...FileStorageEngineBase.Instance.Accounts].sort((a, b) =>
        a.Name.localeCompare(b.Name)
      );

      // Load Credentials
      const credResult = await rv.RunView<MJCredentialEntity>({
        EntityName: 'MJ: Credentials',
        OrderBy: 'Name',
        ResultType: 'entity_object',
      });
      if (credResult.Success) {
        this.Credentials = credResult.Results;
      }

      // Load Roles
      const roleResult = await rv.RunView<MJRoleEntity>({
        EntityName: 'MJ: Roles',
        OrderBy: 'Name',
        ResultType: 'entity_object',
      });
      if (roleResult.Success) {
        this.Roles = roleResult.Results;
      }

      // Load Account Permissions
      const permResult = await rv.RunView<MJFileStorageAccountPermissionEntity>({
        EntityName: 'MJ: File Storage Account Permissions',
        ResultType: 'entity_object',
      });
      if (permResult.Success) {
        this.AccountPermissions = permResult.Results;
      }
    } catch (err) {
      console.error('[StorageAdminDialogComponent] Error loading storage data:', err);
      this.notifications.CreateSimpleNotification('Failed to load storage configuration.', 'error');
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  // ── Computed Rows & Filters ─────────────────────────────────────────

  public get FilteredAccountRows(): StorageAccountRow[] {
    const term = (this.SearchTerm || '').toLowerCase().trim();
    // Indexed once per evaluation: this getter re-runs on every change-detection pass.
    const providersByID = IndexByUUID(this.Providers);
    const credentialsByID = IndexByUUID(this.Credentials);
    const grantsByAccount = GroupByUUID(this.AccountPermissions, (p) => p.FileStorageAccountID);

    return this.Accounts.filter((a) => {
      if (!term) return true;
      const prov = providersByID.Get(a.ProviderID);
      const cred = credentialsByID.Get(a.CredentialID);
      const credName = cred?.Name || '';
      return (
        a.Name.toLowerCase().includes(term) ||
        (a.Description || '').toLowerCase().includes(term) ||
        (prov?.Name || '').toLowerCase().includes(term) ||
        credName.toLowerCase().includes(term)
      );
    }).map((account) => {
      const provider = providersByID.Get(account.ProviderID);
      const credential = credentialsByID.Get(account.CredentialID);
      const credentialName = credential?.Name;
      const accessSummary = DescribeStorageAccountAccess(CountStorageAccountGrants(grantsByAccount.Get(account.ID) ?? []));
      return { account, provider, credentialName, accessSummary };
    });
  }

  /** The User grants on the account being edited, which this editor leaves alone. */
  public get EditingAccountUneditedGrantsNote(): string | null {
    const accountId = this.EditingAccount?.ID;
    if (!accountId) {
      return null;
    }
    const grants = this.AccountPermissions.filter((p) => UUIDsEqual(p.FileStorageAccountID, accountId));
    return DescribeUneditedStorageGrants(CountStorageAccountGrants(grants));
  }

  public get ActiveProviders(): MJFileStorageProviderEntity[] {
    return this.Providers.filter((p) => p.IsActive);
  }

  // ── Account Editing ─────────────────────────────────────────────────

  public StartCreateAccount(): void {
    this.EditingAccount = null;
    this.EditingAccountName = '';
    this.EditingAccountDescription = '';
    this.EditingAccountProviderID = this.ActiveProviders[0]?.ID || (this.Providers[0]?.ID ?? '');
    this.EditingAccountCredentialID = '';
    this.EditingAccountIncludeInGlobalSearch = false;
    this.EditingAccountSelectedRoleIDs = [];
    this.EditingAccountGrantEveryone = false;
    this.IsEditingAccount = true;
    this.cdr.markForCheck();
  }

  public StartEditAccount(account: MJFileStorageAccountEntity): void {
    this.EditingAccount = account;
    this.EditingAccountName = account.Name || '';
    this.EditingAccountDescription = account.Description || '';
    this.EditingAccountProviderID = account.ProviderID || '';
    this.EditingAccountCredentialID = account.CredentialID || '';
    this.EditingAccountIncludeInGlobalSearch = !!account.IncludeInGlobalSearch;

    this.EditingAccountSelectedRoleIDs = this.AccountPermissions
      .filter((p) => UUIDsEqual(p.FileStorageAccountID, account.ID) && this.isManagedRoleGrant(p))
      .map((p) => p.RoleID)
      .filter((roleId): roleId is string => roleId !== null && roleId !== undefined);
    this.EditingAccountGrantEveryone = this.findEveryoneGrant(account.ID) !== null;

    this.IsEditingAccount = true;
    this.cdr.markForCheck();
  }

  public CancelEditAccount(): void {
    this.IsEditingAccount = false;
    this.EditingAccount = null;
    this.cdr.markForCheck();
  }

  public ToggleRoleSelection(roleId: string): void {
    const idx = this.EditingAccountSelectedRoleIDs.findIndex((id) => UUIDsEqual(id, roleId));
    if (idx >= 0) {
      this.EditingAccountSelectedRoleIDs.splice(idx, 1);
    } else {
      this.EditingAccountSelectedRoleIDs.push(roleId);
    }
  }

  public IsRoleSelected(roleId: string): boolean {
    return this.EditingAccountSelectedRoleIDs.some((id) => UUIDsEqual(id, roleId));
  }

  public async OpenCreateCredentialDialog(): Promise<void> {
    try {
      const result = await this.credentialDialog.openDialog(this.viewContainerRef, {
        title: 'Create Credential for Storage Account',
      });
      if (result.success && result.credential) {
        // Refresh credentials list
        const md = this.ProviderToUse;
        const rv = RunView.FromMetadataProvider(md);
        const credResult = await rv.RunView<MJCredentialEntity>({
          EntityName: 'MJ: Credentials',
          OrderBy: 'Name',
          ResultType: 'entity_object',
        });
        if (credResult.Success) {
          this.Credentials = credResult.Results;
        }
        this.EditingAccountCredentialID = result.credential.ID;
        this.notifications.CreateSimpleNotification(`Credential "${result.credential.Name}" created.`, 'success');
        this.cdr.markForCheck();
      }
    } catch (err) {
      console.error('[StorageAdminDialogComponent] Error creating credential:', err);
    }
  }

  public async SaveAccount(): Promise<void> {
    const name = this.EditingAccountName.trim();
    if (!name) {
      this.notifications.CreateSimpleNotification('Account name is required.', 'warning');
      return;
    }
    if (!this.EditingAccountProviderID) {
      this.notifications.CreateSimpleNotification('Storage provider is required.', 'warning');
      return;
    }

    this.IsSaving = true;
    this.cdr.markForCheck();

    try {
      const md = this.ProviderToUse;
      const user = md.CurrentUser;
      let accountEntity: MJFileStorageAccountEntity;

      if (this.EditingAccount) {
        accountEntity = this.EditingAccount;
      } else {
        accountEntity = await md.GetEntityObject<MJFileStorageAccountEntity>(
          'MJ: File Storage Accounts',
          user
        );
      }

      accountEntity.Name = name;
      accountEntity.Description = this.EditingAccountDescription.trim() || null;
      accountEntity.ProviderID = this.EditingAccountProviderID;
      accountEntity.CredentialID = this.EditingAccountCredentialID || '';
      accountEntity.IncludeInGlobalSearch = this.EditingAccountIncludeInGlobalSearch;

      const saved = await accountEntity.Save();
      if (!saved) {
        throw new Error(accountEntity.LatestResult?.Message || 'Failed to save storage account.');
      }
      // The account now exists even if the role sync below fails; editing it from here on means a
      // retry updates this record instead of creating a second account.
      this.EditingAccount = accountEntity;

      // Sync Everyone and Role Permissions
      await this.syncAccountPermissions(accountEntity.ID, this.EditingAccountSelectedRoleIDs, this.EditingAccountGrantEveryone);

      // Force engine refresh
      await FileStorageEngineBase.Instance.Config(true);
      await this.LoadAllData();

      this.IsEditingAccount = false;
      this.EditingAccount = null;
      this.AccountsChanged.emit();
      this.notifications.CreateSimpleNotification(`Storage account "${name}" saved successfully.`, 'success');
    } catch (err) {
      console.error('[StorageAdminDialogComponent] Error saving account:', err);
      const msg = err instanceof Error ? err.message : 'Failed to save storage account.';
      this.notifications.CreateSimpleNotification(msg, 'error');
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Brings the account's Everyone grant and Role-type grants in line with the editor.
   *
   * This dialog manages the Everyone grant and Role-type grants. User-type grants are created
   * elsewhere and are never read, changed or removed here. Role-type grants that stay selected, and
   * an Everyone grant that stays on, are left as they are, so their CanRead/CanWrite flags are kept.
   *
   * Every add and remove is submitted as one transaction group, so either all of them apply or none
   * do. A record the client refuses to queue, or a failed submit, throws an Error whose message lists
   * the reasons reported by the affected records.
   */
  private async syncAccountPermissions(accountId: string, desiredRoleIds: string[], grantEveryone: boolean): Promise<void> {
    const roleGrants = this.AccountPermissions.filter(
      (p) => UUIDsEqual(p.FileStorageAccountID, accountId) && this.isManagedRoleGrant(p)
    );
    const everyoneGrant = this.findEveryoneGrant(accountId);
    const grantsToRemove = ExcludeByUUIDs(roleGrants, desiredRoleIds, (p) => p.RoleID);
    if (everyoneGrant && !grantEveryone) {
      grantsToRemove.push(everyoneGrant);
    }
    const grantsToAdd: GrantToAdd[] = ExcludeByUUIDs(desiredRoleIds, roleGrants.map((p) => p.RoleID), (roleId) => roleId)
      .map((roleId) => ({ Type: 'Role', RoleID: roleId }));
    if (grantEveryone && !everyoneGrant) {
      grantsToAdd.push({ Type: 'Everyone', RoleID: null });
    }
    if (grantsToRemove.length === 0 && grantsToAdd.length === 0) {
      return;
    }

    const tg = await this.ProviderToUse.CreateTransactionGroup();
    const queued: MJFileStorageAccountPermissionEntity[] = [];
    try {
      const refusals = await this.queueGrantChanges(tg, accountId, grantsToRemove, grantsToAdd, queued);
      if (refusals.length > 0) {
        throw new Error(`Access was not changed. ${refusals.join(' ')}`);
      }
      if (!(await tg.Submit())) {
        throw new Error(`Access was not changed. ${this.describeSubmitFailure(queued)}`);
      }
    } finally {
      // A grant left attached to this group would queue its next Save/Delete into a group that is
      // never submitted again, so later operations on it would silently do nothing.
      for (const grant of queued) {
        grant.TransactionGroup = null;
      }
    }
  }

  /**
   * Queues the removals and additions into `tg`, appending every touched grant to `queued`.
   * Returns one message per grant the client refused to queue; an empty array means all queued.
   */
  private async queueGrantChanges(
    tg: TransactionGroupBase,
    accountId: string,
    grantsToRemove: MJFileStorageAccountPermissionEntity[],
    grantsToAdd: GrantToAdd[],
    queued: MJFileStorageAccountPermissionEntity[]
  ): Promise<string[]> {
    const refusals: string[] = [];
    for (const grant of grantsToRemove) {
      grant.TransactionGroup = tg;
      queued.push(grant);
      if (!(await grant.Delete())) {
        refusals.push(this.describeGrantFailure(grant, 'remove'));
      }
    }
    for (const toAdd of grantsToAdd) {
      const grant = await this.createGrant(accountId, toAdd);
      grant.TransactionGroup = tg;
      queued.push(grant);
      if (!(await grant.Save())) {
        refusals.push(this.describeGrantFailure(grant, 'add'));
      }
    }
    return refusals;
  }

  /** The account's Everyone grant, or `null` when it has none (an account holds at most one). */
  private findEveryoneGrant(accountId: string): MJFileStorageAccountPermissionEntity | null {
    return this.AccountPermissions.find((p) => UUIDsEqual(p.FileStorageAccountID, accountId) && p.Type === 'Everyone') ?? null;
  }

  /** True for a grant this dialog manages: a Role-type grant that names a role. */
  private isManagedRoleGrant(grant: MJFileStorageAccountPermissionEntity): boolean {
    return grant.Type === 'Role' && !!grant.RoleID;
  }

  /** Builds an unsaved Everyone or Role-type grant on the account. */
  private async createGrant(accountId: string, toAdd: GrantToAdd): Promise<MJFileStorageAccountPermissionEntity> {
    const md = this.ProviderToUse;
    const grant = await md.GetEntityObject<MJFileStorageAccountPermissionEntity>(
      'MJ: File Storage Account Permissions',
      md.CurrentUser
    );
    grant.FileStorageAccountID = accountId;
    grant.Type = toAdd.Type;
    grant.RoleID = toAdd.RoleID;
    grant.UserID = null;
    // The editor offers on/off choices and nothing finer, so read + write is the only grant shape
    // it can express: checking a role (or Everyone) means "they may use the account".
    grant.CanRead = true;
    grant.CanWrite = true;
    return grant;
  }

  /** States which grant could not be queued and why, in the record's own words. */
  private describeGrantFailure(grant: MJFileStorageAccountPermissionEntity, action: 'add' | 'remove'): string {
    const reason = grant.LatestResult?.CompleteMessage?.trim().replace(/\.+$/, '') || 'the record reported no reason';
    if (grant.Type === 'Everyone') {
      return `Could not ${action} access for everyone: ${reason}.`;
    }
    const roleName = this.Roles.find((r) => UUIDsEqual(r.ID, grant.RoleID))?.Name ?? grant.RoleID;
    return `Could not ${action} access for role "${roleName}": ${reason}.`;
  }

  /** Collects the reasons the queued grants report after a failed transaction submit. */
  private describeSubmitFailure(queued: MJFileStorageAccountPermissionEntity[]): string {
    const reasons = queued
      .map((grant) => grant.LatestResult?.CompleteMessage?.trim())
      .filter((msg): msg is string => !!msg);
    const unique = Array.from(new Set(reasons));
    return unique.length > 0
      ? `The server rejected the change: ${unique.join('; ')}`
      : 'The server rejected the change and reported no reason for any of the affected grants.';
  }

  // ── Account Deletion ────────────────────────────────────────────────

  public ConfirmDeleteAccount(account: MJFileStorageAccountEntity): void {
    this.AccountToDelete = account;
    this.cdr.markForCheck();
  }

  public CancelDeleteAccount(): void {
    this.AccountToDelete = null;
    this.cdr.markForCheck();
  }

  public async ExecuteDeleteAccount(): Promise<void> {
    if (!this.AccountToDelete) return;
    this.IsDeleting = true;
    this.cdr.markForCheck();

    try {
      const account = this.AccountToDelete;
      const accountName = account.Name;

      // The server deletes the account's access grants together with the account, in one
      // transaction, so a refused delete leaves both the account and its grants as they were.
      if (!(await account.Delete())) {
        throw new Error(this.describeDeleteFailure(account));
      }

      await FileStorageEngineBase.Instance.Config(true);
      await this.LoadAllData();

      this.AccountToDelete = null;
      this.AccountsChanged.emit();
      this.notifications.CreateSimpleNotification(`Storage account "${accountName}" removed.`, 'info');
    } catch (err) {
      console.error('[StorageAdminDialogComponent] Delete error:', err);
      const msg = err instanceof Error ? err.message : 'Failed to delete storage account.';
      this.notifications.CreateSimpleNotification(msg, 'error');
    } finally {
      this.IsDeleting = false;
      this.cdr.markForCheck();
    }
  }

  /** The reason the server gave for refusing an account delete. */
  private describeDeleteFailure(account: MJFileStorageAccountEntity): string {
    const reason = account.LatestResult?.CompleteMessage?.trim();
    return reason
      ? `The storage account was not deleted: ${reason}`
      : 'The storage account was not deleted, and the server reported no reason.';
  }

  // ── Provider Management ─────────────────────────────────────────────

  public async ToggleProviderActive(provider: MJFileStorageProviderEntity): Promise<void> {
    const newState = !provider.IsActive;
    provider.IsActive = newState;
    this.cdr.markForCheck();

    try {
      const saved = await provider.Save();
      if (!saved) {
        provider.IsActive = !newState; // rollback
        throw new Error(provider.LatestResult?.Message || 'Failed to update provider status.');
      }
      await FileStorageEngineBase.Instance.Config(true);
      this.AccountsChanged.emit();
      this.notifications.CreateSimpleNotification(
        `Provider "${provider.Name}" is now ${newState ? 'active' : 'inactive'}.`,
        'info'
      );
    } catch (err) {
      console.error('[StorageAdminDialogComponent] Provider toggle error:', err);
      this.notifications.CreateSimpleNotification('Failed to update provider status.', 'error');
    } finally {
      this.cdr.markForCheck();
    }
  }

  // ── UI Helpers ──────────────────────────────────────────────────────

  public GetProviderIcon(providerName: string): string {
    const name = (providerName || '').toLowerCase();
    if (name.includes('aws') || name.includes('s3')) return 'fa-brands fa-aws';
    if (name.includes('azure')) return 'fa-brands fa-microsoft';
    if (name.includes('google drive')) return 'fa-brands fa-google-drive';
    if (name.includes('google cloud')) return 'fa-brands fa-google';
    if (name.includes('dropbox')) return 'fa-brands fa-dropbox';
    if (name.includes('box')) return 'fa-solid fa-box';
    if (name.includes('sharepoint') || name.includes('onedrive')) return 'fa-brands fa-microsoft';
    return 'fa-solid fa-cloud';
  }

  public OnDialogClose(): void {
    this.Visible = false;
    this.IsEditingAccount = false;
    this.AccountToDelete = null;
    this.Close.emit();
  }
}
