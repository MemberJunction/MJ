import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    CreateMJFlatFileRunLogger,
    FlatFileImportOrchestrator,
    type FlatFileImportResult,
} from '@memberjunction/integration-engine';
import {
    AddActionOutputParam,
    GetActionBooleanParam,
    GetActionStringParam,
    IsActionUuidParam,
    ParseFilesJsonParam,
    ParseMappingSpecJsonParam,
} from './FlatFileActionHelpers.js';
import {
    ResolveStoredFlatFileInputs,
    type FlatFileStoredContentLoader,
} from './FlatFileActionRuntimeAdapters.js';

/**
 * MJ Action that executes (or dry-runs) a multi-entity flat-file import in topological FK order
 * with mandatory pre-flight validation, content-hash change detection, and idempotent retry support.
 *
 * Parameters (Input):
 *   - CompanyIntegrationID (required): ID of the CompanyIntegration owning this import
 *   - FilesJSON (required): JSON array of `{ FileName, ContentText?, ContentBase64?, Format?, Delimiter?, SheetName?, HasHeaderRow? }`
 *   - MappingSpecJSON (required): JSON-serialized `FlatFileMappingSpec`
 *   - DryRunOnly (optional): boolean / `'true'` to run pre-flight validation without writing
 *   - RetryOfRunID (optional): prior RunID when retrying an interrupted import idempotently
 *   - SaveLayoutForReuse (optional): boolean / `'true'` to persist the confirmed layout on success
 *
 * Parameters (Output):
 *   - ImportResultJSON: JSON-serialized `FlatFileImportResult`
 *   - RecordsProcessed: number
 *   - RecordsCreated: number
 *   - RecordsUpdated: number
 *   - RecordsSkipped: number
 *   - RecordsErrored: number
 *   - RejectedByPreflight: boolean
 */
@RegisterClass(BaseAction, 'Run Flat File Import')
export class RunFlatFileImportAction extends BaseAction {
    /** Reads and writes strictly through the caller's ContextUser permissions. */
    public static override readonly AuthorizesCaller: boolean = true;

    private readonly orchestrator?: FlatFileImportOrchestrator;
    private readonly contentLoader?: FlatFileStoredContentLoader;

    constructor(orchestrator?: FlatFileImportOrchestrator, contentLoader?: FlatFileStoredContentLoader) {
        super();
        this.orchestrator = orchestrator;
        this.contentLoader = contentLoader;
    }

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const companyIntegrationID = GetActionStringParam(params, 'CompanyIntegrationID');
            if (!companyIntegrationID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: "Parameter 'CompanyIntegrationID' is required",
                };
            }
            if (!IsActionUuidParam(companyIntegrationID)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: "Parameter 'CompanyIntegrationID' must be a valid UUID.",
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

            const mappingRaw = GetActionStringParam(params, 'MappingSpecJSON');
            if (!mappingRaw) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: "Parameter 'MappingSpecJSON' is required",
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

            const mappingParsed = ParseMappingSpecJsonParam(mappingRaw);
            if (!mappingParsed.MappingSpec) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: mappingParsed.ErrorMessage ?? "Invalid 'MappingSpecJSON' parameter",
                };
            }

            const dryRunOnly = GetActionBooleanParam(params, 'DryRunOnly');
            const retryOfRunID = GetActionStringParam(params, 'RetryOfRunID');
            const saveLayoutForReuse = GetActionBooleanParam(params, 'SaveLayoutForReuse');
            const resolvedFiles = await ResolveStoredFlatFileInputs(
                filesParsed.Files,
                params.ContextUser,
                this.contentLoader
            );

            const orchestrator = this.CreateOrchestrator();
            const result = await orchestrator.ExecuteImport({
                CompanyIntegrationID: companyIntegrationID,
                Files: resolvedFiles,
                MappingSpec: mappingParsed.MappingSpec,
                ContextUser: params.ContextUser,
                DryRunOnly: dryRunOnly,
                RetryOfRunID: retryOfRunID,
                SaveLayoutForReuse: saveLayoutForReuse,
            });

            this.attachOutputParams(params, result);

            const resultCode = result.RejectedByPreflight
                ? 'PREFLIGHT_VALIDATION_FAILED'
                : result.DryRunOnly && !result.Success
                    ? 'PREFLIGHT_VALIDATION_ISSUES'
                    : result.Success
                        ? 'SUCCESS'
                        : 'IMPORT_COMPLETED_WITH_ERRORS';

            return {
                Success: result.Success,
                ResultCode: resultCode,
                Message: this.buildResultMessage(result),
                Params: params.Params,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`[RunFlatFileImportAction] Unexpected error: ${message}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: message,
            };
        }
    }

    protected CreateOrchestrator(): FlatFileImportOrchestrator {
        return (
            this.orchestrator ??
            new FlatFileImportOrchestrator({
                RunLogger: CreateMJFlatFileRunLogger(),
            })
        );
    }

    private attachOutputParams(params: RunActionParams, result: FlatFileImportResult): void {
        AddActionOutputParam(params, 'ImportResultJSON', JSON.stringify(result));
        AddActionOutputParam(params, 'RecordsProcessed', result.RecordsProcessed);
        AddActionOutputParam(params, 'RecordsCreated', result.RecordsCreated);
        AddActionOutputParam(params, 'RecordsUpdated', result.RecordsUpdated);
        AddActionOutputParam(params, 'RecordsSkipped', result.RecordsSkipped);
        AddActionOutputParam(params, 'RecordsErrored', result.RecordsErrored);
        AddActionOutputParam(params, 'RejectedByPreflight', result.RejectedByPreflight);
    }

    private buildResultMessage(result: FlatFileImportResult): string {
        if (result.RejectedByPreflight) {
            return `Import rejected by pre-flight validation: ${result.DryRun.ErrorCount} error(s), 0 records written.`;
        }
        if (result.DryRunOnly) {
            return `Dry run completed: ${result.DryRun.TotalPlannedRecords} planned record(s), ${result.DryRun.ErrorCount} error(s), 0 records written.`;
        }
        return (
            `Processed: ${result.RecordsProcessed}, Created: ${result.RecordsCreated}, ` +
            `Updated: ${result.RecordsUpdated}, Skipped: ${result.RecordsSkipped}, Errors: ${result.RecordsErrored}`
        );
    }
}
