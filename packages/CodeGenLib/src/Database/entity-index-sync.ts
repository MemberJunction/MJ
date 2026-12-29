/**
 * Pure query builders, resolution, diffing, and SQL emission for syncing `EntityIndex` and
 * `EntityIndexField` metadata from the database catalog (#6801).
 *
 * Rules:
 * - Only tracks indexes on tables corresponding to non-virtual MJ `Entities` (`SchemaName` + `BaseTable`),
 *   emitting rows for EVERY non-virtual entity mapped to that table (Finding 286).
 * - Indexes matching CodeGen prefixes (`IDX_AUTO_MJ_FKEY_*`, `IDX_AUTO_MJ_SOFTPK_*`, `IDX_FTS_*`,
 *   case-insensitive) are tagged `Source = 'CodeGen'`; others default to `'Database'` (Finding 289).
 * - Stored rows with `Status IN ('Proposed', 'Rejected')` are NEVER deleted by CodeGen sync.
 * - When a `Proposed` index appears in the database (matching by name or normalized field signature),
 *   it is promoted in place to `Status = 'Active'` (preserving its `Source` and `Description`).
 * - System-generated PK/UQ names (e.g. SQL Server `PK__Explorer__3214EC271BB186EE`, `UQ__...__<hex>`)
 *   differ on every host, so they are matched by structure (table, columns in order, kind) rather
 *   than name and are NEVER written as literal names into a CodeGen run log (Finding 261).
 * - Generated SQL NEVER addresses existing rows by build-machine `EntityIndex.ID`; named rows are
 *   addressed by `(EntityID, Name)` and system-named rows by structure / host-catalog lookup, with
 *   every INSERT guarded by `NOT EXISTS` for idempotent re-runs across hosts and Open App upgrades
 *   (Findings 282, 283, 301, 302, 303).
 * - Assumption (Finding 304): Resolving named rows by `(EntityID, Name)` assumes a host does not
 *   independently create a custom index with the exact same name as a managed index on the same
 *   entity table.
 * - Rename edge case (Finding 327): A rename onto a name the host already has skips the rename via
 *   `NOT EXISTS` and leaves that row's header as the host had it; a host holding both old and new
 *   Active names keeps the old Active row until its next local CodeGen run.
 */

import type {
   CatalogIndex,
   IndexFieldRole,
   IndexSortDirection,
   NormalizedIndexType,
   SQLDialect,
} from '@memberjunction/sql-dialect';
import { EXPRESSION_KEY_PART } from '@memberjunction/sql-dialect';
import { BuildExcludeSchemasSQLPredicate } from './schema-filters';
import { NormalizeUUID, ordinalCompare } from '@memberjunction/global';
import type { EntityIndexSource, EntityIndexStatus } from '@memberjunction/core';
import {
   BuildGuardedNamedIndexInsertSQL,
   BuildNamedFieldInsertSQL,
   BuildNamedIndexDeleteSQL,
   BuildStatusPredicate,
   BuildSystemNamedCatalogUpdateSQL,
   BuildSystemNamedFieldInsertSQL,
   BuildSystemNamedIndexInsertSQL,
   BuildSystemNamedParentWhereClause,
   BuildSystemNamedStoredWhereClause,
   FormatSQLStringLiteral,
} from './entity-index-sync-sql';

/** Naming prefix for CodeGen-generated foreign key indexes. */
export const CODEGEN_AUTO_FKEY_INDEX_PREFIX = 'IDX_AUTO_MJ_FKEY_';

/** Naming prefix for CodeGen-generated soft primary key indexes. */
export const CODEGEN_AUTO_SOFTPK_INDEX_PREFIX = 'IDX_AUTO_MJ_SOFTPK_';

/** Naming prefix for CodeGen-generated full-text search indexes. */
export const CODEGEN_FTS_INDEX_PREFIX = 'IDX_FTS_';

/** All case-insensitive prefixes emitted by CodeGen for generated indexes (Finding 289). */
export const CODEGEN_INDEX_PREFIXES: readonly string[] = [
   CODEGEN_AUTO_FKEY_INDEX_PREFIX,
   CODEGEN_AUTO_SOFTPK_INDEX_PREFIX,
   CODEGEN_FTS_INDEX_PREFIX,
];

/**
 * Matches database-generated random-suffix primary key or unique constraint names (for example
 * SQL Server `PK__Explorer__3214EC271BB186EE` or `UQ__MyTable__9A8B7C6D5E4F3210`).
 */
const SYSTEM_GENERATED_INDEX_NAME_PATTERN = /^(PK|UQ)__.*__[0-9A-Fa-f]{8,}$/i;

/**
 * Returns true when `indexName` is a database-generated constraint/index name whose random suffix
 * varies across hosts. Such indexes must be matched by structure and resolved from the host catalog
 * rather than shipped as literal names in CodeGen run logs (Finding 261).
 */
export function IsSystemGeneratedIndexName(indexName: string | null | undefined): boolean {
   if (!indexName) {
      return false;
   }
   return SYSTEM_GENERATED_INDEX_NAME_PATTERN.test(indexName.trim());
}

/** Minimal Entity projection needed to map catalog tables to `EntityID`. */
export interface IndexSyncEntityRef {
   ID: string;
   SchemaName: string;
   BaseTable: string;
   VirtualEntity: boolean;
}

/** Minimal EntityField projection needed to map index column names to `EntityFieldID`. */
export interface IndexSyncEntityFieldRef {
   ID: string;
   EntityID: string;
   Name: string;
}

/** Desired `EntityIndexField` row resolved from the database catalog. */
export interface DesiredEntityIndexField {
   EntityFieldID: string | null;
   /** Base-table column name when resolved from a catalog column (used for structural SQL lookup). */
   ColumnName?: string | null;
   Expression: string | null;
   Sequence: number;
   Role: IndexFieldRole;
   SortDirection: IndexSortDirection;
}

