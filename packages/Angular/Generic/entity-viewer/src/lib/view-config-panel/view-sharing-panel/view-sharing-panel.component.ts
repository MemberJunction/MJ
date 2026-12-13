import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnInit,
  Output,
  SimpleChanges,
  ViewChild,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { RunView } from '@memberjunction/core';
import {
  MJResourcePermissionEntity,
  MJUserViewEntityExtended,
  ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { ResourcePermissionsComponent } from '@memberjunction/ng-resource-permissions';

/**
 * In-memory permission grant staged before a new User View receives its persistent ID.
 */
export interface StagedViewPermissionGrant {
  Type: 'Role' | 'User';
  RoleID?: string | null;
  UserID?: string | null;
  DisplayLabel: string;
  PermissionLevel: 'View' | 'Edit' | 'Owner';
}

const USER_VIEWS_RESOURCE_TYPE_NAME = 'User Views';
const UI_ROLE_NAME = 'UI';

/**
 * Sharing panel for `MJ: User Views` hosted inside View Studio and view sharing dialogs.
 *
 * Responsibilities:
 * - Resolves the `'User Views'` resource type metadata dynamically.
 * - Guards `<mj-resource-permissions>` so it never mounts before `ViewEntity?.ID` exists
 *   (preventing uninitialized-ID errors during view creation).
 * - Stages grants in memory before first save and persists them via {@link ApplyStagedGrants}.
 * - Automatically synchronizes `IsShared = true` whenever at least one `Approved` resource
 *   permission grant exists so database RLS policies allow granted recipients to read the view.
 * - Provides a one-click `'UI'` Role grant action for workspace-wide sharing.
 */
@Component({
  standalone: false,
  selector: 'mj-view-sharing-panel',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="view-sharing-panel" data-testid="view-sharing-panel">
      <div class="sharing-summary-card" [class.sharing-summary-card--shared]="IsShared">
        <div class="sharing-summary-header">
          <div class="sharing-icon-badge" [class.shared]="IsShared">
            <i [class]="IsShared ? 'fa-solid fa-users' : 'fa-solid fa-lock'" aria-hidden="true"></i>
          </div>
          <div class="sharing-summary-copy">
            <h4 class="sharing-title">
              <span>{{ IsShared ? 'Shared View Visibility Enabled' : 'Private View' }}</span>
              @if (ApprovedGrantCount > 0) {
                <span class="sharing-count-pill">{{ ApprovedGrantCount }} {{ ApprovedGrantCount === 1 ? 'grant' : 'grants' }}</span>
              }
            </h4>
            <p class="sharing-subtitle">
              @if (ApprovedGrantCount > 0) {
                {{ ApprovedGrantCount }} approved grant{{ ApprovedGrantCount === 1 ? '' : 's' }} active — view visibility is automatically enabled for recipients.
              } @else if (StagedGrants.length > 0) {
                {{ StagedGrants.length }} grant{{ StagedGrants.length === 1 ? '' : 's' }} staged — will be applied automatically when you save this view.
              } @else {
                Grant explicit User or Role permissions below, or share with the standard UI role in one click.
              }
            </p>
          </div>
          <div class="sharing-quick-actions">
            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              data-testid="share-ui-role-btn"
              [disabled]="!CanEdit || IsWorking || HasUiRoleGrant"
              (click)="ShareWithUiRole()">
              <i class="fa-solid fa-user-check" aria-hidden="true"></i>
              <span>{{ HasUiRoleGrant ? 'UI Role Shared' : 'Share with UI Role' }}</span>
            </button>
          </div>
        </div>
      </div>

      @if (!ViewEntity?.ID) {
        <div class="sharing-presave-banner" data-testid="sharing-presave-notice" role="status">
          <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
          <span>
            Save this view once to unlock fine-grained user/role picker controls, or use
            <strong>Share with UI Role</strong> now to stage access for creation.
          </span>
        </div>

        @if (StagedGrants.length > 0) {
          <div class="staged-grants-list" data-testid="staged-grants-list">
            @for (grant of StagedGrants; track grant.DisplayLabel + ':' + $index) {
              <div class="staged-grant-chip">
                <i class="fa-solid fa-shield-check" aria-hidden="true"></i>
                <span>{{ grant.DisplayLabel }} ({{ grant.PermissionLevel }})</span>
                @if (CanEdit) {
                  <button
                    mjButton
                    type="button"
                    Variant="icon"
                    Size="sm"
                    AriaLabel="Remove staged grant"
                    (click)="RemoveStagedGrant($index)">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                  </button>
                }
              </div>
            }
          </div>
        }
      } @else if (ResourceTypeId) {
        <div class="resource-permissions-host" data-testid="resource-permissions-host">
          <mj-resource-permissions
            #resourcePermissionsRef
            [Provider]="Provider"
            [ResourceTypeID]="ResourceTypeId"
            [ResourceRecordID]="ViewEntity!.ID"
            [ShowSaveButton]="false"
            [AllowAddPermissions]="CanEdit"
            [AllowEditPermissions]="CanEdit"
            [AllowDeletePermissions]="CanEdit"
            (DirtyChange)="OnResourcePermissionsDirtyChange($event)">
          </mj-resource-permissions>

          @if (CanEdit && HasPendingAccessChanges) {
            <div class="sharing-persist-bar" role="status">
              <span class="sharing-persist-hint">
                <i class="fa-solid fa-circle-dot" aria-hidden="true"></i>
                <span>Unsaved permission changes — apply now or click <strong>Save Changes</strong> below.</span>
              </span>
              <button
                mjButton
                type="button"
                Variant="primary"
                Size="sm"
                data-testid="save-sharing-permissions-btn"
                [disabled]="IsWorking"
                (click)="SavePermissionsAndSync()">
                <i [class]="IsWorking ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-check'" aria-hidden="true"></i>
                <span>{{ IsWorking ? 'Applying...' : 'Apply Access Changes' }}</span>
              </button>
            </div>
          }
        </div>
      } @else {
        <div class="sharing-loading-state">
          <mj-loading text="Loading sharing configuration..." size="small"></mj-loading>
        </div>
      }
    </div>
  `,
  styles: [`
    .view-sharing-panel {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .sharing-summary-card {
      padding: 14px 16px;
      border: 1px solid var(--mj-border-default);
      border-radius: 10px;
      background: var(--mj-bg-surface-card);
    }
    .sharing-summary-card--shared {
      border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
      background: color-mix(in srgb, var(--mj-brand-primary) 4%, var(--mj-bg-surface-card));
    }
    .sharing-summary-header {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .sharing-icon-badge {
      width: 36px;
      height: 36px;
      border-radius: 9px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      flex-shrink: 0;
    }
    .sharing-icon-badge.shared {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
      color: var(--mj-brand-primary);
    }
    .sharing-summary-copy {
      flex: 1 1 240px;
      min-width: 0;
    }
    .sharing-title {
      margin: 0 0 3px 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .sharing-count-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }
    .sharing-subtitle {
      margin: 0;
      font-size: 12.5px;
      color: var(--mj-text-muted);
      line-height: 1.45;
    }
    .sharing-quick-actions {
      display: flex;
      align-items: center;
      flex-shrink: 0;
      margin-left: auto;
    }
    .sharing-presave-banner {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      font-size: 13px;
    }
    .sharing-presave-banner i {
      color: var(--mj-status-info);
      flex-shrink: 0;
    }
    .staged-grants-list {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .staged-grant-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-text-primary);
      font-size: 12px;
      font-weight: 500;
    }
    .resource-permissions-host {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .sharing-persist-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 14px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
      background: color-mix(in srgb, var(--mj-brand-primary) 6%, var(--mj-bg-surface-card));
    }
    .sharing-persist-hint {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      color: var(--mj-text-secondary);
    }
    .sharing-persist-hint i {
      color: var(--mj-brand-primary);
      font-size: 10px;
    }
    .sharing-loading-state {
      padding: 20px;
      display: flex;
      justify-content: center;
    }
  `],
})
export class ViewSharingPanelComponent extends BaseAngularComponent implements OnInit, OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('resourcePermissionsRef') protected resourcePermissionsRef?: ResourcePermissionsComponent;

  /** Target User View entity (may be `null` before first save). */
  @Input() ViewEntity: MJUserViewEntityExtended | null = null;

  /** Current shared visibility toggle synced with Approved grants. */
  @Input() IsShared = false;

  /** Whether the user is allowed to edit permissions on this view. */
  @Input() CanEdit = true;

  /** Emitted whenever `IsShared` changes (e.g., automatically set true when Approved grants exist). */
  @Output() IsSharedChange = new EventEmitter<boolean>();

  /** Emitted after persisted permissions are saved or updated. */
  @Output() PermissionsChanged = new EventEmitter<void>();

  /** Emitted whenever pre-save staged grants change. */
  @Output() StagedGrantsChange = new EventEmitter<StagedViewPermissionGrant[]>();

  /** Resolved `MJ: Resource Types` ID for `'User Views'`. */
  public ResourceTypeId: string | null = null;

  /** Resolved `'UI'` Role ID for 1-click sharing. */
  public UiRoleId: string | null = null;

  /** Pre-save staged grants held in memory until the view receives an ID. */
  public StagedGrants: StagedViewPermissionGrant[] = [];

  /** Number of active Approved permission grants on the saved view. */
  public ApprovedGrantCount = 0;

  /** True when the `'UI'` role already has an active or staged grant. */
  public HasUiRoleGrant = false;

  /** Busy state during async role resolution or save calls. */
  public IsWorking = false;

  /** True when `<mj-resource-permissions>` has local unsaved permission edits. */
  public HasPendingAccessChanges = false;

  public OnResourcePermissionsDirtyChange(isDirty: boolean): void {
    this.HasPendingAccessChanges = isDirty;
    this.cdr.markForCheck();
  }

  async ngOnInit(): Promise<void> {
    await this.loadMetadataAndSync();
  }

  async ngOnChanges(changes: SimpleChanges): Promise<void> {
    if (changes['ViewEntity']) {
      const prevView = changes['ViewEntity'].previousValue as MJUserViewEntityExtended | null | undefined;
      const currView = changes['ViewEntity'].currentValue as MJUserViewEntityExtended | null | undefined;
      const prevId = prevView?.ID ?? null;
      const currId = currView?.ID ?? null;
      const identityChanged =
        (prevId !== null || currId !== null) &&
        !(prevId !== null && currId !== null && UUIDsEqual(prevId, currId));
      if (identityChanged) {
        this.StagedGrants = [];
        this.HasUiRoleGrant = false;
        this.ApprovedGrantCount = 0;
        this.HasPendingAccessChanges = false;
        this.StagedGrantsChange.emit([]);
      }
    }
    if (changes['ViewEntity'] || changes['Provider']) {
      await this.loadMetadataAndSync();
    }
  }

  /**
   * Synchronously reports whether this view currently has at least one staged or approved
   * permission grant (including unsaved additions inside `<mj-resource-permissions>`), so
   * `ViewSaveEvent.IsShared` can be set accurately before `view.Save()` runs.
   */
  public HasPendingOrApprovedGrants(): boolean {
    if (this.StagedGrants.length > 0) {
      return true;
    }
    if (this.resourcePermissionsRef?.ResourcePermissions) {
      return this.resourcePermissionsRef.ResourcePermissions.some((p) => p.Status === 'Approved');
    }
    return this.ApprovedGrantCount > 0;
  }

  /**
   * Grants `'View'` permission to the `'UI'` Role in one click, automatically syncing
   * `IsShared = true`. If the view is unsaved (`!ViewEntity?.ID`), stages the grant in memory
   * until {@link ApplyStagedGrants} runs right after save.
   */
  public async ShareWithUiRole(): Promise<boolean> {
    if (!this.CanEdit || this.HasUiRoleGrant) {
      return false;
    }

    await this.ensureMetadataLoaded();
    if (!this.UiRoleId) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        'Could not resolve the UI Role to share this view.',
        'warning',
        3500
      );
      return false;
    }

    if (!this.ViewEntity?.ID) {
      this.StagedGrants = [
        ...this.StagedGrants,
        {
          Type: 'Role',
          RoleID: this.UiRoleId,
          DisplayLabel: 'UI Role',
          PermissionLevel: 'View',
        },
      ];
      this.HasUiRoleGrant = true;
      this.syncIsSharedFlag(true);
      this.StagedGrantsChange.emit([...this.StagedGrants]);
      this.cdr.markForCheck();
      return true;
    }

    return await this.createApprovedGrant(this.ViewEntity.ID, {
      Type: 'Role',
      RoleID: this.UiRoleId,
      DisplayLabel: 'UI Role',
      PermissionLevel: 'View',
    });
  }

  /** Removes a pre-save staged grant by index. */
  public RemoveStagedGrant(index: number): void {
    this.StagedGrants = this.StagedGrants.filter((_, idx) => idx !== index);
    this.HasUiRoleGrant = this.StagedGrants.some(
      (g) => this.UiRoleId != null && UUIDsEqual(g.RoleID, this.UiRoleId)
    );
    this.StagedGrantsChange.emit([...this.StagedGrants]);
    this.cdr.markForCheck();
  }

  /**
   * Saves any pending edits inside `<mj-resource-permissions>` and synchronizes `IsShared = true`
   * whenever at least one `Approved` permission grant exists.
   */
  public async SavePermissionsAndSync(): Promise<boolean> {
    if (!this.ViewEntity?.ID) {
      return true;
    }

    this.IsWorking = true;
    this.cdr.markForCheck();
    try {
      let ok = true;
      if (this.resourcePermissionsRef) {
        ok = await this.resourcePermissionsRef.SavePermissions();
      }
      if (ok) {
        this.HasPendingAccessChanges = false;
        await this.refreshApprovedGrantsState(this.ViewEntity.ID);
        this.PermissionsChanged.emit();
      }
      return ok;
    } finally {
      this.IsWorking = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Flushes any in-memory {@link StagedGrants} to `MJ: Resource Permissions` once a newly
   * created User View receives its ID, syncing `IsShared = true` when grants were applied.
   */
  public async ApplyStagedGrants(viewId: string): Promise<boolean> {
    if (!viewId || this.StagedGrants.length === 0) {
      return true;
    }
    await this.ensureMetadataLoaded();
    const pending = [...this.StagedGrants];
    let allSucceeded = true;

    for (const grant of pending) {
      const ok = await this.createApprovedGrant(viewId, grant);
      if (!ok) {
        allSucceeded = false;
      }
    }

    if (allSucceeded) {
      this.StagedGrants = [];
      this.StagedGrantsChange.emit([]);
      this.syncIsSharedFlag(true);
    }
    this.cdr.markForCheck();
    return allSucceeded;
  }

  private async createApprovedGrant(
    viewId: string,
    grant: StagedViewPermissionGrant
  ): Promise<boolean> {
    if (!this.ResourceTypeId) {
      return false;
    }
    const provider = this.ProviderToUse;
    const user = provider.CurrentUser;
    if (!user) {
      return false;
    }

    this.IsWorking = true;
    this.cdr.markForCheck();
    try {
      const entity = await provider.GetEntityObject<MJResourcePermissionEntity>(
        'MJ: Resource Permissions',
        user
      );
      entity.ResourceTypeID = this.ResourceTypeId;
      entity.ResourceRecordID = viewId;
      entity.Type = grant.Type;
      entity.RoleID = grant.Type === 'Role' ? (grant.RoleID ?? null) : null;
      entity.UserID = grant.Type === 'User' ? (grant.UserID ?? null) : null;
      entity.PermissionLevel = grant.PermissionLevel;
      entity.Status = 'Approved';

      const saved = await entity.Save();
      if (!saved) {
        MJNotificationService.Instance?.CreateSimpleNotification(
          `Failed to save sharing permission: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          'error',
          3500
        );
        return false;
      }

      const engine = ResourcePermissionEngine.GetProviderInstance(
        provider,
        ResourcePermissionEngine
      ) as ResourcePermissionEngine;
      await engine.RefreshAllItems();
      await this.refreshApprovedGrantsState(viewId);
      this.PermissionsChanged.emit();
      return true;
    } finally {
      this.IsWorking = false;
      this.cdr.markForCheck();
    }
  }

  private async loadMetadataAndSync(): Promise<void> {
    await this.ensureMetadataLoaded();
    if (this.ViewEntity?.ID) {
      await this.refreshApprovedGrantsState(this.ViewEntity.ID);
    } else {
      this.ApprovedGrantCount = 0;
      this.HasUiRoleGrant = this.StagedGrants.some(
        (g) => this.UiRoleId != null && UUIDsEqual(g.RoleID, this.UiRoleId)
      );
    }
    this.cdr.markForCheck();
  }

  private async ensureMetadataLoaded(): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider) {
      return;
    }

    try {
      const engine = ResourcePermissionEngine.GetProviderInstance(
        provider,
        ResourcePermissionEngine
      ) as ResourcePermissionEngine;
      await engine.Config(false, provider.CurrentUser, provider);
      const resourceType = engine.ResourceTypes?.find(
        (rt) => rt.Name?.trim().toLowerCase() === USER_VIEWS_RESOURCE_TYPE_NAME.toLowerCase()
      );
      if (resourceType?.ID) {
        this.ResourceTypeId = resourceType.ID;
      }
      const uiRole = provider.Roles?.find(
        (r) => r.Name?.trim().toLowerCase() === UI_ROLE_NAME.toLowerCase()
      );
      if (uiRole?.ID) {
        this.UiRoleId = uiRole.ID;
      }
    } catch {
      // Fall back to direct RunView queries when engine metadata is unavailable in lightweight contexts.
    }

    if (!this.ResourceTypeId || !this.UiRoleId) {
      const rv = RunView.FromMetadataProvider(provider);
      if (!this.ResourceTypeId) {
        const rtRes = await rv.RunView<{ ID: string; Name: string }>({
          EntityName: 'MJ: Resource Types',
          ExtraFilter: `Name = '${USER_VIEWS_RESOURCE_TYPE_NAME}'`,
          ResultType: 'simple',
        });
        if (rtRes.Success && rtRes.Results.length > 0) {
          this.ResourceTypeId = rtRes.Results[0].ID;
        }
      }
      if (!this.UiRoleId) {
        const roleRes = await rv.RunView<{ ID: string; Name: string }>({
          EntityName: 'MJ: Roles',
          ExtraFilter: `Name = '${UI_ROLE_NAME}'`,
          ResultType: 'simple',
        });
        if (roleRes.Success && roleRes.Results.length > 0) {
          this.UiRoleId = roleRes.Results[0].ID;
        }
      }
    }
  }

  private async refreshApprovedGrantsState(viewId: string): Promise<void> {
    const permissions = this.collectActivePermissions(viewId);
    const approved = permissions.filter((p) => p.Status === 'Approved');
    this.ApprovedGrantCount = approved.length;
    this.HasUiRoleGrant =
      this.UiRoleId != null &&
      approved.some((p) => p.Type === 'Role' && UUIDsEqual(p.RoleID, this.UiRoleId));

    if (this.ApprovedGrantCount > 0 && !this.IsShared) {
      this.syncIsSharedFlag(true);
    }
  }

  private collectActivePermissions(viewId: string): MJResourcePermissionEntity[] {
    if (this.resourcePermissionsRef?.ResourcePermissions?.length) {
      return this.resourcePermissionsRef.ResourcePermissions;
    }
    if (!this.ResourceTypeId) {
      return [];
    }
    try {
      const engine = ResourcePermissionEngine.GetProviderInstance(
        this.ProviderToUse,
        ResourcePermissionEngine
      ) as ResourcePermissionEngine;
      return engine.Permissions.filter(
        (p) =>
          UUIDsEqual(p.ResourceTypeID, this.ResourceTypeId) &&
          UUIDsEqual(p.ResourceRecordID, viewId)
      );
    } catch {
      return [];
    }
  }

  private syncIsSharedFlag(shared: boolean): void {
    if (this.IsShared !== shared) {
      this.IsShared = shared;
      this.IsSharedChange.emit(shared);
    }
  }
}
