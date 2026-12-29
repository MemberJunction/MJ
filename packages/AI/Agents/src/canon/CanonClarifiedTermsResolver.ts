/**
 * @fileoverview Per-turn verification and resolution helpers for conversation-scoped
 * {@link CanonClarifiedTermsMap} inside {@link CanonContextResolver}.
 *
 * Security invariants:
 * - Every clarified `ConceptID` is verified per turn against `usableGraphIds` (Decision A36 `Use`),
 *   optional `entry.GraphID`, `GraphEngine.Instance.FilterNodesForUser` (`ContextUser` +
 *   `AudienceReaders`, `IncludeProposed`, `AsOfDate`), and FLS (`Name`).
 * - Nonexistent or unauthorized-graph UUIDs fail silently without emitting `Withheld` telemetry
 *   (preventing cross-graph / FK existence oracles via `ContextItemIDs`).
 * - Concepts inside `usableGraphIds` that fail `FilterNodesForUser` or FLS record server-internal
 *   `'Withheld'` telemetry without leaking `ConceptName` or `PolicyHint`.
 * - `AppliedClarifiedTerms[i].ConceptName` always comes from the live FLS-projected hydrated concept,
 *   and `AppliedClarifiedTerms[i].Term` and `PolicyHint` are sanitized and length-bounded.
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    FindClarifiedTermsInText,
    FormatGraphNodeKey,
    GraphEngine,
    IsConceptEffectiveAsOf,
    IsFieldReadableByAll,
    IsGraphConceptStatusVisible,
    IsValidClarifiedTermEntry,
    LookupClarifiedTerm,
    NormalizeClarifiedTermKey,
    SanitizeClarifiedPolicyHint,
    SanitizeClarifiedTerm,
    type CanonClarifiedTermEntry,
    type CanonClarifiedTermsMap,
    type ConceptMatch,
    type ConceptResolution,
    type GraphNodeRef,
    type GraphNodeView,
    type MJGraphConceptEntity,
    type MJGraphEntity,
    type SemanticWithheldConceptHit,
} from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { FormatConceptCitationToken } from './CanonContextFormatting';
import type {
    CanonAmbiguousTerm,
    CanonAppliedClarifiedTerm,
    CanonConceptOriginRoute,
    CanonResolvedConceptItem,
    CanonResolvedTerm,
    CanonWithheldConceptTrace,
} from './canon-context-resolver.types';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
/** Score assigned to user-clarified concepts (highest confidence; breaks ties over semantic/subgraph hits). */
export const CLARIFIED_CONCEPT_SCORE = 1.0;
/** Coverage score assigned when a multi-word clause returned semantic `NoMatch` but contained an embedded clarified term. */
const PARTIAL_CLAUSE_CLARIFIED_COVERAGE_SCORE = 0.5;

/** A clarified term entry that passed all per-turn visibility, graph-scope, status, effective-date, and FLS checks. */
export interface VerifiedClarifiedConcept {
    readonly Entry: CanonClarifiedTermEntry;
    readonly Concept: MJGraphConceptEntity;
    readonly Graph: MJGraphEntity;
    readonly View: GraphNodeView;
    readonly ConceptEntityID: string;
}

/** Pre-verified per-turn plan produced once per {@link CanonContextResolver.Resolve} call. */
export interface ClarifiedTermsPlan {
    /** Exact term index -> verified clarified concept (Phase A short-circuit). */
    readonly ExactByTermIndex: ReadonlyMap<number, VerifiedClarifiedConcept>;
    /** Clause term index -> verified clarified concepts found at word boundaries inside that clause (Phase B). */
    readonly ClauseMatchesByTermIndex: ReadonlyMap<number, readonly VerifiedClarifiedConcept[]>;
    /** Verified clarified concepts matched across the full `Question` (e.g. conjunction-containing terms split by `ExtractQuestionTerms`). */
    readonly QuestionMatchedExtra: readonly VerifiedClarifiedConcept[];
    /** Additional verified clarified concepts active only via opt-in `StickyClarifiedTerms`. */
    readonly StickyExtra: readonly VerifiedClarifiedConcept[];
    /** All verified clarified concepts keyed by `ConceptID` for ambiguity settling. */
    readonly AllVerifiedByConceptId: UUIDMap<VerifiedClarifiedConcept>;
    /** Server-internal `'Withheld'` traces for in-scope concepts denied by `FilterNodesForUser` or FLS. */
    readonly WithheldTraces: readonly CanonWithheldConceptTrace[];
}

