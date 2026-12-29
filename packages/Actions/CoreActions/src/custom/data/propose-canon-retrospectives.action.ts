/**
 * @fileoverview CoreAction `Propose Canon Retrospectives` (Wave 7 Slice 7.2 / D36).
 *
 * Wraps {@link RunCanonRetrospectiveProposals}. Ships OFF (`canon.retrospective.enabled = false`);
 * when enabled, proposes `Revise Concept` and `Create Canon Concept` candidates through the ledger
 * with review briefs for human review (never writes `Approved` rows).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError } from '@memberjunction/core';
import { GraphEngine } from '@memberjunction/core-entities';
import {
    RunCanonRetrospectiveProposals,
    type RunCanonRetrospectiveProposalsResult,
} from '@memberjunction/ai-agents';
import { RegisterClass } from '@memberjunction/global';
import {
    GetGraphActionBoolean,
    GetGraphActionNumber,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

export interface ProposeCanonRetrospectivesActionResult extends ActionResultSimple {
    RetrospectiveResult?: RunCanonRetrospectiveProposalsResult;
}

@RegisterClass(BaseAction, 'Propose Canon Retrospectives')
export class ProposeCanonRetrospectivesAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ProposeCanonRetrospectivesActionResult> {
        try {
            const user = params.ContextUser;
            const provider = user?.OwningProvider;
            if (!user || !provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_CONTEXT',
                    Message: 'Propose Canon Retrospectives requires an authenticated ContextUser with an OwningProvider.',
                };
            }

            const graphNameOrId = GetGraphActionString(params, 'GraphName');
            if (!graphNameOrId) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_GRAPH_NAME',
                    Message: 'GraphName (name or ID) is required.',
                };
            }

            await GraphEngine.Instance.Config(false, user, provider);
            const graph = await GraphEngine.Instance.GetGraphForUser(graphNameOrId, user, undefined, provider, 'Execute');
            if (!graph) {
                return {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: `Graph '${graphNameOrId}' does not exist or you do not have access to it.`,
                };
            }

            const windowDays = GetGraphActionNumber(params, 'WindowDays', 30);
            const minRetrieved = GetGraphActionNumber(params, 'MinRetrievedWithoutCitation', 3);
            const minGapCluster = GetGraphActionNumber(params, 'MinGapClusterSize', 2);
            const dryRun = GetGraphActionBoolean(params, 'DryRun', false);

            const result = await RunCanonRetrospectiveProposals({
                GraphID: graph.ID,
                WindowDays: windowDays,
                MinRetrievedWithoutCitation: minRetrieved,
                MinGapClusterSize: minGapCluster,
                DryRun: dryRun,
                ContextUser: user,
                Provider: provider,
            });

            SetGraphActionOutput(params, 'Enabled', result.Enabled);
            SetGraphActionOutput(params, 'ProposedCount', result.ProposedCount);
            SetGraphActionOutput(params, 'SkippedCount', result.SkippedCount);
            SetGraphActionOutput(params, 'OutcomesJSON', JSON.stringify(result.Outcomes));

            return {
                Success: true,
                ResultCode: result.Enabled ? 'SUCCESS' : 'DISABLED',
                Message: result.Enabled
                    ? `Retrospective proposer completed for '${graph.Name}': ${result.ProposedCount} proposed, ${result.SkippedCount} skipped.`
                    : (result.SkippedReason ?? 'Canon retrospective proposals are disabled.'),
                RetrospectiveResult: result,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`ProposeCanonRetrospectivesAction: ${msg}`);
            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: msg,
            };
        }
    }
}
