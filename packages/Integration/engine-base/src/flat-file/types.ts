/**
 * Supported flat-file input formats for generic flat-file integration imports.
 */
export type FlatFileFormat = 'csv' | 'tsv' | 'xlsx';

/**
 * Inferred logical column data types produced by flat-file column profiling.
 */
export type FlatFileColumnDataType =
    | 'string'
    | 'integer'
    | 'number'
    | 'boolean'
    | 'date'
    | 'datetime'
    | 'uuid'
    | 'email'
    | 'currency';

/**
 * Scalar cell value extracted from a flat-file row.
 */
export type FlatFileCellValue = string | number | boolean | null;

/**
 * A single parsed flat-file row keyed by header name.
 */
export type FlatFileRow = Record<string, FlatFileCellValue>;

/**
 * Statistical profile for a single column in a parsed flat-file sheet.
 */
export interface FlatFileColumnProfile {
    /** Column header name as it appears (after duplicate disambiguation). */
    Name: string;
    /** Normalized snake_case lowercase representation of the header name. */
    NormalizedName: string;
    /** Zero-based column position in the sheet. */
    Index: number;
    /** Best-fit inferred data type across all non-null values in the column. */
    InferredType: FlatFileColumnDataType;
    /** Number of rows where this column is null or empty. */
    NullCount: number;
    /** Number of rows where this column has a non-null value. */
    NonNullCount: number;
    /** Number of distinct non-null stringified values observed in this column. */
    DistinctCount: number;
    /** Up to 5 representative non-null sample values from the column. */
    SampleValues: string[];
    /** Maximum observed character length across non-null values. */
    MaxLength: number;
}

/**
 * Deterministic fingerprint for recognizing recurring flat-file column layouts.
 */
export interface FlatFileLayoutFingerprint {
    /** 16-character lowercase hex FNV-1a 64-bit hash over normalized column headers. */
    Hash: string;
    /** Normalized header names in sheet order. */
    NormalizedHeaders: string[];
    /** Number of columns in the sheet. */
    ColumnCount: number;
    /** Sheet name (empty string for single-sheet delimited files when unspecified). */
    SheetName: string;
}

/**
 * Parsed tabular sheet from a CSV, TSV, or XLSX file.
 */
export interface FlatFileParsedSheet {
    /** Worksheet or logical sheet name. */
    SheetName: string;
    /** Source file name. */
    FileName: string;
    /** Detected or declared flat-file format. */
    Format: FlatFileFormat;
    /** Ordered disambiguated header names. */
    Headers: string[];
    /** Parsed rows keyed by header name. */
    Rows: FlatFileRow[];
    /** Per-column profiles matching Headers order. */
    Columns: FlatFileColumnProfile[];
    /** Total number of data rows parsed. */
    RowCount: number;
    /** Optional 1-based source line/row number for each entry in {@link Rows} (accurate across leading/interior blank rows). */
    RowSourceNumbers?: number[];
    /** Whether the sheet's first row was treated as a header row (defaults to true). */
    HasHeaderRow?: boolean;
    /** Non-fatal parse diagnostics (e.g. Excel error cells or uncached formula cells coerced to null). */
    ParseWarnings?: string[];
    /** Deterministic layout fingerprint for saved-layout matching. */
    Fingerprint: FlatFileLayoutFingerprint;
}

/**
 * Options for parsing delimited text (CSV/TSV/custom delimiter).
 */
export interface FlatFileParseDelimitedOptions {
    /** Source file name used for metadata and format inference. */
    FileName?: string;
    /** Logical sheet name (defaults to file basename without extension or 'Sheet1'). */
    SheetName?: string;
    /** Explicit delimiter character; auto-detected when omitted. */
    Delimiter?: string;
    /** Whether the first row contains column headers. Defaults to true. */
    HasHeaderRow?: boolean;
}

/**
 * Unified input payload accepted by {@link ParseFlatFileInput}.
 */
