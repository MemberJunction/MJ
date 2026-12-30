/**
 * Thin `@memberjunction/core-entities` facade & singleton subclass delegating the real
 * production SpreadsheetEngine (90+ formula functions, dynamic arrays, spill ranges,
 * conditional formatting, data validation, sorts, filters, charts, freeze panes,
 * XLSX/ODS/CSV import/export) to `@memberjunction/artifacts-core` (L0) and injecting
 * the default MemberJunction host adapter (`RunView`, `QueryEngine`, `ArtifactPermissionEngine`,
 * `ArtifactEvaluateAiFormulaOperation`, `DocumentLiveBlockEngine`, `GetGlobalObjectStore`).
 */

import {
    IMetadataProvider,
    LogError,
    LogWarning,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    GetGlobalObjectStore,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    BuildLiveTableFrozenSnapshotCacheKey as CoreBuildLiveTableFrozenSnapshotCacheKey,
    BuildLiveTableIdentityBinding as CoreBuildLiveTableIdentityBinding,
    BuildSparklineValue as CoreBuildSparklineValue,
    ColumnIndexToLetter as CoreColumnIndexToLetter,
    ColumnLetterToIndex as CoreColumnLetterToIndex,
    CompileSafeUserRegex as CoreCompileSafeUserRegex,
    DecodeUtf8Fallback as CoreDecodeUtf8Fallback,
    EXCEL_MAX_COLS as CORE_EXCEL_MAX_COLS,
    EXCEL_MAX_ROWS as CORE_EXCEL_MAX_ROWS,
    EncodeUtf8Fallback as CoreEncodeUtf8Fallback,
    FormatCellAddress as CoreFormatCellAddress,
    GetSafeRegexBatchSandboxExecutor as CoreGetSafeRegexBatchSandboxExecutor,
    GetSafeRegexSandboxExecutor as CoreGetSafeRegexSandboxExecutor,
    GetSpreadsheetWorkerRunner as CoreGetSpreadsheetWorkerRunner,
    IsSafeUserRegex as CoreIsSafeUserRegex,
    MAX_AST_DEPTH as CORE_MAX_AST_DEPTH,
    MAX_CELL_STRING_LENGTH as CORE_MAX_CELL_STRING_LENGTH,
    MAX_DAG_EDGES_PER_WORKBOOK as CORE_MAX_DAG_EDGES_PER_WORKBOOK,
    MAX_DAG_EXPANDED_WIDE_EDGES as CORE_MAX_DAG_EXPANDED_WIDE_EDGES,
    MAX_DAG_RANGE_WATCHERS as CORE_MAX_DAG_RANGE_WATCHERS,
    MAX_EVAL_MATRIX_CELLS_PER_FORMULA as CORE_MAX_EVAL_MATRIX_CELLS_PER_FORMULA,
    MAX_EVAL_MATRIX_CELLS_PER_WORKBOOK as CORE_MAX_EVAL_MATRIX_CELLS_PER_WORKBOOK,
    MAX_EVAL_OPS_PER_WORKBOOK as CORE_MAX_EVAL_OPS_PER_WORKBOOK,
    MAX_EVAL_TIME_MS as CORE_MAX_EVAL_TIME_MS,
    MAX_EXPORT_CSV_CELLS as CORE_MAX_EXPORT_CSV_CELLS,
    MAX_FORMULA_LENGTH as CORE_MAX_FORMULA_LENGTH,
    MAX_IMPORTED_FORMULA_BYTES as CORE_MAX_IMPORTED_FORMULA_BYTES,
    MAX_IMPORT_DRAWING_ANCHORS as CORE_MAX_IMPORT_DRAWING_ANCHORS,
    MAX_IMPORT_SHEETS as CORE_MAX_IMPORT_SHEETS,
    MAX_IMPORT_WORKBOOK_ARRAY_ANCHORS as CORE_MAX_IMPORT_WORKBOOK_ARRAY_ANCHORS,
    MAX_IMPORT_WORKBOOK_CELLS as CORE_MAX_IMPORT_WORKBOOK_CELLS,
    MAX_IMPORT_WORKBOOK_CHARTS as CORE_MAX_IMPORT_WORKBOOK_CHARTS,
    MAX_IMPORT_WORKBOOK_COL_TAGS as CORE_MAX_IMPORT_WORKBOOK_COL_TAGS,
    MAX_IMPORT_WORKBOOK_CONDITIONAL_FORMATS as CORE_MAX_IMPORT_WORKBOOK_CONDITIONAL_FORMATS,
    MAX_IMPORT_WORKBOOK_EMBEDDED_ARTIFACTS as CORE_MAX_IMPORT_WORKBOOK_EMBEDDED_ARTIFACTS,
    MAX_IMPORT_WORKBOOK_FORMULAS as CORE_MAX_IMPORT_WORKBOOK_FORMULAS,
    MAX_IMPORT_WORKBOOK_LIVE_TABLES as CORE_MAX_IMPORT_WORKBOOK_LIVE_TABLES,
    MAX_IMPORT_WORKBOOK_MERGE_RANGES as CORE_MAX_IMPORT_WORKBOOK_MERGE_RANGES,
    MAX_PROTECTED_RANGES_PER_WORKBOOK as CORE_MAX_PROTECTED_RANGES_PER_WORKBOOK,
    MAX_VALIDATION_ALLOWED_VALUES as CORE_MAX_VALIDATION_ALLOWED_VALUES,
    MAX_VALIDATION_CHECKS_PER_WORKBOOK as CORE_MAX_VALIDATION_CHECKS_PER_WORKBOOK,
    MAX_VALIDATION_RULES_PER_SHEET as CORE_MAX_VALIDATION_RULES_PER_SHEET,
    MAX_XLSX_COMPRESSED_BYTES as CORE_MAX_XLSX_COMPRESSED_BYTES,
    MAX_XLSX_ENTRY_BYTES as CORE_MAX_XLSX_ENTRY_BYTES,
    MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES as CORE_MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES,
    ParseCellAddress as CoreParseCellAddress,
    ParseRangeAddress as CoreParseRangeAddress,
    ParseSparklineValue as CoreParseSparklineValue,
    RegisterArtifactsGlobalStoreProvider,
    RegisterSafeRegexBatchSandboxExecutor as CoreRegisterSafeRegexBatchSandboxExecutor,
    RegisterSafeRegexSandboxExecutor as CoreRegisterSafeRegexSandboxExecutor,
    RegisterSpreadsheetWorkerRunner as CoreRegisterSpreadsheetWorkerRunner,
    SPARKLINE_VALUE_PREFIX as CORE_SPARKLINE_VALUE_PREFIX,
    SafeRegexSearchBatchDetailed as CoreSafeRegexSearchBatchDetailed,
    SafeRegexSearchDetailed as CoreSafeRegexSearchDetailed,
    SafeRegexTest as CoreSafeRegexTest,
    SanitizeWorksheetName as CoreSanitizeWorksheetName,
    SetSpreadsheetWorkerIsolationRequired as CoreSetSpreadsheetWorkerIsolationRequired,
    SpreadsheetEngine as CoreSpreadsheetEngine,
    ValidateExtraFilter as CoreValidateExtraFilter,
    XlsxOpenXmlAdapter as CoreXlsxOpenXmlAdapter,
    type DocumentBlockExecutionResult,
    type DocumentFrozenSnapshot as CoreDocumentFrozenSnapshot,
    type ParsedMjAiFormulaCall as CoreParsedMjAiFormulaCall,
    type ParsedMjCustomFunctionCall as CoreParsedMjCustomFunctionCall,
    type ParsedSparklineValue as CoreParsedSparklineValue,
    type RefreshLiveTablesOptions as CoreRefreshLiveTablesOptions,
    type SafeRegexBatchDetailedResult as CoreSafeRegexBatchDetailedResult,
    type SafeRegexBatchSandboxExecutor as CoreSafeRegexBatchSandboxExecutor,
    type SafeRegexBatchSandboxResult as CoreSafeRegexBatchSandboxResult,
    type SafeRegexSandboxExecutor as CoreSafeRegexSandboxExecutor,
    type SafeRegexSearchResult as CoreSafeRegexSearchResult,
    type SpreadsheetAiEvaluationOptions as CoreSpreadsheetAiEvaluationOptions,
    type SpreadsheetAiEvaluationResult as CoreSpreadsheetAiEvaluationResult,
    type SpreadsheetCalculatedColumnSpec as CoreSpreadsheetCalculatedColumnSpec,
    type SpreadsheetCellEditContext as CoreSpreadsheetCellEditContext,
    type SpreadsheetCellFormatType as CoreSpreadsheetCellFormatType,
    type SpreadsheetCellSpec as CoreSpreadsheetCellSpec,
    type SpreadsheetCellStyleSpec as CoreSpreadsheetCellStyleSpec,
    type SpreadsheetCellValue as CoreSpreadsheetCellValue,
    type SpreadsheetChartDataset as CoreSpreadsheetChartDataset,
    type SpreadsheetChartSpec as CoreSpreadsheetChartSpec,
    type SpreadsheetChartType as CoreSpreadsheetChartType,
    type SpreadsheetColumnSpec as CoreSpreadsheetColumnSpec,
    type SpreadsheetConditionalFormatRuleSpec as CoreSpreadsheetConditionalFormatRuleSpec,
    type SpreadsheetEmbeddedArtifactSpec as CoreSpreadsheetEmbeddedArtifactSpec,
    type SpreadsheetFilterSpec as CoreSpreadsheetFilterSpec,
    type SpreadsheetHostAdapter,
    type SpreadsheetImportRangeRequest as CoreSpreadsheetImportRangeRequest,
    type SpreadsheetLiveTableSpec as CoreSpreadsheetLiveTableSpec,
    type SpreadsheetMjEvaluationOptions as CoreSpreadsheetMjEvaluationOptions,
    type SpreadsheetNamedRangeSpec as CoreSpreadsheetNamedRangeSpec,
    type SpreadsheetProtectedRangeSpec as CoreSpreadsheetProtectedRangeSpec,
    type SpreadsheetRowSpec as CoreSpreadsheetRowSpec,
    type SpreadsheetSortSpec as CoreSpreadsheetSortSpec,
    type SpreadsheetValidationRuleSpec as CoreSpreadsheetValidationRuleSpec,
    type SpreadsheetWorkerIsolationRunner as CoreSpreadsheetWorkerIsolationRunner,
    type SpreadsheetXlsxExportOptions as CoreSpreadsheetXlsxExportOptions,
    type WorkbookSpec as CoreWorkbookSpec,
    type WorksheetSpec as CoreWorksheetSpec,
} from '@memberjunction/artifacts-core';
import { QueryEngine } from '../engines/QueryEngine.js';
import { ArtifactPermissionEngine } from './ArtifactPermissionDelegate.js';
import { ArtifactEvaluateAiFormulaOperation } from '../generated/remote_operations.js';
import { DocumentLiveBlockEngine } from './DocumentLiveBlockEngine.js';

