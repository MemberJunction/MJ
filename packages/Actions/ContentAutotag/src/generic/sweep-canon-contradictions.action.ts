import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import {
    RunCanonContradictionSweep,
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    type CanonContradictionSweepResult,
} from '@memberjunction/content-pipeline';
import { IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

/** Result returned by {@link SweepCanonContradictionsAction}. */
export interface SweepCanonContradictionsActionResult extends ActionResultSimple {
    GraphsSweptCount?: number;
    CandidatePairsJudged?: number;
    ContradictionsFound?: number;
    TotalCostUSD?: number;
    StoppedByCostCapCount?: number;
    StoppedByUnknownCostCount?: number;
    MalformedReplyCount?: number;
    GraphResults?: readonly CanonContradictionSweepResult[];
}

/**
 * Action `Sweep Canon Contradictions` (Wave 5 Slice 5.6 / D37 / D63 / Finding 586):
 * Invoked by the scheduled job `'Canon Contradiction Sweep'` (shipped `Disabled`) or on demand to
 * run {@link RunCanonContradictionSweep} across one named active graph or all active Canon graphs
 * the caller holds `Use` (`'Execute'`) permission on (A36).
 */
@RegisterClass(BaseAction, 'Sweep Canon Contradictions')
export class SweepCanonContradictionsAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<SweepCanonContradictionsActionResult> {
        try {
            if (!params.ContextUser) {
                return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: 'ContextUser is required to run Sweep Canon Contradictions.' };
            }
            const provider = params.Provider ?? params.ContextUser.OwningProvider;
            if (!provider) {
                return { Success: false, ResultCode: 'MISSING_PROVIDER', Message: 'No metadata provider available to run Sweep Canon Contradictions.' };
            }

            const graphName = getStringParam(params, 'GraphName');
            const explicitConfigName = getStringParam(params, 'AIConfigurationName');
            const aiConfigName = explicitConfigName ?? DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME;

            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);
            const targetGraphs = await resolveUsableTargetGraphs(graphName, params.ContextUser, provider);
            if ('ErrorResult' in targetGraphs) return targetGraphs.ErrorResult;

            const aiConfigID = await resolveAIConfigurationID(aiConfigName, params.ContextUser, provider);
            if (explicitConfigName && !aiConfigID) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_CONFIGURATION',
                    Message: `AI Configuration '${explicitConfigName}' was not found.`,
                };
            }

            const graphResults: CanonContradictionSweepResult[] = [];
            let totalJudged = 0;
            let totalFound = 0;
            let totalCostUSD = 0;
            let stoppedByCostCapCount = 0;
            let stoppedByUnknownCostCount = 0;
            let malformedReplyCount = 0;

            for (const graph of targetGraphs.Graphs) {
                const res = await RunCanonContradictionSweep({
                    GraphID: graph.ID,
                    AIConfigurationID: aiConfigID,
                    ContextUser: params.ContextUser,
                    Provider: provider,
                });
                graphResults.push(res);
                totalJudged += res.CandidatePairsEvaluated;
                totalFound += res.ContradictionsFound;
                totalCostUSD = Number((totalCostUSD + res.TotalCostUSD).toFixed(6));
                if (res.StoppedByCostCap) stoppedByCostCapCount++;
                if (res.StoppedByUnknownCost) stoppedByUnknownCostCount++;
                malformedReplyCount += res.MalformedReplyCount;
            }

            setOutputParam(params, 'GraphsSweptCount', graphResults.length);
            setOutputParam(params, 'CandidatePairsJudged', totalJudged);
            setOutputParam(params, 'ContradictionsFound', totalFound);
            setOutputParam(params, 'TotalCostUSD', totalCostUSD);

            const hasPartialFailure = stoppedByUnknownCostCount > 0 || malformedReplyCount > 0;
            return {
                Success: !hasPartialFailure,
                ResultCode: hasPartialFailure ? 'PARTIAL_FAILURE' : 'SUCCESS',
                Message:
                    `Swept ${graphResults.length} graph(s): judged ${totalJudged} pair(s), proposed ${totalFound} contradiction(s), ` +
                    `total spend $${totalCostUSD.toFixed(6)}` +
                    (hasPartialFailure
                        ? ` (${stoppedByUnknownCostCount} unknown-cost stop(s), ${malformedReplyCount} malformed reply(ies)).`
                        : '.'),
                GraphsSweptCount: graphResults.length,
                CandidatePairsJudged: totalJudged,
                ContradictionsFound: totalFound,
                TotalCostUSD: totalCostUSD,
                StoppedByCostCapCount: stoppedByCostCapCount,
                StoppedByUnknownCostCount: stoppedByUnknownCostCount,
                MalformedReplyCount: malformedReplyCount,
                GraphResults: graphResults,
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`SweepCanonContradictionsAction failed: ${msg}`);
            return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: `Sweep Canon Contradictions failed: ${msg}` };
        }
    }
}

async function resolveUsableTargetGraphs(
    graphName: string | null,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Graphs: readonly MJGraphEntity[] } | { readonly ErrorResult: SweepCanonContradictionsActionResult }> {
    if (graphName) {
        // Use GetGraphForUser('Execute') so unauthorized callers cannot distinguish non-existent
        // from permission-denied private graphs (matching ReviewCanonProposalsAction / A36).
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, 'Execute');
        if (!graph) {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: `Graph '${graphName}' was not found, is not active, or caller lacks Use permission.`,
                },
            };
        }
        return { Graphs: [graph] };
    }

    const activeCanonGraphs = GraphEngine.Instance.Graphs.filter((g) => g.Status === 'Active' && g.GraphType === 'Canon');
    const usable: MJGraphEntity[] = [];
    for (const g of activeCanonGraphs) {
        if (await GraphEngine.Instance.CanUserUseGraph(user, g.ID, provider)) {
            usable.push(g);
        }
    }
    return { Graphs: usable };
}

async function resolveAIConfigurationID(
    configName: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    try {
        await AIEngine.Instance.Config(false, user, provider);
        const match = AIEngine.Instance.Configurations?.find(
            (c) => (c.Name ?? '').trim().toLowerCase() === configName.toLowerCase(),
        );
        return match?.ID ?? null;
    } catch (err: unknown) {
        LogError(`SweepCanonContradictionsAction: failed resolving AI configuration '${configName}': ${err instanceof Error ? err.message : String(err)}`);
        return null;
    }
}

function getStringParam(params: RunActionParams, name: string): string | null {
    const match = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (match?.Value == null) return null;
    const s = String(match.Value).trim();
    return s.length > 0 ? s : null;
}

function setOutputParam(params: RunActionParams, name: string, value: number): void {
    const existing = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
        existing.Value = value;
    } else if (params.Params) {
        params.Params.push({ Name: name, Type: 'Output', Value: value });
    }
}