export interface FlatFileParseInput {
    /** Original file name (e.g. 'customers.csv', 'orders.xlsx'). */
    FileName: string;
    /** UTF-8 text content for CSV/TSV files. */
    ContentText?: string;
    /** Raw binary bytes for XLSX files (or UTF-8 bytes for CSV/TSV). */
    ContentBytes?: Uint8Array;
    /** Explicit format override; inferred from FileName extension when omitted. */
    Format?: FlatFileFormat;
    /** Optional delimiter override for delimited text files. */
    Delimiter?: string;
    /** Optional logical sheet name for delimited text files. */
    SheetName?: string;
    /** Whether delimited input includes a header row. Defaults to true. */
    HasHeaderRow?: boolean;
}

/**
 * Minimal entity field metadata contract compatible with live MJ EntityFieldInfo
 * and deterministic test fixtures.
 */
export interface FlatFileEntityFieldDescriptor {
    /** Database/API field name on the target MJ entity. */
    Name: string;
    /** Optional user-facing display name. */
    DisplayName?: string;
    /** Logical or SQL data type (e.g. 'nvarchar', 'int', 'decimal', 'uniqueidentifier', 'bit', 'datetimeoffset'). */
    Type: string;
    /** Whether NULL values are allowed at rest. */
    AllowsNull: boolean;
    /** Whether the column defines a database default value. */
    HasDefault: boolean;
    /** Whether this field is part of the entity primary key. */
    IsPrimaryKey: boolean;
    /** Whether the primary key auto-increments on insert. */
    AutoIncrement?: boolean;
    /** Whether the field is read-only (virtual, computed, audit, or PK). */
    IsReadOnly?: boolean;
    /** Whether the field is view-only/virtual. */
    IsVirtual?: boolean;
    /** Maximum character length for bounded string columns, or null when unbounded/non-string. */
    MaxLength?: number | null;
    /** Numeric precision when applicable. */
    Precision?: number | null;
    /** Numeric scale when applicable. */
    Scale?: number | null;
    /** Target entity ID when this field is a foreign key. */
    RelatedEntityID?: string | null;
    /** Target entity name when this field is a foreign key. */
    RelatedEntityName?: string | null;
    /** Target key field name on the related entity. */
    RelatedEntityFieldName?: string | null;
    /** Whether this column alone carries a unique constraint. */
    IsUnique?: boolean;
    /** Value list constraint mode from MJ entity metadata ('List' enforces AllowedValues). */
    ValueListType?: 'None' | 'List' | 'ListOrUserEntry';
    /** Permitted values when ValueListType is 'List' or 'ListOrUserEntry'. */
    AllowedValues?: readonly string[];
    /** Optional field description for AI/UI context. */
    Description?: string | null;
}

/**
 * Minimal entity metadata contract compatible with live MJ EntityInfo
 * and deterministic test fixtures.
 */
export interface FlatFileEntityDescriptor {
    /** Entity UUID. */
    ID: string;
    /** Canonical MJ entity name (e.g. 'Customers', 'Orders'). */
    Name: string;
    /** Optional display name. */
    DisplayName?: string;
    /** Optional database schema name. */
    SchemaName?: string;
    /** Optional entity description. */
    Description?: string | null;
    /** Field descriptors on the entity. */
    Fields: FlatFileEntityFieldDescriptor[];
}

/**
 * Foreign-key dependency descriptor for one entity in a load layer.
 */
export interface FlatFileEntityForeignKey {
    /** Foreign-key field name on the dependent entity. */
    FieldName: string;
    /** Referenced parent entity name. */
    RelatedEntityName: string;
    /** Referenced parent entity ID. */
    RelatedEntityID: string;
    /** Whether the foreign key is required (non-nullable). */
    IsRequired: boolean;
}

/**
 * Single entity entry in the topological load order.
 */
export interface FlatFileEntityLoadLayer {
    /** Target MJ entity name. */
    EntityName: string;
    /** Target MJ entity ID. */
    EntityID: string;
    /** Zero-based topological depth (0 = no in-scope parents). */
    Layer: number;
    /** In-scope parent entity names that must load before this entity. */
    DependsOnEntities: string[];
    /** Foreign-key relationships discovered on this entity. */
    ForeignKeys: FlatFileEntityForeignKey[];
}