export type DocumentFrozenSnapshot = CoreDocumentFrozenSnapshot;
export type SafeRegexSearchResult = CoreSafeRegexSearchResult;
export type SafeRegexSandboxExecutor = CoreSafeRegexSandboxExecutor;
export type SafeRegexBatchSandboxResult = CoreSafeRegexBatchSandboxResult;
export type SafeRegexBatchSandboxExecutor = CoreSafeRegexBatchSandboxExecutor;
export type SafeRegexBatchDetailedResult = CoreSafeRegexBatchDetailedResult;
export type SpreadsheetCellFormatType = CoreSpreadsheetCellFormatType;
export type SpreadsheetCellStyleSpec = CoreSpreadsheetCellStyleSpec;
export type SpreadsheetCellValue = CoreSpreadsheetCellValue;
export type SpreadsheetCellSpec = CoreSpreadsheetCellSpec;
export type SpreadsheetProtectedRangeSpec = CoreSpreadsheetProtectedRangeSpec;
export type SpreadsheetCellEditContext = CoreSpreadsheetCellEditContext;
export type SpreadsheetRowSpec = CoreSpreadsheetRowSpec;
export type SpreadsheetColumnSpec = CoreSpreadsheetColumnSpec;
export type SpreadsheetSortSpec = CoreSpreadsheetSortSpec;
export type SpreadsheetFilterSpec = CoreSpreadsheetFilterSpec;
export type SpreadsheetValidationRuleSpec = CoreSpreadsheetValidationRuleSpec;
export type SpreadsheetConditionalFormatRuleSpec = CoreSpreadsheetConditionalFormatRuleSpec;
export type SpreadsheetCalculatedColumnSpec = CoreSpreadsheetCalculatedColumnSpec;
export type SpreadsheetLiveTableSpec = CoreSpreadsheetLiveTableSpec;
export type SpreadsheetChartType = CoreSpreadsheetChartType;
export type SpreadsheetChartSpec = CoreSpreadsheetChartSpec;
export type SpreadsheetChartDataset = CoreSpreadsheetChartDataset;
export type SpreadsheetEmbeddedArtifactSpec = CoreSpreadsheetEmbeddedArtifactSpec;
export type SpreadsheetNamedRangeSpec = CoreSpreadsheetNamedRangeSpec;
export type WorksheetSpec = CoreWorksheetSpec;
export type WorkbookSpec = CoreWorkbookSpec;
export type ParsedMjCustomFunctionCall = CoreParsedMjCustomFunctionCall;
export type SpreadsheetImportRangeRequest = Omit<
    CoreSpreadsheetImportRangeRequest,
    'ContextUser' | 'Provider'
