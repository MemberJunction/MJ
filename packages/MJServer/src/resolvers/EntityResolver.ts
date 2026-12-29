import { CompositeKey, EntityPermissionType, GetDataHooks, IRunViewProvider, type PreRunViewHook } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { AppContext } from '../types.js';
import { Arg, Ctx, Field, ObjectType, Query, Resolver } from 'type-graphql';
import { MJEntity_, MJEntityResolverBase } from '../generated/generated.js';
import { GetReadOnlyProvider } from '../util.js';
import { KeyValuePairInputType } from '../generic/KeyInputOutputTypes.js';

@ObjectType()
export class GetEntityRecordResult {
  @Field(() => String)
  EntityID: string;

  @Field(() => String)
  EntityName: string;

  @Field(() => String)
  Data: string;
}

const VALID_SCHEMA_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function sanitizeSchemaNames(names: string[]): string[] {
  return names.filter((s) => VALID_SCHEMA_NAME.test(s));
}

function buildSchemaInClause(columnName: string, schemas: string[], negate: boolean): string {
  const sanitized = sanitizeSchemaNames(schemas);
  if (sanitized.length === 0) return '';
  const operator = negate ? 'NOT IN' : 'IN';
  return `${columnName} ${operator} (${sanitized.map((s) => `'${s}'`).join(',')})`;
}

@Resolver(MJEntity_)
export class EntityResolver extends MJEntityResolverBase {
  @Query(() => [MJEntity_])
  async EntitiesBySchemas(
    @Ctx() { providers, userPayload }: AppContext,
    @Arg('IncludeSchemas', () => [String], { nullable: true }) IncludeSchemas?: string[],
    @Arg('ExcludeSchemas', () => [String], { nullable: true }) ExcludeSchemas?: string[]
  ) {
    this.CheckUserReadPermissions('Entities', userPayload);
    await this.CheckAPIKeyScopeAuthorization('entity:read', 'MJ: Entities', userPayload);
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    const rlsWhere = this.getRowLevelSecurityWhereClause(provider, 'Entities', userPayload, EntityPermissionType.Read, ' WHERE');
    const includeSchemaSQL =
      IncludeSchemas && IncludeSchemas.length > 0 ? buildSchemaInClause('SchemaName', IncludeSchemas, false) : '';
    const excludeSchemaSQL =
      ExcludeSchemas && ExcludeSchemas.length > 0 ? buildSchemaInClause('SchemaName', ExcludeSchemas, true) : '';
    let schemaSQL = '';
    if (includeSchemaSQL) schemaSQL = includeSchemaSQL;
    if (excludeSchemaSQL) {
      if (schemaSQL) schemaSQL = `${schemaSQL} AND ${excludeSchemaSQL}`;
      else schemaSQL = excludeSchemaSQL;
    }
    let totalWhere = '';
    if (schemaSQL) totalWhere = `${schemaSQL}`;
    if (rlsWhere) {
      if (totalWhere) totalWhere = `${totalWhere} AND ${rlsWhere}`;
      else totalWhere = ` ${rlsWhere}`;
    }
    const rv = provider as IRunViewProvider;
    const result = await rv.RunView({
      EntityName: 'MJ: Entities',
      ExtraFilter: totalWhere,
    }, userPayload.userRecord);
    if (result && result.Success) {
      return result.Results;
    }
    else {
      throw new Error(`Failed to fetch entities: ${result?.ErrorMessage || 'Unknown error'}`);
    }
  }