/**
 * Result of topological FK ordering over a set of target entities.
 */
export interface FlatFileLoadOrderResult {
    /** Entities ordered by ascending Layer, then alphabetically by EntityName. */
    Layers: FlatFileEntityLoadLayer[];
    /** Flat ordered list of entity names matching Layers. */
    OrderedEntityNames: string[];
    /** True when a multi-entity dependency cycle was detected. */
    HasCycles: boolean;
    /** Entity names participating in or blocked by a real cycle. */
    CycleEntities: string[];
    /** Entity names that contain a self-referencing FK (handled cleanly without flagging a cycle). */
    SelfReferencingEntities: string[];
}

/**
 * Rule describing how a grouped source row (e.g. Quantity = 3) expands into N individual child records.
 */
export interface FlatFileRowExpansionRule {
    /** Source column holding the integer repetition count (>= 1). */
    QuantityColumn: string;
    /** Optional upper bound on per-row expansion count to guard against runaway inputs. */
    MaxExpansionPerRow?: number;
    /** Numeric/currency columns whose totals must be split proportionally across expanded rows with cent-exact conservation. */
    SplitAmountColumns?: string[];
    /** Optional destination field name receiving the 1-based sequence index (1..N). */
    SequenceFieldName?: string;
    /** Optional suffix format appended to the base external ID for expanded rows (defaults to '#{n}'). */
    ExternalIdSuffixFormat?: string;
}

/**
 * One expanded working row emitted by {@link ExpandGroupedRows}.
 */
export interface FlatFileExpandedWorkingRow {
    /** 1-based row number in the original sheet (header row = 1, first data row = 2). */
    SourceRowNumber: number;
    /** 1-based expansion index when the row was expanded (1..N). */
    ExpansionIndex?: number;
    /** Total rows produced from the source row. */
    TotalExpanded?: number;
    /** Column values for this working row (with split amounts applied). */
    Values: FlatFileRow;
}

/**
 * Result returned by {@link ExpandGroupedRows}.
 */
export interface FlatFileExpandedRowsResult {
    /** Expanded working rows ready for slicing and mapping. */
    Rows: FlatFileExpandedWorkingRow[];
    /** Additional records generated by expansion (sum of (N - 1) for rows with N > 1). */
    ExpandedRecordCount: number;
    /** Number of input source rows scanned before completing or hitting a scan/expansion cap. */
    ScannedRowCount?: number;
    /** Validation issues encountered during expansion (invalid or out-of-range quantities). */
    Issues: FlatFileValidationIssue[];
}

/**
 * Provenance of a column-to-field mapping entry.
 */
export type FlatFileMappingSource = 'saved-layout' | 'ai' | 'heuristic' | 'manual';

/**
 * Mapping from a single source sheet column to a destination MJ entity field.
 */
export interface FlatFileFieldMappingEntry {
    /** Source column header name in the sheet. */
    SourceColumn: string;
    /** Destination field name on the target MJ entity. */
    DestinationField: string;
    /** Optional JSON-serialized TransformStep[] pipeline executed by FieldMappingEngine. */
    TransformPipelineJson?: string | null;
    /** Whether this mapped field is part of the business key. */
    IsKeyField?: boolean;
    /** Optional fallback default value when the source cell is null/empty. */
    DefaultValue?: string | null;
    /** Confidence score (0..1) when generated by suggestions. */
    Confidence?: number;
    /** Human-readable explanation for why this mapping was chosen. */
    Rationale?: string;
    /** Origin of this mapping entry. */
    Source?: FlatFileMappingSource;
}

/**
 * Parent reference mapping linking a child slice's FK destination field to a parent entity's external key.
 */
