import { createHash, randomUUID } from 'node:crypto';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    LogError,
    Metadata,
    RunView,
    type EntityFieldInfo,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJCompanyIntegrationRecordMapEntity,
    MJCompanyIntegrationRunDetailEntity,
    MJCompanyIntegrationRunEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    BuildAiColumnMappingPromptPayload,
    BuildEntityDescriptorFromEntityInfo,
    BuildFlatFileSheetKey,
    CoerceFlatFileValueForSqlType,
    ComputeEntityLoadOrder,
    FormatEscapedCompositeKey,
    HasStructuralValidationErrors,
    IsUuidString,
    ParseAiColumnMappingSuggestions,
    ParseFlatFileInputAsync,
    RebindMappingSpecToSheets,
    SplitAndLinkRows,
    SuggestColumnMappings,
    type FlatFileAiMappingPromptPayload,
    type FlatFileColumnSuggestion,
    type FlatFileDryRunReport,
    type FlatFileEntityDescriptor,
    type FlatFileEntitySliceSpec,
    type FlatFileFieldMappingEntry,
    type FlatFileFormat,
    type FlatFileImportPlan,
    type FlatFileLoadOrderResult,
    type FlatFileMappingSpec,
    type FlatFileParsedSheet,
    type FlatFileParseInput,
    type FlatFilePlannedEntityRecord,
    type FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';
import { CollapseDuplicateIdentities } from '../BatchIdentity.js';
import { ComputeContentHash, CONTENT_HASH_COLUMN } from '../ContentHash.js';
import type { ICompanyIntegrationFieldMap } from '../entity-types.js';
import { FieldMappingEngine } from '../FieldMappingEngine.js';
import { IntegrationEngine } from '../IntegrationEngine.js';
import { BuildContentHashPrefetchFilter, QuoteTextLiteral } from '../prefetchFilter.js';
import { RecordMapBatch } from '../RecordMapBatch.js';
import {
    ApplyResolvedReferences,
    DescribeUnresolvedReference,
    type ReferenceLookups,
} from '../ReferenceResolver.js';
import { RunOwnershipService } from '../RunOwnershipService.js';
import type { ExternalRecord, MappedRecord } from '../types.js';
import { DecodeBase64ToUint8Array } from './FlatFileConnector.js';
import {
    SyncFlatFileLayoutToEntityMaps,
    type FlatFileEntityMapSyncer,
} from './FlatFileEntityMapSync.js';

/** Configuration JSON key on MJCompanyIntegrationEntity storing reusable flat-file layouts. */
export const FLAT_FILE_SAVED_LAYOUTS_CONFIG_KEY = 'flatFileLayouts';

/** Maximum number of record-level errors included in MJCompanyIntegrationRunEntity.ErrorLog. */
const MAX_RUN_ERROR_LOG_ENTRIES = 50;

/** Maximum length of CompanyIntegrationRunDetail.RecordID (NVARCHAR(450)). */
const MAX_RUN_DETAIL_RECORD_ID_LENGTH = 450;

/** Lease duration assigned to active flat-file runs so IntegrationEngine.ResumeOrphanedSyncs does not hijack them. */
const FLAT_FILE_RUN_LEASE_MS = 15 * 60 * 1000;

/** Minimum interval between throttled lease renewals during long-running flat-file imports. */
const FLAT_FILE_LEASE_RENEWAL_INTERVAL_MS = 5 * 60 * 1000;

/** ConfigData marker distinguishing direct flat-file runs from resumable connector sync runs. */
export const FLAT_FILE_DIRECT_RUN_TYPE = 'flat-file-direct';

/** Maximum saved layouts retained in a single CompanyIntegration.Configuration JSON blob (evicts oldest by UpdatedAt). */
export const MAX_SAVED_FLAT_FILE_LAYOUTS = 50;

/** Default batch chunk size when a custom BatchRecordWriter is supplied. */
const DEFAULT_BATCH_WRITE_SIZE = 250;

/** Page size used when paginating full CompanyIntegrationRecordMap entity loads. */
const RECORD_MAP_LOAD_PAGE_SIZE = 10_000;

/** Aggregate parsed data-row ceiling across all files in a single flat-file request (guards against multi-file XLSX expansion OOM). */
const MAX_TOTAL_PARSED_ROWS_PER_REQUEST = 250_000;

/** Per-CompanyIntegration promise queue serializing saved-layout Configuration JSON writes in-process. */
const layoutSaveQueues = new Map<string, Promise<void>>();

/** Error thrown when an import is started while another flat-file import or sync already holds a live lease/lock on the same CompanyIntegration. */
export class FlatFileConcurrentRunError extends Error {
    public readonly CompanyIntegrationID: string;
    public readonly ActiveRunID?: string;
    constructor(companyIntegrationID: string, message: string, activeRunID?: string) {
        super(message);
        this.name = 'FlatFileConcurrentRunError';
        this.CompanyIntegrationID = companyIntegrationID;
        this.ActiveRunID = activeRunID;
    }
}

/** Error thrown when `RetryOfRunID` references a missing, foreign, non-retryable, or incompatible-key run. */
export class FlatFileRetryValidationError extends Error {
    public readonly RetryOfRunID: string;
    constructor(retryOfRunID: string, message: string) {
        super(message);
        this.name = 'FlatFileRetryValidationError';
        this.RetryOfRunID = retryOfRunID;
    }
}

/** Number of rows between periodic ownership boundary checks on the per-row write path. */
const PER_ROW_OWNERSHIP_CHECK_INTERVAL = 50;

/** Sentinel error thrown when a flat-file import is aborted via AbortSignal or CancelRequestedAt. */
export class FlatFileImportCancelledError extends Error {
    constructor(message: string = 'Flat file import was cancelled.') {
        super(message);
        this.name = 'FlatFileImportCancelledError';
    }
}

/** Sentinel error thrown when a flat-file run loses DB ownership lease to another worker/orphan sweep. */
export class FlatFileRunOwnershipLostError extends Error {
    constructor(message: string = 'Flat file import lost ownership lease; stopping writes without clobbering run state.') {
        super(message);
        this.name = 'FlatFileRunOwnershipLostError';
    }
}

/**
 * File payload accepted by {@link FlatFileImportOrchestrator.PreviewImport} and
 * {@link FlatFileImportOrchestrator.ExecuteImport}.
 */
export interface FlatFileInputFile {
    /** Original file name (e.g. 'customers.csv', 'orders.xlsx'). */
    FileName: string;
    /** UTF-8 text content for delimited files. */
    ContentText?: string;
    /** Base64-encoded binary content (used over JSON/Action boundaries for XLSX or CSV/TSV). */
    ContentBase64?: string;
    /** Raw binary bytes (in-memory callers). */
    ContentBytes?: Uint8Array;
    /** Optional MJ File Storage object path resolved server-side before parsing. */
    StoragePath?: string;
    /** Optional MJ File Storage Account ID used when resolving {@link StoragePath}. */
    StorageAccountID?: string;
    /** Optional MJ File Storage Account name used when resolving {@link StoragePath}. */
    StorageAccountName?: string;
    /** Optional explicit format override. */
    Format?: FlatFileFormat;
    /** Optional delimiter override. */
    Delimiter?: string;
    /** Optional logical sheet name for delimited files. */
    SheetName?: string;
    /** Whether delimited input contains a header row (defaults to true). */
    HasHeaderRow?: boolean;
}

/**
 * Input passed to a {@link FlatFileRecordWriter} to persist one mapped entity record.
 */
export interface FlatFileRecordWriteInput {
    /** Target MJ entity name. */
    EntityName: string;
    /** Target MJ entity UUID when known. */
    EntityID?: string;
    /** Owning CompanyIntegration ID (enables atomic entity + record-map TransactionGroup persistence). */
    CompanyIntegrationID?: string;
    /** Deterministic external key identifying this source record. */
    ExternalID: string;
    /** Existing MJ primary key ID when updating an already-mapped record. */
    ExistingMJRecordID?: string;
    /** Existing CompanyIntegrationRecordMap primary key ID when known (enables O(1) Load inside atomic transactions). */
    ExistingRecordMapID?: string;
    /** Transformed and FK-resolved fields ready to persist. */
    MappedFields: Record<string, unknown>;
    /** SHA-256 content hash of MappedFields for idempotent change detection. */
    ContentHash: string;
    /** Caller context user for MJ entity permissions and auditing. */
    ContextUser: UserInfo;
}

/**
 * Outcome returned by a {@link FlatFileRecordWriter}.
 */
export interface FlatFileRecordWriteResult {
    /** Whether the persistence operation succeeded. */
    Success: boolean;
    /** Persisted MJ primary key value (required when Success is true). */
    MJRecordID?: string;
    /** Operation performed. */
    Action: 'Create' | 'Update' | 'Skip';
    /** Error details when Success is false. */
    ErrorMessage?: string;
    /**
     * When true, the writer already persisted the `MJ: Company Integration Record Maps` entry
     * atomically alongside the target entity (for example via a shared TransactionGroup), so the
     * orchestrator skips a redundant follow-up RecordMapStore.Upsert call.
     */
    RecordMapPersisted?: boolean;
    /** Persisted CompanyIntegrationRecordMap primary key ID when persisted atomically by the writer. */
    RecordMapID?: string;
}

/**
 * Injectable persistence callback for writing an individual MJ entity record.
 */
export type FlatFileRecordWriter = (
    input: FlatFileRecordWriteInput
) => Promise<FlatFileRecordWriteResult>;

/**
 * Input passed to an optional {@link FlatFileBatchRecordWriter} for high-throughput batched writes
 * (e.g., TransactionGroup + BatchedSubmit).
 */
export interface FlatFileBatchWriteInput {
    /** Target MJ entity name. */
    EntityName: string;
    /** Target MJ entity UUID when known. */
    EntityID?: string;
    /** Owning CompanyIntegration ID. */
    CompanyIntegrationID: string;
    /** Records to persist in this chunk (already filtered for content-hash skips). */
    Records: FlatFileRecordWriteInput[];
    /** Caller context user. */
    ContextUser: UserInfo;
}

/** Per-record outcome returned inside {@link FlatFileBatchWriteResult}. */
export interface FlatFileBatchWriteItemResult extends FlatFileRecordWriteResult {
    /** Matching ExternalID from the input batch record. */
    ExternalID: string;
}

/** Outcome returned by {@link FlatFileBatchRecordWriter}. */
export interface FlatFileBatchWriteResult {
    /** Per-record outcomes matching the submitted batch. */
    Results: FlatFileBatchWriteItemResult[];
}

/**
 * Optional high-throughput batch persistence seam for consumers writing via
 * `TransactionGroup` + `BatchedSubmit = true` or bulk writers.
 */
export type FlatFileBatchRecordWriter = (
    input: FlatFileBatchWriteInput
) => Promise<FlatFileBatchWriteResult>;

/**
 * Stored mapping from one external ID to an MJ record ID and optional last-synced content hash.
 */
export interface FlatFileExistingRecordMapEntry {
    /** Persisted MJ record ID. */
    EntityRecordID: string;
    /** Optional SHA-256 content hash from the last successful write. */
    ContentHash?: string;
    /** Canonical stored ExternalSystemRecordID casing from the database (preserves exact match on case-sensitive collations like PostgreSQL). */
    ExternalSystemRecordID?: string;
    /** Primary key ID of the existing CompanyIntegrationRecordMap row when known. */
    RecordMapID?: string;
}

/**
 * Record-map entry written after a record is created or updated.
 */
export interface FlatFileRecordMapEntry {
    /** Owning CompanyIntegration ID. */
    CompanyIntegrationID: string;
    /** Target MJ entity UUID. */
    EntityID: string;
    /** Target MJ entity name. */
    EntityName: string;
    /** Deterministic external key from the flat file. */
    ExternalSystemRecordID: string;
    /** Persisted MJ record ID. */
    EntityRecordID: string;
    /** Content hash of the persisted mapped fields. */
    ContentHash?: string;
    /** Record origin marker ('Created' | 'Adopted'). */
    Origin: 'Created' | 'Adopted';
}

/**
 * Injectable store abstracting `MJ: Company Integration Record Maps` lookups and upserts.
 */
export interface FlatFileRecordMapStore {
    /** Loads existing external-ID -> MJ-ID mappings for one entity (keyed by lowercased ExternalSystemRecordID). */
    LoadByEntity(
        companyIntegrationID: string,
        entityName: string,
        entityID: string | undefined,
        contextUser: UserInfo,
        options?: { SkipContentHashHydration?: boolean; TargetExternalIDs?: ReadonlySet<string> }
    ): Promise<Map<string, FlatFileExistingRecordMapEntry>>;
    /** Persists or updates one external-ID -> MJ-ID mapping. */
    Upsert(entry: FlatFileRecordMapEntry, contextUser: UserInfo): Promise<void>;
}

/**
 * Injectable run-audit logger abstracting `MJ: Company Integration Runs` and Run Details.
 */
export interface FlatFileRunLogger {
    /**
     * Optional cross-process lock check: returns the active RunID if another live-lease run is
     * currently `In Progress` for this CompanyIntegrationID, or `null` when safe to start.
     */
    CheckActiveRun?(
        companyIntegrationID: string,
        contextUser: UserInfo,
        excludeRunID?: string
    ): Promise<string | null>;
    /**
     * Optional retry validator: verifies `retryOfRunID` exists, belongs to `companyIntegrationID`,
     * is in a retryable terminal status, and did not change `ExternalKeyColumns`.
     */
    ValidateRetryRun?(
        companyIntegrationID: string,
        retryOfRunID: string,
        externalKeySignature: string,
        contextUser: UserInfo
    ): Promise<void>;
    /** Starts a run record and returns its RunID. */
    StartRun(
        info: {
            CompanyIntegrationID: string;
            RetryOfRunID?: string;
            LayoutName: string;
            TotalPlannedRecords: number;
            MappingSignature?: string;
            ExternalKeySignature?: string;
        },
        contextUser: UserInfo
    ): Promise<string>;
    /** Optionally renews the active run lease during long-running imports and reports ownership loss or cancellation. */
    RenewLease?(
        runID: string,
        contextUser: UserInfo
    ): Promise<void | { OwnershipLost?: boolean; CancelRequested?: boolean }>;
    /** Optional cheap batch-boundary ownership check (backed by `RunOwnershipService.CheckBoundary`). */
    CheckOwnership?(
        runID: string,
        contextUser: UserInfo
    ): Promise<{ Owned: boolean; CancelRequested: boolean }>;
    /**
     * Optional zero-DB in-memory abort probe checked before every row write so background
     * heartbeat ownership loss or cancellation stops the loop immediately instead of waiting
     * for the next periodic DB boundary check.
     */
    HasLocalAbortSignal?(runID: string): { OwnershipLost: boolean; CancelRequested: boolean };
    /** Optional cleanup hook invoked when a run aborts via ownership loss or fails to finalize, ensuring background heartbeats stop. */
    ReleaseLocalResources?(runID: string): void;
    /** Records one per-record detail row. */
    LogRecordDetail(
        detail: {
            RunID: string;
            EntityID?: string;
            EntityName: string;
            RecordID: string;
            Action: 'INSERT' | 'UPDATE' | 'SKIP';
            IsSuccess: boolean;
        },
        contextUser: UserInfo
    ): Promise<void>;
    /** Completes a run record with final status and counts. */
    FinishRun(
        info: {
            RunID: string;
            Status: 'Success' | 'Failed' | 'Cancelled';
            TotalRecords: number;
            Comments: string;
            ErrorLog?: string | null;
        },
        contextUser: UserInfo
    ): Promise<void>;
}

/**
 * Injectable store abstracting saved layout persistence on `MJ: Company Integrations.Configuration`.
 */
export interface FlatFileLayoutStore {
    /** Loads all saved flat-file layouts for a CompanyIntegration. */
    LoadLayouts(companyIntegrationID: string, contextUser: UserInfo): Promise<FlatFileSavedLayout[]>;
    /** Upserts a saved flat-file layout on a CompanyIntegration, optionally returning the resolved persisted layout (preserving canonical LayoutID). */
    SaveLayout(
        companyIntegrationID: string,
        layout: FlatFileSavedLayout,
        contextUser: UserInfo
    ): Promise<FlatFileSavedLayout | void>;
}

/**
 * Optional callback bridging {@link BuildAiColumnMappingPromptPayload} to an MJ AI Prompt runner.
 */
export type FlatFileAiSuggestionProvider = (
    payload: FlatFileAiMappingPromptPayload,
    contextUser: UserInfo
) => Promise<string>;

/**
 * Injectable dependencies for {@link FlatFileImportOrchestrator}.
 * All fields are optional and default to live MJ `Metadata` / `BaseEntity` / `RunView` implementations.
 */
export interface FlatFileOrchestratorDependencies {
    RecordWriter?: FlatFileRecordWriter;
    /** Optional high-throughput batch writer seam (falls back to per-row RecordWriter when unset). */
    BatchRecordWriter?: FlatFileBatchRecordWriter;
    /** Optional chunk size for BatchRecordWriter (defaults to 250). */
    BatchSize?: number;
    RecordMapStore?: FlatFileRecordMapStore;
    RunLogger?: FlatFileRunLogger;
    LayoutStore?: FlatFileLayoutStore;
    EntityMapSyncer?: FlatFileEntityMapSyncer;
    AiSuggestionProvider?: FlatFileAiSuggestionProvider;
    MetadataProvider?: IMetadataProvider;
    RunViewProvider?: IRunViewProvider;
}

/**
 * Request envelope for {@link FlatFileImportOrchestrator.PreviewImport}.
 */
export interface FlatFilePreviewRequest {
    /** Uploaded or supplied flat files to parse and inspect. */
    Files: FlatFileInputFile[];
    /** Caller user context. */
    ContextUser: UserInfo;
    /** Optional CompanyIntegration ID used to load saved layouts and existing parent record maps. */
    CompanyIntegrationID?: string;
    /** Optional mapping specification to run split/link + pre-flight validation against. */
    MappingSpec?: FlatFileMappingSpec;
    /** Optional explicit entity descriptors (defaults to live MJ Metadata). */
    Entities?: FlatFileEntityDescriptor[];
    /** Optional entity name filter when resolving descriptors from live MJ Metadata. */
    TargetEntityNames?: string[];
    /** Optional pre-loaded saved layouts (overrides LayoutStore read when provided). */
    SavedLayouts?: FlatFileSavedLayout[];
    /** Optional pre-loaded existing parent external keys per entity name for pre-flight FK checks. */
    ExistingParentKeysByEntity?: ReadonlyMap<string, ReadonlySet<string>>;
    /** When true and AiSuggestionProvider is configured, invokes AI mapping suggestions. */
    UseAiSuggestions?: boolean;
    /** Optional cancellation signal propagated from the caller (e.g. ActionEngineServer timeout). */
    AbortSignal?: AbortSignal;
}

/**
 * Preview result returned by {@link FlatFileImportOrchestrator.PreviewImport}.
 */
export interface FlatFilePreviewResult {
    /** Parsed and profiled sheets across all supplied files. */
    Sheets: FlatFileParsedSheet[];
    /** Saved layout matched by header fingerprint, if any. */
    MatchedSavedLayout: FlatFileSavedLayout | null;
    /** Ranked column-to-field suggestions (saved layout, AI, or deterministic heuristics). */
    Suggestions: FlatFileColumnSuggestion[];
    /** Full multi-entity import plan when a mapping spec (supplied or saved) was available. */
    Plan: FlatFileImportPlan | null;
    /** Pre-flight dry-run validation report when Plan is present. */
    DryRun: FlatFileDryRunReport | null;
    /** Computed topological load order across the resolved target entities. */
    LoadOrder: FlatFileLoadOrderResult;
}

/**
 * Request envelope for {@link FlatFileImportOrchestrator.ExecuteImport}.
 */
export interface FlatFileImportRequest {
    /** CompanyIntegration ID owning this flat-file import. */
    CompanyIntegrationID: string;
    /** Uploaded or supplied flat files. */
    Files: FlatFileInputFile[];
    /** Confirmed mapping specification defining entity slices, keys, transforms, and FKs. */
    MappingSpec: FlatFileMappingSpec;
    /** Caller user context. */
    ContextUser: UserInfo;
    /** Optional explicit entity descriptors (defaults to live MJ Metadata). */
    Entities?: FlatFileEntityDescriptor[];
    /** When true, runs full pre-flight validation and returns without writing any records. */
    DryRunOnly?: boolean;
    /** Optional prior RunID being retried idempotently. */
    RetryOfRunID?: string;
    /** Overrides MappingSpec.SaveLayoutForReuse when specified. */
    SaveLayoutForReuse?: boolean;
    /** Optional pre-loaded existing parent external keys supplementing RecordMapStore. */
    ExistingParentKeysByEntity?: ReadonlyMap<string, ReadonlySet<string>>;
    /** Optional cancellation signal propagated from the caller (e.g. ActionEngineServer timeout). */
    AbortSignal?: AbortSignal;
}

/**
 * Per-entity execution breakdown inside {@link FlatFileImportResult}.
 */
export interface FlatFileEntityImportResult {
    /** Target MJ entity name. */
    EntityName: string;
    /** Topological load layer (0 = root parent). */
    Layer: number;
    /** Total planned records processed for this entity. */
    RecordsProcessed: number;
    /** New records created in MJ. */
    RecordsCreated: number;
    /** Existing records updated in MJ. */
    RecordsUpdated: number;
    /** Existing unchanged records skipped idempotently. */
    RecordsSkipped: number;
    /** Records that failed reference resolution or persistence. */
    RecordsErrored: number;
    /** True when RecordsErrored === 0. */
    Success: boolean;
}

/**
 * Record-level execution error recorded during {@link FlatFileImportOrchestrator.ExecuteImport}.
 */
export interface FlatFileImportRecordError {
    /** Target MJ entity name. */
    EntityName: string;
    /** External key of the failed record. */
    ExternalID: string;
    /** 1-based row number in the source sheet. */
    SourceRowNumber: number;
    /** Structured error code. */
    ErrorCode: 'UNRESOLVED_REFERENCE' | 'WRITE_ERROR';
    /** Actionable error description. */
    ErrorMessage: string;
}

/**
 * Aggregate outcome returned by {@link FlatFileImportOrchestrator.ExecuteImport}.
 */
export interface FlatFileImportResult {
    /** True when pre-flight passed and zero record errors occurred. */
    Success: boolean;
    /** Run ID created by the run logger, when run logging is active. */
    RunID?: string;
    /** Original RunID when this execution was an idempotent retry. */
    RetryOfRunID?: string;
    /** True when pre-flight validation errors rejected the import before any DB write. */
    RejectedByPreflight: boolean;
    /** True when the caller requested a dry-run only execution. */
    DryRunOnly: boolean;
    /** Pre-flight dry-run report computed before execution. */
    DryRun: FlatFileDryRunReport;
    /** Aggregate count of planned records attempted across all layers. */
    RecordsProcessed: number;
    /** Aggregate count of records created. */
    RecordsCreated: number;
    /** Aggregate count of records updated. */
    RecordsUpdated: number;
    /** Aggregate count of records skipped as unchanged/already imported. */
    RecordsSkipped: number;
    /** Aggregate count of records that errored during execution. */
    RecordsErrored: number;
    /** True when the confirmed layout was persisted for reuse. */
    LayoutSaved: boolean;
    /** True when mirroring the saved layout to EntityMaps/FieldMaps succeeded; false when mirroring failed. */
    EntityMapSyncSucceeded?: boolean;
    /** Diagnostic error message when mirroring the saved layout to EntityMaps/FieldMaps failed. */
    EntityMapSyncError?: string;
    /** Per-entity breakdown ordered by topological layer. */
    EntityResults: FlatFileEntityImportResult[];
    /** Per-record execution errors encountered during persistence. */
    Errors: FlatFileImportRecordError[];
    /** Total elapsed duration in milliseconds. */
    DurationMs: number;
}

