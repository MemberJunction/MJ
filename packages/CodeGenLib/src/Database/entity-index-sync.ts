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
 *   (Findings 282, 283).
 */

import type {
   CatalogIndex,
   IndexFieldRole,
   IndexSortDirection,
   NormalizedIndexType,
   SQLDialect,
} from '@memberjunction/sql-dialect';
import { EXPRESSION_KEY_PART } from '@memberjunction/sql-dialect';
import { NormalizeUUID, ordinalCompare } from '@memberjunction/global';
import type { EntityIndexSource, EntityIndexStatus } from '@memberjunction/core';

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
   if (excludeSchemas.length === 0) {
      return '';
   }
   const list = excludeSchemas.map((s) => dialect.QuoteStringLiteral(s)).join(', ');
   return `AND e.${dialect.QuoteIdentifier('SchemaName')} NOT IN (${list})`;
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
 * to a newly created database index even if the DBA chose a different index name.
 */
export function ComputeIndexSignature(
   entityID: string,
   indexType: string,
   isUnique: boolean,
   filterDefinition: string | null,
   fields: ReadonlyArray<Pick<DesiredEntityIndexField, 'EntityFieldID' | 'Expression' | 'Sequence' | 'Role' | 'SortDirection'>>,
): string {
   const sorted = [...fields].sort((a, b) => a.Sequence - b.Sequence);
   const fieldParts = sorted.map((f) => {
      const target = f.EntityFieldID ? `col:${NormalizeUUID(f.EntityFieldID)}` : `expr:${normalizeExpr(f.Expression)}`;
      return `${f.Role}:${target}:${f.SortDirection}`;
   });
   return [
      NormalizeUUID(entityID),
      indexType.trim().toLowerCase(),
      isUnique ? '1' : '0',
      normalizeExpr(filterDefinition),
      fieldParts.join(','),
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

/**
 * Resolves raw {@link CatalogIndex} records against MJ `Entities` and `EntityFields`.
 * Emits desired index rows for EVERY non-virtual entity sharing `(SchemaName, BaseTable)` (Finding 286).
 * Indexes on non-entity tables or virtual entities are ignored. Output is deterministically sorted.
 */
export function ResolveDesiredEntityIndexes(
   catalogIndexes: readonly CatalogIndex[],
   entities: readonly IndexSyncEntityRef[],
   entityFields: readonly IndexSyncEntityFieldRef[],
): DesiredEntityIndex[] {
   const entitiesByTable = new Map<string, IndexSyncEntityRef[]>();
   for (const e of entities) {
      if (!e.VirtualEntity) {
         const key = tableKey(e.SchemaName, e.BaseTable);
         const list = entitiesByTable.get(key);
         if (list) {
            list.push(e);
         } else {
            entitiesByTable.set(key, [e]);
         }
      }
   }

   const fieldByEntityAndName = new Map<string, string>();
   for (const f of entityFields) {
      fieldByEntityAndName.set(`${NormalizeUUID(f.EntityID)}|${f.Name.trim().toLowerCase()}`, f.ID);
   }

   const resolved: DesiredEntityIndex[] = [];
   for (const ci of catalogIndexes) {
      const matchingEntities = entitiesByTable.get(tableKey(ci.SchemaName, ci.TableName));
      if (!matchingEntities || matchingEntities.length === 0) {
         continue;
      }
      for (const entity of matchingEntities) {
         const fields = resolveIndexFields(ci, entity.ID, fieldByEntityAndName);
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
            HasExpressions: ci.HasExpressions || fields.some((f) => f.EntityFieldID === null),
            Source: ClassifyCatalogIndexSource(ci.IndexName),
            Status: 'Active',
            Fields: fields,
         });
      }
   }

   return resolved.sort((a, b) => ordinalCompare(entityIndexKey(a.EntityID, a.Name), entityIndexKey(b.EntityID, b.Name)));
}