> & {
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
};
export type ParsedMjAiFormulaCall = CoreParsedMjAiFormulaCall;
export type SpreadsheetMjEvaluationOptions = Omit<
    CoreSpreadsheetMjEvaluationOptions,
    'ImportRangeResolver'
> & {
    ImportRangeResolver?: (request: SpreadsheetImportRangeRequest) => Promise<DocumentBlockExecutionResult>;
};
export type SpreadsheetAiEvaluationOptions = CoreSpreadsheetAiEvaluationOptions;
export type SpreadsheetAiEvaluationResult = CoreSpreadsheetAiEvaluationResult;
export type RefreshLiveTablesOptions = CoreRefreshLiveTablesOptions;
export type SpreadsheetXlsxExportOptions = Omit<
    CoreSpreadsheetXlsxExportOptions,
    'ContextUser' | 'Provider'
> & {
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
};
export type SpreadsheetWorkerIsolationRunner = CoreSpreadsheetWorkerIsolationRunner;
export type ParsedSparklineValue = CoreParsedSparklineValue;

export const IsSafeUserRegex = CoreIsSafeUserRegex;
export const CompileSafeUserRegex = CoreCompileSafeUserRegex;
export const RegisterSafeRegexSandboxExecutor = CoreRegisterSafeRegexSandboxExecutor;
export const GetSafeRegexSandboxExecutor = CoreGetSafeRegexSandboxExecutor;
export const RegisterSafeRegexBatchSandboxExecutor = CoreRegisterSafeRegexBatchSandboxExecutor;
export const GetSafeRegexBatchSandboxExecutor = CoreGetSafeRegexBatchSandboxExecutor;
export const EncodeUtf8Fallback = CoreEncodeUtf8Fallback;
export const DecodeUtf8Fallback = CoreDecodeUtf8Fallback;
export const SafeRegexSearchDetailed = CoreSafeRegexSearchDetailed;
export const SafeRegexTest = CoreSafeRegexTest;
export const SafeRegexSearchBatchDetailed = CoreSafeRegexSearchBatchDetailed;
export const MAX_XLSX_COMPRESSED_BYTES = CORE_MAX_XLSX_COMPRESSED_BYTES;
export const MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES = CORE_MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES;
export const MAX_XLSX_ENTRY_BYTES = CORE_MAX_XLSX_ENTRY_BYTES;
export const MAX_FORMULA_LENGTH = CORE_MAX_FORMULA_LENGTH;
export const MAX_AST_DEPTH = CORE_MAX_AST_DEPTH;
export const MAX_EVAL_OPS_PER_WORKBOOK = CORE_MAX_EVAL_OPS_PER_WORKBOOK;
export const MAX_EVAL_TIME_MS = CORE_MAX_EVAL_TIME_MS;
export const MAX_CELL_STRING_LENGTH = CORE_MAX_CELL_STRING_LENGTH;
export const MAX_EXPORT_CSV_CELLS = CORE_MAX_EXPORT_CSV_CELLS;
export const BuildLiveTableIdentityBinding = CoreBuildLiveTableIdentityBinding;
export const BuildLiveTableFrozenSnapshotCacheKey = CoreBuildLiveTableFrozenSnapshotCacheKey;
export const SanitizeWorksheetName = CoreSanitizeWorksheetName;
export const ColumnIndexToLetter = CoreColumnIndexToLetter;
export const ColumnLetterToIndex = CoreColumnLetterToIndex;
export const ParseCellAddress = CoreParseCellAddress;
export const FormatCellAddress = CoreFormatCellAddress;
export const ParseRangeAddress = CoreParseRangeAddress;
export const EXCEL_MAX_ROWS = CORE_EXCEL_MAX_ROWS;
export const EXCEL_MAX_COLS = CORE_EXCEL_MAX_COLS;
export const MAX_IMPORT_SHEETS = CORE_MAX_IMPORT_SHEETS;
export const MAX_IMPORT_WORKBOOK_CELLS = CORE_MAX_IMPORT_WORKBOOK_CELLS;
export const MAX_IMPORT_WORKBOOK_FORMULAS = CORE_MAX_IMPORT_WORKBOOK_FORMULAS;
export const MAX_IMPORT_WORKBOOK_ARRAY_ANCHORS = CORE_MAX_IMPORT_WORKBOOK_ARRAY_ANCHORS;
export const MAX_IMPORT_WORKBOOK_COL_TAGS = CORE_MAX_IMPORT_WORKBOOK_COL_TAGS;
export const MAX_VALIDATION_RULES_PER_SHEET = CORE_MAX_VALIDATION_RULES_PER_SHEET;
export const MAX_PROTECTED_RANGES_PER_WORKBOOK = CORE_MAX_PROTECTED_RANGES_PER_WORKBOOK;
export const MAX_VALIDATION_ALLOWED_VALUES = CORE_MAX_VALIDATION_ALLOWED_VALUES;
export const MAX_VALIDATION_CHECKS_PER_WORKBOOK = CORE_MAX_VALIDATION_CHECKS_PER_WORKBOOK;
export const MAX_IMPORT_WORKBOOK_MERGE_RANGES = CORE_MAX_IMPORT_WORKBOOK_MERGE_RANGES;
export const MAX_IMPORT_WORKBOOK_CHARTS = CORE_MAX_IMPORT_WORKBOOK_CHARTS;
export const MAX_IMPORT_DRAWING_ANCHORS = CORE_MAX_IMPORT_DRAWING_ANCHORS;
export const MAX_IMPORT_WORKBOOK_CONDITIONAL_FORMATS = CORE_MAX_IMPORT_WORKBOOK_CONDITIONAL_FORMATS;
export const MAX_IMPORT_WORKBOOK_LIVE_TABLES = CORE_MAX_IMPORT_WORKBOOK_LIVE_TABLES;
export const MAX_IMPORT_WORKBOOK_EMBEDDED_ARTIFACTS = CORE_MAX_IMPORT_WORKBOOK_EMBEDDED_ARTIFACTS;
export const MAX_IMPORTED_FORMULA_BYTES = CORE_MAX_IMPORTED_FORMULA_BYTES;
export const MAX_DAG_EDGES_PER_WORKBOOK = CORE_MAX_DAG_EDGES_PER_WORKBOOK;
export const MAX_DAG_EXPANDED_WIDE_EDGES = CORE_MAX_DAG_EXPANDED_WIDE_EDGES;
export const MAX_DAG_RANGE_WATCHERS = CORE_MAX_DAG_RANGE_WATCHERS;
export const MAX_EVAL_MATRIX_CELLS_PER_FORMULA = CORE_MAX_EVAL_MATRIX_CELLS_PER_FORMULA;
export const MAX_EVAL_MATRIX_CELLS_PER_WORKBOOK = CORE_MAX_EVAL_MATRIX_CELLS_PER_WORKBOOK;
export const RegisterSpreadsheetWorkerRunner = CoreRegisterSpreadsheetWorkerRunner;
export const SetSpreadsheetWorkerIsolationRequired = CoreSetSpreadsheetWorkerIsolationRequired;
export const GetSpreadsheetWorkerRunner = CoreGetSpreadsheetWorkerRunner;
export const ValidateExtraFilter = CoreValidateExtraFilter;
export const SPARKLINE_VALUE_PREFIX = CORE_SPARKLINE_VALUE_PREFIX;
export const BuildSparklineValue = CoreBuildSparklineValue;
export const ParseSparklineValue = CoreParseSparklineValue;