/**
 * Reads saved flat-file layouts from a `CompanyIntegration.Configuration` JSON string.
 * Returns an empty array when configuration is absent, invalid JSON, or has no layouts.
 */
export function ReadSavedFlatFileLayouts(
    configJson: string | null | undefined
): FlatFileSavedLayout[] {
    return readSavedFlatFileLayoutsInternal(configJson, false);
}

function readSavedFlatFileLayoutsInternal(
    configJson: string | null | undefined,
    allowEmptyFingerprint: boolean
): FlatFileSavedLayout[] {
    const configObj = parseConfigObject(configJson);
    const raw = configObj[FLAT_FILE_SAVED_LAYOUTS_CONFIG_KEY];
    if (!Array.isArray(raw)) {
        return [];
    }
    const layouts: FlatFileSavedLayout[] = [];
    for (const item of raw) {
        const parsed = parseSavedLayoutEntry(item, allowEmptyFingerprint);
        if (parsed) {
            layouts.push(parsed);
        }
    }
    return layouts;
}

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function parseTimestampMs(iso: string | undefined): number {
    if (!iso) {
        return Number.NEGATIVE_INFINITY;
    }
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * Computes a deterministic SHA-256 signature of a mapping specification's external key definitions
 * (`TargetEntityName -> ExternalKeyColumns + RowExpansion suffix`) so retries detect key-column drift
 * before risking duplicate creation.
 */
export function ComputeFlatFileExternalKeySignature(spec: FlatFileMappingSpec): string {
    const normalized = spec.EntitySlices
        .map(s => ({
            Entity: s.TargetEntityName.trim().toLowerCase(),
            Keys: s.ExternalKeyColumns.map(k => k.trim().toLowerCase()),
            Suffix: s.RowExpansion ? (s.RowExpansion.ExternalIdSuffixFormat || '#{n}') : null,
        }))
        .sort(
            (a, b) =>
                compareOrdinal(a.Entity, b.Entity) ||
                compareOrdinal(JSON.stringify(a.Keys), JSON.stringify(b.Keys)) ||
                compareOrdinal(a.Suffix ?? '', b.Suffix ?? '')
        );
    return createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 32);
}

/**
 * Computes a deterministic SHA-256 signature of the full mapping specification (slices, keys, field
 * mappings, reference mappings, and row expansion rules) recorded on `CompanyIntegrationRun.ConfigData`.
 */
export function ComputeFlatFileMappingSignature(spec: FlatFileMappingSpec): string {
    const normalized = spec.EntitySlices
        .map(s => ({
            Entity: s.TargetEntityName.trim().toLowerCase(),
            Keys: s.ExternalKeyColumns.map(k => k.trim().toLowerCase()),
            Fields: s.FieldMappings.map(f => ({
                Src: f.SourceColumn.trim().toLowerCase(),
                Dst: f.DestinationField.trim().toLowerCase(),
                Def: f.DefaultValue ?? null,
                Tx: f.TransformPipelineJson ?? null,
            })).sort(
                (a, b) =>
                    compareOrdinal(a.Dst, b.Dst) ||
                    compareOrdinal(a.Src, b.Src) ||
                    compareOrdinal(a.Def ?? '', b.Def ?? '') ||
                    compareOrdinal(a.Tx ?? '', b.Tx ?? '')
            ),
            Refs: (s.ReferenceMappings ?? []).map(r => ({
                Dst: r.DestinationField.trim().toLowerCase(),
                Parent: r.ParentEntityName.trim().toLowerCase(),
                Col: r.SourceParentKeyColumn.trim().toLowerCase(),
            })).sort(
                (a, b) =>
                    compareOrdinal(a.Dst, b.Dst) ||
                    compareOrdinal(a.Parent, b.Parent) ||
                    compareOrdinal(a.Col, b.Col)
            ),
            Expansion: s.RowExpansion
                ? {
                      ...s.RowExpansion,
                      ExternalIdSuffixFormat: s.RowExpansion.ExternalIdSuffixFormat || '#{n}',
                  }
                : null,
        }))
        .sort(
            (a, b) =>
                compareOrdinal(a.Entity, b.Entity) ||
                compareOrdinal(JSON.stringify(a.Keys), JSON.stringify(b.Keys)) ||
                compareOrdinal(JSON.stringify(a.Fields), JSON.stringify(b.Fields)) ||
                compareOrdinal(JSON.stringify(a.Refs), JSON.stringify(b.Refs))
        );
    return createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 32);
}

function upsertSavedFlatFileLayoutInternal(
    configJson: string | null | undefined,
    savedLayout: FlatFileSavedLayout
): { ConfigJson: string; PersistedLayout: FlatFileSavedLayout } {
    const configObj = parseConfigObjectStrict(configJson);
    const existing = readSavedFlatFileLayoutsInternal(configJson, true);
    let matchIdx = existing.findIndex(entry => identifiersEqual(entry.LayoutID, savedLayout.LayoutID));
    if (matchIdx < 0 && savedLayout.FingerprintHash.length > 0 && !isMultiSheetLayout(savedLayout)) {
        matchIdx = existing.findIndex(entry => {
            if (entry.FingerprintHash !== savedLayout.FingerprintHash || isMultiSheetLayout(entry)) {
                return false;
            }
            // Do not merge two entries that both declare distinct explicit LayoutIDs (different from FingerprintHash).
            const entryExplicit = Boolean(entry.LayoutID) && !identifiersEqual(entry.LayoutID, entry.FingerprintHash);
            const savedExplicit = Boolean(savedLayout.LayoutID) && !identifiersEqual(savedLayout.LayoutID, savedLayout.FingerprintHash);
            return !(entryExplicit && savedExplicit);
        });
    }

    const updatedList = [...existing];
    let persistedLayout: FlatFileSavedLayout;
    if (matchIdx >= 0) {
        const prev = updatedList[matchIdx];
        persistedLayout = {
            ...savedLayout,
            LayoutID: prev.LayoutID || savedLayout.LayoutID,
            UsageCount: Math.max(savedLayout.UsageCount, prev.UsageCount + 1),
            UpdatedAt: savedLayout.UpdatedAt || new Date().toISOString(),
            CreatedByUserID: prev.CreatedByUserID ?? savedLayout.CreatedByUserID,
            UpdatedByUserID: savedLayout.UpdatedByUserID ?? prev.UpdatedByUserID,
        };
        updatedList[matchIdx] = persistedLayout;
    } else {
        persistedLayout = {
            ...savedLayout,
            UsageCount: Math.max(1, savedLayout.UsageCount || 1),
            UpdatedAt: savedLayout.UpdatedAt || new Date().toISOString(),
        };
        updatedList.push(persistedLayout);
    }

    // Cap saved layout growth to MAX_SAVED_FLAT_FILE_LAYOUTS by evicting oldest UpdatedAt entries.
    if (updatedList.length > MAX_SAVED_FLAT_FILE_LAYOUTS) {
        const targetId = persistedLayout.LayoutID.toLowerCase();
        updatedList.sort((a, b) => {
            if (a.LayoutID.toLowerCase() === targetId) return -1;
            if (b.LayoutID.toLowerCase() === targetId) return 1;
            const timeDiff = parseTimestampMs(b.UpdatedAt) - parseTimestampMs(a.UpdatedAt);
            if (timeDiff !== 0) {
                return timeDiff;
            }
            return compareOrdinal(a.LayoutID.toLowerCase(), b.LayoutID.toLowerCase());
        });
        updatedList.length = MAX_SAVED_FLAT_FILE_LAYOUTS;
    }

    configObj[FLAT_FILE_SAVED_LAYOUTS_CONFIG_KEY] = updatedList;
    return { ConfigJson: JSON.stringify(configObj), PersistedLayout: persistedLayout };
}

/**
 * Upserts a {@link FlatFileSavedLayout} into a `CompanyIntegration.Configuration` JSON string,
 * matching by `LayoutID` or `FingerprintHash` while preserving all unrelated configuration keys
 * and bounding total retained layouts to {@link MAX_SAVED_FLAT_FILE_LAYOUTS}.
 */
export function UpsertSavedFlatFileLayout(
    configJson: string | null | undefined,
    savedLayout: FlatFileSavedLayout
): string {
    return upsertSavedFlatFileLayoutInternal(configJson, savedLayout).ConfigJson;
}

/**
 * Server-side orchestrator for generic flat-file imports.
 *
 * Coordinates parsing, saved-layout & AI/heuristic column suggestions, pre-flight validation,
 * topological multi-entity execution using MJ's `FieldMappingEngine`, `CollapseDuplicateIdentities`,
 * `ComputeContentHash`, and `ApplyResolvedReferences`, plus idempotent retry support.
 */
export class FlatFileImportOrchestrator {
    private readonly fieldMappingEngine = new FieldMappingEngine();
    private readonly recordWriter: FlatFileRecordWriter;
    private readonly batchRecordWriter?: FlatFileBatchRecordWriter;
    private readonly batchSize: number;
    private readonly hasCustomRecordWriter: boolean;
    private readonly hasCustomRecordMapStore: boolean;
    private readonly hasCustomLayoutStore: boolean;
    private readonly recordMapStore: FlatFileRecordMapStore;
    private readonly runLogger?: FlatFileRunLogger;
    private readonly layoutStore: FlatFileLayoutStore;
    private readonly entityMapSyncer?: FlatFileEntityMapSyncer;
    private readonly aiSuggestionProvider?: FlatFileAiSuggestionProvider;
    private readonly metadataProvider?: IMetadataProvider;
    private readonly runViewProvider?: IRunViewProvider;

    constructor(deps?: FlatFileOrchestratorDependencies) {
        this.metadataProvider = deps?.MetadataProvider;
        this.runViewProvider = deps?.RunViewProvider;
        this.hasCustomRecordWriter = Boolean(deps?.RecordWriter);
        this.hasCustomRecordMapStore = Boolean(deps?.RecordMapStore);
        this.hasCustomLayoutStore = Boolean(deps?.LayoutStore);
        this.recordWriter = deps?.RecordWriter ?? ((input) => this.defaultWriteRecord(input));
        this.batchRecordWriter = deps?.BatchRecordWriter;
        this.batchSize =
            deps?.BatchSize !== undefined && Number.isFinite(deps.BatchSize) && deps.BatchSize >= 1
                ? Math.floor(deps.BatchSize)
                : DEFAULT_BATCH_WRITE_SIZE;
        this.recordMapStore = deps?.RecordMapStore ?? this.createDefaultRecordMapStore();
        this.runLogger = deps?.RunLogger;
        this.entityMapSyncer = deps?.EntityMapSyncer;
        this.layoutStore = deps?.LayoutStore ?? this.createDefaultLayoutStore();
        this.aiSuggestionProvider = deps?.AiSuggestionProvider;
    }

    /**
     * Parses flat-file inputs, matches saved layouts or suggests mappings (heuristics + optional AI),
     * and runs split/link + pre-flight validation when a mapping spec is supplied or matched.
     */
    public async PreviewImport(request: FlatFilePreviewRequest): Promise<FlatFilePreviewResult> {
        throwIfAborted(request.AbortSignal);
        const sheets = await parseAllInputFiles(request.Files, request.AbortSignal);
        const entities = this.resolveTargetEntities(
            request.Entities,
            request.TargetEntityNames,
            request.MappingSpec,
            request.ContextUser
        );
        const savedLayouts = await this.resolveSavedLayouts(request);

        const suggestionResult = SuggestColumnMappings(sheets, entities, savedLayouts);
        const suggestions = await this.maybeEnrichWithAiSuggestions(
            request,
            sheets,
            entities,
            suggestionResult.MatchedSavedLayout,
            suggestionResult.Suggestions
        );

        const effectiveSpec =
            request.MappingSpec ??
            (suggestionResult.MatchedSavedLayout
                ? RebindMappingSpecToSheets(suggestionResult.MatchedSavedLayout, sheets)
                : null);
        if (!effectiveSpec) {
            return {
                Sheets: sheets,
                MatchedSavedLayout: suggestionResult.MatchedSavedLayout,
                Suggestions: suggestions,
                Plan: null,
                DryRun: null,
                LoadOrder: ComputeEntityLoadOrder(entities),
            };
        }

        // Include any entities referenced by a matched saved layout even if TargetEntityNames was narrower.
        const effectiveEntities =
            request.Entities && request.Entities.length > 0
                ? entities
                : this.resolveTargetEntities(undefined, request.TargetEntityNames, effectiveSpec, request.ContextUser);

        const hasMetadataCatalog =
            (request.Entities !== undefined && request.Entities.length > 0) ||
            Boolean((this.metadataProvider ?? Metadata.Provider)?.Entities?.length);
        const existingKeys = await this.loadExistingParentKeysForPreview(
            request,
            effectiveSpec,
            sheets,
            effectiveEntities,
            hasMetadataCatalog
        );
        const plan = SplitAndLinkRows(sheets, effectiveSpec, effectiveEntities, existingKeys, {
            RequireKnownEntities: hasMetadataCatalog,
        });

        return {
            Sheets: sheets,
            MatchedSavedLayout: suggestionResult.MatchedSavedLayout,
            Suggestions: suggestions,
            Plan: plan,
            DryRun: plan.DryRun,
            LoadOrder: plan.LoadOrder,
        };
    }

    /**
     * Executes a flat-file import in strict topological FK order with mandatory pre-flight
     * validation, content-hash change detection, cross-layer parent reference resolution,
     * and zero-duplicate idempotent retry support.
     */
    public async ExecuteImport(request: FlatFileImportRequest): Promise<FlatFileImportResult> {
        const startedMs = Date.now();
        throwIfAborted(request.AbortSignal);
        const sheets = await parseAllInputFiles(request.Files, request.AbortSignal);
        const entities = this.resolveTargetEntities(
            request.Entities,
            undefined,
            request.MappingSpec,
            request.ContextUser,
            'execute'
        );

        const entityByNameLower = indexEntityDescriptorsByName(entities);
        const acquireLock = !request.DryRunOnly && request.CompanyIntegrationID.trim().length > 0;
        if (acquireLock) {
            // Reuses IntegrationEngine's per-CompanyIntegration lock so neither two concurrent flat-file
            // imports nor a concurrent RunSync/maintenance refresh can overlap on the same connection.
            const acquired = IntegrationEngine.AcquireMaintenanceLock(
                request.CompanyIntegrationID,
                'Flat-file import'
            );
            if (!acquired) {
                throw new FlatFileConcurrentRunError(
                    request.CompanyIntegrationID,
                    `Another import or sync is already in progress for Company Integration '${request.CompanyIntegrationID}'. Wait for it to finish before starting another import.`
                );
            }
        }

        try {
            if (!request.DryRunOnly) {
                await this.validateConcurrentAndRetryPreconditions(request);
            }

            const recordMapsByEntity = await this.loadAllEntityRecordMaps(
                request.CompanyIntegrationID,
                request.MappingSpec,
                sheets,
                entityByNameLower,
                request.ContextUser,
                Boolean(request.DryRunOnly)
            );
            const preflightParentKeys = buildPreflightKeySets(
                recordMapsByEntity,
                request.ExistingParentKeysByEntity
            );

            const hasMetadataCatalog =
                (request.Entities !== undefined && request.Entities.length > 0) ||
                Boolean((this.metadataProvider ?? Metadata.Provider)?.Entities?.length);
            const plan = SplitAndLinkRows(sheets, request.MappingSpec, entities, preflightParentKeys, {
                RequireKnownEntities: hasMetadataCatalog,
            });
            // Server-side structural errors (missing keys, duplicates, dangling parents, cycles, schema errors)
            // are enforced unconditionally regardless of MappingSpec.RejectOnValidationError.
            const hasStructuralErrors = HasStructuralValidationErrors(plan.DryRun);
            if (
                plan.LoadOrder.HasCycles ||
                hasStructuralErrors ||
                (!plan.DryRun.IsValid && request.MappingSpec.RejectOnValidationError)
            ) {
                return buildEarlyReturnResult({
                    Success: false,
                    RejectedByPreflight: true,
                    DryRunOnly: Boolean(request.DryRunOnly),
                    DryRun: plan.DryRun,
                    RetryOfRunID: request.RetryOfRunID,
                    StartedMs: startedMs,
                });
            }

            if (request.DryRunOnly) {
                return buildEarlyReturnResult({
                    Success: plan.DryRun.IsValid,
                    RejectedByPreflight: false,
                    DryRunOnly: true,
                    DryRun: plan.DryRun,
                    RetryOfRunID: request.RetryOfRunID,
                    StartedMs: startedMs,
                });
            }

            this.assertOperationLevelPermissions(
                plan,
                request.MappingSpec,
                entityByNameLower,
                recordMapsByEntity,
                request.ContextUser
            );

            return await this.executePlannedLayers(
                request,
                sheets,
                plan,
                entityByNameLower,
                recordMapsByEntity,
                startedMs
            );
        } finally {
            if (acquireLock) {
                IntegrationEngine.ReleaseMaintenanceLock(request.CompanyIntegrationID);
            }
        }
    }

    private assertOperationLevelPermissions(
        plan: FlatFileImportPlan,
        mappingSpec: FlatFileMappingSpec,
        entityByNameLower: ReadonlyMap<string, FlatFileEntityDescriptor>,
        recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>,
        contextUser: UserInfo
    ): void {
        const provider = this.metadataProvider ?? Metadata.Provider;
        if (!provider || !Array.isArray(provider.Entities) || provider.Entities.length === 0) {
            return;
        }
        const liveByLower = new Map<string, EntityInfo>();
        for (const ent of provider.Entities) {
            liveByLower.set(ent.Name.trim().toLowerCase(), ent);
        }
        const slicesById = new Map<string, FlatFileEntitySliceSpec>();
        for (const slice of mappingSpec.EntitySlices) {
            slicesById.set(slice.SliceID, slice);
        }

        for (const [entityName, records] of plan.PlannedByEntity.entries()) {
            if (records.length === 0) continue;
            const entityLower = entityName.trim().toLowerCase();
            const liveEntity = liveByLower.get(entityLower);
            if (!liveEntity) continue;

            const chain: EntityInfo[] = [liveEntity];
            if (liveEntity.IsChildType && Array.isArray(liveEntity.ParentChain)) {
                chain.push(...liveEntity.ParentChain);
            }

            let missingCreateOn: string | null = null;
            let missingUpdateOn: string | null = null;
            for (const item of chain) {
                if (typeof item.GetUserPermisions !== 'function') {
                    if (provider instanceof DatabaseProviderBase) {
                        throw new Error(
                            `Access denied: unable to verify permissions for entity '${item.Name}'.`
                        );
                    }
                    continue;
                }
                const perms = item.GetUserPermisions(contextUser);
                if (!perms?.CanCreate && !missingCreateOn) {
                    missingCreateOn = item.Name;
                }
                if (!perms?.CanUpdate && !missingUpdateOn) {
                    missingUpdateOn = item.Name;
                }
            }
            if (!missingCreateOn && !missingUpdateOn) {
                continue;
            }

            const entityMap = recordMapsByEntity.get(entityLower);
            const entityDesc = entityByNameLower.get(entityLower);
            const sliceHashPrepCache = new Map<
                string,
                {
                    FieldMaps: ICompanyIntegrationFieldMap[];
                    RefFieldNames: string[];
                    RefFieldNamesLower: Set<string>;
                    RefLookups: ReferenceLookups | undefined;
                }
            >();
            let needsCreate = false;
            let needsUpdate = false;
            for (const rec of records) {
                const key = rec.ExternalID.trim().toLowerCase();
                const existing = key.length > 0 ? entityMap?.get(key) : undefined;
                if (existing) {
                    if (
                        missingUpdateOn &&
                        existing.ContentHash !== undefined &&
                        this.isPlannedRecordUnchangedByContentHash(
                            entityName,
                            entityDesc,
                            slicesById.get(rec.SliceID ?? ''),
                            rec,
                            recordMapsByEntity,
                            existing.ContentHash,
                            sliceHashPrepCache
                        )
                    ) {
                        continue;
                    }
                    needsUpdate = true;
                } else {
                    needsCreate = true;
                }
                if ((needsCreate && missingCreateOn) || (needsUpdate && missingUpdateOn)) {
                    break;
                }
            }
            if (needsCreate && missingCreateOn) {
                throw new Error(
                    `Access denied: user lacks Create permission on '${missingCreateOn}' required to insert new records.`
                );
            }
            if (needsUpdate && missingUpdateOn) {
                throw new Error(
                    `Access denied: user lacks Update permission on '${missingUpdateOn}' required to update existing mapped records.`
                );
            }
        }
    }

    private isPlannedRecordUnchangedByContentHash(
        entityName: string,
        entityDesc: FlatFileEntityDescriptor | undefined,
        slice: FlatFileEntitySliceSpec | undefined,
        planned: FlatFilePlannedEntityRecord,
        recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>,
        existingHash: string,
        slicePrepCache?: Map<
            string,
            {
                FieldMaps: ICompanyIntegrationFieldMap[];
                RefFieldNames: string[];
                RefFieldNamesLower: Set<string>;
                RefLookups: ReferenceLookups | undefined;
            }
        >
    ): boolean {
        try {
            const cacheKey = slice?.SliceID ?? '';
            let prep = slicePrepCache?.get(cacheKey);
            if (!prep) {
                const fieldMaps = buildFieldMapsForSlice(slice);
                const refFieldNames = collectReferenceFieldNames(slice);
                const refFieldNamesLower = new Set(refFieldNames.map(f => f.toLowerCase()));
                const refLookups =
                    refFieldNames.length > 0 ? buildReferenceLookupsForSlice(slice, recordMapsByEntity) : undefined;
                prep = {
                    FieldMaps: fieldMaps,
                    RefFieldNames: refFieldNames,
                    RefFieldNamesLower: refFieldNamesLower,
                    RefLookups: refLookups,
                };
                slicePrepCache?.set(cacheKey, prep);
            }
            const extRec = buildExternalRecordFromPlanned(planned);
            const mappedList = this.fieldMappingEngine.Apply([extRec], prep.FieldMaps, entityName);
            const mapped = mappedList[0];
            if (!mapped) {
                return false;
            }
            applyDefaultsAndReferencesToMappedRecord(planned, mapped, slice);
            coerceMappedFieldsForEntity(mapped.MappedFields, entityDesc, prep.RefFieldNamesLower);
            if (prep.RefFieldNames.length > 0 && prep.RefLookups) {
                const resolution = ApplyResolvedReferences([mapped], prep.RefFieldNames, prep.RefLookups);
                if (resolution.Unresolved.length > 0) {
                    return false;
                }
            }
            return ComputeContentHash(mapped.MappedFields) === existingHash;
        } catch {
            return false;
        }
    }

