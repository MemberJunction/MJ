import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import {
  BaseEntity,
  CompositeKey,
  IMetadataProvider,
  LogError,
  RunView,
} from '@memberjunction/core';
import {
  DeserializeOverrideFieldValue,
  MJMetadataOverrideEntity,
  ResourceData,
  UserCanManageMetadataOverrides,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import {
  ADMIN_METADATA_OVERRIDES_TABS,
  BuildAdminMetadataOverridesAgentContext,
  IsValidAdminMetadataOverridesTab,
  type AdminMetadataOverridesTab,
} from './admin-metadata-overrides-agent-context';
import {
  BuildOverrideLayerTopology,
  BuildOverrideValueDiff,
  FormatAdminOverrideLayerLabel,
  IsNeedsAttentionOverrideStatus,
  type OverrideLayerChainNode,
  type OverrideValueDiffResult,
} from './metadata-override-diff';

const ADMIN_OVERRIDES_PREFS_KEY = 'AdminMetadataOverrides.UserPreferences';

const APPLY_METADATA_OVERRIDES_MUTATION = `
  mutation ApplyMetadataOverrides {
    ApplyMetadataOverrides {
      Success
      AppliedCount
      ActiveCount
      CoreChangedCount
      ConflictCount
      InvalidCount
      OrphanedCount
      DisabledCount
      NotifiedCount
      MutatedEntityNames
      Summary
      ErrorMessage
    }
  }
`;

/** Shape returned by the Slice 4 `ApplyMetadataOverrides` GraphQL mutation. */
export interface ApplyMetadataOverridesMutationPayload {
  readonly Success: boolean;
  readonly AppliedCount: number;
  readonly ActiveCount: number;
  readonly CoreChangedCount: number;
  readonly ConflictCount: number;
  readonly InvalidCount: number;
  readonly OrphanedCount: number;
  readonly DisabledCount: number;
  readonly NotifiedCount: number;
  readonly MutatedEntityNames: string[];
  readonly Summary: string;
  readonly ErrorMessage?: string | null;
}

interface AdminOverridesUserPrefs {
  ActiveTab: AdminMetadataOverridesTab;
}

function formatAdminEntityError(entity: BaseEntity, fallback: string): string {
  return entity.LatestResult?.CompleteMessage || entity.LatestResult?.Message || fallback;
}

/**
 * Explorer Admin surface for triaging and managing `MJ: Metadata Overrides`
 * (`BaseResourceComponent`, `'AdminMetadataOverridesResource'`).
 *
 * Provides:
 * - Tabs: `Needs Attention` (`CoreChanged` + `Conflict` + `Invalid` + `Orphaned` badge count),
 *   `Active`, `Disabled`, and `All`
 * - Side-by-side layer chain (`Core -> Open App -> Install`) & Core vs Override diff viewer
 *   (with formatted JSON diff for `JSONType` columns)
 * - Validation diagnostics on `Invalid`/`Orphaned` rows and competing-sibling comparison on `Conflict` rows
 * - One-click resolution actions: Keep Override, Accept New Core, Revert to Core, Edit Override,
 *   Apply Now (wired to `ApplyMetadataOverrides` GraphQL mutation), and Conflict actions
 *   (Set Precedence, Disable Competitor, Create Layered Install Override)
 *
 * 🚨 SAFETY BOUNDARY: AI agent tools registered by this surface are strictly read-only
 * and navigational (tab switches, filters, search, selection, refresh). All mutations
 * (Keep/Accept/Revert/Set Precedence/Disable/Apply Now) require explicit human operator action.
 */
@RegisterClass(BaseResourceComponent, 'AdminMetadataOverridesResource')
@Component({
  standalone: false,
  selector: 'mj-admin-metadata-overrides-resource',
  templateUrl: './admin-metadata-overrides-resource.component.html',
  styleUrls: ['./admin-metadata-overrides-resource.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminMetadataOverridesResourceComponent
  extends BaseResourceComponent
  implements OnInit, AfterViewInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  public IsLoading = false;
  public IsApplyingNow = false;
  public IsMutating = false;
  public LoadError: string | null = null;
  public ActionBanner: { Type: 'success' | 'error' | 'info'; Message: string } | null = null;

  public ActiveTab: AdminMetadataOverridesTab = 'needs-attention';
  public EntityFilter = 'All';
  public SearchQuery = '';

  public AllOverrides: MJMetadataOverrideEntity[] = [];
  public SelectedOverride: MJMetadataOverrideEntity | null = null;

  // Inline edit state
  public IsEditingSelected = false;
  public EditOverrideValueInput = '';
  public EditReasonInput = '';

  // Layered install override creation modal/panel for Conflict resolution
  public IsCreatingLayeredInstall = false;
  public LayeredInstallValueInput = '';
  public LayeredInstallReasonInput = '';

  public readonly Tabs: readonly AdminMetadataOverridesTab[] = ADMIN_METADATA_OVERRIDES_TABS;

  public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Metadata Overrides';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-layer-group';
  }

  public override ngOnInit(): void {
    super.ngOnInit();
    this.loadPreferences();
    this.applyQueryParams(this.GetQueryParams());
    queueMicrotask(() => {
      this.NotifyLoadStarted();
      void this.LoadOverrides();
    });
  }

  public ngAfterViewInit(): void {
    this.publishAgentContext();
    this.registerAgentTools();
  }

  public override ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(
    params: Record<string, string>,
    _source: 'popstate' | 'deeplink',
  ): void {
    const changed = this.applyQueryParams(params);
    if (changed) {
      this.IsEditingSelected = false;
      this.IsCreatingLayeredInstall = false;
      this.ensureValidSelection();
      this.publishAgentContext();
      this.cdr.markForCheck();
    }
  }

  public get CanRead(): boolean {
    return this.getOverridePermissions()?.CanRead === true;
  }

  public get CanCreate(): boolean {
    return this.hasManageAuthorization() && this.getOverridePermissions()?.CanCreate === true;
  }

  public get CanUpdate(): boolean {
    return this.hasManageAuthorization() && this.getOverridePermissions()?.CanUpdate === true;
  }

  public get CanDelete(): boolean {
    return this.hasManageAuthorization() && this.getOverridePermissions()?.CanDelete === true;
  }

  public get CanManage(): boolean {
    return this.CanCreate || this.CanUpdate || this.CanDelete;
  }

  public get CanCreateLayeredInstall(): boolean {
    return this.CanCreate && this.CanUpdate;
  }

  /** Returns true when the caller has the required CRUD permission to revert `override`. */
  public CanRevertOverride(override: MJMetadataOverrideEntity): boolean {
    return !override.ApplicationID ? this.CanDelete : this.CanUpdate;
  }

  /**
   * Returns true when `winner` is legally allowed to layer on top of `parent` via `ParentID`.
   * Rejects self-parenting (via `UUIDsEqual`) and invalid App-over-Install layering.
   */
  public CanLayerOver(
    winner: MJMetadataOverrideEntity,
    parent: MJMetadataOverrideEntity,
  ): boolean {
    if (UUIDsEqual(winner.ID, parent.ID)) {
      return false;
    }
    if (winner.ApplicationID && !parent.ApplicationID) {
      return false;
    }
    return true;
  }

  private getOverridePermissions() {
    const provider = this.ProviderToUse;
    const entityInfo = provider?.EntityByName('MJ: Metadata Overrides');
    const user = provider?.CurrentUser;
    if (!entityInfo || !user || typeof entityInfo.GetUserPermisions !== 'function') {
      return null;
    }
    return entityInfo.GetUserPermisions(user) ?? null;
  }

  private hasManageAuthorization(): boolean {
    const provider = this.ProviderToUse;
    if (!provider || !this.CanRead || !provider.CurrentUser) {
      return false;
    }
    return UserCanManageMetadataOverrides(provider.CurrentUser, provider);
  }

  public get NeedsAttentionCount(): number {
    return this.AllOverrides.filter((o) => IsNeedsAttentionOverrideStatus(o.Status)).length;
  }

  public get ActiveCount(): number {
    return this.AllOverrides.filter((o) => o.Status === 'Active').length;
  }

  public get DisabledCount(): number {
    return this.AllOverrides.filter((o) => o.Status === 'Disabled').length;
  }

  public get AvailableEntityNames(): string[] {
    return Array.from(new Set(this.AllOverrides.map((o) => o.EntityName))).sort((a, b) => a.localeCompare(b));
  }

  public get FilteredOverrides(): MJMetadataOverrideEntity[] {
    const search = this.SearchQuery.trim().toLowerCase();
    return this.AllOverrides.filter((row) => {
      if (this.ActiveTab === 'needs-attention' && !IsNeedsAttentionOverrideStatus(row.Status)) {
        return false;
      }
      if (this.ActiveTab === 'active' && row.Status !== 'Active') {
        return false;
      }
      if (this.ActiveTab === 'disabled' && row.Status !== 'Disabled') {
        return false;
      }
      if (this.EntityFilter !== 'All' && row.EntityName !== this.EntityFilter) {
        return false;
      }
      if (search.length > 0) {
        const haystack = [
          row.EntityName,
          row.FieldName,
          row.RecordID,
          row.Status,
          row.Reason ?? '',
          row.Application ?? 'Install',
          row.ValidationErrorMessage ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(search)) {
          return false;
        }
      }
      return true;
    });
  }

  public get SelectedTopology(): {
    Chain: OverrideLayerChainNode[];
    CompetingSiblings: MJMetadataOverrideEntity[];
    WinnerID: string;
    RootOverride: MJMetadataOverrideEntity;
  } | null {
    if (!this.SelectedOverride) {
      return null;
    }
    return BuildOverrideLayerTopology(this.AllOverrides, this.SelectedOverride);
  }

  public get SelectedDiff(): OverrideValueDiffResult | null {
    const selected = this.SelectedOverride;
    if (!selected) {
      return null;
    }
    const entityInfo = this.ProviderToUse?.EntityByName(selected.EntityName);
    const fieldInfo = entityInfo?.Fields.find(
      (f) => f.Name.toLowerCase() === selected.FieldName.toLowerCase(),
    );
    const isJsonField = Boolean(fieldInfo?.JSONType && fieldInfo.JSONType.trim().length > 0);
    return BuildOverrideValueDiff(selected.StoredCoreValue, selected.OverrideValue, isJsonField);
  }

  public FormatLayerLabel(override: MJMetadataOverrideEntity): string {
    return FormatAdminOverrideLayerLabel(override);
  }

  public StatusBadgeClass(status: MJMetadataOverrideEntity['Status']): string {
    switch (status) {
      case 'Active':
        return 'status-pill status-active';
      case 'CoreChanged':
      case 'Conflict':
        return 'status-pill status-warning';
      case 'Invalid':
        return 'status-pill status-error';
      case 'Orphaned':
      case 'Disabled':
      default:
        return 'status-pill status-muted';
    }
  }

  public IsWinnerOverride(override: MJMetadataOverrideEntity, winnerId: string): boolean {
    return UUIDsEqual(override.ID, winnerId);
  }

  public IsSelectedOverride(override: MJMetadataOverrideEntity): boolean {
    return this.SelectedOverride !== null && UUIDsEqual(this.SelectedOverride.ID, override.ID);
  }

  public OnTabChange(tab: AdminMetadataOverridesTab): void {
    if (this.ActiveTab === tab) {
      return;
    }
    this.ActiveTab = tab;
    this.savePreferences();
    this.UpdateQueryParams({ tab });
    this.ensureValidSelection();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnEntityFilterChange(entityName: string): void {
    this.EntityFilter = entityName || 'All';
    this.UpdateQueryParams({ entity: this.EntityFilter === 'All' ? '' : this.EntityFilter });
    this.ensureValidSelection();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnSearchChange(query: string): void {
    this.SearchQuery = query ?? '';
    this.ensureValidSelection();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public ClearFilters(): void {
    this.EntityFilter = 'All';
    this.SearchQuery = '';
    this.UpdateQueryParams({ entity: '' });
    this.ensureValidSelection();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public SelectOverride(override: MJMetadataOverrideEntity): void {
    this.SelectedOverride = override;
    this.IsEditingSelected = false;
    this.IsCreatingLayeredInstall = false;
    this.UpdateQueryParams({ overrideId: override.ID });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OpenTargetRecord(override: MJMetadataOverrideEntity): void {
    const provider = this.ProviderToUse;
    const entityInfo = provider?.EntityByName(override.EntityName);
    if (!entityInfo || !this.navigationService) {
      return;
    }
    try {
      const key = CompositeKey.FromRecordID(entityInfo, override.RecordID);
      if (key && key.KeyValuePairs.length > 0) {
        this.navigationService.OpenEntityRecord(entityInfo.Name, key);
      }
    } catch (err) {
      this.ActionBanner = {
        Type: 'error',
        Message: `Unable to open target record: ${err instanceof Error ? err.message : String(err)}`,
      };
      this.cdr.markForCheck();
    }
  }

  /** Loads all `MJ: Metadata Overrides` rows via `RunView.FromMetadataProvider(this.ProviderToUse)`. */
  public async LoadOverrides(): Promise<void> {
    const provider = this.ProviderToUse;
    if (!this.CanRead) {
      this.LoadError = 'You do not have permission to view Metadata Overrides.';
      this.AllOverrides = [];
      this.SelectedOverride = null;
      this.NotifyLoadComplete();
      this.cdr.markForCheck();
      return;
    }

    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const result = await rv.RunView<MJMetadataOverrideEntity>({
        EntityName: 'MJ: Metadata Overrides',
        OrderBy: 'EntityName ASC, FieldName ASC, __mj_UpdatedAt DESC',
        ResultType: 'entity_object',
        IgnoreMaxRows: true,
      });

      if (!result.Success) {
        this.LoadError = result.ErrorMessage || 'Failed to load Metadata Overrides.';
        this.AllOverrides = [];
        this.SelectedOverride = null;
      } else {
        this.AllOverrides = result.Results ?? [];
        const requestedId = this.GetQueryParams()['overrideId'];
        if (requestedId) {
          const match = this.AllOverrides.find((o) => UUIDsEqual(o.ID, requestedId));
          if (match) {
            this.SelectedOverride = match;
          }
        }
        this.ensureValidSelection();
      }
    } catch (err) {
      this.LoadError = err instanceof Error ? err.message : String(err);
      LogError(`AdminMetadataOverridesResourceComponent.LoadOverrides failed: ${this.LoadError}`);
    } finally {
      this.IsLoading = false;
      this.NotifyLoadComplete();
      this.publishAgentContext();
      this.cdr.markForCheck();
    }
  }

  /** Triggers Slice 4's server `ApplyMetadataOverrides` GraphQL mutation on demand ("Apply Now"). */
  public async OnApplyNow(): Promise<void> {
    if (!this.CanUpdate || this.IsApplyingNow) {
      return;
    }

    const provider = this.ProviderToUse;
    const gqlProvider = provider as Partial<GraphQLDataProvider>;
    if (typeof gqlProvider?.ExecuteGQL !== 'function') {
      this.ActionBanner = {
        Type: 'error',
        Message: 'Active provider does not support GraphQL mutations for Apply Now.',
      };
      this.cdr.markForCheck();
      return;
    }

    this.IsApplyingNow = true;
    this.ActionBanner = null;
    this.cdr.markForCheck();

    try {
      const response = (await gqlProvider.ExecuteGQL(APPLY_METADATA_OVERRIDES_MUTATION, {})) as {
        ApplyMetadataOverrides?: ApplyMetadataOverridesMutationPayload;
      } | null;
      const payload = response?.ApplyMetadataOverrides;
      if (!payload) {
        this.ActionBanner = {
          Type: 'error',
          Message: 'Apply Now returned an empty response from the server.',
        };
      } else if (!payload.Success) {
        this.ActionBanner = {
          Type: 'error',
          Message: payload.ErrorMessage || payload.Summary || 'Apply Now failed.',
        };
      } else {
        this.ActionBanner = {
          Type: 'success',
          Message: payload.Summary || `Applied ${payload.AppliedCount} metadata override(s).`,
        };
      }
      await this.LoadOverrides();
    } catch (err) {
      this.ActionBanner = {
        Type: 'error',
        Message: `Apply Now failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      this.IsApplyingNow = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Keep Override: acknowledges `CoreChanged` by resetting status to `'Active'`, clearing diagnostics,
   * and re-applying overrides.
   */
  public async OnKeepOverride(override: MJMetadataOverrideEntity): Promise<void> {
    await this.runMutation(this.CanUpdate, async () => {
      override.Status = 'Active';
      override.ValidationErrorMessage = null;
      const saved = await override.Save();
      if (!saved) {
        throw new Error(formatAdminEntityError(override, 'Failed saving override.'));
      }
      await this.tryTriggerApplyAfterResolution(
        `Kept override for ${override.EntityName}.${override.FieldName}.`,
      );
    });
  }

  /**
   * Accept New Core: aligns `OverrideValue` to the updated `StoredCoreValue`, marks `'Active'`,
   * and writes the new core value onto the target record.
   */
  public async OnAcceptNewCore(override: MJMetadataOverrideEntity): Promise<void> {
    await this.runMutation(this.CanUpdate, async () => {
      override.OverrideValue = override.StoredCoreValue;
      override.Status = 'Active';
      override.ValidationErrorMessage = null;
      const saved = await override.Save();
      if (!saved) {
        throw new Error(formatAdminEntityError(override, 'Failed accepting new core baseline.'));
      }
      await this.applyValueToTargetRecord(override, override.StoredCoreValue);
      this.ActionBanner = {
        Type: 'success',
        Message: `Accepted new core value for ${override.EntityName}.${override.FieldName}.`,
      };
      await this.LoadOverrides();
    });
  }

  /**
   * Revert to Core (or parent layer):
   * 1. Verifies `Delete` (install row) or `Update` (app row) permission upfront.
   * 2. Deletes (install-layer) or disables (app-layer) the override FIRST so the target record
   *    is never left out of sync if the override delete/disable is rejected.
   * 3. Restores the target record column: if reverting a leaf Install override layered over an
   *    active parent App override, restores the parent App override's value; otherwise restores
   *    the root `StoredCoreValue`.
   */
  public async OnRevertToCore(override: MJMetadataOverrideEntity): Promise<void> {
    const canRevert = this.CanRevertOverride(override);
    await this.runMutation(canRevert, async () => {
      const topology = BuildOverrideLayerTopology(this.AllOverrides, override);
      const activeParentLayer =
        !override.ApplicationID && override.ParentID
          ? topology.Chain.find(
              (node) =>
                UUIDsEqual(node.Override.ID, override.ParentID!) &&
                node.Override.Status !== 'Disabled' &&
                node.Override.Status !== 'Orphaned',
            )?.Override ?? null
          : null;
      const restoreValue = activeParentLayer
        ? activeParentLayer.OverrideValue
        : topology.RootOverride.StoredCoreValue;
      const wasOrphaned = override.Status === 'Orphaned';

      if (!override.ApplicationID) {
        const deleted = await override.Delete();
        if (!deleted) {
          throw new Error(formatAdminEntityError(override, 'Failed deleting override.'));
        }
      } else {
        override.Status = 'Disabled';
        override.ValidationErrorMessage = null;
        const saved = await override.Save();
        if (!saved) {
          throw new Error(formatAdminEntityError(override, 'Failed disabling override.'));
        }
      }

      if (!wasOrphaned) {
        await this.applyValueToTargetRecord(override, restoreValue);
      }

      this.ActionBanner = {
        Type: 'success',
        Message: activeParentLayer
          ? `Removed Install override for ${override.EntityName}.${override.FieldName} and restored ${this.FormatLayerLabel(activeParentLayer)} value.`
          : `Reverted ${override.EntityName}.${override.FieldName} to core value.`,
      };
      await this.LoadOverrides();
    });
  }

  /**
   * Conflict action: chains `winner` on top of `parent` via `ParentID`, resolving the sibling conflict.
   * Rejects invalid App-over-Install layering and rolls back `parent` if saving `winner` fails.
   */
  public async OnSetPrecedence(
    winner: MJMetadataOverrideEntity,
    parent: MJMetadataOverrideEntity,
  ): Promise<void> {
    await this.runMutation(this.CanUpdate, async () => {
      if (!this.CanLayerOver(winner, parent)) {
        throw new Error('An Open App override cannot layer on top of an Install override.');
      }

      const previousParentStatus = parent.Status;
      const previousParentError = parent.ValidationErrorMessage;
      let updatedParent = false;

      if (parent.Status === 'Conflict') {
        parent.Status = 'Active';
        parent.ValidationErrorMessage = null;
        const parentSaved = await parent.Save();
        if (!parentSaved) {
          throw new Error(formatAdminEntityError(parent, 'Failed activating parent override.'));
        }
        updatedParent = true;
      }

      winner.ParentID = parent.ID;
      winner.StoredCoreValue = parent.OverrideValue;
      winner.Status = 'Active';
      winner.ValidationErrorMessage = null;
      const saved = await winner.Save();
      if (!saved) {
        if (updatedParent) {
          parent.Status = previousParentStatus;
          parent.ValidationErrorMessage = previousParentError;
          await parent.Save();
        }
        throw new Error(formatAdminEntityError(winner, 'Failed setting override precedence.'));
      }

      await this.tryTriggerApplyAfterResolution(
        `Set precedence: ${this.FormatLayerLabel(winner)} now layers over ${this.FormatLayerLabel(parent)}.`,
      );
    });
  }

  /** Conflict action: disables a competing sibling override and promotes the remaining row to `'Active'`. */
  public async OnDisableCompetitor(
    competitor: MJMetadataOverrideEntity,
    survivingSiblings: readonly MJMetadataOverrideEntity[],
  ): Promise<void> {
    await this.runMutation(this.CanUpdate, async () => {
      competitor.Status = 'Disabled';
      competitor.ValidationErrorMessage = null;
      const disabled = await competitor.Save();
      if (!disabled) {
        throw new Error(formatAdminEntityError(competitor, 'Failed disabling competitor override.'));
      }

      const remaining = survivingSiblings.filter((s) => !UUIDsEqual(s.ID, competitor.ID));
      if (remaining.length === 1 && remaining[0].Status === 'Conflict') {
        remaining[0].Status = 'Active';
        remaining[0].ValidationErrorMessage = null;
        const promoted = await remaining[0].Save();
        if (!promoted) {
          throw new Error(formatAdminEntityError(remaining[0], 'Failed promoting remaining override to Active.'));
        }
      }

      await this.tryTriggerApplyAfterResolution(
        `Disabled competing override (${this.FormatLayerLabel(competitor)}).`,
      );
    });
  }

  /** Opens inline editor for the selected override. */
  public BeginEditSelected(): void {
    if (!this.SelectedOverride || !this.CanUpdate) {
      return;
    }
    this.EditOverrideValueInput = this.SelectedOverride.OverrideValue ?? '';
    this.EditReasonInput = this.SelectedOverride.Reason ?? '';
    this.IsEditingSelected = true;
    this.IsCreatingLayeredInstall = false;
    this.cdr.markForCheck();
  }

  public CancelEditSelected(): void {
    this.IsEditingSelected = false;
    this.cdr.markForCheck();
  }

  public async SaveEditSelected(): Promise<void> {
    const selected = this.SelectedOverride;
    if (!selected) {
      return;
    }
    await this.runMutation(this.CanUpdate, async () => {
      selected.OverrideValue = this.EditOverrideValueInput;
      selected.Reason = this.EditReasonInput.trim().length > 0 ? this.EditReasonInput.trim() : null;
      selected.Status = 'Active';
      selected.ValidationErrorMessage = null;
      const saved = await selected.Save();
      if (!saved) {
        throw new Error(formatAdminEntityError(selected, 'Failed saving edited override.'));
      }
      this.IsEditingSelected = false;
      await this.tryTriggerApplyAfterResolution(
        `Updated override for ${selected.EntityName}.${selected.FieldName}.`,
      );
    });
  }

  /** Opens the Conflict action form to create a layered Install override (`ApplicationID = null`). */
  public BeginCreateLayeredInstall(): void {
    const selected = this.SelectedOverride;
    if (!selected || !this.CanCreateLayeredInstall) {
      return;
    }
    this.LayeredInstallValueInput = selected.OverrideValue ?? '';
    this.LayeredInstallReasonInput = selected.Reason ?? 'Install-level resolution override';
    this.IsCreatingLayeredInstall = true;
    this.IsEditingSelected = false;
    this.cdr.markForCheck();
  }

  public CancelCreateLayeredInstall(): void {
    this.IsCreatingLayeredInstall = false;
    this.cdr.markForCheck();
  }

  /**
   * Conflict action: creates an install-level override (`ApplicationID = null`) parented onto the
   * winning app override so the install explicitly owns the final effective value.
   */
  public async SaveLayeredInstallOverride(): Promise<void> {
    const selected = this.SelectedOverride;
    const topology = this.SelectedTopology;
    if (!selected || !topology) {
      return;
    }
    const provider = this.ProviderToUse;
    const parentWinner = topology.CompetingSiblings.find((o) => UUIDsEqual(o.ID, topology.WinnerID)) ?? selected;

    await this.runMutation(this.CanCreateLayeredInstall, async () => {
      const installOverride = await provider.GetEntityObject<MJMetadataOverrideEntity>(
        'MJ: Metadata Overrides',
        provider.CurrentUser,
      );
      installOverride.NewRecord();
      installOverride.ParentID = parentWinner.ID;
      installOverride.ApplicationID = null;
      installOverride.EntityID = parentWinner.EntityID;
      installOverride.EntityName = parentWinner.EntityName;
      installOverride.RecordID = parentWinner.RecordID;
      installOverride.FieldName = parentWinner.FieldName;
      installOverride.StoredCoreValue = parentWinner.OverrideValue;
      installOverride.OverrideValue = this.LayeredInstallValueInput;
      installOverride.Reason =
        this.LayeredInstallReasonInput.trim().length > 0 ? this.LayeredInstallReasonInput.trim() : null;
      installOverride.Status = 'Active';

      const saved = await installOverride.Save();
      if (!saved) {
        throw new Error(formatAdminEntityError(installOverride, 'Failed creating layered install override.'));
      }

      // Clear conflict status on the chosen parent winner while disabling other unchained competitors.
      for (const sibling of topology.CompetingSiblings) {
        if (UUIDsEqual(sibling.ID, parentWinner.ID)) {
          sibling.Status = 'Active';
          sibling.ValidationErrorMessage = null;
          const siblingSaved = await sibling.Save();
          if (!siblingSaved) {
            throw new Error(formatAdminEntityError(sibling, 'Failed activating parent override.'));
          }
        } else {
          sibling.Status = 'Disabled';
          sibling.ValidationErrorMessage = null;
          const siblingSaved = await sibling.Save();
          if (!siblingSaved) {
            throw new Error(formatAdminEntityError(sibling, 'Failed disabling competing override.'));
          }
        }
      }

      this.IsCreatingLayeredInstall = false;
      await this.tryTriggerApplyAfterResolution(
        `Created layered Install override for ${parentWinner.EntityName}.${parentWinner.FieldName}.`,
      );
    });
  }

  /** Toggles an override between `'Disabled'` and `'Active'`. */
  public async OnToggleDisabled(override: MJMetadataOverrideEntity): Promise<void> {
    await this.runMutation(this.CanUpdate, async () => {
      const enabling = override.Status === 'Disabled';
      override.Status = enabling ? 'Active' : 'Disabled';
      override.ValidationErrorMessage = null;
      const saved = await override.Save();
      if (!saved) {
        throw new Error(formatAdminEntityError(override, 'Failed updating override status.'));
      }
      await this.tryTriggerApplyAfterResolution(
        enabling
          ? `Re-enabled override for ${override.EntityName}.${override.FieldName}.`
          : `Disabled override for ${override.EntityName}.${override.FieldName}.`,
      );
    });
  }

  private async runMutation(isPermitted: boolean, work: () => Promise<void>): Promise<void> {
    if (!isPermitted) {
      this.ActionBanner = {
        Type: 'error',
        Message: 'You do not have permission to perform this Metadata Override action.',
      };
      this.cdr.markForCheck();
      return;
    }
    if (this.IsMutating) {
      return;
    }
    this.IsMutating = true;
    this.ActionBanner = null;
    this.cdr.markForCheck();
    try {
      await work();
    } catch (err) {
      this.ActionBanner = {
        Type: 'error',
        Message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.IsMutating = false;
      this.cdr.markForCheck();
    }
  }

  private async tryTriggerApplyAfterResolution(successMessage: string): Promise<void> {
    const gqlProvider = this.ProviderToUse as Partial<GraphQLDataProvider>;
    if (typeof gqlProvider?.ExecuteGQL !== 'function') {
      this.ActionBanner = {
        Type: 'info',
        Message: `${successMessage} Run Apply Now to materialize changes.`,
      };
      await this.LoadOverrides();
      return;
    }

    try {
      const response = (await gqlProvider.ExecuteGQL(APPLY_METADATA_OVERRIDES_MUTATION, {})) as {
        ApplyMetadataOverrides?: ApplyMetadataOverridesMutationPayload;
      } | null;
      const payload = response?.ApplyMetadataOverrides;
      if (!payload) {
        this.ActionBanner = {
          Type: 'error',
          Message: `${successMessage} However, Apply Now returned an empty response — please click Apply Now to verify.`,
        };
      } else if (!payload.Success) {
        this.ActionBanner = {
          Type: 'error',
          Message: `${successMessage} However, Apply Now failed: ${payload.ErrorMessage || payload.Summary || 'unknown error'}.`,
        };
      } else {
        this.ActionBanner = { Type: 'success', Message: successMessage };
      }
    } catch (err) {
      this.ActionBanner = {
        Type: 'error',
        Message: `${successMessage} However, Apply Now failed: ${err instanceof Error ? err.message : String(err)}.`,
      };
    }
    await this.LoadOverrides();
  }

  private async applyValueToTargetRecord(
    override: MJMetadataOverrideEntity,
    serializedValue: string | null,
  ): Promise<void> {
    const provider: IMetadataProvider = this.ProviderToUse;
    const entityInfo = provider.EntityByName(override.EntityName);
    if (!entityInfo) {
      throw new Error(`Target entity '${override.EntityName}' was not found in metadata.`);
    }
    const fieldInfo = entityInfo.Fields.find(
      (f) => f.Name.toLowerCase() === override.FieldName.toLowerCase(),
    );
    if (!fieldInfo) {
      throw new Error(`Field '${override.FieldName}' not found on '${override.EntityName}'.`);
    }
    const decoded = DeserializeOverrideFieldValue(serializedValue, fieldInfo);
    if (!decoded.Success) {
      throw new Error(decoded.ErrorMessage || `Invalid serialized value for '${fieldInfo.Name}'.`);
    }

    const key = CompositeKey.FromRecordID(entityInfo, override.RecordID);
    const target = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, provider.CurrentUser);
    const loaded = await target.InnerLoad(key);
    if (!loaded) {
      throw new Error(`Target record '${override.EntityName}[${override.RecordID}]' could not be loaded.`);
    }
    target.Set(fieldInfo.Name, decoded.Value);
    const saved = await target.Save();
    if (!saved) {
      throw new Error(formatAdminEntityError(target, `Failed saving '${override.EntityName}'.`));
    }
  }

  private ensureValidSelection(): void {
    const filtered = this.FilteredOverrides;
    if (filtered.length === 0) {
      this.SelectedOverride = null;
      return;
    }
    if (this.SelectedOverride) {
      const stillVisible = filtered.find((o) => UUIDsEqual(o.ID, this.SelectedOverride!.ID));
      if (stillVisible) {
        this.SelectedOverride = stillVisible;
        return;
      }
    }
    this.SelectedOverride = filtered[0];
  }

  private applyQueryParams(params: Record<string, string>): boolean {
    let changed = false;
    if (IsValidAdminMetadataOverridesTab(params['tab']) && params['tab'] !== this.ActiveTab) {
      this.ActiveTab = params['tab'];
      changed = true;
    }
    const entityParam = params['entity'] || 'All';
    if (entityParam !== this.EntityFilter) {
      this.EntityFilter = entityParam;
      changed = true;
    }
    const overrideId = params['overrideId'];
    if (overrideId) {
      const match = this.AllOverrides.find((o) => UUIDsEqual(o.ID, overrideId));
      if (match && (!this.SelectedOverride || !UUIDsEqual(this.SelectedOverride.ID, match.ID))) {
        this.SelectedOverride = match;
        changed = true;
      }
    }
    return changed;
  }

  private loadPreferences(): void {
    try {
      const raw = UserInfoEngine.Instance.GetSetting(ADMIN_OVERRIDES_PREFS_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as Partial<AdminOverridesUserPrefs>;
      if (IsValidAdminMetadataOverridesTab(parsed.ActiveTab)) {
        this.ActiveTab = parsed.ActiveTab;
      }
    } catch {
      // Ignore corrupt user preferences
    }
  }

  private savePreferences(): void {
    try {
      const prefs: AdminOverridesUserPrefs = { ActiveTab: this.ActiveTab };
      void UserInfoEngine.Instance.SetSetting(ADMIN_OVERRIDES_PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Best-effort preference persistence
    }
  }

  private publishAgentContext(): void {
    if (!this.navigationService) {
      return;
    }
    this.navigationService.SetAgentContext(
      this,
      BuildAdminMetadataOverridesAgentContext({
        ActiveTab: this.ActiveTab,
        EntityFilter: this.EntityFilter,
        SearchQuery: this.SearchQuery,
        AllOverrides: this.AllOverrides,
        FilteredOverrides: this.FilteredOverrides,
        SelectedOverride: this.SelectedOverride,
        IsLoading: this.IsLoading,
      }),
    );
  }

  private registerAgentTools(): void {
    if (!this.navigationService) {
      return;
    }
    // SAFETY BOUNDARY: strictly read-only / navigational tools only.
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchOverridesTab',
        Description: 'Switch active tab in the Metadata Overrides admin dashboard (needs-attention, active, disabled, all).',
        ParameterSchema: {
          type: 'object',
          properties: {
            tab: { type: 'string', enum: [...ADMIN_METADATA_OVERRIDES_TABS] },
          },
          required: ['tab'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const tab = typeof params['tab'] === 'string' ? params['tab'] : '';
          if (!IsValidAdminMetadataOverridesTab(tab)) {
            return { Success: false, ErrorMessage: `Invalid tab '${tab}'. Expected one of: ${ADMIN_METADATA_OVERRIDES_TABS.join(', ')}.` };
          }
          this.OnTabChange(tab);
          return { Success: true, ActiveTab: this.ActiveTab, VisibleCount: this.FilteredOverrides.length };
        },
      },
      {
        Name: 'FilterOverridesByEntity',
        Description: 'Filter Metadata Overrides by entity name, or "All" to clear entity filter.',
        ParameterSchema: {
          type: 'object',
          properties: {
            entityName: { type: 'string' },
          },
          required: ['entityName'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const entityName = typeof params['entityName'] === 'string' ? params['entityName'].trim() : 'All';
          this.OnEntityFilterChange(entityName || 'All');
          return { Success: true, EntityFilter: this.EntityFilter, VisibleCount: this.FilteredOverrides.length };
        },
      },
      {
        Name: 'SearchOverrides',
        Description: 'Filter Metadata Overrides by free-text search query.',
        ParameterSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const query = typeof params['query'] === 'string' ? params['query'] : '';
          this.OnSearchChange(query);
          return { Success: true, SearchQuery: this.SearchQuery, VisibleCount: this.FilteredOverrides.length };
        },
      },
      {
        Name: 'SelectOverride',
        Description: 'Select a Metadata Override by ID for inspection.',
        ParameterSchema: {
          type: 'object',
          properties: {
            overrideId: { type: 'string' },
          },
          required: ['overrideId'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const id = typeof params['overrideId'] === 'string' ? params['overrideId'].trim() : '';
          const match = this.AllOverrides.find((o) => UUIDsEqual(o.ID, id));
          if (!match) {
            return { Success: false, ErrorMessage: `Metadata Override '${id}' not found.` };
          }
          this.SelectOverride(match);
          return { Success: true, SelectedOverrideID: match.ID, EntityName: match.EntityName, FieldName: match.FieldName };
        },
      },
      {
        Name: 'ClearOverrideFilters',
        Description: 'Clear entity and search filters in the Metadata Overrides admin dashboard.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.ClearFilters();
          return { Success: true, VisibleCount: this.FilteredOverrides.length };
        },
      },
      {
        Name: 'RefreshOverrides',
        Description: 'Reload Metadata Overrides from the server (read-only).',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.LoadOverrides();
          return { Success: true, TotalCount: this.AllOverrides.length, NeedsAttentionCount: this.NeedsAttentionCount };
        },
      },
    ]);
  }
}

/** Retains `AdminMetadataOverridesResourceComponent` against bundler tree-shaking. */
export function LoadAdminMetadataOverridesResource(): void {
  void AdminMetadataOverridesResourceComponent;
}
