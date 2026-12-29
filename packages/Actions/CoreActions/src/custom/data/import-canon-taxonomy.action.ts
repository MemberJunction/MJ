/**
 * @fileoverview Core Action: `Import Canon Taxonomy` (Wave 8 Slices 8.1 & 8.4 / D48 / MJ#6811).
 * Imports SKOS, Portable Canon Bundles (`MJ-Canon-Bundle`), or Apache Ossie `0.1.1` models
 * strictly as `Proposed` rows through the one proposal ledger (`RunCanonTaxonomyImport`).
 * Dry run by default (`DryRun = true`).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    APACHE_OSSIE_FORMAT,
    ApacheOssieCanonImporter,
    CANON_BUNDLE_FORMAT,
    CanonBundleImporter,
    MAX_CANON_IMPORT_PAYLOAD_BYTES,
    RunCanonTaxonomyImport,
    SKOS_IMPORTER_FORMAT,
    SkosCanonImporter,
    type ICanonTaxonomyImporter,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { GetGraphActionBoolean, GetGraphActionString, SetGraphActionOutput } from './graph-action-params';

function selectImporter(format: string): ICanonTaxonomyImporter | null {
    const normalized = format.trim().toLowerCase();
    if (normalized === 'skos' || normalized === SKOS_IMPORTER_FORMAT.toLowerCase()) {
        return new SkosCanonImporter();
    }
    if (normalized === 'mj-canon-bundle' || normalized === 'bundle' || normalized === CANON_BUNDLE_FORMAT.toLowerCase()) {
        return new CanonBundleImporter();
    }
    if (normalized === 'apache-ossie' || normalized === 'ossie' || normalized === APACHE_OSSIE_FORMAT.toLowerCase()) {
        return new ApacheOssieCanonImporter();
    }
    return null;
}

@RegisterClass(BaseAction, 'Import Canon Taxonomy')
export class ImportCanonTaxonomyAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const format = GetGraphActionString(params, 'Format');
            const targetGraph = GetGraphActionString(params, 'GraphName');
            const payload = GetGraphActionString(params, 'Payload');
            if (!format || !targetGraph || !payload) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Format (SKOS | MJ-Canon-Bundle | Apache-Ossie), GraphName, and Payload are required.',
                };
            }
            if (Buffer.byteLength(payload, 'utf8') > MAX_CANON_IMPORT_PAYLOAD_BYTES) {
                return {
                    Success: false,
                    ResultCode: 'PAYLOAD_TOO_LARGE',
                    Message: `Payload exceeds maximum allowed size (${MAX_CANON_IMPORT_PAYLOAD_BYTES} bytes).`,
                };
            }
            const importer = selectImporter(format);
            if (!importer) {
                return {
                    Success: false,
                    ResultCode: 'UNSUPPORTED_FORMAT',
                    Message: `Unsupported import format '${format}'. Supported formats: SKOS, MJ-Canon-Bundle, Apache-Ossie.`,
                };
            }
            const provider = params.Provider;
            if (!provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'A metadata provider is required to run Canon taxonomy import.',
                };
            }
            // Dry run by default (D48 / MJ#6811)
            const dryRun = GetGraphActionBoolean(params, 'DryRun', true);
            const batchKey = GetGraphActionString(params, 'ImportBatchKey');

            const result = await RunCanonTaxonomyImport(
                importer,
                payload,
                {
                    TargetGraphNameOrID: targetGraph,
                    DryRun: dryRun,
                    ImportBatchKey: batchKey,
                },
                params.ContextUser,
                provider,
            );

            SetGraphActionOutput(params, 'DryRun', result.DryRun);
            SetGraphActionOutput(params, 'WrittenProposalCount', result.WrittenProposalCount);
            SetGraphActionOutput(params, 'PlannedProposalCount', result.PlannedProposalCount);
            SetGraphActionOutput(params, 'SkippedCount', result.SkippedCount);
            SetGraphActionOutput(params, 'ReportJSON', JSON.stringify(result));

            if (!result.Success) {
                return {
                    Success: false,
                    ResultCode: result.ValidationErrors.length > 0 ? 'VALIDATION_FAILED' : 'IMPORT_FAILED',
                    Message: result.ErrorMessage ?? 'Canon taxonomy import failed.',
                };
            }

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: result.DryRun
                    ? `Dry run complete (${result.Format} ${result.SpecVersion}): ${result.PlannedProposalCount} proposal(s) planned, ${result.SkippedCount} skipped, 0 written.`
                    : `Import complete (${result.Format} ${result.SpecVersion}): ${result.WrittenProposalCount} Proposed row(s) written to ledger, ${result.SkippedCount} skipped.`,
            };
        } catch (err: unknown) {
            return {
                Success: false,
                ResultCode: 'FAILED',
                Message: err instanceof Error ? err.message : String(err),
            };
        }
    }
}
