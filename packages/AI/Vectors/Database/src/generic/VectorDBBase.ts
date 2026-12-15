import { UserInfo } from '@memberjunction/core';
import { BaseRequestParams, BaseResponse, CreateIndexParams,
        EditIndexParams, IndexList, ListVectorIDsParams, ListVectorIDsResult, UpdateOptions,
        VectorRecord } from "./record";
import { HybridQueryOptions, QueryOptions } from './query.types';
import { SharedIndexFilterOptions, VectorMetadataFilter } from './MetadataFilter';
import { ColocatedQueryOptions, ColocatedQueryResult, IColocatedVectorHost, IsColocatedVectorHost } from './colocated.types';

export abstract class VectorDBBase {
    private _apiKey: string;
    /**
     * Only sub-classes can access the API key
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected get ApiKey(): string {
        return this._apiKey;
    }

    constructor (apiKey: string) {
        if (!apiKey || apiKey.trim().length === 0)
            throw new Error('API key cannot be empty');

        this._apiKey = apiKey;
    }

    /**
     * True when this driver does not accept ingestion via `CreateRecord(s)` /
     * `UpdateRecord(s)` — implies vectors are managed out-of-band (e.g.
     * `SimpleVectorServiceProvider` reads embeddings directly from
     * `MJ: Entity Record Documents.VectorJSON`). Pipelines that would
     * otherwise call ingestion APIs should short-circuit when this is true
     * to avoid spurious "unsupported" error logs.
     *
     * Subclasses that genuinely support ingestion leave the default `false`.
     */
    public get IsReadOnly(): boolean {
        return false;
    }

    /**
     * True when an index is a real object this driver provisions and can be asked about —
     * i.e. {@link CreateIndex} / {@link ListIndexes} describe something that exists outside
     * MJ's own metadata.
     *
     * This is NOT the same question as {@link IsReadOnly}, which is about record ingestion.
     * A driver can accept records while owning no index objects, and the distinction matters
     * because it decides what a failed `CreateIndex` *means*. For a driver that provisions
     * indexes, a failure is a real fault: the `MJ: Vector Indexes` row would otherwise claim
     * an index that does not exist. For a driver where the "index" is a logical pairing
     * recorded only in MJ metadata — `SimpleVectorServiceProvider` reads its vectors straight
     * out of `MJ: Entity Record Documents.VectorJSON` — there is nothing to create, and
     * `CreateIndex` answering `success: false` is the expected, correct answer rather than an
     * error to escalate.
     *
     * Drivers that back their indexes with anything real (a Pinecone index, a Qdrant
     * collection, a pgvector/SQL Server registry table) leave the default `true`.
     */
    public get ManagesIndexes(): boolean {
        return true;
    }

    //Union types to allow the sub class implementing the functions to mark them as async or not
    abstract ListIndexes(): IndexList | Promise<IndexList>;
    abstract GetIndex(params: BaseRequestParams): BaseResponse | Promise<BaseResponse>;
    abstract CreateIndex(params: CreateIndexParams): BaseResponse | Promise<BaseResponse>;
    abstract DeleteIndex(params: BaseRequestParams): BaseResponse | Promise<BaseResponse>;
    abstract EditIndex(params: EditIndexParams): BaseResponse  | Promise<BaseResponse>;
    /**
     * Query an index for nearest neighbours.
     *
     * @param params - Query parameters (vector or record id, topK, filter, etc.)
     * @param contextUser - Optional caller identity. Remote drivers (Pinecone,
     *   Qdrant, pgvector) authenticate via their own credentials and ignore
     *   this parameter. In-process drivers that need to honor server-side
     *   row-level security (e.g. SimpleVectorDatabase, which calls RunView
     *   to load entity vectors) require it. Pattern matches MJ's
     *   `RunView(params, contextUser)` and `GetEntityObject(name, contextUser)`
     *   conventions.
     */
    abstract QueryIndex(params: QueryOptions, contextUser?: UserInfo): BaseResponse | Promise<BaseResponse>;

