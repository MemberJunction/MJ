import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, OnChanges, SimpleChanges, inject, HostListener, ChangeDetectorRef, NgZone } from '@angular/core';

import { FormsModule, ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Metadata, RunView } from '@memberjunction/core';
import { MJUserEntity, MJRoleEntity, MJUserRoleEntity, UserInfoEngine } from '@memberjunction/core-entities';

import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EnrolledRow, ServerRefusalReasons } from '../transaction-group-refusals';
import {
  CanAssignRole,
  CanChangeIdentityFields,
  CanChangeUserAccount,
  CanCreateUsers,
  USER_ADMIN_REASONS,
  UserAdminActor,
} from '../user-admin-permissions';
export interface UserDialogData {
  user?: MJUserEntity;
  mode: 'create' | 'edit';
  availableRoles: MJRoleEntity[];
  /** The signed-in administrator; the dialog locks whatever the server would refuse them. */
  actor?: UserAdminActor | null;
}

/** Form controls holding the user's identity — frozen for every non-Owner, on their own record too. */
const IDENTITY_CONTROLS = ['name', 'email', 'type'] as const;

export interface UserDialogResult {
  action: 'save' | 'cancel';
  user?: MJUserEntity;
}

@Component({
  standalone: false,
  selector: 'mj-user-dialog',
  templateUrl: './user-dialog.component.html',
  styleUrls: ['./user-dialog.component.css']
})
export class UserDialogComponent extends BaseAngularComponent implements OnInit, OnDestroy, OnChanges {
  @Input() Data: UserDialogData | null = null;

  /** @deprecated Use {@link Data}. */
  @Input() set data(value: UserDialogData | null) {
    this.Data = value;
  }
  /** @deprecated Use {@link Data}. */
  get data(): UserDialogData | null {
    return this.Data;
  }
  @Input() Visible = false;

  /** @deprecated Use {@link Visible}. */
  @Input() set visible(value: UserDialogComponent['Visible']) {
    this.Visible = value;
  }
  /** @deprecated Use {@link Visible}. */
  get visible(): UserDialogComponent['Visible'] {
    return this.Visible;
  }
  @Output() Result = new EventEmitter<UserDialogResult>();

  /**
   * @deprecated Use {@link Result}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (result) keeps working. Must stay AFTER Result: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() result = this.Result;

  private fb = inject(FormBuilder);
  private cdr = inject(ChangeDetectorRef);
  private ngZone = inject(NgZone);
  private get metadata() { return this.ProviderToUse; }
  public UserForm: FormGroup;

  /** @deprecated Use {@link UserForm}. */
  public get userForm(): FormGroup {
    return this.UserForm;
  }
  /** @deprecated Use {@link UserForm}. */
  public set userForm(value: FormGroup) {
    this.UserForm = value;
  }
  public isLoading = false;
  public error: string | null = null;
  public SelectedRoleIds = new Set<string>();

  /** @deprecated Use {@link SelectedRoleIds}. */
  public get selectedRoleIds() {
    return this.SelectedRoleIds;
  }
  /** @deprecated Use {@link SelectedRoleIds}. */
  public set selectedRoleIds(value) {
    this.SelectedRoleIds = value;
  }
  public ExistingUserRoles: MJUserRoleEntity[] = [];

  /** @deprecated Use {@link ExistingUserRoles}. */
  public get existingUserRoles(): MJUserRoleEntity[] {
    return this.ExistingUserRoles;
  }
  /** @deprecated Use {@link ExistingUserRoles}. */
  public set existingUserRoles(value: MJUserRoleEntity[]) {
    this.ExistingUserRoles = value;
  }

  constructor() {
    super();
    this.UserForm = this.fb.group({
      // Name is the account's username — often but not necessarily an email address; the
      // database only requires it to be present and to fit NVARCHAR(100).
      name: ['', [Validators.required, Validators.maxLength(100)]],
      firstName: [''],
      lastName: [''],
      email: ['', [Validators.required, Validators.email, Validators.maxLength(100)]],
      title: [''],
      type: ['User', Validators.required],
      isActive: [true]
    });
  }

