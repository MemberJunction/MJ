/**
 * @fileoverview {@link CanonContextResolver} (Canon Wave 4, Slice 4.3 / U5) — single governed
 * context resolver unifying:
 *   1. Canon graph concepts & subgraph expansion (semantic-by-meaning via `ResolveConceptsSemantic`,
 *      ZERO silent lexical fallback per D63 / D64; visibility checked for caller + audience).
 *   2. Agent notes & few-shot examples (`AgentContextInjector`).
 *   3. Pre-execution RAG search scopes (`AgentPreExecutionRAG`) including `GraphSearchProvider`
 *      hits deduplicated cleanly against Canon concepts.
 *   4. Scoped prompt parts (`PromptComponentResolver`).
 *   5. Agent instance instructions & persona (`BuildAgentPersonaAndInstructionsBlock`, D62).
 *
 * Enforces one precedence order (D9 / MJ 6213 / D62), one run-level budget (D9 / D10),
 * strict concept deduplication (each concept appears at most once), mandatory inline wiki
 * citations `[[MJ: Graph Concepts|ID|Name]]` (D11 / MJ #6963), `MJ: AI Agent Context Items`
 * telemetry (`Retrieved`, `Injected`, `Withheld`, `Cited` — D13 / Frozen Test #7), D44
 * answerability + deduplicated gap alerts, D37 open contradictions, and D47 prompt-synonym toggle.
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogWarning,
    Metadata,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    CanonGraphEngine,
    ComputeTermCoverageScore,
    FormatGraphNodeKey,
    GraphEngine,
    IsConceptEffectiveAsOf,
    IsFieldReadableByAll,
    IsGraphConceptStatusVisible,
    ResolveEffectiveAsOfDate,
    type ConceptResolution,
    type GraphNodeRef,
    type GraphSubgraph,
    type MJAIAgentExampleEntity,
    type MJAIAgentNoteEntity,
    type MJGraphConceptEntity,
    type MJGraphEntity,
    type MJScopedPromptPartEntity,
    type SemanticWithheldConceptHit,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { RerankerService } from '@memberjunction/ai-reranker';
import type { SearchResultItem } from '@memberjunction/search-engine';
import { IndexByUUID, MJGlobal, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AgentContextInjector } from '../agent-context-injector';
import { BuildAgentPersonaAndInstructionsBlock } from '../agent-persona-prompt';
import { AgentPreExecutionRAG, type AgentPreExecutionRAGResult } from '../agent-pre-execution-rag';
import { SafeResolveEffectiveAgentProperties } from '../helpers/AgentHelperResolver';
import { PromptComponentResolver } from '../prompt-component-resolver';
import {
    AssembleCanonContextPrompt,
    FormatConceptCitationToken,
    ResolveCanonContextBudget,
} from './CanonContextFormatting';
import {
    BuildAuthorityRankMap,
    ExtractQuestionTerms,
    ParseConceptSynonyms,
    ResolveCanonGraphScope,
} from './CanonQuestionTerms';
import {
    EmitCanonGapAlerts,
    PersistCanonContextItems,
    RecordCitedCanonConcepts,
} from './CanonContextTelemetry';
import type {
    CanonAmbiguousTerm,
    CanonAnswerability,
    CanonCitationRecordResult,
    CanonConceptOriginRoute,
    CanonContextResolverParams,
    CanonContextResult,
    CanonOpenContradiction,
    CanonResolvedConceptItem,
    CanonResolvedTerm,
    CanonWithheldConceptTrace,
    RecordCitedContextItemsParams,
} from './canon-context-resolver.types';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPTS_ENTITY_LOWER = 'mj: graph concepts';
const DEFAULT_MAX_DEPTH = 2; // Two-hop default graph neighborhood expansion bounds traversal fan-out per prompt
const DEFAULT_MAX_NODES = 50; // Caps expanded neighborhood nodes before ranking and prompt budgeting
const POLICY_CONCEPT_TYPES = new Set(['policy', 'constraint', 'rule', 'governance']);

/**
 * Single governed Canon context resolver (Wave 4, Slice 4.3 / U5).
 */
