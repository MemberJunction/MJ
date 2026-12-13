/**
 * Dialect-aware SQL statement builders for `EntityIndex` / `EntityIndexField` synchronization (#6801).
 *
 * Extracted from `entity-index-sync.ts` to keep both modules concise and maintainable.
 * Every statement obeys host-portability guarantees (Findings 261, 282, 283, 288, 301, 302, 303):
 * - Never addresses existing rows by build-machine `EntityIndex.ID`.
 * - Never emits system-generated PK/UQ names (`PK__...__<hex>`, `UQ__...__<hex>`) as string literals.
 * - Guards every `INSERT` with `NOT EXISTS` and every named `DELETE` with `Status = 'Active'`.
 */

import type { SQLDialect } from '@memberjunction/sql-dialect';
import type { DesiredEntityIndex, DesiredEntityIndexField } from './entity-index-sync';

/** Formats a nullable string as a dialect-quoted SQL literal or `NULL`. */
export function FormatSQLStringLiteral(dialect: SQLDialect, value: string | null): string {
   return value === null ? 'NULL' : `${dialect.StringLiteralPrefix(value)}${dialect.QuoteStringLiteral(value)}`;
}

/**
 * Formats a `Status` predicate scoping mutations to rows owned by CodeGen sync (`Active`, plus
 * `Proposed` only when explicitly promoting a proposal — Findings 302, 324).
 */
export function BuildStatusPredicate(
   dialect: SQLDialect,
   alias: string | undefined,
   allowedStatuses: readonly ('Active' | 'Proposed')[],
): string {
   const col = `${alias ? `${alias}.` : ''}${dialect.QuoteIdentifier('Status')}`;
   if (allowedStatuses.length === 1) {
      return `${col} = ${dialect.QuoteStringLiteral(allowedStatuses[0])}`;
   }
   const list = allowedStatuses.map((s) => dialect.QuoteStringLiteral(s)).join(', ');
   return `${col} IN (${list})`;
}

/**
 * Compares a metadata `Name` column against a catalog name expression (`sys.indexes.name` /
 * `pg_class.relname`), applying `COLLATE DATABASE_DEFAULT` on SQL Server to avoid cross-collation
 * errors on hosts whose database collation differs from the table column's collation (Finding 326).
 */
function catalogNameEquality(dialect: SQLDialect, columnExpr: string, catalogExpr: string): string {
   return dialect.PlatformKey === 'sqlserver'
      ? `${columnExpr} COLLATE DATABASE_DEFAULT = ${catalogExpr}`
      : `${columnExpr} = ${catalogExpr}`;
}

/**
 * Builds a structural WHERE predicate matching an existing system-named `EntityIndex` row
 * (`PK__...__<hex>` / `UQ__...__<hex>`) on any host without emitting either its build-machine
 * `ID` or its random host-specific name (Finding 282).
 */
