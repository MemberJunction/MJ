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

import { LogWarning, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine, CanUserReadEntity, ComputeTermCoverageScore, FormatGraphNodeKey, GraphEngine,
    IsConceptEffectiveAsOf, IsFieldReadableByAll, IsGraphConceptStatusVisible,
    IsPersonApprovedCanonConstraintConcept, ParseCanonAsOfDate, ResolveEffectiveAsOfDate,
    type AgentConstraintConflict, type CanonClarifiedTermEntry, type ConceptResolution, type GraphNodeRef,
    type GraphNodeView, type GraphSubgraph, type MJAIAgentExampleEntity, type MJAIAgentNoteEntity,
    type MJGraphEntity, type MJScopedPromptPartEntity,
    type ParsedCanonAsOfDateResult, type SemanticWithheldConceptHit,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { RerankerService } from '@memberjunction/ai-reranker';
import type { SearchResultItem } from '@memberjunction/search-engine';
import { IndexByUUID, MJGlobal, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual, uuidv4 } from '@memberjunction/global';
import { AgentContextInjector } from '../agent-context-injector';
import { AgentPreExecutionRAG, type AgentPreExecutionRAGResult } from '../agent-pre-execution-rag';
import { GetProviderScopedAIEngine, IsEngineBoundToProvider, ResolveProviderScopedEffectiveAgentProperties } from '../learning/CanonProviderCatalogCache';
import { ResolveProviderScopedEffectiveAgentPrompts } from '../learning/CanonProviderAgentCascade';
import { PromptComponentResolver } from '../prompt-component-resolver';
import {
    AssembleCanonContextPrompt, CollectAncestorAgentIds, DetectRuntimeInstanceConstraintConflicts,
    FormatConceptCitationToken, FormatStructuralNodeCitationToken,
    RaiseRuntimeConstraintConflictRequests, ResolveCanonContextBudget, ResolveOwnerIsolatedInstanceContext,
    type AssembledCanonContextPrompt,
} from './CanonContextFormatting';
import {
    BuildAuthorityRankMap, ExtractQuestionTerms, FilterUsableCanonGraphs,
    MatchVisibleEntitySeedsFromQuestion, ParseConceptSynonyms, ResolveCanonGraphScope,
} from './CanonQuestionTerms';
import { ExpandCanonSubgraphAcrossGraphs, ResolveCanonContextConfig, type CanonContextConfig } from './CanonContextConfig';
import { ApplyRandomHoldout, type CanonRandomHoldoutArm } from './CanonRandomHoldout';
import {
    BuildAppliedClarifiedTerms,
    ResolveSemanticTermsWithClarifications,
} from './CanonClarifiedTermsResolver';
import {
    EmitCanonGapAlerts,
    PersistCanonContextItems,
    RecordCitedCanonConcepts,
    SanitizeStructuralEdgesForPrincipals,
    type PersistRandomHoldoutTelemetry,
} from './CanonContextTelemetry';
import type {
    CanonAmbiguousTerm, CanonAnswerability, CanonCitationRecordResult, CanonConceptOriginRoute,
    CanonContextResolverParams, CanonContextResult, CanonOpenContradiction, CanonResolvedConceptItem,
    CanonResolvedTerm, CanonStructuralNodeItem, CanonWithheldConceptTrace, RecordCitedContextItemsParams,
} from './canon-context-resolver.types';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_CONCEPTS_ENTITY_LOWER = 'mj: graph concepts';
const ENTITIES_ENTITY = 'MJ: Entities';
const ENTITIES_ENTITY_LOWER = 'mj: entities';
const ENTITY_METADATA_PROVIDER_CLASS_LOWER = 'entitymetadataedgeprovider';
const ENTITY_MATCH_TRUNCATED_CAP = 'entity_match_question_truncated';

interface ConceptEntryCandidate { readonly ConceptID: string; readonly Score: number; readonly OriginRoute: CanonConceptOriginRoute; }

interface ConceptGraphScopeContext {
    readonly params: CanonContextResolverParams;
    readonly config: CanonContextConfig;
    readonly provider: IMetadataProvider;
    readonly usableGraphs: readonly MJGraphEntity[];
    readonly usableGraphIds: UUIDSet;
    readonly usableGraphsById: UUIDMap<MJGraphEntity>;
    readonly effectiveAsOf: Date | string;
    readonly audienceReaders: readonly UserInfo[] | undefined;
    readonly includeProposed: boolean;
}

interface SemanticTermOutcome {
    readonly ResolvedTerms: CanonResolvedTerm[];
    readonly AmbiguousTerms: CanonAmbiguousTerm[];
    readonly UnknownTerms: string[];
    readonly UnavailableReason?: string;
    readonly CapsHit: readonly string[];
}

interface SemanticSeedResolutionResult extends SemanticTermOutcome {
    readonly Seeds: readonly GraphNodeRef[];
    readonly ConceptEntries: readonly ConceptEntryCandidate[];
    readonly WithheldHits: readonly { readonly Hit: SemanticWithheldConceptHit; readonly TermKey: string }[];
    readonly ClarifiedWithheldTraces: readonly CanonWithheldConceptTrace[];
    readonly AppliedClarifiedEntries: UUIDMap<CanonClarifiedTermEntry>;
    readonly TermResolutions: ConceptResolution[];
}

interface ConceptSubgraphPhaseResult extends SemanticTermOutcome {
    readonly Concepts: CanonResolvedConceptItem[];
    readonly Withheld: CanonWithheldConceptTrace[];
    readonly WithheldGraphByTermKey: Map<string, string>;
    readonly Subgraph: GraphSubgraph;
    readonly CoverageScore: number;
    readonly DuplicateConceptsCollapsed: number;
    readonly AppliedClarifiedEntries: UUIDMap<CanonClarifiedTermEntry>;
}

interface ResolutionSideEffectsInput {
    readonly Params: CanonContextResolverParams;
    readonly Provider: IMetadataProvider;
    readonly Telemetry: {
        readonly RetrievedConcepts: readonly CanonResolvedConceptItem[];
        readonly WithheldConcepts: readonly CanonWithheldConceptTrace[];
        readonly RandomHoldout: PersistRandomHoldoutTelemetry | null;
        readonly Assembled: AssembledCanonContextPrompt;
    };
    readonly GapAlerts: {
        readonly Answerability: CanonAnswerability;
        readonly WithheldGraphByTermKey: ReadonlyMap<string, string>;
        readonly TargetGraph: MJGraphEntity | null;
        readonly ReadableGraphsById: UUIDMap<MJGraphEntity>;
    };
    readonly InstanceConflicts: { readonly OwnerUserID: string | null; readonly Conflicts: readonly AgentConstraintConflict[] };
}

function buildEmptyCanonContextResult(unavailableReason: string): CanonContextResult {
    return {
        PromptText: '', Concepts: [], ConstraintNotes: [], CanonicalBehaviorNotes: [],
        ProvisionalNotes: [], EstablishedNotes: [], Examples: [], EvidenceChunks: [],
        ScopedPromptParts: [], RAGResult: null, Subgraph: { Nodes: [], Edges: [] },
        StructuralNodes: [], StructuralEdges: [],
        Answerability: {
            ResolvedTerms: [], AmbiguousTerms: [], UnknownTerms: [], OpenContradictions: [],
            CoverageScore: 0, UnavailableReason: unavailableReason,
        },
        ContextItemIDs: [], GapAlertAuditLogIDs: [],
        BudgetStats: {
            TotalItems: 0, TotalChars: 0, DroppedConcepts: 0, DroppedNotes: 0, DroppedExamples: 0,
            DroppedChunks: 0, DroppedStructuralItems: 0, DuplicateConceptsCollapsed: 0,
            ItemsDroppedForBudget: 0, CharsLimitHit: false, CapsHit: [],
        },
        InstanceConstraintConflicts: [], InstanceConflictRequestIDs: [],
    };
}

let warnedMissingProvider = false;

/** Resets the one-time missing-provider warning latch (unit tests only, Finding 615). */
export function ResetCanonContextResolverMissingProviderWarningForTest(): void {
    warnedMissingProvider = false;
}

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
        const provider = params.Provider ?? GraphEngine.Instance.ProviderToUse;
        if (!provider) {
            if (!warnedMissingProvider) {
                warnedMissingProvider = true;
                LogWarning('CanonContextResolver: no metadata provider is available; failing closed and returning empty Canon context without throwing.');
            }
            return buildEmptyCanonContextResult('No metadata provider is available; Canon context resolution failed closed.');
        }

        const config = await ResolveCanonContextConfig(params.ContextUser, provider);
        const budget = ResolveCanonContextBudget({
            MaxTotalItems: params.Budget?.MaxTotalItems ?? config.MaxTotalItems, MaxTotalChars: params.Budget?.MaxTotalChars ?? config.MaxTotalChars,
            MaxConcepts: params.Budget?.MaxConcepts, MaxNotes: params.Budget?.MaxNotes ?? config.MaxNotes,
            MaxExamples: params.Budget?.MaxExamples ?? config.MaxExamples, MaxSearchResults: params.Budget?.MaxSearchResults,
        });
        const capsHit = new Set<string>();
        const includeSynonymsInPrompt = params.IncludeSynonymsInPrompt ?? config.IncludeSynonymsInPrompt;
        let parsedAsOfDate: ParsedCanonAsOfDateResult | undefined;
        let asOfInput: Date | string | undefined = params.AsOfDate;
        if (asOfInput == null && params.AutoParseAsOfDate === true) {
            parsedAsOfDate = ParseCanonAsOfDate(params.Question, params.AsOfDateParseOptions);
            asOfInput = parsedAsOfDate.AsOfDate;
        }
        const effectiveAsOf = ResolveEffectiveAsOfDate(asOfInput);
        const audienceReaders = params.AudienceReaders ? [...params.AudienceReaders] : undefined;
        const sharedOnly = params.ForceSharedOnlyMemory === true || Boolean(audienceReaders && audienceReaders.length > 0);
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
        const readableGraphsById = IndexByUUID(readableGraphs);
        // A36 / Finding 489: require `Use` permission (not merely `Read`) for Canon context injection.
        const usableGraphs = await FilterUsableCanonGraphs(readableGraphs, params.ContextUser, provider);
        const usableGraphIds = new UUIDSet(usableGraphs.map((g) => g.ID));
        const usableGraphsById = IndexByUUID(usableGraphs);

        const [conceptPhase, memoryPhase, ragResult] = await Promise.all([
            this.resolveCanonConceptsAndSubgraph({
                params, config, provider, usableGraphs, usableGraphIds, usableGraphsById,
                effectiveAsOf, audienceReaders, includeProposed,
            }),
            this.resolveNotesAndExamples(params, sharedOnly, config, budget, capsHit),
            this.resolvePreExecutionRAG(params, audienceReaders, config, capsHit),
        ]);
        for (const cap of conceptPhase.CapsHit) capsHit.add(cap);

        const scopedPromptParts = this.resolveScopedPromptParts(params, provider);
        const instanceCtx = ResolveOwnerIsolatedInstanceContext({ ...params, Provider: provider });
        const merged = await this.mergeRagAndCanonConcepts({
            conceptPhase, ragResult, usableGraphsById, includeProposed, effectiveAsOf,
            contextUser: params.ContextUser, audienceReaders, provider,
        });

        const openContradictions = this.collectOpenContradictions(merged.AllVisibleConcepts, conceptPhase.Subgraph);
        const answerability: CanonAnswerability = {
            ResolvedTerms: conceptPhase.ResolvedTerms, AmbiguousTerms: conceptPhase.AmbiguousTerms,
            UnknownTerms: conceptPhase.UnknownTerms, OpenContradictions: openContradictions,
            CoverageScore: conceptPhase.CoverageScore,
            ...(conceptPhase.UnavailableReason ? { UnavailableReason: conceptPhase.UnavailableReason } : {}),
        };

        // D62 runtime conflict detection (owner-isolated instance instructions vs Approved Constraints)
        const detectedConflicts =
            instanceCtx.PersonalAllowed && (instanceCtx.AdditionalInstructions || instanceCtx.PersonaText)
                ? DetectRuntimeInstanceConstraintConflicts({
                      Instance: {
                          AgentID: instanceCtx.AgentID ?? '', AgentName: instanceCtx.AgentName,
                          BaseAgentID: instanceCtx.BaseAgentID, OwnerUserID: instanceCtx.OwnerUserID,
                          AdditionalInstructions: instanceCtx.AdditionalInstructions, PersonaText: instanceCtx.PersonaText,
                      },
                      Concepts: merged.AllVisibleConcepts, Notes: memoryPhase.notes,
                      AncestorAgentIds: CollectAncestorAgentIds(instanceCtx.AgentID, instanceCtx.BaseAgentID, provider, params.ContextUser),
                  })
                : { Conflicts: [] as AgentConstraintConflict[], Notices: [] as string[] };
        const conflictNotices = Array.from(
            new Set([...(params.InstanceConstraintConflictNotices ?? []), ...detectedConflicts.Notices]),
        );

        const principals = [params.ContextUser, ...(audienceReaders ?? [])];
        const visibleStructuralNodes = await this.hydrateVisibleStructuralNodes({
            nodes: conceptPhase.Subgraph.Nodes, contextUser: params.ContextUser,
            audienceReaders, includeProposed, effectiveAsOf, provider,
        });
        const visibleStructuralEdges = SanitizeStructuralEdgesForPrincipals(
            conceptPhase.Subgraph.Edges, principals, provider,
        );

        const holdoutOutcome = this.evaluateRandomHoldoutForResolve({
            config,
            params,
            allVisibleConcepts: merged.AllVisibleConcepts,
            anchorGraphId: usableGraphs[0]?.ID ?? readableGraphs[0]?.ID ?? null,
        });
        const assembled = AssembleCanonContextPrompt({
            Concepts: holdoutOutcome.KeptConcepts, Notes: memoryPhase.notes, Examples: memoryPhase.examples,
            EvidenceChunks: merged.NonConceptChunks, OpenContradictions: openContradictions,
            StructuralNodes: visibleStructuralNodes, StructuralEdges: visibleStructuralEdges,
            Budget: budget, IncludeSynonymsInPrompt: includeSynonymsInPrompt,
            InstanceInstructionsBlock: instanceCtx.Block, InstanceConstraintConflictNotices: conflictNotices,
            DuplicateConceptsCollapsed: merged.DuplicateConceptsCollapsed, ContextUser: params.ContextUser,
        });
        for (const cap of assembled.BudgetStats.CapsHit) capsHit.add(cap);
        const mergedBudgetStats = {
            ...assembled.BudgetStats,
            CapsHit: Array.from(capsHit),
            ...(holdoutOutcome.WithheldConceptIDs ? { RandomHoldoutWithheldCount: holdoutOutcome.WithheldConceptIDs.length } : {}),
        };

        const sideEffects = await this.persistResolutionSideEffects({
            Params: params, Provider: provider,
            Telemetry: {
                RetrievedConcepts: merged.AllVisibleConcepts,
                WithheldConcepts: merged.WithheldTraces,
                RandomHoldout: holdoutOutcome.Telemetry,
                Assembled: assembled,
            },
            GapAlerts: {
                Answerability: answerability, WithheldGraphByTermKey: conceptPhase.WithheldGraphByTermKey,
                TargetGraph: usableGraphs[0] ?? readableGraphs[0] ?? null, ReadableGraphsById: readableGraphsById,
            },
            InstanceConflicts: { OwnerUserID: instanceCtx.OwnerUserID, Conflicts: detectedConflicts.Conflicts },
        });

        const appliedClarifiedTerms = BuildAppliedClarifiedTerms(
            conceptPhase.AppliedClarifiedEntries,
            assembled.Concepts,
        );

        return {
            PromptText: assembled.PromptText, Concepts: assembled.Concepts,
            ConstraintNotes: assembled.ConstraintNotes, CanonicalBehaviorNotes: assembled.CanonicalBehaviorNotes,
            ProvisionalNotes: assembled.ProvisionalNotes, EstablishedNotes: assembled.EstablishedNotes,
            Examples: assembled.Examples, EvidenceChunks: assembled.EvidenceChunks,
            ScopedPromptParts: scopedPromptParts, RAGResult: ragResult, Subgraph: conceptPhase.Subgraph,
            StructuralNodes: assembled.StructuralNodes, StructuralEdges: assembled.StructuralEdges,
            Answerability: answerability, ContextItemIDs: sideEffects.ContextItemIDs,
            GapAlertAuditLogIDs: sideEffects.GapAlertAuditLogIDs, BudgetStats: mergedBudgetStats,
            InstanceConstraintConflicts: detectedConflicts.Conflicts,
            InstanceConflictRequestIDs: sideEffects.InstanceConflictRequestIDs,
            ...holdoutOutcome.ResultFields,
            ...(appliedClarifiedTerms.length > 0 ? { AppliedClarifiedTerms: appliedClarifiedTerms } : {}),
            ...(parsedAsOfDate ? { ParsedAsOfDate: parsedAsOfDate } : {}),
        };
    }

    /** Evaluates D34 per-decision-class random holdout and builds BOTH-arm telemetry & result fields (Findings 597, 1172 & 1176). */
    private evaluateRandomHoldoutForResolve(input: {
        readonly config: CanonContextConfig;
        readonly params: CanonContextResolverParams;
        readonly allVisibleConcepts: readonly CanonResolvedConceptItem[];
        readonly anchorGraphId: string | null;
    }): {
        readonly KeptConcepts: readonly CanonResolvedConceptItem[];
        readonly WithheldConceptIDs: readonly string[] | undefined;
        readonly Telemetry: PersistRandomHoldoutTelemetry | null;
        readonly ResultFields: {
            readonly RandomHoldoutWithheldConceptIDs?: readonly string[];
            readonly RandomHoldoutArm?: CanonRandomHoldoutArm;
            readonly RandomHoldoutBucket?: number;
            readonly RandomHoldoutRate?: number;
            readonly RandomHoldoutDecisionClass?: string;
            readonly RandomHoldoutSeed?: string;
        };
    } {
        if (!input.config.RandomHoldoutEnabled) {
            return { KeptConcepts: input.allVisibleConcepts, WithheldConceptIDs: undefined, Telemetry: null, ResultFields: {} };
        }
        // Finding 597: never fall back to ContextUser.ID (which pins a user permanently); use a fresh per-call UUID.
        const seed = input.params.AgentRunID ?? input.params.AgentSessionID ?? uuidv4();
        const decisionClass = input.params.DecisionClass ?? input.params.Agent?.Name ?? 'default';
        // User-clarified concepts are exempt from D34 random holdout so explicit disambiguation is never silently dropped.
        const clarifiedConcepts = input.allVisibleConcepts.filter((c) => c.OriginRoute === 'Clarified');
        const holdoutEligible = input.allVisibleConcepts.filter((c) => c.OriginRoute !== 'Clarified');
        const holdout = ApplyRandomHoldout(holdoutEligible, {
            Enabled: true,
            HoldoutRate: input.config.RandomHoldoutRate,
            RunID: seed,
            DecisionClass: decisionClass,
        });
        const arm: CanonRandomHoldoutArm = holdout.HoldoutArm ?? 'Control';
        const bucket = holdout.HoldoutBucket ?? 0;
        const withheldIdSet = holdout.WithheldConceptIDs.length > 0 ? new UUIDSet(holdout.WithheldConceptIDs) : null;
        const withheldConcepts = withheldIdSet
            ? holdoutEligible.filter((c) => withheldIdSet.Has(c.ConceptID))
            : [];
        const withheldConceptIDs = holdout.WithheldConceptIDs.length > 0 ? holdout.WithheldConceptIDs : undefined;
        const keptConcepts = clarifiedConcepts.length > 0
            ? [...clarifiedConcepts, ...holdout.KeptConcepts]
            : holdout.KeptConcepts;
        return {
            KeptConcepts: keptConcepts,
            WithheldConceptIDs: withheldConceptIDs,
            Telemetry: {
                Arm: arm,
                Bucket: bucket,
                WithheldConcepts: withheldConcepts,
                DecisionClass: holdout.DecisionClass,
                HoldoutRate: input.config.RandomHoldoutRate,
                Seed: seed,
                AnchorGraphID: input.anchorGraphId,
            },
            ResultFields: {
                ...(withheldConceptIDs ? { RandomHoldoutWithheldConceptIDs: withheldConceptIDs } : {}),
                RandomHoldoutArm: arm,
                RandomHoldoutBucket: bucket,
                RandomHoldoutRate: input.config.RandomHoldoutRate,
                RandomHoldoutDecisionClass: holdout.DecisionClass,
                RandomHoldoutSeed: seed,
            },
        };
    }

    /** Parses inline `[[<EntityName>|<ID>|<Name>]]` citations (`ParseDocRecordLinks`) and persists `'Cited'` telemetry rows (D11 / D13). */
    public async RecordCitedContextItems(params: RecordCitedContextItemsParams): Promise<CanonCitationRecordResult> {
        return RecordCitedCanonConcepts(params);
    }

    private async mergeRagAndCanonConcepts(input: {
        readonly conceptPhase: ConceptSubgraphPhaseResult;
        readonly ragResult: AgentPreExecutionRAGResult | null;
        readonly usableGraphsById: UUIDMap<MJGraphEntity>;
        readonly includeProposed: boolean;
        readonly effectiveAsOf: Date | string;
        readonly contextUser: UserInfo;
        readonly audienceReaders: readonly UserInfo[] | undefined;
        readonly provider: IMetadataProvider;
    }): Promise<{
        readonly AllVisibleConcepts: CanonResolvedConceptItem[];
        readonly NonConceptChunks: SearchResultItem[];
        readonly WithheldTraces: CanonWithheldConceptTrace[];
        readonly DuplicateConceptsCollapsed: number;
    }> {
        const mergedConcepts = new UUIDMap<CanonResolvedConceptItem>();
        let duplicateConceptsCollapsed = input.conceptPhase.DuplicateConceptsCollapsed;

        for (const concept of input.conceptPhase.Concepts) {
            const existing = mergedConcepts.Get(concept.ConceptID);
            if (existing) {
                duplicateConceptsCollapsed++;
                const preferIncoming =
                    concept.Score > existing.Score ||
                    (concept.Score === existing.Score && concept.OriginRoute === 'Clarified' && existing.OriginRoute !== 'Clarified');
                if (preferIncoming) mergedConcepts.Set(concept.ConceptID, concept);
            } else {
                mergedConcepts.Set(concept.ConceptID, concept);
            }
        }

        const nonConceptChunks: SearchResultItem[] = [];
        const ragConceptIds: Array<{ ConceptID: string; Score: number }> = [];
        if (input.ragResult) {
            for (const item of input.ragResult.combinedResults) {
                if ((item.EntityName ?? '').trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER && item.RecordID) {
                    ragConceptIds.push({ ConceptID: item.RecordID, Score: item.Score });
                } else {
                    nonConceptChunks.push(item);
                }
            }
        }

        const withheldTraces: CanonWithheldConceptTrace[] = [...input.conceptPhase.Withheld];
        if (ragConceptIds.length > 0) {
            const hydratedFromRag = await this.hydrateVisibleConceptItems({
                entries: ragConceptIds.map((r) => ({ ConceptID: r.ConceptID, Score: r.Score, OriginRoute: 'RAGGraphLane' as const })),
                usableGraphsById: input.usableGraphsById, includeProposed: input.includeProposed,
                effectiveAsOf: input.effectiveAsOf, contextUser: input.contextUser,
                audienceReaders: input.audienceReaders, provider: input.provider, withheldSink: withheldTraces,
            });
            for (const c of hydratedFromRag) {
                if (mergedConcepts.Has(c.ConceptID)) {
                    duplicateConceptsCollapsed++;
                } else {
                    mergedConcepts.Set(c.ConceptID, c);
                }
            }
        }
        return {
            AllVisibleConcepts: Array.from(mergedConcepts.Values()),
            NonConceptChunks: nonConceptChunks,
            WithheldTraces: withheldTraces,
            DuplicateConceptsCollapsed: duplicateConceptsCollapsed,
        };
    }

    private async persistResolutionSideEffects(input: ResolutionSideEffectsInput): Promise<{
        readonly ContextItemIDs: string[];
        readonly GapAlertAuditLogIDs: string[];
        readonly InstanceConflictRequestIDs: string[];
    }> {
        const { Params: params, Provider: provider, Telemetry: telemetry, GapAlerts: gapAlerts, InstanceConflicts: instanceConflicts } = input;
        const gapAlertPolicy = params.GapAlertPolicy ?? 'all-unknown';
        const unknownTermsForAlerts =
            gapAlertPolicy === 'hidden-only'
                ? gapAlerts.Answerability.UnknownTerms.filter((t) => gapAlerts.WithheldGraphByTermKey.has(t.trim().toLowerCase()))
                : gapAlerts.Answerability.UnknownTerms;
        const unknownTermTargets = new Map<string, { readonly GraphID: string; readonly GraphName: string }>();
        for (const [termKey, withheldGraphId] of gapAlerts.WithheldGraphByTermKey.entries()) {
            const readableGraph = gapAlerts.ReadableGraphsById.Get(withheldGraphId);
            unknownTermTargets.set(termKey, { GraphID: withheldGraphId, GraphName: readableGraph?.Name ?? 'Canon' });
        }
        const shouldRaiseConflictRequests =
            params.RaiseConflictRequests !== false && Boolean(instanceConflicts.OwnerUserID) &&
            Boolean(params.ContextUser.ID) && UUIDsEqual(instanceConflicts.OwnerUserID!, params.ContextUser.ID) &&
            instanceConflicts.Conflicts.length > 0;
        const [contextItemIDs, gapAlertAuditLogIDs, instanceConflictRequestIDs] = await Promise.all([
            PersistCanonContextItems({
                AgentRunID: params.AgentRunID, AgentRunStepID: params.AgentRunStepID,
                AgentSessionID: params.AgentSessionID, ConversationDetailID: params.ConversationDetailID,
                InjectedConcepts: telemetry.Assembled.Concepts, InjectedStructuralNodes: telemetry.Assembled.StructuralNodes,
                InjectedStructuralEdges: telemetry.Assembled.StructuralEdges,
                WithheldConcepts: telemetry.WithheldConcepts, RandomHoldout: telemetry.RandomHoldout,
                RetrievedConcepts: telemetry.RetrievedConcepts,
                RecordRetrieved: params.RecordRetrievedTelemetry === true, ContextUser: params.ContextUser, Provider: provider,
            }),
            params.EmitGapAlerts === false
                ? Promise.resolve<string[]>([])
                : EmitCanonGapAlerts({
                      UnknownTerms: unknownTermsForAlerts, AmbiguousTerms: gapAlerts.Answerability.AmbiguousTerms,
                      TargetGraph: gapAlerts.TargetGraph, UnknownTermTargets: unknownTermTargets,
                      ContextUser: params.ContextUser, Provider: provider,
                  }),
            shouldRaiseConflictRequests
                ? RaiseRuntimeConstraintConflictRequests(instanceConflicts.Conflicts, params.ContextUser, provider)
                : Promise.resolve<string[]>([]),
        ]);
        return {
            ContextItemIDs: contextItemIDs,
            GapAlertAuditLogIDs: gapAlertAuditLogIDs,
            InstanceConflictRequestIDs: instanceConflictRequestIDs,
        };
    }

    private async resolveCanonConceptsAndSubgraph(input: ConceptGraphScopeContext): Promise<ConceptSubgraphPhaseResult> {
        const { params, config, provider, usableGraphs, usableGraphIds, usableGraphsById, effectiveAsOf, audienceReaders, includeProposed } = input;
        const capsHit = new Set<string>();
        const emptySubgraph: GraphSubgraph = { Nodes: [], Edges: [] };
        const withheld: CanonWithheldConceptTrace[] = [];
        const withheldSeen = new UUIDSet();
        const withheldGraphByTermKey = new Map<string, string>();
        const pushWithheld = (hit: SemanticWithheldConceptHit, originRoute: CanonConceptOriginRoute, termKey?: string): void => {
            if (termKey && hit.GraphID && !withheldGraphByTermKey.has(termKey)) {
                withheldGraphByTermKey.set(termKey, hit.GraphID);
            }
            if (!hit.ConceptID || withheldSeen.Has(hit.ConceptID)) return;
            withheldSeen.Add(hit.ConceptID);
            withheld.push({ ConceptID: hit.ConceptID, GraphID: hit.GraphID, Score: hit.Score, VisibilityOutcome: hit.Outcome, OriginRoute: originRoute });
        };

        if (usableGraphs.length === 0) {
            return {
                Concepts: [], Withheld: [], WithheldGraphByTermKey: withheldGraphByTermKey, Subgraph: emptySubgraph,
                ResolvedTerms: [], AmbiguousTerms: [], UnknownTerms: this.resolveTargetTerms(params, config.MaxTerms, capsHit),
                CoverageScore: 0, DuplicateConceptsCollapsed: 0, CapsHit: Array.from(capsHit),
                AppliedClarifiedEntries: new UUIDMap(),
            };
        }

        const seedRefs: GraphNodeRef[] = [];
        const seedKeys = new Set<string>();
        const pushSeed = (ref: GraphNodeRef): void => {
            const key = `${ref.EntityName.trim().toLowerCase()}:${NormalizeUUID(ref.RecordID)}`;
            if (!seedKeys.has(key)) { seedKeys.add(key); seedRefs.push(ref); }
        };

        const rawConceptEntries: ConceptEntryCandidate[] = [];
        let resolvedTerms: CanonResolvedTerm[] = [];
        let ambiguousTerms: CanonAmbiguousTerm[] = [];
        let unknownTerms: string[] = [];
        let termResolutions: ConceptResolution[] = [];
        let unavailableReason: string | undefined;
        let appliedClarifiedEntries = new UUIDMap<CanonClarifiedTermEntry>();

        if (params.Seeds && params.Seeds.length > 0) {
            // U5 Rule 4: explicit seeds skip inferring concepts from Question.
            for (const seed of params.Seeds) {
                pushSeed(seed);
                if (seed.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER && seed.RecordID) {
                    rawConceptEntries.push({ ConceptID: seed.RecordID, Score: 1.0, OriginRoute: 'Seed' });
                }
            }
        } else {
            const sem = await this.resolveSemanticTermsAndEntitySeeds(input);
            for (const cap of sem.CapsHit) capsHit.add(cap);
            for (const wh of sem.WithheldHits) pushWithheld(wh.Hit, 'Semantic', wh.TermKey);
            for (const wh of sem.ClarifiedWithheldTraces) {
                if (wh.ConceptID && !withheldSeen.Has(wh.ConceptID)) {
                    withheldSeen.Add(wh.ConceptID);
                    withheld.push(wh);
                }
            }
            for (const seed of sem.Seeds) pushSeed(seed);
            rawConceptEntries.push(...sem.ConceptEntries);
            resolvedTerms = sem.ResolvedTerms;
            ambiguousTerms = sem.AmbiguousTerms;
            unknownTerms = sem.UnknownTerms;
            termResolutions = sem.TermResolutions;
            unavailableReason = sem.UnavailableReason;
            appliedClarifiedEntries = sem.AppliedClarifiedEntries;
        }

        const subgraph = await ExpandCanonSubgraphAcrossGraphs(
            usableGraphs, seedRefs,
            {
                Depth: params.MaxDepth ?? config.MaxDepth, MaxNodes: params.MaxNodes ?? config.MaxNodes,
                EdgeTypes: params.EdgeTypes ? [...params.EdgeTypes] : undefined,
                IncludeProposed: includeProposed, AudienceReaders: audienceReaders, AsOfDate: effectiveAsOf,
            },
            params.ContextUser, provider, capsHit,
        );

        for (const node of subgraph.Nodes) {
            if (node.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER && !node.IsRedacted) {
                rawConceptEntries.push({ ConceptID: node.RecordID, Score: 0.5, OriginRoute: 'Subgraph' });
            }
        }

        const { Entries: dedupedEntries, DuplicatesCollapsed: duplicateConceptsCollapsed } =
            this.deduplicateConceptEntries(rawConceptEntries, usableGraphIds, provider);
        const hydratedConcepts = await this.hydrateVisibleConceptItems({
            entries: dedupedEntries, usableGraphsById, includeProposed, effectiveAsOf,
            contextUser: params.ContextUser, audienceReaders, provider, withheldSink: withheld,
        });
        const coverageScore = termResolutions.length > 0
            ? ComputeTermCoverageScore(termResolutions)
            : (hydratedConcepts.length > 0 ? 1 : 0);

        return {
            Concepts: hydratedConcepts, Withheld: withheld, WithheldGraphByTermKey: withheldGraphByTermKey,
            Subgraph: subgraph, ResolvedTerms: resolvedTerms, AmbiguousTerms: ambiguousTerms,
            UnknownTerms: unknownTerms, CoverageScore: coverageScore, UnavailableReason: unavailableReason,
            DuplicateConceptsCollapsed: duplicateConceptsCollapsed, CapsHit: Array.from(capsHit),
            AppliedClarifiedEntries: appliedClarifiedEntries,
        };
    }

    private async resolveSemanticTermsAndEntitySeeds(
        input: ConceptGraphScopeContext,
    ): Promise<SemanticSeedResolutionResult> {
        const { params, config, provider, usableGraphs, usableGraphIds, usableGraphsById, effectiveAsOf, audienceReaders, includeProposed } = input;
        const localCapsHit = new Set<string>();
        const terms = this.resolveTargetTerms(params, config.MaxTerms, localCapsHit);
        const usableGraphIdList = usableGraphs.map((g) => g.ID);
        await GraphEngine.Instance.EnsureGraphsConceptsLoaded(
            usableGraphIdList,
            params.ContextUser,
            provider,
        );
        const resolved = await ResolveSemanticTermsWithClarifications({
            ClarifiedTerms: params.ClarifiedTerms,
            StickyClarifiedTerms: params.StickyClarifiedTerms === true,
            Terms: terms,
            Question: params.Question,
            HasExplicitTerms: Boolean(params.Terms && params.Terms.length > 0),
            UsableGraphIds: usableGraphIds,
            UsableGraphsById: usableGraphsById,
            IncludeProposed: includeProposed,
            EffectiveAsOf: effectiveAsOf,
            ContextUser: params.ContextUser,
            AudienceReaders: audienceReaders,
            Provider: provider,
        });

        // Finding 546: for metadata-projected graphs (EntityMetadataEdgeProvider), match visible MJ: Entities
        // named in Question (caller + audience) with ZERO oracle seeds. Concepts remain 100% pure semantic (D63/D64).
        if (params.Question?.trim() && this.hasActiveEntityMetadataProvider(usableGraphIds, provider)) {
            const principals = [params.ContextUser, ...(audienceReaders ?? [])];
            const entityMatch = MatchVisibleEntitySeedsFromQuestion(
                params.Question, provider, principals, config.MaxEntityMatchQuestionLength,
            );
            if (entityMatch.Truncated) localCapsHit.add(ENTITY_MATCH_TRUNCATED_CAP);
            resolved.Seeds.push(...entityMatch.Seeds);
        }

        return {
            ...resolved,
            CapsHit: Array.from(localCapsHit),
        };
    }

    private deduplicateConceptEntries(
        rawEntries: readonly ConceptEntryCandidate[],
        usableGraphIds: UUIDSet,
        provider?: IMetadataProvider,
    ): { readonly Entries: ConceptEntryCandidate[]; readonly DuplicatesCollapsed: number } {
        let duplicatesCollapsed = 0;
        const conceptById =
            typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
                ? GraphEngine.Instance.GetConceptsByIDForProvider(provider)
                : GraphEngine.Instance.ConceptsByID;
        const bestByConceptId = new UUIDMap<ConceptEntryCandidate>();
        for (const entry of rawEntries) {
            const conceptRow = conceptById.Get(entry.ConceptID);
            if (conceptRow && !usableGraphIds.Has(conceptRow.GraphID)) continue;
            const prev = bestByConceptId.Get(entry.ConceptID);
            if (prev) {
                duplicatesCollapsed++;
                const preferIncoming =
                    entry.Score > prev.Score ||
                    (entry.Score === prev.Score && entry.OriginRoute === 'Clarified' && prev.OriginRoute !== 'Clarified');
                if (preferIncoming) bestByConceptId.Set(entry.ConceptID, entry);
            } else {
                bestByConceptId.Set(entry.ConceptID, entry);
            }
        }
        return { Entries: Array.from(bestByConceptId.Values()), DuplicatesCollapsed: duplicatesCollapsed };
    }

    private resolveTargetTerms(params: CanonContextResolverParams, maxTerms: number, capsHit: Set<string>): string[] {
        let rawTerms: string[] = [];
        if (params.Terms && params.Terms.length > 0) {
            rawTerms = params.Terms.map((t) => t.trim()).filter((t) => t.length > 0);
        } else if (params.Question?.trim()) {
            rawTerms = ExtractQuestionTerms(params.Question);
        }
        if (rawTerms.length > maxTerms) {
            capsHit.add('maxTerms');
            return rawTerms.slice(0, maxTerms);
        }
        return rawTerms;
    }

    private async hydrateVisibleConceptItems(input: {
        readonly entries: readonly ConceptEntryCandidate[];
        readonly usableGraphsById: UUIDMap<MJGraphEntity>;
        readonly includeProposed: boolean;
        readonly effectiveAsOf: Date | string;
        readonly contextUser: UserInfo;
        readonly audienceReaders: readonly UserInfo[] | undefined;
        readonly provider: IMetadataProvider;
        readonly withheldSink: CanonWithheldConceptTrace[];
    }): Promise<CanonResolvedConceptItem[]> {
        if (input.entries.length === 0 || !input.provider) return [];
        const conceptEntity = input.provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
        if (!conceptEntity) return [];

        const refs: GraphNodeRef[] = input.entries.map((e) => ({
            EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptEntity.ID, RecordID: e.ConceptID,
        }));
        const visible = await GraphEngine.Instance.FilterNodesForUser(refs, input.contextUser, input.audienceReaders, {
            IncludeProposed: input.includeProposed, Provider: input.provider, AsOfDate: input.effectiveAsOf,
        });

        const principals = [input.contextUser, ...(input.audienceReaders ?? [])];
        const canReadName = IsFieldReadableByAll(conceptEntity, 'Name', principals);
        const canReadDesc = IsFieldReadableByAll(conceptEntity, 'Description', principals);
        const canReadSpec = IsFieldReadableByAll(conceptEntity, 'Specification', principals);
        const canReadSynonyms = IsFieldReadableByAll(conceptEntity, 'Synonyms', principals);
        const canReadAuthority = IsFieldReadableByAll(conceptEntity, 'AuthorityTier', principals);

        const conceptById =
            typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
                ? GraphEngine.Instance.GetConceptsByIDForProvider(input.provider)
                : GraphEngine.Instance.ConceptsByID;
        const authorityRankById = BuildAuthorityRankMap(input.provider);
        const withheldIds = new UUIDSet(input.withheldSink.map((w) => w.ConceptID));
        const items: CanonResolvedConceptItem[] = [];

        for (const entry of input.entries) {
            const view = visible.get(FormatGraphNodeKey(conceptEntity.ID, entry.ConceptID));
            const cached = conceptById.Get(entry.ConceptID);
            const owningGraph = cached ? input.usableGraphsById.Get(cached.GraphID) : undefined;
            if (!view || view.IsRedacted || !canReadName) {
                // Frozen Test #7: never put hidden/redacted concept text into prompt; record withheld trace.
                if (!withheldIds.Has(entry.ConceptID)) {
                    withheldIds.Add(entry.ConceptID);
                    input.withheldSink.push({
                        ConceptID: entry.ConceptID, GraphID: cached?.GraphID ?? '', Score: entry.Score,
                        VisibilityOutcome: view?.IsRedacted ? 'Redacted' : 'Hidden', OriginRoute: entry.OriginRoute,
                    });
                }
                continue;
            }
            if (!cached || !owningGraph) continue;
            if (
                !IsGraphConceptStatusVisible(cached.Status, input.includeProposed) ||
                !IsConceptEffectiveAsOf(cached.EffectiveFrom, cached.EffectiveTo, input.effectiveAsOf)
            ) {
                continue;
            }
            const conceptType = (cached.ConceptType ?? 'Concept').trim();
            const approvalMode = cached.ApprovalMode ?? null;
            items.push({
                ConceptID: cached.ID, Name: view.Label, ConceptType: conceptType,
                Description: canReadDesc ? (cached.Description ?? null) : null,
                Specification: canReadSpec ? (cached.Specification ?? null) : null,
                Synonyms: canReadSynonyms ? ParseConceptSynonyms(cached.Synonyms) : [],
                Status: cached.Status,
                AuthorityTier: canReadAuthority ? (cached.AuthorityTier ?? null) : null,
                AuthorityRank: cached.AuthorityTierID ? (authorityRankById.Get(cached.AuthorityTierID) ?? 0) : 0,
                GraphID: owningGraph.ID, GraphName: owningGraph.Name, Score: entry.Score,
                CitationToken: FormatConceptCitationToken(cached.ID, view.Label),
                VisibilityOutcome: 'Allowed', OriginRoute: entry.OriginRoute,
                EffectiveFrom: cached.EffectiveFrom ? new Date(cached.EffectiveFrom) : null,
                EffectiveTo: cached.EffectiveTo ? new Date(cached.EffectiveTo) : null,
                // Findings 492 & 510: single shared rule for person-approved Policy/Constraint authority.
                IsConstraintPolicy: IsPersonApprovedCanonConstraintConcept({ Status: cached.Status, ConceptType: conceptType, ApprovalMode: approvalMode }),
                ApprovalMode: approvalMode,
            });
        }
        return items;
    }

    private collectOpenContradictions(
        visibleConcepts: readonly CanonResolvedConceptItem[],
        subgraph: GraphSubgraph,
    ): CanonOpenContradiction[] {
        if (visibleConcepts.length === 0) return [];
        const visibleById = new UUIDMap<CanonResolvedConceptItem>();
        for (const c of visibleConcepts) visibleById.Set(c.ConceptID, c);
        const contradictions: CanonOpenContradiction[] = [];
        const seenEdges = new UUIDSet();

        for (const edge of subgraph.Edges) {
            if (edge.TypeName.trim().toLowerCase() !== 'contradicts') continue;
            if (edge.ID && seenEdges.Has(edge.ID)) continue;
            if (
                edge.Source.EntityName.trim().toLowerCase() !== GRAPH_CONCEPTS_ENTITY_LOWER ||
                edge.Target.EntityName.trim().toLowerCase() !== GRAPH_CONCEPTS_ENTITY_LOWER
            ) continue;
            // Finding 491: BOTH sides must be verified visible concepts in visibleById (never fall back to subgraph labels!).
            const src = visibleById.Get(edge.Source.RecordID);
            const tgt = visibleById.Get(edge.Target.RecordID);
            if (!src || !tgt) continue;
            if (edge.ID) seenEdges.Add(edge.ID);
            contradictions.push({
                EdgeID: edge.ID, SourceConceptID: src.ConceptID, SourceConceptName: src.Name, SourceCitationToken: src.CitationToken,
                TargetConceptID: tgt.ConceptID, TargetConceptName: tgt.Name, TargetCitationToken: tgt.CitationToken,
                Description: edge.Description ?? null,
            });
        }
        return contradictions;
    }

    private async resolveNotesAndExamples(
        params: CanonContextResolverParams,
        sharedOnly: boolean,
        config: CanonContextConfig,
        budget: { readonly MaxNotes: number; readonly MaxExamples: number },
        capsHit: Set<string>,
    ): Promise<{ notes: MJAIAgentNoteEntity[]; examples: MJAIAgentExampleEntity[] }> {
        if (!params.Agent || params.IncludeNotesAndExamples === false) {
            return { notes: [], examples: [] };
        }
        const effectiveMem = ResolveProviderScopedEffectiveAgentProperties(params.Agent, params.Provider, params.ContextUser);
        const injectNotes = effectiveMem?.InjectNotes ?? params.Agent.InjectNotes;
        const injectExamples = effectiveMem?.InjectExamples ?? params.Agent.InjectExamples;
        if (!injectNotes && !injectExamples) {
            return { notes: [], examples: [] };
        }

        const injector = new AgentContextInjector();
        const rerankerConfigJson = effectiveMem?.RerankerConfiguration ?? params.Agent.RerankerConfiguration;
        const rerankerConfig = RerankerService.Instance.parseConfiguration(rerankerConfigJson);
        const userId = sharedOnly ? undefined : (params.UserID ?? params.ContextUser.ID);

        const agentMaxNotes = effectiveMem?.MaxNotesToInject ?? params.Agent.MaxNotesToInject;
        const maxNotes = Math.min(agentMaxNotes && agentMaxNotes > 0 ? agentMaxNotes : config.MaxNotes, budget.MaxNotes);
        const agentMaxExamples = effectiveMem?.MaxExamplesToInject ?? params.Agent.MaxExamplesToInject;
        const maxExamples = Math.min(
            agentMaxExamples && agentMaxExamples > 0 ? agentMaxExamples : config.MaxExamples,
            budget.MaxExamples,
        );

        const [notes, examples] = await Promise.all([
            injectNotes
                ? injector.GetNotesForContext({
                      agentId: params.Agent.ID, userId, companyId: params.CompanyID,
                      currentInput: params.Question ?? '',
                      strategy: (effectiveMem?.NoteInjectionStrategy ?? params.Agent.NoteInjectionStrategy) as 'Relevant' | 'Recent' | 'All',
                      maxNotes, contextUser: params.ContextUser, rerankerConfig,
                      primaryScopeEntityId: params.PrimaryScopeEntityID, primaryScopeRecordId: params.PrimaryScopeRecordID,
                      secondaryScopes: params.SecondaryScopes, secondaryScopeConfig: params.SecondaryScopeConfig,
                      SharedOnly: sharedOnly, conversationId: params.ConversationID, observability: params.MemoryObservability,
                      provider: params.Provider,
                  })
                : Promise.resolve<MJAIAgentNoteEntity[]>([]),
            injectExamples
                ? injector.GetExamplesForContext({
                      agentId: params.Agent.ID, userId, companyId: params.CompanyID,
                      currentInput: params.Question ?? '',
                      strategy: (effectiveMem?.ExampleInjectionStrategy ?? params.Agent.ExampleInjectionStrategy) as 'Semantic' | 'Recent' | 'Rated',
                      maxExamples, contextUser: params.ContextUser, rerankerConfig,
                      primaryScopeEntityId: params.PrimaryScopeEntityID, primaryScopeRecordId: params.PrimaryScopeRecordID,
                      secondaryScopes: params.SecondaryScopes, secondaryScopeConfig: params.SecondaryScopeConfig,
                      SharedOnly: sharedOnly, observability: params.MemoryObservability,
                      provider: params.Provider,
                  })
                : Promise.resolve<MJAIAgentExampleEntity[]>([]),
        ]);

        if (injectNotes && maxNotes > 0 && notes.length >= maxNotes) capsHit.add('maxNotes');
        if (injectExamples && maxExamples > 0 && examples.length >= maxExamples) capsHit.add('maxExamples');
        return { notes, examples };
    }

    private async resolvePreExecutionRAG(
        params: CanonContextResolverParams,
        audienceReaders: readonly UserInfo[] | undefined,
        config: CanonContextConfig,
        capsHit: Set<string>,
    ): Promise<AgentPreExecutionRAGResult | null> {
        if (!params.Agent || params.IncludePreExecutionRAG === false || !params.Question?.trim()) return null;
        try {
            const maxConvMessages = config.MaxConversationMessages;
            let recentMessages = params.ConversationMessages;
            if (recentMessages && recentMessages.length > maxConvMessages) {
                capsHit.add('maxConversationMessages');
                recentMessages = maxConvMessages > 0 ? recentMessages.slice(-maxConvMessages) : [];
            }
            return await new AgentPreExecutionRAG().Execute({
                agent: params.Agent, lastUserMessage: params.Question, recentMessages, payload: params.Payload,
                primaryScopeEntityId: params.PrimaryScopeEntityID, primaryScopeRecordId: params.PrimaryScopeRecordID,
                secondaryScopes: params.SecondaryScopes, contextUser: params.ContextUser,
                activeSkillIDs: params.ActiveSkillIDs, audienceReaders: audienceReaders ? [...audienceReaders] : undefined, provider: params.Provider,
            });
        } catch (err: unknown) {
            LogWarning(`CanonContextResolver: pre-execution RAG failed non-fatally: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }

    private resolveScopedPromptParts(params: CanonContextResolverParams, provider?: IMetadataProvider): MJScopedPromptPartEntity[] {
        if (!params.Agent || params.IncludeScopedPromptParts === false) return [];
        try {
            const effectiveProvider = provider ?? params.Provider;
            const isSecondary = Boolean(effectiveProvider && !IsEngineBoundToProvider(AIEngine.Instance, effectiveProvider));
            const engine = GetProviderScopedAIEngine(effectiveProvider, params.ContextUser);
            const prompts = isSecondary
                ? ResolveProviderScopedEffectiveAgentPrompts(params.Agent.ID, engine, 'Active')
                : typeof AIEngine.Instance.GetEffectiveAgentPrompts === 'function'
                  ? AIEngine.Instance.GetEffectiveAgentPrompts(params.Agent.ID, 'Active')
                  : (AIEngine.Instance.AgentPrompts ?? []).filter((ap) => UUIDsEqual(ap.AgentID, params.Agent!.ID) && ap.Status === 'Active');
            if (prompts.length === 0) return [];
            const resolver = MJGlobal.Instance.ClassFactory.CreateInstance<PromptComponentResolver>(PromptComponentResolver) ?? new PromptComponentResolver();
            const scope = { primaryScopeEntityId: params.PrimaryScopeEntityID, primaryScopeRecordId: params.PrimaryScopeRecordID, secondaryScopes: params.SecondaryScopes };
            return resolver.Resolve(prompts[0].PromptID, scope, isSecondary ? (engine.ScopedPromptParts ?? []) : undefined);
        } catch (err: unknown) {
            LogWarning(`CanonContextResolver: scoped prompt parts resolution failed: ${err instanceof Error ? err.message : String(err)}`);
            return [];
        }
    }

    private hasActiveEntityMetadataProvider(usableGraphIds: UUIDSet, provider?: IMetadataProvider): boolean {
        return (GraphEngine.Instance.GetGraphMetadataForProvider(provider).EdgeProviders ?? []).some(
            (ep) => ep.IsActive && usableGraphIds.Has(ep.GraphID) && (ep.DriverClass ?? '').trim().toLowerCase() === ENTITY_METADATA_PROVIDER_CLASS_LOWER,
        );
    }

    private async hydrateVisibleStructuralNodes(input: {
        readonly nodes: readonly GraphNodeView[];
        readonly contextUser: UserInfo;
        readonly audienceReaders: readonly UserInfo[] | undefined;
        readonly includeProposed: boolean;
        readonly effectiveAsOf: Date | string;
        readonly provider: IMetadataProvider;
    }): Promise<CanonStructuralNodeItem[]> {
        const candidates = input.nodes.filter((n) => n.EntityName.trim().toLowerCase() !== GRAPH_CONCEPTS_ENTITY_LOWER && !n.IsRedacted);
        if (candidates.length === 0 || !input.provider) return [];
        const refs: GraphNodeRef[] = candidates.map((n) => ({
            EntityName: n.EntityName,
            EntityID: n.EntityID ?? input.provider.EntityByName(n.EntityName)?.ID,
            RecordID: n.RecordID,
        }));
        const visible = await GraphEngine.Instance.FilterNodesForUser(refs, input.contextUser, input.audienceReaders, {
            IncludeProposed: input.includeProposed, Provider: input.provider, AsOfDate: input.effectiveAsOf,
        });
        const principals = [input.contextUser, ...(input.audienceReaders ?? [])];
        const entitiesEntity = input.provider.EntityByName(ENTITIES_ENTITY);
        const canReadEntityName = entitiesEntity ? IsFieldReadableByAll(entitiesEntity, 'Name', principals) : false;
        const canReadEntityDesc = entitiesEntity ? IsFieldReadableByAll(entitiesEntity, 'Description', principals) : false;
        const canReadBaseTable = entitiesEntity ? IsFieldReadableByAll(entitiesEntity, 'BaseTable', principals) : false;
        const canReadBaseView = entitiesEntity ? IsFieldReadableByAll(entitiesEntity, 'BaseView', principals) : false;
        const entitiesById = IndexByUUID(input.provider.Entities ?? []);
        const items: CanonStructuralNodeItem[] = [];
        for (const node of candidates) {
            const resolvedEntityId = node.EntityID ?? input.provider.EntityByName(node.EntityName)?.ID ?? '';
            const view =
                visible.get(node.Key) ??
                (resolvedEntityId ? visible.get(FormatGraphNodeKey(resolvedEntityId, node.RecordID)) : undefined) ??
                visible.get(FormatGraphNodeKey(node.EntityName, node.RecordID));
            if (!view || view.IsRedacted || view.EntityName.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY_LOWER) continue;
            const entityId = view.EntityID ?? resolvedEntityId;
            let baseTable: string | null | undefined;
            let baseView: string | null | undefined;
            let description: string | null = view.Description ?? null;
            if (view.EntityName.trim().toLowerCase() === ENTITIES_ENTITY_LOWER) {
                // Finding 560: check every rendered MJ: Entities field (Name, Description, BaseTable, BaseView)
                // and drop the node fail-closed whenever the target entity cannot be resolved or is unreadable.
                const target = input.provider.EntityByID?.(view.RecordID) ?? entitiesById.Get(view.RecordID);
                if (!entitiesEntity || !canReadEntityName || !target || !principals.every((p) => CanUserReadEntity(target, p))) {
                    continue;
                }
                description = canReadEntityDesc ? (view.Description ?? target.Description ?? null) : null;
                baseTable = canReadBaseTable ? (target.BaseTable ?? null) : null;
                baseView = canReadBaseView ? (target.BaseView ?? null) : null;
            } else {
                const nodeEntity = (entityId ? (input.provider.EntityByID?.(entityId) ?? entitiesById.Get(entityId)) : undefined) ?? input.provider.EntityByName(view.EntityName);
                if (!nodeEntity) continue;
                const nameField = nodeEntity.NameField?.Name;
                if (nameField && !IsFieldReadableByAll(nodeEntity, nameField, principals)) continue;
                if (description && nodeEntity.Fields?.some((f) => f.Name.toLowerCase() === 'description') && !IsFieldReadableByAll(nodeEntity, 'Description', principals)) {
                    description = null;
                }
            }
            items.push({
                Key: view.Key, EntityID: entityId, EntityName: view.EntityName, RecordID: view.RecordID,
                Label: view.Label, Description: description,
                CitationToken: FormatStructuralNodeCitationToken(view.EntityName, view.RecordID, view.Label),
                ...(baseTable !== undefined ? { BaseTable: baseTable } : {}),
                ...(baseView !== undefined ? { BaseView: baseView } : {}),
                ...(view.CanonState ? { CanonState: view.CanonState } : {}),
                ...(view.StaleWarning ? { StaleWarning: view.StaleWarning } : {}),
                ...(typeof view.PathWeight === 'number' ? { PathWeight: view.PathWeight } : {}),
            });
        }
        return items;
    }
}