export interface PrepareClarifiedTermsPlanInput {
    readonly ClarifiedTerms: CanonClarifiedTermsMap | undefined;
    readonly StickyClarifiedTerms: boolean;
    readonly Terms: readonly string[];
    readonly Question: string | undefined;
    readonly HasExplicitTerms: boolean;
    readonly UsableGraphIds: UUIDSet;
    readonly UsableGraphsById: UUIDMap<MJGraphEntity>;
    readonly IncludeProposed: boolean;
    readonly EffectiveAsOf: Date | string;
    readonly ContextUser: UserInfo;
    readonly AudienceReaders: readonly UserInfo[] | undefined;
    readonly Provider: IMetadataProvider;
}

/** Input to {@link ResolveSemanticTermsWithClarifications}. */
export type ResolveSemanticTermsWithClarificationsInput = PrepareClarifiedTermsPlanInput;

/** Combined output of Phase A exact clarifications, semantic lookup, and Phase B clause/sticky clarifications. */
export interface SemanticClarifiedResolutionResult {
    readonly Seeds: GraphNodeRef[];
    readonly ConceptEntries: Array<{ readonly ConceptID: string; readonly Score: number; readonly OriginRoute: CanonConceptOriginRoute }>;
    readonly WithheldHits: Array<{ readonly Hit: SemanticWithheldConceptHit; readonly TermKey: string }>;
    readonly ClarifiedWithheldTraces: readonly CanonWithheldConceptTrace[];
    readonly AppliedClarifiedEntries: UUIDMap<CanonClarifiedTermEntry>;
    readonly ResolvedTerms: CanonResolvedTerm[];
    readonly AmbiguousTerms: CanonAmbiguousTerm[];
    readonly UnknownTerms: string[];
    readonly TermResolutions: ConceptResolution[];
    readonly UnavailableReason?: string;
}

function emptyPlan(): ClarifiedTermsPlan {
    return {
        ExactByTermIndex: new Map(),
        ClauseMatchesByTermIndex: new Map(),
        QuestionMatchedExtra: [],
        StickyExtra: [],
        AllVerifiedByConceptId: new UUIDMap(),
        WithheldTraces: [],
    };
}

function collectCandidateEntries(input: PrepareClarifiedTermsPlanInput): {
    readonly exactRaw: Map<number, CanonClarifiedTermEntry>;
    readonly clauseRaw: Map<number, readonly CanonClarifiedTermEntry[]>;
    readonly questionExtraRaw: CanonClarifiedTermEntry[];
    readonly stickyExtraRaw: CanonClarifiedTermEntry[];
    readonly allCandidates: CanonClarifiedTermEntry[];
} {
    const exactRaw = new Map<number, CanonClarifiedTermEntry>();
    const clauseRaw = new Map<number, readonly CanonClarifiedTermEntry[]>();
    const questionExtraRaw: CanonClarifiedTermEntry[] = [];
    const stickyExtraRaw: CanonClarifiedTermEntry[] = [];
    const seenEntries = new Set<CanonClarifiedTermEntry>();
    const allCandidates: CanonClarifiedTermEntry[] = [];
    const register = (entry: CanonClarifiedTermEntry): void => {
        if (!seenEntries.has(entry)) {
            seenEntries.add(entry);
            allCandidates.push(entry);
        }
    };

    for (let i = 0; i < input.Terms.length; i++) {
        const term = input.Terms[i];
        const exact = LookupClarifiedTerm(input.ClarifiedTerms, term);
        if (exact) {
            exactRaw.set(i, exact);
            register(exact);
            continue;
        }
        const inClause = FindClarifiedTermsInText(input.ClarifiedTerms, term);
        if (inClause.length > 0) {
            clauseRaw.set(i, inClause);
            for (const entry of inClause) register(entry);
        }
    }

    if (!input.HasExplicitTerms && input.Question?.trim()) {
        for (const entry of FindClarifiedTermsInText(input.ClarifiedTerms, input.Question)) {
            if (!seenEntries.has(entry)) {
                questionExtraRaw.push(entry);
                register(entry);
            }
        }
    }

    if (input.StickyClarifiedTerms && input.ClarifiedTerms && typeof input.ClarifiedTerms === 'object') {
        for (const entry of Object.values(input.ClarifiedTerms)) {
            if (IsValidClarifiedTermEntry(entry) && !seenEntries.has(entry)) {
                stickyExtraRaw.push(entry);
                register(entry);
            }
        }
    }

    return { exactRaw, clauseRaw, questionExtraRaw, stickyExtraRaw, allCandidates };
}