// Keep `@memberjunction/artifacts-core` global store keys aligned with `@memberjunction/global`.
RegisterArtifactsGlobalStoreProvider(() => GetGlobalObjectStore());

function createDefaultMJSpreadsheetHostAdapter(): SpreadsheetHostAdapter {
    return {
        GetDefaultProvider: () => Metadata.Provider, // global-provider-ok: fallback when caller omits explicit provider parameter
        LogError: (message) => LogError(message),
        ResolveQueryMetadata: async (target, contextUser, provider) => {
            const effectiveProvider = (provider as IMetadataProvider | null | undefined) ?? Metadata.Provider;
            const queryEngine = QueryEngine.GetProviderInstance(effectiveProvider, QueryEngine) as QueryEngine;
            await queryEngine.Config(false, contextUser as UserInfo, effectiveProvider);
            if (!queryEngine.Loaded) {
                LogWarning(
                    `SpreadsheetEngine: saved queries could not be loaded; =MJ.QUERY("${target}") falls back to positional parameter names`,
                );
            }
            const matchedQuery = queryEngine.FindQueryByID(target) ?? queryEngine.FindQueryByName(target);
            if (!matchedQuery) {
                return null;
            }
            return {
                QueryID: matchedQuery.ID,
                QueryName: matchedQuery.Name,
                ClientParameterNames: matchedQuery.QueryParameters.filter((p) => !p.IsServerSet).map((p) => p.Name),
            };
        },
        ExecuteDocumentBlock: (spec, contextUser, provider) =>
            DocumentLiveBlockEngine.Instance.ExecuteBlock(
                spec,
                contextUser as UserInfo,
                (provider as IMetadataProvider | null | undefined) ?? Metadata.Provider,
            ),
        ProjectFrozenSnapshotForViewer: (spec, viewerUser, provider, hostArtifactId) =>
            DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
                spec,
                viewerUser as UserInfo | null | undefined,
                provider as IMetadataProvider | null | undefined,
                hostArtifactId,
            ),
        ResolveImportRangeArtifact: async ({
            PrimaryTarget,
            VersionNumber,
            ContextUser,
            Provider,
            VisitedArtifactKeys,
            ResolveFileBytes,
        }) => {
            const effectiveProvider = (Provider as IMetadataProvider | null | undefined) ?? Metadata.Provider;
            const user = ContextUser as UserInfo;
            const rv = RunView.FromMetadataProvider(effectiveProvider);
            const safeTarget = EscapeSQLString(PrimaryTarget);
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(PrimaryTarget);
            const artifactFilter = isUuid ? `ID='${safeTarget}'` : `Name='${safeTarget}'`;
            const artifactRes = await rv.RunView<{ ID: string; Name: string }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: artifactFilter,
                    Fields: ['ID', 'Name'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (!artifactRes.Success || !artifactRes.Results || artifactRes.Results.length === 0) {
                return {
                    Found: false,
                    ErrorMessage: `Target artifact '${PrimaryTarget}' was not found.`,
                };
            }

            const targetArtifact = artifactRes.Results[0];
            const canonicalArtifactKey = `${targetArtifact.ID.toLowerCase()}::${VersionNumber ?? 'latest'}`;
            if (
                VisitedArtifactKeys.some(
                    (v) => v === canonicalArtifactKey || UUIDsEqual(v, targetArtifact.ID),
                )
            ) {
                return {
                    Found: false,
                    ErrorMessage: `Circular =MJ.IMPORTRANGE reference detected on artifact '${targetArtifact.Name}'.`,
                };
            }

            const permissions = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                effectiveProvider,
                targetArtifact.ID,
                user,
            );
            if (!permissions.CanRead) {
                return {
                    Found: false,
                    AccessDenied: true,
                    ErrorMessage: `Access denied reading artifact '${targetArtifact.Name}' (${targetArtifact.ID}) for =MJ.IMPORTRANGE.`,
                };
            }

            const safeArtifactId = EscapeSQLString(targetArtifact.ID);
            const versionFilter =
                VersionNumber !== undefined
                    ? `ArtifactID='${safeArtifactId}' AND VersionNumber=${VersionNumber}`
                    : `ArtifactID='${safeArtifactId}'`;
            const versionRes = await rv.RunView<{
                ID: string;
                VersionNumber: number;
                ContentMode: string | null;
                FileID: string | null;
                Content: string | null;
                Configuration: string | null;
            }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: versionFilter,
                    OrderBy: 'VersionNumber DESC',
                    Fields: ['ID', 'VersionNumber', 'ContentMode', 'FileID', 'Content', 'Configuration'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (!versionRes.Success || !versionRes.Results || versionRes.Results.length === 0) {
                return {
                    Found: false,
                    ErrorMessage:
                        VersionNumber !== undefined
                            ? `Version ${VersionNumber} not found for artifact '${targetArtifact.Name}'.`
                            : `No versions found for artifact '${targetArtifact.Name}'.`,
                };
            }

            const versionRow = versionRes.Results[0];
            let fileBytes: Uint8Array | ArrayBuffer | null = null;
            if (versionRow.ContentMode === 'File' && !versionRow.Content) {
                fileBytes = ResolveFileBytes
                    ? await ResolveFileBytes(versionRow.FileID ?? '', versionRow.ID)
                    : versionRow.FileID
                      ? await DocumentLiveBlockEngine.Instance.LoadArtifactFileBytes(
                            versionRow.FileID,
                            user,
                            effectiveProvider,
                        )
                      : null;
            }

            return {
                Found: true,
                ArtifactID: targetArtifact.ID,
                ArtifactName: targetArtifact.Name,
                VersionID: versionRow.ID,
                ContentMode: versionRow.ContentMode,
                FileID: versionRow.FileID,
                Content: versionRow.Content,
                Configuration: versionRow.Configuration,
                FileBytes: fileBytes,
            };
        },
        EvaluateAiFormulaBatch: async ({ ArtifactID, Cells, ModelOverride, ContextUser, Provider }) => {
            const effectiveProvider = (Provider as IMetadataProvider | null | undefined) ?? Metadata.Provider;
            const op = new ArtifactEvaluateAiFormulaOperation();
            const res = await op.Execute(
                {
                    ArtifactID,
                    Cells,
                    ModelOverride: ModelOverride ?? null,
                },
                { provider: effectiveProvider, user: ContextUser as UserInfo },
            );
            return {
                Success: res.Success,
                ResultCode: res.ResultCode,
                ErrorMessage: res.ErrorMessage,
                Results: res.Output?.Results,
            };
        },
    };
}

