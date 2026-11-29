/**
 * @fileoverview Deterministic Union-Find synonym and transitive `Same As` equivalence resolver
 * for the Canon Gold-Set Extraction Scorer (MJ 6997 / Slice 0.5).
 *
 * Builds connected equivalence components across gold synonyms, candidate concept synonyms, and
 * explicit or inferred `Same As` edges in near-linear time using path compression and rank union,
 * choosing canonical representatives independent of input order and emitting collision diagnostics
 * whenever transitive equivalence merges two distinct gold canonical concepts.
 *
 * @module @memberjunction/content-pipeline
 */

import { NormalizeGraphEdgeTypeName } from '@memberjunction/core-entities';
import type {
    EquivalenceClass,
    EquivalenceCollision,
    ExtractedConcept,
    ExtractedEdge,
    GoldConcept,
    GoldSameAsLink,
    ResolvedConceptIdentity,
} from './GoldSetTypes.js';

/** Canonical normalized token for the `Same As` equivalence edge type (`NormalizeGraphEdgeTypeName('Same As')`). */
const SAME_AS_NORMALIZED_EDGE_TYPE = NormalizeGraphEdgeTypeName('Same As');

/**
 * Normalizes a concept name, synonym, or grounding artifact label into a canonical lookup key.
 *
 * Lowercases, expands `&` to `and`, replaces punctuation/separators with spaces, and collapses
 * whitespace so minor casing, hyphenation, or spacing differences match deterministically.
 */
