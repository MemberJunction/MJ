import { CompositeKey, EntityInfo, RunView, UserInfo } from '@memberjunction/core';
import {
  DeserializeOverrideFieldValue,
  IsUuidOverrideField,
  type MJMetadataOverrideEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap } from '@memberjunction/global';
import { SyncEngine } from './sync-engine';

/**
 * `MJ: Metadata Overrides` statuses that actively protect a field from having its overridden
 * database value exported back into checked-in metadata files during `mj sync pull`.
 *
 * `'Disabled'` and `'Orphaned'` overrides are intentionally excluded.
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
  readonly StoredCoreValue: string | null;
  readonly Status: MJMetadataOverrideEntity['Status'];
  readonly __mj_UpdatedAt?: Date | string | null;
  readonly __mj_CreatedAt?: Date | string | null;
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
      parsed = CompositeKey.FromRecordID(entityInfo, recordIdOrPrimaryKey);
    } catch {
      return null;
    }
    if (!parsed || parsed.KeyValuePairs.length === 0) {
      return null;
    }
    for (const pair of parsed.KeyValuePairs) {
      valuesByLowerName.set(pair.FieldName.toLowerCase(), pair.Value);
    }
  } else {
    for (const [key, value] of Object.entries(recordIdOrPrimaryKey)) {
      valuesByLowerName.set(key.toLowerCase(), value);
    }
  }

  const parts: string[] = [];
  for (const pkField of pkFields) {
    const rawValue = valuesByLowerName.get(pkField.Name.toLowerCase());
    if (rawValue === null || rawValue === undefined) {
      return null;
    }
    const text = String(rawValue);
    const normalized = IsUuidOverrideField(pkField) ? NormalizeUUID(text.trim()) : text;
    parts.push(`${pkField.Name.toLowerCase()}=${normalized}`);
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

/**
 * Selects the root-most participating override row for a `(RecordID, FieldName)` group so that
 * `mj sync pull` substitutes the original Core baseline (`StoredCoreValue`), even across layered
 * `Core -> Open App 1 -> Open App 2 -> Install` chains or unchained sibling `'Conflict'` rows.
 */
export function SelectRootOverrideForPull(
  rows: readonly PullMetadataOverrideRow[],
): PullMetadataOverrideRow | null {
  const participating = rows.filter((row) => PARTICIPATING_STATUS_SET.has(row.Status));
  if (participating.length === 0) {
    return null;
  }

  const byId = new UUIDMap<PullMetadataOverrideRow>();
  for (const row of participating) {
    byId.Set(row.ID, row);
  }

  const rootCandidates = participating.filter((row) => row.ParentID == null || !byId.Has(row.ParentID));
  const pool = rootCandidates.length > 0 ? rootCandidates : participating;

  const sorted = [...pool].sort((a, b) => {
    // Prefer true root rows (ParentID == null) ahead of rows whose parent was disabled/missing.
    const aIsTrueRoot = a.ParentID == null ? 0 : 1;
    const bIsTrueRoot = b.ParentID == null ? 0 : 1;
    if (aIsTrueRoot !== bIsTrueRoot) {
      return aIsTrueRoot - bIsTrueRoot;
    }
    // Deterministic tie-breaker matching MetadataOverrideStateEvaluator:
    // __mj_UpdatedAt DESC, __mj_CreatedAt DESC, NormalizeUUID(ID) DESC.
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
  });

  return sorted[0];
}

/**
 * Indexes participating override rows for one entity as:
 * `canonicalRecordKey -> fieldNameLower -> rootOverrideRow`.
 */
