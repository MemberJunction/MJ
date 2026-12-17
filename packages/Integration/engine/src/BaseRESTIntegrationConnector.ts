import { Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IndexByUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { MJCompanyIntegrationEntity, MJIntegrationObjectEntity, MJIntegrationObjectFieldEntity } from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { ComputeContentHash } from './ContentHash.js';
import type { ConnectorRunRecorder } from './ConnectorRunRecorder.js';
import { SerializeKeyValue } from './KeySerialization.js';
import { PK_STAT_MIN_ROWS_FOR_SIGNIFICANCE } from './StreamingDiscovery.js';
import {
    BaseIntegrationConnector,
    type ExternalObjectSchema,
    type ExternalFieldSchema,
    type FetchContext,
    type FetchBatchResult,
} from './BaseIntegrationConnector.js';
import type {
    ExternalRecord,
    WatermarkType,
    SourceSchemaInfo,
    SourceObjectInfo,
    SourceRelationshipInfo,
    IntrospectSchemaOptions,
    CreateRecordContext,
    UpdateRecordContext,
    DeleteRecordContext,
    GetRecordContext,
    CRUDResult,
} from './types.js';

// ─── REST-specific types ─────────────────────────────────────────────

/** Authentication context returned by Authenticate(). Concrete connectors extend this. */
export interface RESTAuthContext {
    /** Bearer or session token */
    Token?: string;
    /** Session ID for session-based APIs */
    SessionID?: string;
    /** When the auth token expires */
    ExpiresAt?: Date;
    /** Allow connector-specific auth properties */
    [key: string]: unknown;
}

/** Normalized HTTP response from MakeHTTPRequest() */
export interface RESTResponse {
    /** HTTP status code */
    Status: number;
    /** Parsed response body */
    Body: unknown;
    /** Response headers (lowercase keys) */
    Headers: Record<string, string>;
}

/** Pagination state extracted from a vendor response */
export interface PaginationState {
    /** Whether more pages remain */
    HasMore: boolean;
    /** Opaque cursor for cursor-based pagination */
    NextCursor?: string;
    /** Numeric offset for offset-based pagination */
    NextOffset?: number;
    /** Page number for page-based pagination */
    NextPage?: number;
    /** Total records reported by the API, if available */
    TotalRecords?: number;
}

/** Pagination type values matching MJIntegrationObjectEntity.PaginationType */
export type PaginationType = 'Cursor' | 'None' | 'Offset' | 'PageNumber';

/** Internal result from a paginated fetch loop */
interface PaginatedFetchResult {
    Records: Record<string, unknown>[];
    HasMore: boolean;
    NextPage?: number;
    NextOffset?: number;
    NextCursor?: string;
    /** Updated watermark (e.g. HTTP ETag) returned by the fetch, when applicable. */
    NewWatermarkValue?: string;
    /** Watermark type to persist alongside {@link NewWatermarkValue} (e.g. `'ChangeToken'` for HTTP ETags). */
    NewWatermarkType?: WatermarkType;
    /** The object's total as the API last stated it (`PaginationState.TotalRecords`); absent when it never said. */
    TotalRecords?: number;
}

/** One template variable resolved to its parent IntegrationObject + FK field. */
interface ResolvedTemplateVar {
    /** The `{var}` placeholder name as it appears in APIPath. */
    templateVar: string;
    /** The field name to tag fetched child records with (the resolved parent ID). */
    fkFieldName: string;
    /** The parent IntegrationObject this var resolves to. */
    parentObjectID: string;
}

/** Maximum number of pages to fetch before stopping (safety limit to prevent infinite loops) */

// ─── BaseRESTIntegrationConnector ────────────────────────────────────

/**
 * Abstract base class for REST API integration connectors.
 *
 * Implements the generic REST sync pattern: reads IntegrationObject/Field
 * metadata from the MJ database, handles pagination, template variable
 * resolution (per-parent iteration), and converts raw API responses to
 * ExternalRecord format.
 *
 * Concrete connectors (YourMembership, Salesforce, HubSpot, etc.) extend
 * this class and implement only auth, HTTP transport, and response normalization.
 */
export abstract class BaseRESTIntegrationConnector extends BaseIntegrationConnector {

    // ── Abstract methods concrete connectors must implement ──────────

    /**
     * Authenticate with the external system and return an auth context.
     * Called once per FetchChanges invocation; the returned context is
     * passed to BuildHeaders and MakeHTTPRequest for every request.
     */
    protected abstract Authenticate(
        companyIntegration: MJCompanyIntegrationEntity,
        contextUser: UserInfo
    ): Promise<RESTAuthContext>;

    /**
     * Build HTTP headers for an API request, including auth headers.
     * Called before every HTTP request.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected abstract BuildHeaders(
        auth: RESTAuthContext
    ): Record<string, string>;

    /**
     * Execute an HTTP request. The concrete connector owns the transport
     * layer (fetch, axios, got, etc.).
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected abstract MakeHTTPRequest(
        auth: RESTAuthContext,
        url: string,
        method: string,
        headers: Record<string, string>,
        body?: unknown
    ): Promise<RESTResponse>;

    private runRecorder: ConnectorRunRecorder | null = null;
    private lastFailedRequest: string | null = null;

    /**
     * Records every later HTTP call of this connector in the given recorder.
     * A call is counted as a retry when the same method and URL failed immediately before it.
     * A call that throws is recorded with status 0.
     */
    public AttachRunRecorder(recorder: ConnectorRunRecorder): void {
        if (!this.runRecorder) this.recordTransportCalls();
        this.runRecorder = recorder;
    }

    /** Replaces MakeHTTPRequest on this instance with a version that reports each call. */
    private recordTransportCalls(): void {
        const send = this.MakeHTTPRequest.bind(this);
        this.MakeHTTPRequest = async (auth, url, method, headers, body) => {
            const request = `${method} ${url}`;
            const isRetry = this.lastFailedRequest === request;
            const startedAt = Date.now();
            let status = 0;
            let retryAfterSeen = false;
            try {
                const response = await send(auth, url, method, headers, body);
                status = response.Status;
                retryAfterSeen = response.Headers?.['retry-after'] !== undefined;
                return response;
            } finally {
                this.lastFailedRequest = status === 0 || status >= 400 ? request : null;
                this.runRecorder?.RecordHTTPCall({
                    Status: status,
                    DurationMs: Date.now() - startedAt,
                    IsRetry: isRetry,
                    RetryAfterSeen: retryAfterSeen,
                });
            }
        };
    }

    /**
     * Extract the data array from the vendor-specific response envelope.
     * @param rawBody - The parsed response body
     * @param responseDataKey - The key to extract data from, or null for root-level arrays
     * @returns Array of raw record objects
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected abstract NormalizeResponse(
        rawBody: unknown,
        responseDataKey: string | null
    ): Record<string, unknown>[];

    /**
     * Extract pagination state from the vendor-specific response.
     * @param rawBody - The parsed response body
     * @param paginationType - The pagination strategy for this object
     * @param currentPage - Current page number (1-based)
     * @param currentOffset - Current record offset
     * @param pageSize - Page size used in the request
     * @returns Pagination state indicating whether more data is available
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected abstract ExtractPaginationInfo(
        rawBody: unknown,
        paginationType: PaginationType,
        currentPage: number,
        currentOffset: number,
        pageSize: number
    ): PaginationState;

    /**
     * Get the base URL for API requests (e.g., "https://api.example.com/v1").
     * Combined with the object's APIPath to form the full request URL.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected abstract GetBaseURL(
        companyIntegration: MJCompanyIntegrationEntity,
        auth: RESTAuthContext
    ): string;

    /**
     * Optional per-record CUSTOMIZATION hook called between NormalizeResponse
     * (vendor envelope-stripping) and ToExternalRecord (composite-PK assembly).
     *
     * Distinct from NormalizeResponse — that strips the vendor's response envelope
     * to expose individual records. This hook is for vendor-specific record-level
     * customization the standard pipeline shouldn't carry: nested-field flattening,
     * empty-string→null coercion for date columns, computed fields, removing vendor
     * metadata blobs (e.g. Salesforce 'attributes'), etc.
     *
     * Default is identity (no transform). Override only when a concrete connector
     * needs vendor-specific shape changes.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected TransformRecord(
        raw: Record<string, unknown>,
        _obj: MJIntegrationObjectEntity,
        _fields: MJIntegrationObjectFieldEntity[]
    ): Record<string, unknown> {
        return raw;
    }

    /**
     * Source keys a connector DELIBERATELY removes in its {@link TransformRecord} override
     * (vendor noise, a flattened parent blob, a nested child collection emitted as its own object).
     * These are the only sanctioned drops — excluded from the {@link applyTransformPreservingKeys}
     * re-add. Default: none. Override per-object to declare intentional removals.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected ExcludedSourceKeys(_objectName: string): string[] {
        return [];
    }

    /**
     * Runs {@link TransformRecord}, then RE-ADDS any source key the transform dropped (present in
     * `raw`, absent from the output) unless declared in {@link ExcludedSourceKeys}. This makes the
     * base-fetch path structurally full-record (§0 forward-compat contract): a TransformRecord
     * override may reshape/coerce but cannot SILENTLY drop a source key from `ExternalRecord.Fields`,
     * so the framework's custom-column capture sees everything the source returned. The default
     * identity transform returns `raw` unchanged → fast-path no-op (zero overhead, zero behavior
     * change for connectors that don't override TransformRecord).
     */
    protected applyTransformPreservingKeys(
        raw: Record<string, unknown>,
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[]
    ): Record<string, unknown> {
        const transformed = this.TransformRecord(raw, obj, fields);
        if (transformed === raw) return raw; // identity (default) — nothing dropped
        const excluded = new Set(this.ExcludedSourceKeys(obj.Name));
        const out: Record<string, unknown> = { ...transformed };
        for (const key of Object.keys(raw)) {
            if (key in out || excluded.has(key)) continue;
            out[key] = raw[key]; // re-add a key the transform dropped but did not exclude
        }
        return out;
    }

    // ── BaseIntegrationConnector implementations ─────────────────────

    /**
     * Discovers available objects from the IntegrationEngineBase cache.
     */
    public async DiscoverObjects(
        companyIntegration: MJCompanyIntegrationEntity,
        _contextUser: UserInfo
    ): Promise<ExternalObjectSchema[]> {
        const objects = IntegrationEngineBase.Instance.GetActiveIntegrationObjects(
            companyIntegration.IntegrationID
        );

        return objects.map(obj => ({
            ID: obj.ID,
            Name: obj.Name,
            Label: obj.DisplayName ?? obj.Name,
            Description: obj.Description ?? undefined,
            SupportsIncrementalSync: obj.SupportsIncrementalSync,
            SupportsWrite: obj.SupportsWrite,
        }));
    }

    /**
     * Discovers fields for a specific object from the IntegrationEngineBase cache.
     */
    public async DiscoverFields(
        companyIntegration: MJCompanyIntegrationEntity,
        objectName: string,
        _contextUser: UserInfo
    ): Promise<ExternalFieldSchema[]> {
        const obj = this.GetCachedObject(companyIntegration.IntegrationID, objectName);
        const fields = this.GetCachedFields(obj.ID);

        return fields.map(f => this.fieldEntityToSchema(f));
    }

    /**
     * Builds SourceSchemaInfo from IntegrationEngineBase cached metadata.
     * Provides richer metadata than the base class implementation, including
     * FK relationships derived from RelatedIntegrationObjectID.
     */
    public async IntrospectSchema(
        companyIntegration: MJCompanyIntegrationEntity,
        _contextUser: UserInfo,
        options?: IntrospectSchemaOptions
    ): Promise<SourceSchemaInfo> {
        const integrationID = companyIntegration.IntegrationID;
        const objects = IntegrationEngineBase.Instance.GetActiveIntegrationObjects(integrationID);
        // §7 — CACHE-DRIVEN IntrospectSchema (re-reads persisted ACTIVE metadata, not a live source
        // enumeration): NEVER authoritative for deactivation — it can only return what is already Active.
        // A REST connector doing genuine live full-gamut discovery must override IntrospectSchema +
        // DiscoveryIsAuthoritative itself.
        //
        // OnObject lets the CALLER take each object as it is built and this method then drop it, so
        // peak memory is one object instead of the whole catalog. No handler → accumulate and return,
        // exactly as before. This override used to declare no options parameter at all, so anything a
        // caller passed was silently ignored.
        const onObject = options?.OnObject;
        const result: SourceSchemaInfo = { Objects: [], IsAuthoritative: false, Streamed: !!onObject };

        const objectsByID = IndexByUUID(objects);
        for (const obj of objects) {
            const fields = this.GetCachedFields(obj.ID);
            const sourceObject = this.buildSourceObjectInfo(obj, fields, objectsByID);
            if (onObject) {
                await onObject(sourceObject);
                continue; // deliberately NOT retained — that is the entire point
            }
            result.Objects.push(sourceObject);
        }

        return result;
    }

    /**
     * Fetches records from the external REST API using metadata-driven configuration.
     * Handles both flat endpoints and template-variable (per-parent) endpoints.
     */
    public async FetchChanges(ctx: FetchContext): Promise<FetchBatchResult> {
        const obj = this.GetCachedObject(ctx.CompanyIntegration.IntegrationID, ctx.ObjectName);
        const fields = this.GetCachedFields(obj.ID);
        const auth = await this.Authenticate(ctx.CompanyIntegration, ctx.ContextUser);
        const baseURL = this.GetBaseURL(ctx.CompanyIntegration, auth);

        const templateVars = this.detectTemplateVars(obj.APIPath);

        if (templateVars.length > 0) {
            return this.fetchWithTemplateVars(auth, baseURL, obj, fields, templateVars, ctx);
        }

        return this.fetchFlat(auth, baseURL, obj, fields, ctx);
    }

    // ── Generic metadata-driven CRUD ─────────────────────────────────
    //
    // These implementations read per-operation columns from IntegrationObject
    // (CreateAPIPath/Method/BodyShape/BodyKey/IDLocation, Update*, Delete*) and
    // execute generically. Concrete connectors should only override when the API
    // is genuinely idiosyncratic (multi-step writes, custom body envelopes that
    // don't fit flat/wrapped, etc.) — the metadata-driven path handles the
    // common case for ~all REST connectors and removes the duplicate write logic
    // that previously lived in every concrete class.
    //
    // Null-capability honesty: if a metadata column is null, the corresponding
    // verb is NOT supported via the generic path. SupportsCreate/Update/Delete
    // capability getters on BaseIntegrationConnector should be overridden to
    // reflect the actual column population.

    /** Generic create: reads CreateAPIPath/Method/BodyShape/BodyKey/IDLocation from the IO row. */
    public override async CreateRecord(ctx: CreateRecordContext): Promise<CRUDResult> {
        const ci = ctx.CompanyIntegration as MJCompanyIntegrationEntity;
        const contextUser = ctx.ContextUser as UserInfo;
        const obj = this.GetCachedObject(ci.IntegrationID, ctx.ObjectName);
        if (!obj.CreateAPIPath || !obj.CreateMethod) {
            throw new Error(
                `CreateRecord not supported for "${ctx.ObjectName}": ` +
                `CreateAPIPath / CreateMethod not configured on IntegrationObject. ` +
                `Either populate metadata or override CreateRecord in the concrete connector.`
            );
        }
        const auth = await this.Authenticate(ci, contextUser);
        const baseURL = this.GetBaseURL(ci, auth);
        const headers = this.BuildHeaders(auth);
        const url = this.buildFullURL(baseURL, obj.CreateAPIPath);
        const body = this.BuildOperationBody(ctx.Attributes, obj.CreateBodyShape, obj.CreateBodyKey);
        const response = await this.MakeHTTPRequest(auth, url, obj.CreateMethod, headers, body);
        if (response.Status >= 200 && response.Status < 300) {
            const externalID = this.ExtractIDFromResponse(response, obj.CreateIDLocation);
            return this.BuildCreatedResult(externalID, response.Status, ctx.ObjectName);
        }
        return {
            Success: false,
            StatusCode: response.Status,
            ErrorMessage: this.ExtractErrorMessage(response) ?? `HTTP ${response.Status} on create`,
        };
    }

    /** Generic update: reads UpdateAPIPath/Method/BodyShape/BodyKey/IDLocation from the IO row. */
    public override async UpdateRecord(ctx: UpdateRecordContext): Promise<CRUDResult> {
        const ci = ctx.CompanyIntegration as MJCompanyIntegrationEntity;
        const contextUser = ctx.ContextUser as UserInfo;
        const obj = this.GetCachedObject(ci.IntegrationID, ctx.ObjectName);
        if (!obj.UpdateAPIPath || !obj.UpdateMethod) {
            throw new Error(
                `UpdateRecord not supported for "${ctx.ObjectName}": ` +
                `UpdateAPIPath / UpdateMethod not configured on IntegrationObject.`
            );
        }
        const auth = await this.Authenticate(ci, contextUser);
        const baseURL = this.GetBaseURL(ci, auth);
        const headers = this.BuildHeaders(auth);
        const url = this.buildFullURL(
            baseURL,
            this.SubstituteIDInPath(obj.UpdateAPIPath, ctx.ExternalID, obj.UpdateIDLocation)
        );
        const body = this.BuildOperationBody(ctx.Attributes, obj.UpdateBodyShape, obj.UpdateBodyKey);
        const response = await this.MakeHTTPRequest(auth, url, obj.UpdateMethod, headers, body);
        if (response.Status >= 200 && response.Status < 300) {
            return { Success: true, StatusCode: response.Status, ExternalID: ctx.ExternalID };
        }
        return {
            Success: false,
            StatusCode: response.Status,
            ErrorMessage: this.ExtractErrorMessage(response) ?? `HTTP ${response.Status} on update`,
        };
    }

    /** Generic delete: reads DeleteAPIPath/DeleteMethod/DeleteIDLocation from the IO row. */
    public override async DeleteRecord(ctx: DeleteRecordContext): Promise<CRUDResult> {
        const ci = ctx.CompanyIntegration as MJCompanyIntegrationEntity;
        const contextUser = ctx.ContextUser as UserInfo;
        const obj = this.GetCachedObject(ci.IntegrationID, ctx.ObjectName);
        if (!obj.DeleteAPIPath || !obj.DeleteMethod) {
            throw new Error(
                `DeleteRecord not supported for "${ctx.ObjectName}": ` +
                `DeleteAPIPath / DeleteMethod not configured on IntegrationObject.`
            );
        }
        const auth = await this.Authenticate(ci, contextUser);
        const baseURL = this.GetBaseURL(ci, auth);
        const headers = this.BuildHeaders(auth);
        const url = this.buildFullURL(
            baseURL,
            this.SubstituteIDInPath(obj.DeleteAPIPath, ctx.ExternalID, obj.DeleteIDLocation)
        );
        const response = await this.MakeHTTPRequest(auth, url, obj.DeleteMethod, headers);
        if (response.Status >= 200 && response.Status < 300) {
            return { Success: true, StatusCode: response.Status, ExternalID: ctx.ExternalID };
        }
        return {
            Success: false,
            StatusCode: response.Status,
            ErrorMessage: this.ExtractErrorMessage(response) ?? `HTTP ${response.Status} on delete`,
        };
    }

    /** Generic get-one: hits APIPath/{ID} via GET. Override if API uses non-standard get shape. */
    public override async GetRecord(ctx: GetRecordContext): Promise<ExternalRecord | null> {
        const ci = ctx.CompanyIntegration as MJCompanyIntegrationEntity;
        const contextUser = ctx.ContextUser as UserInfo;
        const obj = this.GetCachedObject(ci.IntegrationID, ctx.ObjectName);
        const fields = this.GetCachedFields(obj.ID);
        const auth = await this.Authenticate(ci, contextUser);
        const baseURL = this.GetBaseURL(ci, auth);
        const headers = this.BuildHeaders(auth);
        // Reuse UpdateAPIPath when present (typically same as get-one path); fall back to APIPath + /{id}
        const getPath = obj.UpdateAPIPath
            ? this.SubstituteIDInPath(obj.UpdateAPIPath, ctx.ExternalID, obj.UpdateIDLocation)
            : `${obj.APIPath.replace(/\/+$/, '')}/${encodeURIComponent(ctx.ExternalID)}`;
        const url = this.buildFullURL(baseURL, getPath);
        const response = await this.MakeHTTPRequest(auth, url, 'GET', headers);
        if (response.Status === 404) return null;
        if (response.Status < 200 || response.Status >= 300) {
            throw new Error(
                `GetRecord failed for "${ctx.ObjectName}" id "${ctx.ExternalID}": HTTP ${response.Status}`
            );
        }
        const records = this.NormalizeResponse(response.Body, obj.ResponseDataKey);
        if (records.length === 0) return null;
        const transformed = this.applyTransformPreservingKeys(records[0], obj, fields);
        return this.toExternalRecord(transformed, ctx.ObjectName, this.findPrimaryKeyFieldNames(fields));
    }

    // ── CRUD helpers ─────────────────────────────────────────────────

    /**
     * Build the operation request body per BodyShape:
     *  - 'flat'    → body = attributes verbatim
     *  - 'wrapped' → body = { [BodyKey]: attributes }
     *  - 'literal' → connector should have overridden the operation; fall back to flat as safety net
     *  - null      → default to flat (most common shape)
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected BuildOperationBody(
        attributes: Record<string, unknown>,
        bodyShape: string | null,
        bodyKey: string | null
    ): unknown {
        if (bodyShape === 'wrapped' && bodyKey) {
            return { [bodyKey]: attributes };
        }
        return attributes;
    }

    /**
     * Substitute the ExternalID into a URL path template at runtime. Path templates
     * may use {ID}, {id}, or {ExternalID} as the placeholder; for symmetry with
     * FetchChanges template-var handling, any unsubstituted {var} in the template
     * is left in place (caller's responsibility to ensure consistency).
     *
     * For IDLocation='body' or 'header' the ID is not substituted into the path
     * (caller must handle separately); we just return the raw path.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected SubstituteIDInPath(
        path: string,
        externalID: string,
        idLocation: string | null
    ): string {
        if (idLocation && idLocation !== 'path') return path;
        const encoded = encodeURIComponent(externalID);
        return path
            .replace(/\{ID\}/g, encoded)
            .replace(/\{id\}/g, encoded)
            .replace(/\{ExternalID\}/g, encoded);
    }

    /** Best-effort error message extraction from a vendor response. Override for vendor-specific shapes. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected ExtractErrorMessage(response: RESTResponse): string | undefined {
        if (!response.Body || typeof response.Body !== 'object') return undefined;
        const b = response.Body as Record<string, unknown>;
        if (typeof b.message === 'string') return b.message;
        if (typeof b.error === 'string') return b.error;
        if (b.errors && Array.isArray(b.errors) && b.errors.length > 0) {
            return JSON.stringify(b.errors);
        }
        return undefined;
    }

    /** Extract the new record's external ID from a create response per IDLocation. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected ExtractIDFromResponse(response: RESTResponse, idLocation: string | null): string | undefined {
        // Default: parse from response body — most APIs return the new object with its ID at root
        if (!idLocation || idLocation === 'body') {
            if (response.Body && typeof response.Body === 'object') {
                const b = response.Body as Record<string, unknown>;
                // Try common ID field names; concrete connectors can override for vendor-specific shapes
                for (const k of ['id', 'ID', 'Id', 'externalID', 'ExternalID']) {
                    if (typeof b[k] === 'string' || typeof b[k] === 'number') return String(b[k]);
                }
            }
            return undefined;
        }
        if (idLocation === 'header') {
            // Location header is the most common; concrete connectors override for non-standard headers
            const loc = response.Headers?.['location'] ?? response.Headers?.['Location'];
            if (typeof loc === 'string') {
                const m = loc.match(/[/=]([^/?&#]+)$/);
                return m ? m[1] : loc;
            }
            return undefined;
        }
        return undefined;
    }

    // ── Flat fetch (no template variables) ───────────────────────────

    /**
     * Fetches records from a flat endpoint (no template variable substitution).
     */
    private async fetchFlat(
        auth: RESTAuthContext,
        baseURL: string,
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[],
        ctx: FetchContext
    ): Promise<FetchBatchResult> {
        const fullPath = this.buildFullURL(baseURL, obj.APIPath);
        const result = await this.fetchWithPagination(auth, fullPath, obj, ctx);
        const pkFieldNames = this.findPrimaryKeyFieldNames(fields);

        return {
            Records: result.Records.map(r => this.toExternalRecord(
                this.applyTransformPreservingKeys(r, obj, fields),
                ctx.ObjectName,
                pkFieldNames
            )),
            HasMore: result.HasMore,
            NextPage: result.NextPage,
            NextOffset: result.NextOffset,
            NextCursor: result.NextCursor,
            ...(result.NewWatermarkValue !== undefined ? { NewWatermarkValue: result.NewWatermarkValue } : {}),
            ...(result.NewWatermarkType !== undefined ? { NewWatermarkType: result.NewWatermarkType } : {}),
            // Carried out so the engine can check a clean scan against it (FETCH_SHORT_OF_SOURCE_TOTAL).
            // Flat endpoints only: a per-parent fetch's total counts one parent's children, not the object.
            SourceTotalRecords: result.TotalRecords,
        };
    }

    // ── Per-parent fetch (template variables) ────────────────────────

    /**
     * Fetches records from a template-variable endpoint, generalized to MULTI-LEVEL
     * (nested / chained) paths such as `/orgs/{OrgID}/depts/{DeptID}/employees`.
     *
     * Each `{var}` is resolved to a parent IntegrationObject; the engine then walks the
     * FK dependency graph in path order (outermost first), loading each level's parent
     * IDs — filtered by the OUTER parent via FK when one links them (true nested
     * semantics, avoids a cartesian 404 storm), or unfiltered when the vars are
     * independent — substituting them into the path until it is flat, then fetching.
     * This is the connector-side realization of the topological traversal the engine
     * already uses for sync ORDER. A single-var path behaves exactly as before.
     */
    private async fetchWithTemplateVars(
        auth: RESTAuthContext,
        baseURL: string,
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[],
        templateVars: string[],
        ctx: FetchContext
    ): Promise<FetchBatchResult> {
        const resolutions: ResolvedTemplateVar[] = [];
        const seenParents = new Set<string>();
        for (const tVar of templateVars) {
            const info = this.resolveParentForVar(obj, fields, tVar, ctx.CompanyIntegration.IntegrationID);
            if (!info) {
                return { Records: [], HasMore: false, Warnings: [{
                    Code: 'PARENT_UNRESOLVED',
                    Message: `"${obj.Name}": template variable {${tVar}} could not be resolved to a parent object — declare Configuration.parentObjectName (deploy-safe by-name) or an unambiguous FK.`,
                    Data: { object: obj.Name, templateVar: tVar },
                }] };
            }
            // Cycle guard: a parent chain that revisits an object is a metadata error —
            // name the offending edge instead of looping forever.
            if (seenParents.has(info.parentObjectID)) {
                return { Records: [], HasMore: false, Warnings: [{
                    Code: 'PARENT_CYCLE',
                    Message: `"${obj.Name}": template-var dependency cycle at {${tVar}} → a parent object already present in the chain.`,
                    Data: { object: obj.Name, templateVar: tVar },
                }] };
            }
            seenParents.add(info.parentObjectID);
            resolutions.push(info);
        }

        const pkFieldNames = this.findPrimaryKeyFieldNames(fields);

        // ── TOP-LEVEL parent iteration: RESUMABLE + BOUNDED-BATCH + CONCURRENT + ADAPTIVELY RATE-LIMITED ──
        // A second-layer object fires one request PER PARENT. Doing that for all parents in a single
        // FetchChanges call (a) blows the engine's per-call op-timeout once there are many parents, and
        // (b) was previously sequential + fixed-self-throttled — defeating concurrency and ignoring 429
        // back-off. Instead: process a BOUNDED batch of parents per call (keyset-resumable via
        // AfterKeyValue, so the engine loops to completion), fetch them CONCURRENTLY up to the engine's
        // MaxConcurrency, and gate each on the engine's adaptive AIMD bucket (RateLimitAcquire/Report).
        const top = resolutions[0];
        // Sync path only: parent IDs come from the SYNCED DB. Discovery-time sampling of a template-var
        // child no longer routes through here — the REST DiscoverySampleRecordStream override drives it via
        // StreamRecordsForDiscovery (which fetches parents live), so FetchWithTemplateVars is sync-exclusive
        // and an unsynced parent correctly yields ZERO_PARENTS ("sync the parent first").
        const allParentIDs = this.sortIdsStable(await this.loadParentIDs(top.parentObjectID, ctx.ContextUser, [], obj, ctx));
        if (allParentIDs.length === 0) {
            const parentObj = IntegrationEngineBase.Instance.GetIntegrationObjectByID(top.parentObjectID);
            return { Records: [], HasMore: false, Warnings: [{
                Code: 'ZERO_PARENTS',
                Message: `"${obj.Name}": no "${parentObj?.Name ?? top.parentObjectID}" parent records available to iterate {${top.templateVar}} over — sync the parent first (check DAG order/priority).`,
                Data: { object: obj.Name, parentObject: parentObj?.Name, templateVar: top.templateVar },
            }] };
        }
        const after = ctx.AfterKeyValue ?? null;
        const remaining = after != null ? allParentIDs.filter(id => this.compareIds(id, after) > 0) : allParentIDs;
        const batchParents = remaining.slice(0, Math.max(1, this.TemplateVarParentBatchSize()));

        const out: ExternalRecord[] = [];
        await this.runBounded(batchParents, Math.max(1, ctx.MaxConcurrency ?? 1), async (parentID) => {
            if (ctx.RateLimitAcquire) await ctx.RateLimitAcquire();   // adaptive token (replaces fixed self-throttle)
            const nextPath = this.substituteTemplateVars(obj.APIPath, top.templateVar, parentID);
            const nextTags: Record<string, string> = { [top.fkFieldName]: parentID };
            const sub: ExternalRecord[] = [];
            try {
                await this.descendTemplateVars(
                    auth, baseURL, obj, fields, resolutions, 1, nextPath, nextTags,
                    [{ objectID: top.parentObjectID, idValue: parentID }], ctx, pkFieldNames, sub
                );
                ctx.RateLimitReport?.();          // clean fetch → ramp the adaptive rate up
            } catch (e) {
                ctx.RateLimitReport?.(e);         // 429 → back off (engine honors Retry-After)
                throw e;
            }
            for (const r of sub) out.push(r);     // single-threaded async: append between awaits is safe
        });

        const hasMore = remaining.length > batchParents.length;
        return { Records: out, HasMore: hasMore, NextAfterKeyValue: hasMore ? batchParents[batchParents.length - 1] : undefined };
    }

    /**
     * Per-call cap on how many PARENTS a parent-iterated object processes before yielding a resumable
     * batch (the engine loops on HasMore). Kept conservative so a single FetchChanges call fits the
     * engine's op-timeout even at a slow initial adaptive rate; the AIMD bucket ramps up over batches.
     * Override in a concrete connector if a vendor tolerates larger per-call parent runs.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected TemplateVarParentBatchSize(): number {
        return 10;
    }

    /**
     * DISCOVERY-ONLY: last-resort SAFETY bound on the recursion depth for multi-level template chains (a
     * parent that is itself a template-var child), so a malformed metadata cycle cannot loop unboundedly.
     * This is only the fallback when the consumer sets no `discoverySampleMaxDepth` in Configuration and
     * no env override is present — the consumer decides the real value. A recursion cap MUST have some
     * bound, so a conservative default remains here; override the getter to change the fallback.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected DiscoverySampleMaxDepth(): number {
        return 4;
    }

    /**
     * DISCOVERY-ONLY: how many rows of a KEYLESS parent to read before classifying its key.
     *
     * Only reached when a parent declares no primary key — with a declared one nothing is buffered
     * and the chain stays lazy. The default is the value-statistic classifier's own significance
     * floor: below it the classifier abstains, above it more rows change no verdict, and every row
     * here is a fetch that recurses up the whole dependency chain.
     *
     * Overridable the same way every other discovery bound is — per-connection `Configuration`
     * (`discoveryParentKeySampleRows`), then `MJ_INTEGRATION_DISCOVERY_PARENT_KEY_SAMPLE_ROWS`,
     * then this getter. Bounded above by the per-table sample target, so lowering that lowers this
     * too and the two can never disagree in the direction that matters.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected DiscoveryParentKeySampleRows(): number {
        return PK_STAT_MIN_ROWS_FOR_SIGNIFICANCE;
    }

    /**
     * REST override (§sample-discover): a SINGLE-template-var CHILD is sampled with the recursive,
     * record-constrained {@link StreamRecordsForDiscovery}. Flat objects fall back to the generic
     * FetchChanges loop; MULTI-var (composition) children are deferred — {@link StreamRecordsForDiscovery}
     * adjourns them (declared-only until first sync) rather than fire malformed URLs.
     */
    protected override async *DiscoverySampleRecordStream(
        companyIntegration: MJCompanyIntegrationEntity,
        objectName: string,
        contextUser: UserInfo,
        batchSize: number,
        maxRecords: number,
        deadlineMs?: number,
        watchKey?: string,
    ): AsyncGenerator<Record<string, unknown>> {
        // A RUNTIME-DISCOVERED object has NO IntegrationObject row yet — sampling is what decides
        // the row's contents, so it necessarily runs BEFORE the row is persisted. `GetCachedObject`
        // is documented to THROW when the object is not in the engine's cache, and that throw fired
        // here, on the first line, before the connector was ever consulted.
        //
        // The blast radius is exactly the objects discovery exists to learn: the whole sampling
        // chain ran with zero records for them, so no statistical primary key and no observed column
        // widths — the object was then persisted from the catalog's guesses alone.
        //
        // A missing row only disqualifies the record-constrained sampler BELOW, which needs
        // `obj.APIPath` to detect template vars and `obj.ID` to walk parents. The generic
        // FetchChanges loop in the base needs neither: it hands routing to the connector, which owns
        // first contact with an object the catalog has never seen. So a missing row routes to the
        // fallback rather than aborting the sample.
        let obj: MJIntegrationObjectEntity | null = null;
        try {
            obj = this.GetCachedObject(companyIntegration.IntegrationID, objectName);
        } catch {
            /* Not persisted yet. Not an error here — the fallback below needs no row. */
        }
        if (!obj || this.detectTemplateVars(obj.APIPath).length === 0) {
            // FORWARD THE DEADLINE. Dropping it here silently un-bounds every REST connector that
            // lands on this fallback — which is every connector expressing parent scope as
            // CONFIGURATION rather than as URL template vars.
            //
            // The record-constrained sampler below is gated on template vars, so a connector like
            // Totara (parent scope declared via `Configuration.parentScope` + a wsfunction, no vars
            // in its APIPath) never qualifies for it and arrives here instead. Without the deadline
            // the base builds a FetchContext carrying no discovery marker at all, the connector
            // cannot tell a sample from a sync, and one FetchChanges call walks every parent.
            // Live 2026-08-12: 28 minutes inside a single call, returning rows=0.
            yield* super.DiscoverySampleRecordStream(
                companyIntegration, objectName, contextUser, batchSize, maxRecords, deadlineMs, watchKey,
            );
            return;
        }
        let yielded = 0;
        for await (const rec of this.streamRecordsForDiscovery(companyIntegration, obj.ID, contextUser, maxRecords, 0)) {
            yield rec.Fields;
            if (++yielded >= maxRecords) return;
        }
    }

    /**
     * DISCOVERY-ONLY recursive lazy sampler. Yields records of `objectID` for field/PK analysis by
     * STREAMING — never bulk. A top-level object paginates its endpoint directly. A template-var CHILD
     * streams its PARENT (recursively, via this same routine), classifies the parent's key from a
     * significance-sized slice of the parent's rows (declared PK → value-statistic classifier → adjourn
     * — never a guessed name), and fetches children under parent rows until the child has `target`.
     *
     * Parents are pulled ON DEMAND, so the leaf's `target` is the only bound and it propagates up the
     * whole chain. The single exception is a parent that declares no key: it cannot be descended into
     * until its key is known, so a bounded slice of its rows is read first. That slice is sized by
     * {@link DiscoveryParentKeySampleRows} — per-connection Configuration, then env, then the
     * classifier's own significance floor — and is capped by the leaf's target so it can never
     * exceed the per-table sample size.
     *
     * Record-constrained (unlike sync, which walks ALL rows via the DAG): a million-row ancestor is
     * streamed and cut off early. Pure HTTP — no SQL, dialect-agnostic.
     */
    private async *streamRecordsForDiscovery(
        companyIntegration: MJCompanyIntegrationEntity,
        objectID: string,
        contextUser: UserInfo,
        target: number,
        depth: number,
    ): AsyncGenerator<ExternalRecord> {
        const maxDepth = this.readDiscoveryConfig(companyIntegration)
            .int('discoverySampleMaxDepth', 'MJ_INTEGRATION_DISCOVERY_SAMPLE_MAX_DEPTH', this.DiscoverySampleMaxDepth());
        if (depth > maxDepth) return;
        const obj = IntegrationEngineBase.Instance.GetIntegrationObjectByID(objectID);
        if (!obj) return;
        const fields = this.GetCachedFields(obj.ID);
        const auth = await this.Authenticate(companyIntegration, contextUser);
        const baseURL = this.GetBaseURL(companyIntegration, auth);
        const templateVars = this.detectTemplateVars(obj.APIPath);
        const pkFieldNames = this.findPrimaryKeyFieldNames(fields);

        // TOP-LEVEL: paginate the flat endpoint lazily; the caller stops pulling at its own target.
        if (templateVars.length === 0) {
            let pageCtx: FetchContext = { CompanyIntegration: companyIntegration, ObjectName: obj.Name, WatermarkValue: null, BatchSize: target, ContextUser: contextUser };
            for (let guard = 0; guard < 100_000; guard++) {
                const batch = await this.fetchFlat(auth, baseURL, obj, fields, pageCtx);
                for (const rec of batch.Records) yield rec;
                if (!batch.HasMore) return;
                pageCtx = { ...pageCtx, CurrentPage: batch.NextPage, CurrentOffset: batch.NextOffset, CurrentCursor: batch.NextCursor };
            }
            return;
        }

        // MULTI-VAR (composition) child: sampleable exactly when ONE parent's records can supply a
        // value for EVERY var. Real multi-var paths are overwhelmingly NESTED — /campaigns/{cid}/
        // funds/{fid}/gifts, where funds is itself a child of campaigns — and a streamed `funds`
        // record already carries BOTH ids: its own natively, its ancestor's tagged on by this very
        // routine one level down. Streaming that innermost parent therefore yields complete,
        // data-proven var tuples; no combination is ever fabricated, so no malformed URL is ever
        // fired (rkihm-BC #3049's constraint holds — we never substitute a partial set).
        //
        // GENUINELY independent parents (/a/{aId}/b/{bId}/d where neither A nor B knows the other)
        // stay adjourned: valid (aId,bId) pairs are unknowable without data that carries both, and
        // guessing pairs IS the malformed-request bug. Such a child falls back to declared-only
        // fields, caught at first real sync via FetchWithTemplateVars — and everything BENEATH it
        // was previously dead too, which is the cascade this branch exists to end.
        if (templateVars.length > 1) {
            yield* this.streamMultiVarChildForDiscovery(companyIntegration, obj, fields, templateVars, contextUser, target, depth, auth, baseURL, pkFieldNames);
            return;
        }

        // CHILD (single template var): stream the PARENT recursively via this SAME routine — so a
        // grandparent is sampled identically (uniform to all depths). Classify the parent's key from its
        // own rows (declared PK → value-statistic classifier → adjourn — never a guessed name), then fetch
        // children under each parent row.
        //
        // NO local cap. The ONLY bound is the leaf consumer's fill-to-`target`. Because each level pulls
        // its parent LAZILY (the for-await below suspends between parents), that demand propagates up the
        // WHOLE chain: when a parent's children run out and the leaf still needs more, the loop pulls the
        // next parent — which lazily pulls the next grandparent, and so on to the highest ancestor. That is
        // where the "fill to N" completion actually happens — at the top of the dependency chain, not
        // locally.
        const parentInfo = this.resolveParentForVar(obj, fields, templateVars[0], companyIntegration.IntegrationID);
        if (!parentInfo) return;
        const parentObj = IntegrationEngineBase.Instance.GetIntegrationObjectByID(parentInfo.parentObjectID);
        if (!parentObj) return;

        let parentKey: string | null = this.GetCachedFields(parentObj.ID).find(f => f.IsPrimaryKey)?.Name ?? null;
        const buffer: ExternalRecord[] = [];   // parent rows awaiting descent until the key is classified
        // How many parents to hold back before classifying their key.
        //
        // This is the ONE eager step in an otherwise lazy chain, so its size is the whole cost. With
        // a declared key nothing is buffered and parents are pulled strictly on demand; without one
        // we must read some parents before we can descend at all.
        //
        // Bound it by what the CLASSIFIER needs, not by what the leaf wants. The value-statistic
        // classifier needs MIN_ROWS_FOR_SIGNIFICANCE rows to call a key significant; buffering the
        // leaf's full target instead pulled up to 10x that — and because a parent may itself be a
        // child, those pulls recurse up the whole chain before one child record is yielded.
        const classifySampleSize = Math.min(target, this.readDiscoveryConfig(companyIntegration)
            .int('discoveryParentKeySampleRows', 'MJ_INTEGRATION_DISCOVERY_PARENT_KEY_SAMPLE_ROWS',
                 this.DiscoveryParentKeySampleRows()));

        const fetchChildren = async function* (this: BaseRESTIntegrationConnector, key: string, parentRec: ExternalRecord): AsyncGenerator<ExternalRecord> {
            const idVal = parentRec.Fields?.[key];
            if (idVal == null || String(idVal) === '') return;
            const path = this.substituteTemplateVars(obj.APIPath, parentInfo.templateVar, String(idVal));
            const fullURL = this.buildFullURL(baseURL, path);
            const ctx: FetchContext = { CompanyIntegration: companyIntegration, ObjectName: obj.Name, WatermarkValue: null, BatchSize: target, ContextUser: contextUser };
            const result = await this.fetchWithPagination(auth, fullURL, obj, ctx);
            for (const r of result.Records) {
                r[parentInfo.fkFieldName] = String(idVal);   // tag the resolved parent FK onto the child row
                const transformed = this.applyTransformPreservingKeys(r, obj, fields);
                yield this.toExternalRecord(transformed, obj.Name, pkFieldNames);
            }
        }.bind(this);

        for await (const parentRec of this.streamRecordsForDiscovery(companyIntegration, parentInfo.parentObjectID, contextUser, target, depth + 1)) {
            if (parentKey) { yield* fetchChildren(parentKey, parentRec); continue; }
            // Key not declared: read a significance-sized slice of parents, classify the key from it,
            // then flush their children and go lazy again. Every row here is pulled up the chain
            // (recursively resolving THEIR parents), so this slice's size is multiplied by the depth
            // above it — which is why it is sized to the classifier, not to the leaf's target.
            buffer.push(parentRec);
            if (buffer.length >= classifySampleSize) {
                parentKey = await this.resolveParentKeyField(parentObj, buffer);
                if (!parentKey) return;   // parent genuinely keyless → adjourn
                for (const bp of buffer) yield* fetchChildren(parentKey, bp);
                buffer.length = 0;
            }
        }
        // Parent stream ended before `target`: classify on whatever we buffered, then flush its children.
        if (!parentKey && buffer.length > 0) {
            parentKey = await this.resolveParentKeyField(parentObj, buffer);
            if (parentKey) for (const bp of buffer) yield* fetchChildren(parentKey, bp);
        }
    }

    /**
     * DISCOVERY-ONLY sampler for a MULTI-VAR child (2+ template vars in the APIPath).
     *
     * The strategy is "one stream proves the whole tuple": resolve every var to its parent object,
     * pick the candidate parent whose records are most likely to carry values for ALL the vars (the
     * innermost one — ranked by how many of the OTHER vars appear in its own APIPath, i.e. how deep
     * it sits in the same nesting), stream it via {@link StreamRecordsForDiscovery} (so ITS ancestors
     * resolve recursively, tags included), and per record substitute every var from the record's own
     * fields. A record that cannot fill every var is SKIPPED — a partial substitution is a malformed
     * URL, and fabricating the missing half is the exact bug the old blanket deferral existed to
     * prevent. A candidate that proves barren (a probe slice streamed, zero covering records) is
     * abandoned for the next; when no candidate covers, the child adjourns to declared-only fields
     * exactly as the blanket deferral did — but its DESCENDANTS now only die when the tuple is
     * genuinely unknowable, not whenever an ancestor merely had two parents.
     *
     * Bounds: the leaf's `target` is the only fill bound (lazy, same as single-var); the barren-probe
     * slice is {@link DiscoveryParentKeySampleRows} per candidate, the same knob that bounds keyless-
     * parent classification, because it is the same question — "how many rows before we admit this
     * stream cannot answer".
     */
    private async *streamMultiVarChildForDiscovery(
        companyIntegration: MJCompanyIntegrationEntity,
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[],
        templateVars: string[],
        contextUser: UserInfo,
        target: number,
        depth: number,
        auth: RESTAuthContext,
        baseURL: string,
        pkFieldNames: string[],
    ): AsyncGenerator<ExternalRecord> {
        // Resolve every var; any unresolvable var means the tuple can never be completed from data.
        const resolved: Array<{ templateVar: string; parentObjectID: string; fkFieldName: string }> = [];
        for (const tVar of templateVars) {
            const info = this.resolveParentForVar(obj, fields, tVar, companyIntegration.IntegrationID);
            if (!info) {
                console.warn(`[DiscoverySampleStream] "${obj.Name}" multi-var: no parent resolves {${tVar}} — adjourning (declared-only fields)`);
                return;
            }
            resolved.push({ templateVar: tVar, parentObjectID: info.parentObjectID, fkFieldName: info.fkFieldName });
        }

        // Rank candidates innermost-first: the parent whose own path mentions more of the OTHER vars
        // sits deeper in the same nesting, so its records carry more of the tuple. Ties keep var order.
        const otherVarsInPath = (parentObjectID: string, ownVar: string): number => {
            const p = IntegrationEngineBase.Instance.GetIntegrationObjectByID(parentObjectID);
            if (!p) return -1;
            const vars = new Set(this.detectTemplateVars(p.APIPath).map(v => v.toLowerCase()));
            return templateVars.filter(v => v.toLowerCase() !== ownVar.toLowerCase() && vars.has(v.toLowerCase())).length;
        };
        const candidates = [...resolved].sort((a, b) =>
            otherVarsInPath(b.parentObjectID, b.templateVar) - otherVarsInPath(a.parentObjectID, a.templateVar));

        const probeSlice = Math.min(target, this.readDiscoveryConfig(companyIntegration)
            .int('discoveryParentKeySampleRows', 'MJ_INTEGRATION_DISCOVERY_PARENT_KEY_SAMPLE_ROWS',
                 this.DiscoveryParentKeySampleRows()));

        for (const candidate of candidates) {
            const parentObj = IntegrationEngineBase.Instance.GetIntegrationObjectByID(candidate.parentObjectID);
            if (!parentObj) continue;
            // The candidate's OWN var may be carried under the parent's key name rather than the
            // var's name (a `funds` record may say `id`, not `fund_id`). Map that one var through the
            // parent's declared key when the record lacks the var-named field.
            const parentDeclaredKey = this.GetCachedFields(parentObj.ID).find(f => f.IsPrimaryKey)?.Name ?? null;

            let scanned = 0, covered = 0, yielded = 0;
            for await (const parentRec of this.streamRecordsForDiscovery(companyIntegration, candidate.parentObjectID, contextUser, target, depth + 1)) {
                scanned++;
                const recFields = parentRec.Fields ?? {};
                const lower = new Map(Object.entries(recFields).map(([k, v]) => [k.toLowerCase(), v] as const));
                const values = new Map<string, string>();
                for (const v of resolved) {
                    let raw = lower.get(v.templateVar.toLowerCase());
                    if ((raw == null || String(raw) === '') && v === candidate && parentDeclaredKey) {
                        raw = lower.get(parentDeclaredKey.toLowerCase());
                    }
                    if (raw == null || String(raw) === '') { values.clear(); break; }
                    values.set(v.templateVar, String(raw));
                }
                if (values.size !== resolved.length) {
                    // Cannot fill the tuple from THIS record. Never substitute a partial set.
                    if (covered === 0 && scanned >= probeSlice) break;   // barren candidate — try the next
                    continue;
                }
                covered++;
                let path = obj.APIPath;
                for (const [tVar, val] of values) path = this.substituteTemplateVars(path, tVar, val);
                const fullURL = this.buildFullURL(baseURL, path);
                const ctx: FetchContext = { CompanyIntegration: companyIntegration, ObjectName: obj.Name, WatermarkValue: null, BatchSize: target, ContextUser: contextUser };
                const result = await this.fetchWithPagination(auth, fullURL, obj, ctx);
                for (const r of result.Records) {
                    // Tag EVERY resolved fk onto the child row — same contract as the single-var path,
                    // extended to the whole tuple, so the child's FK columns are discoverable.
                    for (const v of resolved) r[v.fkFieldName] = values.get(v.templateVar);
                    const transformed = this.applyTransformPreservingKeys(r, obj, fields);
                    yield this.toExternalRecord(transformed, obj.Name, pkFieldNames);
                    if (++yielded >= target) return;
                }
            }
            if (covered > 0) return;   // this candidate answered; exhausting it means the data ran out
        }
        console.warn(`[DiscoverySampleStream] "${obj.Name}" multi-var: no parent's records carry the full {${templateVars.join('}, {')}} tuple — adjourning (declared-only fields)`);
    }

    /**
     * Resolves the parent's addressing-key FIELD NAME for discovery-time sampling, without presupposing
     * it: (1) a declared PK in metadata; else (2) the value-statistic classifier over the fetched rows.
     * Returns null when the parent is genuinely keyless (→ the caller adjourns). No conventional identity
     * name is ever guessed — a name is never assumed for a field the data doesn't prove is the key.
     */
    private async resolveParentKeyField(parentObj: MJIntegrationObjectEntity, records: ExternalRecord[]): Promise<string | null> {
        // (1) metadata: a declared PK sticks.
        const declared = this.GetCachedFields(parentObj.ID).find(f => f.IsPrimaryKey);
        if (declared) return declared.Name;
        // (2) discovery via fetch: let the value-statistic classifier pick the key from the fetched rows.
        try {
            const fields = await this.DiscoverFieldsViaStream(records.map(r => r.Fields), { ReadOnly: true });
            const classified = fields.find(f => f.IsPrimaryKey);
            if (classified) return classified.Name;
        } catch { /* classifier abstains on a thin/ambiguous sample → adjourn */ }
        // No name is ever assumed. If neither declared metadata nor the value-statistic classifier over the
        // fetched rows yields a key, the parent is genuinely keyless → adjourn (its child is caught on the
        // first real sync). We do NOT guess a conventional identity name.
        return null;
    }

    /** Reads the discovery knob precedence — per-connection Configuration (int) → operator env → default. */
    private readDiscoveryConfig(ci: MJCompanyIntegrationEntity): { int: (cfgKey: string, envKey: string, def: number) => number } {
        let cfg: Record<string, unknown> = {};
        try { if (ci.Configuration) cfg = JSON.parse(ci.Configuration) as Record<string, unknown>; } catch { /* malformed → env/default */ }
        const asInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
        return {
            int: (cfgKey, envKey, def) => {
                const fromCfg = asInt(cfg[cfgKey]);
                if (fromCfg != null) return fromCfg;
                const fromEnv = parseInt(process.env[envKey] ?? '', 10);
                return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : def;
            },
        };
    }

    /** Stable total order over ID strings — numeric when ALL are integer-like, else lexical. */
    private sortIdsStable(ids: string[]): string[] {
        return [...ids].sort((a, b) => this.compareIds(a, b));
    }

    /** Total-order comparator matching SortIdsStable, used for keyset resume (id > AfterKeyValue). */
    private compareIds(a: string, b: string): number {
        const na = Number(a), nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb) && /^\d+$/.test(a) && /^\d+$/.test(b)) {
            return na === nb ? 0 : (na < nb ? -1 : 1);
        }
        return a < b ? -1 : (a > b ? 1 : 0);
    }

    /** Runs `worker` over `items` with at most `concurrency` in flight. Rejects on the first worker error. */
    private async runBounded<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
        let idx = 0;
        const runners: Promise<void>[] = [];
        const next = async (): Promise<void> => {
            while (idx < items.length) {
                const i = idx++;
                await worker(items[i]);
            }
        };
        for (let c = 0; c < Math.min(concurrency, items.length); c++) runners.push(next());
        await Promise.all(runners);
    }

    /**
     * Recursive descent over the ordered template-var resolutions, one layer per level.
     *
     * Each layer's records are constrained to the valid SUBSET of the combinations of
     * ALL prior layers: this level's parent is filtered by an FK to EVERY prior-layer
     * parent it links to (AND-combined). A prior layer this parent has no FK to leaves
     * that axis unconstrained (cartesian). So `outerStack` carries every prior layer's
     * (objectID, idValue) — not just the immediate parent — which is what makes a
     * layer-2 endpoint depending on both layer-0 and layer-1 prune correctly. At the leaf
     * (all vars substituted) it fetches with pagination and tags each record with the
     * resolved parent FK values.
     */
    private async descendTemplateVars(
        auth: RESTAuthContext,
        baseURL: string,
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[],
        resolutions: ResolvedTemplateVar[],
        level: number,
        path: string,
        fkTags: Record<string, string>,
        outerStack: Array<{ objectID: string; idValue: string }>,
        ctx: FetchContext,
        pkFieldNames: string[],
        out: ExternalRecord[]
    ): Promise<void> {
        if (level >= resolutions.length) {
            const fullURL = this.buildFullURL(baseURL, path);
            // Leaf-scoped context: the outer ctx.BatchSize bounds how many PARENTS this call
            // processes (see the resumable AfterKeyValue loop above the first call into this
            // method) — it is NOT a per-parent record cap. Passing ctx as-is here made
            // FetchPaginatedLoop cap THIS parent's own child collection at ctx.BatchSize and
            // return HasMore/NextOffset/NextCursor, which this method then discards (only
            // result.Records is read) before the caller moves on to the next parent — silently
            // and PERMANENTLY dropping every record beyond the first batch for that parent, with
            // no bookmark anywhere that would revisit it on a later sync. Live-verified against
            // real data: Wild Apricot's Donation/Event/Invoice/Payment (all single-parent,
            // `/accounts/{accountId}/...`) landed exactly 200 rows each — the batch cap — while
            // Contact (same shape) landed all 1,275 real rows because it happens to bypass this
            // path via a bespoke override. A per-parent child collection is finite, already-known
            // data for an item the engine chose to sync this call; drain it to completion instead
            // of truncating it.
            const leafCtx: FetchContext = { ...ctx, BatchSize: Number.MAX_SAFE_INTEGER, CurrentPage: undefined, CurrentOffset: undefined, CurrentCursor: undefined };
            const result = await this.fetchWithPagination(auth, fullURL, obj, leafCtx);
            for (const r of result.Records) {
                for (const [k, v] of Object.entries(fkTags)) r[k] = v;
                const transformed = this.applyTransformPreservingKeys(r, obj, fields);
                out.push(this.toExternalRecord(transformed, ctx.ObjectName, pkFieldNames));
            }
            return;
        }

        const res = resolutions[level];
        // Prune to the valid subset: one AND-filter per prior layer this parent has an FK to.
        const filters: Array<{ column: string; value: string }> = [];
        for (const prior of outerStack) {
            const fkCol = this.findFKColumnToParent(res.parentObjectID, prior.objectID);
            if (fkCol) filters.push({ column: fkCol, value: prior.idValue });
        }
        // No hot/cold parent filter at inner levels: it is written for the outermost parent's entity,
        // and every inner level is already reached only through a parent that passed it.
        const parentIDs = await this.loadParentIDs(res.parentObjectID, ctx.ContextUser, filters, undefined, ctx);

        for (const parentID of parentIDs) {
            const nextPath = this.substituteTemplateVars(path, res.templateVar, parentID);
            const nextTags = { ...fkTags, [res.fkFieldName]: parentID };
            await this.descendTemplateVars(
                auth, baseURL, obj, fields, resolutions, level + 1, nextPath, nextTags,
                [...outerStack, { objectID: res.parentObjectID, idValue: parentID }],
                ctx, pkFieldNames, out
            );
        }
    }

    /**
     * Resolves a SINGLE template variable to its parent object + FK field.
     *
     * Strategy (in order):
     * 1. Explicit: an FK field (RelatedIntegrationObjectID) whose name matches the var.
     * 2. PK fallback: a sibling integration object whose primary-key field name matches
     *    the var (e.g. {ProfileID} → the Members object whose PK field is "ProfileID"),
     *    allowing resolution without explicit FK metadata.
     *
     * Returns null when neither strategy matches.
     */
    /** Reads a trimmed string value from an IntegrationObject's Configuration JSON (tolerant of absent/invalid). */
    private readObjectConfigString(obj: MJIntegrationObjectEntity, key: string): string | null {
        const raw = (obj as unknown as { Configuration?: string | null }).Configuration;
        if (!raw || typeof raw !== 'string') return null;
        try {
            const cfg = JSON.parse(raw) as Record<string, unknown>;
            const v = cfg[key];
            return (typeof v === 'string' && v.trim().length > 0) ? v.trim() : null;
        } catch { return null; }
    }

    private readObjectConfigBoolean(obj: MJIntegrationObjectEntity, key: string): boolean | null {
        const raw = (obj as unknown as { Configuration?: string | null }).Configuration;
        if (!raw || typeof raw !== 'string') return null;
        try {
            const cfg = JSON.parse(raw) as Record<string, unknown>;
            const v = cfg[key];
            return typeof v === 'boolean' ? v : null;
        } catch { return null; }
    }

    /** Reads an OBJECT-valued key from an IntegrationObject's Configuration JSON as a string→string map
     *  with lowercased keys (tolerant of absent/invalid). Used for the per-var parent maps that let a
     *  MULTI-LEVEL template-var path resolve each variable to its own parent. */
    private readObjectConfigStringMap(obj: MJIntegrationObjectEntity, key: string): Record<string, string> | null {
        const raw = (obj as unknown as { Configuration?: string | null }).Configuration;
        if (!raw || typeof raw !== 'string') return null;
        try {
            const cfg = JSON.parse(raw) as Record<string, unknown>;
            const v = cfg[key];
            if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
            const out: Record<string, string> = {};
            for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
                if (typeof val === 'string' && val.trim().length > 0) out[k.toLowerCase()] = val.trim();
            }
            return Object.keys(out).length > 0 ? out : null;
        } catch { return null; }
    }

    private resolveParentForVar(
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[],
        templateVar: string,
        integrationID: string
    ): ResolvedTemplateVar | null {
        const tVarLower = templateVar.toLowerCase();
        const siblingObjects = IntegrationEngineBase.Instance.GetActiveIntegrationObjects(integrationID);

        // Strategy A0 (PER-VAR MAP — for MULTI-LEVEL template-var paths): a path with MORE THAN ONE var
        // (e.g. /events/{eventCode}/sessions/{sessionCode}/attendance) cannot express both parents via the
        // single Configuration.parentObjectName — both vars would resolve to the SAME parent, tripping the
        // PARENT_CYCLE guard → 0 rows. Configuration.parentObjectNames is a per-var map
        // {"<var>":"<SiblingObjectName>"} (optionally Configuration.parentObjectIDFieldNames
        // {"<var>":"<fkField>"} to override the FK field name per var) so each variable resolves to its OWN
        // parent. Checked FIRST; absent → falls through to the single-valued Strategy A. Backward-compatible
        // (existing single-parent connectors declare no parentObjectNames and are unaffected). By-name only —
        // no guessing; an unmatched entry is a LOUD skip like Strategy A.
        const perVarMap = this.readObjectConfigStringMap(obj, 'parentObjectNames');
        if (perVarMap) {
            const parentName = perVarMap[tVarLower];
            if (parentName) {
                const parent = siblingObjects.find(s => s.Name.toLowerCase() === parentName.toLowerCase());
                if (parent) {
                    const fkMap = this.readObjectConfigStringMap(obj, 'parentObjectIDFieldNames');
                    const fkFieldName = (fkMap && fkMap[tVarLower]) || templateVar;
                    return { templateVar, fkFieldName, parentObjectID: parent.ID };
                }
                console.warn(
                    `[BaseRESTIntegrationConnector] "${obj.Name}": Configuration.parentObjectNames["${templateVar}"]="${parentName}" ` +
                    `matches no sibling IntegrationObject — cannot resolve this var (will skip, not guess).`
                );
            }
        }

        // Strategy A (PREFERRED — deterministic + deploy-safe): the object DECLARES its parent BY NAME in
        // Configuration.parentObjectName (the extractor emits this for second-layer / {param} objects). A
        // by-name reference needs NO RelatedIntegrationObjectID FK-UUID — which a dense @lookup FK graph
        // often can't deploy (same-transaction rollback). When a valid declaration is present it WINS.
        const declaredParent = this.readObjectConfigString(obj, 'parentObjectName');
        if (declaredParent) {
            const parent = siblingObjects.find(s => s.Name.toLowerCase() === declaredParent.toLowerCase());
            if (parent) {
                const fkFieldName = this.readObjectConfigString(obj, 'parentObjectIDFieldName') ?? templateVar;
                return { templateVar, fkFieldName, parentObjectID: parent.ID };
            }
            console.warn(
                `[BaseRESTIntegrationConnector] "${obj.Name}": Configuration.parentObjectName="${declaredParent}" ` +
                `matches no sibling IntegrationObject — cannot resolve parent (will skip, not guess).`
            );
        }

        // Strategy B (DECLARED FK only): an EXPLICIT FK field (RelatedIntegrationObjectID set) whose name
        // EXACTLY equals this template var. Exact, NOT substring (substring can bind the wrong FK) — this
        // resolves only via authored metadata, never a guess.
        for (const field of fields) {
            if (!field.RelatedIntegrationObjectID) continue;
            if (field.Name.toLowerCase() === tVarLower) {
                return { templateVar, fkFieldName: field.Name, parentObjectID: field.RelatedIntegrationObjectID };
            }
        }

        // §19 — NO heuristic fallback. The removed "sibling whose PK name equals this var" strategy was a
        // GUESS: on a name collision it silently bound the WRONG parent → children fetched under the wrong
        // owner IDs (silent cross-owner data corruption, not an error). An undeclared/unresolvable parent is
        // now a LOUD skip — the caller surfaces "declare Configuration.parentObjectName" and fetches nothing
        // rather than guess. Resolution is by authored metadata only (declared name or declared FK).
        return null;
    }

    /**
     * Finds the FK column on `innerObjectID` that points at `outerObjectID` — used to
     * filter a child level by its parent in a nested path. Returns null when no FK links
     * them, in which case that level loads unfiltered (independent vars / cartesian).
     */
    private findFKColumnToParent(innerObjectID: string, outerObjectID: string): string | null {
        const innerFields = IntegrationEngineBase.Instance.GetIntegrationObjectFields(innerObjectID);
        const fk = innerFields.find(f => f.RelatedIntegrationObjectID && UUIDsEqual(f.RelatedIntegrationObjectID, outerObjectID));
        return fk ? fk.Name : null;
    }

    /**
     * Optional raw SQL `ExtraFilter` applied when loading synced parent IDs from the **parent's MJ entity**
     * on incremental runs (e.g. skipping closed/past events for hot/cold parent tiering).
     *
     * Because this filter runs against the local MJ parent entity via `RunView`:
     * - Use **MJ entity column names**, not source API field names.
     * - Write cross-database SQL valid on both **SQL Server and PostgreSQL** (avoid dialect-specific
     *   functions like `GETDATE()`).
     * - On a multi-level template path it applies to the **outermost** parent (the first template
     *   variable) only; inner levels are reached through a parent that already passed it.
     * - Skipped automatically when `ctx.RequiresCompleteSourceSet` is true (full sync, first sync,
     *   partition-reconcile maps), so orphan sweeps (`deleteOrphanedRecords`) always see all parents and
     *   never delete or archive children of filtered-out parents, and a first sync imports them once.
     *
     * Defaults to `Configuration.parentExtraFilter` on the child `IntegrationObject` metadata when set;
     * concrete connectors may override for dynamic filters (e.g. rolling ISO date cutoffs).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected GetParentExtraFilter(
        _parentObj: MJIntegrationObjectEntity,
        childObj: MJIntegrationObjectEntity,
        _ctx: FetchContext
    ): string | undefined {
        return this.readObjectConfigString(childObj, 'parentExtraFilter') ?? undefined;
    }

    /**
     * True when this object uses HTTP conditional GET (`If-None-Match` → `304 Not Modified`)
     * for change detection.
     *
     * Scoped strictly to **flat, non-paginated objects** (`!SupportsPagination || PaginationType === 'None'`
     * and no `{var}` template placeholders in `APIPath`), because an object-level ETag represents a single
     * HTTP resource rather than multi-page or per-parent fan-out endpoints.
     *
     * Enabled when `Configuration.useETag === true` or when `IncrementalWatermarkField` is `'ETag'`
     * (case-insensitive); connectors may also override.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected SupportsConditionalETag(obj: MJIntegrationObjectEntity): boolean {
        if (obj.SupportsPagination && obj.PaginationType !== 'None') {
            return false;
        }
        if (this.detectTemplateVars(obj.APIPath).length > 0) {
            return false;
        }
        if ((obj.IncrementalWatermarkField ?? '').trim().toLowerCase() === 'etag') {
            return true;
        }
        return this.readObjectConfigBoolean(obj, 'useETag') === true;
    }

    /**
     * Loads parent record IDs from the local MJ database.
     * Uses IntegrationEngineBase cache for object/field metadata lookups,
     * then queries the MJ entity via RunView for actual synced record IDs.
     */
    private async loadParentIDs(
        parentObjectID: string,
        contextUser: UserInfo,
        filters?: Array<{ column: string; value: string }>,
        childObj?: MJIntegrationObjectEntity,
        ctx?: FetchContext
    ): Promise<string[]> {
        // Use engine cache for metadata lookups
        const parentObj = IntegrationEngineBase.Instance.GetIntegrationObjectByID(parentObjectID);
        if (!parentObj) {
            throw new Error(`Parent IntegrationObject not found: ${parentObjectID}`);
        }

        const parentFields = this.GetCachedFields(parentObj.ID);
        const pkField = parentFields.find(f => f.IsPrimaryKey);
        const pkFieldName = pkField ? pkField.Name : 'ID';

        // Query the parent object's corresponding MJ entity for synced records, scoped to this connection
        const rv = new RunView();
        const escapedParentName = parentObj.Name.replace(/'/g, "''");
        const companyIntegrationID = ctx?.CompanyIntegration?.ID;
        const entityMapFilter = companyIntegrationID
            ? `CompanyIntegrationID='${companyIntegrationID.replace(/'/g, "''")}' AND ExternalObjectName='${escapedParentName}' AND SyncEnabled=1`
            : `ExternalObjectName='${escapedParentName}' AND SyncEnabled=1`;
        const entityMapResult = await rv.RunView<{ EntityID: string; Entity: string }>({
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: entityMapFilter,
            Fields: ['EntityID', 'Entity'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, contextUser);

        if (!entityMapResult.Success || entityMapResult.Results.length === 0) {
            return [];
        }

        const entityName = entityMapResult.Results[0].Entity;
        // Constrain to the rows satisfying every prior-layer FK (AND) plus any hot/cold parent filter,
        // and isolate by __mj_integration_InstanceCode on shared multi-instance tables.
        const clauses: string[] = [];
        const instanceCode = ctx?.CompanyIntegration?.InstanceCode?.trim();
        if (instanceCode) {
            const metaProvider =
                (ctx?.CompanyIntegration?.ProviderToUse as unknown as IMetadataProvider | undefined) ??
                IntegrationEngineBase.Instance.ProviderToUse;
            const parentEntityInfo = metaProvider?.EntityByName?.(entityName);
            const hasInstanceCol = parentEntityInfo?.Fields.some(
                f => !f.IsVirtual && f.Name.toLowerCase() === '__mj_integration_instancecode'
            );
            if (hasInstanceCol) {
                clauses.push(`__mj_integration_InstanceCode='${instanceCode.replace(/'/g, "''")}'`);
            }
        }
        if (filters && filters.length > 0) {
            clauses.push(...filters.map(f => `${f.column}='${String(f.value).replace(/'/g, "''")}'`));
        }
        const parentExtra = childObj && ctx && !ctx.RequiresCompleteSourceSet
            ? this.GetParentExtraFilter(parentObj, childObj, ctx)?.trim()
            : undefined;
        if (parentExtra) {
            clauses.push(`(${parentExtra})`);
        }
        const extraFilter = clauses.length > 0 ? clauses.join(' AND ') : undefined;
        const idResult = await rv.RunView<Record<string, unknown>>({
            EntityName: entityName,
            Fields: [pkFieldName],
            ExtraFilter: extraFilter,
            ResultType: 'simple',
        }, contextUser);

        if (!idResult.Success) return [];
        return idResult.Results.map(r => String(r[pkFieldName]));
    }

    // ── Pagination loop ──────────────────────────────────────────────

    /**
     * Fetches records from a single URL with pagination support.
     * Loops through pages until no more data or maxRecords is reached.
     */
    private async fetchWithPagination(
        auth: RESTAuthContext,
        basePath: string,
        obj: MJIntegrationObjectEntity,
        ctx: FetchContext
    ): Promise<PaginatedFetchResult> {
        if (!obj.SupportsPagination || obj.PaginationType === 'None') {
            return this.fetchSinglePage(auth, basePath, obj, ctx);
        }

        return this.fetchPaginatedLoop(auth, basePath, obj, ctx);
    }

    /**
     * Fetches a single non-paginated page, honoring HTTP ETag conditional GET
     * (`If-None-Match` → `304 Not Modified`) when {@link SupportsConditionalETag} is enabled.
     */
    private async fetchSinglePage(
        auth: RESTAuthContext,
        url: string,
        obj: MJIntegrationObjectEntity,
        ctx: FetchContext
    ): Promise<PaginatedFetchResult> {
        const requestURL = this.AppendDefaultQueryParams(url, obj);
        const useETag = this.SupportsConditionalETag(obj);
        // Copied, never mutated: a connector may return a cached headers object from BuildHeaders,
        // and the conditional header must not leak into its later requests.
        const headers = useETag && ctx.WatermarkValue
            ? { ...this.BuildHeaders(auth), 'If-None-Match': ctx.WatermarkValue }
            : this.BuildHeaders(auth);
        const response = await this.MakeHTTPRequest(auth, requestURL, 'GET', headers);

        if (useETag && response.Status === 304) {
            return {
                Records: [],
                HasMore: false,
                ...(ctx.WatermarkValue ? { NewWatermarkValue: ctx.WatermarkValue, NewWatermarkType: 'ChangeToken' as const } : {}),
            };
        }

        if (response.Status === 403) {
            console.warn(
                `[${this.IntegrationName}] HTTP 403 Forbidden for "${obj.Name}" — ` +
                `this object requires additional API permissions/scopes. ` +
                `Skipping this object for this sync run. URL: ${requestURL}`
            );
            return { Records: [], HasMore: false };
        }

        this.validateHTTPResponse(response, requestURL);
        const records = this.NormalizeResponse(response.Body, obj.ResponseDataKey);
        const responseETag = useETag ? (response.Headers['etag'] ?? response.Headers['ETag']) : undefined;
        return {
            Records: records,
            HasMore: false,
            ...(responseETag ? { NewWatermarkValue: responseETag, NewWatermarkType: 'ChangeToken' as const } : {}),
        };
    }

    /**
     * Iterates through paginated responses, accumulating records up to BatchSize per call.
     * Stops mid-pagination when BatchSize is reached and returns HasMore=true + NextPage/NextOffset
     * so the IntegrationEngine outer loop can resume on the next FetchChanges call.
     * Cursor state is maintained internally within the batch, avoiding the need to
     * externalize it through FetchBatchResult (which would break cursor-based connectors).
     */
    private async fetchPaginatedLoop(
        auth: RESTAuthContext,
        basePath: string,
        obj: MJIntegrationObjectEntity,
        ctx: FetchContext
    ): Promise<PaginatedFetchResult> {
        const allRecords: Record<string, unknown>[] = [];
        const batchLimit = ctx.BatchSize ?? Number.MAX_SAFE_INTEGER;
        let page = ctx.CurrentPage ?? 1;
        let offset = ctx.CurrentOffset ?? 0;
        let cursor: string | undefined = ctx.CurrentCursor;
        let hasMore = true;
        let previousFirstRecordKey: string | undefined;
        let totalRecords: number | undefined;

        while (hasMore && allRecords.length < batchLimit) {
            // Cap the requested page size so the API never returns more than we can fit.
            // This prevents overshoot when a single page would push allRecords over batchLimit.
            const remainingCapacity = batchLimit - allRecords.length;
            const url = this.BuildPaginatedURL(basePath, obj, page, offset, cursor, remainingCapacity);
            const requestURL = this.AppendDefaultQueryParams(url, obj);
            const headers = this.BuildHeaders(auth);
            const response = await this.MakeHTTPRequest(auth, requestURL, 'GET', headers);

            if (response.Status === 403) {
                console.warn(
                    `[${this.IntegrationName}] HTTP 403 Forbidden for "${obj.Name}" — ` +
                    `this object requires additional API permissions/scopes. ` +
                    `Skipping this object for this sync run. URL: ${requestURL}`
                );
                return { Records: allRecords, HasMore: false };
            }

            this.validateHTTPResponse(response, requestURL);
            const records = this.NormalizeResponse(response.Body, obj.ResponseDataKey);

            if (records.length === 0) {
                hasMore = false;
                break;
            }

            // Detect duplicate pages (broken API pagination)
            const currentFirstRecordKey = JSON.stringify(records[0]);
            if (previousFirstRecordKey !== undefined && currentFirstRecordKey === previousFirstRecordKey) {
                console.warn(
                    `[BaseRESTIntegrationConnector] Duplicate page detected for "${obj.Name}" ` +
                    `at offset ${offset}. API pagination appears broken. Stopping.`
                );
                hasMore = false;
                break;
            }
            previousFirstRecordKey = currentFirstRecordKey;

            allRecords.push(...records);

            const paginationState = this.ExtractPaginationInfo(
                response.Body, obj.PaginationType, page, offset, obj.DefaultPageSize ?? records.length
            );
            hasMore = paginationState.HasMore;
            // The latest page's statement wins: a total that moves while we page is normal.
            if (typeof paginationState.TotalRecords === 'number') totalRecords = paginationState.TotalRecords;
            page = paginationState.NextPage ?? page + 1;
            offset = paginationState.NextOffset ?? offset + records.length;
            cursor = paginationState.NextCursor;
        }

        return {
            Records: allRecords,
            HasMore: hasMore,
            NextPage: page,
            NextOffset: offset,
            NextCursor: cursor,
            TotalRecords: totalRecords,
        };
    }

    // ── URL building helpers ─────────────────────────────────────────

    /**
     * Combines baseURL and apiPath into a full URL.
     */
    private buildFullURL(baseURL: string, apiPath: string): string {
        const base = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL;
        const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
        return `${base}${path}`;
    }

    /**
     * Appends pagination parameters to a URL based on the object's PaginationType.
     * Override in subclasses to use vendor-specific parameter names.
     *
     * @param effectivePageSize - When provided by FetchPaginatedLoop, caps the requested page
     *   size to the remaining batch capacity. Subclasses should honor this to prevent overshoot.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected BuildPaginatedURL(
        basePath: string,
        obj: MJIntegrationObjectEntity,
        page: number,
        offset: number,
        cursor?: string,
        effectivePageSize?: number
    ): string {
        const pageSize = effectivePageSize ?? obj.DefaultPageSize ?? 50;
        const separator = basePath.includes('?') ? '&' : '?';

        switch (obj.PaginationType) {
            case 'PageNumber':
                return `${basePath}${separator}page=${page}&pageSize=${pageSize}`;
            case 'Offset':
                return `${basePath}${separator}offset=${offset}&limit=${pageSize}`;
            case 'Cursor':
                return cursor
                    ? `${basePath}${separator}cursor=${encodeURIComponent(cursor)}&limit=${pageSize}`
                    : `${basePath}${separator}limit=${pageSize}`;
            default:
                return basePath;
        }
    }

    /**
     * Appends default query parameters from the IntegrationObject metadata.
     * DefaultQueryParams is stored as a JSON object like {"key": "value"}.
     * Automatically skips params whose key (case-insensitive) already appears
     * in the URL to avoid duplicates with pagination params.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected AppendDefaultQueryParams(url: string, obj: MJIntegrationObjectEntity): string {
        if (!obj.DefaultQueryParams) return url;

        try {
            const params = JSON.parse(obj.DefaultQueryParams) as Record<string, string>;
            const entries = Object.entries(params);
            if (entries.length === 0) return url;

            // Extract existing param keys from the URL (case-insensitive) to avoid duplicates
            const existingKeys = this.extractURLParamKeys(url);

            // Filter out any default params whose key already exists in the URL
            const filtered = entries.filter(([k]) => !existingKeys.has(k.toLowerCase()));
            if (filtered.length === 0) return url;

            const separator = url.includes('?') ? '&' : '?';
            const queryString = filtered
                .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
                .join('&');
            return `${url}${separator}${queryString}`;
        } catch {
            console.warn(`[BaseRESTIntegrationConnector] Invalid DefaultQueryParams JSON for object "${obj.Name}"`);
            return url;
        }
    }

    /**
     * Extracts query parameter keys from a URL, returned as a Set of lowercase strings.
     * Used to detect duplicates between pagination params and DefaultQueryParams.
     */
    private extractURLParamKeys(url: string): Set<string> {
        const keys = new Set<string>();
        const qIndex = url.indexOf('?');
        if (qIndex < 0) return keys;

        const queryString = url.substring(qIndex + 1);
        for (const pair of queryString.split('&')) {
            const eqIndex = pair.indexOf('=');
            const key = eqIndex >= 0 ? pair.substring(0, eqIndex) : pair;
            keys.add(decodeURIComponent(key).toLowerCase());
        }
        return keys;
    }

    // ── Template variable helpers ────────────────────────────────────

    /**
     * Detects template variables in an API path. Template variables use
     * the format {VariableName} (e.g., "/profiles/{ProfileID}/events").
     */
    private detectTemplateVars(apiPath: string): string[] {
        const matches = apiPath.match(/\{(\w+)\}/g);
        return matches ? matches.map(m => m.slice(1, -1)) : [];
    }

    /**
     * Substitutes a single template variable in a path.
     */
    private substituteTemplateVars(apiPath: string, varName: string, value: string): string {
        return apiPath.replace(`{${varName}}`, encodeURIComponent(value));
    }

    // ── Cached metadata accessors ───────────────────────────────────

    /**
     * Gets an IntegrationObject from the engine's cache by integration ID and object name.
     * Throws if not found.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected GetCachedObject(integrationID: string, objectName: string): MJIntegrationObjectEntity {
        const obj = IntegrationEngineBase.Instance.GetIntegrationObject(integrationID, objectName);
        if (!obj) {
            throw new Error(`IntegrationObject not found: "${objectName}" for integration ${integrationID}`);
        }
        return obj;
    }

    /**
     * Gets IntegrationObjectField records from the engine's cache for a given object ID.
     * Returns only active fields sorted by Sequence.
     *
     * MEMOISED. This sits on per-record paths — `RawToExternalRecord` / `TransformRecord` resolve
     * an object's fields for every record transformed, and several callers then run a `.find()` for
     * the primary key over the freshly-sorted result — so the filter and sort were being repeated
     * per record over a list that only changes when the engine reloads its metadata.
     *
     * Invalidation is the ARRAY IDENTITY of the engine's field cache: it is replaced wholesale on
     * load/refresh, so a new array yields a new memo automatically, including after a schema
     * refresh. A fresh copy is returned per call, preserving the previous contract for callers that
     * sort or splice the result.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected GetCachedFields(objectID: string): MJIntegrationObjectFieldEntity[] {
        const allFields = IntegrationEngineBase.Instance.IntegrationObjectFields;
        if (this.__cachedFieldsSource !== allFields) {
            this.__cachedFieldsByObject = new Map();
            this.__cachedFieldsSource = allFields;
        }

        const key = objectID?.trim().toLowerCase() ?? '';
        const hit = this.__cachedFieldsByObject.get(key);
        if (hit) {
            return hit.slice();
        }

        const computed = IntegrationEngineBase.Instance.GetIntegrationObjectFields(objectID)
            .filter(f => f.Status === 'Active')
            .sort((a, b) => a.Sequence - b.Sequence);

        // NEVER memoise an empty result. An empty list is indistinguishable from "the engine's
        // metadata has not loaded yet", and because invalidation keys on array identity, a single
        // call landing before the cache is seeded would pin `[]` for the life of that array.
        // Callers derive primary-key field names from this list, so an empty answer builds records
        // with NO key — rows that can never be matched again, and are therefore re-inserted on
        // every subsequent sync.
        if (computed.length > 0) {
            this.__cachedFieldsByObject.set(key, computed);
        }
        return computed.slice();
    }

    /** Memo backing {@link GetCachedFields}, keyed on the engine field cache's array identity. */
    private __cachedFieldsByObject: Map<string, MJIntegrationObjectFieldEntity[]> = new Map();
    private __cachedFieldsSource: MJIntegrationObjectFieldEntity[] | null = null;

    // ── Conversion helpers ───────────────────────────────────────────

    /**
     * Converts a raw API record object to the ExternalRecord format.
     * For composite primary keys, joins all PK values with '|' to form a unique ExternalID.
     */
    private toExternalRecord(
        raw: Record<string, unknown>,
        objectType: string,
        pkFieldNames: string[]
    ): ExternalRecord {
        // §4 synthetic-PK fallback: only treat the PK as usable when EVERY component is present
        // (a composite key with a missing part — e.g. "abc|" — is not a stable identity). When any
        // part is missing, fall back to a deterministic content-derived identity (identity hash) so
        // PK-less / partial-key tables are still syncable + dedupable. Stable while content is unchanged.
        // serializeKeyValue mirrors the write-side coercion (objects → JSON, not "[object Object]"),
        // so an object-valued PK (a connector that surfaces a nested {id,...} blob as its key) yields
        // a stable, distinct ExternalID instead of every record collapsing to "[object Object]".
        const allPkPresent = pkFieldNames.length > 0
            && pkFieldNames.every(name => raw[name] != null && SerializeKeyValue(raw[name]).length > 0);
        const externalID = pkFieldNames.map(name => SerializeKeyValue(raw[name])).join('|');
        const resolvedID = allPkPresent ? externalID : ComputeContentHash(raw);

        // §4 cont'd — write the synthetic identity INTO the PK column. When the source never populates the
        // declared PK (nested/derived records: contact phones, event sponsors, scheduled billing, …) the row
        // has no usable storage key: the codegen-generated spCreate reloads the inserted row `WHERE [pk]=@pk`,
        // and `WHERE col = NULL` returns 0 rows → "no rows returned from SQL" → the record can't be stored.
        // Stamping the deterministic content-hash into the (single) empty PK field gives every row a real,
        // stable key WITHOUT any codegen change: identity == PK == hash, so the reload finds it and re-syncs
        // are idempotent (same content → same hash → upsert match). Single-PK only; the full source record is
        // otherwise preserved (full-record pass-through), so this never drops a source key.
        let fields = raw;
        if (!allPkPresent && pkFieldNames.length === 1 && (raw[pkFieldNames[0]] == null || SerializeKeyValue(raw[pkFieldNames[0]]).length === 0)) {
            fields = { ...raw, [pkFieldNames[0]]: resolvedID };
        }
        return {
            ExternalID: resolvedID,
            ObjectType: objectType,
            Fields: fields,
        };
    }

    /**
     * Returns the primary key field names for a set of IntegrationObjectField records,
     * sorted by Sequence. For composite PKs, returns all PK fields.
     * Falls back to ["ID"] if no PK fields are explicitly marked.
     */
    private findPrimaryKeyFieldNames(fields: MJIntegrationObjectFieldEntity[]): string[] {
        const pkFields = fields
            .filter(f => f.IsPrimaryKey)
            .sort((a, b) => a.Sequence - b.Sequence);
        return pkFields.length > 0 ? pkFields.map(f => f.Name) : ['ID'];
    }

    /**
     * Converts an IntegrationObjectFieldEntity to the ExternalFieldSchema format.
     */
    private fieldEntityToSchema(f: MJIntegrationObjectFieldEntity): ExternalFieldSchema {
        return {
            Name: f.Name,
            Label: f.DisplayName ?? f.Name,
            Description: f.Description ?? undefined,
            DataType: f.Type,
            IsRequired: f.IsRequired,
            IsUniqueKey: f.IsUniqueKey || f.IsPrimaryKey,
            IsReadOnly: f.IsReadOnly,
            IsForeignKey: f.RelatedIntegrationObjectID != null,
            ForeignKeyTarget: f.RelatedIntegrationObject ?? null,
        };
    }

    /**
     * Builds a SourceObjectInfo from an IntegrationObject and its fields.
     * Resolves FK relationships using the RelatedIntegrationObjectID.
     */
    private buildSourceObjectInfo(
        obj: MJIntegrationObjectEntity,
        fields: MJIntegrationObjectFieldEntity[],
        objectsByID: UUIDMap<MJIntegrationObjectEntity>
    ): SourceObjectInfo {
        const relationships = this.buildRelationships(fields, objectsByID);

        return {
            ExternalName: obj.Name,
            ExternalLabel: obj.DisplayName ?? obj.Name,
            Description: obj.Description ?? undefined,
            Fields: fields.map(f => ({
                Name: f.Name,
                Label: f.DisplayName ?? f.Name,
                Description: f.Description ?? undefined,
                SourceType: f.Type,
                IsRequired: f.IsRequired,
                MaxLength: f.Length,
                Precision: f.Precision,
                Scale: f.Scale,
                DefaultValue: f.DefaultValue,
                IsPrimaryKey: f.IsPrimaryKey,
                IsForeignKey: f.RelatedIntegrationObjectID != null,
                ForeignKeyTarget: f.RelatedIntegrationObject ?? null,
            })),
            PrimaryKeyFields: fields.filter(f => f.IsPrimaryKey).map(f => f.Name),
            Relationships: relationships,
        };
    }

    /**
     * Builds SourceRelationshipInfo entries from FK fields.
     */
    private buildRelationships(
        fields: MJIntegrationObjectFieldEntity[],
        objectsByID: UUIDMap<MJIntegrationObjectEntity>
    ): SourceRelationshipInfo[] {
        const relationships: SourceRelationshipInfo[] = [];

        for (const field of fields) {
            if (!field.RelatedIntegrationObjectID) continue;

            const targetObj = objectsByID.Get(field.RelatedIntegrationObjectID);
            if (!targetObj) continue;

            relationships.push({
                FieldName: field.Name,
                TargetObject: targetObj.Name,
                TargetField: field.RelatedIntegrationObjectFieldName ?? 'ID',
            });
        }

        return relationships;
    }

    // ── Validation ───────────────────────────────────────────────────

    /**
     * Validates an HTTP response and throws a descriptive error on non-2xx status.
     */
    private validateHTTPResponse(response: RESTResponse, url: string): void {
        if (response.Status < 200 || response.Status >= 300) {
            const bodyPreview = typeof response.Body === 'string'
                ? response.Body.slice(0, 500)
                : JSON.stringify(response.Body).slice(0, 500);
            throw new Error(
                `HTTP ${response.Status} from ${url}: ${bodyPreview}`
            );
        }
    }

}
