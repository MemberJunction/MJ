import { GetPromptUsagePolicy } from '@memberjunction/ai-agents';
import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import {
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    ResolveCanonContradictionSweepRunMaxTotalCostUSD,
    ResolveCanonContradictionSweepSettings,
    RunCanonContradictionSweep,
    type CanonContradictionSweepResult,
} from '@memberjunction/content-pipeline';
import { IMetadataProvider, LogError, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

/** Failure recorded for one graph in a multi-graph {@link SweepCanonContradictionsAction} run (Finding 1211). */
export interface SweepCanonContradictionsFailedGraph {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Error: string;
}

/** Result returned by {@link SweepCanonContradictionsAction}. */
export interface SweepCanonContradictionsActionResult extends ActionResultSimple {
    GraphsSweptCount?: number;
    CandidatePairsJudged?: number;
    SkippedUnchangedVerdictPairs?: number;
    NewVerdictsPersistedCount?: number;
    UpdatedVerdictsCount?: number;
    TotalOverlappingNeighborPairs?: number;
    CoveredNeighborPairsCount?: number;
    UncoveredNeighborPairsCount?: number;
    NeighborPairCoverageRatio?: number;
    ContradictionsFound?: number;
    TotalCostUSD?: number;
    RunMaxTotalCostUSD?: number;
    StoppedByRunCostCap?: boolean;
    StoppedByCostCapCount?: number;
    StoppedByUnknownCostCount?: number;
    MalformedReplyCount?: number;
    FailedPairCount?: number;
    FailedGraphCount?: number;
    FailedGraphs?: readonly SweepCanonContradictionsFailedGraph[];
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
    public static readonly AuthorizesCaller = true;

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
            const requestedConfigName = getStringParam(params, 'AIConfigurationName');
            const explicitConfigName = params.ContextUser.IsOwner ? requestedConfigName : null;
            const aiConfigName = explicitConfigName ?? DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME;
            const maxTotalCostOverride = params.ContextUser.IsOwner ? getNumberParam(params, 'MaxTotalCostUSD') : undefined;

            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);
            const targetGraphs = await resolveUsableTargetGraphs(graphName, params.ContextUser, provider);
            if ('ErrorResult' in targetGraphs) return targetGraphs.ErrorResult;

            if (requestedConfigName) {
                const requestedConfigID = await resolveAIConfigurationID(requestedConfigName, params.ContextUser, provider);
                if (!requestedConfigID) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_CONFIGURATION',
                        Message: `AI Configuration '${requestedConfigName}' was not found.`,
                    };
                }
            }
            const aiConfigID = await resolveAIConfigurationID(aiConfigName, params.ContextUser, provider);

            const [perGraphSettings, configuredCap] = await Promise.all([
                ResolveCanonContradictionSweepSettings({}, params.ContextUser, provider),
                ResolveCanonContradictionSweepRunMaxTotalCostUSD(maxTotalCostOverride, params.ContextUser, provider),
            ]);

            const runCap = params.ContextUser.IsOwner ? configuredCap :
                { MaxTotalCostUSD: Math.min(5, configuredCap.MaxTotalCostUSD) };
            const graphResults: CanonContradictionSweepResult[] = [];
            const failedGraphs: SweepCanonContradictionsFailedGraph[] = [];
            let totalJudged = 0;
            let skippedUnchangedVerdictPairs = 0;
            let newVerdictsPersistedCount = 0;
            let updatedVerdictsCount = 0;
            let totalOverlappingNeighborPairs = 0;
            let coveredNeighborPairsCount = 0;
            let uncoveredNeighborPairsCount = 0;
            let totalFound = 0;
            let totalCostUSD = 0;
            let stoppedByCostCapCount = 0;
            let stoppedByUnknownCostCount = 0;
            let malformedReplyCount = 0;
            let failedPairCount = 0;
            let stoppedByRunCostCap = false;

            for (const graph of targetGraphs.Graphs) {
                const remainingRunBudget = Number(Math.max(0, runCap.MaxTotalCostUSD - totalCostUSD).toFixed(6));
                if (remainingRunBudget <= 0) {
                    stoppedByRunCostCap = true;
                    break;
                }
                const effectivePerGraphCap = Math.min(perGraphSettings.MaxCostUSD, remainingRunBudget);
                const reservation = WellKnownUserSource.Instance.IsSystemUser(params.ContextUser) ? null :
                    await GetPromptUsagePolicy().Reserve({
                        Kind: 'SimplePrompt', User: params.ContextUser, Provider: provider, EstimatedCostUsd: effectivePerGraphCap,
                    });
                const started = Date.now();
                try {
                    const res = await RunCanonContradictionSweep({
                        GraphID: graph.ID,
                        AIConfigurationID: aiConfigID,
                        MaxCostUSD: effectivePerGraphCap,
                        ContextUser: params.ContextUser,
                        Provider: provider,
                    }).catch(async error => {
                        await reservation?.Release();
                        throw error;
                    });
                    await reservation?.Complete({
                        TokensUsed: 0, CostUsd: res.TotalCostUSD, DurationMs: Date.now() - started,
                        UnpricedUnits: res.StoppedByUnknownCost ? 1 : 0,
                    });
                    graphResults.push(res);
                    totalJudged += res.CandidatePairsEvaluated;
                    skippedUnchangedVerdictPairs += res.SkippedUnchangedVerdictPairs;
                    newVerdictsPersistedCount += res.NewVerdictsPersistedCount;
                    updatedVerdictsCount += res.UpdatedVerdictsCount;
                    totalOverlappingNeighborPairs += res.TotalOverlappingNeighborPairs;
                    coveredNeighborPairsCount += res.CoveredNeighborPairsCount;
                    uncoveredNeighborPairsCount += res.UncoveredNeighborPairsCount;
                    totalFound += res.ContradictionsFound;
                    totalCostUSD = Number((totalCostUSD + res.TotalCostUSD).toFixed(6));
                    if (res.StoppedByCostCap) stoppedByCostCapCount++;
                    if (res.StoppedByUnknownCost) stoppedByUnknownCostCount++;
                    malformedReplyCount += res.MalformedReplyCount;
                    failedPairCount += res.FailedPairCount ?? 0;
                    if (totalCostUSD >= runCap.MaxTotalCostUSD) {
                        stoppedByRunCostCap = true;
                        break;
                    }
                } catch (graphErr: unknown) {
                    const msg = graphErr instanceof Error ? graphErr.message : String(graphErr);
                    LogError(`SweepCanonContradictionsAction: graph '${graph.Name}' (${graph.ID}) failed; continuing remaining graphs: ${msg}`);
                    failedGraphs.push({ GraphID: graph.ID, GraphName: graph.Name, Error: msg });
                }
            }

            setOutputParam(params, 'GraphsSweptCount', graphResults.length);
            setOutputParam(params, 'CandidatePairsJudged', totalJudged);
            setOutputParam(params, 'ContradictionsFound', totalFound);
            setOutputParam(params, 'TotalCostUSD', totalCostUSD);

            const neighborPairCoverageRatio =
                totalOverlappingNeighborPairs > 0
                    ? Number(Math.min(1, coveredNeighborPairsCount / totalOverlappingNeighborPairs).toFixed(4))
                    : 1;

            // Findings 1211, 1212, 1213: report PARTIAL_FAILURE on cost-cap stops, unknown-cost stops,
            // malformed replies, isolated pair failures, or failed graphs so action status matches audit rows.
            const hasPartialFailure =
                stoppedByRunCostCap ||
                stoppedByCostCapCount > 0 ||
                stoppedByUnknownCostCount > 0 ||
                malformedReplyCount > 0 ||
                failedPairCount > 0 ||
                failedGraphs.length > 0;
            return {
                Success: !hasPartialFailure,
                ResultCode: hasPartialFailure ? 'PARTIAL_FAILURE' : 'SUCCESS',
                Message:
                    `Swept ${graphResults.length} graph(s): judged ${totalJudged} pair(s) (skipped ${skippedUnchangedVerdictPairs} cached verdict(s)), ` +
                    `covered ${coveredNeighborPairsCount}/${totalOverlappingNeighborPairs} overlapping pair(s) (${(neighborPairCoverageRatio * 100).toFixed(1)}%), ` +
                    `proposed ${totalFound} contradiction(s), total spend $${totalCostUSD.toFixed(6)} (run cap $${runCap.MaxTotalCostUSD.toFixed(2)})` +
                    (hasPartialFailure
                        ? ` (${stoppedByCostCapCount} graph cost-cap stop(s), runCostCap=${stoppedByRunCostCap}, ` +
                          `${stoppedByUnknownCostCount} unknown-cost stop(s), ${malformedReplyCount} malformed reply(ies), ` +
                          `${failedPairCount} failed pair(s), ${failedGraphs.length} failed graph(s)).`
                        : '.'),
                GraphsSweptCount: graphResults.length,
                CandidatePairsJudged: totalJudged,
                SkippedUnchangedVerdictPairs: skippedUnchangedVerdictPairs,
                NewVerdictsPersistedCount: newVerdictsPersistedCount,
                UpdatedVerdictsCount: updatedVerdictsCount,
                TotalOverlappingNeighborPairs: totalOverlappingNeighborPairs,
                CoveredNeighborPairsCount: coveredNeighborPairsCount,
                UncoveredNeighborPairsCount: uncoveredNeighborPairsCount,
                NeighborPairCoverageRatio: neighborPairCoverageRatio,
                ContradictionsFound: totalFound,
                TotalCostUSD: totalCostUSD,
                RunMaxTotalCostUSD: runCap.MaxTotalCostUSD,
                StoppedByRunCostCap: stoppedByRunCostCap,
                StoppedByCostCapCount: stoppedByCostCapCount,
                StoppedByUnknownCostCount: stoppedByUnknownCostCount,
                MalformedReplyCount: malformedReplyCount,
                FailedPairCount: failedPairCount,
                FailedGraphCount: failedGraphs.length,
                FailedGraphs: failedGraphs,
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
        // Use GetGraphForUser('Execute') and enforce GraphType === 'Canon' so unauthorized callers
        // cannot distinguish non-existent, non-Canon, or permission-denied graphs (A36 / Finding 1217).
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, 'Execute');
        if (!graph || graph.Status !== 'Active' || graph.GraphType !== 'Canon') {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: `Graph '${graphName}' was not found, is not an active Canon graph, or caller lacks Use permission.`,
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

function getNumberParam(params: RunActionParams, name: string): number | undefined {
    const match = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (match?.Value == null || String(match.Value).trim().length === 0) return undefined;
    const n = Number(match.Value);
    return Number.isFinite(n) ? n : undefined;
}

function setOutputParam(params: RunActionParams, name: string, value: number): void {
    const existing = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
        existing.Value = value;
    } else if (params.Params) {
        params.Params.push({ Name: name, Type: 'Output', Value: value });
    }
}
