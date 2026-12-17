/**
 * @fileoverview Test-only deterministic embedding helper (`DeterministicHashEmbedding`) for zero-network
 * CI and unit tests of Canon's vector pipeline (Slice 6.1 §8.1).
 *
 * Maps text to a deterministic unit-normalized vector via seeded token + character-trigram hashing,
 * plus optional semantic synonym buckets so paraphrased concepts (e.g. `"Dues Grace Period"` vs
 * `"Late Payment Suspension Window"`) have cosine similarity > 0.85 while unrelated topics score < 0.15.
 *
 * Strictly test-only — never imported from production code.
 */

/** Default dimension count for deterministic test vectors. */
export const DEFAULT_TEST_EMBEDDING_DIMENSIONS = 64;

/** Semantic synonym bucket mapping equivalent paraphrases to a shared strong basis direction. */
export interface SemanticSynonymBucket {
    readonly Key: string;
    readonly Phrases: readonly string[];
}

/** Built-in synonym buckets for unit tests verifying paraphrase matching across zero lexical overlap. */
export const DEFAULT_TEST_SYNONYM_BUCKETS: readonly SemanticSynonymBucket[] = [
    {
        Key: 'bucket:grace-period',
        Phrases: [
            'dues grace period',
            'grace period',
            'late payment suspension window',
            'delinquency suspension window',
            'renewal grace window',
        ],
    },
    {
        Key: 'bucket:net-retention',
        Phrases: [
            'net dollar retention',
            'net retention rate',
            'cohort recurring revenue expansion',
        ],
    },
    {
        Key: 'bucket:refund-policy',
        Phrases: [
            'refund window',
            'cancellation reimbursement rule',
            'dues refund eligibility',
        ],
    },
];

/**
 * Deterministic zero-network embedder for tests. Produces reproducible L2-normalized vectors of
 * length `dimensions` with high cosine similarity for configured semantic synonym buckets and
 * near-zero similarity for unrelated topics.
 */
export class DeterministicHashEmbedding {
    public readonly RequiresAPIKey = false;
    private readonly dimensions: number;
    private readonly buckets: readonly SemanticSynonymBucket[];

    public constructor(
        dimensions: number = DEFAULT_TEST_EMBEDDING_DIMENSIONS,
        buckets: readonly SemanticSynonymBucket[] = DEFAULT_TEST_SYNONYM_BUCKETS,
    ) {
        this.dimensions = dimensions;
        this.buckets = buckets;
    }

    public EmbedTextSync(text: string): number[] {
        const vector = new Array<number>(this.dimensions).fill(0);
        const normalized = text.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (normalized.length === 0) {
            vector[0] = 1;
            return vector;
        }

        // 1. Check semantic synonym buckets: inject strong shared signal across 4 orthogonal-ish slots
        // so paraphrases with zero shared words reliably exceed 0.85 cosine similarity.
        for (const bucket of this.buckets) {
            if (bucket.Phrases.some((phrase) => normalized.includes(phrase.toLowerCase()))) {
                for (let copy = 0; copy < 4; copy++) {
                    const slot = hashToIndex(`${bucket.Key}#${copy}`, this.dimensions);
                    const sign = hashToSign(`${bucket.Key}#sign#${copy}`);
                    vector[slot] += sign * 6.0;
                }
            }
        }

        // 2. Token hashing (moderate weight for shared words)
        const tokens = normalized.split(' ').filter((t) => t.length >= 2);
        for (const token of tokens) {
            const slot = hashToIndex(`tok:${token}`, this.dimensions);
            const sign = hashToSign(`toks:${token}`);
            vector[slot] += sign * 1.0;

            // 3. Character trigrams (light weight for morphological similarity)
            if (token.length >= 3) {
                for (let i = 0; i <= token.length - 3; i++) {
                    const tri = token.slice(i, i + 3);
                    const triSlot = hashToIndex(`tri:${tri}`, this.dimensions);
                    const triSign = hashToSign(`tris:${tri}`);
                    vector[triSlot] += triSign * 0.2;
                }
            }
        }

        return normalizeL2(vector);
    }

    public async EmbedText(text: string): Promise<{ vector: number[] }> {
        return { vector: this.EmbedTextSync(text) };
    }

    public async EmbedTexts(texts: readonly string[]): Promise<{ vectors: number[][] }> {
        return { vectors: texts.map((t) => this.EmbedTextSync(t)) };
    }
}

function fnv1a(input: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

function hashToIndex(input: string, dimensions: number): number {
    return fnv1a(input) % dimensions;
}

function hashToSign(input: string): number {
    return (fnv1a(input) & 1) === 0 ? 1 : -1;
}

function normalizeL2(vector: number[]): number[] {
    let normSq = 0;
    for (const v of vector) {
        normSq += v * v;
    }
    if (normSq <= 0) {
        const fallback = new Array<number>(vector.length).fill(0);
        if (fallback.length > 0) {
            fallback[0] = 1;
        }
        return fallback;
    }
    const invNorm = 1 / Math.sqrt(normSq);
    return vector.map((v) => v * invNorm);
}