export class CanonContextResolver {
    /**
     * Resolves Canon concepts, notes, examples, pre-execution RAG chunks, scoped prompt parts,
     * and instance persona/instructions into one precedence-ordered, deduplicated, budgeted,
     * citation-contracted prompt block, persisting `MJ: AI Agent Context Items` telemetry and
     * D44 gap alerts.
     */
    public async Resolve(params: CanonContextResolverParams): Promise<CanonContextResult> {
        const provider = params.Provider ?? Metadata.Provider;
        const budget = ResolveCanonContextBudget(params.Budget);
        const includeSynonymsInPrompt = params.IncludeSynonymsInPrompt !== false;
        const effectiveAsOf = ResolveEffectiveAsOfDate(params.AsOfDate);
        const audienceReaders = params.AudienceReaders ? [...params.AudienceReaders] : undefined;
        const sharedOnly = Boolean(audienceReaders && audienceReaders.length > 0);
        const includeProposed = params.IncludeProposed === true;

        await CanonGraphEngine.Instance.EnsureConfigured(params.ContextUser, provider);

        const requestedGraphScope = ResolveCanonGraphScope(params.GraphName, params.GraphNames);
        const readableGraphs = requestedGraphScope.Explicit && requestedGraphScope.Names.length === 0
            ? []
            : await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(
                  requestedGraphScope.Explicit ? requestedGraphScope.Names : undefined,
                  params.ContextUser,
                  { AudienceReaders: audienceReaders, Provider: provider },
              );
        const readableGraphIds = new UUIDSet(readableGraphs.map((g) => g.ID));
        const readableGraphsById = IndexByUUID(readableGraphs);

        // Run independent context routes concurrently:
        // 1. Canon concept resolution (explicit Seeds OR semantic-by-meaning Question/Terms)
        // 2. Notes & examples (AgentContextInjector)
        // 3. Pre-execution RAG + GraphSearchProvider lane (AgentPreExecutionRAG)
        // 4. Scoped prompt parts & Instance persona/instructions
        const [conceptPhase, memoryPhase, ragResult] = await Promise.all([
            this.resolveCanonConceptsAndSubgraph({
                params,
                provider,
                readableGraphs,
                readableGraphIds,
                readableGraphsById,
                effectiveAsOf,
                audienceReaders,
                includeProposed,
            }),
            this.resolveNotesAndExamples(params, sharedOnly),
            this.resolvePreExecutionRAG(params, audienceReaders),
        ]);

        const scopedPromptParts = this.resolveScopedPromptParts(params);
        const instanceInstructionsBlock = this.resolveInstanceInstructionsBlock(params);

        // Merge & deduplicate concepts arriving from RAG's GraphSearchProvider lane against
        // concepts resolved directly from CanonGraphEngine / Seeds (strictly 1 entry per ConceptID!).
        const mergedConcepts = new UUIDMap<CanonResolvedConceptItem>();
        let duplicateConceptsCollapsed = conceptPhase.DuplicateConceptsCollapsed;

        for (const concept of conceptPhase.Concepts) {
            const existing = mergedConcepts.Get(concept.ConceptID);
            if (existing) {
                duplicateConceptsCollapsed++;
                if (concept.Score > existing.Score) {
                    mergedConcepts.Set(concept.ConceptID, concept);
                }
            } else {
                mergedConcepts.Set(concept.ConceptID, concept);
            }
        }

        const nonConceptChunks: SearchResultItem[] = [];
        const ragConceptIds: Array<{ ConceptID: string; Score: number }> = [];
        if (ragResult) {
            for (const item of ragResult.combinedResults) {
                if ((item.EntityName ?? '').trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER && item.RecordID) {
                    ragConceptIds.push({ ConceptID: item.RecordID, Score: item.Score });
                } else {
                    nonConceptChunks.push(item);
                }
            }
        }

        const withheldTraces: CanonWithheldConceptTrace[] = [...conceptPhase.Withheld];

        if (ragConceptIds.length > 0) {
            const hydratedFromRag = await this.hydrateVisibleConceptItems({
                entries: ragConceptIds.map((r) => ({
                    ConceptID: r.ConceptID,
                    Score: r.Score,
                    OriginRoute: 'RAGGraphLane' as const,
                })),
                readableGraphsById,
                includeProposed,
                effectiveAsOf,
                contextUser: params.ContextUser,
                audienceReaders,
                provider,
                withheldSink: withheldTraces,
            });
            for (const c of hydratedFromRag) {
                if (mergedConcepts.Has(c.ConceptID)) {
                    duplicateConceptsCollapsed++;
                } else {
                    mergedConcepts.Set(c.ConceptID, c);
                }
            }
        }

        const allVisibleConcepts = Array.from(mergedConcepts.Values());

        // Detect open Contradicts edges across all resolved visible concepts (D37 / D44)
        const openContradictions = this.collectOpenContradictions(
            allVisibleConcepts,
            conceptPhase.Subgraph,
        );

        const answerability: CanonAnswerability = {
            ResolvedTerms: conceptPhase.ResolvedTerms,
            AmbiguousTerms: conceptPhase.AmbiguousTerms,
            UnknownTerms: conceptPhase.UnknownTerms,
            OpenContradictions: openContradictions,
            CoverageScore: conceptPhase.CoverageScore,
            ...(conceptPhase.UnavailableReason ? { UnavailableReason: conceptPhase.UnavailableReason } : {}),
        };

        // Assemble unified prompt with strict precedence, single run budget, dedup, citations, D47 toggle
        const assembled = AssembleCanonContextPrompt({
            Concepts: allVisibleConcepts,
            Notes: memoryPhase.notes,
            Examples: memoryPhase.examples,
            EvidenceChunks: nonConceptChunks,
            OpenContradictions: openContradictions,
            Budget: budget,
            IncludeSynonymsInPrompt: includeSynonymsInPrompt,
            InstanceInstructionsBlock: instanceInstructionsBlock,
            InstanceConstraintConflictNotices: params.InstanceConstraintConflictNotices,
            DuplicateConceptsCollapsed: duplicateConceptsCollapsed,
            ContextUser: params.ContextUser,
        });

        // Persist D13 / Frozen Test #7 telemetry rows & D44 gap alerts in parallel
        const targetGapGraph = readableGraphs[0] ?? null;
        const [contextItemIDs, gapAlertAuditLogIDs] = await Promise.all([
            PersistCanonContextItems({
                AgentRunID: params.AgentRunID,
                AgentRunStepID: params.AgentRunStepID,
                AgentSessionID: params.AgentSessionID,
                ConversationDetailID: params.ConversationDetailID,
                InjectedConcepts: assembled.Concepts,
                WithheldConcepts: withheldTraces,
                RetrievedConcepts: allVisibleConcepts,
                RecordRetrieved: params.RecordRetrievedTelemetry === true,
                ContextUser: params.ContextUser,
                Provider: provider,
            }),
            params.EmitGapAlerts === false
                ? Promise.resolve<string[]>([])
                : EmitCanonGapAlerts({
                      UnknownTerms: answerability.UnknownTerms,
                      AmbiguousTerms: answerability.AmbiguousTerms,
                      TargetGraph: targetGapGraph,
                      ContextUser: params.ContextUser,
                      Provider: provider,
                  }),
        ]);

        return {
            PromptText: assembled.PromptText,
            Concepts: assembled.Concepts,
            ConstraintNotes: assembled.ConstraintNotes,
            CanonicalBehaviorNotes: assembled.CanonicalBehaviorNotes,
            ProvisionalNotes: assembled.ProvisionalNotes,
            EstablishedNotes: assembled.EstablishedNotes,
            Examples: assembled.Examples,
            EvidenceChunks: assembled.EvidenceChunks,
            ScopedPromptParts: scopedPromptParts,
            RAGResult: ragResult,
            Subgraph: conceptPhase.Subgraph,
            Answerability: answerability,
            ContextItemIDs: contextItemIDs,
            GapAlertAuditLogIDs: gapAlertAuditLogIDs,
            BudgetStats: assembled.BudgetStats,
        };
    }