    private async validateConcurrentAndRetryPreconditions(request: FlatFileImportRequest): Promise<void> {
        if (this.runLogger?.CheckActiveRun) {
            const activeRunId = await this.runLogger.CheckActiveRun(
                request.CompanyIntegrationID,
                request.ContextUser
            );
            if (activeRunId) {
                throw new FlatFileConcurrentRunError(
                    request.CompanyIntegrationID,
                    `Company Integration '${request.CompanyIntegrationID}' already has an active in-progress run ('${activeRunId}'). Wait for it to finish or cancel it before starting another import.`,
                    activeRunId
                );
            }
        }

        const retryId = request.RetryOfRunID?.trim();
        if (retryId && this.runLogger?.ValidateRetryRun) {
            const extKeySig = ComputeFlatFileExternalKeySignature(request.MappingSpec);
            await this.runLogger.ValidateRetryRun(
                request.CompanyIntegrationID,
                retryId,
                extKeySig,
                request.ContextUser
            );
        }
    }

    // ─── Layer Execution ─────────────────────────────────────────────

    private async executePlannedLayers(
        request: FlatFileImportRequest,
        sheets: readonly FlatFileParsedSheet[],
        plan: FlatFileImportPlan,
        entityByNameLower: ReadonlyMap<string, FlatFileEntityDescriptor>,
        recordMapsByEntity: Map<string, Map<string, FlatFileExistingRecordMapEntry>>,
        startedMs: number
    ): Promise<FlatFileImportResult> {
        const runLogger = this.runLogger;
        const runId = runLogger
            ? await runLogger.StartRun(
                  {
                      CompanyIntegrationID: request.CompanyIntegrationID,
                      RetryOfRunID: request.RetryOfRunID,
                      LayoutName: request.MappingSpec.Name,
                      TotalPlannedRecords: plan.DryRun.TotalPlannedRecords,
                      MappingSignature: ComputeFlatFileMappingSignature(request.MappingSpec),
                      ExternalKeySignature: ComputeFlatFileExternalKeySignature(request.MappingSpec),
                  },
                  request.ContextUser
              )
            : undefined;

        const slicesById = new Map<string, FlatFileEntitySliceSpec>();
        for (const slice of request.MappingSpec.EntitySlices) {
            slicesById.set(slice.SliceID, slice);
        }

        const entityResults: FlatFileEntityImportResult[] = [];
        const errors: FlatFileImportRecordError[] = [];
        const liveTotals = { Processed: 0, Created: 0, Updated: 0, Skipped: 0, Errored: 0 };
        let runFinished = false;
        let lastLeaseRenewalMs = Date.now();
        let rowsSinceOwnershipCheck = 0;

        const checkOwnershipBoundary = async (force: boolean = false): Promise<void> => {
            if (!runId || !runLogger) {
                return;
            }
            // Zero-DB local abort check runs before every row so background heartbeat lease loss
            // or cancellation aborts immediately rather than waiting up to PER_ROW_OWNERSHIP_CHECK_INTERVAL rows.
            if (runLogger.HasLocalAbortSignal) {
                const localSignal = runLogger.HasLocalAbortSignal(runId);
                if (localSignal.OwnershipLost) {
                    throw new FlatFileRunOwnershipLostError(
                        `Run '${runId}' lost ownership; stopping remaining writes.`
                    );
                }
                if (localSignal.CancelRequested) {
                    throw new FlatFileImportCancelledError(
                        `Run '${runId}' was cancelled via CancelRequestedAt.`
                    );
                }
            }
            if (!runLogger.CheckOwnership) {
                return;
            }
            if (!force) {
                rowsSinceOwnershipCheck++;
                if (rowsSinceOwnershipCheck < PER_ROW_OWNERSHIP_CHECK_INTERVAL) {
                    return;
                }
            }
            rowsSinceOwnershipCheck = 0;
            const boundary = await runLogger.CheckOwnership(runId, request.ContextUser);
            if (!boundary.Owned) {
                throw new FlatFileRunOwnershipLostError(
                    `Run '${runId}' lost ownership; stopping remaining writes.`
                );
            }
            if (boundary.CancelRequested) {
                throw new FlatFileImportCancelledError(
                    `Run '${runId}' was cancelled via CancelRequestedAt.`
                );
            }
        };

        const maybeRenewLease = async (): Promise<void> => {
            if (!runLogger?.RenewLease || !runId) {
                return;
            }
            const now = Date.now();
            if (now - lastLeaseRenewalMs < FLAT_FILE_LEASE_RENEWAL_INTERVAL_MS) {
                return;
            }
            let leaseResult: void | { OwnershipLost?: boolean; CancelRequested?: boolean };
            try {
                leaseResult = await runLogger.RenewLease(runId, request.ContextUser);
            } catch (renewErr) {
                LogError(
                    `[FlatFileImportOrchestrator] Failed to renew lease for run '${runId}': ${
                        renewErr instanceof Error ? renewErr.message : String(renewErr)
                    }`
                );
                return;
            }
            lastLeaseRenewalMs = now;
            if (leaseResult && typeof leaseResult === 'object' && leaseResult.OwnershipLost) {
                throw new FlatFileRunOwnershipLostError(
                    `Run '${runId}' lost its lease or is no longer In Progress; stopping remaining writes.`
                );
            }
            if (leaseResult && typeof leaseResult === 'object' && leaseResult.CancelRequested) {
                throw new FlatFileImportCancelledError(
                    `Run '${runId}' was cancelled via CancelRequestedAt.`
                );
            }
        };

        try {
            // Post-claim cross-process race re-check inside try/catch so any DB error still finalizes
            // the newly claimed run and stops its heartbeat timer.
            if (runId && runLogger?.CheckActiveRun) {
                const conflictingRunId = await runLogger.CheckActiveRun(
                    request.CompanyIntegrationID,
                    request.ContextUser,
                    runId
                );
                if (conflictingRunId && !identifiersEqual(conflictingRunId, runId)) {
                    runFinished = true;
                    try {
                        await runLogger.FinishRun(
                            {
                                RunID: runId,
                                Status: 'Failed',
                                TotalRecords: 0,
                                Comments: `Stopped before writes: concurrent active run '${conflictingRunId}' detected.`,
                                ErrorLog: null,
                            },
                            request.ContextUser
                        );
                    } catch (cleanupErr) {
                        runLogger.ReleaseLocalResources?.(runId);
                        LogError(
                            `[FlatFileImportOrchestrator] Failed to release losing concurrent run '${runId}': ${
                                cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
                            }`
                        );
                    }
                    throw new FlatFileConcurrentRunError(
                        request.CompanyIntegrationID,
                        `Company Integration '${request.CompanyIntegrationID}' already has an active in-progress run ('${conflictingRunId}'). Wait for it to finish or cancel it before starting another import.`,
                        conflictingRunId
                    );
                }
            }

            for (const layerEntry of plan.LoadOrder.Layers) {
                throwIfAborted(request.AbortSignal);
                const entityName = layerEntry.EntityName;
                const plannedRecords = plan.PlannedByEntity.get(entityName) ?? [];
                if (plannedRecords.length > 0) {
                    await checkOwnershipBoundary(true);
                }
                const entityDesc = entityByNameLower.get(entityName.trim().toLowerCase());

                const layerOutcome = await this.executeSingleEntityLayer(
                    request,
                    entityName,
                    entityDesc?.ID ?? layerEntry.EntityID,
                    entityDesc,
                    layerEntry.Layer,
                    plannedRecords,
                    slicesById,
                    recordMapsByEntity,
                    runId,
                    errors,
                    liveTotals,
                    maybeRenewLease,
                    checkOwnershipBoundary
                );

                entityResults.push(layerOutcome);
            }

            const success = liveTotals.Errored === 0;
            // Re-check abort signal and lease ownership right before saving layout/syncing EntityMaps.
            throwIfAborted(request.AbortSignal);
            await checkOwnershipBoundary(true);
            const layoutOutcome = await this.maybePersistSavedLayout(request, sheets, success);

            if (runLogger && runId) {
                runFinished = true;
                try {
                    await runLogger.FinishRun(
                        {
                            RunID: runId,
                            Status: success ? 'Success' : 'Failed',
                            TotalRecords: liveTotals.Processed,
                            Comments: `Processed=${liveTotals.Processed}, Created=${liveTotals.Created}, Updated=${liveTotals.Updated}, Skipped=${liveTotals.Skipped}, Errored=${liveTotals.Errored}`,
                            ErrorLog:
                                errors.length > 0
                                    ? JSON.stringify(errors.slice(0, MAX_RUN_ERROR_LOG_ENTRIES))
                                    : null,
                        },
                        request.ContextUser
                    );
                } catch (finishErr) {
                    runLogger.ReleaseLocalResources?.(runId);
                    LogError(
                        `[FlatFileImportOrchestrator] Import completed (Success=${success}), but failed to finalize run '${runId}': ${
                            finishErr instanceof Error ? finishErr.message : String(finishErr)
                        }`
                    );
                }
            }

            return {
                Success: success,
                RunID: runId,
                RetryOfRunID: request.RetryOfRunID,
                RejectedByPreflight: false,
                DryRunOnly: false,
                DryRun: plan.DryRun,
                RecordsProcessed: liveTotals.Processed,
                RecordsCreated: liveTotals.Created,
                RecordsUpdated: liveTotals.Updated,
                RecordsSkipped: liveTotals.Skipped,
                RecordsErrored: liveTotals.Errored,
                LayoutSaved: layoutOutcome.LayoutSaved,
                ...(layoutOutcome.EntityMapSyncSucceeded !== undefined
                    ? { EntityMapSyncSucceeded: layoutOutcome.EntityMapSyncSucceeded }
                    : {}),
                ...(layoutOutcome.EntityMapSyncError
                    ? { EntityMapSyncError: layoutOutcome.EntityMapSyncError }
                    : {}),
                EntityResults: entityResults,
                Errors: errors,
                DurationMs: Date.now() - startedMs,
            };
        } catch (err) {
            if (runLogger && runId && !runFinished) {
                if (err instanceof FlatFileRunOwnershipLostError) {
                    runLogger.ReleaseLocalResources?.(runId);
                } else {
                    const isCancelled = Boolean(request.AbortSignal?.aborted) || err instanceof FlatFileImportCancelledError;
                    const message = err instanceof Error ? err.message : String(err);
                    try {
                        await runLogger.FinishRun(
                            {
                                RunID: runId,
                                Status: isCancelled ? 'Cancelled' : 'Failed',
                                TotalRecords: liveTotals.Processed,
                                Comments: `${isCancelled ? 'Cancelled' : 'Aborted'} after Processed=${liveTotals.Processed}, Created=${liveTotals.Created}, Updated=${liveTotals.Updated}, Skipped=${liveTotals.Skipped}, Errored=${liveTotals.Errored}`,
                                ErrorLog: JSON.stringify([
                                    ...errors.slice(0, MAX_RUN_ERROR_LOG_ENTRIES - 1),
                                    {
                                        EntityName: '',
                                        ExternalID: '',
                                        SourceRowNumber: 0,
                                        ErrorCode: 'WRITE_ERROR',
                                        ErrorMessage: message,
                                    },
                                ]),
                            },
                            request.ContextUser
                        );
                        runFinished = true;
                    } catch (finishErr) {
                        LogError(
                            `[FlatFileImportOrchestrator] Failed to finalize aborted run '${runId}': ${
                                finishErr instanceof Error ? finishErr.message : String(finishErr)
                            }`
                        );
                    } finally {
                        if (!runFinished) {
                            runLogger.ReleaseLocalResources?.(runId);
                        }
                    }
                }
            }
            throw err;
        }
    }

