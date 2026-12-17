import {
    IndexByUUID,
    NormalizeUUID,
    SafeJSONParse,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    MJContentSourceEntity,
    MJGraphAuthorityTierEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';

/** Seeded global edge type connecting a Content Source or Content Item to an authoritative Graph Concept (D17). */
export const AUTHORITATIVE_FOR_EDGE_TYPE = 'AuthoritativeFor';
/** Seeded global edge type connecting a broader parent concept to a narrower child concept. */
export const BROADER_THAN_EDGE_TYPE = 'BroaderThan';

/** Matches GRAPH_MAX_DEPTH; bounds ParentID/BroaderThan ancestor inheritance hops to prevent unbounded hierarchy walks. */
export const MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH = 4;
/** Baseline evidentiary rank assigned when no matching AuthoritativeFor edge or default authority tier applies. */
const UNRANKED_AUTHORITY_RANK = 0;

/** Minimal snapshot of an `MJ: Graph Authority Tiers` row used by the pure authority resolver. */
export type AuthorityTierSnapshot = Pick<MJGraphAuthorityTierEntity, 'ID' | 'Name' | 'Rank' | 'Status'>;

/** Which endpoint entity anchored an `AuthoritativeFor` edge (`ContentItem` outranks `ContentSource` at the same hop). */
export type ConceptAuthorityEdgeSubject = 'ContentItem' | 'ContentSource';

/** Minimal snapshot of a visible `AuthoritativeFor` edge used by the pure authority resolver. */
export interface ConceptAuthorityEdgeSnapshot {
    readonly ID: string;
    readonly SubjectKind: ConceptAuthorityEdgeSubject;
    readonly SubjectRecordID: string;
    readonly TargetConceptID: string;
    readonly Status: MJGraphEdgeEntity['Status'];
    readonly AuthorityTierID: string | null;
}

/** Minimal snapshot of a visible `MJ: Graph Concepts` node used by the pure authority resolver. */
export interface ConceptAuthorityConceptSnapshot {
    readonly ID: string;
    readonly Name: string;
    readonly ParentID?: string | null;
    readonly AuthorityTierID?: string | null;
    /** Parent concept IDs reachable via visible `BroaderThan` edges (`parent -> this concept`). */
    readonly BroaderConceptIDs?: readonly string[];
}

/** Parsed subset of `MJ: Content Sources.Configuration` inspected for source-default authority tiers. */
export interface ContentSourceOverlayTargetTierConfig {
    readonly GraphID?: string;
    readonly AuthorityTierID?: string | null;
    readonly AuthorityTier?: string;
}

export interface ContentSourceOverlayTierConfig {
    readonly DefaultAuthorityTierID?: string | null;
    readonly DefaultAuthorityTier?: string;
    readonly AuthorityTierID?: string | null;
    readonly AuthorityTier?: string;
    readonly TargetGraphs?: readonly ContentSourceOverlayTargetTierConfig[];
}

export interface ContentSourceConfigEnvelope {
    readonly GraphOverlay?: ContentSourceOverlayTierConfig;
}

/** Candidate source or document whose authority is evaluated for one or more concepts. */
export interface ConceptAuthoritySourceInput {
    /** Optional `MJ: Content Sources` record ID. */
    readonly ContentSourceID?: string | null;
    /** Optional `MJ: Content Items` record ID (checked ahead of `ContentSourceID` at the same concept hop). */
    readonly ContentItemID?: string | null;
    /** Optional display label carried through to ranking results. */
    readonly Label?: string;
    /**
     * **Server-only input (Finding 246):** explicit source default `MJ: Graph Authority Tiers.ID`.
     * Bypasses per-principal RLS/FLS reads on `MJ: Content Sources`, so actions, GraphQL resolvers,
     * and client-facing callers MUST NEVER populate this from client-supplied values.
     * Overridden by any matching `AuthoritativeFor` edge with an active `AuthorityTierID` (even when lower, D17).
     */
    readonly DefaultAuthorityTierID?: string | null;
    /**
     * **Server-only input (Finding 246):** explicit source default `MJ: Graph Authority Tiers.Name`
     * (resolved against active tiers when `DefaultAuthorityTierID` is omitted).
     * Bypasses per-principal RLS/FLS reads on `MJ: Content Sources`, so actions, GraphQL resolvers,
     * and client-facing callers MUST NEVER populate this from client-supplied values.
     */
    readonly DefaultAuthorityTier?: string | null;
    /**
     * **Server-only input (Finding 246):** optional pre-loaded `MJ: Content Sources.Configuration`
     * JSON string or parsed envelope. Bypasses per-principal RLS/FLS reads on `MJ: Content Sources`,
     * so actions, GraphQL resolvers, and client-facing callers MUST NEVER populate this from
     * client-supplied values. When omitted in engine-backed calls, configurations are read as the
     * caller and every audience reader (respecting RLS & FLS).
     */
    readonly ContentSourceConfiguration?: MJContentSourceEntity['Configuration'] | ContentSourceConfigEnvelope;
}

/** Provenance explaining which precedence rule produced a {@link ResolvedConceptAuthority}. */
export type ConceptAuthorityResolutionSource =
    | 'ContentItemEdge'
    | 'ContentSourceEdge'
    | 'InheritedContentItemEdge'
    | 'InheritedContentSourceEdge'
    | 'SourceDefault'
    | 'GraphTypeDefault'
    | 'Unranked';

/** Resolved authority of one source/item for one concept, without cross-concept rank flattening (#6757). */
export interface ResolvedConceptAuthority {
    readonly ConceptID: string;
    readonly ConceptName: string | null;
    readonly ContentSourceID: string | null;
    readonly ContentItemID: string | null;
    readonly Label?: string;
    readonly AuthorityTierID: string | null;
    readonly AuthorityTier: string | null;
    /** Active `MJ: Graph Authority Tiers.Rank` (`0` when unranked). */
    readonly Rank: number;
    readonly ResolutionSource: ConceptAuthorityResolutionSource;
    /** Concept-hierarchy hops from target concept (`0` direct, `1..4` ancestor, `null` for defaults/unranked). */
    readonly ConceptHop: number | null;
    /** Concept ID where the winning `AuthoritativeFor` edge was anchored (`null` for defaults/unranked). */
    readonly MatchedConceptID: string | null;
    readonly MatchedConceptName: string | null;
    /** Winning `AuthoritativeFor` edge ID (`null` for defaults/unranked). */
    readonly MatchedEdgeID: string | null;
    /** Concept-qualified label (e.g., `"Board Policy (for Competition Scoring)"`), or `null` when unranked. */
    readonly QualificationLabel: string | null;
    /** `true` when the caller's `MaxAncestorDepth` exceeded `0..MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH` and was clamped (Finding 244). */
    readonly AncestorDepthClamped?: boolean;
    /** Effective ancestor depth applied after clamping (populated when `AncestorDepthClamped` is `true`). */
    readonly EffectiveMaxAncestorDepth?: number;
}

/** Per-concept ranked list of sources returned by {@link RankSourcesForConcepts} (never flattened across concepts). */
export interface ConceptSourceRanking {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly RankedSources: readonly ResolvedConceptAuthority[];
    /** `true` when the caller's `MaxAncestorDepth` exceeded `0..MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH` and was clamped (Finding 244). */
    readonly AncestorDepthClamped?: boolean;
    /** Effective ancestor depth applied after clamping (populated when `AncestorDepthClamped` is `true`). */
    readonly EffectiveMaxAncestorDepth?: number;
}

/** Inputs to {@link ResolveConceptAuthorityPure}. */
export interface PureConceptAuthorityInput {
    readonly ConceptID: string;
    readonly Source: ConceptAuthoritySourceInput;
    readonly Concepts: readonly ConceptAuthorityConceptSnapshot[];
    readonly Edges: readonly ConceptAuthorityEdgeSnapshot[];
    readonly AuthorityTiers: readonly AuthorityTierSnapshot[];
    readonly GraphID?: string | null;
    readonly GraphTypeDefaultAuthorityTierID?: string | null;
    readonly IncludeProposed?: boolean;
    readonly MaxAncestorDepth?: number;
}

/** Inputs to {@link RankSourcesForConceptsPure}. */
export interface PureRankSourcesForConceptsInput {
    readonly ConceptIDs: readonly string[];
    readonly Sources: readonly ConceptAuthoritySourceInput[];
    readonly Concepts: readonly ConceptAuthorityConceptSnapshot[];
    readonly Edges: readonly ConceptAuthorityEdgeSnapshot[];
    readonly AuthorityTiers: readonly AuthorityTierSnapshot[];
    readonly GraphID?: string | null;
    readonly GraphTypeDefaultAuthorityTierID?: string | null;
    readonly IncludeProposed?: boolean;
    readonly MaxAncestorDepth?: number;
}

interface ActiveTierLookup {
    readonly ById: UUIDMap<AuthorityTierSnapshot>;
    readonly ByName: Map<string, AuthorityTierSnapshot>;
}

interface MatchedEdgeCandidate {
    readonly Hop: number;
    readonly SubjectKind: ConceptAuthorityEdgeSubject;
    readonly EdgeID: string;
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly Tier: AuthorityTierSnapshot;
}

/** Clamp requested ancestor depth to `0..MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH` (default `4`). */
export function ClampAuthorityAncestorDepth(requested: number | undefined): number {
    const value =
        requested != null && Number.isFinite(requested)
            ? Math.floor(requested)
            : MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH;
    return Math.max(0, Math.min(MAX_CONCEPT_AUTHORITY_ANCESTOR_DEPTH, value));
}

/**
 * Format a concept-qualified authority label so multi-concept callers and prompts never flatten
 * authority across concepts (MJ #6757).
 */
export function FormatAuthorityQualificationLabel(
    tierName: string | null,
    conceptName: string | null,
    matchedConceptName: string | null,
    resolutionSource: ConceptAuthorityResolutionSource,
): string | null {
    if (!tierName) {
        return null;
    }
    const target = conceptName?.trim();
    const matched = matchedConceptName?.trim();
    if (resolutionSource === 'ContentItemEdge' || resolutionSource === 'ContentSourceEdge') {
        const labelTarget = target || matched;
        return labelTarget ? `${tierName} (for ${labelTarget})` : tierName;
    }
    if (resolutionSource === 'InheritedContentItemEdge' || resolutionSource === 'InheritedContentSourceEdge') {
        if (target && matched && target.toLowerCase() !== matched.toLowerCase()) {
            return `${tierName} (for ${target}, via ${matched})`;
        }
        const labelTarget = target || matched;
        return labelTarget ? `${tierName} (for ${labelTarget})` : tierName;
    }
    if (resolutionSource === 'SourceDefault' || resolutionSource === 'GraphTypeDefault') {
        return target ? `${tierName} (source default for ${target})` : `${tierName} (source default)`;
    }
    return null;
}

/**
 * Resolve a source's default active authority tier from `ContentSource.Configuration.GraphOverlay`:
 * 1. Matching `GraphOverlay.TargetGraphs` entry for `graphId` (`AuthorityTierID`, then `AuthorityTier`)
 * 2. Top-level `GraphOverlay.DefaultAuthorityTierID` / `DefaultAuthorityTier` (or `AuthorityTierID` / `AuthorityTier`)
 */
export function ResolveAuthorityTierFromSourceConfig(
    rawConfig: MJContentSourceEntity['Configuration'] | ContentSourceConfigEnvelope | undefined,
    graphId: string | null | undefined,
    tiers: readonly AuthorityTierSnapshot[],
): AuthorityTierSnapshot | null {
    return resolveTierFromSourceConfigLookup(rawConfig, graphId, buildActiveTierLookup(tiers));
}

/**
 * Deterministic comparator ordering higher-ranked sources first for one concept.
 * Ties on `Rank` prefer more specific edge provenance, then smaller hop distance, then stable IDs.
 */
export function CompareResolvedConceptAuthorities(a: ResolvedConceptAuthority, b: ResolvedConceptAuthority): number {
    if (b.Rank !== a.Rank) {
        return b.Rank - a.Rank;
    }
    const sourceOrderDiff = resolutionSourcePriority(a.ResolutionSource) - resolutionSourcePriority(b.ResolutionSource);
    if (sourceOrderDiff !== 0) {
        return sourceOrderDiff;
    }
    const hopA = a.ConceptHop ?? Number.MAX_SAFE_INTEGER;
    const hopB = b.ConceptHop ?? Number.MAX_SAFE_INTEGER;
    if (hopA !== hopB) {
        return hopA - hopB;
    }
    return (
        compareStrings(a.ContentItemID ? NormalizeUUID(a.ContentItemID) : '', b.ContentItemID ? NormalizeUUID(b.ContentItemID) : '') ||
        compareStrings(a.ContentSourceID ? NormalizeUUID(a.ContentSourceID) : '', b.ContentSourceID ? NormalizeUUID(b.ContentSourceID) : '') ||
        compareStrings(a.Label ?? '', b.Label ?? '')
    );
}

/**
 * Pure per-concept authority resolver (MJ #6757, Decision D17).
 *
 * Precedence for `(ConceptID, ContentItemID?, ContentSourceID?)`:
 * 1. `Approved` (or `Proposed` when `IncludeProposed: true`) `AuthoritativeFor` edge from `ContentItem` -> `ConceptID`.
 *    When `edge.AuthorityTierID` resolves to an active tier, **the edge tier wins over the source default**
 *    whether it is higher or lower (D17). When `edge.AuthorityTierID` is empty, inactive, or hidden from a reader,
 *    the edge ranks at the source's default tier while keeping its edge label (or is unranked if the source has no
 *    default). The concept's own `AuthorityTierID` is never used (Finding 242).
 * 2. `Approved` (or `Proposed`) `AuthoritativeFor` edge from `ContentSource` -> `ConceptID` (same D17 rule).
 * 3. Ancestor concept inheritance along `ParentID` / `BroaderConceptIDs` up to `MaxAncestorDepth` (<= 4):
 *    nearest hop wins; within the same hop, `ContentItem` beats `ContentSource`, then higher tier `Rank`.
 * 4. Source default tier (explicit `DefaultAuthorityTierID`/`DefaultAuthorityTier` -> `ContentSource.Configuration.GraphOverlay`
 *    -> `GraphTypeDefaultAuthorityTierID`).
 * 5. Unranked (`Rank = 0`).
 */
export function ResolveConceptAuthorityPure(input: PureConceptAuthorityInput): ResolvedConceptAuthority {
    const activeTiers = buildActiveTierLookup(input.AuthorityTiers);
    const conceptsById = IndexByUUID(input.Concepts);
    const targetConcept = conceptsById.Get(input.ConceptID);
    const maxDepth = ClampAuthorityAncestorDepth(input.MaxAncestorDepth);
    const depthClamped =
        input.MaxAncestorDepth != null &&
        Number.isFinite(input.MaxAncestorDepth) &&
        Math.floor(input.MaxAncestorDepth) !== maxDepth;
    const clampMeta = depthClamped
        ? { AncestorDepthClamped: true as const, EffectiveMaxAncestorDepth: maxDepth }
        : {};
    const includeProposed = input.IncludeProposed === true;

    const sourceDefault = resolveDefaultTier(
        input.Source,
        input.GraphID,
        input.GraphTypeDefaultAuthorityTierID,
        activeTiers,
    );

    if (!targetConcept) {
        return { ...BuildUnrankedConceptAuthority(input.ConceptID, null, input.Source), ...clampMeta };
    }

    const hopByConceptId = collectConceptAncestorHops(targetConcept.ID, conceptsById, maxDepth);
    const candidates: MatchedEdgeCandidate[] = [];

    for (const edge of input.Edges) {
        if (!isEdgeStatusAdmitted(edge.Status, includeProposed)) {
            continue;
        }
        const hop = hopByConceptId.Get(edge.TargetConceptID);
        if (hop === undefined || !edgeMatchesSource(edge, input.Source)) {
            continue;
        }
        const anchorConcept = conceptsById.Get(edge.TargetConceptID);
        if (!anchorConcept) {
            continue;
        }
        const effectiveTier = resolveTierForMatchedEdge(edge, sourceDefault.Tier, activeTiers);
        if (!effectiveTier) {
            continue;
        }
        candidates.push({
            Hop: hop,
            SubjectKind: edge.SubjectKind,
            EdgeID: edge.ID,
            ConceptID: anchorConcept.ID,
            ConceptName: anchorConcept.Name,
            Tier: effectiveTier,
        });
    }

    if (candidates.length > 0) {
        candidates.sort(compareEdgeCandidates);
        const winner = candidates[0];
        const resolutionSource = edgeResolutionSource(winner.Hop, winner.SubjectKind);
        return {
            ConceptID: targetConcept.ID,
            ConceptName: targetConcept.Name,
            ContentSourceID: input.Source.ContentSourceID ?? null,
            ContentItemID: input.Source.ContentItemID ?? null,
            ...(input.Source.Label !== undefined ? { Label: input.Source.Label } : {}),
            AuthorityTierID: winner.Tier.ID,
            AuthorityTier: winner.Tier.Name,
            Rank: winner.Tier.Rank,
            ResolutionSource: resolutionSource,
            ConceptHop: winner.Hop,
            MatchedConceptID: winner.ConceptID,
            MatchedConceptName: winner.ConceptName,
            MatchedEdgeID: winner.EdgeID,
            QualificationLabel: FormatAuthorityQualificationLabel(
                winner.Tier.Name,
                targetConcept.Name,
                winner.ConceptName,
                resolutionSource,
            ),
            ...clampMeta,
        };
    }

    if (sourceDefault.Tier) {
        return {
            ConceptID: targetConcept.ID,
            ConceptName: targetConcept.Name,
            ContentSourceID: input.Source.ContentSourceID ?? null,
            ContentItemID: input.Source.ContentItemID ?? null,
            ...(input.Source.Label !== undefined ? { Label: input.Source.Label } : {}),
            AuthorityTierID: sourceDefault.Tier.ID,
            AuthorityTier: sourceDefault.Tier.Name,
            Rank: sourceDefault.Tier.Rank,
            ResolutionSource: sourceDefault.Source,
            ConceptHop: null,
            MatchedConceptID: null,
            MatchedConceptName: null,
            MatchedEdgeID: null,
            QualificationLabel: FormatAuthorityQualificationLabel(
                sourceDefault.Tier.Name,
                targetConcept.Name,
                null,
                sourceDefault.Source,
            ),
            ...clampMeta,
        };
    }

    return { ...BuildUnrankedConceptAuthority(targetConcept.ID, targetConcept.Name, input.Source), ...clampMeta };
}

/**
 * Pure multi-concept source ranker (MJ #6757): returns an independent ranked list for each
 * concept in `ConceptIDs` (in caller order, deduplicated), never collapsing authority to a
 * query-wide `max(rank)` across concepts.
 */
export function RankSourcesForConceptsPure(input: PureRankSourcesForConceptsInput): ConceptSourceRanking[] {
    const conceptsById = IndexByUUID(input.Concepts);
    const seenConceptIds = new UUIDSet();
    const rankings: ConceptSourceRanking[] = [];
    const maxDepth = ClampAuthorityAncestorDepth(input.MaxAncestorDepth);
    const depthClamped =
        input.MaxAncestorDepth != null &&
        Number.isFinite(input.MaxAncestorDepth) &&
        Math.floor(input.MaxAncestorDepth) !== maxDepth;
    const clampMeta = depthClamped
        ? { AncestorDepthClamped: true as const, EffectiveMaxAncestorDepth: maxDepth }
        : {};

    for (const conceptId of input.ConceptIDs) {
        if (!conceptId || seenConceptIds.Has(conceptId)) {
            continue;
        }
        seenConceptIds.Add(conceptId);
        const concept = conceptsById.Get(conceptId);
        if (!concept) {
            continue;
        }
        const resolved = input.Sources.map((source) =>
            ResolveConceptAuthorityPure({
                ConceptID: concept.ID,
                Source: source,
                Concepts: input.Concepts,
                Edges: input.Edges,
                AuthorityTiers: input.AuthorityTiers,
                GraphID: input.GraphID,
                GraphTypeDefaultAuthorityTierID: input.GraphTypeDefaultAuthorityTierID,
                IncludeProposed: input.IncludeProposed,
                MaxAncestorDepth: input.MaxAncestorDepth,
            }),
        );
        resolved.sort(CompareResolvedConceptAuthorities);
        rankings.push({
            ConceptID: concept.ID,
            ConceptName: concept.Name,
            RankedSources: resolved,
            ...clampMeta,
        });
    }

    return rankings;
}

/** Construct an unranked (`Rank = 0`) authority result for a concept/source pair. */
export function BuildUnrankedConceptAuthority(
    conceptId: string,
    conceptName: string | null,
    source: ConceptAuthoritySourceInput,
): ResolvedConceptAuthority {
    return {
        ConceptID: conceptId,
        ConceptName: conceptName,
        ContentSourceID: source.ContentSourceID ?? null,
        ContentItemID: source.ContentItemID ?? null,
        ...(source.Label !== undefined ? { Label: source.Label } : {}),
        AuthorityTierID: null,
        AuthorityTier: null,
        Rank: UNRANKED_AUTHORITY_RANK,
        ResolutionSource: 'Unranked',
        ConceptHop: null,
        MatchedConceptID: null,
        MatchedConceptName: null,
        MatchedEdgeID: null,
        QualificationLabel: null,
    };
}

function buildActiveTierLookup(tiers: readonly AuthorityTierSnapshot[]): ActiveTierLookup {
    const active = tiers.filter((t) => t.Status === 'Active');
    const byName = new Map<string, AuthorityTierSnapshot>();
    for (const tier of active) {
        byName.set(tier.Name.trim().toLowerCase(), tier);
    }
    return { ById: IndexByUUID(active), ByName: byName };
}

function resolveTierByIdOrName(
    tierId: string | null | undefined,
    tierName: string | null | undefined,
    lookup: ActiveTierLookup,
): AuthorityTierSnapshot | null {
    if (tierId) {
        const byId = lookup.ById.Get(tierId);
        if (byId) {
            return byId;
        }
    }
    const trimmedName = tierName?.trim().toLowerCase();
    if (trimmedName) {
        const byName = lookup.ByName.get(trimmedName);
        if (byName) {
            return byName;
        }
    }
    return null;
}

function resolveTierFromSourceConfigLookup(
    rawConfig: MJContentSourceEntity['Configuration'] | ContentSourceConfigEnvelope | undefined,
    graphId: string | null | undefined,
    lookup: ActiveTierLookup,
): AuthorityTierSnapshot | null {
    const parsed = parseSourceConfigEnvelope(rawConfig);
    const overlay = parsed?.GraphOverlay;
    if (!overlay) {
        return null;
    }
    if (graphId && Array.isArray(overlay.TargetGraphs)) {
        const target = overlay.TargetGraphs.find((entry) => entry.GraphID && UUIDsEqual(entry.GraphID, graphId));
        if (target) {
            const targetTier = resolveTierByIdOrName(target.AuthorityTierID, target.AuthorityTier, lookup);
            if (targetTier) {
                return targetTier;
            }
        }
    }
    return (
        resolveTierByIdOrName(overlay.DefaultAuthorityTierID, overlay.DefaultAuthorityTier, lookup) ??
        resolveTierByIdOrName(overlay.AuthorityTierID, overlay.AuthorityTier, lookup)
    );
}

function parseSourceConfigEnvelope(
    rawConfig: MJContentSourceEntity['Configuration'] | ContentSourceConfigEnvelope | undefined,
): ContentSourceConfigEnvelope | null {
    if (rawConfig == null) {
        return null;
    }
    if (typeof rawConfig === 'string') {
        const trimmed = rawConfig.trim();
        if (trimmed.length === 0) {
            return null;
        }
        const parsed = SafeJSONParse<ContentSourceConfigEnvelope>(trimmed);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    }
    return typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : null;
}

function resolveDefaultTier(
    source: ConceptAuthoritySourceInput,
    graphId: string | null | undefined,
    graphTypeDefaultTierId: string | null | undefined,
    lookup: ActiveTierLookup,
): { Tier: AuthorityTierSnapshot | null; Source: 'SourceDefault' | 'GraphTypeDefault' | 'Unranked' } {
    const explicit = resolveTierByIdOrName(source.DefaultAuthorityTierID, source.DefaultAuthorityTier, lookup);
    if (explicit) {
        return { Tier: explicit, Source: 'SourceDefault' };
    }
    const fromConfig = resolveTierFromSourceConfigLookup(source.ContentSourceConfiguration, graphId, lookup);
    if (fromConfig) {
        return { Tier: fromConfig, Source: 'SourceDefault' };
    }
    const fromGraphType = resolveTierByIdOrName(graphTypeDefaultTierId, null, lookup);
    if (fromGraphType) {
        return { Tier: fromGraphType, Source: 'GraphTypeDefault' };
    }
    return { Tier: null, Source: 'Unranked' };
}

function collectConceptAncestorHops(
    startConceptId: string,
    conceptsById: UUIDMap<ConceptAuthorityConceptSnapshot>,
    maxDepth: number,
): UUIDMap<number> {
    const hops = new UUIDMap<number>();
    hops.Set(startConceptId, 0);
    let frontier: string[] = [startConceptId];

    for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
        const next: string[] = [];
        for (const currentId of frontier) {
            const concept = conceptsById.Get(currentId);
            if (!concept) {
                continue;
            }
            const parentIds: string[] = [];
            if (concept.ParentID) {
                parentIds.push(concept.ParentID);
            }
            if (concept.BroaderConceptIDs) {
                parentIds.push(...concept.BroaderConceptIDs);
            }
            for (const parentId of parentIds) {
                if (!hops.Has(parentId) && conceptsById.Has(parentId)) {
                    hops.Set(parentId, depth);
                    next.push(parentId);
                }
            }
        }
        frontier = next;
    }
    return hops;
}

