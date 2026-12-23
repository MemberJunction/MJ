/**
 * @fileoverview Direct SQL insert support for creating new `MJ: Entity Fields` rows (#4769).
 *
 * The generated `spCreateEntityField` procedure omits every schema-reflected column
 * (`EntityID`, `Sequence`, `Name`, `Type`, `Length`, `Precision`, `Scale`, `AllowsNull`,
 * `DefaultValue`, `AutoIncrement`, `IsVirtual`) because those columns have `AllowUpdateAPI = false`.
 * Because `EntityField.EntityID`, `EntityField.Name`, and `EntityField.Type` are `NOT NULL` with no
 * default, calling `BaseEntity.Save()` on a brand-new `MJ: Entity Fields` record fails at the
 * database on both SQL Server and PostgreSQL.
 *
 * This helper inserts the row with its primary key and schema/DB-reflected columns using a
 * parameterized SQL statement on the active provider (inside the push transaction), computing
 * `Sequence` via apply-time `COALESCE(MAX(Sequence), 0) + 1` when omitted and defaulting
 * `AllowUpdateAPI` to `false` for virtual fields so they are never misclassified as editable IS-A
 * inherited fields. After insert, the caller reloads the row and persists any remaining
 * business-level columns through the normal `spUpdateEntityField` path.
 * @module entity-field-create
 */

import { type BaseEntity, type DatabaseProviderBase, type UserInfo } from '@memberjunction/core';
import { NamedQueryParameter } from '@memberjunction/generic-database-provider';
import { EscapeSQLString } from '@memberjunction/global';
import { ENTITY_FIELD_INSERT_OPTIONAL_COLUMNS } from './entity-field-names';

/** Column value types allowed in an `EntityField` insert statement. */
export type EntityFieldSQLValue = string | number | boolean | null;

/** Compiled parameterized + replay-safe literal SQL plan for inserting an `MJ: Entity Fields` row. */
export interface EntityFieldInsertPlan {
  Sql: string;
  Parameters: NamedQueryParameter[] | EntityFieldSQLValue[];
  LiteralSQL: string;
  Id: string;
  EntityId: string;
  Name: string;
}

/** Input required to build an `EntityField` insert plan. */
export interface EntityFieldInsertInput {
  PlatformKey: string;
  SchemaName: string;
  TableName: string;
  Entity: BaseEntity;
  ExplicitFieldNames: ReadonlySet<string>;
}

/** Result of executing a direct `EntityField` insert on a provider. */
export interface EntityFieldInsertResult {
  Id: string;
  EntityId: string;
  Name: string;
}

function isSQLServerPlatform(platformKey: string): boolean {
  return platformKey.trim().toLowerCase() !== 'postgresql';
}

function quoteIdentifier(name: string, isSQLServer: boolean): string {
  if (isSQLServer) {
    return `[${name.replace(/]/g, ']]')}]`;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

function formatLiteral(value: EntityFieldSQLValue, isSQLServer: boolean, useUnicodeString: boolean): string {
  if (value === null) {
    return 'NULL';
  }
  if (typeof value === 'boolean') {
    if (isSQLServer) {
      return value ? '1' : '0';
    }
    return value ? 'TRUE' : 'FALSE';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid non-finite numeric value in MJ: Entity Fields insert: ${String(value)}`);
    }
    return String(value);
  }
  const escaped = EscapeSQLString(value);
  if (isSQLServer && useUnicodeString) {
    return `N'${escaped}'`;
  }
  return `'${escaped}'`;
}

function toSQLValue(value: unknown, fieldName: string): EntityFieldSQLValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid numeric value for MJ: Entity Fields.${fieldName}: ${String(value)}`);
    }
    return value;
  }
  throw new Error(`Unsupported value type for MJ: Entity Fields.${fieldName}: ${typeof value}`);
}

