import { performance } from 'node:perf_hooks';
import { AuthorizationError, Arg, Ctx, Field, InputType, Int, ObjectType, PubSubEngine, Query, Resolver } from 'type-graphql';
import { AppContext } from '../types.js';
import { ResolverBase, type RunViewResultWithResolvedView } from './ResolverBase.js';
import { AssertReadBatchSize, ClientSafeViewFailure, ViewErrorMessage, VIEW_QUERY_FAILED_MESSAGE } from './viewQueryFailure.js';
import { MarkClientSafeRefusal, LogError, LogStatus, EntityInfo, FieldSecurityError, IsClientSafeRefusal, RunViewParameters, RunViewWithCacheCheckResult, RunViewsWithCacheCheckResponse, RunViewWithCacheCheckParams, AggregateResult, CompositeKey, ViewPropertyValues, CanonicalFieldsKey } from '@memberjunction/core';
import { GraphQLJSONObject } from 'graphql-type-json';

import { ReplaceByteArraysWithBase64, UUIDsEqual } from '@memberjunction/global';
import { RequireSystemUser } from '../directives/RequireSystemUser.js';
import { GetReadOnlyProvider } from '../util.js';
import { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { CompositeKeyInputType, KeyValuePairOutputType } from './KeyInputOutputTypes.js';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { BindColumnarMetadata, CheckedWireRows, MappedViewBody, type PrepareMappedWireView, SerializeRowsColumnar } from './columnarWireFormat.js';
import { RecordServerTiming } from '../observability/serverTiming.js';

function viewResultMessage(result?: { Success?: boolean; ErrorMessage?: string }): string | undefined {
  return result?.Success || IsClientSafeRefusal(result) ? result?.ErrorMessage : VIEW_QUERY_FAILED_MESSAGE;
}

/**
 * Rethrows a field-level-security denial so its deliberately ambiguous wording reaches the
 * client as a GraphQL error. The surrounding catch blocks rightly swallow arbitrary resolver
 * errors (their messages can carry SQL text or internal state) and return null — but this one
 * message was DESIGNED to be shown to the caller (see FieldSecurityDenialMessage), and
 * swallowing it degrades a deliberate security rejection into a generic
 * "Cannot return null for non-nullable field" transport error. Matched by name, not
 * instanceof, so a bundler duplicating the class cannot break the recognition.
 */
function rethrowFieldSecurityDenial(err: unknown): void {
  if (err instanceof Error && err.name === FieldSecurityError.ErrorName) {
    throw err;
  }
}

/********************************************************************************
 * The PURPOSE of this resolver is to provide a generic way to run a view and return the results.
 * The best practice is to use the strongly typed sub-class of this resolver for each entity.
 * that way you get back strongly typed results. If you need a generic way to call a view and get
 * back the results, and have your own type checking in place, this resolver can be used.
 *
 */

//****************************************************************************
// INPUT/OUTPUT TYPE for Aggregates
//****************************************************************************

/**
 * Input type for a single aggregate expression
 */
@InputType()
export class AggregateExpressionInput {
  @Field(() => String, {
    description: 'SQL expression for the aggregate (e.g., "SUM(OrderTotal)", "COUNT(*)", "AVG(Price)")'
  })
  expression: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, {
    nullable: true,
    description: 'Optional alias for the result (used in error messages and debugging)'
  })
  alias?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * Output type for a single aggregate result
 */
@ObjectType()
export class AggregateResultOutput {
  @Field(() => String, { description: 'The expression that was calculated' })
  expression: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { description: 'The alias (or expression if no alias provided)' })
  alias: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, {
    nullable: true,
    description: 'The calculated value as a JSON string (preserves type information)'
  })
  value?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, {
    nullable: true,
    description: 'Error message if calculation failed'
  })
  error?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

//****************************************************************************
// INPUT TYPE for Running Views
//****************************************************************************
@InputType()
export class RunViewByIDInput {
  @Field(() => String)
  ViewID: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid condition to append to the view WHERE clause. For example, UpdatedAt >= Some Date - if not provided, no filter is applied',
  })
  ExtraFilter: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid order by clause sort the results on the server. For example, CreatedAt DESC to order by row creation date in reverse order. Any Valid SQL Order By clause is okay - if not provided, no server-side sorting is applied',
  })
  OrderBy: string;

  @Field(() => [String], {
    nullable: true,
    description:
      'Optional, array of entity field names, if not provided, ID and all other columns used in the view columns are returned. If provided, only the fields in the array are returned.',
  })
  Fields?: string[];

  @Field(() => String, { nullable: true })
  UserSearchString: string;

  @Field(() => String, { nullable: true, description: 'Pass in a UserViewRun ID value to exclude all records from that run from results' })
  ExcludeUserViewRunID?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Pass in a valid condition to append to the view WHERE clause to override the Exclude List. For example, UpdatedAt >= Some Date',
  })
  OverrideExcludeFilter?: string;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to True, the results of this view are saved into a new UserViewRun record and the UserViewRun.ID is passed back in the results.',
  })
  SaveViewResults?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, the resulting data will filter out ANY records that were ever returned by this view, when the SaveViewResults property was set to true. This is useful if you want to run a particular view over time and make sure the results returned each time are new to the view.',
  })
  ExcludeDataFromAllPriorViewRuns?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, if there IS any UserViewMaxRows property set for the entity in question, it will be IGNORED. This is useful in scenarios where you want to programmatically run a view and get ALL the data back, regardless of the MaxRows setting on the entity.',
  })
  IgnoreMaxRows?: boolean;

  @Field(() => Int, {
    nullable: true,
    description:
      'if a value > 0 is provided, and IgnoreMaxRows is set to false, this value is used for the max rows to be returned by the view.',
  })
  MaxRows?: number;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to true, an Audit Log record will be created for the view run, regardless of the property settings in the entity for auditing view runs',
  })
  ForceAuditLog?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "if provided and either ForceAuditLog is set, or the entity's property settings for logging view runs are set to true, this will be used as the Audit Log Description.",
  })
  AuditLogDescription?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in entity_object, simple, or count_only as options to specify the type of result you want back. Defaults to simple if not provided',
  })
  ResultType?: string;

  @Field(() => Int, {
    nullable: true,
    description: 'If a value > 0 is provided, this value will be used to offset the rows returned.',
  })
  StartRow?: number;

  @Field(() => CompositeKeyInputType, {
    nullable: true,
    description: 'Keyset (seek) pagination cursor. When provided, returns the next page of records after the given PK value, ordered by the PK column. Requires a single-column PK on the entity. Cannot be combined with StartRow.',
  })
  AfterKey?: CompositeKeyInputType;

  @Field(() => [AggregateExpressionInput], {
    nullable: true,
    description: 'Optional aggregate expressions to calculate on the full result set (e.g., SUM, COUNT, AVG). Results are returned in AggregateResults.',
  })
  Aggregates?: AggregateExpressionInput[];

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true bypasses ALL server-side caching for this view run — the pre-check cache lookup is skipped and the result is not stored in the cache. Use for maintenance/audit queries that must see true database state, or to force-refresh views whose filters reference rows the server cache invalidator cannot follow (e.g., cross-entity subqueries against vwListDetails).',
  })
  BypassCache?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional source-of-truth selector for a base-view materialization: 'Live' (default) reads the entity's live base view; 'Materialized' reads its materialized snapshot wrapper view (materialized_vw<CodeName>). Only request 'Materialized' for an entity that actually has a base-view materialization: it resolves to the wrapper view by naming convention with NO existence check or fallback, so requesting it for a non-materialized entity targets a view that does not exist and the query errors.",
  })
  DataSource?: 'Live' | 'Materialized';

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the binary fields of the entity (varbinary / bytea columns) are returned, as base64 strings. They are omitted by default because they are usually large and lists rarely read them. A binary field named explicitly in Fields is always returned.',
  })
  IncludeBinaryFields?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the provider does not run a count to populate TotalRowCount, which then comes back null. Ignored for ResultType count_only.',
  })
  SkipTotalRowCount?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional registered Alternate Base View logical Name (from EntityAlternateBaseView.Name) for this entity. When set, overrides both a saved UserView DisplayState.alternateBaseView pin and the entity default BaseView. Pass an empty string ("") to force the entity default BaseView over a saved UserView pin.',
  })
  AlternateBaseView?: string;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      "Optional values for the view's declared properties, keyed by property name ({ \"Chapter\": \"<id>\" }). A list is accepted only for a property whose operator is IN; null means no value. A name the view does not declare, a value of the wrong type, a value for a property that only the server may set, or a required property left without a value refuses the run with an error naming the property.",
  })
  Properties?: ViewPropertyValues;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      'Optional map of named parameter values referenced as @paramName in ExtraFilter. Values may be string, number, boolean, Date, null, or a non-empty array of scalars for IN (@list).',
  })
  Parameters?: RunViewParameters;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional JSON-encoded CompositeFilterDescriptor for structured, parameterized filtering. When combined with ExtraFilter, both are ANDed.',
  })
  Filter?: string;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional wire encoding format: 'row' (default, legacy per-row Data JSON objects) or 'columnar' (compact Columns + PrimaryKeyColumnIndices + 2D RowsJSON tuple array).",
  })
  WireFormat?: 'row' | 'columnar';
}