    abstract CreateRecord(record: VectorRecord, indexName?: string, providerConfig?: Record<string, unknown>): BaseResponse | Promise<BaseResponse>;
    abstract CreateRecords(records: VectorRecord[], indexName?: string, providerConfig?: Record<string, unknown>): BaseResponse  | Promise<BaseResponse>;
    abstract GetRecord(param: BaseRequestParams): BaseResponse  | Promise<BaseResponse>;
    abstract GetRecords(params: BaseRequestParams): BaseResponse  | Promise<BaseResponse>;
    abstract UpdateRecord(record: UpdateOptions, indexName?: string, providerConfig?: Record<string, unknown>): BaseResponse  | Promise<BaseResponse>;
    /**
     * Update stored records (values and/or metadata). A provider without batch support fails on an
     * array; treat that as "not supported", not success.
     */
    abstract UpdateRecords(records: UpdateOptions | UpdateOptions[], indexName?: string, providerConfig?: Record<string, unknown>): BaseResponse  | Promise<BaseResponse>;
    /** Delete one record, routed like {@link CreateRecords}: per-record directives, then `providerConfig`. */
    abstract DeleteRecord(record: VectorRecord, indexName?: string, providerConfig?: Record<string, unknown>): BaseResponse  | Promise<BaseResponse>;
    /**
     * Delete records, routed like {@link CreateRecords}. An unrouted delete in a namespace-scoped
     * store reports success and removes nothing.
     */
    abstract DeleteRecords(records: VectorRecord[], indexName?: string, providerConfig?: Record<string, unknown>): BaseResponse  | Promise<BaseResponse>;

    /**
     * Delete ALL records from an index. Use with caution.
     * @param indexName The name of the index to clear
     * @param namespace Optional namespace within the index
     */
    abstract DeleteAllRecords(indexName: string, namespace?: string): BaseResponse | Promise<BaseResponse>;

    /**
     * List vector IDs in an index with optional metadata filtering and pagination.
     * Used by duplicate detection to discover which records exist in the index
     * without loading entity data from the database.
     *
     * @param params - List parameters including index name, optional metadata filter, and pagination
     * @returns Page of vector IDs with optional pagination token for next page
     */
    abstract ListVectorIDs(params: ListVectorIDsParams): Promise<ListVectorIDsResult>;

    /**
     * Whether this provider supports hybrid (vector + keyword) search.
     * Override and return true in providers that implement HybridQuery().
     */
    public get SupportsHybridSearch(): boolean {
        return false;
    }

    /**
     * Perform a hybrid search combining vector similarity with keyword (BM25) matching.
     * Only available on providers where SupportsHybridSearch is true.
     * Default implementation falls back to a standard vector QueryIndex call.
     */
    public HybridQuery(params: HybridQueryOptions, contextUser?: UserInfo): BaseResponse | Promise<BaseResponse> {
        // Default: fall back to pure vector search, ignoring keyword params
        return this.QueryIndex({ vector: params.vector, topK: params.topK, includeMetadata: params.includeMetadata, includeValues: params.includeValues, filter: params.filter }, contextUser);
    }

    /**
     * Query the vector index with metadata filtering using SharedIndexFilterOptions.
     *
     * Default implementation converts the filter options to a native filter object
     * and delegates to QueryIndex. Providers can override BuildMetadataFilter()
     * for custom filter syntax.
     *
     * @param params - Standard query options with an additional metadataFilter field
     * @returns The query response from the vector database
     */
    public MetadataFilteredQuery(
        params: QueryOptions & { metadataFilter: SharedIndexFilterOptions },
        contextUser?: UserInfo,
    ): BaseResponse | Promise<BaseResponse> {
        const nativeFilter = this.BuildMetadataFilter(params.metadataFilter);
        const queryParams: QueryOptions = {
            ...params,
            filter: nativeFilter ?? params.filter,
        };
        // Remove the metadataFilter before passing to QueryIndex
        delete (queryParams as Record<string, unknown>)['metadataFilter'];
        return this.QueryIndex(queryParams, contextUser);
    }