    /**
     * Parses `params.ResponseText` with the shipped inline citation parser (`ParseDocRecordLinks`,
     * MJ #6963) and persists `'Cited'` telemetry rows in `MJ: AI Agent Context Items` for every
     * cited injected Canon concept (D11 / D13).
     */
    public async RecordCitedContextItems(
        params: RecordCitedContextItemsParams,
    ): Promise<CanonCitationRecordResult> {
        return RecordCitedCanonConcepts(params);
    }

    private async resolveCanonConceptsAndSubgraph(input: {
        readonly params: CanonContextResolverParams;
        readonly provider: IMetadataProvider;
        readonly readableGraphs: readonly MJGraphEntity[];
        readonly readableGraphIds: UUIDSet;
        readonly readableGraphsById: UUIDMap<MJGraphEntity>;
        readonly effectiveAsOf: Date | string;
        readonly audienceReaders: readonly UserInfo[] | undefined;
        readonly includeProposed: boolean;
    }): Promise<{
        Concepts: CanonResolvedConceptItem[];
        Withheld: CanonWithheldConceptTrace[];
        Subgraph: GraphSubgraph;
        ResolvedTerms: CanonResolvedTerm[];
        AmbiguousTerms: CanonAmbiguousTerm[];
        UnknownTerms: string[];
        CoverageScore: number;
        UnavailableReason?: string;
        DuplicateConceptsCollapsed: number;
    }> {
        const { params, provider, readableGraphs, readableGraphIds, readableGraphsById, effectiveAsOf, audienceReaders, includeProposed } = input;
        const emptySubgraph: GraphSubgraph = { Nodes: [], Edges: [] };
        const withheld: CanonWithheldConceptTrace[] = [];
        const withheldSeen = new UUIDSet();
        const pushWithheld = (hit: SemanticWithheldConceptHit, originRoute: CanonConceptOriginRoute): void => {
            if (!hit.ConceptID || withheldSeen.Has(hit.ConceptID)) return;
            withheldSeen.Add(hit.ConceptID);
            withheld.push({
                ConceptID: hit.ConceptID,
                GraphID: hit.GraphID,
                Score: hit.Score,
                VisibilityOutcome: hit.Outcome,
                OriginRoute: originRoute,
            });
        };

        if (readableGraphs.length === 0) {
            const terms = this.resolveTargetTerms(params);
            return {
                Concepts: [],
                Withheld: [],
                Subgraph: emptySubgraph,
                ResolvedTerms: [],
                AmbiguousTerms: [],
                UnknownTerms: terms,
                CoverageScore: 0,
                DuplicateConceptsCollapsed: 0,
            };
        }

        const seedRefs: GraphNodeRef[] = [];
        const seedKeys = new Set<string>();
        const pushSeed = (ref: GraphNodeRef): void => {
            const key = `${ref.EntityName.trim().toLowerCase()}:${ref.RecordID.trim().toLowerCase()}`;
            if (!seedKeys.has(key)) {
                seedKeys.add(key);
                seedRefs.push(ref);
            }
        };

        const rawConceptEntries: Array<{ ConceptID: string; Score: number; OriginRoute: CanonConceptOriginRoute }> = [];
        let duplicateConceptsCollapsed = 0;
        const resolvedTerms: CanonResolvedTerm[] = [];
        const ambiguousTerms: CanonAmbiguousTerm[] = [];
        const unknownTerms: string[] = [];
        const termResolutions: ConceptResolution[] = [];
        let unavailableReason: string | undefined;

        const hasExplicitSeeds = Boolean(params.Seeds && params.Seeds.length > 0);
        if (hasExplicitSeeds) {
            // U5 Rule 4: explicit seeds skip inferring concepts from Question.
            for (const seed of params.Seeds ?? []) {
                pushSeed(seed);
                if (seed.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER && seed.RecordID) {
                    rawConceptEntries.push({
                        ConceptID: seed.RecordID,
                        Score: 1.0,
                        OriginRoute: 'Seed',
                    });
                }
            }
        } else {
            const terms = this.resolveTargetTerms(params);
            const readableGraphNames = readableGraphs.map((g) => g.Name);
            const semanticResults = await Promise.all(
                terms.map((term) =>
                    CanonGraphEngine.Instance.ResolveConceptsSemantic(term, params.ContextUser, provider, {
                        GraphNames: readableGraphNames,
                        AudienceReaders: audienceReaders,
                        IncludeProposed: includeProposed,
                        AsOfDate: effectiveAsOf,
                        OnWithheldHit: (hit) => pushWithheld(hit, 'Semantic'),
                    }),
                ),
            );

            for (let i = 0; i < terms.length; i++) {
                const term = terms[i];
                const res = semanticResults[i];
                termResolutions.push(res);

                if (res.UnavailableReason && !unavailableReason) {
                    unavailableReason = res.UnavailableReason;
                }

                if (res.Status === 'Matched' && res.Matches.length > 0) {
                    const top = res.Matches[0];
                    const topConcept = GraphEngine.Instance.ConceptsByID.Get(top.Node.RecordID);
                    const owningGraph = top.GraphID ? readableGraphsById.Get(top.GraphID) : (topConcept ? readableGraphsById.Get(topConcept.GraphID) : undefined);
                    resolvedTerms.push({
                        Term: term,
                        ConceptID: top.Node.RecordID,
                        ConceptName: top.Node.Label,
                        GraphID: top.GraphID ?? owningGraph?.ID ?? '',
                        GraphName: top.GraphName ?? owningGraph?.Name ?? '',
                        Status: top.Status ?? topConcept?.Status,
                        Score: top.Score,
                        MatchKind: top.Kind,
                        CitationToken: FormatConceptCitationToken(top.Node.RecordID, top.Node.Label),
                    });
                    for (const match of res.Matches) {
                        rawConceptEntries.push({
                            ConceptID: match.Node.RecordID,
                            Score: match.Score,
                            OriginRoute: 'Semantic',
                        });
                        pushSeed({
                            EntityName: match.Node.EntityName,
                            EntityID: match.Node.EntityID,
                            RecordID: match.Node.RecordID,
                        });
                    }
                } else if (res.Status === 'Ambiguous' && res.Candidates.length > 0) {
                    ambiguousTerms.push({
                        Term: term,
                        Candidates: res.Candidates.map((cand) => ({
                            ConceptID: cand.Node.RecordID,
                            ConceptName: cand.Node.Label,
                            GraphID: cand.GraphID ?? '',
                            GraphName: cand.GraphName ?? '',
                            Status: cand.Status,
                            Score: cand.Score,
                            CitationToken: FormatConceptCitationToken(cand.Node.RecordID, cand.Node.Label),
                        })),
                    });
                    for (const cand of res.Candidates) {
                        rawConceptEntries.push({
                            ConceptID: cand.Node.RecordID,
                            Score: cand.Score,
                            OriginRoute: 'Semantic',
                        });
                        pushSeed({
                            EntityName: cand.Node.EntityName,
                            EntityID: cand.Node.EntityID,
                            RecordID: cand.Node.RecordID,
                        });
                    }
                } else {
                    // D44: term matched nothing visible (including hidden-only hits!) -> report as unknown.
                    unknownTerms.push(term);
                }
            }
        }

        // Expand visible subgraph from resolved seeds across readable graphs
        const subgraph = await this.expandSubgraphAcrossGraphs(
            readableGraphs,
            seedRefs,
            {
                Depth: params.MaxDepth ?? DEFAULT_MAX_DEPTH,
                MaxNodes: params.MaxNodes ?? DEFAULT_MAX_NODES,
                EdgeTypes: params.EdgeTypes ? [...params.EdgeTypes] : undefined,
                IncludeProposed: includeProposed,
                AudienceReaders: audienceReaders,
                AsOfDate: effectiveAsOf,
            },
            params.ContextUser,
            provider,
        );

        // Add any visible concept nodes discovered in the expanded subgraph
        const conceptEntityLower = GRAPH_CONCEPTS_ENTITY_LOWER;
        for (const node of subgraph.Nodes) {
            if (node.EntityName.trim().toLowerCase() === conceptEntityLower && !node.IsRedacted) {
                rawConceptEntries.push({
                    ConceptID: node.RecordID,
                    Score: 0.5,
                    OriginRoute: 'Subgraph',
                });
            }
        }

        // Deduplicate raw concept entries by ConceptID before hydrating
        const bestByConceptId = new UUIDMap<{ ConceptID: string; Score: number; OriginRoute: CanonConceptOriginRoute }>();
        for (const entry of rawConceptEntries) {
            const conceptRow = GraphEngine.Instance.ConceptsByID.Get(entry.ConceptID);
            if (conceptRow && !readableGraphIds.Has(conceptRow.GraphID)) {
                continue;
            }
            const prev = bestByConceptId.Get(entry.ConceptID);
            if (prev) {
                duplicateConceptsCollapsed++;
                if (entry.Score > prev.Score) {
                    bestByConceptId.Set(entry.ConceptID, entry);
                }
            } else {
                bestByConceptId.Set(entry.ConceptID, entry);
            }
        }

        const hydratedConcepts = await this.hydrateVisibleConceptItems({
            entries: Array.from(bestByConceptId.Values()),
            readableGraphsById,
            includeProposed,
            effectiveAsOf,
            contextUser: params.ContextUser,
            audienceReaders,
            provider,
            withheldSink: withheld,
        });

        const coverageScore = termResolutions.length > 0 ? ComputeTermCoverageScore(termResolutions) : (hydratedConcepts.length > 0 ? 1 : 0);

        return {
            Concepts: hydratedConcepts,
            Withheld: withheld,
            Subgraph: subgraph,
            ResolvedTerms: resolvedTerms,
            AmbiguousTerms: ambiguousTerms,
            UnknownTerms: unknownTerms,
            CoverageScore: coverageScore,
            UnavailableReason: unavailableReason,
            DuplicateConceptsCollapsed: duplicateConceptsCollapsed,
        };
    }

