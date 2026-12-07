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
import { WellKnownUserSource } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine } from '@memberjunction/core-entities';
import { RegisterClass, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    EvaluateCanonMetricTriggersForGraph,
    type EvaluateCanonMetricTriggersResult,
} from './canon-metric-trigger.service';
import { GetGraphActionString, SetGraphActionOutput } from './graph-action-params';

/** Reads `ScheduledJobRunID` from explicit input parameters or `params.Context.ScheduledJobRunID` (scheduler path). */
function resolveScheduledJobRunId(params: RunActionParams): string | undefined {
    const fromParam = GetGraphActionString(params, 'ScheduledJobRunID');
    if (fromParam) {
        return fromParam;
    }
    const ctx = params.Context as { readonly ScheduledJobRunID?: unknown } | undefined;
    if (typeof ctx?.ScheduledJobRunID === 'string') {
        const trimmed = ctx.ScheduledJobRunID.trim();
        if (trimmed.length > 0) {
            return trimmed;
        }
    }
    return undefined;
}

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
            if (triggerId && !IsValidUUID(triggerId)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: `Invalid TriggerID UUID '${triggerId}'.`,
                };
            }
            const scheduledJobRunId = resolveScheduledJobRunId(params);
            if (scheduledJobRunId && !IsValidUUID(scheduledJobRunId)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: `Invalid ScheduledJobRunID UUID '${scheduledJobRunId}'.`,
                };
            }

            await GraphEngine.Instance.Config(false, params.ContextUser, provider);
            const readableGraphs = graphName
                ? await CanonGraphEngine.Instance.ResolveReadableActiveGraphs([graphName], params.ContextUser, { Provider: provider })
                : await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(undefined, params.ContextUser, { Provider: provider });

            if (readableGraphs.length === 0) {
                return {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: graphName
                        ? `Graph '${graphName}' not found or inaccessible.`
                        : 'No active readable Canon graphs found.',
                };
            }

            // ADV-5: In an all-graphs sweep, filter to graphs the caller can Approve/administer
            // so a readable-but-not-approvable graph never aborts the sweep for approvable graphs.
            const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
            const isSystemOrOwner = Boolean(
                (sysUser && UUIDsEqual(sysUser.ID, params.ContextUser.ID)) ||
                    params.ContextUser.Type?.trim().toLowerCase() === 'owner',
            );
            const targetGraphs = [];
            for (const g of readableGraphs) {
                if (isSystemOrOwner || (await GraphEngine.Instance.CanUserApproveGraph(params.ContextUser, g.ID, provider))) {
                    targetGraphs.push(g);
                }
            }

            if (targetGraphs.length === 0) {
                return {
                    Success: false,
                    ResultCode: 'ACCESS_DENIED',
                    Message: graphName
                        ? `Access denied: evaluating metric triggers on graph '${graphName}' requires Approve or Owner.`
                        : 'Access denied: caller has no active Canon graphs with Approve permission.',
                };
            }

            const results: EvaluateCanonMetricTriggersResult[] = [];
            let totalBreached = 0;
            let totalRecovered = 0;
            let totalErrors = 0;
            for (const g of targetGraphs) {
                try {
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
                } catch (graphErr: unknown) {
                    const errMsg = graphErr instanceof Error ? graphErr.message : String(graphErr);
                    totalErrors += 1;
                    results.push({
                        GraphID: g.ID,
                        GraphName: g.Name,
                        EvaluatedCount: 0,
                        BreachedCount: 0,
                        RecoveredCount: 0,
                        ErrorCount: 1,
                        Outcomes: [
                            {
                                TriggerID: triggerId ?? '',
                                TriggerName: '(graph-level error)',
                                GraphConceptID: '',
                                QueryID: null,
                                MeasuredValue: null,
                                Outcome: 'Error',
                                EventID: null,
                                Message: errMsg,
                            },
                        ],
                    });
                }
            }

            SetGraphActionOutput(params, 'GraphsEvaluatedCount', results.length);
            SetGraphActionOutput(params, 'BreachedCount', totalBreached);
            SetGraphActionOutput(params, 'RecoveredCount', totalRecovered);
            SetGraphActionOutput(params, 'ErrorCount', totalErrors);
            // fls-guard: results is a caller-scoped EvaluateCanonMetricTriggersResult[] DTO (no raw entity rows; each graph was checked for caller Approve permission)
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