    /**
     * Convert SharedIndexFilterOptions to a provider-native filter object.
     *
     * Override this method in provider subclasses to produce provider-specific
     * filter syntax (e.g., Pinecone, Weaviate, Qdrant, etc.).
     *
     * @param options - The high-level filter options
     * @returns A native filter object, or undefined if no filters
     */
    public BuildMetadataFilter(options: SharedIndexFilterOptions): object | undefined {
        return VectorMetadataFilter.FromOptions(options);
    }

    // ----------------------------------------------------------------
    //  Colocated (in-database) vector support
    // ----------------------------------------------------------------

    /**
     * The host relational connection a colocated provider borrows to store and query
     * vectors in the same database as the application's entity data. `undefined` until
     * {@link SetColocatedHost} (or {@link TryWireColocatedHost}) is called.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected ColocatedHost: IColocatedVectorHost | undefined;

    /**
     * Whether this provider stores vectors inside the application's relational database and
     * can resolve query results to entity records without an external mapping hop. Override
     * and return `true` in colocated providers (e.g. `PgVectorColocated`, `SQLServerVectorDatabase`).
     */
    public get SupportsColocatedQuery(): boolean {
        return false;
    }

    /**
     * Whether this provider's `QueryIndex`/`HybridQuery` `params.id` is the **EntityDocumentID**
     * (a GUID) rather than an external/logical index name. External services (Pinecone, Qdrant)
     * and DB-colocated providers key by an index name and return `false` (the default). The
     * in-process {@link SimpleVectorServiceProvider} reads vectors out of
     * `MJ: Entity Record Documents` keyed by EntityDocumentID, so it overrides this to `true`.
     *
     * Callers that hold both identifiers (e.g. the duplicate-record detector) consult this to
     * pass the correct `id` for the resolved provider instead of assuming index-name semantics.
     */
    public get QueryKeyIsEntityDocumentID(): boolean {
        return false;
    }

    /**
     * Whether this provider requires an API key / credential to operate. Defaults to `true`
     * for external, cloud-hosted vector services (Pinecone, Qdrant, …). Override and return
     * `false` for in-process / local providers that authenticate via the host process or the
     * application's own database rather than a remote credential — e.g. the in-memory
     * `SimpleVectorServiceProvider`, which reads vectors out of `MJ: Entity Record
     * Documents.VectorJSON` and never calls an external service.
     *
     * Callers that gate on a missing key (e.g. the Entity Vector Sync pipeline and the
     * duplicate-record detector) consult this so a keyless local provider isn't rejected
     * with a spurious "No API Key found" error.
     */
    public get RequiresAPIKey(): boolean {
        return true;
    }

    /**
     * Wire in the host relational connection so this provider reuses it for colocated
     * storage and queries instead of opening its own pool. No-op semantics for providers
     * that ignore it; colocated providers require it before any operation.
     */
    public SetColocatedHost(host: IColocatedVectorHost): void {
        this.ColocatedHost = host;
    }

    /**
     * Convenience used by callers that hold an opaque provider reference (the active MJ data
     * provider). If `host` implements {@link IColocatedVectorHost} *and* this provider supports
     * colocated queries, wire it in.
     *
     * @returns `true` if the host was wired in, `false` otherwise.
     */
    public TryWireColocatedHost(host: unknown): boolean {
        if (this.SupportsColocatedQuery && IsColocatedVectorHost(host)) {
            this.SetColocatedHost(host);
            return true;
        }
        return false;
    }

    /**
     * Run a colocated query that fuses a vector component with an optional keyword component
     * in a single server-side statement, applying an optional metadata filter. Only meaningful
     * when {@link SupportsColocatedQuery} is `true`; the default implementation throws to surface
     * misuse on providers that don't support it.
     */
    public ColocatedQuery(_params: ColocatedQueryOptions, _contextUser?: UserInfo): Promise<ColocatedQueryResult> {
        return Promise.reject(new Error('ColocatedQuery is not supported by this provider (SupportsColocatedQuery is false)'));
    }

