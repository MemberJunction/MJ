/**
 * @fileoverview CoreAction `Run Canon Workflow Health` (Wave 7 Slice 7.1).
 *
 * Inspects Canon operational workflow health (configuration, scheduled jobs & failures, failed AI
 * proposal reviews, overdue provisional items, readable graphs) and returns a structured report.
 *
 * @module @memberjunction/core-actions
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError } from '@memberjunction/core';
import { GraphEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { RunCanonWorkflowHealthCheck, type CanonWorkflowHealthReport } from './canon-workflow-health.service';
import { GetGraphActionNumber, GetGraphActionString, SetGraphActionOutput } from './graph-action-params';

export interface RunCanonWorkflowHealthActionResult extends ActionResultSimple {
    HealthReport?: CanonWorkflowHealthReport;
}

@RegisterClass(BaseAction, 'Run Canon Workflow Health')
export class RunCanonWorkflowHealthAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<RunCanonWorkflowHealthActionResult> {
        try {
            const user = params.ContextUser;
            const provider = user?.OwningProvider;
            if (!user || !provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_CONTEXT',
                    Message: 'Run Canon Workflow Health requires an authenticated ContextUser with an OwningProvider.',
                };
            }

            const graphNameOrId = GetGraphActionString(params, 'GraphName');
            const windowDays = GetGraphActionNumber(params, 'WindowDays', 7);
            let resolvedGraphId: string | null = null;
            if (graphNameOrId) {
                await GraphEngine.Instance.Config(false, user, provider);
                const graph = await GraphEngine.Instance.GetGraphForUser(graphNameOrId, user, undefined, provider, 'Read');
                if (!graph) {
                    return {
                        Success: false,
                        ResultCode: 'GRAPH_NOT_FOUND',
                        Message: `Graph '${graphNameOrId}' does not exist or you do not have Read permission on it.`,
                    };
                }
                resolvedGraphId = graph.ID;
            }

            const report = await RunCanonWorkflowHealthCheck(
                { GraphID: resolvedGraphId, WindowDays: windowDays },
                user,
                provider,
            );
            SetGraphActionOutput(params, 'OverallHealth', report.OverallHealth);
            SetGraphActionOutput(params, 'HealthReportJSON', JSON.stringify(report));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Canon workflow health is ${report.OverallHealth} (${report.Checks.length} checks).`,
                HealthReport: report,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonWorkflowHealthAction: ${msg}`);
            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: msg,
            };
        }
    }
}