  private static readonly DRAWER_WIDTH_KEY = 'mj.admin.userDialog.widthPx.v1';
  /** Default right slide-in drawer width in pixels (comfortable 2-column form layout). */
  private static readonly DEFAULT_DRAWER_WIDTH_PX = 560;
  /** Minimum drawer width in pixels so form inputs and role checkboxes remain readable. */
  private static readonly MIN_DRAWER_WIDTH_PX = 400;
  /** Maximum drawer width in pixels so the underlying directory remains visible on desktop. */
  private static readonly MAX_DRAWER_WIDTH_PX = 880;

  public DrawerWidthPx = UserDialogComponent.DEFAULT_DRAWER_WIDTH_PX;
  public IsResizing = false;
  private readonly boundResizeMove = (e: MouseEvent) => this.onResizeMove(e);
  private readonly boundResizeEnd = () => this.onResizeEnd();

  ngOnInit(): void {
    this.loadDrawerWidth();
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Angular keys a change by the name the parent bound, so each input is looked up under both
    // its current name and its deprecated alias.
    const dataChanged = !!(changes['Data'] ?? changes['data']);
    const visibleChanged = !!(changes['Visible'] ?? changes['visible']);

    // Always clear state when data changes to prevent persistence bugs
    if (dataChanged) {
      this.SelectedRoleIds.clear();
      this.ExistingUserRoles = [];
      
      if (this.Data?.user && this.IsEditMode) {
        this.loadUserData();
      } else {
        this.resetForm();
      }
    }
    
    // Reset form when dialog becomes visible and not in edit mode
    if (visibleChanged && this.Visible && !this.IsEditMode) {
      this.resetForm();
    }
  }

  ngOnDestroy(): void {
    this.cleanupResizeListeners();
  }

  private suppressNextBackdropClick = false;

  public get MinDrawerWidthPx(): number {
    return UserDialogComponent.MIN_DRAWER_WIDTH_PX;
  }

  public get MaxDrawerWidthPx(): number {
    return UserDialogComponent.MAX_DRAWER_WIDTH_PX;
  }

  public OnBackdropClick(event: MouseEvent): void {
    if (this.IsResizing || this.suppressNextBackdropClick) {
      this.suppressNextBackdropClick = false;
      return;
    }
    if (event.target === event.currentTarget) {
      this.onCancel();
    }
  }

  public OnResizeStart(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.IsResizing = true;
    this.suppressNextBackdropClick = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    this.ngZone.runOutsideAngular(() => {
      document.addEventListener('mousemove', this.boundResizeMove);
      document.addEventListener('mouseup', this.boundResizeEnd);
    });
  }

