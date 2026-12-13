/**
 * @fileoverview CoreAction `Run Canon Scorecard` (Wave 7 Slice 7.1 / U6, D47, D50, D67, A55–A57).
 *
 * Runs the Canon Scorecard for one specified graph (or all active Canon graphs the caller has
 * `Read` permission on), persists one `MJ: Graph Scorecard Runs` row + child `MJ: Graph Scorecard
 * Measures` rows per graph, and returns the read-time fleet summary (A56).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError } from '@memberjunction/core';
import { GraphEngine, IsCanonGraph } from '@memberjunction/core-entities';
import { RegisterClass, UUIDSet } from '@memberjunction/global';
import {
    RunCanonScorecardForGraph,
    type CanonGraphScorecardResult,
} from './canon-scorecard.service';
import {
    ComputeCanonFleetScorecardSummary,
    type CanonFleetScorecardSummary,
} from './canon-workflow-health.service';
import {
    GetGraphActionBoolean,
    GetGraphActionNumber,
    GetGraphActionString,
    SetGraphActionOutput,
} from './graph-action-params';

export interface RunCanonScorecardActionResult extends ActionResultSimple {
    Scorecards?: readonly CanonGraphScorecardResult[];
    FleetSummary?: CanonFleetScorecardSummary | null;
}

@RegisterClass(BaseAction, 'Run Canon Scorecard')
export class RunCanonScorecardAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<RunCanonScorecardActionResult> {
        try {
            const user = params.ContextUser;
            const provider = user?.OwningProvider;
            if (!user || !provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_CONTEXT',
                    Message: 'Run Canon Scorecard requires an authenticated ContextUser with an OwningProvider.',
                };
            }

            await GraphEngine.Instance.Config(false, user, provider);
            const graphNameOrId = GetGraphActionString(params, 'GraphName');
            const windowDays = GetGraphActionNumber(params, 'WindowDays', 30);
            const scheduledJobRunId = GetGraphActionString(params, 'ScheduledJobRunID');
            const extractionEvalRunId = GetGraphActionString(params, 'ExtractionEvaluationRunID');
            const persistRun = GetGraphActionBoolean(params, 'PersistRun', true);

            const targetGraphIds: string[] = [];
            if (graphNameOrId) {
                const graph = await GraphEngine.Instance.GetGraphForUser(graphNameOrId, user, undefined, provider, 'Read');
                if (!graph) {
                    return {
                        Success: false,
                        ResultCode: 'GRAPH_NOT_FOUND',
                        Message: `Graph '${graphNameOrId}' does not exist or you do not have Read permission on it.`,
                    };
                }
                targetGraphIds.push(graph.ID);
            } else {
                const canonTypeIds = new UUIDSet(
                    GraphEngine.Instance.GraphTypes.filter((gt) => gt.IsCanon).map((gt) => gt.ID),
                );
                for (const g of GraphEngine.Instance.Graphs) {
                    if (g.Status !== 'Active' || !IsCanonGraph(g, canonTypeIds)) {
                        continue;
                    }
                    const visible = await GraphEngine.Instance.GetGraphForUser(g.ID, user, undefined, provider, 'Read');
                    if (visible) {
                        targetGraphIds.push(visible.ID);
                    }
                }
            }

            const scorecards: CanonGraphScorecardResult[] = [];
            for (const graphId of targetGraphIds) {
                const result = await RunCanonScorecardForGraph(
                    {
                        GraphID: graphId,
                        WindowDays: windowDays,
                        ScheduledJobRunID: scheduledJobRunId,
                        ExtractionEvaluationRunID: targetGraphIds.length === 1 ? extractionEvalRunId : null,
                        PersistRun: persistRun,
                    },
                    user,
                    provider,
                );
                scorecards.push(result);
            }

            const fleetSummary = await ComputeCanonFleetScorecardSummary(user, provider);
            SetGraphActionOutput(params, 'GraphsScoredCount', scorecards.length);
            SetGraphActionOutput(params, 'ScorecardsJSON', JSON.stringify(scorecards));
            SetGraphActionOutput(params, 'FleetSummaryJSON', JSON.stringify(fleetSummary));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Computed Canon scorecard for ${scorecards.length} graph(s).`,
                Scorecards: scorecards,
                FleetSummary: fleetSummary,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonScorecardAction: ${msg}`);
            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: msg,
            };
        }
    }
}