/**
 * MemberJunction singleton wrapper over the pure L0 {@link CoreSpreadsheetEngine},
 * pre-wired with the default MemberJunction runtime host adapter.
 */
export class SpreadsheetEngine extends CoreSpreadsheetEngine {
    private static readonly _globalStoreKey = '___SINGLETON__SpreadsheetEngine';

    public constructor(hostAdapter?: SpreadsheetHostAdapter | null) {
        super(hostAdapter ?? createDefaultMJSpreadsheetHostAdapter());
    }

    /** Returns the process-wide singleton instance of {@link SpreadsheetEngine}. */
    public static get Instance(): SpreadsheetEngine {
        const store = GetGlobalObjectStore();
        if (store) {
            let instance = store[SpreadsheetEngine._globalStoreKey] as SpreadsheetEngine | undefined;
            if (!instance) {
                instance = new SpreadsheetEngine();
                store[SpreadsheetEngine._globalStoreKey] = instance;
            }
            return instance;
        }
        return new SpreadsheetEngine();
    }

    public override EvaluateMjCustomFunctions(
        workbook: WorkbookSpec,
        contextUser: UserInfo,
        provider?: IMetadataProvider | null,
        options?: SpreadsheetMjEvaluationOptions,
    ): Promise<{ EvaluatedCount: number; AccessDeniedCount: number }> {
        const importRangeResolver = options?.ImportRangeResolver;
        const coreOptions: CoreSpreadsheetMjEvaluationOptions | undefined = options
            ? {
                  ...options,
                  ImportRangeResolver: importRangeResolver
                      ? (request) =>
                            importRangeResolver({
                                ...request,
                                ContextUser: request.ContextUser as UserInfo,
                                Provider:
                                    (request.Provider as IMetadataProvider | null | undefined) ??
                                    provider ??
                                    Metadata.Provider, // global-provider-ok: fallback when caller omits explicit provider parameter
                            })
                      : undefined,
              }
            : undefined;
        return super.EvaluateMjCustomFunctions(workbook, contextUser, provider, coreOptions);
    }