export function NormalizeConceptSurfaceLabel(label: string): string {
    return label
        .trim()
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Normalizes a graph edge type name using `@memberjunction/core-entities` case- and
 * whitespace-insensitive semantics (`'Same As'` and `'SameAs'` -> `'sameas'`).
 */
export function NormalizeEdgeTypeLabel(edgeTypeName: string): string {
    return NormalizeGraphEdgeTypeName(edgeTypeName);
}

/** Returns true when `edgeTypeName` denotes a `Same As` equivalence link. */
export function IsSameAsEdgeType(edgeTypeName: string): boolean {
    return NormalizeEdgeTypeLabel(edgeTypeName) === SAME_AS_NORMALIZED_EDGE_TYPE;
}

/** Immutable resolution index produced by {@link EquivalenceResolver.BuildIndex}. */
export interface BuiltEquivalenceIndex {
    readonly Classes: readonly EquivalenceClass[];
    readonly Collisions: readonly EquivalenceCollision[];
    Resolve(rawLabel: string): ResolvedConceptIdentity;
}

/**
 * Disjoint-set equivalence resolver combining concept synonym lists and transitive `Same As` links.
 */
export class EquivalenceResolver {
    private readonly parent = new Map<string, string>();
    private readonly rank = new Map<string, number>();
    private readonly displayLabelByKey = new Map<string, string>();
    private readonly goldDisplayLabelByKey = new Map<string, string>();
    private readonly goldKeys = new Set<string>();

    /** Registers a gold concept and unions all of its synonyms with its canonical name. */
    public AddGoldConcept(concept: GoldConcept): void {
        const canonicalKey = this.ensureNode(concept.CanonicalName);
        if (!canonicalKey) {
            return;
        }
        this.goldKeys.add(canonicalKey);
        if (!this.goldDisplayLabelByKey.has(canonicalKey)) {
            this.goldDisplayLabelByKey.set(canonicalKey, concept.CanonicalName.trim());
        }
        for (const synonym of concept.Synonyms) {
            const synKey = this.ensureNode(synonym);
            if (synKey) {
                this.unionKeys(canonicalKey, synKey);
            }
        }
    }

    /** Registers a candidate extracted concept and unions any extracted synonyms with its name. */
    public AddExtractedConcept(concept: ExtractedConcept): void {
        const conceptKey = this.ensureNode(concept.Name);
        if (!conceptKey) {
            return;
        }
        for (const synonym of concept.Synonyms ?? []) {
            const synKey = this.ensureNode(synonym);
            if (synKey) {
                this.unionKeys(conceptKey, synKey);
            }
        }
    }

    /** Registers a symmetric `Same As` link between `leftName` and `rightName`. */
    public AddSameAsLink(leftName: string, rightName: string): void {
        const leftKey = this.ensureNode(leftName);
        const rightKey = this.ensureNode(rightName);
        if (leftKey && rightKey) {
            this.unionKeys(leftKey, rightKey);
        }
    }

    /** Convenience helper for ingesting an explicit {@link GoldSameAsLink}. */
    public AddGoldSameAsLink(link: GoldSameAsLink): void {
        this.AddSameAsLink(link.LeftName, link.RightName);
    }

    /** Consumes any candidate edge whose normalized type is `Same As` into the equivalence graph. */
    public AddEdgeIfSameAs(edge: ExtractedEdge): boolean {
        if (!IsSameAsEdgeType(edge.EdgeTypeName)) {
            return false;
        }
        this.AddSameAsLink(edge.SourceName, edge.TargetName);
        return true;
    }

    /**
     * Compiles all connected components with deterministic canonical representative tie-breaking
     * and collision detection for components containing more than one distinct gold canonical concept.
     */
    public BuildIndex(documentID: string | null = null): BuiltEquivalenceIndex {
        const components = new Map<string, string[]>();
        for (const key of this.parent.keys()) {
            const root = this.findRoot(key);
            let members = components.get(root);
            if (!members) {
                members = [];
                components.set(root, members);
            }
            members.push(key);
        }

        const keyToResolved = new Map<string, ResolvedConceptIdentity>();
        const classes: EquivalenceClass[] = [];
        const collisions: EquivalenceCollision[] = [];

        for (const rawMembers of components.values()) {
            const sortedMembers = [...rawMembers].sort((a, b) => a.localeCompare(b));
            const sortedGoldMembers = sortedMembers.filter((m) => this.goldKeys.has(m));
            const hasGold = sortedGoldMembers.length > 0;

            // Deterministic canonical tie-breaker independent of input ordering:
            // prefer lexicographically smallest gold canonical key, else smallest member key.
            const canonicalKey = hasGold ? sortedGoldMembers[0] : sortedMembers[0];
            const canonicalLabel = hasGold
                ? (this.goldDisplayLabelByKey.get(canonicalKey) ?? this.displayLabelByKey.get(canonicalKey) ?? canonicalKey)
                : (this.displayLabelByKey.get(canonicalKey) ?? canonicalKey);

            classes.push({
                CanonicalKey: canonicalKey,
                CanonicalLabel: canonicalLabel,
                Members: sortedMembers,
                GoldCanonicalKeys: sortedGoldMembers,
            });

            if (sortedGoldMembers.length > 1) {
                const collidingLabels = sortedGoldMembers.map(
                    (k) => this.goldDisplayLabelByKey.get(k) ?? k,
                );
                collisions.push({
                    DocumentID: documentID,
                    ComponentCanonicalKey: canonicalKey,
                    CollidingGoldConcepts: collidingLabels,
                    MemberLabels: sortedMembers,
                    Message:
                        `Equivalence collision${documentID ? ` in document '${documentID}'` : ''}: ` +
                        `transitive Same As / synonym links merged distinct gold concepts [${collidingLabels.join(', ')}]`,
                });
            }

            for (const memberKey of sortedMembers) {
                const memberDisplay = this.displayLabelByKey.get(memberKey) ?? memberKey;
                keyToResolved.set(memberKey, {
                    RawLabel: memberDisplay,
                    NormalizedLabel: memberKey,
                    CanonicalKey: canonicalKey,
                    CanonicalLabel: canonicalLabel,
                    IsGoldKnown: hasGold,
                });
            }
        }

        classes.sort((a, b) => a.CanonicalKey.localeCompare(b.CanonicalKey));
        collisions.sort((a, b) => a.ComponentCanonicalKey.localeCompare(b.ComponentCanonicalKey));

        return {
            Classes: classes,
            Collisions: collisions,
            Resolve: (rawLabel: string): ResolvedConceptIdentity => {
                const trimmed = rawLabel.trim();
                const normalized = NormalizeConceptSurfaceLabel(trimmed);
                const resolved = keyToResolved.get(normalized);
                if (resolved) {
                    return {
                        ...resolved,
                        RawLabel: trimmed,
                    };
                }
                return {
                    RawLabel: trimmed,
                    NormalizedLabel: normalized,
                    CanonicalKey: normalized,
                    CanonicalLabel: trimmed,
                    IsGoldKnown: false,
                };
            },
        };
    }

    private ensureNode(rawLabel: string): string | null {
        const trimmed = rawLabel.trim();
        const key = NormalizeConceptSurfaceLabel(trimmed);
        if (key.length === 0) {
            return null;
        }
        if (!this.parent.has(key)) {
            this.parent.set(key, key);
            this.rank.set(key, 0);
            this.displayLabelByKey.set(key, trimmed);
        }
        return key;
    }

    private findRoot(key: string): string {
        let current = key;
        while (this.parent.get(current) !== current) {
            const next = this.parent.get(current);
            if (!next) {
                break;
            }
            current = next;
        }
        // Path compression
        let walk = key;
        while (walk !== current) {
            const next = this.parent.get(walk);
            this.parent.set(walk, current);
            if (!next) {
                break;
            }
            walk = next;
        }
        return current;
    }

    private unionKeys(leftKey: string, rightKey: string): void {
        const rootLeft = this.findRoot(leftKey);
        const rootRight = this.findRoot(rightKey);
        if (rootLeft === rootRight) {
            return;
        }
        const rankLeft = this.rank.get(rootLeft) ?? 0;
        const rankRight = this.rank.get(rootRight) ?? 0;
        if (rankLeft < rankRight) {
            this.parent.set(rootLeft, rootRight);
        } else if (rankLeft > rankRight) {
            this.parent.set(rootRight, rootLeft);
        } else {
            this.parent.set(rootRight, rootLeft);
            this.rank.set(rootLeft, rankLeft + 1);
        }
    }
}