function isEdgeStatusAdmitted(status: MJGraphEdgeEntity['Status'], includeProposed: boolean): boolean {
    return status === 'Approved' || (includeProposed && status === 'Proposed');
}

function edgeMatchesSource(edge: ConceptAuthorityEdgeSnapshot, source: ConceptAuthoritySourceInput): boolean {
    if (edge.SubjectKind === 'ContentItem') {
        return source.ContentItemID != null && UUIDsEqual(edge.SubjectRecordID, source.ContentItemID);
    }
    return source.ContentSourceID != null && UUIDsEqual(edge.SubjectRecordID, source.ContentSourceID);
}

/**
 * D17 tier resolution on a matched `AuthoritativeFor` edge (Finding 242):
 * 1. If `edge.AuthorityTierID` resolves to an active tier, **the edge tier wins** over source default (even when lower!).
 * 2. If `edge.AuthorityTierID` is empty, inactive, or hidden from the reader, fall back to the source default tier
 *    (keeping the edge qualification label), or `null` (unranked) when the source has no default.
 *    The concept's own `AuthorityTierID` is never used.
 */
function resolveTierForMatchedEdge(
    edge: ConceptAuthorityEdgeSnapshot,
    sourceDefaultTier: AuthorityTierSnapshot | null,
    lookup: ActiveTierLookup,
): AuthorityTierSnapshot | null {
    if (edge.AuthorityTierID) {
        const edgeTier = lookup.ById.Get(edge.AuthorityTierID);
        if (edgeTier) {
            return edgeTier;
        }
    }
    return sourceDefaultTier;
}