    public override EvaluateAiFormulas(
        workbook: WorkbookSpec,
        contextUser: UserInfo,
        provider?: IMetadataProvider | null,
        options?: SpreadsheetAiEvaluationOptions,
    ): Promise<SpreadsheetAiEvaluationResult> {
        return super.EvaluateAiFormulas(workbook, contextUser, provider, options);
    }

    public override RefreshLiveTables(
        workbook: WorkbookSpec,
        contextUser: UserInfo,
        provider?: IMetadataProvider | null,
        options?: RefreshLiveTablesOptions,
    ): Promise<Record<string, DocumentBlockExecutionResult>> {
        return super.RefreshLiveTables(workbook, contextUser, provider, options);
    }

    public override FreezeLiveTable(
        workbook: WorkbookSpec,
        sheetIdOrName: string,
        tableId: string,
        executionResult: DocumentBlockExecutionResult,
        freezingUser: Pick<UserInfo, 'ID' | 'Name'>,
        acknowledgeSecurityWarning: boolean,
        preSignedSnapshot?: DocumentFrozenSnapshot,
        hostArtifactId?: string | null,
        recalculate = true,
    ): SpreadsheetLiveTableSpec {
        return super.FreezeLiveTable(
            workbook,
            sheetIdOrName,
            tableId,
            executionResult,
            freezingUser,
            acknowledgeSecurityWarning,
            preSignedSnapshot,
            hostArtifactId,
            recalculate,
        );
    }