/** Desired `EntityIndex` row resolved from the database catalog. */
export interface DesiredEntityIndex {
   EntityID: string;
   /** Entity base-table schema name (used for host-catalog SQL resolution on system-named indexes). */
   SchemaName?: string;
   /** Entity base-table name (used for host-catalog SQL resolution on system-named indexes). */
   BaseTable?: string;
   Name: string;
   IndexType: NormalizedIndexType;
   NativeType: string;
   IsUnique: boolean;
   IsPrimaryKey: boolean;
   IsClustered: boolean;
   FilterDefinition: string | null;
   HasExpressions: boolean;
   Source: EntityIndexSource;
   Status: EntityIndexStatus;
   /** Optional description preserved on promoted proposals so fallback inserts carry it (Finding 325). */
   Description?: string | null;
   Fields: DesiredEntityIndexField[];
}

/** Stored `EntityIndex` row read from the database. */
export interface StoredEntityIndex {
   ID: string;
   EntityID: string;
   Name: string;
   IndexType: string;
   NativeType: string;
   IsUnique: boolean;
   IsPrimaryKey: boolean;
   IsClustered: boolean;
   FilterDefinition: string | null;
   HasExpressions: boolean;
   Source: EntityIndexSource;
   Status: EntityIndexStatus;
   Description: string | null;
   /** Stored fields attached by `DiffEntityIndexes` on deleted rows so system-named deletes match by structure. */
   Fields?: StoredEntityIndexField[];
}

/** Stored `EntityIndexField` row read from the database. */
export interface StoredEntityIndexField {
   ID: string;
   EntityIndexID: string;
   EntityFieldID: string | null;
   Expression: string | null;
   Sequence: number;
   Role: IndexFieldRole;
   SortDirection: IndexSortDirection;
}

/** Update plan for an existing `EntityIndex` row (including `Proposed` → `Active` promotions). */
export interface EntityIndexUpdate {
   ID: string;
   /** Existing row `Name` before this update (used for `WHERE (EntityID, Name)` on renames/promotions). */
   PreviousName?: string;
   /** Existing row fields before this update (used for structural matching on system-named rows). */
   PreviousFields?: StoredEntityIndexField[];
   Desired: DesiredEntityIndex;
   /** True when columns on `EntityIndex` itself changed (including status promotion). */
   HeaderChanged: boolean;
   /** True when `EntityIndexField` rows for this index must be replaced. */
   FieldsChanged: boolean;
   /** True when this update promotes a `Proposed` row to `Active`. */
   PromotedFromProposed: boolean;
}

/** Diff between catalog indexes and stored `EntityIndex` / `EntityIndexField` rows. */
export interface EntityIndexSyncChanges {
   Inserts: DesiredEntityIndex[];
   Updates: EntityIndexUpdate[];
   Deletes: StoredEntityIndex[];
}

function schemaFilterSQL(dialect: SQLDialect, excludeSchemas: string[]): string {
   return BuildExcludeSchemasSQLPredicate(
      `e.${dialect.QuoteIdentifier('SchemaName')}`,
      excludeSchemas,
      dialect.PlatformKey === 'postgresql',
   ).trimStart();
}

/** Reads entities outside `excludeSchemas` in deterministic `ID` order so catalog tables map to every non-virtual `EntityID` (Finding 286). */
export function BuildEntitiesForIndexSyncSQL(dialect: SQLDialect, mjCoreSchema: string, excludeSchemas: string[]): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return `SELECT e.${q('ID')}, e.${q('SchemaName')}, e.${q('BaseTable')}, e.${q('VirtualEntity')}
FROM ${dialect.QuoteSchema(mjCoreSchema, 'Entity')} e
WHERE 1 = 1
   ${schemaFilterSQL(dialect, excludeSchemas)}
ORDER BY e.${q('ID')}`;
}

/** Reads entity fields outside `excludeSchemas` so catalog columns can be matched to `EntityFieldID`. */
export function BuildEntityFieldsForIndexSyncSQL(dialect: SQLDialect, mjCoreSchema: string, excludeSchemas: string[]): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return `SELECT ef.${q('ID')}, ef.${q('EntityID')}, ef.${q('Name')}
FROM ${dialect.QuoteSchema(mjCoreSchema, 'EntityField')} ef
INNER JOIN ${dialect.QuoteSchema(mjCoreSchema, 'Entity')} e ON e.${q('ID')} = ef.${q('EntityID')}
WHERE 1 = 1
   ${schemaFilterSQL(dialect, excludeSchemas)}`;
}

/** Reads stored `EntityIndex` rows for entities outside `excludeSchemas`. */
export function BuildStoredEntityIndexesSQL(dialect: SQLDialect, mjCoreSchema: string, excludeSchemas: string[]): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return `SELECT idx.${q('ID')}, idx.${q('EntityID')}, idx.${q('Name')}, idx.${q('IndexType')}, idx.${q('NativeType')},
       idx.${q('IsUnique')}, idx.${q('IsPrimaryKey')}, idx.${q('IsClustered')}, idx.${q('FilterDefinition')},
       idx.${q('HasExpressions')}, idx.${q('Source')}, idx.${q('Status')}, idx.${q('Description')}
FROM ${dialect.QuoteSchema(mjCoreSchema, 'EntityIndex')} idx
INNER JOIN ${dialect.QuoteSchema(mjCoreSchema, 'Entity')} e ON e.${q('ID')} = idx.${q('EntityID')}
WHERE 1 = 1
   ${schemaFilterSQL(dialect, excludeSchemas)}`;
}

