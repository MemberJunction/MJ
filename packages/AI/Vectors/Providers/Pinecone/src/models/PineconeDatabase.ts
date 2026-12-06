import { PineconeDefaultIndex } from '../config';
import { error } from 'console';
import { RegisterClass } from '@memberjunction/global'
import { FetchResponse, Index, Pinecone, QueryOptions, UpdateOptions as PineconeUpdateOptions } from '@pinecone-database/pinecone';
import { BaseRequestParams, BaseResponse, CreateIndexParams, EditIndexParams, IndexDescription, IndexList, ListVectorIDsParams, ListVectorIDsResult, QueryResponse, RecordMetadata, UpdateOptions, VectorDBBase, VectorRecord } from '@memberjunction/ai-vectordb';
import { LogError, LogStatus, UserInfo } from '@memberjunction/core';


export type BaseMetadata = {
    RecordID: string
    Entity: string,
    TemplateID: string,
}

@RegisterClass(VectorDBBase, "PineconeDatabase")
export class PineconeDatabase extends VectorDBBase {

    private _pinecone: Pinecone;
    private _defaultIndex: Index<RecordMetadata> = null;
    private _indexes = new Map<string, Index>();
    private _namespaces = new WeakMap<Index, Map<string, Index>>();

    constructor(apiKey: string){
        super(apiKey);
        this._pinecone = new Pinecone({
            apiKey: apiKey
        });
    }

    protected get ApiKey(): string {
        throw new Error('Method not implemented.');
    }

    get Pinecone(): Pinecone { return this._pinecone; }

    /** @deprecated Use {@link Pinecone}. */
    get pinecone(): Pinecone {
        return this.Pinecone;
    }

    public async GetIndexDescription(params: BaseRequestParams): Promise<IndexDescription> {
        const description: IndexDescription = await this.Pinecone.describeIndex(params.id);
        return description;
    }

    public async GetDefaultIndex(): Promise<Index<RecordMetadata>> {
        if(this._defaultIndex){
            return this._defaultIndex;
        }

        if(PineconeDefaultIndex){
            let defaultIndex = this.Pinecone.Index(PineconeDefaultIndex);
            if(defaultIndex){
                this._defaultIndex = defaultIndex;
                return defaultIndex;
            }
        }

        const indexList = await this.ListIndexes();
        if(indexList && indexList.indexes && indexList.indexes.length > 0){
            const indexName: string = indexList.indexes[0].name;
            this._defaultIndex = this.Pinecone.index(indexName);
            return this._defaultIndex;
        }

        LogStatus("Attempted to fetch default index but none were found");
        return null;
    }

    public async ListIndexes(): Promise<IndexList> {
        const indexes: IndexList = await this.Pinecone.listIndexes();
        return indexes;
    }

    /**
     * If an indexName is not provided, this will use the default index name
     * defined in the environment variables instead. Returns the same SDK Index
     * object for a name on every call.
     */
    public GetIndex(params?: BaseRequestParams): BaseResponse {
        const name: string = params?.id || PineconeDefaultIndex;
        if(!name){
            throw new Error("id not found in params and PINECONE_DEFAULT_INDEX not found in env variables");
        }

        const result: BaseResponse = {
            message: "",
            success: true,
            data: this.indexFor(name)
        };

        return result;
    }

    /** Each SDK Index compiles its own argument validators, so one is kept per index name. */
    private indexFor(name: string): Index {
        let index = this._indexes.get(name);
        if (!index) {
            index = this.Pinecone.Index(name);
            this._indexes.set(name, index);
        }
        return index;
    }

    /** The SDK target for a namespace of an index, kept once per namespace for the same reason as {@link indexFor}. */
    private inNamespace(index: Index, namespace: string): Index {
        let byName = this._namespaces.get(index);
        if (!byName) {
            byName = new Map<string, Index>();
            this._namespaces.set(index, byName);
        }
        let target = byName.get(namespace);
        if (!target) {
            target = index.namespace(namespace);
            byName.set(namespace, target);
        }
        return target;
    }