export function BuildPullEntityOverrideMap(
  entityInfo: EntityInfo,
  rows: readonly PullMetadataOverrideRow[],
): Map<string, Map<string, PullMetadataOverrideRow>> {
  const grouped = new Map<string, Map<string, PullMetadataOverrideRow[]>>();

  for (const row of rows) {
    if (!PARTICIPATING_STATUS_SET.has(row.Status)) {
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

  const resolved = new Map<string, Map<string, PullMetadataOverrideRow>>();
  for (const [recordKey, fieldsForRecord] of grouped.entries()) {
    const rootFields = new Map<string, PullMetadataOverrideRow>();
    for (const [fieldKey, fieldRows] of fieldsForRecord.entries()) {
      const root = SelectRootOverrideForPull(fieldRows);
      if (root) {
        rootFields.set(fieldKey, root);
      }
    }
    if (rootFields.size > 0) {
      resolved.set(recordKey, rootFields);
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
 * a pull operation, substitutes each overridden field's decoded root `StoredCoreValue`, and
 * emits a deduplicated warning naming the entity, record key, and field.
 */
export class MetadataOverridePullProtector {
  private readonly entityOverridesCache = new Map<string, Promise<Map<string, Map<string, PullMetadataOverrideRow>>>>();
  private readonly warnedKeys = new Set<string>();

  constructor(
    private readonly syncEngine: SyncEngine,
    private readonly contextUser: UserInfo,
    private readonly onWarn?: (message: string) => void,
  ) {}

  /**
   * Resolves root `StoredCoreValue` substitutions for all actively overridden fields on a
   * pulled record. Returns `undefined` when the entity is not allowlisted for metadata overrides
   * or the record has no participating overrides.
   *
   * Fails closed if the `MJ: Metadata Overrides` query fails or a root `StoredCoreValue` cannot
   * be decoded, preventing accidental export of `OverrideValue` into core metadata files.
   */
  public async ResolveSubstitutionsForRecord(
    entityInfo: EntityInfo,
    primaryKey: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    if (entityInfo.AllowMetadataOverrides !== true) {
      return undefined;
    }

    const overrideEntityInfo = this.syncEngine.getEntityInfo('MJ: Metadata Overrides');
    if (!overrideEntityInfo || overrideEntityInfo.Name !== 'MJ: Metadata Overrides') {
      return undefined;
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

    for (const [fieldKeyLower, rootRow] of fieldMap.entries()) {
      const fieldInfo = entityInfo.Fields.find((f) => f.Name.toLowerCase() === fieldKeyLower);
      if (!fieldInfo) {
        continue;
      }

      const decoded = DeserializeOverrideFieldValue(rootRow.StoredCoreValue, fieldInfo);
      if (!decoded.Success) {
        throw new Error(
          `Cannot export '${entityInfo.Name}[${formattedKey}].${fieldInfo.Name}': root Metadata Override '${rootRow.ID}' has invalid StoredCoreValue (${decoded.ErrorMessage ?? 'decode failed'}). Fix the override or pass --include-overrides to export effective database values.`,
        );
      }

      substitutions[fieldInfo.Name] = decoded.Value;

      const warnKey = `${normalizedEntityId}|${recordKey}|${fieldInfo.Name.toLowerCase()}`;
      if (!this.warnedKeys.has(warnKey)) {
        this.warnedKeys.add(warnKey);
        this.onWarn?.(
          `⚠️  Pull kept root StoredCoreValue for overridden field ${entityInfo.Name}[${formattedKey}].${fieldInfo.Name} (override ${rootRow.ID}, status=${rootRow.Status}; pass --include-overrides to export effective DB values)`,
        );
      }
    }

    return Object.keys(substitutions).length > 0 ? substitutions : undefined;
  }

  private getOverridesForEntity(
    entityInfo: EntityInfo,
  ): Promise<Map<string, Map<string, PullMetadataOverrideRow>>> {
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
  ): Promise<Map<string, Map<string, PullMetadataOverrideRow>>> {
    const statusList = PARTICIPATING_PULL_OVERRIDE_STATUSES.map((s) => `'${EscapeSQLString(s)}'`).join(', ');
    const rv = new RunView();
    const result = await rv.RunView<PullMetadataOverrideRow>(
      {
        EntityName: 'MJ: Metadata Overrides',
        ExtraFilter: `EntityID = '${EscapeSQLString(entityInfo.ID)}' AND Status IN (${statusList})`,
        Fields: ['ID', 'ParentID', 'RecordID', 'FieldName', 'StoredCoreValue', 'Status', '__mj_UpdatedAt', '__mj_CreatedAt'],
        ResultType: 'simple',
        IgnoreMaxRows: true,
        BypassCache: true,
      },
      this.contextUser,
    );

    if (!result.Success) {
      throw new Error(
        `Failed to load Metadata Overrides for '${entityInfo.Name}' before pull: ${result.ErrorMessage ?? 'unknown error'}`,
      );
    }

    return BuildPullEntityOverrideMap(entityInfo, result.Results ?? []);
  }
}
