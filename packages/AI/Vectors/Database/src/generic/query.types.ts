import { RecordMetadata, RecordValues, VectorRecord } from './record';
import { VectorDBBase } from './VectorDBBase';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type QueryParamsBase = {
    /** The number of query results you would like returned. */
    topK: number;
    /**
     * This boolean value specifies whether embedding values are returned with query results.
     *
     * By default, values are not returned to reduce the size of the request payload.
     */
    includeValues?: boolean;
    /**
     * This boolean value specifies whether metadata values are returned with query results.
     *
     * By default, metadata values are not returned to reduce the size of the request payload.
     */
    includeMetadata?: boolean;
    /**
     * This parameter allows you to modify your query with a metadata filter.
     */
    filter?: object;
    /**
     * Optional opaque configuration blob passed through to the vector DB driver.
     * Each driver reads the keys it understands and ignores the rest — callers
     * do not need to know which driver is in use. Populated from the rendered
     * `ExternalIndexConfig` on the scope's external-index row.
     *
     * Example: Pinecone reads `providerConfig.namespace` for tenant isolation.
     */
    providerConfig?: Record<string, unknown>;
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type QueryByRecordId = QueryParamsBase & {
    /**
     * Specifies the ID of a record whose `values` you'd
     * like to query with.
     */
    id: string;
};

/**
 * Include vector values in your query configuration along with properties defined
 * in { @link QueryParamsBase }.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type QueryByVectorValues = QueryParamsBase & {
    /**
     * Vector values output from an embedding model.
     */
    vector: RecordValues;
};

/**
 * The options that may be passed to {@link VectorDBBase.queryIndex }
 */
export type QueryOptions = QueryByRecordId | QueryByVectorValues;

/**
 * Options for hybrid search combining vector similarity with keyword (BM25) search.
 * Providers that support hybrid search implement VectorDBBase.HybridQuery().
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface HybridQueryOptions extends QueryParamsBase {
    /** Vector values for the semantic similarity component */
    vector: RecordValues;
    /** Keyword query string for the BM25/text search component */
    KeywordQuery?: string;
    /** Balance between vector and keyword: 0.0 = pure keyword, 1.0 = pure vector (default: 0.7) */
    Alpha?: number;
    /** Method for fusing vector and keyword result lists (default: 'rrf') */
    FusionMethod?: 'rrf' | 'weighted';
}

export interface ScoredRecord<T extends RecordMetadata = RecordMetadata> extends VectorRecord<T> {
    /**
     * The similarity score of the record. The interpretation of this score will be different
     * depending on the distance metric configured on the index.
     *
     * For indexes using the `euclidean` distance metric, a lower similarity score is more
     * similar, while for indexes using the `dotproduct` metric, higher scores are more similar.
     */
    score?: number;
}

/**
 * Response from {@link VectorDBBase.queryIndex }
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type QueryResponse<T extends RecordMetadata = RecordMetadata> = {
    /** The query results sorted by similarity */
    matches: Array<ScoredRecord<T>>;
    /** The namespace where the query was executed. */
    namespace: string;
    /** The usage information for the query operation. */
    usage?: OperationUsage;
};

/**
 * Metadata detailing usage units for a specific operation.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type OperationUsage = {
    /**
     * The number of read units consumed by this operation.
     */
    readUnits?: number;
};

