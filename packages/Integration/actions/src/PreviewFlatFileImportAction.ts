import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    FlatFileImportOrchestrator,
    type FlatFilePreviewRequest,
    type FlatFilePreviewResult,
} from '@memberjunction/integration-engine';
import {
    AddActionOutputParam,
    GetActionStringParam,
    IsActionUuidParam,
    ParseActionBooleanParam,
    ParseFilesJsonParam,
    ParseMappingSpecJsonParam,
    ParseTargetEntityNamesParam,
} from './FlatFileActionHelpers.js';
import {
    AssertCompanyIntegrationIsFlatFile,
    CreateMJFlatFileAiSuggestionProvider,
    ResolveStoredFlatFileInputs,
    type FlatFileStoredContentLoader,
} from './FlatFileActionRuntimeAdapters.js';

/**
 * MJ Action that parses uploaded CSV/TSV/XLSX files, proposes column-to-entity mappings
 * (from saved layouts, AI prompt, or deterministic heuristics), and runs pre-flight dry-run
 * validation when a MappingSpecJSON is provided.
 *
 * Parameters (Input):
 *   - FilesJSON (required): JSON array of `{ FileName, ContentText?, ContentBase64?, StoragePath?, StorageAccountID?, StorageAccountName?, Format?, Delimiter?, SheetName?, HasHeaderRow? }`
 *   - MappingSpecJSON (optional): JSON-serialized `FlatFileMappingSpec`
 *   - TargetEntityNames (optional): JSON string array or comma-separated list of target MJ entity names
 *   - CompanyIntegrationID (optional): CompanyIntegration ID to load saved layouts and existing parent record maps
 *   - UseAiSuggestions (optional): boolean / `'true'` (default `'true'`) to invoke `Flat File Column Mapping` AI prompt
 *
 * Parameters (Output):
 *   - SheetsJSON: JSON array of parsed `FlatFileParsedSheet` summaries (raw `Rows` omitted as `[]`)
 *   - SuggestionsJSON: JSON object `{ MatchedSavedLayout, Suggestions }`
 *   - DryRunReportJSON: JSON-serialized `FlatFileDryRunReport` (or `null` when no mapping spec is supplied)
 *   - IsValid: boolean indicating whether pre-flight validation succeeded (or `true` prior to mapping)
 */
@RegisterClass(BaseAction, 'Preview Flat File Import')
export class PreviewFlatFileImportAction extends BaseAction {
    /** Reads only through the caller's ContextUser permissions and never mutates data. */
    public static override readonly AuthorizesCaller: boolean = true;

    private readonly orchestrator?: FlatFileImportOrchestrator;
    private readonly contentLoader?: FlatFileStoredContentLoader;