export interface FlatFileReferenceMappingSpec {
    /** Foreign-key field name on the child MJ entity (e.g. 'CustomerID'). */
    DestinationField: string;
    /** Target parent MJ entity name (e.g. 'Customers'). */
    ParentEntityName: string;
    /** Source column in this slice's sheet carrying the parent's external key value. */
    SourceParentKeyColumn: string;
    /** Whether a missing/empty parent key fails pre-flight validation. */
    IsRequired: boolean;
}

/**
 * Specification for extracting one target MJ entity from a source sheet.
 * Multiple slices may reference the same sheet (splitting combined wide rows)
 * or separate sheets/files (cross-file linking).
 */
export interface FlatFileEntitySliceSpec {
    /** Unique identifier for this slice within the mapping spec. */
    SliceID: string;
    /** Source file name providing rows for this slice. */
    SourceFileName: string;
    /** Source sheet name within the source file. */
    SourceSheetName: string;
    /** Target MJ entity name. */
    TargetEntityName: string;
    /** Optional target MJ entity UUID. */
    TargetEntityID?: string;
    /** Ordered source columns composing the deterministic ExternalID for this entity. */
    ExternalKeyColumns: string[];
    /** Column-to-field mappings for this entity. */
    FieldMappings: FlatFileFieldMappingEntry[];
    /** Foreign-key reference mappings resolved against parent entities. */
    ReferenceMappings?: FlatFileReferenceMappingSpec[];
    /** Optional grouped-row expansion rule (e.g. Quantity -> N child rows). */
    RowExpansion?: FlatFileRowExpansionRule;
    /**
     * When true, collapses duplicate ExternalIDs within the source sheet (keeping first occurrence).
     * When omitted, defaults to true for parent entities extracted from a shared combined sheet,
     * and false for leaf/standalone entities.
     */
    DeduplicateWithinFile?: boolean;
}

/**
 * Complete reusable mapping specification for a flat-file import.
 */
export interface FlatFileMappingSpec {
    /** Schema version of the mapping spec. */
    Version: '1.0';
    /** Primary layout fingerprint hash associated with this mapping spec. */
    LayoutFingerprintHash: string;
    /** Human-readable layout name. */
    Name: string;
    /** Entity extraction slices composing this import. */
    EntitySlices: FlatFileEntitySliceSpec[];
    /** When true, pre-flight validation errors abort execution before any write. */
    RejectOnValidationError: boolean;
    /** When true, persists this mapping spec under the connection's saved layouts after a clean run. */
    SaveLayoutForReuse?: boolean;
}

/**
 * Saved reusable flat-file layout persisted on a CompanyIntegration configuration.
 */
export interface FlatFileSavedLayout {
    /** Unique layout identifier. */
    LayoutID: string;
    /** User-friendly layout name. */
    Name: string;
    /** Optional owning CompanyIntegration ID. */
    CompanyIntegrationID?: string;
    /** Fingerprint hash used to recognize matching column layouts. */
    FingerprintHash: string;
    /** Normalized headers recorded when the layout was saved. */
    NormalizedHeaders: string[];
    /** Saved mapping specification. */
    MappingSpec: FlatFileMappingSpec;
    /** ISO timestamp of last update. */
    UpdatedAt: string;
    /** Number of times this layout has been used/saved. */
    UsageCount: number;
    /** Optional MJ User ID that first created this saved layout. */
    CreatedByUserID?: string;
    /** Optional MJ User ID that last updated this saved layout. */
    UpdatedByUserID?: string;
}

/**
 * Match mechanism that produced a column mapping suggestion.
 */
export type FlatFileSuggestionMatchKind =
    | 'saved-layout'
    | 'ai'
    | 'exact'
    | 'normalized'
    | 'synonym'
    | 'token'
    | 'type-hint';

/**
 * Suggested mapping from a source column to a target MJ entity field.
 */