    public override ExportToXlsxBytes(
        workbook: WorkbookSpec,
        includeMjMetadataSheet = true,
        options?: SpreadsheetXlsxExportOptions,
    ): Uint8Array {
        return super.ExportToXlsxBytes(workbook, includeMjMetadataSheet, options);
    }

    public override PatchXlsxBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        workbook: WorkbookSpec,
        options?: SpreadsheetXlsxExportOptions,
    ): Uint8Array {
        return super.PatchXlsxBytes(originalBytes, workbook, options);
    }
}

/**
 * OpenXML `.xlsx` import/export and in-place patching adapter backed by {@link SpreadsheetEngine.Instance}.
 */
export class XlsxOpenXmlAdapter extends CoreXlsxOpenXmlAdapter {
    private static readonly _globalStoreKey = '___SINGLETON__XlsxOpenXmlAdapter';

    public constructor() {
        super(SpreadsheetEngine.Instance);
    }

    public static get Instance(): XlsxOpenXmlAdapter {
        const store = GetGlobalObjectStore();
        if (store) {
            let instance = store[XlsxOpenXmlAdapter._globalStoreKey] as XlsxOpenXmlAdapter | undefined;
            if (!instance) {
                instance = new XlsxOpenXmlAdapter();
                store[XlsxOpenXmlAdapter._globalStoreKey] = instance;
            }
            return instance;
        }
        return new XlsxOpenXmlAdapter();
    }

