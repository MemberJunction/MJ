import { Injectable, OnDestroy } from '@angular/core';
import {
  BaseEntity,
  EntityInfo,
  EntityPermissionType,
  IMetadataProvider,
  LogError,
  RunView,
} from '@memberjunction/core';
import {
  DeserializeOverrideFieldValue,
  MJMetadataOverrideEntity,
  SerializeOverrideFieldValue,
  UserCanManageMetadataOverrides,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Observable, Subject } from 'rxjs';

/** Severity ordering for surfacing the highest-priority status on a field badge. */
const STATUS_SEVERITY: Record<MJMetadataOverrideEntity['Status'], number> = {
  Invalid: 5,
  Conflict: 4,
  CoreChanged: 3,
  Orphaned: 2,
  Active: 1,
  Disabled: 0,
};

const PARTICIPATING_STATUSES = new Set<MJMetadataOverrideEntity['Status']>([
  'Active',
  'CoreChanged',
  'Conflict',
  'Invalid',
  'Orphaned',
]);

/** One layer in the resolved inheritance chain (`Core` -> `Open App` -> `Install`). */
export interface MetadataOverrideChainLayer {
  readonly Override: MJMetadataOverrideEntity;
  readonly LayerLabel: string;
  readonly IsInstallLayer: boolean;
  readonly IsWinner: boolean;
  readonly Depth: number;
}

/** Aggregated override metadata for a single field on the currently bound record. */
export interface FieldMetadataOverrideSummary {
  readonly FieldName: string;
  readonly Status: MJMetadataOverrideEntity['Status'];
  readonly Overrides: readonly MJMetadataOverrideEntity[];
  readonly Chain: readonly MetadataOverrideChainLayer[];
  readonly CompetingLeaves: readonly MJMetadataOverrideEntity[];
  readonly WinningOverride: MJMetadataOverrideEntity;
  readonly RootOverride: MJMetadataOverrideEntity;
  readonly RootStoredCoreValue: string | null;
  readonly LiveOverrideValue: string | null;
  readonly Reason: string | null;
  readonly ValidationErrorMessage: string | null;
  readonly CreatedByUser: string | null;
  readonly UpdatedByUser: string | null;
}

/** A dirty field on the record currently governed by an active Metadata Override (Decision 3). */
export interface DirtyOverriddenFieldItem {
  readonly FieldName: string;
  readonly DisplayName: string;
  readonly NewValue: unknown;
  readonly SerializedNewValue: string | null;
  readonly Summary: FieldMetadataOverrideSummary;
}

/** Resolution chosen by an administrator in the Decision 3 direct-edit modal. */
export type DirectEditOverrideResolution = 'update-override' | 'remove-override';

/** Result of an inline override mutation action. */
export interface MetadataOverrideActionResult {
  readonly Success: boolean;
  readonly Message: string;
}

/** Returns the fullest available error message from `entity.LatestResult`. */
function formatEntityError(entity: BaseEntity, fallback: string): string {
  return entity.LatestResult?.CompleteMessage || entity.LatestResult?.Message || fallback;
}

/**
 * Returns true when `winner` is legally allowed to layer on top of `parent` via `ParentID`.
 * Rejects self-parenting and App-over-Install layering (Install overrides must always be top-most).
 */
