/**
 * Persists DBAutoDoc Index Advisor proposals into MemberJunction entity metadata
 * (`MJ: Entity Indices` and `MJ: Entity Index Fields`) with `Status = 'Proposed'`
 * and `Source = 'DBAutoDoc'`.
 *
 * When DBAutoDoc runs in standalone CLI mode without an active MJ metadata provider,
 * or against a database different from the MJ metadata provider's database, persistence
 * is skipped gracefully and logged.
 */

import {
  BaseEntity,
  EntityIndexInfo,
  EntityInfo,
  IMetadataProvider,
  LogError,
  UserInfo,
} from '@memberjunction/core';
import type { MJEntityIndexEntity, MJEntityIndexFieldEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { IndexProposal } from './IndexAdvisorTypes.js';

/** Maximum identifier length for generated proposed index names (fits SQL Server 128-char limit). */
const MAX_PROPOSED_INDEX_NAME_LENGTH = 128; // SQL Server sysname identifier limit

const ENTITY_INDEXES_NAME = 'MJ: Entity Indices';
const ENTITY_INDEX_FIELDS_NAME = 'MJ: Entity Index Fields';

/** Summary of persisting proposals into MJ entity metadata. */
export interface IndexProposalPersistenceResult {
  Persisted: number;
  Skipped: number;
  Errors: string[];
  SkippedReason?: string;
}

/** Identifies the database DBAutoDoc just analyzed, to guard against cross-DB persistence (#7118 Item 1). */
export interface AnalyzedDatabaseIdentity {
  Server?: string;
  Database?: string;
}

/** Optional overrides for dependency injection in tests or embedded MJ hosts. */
export interface PersistIndexProposalsOptions {
  Provider?: IMetadataProvider | null;
  ContextUser?: UserInfo;
  /** Database that DBAutoDoc analyzed; when set, persistence only runs if the MJ provider targets the same DB. */
  AnalyzedDatabase?: AnalyzedDatabaseIdentity;
  /** Optional explicit override for the MJ provider's database name (useful in unit tests). */
  ProviderDatabase?: string;
  Log?: (message: string) => void;
}

interface TransactionalProvider {
  BeginTransaction?: () => Promise<void>;
  CommitTransaction?: () => Promise<void>;
  RollbackTransaction?: () => Promise<void>;
  ExecuteSQL?: <T = Record<string, unknown>>(
    sql: string,
    params?: unknown,
    options?: unknown,
    contextUser?: UserInfo,
  ) => Promise<T[]>;
}

/** Builds a deterministic proposed index name (`IX_<Table>_<Col1>_<Col2>`, capped at 128 chars). */
export function BuildProposedIndexName(tableName: string, columns: readonly string[]): string {
  const raw = `IX_${tableName}_${columns.join('_')}`.replace(/[^A-Za-z0-9_]/g, '_');
  return raw.length > MAX_PROPOSED_INDEX_NAME_LENGTH
    ? raw.slice(0, MAX_PROPOSED_INDEX_NAME_LENGTH)
    : raw;
}

function findEntityForTable(entities: readonly EntityInfo[], schemaName: string, tableName: string): EntityInfo | undefined {
  const targetSchema = schemaName.trim().toLowerCase();
  const targetTable = tableName.trim().toLowerCase();
  return entities.find(
    (e) =>
      !e.VirtualEntity &&
      e.SchemaName?.trim().toLowerCase() === targetSchema &&
      e.BaseTable?.trim().toLowerCase() === targetTable,
  );
}

function buildKeySignature(fieldIDs: readonly string[]): string {
  return fieldIDs.map((id) => NormalizeUUID(id)).join('|');
}

function proposalAlreadyTracked(entity: EntityInfo, proposedName: string, keyFieldIDs: readonly string[]): boolean {
  const lowerName = proposedName.toLowerCase();
  const targetSignature = buildKeySignature(keyFieldIDs);
  const existingNames = new Set<string>();
  const existingKeySignatures = new Set<string>();

  for (const existing of entity.Indexes) {
    if (existing.Name) {
      existingNames.add(existing.Name.trim().toLowerCase());
    }
    const existingKeys = existing.KeyFields;
    if (existingKeys.length > 0 && existingKeys.every((f) => f.EntityFieldID != null)) {
      existingKeySignatures.add(
        existingKeys.map((f) => NormalizeUUID(f.EntityFieldID!)).join('|'),
      );
    }
  }

  return existingNames.has(lowerName) || existingKeySignatures.has(targetSignature);
}

function resolveFieldIDs(entity: EntityInfo, columnNames: readonly string[]): string[] | null {
  const ids: string[] = [];
  for (const col of columnNames) {
    const field = entity.Fields.find((f) => f.Name.trim().toLowerCase() === col.trim().toLowerCase());
    if (!field) {
      return null;
    }
    ids.push(field.ID);
  }
  return ids;
}

interface SaveProposedIndexOutcome {
  Success: boolean;
  Error?: string;
  PersistedIndex?: EntityIndexInfo;
}

function formatEntitySaveError(entity: BaseEntity, fallback: string): string {
  const msg = entity.LatestResult?.CompleteMessage?.trim();
  return msg && msg.length > 0 ? msg : fallback;
}

async function resolveProviderDatabaseName(
  provider: IMetadataProvider,
  options: PersistIndexProposalsOptions,
): Promise<string | null> {
  if (options.ProviderDatabase && options.ProviderDatabase.trim().length > 0) {
    return options.ProviderDatabase.trim();
  }
  const dbProvider = provider as unknown as TransactionalProvider;
  if (typeof dbProvider.ExecuteSQL !== 'function') {
    return null;
  }
  // Try standard SQL catalog function; dialect-neutral via fallback (no platform-string branching).
  for (const query of ['SELECT DB_NAME() AS DatabaseName', 'SELECT current_database() AS "DatabaseName"']) {
    try {
      const rows = await dbProvider.ExecuteSQL<Record<string, unknown>>(query, undefined, undefined, options.ContextUser);
      const raw = rows?.[0]?.DatabaseName ?? rows?.[0]?.databasename;
      if (typeof raw === 'string' && raw.trim().length > 0) {
        return raw.trim();
      }
    } catch {
      // Try next dialect query
    }
  }
  return null;
}

async function saveProposedIndexField(
  provider: IMetadataProvider,
  indexID: string,
  fieldID: string,
  sequence: number,
  role: 'Key' | 'Include',
  contextUser?: UserInfo,
): Promise<{ Success: boolean; Error?: string; Row?: Record<string, unknown> }> {
  const fieldEntity = await provider.GetEntityObject<MJEntityIndexFieldEntity>(ENTITY_INDEX_FIELDS_NAME, contextUser);
  fieldEntity.NewRecord();
  fieldEntity.EntityIndexID = indexID;
  fieldEntity.EntityFieldID = fieldID;
  fieldEntity.Expression = null;
  fieldEntity.Sequence = sequence;
  fieldEntity.Role = role;
  fieldEntity.SortDirection = 'ASC';

  if (!(await fieldEntity.Save())) {
    return {
      Success: false,
      Error: formatEntitySaveError(fieldEntity, `Save() returned false for ${ENTITY_INDEX_FIELDS_NAME} ${role.toLowerCase()} field ${fieldID}`),
    };
  }
  return {
    Success: true,
    Row: {
      ID: String(fieldEntity.PrimaryKey.GetValueByIndex(0)),
      EntityIndexID: indexID,
      EntityFieldID: fieldID,
      Expression: null,
      Sequence: sequence,
      Role: role,
      SortDirection: 'ASC',
    },
  };
}

async function saveProposedIndex(
  provider: IMetadataProvider,
  entity: EntityInfo,
  proposal: IndexProposal,
  proposedName: string,
  keyFieldIDs: readonly string[],
  includeFieldIDs: readonly string[],
  contextUser?: UserInfo,
): Promise<SaveProposedIndexOutcome> {
  const txProvider = provider as unknown as TransactionalProvider;
  const useTransaction =
    typeof txProvider.BeginTransaction === 'function' &&
    typeof txProvider.CommitTransaction === 'function' &&
    typeof txProvider.RollbackTransaction === 'function';

  if (useTransaction) {
    await txProvider.BeginTransaction!();
  }

  let indexEntity: MJEntityIndexEntity | null = null;
  const rollback = async (): Promise<string | null> => {
    if (useTransaction) {
      try {
        await txProvider.RollbackTransaction!();
        return null;
      } catch (rollbackErr) {
        const msg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
        LogError(`IndexProposalPersister: transaction rollback failed for "${proposedName}": ${msg}`);
        return msg;
      }
    }
    if (!indexEntity) return null;
    try {
      const deleted = await indexEntity.Delete();
      if (!deleted) {
        const deleteErr = formatEntitySaveError(
          indexEntity,
          `Delete() returned false while rolling back orphan ${ENTITY_INDEXES_NAME}`,
        );
        LogError(`IndexProposalPersister: failed to roll back orphan ${ENTITY_INDEXES_NAME} "${proposedName}": ${deleteErr}`);
        return deleteErr;
      }
      return null;
    } catch (rollbackErr) {
      const msg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      LogError(`IndexProposalPersister: rollback Delete() threw for orphan ${ENTITY_INDEXES_NAME} "${proposedName}": ${msg}`);
      return msg;
    }
  };

  try {
    indexEntity = await provider.GetEntityObject<MJEntityIndexEntity>(ENTITY_INDEXES_NAME, contextUser);
    indexEntity.NewRecord();
    indexEntity.EntityID = entity.ID;
    indexEntity.Name = proposedName;
    indexEntity.IndexType = 'BTree';
    indexEntity.NativeType = '';
    indexEntity.IsUnique = false;
    indexEntity.IsPrimaryKey = false;
    indexEntity.IsClustered = false;
    indexEntity.FilterDefinition = null;
    indexEntity.HasExpressions = false;
    indexEntity.Source = 'DBAutoDoc';
    indexEntity.Status = 'Proposed';
    indexEntity.Description = proposal.Reason;

    if (!(await indexEntity.Save())) {
      const err = formatEntitySaveError(indexEntity, `Save() returned false for ${ENTITY_INDEXES_NAME}`);
      indexEntity = null;
      await rollback();
      return { Success: false, Error: err };
    }

    const indexID = String(indexEntity.PrimaryKey.GetValueByIndex(0));
    const persistedFieldRows: Array<Record<string, unknown>> = [];
    let sequence = 1;

    for (const fieldID of keyFieldIDs) {
      const fieldRes = await saveProposedIndexField(provider, indexID, fieldID, sequence++, 'Key', contextUser);
      if (!fieldRes.Success) {
        const rollbackErr = await rollback();
        const rollbackLabel = useTransaction ? 'transaction rollback also failed' : 'orphan header rollback also failed';
        return {
          Success: false,
          Error: rollbackErr ? `${fieldRes.Error} (${rollbackLabel}: ${rollbackErr})` : fieldRes.Error,
        };
      }
      persistedFieldRows.push(fieldRes.Row!);
    }

    for (const fieldID of includeFieldIDs) {
      const fieldRes = await saveProposedIndexField(provider, indexID, fieldID, sequence++, 'Include', contextUser);
      if (!fieldRes.Success) {
        const rollbackErr = await rollback();
        const rollbackLabel = useTransaction ? 'transaction rollback also failed' : 'orphan header rollback also failed';
        return {
          Success: false,
          Error: rollbackErr ? `${fieldRes.Error} (${rollbackLabel}: ${rollbackErr})` : fieldRes.Error,
        };
      }
      persistedFieldRows.push(fieldRes.Row!);
    }

    if (useTransaction) {
      await txProvider.CommitTransaction!();
    }

    return {
      Success: true,
      PersistedIndex: new EntityIndexInfo({
        ID: indexID,
        EntityID: entity.ID,
        Name: proposedName,
        IndexType: 'BTree',
        NativeType: '',
        IsUnique: false,
        IsPrimaryKey: false,
        IsClustered: false,
        FilterDefinition: null,
        HasExpressions: false,
        Source: 'DBAutoDoc',
        Status: 'Proposed',
        Description: proposal.Reason,
        EntityIndexFields: persistedFieldRows,
      }),
    };
  } catch (err) {
    await rollback();
    throw err;
  }
}

/**
 * Merges a newly persisted proposed index into the in-memory `EntityInfo.Indexes` cache so
 * callers (and subsequent proposals in the same batch) do not see stale metadata (Finding 285).
 */
function mergePersistedIndexIntoEntityCache(
  provider: IMetadataProvider,
  entity: EntityInfo,
  persistedIndex: EntityIndexInfo,
): void {
  if (provider.EntityIndexesLoaded === false || typeof entity.SetIndexes !== 'function') {
    return;
  }
  const lowerName = (persistedIndex.Name ?? '').trim().toLowerCase();
  const retained = entity.Indexes.filter(
    (idx) =>
      !UUIDsEqual(idx.ID, persistedIndex.ID) &&
      (idx.Name ?? '').trim().toLowerCase() !== lowerName,
  );
  entity.SetIndexes([...retained, persistedIndex]);
}

/**
 * Persists `IndexProposal` entries as `Status = 'Proposed'`, `Source = 'DBAutoDoc'` rows in
 * `MJ: Entity Indices` and `MJ: Entity Index Fields`. Gracefully skips and logs if no MJ
 * metadata provider is configured (standalone CLI mode), if the analyzed database does not
 * match the MJ metadata provider's database, or if the index entities are not registered.
 */
export async function PersistIndexProposalsToMJMetadata(
  proposals: readonly IndexProposal[],
  options: PersistIndexProposalsOptions = {},
): Promise<IndexProposalPersistenceResult> {
  const result: IndexProposalPersistenceResult = { Persisted: 0, Skipped: 0, Errors: [] };
  if (proposals.length === 0) {
    return result;
  }

  const provider = options.Provider;
  if (!provider || !provider.Entities || provider.Entities.length === 0) {
    result.Skipped = proposals.length;
    result.SkippedReason = 'MJ metadata provider is not configured';
    options.Log?.(`Index Advisor: skipping MJ metadata persistence (${result.SkippedReason})`);
    return result;
  }

  // #7118 Item 1 (P2): Only persist when the analyzed database matches the MJ provider's database.
  const analyzedDb = options.AnalyzedDatabase?.Database?.trim();
  if (analyzedDb) {
    const providerDb = await resolveProviderDatabaseName(provider, options);
    if (providerDb && providerDb.toLowerCase() !== analyzedDb.toLowerCase()) {
      result.Skipped = proposals.length;
      result.SkippedReason = `Analyzed database '${analyzedDb}' does not match MJ metadata provider database '${providerDb}'`;
      options.Log?.(`Index Advisor: skipping MJ metadata persistence (${result.SkippedReason})`);
      return result;
    }
  }

  const hasIndexEntities =
    provider.EntityByName(ENTITY_INDEXES_NAME) != null &&
    provider.EntityByName(ENTITY_INDEX_FIELDS_NAME) != null;
  if (!hasIndexEntities) {
    result.Skipped = proposals.length;
    result.SkippedReason = `${ENTITY_INDEXES_NAME} metadata entities are not registered`;
    options.Log?.(`Index Advisor: skipping MJ metadata persistence (${result.SkippedReason})`);
    return result;
  }

  // #7118 Item 4 (L1): Abort if existing index metadata failed to load so we never insert duplicates.
  if (typeof provider.EnsureEntityIndexesLoaded === 'function') {
    const loaded = await provider.EnsureEntityIndexesLoaded(options.ContextUser);
    if (loaded === false) {
      result.Skipped = proposals.length;
      result.Errors.push('Failed to load existing MJ entity index metadata; skipping proposal persistence to avoid duplicates.');
      options.Log?.('Index Advisor: skipping MJ metadata persistence (existing index metadata failed to load)');
      return result;
    }
  }

  for (const proposal of proposals) {
    const entity = findEntityForTable(provider.Entities, proposal.SchemaName, proposal.TableName);
    if (!entity) {
      result.Skipped++;
      continue;
    }

    const keyFieldIDs = resolveFieldIDs(entity, proposal.Columns);
    const includeFieldIDs = resolveFieldIDs(entity, proposal.IncludeColumns);
    if (!keyFieldIDs || keyFieldIDs.length === 0 || !includeFieldIDs) {
      result.Skipped++;
      continue;
    }

    const proposedName = BuildProposedIndexName(proposal.TableName, proposal.Columns);
    if (proposalAlreadyTracked(entity, proposedName, keyFieldIDs)) {
      result.Skipped++;
      continue;
    }

    try {
      const outcome = await saveProposedIndex(
        provider,
        entity,
        proposal,
        proposedName,
        keyFieldIDs,
        includeFieldIDs,
        options.ContextUser,
      );
      if (outcome.Success) {
        if (outcome.PersistedIndex) {
          mergePersistedIndexIntoEntityCache(provider, entity, outcome.PersistedIndex);
        }
        result.Persisted++;
      } else {
        const detail = outcome.Error ? `: ${outcome.Error}` : '';
        result.Errors.push(`Failed to save proposed index ${proposedName} on ${entity.Name}${detail}`);
      }
    } catch (err) {
      result.Errors.push(
        `Error saving proposed index ${proposedName} on ${entity.Name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}
