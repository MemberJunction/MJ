/**
 * @fileoverview Core Action: `Evaluate Canon Metric Triggers` (Wave 8 Slice 8.2).
 * Evaluates active `MJ: Graph Metric Triggers` across one named graph or all active
 * Canon graphs the caller can approve/administer, raising `Breached`, `Recovered`, or `Error`
 * events through server authority (Decisions A55, A56, A60, A61, S10, S13/S19).
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { CanonGraphEngine, GraphEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    EvaluateCanonMetricTriggersForGraph,
    type EvaluateCanonMetricTriggersResult,
} from './canon-metric-trigger.service';
import { GetGraphActionString, SetGraphActionOutput } from './graph-action-params';

@RegisterClass(BaseAction, 'Evaluate Canon Metric Triggers')
export class EvaluateCanonMetricTriggersAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const provider = params.Provider;
            if (!provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'A metadata provider is required to evaluate Canon metric triggers.',
                };
            }
            const graphName = GetGraphActionString(params, 'GraphName');
            const triggerId = GetGraphActionString(params, 'TriggerID');
            const scheduledJobRunId = GetGraphActionString(params, 'ScheduledJobRunID');

            await GraphEngine.Instance.Config(false, params.ContextUser, provider);
            const targetGraphs = graphName
                ? await CanonGraphEngine.Instance.ResolveReadableActiveGraphs([graphName], params.ContextUser, { Provider: provider })
                : await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(undefined, params.ContextUser, { Provider: provider });

            if (targetGraphs.length === 0) {
                return {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: graphName
                        ? `Graph '${graphName}' not found or inaccessible.`
                        : 'No active readable Canon graphs found.',
                };
            }

            const results: EvaluateCanonMetricTriggersResult[] = [];
            let totalBreached = 0;
            let totalRecovered = 0;
            let totalErrors = 0;
            for (const g of targetGraphs) {
                const res = await EvaluateCanonMetricTriggersForGraph(
                    {
                        GraphID: g.ID,
                        TriggerID: triggerId ?? null,
                        ScheduledJobRunID: scheduledJobRunId ?? null,
                    },
                    params.ContextUser,
                    provider,
                );
                results.push(res);
                totalBreached += res.BreachedCount;
                totalRecovered += res.RecoveredCount;
                totalErrors += res.ErrorCount;
            }

            SetGraphActionOutput(params, 'GraphsEvaluatedCount', results.length);
            SetGraphActionOutput(params, 'BreachedCount', totalBreached);
            SetGraphActionOutput(params, 'RecoveredCount', totalRecovered);
            SetGraphActionOutput(params, 'ErrorCount', totalErrors);
            // fls-guard: results is a caller-scoped CanonMetricTriggerBatchResult[] DTO (no raw entity rows; each graph was checked for caller permission)
            SetGraphActionOutput(params, 'ResultsJSON', JSON.stringify(results));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Evaluated metric triggers across ${results.length} graph(s): ${totalBreached} breached, ${totalRecovered} recovered, ${totalErrors} error(s).`,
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