    private async executeSingleEntityLayer(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        entityDesc: FlatFileEntityDescriptor | undefined,
        layer: number,
        plannedRecords: readonly FlatFilePlannedEntityRecord[],
        slicesById: ReadonlyMap<string, FlatFileEntitySliceSpec>,
        recordMapsByEntity: Map<string, Map<string, FlatFileExistingRecordMapEntry>>,
        runId: string | undefined,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number },
        maybeRenewLease: () => Promise<void>,
        checkOwnershipBoundary: (force?: boolean) => Promise<void>
    ): Promise<FlatFileEntityImportResult> {
        const result: FlatFileEntityImportResult = {
            EntityName: entityName,
            Layer: layer,
            RecordsProcessed: 0,
            RecordsCreated: 0,
            RecordsUpdated: 0,
            RecordsSkipped: 0,
            RecordsErrored: 0,
            Success: true,
        };

        if (plannedRecords.length === 0) {
            return result;
        }

        // Group records by originating slice so each slice runs its own FieldMappingEngine transforms,
        // while preserving exact planned/mapped pairs (even for keyless rows when RejectOnValidationError is false).
        const groupedBySlice = groupPlannedRecordsBySlice(plannedRecords);
        const entityMap = getOrCreateEntityRecordMap(recordMapsByEntity, entityName);
        const entityLower = entityName.trim().toLowerCase();

        // Check whether ANY slice targeting this entity has a self-referencing FK.
        // If so, map all slices first and topologically order across ALL slices together so multi-slice hierarchies succeed.
        const hasAnySelfRef = Array.from(groupedBySlice.keys()).some(sliceId => {
            const s = slicesById.get(sliceId);
            return (s?.ReferenceMappings ?? []).some(r => r.ParentEntityName.trim().toLowerCase() === entityLower);
        });

        if (hasAnySelfRef) {
            await this.processSelfReferencingEntityAcrossSlices(
                request,
                entityName,
                entityId,
                entityDesc,
                groupedBySlice,
                slicesById,
                recordMapsByEntity,
                entityMap,
                runId,
                result,
                errors,
                liveTotals,
                maybeRenewLease,
                checkOwnershipBoundary
            );
            result.Success = result.RecordsErrored === 0;
            return result;
        }

        for (const [sliceId, sliceRecords] of groupedBySlice.entries()) {
            const slice = slicesById.get(sliceId);
            await this.processSliceBatch(
                request,
                entityName,
                entityId,
                entityDesc,
                slice,
                sliceRecords,
                recordMapsByEntity,
                entityMap,
                runId,
                result,
                errors,
                liveTotals,
                maybeRenewLease,
                checkOwnershipBoundary
            );
        }

        result.Success = result.RecordsErrored === 0;
        return result;
    }

    private mapSliceRecordsSafely(
        entityName: string,
        entityDesc: FlatFileEntityDescriptor | undefined,
        slice: FlatFileEntitySliceSpec | undefined,
        sliceRecords: readonly FlatFilePlannedEntityRecord[],
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number }
    ): Array<{ Planned: FlatFilePlannedEntityRecord; Mapped: MappedRecord }> {
        const fieldMaps = buildFieldMapsForSlice(slice);
        const refFieldNamesLower = new Set(collectReferenceFieldNames(slice).map(f => f.toLowerCase()));
        const pairs: Array<{ Planned: FlatFilePlannedEntityRecord; Mapped: MappedRecord }> = [];

        for (const planned of sliceRecords) {
            const extRec = buildExternalRecordFromPlanned(planned);
            try {
                const mappedList = this.fieldMappingEngine.Apply([extRec], fieldMaps, entityName);
                const mapped = mappedList[0];
                applyDefaultsAndReferencesToMappedRecord(planned, mapped, slice);
                coerceMappedFieldsForEntity(mapped.MappedFields, entityDesc, refFieldNamesLower);
                pairs.push({ Planned: planned, Mapped: mapped });
            } catch (err) {
                result.RecordsProcessed++;
                result.RecordsErrored++;
                liveTotals.Processed++;
                liveTotals.Errored++;
                errors.push({
                    EntityName: entityName,
                    ExternalID: planned.ExternalID,
                    SourceRowNumber: planned.SourceRowNumber,
                    ErrorCode: 'WRITE_ERROR',
                    ErrorMessage: err instanceof Error ? err.message : String(err),
                });
            }
        }
        return pairs;
    }

    private async processSelfReferencingEntityAcrossSlices(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        entityDesc: FlatFileEntityDescriptor | undefined,
        groupedBySlice: ReadonlyMap<string, FlatFilePlannedEntityRecord[]>,
        slicesById: ReadonlyMap<string, FlatFileEntitySliceSpec>,
        recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>,
        entityMap: Map<string, FlatFileExistingRecordMapEntry>,
        runId: string | undefined,
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number },
        maybeRenewLease: () => Promise<void>,
        checkOwnershipBoundary: (force?: boolean) => Promise<void>
    ): Promise<void> {
        interface SelfRefWorkItem {
            Planned: FlatFilePlannedEntityRecord;
            Mapped: MappedRecord;
            RefFieldNames: string[];
            ParentNameByField: Map<string, string>;
            RefLookups: ReferenceLookups;
        }
        const entityLower = entityName.trim().toLowerCase();
        const allItems: SelfRefWorkItem[] = [];
        const allSelfRefFields = new Set<string>();

        // Share ONE O(1)-updated self-lookup map across all self-ref fields/slices to avoid O(N^2) rebuilds.
        const sharedSelfLookup = new Map<string, string>();
        for (const [extLower, entry] of entityMap.entries()) {
            sharedSelfLookup.set(extLower, entry.EntityRecordID);
        }

        for (const [sliceId, sliceRecords] of groupedBySlice.entries()) {
            const slice = slicesById.get(sliceId);
            const pairs = this.mapSliceRecordsSafely(entityName, entityDesc, slice, sliceRecords, result, errors, liveTotals);
            const refFieldNames = collectReferenceFieldNames(slice);
            const parentNameByField = buildParentNameByFieldMap(slice);
            const refLookups = buildReferenceLookupsForSlice(slice, recordMapsByEntity);
            const selfRefFields = (slice?.ReferenceMappings ?? [])
                .filter(r => r.ParentEntityName.trim().toLowerCase() === entityLower)
                .map(r => r.DestinationField);
            for (const f of selfRefFields) {
                allSelfRefFields.add(f);
                refLookups.set(f, sharedSelfLookup);
            }
            for (const pair of pairs) {
                allItems.push({
                    Planned: pair.Planned,
                    Mapped: pair.Mapped,
                    RefFieldNames: refFieldNames,
                    ParentNameByField: parentNameByField,
                    RefLookups: refLookups,
                });
            }
        }

        const existingSelfKeys = new Set<string>(entityMap.keys());
        const orderedMapped = orderSelfReferencingRecords(
            allItems.map(item => item.Mapped),
            Array.from(allSelfRefFields),
            existingSelfKeys
        );
        const itemByMapped = new Map<MappedRecord, SelfRefWorkItem>();
        for (const item of allItems) {
            itemByMapped.set(item.Mapped, item);
        }

        for (const mapped of orderedMapped) {
            throwIfAborted(request.AbortSignal);
            const item = itemByMapped.get(mapped)!;
            const resolution =
                item.RefFieldNames.length > 0
                    ? ApplyResolvedReferences([mapped], item.RefFieldNames, item.RefLookups)
                    : { Resolved: [mapped], Unresolved: [] };
            if (resolution.Unresolved.length > 0) {
                await maybeRenewLease();
                await checkOwnershipBoundary(false);
                const miss = resolution.Unresolved[0];
                await this.recordUnresolvedReference(
                    request,
                    entityName,
                    entityId,
                    miss,
                    item.Planned.SourceRowNumber,
                    item.ParentNameByField,
                    entityMap,
                    runId,
                    result,
                    errors,
                    liveTotals
                );
                continue;
            }
            const written = await this.persistSingleMappedRecord(
                request,
                entityName,
                entityId,
                mapped,
                item.Planned.SourceRowNumber,
                entityMap,
                runId,
                result,
                errors,
                liveTotals,
                maybeRenewLease,
                checkOwnershipBoundary
            );
            if (written) {
                sharedSelfLookup.set(written.ExtKeyLower, written.MJRecordID);
            }
        }
    }

    private async processSliceBatch(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        entityDesc: FlatFileEntityDescriptor | undefined,
        slice: FlatFileEntitySliceSpec | undefined,
        sliceRecords: readonly FlatFilePlannedEntityRecord[],
        recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>,
        entityMap: Map<string, FlatFileExistingRecordMapEntry>,
        runId: string | undefined,
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number },
        maybeRenewLease: () => Promise<void>,
        checkOwnershipBoundary: (force?: boolean) => Promise<void>
    ): Promise<void> {
        const pairs = this.mapSliceRecordsSafely(entityName, entityDesc, slice, sliceRecords, result, errors, liveTotals);
        if (pairs.length === 0) {
            return;
        }

        const refFieldNames = collectReferenceFieldNames(slice);
        const refLookups = buildReferenceLookupsForSlice(slice, recordMapsByEntity);
        const parentNameByField = buildParentNameByFieldMap(slice);
        const plannedByMapped = new Map<MappedRecord, FlatFilePlannedEntityRecord>();
        for (const pair of pairs) {
            plannedByMapped.set(pair.Mapped, pair.Planned);
        }

        const mappedRecords = pairs.map(p => p.Mapped);
        // Collapse within-slice duplicate external identities deterministically (case-insensitive, last-wins) via MJ's shared BatchIdentity helper.
        const keyedMapped = mappedRecords.filter(m => m.ExternalRecord.ExternalID.trim().length > 0);
        const unkeyedMapped = mappedRecords.filter(m => m.ExternalRecord.ExternalID.trim().length === 0);
        const dedupedMapped =
            keyedMapped.length > 1
                ? [
                      ...CollapseDuplicateIdentities(
                          keyedMapped.map(m => ({ ExternalID: m.ExternalRecord.ExternalID.trim().toLowerCase(), Record: m }))
                      ).Records.map(entry => entry.Record),
                      ...unkeyedMapped,
                  ]
                : mappedRecords;

        const resolution =
            refFieldNames.length > 0
                ? ApplyResolvedReferences(dedupedMapped, refFieldNames, refLookups)
                : { Resolved: dedupedMapped, Unresolved: [] };

        for (const miss of resolution.Unresolved) {
            throwIfAborted(request.AbortSignal);
            await maybeRenewLease();
            await checkOwnershipBoundary(false);
            const planned = plannedByMapped.get(miss.Record);
            await this.recordUnresolvedReference(
                request,
                entityName,
                entityId,
                miss,
                planned?.SourceRowNumber ?? 0,
                parentNameByField,
                entityMap,
                runId,
                result,
                errors,
                liveTotals
            );
        }

        if (this.batchRecordWriter) {
            await this.persistResolvedRecordsInBatches(
                request,
                entityName,
                entityId,
                resolution.Resolved,
                plannedByMapped,
                entityMap,
                runId,
                result,
                errors,
                liveTotals,
                maybeRenewLease,
                checkOwnershipBoundary
            );
            return;
        }

        for (const mapped of resolution.Resolved) {
            throwIfAborted(request.AbortSignal);
            const planned = plannedByMapped.get(mapped);
            await this.persistSingleMappedRecord(
                request,
                entityName,
                entityId,
                mapped,
                planned?.SourceRowNumber ?? 0,
                entityMap,
                runId,
                result,
                errors,
                liveTotals,
                maybeRenewLease,
                checkOwnershipBoundary
            );
        }
    }

    private async persistResolvedRecordsInBatches(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        resolvedRecords: readonly MappedRecord[],
        plannedByMapped: ReadonlyMap<MappedRecord, FlatFilePlannedEntityRecord>,
        entityMap: Map<string, FlatFileExistingRecordMapEntry>,
        runId: string | undefined,
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number },
        maybeRenewLease: () => Promise<void>,
        checkOwnershipBoundary: (force?: boolean) => Promise<void>
    ): Promise<void> {
        const writer = this.batchRecordWriter;
        if (!writer) {
            return;
        }

        interface PendingBatchEntry {
            Mapped: MappedRecord;
            Planned: FlatFilePlannedEntityRecord | undefined;
            WriteInput: FlatFileRecordWriteInput;
            ExtKeyLower: string;
            HasExternalKey: boolean;
            Existing: FlatFileExistingRecordMapEntry | undefined;
        }

        const pendingToWrite: PendingBatchEntry[] = [];
        for (const mapped of resolvedRecords) {
            const externalId = mapped.ExternalRecord.ExternalID;
            const extKeyLower = externalId.trim().toLowerCase();
            const hasExternalKey = extKeyLower.length > 0;
            const contentHash = ComputeContentHash(mapped.MappedFields);
            const existing = hasExternalKey ? entityMap.get(extKeyLower) : undefined;

            if (existing !== undefined && existing.ContentHash !== undefined && existing.ContentHash === contentHash) {
                result.RecordsProcessed++;
                liveTotals.Processed++;
                result.RecordsSkipped++;
                liveTotals.Skipped++;
                continue;
            }

            pendingToWrite.push({
                Mapped: mapped,
                Planned: plannedByMapped.get(mapped),
                ExtKeyLower: extKeyLower,
                HasExternalKey: hasExternalKey,
                Existing: existing,
                WriteInput: {
                    EntityName: entityName,
                    EntityID: entityId || undefined,
                    CompanyIntegrationID: request.CompanyIntegrationID,
                    ExternalID: existing?.ExternalSystemRecordID ?? externalId,
                    ExistingMJRecordID: existing?.EntityRecordID,
                    ExistingRecordMapID: existing?.RecordMapID,
                    MappedFields: mapped.MappedFields,
                    ContentHash: contentHash,
                    ContextUser: request.ContextUser,
                },
            });
        }

        const dbProvider = !this.hasCustomRecordMapStore
            ? resolveDatabaseProvider(this.metadataProvider, this.runViewProvider)
            : null;
        const mapBatch =
            dbProvider && entityId
                ? new RecordMapBatch(
                      dbProvider,
                      request.CompanyIntegrationID,
                      request.ContextUser,
                      async (ciId, extId, entId, recId, user, origin) => {
                          await this.recordMapStore.Upsert(
                              {
                                  CompanyIntegrationID: ciId,
                                  EntityID: entId,
                                  EntityName: entityName,
                                  ExternalSystemRecordID: extId,
                                  EntityRecordID: recId,
                                  Origin: origin,
                              },
                              user
                          );
                      }
                  )
                : null;

        for (let offset = 0; offset < pendingToWrite.length; offset += this.batchSize) {
            throwIfAborted(request.AbortSignal);
            await maybeRenewLease();
            await checkOwnershipBoundary(true);

            const chunk = pendingToWrite.slice(offset, offset + this.batchSize);
            let batchOutcome: FlatFileBatchWriteResult;
            try {
                batchOutcome = await writer({
                    EntityName: entityName,
                    EntityID: entityId || undefined,
                    CompanyIntegrationID: request.CompanyIntegrationID,
                    Records: chunk.map(c => c.WriteInput),
                    ContextUser: request.ContextUser,
                });
            } catch (err) {
                if (err instanceof FlatFileRunOwnershipLostError || err instanceof FlatFileImportCancelledError) {
                    throw err;
                }
                const msg = err instanceof Error ? err.message : String(err);
                for (const item of chunk) {
                    result.RecordsProcessed++;
                    liveTotals.Processed++;
                    result.RecordsErrored++;
                    liveTotals.Errored++;
                    errors.push({
                        EntityName: entityName,
                        ExternalID: item.WriteInput.ExternalID,
                        SourceRowNumber: item.Planned?.SourceRowNumber ?? 0,
                        ErrorCode: 'WRITE_ERROR',
                        ErrorMessage: msg,
                    });
                    if (runId) {
                        await this.safeLogRecordDetail(
                            {
                                RunID: runId,
                                EntityID: entityId || undefined,
                                EntityName: entityName,
                                RecordID: item.Existing?.EntityRecordID ?? item.WriteInput.ExternalID,
                                Action: item.Existing ? 'UPDATE' : 'INSERT',
                                IsSuccess: false,
                            },
                            request.ContextUser
                        );
                    }
                }
                continue;
            }

            const batchResults = Array.isArray(batchOutcome?.Results) ? batchOutcome.Results : [];
            const resultByExtLower = new Map<string, FlatFileBatchWriteItemResult>();
            for (const itemRes of batchResults) {
                if (itemRes && typeof itemRes.ExternalID === 'string' && itemRes.ExternalID.trim().length > 0) {
                    resultByExtLower.set(itemRes.ExternalID.trim().toLowerCase(), itemRes);
                }
            }

            const queuedEntriesByExtLower = new Map<string, { Entry: PendingBatchEntry; WriteResult: FlatFileBatchWriteItemResult }>();

            for (let i = 0; i < chunk.length; i++) {
                const item = chunk[i];
                result.RecordsProcessed++;
                liveTotals.Processed++;

                // Never fall back to positional indexing for keyed items — a shorter/reordered Results array
                // would cross-wire one record's MJRecordID onto a different ExternalID — and never match a
                // keyed result onto an unkeyed row by position.
                const positionalResult = batchResults[i];
                const writeResult = item.HasExternalKey
                    ? resultByExtLower.get(item.ExtKeyLower)
                    : positionalResult &&
                        (typeof positionalResult.ExternalID !== 'string' ||
                            positionalResult.ExternalID.trim().length === 0)
                      ? positionalResult
                      : undefined;
                const sourceRowNumber = item.Planned?.SourceRowNumber ?? 0;

                if (!writeResult || !writeResult.Success || !writeResult.MJRecordID) {
                    result.RecordsErrored++;
                    liveTotals.Errored++;
                    errors.push({
                        EntityName: entityName,
                        ExternalID: item.WriteInput.ExternalID,
                        SourceRowNumber: sourceRowNumber,
                        ErrorCode: 'WRITE_ERROR',
                        ErrorMessage:
                            writeResult?.ErrorMessage ??
                            (item.HasExternalKey && !writeResult
                                ? `Batch writer did not return a result for ${entityName} ExternalID '${item.WriteInput.ExternalID}'.`
                                : `Failed to save ${entityName} record '${item.WriteInput.ExternalID}'.`),
                    });
                    if (runId) {
                        await this.safeLogRecordDetail(
                            {
                                RunID: runId,
                                EntityID: entityId || undefined,
                                EntityName: entityName,
                                RecordID: item.Existing?.EntityRecordID ?? item.WriteInput.ExternalID,
                                Action: item.Existing ? 'UPDATE' : 'INSERT',
                                IsSuccess: false,
                            },
                            request.ContextUser
                        );
                    }
                    continue;
                }

                const needsMapUpsert =
                    !writeResult.RecordMapPersisted &&
                    item.HasExternalKey &&
                    !(
                        writeResult.Action === 'Skip' &&
                        item.Existing !== undefined &&
                        recordIdsMatch(item.Existing.EntityRecordID, writeResult.MJRecordID)
                    );
                const canonicalExternalId = item.Existing?.ExternalSystemRecordID ?? item.WriteInput.ExternalID;
                const canUseMapBatch =
                    mapBatch !== null &&
                    (item.Existing === undefined || Boolean(item.Existing.ExternalSystemRecordID));

                if (needsMapUpsert && canUseMapBatch && mapBatch) {
                    mapBatch.Queue({
                        EntityID: entityId,
                        ExternalID: canonicalExternalId,
                        EntityRecordID: writeResult.MJRecordID,
                        Origin: writeResult.Action === 'Create' ? 'Created' : 'Adopted',
                    });
                    queuedEntriesByExtLower.set(item.ExtKeyLower, { Entry: item, WriteResult: writeResult });
                    continue;
                }

                let mapUpsertFailed = false;
                if (needsMapUpsert) {
                    try {
                        await this.recordMapStore.Upsert(
                            {
                                CompanyIntegrationID: request.CompanyIntegrationID,
                                EntityID: entityId,
                                EntityName: entityName,
                                ExternalSystemRecordID: canonicalExternalId,
                                EntityRecordID: writeResult.MJRecordID,
                                ContentHash: item.WriteInput.ContentHash,
                                Origin: writeResult.Action === 'Create' ? 'Created' : 'Adopted',
                            },
                            request.ContextUser
                        );
                    } catch (mapErr) {
                        mapUpsertFailed = true;
                        result.RecordsErrored++;
                        liveTotals.Errored++;
                        errors.push({
                            EntityName: entityName,
                            ExternalID: item.WriteInput.ExternalID,
                            SourceRowNumber: sourceRowNumber,
                            ErrorCode: 'WRITE_ERROR',
                            ErrorMessage: `Record persisted (ID '${writeResult.MJRecordID}') but failed to save Company Integration Record Map: ${mapErr instanceof Error ? mapErr.message : String(mapErr)}`,
                        });
                    }
                }

                if (!mapUpsertFailed) {
                    this.recordSuccessfulWriteOutcome(
                        entityMap,
                        item.HasExternalKey,
                        item.ExtKeyLower,
                        canonicalExternalId,
                        writeResult,
                        item.WriteInput.ContentHash,
                        item.Existing?.RecordMapID,
                        result,
                        liveTotals
                    );
                }

                if (runId && (writeResult.Action !== 'Skip' || mapUpsertFailed)) {
                    await this.safeLogRecordDetail(
                        {
                            RunID: runId,
                            EntityID: entityId || undefined,
                            EntityName: entityName,
                            RecordID: writeResult.MJRecordID,
                            Action:
                                writeResult.Action === 'Skip'
                                    ? 'SKIP'
                                    : writeResult.Action === 'Update'
                                        ? 'UPDATE'
                                        : 'INSERT',
                            IsSuccess: !mapUpsertFailed,
                        },
                        request.ContextUser
                    );
                }
            }

            if (mapBatch && queuedEntriesByExtLower.size > 0) {
                await mapBatch.Flush();
                const mapFailures = mapBatch.TakeFailures();
                const failedByExtLower = new Map(
                    mapFailures.map(f => [f.ExternalID.trim().toLowerCase(), f.ErrorMessage])
                );
                for (const [extLower, pair] of queuedEntriesByExtLower.entries()) {
                    const failMsg = failedByExtLower.get(extLower);
                    const hasFail = failMsg !== undefined;
                    if (hasFail) {
                        result.RecordsErrored++;
                        liveTotals.Errored++;
                        errors.push({
                            EntityName: entityName,
                            ExternalID: pair.Entry.WriteInput.ExternalID,
                            SourceRowNumber: pair.Entry.Planned?.SourceRowNumber ?? 0,
                            ErrorCode: 'WRITE_ERROR',
                            ErrorMessage: `Record persisted (ID '${pair.WriteResult.MJRecordID}') but failed to save Company Integration Record Map: ${failMsg || 'unknown error'}`,
                        });
                    } else {
                        this.recordSuccessfulWriteOutcome(
                            entityMap,
                            pair.Entry.HasExternalKey,
                            extLower,
                            pair.Entry.Existing?.ExternalSystemRecordID ?? pair.Entry.WriteInput.ExternalID,
                            pair.WriteResult,
                            pair.Entry.WriteInput.ContentHash,
                            pair.Entry.Existing?.RecordMapID,
                            result,
                            liveTotals
                        );
                    }
                    if (runId && (pair.WriteResult.Action !== 'Skip' || hasFail)) {
                        await this.safeLogRecordDetail(
                            {
                                RunID: runId,
                                EntityID: entityId || undefined,
                                EntityName: entityName,
                                RecordID: pair.WriteResult.MJRecordID!,
                                Action:
                                    pair.WriteResult.Action === 'Skip'
                                        ? 'SKIP'
                                        : pair.WriteResult.Action === 'Update'
                                            ? 'UPDATE'
                                            : 'INSERT',
                                IsSuccess: !hasFail,
                            },
                            request.ContextUser
                        );
                    }
                }
            }
        }
    }

    private recordSuccessfulWriteOutcome(
        entityMap: Map<string, FlatFileExistingRecordMapEntry>,
        hasExternalKey: boolean,
        extKeyLower: string,
        canonicalExternalId: string,
        writeResult: FlatFileRecordWriteResult,
        contentHash: string,
        existingRecordMapID: string | undefined,
        result: FlatFileEntityImportResult,
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number }
    ): void {
        if (writeResult.Action === 'Skip') {
            result.RecordsSkipped++;
            liveTotals.Skipped++;
        } else if (writeResult.Action === 'Update') {
            result.RecordsUpdated++;
            liveTotals.Updated++;
        } else {
            result.RecordsCreated++;
            liveTotals.Created++;
        }
        if (hasExternalKey && writeResult.MJRecordID) {
            entityMap.set(extKeyLower, {
                EntityRecordID: writeResult.MJRecordID,
                ContentHash: contentHash,
                ExternalSystemRecordID: canonicalExternalId,
                RecordMapID: writeResult.RecordMapID ?? existingRecordMapID,
            });
        }
    }

    private async safeLogRecordDetail(
        detail: {
            RunID: string;
            EntityID?: string;
            EntityName: string;
            RecordID: string;
            Action: 'INSERT' | 'UPDATE' | 'SKIP';
            IsSuccess: boolean;
        },
        contextUser: UserInfo
    ): Promise<void> {
        if (!this.runLogger) {
            return;
        }
        try {
            await this.runLogger.LogRecordDetail(detail, contextUser);
        } catch (logErr) {
            LogError(
                `[FlatFileImportOrchestrator] Failed to log run detail for '${detail.EntityName}' ('${detail.RecordID}'): ${
                    logErr instanceof Error ? logErr.message : String(logErr)
                }`
            );
        }
    }

    private async recordUnresolvedReference(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        miss: { Record: MappedRecord; Field: string; ExternalValue: string },
        sourceRowNumber: number,
        parentNameByField: ReadonlyMap<string, string>,
        entityMap: ReadonlyMap<string, FlatFileExistingRecordMapEntry>,
        runId: string | undefined,
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number }
    ): Promise<void> {
        const parentName = parentNameByField.get(miss.Field) ?? 'parent';
        result.RecordsProcessed++;
        result.RecordsErrored++;
        liveTotals.Processed++;
        liveTotals.Errored++;
        errors.push({
            EntityName: entityName,
            ExternalID: miss.Record.ExternalRecord.ExternalID,
            SourceRowNumber: sourceRowNumber,
            ErrorCode: 'UNRESOLVED_REFERENCE',
            ErrorMessage: DescribeUnresolvedReference(miss, parentName),
        });
        if (runId) {
            await this.safeLogRecordDetail(
                {
                    RunID: runId,
                    EntityID: entityId || undefined,
                    EntityName: entityName,
                    RecordID: miss.Record.ExternalRecord.ExternalID,
                    Action:
                        miss.Record.ExternalRecord.ExternalID.trim().length > 0 &&
                        entityMap.has(miss.Record.ExternalRecord.ExternalID.trim().toLowerCase())
                            ? 'UPDATE'
                            : 'INSERT',
                    IsSuccess: false,
                },
                request.ContextUser
            );
        }
    }

    private async persistSingleMappedRecord(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        mapped: MappedRecord,
        sourceRowNumber: number,
        entityMap: Map<string, FlatFileExistingRecordMapEntry>,
        runId: string | undefined,
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[],
        liveTotals: { Processed: number; Created: number; Updated: number; Skipped: number; Errored: number },
        maybeRenewLease: () => Promise<void>,
        checkOwnershipBoundary: (force?: boolean) => Promise<void>
    ): Promise<{ ExtKeyLower: string; MJRecordID: string } | null> {
        await maybeRenewLease();
        await checkOwnershipBoundary(false);

        const externalId = mapped.ExternalRecord.ExternalID;
        const extKeyLower = externalId.trim().toLowerCase();
        const hasExternalKey = extKeyLower.length > 0;
        const contentHash = ComputeContentHash(mapped.MappedFields);
        const existing = hasExternalKey ? entityMap.get(extKeyLower) : undefined;
        const canonicalExternalId = existing?.ExternalSystemRecordID ?? externalId;

        result.RecordsProcessed++;
        liveTotals.Processed++;

        // Only pre-skip when an authoritative last-synced ContentHash matches (standard MJ entities without
        // __mj_integration_ContentHash fall through to defaultWriteRecord's entity.Dirty check so edits & deleted rows are never missed).
        const unchanged =
            existing !== undefined &&
            existing.ContentHash !== undefined &&
            existing.ContentHash === contentHash;

        if (unchanged && existing) {
            result.RecordsSkipped++;
            liveTotals.Skipped++;
            return null;
        }

        const writeInput: FlatFileRecordWriteInput = {
            EntityName: entityName,
            EntityID: entityId || undefined,
            CompanyIntegrationID: request.CompanyIntegrationID,
            ExternalID: canonicalExternalId,
            ExistingMJRecordID: existing?.EntityRecordID,
            ExistingRecordMapID: existing?.RecordMapID,
            MappedFields: mapped.MappedFields,
            ContentHash: contentHash,
            ContextUser: request.ContextUser,
        };
        let writeResult: FlatFileRecordWriteResult;
        try {
            if (this.batchRecordWriter && !this.hasCustomRecordWriter) {
                const batchRes = await this.batchRecordWriter({
                    EntityName: entityName,
                    EntityID: entityId || undefined,
                    CompanyIntegrationID: request.CompanyIntegrationID,
                    Records: [writeInput],
                    ContextUser: request.ContextUser,
                });
                const singleResults = Array.isArray(batchRes?.Results) ? batchRes.Results : [];
                const matched = hasExternalKey
                    ? singleResults.find(
                          r => r && typeof r.ExternalID === 'string' && r.ExternalID.trim().toLowerCase() === extKeyLower
                      )
                    : singleResults[0] &&
                        (typeof singleResults[0].ExternalID !== 'string' ||
                            singleResults[0].ExternalID.trim().length === 0)
                      ? singleResults[0]
                      : undefined;
                writeResult = matched ?? {
                    Success: false,
                    Action: existing ? 'Update' : 'Create',
                    ErrorMessage: `Batch writer returned no result for ${entityName} record '${externalId}'.`,
                };
            } else {
                writeResult = await this.recordWriter(writeInput);
            }
        } catch (error) {
            if (error instanceof FlatFileRunOwnershipLostError || error instanceof FlatFileImportCancelledError) {
                throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            result.RecordsErrored++;
            liveTotals.Errored++;
            errors.push({
                EntityName: entityName,
                ExternalID: externalId,
                SourceRowNumber: sourceRowNumber,
                ErrorCode: 'WRITE_ERROR',
                ErrorMessage: message,
            });
            if (runId) {
                await this.safeLogRecordDetail(
                    {
                        RunID: runId,
                        EntityID: entityId || undefined,
                        EntityName: entityName,
                        RecordID: existing?.EntityRecordID ?? externalId,
                        Action: existing ? 'UPDATE' : 'INSERT',
                        IsSuccess: false,
                    },
                    request.ContextUser
                );
            }
            return null;
        }

        if (!writeResult.Success || !writeResult.MJRecordID) {
            result.RecordsErrored++;
            liveTotals.Errored++;
            errors.push({
                EntityName: entityName,
                ExternalID: externalId,
                SourceRowNumber: sourceRowNumber,
                ErrorCode: 'WRITE_ERROR',
                ErrorMessage: writeResult.ErrorMessage ?? `Failed to save ${entityName} record '${externalId}'.`,
            });
            if (runId) {
                await this.safeLogRecordDetail(
                    {
                        RunID: runId,
                        EntityID: entityId || undefined,
                        EntityName: entityName,
                        RecordID: existing?.EntityRecordID ?? externalId,
                        Action: existing ? 'UPDATE' : 'INSERT',
                        IsSuccess: false,
                    },
                    request.ContextUser
                );
            }
            return null;
        }

        const needsMapUpsert =
            !writeResult.RecordMapPersisted &&
            hasExternalKey &&
            !(
                writeResult.Action === 'Skip' &&
                existing !== undefined &&
                recordIdsMatch(existing.EntityRecordID, writeResult.MJRecordID)
            );

        let mapUpsertFailed = false;
        if (needsMapUpsert) {
            try {
                await this.recordMapStore.Upsert(
                    {
                        CompanyIntegrationID: request.CompanyIntegrationID,
                        EntityID: entityId,
                        EntityName: entityName,
                        ExternalSystemRecordID: canonicalExternalId,
                        EntityRecordID: writeResult.MJRecordID,
                        ContentHash: contentHash,
                        Origin: writeResult.Action === 'Create' ? 'Created' : 'Adopted',
                    },
                    request.ContextUser
                );
            } catch (mapErr) {
                mapUpsertFailed = true;
                const mapMsg = mapErr instanceof Error ? mapErr.message : String(mapErr);
                result.RecordsErrored++;
                liveTotals.Errored++;
                errors.push({
                    EntityName: entityName,
                    ExternalID: externalId,
                    SourceRowNumber: sourceRowNumber,
                    ErrorCode: 'WRITE_ERROR',
                    ErrorMessage:
                        `Record persisted (ID '${writeResult.MJRecordID}') but failed to save Company Integration Record Map: ${mapMsg}. ` +
                        `Reconcile the map before retrying to avoid duplicate creation.`,
                });
            }
        }

        let writtenEntry: { ExtKeyLower: string; MJRecordID: string } | null = null;
        if (!mapUpsertFailed) {
            if (writeResult.Action === 'Skip') {
                result.RecordsSkipped++;
                liveTotals.Skipped++;
            } else if (writeResult.Action === 'Update') {
                result.RecordsUpdated++;
                liveTotals.Updated++;
            } else {
                result.RecordsCreated++;
                liveTotals.Created++;
            }
            if (hasExternalKey) {
                entityMap.set(extKeyLower, {
                    EntityRecordID: writeResult.MJRecordID,
                    ContentHash: contentHash,
                    ExternalSystemRecordID: canonicalExternalId,
                    RecordMapID: writeResult.RecordMapID ?? existing?.RecordMapID,
                });
                writtenEntry = { ExtKeyLower: extKeyLower, MJRecordID: writeResult.MJRecordID };
            }
        }

        if (runId && (writeResult.Action !== 'Skip' || mapUpsertFailed)) {
            await this.safeLogRecordDetail(
                {
                    RunID: runId,
                    EntityID: entityId || undefined,
                    EntityName: entityName,
                    RecordID: writeResult.MJRecordID,
                    Action:
                        writeResult.Action === 'Skip'
                            ? 'SKIP'
                            : writeResult.Action === 'Update'
                                ? 'UPDATE'
                                : 'INSERT',
                    IsSuccess: !mapUpsertFailed,
                },
                request.ContextUser
            );
        }
        return writtenEntry;
    }

    // ─── Metadata & Store Resolution Helpers ─────────────────────────

    private resolveTargetEntities(
        explicitEntities?: readonly FlatFileEntityDescriptor[],
        targetEntityNames?: readonly string[],
        mappingSpec?: FlatFileMappingSpec,
        contextUser?: UserInfo,
        mode: 'preview' | 'execute' = 'preview'
    ): FlatFileEntityDescriptor[] {
        const writeTargetNamesLower = new Set<string>();
        const referencedParentNamesLower = new Set<string>();
        for (const slice of mappingSpec?.EntitySlices ?? []) {
            const lower = slice.TargetEntityName.trim().toLowerCase();
            if (lower.length > 0) {
                writeTargetNamesLower.add(lower);
            }
            for (const ref of slice.ReferenceMappings ?? []) {
                const refLower = ref.ParentEntityName.trim().toLowerCase();
                if (refLower.length > 0) {
                    referencedParentNamesLower.add(refLower);
                }
            }
        }

        if (explicitEntities && explicitEntities.length > 0) {
            const provider = this.metadataProvider ?? Metadata.Provider;
            if (contextUser && provider && Array.isArray(provider.Entities)) {
                const failClosed = provider instanceof DatabaseProviderBase;
                const liveByLower = new Map<string, EntityInfo>();
                for (const ent of provider.Entities) {
                    liveByLower.set(ent.Name.trim().toLowerCase(), ent);
                }
                const filtered: FlatFileEntityDescriptor[] = [];
                for (const desc of explicitEntities) {
                    const trimmedName = desc.Name.trim();
                    const liveEntity = liveByLower.get(trimmedName.toLowerCase());
                    if (!liveEntity) {
                        filtered.push(trimmedName === desc.Name ? desc : { ...desc, Name: trimmedName });
                        continue;
                    }
                    const lower = liveEntity.Name.trim().toLowerCase();
                    const needsWrite = mode === 'execute' && writeTargetNamesLower.has(lower);
                    const check = checkEntityAndAncestorPermissions(liveEntity, contextUser, needsWrite, failClosed);
                    if (!check.Allowed) {
                        if (mode === 'execute' && (needsWrite || referencedParentNamesLower.has(lower))) {
                            throw new Error(check.Reason);
                        }
                        continue;
                    }
                    filtered.push(liveEntity.Name === desc.Name ? desc : { ...desc, Name: liveEntity.Name });
                }
                if (mode === 'execute') {
                    // Enforce permissions for every write target and referenced parent even if omitted from explicitEntities.
                    for (const targetLower of writeTargetNamesLower) {
                        const liveTarget = liveByLower.get(targetLower);
                        if (!liveTarget) continue;
                        const check = checkEntityAndAncestorPermissions(liveTarget, contextUser, true, failClosed);
                        if (!check.Allowed) {
                            throw new Error(check.Reason);
                        }
                    }
                    for (const parentLower of referencedParentNamesLower) {
                        const liveParent = liveByLower.get(parentLower);
                        if (!liveParent) continue;
                        const check = checkEntityAndAncestorPermissions(liveParent, contextUser, false, failClosed);
                        if (!check.Allowed) {
                            throw new Error(check.Reason);
                        }
                    }
                }
                return filtered;
            }
            return explicitEntities.map(desc => {
                const trimmedName = desc.Name.trim();
                return trimmedName === desc.Name ? desc : { ...desc, Name: trimmedName };
            });
        }

        const provider = this.metadataProvider ?? Metadata.Provider;
        if (!provider || !Array.isArray(provider.Entities)) {
            return [];
        }
        const failClosed = provider instanceof DatabaseProviderBase;

        const requestedNames = new Set<string>();
        for (const name of targetEntityNames ?? []) {
            if (name.trim().length > 0) {
                requestedNames.add(name.trim().toLowerCase());
            }
        }
        for (const lower of writeTargetNamesLower) {
            requestedNames.add(lower);
        }
        for (const lower of referencedParentNamesLower) {
            requestedNames.add(lower);
        }

        let matched =
            requestedNames.size > 0
                ? provider.Entities.filter(e => requestedNames.has(e.Name.toLowerCase()))
                : provider.Entities;

        // Always enforce entity + IS-A ancestor permissions when a ContextUser is provided.
        if (contextUser) {
            matched = matched.filter(e => {
                const lower = e.Name.toLowerCase();
                if (requestedNames.size === 0) {
                    return checkEntityAndAncestorPermissions(e, contextUser, true, failClosed).Allowed;
                }
                const needsWrite = mode === 'execute' && writeTargetNamesLower.has(lower);
                const check = checkEntityAndAncestorPermissions(e, contextUser, needsWrite, failClosed);
                if (!check.Allowed) {
                    if (mode === 'execute' && (needsWrite || referencedParentNamesLower.has(lower))) {
                        throw new Error(check.Reason);
                    }
                    return false;
                }
                return true;
            });
            if (mode === 'execute') {
                const allowedLower = new Set(matched.map(e => e.Name.toLowerCase()));
                for (const slice of mappingSpec?.EntitySlices ?? []) {
                    const lower = slice.TargetEntityName.trim().toLowerCase();
                    const existsInMeta = provider.Entities.some(e => e.Name.toLowerCase() === lower);
                    if (existsInMeta && !allowedLower.has(lower)) {
                        throw new Error(
                            `Access denied: user lacks permission to access target entity '${slice.TargetEntityName}'.`
                        );
                    }
                    for (const ref of slice.ReferenceMappings ?? []) {
                        const refLower = ref.ParentEntityName.trim().toLowerCase();
                        const refExists = provider.Entities.some(e => e.Name.toLowerCase() === refLower);
                        if (refExists && !allowedLower.has(refLower)) {
                            throw new Error(
                                `Access denied: user lacks Read permission on referenced parent entity '${ref.ParentEntityName}'.`
                            );
                        }
                    }
                }
            }
        }

        return matched.map(e => BuildEntityDescriptorFromEntityInfo(e));
    }

    private async resolveSavedLayouts(
        request: FlatFilePreviewRequest
    ): Promise<FlatFileSavedLayout[]> {
        if (request.SavedLayouts) {
            return request.SavedLayouts;
        }
        if (!request.CompanyIntegrationID) {
            return [];
        }
        try {
            return await this.layoutStore.LoadLayouts(request.CompanyIntegrationID, request.ContextUser);
        } catch (error) {
            LogError(`[FlatFileImportOrchestrator] Failed to load saved layouts: ${error instanceof Error ? error.message : String(error)}`);
            return [];
        }
    }

    private async maybeEnrichWithAiSuggestions(
        request: FlatFilePreviewRequest,
        sheets: readonly FlatFileParsedSheet[],
        entities: readonly FlatFileEntityDescriptor[],
        matchedLayout: FlatFileSavedLayout | null,
        heuristicSuggestions: FlatFileColumnSuggestion[]
    ): Promise<FlatFileColumnSuggestion[]> {
        if (!this.aiSuggestionProvider || matchedLayout !== null || !request.UseAiSuggestions) {
            return heuristicSuggestions;
        }

        const payload = BuildAiColumnMappingPromptPayload(sheets, entities);
        let rawAiOutput: string;
        try {
            rawAiOutput = await this.aiSuggestionProvider(payload, request.ContextUser);
        } catch (err) {
            LogError(
                `[FlatFileImportOrchestrator] AI suggestion provider failed; falling back to heuristics: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return heuristicSuggestions;
        }
        const aiSuggestions = ParseAiColumnMappingSuggestions(rawAiOutput, sheets, entities);
        if (aiSuggestions.length === 0) {
            return heuristicSuggestions;
        }

        const aiKeys = new Set(
            aiSuggestions.map(
                s =>
                    `${BuildFlatFileSheetKey(s.SourceFileName ?? '', s.SourceSheetName ?? '')}::${s.SourceColumn.toLowerCase()}`
            )
        );
        const remainingHeuristics = heuristicSuggestions.filter(
            h =>
                !aiKeys.has(
                    `${BuildFlatFileSheetKey(h.SourceFileName ?? '', h.SourceSheetName ?? '')}::${h.SourceColumn.toLowerCase()}`
                )
        );
        return [...aiSuggestions, ...remainingHeuristics];
    }

    private async loadExistingParentKeysForPreview(
        request: FlatFilePreviewRequest,
        spec: FlatFileMappingSpec,
        sheets: readonly FlatFileParsedSheet[],
        entities: readonly FlatFileEntityDescriptor[],
        hasMetadataCatalog: boolean
    ): Promise<Map<string, Set<string>>> {
        const merged = new Map<string, Set<string>>();
        if (request.ExistingParentKeysByEntity) {
            for (const [entityName, keys] of request.ExistingParentKeysByEntity.entries()) {
                const lower = entityName.trim().toLowerCase();
                const set = merged.get(lower) ?? new Set<string>();
                for (const key of keys) {
                    set.add(key);
                }
                merged.set(lower, set);
            }
        }
        if (!request.CompanyIntegrationID) {
            return merged;
        }

        const entityByNameLower = indexEntityDescriptorsByName(entities);
        const targetExternalIdsByEntity = collectBatchExternalIdsByEntity(spec, sheets);
        const parentNames = collectReferencedParentEntityNames(spec);
        for (const parentName of parentNames) {
            const trimmedParent = parentName.trim();
            const lower = trimmedParent.toLowerCase();
            if (!lower) continue;
            const desc = entityByNameLower.get(lower);
            // Whenever a metadata catalog exists (even if permission-filtering removed every entity),
            // skip parent entities absent from the permitted descriptors so preview cannot probe denied record maps.
            if (hasMetadataCatalog && !desc) {
                continue;
            }
            const existing = await this.recordMapStore.LoadByEntity(
                request.CompanyIntegrationID,
                desc?.Name ?? trimmedParent,
                desc?.ID,
                request.ContextUser,
                {
                    SkipContentHashHydration: true,
                    TargetExternalIDs: targetExternalIdsByEntity.get(lower),
                }
            );
            const set = merged.get(lower) ?? new Set<string>();
            for (const extKey of existing.keys()) {
                set.add(extKey);
            }
            merged.set(lower, set);
        }
        return merged;
    }

    private async loadAllEntityRecordMaps(
        companyIntegrationID: string,
        spec: FlatFileMappingSpec,
        sheets: readonly FlatFileParsedSheet[],
        entityByNameLower: ReadonlyMap<string, FlatFileEntityDescriptor>,
        contextUser: UserInfo,
        dryRunOnly: boolean
    ): Promise<Map<string, Map<string, FlatFileExistingRecordMapEntry>>> {
        const namesByLower = new Map<string, string>();
        const targetSliceEntitiesLower = new Set<string>();
        for (const slice of spec.EntitySlices) {
            const trimmedTarget = slice.TargetEntityName.trim();
            const targetLower = trimmedTarget.toLowerCase();
            if (targetLower.length > 0) {
                if (!namesByLower.has(targetLower)) {
                    namesByLower.set(targetLower, trimmedTarget);
                }
                targetSliceEntitiesLower.add(targetLower);
            }
            for (const ref of slice.ReferenceMappings ?? []) {
                const trimmedParent = ref.ParentEntityName.trim();
                const parentLower = trimmedParent.toLowerCase();
                if (parentLower.length > 0 && !namesByLower.has(parentLower)) {
                    namesByLower.set(parentLower, trimmedParent);
                }
            }
        }

        const targetExternalIdsByEntity = collectBatchExternalIdsByEntity(spec, sheets);
        const result = new Map<string, Map<string, FlatFileExistingRecordMapEntry>>();
        for (const [lower, trimmedName] of namesByLower.entries()) {
            const desc = entityByNameLower.get(lower);
            const isWriteTarget = targetSliceEntitiesLower.has(lower);
            const loaded = await this.recordMapStore.LoadByEntity(
                companyIntegrationID,
                desc?.Name ?? trimmedName,
                desc?.ID,
                contextUser,
                {
                    SkipContentHashHydration: dryRunOnly || !isWriteTarget,
                    TargetExternalIDs: targetExternalIdsByEntity.get(lower),
                }
            );
            result.set(lower, loaded);
        }
        return result;
    }

    private async maybePersistSavedLayout(
        request: FlatFileImportRequest,
        sheets: readonly FlatFileParsedSheet[],
        success: boolean
    ): Promise<{ LayoutSaved: boolean; EntityMapSyncSucceeded?: boolean; EntityMapSyncError?: string }> {
        const shouldSave = request.SaveLayoutForReuse ?? request.MappingSpec.SaveLayoutForReuse ?? false;
        if (!shouldSave || !success || !request.CompanyIntegrationID) {
            return { LayoutSaved: false };
        }
        // Anchor saved-layout FingerprintHash and LayoutID to the sheets actually referenced by EntitySlices
        // so unmapped worksheets (e.g. a workbook 'Summary' tab) never break saved-layout matching on future uploads.
        const mappedSheets = selectSheetsReferencedByMappingSpec(sheets, request.MappingSpec);
        const anchorSheets = mappedSheets.length > 0 ? mappedSheets : sheets;
        const primarySheet = anchorSheets[0];
        const primaryHash = request.MappingSpec.LayoutFingerprintHash || primarySheet?.Fingerprint.Hash || '';
        // Hash ALL sorted anchor sheet fingerprints via SHA-256 so multi-sheet layouts sharing sheets[0] or differing in sheets 3+ get unique LayoutIDs.
        const multiSheetId =
            anchorSheets.length > 1
                ? `multi-${createHash('sha256')
                      .update(anchorSheets.map(s => s.Fingerprint.Hash).sort().join('|'))
                      .digest('hex')
                      .slice(0, 32)}`
                : primaryHash || `layout-${Date.now()}`;
        const layout: FlatFileSavedLayout = {
            LayoutID: multiSheetId,
            Name: request.MappingSpec.Name,
            CompanyIntegrationID: request.CompanyIntegrationID,
            FingerprintHash: primaryHash,
            NormalizedHeaders: primarySheet?.Fingerprint.NormalizedHeaders ?? [],
            MappingSpec: request.MappingSpec,
            UpdatedAt: new Date().toISOString(),
            UsageCount: 1,
            CreatedByUserID: request.ContextUser.ID,
            UpdatedByUserID: request.ContextUser.ID,
        };
        let persistedLayout = layout;
        try {
            const saved = await this.layoutStore.SaveLayout(request.CompanyIntegrationID, layout, request.ContextUser);
            if (saved) {
                persistedLayout = saved;
            }
        } catch (err) {
            LogError(
                `[FlatFileImportOrchestrator] Import succeeded, but failed to persist saved layout '${layout.Name}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return { LayoutSaved: false };
        }
        const syncTarget =
            this.entityMapSyncer ??
            (!this.hasCustomLayoutStore
                ? async (ciId: string, savedLayout: FlatFileSavedLayout, user: UserInfo) =>
                      SyncFlatFileLayoutToEntityMaps(
                          ciId,
                          savedLayout,
                          user,
                          this.metadataProvider,
                          resolveRunViewProvider(this.runViewProvider, this.metadataProvider)
                      )
                : undefined);
        if (syncTarget) {
            try {
                await syncTarget(request.CompanyIntegrationID, persistedLayout, request.ContextUser);
                return { LayoutSaved: true, EntityMapSyncSucceeded: true };
            } catch (err) {
                const syncMsg = err instanceof Error ? err.message : String(err);
                LogError(
                    `[FlatFileImportOrchestrator] Failed to sync layout to EntityMaps/FieldMaps: ${syncMsg}`
                );
                return {
                    LayoutSaved: true,
                    EntityMapSyncSucceeded: false,
                    EntityMapSyncError: syncMsg,
                };
            }
        }
        return { LayoutSaved: true };
    }

    // ─── Default Live MJ Persistence Implementations ─────────────────

    private async defaultWriteRecord(
        input: FlatFileRecordWriteInput
    ): Promise<FlatFileRecordWriteResult> {
        const md = this.metadataProvider ?? new Metadata();
        const entity = await md.GetEntityObject<BaseEntity>(input.EntityName, input.ContextUser);
        if (!entity) {
            return {
                Success: false,
                Action: 'Create',
                ErrorMessage: `Could not instantiate entity '${input.EntityName}'.`,
            };
        }

        let isUpdate = false;
        if (input.ExistingMJRecordID) {
            const compositeKey = buildCompositeKeyFromRecordId(entity, input.ExistingMJRecordID);
            const loaded = await entity.InnerLoad(compositeKey);
            if (loaded) {
                isUpdate = true;
            } else {
                // InnerLoad calls init() on unsaved entities; restore defaults and PK generation before recreating.
                entity.NewRecord();
            }
        }

        const payload = prepareEntitySetManyPayload(entity, input.MappedFields, isUpdate);
        try {
            entity.SetMany(payload, false);
        } catch (setErr) {
            return {
                Success: false,
                Action: isUpdate ? 'Update' : 'Create',
                ErrorMessage: setErr instanceof Error ? setErr.message : String(setErr),
            };
        }

        // Footprint-clean skip on standard MJ entities without __mj_integration_ContentHash:
        // if nothing actually changed after applying business fields, skip Save() and report 'Skip'.
        if (isUpdate && entity.Dirty === false) {
            return {
                Success: true,
                MJRecordID: serializeEntityRecordId(entity, input.ExistingMJRecordID),
                Action: 'Skip',
            };
        }

        if (entity.GetFieldByName(CONTENT_HASH_COLUMN)) {
            entity.SetMany({ [CONTENT_HASH_COLUMN]: input.ContentHash }, false);
        }

        // Atomic record + record-map write via DatabaseProviderBase.BeginEntityTransaction() when using default
        // persistence on a live DatabaseProviderBase. Unlike TransactionGroup, BeginEntityTransaction supports
        // IS-A child chains (savepoint nesting), HasCompanions entities, auto-increment PKs, and composite PKs
        // atomically across both SQL Server and PostgreSQL.
        const dbProvider = !this.hasCustomRecordMapStore
            ? resolveDatabaseProvider(this.metadataProvider, this.runViewProvider)
            : null;
        const canAtomicMapWrite =
            Boolean(dbProvider) &&
            dbProvider?.SupportsEntityTransactions !== false &&
            typeof dbProvider?.BeginEntityTransaction === 'function' &&
            (!entity.ProviderToUse || Object.is(entity.ProviderToUse, dbProvider)) &&
            Boolean(input.CompanyIntegrationID) &&
            Boolean(input.EntityID) &&
            input.ExternalID.trim().length > 0;

        if (canAtomicMapWrite && dbProvider && input.CompanyIntegrationID && input.EntityID) {
            const atomicResult = await this.writeEntityAndRecordMapAtomically(
                dbProvider,
                entity,
                input,
                isUpdate
            );
            if (atomicResult) {
                return atomicResult;
            }
        }

        const saved = await entity.Save();
        if (!saved) {
            const detail = entity.LatestResult?.CompleteMessage ?? 'Entity save returned false.';
            return {
                Success: false,
                Action: isUpdate ? 'Update' : 'Create',
                ErrorMessage: detail,
            };
        }

        const recordId = serializeEntityRecordId(entity, isUpdate ? input.ExistingMJRecordID : undefined);
        return {
            Success: true,
            MJRecordID: recordId,
            Action: isUpdate ? 'Update' : 'Create',
        };
    }

    private async writeEntityAndRecordMapAtomically(
        dbProvider: DatabaseProviderBase,
        entity: BaseEntity,
        input: FlatFileRecordWriteInput,
        isUpdate: boolean
    ): Promise<FlatFileRecordWriteResult | null> {
        const companyIntegrationID = input.CompanyIntegrationID!;
        const entityID = input.EntityID!;
        const txScope = await dbProvider.BeginEntityTransaction();
        const safeRollback = async (): Promise<void> => {
            try {
                await txScope.Rollback();
            } catch (rollbackErr) {
                LogError(
                    `[FlatFileImportOrchestrator] Rollback failed after atomic write error for '${input.EntityName}': ${
                        rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                    }`
                );
            }
        };

        try {
            const savedEntity = await entity.Save();
            if (!savedEntity) {
                await safeRollback();
                const detail = entity.LatestResult?.CompleteMessage ?? 'Entity validation/save failed.';
                return {
                    Success: false,
                    Action: isUpdate ? 'Update' : 'Create',
                    ErrorMessage: detail,
                };
            }

            const recordId = serializeEntityRecordId(entity, isUpdate ? input.ExistingMJRecordID : undefined);
            if (!recordId) {
                await safeRollback();
                return {
                    Success: false,
                    Action: isUpdate ? 'Update' : 'Create',
                    ErrorMessage: `Entity '${input.EntityName}' saved without a serializable primary key.`,
                };
            }

            // Use dbProvider directly for BOTH RunView and GetEntityObject so every read/write shares
            // the same transaction connection (never split across distinct providers).
            let mapEntity: MJCompanyIntegrationRecordMapEntity | null = null;
            let loadedExistingMap = false;

            const trimmedRecordMapId = input.ExistingRecordMapID?.trim();
            if (trimmedRecordMapId && IsUuidString(trimmedRecordMapId)) {
                const candidate = await dbProvider.GetEntityObject<MJCompanyIntegrationRecordMapEntity>(
                    'MJ: Company Integration Record Maps',
                    input.ContextUser
                );
                if (
                    candidate &&
                    (await candidate.Load(trimmedRecordMapId)) &&
                    UUIDsEqual(candidate.CompanyIntegrationID, companyIntegrationID) &&
                    UUIDsEqual(candidate.EntityID, entityID) &&
                    (candidate.ExternalSystemRecordID ?? '').trim().toLowerCase() === input.ExternalID.trim().toLowerCase()
                ) {
                    mapEntity = candidate;
                    loadedExistingMap = true;
                }
            }

            if (!loadedExistingMap) {
                const rv = new RunView(dbProvider);
                const filter = buildSingleRecordMapFilter(dbProvider, companyIntegrationID, entityID, input.ExternalID);
                const existingMapView = await rv.RunView<MJCompanyIntegrationRecordMapEntity>(
                    {
                        EntityName: 'MJ: Company Integration Record Maps',
                        ExtraFilter: filter,
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    input.ContextUser
                );
                if (!existingMapView.Success) {
                    await safeRollback();
                    return {
                        Success: false,
                        Action: isUpdate ? 'Update' : 'Create',
                        ErrorMessage: `Failed to query record map inside atomic transaction: ${existingMapView.ErrorMessage ?? 'unknown error'}`,
                    };
                }

                if (existingMapView.Results.length > 0) {
                    mapEntity = existingMapView.Results[0];
                    loadedExistingMap = true;
                } else {
                    mapEntity = await dbProvider.GetEntityObject<MJCompanyIntegrationRecordMapEntity>(
                        'MJ: Company Integration Record Maps',
                        input.ContextUser
                    );
                }
            }

            if (!mapEntity) {
                await safeRollback();
                return {
                    Success: false,
                    Action: isUpdate ? 'Update' : 'Create',
                    ErrorMessage: `Could not instantiate 'MJ: Company Integration Record Maps' inside atomic transaction.`,
                };
            }

            if (!loadedExistingMap) {
                mapEntity.CompanyIntegrationID = companyIntegrationID;
                mapEntity.EntityID = entityID;
                mapEntity.ExternalSystemRecordID = input.ExternalID;
                mapEntity.Origin = isUpdate ? 'Adopted' : 'Created';
            }
            mapEntity.EntityRecordID = recordId;

            const savedMap = await mapEntity.Save();
            if (!savedMap) {
                await safeRollback();
                const detail = mapEntity.LatestResult?.CompleteMessage ?? 'Record map save failed.';
                return {
                    Success: false,
                    Action: isUpdate ? 'Update' : 'Create',
                    ErrorMessage: detail,
                };
            }

            await txScope.Commit();
            return {
                Success: true,
                MJRecordID: recordId,
                Action: isUpdate ? 'Update' : 'Create',
                RecordMapPersisted: true,
                RecordMapID: mapEntity.ID,
            };
        } catch (err) {
            await safeRollback();
            throw err;
        }
    }

    private createDefaultRecordMapStore(): FlatFileRecordMapStore {
        return {
            LoadByEntity: async (companyIntegrationID, _entityName, entityID, contextUser, options) => {
                const map = new Map<string, FlatFileExistingRecordMapEntry>();
                if (!companyIntegrationID || !entityID) {
                    return map;
                }
                const dbProvider = resolveDatabaseProvider(this.metadataProvider, this.runViewProvider);
                const rv = new RunView(resolveRunViewProvider(this.runViewProvider, this.metadataProvider));

                // When scoped external IDs are known and empty, no existing rows can match — avoid a full-table scan.
                const targetIds = options?.TargetExternalIDs ? Array.from(options.TargetExternalIDs) : null;
                if (targetIds && targetIds.length === 0) {
                    return map;
                }

                // When scoped external IDs fit within RecordMapBatch's chunk ceiling, read only the needed map
                // rows in bounded chunks instead of scanning the entire table.
                if (
                    dbProvider &&
                    targetIds &&
                    targetIds.length > 0 &&
                    targetIds.length <= RecordMapBatch.CHUNK_SIZE_CEILING
                ) {
                    const isPostgres = dbProvider.Dialect.PlatformKey === 'postgresql';
                    const q = dbProvider.Dialect;
                    const baseFilter = isPostgres
                        ? buildRecordMapFilter(dbProvider, companyIntegrationID, entityID)
                        : '';

                    for (let i = 0; i < targetIds.length; i += RecordMapBatch.ChunkSize) {
                        const chunk = targetIds.slice(i, i + RecordMapBatch.ChunkSize);
                        const chunkRes = isPostgres
                            ? await rv.RunView<{
                                  ID: string;
                                  ExternalSystemRecordID: string;
                                  EntityRecordID: string;
                              }>(
                                  {
                                      EntityName: 'MJ: Company Integration Record Maps',
                                      ExtraFilter:
                                          `${baseFilter} AND LOWER(${q.QuoteIdentifier('ExternalSystemRecordID')}) IN ` +
                                          `(${chunk.map(id => QuoteTextLiteral(id.toLowerCase(), q)).join(',')})`,
                                      Fields: ['ID', 'ExternalSystemRecordID', 'EntityRecordID'],
                                      IgnoreMaxRows: true,
                                      SkipTotalRowCount: true,
                                      ResultType: 'simple',
                                      BypassCache: true,
                                  },
                                  contextUser
                              )
                            : await RecordMapBatch.ReadChunk(
                                  rv,
                                  q,
                                  companyIntegrationID,
                                  entityID,
                                  chunk,
                                  contextUser
                              );
                        if (!chunkRes.Success) {
                            throw new Error(
                                `Failed to load record maps: ${chunkRes.ErrorMessage ?? 'unknown error'}`
                            );
                        }
                        for (const row of chunkRes.Results) {
                            const key = row.ExternalSystemRecordID.trim().toLowerCase();
                            if (key.length > 0 && !map.has(key)) {
                                map.set(key, {
                                    EntityRecordID: row.EntityRecordID,
                                    ExternalSystemRecordID: row.ExternalSystemRecordID,
                                    RecordMapID: row.ID,
                                });
                            }
                        }
                    }
                } else {
                    const filter = buildRecordMapFilter(dbProvider, companyIntegrationID, entityID);
                    let startRow = 0;
                    while (true) {
                        const viewResult = await rv.RunView<{
                            ID?: string;
                            ExternalSystemRecordID: string;
                            EntityRecordID: string;
                        }>(
                            {
                                EntityName: 'MJ: Company Integration Record Maps',
                                ExtraFilter: filter,
                                OrderBy: 'ID ASC',
                                Fields: ['ID', 'ExternalSystemRecordID', 'EntityRecordID'],
                                StartRow: startRow,
                                MaxRows: RECORD_MAP_LOAD_PAGE_SIZE,
                                SkipTotalRowCount: true,
                                ResultType: 'simple',
                                BypassCache: true,
                            },
                            contextUser
                        );
                        if (!viewResult.Success) {
                            throw new Error(
                                `Failed to load record maps: ${viewResult.ErrorMessage ?? 'unknown error'}`
                            );
                        }
                        for (const row of viewResult.Results) {
                            const key = row.ExternalSystemRecordID.trim().toLowerCase();
                            if (key.length > 0 && !map.has(key)) {
                                map.set(key, {
                                    EntityRecordID: row.EntityRecordID,
                                    ExternalSystemRecordID: row.ExternalSystemRecordID,
                                    RecordMapID: row.ID,
                                });
                            }
                        }
                        if (viewResult.Results.length < RECORD_MAP_LOAD_PAGE_SIZE) {
                            break;
                        }
                        startRow += viewResult.Results.length;
                    }
                }

                if (map.size > 0 && !options?.SkipContentHashHydration) {
                    await hydrateContentHashesFromTargetEntity(
                        this.metadataProvider ?? Metadata.Provider,
                        resolveRunViewProvider(this.runViewProvider, this.metadataProvider),
                        entityID,
                        map,
                        contextUser,
                        options?.TargetExternalIDs
                    );
                }
                return map;
            },
            Upsert: async (entry, contextUser) => {
                if (!entry.CompanyIntegrationID || !entry.EntityID) {
                    throw new Error(
                        `Cannot persist Company Integration Record Map for '${entry.EntityName}' ('${entry.ExternalSystemRecordID}'): missing CompanyIntegrationID or EntityID.`
                    );
                }
                const dbProvider = resolveDatabaseProvider(this.metadataProvider, this.runViewProvider);
                const rv = new RunView(resolveRunViewProvider(this.runViewProvider, this.metadataProvider));
                const filter = buildSingleRecordMapFilter(
                    dbProvider,
                    entry.CompanyIntegrationID,
                    entry.EntityID,
                    entry.ExternalSystemRecordID
                );
                const existing = await rv.RunView<MJCompanyIntegrationRecordMapEntity>(
                    {
                        EntityName: 'MJ: Company Integration Record Maps',
                        ExtraFilter: filter,
                        MaxRows: 1,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    contextUser
                );
                if (!existing.Success) {
                    throw new Error(
                        `Failed to query record map: ${existing.ErrorMessage ?? 'unknown error'}`
                    );
                }

                let mapEntity: MJCompanyIntegrationRecordMapEntity;
                if (existing.Results.length > 0) {
                    mapEntity = existing.Results[0];
                } else {
                    const md = this.metadataProvider ?? new Metadata();
                    const created = await md.GetEntityObject<MJCompanyIntegrationRecordMapEntity>(
                        'MJ: Company Integration Record Maps',
                        contextUser
                    );
                    if (!created) {
                        throw new Error(`Could not instantiate 'MJ: Company Integration Record Maps'.`);
                    }
                    mapEntity = created;
                    mapEntity.CompanyIntegrationID = entry.CompanyIntegrationID;
                    mapEntity.EntityID = entry.EntityID;
                    mapEntity.ExternalSystemRecordID = entry.ExternalSystemRecordID;
                    mapEntity.Origin = entry.Origin;
                }
                mapEntity.EntityRecordID = entry.EntityRecordID;
                const saved = await mapEntity.Save();
                if (!saved) {
                    throw new Error(
                        `Failed to save Company Integration Record Map: ${mapEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`
                    );
                }
            },
        };
    }

    private createDefaultLayoutStore(): FlatFileLayoutStore {
        return {
            LoadLayouts: async (companyIntegrationID, contextUser) => {
                const md = this.metadataProvider ?? new Metadata();
                const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>(
                    'MJ: Company Integrations',
                    contextUser
                );
                if (!ci) {
                    return [];
                }
                const loaded = await ci.Load(companyIntegrationID);
                if (!loaded) {
                    return [];
                }
                return ReadSavedFlatFileLayouts(ci.Configuration);
            },
            SaveLayout: async (companyIntegrationID, layout, contextUser) => {
                let persistedLayout = layout;
                await runSerializedByKey(layoutSaveQueues, companyIntegrationID.toLowerCase(), async () => {
                    const md = this.metadataProvider ?? new Metadata();
                    const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>(
                        'MJ: Company Integrations',
                        contextUser
                    );
                    if (!ci) {
                        throw new Error(`Could not instantiate 'MJ: Company Integrations' to save layout.`);
                    }
                    const loaded = await ci.Load(companyIntegrationID);
                    if (!loaded) {
                        throw new Error(`CompanyIntegration '${companyIntegrationID}' could not be loaded to save layout.`);
                    }
                    const upserted = upsertSavedFlatFileLayoutInternal(ci.Configuration, layout);
                    ci.Configuration = upserted.ConfigJson;
                    const saved = await ci.Save();
                    if (!saved) {
                        throw new Error(
                            `Failed to save flat-file layout on CompanyIntegration: ${ci.LatestResult?.CompleteMessage ?? 'unknown error'}`
                        );
                    }
                    persistedLayout = upserted.PersistedLayout;
                });
                return persistedLayout;
            },
        };
    }
}

/** Maximum lost-run tombstones retained per logger instance to bound memory in long-lived worker processes. */
const MAX_LOST_RUN_TOMBSTONES = 1000;

/** Prefix marking JSON-encoded composite primary key tuples that contain '|' or this prefix verbatim. */
const ESCAPED_COMPOSITE_PK_PREFIX = 'ffck:';

/**
 * Creates a live MJ `FlatFileRunLogger` backed by `MJ: Company Integration Runs`,
 * `MJ: Company Integration Run Details`, and MJ's atomic {@link RunOwnershipService}
 * (when backed by a live `DatabaseProviderBase`, falling back cleanly to fenced entity saves
 * on non-DB unit test providers).
 */
export function CreateMJFlatFileRunLogger(
    provider?: IMetadataProvider,
    runViewProvider?: IRunViewProvider
): FlatFileRunLogger {
    const ownerTokenByRunId = new Map<string, string>();
    const ownershipByRunId = new Map<string, RunOwnershipService>();
    const lostRuns = new Set<string>();
    const cancelledRuns = new Set<string>();
    const leaseMinutes = Math.max(
        RunOwnershipService.DEFAULT_LEASE_MINUTES,
        Math.ceil(FLAT_FILE_RUN_LEASE_MS / 60_000)
    );

    const resolveDbProvider = (): DatabaseProviderBase | null => {
        return resolveDatabaseProvider(provider, runViewProvider) ?? null;
    };

    const stopRunHeartbeat = (runID: string): void => {
        const ownership = ownershipByRunId.get(runID);
        ownership?.StopHeartbeat();
        ownershipByRunId.delete(runID);
        ownerTokenByRunId.delete(runID);
        cancelledRuns.delete(runID);
    };

    const markRunLost = (runID: string): void => {
        stopRunHeartbeat(runID);
        if (lostRuns.has(runID)) {
            lostRuns.delete(runID);
        }
        lostRuns.add(runID);
        if (lostRuns.size > MAX_LOST_RUN_TOMBSTONES) {
            const oldest = lostRuns.values().next().value;
            if (oldest !== undefined) {
                lostRuns.delete(oldest);
            }
        }
    };

    return {
        CheckActiveRun: async (companyIntegrationID, contextUser, excludeRunID) => {
            const rvProvider = resolveRunViewProvider(runViewProvider, provider);
            const dbProv = resolveDbProvider();
            if (!rvProvider && !dbProv) {
                return null;
            }
            const rv = new RunView(rvProvider);
            const ciCol = dbProv ? dbProv.Dialect.QuoteIdentifier('CompanyIntegrationID') : 'CompanyIntegrationID';
            const statusCol = dbProv ? dbProv.Dialect.QuoteIdentifier('Status') : 'Status';
            const ciLit = dbProv
                ? dbProv.Dialect.QuoteStringLiteral(companyIntegrationID)
                : `'${EscapeSQLString(companyIntegrationID)}'`;
            const idCol = dbProv ? dbProv.Dialect.QuoteIdentifier('ID') : 'ID';
            const excludeClause =
                excludeRunID && excludeRunID.trim().length > 0
                    ? ` AND ${idCol} <> ${
                          dbProv
                              ? dbProv.Dialect.QuoteStringLiteral(excludeRunID)
                              : `'${EscapeSQLString(excludeRunID)}'`
                      }`
                    : '';

            let extraFilter: string;
            if (dbProv) {
                const ownerCol = dbProv.Dialect.QuoteIdentifier('OwnerToken');
                const leaseCol = dbProv.Dialect.QuoteIdentifier('LeaseExpiresAt');
                const nowExpr =
                    typeof dbProv.Dialect.CurrentTimestampInstant === 'function'
                        ? dbProv.Dialect.CurrentTimestampInstant()
                        : dbProv.Dialect.CurrentTimestampUTC();
                extraFilter =
                    `${ciCol} = ${ciLit} AND ${statusCol} = 'In Progress'` +
                    ` AND ${ownerCol} IS NOT NULL AND ${leaseCol} IS NOT NULL` +
                    ` AND ${leaseCol} >= ${nowExpr}${excludeClause}`;
            } else {
                extraFilter = `${ciCol} = ${ciLit} AND ${statusCol} = 'In Progress'${excludeClause}`;
            }

            const res = await rv.RunView<{
                ID: string;
                OwnerToken?: string | null;
                LeaseExpiresAt?: string | Date | null;
            }>(
                {
                    EntityName: 'MJ: Company Integration Runs',
                    ExtraFilter: extraFilter,
                    OrderBy: 'StartedAt DESC',
                    Fields: ['ID', 'OwnerToken', 'LeaseExpiresAt'],
                    MaxRows: dbProv ? 1 : 25,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser
            );
            if (!res.Success) {
                throw new Error(
                    `Failed to verify active integration runs for '${companyIntegrationID}': ${res.ErrorMessage ?? 'unknown error'}`
                );
            }
            if (dbProv) {
                return res.Results[0]?.ID ?? null;
            }
            const nowMs = Date.now();
            for (const row of res.Results) {
                if (excludeRunID && identifiersEqual(row.ID, excludeRunID)) {
                    continue;
                }
                if (
                    row.OwnerToken != null &&
                    row.LeaseExpiresAt != null &&
                    new Date(row.LeaseExpiresAt).getTime() >= nowMs
                ) {
                    return row.ID;
                }
            }
            return null;
        },
        ValidateRetryRun: async (companyIntegrationID, retryOfRunID, externalKeySignature, contextUser) => {
            const md = provider ?? new Metadata();
            const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
                'MJ: Company Integration Runs',
                contextUser
            );
            if (!run) {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Could not load Company Integration Run '${retryOfRunID}' to validate retry.`
                );
            }
            let loaded = false;
            try {
                loaded = await run.Load(retryOfRunID);
            } catch {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Retry run '${retryOfRunID}' could not be loaded or is not accessible for Company Integration '${companyIntegrationID}'.`
                );
            }
            if (!loaded || !UUIDsEqual(run.CompanyIntegrationID, companyIntegrationID)) {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Retry run '${retryOfRunID}' was not found for Company Integration '${companyIntegrationID}'.`
                );
            }
            const statusLower = (run.Status ?? '').trim().toLowerCase();
            if (statusLower !== 'failed' && statusLower !== 'cancelled' && statusLower !== 'canceled') {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Run '${retryOfRunID}' has status '${run.Status}' and cannot be retried. Only Failed or Cancelled runs can be retried.`
                );
            }
            if (!run.ConfigData || run.ConfigData.trim().length === 0) {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Run '${retryOfRunID}' is not a direct flat-file import run (missing ConfigData metadata) and cannot be retried via flat-file import.`
                );
            }
            let parsed: unknown;
            try {
                parsed = JSON.parse(run.ConfigData);
            } catch {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Retry run '${retryOfRunID}' has malformed ConfigData metadata and cannot be safely retried.`
                );
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Retry run '${retryOfRunID}' has invalid ConfigData metadata and cannot be safely retried.`
                );
            }
            const obj = parsed as Record<string, unknown>;
            const runType = typeof obj['RunType'] === 'string' ? obj['RunType'].trim() : '';
            if (runType !== FLAT_FILE_DIRECT_RUN_TYPE) {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Run '${retryOfRunID}' is not a direct flat-file import run (RunType='${runType || 'none'}') and cannot be retried via flat-file import.`
                );
            }
            const priorKeySig =
                typeof obj['ExternalKeySignature'] === 'string'
                    ? obj['ExternalKeySignature']
                    : null;
            if (externalKeySignature && priorKeySig && priorKeySig !== externalKeySignature) {
                throw new FlatFileRetryValidationError(
                    retryOfRunID,
                    `Retry mapping changed ExternalKeyColumns or row-expansion suffix relative to run '${retryOfRunID}'. Restore the original key columns or run a fresh import to avoid duplicate records.`
                );
            }
        },
        StartRun: async (info, contextUser) => {
            const md = provider ?? new Metadata();
            const dbProv = resolveDbProvider();
            const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
                'MJ: Company Integration Runs',
                contextUser
            );
            if (!run) {
                throw new Error(`Could not instantiate 'MJ: Company Integration Runs'.`);
            }
            const now = new Date();
            run.CompanyIntegrationID = info.CompanyIntegrationID;
            run.RunByUserID = contextUser.ID;
            run.StartedAt = now;
            run.TotalRecords = info.TotalPlannedRecords;
            run.Status = 'In Progress';
            // Tag RunType in ConfigData so IntegrationEngine.ResumeOrphanedSyncs marks lapsed direct upload runs Failed instead of adopting them.
            run.ConfigData = JSON.stringify({
                RunType: FLAT_FILE_DIRECT_RUN_TYPE,
                LayoutName: info.LayoutName,
                RetryOfRunID: info.RetryOfRunID ?? null,
                MappingSignature: info.MappingSignature ?? null,
                ExternalKeySignature: info.ExternalKeySignature ?? null,
            });

            if (dbProv) {
                // Leave OwnerToken/LeaseExpiresAt null until RunOwnershipService.Claim() atomically claims & bumps FenceToken.
                run.OwnerToken = null;
                run.HeartbeatAt = now;
                run.LeaseExpiresAt = null;
                const saved = await run.Save();
                if (!saved) {
                    throw new Error(
                        `Failed to create integration run record: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`
                    );
                }
                const ownership = new RunOwnershipService(dbProv, run.ID, leaseMinutes, contextUser);
                let claimed = false;
                let claimErr: unknown;
                try {
                    claimed = await ownership.Claim();
                } catch (err) {
                    claimErr = err;
                }
                if (!claimed) {
                    // Best-effort mark the unclaimed run Failed so it does not linger in 'In Progress' state.
                    try {
                        run.Status = 'Failed';
                        run.EndedAt = new Date();
                        run.Comments = 'Failed to acquire atomic run ownership lease on startup.';
                        await run.Save();
                    } catch {
                        // Best-effort cleanup only.
                    }
                    if (claimErr) {
                        throw claimErr;
                    }
                    throw new FlatFileRunOwnershipLostError(
                        `Failed to atomically claim newly created run '${run.ID}' via RunOwnershipService.`
                    );
                }
                lostRuns.delete(run.ID);
                cancelledRuns.delete(run.ID);
                ownershipByRunId.set(run.ID, ownership);
                ownerTokenByRunId.set(run.ID, ownership.OwnerToken);
                ownership.StartHeartbeat({
                    onLost: () => {
                        markRunLost(run.ID);
                    },
                    onCancelRequested: () => {
                        cancelledRuns.add(run.ID);
                    },
                });
                return run.ID;
            }

            const ownerToken = randomUUID();
            run.OwnerToken = ownerToken;
            run.HeartbeatAt = now;
            run.LeaseExpiresAt = new Date(now.getTime() + FLAT_FILE_RUN_LEASE_MS);
            const saved = await run.Save();
            if (!saved) {
                throw new Error(
                    `Failed to create integration run record: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
            lostRuns.delete(run.ID);
            cancelledRuns.delete(run.ID);
            ownerTokenByRunId.set(run.ID, ownerToken);
            return run.ID;
        },
        RenewLease: async (runID, contextUser) => {
            if (lostRuns.has(runID)) {
                stopRunHeartbeat(runID);
                return { OwnershipLost: true };
            }
            if (cancelledRuns.has(runID)) {
                return { CancelRequested: true };
            }
            const ownership = ownershipByRunId.get(runID);
            if (ownership) {
                const res = await ownership.Renew();
                if (!res.Renewed) {
                    markRunLost(runID);
                    return { OwnershipLost: true };
                }
                if (res.CancelRequested) {
                    cancelledRuns.add(runID);
                    return { CancelRequested: true };
                }
                return undefined;
            }
            const expectedToken = ownerTokenByRunId.get(runID);
            if (!expectedToken) {
                markRunLost(runID);
                return { OwnershipLost: true };
            }
            const md = provider ?? new Metadata();
            const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
                'MJ: Company Integration Runs',
                contextUser
            );
            if (!run) {
                return;
            }
            const loaded = await run.Load(runID);
            if (
                !loaded ||
                run.Status !== 'In Progress' ||
                !run.OwnerToken ||
                !UUIDsEqual(run.OwnerToken, expectedToken)
            ) {
                markRunLost(runID);
                return { OwnershipLost: true };
            }
            if (run.CancelRequestedAt != null) {
                return { CancelRequested: true };
            }
            const now = new Date();
            run.HeartbeatAt = now;
            run.LeaseExpiresAt = new Date(now.getTime() + FLAT_FILE_RUN_LEASE_MS);
            const saved = await run.Save();
            if (!saved) {
                LogError(
                    `[FlatFileImportOrchestrator] Failed to renew lease for run '${runID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
            return undefined;
        },
        HasLocalAbortSignal: runID => {
            if (lostRuns.has(runID)) {
                stopRunHeartbeat(runID);
                return { OwnershipLost: true, CancelRequested: false };
            }
            return {
                OwnershipLost: false,
                CancelRequested: cancelledRuns.has(runID),
            };
        },
        ReleaseLocalResources: runID => {
            stopRunHeartbeat(runID);
        },
        CheckOwnership: async (runID, _contextUser) => {
            if (lostRuns.has(runID)) {
                stopRunHeartbeat(runID);
                return { Owned: false, CancelRequested: false };
            }
            if (cancelledRuns.has(runID)) {
                return { Owned: true, CancelRequested: true };
            }
            const ownership = ownershipByRunId.get(runID);
            if (ownership) {
                const boundary = await ownership.CheckBoundary();
                if (!boundary.Owned) {
                    markRunLost(runID);
                } else if (boundary.CancelRequested) {
                    cancelledRuns.add(runID);
                }
                return boundary;
            }
            if (!ownerTokenByRunId.has(runID)) {
                return { Owned: false, CancelRequested: false };
            }
            return { Owned: true, CancelRequested: false };
        },
        LogRecordDetail: async (detail, contextUser) => {
            // Skip per-row DB writes for unchanged content-hash SKIP records to keep large idempotent retries fast.
            if (!detail.EntityID || detail.Action === 'SKIP') {
                return;
            }
            const md = provider ?? new Metadata();
            const row = await md.GetEntityObject<MJCompanyIntegrationRunDetailEntity>(
                'MJ: Company Integration Run Details',
                contextUser
            );
            if (!row) {
                return;
            }
            row.CompanyIntegrationRunID = detail.RunID;
            row.EntityID = detail.EntityID;
            row.RecordID =
                detail.RecordID.length > MAX_RUN_DETAIL_RECORD_ID_LENGTH
                    ? detail.RecordID.slice(0, MAX_RUN_DETAIL_RECORD_ID_LENGTH)
                    : detail.RecordID;
            row.Action = detail.Action;
            row.ExecutedAt = new Date();
            row.IsSuccess = detail.IsSuccess;
            const saved = await row.Save();
            if (!saved) {
                LogError(
                    `[FlatFileImportOrchestrator] Failed to save run detail for '${detail.RecordID}': ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        },
        FinishRun: async (info, contextUser) => {
            if (lostRuns.has(info.RunID)) {
                stopRunHeartbeat(info.RunID);
                LogError(
                    `[FlatFileImportOrchestrator] Skipping FinishRun for '${info.RunID}' because ownership was already lost.`
                );
                return;
            }
            const ownership = ownershipByRunId.get(info.RunID);
            const expectedToken = ownerTokenByRunId.get(info.RunID);
            try {
                if (ownership) {
                    ownership.StopHeartbeat();
                    const dbProv = resolveDbProvider();
                    if (dbProv && ownership.FenceToken != null) {
                        // Fenced single-statement metrics write: never clobbers OwnerToken/FenceToken or
                        // a reclaimed run row even if another worker reclaimed between CheckBoundary and Release.
                        // Wrapped in try/catch so a transient metrics write failure never skips ownership.Release()!
                        const d = dbProv.Dialect;
                        const schema = d.QuoteIdentifier(dbProv.MJCoreSchemaName);
                        const table = d.QuoteIdentifier('CompanyIntegrationRun');
                        const ph = (i: number) => dbProv.BuildParameterPlaceholder(i);
                        try {
                            await dbProv.ExecuteSQL(
                                `UPDATE ${schema}.${table} SET ` +
                                    `${d.QuoteIdentifier('TotalRecords')} = ${ph(0)}, ` +
                                    `${d.QuoteIdentifier('Comments')} = ${ph(1)}, ` +
                                    `${d.QuoteIdentifier('ErrorLog')} = ${ph(2)} ` +
                                    `WHERE ${d.QuoteIdentifier('ID')} = ${ph(3)} ` +
                                    `AND ${d.QuoteIdentifier('OwnerToken')} = ${ph(4)} ` +
                                    `AND ${d.QuoteIdentifier('FenceToken')} = ${ph(5)}`,
                                [
                                    info.TotalRecords,
                                    info.Comments,
                                    info.ErrorLog ?? null,
                                    info.RunID,
                                    ownership.OwnerToken,
                                    ownership.FenceToken,
                                ],
                                {
                                    isMutation: true,
                                    description: 'CompanyIntegrationRun final metrics write (ownership-guarded)',
                                },
                                contextUser
                            );
                        } catch (metricsErr) {
                            LogError(
                                `[FlatFileImportOrchestrator] Failed to write final metrics for run '${info.RunID}' before lease release: ${
                                    metricsErr instanceof Error ? metricsErr.message : String(metricsErr)
                                }`
                            );
                        }
                    }
                    const released = await ownership.Release(info.Status);
                    if (!released) {
                        markRunLost(info.RunID);
                        LogError(
                            `[FlatFileImportOrchestrator] spReleaseCompanyIntegrationRun returned false for '${info.RunID}' (ownership reclaimed before release).`
                        );
                    }
                    return;
                }

                if (!expectedToken) {
                    markRunLost(info.RunID);
                    LogError(
                        `[FlatFileImportOrchestrator] Skipping FinishRun for '${info.RunID}' because no active ownership token is held.`
                    );
                    return;
                }

                const md = provider ?? new Metadata();
                const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
                    'MJ: Company Integration Runs',
                    contextUser
                );
                if (!run) {
                    throw new Error(`Could not instantiate 'MJ: Company Integration Runs' to finalize run '${info.RunID}'.`);
                }
                const loaded = await run.Load(info.RunID);
                if (!loaded) {
                    return;
                }
                // Fail-closed fence on FinishRun: never overwrite a run without a matching active OwnerToken.
                if (
                    run.Status !== 'In Progress' ||
                    !run.OwnerToken ||
                    !UUIDsEqual(run.OwnerToken, expectedToken)
                ) {
                    markRunLost(info.RunID);
                    LogError(
                        `[FlatFileImportOrchestrator] Skipping FinishRun for '${info.RunID}' because ownership was lost or status is already '${run.Status}'.`
                    );
                    return;
                }
                run.EndedAt = new Date();
                run.Status = info.Status;
                run.TotalRecords = info.TotalRecords;
                run.Comments = info.Comments;
                run.ErrorLog = info.ErrorLog ?? null;
                run.OwnerToken = null;
                run.HeartbeatAt = null;
                run.LeaseExpiresAt = null;
                const saved = await run.Save();
                if (!saved) {
                    const msg = `Failed to finalize run '${info.RunID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                    LogError(`[FlatFileImportOrchestrator] ${msg}`);
                    throw new Error(msg);
                }
            } finally {
                stopRunHeartbeat(info.RunID);
            }
        },
    };
}

