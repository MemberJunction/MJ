/**
 * @fileoverview Shared resolver for `ScrubPII` options configured on the active
 * `Content Pipeline — Extract` (`MJ: Record Processes`) record so all three ingestion paths —
 * regular `Extract` -> `ScrubPII`, `ContentUploadIngestor.IngestText`, and
 * `PipelineProcessor.scrubUnscrubbedInlineTextChildren` — honor the exact same `PIIAction`,
 * `PIIProfile`, `PIIEntityTypes`, `RedactionModeID`, and Stage-2 settings (F-6).
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJRecordProcessEntity } from '@memberjunction/core-entities';
import { FatalStageError, TransientStageError } from '@memberjunction/content-pipeline-base';
import { WhereEqual } from './Filters.js';

/** Shipped Record Process ID for `Content Pipeline — Extract`. */
export const CONTENT_PIPELINE_EXTRACT_PROCESS_ID = '95A91363-74BB-4532-A109-4E6F45EEC100';

/** Option keys on `StageContext.Configuration` / `RecordProcess.Configuration.Options` consumed by `ScrubPIIStage`. */
export const SCRUB_PII_OPTION_KEYS: readonly string[] = [
    'PIIAction',
    'RedactionModeID',
    'PIIProfile',
    'PIIEntityTypes',
    'PIIEnableStage2',
    'PIIAllowDegradedFallback',
    'PIIAllowUnscannedMedia',
    'PIIVaultTTLMinutes',
    'PIIScoreThreshold',
    'PIIAllowList',
];

type ExtractProcessPIIRow = Pick<MJRecordProcessEntity, 'ID' | 'Status' | 'Configuration' | 'RedactionModeID'>;

/** Picks only the defined `ScrubPII` option keys from an options object. */
export function ExtractScrubPIIOptions(
    options: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, unknown> {
    if (!options || typeof options !== 'object') {
        return {};
    }
    const extracted: Record<string, unknown> = {};
    for (const key of SCRUB_PII_OPTION_KEYS) {
        if (options[key] !== undefined) {
            extracted[key] = options[key];
        }
    }
    return extracted;
}

/**
 * Copies a Record Process row's nullable `RedactionModeID` FK column into a stage options
 * object when `Options.RedactionModeID` is not explicitly configured. Shared by
 * `BuildPipelineProcessor` (main `Extract -> ScrubPII` runs) and `parseExtractProcessRowPIIOptions`
 * (`IngestText` & discovered-child paths) so precedence across all ingestion paths stays identical (F-2).
 */
export function ApplyRecordProcessRedactionModeID(
    options: Readonly<Record<string, unknown>> | null | undefined,
    recordProcessRedactionModeID: string | null | undefined,
): Record<string, unknown> {
    const merged: Record<string, unknown> = options ? { ...options } : {};
    if (
        merged['RedactionModeID'] === undefined &&
        typeof recordProcessRedactionModeID === 'string' &&
        recordProcessRedactionModeID.trim().length > 0
    ) {
        merged['RedactionModeID'] = recordProcessRedactionModeID.trim();
    }
    return merged;
}

/**
 * Loads `ScrubPII` configuration options from the active `Content Pipeline — Extract`
 * `MJ: Record Processes` row.
 *
 * Security invariants:
 * - Fails closed with `TransientStageError` if querying `MJ: Record Processes` fails so a DB
 *   error never silently drops a configured `PIIAction='Quarantine'` or `PIIProfile='HIPAA_SafeHarbor'`.
 * - Fails closed with `FatalStageError` if the active Extract process has malformed JSON in `Configuration`.
 * - Returns `{}` only when the Extract process is absent or not `Active`.
 */
export async function ResolveExtractProcessPIIOptions(
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo | undefined,
): Promise<Record<string, unknown>> {
    if (!provider || !('RunView' in provider) || typeof provider.RunView !== 'function') {
        return {};
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<ExtractProcessPIIRow>(
        {
            EntityName: 'MJ: Record Processes',
            Fields: ['ID', 'Status', 'Configuration', 'RedactionModeID'],
            ExtraFilter: WhereEqual({ ID: CONTENT_PIPELINE_EXTRACT_PROCESS_ID }),
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success) {
        throw new TransientStageError(
            `Could not load Content Pipeline — Extract process configuration to evaluate PII options: ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const row = res.Results?.[0];
    if (!row || (row.Status && row.Status !== 'Active')) {
        return {};
    }
    return parseExtractProcessRowPIIOptions(row);
}

/**
 * Merges shared `Content Pipeline — Extract` PII options with a running process's configuration
 * (such as `Discover`). Extract's PII options apply whenever the running process did not set
 * explicit PII overrides; when both configure different values for the same PII key, logs a
 * warning and preserves the running process's explicit override.
 */
export function MergeExtractAndRunPIIOptions(
    runConfig: Readonly<Record<string, unknown>>,
    extractPIIOptions: Readonly<Record<string, unknown>>,
    logWarning?: (message: string) => void,
): Record<string, unknown> {
    if (Object.keys(extractPIIOptions).length === 0) {
        return { ...runConfig };
    }
    const runPIIOptions = ExtractScrubPIIOptions(runConfig);
    if (logWarning) {
        warnOnConflictingPIIOptions(extractPIIOptions, runPIIOptions, logWarning);
    }
    return {
        ...runConfig,
        ...extractPIIOptions,
        ...runPIIOptions,
    };
}

function parseExtractProcessRowPIIOptions(row: ExtractProcessPIIRow): Record<string, unknown> {
    const piiOptions: Record<string, unknown> = {};
    if (typeof row.Configuration === 'string' && row.Configuration.trim().length > 0) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(row.Configuration);
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new FatalStageError(
                `Content Pipeline — Extract process '${row.ID}' has invalid Configuration JSON and cannot be evaluated safely for PII policy: ${detail}`,
            );
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new FatalStageError(
                `Content Pipeline — Extract process '${row.ID}' Configuration must be a JSON object.`,
            );
        }
        const configObj = parsed as { Options?: unknown };
        if (configObj.Options && typeof configObj.Options === 'object' && !Array.isArray(configObj.Options)) {
            Object.assign(piiOptions, ExtractScrubPIIOptions(configObj.Options as Record<string, unknown>));
        }
    }
    return ApplyRecordProcessRedactionModeID(piiOptions, row.RedactionModeID);
}

function warnOnConflictingPIIOptions(
    extractPIIOptions: Readonly<Record<string, unknown>>,
    runPIIOptions: Readonly<Record<string, unknown>>,
    logWarning: (message: string) => void,
): void {
    const conflicts: string[] = [];
    for (const key of Object.keys(runPIIOptions)) {
        if (extractPIIOptions[key] === undefined) {
            continue;
        }
        if (JSON.stringify(extractPIIOptions[key]) !== JSON.stringify(runPIIOptions[key])) {
            conflicts.push(key);
        }
    }
    if (conflicts.length > 0) {
        logWarning(
            `PipelineProcessor: running process overrides Extract process PII option(s) [${conflicts.join(', ')}] for inline-text children.`,
        );
    }
}
