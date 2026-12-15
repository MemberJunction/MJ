/**
 * Interface for embedding providers.
 * @deprecated Use BaseEmbeddings from @memberjunction/ai instead, which provides
 * a more complete API with proper typing (EmbedTextResult, EmbedTextsResult).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IEmbedding {
    createEmbedding(text: string, options?: EmbeddingOptions): Promise<EmbeddingResult>;
    createBatchEmbedding(text: string[], options?: EmbeddingOptions): Promise<BatchEmbeddingResult>;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EmbeddingOptions {
    /** The model to use for embedding generation */
    model?: string;
    /** Number of dimensions for the output vectors */
    dimensions?: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EmbeddingResult {
    vector: number[];
    tokenCount?: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BatchEmbeddingResult {
    vectors: number[][];
    tokenCounts?: number[];
}
