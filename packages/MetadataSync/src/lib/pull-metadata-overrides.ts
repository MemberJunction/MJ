import { CompositeKey, EntityInfo, RunView, UserInfo } from '@memberjunction/core';
import {
  AreOverrideFieldValuesEqual,
  DeserializeOverrideFieldValue,
  IsUuidOverrideField,
  type MJMetadataOverrideEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import { SyncEngine } from './sync-engine';
import { MetadataOverridePullError } from './metadata-override-pull-error';

export { MetadataOverridePullError };

/**
 * `MJ: Metadata Overrides` statuses that actively protect a field from having its overridden
 * database value exported back into checked-in metadata files during `mj sync pull`.
 *
 * `'Disabled'` rows are still loaded into the DAG topology so `Active -> Disabled -> Active`
 * chains bridge cleanly back to the root, while `'Disabled'` and `'Orphaned'` rows never
 * trigger protection on their own.
 */
export const PARTICIPATING_PULL_OVERRIDE_STATUSES: ReadonlyArray<MJMetadataOverrideEntity['Status']> = [
  'Active',
  'CoreChanged',
  'Invalid',
  'Conflict',
];

const PARTICIPATING_STATUS_SET = new Set<string>(PARTICIPATING_PULL_OVERRIDE_STATUSES);

/** Minimal projection queried from `MJ: Metadata Overrides` during `mj sync pull`. */
export interface PullMetadataOverrideRow {
  readonly ID: string;
  readonly ParentID: string | null;
  readonly RecordID: string;
  readonly FieldName: string;
  readonly OverrideValue: string | null;
  readonly StoredCoreValue: string | null;
  readonly Status: MJMetadataOverrideEntity['Status'];
  readonly __mj_UpdatedAt?: Date | string | null;
  readonly __mj_CreatedAt?: Date | string | null;
}

/** Resolved pull-protection entry for one `(RecordID, FieldName)` target. */
export interface ResolvedPullOverrideFieldEntry {
  readonly RootOverride: PullMetadataOverrideRow;
  readonly WinningLeafOverride: PullMetadataOverrideRow;
  readonly ParticipatingRows: readonly PullMetadataOverrideRow[];
}

/**
 * Canonicalizes a record key (either a `MetadataOverride.RecordID` string encoded via
 * `CompositeKey.ToRecordID()` or an extracted `primaryKey` object) into a stable lookup string
 * ordered by `entityInfo.PrimaryKeys` with UUID primary-key values normalized via `NormalizeUUID`.
 *
 * Returns `null` if any primary key column of `entityInfo` is missing or empty.
 */
export function CanonicalizePullRecordKey(
  entityInfo: EntityInfo,
  recordIdOrPrimaryKey: string | Record<string, unknown>,
): string | null {
  const pkFields = entityInfo.PrimaryKeys;
  if (!pkFields || pkFields.length === 0) {
    return null;
  }

  const valuesByLowerName = new Map<string, unknown>();
  if (typeof recordIdOrPrimaryKey === 'string') {
    let parsed: CompositeKey;
    try {
      parsed = CompositeKey.FromRecordID(entityInfo, recordIdOrPrimaryKey.trim());
    } catch {
      return null;
    }
    if (!parsed || parsed.KeyValuePairs.length === 0) {
      return null;
    }
    for (const pair of parsed.KeyValuePairs) {
      valuesByLowerName.set(pair.FieldName.trim().toLowerCase(), pair.Value);
    }
  } else {
    for (const [key, value] of Object.entries(recordIdOrPrimaryKey)) {
      valuesByLowerName.set(key.trim().toLowerCase(), value);
    }
  }

  const parts: string[] = [];
  for (const pkField of pkFields) {
    const rawValue = valuesByLowerName.get(pkField.Name.trim().toLowerCase());
    if (rawValue === null || rawValue === undefined) {
      return null;
    }
    const text = String(rawValue).trim();
    const normalized = IsUuidOverrideField(pkField) ? NormalizeUUID(text) : text;
    parts.push(`${pkField.Name.trim().toLowerCase()}=${normalized}`);
  }
  return parts.join('||');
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

/** Deterministic comparator mirroring `CompareCompetingOverrideLeaves` in `MetadataOverrideStateEvaluator`. */
function compareCompetingPullLeaves(a: PullMetadataOverrideRow, b: PullMetadataOverrideRow): number {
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

/**
 * Resolves the effective participating ancestor for `row`, transparently bridging across any
 * intermediate `'Disabled'` rows (matching `MetadataOverrideStateEvaluator.resolveEffectiveParent`).
 */
function resolveEffectiveParticipatingParent(
  row: PullMetadataOverrideRow,
  allById: UUIDMap<PullMetadataOverrideRow>,
  participatingIds: UUIDSet,
): PullMetadataOverrideRow | null {
  const visited = new UUIDSet([row.ID]);
  let cursorParentId = row.ParentID;
  while (cursorParentId) {
    if (visited.Has(cursorParentId)) {
      return null;
    }
    visited.Add(cursorParentId);
    const candidate = allById.Get(cursorParentId);
    if (!candidate) {
      return null;
    }
    if (participatingIds.Has(candidate.ID)) {
      return candidate;
    }
    cursorParentId = candidate.ParentID;
  }
  return null;
}

/**
 * Mirrors `EvaluateMetadataOverrideState` leaf-first + `'Disabled'`-bridge DAG resolution:
 *
 * 1. Keeps all non-`Orphaned` rows in `allById` (including `'Disabled'` bridge nodes).
 * 2. Builds `effectiveParentById` for every participating row (`Active | CoreChanged | Invalid | Conflict`),
 *    bridging across `'Disabled'` ancestors.
 * 3. Selects the winning participating **leaf** deterministically
 *    (`__mj_UpdatedAt DESC, __mj_CreatedAt DESC, NormalizeUUID(ID) DESC`).
 * 4. Walks `effectiveParentById` upward (cycle-guarded) from the winning leaf to its root ancestor
 *    so multi-branch conflicts always export the winning branch's root `StoredCoreValue` and
 *    `Root(Active) -> Mid(Disabled) -> Leaf(Active)` chains never sever.
 */
export function ResolvePullOverrideFieldEntry(
  rows: readonly PullMetadataOverrideRow[],
): ResolvedPullOverrideFieldEntry | null {
  const nonOrphaned = rows.filter((row) => row.Status !== 'Orphaned');
  const participating = nonOrphaned.filter((row) => PARTICIPATING_STATUS_SET.has(row.Status));
  if (participating.length === 0) {
    return null;
  }

  const allById = new UUIDMap<PullMetadataOverrideRow>();
  for (const row of nonOrphaned) {
    allById.Set(row.ID, row);
  }
  const participatingIds = new UUIDSet(participating.map((r) => r.ID));

  const effectiveParentById = new UUIDMap<PullMetadataOverrideRow | null>();
  const referencedEffectiveParents = new UUIDSet();
  for (const row of participating) {
    const effParent = resolveEffectiveParticipatingParent(row, allById, participatingIds);
    effectiveParentById.Set(row.ID, effParent);
    if (effParent) {
      referencedEffectiveParents.Add(effParent.ID);
    }
  }

  const leafCandidates = participating.filter((row) => !referencedEffectiveParents.Has(row.ID));
  const leaves = leafCandidates.length > 0 ? leafCandidates : participating;
  const winningLeaf = [...leaves].sort(compareCompetingPullLeaves)[0];

  // Walk upward from winningLeaf through effectiveParentById (cycle-guarded) to its root ancestor.
  const visitedUp = new UUIDSet([winningLeaf.ID]);
  let winnerRoot = winningLeaf;
  let parent = effectiveParentById.Get(winnerRoot.ID) ?? null;
  while (parent && !visitedUp.Has(parent.ID)) {
    visitedUp.Add(parent.ID);
    winnerRoot = parent;
    parent = effectiveParentById.Get(winnerRoot.ID) ?? null;
  }

  return {
    RootOverride: winnerRoot,
    WinningLeafOverride: winningLeaf,
    ParticipatingRows: participating,
  };
}

/**
 * Selects the winning branch's root participating override row for a `(RecordID, FieldName)` group.
 */
export function SelectRootOverrideForPull(
  rows: readonly PullMetadataOverrideRow[],
): PullMetadataOverrideRow | null {
  return ResolvePullOverrideFieldEntry(rows)?.RootOverride ?? null;
}

/**
 * Indexes override rows for one entity as:
 * `canonicalRecordKey -> fieldNameLower -> ResolvedPullOverrideFieldEntry`.
 */
export function BuildPullEntityOverrideMap(
  entityInfo: EntityInfo,
  rows: readonly PullMetadataOverrideRow[],
): Map<string, Map<string, ResolvedPullOverrideFieldEntry>> {
  const grouped = new Map<string, Map<string, PullMetadataOverrideRow[]>>();

  for (const row of rows) {
    if (row.Status === 'Orphaned') {
      continue;
    }
    const recordKey = CanonicalizePullRecordKey(entityInfo, row.RecordID);
    if (!recordKey) {
      continue;
    }
    const fieldKey = row.FieldName.trim().toLowerCase();
    if (fieldKey.length === 0) {
      continue;
    }

    let fieldsForRecord = grouped.get(recordKey);
    if (!fieldsForRecord) {
      fieldsForRecord = new Map<string, PullMetadataOverrideRow[]>();
      grouped.set(recordKey, fieldsForRecord);
    }
    let list = fieldsForRecord.get(fieldKey);
    if (!list) {
      list = [];
      fieldsForRecord.set(fieldKey, list);
    }
    list.push(row);
  }

  const resolved = new Map<string, Map<string, ResolvedPullOverrideFieldEntry>>();
  for (const [recordKey, fieldsForRecord] of grouped.entries()) {
    const fieldEntries = new Map<string, ResolvedPullOverrideFieldEntry>();
    for (const [fieldKey, fieldRows] of fieldsForRecord.entries()) {
      const entry = ResolvePullOverrideFieldEntry(fieldRows);
      if (entry) {
        fieldEntries.set(fieldKey, entry);
      }
    }
    if (fieldEntries.size > 0) {
      resolved.set(recordKey, fieldEntries);
    }
  }

  return resolved;
}

function formatPrimaryKeyForWarning(primaryKey: Record<string, unknown>): string {
  const entries = Object.entries(primaryKey);
  if (entries.length === 1) {
    return String(entries[0][1]);
  }
  return entries.map(([key, value]) => `${key}=${String(value)}`).join(', ');
}

/**
 * Guards `mj sync pull` against exporting install-wide or layered `MetadataOverride` values
 * back into checked-in core or Open App JSON metadata files.
 *
 * Caches one `RunView` query per `AllowMetadataOverrides === true` entity for the duration of
 * a pull operation, compares each live DB field value against root `StoredCoreValue` and
 * participating `OverrideValue`s, substitutes decoded root `StoredCoreValue` ONLY when an
 * override is actually materialized in DB, preserves newer/unreconciled DB values with a clear
 * warning, and fails closed if metadata/query/decode fails.
 */
export class MetadataOverridePullProtector {
  private readonly entityOverridesCache = new Map<
    string,
    Promise<Map<string, Map<string, ResolvedPullOverrideFieldEntry>>>
  >();
  private readonly warnedKeys = new Set<string>();

  constructor(
    private readonly syncEngine: SyncEngine,
    private readonly contextUser: UserInfo,
    private readonly onWarn?: (message: string) => void,
  ) {}

  /**
   * Resolves root `StoredCoreValue` substitutions for all actively materialized overridden fields
   * on a pulled record. Returns `undefined` when the entity is not allowlisted for metadata
   * overrides or no field requires substitution.
   *
   * Fails closed if `AllowMetadataOverrides === true` and `MJ: Metadata Overrides` metadata is
   * absent, the override query fails, or a root `StoredCoreValue` cannot be decoded.
   */
  public async ResolveSubstitutionsForRecord(
    entityInfo: EntityInfo,
    primaryKey: Record<string, unknown>,
    getLiveFieldValue: (fieldName: string) => unknown,
  ): Promise<Record<string, unknown> | undefined> {
    if (entityInfo.AllowMetadataOverrides !== true) {
      return undefined;
    }

    const overrideEntityInfo = this.syncEngine.getEntityInfo('MJ: Metadata Overrides');
    if (!overrideEntityInfo || overrideEntityInfo.Name !== 'MJ: Metadata Overrides') {
      throw new MetadataOverridePullError(
        `Cannot safely pull '${entityInfo.Name}': entity allows Metadata Overrides but 'MJ: Metadata Overrides' metadata is unavailable. Pass --include-overrides only if you intentionally want to export raw database values.`,
      );
    }

    const recordKey = CanonicalizePullRecordKey(entityInfo, primaryKey);
    if (!recordKey) {
      return undefined;
    }

    const entityMap = await this.getOverridesForEntity(entityInfo);
    const fieldMap = entityMap.get(recordKey);
    if (!fieldMap || fieldMap.size === 0) {
      return undefined;
    }

    const substitutions: Record<string, unknown> = {};
    const formattedKey = formatPrimaryKeyForWarning(primaryKey);
    const normalizedEntityId = NormalizeUUID(entityInfo.ID);

    for (const [fieldKeyLower, entry] of fieldMap.entries()) {
      const fieldInfo = entityInfo.Fields.find((f) => f.Name.toLowerCase() === fieldKeyLower);
      if (!fieldInfo) {
        continue;
      }

      const rootRow = entry.RootOverride;
      const liveValue = getLiveFieldValue(fieldInfo.Name);

      // 1. Live DB already matches root StoredCoreValue -> already at Core; no substitution & no warning.
      if (AreOverrideFieldValuesEqual(liveValue, rootRow.StoredCoreValue, fieldInfo)) {
        continue;
      }

      // 2. Live DB matches any participating override's OverrideValue -> override is materialized in DB;
      //    substitute decoded root StoredCoreValue (fail-closed on decode error) and emit warning.
      const matchesAnyOverride = entry.ParticipatingRows.some((row) =>
        AreOverrideFieldValuesEqual(liveValue, row.OverrideValue, fieldInfo),
      );
      if (matchesAnyOverride) {
        const decoded = DeserializeOverrideFieldValue(rootRow.StoredCoreValue, fieldInfo);
        if (!decoded.Success) {
          throw new MetadataOverridePullError(
            `Cannot export '${entityInfo.Name}[${formattedKey}].${fieldInfo.Name}': root Metadata Override '${rootRow.ID}' has invalid StoredCoreValue (${decoded.ErrorMessage ?? 'decode failed'}). Fix the override or pass --include-overrides to export effective database values.`,
          );
        }

        substitutions[fieldInfo.Name] = decoded.Value;
        this.emitWarningOnce(
          `${normalizedEntityId}|${recordKey}|${fieldInfo.Name.toLowerCase()}|kept-core`,
          `⚠️  Pull kept root StoredCoreValue for overridden field ${entityInfo.Name}[${formattedKey}].${fieldInfo.Name} (override ${rootRow.ID}, status=${rootRow.Status}; pass --include-overrides to export effective DB values)`,
        );
        continue;
      }

      // 3. Live DB matches NEITHER root StoredCoreValue NOR any participating OverrideValue ->
      //    unreconciled Core update or out-of-band edit; preserve live DB value and warn clearly!
      this.emitWarningOnce(
        `${normalizedEntityId}|${recordKey}|${fieldInfo.Name.toLowerCase()}|unreconciled`,
        `⚠️  Pull kept live DB value for overridden field ${entityInfo.Name}[${formattedKey}].${fieldInfo.Name}: live value matches neither root StoredCoreValue nor any active OverrideValue (override ${rootRow.ID}, status=${rootRow.Status}; run Metadata Override reconciliation to resolve)`,
      );
    }

    return Object.keys(substitutions).length > 0 ? substitutions : undefined;
  }

  private emitWarningOnce(key: string, message: string): void {
    if (!this.warnedKeys.has(key)) {
      this.warnedKeys.add(key);
      this.onWarn?.(message);
    }
  }

  private getOverridesForEntity(
    entityInfo: EntityInfo,
  ): Promise<Map<string, Map<string, ResolvedPullOverrideFieldEntry>>> {
    const cacheKey = NormalizeUUID(entityInfo.ID);
    const existing = this.entityOverridesCache.get(cacheKey);
    if (existing) {
      return existing;
    }

    const promise = this.loadOverridesForEntity(entityInfo).catch((error) => {
      this.entityOverridesCache.delete(cacheKey);
      throw error;
    });
    this.entityOverridesCache.set(cacheKey, promise);
    return promise;
  }

  private async loadOverridesForEntity(
    entityInfo: EntityInfo,
  ): Promise<Map<string, Map<string, ResolvedPullOverrideFieldEntry>>> {
    // Load all non-Orphaned rows (including Disabled bridge rows) so Active -> Disabled -> Active
    // chains resolve their effective root identically to EvaluateMetadataOverrideState.
    const rv = new RunView();
    const result = await rv.RunView<PullMetadataOverrideRow>(
      {
        EntityName: 'MJ: Metadata Overrides',
        ExtraFilter: `EntityID = '${EscapeSQLString(entityInfo.ID)}' AND Status <> 'Orphaned'`,
        Fields: [
          'ID',
          'ParentID',
          'RecordID',
          'FieldName',
          'OverrideValue',
          'StoredCoreValue',
          'Status',
          '__mj_UpdatedAt',
          '__mj_CreatedAt',
        ],
        ResultType: 'simple',
        IgnoreMaxRows: true,
        BypassCache: true,
      },
      this.contextUser,
    );

    if (!result.Success) {
      throw new MetadataOverridePullError(
        `Failed to load Metadata Overrides for '${entityInfo.Name}' before pull: ${result.ErrorMessage ?? 'unknown error'}`,
      );
    }

    return BuildPullEntityOverrideMap(entityInfo, result.Results ?? []);
  }
}
