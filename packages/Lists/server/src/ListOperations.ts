import {
  CompositeKey,
  EntityInfo,
  IMetadataProvider,
  LogError,
  LogStatus,
  Metadata,
  RunView,
  ServerOperationScopeManager,
  UserInfo,
} from '@memberjunction/core';
import { MJListDetailEntity, MJListEntity, MJUserRoutineEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual, UUIDSet } from '@memberjunction/global';

import {
  ComputeSourceSignature,
  DeltaTokenVerificationError,
  SignDeltaToken,
  VerifyDeltaToken,
} from './deltaToken';
import { EmitListAuditLog } from './listAuditLog';
import { ListRefreshSource, type ListSourceDefinition } from './ListRefreshSource';
import type {
  ApplyResult,
  ApplyResultCode,
  DeltaTokenMode,
  DeltaTokenPayload,
  ListDelta,
  ListDeltaCounts,
  ListDeltaWarning,
  ListRefreshMode,
  ListRefreshPreview,
  ListRefreshPreviewOptions,
  ListSource,
  ListSourceChange,
  MaterializeFromQueryOptions,
  MaterializeOptions,
  ResolvedRecordSet,
  SetOpKind,
} from '@memberjunction/lists-base';

/** Target argument shared by `ComputeDelta` / `ComputeSetOp`.
 *  Server-internal — not exposed on the public type surface because no
 *  consumer outside this package needs to compose it. */
function runWithUnboundedRead<T>(fn: () => Promise<T>): Promise<T> {
  let runner: (<R>(work: () => R) => R) | undefined;
  try {
    const mgr = ServerOperationScopeManager?.Instance;
    if (mgr && typeof mgr.RunWithUnboundedRead === 'function') {
      runner = (work) => mgr.RunWithUnboundedRead(work);
    }
  } catch {
    // Partial unit-test mocks of @memberjunction/core may omit ServerOperationScopeManager.
  }
  return runner ? runner(fn) : fn();
}

export type DeltaTarget = ListSource | 'new';

/** Where a list being created comes from, so it can refresh. */
type NewListLineage =
  | { kind: 'view'; viewId: string; filterSnapshot: string | null; refreshMode: ListRefreshMode; useSnapshot: boolean }
  | {
      kind: 'query';
      queryId: string;
      parameters: Record<string, unknown> | undefined;
      keyField: string;
      refreshMode: ListRefreshMode;
      autoRefresh: boolean;
    };

/** A list member to insert: its record ID, its position in the list and, optionally, its status. */
interface ListMemberSeed {
  recordId: string;
  sequence: number;
  status?: MJListDetailEntity['Status'];
}

/** Options for {@link ListOperations.AddRecordsToList}. */
export interface AddRecordsToListOptions {
  /** Status of the new members. Without it the database default applies. */
  Status?: MJListDetailEntity['Status'];
  /** When true, each new member's `Sequence` is its zero-based position in the input. Otherwise 0. */
  SequenceFromOrder?: boolean;
}

/** What a bulk member write did. `updated` is set only by operations that change existing members. */
interface MemberWriteOutcome {
  added: number;
  removed: number;
  updated?: number;
  failed: number;
  errors: string[];
}

/** A list loaded for a bulk member operation, or the result to return when it can't be used. */
type LoadedList = { ok: true; list: MJListEntity } | { ok: false; failure: ApplyResult };

/**
 * A provider that screens client SQL clauses (GenericDatabaseProvider does, as
 * `ClientClauseScreeningProvider` in `@memberjunction/generic-database-provider`).
 */
interface ClauseScreeningProvider {
  ScreenClientClause(clause: string, label: string, contextUser?: UserInfo, entityInfo?: EntityInfo): void;
}

function canScreenClauses(provider: IMetadataProvider | undefined): provider is IMetadataProvider & ClauseScreeningProvider {
  return !!provider && 'ScreenClientClause' in provider && typeof provider.ScreenClientClause === 'function';
}

/** The first candidate that is a string with non-whitespace content, or null. */
function firstNonBlank(...candidates: Array<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate;
  }
  return null;
}

/**
 * Core list-operations engine. Pure-ish TypeScript: takes a `UserInfo` +
 * optional `IMetadataProvider` and talks to data exclusively through
 * `Metadata` / `RunView` / `BaseEntity`. No GraphQL, no HTTP, no Angular.
 *
 * Public methods are PascalCase per MJ convention. Internal helpers are
 * camelCase. Every mutating method delegates through `ComputeDelta` →
 * `ApplyDelta` to enforce the drop-row warning contract.
 */
export class ListOperations {
  private readonly contextUser: UserInfo;
  private readonly provider: IMetadataProvider | undefined;

  constructor(contextUser: UserInfo, provider?: IMetadataProvider) {
    this.contextUser = contextUser;
    this.provider = provider;
  }