function readRequiredString(entity: BaseEntity, fieldName: string): string | null {
  const value = entity.GetFieldByName(fieldName)?.Value;
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Builds the parameterized `INSERT` statement and idempotent `literalSQL` replay statement
 * for creating a new `MJ: Entity Fields` row on either SQL Server or PostgreSQL.
 */
export function BuildEntityFieldInsertPlan(input: EntityFieldInsertInput): EntityFieldInsertPlan {
  const { PlatformKey, SchemaName, TableName, Entity, ExplicitFieldNames } = input;
  const isSQLServer = isSQLServerPlatform(PlatformKey);

  const schema = SchemaName.trim();
  const table = TableName.trim();
  if (!schema || !table) {
    throw new Error('Cannot create MJ: Entity Fields record: EntityInfo is missing SchemaName or BaseTable.');
  }

  const id = readRequiredString(Entity, 'ID');
  const entityId = readRequiredString(Entity, 'EntityID');
  const name = readRequiredString(Entity, 'Name');
  const sqlType = readRequiredString(Entity, 'Type');

  const missing: string[] = [];
  if (!id) missing.push('ID');
  if (!entityId) missing.push('EntityID');
  if (!name) missing.push('Name');
  if (!sqlType) missing.push('Type');
  if (missing.length > 0) {
    throw new Error(
      `Cannot create MJ: Entity Fields record: missing required field(s): ${missing.join(', ')}. ` +
      'spCreateEntityField omits schema-reflected columns, so MetadataSync requires ID, EntityID, Name, and Type to insert a new field row.'
    );
  }

  // TypeScript narrowing after missing check
  const resolvedId = id!;
  const resolvedEntityId = entityId!;
  const resolvedName = name!;
  const resolvedType = sqlType!;

  const columns: string[] = ['ID', 'EntityID', 'Sequence', 'Name', 'Type'];
  const namedParams: NamedQueryParameter[] = [];
  const positionalParams: EntityFieldSQLValue[] = [];
  const paramExprs: string[] = [];
  const literalExprs: string[] = [];

  const bindValue = (paramName: string, value: EntityFieldSQLValue, useUnicodeLiteral: boolean): void => {
    if (isSQLServer) {
      namedParams.push(new NamedQueryParameter(paramName, value));
      paramExprs.push(`@${paramName}`);
    } else {
      positionalParams.push(value);
      paramExprs.push(`$${positionalParams.length}`);
    }
    literalExprs.push(formatLiteral(value, isSQLServer, useUnicodeLiteral));
  };

  bindValue('ID', resolvedId, false);
  bindValue('EntityID', resolvedEntityId, false);

  const qSchema = quoteIdentifier(schema, isSQLServer);
  const qTable = quoteIdentifier(table, isSQLServer);
  const qualifiedTable = `${qSchema}.${qTable}`;
  const qEntityId = quoteIdentifier('EntityID', isSQLServer);
  const qSequence = quoteIdentifier('Sequence', isSQLServer);
  const qId = quoteIdentifier('ID', isSQLServer);
  const qName = quoteIdentifier('Name', isSQLServer);

  const rawSequence = Entity.GetFieldByName('Sequence')?.Value;
  const hasExplicitSequence =
    ExplicitFieldNames.has('sequence') &&
    rawSequence !== null &&
    rawSequence !== undefined;

  if (hasExplicitSequence) {
    const seqNum = typeof rawSequence === 'number' ? rawSequence : Number(rawSequence);
    if (!Number.isInteger(seqNum)) {
      throw new Error(`Invalid Sequence value for MJ: Entity Fields (${resolvedName}): expected an integer, got ${String(rawSequence)}`);
    }
    bindValue('Sequence', seqNum, false);
  } else {
    const entityIdParamRef = isSQLServer ? '@EntityID' : '$2';
    paramExprs.push(
      `(SELECT COALESCE(MAX(${qSequence}), 0) + 1 FROM ${qualifiedTable} WHERE ${qEntityId} = ${entityIdParamRef})`
    );
    literalExprs.push(
      `(SELECT COALESCE(MAX(${qSequence}), 0) + 1 FROM ${qualifiedTable} WHERE ${qEntityId} = ${formatLiteral(resolvedEntityId, isSQLServer, false)})`
    );
  }

  bindValue('Name', resolvedName, true);
  bindValue('Type', resolvedType, true);

  for (const col of ENTITY_FIELD_INSERT_OPTIONAL_COLUMNS) {
    const field = Entity.GetFieldByName(col);
    const shouldInclude = ExplicitFieldNames.has(col.toLowerCase()) || field?.Dirty === true;
    if (!shouldInclude) {
      continue;
    }
    columns.push(col);
    const value = toSQLValue(field?.Value, col);
    const useUnicodeLiteral = col === 'DefaultValue' || col === 'RelatedEntityFieldName';
    bindValue(col, value, useUnicodeLiteral);
  }

  // Table default for AllowUpdateAPI is 1. Combined with IsVirtual = 1, that is CodeGen's
  // marker for an editable IS-A inherited field, so virtual fields created by push default
  // to AllowUpdateAPI = false unless explicitly set otherwise.
  const isVirtualValue = Entity.GetFieldByName('IsVirtual')?.Value;
  const isVirtual = isVirtualValue === true || isVirtualValue === 1 || String(isVirtualValue).toLowerCase() === 'true';
  const hasExplicitAllowUpdate = ExplicitFieldNames.has('allowupdateapi');
  if (hasExplicitAllowUpdate) {
    const rawAllowUpdate = toSQLValue(Entity.GetFieldByName('AllowUpdateAPI')?.Value, 'AllowUpdateAPI');
    if (rawAllowUpdate !== null) {
      columns.push('AllowUpdateAPI');
      bindValue('AllowUpdateAPI', rawAllowUpdate, false);
    }
  } else if (isVirtual) {
    columns.push('AllowUpdateAPI');
    bindValue('AllowUpdateAPI', false, false);
  }

  const columnListSQL = columns.map((col) => quoteIdentifier(col, isSQLServer)).join(', ');
  const insertSQL = `INSERT INTO ${qualifiedTable} (${columnListSQL}) VALUES (${paramExprs.join(', ')})`;
  const literalInsertSQL = `INSERT INTO ${qualifiedTable} (${columnListSQL}) VALUES (${literalExprs.join(', ')})`;

  const idLit = formatLiteral(resolvedId, isSQLServer, false);
  const entityIdLit = formatLiteral(resolvedEntityId, isSQLServer, false);
  const nameLit = formatLiteral(resolvedName, isSQLServer, true);

  const literalSQL = isSQLServer
    ? `IF NOT EXISTS (SELECT 1 FROM ${qualifiedTable} WHERE ${qId} = ${idLit} OR (${qEntityId} = ${entityIdLit} AND ${qName} = ${nameLit}))\nBEGIN\n    ${literalInsertSQL};\nEND`
    : `DO $$\nBEGIN\n  IF NOT EXISTS (SELECT 1 FROM ${qualifiedTable} WHERE ${qId} = ${idLit} OR (${qEntityId} = ${entityIdLit} AND ${qName} = ${nameLit})) THEN\n    ${literalInsertSQL};\n  END IF;\nEND $$;`;

  return {
    Sql: insertSQL,
    Parameters: isSQLServer ? namedParams : positionalParams,
    LiteralSQL: literalSQL,
    Id: resolvedId,
    EntityId: resolvedEntityId,
    Name: resolvedName,
  };
}

/**
 * Inserts a new `MJ: Entity Fields` row directly via `provider.ExecuteSQL` inside the active
 * push transaction so schema-reflected columns omitted by `spCreateEntityField` are persisted.
 */
export async function InsertEntityFieldRow(
  provider: DatabaseProviderBase,
  entity: BaseEntity,
  explicitFieldNames: ReadonlySet<string>,
  contextUser: UserInfo
): Promise<EntityFieldInsertResult> {
  if (typeof provider?.ExecuteSQL !== 'function') {
    throw new Error(
      'Cannot create MJ: Entity Fields record: the active provider does not support ExecuteSQL, ' +
      'which is required because spCreateEntityField omits schema-reflected columns.'
    );
  }

  const plan = BuildEntityFieldInsertPlan({
    PlatformKey: provider.PlatformKey,
    SchemaName: entity.EntityInfo.SchemaName,
    TableName: entity.EntityInfo.BaseTable,
    Entity: entity,
    ExplicitFieldNames: explicitFieldNames,
  });

  await provider.ExecuteSQL(
    plan.Sql,
    plan.Parameters,
    {
      isMutation: true,
      description: `Create MJ: Entity Fields row ${plan.Name}`,
      literalSQL: plan.LiteralSQL,
    },
    contextUser
  );

  return {
    Id: plan.Id,
    EntityId: plan.EntityId,
    Name: plan.Name,
  };
}