@InputType()
export class RunViewByNameInput {
  @Field(() => String)
  ViewName: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid condition to append to the view WHERE clause. For example, UpdatedAt >= Some Date - if not provided, no filter is applied',
  })
  ExtraFilter: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid order by clause sort the results on the server. For example, CreatedAt DESC to order by row creation date in reverse order. Any Valid SQL Order By clause is okay - if not provided, no server-side sorting is applied',
  })
  OrderBy: string;

  @Field(() => [String], {
    nullable: true,
    description:
      'Optional, array of entity field names, if not provided, ID and all other columns used in the view are returned. If provided, only the fields in the array are returned.',
  })
  Fields?: string[];

  @Field(() => String, { nullable: true })
  UserSearchString: string;

  @Field(() => String, { nullable: true, description: 'Pass in a UserViewRun ID value to exclude all records from that run from results' })
  ExcludeUserViewRunID?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Pass in a valid condition to append to the view WHERE clause to override the Exclude List. For example, UpdatedAt >= Some Date',
  })
  OverrideExcludeFilter?: string;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to True, the results of this view are saved into a new UserViewRun record and the UserViewRun.ID is passed back in the results.',
  })
  SaveViewResults?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, the resulting data will filter out ANY records that were ever returned by this view, when the SaveViewResults property was set to true. This is useful if you want to run a particular view over time and make sure the results returned each time are new to the view.',
  })
  ExcludeDataFromAllPriorViewRuns?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, if there IS any UserViewMaxRows property set for the entity in question, it will be IGNORED. This is useful in scenarios where you want to programmatically run a view and get ALL the data back, regardless of the MaxRows setting on the entity.',
  })
  IgnoreMaxRows?: boolean;

  @Field(() => Int, {
    nullable: true,
    description:
      'if a value > 0 is provided, and IgnoreMaxRows is set to false, this value is used for the max rows to be returned by the view.',
  })
  MaxRows?: number;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to true, an Audit Log record will be created for the view run, regardless of the property settings in the entity for auditing view runs',
  })
  ForceAuditLog?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "if provided and either ForceAuditLog is set, or the entity's property settings for logging view runs are set to true, this will be used as the Audit Log Description.",
  })
  AuditLogDescription?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in entity_object, simple, or count_only as options to specify the type of result you want back. Defaults to simple if not provided',
  })
  ResultType?: string;

  @Field(() => Int, {
    nullable: true,
    description: 'If a value > 0 is provided, this value will be used to offset the rows returned.',
  })
  StartRow?: number;

  @Field(() => CompositeKeyInputType, {
    nullable: true,
    description: 'Keyset (seek) pagination cursor. When provided, returns the next page of records after the given PK value, ordered by the PK column. Requires a single-column PK on the entity. Cannot be combined with StartRow.',
  })
  AfterKey?: CompositeKeyInputType;

  @Field(() => [AggregateExpressionInput], {
    nullable: true,
    description: 'Optional aggregate expressions to calculate on the full result set (e.g., SUM, COUNT, AVG). Results are returned in AggregateResults.',
  })
  Aggregates?: AggregateExpressionInput[];

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true bypasses ALL server-side caching for this view run — the pre-check cache lookup is skipped and the result is not stored in the cache. Use for maintenance/audit queries that must see true database state, or to force-refresh views whose filters reference rows the server cache invalidator cannot follow (e.g., cross-entity subqueries against vwListDetails).',
  })
  BypassCache?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional source-of-truth selector for a base-view materialization: 'Live' (default) reads the entity's live base view; 'Materialized' reads its materialized snapshot wrapper view (materialized_vw<CodeName>). Only request 'Materialized' for an entity that actually has a base-view materialization: it resolves to the wrapper view by naming convention with NO existence check or fallback, so requesting it for a non-materialized entity targets a view that does not exist and the query errors.",
  })
  DataSource?: 'Live' | 'Materialized';

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the binary fields of the entity (varbinary / bytea columns) are returned, as base64 strings. They are omitted by default because they are usually large and lists rarely read them. A binary field named explicitly in Fields is always returned.',
  })
  IncludeBinaryFields?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the provider does not run a count to populate TotalRowCount, which then comes back null. Ignored for ResultType count_only.',
  })
  SkipTotalRowCount?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional registered Alternate Base View logical Name (from EntityAlternateBaseView.Name) for this entity. When set, overrides both a saved UserView DisplayState.alternateBaseView pin and the entity default BaseView. Pass an empty string ("") to force the entity default BaseView over a saved UserView pin.',
  })
  AlternateBaseView?: string;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      "Optional values for the view's declared properties, keyed by property name ({ \"Chapter\": \"<id>\" }). A list is accepted only for a property whose operator is IN; null means no value. A name the view does not declare, a value of the wrong type, a value for a property that only the server may set, or a required property left without a value refuses the run with an error naming the property.",
  })
  Properties?: ViewPropertyValues;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      'Optional map of named parameter values referenced as @paramName in ExtraFilter. Values may be string, number, boolean, Date, null, or a non-empty array of scalars for IN (@list).',
  })
  Parameters?: RunViewParameters;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional JSON-encoded CompositeFilterDescriptor for structured, parameterized filtering. When combined with ExtraFilter, both are ANDed.',
  })
  Filter?: string;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional wire encoding format: 'row' (default, legacy per-row Data JSON objects) or 'columnar' (compact Columns + PrimaryKeyColumnIndices + 2D RowsJSON tuple array).",
  })
  WireFormat?: 'row' | 'columnar';
}

