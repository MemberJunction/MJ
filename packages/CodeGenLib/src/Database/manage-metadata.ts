import { SQLLiteral } from './declared-columns/field-update-sql';
import { GetDialect } from '@memberjunction/sql-dialect';
import { IsFieldSettingsEntry, MergeSchemaDeclarations, type DeclaringEntity } from './declared-columns/schema-declarations';
import { ParseEntityDeclarations, type EntityConfigurationRow } from './declared-columns/entity-declarations';
import { SQLDialect, SQLServerDialect, PostgreSQLDialect } from '@memberjunction/sql-dialect';
import { CodeGenConnection, CodeGenTransaction, CodeGenQueryResult, CodeGenQueryRow, CodeGenDatabaseProvider, EXCLUDED_USER_AUDIT_ENTITIES, IsExcludedFromUserAuditColumns, MaterializedColumnSpec, SetBaseViewExclusionsPermitted, BaseViewExclusionsPermitted } from './codeGenDatabaseProvider';
import { EscapeSQLLikePattern, ExcludeTableEntry, IsSchemaExcludedByConfig, IsTableExcludedByConfig } from './exclude-tables';
import { AnalyzeQueryForMaterialization, ChooseMaterializationRefreshStrategy, DetectAggregationKeyColumns, MATERIALIZATION_SURROGATE_COLUMN, type ReadFilterSpecEntry } from './materializationAnalysis';
import { EvaluateMaterializationDrift, type MaterializationDriftFacts } from './materializationDrift';
import { ClassifyQueryParameters, BuildHeldValues, type QueryParamDef, type VariantRenderer } from './materializationParamClassifier';
import { BuildBroadRowFilterSQL } from './materializationBroadRender';
import { QueryParameterProcessor, type QueryTemplateInput } from '@memberjunction/query-processor';
// Side-effect import — registers `SQLServerCodeGenProvider` with `MJGlobal.ClassFactory`
// under the `'sqlserver'` key via its `@RegisterClass` decorator. Without this import,
// `ClassFactory.CreateInstance(CodeGenDatabaseProvider, 'sqlserver')` returns nothing
// and the SS code path silently fails.
import './providers/sqlserver/SQLServerCodeGenProvider';
import { configInfo, DbPlatform, EntityPermission, GetSettingValue, MjCoreSchema, OutputDir, ResolveAdditionalSchemaInfoPath } from '../Config/config';
import { ApplicationInfo, CodeNameFromString, EntityFieldExtendedType, EntityFieldInfo, EntityInfo, type EntityConfigurableAtCreationAttribute, ExternalDataSourceReadRouter, ExternalSchemaObject, ExtractActualDefaultValue, FieldCategoryInfo, LogError, LogStatus, Metadata, ParseEntityConfiguration, ResolveTrackUserAuditColumns, ResolveUserAuditColumnsNullable, RunQuerySQLFilterManager, SeverityType, UserInfo, type IEntityConfiguration } from "@memberjunction/core";
import { MJApplicationEntity, MJEntityFieldSchema, MJQueryParameterEntity } from "@memberjunction/core-entities";
import { logError, LogMessage, logStatus, LogWarning, StartSpinner, UpdateSpinner, SucceedSpinner } from "../Misc/status_logging";
import { SQLUtilityBase } from "./sql";
import { ApplyIncludeSchemaScope, FindUnmatchedIncludeSchemas } from "./schema-scope";
import { BuildExcludeSchemasSQLPredicate, EntitiesNotInExcludedSchemas, EntityInCustomBaseViewRefreshScope } from "./schema-filters";
import { BuildHealSchemaRoutineParams, ExpandWildcardExcludeSchemas, GetAuthoredExcludeSchemas, type HealSchemaRoutineParams, SnapshotAuthoredExcludeSchemas } from "./heal-schema-params";
import { JSON_VALIDATOR_CATEGORY_NAME, JSONCheckStore, JSONCheckTranslator, JSONFieldRow, JSONValidatorResult, ResolveJSONCheckValidators } from "./json-check-validators";
import { AdvancedGeneration, EntityDescriptionResult, EntityDisplayNameResult, EntityNameResult, SmartFieldIdentificationResult, FormLayoutResult, VirtualEntityDecorationResult, IsPlausibleEntityName } from "../Misc/advanced_generation";
import { AssessDisplayNameOpacity } from "../Misc/display-name-heuristics";
import { CodeGenReporter } from "../Misc/codegen-reporter";
import {
   ApplySearchableFieldsCap,
   DefaultPredicateFor,
   EntityLevelEnableBlockedReason,
   IsNarrativeFieldName,
   MAX_SEARCHABLE_FIELDS_PER_ENTITY,
   NAME_LIKE_FIELD_NAMES,
   NormalizePredicate,
   NormalizeSmartFieldResultShape,
   SearchPredicate,
} from "./search-guardrails";
import { MapExternalNativeTypeToMJ } from "../Misc/externalTypeMapping";
import { SQLParser } from "@memberjunction/sql-parser";
import { createDisplayName, EscapeSQLString, generatePluralName, IndexByUUID, MJGlobal, NormalizeUUID, RegisterClass, ResolveSingleEntityResourceTarget, SafeJSONParse, stripTrailingChars, UUIDMap, UUIDSet, UUIDsEqual } from "@memberjunction/global";
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';

import * as fs from 'fs';
import path from 'path';
import { CanonicalJSONStringify, DeepEqualJSON } from "../Misc/util";
import { TrimTrailingStatementTerminators } from "../Misc/sql_text";
import { SQLLogging } from "../Misc/sql_logging";
import { DeclaredColumnRun } from './declared-columns/declared-column-run';
import { ViewsWithTableOf } from './declared-columns/computed-moves';
import { FieldPlanFor, PendingFieldFor, type PendingDeclaredField } from './declared-columns/declared-column-pass';
import { ApplyComputedColumns, ApplyFieldSettings, type DeclaredMetadataContext } from './declared-columns/metadata-pass';
import type { FieldRow } from './declared-columns/field-settings';
import { ConfigEntityIndex, DedupeRelatedEntities, DesiredOrganicKey, OrganicKeyNeedsUpdate, OrganicKeyRelatedRowKey, OrganicKeyRelatedRowNeedsUpdate, OrganicKeyRelatedRowValues, OrganicKeyRowKey, OrganicKeyRowValues } from "./organic-key-sync";
import { AIEngine } from "@memberjunction/aiengine";
import { ComputeFieldMetadataUpdate, FieldLockContext } from "./field-metadata-lock";
import { BuildCatalogUniqueKeyColumnsSQL, BuildStoredUniqueKeySetsSQL, BuildUniqueKeySetSyncSQL, DiffUniqueKeySets, GroupUniqueKeyColumns, StoredUniqueKeySet } from "./unique-key-sets";
import {
   BuildEntitiesForIndexSyncSQL,
   BuildEntityFieldsForIndexSyncSQL,
   BuildEntityIndexSyncSQL,
   BuildStoredEntityIndexFieldsSQL,
   BuildStoredEntityIndexesSQL,
   DiffEntityIndexes,
   ResolveDesiredEntityIndexes,
   ResolveProposedEntityIndexes,
   type IndexSyncEntityFieldRef,
   type IndexSyncEntityRef,
   type ProposedIndexInput,
   type StoredEntityIndex,
   type StoredEntityIndexField,
} from "./entity-index-sync";
import {
   BuildPostgreSQLIndexCatalogQuery,
   BuildSQLServerIndexCatalogQuery,
   MapPostgreSQLIndexCatalogRows,
   MapSQLServerIndexCatalogRows,
   type CatalogIndex,
   type PostgreSQLIndexCatalogRow,
   type SQLServerIndexCatalogRow,
} from "@memberjunction/sql-dialect";
import {
   ConfigEntityRef,
   DecideConfigValueListAction,
   DeclaredOrganicKey,
   EntityFieldValueSource,
   FieldKey,
   NormalizeKey,
   NormalizeObjectName,
   OrganicKeyRetractionPlan,
   OrganicKeyStateRow,
   ParseObjectName,
   PlanOrganicKeyRetraction,
   ResolveConfigEntity,
   SelectUndeclaredFields,
} from "./config-retraction";
import {
   TRACKED_FIELD_COLUMNS,
   FieldChangeReason,
   DISPLAYNAME_REOPEN_REASONS,
   TYPE_REOPEN_REASONS,
   EntityFieldSnapshotRow,
   EntityFieldChange,
   diffEntityFieldSnapshots,
} from './entity-field-change-tracking';

export {
   TRACKED_FIELD_COLUMNS,
   FieldChangeReason,
   DISPLAYNAME_REOPEN_REASONS,
   TYPE_REOPEN_REASONS,
   EntityFieldSnapshotRow,
   EntityFieldChange,
   DiffEntityFieldSnapshots, diffEntityFieldSnapshots,
} from './entity-field-change-tracking';


export class ValidatorResult {
   public entityName: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   public fieldName?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
   public sourceCheckConstraint: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   public functionText: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   public functionName: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   public functionDescription: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   /**
    * The ID value in the Generated Codes entity that was created for this validator.
    */
   public generatedCodeId: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   /**
    * The ID for the AI Model that was used to generate the code
    */
   public aiModelID: string = "";  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   public wasGenerated: boolean = true;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
   public success: boolean = false;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * The columns of an IS-A inherited EntityField row that the parent-field sync reads back.
 * Bit columns arrive as boolean, number or string depending on the driver.
 */
type IsAInheritedFieldRow = {
   ID: string;
   IsVirtual: boolean | number;
   Type: string | null;
   Length: number;
   Precision: number;
   Scale: number;
   AllowsNull: boolean;
   AllowUpdateAPI: boolean | number;
   RelatedEntityID: string | null;
   RelatedEntityFieldName: string | null;
   RelatedEntityDisplayType: string | null;
   IncludeRelatedEntityNameFieldInBaseView: boolean | number | string | null;
   AutoUpdateRelatedEntityInfo: boolean | number | string | null;
};

/** A self-referencing FK field considered by the legacy hierarchy seed (#5976). */
type LegacyHierarchyCandidateRow = {
   ID: string;
   EntityID: string;
   Name: string;
   Configuration: string | null;
   EntityName: string;
   SchemaName: string;
   BaseTable: string;
};

/** A field the legacy hierarchy seed will update, with the Configuration JSON to write. */
type LegacyHierarchySeed = {
   Row: LegacyHierarchyCandidateRow;
   Reason: string;
   Configuration: string;
};

/** The relationship columns an IS-A inherited field copies from its parent field (#4569). */
/** An EntityRelationship row as the stale-relationship check reads it (`SELECT *` from the table). */
export type StaleRelationshipCandidate = {
   ID: string;
   EntityID: string;
   RelatedEntityID: string;
   RelatedEntityJoinField: string | null;
   EntityKeyField?: string | null;
   Type: string | null;
   AutoUpdateFromSchema: boolean | number | string | null;
   Entity?: string | null;
   RelatedEntity?: string | null;
};

/** The EntityField columns the stale-relationship check reads. */
export type StaleRelationshipField = {
   EntityID: string;
   Name: string;
   RelatedEntityID: string | null;
};

type InheritedRelatedEntityInfo = {
   RelatedEntityID: string | null;
   RelatedEntityFieldName: string | null;
   RelatedEntityDisplayType: string;
};

/** Shape of a single column returned by view or external-object introspection for virtual/external field sync. */
export interface IntrospectedVirtualField {
   FieldName: string;
   Type: string;
   Length: number | null;
   Precision: number | null;
   Scale: number | null;
   AllowsNull: boolean;
   IsPrimaryKey?: boolean;
}

/** A dialect-quoted SQL statement buffered for transactional commit and post-commit logging. */
interface BufferedSQLStatement {
   Sql: string;
   Description: string;
}

/**
 * Configuration for a soft primary key field in the additionalSchemaInfo config file.
 * Uses PascalCase property names to match MemberJunction naming conventions.
 */
export interface SoftPKFieldConfig {
   FieldName: string;
   Description?: string;
}

/**
 * Configuration for a soft foreign key field in the additionalSchemaInfo config file.
 * Uses PascalCase property names to match MemberJunction naming conventions.
 */
export interface SoftFKFieldConfig {
   FieldName: string;
   SchemaName?: string;
   RelatedTable: string;
   RelatedField: string;
   Description?: string;
}

/**
 * Normalized table configuration extracted from the additionalSchemaInfo config file.
 * Uses PascalCase property names to match MemberJunction naming conventions.
 */
export interface SoftPKFKTableConfig {
   SchemaName: string;
   TableName: string;
   Description?: string;
   PrimaryKey: SoftPKFieldConfig[];
   ForeignKeys: SoftFKFieldConfig[];
}

/**
 * A field the additionalSchemaInfo config declares as a soft foreign key to more than one target.
 * CodeGen skips such a field rather than letting the last declaration win.
 */
export interface SoftFKConflict {
   SchemaName: string;
   TableName: string;
   FieldName: string;
   /** The distinct targets as `schema.table.field`, in file order. */
   Targets: string[];
}

/** A column of the related entity, as far as checking a soft foreign key's target needs it. */
export interface SoftFKTargetField {
   Name: string;
   IsPrimaryKey: boolean;
   IsUnique: boolean;
}

/** Whether a soft foreign key's target column exists, and whether a join on it returns one row. */
export interface SoftFKTargetCheck {
   /** The target column's actual name, or null when the related entity has no such column. */
   ResolvedName: string | null;
   /** True when the target is a single-column primary key or a unique column. */
   IsUnique: boolean;
   /** Why the target is not unique on its own, when it is not. */
   NotUniqueReason?: string;
   /** True when only the field's IsUnique flag, not a primary key, makes the target unique. */
   UniqueByFlagOnly?: boolean;
}

/** One non-primary-key unique index that contains a soft FK's target column. */
export interface SoftFKUniqueIndexMembership {
   /** Key columns in the index, not counting INCLUDE columns. */
   KeyColumnCount: number;
   /** True when the column is only an INCLUDE column of the index. */
   IsIncludedColumn: boolean;
}

/**
 * Configuration for a soft (AI-discovered) value-list field in the additionalSchemaInfo config file.
 * Generated by DBAutoDoc's enum detection and consumed by CodeGen to populate EntityFieldValue rows.
 */
export interface SoftFieldValueListConfig {
   FieldName: string;
   ValueListType: 'List' | 'ListOrUserEntry';
   PossibleValues: string[];
   Description?: string;
   Confidence?: number;
}

/** An EntityFieldValue row as CodeGen loads it to sync a field's value list. */
export interface ExistingEntityFieldValueRow {
   ID: string;
   EntityFieldID: string | number;
   Value: string;
   Sequence: number | string;
   /** Where the row came from (`Check`, `Config` or `Manual`). */
   Source: string;
}

/** A field CodeGen set as a soft foreign key, as the retraction pass loads it (#4535). */
export interface SoftForeignKeyFieldRow {
   EntityID: string;
   EntityName: string;
   SchemaName: string;
   BaseTable: string;
   FieldName: string;
   RelatedEntityName: string | null;
   RelatedSchemaName: string | null;
   RelatedBaseTable: string | null;
}

/** A field holding value-list rows CodeGen wrote from additionalSchemaInfo (#4535). */
export interface ConfigValueListFieldRow {
   EntityID: string;
   EntityName: string;
   SchemaName: string;
   BaseTable: string;
   FieldName: string;
   ConfigValueCount: number;
}

/** What the retraction pass found: removed when `retractRemovedSoftKeys` is on, reported otherwise. */
export interface ConfigRetractionPlan {
   SoftForeignKeys: SoftForeignKeyFieldRow[];
   ValueLists: ConfigValueListFieldRow[];
   OrganicKeys: OrganicKeyRetractionPlan;
   /** Bridge views to drop: the subset of `OrganicKeys.BridgeObjects` that are views and back no entity. */
   BridgeViews: { SchemaName: string; ViewName: string }[];
}

/**
 * Configuration for a virtual entity in the additionalSchemaInfo config file.
 * Virtual entities are backed by SQL views with no physical table.
 */
export interface VirtualEntityConfig {
   /** The name of the SQL view backing this virtual entity */
   ViewName: string;
   /** The schema containing the view */
   SchemaName?: string;
   /** The display name for the entity. If not provided, derived from ViewName */
   EntityName?: string;
   /** Optional description for the entity */
   Description?: string;
   /** Primary key field name(s). If not provided, defaults to 'ID' */
   PrimaryKey?: string[];
   /** Optional soft foreign key definitions for the virtual entity */
   ForeignKeys?: SoftFKFieldConfig[];
}

/**
 * Configuration for a base-view materialization in the additionalSchemaInfo config file
 * (the "no-sprawl convenience case" — materialization plan §2.1/§4.1). Declares a 1:1
 * snapshot of an *existing* entity's base view. Because the shape is identical to the
 * source entity, NO new entity is minted — the existing entity is reused and its RLS
 * applies unchanged (§6.1). CodeGen emits the physical table + wrapper view and attaches
 * an "MJ: Materialized Results" row (SourceType='EntityBaseView') to the existing entity.
 */
export interface MaterializedBaseViewConfig {
   /** Source entity name (preferred). Either this or BaseTable (+ optional SchemaName) must be set. */
   EntityName?: string;
   /** Source base table name — alternative to EntityName when entity names aren't stable yet. */
   BaseTable?: string;
   /** Optional schema for BaseTable lookups (defaults to the MJ core schema). */
   SchemaName?: string;
   /** Optional cron expression for scheduled refresh; omit for manual-only. */
   RefreshSchedule?: string;
   /** Optional note for the selection contract (§8): what this snapshot is good for. */
   IntendedWorkload?: string;
}

/**
 * Configuration for an IS-A (Table-Per-Type) relationship in the additionalSchemaInfo config file.
 * Declares that a child entity inherits from a parent entity. CodeGen sets Entity.ParentID
 * automatically, then manages virtual field records and view JOINs for the inheritance chain.
 */
export interface ISARelationshipConfig {
   /** The entity name of the child (e.g., "AE Meetings"). Can also be the table name if entity names haven't been created yet. */
   ChildEntity: string;
   /** The entity name of the parent (e.g., "AE Products"). Can also be the table name. */
   ParentEntity: string;
   /** Optional schema name for table-name lookups (defaults to MJ core schema if not provided) */
   SchemaName?: string;
}

/**
 * Configuration for setting arbitrary Entity-table attributes on a specific entity,
 * identified by BaseTable + SchemaName. This is processed after entity discovery so
 * any column on the Entity table can be set declaratively from the config file.
 *
 * Example usage in database-metadata-config.json:
 * ```json
 * {
 *   "Entities": [
 *     { "BaseTable": "Person", "SchemaName": "MySchema", "AllowMultipleSubtypes": true },
 *     { "BaseTable": "AuditLog", "SchemaName": "MySchema", "TrackRecordChanges": false }
 *   ]
 * }
 * ```
 */
export interface EntityConfig {
   /** The base table name of the entity */
   BaseTable: string;
   /** The schema containing the base table */
   SchemaName: string;
   /** Any additional Entity-table columns to set, keyed by column name */
   [key: string]: unknown;
}

/**
 * Configuration for a transitive bridge view that CodeGen will create automatically.
 * The view bridges two entities that share an organic key but don't have a direct relationship.
 */
export interface OrganicKeyTransitiveViewConfig {
   /** The name for the view (e.g., "vwSubscriberCampaignSendBridge") */
   Name: string;
   /** The schema to create the view in (defaults to the related entity's schema if not specified) */
   SchemaName?: string;
   /**
    * Raw SQL for the view body (the SELECT statement), written in the target platform's dialect.
    * CodeGen wraps it in the platform's create-or-replace DDL (`CREATE OR ALTER VIEW` on SQL Server,
    * `CREATE OR REPLACE VIEW` on PostgreSQL). On PostgreSQL the body is not auto-quoted, so
    * mixed-case identifiers must be double-quoted.
    */
   SQL: string;
}

/**
 * Configuration for a related entity target within an organic key.
 * Supports both direct field matching and transitive matching via a SQL view.
 */
export interface OrganicKeyRelatedEntityConfig {
   /** Schema of the related entity */
   SchemaName: string;
   /** Table name of the related entity */
   TableName: string;

   // Direct match (mutually exclusive with Transitive* fields)
   /** Field names in the related entity, positionally aligned with the parent key's MatchFieldNames */
   RelatedFieldNames?: string[];

   // Transitive match (mutually exclusive with RelatedFieldNames)
   /** Schema-qualified name of existing bridge view/table, OR auto-populated from TransitiveView config */
   TransitiveObject?: string;
   /** Field names in the transitive object matching the organic key fields */
   TransitiveMatchFieldNames?: string[];
   /** Output field in the transitive object that joins to the related entity */
   TransitiveOutputFieldName?: string;
   /** Field in the related entity that matches TransitiveOutputFieldName */
   RelatedEntityJoinFieldName?: string;
   /** Declarative view definition — CodeGen creates the view and auto-sets TransitiveObject */
   TransitiveView?: OrganicKeyTransitiveViewConfig;

   // Display
   /** Tab/section label override. If omitted, uses the related entity's display name. */
   DisplayName?: string;
   /** Where to render: 'After Field Tabs' (default) or 'Before Field Tabs' */
   DisplayLocation?: 'After Field Tabs' | 'Before Field Tabs';
   /** Ordering within this organic key's related entities (auto-assigned from array index if omitted) */
   Sequence?: number;
}

/**
 * Configuration for an organic key on an entity in the additionalSchemaInfo config file.
 * Organic keys enable cross-entity relationships based on shared business data
 * (email, phone, domain, etc.) rather than foreign key constraints.
 */
export interface OrganicKeyConfig {
   /** Human-readable name for this key (e.g., "Email Match", "Domain Match") */
   Name: string;
   /** Optional description of the key's purpose */
   Description?: string;
   /** Field names on the owning entity that constitute the key */
   MatchFieldNames: string[];
   /** Normalization strategy for comparison. Default: 'LowerCaseTrim' */
   NormalizationStrategy?: 'LowerCaseTrim' | 'Trim' | 'ExactMatch' | 'Custom';
   /** SQL expression template when NormalizationStrategy is 'Custom'. Uses {{FieldName}} placeholder. */
   CustomNormalizationExpression?: string;
   /** Ordering when an entity has multiple organic keys (auto-assigned from array index if omitted) */
   Sequence?: number;
   /** Related entities to show on the form when viewing a record matched by this key */
   RelatedEntities: OrganicKeyRelatedEntityConfig[];
}

/** What the organic-key config pass did, per key. A key is `updated` when it or any of its related rows was written. */
export interface OrganicKeyConfigResult {
   success: boolean;
   createdCount: number;
   updatedCount: number;
   /** Keys whose row and related rows already matched the file: nothing written. */
   unchangedCount: number;
   failedCount: number;
}

/**
 * Base class for managing metadata within the CodeGen system. This class can be sub-classed to extend/override base class functionality. Make sure to use the RegisterClass decorator from the @memberjunction/global package
 * to properly register your subclass with a priority of 1+ to ensure it gets instantiated.
 */
/**
 * Represents a SchemaInfo record loaded from the database, used for resolving
 * entity name prefix/suffix rules from database metadata.
 */
type SchemaInfoRecord = {
   SchemaName: string;
   EntityNamePrefix: string | null;
   EntityNameSuffix: string | null;
};

/**
 * Reason why an entity requires late-phase view regeneration.
 */
export type ViewRegenReason = 'Geocoding' | 'InheritedComputedColumn';

/**
 * Entry in the late-phase view regeneration list.
 */
export interface ViewRegenEntry {
   EntityName: string;
   Reason: ViewRegenReason;
}

/**
 * The schemas the search-flag hygiene pass may touch (#6384). Only what the config authored:
 * `IncludeSchemas` (the run's allow-list, when set) and the authored `excludeSchemas`, never the
 * exclude list compiled from `includeSchemas`, which names every other schema on the database.
 */
export interface SearchFlagHygieneScope {
   /** The run's `includeSchemas`; when non-empty, only these schemas are touched. */
   IncludeSchemas?: string[];
   /** The authored `excludeSchemas` from the config (see `GetAuthoredExcludeSchemas`). */
   AuthoredExclude: string[];
}

export class ManageMetadataBase {

   // ─── Database Provider Infrastructure ─────────────────────────────
   // All platform-specific SQL generation is delegated to the CodeGenDatabaseProvider.
   // The provider is lazily initialized from the dbPlatform() config on first access.

   private _dbProvider: CodeGenDatabaseProvider | null = null;

   /**
    * Returns the CodeGenDatabaseProvider for the current database platform.
    * Lazily initialized from dbPlatform() configuration.
    *
    * Lookup goes through `MJGlobal.ClassFactory` keyed by the platform string,
    * which matches the `@RegisterClass(CodeGenDatabaseProvider, '<platform>')`
    * decorators on the concrete providers (`'sqlserver'`, `'postgresql'`).
    * Mismatched keys silently fall back to the abstract base class — fail loud
    * with an explicit error so a misconfigured platform doesn't ship as a
    * runtime breakage in dialect-specific methods.
    */
   protected get dbProvider(): CodeGenDatabaseProvider {
      if (!this._dbProvider) {
         const platform = DbPlatform();
         const provider = MJGlobal.Instance.ClassFactory.CreateInstance<CodeGenDatabaseProvider>(
            CodeGenDatabaseProvider,
            platform
         );
         // CreateInstance returns the abstract base class on a missed key (it
         // doesn't throw), so disambiguate by constructor identity: anything
         // that's still the bare base means lookup didn't resolve to a real
         // dialect provider for this platform.
         if (!provider || provider.constructor === CodeGenDatabaseProvider) {
            throw new Error(
               `CodeGen provider for dbPlatform='${platform}' not found. Ensure the corresponding ` +
               `provider package is installed and registered via @RegisterClass(CodeGenDatabaseProvider, '${platform}').`
            );
         }
         this._dbProvider = provider;
      }
      return this._dbProvider;
   }

   /**
    * Returns the SQLDialect for the current database platform, derived from the provider.
    */
   protected get dialect(): SQLDialect {
      return this.dbProvider.Dialect;
   }

   /**
    * Quotes a database identifier (column, table, etc.).
    * SQL Server: [name], PostgreSQL: "name"
    */
   protected qi(name: string): string {
      return this.dialect.QuoteIdentifier(name);
   }

   /**
    * Produces a schema-qualified object reference.
    * SQL Server: [schema].[object], PostgreSQL: "schema"."object"
    */
   protected qs(schema: string, object: string): string {
      return this.dialect.QuoteSchema(schema, object);
   }

   /**
    * Returns the current UTC timestamp expression for `TIMESTAMPTZ` / `DATETIMEOFFSET` columns.
    * SQL Server: GETUTCDATE(), PostgreSQL: NOW()
    */
   protected utcNow(): string {
      return this.dbProvider.SpecialDateTimestampUTC;
   }

   /**
    * Returns a boolean literal for the platform.
    * SQL Server: 1/0, PostgreSQL: true/false
    */
   protected boolLit(value: boolean): string {
      return this.dialect.BooleanLiteral(value);
   }

   /**
    * Returns an explicitly-typed UUID literal for the platform.
    * SQL Server: CAST('...' AS uniqueidentifier), PostgreSQL: CAST('...' AS uuid)
    *
    * Needed wherever a UUID literal appears in the SELECT list of an `INSERT ... SELECT`. A bare
    * quoted literal is fine in `INSERT ... VALUES`, where both platforms coerce it to the target
    * column's type — but in the projection of a SELECT, PostgreSQL can resolve an untyped literal
    * to `text` and then refuse to assign it to a `uuid` column. `CAST(x AS y)` is ANSI and settles
    * it on both, with the type name coming from the dialect rather than a platform branch here.
    */
   protected uuidLit(value: string): string {
      return `CAST('${value}' AS ${this.dialect.UuidTypeNames[0]})`;
   }

   /**
    * Quotes mixed-case identifiers in a SQL string for the current platform.
    * Delegates to the database provider's quoteSQLForExecution method.
    */
   protected qsql(sql: string): string {
      return this.dbProvider.quoteSQLForExecution(sql);
   }

   /**
    * Executes a SQL query with automatic identifier quoting for the current platform.
    */
   protected async runQuery(pool: CodeGenConnection, sql: string): Promise<CodeGenQueryResult> {
      return pool.query(this.qsql(sql));
   }

   /**
    * Executes a parameterized SQL query with automatic identifier quoting for the current platform.
    */
   protected async runQueryWithParams(pool: CodeGenConnection, sql: string, params: Record<string, unknown>): Promise<CodeGenQueryResult> {
      return pool.queryWithParams(this.qsql(sql), params);
   }

   /**
    * The `Sequence` expression for every EntityField INSERT CodeGen emits:
    * `(SELECT COALESCE(MAX(Sequence), 0) + 1 FROM EntityField WHERE EntityID = '<id>')`.
    *
    * Evaluated at APPLY time, never a literal. The value is disposable — the run's own
    * spUpdateExistingEntityFieldsFromSchema pass and R__RefreshMetadata renumber every field from
    * the schema — but it must be unique on ANY database in ANY order, because the INSERT is
    * appended verbatim to a migration and Flyway runs every versioned migration before the
    * repeatable renumber. Each INSERT re-evaluates MAX after the one before it, so a batch that
    * executes sequentially in emission order rises in that order (#3670, #4202).
    */
   protected applyTimeEntityFieldSequenceSQL(entityID: string): string {
      // COALESCE is valid on both platforms and is the form the docs and the gate describe.
      return `(SELECT COALESCE(MAX(${this.qi('Sequence')}), 0) + 1 FROM ${this.qs(MjCoreSchema(), 'EntityField')} WHERE ${this.qi('EntityID')} = '${entityID}')`;
   }

   /**
    * Wraps a SELECT query with a row limit.
    * SQL Server: SELECT TOP N ... , PostgreSQL: SELECT ... LIMIT N
    */
   protected selectTop(n: number, selectBody: string, fromAndWhere: string, orderBy?: string): string {
      const limit = this.dialect.LimitClause(n);
      const orderClause = orderBy ? ` ORDER BY ${orderBy}` : '';
      if (limit.prefix) {
         // SQL Server: SELECT TOP N columns FROM ...
         return `SELECT ${limit.prefix} ${selectBody} ${fromAndWhere}${orderClause}`;
      }
      // PostgreSQL: SELECT columns FROM ... LIMIT N
      return `SELECT ${selectBody} ${fromAndWhere}${orderClause} ${limit.suffix}`;
   }

   /**
    * Returns a parenthesized subquery that resolves an entity's ID by its BaseTable + SchemaName.
    * Used in logged SQL to keep INSERT statements portable across databases
    * (avoids hardcoding runtime UUIDs that may differ on a fresh database).
    */
   protected entityIdSubquery(tableName: string, schemaName: string): string {
      const schema = MjCoreSchema();
      return `(${this.selectTop(1, 'ID',
         `FROM ${this.qs(schema, 'vwEntities')} WHERE BaseTable = '${tableName}' AND SchemaName = '${schemaName}'`)})`;
   }

   /**
    * Returns ISNULL/COALESCE expression.
    * Both platforms support COALESCE, but SQL Server also has ISNULL.
    */
   protected coalesce(expr: string, fallback: string): string {
      return this.dialect.IsNull(expr, fallback);
   }

   /**
    * Returns an IIF/CASE expression.
    * SQL Server: IIF(cond, t, f), PostgreSQL: CASE WHEN cond THEN t ELSE f END
    */
   protected iif(condition: string, trueVal: string, falseVal: string): string {
      return this.dialect.IIF(condition, trueVal, falseVal);
   }

   /**
    * Returns the timestamp column type name for this platform.
    * Delegates to the database provider.
    */
   protected get timestampType(): string {
      return this.dbProvider.TimestampType;
   }

   /**
    * Generates a conditional existence check + DROP statement.
    * Delegates to the database provider.
    */
   protected dropIfExists(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION', schema: string, name: string): string {
      return this.dbProvider.dropObjectSQL(objectType, schema, name);
   }

   /**
    * Generates SQL for conditional INSERT (IF NOT EXISTS pattern).
    * Delegates to the database provider.
    */
   protected conditionalInsert(checkQuery: string, insertSQL: string): string {
      return this.dbProvider.conditionalInsertSQL(checkQuery, insertSQL);
   }

   // ─── End Dialect Infrastructure ───────────────────────────────────

   protected _sqlUtilityObject: SQLUtilityBase = MJGlobal.Instance.ClassFactory.CreateInstance<SQLUtilityBase>(SQLUtilityBase)!;
   public get SQLUtilityObject(): SQLUtilityBase {
       return this._sqlUtilityObject;
   }

   /**
    * Cached SchemaInfo records loaded from the database during metadata sync.
    * Used by getNewEntityNameRule() to resolve prefix/suffix from DB metadata.
    */
   private static _schemaInfoRecords: SchemaInfoRecord[] = [];

   private static _newEntityList: string[] = [];
   /**
    * Globally scoped list of entities that have been created during the metadata management process.
    */
   public static get NewEntityList(): string[] {
      return this._newEntityList;
   }
   public static set NewEntityList(value: string[]) {
      this._newEntityList = value;
   }

   /** @deprecated Use {@link NewEntityList}. */
   public static get newEntityList(): string[] {
      return this.NewEntityList;
   }
   /** @deprecated Use {@link NewEntityList}. */
   public static set newEntityList(value: string[]) {
      this.NewEntityList = value;
   }
   private static _modifiedEntityList: string[] = [];
   /**
    * Globally scoped list of entities that have been modified during the metadata management process.
    */
   public static get ModifiedEntityList(): string[] {
      return this._modifiedEntityList;
   }
   public static set ModifiedEntityList(value: string[]) {
      this._modifiedEntityList = value;
   }

   /** @deprecated Use {@link ModifiedEntityList}. */
   public static get modifiedEntityList(): string[] {
      return this.ModifiedEntityList;
   }
   /** @deprecated Use {@link ModifiedEntityList}. */
   public static set modifiedEntityList(value: string[]) {
      this.ModifiedEntityList = value;
   }

   private static _newFieldSet = new Set<string>();
   private static _changedFields = new Map<string, Set<FieldChangeReason>>();
   private static _changedFieldReport: { entityName: string; fieldName: string; reasons: FieldChangeReason[] }[] = [];

   private static fieldKey(entityID: string, name: string): string | null {
      const eid = (entityID ?? '').trim().toLowerCase();
      const fld = (name ?? '').trim().toLowerCase();
      if (!eid || !fld) {
         return null;
      }
      return `${eid}:${fld}`;
   }

   public static RegisterNewField(entityID: string, name: string): void {
      const key = this.fieldKey(entityID, name);
      if (key) {
         this._newFieldSet.add(key);
         this.RegisterFieldShapeChange({ EntityID: entityID });
      }
   }

   private static _fieldShapeChangedEntityIDs = new Set<string>();
   private static _fieldShapeChangedEntityNames = new Set<string>();

   /**
    * Records that an entity's columns changed shape during this run: a field was added or
    * dropped, or its type, length, precision, scale or nullability changed. The saved queries
    * that read such an entity are re-bound after the run's field sync. Give the entity by ID or
    * by name.
    */
   public static RegisterFieldShapeChange(entity: { EntityID?: string | null; EntityName?: string | null }): void {
      const id = (entity.EntityID ?? '').trim().toLowerCase();
      const name = (entity.EntityName ?? '').trim();
      if (id) this._fieldShapeChangedEntityIDs.add(id);
      if (name) this._fieldShapeChangedEntityNames.add(name);
   }

   /** The entities whose fields changed shape during this run, by ID (lower-cased) and by name. */
   public static get FieldShapeChangedEntities(): { IDs: readonly string[]; Names: readonly string[] } {
      return { IDs: [...this._fieldShapeChangedEntityIDs], Names: [...this._fieldShapeChangedEntityNames] };
   }

   /** Forgets the entities {@link RegisterFieldShapeChange} recorded. */
   public static ClearFieldShapeChanges(): void {
      this._fieldShapeChangedEntityIDs.clear();
      this._fieldShapeChangedEntityNames.clear();
   }

   /** @deprecated Use {@link RegisterNewField}. */
   public static registerNewField(entityID: string, name: string): void {
      return this.RegisterNewField(entityID, name);
   }

   public static RegisterFieldChange(entityID: string, name: string, reasons: Iterable<FieldChangeReason>): void {
      const key = this.fieldKey(entityID, name);
      if (key) {
         let set = this._changedFields.get(key);
         if (!set) {
            set = new Set<FieldChangeReason>();
            this._changedFields.set(key, set);
         }
         for (const r of reasons) {
            set.add(r);
         }
      }
   }

   /** @deprecated Use {@link RegisterFieldChange}. */
   public static registerFieldChange(entityID: string, name: string, reasons: Iterable<FieldChangeReason>): void {
      return this.RegisterFieldChange(entityID, name, reasons);
   }

   public static IsFieldNew(entityID: string, name: string): boolean {
      const key = this.fieldKey(entityID, name);
      return key ? this._newFieldSet.has(key) : false;
   }

   /** @deprecated Use {@link IsFieldNew}. */
   public static isFieldNew(entityID: string, name: string): boolean {
      return this.IsFieldNew(entityID, name);
   }

   public static FieldChangeReasons(entityID: string, name: string): ReadonlySet<FieldChangeReason> {
      const key = this.fieldKey(entityID, name);
      const set = key ? this._changedFields.get(key) : undefined;
      return set ?? new Set<FieldChangeReason>();
   }

   /** @deprecated Use {@link FieldChangeReasons}. */
   public static fieldChangeReasons(entityID: string, name: string): ReadonlySet<FieldChangeReason> {
      return this.FieldChangeReasons(entityID, name);
   }

   public static IsDisplayNameReopened(entityID: string, name: string): boolean {
      const reasons = this.FieldChangeReasons(entityID, name);
      for (const r of reasons) {
         if (DISPLAYNAME_REOPEN_REASONS.has(r)) {
            return true;
         }
      }
      return false;
   }

   /** @deprecated Use {@link IsDisplayNameReopened}. */
   public static isDisplayNameReopened(entityID: string, name: string): boolean {
      return this.IsDisplayNameReopened(entityID, name);
   }

   public static IsTypeReopened(entityID: string, name: string): boolean {
      const reasons = this.FieldChangeReasons(entityID, name);
      for (const r of reasons) {
         if (TYPE_REOPEN_REASONS.has(r)) {
            return true;
         }
      }
      return false;
   }

   /** @deprecated Use {@link IsTypeReopened}. */
   public static isTypeReopened(entityID: string, name: string): boolean {
      return this.IsTypeReopened(entityID, name);
   }

   public static get NewFieldCount(): number {
      return this._newFieldSet.size;
   }

   /** @deprecated Use {@link NewFieldCount}. */
   public static get newFieldCount(): number {
      return this.NewFieldCount;
   }

   public static get ChangedFieldCount(): number {
      return this._changedFields.size;
   }

   /** @deprecated Use {@link ChangedFieldCount}. */
   public static get changedFieldCount(): number {
      return this.ChangedFieldCount;
   }

   public static get ChangedFieldReport(): ReadonlyArray<{ entityName: string; fieldName: string; reasons: FieldChangeReason[] }> {
      return this._changedFieldReport;
   }

   /** @deprecated Use {@link ChangedFieldReport}. */
   public static get changedFieldReport(): ReadonlyArray<{ entityName: string; fieldName: string; reasons: FieldChangeReason[] }> {
      return this.ChangedFieldReport;
   }

   public static ClearFieldTracking(): void {
      this._newFieldSet.clear();
      this._changedFields.clear();
      this._changedFieldReport = [];
   }

   /** @deprecated Use {@link ClearFieldTracking}. */
   public static clearFieldTracking(): void {
      return this.ClearFieldTracking();
   }

   /**
    * Takes a snapshot of EntityField rows from vwEntityFields for diffing.
    * Only queries columns in TRACKED_FIELD_COLUMNS (Sequence is excluded).
    */
   protected async snapshotEntityFields(pool: CodeGenConnection, entityIDs?: string[]): Promise<Map<string, EntityFieldSnapshotRow>> {
      const isScoped = entityIDs !== undefined && entityIDs.length > 0;
      const filter = isScoped
         ? `WHERE ${this.qi('EntityID')} IN (${entityIDs!.map(id => `'${id}'`).join(',')})`
         : '';
      const cols = TRACKED_FIELD_COLUMNS.map(c => this.qi(c)).join(', ');
      const sSQL = `SELECT ${this.qi('ID')}, ${this.qi('EntityID')}, ${this.qi('Entity')} AS ${this.qi('EntityName')}, ${this.qi('Name')}, ${cols}
                    FROM ${this.qs(MjCoreSchema(), 'vwEntityFields')}
                    ${filter}`;
      const result = await this.runQuery(pool, sSQL);
      const map = new Map<string, EntityFieldSnapshotRow>();
      if (result && result.recordset) {
         for (const r of result.recordset as EntityFieldSnapshotRow[]) {
            map.set(String(r.ID).toLowerCase(), r);
         }
      }
      return map;
   }

   protected findFieldByName<T extends { Name: string }>(fields: T[], name: string | null | undefined): T | undefined {
      if (!name) return undefined;
      const target = name.trim().toLowerCase();
      return fields.find(f => (f.Name ?? '').trim().toLowerCase() === target);
   }
   private static _deletedEntitySchemaList: string[] = [];
   /**
    * Schemas that lost an entity during this run.
    *
    * Deletion cannot be reported the way new/modified entities are. Those lists carry entity
    * NAMES, which downstream code resolves to a schema by looking the entity up in live
    * metadata — and a deleted entity is, by then, no longer there to look up. So the schema is
    * captured here at deletion time instead.
    *
    * Without this the schema is never marked dirty, its per-schema file is never rebuilt, and
    * the dead class keeps a live `@RegisterClass` registration on disk. The old monolith could
    * not drift this way: it was rewritten in full every run.
    */
   public static get DeletedEntitySchemaList(): string[] {
      return this._deletedEntitySchemaList;
   }

   /** @deprecated Use {@link DeletedEntitySchemaList}. */
   public static get deletedEntitySchemaList(): string[] {
      return this.DeletedEntitySchemaList;
   }
   private static _entitiesRequiringViewRegen: ViewRegenEntry[] = [];
   /**
    * Entities that had late-phase changes requiring their base views to be
    * regenerated after the main SQL generation pass. Each entry includes
    * the reason for regen so downstream logic can apply reason-specific fixups.
    */
   public static get EntitiesRequiringViewRegen(): ViewRegenEntry[] {
      return this._entitiesRequiringViewRegen;
   }
   public static AddEntityRequiringViewRegen(entityName: string, reason: ViewRegenReason): void {
      if (!this._entitiesRequiringViewRegen.some(e => e.EntityName === entityName && e.Reason === reason)) {
         this._entitiesRequiringViewRegen.push({ EntityName: entityName, Reason: reason });
      }
   }
   private static _generatedValidators: ValidatorResult[] = [];
   private static _generatedJSONValidators: JSONValidatorResult[] = [];
   /**
    * Globally scoped translations of the SQL `@CHECK` rules of opted-in JSONTypes, loaded from
    * `__mj.GeneratedCode` (and extended by generation). Consumed when entity subclasses are emitted.
    */
   public static get GeneratedJSONValidators(): JSONValidatorResult[] {
      return this._generatedJSONValidators;
   }
   private static _entitiesWithNewJSONValidators: string[] = [];
   /**
    * Entities bound to a JSONType whose SQL `@CHECK` translation was newly generated this run. Their
    * generated files must be rebuilt even though no column changed, or a full run pays for the
    * translation and then skips emitting it (dirty-schema scoped emit only sees schema changes).
    */
   public static get EntitiesWithNewJSONValidators(): string[] {
      return this._entitiesWithNewJSONValidators;
   }
   /**
    * Globally scoped list of validators that have been generated during the metadata management process.
    */
   public static get GeneratedValidators(): ValidatorResult[] {
      return this._generatedValidators;
   }

   /** @deprecated Use {@link GeneratedValidators}. */
   public static get generatedValidators(): ValidatorResult[] {
      return this.GeneratedValidators;
   }

   private static _softPKFKConfigCache: Record<string, unknown> | null = null;
   private static _softPKFKConfigPath: string = '';
   /**
    * Drops the cached soft PK/FK config so the next {@link getSoftPKFKConfig} call re-reads the
    * additionalSchemaInfo file from disk. REQUIRED for the long-lived in-process (RSU) CodeGen path:
    * the cache is process-static (load-once), which is correct for a one-shot `mj codegen` CLI run but
    * STALE in a long-running MJAPI where RSU rewrites additionalSchemaInfo on every ApplyAll. Without
    * invalidation, a connector's FIRST ApplyAll writes its soft PKs to the file but CodeGen returns the
    * pre-write cached config → "No primary key found" → the entity is never created → no entity map →
    * 0 rows sync until an MJAPI restart. RunInProcess calls this at the start of every run (which always
    * follows RSU's WriteAdditionalSchemaInfo step), so each in-process run sees the freshly-written file.
    * Deterministic + event-driven (no mtime/TOCTOU race). The CLI `Run()` path does not call this, so its
    * load-once-per-process behavior is unchanged.
    */
   public static InvalidateSoftPKFKConfigCache(): void {
      ManageMetadataBase._softPKFKConfigCache = null;
      ManageMetadataBase._softPKFKConfigPath = '';
      ManageMetadataBase._mergedSchemaInfo = null;
   }

   /** Records and IDs for the declared columns whose field rows this run is about to insert. */
   public static PendingDeclaredFields: ReadonlyMap<string, PendingDeclaredField> = new Map();

   public static DeclaredFieldKey(entityID: string, fieldName: string): string {
      return `${NormalizeUUID(entityID)}.${fieldName.toLowerCase()}`;
   }

   private static _entityDeclarations: DeclaringEntity[] = [];
   private static _mergedSchemaInfo: { File: Record<string, unknown> | null; Merged: Record<string, unknown> | null } | null = null;

   /** The `Configuration.AdditionalSchemaInfo` of every entity, as loaded by {@link LoadEntityDeclarations}. */
   public static get EntityDeclarations(): ReadonlyArray<DeclaringEntity> {
      return ManageMetadataBase._entityDeclarations;
   }

   /** Replaces the entity declarations that {@link GetSoftPKFKConfig} merges over the file. */
   public static SetEntityDeclarations(entities: DeclaringEntity[]): void {
      ManageMetadataBase._entityDeclarations = entities;
      ManageMetadataBase._mergedSchemaInfo = null;
   }

   /**
    * Reads every entity's `Configuration.AdditionalSchemaInfo`, so each reader of
    * additionalSchemaInfo sees both places.
    * @returns false when the `Configuration` of an entity outside `excludeSchemas` cannot be read
    */
   public async LoadEntityDeclarations(pool: CodeGenConnection, excludeSchemas: readonly string[]): Promise<boolean> {
      const columns = ['Name', 'SchemaName', 'BaseTable', 'Configuration'].map(c => this.qi(c)).join(', ');
      const sql = `SELECT ${columns} FROM ${this.qs(MjCoreSchema(), 'Entity')} WHERE ${this.qi('Configuration')} IS NOT NULL`;
      const result = await this.runQuery(pool, sql);
      const loaded = ParseEntityDeclarations((result.recordset ?? []) as EntityConfigurationRow[]);
      ManageMetadataBase.SetEntityDeclarations(loaded.Entities);
      const failed = EntitiesNotInExcludedSchemas(loaded.Unreadable, excludeSchemas);
      for (const { Name } of failed) {
         logError(`   Entity ${Name}: Configuration is not valid JSON, so its declarations cannot be read. Fix the value and push it again.`);
      }
      ManageMetadataBase._unreadableDeclarations = loaded.Unreadable.map(e => e.Name);
      return failed.length === 0;
   }

   /** Entities in any schema whose Configuration the last load could not read. */
   private static _unreadableDeclarations: string[] = [];

   /** @deprecated Use {@link InvalidateSoftPKFKConfigCache}. */
   public static invalidateSoftPKFKConfigCache(): void {
      return this.InvalidateSoftPKFKConfigCache();
   }
   /**
    * The schema declarations in force: the additionalSchemaInfo file merged with every entity's
    * `Configuration.AdditionalSchemaInfo`. Null when neither declares anything.
    */
   public static GetSoftPKFKConfig(): Record<string, unknown> | null {
      const file = ManageMetadataBase.GetFileSchemaInfo();
      const path = ResolveAdditionalSchemaInfoPath();
      // A file that is there but cannot be read is a failure, not an empty file.
      if (file === null && path && fs.existsSync(path)) {
         return null;
      }
      const cached = ManageMetadataBase._mergedSchemaInfo;
      if (cached && cached.File === file) {
         return cached.Merged;
      }
      const merged = MergeSchemaDeclarations(file, ManageMetadataBase._entityDeclarations, message => logStatus(`         ${message}`));
      ManageMetadataBase._mergedSchemaInfo = { File: file, Merged: merged };
      return merged;
   }

   /**
    * Loads and caches the additionalSchemaInfo file alone.
    * Cached per process to avoid repeated I/O within a CodeGen run; the in-process (RSU) path calls
    * {@link invalidateSoftPKFKConfigCache} at the start of each run so a rewritten file is picked up.
    */
   public static GetFileSchemaInfo(): Record<string, unknown> | null {
      // Return cached config if path hasn't changed. The path resolves against the mj.config
      // file's directory (or the RSU env override), never the process cwd (#5858).
      const configPath = ResolveAdditionalSchemaInfoPath() ?? '';

      if (this._softPKFKConfigCache !== null && this._softPKFKConfigPath === configPath) {
         return this._softPKFKConfigCache;
      }

      // Cache miss or path changed - reload from disk
      if (!configPath || !fs.existsSync(configPath)) {
         this._softPKFKConfigCache = null;
         this._softPKFKConfigPath = configPath;
         return null;
      }

      try {
         const configContent = fs.readFileSync(configPath, 'utf-8');
         this._softPKFKConfigCache = JSON.parse(configContent);
         this._softPKFKConfigPath = configPath;
         return this._softPKFKConfigCache;
      } catch (e) {
         this._softPKFKConfigCache = null;
         this._softPKFKConfigPath = configPath;
         return null;
      }
   }

   /** @deprecated Use {@link GetSoftPKFKConfig}. */
   public static getSoftPKFKConfig(): Record<string, unknown> | null {
      return this.GetSoftPKFKConfig();
   }

   /**
    * Extracts a flat array of table configs from the config file, handling both formats:
    *   1. Schema-as-key (template format): { "dbo": [{ "TableName": "Orders", ... }] }
    *   2. Flat tables array (legacy format): { "Tables": [{ "SchemaName": "dbo", "TableName": "Orders", ... }] }
    * Returns a normalized array where each entry has SchemaName, TableName, PrimaryKey[], and ForeignKeys[].
    */
   protected extractTablesFromConfig(config: Record<string, unknown>): SoftPKFKTableConfig[] {
      const results: SoftPKFKTableConfig[] = [];

      // Check for flat "Tables" array format first
      if (Array.isArray(config.Tables)) {
         for (const table of config.Tables) {
            const t = table as Record<string, unknown>;
            results.push({
               SchemaName: (t.SchemaName as string) || 'dbo',
               TableName: t.TableName as string,
               PrimaryKey: (t.PrimaryKey as SoftPKFieldConfig[]) || [],
               ForeignKeys: (t.ForeignKeys as SoftFKFieldConfig[]) || [],
            });
         }
         return results;
      }

      // Schema-as-key format: iterate over keys, skip metadata and special section keys
      const metadataKeys = new Set(['$schema', 'description', 'version', 'VirtualEntities', 'ISARelationships', 'Entities', 'Tables', 'Schemas']);
      for (const key of Object.keys(config)) {
         if (metadataKeys.has(key)) continue;

         const schemaName = key;
         const tables = config[key];
         if (!Array.isArray(tables)) continue;

         for (const table of tables) {
            const t = table as Record<string, unknown>;
            results.push({
               SchemaName: schemaName,
               TableName: t.TableName as string,
               PrimaryKey: (t.PrimaryKey as SoftPKFieldConfig[]) || [],
               ForeignKeys: (t.ForeignKeys as SoftFKFieldConfig[]) || [],
            });
         }
      }

      return results;
   }

   /**
    * Extracts VirtualEntities array from the additionalSchemaInfo config file.
    * The config may contain a top-level "VirtualEntities" key with an array of
    * virtual entity definitions.
    */
   protected extractVirtualEntitiesFromConfig(config: Record<string, unknown>): VirtualEntityConfig[] {
      const virtualEntities = config.VirtualEntities;
      if (!Array.isArray(virtualEntities)) return [];

      return virtualEntities.map((ve: Record<string, unknown>) => ({
         ViewName: ve.ViewName as string,
         SchemaName: (ve.SchemaName as string) || undefined,
         EntityName: (ve.EntityName as string) || undefined,
         Description: (ve.Description as string) || undefined,
         PrimaryKey: Array.isArray(ve.PrimaryKey) ? (ve.PrimaryKey as string[]) : undefined,
         ForeignKeys: Array.isArray(ve.ForeignKeys) ? (ve.ForeignKeys as SoftFKFieldConfig[]) : undefined,
      }));
   }

   /**
    * Schema a VirtualEntities entry resolves to when it names none. Same default as table entries.
    */
   protected resolveVirtualEntitySchema(ve: VirtualEntityConfig): string {
      const schema = ve.SchemaName?.trim();
      return schema && schema.length > 0 ? schema : 'dbo';
   }

   /**
    * VirtualEntities entries that declare keys, in the table-entry shape the soft key writer consumes.
    * A virtual entity stores its view name in BaseTable, so the existing SchemaName + BaseTable lookup applies.
    */
   protected virtualEntityConfigsAsTableConfigs(config: Record<string, unknown>): SoftPKFKTableConfig[] {
      return this.extractVirtualEntitiesFromConfig(config)
         .filter(ve => (ve.PrimaryKey?.length ?? 0) > 0 || (ve.ForeignKeys?.length ?? 0) > 0)
         .map(ve => ({
            SchemaName: this.resolveVirtualEntitySchema(ve),
            TableName: ve.ViewName,
            Description: ve.Description,
            PrimaryKey: (ve.PrimaryKey ?? []).map(fieldName => ({ FieldName: fieldName })),
            ForeignKeys: ve.ForeignKeys ?? [],
         }));
   }

   /**
    * Extracts the MaterializedBaseViews array from the additionalSchemaInfo config file.
    * Each entry declares a 1:1 base-view materialization of an existing entity (plan §4.1).
    */
   protected extractMaterializedBaseViewsFromConfig(config: Record<string, unknown>): MaterializedBaseViewConfig[] {
      const decls = config.MaterializedBaseViews;
      if (!Array.isArray(decls)) return [];

      return decls.map((d: Record<string, unknown>) => ({
         EntityName: (d.EntityName as string) || undefined,
         BaseTable: (d.BaseTable as string) || undefined,
         SchemaName: (d.SchemaName as string) || undefined,
         RefreshSchedule: (d.RefreshSchedule as string) || undefined,
         IntendedWorkload: (d.IntendedWorkload as string) || undefined,
      }));
   }

   /**
    * Extracts ISARelationships array from the additionalSchemaInfo config file.
    * The config may contain a top-level "ISARelationships" key with an array of
    * parent-child relationship definitions.
    */
   protected extractISARelationshipsFromConfig(config: Record<string, unknown>): ISARelationshipConfig[] {
      const relationships = config.ISARelationships;
      if (!Array.isArray(relationships)) return [];

      return relationships.map((rel: Record<string, unknown>) => ({
         ChildEntity: rel.ChildEntity as string,
         ParentEntity: rel.ParentEntity as string,
         SchemaName: (rel.SchemaName as string) || undefined,
      }));
   }

   /**
    * Extracts the top-level "Entities" array from the additionalSchemaInfo config file.
    * Each entry identifies an entity by BaseTable + SchemaName and declares arbitrary
    * Entity-table attributes to set (e.g., AllowMultipleSubtypes, TrackRecordChanges).
    */
   protected extractEntitiesFromConfig(config: Record<string, unknown>): EntityConfig[] {
      const entities = config.Entities;
      if (!Array.isArray(entities)) return [];

      return entities
         .filter((e: Record<string, unknown>) => typeof e.BaseTable === 'string' && typeof e.SchemaName === 'string')
         .map((e: Record<string, unknown>) => ({ ...e, BaseTable: e.BaseTable as string, SchemaName: e.SchemaName as string }));
   }

   /**
    * Extracts organic key configurations from the additionalSchemaInfo config file.
    * Walks all schema-keyed table arrays and collects OrganicKeys arrays with their
    * owning schema and table name. A related entity listed twice under one key (same schema and
    * table) keeps only its last entry, which is what each duplicate overwriting the stored row left
    * behind (#3815).
    * @param warnOnDuplicates log one warning per dropped duplicate (the writing pass sets it; the
    * retraction pass reads the same file and would repeat them)
    */
   protected extractOrganicKeysFromConfig(config: Record<string, unknown>, warnOnDuplicates: boolean = false): { SchemaName: string; TableName: string; OrganicKeys: OrganicKeyConfig[] }[] {
      const results: { SchemaName: string; TableName: string; OrganicKeys: OrganicKeyConfig[] }[] = [];

      for (const [key, value] of Object.entries(config)) {
         // Skip top-level non-schema keys (ISARelationships, VirtualEntities, Entities)
         if (!Array.isArray(value)) continue;
         if (['ISARelationships', 'VirtualEntities', 'Entities'].includes(key)) continue;

         const schemaName = key;
         for (const tableConfig of value as Record<string, unknown>[]) {
            if (!tableConfig.TableName || !Array.isArray(tableConfig.OrganicKeys)) continue;

            const organicKeys: OrganicKeyConfig[] = (tableConfig.OrganicKeys as Record<string, unknown>[]).map((ok, okIndex) => ({
               Name: ok.Name as string,
               Description: (ok.Description as string) || undefined,
               MatchFieldNames: ok.MatchFieldNames as string[],
               NormalizationStrategy: (ok.NormalizationStrategy as OrganicKeyConfig['NormalizationStrategy']) || 'LowerCaseTrim',
               CustomNormalizationExpression: (ok.CustomNormalizationExpression as string) || undefined,
               Sequence: (ok.Sequence as number) ?? okIndex,
               RelatedEntities: Array.isArray(ok.RelatedEntities)
                  ? (ok.RelatedEntities as Record<string, unknown>[]).map((re, reIndex) => ({
                     SchemaName: re.SchemaName as string,
                     TableName: re.TableName as string,
                     RelatedFieldNames: re.RelatedFieldNames as string[] | undefined,
                     TransitiveObject: re.TransitiveObject as string | undefined,
                     TransitiveMatchFieldNames: re.TransitiveMatchFieldNames as string[] | undefined,
                     TransitiveOutputFieldName: re.TransitiveOutputFieldName as string | undefined,
                     RelatedEntityJoinFieldName: re.RelatedEntityJoinFieldName as string | undefined,
                     TransitiveView: re.TransitiveView as OrganicKeyTransitiveViewConfig | undefined,
                     DisplayName: re.DisplayName as string | undefined,
                     DisplayLocation: (re.DisplayLocation as OrganicKeyRelatedEntityConfig['DisplayLocation']) || 'After Field Tabs',
                     Sequence: (re.Sequence as number) ?? reIndex,
                  }))
                  : [],
            }));

            for (const ok of organicKeys) {
               const { Kept, Dropped } = DedupeRelatedEntities(ok.RelatedEntities);
               ok.RelatedEntities = Kept;
               if (warnOnDuplicates) {
                  for (const dup of Dropped) {
                     LogWarning(`    > Organic key "${ok.Name}" on ${schemaName}.${tableConfig.TableName}: related entity "${dup.SchemaName}.${dup.TableName}" is listed more than once — using its last entry`);
                  }
               }
            }

            results.push({ SchemaName: schemaName, TableName: tableConfig.TableName as string, OrganicKeys: organicKeys });
         }
      }

      return results;
   }

   /**
    * Extracts value-list field configurations from the additionalSchemaInfo config file.
    * Walks schema → tables → table.Fields[] and returns a map keyed by "schema.table".
    */
   protected extractFieldValueLists(config: Record<string, unknown>): Map<string, SoftFieldValueListConfig[]> {
      const results = new Map<string, SoftFieldValueListConfig[]>();

      // Check flat "Tables" array format
      if (Array.isArray(config.Tables)) {
         for (const table of config.Tables as Record<string, unknown>[]) {
            this.extractFieldsFromTableEntry(
               (table.SchemaName as string) || 'dbo',
               table.TableName as string,
               table,
               results
            );
         }
         return results;
      }

      // Schema-as-key format
      const metadataKeys = new Set(['$schema', 'description', 'version', 'VirtualEntities', 'ISARelationships', 'Entities', 'Tables', 'Schemas']);
      for (const [key, value] of Object.entries(config)) {
         if (metadataKeys.has(key)) continue;
         if (!Array.isArray(value)) continue;

         for (const table of value as Record<string, unknown>[]) {
            this.extractFieldsFromTableEntry(key, table.TableName as string, table, results);
         }
      }

      return results;
   }

   /**
    * Extracts Fields[] entries from a single table config entry and adds them to the results map.
    */
   private extractFieldsFromTableEntry(
      schemaName: string,
      tableName: string,
      tableConfig: Record<string, unknown>,
      results: Map<string, SoftFieldValueListConfig[]>
   ): void {
      // `Fields` also holds field settings (`{ Name, Field }`), which are not value lists.
      const fields = Array.isArray(tableConfig.Fields) ? tableConfig.Fields.filter(f => !IsFieldSettingsEntry(f)) : [];
      if (fields.length === 0) return;

      const key = `${schemaName}.${tableName}`;
      const fieldConfigs: SoftFieldValueListConfig[] = fields.map((f: Record<string, unknown>) => ({
         FieldName: f.FieldName as string,
         ValueListType: (f.ValueListType as 'List' | 'ListOrUserEntry') || 'List',
         PossibleValues: (f.PossibleValues as string[]) || [],
         Description: (f.Description as string) || undefined,
         Confidence: (f.Confidence as number) || undefined,
      }));

      results.set(key, fieldConfigs);
   }

   /**
    * Processes organic key configurations from additionalSchemaInfo.
    * For each configured organic key:
    * 1. Creates transitive bridge views if TransitiveView is defined
    * 2. Upserts EntityOrganicKey records (matched on EntityID + Name), stamped `Source = 'Config'`:
    *    the file now owns a key it declares, which is what lets a later run retract it (#4535)
    * 3. Upserts EntityOrganicKeyRelatedEntity records (matched on EntityOrganicKeyID + RelatedEntityID)
    *
    * Entities and existing rows are read once up front, and a row is written only when it differs
    * from the file, so a run over unchanged config issues three reads and no writes (#3815).
    * All SQL is executed AND logged via LogSQLAndExecute for complete CI/CD traceability.
    * Must run AFTER entities are created.
    */
   protected async processOrganicKeyConfig(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<OrganicKeyConfigResult> {
      const result: OrganicKeyConfigResult = { success: true, createdCount: 0, updatedCount: 0, unchangedCount: 0, failedCount: 0 };
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return result;

      const allOrganicKeys = this.extractOrganicKeysFromConfig(config as Record<string, unknown>, true)
         .filter(tc => this.isSchemaInScope(tc.SchemaName, excludeSchemas));
      if (allOrganicKeys.length === 0) return result;

      const entities = new ConfigEntityIndex(await this.loadEntityRefsForRetraction(pool));
      const existingKeys = await this.loadOrganicKeyRows(pool);
      const existingRelated = await this.loadOrganicKeyRelatedRows(pool);

      const progress = this.organicKeyProgressReporter(allOrganicKeys);

      for (const tableConfig of allOrganicKeys) {
         const owner = entities.Resolve(tableConfig.SchemaName, tableConfig.TableName);
         if (!owner) {
            // Every key declared on this table goes unapplied, so each one counts as a failure.
            result.failedCount += tableConfig.OrganicKeys.length;
            logError(`    > Organic keys config: entity "${tableConfig.SchemaName}.${tableConfig.TableName}" not found — skipping its ${tableConfig.OrganicKeys.length} organic key(s)`);
            for (const okConfig of tableConfig.OrganicKeys) {
               progress(okConfig.RelatedEntities.length);
            }
            continue;
         }

         for (const okConfig of tableConfig.OrganicKeys) {
            try {
               const outcome = await this.applyOrganicKey(pool, entities, tableConfig, owner, okConfig, existingKeys, existingRelated);
               if (outcome === 'failed') result.failedCount++;
               else if (outcome === 'created') result.createdCount++;
               else if (outcome === 'updated') result.updatedCount++;
               else result.unchangedCount++;
            } catch (err) {
               // Keep going so one bad key doesn't block the others — but count it: a key that failed
               // here (bridge-view DDL the database rejected, a refused view drop, …) is missing from
               // the database, and the run must not report success for it.
               result.failedCount++;
               const errMessage = err instanceof Error ? err.message : String(err);
               logError(`    > Organic key config: Failed to process "${okConfig.Name}" on ${owner.Name}: ${errMessage}`);
            }
            progress(okConfig.RelatedEntities.length);
         }
      }

      result.success = result.failedCount === 0;
      return result;
   }

   /** Every this many (key, related entity) pairs, the organic-key pass logs one progress line. */
   private static readonly organicKeyProgressInterval = 250;

   /** Returns a callback that counts processed pairs and logs a line each time a multiple of the interval is crossed. */
   private organicKeyProgressReporter(allOrganicKeys: { OrganicKeys: OrganicKeyConfig[] }[]): (pairs: number) => void {
      const total = allOrganicKeys.reduce((sum, t) => sum + t.OrganicKeys.reduce((s, ok) => s + ok.RelatedEntities.length, 0), 0);
      const interval = ManageMetadataBase.organicKeyProgressInterval;
      let processed = 0;
      return (pairs: number) => {
         const before = processed;
         processed += pairs;
         if (Math.floor(processed / interval) > Math.floor(before / interval)) {
            logStatus(`    > Organic keys: processed ${processed}/${total} organic key relationships`);
         }
      };
   }

   /**
    * Applies one organic key: bridge views, the key row, then its related-entity rows. Rows already
    * matching the file are left alone. The maps are updated with what was written, so a key the file
    * declares twice is compared against this run's write rather than inserted again.
    */
   private async applyOrganicKey(
      pool: CodeGenConnection,
      entities: ConfigEntityIndex,
      tableConfig: { SchemaName: string; TableName: string },
      owner: ConfigEntityRef,
      okConfig: OrganicKeyConfig,
      existingKeys: Map<string, OrganicKeyRowValues>,
      existingRelated: Map<string, OrganicKeyRelatedRowValues>,
   ): Promise<'created' | 'updated' | 'unchanged' | 'failed'> {
      const schema = MjCoreSchema();
      const ownerEntityName = owner.Name;

      // Resolve every related entity BEFORE writing anything for this key. Step 1 creates
      // bridge views (in the database and the migration log) and step 2 records the key, so
      // discovering a missing related entity in step 3 would leave an orphan view and a key
      // with a mapping missing.
      const relatedEntities = this.resolveOrganicKeyRelatedEntities(entities, okConfig);
      if (!relatedEntities) {
         return 'failed';
      }

      // Step 1: Create transitive views if defined
      for (const re of okConfig.RelatedEntities) {
         if (re.TransitiveView) {
            const viewSchema = re.TransitiveView.SchemaName || re.SchemaName;
            const viewFullName = `${viewSchema}.${re.TransitiveView.Name}`;

            const viewSQL = this.dbProvider.generateCreateOrReplaceViewSQL(viewSchema, re.TransitiveView.Name, re.TransitiveView.SQL);
            // T-SQL requires CREATE [OR ALTER] VIEW to be the ONLY statement in its batch — first as
            // well as last — and the metadata DML logged just before it (entity-config UPDATEs, the
            // previous key's INSERTs) has no trailing GO. requiresOwnBatch puts the provider's
            // separator on both sides in the migration file ('' on PostgreSQL: nothing is added).
            await this.logSQLAndExecute(pool, viewSQL,
               `Create transitive bridge view ${viewFullName} for organic key "${okConfig.Name}" on ${ownerEntityName}`,
               false, true, this.dbProvider.BatchSeparator, true);

            // Auto-populate TransitiveObject from the view definition
            re.TransitiveObject = viewFullName;
         }
      }

      // Step 2: Upsert EntityOrganicKey (match on EntityID + Name)
      const matchFieldNames = okConfig.MatchFieldNames.join(',');
      const desiredKey: DesiredOrganicKey = {
         MatchFieldNames: matchFieldNames,
         NormalizationStrategy: okConfig.NormalizationStrategy || 'LowerCaseTrim',
         CustomNormalizationExpression: okConfig.CustomNormalizationExpression || undefined,
         Description: okConfig.Description || undefined,
         Sequence: okConfig.Sequence ?? 0,
         Status: 'Active',
         Source: 'Config',
      };
      const keyRowKey = OrganicKeyRowKey(owner.ID, okConfig.Name);
      const existingKey = existingKeys.get(keyRowKey);
      let keyCreated = false;
      let wroteAny = false;

      if (existingKey) {
         if (OrganicKeyNeedsUpdate(existingKey, desiredKey)) {
            const organicKeyId = existingKey.ID ?? await this.lookupOrganicKeyId(pool, owner.ID, okConfig.Name);
            const updateSQL = `UPDATE ${this.qs(schema, 'EntityOrganicKey')} SET
               MatchFieldNames = '${matchFieldNames}',
               NormalizationStrategy = '${desiredKey.NormalizationStrategy}',
               ${okConfig.CustomNormalizationExpression ? `CustomNormalizationExpression = '${okConfig.CustomNormalizationExpression.replace(/'/g, "''")}',` : ''}
               ${okConfig.Description ? `Description = '${okConfig.Description.replace(/'/g, "''")}',` : ''}
               Sequence = ${desiredKey.Sequence},
               Status = 'Active',
               Source = 'Config'
               WHERE ID = '${organicKeyId}'`;
            await this.logSQLAndExecute(pool, updateSQL,
               `Update organic key "${okConfig.Name}" on ${ownerEntityName}`);
            wroteAny = true;
            logStatus(`    > Organic key: Updated "${okConfig.Name}" on ${ownerEntityName}`);
            existingKeys.set(keyRowKey, {
               ...existingKey,
               ...desiredKey,
               ID: organicKeyId,
               CustomNormalizationExpression: desiredKey.CustomNormalizationExpression ?? existingKey.CustomNormalizationExpression,
               Description: desiredKey.Description ?? existingKey.Description,
            });
         }
      } else {
         // Insert new — use entity-lookup subquery so the logged SQL is portable across databases
         const ownerSubquery = this.entityIdSubquery(tableConfig.TableName, tableConfig.SchemaName);
         const insertSQL = `INSERT INTO ${this.qs(schema, 'EntityOrganicKey')}
            (EntityID, Name, ${okConfig.Description ? 'Description, ' : ''}MatchFieldNames, NormalizationStrategy, ${okConfig.CustomNormalizationExpression ? 'CustomNormalizationExpression, ' : ''}Sequence, Status, Source)
            VALUES (${ownerSubquery}, '${okConfig.Name}', ${okConfig.Description ? `'${okConfig.Description.replace(/'/g, "''")}', ` : ''}'${matchFieldNames}', '${desiredKey.NormalizationStrategy}', ${okConfig.CustomNormalizationExpression ? `'${okConfig.CustomNormalizationExpression.replace(/'/g, "''")}', ` : ''}${desiredKey.Sequence}, 'Active', 'Config')`;
         await this.logSQLAndExecute(pool, insertSQL,
            `Insert organic key "${okConfig.Name}" on ${ownerEntityName}`);
         keyCreated = true;
         logStatus(`    > Organic key: Created "${okConfig.Name}" on ${ownerEntityName}`);
         existingKeys.set(keyRowKey, {
            ...desiredKey,
            ID: null,
            CustomNormalizationExpression: desiredKey.CustomNormalizationExpression ?? null,
            Description: desiredKey.Description ?? null,
         });
      }

      // Step 3: Upsert EntityOrganicKeyRelatedEntity for each related entity
      for (const { config: reConfig, entity: relEntity } of relatedEntities) {
         const relEntityName = relEntity.Name;
         const isDirect = !!reConfig.RelatedFieldNames && reConfig.RelatedFieldNames.length > 0;
         const desiredRel: Omit<OrganicKeyRelatedRowValues, 'ID'> = {
            RelatedEntityFieldNames: isDirect ? reConfig.RelatedFieldNames!.join(',') : null,
            TransitiveObjectName: reConfig.TransitiveObject || null,
            TransitiveObjectMatchFieldNames: reConfig.TransitiveMatchFieldNames ? reConfig.TransitiveMatchFieldNames.join(',') : null,
            TransitiveObjectOutputFieldName: reConfig.TransitiveOutputFieldName || null,
            RelatedEntityJoinFieldName: reConfig.RelatedEntityJoinFieldName || null,
            DisplayName: reConfig.DisplayName || null,
            DisplayLocation: reConfig.DisplayLocation || 'After Field Tabs',
            Sequence: reConfig.Sequence ?? 0,
         };
         const relRowKey = OrganicKeyRelatedRowKey(owner.ID, okConfig.Name, relEntity.ID);
         const existingRel = existingRelated.get(relRowKey);
         const lit = (value: string | null) => (value ? `'${value}'` : 'NULL');
         const displayNameLit = desiredRel.DisplayName ? `'${desiredRel.DisplayName.replace(/'/g, "''")}'` : 'NULL';

         if (existingRel) {
            if (!OrganicKeyRelatedRowNeedsUpdate(existingRel, desiredRel)) {
               continue;
            }
            const relId = existingRel.ID ?? await this.lookupOrganicKeyRelatedId(pool, owner.ID, okConfig.Name, relEntity.ID);
            const updateRelSQL = `UPDATE ${this.qs(schema, 'EntityOrganicKeyRelatedEntity')} SET
               RelatedEntityFieldNames = ${lit(desiredRel.RelatedEntityFieldNames)},
               TransitiveObjectName = ${lit(desiredRel.TransitiveObjectName)},
               TransitiveObjectMatchFieldNames = ${lit(desiredRel.TransitiveObjectMatchFieldNames)},
               TransitiveObjectOutputFieldName = ${lit(desiredRel.TransitiveObjectOutputFieldName)},
               RelatedEntityJoinFieldName = ${lit(desiredRel.RelatedEntityJoinFieldName)},
               DisplayName = ${displayNameLit},
               DisplayLocation = '${desiredRel.DisplayLocation}',
               Sequence = ${desiredRel.Sequence}
               WHERE ID = '${relId}'`;
            await this.logSQLAndExecute(pool, updateRelSQL,
               `Update organic key related entity: "${okConfig.Name}" → ${relEntityName}`);
            existingRelated.set(relRowKey, { ...desiredRel, ID: relId });
         } else {
            // Use subqueries for FK references so the logged SQL is portable across databases
            const ownerSubquery = this.entityIdSubquery(tableConfig.TableName, tableConfig.SchemaName);
            const organicKeySubquery = `(SELECT ID FROM ${this.qs(schema, 'EntityOrganicKey')} WHERE EntityID = ${ownerSubquery} AND Name = '${okConfig.Name}')`;
            const relEntitySubquery = this.entityIdSubquery(reConfig.TableName, reConfig.SchemaName);
            const insertRelSQL = `INSERT INTO ${this.qs(schema, 'EntityOrganicKeyRelatedEntity')}
               (EntityOrganicKeyID, RelatedEntityID, RelatedEntityFieldNames,
                TransitiveObjectName, TransitiveObjectMatchFieldNames, TransitiveObjectOutputFieldName, RelatedEntityJoinFieldName,
                DisplayName, DisplayLocation, Sequence)
               VALUES (${organicKeySubquery}, ${relEntitySubquery},
                ${lit(desiredRel.RelatedEntityFieldNames)},
                ${lit(desiredRel.TransitiveObjectName)},
                ${lit(desiredRel.TransitiveObjectMatchFieldNames)},
                ${lit(desiredRel.TransitiveObjectOutputFieldName)},
                ${lit(desiredRel.RelatedEntityJoinFieldName)},
                ${displayNameLit},
                '${desiredRel.DisplayLocation}',
                ${desiredRel.Sequence})`;
            await this.logSQLAndExecute(pool, insertRelSQL,
               `Insert organic key related entity: "${okConfig.Name}" → ${relEntityName}`);
            existingRelated.set(relRowKey, { ...desiredRel, ID: null });
         }
         wroteAny = true;
         logStatus(`    > Organic key "${okConfig.Name}": ${existingRel ? 'updated' : 'created'} → ${relEntityName} (${isDirect ? 'direct' : 'transitive'})`);
      }

      return keyCreated ? 'created' : wroteAny ? 'updated' : 'unchanged';
   }

   /**
    * Resolves every related entity of an organic key, in config order. Logs each one that doesn't
    * resolve and returns `null` if any is missing, so the caller can skip the key before writing any
    * of it.
    */
   private resolveOrganicKeyRelatedEntities(
      entities: ConfigEntityIndex,
      okConfig: OrganicKeyConfig
   ): { config: OrganicKeyRelatedEntityConfig; entity: ConfigEntityRef }[] | null {
      const resolved: { config: OrganicKeyRelatedEntityConfig; entity: ConfigEntityRef }[] = [];
      let missing = 0;
      for (const reConfig of okConfig.RelatedEntities) {
         const entity = entities.Resolve(reConfig.SchemaName, reConfig.TableName);
         if (entity) {
            resolved.push({ config: reConfig, entity });
         } else {
            missing++;
            logError(`    > Organic key "${okConfig.Name}": related entity "${reConfig.SchemaName}.${reConfig.TableName}" not found — the key is not applied`);
         }
      }
      return missing === 0 ? resolved : null;
   }

   /** Every EntityOrganicKey row, keyed by {@link OrganicKeyRowKey}, with the columns the pass compares. */
   private async loadOrganicKeyRows(pool: CodeGenConnection): Promise<Map<string, OrganicKeyRowValues>> {
      const columns = ['ID', 'EntityID', 'Name', 'MatchFieldNames', 'NormalizationStrategy', 'CustomNormalizationExpression', 'Description', 'Sequence', 'Status', 'Source'];
      const sql = `SELECT ${columns.map(c => this.qi(c)).join(', ')} FROM ${this.qs(MjCoreSchema(), 'EntityOrganicKey')}`;
      const rows = new Map<string, OrganicKeyRowValues>();
      for (const row of (await this.runQuery(pool, sql)).recordset) {
         const key = OrganicKeyRowKey(String(row.EntityID), String(row.Name));
         if (rows.has(key)) continue;
         rows.set(key, {
            ID: String(row.ID),
            MatchFieldNames: String(row.MatchFieldNames),
            NormalizationStrategy: String(row.NormalizationStrategy),
            CustomNormalizationExpression: this.optionalText(row.CustomNormalizationExpression),
            Description: this.optionalText(row.Description),
            Sequence: Number(row.Sequence),
            Status: String(row.Status),
            Source: String(row.Source),
         });
      }
      return rows;
   }

   /** Every EntityOrganicKeyRelatedEntity row, keyed by {@link OrganicKeyRelatedRowKey}, with the columns the pass compares. */
   private async loadOrganicKeyRelatedRows(pool: CodeGenConnection): Promise<Map<string, OrganicKeyRelatedRowValues>> {
      const schema = MjCoreSchema();
      const q = (alias: string, column: string) => `${alias}.${this.qi(column)}`;
      const relatedColumns = ['ID', 'RelatedEntityID', 'RelatedEntityFieldNames', 'TransitiveObjectName', 'TransitiveObjectMatchFieldNames',
         'TransitiveObjectOutputFieldName', 'RelatedEntityJoinFieldName', 'DisplayName', 'DisplayLocation', 'Sequence'];
      const sql = `SELECT ${q('k', 'EntityID')} AS ${this.qi('KeyEntityID')}, ${q('k', 'Name')} AS ${this.qi('KeyName')},
                          ${relatedColumns.map(c => q('r', c)).join(', ')}
                   FROM ${this.qs(schema, 'EntityOrganicKeyRelatedEntity')} r
                   INNER JOIN ${this.qs(schema, 'EntityOrganicKey')} k ON ${q('k', 'ID')} = ${q('r', 'EntityOrganicKeyID')}`;
      const rows = new Map<string, OrganicKeyRelatedRowValues>();
      for (const row of (await this.runQuery(pool, sql)).recordset) {
         const key = OrganicKeyRelatedRowKey(String(row.KeyEntityID), String(row.KeyName), String(row.RelatedEntityID));
         if (rows.has(key)) continue;
         rows.set(key, {
            ID: String(row.ID),
            RelatedEntityFieldNames: this.optionalText(row.RelatedEntityFieldNames),
            TransitiveObjectName: this.optionalText(row.TransitiveObjectName),
            TransitiveObjectMatchFieldNames: this.optionalText(row.TransitiveObjectMatchFieldNames),
            TransitiveObjectOutputFieldName: this.optionalText(row.TransitiveObjectOutputFieldName),
            RelatedEntityJoinFieldName: this.optionalText(row.RelatedEntityJoinFieldName),
            DisplayName: this.optionalText(row.DisplayName),
            DisplayLocation: String(row.DisplayLocation),
            Sequence: Number(row.Sequence),
         });
      }
      return rows;
   }

   /** The ID of a key this run inserted, needed only when the file declares the same key twice and the second differs. */
   private async lookupOrganicKeyId(pool: CodeGenConnection, entityID: string, keyName: string): Promise<string> {
      const result = await this.runQueryWithParams(pool,
         `SELECT ID FROM ${this.qs(MjCoreSchema(), 'EntityOrganicKey')} WHERE EntityID = @EntityID AND Name = @Name`,
         { 'EntityID': entityID, 'Name': keyName });
      return String(result.recordset[0].ID);
   }

   /** The ID of a related-entity row this run inserted; same rare path as {@link lookupOrganicKeyId}. */
   private async lookupOrganicKeyRelatedId(pool: CodeGenConnection, entityID: string, keyName: string, relatedEntityID: string): Promise<string> {
      const keyId = await this.lookupOrganicKeyId(pool, entityID, keyName);
      const result = await this.runQueryWithParams(pool,
         `SELECT ID FROM ${this.qs(MjCoreSchema(), 'EntityOrganicKeyRelatedEntity')} WHERE EntityOrganicKeyID = @KeyID AND RelatedEntityID = @RelEntityID`,
         { 'KeyID': keyId, 'RelEntityID': relatedEntityID });
      return String(result.recordset[0].ID);
   }

   // ─── Retraction of declarations removed from additionalSchemaInfo (#4535) ───────────────────

   /** A nullable text column as a string or null. */
   private optionalText(value: unknown): string | null {
      return value === null || value === undefined ? null : String(value);
   }

   /**
    * Loads every organic key joined to its related-entity rows, for {@link PlanOrganicKeyRetraction}.
    * Null when no additionalSchemaInfo is loaded (nothing to retract) or the query fails (the
    * retraction pass then leaves organic keys alone).
    */
   protected async loadOrganicKeyStateForRetraction(pool: CodeGenConnection): Promise<OrganicKeyStateRow[] | null> {
      if (!ManageMetadataBase.GetSoftPKFKConfig()) {
         return null;
      }
      try {
         const schema = MjCoreSchema();
         const q = (alias: string, column: string) => `${alias}.${this.qi(column)}`;
         const sql = `SELECT ${q('k', 'ID')} AS ${this.qi('KeyID')}, ${q('k', 'Name')} AS ${this.qi('KeyName')}, ${q('k', 'Source')} AS ${this.qi('KeySource')},
                             ${q('k', 'EntityID')} AS ${this.qi('EntityID')}, ${q('e', 'Name')} AS ${this.qi('EntityName')},
                             ${q('e', 'SchemaName')} AS ${this.qi('SchemaName')}, ${q('e', 'BaseTable')} AS ${this.qi('BaseTable')},
                             ${q('r', 'ID')} AS ${this.qi('RelatedRowID')}, ${q('r', 'RelatedEntityID')} AS ${this.qi('RelatedEntityID')},
                             ${q('re', 'Name')} AS ${this.qi('RelatedEntityName')}, ${q('re', 'SchemaName')} AS ${this.qi('RelatedSchemaName')},
                             ${q('re', 'BaseTable')} AS ${this.qi('RelatedBaseTable')}, ${q('r', 'TransitiveObjectName')} AS ${this.qi('TransitiveObjectName')}
                      FROM ${this.qs(schema, 'EntityOrganicKey')} k
                      INNER JOIN ${this.qs(schema, 'Entity')} e ON ${q('e', 'ID')} = ${q('k', 'EntityID')}
                      LEFT OUTER JOIN ${this.qs(schema, 'EntityOrganicKeyRelatedEntity')} r ON ${q('r', 'EntityOrganicKeyID')} = ${q('k', 'ID')}
                      LEFT OUTER JOIN ${this.qs(schema, 'Entity')} re ON ${q('re', 'ID')} = ${q('r', 'RelatedEntityID')}
                      ORDER BY ${q('k', 'EntityID')}, ${q('k', 'Name')}, ${q('r', 'Sequence')}, ${q('r', 'ID')}`;
         const result = await this.runQuery(pool, sql);
         return result.recordset.map((row: CodeGenQueryRow): OrganicKeyStateRow => ({
            KeyID: String(row.KeyID),
            KeyName: String(row.KeyName),
            KeySource: String(row.KeySource),
            EntityID: String(row.EntityID),
            EntityName: String(row.EntityName),
            SchemaName: String(row.SchemaName),
            BaseTable: String(row.BaseTable),
            RelatedRowID: this.optionalText(row.RelatedRowID),
            RelatedEntityID: this.optionalText(row.RelatedEntityID),
            RelatedEntityName: this.optionalText(row.RelatedEntityName),
            RelatedSchemaName: this.optionalText(row.RelatedSchemaName),
            RelatedBaseTable: this.optionalText(row.RelatedBaseTable),
            TransitiveObjectName: this.optionalText(row.TransitiveObjectName),
         }));
      } catch (e) {
         logError(`    > Could not load organic keys for the retraction pass; organic keys are left alone this run: ${e instanceof Error ? e.message : String(e)}`);
         return null;
      }
   }

   /** Every entity, as far as matching config entries and spotting a view that backs an entity needs. */
   private async loadEntityRefsForRetraction(pool: CodeGenConnection): Promise<(ConfigEntityRef & { BaseView: string | null })[]> {
      const sql = `SELECT ${this.qi('ID')}, ${this.qi('Name')}, ${this.qi('SchemaName')}, ${this.qi('BaseTable')}, ${this.qi('BaseView')}
                   FROM ${this.qs(MjCoreSchema(), 'Entity')}`;
      const result = await this.runQuery(pool, sql);
      return result.recordset.map((row: CodeGenQueryRow) => ({
         ID: String(row.ID),
         Name: String(row.Name),
         SchemaName: String(row.SchemaName),
         BaseTable: String(row.BaseTable),
         BaseView: this.optionalText(row.BaseView),
      }));
   }

   /**
    * Fields CodeGen set as soft foreign keys. External-data-source entities are left out: their soft
    * FKs come from introspecting the remote schema, not from the file.
    */
   protected async loadSoftForeignKeyFieldsForRetraction(pool: CodeGenConnection): Promise<SoftForeignKeyFieldRow[]> {
      const schema = MjCoreSchema();
      const q = (alias: string, column: string) => `${alias}.${this.qi(column)}`;
      const externalClause = (await this.entityHasExternalDataSourceColumn(pool))
         ? ` AND ${q('e', 'ExternalDataSourceID')} IS NULL`
         : '';
      const sql = `SELECT ${q('e', 'ID')} AS ${this.qi('EntityID')}, ${q('e', 'Name')} AS ${this.qi('EntityName')},
                          ${q('e', 'SchemaName')} AS ${this.qi('SchemaName')}, ${q('e', 'BaseTable')} AS ${this.qi('BaseTable')},
                          ${q('ef', 'Name')} AS ${this.qi('FieldName')}, ${q('re', 'Name')} AS ${this.qi('RelatedEntityName')},
                          ${q('re', 'SchemaName')} AS ${this.qi('RelatedSchemaName')}, ${q('re', 'BaseTable')} AS ${this.qi('RelatedBaseTable')}
                   FROM ${this.qs(schema, 'EntityField')} ef
                   INNER JOIN ${this.qs(schema, 'vwEntities')} e ON ${q('e', 'ID')} = ${q('ef', 'EntityID')}
                   LEFT OUTER JOIN ${this.qs(schema, 'vwEntities')} re ON ${q('re', 'ID')} = ${q('ef', 'RelatedEntityID')}
                   WHERE ${q('ef', 'IsSoftForeignKey')} = ${this.boolLit(true)}${externalClause}
                   ORDER BY ${q('e', 'Name')}, ${q('ef', 'Name')}`;
      const result = await this.runQuery(pool, sql);
      return result.recordset.map((row: CodeGenQueryRow): SoftForeignKeyFieldRow => ({
         EntityID: String(row.EntityID),
         EntityName: String(row.EntityName),
         SchemaName: String(row.SchemaName),
         BaseTable: String(row.BaseTable),
         FieldName: String(row.FieldName),
         RelatedEntityName: this.optionalText(row.RelatedEntityName),
         RelatedSchemaName: this.optionalText(row.RelatedSchemaName),
         RelatedBaseTable: this.optionalText(row.RelatedBaseTable),
      }));
   }

   /** Fields holding value-list rows CodeGen wrote from the file (`Source = 'Config'`). */
   protected async loadConfigValueListFieldsForRetraction(pool: CodeGenConnection): Promise<ConfigValueListFieldRow[]> {
      const schema = MjCoreSchema();
      const q = (alias: string, column: string) => `${alias}.${this.qi(column)}`;
      const sql = `SELECT ${q('e', 'ID')} AS ${this.qi('EntityID')}, ${q('e', 'Name')} AS ${this.qi('EntityName')},
                          ${q('e', 'SchemaName')} AS ${this.qi('SchemaName')}, ${q('e', 'BaseTable')} AS ${this.qi('BaseTable')},
                          ${q('ef', 'Name')} AS ${this.qi('FieldName')}, COUNT(*) AS ${this.qi('ConfigValueCount')}
                   FROM ${this.qs(schema, 'EntityFieldValue')} efv
                   INNER JOIN ${this.qs(schema, 'EntityField')} ef ON ${q('ef', 'ID')} = ${q('efv', 'EntityFieldID')}
                   INNER JOIN ${this.qs(schema, 'Entity')} e ON ${q('e', 'ID')} = ${q('ef', 'EntityID')}
                   WHERE ${q('efv', 'Source')} = 'Config'
                   GROUP BY ${q('e', 'ID')}, ${q('e', 'Name')}, ${q('e', 'SchemaName')}, ${q('e', 'BaseTable')}, ${q('ef', 'Name')}
                   ORDER BY ${q('e', 'Name')}, ${q('ef', 'Name')}`;
      const result = await this.runQuery(pool, sql);
      return result.recordset.map((row: CodeGenQueryRow): ConfigValueListFieldRow => ({
         EntityID: String(row.EntityID),
         EntityName: String(row.EntityName),
         SchemaName: String(row.SchemaName),
         BaseTable: String(row.BaseTable),
         FieldName: String(row.FieldName),
         // PostgreSQL returns COUNT(*) as bigint, which the pg driver delivers as a string
         ConfigValueCount: Number(row.ConfigValueCount),
      }));
   }

   /**
    * Works out what the file no longer declares. Only entities whose table the file still lists are
    * considered, and only rows CodeGen wrote from the file. An entity out of scope counts as not listed.
    * @param organicKeysBefore organic key state before this run's config pass; null skips organic keys
    */
   protected async buildConfigRetractionPlan(
      pool: CodeGenConnection,
      config: Record<string, unknown>,
      organicKeysBefore: OrganicKeyStateRow[] | null,
      excludeSchemas: string[],
   ): Promise<ConfigRetractionPlan> {
      const entities = await this.loadEntityRefsForRetraction(pool);
      const inScope = (entity: ConfigEntityRef): boolean => this.isSchemaInScope(entity.SchemaName, excludeSchemas);

      // Soft keys: table entries and VirtualEntities entries, resolved on schema + table like the writer.
      const listed = new Set<string>();
      const declaredForeignKeys = new Set<string>();
      for (const table of [...this.extractTablesFromConfig(config), ...this.virtualEntityConfigsAsTableConfigs(config)]) {
         const entity = ResolveConfigEntity(entities, table.SchemaName, table.TableName, false);
         if (!entity) {
            continue;
         }
         if (inScope(entity)) listed.add(NormalizeKey(entity.ID));
         for (const fk of table.ForeignKeys ?? []) {
            declaredForeignKeys.add(FieldKey(entity.ID, fk.FieldName));
         }
      }

      const declaredValueLists = new Set<string>();
      for (const [schemaTable, fields] of this.extractFieldValueLists(config)) {
         const dot = schemaTable.indexOf('.');
         const entity = ResolveConfigEntity(entities, schemaTable.slice(0, dot), schemaTable.slice(dot + 1), false);
         if (!entity) {
            continue;
         }
         if (inScope(entity)) listed.add(NormalizeKey(entity.ID));
         for (const f of fields) {
            declaredValueLists.add(FieldKey(entity.ID, f.FieldName));
         }
      }

      const softForeignKeys = SelectUndeclaredFields(await this.loadSoftForeignKeyFieldsForRetraction(pool), listed, declaredForeignKeys);
      const valueLists = SelectUndeclaredFields(await this.loadConfigValueListFieldsForRetraction(pool), listed, declaredValueLists);

      let organicKeys: OrganicKeyRetractionPlan = { Keys: [], RelatedRows: [], BridgeObjects: [] };
      const organicKeysAfter = organicKeysBefore ? await this.loadOrganicKeyStateForRetraction(pool) : null;
      if (organicKeysBefore && organicKeysAfter) {
         // Organic keys resolve their tables the way processOrganicKeyConfig does: by table, else by entity name.
         const organicListed = new Set(listed);
         const declaredKeys: DeclaredOrganicKey[] = [];
         const declaredTransitiveObjects = new Set<string>();
         for (const tableConfig of this.extractOrganicKeysFromConfig(config)) {
            const owner = ResolveConfigEntity(entities, tableConfig.SchemaName, tableConfig.TableName, true);
            if (owner && inScope(owner)) {
               organicListed.add(NormalizeKey(owner.ID));
            }
            for (const ok of tableConfig.OrganicKeys) {
               let relatedIDs: Set<string> | null = new Set<string>();
               for (const re of ok.RelatedEntities) {
                  if (re.TransitiveView) {
                     declaredTransitiveObjects.add(NormalizeObjectName(`${re.TransitiveView.SchemaName || re.SchemaName}.${re.TransitiveView.Name}`));
                  }
                  if (re.TransitiveObject) {
                     declaredTransitiveObjects.add(NormalizeObjectName(re.TransitiveObject));
                  }
                  const related = ResolveConfigEntity(entities, re.SchemaName, re.TableName, true);
                  if (!related) {
                     relatedIDs = null;
                  } else if (relatedIDs) {
                     relatedIDs.add(NormalizeKey(related.ID));
                  }
               }
               if (owner) {
                  declaredKeys.push({ EntityID: owner.ID, Name: ok.Name, RelatedEntityIDs: relatedIDs });
               }
            }
         }
         organicKeys = PlanOrganicKeyRetraction({
            Before: organicKeysBefore,
            After: organicKeysAfter,
            ListedEntityIDs: organicListed,
            Declared: declaredKeys,
            DeclaredTransitiveObjects: declaredTransitiveObjects,
         });
      }

      return {
         SoftForeignKeys: softForeignKeys,
         ValueLists: valueLists,
         OrganicKeys: organicKeys,
         BridgeViews: await this.resolveDroppableBridgeViews(pool, organicKeys.BridgeObjects, entities),
      };
   }

   /**
    * The bridge objects that can be dropped: views (a table is never dropped) that exist and do not
    * back an entity. The rest are reported and left in place.
    */
   private async resolveDroppableBridgeViews(
      pool: CodeGenConnection,
      bridgeObjects: string[],
      entities: (ConfigEntityRef & { BaseView: string | null })[],
   ): Promise<{ SchemaName: string; ViewName: string }[]> {
      const views: { SchemaName: string; ViewName: string }[] = [];
      for (const objectName of bridgeObjects) {
         const parsed = ParseObjectName(objectName);
         if (!parsed) {
            logStatus(`      Bridge object "${objectName}" is no longer used but names no schema — left in place`);
            continue;
         }
         const schema = NormalizeKey(parsed.SchemaName);
         const name = NormalizeKey(parsed.ObjectName);
         const backsEntity = entities.some(e => NormalizeKey(e.SchemaName) === schema &&
            (NormalizeKey(e.BaseTable) === name || NormalizeKey(e.BaseView) === name));
         if (backsEntity) {
            logStatus(`      Bridge object ${objectName} is no longer used by an organic key but backs an entity — left in place`);
            continue;
         }
         const exists = await this.runQueryWithParams(pool, this.dbProvider.getViewExistsSQL(),
            { ViewName: parsed.ObjectName, SchemaName: parsed.SchemaName });
         if (exists.recordset.length === 0) {
            continue; // already gone, or a table: nothing to drop
         }
         views.push({ SchemaName: parsed.SchemaName, ViewName: parsed.ObjectName });
      }
      return views;
   }

   /** One line per item in the plan, for the run log. */
   protected describeConfigRetractionPlan(plan: ConfigRetractionPlan, applying: boolean): string[] {
      const verb = applying ? 'Removing' : 'Would remove';
      const lines: string[] = [];
      for (const fk of plan.SoftForeignKeys) {
         lines.push(`${verb} soft FK ${fk.SchemaName}.${fk.BaseTable}.${fk.FieldName} → ${fk.RelatedEntityName ?? '(missing entity)'}`);
      }
      for (const vl of plan.ValueLists) {
         lines.push(`${verb} value list of ${vl.SchemaName}.${vl.BaseTable}.${vl.FieldName} (${vl.ConfigValueCount} value${vl.ConfigValueCount === 1 ? '' : 's'})`);
      }
      for (const key of plan.OrganicKeys.Keys) {
         lines.push(`${verb} organic key "${key.KeyName}" on ${key.EntityName}, with its related entities`);
      }
      for (const row of plan.OrganicKeys.RelatedRows) {
         lines.push(`${verb} related entity ${row.RelatedEntityName ?? row.RelatedEntityID} from organic key "${row.KeyName}" on ${row.EntityName}`);
      }
      for (const view of plan.BridgeViews) {
         lines.push(`${verb} unused bridge view ${view.SchemaName}.${view.ViewName}`);
      }
      return lines;
   }

   /**
    * Retracts what CodeGen wrote from additionalSchemaInfo and the file no longer declares: soft
    * foreign keys (with their generated relationships), value lists, and organic keys (with their
    * related entities and bridge views no longer used). Reports the plan on every run; applies it only
    * when `retractRemovedSoftKeys` is on. Every change goes through the migration log.
    * @param organicKeysBefore organic key state captured before processOrganicKeyConfig ran
    */
   protected async retractRemovedConfigDeclarations(pool: CodeGenConnection, organicKeysBefore: OrganicKeyStateRow[] | null, excludeSchemas: string[]): Promise<boolean> {
      const config = ManageMetadataBase.GetSoftPKFKConfig();
      if (!config) {
         return true;
      }
      // What an unreadable Configuration declares is unknown, so nothing is retracted on that signal.
      if (ManageMetadataBase._unreadableDeclarations.length > 0) {
         logStatus(`   Not looking for declarations removed from additionalSchemaInfo: the Configuration of ${ManageMetadataBase._unreadableDeclarations.join(', ')} cannot be read`);
         return true;
      }
      try {
         const plan = await this.buildConfigRetractionPlan(pool, config, organicKeysBefore, excludeSchemas);
         const applying = configInfo.retractRemovedSoftKeys === true;
         const lines = this.describeConfigRetractionPlan(plan, applying);
         if (lines.length === 0) {
            return true;
         }
         for (const line of lines) {
            logStatus(`      ${line}`);
         }
         const summary = `${plan.SoftForeignKeys.length} soft FK(s), ${plan.ValueLists.length} value list(s), ` +
            `${plan.OrganicKeys.Keys.length} organic key(s), ${plan.OrganicKeys.RelatedRows.length} organic-key related entit(ies) ` +
            `and ${plan.BridgeViews.length} bridge view(s)`;
         if (!applying) {
            LogWarning(`   additionalSchemaInfo no longer declares ${summary} that CodeGen created from it. ` +
               `Set retractRemovedSoftKeys: true in mj.config.cjs to remove them.`);
            return true;
         }
         logStatus(`   Retracting ${summary} that additionalSchemaInfo no longer declares`);
         await this.applyConfigRetractionPlan(pool, plan);
         return true;
      } catch (e) {
         logError(`   Error retracting declarations removed from additionalSchemaInfo: ${e instanceof Error ? e.message : String(e)}`);
         return false;
      }
   }

   /**
    * Applies a retraction plan. Statements identify rows by entity schema + table and by name rather
    * than by ID, so the logged migration applies to any database. Bridge views are dropped last, after
    * nothing references them; a view the database refuses to drop is reported and left in place.
    */
   protected async applyConfigRetractionPlan(pool: CodeGenConnection, plan: ConfigRetractionPlan): Promise<void> {
      const schema = MjCoreSchema();
      const esc = (value: string) => EscapeSQLString(value);
      const entityRef = (schemaName: string, baseTable: string) => this.entityIdSubquery(esc(baseTable), esc(schemaName));
      const modifiedEntities: string[] = [];

      for (const fk of plan.SoftForeignKeys) {
         const child = entityRef(fk.SchemaName, fk.BaseTable);
         const statements: string[] = [];
         if (fk.RelatedSchemaName && fk.RelatedBaseTable) {
            statements.push(`DELETE FROM ${this.qs(schema, 'EntityRelationship')}
                             WHERE ${this.qi('EntityID')} = ${entityRef(fk.RelatedSchemaName, fk.RelatedBaseTable)}
                               AND ${this.qi('RelatedEntityID')} = ${child}
                               AND ${this.qi('RelatedEntityJoinField')} = '${esc(fk.FieldName)}'
                               AND ${this.qi('Type')} = 'One To Many'
                               AND ${this.qi('AutoUpdateFromSchema')} = ${this.boolLit(true)}`);
         }
         statements.push(`UPDATE ${this.qs(schema, 'EntityField')}
                          SET ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()},
                              ${this.qi('RelatedEntityID')} = NULL,
                              ${this.qi('RelatedEntityFieldName')} = NULL,
                              ${this.qi('IsSoftForeignKey')} = ${this.boolLit(false)},
                              ${this.qi('AutoUpdateRelatedEntityInfo')} = ${this.boolLit(true)}
                          WHERE ${this.qi('EntityID')} = ${child}
                            AND ${this.qi('Name')} = '${esc(fk.FieldName)}'
                            AND ${this.qi('IsSoftForeignKey')} = ${this.boolLit(true)}`);
         await this.logSQLBatchAndExecute(pool, statements, `Retract soft FK ${fk.SchemaName}.${fk.BaseTable}.${fk.FieldName} removed from additionalSchemaInfo`);
         modifiedEntities.push(fk.EntityName);
      }

      for (const vl of plan.ValueLists) {
         const entity = entityRef(vl.SchemaName, vl.BaseTable);
         const fieldID = `(SELECT ${this.qi('ID')} FROM ${this.qs(schema, 'EntityField')} WHERE ${this.qi('EntityID')} = ${entity} AND ${this.qi('Name')} = '${esc(vl.FieldName)}')`;
         await this.logSQLBatchAndExecute(pool, [
            `DELETE FROM ${this.qs(schema, 'EntityFieldValue')} WHERE ${this.qi('EntityFieldID')} = ${fieldID} AND ${this.qi('Source')} = 'Config'`,
            `UPDATE ${this.qs(schema, 'EntityField')} SET ${this.qi('ValueListType')} = 'None'
             WHERE ${this.qi('EntityID')} = ${entity} AND ${this.qi('Name')} = '${esc(vl.FieldName)}'
               AND NOT EXISTS (SELECT 1 FROM ${this.qs(schema, 'EntityFieldValue')} efv WHERE efv.${this.qi('EntityFieldID')} = ${this.qi('EntityField')}.${this.qi('ID')})`,
         ], `Retract value list of ${vl.SchemaName}.${vl.BaseTable}.${vl.FieldName} removed from additionalSchemaInfo`);
         modifiedEntities.push(vl.EntityName);
      }

      const keyRef = (row: OrganicKeyStateRow) =>
         `(SELECT ${this.qi('ID')} FROM ${this.qs(schema, 'EntityOrganicKey')} WHERE ${this.qi('EntityID')} = ${entityRef(row.SchemaName, row.BaseTable)} AND ${this.qi('Name')} = '${esc(row.KeyName)}')`;
      for (const row of plan.OrganicKeys.RelatedRows) {
         if (!row.RelatedSchemaName || !row.RelatedBaseTable) {
            continue;
         }
         await this.logSQLAndExecute(pool,
            `DELETE FROM ${this.qs(schema, 'EntityOrganicKeyRelatedEntity')}
             WHERE ${this.qi('EntityOrganicKeyID')} = ${keyRef(row)} AND ${this.qi('RelatedEntityID')} = ${entityRef(row.RelatedSchemaName, row.RelatedBaseTable)}`,
            `Retract related entity ${row.RelatedEntityName} of organic key "${row.KeyName}" on ${row.EntityName}`);
      }
      for (const key of plan.OrganicKeys.Keys) {
         await this.logSQLBatchAndExecute(pool, [
            `DELETE FROM ${this.qs(schema, 'EntityOrganicKeyRelatedEntity')} WHERE ${this.qi('EntityOrganicKeyID')} = ${keyRef(key)}`,
            `DELETE FROM ${this.qs(schema, 'EntityOrganicKey')}
             WHERE ${this.qi('EntityID')} = ${entityRef(key.SchemaName, key.BaseTable)} AND ${this.qi('Name')} = '${esc(key.KeyName)}' AND ${this.qi('Source')} = 'Config'`,
         ], `Retract organic key "${key.KeyName}" on ${key.EntityName}`);
      }

      for (const view of plan.BridgeViews) {
         try {
            await this.logSQLAndExecute(pool, this.dbProvider.dropObjectSQL('VIEW', view.SchemaName, view.ViewName),
               `Drop bridge view ${view.SchemaName}.${view.ViewName}, no longer used by any organic key`);
         } catch (e) {
            LogWarning(`   Could not drop bridge view ${view.SchemaName}.${view.ViewName}; it is left in place: ${e instanceof Error ? e.message : String(e)}`);
         }
      }

      if (modifiedEntities.length > 0) {
         // Pass 2 re-syncs these entities' fields; the refreshed metadata lets the SQL generation
         // that follows drop the retracted joins from their base views.
         ManageMetadataBase.AddNewEntitiesToModifiedList(modifiedEntities);
         await this.refreshMetadataAfterRetraction();
      }
   }

   /** Reloads the metadata cache after retracted soft FKs or value lists changed field metadata. */
   protected async refreshMetadataAfterRetraction(): Promise<void> {
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      await md.Refresh();
   }

   /**
    * Builds the entity lookup behind {@link processISARelationshipConfig}: match on Name first, else
    * on BaseTable, optionally constrained to a schema.
    *
    * The schema predicate is composed CONDITIONALLY rather than written as
    * `(@SchemaName IS NULL OR SchemaName = @SchemaName)`. That form is fatal on PostgreSQL: the
    * parameter's only unambiguous use is `$n IS NULL`, which gives the planner no type to infer, so
    * the whole statement fails to prepare with "could not determine data type of parameter $n".
    * SQL Server infers the type from the other side of the OR and never saw the problem.
    *
    * The failure was silent in the worst way — processISARelationshipConfig catches per-relationship
    * errors and logs them, so CodeGen ran to completion with a zero exit code while every declared
    * IS-A relationship on PostgreSQL was quietly skipped, leaving Entity.ParentID NULL. Downstream
    * that means no mirrored parent fields, no parent JOIN in the child base view, and a child whose
    * Save() never writes the parent row.
    *
    * Emitting the predicate only when a schema was supplied keeps the parameter list free of
    * type-ambiguous entries and is portable to both dialects without a cast.
    */
   protected buildISAEntityLookupSQL(
      schema: string,
      selectBody: string,
      nameParam: string,
      schemaName?: string,
   ): { sql: string; params: Record<string, unknown> } {
      const schemaPredicate = schemaName ? ` AND SchemaName = @ISASchemaName` : '';
      const sql = `
                  ${this.selectTop(1, selectBody,
                     `FROM ${this.qs(schema, 'vwEntities')}
                  WHERE Name = @${nameParam}
                     OR (BaseTable = @${nameParam}${schemaPredicate})`,
                     `CASE WHEN Name = @${nameParam} THEN 0 ELSE 1 END`)}
               `;
      return { sql, params: schemaName ? { 'ISASchemaName': schemaName } : {} };
   }

   /**
    * Processes IS-A relationship configurations from the additionalSchemaInfo config.
    * For each configured relationship, looks up both entities by name (or by table name
    * within the given schema) and sets Entity.ParentID on the child entity.
    * Must run AFTER entities are created but BEFORE manageParentEntityFields().
    */
   protected async processISARelationshipConfig(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<{ success: boolean; updatedCount: number }> {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return { success: true, updatedCount: 0 };

      const relationships = this.extractISARelationshipsFromConfig(config as Record<string, unknown>);
      if (relationships.length === 0) return { success: true, updatedCount: 0 };

      let updatedCount = 0;
      const schema = MjCoreSchema();

      for (const rel of relationships) {
         if (rel.SchemaName && !this.isSchemaInScope(rel.SchemaName, excludeSchemas)) {
            continue;
         }
         try {
            // Look up the parent entity — try by Name first, then by BaseTable within the given schema
            const parentLookup = this.buildISAEntityLookupSQL(schema, 'ID, Name', 'ParentName', rel.SchemaName);
            const parentResult = await this.runQueryWithParams(pool, parentLookup.sql, {
               'ParentName': rel.ParentEntity,
               ...parentLookup.params,
            });

            if (parentResult.recordset.length === 0) {
               logError(`    > IS-A config: parent entity "${rel.ParentEntity}" not found — skipping`);
               continue;
            }

            const parentId = parentResult.recordset[0].ID;
            const parentName = parentResult.recordset[0].Name;

            // Look up the child entity — same strategy
            const childLookup = this.buildISAEntityLookupSQL(schema, 'ID, Name, SchemaName, ParentID', 'ChildName', rel.SchemaName);
            const childResult = await this.runQueryWithParams(pool, childLookup.sql, {
               'ChildName': rel.ChildEntity,
               ...childLookup.params,
            });

            if (childResult.recordset.length === 0) {
               logError(`    > IS-A config: child entity "${rel.ChildEntity}" not found — skipping`);
               continue;
            }

            const childSchemaName = childResult.recordset[0].SchemaName as string | undefined;
            if (childSchemaName && !this.isSchemaInScope(childSchemaName, excludeSchemas)) {
               continue;
            }

            const childId = childResult.recordset[0].ID;
            const childName = childResult.recordset[0].Name;
            const existingParentId = childResult.recordset[0].ParentID;

            // Skip if already set correctly
            if (UUIDsEqual(existingParentId, parentId)) {
               logStatus(`    > IS-A: "${childName}" already has ParentID set to "${parentName}", skipping`);
            } else {
               // Set ParentID on the child entity. Build an inlined (non-parameterized) UPDATE and
               // run it via LogSQLAndExecute so the assignment is BOTH executed live AND serialized
               // into the CodeGen_Run migration — mirroring applySoftPKFKConfig(). A parameterized
               // runQueryWithParams() executes live but is never written to the migration file, so on
               // any migration-only/clean deploy Entity.ParentID stays NULL, IsChildType is false, and
               // creating a child record fails on the child→parent FK (the IS-A base view + mirrored
               // virtual fields are already serialized, but this one flag was not).
               const updateSQL = `UPDATE ${this.qs(schema, 'Entity')}
                                  SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()},
                                      ${this.qi('ParentID')} = '${parentId}'
                                  WHERE ${this.qi('ID')} = '${childId}'`;
               await this.logSQLAndExecute(pool, updateSQL, `Set IS-A ParentID for "${childName}" → "${parentName}"`);

               if (existingParentId) {
                  logStatus(`    > IS-A: Updated "${childName}" ParentID from previous value to "${parentName}"`);
               } else {
                  logStatus(`    > IS-A: Set "${childName}" ParentID to "${parentName}"`);
               }
               updatedCount++;
            }
         } catch (err) {
            const errMessage = err instanceof Error ? err.message : String(err);
            logError(`    > IS-A config: Failed to set ParentID for "${rel.ChildEntity}": ${errMessage}`);
         }
      }

      return { success: true, updatedCount };
   }

   /**
    * FORWARD VALIDATION — verifies that every DECLARED IS-A relationship (any Entity with a
    * non-null ParentID) actually satisfies what the IS-A runtime requires. Never mutates metadata.
    *
    * Channel-agnostic BY DESIGN: it validates the END STATE of Entity.ParentID, so it covers the
    * additionalSchemaInfo "ISARelationships" config, an `@lookup` on ParentID in a metadata-sync
    * file, and any future channel — one check instead of one per declaration mechanism.
    *
    * Reports ONLY provable-cannot-work defects (hard errors) — never inference. If a declared
    * IS-A merely "looks off" but would still function, it passes silently: flagging it would
    * misfire on correct declarations (see the note in the loop). The hard errors:
    *     - Child has a composite PK. The runtime routes ONE shared PK value between child and
    *       parent; it has no model for a multi-column subtype key.
    *     - Parent has a composite PK. Same reason, from the other side.
    *     - Child PK type <> parent PK type. Parent and child SHARE one PK value (Save() writes the
    *       child's PK into the parent's PK via ParentEntityFieldNames; loads match the child by the
    *       parent's PK value), so the value must be legal as BOTH PKs. Note a physical FK already
    *       guarantees matching types — this only ever fires on a soft/declared IS-A, which is
    *       exactly the case with no DB constraint to catch it.
    *     - ParentID does not resolve to an existing entity. DEFENSE-IN-DEPTH ONLY: the
    *       FK_Entity_ParentID constraint (Entity.ParentID -> Entity.ID) makes this state
    *       unstorable and vwEntities has no WHERE clause, so it is not reachable in a healthy
    *       database. It is kept because the parent JOIN must be a LEFT JOIN regardless, and
    *       without this branch an unresolved parent would silently SKIP the remaining checks
    *       (ParentPKType would be NULL) rather than fail. Covered by unit test, not live.
    *
    * Timing: runs AFTER every ParentID-writing pass (config + any previously-synced @lookup) and
    * BEFORE the 2nd-pass manageParentEntityFields() materializes IS-A virtual fields + view JOINs,
    * so a broken declaration fails before it produces generated code.
    */
   protected async validateISARelationships(pool: CodeGenConnection): Promise<{ success: boolean; errorCount: number }> {
      const schema = MjCoreSchema();
      let errorCount = 0;
      try {
         const results = await this.runQuery(pool, this.buildISAValidationSQL(schema));
         // A composite PK on either side makes the PK LEFT JOINs fan out to one row per PK column.
         // Each declared child gets exactly ONE verdict, so collapse to the first row per child —
         // the PK COUNT columns (scalar subqueries) carry the composite case regardless of the row.
         const seenChildren = new Set<string>();
         for (const row of results.recordset) {
            if (seenChildren.has(row.ChildEntityID)) continue;
            seenChildren.add(row.ChildEntityID);

            const pair = `"${row.ChildEntityName}" (ParentID -> ${row.ParentEntityName ? `"${row.ParentEntityName}"` : row.ParentID})`;

            if (!row.ParentEntityName) {
               logError(`    > IS-A INVALID: ${pair} — ParentID does not resolve to any entity. IS-A would silently do nothing at runtime. Fix or remove the declaration.`);
               errorCount++;
            } else if (row.ChildPKCount !== 1) {
               logError(`    > IS-A INVALID: ${pair} — the child has a composite primary key (${row.ChildPKCount} columns). IS-A requires a single-column primary key shared with the parent.`);
               errorCount++;
            } else if (row.ParentPKCount !== 1) {
               logError(`    > IS-A INVALID: ${pair} — the parent has a composite primary key (${row.ParentPKCount} columns). IS-A requires a single-column primary key shared with the child.`);
               errorCount++;
            } else if (row.ChildPKType && row.ParentPKType && row.ChildPKType.trim().toLowerCase() !== row.ParentPKType.trim().toLowerCase()) {
               logError(`    > IS-A INVALID: ${pair} — primary-key type mismatch: child "${row.ChildPKName}" is ${row.ChildPKType}, parent "${row.ParentPKName}" is ${row.ParentPKType}. The parent and child SHARE one primary-key value, so the types must match.`);
               errorCount++;
            }
            // No "warning" tier: any other shape (no physical FK to the parent, an FK to a
            // different entity, a soft FK) is a VALID, WORKING IS-A — the runtime keys off
            // ParentID, not the child PK's FK metadata. Flagging those would be inference about
            // the author's intent that misfires on correct declarations, so we stay silent.
            // Only provable-cannot-work defects (above) are reported.
         }
      } catch (err) {
         const errMessage = err instanceof Error ? err.message : String(err);
         logError(`    > IS-A validation failed: ${errMessage}`);
         return { success: false, errorCount };
      }
      return { success: errorCount === 0, errorCount };
   }

   /**
    * Builds the provider-neutral query behind {@link validateISARelationships}: one row per
    * DECLARED IS-A child (Entity.ParentID IS NOT NULL) carrying everything the severity rules need.
    * LEFT JOINs throughout so an unresolvable ParentID still returns a row (that is a hard error,
    * not a missing row).
    */
   protected buildISAValidationSQL(schema: string): string {
      const efv = this.qs(schema, 'vwEntityFields');
      const ev = this.qs(schema, 'vwEntities');
      const T = this.boolLit(true);
      const F = this.boolLit(false);
      const pkCount = (entityIdExpr: string) =>
         `(SELECT COUNT(*) FROM ${efv} pkc WHERE pkc.${this.qi('EntityID')} = ${entityIdExpr} AND pkc.${this.qi('IsPrimaryKey')} = ${T} AND pkc.${this.qi('IsVirtual')} = ${F})`;
      return `
         SELECT child.${this.qi('ID')}        AS ${this.qi('ChildEntityID')},
                child.${this.qi('Name')}      AS ${this.qi('ChildEntityName')},
                child.${this.qi('ParentID')}  AS ${this.qi('ParentID')},
                parent.${this.qi('Name')}     AS ${this.qi('ParentEntityName')},
                ${pkCount(`child.${this.qi('ID')}`)}       AS ${this.qi('ChildPKCount')},
                ${pkCount(`child.${this.qi('ParentID')}`)} AS ${this.qi('ParentPKCount')},
                childpk.${this.qi('Name')}                 AS ${this.qi('ChildPKName')},
                childpk.${this.qi('Type')}                 AS ${this.qi('ChildPKType')},
                parentpk.${this.qi('Name')}                AS ${this.qi('ParentPKName')},
                parentpk.${this.qi('Type')}                AS ${this.qi('ParentPKType')}
         FROM ${ev} child
         LEFT JOIN ${ev} parent     ON parent.${this.qi('ID')} = child.${this.qi('ParentID')}
         LEFT JOIN ${efv} childpk   ON childpk.${this.qi('EntityID')} = child.${this.qi('ID')}
                                   AND childpk.${this.qi('IsPrimaryKey')} = ${T}
                                   AND childpk.${this.qi('IsVirtual')} = ${F}
         LEFT JOIN ${efv} parentpk  ON parentpk.${this.qi('EntityID')} = child.${this.qi('ParentID')}
                                   AND parentpk.${this.qi('IsPrimaryKey')} = ${T}
                                   AND parentpk.${this.qi('IsVirtual')} = ${F}
         WHERE child.${this.qi('ParentID')} IS NOT NULL`;
   }

   /**
    * Processes Entity attribute configurations from the additionalSchemaInfo config.
    * For each entry in the top-level "Entities" array, looks up the entity by
    * BaseTable + SchemaName and applies any declared attribute updates to the Entity table.
    * Reserved keys (BaseTable, SchemaName, AutoAddPermissions) are excluded from the UPDATE statement.
    * Must run AFTER entities are created.
    */
   protected async processEntityConfigs(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<{ success: boolean; updatedCount: number }> {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return { success: true, updatedCount: 0 };

      const entityConfigs = this.extractEntitiesFromConfig(config as Record<string, unknown>);
      if (entityConfigs.length === 0) return { success: true, updatedCount: 0 };

      let updatedCount = 0;
      const schema = MjCoreSchema();
      // AutoAddPermissions is a creation-time option, not an Entity column (see resolveCreationTimeAutoAddPermissions).
      const reservedKeys = new Set(['BaseTable', 'SchemaName', 'AutoAddPermissions']);

      for (const ec of entityConfigs) {
         if (!this.isSchemaInScope(ec.SchemaName, excludeSchemas)) {
            continue;
         }
         try {
            // Collect the attribute columns to update (everything except BaseTable/SchemaName)
            const attrs = Object.entries(ec).filter(([key]) => !reservedKeys.has(key));
            if (attrs.length === 0) {
               logStatus(`    > Entities config: "${ec.SchemaName}.${ec.BaseTable}" has no attributes to set — skipping`);
               continue;
            }

            // Look up the entity by BaseTable + SchemaName, selecting current values for the named attributes
            const attrCols = attrs.map(([k]) => `${this.qi(k)}`).join(', ');
            const entityResult = await this.runQueryWithParams(pool, `
                  ${this.selectTop(1, `ID, Name, ${attrCols}`,
                     `FROM ${this.qs(schema, 'vwEntities')}
                  WHERE BaseTable = @BaseTable AND SchemaName = @SchemaName`)}
               `,
               { 'BaseTable': ec.BaseTable, 'SchemaName': ec.SchemaName }
               );

            if (entityResult.recordset.length === 0) {
               logError(`    > Entities config: entity for "${ec.SchemaName}.${ec.BaseTable}" not found — skipping`);
               continue;
            }

            const currentRow = entityResult.recordset[0] as Record<string, unknown>;
            const entityId = String(currentRow.ID);
            const entityName = String(currentRow.Name);

            // Compare each attribute against the current database value; only include differing attributes
            const differingAttrs: Array<{ key: string; literalValue: string; summary: string }> = [];
            for (const [key, value] of attrs) {
               const curVal = currentRow[key];
               let differs = false;
               let litVal = 'NULL';

               if (typeof value === 'boolean') {
                  const curBool = curVal === true || curVal === 1 || curVal === '1';
                  differs = curBool !== value;
                  litVal = this.boolLit(value);
               } else if (typeof value === 'number') {
                  const curNum = curVal === null || curVal === undefined ? null : Number(curVal);
                  differs = curNum !== value;
                  litVal = String(value);
               } else if (typeof value === 'string') {
                  const curStr = curVal === null || curVal === undefined ? '' : String(curVal);
                  differs = curStr !== value;
                  litVal = `'${value.replace(/'/g, "''")}'`;
               } else if (value === null) {
                  differs = curVal !== null && curVal !== undefined;
                  litVal = 'NULL';
               } else {
                  differs = JSON.stringify(curVal) !== JSON.stringify(value);
                  litVal = `'${JSON.stringify(value).replace(/'/g, "''")}'`;
               }

               if (differs) {
                  differingAttrs.push({ key, literalValue: litVal, summary: `${key}=${value}` });
               }
            }

            if (differingAttrs.length === 0) {
               continue;
            }

            // Build an UPDATE with literal values and execute through LogSQLAndExecute for migration capture
            const setClauses = differingAttrs.map(a => `${this.qi(a.key)} = ${a.literalValue}`);
            setClauses.unshift(`${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}`);
            const updateSQL = `UPDATE ${this.qs(schema, 'Entity')}
                              SET ${setClauses.join(', ')}
                              WHERE ${this.qi('ID')} = '${entityId}'`;
            await this.logSQLAndExecute(pool, updateSQL, `Update attributes on "${entityName}" from additionalSchemaInfo`);

            const attrSummary = differingAttrs.map(a => a.summary).join(', ');
            logStatus(`    > Entities config: Set ${attrSummary} on "${entityName}"`);
            updatedCount++;
         } catch (err) {
            const errMessage = err instanceof Error ? err.message : String(err);
            logError(`    > Entities config: Failed to update "${ec.SchemaName}.${ec.BaseTable}": ${errMessage}`);
         }
      }

      return { success: true, updatedCount };
   }

   /**
    * Creates the virtual entities declared in additionalSchemaInfo that do not exist yet.
    * Creation is two logged statements (Entity row with a CodeGen-generated ID, then the first key
    * column) so the CodeGen_Run capture replays on any database. Each new entity joins its schema's
    * application, gets the default permissions, and is registered in NewEntityList so pass 2 and
    * file generation include it in this same run. Must run BEFORE manageVirtualEntities().
    * An entry whose EntityName is already in use is skipped before anything is written to the capture.
    */
   protected async processVirtualEntityConfig(pool: CodeGenConnection, currentUser: UserInfo, md: Metadata, excludeSchemas: string[] = []): Promise<{ success: boolean; createdCount: number; createdEntityNames: string[] }> {
      const config = ManageMetadataBase.GetSoftPKFKConfig();
      if (!config) return { success: true, createdCount: 0, createdEntityNames: [] };

      const virtualEntities = this.extractVirtualEntitiesFromConfig(config as Record<string, unknown>);
      if (virtualEntities.length === 0) return { success: true, createdCount: 0, createdEntityNames: [] };

      const createdEntityNames: string[] = [];
      const existingEntityNames = md.Entities.map(e => e.Name);
      const schema = MjCoreSchema();

      for (const ve of virtualEntities) {
         const viewSchema = this.resolveVirtualEntitySchema(ve);
         if (!this.isSchemaInScope(viewSchema, excludeSchemas)) {
            continue;
         }
         const viewName = ve.ViewName;
         const configuredName = ve.EntityName || this.deriveEntityNameFromView(viewName);

         // Check if entity already exists for this view
         const existsResult = await this.runQueryWithParams(pool, `SELECT ID FROM ${this.qs(schema, 'vwEntities')} WHERE BaseView = @ViewName AND SchemaName = @SchemaName`,
               { 'ViewName': viewName, 'SchemaName': viewSchema }
               );

         if (existsResult.recordset.length > 0) {
            logStatus(`    > Virtual entity "${configuredName}" already exists for view [${viewSchema}].[${viewName}], skipping creation`);
            continue;
         }

         // Verify the view actually exists in the database
         const viewExistsResult = await this.runQueryWithParams(pool,
               this.dbProvider.getViewExistsSQL(),
               { 'ViewName': viewName, 'SchemaName': viewSchema }
               );

         if (viewExistsResult.recordset.length === 0) {
            logError(`    > View [${viewSchema}].[${viewName}] does not exist — skipping virtual entity creation for "${configuredName}"`);
            continue;
         }

         const entityName = this.resolveVirtualEntityName(ve, viewSchema, existingEntityNames);
         if (!entityName) {
            logError(`    > Entity name "${configuredName}" is already in use — skipping virtual entity creation for view [${viewSchema}].[${viewName}]. Set a different EntityName.`);
            continue;
         }
         if (entityName !== configuredName) {
            logStatus(`    > Entity name "${configuredName}" is already in use; using "${entityName}" for view [${viewSchema}].[${viewName}]`);
         }

         if (await this.createVirtualEntityFromConfig(pool, ve, entityName, viewSchema, currentUser)) {
            createdEntityNames.push(entityName);
         }
      }

      return { success: true, createdCount: createdEntityNames.length, createdEntityNames };
   }

   /**
    * Name for a new config-declared virtual entity, or null when its EntityName is already in use.
    * A name derived from the view gets the same collision suffix as a table-backed entity. Names are
    * compared without case, as UQ_Entity_Name does, and include the names created earlier in this run.
    */
   protected resolveVirtualEntityName(ve: VirtualEntityConfig, viewSchema: string, existingEntityNames: string[]): string | null {
      if (ve.EntityName) {
         return this.ResolveUniqueEntityName(ve.EntityName, viewSchema, existingEntityNames).suffix === '' ? ve.EntityName : null;
      }
      return this.ResolveUniqueEntityName(this.deriveEntityNameFromView(ve.ViewName), viewSchema, existingEntityNames).name;
   }

   /**
    * Writes the logged Entity INSERT and key seed for one config-declared virtual entity, registers it
    * in NewEntityList, adds it to its schema's application and grants the default permissions.
    * @returns true when the entity rows were written, even if the application or permission step failed
    */
   protected async createVirtualEntityFromConfig(pool: CodeGenConnection, ve: VirtualEntityConfig, entityName: string, viewSchema: string, currentUser: UserInfo): Promise<boolean> {
      const pkFields = ve.PrimaryKey && ve.PrimaryKey.length > 0 ? ve.PrimaryKey : ['ID'];
      let created = false;
      try {
         const newEntityId = this.createNewUUID();
         await this.logSQLAndExecute(pool,
            this.buildVirtualEntityInsertSQL(newEntityId, entityName, viewSchema, ve.ViewName, ve.Description ?? null),
            `SQL generated to create new virtual entity ${entityName}`);
         for (const pkField of pkFields) {
            await this.logSQLAndExecute(pool,
               this.buildVirtualEntityPlaceholderPKSQL(this.createNewUUID(), newEntityId, pkField, pkFields.length === 1),
               `SQL generated to seed primary key field ${pkField} for virtual entity ${entityName}`);
         }

         logStatus(`    > Created virtual entity "${entityName}" (ID: ${newEntityId}) for view [${viewSchema}].[${ve.ViewName}]`);
         ManageMetadataBase.NewEntityList.push(entityName);
         created = true;

         await this.addEntityToApplicationForSchema(pool, newEntityId, entityName, viewSchema, currentUser);
         await this.addDefaultPermissionsForEntity(pool, newEntityId, entityName, viewSchema);
      } catch (err) {
         const errMessage = err instanceof Error ? err.message : String(err);
         logError(`    > Failed to create virtual entity "${entityName}": ${errMessage}`);
      }
      return created;
   }

   /**
    * Processes base-view materialization declarations from additionalSchemaInfo (plan §4.1).
    * Each declares a 1:1 snapshot of an existing entity's base view. Because the shape is
    * identical to the source entity, NO new entity is minted — the existing entity is reused
    * (its RLS applies unchanged, §6.1). For each declaration this:
    *   1. resolves the source entity, and skips it when its schema is not in scope,
    *   2. derives the column shape from the entity's base-view fields (SQLFullType),
    *   3. emits the physical table (materialized_<Name>) + wrapper view (materialized_vw<Name>)
    *      via the cross-engine DDL primitive (create-if-absent, so a migration-provided table
    *      is reused rather than clobbered — §12),
    *   4. upserts the "MJ: Materialized Results" row (SourceType='EntityBaseView') keyed on the
    *      source entity.
    * Population is the refresh driver's job (a later phase); rows land in Status='Building'.
    */
   protected async processBaseViewMaterializations(pool: CodeGenConnection, excludeSchemas: string[]): Promise<{ success: boolean; processedCount: number }> {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return { success: true, processedCount: 0 };

      const decls = this.extractMaterializedBaseViewsFromConfig(config as Record<string, unknown>);
      if (decls.length === 0) return { success: true, processedCount: 0 };

      // Gate on the MaterializedResult table existing. Base-view materializations are DECLARED in config, but the
      // target DB may not have the materialization migration applied yet (e.g. the PostgreSQL parallel world, or a
      // fresh env sharing a config). The MaterializedResult upsert below would otherwise throw and abort the whole
      // codegen pass. Unlike the unconditional gates on the sibling methods this one logs, because the user asked
      // for these materializations — a silent skip would look like the feature quietly did nothing.
      if (!(await this.materializedResultTableExists(pool))) {
         logStatus(`    > Base-view materialization: ${decls.length} declaration${decls.length === 1 ? '' : 's'} in config but the MaterializedResult table is absent on this database — skipping (has the materialization migration been applied?)`);
         return { success: true, processedCount: 0 };
      }

      // Enumerate the API-key row-filter layer BEFORE any leak gate below evaluates it. Until this runs the cache
      // reads 'unknown' and every entity is treated as row-restricted (fail closed) — see loadAPIKeyRowFilterTargets.
      await this.loadAPIKeyRowFilterTargets(pool);

      // Refresh so entity.Fields reflect this run's field sync before we snapshot the shape.
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      await md.Refresh();

      const coreSchema = MjCoreSchema();
      const esc = (s: string) => s.replace(/'/g, "''");
      const lit = (s: string | undefined) => (s ? `'${esc(s)}'` : 'NULL');
      let processedCount = 0;

      for (const decl of decls) {
         // 1) Resolve the source entity (by name, else by base table [+ schema]).
         const entity = decl.EntityName
            ? md.EntityByName(decl.EntityName)
            : md.Entities.find(
                 (e) =>
                    !!decl.BaseTable &&
                    (e.BaseTable ?? '').trim().toLowerCase() === decl.BaseTable.trim().toLowerCase() &&
                    (!decl.SchemaName || (e.SchemaName ?? '').trim().toLowerCase() === decl.SchemaName.trim().toLowerCase()),
              );
         if (!entity) {
            logError(`    > Base-view materialization: source entity not found (${decl.EntityName ?? `${decl.SchemaName ?? coreSchema}.${decl.BaseTable}`}) — skipping`);
            continue;
         }
         if (!this.isSchemaInScope(entity.SchemaName, excludeSchemas)) continue;

         // SECURITY (Leak 1 / C2 for base views): refuse to materialize an EXTERNAL entity that is
         // read-RLS-protected. An external entity's live reads are REFUSED under RLS (the read path throws —
         // MJ can't enforce RLS WHERE clauses on a remote system), and for external entities the read path
         // returns at the external-dispatch branch BEFORE any materialized-view swap — so the "base-view reads
         // re-apply source RLS" exemption is unreachable here. Mirroring the remote rows into a local table
         // would expose, via any raw query joining the wrapper view, data the live path refuses entirely.
         // (A LOCAL RLS base-view is safe: its read path swaps to the mirror and re-applies the entity's RLS.)
         if (entity.ExternalDataSourceID && this.entityHasRowLevelRestriction(entity)) {
            logError(`    > REFUSING base-view materialization of external entity "${entity.Name}": it is row-restricted (role RLS and/or an API-key row filter) and its live reads are refused under RLS, so a local mirror would leak its rows via raw queries over the wrapper view (a mirror cannot reproduce remote row restrictions). Skipping.`);
            continue;
         }

         // Schema-name symmetry with the refresh path: MaterializationRefresher validates schema/table/view names
         // as plain SQL identifiers (^[A-Za-z_][A-Za-z0-9_]*$) before building any DDL. The mint quotes at the
         // dialect level and would otherwise accept a schema name (e.g. "Sales Data", "crm-prod") the refresh then
         // permanently rejects — the entity would provision cleanly and never refresh (a silent nightly failure).
         // Refuse up front, symmetrically, with a clear message. (TableName/ViewName are CodeName-derived and
         // always identifier-safe, so only the source entity's schema can be non-conforming here.)
         if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entity.SchemaName ?? '')) {
            logError(`    > REFUSING base-view materialization of entity "${entity.Name}": its schema "${entity.SchemaName}" is not a plain SQL identifier — the refresh path requires one, so materialization is only supported for entities in identifier-named schemas. Skipping.`);
            continue;
         }

         // 2) Derive the snapshot column shape from the entity's base-view fields.
         // For EXTERNAL entities, virtual fields are MJ-computed and absent from the remote source, so the
         // refresh mirror (rebuildFromExternalEntity) only materializes non-virtual columns — the mint column
         // set MUST match, or the wrapper view would expose virtual columns the refreshed table lacks (breaking
         // virtual-field reads at the DB AND permanently tripping DriftHold on the next drift scan). LOCAL base
         // views compute virtual columns in the view itself, so `SELECT * FROM <baseView>` includes them and the
         // mint keeps all fields — the mint/refresh column sets stay symmetric on both paths.
         const columns: MaterializedColumnSpec[] = this.materializedEntityFields(entity)
            .map((f) => ({
               Name: f.Name,
               SQLType: f.SQLFullType,
               Nullable: f.AllowsNull,
               IsPrimaryKey: f.IsPrimaryKey,
            }));
         if (columns.length === 0) {
            logError(`    > Base-view materialization for "${entity.Name}": no fields resolved — skipping`);
            continue;
         }

         // 3) Emit the physical table + wrapper view (create-if-absent; reuse a migration-provided table).
         const matSchema = entity.SchemaName;
         const tableName = `materialized_${entity.CodeName}`;
         const viewName = `materialized_vw${entity.CodeName}`;
         const tableSQL = this.dbProvider.generateMaterializedTableSQL(matSchema, tableName, columns);
         const viewSQL = this.dbProvider.generateMaterializedWrapperViewSQL(matSchema, viewName, tableName);
         // includeBatchSeparator: each is a single GO-free batch (executed via ds.query), but the
         // migration file needs a GO between statements for Flyway/sqlcmd. Pass the provider's
         // separator, not the 'GO' default: on PostgreSQL it is '' and a literal GO breaks replay.
         await this.logSQLAndExecute(pool, tableSQL, `Create materialized table for base-view materialization of entity ${entity.Name}`, false, true, this.dbProvider.BatchSeparator);
         await this.logSQLAndExecute(pool, viewSQL, `Create wrapper view for base-view materialization of entity ${entity.Name}`, false, true, this.dbProvider.BatchSeparator);

         // 4) Upsert the MJ: Materialized Results row, keyed on (SourceType, SourceEntityID).
         const existing = await this.runQueryWithParams(
            pool,
            `SELECT ID FROM ${this.qs(coreSchema, 'MaterializedResult')} WHERE SourceType = @SourceType AND SourceEntityID = @EntityID`,
            { SourceType: 'EntityBaseView', EntityID: entity.ID },
         );
         if (existing.recordset.length > 0) {
            const sqlUpd = `UPDATE ${this.qs(coreSchema, 'MaterializedResult')}
                              SET SchemaName='${esc(matSchema)}', TableName='${esc(tableName)}', ViewName='${esc(viewName)}',
                                  RefreshSchedule=${lit(decl.RefreshSchedule)}, IntendedWorkload=${lit(decl.IntendedWorkload)}
                            WHERE ID='${existing.recordset[0].ID}'`;
            await this.logSQLAndExecute(pool, sqlUpd, `Update MJ: Materialized Results for base-view materialization of ${entity.Name}`);
         } else {
            const newId = this.createNewUUID();
            const q = (n: string) => this.qi(n);
            const sqlIns = `INSERT INTO ${this.qs(coreSchema, 'MaterializedResult')} (
                                 ${q('ID')}, ${q('SourceType')}, ${q('SourceEntityID')}, ${q('SchemaName')}, ${q('TableName')}, ${q('ViewName')},
                                 ${q('ParamMode')}, ${q('RefreshStrategy')}, ${q('RefreshSchedule')}, ${q('Status')}, ${q('IntendedWorkload')},
                                 ${q('__mj_CreatedAt')}, ${q('__mj_UpdatedAt')} )
                            VALUES ( '${newId}', 'EntityBaseView', '${entity.ID}', '${esc(matSchema)}', '${esc(tableName)}', '${esc(viewName)}',
                                 'None', 'FullRebuild', ${lit(decl.RefreshSchedule)}, 'Building', ${lit(decl.IntendedWorkload)},
                                 ${this.utcNow()}, ${this.utcNow()} )`;
            await this.logSQLAndExecute(pool, sqlIns, `Insert MJ: Materialized Results for base-view materialization of ${entity.Name}`);
         }

         processedCount++;
         logStatus(`    > Base-view materialization ready for entity "${entity.Name}" → [${matSchema}].[${viewName}]`);
      }

      return { success: true, processedCount };
   }

   /**
    * Phase 2d — classifies a parameterized query's parameters (deterministic render-and-diff) and,
    * when every parameter is a safe row filter, produces the BROAD source SQL the refresh engine
    * materializes (the query with its row-filter WHERE predicates removed). Returns the persistence
    * fields, or a precise refusal (per-parameter reasons) so non-qualifying queries are skipped loudly.
    */
   protected async classifyParameterizedQueryForMaterialization(
      pool: CodeGenConnection,
      queryId: string,
      queryName: string,
      outputColumns: string[],
      currentUser: UserInfo,
   ): Promise<{ qualifies: true; rowFilterColumns: string[]; broadSQL: string; readFilterSpec: ReadFilterSpecEntry[] } | { qualifies: false; reason: string }> {
      const coreSchema = MjCoreSchema();
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider

      // Load the query template + parameter definitions (typed entities for the renderer).
      const qRes = await this.runQueryWithParams(pool, `SELECT SQL, UsesTemplate FROM ${this.qs(coreSchema, 'Query')} WHERE ID = @QID`, { QID: queryId });
      const sqlText = (qRes.recordset[0]?.SQL as string) ?? '';
      const usesTemplate = !!qRes.recordset[0]?.UsesTemplate;
      // NB: QueryParameter has no Sequence column (unlike QueryField) — order by Name for deterministic,
      // stable classification output. (Ordering only affects the persisted spec's element order; the
      // read-time predicate is an AND of all entries, so it's order-independent for correctness.)
      const paramRows = await this.runQueryWithParams(pool, `SELECT Name, Type, SampleValue, DefaultValue, IsRequired, ValidationFilters FROM ${this.qs(coreSchema, 'QueryParameter')} WHERE QueryID = @QID ORDER BY Name`, { QID: queryId });
      const queryParams: MJQueryParameterEntity[] = [];
      for (const row of paramRows.recordset) {
         const pe = await md.GetEntityObject<MJQueryParameterEntity>('MJ: Query Parameters', currentUser);
         pe.LoadFromData(row);
         queryParams.push(pe);
      }

      // Platform-aware Nunjucks renderer — the same SQL-safe filters production uses.
      const platform = this.dbProvider.PlatformKey;
      RunQuerySQLFilterManager.Instance.SetPlatform(platform);
      const dialect = platform === 'postgresql' ? new PostgreSQLDialect() : new SQLServerDialect();
      const templateInput: QueryTemplateInput = { SQL: sqlText, UsesTemplate: usesTemplate, Parameters: queryParams };
      const render: VariantRenderer = (vals) => {
         const res = QueryParameterProcessor.processQueryTemplate(templateInput, vals, undefined, true);
         if (!res.success) {
            throw new Error(res.error ?? 'template render failed');
         }
         return res.processedSQL;
      };

      const paramDefs: QueryParamDef[] = queryParams.map((p) => ({ Name: p.Name, Type: p.Type, SampleValue: p.SampleValue }));
      // Phase 2 is shipped: enable Bucket-1 row-filter broad materialization. The provider now auto-injects
      // the read-time predicate from the persisted ReadFilterSpec (bound params), so a RowFilterBroad
      // materialization is safe to mint. `allowRowFilterBroad` remains the build-level kill switch.
      const classification = ClassifyQueryParameters({ queryName, params: paramDefs, outputColumns, dialect, render, allowRowFilterBroad: true });
      if (!classification.Qualification.qualifies) {
         const detail = classification.PerParam.map((pp) => `${pp.name}: ${pp.verdict.reason}`).join('; ');
         return { qualifies: false, reason: `${classification.Qualification.reason ?? 'parameters not materializable'}${detail ? ` — [${detail}]` : ''}` };
      }
      if (classification.Qualification.paramMode !== 'RowFilterBroad') {
         return { qualifies: false, reason: `parameterization mode '${classification.Qualification.paramMode}' is not supported for materialization in v1 (only RowFilterBroad)` };
      }

      // Build the broad source SQL: render a concrete instance (held values) then strip the row-filter predicates.
      let renderedHeld: string;
      try {
         renderedHeld = render(BuildHeldValues(paramDefs));
      } catch (e) {
         return { qualifies: false, reason: `could not render the query to build broad SQL: ${e instanceof Error ? e.message : String(e)}` };
      }
      const expectedRemovals = classification.Qualification.rowFilterColumns.length;
      const broad = BuildBroadRowFilterSQL(renderedHeld, classification.Qualification.rowFilterColumns, dialect, expectedRemovals);
      if (broad.RemovedCount === 0) {
         return { qualifies: false, reason: `expected to strip row-filter predicate(s) on [${classification.Qualification.rowFilterColumns.join(', ')}] but none were removed from the rendered SQL — refusing to avoid a wrongly-filtered materialization` };
      }
      if (broad.Ambiguous) {
         return { qualifies: false, reason: `expected to strip exactly ${expectedRemovals} row-filter parameter predicate(s) on [${classification.Qualification.rowFilterColumns.join(', ')}] but matched ${broad.RemovedCount} — the parameter predicate(s) cannot be cleanly isolated from other static or same-named predicates on those columns, so a broad materialization would include or exclude rows the live query never would. Refusing (query stays live-only).` };
      }
      return { qualifies: true, rowFilterColumns: classification.Qualification.rowFilterColumns, broadSQL: broad.Sql, readFilterSpec: classification.Qualification.readFilterSpec };
   }

   /**
    * Processes query materialization (CodeGen materialization phase, sub-step C — plan §4.2).
    * Scans queries flagged `IsMaterialized = 1` and, for each that *qualifies* (unparameterized,
    * has declared output fields — see analyzeQueryForMaterialization, §9/§10):
    *   1. derives the materialized table's column shape + synthetic surrogate key,
    *   2. emits the physical table (materialized_<Name>) + wrapper view (materialized_vw<Name>)
    *      via the cross-engine DDL primitive,
    *   3. mints a read-only Virtual Entity over the wrapper view (idempotent — reuses an existing
    *      one), linked back to the source Query,
    *   4. upserts the "MJ: Materialized Results" row (SourceType='Query') and its
    *      MaterializedResultQuery join row linking it to the source Query (no direct
    *      SourceQueryID / MaterializedResultID FK columns — the join table breaks the cycle).
    * Runs BEFORE manageVirtualEntities so the minted entity's fields get synced from the wrapper
    * view in the same run. Population is the refresh driver's job (later phase); Status='Building'.
    * Parameterized queries are skipped with a log (deferred to Phase 2).
    */
   protected async processQueryMaterializations(pool: CodeGenConnection, currentUser: UserInfo): Promise<{ success: boolean; processedCount: number; mintedCount: number }> {
      const coreSchema = MjCoreSchema();
      // Gate the whole method on the IsMaterialized column existing — the flagged-query SELECT below filters on it,
      // and it (like the MaterializedResult table) is added by the materialization Foundation migration. On a DB
      // where that migration hasn't run yet the SELECT would throw and abort the entire codegen pass; with no such
      // column there are no materializations to process anyway. Same defensive pattern as the EDS-column gate below.
      if (!(await this.queryHasIsMaterializedColumn(pool))) return { success: true, processedCount: 0, mintedCount: 0 };
      // Gate the ExternalDataSourceID column ref so the SELECT stays valid on a DB without the EDS schema
      // (PostgreSQL today). When absent, no query can be external, so the flag defaults false everywhere.
      const queryHasEDSCol = await this.queryHasExternalDataSourceColumn(pool);
      const flagged = await this.runQueryWithParams(
         pool,
         `SELECT ID, Name, SQL${queryHasEDSCol ? ', ExternalDataSourceID' : ''} FROM ${this.qs(coreSchema, 'Query')} WHERE IsMaterialized = ${this.boolLit(true)}`,
         {},
      );
      if (flagged.recordset.length === 0) return { success: true, processedCount: 0, mintedCount: 0 };
      // Symmetry with the three sibling gates: the per-query loop below also reads/writes the MaterializedResult
      // TABLE (not just the IsMaterialized column). Don't lean on the "same Foundation migration ships both"
      // coupling — confirm the table itself exists. If a query is flagged but the table is absent (partial schema),
      // skip cleanly instead of throwing mid-loop and aborting the whole codegen pass.
      if (!(await this.materializedResultTableExists(pool))) {
         logStatus(`    > Query materialization: ${flagged.recordset.length} query(ies) flagged IsMaterialized but the MaterializedResult table is absent on this database — skipping (has the materialization migration been applied?)`);
         return { success: true, processedCount: 0, mintedCount: 0 };
      }

      // Enumerate the API-key row-filter layer BEFORE the mint-time RLS gate consults it (see
      // loadAPIKeyRowFilterTargets — an unloaded cache reads 'unknown' and refuses every materialization).
      await this.loadAPIKeyRowFilterTargets(pool);

      const esc = (s: string) => s.replace(/'/g, "''");
      const idLit = (id: string | null | undefined) => (id ? `'${id}'` : 'NULL');
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      let processedCount = 0;
      let mintedCount = 0;

      for (const q of flagged.recordset) {
         const queryId: string = q.ID;
         const queryName: string = q.Name;
         const querySQL: string = (q.SQL as string) ?? '';

         // Qualifying inputs: parameterized? declared output fields?
         const paramCountRes = await this.runQueryWithParams(pool, `SELECT COUNT(*) AS n FROM ${this.qs(coreSchema, 'QueryParameter')} WHERE QueryID = @QID`, { QID: queryId });
         const isParameterized = (paramCountRes.recordset[0]?.n ?? 0) > 0;
         const fieldsRes = await this.runQueryWithParams(pool, `SELECT Name, SQLFullType, IsComputed FROM ${this.qs(coreSchema, 'QueryField')} WHERE QueryID = @QID ORDER BY Sequence`, { QID: queryId });
         const fields = fieldsRes.recordset.map((r: CodeGenQueryRow) => ({ Name: r.Name as string, SQLFullType: r.SQLFullType as string, IsComputed: !!r.IsComputed }));

         // Parameterized queries (Phase 2d): classify via deterministic render-and-diff. A query whose
         // parameters are all safe row filters materializes BROAD (the row-filter predicate is removed)
         // and the filter is re-applied at read; anything not provably a safe row filter is refused with
         // a precise reason. Unparameterized queries skip this entirely.
         let paramMode: 'None' | 'RowFilterBroad' = 'None';
         let rowFilterColumns: string[] = [];
         let broadSQL: string | null = null;
         let readFilterSpec: ReadFilterSpecEntry[] = [];
         if (isParameterized) {
            const pc = await this.classifyParameterizedQueryForMaterialization(pool, queryId, queryName, fields.map((f) => f.Name), currentUser);
            if (!pc.qualifies) {
               logStatus(`    > Skipping materialization of parameterized query "${queryName}": ${pc.reason}`);
               continue;
            }
            paramMode = 'RowFilterBroad';
            rowFilterColumns = pc.rowFilterColumns;
            broadSQL = pc.broadSQL;
            readFilterSpec = pc.readFilterSpec;
         }

         // Phase 3: detect an aggregation key (the grouping columns) so the refresh can compute a stable
         // hash surrogate (the match key for incremental / dirty-group refresh) instead of a synthetic
         // row id. Detect against the BROAD SQL for a row-filter query (the actually-materialized shape),
         // else the raw query SQL. NULL = not keyed → synthetic surrogate + full rebuild (always correct).
         // Detected BEFORE the shape analysis so the surrogate column can be typed for the keyed case.
         const detectSQL = paramMode === 'RowFilterBroad' ? (broadSQL ?? '') : querySQL;
         const matDialect = this.dbProvider.PlatformKey === 'postgresql' ? new PostgreSQLDialect() : new SQLServerDialect();
         const detectedKeyColumns = detectSQL ? DetectAggregationKeyColumns({ sql: detectSQL, dialect: matDialect, fields }) : null;
         // An EXTERNAL query refreshes via rebuildFromExternalQuery, which fetches all rows through the EDS
         // driver and writes a SYNTHETIC row-index surrogate — it cannot compute the per-group combined-key
         // hash and ignores KeyColumns entirely. So minting a keyed (hash-surrogate) entity for an external
         // query would type the PK varchar/text while the refresh fills it with int row indices (a type +
         // semantics mismatch). Force such queries un-keyed → synthetic surrogate + FullRebuild, which the
         // external refresh path supports. (Incremental keyed refresh needs a local __mj_UpdatedAt watermark
         // the EDS router doesn't expose anyway, so nothing is lost.)
         const isExternalQuery = queryHasEDSCol && !!q.ExternalDataSourceID;
         const keyColumns = isExternalQuery ? null : detectedKeyColumns;
         if (isExternalQuery && detectedKeyColumns && detectedKeyColumns.length > 0) {
            logStatus(`    > Query "${queryName}" is external + aggregation-keyed; the external refresh path uses a synthetic row-index surrogate, so materializing it un-keyed (FullRebuild) to keep the PK type/value consistent.`);
         }
         const isKeyed = !!keyColumns && keyColumns.length > 0;
         const keyColumnsLit = isKeyed ? `'${esc(JSON.stringify(keyColumns))}'` : 'NULL';

         // Surrogate PK type MUST match what the refresh actually writes into it: a KEYED materialization's
         // refresh writes the combined-key SHA-256 hash (a fixed-width hex string), so the minted entity's
         // PK is typed as the hash type; an un-keyed one keeps the synthetic auto-identity. Typing it int
         // for a keyed materialization would diverge from the post-refresh varchar/text column (breaking PK
         // typing, keyset pagination, and record lookups against the minted entity).
         const surrogateSQLType = isKeyed
            ? this.dbProvider.getMaterializedHashSurrogateColumnType()
            : this.dbProvider.getMaterializedSurrogateColumnType();

         // The materialized table's column shape is the query's output columns — independent of
         // parameterization (a row-filter query is materialized broad over the same columns). Pass
         // isParameterized:false so the analyzer yields the shape; the param gate above already ran.
         const analysis = AnalyzeQueryForMaterialization({ queryName, isParameterized: false, fields, surrogateSQLType });
         if (!analysis.qualifies) {
            logStatus(`    > Skipping materialization of query "${queryName}": ${analysis.reason}`);
            continue;
         }

         // SQL literals for the row-filter persistence columns (shared by the insert/update branches).
         const rowFilterColumnsLit = rowFilterColumns.length > 0 ? `'${esc(JSON.stringify(rowFilterColumns))}'` : 'NULL';
         const broadSQLLit = broadSQL ? `'${esc(broadSQL)}'` : 'NULL';
         // Phase 2: the structured read-filter spec the provider injects at read time (bound params).
         const readFilterSpecLit = readFilterSpec.length > 0 ? `'${esc(JSON.stringify(readFilterSpec))}'` : 'NULL';

         // Phase 3/4: a keyed aggregation over a SINGLE source table is eligible for incremental in-place
         // refresh (the refresher still guards at runtime: baseline watermark + delete detection).
         // Joins/multi-table sources can't be localized by one watermark → keep FullRebuild (§10 bias).
         // Among eligible ones, a PURELY ADDITIVE aggregation (only SUM/COUNT) uses the MERGE-upsert
         // 'Incremental' path (in-place, no row churn); non-additive uses 'DirtyGroupRecompute' (delete+insert).
         const refreshStrategy = ChooseMaterializationRefreshStrategy({ sql: detectSQL, dialect: matDialect, isKeyed });

         // RLS downgrade gate (§6.2, ships day one) — a materialized query entity does NOT inherit its
         // source entities' row-level security. Refuse to materialize when RLS-safety cannot be proven, to
         // prevent a silent privilege escalation. Asymmetric risk (§10): over-restriction is harmless; the
         // dangerous direction (protected → unprotected) must be loud. The SAME assessment is re-run on every
         // CodeGen pass by detectMaterializationDrift, so a source that LATER gains RLS holds the existing
         // materialization AND revokes its read access rather than leaking (see assessQuerySourceRLSSafety).
         const sourceLinks = await this.runQueryWithParams(pool, `SELECT EntityID FROM ${this.qs(coreSchema, 'vwQueryEntities')} WHERE QueryID = @QID`, { QID: queryId });
         const rlsVerdict = this.assessQuerySourceRLSSafety(md, sourceLinks.recordset.map((r: CodeGenQueryRow) => r.EntityID as string), detectSQL);
         if (!rlsVerdict.safe) {
            logError(
               `    > REFUSING to materialize query "${queryName}": ${rlsVerdict.reason}. Run query analysis so its source entities are linked, or use a base-view materialization (which inherits source RLS). Skipping to avoid a silent privilege escalation.`,
            );
            continue;
         }
         // The resolved source entities (all guaranteed to resolve — the gate above fails closed otherwise)
         // scope the minted entity's read permissions to the INTERSECTION of source read access (C2). Without
         // this, the minted entity would receive broad config-default read permissions and a user who cannot
         // read a source entity could read its rows through the unscoped snapshot.
         const resolvedSourceEntities = sourceLinks.recordset
            .map((r: CodeGenQueryRow) => md.EntityByID(r.EntityID as string))
            .filter((e): e is EntityInfo => !!e);

         // 2) Physical table + wrapper view (create-if-absent; reuse a migration-provided table — §12).
         const codeName = CodeNameFromString(queryName);
         const tableName = `materialized_${codeName}`;
         const viewName = `materialized_vw${codeName}`;
         // CodeName-collision guard (C3): two query names that normalize to the SAME CodeName (e.g. "Sales
         // Report" / "Sales-Report" / "sales report") derive the same physical table. Minting the second would
         // reuse the first's create-if-absent table (wrong columns) and its minted entity, then register a
         // second MaterializedResult pointing at the SAME table — two refreshers clobbering one snapshot from
         // different source SQL. Refuse if the derived table is already owned by a different materialization.
         const tableOwners = await this.runQueryWithParams(
            pool,
            `SELECT mr.SourceType, mrq.QueryID FROM ${this.qs(coreSchema, 'MaterializedResult')} mr
                LEFT JOIN ${this.qs(coreSchema, 'MaterializedResultQuery')} mrq ON mrq.MaterializedResultID = mr.ID
                WHERE mr.SchemaName = @S AND mr.TableName = @T`,
            { S: coreSchema, T: tableName },
         );
         const foreignOwner = tableOwners.recordset.find((row: CodeGenQueryRow) => !(row.SourceType === 'Query' && UUIDsEqual(row.QueryID as string, queryId)));
         if (foreignOwner) {
            logError(
               `    > REFUSING to materialize query "${queryName}": its derived table [${coreSchema}].[${tableName}] (from CodeName "${codeName}") is already owned by a different materialization (SourceType=${foreignOwner.SourceType}, QueryID=${foreignOwner.QueryID ?? 'n/a'}). Two sources whose names normalize to the same CodeName would clobber each other's snapshot — rename one so their CodeNames differ. Skipping.`,
            );
            continue;
         }
         const tableSQL = this.dbProvider.generateMaterializedTableSQL(coreSchema, tableName, analysis.Columns);
         const viewSQL = this.dbProvider.generateMaterializedWrapperViewSQL(coreSchema, viewName, tableName);
         await this.logSQLAndExecute(pool, tableSQL, `Create materialized table for query "${queryName}"`, false, true, this.dbProvider.BatchSeparator);
         await this.logSQLAndExecute(pool, viewSQL, `Create wrapper view for query "${queryName}"`, false, true, this.dbProvider.BatchSeparator);

         // 3) Mint the read-only Virtual Entity over the wrapper view (idempotent by view).
         const existingVE = await this.runQueryWithParams(pool, `SELECT ID FROM ${this.qs(coreSchema, 'vwEntities')} WHERE BaseView = @V AND SchemaName = @S`, { V: viewName, S: coreSchema });
         let generatedEntityId: string | undefined = existingVE.recordset[0]?.ID;
         if (!generatedEntityId) {
            try {
               const createRes = await pool.executeStoredProcedure(`${this.qs(coreSchema, 'spCreateVirtualEntity')}`, {
                  Name: queryName,
                  BaseView: viewName,
                  SchemaName: coreSchema,
                  PrimaryKeyFieldName: analysis.SurrogateColumnName,
                  Description: `Materialized result of query "${queryName}".`,
               });
               generatedEntityId = createRes.recordset?.[0]?.[''] || createRes.recordset?.[0]?.ID || createRes.recordset?.[0]?.Column0;
               if (generatedEntityId) {
                  mintedCount++;
                  await this.addEntityToApplicationForSchema(pool, generatedEntityId, queryName, coreSchema, currentUser);
                  await this.addMaterializedQueryEntityPermissions(pool, generatedEntityId, queryName, resolvedSourceEntities, coreSchema);
                  logStatus(`    > Minted materialized entity "${queryName}" (ID: ${generatedEntityId}) over [${coreSchema}].[${viewName}]`);
               }
            } catch (err) {
               logError(`    > Failed to mint materialized entity for query "${queryName}": ${err instanceof Error ? err.message : String(err)}`);
               continue;
            }
         }

         // If the entity was neither pre-existing nor successfully minted-and-identified, we CANNOT safely link
         // a MaterializedResult — its GeneratedEntityID would be NULL and DataSource:'Materialized' reads could
         // never resolve it — and spCreateVirtualEntity may have created a physical entity we failed to read the
         // ID of (an unrecognized result shape). Fail loud and skip rather than silently writing a broken
         // MaterializedResult row; a human may need to check for an orphaned virtual entity over the view.
         if (!generatedEntityId) {
            logError(`    > Could not resolve the entity ID for materialized query "${queryName}" (spCreateVirtualEntity returned an unrecognized result shape). Skipping to avoid a MaterializedResult with a NULL GeneratedEntityID; check for an orphaned virtual entity over [${coreSchema}].[${viewName}].`);
            continue;
         }

         // 4) Upsert the MJ: Materialized Results row and its MaterializedResultQuery join row. The MR<->Query
         //    link lives in the join table — there is no MaterializedResult.SourceQueryID or
         //    Query.MaterializedResultID column (those direct FKs formed a circular dependency CodeGen rejects;
         //    the join table carries the relationship with both FKs pointing outward).
         const existing = await this.runQueryWithParams(
            pool,
            `SELECT mr.ID FROM ${this.qs(coreSchema, 'MaterializedResult')} mr
                JOIN ${this.qs(coreSchema, 'MaterializedResultQuery')} mrq ON mrq.MaterializedResultID = mr.ID
                WHERE mr.SourceType = @T AND mrq.QueryID = @QID`,
            { T: 'Query', QID: queryId },
         );
         let matResultId: string;
         if (existing.recordset.length > 0) {
            matResultId = existing.recordset[0].ID;
            const sqlUpd = `UPDATE ${this.qs(coreSchema, 'MaterializedResult')}
                              SET GeneratedEntityID=${idLit(generatedEntityId)}, SchemaName='${esc(coreSchema)}', TableName='${esc(tableName)}', ViewName='${esc(viewName)}',
                                  ${this.qi('ParamMode')}='${paramMode}', ${this.qi('RowFilterColumns')}=${rowFilterColumnsLit}, ${this.qi('BroadSQL')}=${broadSQLLit}, ${this.qi('ReadFilterSpec')}=${readFilterSpecLit}, ${this.qi('KeyColumns')}=${keyColumnsLit}, ${this.qi('RefreshStrategy')}='${refreshStrategy}'
                            WHERE ID='${matResultId}'`;
            await this.logSQLAndExecute(pool, sqlUpd, `Update MJ: Materialized Results for query "${queryName}"`);
         } else {
            matResultId = this.createNewUUID();
            const c = (n: string) => this.qi(n);
            const sqlIns = `INSERT INTO ${this.qs(coreSchema, 'MaterializedResult')} (
                                 ${c('ID')}, ${c('SourceType')}, ${c('GeneratedEntityID')}, ${c('SchemaName')}, ${c('TableName')}, ${c('ViewName')},
                                 ${c('ParamMode')}, ${c('RowFilterColumns')}, ${c('BroadSQL')}, ${c('ReadFilterSpec')}, ${c('KeyColumns')}, ${c('RefreshStrategy')}, ${c('Status')}, ${c('__mj_CreatedAt')}, ${c('__mj_UpdatedAt')} )
                            VALUES ( '${matResultId}', 'Query', ${idLit(generatedEntityId)}, '${esc(coreSchema)}', '${esc(tableName)}', '${esc(viewName)}',
                                 '${paramMode}', ${rowFilterColumnsLit}, ${broadSQLLit}, ${readFilterSpecLit}, ${keyColumnsLit}, '${refreshStrategy}', 'Building', ${this.utcNow()}, ${this.utcNow()} )`;
            await this.logSQLAndExecute(pool, sqlIns, `Insert MJ: Materialized Results for query "${queryName}"`);
            // Link the new materialization to its source Query via the join table.
            const joinId = this.createNewUUID();
            const sqlJoinIns = `INSERT INTO ${this.qs(coreSchema, 'MaterializedResultQuery')} (
                                 ${c('ID')}, ${c('MaterializedResultID')}, ${c('QueryID')}, ${c('__mj_CreatedAt')}, ${c('__mj_UpdatedAt')} )
                            VALUES ( '${joinId}', '${matResultId}', '${queryId}', ${this.utcNow()}, ${this.utcNow()} )`;
            await this.logSQLAndExecute(pool, sqlJoinIns, `Link MJ: Materialized Results to Query "${queryName}" via join row`);
         }

         processedCount++;
      }

      // Refresh so manageVirtualEntities (next step) syncs fields for the newly-minted entities.
      if (mintedCount > 0) {
         await md.Refresh();
      }

      return { success: true, processedCount, mintedCount };
   }

   /**
    * Phase 4 (§13/§17.2): scan active materializations and flag those whose source shape has drifted
    * as `DriftHold` (stop refreshing, surface for review). Runs after the entity/field re-sync, so it
    * compares each materialization's provenance against the CURRENT metadata. Flag-and-hold only — never
    * auto-rebuilds. Already-held (`DriftHold`) and `Disabled` rows are skipped.
    */
   protected async detectMaterializationDrift(pool: CodeGenConnection): Promise<{ success: boolean; heldCount: number }> {
      const coreSchema = MjCoreSchema();
      // Gate on MaterializedResult existing — the SELECT below reads it. Absent (materialization migration not yet
      // applied on this DB) ⇒ no materializations exist to check for drift; skip cleanly rather than throwing and
      // aborting the codegen pass.
      if (!(await this.materializedResultTableExists(pool))) return { success: true, heldCount: 0 };
      // Enumerate the API-key row-filter layer BEFORE the per-row C1 re-check / leak guard consults it (see
      // loadAPIKeyRowFilterTargets — an unloaded cache reads 'unknown' and holds every materialization).
      await this.loadAPIKeyRowFilterTargets(pool);
      const rows = await this.runQuery(
         pool,
         `SELECT mr.ID, mr.SourceType, mr.SourceEntityID, mrq.QueryID AS SourceQueryID, mr.GeneratedEntityID, mr.SchemaName, mr.TableName
             FROM ${this.qs(coreSchema, 'MaterializedResult')} mr
             LEFT JOIN ${this.qs(coreSchema, 'MaterializedResultQuery')} mrq ON mrq.MaterializedResultID = mr.ID
             WHERE mr.Status NOT IN ('Disabled', 'DriftHold')`,
      );
      if (rows.recordset.length === 0) return { success: true, heldCount: 0 };

      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      await md.Refresh(); // reflect this run's schema/field sync before judging drift
      let heldCount = 0;
      let failedCount = 0;

      // Per-row isolation: a throw while processing ONE materialization (a transient query read, a dropped
      // source table, a permission edge) must NOT abort reconciliation for the REST — otherwise a single
      // failing row indefinitely defers the C1 RLS re-check + C2 grant re-narrow for every materialization
      // after it (a latent fail-open). Log, count, and continue; the pass reports PARTIAL reconciliation.
      for (const r of rows.recordset) {
         try {
            if (await this.evaluateAndHoldDriftRow(pool, md, r as CodeGenQueryRow, coreSchema)) {
               heldCount++;
            }
         } catch (rowErr) {
            failedCount++;
            logError(`    > Drift/security re-check FAILED for materialization "${r.TableName}" (ID ${r.ID}) — isolated and skipped, continuing with the rest: ${rowErr instanceof Error ? rowErr.message : String(rowErr)}`);
         }
      }
      if (failedCount > 0) {
         logError(`    > detectMaterializationDrift: ${failedCount} materialization(s) failed the drift/security re-check and were skipped — reconciliation is PARTIAL this run (a source that gained RLS on a skipped row may still be granting read). Investigate the logged errors.`);
      }
      return { success: failedCount === 0, heldCount };
   }

   /**
    * Processes ONE materialization row: the C1 RLS re-check, the C2 read-grant re-narrow, the external
    * base-view leak guard, and generic shape/provenance drift. Returns true if the row was held. Extracted
    * from {@link detectMaterializationDrift} so a throw on one row can be isolated by the caller's try/catch
    * instead of aborting reconciliation for every remaining materialization.
    */
   protected async evaluateAndHoldDriftRow(pool: CodeGenConnection, md: Metadata, r: CodeGenQueryRow, coreSchema: string): Promise<boolean> {
      // RLS re-check (C1): a QUERY materialization whose source has SINCE gained a read RLS filter (or lost
      // its source-entity provenance) would keep serving the full unscoped snapshot to every user — the
      // mint-time gate cannot see a change made after minting. Re-run the same assessment here and, when it
      // now fails, hold the materialization AND revoke the minted entity's read access: a precomputed
      // snapshot cannot enforce per-user scoping, so fail closed until a human authors protection. Base-view
      // materializations re-apply the source entity's RLS at read time (they reuse the source entity), so
      // they are exempt from this check.
      if (r.SourceType === 'Query' && !r.SourceQueryID) {
         // FAIL CLOSED on LOST PROVENANCE. `SourceQueryID` comes from a LEFT JOIN on MaterializedResultQuery.
         // `spDeleteQuery` cascade-deletes that join row, but everything the join row protected SURVIVES: the
         // MaterializedResult, the minted read-only virtual entity, its EntityPermission read grants, and the
         // already-POPULATED materialized_<Name> table. With a NULL QueryID the C1 RLS re-check and the C2 grant
         // re-narrow below are both unreachable, `gatherDriftFacts`' Query branch returns all-empty arrays,
         // `evaluateMaterializationDrift` returns `{drift:false}`, and Status stays 'Active' — so the guard whose
         // whole job is to revoke read + hold could never fire again and the unscoped snapshot would keep serving
         // indefinitely. A query materialization that cannot name its source query has, by definition, lost the
         // provenance every one of those safety checks is computed from, so treat it as drift and drive it down
         // the established revoke-then-hold path. Over-holding is harmless (a human can relink and re-activate);
         // under-holding is the leak.
         await this.revokeReadAndHoldMaterialization(
            pool,
            r,
            coreSchema,
            'PROVENANCE DRIFT',
            'its MaterializedResultQuery link is gone (the source query was deleted), so the RLS re-check and read-grant re-narrow can no longer be computed for it',
         );
         return true;
      }
      if (r.SourceType === 'Query' && r.SourceQueryID) {
         const qe = await this.runQueryWithParams(pool, `SELECT EntityID FROM ${this.qs(coreSchema, 'QueryEntity')} WHERE QueryID = @Q`, { Q: r.SourceQueryID as string });
         const sourceEntityIds = qe.recordset.map((x: CodeGenQueryRow) => x.EntityID as string);
         // Load the query text so the P1 under-linking guard can parse it for source tables the QueryEntity
         // links may have missed (see assessQuerySourceRLSSafety). Best-effort: if the read fails, the
         // linked-source checks still run — only a POSITIVE unlinked-RLS detection changes the verdict.
         const qSqlRes = await this.runQueryWithParams(pool, `SELECT SQL FROM ${this.qs(coreSchema, 'Query')} WHERE ID = @Q`, { Q: r.SourceQueryID as string });
         const driftSQL = (qSqlRes.recordset?.[0] as CodeGenQueryRow)?.SQL as string | undefined;
         const rlsVerdict = this.assessQuerySourceRLSSafety(md, sourceEntityIds, driftSQL);
         if (!rlsVerdict.safe) {
            await this.revokeReadAndHoldMaterialization(pool, r, coreSchema, 'RLS DRIFT', rlsVerdict.reason ?? 'source RLS drift');
            return true; // already held for the leak; the shape-drift check below is moot
         }
         // Leak 2 (C2 ongoing): RLS is still safe, but a role may have LOST plain read on a source since mint.
         // The intersection grant is computed once at mint and never re-narrowed by the RLS check above, so
         // re-narrow it here to the CURRENT source-read intersection — otherwise a role that lost read on a
         // source keeps reading the snapshot's rows it can no longer read live. Re-narrow only (never re-grant).
         if (r.GeneratedEntityID) {
            const sourceEntities = sourceEntityIds.map((id) => md.EntityByID(id)).filter((e): e is EntityInfo => !!e);
            const revoked = await this.reconcileMaterializedQueryEntityReadGrants(pool, r.GeneratedEntityID as string, r.TableName as string, sourceEntities);
            if (revoked > 0) {
               logStatus(`    > PERMISSION DRIFT: materialized entity "${r.TableName}" → revoked ${revoked} over-broad read grant(s) (a role can no longer read every source).`);
            }
         }
      }

      // SECURITY (Leak 1 drift side): an existing base-view materialization of an EXTERNAL read-RLS-protected
      // entity leaks (the mirror is readable via raw queries, but the entity's live reads are RLS-refused and
      // the read path never re-applies RLS to an external mirror). The mint gate refuses NEW ones; hold any
      // that already exist (or whose entity became external/RLS after minting) so refresh stops — and flag for
      // a human to drop the mirror. (Local base-view RLS is safe and not held.)
      if (r.SourceType === 'EntityBaseView' && r.SourceEntityID) {
         const bvEntity = md.EntityByID(r.SourceEntityID as string);
         if (bvEntity && bvEntity.ExternalDataSourceID && this.entityHasRowLevelRestriction(bvEntity)) {
            // EMPTY the mirror now — it holds remote rows the live path refuses under RLS, and DriftHold alone
            // would only stop FUTURE refreshes while leaving the already-populated rows queryable via raw SQL
            // over the wrapper view. Emptying (not dropping) removes the leaked data without breaking any object
            // dependency; the wrapper view remains but returns nothing. Then DriftHold so refresh never refills it.
            await this.logSQLAndExecute(
               pool,
               `DELETE FROM ${this.qs(r.SchemaName as string, r.TableName as string)}`,
               `Empty external RLS base-view mirror "${r.TableName}" (leak guard — mirror exposed RLS-refused rows)`,
            );
            await this.logSQLAndExecute(
               pool,
               `UPDATE ${this.qs(coreSchema, 'MaterializedResult')} SET ${this.qi('Status')}='DriftHold' WHERE ID='${r.ID}'`,
               `Flag external RLS base-view materialization "${r.TableName}" as DriftHold (leak guard)`,
            );
            logError(`    > RLS LEAK GUARD: base-view materialization "${r.TableName}" mirrors an EXTERNAL row-restricted entity ("${bvEntity.Name}" — role RLS and/or an API-key row filter) → mirror EMPTIED + DriftHold (refresh stopped). It exposed rows the live path refuses under RLS.`);
            return true;
         }
      }

      const facts = await this.gatherDriftFacts(pool, md, r as CodeGenQueryRow, coreSchema);
      const verdict = EvaluateMaterializationDrift(facts);
      if (verdict.drift) {
         // Fail-closed on ANY hold of a QUERY materialization: once held, the row drops out of
         // detectMaterializationDrift's `Status NOT IN ('DriftHold', ...)` scan, so the C1 RLS re-check and the
         // C2 grant re-narrow above NEVER run for it again. A query virtual entity's reads are NOT status-gated
         // (they always read `materialized_vw…`), so a still-readable held snapshot whose source LATER gains RLS
         // (or whose role loses source read) would leak the full unscoped rows. Revoke read access on the hold to
         // close that window now, mirroring the RLS-drift revoke above. Base-view mats reuse the source entity
         // (RLS re-applied at read time via the status-gated effective base view), so they have no minted grant here.
         if (r.SourceType === 'Query' && r.GeneratedEntityID) {
            await this.revokeMaterializedEntityReadAccess(pool, r.GeneratedEntityID as string, r.TableName as string, `drift hold — ${verdict.reason ?? 'shape/provenance drift'}`);
         }
         await this.logSQLAndExecute(
            pool,
            `UPDATE ${this.qs(coreSchema, 'MaterializedResult')} SET ${this.qi('Status')}='DriftHold' WHERE ID='${r.ID}'`,
            `Flag materialization "${r.TableName}" as DriftHold`,
         );
         logStatus(`    > DRIFT: materialization "${r.TableName}" → DriftHold — ${verdict.reason}`);
         return true;
      }
      return false;
   }

   /**
    * THE single rule for "which of an entity's fields get materialized" in a base-view materialization. Every
    * site that computes a base-view column set — the MINT (physical table + wrapper view), the DRIFT comparison,
    * and the runtime REFRESH mirror — must use this one predicate, or they judge each other's output as drift.
    *
    * Rule: for an EXTERNAL entity, virtual fields are MJ-computed and absent from the remote source, so the
    * refresh mirror only materializes non-virtual columns and the mint must match. A LOCAL base view computes its
    * virtual columns in the view itself, so `SELECT * FROM <baseView>` includes them and every field is kept.
    * (`MaterializationRefresher.rebuildFromExternalEntity` applies `!f.IsVirtual` on the external path only — the
    * same rule, expressed in a context where "external" is already established.)
    */
   protected materializedEntityFields(entity: EntityInfo): EntityFieldInfo[] {
      return entity.Fields.filter((f) => !(entity.ExternalDataSourceID && f.IsVirtual));
   }

   /**
    * The established fail-closed "stop serving this materialization" sequence, shared by every branch that must
    * take a query materialization out of service.
    *
    * Revoke read FIRST, then flag DriftHold. The revoke is the security-critical action (it closes the leak — a
    * snapshot serving unscoped source rows); DriftHold only stops FUTURE refreshes. Revoke-first means that if
    * the second statement fails, the readable window is already closed (fail-safe) — whereas DriftHold-then-revoke
    * would leave read OPEN if the revoke failed. A row with no minted entity has no grant row to flip; it is still
    * held.
    */
   protected async revokeReadAndHoldMaterialization(
      pool: CodeGenConnection,
      r: CodeGenQueryRow,
      coreSchema: string,
      label: string,
      reason: string,
   ): Promise<void> {
      if (r.GeneratedEntityID) {
         await this.revokeMaterializedEntityReadAccess(pool, r.GeneratedEntityID as string, r.TableName as string, reason);
      }
      await this.logSQLAndExecute(
         pool,
         `UPDATE ${this.qs(coreSchema, 'MaterializedResult')} SET ${this.qi('Status')}='DriftHold' WHERE ID='${r.ID}'`,
         `Flag materialization "${r.TableName}" as DriftHold (${label.toLowerCase()})`,
      );
      logError(`    > ${label}: materialization "${r.TableName}" → read access revoked + DriftHold — ${reason}`);
   }

   /** Gathers the drift-relevant existence facts for one materialization against current metadata. */
   protected async gatherDriftFacts(pool: CodeGenConnection, md: Metadata, r: CodeGenQueryRow, coreSchema: string): Promise<MaterializationDriftFacts> {
      if (r.SourceType === 'EntityBaseView') {
         const entity = r.SourceEntityID ? md.EntityByID(r.SourceEntityID as string) : undefined;
         if (!entity) {
            return { sourceType: 'EntityBaseView', baseView: { sourceEntityExists: false, currentEntityFields: [], materializedColumns: [] } };
         }
         const materializedColumns = await this.getMaterializedTableColumns(pool, r.SchemaName as string, r.TableName as string);
         return {
            sourceType: 'EntityBaseView',
            // MUST use the same field-exclusion rule the MINT and the REFRESH use ({@link materializedEntityFields}).
            // Comparing the UNFILTERED field list against the mirror's columns made every external entity with an
            // IsVirtual field look like it had drifted the very first run after minting (added=[<virtual fields>])
            // → Status='DriftHold' → permanent live-only fallback, and DriftHold rows are excluded from the sweep,
            // so it could never recover. The comparison has to be apples-to-apples with what was actually built.
            baseView: { sourceEntityExists: true, currentEntityFields: this.materializedEntityFields(entity).map((f) => f.Name), materializedColumns },
         };
      }

      // Query case — provenance via QueryEntity / QueryField / QueryDependency, plus output-shape facts.
      const missingSourceEntities: string[] = [];
      const missingSourceFields: string[] = [];
      const missingComposedQueries: string[] = [];
      // Output-shape facts (§13 drift): the query's CURRENT declared output columns (ALL fields) vs the
      // snapshot table's actual DATA columns. Detects a SELECT-list edit on a create-if-absent table that
      // provenance existence checks can't see. Both empty-tolerant downstream.
      let currentOutputColumns: string[] = [];
      let materializedColumns: string[] = [];
      if (r.SourceQueryID) {
         const qid = r.SourceQueryID as string;
         const qe = await this.runQueryWithParams(pool, `SELECT EntityID FROM ${this.qs(coreSchema, 'QueryEntity')} WHERE QueryID = @Q`, { Q: qid });
         for (const row of qe.recordset) {
            if (!md.EntityByID(row.EntityID as string)) missingSourceEntities.push(row.EntityID as string);
         }
         // ONE QueryField read serves BOTH needs: the output-shape column set (ALL Names) and the provenance
         // field check (rows whose SourceEntityID+SourceFieldName are both known — only those are judged, to
         // avoid false positives from incomplete/LLM-inferred provenance; filtered in JS below).
         const qf = await this.runQueryWithParams(
            pool,
            `SELECT Name, SourceEntityID, SourceFieldName FROM ${this.qs(coreSchema, 'QueryField')} WHERE QueryID = @Q`,
            { Q: qid },
         );
         // Both sides of the output-shape comparison must exclude the SAME system columns: the synthetic
         // surrogate PK and any __mj_* columns are always present in the materialized table but are stripped
         // from materializedColumns below. A query that legitimately PROJECTS a __mj_* column (e.g. SELECT
         // __mj_UpdatedAt) would otherwise appear only in currentOutputColumns → a phantom "added" drift that
         // false-flags DriftHold. Applying the identical filter here keeps the comparison apples-to-apples.
         const surrogate = MATERIALIZATION_SURROGATE_COLUMN.toLowerCase();
         const isOutputShapeColumn = (name: string): boolean => {
            const lc = name.trim().toLowerCase();
            return lc !== surrogate && !lc.startsWith('__mj_');
         };
         currentOutputColumns = qf.recordset.map((row: CodeGenQueryRow) => String(row.Name)).filter(isOutputShapeColumn);
         for (const row of qf.recordset) {
            if (row.SourceEntityID == null || row.SourceFieldName == null) continue;
            const ent = md.EntityByID(row.SourceEntityID as string);
            const fieldName = String(row.SourceFieldName);
            if (!ent) {
               missingSourceFields.push(`${row.SourceEntityID}.${fieldName}`);
            } else if (!ent.Fields.find((f) => f.Name.trim().toLowerCase() === fieldName.trim().toLowerCase())) {
               missingSourceFields.push(`${ent.Name}.${fieldName}`);
            }
         }
         const qd = await this.runQueryWithParams(pool, `SELECT DependsOnQueryID FROM ${this.qs(coreSchema, 'QueryDependency')} WHERE QueryID = @Q`, { Q: qid });
         const depIds = qd.recordset.map((row: CodeGenQueryRow) => row.DependsOnQueryID as string).filter((d): d is string => !!d);
         if (depIds.length > 0) {
            // ONE set-based existence check instead of a SELECT per dependency (was an N+1 cascade — K
            // round trips per materialization). DependsOnQueryID values are DB-sourced UUIDs; single-quote
            // escaped defensively. Case-insensitive membership handles SS-uppercase vs stored casing.
            const inList = depIds.map((d) => `'${d.replace(/'/g, "''")}'`).join(', ');
            const existing = await this.runQuery(pool, `SELECT ID FROM ${this.qs(coreSchema, 'Query')} WHERE ID IN (${inList})`);
            const existingSet = new Set(existing.recordset.map((row: CodeGenQueryRow) => String(row.ID).toLowerCase()));
            for (const d of depIds) {
               if (!existingSet.has(d.toLowerCase())) missingComposedQueries.push(d);
            }
         }
         const rawCols = await this.getMaterializedTableColumns(pool, r.SchemaName as string, r.TableName as string);
         // Same exclusion as currentOutputColumns (see isOutputShapeColumn above) — surrogate + __mj_* columns
         // are not part of the query's declared output shape.
         materializedColumns = rawCols.filter(isOutputShapeColumn);
      }
      return { sourceType: 'Query', query: { missingSourceEntities, missingSourceFields, missingComposedQueries, currentOutputColumns, materializedColumns } };
   }

   /** Actual column names of a materialized table (via INFORMATION_SCHEMA), for drift comparison. */
   protected async getMaterializedTableColumns(pool: CodeGenConnection, schema: string, table: string): Promise<string[]> {
      const esc = (s: string) => s.replace(/'/g, "''");
      const res = await this.runQuery(
         pool,
         `SELECT COLUMN_NAME AS cn FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='${esc(schema)}' AND TABLE_NAME='${esc(table)}' ORDER BY ORDINAL_POSITION`,
      );
      return res.recordset.map((row: CodeGenQueryRow) => row.cn as string);
   }

   /**
    * Derives an entity name from a view name by removing common prefixes (vw, v_)
    * and converting to a human-friendly format.
    */
   protected deriveEntityNameFromView(viewName: string): string {
      let name = viewName;
      // Remove common view prefixes
      if (name.startsWith('vw')) name = name.substring(2);
      else if (name.startsWith('v_')) name = name.substring(2);
      // Add spaces before capital letters (PascalCase → "Pascal Case")
      name = name.replace(/([a-z])([A-Z])/g, '$1 $2');
      return name.trim();
   }

   /**
    * Primary function to manage metadata within the CodeGen system. This function will call a series of sub-functions to manage the metadata.
    * @param pool - the ConnectionPool object to use for querying and updating the database
    * @returns
    */
   /** What the metadata phase needs for declared columns and field settings, or null when none exist. */
   protected async createDeclaredMetadataContext(pool: CodeGenConnection): Promise<DeclaredMetadataContext | null> {
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      // Entities created earlier in this run are not in the cached metadata yet.
      if (ManageMetadataBase.newEntityList.length > 0) {
         await md.Refresh();
      }
      const run = new DeclaredColumnRun({
         Entities: md.Entities,
         ExcludeSchemas: configInfo.excludeSchemas ?? [],
         File: ManageMetadataBase.GetFileSchemaInfo(),
         Platform: this.dbProvider.PlatformKey,
         RetractRemovedFileColumns: configInfo.retractRemovedSoftKeys === true,
      });
      if (run.IsEmpty) {
         return null;
      }
      return {
         Run: run,
         Schema: MjCoreSchema(),
         Dialect: this.dbProvider.Dialect,
         Database: {
            Query: async sql => (await pool.query(sql)).recordset as FieldRow[],
            Execute: async (sql, description) => { await SQLLogging.LogSQLAndExecute(pool, sql, description); },
            ApplyColumnChange: change => this.dbProvider.ApplyComputedColumnChange(pool, change),
            StoredExpression: expression => this.dbProvider.StoredExpression(pool, expression),
         },
      };
   }

   /**
    * Puts the declared computed columns in their tables, and logs every problem. Returns false when a
    * declaration cannot work, so nothing was changed. When only the change of a table failed, the
    * others are in place and the pass must go on: their fields still need records.
    */
   protected async applyDeclaredComputedColumns(context: DeclaredMetadataContext): Promise<boolean> {
      const computed = await ApplyComputedColumns(context);
      for (const error of context.Run.Errors) logError(error.message);
      if (computed === null) return false;
      // A new column's field row is inserted with its record.
      ManageMetadataBase.PendingDeclaredFields = new Map(computed.Records.map(({ Entity, Field, Record }) => [
         ManageMetadataBase.DeclaredFieldKey(Entity.ID, Field),
         PendingFieldFor(FieldPlanFor(context.Run, Entity.Name), Field, Record),
      ]));
      // An IS-A child's view selects the column from the same table.
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      for (const { Entity } of computed.Records) {
         const views = EntitiesNotInExcludedSchemas(ViewsWithTableOf(Entity, md.Entities), configInfo.excludeSchemas ?? []).map(e => e.Name);
         ManageMetadataBase.AddNewEntitiesToModifiedList(views);
         // Where views do not follow their table, the parent gets the field only once its own view is written.
         if (this.dbProvider.NeedsViewRefresh) continue;
         for (const child of views.filter(name => name !== Entity.Name)) {
            ManageMetadataBase.AddEntityRequiringViewRegen(child, 'InheritedComputedColumn');
         }
      }
      return true;
   }

   public async ManageMetadata(pool: CodeGenConnection, currentUser: UserInfo): Promise<boolean> {
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      // Auto-exclude platform-specific system schemas.
      // We mutate configInfo.excludeSchemas directly so that all downstream code
      // (including createExcludeTablesAndSchemasFilter) picks up the exclusions.
      const systemSchemas = this.dbProvider.getSystemSchemasToExclude();
      if (systemSchemas.length > 0) {
         if (!configInfo.excludeSchemas) {
            configInfo.excludeSchemas = [];
         }
         for (const s of systemSchemas) {
            if (!configInfo.excludeSchemas.includes(s)) {
               configInfo.excludeSchemas.push(s);
            }
         }
      }
      // Ensure the platform's metadata-management support objects exist and
      // match this CodeGenLib version. These routines/views are CodeGen's own
      // machinery — when the provider supplies DDL (PostgreSQL), we install it
      // idempotently here rather than depending on migrations to have shipped
      // it. Nothing below can work without them, so a failure here is fatal.
      const supportObjectsSQL = this.dbProvider.getMetadataSupportObjectsSQL(MjCoreSchema());
      if (supportObjectsSQL) {
         try {
            await pool.query(supportObjectsSQL);
            logStatus('   Ensured metadata-management support objects (views/routines) are current');
         }
         catch (e) {
            logError(`   Error ensuring metadata-management support objects: ${e instanceof Error ? e.message : e}`);
            return false;
         }
      }

      // Settle base-view column exclusions BEFORE anything generates a view. The decision depends on
      // whether this database's field prune can be told to leave the excluded columns' metadata
      // alone, which is a database fact and therefore only knowable here.
      await this.resolveBaseViewExclusionSupport(pool);

      // Authored exclude list (sys, staging, …) must be captured BEFORE includeSchemas is
      // compiled into excludeSchemas. Heal EXEC statements use that original list plus
      // @IncludedSchemaNames — never the sibling snapshot of this machine's database.
      SnapshotAuthoredExcludeSchemas(configInfo.excludeSchemas);

      // Resolve the opt-in `includeSchemas` scope BEFORE the exclude snapshot below and before
      // createNewEntities() runs. An entry that matches no schema fails the step (#3384), after the
      // scope is applied, so the rest of the run still uses the entries that do match.
      const includeScope = await this.ResolveIncludeSchemaScope(pool);
      if (includeScope === null) {
         return false;
      }

      const excludeSchemas = configInfo.excludeSchemas ? [...configInfo.excludeSchemas] : [];

      let bSuccess = includeScope;
      let start = new Date();
      
      // Very early FK check - before any operations

      // Entity declarations are read before anything that consults additionalSchemaInfo.
      if (! await this.LoadEntityDeclarations(pool, excludeSchemas)) {
         bSuccess = false;
      }

      // Load SchemaInfo records early so that EntityNamePrefix/Suffix rules from the
      // database are available when createNewEntities() names new entities.
      logStatus('   Loading SchemaInfo records for entity name rules...');
      if (! await this.loadSchemaInfoRecords(pool)) {
         logError('   Error loading SchemaInfo records');
         bSuccess = false;
      }
      logStatus(`    > Loaded SchemaInfo records in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);

      // Apply schema prefixes from additionalSchemaInfo.json (if configured)
      // This enriches SchemaInfo records with entity name prefix/suffix rules
      // derived from DBAutoDoc analysis, before new entity creation uses them.
      this.applySchemaPrefixesFromConfig();

      start = new Date();
      logStatus('   Creating new entities...');
      if (! await this.createNewEntities(pool, currentUser)) {
         logError('   Error creating new entities');
         bSuccess = false;
      }
      logStatus(`    > Created new entities in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);

      start = new Date();
      logStatus('   Updating existing entities...');
      if (! await this.updateExistingEntitiesFromSchema(pool, excludeSchemas)) {
         logError('   Error updating existing entities');
         bSuccess = false;
      }
      logStatus(`    > Updated existing entities in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);

      start = new Date();
      logStatus('   Scanning for tables that were deleted where entity metadata still exists...');
      if (! await this.checkAndRemoveMetadataForDeletedTables(pool, excludeSchemas)) {
         logError('   Error removing metadata for tables that were removed');
         bSuccess = false;
      }
      logStatus(`    > Removed metadata for deleted tables in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);

      start = new Date();
      logStatus('   Recompiling base views...');
      const sqlUtility = MJGlobal.Instance.ClassFactory.CreateInstance<SQLUtilityBase>(SQLUtilityBase)!;

      const adminSchema = GetSettingValue('mj_core_schema', '__mj');
      const schemasToExclude = GetSettingValue('recompile_mj_views', true)
        ? excludeSchemas.filter((s) => s !== adminSchema)
        : excludeSchemas;
      if (! await sqlUtility.recompileAllBaseViews(pool, schemasToExclude, true, ManageMetadataBase._newEntityList/*exclude the newly created entities from the above step the first time we run as those views don't exist yet*/)) {
         if (sqlUtility.LastRecompileHadHardFailure) {
            logError('   Error: Base view catalog drift probe failed');
            bSuccess = false;
         } else {
            LogMessage('   Warning: Non-Fatal error recompiling base views', SeverityType.Warning, false);
            // many times the former versions of base views will NOT succesfully recompile, so don't consider that scenario to be a
            // failure for this entire function
         }
      }
      logStatus(`    > Recompiled base views in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);
      // Keep pre-6.1 hierarchies working: opt in the self-referencing FKs that already had a Root*
      // column before the field sync and view regeneration below drop it (#5976).
      if (! await this.seedLegacyHierarchyConfiguration(pool, excludeSchemas)) {
         logError('   Error seeding hierarchy configuration for legacy self-referencing foreign keys');
         bSuccess = false;
      }

      start = new Date();
      // Computed columns go into the tables first, so the field pass below reads them.
      const declared = await this.createDeclaredMetadataContext(pool);
      if (declared && !await this.applyDeclaredComputedColumns(declared)) {
         return false;
      }
      if (declared && declared.Run.Errors.length > 0) {
         bSuccess = false;
      }
      logStatus('   Managing entity fields...');
      // note that we skip Advanced Generation here because we do it again later when the manageSQLScriptsAndExecution occurs in SQLCodeGen class
      // Also skip deleting unneeded fields on this first pass — base views haven't been regenerated yet,
      // so virtual fields (which come from view JOINs) would be incorrectly identified as orphaned and deleted.
      // Deletion runs on the second pass (in sql_codegen.ts) after views are current.
      if (! await this.ManageEntityFields(pool, excludeSchemas, false, false, currentUser, true, true)) {
         logError('   Error managing entity fields');
         bSuccess = false;
      }
      logStatus(`    > Managed entity fields in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);
      // `Fields` settings shape the views the SQL pass is about to write.
      if (declared) {
         ManageMetadataBase.addNewEntitiesToModifiedList(await ApplyFieldSettings(declared));
      }
      start = new Date();
      logStatus('   Managing entity relationships...');
      if (! await this.manageEntityRelationships(pool, excludeSchemas, md)) {
         logError('   Error managing entity relationships');
         bSuccess = false;
      }
      logStatus(`    > Managed entity relationships in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);

      if (ManageMetadataBase.newEntityList.length > 0) {
         await this.generateNewEntityDescriptions(pool, md, currentUser); // don't pass excludeSchemas becuase by definition this is the NEW entities we created
      }

      // Config-driven virtual entity creation — run BEFORE manageVirtualEntities
      // so newly created entities get their fields synced in the next step
      const vecResult = await this.processVirtualEntityConfig(pool, currentUser, md, excludeSchemas);
      if (vecResult.createdCount > 0) {
         logStatus(`    > Created ${vecResult.createdCount} virtual entit${vecResult.createdCount === 1 ? 'y' : 'ies'} from config`);
         // Refresh metadata so manageVirtualEntities can find the newly-created entities
         // in the cache — otherwise EntityByName() returns null and field sync is silently skipped
         const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
         await md.Refresh();
      }

      // Config-driven query materialization — mint read-only Virtual Entities over materialized
      // query results. Runs BEFORE manageVirtualEntities so the minted entities' fields get synced
      // from their wrapper views in this same run (plan §4.2). Internally refreshes metadata when it mints.
      const queryMatResult = await this.processQueryMaterializations(pool, currentUser);
      if (queryMatResult.processedCount > 0) {
         logStatus(`    > Query materialization: processed ${queryMatResult.processedCount} quer${queryMatResult.processedCount === 1 ? 'y' : 'ies'} (${queryMatResult.mintedCount} new entit${queryMatResult.mintedCount === 1 ? 'y' : 'ies'})`);
      }

      const veResult = await this.manageVirtualEntities(pool, excludeSchemas);
      if (! veResult.success) {
         logError('   Error managing virtual entities');
         bSuccess = false;
      }

      // VirtualEntities keys apply after the view-column sync, so a new entity or a new view column
      // gets its configured key in this run — the same second pass external entities get below.
      if (! await this.applyConfiguredVirtualEntityKeys(pool, excludeSchemas, md)) {
         bSuccess = false;
      }

      // External-data-source entities: introspect the REMOTE schema and sync their EntityField rows
      // (the remote analogue of reading the local view's columns for a virtual entity).
      const eeResult = await this.manageExternalEntities(pool, currentUser, excludeSchemas);
      if (! eeResult.success) {
         logError('   Error managing external data source entities');
         bSuccess = false;
      }
      // External entities are processed AFTER the main manageEntityRelationships pass above, so any
      // foreign keys they introspected (now set as soft FKs) need a second relationship pass to be
      // materialized into EntityRelationship records in this same run.
      if (eeResult.relationshipsUpdated) {
         logStatus('   Managing external-entity relationships...');
         if (! await this.manageEntityRelationships(pool, excludeSchemas, md)) {
            logError('   Error managing external entity relationships');
            bSuccess = false;
         }
      }

      // LLM-assisted virtual entity field decoration — identify PKs, FKs, and descriptions
      await this.decorateVirtualEntitiesWithLLM(pool, currentUser, excludeSchemas);

      // Config-driven IS-A relationship setup — set ParentID on child entities
      // Must run AFTER entities exist but BEFORE manageEntityFields() which calls manageParentEntityFields()
      const isaConfigResult = await this.processISARelationshipConfig(pool, excludeSchemas);
      if (isaConfigResult.updatedCount > 0) {
         logStatus(`    > Set ParentID on ${isaConfigResult.updatedCount} IS-A child entit${isaConfigResult.updatedCount === 1 ? 'y' : 'ies'} from config`);
      }

      // Forward validation — verify every DECLARED IS-A (ParentID set by ANY channel: config,
      // @lookup metadata sync, or a prior run) satisfies what the runtime requires. Hard-fails the
      // run on a broken declaration BEFORE manageParentEntityFields() generates code from it.
      const isaValidation = await this.validateISARelationships(pool);
      if (!isaValidation.success) {
         logError(`    > IS-A validation failed: ${isaValidation.errorCount} invalid IS-A declaration${isaValidation.errorCount === 1 ? '' : 's'} (see above). Fix or remove ${isaValidation.errorCount === 1 ? 'it' : 'them'} — the IS-A runtime cannot work as declared.`);
         bSuccess = false;
      }

      // Config-driven Entity attribute updates (e.g., AllowMultipleSubtypes, TrackRecordChanges)
      // Must run AFTER entities exist
      const entityConfigResult = await this.processEntityConfigs(pool, excludeSchemas);
      if (entityConfigResult.updatedCount > 0) {
         logStatus(`    > Updated attributes on ${entityConfigResult.updatedCount} entit${entityConfigResult.updatedCount === 1 ? 'y' : 'ies'} from config`);
      }

      // Config-driven organic key setup — create bridge views and upsert organic key metadata
      // Must run AFTER entities exist. The state before it runs is kept for the retraction pass
      // below: a related row the pass reshapes in place loses the bridge view it referenced.
      const organicKeysBeforeConfig = await this.loadOrganicKeyStateForRetraction(pool);
      const organicKeyResult = await this.processOrganicKeyConfig(pool, excludeSchemas);
      if (organicKeyResult.createdCount > 0 || organicKeyResult.updatedCount > 0 || organicKeyResult.unchangedCount > 0) {
         logStatus(`    > Organic keys: ${organicKeyResult.createdCount} created, ${organicKeyResult.updatedCount} updated, ${organicKeyResult.unchangedCount} unchanged from config`);
      }
      if (!organicKeyResult.success) {
         logError(`   Error processing organic keys: ${organicKeyResult.failedCount} key(s) failed and were not applied — see the errors above`);
         bSuccess = false;
      }

      // Soft FKs, value lists and organic keys that CodeGen wrote from additionalSchemaInfo and the
      // file no longer declares: reported, or removed when retractRemovedSoftKeys is on (#4535).
      if (! await this.retractRemovedConfigDeclarations(pool, organicKeysBeforeConfig, excludeSchemas)) {
         logError('   Error retracting declarations removed from additionalSchemaInfo — see the errors above');
         bSuccess = false;
      }

      // Config-driven base-view materialization — emit the physical table + wrapper view and
      // attach an "MJ: Materialized Results" row to the existing entity. Runs AFTER entity fields
      // are managed so the snapshot shape reflects the current base view (plan §4.1).
      const baseViewMatResult = await this.processBaseViewMaterializations(pool, excludeSchemas);
      if (baseViewMatResult.processedCount > 0) {
         logStatus(`    > Base-view materialization: processed ${baseViewMatResult.processedCount} declaration${baseViewMatResult.processedCount === 1 ? '' : 's'} from config`);
      }

      // Phase 4 (§13/§17.2): flag materializations whose source shape drifted (source entity/field
      // dropped/renamed, or a composed inner query removed) as DriftHold and stop refreshing them —
      // flag-and-hold, never silent auto-rebuild. Runs after the entity/field re-sync so it sees the
      // current schema.
      const driftResult = await this.detectMaterializationDrift(pool);
      if (driftResult.heldCount > 0) {
         logStatus(`    > Materialization drift: held ${driftResult.heldCount} materialization${driftResult.heldCount === 1 ? '' : 's'} for review (Status=DriftHold)`);
      }

      start = new Date();
      logStatus('   Syncing schema info from database...');
      if (! await this.updateSchemaInfoFromDatabase(pool, excludeSchemas)) {
         logError('   Error syncing schema info');
         bSuccess = false;
      }
      logStatus(`    > Synced schema info in ${(new Date().getTime() - start.getTime()) / 1000} seconds`);

      // INTEGRITY CHECK: flag any entity whose base columns are sequenced AFTER its virtual fields
      // (a metadata inconsistency that forces the data-provider save-capture to re-order defensively).
      await this.checkEntityFieldSequenceIntegrity(pool, excludeSchemas);

      return bSuccess;
   }

   /**
    * Resolves the opt-in `includeSchemas` scope into `configInfo.excludeSchemas` (#3384).
    * @returns true when every entry matched a database schema (or none are set), false when an entry
    *          matched none (the scope is still applied), null when the scope could not be resolved.
    */
   public async ResolveIncludeSchemaScope(pool: CodeGenConnection): Promise<boolean | null> {
      // ManageMetadata calls this before its exclude snapshot and before createNewEntities() runs.
      // The universe is queried from the DATABASE
      // rather than taken from loaded metadata on purpose: createNewEntities() discovers tables with no
      // EntityID straight from the database, so a schema MJ has never seen — the exact case an include
      // list exists to protect against, e.g. a client's own schemas in a deployed instance — is absent
      // from Metadata.Entities and would otherwise be adopted on the first run (and then excluded on
      // every run after, orphaning its entity records). No-op when includeSchemas is unset.
      if (!configInfo.includeSchemas || configInfo.includeSchemas.length === 0) {
         return true;
      }
      let allMatched = true;
      try {
         const schemaSQL = `SELECT DISTINCT ${this.qi('SchemaName')} FROM ${this.qs(MjCoreSchema(), 'vwSQLTablesAndEntities')}`;
         const schemaResult = await this.runQuery(pool, schemaSQL);
         const allSchemas: string[] = (schemaResult.recordset ?? [])
            .map((r: { SchemaName?: string }) => r.SchemaName)
            .filter((s: string | undefined): s is string => !!s);
         const unmatched = FindUnmatchedIncludeSchemas(allSchemas, configInfo.includeSchemas);
         if (unmatched.length > 0) {
            allMatched = false;
            logError(`   includeSchemas entr${unmatched.length === 1 ? 'y' : 'ies'} [${unmatched.join(', ')}] match no schema in the database; check for a typo or a dropped schema`);
         }
         const newlyExcluded = ApplyIncludeSchemaScope(allSchemas, configInfo);
         logStatus(
            `   Applied includeSchemas scope [${configInfo.includeSchemas.join(', ')}] — excluded ${newlyExcluded.length} other schema(s) present in the database`
         );
      }
      catch (e) {
         // Proceeding would let CodeGen traverse schemas the include list was meant to keep it off,
         // which can create entity metadata for another app's (or a client's) tables. Fail instead.
         logError(`   Error resolving includeSchemas scope: ${e instanceof Error ? e.message : e}`);
         return null;
      }
      return allMatched;
   }

   /**
    * One-time upgrade step for #5976. Before 6.1, CodeGen projected a `Root<Field>` column for every
    * self-referencing foreign key; 6.1 made that opt-in through `Configuration.Hierarchy.IsHierarchy`.
    * An application schema upgraded without seeding that flag keeps its virtual `Root<Field>`
    * EntityField while the regenerated view drops the column, and every read of the entity fails.
    *
    * This sets `{"Hierarchy":{"IsHierarchy":true}}` (merged into any existing Configuration) on every
    * non-virtual, non-key self-referencing FK whose Configuration has no `Hierarchy` key, when the
    * entity still has a virtual `Root<Field>` EntityField or the database still has the field's
    * `fn<Table><Field>_GetRootID` function. Each seeded field is logged as a warning so the owner can
    * opt out deliberately. The core schema is skipped: its hierarchy fields are seeded by metadata,
    * and its baseline-shipped root functions exist for fields that were deliberately left out.
    */
   protected async seedLegacyHierarchyConfiguration(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const q = (n: string) => this.qi(n);
         const candidateSQL = `SELECT ef.${q('ID')} AS ${q('ID')}, ef.${q('EntityID')} AS ${q('EntityID')}, ef.${q('Name')} AS ${q('Name')},
                                      ef.${q('Configuration')} AS ${q('Configuration')}, e.${q('Name')} AS ${q('EntityName')},
                                      e.${q('SchemaName')} AS ${q('SchemaName')}, e.${q('BaseTable')} AS ${q('BaseTable')}
                               FROM ${this.qs(MjCoreSchema(), 'EntityField')} ef
                               INNER JOIN ${this.qs(MjCoreSchema(), 'Entity')} e ON e.${q('ID')} = ef.${q('EntityID')}
                               WHERE ef.${q('IsVirtual')} = ${this.boolLit(false)}
                                 AND ef.${q('IsPrimaryKey')} = ${this.boolLit(false)}
                                 AND ef.${q('RelatedEntityID')} = ef.${q('EntityID')}`;
         const coreSchema = MjCoreSchema().trim().toLowerCase();
         const candidates = ((await this.runQuery(pool, candidateSQL)).recordset as LegacyHierarchyCandidateRow[])
            .filter(r => !this.isSchemaExcluded(r.SchemaName, excludeSchemas) && r.SchemaName?.trim().toLowerCase() !== coreSchema);
         if (candidates.length === 0) {
            return true;
         }

         const rootFieldSQL = `SELECT ${q('EntityID')}, ${q('Name')} FROM ${this.qs(MjCoreSchema(), 'EntityField')}
                               WHERE ${q('IsVirtual')} = ${this.boolLit(true)} AND ${q('Name')} LIKE 'Root%'`;
         const rootFields = (await this.runQuery(pool, rootFieldSQL)).recordset as Array<{ EntityID: string; Name: string }>;

         const functionSQL = `SELECT ROUTINE_SCHEMA AS "RoutineSchema", ROUTINE_NAME AS "RoutineName"
                              FROM INFORMATION_SCHEMA.ROUTINES
                              WHERE ROUTINE_TYPE = 'FUNCTION' AND LOWER(ROUTINE_NAME) LIKE '%root%id'`;
         // Sent as written: the PostgreSQL auto-quoter would make the catalog's column names case-sensitive.
         const functions = (await pool.query(functionSQL)).recordset as Array<{ RoutineSchema: string; RoutineName: string }>;

         const seeds = this.planLegacyHierarchySeeds(candidates, rootFields, functions);
         for (const seed of seeds) {
            const guard = seed.Row.Configuration === null || seed.Row.Configuration.trim().length === 0
               ? `(${q('Configuration')} IS NULL OR ${q('Configuration')} = '')`
               : `${q('Configuration')} = '${EscapeSQLString(seed.Row.Configuration)}'`;
            const sql = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
                         SET ${q('Configuration')} = '${EscapeSQLString(seed.Configuration)}'
                         WHERE ${q('ID')} = '${seed.Row.ID}' AND ${guard}`;
            await this.logSQLAndExecute(pool, sql, `Seed Hierarchy.IsHierarchy on legacy self-referencing FK ${seed.Row.EntityName}.${seed.Row.Name}`);
            LogWarning(`   Seeded Configuration.Hierarchy.IsHierarchy = true on ${seed.Row.EntityName}.${seed.Row.Name} (${seed.Reason}). ` +
               `This keeps the Root${seed.Row.Name} column it had before 6.1; set IsHierarchy to false to opt out.`);
         }
         return true;
      }
      catch (e) {
         logError(`   Error seeding legacy hierarchy configuration: ${e instanceof Error ? e.message : String(e)}`);
         return false;
      }
   }

   /**
    * Pure decision step of {@link seedLegacyHierarchyConfiguration}: which candidate fields to seed,
    * why, and the Configuration JSON to write. Fields whose Configuration already has a `Hierarchy`
    * key are left alone, as are fields whose Configuration is not valid JSON (with a warning).
    */
   protected planLegacyHierarchySeeds(
      candidates: LegacyHierarchyCandidateRow[],
      rootFields: ReadonlyArray<{ EntityID: string; Name: string }>,
      functions: ReadonlyArray<{ RoutineSchema: string; RoutineName: string }>
   ): LegacyHierarchySeed[] {
      // Function names compare with case and underscores removed, which matches both the
      // `fn<Table><Field>_GetRootID` form and PostgreSQL's snake_case `fn_<table>_<field>_get_root_id`.
      const squash = (v: string) => v.toLowerCase().replace(/_/g, '');
      const functionKeys = new Set(functions.map(f => `${String(f.RoutineSchema).trim().toLowerCase()}.${squash(String(f.RoutineName))}`));
      const rootFieldKeys = new Set(rootFields.map(f => `${NormalizeUUID(String(f.EntityID))}|${String(f.Name).toLowerCase()}`));

      const seeds: LegacyHierarchySeed[] = [];
      for (const row of candidates) {
         let existing: Record<string, unknown> = {};
         const raw = row.Configuration?.trim() ?? '';
         if (raw.length > 0) {
            let parsed: unknown;
            try {
               parsed = JSON.parse(raw);
            } catch {
               LogWarning(`   Not seeding hierarchy on ${row.EntityName}.${row.Name}: its Configuration is not valid JSON`);
               continue;
            }
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
               LogWarning(`   Not seeding hierarchy on ${row.EntityName}.${row.Name}: its Configuration is not a JSON object`);
               continue;
            }
            existing = parsed as Record<string, unknown>;
            if ('Hierarchy' in existing) {
               continue; // an explicit setting, opt-in or opt-out, always wins
            }
         }

         const hasRootField = rootFieldKeys.has(`${NormalizeUUID(String(row.EntityID))}|root${row.Name.toLowerCase()}`);
         const functionKey = `${String(row.SchemaName).trim().toLowerCase()}.${squash(`fn${row.BaseTable}${row.Name}GetRootID`)}`;
         const hasRootFunction = functionKeys.has(functionKey);
         if (!hasRootField && !hasRootFunction) {
            continue;
         }

         seeds.push({
            Row: row,
            Reason: hasRootField ? `virtual Root${row.Name} field present` : `root ID function for ${row.Name} present`,
            Configuration: JSON.stringify({ ...existing, Hierarchy: { IsHierarchy: true } }),
         });
      }
      return seeds;
   }

   /** @deprecated Use {@link ManageMetadata}. */
   public async manageMetadata(pool: CodeGenConnection, currentUser: UserInfo): Promise<boolean> {
      return this.ManageMetadata(pool, currentUser);
   }

   /**
    * INTEGRITY CHECK — in a well-formed entity every base (non-virtual) field sequences BEFORE the
    * virtual/related fields, so the EntityField order matches the base view's `SELECT [base].*, <joins>`
    * column output. The positional save-capture in the data providers (e.g. SQLServerDataProvider's
    * @ResultTable) relies on that alignment. CodeGen inserts newly-discovered columns at an apply-time
    * `MAX(Sequence) + ordinal` placeholder that updateExistingEntityFieldsFromSchema is supposed to renumber; if
    * a base column is left sequenced AFTER a virtual field, the save-capture would mis-route values by
    * position. The providers now compensate (saves stay correct), but the metadata is still wrong — so we
    * scan for it after every metadata pass and log a prominent warning to drive the root cause out over time.
    */
   protected async checkEntityFieldSequenceIntegrity(pool: CodeGenConnection, excludeSchemas: string[]): Promise<void> {
      try {
         const exclPredicate = this.buildExcludeSchemasPredicate(this.qi('SchemaName'), excludeSchemas);
         const excl = exclPredicate.length > 0
            ? `WHERE ${this.qi('EntityID')} IN (SELECT ${this.qi('ID')} FROM ${this.qs(MjCoreSchema(), 'Entity')} WHERE 1=1${exclPredicate})`
            : '';
         const sSQL = `SELECT ${this.qi('EntityID')}, ${this.qi('Entity')}, ${this.qi('Name')}, ${this.qi('Sequence')}, ${this.qi('IsVirtual')}
                       FROM ${this.qs(MjCoreSchema(), 'vwEntityFields')}
                       ${excl}
                       ORDER BY ${this.qi('EntityID')}, ${this.qi('Sequence')}, ${this.qi('Name')}`;
         const result = await this.runQuery(pool, sSQL);
         const rows: Array<{ EntityID: string; Entity: string; Name: string; Sequence: number; IsVirtual: unknown }> = result.recordset;
         const isV = (v: unknown): boolean => v === true || v === 1 || v === '1';

         const grouped = new Map<string, Array<{ Entity: string; Name: string; Sequence: number; IsVirtual: unknown }>>();
         for (const r of rows) {
            const k = String(r.EntityID);
            let arr = grouped.get(k);
            if (!arr) { arr = []; grouped.set(k, arr); }
            arr.push(r);
         }

         const offenders: Array<{ entity: string; fields: string[] }> = [];
         for (const fields of grouped.values()) {
            const virtualSeqs = fields.filter(f => isV(f.IsVirtual)).map(f => f.Sequence);
            if (virtualSeqs.length === 0) continue; // no virtual fields → cannot be out of order
            const minVirtualSeq = Math.min(...virtualSeqs);
            const mis = fields.filter(f => !isV(f.IsVirtual) && f.Sequence > minVirtualSeq).map(f => f.Name);
            if (mis.length > 0) offenders.push({ entity: fields[0].Entity, fields: mis });
         }

         if (offenders.length === 0) return; // healthy

         const bar = '='.repeat(110);
         let msg = `\n${bar}\n` +
                   `⚠️  CODEGEN INTEGRITY WARNING — ${offenders.length} entit${offenders.length === 1 ? 'y has' : 'ies have'} base column(s) sequenced AFTER virtual fields\n` +
                   `${bar}\n` +
                   `   Healthy entities sequence ALL base (non-virtual) fields before virtual/related fields, so EntityField\n` +
                   `   order matches the base view ([base].* then joins) that the data-provider save-capture relies on. When a\n` +
                   `   base column sequences after a virtual field, the capture re-orders defensively (saves stay correct), but\n` +
                   `   the metadata is wrong. Usual cause: a newly-added column's apply-time MAX(Sequence)+ordinal placeholder was not\n` +
                   `   renumbered. Fix the field's Sequence at the source so it sorts with the base columns.\n` +
                   `   Affected (entity: base fields out of order):\n`;
         for (const o of offenders) msg += `      • ${o.entity}: ${o.fields.join(', ')}\n`;
         msg += bar;
         logError(msg);
      } catch (e) {
         logError(`   checkEntityFieldSequenceIntegrity failed: ${e instanceof Error ? e.message : String(e)}`);
      }
   }

   /**
    * Returns true when `schemaName` is inside the active CodeGen schema scope
    * (`includeSchemas` allow-list and `excludeSchemas` deny-list).
    */
   protected isSchemaInScope(schemaName: string | null | undefined, excludeSchemas: string[] = []): boolean {
      return EntityInCustomBaseViewRefreshScope(schemaName ?? '', excludeSchemas, configInfo.includeSchemas);
   }

   protected async manageVirtualEntities(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<{success: boolean, anyUpdates: boolean}> {
      let bSuccess = true;
      // virtual entities are records defined in the entity metadata and do NOT define a distinct base table
      // but they do specify a base view. We DO NOT generate a base view for a virtual entity, we simply use it to figure
      // out the fields that should be in the entity definition and add/update/delete the entity definition to match what's in the view when this runs
      const sql = `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntities')} WHERE VirtualEntity = ${this.boolLit(true)}`;
      const virtualEntitiesResult = await this.runQuery(pool, sql);
      const virtualEntities = (virtualEntitiesResult.recordset ?? []).filter(
         (ve: EntityInfo) => this.isSchemaInScope(ve.SchemaName, excludeSchemas)
      );
      let anyUpdates: boolean = false;
      if (virtualEntities.length > 0) {
         // we have 1+ virtual entities, now loop through them and process each one
         for (const ve of virtualEntities) {
            const {success, updatedEntity} = await this.manageSingleVirtualEntity(pool, ve);
            anyUpdates = anyUpdates || updatedEntity;
            if (! success) {
               logError(`   Error managing virtual entity ${ve.Name}`);
               bSuccess = false;
            }
         }
      }
      return {success: bSuccess, anyUpdates: anyUpdates};
   }

   /**
    * External-data-source analogue of {@link manageVirtualEntities}. For each entity backed by an
    * external data source, introspect the REMOTE schema (via the EDS router resolved through the
    * ClassFactory) and sync its `EntityField` rows to match — the remote equivalent of reading the
    * local INFORMATION_SCHEMA for a virtual/view entity. No-op when there are no external entities.
    */
   /**
    * Whether the current database's `Entity` table has the `ExternalDataSourceID` column. External
    * Data Sources ship as a SQL Server migration only, so on any database/schema that predates it
    * (PostgreSQL today) the column is absent — and ANY raw SQL referencing it throws
    * "column does not exist" and aborts the entire CodeGen run, even for a pure MJ-DB schema with no
    * external entities. Callers gate EDS-specific queries on this so CodeGen stays green everywhere
    * and auto-activates once the column lands on other platforms (mirrors the PG stored-proc guard in
    * metadataSupportObjects.ts). Cross-platform via INFORMATION_SCHEMA; cached for the run (the schema
    * cannot change mid-run).
    */
   protected async entityHasExternalDataSourceColumn(pool: CodeGenConnection): Promise<boolean> {
      // Check the VIEW the gated queries actually read (vwEntities), not the base Entity table — a
      // schema where the table has the column but the view wasn't refreshed to expose it would still
      // throw. (Matches the PG guard in metadataSupportObjects.ts, which also checks the view.)
      return await this.columnExistsInCoreSchema(pool, 'vwEntities', 'ExternalDataSourceID');
   }

   /**
    * Whether the current database's `Query` table has the `ExternalDataSourceID` column. Same rationale as
    * {@link entityHasExternalDataSourceColumn}: External Data Sources ship as a SQL-Server-only migration, so
    * on a DB without it (PostgreSQL today) the column is absent and any raw SQL referencing it aborts the
    * CodeGen run. processQueryMaterializations gates its ExternalDataSourceID reference on this. Cached per run.
    */
   protected async queryHasExternalDataSourceColumn(pool: CodeGenConnection): Promise<boolean> {
      return await this.columnExistsInCoreSchema(pool, 'Query', 'ExternalDataSourceID');
   }

   /**
    * True if the Query table has the IsMaterialized column (added by the materialization Foundation migration).
    * processQueryMaterializations gates on this so codegen doesn't throw on a DB where that migration hasn't run
    * yet (e.g. the PostgreSQL parallel world's object-availability lag) — same defensive pattern as
    * queryHasExternalDataSourceColumn. Cached per run.
    */
   protected async queryHasIsMaterializedColumn(pool: CodeGenConnection): Promise<boolean> {
      return await this.columnExistsInCoreSchema(pool, 'Query', 'IsMaterialized');
   }

   /**
    * True if the MaterializedResult table exists. createNewEntities and detectMaterializationDrift gate their
    * references to it on this so codegen doesn't throw on a DB lacking the materialization schema. Cached per run.
    */
   private _materializedResultTableExists: boolean | null = null;
   protected async materializedResultTableExists(pool: CodeGenConnection): Promise<boolean> {
      if (this._materializedResultTableExists === null) {
         const sql = `SELECT COUNT(*) AS TblExists FROM INFORMATION_SCHEMA.TABLES ` +
                     `WHERE TABLE_SCHEMA = '${MjCoreSchema()}' AND TABLE_NAME = 'MaterializedResult'`;
         const result = await this.runQuery(pool, sql);
         const row = (result.recordset?.[0] ?? {}) as Record<string, unknown>;
         const cnt = row.TblExists ?? row.tblexists ?? 0;
         this._materializedResultTableExists = Number(cnt) > 0;
      }
      return this._materializedResultTableExists;
   }

   protected async manageExternalEntities(pool: CodeGenConnection, currentUser: UserInfo, excludeSchemas: string[] = []): Promise<{success: boolean, anyUpdates: boolean, relationshipsUpdated: boolean}> {
      let bSuccess = true;
      let anyUpdates = false;
      let relationshipsUpdated = false;
      // EDS is provisioned only where its (SQL Server) migration ran. On a database whose Entity table
      // lacks ExternalDataSourceID (e.g. PostgreSQL), there can be no external entities — and the query
      // below would throw and abort the whole CodeGen run — so skip cleanly.
      if (!(await this.entityHasExternalDataSourceColumn(pool))) {
         return {success: true, anyUpdates: false, relationshipsUpdated: false};
      }
      const sql = `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntities')} WHERE ExternalDataSourceID IS NOT NULL`;
      const result = await this.runQuery(pool, sql);
      const externalEntities = (result.recordset ?? []).filter(
         (ee: EntityInfo) => this.isSchemaInScope(ee.SchemaName, excludeSchemas)
      );
      if (externalEntities.length === 0) {
         return {success: true, anyUpdates: false, relationshipsUpdated: false};
      }
      // Lazily load the External Data Sources engine + drivers — ONLY now that we know external
      // entities exist. The dynamic import is deliberate (CLAUDE.md rule #8, category 3: build-tool
      // startup deferral): the common codegen run has no external entities and must not pay the cost
      // of loading pg/mongodb/the engine. The packages are declared deps; importing each triggers its
      // @RegisterClass side effects so the ClassFactory can resolve the router + drivers below.
      // snowflake-sdk is an optional peer the Snowflake driver loads only on connect.
      await import('@memberjunction/external-data-sources');
      await import('@memberjunction/external-data-source-postgres');
      await import('@memberjunction/external-data-source-snowflake');
      await import('@memberjunction/external-data-source-mongodb');
      await import('@memberjunction/external-data-source-sqlserver');
      await import('@memberjunction/external-data-source-mysql');
      await import('@memberjunction/external-data-source-oracle');
      await import('@memberjunction/external-data-source-databricks');
      const router = MJGlobal.Instance.ClassFactory.CreateInstance<ExternalDataSourceReadRouter>(ExternalDataSourceReadRouter);
      if (!router) {
         logError('   Cannot sync external entity fields: no ExternalDataSourceReadRouter is registered. Ensure @memberjunction/external-data-sources (and the relevant driver) are loaded in the CodeGen process.');
         return {success: false, anyUpdates: false, relationshipsUpdated: false};
      }
      // Refresh the in-memory metadata cache so the external entities are present for EntityByName()
      // inside manageSingleExternalEntity / manageSingleVirtualEntityField. External entities are
      // often created/seeded after the CodeGen process loaded metadata at startup; without this
      // refresh, EntityByName() returns null and field sync is SILENTLY skipped — the same gotcha
      // already handled for config-created virtual entities above.
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      await md.Refresh();
      for (const ee of externalEntities) {
         const {success, updatedEntity, relationshipsUpdated: relUpdated} = await this.manageSingleExternalEntity(pool, ee, router, currentUser);
         anyUpdates = anyUpdates || updatedEntity;
         relationshipsUpdated = relationshipsUpdated || relUpdated;
         if (!success) {
            logError(`   Error managing external entity ${ee.Name}`);
            bSuccess = false;
         }
      }
      return {success: bSuccess, anyUpdates, relationshipsUpdated};
   }

   /**
    * Whether an introspected remote object has columns we can safely sync. When false (object
    * missing or zero columns), {@link manageSingleExternalEntity} skips the field sync rather than
    * treating it as "the entity now has no fields" (which would DELETE every EntityField). Pure/testable.
    */
   protected externalObjectIsSyncable(obj: { Columns?: unknown[] } | null | undefined): boolean {
      return !!(obj && Array.isArray(obj.Columns) && obj.Columns.length > 0);
   }

   /**
    * Builds the DELETE for EntityFields no longer present in the freshly-introspected remote object,
    * or '' when nothing should be removed. Field-name matching is case-insensitive. Pure/testable
    * (no DB access) — the data-loss-sensitive computation guarded by {@link externalObjectIsSyncable}.
    */
   protected buildExternalFieldRemoveSQL(schema: string, existingFields: Array<{ ID: string; Name: string }>, introspectedFieldNames: string[]): string {
      const present = new Set(introspectedFieldNames.map(n => n.trim().toLowerCase()));
      const removeIds = existingFields.filter(f => !present.has(f.Name.trim().toLowerCase())).map(f => f.ID);
      if (removeIds.length === 0) {
         return '';
      }
      const idList = removeIds.map(id => `'${id}'`).join(',');
      // Clear FK dependents (value-list entries) before the EntityField delete to avoid an FK violation,
      // mirroring spDeleteUnneededEntityFields. Emitted as two statements separated by the platform terminator.
      return `DELETE FROM ${this.qs(schema, 'EntityFieldValue')} WHERE EntityFieldID IN (${idList});\n` +
             `DELETE FROM ${this.qs(schema, 'EntityField')} WHERE ID IN (${idList})`;
   }

   /**
    * Introspects the remote schema for a single external entity and syncs its `EntityField` rows.
    * Mirrors {@link manageSingleVirtualEntity} but sources the field list from the driver's
    * `IntrospectSchema` (mapped to MJ types via {@link mapExternalNativeTypeToMJ}) instead of the
    * local view's columns, and reuses {@link manageSingleVirtualEntityField} for create/update.
    */
   protected async manageSingleExternalEntity(pool: CodeGenConnection, externalEntity: EntityInfo, router: ExternalDataSourceReadRouter, currentUser: UserInfo): Promise<{success: boolean, updatedEntity: boolean, relationshipsUpdated: boolean}> {
      let bSuccess = true;
      let bUpdated = false;
      let bRelationshipsUpdated = false;
      // Introspection reaches a live remote system. A connection/auth/network failure there must NOT
      // fail the whole CodeGen run (which also regenerates every MJ-DB entity) — treat it as a
      // recoverable warning-skip, leaving this entity's existing fields untouched. Genuine errors in
      // the field-sync logic below still fail (caught by the outer try/catch as success:false).
      let descriptor: Awaited<ReturnType<typeof router.IntrospectExternalSchema>>;
      try {
         descriptor = await router.IntrospectExternalSchema(externalEntity.ExternalDataSourceID, externalEntity.SchemaName || undefined, currentUser);
      } catch (e: unknown) {
         // Surface via logError (not logStatus) so a genuine driver bug isn't invisible in a green run —
         // but still recover (success:true) so one unreachable remote source can't fail the whole run.
         logError(`   ⚠️  External entity ${externalEntity.Name}: remote schema introspection failed (${e instanceof Error ? e.message : String(e)}) — skipping this entity (left untouched); CodeGen run continues.`);
         return {success: true, updatedEntity: false, relationshipsUpdated: false};
      }
      try {
         // Find the remote object backing this entity (prefer ExternalObjectName; fall back to
         // BaseTable/Name). Match on bare or schema-qualified name, case-insensitively.
         const target = (externalEntity.ExternalObjectName || externalEntity.BaseTable || externalEntity.Name || '').trim().toLowerCase();
         const obj = descriptor.Objects.find(o =>
            o.Name.trim().toLowerCase() === target ||
            `${o.Schema ?? ''}.${o.Name}`.trim().toLowerCase() === target);
         if (!obj) {
            logStatus(`   ⚠️  External entity ${externalEntity.Name}: remote object '${externalEntity.ExternalObjectName ?? externalEntity.Name}' not found in introspected schema — skipping this entity (left untouched); CodeGen run continues.`);
            // Recoverable skip (misconfigured/unreachable object): leave the entity untouched and
            // continue the run rather than failing the whole metadata pass for one external entity.
            return {success: true, updatedEntity: false, relationshipsUpdated: false};
         }
         // Guard the degenerate "found but zero columns" case the same way as "not found": a
         // permission-limited / transient / partial introspection that returns an object shell with
         // no columns must NOT be treated as "the entity now has no fields" — that would make the
         // remove-list below every existing EntityField and DELETE them all (silent metadata loss).
         // Bail with a warning instead and leave the existing fields untouched.
         if (!this.externalObjectIsSyncable(obj)) {
            logStatus(`   ⚠️  External entity ${externalEntity.Name}: remote object '${obj.Name}' introspected with zero columns — skipping field sync to avoid destroying existing field metadata; CodeGen run continues.`);
            // Recoverable skip (permission-limited / transient / partial introspection): leave the
            // existing fields untouched and continue, rather than failing the whole metadata pass.
            return {success: true, updatedEntity: false, relationshipsUpdated: false};
         }

         // Map each introspected column into the veField shape that manageSingleVirtualEntityField consumes.
         const eeFields: IntrospectedVirtualField[] = obj.Columns.map(c => {
            const t = MapExternalNativeTypeToMJ(c.NativeType);
            return { FieldName: c.Name, Type: t.Type, Length: t.Length, Precision: t.Precision, Scale: t.Scale, AllowsNull: c.Nullable, IsPrimaryKey: c.IsPrimaryKey };
         });

         const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
         const entity = md.EntityByName(externalEntity.Name);
         const sqlBuffer: BufferedSQLStatement[] = [];
         const registeredNewFieldNames: string[] = [];
         if (entity) {
            // remove EntityFields no longer present in the remote object
            const sqlRemove = this.buildExternalFieldRemoveSQL(MjCoreSchema(), entity.Fields, eeFields.map(ef => ef.FieldName));
            if (sqlRemove) {
               await this.recordOrExecuteSQL(pool, sqlRemove, `SQL text to remove fields from external entity ${externalEntity.Name}`, sqlBuffer);
               bUpdated = true;
            }

            // create/update each remote column. Use the real PK info from introspection; when the
            // remote reported none (e.g. an external view), preserve any surviving configured PK,
            // else pick the first non-nullable column if one exists, else fall back to column 0 as
            // a nullable synthetic fallback key (preserving its source nullability without clearing
            // the last primary key, which would otherwise drop the entity from generated output).
            const anyPk = eeFields.some(f => f.IsPrimaryKey);
            const existingPkNames = new Set(
               entity.Fields.filter(f => f.IsPrimaryKey).map(f => f.Name.trim().toLowerCase())
            );
            const survivingConfiguredPkCount = anyPk
               ? 0
               : eeFields.filter(f => existingPkNames.has(f.FieldName.trim().toLowerCase())).length;
            const firstNonNullIndex = anyPk || survivingConfiguredPkCount > 0 ? -1 : eeFields.findIndex(f => !f.AllowsNull);
            const fallbackPkIndex = anyPk || survivingConfiguredPkCount > 0
               ? -1
               : (firstNonNullIndex >= 0 ? firstNonNullIndex : 0);
            if (!anyPk && survivingConfiguredPkCount === 0 && firstNonNullIndex === -1) {
               logStatus(`      ⚠️  External entity ${externalEntity.Name} has no introspected PK and no non-nullable column — using nullable fallback primary key ${eeFields[0].FieldName} while preserving source nullability.`);
            }
            // How many columns make up the PK? A composite PK (>1) means no single column is unique on its own (M4).
            const primaryKeyColumnCount = anyPk
               ? eeFields.filter(f => f.IsPrimaryKey).length
               : (survivingConfiguredPkCount > 0 ? survivingConfiguredPkCount : 1);
            const singleColumnPrimaryKey = primaryKeyColumnCount === 1;

            // M8: Two-phase sequence safety for BOTH existing and newly inserted columns, committed
            // inside one per-entity transaction so a mid-sequence failure rolls back the +offset shift
            // and never publishes partial SQL to SQLLogging.
            const existingEntries: Array<{ idx: number; ef: IntrospectedVirtualField; existingID: string }> = [];
            const newEntries: Array<{ idx: number; ef: IntrospectedVirtualField }> = [];
            for (let i = 0; i < eeFields.length; i++) {
               const ef = eeFields[i];
               const match = entity.Fields.find(f => f.Name.trim().toLowerCase() === ef.FieldName.trim().toLowerCase());
               if (match) existingEntries.push({ idx: i, ef, existingID: match.ID });
               else newEntries.push({ idx: i, ef });
            }

            const maxExistingSeq = entity.Fields.reduce((max, f) => Math.max(max, f.Sequence ?? 0), 0);
            const insertedSequenceRecords: Array<{ ID: string; Name: string; Sequence: number; TargetSequence: number }> = [];
            let insertOrdinal = 0;
            for (const { idx, ef } of newEntries) {
               const isPreservedConfiguredPk = !anyPk && survivingConfiguredPkCount > 0 && existingPkNames.has(ef.FieldName.trim().toLowerCase());
               const isFallbackPk = (!anyPk && idx === fallbackPkIndex) || (isPreservedConfiguredPk && ef.AllowsNull);
               const makePrimaryKey = Boolean(ef.IsPrimaryKey) || isPreservedConfiguredPk || (!anyPk && idx === fallbackPkIndex);
               const {success, updatedField, newFieldID} = await this.manageSingleVirtualEntityField(
                  pool, externalEntity, ef, idx + 1, makePrimaryKey, singleColumnPrimaryKey, true, isFallbackPk, false, sqlBuffer, registeredNewFieldNames
               );
               bUpdated = bUpdated || updatedField;
               if (!success) {
                  logError(`Error managing external entity field ${ef.FieldName} for external entity ${externalEntity.Name}`);
                  bSuccess = false;
               } else if (newFieldID) {
                  insertOrdinal++;
                  insertedSequenceRecords.push({
                     ID: newFieldID,
                     Name: ef.FieldName,
                     Sequence: maxExistingSeq + insertOrdinal,
                     TargetSequence: idx + 1,
                  });
               }
            }

            const allFieldsForShift: Array<Pick<EntityFieldInfo, 'ID' | 'Name' | 'Sequence'>> = [
               ...entity.Fields,
               ...insertedSequenceRecords.map(r => ({ ID: r.ID, Name: r.Name, Sequence: r.Sequence })),
            ];
            const shiftedIds = await this.shiftReorderedVirtualEntityFieldSequences(pool, externalEntity, allFieldsForShift, eeFields, sqlBuffer);

            for (const { idx, ef, existingID } of existingEntries) {
               const isPreservedConfiguredPk = !anyPk && survivingConfiguredPkCount > 0 && existingPkNames.has(ef.FieldName.trim().toLowerCase());
               const isFallbackPk = (!anyPk && idx === fallbackPkIndex) || (isPreservedConfiguredPk && ef.AllowsNull);
               const makePrimaryKey = Boolean(ef.IsPrimaryKey) || isPreservedConfiguredPk || (!anyPk && idx === fallbackPkIndex);
               const forceSequenceUpdate = shiftedIds.Has(existingID);
               // reconcilePrimaryKey=true: introspection is authoritative, so sync PK/Unique flags in BOTH
               // directions (set AND clear) — this clears a stale PK column when the remote PK moves (H5).
               const {success, updatedField} = await this.manageSingleVirtualEntityField(
                  pool, externalEntity, ef, idx + 1, makePrimaryKey, singleColumnPrimaryKey, true, isFallbackPk, forceSequenceUpdate, sqlBuffer, registeredNewFieldNames
               );
               bUpdated = bUpdated || updatedField;
               if (!success) {
                  logError(`Error managing external entity field ${ef.FieldName} for external entity ${externalEntity.Name}`);
                  bSuccess = false;
               }
            }

            for (const rec of insertedSequenceRecords) {
               if (shiftedIds.Has(rec.ID) || rec.Sequence !== rec.TargetSequence) {
                  const sqlAssignSeq = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
                                        SET ${this.qi('Sequence')} = ${rec.TargetSequence},
                                            ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}
                                        WHERE ${this.qi('ID')} = ${this.uuidLit(rec.ID)}`;
                  await this.recordOrExecuteSQL(pool, sqlAssignSeq, `Assign final contiguous sequence ${rec.TargetSequence} for newly inserted external entity field ${rec.Name}`, sqlBuffer);
                  bUpdated = true;
               }
            }

            // Baseline FK consumption: turn introspected single-column foreign keys into soft FKs
            // (RelatedEntityID + IsSoftForeignKey) so the standard manageEntityRelationships pass
            // materializes them into EntityRelationship records.
            if (await this.manageExternalEntityRelationships(pool, externalEntity, obj, md, sqlBuffer)) {
               bUpdated = true;
               bRelationshipsUpdated = true;
            }
         }

         if (!bSuccess) {
            return {success: false, updatedEntity: false, relationshipsUpdated: false};
         }

         if (bUpdated) {
            const sqlUpdate = `UPDATE ${this.qs(MjCoreSchema(), 'Entity')} SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()} WHERE ID='${externalEntity.ID}'`;
            await this.recordOrExecuteSQL(pool, sqlUpdate, `SQL text to update external entity updated date for ${externalEntity.Name}`, sqlBuffer);
         }
         await this.executeBufferedSQLTransaction(pool, sqlBuffer);
         if (entity) {
            for (const fieldName of registeredNewFieldNames) {
               ManageMetadataBase.registerNewField(entity.ID, fieldName);
            }
         }
         return {success: bSuccess, updatedEntity: bUpdated, relationshipsUpdated: bRelationshipsUpdated};
      }
      catch (e: unknown) {
         logError(e instanceof Error ? e.message : String(e));
         return {success: false, updatedEntity: false, relationshipsUpdated: false};
      }
   }

   /**
    * Baseline foreign-key consumption for an external entity: for each introspected single-column
    * relationship whose referenced remote object is ALSO an imported external entity in the same
    * data source, set the FK field's RelatedEntityID + RelatedEntityFieldName + IsSoftForeignKey=1.
    * The standard `manageEntityRelationships` pass then materializes these into EntityRelationship
    * records. Composite FKs and references to objects that aren't imported are skipped (logged) —
    * those are the follow-up hardening. Returns true if any FK field was updated.
    */
   protected async manageExternalEntityRelationships(
      pool: CodeGenConnection,
      externalEntity: EntityInfo,
      obj: ExternalSchemaObject,
      md: Metadata,
      sqlBuffer?: BufferedSQLStatement[],
   ): Promise<boolean> {
      const relationships = obj.Relationships ?? [];
      // No introspected relationships → nothing to set. We deliberately do NOT try to "clear dropped FKs"
      // here: introspection returning zero relationships is AMBIGUOUS — it happens for drivers that don't
      // report FK metadata at all (MongoDB), and for low-privilege logins where the catalog FK views are
      // permission-filtered to zero rows (SQL Server sys.foreign_keys). Clearing on that signal would wipe
      // user-authored soft-FKs (which are indistinguishable from CodeGen-set ones — there is no marker),
      // so we leave existing FK metadata untouched. (See the change-detection below for the no-churn set path.)
      if (relationships.length === 0) {
         return false;
      }
      const dsID = externalEntity.ExternalDataSourceID;
      const entity = md.EntityByName(externalEntity.Name); // read current field FK metadata (prior-run state)
      const sqlStatements: string[] = [];
      for (const rel of relationships) {
         if (rel.Columns.length !== 1) {
            logStatus(`      ⚠ external FK ${externalEntity.Name}.${rel.Name ?? '(unnamed)'}: composite key (${rel.Columns.length} columns) — skipped (baseline supports single-column FKs)`);
            continue;
         }
         const { Column: fkColumn, ReferencedColumn: refColumn } = rel.Columns[0];
         // Resolve the referenced object to an imported external entity in the SAME data source
         // (match ExternalObjectName, falling back to BaseTable/Name — mirrors how this entity's
         // own object is resolved above).
         const target = rel.ReferencedObject.trim().toLowerCase();
         const relatedEntity = md.Entities.find(e =>
            e.ExternalDataSourceID && dsID && UUIDsEqual(e.ExternalDataSourceID, dsID) &&
            ((e.ExternalObjectName || e.BaseTable || e.Name) || '').trim().toLowerCase() === target);
         if (!relatedEntity) {
            logStatus(`      ⚠ external FK ${externalEntity.Name}.${fkColumn} → '${rel.ReferencedObject}': referenced entity not imported — skipped`);
            continue;
         }
         // Change detection (M5): skip the UPDATE when the field already carries the exact desired FK
         // metadata — otherwise every CodeGen run re-UPDATEs the row, bumping __mj_UpdatedAt and logging
         // a spurious change even though nothing changed.
         const field = entity?.Fields.find(f => f.Name.trim().toLowerCase() === fkColumn.trim().toLowerCase());
         const alreadySet = !!field && field.IsSoftForeignKey === true &&
            !!field.RelatedEntityID && UUIDsEqual(field.RelatedEntityID, relatedEntity.ID) &&
            (field.RelatedEntityFieldName ?? '').trim() === refColumn.trim();
         if (alreadySet) {
            continue;
         }
         sqlStatements.push(`UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
                         SET RelatedEntityID='${relatedEntity.ID}',
                             RelatedEntityFieldName='${refColumn.replace(/'/g, "''")}',
                             IsSoftForeignKey=1
                         WHERE EntityID='${externalEntity.ID}' AND Name='${fkColumn.replace(/'/g, "''")}'`);
         logStatus(`      ✓ external FK ${externalEntity.Name}.${fkColumn} → ${relatedEntity.Name}.${refColumn}`);
      }

      if (sqlStatements.length === 0) {
         return false;
      }
      if (sqlBuffer) {
         const terminated = ManageMetadataBase.TerminateStatements(sqlStatements);
         if (terminated.length > 0) {
            sqlBuffer.push({ Sql: this.qsql(terminated.join('\n')), Description: `Set external foreign keys for ${externalEntity.Name}` });
         }
      } else {
         await this.logSQLBatchAndExecute(pool, sqlStatements, `Set external foreign keys for ${externalEntity.Name}`);
      }
      return true;
   }

   protected async manageSingleVirtualEntity(pool: CodeGenConnection, virtualEntity: EntityInfo): Promise<{success: boolean, updatedEntity: boolean}> {
      let bSuccess = true;
      let bUpdated = false;
      try {
         // for a given virtual entity, we need to loop through the fields that exist in the current SQL definition for the view
         // and add/update/delete the entity fields to match what's in the view
         const sql = this.dbProvider.getViewColumnsSQL(virtualEntity.SchemaName, virtualEntity.BaseView);
         const veFieldsResult = await this.runQuery(pool, sql);
         const veFields = (veFieldsResult.recordset ?? []) as IntrospectedVirtualField[];
         const sqlBuffer: BufferedSQLStatement[] = [];
         const registeredNewFieldNames: string[] = [];
         let targetEntityId: string | null = null;
         if (veFields.length > 0) {
            // we have 1+ fields, now loop through them and process each one
            // first though, remove any fields that are no longer in the view
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            const entity = md.EntityByName(virtualEntity.Name);
            if (entity) {
               targetEntityId = entity.ID;
               const removeList: string[] = [];
               // Same case-insensitive match as manageSingleVirtualEntityField, which keeps the row and fixes its casing
               const fieldsToRemove = entity.Fields.filter(f => !veFields.find((vf: IntrospectedVirtualField) => vf.FieldName.trim().toLowerCase() === f.Name.trim().toLowerCase()));
               for (const f of fieldsToRemove) {
                  removeList.push(f.ID);
               }

               if (removeList.length > 0) {
                  const sqlRemove = `DELETE FROM ${this.qs(MjCoreSchema(), 'EntityField')} WHERE ID IN (${removeList.map(removeId => `'${removeId}'`).join(',')})`;
                  // this removes the fields that shouldn't be there anymore
                  await this.recordOrExecuteSQL(pool, sqlRemove, `SQL text to remove fields from entity ${virtualEntity.Name}`, sqlBuffer);
                  bUpdated = true;
               }

               // A key must survive the removal above; otherwise the first view column becomes the key.
               const hasPkey = this.virtualEntityHasPrimaryKey(entity.Fields, new Set(removeList));
               if (!hasPkey) {
                  logStatus(`      ⚠️  Virtual entity ${virtualEntity.Name} has no primary key; using first view column ${veFields[0].FieldName}. Set PrimaryKey in additionalSchemaInfo to choose the key.`);
               }

               // M8: Two-phase sequence safety for BOTH existing and newly inserted virtual fields,
               // executed inside a single per-entity transaction with buffered SQL capture so any
               // failure rolls back the temporary +offset shift and publishes zero partial SQL.
               const removedIdSet = new UUIDSet(removeList);
               const keptFields = entity.Fields.filter(f => !removedIdSet.Has(f.ID));
               const existingEntries: Array<{ idx: number; vef: IntrospectedVirtualField; existingID: string }> = [];
               const newEntries: Array<{ idx: number; vef: IntrospectedVirtualField }> = [];
               for (let i = 0; i < veFields.length; i++) {
                  const vef = veFields[i];
                  const match = keptFields.find(f => f.Name.trim().toLowerCase() === vef.FieldName.trim().toLowerCase());
                  if (match) existingEntries.push({ idx: i, vef, existingID: match.ID });
                  else newEntries.push({ idx: i, vef });
               }

               const maxKeptSeq = keptFields.reduce((max, f) => Math.max(max, f.Sequence ?? 0), 0);
               const insertedSequenceRecords: Array<{ ID: string; Name: string; Sequence: number; TargetSequence: number }> = [];
               let insertOrdinal = 0;
               for (const { idx, vef } of newEntries) {
                  const {success, updatedField, newFieldID} = await this.manageSingleVirtualEntityField(
                     pool, virtualEntity, vef, idx + 1, !hasPkey && idx === 0, true, false, false, false, sqlBuffer, registeredNewFieldNames
                  );
                  bUpdated = bUpdated || updatedField;
                  if (!success) {
                     logError(`Error managing virtual entity field ${vef.FieldName} for virtual entity ${virtualEntity.Name}`);
                     bSuccess = false;
                  } else if (newFieldID) {
                     insertOrdinal++;
                     insertedSequenceRecords.push({
                        ID: newFieldID,
                        Name: vef.FieldName,
                        Sequence: maxKeptSeq + insertOrdinal,
                        TargetSequence: idx + 1,
                     });
                  }
               }

               const allFieldsForShift: Array<Pick<EntityFieldInfo, 'ID' | 'Name' | 'Sequence'>> = [
                  ...keptFields,
                  ...insertedSequenceRecords.map(r => ({ ID: r.ID, Name: r.Name, Sequence: r.Sequence })),
               ];
               const shiftedIds = await this.shiftReorderedVirtualEntityFieldSequences(pool, virtualEntity, allFieldsForShift, veFields, sqlBuffer);

               for (const { idx, vef, existingID } of existingEntries) {
                  const {success, updatedField} = await this.manageSingleVirtualEntityField(
                     pool, virtualEntity, vef, idx + 1, !hasPkey && idx === 0, true, false, false, shiftedIds.Has(existingID), sqlBuffer, registeredNewFieldNames
                  );
                  bUpdated = bUpdated || updatedField;
                  if (!success) {
                     logError(`Error managing virtual entity field ${vef.FieldName} for virtual entity ${virtualEntity.Name}`);
                     bSuccess = false;
                  }
               }

               for (const rec of insertedSequenceRecords) {
                  if (shiftedIds.Has(rec.ID) || rec.Sequence !== rec.TargetSequence) {
                     const sqlAssignSeq = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
                                           SET ${this.qi('Sequence')} = ${rec.TargetSequence},
                                               ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}
                                           WHERE ${this.qi('ID')} = ${this.uuidLit(rec.ID)}`;
                     await this.recordOrExecuteSQL(pool, sqlAssignSeq, `Assign final contiguous sequence ${rec.TargetSequence} for newly inserted virtual entity field ${rec.Name}`, sqlBuffer);
                     bUpdated = true;
                  }
               }
            }
         }

         if (!bSuccess) {
            return {success: false, updatedEntity: false};
         }

         if (bUpdated) {
            // finally make sure we update the UpdatedAt field for the entity if we made changes to its fields
            const sqlUpdate = `UPDATE ${this.qs(MjCoreSchema(), 'Entity')} SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()} WHERE ID='${virtualEntity.ID}'`;
            await this.recordOrExecuteSQL(pool, sqlUpdate, `SQL text to update virtual entity updated date for ${virtualEntity.Name}`, sqlBuffer);
         }

         await this.executeBufferedSQLTransaction(pool, sqlBuffer);
         if (targetEntityId) {
            for (const fieldName of registeredNewFieldNames) {
               ManageMetadataBase.registerNewField(targetEntityId, fieldName);
            }
         }

         return {success: bSuccess, updatedEntity: bUpdated};
      }
      catch (e: unknown) {
         logError(e instanceof Error ? e.message : String(e));
         return {success: false, updatedEntity: false};
      }
   }

   /**
    * Desired PK/Unique flags for a virtual/external entity field. IsPrimaryKey mirrors makePrimaryKey;
    * IsUnique is true ONLY for a SINGLE-column PK — a column of a COMPOSITE key is not unique on its own,
    * so composite-key columns get IsUnique=false (M4). Pure function so the rule is unit-tested.
    */
   protected resolvePrimaryKeyFlags(makePrimaryKey: boolean, singleColumnPrimaryKey: boolean): { wantPrimaryKey: boolean; wantUnique: boolean } {
      return { wantPrimaryKey: makePrimaryKey, wantUnique: makePrimaryKey && singleColumnPrimaryKey };
   }

   /**
    * True when a key field survives the removal of view columns that no longer exist.
    * The cached field list still holds rows the sync just deleted, so they must be excluded.
    */
   protected virtualEntityHasPrimaryKey(fields: ReadonlyArray<Pick<EntityFieldInfo, 'ID' | 'IsPrimaryKey'>>, removedFieldIDs: ReadonlySet<string>): boolean {
      return fields.some(f => f.IsPrimaryKey && !removedFieldIDs.has(f.ID));
   }

   /**
    * Whether a field's PK/Unique flags need to change. In RECONCILE mode (external entities, whose
    * introspected PK set is authoritative across ALL fields) we sync in BOTH directions — setting the
    * flags when a column becomes a PK AND clearing them when it stops being one (H5: otherwise a stale PK
    * column keeps IsPrimaryKey=1 when the remote PK moves, yielding duplicate PKs). In NON-reconcile mode
    * (virtual entities, where makePrimaryKey is a one-time first-column bootstrap, not authoritative) we
    * only SET on acquisition and never clear — avoiding wiping a legitimately-configured PK, and avoiding
    * a spurious UPDATE (+ __mj_UpdatedAt bump) every run when nothing changed. Pure function; unit-tested.
    */
   protected primaryKeyFlagsChanged(
      current: { isPrimaryKey: boolean; isUnique: boolean },
      want: { wantPrimaryKey: boolean; wantUnique: boolean },
      makePrimaryKey: boolean,
      reconcile: boolean,
   ): boolean {
      if (!reconcile) {
         return makePrimaryKey && !current.isPrimaryKey;
      }
      // Reconcile mode: sync PK status in both directions. IsUnique is managed ONLY in tandem with the
      // primary key (when the field is, or is becoming, a PK) — we must NOT force IsUnique=0 on an
      // ordinary non-PK column, which would silently wipe a legitimately-unique field (e.g. a user- or
      // introspection-marked unique `email`) that has nothing to do with the primary key.
      const pkStatusChanged = current.isPrimaryKey !== want.wantPrimaryKey;
      const uniqueIsPkRelated = want.wantPrimaryKey || current.isPrimaryKey;
      const uniqueChanged = uniqueIsPkRelated && current.isUnique !== want.wantUnique;
      return pkStatusChanged || uniqueChanged;
   }

   /**
    * Moves existing virtual/external entity fields whose ordinal changed into a collision-free
    * temporary Sequence range before per-field updates assign final 1..N ordinals, preventing
    * `UQ_EntityField_EntityID_Sequence` violations when composite PK placeholders or reordered
    * view columns swap ordinals (e.g. `[Year, RegionID]` seeded before `[RegionID, Year]`).
    */
   protected async shiftReorderedVirtualEntityFieldSequences(
      pool: CodeGenConnection,
      entity: EntityInfo,
      existingFields: ReadonlyArray<Pick<EntityFieldInfo, 'ID' | 'Name' | 'Sequence'>>,
      orderedTargetFields: ReadonlyArray<{ FieldName: string }>,
      sqlBuffer?: BufferedSQLStatement[],
   ): Promise<UUIDSet> {
      const targetSeqByLowerName = new Map<string, number>();
      for (let i = 0; i < orderedTargetFields.length; i++) {
         targetSeqByLowerName.set(orderedTargetFields[i].FieldName.trim().toLowerCase(), i + 1);
      }
      const reordered = existingFields.filter(f => {
         const targetSeq = targetSeqByLowerName.get(f.Name.trim().toLowerCase());
         return targetSeq !== undefined && f.Sequence !== targetSeq;
      });
      if (reordered.length === 0) {
         return new UUIDSet();
      }
      const maxExisting = existingFields.reduce((max, f) => Math.max(max, f.Sequence ?? 0), 0);
      const offset = Math.max(maxExisting, orderedTargetFields.length) + 10000;
      const idList = reordered.map(f => this.uuidLit(f.ID)).join(',');
      const sqlShift = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
                        SET ${this.qi('Sequence')} = ${this.qi('Sequence')} + ${offset}
                        WHERE ${this.qi('ID')} IN (${idList})`;
      await this.recordOrExecuteSQL(pool, sqlShift, `Temporarily shift reordered field sequences for ${entity.Name} to avoid unique constraint collisions`, sqlBuffer);
      return new UUIDSet(reordered.map(f => f.ID));
   }

   protected async manageSingleVirtualEntityField(
      pool: CodeGenConnection,
      virtualEntity: EntityInfo,
      veField: IntrospectedVirtualField,
      fieldSequence: number,
      makePrimaryKey: boolean,
      singleColumnPrimaryKey: boolean = true,
      reconcilePrimaryKey: boolean = false,
      isFallbackPrimaryKey: boolean = false,
      forceSequenceUpdate: boolean = false,
      sqlBuffer?: BufferedSQLStatement[],
      registeredNewFieldNames?: string[],
   ): Promise<{success: boolean, updatedField: boolean, newFieldID: string | null}> {
      // this protected checks to see if the field exists in the entity definition, and if not, adds it
      // if it exist it updates the entity field to match the view's data type and nullability attributes

      const { wantPrimaryKey, wantUnique } = this.resolvePrimaryKeyFlags(makePrimaryKey, singleColumnPrimaryKey);

      // first, get the entity definition
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const entity = md.EntityByName(virtualEntity.Name);
      let newEntityFieldUUID: string | null = null;
      let didUpdate: boolean = false;
      if (entity) {
         const escapedType = EscapeSQLString(String(veField.Type));
         const field = entity.Fields.find(f => f.Name.trim().toLowerCase() === veField.FieldName.trim().toLowerCase());
         if (field) {
            // Decide whether the PK/Unique flags need to change. In RECONCILE mode (external entities,
            // whose introspected PK set is authoritative across ALL fields) we sync in BOTH directions —
            // setting the flags when a column becomes a PK AND clearing them when it stops being one (H5:
            // otherwise a stale PK column keeps IsPrimaryKey=1 when the remote PK moves, yielding duplicate
            // PKs). In NON-reconcile mode (virtual entities, where makePrimaryKey is a one-time first-column
            // bootstrap, not authoritative) we only SET on acquisition and never clear, to avoid wiping a
            // legitimately-configured PK — and we avoid re-UPDATING an unchanged row every run.
            const pkFlagsChanged = this.primaryKeyFlagsChanged(
               { isPrimaryKey: field.IsPrimaryKey, isUnique: field.IsUnique },
               { wantPrimaryKey, wantUnique }, makePrimaryKey, reconcilePrimaryKey);
            const effectiveIsPrimaryKey = reconcilePrimaryKey ? wantPrimaryKey : (Boolean(field.IsPrimaryKey) || wantPrimaryKey);
            // Authoritative primary-key fields are never nullable (nullable PKs break generated
            // TypeScript/Angular forms and entity key types), while a synthetic fallback key never
            // contradicts an external source's reported nullability. On platforms whose view catalogs
            // do not report NOT NULL (PostgreSQL), preserve an existing non-null virtual entity field
            // instead of overwriting it with PG's `true`.
            let effectiveAllowsNull = Boolean(veField.AllowsNull);
            if (effectiveIsPrimaryKey && !isFallbackPrimaryKey) {
               effectiveAllowsNull = false;
            } else if (!reconcilePrimaryKey && !this.dbProvider.ViewColumnsReportNullability && !field.AllowsNull && effectiveAllowsNull) {
               effectiveAllowsNull = false;
            }
            // The match above ignores case; the stored name takes the view column's exact casing.
            const nameChanged = field.Name !== veField.FieldName;
            if (forceSequenceUpdate || pkFlagsChanged || nameChanged ||
                field.Type.trim().toLowerCase() !== veField.Type.trim().toLowerCase() ||
                field.Length !== veField.Length ||
                field.AllowsNull !== effectiveAllowsNull ||
                field.Scale !== veField.Scale ||
                field.Precision !== veField.Precision ||
                field.Sequence !== fieldSequence) {
               // the field needs to be updated, so update it
               const sqlUpdate = `UPDATE
                                    ${this.qs(MjCoreSchema(), 'EntityField')}
                                  SET
                                    ${nameChanged ? `Name='${EscapeSQLString(veField.FieldName)}',` : ''}
                                    Sequence=${fieldSequence},
                                    Type='${escapedType}',
                                    AllowsNull=${this.boolLit(effectiveAllowsNull)},
                                    ${pkFlagsChanged ? `IsPrimaryKey=${this.boolLit(wantPrimaryKey)},IsUnique=${this.boolLit(wantUnique)},` : ''}
                                    Length=${veField.Length ?? 'NULL'},
                                    Precision=${veField.Precision ?? 'NULL'},
                                    Scale=${veField.Scale ?? 'NULL'}
                                  WHERE
                                    ID = '${field.ID}'`; // don't need to update the __mj_UpdatedAt field here, that happens automatically via the trigger

               await this.recordOrExecuteSQL(pool, sqlUpdate, `SQL text to update virtual entity field ${veField.FieldName} for entity ${virtualEntity.Name}`, sqlBuffer);
               didUpdate = true;
            }
         }
         else {
            // this means that we do NOT have a match so the field does not exist in the entity definition, so we need to add it
            newEntityFieldUUID = this.createNewUUID();
            // Authoritative primary-key fields are never nullable even on platforms whose view catalog
            // reports NULLable (PG); synthetic fallback keys preserve the external source's nullability.
            const effectiveAllowsNull = (wantPrimaryKey && !isFallbackPrimaryKey) ? false : Boolean(veField.AllowsNull);
            // Apply-time Sequence: see applyTimeEntityFieldSequenceSQL. A literal here would be
            // replayed verbatim from the CodeGen capture and collide on a fresh install.
            const q = (n: string) => this.qi(n);
            const sqlAdd = `INSERT INTO ${this.qs(MjCoreSchema(), 'EntityField')} (
                                      ${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('Type')}, ${q('AllowsNull')},
                                      ${q('Length')}, ${q('Precision')}, ${q('Scale')},
                                      ${q('Sequence')}, ${q('IsPrimaryKey')}, ${q('IsUnique')},
                                      ${q('__mj_CreatedAt')}, ${q('__mj_UpdatedAt')} )
                            VALUES (  '${newEntityFieldUUID}', '${entity.ID}', '${EscapeSQLString(String(veField.FieldName))}', '${escapedType}', ${this.boolLit(effectiveAllowsNull)},
                                       ${veField.Length ?? 'NULL'}, ${veField.Precision ?? 'NULL'}, ${veField.Scale ?? 'NULL'},
                                       ${this.applyTimeEntityFieldSequenceSQL(entity.ID)}, ${this.boolLit(wantPrimaryKey)}, ${this.boolLit(wantUnique)},
                                       ${this.utcNow()}, ${this.utcNow()}
                                    )`;
            await this.recordOrExecuteSQL(pool, sqlAdd, `SQL text to add virtual entity field ${veField.FieldName} for entity ${virtualEntity.Name}`, sqlBuffer);
            if (registeredNewFieldNames) {
               registeredNewFieldNames.push(veField.FieldName);
            } else {
               ManageMetadataBase.registerNewField(entity.ID, veField.FieldName);
            }
            didUpdate = true;
         }
      }
      return {success: true, updatedField: didUpdate, newFieldID: newEntityFieldUUID};
   }

   /**
    * Iterates over all virtual entities and applies LLM-assisted field decoration
    * to identify primary keys, foreign keys, and field descriptions.
    * Only runs if the VirtualEntityFieldDecoration advanced generation feature is enabled.
    * Idempotent: skips entities that already have soft PK/FK annotations.
    */
   protected async decorateVirtualEntitiesWithLLM(pool: CodeGenConnection, currentUser: UserInfo, excludeSchemas: string[] = []): Promise<void> {
      const ag = new AdvancedGeneration();
      if (!ag.featureEnabled('VirtualEntityFieldDecoration')) {
         return; // Feature not enabled, nothing to do
      }

      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const virtualEntities = md.Entities.filter(e => e.VirtualEntity && this.isSchemaInScope(e.SchemaName, excludeSchemas));
      if (virtualEntities.length === 0) {
         return;
      }

      const allEntities = md.Entities;
      logStatus(`   Decorating virtual entity fields with LLM (${virtualEntities.length} entities)...`);
      let decoratedCount = 0;
      let skippedCount = 0;

      // Process in batches of up to 5 in parallel for better throughput
      const batchSize = 5;
      for (let i = 0; i < virtualEntities.length; i += batchSize) {
         const batch = virtualEntities.slice(i, i + batchSize);
         const results = await Promise.all(
            batch.map(entity => {
               const scopedAvailable = ManageMetadataBase.FilterLLMFKCandidatesForEntity(allEntities, entity);
               return this.decorateSingleVirtualEntityWithLLM(pool, entity, ag, currentUser, scopedAvailable);
            })
         );
         for (const result of results) {
            if (result.decorated) {
               decoratedCount++;
            } else if (result.skipped) {
               skippedCount++;
            }
         }
      }

      if (decoratedCount > 0 || skippedCount > 0) {
         logStatus(`    > LLM field decoration: ${decoratedCount} decorated, ${skippedCount} skipped (already annotated)`);
      }
   }

   /**
    * Applies LLM-assisted field decoration to a single virtual entity.
    * Parses the view SQL to identify source entities, enriches the LLM prompt with their
    * field metadata (descriptions, categories), then applies PKs, FKs, descriptions, and categories.
    * @returns Whether the entity was decorated, skipped, or encountered an error.
    */
   protected async decorateSingleVirtualEntityWithLLM(
      pool: CodeGenConnection,
      entity: EntityInfo,
      ag: AdvancedGeneration,
      currentUser: UserInfo,
      availableEntities: Array<{ Name: string; SchemaName: string; BaseTable: string; PrimaryKeyField: string }>
   ): Promise<{ decorated: boolean; skipped: boolean }> {
      try {
         // Idempotency check: if entity already has soft PK or soft FK annotations, skip
         // unless forceRegenerate option is enabled on this feature
         const feature = ag.getFeature('VirtualEntityFieldDecoration');
         const forceRegenerate = feature?.options?.find(o => o.name === 'forceRegenerate')?.value === true;
         const hasSoftAnnotations = entity.Fields.some(f => f.IsSoftPrimaryKey || f.IsSoftForeignKey);
         if (hasSoftAnnotations && !forceRegenerate) {
            return { decorated: false, skipped: true };
         }

         // Get view definition from SQL Server
         const viewDefSQL = this.dbProvider.getViewDefinitionSQL(entity.SchemaName, entity.BaseView);
         const viewDefResult = await this.runQuery(pool, viewDefSQL);
         const viewDefinition = viewDefResult.recordset[0]?.ViewDefinition;
         if (!viewDefinition) {
            logStatus(`         Could not get view definition for ${entity.SchemaName}.${entity.BaseView} — skipping LLM decoration`);
            return { decorated: false, skipped: false };
         }

         // Parse the view SQL to identify referenced tables, then resolve to entities
         const sourceEntities = this.buildSourceEntityContext(viewDefinition);

         // Build field info for the prompt
         const fields = entity.Fields.map(f => ({
            Name: f.Name,
            Type: f.Type,
            Length: f.Length,
            AllowsNull: f.AllowsNull,
            IsPrimaryKey: f.IsPrimaryKey,
            RelatedEntityName: f.RelatedEntity || null
         }));

         // Call the LLM with enriched source entity context
         const result = await ag.decorateVirtualEntityFields(
            entity.Name,
            entity.SchemaName,
            entity.BaseView,
            viewDefinition,
            entity.Description || '',
            fields,
            availableEntities,
            sourceEntities,
            currentUser
         );

         if (!result) {
            return { decorated: false, skipped: false };
         }

         // Apply results to EntityField records
         const schema = MjCoreSchema();
         let anyUpdated = false;

         // Apply primary keys
         anyUpdated = await this.applyLLMPrimaryKeys(pool, entity, result.primaryKeys, schema) || anyUpdated;

         // Apply foreign keys
         anyUpdated = await this.applyLLMForeignKeys(pool, entity, result.foreignKeys, schema) || anyUpdated;

         // Apply field descriptions
         anyUpdated = await this.applyLLMFieldDescriptions(pool, entity, result.fieldDescriptions, schema) || anyUpdated;

         // Apply categories using the shared methods (same stability rules as regular entities)
         anyUpdated = await this.applyVEFieldCategories(pool, entity, result) || anyUpdated;

         if (anyUpdated) {
            const sqlUpdate = `UPDATE ${this.qs(schema, 'Entity')} SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()} WHERE ID='${entity.ID}'`;
            await this.logSQLAndExecute(pool, sqlUpdate, `Update entity timestamp for ${entity.Name} after LLM decoration`);
         }

         return { decorated: anyUpdated, skipped: false };
      } catch (e) {
         logError(`   Error decorating virtual entity ${entity.Name} with LLM: ${e}`);
         return { decorated: false, skipped: false };
      }
   }

   /**
    * Parses a view definition SQL and resolves referenced tables to MJ entities.
    * Returns enriched source entity context (all fields with descriptions and categories)
    * for the LLM to use when decorating virtual entity fields.
    */
   protected buildSourceEntityContext(viewDefinition: string): Array<{
      Name: string;
      Description: string;
      Fields: Array<{
         Name: string;
         Type: string;
         Description: string;
         Category: string | null;
         IsPrimaryKey: boolean;
         IsForeignKey: boolean;
      }>;
   }> {
      const tableRefs = SQLParser.ExtractTableRefs(viewDefinition, this.dialect);
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const sourceEntities: Array<{
         Name: string;
         Description: string;
         Fields: Array<{
            Name: string;
            Type: string;
            Description: string;
            Category: string | null;
            IsPrimaryKey: boolean;
            IsForeignKey: boolean;
         }>;
      }> = [];

      const seen = new Set<string>();

      for (const tableRef of tableRefs) {
         // Match against MJ entities by BaseTable/BaseView + SchemaName
         const matchingEntity = md.Entities.find(e =>
            (e.BaseTable.toLowerCase() === tableRef.TableName.toLowerCase() ||
             e.BaseView.toLowerCase() === tableRef.TableName.toLowerCase()) &&
            e.SchemaName.toLowerCase() === tableRef.SchemaName.toLowerCase()
         );

         if (matchingEntity && !seen.has(matchingEntity.ID)) {
            seen.add(matchingEntity.ID);
            sourceEntities.push({
               Name: matchingEntity.Name,
               Description: matchingEntity.Description || '',
               Fields: matchingEntity.Fields.map(f => ({
                  Name: f.Name,
                  Type: f.Type,
                  Description: f.Description || '',
                  Category: f.Category || null,
                  IsPrimaryKey: f.IsPrimaryKey,
                  IsForeignKey: !!(f.RelatedEntityID)
               }))
            });
         }
      }

      return sourceEntities;
   }

   /**
    * Applies category assignments from VE decoration results using the shared category methods.
    * Loads field records from DB (needs ID, Name, Category, AutoUpdateCategory, AutoUpdateDisplayName)
    * then delegates to the shared methods.
    */
   protected async applyVEFieldCategories(
      pool: CodeGenConnection,
      entity: EntityInfo,
      result: VirtualEntityDecorationResult
   ): Promise<boolean> {
      // Check if the LLM returned any category data
      const hasCategories = result.fieldDescriptions?.some(fd => fd.category);
      if (!hasCategories) {
         return false;
      }

      // Load VE EntityField rows from DB (we need the ID and auto-update flags)
      const schema = MjCoreSchema();
      const fieldsSQL = `
         SELECT ID, Name, Category, AutoUpdateCategory, AutoUpdateDisplayName, AutoUpdateExtendedType, GeneratedFormSection, DisplayName, ExtendedType, CodeType, ValueListType
         FROM ${this.qs(schema, 'EntityField')}
         WHERE EntityID = '${entity.ID}'
      `;
      const fieldsResult = await this.runQuery(pool, fieldsSQL);
      const dbFields = fieldsResult.recordset as Array<{
         ID: string; Name: string; Category: string | null; AutoUpdateCategory: boolean; 
         AutoUpdateDisplayName: boolean; AutoUpdateExtendedType: boolean; GeneratedFormSection: string; DisplayName: string; 
         ExtendedType: string; CodeType: string; ValueListType?: string | null;
      }>;

      if (dbFields.length === 0) return false;

      // Convert VE decoration field descriptions into the format expected by applyFieldCategories
      const fieldCategories = result.fieldDescriptions
         .filter(fd => fd.category)
         .map(fd => ({
            fieldName: fd.fieldName,
            category: fd.category!,
            displayName: fd.displayName || undefined,
            extendedType: fd.extendedType,
            codeType: fd.codeType
         }));

      if (fieldCategories.length === 0) return false;

      const existingCategories = this.buildExistingCategorySet(dbFields);
      const isNewEntity = ManageMetadataBase.newEntityList.includes(entity.Name);
      await this.applyFieldCategories(pool, entity, dbFields, fieldCategories, existingCategories, { isNewEntity });

      // Apply entity icon if provided
      if (result.entityIcon) {
         await this.applyEntityIcon(pool, entity.ID, result.entityIcon, entity.Name);
      }

      // Apply category info settings if provided
      if (result.categoryInfo && Object.keys(result.categoryInfo).length > 0) {
         await this.applyCategoryInfoSettings(pool, entity.ID, result.categoryInfo, entity.Name);
      }

      logStatus(`         Applied categories for VE ${entity.Name} (${fieldCategories.length} fields)`);
      return true;
   }

   /**
    * Applies LLM-identified primary keys to entity fields.
    * Sets IsPrimaryKey=1 and IsSoftPrimaryKey=1 for identified fields.
    * First clears any default PK that was set by field-sync (field #1 fallback).
    * All SQL updates are batched into a single execution for performance.
    */
   protected async applyLLMPrimaryKeys(
      pool: CodeGenConnection,
      entity: EntityInfo,
      primaryKeys: string[],
      schema: string
   ): Promise<boolean> {
      if (!primaryKeys || primaryKeys.length === 0) {
         return false;
      }

      // Validate that all identified PK fields exist on the entity
      const validPKs = primaryKeys.filter(pk =>
         entity.Fields.some(f => f.Name.toLowerCase() === pk.toLowerCase())
      );
      if (validPKs.length === 0) {
         return false;
      }

      const targetFlags = this.resolveSoftPrimaryKeyTargetFlags(validPKs.length, true, false);
      const validPkLower = new Set(validPKs.map(pk => pk.trim().toLowerCase()));
      const sqlStatements: string[] = [];

      // M14: Retract any default fallback PKs not selected by the LLM, restoring their
      // catalog-derived nullability and clearing PK-forced IsUnique.
      const defaultPKsToRetract = entity.Fields.filter(
         f => f.IsPrimaryKey && !f.IsSoftPrimaryKey && !validPkLower.has(f.Name.trim().toLowerCase())
      );
      if (defaultPKsToRetract.length > 0) {
         const nullabilityMap = await this.loadViewColumnNullabilityMap(pool, entity.SchemaName, entity.BaseView);
         for (const oldPk of defaultPKsToRetract) {
            const catalogAllowsNull = nullabilityMap.get(oldPk.Name.trim().toLowerCase()) ?? true;
            sqlStatements.push(this.buildRetractVirtualPrimaryKeySQL(schema, entity.ID, oldPk.Name, catalogAllowsNull, false));
         }
      } else {
         // Defensive fallback when in-memory metadata has no cached default PK flags
         const keepList = validPKs.map(pk => `'${EscapeSQLString(pk)}'`).join(',');
         sqlStatements.push(`UPDATE ${this.qs(schema, 'EntityField')}
                        SET ${this.qi('IsPrimaryKey')}=${this.boolLit(false)}, ${this.qi('IsUnique')}=${this.boolLit(false)}
                        WHERE ${this.qi('EntityID')}='${entity.ID}' AND ${this.qi('IsPrimaryKey')}=${this.boolLit(true)} AND ${this.qi('IsSoftPrimaryKey')}=${this.boolLit(false)}
                          AND ${this.qi('Name')} NOT IN (${keepList})`);
      }

      // Set LLM-identified PKs using the centralized virtual soft-PK flag rules:
      // AllowsNull=false always; IsUnique=true ONLY for single-column PKs (never composite components).
      for (const pk of validPKs) {
         const escapedPk = EscapeSQLString(pk);
         sqlStatements.push(`UPDATE ${this.qs(schema, 'EntityField')}
                         SET ${this.qi('IsPrimaryKey')}=${this.boolLit(targetFlags.IsPrimaryKey)},
                             ${this.qi('IsUnique')}=${this.boolLit(targetFlags.WantUnique)},
                             ${this.qi('IsSoftPrimaryKey')}=${this.boolLit(targetFlags.IsSoftPrimaryKey)},
                             ${this.qi('AllowsNull')}=${this.boolLit(false)}
                         WHERE ${this.qi('EntityID')}='${entity.ID}' AND ${this.qi('Name')}='${escapedPk}'`);
         logStatus(`         ✓ Set PK for ${entity.Name}.${pk} (LLM-identified)`);
      }

      await this.logSQLBatchAndExecute(pool, sqlStatements, `Set LLM-identified PKs for ${entity.Name}: ${validPKs.join(', ')}`);
      return true;
   }

   /**
    * Applies LLM-identified foreign keys to entity fields.
    * Sets RelatedEntityID, RelatedEntityFieldName, and IsSoftForeignKey=1.
    * Only applies high and medium confidence FKs.
    * All SQL updates are batched into a single execution for performance.
    */
   protected async applyLLMForeignKeys(
      pool: CodeGenConnection,
      entity: EntityInfo,
      foreignKeys: VirtualEntityDecorationResult['foreignKeys'],
      schema: string
   ): Promise<boolean> {
      if (!foreignKeys || foreignKeys.length === 0) {
         return false;
      }

      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const sqlStatements: string[] = [];

      for (const fk of foreignKeys) {
         // Only apply high/medium confidence
         if (fk.confidence !== 'high' && fk.confidence !== 'medium') {
            continue;
         }

         // Validate that the field exists on this entity
         const field = entity.Fields.find(f => f.Name.toLowerCase() === fk.fieldName.toLowerCase());
         if (!field) {
            continue;
         }

         // Skip if field already has a FK set (config-defined takes precedence), or if its
         // relationship is pinned: AutoUpdateRelatedEntityInfo = 0 means someone set or cleared it by
         // hand, and the LLM must not write it back on the next run (#3160).
         if (!ManageMetadataBase.LLMForeignKeyMayApply(field)) {
            continue;
         }

         // Look up the related entity by name
         const relatedEntity = md.EntityByName(fk.relatedEntityName);
         if (!relatedEntity) {
            logStatus(`         ⚠️  LLM FK: related entity '${fk.relatedEntityName}' not found for ${entity.Name}.${fk.fieldName}`);
            continue;
         }

         const sourceHasInstanceCode = (entity.Fields ?? []).some(
            f => !f.IsVirtual && f.Name.toLowerCase() === '__mj_integration_instancecode'
         );
         const targetCheck = this.checkSoftFKTarget(relatedEntity.Fields, fk.relatedFieldName, false, sourceHasInstanceCode);
         if (!targetCheck.ResolvedName || !targetCheck.IsUnique) {
            logStatus(`         ⚠️  LLM FK: skipping ${entity.Name}.${fk.fieldName} → ${fk.relatedEntityName}.${fk.relatedFieldName} (target is not unique for this source entity)`);
            continue;
         }

         // The AutoUpdateRelatedEntityInfo predicate repeats the check above in the statement itself,
         // so the captured SQL cannot overwrite a pin set on another host before it is replayed there.
         sqlStatements.push(`UPDATE ${this.qs(schema, 'EntityField')}
                         SET RelatedEntityID='${relatedEntity.ID}',
                             RelatedEntityFieldName='${EscapeSQLString(fk.relatedFieldName)}',
                             IsSoftForeignKey=${this.boolLit(true)}
                         WHERE EntityID='${entity.ID}' AND Name='${EscapeSQLString(field.Name)}'
                           AND ${this.qi('AutoUpdateRelatedEntityInfo')} = ${this.boolLit(true)}`);
         logStatus(`         ✓ Set FK for ${entity.Name}.${field.Name} → ${fk.relatedEntityName}.${fk.relatedFieldName} (${fk.confidence}, LLM)`);
      }

      if (sqlStatements.length === 0) {
         return false;
      }

      await this.logSQLBatchAndExecute(pool, sqlStatements, `Set LLM-identified FKs for ${entity.Name}`);
      return true;
   }

   /**
    * Builds the LLM foreign-key candidate list for a virtual entity. Single-column PK entities are
    * offered to every virtual entity; two-column `(natural, __mj_integration_InstanceCode)` tables
    * are offered only when `sourceEntity` also carries `__mj_integration_InstanceCode`.
    */
   public static FilterLLMFKCandidatesForEntity(
      entities: ReadonlyArray<EntityInfo>,
      sourceEntity: Pick<EntityInfo, 'Fields'>
   ): Array<{ Name: string; SchemaName: string; BaseTable: string; PrimaryKeyField: string }> {
      const sourceHasInstanceCode = (sourceEntity.Fields ?? []).some(
         f => !f.IsVirtual && f.Name.toLowerCase() === '__mj_integration_instancecode'
      );
      return entities
         .filter(e => !e.VirtualEntity && (
            e.PrimaryKeys.length === 1 ||
            (sourceHasInstanceCode && e.PrimaryKeys.length === 2 && e.PrimaryKeys.some(pk => pk.Name.toLowerCase() === '__mj_integration_instancecode'))
         ))
         .map(e => {
            const pkField = e.PrimaryKeys.find(pk => pk.Name.toLowerCase() !== '__mj_integration_instancecode') ?? e.FirstPrimaryKey; // first-pk-ok: filtered above to one natural PK column (+ optional instance code)
            return {
               Name: e.Name,
               SchemaName: e.SchemaName,
               BaseTable: e.BaseTable,
               PrimaryKeyField: pkField.Name,
            };
         });
   }

   /**
    * True when an LLM-identified foreign key may be written to the field: the field has no
    * relationship yet and its relationship is not pinned (AutoUpdateRelatedEntityInfo = 0).
    */
   public static LLMForeignKeyMayApply(field: { RelatedEntityID?: string | null; AutoUpdateRelatedEntityInfo?: boolean | number | string | null }): boolean {
      if (field.RelatedEntityID) {
         return false;
      }
      // A raw driver row can carry the bit as a number or string rather than a boolean.
      const pinned = field.AutoUpdateRelatedEntityInfo;
      return !(pinned === false || pinned === 0 || pinned === '0' || pinned === 'false');
   }

   /**
    * Applies LLM-generated field descriptions to entity fields that lack descriptions.
    * All SQL updates are batched into a single execution for performance.
    */
   protected async applyLLMFieldDescriptions(
      pool: CodeGenConnection,
      entity: EntityInfo,
      fieldDescriptions: VirtualEntityDecorationResult['fieldDescriptions'],
      schema: string
   ): Promise<boolean> {
      if (!fieldDescriptions || fieldDescriptions.length === 0) {
         return false;
      }

      const sqlStatements: string[] = [];

      for (const fd of fieldDescriptions) {
         const field = entity.Fields.find(f => f.Name.toLowerCase() === fd.fieldName.toLowerCase());
         if (!field) {
            continue;
         }

         // Only apply if field doesn't already have a description
         if (field.Description && field.Description.trim().length > 0) {
            continue;
         }

         const escapedDescription = fd.description.replace(/'/g, "''");
         let setClauses = `Description='${escapedDescription}', ${this.qi('AutoUpdateDescription')} = ${this.boolLit(false)}`;

         // Apply extended type if provided, valid, and the field is not locked
         const isFieldNew = ManageMetadataBase.isFieldNew(entity.ID, field.Name);
         const isTypeReopened = ManageMetadataBase.isTypeReopened(entity.ID, field.Name);
         const isNewEntity = ManageMetadataBase.newEntityList.includes(entity.Name);
         if (fd.extendedType && field.AutoUpdateExtendedType && (isNewEntity || isFieldNew || isTypeReopened)) {
            const validExtendedType = this.validateExtendedType(fd.extendedType);
            if (validExtendedType) {
               setClauses += `, ExtendedType='${validExtendedType}'`;
            }
         }

         sqlStatements.push(`UPDATE ${this.qs(schema, 'EntityField')}
                         SET ${setClauses}
                         WHERE EntityID='${entity.ID}' AND Name='${field.Name}'`);
      }

      if (sqlStatements.length === 0) {
         return false;
      }

      await this.logSQLBatchAndExecute(pool, sqlStatements, `Set LLM-generated descriptions for ${entity.Name} (${sqlStatements.length} fields)`);
      return true;
   }

   /**
    * Valid values for EntityField.ExtendedType. Domain lives on {@link EntityFieldInfo.ExtendedTypes}.
    */
   private static readonly VALID_EXTENDED_TYPES = new Set<EntityFieldExtendedType>(EntityFieldInfo.ExtendedTypes);

   private static readonly EXTENDED_TYPE_ALIASES: Record<string, EntityFieldExtendedType> = {
      'phone': 'Tel',
      'telephone': 'Tel',
      'website': 'URL',
      'link': 'URL',
      'hyperlink': 'URL',
      'mail': 'Email',
      'e-mail': 'Email',
      'text': 'SMS',
      'location': 'Geo',
      'address': 'Geo',
      'latitude': 'GeoLatitude',
      'lat': 'GeoLatitude',
      'longitude': 'GeoLongitude',
      'lng': 'GeoLongitude',
      'lon': 'GeoLongitude',
      'country': 'GeoCountry',
      'state': 'GeoStateProvince',
      'province': 'GeoStateProvince',
      'city': 'GeoCity',
      'postalcode': 'GeoPostalCode',
      'zipcode': 'GeoPostalCode',
      'zip': 'GeoPostalCode',
      'streetaddress': 'GeoAddress',
      'teams': 'MSTeams',
      'facetime': 'FaceTime',
      'zoom': 'ZoomMtg',
      'whatsapp': 'WhatsApp',
      'skype': 'Skype',
      'image': 'Image',
      'photo': 'Image',
      'picture': 'Image',
      'logo': 'Image',
      'avatar': 'Image',
      'thumbnail': 'Image',
      'color': 'Color',
      'colour': 'Color',
      'hex': 'Color',
      'json': 'JSON',
      'jsonb': 'JSON',
   };

   /**
    * Validates an LLM-suggested ExtendedType against the allowed values in EntityField.
    * Returns the valid value (case-corrected) or null if invalid.
    */
   protected validateExtendedType(suggested: string): EntityFieldExtendedType | null {
      // Direct match (case-insensitive)
      for (const valid of ManageMetadataBase.VALID_EXTENDED_TYPES) {
         if (valid.toLowerCase() === suggested.toLowerCase()) {
            return valid;
         }
      }
      // Check aliases
      const alias = ManageMetadataBase.EXTENDED_TYPE_ALIASES[suggested.toLowerCase()];
      if (alias) {
         return alias;
      }
      return null;
   }

   /**
    * Manages virtual EntityField records for IS-A parent entity fields.
    * For each entity with ParentID set (IS-A child), creates/updates virtual field records
    * that mirror the parent entity's base table fields (excluding PKs, timestamps, and virtual fields).
    * Runs collision detection to prevent child table columns from shadowing parent fields.
    */
   protected async manageParentEntityFields(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<{success: boolean, anyUpdates: boolean}> {
      let bSuccess = true;
      const updatedChildNames: string[] = [];

      // `excludeSchemas` is the compiled scope: the authored exclude list plus every schema the
      // includeSchemas allow-list left out (ApplyIncludeSchemaScope). Only children in scope are
      // synced. Without this an Open App publisher run processed every IS-A child in the database
      // and wrote INSERTs for sibling apps' children into its own migration capture (#4879).
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const allChildEntities = md.Entities.filter(e => e.IsChildType);
      const childEntities = allChildEntities.filter(e => !this.isSchemaExcluded(e.SchemaName, excludeSchemas));
      const outOfScope = allChildEntities.length - childEntities.length;

      if (childEntities.length === 0) {
         if (outOfScope > 0) {
            logStatus(`   Skipping IS-A parent fields: all ${outOfScope} child entit${outOfScope === 1 ? 'y is' : 'ies are'} in excluded schemas`);
         }
         return { success: true, anyUpdates: false };
      }

      logStatus(`   Processing IS-A parent fields for ${childEntities.length} child entit${childEntities.length === 1 ? 'y' : 'ies'}${outOfScope > 0 ? ` (${outOfScope} in excluded schemas skipped)` : ''}...`);

      for (const childEntity of childEntities) {
         try {
            const { success, updated } = await this.manageSingleEntityParentFields(pool, childEntity);
            if (updated) {
               updatedChildNames.push(childEntity.Name);
            }
            if (!success) {
               logError(`   Error managing IS-A parent fields for ${childEntity.Name}`);
               bSuccess = false;
            }
         } catch (e) {
            logError(`   Exception managing IS-A parent fields for ${childEntity.Name}: ${e}`);
            bSuccess = false;
         }
      }

      // A child whose virtual EntityField set changed has a different TypeScript surface (entity
      // subclass, zod schema, GraphQL types). The rows were written directly above, so nothing
      // else marks the entity — and the file emit only rebuilds schemas holding a new or modified
      // entity (fileEmit.dirtySchemaOnly). Mark it here or the run reports success and ships a
      // class that lacks the field the metadata declares, until someone runs `--skipdb` (#5961).
      if (updatedChildNames.length > 0) {
         ManageMetadataBase.AddNewEntitiesToModifiedList(updatedChildNames);
      }

      return { success: bSuccess, anyUpdates: updatedChildNames.length > 0 };
   }

   /**
    * True when `schemaName` matches any entry on the compiled exclude list (case-insensitively,
    * honoring `%` wildcards with literal `_` and `[`, matching {@link IsSchemaExcludedByConfig}).
    */
   protected isSchemaExcluded(schemaName: string | null | undefined, excludeSchemas: readonly string[]): boolean {
      return IsSchemaExcludedByConfig(schemaName ?? '', excludeSchemas);
   }

   /**
    * Creates/updates virtual EntityField records for a single child entity's parent fields.
    * Detects field name collisions between child's own base table columns and parent fields.
    */
   protected async manageSingleEntityParentFields(pool: CodeGenConnection, childEntity: EntityInfo): Promise<{success: boolean, updated: boolean}> {
      let bUpdated = false;

      // Get all parent fields: non-PK, non-__mj_, non-virtual from each parent in chain
      const parentFields = childEntity.AllParentFields;
      if (parentFields.length === 0) {
         return { success: true, updated: false };
      }

      // Get child's own (non-virtual) field names for collision detection
      const childOwnFieldNames = new Set(
         childEntity.Fields.filter(f => !f.IsVirtual).map(f => f.Name.toLowerCase())
      );

      for (const parentField of parentFields) {
         // Collision detection: child's own base table column has same name as parent field.
         // This uses in-memory metadata which filters to non-virtual (base table) fields only.
         if (childOwnFieldNames.has(parentField.Name.toLowerCase())) {
            logError(
               `   FIELD COLLISION: Entity '${childEntity.Name}' has its own column '${parentField.Name}' ` +
               `that conflicts with IS-A parent field '${parentField.Name}' from '${parentField.Entity}'. ` +
               `Rename the child column to resolve this collision. Skipping IS-A field sync for this entity.`
            );
            return { success: false, updated: false };
         }

         // Check the DATABASE for existing field record — in-memory metadata may be stale
         // (e.g. createNewEntityFieldsFromSchema may have already added this field from the view)
         // Identifiers are quoted via qi(): __mj.EntityField's columns are mixed-case, and an
         // unquoted reference folds to lower case on PostgreSQL — `column "length" does not exist`.
         // SQL Server's case-insensitive resolution hid this for as long as IS-A ran only there.
         const existsResult = await this.runQueryWithParams(pool,
               `SELECT ${this.qi('ID')}, ${this.qi('IsVirtual')}, ${this.qi('Type')}, ${this.qi('Length')}, ${this.qi('Precision')}, ${this.qi('Scale')}, ${this.qi('AllowsNull')}, ${this.qi('AllowUpdateAPI')},
                       ${this.qi('RelatedEntityID')}, ${this.qi('RelatedEntityFieldName')}, ${this.qi('RelatedEntityDisplayType')},
                       ${this.qi('IncludeRelatedEntityNameFieldInBaseView')}, ${this.qi('AutoUpdateRelatedEntityInfo')}
                    FROM ${this.qs(MjCoreSchema(), 'EntityField')}
                    WHERE ${this.qi('EntityID')} = @EntityID AND ${this.qi('Name')} = @FieldName`,
               { 'EntityID': childEntity.ID, 'FieldName': parentField.Name }
               );

         // The inherited column reaches the child through its view, so there is no FK constraint
         // on the child table to derive the relationship from. It is copied from the parent's
         // field instead (#4569), or the generated form renders a plain text input that writes ''
         // into a uniqueidentifier column.
         const related = this.inheritedRelatedEntityInfo(parentField);

         if (existsResult.recordset.length > 0) {
            // Field already exists — update it to ensure it's marked as a virtual IS-A field
            const existingRow = existsResult.recordset[0] as IsAInheritedFieldRow;
            // AutoUpdateRelatedEntityInfo = 0 pins a hand-set relationship; leave it alone. The
            // related-name join is forced off either way: an inherited row never gets its own
            // name-field join in the child's view.
            const syncRelated = this.isTruthyBit(existingRow.AutoUpdateRelatedEntityInfo ?? true);
            const needsUpdate = !existingRow.IsVirtual ||
               existingRow.Type?.trim().toLowerCase() !== parentField.Type.trim().toLowerCase() ||
               existingRow.Length !== parentField.Length ||
               existingRow.Precision !== parentField.Precision ||
               existingRow.Scale !== parentField.Scale ||
               existingRow.AllowsNull !== parentField.AllowsNull ||
               !existingRow.AllowUpdateAPI ||
               this.isTruthyBit(existingRow.IncludeRelatedEntityNameFieldInBaseView ?? false) ||
               (syncRelated && this.inheritedRelatedEntityInfoDiffers(existingRow, related));

            if (needsUpdate) {
               const relatedSet = syncRelated
                  ? `,
                      ${this.qi('RelatedEntityID')}=${related.RelatedEntityID ? `'${related.RelatedEntityID}'` : 'NULL'},
                      ${this.qi('RelatedEntityFieldName')}=${this.sqlStringOrNull(related.RelatedEntityFieldName)},
                      ${this.qi('RelatedEntityDisplayType')}='${EscapeSQLString(related.RelatedEntityDisplayType)}'`
                  : '';
               const sqlUpdate = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
                  SET ${this.qi('IsVirtual')}=${this.boolLit(true)},
                      ${this.qi('Type')}='${parentField.Type}',
                      ${this.qi('Length')}=${parentField.Length},
                      ${this.qi('Precision')}=${parentField.Precision},
                      ${this.qi('Scale')}=${parentField.Scale},
                      ${this.qi('AllowsNull')}=${this.boolLit(parentField.AllowsNull)},
                      ${this.qi('AllowUpdateAPI')}=${this.boolLit(true)},
                      ${this.qi('IncludeRelatedEntityNameFieldInBaseView')}=${this.boolLit(false)}${relatedSet}
                  WHERE ${this.qi('ID')}='${existingRow.ID}'`;
               await this.logSQLAndExecute(pool, sqlUpdate,
                  `Update IS-A parent field ${parentField.Name} on ${childEntity.Name}`);
               bUpdated = true;
            }
         } else {
            // Create new virtual field record for this parent field
            const newFieldID = this.createNewUUID();
            // Apply-time Sequence (see applyTimeEntityFieldSequenceSQL); reordered by
            // updateExistingEntityFieldsFromSchema afterwards.
            const q = (n: string) => this.qi(n);
            // The INSERT is captured into the run's migration SQL and replayed on other hosts, so it
            // carries the same existence guard as the schema-field inserts in createNewEntityFieldsFromSchema.
            // Unguarded, a replay on a host where the field already exists (a second app captured on the
            // same chain, or the owning app shipping the field itself) fails on
            // UQ_EntityField_EntityID_Name and stops the install (#4879).
            const conflictCheck = `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'EntityField')} WHERE ${q('ID')} = '${newFieldID}' OR (${q('EntityID')} = '${childEntity.ID}' AND ${q('Name')} = '${parentField.Name}')`;
            const guard = this.dbProvider.wrapInsertWithConflictGuard(conflictCheck);
            const sqlInsert = `${guard.prefix}
               INSERT INTO ${this.qs(MjCoreSchema(), 'EntityField')} (
                  ${q('ID')}, ${q('EntityID')}, ${q('Name')}, ${q('Type')}, ${q('AllowsNull')},
                  ${q('Length')}, ${q('Precision')}, ${q('Scale')},
                  ${q('Sequence')}, ${q('IsVirtual')}, ${q('AllowUpdateAPI')},
                  ${q('IsPrimaryKey')}, ${q('IsUnique')},
                  ${q('RelatedEntityID')}, ${q('RelatedEntityFieldName')}, ${q('RelatedEntityDisplayType')},
                  ${q('IncludeRelatedEntityNameFieldInBaseView')},
                  ${q('__mj_CreatedAt')}, ${q('__mj_UpdatedAt')})
               VALUES (
                  '${newFieldID}', '${childEntity.ID}', '${parentField.Name}',
                  '${parentField.Type}', ${this.boolLit(parentField.AllowsNull)},
                  ${parentField.Length}, ${parentField.Precision}, ${parentField.Scale},
                  ${this.applyTimeEntityFieldSequenceSQL(childEntity.ID)}, ${this.boolLit(true)}, ${this.boolLit(true)}, ${this.boolLit(false)}, ${this.boolLit(false)},
                  ${related.RelatedEntityID ? `'${related.RelatedEntityID}'` : 'NULL'}, ${this.sqlStringOrNull(related.RelatedEntityFieldName)}, '${EscapeSQLString(related.RelatedEntityDisplayType)}',
                  ${this.boolLit(false)},
                  ${this.utcNow()}, ${this.utcNow()})
               ${guard.suffix}`;
            await this.logSQLAndExecute(pool, sqlInsert,
               `Create IS-A parent field ${parentField.Name} on ${childEntity.Name}`);
            ManageMetadataBase.registerNewField(childEntity.ID, parentField.Name);
            bUpdated = true;
         }
      }

      // Remove stale IS-A parent virtual fields no longer in the parent chain.
      // IS-A parent fields are identified by IsVirtual=true AND AllowUpdateAPI=true.
      const currentParentFieldNames = new Set(parentFields.map(f => f.Name.toLowerCase()));
      const staleFields = childEntity.Fields.filter(f =>
         f.IsVirtual && f.AllowUpdateAPI &&
         !f.IsPrimaryKey && !f.Name.startsWith('__mj_') &&
         !currentParentFieldNames.has(f.Name.toLowerCase())
      );

      for (const staleField of staleFields) {
         const sqlDelete = `DELETE FROM ${this.qs(MjCoreSchema(), 'EntityField')} WHERE ID='${staleField.ID}'`;
         await this.logSQLAndExecute(pool, sqlDelete,
            `Remove stale IS-A parent field ${staleField.Name} from ${childEntity.Name}`);
         bUpdated = true;
      }

      if (bUpdated) {
         const sqlUpdate = `UPDATE ${this.qs(MjCoreSchema(), 'Entity')} SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()} WHERE ID='${childEntity.ID}'`;
         await this.logSQLAndExecute(pool, sqlUpdate,
            `Update entity timestamp for ${childEntity.Name} after IS-A field sync`);
      }

      return { success: true, updated: bUpdated };
   }

   /**
    * The relationship an IS-A inherited field carries, copied from the parent's field (#4569).
    * RelatedEntityNameFieldMap is left NULL and IncludeRelatedEntityNameFieldInBaseView is written
    * as 0, so the child's view gains no name-field join for the inherited column.
    */
   protected inheritedRelatedEntityInfo(parentField: EntityFieldInfo): InheritedRelatedEntityInfo {
      return {
         RelatedEntityID: parentField.RelatedEntityID ? parentField.RelatedEntityID : null,
         RelatedEntityFieldName: parentField.RelatedEntityID && parentField.RelatedEntityFieldName ? parentField.RelatedEntityFieldName : null,
         RelatedEntityDisplayType: parentField.RelatedEntityDisplayType || 'Search',
      };
   }

   /** True when the stored row's relationship columns differ from what the parent field implies. */
   protected inheritedRelatedEntityInfoDiffers(existingRow: IsAInheritedFieldRow, related: InheritedRelatedEntityInfo): boolean {
      const currentID = existingRow.RelatedEntityID ?? null;
      const idDiffers = (currentID === null) !== (related.RelatedEntityID === null) ||
         (currentID !== null && related.RelatedEntityID !== null && !UUIDsEqual(currentID, related.RelatedEntityID));
      return idDiffers ||
         (existingRow.RelatedEntityFieldName ?? null) !== related.RelatedEntityFieldName ||
         (existingRow.RelatedEntityDisplayType ?? 'Search') !== related.RelatedEntityDisplayType;
   }

   /** Reads a bit column that may come back as boolean, number or string depending on the driver. */
   protected isTruthyBit(value: boolean | number | string): boolean {
      return value === true || value === 1 || value === '1' || value === 'true';
   }

   /** A SQL string literal, or NULL for a null/empty value. */
   protected sqlStringOrNull(value: string | null | undefined): string {
      return value ? `'${EscapeSQLString(value)}'` : 'NULL';
   }

   /**
    * Checks if an existing virtual parent field record needs to be updated to match the parent field.
    */
   protected parentFieldNeedsUpdate(existing: EntityFieldInfo, parentField: EntityFieldInfo): boolean {
      return existing.Type.trim().toLowerCase() !== parentField.Type.trim().toLowerCase() ||
         existing.Length !== parentField.Length ||
         existing.Precision !== parentField.Precision ||
         existing.Scale !== parentField.Scale ||
         existing.AllowsNull !== parentField.AllowsNull ||
         !existing.AllowUpdateAPI;
   }


   /**
    * This method creates and updates relationships in the metadata based on foreign key relationships in the database.
    * @param pool
    * @param excludeSchemas - specify any schemas to exclude here and any relationships to/from the specified schemas will be ignored
    * @param md
    * @returns
    */
   protected async manageEntityRelationships(pool: CodeGenConnection, excludeSchemas: string[], md: Metadata, batchItems: number = 5): Promise<boolean> {
      let bResult: boolean = true;
      bResult = bResult && await this.manageManyToManyEntityRelationships(pool, excludeSchemas, batchItems);
      bResult = bResult && await this.manageOneToManyEntityRelationships(pool, excludeSchemas, md, batchItems);
      return bResult;
   }

   /**
    * Manages 1->M relationships between entities in the metadata based on foreign key relationships in the database.
    * @param pool
    * @param excludeSchemas - specify any schemas to exclude here and any relationships to/from the specified schemas will be ignored
    * @param md
    * @returns
    */
   protected async manageOneToManyEntityRelationships(pool: CodeGenConnection, excludeSchemas: string[],  md: Metadata, batchItems: number = 5): Promise<boolean> {
      // the way this works is that we look for entities in our catalog and we look for
      // foreign keys in those entities. For example, if we saw an entity called Persons and that entity
      // had a foreign key linking to an entity called Organizations via a field called OrganizationID, then we would create a relationship
      // record in the EntityRelationship table for that relationships. In that example we would create the
      // relationship record with the following values:
      //   EntityID = ID of Organizations entity
      //   RelatedEntityID = ID of Persons entity
      //   RelatedEntityJoinField = OrganizationID
      //   Type = "One To Many"
      //   BundleInAPI = 1
      //   DisplayInForm = 1
      //   DisplayName = Persons (name of the entity)

      try {
         // STEP 1 - search for all foreign keys in the vwEntityFields view, we use the RelatedEntityID field to determine our FKs.
         // Exclude CodeGen user-audit FKs (__mj_CreatedByUserID / __mj_UpdatedByUserID) so opting
         // tables into user-audit tracking does not dump hundreds of reverse One-To-Many
         // relationships onto the MJ: Users form and generated User GraphQL resolver.
         const relExclPredicate = this.buildExcludeSchemasPredicate(this.qi('SchemaName'), excludeSchemas);
         const relExclClause = relExclPredicate.length > 0
            ? `AND EntityID IN (SELECT ID FROM ${this.qs(MjCoreSchema(), 'Entity')} WHERE 1=1${relExclPredicate})`
            : '';
         const sSQL = `SELECT *
                       FROM ${this.qs(MjCoreSchema(), 'vwEntityFields')}
                       WHERE
                             RelatedEntityID IS NOT NULL AND
                             IsVirtual = ${this.boolLit(false)} AND
                             Name NOT IN ('${EntityInfo.CreatedByUserIDFieldName}', '${EntityInfo.UpdatedByUserIDFieldName}')
                             ${relExclClause}
                       ORDER BY RelatedEntityID, EntityID, Sequence, ID`;
         const entityFieldsResult = await this.runQuery(pool, sSQL);
         const entityFields = entityFieldsResult.recordset;

         // Get the relationship counts for each entity
         const sSQLRelationshipCount = `SELECT ${this.qi('EntityID')}, COUNT(*) AS ${this.qi('Count')} FROM ${this.qs(MjCoreSchema(), 'EntityRelationship')} GROUP BY ${this.qi('EntityID')}`;
         const relationshipCountsResult = await this.runQuery(pool, sSQLRelationshipCount);
         const relationshipCounts = relationshipCountsResult.recordset;

         const relationshipCountMap = new Map<number, number>();
         for (const rc of relationshipCounts) {
            // Use Number() because PG returns COUNT(*) as bigint, which the pg driver delivers as a string
            relationshipCountMap.set(rc.EntityID, Number(rc.Count));
         }

         // get all relationships in one query for performance improvement
         const sSQLRelationship = `SELECT * FROM ${this.qs(MjCoreSchema(), 'EntityRelationship')}`;
         const allRelationshipsResult = await this.runQuery(pool, sSQLRelationship);
         const allRelationships = allRelationshipsResult.recordset;

         // Group FK fields by entity pair (ParentEntityID -> ChildEntityID) so we can
         // match N FK fields to N relationship records correctly. Processing fields
         // individually caused a ping-pong bug where multi-FK pairs swapped JoinFields
         // on every CodeGen run.
         const entityPairGroups = this.groupFieldsByEntityPair(entityFields);
         const relationshipsForPair = ManageMetadataBase.relationshipsByEntityPair(allRelationships);

         let batchSQL = '';
         let batchCount = 0;
         for (const [_pairKey, fkFields] of entityPairGroups) {
            const firstField = fkFields[0];
            const relationships = relationshipsForPair(firstField.RelatedEntityID as string, firstField.EntityID as string);

            if (relationships.length === 0) {
               // No relationships exist for this pair — create one per FK field
               for (const f of fkFields) {
                  batchSQL += this.buildInsertRelationshipSQL(f, md, relationshipCountMap);
               }
            } else {
               // Match FK fields to existing relationships as a group
               batchSQL += this.buildEntityPairRelationshipSQL(relationships, fkFields, md, relationshipCountMap);
            }

            batchCount++;
            if (batchCount % batchItems === 0 && batchSQL.length > 0) {
               await this.logSQLAndExecute(pool, batchSQL);
               batchSQL = '';
            }
         }
         if (batchSQL.length > 0) {
            await this.logSQLAndExecute(pool, batchSQL);
         }

         // NOTE: Stale relationship cleanup is intentionally NOT done here because this
         // method runs BEFORE deleteUnneededEntityFields(). Stale EntityField records
         // (for dropped columns) still exist at this point and would prevent detection
         // of stale relationships. CleanupStaleEntityRelationships() does it; SQLCodeGenBase.manageSQLScriptsAndExecution
         // calls it after the post-regeneration field sync (report-only unless cleanupStaleRelationships is set, #2071).

         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }


   /**
    * Builds SQL to INSERT a new EntityRelationship record for a discovered FK field.
    */
   protected buildInsertRelationshipSQL(f: Record<string, unknown>, md: Metadata, relationshipCountMap: Map<number, number>): string {
      const normalizedFieldName = String(f.Name ?? '').trim().toLowerCase();
      if (
         normalizedFieldName === EntityInfo.CreatedByUserIDFieldName.toLowerCase() ||
         normalizedFieldName === EntityInfo.UpdatedByUserIDFieldName.toLowerCase()
      ) {
         return '';
      }
      const e = md.Entities.find(e => UUIDsEqual(e.ID, (f.EntityID as string)));
      if (!e) {
         logError(`      > buildInsertRelationshipSQL: child entity not found in metadata — EntityID=${f.EntityID}, field=${f.Name}, RelatedEntityID=${f.RelatedEntityID}. This can happen when a new entity was just created and metadata hasn't been refreshed yet. Skipping relationship creation.`);
         return '';
      }
      const parentEntity = md.Entities.find(e => UUIDsEqual(e.ID, (f.RelatedEntityID as string)));
      if (!parentEntity) {
         logError(`      > buildInsertRelationshipSQL: parent entity not found in metadata — RelatedEntityID=${f.RelatedEntityID}, child entity=${e.Name}, field=${f.Name}. Skipping relationship creation.`);
         return '';
      }
      // Sequence numbers siblings under the SAME parent — the new EntityRelationship row's
      // EntityID is f.RelatedEntityID (the parent / "one" side of the FK). Earlier code keyed
      // the count map on f.EntityID (the child / FK-owning side), which made every newly
      // created sibling collide on Sequence=1. That, combined with the old timestamp-based
      // sort tiebreaker in sortRelatedEntities, was the root cause of the cross-environment
      // "flip-flop" in generated.ts. Key on the parent so Sequence is unique per parent and
      // carries real ordering meaning. The seed counts in relationshipCountMap (built at
      // line ~2129) are already grouped by EntityRelationship.EntityID (parent), so this
      // aligns the read/write side with the seed side.
      const parentEntityID = f.RelatedEntityID as number;
      const relCount = relationshipCountMap.get(parentEntityID) || 0;
      const sequence = relCount + 1;
      const newEntityRelationshipUUID = this.createNewUUID();
      // EntityKeyField names the column on the PARENT (the EntityID side) that carries the join
      // value. It is NULL for an ordinary FK-to-primary-key relationship, where every consumer
      // correctly falls back to the parent's PK. It is load-bearing whenever the FK points at a
      // NON-PK column: see resolveRelationshipEntityKeyField.
      const entityKeyField = this.resolveRelationshipEntityKeyField(f, parentEntity);
      const keyFieldColumn = entityKeyField ? `, ${this.qi('EntityKeyField')}` : '';
      const keyFieldValue = entityKeyField ? `, '${entityKeyField.replace(/'/g, "''")}'` : '';
      // The guard is keyed on the relationship's natural key, not only on the id minted above (#4053).
      // This SQL is captured into migrations and replayed on databases that already hold the same
      // relationship under an id of their own; an id-only guard can never match there, and
      // EntityRelationship has no unique constraint to stop the duplicate. Mirrors the EntityField
      // guard in getPendingEntityFieldINSERTSQL. The columns are the FK field's, inverted: the row's
      // EntityID is the field's RelatedEntityID (the parent) and its RelatedEntityID is the field's
      // EntityID (the child).
      const checkQuery = this.relationshipInsertGuardSQL(newEntityRelationshipUUID, f.RelatedEntityID as string, f.EntityID as string, f.Name as string);
      const insertSQL = `INSERT INTO ${this.qs(MjCoreSchema(), 'EntityRelationship')} (${this.qi('ID')}, ${this.qi('EntityID')}, ${this.qi('RelatedEntityID')}, ${this.qi('RelatedEntityJoinField')}${keyFieldColumn}, ${this.qi('Type')}, ${this.qi('BundleInAPI')}, ${this.qi('DisplayInForm')}, ${this.qi('Sequence')}, ${this.qi('__mj_CreatedAt')}, ${this.qi('__mj_UpdatedAt')})
                    VALUES ('${newEntityRelationshipUUID}', '${f.RelatedEntityID}', '${f.EntityID}', '${f.Name}'${keyFieldValue}, 'One To Many', ${this.boolLit(true)}, ${this.boolLit(true)}, ${sequence}, ${this.utcNow()}, ${this.utcNow()})`;
      relationshipCountMap.set(parentEntityID, sequence);
      return `
/* Create Entity Relationship: ${parentEntity.Name} -> ${e.Name} (One To Many via ${f.Name}) */
   ${this.dbProvider.conditionalInsertSQL(checkQuery, insertSQL)};
                    `;
   }

   /**
    * The existence check for a new One To Many EntityRelationship: true when the row id is taken OR
    * a relationship with the same natural key (parent entity, child entity, join field) exists.
    */
   protected relationshipInsertGuardSQL(newID: string, parentEntityID: string, childEntityID: string, joinField: string): string {
      return `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'EntityRelationship')} WHERE ${this.qi('ID')} = '${newID}'`
         + ` OR (${this.qi('EntityID')} = '${parentEntityID}'`
         + ` AND ${this.qi('RelatedEntityID')} = '${childEntityID}'`
         + ` AND ${this.qi('RelatedEntityJoinField')} = '${EscapeSQLString(joinField)}')`;
   }

   /**
    * Resolves the `EntityRelationship.EntityKeyField` value for a discovered FK field, or `null`
    * when the relationship joins the parent's primary key and the column therefore must stay NULL.
    *
    * WHY THIS EXISTS. A foreign key does not have to point at a primary key. `EntityField` records
    * the referenced column in `RelatedEntityFieldName` — populated for declared FKs by the provider
    * introspection query and for soft FKs by `applySoftPKFKConfig` — but nothing carried it across
    * into the relationship row. `EntityRelationshipInfo.EntityKeyField` is the only place a consumer
    * can learn it, and all three consumers fall back to the parent's first primary key when it is
    * blank (`entityInfo.ts` BuildRelationshipViewParams, `entity-helpers.ts`,
    * `DependencyGraphWalker.ts`). So a relationship over a non-PK join column silently queried the
    * wrong column and returned zero rows for every parent record — measured on an imported schema
    * whose real keys are external ids: 60 relationships, 0 rows each.
    *
    * NULL IS THE CORRECT VALUE FOR AN ORDINARY FK, not merely an acceptable one. The PK fallback is
    * the documented contract, a stored 'ID' would duplicate it, and emitting the column only when it
    * differs keeps the generated SQL byte-identical for every FK-to-PK relationship — which is all
    * of them in core MJ.
    *
    * Returns null when: no referenced column was recorded; the referenced column IS the parent's
    * primary key; or the parent has a composite key (a single-column join cannot address it, and
    * guessing which component to use would be worse than the existing fallback).
    */
   protected resolveRelationshipEntityKeyField(f: Record<string, unknown>, parentEntity: EntityInfo): string | null {
      const referenced = String(f.RelatedEntityFieldName ?? '').trim();
      if (referenced.length === 0) {
         return null;
      }
      const pkFields = parentEntity.PrimaryKeys ?? [];
      if (pkFields.length !== 1) {
         return null;
      }
      if (pkFields[0].Name.trim().toLowerCase() === referenced.toLowerCase()) {
         return null;
      }
      // The column must exist on the parent, or the consumer's `record.Get(EntityKeyField)` would
      // read undefined and build `WHERE col = undefined`. A referenced column MJ has no field for
      // is a metadata gap to report, not one to encode into a relationship row.
      const match = parentEntity.Fields.find(pf => pf.Name.trim().toLowerCase() === referenced.toLowerCase());
      if (!match) {
         logError(`      > resolveRelationshipEntityKeyField: ${parentEntity.Name} has no field named '${referenced}' (referenced by FK ${f.Name}); leaving EntityKeyField NULL so the primary-key fallback applies.`);
         return null;
      }
      return match.Name.trim();
   }

   /**
    * Emits the UPDATE that brings an existing relationship row's `EntityKeyField` into line with the
    * schema, or `''` when it already agrees.
    *
    * This is the half that actually repairs a live database. A relationship whose
    * `RelatedEntityJoinField` is already correct takes the "exact match" path and is skipped, so
    * rows created before `EntityKeyField` was written stay blank forever and keep returning zero
    * rows. Honours `AutoUpdateFromSchema` exactly as the join-field reassignment below does: a row
    * an operator has taken ownership of is never touched.
    */
   protected buildRelationshipEntityKeyFieldHealSQL(
      r: Record<string, unknown>,
      f: Record<string, unknown>,
      md: Metadata
   ): string {
      if (!r.AutoUpdateFromSchema) {
         return '';
      }
      const parentEntity = md.Entities.find(e => UUIDsEqual(e.ID, (f.RelatedEntityID as string)));
      if (!parentEntity) {
         return '';
      }
      const desired = this.resolveRelationshipEntityKeyField(f, parentEntity);
      const current = String(r.EntityKeyField ?? '').trim();
      if ((desired ?? '') === current) {
         return '';
      }
      const literal = desired === null ? 'NULL' : `'${desired.replace(/'/g, "''")}'`;
      logStatus(`      > Healing EntityRelationship key field: '${current}' -> ${desired ?? 'NULL'} (ID: ${r.ID})`);
      return `
/* Heal EntityRelationship EntityKeyField from '${current}' to ${desired ?? 'NULL'} (non-PK join column) */
   UPDATE ${this.qs(MjCoreSchema(), 'EntityRelationship')}
      SET ${this.qi('EntityKeyField')} = ${literal},
          ${this.qi('__mj_UpdatedAt')} = ${this.utcNow()}
      WHERE ${this.qi('ID')} = '${r.ID}';
`;
   }

   /**
    * Groups FK fields by their entity pair key (ParentEntityID|ChildEntityID).
    * This ensures all FK fields for the same entity pair are processed together,
    * preventing the ping-pong bug where multi-FK pairs swap JoinFields on each run.
    */
   protected groupFieldsByEntityPair(entityFields: Record<string, unknown>[]): Map<string, Record<string, unknown>[]> {
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const f of entityFields) {
         // Entity pair key: ParentEntityID (the "one" side) | ChildEntityID (the "many" side)
         // In EntityRelationship terms: EntityID = RelatedEntityID of the FK field, RelatedEntityID = EntityID of the FK field
         const pairKey = `${f.RelatedEntityID}|${f.EntityID}`;
         const existing = groups.get(pairKey);
         if (existing) {
            existing.push(f);
         } else {
            groups.set(pairKey, [f]);
         }
      }
      return groups;
   }

   /**
    * Indexes relationship rows by their (EntityID, RelatedEntityID) pair, so each FK pair finds its
    * relationships without scanning every relationship in the database. IDs match in any case, and
    * each pair's rows keep their original order — exactly what a `filter` over the full list returns.
    */
   protected static relationshipsByEntityPair<T extends { EntityID: string; RelatedEntityID: string }>(
      relationships: T[]
   ): (entityID: string, relatedEntityID: string) => T[] {
      const pairKey = (entityID: string, relatedEntityID: string) => `${NormalizeUUID(entityID)}|${NormalizeUUID(relatedEntityID)}`;
      const byPair = new Map<string, T[]>();
      for (const r of relationships) {
         const key = pairKey(r.EntityID, r.RelatedEntityID);
         const group = byPair.get(key);
         if (group) group.push(r);
         else byPair.set(key, [r]);
      }
      return (entityID, relatedEntityID) => byPair.get(pairKey(entityID, relatedEntityID)) ?? [];
   }

   /**
    * Handles relationship management for an entire entity pair at once.
    * Matches N FK fields to N existing relationship records using a 1:1 mapping:
    *   1. Exact matches (relationship.JoinField === fk.Name) — already correct, skip
    *   2. Unmatched FK fields assigned to unmatched relationships (update JoinField)
    *   3. Remaining FK fields with no available relationship — create new records
    */
   protected buildEntityPairRelationshipSQL(
      relationships: Record<string, unknown>[],
      fkFields: Record<string, unknown>[],
      md: Metadata,
      relationshipCountMap: Map<number, number>
   ): string {
      let sql = '';

      // Build sets for matching
      const fkFieldNames = new Set(fkFields.map(f => String(f.Name).trim()));
      const fkFieldsByName = new Map<string, Record<string, unknown>>();
      for (const f of fkFields) {
         const key = String(f.Name).trim();
         if (!fkFieldsByName.has(key)) {
            fkFieldsByName.set(key, f);
         }
      }
      const matchedRelationshipIDs = new Set<string>();
      const matchedFieldNames = new Set<string>();

      // Pass 1: exact matches — relationship already has the correct JoinField
      for (const r of relationships) {
         const joinField = String(r.RelatedEntityJoinField).trim();
         if (fkFieldNames.has(joinField) && !matchedFieldNames.has(joinField)) {
            matchedRelationshipIDs.add(String(r.ID));
            matchedFieldNames.add(joinField);
            // The join field agrees, so nothing below will look at this row again — but
            // EntityKeyField may still be stale or (for every row written before it was emitted)
            // blank. That is the state that returns zero rows on a non-PK join, so heal it here.
            const matchedField = fkFieldsByName.get(joinField);
            if (matchedField) {
               sql += this.buildRelationshipEntityKeyFieldHealSQL(r, matchedField, md);
            }
         }
      }

      // Pass 2: assign unmatched FK fields to unmatched auto-update relationships
      const unmatchedFields = fkFields.filter(f => !matchedFieldNames.has(String(f.Name).trim()));
      const unmatchedRelationships = relationships.filter(
         r => !matchedRelationshipIDs.has(String(r.ID)) && r.AutoUpdateFromSchema
      );

      for (let i = 0; i < Math.min(unmatchedFields.length, unmatchedRelationships.length); i++) {
         const r = unmatchedRelationships[i];
         const f = unmatchedFields[i];
         const oldJoinField = String(r.RelatedEntityJoinField).trim();
         const newJoinField = String(f.Name).trim();
         if (oldJoinField !== newJoinField) {
            logStatus(`      > Updating EntityRelationship join field: ${oldJoinField} -> ${newJoinField} (ID: ${r.ID})`);
            sql += `
/* Update EntityRelationship join field from '${oldJoinField}' to '${newJoinField}' */
   UPDATE ${this.qs(MjCoreSchema(), 'EntityRelationship')}
      SET ${this.qi('RelatedEntityJoinField')} = '${newJoinField}',
          ${this.qi('__mj_UpdatedAt')} = ${this.utcNow()}
      WHERE ${this.qi('ID')} = '${r.ID}';
`;
         }
         // Reassigning the join field can also change which parent column the join addresses, so
         // the key field has to move with it — including back to NULL when the new FK targets the
         // parent's primary key.
         sql += this.buildRelationshipEntityKeyFieldHealSQL(r, f, md);
      }

      // Pass 3: create new relationships for any remaining unmatched FK fields
      const remainingFields = unmatchedFields.slice(unmatchedRelationships.length);
      for (const f of remainingFields) {
         sql += this.buildInsertRelationshipSQL(f, md, relationshipCountMap);
      }

      return sql;
   }

   /**
    * Finds, and unless `DryRun` is set removes, One To Many EntityRelationship rows whose join field
    * no longer backs them (#2071). Must run AFTER the entity-field prune, so the fields of dropped
    * columns are already gone. The run calls it after STEP 3's field sync; it deletes only when the
    * `cleanupStaleRelationships` config option is set.
    *
    * A row is stale only when every one of these holds:
    *  - `Type` is One To Many and `AutoUpdateFromSchema` is set. Rows pinned with `AutoUpdateFromSchema = 0`
    *    are never touched; a row made in Explorer defaults to 1, so it is a candidate unless unticked;
    *  - `EntityKeyField` is empty. A row joining on a non-PK parent column can carry a child join field
    *    whose FK points at a third entity, so the FK target says nothing about whether it is stale;
    *  - `RelatedEntityJoinField` is not empty. An empty one names no column, so nothing can be checked;
    *  - BOTH its parent and child entities are in scope. Out of scope means untouched, not deleted
    *    (#3384): an app run must not delete relationships of core or sibling-app entities;
    *  - the child's join field is gone (dropped or renamed column), or it now points at a different
    *    parent entity. A join field that still exists with no relationship at all is kept: that is how
    *    a hand-made relationship over a non-FK column looks, and it cannot be told apart from a
    *    dropped FK.
    * Soft FKs (`IsSoftForeignKey`, from additionalSchemaInfo or the LLM) carry RelatedEntityID like a
    * real FK, so the rows built from them are valid. IDs compare via NormalizeUUID, and names are
    * trimmed (nchar padding) and compared case-insensitively, so every mismatch errs towards keeping.
    * @param pool - database connection
    * @param excludeSchemas - the compiled exclude list (authored excludes plus includeSchemas scope)
    * @param options.DryRun - report what would be removed without removing it (default true)
    * @returns false on error. {@link StaleRelationshipsRemoved} holds how many rows the call deleted.
    */
   public async CleanupStaleEntityRelationships(pool: CodeGenConnection, excludeSchemas: string[], options: { DryRun?: boolean } = {}): Promise<boolean> {
      const dryRun = options.DryRun !== false;
      this._staleRelationshipsRemoved = 0;
      try {
         const entitiesResult = await this.runQuery(pool, `SELECT ${this.qi('ID')}, ${this.qi('SchemaName')} FROM ${this.qs(MjCoreSchema(), 'Entity')}`);
         const inScopeEntityIDs = new Set<string>(
            entitiesResult.recordset
               .filter(e => !this.isSchemaExcluded(e.SchemaName as string, excludeSchemas))
               .map(e => NormalizeUUID(String(e.ID)))
         );

         const fieldsResult = await this.runQuery(pool,
            `SELECT ${this.qi('EntityID')}, ${this.qi('Name')}, ${this.qi('RelatedEntityID')} FROM ${this.qs(MjCoreSchema(), 'EntityField')}`);
         const relationshipsResult = await this.runQuery(pool, `SELECT * FROM ${this.qs(MjCoreSchema(), 'EntityRelationship')}`);

         const stale = ManageMetadataBase.FindStaleOneToManyRelationships(
            relationshipsResult.recordset as StaleRelationshipCandidate[],
            fieldsResult.recordset as StaleRelationshipField[],
            inScopeEntityIDs
         );
         this._staleRelationshipsRemoved = await this.removeStaleOneToManyRelationships(pool, stale, dryRun);
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   private _staleRelationshipsRemoved = 0;
   /** Rows the last {@link CleanupStaleEntityRelationships} call deleted (always 0 on a dry run). */
   public get StaleRelationshipsRemoved(): number {
      return this._staleRelationshipsRemoved;
   }

   /** @deprecated Use {@link CleanupStaleEntityRelationships}. */
   public async cleanupStaleEntityRelationships(pool: CodeGenConnection, excludeSchemas: string[], options: { DryRun?: boolean } = {}): Promise<boolean> {
      return this.CleanupStaleEntityRelationships(pool, excludeSchemas, options);
   }

   /**
    * The pure half of {@link CleanupStaleEntityRelationships}: picks the stale One To Many rows.
    * @param relationships - every EntityRelationship row
    * @param fields - EntityField rows (EntityID, Name, RelatedEntityID) of at least the in-scope entities
    * @param inScopeEntityIDs - normalized IDs (NormalizeUUID) of the entities this run owns
    */
   public static FindStaleOneToManyRelationships(
      relationships: StaleRelationshipCandidate[],
      fields: StaleRelationshipField[],
      inScopeEntityIDs: ReadonlySet<string>
   ): StaleRelationshipCandidate[] {
      // child entity ID → (lower-cased trimmed field name → normalized RelatedEntityID or '')
      const fieldsByEntity = new Map<string, Map<string, string>>();
      for (const f of fields) {
         const entityKey = NormalizeUUID(String(f.EntityID));
         let byName = fieldsByEntity.get(entityKey);
         if (!byName) {
            byName = new Map<string, string>();
            fieldsByEntity.set(entityKey, byName);
         }
         byName.set(String(f.Name ?? '').trim().toLowerCase(), f.RelatedEntityID ? NormalizeUUID(String(f.RelatedEntityID)) : '');
      }

      const isSet = (v: StaleRelationshipCandidate['AutoUpdateFromSchema']) => v === true || v === 1 || v === '1' || v === 'true';
      return relationships.filter(r => {
         if (String(r.Type ?? '').trim() !== 'One To Many' || !isSet(r.AutoUpdateFromSchema)) {
            return false;
         }
         const parentID = NormalizeUUID(String(r.EntityID));
         const childID = NormalizeUUID(String(r.RelatedEntityID));
         if (!inScopeEntityIDs.has(parentID) || !inScopeEntityIDs.has(childID)) {
            return false;
         }
         const childFields = fieldsByEntity.get(childID);
         if (!childFields) {
            // No field rows for the child at all: the field list is not trustworthy for it, so keep.
            return false;
         }
         if (String(r.EntityKeyField ?? '').trim() !== '') {
            return false; // joins on a non-PK parent column: the FK target cannot judge it
         }
         const joinField = String(r.RelatedEntityJoinField ?? '').trim().toLowerCase();
         if (joinField === '') {
            return false; // names no column, so there is nothing to check
         }
         if (!childFields.has(joinField)) {
            return true; // join column dropped or renamed
         }
         const target = childFields.get(joinField) ?? '';
         return target !== '' && target !== parentID; // FK now points at another entity
      });
   }

   /**
    * Logs each stale relationship and, unless `dryRun`, deletes it. Each DELETE is keyed on the row
    * id, so a captured script replayed on a host with different ids deletes nothing there.
    */
   protected async removeStaleOneToManyRelationships(pool: CodeGenConnection, staleRelationships: StaleRelationshipCandidate[], dryRun: boolean): Promise<number> {
      if (staleRelationships.length === 0) {
         return 0;
      }
      if (dryRun) {
         for (const r of staleRelationships) {
            LogWarning(`      > Stale EntityRelationship (not removed, dry run): ${r.Entity ?? r.EntityID} -> ${r.RelatedEntity ?? r.RelatedEntityID} via '${String(r.RelatedEntityJoinField ?? '').trim()}' (ID: ${r.ID})`);
         }
         return 0;
      }
      let deleteSQL = '';
      for (const r of staleRelationships) {
         const joinField = String(r.RelatedEntityJoinField ?? '').trim();
         logStatus(`      > Removing stale EntityRelationship: ${r.Entity ?? r.EntityID} -> ${r.RelatedEntity ?? r.RelatedEntityID} via '${joinField}' (ID: ${r.ID})`);
         deleteSQL += `
/* Remove stale EntityRelationship: ${r.Entity ?? r.EntityID} -> ${r.RelatedEntity ?? r.RelatedEntityID} (join field '${joinField}' no longer backs it) */
   DELETE FROM ${this.qs(MjCoreSchema(), 'EntityRelationship')} WHERE ${this.qi('ID')} = '${r.ID}';
`;
      }
      await this.logSQLAndExecute(pool, deleteSQL, 'Remove stale One-To-Many EntityRelationships');
      return staleRelationships.length;
   }

   /**
    * This method will look for situations where entity metadata exist in the entities metadata table but the underlying table has been deleted. In this case, the metadata for the entity
    * should be removed. This method is called as part of the manageMetadata method and is not intended to be called directly.
    * @param ds
    * @param excludeSchemas - deliberately NOT read (#3384). Removal is driven by the physical table
    *        being gone, never by scope: an out-of-scope entity is untouched, not deleted, so filtering
    *        on this list would turn "this schema is out of scope" into "delete its metadata".
    */
   protected async checkAndRemoveMetadataForDeletedTables(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const sql = `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntitiesWithMissingBaseTables')}${this.dbProvider.getEntitiesWithMissingBaseTablesFilter()}`;
         const entitiesResult = await this.runQuery(pool, sql);
         const entities = <EntityInfo[]>entitiesResult.recordset;
         // An entity whose removal fails is recorded and the rest still run; the step then fails
         // (#3546). A half-pruned entity left behind silently drops out of every later generation.
         const failedRemovals: string[] = [];
         if (entities && entities.length > 0) {
            for (const e of entities) {
               // External-data-source entities have no physical MJ table by design, so they always
               // surface in vwEntitiesWithMissingBaseTables — but they must NOT be pruned (their data
               // lives on a remote system). Skip them here. This is the analogue of the VirtualEntity
               // exclusion, but kept as a single dialect-agnostic code guard rather than baked into the
               // per-dialect filter (getEntitiesWithMissingBaseTablesFilter) or the view, so it applies
               // uniformly across SQL Server and PostgreSQL. (The External Data Sources migration only
               // recreates the view to re-expose the ExternalDataSourceID column to this guard; it does
               // not exclude external entities at the SQL level.)
               if (e.ExternalDataSourceID) {
                  continue;
               }
               // for the given entity, wipe out the entity metadata and its core deps. This fails when
               // a dependency the routine does not handle still references the entity.
               try {
                  // discardResult: this routine only performs deletions — nothing below reads rows
                  // from it — and on PostgreSQL it is declared RETURNS SETOF record, which cannot be
                  // invoked through the default `SELECT * FROM` form at all.
                  const sqlDelete = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spDeleteEntityWithCoreDependencies', [`'${e.ID}'`], ['EntityID'], true);
                  await this.logSQLAndExecute(pool, sqlDelete, `SQL text to remove entity ${e.Name}`);
                  logStatus(`      > Removed metadata for table ${e.SchemaName}.${e.BaseTable}`);
                  // Recorded only after the delete succeeds, so a failed removal (logged below for
                  // an admin to handle) does not mark a schema dirty for an entity still present.
                  if (e.SchemaName && e.SchemaName.trim().length > 0) {
                     ManageMetadataBase._deletedEntitySchemaList.push(e.SchemaName.trim());
                  }

                  // next up we need to remove the spCreate, spDelete, spUpdate, BaseView, and FullTextSearchFunction, if provided.
                  // We only remoe these artifcacts when they are generated which is info we have in the BaseViewGenerated, spCreateGenerated, etc. fields
                  await this.checkDropSQLObject(pool, e.BaseViewGenerated, 'view', e.SchemaName, e.BaseView);
                  await this.checkDropSQLObject(pool, e.spCreateGenerated, 'procedure', e.SchemaName, e.spCreate ? e.spCreate : `spCreate${e.BaseTableCodeName}`);
                  await this.checkDropSQLObject(pool, e.spDeleteGenerated, 'procedure', e.SchemaName, e.spDelete ? e.spDelete : `spDelete${e.BaseTableCodeName}`);
                  await this.checkDropSQLObject(pool, e.spUpdateGenerated, 'procedure', e.SchemaName, e.spUpdate ? e.spUpdate : `spUpdate${e.BaseTableCodeName}`);
                  await this.checkDropSQLObject(pool, e.FullTextSearchFunctionGenerated, 'function', e.SchemaName, e.FullTextSearchFunction);
               }
               catch (ex) {
                  failedRemovals.push(`${e.Name} (${e.SchemaName}.${e.BaseTable})`);
                  logError(`Error removing metadata for entity ${e.Name} (${e.SchemaName}.${e.BaseTable}): ${ex instanceof Error ? ex.message : String(ex)}`);
               }
            }

            // if we get here we now need to refresh our metadata object
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            await md.Refresh();
         }
         if (failedRemovals.length > 0) {
            logError(`   Could not remove metadata for ${failedRemovals.length} entit${failedRemovals.length === 1 ? 'y' : 'ies'} whose base table was dropped: ${failedRemovals.join(', ')}`);
            return false;
         }
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   protected async checkDropSQLObject(pool: CodeGenConnection, proceed: boolean, type: 'procedure' | 'view' | 'function', schemaName: string, name: string) {
      try {
         if (proceed && schemaName && name && schemaName.trim().length > 0 && name.trim().length > 0) {
            // Use IF OBJECT_ID pattern for Flyway compatibility
            // Object type codes: P = Stored Procedure, V = View, FN = Scalar Function, IF/TF = Table-Valued Function
            const upperType = type.toUpperCase() as 'VIEW' | 'PROCEDURE' | 'FUNCTION';
            const sqlDelete = this.dbProvider.dropObjectSQL(upperType, schemaName, name);
            await this.logSQLAndExecute(pool, sqlDelete, `SQL text to remove ${type} ${schemaName}.${name}`);

            // next up, we need to clean up the cache of saved DB objects that may exist for this entity in the appropriate sub-directory.
            const sqlOutputDir = OutputDir('SQL', true);
            if (sqlOutputDir) {
               // now do the same thing for the /schema directory within the provided directory
               const fType = type === 'procedure' ? 'sp' : type === 'view' ? 'view' : 'full_text_search_function';
               const filePath = path.join(sqlOutputDir, this.SQLUtilityObject.getDBObjectFileName(fType, schemaName, name, false, true));
               const filePathPermissions = path.join(sqlOutputDir, this.SQLUtilityObject.getDBObjectFileName(fType, schemaName, name, true, true));

               // if the files exist, delete them
               if (fs.existsSync(filePath))
                  fs.unlinkSync(filePath);
               if (fs.existsSync(filePathPermissions))
                  fs.unlinkSync(filePathPermissions);
            }

            logStatus(`         > Removed ${type} ${schemaName}.${name}`);
         }
      }
      catch (e) {
         logError(`         > Error removing ${type} ${schemaName}.${name}, error: ${e}`);
      }
   }


   /**
    * Manages M->M relationships between entities in the metadata based on foreign key relationships in the database.
    * NOT IMPLEMENTED IN CURRENT VERSION IN BASE CLASS. M->M relationships ARE supported fully, but they are not AUTO generated by this
    * method, instead an administrator must manually create these relationships in the metadata.
    * @param ds
    * @param excludeSchemas
    * @returns
    */
   protected async manageManyToManyEntityRelationships(pool: CodeGenConnection, excludeSchemas: string[], batchItems: number = 5): Promise<boolean> {
      return true; // not implemented for now, require the admin to manually create these relationships
   }

   /**
    * Resolves a list of entity names to their UUIDs via the live Metadata cache.
    * Names that don't resolve are dropped silently — they may be entities that have
    * been queued for creation but aren't yet in the metadata.
    *
    * Two safety properties:
    *
    * 1. `new Metadata()` is constructed OUTSIDE the per-name try/catch so a
    *    metadata-load failure (e.g., refresh failed upstream) surfaces as an error
    *    instead of being silently treated as "no entities resolved" — which would
    *    misleadingly degrade Pass 2 to an unscoped full scan.
    * 2. The try/catch is narrowly scoped to `EntityByName` because that method throws
    *    on null/empty names (`_newEntityList` and `_modifiedEntityList` can pick those
    *    up from result-set rows whose EntityName column is null). The pre-filter on
    *    string type + trim covers the common case; the catch is a safety net for any
    *    other lookup failure (e.g., name shape we didn't anticipate).
    */
   protected resolveEntityNamesToIDs(entityNames: string[]): string[] {
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const ids: string[] = [];
      for (const name of entityNames) {
         if (typeof name !== 'string' || name.trim().length === 0) continue;
         try {
            const entity = md.EntityByName(name);
            if (entity?.ID) ids.push(entity.ID);
         } catch {
            // Single bad name shouldn't break Pass 2 — skip and continue
         }
      }
      return ids;
   }

   /**
    * Manages the creation, updating and deletion of entity field records in the metadata based on the database schema.
    *
    * @param entityFilter Optional list of entity NAMES to scope the field-management work to. When provided,
    *   the create-new and update-existing schema-sync passes filter to those entities only. The orphan prune
    *   is never scoped (#4050): it runs first, over every entity, and any entity it removed fields from is
    *   added to the filter so its Sequence is renumbered in the same run. An empty filter with nothing pruned
    *   skips the rest of the method, which is the typical "no schema changes since last run" case in Pass 2.
    *   `undefined` (default) preserves prior full-scan behavior.
    */
   public async ManageEntityFields(pool: CodeGenConnection, excludeSchemas: string[], skipCreatedAtUpdatedAtDeletedAtFieldValidation: boolean, skipEntityFieldValues: boolean, currentUser: UserInfo, skipAdvancedGeneration: boolean, skipDeleteUnneededFields: boolean = false, entityFilter?: string[]): Promise<boolean> {
      let bSuccess = true;
      const startTime: Date = new Date();

      // Prune orphaned EntityField rows FIRST and UNSCOPED (#4050, #5976, #6028). The SQL pass
      // regenerates the base view of every included entity, so a view can lose columns while its
      // table is unchanged (the hierarchy opt-in gate drops Root*/Depth/Path this way). Such an
      // entity is in neither the new nor the modified list, which are built from table changes,
      // so a scoped prune — or the empty-filter exit below — never reaches it. The prune is one
      // routine call; the scan is the same one R__RefreshMetadata runs on every migrate.
      let prunedEntityNames: string[] = [];
      if (skipDeleteUnneededFields) {
         logStatus(`      Skipping deletion of unneeded entity fields (deferred to post-SQL pass)`);
      } else {
         const pruneStart: Date = new Date();
         const prune = await this.deleteUnneededEntityFields(pool, excludeSchemas);
         if (!prune.success) {
            logError('Error deleting unneeded entity fields');
            bSuccess = false;
         }
         prunedEntityNames = prune.prunedEntityNames;
         logStatus(`      Deleted unneeded entity fields${prunedEntityNames.length > 0 ? ` from ${prunedEntityNames.length} entit${prunedEntityNames.length === 1 ? 'y' : 'ies'}` : ''} in ${(new Date().getTime() - pruneStart.getTime()) / 1000} seconds`);
      }

      // A pruned entity joins this pass's scope: spUpdateExistingEntityFieldsFromSchema renumbers
      // Sequence from the live view and only touches entities in scope. The caller snapshotted the
      // modified list before this call, so the prune's addition to that list does not reach here.
      const effectiveFilter: string[] | undefined = entityFilter
         ? [...new Set([...entityFilter, ...prunedEntityNames])]
         : undefined;

      // Fast-exit: an empty filter means "no entities changed in Pass 1 and nothing was pruned"
      if (effectiveFilter && effectiveFilter.length === 0) {
         logStatus(`      manageEntityFields: empty entityFilter — skipping Pass 2 (no entities to process)`);
         return bSuccess;
      }

      // Resolve entity names → IDs once up front so SP wrappers can receive UUIDs directly.
      // If a non-empty filter resolved to zero IDs (e.g., all names were stale/invalid),
      // fast-exit too — falling through with `scopedEntityIDs = []` would degrade to an
      // unscoped full scan, which is worse than the original intent. Treating "filter
      // provided but nothing resolved" as a no-op is the correct behavior.
      let scopedEntityIDs: string[] | undefined;
      if (effectiveFilter) {
         scopedEntityIDs = this.resolveEntityNamesToIDs(effectiveFilter);
         if (scopedEntityIDs.length === 0) {
            logStatus(`      manageEntityFields: entityFilter (${effectiveFilter.length} names) resolved to 0 IDs — skipping Pass 2`);
            return bSuccess;
         }
      }

      if (!skipCreatedAtUpdatedAtDeletedAtFieldValidation) {
         if (!await this.ensureCreatedAtUpdatedAtFieldsExist(pool, excludeSchemas) ||
             !await this.ensureDeletedAtFieldsExist(pool, excludeSchemas) ||
             !await this.ensureUserAuditFieldsExist(pool, excludeSchemas)) {
            logError (`Error ensuring ${EntityInfo.CreatedAtFieldName}, ${EntityInfo.UpdatedAtFieldName}, ${EntityInfo.DeletedAtFieldName}, and user-audit fields exist`);
            bSuccess = false;
         }
         logStatus(`      Ensured ${EntityInfo.CreatedAtFieldName}/${EntityInfo.UpdatedAtFieldName}/${EntityInfo.DeletedAtFieldName} and user-audit fields exist in ${(new Date().getTime() - startTime.getTime()) / 1000} seconds`);
      }

      // AN: 14-June-2025 - See note below about the new order of these steps, this must
      // happen before we update existing entity fields from schema.
      const step2StartTime: Date = new Date();
      if (! await this.createNewEntityFieldsFromSchema(pool, scopedEntityIDs, excludeSchemas)) {
         logError ('Error creating new entity fields from schema')
         bSuccess = false;
      }
      logStatus(`      Created new entity fields from schema in ${(new Date().getTime() - step2StartTime.getTime()) / 1000} seconds`);

      // PostgreSQL view columns always report attnotnull=false, so virtual fields
      // (FK join columns like "Location", "Class") incorrectly get AllowsNull=true.
      // Fix: derive virtual field AllowsNull from the FK column that drives the JOIN.
      // The virtual field name = FK field name minus trailing "ID" (e.g. ClassID → Class).
      if (this.dbProvider.NeedsVirtualFieldNullabilityFix) {
         const fixSQL = this.dbProvider.getFixVirtualFieldNullabilitySQL(MjCoreSchema(), excludeSchemas);
         if (fixSQL) {
            await this.logSQLAndExecute(pool, fixSQL, 'SQL to fix virtual field nullability');
         }
      }

      // AN: 14-June-2025 - we are now running this AFTER we create new entity fields from schema
      // which results in the same pattern of behavior as migrations where we first create new fields
      // at an apply-time MAX(Sequence)+ordinal placeholder (above every existing row) and then
      // we align them properly in sequential order from 1+ via this method below.
      const step3StartTime: Date = new Date();
      if (! await this.updateExistingEntityFieldsFromSchema(pool, excludeSchemas, scopedEntityIDs)) {
         logError ('Error updating existing entity fields from schema')
         bSuccess = false;
      }
      logStatus(`      Updated existing entity fields from schema in ${(new Date().getTime() - step3StartTime.getTime()) / 1000} seconds`);

      // Unique keys as column sets (#4536). Unscoped: an index can be added or dropped without any
      // column changing, so the entity would not be in this pass's filter. One catalog read.
      const stepUniqueKeysStartTime: Date = new Date();
      if (! await this.syncEntityUniqueKeys(pool, excludeSchemas)) {
         logError('Error syncing entity unique keys from schema');
         bSuccess = false;
      }
      logStatus(`      Synced entity unique keys from schema in ${(new Date().getTime() - stepUniqueKeysStartTime.getTime()) / 1000} seconds`);

      // Database indexes in entity metadata (#6801). Unscoped for the same reason as unique keys.
      const stepIndexesStartTime: Date = new Date();
      if (! await this.syncEntityIndexes(pool, excludeSchemas)) {
         logError('Error syncing entity indexes from schema');
         bSuccess = false;
      }
      logStatus(`      Synced entity indexes from schema in ${(new Date().getTime() - stepIndexesStartTime.getTime()) / 1000} seconds`);

      // Apply soft PK/FK configuration if config file exists
      const stepConfigStartTime: Date = new Date();
      if (! await this.applySoftPKFKConfig(pool, excludeSchemas)) {
         logError('Error applying soft PK/FK configuration');
         bSuccess = false;
      }
      logStatus(`      Applied soft PK/FK configuration in ${(new Date().getTime() - stepConfigStartTime.getTime()) / 1000} seconds`);

      // CRITICAL: Refresh metadata to pick up soft PK/FK flags
      // Without this, downstream SQL and TypeScript generation will fail
      // because entity.Fields and entity.PrimaryKeys won't reflect the updated flags
      if (ManageMetadataBase.GetSoftPKFKConfig()) {
         logStatus('      Refreshing metadata after applying soft PK/FK configuration...');
         const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
         await md.Refresh();
         logStatus('      Metadata refresh complete');
      }

      // IS-A parent field sync: create/update virtual EntityField records for parent chain fields
      // Must run AFTER metadata refresh so it sees current soft PK/FK flags
      const stepISAStartTime: Date = new Date();
      const isaResult = await this.manageParentEntityFields(pool, excludeSchemas);
      if (!isaResult.success) {
         logError('Error managing IS-A parent entity fields');
         bSuccess = false;
      }
      logStatus(`      Managed IS-A parent entity fields in ${(new Date().getTime() - stepISAStartTime.getTime()) / 1000} seconds`);

      const step4StartTime: Date = new Date();
      if (! await this.setDefaultColumnWidthWhereNeeded(pool, excludeSchemas)) {
         logError ('Error setting default column width where needed')
         bSuccess = false;
      }
      logStatus(`      Set default column width where needed in ${(new Date().getTime() - step4StartTime.getTime()) / 1000} seconds`);

      const step5StartTime: Date = new Date();
      if (! await this.updateEntityFieldDisplayNameWhereNull(pool, excludeSchemas)) {
         logError('Error updating entity field display name where null');
         bSuccess = false;
      }
      logStatus(`      Updated entity field display name where null in ${(new Date().getTime() - step5StartTime.getTime()) / 1000} seconds`);

      if (!skipEntityFieldValues) {
         const step6StartTime: Date = new Date();
         logStatus(`      Starting to manage entity field values...`);
         if (! await this.manageEntityFieldValuesAndValidatorFunctions(pool, excludeSchemas, currentUser, false)) {
            logError('Error managing entity field values');
            bSuccess = false;
         }
         logStatus(`      Managed entity field values in ${(new Date().getTime() - step6StartTime.getTime()) / 1000} seconds`);

         // Apply soft value-list config from additionalSchemaInfo Fields[]
         // Runs AFTER CHECK constraint pass so CHECK-derived values are authoritative
         const stepValueListStartTime: Date = new Date();
         if (! await this.applyValueListConfig(pool, excludeSchemas)) {
            logError('Error applying soft value-list configuration');
            // Non-fatal: soft value-lists are supplementary
         }
         logStatus(`      Applied soft value-list configuration in ${(new Date().getTime() - stepValueListStartTime.getTime()) / 1000} seconds`);

         // Report fields left as ValueListType='List' with no values (#3986). Warn only.
         await this.warnOnEmptyValueLists(pool, excludeSchemas);
      }

      // Advanced Generation - Smart field identification and form layout
      if (!skipAdvancedGeneration) {
         const step7StartTime: Date = new Date();
         StartSpinner('Applying AI-powered advanced generation (smart fields, form layout)...');
         if (! await this.applyAdvancedGeneration(pool, excludeSchemas, currentUser)) {
            logError('Error applying advanced generation features');
            // Don't fail the entire process - advanced generation is optional
         }
         const step7Elapsed = ((new Date().getTime() - step7StartTime.getTime()) / 1000).toFixed(1);
         SucceedSpinner(`Advanced generation completed (${step7Elapsed}s)`);
      }

      // Deterministic search-flag hygiene. Deliberately OUTSIDE the `skipAdvancedGeneration`
      // guard above: advanced generation is off by default, and an entity created under that
      // default is precisely the one that ends up flagged searchable with nothing searchable on
      // it. Ordered after it so the model's choices, where it did run, are already applied and
      // the seed only fills a genuine gap. See buildSearchFlagHygieneSQL.
      // Scoped by the authored exclude list and the include list, never the compiled exclude list:
      // that one names every other schema on the publisher's database, so a capture carrying it
      // would touch entities in schemas this run does not own on a host (#6384).
      if (!await this.applySearchFlagHygiene(pool, {
         IncludeSchemas: configInfo.includeSchemas,
         AuthoredExclude: GetAuthoredExcludeSchemas(excludeSchemas),
      })) {
         logError('Error applying search flag hygiene');
         // FATAL, unlike advanced generation. This pass compares before it writes, so a failure
         // means the probes could not run — and because nothing is written in that case, the pass
         // failing is indistinguishable from the pass having nothing to do: no SQL, no artifact,
         // every gate green. Advanced generation can degrade quietly because it only ever ADDS
         // model-suggested metadata; this one turns search OFF on entities and is the only thing
         // keeping AllowUserSearchAPI honest, so a run where it did not execute must not be
         // reported as a clean run.
         bSuccess = false;
      }

      logStatus(`      Total time to manage entity fields: ${(new Date().getTime() - startTime.getTime()) / 1000} seconds`);

      return bSuccess;
   }

   /** @deprecated Use {@link ManageEntityFields}. */
   public async manageEntityFields(pool: CodeGenConnection, excludeSchemas: string[], skipCreatedAtUpdatedAtDeletedAtFieldValidation: boolean, skipEntityFieldValues: boolean, currentUser: UserInfo, skipAdvancedGeneration: boolean, skipDeleteUnneededFields: boolean = false, entityFilter?: string[]): Promise<boolean> {
      return this.ManageEntityFields(pool, excludeSchemas, skipCreatedAtUpdatedAtDeletedAtFieldValidation, skipEntityFieldValues, currentUser, skipAdvancedGeneration, skipDeleteUnneededFields, entityFilter);
   }


   /**
    * This method ensures that the __mj_DeletedAt field exists in each entity that has DeleteType=Soft. If the field does not exist, it is created.
    */
   protected async ensureDeletedAtFieldsExist(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const sqlEntities = `SELECT
                                 *
                              FROM
                                 ${this.qs(MjCoreSchema(), 'vwEntities')}
                              WHERE
                                 VirtualEntity=${this.boolLit(false)} AND
                                 DeleteType='Soft'${this.buildExcludeSchemasPredicate(this.qi('SchemaName'), excludeSchemas)}`;
         const entitiesResult = await this.runQuery(pool, sqlEntities);
      const entities = entitiesResult.recordset;
         let overallResult = true;
         if (entities.length > 0) {
            // we have 1+ entities that need the special fields, so loop through them and ensure the fields exist
            // validate that each entity has the __mj_DeletedAt field, and it is a DATETIMEOFFSET fields, NOT NULL and both are fields that have a DEFAULT value of GETUTCDATE().
            const sql = `SELECT
                            TABLE_SCHEMA AS "TABLE_SCHEMA", TABLE_NAME AS "TABLE_NAME",
                            COLUMN_NAME AS "COLUMN_NAME", DATA_TYPE AS "DATA_TYPE",
                            IS_NULLABLE AS "IS_NULLABLE", COLUMN_DEFAULT AS "COLUMN_DEFAULT"
                         FROM INFORMATION_SCHEMA.COLUMNS
                         WHERE
                         (${entities.map((e: { SchemaName: any; BaseTable: any; }) => `(TABLE_SCHEMA='${e.SchemaName}' AND TABLE_NAME='${e.BaseTable}')`).join(' OR ')})
                         AND COLUMN_NAME='${EntityInfo.DeletedAtFieldName}'`
            const resultResult = await this.runQuery(pool, sql);
      const result = resultResult.recordset;

            for (const e of entities) {
               const eResult = result.filter((r: { TABLE_NAME: any; TABLE_SCHEMA: any; }) => r.TABLE_NAME === e.BaseTable && r.TABLE_SCHEMA === e.SchemaName); // get just the fields for this entity
               const deletedAt = eResult.find((r: { COLUMN_NAME: string; }) => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.DeletedAtFieldName.trim().toLowerCase());

               // now, if we have the fields, we need to check the default value and update if necessary
               const fieldResult = await this.ensureSpecialDateFieldExistsAndHasCorrectDefaultValue(pool, e, EntityInfo.DeletedAtFieldName, deletedAt, true)

               overallResult = overallResult && fieldResult;
            }
         }
         return overallResult;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Applies soft PK/FK configuration from a JSON file specified in mj.config.cjs (additionalSchemaInfo property).
    * For soft PKs: Sets BOTH IsPrimaryKey=1 AND IsSoftPrimaryKey=1 (IsPrimaryKey is source of truth, IsSoftPrimaryKey protects from schema sync).
    * For soft FKs: Sets RelatedEntityID/RelatedEntityFieldName + IsSoftForeignKey=1 (RelatedEntityID is source of truth, IsSoftForeignKey protects from schema sync).
    * All UPDATE statements are logged to migration files via LogSQLAndExecute() for CI/CD traceability.
    * Covers table entries only. VirtualEntities entries are applied after the view-column sync by
    * {@link applyVirtualEntitySoftKeys}.
    */
   protected async applySoftPKFKConfig(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<boolean> {
      // Check if additionalSchemaInfo is configured (mj.config.cjs or the RSU env override)
      const configPath = ResolveAdditionalSchemaInfoPath();
      const declaredInMetadata = ManageMetadataBase.EntityDeclarations.length > 0;
      if (!configPath && !declaredInMetadata) {
         // No additional schema info configured - this is fine, it's optional
         return true;
      }

      // A configured file that does not exist yet is normal: RSU writes it the first time it adds
      // a table, so a fresh checkout has none. Say where CodeGen looked, so a path that resolves
      // somewhere unexpected is visible (#5858). RSU itself fails the run when CodeGen creates no
      // entity for a table it added, which is what catches a real mismatch. An unreadable file
      // (below) is still a failure.
      if (configPath && !fs.existsSync(configPath)) {
         LogWarning(`         additionalSchemaInfo is configured but no file exists yet at ${configPath}`);
         if (!declaredInMetadata) return true;
      }

      try {
         logStatus(`         Applying soft PK/FK configuration...`);
         const config = ManageMetadataBase.getSoftPKFKConfig();
         if (!config) {
            logError(`         additionalSchemaInfo file could not be parsed: ${configPath}`);
            return false;
         }

         // Config supports two formats:
         //   1. Schema-as-key (template format): { "dbo": [{ "TableName": "Orders", ... }] }
         //   2. Flat tables array (legacy format): { "tables": [{ "SchemaName": "dbo", "TableName": "Orders", ... }] }
         // Both use PascalCase property names.
         const scopedTables = this.extractTablesFromConfig(config).filter(t => this.isSchemaInScope(t.SchemaName, excludeSchemas));
         await this.applySoftKeysToTables(pool, scopedTables, false);
         return true;
      } catch (e) {
         logError(`Error applying soft PK/FK configuration: ${e}`);
         return false;
      }
   }

   /**
    * Applies the PrimaryKey and ForeignKeys of VirtualEntities entries. Runs after the view-column
    * sync, so it sees the fields of entities and view columns created in the same run. On a
    * composite key it also clears IsUnique, which spCreateVirtualEntity set on the first column.
    * @returns success, and the number of UPDATEs written
    */
   protected async applyVirtualEntitySoftKeys(pool: CodeGenConnection, excludeSchemas: string[] = []): Promise<{ success: boolean; writeCount: number }> {
      const config = ManageMetadataBase.GetSoftPKFKConfig();
      const entries = (config ? this.virtualEntityConfigsAsTableConfigs(config) : [])
         .filter(e => this.isSchemaInScope(e.SchemaName, excludeSchemas));
      if (entries.length === 0) {
         return { success: true, writeCount: 0 };
      }
      try {
         logStatus(`   Applying configured keys for ${entries.length} virtual entit${entries.length === 1 ? 'y' : 'ies'}...`);
         return { success: true, writeCount: await this.applySoftKeysToTables(pool, entries, true) };
      } catch (e) {
         logError(`Error applying VirtualEntities soft PK/FK configuration: ${e}`);
         return { success: false, writeCount: 0 };
      }
   }

   /**
    * Applies the VirtualEntities keys, then refreshes metadata and rebuilds relationships when a key
    * changed. Runs on every CodeGen run, right after the view-column sync.
    */
   protected async applyConfiguredVirtualEntityKeys(pool: CodeGenConnection, excludeSchemas: string[], md: Metadata): Promise<boolean> {
      const { success, writeCount } = await this.applyVirtualEntitySoftKeys(pool, excludeSchemas);
      if (!success) {
         logError('   Error applying soft PK/FK configuration for virtual entities');
         return false;
      }
      if (writeCount === 0) {
         return true;
      }
      await md.Refresh();
      logStatus('   Managing virtual-entity relationships...');
      if (!await this.manageEntityRelationships(pool, excludeSchemas, md)) {
         logError('   Error managing virtual-entity relationships');
         return false;
      }
      return true;
   }

   /**
    * Writes the soft keys of each config entry, compare-first: a column that is already set, or that
    * does not exist, gets no UPDATE.
    * @param clearUniqueOnCompositeKey clear IsUnique on the columns of a multi-column key. Only for
    *        virtual entities: no schema sync maintains their IsUnique.
    * @returns the number of UPDATEs written
    */
   protected async applySoftKeysToTables(pool: CodeGenConnection, tables: SoftPKFKTableConfig[], clearUniqueOnCompositeKey: boolean): Promise<number> {
      let totalPKs = 0;
      let totalFKs = 0;

      const conflicts = this.findConflictingSoftForeignKeys(tables);
      for (const c of conflicts) {
         logError(`         Soft FK ${c.SchemaName}.${c.TableName}.${c.FieldName} is declared with ${c.Targets.length} different targets (${c.Targets.join(', ')}). ` +
            `None of them is applied and the field is left as it is; keep one declaration in additionalSchemaInfo.`);
      }
      const skipFields = new Set(conflicts.map(c => this.softFKFieldKey(c.SchemaName, c.TableName, c.FieldName)));

      // Primary keys first, for every table, so the FK pass sees each target's soft PK whatever the
      // order of the tables in the file.
      const resolved: Array<{ table: SoftPKFKTableConfig; entityId: string }> = [];
      for (const table of tables) {
         // Look up entity ID (SELECT query - no need to log to migration file)
         const entityLookupSQL = `SELECT ID FROM ${this.qs(MjCoreSchema(), 'Entity')} WHERE SchemaName = '${EscapeSQLString(table.SchemaName)}' AND BaseTable = '${EscapeSQLString(table.TableName)}'`;
         const entityResult = await this.runQuery(pool, entityLookupSQL);

         if (entityResult.recordset.length === 0) {
            logStatus(`         ⚠️  Entity not found for ${table.SchemaName}.${table.TableName} - skipping`);
            continue;
         }

         const entityId = entityResult.recordset[0].ID;
         const primaryKeys = table.PrimaryKey || [];
         totalPKs += await this.applySoftPrimaryKeys(
            pool,
            table,
            entityId,
            clearUniqueOnCompositeKey && primaryKeys.length > 1,
            clearUniqueOnCompositeKey,
         );
         totalPKs += await this.retractUndeclaredSoftPrimaryKeys(pool, table, entityId, clearUniqueOnCompositeKey);
         resolved.push({ table, entityId });
      }

      for (const { table, entityId } of resolved) {
         totalFKs += await this.applySoftForeignKeys(pool, table, entityId, skipFields);
      }

      logStatus(`         Applied ${totalPKs} soft PK(s) and ${totalFKs} soft FK(s) from configuration`);
      return totalPKs + totalFKs;
   }

   /**
    * Finds fields declared as a soft FK to more than one target. Each declaration is applied as its
    * own UPDATE, so without this check the last one in the file would win silently.
    * Names compare case-insensitively: on SQL Server `ID` and `id` are the same column; on
    * PostgreSQL one of the two does not exist, which the target check reports.
    */
   protected findConflictingSoftForeignKeys(tables: SoftPKFKTableConfig[]): SoftFKConflict[] {
      const byField = new Map<string, SoftFKConflict>();
      for (const table of tables) {
         for (const fk of table.ForeignKeys || []) {
            const fieldKey = this.softFKFieldKey(table.SchemaName, table.TableName, fk.FieldName);
            const target = `${fk.SchemaName || table.SchemaName}.${fk.RelatedTable}.${fk.RelatedField}`;
            let entry = byField.get(fieldKey);
            if (!entry) {
               entry = { SchemaName: table.SchemaName, TableName: table.TableName, FieldName: fk.FieldName, Targets: [] };
               byField.set(fieldKey, entry);
            }
            if (!entry.Targets.some(t => t.toLowerCase() === target.toLowerCase())) {
               entry.Targets.push(target);
            }
         }
      }
      return [...byField.values()].filter(e => e.Targets.length > 1);
   }

   private softFKFieldKey(schemaName: string, tableName: string, fieldName: string): string {
      return `${schemaName}.${tableName}.${fieldName}`.toLowerCase();
   }

   /**
    * Checks a soft FK's target column against the related entity's fields. Matches case-sensitively
    * on PostgreSQL and case-insensitively on SQL Server. A column of a composite PK is not unique
    * alone unless it is a two-column key paired with `__mj_integration_InstanceCode` and the
    * referencing table also carries `__mj_integration_InstanceCode` (base-view joins scope on both).
    */
   protected checkSoftFKTarget(
      relatedFields: SoftFKTargetField[],
      relatedField: string,
      caseSensitive: boolean,
      sourceHasInstanceCode: boolean = false
   ): SoftFKTargetCheck {
      if (!Array.isArray(relatedFields)) {
         return { ResolvedName: null, IsUnique: false };
      }
      const target = relatedFields.find(f => caseSensitive ? f.Name === relatedField : f.Name.toLowerCase() === relatedField.toLowerCase());
      if (!target) {
         return { ResolvedName: null, IsUnique: false };
      }
      const pkFields = relatedFields.filter(f => f.IsPrimaryKey);
      const pkCount = pkFields.length;
      if (target.IsPrimaryKey && pkCount > 1) {
         const isInstanceScopedPair =
            sourceHasInstanceCode &&
            pkCount === 2 &&
            target.Name.toLowerCase() !== '__mj_integration_instancecode' &&
            pkFields.some(f => f.Name.toLowerCase() === '__mj_integration_instancecode');
         if (isInstanceScopedPair) {
            return { ResolvedName: target.Name, IsUnique: true };
         }
         return { ResolvedName: target.Name, IsUnique: false, NotUniqueReason: `it is one column of a ${pkCount}-column primary key` };
      }
      if (target.IsPrimaryKey) {
         return { ResolvedName: target.Name, IsUnique: true };
      }
      if (target.IsUnique) {
         return { ResolvedName: target.Name, IsUnique: true, UniqueByFlagOnly: true };
      }
      return { ResolvedName: target.Name, IsUnique: false, NotUniqueReason: 'it is neither a primary key nor unique' };
   }

   /**
    * Confirms a target that only `IsUnique` vouches for against the database's unique indexes.
    * Schema sync sets `IsUnique` on every column of a composite unique constraint, so the flag
    * alone cannot say whether a join on the column returns one row. A failed or unsupported
    * lookup keeps the flag's answer.
    */
   protected async confirmSoftFKTargetUnique(pool: CodeGenConnection, schemaName: string, tableName: string, target: SoftFKTargetCheck): Promise<SoftFKTargetCheck> {
      if (!target.UniqueByFlagOnly || target.ResolvedName === null) {
         return target;
      }
      const sql = this.uniqueIndexMembershipSQL(schemaName, tableName, target.ResolvedName);
      if (!sql) {
         return target;
      }
      try {
         const res = await this.runQuery(pool, sql);
         const rows = res.recordset.map(r => ({ KeyColumnCount: Number(r.KeyColumnCount), IsIncludedColumn: this.isFlagSet(r.IsIncludedColumn) }));
         return this.uniquenessFromIndexes(target, rows);
      } catch (e) {
         LogWarning(`         ⚠️  Could not read the unique indexes of ${schemaName}.${tableName}.${target.ResolvedName}; trusting IsUnique: ${e}`);
         return target;
      }
   }

   /** The platform's unique-index lookup for a column, or null when it has none. */
   protected uniqueIndexMembershipSQL(schemaName: string, tableName: string, columnName: string): string | null {
      return this.dbProvider.GetUniqueIndexMembershipSQL(schemaName, tableName, columnName);
   }

   /**
    * Decides uniqueness from the unique indexes a column belongs to. A single-key-column index makes
    * it unique. Otherwise a composite unique index, or being only an INCLUDE column, means it is not.
    * No rows (a view, or IsUnique set by configuration) keeps the target as it is.
    */
   protected uniquenessFromIndexes(target: SoftFKTargetCheck, indexes: SoftFKUniqueIndexMembership[]): SoftFKTargetCheck {
      const keyIndexes = indexes.filter(ix => !ix.IsIncludedColumn);
      if (indexes.length === 0 || keyIndexes.some(ix => ix.KeyColumnCount === 1)) {
         return target;
      }
      const reason = keyIndexes.length > 0
         ? `it is one column of a ${Math.min(...keyIndexes.map(ix => ix.KeyColumnCount))}-column unique constraint`
         : 'it is only an INCLUDE column of a unique index';
      return { ResolvedName: target.ResolvedName, IsUnique: false, NotUniqueReason: reason };
   }

   /**
    * Centralized target flag contract for soft primary key assignment (both config-driven and
    * LLM-identified virtual PKs). Virtual entities manage `IsUnique` (`true` ONLY for single-column
    * keys, `false` for composite key components) and enforce `AllowsNull = false`; physical tables
    * preserve physical `AllowsNull` and `IsUnique` to avoid fighting physical schema sync.
    */
   protected resolveSoftPrimaryKeyTargetFlags(
      keyColumnCount: number,
      isVirtualEntity: boolean,
      clearUnique: boolean = false,
   ): {
      IsPrimaryKey: boolean;
      IsSoftPrimaryKey: boolean;
      ManageUnique: boolean;
      WantUnique: boolean;
      ForceNotNull: boolean;
   } {
      return {
         IsPrimaryKey: true,
         IsSoftPrimaryKey: true,
         ManageUnique: isVirtualEntity || clearUnique,
         WantUnique: !clearUnique && keyColumnCount === 1,
         ForceNotNull: isVirtualEntity,
      };
   }

   /**
    * Reads catalog-derived column nullability for a view (lowercase column name -> `AllowsNull`).
    * Returns an empty map if catalog introspection fails or returns no rows, letting callers fall
    * back to nullable (`true`) when retracting a PK-forced virtual column constraint.
    */
   protected async loadViewColumnNullabilityMap(
      pool: CodeGenConnection,
      schemaName: string,
      viewName: string,
   ): Promise<Map<string, boolean>> {
      const map = new Map<string, boolean>();
      try {
         const sql = this.dbProvider.getViewColumnsSQL(schemaName, viewName);
         const res = await this.runQuery(pool, sql);
         for (const row of (res.recordset ?? []) as Array<{ FieldName?: unknown; AllowsNull?: unknown }>) {
            const name = typeof row.FieldName === 'string' ? row.FieldName.trim().toLowerCase() : '';
            if (name) {
               map.set(name, this.isFlagSet(row.AllowsNull));
            }
         }
      } catch {
         // Stub/offline connections or missing views fall back to nullable default on retraction.
      }
      return map;
   }

   /**
    * Builds the UPDATE statement that retracts a virtual entity's soft or default primary key,
    * clearing `IsPrimaryKey` and `IsUnique` and restoring its catalog-derived `AllowsNull` so
    * moving a virtual PK from column A to column B never strands stale `AllowsNull=false` / `IsUnique=true`.
    */
   protected buildRetractVirtualPrimaryKeySQL(
      schema: string,
      entityId: string,
      fieldName: string,
      catalogAllowsNull: boolean,
      requireSoftFlag: boolean,
   ): string {
      const escapedName = EscapeSQLString(fieldName);
      const softGuard = requireSoftFlag
         ? `AND ${this.qi('IsSoftPrimaryKey')} = ${this.boolLit(true)}`
         : `AND ${this.qi('IsPrimaryKey')} = ${this.boolLit(true)} AND ${this.qi('IsSoftPrimaryKey')} = ${this.boolLit(false)}`;
      const clearSoftFlag = requireSoftFlag ? `,\n                           ${this.qi('IsSoftPrimaryKey')} = ${this.boolLit(false)}` : '';
      return `UPDATE ${this.qs(schema, 'EntityField')}
                       SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()},
                           ${this.qi('IsPrimaryKey')} = ${this.boolLit(false)}${clearSoftFlag},
                           ${this.qi('IsUnique')} = ${this.boolLit(false)},
                           ${this.qi('AllowsNull')} = ${this.boolLit(catalogAllowsNull)}
                       WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '${escapedName}' ${softGuard}`;
   }

   /**
    * Sets IsPrimaryKey = 1 AND IsSoftPrimaryKey = 1 on each configured key column.
    * IsPrimaryKey is the source of truth, IsSoftPrimaryKey protects it from schema sync.
    * @returns the number of UPDATEs written
    */
   protected async applySoftPrimaryKeys(
      pool: CodeGenConnection,
      table: SoftPKFKTableConfig,
      entityId: string,
      clearUnique: boolean,
      forceNotNull: boolean = false,
   ): Promise<number> {
      const schema = MjCoreSchema();
      let written = 0;
      const primaryKeys = table.PrimaryKey || [];
      const targetFlags = this.resolveSoftPrimaryKeyTargetFlags(primaryKeys.length, forceNotNull, clearUnique);

      for (const pk of primaryKeys) {
         const fieldName = EscapeSQLString(pk.FieldName);
         const checkSQL = `SELECT ${this.qi('IsPrimaryKey')}, ${this.qi('IsSoftPrimaryKey')}, ${this.qi('IsUnique')}, ${this.qi('AllowsNull')}
                           FROM ${this.qs(schema, 'EntityField')}
                           WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '${fieldName}'`;
         const checkRes = await this.runQuery(pool, checkSQL);
         if (checkRes.recordset.length === 0) {
            logStatus(`         ⚠️  Field ${table.TableName}.${pk.FieldName} not found - skipping soft PK`);
            continue;
         }
         const row = checkRes.recordset[0];
         // M13: Only force AllowsNull=false for virtual entity views (whose PG view attributes always
         // report attnotnull=false and are not overwritten by physical schema sync). For physical
         // tables, keep the physical column's nullability authoritative so PG schema sync does not
         // flip AllowsNull back and forth on every CodeGen run; warn when a nullable physical column
         // is declared as a soft PK.
         const needsNotNullFix = targetFlags.ForceNotNull && this.isFlagSet(row.AllowsNull);
         if (!targetFlags.ForceNotNull && this.isFlagSet(row.AllowsNull)) {
            LogWarning(`         ⚠️  Soft PK ${table.SchemaName}.${table.TableName}.${pk.FieldName} is nullable in the physical table; preserving physical AllowsNull=true to prevent recurring schema-sync churn.`);
         }
         const pkNotSet = !this.isFlagSet(row.IsPrimaryKey) || !this.isFlagSet(row.IsSoftPrimaryKey);
         const uniqueMismatch = targetFlags.ManageUnique && (this.isFlagSet(row.IsUnique) !== targetFlags.WantUnique);
         if (!pkNotSet && !needsNotNullFix && !uniqueMismatch) {
            continue; // Already correctly set, skip write
         }

         const allowsNullSQL = (targetFlags.ForceNotNull && (needsNotNullFix || pkNotSet)) ? `,
                           ${this.qi('AllowsNull')} = ${this.boolLit(false)}` : '';
         const uniqueSQL = targetFlags.ManageUnique ? `,
                           ${this.qi('IsUnique')} = ${this.boolLit(targetFlags.WantUnique)}` : '';
         const sSQL = `UPDATE ${this.qs(schema, 'EntityField')}
                       SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()},
                           ${this.qi('IsPrimaryKey')} = ${this.boolLit(targetFlags.IsPrimaryKey)},
                           ${this.qi('IsSoftPrimaryKey')} = ${this.boolLit(targetFlags.IsSoftPrimaryKey)}${allowsNullSQL}${uniqueSQL}
                       WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '${fieldName}'`;
         const result = await this.logSQLAndExecute(pool, sSQL, `Set soft PK for ${table.SchemaName}.${table.TableName}.${pk.FieldName}`);

         if (result !== null) {
            logStatus(`         ✓ Set IsPrimaryKey=1, IsSoftPrimaryKey=1 for ${table.TableName}.${pk.FieldName}`);
            written++;
         }
      }
      return written;
   }

   /**
    * Clears the soft primary key from columns the table's entry no longer lists (#2568). Without it a
    * wrong soft PK (say a composite key that should have been one column) stays on the entity after
    * the file is corrected, and only hand-written SQL could remove it.
    *
    * Only rows CodeGen marked (`IsSoftPrimaryKey = 1`) are touched, and only for a table whose entry
    * still declares a PrimaryKey that resolved to at least one column: the entity always keeps a key.
    * An entry with no PrimaryKey, or a table missing from the file, is left alone, so a truncated or
    * partial file cannot strip keys. For virtual entities, also clears PK-forced `IsUnique` and
    * restores catalog-derived `AllowsNull` so stale flags are not preserved by PostgreSQL view sync.
    * For physical tables, clearing `IsSoftPrimaryKey` hands `IsPrimaryKey`/`IsUnique`/`AllowsNull`
    * back to schema sync, which re-derives them from the table on the next field sync.
    * @returns the number of UPDATEs written
    */
   protected async retractUndeclaredSoftPrimaryKeys(
      pool: CodeGenConnection,
      table: SoftPKFKTableConfig,
      entityId: string,
      isVirtualEntity: boolean = false,
   ): Promise<number> {
      const declared = (table.PrimaryKey || []).map(pk => pk.FieldName);
      if (declared.length === 0) {
         return 0;
      }
      const schema = MjCoreSchema();
      const fieldsSQL = isVirtualEntity
         ? `SELECT ${this.qi('Name')}, ${this.qi('IsPrimaryKey')}, ${this.qi('IsSoftPrimaryKey')} FROM ${this.qs(schema, 'EntityField')}
                       WHERE ${this.qi('EntityID')} = '${entityId}'`
         : `SELECT ${this.qi('Name')}, ${this.qi('IsSoftPrimaryKey')} FROM ${this.qs(schema, 'EntityField')}
                       WHERE ${this.qi('EntityID')} = '${entityId}'`;
      const fieldsRes = await this.runQuery(pool, fieldsSQL);
      const softNames = fieldsRes.recordset.filter(r => this.isFlagSet(r.IsSoftPrimaryKey)).map(r => String(r.Name));
      const toRetract = ManageMetadataBase.SoftPrimaryKeysToRetract(declared, softNames);
      const declaredLower = new Set(declared.map(n => n.trim().toLowerCase()));
      const hasConfirmedSoftPk = softNames.some(n => declaredLower.has(n.trim().toLowerCase()));
      // On virtual entities, a column-0 fallback PK (IsPrimaryKey=true, IsSoftPrimaryKey=false) must
      // also be retracted once the declared soft PK is confirmed in place, restoring its nullability.
      const defaultPksToRetract = (isVirtualEntity && hasConfirmedSoftPk)
         ? fieldsRes.recordset
              .filter(r => this.isFlagSet(r.IsPrimaryKey) && !this.isFlagSet(r.IsSoftPrimaryKey) && !declaredLower.has(String(r.Name ?? '').trim().toLowerCase()))
              .map(r => String(r.Name))
         : [];
      if (toRetract.length === 0 && defaultPksToRetract.length === 0) {
         return 0;
      }

      const viewNullability = isVirtualEntity
         ? await this.loadViewColumnNullabilityMap(pool, table.SchemaName, table.TableName)
         : new Map<string, boolean>();

      let written = 0;
      for (const name of toRetract) {
         const fieldName = EscapeSQLString(name);
         const sSQL = isVirtualEntity
            ? this.buildRetractVirtualPrimaryKeySQL(schema, entityId, name, viewNullability.get(name.trim().toLowerCase()) ?? true, true)
            : `UPDATE ${this.qs(schema, 'EntityField')}
                       SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()},
                           ${this.qi('IsPrimaryKey')} = ${this.boolLit(false)},
                           ${this.qi('IsSoftPrimaryKey')} = ${this.boolLit(false)}
                       WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '${fieldName}' AND ${this.qi('IsSoftPrimaryKey')} = ${this.boolLit(true)}`;
         const result = await this.logSQLAndExecute(pool, sSQL, `Clear soft PK no longer declared for ${table.SchemaName}.${table.TableName}.${name}`);
         if (result !== null) {
            LogWarning(`         Cleared soft primary key on ${table.SchemaName}.${table.TableName}.${name}: additionalSchemaInfo no longer lists it`);
            written++;
         }
      }
      for (const name of defaultPksToRetract) {
         const sSQL = this.buildRetractVirtualPrimaryKeySQL(schema, entityId, name, viewNullability.get(name.trim().toLowerCase()) ?? true, false);
         const result = await this.logSQLAndExecute(pool, sSQL, `Clear default fallback PK replaced by declared soft PK for ${table.SchemaName}.${table.TableName}.${name}`);
         if (result !== null) {
            written++;
         }
      }
      return written;
   }

   /**
    * The soft-PK columns to clear: those marked soft PK that the entry does not declare. Returns none
    * when no declared column is currently a soft PK, so a key is never removed without its
    * replacement in place. Names compare case-insensitively, which errs towards keeping.
    */
   public static SoftPrimaryKeysToRetract(declaredFieldNames: string[], softPrimaryKeyFieldNames: string[]): string[] {
      const declared = new Set(declaredFieldNames.map(n => n.trim().toLowerCase()));
      const isDeclared = (n: string) => declared.has(n.trim().toLowerCase());
      if (!softPrimaryKeyFieldNames.some(isDeclared)) {
         return [];
      }
      return softPrimaryKeyFieldNames.filter(n => !isDeclared(n));
   }

   /**
    * Sets RelatedEntityID, RelatedEntityFieldName and IsSoftForeignKey = 1 on each configured foreign
    * key column. RelatedEntityID is the source of truth, IsSoftForeignKey protects it from schema sync.
    * A field in `skipFields` (declared with conflicting targets) and a target column the related
    * entity does not have are skipped; a target that is not unique on its own is applied with a warning.
    * @returns the number of UPDATEs written
    */
   protected async applySoftForeignKeys(pool: CodeGenConnection, table: SoftPKFKTableConfig, entityId: string, skipFields: ReadonlySet<string> = new Set()): Promise<number> {
      const schema = MjCoreSchema();
      let written = 0;
      const foreignKeys = table.ForeignKeys || [];
      let sourceHasInstanceCode = false;
      if (foreignKeys.length > 0) {
         const instanceColSQL = `SELECT ${this.qi('Name')}, ${this.qi('IsVirtual')}
                                 FROM ${this.qs(schema, 'EntityField')}
                                 WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '__mj_integration_InstanceCode'`;
         const instanceColRes = await this.runQuery(pool, instanceColSQL);
         sourceHasInstanceCode = instanceColRes.recordset.some(r => !this.isFlagSet(r.IsVirtual));
      }

      for (const fk of foreignKeys) {
         if (skipFields.has(this.softFKFieldKey(table.SchemaName, table.TableName, fk.FieldName))) {
            continue; // conflicting declarations, reported once by applySoftKeysToTables
         }
         const fkSchema = fk.SchemaName || table.SchemaName;
         // Look up related entity ID (SELECT query - no need to log to migration file)
         const relatedLookupSQL = `SELECT ID FROM ${this.qs(schema, 'Entity')} WHERE SchemaName = '${EscapeSQLString(fkSchema)}' AND BaseTable = '${EscapeSQLString(fk.RelatedTable)}'`;
         const relatedEntityResult = await this.runQuery(pool, relatedLookupSQL);

         if (relatedEntityResult.recordset.length === 0) {
            logStatus(`         ⚠️  Related entity not found for ${fkSchema}.${fk.RelatedTable} - skipping FK ${fk.FieldName}`);
            continue;
         }

         const relatedEntityId = relatedEntityResult.recordset[0].ID;
         const fieldName = EscapeSQLString(fk.FieldName);

         // The target column must exist on the related entity, and should be unique on its own:
         // a label join on a non-unique column multiplies the rows of the generated base view.
         const targetFieldsSQL = `SELECT ${this.qi('Name')}, ${this.qi('IsPrimaryKey')}, ${this.qi('IsUnique')}
                                  FROM ${this.qs(schema, 'EntityField')}
                                  WHERE ${this.qi('EntityID')} = '${relatedEntityId}'`;
         const targetFieldsRes = await this.runQuery(pool, targetFieldsSQL);
         const flagCheck = this.checkSoftFKTarget(
            targetFieldsRes.recordset.map(r => ({ Name: String(r.Name), IsPrimaryKey: this.isFlagSet(r.IsPrimaryKey), IsUnique: this.isFlagSet(r.IsUnique) })),
            fk.RelatedField,
            DbPlatform() === 'postgresql',
            sourceHasInstanceCode
         );
         const target = await this.confirmSoftFKTargetUnique(pool, fkSchema, fk.RelatedTable, flagCheck);
         if (target.ResolvedName === null) {
            LogWarning(`         ⚠️  Soft FK ${table.SchemaName}.${table.TableName}.${fk.FieldName} targets ${fkSchema}.${fk.RelatedTable}.${fk.RelatedField}, which has no such column - skipping`);
            continue;
         }
         if (!target.IsUnique) {
            LogWarning(`         ⚠️  Soft FK ${table.SchemaName}.${table.TableName}.${fk.FieldName} targets ${fkSchema}.${fk.RelatedTable}.${target.ResolvedName}, but ${target.NotUniqueReason}; a join on it can return more than one row`);
         }
         const relatedField = target.ResolvedName;

         const checkSQL = `SELECT ${this.qi('RelatedEntityID')}, ${this.qi('RelatedEntityFieldName')}, ${this.qi('IsSoftForeignKey')}, ${this.qi('AutoUpdateRelatedEntityInfo')}
                           FROM ${this.qs(schema, 'EntityField')}
                           WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '${fieldName}'`;
         const checkRes = await this.runQuery(pool, checkSQL);
         if (checkRes.recordset.length === 0) {
            logStatus(`         ⚠️  Field ${table.TableName}.${fk.FieldName} not found - skipping soft FK`);
            continue;
         }
         const row = checkRes.recordset[0];
         const curRelId = String(row.RelatedEntityID ?? '').trim().toLowerCase();
         const curRelField = String(row.RelatedEntityFieldName ?? '').trim().toLowerCase();
         if (
            curRelId === String(relatedEntityId).trim().toLowerCase() &&
            curRelField === relatedField.trim().toLowerCase() &&
            this.isFlagSet(row.IsSoftForeignKey) &&
            !this.isFlagSet(row.AutoUpdateRelatedEntityInfo)
         ) {
            continue; // Already correctly set, skip write
         }

         const sSQL = `UPDATE ${this.qs(schema, 'EntityField')}
                       SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()},
                           ${this.qi('RelatedEntityID')} = '${relatedEntityId}',
                           ${this.qi('RelatedEntityFieldName')} = '${EscapeSQLString(relatedField)}',
                           ${this.qi('IsSoftForeignKey')} = ${this.boolLit(true)},
                           ${this.qi('AutoUpdateRelatedEntityInfo')} = ${this.boolLit(false)}
                       WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = '${fieldName}'`;
         const result = await this.logSQLAndExecute(pool, sSQL, `Set soft FK for ${table.SchemaName}.${table.TableName}.${fk.FieldName} → ${fk.RelatedTable}.${relatedField}`);

         if (result !== null) {
            logStatus(`         ✓ Set soft FK for ${table.TableName}.${fk.FieldName} → ${fk.RelatedTable}.${relatedField}`);
            written++;
         }
      }
      return written;
   }

   /** True for a bit column value as the SQL Server and PostgreSQL drivers return it. */
   private isFlagSet(value: unknown): boolean {
      return value === true || value === 1 || value === '1';
   }

   /**
    * Applies soft value-list configuration from Fields[] entries in additionalSchemaInfo.json.
    * Runs AFTER manageEntityFieldValuesAndValidatorFunctions() so CHECK-constraint-derived
    * values are already in the database. A field whose list a CHECK constraint owns is skipped, as
    * is a field holding a different list that was not written from the file. Rows written here are
    * stamped `Source = 'Config'`, which is what lets a later run retract them (#4535).
    * The configuration covers every schema; only entities in scope are written.
    */
   protected async applyValueListConfig(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return true;

      const fieldLists = this.extractFieldValueLists(config);
      if (fieldLists.size === 0) return true;

      try {
         // Load all existing EntityFieldValue rows for dedup checking
         const efvSQL = `SELECT * FROM ${this.qs(MjCoreSchema(), 'EntityFieldValue')} ORDER BY EntityFieldID, Sequence, Value, ID`;
         const allEFVResult = await this.runQuery(pool, efvSQL);
         const allEntityFieldValues = allEFVResult.recordset;

         let totalApplied = 0;
         let totalSkipped = 0;

         for (const [schemaTable, fields] of fieldLists) {
            const [schemaName, tableName] = schemaTable.split('.');
            if (!this.isSchemaInScope(schemaName, excludeSchemas)) continue;
            const result = await this.applyValueListsForTable(
               pool, schemaName, tableName, fields, allEntityFieldValues
            );
            totalApplied += result.applied;
            totalSkipped += result.skipped;
         }

         if (totalApplied > 0 || totalSkipped > 0) {
            logStatus(`         Applied ${totalApplied} soft value-list(s), skipped ${totalSkipped} (owned by a CHECK constraint or entered by hand, or field not found)`);
         }
         return true;
      } catch (e) {
         logError(`Error applying value-list configuration: ${e}`);
         return false;
      }
   }

   /**
    * Applies value-list fields for a single table, skipping fields whose list the file does not own
    * (see {@link applyValueListForField}).
    */
   private async applyValueListsForTable(
      pool: CodeGenConnection,
      schemaName: string,
      tableName: string,
      fields: SoftFieldValueListConfig[],
      allEntityFieldValues: ExistingEntityFieldValueRow[]
   ): Promise<{ applied: number; skipped: number }> {
      const schema = MjCoreSchema();
      let applied = 0;
      let skipped = 0;

      // Look up entity ID
      const entityLookupSQL = `SELECT ID, ${this.qi('Name')} FROM ${this.qs(schema, 'Entity')} WHERE SchemaName = '${schemaName}' AND BaseTable = '${tableName}'`;
      const entityResult = await this.runQuery(pool, entityLookupSQL);
      if (entityResult.recordset.length === 0) {
         logStatus(`         ⚠️  Entity not found for ${schemaName}.${tableName} — skipping soft value-lists`);
         return { applied, skipped };
      }
      const entityId = entityResult.recordset[0].ID;
      const entityName: string = entityResult.recordset[0].Name;

      for (const fieldCfg of fields) {
         const fieldResult = await this.applyValueListForField(
            pool, schema, entityId, entityName, schemaName, tableName, fieldCfg, allEntityFieldValues
         );
         if (fieldResult === 'applied') applied++;
         else skipped++;
      }

      return { applied, skipped };
   }

   /**
    * Applies value-list config for a single field. Returns 'applied' or 'skipped'.
    */
   private async applyValueListForField(
      pool: CodeGenConnection,
      schema: string,
      entityId: string,
      entityName: string,
      schemaName: string,
      tableName: string,
      fieldCfg: SoftFieldValueListConfig,
      allEntityFieldValues: ExistingEntityFieldValueRow[]
   ): Promise<'applied' | 'skipped'> {
      // Look up EntityField ID
      const efSQL = `SELECT ID, ValueListType FROM ${this.qs(schema, 'EntityField')} WHERE EntityID = '${entityId}' AND Name = '${fieldCfg.FieldName}'`;
      const efResult = await this.runQuery(pool, efSQL);
      if (efResult.recordset.length === 0) {
         logStatus(`         ⚠️  Field ${fieldCfg.FieldName} not found on ${schemaName}.${tableName} — skipping`);
         return 'skipped';
      }

      const efRecord = efResult.recordset[0];
      const entityFieldID = efRecord.ID;

      // A CHECK constraint is authoritative, and a list someone entered by hand is theirs: the file
      // writes the list only when it is empty, already the file's, or holds exactly the declared values.
      const existing = allEntityFieldValues.filter(efv => String(efv.EntityFieldID) === String(entityFieldID));
      const currentValueListType = (efRecord.ValueListType || '').trim().toLowerCase();
      const sortedValues = [...fieldCfg.PossibleValues].sort();
      const action = DecideConfigValueListAction(existing, sortedValues);
      if (action === 'SkipCheck') {
         return 'skipped';
      }
      if (action === 'SkipManual') {
         logStatus(`         ⚠️  ${schemaName}.${tableName}.${fieldCfg.FieldName} has a value list that was not written from additionalSchemaInfo and differs from it — leaving it as it is`);
         return 'skipped';
      }

      // Apply: sync values (stamping them as Config) and set ValueListType. syncEntityFieldValues
      // matches rows on the field ID exactly as the list was loaded, so pass that value through.
      const loadedFieldID = existing.length > 0 ? existing[0].EntityFieldID : entityFieldID;
      let listChanged = await this.syncEntityFieldValues(pool, loadedFieldID, sortedValues, allEntityFieldValues, 'Config');

      // Update ValueListType
      const newType = fieldCfg.ValueListType;
      if (currentValueListType !== newType.toLowerCase()) {
         const updateSQL = `UPDATE ${this.qs(schema, 'EntityField')} SET ValueListType='${newType}' WHERE ID='${entityFieldID}'`;
         await this.logSQLAndExecute(pool, updateSQL, `Set soft ValueListType='${newType}' for ${schemaName}.${tableName}.${fieldCfg.FieldName}`);
         listChanged = true;
      }
      if (listChanged) {
         // the generated union / Zod enum for this field changed, so its schema must be re-emitted
         ManageMetadataBase.AddNewEntitiesToModifiedList([entityName]);
      }

      logStatus(`         ✓ Applied soft value-list for ${tableName}.${fieldCfg.FieldName} (${sortedValues.length} values, type=${newType})`);
      return 'applied';
   }

   /**
    * Warns about every in-scope field whose ValueListType is 'List' but which has no EntityFieldValue
    * rows (#3986). That combination permits no value at all, so it is always broken metadata; the
    * runtime permits everything for such a field and logs an error, which is late and easy to miss.
    *
    * A warning, not a correction: setting ValueListType to 'None' would discard the intent that the
    * field is constrained. Never fails the run; a failed query is logged and ignored.
    * @returns the fields found, as `Entity.Field`
    */
   protected async warnOnEmptyValueLists(pool: CodeGenConnection, excludeSchemas: string[]): Promise<string[]> {
      const schema = MjCoreSchema();
      const scopeClause = this.buildExcludeSchemasPredicate(`e.${this.qi('SchemaName')}`, excludeSchemas);
      const sql = `SELECT e.${this.qi('Name')} AS ${this.qi('EntityName')}, ef.${this.qi('Name')} AS ${this.qi('FieldName')}
                   FROM ${this.qs(schema, 'EntityField')} ef
                   INNER JOIN ${this.qs(schema, 'Entity')} e ON e.${this.qi('ID')} = ef.${this.qi('EntityID')}
                   WHERE ef.${this.qi('ValueListType')} = 'List'${scopeClause}
                     AND NOT EXISTS (SELECT 1 FROM ${this.qs(schema, 'EntityFieldValue')} v WHERE v.${this.qi('EntityFieldID')} = ef.${this.qi('ID')})
                   ORDER BY e.${this.qi('Name')}, ef.${this.qi('Name')}`;
      try {
         const result = await this.runQuery(pool, sql);
         const found = result.recordset.map(r => `${r.EntityName}.${r.FieldName}`);
         for (const name of found) {
            LogWarning(`         ${name} has ValueListType='List' but no values, so no value is permitted. ` +
               `Re-derive the list (CHECK constraint or additionalSchemaInfo Fields[]), or set ValueListType='None' if the field is not meant to be constrained.`);
         }
         return found;
      } catch (e) {
         logError(`Error checking for empty value lists: ${e}`);
         return [];
      }
   }

   /**
    * This method ensures that the __mj_CreatedAt and __mj_UpdatedAt fields exist in each entity that has TrackRecordChanges set to true. If the fields do not exist, they are created.
    * If the fields exist but have incorrect default values, the default values are updated. The default value that is to be used for these special fields is GETUTCDATE() which is the
    * UTC date and time. This method is called as part of the manageEntityFields method and is not intended to be called directly.
    * @param pool
    */
   protected async ensureCreatedAtUpdatedAtFieldsExist(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         // Only exclude external entities where the ExternalDataSourceID column exists (SQL Server today).
         // On PostgreSQL the column is absent, so referencing it here would throw and fail CodeGen; external
         // entities cannot exist there anyway, so the predicate is simply omitted.
         const externalEntityClause = (await this.entityHasExternalDataSourceColumn(pool))
            ? 'ExternalDataSourceID IS NULL AND -- external entities have no physical base table to add __mj_ system columns to (data is remote)'
            : '';
         const sqlEntities = `SELECT
                                 *
                              FROM
                                 ${this.qs(MjCoreSchema(), 'vwEntities')}
                              WHERE
                                 VirtualEntity = ${this.boolLit(false)} AND
                                 ${externalEntityClause}
                                 TrackRecordChanges = ${this.boolLit(true)}${this.buildExcludeSchemasPredicate(this.qi('SchemaName'), excludeSchemas)}`;
         const entitiesResult = await this.runQuery(pool, sqlEntities);
      const entities = entitiesResult.recordset;
         let overallResult = true;
         if (entities.length > 0) {
            // we have 1+ entities that need the special fields, so loop through them and ensure the fields exist
            // validate that each entity has two specific fields, the first one is __mj_CreatedAt and the second one is __mj_UpdatedAt
            // both are DATETIME fields, NOT NULL and both are fields that have a DEFAULT value of GETUTCDATE().
            const sqlCreatedUpdated = `SELECT
                                          TABLE_SCHEMA AS "TABLE_SCHEMA", TABLE_NAME AS "TABLE_NAME",
                                          COLUMN_NAME AS "COLUMN_NAME", DATA_TYPE AS "DATA_TYPE",
                                          IS_NULLABLE AS "IS_NULLABLE", COLUMN_DEFAULT AS "COLUMN_DEFAULT"
                                       FROM INFORMATION_SCHEMA.COLUMNS
                                       WHERE
                                          (${entities.map((e: { SchemaName: any; BaseTable: any; }) => `(TABLE_SCHEMA='${e.SchemaName}' AND TABLE_NAME='${e.BaseTable}')`).join(' OR ')})
                                       AND COLUMN_NAME IN ('${EntityInfo.CreatedAtFieldName}','${EntityInfo.UpdatedAtFieldName}')`
            const resultResult = await this.runQuery(pool, sqlCreatedUpdated);
      const result = resultResult.recordset;
            for (const e of entities) {
               // result has both created at and updated at fields, so filter on the result for each and do what we need to based on that
               const eResult = result.filter((r: { TABLE_NAME: any; TABLE_SCHEMA: any; }) => r.TABLE_NAME === e.BaseTable && r.TABLE_SCHEMA === e.SchemaName); // get just the fields for this entity
               const createdAt = eResult.find((r: { COLUMN_NAME: string; }) => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.CreatedAtFieldName.trim().toLowerCase());
               const updatedAt = eResult.find((r: { COLUMN_NAME: string; }) => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.UpdatedAtFieldName.trim().toLowerCase());

               // now, if we have the fields, we need to check the default value and update if necessary
               const fieldResult = await this.ensureSpecialDateFieldExistsAndHasCorrectDefaultValue(pool, e, EntityInfo.CreatedAtFieldName, createdAt, false) &&
                                   await this.ensureSpecialDateFieldExistsAndHasCorrectDefaultValue(pool, e, EntityInfo.UpdatedAtFieldName, updatedAt, false);

               overallResult = overallResult && fieldResult;
            }
         }
         return overallResult;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Core entities permanently excluded from CodeGen-managed user-audit columns.
    */
   public static readonly EXCLUDED_USER_AUDIT_ENTITIES = EXCLUDED_USER_AUDIT_ENTITIES;

   /**
    * Filters in-scope entity rows to the subset that should receive CodeGen-managed
    * `__mj_CreatedByUserID` / `__mj_UpdatedByUserID` columns, enforcing:
    * - `EXCLUDED_USER_AUDIT_ENTITIES` (`MJ: Record Changes`),
    * - `excludeTables` config patterns, and
    * - tri-state `Entity.Configuration.TrackUserAuditColumns` -> global `trackUserAuditColumns`.
    */
   public static FilterEntitiesForUserAuditColumns<
      T extends { Name: string; SchemaName: string; BaseTable: string; Configuration?: string | null }
   >(
      entities: ReadonlyArray<T>,
      globalDefault: boolean,
      excludeTables?: ReadonlyArray<string | ExcludeTableEntry>
   ): T[] {
      return entities.filter(e => {
         if (IsExcludedFromUserAuditColumns(e.Name)) {
            return false;
         }
         if (IsTableExcludedByConfig(e.SchemaName, e.BaseTable, excludeTables)) {
            return false;
         }
         return ResolveTrackUserAuditColumns(e.Configuration, globalDefault);
      });
   }

   /**
    * Resolves effective nullability (`true` = `NULL`, `false` = `NOT NULL`) for an entity's
    * user-audit columns while protecting the MJ core schema (`coreSchema`, e.g. `__mj`) from a
    * global `userAuditColumnsNullable: false` setting (which would break CodeGen's own raw
    * metadata writes and MJ release migrations that run without a user session context).
    *
    * Explicit per-entity `Entity.Configuration.UserAuditColumnsNullable: false` IS honored even
    * on core-schema entities.
    */
   public static ResolveEffectiveUserAuditNullability(
      entitySchema: string,
      rawConfig: string | IEntityConfiguration | null | undefined,
      globalNullableDefault: boolean,
      coreSchema: string
   ): { allowNull: boolean; ignoredGlobalNotNullOnCoreSchema: boolean } {
      const parsed = ParseEntityConfiguration(rawConfig);
      if (typeof parsed?.UserAuditColumnsNullable === 'boolean') {
         return {
            allowNull: parsed.UserAuditColumnsNullable,
            ignoredGlobalNotNullOnCoreSchema: false,
         };
      }
      const isCoreSchema = entitySchema.trim().toLowerCase() === coreSchema.trim().toLowerCase();
      if (isCoreSchema && globalNullableDefault === false) {
         return {
            allowNull: true,
            ignoredGlobalNotNullOnCoreSchema: true,
         };
      }
      return {
         allowNull: ResolveUserAuditColumnsNullable(rawConfig, globalNullableDefault),
         ignoredGlobalNotNullOnCoreSchema: false,
      };
   }

   /**
    * Ensures `__mj_CreatedByUserID` and `__mj_UpdatedByUserID` exist with the configured
    * nullability, session-user `DEFAULT`, and `ON DELETE NO ACTION` FK to `${mjCoreSchema}.User(ID)`
    * on every in-scope non-virtual, non-external entity opted into user-audit tracking.
    *
    * When an in-scope entity opts OUT (`TrackUserAuditColumns: false` or global `false`) while
    * pre-existing user-audit columns remain on the table, drops the session-user `DEFAULT`
    * constraint and relaxes `NOT NULL` back to `NULL` while preserving the columns and historical
    * data intact.
    */
   protected async ensureUserAuditFieldsExist(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const externalEntityClause = (await this.entityHasExternalDataSourceColumn(pool))
            ? 'ExternalDataSourceID IS NULL AND -- external entities have no physical base table to add __mj_ system columns to (data is remote)'
            : '';
         const excludeSchemasClause = this.buildExcludeSchemasPredicate(this.qi('SchemaName'), excludeSchemas);
         const sqlEntities = `SELECT
                                 ID, Name, SchemaName, BaseTable, Configuration
                              FROM
                                 ${this.qs(MjCoreSchema(), 'vwEntities')}
                              WHERE
                                 VirtualEntity = ${this.boolLit(false)} AND
                                 ${externalEntityClause}
                                 1 = 1
                                 ${excludeSchemasClause}`;
         const entitiesResult = await this.runQuery(pool, sqlEntities);
         const inScopeEntities = (entitiesResult.recordset as Array<{
            ID: string;
            Name: string;
            SchemaName: string;
            BaseTable: string;
            Configuration?: string | null;
         }>).filter(e => !IsTableExcludedByConfig(e.SchemaName, e.BaseTable, configInfo.excludeTables));
         if (inScopeEntities.length === 0) {
            return true;
         }

         const optedInEntities = ManageMetadataBase.FilterEntitiesForUserAuditColumns(
            inScopeEntities,
            configInfo.trackUserAuditColumns ?? false,
            configInfo.excludeTables
         );
         const optedInKeySet = new Set(
            optedInEntities.map(e => `${e.SchemaName.toLowerCase()}.${e.BaseTable.toLowerCase()}`)
         );

         // Single lightweight catalog scan for all existing user-audit columns across in-scope
         // schemas (typically returns 0 rows on non-audited databases; handles BOTH opted-in
         // maintenance AND opted-out cleanup in one round trip).
         const existingColsSQL = `SELECT
                                     TABLE_SCHEMA AS "TABLE_SCHEMA", TABLE_NAME AS "TABLE_NAME",
                                     COLUMN_NAME AS "COLUMN_NAME", DATA_TYPE AS "DATA_TYPE",
                                     IS_NULLABLE AS "IS_NULLABLE", COLUMN_DEFAULT AS "COLUMN_DEFAULT"
                                  FROM INFORMATION_SCHEMA.COLUMNS
                                  WHERE
                                     COLUMN_NAME IN ('${EntityInfo.CreatedByUserIDFieldName}','${EntityInfo.UpdatedByUserIDFieldName}')`;
         const columnsResult = await this.runQuery(pool, existingColsSQL);
         const existingCols = columnsResult.recordset as Array<{
            TABLE_SCHEMA: string;
            TABLE_NAME: string;
            COLUMN_NAME: string;
            DATA_TYPE: string;
            IS_NULLABLE: string;
            COLUMN_DEFAULT: string | null;
         }>;

         const optedOutEntitiesWithCols = inScopeEntities.filter(e => {
            const key = `${e.SchemaName.toLowerCase()}.${e.BaseTable.toLowerCase()}`;
            if (optedInKeySet.has(key)) {
               return false;
            }
            return existingCols.some(
               r => r.TABLE_SCHEMA.toLowerCase() === e.SchemaName.toLowerCase() && r.TABLE_NAME.toLowerCase() === e.BaseTable.toLowerCase()
            );
         });

         if (optedInEntities.length === 0 && optedOutEntitiesWithCols.length === 0) {
            return true;
         }

         const existingFkKeys = new Set<string>();
         if (optedInEntities.length > 0) {
            const fkSQL = this.dbProvider.GetUserAuditForeignKeysSQL(optedInEntities, MjCoreSchema());
            const fkResult = await this.runQuery(pool, fkSQL);
            for (const r of fkResult.recordset as Array<{ TABLE_SCHEMA: string; TABLE_NAME: string; COLUMN_NAME: string }>) {
               existingFkKeys.add(`${r.TABLE_SCHEMA.toLowerCase()}.${r.TABLE_NAME.toLowerCase()}.${r.COLUMN_NAME.toLowerCase()}`);
            }
         }

         let overallResult = true;
         const globalNullableDefault = configInfo.userAuditColumnsNullable ?? true;
         const coreSchema = MjCoreSchema();
         let warnedCoreGlobalNotNull = false;

         for (const e of optedInEntities) {
            const nullResolution = ManageMetadataBase.ResolveEffectiveUserAuditNullability(
               e.SchemaName,
               e.Configuration,
               globalNullableDefault,
               coreSchema
            );
            if (nullResolution.ignoredGlobalNotNullOnCoreSchema && !warnedCoreGlobalNotNull) {
               warnedCoreGlobalNotNull = true;
               LogWarning(
                  `Global userAuditColumnsNullable=false is ignored for core schema "${coreSchema}" because CodeGen ` +
                  `and MJ release migrations write to core metadata tables without a user session context. Core schema ` +
                  `user-audit columns remain nullable unless an individual entity explicitly sets ` +
                  `Entity.Configuration.UserAuditColumnsNullable = false.`
               );
            }
            const allowNull = nullResolution.allowNull;
            const tableCols = existingCols.filter(
               r => r.TABLE_NAME.toLowerCase() === e.BaseTable.toLowerCase() && r.TABLE_SCHEMA.toLowerCase() === e.SchemaName.toLowerCase()
            );
            const createdByCol = tableCols.find(r => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.CreatedByUserIDFieldName.toLowerCase());
            const updatedByCol = tableCols.find(r => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.UpdatedByUserIDFieldName.toLowerCase());
            const hasCreatedByFk = existingFkKeys.has(`${e.SchemaName.toLowerCase()}.${e.BaseTable.toLowerCase()}.${EntityInfo.CreatedByUserIDFieldName.toLowerCase()}`);
            const hasUpdatedByFk = existingFkKeys.has(`${e.SchemaName.toLowerCase()}.${e.BaseTable.toLowerCase()}.${EntityInfo.UpdatedByUserIDFieldName.toLowerCase()}`);

            const createdOutcome = await this.ensureSingleUserAuditField(pool, e, EntityInfo.CreatedByUserIDFieldName, createdByCol, hasCreatedByFk, allowNull);
            const updatedOutcome = await this.ensureSingleUserAuditField(pool, e, EntityInfo.UpdatedByUserIDFieldName, updatedByCol, hasUpdatedByFk, allowNull);
            if (createdOutcome.mutated || updatedOutcome.mutated) {
               ManageMetadataBase.AddNewEntitiesToModifiedList([e.Name]);
            }
            overallResult = overallResult && createdOutcome.success && updatedOutcome.success;
         }

         for (const e of optedOutEntitiesWithCols) {
            const tableCols = existingCols.filter(
               r => r.TABLE_NAME.toLowerCase() === e.BaseTable.toLowerCase() && r.TABLE_SCHEMA.toLowerCase() === e.SchemaName.toLowerCase()
            );
            const createdByCol = tableCols.find(r => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.CreatedByUserIDFieldName.toLowerCase());
            const updatedByCol = tableCols.find(r => r.COLUMN_NAME.trim().toLowerCase() === EntityInfo.UpdatedByUserIDFieldName.toLowerCase());

            const createdOutcome = createdByCol
               ? await this.relaxOptedOutUserAuditField(pool, e, EntityInfo.CreatedByUserIDFieldName, createdByCol)
               : { success: true, mutated: false };
            const updatedOutcome = updatedByCol
               ? await this.relaxOptedOutUserAuditField(pool, e, EntityInfo.UpdatedByUserIDFieldName, updatedByCol)
               : { success: true, mutated: false };
            if (createdOutcome.mutated || updatedOutcome.mutated) {
               ManageMetadataBase.AddNewEntitiesToModifiedList([e.Name]);
            }
            overallResult = overallResult && createdOutcome.success && updatedOutcome.success;
         }
         return overallResult;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Relaxes an existing user-audit column on an opted-out entity (`TrackUserAuditColumns: false`):
    * drops its session-user `DEFAULT` constraint and relaxes `NOT NULL` to `NULL` so future writes
    * neither auto-attribute nor reject unattributed inserts, while preserving the column and
    * historical data intact. Idempotent on subsequent CodeGen runs.
    */
   protected async relaxOptedOutUserAuditField(
      pool: CodeGenConnection,
      entity: { Name: string; SchemaName: string; BaseTable: string },
      fieldName: string,
      currentFieldData: { DATA_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null }
   ): Promise<{ success: boolean; mutated: boolean }> {
      let mutated = false;
      try {
         const hasSessionDefault = this.dbProvider.IsSessionUserDefaultEquivalent(currentFieldData.COLUMN_DEFAULT);
         const currentIsNotNull = currentFieldData.IS_NULLABLE.trim().toLowerCase() === 'no';
         if (hasSessionDefault) {
            await this.dropExistingDefaultConstraint(pool, entity, fieldName);
            mutated = true;
         }
         if (currentIsNotNull) {
            const alterSQL = this.dbProvider.AlterColumnNullabilitySQL(
               entity.SchemaName,
               entity.BaseTable,
               fieldName,
               this.dbProvider.UserAuditColumnType,
               true
            );
            await this.logSQLAndExecute(
               pool,
               alterSQL,
               `SQL text to relax opted-out user-audit field ${fieldName} to NULL in entity ${entity.SchemaName}.${entity.BaseTable}`
            );
            mutated = true;
         }
         return { success: true, mutated };
      }
      catch (e) {
         const errMsg = e instanceof Error ? e.message : String(e);
         logError(`Failed relaxing opted-out user-audit column [${entity.SchemaName}].[${entity.BaseTable}].[${fieldName}]: ${errMsg}`);
         return { success: false, mutated };
      }
   }

   /**
    * Ensures one user-audit column (`__mj_CreatedByUserID` or `__mj_UpdatedByUserID`) exists with
    * the expected UUID type, configured nullability (`NULL` or `NOT NULL`), session-user `DEFAULT`
    * (applied on BOTH nullable and non-nullable columns), and `ON DELETE NO ACTION` FK to `User(ID)`.
    */
   protected async ensureSingleUserAuditField(
      pool: CodeGenConnection,
      entity: { Name: string; SchemaName: string; BaseTable: string },
      fieldName: string,
      currentFieldData: { DATA_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null } | undefined,
      hasForeignKey: boolean,
      allowNull: boolean
   ): Promise<{ success: boolean; mutated: boolean }> {
      let mutated = false;
      try {
         if (!currentFieldData) {
            if (!allowNull) {
               const rowProbe = await this.runQuery(pool, this.dbProvider.TableHasRowsSQL(entity.SchemaName, entity.BaseTable));
               if ((rowProbe.recordset?.length ?? 0) > 0) {
                  logError(
                     `Cannot add NOT NULL user-audit column [${entity.SchemaName}].[${entity.BaseTable}].[${fieldName}] ` +
                     `(Entity: "${entity.Name}") because the table already contains existing rows and CodeGen cannot ` +
                     `invent a user identity for historical data. Adopt NOT NULL in two steps: ` +
                     `(1) enable tracking with UserAuditColumnsNullable = true (nullable) and run CodeGen to create the column, ` +
                     `(2) backfill all NULL rows in [${entity.SchemaName}].[${entity.BaseTable}].[${fieldName}] with a valid ${MjCoreSchema()}.User(ID), ` +
                     `then (3) set UserAuditColumnsNullable = false and re-run CodeGen.`
                  );
                  return { success: false, mutated: false };
               }
            }
            const addSQL = this.dbProvider.AddUserAuditColumnSQL(entity.SchemaName, entity.BaseTable, fieldName, allowNull);
            await this.logSQLAndExecute(
               pool,
               addSQL,
               `SQL text to add user-audit field ${fieldName} to entity ${entity.SchemaName}.${entity.BaseTable}`,
               false,
               true,
               this.dbProvider.BatchSeparator
            );
            mutated = true;
         }
         else {
            const dataTypeMatches = this.dbProvider.compareDataTypes(
               currentFieldData.DATA_TYPE.trim().toLowerCase(),
               this.dbProvider.UserAuditColumnType.toLowerCase()
            );
            const currentIsNullable = currentFieldData.IS_NULLABLE.trim().toLowerCase() === 'yes';
            if (!dataTypeMatches || currentIsNullable !== allowNull) {
               if (!allowNull && currentIsNullable) {
                  const nullProbe = await this.runQuery(
                     pool,
                     this.dbProvider.ColumnHasNullValuesSQL(entity.SchemaName, entity.BaseTable, fieldName)
                  );
                  if ((nullProbe.recordset?.length ?? 0) > 0) {
                     logError(
                        `Cannot tighten user-audit column [${entity.SchemaName}].[${entity.BaseTable}].[${fieldName}] ` +
                        `(Entity: "${entity.Name}") to NOT NULL because existing rows still contain NULL. ` +
                        `Backfill all NULL rows with a valid ${MjCoreSchema()}.User(ID) and re-run CodeGen.`
                     );
                     return { success: false, mutated: false };
                  }
               }
               await this.dropExistingDefaultConstraint(pool, entity, fieldName);
               const alterSQL = dataTypeMatches
                  ? this.dbProvider.AlterColumnNullabilitySQL(
                       entity.SchemaName,
                       entity.BaseTable,
                       fieldName,
                       this.dbProvider.UserAuditColumnType,
                       allowNull
                    )
                  : this.dbProvider.alterColumnTypeAndNullabilitySQL(
                       entity.SchemaName,
                       entity.BaseTable,
                       fieldName,
                       this.dbProvider.UserAuditColumnType,
                       allowNull
                    );
               await this.logSQLAndExecute(
                  pool,
                  alterSQL,
                  `SQL text to update user-audit field ${fieldName} in entity ${entity.SchemaName}.${entity.BaseTable}`
               );
               await this.createDefaultConstraintForUserAuditField(pool, entity, fieldName);
               mutated = true;
            }
            else if (!this.dbProvider.IsSessionUserDefaultEquivalent(currentFieldData.COLUMN_DEFAULT)) {
               await this.dropExistingDefaultConstraint(pool, entity, fieldName);
               await this.createDefaultConstraintForUserAuditField(pool, entity, fieldName);
               mutated = true;
            }
         }

         if (!hasForeignKey) {
            const fkSQL = this.dbProvider.AddUserAuditForeignKeySQL(
               entity.SchemaName,
               entity.BaseTable,
               fieldName,
               MjCoreSchema()
            );
            await this.logSQLAndExecute(
               pool,
               fkSQL,
               `SQL text to add user-audit foreign key for ${fieldName} on entity ${entity.SchemaName}.${entity.BaseTable}`,
               false,
               true,
               this.dbProvider.BatchSeparator
            );
            mutated = true;
         }

         return { success: true, mutated };
      }
      catch (e) {
         const errMsg = e instanceof Error ? e.message : String(e);
         if (!allowNull) {
            logError(
               `Failed to enforce NOT NULL user-audit column [${entity.SchemaName}].[${entity.BaseTable}].[${fieldName}] ` +
               `(Entity: "${entity.Name}"): ${errMsg}. ` +
               `For populated tables, adopt NOT NULL in two steps: enable with UserAuditColumnsNullable = true, ` +
               `backfill all NULL rows with a valid ${MjCoreSchema()}.User(ID), then set UserAuditColumnsNullable = false.`
            );
         } else {
            logError(`Failed ensuring user-audit column [${entity.SchemaName}].[${entity.BaseTable}].[${fieldName}]: ${errMsg}`);
         }
         return { success: false, mutated };
      }
   }

   /**
    * Adds the session-user `DEFAULT` constraint for a user-audit column (used on BOTH nullable
    * and non-nullable user-audit columns).
    */
   protected async createDefaultConstraintForUserAuditField(
      pool: CodeGenConnection,
      entity: { SchemaName: string; BaseTable: string },
      fieldName: string
   ): Promise<void> {
      const sqlAddDefault = this.dbProvider.addDefaultConstraintSQL(
         entity.SchemaName,
         entity.BaseTable,
         fieldName,
         `(${this.dbProvider.SessionUserExpression})`
      );
      await this.logSQLAndExecute(
         pool,
         sqlAddDefault,
         `SQL text to add default constraint for user-audit field ${fieldName} in entity ${entity.SchemaName}.${entity.BaseTable}`
      );
   }

   /**
    * This method handles the validation of the existence of the specified special date field and if it does exist it makes sure the default value is set correctly, if it doesn't exist
    * it makes sure that it is created. This method is called as part of the ensureCreatedAtUpdatedAtFieldsExist method and is not intended to be called directly.
    * @param entity
    * @param fieldName
    * @param currentFieldData
    */
   protected async ensureSpecialDateFieldExistsAndHasCorrectDefaultValue(pool: CodeGenConnection, entity: any, fieldName: string, currentFieldData: any, allowNull: boolean): Promise<boolean> {
      try {
         if (!currentFieldData) {
            // field doesn't exist, let's create it
            const sql = this.dbProvider.addColumnSQL(entity.SchemaName, entity.BaseTable, fieldName, this.timestampType, allowNull, allowNull ? undefined : this.utcNow());
            // addColumnSQL may return multiple statements separated by ;\n (e.g. the Azure-safe
            // DATETIMEOFFSET NOT NULL path: ADD NULL → UPDATE → ALTER NOT NULL → ADD CONSTRAINT).
            // SQL Server compiles an entire batch before executing, so later statements that
            // reference the newly-added column fail with "Invalid column name". Execute each
            // statement in its own batch to avoid this.
            const statements = sql.split(';\n').filter(s => s.trim().length > 0);
            for (const stmt of statements) {
               // Each statement needs a batch separator in the log so that ALTER TABLE ADD column
               // and the subsequent UPDATE referencing that column run in separate batches.
               // SQL Server compiles an entire batch before executing, so without the separator
               // the UPDATE fails with "Invalid column name" since the column doesn't exist yet at compile time.
               await this.logSQLAndExecute(pool, stmt, `SQL text to add special date field ${fieldName} to entity ${entity.SchemaName}.${entity.BaseTable}`, false, true, this.dbProvider.BatchSeparator);
            }
         }
         else {
            // field does exist, let's first check the data type/nullability
            const dataTypeMatches = this.dbProvider.compareDataTypes(currentFieldData.DATA_TYPE.trim().toLowerCase(), this.timestampType.toLowerCase());
            if ( !dataTypeMatches ||
                (currentFieldData.IS_NULLABLE.trim().toLowerCase() !== 'no' && !allowNull) ||
                (currentFieldData.IS_NULLABLE.trim().toLowerCase() === 'no' && allowNull)) {
               // the column is the wrong type, or has wrong nullability attribute, so let's update it, first removing the default constraint, then
               // modifying the column, and finally adding the default constraint back in.
               await this.dropExistingDefaultConstraint(pool, entity, fieldName);

               const sql = this.dbProvider.alterColumnTypeAndNullabilitySQL(entity.SchemaName, entity.BaseTable, fieldName, this.timestampType, allowNull);
               await this.logSQLAndExecute(pool, sql, `SQL text to update special date field ${fieldName} in entity ${entity.SchemaName}.${entity.BaseTable}`);

               if (!allowNull)
                  await this.createDefaultConstraintForSpecialDateField(pool, entity, fieldName);
            }
            else {
               // if we get here that means the column is the correct type and nullability, so now let's check the default value, but we only do that if we are dealing with a
               // field that is NOT NULL
               if (!allowNull) {
                  const defaultValue = currentFieldData.COLUMN_DEFAULT;
                  const realDefaultValue = ExtractActualDefaultValue(defaultValue);
                  if (!realDefaultValue || realDefaultValue.trim().toLowerCase() !== this.utcNow().toLowerCase()) {
                     await this.dropAndCreateDefaultConstraintForSpecialDateField(pool, entity, fieldName);
                  }
               }
            }
         }
         // if we get here, we're good
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Creates the default constraint for a special date field. This method is called as part of the ensureSpecialDateFieldExistsAndHasCorrectDefaultValue method and is not intended to be called directly.
    */
   protected async createDefaultConstraintForSpecialDateField(pool: CodeGenConnection, entity: any, fieldName: string) {
      try {
         const sqlAddDefaultConstraint = this.dbProvider.addDefaultConstraintSQL(entity.SchemaName, entity.BaseTable, fieldName, this.utcNow());
         await this.logSQLAndExecute(pool, sqlAddDefaultConstraint, `SQL text to add default constraint for special date field ${fieldName} in entity ${entity.SchemaName}.${entity.BaseTable}`);
      }
      catch (e) {
         logError(e as string);
      }
   }

   /**
    * Drops and recreates the default constraint for a special date field. This method is called as part of the ensureSpecialDateFieldExistsAndHasCorrectDefaultValue method and is not intended to be called directly.
    * @param ds
    * @param entity
    * @param fieldName
    */
   protected async dropAndCreateDefaultConstraintForSpecialDateField(pool: CodeGenConnection, entity: any, fieldName: string) {
      // default value is not correct, so let's update it
      await this.dropExistingDefaultConstraint(pool, entity, fieldName);
      await this.createDefaultConstraintForSpecialDateField(pool, entity, fieldName);
   }

   /**
    * Drops an existing default constraint from a given column within a given entity, if it exists
    * @param pool
    * @param entity
    * @param fieldName
    */
   protected async dropExistingDefaultConstraint(pool: CodeGenConnection, entity: any, fieldName: string) {
      try {
         const sqlDropDefaultConstraint = this.dbProvider.dropDefaultConstraintSQL(entity.SchemaName, entity.BaseTable, fieldName);
         // DECLARE-bearing block: close its batch in the replayable log (see SQLLogging.appendToSQLLogFile).
         await this.logSQLAndExecute(pool, sqlDropDefaultConstraint, `SQL text to drop default existing default constraints in entity ${entity.SchemaName}.${entity.BaseTable}`, false, true, this.dbProvider.BatchSeparator);
      }
      catch (e) {
         logError(e as string);
      }
   }


   /**
    * This method generates descriptions for entities in teh system where there is no existing description. This is an experimental feature and is done using AI. In order for it
    * to be invoked, the EntityDescriptions feature must be enabled in the Advanced Generation configuration.
    * @param pool
    * @param md
    * @param currentUser
    */
   protected async generateNewEntityDescriptions(pool: CodeGenConnection, md: Metadata, currentUser: UserInfo) {
      // for the list of new entities, go through and attempt to generate new entity descriptions
      const ag = new AdvancedGeneration();
      if (ag.featureEnabled('EntityDescriptions')) {
         // we have the feature enabled, so let's loop through the new entities and generate descriptions for them
         for (let e of ManageMetadataBase.newEntityList) {
            // Every literal in this function is doubled-quote escaped. The description below is
            // FREE TEXT FROM AN LLM — prose about business entities contains apostrophes as a
            // matter of course, and one unescaped quote aborts the whole CodeGen run with
            // "Unclosed quotation mark" (SQL Server) at the very end of an otherwise-complete
            // pass. '' doubling is correct on both supported dialects.
            const esc = (s: string) => s.replace(/'/g, "''");
            const dataResult = await this.runQuery(pool, `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntities')} WHERE Name = '${esc(e)}'`);
            const data = dataResult.recordset;
            const fieldsResult = await this.runQuery(pool, `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntityFields')} WHERE EntityID='${data[0].ID}'`);
            const fields = fieldsResult.recordset;

            // Use new API to generate entity description
            const result = await ag.generateEntityDescription(
               e,
               data[0].BaseTable,
               fields.map((f: { Name: string; Type: string; AllowsNull: boolean; Description: string | null }) => ({ Name: f.Name, Type: f.Type, IsNullable: f.AllowsNull, Description: f.Description })),
               currentUser
            );

            if (result?.entityDescription && result.entityDescription.length > 0) {
               const sSQL = `UPDATE ${this.qs(MjCoreSchema(), 'Entity')} SET ${this.qi('Description')} = '${esc(result.entityDescription)}', ${this.qi('AutoUpdateDescription')} = ${this.boolLit(false)} WHERE ${this.qi('Name')} = '${esc(e)}'`;
               await this.logSQLAndExecute(pool, sSQL, `SQL text to update entity description for entity ${e}`);
            }
            else {
               console.warn('   >>> Advanced Generation Error: LLM returned invalid result, skipping entity description for entity ' + e);
            }
         }
      }
   }

   /**
    * This method is responsible for generating a Display Name for each field where a display name is not already set. The approach in the base class
    * uses a simple algorithm that looks for case changes in the field name and inserts spaces at those points. It also strips the trailing 'ID' from the field name if it exists.
    * Override this method in a sub-class if you would like to implement a different approach for generating display names.
    * @param ds
    * @param excludeSchemas
    * @returns
    */
   protected async updateEntityFieldDisplayNameWhereNull(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try   {
         const sql = `SELECT
                        ef.ID, ef.Name
                      FROM
                        ${this.qs(MjCoreSchema(), 'vwEntityFields')} ef
                      INNER JOIN
                        ${this.qs(MjCoreSchema(), 'vwEntities')} e
                      ON
                        ef.EntityID = e.ID
                      WHERE
                        ef.DisplayName IS NULL AND
                        ef.Name <> \'ID\'${this.buildExcludeSchemasPredicate(`e.${this.qi('SchemaName')}`, excludeSchemas)}
                        `
         const fieldsResult = await this.runQuery(pool, sql)
         const fields = fieldsResult.recordset;
         if (fields && fields.length > 0)
            for (const field of fields) {
               const namingOptions = configInfo.entityNaming?.normalizeFieldNames !== false ? this.getEntityNamingOptions() : undefined;
               const sDisplayName = stripTrailingChars(createDisplayName(field.Name, namingOptions), 'ID', true).trim()
               if (sDisplayName.length > 0 && sDisplayName.toLowerCase().trim() !== field.Name.toLowerCase().trim()) {
                  const sSQL = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')} SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()}, DisplayName = '${sDisplayName}' WHERE ID = '${field.ID}'`
                  await this.logSQLAndExecute(pool, sSQL, `SQL text to update display name for field ${field.Name}`);
               }
            }

         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * This method updates the DefaultColumnWidth field in the EntityField metadata. The default logic uses a stored procedure called spSetDefaultColumnWidthWhereNeeded
    * which is part of the MJ Core Schema. You can override this method to implement custom logic for setting default column widths. It is NOT recommended to
    * modify the stored procedure in the MJ Core Schema because your changes will be overriden during a future upgrade.
    * @param pool
    * @param excludeSchemas
    * @returns
    */
   private _discoveredSQLServerSchemas: string[] | null = null;

   /**
    * Collects concrete schema names present in SQL Server so `%`-wildcard entries in
    * `excludeSchemas` can be expanded before invoking SQL Server metadata-heal stored procedures
    * (whose `STRING_SPLIT` join matches exact schema names). Only queried when SQL Server has at
    * least one `%` pattern in `authoredExclude`.
    */
   protected async DiscoverKnownSchemasForWildcardExpansion(pool: CodeGenConnection): Promise<string[]> {
      const schemas = new Set<string>();
      if (this._discoveredSQLServerSchemas === null) {
         try {
            const res = await this.runQuery(pool, 'SELECT [name] AS [SchemaName] FROM sys.schemas');
            const fromDb: string[] = [];
            for (const row of (res?.recordset ?? []) as Array<Record<string, unknown>>) {
               const name = String(row.SchemaName ?? row.name ?? '').trim();
               if (name.length > 0) {
                  fromDb.push(name);
               }
            }
            this._discoveredSQLServerSchemas = fromDb;
         }
         catch {
            // Fall back to SchemaInfo cache and loaded Metadata.Entities below.
         }
      }
      for (const s of this._discoveredSQLServerSchemas ?? []) {
         schemas.add(s);
      }
      for (const rec of ManageMetadataBase._schemaInfoRecords) {
         if (rec.SchemaName) {
            schemas.add(rec.SchemaName);
         }
      }
      try {
         const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
         for (const entity of md.Entities ?? []) {
            if (entity.SchemaName) {
               schemas.add(entity.SchemaName);
            }
         }
      }
      catch {
         // Metadata provider may not be initialized in unit tests or early bootstrap.
      }
      return [...schemas];
   }

   /**
    * Builds named routine parameters for CodeGen's metadata-heal stored procedures.
    * On SQL Server, expands `%`-wildcard `excludeSchemas` entries against discovered database
    * schemas so exact-match `STRING_SPLIT` SPs skip matching schemas too. On PostgreSQL,
    * wildcards are matched natively inside the support routines.
    */
   protected async BuildHealRoutineParams(
      pool: CodeGenConnection,
      excludeSchemas: string[],
      extra?: { entityIDs?: string[]; protectedFieldNames?: string[] },
   ): Promise<HealSchemaRoutineParams> {
      const platform = this.dialect?.PlatformKey ?? DbPlatform();
      let authoredExclude = GetAuthoredExcludeSchemas(excludeSchemas);
      if (platform === 'sqlserver' && authoredExclude.some((s) => s.includes('%'))) {
         const knownSchemas = await this.DiscoverKnownSchemasForWildcardExpansion(pool);
         authoredExclude = ExpandWildcardExcludeSchemas(authoredExclude, knownSchemas);
      }
      return BuildHealSchemaRoutineParams({
         authoredExclude,
         includeSchemas: configInfo.includeSchemas,
         entityIDs: extra?.entityIDs,
         protectedFieldNames: extra?.protectedFieldNames,
         platform,
      });
   }

   protected async setDefaultColumnWidthWhereNeeded(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try   {
         const heal = await this.BuildHealRoutineParams(pool, excludeSchemas);
         const sSQL = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spSetDefaultColumnWidthWhereNeeded', heal.Values, heal.Names);
         await this.logSQLAndExecute(pool, sSQL, `SQL text to set default column width where needed`, true);
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;  
      }
   }

   /**
    * Creates a SQL statement to retrieve all of the pending entity fields that need to be created in the metadata. This method looks for fields that exist in the underlying
    * database but are NOT in the metadata.
    *
    * IMPORTANT: The sequence calculation uses a dynamic offset based on the maximum existing sequence for each entity, plus 100,000, plus the column sequence.
    * This ensures no collision with existing sequences while maintaining deterministic ordering. The spUpdateExistingEntityFieldsFromSchema stored procedure runs
    * AFTER this method and will correct the sequences to ensure they are in the correct sequential order starting from 1. In a migration, the
    * spUpdateExistingEntityFieldsFromSchema runs afterwards as well so this behavior ensures CodeGen works consistently.
    *
    * @returns {string} - The SQL statement to retrieve pending entity fields.
    */
   protected getPendingEntityFieldsSELECTSQL(entityIDs?: string[], excludeSchemas?: string[]): string {
      const schema = MjCoreSchema();
      return this.dbProvider.getPendingEntityFieldsSQL(schema, entityIDs, excludeSchemas);
   }

   /**
    * This method builds a SQL Statement that will insert a row into the EntityField table with information about a new field.
    * @param n - the new field
    * @returns
    */
   protected getPendingEntityFieldINSERTSQL(newEntityFieldUUID: string, n: any): string {
      // DefaultInView logic: Include name fields and early sequence fields, but EXCLUDE primary keys and foreign keys
      // Primary keys (ID) and foreign keys are UUIDs that aren't useful for end users
      const isPrimaryKey = n.FieldName?.trim().toLowerCase() === 'id';
      const isForeignKey = n.RelatedEntityID && n.RelatedEntityID.length > 0; // Foreign keys have RelatedEntityID set
      const isNameField = n.FieldName?.trim().toLowerCase() === 'name' || n.IsNameField;
      // The field's position in the schema (SourceOrdinal / column_id). `n.Sequence` is NOT that:
      // the pending-fields SELECT computes it as MAX+100000+ordinal, so comparing it against
      // IncludeFirstNFieldsAsDefaultInView could never be true and the setting was dead.
      const sourceOrdinal = typeof n.SourceOrdinal === 'number' && n.SourceOrdinal > 0 ? n.SourceOrdinal : 1;
      const isEarlySequence = sourceOrdinal <= configInfo.newEntityDefaults?.IncludeFirstNFieldsAsDefaultInView;

      const bDefaultInView: boolean = (isNameField || isEarlySequence) && !isPrimaryKey && !isForeignKey;
      const escapedDescription = n.Description ? `'${n.Description.replace(/'/g, "''")}'` : 'NULL';
      let fieldDisplayName: string = '';
      switch (n.FieldName.trim().toLowerCase()) {
         case EntityInfo.CreatedAtFieldName.trim().toLowerCase():
               fieldDisplayName = "Created At";
               break;
            case EntityInfo.UpdatedAtFieldName.trim().toLowerCase():
               fieldDisplayName = "Updated At";
               break;
            case EntityInfo.DeletedAtFieldName.trim().toLowerCase():
               fieldDisplayName = "Deleted At";
               break;
            case EntityInfo.CreatedByUserIDFieldName.trim().toLowerCase():
               fieldDisplayName = "Created By User";
               break;
            case EntityInfo.UpdatedByUserIDFieldName.trim().toLowerCase():
               fieldDisplayName = "Updated By User";
               break;
            default:
               fieldDisplayName = createDisplayName(n.FieldName).trim();
               break;
      }
      const parsedDefaultValue = this.parseDefaultValue(n.DefaultValue);
      // Escape single quotes inside the default value so they don't break the SQL string literal
      const escapedParsedDefault = parsedDefaultValue?.replace(/'/g, "''");
      // quotedDefaultValue is NULL when parsedDefaultValue is null/undefined, empty, or the literal string 'NULL' (case insensitive)
      const quotedDefaultValue = (parsedDefaultValue == null || parsedDefaultValue.trim().length === 0)
                                    ? 'NULL'
                                    : (parsedDefaultValue.trim().toLowerCase() === 'null' ? 'NULL' : `'${escapedParsedDefault}'`);

      // A declared column's record is part of its insert, so it is never without one.
      const declared = ManageMetadataBase.PendingDeclaredFields.get(ManageMetadataBase.DeclaredFieldKey(n.EntityID, n.FieldName));
      const fieldID = declared?.ID ?? newEntityFieldUUID;
      const declaredColumnName = declared ? `,\n            ${this.qi('Configuration')}` : '';
      const declaredColumnValue = declared
         ? `,\n            ${SQLLiteral(declared.Configuration, GetDialect(this.dbProvider.PlatformKey))}`
         : '';

      const conflictCheck = `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'EntityField')} WHERE ID = '${EscapeSQLString(fieldID)}' OR (EntityID = '${n.EntityID}' AND Name = '${n.FieldName}')`;
      const guard = this.dbProvider.wrapInsertWithConflictGuard(conflictCheck);

      // Sequence is an apply-time expression, never a literal: see applyTimeEntityFieldSequenceSQL.
      // `n.Sequence` (MAX+100000+ordinal from the pending SELECT) is only that query's ORDER BY key
      // and must never be written; `sourceOrdinal` above feeds DefaultInView only.
      const sequenceExpr = this.applyTimeEntityFieldSequenceSQL(n.EntityID);

      return `
      ${guard.prefix}
         INSERT INTO ${this.qs(MjCoreSchema(), 'EntityField')}
         (
            ${this.qi('ID')},
            ${this.qi('EntityID')},
            ${this.qi('Sequence')},
            ${this.qi('Name')},
            ${this.qi('DisplayName')},
            ${this.qi('Description')},
            ${this.qi('Type')},
            ${this.qi('Length')},
            ${this.qi('Precision')},
            ${this.qi('Scale')},
            ${this.qi('AllowsNull')},
            ${this.qi('DefaultValue')},
            ${this.qi('AutoIncrement')},
            ${this.qi('AllowUpdateAPI')},
            ${this.qi('IsVirtual')},
            ${this.qi('IsComputed')},
            ${this.qi('RelatedEntityID')},
            ${this.qi('RelatedEntityFieldName')},
            ${this.qi('IsNameField')},
            ${this.qi('IncludeInUserSearchAPI')},
            ${this.qi('IncludeRelatedEntityNameFieldInBaseView')},
            ${this.qi('DefaultInView')},
            ${this.qi('IsPrimaryKey')},
            ${this.qi('IsUnique')},
            ${this.qi('RelatedEntityDisplayType')},
            ${this.qi('__mj_CreatedAt')},
            ${this.qi('__mj_UpdatedAt')}${declaredColumnName}
         )
         VALUES
         (
            '${EscapeSQLString(fieldID)}',
            '${n.EntityID}', -- Entity: ${n.EntityName}
            ${sequenceExpr},
            '${n.FieldName}',
            '${fieldDisplayName}',
            ${escapedDescription},
            '${n.Type}',
            ${n.Length},
            ${n.Precision},
            ${n.Scale},
            ${this.boolLit(n.AllowsNull)},
            ${quotedDefaultValue},
            ${this.boolLit(n.AutoIncrement)},
            ${this.boolLit(n.AllowUpdateAPI)},
            ${this.boolLit(n.IsVirtual)},
            ${this.boolLit(n.IsComputed)},
            ${n.RelatedEntityID && n.RelatedEntityID.length > 0 ? `'${n.RelatedEntityID}'` : 'NULL'},
            ${n.RelatedEntityFieldName && n.RelatedEntityFieldName.length > 0 ? `'${n.RelatedEntityFieldName}'` : 'NULL'},
            ${this.boolLit(n.IsNameField !== null ? n.IsNameField : false)},
            ${this.boolLit(Boolean(n.IsNameField))},
            ${this.boolLit(n.RelatedEntityID && n.RelatedEntityID.length > 0)},
            ${this.boolLit(bDefaultInView)},
            ${this.boolLit(n.IsPrimaryKey)},
            ${this.boolLit(n.IsUnique)},
            '${n.RelationshipDefaultDisplayType}',
            ${this.utcNow()},
            ${this.utcNow()}${declaredColumnValue}
         )
      ${guard.suffix}`
   }

   /**
    * This method takes the stored DEFAULT CONSTRAINT value from the database and parses it to retrieve the actual default value. This is necessary because the default value is
    * sometimes wrapped in parentheses and sometimes wrapped in single quotes. This method removes the wrapping characters and returns the actual default value. Some common raw values
    * that exist in SQL Server include 'getdate()', '(getdate())', 'N''SomeValue''', etc. and this method will remove those wrapping characters to get the actual underlying default value.
    * NOTE: For future versions of MemberJunction where multiple back-end providers could be used, this method will be moved to the Provider architecture so that database-specific versions
    * can be implemented, along with many other aspects of this current codebase.
    * @param sqlDefaultValue
    * @returns
    */
   protected parseDefaultValue(sqlDefaultValue: string): string {
      if (sqlDefaultValue === null || sqlDefaultValue === undefined) {
         return null!;
      }
      return this.dbProvider.parseColumnDefaultValue(sqlDefaultValue) as string ?? null!;
   }

   protected async createNewEntityFieldsFromSchema(pool: CodeGenConnection, entityIDs?: string[], excludeSchemas?: string[]): Promise<boolean> {
      try   {
         // entityIDs flows down to the provider's WHERE clause so the inline SELECT
         // narrows to changed entities only when scoped. excludeSchemas is the compiled
         // includeSchemas scope (out-of-allow-list schemas). Without it, Pass 1 inserts
         // pending fields for every schema in the database (Forms CodeGen emitted Common
         // Activity Files EntityField rows).
         const sSQL = this.getPendingEntityFieldsSELECTSQL(entityIDs, excludeSchemas);
         const newEntityFieldsResult = await this.runQuery(pool, sSQL);
         const newEntityFields = newEntityFieldsResult.recordset;
         if (newEntityFields.length > 0) {
            // Not atomic: each chunk below commits on its own. A failed chunk leaves the earlier ones
            // in place, and a re-run repairs that, since the pending-field SELECT above only returns
            // columns that have no EntityField row yet.
            // [Large Schema Series] Batch the per-field INSERTs. Previously this
            // issued one LogSQLAndExecute — a DB round-trip AND a synchronous
            // migration-log append — PER field, i.e. ~40k on a 2,000-table
            // install (~37s). Collect each row's INSERT SQL (unchanged, conflict
            // guards intact) and flush in chunks through LogSQLBatchAndExecute,
            // which terminates + joins the statements and sends each chunk as a
            // single round-trip + single log append while preserving the exact
            // per-row SQL and the replayable migration-file output. Both dialects.
            // Batch size is configurable via `metadataInsertBatchSize` (default 250).
            const CHUNK_SIZE = configInfo.metadataInsertBatchSize ?? 250;
            const inserts: string[] = [];
            for (let i = 0; i < newEntityFields.length; ++i) {
               const n = newEntityFields[i];
               if (n.EntityID !== null && n.EntityID !== undefined && n.EntityID.length > 0) {
                  // need to check for null entity id = that is because the above query can return candidate Entity Fields but the entities may not have been created if the entities
                  // that would have been created violate rules - such as not having an ID column, etc.
                  const newEntityFieldUUID = this.createNewUUID();
                  inserts.push(this.getPendingEntityFieldINSERTSQL(newEntityFieldUUID, n));
                  ManageMetadataBase.registerNewField(n.EntityID, n.FieldName);
               }
            }
            for (let i = 0; i < inserts.length; i += CHUNK_SIZE) {
               const chunk = inserts.slice(i, i + CHUNK_SIZE);
               try {
                  await this.logSQLBatchAndExecute(pool, chunk, `SQL text to insert ${chunk.length} new entity field(s)`);
               }
               catch (e) {
                  // catch for debug context, then stop: the remaining chunks are left for a re-run
                  logError(`Error inserting new entity field batch (rows ${i}..${i + chunk.length}).`);
                  throw e;
               }
            }

            // if we get here now send a distinct list of the entities that had new fields to the modified entity list
            // column in the resultset is called EntityName, we dont have to dedupe them here because the method below
            // will do that for us
            ManageMetadataBase.addNewEntitiesToModifiedList(newEntityFields.map((f: { EntityName: any; }) => f.EntityName));
         }

         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * This method handles updating entity field related name field maps which is basically the process of finding the related entity field that is the "name" field for the related entity.
    * @param ds
    * @param entityFieldID
    * @param relatedEntityNameFieldMap
    * @returns
    */
   public async UpdateEntityFieldRelatedEntityNameFieldMap(pool: CodeGenConnection, entityFieldID: string, relatedEntityNameFieldMap: string): Promise<boolean> {
      try   {
         const sSQL = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spUpdateEntityFieldRelatedEntityNameFieldMap', [`'${entityFieldID}'`, `'${relatedEntityNameFieldMap}'`], ['EntityFieldID', 'RelatedEntityNameFieldMap']);

         await this.logSQLAndExecute(pool, sSQL, `SQL text to update entity field related entity name field map for entity field ID ${entityFieldID}`);
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /** @deprecated Use {@link UpdateEntityFieldRelatedEntityNameFieldMap}. */
   public async updateEntityFieldRelatedEntityNameFieldMap(pool: CodeGenConnection, entityFieldID: string, relatedEntityNameFieldMap: string): Promise<boolean> {
      return this.UpdateEntityFieldRelatedEntityNameFieldMap(pool, entityFieldID, relatedEntityNameFieldMap);
   }
   protected async updateExistingEntitiesFromSchema(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try   {
         const heal = await this.BuildHealRoutineParams(pool, excludeSchemas);
         const sSQL = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spUpdateExistingEntitiesFromSchema', heal.Values, heal.Names);
         const result = await this.logSQLAndExecute(pool, sSQL, `SQL text to update existing entities from schema`, true);
         // result contains the updated entities, and there is a property of each row called Name which has the entity name that was modified
         // add these to the modified entity list if they're not already in there
         if (result && result.length > 0 ) {
            ManageMetadataBase.addNewEntitiesToModifiedList(result.map((r: { Name: string; }) => r.Name));
         }
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Adds a list of entity names to the modified entity list if they're not already in there
    */
   public static AddNewEntitiesToModifiedList(entityNames: string[]) {
      const distinctEntityNames = [...new Set(entityNames)];
      const newlyModifiedEntityNames = distinctEntityNames.filter((e: string) => !ManageMetadataBase._modifiedEntityList.includes(e));
      // now make sure that each of these entity names is in the modified entity list
      ManageMetadataBase._modifiedEntityList = ManageMetadataBase._modifiedEntityList.concat(newlyModifiedEntityNames);
   }

   /** @deprecated Use {@link AddNewEntitiesToModifiedList}. */
   public static addNewEntitiesToModifiedList(entityNames: string[]) {
      return this.AddNewEntitiesToModifiedList(entityNames);
   }

   protected async updateExistingEntityFieldsFromSchema(pool: CodeGenConnection, excludeSchemas: string[], entityIDs?: string[]): Promise<boolean> {
      try   {
         // One SP call regardless of scope: pass the entire entity ID list as a comma-delimited
         // string (mirrors the @ExcludedSchemaNames pattern). The SP fans the list out into
         // a table variable via STRING_SPLIT and joins once. This avoids both per-entity
         // round-trips (slow) and parallel calls (page-level lock contention on EntityField).
         const heal = await this.BuildHealRoutineParams(pool, excludeSchemas, { entityIDs });
         const sSQL = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spUpdateExistingEntityFieldsFromSchema', heal.Values, heal.Names);
         const isScoped = entityIDs !== undefined && entityIDs.length > 0;
         const label = isScoped
            ? `SQL text to update existing entity fields from schema (${entityIDs!.length} scoped entities)`
            : `SQL text to update existing entity fields from schema`;

         const before = await this.snapshotEntityFields(pool, entityIDs);
         await this.logSQLAndExecute(pool, sSQL, label, true);
         const after = await this.snapshotEntityFields(pool, entityIDs);

         const changes = diffEntityFieldSnapshots(before, after, (e, n) => ManageMetadataBase.isFieldNew(e, n));
         if (changes.length > 0) {
            ManageMetadataBase.addNewEntitiesToModifiedList(changes.map(c => c.entityName));
            for (const c of changes) {
               ManageMetadataBase.registerFieldChange(c.entityID, c.fieldName, c.reasons);
               if (c.reasons.some(r => TYPE_REOPEN_REASONS.has(r))) {
                  ManageMetadataBase.RegisterFieldShapeChange({ EntityID: c.entityID });
               }
               ManageMetadataBase._changedFieldReport.push({
                  entityName: c.entityName,
                  fieldName: c.fieldName,
                  reasons: [...c.reasons],
               });
            }
         }
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Makes `EntityUniqueKey` match the database catalog (#4536): one row per unique index or unique
    * constraint on each entity's base table, with its key columns in order. Only entities outside
    * `excludeSchemas` are read or written. See unique-key-sets.ts.
    */
   protected async syncEntityUniqueKeys(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const schema = MjCoreSchema();
         const catalog = await this.runQuery(pool, BuildCatalogUniqueKeyColumnsSQL(this.dialect, schema, excludeSchemas));
         const storedRes = await this.runQuery(pool, BuildStoredUniqueKeySetsSQL(this.dialect, schema, excludeSchemas));
         const desired = GroupUniqueKeyColumns(catalog.recordset.map((r: CodeGenQueryRow) => ({
            EntityID: String(r.EntityID),
            IndexName: String(r.IndexName),
            ColumnName: String(r.ColumnName),
            KeyOrdinal: Number(r.KeyOrdinal),
            FilterDefinition: r.FilterDefinition == null ? null : String(r.FilterDefinition),
         })));
         const stored: StoredUniqueKeySet[] = storedRes.recordset.map((r: CodeGenQueryRow) => ({
            ID: String(r.ID),
            EntityID: String(r.EntityID),
            Name: String(r.Name),
            FieldNames: String(r.FieldNames),
            FilterDefinition: r.FilterDefinition == null ? null : String(r.FilterDefinition),
         }));
         const changes = DiffUniqueKeySets(desired, stored);
         const statements = BuildUniqueKeySetSyncSQL(this.dialect, schema, changes, () => uuidv4(), this.utcNow());
         if (statements.length > 0) {
            await this.logSQLBatchAndExecute(pool, statements, `SQL text to sync entity unique keys (${changes.Inserts.length} added, ${changes.Updates.length} updated, ${changes.Deletes.length} removed)`);
            logStatus(`   > Entity unique keys: ${changes.Inserts.length} added, ${changes.Updates.length} updated, ${changes.Deletes.length} removed`);
         }
         return true;
      }
      catch (e) {
         logError(`Error syncing entity unique keys: ${e}`);
         return false;
      }
   }

   private static mapSQLServerIndexCatalogRow(r: CodeGenQueryRow): SQLServerIndexCatalogRow {
      return {
         SchemaName: String(r.SchemaName ?? ''),
         TableName: String(r.TableName ?? ''),
         IndexName: String(r.IndexName ?? ''),
         NativeType: String(r.NativeType ?? ''),
         IsUnique: typeof r.IsUnique === 'number' ? r.IsUnique : Boolean(r.IsUnique),
         IsPrimaryKey: typeof r.IsPrimaryKey === 'number' ? r.IsPrimaryKey : Boolean(r.IsPrimaryKey),
         IsClustered: typeof r.IsClustered === 'number' ? r.IsClustered : Boolean(r.IsClustered),
         FilterDefinition: r.FilterDefinition == null ? null : String(r.FilterDefinition),
         ColumnName: r.ColumnName == null ? null : String(r.ColumnName),
         IsIncludedColumn: r.IsIncludedColumn == null ? null : (typeof r.IsIncludedColumn === 'number' ? r.IsIncludedColumn : Boolean(r.IsIncludedColumn)),
         IsDescendingKey: r.IsDescendingKey == null ? null : (typeof r.IsDescendingKey === 'number' ? r.IsDescendingKey : Boolean(r.IsDescendingKey)),
         KeyOrdinal: r.KeyOrdinal == null ? null : Number(r.KeyOrdinal),
         IndexColumnID: r.IndexColumnID == null ? null : Number(r.IndexColumnID),
      };
   }

   private static mapPostgreSQLIndexCatalogRow(r: CodeGenQueryRow): PostgreSQLIndexCatalogRow {
      return {
         SchemaName: String(r.SchemaName ?? ''),
         TableName: String(r.TableName ?? ''),
         IndexName: String(r.IndexName ?? ''),
         NativeType: String(r.NativeType ?? ''),
         IsUnique: Boolean(r.IsUnique),
         IsPrimaryKey: Boolean(r.IsPrimaryKey),
         IsClustered: Boolean(r.IsClustered),
         FilterDefinition: r.FilterDefinition == null ? null : String(r.FilterDefinition),
         HasExpressions: Boolean(r.HasExpressions),
         ColumnName: r.ColumnName == null ? null : String(r.ColumnName),
         Expression: r.Expression == null ? null : String(r.Expression),
         Sequence: r.Sequence == null ? null : Number(r.Sequence),
         IsIncluded: r.IsIncluded == null ? null : Boolean(r.IsIncluded),
         IsDescending: r.IsDescending == null ? null : Boolean(r.IsDescending),
      };
   }

   /**
    * Reads the database index catalog using the shared `@memberjunction/sql-dialect` catalog
    * queries for the active platform (SQL Server or PostgreSQL).
    */
   private async readCatalogIndexes(pool: CodeGenConnection, excludeSchemas: string[]): Promise<CatalogIndex[]> {
      if (this.dialect.PlatformKey === 'postgresql') {
         const res = await this.runQuery(pool, BuildPostgreSQLIndexCatalogQuery({ ExcludeSchemas: excludeSchemas }));
         return MapPostgreSQLIndexCatalogRows(res.recordset.map(ManageMetadataBase.mapPostgreSQLIndexCatalogRow));
      }
      const res = await this.runQuery(pool, BuildSQLServerIndexCatalogQuery({ ExcludeSchemas: excludeSchemas }));
      return MapSQLServerIndexCatalogRows(res.recordset.map(ManageMetadataBase.mapSQLServerIndexCatalogRow));
   }

   /**
    * Returns true when both `EntityIndex` and `EntityIndexField` tables exist in `schema`
    * (Finding 266: allows CodeGen to skip index sync cleanly on databases that have not yet
    * applied the Wave 2 migration).
    */
   private async entityIndexTablesExist(pool: CodeGenConnection, schema: string): Promise<boolean> {
      const schemaLit = this.dialect.QuoteStringLiteral(schema.toLowerCase());
      const sql = `SELECT COUNT(*) AS ${this.dialect.QuoteIdentifier('TableCount')}
FROM INFORMATION_SCHEMA.TABLES
WHERE LOWER(TABLE_SCHEMA) = ${schemaLit}
  AND LOWER(TABLE_NAME) IN ('entityindex', 'entityindexfield')`;
      const res = await this.runQuery(pool, sql);
      const row = res.recordset[0];
      const count = Number(row?.TableCount ?? row?.tablecount ?? 0);
      return count >= 2;
   }

   /**
    * Public entry point for re-syncing `EntityIndex` and `EntityIndexField` rows after
    * `manageSQLScriptsAndExecution` creates any new `IDX_AUTO_MJ_FKEY_*` indexes, so
    * CodeGen converges in a single pass instead of waiting for a second run.
    */
   public async SyncEntityIndexes(pool: CodeGenConnection): Promise<boolean> {
      const excludeSchemas = configInfo.excludeSchemas ?? [];
      return this.syncEntityIndexes(pool, excludeSchemas);
   }

   private parseEntityIndexSource(raw: unknown): StoredEntityIndex['Source'] {
      const s = String(raw ?? '');
      if (s === 'CodeGen' || s === 'DBAutoDoc' || s === 'Database') return s;
      return 'Database';
   }

   private parseEntityIndexStatus(raw: unknown): StoredEntityIndex['Status'] {
      const s = String(raw ?? '');
      if (s === 'Active' || s === 'Proposed' || s === 'Rejected') return s;
      return 'Active';
   }

   private parseIndexFieldRole(raw: unknown): StoredEntityIndexField['Role'] {
      return String(raw ?? '') === 'Include' ? 'Include' : 'Key';
   }

   private parseIndexSortDirection(raw: unknown): StoredEntityIndexField['SortDirection'] {
      return String(raw ?? '') === 'DESC' ? 'DESC' : 'ASC';
   }

   private mapStoredEntityIndexes(rows: CodeGenQueryRow[]): StoredEntityIndex[] {
      return rows.map((r) => ({
         ID: String(r.ID),
         EntityID: String(r.EntityID),
         Name: String(r.Name),
         IndexType: String(r.IndexType),
         NativeType: String(r.NativeType ?? ''),
         IsUnique: Boolean(r.IsUnique),
         IsPrimaryKey: Boolean(r.IsPrimaryKey),
         IsClustered: Boolean(r.IsClustered),
         FilterDefinition: r.FilterDefinition == null ? null : String(r.FilterDefinition),
         HasExpressions: Boolean(r.HasExpressions),
         Source: this.parseEntityIndexSource(r.Source),
         Status: this.parseEntityIndexStatus(r.Status),
         Description: r.Description == null ? null : String(r.Description),
      }));
   }

   private mapStoredEntityIndexFields(rows: CodeGenQueryRow[]): StoredEntityIndexField[] {
      return rows.map((r) => ({
         ID: String(r.ID),
         EntityIndexID: String(r.EntityIndexID),
         EntityFieldID: r.EntityFieldID == null ? null : String(r.EntityFieldID),
         Expression: r.Expression == null ? null : String(r.Expression),
         Sequence: Number(r.Sequence),
         Role: this.parseIndexFieldRole(r.Role),
         SortDirection: this.parseIndexSortDirection(r.SortDirection),
      }));
   }

   /**
    * Extracts `ProposedIndexes[]` entries from `additionalSchemaInfo.json` (both schema-as-key
    * and legacy flat `Tables` formats) so CodeGen can upsert `Status = 'Proposed'`,
    * `Source = 'DBAutoDoc'` rows inside its atomic entity index sync.
    */
   protected extractProposedIndexesFromConfig(config: Record<string, unknown> | null): ProposedIndexInput[] {
      if (!config) return [];
      const results: ProposedIndexInput[] = [];
      const collect = (schemaName: string, tableObj: Record<string, unknown>): void => {
         const tableName = typeof tableObj.TableName === 'string' ? tableObj.TableName.trim() : '';
         if (!tableName || !Array.isArray(tableObj.ProposedIndexes)) return;
         for (const raw of tableObj.ProposedIndexes) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Record<string, unknown>;
            const name = typeof entry.Name === 'string' ? entry.Name.trim() : '';
            const columns = Array.isArray(entry.Columns)
               ? entry.Columns.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
               : [];
            if (!name || columns.length === 0) continue;
            const includeColumns = Array.isArray(entry.IncludeColumns)
               ? entry.IncludeColumns.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
               : undefined;
            results.push({
               SchemaName: schemaName,
               TableName: tableName,
               Name: name,
               Columns: columns,
               IncludeColumns: includeColumns,
               IsUnique: typeof entry.IsUnique === 'boolean' ? entry.IsUnique : undefined,
               Description: typeof entry.Description === 'string' ? entry.Description : undefined,
               Reason: typeof entry.Reason === 'string' ? entry.Reason : undefined,
            });
         }
      };

      if (Array.isArray(config.Tables)) {
         for (const table of config.Tables) {
            if (!table || typeof table !== 'object') continue;
            const t = table as Record<string, unknown>;
            if (typeof t.SchemaName === 'string') {
               collect(t.SchemaName, t);
            }
         }
         return results;
      }

      const reservedKeys = new Set(['Tables', 'VirtualEntities', 'MaterializedBaseViews', 'ISARelationships', 'Entities', 'Schemas']);
      for (const [key, value] of Object.entries(config)) {
         if (reservedKeys.has(key) || !Array.isArray(value)) continue;
         for (const table of value) {
            if (table && typeof table === 'object') {
               collect(key, table as Record<string, unknown>);
            }
         }
      }
      return results;
   }

   /**
    * Makes `EntityIndex` and `EntityIndexField` match the database catalog (#6801) for every
    * non-virtual entity outside `excludeSchemas`, and upserts `ProposedIndexes` from
    * `additionalSchemaInfo.json` as `Status = 'Proposed'`, `Source = 'DBAutoDoc'` (skipping
    * proposals that already exist in any status, including `Rejected`). Preserves `Proposed`
    * and `Rejected` rows, promotes `Proposed` rows to `Active` when they appear in the database,
    * and tags CodeGen-generated indexes (`IDX_AUTO_MJ_FKEY_*`, `IDX_AUTO_MJ_SOFTPK_*`, `IDX_FTS_*`)
    * with `Source = 'CodeGen'`. See entity-index-sync.ts.
    */
   protected async syncEntityIndexes(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const schema = MjCoreSchema();
         if (!(await this.entityIndexTablesExist(pool, schema))) {
            LogWarning(`   > Skipping entity index sync: ${schema}.EntityIndex / ${schema}.EntityIndexField tables do not exist yet on this database. Apply the EntityIndex migration to enable catalog index syncing.`);
            return true;
         }
         const [catalogIndexes, entitiesRes, fieldsRes, storedIdxRes, storedFldRes] = await Promise.all([
            this.readCatalogIndexes(pool, excludeSchemas),
            this.runQuery(pool, BuildEntitiesForIndexSyncSQL(this.dialect, schema, excludeSchemas)),
            this.runQuery(pool, BuildEntityFieldsForIndexSyncSQL(this.dialect, schema, excludeSchemas)),
            this.runQuery(pool, BuildStoredEntityIndexesSQL(this.dialect, schema, excludeSchemas)),
            this.runQuery(pool, BuildStoredEntityIndexFieldsSQL(this.dialect, schema, excludeSchemas)),
         ]);

         const entities: IndexSyncEntityRef[] = entitiesRes.recordset.map((r: CodeGenQueryRow) => ({
            ID: String(r.ID),
            SchemaName: String(r.SchemaName),
            BaseTable: String(r.BaseTable),
            VirtualEntity: Boolean(r.VirtualEntity),
         }));
         const entityFields: IndexSyncEntityFieldRef[] = fieldsRes.recordset.map((r: CodeGenQueryRow) => ({
            ID: String(r.ID),
            EntityID: String(r.EntityID),
            Name: String(r.Name),
         }));

         const desired = ResolveDesiredEntityIndexes(
            catalogIndexes,
            entities,
            entityFields,
            (msg) => LogWarning(`   > ${msg}`),
         );
         const proposedInputs = this.extractProposedIndexesFromConfig(ManageMetadataBase.GetSoftPKFKConfig());
         const proposed = ResolveProposedEntityIndexes(
            proposedInputs,
            entities,
            entityFields,
            (msg) => LogWarning(`   > ${msg}`),
         );
         const changes = DiffEntityIndexes(
            desired,
            this.mapStoredEntityIndexes(storedIdxRes.recordset),
            this.mapStoredEntityIndexFields(storedFldRes.recordset),
            proposed,
         );
         const statements = BuildEntityIndexSyncSQL(this.dialect, schema, changes, () => uuidv4());
         if (statements.length > 0) {
            const promotedCount = changes.Updates.filter((u) => u.PromotedFromProposed).length;
            const summary = `${changes.Inserts.length} added, ${changes.Updates.length} updated` +
               (promotedCount > 0 ? ` (${promotedCount} promoted from Proposed)` : '') +
               `, ${changes.Deletes.length} removed`;
            await this.logSQLBatchAndExecuteAtomically(pool, statements, `SQL text to sync entity indexes (${summary})`);
            logStatus(`   > Entity indexes: ${summary}`);
         }
         return true;
      }
      catch (e) {
         logError(`Error syncing entity indexes: ${e}`);
         return false;
      }
   }

   /**
    * Syncs SchemaInfo records from database schemas, capturing extended properties as descriptions.
    * Creates new SchemaInfo records for schemas that don't exist yet and updates descriptions
    * from schema extended properties for existing records.
    * @param pool - SQL connection pool
    * @param excludeSchemas - Array of schema names to exclude from processing
    * @returns Promise<boolean> - true if successful, false otherwise
    */
   protected async updateSchemaInfoFromDatabase(pool: CodeGenConnection, excludeSchemas: string[]): Promise<boolean> {
      try {
         const heal = await this.BuildHealRoutineParams(pool, excludeSchemas);
         const sSQL = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spUpdateSchemaInfoFromDatabase', heal.Values, heal.Names);
         const result = await this.logSQLAndExecute(pool, sSQL, `SQL text to sync schema info from database schemas`, true);

         if (result && result.length > 0) {
            logStatus(`   > Updated/created ${result.length} SchemaInfo records`);
            this.cacheSchemaInfoRecords(result);
         }

         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Caches SchemaInfo records from the database for use by getNewEntityNameRule().
    * Only stores the fields relevant to entity name prefix/suffix resolution.
    */
   private cacheSchemaInfoRecords(records: Record<string, unknown>[]): void {
      ManageMetadataBase._schemaInfoRecords = records.map(r => ({
         SchemaName: r.SchemaName as string,
         EntityNamePrefix: (r.EntityNamePrefix as string | null) ?? null,
         EntityNameSuffix: (r.EntityNameSuffix as string | null) ?? null,
      }));
   }

   /**
    * Loads existing SchemaInfo records from the database into the cache so that
    * entity name prefix/suffix rules are available before createNewEntities() runs.
    * This is a read-only SELECT — it does NOT create or update any records.
    */
   protected async loadSchemaInfoRecords(pool: CodeGenConnection): Promise<boolean> {
      try {
         const sSQL = `SELECT * FROM ${this.qs(MjCoreSchema(), 'SchemaInfo')}`;
         const result = await this.runQuery(pool, sSQL);
         if (result?.recordset?.length > 0) {
            this.cacheSchemaInfoRecords(result.recordset);
         }
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Applies schema-level entity name prefix/suffix rules from additionalSchemaInfo.json.
    * The file may contain a top-level "Schemas" array with entries like:
    * ```json
    * { "name": "CRM", "entityNamePrefix": "CRM: ", "entityNameSuffix": "" }
    * ```
    * These are merged into the cached SchemaInfo records so that `getNewEntityNameRule()`
    * can resolve them during entity creation. Config-file rules (mj.config.cjs) still
    * take priority over these — this just provides a fallback from DBAutoDoc output.
    */
   protected applySchemaPrefixesFromConfig(): void {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return;

      const schemas = config.Schemas;
      if (!Array.isArray(schemas) || schemas.length === 0) return;

      let applied = 0;
      for (const schemaDef of schemas) {
         const schemaName = schemaDef.name as string;
         const prefix = (schemaDef.entityNamePrefix as string) ?? '';
         const suffix = (schemaDef.entityNameSuffix as string) ?? '';

         if (!schemaName || (prefix === '' && suffix === '')) continue;

         // Check if this schema already has a prefix/suffix in the cached records
         const existing = ManageMetadataBase._schemaInfoRecords.find(
            s => s.SchemaName.trim().toLowerCase() === schemaName.trim().toLowerCase()
         );

         if (existing) {
            // Only apply if the existing record doesn't already have prefix/suffix set
            if (existing.EntityNamePrefix == null && existing.EntityNameSuffix == null) {
               existing.EntityNamePrefix = prefix;
               existing.EntityNameSuffix = suffix;
               applied++;
            }
         } else {
            // Schema not in cache yet — add it
            ManageMetadataBase._schemaInfoRecords.push({
               SchemaName: schemaName,
               EntityNamePrefix: prefix,
               EntityNameSuffix: suffix,
            });
            applied++;
         }
      }

      if (applied > 0) {
         logStatus(`   > Applied ${applied} schema name prefix/suffix rules from additionalSchemaInfo.json`);
      }
   }

   /**
    * Returns the names of entities whose BASE VIEW exposes a view-only column that MJ has no
    * `EntityField` for — the virtual-field drift probe.
    *
    * WHY THIS IS NEEDED AND WHY NOTHING ELSE FINDS IT. Pass 2 of `ManageEntityFields` is scoped to
    * `NewEntityList ∪ ModifiedEntityList`, and the only writer of `ModifiedEntityList` is the
    * reconciler pass — it lists entities something CHANGED on during THIS run. A related-entity name
    * field whose `EntityField` row was missed once therefore drops out of scope permanently: nothing
    * changes on that entity again, so it is never in the list, so pass 2 never revisits it, so the
    * row is never created. The only recovery was `forceRegeneration`, which reprocesses every entity
    * in the database to heal one.
    *
    * The cost of leaving it is not cosmetic. `BaseEntity.InnerLoad` reads the base view and then
    * looks up each returned column in metadata; a column with no `EntityField` throws, so EVERY
    * record form for that entity fails — measured at 145 entities on one imported schema.
    *
    * WHAT THE PROBE MATCHES. `vwSQLColumnsAndEntityFields` is the catalog view both dialects already
    * use for exactly this comparison (`EntityFieldID IS NULL` is how `getPendingEntityFieldsSQL`
    * finds columns needing a field). Adding `IsVirtual <> 0` narrows it to VIEW-ONLY columns: those
    * are the ones pass 2 exists to create, and they are the ones pass 1 structurally cannot see,
    * because their names are invented during Step 2's view generation and only exist in the view.
    * New PHYSICAL columns are excluded — they carry `IsVirtual = 0`, pass 1 already finds them, and
    * pulling them in here would widen the scoped pass back out to a full scan.
    *
    * The observed spelling was a `<fk>_Virtual` alias, but the suffix is incidental (it is only
    * appended on a name collision, see `sql_codegen.ts` safeAlias); the load-bearing property is
    * "view-only column with no EntityField", so the probe tests that and not the name.
    *
    * `IsVirtual <> 0` rather than `= 1` deliberately: the column is an INTEGER in the PostgreSQL view
    * and a bit-valued expression in the SQL Server one, and `<> 0` is correct for both.
    */
   public async FindVirtualFieldDriftEntities(pool: CodeGenConnection, excludeSchemas: string[]): Promise<string[]> {
      try {
         const schemaFilter = this.buildExcludeSchemasPredicate(this.qi('SchemaName'), excludeSchemas);
         const sSQL = `SELECT DISTINCT ${this.qi('Entity')}
                       FROM ${this.qs(MjCoreSchema(), 'vwSQLColumnsAndEntityFields')}
                       WHERE ${this.qi('EntityFieldID')} IS NULL
                         AND ${this.qi('IsVirtual')} <> 0
                         AND ${this.qi('Entity')} IS NOT NULL${schemaFilter}`;
         const result = await this.runQuery(pool, sSQL);
         const names = (result.recordset ?? [])
            .map((r: Record<string, unknown>) => String(r.Entity ?? '').trim())
            .filter((n: string) => n.length > 0);
         if (names.length > 0) {
            logStatus(`      > Virtual-field drift probe: ${names.length} entit${names.length === 1 ? 'y' : 'ies'} carry a view-only column with no EntityField — adding to the Pass 2 scope.`);
         }
         return [...new Set(names)];
      }
      catch (e) {
         // A probe that cannot run must not take the run down: the pre-probe behaviour (drift
         // stays unhealed) is strictly better than a failed CodeGen.
         logError(`      > Virtual-field drift probe failed; Pass 2 scope is unchanged. ${e as string}`);
         return [];
      }
   }

   /**
    * Builds a dialect-aware `AND ...` schema exclusion clause supporting case-insensitive matches
    * and `%` wildcards (with literal `_` and SQL Server `[` escaped via `ESCAPE '\'`).
    */
   protected buildExcludeSchemasPredicate(schemaCol: string, excludeSchemas: ReadonlyArray<string>): string {
      return BuildExcludeSchemasSQLPredicate(schemaCol, excludeSchemas, this.dialect.PlatformKey === 'postgresql');
   }

   /**
    * Single-scan Pass 2 drift probe combining virtual-field drift (`EntityFieldID IS NULL`) and
    * sequence drift (`EntityFieldSequence <> Sequence`) across non-virtual entities (`VirtualEntity = false`).
    * Surfaces `probeFailed: true` on query failure so callers can fall back to an unscoped Pass 2
    * rather than silently treating an errored catalog probe as zero drift.
    */
   public async FindPass2DriftEntities(
      pool: CodeGenConnection,
      excludeSchemas: string[],
   ): Promise<{ entities: string[]; probeFailed: boolean }> {
      try {
         const schemaFilter = this.buildExcludeSchemasPredicate(`v.${this.qi('SchemaName')}`, excludeSchemas);
         const sSQL = `SELECT DISTINCT v.${this.qi('Entity')}
                       FROM ${this.qs(MjCoreSchema(), 'vwSQLColumnsAndEntityFields')} v
                       INNER JOIN ${this.qs(MjCoreSchema(), 'Entity')} e
                         ON e.${this.qi('ID')} = v.${this.qi('EntityID')}
                       WHERE (v.${this.qi('EntityFieldID')} IS NULL
                              OR v.${this.qi('EntityFieldSequence')} <> v.${this.qi('Sequence')})
                         AND e.${this.qi('VirtualEntity')} = ${this.boolLit(false)}
                         AND v.${this.qi('Entity')} IS NOT NULL${schemaFilter}`;
         const result = await this.runQuery(pool, sSQL);
         const names = (result.recordset ?? [])
            .map((r: Record<string, unknown>) => String(r.Entity ?? '').trim())
            .filter((n: string) => n.length > 0);
         const uniqueNames = [...new Set(names)];
         if (uniqueNames.length > 0) {
            logStatus(`      > Pass 2 drift probe: ${uniqueNames.length} entit${uniqueNames.length === 1 ? 'y' : 'ies'} have missing fields or sequence mismatch — adding to the Pass 2 scope.`);
         }
         return { entities: uniqueNames, probeFailed: false };
      }
      catch (e) {
         logError(`      > Pass 2 drift probe failed; falling back to unscoped Pass 2. ${e instanceof Error ? e.message : String(e)}`);
         return { entities: [], probeFailed: true };
      }
   }

   /**
    * Drift probe complementing {@link FindVirtualFieldDriftEntities}: finds non-virtual entities
    * whose base view now exposes a column with no `EntityField` row OR whose `EntityField.Sequence`
    * disagrees with the view's current column ordinal (`Sequence`).
    *
    * On PostgreSQL, `ALTER TABLE ... ADD COLUMN` followed by Step 2 base-view regeneration shifts
    * virtual FK columns to higher ordinals while placing the new physical column before them.
    * Including any entity with missing fields or sequence mismatch in Pass 2 ensures Pass 2 syncs
    * both the new field and the updated ordinals so `entityFieldsSequenceCheck` passes.
    */
   public async FindSequenceDriftEntities(pool: CodeGenConnection, excludeSchemas: string[]): Promise<string[]> {
      const { entities } = await this.FindPass2DriftEntities(pool, excludeSchemas);
      return entities;
   }

   /**
    * Whether this database's `spDeleteUnneededEntityFields` accepts a `ProtectedFieldNames`
    * parameter. Cached for the run (a routine signature cannot change mid-run).
    *
    * This is the interlock for base-view column exclusions. The prune's orphan test is "does this
    * EntityField have a column in `vwSQLColumnsAndEntityFields`?", and that view resolves columns
    * VIEW-FIRST (`COALESCE(view_object_id, object_id)`) on both dialects. So excluding a physical
    * column from a base view makes its `EntityField` row look orphaned, and the next CodeGen run
    * DELETES it — silently taking out every metadata-mediated read and write of that column.
    *
    * CodeGen therefore refuses to apply an exclusion it cannot protect. The PostgreSQL routine ships
    * with CodeGen (`metadataSupportObjects.ts`) so it always has the parameter; SQL Server's ships in
    * migrations, so on a database whose migration set predates the parameter the answer is false and
    * the exclusion is declined with a message naming the prerequisite. Probing rather than
    * dialect-branching means the SQL Server half activates the moment the migration lands, with no
    * further code change.
    *
    * INFORMATION_SCHEMA.PARAMETERS exists on both platforms. PostgreSQL reports the declared name
    * with its `p_` prefix; SQL Server reports it with a leading `@`; so the comparison strips both.
    */
   private _pruneSupportsProtectedFieldNames: boolean | null = null;
   protected async pruneSupportsProtectedFieldNames(pool: CodeGenConnection): Promise<boolean> {
      if (this._pruneSupportsProtectedFieldNames === null) {
         try {
            // PARAMETER_MODE = 'IN' matters: a PostgreSQL `RETURNS TABLE` function also reports its
            // OUTPUT columns here (verified on PG 16), and SQL Server reports input parameters as 'IN'
            // too, so the filter is both necessary and portable.
            const sql = `SELECT PARAMETER_NAME FROM INFORMATION_SCHEMA.PARAMETERS ` +
                        `WHERE SPECIFIC_SCHEMA = '${MjCoreSchema()}' ` +
                        `AND SPECIFIC_NAME LIKE 'spDeleteUnneededEntityFields%' AND PARAMETER_MODE = 'IN'`;
            const result = await this.runQuery(pool, sql);
            const rows = (result.recordset ?? []) as Record<string, unknown>[];
            this._pruneSupportsProtectedFieldNames = rows.some(r => {
               const raw = String(r.PARAMETER_NAME ?? r.parameter_name ?? '').trim();
               return raw.replace(/^@/, '').replace(/^p_/i, '').toLowerCase() === 'protectedfieldnames';
            });
         }
         catch (e) {
            // Cannot prove the parameter exists → treat it as absent. The consequence of guessing
            // wrong in this direction is "the exclusion is declined"; the other direction is
            // "metadata is deleted".
            logError(`      > Could not read spDeleteUnneededEntityFields parameters; base-view column exclusions will be declined. ${e as string}`);
            this._pruneSupportsProtectedFieldNames = false;
         }
      }
      return this._pruneSupportsProtectedFieldNames;
   }

   /**
    * Decides whether base-view column exclusions may be applied in this run, and records the answer
    * where the (synchronous, connectionless) base-view generators can read it.
    *
    * Called during metadata management, which runs BEFORE SQL generation, so the flag is settled by
    * the time any base view is emitted. A run that never calls this leaves exclusions disabled and
    * emits `alias.*` exactly as before.
    */
   protected async resolveBaseViewExclusionSupport(pool: CodeGenConnection): Promise<void> {
      const configured = (configInfo.baseViewExcludedFields ?? []).filter(f => f && f.trim().length > 0);
      if (configured.length === 0) {
         SetBaseViewExclusionsPermitted(false);
         return;
      }
      const supported = await this.pruneSupportsProtectedFieldNames(pool);
      SetBaseViewExclusionsPermitted(supported);
      if (supported) {
         LogWarning(`   > baseViewExcludedFields is set (${configured.join(', ')}). Affected entities get an EXPLICIT base-view column list instead of SELECT alias.*, those columns are absent from every MJ read of the entity, and the view stops auto-absorbing new physical columns until the next CodeGen run.`);
      }
      else {
         LogWarning(`   > baseViewExcludedFields is set (${configured.join(', ')}) but was DECLINED: ${MjCoreSchema()}.spDeleteUnneededEntityFields on this database does not accept @ProtectedFieldNames, so excluding a column from a base view would make CodeGen delete its EntityField row on the next run. Base views are emitted unchanged. Apply the migration that adds that parameter to enable exclusions.`);
      }
   }

   /** The configured base-view exclusions, as bare field names for the prune's protected list. */
   protected configuredProtectedFieldNames(): string[] {
      if (!BaseViewExclusionsPermitted()) {
         return [];
      }
      const out = new Set<string>();
      for (const raw of configInfo.baseViewExcludedFields ?? []) {
         const entry = raw.trim();
         if (entry.length === 0) {
            continue;
         }
         // `EntityName.FieldName` narrows WHICH entity the view excludes it from, but the prune
         // protects by name across entities — a superset, and deliberately so: protecting a field
         // row that was never at risk costs nothing, while a per-entity protected list would need a
         // second parameter for the entity ids and buys no safety.
         const lastDot = entry.lastIndexOf('.');
         const field = lastDot > 0 && lastDot < entry.length - 1 ? entry.slice(lastDot + 1).trim() : entry;
         if (field.length > 0) {
            out.add(field);
         }
      }
      return [...out];
   }

   /**
    * Removes EntityField rows whose column no longer exists on the entity's base view or table.
    *
    * @param entityIDs Optional scope. {@link ManageEntityFields} omits it so every entity is scanned:
    *   an entity orphaned by a view-only change is never in a change list (#4050).
    * @returns `success`, plus the distinct names of the entities rows were deleted from, so the
    *   caller can bring them into scope for the Sequence renumber that follows.
    */
   /** Entities whose base view failed this run. Their field rows are not pruned. */
   public static FieldPruneExcludedEntityNames: string[] = [];

   /**
    * Takes {@link FieldPruneExcludedEntityNames} out of a prune scope. An unscoped prune becomes a
    * scoped one over every other entity.
    */
   protected applyFieldPruneExclusions(entityIDs: string[] | undefined): string[] | undefined {
      const excludedNames = ManageMetadataBase.FieldPruneExcludedEntityNames;
      if (excludedNames.length === 0) {
         return entityIDs;
      }
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const excluded = new Set(excludedNames.map(n => n.toLowerCase()));
      const excludedIDs = new UUIDSet(md.Entities.filter(e => excluded.has(e.Name.toLowerCase())).map(e => e.ID));
      logStatus(`      Orphan-field prune skips ${excludedNames.length} entit${excludedNames.length === 1 ? 'y' : 'ies'} whose view was not certainly written this run: ${excludedNames.join(', ')}`);
      return (entityIDs ?? md.Entities.map(e => e.ID)).filter(id => !excludedIDs.Has(id));
   }

   protected async deleteUnneededEntityFields(pool: CodeGenConnection, excludeSchemas: string[], requestedEntityIDs?: string[]): Promise<{ success: boolean; prunedEntityNames: string[] }> {
      try   {
         const entityIDs = this.applyFieldPruneExclusions(requestedEntityIDs);
         // An empty scope means "everything" to the routine, so nothing left to prune ends here.
         if (entityIDs !== undefined && entityIDs.length === 0 && ManageMetadataBase.FieldPruneExcludedEntityNames.length > 0) {
            return { success: true, prunedEntityNames: [] };
         }
         // One SP call regardless of scope: pass the entire entity ID list as a comma-delimited
         // string (mirrors the @ExcludedSchemaNames pattern). The SP fans the list out into
         // a table variable via STRING_SPLIT and filters once. Avoids both per-entity
         // round-trips and parallel calls (page-level lock contention on EntityField).
         const heal = await this.BuildHealRoutineParams(pool, excludeSchemas, {
            entityIDs,
            // Base-view column exclusions make their columns look orphaned to this prune (the
            // catalog view resolves columns view-first), so the excluded names are handed over as a
            // protected list. Empty unless exclusions are configured AND supported, so the emitted
            // EXEC is unchanged for every install that does not use them.
            protectedFieldNames: this.configuredProtectedFieldNames(),
         });
         const sSQL = this.dbProvider.callRoutineSQL(MjCoreSchema(), 'spDeleteUnneededEntityFields', heal.Values, heal.Names);
         const isScoped = entityIDs !== undefined && entityIDs.length > 0;
         const label = isScoped
            ? `SQL text to delete unneeded entity fields (${entityIDs!.length} scoped entities)`
            : `SQL text to delete unneeded entity fields`;
         const result = await this.logSQLAndExecute(pool, sSQL, label, true);
         // result contains the DELETED entity fields. Get a distinct list of entity names
         // and add them to the modified entity list if they're not already in there.
         const prunedEntityNames = this.distinctPrunedEntityNames(result);
         if (prunedEntityNames.length > 0) {
            ManageMetadataBase.addNewEntitiesToModifiedList(prunedEntityNames);
            for (const entityName of prunedEntityNames) {
               ManageMetadataBase.RegisterFieldShapeChange({ EntityName: entityName });
            }
         }
         return { success: true, prunedEntityNames };
      }
      catch (e) {
         logError(`Error deleting unneeded entity fields: ${e instanceof Error ? e.message : String(e)}`);
         return { success: false, prunedEntityNames: [] };
      }
   }

   /**
    * Distinct, non-blank entity names from the rows spDeleteUnneededEntityFields returns (one row per
    * deleted field, carrying the owning entity's name in `Entity`).
    */
   protected distinctPrunedEntityNames(rows: ReadonlyArray<{ Entity?: unknown }> | null | undefined): string[] {
      if (!rows || rows.length === 0) {
         return [];
      }
      const names = rows
         .map(r => r.Entity)
         .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
      return [...new Set(names)];
   }

   protected async manageEntityFieldValuesAndValidatorFunctions(pool: CodeGenConnection, excludeSchemas: string[], currentUser: UserInfo, skipDBUpdate: boolean): Promise<boolean> {
      try  {
         // here we want to get all of the entity fields that have check constraints attached to them. For each field that has a check constraint, we want to
         // evaluate it to see if it is a simple series of OR statements or not, if it is a simple series of OR statements, we can parse the possible values
         // for the field and sync that up with the EntityFieldValue table. If it is not a simple series of OR statements, we will not be able to parse it and we'll
         // just ignore it.
         const filter = this.dbProvider.getCheckConstraintsSchemaFilter(excludeSchemas);
         const sSQL = `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntityFieldsWithCheckConstraints')}${filter}`
         const resultResult = await this.runQuery(pool, sSQL);
         const result = resultResult.recordset;

         const efvSQL = `SELECT * FROM ${this.qs(MjCoreSchema(), 'EntityFieldValue')} ORDER BY EntityFieldID, Sequence, Value, ID`;
         const allEntityFieldValuesResult = await this.runQuery(pool, efvSQL);
         const allEntityFieldValues = allEntityFieldValuesResult.recordset;

         const efSQL = `SELECT * FROM ${this.qs(MjCoreSchema(), 'vwEntityFields')} ORDER BY EntityID, Sequence, Name, ID`;
         const allEntityFieldsResult = await this.runQuery(pool, efSQL);
         const allEntityFields = allEntityFieldsResult.recordset;

         const generationPromises = [];
         const ag = new AdvancedGeneration();

         // `skipDBUpdate` means load-only: `runValidationGeneration` is called below with
         // `generateNewCode = false`, and `generateValidatorFunctionFromCheckConstraint` only reaches an
         // LLM when that flag is true. Reading a validator back out of an Approved `GeneratedCode` record
         // is therefore a plain database read — gating it on the AI feature flag is what made
         // `mj codegen --no-ai` DELETE every committed `Validate()` override rather than preserve it, and
         // the `codegen-drift` gate (which runs `--no-ai`) then demanded that lossy output. Generation
         // stays gated; only the read is unconditional.
         const emitValidators = skipDBUpdate || ag.featureEnabled('ParseCheckConstraints');

         const columnLevelResults = result.filter((r: any) => r.EntityFieldID); // get the column level constraints
         const tableLevelResults = result.filter((r: any) => !r.EntityFieldID); // get the table level constraints
         const entityFieldsByID = IndexByUUID(allEntityFields as { ID: string; Type?: string; IsPrimaryKey?: boolean; }[]);
         for (const r of columnLevelResults) {
            // now, for each of the constraints we get back here, loop through and evaluate if they're simple and if they're simple, parse and sync with entity field values for that field
            if (r.ConstraintDefinition && r.ConstraintDefinition.length > 0) {
               // parse first, then decide whether THIS field should carry the list (bit, PK singleton guards).
               // Case-insensitive (the index normalizes IDs), not ===: PG returns lowercase UUIDs and SQL Server
               // uppercase, and a missed lookup here fails OPEN (the exclusions stop applying), so a case mismatch would be silent.
               const field = entityFieldsByID.Get(r.EntityFieldID);
               const parsedValues = ManageMetadataBase.valueListForField(
                  field,
                  this.parseCheckConstraintValues(r.ConstraintDefinition, r.ColumnName, r.EntityName));
               if (parsedValues) {
                  if (!skipDBUpdate) {
                     // we only do this part if we are not skiping the database update as this code will sync values from the CHECK
                     // with the EntityFieldValues in the database.

                     // Sort the values to ensure consistent sequences across all databases. This guarantees the
                     // same value always gets the same sequence number regardless of how SQL Server returns
                     // CHECK constraint values (which can vary). An all-numeric list sorts numerically so the
                     // dropdown reads 1, 2, 10 rather than the lexical 1, 10, 2 — still fully deterministic.
                     ManageMetadataBase.sortCheckConstraintValues(parsedValues);

                     // we have parsed values from the check constraint, so sync them with the entity field values
                     let listChanged = await this.syncEntityFieldValues(pool, r.EntityFieldID, parsedValues, allEntityFieldValues, 'Check');

                     // finally, make sure the ValueListType column within the EntityField table is set to "List" because for check constraints we only allow the values specified in the list.
                     // check to see if the ValueListType is already set to "List", if not, update it
                     const sSQLCheck: string = `SELECT ValueListType FROM ${this.qs(MjCoreSchema(), 'EntityField')} WHERE ID='${r.EntityFieldID}'`;
                     const checkResultResult = await this.runQuery(pool, sSQLCheck);
                     const checkResult = checkResultResult.recordset;
                     if (checkResult && checkResult.length > 0 && checkResult[0].ValueListType.trim().toLowerCase() !== 'list') {
                        const sSQL: string = `UPDATE ${this.qs(MjCoreSchema(), 'EntityField')} SET ValueListType='List' WHERE ID='${r.EntityFieldID}'`
                        await this.logSQLAndExecute(pool, sSQL, `SQL text to update ValueListType for entity field ID ${r.EntityFieldID}`);
                        listChanged = true;
                     }
                     if (listChanged && r.EntityName) {
                        // a migration that only changes a CHECK value list changes the generated union and
                        // Zod enum, so the entity's schema must be re-emitted even with dirtySchemaOnly (#6207)
                        ManageMetadataBase.AddNewEntitiesToModifiedList([r.EntityName]);
                     }
                  }
                  else {
                     // we are skipping the DB update, nothing to do, eh?
                  }
               }
               else {
                  // if we get here that means we don't have a simple condition in the check constraint that the RegEx could parse. If Advanced Generation is enabled, we will
                  // attempt to use an LLM to do things fancier now
                  if (emitValidators) {
                     // either we are loading persisted validators, or the feature is on and we may generate new ones
                     // run this in parallel
                     generationPromises.push(this.runValidationGeneration(r, allEntityFields, !skipDBUpdate, currentUser));
                  }
               }
            }
         }

         // now for the table level constraints, build a Validate function for each constraint.
         // As above: no featureEnabled() gate here. Loading previously-generated code is not an AI operation, and the
         // ParseCheckConstraints gate that does guard the LLM call lives inside generateValidatorFunctionFromCheckConstraint.
         for (const r of tableLevelResults) {
            if (emitValidators) {
               // either we are loading persisted validators, or the feature is on and we may generate new ones
               // run this in parallel
               generationPromises.push(this.runValidationGeneration(r, allEntityFields, !skipDBUpdate, currentUser));
            }
         }

         // await the completion of all generation promises here
         await Promise.all(generationPromises);

         // SQL @CHECK rules on opted-in JSONTypes: same load-always / generate-when-allowed contract
         await this.manageJSONCheckValidators(pool, allEntityFields, currentUser, !skipDBUpdate);
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * Loads (always) and generates (only when `generateNewCode` and the `ParseCheckConstraints`
    * feature allow) the TypeScript translations of SQL `@CHECK` rules written on opted-in JSONTypes,
    * then publishes them on {@link GeneratedJSONValidators} for the entity emitter.
    *
    * Failures are logged and never fail the run: a missing translation only means that one rule is
    * not emitted, which the emitter reports.
    */
   protected async manageJSONCheckValidators(pool: CodeGenConnection, allEntityFields: ReadonlyArray<JSONFieldRow>, currentUser: UserInfo, generateNewCode: boolean): Promise<void> {
      try {
         const store = this.buildJSONCheckStore(pool);
         const resolved = await ResolveJSONCheckValidators({
            Fields: allEntityFields,
            GenerateNew: generateNewCode,
            Store: store,
            Translator: this.createJSONCheckTranslator(),
            CurrentUser: currentUser,
            ReportError: (message) => logError(message),
            ReportWarning: (message) => LogWarning(message),
         });
         const newTypes = new Set(resolved.filter((r) => r.WasGenerated).map((r) => r.JSONTypeName));
         const newEntities = allEntityFields.filter((f) => f.JSONType && newTypes.has(f.JSONType.trim())).map((f) => f.Entity);
         ManageMetadataBase._entitiesWithNewJSONValidators = [...new Set([...ManageMetadataBase._entitiesWithNewJSONValidators, ...newEntities])];
         const resolvedKeys = new Set(resolved.map((r) => r.Key));
         ManageMetadataBase._generatedJSONValidators = [
            ...ManageMetadataBase._generatedJSONValidators.filter((r) => !resolvedKeys.has(r.Key)),
            ...resolved,
         ];
      }
      catch (e) {
         logError(`Error resolving JSON @CHECK validators: ${e instanceof Error ? e.message : String(e)}`);
      }
   }

   /** The model-backed translator for SQL `@CHECK` rules; a seam so tests can supply a stub. */
   protected createJSONCheckTranslator(): JSONCheckTranslator {
      return new AdvancedGeneration();
   }

   /** `__mj.GeneratedCode` access for the JSON-validators category. */
   private buildJSONCheckStore(pool: CodeGenConnection): JSONCheckStore {
      const lit = (v: string) => this.dialect.QuoteStringLiteral(v);
      const codes = this.qs(MjCoreSchema(), 'GeneratedCode');
      const categories = this.qs(MjCoreSchema(), 'vwGeneratedCodeCategories');
      const categoryLookup = `(SELECT ${this.qi('ID')} FROM ${categories} WHERE ${this.qi('Name')}=${lit(JSON_VALIDATOR_CATEGORY_NAME)})`;
      return {
         LoadCached: async () => {
            const sql = `SELECT ${this.qi('ID')}, ${this.qi('Source')}, ${this.qi('Name')}, ${this.qi('Code')}, ${this.qi('Description')} FROM ${codes} WHERE ${this.qi('CategoryID')} = ${categoryLookup} AND ${this.qi('Status')}=${lit('Approved')}`;
            const result = await this.runQuery(pool, sql);
            return result.recordset.map((r) => ({
               ID: String(r.ID), Source: String(r.Source), Name: String(r.Name), Code: String(r.Code), Description: r.Description == null ? null : String(r.Description),
            }));
         },
         Persist: async (entry) => {
            const categoryRows = (await this.runQuery(pool, `SELECT ${this.qi('ID')} FROM ${categories} WHERE ${this.qi('Name')}=${lit(JSON_VALIDATOR_CATEGORY_NAME)}`)).recordset;
            if (categoryRows.length === 0) {
               LogWarning(`GeneratedCode category '${JSON_VALIDATOR_CATEGORY_NAME}' does not exist in this database (run 'mj sync push' for metadata/generated-code-categories); the validator generated for '${entry.Key}' is used for this run only and will be regenerated next time`);
               return;
            }
            entry.GeneratedCodeID = uuidv4();
            // Scoped to Approved exactly like LoadCached: otherwise a non-Approved row with this key makes
            // every run regenerate (LoadCached misses it) and then skip the insert (this check hits it).
            const checkQuery = `SELECT 1 FROM ${codes} WHERE ${this.qi('CategoryID')} = ${categoryLookup} AND ${this.qi('Source')} = ${lit(entry.Key)} AND ${this.qi('Status')}=${lit('Approved')}`;
            const insertSQL = `INSERT INTO ${codes} (${['ID', 'CategoryID', 'GeneratedByModelID', 'GeneratedAt', 'Language', 'Status', 'Source', 'Code', 'Description', 'Name'].map((c) => this.qi(c)).join(', ')})
VALUES (${lit(entry.GeneratedCodeID)}, ${categoryLookup}, ${lit(entry.AIModelID)}, ${this.utcNow()}, ${lit('TypeScript')}, ${lit('Approved')}, ${lit(entry.Key)}, ${lit(entry.FunctionText)}, ${lit(entry.FunctionDescription)}, ${lit(entry.FunctionName)})`;
            await this.logSQLAndExecute(pool, `${this.dbProvider.conditionalInsertSQL(checkQuery, insertSQL)};`, `Generated JSON @CHECK validator ${entry.Key}`);
         },
      };
   }

   /**
    * This method will load all generated code from the database - this is intended to be used when you are bypassing managing the metadata.
    * @param pool 
    * @param currentUser 
    */
   public async LoadGeneratedCode(pool: CodeGenConnection, currentUser: UserInfo): Promise<boolean> {
      try {
         // right now we're just doing validator functions which are handled here
         return await this.manageEntityFieldValuesAndValidatorFunctions(pool, [], currentUser, true);
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /** @deprecated Use {@link LoadGeneratedCode}. */
   public async loadGeneratedCode(pool: CodeGenConnection, currentUser: UserInfo): Promise<boolean> {
      return this.LoadGeneratedCode(pool, currentUser);
   }

   private async runValidationGeneration(r: any, allEntityFields: any[], generateNewCode: boolean, currentUser: UserInfo) {
      const generatedFunction = await this.generateValidatorFunctionFromCheckConstraint(r, allEntityFields, currentUser, generateNewCode);
      if (generatedFunction?.success) {
         // LLM was able to generate a function for us, so let's store it in the static array, will be used later when we emit the BaseEntity sub-class
         ManageMetadataBase._generatedValidators.push(generatedFunction);
      }   
   }

   /**
    * Generates a TypeScript field validator function from the text of a SQL CHECK constraint. 
    * @param data - the data object containing the entity name, column name, and constraint definition
    * @param allEntityFields - all of the entity fields in the system
    * @param currentUser - the current user
    * @param generateNewCode - a flag indicating whether or not to generate new code, this is set to false when we are just loading the generated code from the database.
    * @returns a data structure with the function text, function name, function description, and a success flag
    */
   protected async generateValidatorFunctionFromCheckConstraint(data: any, allEntityFields: any[], currentUser: UserInfo, generateNewCode: boolean): Promise<ValidatorResult> {
      const entityName = data.EntityName;
      const fieldName = data.ColumnName;
      const constraintDefinition = data.ConstraintDefinition;
      const generatedValidationFunctionName = data.GeneratedValidationFunctionName;
      const generatedValidationFunctionDescription = data.GeneratedValidationFunctionDescription;
      const generatedValidationFunctionCode = data.GeneratedValidationFunctionCode;
      const generatedValidationFunctionCheckConstraint = data.GeneratedValidationFunctionCheckConstraint;

      const returnResult = new ValidatorResult();
      returnResult.success = false;
      returnResult.entityName = entityName;
      returnResult.fieldName = fieldName;
      returnResult.generatedCodeId = data.GeneratedCodeID; // this came from the database, so we'll store it here for reference so we update the record later instead of creating a new one
      returnResult.sourceCheckConstraint = constraintDefinition;
      if (generatedValidationFunctionCheckConstraint === constraintDefinition) {
         // in this situation, we have an EXACT match of the previous version of a CHECK constraint and what is now the CHECK constraint - meaning it hasn't changed
         // in this situation if we have a generated function name, description, and code, we can just return that and not call the LLM
         if (generatedValidationFunctionName && generatedValidationFunctionDescription && generatedValidationFunctionCode) {
            returnResult.functionText = generatedValidationFunctionCode;
            returnResult.functionName = generatedValidationFunctionName;
            returnResult.functionDescription = generatedValidationFunctionDescription;
            returnResult.wasGenerated = false; // we did NOT just generate this code, was already saved
            returnResult.success = true;
            return returnResult;
         }
      }

      try {
         const ag = new AdvancedGeneration();
         if (generateNewCode && ag.featureEnabled('ParseCheckConstraints')) {
            // feature is enabled, so let's call the AI to generate a function for us
            const entityFieldListInfo = allEntityFields.filter(item => item.Entity.trim().toLowerCase() === data.EntityName.trim().toLowerCase()).map(item => `   * ${item.Name} - ${item.Type}${item.AllowsNull ? ' (nullable)' : ' (not null)'}`).join('\n');

            // Use new API to parse check constraint
            const result = await ag.parseCheckConstraint(
               constraintDefinition,
               entityFieldListInfo,
               generatedValidationFunctionName,
               currentUser
            );

            if (result?.Description && result?.Code && result?.MethodName) {
               returnResult.functionText = result.Code;
               returnResult.functionName = result.MethodName;
               returnResult.functionDescription = result.Description;
               returnResult.aiModelID = result.ModelID;
               returnResult.wasGenerated = true; // we just generated this code
               returnResult.success = true;
            }
            else {
               logError(`Error generating field validator function from check constraint for entity ${entityName} and field ${fieldName}. LLM returned invalid result.`);
            }
         }
      }
      catch (e) {
         logError(e as string);
      }
      finally {
         return returnResult;
      }
   }

   /** Width of `EntityFieldValue.Code` (nvarchar(50)); `Value` is nvarchar(255). */
   public static readonly EntityFieldValueCodeMaxLength = 50;

   /**
    * The Code written for a value-list entry: the value itself when it fits the Code column, else
    * NULL, which the column documents as "same as Value". Truncating instead could make two codes
    * collide.
    */
   public static EntityFieldValueCode(value: string): string | null {
      return value.length <= ManageMetadataBase.EntityFieldValueCodeMaxLength ? value : null;
   }

   /**
    * Makes a field's EntityFieldValue rows match `possibleValues`: deletes the rows not in the list,
    * inserts the missing ones, and fixes the Sequence of the rest. Every row it leaves behind carries
    * `source`, so a row of another origin that holds a listed value is claimed by the writer (#4535).
    * Callers decide beforehand whether they own the list (see {@link DecideConfigValueListAction}).
    *
    * The statements for the field are sent as one batch that the database applies atomically (see
    * {@link AtomicBatchSQL}), so a failure leaves the field's rows as they were.
    *
    * @returns true when any row was added, removed, re-sequenced or re-stamped, so the caller can mark
    * the entity modified: a changed list changes the generated union and Zod enum (#6207). False when
    * nothing changed or the batch failed (and was rolled back).
    */
   protected async syncEntityFieldValues(ds: CodeGenConnection, entityFieldID: string | number, possibleValues: string[], allEntityFieldValues: ExistingEntityFieldValueRow[], source: EntityFieldValueSource): Promise<boolean> {
      try {
         const statements = this.entityFieldValueSyncStatements(entityFieldID, possibleValues, allEntityFieldValues, source);
         if (statements.length === 0) {
            return false;
         }
         await this.logSQLBatchAndExecuteAtomically(ds, statements, `SQL text to sync ${statements.length} entity field value row(s) for entity field ID ${entityFieldID}`);
         return true;
      }
      catch (e) {
         logError(e as string);
         return false;
      }
   }

   /**
    * The DELETE, INSERT and UPDATE statements that make a field's EntityFieldValue rows match
    * `possibleValues` (see {@link syncEntityFieldValues}); empty when the rows already match.
    */
   protected entityFieldValueSyncStatements(entityFieldID: string | number, possibleValues: string[], allEntityFieldValues: ExistingEntityFieldValueRow[], source: EntityFieldValueSource): string[] {
      const statements: string[] = [];
      const existingValues = allEntityFieldValues.filter(efv => efv.EntityFieldID === entityFieldID);

      // Step 1: for any existing value that is NOT in the list of possible Values, delete it
      for (const ev of existingValues) {
         if (!possibleValues.find(v => v === ev.Value)) {
            statements.push(`DELETE FROM ${this.qs(MjCoreSchema(), 'EntityFieldValue')} WHERE ID='${ev.ID}'`);
         }
      }

      // Step 2: for any possible value that is NOT in the list of existing values, add it
      for (const v of possibleValues) {
         if (!existingValues.find((ev: { Value: string; }) => ev.Value === v)) {
            // Generate a UUID for this new EntityFieldValue record
            const newId = uuidv4();

            // add the value to the database with explicit ID. Code is NULL ("same as Value") when
            // the value is longer than the Code column; copying it overflowed that column (#2577).
            const code = ManageMetadataBase.EntityFieldValueCode(v);
            statements.push(`INSERT INTO ${this.qs(MjCoreSchema(), 'EntityFieldValue')}
                                       (${this.qi('ID')}, ${this.qi('EntityFieldID')}, ${this.qi('Sequence')}, ${this.qi('Value')}, ${this.qi('Code')}, ${this.qi('Source')}, ${this.qi('__mj_CreatedAt')}, ${this.qi('__mj_UpdatedAt')})
                                    VALUES
                                       ('${newId}', '${entityFieldID}', ${1 + possibleValues.indexOf(v)}, '${EscapeSQLString(v)}', ${code === null ? 'NULL' : `'${EscapeSQLString(code)}'`}, '${source}', ${this.utcNow()}, ${this.utcNow()})`);
         }
      }

      // Step 3: finally, for the existing values that are in the list of possible values, update the sequence to match
      // the order in the possible values list, and claim the row for this writer if another origin is recorded on it
      for (const v of possibleValues) {
         const ev = existingValues.find(ev => ev.Value === v);
         if (!ev) {
            continue;
         }
         const sets: string[] = [];
         // NOTE: Number() rather than a strict comparison in case the DB returns a string for Sequence.
         if (Number(ev.Sequence) !== 1 + possibleValues.indexOf(v)) {
            sets.push(`Sequence=${1 + possibleValues.indexOf(v)}`);
         }
         if (ev.Source !== source) {
            sets.push(`${this.qi('Source')}='${source}'`);
         }
         if (sets.length > 0) {
            statements.push(`UPDATE ${this.qs(MjCoreSchema(), 'EntityFieldValue')} SET ${sets.join(', ')} WHERE ID='${ev.ID}'`);
         }
      }
      return statements;
   }

   /**
    * Parses a column-level CHECK constraint into the list of values it permits, or returns null when the
    * constraint is not a simple value list (a range, a `LEN()` predicate, a mixed condition, and so on).
    *
    * Both of the ways `IN (...)` is rendered by SQL Server are handled. String, date and GUID literals come
    * back quoted — `([Status]='Active' OR [Status]='Inactive')` — but numeric and `bit` literals come back
    * **unquoted and parenthesized**: `([Level]=(3) OR [Level]=(2) OR [Level]=(1))`. Matching only the quoted
    * form left a numeric IN-list with no value list at all, and so no dropdown in Explorer either (#3978).
    * PostgreSQL's renderings are handled separately, by parsePostgreSQLConstraint.
    *
    * A single-value list is captured too: `CHECK (Status='Active')` — which is also how SQL Server renders
    * `IN ('Active')` — permits exactly one value, which is a one-item list.
    *
    * This is a parser, not a policy: it reports what the constraint permits. WHICH fields get a value list
    * out of that is decided after the fact, by valueListForField.
    */
   protected parseCheckConstraintValues(constraintDefinition: string, fieldName: string, entityName: string): string[] | null {
      // Normalize N'literal' to 'literal' so one pattern handles both.
      // Note: Assuming fieldName does not contain regex special characters; otherwise, it needs to be escaped as well.
      const processedConstraint = constraintDefinition.replace(/(^|[=(\s])N'([^']*)'/g, "$1'$2'");

      // PostgreSQL writes every one of these shapes differently from SQL Server, so it gets its own
      // anchored parse (#4713). It runs first because a PG definition cannot match the SQL Server
      // patterns below, and returning null here must NOT fall through to them.
      const pgValues = this.parsePostgreSQLConstraint(processedConstraint, fieldName);
      if (pgValues) {
         return pgValues;
      }

      // Build a regex fragment that matches the field name in any quoting style:
      // [FieldName] (SQL Server) or "FieldName" (PostgreSQL) or bare FieldName
      const quotedField = `(?:\\[${fieldName}\\]|"${fieldName}"|${fieldName})`;

      // One literal, either quoting style. The unquoted numeric forms are the ones sys.check_constraints
      // actually stores: (3) (-1) (1.00) (2.5) (1.0000000000000000e+030) and (12345678901234567890.) —
      // an integral literal with a trailing point once the precision is large enough.
      const literal = `(?:'[^']+'|${ManageMetadataBase.NUMERIC_CHECK_LITERAL})`;
      const assignment = `${quotedField}=${literal}`;

      // Nested pattern: (Field IS NULL OR (Field=<literal> OR ...)) — how `X IS NULL OR X IN (...)` renders
      const nestedNullRegex = new RegExp(`^\\(${quotedField} IS NULL OR \\(${assignment}(?: OR ${assignment})*\\)\\)$`);
      // Standard pattern, with an optional trailing IS NULL: (Field=<literal> OR ... [OR Field IS NULL])
      const structureRegex = new RegExp(`^\\(${assignment}(?: OR ${assignment})*(?: OR ${quotedField} IS NULL)?\\)$`);
      if (!nestedNullRegex.test(processedConstraint) && !structureRegex.test(processedConstraint)) {
         return null;
      }

      // Extract the values: group 1 is a quoted literal, group 2 an unquoted numeric one.
      const valueRegex = new RegExp(`${quotedField}=(?:'([^']+)'|(${ManageMetadataBase.NUMERIC_CHECK_LITERAL}))`, 'g');
      const possibleValues: string[] = [];
      let match;
      while ((match = valueRegex.exec(processedConstraint)) !== null) {
         // This is necessary to avoid infinite loops with zero-width matches
         if (match.index === valueRegex.lastIndex) {
            valueRegex.lastIndex++;
         }

         const value = match[1] ?? (match[2] ? ManageMetadataBase.normalizeNumericCheckLiteral(match[2]) : undefined);
         if (value && value.length > 0) {
            possibleValues.push(value);
         }
      }

      // An empty result is not a value list — returning [] here would set ValueListType='List' on a field
      // with no EntityFieldValue rows behind it.
      return possibleValues.length > 0 ? possibleValues : null;
   }

   /**
    * The value list to actually store for a field, or null when a parsed list should NOT become
    * EntityFieldValue rows (and so should not become a dropdown in Explorer either).
    *
    * Runs AFTER parsing rather than gating it, so each exclusion is no broader than its own reason and
    * neither one can drop a list that was captured before #3978:
    *
    * - `bit`: `IN (0,1)` is vacuous — bit already permits exactly 0 and 1 — and `= 1` is a validator,
    *   not a two-item dropdown over what renders as a checkbox. Every bit list is rendered unquoted, so
    *   none of them was reachable before this change and nothing regresses.
    * - a PRIMARY KEY carrying a SINGLE value: `CHECK (ID=1)` is the single-row-table guard MJ's own
    *   sequence tables use — a structural invariant, not a set of values a user picks from. A
    *   MULTI-value list on a primary key is left alone: `CHECK (Code IN ('US','CA'))` on a natural-key
    *   PK is a real domain list, it was captured before this change, and CodeGen also runs over customer
    *   schemas where natural-key primary keys are ordinary.
    *
    * A field whose metadata row was not found keeps whatever parsed, which is the pre-#3978 behaviour.
    */
   protected static valueListForField(
      field: { Type?: string; IsPrimaryKey?: boolean; } | undefined,
      parsedValues: string[] | null
   ): string[] | null {
      if (!parsedValues || !field) {
         return parsedValues;
      }
      // `bit` on SQL Server, `boolean`/`bool` on PostgreSQL — the same column, the same reasoning.
      // The PG parser cannot currently produce a boolean list anyway (true/false are neither quoted
      // nor numeric literals), so that half is a second line of defence rather than load-bearing.
      if (['bit', 'boolean', 'bool'].includes(field.Type?.trim().toLowerCase() ?? '')) {
         return null;
      }
      if (field.IsPrimaryKey && parsedValues.length === 1) {
         return null;
      }
      return parsedValues;
   }

   /**
    * Sorts a parsed value list in place, so the sequence a value gets is stable across databases and runs.
    * An all-numeric list is compared as numbers (1, 2, 10); anything else keeps the default lexical order.
    *
    * Keyed off the VALUES, not the column type — so a string column whose list happens to be all-numeric
    * (`CHECK (Code IN ('1','2','10'))` on nvarchar) would re-sequence too. Measured over every column CHECK
    * constraint in a live 6.x database (MJ core + BizApps accounting/orders): of the 431 lists the previous
    * parser already captured, ZERO re-sequence under this comparison. If one ever turns up and the churn is
    * unwanted, gate `allNumeric` on the field being numeric as well.
    */
   protected static sortCheckConstraintValues(values: string[]): string[] {
      const allNumeric = values.length > 0 && values.every(v => /^-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?$/.test(v));
      return allNumeric ? values.sort((a, b) => Number(a) - Number(b)) : values.sort();
   }

   /**
    * A numeric literal as SQL Server renders it inside a CHECK constraint: parenthesized, unquoted, and
    * possibly signed, fractional or exponential — `(3)`, `(-1)`, `(1.00)`, `(2.5)`, `(1.0e+030)`.
    */
   private static readonly NUMERIC_CHECK_LITERAL = `\\(-?\\d+(?:\\.\\d*)?(?:[eE][+-]?\\d+)?\\)`;

   /**
    * Turns a matched numeric literal into the value to store: strips the wrapping parentheses, and the
    * trailing point SQL Server adds to a large integral literal (`(12345678901234567890.)`).
    */
   private static normalizeNumericCheckLiteral(literal: string): string {
      const inner = literal.slice(1, -1);
      return inner.endsWith('.') ? inner.slice(0, -1) : inner;
   }

   /**
    * A PostgreSQL `::type` cast as `pg_get_constraintdef()` writes it — `::text`, `::bigint`,
    * `::character varying`, `::double precision`, `::text[]`.
    *
    * Spelled as explicit space-separated words rather than the obvious `[A-Za-z0-9 ]*`, because that
    * form lets two quantifiers consume the same run of spaces (`[A-Za-z0-9 ]*` then `\\s*`), which is
    * polynomial backtracking on input like `::A` followed by many spaces. CodeQL flags it as
    * js/polynomial-redos, and it is right to: a constraint definition is input this library does not
    * control. Requiring a letter after every space removes the ambiguity — a run of spaces can be
    * split exactly one way.
    */
   private static readonly PG_CAST = `::[A-Za-z][A-Za-z0-9]*(?: [A-Za-z][A-Za-z0-9]*)*(?:\\[\\])?`;

   /**
    * Parses PostgreSQL's renderings of a value-list CHECK into the values it permits, or null when the
    * constraint is not a plain value list (#4713 — the other dialect of #3978).
    *
    * `pg_get_constraintdef()` writes these shapes, all captured from a live PostgreSQL 16:
    *
    *   (((s)::text = ANY ((ARRAY['Active'::character varying, ...])::text[])))   multi, varchar
    *   ((level = ANY (ARRAY[1, 2, 3])))                                          multi, numeric
    *   ((bi = ANY (ARRAY['100000000000'::bigint, (2)::bigint])))                 multi, mixed quoting
    *   (((x IS NULL) OR (x = ANY (ARRAY[1, 2]))))                                nullable
    *   ((one = 7))   /   (((s)::text = 'OnlyOne'::text))                         single value
    *
    * ANCHORED ON PURPOSE, and that is the whole design. The previous version searched for `ARRAY[...]`
    * anywhere in the definition and read only QUOTED elements, which was safe only by accident: both
    * `(x <> ALL (ARRAY[1, 2]))` (NOT IN) and `((x = ANY (ARRAY[1, 2])) OR (x > 100))` contain an ARRAY
    * whose elements are NOT the field's legal values — the first inverts the meaning, the second is a
    * subset. Reading numeric elements without anchoring the whole constraint would have turned both
    * into wrong value lists, and a wrong list makes `Validate()` refuse what the database accepts.
    *
    * Booleans are excluded by construction: `true`/`false` are neither quoted nor numeric, so an
    * `ARRAY[true, false]` yields no elements. That matches the `bit` exclusion on SQL Server — the
    * constraint is vacuous, and a checkbox is not a dropdown.
    */
   private parsePostgreSQLConstraint(constraintDefinition: string, fieldName: string): string[] | null {
      // Strip the `CHECK (...)` wrapper pg_get_constraintdef() adds, then any balanced outer parens.
      const checkMatch = /^\s*CHECK\s*\((.*)\)\s*$/is.exec(constraintDefinition);
      let body = ManageMetadataBase.stripOuterParens(checkMatch ? checkMatch[1] : constraintDefinition);
      if (body.length === 0) {
         return null;
      }

      const field = ManageMetadataBase.escapeForRegex(fieldName);
      // The left-hand side: the bare column, optionally double-quoted, optionally parenthesized and
      // cast (`(status)::text`) — which is how PG compares a varchar.
      const lhs = `\\(?"?${field}"?\\)?(?:${ManageMetadataBase.PG_CAST})?`;

      // `(x IS NULL) OR <rest>` — the nullable form. Unwrap it and judge <rest> on its own.
      const nullable = new RegExp(`^\\(?\\s*${lhs}\\s+IS\\s+NULL\\s*\\)?\\s+OR\\s+(.*)$`, 'is').exec(body);
      if (nullable) {
         body = ManageMetadataBase.stripOuterParens(nullable[1]);
      }

      // Anything still carrying a second condition or a non-equality operator is not a value list.
      // `<> ALL` is NOT IN; ` OR `/` AND ` means the list is not the whole story. Tested with the
      // string literals blanked first, so a constraint whose VALUES contain an operator —
      // `CHECK (op = ANY (ARRAY['<'::text, '>'::text]))` — is judged on its structure, not its data.
      const structure = body.replace(/'(?:[^']|'')*'/g, "''");
      if (/\s(OR|AND)\s/i.test(structure) || /<>|!=|>|</.test(structure) || /\bALL\s*\(/i.test(structure)) {
         return null;
      }

      // Multi-value: <lhs> = ANY (ARRAY[ ... ])   (the ARRAY may itself be parenthesized and cast).
      // The closing bracket is found by matching, not by regex: the varchar form ends `])::text[]`,
      // so a greedy `.*\]` swallows the cast and a lazy one would break on a value containing `]`.
      const anyMatch = new RegExp(`^${lhs}\\s*=\\s*ANY\\s*\\(\\s*\\(?\\s*ARRAY\\s*\\[`, 'is').exec(body);
      if (anyMatch) {
         const elements = ManageMetadataBase.readToMatchingBracket(body, anyMatch[0].length);
         return elements === null ? null : ManageMetadataBase.pgArrayElements(elements);
      }

      // Single value: <lhs> = <literal>. PG renders `IN (x)` this way, and it permits exactly x.
      const singleMatch = new RegExp(`^${lhs}\\s*=\\s*(.+)$`, 'is').exec(body);
      if (singleMatch) {
         const value = ManageMetadataBase.pgLiteralValue(singleMatch[1]);
         return value === null ? null : [value];
      }

      return null;
   }

   /**
    * Returns the text between an already-consumed `[` and its matching `]`, ignoring brackets that sit
    * inside quoted literals, or null when the bracket never closes.
    */
   private static readToMatchingBracket(text: string, startIndex: number): string | null {
      let depth = 1, inQuote = false;
      for (let i = startIndex; i < text.length; i++) {
         const ch = text[i];
         if (inQuote) {
            if (ch === "'") {
               if (text[i + 1] === "'") i++;
               else inQuote = false;
            }
            continue;
         }
         if (ch === "'") inQuote = true;
         else if (ch === '[') depth++;
         else if (ch === ']') {
            depth--;
            if (depth === 0) {
               return text.slice(startIndex, i);
            }
         }
      }
      return null;
   }

   /**
    * Splits an ARRAY[...] body into its elements and reads each one's literal value, or returns null
    * when any element is not a literal this can read (a boolean, a function call, a column reference).
    * All-or-nothing on purpose: a PARTIAL list is worse than none, because the values it drops are
    * legal ones that `Validate()` would then refuse. That is the bug this replaces — PG writes
    * `ARRAY['100000000000'::bigint, (2)::bigint]`, and reading only quoted elements captured the first
    * value and silently dropped the second.
    */
   private static pgArrayElements(arrayBody: string): string[] | null {
      const values: string[] = [];
      for (const element of ManageMetadataBase.splitTopLevel(arrayBody)) {
         const value = ManageMetadataBase.pgLiteralValue(element);
         if (value === null) {
            return null;
         }
         values.push(value);
      }
      return values.length > 0 ? values : null;
   }

   /**
    * Reads one PostgreSQL literal, unwrapping the parentheses and `::type` casts it may be dressed in —
    * `'Active'::character varying`, `(2)::bigint`, `('1e30'::numeric)::double precision`, `2.25`.
    * Returns null for anything that is not a quoted or numeric literal, which is what keeps booleans,
    * function calls and column references out of a value list.
    */
   private static pgLiteralValue(element: string): string | null {
      let text = element.trim();
      // Peel casts and wrapping parens until neither is left: ('x'::numeric)::double precision
      for (let i = 0; i < 10; i++) {
         const castAtEnd = new RegExp(`${ManageMetadataBase.PG_CAST}$`);
         const stripped = ManageMetadataBase.stripOuterParens(text.replace(castAtEnd, '').trim());
         if (stripped === text) {
            break;
         }
         text = stripped;
      }
      const quoted = /^'((?:[^']|'')*)'$/s.exec(text);
      if (quoted) {
         return quoted[1].replace(/''/g, "'");
      }
      return /^-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?$/.test(text) ? text : null;
   }

   /** Splits on commas that sit outside quotes, parentheses and brackets. */
   private static splitTopLevel(text: string): string[] {
      const parts: string[] = [];
      let depth = 0, inQuote = false, current = '';
      for (let i = 0; i < text.length; i++) {
         const ch = text[i];
         if (inQuote) {
            inQuote = ch !== "'" || text[i + 1] === "'";
            if (ch === "'" && text[i + 1] === "'") {
               current += ch;
               i++;
            }
         }
         else if (ch === "'") {
            inQuote = true;
         }
         else if (ch === '(' || ch === '[') {
            depth++;
         }
         else if (ch === ')' || ch === ']') {
            depth--;
         }
         else if (ch === ',' && depth === 0) {
            parts.push(current);
            current = '';
            continue;
         }
         current += text[i];
      }
      if (current.trim().length > 0) {
         parts.push(current);
      }
      return parts;
   }

   /** Removes balanced parentheses that wrap the whole expression, however many layers deep. */
   private static stripOuterParens(text: string): string {
      let result = text.trim();
      while (result.startsWith('(') && result.endsWith(')')) {
         let depth = 0, wrapsWhole = true;
         for (let i = 0; i < result.length; i++) {
            if (result[i] === '(') depth++;
            else if (result[i] === ')') depth--;
            if (depth === 0 && i < result.length - 1) {
               wrapsWhole = false;
               break;
            }
         }
         if (!wrapsWhole) {
            break;
         }
         result = result.slice(1, -1).trim();
      }
      return result;
   }

   /** Escapes regex metacharacters so an identifier can be embedded in a pattern. */
   private static escapeForRegex(value: string): string {
      return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
   }


   protected createExcludeTablesAndSchemasFilter(fieldPrefix: string): string {
      let sExcludeTables: string = '';
      let sExcludeSchemas: string = '';
      const schemaCol = `${fieldPrefix}${this.qi('SchemaName')}`;
      const tableCol = `${fieldPrefix}${this.qi('TableName')}`;
      // SQL Server default collation is case-insensitive, so `LIKE 'sys%'` matches `SystemEvent`.
      // PostgreSQL `LIKE` and `=` are case-sensitive, so emit `ILIKE` / `LOWER(...) = LOWER(...)`
      // on PostgreSQL for cross-platform parity with `IsTableExcludedByConfig`.
      const isPostgres = this.dialect.PlatformKey === 'postgresql';
      const matchExpr = (col: string, pattern: string): string => {
         if (pattern.indexOf('%') > -1) {
            const escapedLike = EscapeSQLString(EscapeSQLLikePattern(pattern, isPostgres));
            return isPostgres
               ? `${col} ILIKE '${escapedLike}' ESCAPE '\\'`
               : `${col} LIKE '${escapedLike}' ESCAPE '\\'`;
         }
         const escaped = EscapeSQLString(pattern);
         return isPostgres ? `LOWER(${col}) = LOWER('${escaped}')` : `${col} = '${escaped}'`;
      };
      const notMatchExpr = (col: string, pattern: string): string => {
         if (pattern.indexOf('%') > -1) {
            const escapedLike = EscapeSQLString(EscapeSQLLikePattern(pattern, isPostgres));
            return isPostgres
               ? `${col} NOT ILIKE '${escapedLike}' ESCAPE '\\'`
               : `${col} NOT LIKE '${escapedLike}' ESCAPE '\\'`;
         }
         const escaped = EscapeSQLString(pattern);
         return isPostgres ? `LOWER(${col}) <> LOWER('${escaped}')` : `${col} <> '${escaped}'`;
      };
      if (configInfo.excludeTables) {
         for (let i = 0; i < configInfo.excludeTables.length; ++i) {
            const t = configInfo.excludeTables[i];
            sExcludeTables += (sExcludeTables.length > 0 ? ' AND ' : '') +
                              ` NOT ( ${matchExpr(schemaCol, t.schema)} AND ${matchExpr(tableCol, t.table)}) `;
         }
      }
      if (configInfo.excludeSchemas) {
         for (let i = 0; i < configInfo.excludeSchemas.length; ++i) {
            const s = configInfo.excludeSchemas[i];
            sExcludeSchemas += (sExcludeSchemas.length > 0 ? ' AND ' : '') + notMatchExpr(schemaCol, s);
         }
      }

      const sWhere = (sExcludeTables.length > 0 || sExcludeSchemas.length >0 ? ` AND ` : '') +
                     (sExcludeTables.length > 0 ? `(${sExcludeTables})` : '') +
                     (sExcludeSchemas.length > 0 ? (sExcludeTables.length > 0 ? ` AND ` : ``) + '(' + sExcludeSchemas + ')' : '');
      return sWhere;
   }

   protected async createNewEntities(pool: CodeGenConnection, currentUser: UserInfo): Promise<boolean> {
      try   {
         // Exclude the PHYSICAL materialization tables (materialized_<Name>) from new-entity auto-creation.
         // They are internal snapshot storage, surfaced ONLY through the read-only virtual entity minted over
         // their wrapper view. On any codegen re-run after a materialization exists, this scan would otherwise
         // find the physical table (which has no entity of its own) and auto-mint a spurious CRUD entity over
         // it — user-visible AND editable, letting someone mutate the snapshot the refresher overwrites. The
         // wrapper view is already excluded (it carries the minted entity, so EntityID IS NOT NULL). The outer
         // view is aliased `t` so the correlated MaterializedResult subquery can't resolve columns ambiguously.
         const coreSchema = MjCoreSchema();
         // Gate the MaterializedResult reference on the table actually existing. Referencing it unconditionally
         // would throw — breaking new-entity creation for EVERY entity — on any DB where MaterializedResult
         // isn't present yet (e.g. the PostgreSQL parallel world's object-availability lag). If it's absent we
         // simply skip the exclusion (the physical materialized table can't exist without it either, so nothing
         // to exclude). Uses the shared cached helper so all three materialization-schema gates stay consistent.
         const matResultExists = await this.materializedResultTableExists(pool);
         const matExclusion = matResultExists
            ? `AND NOT EXISTS (SELECT 1 FROM ${this.qs(coreSchema, 'MaterializedResult')} mr WHERE mr.${this.qi('SchemaName')} = t.${this.qi('SchemaName')} AND mr.${this.qi('TableName')} = t.${this.qi('TableName')}) `
            : '';
         const sSQL = `SELECT t.* FROM ${this.qs(coreSchema, 'vwSQLTablesAndEntities')} t `
            + `WHERE t.${this.qi('EntityID')} IS NULL `
            + matExclusion
            + this.createExcludeTablesAndSchemasFilter('t.');
         const newEntitiesResult = await this.runQuery(pool, sSQL);
      const newEntities = newEntitiesResult.recordset;

         if (newEntities && newEntities.length > 0 ) {
            const md = new Metadata() // global-provider-ok: codegen runs offline against a single provider
            // Not atomic: each entity's writes commit as they run, so a failure part-way leaves the
            // entities before it in place. A re-run repairs that: the SELECT above only returns tables
            // that have no entity yet.
            // The in-run list of new entity names is process-static. Names pushed by a batch that then
            // fails must not survive into the next run of the same process (in-process CodeGen runs
            // many times per process), or every one of them reads as "taken" and gets a schema suffix.
            const newEntityNamesBefore = ManageMetadataBase.newEntityList.length;
            try {
               for ( let i = 0; i < newEntities.length; ++i) {
                  // process each of the new entities
                  await this.createNewEntity(pool, newEntities[i], md, currentUser);
               }
            } catch (e) {
               ManageMetadataBase.newEntityList.length = newEntityNamesBefore;
               throw e;
            }

            if (ManageMetadataBase.newEntityList.length > 0) {
               // only do this if we actually created new entities
               logStatus(`   Done creating entities, refreshing metadata to reflect new entities...`)
               await md.Refresh();// refresh now since we've added some new entities
            }
         }
         return true; // if we get here, we succeeded
      }
      catch (e) {
         LogError(e);
         return false;
      }
   }

   protected async shouldCreateNewEntity(ds: CodeGenConnection, newEntity: any): Promise<{shouldCreate: boolean, validationMessage: string}> {
      // validate that the new entity meets our criteria for creation
      // criteria:
      // 1) entity has a field that is a primary key
      // validate all of these factors by getting the sql from SQL Server and check the result, if failure, shouldCreate=false and generate validation message, otherwise return empty validation message and true for shouldCreate.

      const query = this.dbProvider.callRoutineSQL(Metadata.Provider.ConfigData.MJCoreSchemaName, 'spGetPrimaryKeyForTable', [`'${newEntity.TableName}'`, `'${newEntity.SchemaName}'`], ['TableName', 'SchemaName']); // global-provider-ok: codegen runs offline against a single provider

      try {
          const resultResult = await ds.query(query);
      const result = resultResult.recordset;
          if (result.length === 0) {
              // No database PK constraint found - check if there's a soft PK defined in config
              if (this.hasSoftPrimaryKeyInConfig(newEntity.SchemaName, newEntity.TableName)) {
                 logStatus(`         ✓ No database PK for ${newEntity.SchemaName}.${newEntity.TableName}, but soft PK found in config - allowing entity creation`);
                 return { shouldCreate: true, validationMessage: '' };
              }
              return { shouldCreate: false, validationMessage: "No primary key found" };
          }

          return { shouldCreate: true, validationMessage: '' };
      }
      catch (error) {
         const errorMsg = 'Error validating new entity for table:' + newEntity?.TableName;
         console.error(errorMsg, error);
         return { shouldCreate: false, validationMessage: errorMsg };
      }
   }

   /**
    * Checks if a table has a soft primary key defined in the additionalSchemaInfo JSON file (configured in mj.config.cjs)
    */
   protected hasSoftPrimaryKeyInConfig(schemaName: string, tableName: string): boolean {
      const configPath = ResolveAdditionalSchemaInfoPath();
      if (!configPath) {
         return false;
      }

      if (!fs.existsSync(configPath)) {
         logError(`         [Soft PK Check] additionalSchemaInfo is configured but the file was not found: ${configPath}`);
         return false;
      }

      try {
         const config = ManageMetadataBase.getSoftPKFKConfig();
         if (!config) {
            logStatus(`         [Soft PK Check] Config file found but could not be parsed`);
            return false;
         }
         const tables = this.extractTablesFromConfig(config);
         if (tables.length === 0) {
            logStatus(`         [Soft PK Check] Config file found but no tables defined`);
            return false;
         }
         const tableConfig = tables.find(
            (t) =>
               t.SchemaName.toLowerCase() === schemaName?.toLowerCase() &&
               t.TableName.toLowerCase() === tableName?.toLowerCase()
         );
         const found = Boolean(tableConfig?.PrimaryKey && tableConfig.PrimaryKey.length > 0);
         if (!found) {
            logStatus(`         [Soft PK Check] No config found for ${schemaName}.${tableName} (config has ${tables.length} tables)`);
         }
         return found;
      } catch (e) {
         logStatus(`         [Soft PK Check] Error reading config: ${e}`);
         return false;
      }
   }

   protected async createNewEntityName(newEntity: any, currentUser: UserInfo): Promise<string> {
      const ag = new AdvancedGeneration();
      if (ag.featureEnabled('EntityNames')) {
         return this.newEntityNameWithAdvancedGeneration(ag, newEntity, currentUser);
      }
      else {
         return this.simpleNewEntityName(newEntity.SchemaName, newEntity.TableName);
      }
   }

   protected createNewEntityDisplayName(newEntity: any, newName: string): string | null {
      const rule = this.getNewEntityNameRule(newEntity.SchemaName);
      if (rule) {
         // we have a rule, so let's extract the DisplayName from the rule which is done
         // by removing the rule.EntityNamePrefix and rule.EntityNameSuffix from the newEntity.Name
         const prefix = rule.EntityNamePrefix.trim();
         const suffix = rule.EntityNameSuffix.trim();
         const newEntityName = newName.trim();
         let newEntityDisplayName = newEntityName; // start with the original name

         if (prefix?.length > 0 && newEntityDisplayName.startsWith(prefix)) {
            newEntityDisplayName = newEntityDisplayName.substring(prefix.length).trim(); // remove the prefix
         }
         if (suffix?.length > 0 && newEntityDisplayName.endsWith(suffix)) {
            newEntityDisplayName = newEntityDisplayName.substring(0, newEntityDisplayName.length - suffix.length).trim(); // remove the suffix
         }
         if (newEntityDisplayName.length > 0 && newEntityDisplayName !== newEntity.Name) {
            return newEntityDisplayName.trim();
         }
      }
      return null; // nothing to do here, the DisplayName can be null as it will just end up being the entity name
   }

   protected async newEntityNameWithAdvancedGeneration(ag: AdvancedGeneration, newEntity: any, currentUser: UserInfo): Promise<string> {
      const result = await ag.generateEntityName(newEntity.TableName, currentUser);
      // Checked here as well as inside generateEntityName: a subclass or a stub can return anything, and
      // a non-name that reaches the INSERT fails it (see createNewEntity's catch for why that used to be silent).
      if (result && IsPlausibleEntityName(result.entityName)) {
         return this.markupEntityName(newEntity.SchemaName, result.entityName);
      }
      else {
         console.warn(`   >>> Advanced Generation Error: LLM returned an unusable entity name for ${newEntity.SchemaName}.${newEntity.TableName}, falling back to simple generated entity name`);
         return this.simpleNewEntityName(newEntity.SchemaName, newEntity.TableName);
      }
   }
   
   protected simpleNewEntityName(schemaName: string, tableName: string): string {
      const convertedTableName = createDisplayName(tableName, this.getEntityNamingOptions());
      const pluralName = generatePluralName(convertedTableName, {capitalizeFirstLetterOnly: true});
      return this.markupEntityName(schemaName, pluralName);
   }

   /**
    * Returns EntityNamingOptions derived from the entityNaming config section.
    * These control ALL CAPS normalization and compound word splitting behavior.
    */
   protected getEntityNamingOptions(): import("@memberjunction/global").EntityNamingOptions {
      return {
         normalizeAllCaps: configInfo.entityNaming?.normalizeAllCaps ?? true,
         splitCompoundWords: configInfo.entityNaming?.splitCompoundWords ?? true,
         additionalDomainWords: configInfo.entityNaming?.additionalDomainWords,
      };
   }

   /**
    * Applies entity name prefix/suffix rules to a given entity name. Rules are resolved
    * from mj.config.cjs first, then from SchemaInfo database metadata as a fallback.
    * @param schemaName - the database schema name
    * @param entityName - the base entity name to apply prefix/suffix to
    */
   protected markupEntityName(schemaName: string, entityName: string): string {
      const rule = this.getNewEntityNameRule(schemaName);
      if (rule) {
         // found a matching rule, apply it
         return rule.EntityNamePrefix + entityName + rule.EntityNameSuffix;
      }
      else {
         // no matching rule, just return the entity name as is
         return entityName;
      }
   }

   /**
    * Resolves entity name prefix/suffix rules for a given schema. The resolution order is:
    * 1. Config file (mj.config.cjs NameRulesBySchema) - highest priority
    * 2. SchemaInfo database metadata (EntityNamePrefix/EntityNameSuffix columns) - fallback
    *
    * If both sources define rules for the same schema, the config file wins and a console
    * warning is emitted to alert the user of the override.
    */
   protected getNewEntityNameRule(schemaName: string): {SchemaName: string, EntityNamePrefix: string, EntityNameSuffix: string} | undefined {
      const configRule = this.getConfigNameRule(schemaName);
      const dbRule = this.getSchemaInfoNameRule(schemaName);

      if (configRule && dbRule) {
         this.logSchemaNameRuleConflict(schemaName, configRule, dbRule);
         return configRule;
      }

      return configRule ?? dbRule;
   }

   /**
    * Looks up a name rule from the mj.config.cjs NameRulesBySchema configuration.
    */
   private getConfigNameRule(schemaName: string): {SchemaName: string, EntityNamePrefix: string, EntityNameSuffix: string} | undefined {
      return configInfo.newEntityDefaults?.NameRulesBySchema?.find(r => {
         let schemaNameToUse = r.SchemaName;
         if (schemaNameToUse?.trim().toLowerCase() === '${mj_core_schema}') {
            schemaNameToUse = MjCoreSchema();
         }
         return schemaNameToUse.trim().toLowerCase() === schemaName.trim().toLowerCase();
      });
   }

   /**
    * Looks up a name rule from the cached SchemaInfo database records.
    * Only returns a rule if at least one of EntityNamePrefix or EntityNameSuffix is set.
    */
   private getSchemaInfoNameRule(schemaName: string): {SchemaName: string, EntityNamePrefix: string, EntityNameSuffix: string} | undefined {
      const schemaRecord = ManageMetadataBase._schemaInfoRecords.find(
         s => s.SchemaName.trim().toLowerCase() === schemaName.trim().toLowerCase()
      );
      if (!schemaRecord) {
         return undefined;
      }
      // Only return a rule if at least one value is explicitly set
      if (schemaRecord.EntityNamePrefix == null && schemaRecord.EntityNameSuffix == null) {
         return undefined;
      }
      return {
         SchemaName: schemaRecord.SchemaName,
         EntityNamePrefix: schemaRecord.EntityNamePrefix ?? '',
         EntityNameSuffix: schemaRecord.EntityNameSuffix ?? '',
      };
   }

   /**
    * Logs a warning when both the config file and SchemaInfo database metadata define
    * entity name prefix/suffix rules for the same schema.
    */
   private logSchemaNameRuleConflict(
      schemaName: string,
      configRule: {EntityNamePrefix: string, EntityNameSuffix: string},
      dbRule: {EntityNamePrefix: string, EntityNameSuffix: string}
   ): void {
      const configDesc = `prefix="${configRule.EntityNamePrefix}", suffix="${configRule.EntityNameSuffix}"`;
      const dbDesc = `prefix="${dbRule.EntityNamePrefix}", suffix="${dbRule.EntityNameSuffix}"`;
      const hasDifference = configRule.EntityNamePrefix !== dbRule.EntityNamePrefix ||
                            configRule.EntityNameSuffix !== dbRule.EntityNameSuffix;
      if (hasDifference) {
         logStatus(`   ⚠️  Schema "${schemaName}" has entity name rules in both mj.config.cjs and SchemaInfo metadata:`);
         logStatus(`       Config file:      ${configDesc}`);
         logStatus(`       SchemaInfo (DB):   ${dbDesc}`);
         logStatus(`       Using config file values (config overrides database metadata).`);
      }
   }

   protected createNewUUID(): string {
      return uuidv4();
   }

   protected async createNewEntity(pool: CodeGenConnection, newEntity: any, md: Metadata, currentUser: UserInfo) {
      try {
         const {shouldCreate, validationMessage} = await this.shouldCreateNewEntity(pool, newEntity);
         if (shouldCreate) {
            // process a single new entity
            let newEntityName: string = await this.createNewEntityName(newEntity, currentUser);
            const newEntityDisplayName = this.createNewEntityDisplayName(newEntity, newEntityName);

            const { name: uniqueName, suffix: uniqueSuffix } = this.ResolveUniqueEntityName(
               newEntityName,
               newEntity.SchemaName,
               md.Entities.map(e => e.Name)
            );
            if (uniqueName !== newEntityName) {
               LogError(`   >>>> WARNING: Entity name already exists, so using ${uniqueName} instead. If you did not intend for this, please rename the ${newEntity.SchemaName}.${newEntity.TableName} table in the database.`)
            }
            newEntityName = uniqueName;
            const suffix = uniqueSuffix;

            const newEntityID = this.createNewUUID();
            const sSQLInsert = this.createNewEntityInsertSQL(newEntityID, newEntityName, newEntity, suffix, newEntityDisplayName);
            await this.logSQLAndExecute(pool, sSQLInsert, `SQL generated to create new entity ${newEntityName}`);

            // if we get here we created a new entity safely, otherwise we get exception

            // add it to the new entity list
            ManageMetadataBase.newEntityList.push(newEntityName);

            // link it to its schema's application, creating the application when none claims the schema. This runs
            // the lookup-and-create on every new entity (#4034): gating the create on "first entity in the schema"
            // meant one failed create left the schema without an application for good.
            await this.addEntityToApplicationForSchema(pool, newEntityID, newEntityName, newEntity.SchemaName, currentUser);

            // next up, we need to check if we're configured to add permissions for new entities, and if so, add them
            // A per-table `Entities` entry can opt a table out of the default grants (AutoAddPermissions: false),
            // e.g. a table only server code may touch. Applied here because grants made now would otherwise
            // have to be removed by a later migration.
            if (this.resolveCreationTimeAutoAddPermissions(newEntity.SchemaName, newEntity.TableName)) {
               await this.addDefaultPermissionsForEntity(pool, newEntityID, newEntityName, newEntity.SchemaName, md);
            }

            logStatus(`   Created new entity ${newEntityName} for table ${newEntity.SchemaName}.${newEntity.TableName}`)
         }
         else {
            logStatus(`   Skipping new entity ${newEntity.TableName} because it doesn't qualify to be created. Reason: ${validationMessage}`)
            return;
         }
      }
      catch (e) {
         const errMsg = e instanceof Error ? e.message : String(e);
         const errStack = e instanceof Error ? e.stack : '';
         LogError(`Failed to create new entity ${newEntity?.TableName}: ${errMsg}`);
         if (errStack) {
            LogError(`   Stack trace: ${errStack}`);
         }
         // Rethrow so createNewEntities stops, rolls back, and the run fails. Swallowing here let CodeGen
         // commit a PARTIAL set of new entities and report success: the table whose INSERT failed was simply
         // absent afterwards, with a log line as the only witness. It has bitten twice — a UQ_Entity_Name
         // collision (see resolveUniqueEntityName) and an AI-generated name of `-1` that dropped eleven of a
         // connector's twenty-seven tables while the schema update reported "complete". The transaction in
         // createNewEntities exists to give "all of it or none of it"; it can only do that if a failure
         // reaches it. A table that does not QUALIFY (no primary key) is still a skip, not a failure — that
         // path returns above and never gets here.
         throw e instanceof Error ? e : new Error(errMsg);
      }
   }

   /**
    * Creates a new application using direct SQL INSERT to ensure it's captured in SQL logging.
    * The Path field is auto-generated from Name using the same slug logic as MJApplicationEntityServer.
    *
    * @param pool SQL connection pool
    * @param appID Pre-generated UUID for the application
    * @param appName Name of the application
    * @param schemaName Schema name for SchemaAutoAddNewEntities
    * @param currentUser Current user for entity operations (unused but kept for signature compatibility)
    * @returns The application ID if successful, null otherwise
    */
   protected async createNewApplication(pool: CodeGenConnection, appID: string, appName: string, schemaName: string, currentUser: UserInfo): Promise<string | null>{
      try {
         // Generate Path from Name using slug conversion:
         // 1. Convert to lowercase
         // 2. Replace spaces with hyphens
         // 3. Remove special characters (keep only alphanumeric and hyphens)
         const path = appName
            .toLowerCase()
            .replace(/\s+/g, '-')           // spaces to hyphens
            .replace(/[^a-z0-9-]/g, '')     // remove special chars
            .replace(/-+/g, '-')            // collapse multiple hyphens
            .replace(/^-|-$/g, '');         // trim hyphens from start/end

         // Guard the INSERT with an existence check so the emitted (and re-runnable) migration SQL is
         // idempotent. drop-schema clears an app's ApplicationEntity/EntityPermission/Entity rows but NOT
         // its Application row, so replaying this block would otherwise collide on the Application PK.
         const appCheckQuery = `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'Application')} WHERE ${this.qi('ID')} = '${appID}'`;
         // Schema-named bucket apps are plumbing (entity links, role grants, SchemaAutoAddNewEntities),
         // not products — hide them from new users. Application.DefaultForNewUser defaults to 1 in the
         // DB, so omitting the column here is what put raw '__mj_*'-named apps in every new user's
         // app switcher while the human-authored metadata app stayed hidden.
         // Every column is quoted through `qi()` rather than written bare. `conditionalInsert` wraps this
         // statement in PG's `DO $$ ... $$` block, and the identifier auto-quoter skips dollar-quoted
         // blocks wholesale (they can legally contain arbitrary text), so nothing downstream will quote
         // these for us. Bare `ID` reaches PG folded to `id` and the INSERT fails on every run.
         const appInsert = `INSERT INTO ${this.qs(MjCoreSchema(), 'Application')} (${this.qi('ID')}, ${this.qi('Name')}, ${this.qi('Description')}, ${this.qi('SchemaAutoAddNewEntities')}, ${this.qi('Path')}, ${this.qi('AutoUpdatePath')}, ${this.qi('DefaultForNewUser')})
                       VALUES ('${appID}', '${appName}', 'Generated for schema', '${schemaName}', '${path}', ${this.dialect.BooleanLiteral(true)}, ${this.dialect.BooleanLiteral(false)})`;
         const sSQL = this.conditionalInsert(appCheckQuery, appInsert);
         await this.logSQLAndExecute(pool, sSQL, `SQL generated to create new application ${appName}`);
         LogStatus(`Created new application ${appName} with Path: ${path}`);

         // Auto-assign default roles to the new application
         await this.addDefaultRolesForApplication(pool, appID, appName);

         return appID;
      }
      catch (e) {
         LogError(`Failed to create new application ${appName} for schema ${schemaName}`, null, e);
         return null;
      }
   }

   /**
    * Adds default ApplicationRole records for a newly created application based on config settings.
    * This grants configured roles access to the new application automatically.
    */
   protected async addDefaultRolesForApplication(
      pool: CodeGenConnection,
      appId: string,
      appName: string
   ): Promise<void> {
      const defaults = configInfo.newSchemaDefaults.ApplicationRoleDefaults;
      if (!defaults?.AutoAddRolesForNewApplications) {
         return;
      }

      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      for (const roleDef of defaults.Roles) {
         const role = md.Roles.find(
            r => r.Name.trim().toLowerCase() === roleDef.RoleName.trim().toLowerCase()
         );
         if (role) {
            // Guard on the (ApplicationID, RoleID) unique key so the emitted migration is idempotent.
            // This covers BOTH re-running the block after drop-schema (which leaves ApplicationRole rows
            // intact) AND the collision with the Integration role that manageMetadata recreates
            // out-of-band — either path would otherwise violate UQ_ApplicationRole_App_Role.
            const roleCheckQuery = `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'ApplicationRole')} WHERE ${this.qi('ApplicationID')} = '${appId}' AND ${this.qi('RoleID')} = '${role.ID}'`;
            const roleInsert = `INSERT INTO ${this.qs(MjCoreSchema(), 'ApplicationRole')}
                                 (${this.qi('ApplicationID')}, ${this.qi('RoleID')}, ${this.qi('CanAccess')}, ${this.qi('CanAdmin')}) VALUES
                                 ('${appId}', '${role.ID}', ${this.boolLit(roleDef.CanAccess)}, ${this.boolLit(roleDef.CanAdmin)})`;
            const sSQLInsert = this.conditionalInsert(roleCheckQuery, roleInsert);
            await this.logSQLAndExecute(pool, sSQLInsert, `Adding role ${roleDef.RoleName} to application ${appName}`);
         } else {
            LogError(`Unable to find Role '${roleDef.RoleName}' for application ${appName}`);
         }
      }
   }

   protected async applicationExists(pool: CodeGenConnection, applicationName: string): Promise<boolean>{
      const sSQL: string = `SELECT ID FROM ${this.qs(MjCoreSchema(), 'Application')} WHERE Name = '${applicationName}'`;
      const resultResult = await this.runQuery(pool, sSQL);
      const result = resultResult.recordset;
      return result && result.length > 0 ? result[0].ID.length > 0 : false;
   }

   protected async getApplicationIDForSchema(pool: CodeGenConnection, schemaName: string): Promise<string[] | null>{
      // get all the apps each time from DB as we might be adding, don't use Metadata here for that reason
      const sSQL: string = `SELECT ID, Name, SchemaAutoAddNewEntities FROM ${this.qs(MjCoreSchema(), 'vwApplications')}`;
      const resultResult = await this.runQuery(pool, sSQL);
      const result = resultResult.recordset;

      if (!result || result.length === 0) {
         // no applications found, return null
         return null;
      }
      else {
         const apps = result.filter((a: ApplicationInfo) =>  {
            if (a.SchemaAutoAddNewEntities && a.SchemaAutoAddNewEntities.length > 0) {
               const schemas = a.SchemaAutoAddNewEntities.split(",");
               if (schemas && schemas.length > 0) {
                  return schemas.find((s: string) => s.trim().toLowerCase() === schemaName.trim().toLowerCase());
               }
            }
         });
         return apps.map((a: ApplicationInfo) => a.ID);
      }
   }

   /**
    * Adds a newly created entity to the application(s) that match its schema name.
    * If no application exists for the schema and config allows it, creates one. The lookup and
    * create run on every call, so a create that failed for an earlier entity is retried (#4034).
    * When the application is created after other entities of the schema already exist, those that
    * are in no application are linked to it as well.
    * Shared by table-backed, virtual and materialized-query entity creation.
    */
   protected async addEntityToApplicationForSchema(
      pool: CodeGenConnection,
      entityId: string,
      entityName: string,
      schemaName: string,
      currentUser: UserInfo
   ): Promise<void> {
      let apps = await this.getApplicationIDForSchema(pool, schemaName);
      let createdAppID: string | null = null;

      // If no app exists and config says to create one for new schemas, create it
      if ((!apps || apps.length === 0) && configInfo.newSchemaDefaults.CreateNewApplicationWithSchemaName) {
         const appUUID = this.createNewUUID();
         createdAppID = await this.createNewApplication(pool, appUUID, schemaName, schemaName, currentUser);
         if (createdAppID) {
            apps = [createdAppID];
            const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
            await md.Refresh();
         } else {
            LogError(`   >>>> ERROR: Unable to create new application for schema ${schemaName}`);
         }
      }

      if (apps && apps.length > 0) {
         if (configInfo.newEntityDefaults.AddToApplicationWithSchemaName) {
            for (const appUUID of apps) {
               const sSQLInsert = `INSERT INTO ${this.qs(MjCoreSchema(), 'ApplicationEntity')}
                                    (${this.qi('ApplicationID')}, ${this.qi('EntityID')}, ${this.qi('Sequence')}, ${this.qi('__mj_CreatedAt')}, ${this.qi('__mj_UpdatedAt')}) VALUES
                                    ('${appUUID}', '${entityId}', (SELECT COALESCE(MAX(${this.qi('Sequence')}),0)+1 FROM ${this.qs(MjCoreSchema(), 'ApplicationEntity')} WHERE ${this.qi('ApplicationID')} = '${appUUID}'), ${this.utcNow()}, ${this.utcNow()})`;
               await this.logSQLAndExecute(pool, sSQLInsert, `SQL generated to add entity ${entityName} to application ID: '${appUUID}'`);
            }
            if (createdAppID) {
               await this.linkUnassignedSchemaEntitiesToApplication(pool, createdAppID, schemaName);
            }
         }
      } else {
         LogWarning(`   >>>> WARNING: Unable to add new entity ${entityName} to an application because no Application has SchemaAutoAddNewEntities='${schemaName}'. To fix this, update an existing Application record or create a new one with SchemaAutoAddNewEntities='${schemaName}'.`);
      }
   }

   /**
    * Links every entity of `schemaName` that is in no application to `appID`, numbering them after
    * the application's current last Sequence in entity-name order. Called when a schema's
    * application is created after some of its entities, e.g. after an earlier create failed or
    * while CreateNewApplicationWithSchemaName was off. Emits nothing when there is nothing to link.
    */
   protected async linkUnassignedSchemaEntitiesToApplication(pool: CodeGenConnection, appID: string, schemaName: string): Promise<void> {
      const entityTable = this.qs(MjCoreSchema(), 'Entity');
      const appEntityTable = this.qs(MjCoreSchema(), 'ApplicationEntity');
      const unassigned = `FROM ${entityTable} e
                          WHERE e.${this.qi('SchemaName')} = '${schemaName}'
                            AND NOT EXISTS (SELECT 1 FROM ${appEntityTable} ae WHERE ae.${this.qi('EntityID')} = e.${this.qi('ID')})`;
      const countResult = await this.runQuery(pool, `SELECT COUNT(*) AS ${this.qi('Count')} ${unassigned}`);
      // PG returns COUNT(*) as bigint, which the pg driver delivers as a string
      const count = Number(countResult.recordset?.[0]?.Count ?? 0);
      if (count === 0) {
         return;
      }
      const sSQL = `INSERT INTO ${appEntityTable}
                       (${this.qi('ApplicationID')}, ${this.qi('EntityID')}, ${this.qi('Sequence')}, ${this.qi('__mj_CreatedAt')}, ${this.qi('__mj_UpdatedAt')})
                    SELECT ${this.uuidLit(appID)}, e.${this.qi('ID')},
                       (SELECT COALESCE(MAX(${this.qi('Sequence')}),0) FROM ${appEntityTable} WHERE ${this.qi('ApplicationID')} = ${this.uuidLit(appID)}) + ROW_NUMBER() OVER (ORDER BY e.${this.qi('Name')}),
                       ${this.utcNow()}, ${this.utcNow()}
                    ${unassigned}`;
      await this.logSQLAndExecute(pool, sSQL, `SQL generated to add the ${count} existing entities of schema ${schemaName} that are in no application to application ID: '${appID}'`);
      logStatus(`   Linked ${count} existing ${schemaName} entities to the schema's new application`);
   }

   /**
    * INSERT for one `EntityPermission` row, skipped when a row already exists for that
    * (EntityID, RoleID, Type).
    *
    * The guard is not defensive tidiness — `EntityPermission` carries a UNIQUE constraint on those
    * three columns (`UQ_EntityPermission_EntityID_RoleID_Type`), so an unguarded INSERT is a failed
    * CodeGen run rather than a duplicate row. All three call sites are "grant the configured default
    * permissions", which is naturally re-entrant: an entity re-detected as new, or a second CodeGen
    * pass over the same entity, reaches them again. Before the constraint existed this silently
    * accumulated duplicates — a live database showed one (entity, role) pair with rows created three
    * years apart, and pairs whose verb flags disagreed.
    *
    * `Type` is written explicitly rather than left to the column default so the row being inserted
    * and the row being tested for are keyed identically; a default that changed later would
    * otherwise put them out of step. Expressed as INSERT ... SELECT ... WHERE NOT EXISTS, which is
    * valid on both SQL Server and PostgreSQL, so no provider branch is needed.
    */
   protected buildEntityPermissionInsertSQL(
      entityId: string,
      roleId: string,
      canRead: boolean,
      canCreate: boolean,
      canUpdate: boolean,
      canDelete: boolean
   ): string {
      const table = this.qs(MjCoreSchema(), 'EntityPermission');
      const entityLit = this.uuidLit(entityId);
      const roleLit = this.uuidLit(roleId);
      return `INSERT INTO ${table}
                (${this.qi('EntityID')}, ${this.qi('RoleID')}, ${this.qi('Type')}, ${this.qi('CanRead')}, ${this.qi('CanCreate')}, ${this.qi('CanUpdate')}, ${this.qi('CanDelete')}, ${this.qi('__mj_CreatedAt')}, ${this.qi('__mj_UpdatedAt')})
              SELECT ${entityLit}, ${roleLit}, 'Allow', ${this.boolLit(canRead)}, ${this.boolLit(canCreate)}, ${this.boolLit(canUpdate)}, ${this.boolLit(canDelete)}, ${this.utcNow()}, ${this.utcNow()}
              WHERE NOT EXISTS (
                SELECT 1 FROM ${table}
                WHERE ${this.qi('EntityID')} = ${entityLit} AND ${this.qi('RoleID')} = ${roleLit} AND ${this.qi('Type')} = 'Allow'
              )`;
   }

   /**
    * Resolves the effective default entity permissions for a new entity in the given schema.
    * Matches `newEntityDefaults.PermissionDefaultsBySchema` case-insensitively (expanding
    * `${mj_core_schema}`) and falls back to `newEntityDefaults.PermissionDefaults` for any
    * omitted field or unmatched schema.
    */
   protected resolvePermissionDefaultsForSchema(schemaName?: string): {
      AutoAddPermissionsForNewEntities: boolean;
      Permissions: EntityPermission[];
   } {
      const defaults = configInfo.newEntityDefaults;
      const globalDefaults = defaults.PermissionDefaults;
      const globalAutoAdd = globalDefaults?.AutoAddPermissionsForNewEntities ?? false;
      const globalPermissions = globalDefaults?.Permissions ?? [];
      const normalizedTarget = schemaName?.trim().toLowerCase() ?? '';
      if (!normalizedTarget) {
         return {
            AutoAddPermissionsForNewEntities: globalAutoAdd,
            Permissions: globalPermissions,
         };
      }
      const overrides = defaults.PermissionDefaultsBySchema ?? [];
      const match = overrides.find(entry => {
         const trimmed = entry.SchemaName?.trim() ?? '';
         const candidate = trimmed.toLowerCase() === '${mj_core_schema}'
            ? MjCoreSchema().trim().toLowerCase()
            : trimmed.toLowerCase();
         return candidate === normalizedTarget;
      });
      if (!match) {
         return {
            AutoAddPermissionsForNewEntities: globalAutoAdd,
            Permissions: globalPermissions,
         };
      }
      return {
         AutoAddPermissionsForNewEntities: match.AutoAddPermissionsForNewEntities ?? globalAutoAdd,
         Permissions: match.Permissions ?? globalPermissions,
      };
   }

   /**
    * Adds default permissions for a newly created entity based on config settings,
    * honoring per-schema overrides in `newEntityDefaults.PermissionDefaultsBySchema`.
    * Shared by both table-backed entity creation and virtual entity creation.
    */
   protected async addDefaultPermissionsForEntity(
      pool: CodeGenConnection,
      entityId: string,
      entityName: string,
      schemaName?: string,
      md?: Metadata
   ): Promise<void> {
      const permissionDefaults = this.resolvePermissionDefaultsForSchema(schemaName);
      if (!permissionDefaults.AutoAddPermissionsForNewEntities) {
         return;
      }

      const metadata = md ?? new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      for (const p of permissionDefaults.Permissions) {
         const RoleID = metadata.Roles.find(r => r.Name.trim().toLowerCase() === p.RoleName.trim().toLowerCase())?.ID;
         if (RoleID) {
            const sSQLInsert = this.buildEntityPermissionInsertSQL(entityId, RoleID, p.CanRead, p.CanCreate, p.CanUpdate, p.CanDelete);
            await this.logSQLAndExecute(pool, sSQLInsert, `SQL generated to add permission for entity ${entityName} for role ${p.RoleName}`);
         } else {
            LogError(`   >>>> ERROR: Unable to find Role ID for role ${p.RoleName} to add permissions for entity ${entityName}`);
         }
      }
   }

   /**
    * RLS-safety assessment for a QUERY materialization, shared by the mint-time gate and the per-run drift
    * re-check (plan §6.2 / §10). A materialized query entity does NOT inherit its source entities' row-level
    * security, so it is only safe to serve an unscoped snapshot when we can PROVE no source is RLS-protected.
    * Fails closed (returns `{ safe:false }`) on three conditions, in order of decreasing severity of what we
    * cannot prove:
    *  1. **No provenance** — zero linked source entities (raw SQL / un-analyzed query): we cannot inspect any
    *     source's RLS, so we cannot prove safety.
    *  2. **Unresolvable link** — a linked EntityID that doesn't resolve to a known `EntityInfo`: if it secretly
    *     carried a read RLS filter we'd never see it.
    *  3. **Row-restricted source** — any resolved source protected by role RLS *or* an API-key row filter (see
    *     {@link entityHasRowLevelRestriction}; the API-key layer matters because such an entity carries no
    *     `ReadRLSFilterID`, and the minted entity's NEW EntityID would not match the key's EntityID binding).
    * Over-restriction here is harmless (the query stays live-only, or an existing materialization is held); the
    * reverse — serving a protected source's rows unscoped — is the leak this guard exists to prevent.
    */
   protected assessQuerySourceRLSSafety(md: Metadata, sourceEntityIds: string[], sql?: string): { safe: boolean; reason?: string } {
      if (sourceEntityIds.length === 0) {
         return { safe: false, reason: 'no source-entity provenance is recorded (its QueryEntity links are empty), so RLS-safety cannot be verified' };
      }
      const resolved = sourceEntityIds.map((id) => ({ id, entity: md.EntityByID(id) }));
      const unresolved = resolved.filter((x) => !x.entity);
      if (unresolved.length > 0) {
         return { safe: false, reason: `${unresolved.length} source-entity link(s) [${unresolved.map((u) => u.id).join(', ')}] do not resolve to a known entity, so their RLS status can't be verified` };
      }
      const rlsProtected = resolved
         .map((x) => x.entity as EntityInfo)
         .filter((e) => this.entityHasRowLevelRestriction(e));
      if (rlsProtected.length > 0) {
         const names = rlsProtected.map((e) => `"${e.Name}"`).join(', ');
         return { safe: false, reason: `source entit${rlsProtected.length === 1 ? 'y' : 'ies'} ${names} ${rlsProtected.length === 1 ? 'is' : 'are'} read-RLS-protected (role RLS and/or an API-key row filter), and a materialized query entity does NOT inherit source row restrictions (plan §6.2)` };
      }
      // P1 hardening — catch RLS sources the LINKER MISSED. The checks above inspect only the LINKED sources
      // (vwQueryEntities); a source reached via a wrapping view / CTE / function / aliased columns that
      // query-analysis under-linked would be invisible to them. Parse the query SQL directly, map each table ref
      // to an entity, and fail closed if a referenced entity is read-RLS-protected but NOT in the linked set —
      // the precise leak (an unverified RLS source). An unlinked NON-RLS table is not a leak, so it doesn't trip
      // this (avoids over-refusing legitimate materializations). Parse failure is ignored (the linked-only checks
      // above still stand); only a POSITIVE detection of an unlinked RLS source refuses.
      if (sql && sql.trim().length > 0) {
         const linkedSet = new Set(sourceEntityIds.map((id) => id.trim().toLowerCase()));
         let refs: { SchemaName?: string; TableName?: string }[] = [];
         try { refs = SQLParser.ExtractTableRefs(sql, this.dialect) ?? []; } catch { refs = []; }
         // CTE self-references are emitted by ExtractTableRefs as unqualified (dbo-defaulted) refs, but they are
         // NOT base-table sources. Since findEntityByBaseObject now falls back to a schema-agnostic name match for
         // unqualified refs (to catch under-linked __mj/app-schema sources), a CTE that happens to share an
         // entity's base-table name would otherwise be misread as an under-linked source and over-refuse. Collect
         // the CTE names and skip any unqualified ref that matches one. (Parse failure → no exclusion; the guard
         // still fails closed, only slightly more conservatively.)
         const cteNames = new Set<string>();
         try {
            // Extract each CTE's name from its "name AS (...)" definition. Handle all three quotings SQLParser can
            // emit ([bracket], "double-quote", bare) plus an optional column list — mirroring the parser's own CTE
            // header regex. A missed name only means a (safe) over-refusal, but bracket names are the common T-SQL
            // form, so cover them.
            for (const def of SQLParser.ExtractCTEs(sql, this.dialect)?.CTEDefinitions ?? []) {
               const m = /^\s*(?:\[([^\]]+)\]|"([^"]+)"|([A-Za-z_][\w$]*))\s*(?:\([^)]*\))?\s+AS\b/i.exec(def);
               const name = m?.[1] ?? m?.[2] ?? m?.[3];
               if (name) cteNames.add(name.trim().toLowerCase());
            }
         } catch { /* no CTE exclusion available — guard stays fail-closed */ }
         for (const ref of refs) {
            if (!ref.TableName) continue;
            const refSchema = (ref.SchemaName ?? '').trim().toLowerCase();
            // Skip CTE self-references (only unqualified / dbo-defaulted refs can be a CTE name).
            if (this.isUnqualifiedRefSchema(refSchema) && cteNames.has(ref.TableName.trim().toLowerCase())) continue;
            // Refuse ANY under-linked entity source, not only RLS-protected ones. Both the RLS-safety check above
            // AND the read-grant role intersection (addMaterializedQueryEntityPermissions) are computed over the
            // LINKED set only, so a source query-analysis did NOT link is invisible to both: an RLS source would
            // leak its rows unscoped, and a merely CanRead-restricted (non-RLS) source would let the minted
            // entity's read grant exceed "can read every source" — a privilege escalation. A parsed ref maps to an
            // entity when it IS that entity's base view/table; derived-table aliases map to nothing, and CTE
            // self-references are excluded above, so a mapped-but-unlinked source is genuine under-linking and
            // refusing is correct; over-refusal is harmless (the query stays live-only — link the source via full
            // query analysis, or use a base-view materialization which inherits source read access).
            // Consider ALL candidate entities the ref can map to and fail closed if ANY is unlinked: an unqualified
            // ref is schema-ambiguous (the parser collapses it to 'dbo'), so a same-base-name entity in another
            // schema could be the true referent — picking only the first match could silently pass an unlinked one.
            const candidates = this.findEntitiesByBaseObject(md, ref.SchemaName, ref.TableName);
            const unlinked = candidates.find((e) => !linkedSet.has(e.ID.trim().toLowerCase()));
            if (unlinked) {
               const rlsNote = this.entityHasRowLevelRestriction(unlinked) ? ' row-restricted (role RLS and/or an API-key row filter)' : ' read-restricted';
               return { safe: false, reason: `query references${rlsNote} source "${unlinked.Name}" (${ref.SchemaName ?? ''}.${ref.TableName}) that query-analysis did NOT link — an unscoped snapshot cannot prove its per-source read access is honored (P1 under-linking guard)` };
            }
         }
      }
      return { safe: true };
   }

   /** Maps a physical (schema, table/view) reference to the MJ entities backed by it — by BaseView or BaseTable,
    *  case/whitespace-insensitive. Returns ALL candidates so the P1 guard can fail closed on an AMBIGUOUS ref.
    *  Resolution: an explicit, non-default schema yields only that schema's exact matches; an empty schema OR the
    *  parser-default schema (`'dbo'`, or `'public'` on PostgreSQL) — which {@link SQLParser.ExtractTableRefs} assigns to every UNQUALIFIED ref, while MJ
    *  core/app entities live in `__mj`/app schemas (never `dbo`) — is treated as unqualified and yields every
    *  schema-agnostic name match. That way an unqualified reference to a `__mj`/app-schema entity is still caught,
    *  and a same-base-name collision across schemas surfaces every candidate rather than just the first (so the
    *  guard refuses if any of them is under-linked). Used by the P1 under-linking guard. */
   protected findEntitiesByBaseObject(md: Metadata, schema: string | undefined, table: string): EntityInfo[] {
      const t = table.trim().toLowerCase();
      const s = (schema ?? '').trim().toLowerCase();
      const nameMatch = (e: EntityInfo): boolean => {
         const bv = (e.BaseView ?? '').trim().toLowerCase();
         const bt = (e.BaseTable ?? '').trim().toLowerCase();
         return bv === t || bt === t;
      };
      if (!this.isUnqualifiedRefSchema(s)) {
         // Explicit, non-default schema → only that schema's entity qualifies (no cross-schema ambiguity).
         return md.Entities.filter((e) => (e.SchemaName ?? '').trim().toLowerCase() === s && nameMatch(e));
      }
      // Empty schema / parser-default schema (i.e. UNQUALIFIED) → every name match across schemas is a candidate.
      return md.Entities.filter(nameMatch);
   }

   /** Whether a parsed table ref's schema (lower case) can stand for an unqualified name: empty, `dbo`, or the
    *  platform's default schema (`public` on PostgreSQL), which {@link SQLParser.ExtractTableRefs} fills in for
    *  every unqualified ref. Reading such a ref as unqualified widens the candidate set, the fail-closed direction. */
   protected isUnqualifiedRefSchema(schema: string): boolean {
      const platformDefault = (this.dialect.Grammar.DefaultSchema ?? '').toLowerCase();
      return schema === '' || schema === 'dbo' || (platformDefault !== '' && schema === platformDefault);
   }

   /**
    * Grants read permissions to a newly-minted materialized QUERY entity scoped to the INTERSECTION of source
    * read access (C2). A precomputed snapshot has no per-row scoping, so a role may read it only if it can read
    * EVERY source entity — otherwise a user who cannot read a source could read its rows through the snapshot.
    * Starts from the same config-default role list as {@link addDefaultPermissionsForEntity} (never grants a
    * role the defaults wouldn't) and drops any role that lacks explicit read on every source. Always read-only
    * (the entity is a virtual entity with no CRUD sprocs). If the intersection is empty the entity receives no
    * role-based read grants — the fail-closed direction (§10); a human can grant read after review.
    */
   protected async addMaterializedQueryEntityPermissions(
      pool: CodeGenConnection,
      entityId: string,
      entityName: string,
      sourceEntities: EntityInfo[],
      schemaName?: string,
   ): Promise<void> {
      const permissionDefaults = this.resolvePermissionDefaultsForSchema(schemaName);
      if (!permissionDefaults.AutoAddPermissionsForNewEntities) {
         return;
      }
      // Fail-closed (C2): with no resolved source entities we cannot prove any role can read EVERY source, so
      // grant nothing. `sourceEntities.every(...)` is vacuously true on an empty array and would otherwise grant
      // read to every default role — the exact "read the snapshot without read on a source" leak this method
      // exists to prevent. Callers already refuse on empty provenance, but guard here too so the security
      // invariant holds in isolation, not only by a distant caller's gate.
      if (sourceEntities.length === 0) {
         logStatus(`    > Materialized entity "${entityName}": no resolved source entities — granting no role-based read (fail-closed).`);
         return;
      }
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const roleCanReadAllSources = (roleId: string): boolean =>
         sourceEntities.every((e) => e.Permissions.some((p) => UUIDsEqual(p.RoleID, roleId) && p.CanRead));
      for (const p of permissionDefaults.Permissions) {
         const roleId = md.Roles.find((r) => r.Name.trim().toLowerCase() === p.RoleName.trim().toLowerCase())?.ID;
         if (!roleId) {
            LogError(`   >>>> ERROR: Unable to find Role ID for role ${p.RoleName} to add permissions for materialized entity ${entityName}`);
            continue;
         }
         if (!p.CanRead || !roleCanReadAllSources(roleId)) {
            logStatus(`    > Materialized entity "${entityName}": role "${p.RoleName}" NOT granted read (it cannot read every source entity; the snapshot has no row-level scoping).`);
            continue;
         }
         const sSQLInsert = this.buildEntityPermissionInsertSQL(entityId, roleId, true, false, false, false);
         await this.logSQLAndExecute(pool, sSQLInsert, `SQL generated to add read permission for materialized entity ${entityName} for role ${p.RoleName}`);
      }
   }

   /**
    * Revokes read access on a minted materialized entity by setting `CanRead=0` on all its EntityPermission
    * rows (the __mj_UpdatedAt trigger stamps the timestamp). Used by the drift re-check when a query source
    * gains RLS after minting: the snapshot can no longer be safely served, so it is made unreadable until a
    * human authors protection. Non-destructive (rows are kept, just flipped) so the grant can be restored.
    */
   protected async revokeMaterializedEntityReadAccess(pool: CodeGenConnection, entityId: string, entityLabel: string, reason: string): Promise<void> {
      const sql = `UPDATE ${this.qs(MjCoreSchema(), 'EntityPermission')} SET ${this.qi('CanRead')}=${this.boolLit(false)} WHERE ${this.qi('EntityID')}='${entityId}' AND ${this.qi('CanRead')}=${this.boolLit(true)}`;
      await this.logSQLAndExecute(pool, sql, `Revoke read access on materialized entity "${entityLabel}" (${reason})`);
   }

   /**
    * ROLE-RLS LAYER ONLY — true if any of the entity's role permissions carries a non-empty `ReadRLSFilterID`.
    *
    * This is deliberately NOT a gate on its own, and no materialization gate may call it directly. MJ enforces
    * row restrictions in TWO layers (see `EntityInfo.GetEffectiveRowFilterWhereClause`, the sanctioned composer):
    * role RLS *and* API-key row filters, AND-composed. An entity bound ONLY by an API-key row filter carries no
    * `ReadRLSFilterID` at all, so a gate that stopped at this layer would judge it unprotected and fail OPEN —
    * minting a materialized entity with a NEW EntityID, which the API-key binding (which binds by EntityID) no
    * longer matches, handing a filtered principal a full unscoped snapshot of rows it cannot read live.
    *
    * `EntityInfo` exposes no user-free accessor for either layer (`GetEffectiveRowFilterWhereClause` needs a
    * session `UserInfo`, and CodeGen has no session), so the composition is done explicitly here — by
    * {@link entityHasRowLevelRestriction}, which is what every gate calls.
    */
   protected entityHasRowLevelSecurity(entity: EntityInfo): boolean {
      return ManageMetadataBase.EntityHasRoleReadRLS(entity);
   }

   /** Pure form of the role-RLS layer (see {@link entityHasRowLevelSecurity}). IO-free so it can be reused
    *  verbatim by the runtime refresher's equivalent gate. Deliberately WIDER than the runtime's own reader
    *  (`EntityInfo.GetUserRowLevelSecurityInfo` collects a filter only from an Allow row whose `CanRead` is
    *  set, since #4358): a leftover filter beside a cleared flag still counts as "protected" here, which errs
    *  conservative for a leak gate. */
   public static EntityHasRoleReadRLS(entity: EntityInfo): boolean {
      return entity.Permissions.some((p) => !!p.ReadRLSFilterID && p.ReadRLSFilterID.trim().length > 0);
   }

   /**
    * Per-run cache of the entity NAMES (trimmed + lowercased) that an API-KEY row filter
    * (`APIKeyScope.RowFilterID`) or an API-APPLICATION row ceiling (`APIApplicationScope.RowFilterID`) binds to.
    *
    * `'unknown'` — the INITIAL value — means "not loaded, or could not be enumerated", and makes
    * {@link entityHasRowLevelRestriction} treat EVERY entity as row-restricted. That is the fail-CLOSED
    * direction on purpose: refusing to materialize costs nothing (the entity/query stays live-only), while
    * materializing an entity whose API-key row filter we failed to see is the precise leak these gates exist to
    * prevent. Loaded by {@link loadAPIKeyRowFilterTargets} at the top of every materialization entry point.
    * `protected` (not `private`) so a unit-test seam can declare "this fixture configures no API-key row filters".
    */
   protected apiKeyRowFilterTargets: ReadonlySet<string> | 'unknown' = 'unknown';

   /**
    * THE row-restriction gate for materialization. True when the entity is protected by ANY row-level
    * restriction — role RLS **or** an API-key / API-application row filter — because a materialized snapshot
    * reproduces neither. Fails closed when the API-key layer could not be enumerated (see
    * {@link apiKeyRowFilterTargets}).
    */
   protected entityHasRowLevelRestriction(entity: EntityInfo): boolean {
      return ManageMetadataBase.EntityHasRowLevelRestriction(entity, this.apiKeyRowFilterTargets);
   }

   /**
    * Pure, IO-free core of {@link entityHasRowLevelRestriction} — the predicate any other layer (e.g. the
    * runtime `MaterializationRefresher`) should mirror, supplying the API-key target set however it can obtain
    * it. `'unknown'` for the target set ⇒ true (fail closed).
    */
   public static EntityHasRowLevelRestriction(entity: EntityInfo, apiKeyRowFilterTargets: ReadonlySet<string> | 'unknown'): boolean {
      if (ManageMetadataBase.EntityHasRoleReadRLS(entity)) return true;
      if (apiKeyRowFilterTargets === 'unknown') return true; // cannot prove the key layer is empty → fail closed
      return apiKeyRowFilterTargets.has((entity.Name ?? '').trim().toLowerCase());
   }

   /**
    * Loads {@link apiKeyRowFilterTargets} once per CodeGen run. Called at the top of every materialization entry
    * point, BEFORE any gate runs, so the gates never evaluate against an unloaded cache in production.
    *
    * Resolution rules (all biased fail-closed):
    *  - The `RowFilterID` column absent on a scope table ⇒ that binding layer cannot exist on this database
    *    (pre-v6 schema / the PostgreSQL parallel world) ⇒ contributes nothing. This is CORRECT, not fail-open.
    *  - A filtered rule's `ResourcePattern` must name ONE exact entity (enforced at rule save). Mappability is
    *    decided by {@link ResolveSingleEntityResourceTarget}, shared verbatim with the runtime refresher's
    *    identical gate; a rule it cannot resolve collapses the whole set to `'unknown'` — every entity is then
    *    treated as restricted.
    *  - Any error enumerating the rules ⇒ `'unknown'` (never a silently-empty set).
    * Permission type is deliberately NOT narrowed to `Read`: mapping a scope rule to a permission type requires
    * the APIScope path taxonomy that lives outside CodeGen, and over-restriction here is harmless.
    */
   protected async loadAPIKeyRowFilterTargets(pool: CodeGenConnection): Promise<void> {
      if (this.apiKeyRowFilterTargets !== 'unknown') return; // already loaded this run
      try {
         const targets = new Set<string>();
         for (const table of ['APIKeyScope', 'APIApplicationScope']) {
            if (!(await this.columnExistsInCoreSchema(pool, table, 'RowFilterID'))) continue;
            const res = await this.runQuery(
               pool,
               `SELECT DISTINCT ${this.qi('ResourcePattern')} AS ResourcePattern FROM ${this.qs(MjCoreSchema(), table)} WHERE ${this.qi('RowFilterID')} IS NOT NULL`,
            );
            for (const row of res.recordset ?? []) {
               const r = row as CodeGenQueryRow;
               const pattern = ((r.ResourcePattern ?? r.resourcepattern) as string | null) ?? '';
               // The mappability rule is SHARED with the runtime refresher's identical gate
               // (ResolveSingleEntityResourceTarget in @memberjunction/global) rather than copied. The two
               // gates must agree exactly: a copy that drifts open here silently re-opens the leak the
               // runtime gate closes, and vice versa — with nothing in the build to notice.
               const target = ResolveSingleEntityResourceTarget(pattern);
               if (target === null) {
                  logError(
                     `    > API-key row-filter enumeration: a filtered scope rule in ${table} has an unmappable ResourcePattern ` +
                     `("${pattern.trim()}") — it cannot be resolved to a single entity, so EVERY entity is treated as row-restricted ` +
                     `for materialization this run (fail closed). Fix the rule to name one exact entity.`,
                  );
                  this.apiKeyRowFilterTargets = 'unknown';
                  return;
               }
               targets.add(target);
            }
         }
         this.apiKeyRowFilterTargets = targets;
      } catch (err) {
         this.apiKeyRowFilterTargets = 'unknown';
         logError(
            `    > API-key row-filter enumeration FAILED — every entity will be treated as row-restricted for materialization ` +
            `this run (fail closed): ${err instanceof Error ? err.message : String(err)}`,
         );
      }
   }

   /**
    * THE cached INFORMATION_SCHEMA column-existence probe against the MJ core schema — cross-platform, and
    * cached for the run (the schema cannot change mid-run). Every column gate in this class routes through
    * it: {@link entityHasExternalDataSourceColumn}, {@link queryHasExternalDataSourceColumn},
    * {@link queryHasIsMaterializedColumn} and {@link loadAPIKeyRowFilterTargets} are each a one-line call,
    * so a new gate has no reason to hand-roll a fourth copy of the same query and its own cache field.
    */
   private _coreSchemaColumnExists = new Map<string, boolean>();
   protected async columnExistsInCoreSchema(pool: CodeGenConnection, table: string, column: string): Promise<boolean> {
      const key = `${table}.${column}`.toLowerCase();
      const cached = this._coreSchemaColumnExists.get(key);
      if (cached !== undefined) return cached;
      const sql = `SELECT COUNT(*) AS ColExists FROM INFORMATION_SCHEMA.COLUMNS ` +
                  `WHERE TABLE_SCHEMA = '${MjCoreSchema()}' AND TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'`;
      const result = await this.runQuery(pool, sql);
      const row = (result.recordset?.[0] ?? {}) as Record<string, unknown>;
      const cnt = row.ColExists ?? row.colexists ?? 0;
      const exists = Number(cnt) > 0;
      this._coreSchemaColumnExists.set(key, exists);
      return exists;
   }

   /**
    * Leak-2 (C2 ongoing): re-narrows a minted materialized QUERY entity's read grants to the CURRENT source-read
    * intersection. The mint-time grant ({@link addMaterializedQueryEntityPermissions}) is computed once; if a role
    * later LOSES plain `CanRead` on a source, its grant on the snapshot must be revoked too — otherwise it keeps
    * reading snapshot rows it can no longer read live. Called from the drift pass on every codegen run. Only ever
    * REVOKES (the safe direction); re-granting a role that regained access is a human decision after review.
    * Returns the number of grants revoked.
    */
   protected async reconcileMaterializedQueryEntityReadGrants(
      pool: CodeGenConnection,
      entityId: string,
      entityLabel: string,
      sourceEntities: EntityInfo[],
   ): Promise<number> {
      if (sourceEntities.length === 0) return 0; // no sources to intersect against — the RLS/empty gate handles this
      const roleCanReadAllSources = (roleId: string): boolean =>
         sourceEntities.every((e) => e.Permissions.some((p) => UUIDsEqual(p.RoleID, roleId) && p.CanRead));
      const grants = await this.runQuery(
         pool,
         `SELECT ${this.qi('RoleID')} FROM ${this.qs(MjCoreSchema(), 'EntityPermission')} WHERE ${this.qi('EntityID')}='${entityId}' AND ${this.qi('CanRead')}=${this.boolLit(true)}`,
      );
      let revoked = 0;
      for (const g of grants.recordset) {
         const roleId = (g as CodeGenQueryRow).RoleID as string | null;
         if (!roleId) continue;
         if (!roleCanReadAllSources(roleId)) {
            await this.logSQLAndExecute(
               pool,
               `UPDATE ${this.qs(MjCoreSchema(), 'EntityPermission')} SET ${this.qi('CanRead')}=${this.boolLit(false)} WHERE ${this.qi('EntityID')}='${entityId}' AND ${this.qi('RoleID')}='${roleId}' AND ${this.qi('CanRead')}=${this.boolLit(true)}`,
               `Narrow read grant on materialized entity "${entityLabel}": role ${roleId} can no longer read every source (C2 intersection re-narrowed)`,
            );
            revoked++;
         }
      }
      return revoked;
   }

   /**
    * Pick an entity name that is actually free, disambiguating with the schema name and, if
    * that is still taken, a counter.
    *
    * Entity names are generated from the table name with trailing discriminators stripped, so
    * distinct tables routinely generate the SAME name — NetSuite's customlist72, customlist74,
    * customlist160, customlist436, customlist534 and customlist873 all generate "Custom Lists".
    *
    * The previous logic appended the schema suffix ONCE and assumed the result was unique. It
    * is not: the first table took "Custom Lists", and every table after it appended the same
    * "__netsuite" and produced the identical "Custom Lists__netsuite". The second was a
    * duplicate-key failure on UQ_Entity_Name and the rest were never created — a silent loss of
    * 8 entities on one NetSuite tenant, reported only as repeated identical INSERT errors.
    *
    * Comparison is case-INSENSITIVE on both sides, matching UQ_Entity_Name's collation. The old
    * in-run check used an exact `===` while the metadata check beside it lowercased, so two
    * names differing only in case read as free and then collided on INSERT.
    *
    * @param desiredName the generated name to place
    * @param schemaName  schema, used for the first disambiguation step
    * @param takenNames  every name already spoken for — existing metadata AND names claimed
    *                    earlier in this run (which are not in metadata yet)
    * @returns the free name and the suffix used to reach it ('' when the name was already free)
    */
   public ResolveUniqueEntityName(
      desiredName: string,
      schemaName: string,
      takenNames: string[]
   ): { name: string; suffix: string } {
      const taken = new Set(
         [...takenNames, ...ManageMetadataBase.newEntityList].map(n => n.toLowerCase())
      );
      const isTaken = (candidate: string) => taken.has(candidate.toLowerCase());

      if (!isTaken(desiredName)) {
         return { name: desiredName, suffix: '' };
      }

      let suffix = '__' + schemaName;
      let name = desiredName + suffix;

      // Bounded: thousands of tables collapsing to one name is a naming problem no suffix can
      // fix, and looping forever would hide it. Let the INSERT fail loudly instead.
      const maxAttempts = 1000;
      let attempt = 2;
      while (isTaken(name) && attempt <= maxAttempts) {
         suffix = `__${schemaName}_${attempt}`;
         name = desiredName + suffix;
         attempt++;
      }
      return { name, suffix };
   }

   /** @deprecated Use {@link ResolveUniqueEntityName}. */
   public resolveUniqueEntityName(
      desiredName: string,
      schemaName: string,
      takenNames: string[]
   ): { name: string; suffix: string } {
      return this.ResolveUniqueEntityName(desiredName, schemaName, takenNames);
   }

   /**
    * INSERT for a config-declared virtual entity's Entity row. Logged rather than a stored-procedure
    * call so the CodeGen_Run capture replays it with the same ID on every database, exactly like
    * table-backed entities. Column set and flags match spCreateVirtualEntity, plus Description.
    */
   protected buildVirtualEntityInsertSQL(entityId: string, entityName: string, viewSchema: string, viewName: string, description: string | null): string {
      const q = (name: string) => this.qi(name);
      const lit = (value: string) => `'${EscapeSQLString(value)}'`;
      return `INSERT INTO ${this.qs(MjCoreSchema(), 'Entity')} (
         ${q('ID')}, ${q('Name')}, ${q('Description')}, ${q('BaseTable')}, ${q('BaseView')}, ${q('SchemaName')},
         ${q('VirtualEntity')}, ${q('IncludeInAPI')}, ${q('AllowCreateAPI')}, ${q('AllowUpdateAPI')}, ${q('AllowDeleteAPI')},
         ${q('AllowRecordMerge')}, ${q('TrackRecordChanges')}, ${q('__mj_CreatedAt')}, ${q('__mj_UpdatedAt')}
      ) VALUES (
         ${this.uuidLit(entityId)}, ${lit(entityName)}, ${description ? lit(description) : 'NULL'}, ${lit(viewName)}, ${lit(viewName)}, ${lit(viewSchema)},
         ${this.boolLit(true)}, ${this.boolLit(true)}, ${this.boolLit(false)}, ${this.boolLit(false)}, ${this.boolLit(false)},
         ${this.boolLit(false)}, ${this.boolLit(false)}, ${this.utcNow()}, ${this.utcNow()}
      )`;
   }

   /**
    * Seeds the first configured key column before the view-column sync runs, so the sync sees a key
    * and does not promote the first view column. Type is a placeholder the sync replaces.
    */
   protected buildVirtualEntityPlaceholderPKSQL(fieldId: string, entityId: string, pkFieldName: string, singleColumnPrimaryKey: boolean): string {
      const q = (name: string) => this.qi(name);
      const { wantPrimaryKey, wantUnique } = this.resolvePrimaryKeyFlags(true, singleColumnPrimaryKey);
      return `INSERT INTO ${this.qs(MjCoreSchema(), 'EntityField')} (
         ${q('ID')}, ${q('EntityID')}, ${q('Sequence')}, ${q('Name')}, ${q('IsPrimaryKey')}, ${q('IsUnique')}, ${q('AllowsNull')}, ${q('Type')},
         ${q('__mj_CreatedAt')}, ${q('__mj_UpdatedAt')}
      ) VALUES (
         ${this.uuidLit(fieldId)}, ${this.uuidLit(entityId)}, ${this.applyTimeEntityFieldSequenceSQL(entityId)}, '${EscapeSQLString(pkFieldName)}',
         ${this.boolLit(wantPrimaryKey)}, ${this.boolLit(wantUnique)}, ${this.boolLit(false)}, 'int', ${this.utcNow()}, ${this.utcNow()}
      )`;
   }

   /**
    * Returns the creation-time attribute overrides declared for one table in the additionalSchemaInfo
    * `Entities` array (matched case-insensitively on SchemaName + BaseTable).
    *
    * Applying these at creation — not only in the later {@link processEntityConfigs} pass — matters
    * for flags CodeGen acts on in the same run. The clearest case is `TrackRecordChanges`:
    * `ensureCreatedAtUpdatedAtFieldsExist` runs before `processEntityConfigs`, so a table declared
    * `TrackRecordChanges: false` used to receive `__mj_CreatedAt` / `__mj_UpdatedAt` columns on its
    * first CodeGen run anyway.
    *
    * Only the attributes in {@link EntityInfo.ConfigurableAtCreationAttributes} are returned, and only with a value of the right type
    * (boolean, or number for `UserViewMaxRows`); anything else is left to `processEntityConfigs`.
    */
   protected resolveCreationTimeEntityConfig(schemaName: string, tableName: string): Partial<Record<EntityConfigurableAtCreationAttribute, boolean | number>> {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return {};
      const match = this.extractEntitiesFromConfig(config).find(ec =>
         ec.SchemaName.trim().toLowerCase() === schemaName.trim().toLowerCase() &&
         ec.BaseTable.trim().toLowerCase() === tableName.trim().toLowerCase());
      if (!match) return {};

      const overrides: Partial<Record<EntityConfigurableAtCreationAttribute, boolean | number>> = {};
      for (const attr of EntityInfo.ConfigurableAtCreationAttributes) {
         const value = match[attr];
         if (attr === 'UserViewMaxRows' ? typeof value === 'number' : typeof value === 'boolean') {
            overrides[attr] = value as boolean | number;
         }
      }
      return overrides;
   }

   /**
    * Whether CodeGen should grant the default role permissions (`newEntityDefaults.PermissionDefaults`)
    * when it creates the entity for this table. A per-table `Entities` entry may set
    * `"AutoAddPermissions": false` for a table that only server code may touch; the entity is then
    * created with no role permissions at all. Anything other than the boolean `false` keeps the default.
    */
   protected resolveCreationTimeAutoAddPermissions(schemaName: string, tableName: string): boolean {
      const config = ManageMetadataBase.getSoftPKFKConfig();
      if (!config) return true;
      const match = this.extractEntitiesFromConfig(config).find(ec =>
         ec.SchemaName.trim().toLowerCase() === schemaName.trim().toLowerCase() &&
         ec.BaseTable.trim().toLowerCase() === tableName.trim().toLowerCase());
      return match?.AutoAddPermissions !== false;
   }

   protected createNewEntityInsertSQL(newEntityUUID: string, newEntityName: string, newEntity: any, newEntitySuffix: string, newEntityDisplayName: string | null): string {
      const newEntityDefaults = configInfo.newEntityDefaults;
      const overrides = this.resolveCreationTimeEntityConfig(newEntity.SchemaName, newEntity.TableName);
      const newEntityDescriptionEscaped = newEntity.EntityDescription ? `'${newEntity.EntityDescription.replace(/'/g, "''")}'` : null;
      const q = (name: string) => this.qi(name);

      // Effective value for each optional flag: per-table config first, then the global default.
      // `undefined` leaves the column out of the INSERT so the table default applies.
      const flag = (attr: EntityConfigurableAtCreationAttribute, globalDefault: boolean | number | undefined): boolean | number | undefined =>
         overrides[attr] !== undefined ? overrides[attr] : globalDefault;
      const literal = (value: boolean | number): string => typeof value === 'boolean' ? this.boolLit(value) : String(value);

      const columns: Array<[string, string]> = [
         ['IncludeInAPI', literal(flag('IncludeInAPI', true) as boolean)],
         ['AllowUserSearchAPI', literal(flag('AllowUserSearchAPI', newEntityDefaults.AllowUserSearchAPI ?? true) as boolean)],
         ['AllowCaching', literal(flag('AllowCaching', this.resolveAllowCachingForSchema(newEntity.SchemaName)) as boolean)],
      ];
      const optional: Array<[EntityConfigurableAtCreationAttribute, boolean | number | undefined]> = [
         ['TrackRecordChanges', newEntityDefaults.TrackRecordChanges],
         ['AuditRecordAccess', newEntityDefaults.AuditRecordAccess],
         ['AuditViewRuns', newEntityDefaults.AuditViewRuns],
         ['AllowAllRowsAPI', newEntityDefaults.AllowAllRowsAPI],
         ['AllowCreateAPI', newEntityDefaults.AllowCreateAPI],
         ['AllowUpdateAPI', newEntityDefaults.AllowUpdateAPI],
         ['AllowDeleteAPI', newEntityDefaults.AllowDeleteAPI],
         ['UserViewMaxRows', newEntityDefaults.UserViewMaxRows],
      ];
      for (const [attr, globalDefault] of optional) {
         const value = flag(attr, globalDefault);
         if (value !== undefined) columns.push([attr, literal(value)]);
      }

      const sSQLInsert = `
      INSERT INTO ${this.qs(MjCoreSchema(), 'Entity')} (
         ${q('ID')},
         ${q('Name')},
         ${q('DisplayName')},
         ${q('Description')},
         ${q('NameSuffix')},
         ${q('BaseTable')},
         ${q('BaseView')},
         ${q('SchemaName')},
         ${columns.map(([col]) => q(col)).join(',\n         ')}
         , ${q('__mj_CreatedAt')}
         , ${q('__mj_UpdatedAt')}
      )
      VALUES (
         '${newEntityUUID}',
         '${newEntityName}',
         ${newEntityDisplayName ? `'${newEntityDisplayName}'` : 'NULL'},
         ${newEntityDescriptionEscaped ? newEntityDescriptionEscaped : 'NULL' /*if no description, then null*/},
         ${newEntitySuffix && newEntitySuffix.length > 0 ? `'${newEntitySuffix}'` : 'NULL'},
         '${newEntity.TableName}',
         'vw${generatePluralName(newEntity.TableName, {capitalizeFirstLetterOnly: true}) + (newEntitySuffix && newEntitySuffix.length > 0 ? newEntitySuffix : '')}',
         '${newEntity.SchemaName}',
         ${columns.map(([, value]) => value).join(',\n         ')}
         , ${this.utcNow()}
         , ${this.utcNow()}
      )
   `;

      return sSQLInsert;
   }

   /**
    * Resolves the AllowCaching default for a new entity in the given schema.
    * AllowCachingBySchema entries override the global AllowCaching default. The
    * `${mj_core_schema}` placeholder is expanded so core-schema rules apply
    * regardless of how the core schema is named in this deployment.
    */
   protected resolveAllowCachingForSchema(schemaName: string): boolean {
      const defaults = configInfo.newEntityDefaults;
      const overrides = defaults.AllowCachingBySchema ?? [];
      const match = overrides.find(entry => {
         let candidate = entry.SchemaName;
         if (candidate?.trim().toLowerCase() === '${mj_core_schema}') {
            candidate = MjCoreSchema();
         }
         return candidate.trim().toLowerCase() === schemaName.trim().toLowerCase();
      });
      if (match) return match.AllowCaching;
      return defaults.AllowCaching ?? false;
   }



   /**
    * Apply Advanced Generation features - Smart Field Identification and Form Layout Generation
    */
   protected async applyAdvancedGeneration(pool: CodeGenConnection, excludeSchemas: string[], currentUser: UserInfo): Promise<boolean> {
      try {
         const ag = new AdvancedGeneration();
         if (!ag.enabled) {
            return true;
         }

         // Get list of entities to process
         // If forceRegeneration.enabled is true, process ALL entities
         // Otherwise, only process new or modified entities
         let entitiesToProcess: string[] = [];
         let whereClause = '';

         if (configInfo.forceRegeneration?.enabled) {
            // Force regeneration mode - process all entities (or filtered by entityWhereClause)
            logStatus(`      Force regeneration enabled - processing all entities...`);

            whereClause = `e.VirtualEntity = ${this.boolLit(false)}`;
            if (configInfo.forceRegeneration.entityWhereClause && configInfo.forceRegeneration.entityWhereClause.trim().length > 0) {
               whereClause += ` AND (${configInfo.forceRegeneration.entityWhereClause})`;
               logStatus(`         Filtered by: ${configInfo.forceRegeneration.entityWhereClause}`);
            }
            whereClause += this.buildExcludeSchemasPredicate(`e.${this.qi('SchemaName')}`, excludeSchemas);
         } else {
            // Normal mode - only process new or modified entities
            // Deduplicate in case an entity appears in both lists
            entitiesToProcess = [
               ...new Set([
                  ...ManageMetadataBase.newEntityList,
                  ...ManageMetadataBase.modifiedEntityList
               ])
            ];

            if (entitiesToProcess.length === 0) {
               return true;
            }

            logStatus(`      Advanced Generation enabled, processing ${entitiesToProcess.length} entities...`);
            whereClause = `e.VirtualEntity = ${this.boolLit(false)} AND e.Name IN (${entitiesToProcess.map(name => `'${name}'`).join(',')})${this.buildExcludeSchemasPredicate(`e.${this.qi('SchemaName')}`, excludeSchemas)}`;
         }

         // Get entity details for entities that need processing
         const entitiesSQL = `
            SELECT
               e.ID,
               e.Name,
               e.Description,
               e.SchemaName,
               e.BaseTable,
               e.ParentID,
               e.AllowUserSearchAPI,
               e.AutoUpdateAllowUserSearchAPI,
               e.FullTextSearchEnabled,
               e.AutoUpdateFullTextSearch,
               e.DisplayName,
               e.AutoUpdateDisplayName
            FROM
               ${this.qs(MjCoreSchema(), 'vwEntities')} e
            WHERE
               ${whereClause}
            ORDER BY
               e.Name,
               e.ID
         `;

         const entitiesResult = await this.runQuery(pool, entitiesSQL);
         const entities = entitiesResult.recordset;

         if (entities.length === 0) {
            return true;
         }

         // Get ALL fields for ALL entities in a single query
         const entityIds = entities.map((e: any) => `'${e.ID}'`).join(',');
         const fieldsSQL = `
            SELECT
               ef.EntityID,
               ef.ID,
               ef.Name,
               ef.Type,
               ef.Category,
               ef.AllowsNull,
               ef.DisplayName,
               ef.IsPrimaryKey,
               ef.IsUnique,
               ef.Description,
               ef.AutoUpdateIsNameField,
               ef.AutoUpdateDefaultInView,
               ef.AutoUpdateIncludeInUserSearchAPI,
               ef.AutoUpdateCategory,
               ef.AutoUpdateDisplayName,
               ef.AutoUpdateExtendedType,
               ef.ExtendedType,
               ef.CodeType,
               ef.GeneratedFormSection,
               ef.EntityIDFieldName,
               ef.RelatedEntity,
               ef.IsVirtual,
               ef.AllowUpdateAPI,
               ef.IsNameField,
               ef.ValueListType,
               ef.DefaultInView,
               ef.IncludeInUserSearchAPI,
               ef.UserSearchPredicateAPI,
               ef.AutoUpdateUserSearchPredicate,
               ef.FullTextSearchEnabled,
               ef.AutoUpdateFullTextSearch,
               ef.${this.qi('Length')} as MaxLength
            FROM
               ${this.qs(MjCoreSchema(), 'vwEntityFields')} ef
            WHERE
               ef.EntityID IN (${entityIds})
            ORDER BY
               ef.EntityID,
               ef.Sequence,
               ef.Name,
               ef.ID
         `;

         const fieldsResult = await this.runQuery(pool, fieldsSQL);
         const allFields = fieldsResult.recordset;

         // Get EntitySettings for all entities (for existing category icons/info)
         const settingsSQL = `
            SELECT
               es.EntityID,
               es.Name,
               es.Value
            FROM
               ${this.qs(MjCoreSchema(), 'EntitySetting')} es
            WHERE
               es.EntityID IN (${entityIds})
               AND es.Name = 'FieldCategoryInfo'
            ORDER BY
               es.EntityID,
               es.Name
         `;
         const settingsResult = await this.runQuery(pool, settingsSQL);
         const allSettings = settingsResult.recordset;

         // Group settings by entity
         const settingsByEntity: Record<string, any[]> = {};
         for (const setting of allSettings) {
            if (!settingsByEntity[setting.EntityID]) {
               settingsByEntity[setting.EntityID] = [];
            }
            settingsByEntity[setting.EntityID].push(setting);
         }

         // Attach settings to entities
         for (const entity of entities) {
            entity.Settings = settingsByEntity[entity.ID] || [];
         }

         // Process entities in batches with parallelization
         return await this.processEntitiesBatched(pool, entities, allFields, ag, currentUser);
      } catch (error) {
         logError(`Advanced Generation failed: ${error}`);
         return false;
      }
   }

   /**
    * Process entities in batches with parallel execution.
    * Batch size is configurable via advancedGeneration.batchSize in mj.config.cjs (default: 5).
    */
   protected async processEntitiesBatched(
      pool: CodeGenConnection,
      entities: any[],
      allFields: any[],
      ag: AdvancedGeneration,
      currentUser: UserInfo
   ): Promise<boolean> {
      const batchSize = configInfo.advancedGeneration?.batchSize ?? 5;
      let processedCount = 0;
      let errorCount = 0;
      let circuitSkippedCount = 0;
      const total = entities.length;

      // Pre-group fields by EntityID once — O(total fields) — instead of a per-entity linear scan
      // of the full pooled array inside processEntityAdvancedGeneration (which was O(entities × fields),
      // and drops to the slow UUID-compare path on SQL Server upper-case IDs). Keyed on the normalized
      // UUID (trim + lowercase) to match UUIDsEqual's comparison semantics regardless of casing.
      const fieldsByEntity = new Map<string, any[]>();
      for (const f of allFields) {
         const key = String(f.EntityID ?? '').trim().toLowerCase();
         const arr = fieldsByEntity.get(key);
         if (arr) {
            arr.push(f);
         } else {
            fieldsByEntity.set(key, [f]);
         }
      }

      // Process in batches
      for (let i = 0; i < total; i += batchSize) {
         const batch = entities.slice(i, i + batchSize);
         // processEntityAdvancedGeneration returns at once while the circuit is open; count those entities.
         if (ag.AICircuitOpen) {
            circuitSkippedCount += batch.length;
         }

         // Process batch in parallel. entityPhase() sets the reporter's "current entity"
         // so any LLM calls issued by processEntityAdvancedGeneration get attributed
         // to the right entity. Also marks the entity as modified in the report flags.
         const batchResults = await Promise.allSettled(
            batch.map(entity => {
               CodeGenReporter.Instance.flagEntity(entity.Name, 'modified');
               return CodeGenReporter.Instance.entityPhase(entity.Name, 'advancedGeneration',
                  () => this.processEntityAdvancedGeneration(pool, entity, fieldsByEntity, ag, currentUser),
               );
            })
         );

         // Tally results
         for (const result of batchResults) {
            if (result.status === 'fulfilled') {
               processedCount++;
            } else {
               errorCount++;
               logError(`         Error processing entity: ${result.reason}`);
            }
         }

         const pct = Math.round((processedCount / total) * 100);
         UpdateSpinner(`Advanced generation: ${processedCount}/${total} entities (${pct}%)${errorCount > 0 ? ` — ${errorCount} error(s)` : ''}`);

         // Credential circuit tripped (e.g. keyless / mis-credentialed env) — stop issuing further
         // AI calls; the remaining entities would only produce doomed round-trips. One clear message
         // was already logged when the circuit opened.
         if (ag.AICircuitOpen) {
            const skipped = total - processedCount;
            UpdateSpinner(`Advanced generation: AI credential circuit open — skipping remaining ${skipped} entit${skipped === 1 ? 'y' : 'ies'} (check AI credentials).`);
            circuitSkippedCount += total - (i + batch.length);
            break;
         }
      }

      // The circuit skips entities without an error, so say so once: an entity left without a name
      // field may not have been analyzed at all this run (MJ issue #3608).
      if (ag.AICircuitOpen) {
         LogWarning(`Advanced generation: the AI credential circuit was open, so smart-field identification (name field, default-in-view, searchable fields) and form layout did not run for ${circuitSkippedCount} of ${total} entit${total === 1 ? 'y' : 'ies'}. Fix the AI credentials and run CodeGen again.`);
      }

      return errorCount === 0;
   }

   /**
    * Process advanced generation for a single entity
    * @param pool Database connection pool
    * @param entity Entity to process
    * @param fieldsByEntity Fields grouped by normalized EntityID (built once by the batch driver)
    * @param ag AdvancedGeneration instance
    * @param currentUser User context
    */
   protected async processEntityAdvancedGeneration(
      pool: CodeGenConnection,
      entity: EntityInfo,
      fieldsByEntity: Map<string, any[]>,
      ag: AdvancedGeneration,
      currentUser: UserInfo
   ): Promise<void> {
      try {
         // Credential circuit tripped earlier this run — skip cleanly (no LLM call, no error log).
         if (ag.AICircuitOpen) {
            return;
         }

         // Fields for this entity — O(1) lookup into the pre-grouped map (keyed on the normalized
         // EntityID) instead of a linear scan of the full pooled array.
         const fields = fieldsByEntity.get(String(entity.ID ?? '').trim().toLowerCase()) ?? [];

         // Decorate fields with change state from field tracking (C1/C3)
         for (const f of fields) {
            f.IsNew = ManageMetadataBase.isFieldNew(entity.ID, f.Name);
            f.DescriptionReopened = ManageMetadataBase.isDisplayNameReopened(entity.ID, f.Name);
            f.TypeReopened = ManageMetadataBase.isTypeReopened(entity.ID, f.Name);
         }
         const newFieldNames = new Set(fields.filter((f: Record<string, unknown>) => f.IsNew).map((f: Record<string, unknown>) => String(f.Name)));
         const typeReopenedNames = new Set(fields.filter((f: Record<string, unknown>) => f.TypeReopened).map((f: Record<string, unknown>) => String(f.Name)));
         const hasNewFields = newFieldNames.size > 0;
         const hasTypeReopened = typeReopenedNames.size > 0;
         const hasDescriptionReopened = fields.some((f: Record<string, unknown>) => f.DescriptionReopened);

         // Determine if this is a new entity (for DefaultForNewUser decision)
         const isNewEntity = ManageMetadataBase.newEntityList.includes(entity.Name);

         // Smart Field Identification — FM4. Runs only when there is something new to decide about.
         const needsFieldAnalysis = (isNewEntity || hasNewFields || hasTypeReopened) && fields.some((f: Record<string, unknown>) => f.AutoUpdateIsNameField || f.AutoUpdateDefaultInView || f.AutoUpdateIncludeInUserSearchAPI || f.AutoUpdateUserSearchPredicate || f.AutoUpdateFullTextSearch);
         // entity-level auto-update flags come from the raw SQL query, not EntityInfo
         const entityRecord = entity as unknown as Record<string, unknown>;
         const needsEntitySearchConfig = isNewEntity && (Boolean(entityRecord.AutoUpdateAllowUserSearchAPI) || Boolean(entityRecord.AutoUpdateFullTextSearch));
         if (needsFieldAnalysis || needsEntitySearchConfig) {
            CodeGenReporter.Instance.counter('ai.smartFieldCalls');
            const fieldAnalysis = await ag.identifyFields({
               Name: entity.Name,
               Description: entity.Description,
               Fields: fields
            }, currentUser);

            if (fieldAnalysis) {
               await this.applySmartFieldIdentification(pool, {
                  ID: entity.ID,
                  Name: entity.Name,
                  SchemaName: entityRecord.SchemaName as string | undefined,
                  AllowUserSearchAPI: entityRecord.AllowUserSearchAPI as boolean | undefined,
                  AutoUpdateAllowUserSearchAPI: entityRecord.AutoUpdateAllowUserSearchAPI as boolean | undefined,
                  FullTextSearchEnabled: entityRecord.FullTextSearchEnabled as boolean | undefined,
                  AutoUpdateFullTextSearch: entityRecord.AutoUpdateFullTextSearch as boolean | undefined,
               }, fields, fieldAnalysis, { isNewEntity, newFieldNames, typeReopenedNames });
            }
         }

         // Form Layout Generation
         // Fires only on change events (new entity, new fields, reopened description/type) AND when there is work to do
         // (blank categories with AutoUpdateCategory=1, or reopened fields to review). Gated on events so omitted blank fields don't loop (§3.4).
         const hasCategoryNeeded = fields.some((f: Record<string, unknown>) => Boolean(f.AutoUpdateCategory) && (!f.Category || String(f.Category).trim() === ''));
         const needsCategoryGeneration = ManageMetadataBase.NeedsFormLayoutGeneration({
            HasChangeEvent: isNewEntity || hasNewFields || hasDescriptionReopened || hasTypeReopened,
            HasReopenedFields: hasDescriptionReopened || hasTypeReopened,
            HasBlankCategories: hasCategoryNeeded,
            BackfillRequested: configInfo.forceRegeneration?.enabled === true,
         });
         if (needsCategoryGeneration) {
            CodeGenReporter.Instance.counter('ai.formLayoutCalls');
            // Build IS-A parent chain context if this entity has a parent
            const parentChainContext = this.buildParentChainContext(entity, fields);

            const layoutAnalysis = await ag.generateFormLayout({
               Name: entity.Name,
               Description: entity.Description,
               SchemaName: entity.SchemaName,
               Settings: entity.Settings,
               Fields: fields,
               ...parentChainContext
            }, currentUser, isNewEntity);

            if (layoutAnalysis) {
               await this.applyFormLayout(pool, entity, fields, layoutAnalysis, isNewEntity);
               logStatus(`         Applied form layout for ${entity.Name}`);
            }
         }

         // Entity Display Name Generation
         // Gated three ways: the entity must permit auto-update, the feature must
         // be on, and (unless alwaysGenerate is set) the name must still look
         // opaque after the deterministic conversion — so clean names never
         // reach the model.
         if (this.needsEntityDisplayNameGeneration(ag, entityRecord)) {
            const displayNameResult = await ag.GenerateEntityDisplayName({
               Name: entity.Name,
               SchemaName: entityRecord.SchemaName as string | undefined,
               BaseTable: entityRecord.BaseTable as string | undefined,
               Description: entity.Description,
               Fields: fields
            }, currentUser);

            if (displayNameResult) {
               await this.applyEntityDisplayName(pool, entityRecord, displayNameResult);
            }
         }
      }
      catch (ex) {
         logError('Error Processing Entity Advanced Generation', ex)
      }
   }

   /**
    * Decides whether an entity should be sent to the LLM for a display-name pass.
    *
    * Three independent gates, cheapest first:
    *
    * 1. `Entity.AutoUpdateDisplayName` — an administrator has locked this name.
    * 2. The feature flag itself (checked inside `GenerateEntityDisplayName` too,
    *    but checked here so the opacity assessment is skipped when it is off).
    * 3. Opacity — whether the deterministic `createDisplayName()` conversion
    *    already produces something readable. This is a COST filter and can be
    *    turned off with the `alwaysGenerate` option; correctness does not depend
    *    on it, only the token bill.
    */
   protected needsEntityDisplayNameGeneration(ag: AdvancedGeneration, entityRecord: Record<string, unknown>): boolean {
      // The column is BIT/BOOLEAN over two drivers; compare loosely rather than
      // assuming `true` vs `1`.
      const autoUpdate = entityRecord.AutoUpdateDisplayName;
      const allowsAutoUpdate = autoUpdate === true || autoUpdate === 1 || autoUpdate === '1';
      if (!allowsAutoUpdate) {
         return false;
      }

      if (!ag.featureEnabled('EntityDisplayNames')) {
         return false;
      }

      if (ag.FeatureOptionBool('EntityDisplayNames', 'alwaysGenerate', false)) {
         return true;
      }

      const entityName = String(entityRecord.Name ?? '');
      const opacity = AssessDisplayNameOpacity(entityName);
      if (!opacity.IsOpaque) {
         return false;
      }

      logStatus(`         Display name for ${entityName} looks opaque (${opacity.Reason}${opacity.OffendingToken ? `: "${opacity.OffendingToken}"` : ''}), requesting LLM rewrite`);
      return true;
   }

   /**
    * Writes an LLM-proposed entity display name.
    *
    * Refuses to write in three cases, each of which would otherwise make the
    * feature actively harmful rather than merely unhelpful:
    *
    * - **Not high or medium confidence.** A confidently wrong display name is worse
    *   than an ugly accurate one, since nothing downstream flags it as a guess. An
    *   allowlist, not a `'low'` check: a missing, null or oddly-cased confidence is
    *   a model that did not answer the question, and it is treated the same way.
    * - **No change.** Skipped so the run does not report work it did not do.
    * - **Empty or over-long.** `Entity.DisplayName` is nvarchar(255); a model
    *   that returns prose instead of a name is discarded rather than truncated.
    *
    * The schema prefix a name rule puts on `Entity.Name` (`CRM: ACCT_STAT_CD`) is
    * stripped from the proposal first: `DisplayName` drops it by convention (see
    * {@link createNewEntityDisplayName}), and a model that keeps it would otherwise
    * leave this one entity prefixed while its siblings are not.
    *
    * The UPDATE goes through the SQL capture like every other metadata write here,
    * so it reaches the CodeGen_Run_*.sql file that becomes the migration. A bare
    * `runQuery` would land it in this machine's database and nowhere else.
    */
   protected async applyEntityDisplayName(
      pool: CodeGenConnection,
      entityRecord: Record<string, unknown>,
      result: EntityDisplayNameResult
   ): Promise<void> {
      const entityName = String(entityRecord.Name ?? '');
      const proposed = this.stripEntityNameAffixes((result.DisplayName ?? '').trim(), String(entityRecord.SchemaName ?? ''));

      if (result.Confidence !== 'high' && result.Confidence !== 'medium') {
         logStatus(`         Skipped display name for ${entityName}: confidence is ${JSON.stringify(result.Confidence ?? null)}, not high or medium ("${proposed}")`);
         return;
      }

      if (proposed.length === 0 || proposed.length > 255) {
         logStatus(`         Skipped display name for ${entityName}: proposed value is empty or exceeds 255 characters`);
         return;
      }

      const current = entityRecord.DisplayName == null ? '' : String(entityRecord.DisplayName).trim();
      if (current === proposed) {
         return;
      }

      const sql = `UPDATE ${this.qs(MjCoreSchema(), 'Entity')} SET ${this.qi(EntityInfo.UpdatedAtFieldName)}=${this.utcNow()}, ${this.qi('DisplayName')} = '${EscapeSQLString(proposed)}' WHERE ID = '${String(entityRecord.ID)}' AND ${this.qi('AutoUpdateDisplayName')} = ${this.boolLit(true)}`;
      await this.logSQLAndExecute(pool, sql, `Update display name for ${entityName}`);

      // The model's list of what it expanded is for the log only; a malformed one must not turn a
      // write that already happened into "Error Processing Entity Advanced Generation".
      const expansionList = Array.isArray(result.Expansions)
         ? result.Expansions.filter((e): e is { From: string; To: string } => !!e && typeof e === 'object')
         : [];
      const expansions = expansionList.length ? ` [${expansionList.map(e => `${e.From}->${e.To}`).join(', ')}]` : '';
      logStatus(`         Display name for ${entityName}: "${current || '(none)'}" -> "${proposed}"${expansions}`);
   }

   /**
    * Removes the prefix and suffix the entity's schema name rule adds to `Entity.Name` from a
    * proposed display name. `DisplayName` never carries them (`createNewEntityDisplayName` strips
    * them the same way), so a proposal that kept the prefix — `CRM: Account Status Codes`, or
    * `CRM:Account Status Codes` with the separator space dropped — becomes `Account Status Codes`.
    * Either affix strips only at a word boundary: under `Sales: `, `Salesforce Contacts` is a real
    * name that happens to start with the prefix's letters, and stays whole.
    * Without a rule, or when stripping would leave nothing, the proposal is returned as given.
    */
   protected stripEntityNameAffixes(proposed: string, schemaName: string): string {
      const rule = schemaName ? this.getNewEntityNameRule(schemaName) : undefined;
      if (!rule) {
         return proposed;
      }
      let name = proposed.trim();
      // The rule's prefix is typically "CRM: "; match its core ("CRM") followed by any separator the
      // model kept or dropped, so both spellings above strip.
      const prefixCore = (rule.EntityNamePrefix ?? '').trim().replace(/[\s:]+$/, '');
      if (prefixCore.length > 0 && name.startsWith(prefixCore)
         && ManageMetadataBase.isWordBoundary(prefixCore.charAt(prefixCore.length - 1), name.charAt(prefixCore.length))) {
         name = name.substring(prefixCore.length).replace(/^[\s:]+/, '').trim();
      }
      const suffix = (rule.EntityNameSuffix ?? '').trim();
      if (suffix.length > 0 && name.endsWith(suffix)
         && ManageMetadataBase.isWordBoundary(name.charAt(name.length - suffix.length - 1), suffix.charAt(0))) {
         name = name.substring(0, name.length - suffix.length).trim();
      }
      return name.length > 0 ? name : proposed.trim();
   }

   /**
    * True when two adjacent characters do not both belong to one word, so an affix may end (or
    * begin) between them. An empty side is a boundary: the affix met the end of the name.
    */
   private static isWordBoundary(left: string, right: string): boolean {
      const wordChar = /[\p{L}\p{N}_]/u;
      return !(left.length > 0 && right.length > 0 && wordChar.test(left) && wordChar.test(right));
   }

   /**
    * Decides whether the form-layout (category) pass runs for an entity. It needs work to do (blank
    * categories with AutoUpdateCategory=1, or reopened fields) AND a reason to look: a change event
    * (new entity, new fields, reopened description or type), or an explicit backfill request.
    *
    * The change-event gate keeps a field the LLM keeps omitting from re-triggering the pass on every
    * run. It also meant a field left blank by an earlier run (advanced generation off, or omitted by
    * the LLM) was never categorized by any later run (#4831). `forceRegeneration.enabled`, which
    * `mj codegen --force-advanced-gen` sets, is that explicit request: it backfills blank categories
    * without making the automatic path loop.
    */
   public static NeedsFormLayoutGeneration(state: {
      HasChangeEvent: boolean;
      HasReopenedFields: boolean;
      HasBlankCategories: boolean;
      BackfillRequested: boolean;
   }): boolean {
      const hasWork = state.HasBlankCategories || state.HasReopenedFields;
      return hasWork && (state.HasChangeEvent || (state.BackfillRequested && state.HasBlankCategories));
   }

   /**
    * Builds IS-A parent chain context for an entity, computing which parent each
    * inherited field originates from. Used to provide the LLM with inheritance
    * awareness during form layout generation.
    *
    * Returns an empty object for entities without parents, so it can be safely spread
    * into the entity object passed to generateFormLayout().
    */
   protected buildParentChainContext(
      entity: { ParentID?: string },
      fields: Array<{ Name: string; IsVirtual?: boolean; AllowUpdateAPI?: boolean; IsPrimaryKey?: boolean }>
   ): { ParentChain?: Array<{ entityID: string; entityName: string }>; IsChildEntity?: boolean } {
      if (!entity.ParentID) {
         return {};
      }

      // Walk the IS-A chain using in-memory metadata
      const md = new Metadata(); // global-provider-ok: codegen runs offline against a single provider
      const allEntities = md.Entities;
      const parentChain: Array<{ entityID: string; entityName: string }> = [];
      const visited = new Set<string>();
      let currentParentID: string | null = entity.ParentID;

      while (currentParentID) {
         if (visited.has(currentParentID)) break; // circular reference guard
         visited.add(currentParentID);

         const parentEntity = allEntities.find(e => UUIDsEqual(e.ID, currentParentID));
         if (!parentEntity) break;

         parentChain.push({ entityID: parentEntity.ID, entityName: parentEntity.Name });
         currentParentID = parentEntity.ParentID ?? null;
      }

      if (parentChain.length === 0) {
         return {};
      }

      // Annotate each field with its source parent (if inherited)
      // An IS-A inherited field is: IsVirtual=true, AllowUpdateAPI=true, not PK, not __mj_
      for (const field of fields) {
         if (field.IsVirtual && field.AllowUpdateAPI && !field.IsPrimaryKey && !field.Name.startsWith('__mj_')) {
            const sourceParent = this.findFieldSourceParent(field.Name, parentChain, allEntities);
            if (sourceParent) {
               (field as Record<string, unknown>).InheritedFromEntityID = sourceParent.entityID;
               (field as Record<string, unknown>).InheritedFromEntityName = sourceParent.entityName;
            }
         }
      }

      return { ParentChain: parentChain, IsChildEntity: true };
   }

   /**
    * For an inherited field, walks the parent chain to find which specific parent entity
    * originally defines this field (by matching non-virtual fields on each parent).
    */
   protected findFieldSourceParent(
      fieldName: string,
      parentChain: Array<{ entityID: string; entityName: string }>,
      allEntities: EntityInfo[]
   ): { entityID: string; entityName: string } | null {
      for (const parent of parentChain) {
         const parentEntity = allEntities.find(e => UUIDsEqual(e.ID, parent.entityID));
         if (!parentEntity) continue;

         // Check if this parent has a non-virtual field with this name
         const hasField = parentEntity.Fields.some(f => f.Name === fieldName && !f.IsVirtual);
         if (hasField) {
            return parent;
         }
      }
      return null;
   }

   /**
    * Apply smart field identification results to entity fields and entity-level search configuration
    */
   protected async applySmartFieldIdentification(
      pool: CodeGenConnection,
      entity: { ID: string; Name?: string; SchemaName?: string; AllowUserSearchAPI?: boolean; AutoUpdateAllowUserSearchAPI?: boolean; FullTextSearchEnabled?: boolean; AutoUpdateFullTextSearch?: boolean },
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult,
      ctx?: { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> }
   ): Promise<void> {
      // Run the guardrail pipeline once up front so every downstream applier
      // sees the same already-normalized result. See search-guardrails.ts for
      // the rules. Mutates result in place — see normalizeSearchFlagsInPlace.
      this.normalizeSearchFlagsInPlace(entity, fields, result);

      const sqlStatements: string[] = [];

      this.applyNameFieldUpdates(sqlStatements, fields, result, entity);
      this.applyDefaultInViewUpdates(sqlStatements, fields, result, entity, ctx);
      this.applySearchableFieldUpdates(sqlStatements, fields, result, entity, ctx);
      this.applySearchPredicateUpdates(sqlStatements, fields, result, entity, ctx);
      if (!ctx || ctx.isNewEntity) {
         this.applyEntitySearchConfig(sqlStatements, entity, result);
      }
      if (configInfo.advancedGeneration?.allowFullTextSearchAutoUpdate) {
         this.applyFullTextSearchUpdates(sqlStatements, entity, fields, result, ctx);
      }

      // Execute all updates in one batch
      if (sqlStatements.length > 0) {
         try {
            await this.logSQLBatchAndExecute(pool, sqlStatements, `Set field properties for entity`, false);
         }
         catch (ex) {
            logError('Error executing combined smart field SQL: ', ex)
         }
      }
   }

   /**
    * Apply the code-level search guardrails to the LLM result, mutating
    * `result` in place so every downstream applier reads the normalized
    * version. The pure heuristics live in `search-guardrails.ts`; this
    * method wires them to the per-field metadata (Type, Length, IsPrimaryKey,
    * AutoUpdate flags) we have on `fields`.
    *
    * Order of operations:
    *   1. Shape cleanup (empty/contradictory states).
    *   2. Field-level eligibility — filter through `isFieldEligibleForUserSearch`
    *      and the narrative-field-name blocklist.
    *   3. Per-entity cap.
    *   4. Predicate normalization — rewrite `Contains` to a default when the
    *      field isn't FTS-backed, fill in defaults for missing entries.
    *   5. Telemetry — record proposed/accepted counts and any rewrites for
    *      the end-of-run report.
    */
   protected normalizeSearchFlagsInPlace(
      entity: { Name?: string; FullTextSearchEnabled?: boolean },
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult
   ): void {
      const proposedSearchableCount = (result.searchableFields ?? []).length;
      const proposedAllowUserSearch = result.allowUserSearch === true;

      // 1. Shape cleanup (defensive — identifyFields() also runs this).
      const cleaned = NormalizeSmartFieldResultShape(result);
      result.searchableFields = cleaned.searchableFields ?? [];
      result.searchPredicates = cleaned.searchPredicates ?? [];
      result.allowUserSearch = cleaned.allowUserSearch;

      // 2. Eligibility filter (PK / non-text / MAX-without-FTX / narrative).
      const ftxEnabled = !!entity.FullTextSearchEnabled;
      const fieldByName = new Map<string, Record<string, unknown>>();
      for (const f of fields) {
         fieldByName.set(f.Name as string, f);
      }
      const eligible: string[] = [];
      let droppedNarrativeCount = 0;
      let droppedIneligibleCount = 0;
      for (const name of result.searchableFields) {
         const field = fieldByName.get(name);
         if (!field) continue; // already logged elsewhere
         if (!this.isFieldEligibleForUserSearch(field, ftxEnabled)) {
            droppedIneligibleCount += 1;
            continue;
         }
         if (IsNarrativeFieldName(name) && !ftxEnabled) {
            droppedNarrativeCount += 1;
            continue;
         }
         eligible.push(name);
      }

      // 3. Per-entity cap.
      const { accepted, dropped: droppedByCap } = ApplySearchableFieldsCap(eligible);
      result.searchableFields = accepted;

      // 4. Predicate normalization. Build a fresh searchPredicates list keyed
      //    on the accepted fields. The LLM's proposed predicates are the input
      //    if present; missing entries get defaults.
      const proposedByName = new Map<string, SearchPredicate>();
      for (const sp of result.searchPredicates ?? []) {
         if (sp && typeof sp.field === 'string') {
            proposedByName.set(sp.field, sp.predicate);
         }
      }
      const ftsFieldSet = new Set(result.fullTextSearchFields ?? []);
      const normalizedPredicates: Array<{ field: string; predicate: SearchPredicate }> = [];
      let predicatesRewrittenCount = 0;
      for (const fieldName of accepted) {
         const { predicate, rewritten } = NormalizePredicate({
            fieldName,
            proposed: proposedByName.get(fieldName),
            isInFullTextSearchFields: ftsFieldSet.has(fieldName),
            entityFullTextSearchEnabled: ftxEnabled || result.enableFullTextSearch === true,
         });
         if (rewritten) predicatesRewrittenCount += 1;
         normalizedPredicates.push({ field: fieldName, predicate });
      }
      result.searchPredicates = normalizedPredicates;

      // If the cap or guardrails left us with no searchable fields, the
      // entity-level enable can't survive — re-run shape cleanup so
      // applyEntitySearchConfig sees a coherent result.
      if (accepted.length === 0 && result.allowUserSearch === true) {
         result.allowUserSearch = false;
      }

      // 5. Telemetry.
      const reporter = CodeGenReporter.Instance;
      reporter.counter('search.searchableFieldsProposed', proposedSearchableCount);
      reporter.counter('search.searchableFieldsAccepted', accepted.length);
      reporter.counter('search.searchableFieldsDroppedIneligible', droppedIneligibleCount);
      reporter.counter('search.searchableFieldsDroppedNarrative', droppedNarrativeCount);
      reporter.counter('search.searchableFieldsDroppedByCap', droppedByCap.length);
      reporter.counter('search.predicatesRewritten', predicatesRewrittenCount);
      if (proposedAllowUserSearch) reporter.counter('search.allowUserSearchProposed', 1);
      if (result.allowUserSearch === true) reporter.counter('search.allowUserSearchAcceptedSoFar', 1);
   }

   /**
    * Generate SQL UPDATEs for IsNameField — SINGLE-WINNER semantics.
    *
    * The LLM's `result.nameFields` is a RANKED candidate list (it may propose several
    * fields that "together" name the record, e.g. FirstName + LastName), but every
    * downstream consumer — `EntityInfo.NameField`, the base-view generator's FK-name
    * virtual columns, `RelatedEntityNameFieldMap` resolution — assumes exactly ONE name
    * field per entity. Historically this method flagged EVERY candidate and never
    * cleared anything, so flags accumulated across runs (57 core entities ended up with
    * 2–4 `IsNameField=1` rows) and the FK-name pick silently DRIFTED between CodeGen
    * runs as the first-by-sequence winner changed (observed: Conversation Details
    * flipping `Message` → `Role`, reshaping every view that joins to it).
    *
    * Winner selection (deterministic, mirrors `EntityInfo.NameField`'s runtime
    * preference and the v5.41 metadata backfill):
    *  0. **Pinned** — a flagged field pinned with `AutoUpdateIsNameField=0` wins, eligible or
    *     not (a virtual name field such as `MJ: Employees.FirstLast` is a legitimate pin). With
    *     several pinned, the literal `Name` wins, else the first in field order (#6554).
    *  1. **Stability** — if exactly one currently-flagged field is still eligible, it
    *     stays the winner regardless of what the LLM proposes. An already-valid single
    *     name field never drifts.
    *  2. **Repair** — if several flagged fields are eligible, prefer the one literally
    *     named `Name`, else the first in field order (fields arrive ordered by
    *     `Sequence` from the metadata query).
    *  3. **Fresh pick** — if no flagged field is eligible, take the first eligible LLM
    *     candidate in ranked order.
    *  4. **Preserve** — if there is still no winner, keep an existing flag on a
    *     type-safe field rather than clearing it with no replacement (MJ #3551). Only
    *     a flag on an actively-wrong field (PK / non-text / unbounded) is cleared with
    *     nothing to replace it.
    *
    * Every NON-winner with `IsNameField=1` and `AutoUpdateIsNameField=1` is CLEARED, so
    * historical accumulation self-heals on the next analysis pass. Fields pinned with
    * `AutoUpdateIsNameField=0` are never touched in either direction — the user owns
    * them. Because a pin always wins (step 0), an auto-flagged field beside a pin is
    * cleared rather than left as a second name field (#6554); two pins are left alone
    * and reported by the integrity check.
    */
   protected applyNameFieldUpdates(
      sqlStatements: string[],
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult,
      entity?: { Name?: string }
   ): void {
      const nameFieldNames: string[] = result.nameFields ?? [];

      // Surface LLM candidates that don't exist on the entity (same diagnostics as before).
      for (const nfName of nameFieldNames) {
         if (!this.findFieldByName(fields as Array<{ Name: string }>, nfName)) {
            logError(`Smart field identification returned invalid nameField: '${nfName}' not found in entity fields`);
         }
      }

      const winner = this.selectNameFieldWinner(fields, nameFieldNames);
      const entityName = entity?.Name ?? '(unknown entity)';
      if (!winner) {
         logStatus(`         Name field: no eligible name field for ${entityName}; it has no name field after this run`);
      }

      // Set the winner when it isn't flagged yet (and auto-update is allowed). An unflagged winner
      // can only come from step 3, the AI's ranked candidates, so the pick is logged (MJ issue #3608).
      if (winner && winner.AutoUpdateIsNameField && winner.ID && !winner.IsNameField) {
         logStatus(`         Name field: set ${entityName}.${String(winner.Name)} as the name field (AI pick; no eligible field was flagged)`);
         sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
               SET IsNameField = ${this.boolLit(true)}
               WHERE ID = '${winner.ID}'
               AND AutoUpdateIsNameField = ${this.boolLit(true)}
            `);
      }

      // Clear every other flagged field that allows auto-update — single winner, always.
      for (const f of fields) {
         if (f === winner || !f.IsNameField || !f.AutoUpdateIsNameField || !f.ID) {
            continue;
         }
         sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
               SET IsNameField = ${this.boolLit(false)}
               WHERE ID = '${f.ID}'
               AND AutoUpdateIsNameField = ${this.boolLit(true)}
            `);
      }
   }

   /**
    * Picks the single IsNameField winner for an entity per the rules documented on
    * {@link applyNameFieldUpdates}: a pinned flag → stable current winner → deterministic repair
    * (literal `Name`, then field order) → first eligible LLM candidate → PRESERVE an
    * existing type-safe flag rather than clearing it with nothing to put in its place.
    * Returns null only when every flagged field is actively WRONG (a PK, a non-text
    * type, unbounded text) and the LLM named no usable replacement — there the entity
    * genuinely ends with no name field, which beats pointing FK-name virtual columns
    * at a uniqueidentifier or a blob.
    */
   protected selectNameFieldWinner(
      fields: Array<Record<string, unknown>>,
      rankedCandidates: string[]
   ): Record<string, unknown> | null {
      // 0. PINNED — a user-pinned flag wins even when it is not eligible here (a virtual or
      //    view-only name field). Ignoring it let the pass flag a second field the clear loop
      //    then could not reconcile, leaving two name fields (#6554).
      const pinnedFlagged = fields.filter(f => f.IsNameField && !f.AutoUpdateIsNameField);
      if (pinnedFlagged.length > 0) {
         return this.preferLiteralNameField(pinnedFlagged);
      }
      const eligibleFlagged = fields.filter(f => f.IsNameField && this.isFieldEligibleForNameField(f));
      if (eligibleFlagged.length === 1) {
         return eligibleFlagged[0];
      }
      if (eligibleFlagged.length > 1) {
         return this.preferLiteralNameField(eligibleFlagged);
      }
      for (const candidateName of rankedCandidates) {
         const candidate = this.findFieldByName(fields as Array<{ Name: string }>, candidateName) as Record<string, unknown> | undefined;
         if (candidate && this.isFieldEligibleForNameField(candidate)) {
            return candidate;
         }
      }
      // 4. PRESERVE — never CLEAR without REPLACING (MJ issue #3551). Nothing is
      //    strictly eligible, but if the entity already carries a flag on a
      //    type-safe field, keep it: "zero name fields" is not a valid outcome for
      //    a pass whose whole job is to IDENTIFY one, and silently dropping the
      //    deterministic answer is strictly worse than keeping a view-routed one.
      //    Fields that are actively wrong (PK / non-text / MAX) fail the type check
      //    and are still cleared, which is what the v5.40 guardrail was added for.
      const typeSafeFlagged = fields.filter(f => f.IsNameField && this.isNameFieldTypeSafe(f));
      if (typeSafeFlagged.length > 0) {
         return this.preferLiteralNameField(typeSafeFlagged);
      }
      return null;
   }

   /**
    * Deterministic tie-break across several name-field candidates: the field
    * literally called `Name` wins, else the first in field order (fields arrive
    * ordered by `Sequence` from the metadata query). Mirrors `EntityInfo.NameField`'s
    * runtime preference so CodeGen and runtime never disagree about which one it is.
    */
   protected preferLiteralNameField(candidates: Array<Record<string, unknown>>): Record<string, unknown> {
      const literalName = candidates.find(f => (f.Name as string | undefined)?.trim().toLowerCase() === 'name');
      return literalName ?? candidates[0];
   }

   /**
    * Returns true if the field is a sensible target for IsNameField (i.e. could
    * serve as the entity's human-readable display name). A name field must be
    * BOUNDED TEXT — so we reject primary keys, uniqueidentifiers, all non-text
    * types, and unbounded (MAX) text. This stops Smart Field Identification from
    * flagging a PK/uniqueidentifier as a name field, which would corrupt every
    * related-entity name virtual field that joins to this entity (those resolve
    * their SQL type from the related entity's NameField).
    *
    * VIRTUAL fields are rejected too — with ONE carve-out. A view-only name column
    * forces the FK-name join to target the VIEW instead of the base table: the
    * self-referencing case is unbuildable on PostgreSQL and SQL Server (see the
    * self-FK skip in the view generator), and a name that is itself a BORROWED
    * FK-name (`_RelatedEntityNameFieldMap`) resolves circularly. But an **IS-A
    * (Table-Per-Type) inherited** field is neither of those: it is the child's
    * mirror of a real parent COLUMN, materialized by joining the parent's base
    * table (`generateParentEntityFieldSelects`), and it is the only sensible
    * display value the child has. Rejecting it left IS-A children with ZERO name
    * fields — `selectNameFieldWinner` returned null and the clear-loop then wiped
    * the `IsNameField=1` the deterministic pass had correctly set on `Name`
    * (MJ issue #3551).
    */
   protected isFieldEligibleForNameField(field: Record<string, unknown>): boolean {
      if (field.IsVirtual === true && !this.isInheritedISAField(field)) return false;
      if (this.isForeignKeyOrPolymorphicRecordIDField(field)) return false;
      return this.isNameFieldTypeSafe(field);
   }

   /**
    * Rejects foreign-key columns (`RelatedEntityID`) and polymorphic record-ID
    * payload columns (`EntityIDFieldName` populated, or named `*RecordID` /
    * `*RecordPrimaryKey` such as `RecordID`, `SourceRecordID`, `TargetRecordID`,
    * `LinkedRecordID`, `SurvivingRecordID`) from being selected as `IsNameField`.
    *
    * Polymorphic `RecordID` columns use `nvarchar(450)` / `nvarchar(750)` so they
    * can hold composite primary keys or non-UUID strings, which previously tricked
    * Smart Field Identification into treating them as human-readable text names
    * and displaying raw UUIDs in tab headers, breadcrumbs, and link cards.
    */
   protected isForeignKeyOrPolymorphicRecordIDField(field: Record<string, unknown>): boolean {
      const relatedEntityId = field.RelatedEntityID as string | undefined | null;
      if (relatedEntityId && String(relatedEntityId).trim().length > 0) {
         return true;
      }
      const entityIdFieldName = field.EntityIDFieldName as string | undefined | null;
      if (entityIdFieldName && String(entityIdFieldName).trim().length > 0) {
         return true;
      }
      const name = ((field.Name as string | undefined) ?? '').trim();
      if (/^(?:[A-Z][A-Za-z0-9]*?)?Record(?:ID|PrimaryKey)$/.test(name)) {
         return true;
      }
      return false;
   }

   /**
    * The TYPE half of {@link isFieldEligibleForNameField}, with no virtuality
    * opinion: a primary key, a non-text type, or unbounded (MAX) text can never be
    * a name field, because those are the values that actively CORRUPT the
    * related-entity name virtual fields that resolve their SQL type from this
    * entity's NameField.
    *
    * Split out so the two halves can be applied separately: virtuality only makes
    * a field a *worse* choice than a base-table column, while failing this check
    * makes it a *wrong* one. `selectNameFieldWinner` clears the wrong ones even
    * with no replacement, but preserves a merely-worse one (see its step 4).
    */
   protected isNameFieldTypeSafe(field: Record<string, unknown>): boolean {
      if (field.IsPrimaryKey === true) return false;
      const type = (field.Type as string | undefined ?? '').toLowerCase();
      const textTypes = new Set(['nvarchar', 'varchar', 'char', 'nchar']);
      if (!textTypes.has(type)) return false;
      // Unbounded text (NVARCHAR(MAX) → length -1) is never a good name field.
      // NOTE: the advanced-generation metadata query aliases `ef.Length AS MaxLength`
      // (`Length` is a reserved-ish word it quotes), so runtime records carry
      // `MaxLength` — checking only `Length` made this rejection a silent no-op and
      // let nvarchar(MAX) columns (e.g. Conversation Details.Message) through.
      // Accept either key so the guardrail works for both runtime rows and tests.
      const length = (field.Length ?? field.MaxLength) as number | undefined;
      if (length === -1) return false;
      return true;
   }

   /**
    * Is this field an IS-A (Table-Per-Type) INHERITED field — the child entity's
    * mirror of a column that physically lives on a parent table?
    *
    * Uses the same discriminator as the rest of this file (see
    * `syncISAParentFields` and `buildParentChainContext`): `IsVirtual=1` AND
    * `AllowUpdateAPI=1`. That pair is unambiguous — every virtual column
    * discovered from a base VIEW is inserted with `AllowUpdateAPI=0` (the pending-
    * fields SQL forces `IIF(IsVirtual = 1, 0, …)`), and the IS-A sync is the only
    * thing that sets `AllowUpdateAPI=1` back on a virtual field. So a borrowed
    * FK-name column can never satisfy it, which is exactly the separation the
    * name-field guardrail needs.
    */
   protected isInheritedISAField(field: Record<string, unknown>): boolean {
      const name = (field.Name as string | undefined) ?? '';
      if (field.IsVirtual !== true || field.IsPrimaryKey === true || name.startsWith('__mj_')) {
         return false;
      }
      if (field.AllowUpdateAPI === true) {
         return true;
      }
      // Second arm (#5899): the child's mirror of a parent's COMPUTED column (`IsVirtual = 1,
      // IsComputed = 1` on the parent, e.g. a persisted `DisplayName`). It is read-only everywhere,
      // so it arrives through the child's view as an ordinary view column with AllowUpdateAPI = 0,
      // but it is a real column on the parent's table and as good a display value as any inherited
      // plain column.
      const entityID = field.EntityID as string | undefined;
      return !!entityID && this.inheritedComputedFieldNames(entityID).has(name.trim().toLowerCase());
   }

   /**
    * Lower-cased names of the computed columns (`IsVirtual = 1 AND IsComputed = 1`, not a PK, not
    * an `__mj_` column) on every entity in the IS-A parent chain of `entityID`. Empty for an entity
    * with no parent, or when metadata is unavailable. Memoized per entity: the smart-field pass asks
    * once per field. The memo resets when the loaded entity list changes (a metadata refresh).
    */
   protected inheritedComputedFieldNames(entityID: string): Set<string> {
      let entities: EntityInfo[];
      try {
         entities = new Metadata().Entities; // global-provider-ok: codegen runs offline against a single provider
      } catch {
         return new Set<string>(); // No metadata provider: nothing is known to be inherited.
      }
      if (this._inheritedComputedSource !== entities) {
         this._inheritedComputedSource = entities;
         this._inheritedComputedNames.Clear();
      }
      const cached = this._inheritedComputedNames.Get(entityID);
      if (cached) {
         return cached;
      }
      const names = new Set<string>();
      const entity = (entities ?? []).find(e => UUIDsEqual(e.ID, entityID));
      for (const parent of entity?.ParentChain ?? []) {
         for (const f of parent.Fields) {
            if (f.IsVirtual && f.IsComputed && !f.IsPrimaryKey && !f.Name.startsWith('__mj_')) {
               names.add(f.Name.trim().toLowerCase());
            }
         }
      }
      this._inheritedComputedNames.Set(entityID, names);
      return names;
   }
   private _inheritedComputedSource: EntityInfo[] | undefined;
   private readonly _inheritedComputedNames = new UUIDMap<Set<string>>();

   /**
    * Generate SQL UPDATEs for DefaultInView on the identified default view fields
    */
   protected applyDefaultInViewUpdates(
      sqlStatements: string[],
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult,
      entityOrCtx?: { Name?: string } | { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> },
      maybeCtx?: { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> }
   ): void {
      const entity = (entityOrCtx && 'Name' in entityOrCtx) ? entityOrCtx : undefined;
      const ctx = (entityOrCtx && 'newFieldNames' in entityOrCtx) ? entityOrCtx : maybeCtx;
      const inScope = (f: Record<string, unknown>) => !ctx || ctx.isNewEntity || ctx.newFieldNames.has(String(f.Name)) || ctx.typeReopenedNames.has(String(f.Name));
      // Guard against a malformed LLM result that omits the array entirely.
      // Mirrors the defensive handling in the sibling apply* methods.
      const defaultInView: string[] = result.defaultInView ?? [];

      const defaultInViewFields = fields.filter(f =>
         defaultInView.some(n => n.toLowerCase() === String(f.Name ?? '').toLowerCase()) && f.AutoUpdateDefaultInView && f.ID && inScope(f)
      );

      const missingFields = defaultInView.filter(name =>
         !this.findFieldByName(fields as Array<{ Name: string }>, name)
      );
      if (missingFields.length > 0) {
         logError(`Smart field identification returned invalid defaultInView fields: ${missingFields.join(', ')} not found in entity`);
      }

      for (const field of defaultInViewFields) {
         if (!field.DefaultInView) {
            sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
               SET DefaultInView = ${this.boolLit(true)}
               WHERE ID = '${field.ID}'
               AND AutoUpdateDefaultInView = ${this.boolLit(true)}
            `);
         }
      }
   }

   /**
    * Generate SQL UPDATEs for IncludeInUserSearchAPI on the identified searchable fields.
    *
    * Guardrails: even if the SmartFieldIdentificationResult flags a field as searchable,
    * we refuse to enable IncludeInUserSearchAPI when the field is a primary key, a
    * non-text type (LIKE forces an implicit per-row CONVERT and never seeks an index),
    * or an unbounded text type whose parent entity is not FTX-enabled (the LIKE path
    * cannot seek MAX/ntext/text columns; FTX is the right tool there). These are
    * always-wrong cases — they cause the data provider to emit unindexed scans on
    * every search.
    */
   protected applySearchableFieldUpdates(
      sqlStatements: string[],
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult,
      entity?: { Name?: string; FullTextSearchEnabled?: boolean },
      ctx?: { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> }
   ): void {
      const inScope = (f: Record<string, unknown>) => !ctx || ctx.isNewEntity || ctx.newFieldNames.has(String(f.Name)) || ctx.typeReopenedNames.has(String(f.Name));
      if (!result.searchableFields || result.searchableFields.length === 0) {
         return;
      }

      const searchableFields = fields.filter(f =>
         result.searchableFields.some(n => n.toLowerCase() === String(f.Name ?? '').toLowerCase()) && f.AutoUpdateIncludeInUserSearchAPI && f.ID && inScope(f)
      );

      const missingSearchableFields = result.searchableFields.filter(name =>
         !this.findFieldByName(fields as Array<{ Name: string }>, name)
      );
      if (missingSearchableFields.length > 0) {
         logError(`Smart field identification returned invalid searchableFields: ${missingSearchableFields.join(', ')} not found in entity`);
      }

      const ftxEnabled = !!entity?.FullTextSearchEnabled;
      for (const field of searchableFields) {
         if (!this.isFieldEligibleForUserSearch(field, ftxEnabled)) {
            // Silently skip — the LLM proposed a field we cannot honor without
            // creating an unindexed scan. This is a guardrail, not a bug.
            continue;
         }
         if (!field.IncludeInUserSearchAPI) {
            sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
               SET IncludeInUserSearchAPI = ${this.boolLit(true)}
               WHERE ID = '${field.ID}'
               AND AutoUpdateIncludeInUserSearchAPI = ${this.boolLit(true)}
            `);
         }
      }
   }

   /**
    * Build the two deterministic search-flag hygiene statements.
    *
    * These exist because the LLM-driven smart-field pipeline cannot be relied on to run at all:
    * `AdvancedGeneration.enabled` reads `enableAdvancedGeneration ?? false`, so on a default
    * configuration none of `applySearchableFieldUpdates` / `applyEntitySearchConfig` ever
    * executes — while every new entity is still INSERTed with `AllowUserSearchAPI = 1`
    * (see `createNewEntityInsertSQL`). The result is an entity flagged searchable with nothing
    * searchable on it, which is not a harmless default: `UserSearchString` against such an entity
    * is a documented no-op (MJ#4581/#4582), so the data provider ignores the term and returns the
    * UNFILTERED table. Global search then fans out to it on every keystroke and discards every row.
    *
    * Both statements are deterministic, need no model, and are safe to run on every pass:
    *
    *  1. **Seed** — an entity with NO searchable field gets its name-like columns flagged
    *     (`NAME_LIKE_FIELD_NAMES`: Name, Title, FirstName, LastName, …). Those are what a person
    *     types into a search box, so they are the one defensible default. Only fires when the
    *     entity has nothing flagged at all, so it fills a gap rather than overriding anyone —
    *     including the LLM, which has already run by this point when it is enabled.
    *
    *     Note this keys on the field's NAME, not on `IsNameField`. That flag looks like the
    *     obvious source and is the wrong one: measured against a real database, seeding from it
    *     would flag 54 fields of which 41 are VIRTUAL — the denormalized FK display columns
    *     CodeGen puts on views (`Action`, `Agent`, `Artifact`). Those are computed by JOIN, so a
    *     LIKE against them cannot seek any index, and flagging them would push 49 junction
    *     entities into the global-search fan-out with unindexable predicates — the exact cost
    *     `search-guardrails.ts` exists to prevent. It also picked up identifiers (`RecordID`,
    *     `Token`, `ExternalSystemRecordID`) and a `Description`, which `isNarrativeFieldName`
    *     rejects on the LLM path. And it would still not have fixed `MJ: Employees`, whose only
    *     `IsNameField` is the virtual `FirstLast`; keying on the name reaches its real
    *     `FirstName` / `LastName` columns, which is what the reported bug needed.
    *  2. **Clear** — an entity STILL left with no searchable field has `AllowUserSearchAPI` turned
    *     off, so it drops out of the search fan-out instead of contributing noise.
    *
    * Both honor the `AutoUpdate*` opt-outs, which is how an operator pins a hand-made decision —
    * and is exactly how the curated entries in `metadata/entities/.entity-search-exclusions.json`
    * protect themselves (they set `AutoUpdateAllowUserSearchAPI` to false alongside the flag).
    *
    * Full-text-search entities are exempt from both. An FTS entity is searchable through its
    * INDEX: `createViewUserSearchSQL` takes the full-text branch before it ever reads
    * `IncludeInUserSearchAPI`, so those flags are dead metadata there and the entity is a
    * perfectly valid search target without them.
    *
    * Written as `UPDATE ... WHERE <key> IN (subquery)` rather than `UPDATE ... FROM ... JOIN`,
    * which is T-SQL-only. The subquery form is ANSI and runs unchanged on both platforms.
    */
   protected buildSearchFlagHygieneSQL(scope: SearchFlagHygieneScope): {
      seedSQL: string;
      clearSQL: string;
      /** COUNT of the rows {@link seedSQL} would touch — see the compare-first note on the apply method. */
      seedProbeSQL: string;
      /** NAMES of the entities {@link clearSQL} would disable. Valid only AFTER the seed has run. */
      clearProbeSQL: string;
   } {
      const coreSchema = MjCoreSchema();
      const entity = this.qs(coreSchema, 'Entity');
      const entityField = this.qs(coreSchema, 'EntityField');
      const yes = this.boolLit(true);
      const no = this.boolLit(false);
      // Same set the LLM path's isNameLikeFieldName() tests, lowered for a case-insensitive
      // comparison that does not depend on the database collation.
      const nameLikeList = NAME_LIKE_FIELD_NAMES.map(n => `'${n.toLowerCase()}'`).join(',');

      // Every name in NAME_LIKE_FIELD_NAMES resolves to the same predicate, so one literal covers
      // the whole seed. This MUST be set explicitly: `EntityField.UserSearchPredicateAPI` defaults
      // to 'Contains' in the database, which is `LIKE '%term%'` — the unindexable scan the
      // guardrails exist to prevent. Seeding the flag without the predicate would have made every
      // seeded entity a full scan on every keystroke.
      const seedPredicate = DefaultPredicateFor(NAME_LIKE_FIELD_NAMES[0]);

      // The entity-shape guardrails the LLM path applies (`entityLevelEnableBlockedReason`).
      // A log / audit / run-history table grows without bound and a detail / line-item child is
      // reached through its parent; neither is a global-search target, whichever columns it has.
      // Expressed as SQL rather than reusing the regex helpers because this runs in the database.
      const shapeSuffixes = [
         'Logs', 'Log', 'Runs', 'Run', 'Run History', 'Run Steps', 'Run Messages', 'Execution Logs',
         'Details', 'Detail', 'Lines', 'Line', 'Items', 'Item', 'Steps', 'Step',
         'Params', 'Param', 'Mappings', 'Mapping',
      ];

      // WORD boundaries, not raw suffixes. `LIKE '%Lines'` is a case-insensitive endsWith under
      // the default collation, so it matched `Pipelines`, `Guidelines`, `Timelines`, `Airlines`,
      // `Deadlines` and `Baselines`; `LIKE '%Logs'` matched `Catalogs`, `Dialogs` and `Blogs`;
      // `LIKE '%Audit%'` matched `Auditors`. MJ's own metadata was not exempt — `MJ: ML Training
      // Pipelines` was caught by `'%Lines'`. Those entities were then excluded from the seed and
      // swept up by the clear (which carries no shape filter, deliberately — see below), so a
      // guardrail meaning "do not bother seeding these" silently turned search OFF on them.
      //
      // Matching the final WORD keeps every intended shape — `Order Details`, `Audit Logs`,
      // `MJ: AI Agent Runs` — while `Catalogs`, `Pipelines` and `Auditors` fall through to the
      // seed as ordinary entities.
      const nameEndsWithWord = (word: string) =>
         `(e.${this.qi('Name')} = '${word}' OR e.${this.qi('Name')} LIKE '% ${word}')`;
      const nameContainsWord = (word: string) =>
         `(e.${this.qi('Name')} = '${word}'`
         + ` OR e.${this.qi('Name')} LIKE '${word} %'`
         + ` OR e.${this.qi('Name')} LIKE '% ${word}'`
         + ` OR e.${this.qi('Name')} LIKE '% ${word} %')`;

      const shapeClauses = shapeSuffixes
         .map(sfx => nameEndsWithWord(sfx))
         .concat([nameContainsWord('Audit'), nameContainsWord('Record Change')])
         .join(' OR ');
      const entityShapeFilter = `AND NOT (${shapeClauses})`;
      // Schema names are configuration, not literals we control: double any apostrophe rather
      // than interpolating it straight into the statement.
      //
      // The filter names only what the config authored: `includeSchemas` as an IN list, the
      // authored excludes as NOT IN. Never the compiled exclude list (#6384): with
      // `includeSchemas` set, that list holds every other schema on the publisher's database, and
      // a capture replayed on a host would then touch entities in schemas this run does not own.
      const schemaList = (schemas: string[]) => schemas.map(sc => `'${sc.replace(/'/g, "''")}'`).join(',');
      const includeSchemas = scope.IncludeSchemas ?? [];
      const excludeClause = this.buildExcludeSchemasPredicate(`e.${this.qi('SchemaName')}`, scope.AuthoredExclude).trimStart();
      const schemaFilter = [
         includeSchemas.length > 0 ? `AND e.${this.qi('SchemaName')} IN (${schemaList(includeSchemas)})` : '',
         excludeClause,
      ].filter(clause => clause.length > 0).join('\n                 ');

      // "This entity has nothing a user search can match." Mirrors
      // `EntityInfo.HasSearchFields` and the runtime screen in EntitySearchProvider.
      const noSearchableField = `NOT EXISTS (
               SELECT 1 FROM ${entityField} f2
               WHERE f2.${this.qi('EntityID')} = e.${this.qi('ID')}
                 AND f2.${this.qi('IncludeInUserSearchAPI')} = ${yes}
            )`;

      // An FTS entity is searchable through its index, with no per-field flags involved.
      const notFullText = `AND ${this.coalesce(`e.${this.qi('FullTextSearchEnabled')}`, no)} = ${no}`;

      // The eligibility predicate here mirrors `isFieldEligibleForUserSearch` (and the runtime
      // `isTextSearchableType` it was written against): not the primary key, a bounded text
      // column. A name field that is neither is left alone rather than flagged uselessly.
      // The candidate SELECTs are built once and used twice: once as the UPDATE's subquery, once
      // as the probe `applySearchFlagHygiene` runs to decide whether to emit the UPDATE at all.
      // Sharing the text is the point — a probe whose predicates could drift from the statement
      // it guards would either suppress a needed write or emit a no-op one.
      const seedCandidateSQL = `
            SELECT ranked.${this.qi('ID')} FROM (
               SELECT f.${this.qi('ID')},
                      ROW_NUMBER() OVER (
                         PARTITION BY f.${this.qi('EntityID')}
                         ORDER BY f.${this.qi('Sequence')}, f.${this.qi('Name')}
                      ) AS rn
               FROM ${entityField} f
               INNER JOIN ${entity} e ON e.${this.qi('ID')} = f.${this.qi('EntityID')}
               WHERE LOWER(f.${this.qi('Name')}) IN (${nameLikeList})
                 AND f.${this.qi('AutoUpdateIncludeInUserSearchAPI')} = ${yes}
                 AND f.${this.qi('IncludeInUserSearchAPI')} = ${no}
                 AND ${this.coalesce(`f.${this.qi('IsPrimaryKey')}`, no)} = ${no}
                 AND ${this.coalesce(`f.${this.qi('IsVirtual')}`, no)} = ${no}
                 AND LOWER(f.${this.qi('Type')}) IN ('nvarchar','varchar','char','nchar')
                 AND ${this.coalesce(`f.${this.qi('Length')}`, '0')} <> -1
                 AND e.${this.qi('VirtualEntity')} = ${no}
                 AND e.${this.qi('AllowUserSearchAPI')} = ${yes}
                 ${notFullText}
                 ${entityShapeFilter}
                 ${schemaFilter}
                 AND ${noSearchableField}
            ) ranked
            WHERE ranked.rn <= ${MAX_SEARCHABLE_FIELDS_PER_ENTITY}`;

      // The clear carries NO entity-shape filter, and that is deliberate rather than an
      // oversight: a log / run / detail table is exactly what should drop out of the search
      // fan-out, so the shapes the seed refuses to touch are meant to fall through to here.
      //
      // That composition is load-bearing and worth stating, because it means the shape list
      // above does not merely withhold help — it DECIDES which entities get search turned off.
      // A name wrongly matched there is not "left alone", it is disabled. Which is why the
      // matching is word-boundary (see nameEndsWithWord) and why widening that list is a
      // destructive change, not a conservative one.
      const clearWhere = `e.${this.qi('AllowUserSearchAPI')} = ${yes}
              AND e.${this.qi('AutoUpdateAllowUserSearchAPI')} = ${yes}
              AND e.${this.qi('VirtualEntity')} = ${no}
              ${notFullText}
              ${schemaFilter}
              AND ${noSearchableField}`;

      const clearCandidateSQL = `
            SELECT e.${this.qi('ID')}
            FROM ${entity} e
            WHERE ${clearWhere}`;

      const seedSQL = `
         UPDATE ${entityField}
         SET ${this.qi('IncludeInUserSearchAPI')} = ${yes},
             ${this.qi('UserSearchPredicateAPI')} = '${seedPredicate}'
         WHERE ${this.qi('ID')} IN (${seedCandidateSQL}
         )`;

      const clearSQL = `
         UPDATE ${entity}
         SET ${this.qi('AllowUserSearchAPI')} = ${no}
         WHERE ${this.qi('ID')} IN (${clearCandidateSQL}
         )`;

      // Derived-table alias is required by T-SQL and accepted by PostgreSQL, so one form serves
      // both. COUNT(*) rather than EXISTS because the count also feeds the status line.
      const seedProbeSQL = `SELECT COUNT(*) AS ${this.qi('Cnt')} FROM (${seedCandidateSQL}
         ) probe`;

      // The clear probe returns NAMES, not a count. Disabling search is the destructive half of
      // this pass and it is effectively one-way: getting it back means flagging a field by hand
      // AND pinning AutoUpdateAllowUserSearchAPI = 0, or the next run undoes the repair. An
      // operator told "cleared 14 entities" has no way to learn which 14 without going to the
      // database; naming them in the run output is the difference between an auditable change
      // and a silent one. Shares `clearWhere` with the UPDATE so the two cannot disagree.
      const clearProbeSQL = `
         SELECT e.${this.qi('Name')} AS ${this.qi('Name')}
         FROM ${entity} e
         WHERE ${clearWhere}
         ORDER BY e.${this.qi('Name')}`;

      return { seedSQL, clearSQL, seedProbeSQL, clearProbeSQL };
   }

   /**
    * Run the deterministic search-flag hygiene pass (see {@link buildSearchFlagHygieneSQL}).
    *
    * Runs OUTSIDE `applyAdvancedGeneration` and therefore regardless of whether advanced
    * generation is enabled — which is the whole point, since it is off by default and an entity
    * created under that default is exactly the one that needs this. Ordered after it so the
    * model's choices, when it did run, are already in place and the seed only fills a real gap.
    *
    * COMPARE FIRST, then write — the T20 contract every-run config writers are held to (see
    * `__tests__/idempotency/config-writers-compare-first.test.ts`). The two UPDATEs converge on
    * their own, because the first pass makes `noSearchableField` false for every row it touches,
    * so re-running them changes nothing. That is not sufficient: `LogSQLBatchAndExecute` writes
    * whatever it is handed into the run's `CodeGen_Run_*.sql` capture whether or not a row moves,
    * and the drift gate's warm-twice stage fails on ANY capture surviving a second run. Emitting
    * unconditionally therefore reddened the gate on every PR while the data was perfectly
    * idempotent — the data converged, the log did not. So each statement is emitted only when its
    * own candidate probe finds work.
    */
   protected async applySearchFlagHygiene(pool: CodeGenConnection, scope: SearchFlagHygieneScope): Promise<boolean> {
      try {
         const { seedSQL, clearSQL, seedProbeSQL, clearProbeSQL } = this.buildSearchFlagHygieneSQL(scope);

         // Order matters: seeding first means an entity whose name field was just flagged is no
         // longer a candidate for having its AllowUserSearchAPI cleared. Reversed, the pass would
         // disable search on an entity it was about to make searchable.
         //
         // 4th arg is `isRecurringScript`, NOT a throw flag — passing `false` here is the default
         // and is spelled out only to make the intent explicit. Errors are caught below.
         const seedCount = await this.searchFlagHygieneCandidateCount(pool, seedProbeSQL);
         if (seedCount > 0) {
            logStatus(`         Search-flag hygiene: seeding ${seedCount} name field(s)`);
            await this.logSQLBatchAndExecute(pool, [seedSQL], 'Deterministic search-flag hygiene — seed name fields', false);
         }

         // Probed AFTER the seed has run, not alongside it. Seeding changes which entities still
         // have nothing searchable, so a clear probe taken before it would count entities the seed
         // was about to repair and emit a statement that then matched nothing — reintroducing the
         // stray capture file this is here to avoid.
         const clearNames = await this.searchFlagHygieneClearCandidates(pool, clearProbeSQL);
         if (clearNames.length > 0) {
            // NAME them. This is the destructive half and it is effectively one-way for an
            // operator who does not know it happened.
            const shown = clearNames.slice(0, 25).join(', ');
            const more = clearNames.length > 25 ? `, ... and ${clearNames.length - 25} more` : '';
            logStatus(`         Search-flag hygiene: turning AllowUserSearchAPI OFF on ${clearNames.length} entity(ies): ${shown}${more}`);
            await this.logSQLBatchAndExecute(pool, [clearSQL], 'Deterministic search-flag hygiene — clear AllowUserSearchAPI', false);
         }

         return true;
      }
      catch (ex) {
         // A probe that cannot run is NOT the same as "nothing to do", and must not be allowed to
         // look like it. Before this pass compared first, a malformed statement was appended to
         // the CodeGen_Run capture by SQLLogging BEFORE it was executed, so a broken pass left a
         // surviving artifact and reddened the drift gate. Probing first removes that signal: the
         // throw now happens before anything is written, so without a loud failure here the pass
         // would silently do nothing while every gate stayed green — the exact silent no-op this
         // whole change exists to eliminate, one level up in the fixer. The caller fails the run.
         logError('Search-flag hygiene FAILED — search flags were NOT reconciled on this run', ex);
         return false;
      }
   }

   /**
    * Row count for one of the search-flag hygiene probes (see {@link applySearchFlagHygiene}).
    *
    * Reads the first column of the first row positionally rather than by name, because the alias
    * comes back cased differently across drivers. A probe that returns nothing is treated as no
    * work, which is the safe direction: the statement is skipped rather than emitted blind.
    */
   private async searchFlagHygieneCandidateCount(pool: CodeGenConnection, probeSQL: string): Promise<number> {
      const result = await this.runQuery(pool, probeSQL);
      const row = result?.recordset?.[0];
      if (!row) {
         return 0;
      }
      const count = Number(Object.values(row)[0]);
      return Number.isFinite(count) ? count : 0;
   }

   /**
    * Names of the entities the clear would disable (see {@link applySearchFlagHygiene}).
    *
    * Valid only AFTER the seed has run, since seeding changes which entities still have nothing
    * searchable. Names rather than a count because this is the destructive half: the run output
    * is the only place an operator can see which entities lost search, and getting it back is
    * manual.
    */
   private async searchFlagHygieneClearCandidates(pool: CodeGenConnection, probeSQL: string): Promise<string[]> {
      const result = await this.runQuery(pool, probeSQL);
      const rows = result?.recordset ?? [];
      return rows
         .map(r => String(Object.values(r)[0] ?? '').trim())
         .filter(n => n.length > 0);
   }

   /**
    * Returns true if the field is a sensible target for LIKE-based user search.
    * Mirrors the runtime guard in GenericDatabaseProvider.isTextSearchableType /
    * the Phase 1 hygiene migration so CodeGen stops re-introducing invalid flags.
    */
   protected isFieldEligibleForUserSearch(
      field: Record<string, unknown>,
      ftxEnabled: boolean
   ): boolean {
      if (field.IsPrimaryKey === true) return false;
      const type = (field.Type as string | undefined ?? '').toLowerCase();
      // Non-text types are never appropriate for substring search.
      const textTypes = new Set(['nvarchar', 'varchar', 'char', 'nchar']);
      if (!textTypes.has(type)) return false;
      // Unbounded text on a non-FTX entity cannot be index-seeked.
      const length = (field.Length ?? field.MaxLength) as number | undefined;
      if (length === -1 && !ftxEnabled) return false;
      return true;
   }

   /**
    * Generate SQL UPDATEs for UserSearchPredicateAPI on each searchable field
    */
   protected applySearchPredicateUpdates(
      sqlStatements: string[],
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult,
      entityOrCtx?: { Name?: string } | { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> },
      maybeCtx?: { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> }
   ): void {
      const entity = (entityOrCtx && 'Name' in entityOrCtx) ? entityOrCtx : undefined;
      const ctx = (entityOrCtx && 'newFieldNames' in entityOrCtx) ? entityOrCtx : maybeCtx;
      const inScope = (f: Record<string, unknown>) => !ctx || ctx.isNewEntity || ctx.newFieldNames.has(String(f.Name)) || ctx.typeReopenedNames.has(String(f.Name));
      if (!result.searchPredicates || result.searchPredicates.length === 0) {
         return;
      }

      for (const sp of result.searchPredicates) {
         const field = this.findFieldByName(fields as Array<{ Name: string }>, sp.field) as Record<string, unknown> | undefined;
         if (!field) {
            logError(`Smart field identification returned invalid searchPredicate field: '${sp.field}' not found in entity fields`);
            continue;
         }
         if (!field.AutoUpdateUserSearchPredicate || !field.ID || !inScope(field)) {
            continue;
         }
         // Only update if the current value differs from the recommended predicate
         if (field.UserSearchPredicateAPI !== sp.predicate) {
            sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
               SET UserSearchPredicateAPI = '${sp.predicate}'
               WHERE ID = '${field.ID}'
               AND AutoUpdateUserSearchPredicate = ${this.boolLit(true)}
            `);
         }
      }
   }

   /**
    * Generate SQL UPDATEs for entity-level AllowUserSearchAPI.
    *
    * Guardrail: even if the LLM proposes enabling AllowUserSearchAPI on an entity
    * that looks like an audit/log/run-history table by name, refuse — those tables
    * grow unboundedly, the LIKE fan-out across them dominates global-search latency,
    * and they're virtually never the right target for a user-facing search box.
    * The team can still enable search on such an entity by setting
    * AutoUpdateAllowUserSearchAPI=0 and flipping the flag manually.
    */
   protected applyEntitySearchConfig(
      sqlStatements: string[],
      entity: { ID: string; Name?: string; SchemaName?: string; AllowUserSearchAPI?: boolean; AutoUpdateAllowUserSearchAPI?: boolean },
      result: SmartFieldIdentificationResult
   ): void {
      if (result.allowUserSearch == null || !entity.AutoUpdateAllowUserSearchAPI) {
         return;
      }
      const newValue = result.allowUserSearch;
      const currentValue = !!entity.AllowUserSearchAPI;
      // We never block a proposal to DISABLE search.
      if (newValue && !currentValue) {
         // Default-off semantics: a 0 → 1 flip requires the LLM to be highly
         // confident, requires at least one searchable field to have survived
         // the field-level guardrails, and refuses log/audit and detail/line-
         // item-shaped entities. Anything blocked here gets a one-line note in
         // the CodeGen run report so the team can audit proposals.
         const blocked = EntityLevelEnableBlockedReason({
            entityName: entity.Name,
            confidence: result.confidence,
            acceptedSearchableFieldsCount: (result.searchableFields ?? []).length,
         });
         const reporter = CodeGenReporter.Instance;
         if (blocked) {
            reporter.counter('search.allowUserSearchEnableBlocked', 1);
            reporter.note(`[search] refused AllowUserSearchAPI 0→1 on '${entity.Name}': ${blocked}`);
            return;
         }
         reporter.counter('search.allowUserSearchEnableAccepted', 1);
         reporter.note(`[search] enabled AllowUserSearchAPI on '${entity.Name}': ${result.allowUserSearchReason ?? 'no reason given'}`);
      }
      if (newValue !== currentValue) {
         sqlStatements.push(`
            UPDATE ${this.qs(MjCoreSchema(), 'Entity')}
            SET AllowUserSearchAPI = ${this.boolLit(newValue)}
            WHERE ID = '${entity.ID}'
            AND AutoUpdateAllowUserSearchAPI = ${this.boolLit(true)}
         `);
      }
   }

   /**
    * Heuristic: does the entity name match the shape of an audit / log /
    * run-history / change-tracking table? These are the entities that drive
    * the most LIKE-scan time and almost never belong in global search.
    */
   protected isLikelyLogOrAuditEntity(name: string | undefined, _schemaName: string | undefined): boolean {
      if (!name) return false;
      const n = name.trim();
      // Common patterns: ends in "Logs"/"Log", ends in "Runs"/"Run History",
      // contains "Audit", or matches MJ's "Record Changes" naming.
      if (/\bLogs?$/i.test(n)) return true;
      if (/\bAudit\b/i.test(n)) return true;
      if (/\bRecord Changes?$/i.test(n)) return true;
      if (/\bRuns?$/i.test(n) && !/Test Runs?$/i.test(n)) return true;
      if (/\bRun (History|Steps|Messages)$/i.test(n)) return true;
      if (/\bExecution Logs?$/i.test(n)) return true;
      return false;
   }

   /**
    * Generate SQL UPDATEs for entity-level and field-level FullTextSearch configuration
    */
   protected applyFullTextSearchUpdates(
      sqlStatements: string[],
      entity: { ID: string; Name?: string; FullTextSearchEnabled?: boolean; AutoUpdateFullTextSearch?: boolean },
      fields: Array<Record<string, unknown>>,
      result: SmartFieldIdentificationResult,
      ctx?: { isNewEntity: boolean; newFieldNames: ReadonlySet<string>; typeReopenedNames: ReadonlySet<string> }
   ): void {
      const inScope = (f: Record<string, unknown>) => !ctx || ctx.isNewEntity || ctx.newFieldNames.has(String(f.Name)) || ctx.typeReopenedNames.has(String(f.Name));
      // Entity-level FullTextSearchEnabled (only for new entities)
      if ((!ctx || ctx.isNewEntity) && result.enableFullTextSearch != null && entity.AutoUpdateFullTextSearch) {
         const newValue = result.enableFullTextSearch;
         const currentValue = !!entity.FullTextSearchEnabled;
         if (newValue !== currentValue) {
            sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'Entity')}
               SET FullTextSearchEnabled = ${this.boolLit(newValue)}
               WHERE ID = '${entity.ID}'
               AND AutoUpdateFullTextSearch = ${this.boolLit(true)}
            `);
         }
      }

      // Field-level FullTextSearchEnabled
      if (!result.fullTextSearchFields || result.fullTextSearchFields.length === 0) {
         return;
      }

      for (const ftsFieldName of result.fullTextSearchFields) {
         const field = this.findFieldByName(fields as Array<{ Name: string }>, ftsFieldName) as Record<string, unknown> | undefined;
         if (!field) {
            logError(`Smart field identification returned invalid fullTextSearchField: '${ftsFieldName}' not found in entity fields`);
            continue;
         }
         if (!field.AutoUpdateFullTextSearch || !field.ID || !inScope(field)) {
            continue;
         }
         if (!field.FullTextSearchEnabled) {
            sqlStatements.push(`
               UPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
               SET FullTextSearchEnabled = ${this.boolLit(true)}
               WHERE ID = '${field.ID}'
               AND AutoUpdateFullTextSearch = ${this.boolLit(true)}
            `);
         }
      }
   }

   /**
    * Apply form layout generation results to set category on entity fields.
    * Delegates to shared methods for category assignment, icon, and category info persistence.
    * @param pool Database connection pool
    * @param entityId Entity ID to update
    * @param fields Entity fields
    * @param result Form layout result from LLM
    * @param isNewEntity If true, apply entityImportance; if false, skip it
    */
   protected async applyFormLayout(
      pool: CodeGenConnection,
      entity: EntityInfo,
      fields: Array<{ ID: string; Name: string; Category: string | null; AutoUpdateCategory: boolean; AutoUpdateDisplayName: boolean; AutoUpdateExtendedType: boolean; GeneratedFormSection: string; DisplayName: string; ExtendedType: string; CodeType: string; ValueListType?: string | null }>,
      result: FormLayoutResult,
      isNewEntity: boolean = false
   ): Promise<void> {
      const existingCategories = this.buildExistingCategorySet(fields);

      // Defensive: a malformed LLM result can leave fieldCategories undefined or
      // non-array; both consumers below iterate it, so coerce to a safe array.
      const fieldCategories = Array.isArray(result.fieldCategories) ? result.fieldCategories : [];

      await this.applyFieldCategories(pool, entity, fields, fieldCategories, existingCategories, { isNewEntity });
 
      // Auto-detect geo-capable entities and set SupportsGeoCoding
      await this.detectAndSetGeoCodingSupport(pool, entity);
 
      if (result.entityIcon) {
         await this.applyEntityIcon(pool, entity.ID, result.entityIcon, entity.Name);
      }
 
      // Resolve categoryInfo from new or legacy format
      const categoryInfoToStore = result.categoryInfo ||
         (result.categoryIcons ?
            Object.fromEntries(
               Object.entries(result.categoryIcons).map(([cat, icon]) => [cat, { icon, description: '' }])
            ) as Record<string, FieldCategoryInfo> : null);
 
      if (categoryInfoToStore) {
         await this.applyCategoryInfoSettings(pool, entity.ID, categoryInfoToStore, entity.Name);
      }
 
      if (isNewEntity && result.entityImportance) {
         await this.applyEntityImportance(pool, entity.ID, result.entityImportance, entity.Name);
      }
   }
 
   /**
    * Detect if an entity has geo-capable fields based on persisted ExtendedType values in the database.
    * If any field has a Geo* ExtendedType, set Entity.SupportsGeoCoding = 1.
    * Respects the AutoUpdateSupportsGeoCoding flag — if 0, the value is locked.
    */
   protected async detectAndSetGeoCodingSupport(
      pool: CodeGenConnection,
      entity: EntityInfo
   ): Promise<void> {
      const schema = MjCoreSchema();
 
      // Check if the entity's AutoUpdateSupportsGeoCoding flag allows us to modify it
      const autoUpdateResult = await pool.query(`
         SELECT ${this.qi('AutoUpdateSupportsGeoCoding')}, ${this.qi('SupportsGeoCoding')}
         FROM ${this.qs(schema, 'Entity')}
         WHERE ${this.qi('ID')} = '${entity.ID}'
      `);
      const row = autoUpdateResult?.recordset?.[0];
      if (!row || !row.AutoUpdateSupportsGeoCoding) {
         return; // Flag is locked, don't modify
      }
 
      // Check existing fields in the database for Geo* ExtendedTypes
      // (relies on persisted state after applyFieldCategories has run)
      const existingGeoResult = await pool.query(`
         SELECT COUNT(*) AS ${this.qi('GeoFieldCount')}
         FROM ${this.qs(schema, 'EntityField')}
         WHERE ${this.qi('EntityID')} = '${entity.ID}'
           AND ${this.qi('ExtendedType')} IN ('Geo', 'GeoLatitude', 'GeoLongitude', 'GeoCountry', 'GeoStateProvince', 'GeoCity', 'GeoPostalCode', 'GeoAddress')
      `);
      const existingGeoCount = existingGeoResult?.recordset?.[0]?.GeoFieldCount ?? 0;
 
      const shouldSupportGeo = existingGeoCount > 0;
      const currentValue = row.SupportsGeoCoding ? true : false;
 
      if (shouldSupportGeo !== currentValue) {
         await this.logSQLAndExecute(pool, `
            UPDATE ${this.qs(schema, 'Entity')}
            SET ${this.qi('SupportsGeoCoding')} = ${this.boolLit(shouldSupportGeo)}
            WHERE ${this.qi('ID')} = '${entity.ID}' AND ${this.qi('AutoUpdateSupportsGeoCoding')} = ${this.boolLit(true)}
         `, `Set SupportsGeoCoding = ${shouldSupportGeo} for ${entity.Name}`);
         logStatus(`  Entity ${entity.Name}: SupportsGeoCoding = ${shouldSupportGeo ? 1 : 0} (auto-detected from persisted geo fields)`);
         // Queue for late-phase view regeneration — the view was already generated
         // before this flag was set, so it needs to be regenerated with the geo JOIN
         ManageMetadataBase.AddEntityRequiringViewRegen(entity.Name, 'Geocoding');
      }
   }

   // ─────────────────────────────────────────────────────────────────
   // Shared category / icon / settings persistence methods
   // Used by both the regular entity pipeline and VE decoration pipeline
   // ─────────────────────────────────────────────────────────────────

   /**
    * Builds a set of existing category names from entity fields.
    * Used to enforce category stability (prevent renaming).
    */
   protected buildExistingCategorySet(fields: Array<{ Category: string | null }>): Set<string> {
      const existingCategories = new Set<string>();
      for (const field of fields) {
         if (field.Category && field.Category.trim() !== '') {
            existingCategories.add(field.Category);
         }
      }
      return existingCategories;
   }

   /**
    * Sanitizes an LLM-supplied codeType against the CK_EntityField_CodeType CHECK constraint.
    * Uses MJEntityFieldSchema.shape.CodeType from @memberjunction/core-entities as the single
    * source of truth — no hardcoded enum duplication. Values that fail Zod validation (e.g.
    * 'Python', 'Markdown', 'javascript' wrong case) coerce to 'Other', preserving null/undefined.
    * Logs any coercion so the underlying prompt drift is visible instead of silently failing
    * the batch UPDATE at the DB.
    */
   protected sanitizeCodeType(
      codeType: string | null | undefined,
      fieldName: string,
      entityName: string
   ): string | null | undefined {
      if (codeType === undefined) return undefined;
      if (codeType === null) return null;
      const result = MJEntityFieldSchema.shape.CodeType.safeParse(codeType);
      if (result.success && result.data !== null) return result.data;
      logStatus(`         Coerced invalid codeType '${codeType}' -> 'Other' for ${entityName}.${fieldName} (validated against MJEntityFieldSchema.CodeType)`);
      return 'Other';
   }

   /**
    * Applies category, display name, extended type, and code type to entity fields.
    * Enforces stability rules: fields with existing categories cannot move to NEW categories.
    * All SQL updates are batched into a single execution for performance.
    */
   protected async applyFieldCategories(
      pool: CodeGenConnection,
      entity: EntityInfo,
      fields: Array<{ ID: string; Name: string; Category: string | null; AutoUpdateCategory: boolean; AutoUpdateDisplayName: boolean; AutoUpdateExtendedType: boolean; GeneratedFormSection: string; DisplayName: string; ExtendedType: string | null; CodeType: string | null; ValueListType?: string | null }>,
      fieldCategories: Array<{
         fieldName: string;
         category: string;
         displayName?: string;
         extendedType?: string | null;
         codeType?: string | null;
         reason?: string;
      }>,
      existingCategories: Set<string>,
      ctx: { isNewEntity: boolean }
   ): Promise<void> {
      const sqlStatements: string[] = [];
      const reporter = CodeGenReporter.Instance;

      // Count fields with blank Category that the LLM omitted (FM2 re-trigger loop tracking)
      const proposedNames = new Set(fieldCategories.map(fc => (fc.fieldName ?? '').trim().toLowerCase()));
      let omittedBlankCount = 0;
      for (const field of fields) {
         const isBlankCategory = !field.Category || field.Category.trim() === '';
         if (isBlankCategory && field.AutoUpdateCategory && !proposedNames.has(field.Name.trim().toLowerCase())) {
            omittedBlankCount++;
         }
      }
      if (omittedBlankCount > 0) {
         reporter.counter('ai.fieldsOmittedByLLM', omittedBlankCount);
      }

      for (const fieldCategory of fieldCategories) {
         const field = this.findFieldByName(fields, fieldCategory.fieldName);

         if (!field) {
            logError(`Form layout returned invalid fieldName: '${fieldCategory.fieldName}' not found in entity`);
            continue;
         }

         const lockCtx: FieldLockContext = {
            IsNewEntity: ctx.isNewEntity,
            IsNewField: ManageMetadataBase.isFieldNew(entity.ID, field.Name),
            DescriptionReopened: ManageMetadataBase.isDisplayNameReopened(entity.ID, field.Name),
            TypeReopened: ManageMetadataBase.isTypeReopened(entity.ID, field.Name),
            ExistingCategories: existingCategories,
         };

         const update = ComputeFieldMetadataUpdate(
            field,
            fieldCategory,
            lockCtx,
            this.validateExtendedType.bind(this),
            (val, fn) => this.sanitizeCodeType(val, fn ?? field.Name, entity.Name)
         );

         for (const skip of update.Skipped) {
            if (skip.reason === 'locked') {
               reporter.counter('ai.fieldsLocked');
            } else if (skip.reason === 'invalid') {
               reporter.counter('ai.fieldsInvalidProposal');
            }
         }

         const setClauses: string[] = [];

         if (update.Category !== undefined) {
            setClauses.push(`Category = '${update.Category.replace(/'/g, "''")}'`);
         }
         if (update.GeneratedFormSection !== undefined) {
            setClauses.push(`GeneratedFormSection = 'Category'`);
         }
         if (update.DisplayName !== undefined) {
            setClauses.push(`DisplayName = '${update.DisplayName.replace(/'/g, "''")}'`);
         }
         if (update.ExtendedType !== undefined) {
            const extVal = update.ExtendedType === null ? 'NULL' : `'${update.ExtendedType.replace(/'/g, "''")}'`;
            setClauses.push(`ExtendedType = ${extVal}`);
         }
         if (update.CodeType !== undefined) {
            const codeVal = update.CodeType === null ? 'NULL' : `'${update.CodeType.replace(/'/g, "''")}'`;
            setClauses.push(`CodeType = ${codeVal}`);
         }

         if (setClauses.length > 0) {
            sqlStatements.push(`\n-- UPDATE Entity Field Category Info ${entity.Name}.${field.Name} \nUPDATE ${this.qs(MjCoreSchema(), 'EntityField')}
SET 
   ${setClauses.join(',\n   ')}
WHERE 
   ID = '${field.ID}'`);
         }
      }

      if (sqlStatements.length > 0) {
         try {
            await this.logSQLBatchAndExecute(pool, sqlStatements, `Set categories for ${sqlStatements.length} fields`, false);
         }
         catch (ex) {
            logError('Error Applying Field Categories', ex)
         }
      }
   }

   /**
    * Sets the entity icon if the entity doesn't already have one.
    */
   protected async applyEntityIcon(
      pool: CodeGenConnection,
      entityId: string,
      entityIcon: string,
      entityName?: string
   ): Promise<void> {
      if (!entityIcon || entityIcon.trim().length === 0) return;

      const checkSQL = `SELECT Icon FROM ${this.qs(MjCoreSchema(), 'Entity')} WHERE ID = '${entityId}'`;
      const entityCheck = await this.runQuery(pool, checkSQL);

      if (entityCheck.recordset.length > 0) {
         const currentIcon = entityCheck.recordset[0].Icon;
         if (!currentIcon || currentIcon.trim().length === 0) {
            const escapedIcon = entityIcon.replace(/'/g, "''");
            const updateSQL = `
               UPDATE ${this.qs(MjCoreSchema(), 'Entity')}
               SET ${this.qi('Icon')} = '${escapedIcon}', ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}
               WHERE ${this.qi('ID')} = '${entityId}'
            `;
            try {
               await this.logSQLAndExecute(pool, updateSQL, `Set entity icon to ${entityIcon}`, false);
               logStatus(`  Set entity icon: ${entityIcon}`);
            }
            catch (ex) {
               logError('Error Applying Entity Icon', ex);
            }
         }
      }
   }

   /**
    * Upserts FieldCategoryInfo (new format) and FieldCategoryIcons (legacy format) in EntitySetting.
    *
    * The incoming map is MERGED into what is stored, never written over it (#5369). For an existing
    * entity the LLM describes only the categories of the fields it was shown (the new ones), so a
    * replace dropped every other category's icon and description, and with them the IS-A
    * `inheritedFromEntity*` markers the generated form reads. See {@link MergeFieldCategoryInfo}.
    */
   protected async applyCategoryInfoSettings(
      pool: CodeGenConnection,
      entityId: string,
      categoryInfo: Record<string, FieldCategoryInfo>,
      _entityName?: string
   ): Promise<void> {
      if (!categoryInfo || Object.keys(categoryInfo).length === 0) return;

      const ENTITY_SETTING_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

      // Upsert FieldCategoryInfo (new format)
      const checkNewSQL = `SELECT ${this.qi('ID')}, ${this.qi('Value')} FROM ${this.qs(MjCoreSchema(), 'EntitySetting')} WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = 'FieldCategoryInfo'`;
      const existingNew = await this.runQuery(pool, checkNewSQL);

      // What the LEGACY setting gets written from: the merged map when the stored value could be read,
      // otherwise the incoming map (the same thing it was written from before merging existed).
      let infoToStore: Record<string, FieldCategoryInfo> = categoryInfo;

      if (existingNew.recordset.length > 0) {
         const stored = ManageMetadataBase.ParseStoredSettingObject<Record<string, FieldCategoryInfo>>(existingNew.recordset[0].Value);
         // An unreadable stored value is overwritten with the incoming map, as it was before merging:
         // there is nothing in it to keep.
         infoToStore = stored ? ManageMetadataBase.MergeFieldCategoryInfo(stored, categoryInfo) : categoryInfo;
         const isMatch = stored !== null && DeepEqualJSON(stored, infoToStore);

         if (!isMatch) {
            const infoJSON = CanonicalJSONStringify(infoToStore, 2).replace(/'/g, "''");
            try {
               await this.logSQLAndExecute(pool, `
                  UPDATE ${this.qs(MjCoreSchema(), 'EntitySetting')}
                  SET ${this.qi('Value')} = '${infoJSON}', ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}
                  WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = 'FieldCategoryInfo'
               `, `Update FieldCategoryInfo setting for entity`, false);
            }
            catch (ex) {
               logError('Error Applying Category Info Settings: Part 1', ex)
            }
         }
      } else {
         const infoJSON = CanonicalJSONStringify(categoryInfo, 2).replace(/'/g, "''");
         const newId = uuidv5(`${entityId}|FieldCategoryInfo`, ENTITY_SETTING_NAMESPACE);
         try {
            const checkQuery = `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'EntitySetting')} WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = 'FieldCategoryInfo'`;
            const insertSQL = `INSERT INTO ${this.qs(MjCoreSchema(), 'EntitySetting')} (${this.qi('ID')}, ${this.qi('EntityID')}, ${this.qi('Name')}, ${this.qi('Value')}, ${this.qi(EntityInfo.CreatedAtFieldName)}, ${this.qi(EntityInfo.UpdatedAtFieldName)})
               VALUES ('${newId}', '${entityId}', 'FieldCategoryInfo', '${infoJSON}', ${this.utcNow()}, ${this.utcNow()})`;
            const sSQL = this.conditionalInsert(checkQuery, insertSQL);
            await this.logSQLAndExecute(pool, sSQL, `Insert FieldCategoryInfo setting for entity`, false);
         }
         catch (ex) {
            logError('Error Applying Category Info Settings: Part 2', ex)
         }
      }

      // Also upsert legacy FieldCategoryIcons for backwards compatibility
      const iconsOnly: Record<string, string> = {};
      for (const [category, info] of Object.entries(infoToStore)) {
         if (info && typeof info === 'object' && 'icon' in info) {
            iconsOnly[category] = info.icon;
         }
      }

      const checkLegacySQL = `SELECT ${this.qi('ID')}, ${this.qi('Value')} FROM ${this.qs(MjCoreSchema(), 'EntitySetting')} WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = 'FieldCategoryIcons'`;
      const existingLegacy = await this.runQuery(pool, checkLegacySQL);

      if (existingLegacy.recordset.length > 0) {
         const storedIcons = ManageMetadataBase.ParseStoredSettingObject<Record<string, string>>(existingLegacy.recordset[0].Value);
         // Same merge rule: a category only the legacy setting knows keeps its icon.
         const iconsToStore: Record<string, string> = storedIcons ? { ...storedIcons, ...iconsOnly } : iconsOnly;
         const isMatch = storedIcons !== null && DeepEqualJSON(storedIcons, iconsToStore);

         if (!isMatch) {
            const iconsJSON = CanonicalJSONStringify(iconsToStore, 2).replace(/'/g, "''");
            try {
               await this.logSQLAndExecute(pool, `
                  UPDATE ${this.qs(MjCoreSchema(), 'EntitySetting')}
                  SET ${this.qi('Value')} = '${iconsJSON}', ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}
                  WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = 'FieldCategoryIcons'
               `, `Update FieldCategoryIcons setting (legacy)`, false);
            }
            catch (ex) {
               logError('Error Applying Category Info Settings: Part 3', ex)
            }
         }
      } else {
         const iconsJSON = CanonicalJSONStringify(iconsOnly, 2).replace(/'/g, "''");
         const newId = uuidv5(`${entityId}|FieldCategoryIcons`, ENTITY_SETTING_NAMESPACE);
         try {
            const checkQuery = `SELECT 1 FROM ${this.qs(MjCoreSchema(), 'EntitySetting')} WHERE ${this.qi('EntityID')} = '${entityId}' AND ${this.qi('Name')} = 'FieldCategoryIcons'`;
            const insertSQL = `INSERT INTO ${this.qs(MjCoreSchema(), 'EntitySetting')} (${this.qi('ID')}, ${this.qi('EntityID')}, ${this.qi('Name')}, ${this.qi('Value')}, ${this.qi(EntityInfo.CreatedAtFieldName)}, ${this.qi(EntityInfo.UpdatedAtFieldName)})
               VALUES ('${newId}', '${entityId}', 'FieldCategoryIcons', '${iconsJSON}', ${this.utcNow()}, ${this.utcNow()})`;
            const sSQL = this.conditionalInsert(checkQuery, insertSQL);
            await this.logSQLAndExecute(pool, sSQL, `Insert FieldCategoryIcons setting (legacy)`, false);
         }
         catch (ex) {
            logError('Error Applying Category Info Settings: Part 4', ex)
         }
      }
   }

   /**
    * Merges an incoming FieldCategoryInfo map into the stored one (#5369):
    *  - a category only the stored map has is kept as it is;
    *  - a category only the incoming map has is added;
    *  - a category both have keeps its stored properties and takes each property the incoming entry
    *    sets. So an LLM entry that redescribes an inherited category (icon and description only)
    *    does not drop its `inheritedFromEntityID` / `inheritedFromEntityName`.
    * Neither input is modified.
    */
   public static MergeFieldCategoryInfo(
      stored: Record<string, FieldCategoryInfo>,
      incoming: Record<string, FieldCategoryInfo>
   ): Record<string, FieldCategoryInfo> {
      const merged: Record<string, FieldCategoryInfo> = { ...stored };
      for (const [category, info] of Object.entries(incoming)) {
         const existing = merged[category];
         merged[category] = existing && typeof existing === 'object' && info && typeof info === 'object'
            ? { ...existing, ...ManageMetadataBase.withoutUndefined(info) }
            : info;
      }
      return merged;
   }

   /** A copy of `info` without the keys whose value is undefined, so a spread does not erase them. */
   private static withoutUndefined(info: FieldCategoryInfo): Partial<FieldCategoryInfo> {
      const out: Partial<FieldCategoryInfo> = {};
      for (const [key, value] of Object.entries(info) as Array<[keyof FieldCategoryInfo, string | undefined]>) {
         if (value !== undefined) {
            out[key] = value;
         }
      }
      return out;
   }

   /**
    * Parses an EntitySetting value holding a JSON object. Returns null for anything that is not a
    * JSON object (unparseable text, an array, a scalar), so the caller treats it as unreadable.
    */
   public static ParseStoredSettingObject<T extends object>(rawValue: unknown): T | null {
      try {
         const parsed: unknown = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
         return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as T : null;
      } catch {
         return null;
      }
   }

   /**
    * Applies entity importance analysis to MJApplicationEntity records.
    * Only called for NEW entities to set DefaultForNewUser.
    */
   protected async applyEntityImportance(
      pool: CodeGenConnection,
      entityId: string,
      importance: { defaultForNewUser: boolean; entityCategory: string; confidence: string; reasoning: string },
      entityName?: string
   ): Promise<void> {
      const updateSQL = `
         UPDATE ${this.qs(MjCoreSchema(), 'ApplicationEntity')}
         SET ${this.qi('DefaultForNewUser')} = ${this.boolLit(importance.defaultForNewUser)}, ${this.qi(EntityInfo.UpdatedAtFieldName)} = ${this.utcNow()}
         WHERE ${this.qi('EntityID')} = '${entityId}'
      `;

      try {
         await this.logSQLAndExecute(pool, updateSQL,
            `Set DefaultForNewUser=${importance.defaultForNewUser} for NEW entity (category: ${importance.entityCategory}, confidence: ${importance.confidence})`, false);

         logStatus(`  Entity importance (NEW Entity): ${importance.entityCategory} (defaultForNewUser: ${importance.defaultForNewUser}, confidence: ${importance.confidence})`);
         logStatus(`    Reasoning: ${importance.reasoning}`);
      }
      catch (ex) {
         logError('Error Applying Entity Importance', ex)
      }
   }

   /**
    * Executes the given SQL query using the given ConnectionPool object.
    * If the appendToLogFile parameter is true, the query will also be appended to the log file.
    * Note that in order to append to the log file, ManageMetadataBase.manageMetaDataLogging must be called first.
    * @param pool - The ConnectionPool object to use to execute the query.
    * @param query - The SQL query to execute.
    * @param description - A description of the query to append to the log file.
    * @param isRecurringScript - if set to true tells the logger that the provided SQL represents a recurring script meaning it is something that is executed, generally, for all CodeGen runs. In these cases, the Config settings can result in omitting these recurring scripts from being logged because the configuration environment may have those recurring scripts already set to run after all run-specific migrations get run.
    * @returns - The result of the query execution.
    */
   /**
    * Either appends a dialect-quoted SQL statement to an in-progress transactional buffer, or
    * executes and logs it immediately when no buffer is active (direct single-statement callers).
    */
   private async recordOrExecuteSQL(
      pool: CodeGenConnection,
      query: string,
      description: string,
      sqlBuffer?: BufferedSQLStatement[],
   ): Promise<void> {
      if (sqlBuffer) {
         sqlBuffer.push({ Sql: this.qsql(query), Description: description });
         return;
      }
      await this.logSQLAndExecute(pool, query, description);
   }

   /**
    * Executes buffered DML statements atomically inside a single database transaction (via
    * `pool.beginTransaction()` when supported, else as a single `AtomicBatchSQL` batch), rolling
    * back on any failure and publishing statements to `SQLLogging` ONLY after the commit succeeds.
    */
   private async executeBufferedSQLTransaction(
      pool: CodeGenConnection,
      statements: readonly BufferedSQLStatement[],
   ): Promise<void> {
      if (statements.length === 0) {
         return;
      }
      if (configInfo.SQLOutput?.enabled && !SQLLogging.SQLLoggingFilePath) {
         throw new Error(
            'SQLOutput.enabled but no CodeGen_Run log file is open. Refusing to apply metadata SQL with no artifact. ' +
            'Run `mj codegen` from the Open App directory (mj-app.json) or pass --sql-output-dir.'
         );
      }

      const tx = typeof pool.beginTransaction === 'function' ? await pool.beginTransaction() : null;
      const hasValidTx = tx !== null
         && typeof tx.query === 'function'
         && typeof tx.commit === 'function'
         && typeof tx.rollback === 'function';

      if (hasValidTx) {
         try {
            for (const stmt of statements) {
               await tx.query(stmt.Sql);
            }
            await tx.commit();
         } catch (err: unknown) {
            try {
               await tx.rollback();
            } catch (rollbackErr: unknown) {
               logError(`Rollback failed after virtual/external entity field sync error: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
            }
            throw err;
         }
      } else {
         const combined = ManageMetadataBase.TerminateStatements(statements.map(s => s.Sql)).join('\n');
         const atomicSQL = ManageMetadataBase.AtomicBatchSQL(combined, this.dialect.PlatformKey);
         await pool.query(atomicSQL);
      }

      for (const stmt of statements) {
         await SQLLogging.AppendToSQLLogFile(stmt.Sql, stmt.Description, false, false, this.dbProvider.BatchSeparator);
      }
   }

   private async logSQLAndExecute(pool: CodeGenConnection, query: string, description?: string, isRecurringScript: boolean = false, includeBatchSeparator: boolean = false, batchSeparator: string = 'GO', requiresOwnBatch: boolean = false): Promise<any> {
      return await SQLLogging.LogSQLAndExecute(pool, this.qsql(query), description, isRecurringScript, includeBatchSeparator, batchSeparator, requiresOwnBatch);
   }

   /**
    * Logs and executes a sequence of SQL statements as a single batch.
    *
    * Each statement is dialect-quoted (via `qsql`), has its trailing
    * whitespace/`;` trimmed, then gets a single `;` re-appended. Statements
    * are joined with `\n` and sent through `LogSQLAndExecute` so PG's strict
    * parser sees properly-terminated boundaries between statements.
    *
    * Use this instead of `statements.join('\n')` followed by
    * `LogSQLAndExecute(...)`. SQL Server tolerated the unterminated form;
    * PG does not. SS still accepts the explicitly-terminated batch, so
    * this is a no-cost upgrade for both dialects.
    *
    * Empty / whitespace-only statements are filtered out. Returns
    * `undefined` (no execution) when nothing remains.
    */
   private async logSQLBatchAndExecute(
      pool: CodeGenConnection,
      statements: string[],
      description?: string,
      isRecurringScript: boolean = false,
      includeBatchSeparator: boolean = false,
      batchSeparator: string = 'GO'
   ): Promise<any> {
      const terminated = ManageMetadataBase.TerminateStatements(statements);
      if (terminated.length === 0) return undefined;
      return await this.logSQLAndExecute(pool, terminated.join('\n'), description, isRecurringScript, includeBatchSeparator, batchSeparator);
   }

   /**
    * Like {@link logSQLBatchAndExecute}, but the database applies the batch all or nothing (see
    * {@link AtomicBatchSQL}). The migration log gets the plain statements, as before: a migration
    * already runs as one unit, and a transaction wrapper there would have to survive the
    * PostgreSQL conversion.
    */
   private async logSQLBatchAndExecuteAtomically(pool: CodeGenConnection, statements: string[], description?: string): Promise<void> {
      const terminated = ManageMetadataBase.TerminateStatements(statements);
      if (terminated.length === 0) return;
      const logged = this.qsql(terminated.join('\n'));
      await SQLLogging.LogSQLAndExecute(pool, logged, description, false, false, undefined, false, ManageMetadataBase.AtomicBatchSQL(logged, DbPlatform()));
   }

   /** Each statement trimmed of trailing terminators and re-terminated with one `;`; empty ones dropped. */
   public static TerminateStatements(statements: readonly string[]): string[] {
      const terminated: string[] = [];
      for (const s of statements) {
         const trimmed = TrimTrailingStatementTerminators(s ?? '');
         if (trimmed.length === 0) continue;
         terminated.push(`${trimmed};`);
      }
      return terminated;
   }

   /**
    * The text that makes a batch of terminated statements apply all or nothing.
    *
    * - SQL Server: `SET XACT_ABORT ON`, then an explicit transaction inside TRY/CATCH. The CATCH rolls
    *   back and re-throws, so the caller sees the original error. A client-side timeout is an
    *   attention signal that skips the CATCH; `XACT_ABORT` makes the server roll the transaction back
    *   then, so the pooled connection is not handed to later writes with the transaction still open
    *   (those writes would be undone when the connection closes). The option lasts only for this
    *   call: `query()` runs the text through `sp_executesql`, and a SET there ends with it.
    * - PostgreSQL: the batch unchanged. Several statements sent in one simple query already run as
    *   one implicit transaction that rolls back on any error; an explicit `BEGIN … COMMIT` there would
    *   instead leave the pooled connection in an aborted transaction after a failure.
    */
   public static AtomicBatchSQL(batch: string, platform: string): string {
      if (platform === 'postgresql') {
         return batch;
      }
      return `SET XACT_ABORT ON;\nBEGIN TRY\nBEGIN TRANSACTION;\n${batch}\nCOMMIT TRANSACTION;\nEND TRY\nBEGIN CATCH\nIF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;\nTHROW;\nEND CATCH`;
   }
}