  /**
   * Resolve any `ListSource` to a concrete set of record IDs + the entity
   * name those IDs belong to. Never mutates. Used by every higher-level
   * operation (`ComputeDelta`, `ComputeSetOp`, audience resolution, etc.).
   *
   * Record IDs are returned in MJ List Detail format — single-PK entities
   * use the raw value; composite-PK entities use the canonical
   * `Field1|Value1||Field2|Value2` form (`CompositeKey.ToConcatenatedString`).
   */
  public async ResolveSource(source: ListSource): Promise<ResolvedRecordSet> {
    switch (source.kind) {
      case 'list':
        return this.resolveListSource(source.listId);
      case 'view':
        return this.resolveViewSource(source.viewId, source.runtimeParams);
      case 'adhoc':
        return this.resolveAdhocSource(source.entityName, source.extraFilter, source.alternateBaseView);
      default: {
        // Exhaustiveness check — if a new kind is added to ListSource the
        // compiler will reject this branch.
        const exhaustive: never = source;
        throw new Error(`Unknown ListSource kind: ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  /**
   * Return the current members of a list as record IDs. Convenience wrapper
   * over `ResolveSource({ kind: 'list', listId })`.
   */
  public async GetListMembers(listId: string): Promise<ResolvedRecordSet> {
    return this.resolveListSource(listId);
  }

  /**
   * Preview a refresh / materialization. Never mutates. Returns a fully
   * populated `ListDelta` including a signed `DeltaToken` that `ApplyDelta`
   * will accept (subject to TTL + re-computation + permission checks).
   *
   * - `target = 'new'`: equivalent to materializing a new list — every
   *   record in `source` becomes a `ToAdd`, no removals are possible.
   * - `target = ListSource(kind:'list')`: a refresh of that list against
   *   `source`. `mode` controls whether removals are allowed (`Sync`) or
   *   forbidden (`Additive`).
   */
  public async ComputeDelta(
    target: DeltaTarget,
    source: ListSource,
    mode: ListRefreshMode,
  ): Promise<ListDelta> {
    return this.computeDeltaFromSourceSet(target, await this.ResolveSource(source), mode);
  }

  /** `ComputeDelta` for a source already resolved to its records (a list's query source is resolved this way). */
  private async computeDeltaFromSourceSet(
    target: DeltaTarget,
    sourceSet: ResolvedRecordSet,
    mode: ListRefreshMode,
    sign: boolean = true,
  ): Promise<ListDelta> {
    if (target === 'new') {
      return await this.buildDelta({
        targetListId: null,
        entityName: sourceSet.EntityName,
        toAddIds: sourceSet.RecordIds,
        toRemoveIds: [],
        unchangedIds: [],
        warnings: this.buildWarnings(sourceSet, null, 0),
        tokenMode: mode,
        signatureRecordIds: sourceSet.RecordIds,
        targetTotal: 0,
        sign,
      });
    }

    const targetSet = await this.ResolveSource(target);
    this.assertEntitiesMatch(sourceSet, targetSet);

    const sourceIds = this.uniqueRecordIds(sourceSet.RecordIds);
    const targetIds = this.uniqueRecordIds(targetSet.RecordIds);
    const sourceLookup = new UUIDSet(sourceIds);
    const targetLookup = new UUIDSet(targetIds);

    const toAddIds = sourceIds.filter((id) => !targetLookup.Has(id));

    // Additive mode never drops — even if records exist in target but not in
    // source, leave them alone. Sync mode reconciles in both directions.
    const toRemoveIds =
      mode === 'Sync' ? targetIds.filter((id) => !sourceLookup.Has(id)) : [];

    const unchangedIds = targetIds.filter((id) => sourceLookup.Has(id));

    return await this.buildDelta({
      targetListId: target.kind === 'list' ? target.listId : null,
      entityName: sourceSet.EntityName,
      toAddIds,
      toRemoveIds,
      unchangedIds,
      warnings: this.buildWarnings(sourceSet, targetSet, toRemoveIds.length),
      tokenMode: mode,
      signatureRecordIds: sourceSet.RecordIds,
      targetTotal: targetIds.length,
      sign,
    });
  }

  /**
   * Preview a set-op (union / intersection / difference) across two or more
   * sources, optionally projected into a target list. Same drop-warning
   * semantics as `ComputeDelta`: any operation that would remove records
   * from an existing target sets `Counts.Remove > 0` and produces a
   * `WILL_REMOVE_RECORDS` warning.
   *
   * `difference` is left-to-right: `inputs[0] − inputs[1] − inputs[2] …`.
   */
  public async ComputeSetOp(
    op: SetOpKind,
    inputs: ListSource[],
    target?: DeltaTarget,
  ): Promise<ListDelta> {
    if (inputs.length < 2) {
      throw new Error(`ComputeSetOp requires at least 2 inputs, got ${inputs.length}`);
    }

    const resolved = await Promise.all(inputs.map((src) => this.ResolveSource(src)));
    const entityWarnings = this.detectMixedEntities(resolved);
    const entityName = resolved[0].EntityName;

    const resultIds = this.applySetOp(op, resolved);

    if (!target || target === 'new') {
      return await this.buildDelta({
        targetListId: null,
        entityName,
        toAddIds: resultIds,
        toRemoveIds: [],
        unchangedIds: [],
        warnings: entityWarnings,
        tokenMode: 'SetOp',
        signatureRecordIds: resultIds,
        targetTotal: 0,
      });
    }

    const targetSet = await this.ResolveSource(target);
    if (targetSet.EntityName !== entityName) {
      entityWarnings.push({
        Code: 'ENTITY_MISMATCH',
        Message: `Target list entity '${targetSet.EntityName}' differs from set-op entity '${entityName}'`,
        Details: { TargetEntity: targetSet.EntityName, SourceEntity: entityName },
      });
    }

    const resultUnique = this.uniqueRecordIds(resultIds);
    const targetUnique = this.uniqueRecordIds(targetSet.RecordIds);
    const resultLookup = new UUIDSet(resultUnique);
    const targetLookup = new UUIDSet(targetUnique);
    const toAddIds = resultUnique.filter((id) => !targetLookup.Has(id));
    const toRemoveIds = targetUnique.filter((id) => !resultLookup.Has(id));
    const unchangedIds = targetUnique.filter((id) => resultLookup.Has(id));

    return await this.buildDelta({
      targetListId: target.kind === 'list' ? target.listId : null,
      entityName,
      toAddIds,
      toRemoveIds,
      unchangedIds,
      warnings: [
        ...entityWarnings,
        ...this.buildWarnings(
          { EntityName: entityName, RecordIds: resultIds },
          targetSet,
          toRemoveIds.length,
        ),
      ],
      tokenMode: 'SetOp',
      signatureRecordIds: resultIds,
      targetTotal: targetUnique.length,
    });
  }

  /**
   * Apply a previously previewed `ListDelta` to its target list. Enforces
   * the full drop-row warning contract (server-side, non-bypassable):
   *
   *   1. The token must verify (signature + 5-min TTL).
   *   2. If the delta would remove records, `opts.ConfirmDrops` must be true.
   *   3. The target list's current membership must still equal what the
   *      preview observed — otherwise `STALE_DELTA` (UI is expected to
   *      re-preview and ask the user again).
   *   4. Caller must hold Editor permission (placeholder — Phase 2 wires
   *      the real ResourcePermission check).
   *
   * Only mutates when all four pass. Concurrent mutations between preview
   * and apply surface as `STALE_DELTA` rather than silently overwriting.
   */
  public async ApplyDelta(
    delta: ListDelta,
    opts: { ConfirmDrops: boolean; DeltaToken: string },
  ): Promise<ApplyResult> {
    const tokenResult = await this.verifyTokenForDelta(delta, opts.DeltaToken);
    if (!tokenResult.ok) return tokenResult.failure;
    return this.applyCheckedDelta(delta, opts.ConfirmDrops);
  }

  /**
   * Every guard of {@link ApplyDelta} except the token: the drop guard, the target check, the
   * Editor permission check and target-drift detection, then the mutations. The token proves a
   * delta came from this server; a delta computed and applied in the same server call (as
   * {@link RefreshFromSource} does) never leaves it, so it comes here directly and needs no signing
   * secret.
   */
  private async applyCheckedDelta(delta: ListDelta, confirmDrops: boolean): Promise<ApplyResult> {
    if (delta.Counts.Remove > 0 && !confirmDrops) {
      return this.failure(
        'DROP_NOT_CONFIRMED',
        `Apply would remove ${delta.Counts.Remove} record(s). Pass ConfirmDrops: true to proceed.`,
      );
    }

    if (!delta.TargetListId) {
      // New-list creation flows through MaterializeFromView (Phase 1), not
      // ApplyDelta directly — keeping ApplyDelta's contract single-purpose.
      return this.failure(
        'TARGET_NOT_FOUND',
        'ApplyDelta requires an existing TargetListId. Use MaterializeFromView for new lists.',
      );
    }

    const permission = await this.checkEditorPermission(delta.TargetListId);
    if (!permission.ok) return permission.failure;

    const staleness = await this.verifyTargetNotDrifted(delta);
    if (!staleness.ok) return staleness.failure;

    return this.applyDeltaMutations(delta);
  }

  /**
   * Materialize a new list from a User View. Creates an `MJ: List` record,
   * captures lineage when requested, and bulk-inserts the resolved members
   * as `MJ: List Details` rows.
   *
   * Lineage semantics:
   *   - `RememberLineage = false` → one-shot copy; the list cannot be
   *     refreshed against the view later. Useful when the user explicitly
   *     wants a frozen point-in-time snapshot decoupled from the view.
   *   - `RememberLineage = true, UseSnapshot = false` → list remembers
   *     `SourceViewID`; future refreshes re-run the **live** view.
   *   - `RememberLineage = true, UseSnapshot = true` → list remembers
   *     `SourceViewID` and a JSON snapshot of the view's filter state;
   *     future refreshes re-evaluate that **snapshot** even if the view
   *     itself has since been edited.
   *
   * Never produces drops (target is brand new) — no delta-token needed.
   */
  public async MaterializeFromView(viewId: string, opts: MaterializeOptions): Promise<ApplyResult> {
    // 1. Resolve the view's current members. This both validates the view
    //    exists and gives us the EntityID we need for the new list.
    const resolved = await this.ResolveSource({ kind: 'view', viewId });
    const entityInfo = this.metadata().EntityByName(resolved.EntityName);
    if (!entityInfo) {
      return this.failure('UNEXPECTED_ERROR', `Entity '${resolved.EntityName}' not found in metadata`);
    }

    // 2. Optionally snapshot the view's filter state for snapshot-mode refresh.
    const filterSnapshot = opts.RememberLineage && opts.UseSnapshot
      ? await this.captureViewFilterSnapshot(viewId)
      : null;

    // 3. Create + save the list record.
    const listResult = await this.createListWithLineage({
      entityId: entityInfo.ID,
      opts,
      lineage: opts.RememberLineage
        ? { kind: 'view', viewId, filterSnapshot, refreshMode: opts.RefreshMode, useSnapshot: opts.UseSnapshot }
        : null,
    });
    if (!listResult.ok) return listResult.failure;

    // 4. Bulk-insert the resolved members.
    return this.fillNewList(listResult.listId, resolved.RecordIds);
  }

  /**
   * Create a new list from a saved query's rows, linked to the query so it can refresh from it.
   *
   * The query runs as the acting user with `opts.Parameters`. The list stores the query, its
   * parameter values, the key column and the refresh mode, and takes the query's current definition
   * fingerprint, so a later edit to the query stops refreshes until the owner approves it. With
   * `AutoRefresh`, the list's refresh routine is created as it is saved.
   *
   * The entity and key column come from `opts` or, when left out, from the query's field metadata
   * (see `MaterializeFromQueryOptions`). Never produces drops, so no delta token is involved.
   */
  public async MaterializeFromQuery(queryId: string, opts: MaterializeFromQueryOptions): Promise<ApplyResult> {
    const key = await this.resolveQueryKey(queryId, opts);
    if (!key.ok) return key.failure;

    // Fingerprinted before the run, so an edit made in between is caught by the next refresh.
    const definition = await this.refreshSource().QueryDefinitionAsync(queryId);
    const resolved = await this.refreshSource().RunQueryRecordsAsync({
      QueryID: queryId,
      Parameters: opts.Parameters,
      KeyField: key.keyField,
      EntityInfo: key.entityInfo,
      Label: `query "${definition.Name}"`,
    });

    const listResult = await this.createListWithLineage({
      entityId: key.entityInfo.ID,
      opts,
      lineage: {
        kind: 'query',
        queryId,
        parameters: opts.Parameters,
        keyField: key.keyField,
        refreshMode: opts.RefreshMode,
        autoRefresh: opts.AutoRefresh ?? false,
      },
    });
    if (!listResult.ok) return listResult.failure;

    const result = await this.fillNewList(listResult.listId, resolved.RecordIds);
    // Saving a new source clears the list's fingerprint; this fill is its first refresh.
    await this.stampRefreshMetadata(listResult.listId, definition.Fingerprint);
    return result;
  }

  /**
   * Create a new list holding the given records, with no source: it never refreshes. For callers
   * that resolved the records themselves and have nothing a list can be linked to (for example SQL
   * that could not be saved as a query). `recordIds` are in `MJ: List Details.RecordID` form.
   */
  public async CreateListFromRecords(
    entityName: string,
    recordIds: readonly string[],
    opts: Pick<MaterializeOptions, 'ListName' | 'Description' | 'CategoryId'>,
  ): Promise<ApplyResult> {
    const entityInfo = this.metadata().EntityByName(entityName);
    if (!entityInfo) {
      return this.failure('UNEXPECTED_ERROR', `Entity '${entityName}' not found in metadata`);
    }
    const listResult = await this.createListWithLineage({ entityId: entityInfo.ID, opts, lineage: null });
    if (!listResult.ok) return listResult.failure;
    return this.fillNewList(listResult.listId, [...new Set(recordIds)]);
  }

  /**
   * Refresh an existing list against its source: a saved query (`SourceQueryID`) or a User View
   * (`SourceViewID`). A list with neither returns `TARGET_NOT_FOUND`.
   *
   * Before anything is computed, the source's current definition fingerprint is compared with the
   * one the list was linked against (`List.SourceFingerprint`). When they differ the refresh applies
   * nothing and returns `SOURCE_CHANGED`, and an active refresh routine is paused, until the owner
   * approves the new definition with `ApproveListSource`. A list with no stored fingerprint yet
   * takes the current one on its next successful refresh. `UseSnapshot` lists are frozen on purpose
   * and skip the check.
   *
   * When `list.UseSnapshot = true`, a view source is re-evaluated against the filter snapshot
   * captured at materialization time instead of the live view.
   *
   * In `Sync` mode, callers MUST pass `ConfirmDrops: true` or the server-side drop guard rejects the
   * apply with `DROP_NOT_CONFIRMED`. With no `mode`, the list's own `RefreshMode` applies, so a
   * scheduled routine follows the list when its owner changes the mode. On success,
   * `LastRefreshedAt`, `LastRefreshedByUserID` and (when empty) `SourceFingerprint` are updated.
   */
  public async RefreshFromSource(
    listId: string,
    mode: ListRefreshMode | null | undefined,
    opts: { ConfirmDrops: boolean },
  ): Promise<ApplyResult> {
    const loaded = await this.loadRefreshList(listId);
    if (!loaded.ok) return loaded.failure;
    const list = loaded.list;

    const definition = await this.currentDefinitionAsync(list);
    if (this.sourceChanged(list, definition)) {
      return this.handleSourceChanged(list, definition);
    }

    const sourceSet = await this.resolveRefreshSourceSet(list);
    if (!sourceSet.ok) return sourceSet.failure;

    const effectiveMode = mode ?? list.RefreshMode;
    // Computed and applied in this one call, so the delta is never signed (see applyCheckedDelta).
    const delta = await this.computeDeltaFromSourceSet({ kind: 'list', listId }, sourceSet.records, effectiveMode, false);
    const result = await this.applyCheckedDelta(delta, opts.ConfirmDrops);

    if (result.Success) await this.afterRefreshApplied(list, definition, delta, result, effectiveMode);
    return result;
  }

  /**
   * Previews what refreshing a list from its source would change, so a person can review it before
   * applying it with {@link ApplyRefreshPreview}. Unlike {@link ComputeDelta}, it works for every
   * kind of list source, query sources included. It never mutates, and a changed source returns
   * `SOURCE_CHANGED` without pausing the list's routine.
   *
   * With `AcceptCurrentSource` (owner only) it previews the source's current definition anyway, and
   * optionally new query parameter values, which is what approving the change would apply.
   */
  public async PreviewRefreshFromSource(
    listId: string,
    opts: ListRefreshPreviewOptions = {},
  ): Promise<ListRefreshPreview> {
    const loaded = await this.loadRefreshList(listId);
    if (!loaded.ok) return loaded.failure;
    const list = loaded.list;
    if (opts.AcceptCurrentSource && !UUIDsEqual(list.UserID, this.contextUser.ID)) {
      return this.failure('PERMISSION_DENIED', `Only the owner of list '${list.Name}' can preview a change to its source.`);
    }

    const definition = await this.currentDefinitionAsync(list);
    if (!opts.AcceptCurrentSource && this.sourceChanged(list, definition)) {
      return this.sourceChangedFailure(list, definition);
    }
    if (opts.AcceptCurrentSource && opts.Parameters !== undefined && list.SourceQueryID) {
      // In memory only: the list is never saved here.
      list.SourceQueryParameters = JSON.stringify(opts.Parameters);
    }

    const sourceSet = await this.resolveRefreshSourceSet(list);
    if (!sourceSet.ok) return sourceSet.failure;
    const delta = await this.computeDeltaFromSourceSet({ kind: 'list', listId }, sourceSet.records, opts.Mode ?? list.RefreshMode);
    return { Success: true, ResultCode: 'SUCCESS', Message: 'Preview only; nothing has changed.', Delta: delta };
  }

  /**
   * Applies a delta returned by {@link PreviewRefreshFromSource}, with the same guards as
   * {@link ApplyDelta}. It re-checks the source first: if the source changed since it was approved,
   * nothing is applied and the result is `SOURCE_CHANGED`. On success the list's refresh metadata is
   * stamped and, when the list changed, a "List Refreshed" audit row is written.
   */
  public async ApplyRefreshPreview(
    delta: ListDelta,
    opts: { ConfirmDrops: boolean; DeltaToken: string },
  ): Promise<ApplyResult> {
    if (!delta.TargetListId) {
      return this.failure('TARGET_NOT_FOUND', 'ApplyRefreshPreview requires the delta of an existing list.');
    }
    const loaded = await this.loadRefreshList(delta.TargetListId);
    if (!loaded.ok) return loaded.failure;
    const list = loaded.list;

    const definition = await this.currentDefinitionAsync(list);
    if (this.sourceChanged(list, definition)) return this.sourceChangedFailure(list, definition);

    const result = await this.ApplyDelta(delta, opts);
    if (result.Success) {
      await this.afterRefreshApplied(list, definition, delta, result, await this.tokenModeAsync(opts.DeltaToken));
    }
    return result;
  }

  /**
   * The list owner approves the current definition of the list's source after it changed, so
   * refreshes resume. Stores the current fingerprint (and, for a query whose parameters changed,
   * new parameter values), sets a paused refresh routine back to Active, writes a "List Source
   * Approved" audit row, then refreshes the list right away.
   *
   * Only the list's owner can approve. `Parameters` replaces `SourceQueryParameters` when given.
   */
  public async ApproveListSource(
    listId: string,
    opts: { ConfirmDrops: boolean; Parameters?: Record<string, unknown> },
  ): Promise<ApplyResult> {
    const loaded = await this.loadRefreshList(listId);
    if (!loaded.ok) return loaded.failure;
    const list = loaded.list;
    if (!UUIDsEqual(list.UserID, this.contextUser.ID)) {
      return this.failure('PERMISSION_DENIED', `Only the owner of list '${list.Name}' can approve a change to its source.`);
    }
    const definition = await this.refreshSource().CurrentDefinitionAsync(list);
    if (!definition) {
      return this.failure('TARGET_NOT_FOUND', `List '${listId}' has no source to approve.`);
    }
    const linkedFingerprint = list.SourceFingerprint;
    list.SourceFingerprint = definition.Fingerprint;
    if (opts.Parameters !== undefined && list.SourceQueryID) {
      list.SourceQueryParameters = JSON.stringify(opts.Parameters);
    }
    if (!(await list.Save())) {
      return this.failure('UNEXPECTED_ERROR', `Could not save the approval: ${list.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    await this.setRoutineStatus(list, 'Paused', 'Active');
    await this.emitAudit(list, 'List Source Approved', `${this.userLabel()} approved the current definition of ${definition.Kind} "${definition.Name}"`, {
      SourceKind: definition.Kind, SourceID: definition.ID, LinkedFingerprint: linkedFingerprint, ApprovedFingerprint: definition.Fingerprint,
    });
    return this.RefreshFromSource(listId, undefined, { ConfirmDrops: opts.ConfirmDrops });
  }

  /**
   * Add a view's results to an existing list. Always additive — never
   * removes existing members. Dedupes silently, so safe to re-run.
   *
   * No drop-confirmation needed (this op cannot drop). The implementation
   * pipes through `ComputeDelta` + `ApplyDelta` so it still gets the
   * token/staleness/permission machinery for free.
   */
  public async AddViewResultsToList(viewId: string, listId: string): Promise<ApplyResult> {
    const delta = await this.ComputeDelta(
      { kind: 'list', listId },
      { kind: 'view', viewId },
      'Additive',
    );
    return this.ApplyDelta(delta, { ConfirmDrops: false, DeltaToken: delta.DeltaToken });
  }

  /**
   * Adds records to a list. Records the list already holds are skipped and are not failures, and
   * a record given twice is added once. `recordIds` are in `MJ: List Details.RecordID` form.
   * `Counts.Added` is the number of rows inserted. A missing list returns `TARGET_NOT_FOUND`.
   * `opts` sets the status and the sequence of the new members.
   */
  public async AddRecordsToList(
    listId: string,
    recordIds: readonly string[],
    opts: AddRecordsToListOptions = {},
  ): Promise<ApplyResult> {
    const invalid = opts.Status ? this.checkDetailStatus(opts.Status) : null;
    if (invalid) return invalid;
    const target = await this.loadEditableList(listId);
    if (!target.ok) return target.failure;
    const seeds = this.uniqueRecordIds(recordIds).map((recordId, index) => ({
      recordId,
      sequence: opts.SequenceFromOrder ? index : 0,
      status: opts.Status,
    }));
    const outcome = await this.addMissingMemberSeeds(listId, seeds);
    return this.memberWriteResult(listId, outcome);
  }

  /**
   * Removes records from a list. Records the list does not hold are ignored. `Counts.Removed` is
   * the number of rows deleted. A missing list returns `TARGET_NOT_FOUND`.
   */
  public async RemoveRecordsFromList(listId: string, recordIds: readonly string[]): Promise<ApplyResult> {
    const target = await this.loadEditableList(listId);
    if (!target.ok) return target.failure;
    const removal = await this.removeDeltaRecords(listId, this.uniqueRecordIds(recordIds));
    return this.memberWriteResult(listId, { added: 0, removed: removal.removed, failed: removal.errors.length, errors: removal.errors });
  }

  /**
   * Creates a plain list (no source, never refreshes) owned by the acting user, with the source
   * list's description, entity and category, and copies every member with its `Sequence`. The
   * name is `opts.ListName`, or the source name followed by " (Copy)". `CreatedListId` and
   * `TargetListId` are the new list. A missing source list returns `TARGET_NOT_FOUND`.
   */
  public async DuplicateList(listId: string, opts: { ListName?: string } = {}): Promise<ApplyResult> {
    const source = await this.loadList(listId);
    if (!source.ok) return source.failure;
    const members = await this.loadMemberSeeds(listId);
    if (!members.ok) return members.failure;

    const created = await this.createListWithLineage({
      entityId: source.list.EntityID,
      opts: {
        ListName: opts.ListName?.trim() || `${source.list.Name} (Copy)`,
        Description: source.list.Description ?? undefined,
        CategoryId: source.list.CategoryID ?? undefined,
      },
      lineage: null,
    });
    if (!created.ok) return created.failure;

    const inserted = await this.insertListMemberSeeds(created.listId, members.seeds);
    return { ...this.memberWriteResult(created.listId, { ...inserted, removed: 0 }), CreatedListId: created.listId };
  }

  /**
   * Adds records to the target list the same way as {@link AddRecordsToList}. With
   * `RemoveFromSource`, the records are then removed from the source list, but only when every add
   * succeeded: after a failed add nothing is removed and the result is `PARTIAL_SUCCESS`. A failed
   * removal also gives `PARTIAL_SUCCESS`; `Message` says which of the two happened. Both
   * lists must exist (`TARGET_NOT_FOUND`), be different lists and hold the same entity.
   * `TargetListId` is the target list.
   */
  public async CopyRecordsToList(
    sourceListId: string,
    targetListId: string,
    recordIds: readonly string[],
    opts: { RemoveFromSource: boolean },
  ): Promise<ApplyResult> {
    const refusal = await this.checkCopyLists(sourceListId, targetListId);
    if (refusal) return refusal;

    const unique = this.uniqueRecordIds(recordIds);
    const added = await this.addMissingMembers(targetListId, unique);
    if (!opts.RemoveFromSource) return this.memberWriteResult(targetListId, added);
    if (added.failed > 0) {
      const result = this.memberWriteResult(targetListId, added);
      return { ...result, Message: `Added ${added.added} member(s), ${added.failed} failed; nothing was removed from the source list` };
    }

    const removal = await this.removeDeltaRecords(sourceListId, unique);
    const result = this.memberWriteResult(targetListId, {
      ...added,
      removed: removal.removed,
      failed: removal.errors.length,
      errors: removal.errors,
    });
    if (removal.errors.length === 0) return result;
    return {
      ...result,
      Message: `Added ${added.added} member(s) to the target list; removed ${removal.removed}, ${removal.errors.length} could not be removed from the source list`,
    };
  }

  /**
   * Sets `Status` on the list's members for the given records. The status must be one of the
   * `MJ: List Details.Status` values in metadata, or the result is `UNEXPECTED_ERROR` and nothing
   * changes. `Counts.Updated` is the number of rows saved. A missing list returns `TARGET_NOT_FOUND`.
   */
  public async SetRecordStatus(
    listId: string,
    recordIds: readonly string[],
    status: MJListDetailEntity['Status'],
  ): Promise<ApplyResult> {
    const invalid = this.checkDetailStatus(status);
    if (invalid) return invalid;
    const target = await this.loadEditableList(listId);
    if (!target.ok) return target.failure;

    const lookup = await this.loadMemberRows(listId, this.uniqueRecordIds(recordIds));
    const saved = await this.saveMemberStatus(listId, lookup.rows, status);
    return this.memberWriteResult(listId, {
      added: 0,
      removed: 0,
      updated: saved.updated,
      failed: saved.errors.length + lookup.errors.length,
      errors: [...lookup.errors, ...saved.errors],
    });
  }

  // --- private helpers --------------------------------------------------

  private async resolveListSource(listId: string): Promise<ResolvedRecordSet> {
    const md = this.metadata();
    const list = await md.GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
    const loaded = await list.Load(listId);
    if (!loaded) {
      throw new Error(`List '${listId}' not found`);
    }

    const entityName = this.resolveEntityNameFromList(list);

    const rv = this.runView();
    const result = await rv.RunView<MJListDetailEntity>({
      EntityName: 'MJ: List Details',
      ExtraFilter: `ListID='${EscapeSQLString(list.ID)}'`,
      Fields: ['RecordID'],
      ResultType: 'simple',
    }, this.contextUser);

    if (!result.Success) {
      LogError(`resolveListSource list=${list.ID}: ${result.ErrorMessage}`);
      throw new Error(`Failed to load list members for '${list.ID}'`);
    }

    return {
      EntityName: entityName,
      RecordIds: (result.Results ?? []).map((row) => String((row as { RecordID: string }).RecordID)),
      TotalCount: result.RowCount,
    };
  }

  private async resolveViewSource(
    viewId: string,
    runtimeParams: Record<string, unknown> | undefined,
  ): Promise<ResolvedRecordSet> {
    const rv = this.runView();
    // As the acting user: the server-side User Views lookup fails unscoped.
    const entityName = await RunView.GetEntityNameFromRunViewParams({ ViewID: viewId }, this.provider ?? null, this.contextUser);
    if (!entityName) {
      throw new Error(`Could not determine entity for view '${viewId}'`);
    }

    const entityInfo = this.metadata().EntityByName(entityName);
    if (!entityInfo) {
      throw new Error(`Entity '${entityName}' not found in metadata`);
    }
    const pkFields = entityInfo.PrimaryKeys.map((pk) => pk.Name);

    // runtimeParams is reserved on ListSource for a future parameterized-view
    // capability; RunView has no first-class runtime-parameter slot today, so
    // we ignore them at this layer rather than silently routing them somewhere
    // misleading. If/when MJ adds parameterized views, wire them in here.
    void runtimeParams;
    const result = await runWithUnboundedRead(() =>
      rv.RunView({
        ViewID: viewId,
        Fields: pkFields,
        ResultType: 'simple',
        // A list source is every match, not the entity's UserViewMaxRows page.
        IgnoreMaxRows: true,
      }, this.contextUser)
    );

    if (!result.Success) {
      throw new Error(`Failed to run view '${viewId}': ${result.ErrorMessage}`);
    }

    return {
      EntityName: entityName,
      RecordIds: (result.Results ?? []).map((row) => this.serializeRecordId(entityInfo, row as Record<string, unknown>)),
      TotalCount: result.RowCount,
    };
  }

  private async resolveAdhocSource(
    entityName: string,
    extraFilter: string,
    alternateBaseView?: string,
  ): Promise<ResolvedRecordSet> {
    const entityInfo = this.metadata().EntityByName(entityName);
    if (!entityInfo) {
      throw new Error(`Entity '${entityName}' not found in metadata`);
    }
    const pkFields = entityInfo.PrimaryKeys.map((pk) => pk.Name);
    this.screenAdhocFilter(extraFilter, entityInfo);

    const rv = this.runView();
    const result = await runWithUnboundedRead(() =>
      rv.RunView({
        EntityName: entityName,
        ExtraFilter: extraFilter,
        Fields: pkFields,
        ResultType: 'simple',
        // A list source is every match, not the entity's UserViewMaxRows page.
        IgnoreMaxRows: true,
        ...(alternateBaseView ? { AlternateBaseView: alternateBaseView } : {}),
      }, this.contextUser)
    );

    if (!result.Success) {
      throw new Error(`Failed to run ad-hoc filter on '${entityName}': ${result.ErrorMessage}`);
    }

    return {
      EntityName: entityName,
      RecordIds: (result.Results ?? []).map((row) => this.serializeRecordId(entityInfo, row as Record<string, unknown>)),
      TotalCount: result.RowCount,
    };
  }

  /**
   * SECURITY — refuses an ad-hoc filter the provider's client-clause screen refuses, with the
   * acting user, before it runs. The text comes from a client (`ListSourceInput{Kind:'adhoc'}`, and
   * the Compose Lists, Refresh List From Source, Resolve Audience and Send To Audience actions) or
   * from a list's stored `SourceFilterSnapshot`, which the list owner can edit. Fails closed when
   * the provider cannot screen.
   */
  private screenAdhocFilter(extraFilter: string, entityInfo: EntityInfo): void {
    if (!extraFilter.trim()) return;
    const provider = this.provider ?? Metadata.Provider;
    if (!canScreenClauses(provider)) {
      throw new Error(`Ad-hoc filter on '${entityInfo.Name}' refused: the data provider cannot screen client SQL`);
    }
    provider.ScreenClientClause(extraFilter, 'ExtraFilter', this.contextUser, entityInfo);
  }

  /**
   * Resolve a list's entity name from its `EntityID` foreign key.
   * Single-entity is intentional — multi-entity lists are not supported.
   */
  private resolveEntityNameFromList(list: MJListEntity): string {
    const md = this.metadata();
    // EntityByID is O(1) over the pre-populated entity map; Entities.find
    // is an O(N) array scan and the documented anti-pattern.
    const entity: EntityInfo | undefined = md.EntityByID(list.EntityID);
    if (!entity) {
      throw new Error(`List '${list.ID}' references unknown EntityID '${list.EntityID}'`);
    }
    return entity.Name;
  }

  /**
   * Serialize a primary-key tuple into the MJ List Detail `RecordID` format.
   * Single-PK entities return the raw value; composite-PK entities use the
   * canonical `Field1|Value1||Field2|Value2` concatenation matching
   * `CompositeKey.ToConcatenatedString` defaults.
   */
  private serializeRecordId(entityInfo: EntityInfo, row: Record<string, unknown>): string {
    return CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment();
  }

  private async buildDelta(args: {
    targetListId: string | null;
    entityName: string;
    toAddIds: string[];
    toRemoveIds: string[];
    unchangedIds: string[];
    warnings: ListDeltaWarning[];
    tokenMode: DeltaTokenMode;
    signatureRecordIds: string[];
    /** Size of the target as previewed (0 for a new list). */
    targetTotal: number;
    /** False for a delta applied in the same server call: it carries an empty `DeltaToken`. */
    sign?: boolean;
  }): Promise<ListDelta> {
    const counts: ListDeltaCounts = {
      Add: args.toAddIds.length,
      Remove: args.toRemoveIds.length,
      Unchanged: args.unchangedIds.length,
      SourceTotal: args.toAddIds.length + args.unchangedIds.length,
      // Not Unchanged + Remove: Additive mode keeps target-only records without listing them.
      TargetTotal: args.targetTotal,
    };
    return {
      TargetListId: args.targetListId,
      EntityName: args.entityName,
      ToAdd: args.toAddIds,
      ToRemove: args.toRemoveIds,
      Unchanged: args.unchangedIds,
      Counts: counts,
      Warnings: args.warnings,
      DeltaToken: args.sign === false ? '' : await this.signDeltaAsync(args),
    };
  }

  private async signDeltaAsync(args: { targetListId: string | null; tokenMode: DeltaTokenMode; signatureRecordIds: string[] }): Promise<string> {
    // The source signature feeds the token payload, so build them in sequence.
    const ssig = await ComputeSourceSignature(args.signatureRecordIds);
    const payload: DeltaTokenPayload = {
      v: 1,
      tid: args.targetListId,
      ssig,
      m: args.tokenMode,
      iat: Date.now(),
    };
    return SignDeltaToken(payload);
  }

  private buildWarnings(
    sourceSet: { EntityName: string; RecordIds: string[] },
    targetSet: ResolvedRecordSet | null,
    removeCount: number,
  ): ListDeltaWarning[] {
    const out: ListDeltaWarning[] = [];
    if (removeCount > 0) {
      out.push({
        Code: 'WILL_REMOVE_RECORDS',
        Message: `${removeCount} record(s) will be removed from the target list`,
        Details: { Count: removeCount },
      });
    }
    if (sourceSet.RecordIds.length === 0) {
      out.push({
        Code: 'EMPTY_SOURCE',
        Message: 'Source resolved to zero records',
      });
    }
    if (targetSet && targetSet.RecordIds.length === 0) {
      out.push({
        Code: 'EMPTY_TARGET',
        Message: 'Target list has no current members',
      });
    }
    if (targetSet && sourceSet.EntityName !== targetSet.EntityName) {
      out.push({
        Code: 'ENTITY_MISMATCH',
        Message: `Source entity '${sourceSet.EntityName}' does not match target entity '${targetSet.EntityName}'`,
        Details: { SourceEntity: sourceSet.EntityName, TargetEntity: targetSet.EntityName },
      });
    }
    return out;
  }

  /**
   * Apply a set-op across N already-resolved sources. We accept the resolved
   * sets (not raw `ListSource[]`) so callers can decide how to handle mixed
   * entities before we collapse identities to strings.
   */
  private applySetOp(op: SetOpKind, resolved: ResolvedRecordSet[]): string[] {
    if (resolved.length === 0) return [];
    const lookups = resolved.map((r) => new UUIDSet(r.RecordIds));
    const firstUnique = this.uniqueRecordIds(resolved[0].RecordIds);
    switch (op) {
      case 'union': {
        const seen = new UUIDSet();
        const out: string[] = [];
        for (const r of resolved) {
          for (const id of r.RecordIds) {
            if (!id || seen.Has(id)) continue;
            seen.Add(id);
            out.push(id);
          }
        }
        return out;
      }
      case 'intersection': {
        const [, ...rest] = lookups;
        return firstUnique.filter((id) => rest.every((s) => s.Has(id)));
      }
      case 'difference': {
        const subtract = new UUIDSet();
        for (let i = 1; i < resolved.length; i++) {
          for (const id of resolved[i].RecordIds) subtract.Add(id);
        }
        return firstUnique.filter((id) => !subtract.Has(id));
      }
      default: {
        const exhaustive: never = op;
        throw new Error(`Unknown set-op kind: ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  private detectMixedEntities(resolved: ResolvedRecordSet[]): ListDeltaWarning[] {
    const entities = new Set(resolved.map((r) => r.EntityName));
    if (entities.size <= 1) return [];
    return [
      {
        Code: 'ENTITY_MISMATCH',
        Message: `Set-op inputs span multiple entities: ${[...entities].join(', ')}`,
        Details: { Entities: [...entities] },
      },
    ];
  }

  private assertEntitiesMatch(a: ResolvedRecordSet, b: ResolvedRecordSet): void {
    // Surface a warning rather than throw — the caller (UI) decides whether
    // to proceed. The actual mismatch is captured in `buildWarnings` so it
    // appears in `delta.Warnings` for the user.
    void a;
    void b;
  }

  private async verifyTokenForDelta(
    delta: ListDelta,
    token: string,
  ): Promise<{ ok: true; payload: DeltaTokenPayload } | { ok: false; failure: ApplyResult }> {
    let payload: DeltaTokenPayload;
    try {
      payload = await VerifyDeltaToken(token);
    } catch (e) {
      const isExpired = e instanceof DeltaTokenVerificationError && e.Code === 'EXPIRED_TOKEN';
      return {
        ok: false,
        failure: this.failure(
          isExpired ? 'STALE_DELTA' : 'INVALID_TOKEN',
          e instanceof Error ? e.message : String(e),
        ),
      };
    }

    // Token must describe the same target the delta does — prevents replay
    // of a token issued for list A against list B.
    if (payload.tid !== delta.TargetListId) {
      return {
        ok: false,
        failure: this.failure('INVALID_TOKEN', 'Delta token target does not match delta target'),
      };
    }

    // The signature is over the *source* record IDs at preview time. If the
    // source has been mutated since the preview, the token's `ssig` will no
    // longer match what `ComputeDelta` would produce now. Higher-level
    // operations (which know the source) re-resolve and re-check; the
    // generic `ApplyDelta` path trusts the token here and relies on
    // target-drift detection below to catch concurrent mutations.
    return { ok: true, payload };
  }

  private async verifyTargetNotDrifted(
    delta: ListDelta,
  ): Promise<{ ok: true } | { ok: false; failure: ApplyResult }> {
    if (!delta.TargetListId) return { ok: true };
    // Re-resolve via the public method so consumers can intercept the
    // resolution (tests do this; future caching layers might too).
    const current = await this.ResolveSource({ kind: 'list', listId: delta.TargetListId });
    const expected = this.uniqueRecordIds([...delta.Unchanged, ...delta.ToRemove]);
    const actual = new UUIDSet(current.RecordIds);

    // Compare the size against the target as previewed, not against `expected`: Additive mode
    // keeps target-only records without listing them, so `expected` is smaller than an
    // unchanged target whenever the source has dropped a member.
    if (actual.Size !== delta.Counts.TargetTotal) {
      return { ok: false, failure: this.failure('STALE_DELTA', 'Target list has been modified since preview was generated.') };
    }
    for (const id of expected) {
      if (!actual.Has(id)) {
        return {
          ok: false,
          failure: this.failure('STALE_DELTA', 'Target list has been modified since preview was generated.'),
        };
      }
    }
    return { ok: true };
  }

  /**
   * Placeholder for the Phase 2 ResourcePermission check. Phase 0 ships a
   * stub so the call site exists and the failure mode is reachable in
   * tests, but it currently always passes — server bootstrap MUST wire in
   * the real check before Phase 2 ships.
   */
  private async checkEditorPermission(
    targetListId: string,
  ): Promise<{ ok: true } | { ok: false; failure: ApplyResult }> {
    void targetListId;
    return { ok: true };
  }

  /**
   * Idempotent batch apply. We persist add/remove independently so a
   * single bad record (e.g. constraint violation) doesn't abort the whole
   * delta — we collect failures and surface a `PARTIAL_SUCCESS` result.
   */
  private async applyDeltaMutations(delta: ListDelta): Promise<ApplyResult> {
    let added = 0;
    let removed = 0;
    let failed = 0;
    const errors: string[] = [];

    if (delta.ToAdd.length > 0) {
      const inserted = await this.insertListMembers(delta.TargetListId!, delta.ToAdd);
      added = inserted.added;
      failed += inserted.failed;
      errors.push(...inserted.errors);
    }

    if (delta.ToRemove.length > 0) {
      const removal = await this.removeDeltaRecords(delta.TargetListId!, delta.ToRemove);
      removed = removal.removed;
      failed += removal.errors.length;
      errors.push(...removal.errors);
    }

    const success = failed === 0;
    const code: ApplyResultCode = success ? 'SUCCESS' : 'PARTIAL_SUCCESS';
    const result: ApplyResult = {
      Success: success,
      ResultCode: code,
      Message: success
        ? `Applied delta: +${added} / -${removed}`
        : `Applied with errors: +${added} / -${removed}, ${failed} failed`,
      TargetListId: delta.TargetListId!,
      Counts: { Added: added, Removed: removed, Failed: failed },
      Errors: errors.length > 0 ? errors : undefined,
    };

    LogStatus(
      `ListOperations.ApplyDelta target=${delta.TargetListId} +${added}/-${removed}/!${failed}`,
    );
    return result;
  }

  /**
   * Deletes the `MJ: List Details` rows of one list for the given record IDs. The lookup is scoped
   * to that `ListID`, so a bad RecordID can't drop rows from another list. Record IDs the list
   * does not hold are not counted.
   */
  private async removeDeltaRecords(
    targetListId: string,
    recordIds: readonly string[],
  ): Promise<{ removed: number; errors: string[] }> {
    const lookup = await this.loadMemberRows(targetListId, recordIds);
    const errors = [...lookup.errors];
    let removed = 0;

    await this.forEachConcurrent(lookup.rows, ListOperations.WRITE_CONCURRENCY, async (detail) => {
      if (await detail.Delete()) {
        removed++;
        return;
      }
      const msg = detail.LatestResult?.CompleteMessage ?? 'unknown error';
      errors.push(`Failed to remove '${detail.RecordID}': ${msg}`);
      LogError(`List member remove failed for list ${targetListId} record ${detail.RecordID}: ${msg}`);
    });
    return { removed, errors };
  }

  /**
   * Loads the `MJ: List Details` rows of one list for the given record IDs, as entity objects.
   * The IDs are looked up {@link LOOKUP_CHUNK_SIZE} at a time. A failed lookup reports one error
   * per record ID in that chunk.
   */
  private async loadMemberRows(
    listId: string,
    recordIds: readonly string[],
  ): Promise<{ rows: MJListDetailEntity[]; errors: string[] }> {
    const rows: MJListDetailEntity[] = [];
    const errors: string[] = [];
    for (const chunk of this.chunk(recordIds, ListOperations.LOOKUP_CHUNK_SIZE)) {
      const result = await this.runView().RunView<MJListDetailEntity>({
        EntityName: 'MJ: List Details',
        ExtraFilter: this.memberFilter(listId, chunk),
        ResultType: 'entity_object',
      }, this.contextUser);
      if (result.Success) rows.push(...(result.Results ?? []));
      else {
        LogError(`loadMemberRows list=${listId}: ${result.ErrorMessage}`);
        errors.push(...chunk.map((id) => `Lookup failed for '${id}'`));
      }
    }
    return { rows, errors };
  }

  /**
   * The record IDs, of those given, that the list already holds. `unchecked` holds the IDs whose
   * lookup failed, so a caller can leave them alone rather than risk a duplicate.
   */
  private async findMemberRecordIds(
    listId: string,
    recordIds: readonly string[],
  ): Promise<{ present: UUIDSet; unchecked: UUIDSet; errors: string[] }> {
    const present = new UUIDSet();
    const unchecked = new UUIDSet();
    const errors: string[] = [];
    for (const chunk of this.chunk(recordIds, ListOperations.LOOKUP_CHUNK_SIZE)) {
      const result = await this.runView().RunView<{ RecordID: string }>({
        EntityName: 'MJ: List Details',
        ExtraFilter: this.memberFilter(listId, chunk),
        Fields: ['RecordID'],
        ResultType: 'simple',
      }, this.contextUser);
      if (result.Success) {
        for (const row of result.Results ?? []) present.Add(row.RecordID);
      } else {
        LogError(`findMemberRecordIds list=${listId}: ${result.ErrorMessage}`);
        for (const id of chunk) unchecked.Add(id);
        errors.push(...chunk.map((id) => `Lookup failed for '${id}'`));
      }
    }
    return { present, unchecked, errors };
  }

  /** `ListID = <list> AND RecordID IN (<ids>)`, with every value escaped. */
  private memberFilter(listId: string, recordIds: readonly string[]): string {
    const ids = recordIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    return `ListID='${EscapeSQLString(listId)}' AND RecordID IN (${ids})`;
  }

  /** Inserts the given records the list does not hold yet. Records it holds are not failures. */
  private async addMissingMembers(listId: string, recordIds: readonly string[]): Promise<MemberWriteOutcome> {
    return this.addMissingMemberSeeds(listId, recordIds.map((recordId) => ({ recordId, sequence: 0 })));
  }

  /** {@link addMissingMembers} with a `Sequence` and an optional status for each member. */
  private async addMissingMemberSeeds(listId: string, seeds: readonly ListMemberSeed[]): Promise<MemberWriteOutcome> {
    const existing = await this.findMemberRecordIds(listId, seeds.map((seed) => seed.recordId));
    const missing = seeds.filter((seed) => !existing.present.Has(seed.recordId) && !existing.unchecked.Has(seed.recordId));
    const inserted = await this.insertListMemberSeeds(listId, missing);
    return {
      added: inserted.added,
      removed: 0,
      failed: inserted.failed + existing.unchecked.Size,
      errors: [...existing.errors, ...inserted.errors],
    };
  }

  /** Every member of a list with its `Sequence`, in `Sequence` order. */
  private async loadMemberSeeds(
    listId: string,
  ): Promise<{ ok: true; seeds: ListMemberSeed[] } | { ok: false; failure: ApplyResult }> {
    const result = await this.runView().RunView<{ RecordID: string; Sequence: number }>({
      EntityName: 'MJ: List Details',
      ExtraFilter: `ListID='${EscapeSQLString(listId)}'`,
      Fields: ['RecordID', 'Sequence'],
      OrderBy: 'Sequence',
      ResultType: 'simple',
    }, this.contextUser);
    if (!result.Success) {
      LogError(`loadMemberSeeds list=${listId}: ${result.ErrorMessage}`);
      return { ok: false, failure: this.failure('UNEXPECTED_ERROR', `Failed to load the members of list '${listId}'`) };
    }
    return { ok: true, seeds: (result.Results ?? []).map((row) => ({ recordId: row.RecordID, sequence: row.Sequence })) };
  }

  /** Sets `Status` on each row and saves it. */
  private async saveMemberStatus(
    listId: string,
    rows: readonly MJListDetailEntity[],
    status: MJListDetailEntity['Status'],
  ): Promise<{ updated: number; errors: string[] }> {
    let updated = 0;
    const errors: string[] = [];
    await this.forEachConcurrent(rows, ListOperations.WRITE_CONCURRENCY, async (detail) => {
      detail.Status = status;
      if (await detail.Save()) {
        updated++;
        return;
      }
      const msg = detail.LatestResult?.CompleteMessage ?? 'unknown error';
      errors.push(`Failed to update '${detail.RecordID}': ${msg}`);
      LogError(`List member status update failed for list ${listId} record ${detail.RecordID}: ${msg}`);
    });
    return { updated, errors };
  }

  /** Null when the status is one of the `MJ: List Details.Status` values in metadata, else the failure. */
  private checkDetailStatus(status: string): ApplyResult | null {
    const field = this.metadata().EntityByName('MJ: List Details')?.Fields.find((f) => f.Name === 'Status');
    const allowed = field?.EntityFieldValues.map((v) => v.Value) ?? [];
    if (allowed.includes(status)) return null;
    return this.failure('UNEXPECTED_ERROR', `'${status}' is not a valid list member status. Allowed values: ${allowed.join(', ')}`);
  }

  /** Loads a list. A missing list is `TARGET_NOT_FOUND`. */
  private async loadList(listId: string): Promise<LoadedList> {
    const list = await this.metadata().GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
    if (!(await list.Load(listId))) {
      return { ok: false, failure: this.failure('TARGET_NOT_FOUND', `List '${listId}' not found`) };
    }
    return { ok: true, list };
  }

  /** Loads a list whose members the acting user is about to change. */
  private async loadEditableList(listId: string): Promise<LoadedList> {
    const loaded = await this.loadList(listId);
    if (!loaded.ok) return loaded;
    const permission = await this.checkEditorPermission(listId);
    return permission.ok ? loaded : permission;
  }

  /** Null when both lists exist, can be edited, are different lists and hold the same entity; else the failure. */
  private async checkCopyLists(sourceListId: string, targetListId: string): Promise<ApplyResult | null> {
    if (UUIDsEqual(sourceListId, targetListId)) {
      return this.failure('UNEXPECTED_ERROR', 'The source and target lists are the same list.');
    }
    const source = await this.loadEditableList(sourceListId);
    if (!source.ok) return source.failure;
    const target = await this.loadEditableList(targetListId);
    if (!target.ok) return target.failure;
    if (!UUIDsEqual(source.list.EntityID, target.list.EntityID)) {
      return this.failure('UNEXPECTED_ERROR', `Lists '${source.list.Name}' and '${target.list.Name}' hold different entities.`);
    }
    return null;
  }

  /** The record IDs with repeats removed, first occurrence kept, compared case-insensitively. */
  private uniqueRecordIds(recordIds: readonly string[]): string[] {
    const seen = new UUIDSet();
    const unique: string[] = [];
    for (const id of recordIds) {
      if (!id || seen.Has(id)) continue;
      seen.Add(id);
      unique.push(id);
    }
    return unique;
  }

  /** `items` split into arrays of at most `size`. */
  private chunk<T>(items: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    return chunks;
  }

  /** The `ApplyResult` of a bulk member write on one list. */
  private memberWriteResult(listId: string, outcome: MemberWriteOutcome): ApplyResult {
    const ok = outcome.failed === 0;
    const summary = outcome.updated !== undefined
      ? `Updated ${outcome.updated} member(s)`
      : `Added ${outcome.added}, removed ${outcome.removed} member(s)`;
    LogStatus(`ListOperations list=${listId} +${outcome.added}/-${outcome.removed}/~${outcome.updated ?? 0}/!${outcome.failed}`);
    return {
      Success: ok,
      ResultCode: ok ? 'SUCCESS' : 'PARTIAL_SUCCESS',
      Message: ok ? summary : `${summary}, ${outcome.failed} failed`,
      TargetListId: listId,
      Counts: {
        Added: outcome.added,
        Removed: outcome.removed,
        Failed: outcome.failed,
        ...(outcome.updated !== undefined ? { Updated: outcome.updated } : {}),
      },
      Errors: outcome.errors.length > 0 ? outcome.errors : undefined,
    };
  }

  /** Loads the list a refresh or approval acts on. It must exist and have a source query or view. */
  private async loadRefreshList(
    listId: string,
  ): Promise<{ ok: true; list: MJListEntity } | { ok: false; failure: ApplyResult }> {
    const list = await this.metadata().GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
    if (!(await list.Load(listId))) {
      return { ok: false, failure: this.failure('TARGET_NOT_FOUND', `List '${listId}' not found`) };
    }
    if (!list.SourceViewID && !list.SourceQueryID) {
      return {
        ok: false,
        failure: this.failure(
          'TARGET_NOT_FOUND',
          `List '${listId}' has no source query or view — refresh is only supported for lists linked to a source.`,
        ),
      };
    }
    return { ok: true, list };
  }

  /** The records the list's source holds now: the query's rows, the view's, or the view snapshot's. */
  private async resolveRefreshSourceSet(
    list: MJListEntity,
  ): Promise<{ ok: true; records: ResolvedRecordSet } | { ok: false; failure: ApplyResult }> {
    if (list.SourceQueryID) {
      const entityInfo = this.metadata().EntityByID(list.EntityID);
      if (!entityInfo) {
        return { ok: false, failure: this.failure('UNEXPECTED_ERROR', `Entity '${list.EntityID}' of list '${list.ID}' not found in metadata.`) };
      }
      return { ok: true, records: await this.refreshSource().ResolveQueryRecordsAsync(list, entityInfo) };
    }
    if (!list.UseSnapshot) {
      return { ok: true, records: await this.ResolveSource({ kind: 'view', viewId: list.SourceViewID! }) };
    }
    // Snapshot mode — re-evaluate the captured filter against the list's entity.
    const adhoc = this.buildAdhocSourceFromSnapshot(list);
    if (!adhoc) {
      return {
        ok: false,
        failure: this.failure(
          'UNEXPECTED_ERROR',
          `List '${list.ID}' has UseSnapshot=1 but no usable SourceFilterSnapshot — re-materialize the list to capture one.`,
        ),
      };
    }
    return { ok: true, records: await this.ResolveSource(adhoc) };
  }

  /**
   * The list's source changed since it was linked or last approved. Nothing is applied. When the
   * list has an active refresh routine, it is paused and a "List Source Changed" audit row is
   * written, so later scheduled runs neither repeat the work nor repeat the owner's notification:
   * the routine's own failure notification for this run tells the owner.
   */
  private async handleSourceChanged(list: MJListEntity, definition: ListSourceDefinition): Promise<ApplyResult> {
    const failure = this.sourceChangedFailure(list, definition);
    const paused = await this.setRoutineStatus(list, 'Active', 'Paused');
    if (paused) {
      await this.emitAudit(list, 'List Source Changed', `The ${definition.Kind} "${definition.Name}" changed; refreshes of the list are paused until its owner approves the change`, {
        ...failure.SourceChange, RoutineID: list.RefreshRoutineID,
      });
    }
    return failure;
  }

  /** The `SOURCE_CHANGED` result for a list whose source no longer matches its stored fingerprint. */
  private sourceChangedFailure(list: MJListEntity, definition: ListSourceDefinition): ApplyResult & { SourceChange: ListSourceChange } {
    const change: ListSourceChange = {
      SourceKind: definition.Kind,
      SourceID: definition.ID,
      SourceName: definition.Name,
      ChangedAt: definition.UpdatedAt,
      LinkedFingerprint: list.SourceFingerprint ?? '',
      CurrentFingerprint: definition.Fingerprint,
    };
    const when = definition.UpdatedAt ? ` on ${definition.UpdatedAt.toISOString()}` : '';
    return {
      ...this.failure(
        'SOURCE_CHANGED',
        `The ${definition.Kind} "${definition.Name}" this list refreshes from changed${when}. Nothing was applied. ` +
          `The list's owner needs to review and approve the change before it refreshes again.`,
      ),
      TargetListId: list.ID,
      SourceChange: change,
    };
  }

  /** The source's current definition, or null for a snapshot list, which is frozen on purpose. */
  private async currentDefinitionAsync(list: MJListEntity): Promise<ListSourceDefinition | null> {
    return list.UseSnapshot ? null : this.refreshSource().CurrentDefinitionAsync(list);
  }

  /** True when the list has an approved fingerprint and its source no longer matches it. */
  private sourceChanged(list: MJListEntity, definition: ListSourceDefinition | null): definition is ListSourceDefinition {
    return !!definition && !!list.SourceFingerprint && definition.Fingerprint !== list.SourceFingerprint;
  }

  /** Stamps the refresh metadata and, when the list changed, writes a "List Refreshed" audit row. */
  private async afterRefreshApplied(
    list: MJListEntity,
    definition: ListSourceDefinition | null,
    delta: ListDelta,
    result: ApplyResult,
    mode: DeltaTokenMode | null,
  ): Promise<void> {
    await this.stampRefreshMetadata(list.ID, definition?.Fingerprint ?? null);
    const added = result.Counts?.Added ?? 0;
    const removed = result.Counts?.Removed ?? 0;
    if (added === 0 && removed === 0) return;
    const from = definition ? ` from ${definition.Kind} "${definition.Name}"` : ' from its source snapshot';
    await this.emitAudit(list, 'List Refreshed', `${this.userLabel()} refreshed the list${from}: +${added} / −${removed}`, {
      Mode: mode,
      Added: added,
      Removed: removed,
      Failed: result.Counts?.Failed ?? 0,
      RecordsBefore: delta.Counts.TargetTotal,
      RecordsAfter: delta.Counts.TargetTotal + added - removed,
      SourceKind: definition?.Kind ?? (list.SourceQueryID ? 'query' : 'view'),
      SourceID: definition?.ID ?? list.SourceQueryID ?? list.SourceViewID,
      SourceName: definition?.Name ?? null,
      SourceFingerprint: definition?.Fingerprint ?? null,
    });
  }

  /** The mode a verified delta token was issued for, or null when it can't be read. */
  private async tokenModeAsync(token: string): Promise<DeltaTokenMode | null> {
    try {
      return (await VerifyDeltaToken(token)).m;
    } catch {
      return null;
    }
  }

  /**
   * Moves the list's refresh routine from one status to another. Returns true when it changed; a
   * routine in any other status, or no routine, is left alone. Best effort: a failure is logged.
   */
  private async setRoutineStatus(
    list: MJListEntity,
    from: MJUserRoutineEntity['Status'],
    to: MJUserRoutineEntity['Status'],
  ): Promise<boolean> {
    if (!list.RefreshRoutineID) return false;
    const routine = await this.metadata().GetEntityObject<MJUserRoutineEntity>('MJ: User Routines', this.contextUser);
    if (!(await routine.Load(list.RefreshRoutineID)) || routine.Status !== from) return false;
    routine.Status = to;
    if (await routine.Save()) return true;
    LogError(`Could not set refresh routine ${routine.ID} of list ${list.ID} to ${to}: ${routine.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    return false;
  }

  private async emitAudit(list: MJListEntity, type: string, description: string, details: Record<string, unknown>): Promise<void> {
    await EmitListAuditLog({ Type: type, ListID: list.ID, Description: description, Details: details }, this.metadata(), this.contextUser, this.provider);
  }

  private userLabel(): string {
    return this.contextUser.Name ?? this.contextUser.Email;
  }

  private refreshSource(): ListRefreshSource {
    return new ListRefreshSource(this.contextUser, this.metadata(), this.runView(), this.provider);
  }

  /**
   * Parse the captured `SourceFilterSnapshot` and turn it into an ad-hoc
   * `ListSource`. The filter is the view's `whereClause`, which is what a live
   * view run applies: the view compiles its filter state or smart filter into
   * `WhereClause` on save, unless it's a hand-written custom clause, which is
   * stored there too. `customWhereClause` is the view's `CustomWhereClause`
   * bit (true when that clause was hand-written), never filter text, so it
   * plays no part here. `smartFilterWhereClause` is a fallback for a
   * snapshot whose `whereClause` is empty. Returns null if no usable clause is
   * present (in which case the caller surfaces a clear error).
   */
  private buildAdhocSourceFromSnapshot(list: MJListEntity): ListSource | null {
    if (!list.SourceFilterSnapshot) return null;

    const md = this.metadata();
    const entity = md.EntityByID(list.EntityID);
    if (!entity) return null;

    let parsed: {
      whereClause?: string | null;
      smartFilterWhereClause?: string | null;
      alternateBaseView?: string | null;
    };
    try {
      parsed = JSON.parse(list.SourceFilterSnapshot) as typeof parsed;
    } catch (e) {
      LogError(`RefreshFromSource: snapshot JSON parse failed for list ${list.ID}: ${e}`);
      return null;
    }

    const extraFilter = firstNonBlank(parsed.whereClause, parsed.smartFilterWhereClause);
    const altBaseView = parsed.alternateBaseView?.trim() || undefined;
    if (!extraFilter && !altBaseView) return null;

    return {
      kind: 'adhoc',
      entityName: entity.Name,
      extraFilter: extraFilter ?? '',
      ...(altBaseView ? { alternateBaseView: altBaseView } : {}),
    };
  }

  /**
   * Bump `LastRefreshedAt` + `LastRefreshedByUserID` after a successful
   * refresh. Best-effort — a failure here doesn't roll back the apply
   * (the records are already in the right state), but we do log it so
   * the discrepancy is observable.
   */
  private async stampRefreshMetadata(listId: string, sourceFingerprint: string | null): Promise<void> {
    const md = this.metadata();
    const list = await md.GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
    const loaded = await list.Load(listId);
    if (!loaded) {
      LogError(`stampRefreshMetadata: list ${listId} not found after apply`);
      return;
    }
    list.LastRefreshedAt = new Date();
    list.LastRefreshedByUserID = this.contextUser.ID;
    // A list linked before fingerprints existed takes the source's current one on its first refresh.
    if (!list.SourceFingerprint && sourceFingerprint) list.SourceFingerprint = sourceFingerprint;
    const ok = await list.Save();
    if (!ok) {
      LogError(
        `stampRefreshMetadata: save failed — ${list.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }

  private failure(code: ApplyResultCode, message: string): ApplyResult {
    return { Success: false, ResultCode: code, Message: message };
  }

  /**
   * Load the User View and serialize its filter state into a JSON blob.
   * We only capture the fields that actually drive the result set — grid
   * layout, sort, and smart-filter explanation are layout/explanation
   * metadata, not part of the filter contract, so they're omitted. The
   * snapshot is versioned (`v: 1`) so future schema evolutions can
   * branch on shape without breaking older snapshots.
   */
  private async captureViewFilterSnapshot(viewId: string): Promise<string | null> {
    const md = this.metadata();
    const view = await md.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', this.contextUser);
    const loaded = await view.Load(viewId);
    if (!loaded) {
      LogError(`captureViewFilterSnapshot: view ${viewId} not found`);
      return null;
    }
    const snapshot = {
      v: 1 as const,
      capturedAt: new Date().toISOString(),
      sourceViewId: viewId,
      entityId: view.EntityID,
      alternateBaseView: view.AlternateBaseView ?? null,
      whereClause: view.WhereClause ?? null,
      customWhereClause: view.CustomWhereClause ?? null,
      filterState: view.FilterState ?? null,
      customFilterState: view.CustomFilterState ?? null,
      smartFilterEnabled: view.SmartFilterEnabled ?? false,
      smartFilterWhereClause: view.SmartFilterWhereClause ?? null,
      sortState: view.SortState ?? null,
    };
    return JSON.stringify(snapshot);
  }

  /**
   * Create + save the parent `MJ: List` record. With no `lineage` the new list is a plain one-shot
   * copy with no upstream reference.
   */
  private async createListWithLineage(args: {
    entityId: string;
    opts: Pick<MaterializeOptions, 'ListName' | 'Description' | 'CategoryId'>;
    lineage: NewListLineage | null;
  }): Promise<{ ok: true; listId: string } | { ok: false; failure: ApplyResult }> {
    const md = this.metadata();
    const list = await md.GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
    list.NewRecord();
    list.Name = args.opts.ListName;
    list.EntityID = args.entityId;
    list.UserID = this.contextUser.ID;
    if (args.opts.Description) list.Description = args.opts.Description;
    if (args.opts.CategoryId) list.CategoryID = args.opts.CategoryId;
    if (args.lineage) this.applyLineage(list, args.lineage);

    const saved = await list.Save();
    if (!saved) {
      const msg = list.LatestResult?.CompleteMessage ?? 'unknown error';
      LogError(`Materialize: list save failed — ${msg}`);
      return { ok: false, failure: this.failure('UNEXPECTED_ERROR', `Failed to create list: ${msg}`) };
    }
    return { ok: true, listId: list.ID };
  }

  /** Sets a new list's source fields from its lineage. */
  private applyLineage(list: MJListEntity, lineage: NewListLineage): void {
    list.RefreshMode = lineage.refreshMode;
    if (lineage.kind === 'view') {
      list.SourceViewID = lineage.viewId;
      list.UseSnapshot = lineage.useSnapshot;
      if (lineage.filterSnapshot) list.SourceFilterSnapshot = lineage.filterSnapshot;
      return;
    }
    list.SourceQueryID = lineage.queryId;
    list.SourceQueryKeyField = lineage.keyField;
    list.SourceQueryParameters = lineage.parameters ? JSON.stringify(lineage.parameters) : null;
    list.AutoRefresh = lineage.autoRefresh;
  }

  /**
   * Adds the resolved records to a list just created and reports the result. A per-record failure
   * is surfaced in the result rather than aborting the whole batch.
   */
  private async fillNewList(listId: string, recordIds: readonly string[]): Promise<ApplyResult> {
    const insertResult = await this.insertListMembers(listId, recordIds);
    const ok = insertResult.failed === 0;
    return {
      Success: ok,
      ResultCode: ok ? 'SUCCESS' : 'PARTIAL_SUCCESS',
      Message: ok
        ? `Materialized list with ${insertResult.added} member(s)`
        : `Materialized list with ${insertResult.added} added, ${insertResult.failed} failed`,
      CreatedListId: listId,
      TargetListId: listId,
      Counts: { Added: insertResult.added, Removed: 0, Failed: insertResult.failed },
      Errors: insertResult.errors.length > 0 ? insertResult.errors : undefined,
    };
  }

  /**
   * The entity a query-sourced list holds and the query column with its key: as given when both are
   * given, otherwise worked out from the query's field metadata.
   */
  private async resolveQueryKey(
    queryId: string,
    opts: Pick<MaterializeFromQueryOptions, 'EntityName' | 'KeyField'>,
  ): Promise<{ ok: true; entityInfo: EntityInfo; keyField: string } | { ok: false; failure: ApplyResult }> {
    const named = opts.EntityName ? this.metadata().EntityByName(opts.EntityName) : undefined;
    if (opts.EntityName && !named) {
      return { ok: false, failure: this.failure('UNEXPECTED_ERROR', `Entity '${opts.EntityName}' not found in metadata`) };
    }
    const keyField = opts.KeyField?.trim();
    if (named && keyField) return { ok: true, entityInfo: named, keyField };

    const inferred = await this.refreshSource().InferQueryKeyAsync(queryId, { EntityName: named?.Name, KeyField: keyField });
    if (inferred) return { ok: true, entityInfo: inferred.EntityInfo, keyField: inferred.KeyField };
    const forEntity = named ? ` for ${named.Name}` : '';
    return {
      ok: false,
      failure: this.failure(
        'UNEXPECTED_ERROR',
        `Could not tell which column of the query holds the record key${forEntity}. Give both the entity and the key column.`,
      ),
    };
  }

  /**
   * Bulk-insert `MJ: List Details` rows for the given record IDs. We
   * surface a per-record error rather than aborting the whole batch so
   * the caller can show partial-success counts.
   */
  private async insertListMembers(
    listId: string,
    recordIds: readonly string[],
  ): Promise<{ added: number; failed: number; errors: string[] }> {
    return this.insertListMemberSeeds(listId, recordIds.map((recordId) => ({ recordId, sequence: 0 })));
  }

  /** {@link insertListMembers} with a `Sequence` and an optional status for each member. */
  private async insertListMemberSeeds(
    listId: string,
    seeds: readonly ListMemberSeed[],
  ): Promise<{ added: number; failed: number; errors: string[] }> {
    const md = this.metadata();
    let added = 0;
    let failed = 0;
    const errors: string[] = [];

    await this.forEachConcurrent(seeds, ListOperations.WRITE_CONCURRENCY, async (seed) => {
      const detail = await md.GetEntityObject<MJListDetailEntity>('MJ: List Details', this.contextUser);
      detail.NewRecord();
      detail.ListID = listId;
      detail.RecordID = seed.recordId;
      detail.Sequence = seed.sequence;
      if (seed.status) detail.Status = seed.status;
      const ok = await detail.Save();
      if (ok) {
        added++;
      } else {
        failed++;
        const msg = detail.LatestResult?.CompleteMessage ?? 'unknown error';
        errors.push(`Failed to add '${seed.recordId}': ${msg}`);
        LogError(`insertListMembers list=${listId} record=${seed.recordId}: ${msg}`);
      }
    });
    return { added, failed, errors };
  }

  /** Max record IDs in one `RecordID IN (...)` lookup. */
  private static readonly LOOKUP_CHUNK_SIZE = 500;

  /**
   * Max in-flight entity writes for bulk member insert/remove. Concurrency
   * (rather than a transaction group) is deliberate: it preserves the
   * per-record error isolation these operations promise — one bad record
   * fails only itself, never a whole batch.
   */
  private static readonly WRITE_CONCURRENCY = 10;

  /**
   * Runs `worker` over `items` with at most `limit` operations in flight.
   * Counter/array mutations inside workers are safe — Node is
   * single-threaded; only the awaits interleave.
   */
  private async forEachConcurrent<T>(
    items: readonly T[],
    limit: number,
    worker: (item: T) => Promise<void>,
  ): Promise<void> {
    let next = 0;
    const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const idx = next++;
        if (idx >= items.length) return;
        await worker(items[idx]);
      }
    });
    await Promise.all(lanes);
  }

  private metadata(): Metadata {
    // Per CLAUDE.md: prefer the injected provider when available; fall back
    // to the global only when no provider is supplied. Real provider
    // implementations (GraphQLDataProvider, SQLServerDataProvider) inherit
    // from ProviderBase and satisfy the Metadata surface this code uses.
    return (this.provider as unknown as Metadata | undefined) ?? new Metadata();
  }

  private runView(): RunView {
    return this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
  }
}