/**
 * Matches `ClarifiedTerms` against extracted `Terms`, `Question`, and optional `StickyClarifiedTerms`,
 * then batch-verifies every candidate `ConceptID` in ONE `FilterNodesForUser` call.
 */
export async function PrepareClarifiedTermsPlan(input: PrepareClarifiedTermsPlanInput): Promise<ClarifiedTermsPlan> {
    if (!input.ClarifiedTerms || typeof input.ClarifiedTerms !== 'object' || Object.keys(input.ClarifiedTerms).length === 0) {
        return emptyPlan();
    }
    const conceptEntity = input.Provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    if (!conceptEntity) {
        return emptyPlan();
    }

    const { exactRaw, clauseRaw, questionExtraRaw, stickyExtraRaw, allCandidates } = collectCandidateEntries(input);
    if (allCandidates.length === 0) {
        return emptyPlan();
    }

    const principals = [input.ContextUser, ...(input.AudienceReaders ?? [])];
    const canReadName = IsFieldReadableByAll(conceptEntity, 'Name', principals);
    const conceptById =
        typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
            ? GraphEngine.Instance.GetConceptsByIDForProvider(input.Provider)
            : GraphEngine.Instance.ConceptsByID;

    const filterRefs: GraphNodeRef[] = [];
    const seenFilterIds = new UUIDSet();
    for (const entry of allCandidates) {
        if (!IsValidClarifiedTermEntry(entry)) continue;
        const conceptId = entry.ConceptID.trim();
        if (seenFilterIds.Has(conceptId)) continue;
        const cached = conceptById.Get(conceptId);
        if (!cached || !input.UsableGraphIds.Has(cached.GraphID)) continue;
        if (typeof entry.GraphID === 'string' && entry.GraphID.trim() && !UUIDsEqual(cached.GraphID, entry.GraphID.trim())) continue;
        seenFilterIds.Add(conceptId);
        filterRefs.push({ EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptEntity.ID, RecordID: conceptId });
    }

    const visibleMap =
        canReadName && filterRefs.length > 0
            ? await GraphEngine.Instance.FilterNodesForUser(filterRefs, input.ContextUser, input.AudienceReaders, {
                  IncludeProposed: input.IncludeProposed,
                  Provider: input.Provider,
                  AsOfDate: input.EffectiveAsOf,
              })
            : new Map<string, GraphNodeView>();

    const verifiedByEntry = new Map<CanonClarifiedTermEntry, VerifiedClarifiedConcept>();
    const allVerifiedByConceptId = new UUIDMap<VerifiedClarifiedConcept>();
    const withheldTraces: CanonWithheldConceptTrace[] = [];
    const withheldIds = new UUIDSet();

    for (const entry of allCandidates) {
        if (!IsValidClarifiedTermEntry(entry)) continue;
        const conceptId = entry.ConceptID.trim();
        const cached = conceptById.Get(conceptId);
        // Never emit Withheld telemetry for nonexistent UUIDs, unauthorized graphs, or mismatched GraphIDs (prevents FK/existence oracle).
        if (!cached || !input.UsableGraphIds.Has(cached.GraphID)) continue;
        if (typeof entry.GraphID === 'string' && entry.GraphID.trim() && !UUIDsEqual(cached.GraphID, entry.GraphID.trim())) continue;
        if (
            !IsGraphConceptStatusVisible(cached.Status, input.IncludeProposed) ||
            !IsConceptEffectiveAsOf(cached.EffectiveFrom, cached.EffectiveTo, input.EffectiveAsOf)
        ) {
            continue;
        }
        const owningGraph = input.UsableGraphsById.Get(cached.GraphID);
        const view = visibleMap.get(FormatGraphNodeKey(conceptEntity.ID, conceptId));
        if (!owningGraph || !canReadName || !view || view.IsRedacted) {
            if (!withheldIds.Has(conceptId)) {
                withheldIds.Add(conceptId);
                withheldTraces.push({
                    ConceptID: conceptId,
                    GraphID: cached.GraphID,
                    Score: CLARIFIED_CONCEPT_SCORE,
                    VisibilityOutcome: view?.IsRedacted ? 'Redacted' : 'Hidden',
                    OriginRoute: 'Clarified',
                });
            }
            continue;
        }
        const verified: VerifiedClarifiedConcept = {
            Entry: entry,
            Concept: cached,
            Graph: owningGraph,
            View: view,
            ConceptEntityID: conceptEntity.ID,
        };
        verifiedByEntry.set(entry, verified);
        if (!allVerifiedByConceptId.Has(cached.ID)) {
            allVerifiedByConceptId.Set(cached.ID, verified);
        }
    }

    const exactByTermIndex = new Map<number, VerifiedClarifiedConcept>();
    for (const [idx, entry] of exactRaw.entries()) {
        const verified = verifiedByEntry.get(entry);
        if (verified) exactByTermIndex.set(idx, verified);
    }

    const clauseMatchesByTermIndex = new Map<number, readonly VerifiedClarifiedConcept[]>();
    for (const [idx, entries] of clauseRaw.entries()) {
        const verifiedList = entries
            .map((e) => verifiedByEntry.get(e))
            .filter((v): v is VerifiedClarifiedConcept => v !== undefined);
        if (verifiedList.length > 0) clauseMatchesByTermIndex.set(idx, verifiedList);
    }

    return {
        ExactByTermIndex: exactByTermIndex,
        ClauseMatchesByTermIndex: clauseMatchesByTermIndex,
        QuestionMatchedExtra: questionExtraRaw
            .map((e) => verifiedByEntry.get(e))
            .filter((v): v is VerifiedClarifiedConcept => v !== undefined),
        StickyExtra: stickyExtraRaw
            .map((e) => verifiedByEntry.get(e))
            .filter((v): v is VerifiedClarifiedConcept => v !== undefined),
        AllVerifiedByConceptId: allVerifiedByConceptId,
        WithheldTraces: withheldTraces,
    };
}