export function BuildSystemNamedStoredWhereClause(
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
               : `eif${idx}.${q('EntityFieldID')} IS NULL AND eif${idx}.${q('Expression')} = ${FormatSQLStringLiteral(dialect, f.Expression)}`;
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

/** Shared SQL fragments for resolving a host's system-named constraint from its catalog. */
export interface SystemNamedCatalogParts {
   SelectPrefix: string;
   NameExpr: string;
   CatalogNameColumn: string;
   FromWhereClause: string;
   OrderLimitClause: string;
}

/**
 * Builds the shared host-catalog query fragments for resolving a system-generated PK/UQ
 * constraint by table + constraint kind (`is_primary_key`, `is_unique`, `is_unique_constraint`) +
 * exact ordered key columns with deterministic ordering (Findings 261, 288).
 */
export function BuildSystemNamedCatalogParts(dialect: SQLDialect, ins: DesiredEntityIndex): SystemNamedCatalogParts {
   const schemaLit = FormatSQLStringLiteral(dialect, ins.SchemaName ?? '');
   const tableLit = FormatSQLStringLiteral(dialect, ins.BaseTable ?? '');
   const keyFields = ins.Fields.filter((f) => f.Role === 'Key' && f.ColumnName);

   if (dialect.PlatformKey === 'postgresql') {
      const colPredicates = keyFields
         .map(
            (f, idx) =>
               `EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum = ix.indkey[${idx}] AND LOWER(a.attname::text) = LOWER(${FormatSQLStringLiteral(dialect, f.ColumnName!)}))`,
         )
         .join(' AND ');
      return {
         SelectPrefix: 'SELECT',
         NameExpr: 'i.relname',
         CatalogNameColumn: 'relname',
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
            `EXISTS (SELECT 1 FROM sys.index_columns ic INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 AND ic.key_ordinal = ${idx + 1} AND c.name = ${FormatSQLStringLiteral(dialect, f.ColumnName!)})`,
      )
      .join(' AND ');
   return {
      SelectPrefix: 'SELECT TOP (1)',
      NameExpr: 'i.name',
      CatalogNameColumn: 'name',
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

/**
 * Resolves the parent `EntityIndex` row for a system-named index using the host catalog when
 * table metadata is available, falling back to structural stored matching otherwise.
 */
export function BuildSystemNamedParentWhereClause(
   dialect: SQLDialect,
   fieldTable: string,
   alias: string,
   idx: DesiredEntityIndex,
   previousFields?: ReadonlyArray<Pick<DesiredEntityIndexField, 'EntityFieldID' | 'Expression' | 'Sequence' | 'Role'>>,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   if (idx.SchemaName && idx.BaseTable) {
      const cat = BuildSystemNamedCatalogParts(dialect, idx);
      const nameSubquery = `${cat.SelectPrefix} ${cat.NameExpr} ${cat.FromWhereClause} ${cat.OrderLimitClause}`;
      return (
         `${alias}.${q('EntityID')} = ${dialect.QuoteStringLiteral(idx.EntityID)} ` +
         `AND ${catalogNameEquality(dialect, `${alias}.${q('Name')}`, `(${nameSubquery})`)} ` +
         `AND ${BuildStatusPredicate(dialect, alias, ['Active'])}`
      );
   }
   return BuildSystemNamedStoredWhereClause(
      dialect,
      fieldTable,
      alias,
      idx.EntityID,
      idx.IsPrimaryKey,
      idx.IsUnique,
      idx.Name,
      previousFields,
   );
}

/**
 * Emits a named `DELETE FROM EntityIndex` scoped strictly to `Status = 'Active'` so a host's
 * `Proposed` or `Rejected` row sharing the same name is never deleted (Finding 302).
 */
export function BuildNamedIndexDeleteSQL(
   dialect: SQLDialect,
   indexTable: string,
   entityID: string,
   indexName: string,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return (
      `DELETE FROM ${indexTable} ` +
      `WHERE ${q('EntityID')} = ${dialect.QuoteStringLiteral(entityID)} ` +
      `AND ${q('Name')} = ${FormatSQLStringLiteral(dialect, indexName)} ` +
      `AND ${q('Status')} = ${dialect.QuoteStringLiteral('Active')}`
   );
}

/**
 * Emits a catalog-joined `UPDATE` when a row previously stored under a literal name is matched to
 * a system-generated index in the catalog (`PK__...__<hex>` / `UQ__...__<hex>`). Updates `Name`
 * directly from the host's own catalog (`cat.name` on SQL Server, `cat.relname` on PostgreSQL),
 * guarded by structural catalog match, owned `Status`, and a `NOT EXISTS` collision check (Findings 303, 324, 326).
 */
export function BuildSystemNamedCatalogUpdateSQL(
   dialect: SQLDialect,
   indexTable: string,
   previousName: string,
   idx: DesiredEntityIndex,
   headerAttrClauses: readonly string[],
   allowedStatuses: readonly ('Active' | 'Proposed')[] = ['Active'],
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const cat = BuildSystemNamedCatalogParts(dialect, idx);
   const catSubquery = `${cat.SelectPrefix} ${cat.NameExpr} ${cat.FromWhereClause} ${cat.OrderLimitClause}`;
   const catNameRef = `cat.${cat.CatalogNameColumn}`;
   const setClause = [`${q('Name')} = ${catNameRef}`, ...headerAttrClauses].join(', ');
   const entityLit = dialect.QuoteStringLiteral(idx.EntityID);
   const prevNameLit = FormatSQLStringLiteral(dialect, previousName);
   const statusGuard = `AND ${BuildStatusPredicate(dialect, 'ei', allowedStatuses)}`;
   const collisionGuard =
      `AND NOT EXISTS (SELECT 1 FROM ${indexTable} existing ` +
      `WHERE existing.${q('EntityID')} = ${entityLit} ` +
      `AND ${catalogNameEquality(dialect, `existing.${q('Name')}`, catNameRef)} ` +
      `AND existing.${q('ID')} <> ei.${q('ID')})`;

   if (dialect.PlatformKey === 'postgresql') {
      return (
         `UPDATE ${indexTable} ei SET ${setClause} ` +
         `FROM (${catSubquery}) cat ` +
         `WHERE ei.${q('EntityID')} = ${entityLit} AND ei.${q('Name')} = ${prevNameLit} ${statusGuard} ${collisionGuard}`
      );
   }

   return (
      `UPDATE ei SET ${setClause} ` +
      `FROM ${indexTable} ei INNER JOIN (${catSubquery}) cat ON 1 = 1 ` +
      `WHERE ei.${q('EntityID')} = ${entityLit} AND ei.${q('Name')} = ${prevNameLit} ${statusGuard} ${collisionGuard}`
   );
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
      `${FormatSQLStringLiteral(dialect, field.Expression)}, ${field.Sequence}, ` +
      `${dialect.QuoteStringLiteral(field.Role)}, ${dialect.QuoteStringLiteral(field.SortDirection)} ` +
      `FROM ${indexTable} ei ` +
      `WHERE ${parentWhereClause} ` +
      `AND NOT EXISTS (SELECT 1 FROM ${fieldTable} existingField WHERE existingField.${q('EntityIndexID')} = ei.${q('ID')} AND existingField.${q('Sequence')} = ${field.Sequence})`
   );
}

/**
 * Emits a guarded `INSERT INTO EntityIndexField` resolving the parent row by `(EntityID, Name)`.
 * The parent must carry `parentStatus`: `Active` for catalog indexes, `Proposed` when the parent row
 * was just inserted as a proposal. A host's `Rejected` row of the same name never matches either.
 */
export function BuildNamedFieldInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   entityID: string,
   indexName: string,
   field: DesiredEntityIndexField,
   newId: () => string,
   parentStatus: 'Active' | 'Proposed' = 'Active',
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const parentWhere =
      `ei.${q('EntityID')} = ${dialect.QuoteStringLiteral(entityID)} ` +
      `AND ei.${q('Name')} = ${FormatSQLStringLiteral(dialect, indexName)} ` +
      `AND ${BuildStatusPredicate(dialect, 'ei', [parentStatus])}`;
   return buildGuardedFieldInsertSQL(dialect, indexTable, fieldTable, parentWhere, field, newId);
}

/** Emits a guarded `INSERT INTO EntityIndexField` resolving a system-named parent row via host catalog or structure. */
export function BuildSystemNamedFieldInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   fieldTable: string,
   idx: DesiredEntityIndex,
   field: DesiredEntityIndexField,
   newId: () => string,
): string {
   const parentWhere = BuildSystemNamedParentWhereClause(dialect, fieldTable, 'ei', idx);
   return buildGuardedFieldInsertSQL(dialect, indexTable, fieldTable, parentWhere, field, newId);
}

/** Emits a `NOT EXISTS`-guarded `INSERT INTO EntityIndex` for a deterministic named index. */
export function BuildGuardedNamedIndexInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   indexID: string,
   ins: DesiredEntityIndex,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   return (
      `INSERT INTO ${indexTable} ` +
      `(${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('IndexType')}, ${q('NativeType')}, ` +
      `${q('IsUnique')}, ${q('IsPrimaryKey')}, ${q('IsClustered')}, ${q('FilterDefinition')}, ` +
      `${q('HasExpressions')}, ${q('Source')}, ${q('Status')}, ${q('Description')}) ` +
      `SELECT ${dialect.QuoteStringLiteral(indexID)}, ${dialect.QuoteStringLiteral(ins.EntityID)}, ` +
      `${FormatSQLStringLiteral(dialect, ins.Name)}, ${dialect.QuoteStringLiteral(ins.IndexType)}, ` +
      `${FormatSQLStringLiteral(dialect, ins.NativeType)}, ${dialect.BooleanLiteral(ins.IsUnique)}, ` +
      `${dialect.BooleanLiteral(ins.IsPrimaryKey)}, ${dialect.BooleanLiteral(ins.IsClustered)}, ` +
      `${FormatSQLStringLiteral(dialect, ins.FilterDefinition)}, ${dialect.BooleanLiteral(ins.HasExpressions)}, ` +
      `${dialect.QuoteStringLiteral(ins.Source)}, ${dialect.QuoteStringLiteral(ins.Status)}, ` +
      `${FormatSQLStringLiteral(dialect, ins.Description ?? null)} ` +
      `WHERE NOT EXISTS (SELECT 1 FROM ${indexTable} existing WHERE existing.${q('EntityID')} = ${dialect.QuoteStringLiteral(ins.EntityID)} AND existing.${q('Name')} = ${FormatSQLStringLiteral(dialect, ins.Name)})`
   );
}