  public OnResizeKeydown(event: KeyboardEvent): void {
    const step = event.shiftKey ? 48 : 24;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const maxW = Math.min(UserDialogComponent.MAX_DRAWER_WIDTH_PX, Math.round(vw * 0.92));
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.DrawerWidthPx = Math.min(maxW, this.DrawerWidthPx + step);
      this.persistDrawerWidth();
      this.cdr.markForCheck();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.DrawerWidthPx = Math.max(UserDialogComponent.MIN_DRAWER_WIDTH_PX, this.DrawerWidthPx - step);
      this.persistDrawerWidth();
      this.cdr.markForCheck();
    } else if (event.key === 'Home') {
      event.preventDefault();
      this.OnResizeReset();
    } else if (event.key === 'End') {
      event.preventDefault();
      this.DrawerWidthPx = maxW;
      this.persistDrawerWidth();
      this.cdr.markForCheck();
    }
  }

  public OnResizeReset(): void {
    this.DrawerWidthPx = UserDialogComponent.DEFAULT_DRAWER_WIDTH_PX;
    this.persistDrawerWidth();
    this.cdr.markForCheck();
  }

  private onResizeMove(event: MouseEvent): void {
    if (!this.IsResizing) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const maxW = Math.min(UserDialogComponent.MAX_DRAWER_WIDTH_PX, Math.round(vw * 0.92));
    const next = Math.max(UserDialogComponent.MIN_DRAWER_WIDTH_PX, Math.min(maxW, Math.round(vw - event.clientX)));
    this.DrawerWidthPx = next;
    this.ngZone.run(() => this.cdr.markForCheck());
  }

  private onResizeEnd(): void {
    if (!this.IsResizing) return;
    this.IsResizing = false;
    this.cleanupResizeListeners();
    this.persistDrawerWidth();
    // Clear the backdrop-click suppression after the browser's synthetic click event fires on mouseup.
    setTimeout(() => {
      this.suppressNextBackdropClick = false;
    }, 0);
    this.ngZone.run(() => this.cdr.markForCheck());
  }

  private cleanupResizeListeners(): void {
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.removeEventListener('mousemove', this.boundResizeMove);
    document.removeEventListener('mouseup', this.boundResizeEnd);
  }

  private loadDrawerWidth(): void {
    try {
      const raw = UserInfoEngine?.Instance?.GetSetting(UserDialogComponent.DRAWER_WIDTH_KEY);
      if (!raw) return;
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= UserDialogComponent.MIN_DRAWER_WIDTH_PX && parsed <= UserDialogComponent.MAX_DRAWER_WIDTH_PX) {
        this.DrawerWidthPx = Math.round(parsed);
      }
    } catch {
      // Fallback cleanly to default drawer width
    }
  }

  private persistDrawerWidth(): void {
    try {
      UserInfoEngine?.Instance?.SetSettingDebounced(UserDialogComponent.DRAWER_WIDTH_KEY, String(this.DrawerWidthPx));
    } catch {
      // Graceful no-op when UserInfoEngine is unavailable in tests
    }
  }

  private resetForm(): void {
    this.UserForm.reset({
      name: '',
      firstName: '',
      lastName: '',
      email: '',
      title: '',
      type: 'User',
      isActive: true
    });
    this.SelectedRoleIds.clear();
    this.error = null;
    this.applyFieldLocks();
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscapeKey(event: Event): void {
    if (this.Visible) {
      this.onCancel();
    }
  }

  public get WindowTitle(): string {
    return this.IsEditMode ? 'Edit User' : 'Create New User';
  }

  /** @deprecated Use {@link WindowTitle}. */
  public get windowTitle(): string {
    return this.WindowTitle;
  }

  public get IsEditMode(): boolean {
    return this.Data?.mode === 'edit';
  }

  private get actor(): UserAdminActor | null {
    return this.Data?.actor ?? null;
  }

  /** Whether the account fields may be written at all: creating needs an Owner, editing needs Owner or self. */
  public get CanEditAccount(): boolean {
    return this.IsEditMode ? CanChangeUserAccount(this.actor, this.Data?.user?.ID) : CanCreateUsers(this.actor);
  }

  /** Why some or all account fields are read-only, or null when nothing is locked. */
  public get AccountLockReason(): string | null {
    if (!this.CanEditAccount) return USER_ADMIN_REASONS.ChangeOtherUser;
    if (!CanChangeIdentityFields(this.actor)) return USER_ADMIN_REASONS.FrozenOwnFields;
    return null;
  }

  public readonly RoleLockReason = USER_ADMIN_REASONS.UnheldRole;

  public CanToggleRole(roleId: string): boolean {
    return CanAssignRole(this.actor, roleId);
  }

  /** Disables the controls the server would refuse to write for this administrator. */
  private applyFieldLocks(): void {
    const editAccount = this.CanEditAccount;
    const editIdentity = editAccount && CanChangeIdentityFields(this.actor);
    for (const [name, control] of Object.entries(this.UserForm.controls)) {
      const isIdentity = (IDENTITY_CONTROLS as readonly string[]).includes(name);
      const allowed = isIdentity ? editIdentity : editAccount;
      if (allowed) control.enable({ emitEvent: false });
      else control.disable({ emitEvent: false });
    }
  }

  /** @deprecated Use {@link IsEditMode}. */
  public get isEditMode(): boolean {
    return this.IsEditMode;
  }

  private async loadUserData(): Promise<void> {
    if (!this.Data?.user) return;

    const user = this.Data.user;
    this.UserForm.patchValue({
      name: user.Name,
      firstName: user.FirstName,
      lastName: user.LastName,
      email: user.Email,
      title: user.Title,
      type: user.Type,
      isActive: user.IsActive
    });
    this.applyFieldLocks();
    // Surface any field that is already invalid, so a disabled Save button always has a visible reason.
    this.markFormGroupTouched(this.UserForm);

    // Load existing user roles
    await this.loadExistingUserRoles(user.ID);
  }

  private async loadExistingUserRoles(userId: string): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJUserRoleEntity>({
        EntityName: 'MJ: User Roles',
        ExtraFilter: `UserID='${userId}'`,
        ResultType: 'entity_object'
      });

      // The dialog may have been reopened for another user while this load was in flight
      if (!UUIDsEqual(this.Data?.user?.ID, userId)) return;

      if (result.Success && result.Results) {
        this.ExistingUserRoles = result.Results;
        // Pre-select existing roles
        for (const userRole of this.ExistingUserRoles) {
          this.SelectedRoleIds.add(userRole.RoleID);
        }
        // The roles arrive after the dialog has rendered, and adding to a Set is not a change
        // Angular sees; without an explicit pass the cards stay unchecked until the next click.
        this.cdr.detectChanges();
      }
    } catch (error) {
      console.warn('Failed to load existing user roles:', error);
    }
  }

  public OnRoleToggle(roleId: string, event: Event): void {
    event.stopPropagation();
    if (!this.CanToggleRole(roleId)) return;
    const checkbox = event.target as HTMLInputElement;
    if (checkbox.checked) {
      this.SelectedRoleIds.add(roleId);
    } else {
      this.SelectedRoleIds.delete(roleId);
    }
  }

  /** @deprecated Use {@link OnRoleToggle}. */
  public onRoleToggle(roleId: string, event: Event): void {
    return this.OnRoleToggle(roleId, event);
  }

  public ToggleRole(roleId: string): void {
    if (!this.CanToggleRole(roleId)) return;
    if (this.SelectedRoleIds.has(roleId)) {
      this.SelectedRoleIds.delete(roleId);
    } else {
      this.SelectedRoleIds.add(roleId);
    }
  }

  /** @deprecated Use {@link ToggleRole}. */
  public toggleRole(roleId: string): void {
    return this.ToggleRole(roleId);
  }

  public async OnSubmit(): Promise<void> {
    if (this.UserForm.invalid) {
      this.markFormGroupTouched(this.UserForm);
      return;
    }

    this.isLoading = true;
    this.error = null;

    try {
      let user: MJUserEntity;

      if (this.IsEditMode && this.Data?.user) {
        // Edit existing user
        user = this.Data.user;
      } else {
        // Create new user
        user = await this.metadata.GetEntityObject<MJUserEntity>('MJ: Users');
        user.NewRecord();
      }

      // Locked controls are disabled, and a disabled control is missing from `.value` — read them
      // all, and leave the record untouched when this administrator may not change it at all.
      if (this.CanEditAccount) {
        const formValue = this.UserForm.getRawValue();
        user.Name = formValue.name;
        user.FirstName = formValue.firstName;
        user.LastName = formValue.lastName;
        user.Email = formValue.email;
        user.Title = formValue.title;
        user.Type = formValue.type;
        user.IsActive = formValue.isActive;

        if (!await user.Save()) {
          throw new Error(user.LatestResult?.Message || 'Failed to save user');
        }
      }

      // Handle role assignments
      await this.updateUserRoles(user.ID);

      this.Result.emit({ action: 'save', user });

    } catch (error: unknown) {
      console.error('Error saving user:', error);
      // The edit dialog writes onto the list's own entity; undo whatever did not save so the list
      // never shows values the database does not hold. A no-op after a successful save.
      if (this.IsEditMode) this.Data?.user?.Revert();
      this.ngZone.run(() => {
        this.error = error instanceof Error ? error.message : 'An unexpected error occurred';
        this.cdr.markForCheck();
      });
    } finally {
      this.ngZone.run(() => {
        this.isLoading = false;
        this.cdr.markForCheck();
      });
    }
  }

  /** @deprecated Use {@link OnSubmit}. */
  public async onSubmit(): Promise<void> {
    return this.OnSubmit();
  }

  private async updateUserRoles(userId: string): Promise<void> {
    try {
      // Get current role IDs from existing UserRole entities
      const existingRoleIds = new Set(this.ExistingUserRoles.map(ur => ur.RoleID));

      // Determine roles to add and remove
      const rolesToAdd = Array.from(this.SelectedRoleIds).filter(roleId => !existingRoleIds.has(roleId));
      const rolesToRemove = this.ExistingUserRoles.filter(userRole => !this.SelectedRoleIds.has(userRole.RoleID));

      if (rolesToAdd.length === 0 && rolesToRemove.length === 0) {
        return;
      }

      // Batch all role deletes and adds into one transactional GraphQL call
      const tg = await this.metadata.CreateTransactionGroup();

      // Each Delete()/Save() only ENROLS the row in the group; the write is deferred to Submit().
      // A false return therefore means the row was refused CLIENT-side and never enrolled — so
      // submitting anyway writes a PARTIAL change, or an empty one whose Submit() returns true for
      // having nothing to do, and either way the dialog closes reporting success. Same rule and
      // same reason as `UserManagementComponent.executeBulkRoleAssign`, where the transaction-group
      // semantics — and why the server-side #4282 guard is NOT what this catches — are set out in full.
      const refusals: string[] = [];
      // Enrolled rows are kept so the SERVER's reason can be read back off them below; without
      // that, the reason #4309 puts on LatestResult has nobody left to read it.
      const enrolled: EnrolledRow[] = [];

      for (const userRole of rolesToRemove) {
        userRole.TransactionGroup = tg;
        if (!await userRole.Delete()) {
          refusals.push(`Remove ${this.describeRole(userRole.RoleID)}: ${userRole.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        else {
          enrolled.push({ Label: `Remove ${this.describeRole(userRole.RoleID)}`, Entity: userRole });
        }
      }

      for (const roleId of rolesToAdd) {
        const userRole = await this.metadata.GetEntityObject<MJUserRoleEntity>('MJ: User Roles');
        userRole.NewRecord();
        userRole.UserID = userId;
        userRole.RoleID = roleId;
        userRole.TransactionGroup = tg;
        if (!await userRole.Save()) {
          refusals.push(`Add ${this.describeRole(roleId)}: ${userRole.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        else {
          enrolled.push({ Label: `Add ${this.describeRole(roleId)}`, Entity: userRole });
        }
      }

      if (refusals.length > 0) {
        // Nothing was written: the refused rows never enrolled, and the rest are still only queued
        // because Submit() is not reached.
        throw new Error(`Failed to update user roles — no role changes were made.\n${refusals.join('\n')}`);
      }

      if (!await tg.Submit()) {
        // Every row enrolled, so this is a SERVER-side refusal (or a rollback). Since #4309 the
        // server says which row and why, and that reason is now on each entity's LatestResult.
        const reasons = ServerRefusalReasons(enrolled);
        throw new Error(reasons.length > 0
          ? `Failed to update user roles — all changes have been rolled back.\n${reasons.join('\n')}`
          : 'Failed to update user roles — all changes have been rolled back');
      }
    } catch (error) {
      console.error('Error updating user roles:', error);
      throw error;
    }
  }

  /** Names a role for a refusal message; falls back to the ID when the catalog has no match. */
  private describeRole(roleId: string): string {
    return this.Data?.availableRoles.find(r => UUIDsEqual(r.ID, roleId))?.Name ?? roleId;
  }

  public onCancel(): void {
    this.Result.emit({ action: 'cancel' });
  }

  private markFormGroupTouched(formGroup: FormGroup): void {
    Object.keys(formGroup.controls).forEach(key => {
      const control = formGroup.get(key);
      control?.markAsTouched();
    });
  }
}