/** Builds a matched {@link ConceptResolution} and {@link CanonResolvedTerm} for a verified clarified concept. */
export function BuildClarifiedConceptResolution(
    term: string,
    verified: VerifiedClarifiedConcept,
    coverageScore: number = CLARIFIED_CONCEPT_SCORE,
): { readonly Resolution: ConceptResolution; readonly ResolvedTerm: CanonResolvedTerm } {
    const match: ConceptMatch = {
        Node: verified.View,
        Score: coverageScore,
        Kind: 'Exact',
        GraphName: verified.Graph.Name,
        GraphID: verified.Graph.ID,
        Status: verified.Concept.Status,
    };
    return {
        Resolution: {
            Status: 'Matched',
            Matches: [match],
            Candidates: [],
            CoverageScore: coverageScore,
        },
        ResolvedTerm: {
            Term: term,
            ConceptID: verified.Concept.ID,
            ConceptName: verified.View.Label,
            GraphID: verified.Graph.ID,
            GraphName: verified.Graph.Name,
            Status: verified.Concept.Status,
            Score: CLARIFIED_CONCEPT_SCORE,
            MatchKind: 'Exact',
            CitationToken: FormatConceptCitationToken(verified.Concept.ID, verified.View.Label),
        },
    };
}

/**
 * Checks whether an `Ambiguous` semantic result's visible candidates include a verified clarified
 * concept matched on this term/question (or any verified clarified concept when `sticky` is `true`).
 */
export function FindSettlingClarifiedCandidate(
    candidates: readonly ConceptMatch[],
    termVerified: readonly VerifiedClarifiedConcept[],
    plan: ClarifiedTermsPlan,
    sticky: boolean,
): VerifiedClarifiedConcept | undefined {
    const candidateIds = new UUIDSet(candidates.map((c) => c.Node.RecordID));
    for (const v of termVerified) {
        if (candidateIds.Has(v.Concept.ID)) return v;
    }
    for (const v of plan.QuestionMatchedExtra) {
        if (candidateIds.Has(v.Concept.ID)) return v;
    }
    if (sticky) {
        for (const v of plan.AllVerifiedByConceptId.Values()) {
            if (candidateIds.Has(v.Concept.ID)) return v;
        }
    }
    return undefined;
}

/** True when `normalizedCandidate` is an exact name/synonym or parenthetical disambiguation sibling of `surfaceKey` (never arbitrary compound concepts like `"Pipe Renewal Rules"`). */
function isDisambiguationSiblingText(normalizedCandidate: string, surfaceKey: string): boolean {
    return normalizedCandidate === surfaceKey || normalizedCandidate.startsWith(`${surfaceKey} (`);
}

/**
 * Parses `MJ: Graph Concepts.Synonyms`, which is canonically stored as a JSON array string
 * (matching `CanonGraphEngine.ts` `parseSynonyms`), falling back to delimiter-splitting for legacy values.
 */
