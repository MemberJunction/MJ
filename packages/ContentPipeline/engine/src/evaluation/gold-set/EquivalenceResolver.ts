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
 * Surface normalization rules version:
 * - `'1.4.0'` (current, D73): singular/plural noun equivalence + arrows (`→`, `->`) counted as `"to"`.
 * - `'1.3.0'` (legacy replay only): historical pre-D73 normalization used exclusively to replay archived `1.3.0` snapshots.
 */
export type SurfaceNormalizationVersion = '1.3.0' | '1.4.0';

/** Standard irregular English noun plurals and `-ie` / `-che` / `-s`-stem plurals mapped strictly to their singular lemma (domain-neutral, no derivational stemming). */
const IRREGULAR_PLURAL_TO_SINGULAR: ReadonlyMap<string, string> = new Map([
    ['indices', 'index'],
    ['matrices', 'matrix'],
    ['vertices', 'vertex'],
    ['appendices', 'appendix'],
    ['analyses', 'analysis'],
    ['theses', 'thesis'],
    ['axes', 'axis'],
    ['diagnoses', 'diagnosis'],
    ['hypotheses', 'hypothesis'],
    ['syntheses', 'synthesis'],
    ['criteria', 'criterion'],
    ['phenomena', 'phenomenon'],
    ['corpora', 'corpus'],
    ['schemata', 'schema'],
    ['children', 'child'],
    ['people', 'person'],
    ['women', 'woman'],
    ['leaves', 'leaf'],
    ['shelves', 'shelf'],
    ['halves', 'half'],
    ['aliases', 'alias'],
    ['atlases', 'atlas'],
    ['biases', 'bias'],
    ['canvases', 'canvas'],
    ['gases', 'gas'],
    ['lenses', 'lens'],
    ['statuses', 'status'],
    ['buses', 'bus'],
    ['viruses', 'virus'],
    ['focuses', 'focus'],
    ['bonuses', 'bonus'],
    ['campuses', 'campus'],
    ['corpuses', 'corpus'],
    ['caches', 'cache'],
    ['niches', 'niche'],
    ['avalanches', 'avalanche'],
    ['psyches', 'psyche'],
    ['quiches', 'quiche'],
    ['pastiches', 'pastiche'],
    ['cliches', 'cliche'],
    ['movies', 'movie'],
    ['cookies', 'cookie'],
    ['zombies', 'zombie'],
    ['calories', 'calorie'],
    ['rookies', 'rookie'],
    ['selfies', 'selfie'],
    ['genies', 'genie'],
    ['prairies', 'prairie'],
    ['goodies', 'goodie'],
    ['hoodies', 'hoodie'],
    ['newbies', 'newbie'],
    ['freebies', 'freebie'],
    ['indies', 'indie'],
    ['ties', 'tie'],
    ['lies', 'lie'],
    ['dies', 'die'],
    ['pies', 'pie'],
]);

/** Singular / invariant English words ending in `s` that must never have `-s` stripped (Finding 206). */
const INVARIANT_OR_SINGULAR_S_TOKENS: ReadonlySet<string> = new Set([
    'series',
    'species',
    'news',
    'lens',
    'gas',
    'atlas',
    'alias',
    'bias',
    'canvas',
    'chaos',
    'cosmos',
    'ethos',
    'pathos',
    'macos',
    'bios',
    'axis',
    'this',
    'redis',
    'status',
    'corpus',
    'focus',
    'bus',
    'plus',
    'minus',
    'consensus',
    'radius',
    'modulus',
    'campus',
    'versus',
    'virus',
    'bonus',
    'nexus',
    'census',
    'surplus',
    'hiatus',
    'apparatus',
    'stimulus',
    'calculus',
    'syllabus',
    'nucleus',
    'terminus',
    'always',
    'perhaps',
    'whereas',
    'across',
    'besides',
    'towards',
    'afterwards',
    'backwards',
    'forwards',
    'upwards',
    'downwards',
    'sometimes',
    'nowadays',
    'otherwise',
]);

const ENGLISH_VOWELS: ReadonlySet<string> = new Set(['a', 'e', 'i', 'o', 'u']);
const MIN_PLURAL_STRIP_TOKEN_LENGTH = 4; // Protects short non-plural tokens ending in 's' (is, as, us, vs, ops, rls, aws, dns, tls, css, has, was, its)
const MIN_CONSONANT_IES_LENGTH = 5; // Consonant + 'ies' requires at least 5 chars (e.g. 'entities')
const MIN_ACHE_SUFFIX_LENGTH = 5; // 'aches' (5 chars) and compound '*aches' (e.g. 'headaches')