/** Reads stored `EntityIndexField` rows for entities outside `excludeSchemas`. */
export function BuildStoredEntityIndexFieldsSQL(dialect: SQLDialect, mjCoreSchema: string, excludeSchemas: string[]): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return `SELECT f.${q('ID')}, f.${q('EntityIndexID')}, f.${q('EntityFieldID')}, f.${q('Expression')},
       f.${q('Sequence')}, f.${q('Role')}, f.${q('SortDirection')}
FROM ${dialect.QuoteSchema(mjCoreSchema, 'EntityIndexField')} f
INNER JOIN ${dialect.QuoteSchema(mjCoreSchema, 'EntityIndex')} idx ON idx.${q('ID')} = f.${q('EntityIndexID')}
INNER JOIN ${dialect.QuoteSchema(mjCoreSchema, 'Entity')} e ON e.${q('ID')} = idx.${q('EntityID')}
WHERE 1 = 1
   ${schemaFilterSQL(dialect, excludeSchemas)}`;
}

function tableKey(schemaName: string, tableName: string): string {
   return `${schemaName.trim().toLowerCase()}.${tableName.trim().toLowerCase()}`;
}

function entityIndexKey(entityID: string, indexName: string): string {
   return `${NormalizeUUID(entityID)}|${indexName.trim().toLowerCase()}`;
}