    /**
     * Declare which source-record field paths this provider's config references.
     *
     * Pipelines call this before building records so they can resolve the declared paths and
     * hand {@link BuildProviderDirectives} a source record that contains them. A path is either
     * a plain field name on the source record (`'OrganizationID'`) or a single-hop dotted path
     * through a foreign key (`'ContentSourceID.OrganizationID'`) — dotted paths are resolved by
     * the calling pipeline against related records and the resolved value is injected into the
     * source record **under the full path key**, so a provider reads it with a plain
     * `sourceRecord[path]` lookup either way.
     *
     * The default implementation declares nothing — providers whose directives only use fields
     * already present on the source record need not override this.
     *
     * @param _providerConfig - The parsed `VectorIndex.ProviderConfig` JSON blob.
     * @returns Field paths the pipeline should resolve onto the source record before
     *          calling {@link BuildProviderDirectives}. Empty when none are needed.
     */
    public GetSourceRecordFieldPaths(_providerConfig: Record<string, unknown>): string[] {
        return [];
    }

    /**
     * Build per-record routing and operational directives for this provider.
     *
     * Called by the generic sync pipeline once per source database row, before the
     * {@link VectorRecord} is constructed. The returned object is stored on
     * `VectorRecord.providerTemporaryDirectives` and passed to {@link CreateRecords} alongside
     * the stored metadata — but is never itself persisted in the vector index.
     *
     * Providers override this to extract whatever routing values they need from
     * `providerConfig` (the parsed `VectorIndex.ProviderConfig` JSON) and from
     * `sourceRecord` (the raw database row). Example: the Pinecone driver reads
     * `providerConfig.namespaceField`, looks up the corresponding value in `sourceRecord`,
     * and returns `{ namespace: '<orgId>' }` so `CreateRecords` can route each vector
     * to the correct Pinecone namespace without embedding org data in the stored metadata.
     *
     * A provider MAY throw from this method to **reject the record** — e.g. when its config
     * makes a routing value mandatory (a tenant-isolation field) and the source record cannot
     * supply it. Pipelines treat a throw as a per-record failure: that record is failed/skipped
     * and the rest of the batch proceeds. Providers that never reject simply don't throw.
     *
     * The default implementation returns an empty object — providers that do not need
     * per-record routing need not override this method.
     *
     * @param _sourceRecord - The raw database row being vectorized, enriched with any paths
     *                        declared by {@link GetSourceRecordFieldPaths}.
     * @param _providerConfig - The parsed `VectorIndex.ProviderConfig` JSON blob.
     * @returns An opaque key/value map consumed by this provider's `CreateRecord(s)`.
     */
    public BuildProviderDirectives(
        _sourceRecord: Record<string, unknown>,
        _providerConfig: Record<string, unknown>,
    ): Record<string, unknown> {
        return {};
    }

    /**
     * Build a standard SUCCESS {@link BaseResponse}. Shared across all drivers so every
     * provider reports results in a uniform shape.
     *
     * @param data - The provider-specific payload to attach to the response.
     */
    protected wrapSuccessResponse(data: unknown): BaseResponse {
        return {
            success: true,
            message: '',
            data,
        };
    }

    /**
     * Build a standard FAILURE {@link BaseResponse}.
     *
     * **Always** return this (never a success response) from a `catch` block — returning a
     * success response on error silently swallows real failures and makes callers, and the
     * vectorization pipeline, believe an operation worked when it did not.
     *
     * @param message - Optional human-readable error detail; falls back to a generic message.
     */
    protected wrapFailureResponse(message?: string): BaseResponse {
        return {
            success: false,
            message: message || 'An error occurred',
            data: null,
        };
    }
}