    public override ExportXlsx(
        workbook: WorkbookSpec,
        includeMjMetadataSheet = true,
        options?: SpreadsheetXlsxExportOptions,
    ): Uint8Array {
        return super.ExportXlsx(workbook, includeMjMetadataSheet, options);
    }

    public override PatchXlsxBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        workbook: WorkbookSpec,
        options?: SpreadsheetXlsxExportOptions,
    ): Uint8Array {
        return super.PatchXlsxBytes(originalBytes, workbook, options);
    }
}

/**
 * Registers the {@link SpreadsheetEngine} chart/range dataset extractor with
 * {@link DocumentLiveBlockEngine} (`D5`, breaking circular module imports).
 */
export function LoadSpreadsheetEngine(): void {
    DocumentLiveBlockEngine.Instance.RegisterSpreadsheetChartExtractor(
        (content, configuration, sheetId, chartId, sheetRange) => {
            const wb = SpreadsheetEngine.Instance.ParseWorkbook(content, configuration);
            const targetSheetId = sheetId || wb.ActiveSheetID;
            let dataset = chartId
                ? SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, chartId)
                : null;
            if (!dataset && sheetRange) {
                dataset = SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, sheetRange);
            }
            return dataset;
        },
    );
    DocumentLiveBlockEngine.Instance.RegisterSpreadsheetChartExtractorAsync(
        async (content, configuration, sheetId, chartId, sheetRange, options) => {
            const wb = await SpreadsheetEngine.Instance.ParseWorkbookIsolated(
                content,
                configuration,
                options?.skipEvaluate ? { SkipEvaluate: true } : undefined,
            );
            const targetSheetId = sheetId || wb.ActiveSheetID;
            let dataset = chartId
                ? SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, chartId, undefined, {
                      SkipEvaluate: true,
                  })
                : null;
            if (!dataset && sheetRange) {
                dataset = SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, sheetRange, undefined, {
                    SkipEvaluate: true,
                });
            }
            return dataset;
        },
    );
    DocumentLiveBlockEngine.Instance.RegisterSpreadsheetXlsxChartExtractor(
        (bytes, configuration, sheetId, chartId, sheetRange) => {
            const wb = SpreadsheetEngine.Instance.ImportFromXlsxBytes(bytes, configuration);
            const targetSheetId = sheetId || wb.ActiveSheetID;
            let dataset = chartId
                ? SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, chartId)
                : null;
            if (!dataset && sheetRange) {
                dataset = SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, sheetRange);
            }
            return dataset;
        },
    );
    DocumentLiveBlockEngine.Instance.RegisterSpreadsheetXlsxWorkbookExtractor((bytes, configuration) => {
        const wb = SpreadsheetEngine.Instance.ImportFromXlsxBytes(bytes, configuration);
        return SpreadsheetEngine.Instance.SerializeWorkbook(wb, { preserveTimestamps: true });
    });
    DocumentLiveBlockEngine.Instance.RegisterSpreadsheetXlsxChartExtractorAsync(
        async (bytes, configuration, sheetId, chartId, sheetRange) => {
            const wb = await SpreadsheetEngine.Instance.ImportFromXlsxBytesIsolated(bytes, configuration);
            const targetSheetId = sheetId || wb.ActiveSheetID;
            let dataset = chartId
                ? SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, chartId, undefined, {
                      SkipEvaluate: true,
                  })
                : null;
            if (!dataset && sheetRange) {
                dataset = SpreadsheetEngine.Instance.ExtractChartDataset(wb, targetSheetId, sheetRange, undefined, {
                    SkipEvaluate: true,
                });
            }
            return dataset;
        },
    );
    DocumentLiveBlockEngine.Instance.RegisterSpreadsheetXlsxWorkbookExtractorAsync(async (bytes, configuration) => {
        const wb = await SpreadsheetEngine.Instance.ImportFromXlsxBytesIsolated(bytes, configuration);
        return SpreadsheetEngine.Instance.SerializeWorkbook(wb, { preserveTimestamps: true });
    });
}

LoadSpreadsheetEngine();