export function CanOverrideLayerOver(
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

/**
 * Checks whether the current user has `CanRead` on `MJ: Metadata Overrides`.
 * Standard `UI` users have `CanRead = false`, ensuring zero override queries are issued for them.
 */
export function CanUserReadMetadataOverrides(provider: IMetadataProvider | null | undefined): boolean {
  return HasMetadataOverrideEntityPermission(provider, EntityPermissionType.Read);
}

/**
 * Checks whether the current user has a specific entity CRUD permission on `MJ: Metadata Overrides`
 * AND holds the `Manage Metadata Overrides` authorization.
 */
export function CanUserPerformMetadataOverrideAction(
  provider: IMetadataProvider | null | undefined,
  permission: EntityPermissionType,
): boolean {
  if (!provider || !provider.CurrentUser || !CanUserReadMetadataOverrides(provider)) {
    return false;
  }
  if (!HasMetadataOverrideEntityPermission(provider, permission)) {
    return false;
  }
  return UserCanManageMetadataOverrides(provider.CurrentUser, provider);
}

/**
 * Checks whether the current user can manage `MJ: Metadata Overrides` (requires at least one
 * write permission plus the `Manage Metadata Overrides` authorization; per-action checks enforce
 * the exact `Create` / `Update` / `Delete` requirement).
 */
export function CanUserManageMetadataOverridesOnProvider(provider: IMetadataProvider | null | undefined): boolean {
  return (
    CanUserPerformMetadataOverrideAction(provider, EntityPermissionType.Create) ||
    CanUserPerformMetadataOverrideAction(provider, EntityPermissionType.Update) ||
    CanUserPerformMetadataOverrideAction(provider, EntityPermissionType.Delete)
  );
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

/** Deterministic comparator matching server `CompareCompetingOverrideLeaves`: UpdatedAt DESC, CreatedAt DESC, ID DESC. */
export function CompareOverridePrecedence(a: MJMetadataOverrideEntity, b: MJMetadataOverrideEntity): number {
  const updatedDiff = toTimestampMs(b.__mj_UpdatedAt) - toTimestampMs(a.__mj_UpdatedAt);
  if (updatedDiff !== 0) {
    return updatedDiff;
  }
  const createdDiff = toTimestampMs(b.__mj_CreatedAt) - toTimestampMs(a.__mj_CreatedAt);
  if (createdDiff !== 0) {
    return createdDiff;
  }
  const aId = NormalizeUUID(a.ID);
  const bId = NormalizeUUID(b.ID);
  if (bId > aId) return 1;
  if (bId < aId) return -1;
  return 0;
}

/** Human-readable layer label for an override row (`Install` vs `Open App: <Name>`). */
export function FormatOverrideLayerLabel(override: MJMetadataOverrideEntity): string {
  if (!override.ApplicationID) {
    return 'Install';
  }
  const appName = override.Application?.trim();
  return appName && appName.length > 0 ? `Open App: ${appName}` : `Open App (${override.ApplicationID})`;
}

/**
 * Pure helper building per-field override summaries (ordered layer chains, deterministic winner,
 * competing leaves for Conflict rows, and aggregate badge status) from raw `MJMetadataOverrideEntity` rows.
 */
export function BuildFieldMetadataOverrideSummaries(
  rows: readonly MJMetadataOverrideEntity[],
): Map<string, FieldMetadataOverrideSummary> {
  const byField = new Map<string, MJMetadataOverrideEntity[]>();
  for (const row of rows) {
    const key = (row.FieldName ?? '').trim().toLowerCase();
    if (key.length === 0) {
      continue;
    }
    let list = byField.get(key);
    if (!list) {
      list = [];
      byField.set(key, list);
    }
    list.push(row);
  }

  const summaries = new Map<string, FieldMetadataOverrideSummary>();
  for (const [fieldKey, fieldRows] of byField.entries()) {
    const participating = fieldRows.filter((r) => PARTICIPATING_STATUSES.has(r.Status));
    if (participating.length === 0) {
      continue;
    }

    const byId = new UUIDMap<MJMetadataOverrideEntity>();
    const parentIdsReferenced = new UUIDSet();
    for (const row of participating) {
      byId.Set(row.ID, row);
    }
    for (const row of participating) {
      if (row.ParentID && byId.Has(row.ParentID)) {
        parentIdsReferenced.Add(row.ParentID);
      }
    }

    const leaves = participating.filter((row) => !parentIdsReferenced.Has(row.ID));
    const sortedLeaves = [...(leaves.length > 0 ? leaves : participating)].sort(CompareOverridePrecedence);
    const winningOverride = sortedLeaves[0];

    // Walk ancestor chain from winning leaf back to root, guarding against cycles.
    const chainEntities: MJMetadataOverrideEntity[] = [];
    const visited = new UUIDSet();
    let cursor: MJMetadataOverrideEntity | undefined = winningOverride;
    while (cursor && !visited.Has(cursor.ID)) {
      visited.Add(cursor.ID);
      chainEntities.unshift(cursor);
      cursor = cursor.ParentID ? byId.Get(cursor.ParentID) : undefined;
    }

    const rootOverride = chainEntities[0] ?? winningOverride;
    const chain: MetadataOverrideChainLayer[] = chainEntities.map((item, idx) => ({
      Override: item,
      LayerLabel: FormatOverrideLayerLabel(item),
      IsInstallLayer: !item.ApplicationID,
      IsWinner: UUIDsEqual(item.ID, winningOverride.ID),
      Depth: idx + 1,
    }));

    const competingLeaves = sortedLeaves.length > 1 ? sortedLeaves : [];
    let aggregateStatus: MJMetadataOverrideEntity['Status'] = winningOverride.Status;
    for (const row of participating) {
      if (STATUS_SEVERITY[row.Status] > STATUS_SEVERITY[aggregateStatus]) {
        aggregateStatus = row.Status;
      }
    }

    summaries.set(fieldKey, {
      FieldName: winningOverride.FieldName,
      Status: aggregateStatus,
      Overrides: participating,
      Chain: chain,
      CompetingLeaves: competingLeaves,
      WinningOverride: winningOverride,
      RootOverride: rootOverride,
      RootStoredCoreValue: rootOverride.StoredCoreValue,
      LiveOverrideValue: winningOverride.OverrideValue,
      Reason: winningOverride.Reason,
      ValidationErrorMessage:
        participating.find((r) => Boolean(r.ValidationErrorMessage))?.ValidationErrorMessage ?? null,
      CreatedByUser: winningOverride.__mj_CreatedByUser ?? null,
      UpdatedByUser: winningOverride.__mj_UpdatedByUser ?? null,
    });
  }

  return summaries;
}

/**
 * Per-form coordinator service (provided by `<mj-record-form-container>`) managing
 * `MJ: Metadata Overrides` state for all `<mj-form-field>` instances on the active record
 * and enforcing the Decision 3 direct-edit guard on standard form saves.
 */
@Injectable()
export class FormRecordMetadataOverridesCoordinatorService implements OnDestroy {
  private readonly changedSubject = new Subject<void>();

  /** Emits whenever loaded overrides or permission flags change. */
  public get Changed$(): Observable<void> {
    return this.changedSubject.asObservable();
  }

  private record: BaseEntity | null = null;
  private provider: IMetadataProvider | null = null;
  private summariesByField = new Map<string, FieldMetadataOverrideSummary>();
  private canRead = false;
  private canCreate = false;
  private canUpdate = false;
  private canDelete = false;
  private canManage = false;
  private isLoading = false;
  private isLoaded = false;
  private loadGeneration = 0;
  private loadedKey: string | null = null;
  private applyingOverrideSaveDepth = 0;

  /**
   * Anti-loop guard (Decision 3): true while an override revert/update mutation is executing
   * a target record save so form save hooks never re-prompt on programmatic override writes.
   */
  public get IsApplyingOverrideSave(): boolean {
    return this.applyingOverrideSaveDepth > 0;
  }

  public get CanRead(): boolean {
    return this.canRead;
  }

  public get CanCreate(): boolean {
    return this.canCreate;
  }

  public get CanUpdate(): boolean {
    return this.canUpdate;
  }

  public get CanDelete(): boolean {
    return this.canDelete;
  }

  public get CanManage(): boolean {
    return this.canManage;
  }

  /** Returns true if the caller has permission to update/layer an override for `summary`. */
  public CanEditSummary(summary: FieldMetadataOverrideSummary): boolean {
    const existingInstall = summary.Overrides.find((o) => !o.ApplicationID);
    const targetOverride = existingInstall ?? (summary.WinningOverride.ApplicationID ? null : summary.WinningOverride);
    return targetOverride ? this.canUpdate : this.canCreate;
  }

  /** Returns true if the caller has every required permission (`Delete` for install rows, `Update` for app rows) to revert `summary`. */
  public CanRevertSummary(summary: FieldMetadataOverrideSummary): boolean {
    const needsDelete = summary.Overrides.some((o) => !o.ApplicationID);
    const needsUpdate = summary.Overrides.some((o) => Boolean(o.ApplicationID));
    if (needsDelete && !this.canDelete) {
      return false;
    }
    if (needsUpdate && !this.canUpdate) {
      return false;
    }
    return needsDelete || needsUpdate;
  }

  /** Returns true if the caller has permission to apply `resolution` across all `dirtyItems`. */
  public CanResolveDirectEdit(
    dirtyItems: readonly DirtyOverriddenFieldItem[],
    resolution: DirectEditOverrideResolution,
  ): boolean {
    if (dirtyItems.length === 0) {
      return false;
    }
    return dirtyItems.every((item) =>
      resolution === 'update-override'
        ? this.CanEditSummary(item.Summary)
        : this.CanRevertSummary(item.Summary),
    );
  }

  public get IsLoading(): boolean {
    return this.isLoading;
  }

  public get IsLoaded(): boolean {
    return this.isLoaded;
  }

  public get SummariesByField(): ReadonlyMap<string, FieldMetadataOverrideSummary> {
    return this.summariesByField;
  }

  public ngOnDestroy(): void {
    this.loadGeneration++;
    this.isLoading = false;
    this.changedSubject.complete();
  }

  /** Returns the active override summary for `fieldName`, or `null` if none exists. */
  public GetFieldSummary(fieldName: string | null | undefined): FieldMetadataOverrideSummary | null {
    if (!fieldName) {
      return null;
    }
    return this.summariesByField.get(fieldName.trim().toLowerCase()) ?? null;
  }

  /**
   * Loads all `MJ: Metadata Overrides` rows for `record` in a single batched `RunView` query.
   * Immediately short-circuits with ZERO queries when the entity does not allow metadata overrides
   * or the current user lacks `CanRead` on `MJ: Metadata Overrides`.
   */
  public async LoadForRecord(
    record: BaseEntity | null,
    provider: IMetadataProvider,
    forceReload = false,
  ): Promise<void> {
    const generation = ++this.loadGeneration;
    this.record = record;
    this.provider = provider;
    this.canRead = CanUserReadMetadataOverrides(provider);
    this.canCreate = CanUserPerformMetadataOverrideAction(provider, EntityPermissionType.Create);
    this.canUpdate = CanUserPerformMetadataOverrideAction(provider, EntityPermissionType.Update);
    this.canDelete = CanUserPerformMetadataOverrideAction(provider, EntityPermissionType.Delete);
    this.canManage = this.canCreate || this.canUpdate || this.canDelete;

    if (!record || !record.IsSaved || record.EntityInfo?.AllowMetadataOverrides !== true || !this.canRead) {
      this.summariesByField = new Map();
      this.loadedKey = null;
      this.isLoaded = true;
      this.isLoading = false;
      this.changedSubject.next();
      return;
    }

    const recordId = record.PrimaryKey.ToRecordID();
    const cacheKey = `${NormalizeUUID(record.EntityInfo.ID)}|${recordId.toLowerCase()}`;
    if (!forceReload && this.isLoaded && this.loadedKey === cacheKey) {
      if (this.isLoading) {
        this.isLoading = false;
        this.changedSubject.next();
      }
      return;
    }

    if (this.loadedKey !== cacheKey) {
      this.summariesByField = new Map();
    }
    this.loadedKey = null;
    this.isLoaded = false;
    this.isLoading = true;
    this.changedSubject.next();

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const result = await rv.RunView<MJMetadataOverrideEntity>({
        EntityName: 'MJ: Metadata Overrides',
        ExtraFilter: `EntityID = '${EscapeSQLString(record.EntityInfo.ID)}' AND RecordID = '${EscapeSQLString(recordId)}'`,
        ResultType: 'entity_object',
        IgnoreMaxRows: true,
      });

      if (generation !== this.loadGeneration || this.record !== record) {
        return;
      }

      if (result.Success && Array.isArray(result.Results)) {
        this.summariesByField = BuildFieldMetadataOverrideSummaries(result.Results);
        this.loadedKey = cacheKey;
        this.isLoaded = true;
      } else {
        this.summariesByField = new Map();
        this.loadedKey = null;
        this.isLoaded = false;
        if (result.ErrorMessage) {
          LogError(`Failed loading Metadata Overrides for ${record.EntityInfo.Name}: ${result.ErrorMessage}`);
        }
      }
    } catch (err) {
      if (generation === this.loadGeneration && this.record === record) {
        LogError(
          `Error loading Metadata Overrides: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.summariesByField = new Map();
        this.loadedKey = null;
        this.isLoaded = false;
      }
    } finally {
      if (generation === this.loadGeneration) {
        this.isLoading = false;
        this.changedSubject.next();
      }
    }
  }

  /**
   * Inspects `record` for any dirty fields currently managed by an active Metadata Override
   * so `MjRecordFormContainerComponent` can display the Decision 3 direct-edit confirmation modal.
   */
  public FindDirtyOverriddenFields(record: BaseEntity | null): DirtyOverriddenFieldItem[] {
    if (!record || !record.IsSaved || this.IsApplyingOverrideSave || this.summariesByField.size === 0) {
      return [];
    }

    const dirtyItems: DirtyOverriddenFieldItem[] = [];
    for (const field of record.Fields) {
      if (!field.Dirty) {
        continue;
      }
      const summary = this.GetFieldSummary(field.Name);
      if (!summary) {
        continue;
      }
      const fieldInfo = record.EntityInfo.Fields.find((f) => f.Name.toLowerCase() === field.Name.toLowerCase());
      const serialized = fieldInfo
        ? SerializeOverrideFieldValue(field.Value, fieldInfo)
        : field.Value == null
          ? null
          : String(field.Value);
      dirtyItems.push({
        FieldName: field.Name,
        DisplayName: fieldInfo?.DisplayNameOrName ?? field.Name,
        NewValue: field.Value,
        SerializedNewValue: serialized,
        Summary: summary,
      });
    }
    return dirtyItems;
  }

  /** Runs an async operation inside the anti-loop override-apply guard. */
  public async RunInsideOverrideApplyGuard<T>(work: () => Promise<T>): Promise<T> {
    this.applyingOverrideSaveDepth++;
    try {
      return await work();
    } finally {
      this.applyingOverrideSaveDepth = Math.max(0, this.applyingOverrideSaveDepth - 1);
    }
  }

  /**
   * Applies the admin's choice from the Decision 3 direct-edit prompt before saving the record.
   */
  public async ApplyDirectEditResolution(
    record: BaseEntity,
    dirtyItems: readonly DirtyOverriddenFieldItem[],
    resolution: DirectEditOverrideResolution,
  ): Promise<MetadataOverrideActionResult> {
    const provider = this.provider;
    if (!provider || !this.CanResolveDirectEdit(dirtyItems, resolution)) {
      return { Success: false, Message: 'You do not have permission to perform this Metadata Override action.' };
    }

    try {
      for (const item of dirtyItems) {
        if (resolution === 'update-override') {
          const ok = await this.upsertInstallOrUpdateWinningOverride(
            provider,
            record,
            item.Summary,
            item.SerializedNewValue,
            item.Summary.Reason,
          );
          if (!ok.Success) {
            return ok;
          }
        } else {
          // Remove override leaf-to-root: delete install overrides and disable app overrides for this field.
          const reversed = [...item.Summary.Overrides].reverse();
          for (const override of reversed) {
            if (!override.ApplicationID) {
              const deleted = await override.Delete();
              if (!deleted) {
                return {
                  Success: false,
                  Message: formatEntityError(override, `Failed removing override for ${item.FieldName}.`),
                };
              }
            } else {
              override.Status = 'Disabled';
              override.ValidationErrorMessage = null;
              const saved = await override.Save();
              if (!saved) {
                return {
                  Success: false,
                  Message: formatEntityError(override, `Failed disabling app override for ${item.FieldName}.`),
                };
              }
            }
          }
        }
      }
      return { Success: true, Message: 'Metadata Overrides updated.' };
    } catch (err) {
      return { Success: false, Message: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Edits an override's `OverrideValue` (and optional `Reason`) and updates the target record. */
  public async UpdateOverrideValue(
    summary: FieldMetadataOverrideSummary,
    newSerializedValue: string | null,
    reason: string | null,
    targetRecord: BaseEntity | null,
  ): Promise<MetadataOverrideActionResult> {
    const provider = this.provider;
    if (!provider || !this.CanEditSummary(summary)) {
      return { Success: false, Message: 'You do not have permission to edit Metadata Overrides.' };
    }

    const record = targetRecord ?? this.record;
    const upsertResult = await this.upsertInstallOrUpdateWinningOverride(
      provider,
      record,
      summary,
      newSerializedValue,
      reason,
    );
    if (!upsertResult.Success) {
      return upsertResult;
    }

    if (record) {
      const applyResult = await this.applySerializedValueToTargetRecord(record, summary.FieldName, newSerializedValue);
      if (!applyResult.Success) {
        return applyResult;
      }
      await this.LoadForRecord(record, provider, true);
    }
    return { Success: true, Message: `Updated override for ${summary.FieldName}.` };
  }

  /** Accepts the new upstream core baseline (`OverrideValue = StoredCoreValue`, `Status = 'Active'`). */
  public async AcceptNewCore(
    summary: FieldMetadataOverrideSummary,
    targetRecord: BaseEntity | null,
  ): Promise<MetadataOverrideActionResult> {
    const provider = this.provider;
    if (!provider || !this.canUpdate) {
      return { Success: false, Message: 'You do not have permission to update Metadata Overrides.' };
    }

    const target = summary.WinningOverride;
    target.OverrideValue = target.StoredCoreValue;
    target.Status = 'Active';
    target.ValidationErrorMessage = null;
    const saved = await target.Save();
    if (!saved) {
      return {
        Success: false,
        Message: formatEntityError(target, `Failed accepting new core value for ${summary.FieldName}.`),
      };
    }

    const record = targetRecord ?? this.record;
    if (record) {
      const applyResult = await this.applySerializedValueToTargetRecord(
        record,
        summary.FieldName,
        target.StoredCoreValue,
      );
      if (!applyResult.Success) {
        return applyResult;
      }
      await this.LoadForRecord(record, provider, true);
    }
    return { Success: true, Message: `Accepted new core baseline for ${summary.FieldName}.` };
  }

  /**
   * Reverts the field to its root `StoredCoreValue`:
   * 1. Verifies per-row `Delete`/`Update` permissions upfront.
   * 2. Deletes install overrides leaf-to-root and disables app-shipped overrides FIRST.
   * 3. Restores the target record column to root `StoredCoreValue` via validated `BaseEntity.Save()`.
   */
  public async RevertToCore(
    summary: FieldMetadataOverrideSummary,
    targetRecord: BaseEntity | null,
  ): Promise<MetadataOverrideActionResult> {
    const provider = this.provider;
    if (!provider || !this.CanRevertSummary(summary)) {
      return { Success: false, Message: 'You do not have permission to remove or disable these Metadata Overrides.' };
    }

    // Delete install overrides leaf-to-root and disable app-shipped overrides BEFORE mutating the target record.
    const reversed = [...summary.Overrides].reverse();
    for (const override of reversed) {
      if (!override.ApplicationID) {
        const deleted = await override.Delete();
        if (!deleted) {
          return {
            Success: false,
            Message: formatEntityError(override, `Failed deleting override ${override.ID}.`),
          };
        }
      } else {
        override.Status = 'Disabled';
        override.ValidationErrorMessage = null;
        const saved = await override.Save();
        if (!saved) {
          return {
            Success: false,
            Message: formatEntityError(override, `Failed disabling override ${override.ID}.`),
          };
        }
      }
    }

    const record = targetRecord ?? this.record;
    if (record) {
      const applyResult = await this.applySerializedValueToTargetRecord(
        record,
        summary.FieldName,
        summary.RootStoredCoreValue,
      );
      if (!applyResult.Success) {
        return applyResult;
      }
      await this.LoadForRecord(record, provider, true);
    }
    return { Success: true, Message: `Reverted ${summary.FieldName} to core value.` };
  }

  /**
   * Resolves a sibling `'Conflict'` by chaining `winnerOverride` atop `parentOverride` (`ParentID`),
   * clearing the conflict status cleanly. Rejects invalid App-over-Install layering and rolls back
   * `parentOverride` if saving `winnerOverride` fails.
   */
  public async SetPrecedence(
    winnerOverride: MJMetadataOverrideEntity,
    parentOverride: MJMetadataOverrideEntity,
    targetRecord: BaseEntity | null,
  ): Promise<MetadataOverrideActionResult> {
    const provider = this.provider;
    if (!provider || !this.canUpdate) {
      return { Success: false, Message: 'You do not have permission to update Metadata Overrides.' };
    }
    if (!CanOverrideLayerOver(winnerOverride, parentOverride)) {
      return {
        Success: false,
        Message: 'An Open App override cannot layer on top of an Install override.',
      };
    }

    const previousParentStatus = parentOverride.Status;
    const previousParentError = parentOverride.ValidationErrorMessage;
    let updatedParent = false;

    // Ensure parent is Active before chaining child on top of it.
    if (parentOverride.Status === 'Conflict') {
      parentOverride.Status = 'Active';
      parentOverride.ValidationErrorMessage = null;
      const parentSaved = await parentOverride.Save();
      if (!parentSaved) {
        return {
          Success: false,
          Message: formatEntityError(parentOverride, 'Failed updating parent override status.'),
        };
      }
      updatedParent = true;
    }

    winnerOverride.ParentID = parentOverride.ID;
    winnerOverride.StoredCoreValue = parentOverride.OverrideValue;
    winnerOverride.Status = 'Active';
    winnerOverride.ValidationErrorMessage = null;
    const saved = await winnerOverride.Save();
    if (!saved) {
      if (updatedParent) {
        parentOverride.Status = previousParentStatus;
        parentOverride.ValidationErrorMessage = previousParentError;
        await parentOverride.Save();
      }
      return {
        Success: false,
        Message: formatEntityError(winnerOverride, 'Failed setting override precedence.'),
      };
    }

    const record = targetRecord ?? this.record;
    if (record) {
      const applyResult = await this.applySerializedValueToTargetRecord(
        record,
        winnerOverride.FieldName,
        winnerOverride.OverrideValue,
      );
      if (!applyResult.Success) {
        return applyResult;
      }
      await this.LoadForRecord(record, provider, true);
    }
    return { Success: true, Message: `Precedence updated for ${winnerOverride.FieldName}.` };
  }

  private async upsertInstallOrUpdateWinningOverride(
    provider: IMetadataProvider,
    record: BaseEntity | null,
    summary: FieldMetadataOverrideSummary,
    newSerializedValue: string | null,
    reason: string | null,
  ): Promise<MetadataOverrideActionResult> {
    const existingInstall = summary.Overrides.find((o) => !o.ApplicationID);
    const targetOverride = existingInstall ?? (summary.WinningOverride.ApplicationID ? null : summary.WinningOverride);

    if (targetOverride) {
      if (!this.canUpdate) {
        return { Success: false, Message: 'You do not have permission to update Metadata Overrides.' };
      }
      targetOverride.OverrideValue = newSerializedValue;
      targetOverride.Reason = reason;
      targetOverride.Status = 'Active';
      targetOverride.ValidationErrorMessage = null;
      const saved = await targetOverride.Save();
      if (!saved) {
        return {
          Success: false,
          Message: formatEntityError(targetOverride, `Failed saving override for ${summary.FieldName}.`),
        };
      }
      return { Success: true, Message: 'Saved override.' };
    }

    if (!this.canCreate) {
      return { Success: false, Message: 'You do not have permission to create Metadata Overrides.' };
    }
    // Winning override belongs to an Open App — create a layered Install override parented on it.
    const installOverride = await provider.GetEntityObject<MJMetadataOverrideEntity>(
      'MJ: Metadata Overrides',
      provider.CurrentUser,
    );
    installOverride.NewRecord();
    installOverride.ParentID = summary.WinningOverride.ID;
    installOverride.ApplicationID = null;
    installOverride.EntityID = record?.EntityInfo.ID ?? summary.WinningOverride.EntityID;
    installOverride.EntityName = record?.EntityInfo.Name ?? summary.WinningOverride.EntityName;
    installOverride.RecordID = record ? record.PrimaryKey.ToRecordID() : summary.WinningOverride.RecordID;
    installOverride.FieldName = summary.FieldName;
    installOverride.StoredCoreValue = summary.WinningOverride.OverrideValue;
    installOverride.OverrideValue = newSerializedValue;
    installOverride.Reason = reason;
    installOverride.Status = 'Active';
    const saved = await installOverride.Save();
    if (!saved) {
      return {
        Success: false,
        Message: formatEntityError(installOverride, `Failed creating install override for ${summary.FieldName}.`),
      };
    }
    return { Success: true, Message: 'Created layered install override.' };
  }

  private async applySerializedValueToTargetRecord(
    record: BaseEntity,
    fieldName: string,
    serializedValue: string | null,
  ): Promise<MetadataOverrideActionResult> {
    const fieldInfo = record.EntityInfo.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    if (!fieldInfo) {
      return { Success: false, Message: `Field '${fieldName}' not found on '${record.EntityInfo.Name}'.` };
    }
    const decoded = DeserializeOverrideFieldValue(serializedValue, fieldInfo);
    if (!decoded.Success) {
      return { Success: false, Message: decoded.ErrorMessage || `Invalid value for '${fieldName}'.` };
    }

    return this.RunInsideOverrideApplyGuard(async () => {
      record.Set(fieldInfo.Name, decoded.Value);
      const saved = await record.Save();
      if (!saved) {
        return {
          Success: false,
          Message: formatEntityError(record, `Failed updating ${record.EntityInfo.Name}.${fieldInfo.Name}.`),
        };
      }
      return { Success: true, Message: 'Target record updated.' };
    });
  }
}

/** Convenience helper checking whether `entityInfo` grants a specific permission type to `provider.CurrentUser`. */
export function HasMetadataOverrideEntityPermission(
  provider: IMetadataProvider | null | undefined,
  permission: EntityPermissionType,
): boolean {
  if (!provider) {
    return false;
  }
  const entityInfo: EntityInfo | undefined = provider.EntityByName('MJ: Metadata Overrides');
  const currentUser = provider.CurrentUser;
  if (!entityInfo || !currentUser || typeof entityInfo.GetUserPermisions !== 'function') {
    return false;
  }
  const perms = entityInfo.GetUserPermisions(currentUser);
  if (!perms) {
    return false;
  }
  switch (permission) {
    case EntityPermissionType.Read:
      return perms.CanRead === true;
    case EntityPermissionType.Create:
      return perms.CanCreate === true;
    case EntityPermissionType.Update:
      return perms.CanUpdate === true;
    case EntityPermissionType.Delete:
      return perms.CanDelete === true;
    default:
      return false;
  }
}
