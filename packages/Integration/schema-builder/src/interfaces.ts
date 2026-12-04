/**
 * Integration Schema Builder — Shared Interfaces
 *
 * These interfaces define the contracts between the Schema Builder's components
 * and between connectors and the Schema Builder.
 */

// ─── Database Platform ──────────────────────────────────────────────

/** Supported database platforms for DDL generation. */
export type DatabasePlatform = 'sqlserver' | 'postgresql';

// ─── Source Schema (from engine — canonical definitions) ────────────
// Re-exported from @memberjunction/integration-engine where they are
// defined as part of the connector contract (BaseIntegrationConnector.IntrospectSchema).
import type {
    SourceSchemaInfo as _SourceSchemaInfo,
    SourceObjectInfo as _SourceObjectInfo,
    SourceFieldInfo as _SourceFieldInfo,
    SourceRelationshipInfo as _SourceRelationshipInfo,
} from '@memberjunction/integration-engine';
import type { SchemaFieldType } from '@memberjunction/sql-dialect';

export type SourceSchemaInfo = _SourceSchemaInfo;
export type SourceObjectInfo = _SourceObjectInfo;
export type SourceFieldInfo = _SourceFieldInfo;
export type SourceRelationshipInfo = _SourceRelationshipInfo;

// ─── Target Configuration (user customizations) ────────────────────

/** User's customization of a target table to be created. */
export interface TargetTableConfig {
    /** Source object this table maps from. */
    SourceObjectName: string;
    /** Target database schema name (e.g., "hubspot", "ym"). */
    SchemaName: string;
    /** Target table name (e.g., "Deal", "Member"). */
    TableName: string;
    /** MJ entity display name (e.g., "HubSpot Deal", "YM Member"). */
    EntityName: string;
    /** Human-readable description for the table (emitted as MS_Description on SQL Server and COMMENT ON TABLE on PostgreSQL). */
    Description?: string;
    /**
     * Primary key field name(s) from the source system.
     * These columns receive a non-unique index (`IX_{Schema}_{Table}_PK`) and are registered as soft PKs.
     * Supports composite PKs (multiple fields). Must be a subset of Columns.
     */
    PrimaryKeyFields: string[];
    /** Column configurations (includes PK fields — they are regular columns). */
    Columns: TargetColumnConfig[];
    /** Soft FK relationships to configure. */
    SoftForeignKeys: SoftFKEntry[];
    /**
     * Optional organic key column tuples (cross-system natural match keys, e.g., [['Email']]).
     * Each tuple receives a non-unique index (`IX_{Schema}_{Table}_OK_{Cols}`).
     */
    OrganicKeyFields?: string[][];
    /**
     * Optional soft-delete indicator column declaration for this mirror entity (#6805 E10).
     * Only emitted when {@link SchemaBuilderInput.EnableDeleteIndicator} is explicitly `true`.
     */
    DeleteIndicator?: DeleteIndicatorConfig;
}

/**
 * Declares a source-owned soft-delete indicator column on a mirror table (#6805 E10).
 */
export interface DeleteIndicatorConfig {
    /** Physical target column name (e.g., `cst_delete_flag`). */
    FieldName: string;
    /** Value that denotes a deleted row (e.g., `'1'`, `'Y'`, `'Deleted'`). */
    DeletedValue: string;
    /** Optional value that denotes a live row (e.g., `'0'`, `'N'`, `'Active'`). */
    LiveValue?: string | null;
}

/** User's customization of a single column. */
export interface TargetColumnConfig {
    /** Name of the field in the source object. */
    SourceFieldName: string;
    /** Column name in the target table. */
    TargetColumnName: string;
    /** SQL type for the target platform (populated by TypeMapper). */
    TargetSqlType: string;
    /** Whether the column allows NULLs. */
    IsNullable: boolean;
    /** Max length for string columns (null if not applicable). */
    MaxLength: number | null;
    /** Precision for numeric columns (null if not applicable). */
    Precision: number | null;
    /** Scale for numeric columns (null if not applicable). */
    Scale: number | null;
    /** Default value SQL expression (null if none). */
    DefaultValue: string | null;
    /** Human-readable description for the column (emitted as MS_Description on SQL Server and COMMENT ON COLUMN on PostgreSQL). */
    Description?: string;
}

// ─── Soft Foreign Keys ──────────────────────────────────────────────

/** A single soft FK entry for additionalSchemaInfo. */
export interface SoftFKEntry {
    /** Schema containing the table with the FK column. */
    SchemaName: string;
    /** Table containing the FK column. */
    TableName: string;
    /** Column name that references another table. */
    FieldName: string;
    /** Schema of the target (referenced) table. */
    TargetSchemaName: string;
    /** Target (referenced) table name. */
    TargetTableName: string;
    /** Target (referenced) field name (usually "ID"). */
    TargetFieldName: string;
}

// ─── Schema Evolution ───────────────────────────────────────────────

/** Describes the current state of an existing table in the target database. */
export interface ExistingTableInfo {
    SchemaName: string;
    TableName: string;
    Columns: ExistingColumnInfo[];
    /** Existing index names on the table (optional; used to skip already-present indexes in diffs). */
    Indexes?: string[];
}