    private resolveTargetTerms(params: CanonContextResolverParams): string[] {
        if (params.Terms && params.Terms.length > 0) {
            return params.Terms.map((t) => t.trim()).filter((t) => t.length > 0);
        }
        if (params.Question?.trim()) {
            return ExtractQuestionTerms(params.Question);
        }
        return [];
    }

    private async hydrateVisibleConceptItems(input: {
        readonly entries: readonly { ConceptID: string; Score: number; OriginRoute: CanonConceptOriginRoute }[];
        readonly readableGraphsById: UUIDMap<MJGraphEntity>;
        readonly includeProposed: boolean;
        readonly effectiveAsOf: Date | string;
        readonly contextUser: UserInfo;
        readonly audienceReaders: readonly UserInfo[] | undefined;
        readonly provider: IMetadataProvider;
        readonly withheldSink: CanonWithheldConceptTrace[];
    }): Promise<CanonResolvedConceptItem[]> {
        if (input.entries.length === 0) {
            return [];
        }
        const conceptEntity = input.provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
        if (!conceptEntity) {
            return [];
        }

        const refs: GraphNodeRef[] = input.entries.map((e) => ({
            EntityName: GRAPH_CONCEPTS_ENTITY,
            EntityID: conceptEntity.ID,
            RecordID: e.ConceptID,
        }));
        const visible = await GraphEngine.Instance.FilterNodesForUser(
            refs,
            input.contextUser,
            input.audienceReaders,
            {
                IncludeProposed: input.includeProposed,
                Provider: input.provider,
                AsOfDate: input.effectiveAsOf,
            },
        );

        const principals = [input.contextUser, ...(input.audienceReaders ?? [])];
        const canReadName = IsFieldReadableByAll(conceptEntity, 'Name', principals);
        const canReadDesc = IsFieldReadableByAll(conceptEntity, 'Description', principals);
        const canReadSpec = IsFieldReadableByAll(conceptEntity, 'Specification', principals);
        const canReadSynonyms = IsFieldReadableByAll(conceptEntity, 'Synonyms', principals);
        const canReadAuthority = IsFieldReadableByAll(conceptEntity, 'AuthorityTier', principals);

        const conceptById = GraphEngine.Instance.ConceptsByID;
        const authorityRankById = BuildAuthorityRankMap();
        const withheldIds = new UUIDSet(input.withheldSink.map((w) => w.ConceptID));
        const items: CanonResolvedConceptItem[] = [];

        for (const entry of input.entries) {
            const key = FormatGraphNodeKey(conceptEntity.ID, entry.ConceptID);
            const view = visible.get(key);
            const cached = conceptById.Get(entry.ConceptID);
            const owningGraph = cached ? input.readableGraphsById.Get(cached.GraphID) : undefined;

            if (!view || view.IsRedacted || !canReadName) {
                // Frozen Test #7: never put hidden/redacted concept text into prompt; record withheld trace.
                if (!withheldIds.Has(entry.ConceptID)) {
                    withheldIds.Add(entry.ConceptID);
                    input.withheldSink.push({
                        ConceptID: entry.ConceptID,
                        GraphID: cached?.GraphID ?? '',
                        Score: entry.Score,
                        VisibilityOutcome: view?.IsRedacted ? 'Redacted' : 'Hidden',
                        OriginRoute: entry.OriginRoute,
                    });
                }
                continue;
            }
            if (!cached || !owningGraph) {
                continue;
            }
            if (
                !IsGraphConceptStatusVisible(cached.Status, input.includeProposed) ||
                !IsConceptEffectiveAsOf(cached.EffectiveFrom, cached.EffectiveTo, input.effectiveAsOf)
            ) {
                continue;
            }

            const synonyms = canReadSynonyms ? ParseConceptSynonyms(cached.Synonyms) : [];
            const conceptType = (cached.ConceptType ?? 'Concept').trim();
            const isConstraintPolicy = POLICY_CONCEPT_TYPES.has(conceptType.toLowerCase());
            const authorityRank = cached.AuthorityTierID ? (authorityRankById.Get(cached.AuthorityTierID) ?? 0) : 0;

            items.push({
                ConceptID: cached.ID,
                Name: view.Label,
                ConceptType: conceptType,
                Description: canReadDesc ? (cached.Description ?? null) : null,
                Specification: canReadSpec ? (cached.Specification ?? null) : null,
                Synonyms: synonyms,
                Status: cached.Status,
                AuthorityTier: canReadAuthority ? (cached.AuthorityTier ?? null) : null,
                AuthorityRank: authorityRank,
                GraphID: owningGraph.ID,
                GraphName: owningGraph.Name,
                Score: entry.Score,
                CitationToken: FormatConceptCitationToken(cached.ID, view.Label),
                VisibilityOutcome: 'Allowed',
                OriginRoute: entry.OriginRoute,
                EffectiveFrom: cached.EffectiveFrom ? new Date(cached.EffectiveFrom) : null,
                EffectiveTo: cached.EffectiveTo ? new Date(cached.EffectiveTo) : null,
                IsConstraintPolicy: isConstraintPolicy,
            });
        }

        return items;
    }