function parseConceptSynonyms(raw: string | null | undefined): string[] {
    if (!raw) return [];
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed
                    .filter((item): item is string => typeof item === 'string')
                    .map((s) => NormalizeClarifiedTermKey(s))
                    .filter((s) => s.length > 0);
            }
        } catch {
            // Fall through to legacy delimiter split for malformed JSON strings
        }
    }
    return trimmed
        .split(/[,;\n]+/)
        .map((s) => NormalizeClarifiedTermKey(s))
        .filter((s) => s.length > 0);
}

/**
 * True when a semantic match represents a competing disambiguation sibling of a clarified surface term
 * (different `ConceptID`, and its label, name, or an individual synonym equals `surfaceKey` or begins
 * with `${surfaceKey} (`). Distinct compound concepts (e.g., `"Pipe Renewal Rules"`, `"Member Dues"`)
 * return `false` so they are never suppressed.
 */
function isCompetingMeaningForClarified(
    match: ConceptMatch,
    clarifiedList: readonly VerifiedClarifiedConcept[],
    clarifiedIds: UUIDSet,
    provider?: IMetadataProvider,
): boolean {
    if (clarifiedIds.Has(match.Node.RecordID)) {
        return false;
    }
    const conceptsById =
        typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
            ? GraphEngine.Instance.GetConceptsByIDForProvider(provider)
            : GraphEngine.Instance.ConceptsByID;
    const cached = conceptsById.Get(match.Node.RecordID);
    const labelNorm = NormalizeClarifiedTermKey(match.Node.Label);
    const nameNorm = cached ? NormalizeClarifiedTermKey(cached.Name) : '';
    const synonymList = parseConceptSynonyms(cached?.Synonyms);
    for (const v of clarifiedList) {
        const surfaceKey = NormalizeClarifiedTermKey(v.Entry.Term);
        if (!surfaceKey) continue;
        if (
            isDisambiguationSiblingText(labelNorm, surfaceKey) ||
            (nameNorm && isDisambiguationSiblingText(nameNorm, surfaceKey)) ||
            synonymList.some((syn) => isDisambiguationSiblingText(syn, surfaceKey))
        ) {
            return true;
        }
    }
    return false;
}

/** Extracts conjunction-split fragments (e.g., `"Research and Development"` -> `["research", "development"]`). */
function splitConjunctionParts(term: string): string[] {
    const norm = NormalizeClarifiedTermKey(term);
    if (!norm) return [];
    const tokens = norm.split(' ');
    const parts: string[] = [];
    let current: string[] = [];
    for (const tok of tokens) {
        if (tok === 'and' || tok === 'or' || tok === 'vs' || tok === 'vs.' || tok === 'versus') {
            if (current.length > 0) {
                parts.push(current.join(' '));
                current = [];
            }
        } else {
            current.push(tok);
        }
    }
    if (current.length > 0) parts.push(current.join(' '));
    return parts;
}

function isFragmentAbsorbedByPhrase(unknownTerm: string, phraseParts: readonly string[]): boolean {
    if (phraseParts.length < 2) return false;
    const normUnknown = NormalizeClarifiedTermKey(unknownTerm);
    if (!normUnknown) return false;
    const firstPart = phraseParts[0];
    const lastPart = phraseParts[phraseParts.length - 1];
    if (phraseParts.includes(normUnknown)) return true;
    if (normUnknown.endsWith(` ${firstPart}`) || normUnknown.startsWith(`${lastPart} `)) return true;
    return false;
}

function toResolvedTermFromMatch(
    term: string,
    match: ConceptMatch,
    usableGraphsById: UUIDMap<MJGraphEntity>,
    provider?: IMetadataProvider,
): CanonResolvedTerm {
    const conceptsById =
        typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
            ? GraphEngine.Instance.GetConceptsByIDForProvider(provider)
            : GraphEngine.Instance.ConceptsByID;
    const topConcept = conceptsById.Get(match.Node.RecordID);
    const owningGraph = match.GraphID
        ? usableGraphsById.Get(match.GraphID)
        : topConcept
          ? usableGraphsById.Get(topConcept.GraphID)
          : undefined;
    return {
        Term: term,
        ConceptID: match.Node.RecordID,
        ConceptName: match.Node.Label,
        GraphID: match.GraphID ?? owningGraph?.ID ?? '',
        GraphName: match.GraphName ?? owningGraph?.Name ?? '',
        Status: match.Status ?? topConcept?.Status,
        Score: match.Score,
        MatchKind: match.Kind,
        CitationToken: FormatConceptCitationToken(match.Node.RecordID, match.Node.Label),
    };
}