  /**
   * Generic single-record load by primary key, replacing per-entity `<EntityType>(pk)` read
   * queries so the GraphQL schema does not need 500+ duplicate per-entity read resolvers.
   * Enforces identical entity read permissions, RLS, AuditRecordAccess, FLS projection,
   * and external-data-source routing.
   */
  @Query(() => GetEntityRecordResult, { nullable: true })
  async GetEntityRecord(
    @Arg('EntityName', () => String) EntityName: string,
    @Arg('PrimaryKey', () => [KeyValuePairInputType]) PrimaryKey: KeyValuePairInputType[],
    @Ctx() { providers, userPayload }: AppContext
  ): Promise<GetEntityRecordResult | null> {
    this.CheckUserReadPermissions(EntityName, userPayload);
    const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
    const entity = provider.EntityByName(EntityName);
    if (!entity) {
      throw new Error(`Entity '${EntityName}' not found in metadata`);
    }
    await this.CheckAPIKeyScopeAuthorization('entity:read', entity.Name, userPayload);
    if (!PrimaryKey || PrimaryKey.length === 0) {
      throw new Error(`PrimaryKey is required for GetEntityRecord('${entity.Name}')`);
    }

    const compositeKey = CompositeKey.FromKeyValuePairs(
      PrimaryKey.map((kvp) => ({ FieldName: kvp.FieldName, Value: kvp.Value }))
    );
    const user = this.GetUserFromPayload(userPayload);

    if (entity.AuditRecordAccess) {
      const auditRecordId =
        entity.PrimaryKeys.length === 1
          ? String(compositeKey.KeyValuePairs[0]?.Value ?? '')
          : compositeKey.ToConcatenatedString();
      this.createRecordAccessAuditLogRecord(provider, userPayload, entity.Name, auditRecordId);
    }

    let mappedRow: Record<string, unknown> | null = null;
    if (entity.ExternalDataSourceID) {
      mappedRow = await this.LoadExternalRecordByKey<Record<string, unknown>>(
        entity.Name,
        compositeKey,
        provider,
        userPayload
      );
    } else if (GetDataHooks<PreRunViewHook>('PreRunView').length > 0) {
      // Route through RunView so every registered PreRunView/PostRunView hook (tenant scoping,
      // AlternateBaseView overrides, server security predicates, and hook denials) is enforced
      // identically to RunDynamicView instead of querying BaseView directly.
      const pkClauses: string[] = [];
      for (const pk of entity.PrimaryKeys) {
        const pair = compositeKey.KeyValuePairs.find(
          (kv) => kv.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase() ||
                  kv.FieldName.trim().toLowerCase() === pk.CodeName.trim().toLowerCase()
        );
        if (!pair) {
          throw new Error(`Missing primary key field '${pk.Name}' for GetEntityRecord('${entity.Name}')`);
        }
        const quotedCol = provider.QuoteIdentifier(pk.Name);
        pkClauses.push(`${quotedCol} = ${this.formatPrimaryKeyLiteral(pair.Value, pk.Name, entity.Name, pk.NeedsQuotes)}`);
      }
      const rv = provider as unknown as IRunViewProvider;
      const rvResult = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entity.Name,
          ExtraFilter: pkClauses.join(' AND '),
          MaxRows: 1,
          SkipTotalRowCount: true,
          ResultType: 'simple',
          IncludeBinaryFields: true,
          BypassCache: true,
        },
        user
      );
      if (!rvResult.Success) {
        throw new Error(rvResult.ErrorMessage || `Failed to load record for GetEntityRecord('${entity.Name}')`);
      }
      const rawRow = rvResult.Results && rvResult.Results.length > 0 ? rvResult.Results[0] : null;
      mappedRow = (await this.MapFieldNamesToCodeNames(entity.Name, rawRow, user, provider)) as Record<string, unknown> | null;
    } else {
      const whereParts: string[] = [];
      const paramValues: unknown[] = [];
      for (let i = 0; i < entity.PrimaryKeys.length; i++) {
        const pk = entity.PrimaryKeys[i];
        const pair = compositeKey.KeyValuePairs.find(
          (kv) => kv.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase() ||
                  kv.FieldName.trim().toLowerCase() === pk.CodeName.trim().toLowerCase()
        );
        if (!pair) {
          throw new Error(`Missing primary key field '${pk.Name}' for GetEntityRecord('${entity.Name}')`);
        }
        whereParts.push(`${provider.QuoteIdentifier(pk.Name)}=${provider.BuildParameterPlaceholder(i)}`);
        paramValues.push(pair.Value);
      }

      const rlsWhere = this.getRowLevelSecurityWhereClause(
        provider,
        entity.Name,
        userPayload,
        EntityPermissionType.Read,
        'AND'
      );
      const sql =
        `SELECT * FROM ${provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseView)} WHERE ${whereParts.join(' AND ')} ${rlsWhere}`;
      const rows = await provider.ExecuteSQL<Record<string, unknown>>(sql, paramValues, undefined, user);
      const rawRow = rows && rows.length > 0 ? rows[0] : null;
      mappedRow = (await this.MapFieldNamesToCodeNames(entity.Name, rawRow, user, provider)) as Record<string, unknown> | null;
    }

    if (!mappedRow) {
      return null;
    }

    return {
      EntityID: entity.ID,
      EntityName: entity.Name,
      Data: JSON.stringify(mappedRow),
    };
  }

  /**
   * Formats a primary key field value safely for an ExtraFilter equality predicate.
   * Quoted fields are escaped via `EscapeSQLString`; numeric/boolean unquoted fields
   * reject any non-literal input to prevent SQL injection.
   */
  private formatPrimaryKeyLiteral(value: unknown, fieldName: string, entityName: string, needsQuotes: boolean): string {
    if (value === null || value === undefined) {
      throw new Error(`Primary key field '${fieldName}' for GetEntityRecord('${entityName}') cannot be null or undefined`);
    }
    if (needsQuotes) {
      return `'${EscapeSQLString(String(value))}'`;
    }
    if (typeof value === 'boolean') {
      return value ? '1' : '0';
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
      if (/^true$/i.test(trimmed)) return '1';
      if (/^false$/i.test(trimmed)) return '0';
    }
    throw new Error(`Primary key field '${fieldName}' for GetEntityRecord('${entityName}') must be a finite numeric or boolean literal`);
  }
}