function resolveIndexFields(
   catalogIndex: CatalogIndex,
   entityID: string,
   fieldByEntityAndName: Map<string, string>,
): DesiredEntityIndexField[] {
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
         continue;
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
   return result;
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

/**
 * Computes inserts, updates (including `Proposed` → `Active` promotions), and deletes needed to
 * bring stored `EntityIndex` + `EntityIndexField` rows into sync with the database catalog.
 *
 * - `Proposed` and `Rejected` rows are NEVER deleted.
 * - System-generated PK/UQ constraints (`PK__...__<hex>`, `UQ__...__<hex>`) are matched by
 *   structure (entity, kind, columns in order, filter) so host-specific random names never trigger
 *   spurious churn across environments (Finding 261).
 */
export function DiffEntityIndexes(
   desired: readonly DesiredEntityIndex[],
   storedIndexes: readonly StoredEntityIndex[],
   storedFields: readonly StoredEntityIndexField[],
): EntityIndexSyncChanges {
   const fieldsByIndexId = new Map<string, StoredEntityIndexField[]>();
   for (const f of storedFields) {
      const k = NormalizeUUID(f.EntityIndexID);
      const list = fieldsByIndexId.get(k);
      if (list) {
         list.push(f);
      } else {
         fieldsByIndexId.set(k, [f]);
      }
   }

   const changes: EntityIndexSyncChanges = { Inserts: [], Updates: [], Deletes: [] };
   const storedByName = new Map<string, StoredEntityIndex>();
   const storedActiveConstraintByStructure = new Map<string, StoredEntityIndex>();
   const proposedBySignature = new Map<string, StoredEntityIndex>();
   const matchedStoredIds = new Set<string>();
   const deletedStoredIds = new Set<string>();

   const queueDelete = (s: StoredEntityIndex): void => {
      const normId = NormalizeUUID(s.ID);
      if (deletedStoredIds.has(normId)) {
         return;
      }
      deletedStoredIds.add(normId);
      const sFields = fieldsByIndexId.get(normId) ?? [];
      changes.Deletes.push({ ...s, Fields: sFields });
   };

   for (const s of storedIndexes) {
      const nameKey = entityIndexKey(s.EntityID, s.Name);
      if (storedByName.has(nameKey)) {
         if (s.Status === 'Active') {
            queueDelete(s);
         }
         continue;
      }
      storedByName.set(nameKey, s);
      const sFields = fieldsByIndexId.get(NormalizeUUID(s.ID)) ?? [];
      if (s.Status === 'Active' && (s.IsPrimaryKey || s.IsUnique)) {
         const structSig = ComputeStructuralIndexSignature(
            s.EntityID,
            s.IndexType,
            s.IsPrimaryKey,
            s.IsUnique,
            s.FilterDefinition,
            sFields,
         );
         if (!storedActiveConstraintByStructure.has(structSig)) {
            storedActiveConstraintByStructure.set(structSig, s);
         }
      }
      if (s.Status === 'Proposed') {
         const sig = ComputeIndexSignature(
            s.EntityID,
            s.IndexType,
            s.IsUnique,
            s.FilterDefinition,
            sFields,
         );
         if (!proposedBySignature.has(sig)) {
            proposedBySignature.set(sig, s);
         }
      }
   }

   for (const d of desired) {
      const match = findStoredMatch(
         d,
         storedByName,
         storedActiveConstraintByStructure,
         proposedBySignature,
         matchedStoredIds,
      );
      if (!match) {
         changes.Inserts.push(d);
         continue;
      }

      matchedStoredIds.add(NormalizeUUID(match.ID));
      const promoted = match.Status === 'Proposed';
      const effectiveSource: EntityIndexSource =
         d.Source === 'CodeGen'
            ? 'CodeGen'
            : (promoted && match.Source === 'DBAutoDoc' ? 'DBAutoDoc' : d.Source);
      const preserveSystemName = IsSystemGeneratedIndexName(d.Name) && IsSystemGeneratedIndexName(match.Name);
      const effectiveDesired: DesiredEntityIndex = {
         ...d,
         EntityID: match.EntityID,
         Name: preserveSystemName ? match.Name : d.Name,
         Source: effectiveSource,
         Status: 'Active',
      };
      const existingFields = fieldsByIndexId.get(NormalizeUUID(match.ID)) ?? [];
      const hdrChanged = !headerEqual(effectiveDesired, match);
      const fldChanged = !fieldsEqual(effectiveDesired.Fields, existingFields);

      if (hdrChanged || fldChanged) {
         changes.Updates.push({
            ID: match.ID,
            PreviousName: match.Name,
            PreviousFields: existingFields,
            Desired: effectiveDesired,
            HeaderChanged: hdrChanged,
            FieldsChanged: fldChanged,
            PromotedFromProposed: promoted,
         });
      }
   }

   // Delete ONLY Active rows that no longer exist in the database; preserve Proposed and Rejected.
   for (const s of storedIndexes) {
      if (s.Status === 'Active' && !matchedStoredIds.has(NormalizeUUID(s.ID))) {
         queueDelete(s);
      }
   }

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

function stringLiteral(dialect: SQLDialect, value: string | null): string {
   return value === null ? 'NULL' : `${dialect.StringLiteralPrefix(value)}${dialect.QuoteStringLiteral(value)}`;
}

/**
 * Builds a structural WHERE predicate matching an existing system-named `EntityIndex` row
 * (`PK__...__<hex>` / `UQ__...__<hex>`) on any host without emitting either its build-machine
 * `ID` or its random host-specific name (Finding 282).
 */
function buildSystemNamedStoredWhereClause(
   dialect: SQLDialect,
   fieldTable: string,
   alias: string,
   entityID: string,
   isPrimaryKey: boolean,
   isUnique: boolean,
   indexName: string,
   fields?: ReadonlyArray<Pick<DesiredEntityIndexField, 'EntityFieldID' | 'Expression' | 'Sequence' | 'Role'>>,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const prefix = indexName.trim().toUpperCase().startsWith('PK__') || isPrimaryKey ? 'PK' : 'UQ';
   const predicates: string[] = [
      `${alias}.${q('EntityID')} = ${dialect.QuoteStringLiteral(entityID)}`,
      `${alias}.${q('IsPrimaryKey')} = ${dialect.BooleanLiteral(isPrimaryKey)}`,
      `${alias}.${q('IsUnique')} = ${dialect.BooleanLiteral(isUnique)}`,
      `${alias}.${q('Status')} = ${dialect.QuoteStringLiteral('Active')}`,
      `UPPER(${alias}.${q('Name')}) LIKE '${prefix}!_!_%!_!_%' ESCAPE '!'`,
   ];

   if (fields !== undefined) {
      const sorted = [...fields].sort((a, b) => a.Sequence - b.Sequence);
      predicates.push(
         `(SELECT COUNT(*) FROM ${fieldTable} eifCnt WHERE eifCnt.${q('EntityIndexID')} = ${alias}.${q('ID')}) = ${sorted.length}`,
      );
      sorted.forEach((f, idx) => {
         const targetClause =
            f.EntityFieldID !== null
               ? `eif${idx}.${q('EntityFieldID')} = ${dialect.QuoteStringLiteral(f.EntityFieldID)}`
               : `eif${idx}.${q('EntityFieldID')} IS NULL AND eif${idx}.${q('Expression')} = ${stringLiteral(dialect, f.Expression)}`;
         predicates.push(
            `EXISTS (SELECT 1 FROM ${fieldTable} eif${idx} WHERE eif${idx}.${q('EntityIndexID')} = ${alias}.${q('ID')} ` +
            `AND eif${idx}.${q('Sequence')} = ${f.Sequence} ` +
            `AND eif${idx}.${q('Role')} = ${dialect.QuoteStringLiteral(f.Role)} ` +
            `AND ${targetClause})`,
         );
      });
   }

   return predicates.join(' AND ');
}

interface SystemNamedCatalogParts {
   SelectPrefix: string;
   NameExpr: string;
   FromWhereClause: string;
   OrderLimitClause: string;
}

/**
 * Builds the shared host-catalog query fragments for resolving a system-generated PK/UQ
 * constraint by table + constraint kind (`is_primary_key`, `is_unique`, `is_unique_constraint`) +
 * exact ordered key columns with deterministic ordering (Findings 261, 288).
 */
function buildSystemNamedCatalogParts(dialect: SQLDialect, ins: DesiredEntityIndex): SystemNamedCatalogParts {
   const schemaLit = stringLiteral(dialect, ins.SchemaName ?? '');
   const tableLit = stringLiteral(dialect, ins.BaseTable ?? '');
   const keyFields = ins.Fields.filter((f) => f.Role === 'Key' && f.ColumnName);

   if (dialect.PlatformKey === 'postgresql') {
      const colPredicates = keyFields
         .map(
            (f, idx) =>
               `EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = ix.indkey[${idx}] AND LOWER(a.attname::text) = LOWER(${stringLiteral(dialect, f.ColumnName!)}))`,
         )
         .join(' AND ');
      return {
         SelectPrefix: 'SELECT',
         NameExpr: 'i.relname',
         FromWhereClause:
            `FROM pg_index ix ` +
            `INNER JOIN pg_class i ON i.oid = ix.indexrelid ` +
            `INNER JOIN pg_class t ON t.oid = ix.indrelid ` +
            `INNER JOIN pg_namespace n ON n.oid = t.relnamespace ` +
            `WHERE LOWER(n.nspname) = LOWER(${schemaLit}) AND LOWER(t.relname) = LOWER(${tableLit}) ` +
            `AND ix.indisvalid AND ix.indisready ` +
            `AND ix.indisprimary = ${dialect.BooleanLiteral(ins.IsPrimaryKey)} ` +
            `AND ix.indisunique = ${dialect.BooleanLiteral(ins.IsUnique)} ` +
            `AND ix.indnkeyatts = ${keyFields.length}` +
            (colPredicates ? ` AND ${colPredicates}` : ''),
         OrderLimitClause: 'ORDER BY ix.indexrelid LIMIT 1',
      };
   }

   const isUniqueConstraint = ins.IsUnique && !ins.IsPrimaryKey;
   const colPredicates = keyFields
      .map(
         (f, idx) =>
            `EXISTS (SELECT 1 FROM sys.index_columns ic INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 AND ic.key_ordinal = ${idx + 1} AND c.name = ${stringLiteral(dialect, f.ColumnName!)})`,
      )
      .join(' AND ');
   return {
      SelectPrefix: 'SELECT TOP (1)',
      NameExpr: 'i.name',
      FromWhereClause:
         `FROM sys.indexes i ` +
         `INNER JOIN sys.tables t ON t.object_id = i.object_id ` +
         `INNER JOIN sys.schemas s ON s.schema_id = t.schema_id ` +
         `WHERE s.name = ${schemaLit} AND t.name = ${tableLit} ` +
         `AND i.type > 0 AND i.is_disabled = 0 AND i.is_hypothetical = 0 ` +
         `AND i.is_primary_key = ${dialect.BooleanLiteral(ins.IsPrimaryKey)} ` +
         `AND i.is_unique = ${dialect.BooleanLiteral(ins.IsUnique)} ` +
         `AND i.is_unique_constraint = ${dialect.BooleanLiteral(isUniqueConstraint)} ` +
         `AND (SELECT COUNT(*) FROM sys.index_columns icCount WHERE icCount.object_id = i.object_id AND icCount.index_id = i.index_id AND icCount.is_included_column = 0) = ${keyFields.length}` +
         (colPredicates ? ` AND ${colPredicates}` : ''),
      OrderLimitClause: 'ORDER BY i.index_id',
   };
}

/** Emits a parent-resolved, idempotent `INSERT INTO EntityIndexField` guarded by `(EntityIndexID, Sequence)`. */
function buildGuardedFieldInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   parentWhereClause: string,
   field: DesiredEntityIndexField,
   newId: () => string,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return (
      `INSERT INTO ${fieldTable} ` +
      `(${q('ID')}, ${q('EntityIndexID')}, ${q('EntityFieldID')}, ${q('Expression')}, ${q('Sequence')}, ${q('Role')}, ${q('SortDirection')}) ` +
      `SELECT ${dialect.QuoteStringLiteral(newId())}, ei.${q('ID')}, ` +
      `${field.EntityFieldID === null ? 'NULL' : dialect.QuoteStringLiteral(field.EntityFieldID)}, ` +
      `${stringLiteral(dialect, field.Expression)}, ${field.Sequence}, ` +
      `${dialect.QuoteStringLiteral(field.Role)}, ${dialect.QuoteStringLiteral(field.SortDirection)} ` +
      `FROM ${indexTable} ei ` +
      `WHERE ${parentWhereClause} ` +
      `AND NOT EXISTS (SELECT 1 FROM ${fieldTable} existingField WHERE existingField.${q('EntityIndexID')} = ei.${q('ID')} AND existingField.${q('Sequence')} = ${field.Sequence})`
   );
}

function buildNamedFieldInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   entityID: string,
   indexName: string,
   field: DesiredEntityIndexField,
   newId: () => string,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const parentWhere = `ei.${q('EntityID')} = ${dialect.QuoteStringLiteral(entityID)} AND ei.${q('Name')} = ${stringLiteral(dialect, indexName)}`;
   return buildGuardedFieldInsertSQL(dialect, indexTable, fieldTable, parentWhere, field, newId);
}

function buildSystemNamedFieldInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   idx: DesiredEntityIndex,
   field: DesiredEntityIndexField,
   newId: () => string,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   let parentWhere: string;
   if (idx.SchemaName && idx.BaseTable) {
      const cat = buildSystemNamedCatalogParts(dialect, idx);
      const nameSubquery = `${cat.SelectPrefix} ${cat.NameExpr} ${cat.FromWhereClause} ${cat.OrderLimitClause}`;
      parentWhere = `ei.${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} AND ei.${q('Name')} = (${nameSubquery})`;
   } else {
      parentWhere = buildSystemNamedStoredWhereClause(dialect, fieldTable, 'ei', idx.EntityID, idx.IsPrimaryKey, idx.IsUnique, idx.Name);
   }
   return buildGuardedFieldInsertSQL(dialect, indexTable, fieldTable, parentWhere, field, newId);
}

/**
 * Emits a host-catalog-resolved `INSERT INTO EntityIndex (...) SELECT ...` for an index whose
 * database name was system-generated (`PK__...__<hex>` / `UQ__...__<hex>`), so the literal random
 * suffix from the build machine NEVER appears in a CodeGen run log and every host resolves its own
 * constraint name at apply time (Findings 261, 288).
 */
function buildSystemNamedIndexInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   indexID: string,
   ins: DesiredEntityIndex,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const cat = buildSystemNamedCatalogParts(dialect, ins);
   return (
      `INSERT INTO ${indexTable} ` +
      `(${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('IndexType')}, ${q('NativeType')}, ` +
      `${q('IsUnique')}, ${q('IsPrimaryKey')}, ${q('IsClustered')}, ${q('FilterDefinition')}, ` +
      `${q('HasExpressions')}, ${q('Source')}, ${q('Status')}) ` +
      `${cat.SelectPrefix} ${dialect.QuoteStringLiteral(indexID)}, ${dialect.QuoteStringLiteral(ins.EntityID)}, ` +
      `${cat.NameExpr}, ${dialect.QuoteStringLiteral(ins.IndexType)}, ${stringLiteral(dialect, ins.NativeType)}, ` +
      `${dialect.BooleanLiteral(ins.IsUnique)}, ${dialect.BooleanLiteral(ins.IsPrimaryKey)}, ` +
      `${dialect.BooleanLiteral(ins.IsClustered)}, ${stringLiteral(dialect, ins.FilterDefinition)}, ` +
      `${dialect.BooleanLiteral(ins.HasExpressions)}, ${dialect.QuoteStringLiteral(ins.Source)}, ` +
      `${dialect.QuoteStringLiteral(ins.Status)} ` +
      `${cat.FromWhereClause} ` +
      `AND NOT EXISTS (SELECT 1 FROM ${indexTable} existing WHERE existing.${q('EntityID')} = ${dialect.QuoteStringLiteral(ins.EntityID)} AND existing.${q('Name')} = ${cat.NameExpr}) ` +
      `${cat.OrderLimitClause}`
   );
}