// ─── Internal Helpers ────────────────────────────────────────────────

function parseConfigObjectStrict(configJson: string | null | undefined): Record<string, unknown> {
    if (!configJson || configJson.trim().length === 0) {
        return {};
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(configJson);
    } catch (err) {
        throw new Error(
            `Cannot upsert flat-file saved layout: CompanyIntegration.Configuration contains malformed JSON (${
                err instanceof Error ? err.message : String(err)
            }).`
        );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(
            'Cannot upsert flat-file saved layout: CompanyIntegration.Configuration must be a JSON object.'
        );
    }
    return { ...(parsed as Record<string, unknown>) };
}

function parseConfigObject(configJson: string | null | undefined): Record<string, unknown> {
    if (!configJson || configJson.trim().length === 0) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(configJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { ...(parsed as Record<string, unknown>) };
        }
        return {};
    } catch {
        return {};
    }
}

function parseSavedLayoutEntry(
    raw: unknown,
    allowEmptyFingerprint: boolean = false
): FlatFileSavedLayout | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    const layoutId = typeof obj['LayoutID'] === 'string' ? obj['LayoutID'] : '';
    const name = typeof obj['Name'] === 'string' ? obj['Name'] : '';
    const fingerprintHash = typeof obj['FingerprintHash'] === 'string' ? obj['FingerprintHash'] : '';
    const rawSpec = obj['MappingSpec'];
    if (
        !layoutId ||
        !name ||
        (!allowEmptyFingerprint && !fingerprintHash) ||
        !rawSpec ||
        typeof rawSpec !== 'object' ||
        Array.isArray(rawSpec)
    ) {
        return null;
    }
    const spec = parseMappingSpecObject(rawSpec as Record<string, unknown>);
    if (!spec) {
        return null;
    }
    const normalizedHeaders = Array.isArray(obj['NormalizedHeaders'])
        ? obj['NormalizedHeaders'].filter((h): h is string => typeof h === 'string')
        : [];
    const updatedAt = typeof obj['UpdatedAt'] === 'string' ? obj['UpdatedAt'] : '';
    const usageCount = typeof obj['UsageCount'] === 'number' && Number.isFinite(obj['UsageCount'])
        ? obj['UsageCount']
        : 1;
    const companyIntegrationId =
        typeof obj['CompanyIntegrationID'] === 'string' ? obj['CompanyIntegrationID'] : undefined;
    const createdByUserId =
        typeof obj['CreatedByUserID'] === 'string' ? obj['CreatedByUserID'] : undefined;
    const updatedByUserId =
        typeof obj['UpdatedByUserID'] === 'string' ? obj['UpdatedByUserID'] : undefined;

    return {
        LayoutID: layoutId,
        Name: name,
        CompanyIntegrationID: companyIntegrationId,
        FingerprintHash: fingerprintHash,
        NormalizedHeaders: normalizedHeaders,
        MappingSpec: spec,
        UpdatedAt: updatedAt,
        UsageCount: usageCount,
        ...(createdByUserId ? { CreatedByUserID: createdByUserId } : {}),
        ...(updatedByUserId ? { UpdatedByUserID: updatedByUserId } : {}),
    };
}

