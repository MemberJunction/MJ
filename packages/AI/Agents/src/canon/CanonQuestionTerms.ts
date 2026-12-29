/**
 * @fileoverview Deterministic domain-term extraction and graph-scope/synonym parsing helpers
 * for {@link CanonContextResolver} (Canon Wave 4, Slice 4.3 / D44 / D63).
 *
 * Pure and side-effect-free.
 *
 * @module @memberjunction/ai-agents
 */

import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    CanUserReadEntity,
    GraphEngine,
    IsFieldReadableByAll,
    type GraphNodeRef,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet } from '@memberjunction/global';

/** Maximum question length processed for term extraction (Finding 516: bounds regex work). */
const MAX_QUESTION_LENGTH = 2_000;

const QUESTION_PREFIX_PATTERNS: readonly RegExp[] = [
    /^(?:please\s+)?(?:can|could|would)\s+you\s+(?:tell\s+me\s+about|explain|define|describe|compare|clarify|summarize|list)\s+/i,
    /^(?:what\s+(?:is|are|does|do)\s+(?:the\s+(?:definition|meaning|policy|rule|formula)\s+(?:of|for)\s+)?)/i,
    /^(?:how\s+(?:is|are|do|does)\s+(?:we\s+)?(?:calculate|compute|measure|define|handle|apply|use|determine)\s+)/i,
    /^(?:explain|define|describe|compare|summarize|tell\s+me\s+about|what\s+about)\s+/i,
];

const TRAILING_NOISE_PATTERNS: readonly RegExp[] = [
    /\s+(?:work|works|mean|means|calculated|computed|defined|measured|apply|applies|differ|differs)$/i,
    /\s+(?:in\s+(?:our|this|the)\s+(?:org|organization|company|system|canon|graph))$/i,
];

const STOP_TERMS = new Set([
    'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'they', 'them',
    'we', 'our', 'us', 'you', 'your', 'i', 'me', 'my', 'what', 'which', 'who', 'whom',
    'how', 'why', 'when', 'where', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'do', 'does', 'did', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'from',
    'about', 'between', 'into', 'please', 'thanks', 'thank',
]);

/**
 * Deterministically extracts candidate domain terms from a natural-language question for
 * D44 per-term answerability resolution.
 *
 * Handles:
 * - Quoted phrases (`"Active Member" and "Frobnitz Quotient"`)
 * - Conjunction-separated terms (`What is Active Member and Frobnitz Quotient?`)
 * - Single-clause questions / paraphrases (`How do we measure yearly subscription earnings?`)
 */
export function ExtractQuestionTerms(question: string): string[] {
    const trimmed = question.slice(0, MAX_QUESTION_LENGTH).trim();
    if (!trimmed) {
        return [];
    }

    // Finding 497 (CodeQL polynomial ReDoS): trim trailing '?', '!', '.' in strict O(n) without regex backtracking.
    let end = trimmed.length;
    while (end > 0) {
        const ch = trimmed.charCodeAt(end - 1);
        if (ch === 63 /* ? */ || ch === 33 /* ! */ || ch === 46 /* . */) {
            end--;
        } else {
            break;
        }
    }
    const cleaned = trimmed.slice(0, end).trim();
    if (!cleaned) {
        return [];
    }

    let body = cleaned;
    for (const pattern of QUESTION_PREFIX_PATTERNS) {
        body = body.replace(pattern, '').trim();
    }
    for (const pattern of TRAILING_NOISE_PATTERNS) {
        body = body.replace(pattern, '').trim();
    }
    if (!body) {
        body = cleaned;
    }

    const rawParts: string[] = [];
    const quotedRegex = /"([^"]+)"|'([^']+)'/g;
    let remaining = body;
    let quoteMatch: RegExpExecArray | null;
    while ((quoteMatch = quotedRegex.exec(body)) !== null) {
        const inner = (quoteMatch[1] ?? quoteMatch[2] ?? '').trim();
        if (inner.length > 0) {
            rawParts.push(inner);
        }
    }
    if (rawParts.length > 0) {
        remaining = body.replace(quotedRegex, ',');
    }

    const splitParts = remaining
        .split(/\s*(?:,|;|\bvs\.?\b|\bversus\b|\band\b|\bor\b)\s*/i)
        .map((p) => p.replace(/^(?:the|a|an)\s+/i, '').trim())
        .filter((p) => p.length > 0);

    const candidates = rawParts.length > 0 ? [...rawParts, ...splitParts] : splitParts;
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const part of candidates) {
        const normalized = part.replace(/\s+/g, ' ').trim();
        const lower = normalized.toLowerCase();
        if (!normalized || STOP_TERMS.has(lower) || seen.has(lower)) {
            continue;
        }
        seen.add(lower);
        deduped.push(normalized);
    }

    return deduped.length > 0 ? deduped : [cleaned];
}