/**
 * Emits dialect-aware SQL statements to apply {@link EntityIndexSyncChanges} in safe order:
 * deletes first (cascading to `EntityIndexField`), then updates, then inserts.
 *
 * Host-portability guarantees (Findings 261, 282, 283, 288):
 * - NEVER addresses existing rows by build-machine `EntityIndex.ID`; named rows are addressed by
 *   `(EntityID, Name)` and system-named rows (`PK__...__<hex>`, `UQ__...__<hex>`) by structure /
 *   host-catalog lookup.
 * - System-generated PK/UQ names are NEVER emitted as string literals.
 * - Every `EntityIndex` and `EntityIndexField` INSERT is guarded with `NOT EXISTS` so re-runs and
 *   Open App upgrades apply idempotently across hosts whose seeded IDs differ from the build DB.
 */
export function BuildEntityIndexSyncSQL(
   dialect: SQLDialect,
   mjCoreSchema: string,
   changes: EntityIndexSyncChanges,
   newId: () => string,
): string[] {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const indexTable = dialect.QuoteSchema(mjCoreSchema, 'EntityIndex');
   const fieldTable = dialect.QuoteSchema(mjCoreSchema, 'EntityIndexField');
   const statements: string[] = [];

   for (const d of changes.Deletes) {
      if (IsSystemGeneratedIndexName(d.Name)) {
         const structWhere = buildSystemNamedStoredWhereClause(
            dialect,
            fieldTable,
            'ei',
            d.EntityID,
            d.IsPrimaryKey,
            d.IsUnique,
            d.Name,
            d.Fields,
         );
         statements.push(
            `DELETE FROM ${indexTable} WHERE ${q('ID')} IN (SELECT ei.${q('ID')} FROM ${indexTable} ei WHERE ${structWhere})`,
         );
      } else {
         statements.push(
            `DELETE FROM ${indexTable} WHERE ${q('EntityID')} = ${dialect.QuoteStringLiteral(d.EntityID)} AND ${q('Name')} = ${stringLiteral(dialect, d.Name)}`,
         );
      }
   }

   for (const u of changes.Updates) {
      const idx = u.Desired;
      const previousName = u.PreviousName ?? idx.Name;
      const previousIsSystemNamed = IsSystemGeneratedIndexName(previousName);
      const desiredIsSystemNamed = IsSystemGeneratedIndexName(idx.Name);

      if (u.HeaderChanged) {
         const setClauses: string[] = [];
         if (!desiredIsSystemNamed) {
            setClauses.push(`${q('Name')} = ${stringLiteral(dialect, idx.Name)}`);
         }
         setClauses.push(
            `${q('IndexType')} = ${dialect.QuoteStringLiteral(idx.IndexType)}`,
            `${q('NativeType')} = ${stringLiteral(dialect, idx.NativeType)}`,
            `${q('IsUnique')} = ${dialect.BooleanLiteral(idx.IsUnique)}`,
            `${q('IsPrimaryKey')} = ${dialect.BooleanLiteral(idx.IsPrimaryKey)}`,
            `${q('IsClustered')} = ${dialect.BooleanLiteral(idx.IsClustered)}`,
            `${q('FilterDefinition')} = ${stringLiteral(dialect, idx.FilterDefinition)}`,
            `${q('HasExpressions')} = ${dialect.BooleanLiteral(idx.HasExpressions)}`,
            `${q('Source')} = ${dialect.QuoteStringLiteral(idx.Source)}`,
            `${q('Status')} = ${dialect.QuoteStringLiteral(idx.Status)}`,
         );

         const renameGuard =
            !desiredIsSystemNamed && previousName !== idx.Name
               ? ` AND NOT EXISTS (SELECT 1 FROM ${indexTable} existing WHERE existing.${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} AND existing.${q('Name')} = ${stringLiteral(dialect, idx.Name)})`
               : '';

         if (previousIsSystemNamed) {
            const structWhere = buildSystemNamedStoredWhereClause(
               dialect,
               fieldTable,
               'ei',
               idx.EntityID,
               idx.IsPrimaryKey,
               idx.IsUnique,
               previousName,
               u.PreviousFields ?? idx.Fields,
            );
            statements.push(
               `UPDATE ${indexTable} SET ${setClauses.join(', ')} WHERE ${q('ID')} IN (SELECT ei.${q('ID')} FROM ${indexTable} ei WHERE ${structWhere})${renameGuard}`,
            );
         } else {
            statements.push(
               `UPDATE ${indexTable} SET ${setClauses.join(', ')} ` +
               `WHERE ${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} ` +
               `AND ${q('Name')} = ${stringLiteral(dialect, previousName)}${renameGuard}`,
            );
         }
      }

      if (u.FieldsChanged) {
         const postHeaderIsSystemNamed = u.HeaderChanged ? desiredIsSystemNamed : previousIsSystemNamed;
         if (postHeaderIsSystemNamed) {
            const structWhere = buildSystemNamedStoredWhereClause(
               dialect,
               fieldTable,
               'ei',
               idx.EntityID,
               idx.IsPrimaryKey,
               idx.IsUnique,
               previousName,
               u.PreviousFields ?? idx.Fields,
            );
            statements.push(
               `DELETE FROM ${fieldTable} WHERE ${q('EntityIndexID')} IN (SELECT ei.${q('ID')} FROM ${indexTable} ei WHERE ${structWhere})`,
            );
            for (const f of idx.Fields) {
               statements.push(buildSystemNamedFieldInsertSQL(dialect, indexTable, fieldTable, idx, f, newId));
            }
         } else {
            const postHeaderName = u.HeaderChanged ? idx.Name : previousName;
            statements.push(
               `DELETE FROM ${fieldTable} WHERE ${q('EntityIndexID')} IN (` +
               `SELECT ei.${q('ID')} FROM ${indexTable} ei ` +
               `WHERE ei.${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} ` +
               `AND ei.${q('Name')} = ${stringLiteral(dialect, postHeaderName)})`,
            );
            for (const f of idx.Fields) {
               statements.push(buildNamedFieldInsertSQL(dialect, indexTable, fieldTable, idx.EntityID, postHeaderName, f, newId));
            }
         }
      }
   }

   for (const ins of changes.Inserts) {
      const indexID = newId();
      if (IsSystemGeneratedIndexName(ins.Name) && ins.SchemaName && ins.BaseTable) {
         statements.push(buildSystemNamedIndexInsertSQL(dialect, indexTable, indexID, ins));
         for (const f of ins.Fields) {
            statements.push(buildSystemNamedFieldInsertSQL(dialect, indexTable, fieldTable, ins, f, newId));
         }
         continue;
      }
      statements.push(
         `INSERT INTO ${indexTable} ` +
         `(${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('IndexType')}, ${q('NativeType')}, ` +
         `${q('IsUnique')}, ${q('IsPrimaryKey')}, ${q('IsClustered')}, ${q('FilterDefinition')}, ` +
         `${q('HasExpressions')}, ${q('Source')}, ${q('Status')}) ` +
         `SELECT ${dialect.QuoteStringLiteral(indexID)}, ${dialect.QuoteStringLiteral(ins.EntityID)}, ` +
         `${stringLiteral(dialect, ins.Name)}, ${dialect.QuoteStringLiteral(ins.IndexType)}, ` +
         `${stringLiteral(dialect, ins.NativeType)}, ${dialect.BooleanLiteral(ins.IsUnique)}, ` +
         `${dialect.BooleanLiteral(ins.IsPrimaryKey)}, ${dialect.BooleanLiteral(ins.IsClustered)}, ` +
         `${stringLiteral(dialect, ins.FilterDefinition)}, ${dialect.BooleanLiteral(ins.HasExpressions)}, ` +
         `${dialect.QuoteStringLiteral(ins.Source)}, ${dialect.QuoteStringLiteral(ins.Status)} ` +
         `WHERE NOT EXISTS (SELECT 1 FROM ${indexTable} existing WHERE existing.${q('EntityID')} = ${dialect.QuoteStringLiteral(ins.EntityID)} AND existing.${q('Name')} = ${stringLiteral(dialect, ins.Name)})`,
      );
      for (const f of ins.Fields) {
         statements.push(buildNamedFieldInsertSQL(dialect, indexTable, fieldTable, ins.EntityID, ins.Name, f, newId));
      }
   }

   return statements;
}