export interface FlatFileColumnSuggestion {
    /** Source column header name. */
    SourceColumn: string;
    /** Source file name (optional when single file). */
    SourceFileName?: string;
    /** Source sheet name (optional when single sheet). */
    SourceSheetName?: string;
    /** Suggested target MJ entity name. */
    SuggestedEntityName: string;
    /** Suggested target MJ field name. */
    SuggestedFieldName: string;
    /** Confidence score between 0 and 1. */
    Confidence: number;
    /** Concise explanation of why this mapping is suggested. */
    Rationale: string;
    /** Mechanism that produced this suggestion. */
    MatchedBy: FlatFileSuggestionMatchKind;
}

/**
 * Result returned by {@link SuggestColumnMappings}.
 */
export interface FlatFileColumnSuggestionResult {
    /** Saved layout matched by header fingerprint, or null if none matched. */
    MatchedSavedLayout: FlatFileSavedLayout | null;
    /** Ranked column suggestions across all parsed sheets. */
    Suggestions: FlatFileColumnSuggestion[];
}

/**
 * Compact PII-minimized schema summary of a target entity for AI mapping prompts.
 */
export interface FlatFileAiTargetEntitySummary {
    /** Target entity name. */
    Name: string;
    /** Optional entity display name. */
    DisplayName?: string;
    /** Writable entity fields exposed to the AI mapper. */
    Fields: Array<{
        Name: string;
        Type: string;
        AllowsNull: boolean;
        RelatedEntityName?: string | null;
        MaxLength?: number | null;
    }>;
}

/**
 * Compact PII-minimized sheet summary for AI mapping prompts.
 */
export interface FlatFileAiSourceSheetSummary {
    /** Source file name. */
    FileName: string;
    /** Source sheet name. */
    SheetName: string;
    /** Exact header names in the sheet. */
    Headers: string[];
    /** Per-column profiles with masked/truncated sample values. */
    Columns: Array<{
        Name: string;
        InferredType: FlatFileColumnDataType;
        DistinctCount: number;
        NullCount: number;
        SampleValues: string[];
    }>;
}

/**
 * Prompt payload prepared for an MJ AI Prompt to suggest column mappings.
 */
export interface FlatFileAiMappingPromptPayload {
    /** Concise instructions for the AI model. */
    SystemGuidance: string;
    /** Target MJ entity metadata summaries. */
    TargetEntities: FlatFileAiTargetEntitySummary[];
    /** Parsed source sheet summaries with PII-minimized samples. */
    SourceSheets: FlatFileAiSourceSheetSummary[];
    /** JSON schema string describing the required AI output shape. */
    ExpectedJsonSchema: string;
}

/**
 * Parent external reference captured on a planned child record.
 */
export interface FlatFileParentReference {
    /** Parent MJ entity name. */
    ParentEntityName: string;
    /** Parent external key value to resolve to an MJ record ID. */
    ParentExternalID: string;
    /** Whether this reference is required. */
    IsRequired?: boolean;
    /** Source column name that carried this parent key. */
    ColumnName?: string;
}

/**
 * Single planned entity record produced during split/link planning before DB writes.
 */
export interface FlatFilePlannedEntityRecord {
    /** Target MJ entity name. */
    EntityName: string;
    /** Optional target MJ entity UUID. */
    EntityID?: string;
    /** Originating slice ID from the mapping spec. */
    SliceID?: string;
    /** Deterministic external identity for idempotent upsert & record-map tracking. */
    ExternalID: string;
    /** Originating file name. */
    SourceFileName: string;
    /** Originating sheet name. */
    SourceSheetName: string;
    /** 1-based row number in the original sheet (data rows start at 2 when header row is present). */
    SourceRowNumber: number;
    /** 1-based expansion index when created by grouped-row expansion. */
    ExpansionIndex?: number;
    /** Mapped destination field values before FK ID resolution and transform pipelines. */
    Fields: Record<string, unknown>;
    /** Raw working source row values (including split amounts) used as input to FieldMappingEngine. */
    RawSourceFields?: FlatFileRow;
    /** Foreign-key parent references keyed by destination field name. */
    ParentReferences: Record<string, FlatFileParentReference>;
}

/**
 * Severity level of a pre-flight validation finding.
 */
