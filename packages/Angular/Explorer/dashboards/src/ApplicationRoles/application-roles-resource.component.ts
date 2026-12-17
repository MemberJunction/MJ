import { Component, OnInit, OnDestroy, AfterViewInit, ChangeDetectorRef, inject } from '@angular/core';
import { RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { BaseEntity, RunView, TransactionGroupBase } from '@memberjunction/core';
import { MJApplicationRoleEntity, ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { MJConfirmOptions, MJConfirmService } from '@memberjunction/ng-ui-components';
import { AgentToolResult, ValidateStringParam } from '../shared/agent-tool-validation';
import {
  ApplicationRoleExportRow,
  BuildApplicationNotFoundError,
  BuildApplicationRolesAgentContext,
  BuildApplicationRolesCsv,
  ResolveApplicationByIdOrName,
} from './application-roles-agent-context';

/**
 * Represents an application's role assignment for display in the grid.
 */
interface ApplicationRoleRow {
  ID: string;
  ApplicationID: string;
  ApplicationName: string;
  RoleID: string;
  RoleName: string;
  CanAccess: boolean;
  CanAdmin: boolean;
  IsDirty: boolean;
  IsNew: boolean;
}

/**
 * Represents an application with its role assignments grouped.
 */
interface ApplicationGroup {
  ApplicationID: string;
  ApplicationName: string;
  Roles: ApplicationRoleRow[];
  Expanded: boolean;
  /**
   * How many role rows the application had when last loaded or saved. Zero means the application
   * is open to every user, so a save that moves this to or from zero changes who can open it.
   */
  SavedRoleCount: number;
}

/** A record queued in the save transaction, with the grid row it came from and a readable summary for errors. */
interface QueuedRoleChange {
  Record: MJApplicationRoleEntity;
  Row: ApplicationRoleRow;
  Description: string;
}

/**
 * Admin dashboard for managing Application Role assignments.
 * Shows which roles can access and administer each application.
 */
@RegisterClass(BaseResourceComponent, 'ApplicationRolesResource')
@Component({
  standalone: false,
  selector: 'mj-application-roles-resource',
  templateUrl: './application-roles-resource.component.html',
  styleUrls: ['./application-roles-resource.component.css']
})
export class ApplicationRolesResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
  ApplicationGroups: ApplicationGroup[] = [];
  AvailableRoles: { ID: string; Name: string }[] = [];

  /** Why the assignments are read-only for this viewer. */
  readonly OwnerOnlyReason = 'Only an Owner can change who may open or administer an application.';

  /** Application roles are Owner-only to write on the server, so only an Owner is offered edits. */
  get CanEdit(): boolean {
    return this.ProviderToUse.CurrentUser?.IsOwner ?? false;
  }
  IsLoading = true;
  IsSaving = false;
  HasUnsavedChanges = false;
  ErrorMessage: string | null = null;
  SuccessMessage: string | null = null;

  /** Application currently selected for inspection (read-only, agent-driven select / inspect). */
  SelectedApplicationId: string | null = null;
  SelectedApplicationName: string | null = null;

  // For the "Add Role" dropdown per application
  SelectedRoleIdToAdd: Map<string, string> = new Map();

  // Compact toolbar search & access-policy filter
  SearchQuery = '';
  AccessFilter: 'all' | 'restricted' | 'open' = 'all';

  get FilteredApplicationGroups(): ApplicationGroup[] {
    const q = this.SearchQuery.trim().toLowerCase();
    const pendingDeleteAppIds = this._pendingDeletes.length > 0
      ? new UUIDSet(this._pendingDeletes.map(d => d.ApplicationID))
      : null;
    return this.ApplicationGroups.filter(g => {
      // Keep an application with unsaved role edits visible while the user is modifying it
      // so adding/removing the last role under a policy filter does not vanish mid-edit.
      const hasUnsavedEdits =
        g.Roles.some(r => r.IsDirty || r.IsNew) ||
        (pendingDeleteAppIds?.Has(g.ApplicationID) ?? false);
      if (!hasUnsavedEdits) {
        if (this.AccessFilter === 'restricted' && g.Roles.length === 0) return false;
        if (this.AccessFilter === 'open' && g.Roles.length > 0) return false;
      }
      if (q && !g.ApplicationName.toLowerCase().includes(q) && !g.Roles.some(r => r.RoleName.toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
  }

  get RestrictedAppCount(): number {
    return this.ApplicationGroups.filter(g => g.Roles.length > 0).length;
  }

  get OpenAppCount(): number {
    return this.ApplicationGroups.filter(g => g.Roles.length === 0).length;
  }

  OnSearchInput(value: string): void {
    this.SearchQuery = value;
    this.cdr.detectChanges();
  }

  private static readonly APP_ROLES_PREFS_KEY = 'mj.admin.appRoles.prefs.v1';

  SetAccessFilter(filter: 'all' | 'restricted' | 'open'): void {
    this.AccessFilter = filter;
    this.persistPreferences();
    this.UpdateQueryParams({ filter: filter === 'all' ? null : filter });
    this.cdr.detectChanges();
  }

  OpenAddRoleEditor(group: ApplicationGroup, event: Event): void {
    event.stopPropagation();
    if (!group.Expanded) {
      this.OnGroupExpandedChange(group, true);
    }
  }

  private readonly confirmService = inject(MJConfirmService);

  constructor(private cdr: ChangeDetectorRef) {
    super();
  }

  override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'App Roles';
  }

  override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-user-shield';
  }

  override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.loadPreferences();
    this.applyQueryParams(this.GetQueryParams());
    await this.loadData();
    this.applyPendingAppExpansion();
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.applyPendingAppExpansion();
    this.cdr.detectChanges();
  }

  private pendingExpandedAppId: string | null = null;

  private applyQueryParams(params: Record<string, string>): void {
    const f = params['filter'];
    if (f === 'all' || f === 'restricted' || f === 'open') {
      this.AccessFilter = f;
    }
    if (params['appId']) {
      this.pendingExpandedAppId = params['appId'];
    }
  }

  private applyPendingAppExpansion(): void {
    if (!this.pendingExpandedAppId) return;
    const target = this.ApplicationGroups.find(g => UUIDsEqual(g.ApplicationID, this.pendingExpandedAppId!));
    if (target) {
      target.Expanded = true;
      this.pendingExpandedAppId = null;
    }
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine?.Instance?.GetSetting(ApplicationRolesResourceComponent.APP_ROLES_PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as { accessFilter?: 'all' | 'restricted' | 'open' } | null;
      if (p?.accessFilter === 'all' || p?.accessFilter === 'restricted' || p?.accessFilter === 'open') {
        this.AccessFilter = p.accessFilter;
      }
    } catch {
      // Fall back cleanly to defaults
    }
  }

  private persistPreferences(): void {
    try {
      UserInfoEngine?.Instance?.SetSettingDebounced(
        ApplicationRolesResourceComponent.APP_ROLES_PREFS_KEY,
        JSON.stringify({ accessFilter: this.AccessFilter })
      );
    } catch {
      // Graceful no-op in isolated tests
    }
  }

  /**
   * After the view initializes, publish the initial agent context and register the read-only client
   * tools the AI agent can invoke against this surface. The ongoing context re-emit happens in
   * {@link loadData} and the UI handlers below, on every meaningful state change.
   */
  ngAfterViewInit(): void {
    this.publishAgentContext();
    this.registerAgentClientTools();
  }

  override ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  /**
   * Load all application role data and available roles.
   */
  async loadData(): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.detectChanges();

    try {
      const md = this.ProviderToUse;
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);

      // Load available roles from metadata
      this.AvailableRoles = md.Roles.map(r => ({ ID: r.ID, Name: r.Name }))
        .sort((a, b) => a.Name.localeCompare(b.Name));

      // Load existing ApplicationRole records
      const result = await rv.RunView<{ ID: string; ApplicationID: string; Application: string; RoleID: string; Role: string; CanAccess: boolean; CanAdmin: boolean }>({
        EntityName: 'MJ: Application Roles',
        ResultType: 'simple',
      });

      if (!result.Success) {
        this.ErrorMessage = result.ErrorMessage || 'Failed to load application roles.';
        this.IsLoading = false;
        this.cdr.detectChanges();
        return;
      }

      // Build grouped structure
      const appMap = new Map<string, ApplicationGroup>();

      // Seed all applications so we can show apps without any role records
      for (const app of md.Applications) {
        appMap.set(app.ID, {
          ApplicationID: app.ID,
          ApplicationName: app.Name,
          Roles: [],
          Expanded: false,
          SavedRoleCount: 0,
        });
      }

      // Populate role assignments
      for (const record of result.Results) {
        const group = appMap.get(record.ApplicationID);
        if (group) {
          group.Roles.push({
            ID: record.ID,
            ApplicationID: record.ApplicationID,
            ApplicationName: group.ApplicationName,
            RoleID: record.RoleID,
            RoleName: record.Role || '',
            CanAccess: record.CanAccess,
            CanAdmin: record.CanAdmin,
            IsDirty: false,
            IsNew: false,
          });
        }
      }

      // Sort roles within each group
      for (const group of appMap.values()) {
        group.Roles.sort((a, b) => a.RoleName.localeCompare(b.RoleName));
        group.SavedRoleCount = group.Roles.length;
      }

      this.ApplicationGroups = Array.from(appMap.values())
        .sort((a, b) => a.ApplicationName.localeCompare(b.ApplicationName));
    } catch (e) {
      this.ErrorMessage = `Error loading data: ${e instanceof Error ? e.message : String(e)}`;
    }

    this.IsLoading = false;
    this.HasUnsavedChanges = false;
    this.cdr.detectChanges();
    this.publishAgentContext();
  }

  /**
   * Toggle the expanded/collapsed state of an application group.
   */
  ToggleGroup(group: ApplicationGroup): void {
    group.Expanded = !group.Expanded;
    this.cdr.detectChanges();
    this.publishAgentContext();
  }

  /**
   * Set an application group's expanded state from the accordion panel's
   * (ExpandedChange) output. Preserves the side-effects of {@link ToggleGroup}
   * (change detection + agent-context re-emit) while taking the explicit value.
   */
  OnGroupExpandedChange(group: ApplicationGroup, expanded: boolean): void {
    group.Expanded = expanded;
    this.UpdateQueryParams({ appId: expanded ? group.ApplicationID : null });
    this.cdr.detectChanges();
    this.publishAgentContext();
  }

  /**
   * Toggle CanAccess for a specific role assignment.
   */
  ToggleCanAccess(row: ApplicationRoleRow): void {
    if (!this.CanEdit) return;
    row.CanAccess = !row.CanAccess;
    row.IsDirty = true;
    this.HasUnsavedChanges = true;
    this.cdr.detectChanges();
  }

  /**
   * Toggle CanAdmin for a specific role assignment.
   */
  ToggleCanAdmin(row: ApplicationRoleRow): void {
    if (!this.CanEdit) return;
    row.CanAdmin = !row.CanAdmin;
    row.IsDirty = true;
    this.HasUnsavedChanges = true;
    this.cdr.detectChanges();
  }

  /**
   * Get roles not yet assigned to a specific application (for the "Add Role" dropdown).
   */
  GetUnassignedRoles(group: ApplicationGroup): { ID: string; Name: string }[] {
    const assignedRoleIds = new Set(group.Roles.map(r => r.RoleID.toLowerCase()));
    return this.AvailableRoles.filter(r => !assignedRoleIds.has(r.ID.toLowerCase()));
  }

  /**
   * Add a new role assignment to an application group.
   */
  AddRole(group: ApplicationGroup): void {
    if (!this.CanEdit) return;
    const roleId = this.SelectedRoleIdToAdd.get(group.ApplicationID);
    if (!roleId) return;

    const role = this.AvailableRoles.find(r => UUIDsEqual(r.ID, roleId));
    if (!role) return;

    group.Roles.push({
      ID: '',
      ApplicationID: group.ApplicationID,
      ApplicationName: group.ApplicationName,
      RoleID: role.ID,
      RoleName: role.Name,
      CanAccess: true,
      CanAdmin: false,
      IsDirty: true,
      IsNew: true,
    });

    group.Roles.sort((a, b) => a.RoleName.localeCompare(b.RoleName));
    this.SelectedRoleIdToAdd.delete(group.ApplicationID);
    this.HasUnsavedChanges = true;
    this.cdr.detectChanges();
  }

  /**
   * Remove a role assignment (marks for deletion on save; removes immediately if new).
   */
  RemoveRole(group: ApplicationGroup, row: ApplicationRoleRow): void {
    if (!this.CanEdit) return;
    const idx = group.Roles.indexOf(row);
    if (idx >= 0) {
      group.Roles.splice(idx, 1);
    }
    // If not new, we need to delete it on save — track via dirty state
    if (!row.IsNew) {
      this._pendingDeletes.push(row);
    }
    this.HasUnsavedChanges = true;
    this.cdr.detectChanges();
  }

  /** Saved rows the user removed; deleted on the next successful save. */
  private _pendingDeletes: ApplicationRoleRow[] = [];

  /**
   * Save every pending change (removals, additions, edits) as one transaction: either all of it is
   * applied or none of it is, and on failure the pending changes stay in place to retry or discard.
   * A save that takes an application from open-to-everyone to role-restricted (or back) asks first.
   */
  async SaveChanges(): Promise<void> {
    if (!this.CanEdit) return;
    if (this.IsSaving || !(await this.confirmAccessChanges())) {
      return;
    }
    this.IsSaving = true;
    this.ErrorMessage = null;
    this.SuccessMessage = null;
    this.cdr.detectChanges();

    try {
      const queued = await this.persistChanges();
      this.markChangesSaved(queued);
      this.SuccessMessage = 'All changes saved successfully.';
    } catch (e: unknown) {
      this.ErrorMessage = `No changes were saved. ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.IsSaving = false;
      this.cdr.detectChanges();
      this.publishAgentContext();
    }
  }

  /**
   * Ask before a save changes who can open an application: adding the first role restricts an
   * open application to that role, and removing the last role opens it to every user.
   * Resolves true when there is no such change or the user confirms it.
   */
  private async confirmAccessChanges(): Promise<boolean> {
    const restricted = this.ApplicationGroups.filter((g) => g.SavedRoleCount === 0 && g.Roles.length > 0).map((g) => g.ApplicationName);
    const opened = this.ApplicationGroups.filter((g) => g.SavedRoleCount > 0 && g.Roles.length === 0).map((g) => g.ApplicationName);
    if (restricted.length === 0 && opened.length === 0) {
      return true;
    }
    return this.confirmService.Confirm(this.buildAccessChangeConfirmation(restricted, opened));
  }

  /** The confirmation prompt naming each application whose access changes, and how. */
  private buildAccessChangeConfirmation(restricted: string[], opened: string[]): MJConfirmOptions {
    const restrictText = restricted.length > 0 ? this.describeRestriction(restricted) : '';
    const openText = opened.length > 0 ? this.describeOpening(opened) : '';
    let title = 'Change who can open these applications?';
    if (opened.length === 0) {
      title = `Restrict access to ${this.formatNameList(restricted)}?`;
    } else if (restricted.length === 0) {
      title = `Open ${this.formatNameList(opened)} to all users?`;
    }
    return {
      title,
      message: restrictText || openText,
      detail: restrictText && openText ? openText : undefined,
      type: 'warning',
      confirmText: 'Save Changes',
      cancelText: 'Keep Editing',
    };
  }

  /** What adding the first role does to applications that are open to every user today. */
  private describeRestriction(names: string[]): string {
    const one = names.length === 1;
    return (
      `${this.formatNameList(names)} ${one ? 'is' : 'are'} open to every user today. ` +
      `Saving adds ${one ? 'its' : 'their'} first role, so only users in the assigned roles ` +
      `will be able to open ${one ? 'it' : 'them'} — everyone else loses access.`
    );
  }

  /** What removing the last role does to role-restricted applications. */
  private describeOpening(names: string[]): string {
    const pronoun = names.length === 1 ? 'it' : 'them';
    return `Removing the last role from ${this.formatNameList(names)} opens ${pronoun} to every authenticated user.`;
  }

  /** "A", "A and B", "A, B and C", or the first three plus "and N more". */
  private formatNameList(names: string[]): string {
    const shown = names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
    return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  }

  /**
   * Queue every pending change in one transaction group and submit it. Removals are queued first so
   * a role removed and re-added in the same edit does not collide with its own saved row.
   * @returns the queued changes, for {@link markChangesSaved}
   * @throws when a record cannot be loaded or queued, or the transaction is rejected
   */
  private async persistChanges(): Promise<QueuedRoleChange[]> {
    const transactionGroup = await this.ProviderToUse.CreateTransactionGroup();
    const queued: QueuedRoleChange[] = [];
    for (const row of this._pendingDeletes) {
      queued.push(await this.queueDelete(transactionGroup, row));
    }
    for (const row of this.ApplicationGroups.flatMap((g) => g.Roles).filter((r) => r.IsDirty)) {
      queued.push(await this.queueSave(transactionGroup, row));
    }
    if (queued.length > 0 && !(await transactionGroup.Submit())) {
      throw new Error(this.describeRejectedChanges(queued));
    }
    return queued;
  }

  /** Load a saved role assignment and queue its deletion. */
  private async queueDelete(transactionGroup: TransactionGroupBase, row: ApplicationRoleRow): Promise<QueuedRoleChange> {
    const description = `removing ${row.RoleName} from ${row.ApplicationName}`;
    const record = await this.loadRoleRecord(row, description);
    record.TransactionGroup = transactionGroup;
    if (!(await record.Delete())) {
      throw new Error(`Could not queue ${description}: ${this.resultMessage(record)}`);
    }
    return { Record: record, Row: row, Description: description };
  }

  /** Queue a new role assignment, or an edit to a saved one. */
  private async queueSave(transactionGroup: TransactionGroupBase, row: ApplicationRoleRow): Promise<QueuedRoleChange> {
    const description = row.IsNew ? `adding ${row.RoleName} to ${row.ApplicationName}` : `updating ${row.RoleName} on ${row.ApplicationName}`;
    let record: MJApplicationRoleEntity;
    if (row.IsNew) {
      record = await this.ProviderToUse.GetEntityObject<MJApplicationRoleEntity>('MJ: Application Roles');
      record.NewRecord();
      record.ApplicationID = row.ApplicationID;
      record.RoleID = row.RoleID;
    } else {
      record = await this.loadRoleRecord(row, description);
    }
    record.CanAccess = row.CanAccess;
    record.CanAdmin = row.CanAdmin;
    record.TransactionGroup = transactionGroup;
    if (!(await record.Save())) {
      throw new Error(`Could not queue ${description}: ${this.resultMessage(record)}`);
    }
    return { Record: record, Row: row, Description: description };
  }

  /** Load the saved record behind a grid row. */
  private async loadRoleRecord(row: ApplicationRoleRow, description: string): Promise<MJApplicationRoleEntity> {
    const record = await this.ProviderToUse.GetEntityObject<MJApplicationRoleEntity>('MJ: Application Roles');
    if (!(await record.Load(row.ID))) {
      throw new Error(`Could not load the role assignment for ${description}: ${this.resultMessage(record)}`);
    }
    return record;
  }

  /** Why the transaction was rejected, from each queued record that reports a failure. */
  private describeRejectedChanges(queued: QueuedRoleChange[]): string {
    const reasons = queued
      .filter((q) => q.Record.LatestResult && !q.Record.LatestResult.Success)
      .map((q) => `${q.Description}: ${this.resultMessage(q.Record)}`);
    return reasons.length > 0
      ? `The server rejected the changes — ${reasons.join('; ')}`
      : 'The server rejected the transaction without reporting a reason for any record.';
  }

  /** The server's reason for a record's latest operation, or a statement that none was given. */
  private resultMessage(record: BaseEntity): string {
    return record.LatestResult?.CompleteMessage?.trim() || 'no reason was reported';
  }

  /** After a successful save: rows take their saved IDs and the grid has no pending changes. */
  private markChangesSaved(queued: QueuedRoleChange[]): void {
    for (const { Record, Row } of queued) {
      if (Row.IsNew) {
        Row.ID = Record.ID;
      }
      Row.IsDirty = false;
      Row.IsNew = false;
    }
    for (const group of this.ApplicationGroups) {
      group.SavedRoleCount = group.Roles.length;
    }
    this._pendingDeletes = [];
    this.HasUnsavedChanges = false;
  }

  /**
   * Discard all unsaved changes and reload data.
   */
  async DiscardChanges(): Promise<void> {
    this._pendingDeletes = [];
    await this.loadData();
  }

  /**
   * Track by function for application groups.
   */
  TrackByAppId(_index: number, group: ApplicationGroup): string {
    return group.ApplicationID;
  }

  /**
   * Track by function for role rows.
   */
  TrackByRoleRow(_index: number, row: ApplicationRoleRow): string {
    return row.IsNew ? `new-${row.RoleID}` : row.ID;
  }

  /**
   * Get the role count label for an application.
   */
  GetRoleCountLabel(group: ApplicationGroup): string {
    if (group.Roles.length === 0) return 'Open Access (no role restrictions)';
    return `${group.Roles.length} role${group.Roles.length === 1 ? '' : 's'} assigned`;
  }

  /**
   * Handle dropdown selection for adding roles.
   */
  OnAddRoleSelect(group: ApplicationGroup, roleId: string): void {
    this.SelectedRoleIdToAdd.set(group.ApplicationID, roleId);
  }

  // ========================================
  // AI AGENT CONTEXT & CLIENT TOOLS
  //
  // 🔒 SAFETY BOUNDARY — Application Roles is a PERMISSION-MUTATING surface. The agent integration is
  // strictly READ-ONLY plus benign UI navigation. The following are DELIBERATELY NOT exposed to the
  // agent, because each writes/grants/revokes access:
  //   - ToggleCanAccess / ToggleCanAdmin (flip a role's access/admin permission)
  //   - AddRole / RemoveRole            (grant / revoke a role assignment)
  //   - SaveChanges / DiscardChanges    (persist or discard permission mutations)
  // Only select / read / filter / navigate / refresh / export capabilities are wired below. Export
  // serializes ONLY the already-visible matrix (no credential, no secret). Do NOT add a mutating
  // tool here — permission changes must originate from an explicit human action in the UI. The
  // published context carries counts, names, and CanAccess/CanAdmin are NEVER streamed into context.
  // ========================================

  /**
   * Publish the current Application Roles state to the AI agent via NavigationService. The shaping
   * lives in the pure {@link buildApplicationRolesAgentContext} helper so it stays unit-testable.
   * Called on init and on every meaningful state change (load, expand/collapse, select).
   */
  private publishAgentContext(): void {
    const selectedGroup = this.SelectedApplicationId
      ? this.ApplicationGroups.find(g => UUIDsEqual(g.ApplicationID, this.SelectedApplicationId!))
      : undefined;
    const context = BuildApplicationRolesAgentContext({
      ApplicationGroupCount: this.ApplicationGroups.length,
      TotalRoleAssignmentCount: this.ApplicationGroups.reduce((sum, g) => sum + g.Roles.length, 0),
      HasUnsavedChanges: this.HasUnsavedChanges,
      IsLoading: this.IsLoading,
      ExpandedApplicationIds: this.ApplicationGroups.filter(g => g.Expanded).map(g => g.ApplicationID),
      ApplicationSummaries: this.ApplicationGroups.map(g => ({
        ApplicationID: g.ApplicationID,
        ApplicationName: g.ApplicationName,
        RoleCount: g.Roles.length,
        Expanded: g.Expanded,
      })),
      SelectedApplicationId: this.SelectedApplicationId,
      SelectedApplicationName: this.SelectedApplicationName,
      SelectedApplicationRoleNames: selectedGroup ? selectedGroup.Roles.map(r => r.RoleName) : [],
      AvailableRoleCount: this.AvailableRoles.length,
    });
    this.navigationService.SetAgentContext(this, context);
  }

  /** Application candidates (id+name) for the tolerant id→name→contains resolver. */
  private applicationCandidates(): { ApplicationID: string; ApplicationName: string }[] {
    return this.ApplicationGroups.map(g => ({ ApplicationID: g.ApplicationID, ApplicationName: g.ApplicationName }));
  }

  /**
   * Register the READ-ONLY client tools the AI agent can invoke against the Application Roles
   * surface. Each handler delegates to a read/navigation method a user interaction would call, and
   * returns `{ Success: true, Data? }` on success or `{ Success: false, ErrorMessage }` on failure.
   * Handlers are tolerant — they never throw. NO mutating tool is registered here (see the SAFETY
   * BOUNDARY comment above).
   */
  private registerAgentClientTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'ToggleApplicationGroup',
        Description: 'Expand or collapse the role assignments for one application (by application ID or name). This only changes the UI expand/collapse state — it does not modify any permissions.',
        ParameterSchema: { type: 'object', properties: { applicationId: { type: 'string', description: 'The application ID or name' } }, required: ['applicationId'] },
        Handler: async (params: Record<string, unknown>) => this.toolToggleApplicationGroup(params),
      },
      {
        Name: 'GetRoleCountForApplication',
        Description: 'Read-only: return the number of roles assigned to one application (by application ID or name), and the names of those roles.',
        ParameterSchema: { type: 'object', properties: { applicationId: { type: 'string', description: 'The application ID or name' } }, required: ['applicationId'] },
        Handler: async (params: Record<string, unknown>) => this.toolGetRoleCountForApplication(params),
      },
      {
        Name: 'SelectApplication',
        Description: 'Read-only: select an application (by application ID or name) to inspect its assigned roles. Expands its group and reports its role names. Does not modify any permission.',
        ParameterSchema: { type: 'object', properties: { applicationId: { type: 'string', description: 'The application ID or name to inspect' } }, required: ['applicationId'] },
        Handler: async (params: Record<string, unknown>) => this.toolSelectApplication(params),
      },
      {
        Name: 'RefreshApplicationRoleData',
        Description: 'Reload the application role assignment data from the server. Discards any unsaved edits in the grid.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.loadData();
          return { Success: true };
        },
      },
      {
        Name: 'ExportApplicationRoles',
        Description: 'Read-only: export the currently displayed application→roles matrix to a CSV download (application, role, can-access, can-admin). Serializes only on-screen data — does not modify anything.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => this.toolExportApplicationRoles(),
      },
    ]);
  }

  /** Resolve an application group by id or name and toggle its expand/collapse state (UI only). */
  private toolToggleApplicationGroup(params: Record<string, unknown>): AgentToolResult & { Data?: Record<string, unknown> } {
    const validated = ValidateStringParam(params['applicationId'], 'applicationId');
    if (!validated.ok) {
      return validated.result;
    }
    const match = ResolveApplicationByIdOrName(validated.value, this.applicationCandidates());
    if (!match) {
      return { Success: false, ErrorMessage: BuildApplicationNotFoundError(validated.value, this.applicationCandidates()) };
    }
    const group = this.ApplicationGroups.find(g => UUIDsEqual(g.ApplicationID, match.ApplicationID))!;
    this.ToggleGroup(group);
    return { Success: true, Data: { ApplicationName: group.ApplicationName, Expanded: group.Expanded } };
  }

  /** Read-only: resolve an application group by id or name and return its assigned-role count + names. */
  private toolGetRoleCountForApplication(params: Record<string, unknown>): AgentToolResult & { Data?: Record<string, unknown> } {
    const validated = ValidateStringParam(params['applicationId'], 'applicationId');
    if (!validated.ok) {
      return validated.result;
    }
    const match = ResolveApplicationByIdOrName(validated.value, this.applicationCandidates());
    if (!match) {
      return { Success: false, ErrorMessage: BuildApplicationNotFoundError(validated.value, this.applicationCandidates()) };
    }
    const group = this.ApplicationGroups.find(g => UUIDsEqual(g.ApplicationID, match.ApplicationID))!;
    return {
      Success: true,
      Data: { ApplicationName: group.ApplicationName, RoleCount: group.Roles.length, RoleNames: group.Roles.slice(0, 25).map(r => r.RoleName) },
    };
  }

  /** Read-only: select an application to inspect (sets selection, expands its group, reports roles). */
  private toolSelectApplication(params: Record<string, unknown>): AgentToolResult & { Data?: Record<string, unknown> } {
    const validated = ValidateStringParam(params['applicationId'], 'applicationId');
    if (!validated.ok) {
      return validated.result;
    }
    const match = ResolveApplicationByIdOrName(validated.value, this.applicationCandidates());
    if (!match) {
      return { Success: false, ErrorMessage: BuildApplicationNotFoundError(validated.value, this.applicationCandidates()) };
    }
    const group = this.ApplicationGroups.find(g => UUIDsEqual(g.ApplicationID, match.ApplicationID))!;
    this.SelectedApplicationId = group.ApplicationID;
    this.SelectedApplicationName = group.ApplicationName;
    if (!group.Expanded) {
      group.Expanded = true;
    }
    this.cdr.detectChanges();
    this.publishAgentContext();
    return {
      Success: true,
      Data: { ApplicationName: group.ApplicationName, RoleCount: group.Roles.length, RoleNames: group.Roles.slice(0, 25).map(r => r.RoleName) },
    };
  }

  /** Read-only: serialize the visible matrix to CSV and trigger a browser download. */
  private toolExportApplicationRoles(): AgentToolResult & { Data?: Record<string, unknown> } {
    const rows: ApplicationRoleExportRow[] = [];
    for (const group of this.ApplicationGroups) {
      if (group.Roles.length === 0) {
        rows.push({ ApplicationName: group.ApplicationName, RoleName: '(open access)', CanAccess: true, CanAdmin: false });
        continue;
      }
      for (const role of group.Roles) {
        rows.push({ ApplicationName: group.ApplicationName, RoleName: role.RoleName, CanAccess: role.CanAccess, CanAdmin: role.CanAdmin });
      }
    }
    const csv = BuildApplicationRolesCsv(rows);
    this.downloadCsv(csv, `application-roles-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.csv`);
    return { Success: true, Data: { RowCount: rows.length } };
  }

  /** Trigger a client-side CSV download. Side-effect-only (no mutation of any record). */
  private downloadCsv(csv: string, fileName: string): void {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}

/** Tree-shaking prevention */
export function LoadApplicationRolesResource(): void {
  // Prevents tree-shaking
}