/** Describes an existing column in a target table. */
export interface ExistingColumnInfo {
    Name: string;
    SqlType: string;
    IsNullable: boolean;
    MaxLength: number | null;
    Precision: number | null;
    Scale: number | null;
}

/** Result of diffing source schema against existing table. */
export interface SchemaDiff {
    /** Columns that exist in source but not in target — need ALTER TABLE ADD. */
    AddedColumns: TargetColumnConfig[];
    /** Columns that exist in both but with different types — need ALTER TABLE ALTER. */
    ModifiedColumns: ColumnModification[];
    /** Columns that exist in target but not in source — deprecated (no physical drop). */
    RemovedColumns: string[];
    /** Warnings about skipped changes (PK type changes, etc.) — reported but not executed. */
    Warnings: string[];
    /** Soft PK, Soft FK, and Organic Key indexes to ensure on the table. */
    AddedIndexes?: Array<{ IndexName: string; Columns: string[] }>;
}

/** Describes a column type/nullability change. */
export interface ColumnModification {
    ColumnName: string;
    OldType: string;
    NewType: string;
    OldNullable: boolean;
    NewNullable: boolean;
}

// ─── Type Mapping ───────────────────────────────────────────────────

/** Maps a generic source type to platform-specific SQL types. */
export interface TypeMappingEntry {
    /** Generic source type — a dialect-abstraction SchemaFieldType (e.g., "string", "integer"). */
    SourceType: SchemaFieldType;
    /** SQL Server type template (e.g., "NVARCHAR(n)"). */
    SqlServerType: string;
    /** PostgreSQL type template (e.g., "VARCHAR(n)"). */
    PostgresType: string;
    /** MJ EntityField.Type value (informational — CodeGen discovers actual type). */
    MJFieldType: string;
}

// ─── Emitted Files ──────────────────────────────────────────────────

/** A single file produced by the Schema Builder. */
export interface EmittedFile {
    /** Relative path from repo root (e.g., "migrations/v2/V2026...sql"). */
    FilePath: string;
    /** Full file content. */
    Content: string;
    /** Human-readable description of what this file does. */
    Description: string;
}

/** Metadata for a migration file header comment. */
export interface MigrationMetadata {
    /** Source system name (e.g., "HubSpot", "YourMembership"). */
    SourceType: string;
    /** Source object being migrated (e.g., "Deal", "Member"). */
    ObjectName: string;
    /** Action description (e.g., "CreateSchema", "CreateDealTable"). */
    Action: string;
    /** Who/what generated this migration. */
    GeneratedBy: string;
    /** ISO timestamp of generation. */
    Timestamp: string;
}

// ─── Schema Builder Input/Output ────────────────────────────────────

/** Complete input to the SchemaBuilder orchestrator. */
export interface SchemaBuilderInput {
    /** Introspected source schema from connector. */
    SourceSchema: SourceSchemaInfo;
    /** User's customizations for target tables. */
    TargetConfigs: TargetTableConfig[];
    /** Target database platform. */
    Platform: DatabasePlatform;
    /** Current MJ version for migration naming. */
    MJVersion: string;
    /** Source system name (e.g., "HubSpot"). */
    SourceType: string;
    /**
     * Opt-in flag to emit `DeleteType = 'Soft'` + `DeleteIndicator*` metadata for target tables
     * that declare {@link TargetTableConfig.DeleteIndicator} (#6805 E10). Defaults to `false` so
     * existing connectors are unaffected until explicitly opted in.
     */
    EnableDeleteIndicator?: boolean;
    /**
     * Absolute path to the additionalSchemaInfo JSON file — pass `RuntimeSchemaManager.AdditionalSchemaInfoPath`
     * so the builder merges into the same file RSU writes and CodeGen reads. A relative path resolves
     * against process.cwd(), which need not be the directory CodeGen resolves against (#5858).
     */
    AdditionalSchemaInfoPath: string;
    /** Path to migrations directory (e.g., "migrations/v2"). */
    MigrationsDir: string;
    /** Path to metadata directory (e.g., "metadata"). */
    MetadataDir: string;
    /** Current state of target tables (for evolution scenarios). Empty array for new tables. */
    ExistingTables: ExistingTableInfo[];
    /** EntitySettings for any __mj target entities (keyed by entity name). */
    EntitySettingsForTargets: Record<string, Array<{ Name: string; Value: string }>>;
}

/** Complete output of the SchemaBuilder orchestrator. */
export interface SchemaBuilderOutput {
    /** Migration SQL files to write. */
    MigrationFiles: EmittedFile[];
    /** Updated additionalSchemaInfo JSON content. */
    AdditionalSchemaInfoUpdate: EmittedFile | null;
    /** Metadata JSON files for mj-sync. */
    MetadataFiles: EmittedFile[];
    /** Warnings generated during processing (non-fatal). */
    Warnings: string[];
    /** Errors that prevented processing (fatal). */
    Errors: string[];
}

/** Result of an access control check. */
export interface AccessControlResult {
    Allowed: boolean;
    Reason: string;
}