    constructor(orchestrator?: FlatFileImportOrchestrator, contentLoader?: FlatFileStoredContentLoader) {
        super();
        // ActionEngineServer instantiates actions via ClassFactory.CreateInstance(..., ContextUser),
        // which passes UserInfo as constructor arg 0. Guard with instanceof so live invocations never
        // mistake ContextUser for an injected orchestrator.
        this.orchestrator = orchestrator instanceof FlatFileImportOrchestrator ? orchestrator : undefined;
        this.contentLoader = typeof contentLoader === 'function' ? contentLoader : undefined;
    }

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            if (!params.ContextUser) {
                return {
                    Success: false,
                    ResultCode: 'ACCESS_DENIED',
                    Message: 'ContextUser is required to preview a flat file import.',
                };
            }
            const filesRaw = GetActionStringParam(params, 'FilesJSON');
            if (!filesRaw) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: "Parameter 'FilesJSON' is required",
                };
            }

            const filesParsed = ParseFilesJsonParam(filesRaw);
            if (!filesParsed.Files) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: filesParsed.ErrorMessage ?? "Invalid 'FilesJSON' parameter",
                };
            }

            const mappingRaw = GetActionStringParam(params, 'MappingSpecJSON');
            let mappingSpec: FlatFilePreviewRequest['MappingSpec'];
            if (mappingRaw) {
                const parsedSpec = ParseMappingSpecJsonParam(mappingRaw);
                if (!parsedSpec.MappingSpec) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_PARAMETER',
                        Message: parsedSpec.ErrorMessage ?? "Invalid 'MappingSpecJSON' parameter",
                    };
                }
                mappingSpec = parsedSpec.MappingSpec;
            }

            const targetEntitiesParsed = ParseTargetEntityNamesParam(
                GetActionStringParam(params, 'TargetEntityNames')
            );
            if (targetEntitiesParsed.ErrorMessage) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: targetEntitiesParsed.ErrorMessage,
                };
            }
            const companyIntegrationID = GetActionStringParam(params, 'CompanyIntegrationID');
            if (companyIntegrationID && !IsActionUuidParam(companyIntegrationID)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: "Parameter 'CompanyIntegrationID' must be a valid UUID.",
                };
            }
            const useAiParsed = ParseActionBooleanParam(params, 'UseAiSuggestions');
            if (useAiParsed.ErrorMessage) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: useAiParsed.ErrorMessage,
                };
            }
            const useAiSuggestions = useAiParsed.Value !== false;

            if (companyIntegrationID && !this.orchestrator) {
                await AssertCompanyIntegrationIsFlatFile(
                    companyIntegrationID,
                    params.ContextUser,
                    params.Provider
                );
            }

            const resolvedFiles = await ResolveStoredFlatFileInputs(
                filesParsed.Files,
                params.ContextUser,
                this.contentLoader,
                { Provider: params.Provider, AbortSignal: params.AbortSignal }
            );

            const orchestrator = this.CreateOrchestrator(params);
            const preview = await orchestrator.PreviewImport({
                Files: resolvedFiles,
                ContextUser: params.ContextUser,
                CompanyIntegrationID: companyIntegrationID,
                MappingSpec: mappingSpec,
                TargetEntityNames: targetEntitiesParsed.Names,
                UseAiSuggestions: useAiSuggestions,
                AbortSignal: params.AbortSignal,
            });

            const isValid = preview.DryRun ? preview.DryRun.IsValid : true;
            this.attachOutputParams(params, preview, isValid);

            return {
                Success: true,
                ResultCode: isValid ? 'SUCCESS' : 'PREFLIGHT_VALIDATION_ISSUES',
                Message: this.buildSummaryMessage(preview, isValid),
                Params: params.Params,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`[PreviewFlatFileImportAction] Unexpected error: ${message}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: message,
            };
        }
    }

    protected CreateOrchestrator(params?: RunActionParams): FlatFileImportOrchestrator {
        return (
            this.orchestrator ??
            new FlatFileImportOrchestrator({
                MetadataProvider: params?.Provider,
                AiSuggestionProvider: CreateMJFlatFileAiSuggestionProvider({
                    CredentialScope: params?.CredentialScope,
                    Provider: params?.Provider,
                    CancellationToken: params?.AbortSignal,
                }),
            })
        );
    }

    private attachOutputParams(
        params: RunActionParams,
        preview: FlatFilePreviewResult,
        isValid: boolean
    ): void {
        // Omit raw Rows and per-row RowSourceNumbers from action output JSON to avoid serializing/logging large payloads.
        const sheetSummaries = preview.Sheets.map(({ RowSourceNumbers: _rowSourceNumbers, ...rest }) => ({
            ...rest,
            Rows: [],
        }));
        AddActionOutputParam(params, 'SheetsJSON', JSON.stringify(sheetSummaries));
        AddActionOutputParam(
            params,
            'SuggestionsJSON',
            JSON.stringify({
                MatchedSavedLayout: preview.MatchedSavedLayout,
                Suggestions: preview.Suggestions,
            })
        );
        AddActionOutputParam(params, 'DryRunReportJSON', JSON.stringify(preview.DryRun));
        AddActionOutputParam(params, 'IsValid', isValid);
    }

    private buildSummaryMessage(preview: FlatFilePreviewResult, isValid: boolean): string {
        const sheetCount = preview.Sheets.length;
        const rowCount = preview.Sheets.reduce((sum, s) => sum + s.RowCount, 0);
        if (!preview.DryRun) {
            return `Parsed ${sheetCount} sheet(s) (${rowCount} row(s)) with ${preview.Suggestions.length} mapping suggestion(s).`;
        }
        return (
            `Previewed ${sheetCount} sheet(s) (${preview.DryRun.TotalPlannedRecords} planned record(s)): ` +
            `${isValid ? 'valid' : `${preview.DryRun.ErrorCount} error(s)`}, ${preview.DryRun.WarningCount} warning(s).`
        );
    }
}