    private collectOpenContradictions(
        visibleConcepts: readonly CanonResolvedConceptItem[],
        subgraph: GraphSubgraph,
    ): CanonOpenContradiction[] {
        if (visibleConcepts.length === 0) {
            return [];
        }
        const visibleById = new UUIDMap<CanonResolvedConceptItem>();
        for (const c of visibleConcepts) {
            visibleById.Set(c.ConceptID, c);
        }
        const nodeLabelById = new UUIDMap<string>();
        for (const n of subgraph.Nodes) {
            if (n.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER && !n.IsRedacted) {
                nodeLabelById.Set(n.RecordID, n.Label);
            }
        }
        const contradictions: CanonOpenContradiction[] = [];
        const seenEdges = new UUIDSet();

        for (const edge of subgraph.Edges) {
            if (edge.TypeName.trim().toLowerCase() !== 'contradicts') {
                continue;
            }
            if (edge.ID && seenEdges.Has(edge.ID)) {
                continue;
            }
            if (
                edge.Source.EntityName.trim().toLowerCase() !== GRAPH_CONCEPTS_ENTITY_LOWER ||
                edge.Target.EntityName.trim().toLowerCase() !== GRAPH_CONCEPTS_ENTITY_LOWER
            ) {
                continue;
            }
            const srcConcept = visibleById.Get(edge.Source.RecordID);
            const tgtConcept = visibleById.Get(edge.Target.RecordID);
            // Both sides must be visible to the caller/audience (never leak a hidden concept via a contradiction!).
            const srcName = srcConcept?.Name ?? nodeLabelById.Get(edge.Source.RecordID);
            const tgtName = tgtConcept?.Name ?? nodeLabelById.Get(edge.Target.RecordID);
            if (!srcName || !tgtName) {
                continue;
            }
            if (!srcConcept && !tgtConcept) {
                continue;
            }
            if (edge.ID) {
                seenEdges.Add(edge.ID);
            }
            contradictions.push({
                EdgeID: edge.ID,
                SourceConceptID: edge.Source.RecordID,
                SourceConceptName: srcName,
                SourceCitationToken: FormatConceptCitationToken(edge.Source.RecordID, srcName),
                TargetConceptID: edge.Target.RecordID,
                TargetConceptName: tgtName,
                TargetCitationToken: FormatConceptCitationToken(edge.Target.RecordID, tgtName),
                Description: edge.Description ?? null,
            });
        }

        return contradictions;
    }