function compareEdgeCandidates(a: MatchedEdgeCandidate, b: MatchedEdgeCandidate): number {
    if (a.Hop !== b.Hop) {
        return a.Hop - b.Hop;
    }
    const subjA = a.SubjectKind === 'ContentItem' ? 0 : 1;
    const subjB = b.SubjectKind === 'ContentItem' ? 0 : 1;
    if (subjA !== subjB) {
        return subjA - subjB;
    }
    if (b.Tier.Rank !== a.Tier.Rank) {
        return b.Tier.Rank - a.Tier.Rank;
    }
    return (
        compareStrings(NormalizeUUID(a.ConceptID), NormalizeUUID(b.ConceptID)) ||
        compareStrings(NormalizeUUID(a.EdgeID), NormalizeUUID(b.EdgeID))
    );
}

function edgeResolutionSource(hop: number, subject: ConceptAuthorityEdgeSubject): ConceptAuthorityResolutionSource {
    if (hop === 0) {
        return subject === 'ContentItem' ? 'ContentItemEdge' : 'ContentSourceEdge';
    }
    return subject === 'ContentItem' ? 'InheritedContentItemEdge' : 'InheritedContentSourceEdge';
}

function resolutionSourcePriority(source: ConceptAuthorityResolutionSource): number {
    switch (source) {
        case 'ContentItemEdge':
            return 0;
        case 'ContentSourceEdge':
            return 1;
        case 'InheritedContentItemEdge':
            return 2;
        case 'InheritedContentSourceEdge':
            return 3;
        case 'SourceDefault':
            return 4;
        case 'GraphTypeDefault':
            return 5;
        case 'Unranked':
            return 6;
    }
}

function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