/** Resolves explicit graph scope list from optional `GraphName` and `GraphNames`. */
export function ResolveCanonGraphScope(
    graphName: string | undefined,
    graphNames: readonly string[] | undefined,
): { Explicit: boolean; Names: string[] } {
    const names: string[] = [];
    const seen = new Set<string>();
    const add = (raw: string | undefined): void => {
        const trimmed = raw?.trim();
        if (!trimmed) return;
        const key = trimmed.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            names.push(trimmed);
        }
    };
    const explicit = graphName !== undefined || graphNames !== undefined;
    add(graphName);
    for (const g of graphNames ?? []) {
        add(g);
    }
    return { Explicit: explicit, Names: names };
}

/** Parses concept `Synonyms` (JSON array or comma/semicolon/newline-delimited text). */
export function ParseConceptSynonyms(raw: string | null | undefined): string[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed
                    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                    .map((v) => v.trim());
            }
        } catch {
            // Fall through to comma-separated parsing
        }
    }
    return trimmed
        .split(/[,;\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

/**
 * Filters active graphs to those the run user holds `Use` permission on (`CanUserUseGraph`,
 * A36 / Finding 489) so Read-only users do not get Canon concepts injected into agent runs.
 */
export async function FilterUsableCanonGraphs(
    graphs: readonly MJGraphEntity[],
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<MJGraphEntity[]> {
    if (graphs.length === 0) {
        return [];
    }
    const checks = await Promise.all(
        graphs.map(async (graph) => ({
            graph,
            canUse: await GraphEngine.Instance.CanUserUseGraph(contextUser, graph.ID, provider),
        })),
    );
    return checks.filter((entry) => entry.canUse).map((entry) => entry.graph);
}

/** Builds a `UUIDMap` from `AuthorityTierID` to evidentiary `Rank` (higher number = higher authority). */
export function BuildAuthorityRankMap(provider?: IMetadataProvider): UUIDMap<number> {
    const map = new UUIDMap<number>();
    const tiers =
        provider && typeof GraphEngine.Instance.GetGraphMetadataForProvider === 'function'
            ? GraphEngine.Instance.GetGraphMetadataForProvider(provider).AuthorityTiers
            : GraphEngine.Instance.AuthorityTiers;
    for (const tier of tiers) {
        if (tier.ID) {
            const rank = typeof tier.Rank === 'number' && Number.isFinite(tier.Rank) ? tier.Rank : 0;
            map.Set(tier.ID, rank);
        }
    }
    return map;
}

const ENTITIES_ENTITY = 'MJ: Entities';
const MJ_PREFIX_LOWER = 'mj: ';
const MIN_ENTITY_MATCH_LENGTH = 3; // Avoid matching 1-2 character abbreviations inside unrelated prose

function isWordChar(ch: string | undefined): boolean {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function findWholePhraseSpans(haystackLower: string, needleLower: string): Array<{ start: number; end: number }> {
    const spans: Array<{ start: number; end: number }> = [];
    let from = 0;
    while (from <= haystackLower.length - needleLower.length) {
        const idx = haystackLower.indexOf(needleLower, from);
        if (idx === -1) break;
        const end = idx + needleLower.length;
        if (!isWordChar(haystackLower[idx - 1]) && !isWordChar(haystackLower[end])) spans.push({ start: idx, end });
        from = idx + 1;
    }
    return spans;
}

/**
 * Matches visible `MJ: Entities` explicitly named in `question` for metadata-projected graphs
 * (`EntityMetadataEdgeProvider`, Finding 546). Requires whole-phrase boundaries, unambiguous
 * stripped names (multi-word or quoted), and `CanUserReadEntity` for caller and every audience reader.
 * Expects `maxQuestionLength` to be pre-clamped once by {@link ResolveCanonContextConfig}.
 */
export function MatchVisibleEntitySeedsFromQuestion(
    question: string,
    provider: IMetadataProvider | null | undefined,
    principals: readonly UserInfo[],
    maxQuestionLength: number,
): { readonly Seeds: GraphNodeRef[]; readonly Truncated: boolean } {
    if (!provider) return { Seeds: [], Truncated: false };
    const truncated = question.length > maxQuestionLength;
    const qLower = question.slice(0, maxQuestionLength).toLowerCase();
    const entities = provider.Entities ?? [];
    if (qLower.trim().length < MIN_ENTITY_MATCH_LENGTH || entities.length === 0) return { Seeds: [], Truncated: truncated };
    const entitiesEntity = provider.EntityByName(ENTITIES_ENTITY);
    if (entitiesEntity && !IsFieldReadableByAll(entitiesEntity, 'Name', principals)) return { Seeds: [], Truncated: truncated };

    const strippedCounts = new Map<string, number>();
    for (const e of entities) {
        const n = e.Name?.trim().toLowerCase() ?? '';
        if (!n) continue;
        strippedCounts.set(n, (strippedCounts.get(n) ?? 0) + 1);
        if (n.startsWith(MJ_PREFIX_LOWER)) {
            const s = n.slice(MJ_PREFIX_LOWER.length).trim();
            if (s) strippedCounts.set(s, (strippedCounts.get(s) ?? 0) + 1);
        }
    }

    const candidates: Array<{ start: number; end: number; entity: EntityInfo }> = [];
    for (const entity of entities) {
        const nameLower = entity.Name?.trim().toLowerCase() ?? '';
        if (nameLower.length < MIN_ENTITY_MATCH_LENGTH) continue;
        if (!principals.every((p) => CanUserReadEntity(entity, p))) continue;
        for (const span of findWholePhraseSpans(qLower, nameLower)) {
            candidates.push({ start: span.start, end: span.end, entity });
        }
        if (nameLower.startsWith(MJ_PREFIX_LOWER)) {
            const stripped = nameLower.slice(MJ_PREFIX_LOWER.length).trim();
            if (stripped.length >= MIN_ENTITY_MATCH_LENGTH && strippedCounts.get(stripped) === 1) {
                const isMultiWord = stripped.includes(' ');
                for (const span of findWholePhraseSpans(qLower, stripped)) {
                    const prev = qLower[span.start - 1];
                    const next = qLower[span.end];
                    const isQuoted = (prev === '\'' && next === '\'') || (prev === '"' && next === '"');
                    if (isMultiWord || isQuoted) candidates.push({ start: span.start, end: span.end, entity });
                }
            }
        }
    }
    candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start || a.entity.Name.localeCompare(b.entity.Name));
    const acceptedSpans: Array<{ start: number; end: number }> = [];
    const seenEntityIds = new UUIDSet();
    const refs: GraphNodeRef[] = [];
    for (const cand of candidates) {
        if (acceptedSpans.some((s) => cand.start < s.end && cand.end > s.start)) continue;
        acceptedSpans.push({ start: cand.start, end: cand.end });
        if (seenEntityIds.Has(cand.entity.ID)) continue;
        seenEntityIds.Add(cand.entity.ID);
        refs.push({ EntityName: ENTITIES_ENTITY, EntityID: entitiesEntity?.ID, RecordID: cand.entity.ID });
    }
    return { Seeds: refs, Truncated: truncated };
}
