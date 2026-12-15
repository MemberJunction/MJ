import { AfterViewInit, ChangeDetectorRef, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { LogError, RoleInfo, RunView } from '@memberjunction/core';
import { ResourcePermissionEngine, MJResourcePermissionEntity, MJUserEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';

/**
 * Visual component used to display and manage permissions for a resource. You can wrap this in a dialog or display anywhere else within
 * an Angular application or component.
 */
@Component({
  standalone: false,
  selector: 'mj-resource-permissions',
  templateUrl: './resource-permissions.component.html',
  styleUrls: ['./resource-permissions.component.css']
})
export class ResourcePermissionsComponent extends BaseAngularComponent implements AfterViewInit {
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });
  /**
   * Required: the ID of the resource type record for the specified resource that the permissions are being set for.
   */
  @Input() ResourceTypeID!: string;
  /**
   * Required: the record ID of the resource that the permissions are being set for.
   */ 
  @Input() ResourceRecordID!: string;
  /**
   * If set to true, the component will show a Save button to the user and persist the changes to the 
   * database when the user clicks the Save button. By default this is off to allow users of the component
   * to wrap the component as desired, and handle the save themselves.
   */
  @Input() ShowSaveButton: boolean = false;
  /**
   * If set to true, the component will show the permission levels to the user. By default this is on. If you have 
   * a Resource Type or run-time use case where levels are not relevant, you can turn this off.
   */
  @Input() ShowPermissionLevels: boolean = true;
  /**
   * By default, this component will not show any error messages to the user. 
   * If you want to show error messages to the user, set this to true. The component will always throw exceptions when error occur internally.
   */
  @Input() ShowUserErrorMessages: boolean = false;
  /**
   * Allows you to determine if the user is able to add new permissions for the resource.
   */
  @Input() AllowAddPermissions: boolean = true;
  /**
   * Allows you to determine if the user is able to edit existing permissions for the resource.
   */
  @Input() AllowEditPermissions: boolean = true;
  /**
   * Allows you to determine if the user is able to delete existing permissions for the resource.
   */
  @Input() AllowDeletePermissions: boolean = true;

  /**
   * List of possible permission levels that can be set for the resource. An array of strings, defaults to ['View', 'Edit', 'Owner']
   */
  @Input() PermissionLevels = ['View', 'Edit', 'Owner']; // these are the possible permission levels

  /**
   * Specifies the types of permissions the UI will allow settings for. An array of strings, defaults to ['User', 'Role']
   */
  @Input() PermissionTypes = ['User', 'Role'];

  /**
   * This optional input allows you to exclude certain roles from the list of roles that can be selected for permissions. If existing permissions have been created with roles that are in this list they will still be displayed, 
   * but the user will not be able to add new permissions with these roles. This is an array of strings with the NAMES of the roles.
   */
  @Input() ExcludedRoleNames: string[] = [];

  /**
   * This optional input allows you to exclude certain users from the list of users that can be selected for permissions. If existing permissions have been created with users that are in this list they will still be displayed, 
   * but the user will not be able to add new permissions with these users. This is an array of strings with EMAILS.
   */
  @Input() ExcludedUserEmails: string[] = [];

  /**
   * Emitted whenever local unsaved permission changes (add, edit, delete, or save reset) change dirty state.
   */
  @Output() DirtyChange = new EventEmitter<boolean>();

  public AllUsers: MJUserEntity[] = [];
  public AllRoles: RoleInfo[] = [];

  public SelectedUser: MJUserEntity | null = null;
  public SelectedRole: RoleInfo | null = null;
  public SelectedType: 'User' | 'Role' = 'Role';
  public SelectedPermissionLevel: 'View' | 'Edit' | 'Owner' = 'View';

  public Loading: boolean = false;

  private _hasUnsavedEdits: boolean = false;

  /**
   * True when the user has staged permission additions, edits, or deletions not yet persisted via {@link SavePermissions}.
   */
  public get HasUnsavedChanges(): boolean {
    return this._hasUnsavedEdits || this._pendingDeletes.length > 0;
  }

  /** @deprecated Use {@link Loading}. */
  public get _Loading(): boolean {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  public set _Loading(value: boolean) {
    this.Loading = value;
  }

  public async UpdateResourceRecordID(ResourceRecordID: string) {
    this.ResourceRecordID = ResourceRecordID;
    // now go through all of our permissions and update the ResourceRecordID
    for (const permission of this.ResourcePermissions) {
      permission.ResourceRecordID = ResourceRecordID
    }
  }

  public ResourcePermissions: MJResourcePermissionEntity[] = [];

  /** @deprecated Use {@link ResourcePermissions}. */
  public get resourcePermissions(): MJResourcePermissionEntity[] {
    return this.ResourcePermissions;
  }
  /** @deprecated Use {@link ResourcePermissions}. */
  public set resourcePermissions(value: MJResourcePermissionEntity[]) {
    this.ResourcePermissions = value;
  }
  async ngAfterViewInit() {
    if (!this.ResourceTypeID || !this.ResourceRecordID) {
      throw new Error('ResourceTypeID and ResourceRecordID must be set');
    }

    // Yield one microtask so toggling Loading during ngAfterViewInit never triggers NG0100.
    await Promise.resolve();
    this.Loading = true;
    this.cdr?.markForCheck();
    try {
      // load up the current permissions for the specified ResourceTypeID and ResourceRecordID
      const engine = this.GetEngine();
      await engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
      // now we can get the permissions for the specified resource
      const allResourcePermissions = engine.GetResourcePermissions(this.ResourceTypeID, this.ResourceRecordID);
      this.ResourcePermissions = allResourcePermissions.filter((p) => p.Status === 'Approved'); // only include approved permissions in the UI, we don't show requested, rejected, revoked permissions here, just suppress them.
      
      const p = this.ProviderToUse;
      const rv = RunView.FromMetadataProvider(p)
      const result = await rv.RunView<MJUserEntity>({
        EntityName: "MJ: Users",
        ResultType: "entity_object",
        OrderBy: "Name",
        ExtraFilter: "IsActive=1"
      });
      // filter out any users that are in the ExcludedUserEmails list
      this.AllUsers = result.Results.filter((u) => !this.ExcludedUserEmails.includes(u.Email));
      // filter out any roles that are in the ExcludedRoleNames list
      this.AllRoles = p.Roles.filter((r) => !this.ExcludedRoleNames.includes(r.Name));

      if (this.AllUsers.length > 0)
        this.SelectedUser = this.AllUsers[0];
      if (this.AllRoles.length > 0)
        this.SelectedRole = this.AllRoles[0];
    } finally {
      this.Loading = false;
      this.cdr?.markForCheck();
    }
  }

  private _pendingDeletes: MJResourcePermissionEntity[] = [];
  public DeletePermission(permission: MJResourcePermissionEntity) {
    this._pendingDeletes.push(permission);
    this.ResourcePermissions = this.ResourcePermissions.filter((p) => p !== permission);
    this.markDirty();
  }

  /** @deprecated Use {@link DeletePermission}. */
  public deletePermission(permission: MJResourcePermissionEntity) {
    return this.DeletePermission(permission);
  }

  public OnPermissionLevelChanged(): void {
    this.markDirty();
  }

  private _pendingAdds: MJResourcePermissionEntity[] = [];
  public async AddPermission() {
    const p = this.ProviderToUse;
    const permission = await p.GetEntityObject<MJResourcePermissionEntity>("MJ: Resource Permissions", p.CurrentUser);
    permission.ResourceTypeID = this.ResourceTypeID;
    permission.ResourceRecordID = this.ResourceRecordID;
    permission.Type = this.SelectedType;
    permission.Status = 'Approved';
    permission.PermissionLevel = this.SelectedPermissionLevel;
    if (this.SelectedType === 'User' && this.SelectedUser) {
      permission.UserID = this.SelectedUser.ID;
      permission.Set("User", this.SelectedUser.Name);// set the virtual field for display purposes
    }
    else if (this.SelectedType === 'Role' && this.SelectedRole) { 
      permission.RoleID = this.SelectedRole.ID;
      permission.Set("Role", this.SelectedRole.Name); // set the virtual field for display purposes
    }
    else {
      LogError('Invalid permission type or missing user/role');
      return;
    }
    this.ResourcePermissions = [...this.ResourcePermissions, permission];
    this.markDirty();
  }

  /** @deprecated Use {@link AddPermission}. */
  public async addPermission() {
    return this.AddPermission();
  }

  public PermissionAlreadyExists(): boolean {
    // check to see if the selection that the user currently has in place for the combination of TYPE + either USER or ROLE already exists
    // in our list of permissions
    for (const permission of this.ResourcePermissions) {
      if (permission.Type === this.SelectedType) {
        if (this.SelectedType === 'User' && UUIDsEqual(permission.UserID, this.SelectedUser?.ID)) {
          return true;
        }
        else if (this.SelectedType === 'Role' && UUIDsEqual(permission.RoleID, this.SelectedRole?.ID)) {
          return true;
        }
      }
    }

    // if we get here, then the permission does not already exist
    return false;
  }

  /** @deprecated Use {@link PermissionAlreadyExists}. */
  public permissionAlreadyExists(): boolean {
    return this.PermissionAlreadyExists();
  }

  public async SavePermissions(): Promise<boolean> {
    this.Loading = true;
    this.cdr?.markForCheck();
    try {
      const p = this.ProviderToUse;
      const tg = await p.CreateTransactionGroup();
      for (const permission of this._pendingDeletes) {
        if (permission.IsSaved) {
          // only delete records previously saved, sometimes a user adds a new permission and deletes it before saving it
          permission.TransactionGroup = tg;
          if (!await permission.Delete()) { // we use await here because the promise will resolve before the actual save occurs --- the internals will not call the network until tg.Submit() below
            if (this.ShowUserErrorMessages)
              MJNotificationService.Instance.CreateSimpleNotification('Error saving permissions', 'error', 2500);

            LogError('Error deleting permission record in the transaction group: ' + permission.LatestResult.CompleteMessage);
            return false;
          }
        }
      }

      // next add new permissions by saving them in the transaction group
      for (const permission of this._pendingAdds) {
        if (this._pendingDeletes.includes(permission)) {
          permission.TransactionGroup = tg;
          if (!await permission.Save()) {
            if (this.ShowUserErrorMessages)
              MJNotificationService.Instance.CreateSimpleNotification('Error saving permissions', 'error', 2500);

            LogError('Error saving permission record in the transaction group: ' + permission.LatestResult.CompleteMessage);
            return false;
          }
        }
      }

      // now save the existing permissions
      for (const permission of this.ResourcePermissions) {
        if (!this._pendingDeletes.includes(permission)) {
          permission.TransactionGroup = tg;
          if (!await permission.Save()) {
            if (this.ShowUserErrorMessages)
              MJNotificationService.Instance.CreateSimpleNotification('Error saving permissions', 'error', 2500);

            LogError('Error saving permission record in the transaction group: ' + permission.LatestResult.CompleteMessage);
            return false;
          }
        }
      }

      // now save the changes
      if (await tg.Submit()) {
        this._pendingDeletes = [];
        this._pendingAdds = [];
        this._hasUnsavedEdits = false;
        this.DirtyChange.emit(false);
        const engine = this.GetEngine();
        await engine.RefreshAllItems(); // refresh the permissions cache
        return true;
      }
      else {
        if (this.ShowUserErrorMessages)
          MJNotificationService.Instance.CreateSimpleNotification('Error saving permissions', 'error', 2500);

        LogError('Error saving permissions in the transaction group');
        return false;
      }
    } finally {
      this.Loading = false;
      this.cdr?.markForCheck();
    }
  }

  private markDirty(): void {
    this._hasUnsavedEdits = true;
    this.DirtyChange.emit(true);
    this.cdr?.markForCheck();
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected GetEngine(): ResourcePermissionEngine {
    return <ResourcePermissionEngine>ResourcePermissionEngine.GetProviderInstance(this.ProviderToUse, ResourcePermissionEngine);
  }
}