export type FlatFileValidationSeverity = 'error' | 'warning';

/**
 * Single actionable pre-flight validation finding.
 */
export interface FlatFileValidationIssue {
    /** Whether this issue blocks import ('error') or is informational ('warning'). */
    Severity: FlatFileValidationSeverity;
    /** Machine-readable issue code (e.g. 'MISSING_REQUIRED_FIELD', 'DANGLING_PARENT_REFERENCE'). */
    Code: string;
    /** Human-readable explanation naming the entity, field, and row. */
    Message: string;
    /** Source file name where the issue originated. */
    FileName: string;
    /** Source sheet name where the issue originated. */
    SheetName: string;
    /** 1-based row number in the source sheet (0 for file/sheet-level issues). */
    RowNumber: number;
    /** Optional source column name. */
    ColumnName?: string;
    /** Optional target MJ entity name. */
    EntityName?: string;
    /** Optional target MJ field name. */
    FieldName?: string;
}

/**
 * Per-entity record and error counts reported in a dry-run report.
 */
export interface FlatFilePerEntityDryRunCount {
    /** Target MJ entity name. */
    EntityName: string;
    /** Topological load layer (0 = root parent). */
    Layer: number;
    /** Number of planned records for this entity. */
    RecordCount: number;
    /** Number of error-severity issues affecting this entity. */
    ErrorCount: number;
}

/**
 * Comprehensive dry-run pre-flight validation report computed prior to any DB write.
 */
export interface FlatFileDryRunReport {
    /** True when ErrorCount === 0. */
    IsValid: boolean;
    /** Total source rows across all sheets referenced by the mapping spec. */
    TotalInputRows: number;
    /** Total planned entity records across all entities after expansion and deduplication. */
    TotalPlannedRecords: number;
    /** Additional records produced by grouped-row expansion. */
    ExpandedRecordCount: number;
    /** Duplicate parent/entity records collapsed by within-file deduplication. */
    DeduplicatedCount: number;
    /** Total count of error-severity validation issues. */
    ErrorCount: number;
    /** Total count of warning-severity validation issues. */
    WarningCount: number;
    /** Topological entity load order computed from MJ metadata. */
    LoadOrder: FlatFileLoadOrderResult;
    /** Record and error counts per target entity in load order. */
    PerEntityCounts: FlatFilePerEntityDryRunCount[];
    /** Validation issues discovered across all sheets and entities (capped to bound payload size). */
    Issues: FlatFileValidationIssue[];
    /** Number of additional validation issues omitted when Issues was truncated to MaxIssues. */
    TruncatedIssueCount?: number;
}

/**
 * Optional settings controlling pre-flight validation output and remote parent-key deferral.
 */
export interface FlatFilePreflightOptions {
    /** Maximum number of issue entries materialized in `DryRunReport.Issues` (ErrorCount/WarningCount remain exact). */
    MaxIssues?: number;
    /**
     * When true (client-only fail-soft mode when remote parent-key lookup failed or was skipped),
     * missing references to out-of-batch parent entities are downgraded to warnings so the server
     * can perform authoritative validation before writes. Never set true on server execution.
     */
    DeferMissingExternalParents?: boolean;
    /**
     * When true, emit UNKNOWN_ENTITY even when `entities` is empty (fail-closed mode for
     * server-side execution where an empty entity catalog must not bypass entity validation).
     */
    RequireKnownEntities?: boolean;
}

/**
 * Complete planned multi-entity flat-file import ready for dry-run inspection or execution.
 */
export interface FlatFileImportPlan {
    /** Mapping specification used to build this plan. */
    MappingSpec: FlatFileMappingSpec;
    /** Topological entity load order. */
    LoadOrder: FlatFileLoadOrderResult;
    /** Planned records grouped by target MJ entity name. */
    PlannedByEntity: Map<string, FlatFilePlannedEntityRecord[]>;
    /** Dry-run pre-flight validation report for this plan. */
    DryRun: FlatFileDryRunReport;
}
