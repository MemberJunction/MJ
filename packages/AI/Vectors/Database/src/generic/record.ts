/**
 * The IndexDescription describes the configuration of an index.
 * @export
 * @interface IndexDescription
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type IndexDescription = {
    /**
    * The name of the index. The maximum length is 45 characters.  It may contain lowercase alphanumeric characters or hyphens,  and must not begin or end with a hyphen.
    * @type {string}
    * @memberof IndexDescription
    */
    name: string;
    /**
     * The dimensions of the vectors to be inserted in the index
     * @type {number}
     * @memberof IndexDescription
     */
    dimension: number;
    /**
    * The distance metric to be used for similarity search. You can use 'euclidean', 'cosine', or 'dotproduct'.
    * @type {string}
    * @memberof IndexDescription
    */
    metric: IndexModelMetricEnum
    /**
    * The URL address where the index is hosted.
    * @type {string}
    * @memberof IndexDescription
    */
    host: string;
}

/**
 * @export
 */
export declare const IndexModelMetricEnum: {
    readonly Cosine: "cosine";
    readonly Euclidean: "euclidean";
    readonly Dotproduct: "dotproduct";
};

export type IndexModelMetricEnum = typeof IndexModelMetricEnum[keyof typeof IndexModelMetricEnum];

/**
 * The list of indexes that exist in the project.
 * @export
 * @interface IndexList
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IndexList {
    /**
     *
     * @type {Array<IndexDescription>}
     * @memberof IndexList
     */
    indexes?: Array<IndexDescription>;
}

/** An array of values, usually an embedding vector. */
export type RecordValues = Array<number>;

/**
 * A sparse representation of vector values
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type RecordSparseValues = {
    /** A list of indices where non-zero values are present in a vector. */
    indices: Array<number>;
    /** The values that correspond to the positions in the `indices` array. */
    values: Array<number>;
};

/**
 * A flexible type describing valid values for metadata stored with
 * each record.
 */
export type RecordMetadataValue = string | boolean | number | Array<string>;

export type RecordMetadata = Record<string, RecordMetadataValue>;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type VectorRecord<T extends RecordMetadata = RecordMetadata> = {
    /**
     * The id of the record. This string can be any value and is
     * useful when fetching or deleting by id.
     */
    id: string;
    /**
     * An array of numbers representing an embedding vector.
     */
    values: RecordValues;
    /**
     * Records can optionally include sparse and dense values when an index
     * is used for hybrid search.
     */
    sparseValues?: RecordSparseValues;
    /**
     * Any metadata associated with this record.
     */
    metadata?: T;
    /**
     * Provider-specific routing and operational directives set by
     * {@link VectorDBBase.BuildProviderDirectives} during ingestion. This field
     * is MJ-internal and must be stripped before the record is sent to any
     * external vector database — it is never persisted in the index.
     *
     * Providers read keys they care about from this object in `CreateRecord(s)`,
     * then discard it before the actual upsert call. Example: Pinecone reads
     * `providerTemporaryDirectives.namespace` to route each record to the correct namespace.
     */
    providerTemporaryDirectives?: Record<string, unknown>;
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type BaseRequestParams = {
    id: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Provider-specific data
    data?: any;
    /** Optional provider-specific configuration blob (e.g., `{ namespace }` for Pinecone). */
    providerConfig?: Record<string, unknown>;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type CreateIndexParams = BaseRequestParams & {
    dimension: number;
    metric: IndexModelMetricEnum,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Provider-specific params
    additionalParams?: any
}

export type EditIndexParams = BaseRequestParams & {
}

/**
 * This type is very similar to {@link VectorRecord}, but differs because the
 * values field is optional here. This is to allow for situations where perhaps
 * the caller only wants to update metadata for a given record while leaving
 * stored vector values as they are.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type UpdateOptions<T extends RecordMetadata = RecordMetadata> = {
    /** The id of the record you would like to update */
    id: string;
    /** The vector values you would like to store with this record */
    values?: RecordValues;
    /** The sparse values you would like to store with this record.
     */
    sparseValues?: RecordSparseValues;
    /**
     * The metadata you would like to store with this record.
     */
    metadata?: T;
    /**
     * Per-record routing set by {@link VectorDBBase.BuildProviderDirectives}, exactly as on
     * {@link VectorRecord}. An update has to reach the same namespace the record was written to —
     * Pinecone updates are namespace-scoped, so an unrouted update of a namespaced vector fails.
     */
    providerTemporaryDirectives?: Record<string, unknown>;
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type BaseResponse = {
    success: boolean;
    message: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Used by provider implementations
    // (Pinecone, etc.) to store provider-specific objects. Requires a coordinated
    // migration across all providers to properly type with generics.
    data: any
}

/**
 * Parameters for listing vector IDs in an index.
 */
export type ListVectorIDsParams = {
    /** Index name to list vectors from */
    IndexName: string;
    /** Optional metadata filter to narrow results (e.g., { Entity: 'Members' }) */
    MetadataFilter?: Record<string, string>;
    /** Optional ID prefix filter (Pinecone-specific: only return IDs starting with this prefix) */
    Prefix?: string;
    /** Maximum number of IDs to return per page (default: 100) */
    Limit?: number;
    /** Pagination token from a previous response */
    PaginationToken?: string;
    /** Optional namespace within the index */
    Namespace?: string;
}

/**
 * Result from listing vector IDs.
 */
export type ListVectorIDsResult = {
    /** The vector IDs in this page */
    IDs: string[];
    /** Token to pass to get the next page, or undefined if no more pages */
    NextPaginationToken?: string;
}