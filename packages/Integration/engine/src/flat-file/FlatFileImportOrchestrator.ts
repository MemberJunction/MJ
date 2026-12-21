import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    LogError,
    Metadata,
    RunView,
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
    IsUuidString,
    ParseAiColumnMappingSuggestions,
    ParseFlatFileInput,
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
import { BuildContentHashPrefetchFilter, QuoteTextLiteral } from '../prefetchFilter.js';
import {
    ApplyResolvedReferences,
    DescribeUnresolvedReference,
    type ReferenceLookups,
} from '../ReferenceResolver.js';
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
    /** Deterministic external key identifying this source record. */
    ExternalID: string;
    /** Existing MJ primary key ID when updating an already-mapped record. */
    ExistingMJRecordID?: string;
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
}

/**
 * Injectable persistence callback for writing an individual MJ entity record.
 */
export type FlatFileRecordWriter = (
    input: FlatFileRecordWriteInput
) => Promise<FlatFileRecordWriteResult>;

/**
 * Stored mapping from one external ID to an MJ record ID and optional last-synced content hash.
 */
export interface FlatFileExistingRecordMapEntry {
    /** Persisted MJ record ID. */
    EntityRecordID: string;
    /** Optional SHA-256 content hash from the last successful write. */
    ContentHash?: string;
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
        contextUser: UserInfo
    ): Promise<Map<string, FlatFileExistingRecordMapEntry>>;
    /** Persists or updates one external-ID -> MJ-ID mapping. */
    Upsert(entry: FlatFileRecordMapEntry, contextUser: UserInfo): Promise<void>;
}

/**
 * Injectable run-audit logger abstracting `MJ: Company Integration Runs` and Run Details.
 */
