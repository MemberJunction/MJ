import { Component, Output, EventEmitter, OnInit, Input, SimpleChanges, OnChanges, ChangeDetectorRef, inject } from '@angular/core';

import { Metadata, RowLevelSecurityFilterInfo, RunView } from '@memberjunction/core';
import { MJEntityPermissionEntity, MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';
import { UUIDsEqual, NormalizeUUID, ExcludeByUUIDs } from '@memberjunction/global';


import { BaseAngularComponent } from '@memberjunction/ng-base-types';

/** Enforcement layer derived from the generated entity union (never hand-copied). */
export type EntityPermissionRLSLayer = MJRowLevelSecurityFilterEntity['EnforcementLayer'];

export interface EntityPermissionRLSBadge {
  readonly FilterName: string;
  readonly Layer: EntityPermissionRLSLayer;
  readonly Label: string;
  readonly Tooltip: string;
  readonly CssClass: string;
  readonly IsWarning: boolean;
}

interface ParsedRLSAnalysis {
  readonly Platforms?: {
    readonly sqlserver?: { readonly Layer?: EntityPermissionRLSLayer; readonly Reasons?: readonly string[] };
    readonly postgresql?: { readonly Layer?: EntityPermissionRLSLayer; readonly Reasons?: readonly string[] };
  };
}
export type EntityPermissionChangedEvent = {
  EntityName: string,
  RoleID: string
  PermissionTypeChanged: 'Read' | 'Create' | 'Update' | 'Delete'
  Value: boolean
  Cancel: boolean
}
 
@Component({
  standalone: false,
  selector: 'mj-entity-permissions-grid',
  templateUrl: './entity-permissions-grid.component.html',
  styleUrls: ['./entity-permissions-grid.component.css']
})
export class EntityPermissionsGridComponent extends BaseAngularComponent implements OnInit, OnChanges {
  @Input() Mode: 'Entity' | 'Role' = 'Entity';
  @Input() EntityName!: string; // used when Mode is 'Entity'
  @Input() RoleName!: string; // used when Mode is 'Role'
  @Input() BottomMargin: number = 0;
  /** Shows the grants without letting them be changed — the server accepts entity-permission writes from Owners only. */
  @Input() ReadOnly = false;

  @Output() PermissionChanged = new EventEmitter<EntityPermissionChangedEvent>();

  public Permissions: MJEntityPermissionEntity[] = [];

  /** @deprecated Use {@link Permissions}. */
  public get permissions(): MJEntityPermissionEntity[] {
    return this.Permissions;
  }
  /** @deprecated Use {@link Permissions}. */
  public set permissions(value: MJEntityPermissionEntity[]) {
    this.Permissions = value;
  }
  public GridHeight: number = 750;

  /** @deprecated Use {@link GridHeight}. */
  public get gridHeight(): number {
    return this.GridHeight;
  }
  /** @deprecated Use {@link GridHeight}. */
  public set gridHeight(value: number) {
    this.GridHeight = value;
  }
  public isLoading: boolean = false;

  /**
   * Role-name lookup keyed by NormalizeUUID(roleID). Built once when roles are
   * available (data load) so {@link getRoleName} is an O(1) Map read per table
   * row instead of an O(roles) UUIDsEqual scan over `md.Roles` every CD cycle.
   */
  private roleNameMap = new Map<string, string>();
  /** O(1) lookup of RLS filter badge metadata keyed by NormalizeUUID(filterID), rebuilt on Refresh(). */
  private rlsBadgeMap = new Map<string, EntityPermissionRLSBadge>();

  constructor() {
    super();
  }

  ngOnInit(): void {
    this.Refresh()
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes.EntityName && !changes.EntityName.isFirstChange()) {
      // If EntityName has changed and it's not the first change (initialization)
      this.Refresh();
    }
  }

  ValidateInputs() {
    if (this.Mode === 'Entity' && (!this.EntityName || this.EntityName.length === 0))
      throw new Error("EntityName is required when Mode is 'Entity'")
    if (this.Mode === 'Role' && (!this.RoleName || this.RoleName.length === 0))
      throw new Error("RoleName is required when Mode is 'Role'")   
  }
  async Refresh() { 
    this.ValidateInputs();
    const startTime = new Date().getTime();
    this.isLoading = true

    const md = this.ProviderToUse;
    this.buildRoleNameMap();
    this.buildRLSBadgeMap();
    const entity = md.Entities.find(e => e.Name === this.EntityName);
    if (this.Mode === 'Entity' && !entity)
      throw new Error("Entity not found: " + this.EntityName)

    const r = md.Roles.find(r => r.Name === this.RoleName);
    if (this.Mode === 'Role' && !r)
      throw new Error("Role not found: " + this.RoleName)

    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const filter: string = this.Mode === 'Entity' ? `EntityID='${entity!.ID}'` : `RoleID='${r!.ID}'`;
    const result = await rv.RunView({
      EntityName: 'MJ: Entity Permissions',
      ExtraFilter: filter,
      OrderBy: 'RoleName ASC, Entity ASC',
      ResultType: 'entity_object'
    })
    if (result.Success) {
      // we have all of the saved permissions now
      // the post-process we need to do now is to see if there are any roles that don't have any existing permissions and if so, we need to create 
      // new permission records for them. We won't actually consider those "Dirty" and save those unless the user actually selects one or more
      // to turn on, we are just doing this to make the grid easy to manage from the user perspective.
      const existingPermissions = <MJEntityPermissionEntity[]>result.Results;
      const roles = md.Roles;

      if (this.Mode === 'Entity') {
        // Set-based, not a nested UUIDsEqual scan: roles x permissions grows with both.
        const rolesWithNoPermissions = ExcludeByUUIDs(roles, existingPermissions.map(p => p.RoleID));
        for (const r of rolesWithNoPermissions) {
          const p = await md.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions')
           
          await p.LoadFromData({
            ID: null,
            Entity: entity!.Name,
            EntityID: entity!.ID,
            RoleID: r!.ID,
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false
          });
          existingPermissions.push(p);
        }
        this.Permissions = existingPermissions;
      }
      else if (this.Mode === 'Role') {
        // for the mode of Role, that means we want to show all entities and their permissions for the given role
        // Set-based, not a nested UUIDsEqual scan: every entity x every permission row.
        const entitiesWithNoPermissions = ExcludeByUUIDs(md.Entities, existingPermissions.map(p => p.EntityID));
        for (const e of entitiesWithNoPermissions) {
          const p = await md.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions')
          
          await p.LoadFromData({
            ID: null,
            Entity: e.Name,
            EntityID: e.ID,
            RoleID: r!.ID,
            RoleName: r!.Name,
            CanRead: false,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false
          });
          existingPermissions.push(p);
        }
        this.Permissions = existingPermissions.sort((a, b) => a.Entity!.localeCompare(b.Entity!));  
      }
    }
    else {
      throw new Error("Error loading entity permissions: " + result.ErrorMessage)
    }
    this.isLoading = false
  }
    

  /**
   * Populates {@link roleNameMap} from the provider's role list. Called on data
   * load so the per-row template binding {@link getRoleName} never scans
   * `md.Roles` during change detection.
   */
  private buildRoleNameMap(): void {
    const md = this.ProviderToUse;
    this.roleNameMap.clear();
    for (const r of md.Roles) {
      this.roleNameMap.set(NormalizeUUID(r.ID), r.Name);
    }
  }

  public GetRoleName(roleID: string): string {
    if (!roleID) return '';
    return this.roleNameMap.get(NormalizeUUID(roleID)) ?? '';
  }

  /** @deprecated Use {@link GetRoleName}. */
  public getRoleName(roleID: string): string {
    return this.GetRoleName(roleID);
  }
  
  /** The outcome of the last Save, shown beside the Save/Cancel buttons; null before any save. */
  public SaveStatus: { Success: boolean; Message: string } | null = null;
  private cdr = inject(ChangeDetectorRef);

  /** Records a save outcome and asks for a render: it settles after an await, outside any template event. */
  private setSaveStatus(success: boolean, message: string): void {
    this.SaveStatus = { Success: success, Message: message };
    this.cdr.markForCheck();
  }

  /**
   * Saves every changed permission in one transaction group. Inside a group Save() only enrols the
   * row, so a false return is a client-side refusal that leaves it out; any refusal aborts before
   * Submit() so nothing is written partially, and a refused Submit() reports the server's reasons.
   */
  public async SavePermissions(): Promise<boolean> {
    const dirty = this.Permissions.filter(p => this.IsPermissionReallyDirty(p));
    if (dirty.length === 0) return true;

    const tg = await this.ProviderToUse.CreateTransactionGroup();
    const refusals: string[] = [];
    for (const p of dirty) {
      p.TransactionGroup = tg;
      if (!await p.Save()) refusals.push(this.describeRefusal(p));
    }
    if (refusals.length === 0 && await tg.Submit()) {
      this.setSaveStatus(true, `Saved ${dirty.length} permission${dirty.length === 1 ? '' : 's'}.`);
      return true;
    }
    const reasons = refusals.length > 0 ? refusals : dirty.map(p => this.describeRefusal(p));
    this.setSaveStatus(false, `Nothing was saved.\n${reasons.join('\n')}`);
    return false;
  }

  private describeRefusal(p: MJEntityPermissionEntity): string {
    const who = this.Mode === 'Entity' ? this.GetRoleName(p.RoleID) : p.Entity;
    return `${who}: ${p.LatestResult?.CompleteMessage || 'refused without a reason'}`;
  }

  /** @deprecated Use {@link SavePermissions}. */
  public async savePermissions(): Promise<boolean> {
    return this.SavePermissions();
  }

  public async CancelEdit() {
    if (this.NumDirtyPermissions > 0) {
      // go through and revert each permission that is REALLY dirty
      this.Permissions.forEach(p => {
        if (this.IsPermissionReallyDirty(p)) {
          p.Revert();
        }
      })
    }
  }

  /** @deprecated Use {@link CancelEdit}. */
  public async cancelEdit() {
    return this.CancelEdit();
  }

  public get NumDirtyPermissions(): number {
    return this.Permissions.filter(p => this.IsPermissionReallyDirty(p)).length;
  }

  protected IsPermissionReallyDirty(p: MJEntityPermissionEntity): boolean {
    if (!p.Dirty)
      return false;
    else if (p.IsSaved)
      return true;
    else
      return p.CanRead || p.CanCreate || p.CanUpdate || p.CanDelete; // if we have a new record, only consider it dirty if at least one permission is true
  }

  public FlipAllPermissions(type: 'Read' | 'Create' | 'Update' | 'Delete') {
    // first, figure out what we have the majority of, if we have more ON, then we will flip to OFF, otherwise we will flip to ON
    let onCount = 0;
    let offCount = 0;
    this.Permissions.forEach(p => {
      if (type === 'Read') {
        if (p.CanRead)
          onCount++;
        else
          offCount++;
      }
      else if (type === 'Create') {
        if (p.CanCreate)
          onCount++;
        else
          offCount++;
      }
      else if (type === 'Update') {
        if (p.CanUpdate)
          onCount++;
        else
          offCount++;
      }
      else if (type === 'Delete') {
        if (p.CanDelete)
          onCount++;
        else
          offCount++;
      }
    })
    const value = offCount > onCount;

    // now set the permission for each permission record
    for (const p of this.Permissions) {
      switch (type) {
        case 'Read':
          p.CanRead = value;
          break;
        case 'Create':
          p.CanCreate = value;
          break;
        case 'Update':
          p.CanUpdate = value;
          break;
        case 'Delete':
          p.CanDelete = value;
          break;
      }
      this.FlipPermission(undefined, p, type, false); // call this function but tell it to NOT actually flip the permission, just to fire the event
    }
  }

  /** @deprecated Use {@link FlipAllPermissions}. */
  public flipAllPermissions(type: 'Read' | 'Create' | 'Update' | 'Delete') {
    return this.FlipAllPermissions(type);
  }

  public RevertRow(event: MouseEvent, permission: MJEntityPermissionEntity) {
    if (this.IsPermissionReallyDirty(permission)) {
      permission.Revert();
      event.stopPropagation(); // don't bubble up to the parent row because that will do something else...
    }
  }

  /** @deprecated Use {@link RevertRow}. */
  public revertRow(event: MouseEvent, permission: MJEntityPermissionEntity) {
    return this.RevertRow(event, permission);
  }

  public FlipRow(permission: MJEntityPermissionEntity) {
    // if 2 or more are on, flip all to off, otherwise flip all to on
    const onCount = (permission.CanRead ? 1 : 0) + (permission.CanCreate ? 1 : 0) + (permission.CanUpdate ? 1 : 0) + (permission.CanDelete ? 1 : 0);
    const newValue = onCount < 2;

    if (permission.CanRead !== newValue) {
      permission.CanRead = newValue;
      this.FlipPermission(undefined, permission, 'Read', false); // fire the event but don't actually flip the permission
    }

    if (permission.CanCreate !== newValue) {
      permission.CanCreate = newValue;
      this.FlipPermission(undefined, permission, 'Create', false); // fire the event but don't actually flip the permission
    }

    if (permission.CanUpdate !== newValue) {
      permission.CanUpdate = newValue;
      this.FlipPermission(undefined, permission, 'Update', false); // fire the event but don't actually flip the permission
    }

    if (permission.CanDelete !== newValue) {
      permission.CanDelete = newValue;
      this.FlipPermission(undefined, permission, 'Delete', false); // fire the event but don't actually flip the permission
    }
  }

  /** @deprecated Use {@link FlipRow}. */
  public flipRow(permission: MJEntityPermissionEntity) {
    return this.FlipRow(permission);
  }

  public FlipPermission(event: MouseEvent | undefined, permission: MJEntityPermissionEntity, type: 'Read' | 'Create' | 'Update' | 'Delete', flipPermission: boolean) {
    if (flipPermission) {
      switch (type) {
        case 'Read':
          permission.CanRead = !permission.CanRead;
          break;
        case 'Create':
          permission.CanCreate = !permission.CanCreate;
          break;
        case 'Update':
          permission.CanUpdate = !permission.CanUpdate;
          break;
        case 'Delete':
          permission.CanDelete = !permission.CanDelete;
          break;
      }
    }
    // always fire the event
    const value = type === 'Read' ? permission.CanRead : type === 'Create' ? permission.CanCreate : type === 'Update' ? permission.CanUpdate : permission.CanDelete;
    this.PermissionChanged.emit({
      EntityName: this.EntityName,
      RoleID: permission.RoleID!,
      PermissionTypeChanged: type,
      Value: value,
      Cancel: false
    })

    if (!flipPermission && event)
      event.stopPropagation();
  }

  /** @deprecated Use {@link FlipPermission}. */
  public flipPermission(event: MouseEvent | undefined, permission: MJEntityPermissionEntity, type: 'Read' | 'Create' | 'Update' | 'Delete', flipPermission: boolean) {
    if (this.ReadOnly) {
      event?.preventDefault();
      return;
    }
    return this.FlipPermission(event, permission, type, flipPermission);
  }

  /**
   * Returns enforcement-layer badge metadata for an attached RLS filter ID, or `null` when
   * no filter is attached to that permission operation.
   */
  public GetRLSBadge(filterId: string | null | undefined): EntityPermissionRLSBadge | null {
    if (!filterId) {
      return null;
    }
    if (this.rlsBadgeMap.size === 0) {
      this.buildRLSBadgeMap();
    }
    return this.rlsBadgeMap.get(NormalizeUUID(filterId)) ?? null;
  }

  private buildRLSBadgeMap(): void {
    this.rlsBadgeMap.clear();
    const filters: readonly RowLevelSecurityFilterInfo[] = this.ProviderToUse?.RowLevelSecurityFilters ?? [];
    for (const f of filters) {
      if (!f?.ID) {
        continue;
      }
      const layer = f.EnforcementLayer ?? null;
      const reasons = this.extractReasons(f.EnforcementAnalysis);
      const label = layer ?? 'RLS';
      const tooltipParts = [`RLS Filter: ${f.Name ?? f.ID}`, `Layer: ${layer ?? 'Not yet analyzed'}`];
      if (reasons.length > 0) {
        tooltipParts.push(...reasons);
      }
      this.rlsBadgeMap.set(NormalizeUUID(f.ID), {
        FilterName: f.Name ?? f.ID,
        Layer: layer,
        Label: label,
        Tooltip: tooltipParts.join('\n'),
        CssClass: this.rlsBadgeCssClass(layer),
        IsWarning: layer === 'Application',
      });
    }
  }

  private extractReasons(analysisJson: string | null | undefined): string[] {
    if (!analysisJson || analysisJson.trim().length === 0) {
      return [];
    }
    try {
      const parsed = JSON.parse(analysisJson) as ParsedRLSAnalysis;
      const lines: string[] = [];
      const add = (platformLabel: string, p?: { readonly Layer?: EntityPermissionRLSLayer; readonly Reasons?: readonly string[] }): void => {
        if (!p?.Layer) return;
        const r = Array.isArray(p.Reasons) && p.Reasons.length > 0 ? `: ${p.Reasons.join(' | ')}` : '';
        lines.push(`${platformLabel} (${p.Layer})${r}`);
      };
      add('SQL Server', parsed.Platforms?.sqlserver);
      add('PostgreSQL', parsed.Platforms?.postgresql);
      return lines;
    } catch {
      return [];
    }
  }

  private rlsBadgeCssClass(layer: EntityPermissionRLSLayer): string {
    switch (layer) {
      case 'Native':
        return 'rls-grid-badge rls-grid-badge--native';
      case 'View':
        return 'rls-grid-badge rls-grid-badge--view';
      case 'Application':
        return 'rls-grid-badge rls-grid-badge--application';
      default:
        return 'rls-grid-badge rls-grid-badge--unknown';
    }
  }
}
