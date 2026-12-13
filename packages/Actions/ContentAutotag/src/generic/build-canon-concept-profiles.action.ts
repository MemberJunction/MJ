/**
 * @fileoverview Action `Build Canon Concept Profiles` (Wave 6 / Slice 6.2 / Follow-up Slice 2).
 *
 * Exposes {@link CanonConceptProfileBuilder} as a first-class MJ Action invoked on demand or by
 * the disabled `'Canon Concept Profile Builder'` scheduled job. Enforces per-graph `Use`
 * permission on writes (`Read` on `DryRun`) and records real `MJ: AI Prompt Runs` IDs and spend.
 *
 * @module @memberjunction/actions-content-autotag
 */

import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CanonConceptProfileBuilder,
    type BuildConceptProfilesResult,
} from '@memberjunction/content-pipeline';
import { type IMetadataProvider, LogError, type UserInfo } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';

/** Result returned by {@link BuildCanonConceptProfilesAction}. */
export interface BuildCanonConceptProfilesActionResult extends ActionResultSimple {
    GraphsProcessedCount?: number;
    EvaluatedConcepts?: number;
    CreatedProposals?: number;
    SkippedDuplicates?: number;
    SkippedNoGroundedFacts?: number;
    TotalCostUSD?: number;
    PromptRunIDs?: readonly string[];
    GraphResults?: readonly BuildConceptProfilesResult[];
}

@RegisterClass(BaseAction, 'Build Canon Concept Profiles')
export class BuildCanonConceptProfilesAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<BuildCanonConceptProfilesActionResult> {
        try {
            if (!params.ContextUser) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'ContextUser is required to run Build Canon Concept Profiles.',
                };
            }
            const provider = params.Provider ?? params.ContextUser.OwningProvider;
            if (!provider) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_PROVIDER',
                    Message: 'No metadata provider available to run Build Canon Concept Profiles.',
                };
            }

            const graphName = getStringParam(params, 'GraphName');
            const conceptIds = parseStringListParam(params, 'ConceptIDs');
            const maxConcepts = getNumberParam(params, 'MaxConcepts');
            const maxFacts = getNumberParam(params, 'MaxFactsPerConcept');
            const aiConfigName = getStringParam(params, 'AIConfigurationName');
            const modelId = getStringParam(params, 'ModelID');
            const requestForUserId = getStringParam(params, 'RequestForUserID');
            const dryRun = getBooleanParam(params, 'DryRun', false);

            await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);
            const targetGraphs = await resolveTargetCanonGraphs(graphName, dryRun, params.ContextUser, provider);
            if ('ErrorResult' in targetGraphs) {
                return targetGraphs.ErrorResult;
            }

            let aiConfigId: string | null = null;
            if (aiConfigName) {
                await AIEngine.Instance.Config(false, params.ContextUser, provider);
                const match = AIEngine.Instance.Configurations?.find(
                    (c) => (c.Name ?? '').trim().toLowerCase() === aiConfigName.toLowerCase(),
                );
                if (!match) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_CONFIGURATION',
                        Message: `AI Configuration '${aiConfigName}' was not found.`,
                    };
                }
                aiConfigId = match.ID;
            }

            const builder = new CanonConceptProfileBuilder();
            const graphResults: BuildConceptProfilesResult[] = [];
            const allPromptRunIds: string[] = [];
            let evaluatedConcepts = 0;
            let createdProposals = 0;
            let skippedDuplicates = 0;
            let skippedNoGroundedFacts = 0;
            let totalCostUSD = 0;

            for (const graph of targetGraphs.Graphs) {
                const res = await builder.BuildProfiles(
                    {
                        GraphID: graph.ID,
                        ConceptIDs: conceptIds,
                        MaxConcepts: maxConcepts,
                        MaxFactsPerConcept: maxFacts,
                        AIConfigurationID: aiConfigId,
                        ModelID: modelId,
                        RequestForUserID: requestForUserId,
                        DryRun: dryRun,
                    },
                    params.ContextUser,
                    provider,
                );
                graphResults.push(res);
                evaluatedConcepts += res.EvaluatedConcepts;
                createdProposals += res.CreatedProposals;
                skippedDuplicates += res.SkippedDuplicates;
                skippedNoGroundedFacts += res.SkippedNoGroundedFacts;
                totalCostUSD = Math.round((totalCostUSD + res.TotalCostUSD) * 1_000_000) / 1_000_000;
                allPromptRunIds.push(...res.PromptRunIDs);
            }

            setOutputParam(params, 'GraphsProcessedCount', graphResults.length);
            setOutputParam(params, 'EvaluatedConcepts', evaluatedConcepts);
            setOutputParam(params, 'CreatedProposals', createdProposals);
            setOutputParam(params, 'SkippedDuplicates', skippedDuplicates);
            setOutputParam(params, 'SkippedNoGroundedFacts', skippedNoGroundedFacts);
            setOutputParam(params, 'TotalCostUSD', totalCostUSD);
            setOutputParam(params, 'PromptRunIDsJSON', JSON.stringify(allPromptRunIds));
            setOutputParam(params, 'ResultsJSON', JSON.stringify(graphResults));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message:
                    `Built concept profiles across ${graphResults.length} graph(s): ` +
                    `evaluated ${evaluatedConcepts} concept(s), created ${createdProposals} proposal(s), ` +
                    `skipped ${skippedDuplicates} duplicate(s) and ${skippedNoGroundedFacts} ungrounded, ` +
                    `total cost $${totalCostUSD.toFixed(6)}.`,
                GraphsProcessedCount: graphResults.length,
                EvaluatedConcepts: evaluatedConcepts,
                CreatedProposals: createdProposals,
                SkippedDuplicates: skippedDuplicates,
                SkippedNoGroundedFacts: skippedNoGroundedFacts,
                TotalCostUSD: totalCostUSD,
                PromptRunIDs: allPromptRunIds,
                GraphResults: graphResults,
            };
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`BuildCanonConceptProfilesAction failed: ${msg}`);
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: `Build Canon Concept Profiles failed: ${msg}`,
            };
        }
    }
}