/**
 * Conservatively folds an English plural noun token to its singular form (D73 / Finding 206).
 *
 * Strictly inflectional (singular/plural only): NEVER strips derivational suffixes such as `-ing`,
 * `-ed`, `-er`, `-or`, `-ion`, `-tion`, `-ation`, `-ment`, `-ity`, `-ive`, `-al`, or `-ly`, so
 * distinct words sharing a stem (e.g., `Configuration` vs `Configure`, `Derivation` vs `Derived`,
 * `Governance` vs `Governs`, `Caching` vs `Cache`) never collapse to the same token.
 */
function singularizeEnglishToken(token: string): string {
    if (token.length < MIN_PLURAL_STRIP_TOKEN_LENGTH || INVARIANT_OR_SINGULAR_S_TOKENS.has(token)) {
        return token;
    }
    const irregular = IRREGULAR_PLURAL_TO_SINGULAR.get(token);
    if (irregular) {
        return irregular;
    }
    if (
        token.length >= MIN_CONSONANT_IES_LENGTH &&
        token.endsWith('ies') &&
        !ENGLISH_VOWELS.has(token[token.length - 4])
    ) {
        return `${token.slice(0, -3)}y`;
    }
    // Singular '-ache' nouns (aches, headaches, backaches, toothaches, etc.) strip only '-s',
    // while '-each'/'-oach' nouns (beaches, approaches, coaches, reaches) strip '-es'.
    if (
        token.length >= MIN_ACHE_SUFFIX_LENGTH &&
        token.endsWith('aches') &&
        !token.endsWith('eaches') &&
        !token.endsWith('oaches')
    ) {
        return token.slice(0, -1);
    }
    if (
        token.endsWith('sses') ||
        token.endsWith('shes') ||
        token.endsWith('xes') ||
        token.endsWith('zzes') ||
        (token.length > MIN_PLURAL_STRIP_TOKEN_LENGTH && token.endsWith('ches'))
    ) {
        return token.slice(0, -2);
    }
    // Keep genuine singular '-ss' (class, process, access), '-sis' (analysis, basis, thesis),
    // and '-ous' adjectives (continuous, previous, autonomous) intact while allowing vowel-stem
    // plurals like APIs, KPIs, Schemas, Personas, Areas, Scenarios to singularize cleanly.
    if (token.endsWith('ss') || token.endsWith('sis') || token.endsWith('ous')) {
        return token;
    }
    if (token.endsWith('s')) {
        return token.slice(0, -1);
    }
    return token;
}

/**
 * Normalizes a concept name, synonym, or grounding artifact label into a canonical lookup key.
 *
 * Under `'1.4.0'` (default, D73):
 * 1. Counts an arrow (`→`, `->`) as the word `"to"`.
 * 2. Lowercases, expands `&` to `"and"`, replaces punctuation/separators with spaces, and collapses whitespace.
 * 3. Folds plural noun tokens to singular so singular and plural forms of a name count as the same.
 */
export function NormalizeConceptSurfaceLabel(
    label: string,
    version: SurfaceNormalizationVersion = '1.4.0',
): string {
    const preNormalized =
        version === '1.4.0'
            ? label.trim().toLowerCase().replace(/\u2192|->/g, ' to ')
            : label.trim().toLowerCase();
    const cleaned = preNormalized
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (version !== '1.4.0' || cleaned.length === 0) {
        return cleaned;
    }
    return cleaned.split(' ').map(singularizeEnglishToken).join(' ');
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
    private readonly normalizationVersion: SurfaceNormalizationVersion;

    public constructor(normalizationVersion: SurfaceNormalizationVersion = '1.4.0') {
        this.normalizationVersion = normalizationVersion;
    }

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

    /**
     * Registers a candidate extracted concept's own name WITHOUT unioning its `Synonyms` into the
     * shared equivalence graph (#34). Candidate synonyms must never merge two distinct predicted
     * concepts (e.g., when an extractor copies document-level tags onto every concept's Synonyms).
     */
    public AddExtractedConcept(concept: ExtractedConcept): void {
        this.ensureNode(concept.Name);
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
                const normalized = NormalizeConceptSurfaceLabel(trimmed, this.normalizationVersion);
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
        const key = NormalizeConceptSurfaceLabel(trimmed, this.normalizationVersion);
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