function normalizeExpr(value: string | null | undefined): string {
   return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Computes a normalized structural signature for an index so a `Proposed` index can be matched
 * to a newly created database index even if the DBA chose a different index name or a different
 * INCLUDE column order (#7118 Item 5). Key columns stay in `Sequence` order; Include columns
 * are sorted canonically so `INCLUDE (B, A)` matches `INCLUDE (A, B)`.
 */
export function ComputeIndexSignature(
   entityID: string,
   indexType: string,
   isUnique: boolean,
   filterDefinition: string | null,
   fields: ReadonlyArray<Pick<DesiredEntityIndexField, 'EntityFieldID' | 'Expression' | 'Sequence' | 'Role' | 'SortDirection'>>,
): string {
   const formatPart = (
      f: Pick<DesiredEntityIndexField, 'EntityFieldID' | 'Expression' | 'Role' | 'SortDirection'>,
   ): string => {
      const target = f.EntityFieldID ? `col:${NormalizeUUID(f.EntityFieldID)}` : `expr:${normalizeExpr(f.Expression)}`;
      return `${f.Role}:${target}:${f.SortDirection}`;
   };
   const keyParts = fields
      .filter((f) => f.Role !== 'Include')
      .sort((a, b) => a.Sequence - b.Sequence)
      .map(formatPart);
   const includeParts = fields
      .filter((f) => f.Role === 'Include')
      .map(formatPart)
      .sort((a, b) => ordinalCompare(a, b));
   return [
      NormalizeUUID(entityID),
      indexType.trim().toLowerCase(),
      isUnique ? '1' : '0',
      normalizeExpr(filterDefinition),
      [...keyParts, ...includeParts].join(','),
   ].join('|');
}

/**
 * Computes a structural signature distinguishing primary keys vs unique constraints vs non-unique
 * indexes (table/entity, columns in order, kind, filter). Used to match system-named PK/UQ
 * constraints across hosts without comparing random host-generated names (Finding 261).
 */
export function ComputeStructuralIndexSignature(
   entityID: string,
   indexType: string,
   isPrimaryKey: boolean,
   isUnique: boolean,
   filterDefinition: string | null,
   fields: ReadonlyArray<Pick<DesiredEntityIndexField, 'EntityFieldID' | 'Expression' | 'Sequence' | 'Role' | 'SortDirection'>>,
): string {
   const kind = isPrimaryKey ? 'pk' : (isUnique ? 'uq' : 'ix');
   return `${kind}|${ComputeIndexSignature(entityID, indexType, isUnique, filterDefinition, fields)}`;
}

/** Returns `'CodeGen'` for CodeGen-generated index prefixes (`IDX_AUTO_MJ_FKEY_*`, `IDX_AUTO_MJ_SOFTPK_*`, `IDX_FTS_*`) and `'Database'` otherwise (Finding 289). */
export function ClassifyCatalogIndexSource(indexName: string): EntityIndexSource {
   const upper = indexName.toUpperCase();
   return CODEGEN_INDEX_PREFIXES.some((prefix) => upper.startsWith(prefix)) ? 'CodeGen' : 'Database';
}

function indexEntitiesByTable(entities: readonly IndexSyncEntityRef[]): Map<string, IndexSyncEntityRef[]> {
   const byTable = new Map<string, IndexSyncEntityRef[]>();
   for (const e of entities) {
      if (e.VirtualEntity) continue;
      const key = tableKey(e.SchemaName, e.BaseTable);
      const list = byTable.get(key);
      if (list) list.push(e);
      else byTable.set(key, [e]);
   }
   return byTable;
}

function indexFieldLookup(entityFields: readonly IndexSyncEntityFieldRef[]): Map<string, string> {
   const map = new Map<string, string>();
   for (const f of entityFields) {
      map.set(`${NormalizeUUID(f.EntityID)}|${f.Name.trim().toLowerCase()}`, f.ID);
   }
   return map;
}

/**
 * Resolves raw {@link CatalogIndex} records against MJ `Entities` and `EntityFields`.
 * Emits desired index rows for EVERY non-virtual entity sharing `(SchemaName, BaseTable)` (Finding 286).
 * Indexes containing any column without a matching `EntityField` are skipped as a whole with a warning
 * rather than stored as a misleading partial index (#7118 Item 2). Output is deterministically sorted.
 */
export function ResolveDesiredEntityIndexes(
   catalogIndexes: readonly CatalogIndex[],
   entities: readonly IndexSyncEntityRef[],
   entityFields: readonly IndexSyncEntityFieldRef[],
   onWarning?: (message: string) => void,
): DesiredEntityIndex[] {
   const entitiesByTable = indexEntitiesByTable(entities);
   const fieldByEntityAndName = indexFieldLookup(entityFields);
   const resolved: DesiredEntityIndex[] = [];

   for (const ci of catalogIndexes) {
      const matchingEntities = entitiesByTable.get(tableKey(ci.SchemaName, ci.TableName));
      if (!matchingEntities || matchingEntities.length === 0) continue;
      for (const entity of matchingEntities) {
         const fieldsResult = resolveIndexFields(ci, entity.ID, fieldByEntityAndName);
         if (fieldsResult.MissingColumn != null) {
            onWarning?.(
               `Skipping index "${ci.IndexName}" on ${ci.SchemaName}.${ci.TableName} (EntityID ${entity.ID}): ` +
               `column "${fieldsResult.MissingColumn}" has no matching EntityField; refusing to store a partial index.`,
            );
            continue;
         }
         resolved.push({
            EntityID: entity.ID,
            SchemaName: entity.SchemaName,
            BaseTable: entity.BaseTable,
            Name: ci.IndexName,
            IndexType: ci.IndexType,
            NativeType: ci.NativeType,
            IsUnique: ci.IsUnique,
            IsPrimaryKey: ci.IsPrimaryKey,
            IsClustered: ci.IsClustered,
            FilterDefinition: ci.FilterDefinition ?? null,
            HasExpressions: ci.HasExpressions || fieldsResult.Fields.some((f) => f.EntityFieldID === null),
            Source: ClassifyCatalogIndexSource(ci.IndexName),
            Status: 'Active',
            Fields: fieldsResult.Fields,
         });
      }
   }

   return resolved.sort((a, b) => ordinalCompare(entityIndexKey(a.EntityID, a.Name), entityIndexKey(b.EntityID, b.Name)));
}

function resolveIndexFields(
   catalogIndex: CatalogIndex,
   entityID: string,
   fieldByEntityAndName: Map<string, string>,
): { Fields: DesiredEntityIndexField[]; MissingColumn: string | null } {
   const entityKey = NormalizeUUID(entityID);
   const ordered = [...catalogIndex.Fields].sort((a, b) => a.Sequence - b.Sequence);
   const result: DesiredEntityIndexField[] = [];
   let seq = 1;

   for (const f of ordered) {
      if (f.ColumnName === null) {
         result.push({
            EntityFieldID: null,
            ColumnName: null,
            Expression: f.Expression ?? EXPRESSION_KEY_PART,
            Sequence: seq++,
            Role: f.Role,
            SortDirection: f.SortDirection,
         });
         continue;
      }
      const fieldID = fieldByEntityAndName.get(`${entityKey}|${f.ColumnName.trim().toLowerCase()}`);
      if (!fieldID) {
         return { Fields: [], MissingColumn: f.ColumnName };
      }
      result.push({
         EntityFieldID: fieldID,
         ColumnName: f.ColumnName,
         Expression: null,
         Sequence: seq++,
         Role: f.Role,
         SortDirection: f.SortDirection,
      });
   }
   return { Fields: result, MissingColumn: null };
}

function fieldsEqual(
   desired: readonly DesiredEntityIndexField[],
   stored: readonly StoredEntityIndexField[],
): boolean {
   if (desired.length !== stored.length) {
      return false;
   }
   const sortedStored = [...stored].sort((a, b) => a.Sequence - b.Sequence);
   for (let i = 0; i < desired.length; i++) {
      const d = desired[i];
      const s = sortedStored[i];
      const dFieldId = d.EntityFieldID ? NormalizeUUID(d.EntityFieldID) : null;
      const sFieldId = s.EntityFieldID ? NormalizeUUID(s.EntityFieldID) : null;
      if (
         d.Sequence !== s.Sequence ||
         d.Role !== s.Role ||
         d.SortDirection !== s.SortDirection ||
         dFieldId !== sFieldId ||
         (d.Expression ?? null) !== (s.Expression ?? null)
      ) {
         return false;
      }
   }
   return true;
}

function headerEqual(desired: DesiredEntityIndex, stored: StoredEntityIndex): boolean {
   const namesMatch =
      desired.Name === stored.Name ||
      (IsSystemGeneratedIndexName(desired.Name) && IsSystemGeneratedIndexName(stored.Name));
   return (
      namesMatch &&
      desired.IndexType === stored.IndexType &&
      desired.NativeType === stored.NativeType &&
      desired.IsUnique === stored.IsUnique &&
      desired.IsPrimaryKey === stored.IsPrimaryKey &&
      desired.IsClustered === stored.IsClustered &&
      (desired.FilterDefinition ?? null) === (stored.FilterDefinition ?? null) &&
      desired.HasExpressions === stored.HasExpressions &&
      desired.Source === stored.Source &&
      desired.Status === stored.Status
   );
}

/** Proposed index entry read from `additionalSchemaInfo.json` (`ProposedIndexes[]`). */
export interface ProposedIndexInput {
   SchemaName: string;
   TableName: string;
   Name: string;
   Columns: string[];
   IncludeColumns?: string[];
   IsUnique?: boolean;
   Description?: string;
   Reason?: string;
}

/**
 * Resolves `ProposedIndexes` entries from `additionalSchemaInfo.json` into {@link DesiredEntityIndex}
 * rows (`Status = 'Proposed'`, `Source = 'DBAutoDoc'`) for every non-virtual entity mapped to the
 * matching `(SchemaName, TableName)`. Proposals referencing unknown tables or columns are skipped
 * with an optional warning.
 */
export function ResolveProposedEntityIndexes(
   proposals: readonly ProposedIndexInput[],
   entities: readonly IndexSyncEntityRef[],
   entityFields: readonly IndexSyncEntityFieldRef[],
   onWarn?: (message: string) => void,
): DesiredEntityIndex[] {
   if (proposals.length === 0) {
      return [];
   }
   const entitiesByTable = new Map<string, IndexSyncEntityRef[]>();
   for (const e of entities) {
      if (e.VirtualEntity) continue;
      const key = `${e.SchemaName.trim().toLowerCase()}|${e.BaseTable.trim().toLowerCase()}`;
      const list = entitiesByTable.get(key);
      if (list) list.push(e);
      else entitiesByTable.set(key, [e]);
   }
   const fieldByEntityAndName = new Map<string, string>();
   for (const f of entityFields) {
      fieldByEntityAndName.set(`${NormalizeUUID(f.EntityID)}|${f.Name.trim().toLowerCase()}`, f.ID);
   }

   const resolved: DesiredEntityIndex[] = [];
   const seenPerEntity = new Set<string>();
   for (const p of proposals) {
      const name = p.Name?.trim();
      if (!name || !Array.isArray(p.Columns) || p.Columns.length === 0) continue;
      const tableKey = `${p.SchemaName.trim().toLowerCase()}|${p.TableName.trim().toLowerCase()}`;
      const matchedEntities = entitiesByTable.get(tableKey);
      if (!matchedEntities || matchedEntities.length === 0) continue;

      for (const entity of matchedEntities) {
         const dedupKey = entityIndexKey(entity.ID, name);
         if (seenPerEntity.has(dedupKey)) continue;

         const entityNorm = NormalizeUUID(entity.ID);
         const fields: DesiredEntityIndexField[] = [];
         const usedFieldIds = new Set<string>();
         let missingCol: string | null = null;
         let seq = 1;

         for (const col of p.Columns) {
            const fieldId = fieldByEntityAndName.get(`${entityNorm}|${col.trim().toLowerCase()}`);
            if (!fieldId) {
               missingCol = col;
               break;
            }
            const normField = NormalizeUUID(fieldId);
            if (usedFieldIds.has(normField)) continue;
            usedFieldIds.add(normField);
            fields.push({
               EntityFieldID: fieldId,
               ColumnName: col,
               Expression: null,
               Sequence: seq++,
               Role: 'Key',
               SortDirection: 'ASC',
            });
         }
         if (missingCol) {
            onWarn?.(`Skipping proposed index "${name}" on ${p.SchemaName}.${p.TableName}: key column "${missingCol}" not found on entity ${entity.ID}.`);
            continue;
         }
         for (const inc of p.IncludeColumns ?? []) {
            const fieldId = fieldByEntityAndName.get(`${entityNorm}|${inc.trim().toLowerCase()}`);
            if (!fieldId) continue;
            const normField = NormalizeUUID(fieldId);
            if (usedFieldIds.has(normField)) continue;
            usedFieldIds.add(normField);
            fields.push({
               EntityFieldID: fieldId,
               ColumnName: inc,
               Expression: null,
               Sequence: seq++,
               Role: 'Include',
               SortDirection: 'ASC',
            });
         }
         if (fields.length === 0) continue;

         seenPerEntity.add(dedupKey);
         resolved.push({
            EntityID: entity.ID,
            SchemaName: entity.SchemaName,
            BaseTable: entity.BaseTable,
            Name: name,
            IndexType: 'BTree',
            NativeType: 'NONCLUSTERED',
            IsUnique: Boolean(p.IsUnique),
            IsPrimaryKey: false,
            IsClustered: false,
            FilterDefinition: null,
            HasExpressions: false,
            Source: 'DBAutoDoc',
            Status: 'Proposed',
            Description: p.Description ?? p.Reason ?? null,
            Fields: fields,
         });
      }
   }
   return resolved;
}

function groupStoredFieldsByIndex(
   storedFields: readonly StoredEntityIndexField[],
): Map<string, StoredEntityIndexField[]> {
   const byIndex = new Map<string, StoredEntityIndexField[]>();
   for (const f of storedFields) {
      const k = NormalizeUUID(f.EntityIndexID);
      const list = byIndex.get(k);
      if (list) list.push(f);
      else byIndex.set(k, [f]);
   }
   return byIndex;
}

interface StoredIndexLookups {
   StoredByName: Map<string, StoredEntityIndex>;
   StoredActiveConstraintByStructure: Map<string, StoredEntityIndex>;
   ProposedBySignature: Map<string, StoredEntityIndex>;
   AllStoredSignatures: Set<string>;
}

function indexStoredRows(
   storedIndexes: readonly StoredEntityIndex[],
   fieldsByIndexId: Map<string, StoredEntityIndexField[]>,
   queueDelete: (s: StoredEntityIndex) => void,
): StoredIndexLookups {
   const lookups: StoredIndexLookups = {
      StoredByName: new Map(),
      StoredActiveConstraintByStructure: new Map(),
      ProposedBySignature: new Map(),
      AllStoredSignatures: new Set(),
   };
   for (const s of storedIndexes) {
      const nameKey = entityIndexKey(s.EntityID, s.Name);
      if (lookups.StoredByName.has(nameKey)) {
         if (s.Status === 'Active') {
            queueDelete(s);
         }
         continue;
      }
      lookups.StoredByName.set(nameKey, s);
      const sFields = fieldsByIndexId.get(NormalizeUUID(s.ID)) ?? [];
      const sig = ComputeIndexSignature(s.EntityID, s.IndexType, s.IsUnique, s.FilterDefinition, sFields);
      lookups.AllStoredSignatures.add(sig);

      if (s.Status === 'Active' && (s.IsPrimaryKey || s.IsUnique)) {
         const structSig = ComputeStructuralIndexSignature(
            s.EntityID, s.IndexType, s.IsPrimaryKey, s.IsUnique, s.FilterDefinition, sFields,
         );
         if (!lookups.StoredActiveConstraintByStructure.has(structSig)) {
            lookups.StoredActiveConstraintByStructure.set(structSig, s);
         }
      }
      if (s.Status === 'Proposed' && !lookups.ProposedBySignature.has(sig)) {
         lookups.ProposedBySignature.set(sig, s);
      }
   }
   return lookups;
}

function diffDesiredRow(
   d: DesiredEntityIndex,
   match: StoredEntityIndex,
   fieldsByIndexId: Map<string, StoredEntityIndexField[]>,
): EntityIndexUpdate | null {
   const promoted = match.Status === 'Proposed';
   const effectiveSource: EntityIndexSource =
      d.Source === 'CodeGen'
         ? 'CodeGen'
         : (match.Source === 'DBAutoDoc' ? 'DBAutoDoc' : d.Source);
   const preserveSystemName = IsSystemGeneratedIndexName(d.Name) && IsSystemGeneratedIndexName(match.Name);
   const effectiveDesired: DesiredEntityIndex = {
      ...d,
      EntityID: match.EntityID,
      Name: preserveSystemName ? match.Name : d.Name,
      Source: effectiveSource,
      Status: 'Active',
      Description: d.Description ?? match.Description ?? null,
   };
   const existingFields = fieldsByIndexId.get(NormalizeUUID(match.ID)) ?? [];
   const hdrChanged = !headerEqual(effectiveDesired, match);
   const fldChanged = !fieldsEqual(effectiveDesired.Fields, existingFields);
   if (!hdrChanged && !fldChanged) {
      return null;
   }
   return {
      ID: match.ID,
      PreviousName: match.Name,
      PreviousFields: existingFields,
      Desired: effectiveDesired,
      HeaderChanged: hdrChanged,
      FieldsChanged: fldChanged,
      PromotedFromProposed: promoted,
   };
}

function appendNewProposals(
   proposals: readonly DesiredEntityIndex[],
   desiredActive: readonly DesiredEntityIndex[],
   lookups: StoredIndexLookups,
   inserts: DesiredEntityIndex[],
): void {
   if (proposals.length === 0) return;

   const activeNames = new Set(desiredActive.map((d) => entityIndexKey(d.EntityID, d.Name)));
   const activeSignatures = new Set(
      desiredActive.map((d) => ComputeIndexSignature(d.EntityID, d.IndexType, d.IsUnique, d.FilterDefinition, d.Fields)),
   );
   const queuedNames = new Set<string>();
   const queuedSignatures = new Set<string>();

   for (const p of proposals) {
      const nameKey = entityIndexKey(p.EntityID, p.Name);
      const sig = ComputeIndexSignature(p.EntityID, p.IndexType, p.IsUnique, p.FilterDefinition, p.Fields);
      // Skip if already present in live catalog OR stored in ANY status (Active, Proposed, Rejected)
      if (
         activeNames.has(nameKey) ||
         activeSignatures.has(sig) ||
         lookups.StoredByName.has(nameKey) ||
         lookups.AllStoredSignatures.has(sig) ||
         queuedNames.has(nameKey) ||
         queuedSignatures.has(sig)
      ) {
         continue;
      }
      queuedNames.add(nameKey);
      queuedSignatures.add(sig);
      inserts.push(p);
   }
}

/**
 * Computes inserts, updates (including `Proposed` → `Active` promotions), and deletes needed to
 * bring stored `EntityIndex` + `EntityIndexField` rows into sync with the database catalog and
 * optional `ProposedIndexes` from `additionalSchemaInfo.json`.
 *
 * - `Proposed` and `Rejected` rows are NEVER deleted.
 * - Incoming proposals matching any existing catalog or stored index (in any status, including
 *   `Rejected`) by name or normalized column signature are skipped.
 * - System-generated PK/UQ constraints (`PK__...__<hex>`, `UQ__...__<hex>`) are matched by
 *   structure (entity, kind, columns in order, filter) so host-specific random names never trigger
 *   spurious churn across environments (Finding 261).
 */
export function DiffEntityIndexes(
   desired: readonly DesiredEntityIndex[],
   storedIndexes: readonly StoredEntityIndex[],
   storedFields: readonly StoredEntityIndexField[],
   proposedIndexes: readonly DesiredEntityIndex[] = [],
): EntityIndexSyncChanges {
   const fieldsByIndexId = groupStoredFieldsByIndex(storedFields);
   const changes: EntityIndexSyncChanges = { Inserts: [], Updates: [], Deletes: [] };
   const matchedStoredIds = new Set<string>();
   const deletedStoredIds = new Set<string>();

   const queueDelete = (s: StoredEntityIndex): void => {
      const normId = NormalizeUUID(s.ID);
      if (deletedStoredIds.has(normId)) return;
      deletedStoredIds.add(normId);
      changes.Deletes.push({ ...s, Fields: fieldsByIndexId.get(normId) ?? [] });
   };

   const lookups = indexStoredRows(storedIndexes, fieldsByIndexId, queueDelete);

   for (const d of desired) {
      const match = findStoredMatch(
         d,
         lookups.StoredByName,
         lookups.StoredActiveConstraintByStructure,
         lookups.ProposedBySignature,
         matchedStoredIds,
      );
      if (!match) {
         changes.Inserts.push(d);
         continue;
      }
      matchedStoredIds.add(NormalizeUUID(match.ID));
      const update = diffDesiredRow(d, match, fieldsByIndexId);
      if (update) {
         changes.Updates.push(update);
      }
   }

   // Delete ONLY Active rows that no longer exist in the database; preserve Proposed and Rejected.
   for (const s of storedIndexes) {
      if (s.Status === 'Active' && !matchedStoredIds.has(NormalizeUUID(s.ID))) {
         queueDelete(s);
      }
   }

   appendNewProposals(proposedIndexes, desired, lookups, changes.Inserts);
   return changes;
}

function findStoredMatch(
   desired: DesiredEntityIndex,
   storedByName: Map<string, StoredEntityIndex>,
   storedActiveConstraintByStructure: Map<string, StoredEntityIndex>,
   proposedBySignature: Map<string, StoredEntityIndex>,
   matchedStoredIds: Set<string>,
): StoredEntityIndex | null {
   const byName = storedByName.get(entityIndexKey(desired.EntityID, desired.Name));
   if (byName && !matchedStoredIds.has(NormalizeUUID(byName.ID))) {
      return byName;
   }
   // System-generated PK/UQ names differ per host; match by structure (table, columns in order, kind).
   if (desired.IsPrimaryKey || desired.IsUnique) {
      const structSig = ComputeStructuralIndexSignature(
         desired.EntityID,
         desired.IndexType,
         desired.IsPrimaryKey,
         desired.IsUnique,
         desired.FilterDefinition,
         desired.Fields,
      );
      const byStruct = storedActiveConstraintByStructure.get(structSig);
      if (
         byStruct &&
         !matchedStoredIds.has(NormalizeUUID(byStruct.ID)) &&
         (IsSystemGeneratedIndexName(desired.Name) || IsSystemGeneratedIndexName(byStruct.Name))
      ) {
         return byStruct;
      }
   }
   const sig = ComputeIndexSignature(
      desired.EntityID,
      desired.IndexType,
      desired.IsUnique,
      desired.FilterDefinition,
      desired.Fields,
   );
   const bySig = proposedBySignature.get(sig);
   if (bySig && !matchedStoredIds.has(NormalizeUUID(bySig.ID))) {
      return bySig;
   }
   return null;
}

/**
 * Topologically orders updates that rename indexes on the same entity so a target name is vacated
 * before another rename moves into it (e.g., `B -> C` runs before `A -> B`). Rejects cyclic renames
 * (`A -> B` and `B -> A`) with a clear error (Finding 328).
 */
function orderUpdatesForRenames(updates: readonly EntityIndexUpdate[]): EntityIndexUpdate[] {
   if (updates.length <= 1) {
      return [...updates];
   }
   const renameByOldKey = new Map<string, number>();
   updates.forEach((u, idx) => {
      const prev = u.PreviousName ?? u.Desired.Name;
      if (u.HeaderChanged && prev !== u.Desired.Name && !IsSystemGeneratedIndexName(prev)) {
         renameByOldKey.set(entityIndexKey(u.Desired.EntityID, prev), idx);
      }
   });
   if (renameByOldKey.size === 0) {
      return [...updates];
   }

   // Dependency: if update `i` renames `A -> B` and update `j` renames `B -> C`, `j` MUST run before `i`.
   const visited = new Uint8Array(updates.length); // 0 = unvisited, 1 = visiting, 2 = done
   const ordered: EntityIndexUpdate[] = [];
   const visit = (i: number): void => {
      if (visited[i] === 2) return;
      if (visited[i] === 1) {
         const u = updates[i];
         throw new Error(
            `Cyclic EntityIndex rename detected on entity ${u.Desired.EntityID}: '${u.PreviousName ?? u.Desired.Name}' -> '${u.Desired.Name}'`,
         );
      }
      visited[i] = 1;
      const u = updates[i];
      const prev = u.PreviousName ?? u.Desired.Name;
      if (u.HeaderChanged && prev !== u.Desired.Name && !IsSystemGeneratedIndexName(u.Desired.Name)) {
         const blocker = renameByOldKey.get(entityIndexKey(u.Desired.EntityID, u.Desired.Name));
         if (blocker !== undefined && blocker !== i) {
            visit(blocker);
         }
      }
      visited[i] = 2;
      ordered.push(u);
   };
   for (let i = 0; i < updates.length; i++) {
      visit(i);
   }
   return ordered;
}

function emitDeleteStatements(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   deletes: readonly StoredEntityIndex[],
): string[] {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return deletes.map((d) => {
      if (!IsSystemGeneratedIndexName(d.Name)) {
         return BuildNamedIndexDeleteSQL(dialect, indexTable, d.EntityID, d.Name);
      }
      const structWhere = BuildSystemNamedStoredWhereClause(
         dialect, fieldTable, 'ei', d.EntityID, d.IsPrimaryKey, d.IsUnique, d.Name, d.Fields,
      );
      return `DELETE FROM ${indexTable} WHERE ${q('ID')} IN (SELECT ei.${q('ID')} FROM ${indexTable} ei WHERE ${structWhere})`;
   });
}

function buildHeaderAttrClauses(dialect: SQLDialect, idx: DesiredEntityIndex): string[] {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return [
      `${q('IndexType')} = ${dialect.QuoteStringLiteral(idx.IndexType)}`,
      `${q('NativeType')} = ${FormatSQLStringLiteral(dialect, idx.NativeType)}`,
      `${q('IsUnique')} = ${dialect.BooleanLiteral(idx.IsUnique)}`,
      `${q('IsPrimaryKey')} = ${dialect.BooleanLiteral(idx.IsPrimaryKey)}`,
      `${q('IsClustered')} = ${dialect.BooleanLiteral(idx.IsClustered)}`,
      `${q('FilterDefinition')} = ${FormatSQLStringLiteral(dialect, idx.FilterDefinition)}`,
      `${q('HasExpressions')} = ${dialect.BooleanLiteral(idx.HasExpressions)}`,
      `${q('Source')} = ${dialect.QuoteStringLiteral(idx.Source)}`,
      `${q('Status')} = ${dialect.QuoteStringLiteral(idx.Status)}`,
   ];
}

function emitHeaderUpdateStatement(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   u: EntityIndexUpdate,
   previousName: string,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const idx = u.Desired;
   const previousIsSystemNamed = IsSystemGeneratedIndexName(previousName);
   const desiredIsSystemNamed = IsSystemGeneratedIndexName(idx.Name);
   const allowedUpdateStatuses: readonly ('Active' | 'Proposed')[] = u.PromotedFromProposed ? ['Active', 'Proposed'] : ['Active'];
   const headerAttrClauses = buildHeaderAttrClauses(dialect, idx);

   if (!previousIsSystemNamed && desiredIsSystemNamed && idx.SchemaName && idx.BaseTable) {
      return BuildSystemNamedCatalogUpdateSQL(dialect, indexTable, previousName, idx, headerAttrClauses, allowedUpdateStatuses);
   }
   const setClauses = desiredIsSystemNamed
      ? headerAttrClauses
      : [`${q('Name')} = ${FormatSQLStringLiteral(dialect, idx.Name)}`, ...headerAttrClauses];
   const renameGuard =
      !desiredIsSystemNamed && previousName !== idx.Name
         ? ` AND NOT EXISTS (SELECT 1 FROM ${indexTable} existing WHERE existing.${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} AND existing.${q('Name')} = ${FormatSQLStringLiteral(dialect, idx.Name)})`
         : '';

   if (previousIsSystemNamed) {
      const structWhere = BuildSystemNamedStoredWhereClause(
         dialect, fieldTable, 'ei', idx.EntityID, idx.IsPrimaryKey, idx.IsUnique, previousName, u.PreviousFields ?? idx.Fields,
      );
      return `UPDATE ${indexTable} SET ${setClauses.join(', ')} WHERE ${q('ID')} IN (SELECT ei.${q('ID')} FROM ${indexTable} ei WHERE ${structWhere})${renameGuard}`;
   }
   return (
      `UPDATE ${indexTable} SET ${setClauses.join(', ')} ` +
      `WHERE ${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} ` +
      `AND ${q('Name')} = ${FormatSQLStringLiteral(dialect, previousName)} ` +
      `AND ${BuildStatusPredicate(dialect, undefined, allowedUpdateStatuses)}${renameGuard}`
   );
}

function emitUpdateStatements(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   u: EntityIndexUpdate,
   newId: () => string,
): string[] {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const statements: string[] = [];
   const idx = u.Desired;
   const previousName = u.PreviousName ?? idx.Name;
   const postHeaderName = u.HeaderChanged ? idx.Name : previousName;
   const postHeaderIsSystemNamed = IsSystemGeneratedIndexName(postHeaderName);

   if (u.HeaderChanged) {
      statements.push(emitHeaderUpdateStatement(dialect, indexTable, fieldTable, u, previousName));
   }
   if (u.FieldsChanged) {
      const deleteFieldsWhere = postHeaderIsSystemNamed
         ? BuildSystemNamedParentWhereClause(dialect, fieldTable, 'ei', idx, u.PreviousFields ?? idx.Fields)
         : `ei.${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} AND ei.${q('Name')} = ${FormatSQLStringLiteral(dialect, postHeaderName)} AND ${BuildStatusPredicate(dialect, 'ei', ['Active'])}`;
      statements.push(`DELETE FROM ${fieldTable} WHERE ${q('EntityIndexID')} IN (SELECT ei.${q('ID')} FROM ${indexTable} ei WHERE ${deleteFieldsWhere})`);
   }
   // Guarded upsert fallback (Finding 301)
   if (postHeaderIsSystemNamed) {
      if (idx.SchemaName && idx.BaseTable) {
         statements.push(BuildSystemNamedIndexInsertSQL(dialect, indexTable, newId(), idx));
      }
      for (const f of idx.Fields) {
         statements.push(BuildSystemNamedFieldInsertSQL(dialect, indexTable, fieldTable, idx, f, newId));
      }
   } else {
      statements.push(BuildGuardedNamedIndexInsertSQL(dialect, indexTable, newId(), { ...idx, Name: postHeaderName }));
      for (const f of idx.Fields) {
         statements.push(BuildNamedFieldInsertSQL(dialect, indexTable, fieldTable, idx.EntityID, postHeaderName, f, newId));
      }
   }
   return statements;
}

function emitInsertStatements(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   ins: DesiredEntityIndex,
   newId: () => string,
): string[] {
   const indexID = newId();
   const statements: string[] = [];
   if (IsSystemGeneratedIndexName(ins.Name) && ins.SchemaName && ins.BaseTable) {
      statements.push(BuildSystemNamedIndexInsertSQL(dialect, indexTable, indexID, ins));
      for (const f of ins.Fields) {
         statements.push(BuildSystemNamedFieldInsertSQL(dialect, indexTable, fieldTable, ins, f, newId));
      }
      return statements;
   }
   statements.push(BuildGuardedNamedIndexInsertSQL(dialect, indexTable, indexID, ins));
   const parentStatus = ins.Status === 'Proposed' ? 'Proposed' : 'Active';
   for (const f of ins.Fields) {
      statements.push(BuildNamedFieldInsertSQL(dialect, indexTable, fieldTable, ins.EntityID, ins.Name, f, newId, parentStatus));
   }
   return statements;
}

/**
 * Emits dialect-aware SQL statements to apply {@link EntityIndexSyncChanges} in safe order:
 * deletes first (cascading to `EntityIndexField`), then updates, then inserts.
 *
 * Host-portability guarantees (Findings 261, 282, 283, 288, 301, 302, 303, 324-328):
 * - NEVER addresses existing rows by build-machine `EntityIndex.ID`; named rows are addressed by
 *   `(EntityID, Name)` and system-named rows (`PK__...__<hex>`, `UQ__...__<hex>`) by structure /
 *   host-catalog lookup.
 * - System-generated PK/UQ names are NEVER emitted as string literals.
 * - Named `DELETE`, `UPDATE`, and `EntityIndexField` mutations always scope to owned `Status`
 *   (`'Active'`, plus `'Proposed'` only when promoting) so host `Rejected`/`Proposed` rows survive.
 * - Every `UPDATE` is followed by a `NOT EXISTS`-guarded `EntityIndex` insert + guarded
 *   `EntityIndexField` inserts so a host lacking the prior row reaches the exact same end state.
 * - Literal-to-system-named transitions update `Name` from the host catalog (`cat.name` / `cat.relname`)
 *   so subsequent CodeGen runs converge to zero diff.
 */
export function BuildEntityIndexSyncSQL(
   dialect: SQLDialect,
   mjCoreSchema: string,
   changes: EntityIndexSyncChanges,
   newId: () => string,
): string[] {
   const indexTable = dialect.QuoteSchema(mjCoreSchema, 'EntityIndex');
   const fieldTable = dialect.QuoteSchema(mjCoreSchema, 'EntityIndexField');
   const statements: string[] = [
      ...emitDeleteStatements(dialect, indexTable, fieldTable, changes.Deletes),
   ];
   for (const u of orderUpdatesForRenames(changes.Updates)) {
      statements.push(...emitUpdateStatements(dialect, indexTable, fieldTable, u, newId));
   }
   for (const ins of changes.Inserts) {
      statements.push(...emitInsertStatements(dialect, indexTable, fieldTable, ins, newId));
   }
   return statements;
}