/**
 * Emits a host-catalog-resolved `INSERT INTO EntityIndex (...) SELECT ...` for an index whose
 * database name was system-generated (`PK__...__<hex>` / `UQ__...__<hex>`), so the literal random
 * suffix from the build machine NEVER appears in a CodeGen run log and every host resolves its own
 * constraint name at apply time (Findings 261, 288, 325, 326).
 */
export function BuildSystemNamedIndexInsertSQL(
   dialect: SQLDialect,
   indexTable: string,
   indexID: string,
   ins: DesiredEntityIndex,
): string {
   const q = (name: string) => dialect.QuoteIdentifier(name);
   const cat = BuildSystemNamedCatalogParts(dialect, ins);
   return (
      `INSERT INTO ${indexTable} ` +
      `(${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('IndexType')}, ${q('NativeType')}, ` +
      `${q('IsUnique')}, ${q('IsPrimaryKey')}, ${q('IsClustered')}, ${q('FilterDefinition')}, ` +
      `${q('HasExpressions')}, ${q('Source')}, ${q('Status')}, ${q('Description')}) ` +
      `${cat.SelectPrefix} ${dialect.QuoteStringLiteral(indexID)}, ${dialect.QuoteStringLiteral(ins.EntityID)}, ` +
      `${cat.NameExpr}, ${dialect.QuoteStringLiteral(ins.IndexType)}, ${FormatSQLStringLiteral(dialect, ins.NativeType)}, ` +
      `${dialect.BooleanLiteral(ins.IsUnique)}, ${dialect.BooleanLiteral(ins.IsPrimaryKey)}, ` +
      `${dialect.BooleanLiteral(ins.IsClustered)}, ${FormatSQLStringLiteral(dialect, ins.FilterDefinition)}, ` +
      `${dialect.BooleanLiteral(ins.HasExpressions)}, ${dialect.QuoteStringLiteral(ins.Source)}, ` +
      `${dialect.QuoteStringLiteral(ins.Status)}, ${FormatSQLStringLiteral(dialect, ins.Description ?? null)} ` +
      `${cat.FromWhereClause} ` +
      `AND NOT EXISTS (SELECT 1 FROM ${indexTable} existing WHERE existing.${q('EntityID')} = ${dialect.QuoteStringLiteral(ins.EntityID)} AND ${catalogNameEquality(dialect, `existing.${q('Name')}`, cat.NameExpr)}) ` +
      `${cat.OrderLimitClause}`
   );
}