@InputType()
export class RunDynamicViewInput {
  @Field(() => String)
  EntityName: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid condition to use as the view WHERE clause. For example, UpdatedAt >= Some Date - if not provided, no filter is applied',
  })
  ExtraFilter: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid order by clause sort the results on the server. For example, CreatedAt DESC to order by row creation date in reverse order. Any Valid SQL Order By clause is okay - if not provided, no server-side sorting is applied',
  })
  OrderBy: string;

  @Field(() => [String], {
    nullable: true,
    description:
      'Optional, array of entity field names, if not provided, all columns are returned. If provided, only the fields in the array are returned.',
  })
  Fields?: string[];

  @Field(() => String, { nullable: true })
  UserSearchString: string;

  @Field(() => String, { nullable: true, description: 'Pass in a UserViewRun ID value to exclude all records from that run from results' })
  ExcludeUserViewRunID?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Pass in a valid condition to append to the view WHERE clause to override the Exclude List. For example, UpdatedAt >= Some Date',
  })
  OverrideExcludeFilter?: string;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, if there IS any UserViewMaxRows property set for the entity in question, it will be IGNORED. This is useful in scenarios where you want to programmatically run a view and get ALL the data back, regardless of the MaxRows setting on the entity.',
  })
  IgnoreMaxRows?: boolean;

  @Field(() => Int, {
    nullable: true,
    description:
      'if a value > 0 is provided, and IgnoreMaxRows is set to false, this value is used for the max rows to be returned by the view.',
  })
  MaxRows?: number;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to true, an Audit Log record will be created for the view run, regardless of the property settings in the entity for auditing view runs',
  })
  ForceAuditLog?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "if provided and either ForceAuditLog is set, or the entity's property settings for logging view runs are set to true, this will be used as the Audit Log Description.",
  })
  AuditLogDescription?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in entity_object, simple, or count_only as options to specify the type of result you want back. Defaults to simple if not provided',
  })
  ResultType?: string;

  @Field(() => Int, {
    nullable: true,
    description: 'If a value > 0 is provided, this value will be used to offset the rows returned.',
  })
  StartRow?: number;

  @Field(() => CompositeKeyInputType, {
    nullable: true,
    description: 'Keyset (seek) pagination cursor. When provided, returns the next page of records after the given PK value, ordered by the PK column. Requires a single-column PK on the entity. Cannot be combined with StartRow.',
  })
  AfterKey?: CompositeKeyInputType;

  @Field(() => [AggregateExpressionInput], {
    nullable: true,
    description: 'Optional aggregate expressions to calculate on the full result set (e.g., SUM, COUNT, AVG). Results are returned in AggregateResults.',
  })
  Aggregates?: AggregateExpressionInput[];

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true bypasses ALL server-side caching for this view run — the pre-check cache lookup is skipped and the result is not stored in the cache. Use for maintenance/audit queries that must see true database state, or to force-refresh views whose filters reference rows the server cache invalidator cannot follow (e.g., cross-entity subqueries against vwListDetails).',
  })
  BypassCache?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional source-of-truth selector for a base-view materialization: 'Live' (default) reads the entity's live base view; 'Materialized' reads its materialized snapshot wrapper view (materialized_vw<CodeName>). Only request 'Materialized' for an entity that actually has a base-view materialization: it resolves to the wrapper view by naming convention with NO existence check or fallback, so requesting it for a non-materialized entity targets a view that does not exist and the query errors.",
  })
  DataSource?: 'Live' | 'Materialized';

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the binary fields of the entity (varbinary / bytea columns) are returned, as base64 strings. They are omitted by default because they are usually large and lists rarely read them. A binary field named explicitly in Fields is always returned.',
  })
  IncludeBinaryFields?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the provider does not run a count to populate TotalRowCount, which then comes back null. Ignored for ResultType count_only.',
  })
  SkipTotalRowCount?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional registered Alternate Base View logical Name (from EntityAlternateBaseView.Name) for this entity. When set, routes the dynamic view read through the named alternate base view instead of the entity default BaseView.',
  })
  AlternateBaseView?: string;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      'Optional map of named parameter values referenced as @paramName in ExtraFilter. Values may be string, number, boolean, Date, null, or a non-empty array of scalars for IN (@list).',
  })
  Parameters?: RunViewParameters;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional JSON-encoded CompositeFilterDescriptor for structured, parameterized filtering. When combined with ExtraFilter, both are ANDed.',
  })
  Filter?: string;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional wire encoding format: 'row' (default, legacy per-row Data JSON objects) or 'columnar' (compact Columns + PrimaryKeyColumnIndices + 2D RowsJSON tuple array).",
  })
  WireFormat?: 'row' | 'columnar';
}

@InputType()
export class RunViewGenericInput {
  @Field(() => String, {
    nullable: true,
    description: 'The ID of a saved User View to run. Provide either ViewID, ViewName, or EntityName.',
  })
  ViewID?: string;

  @Field(() => String, {
    nullable: true,
    description: 'The name of a saved User View to run. Provide either ViewID, ViewName, or EntityName.',
  })
  ViewName?: string;

  @Field(() => String, {
    nullable: true,
    description: 'The entity name for a dynamic view. Provide either ViewID, ViewName, or EntityName.',
  })
  EntityName?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid condition to use as the view WHERE clause. For example, UpdatedAt >= Some Date - if not provided, no filter is applied',
  })
  ExtraFilter: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in a valid order by clause sort the results on the server. For example, CreatedAt DESC to order by row creation date in reverse order. Any Valid SQL Order By clause is okay - if not provided, no server-side sorting is applied',
  })
  OrderBy: string;

  @Field(() => [String], {
    nullable: true,
    description:
      'Optional, array of entity field names, if not provided, all columns are returned. If provided, only the fields in the array are returned.',
  })
  Fields?: string[];

  @Field(() => String, { nullable: true })
  UserSearchString: string;

  @Field(() => String, { nullable: true, description: 'Pass in a UserViewRun ID value to exclude all records from that run from results' })
  ExcludeUserViewRunID?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Pass in a valid condition to append to the view WHERE clause to override the Exclude List. For example, UpdatedAt >= Some Date',
  })
  OverrideExcludeFilter?: string;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to True, the results of this view are saved into a new UserViewRun record and the UserViewRun.ID is passed back in the results.',
  })
  SaveViewResults?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, the resulting data will filter out ANY records that were ever returned by this view, when the SaveViewResults property was set to true. This is useful if you want to run a particular view over time and make sure the results returned each time are new to the view.',
  })
  ExcludeDataFromAllPriorViewRuns?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'if set to true, if there IS any UserViewMaxRows property set for the entity in question, it will be IGNORED. This is useful in scenarios where you want to programmatically run a view and get ALL the data back, regardless of the MaxRows setting on the entity.',
  })
  IgnoreMaxRows?: boolean;

  @Field(() => Int, {
    nullable: true,
    description:
      'if a value > 0 is provided, and IgnoreMaxRows is set to false, this value is used for the max rows to be returned by the view.',
  })
  MaxRows?: number;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'If set to true, an Audit Log record will be created for the view run, regardless of the property settings in the entity for auditing view runs',
  })
  ForceAuditLog?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "if provided and either ForceAuditLog is set, or the entity's property settings for logging view runs are set to true, this will be used as the Audit Log Description.",
  })
  AuditLogDescription?: string;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional, pass in entity_object, simple, or count_only as options to specify the type of result you want back. Defaults to simple if not provided',
  })
  ResultType?: string;

  @Field(() => Int, {
    nullable: true,
    description: 'If a value > 0 is provided, this value will be used to offset the rows returned.',
  })
  StartRow?: number;

  @Field(() => CompositeKeyInputType, {
    nullable: true,
    description: 'Keyset (seek) pagination cursor. When provided, returns the next page of records after the given PK value, ordered by the PK column. Requires a single-column PK on the entity. Cannot be combined with StartRow.',
  })
  AfterKey?: CompositeKeyInputType;

  @Field(() => [AggregateExpressionInput], {
    nullable: true,
    description: 'Optional aggregate expressions to calculate on the full result set (e.g., SUM, COUNT, AVG). Results are returned in AggregateResults.',
  })
  Aggregates?: AggregateExpressionInput[];

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true bypasses ALL server-side caching for this view run — the pre-check cache lookup is skipped and the result is not stored in the cache. Use for maintenance/audit queries that must see true database state, or to force-refresh views whose filters reference rows the server cache invalidator cannot follow (e.g., cross-entity subqueries against vwListDetails).',
  })
  BypassCache?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional source-of-truth selector for a base-view materialization: 'Live' (default) reads the entity's live base view; 'Materialized' reads its materialized snapshot wrapper view (materialized_vw<CodeName>). Only request 'Materialized' for an entity that actually has a base-view materialization: it resolves to the wrapper view by naming convention with NO existence check or fallback, so requesting it for a non-materialized entity targets a view that does not exist and the query errors.",
  })
  DataSource?: 'Live' | 'Materialized';

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the binary fields of the entity (varbinary / bytea columns) are returned, as base64 strings. They are omitted by default because they are usually large and lists rarely read them. A binary field named explicitly in Fields is always returned.',
  })
  IncludeBinaryFields?: boolean;

  @Field(() => Boolean, {
    nullable: true,
    description:
      'Optional, when true the provider does not run a count to populate TotalRowCount, which then comes back null. Ignored for ResultType count_only.',
  })
  SkipTotalRowCount?: boolean;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional registered Alternate Base View logical Name (from EntityAlternateBaseView.Name) for this entity. When set, overrides both a saved UserView DisplayState.alternateBaseView pin and the entity default BaseView. Pass an empty string ("") to force the entity default BaseView over a saved UserView pin.',
  })
  AlternateBaseView?: string;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      "Optional values for the view's declared properties, keyed by property name ({ \"Chapter\": \"<id>\" }). A list is accepted only for a property whose operator is IN; null means no value. A name the view does not declare, a value of the wrong type, a value for a property that only the server may set, or a required property left without a value refuses the run with an error naming the property.",
  })
  Properties?: ViewPropertyValues;

  @Field(() => GraphQLJSONObject, {
    nullable: true,
    description:
      'Optional map of named parameter values referenced as @paramName in ExtraFilter. Values may be string, number, boolean, Date, null, or a non-empty array of scalars for IN (@list).',
  })
  Parameters?: RunViewParameters;

  @Field(() => String, {
    nullable: true,
    description:
      'Optional JSON-encoded CompositeFilterDescriptor for structured, parameterized filtering. When combined with ExtraFilter, both are ANDed.',
  })
  Filter?: string;

  @Field(() => String, {
    nullable: true,
    description:
      "Optional wire encoding format: 'row' (default, legacy per-row Data JSON objects) or 'columnar' (compact Columns + PrimaryKeyColumnIndices + 2D RowsJSON tuple array).",
  })
  WireFormat?: 'row' | 'columnar';
}