/**
 * Runs Phase A (exact clarified short-circuit), semantic lookup for non-short-circuited terms,
 * and Phase B (competing-meaning suppression, ambiguity settling, multi-word clause matching,
 * conjunction-split phrase reconciliation, and opt-in `StickyClarifiedTerms`).
 */
export async function ResolveSemanticTermsWithClarifications(
    input: ResolveSemanticTermsWithClarificationsInput,
): Promise<SemanticClarifiedResolutionResult> {
    const plan = await PrepareClarifiedTermsPlan(input);
    const seeds: GraphNodeRef[] = [];
    const conceptEntries: Array<{ readonly ConceptID: string; readonly Score: number; readonly OriginRoute: CanonConceptOriginRoute }> = [];
    const withheldHits: Array<{ readonly Hit: SemanticWithheldConceptHit; readonly TermKey: string }> = [];
    const appliedClarifiedEntries = new UUIDMap<CanonClarifiedTermEntry>();

    const addClarifiedConcept = (verified: VerifiedClarifiedConcept): void => {
        const existing = appliedClarifiedEntries.Get(verified.Concept.ID);
        if (!existing) {
            appliedClarifiedEntries.Set(verified.Concept.ID, verified.Entry);
        } else if (!SanitizeClarifiedPolicyHint(existing.PolicyHint) && SanitizeClarifiedPolicyHint(verified.Entry.PolicyHint)) {
            // Preserve a non-null PolicyHint when multiple clarified terms resolve to the same ConceptID.
            appliedClarifiedEntries.Set(verified.Concept.ID, verified.Entry);
        }
        conceptEntries.push({ ConceptID: verified.Concept.ID, Score: CLARIFIED_CONCEPT_SCORE, OriginRoute: 'Clarified' });
        seeds.push({ EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: verified.ConceptEntityID, RecordID: verified.Concept.ID });
    };

    const semanticTermIndices: number[] = [];
    for (let i = 0; i < input.Terms.length; i++) {
        if (!plan.ExactByTermIndex.has(i)) semanticTermIndices.push(i);
    }
    const usableGraphIdList = Array.from(input.UsableGraphsById.Values(), (g) => g.ID);
    const semanticResultsList = await Promise.all(
        semanticTermIndices.map((idx) => {
            const term = input.Terms[idx];
            const termKey = term.trim().toLowerCase();
            return CanonGraphEngine.Instance.ResolveConceptsSemantic(term, input.ContextUser, input.Provider, {
                GraphNames: usableGraphIdList,
                AudienceReaders: input.AudienceReaders ? [...input.AudienceReaders] : undefined,
                IncludeProposed: input.IncludeProposed,
                AsOfDate: input.EffectiveAsOf,
                OnWithheldHit: (hit) => withheldHits.push({ Hit: hit, TermKey: termKey }),
            });
        }),
    );
    const semanticByIndex = new Map<number, ConceptResolution>();
    for (let j = 0; j < semanticTermIndices.length; j++) {
        semanticByIndex.set(semanticTermIndices[j], semanticResultsList[j]);
    }

    const resolvedTerms: CanonResolvedTerm[] = [];
    const ambiguousTerms: CanonAmbiguousTerm[] = [];
    const unknownEntries: Array<{ readonly Term: string; readonly ResolutionIndex: number }> = [];
    const termResolutions: ConceptResolution[] = [];
    let unavailableReason: string | undefined;

    for (let i = 0; i < input.Terms.length; i++) {
        const term = input.Terms[i];
        const exactClarified = plan.ExactByTermIndex.get(i);
        if (exactClarified) {
            const built = BuildClarifiedConceptResolution(term, exactClarified);
            termResolutions.push(built.Resolution);
            resolvedTerms.push(built.ResolvedTerm);
            addClarifiedConcept(exactClarified);
            continue;
        }

        const res = semanticByIndex.get(i)!;
        const clauseClarified = plan.ClauseMatchesByTermIndex.get(i) ?? [];
        const clauseClarifiedById = new UUIDMap<VerifiedClarifiedConcept>();
        const clauseClarifiedIds = new UUIDSet();
        for (const v of clauseClarified) {
            clauseClarifiedById.Set(v.Concept.ID, v);
            clauseClarifiedIds.Add(v.Concept.ID);
        }
        if (res.UnavailableReason && !unavailableReason) unavailableReason = res.UnavailableReason;

        if (res.Status === 'Matched' && res.Matches.length > 0) {
            const filteredMatches =
                clauseClarified.length > 0
                    ? res.Matches.filter((m) => !isCompetingMeaningForClarified(m, clauseClarified, clauseClarifiedIds, input.Provider))
                    : res.Matches;
            const topWasCompeting =
                clauseClarified.length > 0 && isCompetingMeaningForClarified(res.Matches[0], clauseClarified, clauseClarifiedIds, input.Provider);

            if (filteredMatches.length === 0 && clauseClarified.length > 0) {
                for (let cIdx = 0; cIdx < clauseClarified.length; cIdx++) {
                    const verified = clauseClarified[cIdx];
                    const resolvedLabel = clauseClarified.length === 1 ? term : (SanitizeClarifiedTerm(verified.Entry.Term) ?? verified.View.Label);
                    const built = BuildClarifiedConceptResolution(resolvedLabel, verified);
                    if (cIdx === 0) termResolutions.push(built.Resolution);
                    resolvedTerms.push(built.ResolvedTerm);
                }
            } else {
                const top = filteredMatches[0];
                const topIsClarified = clauseClarifiedById.Get(top.Node.RecordID);
                if (topIsClarified) {
                    const built = BuildClarifiedConceptResolution(term, topIsClarified);
                    termResolutions.push(built.Resolution);
                    resolvedTerms.push(built.ResolvedTerm);
                } else {
                    termResolutions.push(res);
                    resolvedTerms.push(toResolvedTermFromMatch(term, top, input.UsableGraphsById, input.Provider));
                    if (topWasCompeting && clauseClarified.length > 0) {
                        for (const verified of clauseClarified) {
                            const resolvedLabel = SanitizeClarifiedTerm(verified.Entry.Term) ?? verified.View.Label;
                            resolvedTerms.push(BuildClarifiedConceptResolution(resolvedLabel, verified).ResolvedTerm);
                        }
                    }
                }
                for (const match of filteredMatches) {
                    conceptEntries.push({ ConceptID: match.Node.RecordID, Score: match.Score, OriginRoute: 'Semantic' });
                    seeds.push({ EntityName: match.Node.EntityName, EntityID: match.Node.EntityID, RecordID: match.Node.RecordID });
                }
            }
            for (const verified of clauseClarified) addClarifiedConcept(verified);
        } else if (res.Status === 'Ambiguous' && res.Candidates.length > 0) {
            const settled = FindSettlingClarifiedCandidate(res.Candidates, clauseClarified, plan, input.StickyClarifiedTerms);
            if (settled) {
                const built = BuildClarifiedConceptResolution(term, settled);
                termResolutions.push(built.Resolution);
                resolvedTerms.push(built.ResolvedTerm);
                addClarifiedConcept(settled);
            } else {
                const remainingCandidates =
                    clauseClarified.length > 0
                        ? res.Candidates.filter((c) => !isCompetingMeaningForClarified(c, clauseClarified, clauseClarifiedIds, input.Provider))
                        : res.Candidates;
                const competingDropped = remainingCandidates.length < res.Candidates.length;

                if (competingDropped && remainingCandidates.length <= 1 && clauseClarified.length > 0) {
                    const built = BuildClarifiedConceptResolution(term, clauseClarified[0]);
                    termResolutions.push(built.Resolution);
                    resolvedTerms.push(built.ResolvedTerm);
                    for (const rem of remainingCandidates) {
                        conceptEntries.push({ ConceptID: rem.Node.RecordID, Score: rem.Score, OriginRoute: 'Semantic' });
                        seeds.push({ EntityName: rem.Node.EntityName, EntityID: rem.Node.EntityID, RecordID: rem.Node.RecordID });
                    }
                } else {
                    termResolutions.push(res);
                    ambiguousTerms.push({
                        Term: term,
                        Candidates: remainingCandidates.map((cand) => ({
                            ConceptID: cand.Node.RecordID, ConceptName: cand.Node.Label,
                            GraphID: cand.GraphID ?? '', GraphName: cand.GraphName ?? '',
                            Status: cand.Status, Score: cand.Score,
                            CitationToken: FormatConceptCitationToken(cand.Node.RecordID, cand.Node.Label),
                        })),
                    });
                    for (const cand of remainingCandidates) {
                        conceptEntries.push({ ConceptID: cand.Node.RecordID, Score: cand.Score, OriginRoute: 'Semantic' });
                        seeds.push({ EntityName: cand.Node.EntityName, EntityID: cand.Node.EntityID, RecordID: cand.Node.RecordID });
                    }
                }
            }
            for (const verified of clauseClarified) {
                if (!settled || !UUIDsEqual(verified.Concept.ID, settled.Concept.ID)) addClarifiedConcept(verified);
            }
        } else if (clauseClarified.length > 0) {
            const isExactClause =
                clauseClarified.length === 1 &&
                NormalizeClarifiedTermKey(term) === NormalizeClarifiedTermKey(clauseClarified[0].Entry.Term);
            const clauseCoverage = isExactClause ? CLARIFIED_CONCEPT_SCORE : PARTIAL_CLAUSE_CLARIFIED_COVERAGE_SCORE;
            for (let cIdx = 0; cIdx < clauseClarified.length; cIdx++) {
                const verified = clauseClarified[cIdx];
                const resolvedLabel = SanitizeClarifiedTerm(verified.Entry.Term) ?? verified.View.Label;
                const built = BuildClarifiedConceptResolution(resolvedLabel, verified, clauseCoverage);
                // If semantic search itself failed closed (D64), preserve NoMatch in termResolutions rather than inflating coverage.
                if (cIdx === 0) termResolutions.push(res.UnavailableReason ? res : built.Resolution);
                resolvedTerms.push(built.ResolvedTerm);
                addClarifiedConcept(verified);
            }
        } else {
            // D44: term matched nothing visible (including hidden-only hits!) -> report as unknown.
            unknownEntries.push({ Term: term, ResolutionIndex: termResolutions.length });
            termResolutions.push(res);
        }
    }

    // Reconcile full-question clarified phrases (e.g., "Research and Development" split across "and" by ExtractQuestionTerms).
    const absorbedResolutionIndices = new Set<number>();
    for (const verified of plan.QuestionMatchedExtra) {
        addClarifiedConcept(verified);
        const parts = splitConjunctionParts(verified.Entry.Term);
        for (const unk of unknownEntries) {
            if (isFragmentAbsorbedByPhrase(unk.Term, parts)) {
                absorbedResolutionIndices.add(unk.ResolutionIndex);
            }
        }
        const built = BuildClarifiedConceptResolution(
            SanitizeClarifiedTerm(verified.Entry.Term) ?? verified.View.Label,
            verified,
        );
        resolvedTerms.push(built.ResolvedTerm);
        termResolutions.push(built.Resolution);
    }

    // Opt-in StickyClarifiedTerms inject concepts without mutating Answerability.UnknownTerms for the current turn.
    for (const verified of plan.StickyExtra) {
        addClarifiedConcept(verified);
    }

    const unknownTerms = unknownEntries
        .filter((u) => !absorbedResolutionIndices.has(u.ResolutionIndex))
        .map((u) => u.Term);
    const finalTermResolutions =
        absorbedResolutionIndices.size > 0
            ? termResolutions.filter((_, idx) => !absorbedResolutionIndices.has(idx))
            : termResolutions;

    return {
        Seeds: seeds, ConceptEntries: conceptEntries, WithheldHits: withheldHits,
        ClarifiedWithheldTraces: plan.WithheldTraces, AppliedClarifiedEntries: appliedClarifiedEntries,
        ResolvedTerms: resolvedTerms, AmbiguousTerms: ambiguousTerms, UnknownTerms: unknownTerms,
        TermResolutions: finalTermResolutions, UnavailableReason: unavailableReason,
    };
}

/**
 * Projects `AppliedClarifiedTerms` strictly from concepts that survived hydration, visibility,
 * holdout, and budget assembly. Always uses the live FLS-projected `ConceptName` and sanitized `Term`/`PolicyHint`.
 */
export function BuildAppliedClarifiedTerms(
    appliedEntriesByConceptId: UUIDMap<CanonClarifiedTermEntry>,
    assembledConcepts: readonly CanonResolvedConceptItem[],
): readonly CanonAppliedClarifiedTerm[] {
    if (appliedEntriesByConceptId.Size === 0 || assembledConcepts.length === 0) {
        return [];
    }
    const result: CanonAppliedClarifiedTerm[] = [];
    for (const concept of assembledConcepts) {
        const entry = appliedEntriesByConceptId.Get(concept.ConceptID);
        if (!entry) continue;
        result.push({
            Term: SanitizeClarifiedTerm(entry.Term) ?? concept.Name,
            ConceptID: concept.ConceptID,
            GraphID: concept.GraphID,
            ConceptName: concept.Name,
            PolicyHint: SanitizeClarifiedPolicyHint(entry.PolicyHint),
        });
    }
    return result;
}