function parseMappingSpecObject(obj: Record<string, unknown>): FlatFileMappingSpec | null {
    if (obj['Version'] !== '1.0' || !Array.isArray(obj['EntitySlices'])) {
        return null;
    }
    const slices: FlatFileEntitySliceSpec[] = [];
    for (const rawSlice of obj['EntitySlices']) {
        if (!rawSlice || typeof rawSlice !== 'object' || Array.isArray(rawSlice)) {
            continue;
        }
        const s = rawSlice as Record<string, unknown>;
        if (typeof s['SliceID'] !== 'string' || typeof s['TargetEntityName'] !== 'string') {
            continue;
        }
        const parsedSlice = parseSliceObject(s);
        if (parsedSlice) {
            slices.push(parsedSlice);
        }
    }
    return {
        Version: '1.0',
        LayoutFingerprintHash: typeof obj['LayoutFingerprintHash'] === 'string' ? obj['LayoutFingerprintHash'] : '',
        Name: typeof obj['Name'] === 'string' ? obj['Name'] : '',
        EntitySlices: slices,
        RejectOnValidationError: obj['RejectOnValidationError'] !== false,
        SaveLayoutForReuse: typeof obj['SaveLayoutForReuse'] === 'boolean' ? obj['SaveLayoutForReuse'] : undefined,
    };
}