    private async expandSubgraphAcrossGraphs(
        readableGraphs: readonly MJGraphEntity[],
        seeds: readonly GraphNodeRef[],
        options: {
            readonly Depth: number;
            readonly MaxNodes: number;
            readonly EdgeTypes?: string[];
            readonly IncludeProposed: boolean;
            readonly AudienceReaders?: readonly UserInfo[];
            readonly AsOfDate: Date | string;
        },
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphSubgraph> {
        if (seeds.length === 0 || readableGraphs.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        if (readableGraphs.length === 1) {
            return GraphEngine.Instance.Subgraph(
                readableGraphs[0].ID,
                [...seeds],
                {
                    Depth: options.Depth,
                    MaxNodes: options.MaxNodes,
                    Direction: 'Both',
                    EdgeTypes: options.EdgeTypes,
                    IncludeProposed: options.IncludeProposed,
                    AudienceReaders: options.AudienceReaders,
                    AsOfDate: options.AsOfDate,
                },
                contextUser,
                provider,
            );
        }

        const conceptById = GraphEngine.Instance.ConceptsByID;
        const unscopedSeeds: GraphNodeRef[] = [];
        const seedsByGraphId = new UUIDMap<GraphNodeRef[]>();
        for (const seed of seeds) {
            const concept =
                seed.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER
                    ? conceptById.Get(seed.RecordID)
                    : undefined;
            if (!concept) {
                unscopedSeeds.push(seed);
            } else {
                const list = seedsByGraphId.Get(concept.GraphID) ?? [];
                list.push(seed);
                seedsByGraphId.Set(concept.GraphID, list);
            }
        }

        const subgraphs: GraphSubgraph[] = [];
        for (const g of readableGraphs) {
            const graphSeeds = [...unscopedSeeds, ...(seedsByGraphId.Get(g.ID) ?? [])];
            if (graphSeeds.length === 0) continue;
            subgraphs.push(
                await GraphEngine.Instance.Subgraph(
                    g.ID,
                    graphSeeds,
                    {
                        Depth: options.Depth,
                        MaxNodes: options.MaxNodes,
                        Direction: 'Both',
                        EdgeTypes: options.EdgeTypes,
                        IncludeProposed: options.IncludeProposed,
                        AudienceReaders: options.AudienceReaders,
                        AsOfDate: options.AsOfDate,
                    },
                    contextUser,
                    provider,
                ),
            );
        }

        if (subgraphs.length === 0) return { Nodes: [], Edges: [] };
        if (subgraphs.length === 1) return subgraphs[0];

        const nodeMap = new Map(subgraphs.flatMap((sg) => sg.Nodes.map((n) => [n.Key, n])));
        const edgeMap = new Map(subgraphs.flatMap((sg) => sg.Edges.map((e) => [e.ID, e])));
        return { Nodes: Array.from(nodeMap.values()), Edges: Array.from(edgeMap.values()) };
    }

    private async resolveNotesAndExamples(
        params: CanonContextResolverParams,
        sharedOnly: boolean,
    ): Promise<{ notes: MJAIAgentNoteEntity[]; examples: MJAIAgentExampleEntity[] }> {
        if (!params.Agent || params.IncludeNotesAndExamples === false) {
            return { notes: [], examples: [] };
        }
        const effectiveMem = SafeResolveEffectiveAgentProperties(params.Agent);
        const injectNotes = effectiveMem?.InjectNotes ?? params.Agent.InjectNotes;
        const injectExamples = effectiveMem?.InjectExamples ?? params.Agent.InjectExamples;
        if (!injectNotes && !injectExamples) {
            return { notes: [], examples: [] };
        }

        const injector = new AgentContextInjector();
        const rerankerConfigJson = effectiveMem?.RerankerConfiguration ?? params.Agent.RerankerConfiguration;
        const rerankerConfig = RerankerService.Instance.parseConfiguration(rerankerConfigJson);
        const userId = params.UserID ?? params.ContextUser.ID;

        const maxNotes = Math.min(
            (effectiveMem?.MaxNotesToInject ?? params.Agent.MaxNotesToInject) || 5,
            params.Budget?.MaxNotes ?? Number.MAX_SAFE_INTEGER,
        );
        const maxExamples = Math.min(
            (effectiveMem?.MaxExamplesToInject ?? params.Agent.MaxExamplesToInject) || 3,
            params.Budget?.MaxExamples ?? Number.MAX_SAFE_INTEGER,
        );

        const [notes, examples] = await Promise.all([
            injectNotes
                ? injector.GetNotesForContext({
                      agentId: params.Agent.ID,
                      userId,
                      companyId: params.CompanyID,
                      currentInput: params.Question ?? '',
                      strategy: (effectiveMem?.NoteInjectionStrategy ?? params.Agent.NoteInjectionStrategy) as 'Relevant' | 'Recent' | 'All',
                      maxNotes,
                      contextUser: params.ContextUser,
                      rerankerConfig,
                      primaryScopeEntityId: params.PrimaryScopeEntityID,
                      primaryScopeRecordId: params.PrimaryScopeRecordID,
                      secondaryScopes: params.SecondaryScopes,
                      secondaryScopeConfig: params.SecondaryScopeConfig,
                      SharedOnly: sharedOnly,
                      conversationId: params.ConversationID,
                      observability: params.MemoryObservability,
                  })
                : Promise.resolve<MJAIAgentNoteEntity[]>([]),
            injectExamples
                ? injector.GetExamplesForContext({
                      agentId: params.Agent.ID,
                      userId,
                      companyId: params.CompanyID,
                      currentInput: params.Question ?? '',
                      strategy: (effectiveMem?.ExampleInjectionStrategy ?? params.Agent.ExampleInjectionStrategy) as 'Semantic' | 'Recent' | 'Rated',
                      maxExamples,
                      contextUser: params.ContextUser,
                      rerankerConfig,
                      primaryScopeEntityId: params.PrimaryScopeEntityID,
                      primaryScopeRecordId: params.PrimaryScopeRecordID,
                      secondaryScopes: params.SecondaryScopes,
                      secondaryScopeConfig: params.SecondaryScopeConfig,
                      SharedOnly: sharedOnly,
                      observability: params.MemoryObservability,
                  })
                : Promise.resolve<MJAIAgentExampleEntity[]>([]),
        ]);

        return { notes, examples };
    }

    private async resolvePreExecutionRAG(
        params: CanonContextResolverParams,
        audienceReaders: readonly UserInfo[] | undefined,
    ): Promise<AgentPreExecutionRAGResult | null> {
        if (!params.Agent || params.IncludePreExecutionRAG === false || !params.Question?.trim()) {
            return null;
        }
        try {
            const rag = new AgentPreExecutionRAG();
            return await rag.Execute({
                agent: params.Agent,
                lastUserMessage: params.Question,
                recentMessages: params.ConversationMessages ? params.ConversationMessages.slice(-5) : undefined,
                payload: params.Payload,
                primaryScopeEntityId: params.PrimaryScopeEntityID,
                primaryScopeRecordId: params.PrimaryScopeRecordID,
                secondaryScopes: params.SecondaryScopes,
                contextUser: params.ContextUser,
                activeSkillIDs: params.ActiveSkillIDs,
                audienceReaders: audienceReaders ? [...audienceReaders] : undefined,
            });
        } catch (err: unknown) {
            LogWarning(
                `CanonContextResolver: pre-execution RAG failed non-fatally: ${err instanceof Error ? err.message : String(err)}`,
            );
            return null;
        }
    }

    private resolveScopedPromptParts(params: CanonContextResolverParams): MJScopedPromptPartEntity[] {
        if (!params.Agent || params.IncludeScopedPromptParts === false) {
            return [];
        }
        try {
            const engine = AIEngine.Instance;
            const prompts =
                typeof engine.GetEffectiveAgentPrompts === 'function'
                    ? engine.GetEffectiveAgentPrompts(params.Agent.ID, 'Active')
                    : (engine.AgentPrompts ?? []).filter(
                          (ap) => UUIDsEqual(ap.AgentID, params.Agent!.ID) && ap.Status === 'Active',
                      );
            if (prompts.length === 0) {
                return [];
            }
            const resolver =
                MJGlobal.Instance.ClassFactory.CreateInstance<PromptComponentResolver>(PromptComponentResolver) ??
                new PromptComponentResolver();
            return resolver.Resolve(prompts[0].PromptID, {
                primaryScopeEntityId: params.PrimaryScopeEntityID,
                primaryScopeRecordId: params.PrimaryScopeRecordID,
                secondaryScopes: params.SecondaryScopes,
            });
        } catch (err: unknown) {
            LogWarning(
                `CanonContextResolver: scoped prompt parts resolution failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            return [];
        }
    }

    private resolveInstanceInstructionsBlock(params: CanonContextResolverParams): string | null {
        if (params.InstanceInstructionsBlock !== undefined) {
            return params.InstanceInstructionsBlock;
        }
        if (!params.Agent || params.IncludePersonaAndInstructions === false) {
            return null;
        }
        try {
            const agent = params.Agent;
            // D62 strict per-user isolation: personal instance instructions owned by another user
            // (or in a shared-audience room) NEVER enter the prompt.
            const hasAudience = Boolean(params.AudienceReaders && params.AudienceReaders.length > 0);
            const isForeignPersonalInstance =
                Boolean(agent.OwnerUserID) &&
                Boolean(params.ContextUser.ID) &&
                !UUIDsEqual(agent.OwnerUserID, params.ContextUser.ID);

            const engine = AIEngine.Instance;
            const resolvedPersona =
                typeof engine.ResolveAgentPersona === 'function'
                    ? engine.ResolveAgentPersona(agent.ID, {
                          preferredPersonaId: params.UserPolicy?.PreferredPersonaID ?? null,
                      })
                    : null;
            const persona =
                resolvedPersona && (resolvedPersona.AgentPersona != null || Boolean(params.UserPolicy?.PreferredPersonaID))
                    ? resolvedPersona
                    : null;

            const rawStacked =
                typeof engine.GetStackedAdditionalInstructions === 'function'
                    ? engine.GetStackedAdditionalInstructions(agent.ID)
                    : agent.AdditionalInstructions?.trim()
                      ? [
                            {
                                AgentID: agent.ID,
                                AgentName: agent.Name ?? agent.ID,
                                IsRootOrTemplate: !agent.BaseAgentID || agent.InstantiationMode !== 'None',
                                Instructions: agent.AdditionalInstructions.trim(),
                            },
                        ]
                      : [];

            // Filter out personal instance layers when foreign user or shared audience
            const stackedInstructions =
                hasAudience || isForeignPersonalInstance
                    ? rawStacked.filter((layer) => layer.IsRootOrTemplate)
                    : rawStacked;

            const effectiveAgentName = agent.BaseAgentID
                ? agent.Name || params.UserPolicy?.DisplayNameOverride?.trim() || 'Assistant'
                : params.UserPolicy?.DisplayNameOverride?.trim() || agent.Name || 'Assistant';

            return BuildAgentPersonaAndInstructionsBlock({
                AgentName: effectiveAgentName,
                OwnerUserName: params.ContextUser?.Name ?? null,
                Persona: hasAudience || isForeignPersonalInstance ? null : persona,
                StackedInstructions: stackedInstructions,
            });
        } catch (err: unknown) {
            LogWarning(
                `CanonContextResolver: persona/instructions resolution failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            return null;
        }
    }
}
