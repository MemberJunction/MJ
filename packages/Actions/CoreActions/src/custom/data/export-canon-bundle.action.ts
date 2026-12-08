/**
 * @fileoverview Core Action: `Export Canon Bundle` (Wave 8 Slice 8.1 / MJ#6811).
 * Exports a caller-visible Canon graph into a portable JSON bundle (Approved concepts,
 * typed edges, authority tiers, provenance pointers only — never raw private source text).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { ExportCanonGraphBundle } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { GetGraphActionBoolean, GetGraphActionString, SetGraphActionOutput } from './graph-action-params';

@RegisterClass(BaseAction, 'Export Canon Bundle')
export class ExportCanonBundleAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const graphName = GetGraphActionString(params, 'GraphName');
            if (!graphName) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'GraphName (graph name or ID) is required to export a portable Canon bundle.',
                };
            }
            const includeProvisional = GetGraphActionBoolean(params, 'IncludeProvisional', false);
            const provider = params.Provider;
            if (!provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'A metadata provider is required to export a Canon bundle.',
                };
            }
            const result = await ExportCanonGraphBundle(graphName, params.ContextUser, provider, {
                IncludeProvisional: includeProvisional,
            });
            if (!result.Success || !result.Bundle) {
                return {
                    Success: false,
                    ResultCode: 'EXPORT_FAILED',
                    Message: result.ErrorMessage ?? 'Failed to export Canon bundle.',
                };
            }

            SetGraphActionOutput(params, 'BundleJSON', JSON.stringify(result.Bundle));
            SetGraphActionOutput(params, 'ConceptCount', result.Bundle.Concepts.length);
            SetGraphActionOutput(params, 'EdgeCount', result.Bundle.Edges.length);
            SetGraphActionOutput(params, 'RedactedOrHiddenCount', result.RedactedOrHiddenCount);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Exported ${result.Bundle.Concepts.length} concept(s) and ${result.Bundle.Edges.length} edge(s) from '${result.Bundle.SourceGraphName}'.`,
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