async function resolveTargetCanonGraphs(
    graphName: string | null,
    dryRun: boolean,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<
    { readonly Graphs: readonly MJGraphEntity[] } | { readonly ErrorResult: BuildCanonConceptProfilesActionResult }
> {
    const requiredAction = dryRun ? 'Read' : 'Execute';
    if (graphName) {
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, requiredAction);
        if (!graph || graph.Status !== 'Active' || graph.GraphType !== 'Canon') {
            return {
                ErrorResult: {
                    Success: false,
                    ResultCode: 'GRAPH_NOT_FOUND',
                    Message: `Graph '${graphName}' was not found, is not an active Canon graph, or caller lacks ${dryRun ? 'Read' : 'Use'} permission.`,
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
        const ok = dryRun
            ? await GraphEngine.Instance.CanUserReadGraph(user, g.ID, provider)
            : await GraphEngine.Instance.CanUserUseGraph(user, g.ID, provider);
        if (ok) {
            allowed.push(g);
        }
    }
    if (allowed.length === 0 && activeCanonGraphs.length > 0) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'ACCESS_DENIED',
                Message: `Caller lacks ${dryRun ? 'Read' : 'Use'} permission on any active Canon graph.`,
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

function parseStringListParam(params: RunActionParams, name: string): string[] | undefined {
    const match = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (match?.Value == null) return undefined;
    if (Array.isArray(match.Value)) {
        const items = match.Value.map((v) => String(v).trim()).filter((v) => v.length > 0);
        return items.length > 0 ? items : undefined;
    }
    const raw = String(match.Value).trim();
    if (!raw) return undefined;
    if (raw.startsWith('[')) {
        const parsed = SafeJSONParse<unknown[]>(raw);
        if (Array.isArray(parsed)) {
            const items = parsed.map((v) => String(v).trim()).filter((v) => v.length > 0);
            return items.length > 0 ? items : undefined;
        }
    }
    const split = raw.split(',').map((v) => v.trim()).filter((v) => v.length > 0);
    return split.length > 0 ? split : undefined;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number): void {
    const existing = params.Params?.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
        existing.Value = value;
    } else if (params.Params) {
        params.Params.push({ Name: name, Type: 'Output', Value: value });
    }
}