//****************************************************************************
// INPUT/OUTPUT TYPES for RunViewsWithCacheCheck
//****************************************************************************

@InputType()
export class RunViewCacheStatusInput {
  @Field(() => String, { description: 'The maximum __mj_UpdatedAt value from cached results' })
  maxUpdatedAt: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int, { description: 'The number of rows in cached results' })
  rowCount: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, {
    nullable: true,
    description: "A hash of the client's field-security key for this view ('' when the user is denied nothing). When it differs from the server's for the same user, the server answers stale with fresh rows. Omitted by older clients.",
  })
  fieldSecurityKey?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name, matching its siblings
}

@InputType()
export class RunViewWithCacheCheckInput {
  @Field(() => RunDynamicViewInput, { description: 'The RunView parameters' })
  params: RunDynamicViewInput;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => RunViewCacheStatusInput, {
    nullable: true,
    description: 'Optional cache status - if provided, server will check if cache is current'
  })
  cacheStatus?: RunViewCacheStatusInput;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class DifferentialDataOutput {
  @Field(() => [RunViewGenericResultRow], {
    description: 'Records that have been created or updated since the client\'s maxUpdatedAt'
  })
  updatedRows: RunViewGenericResultRow[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => [String], {
    nullable: true,
    description: 'Column names for updatedRows when WireFormat="columnar"'
  })
  Columns?: string[];

  @Field(() => [Int], {
    nullable: true,
    description: 'Primary key column indices into Columns when WireFormat="columnar"'
  })
  PrimaryKeyColumnIndices?: number[];

  @Field(() => String, {
    nullable: true,
    description: 'JSON-encoded 2D tuple array of updatedRows when WireFormat="columnar"'
  })
  RowsJSON?: string;

  @Field(() => String, {
    nullable: true,
    description: 'Entity ID for updatedRows when WireFormat="columnar"'
  })
  EntityID?: string;

  @Field(() => [String], {
    description: 'Primary key values (as concatenated strings) of records that have been deleted'
  })
  deletedRecordIDs: string[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class RunViewWithCacheCheckResultOutput {
  @Field(() => Int, { description: 'The index of this view in the batch request' })
  viewIndex: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { description: "'current', 'differential', 'stale', or 'error'" })
  status: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => [RunViewGenericResultRow], {
    nullable: true,
    description: 'Fresh results - only populated when status is stale (full refresh)'
  })
  Results?: RunViewGenericResultRow[];

  @Field(() => [String], {
    nullable: true,
    description: 'Column names for stale Results when WireFormat="columnar"'
  })
  Columns?: string[];

  @Field(() => [Int], {
    nullable: true,
    description: 'Primary key column indices into Columns when WireFormat="columnar"'
  })
  PrimaryKeyColumnIndices?: number[];

  @Field(() => String, {
    nullable: true,
    description: 'JSON-encoded 2D tuple array for stale Results when WireFormat="columnar"'
  })
  RowsJSON?: string;

  @Field(() => String, {
    nullable: true,
    description: 'Entity ID for stale Results when WireFormat="columnar"'
  })
  EntityID?: string;

  @Field(() => DifferentialDataOutput, {
    nullable: true,
    description: 'Differential update data - only populated when status is differential'
  })
  differentialData?: DifferentialDataOutput;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true, description: 'Max __mj_UpdatedAt from results when stale or differential' })
  maxUpdatedAt?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int, { nullable: true, description: 'Row count of results when stale or differential (total after applying delta)' })
  rowCount?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true, description: 'Error message if status is error' })
  errorMessage?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => [AggregateResultOutput], {
    nullable: true,
    description: 'Aggregate results when status is stale and aggregates were requested (B40 — previously never marshalled, so CacheLocal callers got no aggregates at all)'
  })
  aggregateResults?: AggregateResultOutput[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class RunViewsWithCacheCheckOutput {
  @Field(() => Boolean, { description: 'Whether the overall operation succeeded' })
  success: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => [RunViewWithCacheCheckResultOutput], { description: 'Results for each view in the batch' })
  results: RunViewWithCacheCheckResultOutput[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true, description: 'Overall error message if success is false' })
  errorMessage?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

//****************************************************************************
// OUTPUT TYPES for RunView Results
//****************************************************************************

@ObjectType()
export class RunViewResultRow {
  @Field(() => [KeyValuePairOutputType], {
    description: 'Primary key values for the record'
  })
  PrimaryKey: KeyValuePairOutputType[];

  @Field(() => String)
  EntityID: string;

  @Field(() => String)
  Data: string;
}

@ObjectType()
export class RunViewGenericResultRow {
  @Field(() => [KeyValuePairOutputType], { 
    description: 'Primary key values for the record' 
  })
  PrimaryKey: KeyValuePairOutputType[];

  @Field(() => String)
  EntityID: string;

  @Field(() => String)
  Data: string;
}

export const FrozenRowSerializationCache = new WeakMap<object, Map<string, RunViewResultRow>>();

@ObjectType()
export class RunViewResult {
  @Field(() => [RunViewResultRow])
  Results: RunViewResultRow[];

  @Field(() => [String], { nullable: true, description: 'Column names when WireFormat="columnar"' })
  Columns?: string[];

  @Field(() => [Int], { nullable: true, description: 'Primary key column indices into Columns when WireFormat="columnar"' })
  PrimaryKeyColumnIndices?: number[];

  @Field(() => String, { nullable: true, description: 'JSON-encoded 2D tuple array of rows when WireFormat="columnar"' })
  RowsJSON?: string;

  @Field(() => String, { nullable: true, description: 'Entity ID shared by all rows when WireFormat="columnar"' })
  EntityID?: string;

  @Field(() => String, { nullable: true })
  UserViewRunID?: string;

  @Field(() => Int, { nullable: true })
  RowCount: number;

  @Field(() => Int, { nullable: true })
  TotalRowCount: number;

  @Field(() => Boolean, {
    nullable: true,
    description: 'True when the entity row cap (UserViewMaxRows) cut the result short and the caller set no MaxRows; absent when the rows returned are complete or are the requested page.'
  })
  RowLimitApplied?: boolean;

  @Field(() => Int, { nullable: true })
  ExecutionTime: number;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => Boolean, { nullable: false })
  Success: boolean;

  @Field(() => [AggregateResultOutput], {
    nullable: true,
    description: 'Results of aggregate calculations, in same order as input Aggregates array. Only present if Aggregates were requested.'
  })
  AggregateResults?: AggregateResultOutput[];

  @Field(() => Int, {
    nullable: true,
    description: 'Execution time for aggregate query specifically (in milliseconds). Only present if Aggregates were requested.'
  })
  AggregateExecutionTime?: number;
}

@ObjectType()
export class RunViewGenericResult {
  @Field(() => [RunViewGenericResultRow])
  Results: RunViewGenericResultRow[];

  @Field(() => [String], { nullable: true, description: 'Column names when WireFormat="columnar"' })
  Columns?: string[];

  @Field(() => [Int], { nullable: true, description: 'Primary key column indices into Columns when WireFormat="columnar"' })
  PrimaryKeyColumnIndices?: number[];

  @Field(() => String, { nullable: true, description: 'JSON-encoded 2D tuple array of rows when WireFormat="columnar"' })
  RowsJSON?: string;

  @Field(() => String, { nullable: true, description: 'Entity ID shared by all rows when WireFormat="columnar"' })
  EntityID?: string;

  @Field(() => String, { nullable: true })
  UserViewRunID?: string;

  @Field(() => Int, { nullable: true })
  RowCount: number;

  @Field(() => Int, { nullable: true })
  TotalRowCount: number;

  @Field(() => Boolean, {
    nullable: true,
    description: 'True when the entity row cap (UserViewMaxRows) cut the result short and the caller set no MaxRows; absent when the rows returned are complete or are the requested page.'
  })
  RowLimitApplied?: boolean;

