/**
 * @fileoverview Action `Propose Canon Usage Measures` (Wave 6 / Slice 6.4 / Follow-up Slice 2).
 *
 * Exposes {@link CanonUsageMeasuresProposer} as a first-class MJ Action invoked on demand or by
 * the disabled `'Canon Usage Measures Proposer'` scheduled job. Enforces per-graph `Use`
 * permission including dry runs and aggregates audited `MJ: Audit Logs` (`Run Query`)
 * executions plus approved queries into deduplicated `Proposed` `Measures` edges and ledger proposals.
 *
 * @module @memberjunction/actions-content-autotag
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    CanonUsageMeasuresProposer,
    type ProposeUsageMeasuresResult,
} from '@memberjunction/content-pipeline';
import { type IMetadataProvider, LogError, type UserInfo } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { UUIDsEqual, RegisterClass } from '@memberjunction/global';

/** Result returned by {@link ProposeCanonUsageMeasuresAction}. */
export interface ProposeCanonUsageMeasuresActionResult extends ActionResultSimple {
    GraphsProcessedCount?: number;
    EvaluatedPairs?: number;
    CreatedProposals?: number;
    SkippedExistingEdges?: number;
    SkippedExistingProposals?: number;
    GraphResults?: readonly ProposeUsageMeasuresResult[];
}

@RegisterClass(BaseAction, 'Propose Canon Usage Measures')
export class ProposeCanonUsageMeasuresAction extends BaseAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ProposeCanonUsageMeasuresActionResult> {
        try {
            if (!params.ContextUser) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'ContextUser is required to run Propose Canon Usage Measures.',
                };
            }
            const provider = params.Provider ?? params.ContextUser.OwningProvider;
            if (!provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'No metadata provider available to run Propose Canon Usage Measures.',
                };
            }

            const requestedLookbackDays = getNumberParam(params, 'LookbackDays');
            const graphName = getStringParam(params, 'GraphName');
            const minRunCount = getNumberParam(params, 'MinRunCount');
            const lookbackDays = params.ContextUser.IsOwner || requestedLookbackDays == null
                ? requestedLookbackDays : Math.min(90, Math.max(1, Math.floor(requestedLookbackDays)));
            const includeApprovedQueries = getBooleanParam(params, 'IncludeApprovedQueries', true);
            const includeAuditLogRuns = getBooleanParam(params, 'IncludeAuditLogRuns', true);
            const requestForUserId = getStringParam(params, 'RequestForUserID');
            if (requestForUserId && !params.ContextUser.IsOwner && !UUIDsEqual(requestForUserId, params.ContextUser.ID)) {
                return { Success: false, ResultCode: 'ACCESS_DENIED', Message: 'Only an Owner can request work for another user.' };
            }
            const dryRun = getBooleanParam(params, 'DryRun', false);

            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);
            const targetGraphs = await resolveTargetCanonGraphs(graphName, params.ContextUser, provider);
            if ('ErrorResult' in targetGraphs) {
                return targetGraphs.ErrorResult;
            }

            const proposer = new CanonUsageMeasuresProposer();
            const graphResults: ProposeUsageMeasuresResult[] = [];
            let evaluatedPairs = 0;
            let createdProposals = 0;
            let skippedExistingEdges = 0;
            let skippedExistingProposals = 0;

            for (const graph of targetGraphs.Graphs) {
                const res = await proposer.ProposeMeasuresEdges(
                    {
                        GraphID: graph.ID,
                        MinRunCount: minRunCount,
                        LookbackDays: lookbackDays,
                        IncludeApprovedQueries: includeApprovedQueries,
                        IncludeAuditLogRuns: includeAuditLogRuns,
                        RequestForUserID: requestForUserId,
                        DryRun: dryRun,
                    },
                    params.ContextUser,
                    provider,
                );
                graphResults.push(res);
                evaluatedPairs += res.EvaluatedPairs;
                createdProposals += res.CreatedProposals;
                skippedExistingEdges += res.SkippedExistingEdges;
                skippedExistingProposals += res.SkippedExistingProposals;
            }

            setOutputParam(params, 'GraphsProcessedCount', graphResults.length);
            setOutputParam(params, 'EvaluatedPairs', evaluatedPairs);
            setOutputParam(params, 'CreatedProposals', createdProposals);
            setOutputParam(params, 'SkippedExistingEdges', skippedExistingEdges);
            setOutputParam(params, 'SkippedExistingProposals', skippedExistingProposals);
            setOutputParam(params, 'ResultsJSON', JSON.stringify(graphResults));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message:
                    `Evaluated usage Measures proposals across ${graphResults.length} graph(s): ` +
                    `${evaluatedPairs} pair(s), ${createdProposals} created, ` +
                    `${skippedExistingEdges} existing edge(s) skipped, ${skippedExistingProposals} existing proposal(s) skipped.`,
                GraphsProcessedCount: graphResults.length,
                EvaluatedPairs: evaluatedPairs,
                CreatedProposals: createdProposals,
                SkippedExistingEdges: skippedExistingEdges,
                SkippedExistingProposals: skippedExistingProposals,
                GraphResults: graphResults,
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`ProposeCanonUsageMeasuresAction failed: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Propose Canon Usage Measures failed: ${msg}`,
            };
        }
    }
}

async function resolveTargetCanonGraphs(
    graphName: string | null,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<
    { readonly Graphs: readonly MJGraphEntity[] } | { readonly ErrorResult: ProposeCanonUsageMeasuresActionResult }
> {
    const requiredAction = 'Execute';
    if (graphName) {
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, requiredAction);
        if (!graph || graph.Status !== 'Active' || graph.GraphType !== 'Canon') {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: `Graph '${graphName}' was not found, is not an active Canon graph, or caller lacks Execute permission.`,
                },
            };
        }
        return { Graphs: [graph] };
    }

    const activeCanonGraphs = GraphEngine.Instance.Graphs.filter(
        (g) => g.Status === 'Active' && g.GraphType === 'Canon',
    );
    const allowed: MJGraphEntity[] = [];
    for (const g of activeCanonGraphs) {
        const ok = await GraphEngine.Instance.CanUserUseGraph(user, g.ID, provider);
        if (ok) {
            allowed.push(g);
        }
    }
    if (allowed.length === 0 && activeCanonGraphs.length > 0) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'ACCESS_DENIED',
                Message: `Caller lacks Execute permission on any active Canon graph.`,
            },
        };
    }
    return { Graphs: allowed };
}

function getStringParam(params: RunActionParams, name: string): string | null {
    const match = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (match?.Value == null) return null;
    const s = String(match.Value).trim();
    return s.length > 0 ? s : null;
}

function getNumberParam(params: RunActionParams, name: string): number | undefined {
    const match = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (match?.Value == null || String(match.Value).trim().length === 0) return undefined;
    const n = Number(match.Value);
    return Number.isFinite(n) ? n : undefined;
}

function getBooleanParam(params: RunActionParams, name: string, fallback: boolean): boolean {
    const match = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (match?.Value == null) return fallback;
    if (typeof match.Value === 'boolean') return match.Value;
    const lower = String(match.Value).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
    return fallback;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number): void {
    const existing = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
        existing.Value = value;
    } else if (params.Params) {
        params.Params.push({ Name: name, Type: 'Output', Value: value });
    }
}