    /**
     * @example
     * The minimum required configuration to create an index is the index `name`, `dimension`, and `spec`.
     * ```js
     * await pinecone.createIndex({ name: 'my-index', dimension: 128, spec: { serverless: { cloud: 'aws', region: 'us-west-2' }}})
     * ```
     */
    public async CreateIndex(options: CreateIndexParams): Promise<BaseResponse> {
        try{
            const result = await this.Pinecone.createIndex({
                name: options.id,
                dimension: options.dimension,
                metric: options.metric,
                spec: options.additionalParams
            });

            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            LogError("Error creating index", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    public async DeleteIndex(params: BaseRequestParams): Promise<BaseResponse> {
        try{
            await this.Pinecone.deleteIndex(params.id);
            this._indexes.delete(params.id);
            return this.wrapSuccessResponse(null);
        }
        catch(ex){
            LogError("Error deleting index", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    public async EditIndex(params: EditIndexParams): Promise<BaseResponse> {
       throw new error("Method not implemented");
    }

    // Pinecone authenticates via its own API key, so contextUser is unused here.
    // Accepting the parameter keeps the override compatible with the abstract
    // signature added in @memberjunction/ai-vectordb v5.30+.
    public async QueryIndex(params: QueryOptions, _contextUser?: UserInfo): Promise<BaseResponse> {
        try{
            // Use index name from params.id if available (for multi-index support)
            // But strip 'id' before passing to Pinecone query() since Pinecone treats
            // 'id' as "query by record ID" which is mutually exclusive with 'vector'
            const indexId = 'id' in params ? (params as { id: string }).id : undefined;
            let index: Index = this.GetIndex(indexId ? { id: indexId } : undefined).data;

            const queryParams: Record<string, unknown> = { ...params };
            if (indexId && 'vector' in queryParams) {
                delete queryParams['id'];
            }

            // providerConfig is an MJ-level opaque blob (from QueryParamsBase) that
            // Pinecone's SDK does not accept in the query body — extract, strip, then
            // read driver-specific keys from it.
            const providerConfig = queryParams['providerConfig'] as Record<string, unknown> | undefined;
            delete queryParams['providerConfig'];
            const namespace = typeof providerConfig?.['namespace'] === 'string'
                ? providerConfig['namespace'] as string
                : undefined;

            const target = namespace ? this.inNamespace(index, namespace) : index;
            const result: QueryResponse = await target.query(queryParams as Parameters<typeof target.query>[0]);
            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            LogError("Error querying index", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    /**
     * Declares `namespaceField` as a source-record dependency so calling pipelines resolve it
     * onto the record before {@link BuildProviderDirectives} runs. The configured value may be
     * a plain field name (`"OrganizationID"`) or a single-hop dotted path through a foreign key
     * (`"ContentSourceID.OrganizationID"`) — dotted paths are resolved by the pipeline and
     * injected under the full path key, so the directive lookup below works unchanged.
     */
    public override GetSourceRecordFieldPaths(providerConfig: Record<string, unknown>): string[] {
        const namespaceField = this.resolveNamespaceFieldConfig(providerConfig);
        return namespaceField ? [namespaceField] : [];
    }

    /**
     * Derives the Pinecone namespace for a source record from VectorIndex.ProviderConfig.
     *
     * Reads `providerConfig.namespaceField` — the name of the source-record field (or resolved
     * path key, see {@link GetSourceRecordFieldPaths}) whose value becomes the namespace
     * (e.g. `"OrganizationID"` → namespace `"org-uuid"`). The resolved namespace is returned as
     * `{ namespace: '<value>' }` so CreateRecords can route the vector without embedding org
     * data in the stored metadata.
     *
     * Fail-closed: when `namespaceField` IS configured but the record supplies no usable value,
     * this THROWS to reject the record rather than returning `{}` — an empty directive would
     * silently route the vector into the index's default namespace, breaching the tenant wall
     * namespacing exists to build. Pipelines treat the throw as a per-record failure and the
     * rest of the batch proceeds.
     */
    public override BuildProviderDirectives(
        sourceRecord: Record<string, unknown>,
        providerConfig: Record<string, unknown>,
    ): Record<string, unknown> {
        const namespaceField = this.resolveNamespaceFieldConfig(providerConfig);
        if (!namespaceField) {
            return {};
        }
        const value = sourceRecord[namespaceField];
        if (value == null || String(value).trim().length === 0) {
            throw new Error(`Pinecone namespaceField "${namespaceField}" is configured but this record has no value for it — refusing to write to the default namespace`);
        }
        return { namespace: String(value) };
    }

    /** The trimmed `namespaceField` config string, or undefined when not configured. */
    private resolveNamespaceFieldConfig(providerConfig: Record<string, unknown>): string | undefined {
        const nf = providerConfig['namespaceField'];
        return typeof nf === 'string' && nf.trim().length > 0 ? nf.trim() : undefined;
    }

    public async CreateRecord(params: VectorRecord, indexName?: string, providerConfig?: Record<string, unknown>): Promise<BaseResponse> {
        try{
            let records: VectorRecord[] = [params];
            let result = await this.CreateRecords(records, indexName, providerConfig);
            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            LogError("Error creating record", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    public async CreateRecords(records: VectorRecord[], indexName?: string, providerConfig?: Record<string, unknown>): Promise<BaseResponse> {
        try{
            const index: Index = this.GetIndex(indexName ? { id: indexName } : undefined).data;

            // Strip providerTemporaryDirectives before upserting — they are MJ-internal routing
            // hints that the Pinecone SDK does not accept and must not be stored.
            const stripped = records.map(({ providerTemporaryDirectives: _pd, ...r }) => r as VectorRecord);

            // Multi-namespace path: at least one record carries a per-record namespace
            // set by BuildProviderDirectives (e.g. { namespace: '<orgId>' }).
            const hasPerRecordNamespace = records.some(r => r.providerTemporaryDirectives?.['namespace'] != null);
            if (hasPerRecordNamespace) {
                const groups = new Map<string, VectorRecord[]>();
                for (let i = 0; i < records.length; i++) {
                    const ns = this.resolveNamespaceName(records[i].providerTemporaryDirectives, providerConfig);
                    const existing = groups.get(ns);
                    if (existing) { existing.push(stripped[i]); } else { groups.set(ns, [stripped[i]]); }
                }
                for (const [ns, groupRecords] of groups) {
                    const target = ns ? this.inNamespace(index, ns) : index;
                    await target.upsert(groupRecords);
                }
                return this.wrapSuccessResponse(null);
            }

            // Single-namespace path: use an explicit namespace from providerConfig,
            // or fall back to the index default (no namespace routing).
            const target = this.namespaceFor(index, undefined, providerConfig);
            const result = await target.upsert(stripped);
            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            // Return a FAILURE response — never a success with null data. Reporting success here
            // silently swallows real upsert errors (e.g. "Vector dimension 1536 does not match the
            // dimension of the index 512"), making the whole vectorization pipeline claim it worked.
            LogError("Error creating records", undefined, ex);
            return this.wrapFailureResponse(ex instanceof Error ? ex.message : String(ex));
        }
    }

    public async GetRecord(params: BaseRequestParams): Promise<BaseResponse> {
        try{
            let result = await this.GetRecords(params);
            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            LogError("Error getting record", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    public async GetRecords(params: BaseRequestParams): Promise<BaseResponse> {
        try{
            const index: Index = this.GetIndex(params).data;
            const dataObj = !Array.isArray(params.data) && params.data && typeof params.data === 'object'
                ? (params.data as Record<string, unknown>)
                : undefined;
            const dataProviderConfig = dataObj?.['providerConfig'] as Record<string, unknown> | undefined;
            const rawNamespace =
                params.providerConfig?.['namespace'] ??
                dataProviderConfig?.['namespace'] ??
                dataObj?.['namespace'];
            const namespace = typeof rawNamespace === 'string' && rawNamespace.length > 0
                ? rawNamespace
                : undefined;
            const target = namespace ? this.inNamespace(index, namespace) : index;
            const fetchInput = dataObj && Array.isArray(dataObj['ids'])
                ? (dataObj['ids'] as string[])
                : params.data;
            const fetchResult: FetchResponse = await target.fetch(fetchInput);
            return this.wrapSuccessResponse(fetchResult);
        }
        catch(ex){
            // Failure must report failure — returning a success response with null data swallows
            // the fetch error and makes callers believe the records were retrieved.
            LogError("Error getting records", undefined, ex);
            return this.wrapFailureResponse(ex instanceof Error ? ex.message : String(ex));
        }
    }

    /** Update one record, routed to its namespace like {@link CreateRecords}. */
    public async UpdateRecord(record: UpdateOptions, indexName?: string, providerConfig?: Record<string, unknown>): Promise<BaseResponse> {
        return this.UpdateRecords([record], indexName, providerConfig);
    }

    /**
     * Update records, one call each (Pinecone has no bulk update). Metadata without values updates
     * the metadata only and leaves the stored vector as is.
     */
    public async UpdateRecords(records: UpdateOptions | UpdateOptions[], indexName?: string, providerConfig?: Record<string, unknown>): Promise<BaseResponse> {
        try {
            const list = Array.isArray(records) ? records : [records];
            const index: Index = this.GetIndex(indexName ? { id: indexName } : undefined).data;
            for (const record of list) {
                const target = this.namespaceFor(index, record.providerTemporaryDirectives, providerConfig);
                // Directives are MJ-internal routing and must never reach the SDK.
                const { providerTemporaryDirectives: _pd, ...update } = record;
                if (update.values && update.values.length === 0) {
                    delete update.values;
                }
                if (!update.values && update.metadata === undefined && !update.sparseValues) {
                    continue;
                }
                await target.update(update as PineconeUpdateOptions);
            }
            return this.wrapSuccessResponse(null);
        }
        catch (ex) {
            LogError("Error updating records", undefined, ex);
            return this.wrapFailureResponse(ex instanceof Error ? ex.message : String(ex));
        }
    }

    /** Resolve the effective namespace name: per-record directive, then configured namespace, else empty string. */
    private resolveNamespaceName(directives?: Record<string, unknown>, providerConfig?: Record<string, unknown>): string {
        const perRecord = directives?.['namespace'];
        if (perRecord != null && String(perRecord).length > 0) {
            return String(perRecord);
        }
        const configured = providerConfig?.['namespace'];
        return typeof configured === 'string' && configured.length > 0 ? configured : '';
    }

    /** A record's namespace: its directive, then the configured namespace, then the index default. */
    private namespaceFor(index: Index, directives?: Record<string, unknown>, providerConfig?: Record<string, unknown>): Index {
        const ns = this.resolveNamespaceName(directives, providerConfig);
        return ns ? this.inNamespace(index, ns) : index;
    }

    public async DeleteRecord(record: VectorRecord, indexName?: string, providerConfig?: Record<string, unknown>): Promise<BaseResponse> {
        try{
            const index: Index = this.GetIndex(indexName ? { id: indexName } : undefined).data;
            // Pinecone deletes are namespace-scoped; an unrouted delete silently no-ops.
            const target = this.namespaceFor(index, record.providerTemporaryDirectives, providerConfig);
            const result = await target.deleteOne(record.id);
            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            LogError("Error deleting record", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    public async DeleteRecords(records: VectorRecord[], indexName?: string, providerConfig?: Record<string, unknown>): Promise<BaseResponse> {
        try{
            const index: Index = this.GetIndex(indexName ? { id: indexName } : undefined).data;

            // Multi-namespace path: mirror CreateRecords — group ids by the per-record namespace
            // set by BuildProviderDirectives and delete each group inside its own namespace.
            // Pinecone deletes are namespace-scoped and report success even for ids that don't
            // exist, so deleting namespaced vectors without routing silently removes nothing.
            const hasPerRecordNamespace = records.some(r => r.providerTemporaryDirectives?.['namespace'] != null);
            if (hasPerRecordNamespace) {
                const groups = new Map<string, string[]>();
                for (const record of records) {
                    const ns = this.resolveNamespaceName(record.providerTemporaryDirectives, providerConfig);
                    const existing = groups.get(ns);
                    if (existing) { existing.push(record.id); } else { groups.set(ns, [record.id]); }
                }
                for (const [ns, ids] of groups) {
                    const target = ns ? this.inNamespace(index, ns) : index;
                    await target.deleteMany(ids);
                }
                return this.wrapSuccessResponse(null);
            }

            // Single-namespace path: the index's configured namespace, as CreateRecords writes to.
            const IDMap: string[] = records.map((record: VectorRecord) => record.id);
            const result = await this.namespaceFor(index, undefined, providerConfig).deleteMany(IDMap);
            return this.wrapSuccessResponse(result);
        }
        catch(ex){
            LogError("Error deleting records", undefined, ex);
            return this.wrapFailureResponse(ex instanceof Error ? ex.message : String(ex));
        }
    }

    public async DeleteAllRecords(indexName: string, namespace?: string): Promise<BaseResponse> {
        try {
            const index: Index = this.GetIndex({ id: indexName }).data;
            if (namespace) {
                await this.inNamespace(index, namespace).deleteAll();
            } else {
                await index.deleteAll();
            }
            return this.wrapSuccessResponse(null);
        }
        catch(ex){
            LogError("Error deleting all records", undefined, ex);
            return this.wrapFailureResponse();
        }
    }

    public async ListVectorIDs(params: ListVectorIDsParams): Promise<ListVectorIDsResult> {
        try {
            const index = this.GetIndex({ id: params.IndexName }).data;
            const ns = params.Namespace ? this.inNamespace(index, params.Namespace) : index;

            const listParams: Record<string, unknown> = {
                limit: params.Limit ?? 100,
            };
            if (params.PaginationToken) {
                listParams['paginationToken'] = params.PaginationToken;
            }
            if (params.Prefix) {
                listParams['prefix'] = params.Prefix;
            }

            const result = await ns.listPaginated(listParams);
            const ids = (result.vectors ?? []).map((v: { id: string }) => v.id);

            return {
                IDs: ids,
                NextPaginationToken: result.pagination?.next,
            };
        } catch (ex) {
            LogError("Error listing vector IDs", undefined, ex);
            return { IDs: [] };
        }
    }

}