export interface FlatFileRunLogger {
    /** Starts a run record and returns its RunID. */
    StartRun(
        info: {
            CompanyIntegrationID: string;
            RetryOfRunID?: string;
            LayoutName: string;
            TotalPlannedRecords: number;
        },
        contextUser: UserInfo
    ): Promise<string>;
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
            Status: 'Success' | 'Failed';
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
    /** Upserts a saved flat-file layout on a CompanyIntegration. */
    SaveLayout(
        companyIntegrationID: string,
        layout: FlatFileSavedLayout,
        contextUser: UserInfo
    ): Promise<void>;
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

/**
 * Upserts a {@link FlatFileSavedLayout} into a `CompanyIntegration.Configuration` JSON string,
 * matching by `LayoutID` or `FingerprintHash` while preserving all unrelated configuration keys.
 */
export function UpsertSavedFlatFileLayout(
    configJson: string | null | undefined,
    savedLayout: FlatFileSavedLayout
): string {
    const configObj = parseConfigObject(configJson);
    const existing = readSavedFlatFileLayoutsInternal(configJson, true);
    const matchIdx = existing.findIndex(
        entry =>
            identifiersEqual(entry.LayoutID, savedLayout.LayoutID) ||
            (savedLayout.FingerprintHash.length > 0 && entry.FingerprintHash === savedLayout.FingerprintHash)
    );

    const updatedList = [...existing];
    if (matchIdx >= 0) {
        const prev = updatedList[matchIdx];
        updatedList[matchIdx] = {
            ...savedLayout,
            LayoutID: savedLayout.LayoutID || prev.LayoutID,
            UsageCount: Math.max(savedLayout.UsageCount, prev.UsageCount + 1),
            UpdatedAt: savedLayout.UpdatedAt || new Date().toISOString(),
        };
    } else {
        updatedList.push({
            ...savedLayout,
            UsageCount: Math.max(1, savedLayout.UsageCount || 1),
            UpdatedAt: savedLayout.UpdatedAt || new Date().toISOString(),
        });
    }

    configObj[FLAT_FILE_SAVED_LAYOUTS_CONFIG_KEY] = updatedList;
    return JSON.stringify(configObj);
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
        this.recordWriter = deps?.RecordWriter ?? ((input) => this.defaultWriteRecord(input));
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
        const sheets = parseAllInputFiles(request.Files);
        const entities = this.resolveTargetEntities(
            request.Entities,
            request.TargetEntityNames,
            request.MappingSpec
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

        const effectiveSpec = request.MappingSpec ?? suggestionResult.MatchedSavedLayout?.MappingSpec ?? null;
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

        const existingKeys = await this.loadExistingParentKeysForPreview(
            request,
            effectiveSpec,
            entities
        );
        const plan = SplitAndLinkRows(sheets, effectiveSpec, entities, existingKeys);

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
        const sheets = parseAllInputFiles(request.Files);
        const entities = this.resolveTargetEntities(
            request.Entities,
            undefined,
            request.MappingSpec
        );

        const entityByNameLower = indexEntityDescriptorsByName(entities);
        const recordMapsByEntity = await this.loadAllEntityRecordMaps(
            request.CompanyIntegrationID,
            request.MappingSpec,
            entityByNameLower,
            request.ContextUser
        );
        const preflightParentKeys = buildPreflightKeySets(
            recordMapsByEntity,
            request.ExistingParentKeysByEntity
        );

        const plan = SplitAndLinkRows(sheets, request.MappingSpec, entities, preflightParentKeys);

        if (!plan.DryRun.IsValid && request.MappingSpec.RejectOnValidationError) {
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

        return this.executePlannedLayers(
            request,
            sheets,
            plan,
            entityByNameLower,
            recordMapsByEntity,
            startedMs
        );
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
        let totalProcessed = 0;
        let totalCreated = 0;
        let totalUpdated = 0;
        let totalSkipped = 0;
        let totalErrored = 0;
        let runFinished = false;

        try {
            for (const layerEntry of plan.LoadOrder.Layers) {
                const entityName = layerEntry.EntityName;
                const plannedRecords = plan.PlannedByEntity.get(entityName) ?? [];
                const entityDesc = entityByNameLower.get(entityName.toLowerCase());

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
                    errors
                );

                entityResults.push(layerOutcome);
                totalProcessed += layerOutcome.RecordsProcessed;
                totalCreated += layerOutcome.RecordsCreated;
                totalUpdated += layerOutcome.RecordsUpdated;
                totalSkipped += layerOutcome.RecordsSkipped;
                totalErrored += layerOutcome.RecordsErrored;
            }

            const success = totalErrored === 0;
            const layoutSaved = await this.maybePersistSavedLayout(request, sheets, success);

            if (runLogger && runId) {
                await runLogger.FinishRun(
                    {
                        RunID: runId,
                        Status: success ? 'Success' : 'Failed',
                        TotalRecords: totalProcessed,
                        Comments: `Processed=${totalProcessed}, Created=${totalCreated}, Updated=${totalUpdated}, Skipped=${totalSkipped}, Errored=${totalErrored}`,
                        ErrorLog:
                            errors.length > 0
                                ? JSON.stringify(errors.slice(0, MAX_RUN_ERROR_LOG_ENTRIES))
                                : null,
                    },
                    request.ContextUser
                );
                runFinished = true;
            }

            return {
                Success: success,
                RunID: runId,
                RetryOfRunID: request.RetryOfRunID,
                RejectedByPreflight: false,
                DryRunOnly: false,
                DryRun: plan.DryRun,
                RecordsProcessed: totalProcessed,
                RecordsCreated: totalCreated,
                RecordsUpdated: totalUpdated,
                RecordsSkipped: totalSkipped,
                RecordsErrored: totalErrored,
                LayoutSaved: layoutSaved,
                EntityResults: entityResults,
                Errors: errors,
                DurationMs: Date.now() - startedMs,
            };
        } catch (err) {
            if (runLogger && runId && !runFinished) {
                const message = err instanceof Error ? err.message : String(err);
                try {
                    await runLogger.FinishRun(
                        {
                            RunID: runId,
                            Status: 'Failed',
                            TotalRecords: totalProcessed,
                            Comments: `Aborted after Processed=${totalProcessed}, Created=${totalCreated}, Updated=${totalUpdated}, Skipped=${totalSkipped}, Errored=${totalErrored}`,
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
                } catch (finishErr) {
                    LogError(
                        `[FlatFileImportOrchestrator] Failed to finalize aborted run '${runId}': ${
                            finishErr instanceof Error ? finishErr.message : String(finishErr)
                        }`
                    );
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
        errors: FlatFileImportRecordError[]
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

        // Collapse any identical ExternalIDs within the entity batch before mapping
        const deduped = CollapseDuplicateIdentities(plannedRecords);
        const workingRecords = deduped.Records;

        // Group records by originating slice so each slice runs its own FieldMappingEngine transforms
        const groupedBySlice = groupPlannedRecordsBySlice(workingRecords);
        const entityMap = getOrCreateEntityRecordMap(recordMapsByEntity, entityName);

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
                errors
            );
        }

        result.Success = result.RecordsErrored === 0;
        return result;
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
        errors: FlatFileImportRecordError[]
    ): Promise<void> {
        const fieldMaps = buildFieldMapsForSlice(slice);
        const externalRecords = sliceRecords.map(rec => buildExternalRecordFromPlanned(rec));
        const mappedRecords = this.fieldMappingEngine.Apply(externalRecords, fieldMaps, entityName);

        const refFieldNames = collectReferenceFieldNames(slice);
        const refFieldNamesLower = new Set(refFieldNames.map(f => f.toLowerCase()));
        const plannedByExternalId = new Map<string, FlatFilePlannedEntityRecord>();
        for (let i = 0; i < sliceRecords.length; i++) {
            const planned = sliceRecords[i];
            const mapped = mappedRecords[i];
            plannedByExternalId.set(planned.ExternalID, planned);
            applyDefaultsAndReferencesToMappedRecord(planned, mapped, slice);
            coerceMappedFieldsForEntity(mapped.MappedFields, entityDesc, refFieldNamesLower);
        }

        const refLookups = buildReferenceLookupsForSlice(slice, recordMapsByEntity);
        const parentNameByField = buildParentNameByFieldMap(slice);
        const selfRefFieldNames = (slice?.ReferenceMappings ?? [])
            .filter(r => r.ParentEntityName.toLowerCase() === entityName.toLowerCase())
            .map(r => r.DestinationField);

        if (selfRefFieldNames.length > 0) {
            const ordered = orderSelfReferencingRecords(mappedRecords, selfRefFieldNames);
            for (const mapped of ordered) {
                const resolution = ApplyResolvedReferences([mapped], refFieldNames, refLookups);
                if (resolution.Unresolved.length > 0) {
                    const miss = resolution.Unresolved[0];
                    await this.recordUnresolvedReference(
                        request,
                        entityName,
                        entityId,
                        miss,
                        plannedByExternalId,
                        parentNameByField,
                        entityMap,
                        runId,
                        result,
                        errors
                    );
                    continue;
                }
                const planned = plannedByExternalId.get(mapped.ExternalRecord.ExternalID);
                await this.persistSingleMappedRecord(
                    request,
                    entityName,
                    entityId,
                    mapped,
                    planned?.SourceRowNumber ?? 0,
                    entityMap,
                    runId,
                    result,
                    errors
                );
                const extKeyLower = mapped.ExternalRecord.ExternalID.toLowerCase();
                const savedEntry = entityMap.get(extKeyLower);
                if (savedEntry) {
                    for (const selfField of selfRefFieldNames) {
                        refLookups.get(selfField)?.set(extKeyLower, savedEntry.EntityRecordID);
                    }
                }
            }
            return;
        }

        const resolution =
            refFieldNames.length > 0
                ? ApplyResolvedReferences(mappedRecords, refFieldNames, refLookups)
                : { Resolved: mappedRecords, Unresolved: [] };

        for (const miss of resolution.Unresolved) {
            await this.recordUnresolvedReference(
                request,
                entityName,
                entityId,
                miss,
                plannedByExternalId,
                parentNameByField,
                entityMap,
                runId,
                result,
                errors
            );
        }

        for (const mapped of resolution.Resolved) {
            const planned = plannedByExternalId.get(mapped.ExternalRecord.ExternalID);
            await this.persistSingleMappedRecord(
                request,
                entityName,
                entityId,
                mapped,
                planned?.SourceRowNumber ?? 0,
                entityMap,
                runId,
                result,
                errors
            );
        }
    }

    private async recordUnresolvedReference(
        request: FlatFileImportRequest,
        entityName: string,
        entityId: string,
        miss: { Record: MappedRecord; Field: string; ExternalValue: string },
        plannedByExternalId: ReadonlyMap<string, FlatFilePlannedEntityRecord>,
        parentNameByField: ReadonlyMap<string, string>,
        entityMap: ReadonlyMap<string, FlatFileExistingRecordMapEntry>,
        runId: string | undefined,
        result: FlatFileEntityImportResult,
        errors: FlatFileImportRecordError[]
    ): Promise<void> {
        const planned = plannedByExternalId.get(miss.Record.ExternalRecord.ExternalID);
        const parentName = parentNameByField.get(miss.Field) ?? 'parent';
        result.RecordsProcessed++;
        result.RecordsErrored++;
        errors.push({
            EntityName: entityName,
            ExternalID: miss.Record.ExternalRecord.ExternalID,
            SourceRowNumber: planned?.SourceRowNumber ?? 0,
            ErrorCode: 'UNRESOLVED_REFERENCE',
            ErrorMessage: DescribeUnresolvedReference(miss, parentName),
        });
        if (this.runLogger && runId) {
            await this.runLogger.LogRecordDetail(
                {
                    RunID: runId,
                    EntityID: entityId || undefined,
                    EntityName: entityName,
                    RecordID: miss.Record.ExternalRecord.ExternalID,
                    Action: entityMap.has(miss.Record.ExternalRecord.ExternalID.toLowerCase()) ? 'UPDATE' : 'INSERT',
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
        errors: FlatFileImportRecordError[]
    ): Promise<void> {
        const externalId = mapped.ExternalRecord.ExternalID;
        const extKeyLower = externalId.toLowerCase();
        const contentHash = ComputeContentHash(mapped.MappedFields);
        const existing = entityMap.get(extKeyLower);

        result.RecordsProcessed++;

        const unchanged =
            existing !== undefined &&
            ((existing.ContentHash !== undefined && existing.ContentHash === contentHash) ||
                (Boolean(request.RetryOfRunID) && existing.ContentHash === undefined));

        if (unchanged && existing) {
            result.RecordsSkipped++;
            if (this.runLogger && runId) {
                await this.runLogger.LogRecordDetail(
                    {
                        RunID: runId,
                        EntityID: entityId || undefined,
                        EntityName: entityName,
                        RecordID: existing.EntityRecordID,
                        Action: 'SKIP',
                        IsSuccess: true,
                    },
                    request.ContextUser
                );
            }
            return;
        }

        try {
            const writeResult = await this.recordWriter({
                EntityName: entityName,
                EntityID: entityId || undefined,
                ExternalID: externalId,
                ExistingMJRecordID: existing?.EntityRecordID,
                MappedFields: mapped.MappedFields,
                ContentHash: contentHash,
                ContextUser: request.ContextUser,
            });

            if (!writeResult.Success || !writeResult.MJRecordID) {
                result.RecordsErrored++;
                errors.push({
                    EntityName: entityName,
                    ExternalID: externalId,
                    SourceRowNumber: sourceRowNumber,
                    ErrorCode: 'WRITE_ERROR',
                    ErrorMessage: writeResult.ErrorMessage ?? `Failed to save ${entityName} record '${externalId}'.`,
                });
                if (this.runLogger && runId) {
                    await this.runLogger.LogRecordDetail(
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
                return;
            }

            let mapUpsertFailed = false;
            try {
                await this.recordMapStore.Upsert(
                    {
                        CompanyIntegrationID: request.CompanyIntegrationID,
                        EntityID: entityId,
                        EntityName: entityName,
                        ExternalSystemRecordID: externalId,
                        EntityRecordID: writeResult.MJRecordID,
                        ContentHash: contentHash,
                        Origin: existing ? 'Adopted' : 'Created',
                    },
                    request.ContextUser
                );
            } catch (mapErr) {
                mapUpsertFailed = true;
                const mapMsg = mapErr instanceof Error ? mapErr.message : String(mapErr);
                result.RecordsErrored++;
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

            if (!mapUpsertFailed) {
                if (writeResult.Action === 'Skip') {
                    result.RecordsSkipped++;
                } else if (writeResult.Action === 'Update') {
                    result.RecordsUpdated++;
                } else {
                    result.RecordsCreated++;
                }
                entityMap.set(extKeyLower, {
                    EntityRecordID: writeResult.MJRecordID,
                    ContentHash: contentHash,
                });
            }

            if (this.runLogger && runId) {
                await this.runLogger.LogRecordDetail(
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
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            result.RecordsErrored++;
            errors.push({
                EntityName: entityName,
                ExternalID: externalId,
                SourceRowNumber: sourceRowNumber,
                ErrorCode: 'WRITE_ERROR',
                ErrorMessage: message,
            });
            if (this.runLogger && runId) {
                await this.runLogger.LogRecordDetail(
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
        }
    }

    // ─── Metadata & Store Resolution Helpers ─────────────────────────

    private resolveTargetEntities(
        explicitEntities?: readonly FlatFileEntityDescriptor[],
        targetEntityNames?: readonly string[],
        mappingSpec?: FlatFileMappingSpec
    ): FlatFileEntityDescriptor[] {
        if (explicitEntities && explicitEntities.length > 0) {
            return [...explicitEntities];
        }

        const provider = this.metadataProvider ?? Metadata.Provider;
        if (!provider || !Array.isArray(provider.Entities)) {
            return [];
        }

        const requestedNames = new Set<string>();
        for (const name of targetEntityNames ?? []) {
            if (name.trim().length > 0) {
                requestedNames.add(name.trim().toLowerCase());
            }
        }
        for (const slice of mappingSpec?.EntitySlices ?? []) {
            requestedNames.add(slice.TargetEntityName.trim().toLowerCase());
            for (const ref of slice.ReferenceMappings ?? []) {
                requestedNames.add(ref.ParentEntityName.trim().toLowerCase());
            }
        }

        const matched =
            requestedNames.size > 0
                ? provider.Entities.filter(e => requestedNames.has(e.Name.toLowerCase()))
                : provider.Entities;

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
        entities: readonly FlatFileEntityDescriptor[]
    ): Promise<Map<string, Set<string>>> {
        const merged = new Map<string, Set<string>>();
        if (request.ExistingParentKeysByEntity) {
            for (const [entityName, keys] of request.ExistingParentKeysByEntity.entries()) {
                merged.set(entityName, new Set(keys));
            }
        }
        if (!request.CompanyIntegrationID) {
            return merged;
        }

        const entityByNameLower = indexEntityDescriptorsByName(entities);
        const parentNames = collectReferencedParentEntityNames(spec);
        for (const parentName of parentNames) {
            const desc = entityByNameLower.get(parentName.toLowerCase());
            const existing = await this.recordMapStore.LoadByEntity(
                request.CompanyIntegrationID,
                desc?.Name ?? parentName,
                desc?.ID,
                request.ContextUser
            );
            const set = merged.get(parentName) ?? new Set<string>();
            for (const extKey of existing.keys()) {
                set.add(extKey);
            }
            merged.set(parentName, set);
        }
        return merged;
    }

    private async loadAllEntityRecordMaps(
        companyIntegrationID: string,
        spec: FlatFileMappingSpec,
        entityByNameLower: ReadonlyMap<string, FlatFileEntityDescriptor>,
        contextUser: UserInfo
    ): Promise<Map<string, Map<string, FlatFileExistingRecordMapEntry>>> {
        const namesToLoad = new Set<string>();
        for (const slice of spec.EntitySlices) {
            namesToLoad.add(slice.TargetEntityName);
            for (const ref of slice.ReferenceMappings ?? []) {
                namesToLoad.add(ref.ParentEntityName);
            }
        }

        const result = new Map<string, Map<string, FlatFileExistingRecordMapEntry>>();
        for (const name of namesToLoad) {
            const desc = entityByNameLower.get(name.toLowerCase());
            const loaded = await this.recordMapStore.LoadByEntity(
                companyIntegrationID,
                desc?.Name ?? name,
                desc?.ID,
                contextUser
            );
            result.set(name.toLowerCase(), loaded);
        }
        return result;
    }

    private async maybePersistSavedLayout(
        request: FlatFileImportRequest,
        sheets: readonly FlatFileParsedSheet[],
        success: boolean
    ): Promise<boolean> {
        const shouldSave = request.SaveLayoutForReuse ?? request.MappingSpec.SaveLayoutForReuse ?? false;
        if (!shouldSave || !success || !request.CompanyIntegrationID) {
            return false;
        }
        const primarySheet = sheets[0];
        const layout: FlatFileSavedLayout = {
            LayoutID: request.MappingSpec.LayoutFingerprintHash || `layout-${Date.now()}`,
            Name: request.MappingSpec.Name,
            CompanyIntegrationID: request.CompanyIntegrationID,
            FingerprintHash: request.MappingSpec.LayoutFingerprintHash || primarySheet?.Fingerprint.Hash || '',
            NormalizedHeaders: primarySheet?.Fingerprint.NormalizedHeaders ?? [],
            MappingSpec: request.MappingSpec,
            UpdatedAt: new Date().toISOString(),
            UsageCount: 1,
        };
        try {
            await this.layoutStore.SaveLayout(request.CompanyIntegrationID, layout, request.ContextUser);
        } catch (err) {
            LogError(
                `[FlatFileImportOrchestrator] Import succeeded, but failed to persist saved layout '${layout.Name}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return false;
        }
        if (this.entityMapSyncer) {
            try {
                await this.entityMapSyncer(request.CompanyIntegrationID, layout, request.ContextUser);
            } catch (err) {
                LogError(
                    `[FlatFileImportOrchestrator] Failed to sync layout to EntityMaps/FieldMaps: ${
                        err instanceof Error ? err.message : String(err)
                    }`
                );
            }
        }
        return true;
    }

    // ─── Default Live MJ Persistence Implementations ─────────────────

    private async defaultWriteRecord(
        input: FlatFileRecordWriteInput
    ): Promise<FlatFileRecordWriteResult> {
        const md = this.metadataProvider ?? new Metadata();
        const entity = await md.GetEntityObject<BaseEntity>(input.EntityName, input.ContextUser);

        let isUpdate = false;
        if (input.ExistingMJRecordID) {
            const compositeKey = new CompositeKey();
            compositeKey.LoadFromURLSegment(entity.EntityInfo, input.ExistingMJRecordID);
            const loaded = await entity.InnerLoad(compositeKey);
            if (loaded) {
                isUpdate = true;
            } else {
                // InnerLoad calls init() on unsaved entities; restore defaults and PK generation before recreating.
                entity.NewRecord();
            }
        }

        const payload: Record<string, unknown> = { ...input.MappedFields };
        if (entity.GetFieldByName(CONTENT_HASH_COLUMN)) {
            payload[CONTENT_HASH_COLUMN] = input.ContentHash;
        }
        try {
            entity.SetMany(payload, false);
        } catch (setErr) {
            return {
                Success: false,
                Action: isUpdate ? 'Update' : 'Create',
                ErrorMessage: setErr instanceof Error ? setErr.message : String(setErr),
            };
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

        const recordId = entity.PrimaryKey.ToCompactURLSegment();
        return {
            Success: true,
            MJRecordID: recordId,
            Action: isUpdate ? 'Update' : 'Create',
        };
    }

    private createDefaultRecordMapStore(): FlatFileRecordMapStore {
        return {
            LoadByEntity: async (companyIntegrationID, _entityName, entityID, contextUser) => {
                const map = new Map<string, FlatFileExistingRecordMapEntry>();
                if (!companyIntegrationID || !entityID) {
                    return map;
                }
                const filter = buildRecordMapFilter(
                    this.metadataProvider ?? Metadata.Provider,
                    companyIntegrationID,
                    entityID
                );
                const rv = new RunView(resolveRunViewProvider(this.runViewProvider, this.metadataProvider));
                const viewResult = await rv.RunView<{
                    ExternalSystemRecordID: string;
                    EntityRecordID: string;
                }>(
                    {
                        EntityName: 'MJ: Company Integration Record Maps',
                        ExtraFilter: filter,
                        Fields: ['ExternalSystemRecordID', 'EntityRecordID'],
                        IgnoreMaxRows: true,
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
                    map.set(row.ExternalSystemRecordID.toLowerCase(), {
                        EntityRecordID: row.EntityRecordID,
                    });
                }
                if (map.size > 0) {
                    await hydrateContentHashesFromTargetEntity(
                        this.metadataProvider ?? Metadata.Provider,
                        resolveRunViewProvider(this.runViewProvider, this.metadataProvider),
                        entityID,
                        map,
                        contextUser
                    );
                }
                return map;
            },
            Upsert: async (entry, contextUser) => {
                if (!entry.CompanyIntegrationID || !entry.EntityID) {
                    return;
                }
                const rv = new RunView(resolveRunViewProvider(this.runViewProvider, this.metadataProvider));
                const filter = buildSingleRecordMapFilter(
                    this.metadataProvider ?? Metadata.Provider,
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
                    mapEntity = await md.GetEntityObject<MJCompanyIntegrationRecordMapEntity>(
                        'MJ: Company Integration Record Maps',
                        contextUser
                    );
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
                const loaded = await ci.Load(companyIntegrationID);
                if (!loaded) {
                    return [];
                }
                return ReadSavedFlatFileLayouts(ci.Configuration);
            },
            SaveLayout: async (companyIntegrationID, layout, contextUser) => {
                const md = this.metadataProvider ?? new Metadata();
                const ci = await md.GetEntityObject<MJCompanyIntegrationEntity>(
                    'MJ: Company Integrations',
                    contextUser
                );
                const loaded = await ci.Load(companyIntegrationID);
                if (!loaded) {
                    throw new Error(`CompanyIntegration '${companyIntegrationID}' could not be loaded to save layout.`);
                }
                ci.Configuration = UpsertSavedFlatFileLayout(ci.Configuration, layout);
                const saved = await ci.Save();
                if (!saved) {
                    throw new Error(
                        `Failed to save flat-file layout on CompanyIntegration: ${ci.LatestResult?.CompleteMessage ?? 'unknown error'}`
                    );
                }
                if (!this.entityMapSyncer) {
                    try {
                        await SyncFlatFileLayoutToEntityMaps(
                            companyIntegrationID,
                            layout,
                            contextUser,
                            this.metadataProvider,
                            this.runViewProvider
                        );
                    } catch (err) {
                        LogError(
                            `[FlatFileImportOrchestrator] Failed to mirror flat-file layout into EntityMaps/FieldMaps: ${
                                err instanceof Error ? err.message : String(err)
                            }`
                        );
                    }
                }
            },
        };
    }
}

/**
 * Creates a live MJ `FlatFileRunLogger` backed by `MJ: Company Integration Runs` and
 * `MJ: Company Integration Run Details` entities.
 */
export function CreateMJFlatFileRunLogger(provider?: IMetadataProvider): FlatFileRunLogger {
    return {
        StartRun: async (info, contextUser) => {
            const md = provider ?? new Metadata();
            const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
                'MJ: Company Integration Runs',
                contextUser
            );
            run.CompanyIntegrationID = info.CompanyIntegrationID;
            run.RunByUserID = contextUser.ID;
            run.StartedAt = new Date();
            run.TotalRecords = info.TotalPlannedRecords;
            run.Status = 'In Progress';
            run.ConfigData = JSON.stringify({
                LayoutName: info.LayoutName,
                RetryOfRunID: info.RetryOfRunID ?? null,
            });
            const saved = await run.Save();
            if (!saved) {
                throw new Error(
                    `Failed to create integration run record: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
            return run.ID;
        },
        LogRecordDetail: async (detail, contextUser) => {
            if (!detail.EntityID) {
                return;
            }
            const md = provider ?? new Metadata();
            const row = await md.GetEntityObject<MJCompanyIntegrationRunDetailEntity>(
                'MJ: Company Integration Run Details',
                contextUser
            );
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
            const md = provider ?? new Metadata();
            const run = await md.GetEntityObject<MJCompanyIntegrationRunEntity>(
                'MJ: Company Integration Runs',
                contextUser
            );
            const loaded = await run.Load(info.RunID);
            if (!loaded) {
                return;
            }
            run.EndedAt = new Date();
            run.Status = info.Status;
            run.TotalRecords = info.TotalRecords;
            run.Comments = info.Comments;
            run.ErrorLog = info.ErrorLog ?? null;
            const saved = await run.Save();
            if (!saved) {
                LogError(
                    `[FlatFileImportOrchestrator] Failed to finalize run '${info.RunID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        },
    };
}

// ─── Internal Helpers ────────────────────────────────────────────────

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

    return {
        LayoutID: layoutId,
        Name: name,
        CompanyIntegrationID: companyIntegrationId,
        FingerprintHash: fingerprintHash,
        NormalizedHeaders: normalizedHeaders,
        MappingSpec: spec,
        UpdatedAt: updatedAt,
        UsageCount: usageCount,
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

function parseAllInputFiles(files: readonly FlatFileInputFile[]): FlatFileParsedSheet[] {
    const sheets: FlatFileParsedSheet[] = [];
    for (const file of files) {
        const parseInput: FlatFileParseInput = {
            FileName: file.FileName,
            ContentText: file.ContentText,
            ContentBytes:
                file.ContentBytes ??
                (file.ContentBase64 ? DecodeBase64ToUint8Array(file.ContentBase64) : undefined),
            Format: file.Format,
            Delimiter: file.Delimiter,
            SheetName: file.SheetName,
            HasHeaderRow: file.HasHeaderRow,
        };
        sheets.push(...ParseFlatFileInput(parseInput));
    }
    return sheets;
}

function indexEntityDescriptorsByName(
    entities: readonly FlatFileEntityDescriptor[]
): Map<string, FlatFileEntityDescriptor> {
    const map = new Map<string, FlatFileEntityDescriptor>();
    for (const entity of entities) {
        map.set(entity.Name.toLowerCase(), entity);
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
            const lower = entityName.toLowerCase();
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
    const lower = entityName.toLowerCase();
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
    for (const fm of slice?.FieldMappings ?? []) {
        const current = mapped.MappedFields[fm.DestinationField];
        const isEmpty =
            current === undefined ||
            current === null ||
            (typeof current === 'string' && current.trim().length === 0);
        if (isEmpty && fm.DefaultValue !== undefined && fm.DefaultValue !== null) {
            mapped.MappedFields[fm.DestinationField] = fm.DefaultValue;
        }
    }

    const seqField = slice?.RowExpansion?.SequenceFieldName;
    if (seqField && planned.ExpansionIndex !== undefined) {
        mapped.MappedFields[seqField] = planned.ExpansionIndex;
    }

    for (const [destField, ref] of Object.entries(planned.ParentReferences)) {
        mapped.MappedFields[destField] = ref.ParentExternalID;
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
    selfRefFields: readonly string[]
): MappedRecord[] {
    if (records.length <= 1) {
        return [...records];
    }

    const indexByExtLower = new Map<string, number>();
    for (let i = 0; i < records.length; i++) {
        const extLower = records[i].ExternalRecord.ExternalID.trim().toLowerCase();
        if (extLower.length > 0 && !indexByExtLower.has(extLower)) {
            indexByExtLower.set(extLower, i);
        }
    }

    const inDegree = new Array<number>(records.length).fill(0);
    const childrenByParentIdx = new Map<number, number[]>();

    for (let i = 0; i < records.length; i++) {
        const deps = new Set<number>();
        for (const field of selfRefFields) {
            const raw = records[i].MappedFields[field];
            if (raw === null || raw === undefined) continue;
            const parentLower = String(raw).trim().toLowerCase();
            if (!parentLower) continue;
            const parentIdx = indexByExtLower.get(parentLower);
            if (parentIdx !== undefined && parentIdx !== i) {
                deps.add(parentIdx);
            }
        }
        inDegree[i] = deps.size;
        for (const parentIdx of deps) {
            const list = childrenByParentIdx.get(parentIdx) ?? [];
            list.push(i);
            childrenByParentIdx.set(parentIdx, list);
        }
    }

    const queue: number[] = [];
    for (let i = 0; i < records.length; i++) {
        if (inDegree[i] === 0) {
            queue.push(i);
        }
    }

    const ordered: MappedRecord[] = [];
    const placed = new Set<number>();
    let head = 0;
    while (head < queue.length) {
        const idx = queue[head++];
        placed.add(idx);
        ordered.push(records[idx]);
        for (const childIdx of childrenByParentIdx.get(idx) ?? []) {
            inDegree[childIdx]--;
            if (inDegree[childIdx] === 0) {
                queue.push(childIdx);
            }
        }
    }

    // Append any remaining cyclic rows in original order so they emit clean UNRESOLVED_REFERENCE errors.
    for (let i = 0; i < records.length; i++) {
        if (!placed.has(i)) {
            ordered.push(records[i]);
        }
    }
    return ordered;
}

function collectReferenceFieldNames(slice: FlatFileEntitySliceSpec | undefined): string[] {
    return (slice?.ReferenceMappings ?? []).map(r => r.DestinationField);
}

function buildParentNameByFieldMap(slice: FlatFileEntitySliceSpec | undefined): Map<string, string> {
    const map = new Map<string, string>();
    for (const ref of slice?.ReferenceMappings ?? []) {
        map.set(ref.DestinationField, ref.ParentEntityName);
    }
    return map;
}

function buildReferenceLookupsForSlice(
    slice: FlatFileEntitySliceSpec | undefined,
    recordMapsByEntity: ReadonlyMap<string, ReadonlyMap<string, FlatFileExistingRecordMapEntry>>
): ReferenceLookups {
    const lookups: ReferenceLookups = new Map();
    for (const ref of slice?.ReferenceMappings ?? []) {
        const parentMap = recordMapsByEntity.get(ref.ParentEntityName.toLowerCase());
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
    provider: IMetadataProvider | undefined,
    companyIntegrationID: string,
    entityID: string
): string {
    if (provider instanceof DatabaseProviderBase) {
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
    contextUser: UserInfo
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
    const recordIds = Array.from(recordMap.values()).map(e => e.EntityRecordID);
    const hashByRecordId = new Map<string, string>();
    const chunkSize = 500;
    const q = metadataProvider instanceof DatabaseProviderBase ? metadataProvider.Dialect : null;

    for (let i = 0; i < recordIds.length; i += chunkSize) {
        const chunk = recordIds.slice(i, i + chunkSize);
        const extraFilter = q
            ? BuildContentHashPrefetchFilter([pkName], chunk, q)
            : `${pkName} IN (${chunk.map(id => `'${EscapeSQLString(id)}'`).join(',')})`;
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
    }
    for (const entry of recordMap.values()) {
        const hash = hashByRecordId.get(entry.EntityRecordID.toLowerCase());
        if (hash) {
            entry.ContentHash = hash;
        }
    }
}

function buildSingleRecordMapFilter(
    provider: IMetadataProvider | undefined,
    companyIntegrationID: string,
    entityID: string,
    externalID: string
): string {
    const base = buildRecordMapFilter(provider, companyIntegrationID, entityID);
    if (provider instanceof DatabaseProviderBase) {
        const q = provider.Dialect;
        return `${base} AND ${q.QuoteIdentifier('ExternalSystemRecordID')}=${QuoteTextLiteral(externalID, q)}`;
    }
    return `${base} AND ExternalSystemRecordID='${EscapeSQLString(externalID)}'`;
}
