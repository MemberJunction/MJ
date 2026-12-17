/**
 * Interface for vector database providers.
 * @deprecated Use VectorDBBase from @memberjunction/ai-vectordb instead, which provides
 * a complete abstract class with proper typing (IndexList, BaseResponse, CreateIndexParams).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IVectorDatabase {
    listIndexes(options?: VectorDatabaseOptions): Promise<VectorIndexInfo[]>;
    createIndex(options: CreateVectorIndexOptions): Promise<VectorDatabaseResult>;
    deleteIndex(indexID: string, options?: VectorDatabaseOptions): Promise<VectorDatabaseResult>;
    editIndex(indexID: string, options?: EditVectorIndexOptions): Promise<VectorDatabaseResult>;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VectorDatabaseOptions {
    /** Timeout in milliseconds for the operation */
    timeoutMs?: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CreateVectorIndexOptions extends VectorDatabaseOptions {
    /** Name of the index to create */
    name: string;
    /** Number of dimensions for vectors in this index */
    dimension: number;
    /** Distance metric: cosine, euclidean, or dotproduct */
    metric?: 'cosine' | 'euclidean' | 'dotproduct';
}

export interface EditVectorIndexOptions extends VectorDatabaseOptions {
    /** New name for the index */
    name?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VectorIndexInfo {
    /** Name of the index */
    name: string;
    /** Number of dimensions for vectors in this index */
    dimension: number;
    /** Distance metric used */
    metric: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VectorDatabaseResult {
    success: boolean;
    message: string;
}