function parseSliceObject(s: Record<string, unknown>): FlatFileEntitySliceSpec | null {
    const extKeyCols = Array.isArray(s['ExternalKeyColumns'])
        ? s['ExternalKeyColumns'].filter((c): c is string => typeof c === 'string')
        : [];
    const fieldMappings: FlatFileFieldMappingEntry[] = [];
    if (Array.isArray(s['FieldMappings'])) {
        for (const fm of s['FieldMappings']) {
            if (fm && typeof fm === 'object' && !Array.isArray(fm)) {
                const f = fm as Record<string, unknown>;
                if (typeof f['SourceColumn'] === 'string' && typeof f['DestinationField'] === 'string') {
                    const src = f['Source'];
                    const validSource =
                        src === 'saved-layout' || src === 'ai' || src === 'heuristic' || src === 'manual'
                            ? src
                            : undefined;
                    fieldMappings.push({
                        SourceColumn: f['SourceColumn'],
                        DestinationField: f['DestinationField'],
                        TransformPipelineJson: typeof f['TransformPipelineJson'] === 'string' ? f['TransformPipelineJson'] : null,
                        IsKeyField: typeof f['IsKeyField'] === 'boolean' ? f['IsKeyField'] : undefined,
                        DefaultValue: typeof f['DefaultValue'] === 'string' ? f['DefaultValue'] : null,
                        Confidence: typeof f['Confidence'] === 'number' ? f['Confidence'] : undefined,
                        Rationale: typeof f['Rationale'] === 'string' ? f['Rationale'] : undefined,
                        Source: validSource,
                    });
                }
            }
        }
    }

    const refMappings: NonNullable<FlatFileEntitySliceSpec['ReferenceMappings']> = [];
    if (Array.isArray(s['ReferenceMappings'])) {
        for (const rm of s['ReferenceMappings']) {
            if (rm && typeof rm === 'object' && !Array.isArray(rm)) {
                const r = rm as Record<string, unknown>;
                if (
                    typeof r['DestinationField'] === 'string' &&
                    typeof r['ParentEntityName'] === 'string' &&
                    typeof r['SourceParentKeyColumn'] === 'string'
                ) {
                    refMappings.push({
                        DestinationField: r['DestinationField'],
                        ParentEntityName: r['ParentEntityName'],
                        SourceParentKeyColumn: r['SourceParentKeyColumn'],
                        IsRequired: Boolean(r['IsRequired']),
                    });
                }
            }
        }
    }

    const rowExpansion = parseRowExpansionObject(s['RowExpansion']);

    return {
        SliceID: String(s['SliceID']),
        SourceFileName: typeof s['SourceFileName'] === 'string' ? s['SourceFileName'] : '',
        SourceSheetName: typeof s['SourceSheetName'] === 'string' ? s['SourceSheetName'] : '',
        TargetEntityName: String(s['TargetEntityName']),
        TargetEntityID: typeof s['TargetEntityID'] === 'string' ? s['TargetEntityID'] : undefined,
        ExternalKeyColumns: extKeyCols,
        FieldMappings: fieldMappings,
        ReferenceMappings: refMappings.length > 0 ? refMappings : undefined,
        RowExpansion: rowExpansion,
        DeduplicateWithinFile:
            typeof s['DeduplicateWithinFile'] === 'boolean' ? s['DeduplicateWithinFile'] : undefined,
    };
}

function parseRowExpansionObject(raw: unknown): FlatFileEntitySliceSpec['RowExpansion'] {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const obj = raw as Record<string, unknown>;
    const qtyCol = typeof obj['QuantityColumn'] === 'string' ? obj['QuantityColumn'] : '';
    if (qtyCol.length === 0) {
        return undefined;
    }
    const splitCols = Array.isArray(obj['SplitAmountColumns'])
        ? obj['SplitAmountColumns'].filter((c): c is string => typeof c === 'string')
        : undefined;
    return {
        QuantityColumn: qtyCol,
        MaxExpansionPerRow: typeof obj['MaxExpansionPerRow'] === 'number' ? obj['MaxExpansionPerRow'] : undefined,
        SplitAmountColumns: splitCols,
        SequenceFieldName: typeof obj['SequenceFieldName'] === 'string' ? obj['SequenceFieldName'] : undefined,
        ExternalIdSuffixFormat:
            typeof obj['ExternalIdSuffixFormat'] === 'string' ? obj['ExternalIdSuffixFormat'] : undefined,
    };
}

async function parseAllInputFiles(
    files: readonly FlatFileInputFile[],
    abortSignal?: AbortSignal
): Promise<FlatFileParsedSheet[]> {
    const sheets: FlatFileParsedSheet[] = [];
    let totalRows = 0;
    for (const file of files) {
        throwIfAborted(abortSignal);
        const contentBytes =
            file.ContentBytes ??
            (file.ContentBase64 ? DecodeBase64ToUint8Array(file.ContentBase64) : undefined);
        const isZipMagic =
            contentBytes !== undefined &&
            contentBytes.byteLength >= 4 &&
            contentBytes[0] === 0x50 &&
            contentBytes[1] === 0x4b &&
            contentBytes[2] === 0x03 &&
            contentBytes[3] === 0x04;
        const parseInput: FlatFileParseInput = {
            FileName: file.FileName,
            ContentText: file.ContentText,
            ContentBytes: contentBytes,
            Format: file.Format ?? (isZipMagic ? 'xlsx' : undefined),
            Delimiter: file.Delimiter,
            SheetName: file.SheetName,
            HasHeaderRow: file.HasHeaderRow,
        };
        const fileSheets = await ParseFlatFileInputAsync(parseInput);
        for (const sheet of fileSheets) {
            totalRows += sheet.RowCount;
            if (totalRows > MAX_TOTAL_PARSED_ROWS_PER_REQUEST) {
                throw new Error(
                    `Parsed row count across uploaded flat files exceeds maximum allowed limit (${MAX_TOTAL_PARSED_ROWS_PER_REQUEST} rows). Split the upload into smaller batches.`
                );
            }
            sheets.push(sheet);
        }
    }
    return sheets;
}

function checkEntityAndAncestorPermissions(
    entity: EntityInfo,
    contextUser: UserInfo,
    requireWrite: boolean,
    failClosedOnMissingPermissions: boolean = false
): { Allowed: boolean; Reason: string } {
    const chain: EntityInfo[] = [entity];
    if (entity.IsChildType && Array.isArray(entity.ParentChain)) {
        chain.push(...entity.ParentChain);
    }
    for (const item of chain) {
        if (typeof item.GetUserPermisions !== 'function') {
            if (failClosedOnMissingPermissions) {
                return {
                    Allowed: false,
                    Reason: `Access denied: unable to verify permissions for entity '${item.Name}'.`,
                };
            }
            continue;
        }
        const perms = item.GetUserPermisions(contextUser);
        if (!perms || !perms.CanRead) {
            return {
                Allowed: false,
                Reason:
                    item === entity
                        ? `Access denied: user lacks Read permission on entity '${entity.Name}'.`
                        : `Access denied: user lacks Read permission on IS-A parent entity '${item.Name}' required by '${entity.Name}'.`,
            };
        }
        if (requireWrite && !perms.CanCreate && !perms.CanUpdate) {
            return {
                Allowed: false,
                Reason:
                    item === entity
                        ? `Access denied: user does not have Create or Update permission on target entity '${entity.Name}'.`
                        : `Access denied: user does not have Create or Update permission on IS-A parent entity '${item.Name}' required by '${entity.Name}'.`,
            };
        }
    }
    return { Allowed: true, Reason: '' };
}

function selectSheetsReferencedByMappingSpec(
    sheets: readonly FlatFileParsedSheet[],
    mappingSpec: FlatFileMappingSpec
): FlatFileParsedSheet[] {
    const matched: FlatFileParsedSheet[] = [];
    const seen = new Set<FlatFileParsedSheet>();
    for (const slice of mappingSpec.EntitySlices) {
        const targetFileLower = slice.SourceFileName.trim().toLowerCase();
        const targetSheetLower = slice.SourceSheetName.trim().toLowerCase();
        const exact = sheets.find(
            s =>
                s.FileName.trim().toLowerCase() === targetFileLower &&
                s.SheetName.trim().toLowerCase() === targetSheetLower
        );
        const bySheetOnly =
            !exact && targetSheetLower.length > 0
                ? sheets.find(s => s.SheetName.trim().toLowerCase() === targetSheetLower)
                : undefined;
        const resolved = exact ?? bySheetOnly;
        if (resolved && !seen.has(resolved)) {
            seen.add(resolved);
            matched.push(resolved);
        }
    }
    return matched;
}

function recordIdsMatch(a: string, b: string): boolean {
    if (a === b) {
        return true;
    }
    if (IsUuidString(a.trim()) && IsUuidString(b.trim())) {
        return UUIDsEqual(a.trim(), b.trim());
    }
    return false;
}

function indexEntityDescriptorsByName(
    entities: readonly FlatFileEntityDescriptor[]
): Map<string, FlatFileEntityDescriptor> {
    const map = new Map<string, FlatFileEntityDescriptor>();
    for (const entity of entities) {
        map.set(entity.Name.trim().toLowerCase(), entity);
    }
    return map;
}

function collectReferencedParentEntityNames(spec: FlatFileMappingSpec): Set<string> {
    const parents = new Set<string>();
    for (const slice of spec.EntitySlices) {
        for (const ref of slice.ReferenceMappings ?? []) {
            parents.add(ref.ParentEntityName);
        }
    }
    return parents;
}