  @Field(() => Int, { nullable: true })
  ExecutionTime: number;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => Boolean, { nullable: false })
  Success: boolean;

  @Field(() => [AggregateResultOutput], {
    nullable: true,
    description: 'Results of aggregate calculations, in same order as input Aggregates array. Only present if Aggregates were requested.'
  })
  AggregateResults?: AggregateResultOutput[];

  @Field(() => Int, {
    nullable: true,
    description: 'Execution time for aggregate query specifically (in milliseconds). Only present if Aggregates were requested.'
  })
  AggregateExecutionTime?: number;
}

@Resolver(RunViewResultRow)
export class RunViewResolver extends ResolverBase {
  @Query(() => RunViewResult)
  async RunViewByName(
    @Arg('input', () => RunViewByNameInput) input: RunViewByNameInput,
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      await this.CheckAPIKeyScopeAuthorization('view:run', input.ViewName, userPayload);
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const sqlStart = performance.now();
      const rawData = await super.RunViewByNameGeneric(input, provider, userPayload, pubSub, this.canPrepareWireView());
      RecordServerTiming('sql', performance.now() - sqlStart);
      if (!rawData) {
        return {
          Results: [],
          Success: false,
          ErrorMessage: `Failed to execute view: ${input.ViewName}`,
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0,
        };
      }

      const viewInfo = (rawData as RunViewResultWithResolvedView)._resolvedViewEntity
        ?? await this.resolveUserViewByName(input.ViewName, provider, userPayload.userRecord);
      const entity = viewInfo ? provider.EntityByID(viewInfo.EntityID) : undefined;
      return this.buildRunViewWireResult(rawData, viewInfo?.EntityID ?? null, entity, input.WireFormat, input.Fields);
    } catch (err) {
      rethrowFieldSecurityDenial(err);
      LogError(err);
      const errorMessage = ViewErrorMessage(err);
      return {
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
      };
    }
  }

  @Query(() => RunViewResult)
  async RunViewByID(
    @Arg('input', () => RunViewByIDInput) input: RunViewByIDInput,
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      await this.CheckAPIKeyScopeAuthorization('view:run', input.ViewID, userPayload);
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const sqlStart = performance.now();
      const rawData = await super.RunViewByIDGeneric(input, provider, userPayload, pubSub, this.canPrepareWireView());
      RecordServerTiming('sql', performance.now() - sqlStart);
      if (!rawData) {
        return {
          Results: [],
          Success: false,
          ErrorMessage: `Failed to execute view with ID: ${input.ViewID}`,
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0,
        };
      }

      const viewInfo = (rawData as RunViewResultWithResolvedView)._resolvedViewEntity
        ?? await this.resolveUserViewByID(input.ViewID, provider, userPayload.userRecord);
      const entity = viewInfo ? provider.EntityByID(viewInfo.EntityID) : undefined;
      return this.buildRunViewWireResult(rawData, viewInfo?.EntityID ?? null, entity, input.WireFormat, input.Fields);
    } catch (err) {
      rethrowFieldSecurityDenial(err);
      LogError(err);
      const errorMessage = ViewErrorMessage(err);
      return {
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
      };
    }
  }

  @Query(() => RunViewResult)
  async RunDynamicView(
    @Arg('input', () => RunDynamicViewInput) input: RunDynamicViewInput,
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      await this.CheckAPIKeyScopeAuthorization('view:run', input.EntityName, userPayload);
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const sqlStart = performance.now();
      const rawData = await super.RunDynamicViewGeneric(input, provider, userPayload, pubSub, this.canPrepareWireView());
      RecordServerTiming('sql', performance.now() - sqlStart);
      if (rawData === null) {
        return {
          Results: [],
          Success: false,
          ErrorMessage: `Failed to execute dynamic view for ${input.EntityName}`,
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0,
        };
      }

      const entity = provider.EntityByName(input.EntityName);
      return this.buildRunViewWireResult(rawData, entity?.ID ?? null, entity, input.WireFormat, input.Fields);
    } catch (err) {
      rethrowFieldSecurityDenial(err);
      LogError(err);
      const errorMessage = ViewErrorMessage(err);
      return {
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
      };
    }
  }

  @Query(() => [RunViewGenericResult])
  async RunViews(
    @Arg('input', () => [RunViewGenericInput]) input: (RunViewByNameInput & RunViewByIDInput & RunDynamicViewInput)[],
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      AssertReadBatchSize(input.length);
      await this.CheckAPIKeyScopeAuthorization('view:batch', '*', userPayload);
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      // Note: RunViewsGeneric returns the core RunViewResult type, not the GraphQL type
      const sqlStart = performance.now();
      const rawData = await super.RunViewsGeneric(input, provider, userPayload, this.canPrepareWireView());
      RecordServerTiming('sql', performance.now() - sqlStart);
      if (!rawData) {
        return input.map(() => ({
          Results: [],
          Success: false,
          ErrorMessage: 'Failed to execute views',
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0,
        }));
      }

      const results: RunViewGenericResult[] = [];
      for (const [index, data] of rawData.entries()) {
        if (!data?.Success) {
          results.push({
            Results: [],
            UserViewRunID: data?.UserViewRunID,
            RowCount: data?.RowCount ?? 0,
            TotalRowCount: data?.TotalRowCount ?? 0,
            ExecutionTime: data?.ExecutionTime ?? 0,
            Success: false,
            ErrorMessage: viewResultMessage(data),
            AggregateResults: this.processAggregateResults(data?.AggregateResults),
            AggregateExecutionTime: data?.AggregateExecutionTime,
          });
          continue;
        }

        // EntityName is backfilled by RunViewsGeneric when ViewID/ViewName was used
        const entity = input[index].EntityName ? provider.EntityByName(input[index].EntityName) : null;
        results.push(this.buildRunViewWireResult(data, entity ? entity.ID : null, entity ?? undefined, input[index].WireFormat, input[index].Fields));
      }

      return results;
    } catch (err) {
      rethrowFieldSecurityDenial(err);
      LogError(err);
      const errorMessage = ViewErrorMessage(err);
      return input.map(() => ({
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
      }));
    }
  }

  @RequireSystemUser()
  @Query(() => RunViewResult)
  async RunViewByNameSystemUser(
    @Arg('input', () => RunViewByNameInput) input: RunViewByNameInput,
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const rawData = await super.RunViewByNameGeneric(input, provider, userPayload, pubSub);
      if (rawData === null) {
        return {
          Results: [],
          Success: false,
          ErrorMessage: `Failed to execute view: ${input.ViewName}`,
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0
        };
      }

      const viewInfo = (rawData as RunViewResultWithResolvedView)._resolvedViewEntity;
      const entity = viewInfo ? provider.EntityByID(viewInfo.EntityID) : provider.EntityByName(input.ViewName);
      const entityId = viewInfo?.EntityID ?? (entity ? entity.ID : null);
      const returnData = this.processRawData(rawData.Results, entityId, entity);
      return {
        Results: returnData,
        UserViewRunID: rawData?.UserViewRunID,
        RowCount: rawData?.RowCount,
        TotalRowCount: rawData?.TotalRowCount,
        RowLimitApplied: rawData?.RowLimitApplied,
        ExecutionTime: rawData?.ExecutionTime,
        Success: rawData?.Success,
        ErrorMessage: viewResultMessage(rawData),
      };
    } catch (err) {
      const errorMessage = ViewErrorMessage(err);
      LogError(err);
      return {
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0
      };
    }
  }

  @RequireSystemUser()
  @Query(() => RunViewResult)
  async RunViewByIDSystemUser(
    @Arg('input', () => RunViewByIDInput) input: RunViewByIDInput,
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const rawData = await super.RunViewByIDGeneric(input, provider, userPayload, pubSub);
      if (rawData === null) {
        return {
          Results: [],
          Success: false,
          ErrorMessage: `Failed to execute view with ID: ${input.ViewID}`,
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0
        };
      }

      const viewInfo = (rawData as RunViewResultWithResolvedView)._resolvedViewEntity
        ?? await this.resolveUserViewByID(input.ViewID, provider, userPayload.userRecord);
      const entity = viewInfo ? provider.EntityByID(viewInfo.EntityID) : undefined;
      const returnData = this.processRawData(rawData.Results, viewInfo?.EntityID ?? null, entity);
      return {
        Results: returnData,
        UserViewRunID: rawData?.UserViewRunID,
        RowCount: rawData?.RowCount,
        TotalRowCount: rawData?.TotalRowCount,
        RowLimitApplied: rawData?.RowLimitApplied,
        ExecutionTime: rawData?.ExecutionTime,
        Success: rawData?.Success,
        ErrorMessage: viewResultMessage(rawData),
      };
    } catch (err) {
      const errorMessage = ViewErrorMessage(err);
      LogError(err);
      return {
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0
      };
    }
  }

  @RequireSystemUser()
  @Query(() => RunViewResult)
  async RunDynamicViewSystemUser(
    @Arg('input', () => RunDynamicViewInput) input: RunDynamicViewInput,
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const rawData = await super.RunDynamicViewGeneric(input, provider, userPayload, pubSub);
      if (rawData === null) {
        return {
          Results: [],
          Success: false,
          ErrorMessage: 'Failed to execute dynamic view',
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0
        };
      }

      const entity = provider.EntityByName(input.EntityName);
      if (!entity) {
        const errorMsg = `Entity ${input.EntityName} not found in metadata`;
        LogError(new Error(errorMsg));
        return {
          Results: [],
          Success: false,
          ErrorMessage: errorMsg,
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0
        };
      }
      const returnData = this.processRawData(rawData.Results, entity.ID, entity);
      return {
        Results: returnData,
        UserViewRunID: rawData?.UserViewRunID,
        RowCount: rawData?.RowCount,
        TotalRowCount: rawData?.TotalRowCount,
        RowLimitApplied: rawData?.RowLimitApplied,
        ExecutionTime: rawData?.ExecutionTime,
        Success: rawData?.Success,
        ErrorMessage: viewResultMessage(rawData),
      };
    } catch (err) {
      const errorMessage = ViewErrorMessage(err);
      LogError(err);
      return {
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0
      };
    }
  }

  @RequireSystemUser()
  @Query(() => [RunViewGenericResult])
  async RunViewsSystemUser(
    @Arg('input', () => [RunViewGenericInput]) input: (RunViewByNameInput & RunViewByIDInput & RunDynamicViewInput)[],
    @Ctx() { providers, userPayload }: AppContext,
    pubSub: PubSubEngine
  ) {
    try {
      AssertReadBatchSize(input.length, userPayload.userRecord);
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
      const rawData = await super.RunViewsGeneric(input, provider, userPayload);
      if (!rawData) {
        return input.map(() => ({
          Results: [],
          Success: false,
          ErrorMessage: 'Failed to execute views',
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 0,
        }));
      }

      const results: RunViewGenericResult[] = [];
      for (const [index, data] of rawData.entries()) {
        if (!data?.Success) {
          results.push({
            Results: [],
            UserViewRunID: data?.UserViewRunID,
            RowCount: data?.RowCount ?? 0,
            TotalRowCount: data?.TotalRowCount ?? 0,
            ExecutionTime: data?.ExecutionTime ?? 0,
            Success: false,
            ErrorMessage: viewResultMessage(data),
            AggregateResults: this.processAggregateResults(data?.AggregateResults),
            AggregateExecutionTime: data?.AggregateExecutionTime,
          });
          continue;
        }

        const entity = input[index].EntityName ? provider.EntityByName(input[index].EntityName) : null;
        if (!entity) {
          const errorMsg = `Entity with name ${input[index].EntityName} not found`;
          LogError(new Error(errorMsg));
          results.push({
            Results: [],
            UserViewRunID: data?.UserViewRunID,
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: data?.ExecutionTime ?? 0,
            Success: false,
            ErrorMessage: errorMsg,
          });
          continue;
        }
        const returnData = this.processRawData(data.Results, entity.ID, entity);

        results.push({
          Results: returnData,
          UserViewRunID: data?.UserViewRunID,
          RowCount: data?.RowCount,
          TotalRowCount: data?.TotalRowCount,
          RowLimitApplied: data?.RowLimitApplied,
          ExecutionTime: data?.ExecutionTime,
          Success: data?.Success,
          ErrorMessage: viewResultMessage(data),
          AggregateResults: this.processAggregateResults(data?.AggregateResults),
          AggregateExecutionTime: data?.AggregateExecutionTime,
        });
      }

      return results;
    } catch (err) {
      rethrowFieldSecurityDenial(err);
      LogError(err);
      const errorMessage = ViewErrorMessage(err);
      return input.map(() => ({
        Results: [],
        Success: false,
        ErrorMessage: errorMessage,
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
      }));
    }
  }

  /**
   * RunViewsWithCacheCheck - Smart cache validation for batch RunViews.
   * For each view, if cacheStatus is provided, the server checks if the cache is current.
   * If current, returns status='current' with no data. If stale, returns status='stale' with fresh data.
   */
  @Query(() => RunViewsWithCacheCheckOutput)
  async RunViewsWithCacheCheck(
    @Arg('input', () => [RunViewWithCacheCheckInput]) input: RunViewWithCacheCheckInput[],
    @Ctx() { providers, userPayload }: AppContext
  ): Promise<RunViewsWithCacheCheckOutput> {
    try {
      // Same scope as RunViews: this is the transport RunViews uses for a CacheLocal batch.
      AssertReadBatchSize(input.length);
      await this.CheckAPIKeyScopeAuthorization('view:batch', '*', userPayload);
      const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });

      // Cast provider to SQLServerDataProvider to access RunViewsWithCacheCheck method
      const sqlProvider = provider as unknown as SQLServerDataProvider;
      if (!sqlProvider.RunViewsWithCacheCheck) {
        throw new Error('Provider does not support RunViewsWithCacheCheck');
      }

      // SECURITY: same GraphQL-boundary clause screen as RunViews, before the provider runs.
      // Isolate per-item screening/validation failures so one bad item in a coalesced batch
      // returns status: 'error' for its own viewIndex instead of failing unrelated sibling views.
      const user = this.GetUserFromPayload(userPayload);
      const validCoreParams: RunViewWithCacheCheckParams[] = [];
      const validIndices: number[] = [];
      const failedByIndex = new Map<number, string>();

      for (let index = 0; index < input.length; index++) {
        const item = input[index];
        try {
          this.screenClientViewClauses(
            {
              extraFilter: item.params.ExtraFilter,
              orderBy: item.params.OrderBy,
              userSearchString: item.params.UserSearchString,
              overrideExcludeFilter: item.params.OverrideExcludeFilter,
              aggregates: item.params.Aggregates,
            },
            provider,
            user,
          );

          const canonicalEntityName = item.params.EntityName && typeof provider.EntityByName === 'function'
            ? (provider.EntityByName(item.params.EntityName)?.Name ?? item.params.EntityName)
            : item.params.EntityName;

          validCoreParams.push({
            params: {
              EntityName: canonicalEntityName,
              ExtraFilter: item.params.ExtraFilter,
              OrderBy: item.params.OrderBy,
              Fields: item.params.Fields,
              UserSearchString: item.params.UserSearchString,
              ExcludeUserViewRunID: item.params.ExcludeUserViewRunID,
              OverrideExcludeFilter: item.params.OverrideExcludeFilter,
              IgnoreMaxRows: item.params.IgnoreMaxRows,
              MaxRows: item.params.MaxRows,
              ForceAuditLog: item.params.ForceAuditLog,
              AuditLogDescription: item.params.AuditLogDescription,
              // entity_object is forced to 'simple', matching RunViewGenericInternal: over the
              // wire the server always returns plain rows (the CLIENT materializes entities),
              // and server-side enforcement (field-security projection) deliberately exempts
              // genuine server-internal entity_object results — a wire caller must never be
              // able to claim that exemption. count_only passes through unchanged.
              ResultType: (item.params.ResultType === 'entity_object' ? 'simple' : (item.params.ResultType || 'simple')) as 'simple' | 'entity_object' | 'count_only',
              StartRow: item.params.StartRow,
              // Forward the aggregate request to the engine (B40) — omitted here as well as in the
              // client's input map, so aggregates never reached InternalRunView on this transport.
              Aggregates: item.params.Aggregates,
              // DataSource must be forwarded on this transport too (same as the InternalRunView/RunViews maps):
              // otherwise a CacheLocal batch's DataSource:'Materialized' request silently reads the live view.
              DataSource: item.params.DataSource,
              AlternateBaseView: item.params.AlternateBaseView,
              IncludeBinaryFields: item.params.IncludeBinaryFields,
              SkipTotalRowCount: item.params.SkipTotalRowCount,
              // BypassCache likewise — the input type (RunDynamicViewInput) has always declared it, and its
              // own description promises "the pre-check cache lookup is skipped". Dropping it here left the
              // provider free to answer a deliberate database read from the server cache.
              BypassCache: item.params.BypassCache,
              AfterKey: item.params.AfterKey
                ? CompositeKey.FromKeyValuePairs(item.params.AfterKey.KeyValuePairs)
                : undefined,
              Parameters: this.sanitizeRunViewParameters(item.params.Parameters),
              Filter: this.parseStructuredRunViewFilter(item.params.Filter),
              TimeZone: userPayload?.TimeZone,
            },
            cacheStatus: item.cacheStatus ? {
              maxUpdatedAt: item.cacheStatus.maxUpdatedAt,
              rowCount: item.cacheStatus.rowCount,
              fieldSecurityKey: item.cacheStatus.fieldSecurityKey ?? undefined,
            } : undefined,
          });
          validIndices.push(index);
        } catch (err: unknown) {
          rethrowFieldSecurityDenial(err);
          LogError(err);
          // Only the clause screen supplies these validation categories. Never echo its SQL fragments.
          const message = err instanceof Error ? err.message : '';
          if (message.startsWith('Invalid ExtraFilter: multiple statements')) {
            failedByIndex.set(index, 'Invalid ExtraFilter: multiple statements are not permitted.');
          } else if (message.startsWith('Invalid ExtraFilter: subquery must use an entity base view')) {
            failedByIndex.set(index, 'Invalid ExtraFilter: subquery must use an entity base view.');
          } else {
            failedByIndex.set(index, ViewErrorMessage(err));
          }
        }
      }

      if (validCoreParams.length === 0 && failedByIndex.size > 0) {
        // Preserve the existing top-level refusal contract for single-item requests while
        // returning per-slot error entries for multi-item coalesced batches so each caller
        // sees its own screening error rather than the first item's message.
        if (input.length === 1) {
          const firstError = failedByIndex.values().next().value ?? 'Unknown error occurred';
          return {
            success: false,
            results: [],
            errorMessage: firstError,
          };
        }
        return {
          success: true,
          results: Array.from(failedByIndex.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([origIndex, errorMessage]) => ({
              viewIndex: origIndex,
              status: 'error',
              Results: undefined,
              differentialData: undefined,
              maxUpdatedAt: undefined,
              rowCount: undefined,
              errorMessage,
            })),
        };
      }

      const response = this.clientSafeCacheCheckResponse(
        await sqlProvider.RunViewsWithCacheCheck(validCoreParams, userPayload.userRecord).catch(err => MarkClientSafeRefusal({
          success: false,
          results: [],
          errorMessage: ClientSafeViewFailure(err).ErrorMessage,
        })),
        validCoreParams.map((p) => p.params.EntityName ?? p.params.ViewName ?? p.params.ViewID),
      );

      // Transform results to include processed data rows (applying API encryption policy on copies)
      const protectRawRows = async (
        entity: EntityInfo,
        rows: object[]
      ): Promise<Record<string, string | number | boolean | Date | Uint8Array | null | undefined>[]> => {
        type RawRow = Record<string, string | number | boolean | Date | Uint8Array | null | undefined>;
        const typedRows = rows as RawRow[];
        if (!typedRows.length || !entity.EncryptedFields.some((field) => !field.AllowDecryptInAPI)) {
          return typedRows;
        }
        const shallowCopies: RawRow[] = typedRows.map((row) => ({ ...row }));
        await this.ArrayFilterEncryptedFieldsForAPI(entity.Name, shallowCopies, user, provider, 'Name');
        return shallowCopies;
      };

      const transformedValidResults: RunViewWithCacheCheckResultOutput[] = await Promise.all(
        response.results.map(async (result, j) => {
          const origIndex = validIndices[result.viewIndex ?? j] ?? validIndices[j] ?? j;
          const inputItem = input[origIndex];
          const entity = inputItem?.params.EntityName ? provider.EntityByName(inputItem.params.EntityName) : undefined;

          // If we have differential data but no entity, that's a configuration error
          if (result.status === 'differential' && result.differentialData && !entity) {
            throw new Error(
              `Entity '${inputItem?.params.EntityName}' not found in provider metadata but server returned differential data. ` +
              `This may indicate a metadata sync issue.`
            );
          }

          if (result.status === 'differential' && result.differentialData && entity) {
            // Apply API encryption filtering before serializing differential rows
            const filteredUpdatedRows = await protectRawRows(entity, result.differentialData.updatedRows as object[]);
            const isColumnar = inputItem.params.WireFormat === 'columnar';
            const serStart = performance.now();
            if (isColumnar) {
              const col = SerializeRowsColumnar(filteredUpdatedRows, entity.ID, entity);
              RecordServerTiming('serialize', performance.now() - serStart);
              return {
                viewIndex: origIndex,
                status: result.status,
                Results: undefined,
                differentialData: {
                  updatedRows: [],
                  Columns: col.Columns,
                  PrimaryKeyColumnIndices: col.PrimaryKeyColumnIndices,
                  RowsJSON: col.RowsJSON,
                  EntityID: col.EntityID ?? undefined,
                  deletedRecordIDs: result.differentialData.deletedRecordIDs,
                },
                maxUpdatedAt: result.maxUpdatedAt,
                rowCount: result.rowCount,
                errorMessage: result.errorMessage,
              };
            }
            const processedUpdatedRows = this.processRawData(
              filteredUpdatedRows,
              entity.ID,
              entity,
              inputItem.params.Fields
            );
            RecordServerTiming('serialize', performance.now() - serStart);
            return {
              viewIndex: origIndex,
              status: result.status,
              Results: undefined,
              differentialData: {
                updatedRows: processedUpdatedRows,
                deletedRecordIDs: result.differentialData.deletedRecordIDs,
              },
              maxUpdatedAt: result.maxUpdatedAt,
              rowCount: result.rowCount,
              errorMessage: result.errorMessage,
            };
          }

          if (result.status === 'stale' && result.results && entity) {
            // Apply API encryption filtering before serializing full refresh rows
            const filteredRows = await protectRawRows(entity, result.results as object[]);
            const isColumnar = inputItem.params.WireFormat === 'columnar';
            const serStart = performance.now();
            if (isColumnar) {
              const col = SerializeRowsColumnar(filteredRows, entity.ID, entity);
              RecordServerTiming('serialize', performance.now() - serStart);
              return {
                viewIndex: origIndex,
                status: result.status,
                Results: undefined,
                Columns: col.Columns,
                PrimaryKeyColumnIndices: col.PrimaryKeyColumnIndices,
                RowsJSON: col.RowsJSON,
                EntityID: col.EntityID ?? undefined,
                differentialData: undefined,
                maxUpdatedAt: result.maxUpdatedAt,
                rowCount: result.rowCount,
                errorMessage: result.errorMessage,
                aggregateResults: this.processAggregateResults(result.aggregateResults),
              };
            }
            const processedRows = this.processRawData(filteredRows, entity.ID, entity, inputItem.params.Fields);
            RecordServerTiming('serialize', performance.now() - serStart);
            return {
              viewIndex: origIndex,
              status: result.status,
              Results: processedRows,
              differentialData: undefined,
              maxUpdatedAt: result.maxUpdatedAt,
              rowCount: result.rowCount,
              errorMessage: result.errorMessage,
              // Same serializer the regular RunView path uses (value → JSON string).
              aggregateResults: this.processAggregateResults(result.aggregateResults),
            };
          }

          return {
            viewIndex: origIndex,
            status: result.status,
            Results: undefined,
            differentialData: undefined,
            maxUpdatedAt: result.maxUpdatedAt,
            rowCount: result.rowCount,
            errorMessage: result.errorMessage,
          };
        })
      );

      const transformedResults: RunViewWithCacheCheckResultOutput[] = failedByIndex.size === 0
        ? transformedValidResults
        : [
            ...transformedValidResults,
            ...Array.from(failedByIndex.entries()).map(([origIndex, errorMessage]) => ({
              viewIndex: origIndex,
              status: 'error',
              Results: undefined,
              differentialData: undefined,
              maxUpdatedAt: undefined,
              rowCount: undefined,
              errorMessage,
            })),
          ].sort((a, b) => a.viewIndex - b.viewIndex);

      return {
        success: response.success,
        results: transformedResults,
        errorMessage: response.errorMessage,
      };
    } catch (err) {
      rethrowFieldSecurityDenial(err);
      const errorMessage = err instanceof AuthorizationError ? "Access denied. This operation requires the 'view:batch' scope." : ViewErrorMessage(err);
      LogError(err);
      return {
        success: false,
        results: [],
        errorMessage,
      };
    }
  }

  /**
   * Replaces provider error text with {@link VIEW_QUERY_FAILED_MESSAGE} after logging it, naming the
   * item's view from `viewLabels` (by `viewIndex`). A client-safe refusal (field-security or read
   * permission) keeps its message.
   */
  private clientSafeCacheCheckResponse(response: RunViewsWithCacheCheckResponse, viewLabels: (string | undefined)[]): RunViewsWithCacheCheckResponse {
    const safe = (message: string | undefined, label: string): string | undefined => {
      if (!message || message === VIEW_QUERY_FAILED_MESSAGE) return message;
      LogError(`RunViewsWithCacheCheck failed for ${label}: ${message}`);
      return VIEW_QUERY_FAILED_MESSAGE;
    };
    const labelFor = (index: number): string => `entity ${viewLabels[index] ?? '(unknown)'}`;
    return {
      ...response,
      errorMessage: IsClientSafeRefusal(response) ? response.errorMessage : safe(response.errorMessage, 'the batch'),
      results: response.results?.map((r) => (r.errorMessage && !IsClientSafeRefusal(r) ? { ...r, errorMessage: safe(r.errorMessage, labelFor(r.viewIndex)) } : r)),
    };
  }

  /** A subclass may need the mapped copies or apply per-request transformations. */
  private canPrepareWireView(): boolean {
    return this.RunViewGenericInternal === RunViewResolver.prototype.RunViewGenericInternal &&
      this.RunViewsGenericInternal === RunViewResolver.prototype.RunViewsGenericInternal &&
      this.buildRunViewWireResult === RunViewResolver.prototype.buildRunViewWireResult &&
      this.processRawData === RunViewResolver.prototype.processRawData;
  }

  /**
   * Formats a provider RunView result into either legacy per-row (`Results`) or compact
   * columnar (`Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`, `EntityID`) wire shape.
   */
  protected buildRunViewWireResult(
    rawData: {
      [MappedViewBody]?: ReturnType<typeof PrepareMappedWireView>;
      Results?: Record<string, unknown>[];
      UserViewRunID?: string;
      RowCount?: number;
      TotalRowCount?: number;
      RowLimitApplied?: boolean;
      ExecutionTime?: number;
      Success?: boolean;
      ErrorMessage?: string;
      AggregateResults?: AggregateResult[];
      AggregateExecutionTime?: number;
    },
    entityId: string | null,
    entity: EntityInfo | undefined,
    wireFormat?: 'row' | 'columnar',
    fields?: string[] | null,
  ): RunViewGenericResult {
    const serStart = performance.now();
    const rows = Array.isArray(rawData?.Results) ? rawData.Results : [];
    const base = {
      UserViewRunID: rawData?.UserViewRunID,
      RowCount: rawData?.RowCount,
      TotalRowCount: rawData?.TotalRowCount,
      RowLimitApplied: rawData?.RowLimitApplied,
      ExecutionTime: rawData?.ExecutionTime,
      Success: rawData?.Success ?? false,
      ErrorMessage: viewResultMessage(rawData),
      AggregateResults: this.processAggregateResults(rawData?.AggregateResults),
      AggregateExecutionTime: rawData?.AggregateExecutionTime,
    };
    if (wireFormat === 'columnar') {
      const body = rawData?.[MappedViewBody]?.Columnar();
      const col = body ? BindColumnarMetadata(body, entityId, entity) : SerializeRowsColumnar(rows, entityId, entity);
      RecordServerTiming('serialize', performance.now() - serStart);
      return {
        ...base,
        Results: [],
        Columns: col.Columns,
        PrimaryKeyColumnIndices: col.PrimaryKeyColumnIndices,
        RowsJSON: col.RowsJSON,
        EntityID: col.EntityID ?? undefined,
      };
    }
    const id = entityId ?? '';
    const encode = (mapped: Record<string, unknown>[]) => this.processRawData(mapped, id, entity as EntityInfo, fields);
    const pkFields = entity?.PrimaryKeys ?? [];
    const returnData = rawData?.[MappedViewBody]?.Rows(entity, encode, (row, data) => ({
      PrimaryKey: this.rowPrimaryKey(row, pkFields), EntityID: id, Data: data,
    })) ?? encode(rows);
    RecordServerTiming('serialize', performance.now() - serStart);
    return {
      ...base,
      Results: returnData,
    };
  }

  private rowPrimaryKey(row: Record<string, unknown>, fields: EntityInfo['PrimaryKeys']): KeyValuePairOutputType[] {
    return fields.map(({ Name }) => ({
      FieldName: Name,
      Value: row[Name] !== null && row[Name] !== undefined ? String(row[Name]) : ''
    }));
  }

  /**
   * A server retains only validated Data under its shared allowance.
   * Standalone callers preserve the legacy per-row identity contract.
   */
  protected processRawData(
    rawData: Record<string, unknown>[],
    entityId: string,
    entityInfo: EntityInfo,
    fields?: string[] | null
  ): RunViewResultRow[] {
    const pkFields = entityInfo?.PrimaryKeys ?? [];
    const hasBinaryFields = entityInfo?.Fields ? entityInfo.Fields.some((f) => f.IsBinaryFieldType) : false;
    const checked = CheckedWireRows(rawData, hasBinaryFields,
      () => this.serializeRawRows(rawData, entityId, pkFields, hasBinaryFields),
      (row, data) => ({ PrimaryKey: this.rowPrimaryKey(row, pkFields), EntityID: entityId, Data: data })
    );
    if (checked) return checked;
    const fieldsKey = CanonicalFieldsKey(fields);
    const cacheKey = fieldsKey.length > 0 ? `${entityId}|${fieldsKey}` : entityId;

    return this.serializeRawRows(rawData, entityId, pkFields, hasBinaryFields, cacheKey);
  }

  private serializeRawRows(
    rawData: Record<string, unknown>[], entityId: string, pkFields: EntityInfo['PrimaryKeys'],
    hasBinaryFields: boolean, cacheKey?: string
  ): RunViewResultRow[] {
    const returnResult: RunViewResultRow[] = [];
    for (let i = 0; i < rawData.length; i++) {
      const row = rawData[i];

      if (cacheKey != null && row !== null && typeof row === 'object' && Object.isFrozen(row)) {
        const cached = FrozenRowSerializationCache.get(row)?.get(cacheKey);
        if (cached) {
          returnResult.push(cached);
          continue;
        }
      }

      const primaryKey = this.rowPrimaryKey(row, pkFields);

      // Binary columns arrive as base64 from the providers; this is the safety net for any
      // row that still holds a byte array, which JSON.stringify would emit as {type,data}.
      // Non-binary entities bypass ReplaceByteArraysWithBase64 entirely to avoid per-row clone allocations.
      const rowForJson = hasBinaryFields ? ReplaceByteArraysWithBase64(row) : row;
      const resultRow: RunViewResultRow = {
        PrimaryKey: primaryKey,
        EntityID: entityId,
        Data: JSON.stringify(rowForJson),
      };

      if (cacheKey != null && row !== null && typeof row === 'object' && Object.isFrozen(row)) {
        let entityMap = FrozenRowSerializationCache.get(row);
        if (!entityMap) {
          entityMap = new Map<string, RunViewResultRow>();
          FrozenRowSerializationCache.set(row, entityMap);
        }
        entityMap.set(cacheKey, resultRow);
      }

      returnResult.push(resultRow);
    }
    return returnResult;
  }

  /**
   * Transform core AggregateResult[] to GraphQL AggregateResultOutput[].
   * Converts the value to a JSON string to preserve type information across GraphQL.
   */
  protected processAggregateResults(aggregateResults: AggregateResult[] | undefined): AggregateResultOutput[] | undefined {
    if (!aggregateResults || aggregateResults.length === 0) {
      return undefined;
    }

    return aggregateResults.map(result => ({
      expression: result.expression,
      alias: result.alias,
      value: result.value !== null && result.value !== undefined
        ? JSON.stringify(result.value)
        : undefined,
      error: result.error && !IsClientSafeRefusal(result) ? VIEW_QUERY_FAILED_MESSAGE : result.error
    }));
  }
}