function buildPreflightKeySets(
    recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>,
    extraKeys?: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, Set<string>> {
    const result = new Map<string, Set<string>>();
    for (const [entityLower, map] of recordMapsByEntity.entries()) {
        const set = new Set<string>();
        for (const extKey of map.keys()) {
            set.add(extKey);
        }
        result.set(entityLower, set);
    }
    if (extraKeys) {
        for (const [entityName, keys] of extraKeys.entries()) {
            const lower = entityName.trim().toLowerCase();
            const set = result.get(lower) ?? new Set<string>();
            for (const key of keys) {
                set.add(key);
            }
            result.set(lower, set);
        }
    }
    return result;
}

function buildEarlyReturnResult(opts: {
    Success: boolean;
    RejectedByPreflight: boolean;
    DryRunOnly: boolean;
    DryRun: FlatFileDryRunReport;
    RetryOfRunID?: string;
    StartedMs: number;
}): FlatFileImportResult {
    return {
        Success: opts.Success,
        RetryOfRunID: opts.RetryOfRunID,
        RejectedByPreflight: opts.RejectedByPreflight,
        DryRunOnly: opts.DryRunOnly,
        DryRun: opts.DryRun,
        RecordsProcessed: 0,
        RecordsCreated: 0,
        RecordsUpdated: 0,
        RecordsSkipped: 0,
        RecordsErrored: 0,
        LayoutSaved: false,
        EntityResults: [],
        Errors: [],
        DurationMs: Date.now() - opts.StartedMs,
    };
}

function groupPlannedRecordsBySlice(
    records: readonly FlatFilePlannedEntityRecord[]
): Map<string, FlatFilePlannedEntityRecord[]> {
    const grouped = new Map<string, FlatFilePlannedEntityRecord[]>();
    for (const rec of records) {
        const key = rec.SliceID ?? '__default__';
        const list = grouped.get(key) ?? [];
        list.push(rec);
        grouped.set(key, list);
    }
    return grouped;
}

function getOrCreateEntityRecordMap(
    recordMapsByEntity: Map<string, Map<string, FlatFileExistingRecordMapEntry>>,
    entityName: string
): Map<string, FlatFileExistingRecordMapEntry> {
    const lower = entityName.trim().toLowerCase();
    let entityMap = recordMapsByEntity.get(lower);
    if (!entityMap) {
        entityMap = new Map<string, FlatFileExistingRecordMapEntry>();
        recordMapsByEntity.set(lower, entityMap);
    }
    return entityMap;
}

function buildFieldMapsForSlice(
    slice: FlatFileEntitySliceSpec | undefined
): ICompanyIntegrationFieldMap[] {
    if (!slice) {
        return [];
    }
    return slice.FieldMappings.map((fm, idx): ICompanyIntegrationFieldMap => ({
        ID: `${slice.SliceID}-fm-${idx}`,
        EntityMapID: slice.SliceID,
        SourceFieldName: fm.SourceColumn,
        SourceFieldLabel: fm.SourceColumn,
        DestinationFieldName: fm.DestinationField,
        DestinationFieldLabel: fm.DestinationField,
        Direction: 'SourceToDest',
        TransformPipeline: fm.TransformPipelineJson ?? null,
        IsKeyField: Boolean(fm.IsKeyField),
        IsRequired: false,
        DefaultValue: fm.DefaultValue ?? null,
        Priority: idx,
        Status: 'Active',
        Get: () => undefined,
    }));
}

function buildExternalRecordFromPlanned(planned: FlatFilePlannedEntityRecord): ExternalRecord {
    const sourceFields: Record<string, unknown> = planned.RawSourceFields
        ? { ...planned.RawSourceFields }
        : { ...planned.Fields };
    return {
        ExternalID: planned.ExternalID,
        ObjectType: planned.SourceSheetName,
        Fields: sourceFields,
    };
}

function applyDefaultsAndReferencesToMappedRecord(
    planned: FlatFilePlannedEntityRecord,
    mapped: MappedRecord,
    slice: FlatFileEntitySliceSpec | undefined
): void {
    const fieldDefaultsLower = new Set<string>();
    for (const fm of slice?.FieldMappings ?? []) {
        const current = mapped.MappedFields[fm.DestinationField];
        const isEmpty =
            current === undefined ||
            current === null ||
            (typeof current === 'string' && current.trim().length === 0);
        if (isEmpty && fm.DefaultValue !== undefined && fm.DefaultValue !== null) {
            mapped.MappedFields[fm.DestinationField] = fm.DefaultValue;
            fieldDefaultsLower.add(fm.DestinationField.toLowerCase());
        }
    }

    const seqField = slice?.RowExpansion?.SequenceFieldName?.trim();
    if (seqField && planned.ExpansionIndex !== undefined) {
        mapped.MappedFields[seqField] = planned.ExpansionIndex;
    }

    for (const ref of slice?.ReferenceMappings ?? []) {
        const present = Object.prototype.hasOwnProperty.call(planned.ParentReferences, ref.DestinationField)
            ? planned.ParentReferences[ref.DestinationField]
            : undefined;
        if (present) {
            mapped.MappedFields[ref.DestinationField] = present.ParentExternalID;
        } else if (!fieldDefaultsLower.has(ref.DestinationField.toLowerCase())) {
            // Explicitly clear optional FK columns when the source cell is blank (without clobbering an explicit FieldMapping.DefaultValue).
            mapped.MappedFields[ref.DestinationField] = null;
        }
    }
}

function coerceMappedFieldsForEntity(
    mappedFields: Record<string, unknown>,
    entityDesc: FlatFileEntityDescriptor | undefined,
    refFieldNamesLower: ReadonlySet<string>
): void {
    if (!entityDesc || entityDesc.Fields.length === 0) {
        return;
    }
    const fieldByLower = new Map<string, string>();
    for (const f of entityDesc.Fields) {
        fieldByLower.set(f.Name.toLowerCase(), f.Type);
    }
    for (const [key, val] of Object.entries(mappedFields)) {
        if (refFieldNamesLower.has(key.toLowerCase())) {
            continue;
        }
        const sqlType = fieldByLower.get(key.toLowerCase());
        if (!sqlType) {
            continue;
        }
        const coerced = CoerceFlatFileValueForSqlType(val, sqlType);
        if (coerced !== val) {
            mappedFields[key] = coerced;
        }
    }
}

function orderSelfReferencingRecords(
    records: readonly MappedRecord[],
    selfRefFields: readonly string[],
    existingParentKeys?: ReadonlySet<string>
): MappedRecord[] {
    if (records.length <= 1 || selfRefFields.length === 0) {
        return [...records];
    }

    const indexByExtLower = new Map<string, number>();
    for (let i = 0; i < records.length; i++) {
        const extLower = records[i].ExternalRecord.ExternalID.trim().toLowerCase();
        if (extLower.length > 0 && !indexByExtLower.has(extLower)) {
            indexByExtLower.set(extLower, i);
        }
    }

    // Build all in-batch edges first so acyclic chains (e.g. child listed before a deleted-from-DB parent)
    // ALWAYS write the parent before the child. Only break cycles on edges pointing to pre-existing parents.
    const allDepsByIdx: Array<Set<number>> = Array.from({ length: records.length }, () => new Set<number>());
    const nonExistingDepsByIdx: Array<Set<number>> = Array.from({ length: records.length }, () => new Set<number>());

    for (let i = 0; i < records.length; i++) {
        for (const field of selfRefFields) {
            const raw = records[i].MappedFields[field];
            if (raw === null || raw === undefined) continue;
            const parentLower = String(raw).trim().toLowerCase();
            if (!parentLower) continue;
            const parentIdx = indexByExtLower.get(parentLower);
            if (parentIdx !== undefined && parentIdx !== i) {
                allDepsByIdx[i].add(parentIdx);
                if (!existingParentKeys?.has(parentLower)) {
                    nonExistingDepsByIdx[i].add(parentIdx);
                }
            }
        }
    }

    const ordered: MappedRecord[] = [];
    const placed = new Set<number>();

    // Phase 1: strict Kahn ordering honoring all in-batch parent -> child edges.
    runKahnSubset(records, allDepsByIdx, placed, ordered);

    // Phase 2: if a cycle stalled Phase 1 (e.g. existing CAT-A -> new CAT-B -> existing CAT-A),
    // re-run Kahn over remaining unplaced nodes dropping edges satisfied by pre-existing DB parents.
    if (placed.size < records.length && existingParentKeys && existingParentKeys.size > 0) {
        runKahnSubset(records, nonExistingDepsByIdx, placed, ordered);
    }

    // Phase 3: append any remaining genuinely cyclic rows in original order so they emit clean UNRESOLVED_REFERENCE errors.
    for (let i = 0; i < records.length; i++) {
        if (!placed.has(i)) {
            ordered.push(records[i]);
        }
    }
    return ordered;
}

function runKahnSubset(
    records: readonly MappedRecord[],
    depsByIdx: ReadonlyArray<ReadonlySet<number>>,
    placed: Set<number>,
    ordered: MappedRecord[]
): void {
    const remaining: number[] = [];
    for (let i = 0; i < records.length; i++) {
        if (!placed.has(i)) {
            remaining.push(i);
        }
    }
    if (remaining.length === 0) {
        return;
    }

    const inDegree = new Map<number, number>();
    const childrenByParentIdx = new Map<number, number[]>();
    for (const idx of remaining) {
        let deg = 0;
        for (const parentIdx of depsByIdx[idx]) {
            if (!placed.has(parentIdx)) {
                deg++;
                const list = childrenByParentIdx.get(parentIdx) ?? [];
                list.push(idx);
                childrenByParentIdx.set(parentIdx, list);
            }
        }
        inDegree.set(idx, deg);
    }

    const queue: number[] = [];
    for (const idx of remaining) {
        if ((inDegree.get(idx) ?? 0) === 0) {
            queue.push(idx);
        }
    }

    let head = 0;
    while (head < queue.length) {
        const idx = queue[head++];
        placed.add(idx);
        ordered.push(records[idx]);
        for (const childIdx of childrenByParentIdx.get(idx) ?? []) {
            const nextDeg = (inDegree.get(childIdx) ?? 1) - 1;
            inDegree.set(childIdx, nextDeg);
            if (nextDeg === 0) {
                queue.push(childIdx);
            }
        }
    }
}

function collectReferenceFieldNames(slice: FlatFileEntitySliceSpec | undefined): string[] {
    return (slice?.ReferenceMappings ?? []).map(r => r.DestinationField);
}

function buildParentNameByFieldMap(slice: FlatFileEntitySliceSpec | undefined): Map<string, string> {
    const map = new Map<string, string>();
    for (const ref of slice?.ReferenceMappings ?? []) {
        map.set(ref.DestinationField, ref.ParentEntityName.trim());
    }
    return map;
}

function buildReferenceLookupsForSlice(
    slice: FlatFileEntitySliceSpec | undefined,
    recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>
): ReferenceLookups {
    const lookups: ReferenceLookups = new Map();
    for (const ref of slice?.ReferenceMappings ?? []) {
        const parentMap = recordMapsByEntity.get(ref.ParentEntityName.trim().toLowerCase());
        const fieldLookup = new Map<string, string>();
        if (parentMap) {
            for (const [extLower, entry] of parentMap.entries()) {
                fieldLookup.set(extLower, entry.EntityRecordID);
            }
        }
        lookups.set(ref.DestinationField, fieldLookup);
    }
    return lookups;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
        throw new FlatFileImportCancelledError('Flat file import was cancelled.');
    }
}

function isMultiSheetLayout(layout: FlatFileSavedLayout): boolean {
    if (layout.LayoutID.startsWith('multi-')) {
        return true;
    }
    const sheetKeys = new Set<string>();
    for (const slice of layout.MappingSpec.EntitySlices) {
        sheetKeys.add(BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName));
    }
    return sheetKeys.size > 1;
}

async function runSerializedByKey(
    queues: Map<string, Promise<void>>,
    key: string,
    task: () => Promise<void>
): Promise<void> {
    const prev = queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
        release = resolve;
    });
    const chained = prev.catch(() => undefined).then(() => gate);
    queues.set(key, chained);
    try {
        await prev.catch(() => undefined);
        await task();
    } finally {
        release();
        if (queues.get(key) === chained) {
            queues.delete(key);
        }
    }
}

function prepareEntitySetManyPayload(
    entity: BaseEntity,
    mappedFields: Record<string, unknown>,
    _isUpdate: boolean
): Record<string, unknown> {
    const entityInfo = entity.EntityInfo;
    if (!entityInfo || !Array.isArray(entityInfo.Fields)) {
        return { ...mappedFields };
    }
    const fieldByLower = new Map<string, EntityFieldInfo>();
    const childVirtualNames = new Set<string>();
    for (const f of entityInfo.Fields) {
        const lower = f.Name.toLowerCase();
        fieldByLower.set(lower, f);
        if (f.IsVirtual) {
            childVirtualNames.add(lower);
        }
    }
    if (entityInfo.IsChildType && Array.isArray(entityInfo.AllParentFields)) {
        for (const pf of entityInfo.AllParentFields) {
            const lower = pf.Name.toLowerCase();
            if (!fieldByLower.has(lower)) {
                fieldByLower.set(lower, pf);
            } else if (childVirtualNames.has(lower)) {
                fieldByLower.set(lower, pf);
                childVirtualNames.delete(lower);
            }
        }
    }

    const payload: Record<string, unknown> = {};
    for (const [rawKey, val] of Object.entries(mappedFields)) {
        const fieldInfo = fieldByLower.get(rawKey.toLowerCase());
        const canonicalKey = fieldInfo?.Name ?? rawKey;
        // Omit null/undefined values for NOT NULL columns with a DB default on both INSERT and UPDATE
        // so inserts keep their DB default and idempotent retries/updates preserve the existing non-null value.
        if (
            (val === null || val === undefined) &&
            fieldInfo &&
            !fieldInfo.AllowsNull &&
            Boolean(fieldInfo.HasDefaultValue)
        ) {
            continue;
        }
        payload[canonicalKey] = val;
    }
    return payload;
}

function collectBatchExternalIdsByEntity(
    spec: FlatFileMappingSpec,
    sheets: readonly FlatFileParsedSheet[]
): Map<string, Set<string>> {
    const result = new Map<string, Set<string>>();
    const unscopedEntitiesLower = new Set<string>();
    const sheetsByKey = new Map<string, FlatFileParsedSheet>();
    for (const sheet of sheets) {
        sheetsByKey.set(BuildFlatFileSheetKey(sheet.FileName, sheet.SheetName), sheet);
    }

    const slicesByEntity = new Map<string, FlatFileEntitySliceSpec[]>();
    for (const slice of spec.EntitySlices) {
        const lower = slice.TargetEntityName.trim().toLowerCase();
        const list = slicesByEntity.get(lower) ?? [];
        list.push(slice);
        slicesByEntity.set(lower, list);
    }

    for (const [entityLower, entitySlices] of slicesByEntity.entries()) {
        // When any slice expands rows (generating suffixed keys) or has no matching sheet/key columns, fall back to full hydration.
        const canNarrow = entitySlices.every(s => {
            if (s.RowExpansion || s.ExternalKeyColumns.length === 0) return false;
            const sheet = sheetsByKey.get(BuildFlatFileSheetKey(s.SourceFileName, s.SourceSheetName));
            return sheet !== undefined;
        });
        if (!canNarrow) {
            unscopedEntitiesLower.add(entityLower);
            continue;
        }
        const keys = new Set<string>();
        for (const slice of entitySlices) {
            const sheet = sheetsByKey.get(BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName))!;
            for (const row of sheet.Rows) {
                const parts: string[] = [];
                let valid = true;
                for (const col of slice.ExternalKeyColumns) {
                    const raw = Object.prototype.hasOwnProperty.call(row, col) ? row[col] : undefined;
                    const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
                    if (trimmed.length === 0) {
                        valid = false;
                        break;
                    }
                    parts.push(trimmed);
                }
                if (valid && parts.length > 0) {
                    keys.add(FormatEscapedCompositeKey(parts).toLowerCase());
                }
            }
        }
        result.set(entityLower, keys);
    }

    // Union parent external keys referenced via ReferenceMappings (covers both self-referencing entities
    // referencing pre-existing parents and read-only parent entities not present as write-target slices).
    for (const slice of spec.EntitySlices) {
        const refs = slice.ReferenceMappings ?? [];
        if (refs.length === 0) {
            continue;
        }
        const sheet = sheetsByKey.get(BuildFlatFileSheetKey(slice.SourceFileName, slice.SourceSheetName));
        for (const ref of refs) {
            const parentLower = ref.ParentEntityName.trim().toLowerCase();
            if (!parentLower) {
                continue;
            }
            if (!sheet) {
                unscopedEntitiesLower.add(parentLower);
                result.delete(parentLower);
                continue;
            }
            if (unscopedEntitiesLower.has(parentLower)) {
                continue;
            }
            const keys = result.get(parentLower) ?? new Set<string>();
            for (const row of sheet.Rows) {
                const raw = Object.prototype.hasOwnProperty.call(row, ref.SourceParentKeyColumn)
                    ? row[ref.SourceParentKeyColumn]
                    : undefined;
                const trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
                if (trimmed.length > 0) {
                    keys.add(FormatEscapedCompositeKey([trimmed]).toLowerCase());
                }
            }
            result.set(parentLower, keys);
        }
    }

    return result;
}

function buildCompositeKeyFromRecordId(entity: BaseEntity, existingRecordId: string): CompositeKey {
    const compositeKey = new CompositeKey();
    const pkFields = entity.EntityInfo?.PrimaryKeys ?? [];
    const entityLabel = entity.EntityInfo?.Name ?? 'unknown';
    if (pkFields.length === 1) {
        // Bind single-PK values directly so natural PKs containing '|' are never mis-parsed as Field|Value segments.
        compositeKey.KeyValuePairs = [{ FieldName: pkFields[0].Name, Value: existingRecordId }];
        return compositeKey;
    }
    if (pkFields.length > 1) {
        if (existingRecordId.startsWith(ESCAPED_COMPOSITE_PK_PREFIX)) {
            let parsed: unknown;
            try {
                parsed = JSON.parse(existingRecordId.slice(ESCAPED_COMPOSITE_PK_PREFIX.length));
            } catch {
                throw new Error(`Invalid escaped composite primary key '${existingRecordId}' for entity '${entityLabel}'.`);
            }
            if (!Array.isArray(parsed) || parsed.length !== pkFields.length) {
                throw new Error(
                    `Malformed composite primary key for entity '${entityLabel}': expected ${pkFields.length} key components.`
                );
            }
            const values: string[] = [];
            for (const entry of parsed) {
                if (typeof entry !== 'string' || entry.length === 0) {
                    throw new Error(
                        `Malformed composite primary key for entity '${entityLabel}': all ${pkFields.length} components must be non-empty strings.`
                    );
                }
                values.push(entry);
            }
            compositeKey.KeyValuePairs = pkFields.map((pk, idx) => ({
                FieldName: pk.Name,
                Value: values[idx],
            }));
            return compositeKey;
        }
        if (!existingRecordId.includes('||')) {
            const parts = existingRecordId.split('|');
            if (parts.length === pkFields.length && parts.every(p => p.length > 0)) {
                compositeKey.KeyValuePairs = pkFields.map((pk, idx) => ({
                    FieldName: pk.Name,
                    Value: parts[idx],
                }));
                return compositeKey;
            }
            throw new Error(
                `Malformed composite primary key '${existingRecordId}' for entity '${entityLabel}': expected ${pkFields.length} key components, got ${parts.length}.`
            );
        }
        // Backwards-compatible decode for legacy compact URL segments (`Field|Val||Field2|Val2`),
        // strictly validated so partial/malformed segments can never bind a subset of PK columns.
        compositeKey.LoadFromURLSegment(entity.EntityInfo, existingRecordId);
        const expectedPkLower = new Set(pkFields.map(pk => pk.Name.toLowerCase()));
        const seenPkLower = new Set<string>();
        const pairs = compositeKey.KeyValuePairs ?? [];
        for (const kv of pairs) {
            const fieldLower = (kv.FieldName ?? '').trim().toLowerCase();
            if (
                !expectedPkLower.has(fieldLower) ||
                seenPkLower.has(fieldLower) ||
                kv.Value === null ||
                kv.Value === undefined ||
                String(kv.Value).length === 0
            ) {
                throw new Error(
                    `Malformed composite primary key segment '${existingRecordId}' for entity '${entityLabel}'.`
                );
            }
            seenPkLower.add(fieldLower);
        }
        if (seenPkLower.size !== pkFields.length) {
            throw new Error(
                `Incomplete composite primary key '${existingRecordId}' for entity '${entityLabel}': matched ${seenPkLower.size} of ${pkFields.length} primary key columns.`
            );
        }
        return compositeKey;
    }
    compositeKey.LoadFromURLSegment(entity.EntityInfo, existingRecordId);
    return compositeKey;
}

function serializeEntityRecordId(entity: BaseEntity, fallback?: string): string {
    const pairs = entity.PrimaryKey?.KeyValuePairs;
    if (Array.isArray(pairs) && pairs.length > 0) {
        const allPresent = pairs.every(
            kv => kv.Value !== null && kv.Value !== undefined && String(kv.Value).length > 0
        );
        if (!allPresent) {
            return fallback ?? '';
        }
        const values = pairs.map(kv => String(kv.Value));
        // When any composite PK component contains '|' (or the first starts with our escape prefix),
        // encode as a JSON tuple so values with leading/trailing '|' or '||' round-trip losslessly.
        if (
            values.length > 1 &&
            (values.some(v => v.includes('|')) || values[0].startsWith(ESCAPED_COMPOSITE_PK_PREFIX))
        ) {
            return `${ESCAPED_COMPOSITE_PK_PREFIX}${JSON.stringify(values)}`;
        }
        return values.join('|');
    }
    if (typeof entity.PrimaryKey?.ToCompactURLSegment === 'function') {
        const segment = entity.PrimaryKey.ToCompactURLSegment();
        if (segment && segment.length > 0) {
            return segment;
        }
    }
    return fallback ?? '';
}

function resolveDatabaseProvider(
    metadataProvider: IMetadataProvider | undefined,
    runViewProvider: IRunViewProvider | undefined
): DatabaseProviderBase | undefined {
    if (metadataProvider instanceof DatabaseProviderBase) {
        return metadataProvider;
    }
    if (runViewProvider instanceof DatabaseProviderBase) {
        return runViewProvider;
    }
    if (metadataProvider instanceof Metadata) {
        const unwrapped = Metadata.Provider; // global-provider-ok: Metadata instances proxy Metadata.Provider; unwrap caller-supplied Metadata wrapper to inspect Dialect
        return unwrapped instanceof DatabaseProviderBase ? unwrapped : undefined;
    }
    if (metadataProvider || runViewProvider) {
        return undefined;
    }
    const fallback = metadataProvider ?? Metadata.Provider;
    return fallback instanceof DatabaseProviderBase ? fallback : undefined;
}

function resolveRunViewProvider(
    explicit: IRunViewProvider | undefined,
    metadataProvider: IMetadataProvider | undefined
): IRunViewProvider | undefined {
    if (explicit) {
        return explicit;
    }
    if (metadataProvider instanceof DatabaseProviderBase) {
        return metadataProvider;
    }
    return undefined;
}

function buildRecordMapFilter(
    provider: DatabaseProviderBase | undefined,
    companyIntegrationID: string,
    entityID: string
): string {
    if (provider) {
        const q = provider.Dialect;
        return (
            `${q.QuoteIdentifier('CompanyIntegrationID')}=${q.QuoteStringLiteral(companyIntegrationID)} ` +
            `AND ${q.QuoteIdentifier('EntityID')}=${q.QuoteStringLiteral(entityID)}`
        );
    }
    return (
        `CompanyIntegrationID='${EscapeSQLString(companyIntegrationID)}' ` +
        `AND EntityID='${EscapeSQLString(entityID)}'`
    );
}

function identifiersEqual(a: string, b: string): boolean {
    if (!a || !b) {
        return false;
    }
    if (IsUuidString(a) && IsUuidString(b)) {
        return UUIDsEqual(a, b);
    }
    return a.toLowerCase() === b.toLowerCase();
}

async function hydrateContentHashesFromTargetEntity(
    metadataProvider: IMetadataProvider | undefined,
    runViewProvider: IRunViewProvider | undefined,
    entityID: string,
    recordMap: Map<string, FlatFileExistingRecordMapEntry>,
    contextUser: UserInfo,
    targetExternalIDs?: ReadonlySet<string>
): Promise<void> {
    if (!metadataProvider || !Array.isArray(metadataProvider.Entities)) {
        return;
    }
    const entityInfo = metadataProvider.Entities.find(e => UUIDsEqual(e.ID, entityID));
    if (!entityInfo) {
        return;
    }
    const hashField = entityInfo.Fields.find(
        f => f.Name.toLowerCase() === CONTENT_HASH_COLUMN.toLowerCase()
    );
    const pkFields = entityInfo.PrimaryKeys;
    if (!hashField || pkFields.length !== 1) {
        return;
    }

    const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded by pkFields.length !== 1 check above
    const rv = new RunView(runViewProvider);
    const recordIds: string[] = [];
    for (const [extLower, entry] of recordMap.entries()) {
        if (!targetExternalIDs || targetExternalIDs.has(extLower)) {
            recordIds.push(entry.EntityRecordID);
        }
    }
    if (recordIds.length === 0) {
        return;
    }
    const hashByRecordId = new Map<string, string>();
    const chunkSize = 500;
    const dbProvider = resolveDatabaseProvider(metadataProvider, runViewProvider);
    const q = dbProvider?.Dialect ?? null;

    for (let i = 0; i < recordIds.length; i += chunkSize) {
        const chunk = recordIds.slice(i, i + chunkSize);
        const extraFilter = q
            ? BuildContentHashPrefetchFilter([pkName], chunk, q)
            : `${pkName} IN (${chunk.map(id => `'${EscapeSQLString(id)}'`).join(',')})`;
        try {
            const res = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: entityInfo.Name,
                    ExtraFilter: extraFilter,
                    Fields: [pkName, hashField.Name],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser
            );
            if (!res.Success || !res.Results) {
                LogError(
                    `[FlatFileImportOrchestrator] Failed to prefetch content hashes for '${entityInfo.Name}' chunk ${i}: ` +
                        `${res.ErrorMessage ?? 'unknown error'}`
                );
                continue;
            }
            for (const row of res.Results) {
                const rawPk = row[pkName];
                const rawHash = row[hashField.Name];
                if (rawPk !== null && rawPk !== undefined && typeof rawHash === 'string' && rawHash.length > 0) {
                    hashByRecordId.set(String(rawPk).toLowerCase(), rawHash);
                }
            }
        } catch (err) {
            LogError(
                `[FlatFileImportOrchestrator] Error prefetching content hashes for '${entityInfo.Name}' chunk ${i}: ` +
                    `${err instanceof Error ? err.message : String(err)}`
            );
        }
    }
    for (const entry of recordMap.values()) {
        const hash = hashByRecordId.get(entry.EntityRecordID.toLowerCase());
        if (hash) {
            entry.ContentHash = hash;
        }
    }
}

function buildSingleRecordMapFilter(
    provider: DatabaseProviderBase | undefined,
    companyIntegrationID: string,
    entityID: string,
    externalID: string
): string {
    const base = buildRecordMapFilter(provider, companyIntegrationID, entityID);
    if (provider) {
        const q = provider.Dialect;
        // Wrap LOWER(...) only on PostgreSQL (case-sensitive collation); SQL Server uses case-insensitive
        // collation by default so direct equality preserves covering-index seeks.
        if (q.PlatformKey === 'postgresql') {
            return `${base} AND LOWER(${q.QuoteIdentifier('ExternalSystemRecordID')})=LOWER(${QuoteTextLiteral(externalID, q)})`;
        }
        return `${base} AND ${q.QuoteIdentifier('ExternalSystemRecordID')}=${QuoteTextLiteral(externalID, q)}`;
    }
    return `${base} AND ExternalSystemRecordID='${EscapeSQLString(externalID)}'`;
}
