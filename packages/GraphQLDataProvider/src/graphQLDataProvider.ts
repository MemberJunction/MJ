/**************************************************************************************************************
 * The graphQLDataProvider provides a data provider for the entities framework that uses GraphQL to communicate
 * with the server.
 * In practice - this FILE will NOT exist in the entities library, we need to move to its own separate project
 * so it is only included by the consumer of the entities library if they want to use it.
**************************************************************************************************************/

import { BaseEntity, BaseEntityEvent, IEntityDataProvider, IMetadataProvider, IRunViewProvider, ProviderConfigDataBase, RunViewResult,
         EntityInfo, type EntityField, EntityFieldInfo, EntityFieldTSType, TenantContext,
         RunViewParams, IsMaterializedDataSource, ProviderBase, ProviderType, UserInfo, UserRoleInfo, RecordChange,
         ILocalStorageProvider, EntitySaveOptions, EntityMergeOptions, LogError, LogStatus, LogStatusEx,
         TransactionGroupBase, TransactionItem, DatasetContextChangedError, DatasetItemFilterType, DatasetResultType, DatasetStatusResultType, EntityRecordNameInput, EntityRecordNameCache,
         type EntityRecordNameCacheEntry, type EntityRecordNameFetchOutcome,
         EntityRecordNameResult, RecordDependency, GetRecordDependenciesOptions, RecordMergeRequest, RecordMergeResult,
         RunQueryResult, PotentialDuplicateRequest, PotentialDuplicateResponse, CompositeKey, EntityDeleteOptions,
         RunQueryParams, RunQueryEnrichment, BaseEntityResult, QueryExecutionSpec, QueryCacheAuthorization, FindQueryContextTokens, type ContextToken,
         RunViewWithCacheCheckParams, RunViewsWithCacheCheckResponse, RunViewWithCacheCheckResult,
         RunQueryWithCacheCheckParams, RunQueriesWithCacheCheckResponse, RunQueryWithCacheCheckResult,
    IsDatestampsOnlyReturnMode,
    KeyValuePair, getGraphQLTypeNameBase, AggregateExpression, InMemoryLocalStorageProvider, ReadableFieldsTransportKey,
         SearchEntityParams, EntitySearchResult, ScoredCandidate, RemoteOpInvokeOptions, RemoteOpResult, RemoteOpProgress,
         GetLocalTimeZone, TIME_ZONE_HEADER, ViewPropertyValues, ResolveMJAPIURL,
         GetEffectiveAlternateBaseViewName, TelemetryManager, GetDiagnosticContext, IsDiagnosticCaptureSuppressed,
         CompositeFilter, ReadConstraintViolation, CoalescedCaller, SettleCoalescedBatch,
         DEFAULT_DATABASE_PLATFORM, ResolvePlatformKey, type DatabasePlatform } from "@memberjunction/core";
import { MJGlobal, MJEvent, MJEventType, UUIDsEqual, NormalizeUUID, GetGlobalObjectStore, DeserializeValidationErrors } from "@memberjunction/global";
import { MJQueryEntityExtended, MJUserViewEntityExtended, QueryEngine, ViewInfo } from '@memberjunction/core-entities'

import { gql, GraphQLClient } from 'graphql-request'
import { BehaviorSubject, Observable, Subject, Subscription } from 'rxjs';
import { Client, createClient } from 'graphql-ws';
import { FieldMapper } from './FieldMapper';
import { DecodeDatasetItems } from './datasetColumnar';
import { COLUMNAR_OMITTED_SENTINEL, DeserializeColumnarRows } from './columnarWireFormat';
import { v4 as uuidv4 } from 'uuid';
import { GraphQLTransactionGroup } from "./graphQLTransactionGroup";
import { GraphQLAIClient } from "./graphQLAIClient";
import { BrowserIndexedDBStorageProvider } from "./storage-providers";
import { SafeGraphQLError, SanitizeGraphQLError, ToSafeGraphQLError } from "./sanitizeGraphQLError";
import { IsGraphQLMutation, FirstGraphQLOperationKind, ExtractGraphQLOperationName } from "./graphQLOperationKind";
import { ClientTabInvalidationMultiplexer, TabMultiplexerEnvironment, CacheInvalidationEventData } from "./ClientTabInvalidationMultiplexer";
import {
    SharedTabKernelClient,
    type SharedTabKernelCatchUpPayload,
    type SharedWorkerFactory,
} from "./SharedTabKernelClient";
import { SharedTabKernelStorageProvider } from "./SharedTabKernelStorageProvider";
import {
    CanonicalizeKernelRequestKey,
    CloneKernelValue,
    GetJwtIdentityKey,
    type SharedTabKernelEnvironment,
    type SharedTabKernelStats,
} from "./SharedTabKernelProtocol";

/**
 * Structured network operation observation emitted by {@link GraphQLDataProvider}
 * for flight recorders and diagnostic bundles. Never includes raw variable values.
 */
export interface NetworkDiagnosticObservation {
    operationName: string;
    operationKind: 'query' | 'mutation' | 'subscription';
    traceId: string;
    spanId: string;
    traceparent: string;
    durationMs: number;
    /** Approximate size: query text plus the JSON text of the variables. */
    requestBytes: number;
    /** Approximate size: the JSON text of the response data, or of the error response. */
    responseBytes: number;
    succeeded: boolean;
    errorCode?: string;
    errorMessage?: string;
    retryCount: number;
    variableKeys: string[];
    timestamp: number;
}

export type NetworkDiagnosticObserver = (observation: NetworkDiagnosticObservation) => void;

const _networkDiagnosticObservers = new Set<NetworkDiagnosticObserver>();

/**
 * Registers a callback notified after every GraphQL network operation (`ExecuteGQL` and
 * `ExecuteGQLWithProgress`). Returns an unsubscribe function.
 */
export function RegisterNetworkDiagnosticObserver(observer: NetworkDiagnosticObserver): () => void {
    _networkDiagnosticObservers.add(observer);
    return () => {
        _networkDiagnosticObservers.delete(observer);
    };
}

/** The headers of a GraphQL HTTP response. */
export interface GraphQLResponseHeaders {
    get(name: string): string | null;
}

export type ResponseHeaderObserver = (headers: GraphQLResponseHeaders) => void;

const _responseHeaderObservers = new Set<ResponseHeaderObserver>();

/**
 * Registers a callback called with the headers of each GraphQL HTTP response. Returns an
 * unsubscribe function. An observer that throws does not affect the request or other observers.
 */
export function RegisterResponseHeaderObserver(observer: ResponseHeaderObserver): () => void {
    _responseHeaderObservers.add(observer);
    return () => {
        _responseHeaderObservers.delete(observer);
    };
}

type MaybeHeaders = { get?: (name: string) => string | null };

/**
 * Returns the response's headers when it has a `headers.get` function. A failed request
 * (graphql-request `ClientError`) carries its response on `error.response`.
 */
function responseHeadersOf(response: unknown): GraphQLResponseHeaders | null {
    if (!response || typeof response !== 'object') {
        return null;
    }
    const source = response instanceof Error ? (response as { response?: { headers?: MaybeHeaders } }).response : response;
    const headers = (source as { headers?: MaybeHeaders } | undefined)?.headers;
    return headers && typeof headers.get === 'function' ? (headers as GraphQLResponseHeaders) : null;
}

function notifyResponseHeaderObservers(response: unknown): void {
    const headers = _responseHeaderObservers.size > 0 ? responseHeadersOf(response) : null;
    if (!headers) {
        return;
    }
    for (const observer of _responseHeaderObservers) {
        try {
            observer(headers);
        } catch {
            // an observer failure never breaks the request
        }
    }
}

function generateHexId(byteCount: number): string {
    const g = globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } };
    if (g.crypto && typeof g.crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(byteCount);
        g.crypto.getRandomValues(bytes);
        let hex = '';
        for (let i = 0; i < bytes.length; i++) {
            hex += bytes[i].toString(16).padStart(2, '0');
        }
        return hex;
    }
    let fallback = '';
    for (let i = 0; i < byteCount; i++) {
        fallback += Math.floor(Math.random() * 256).toString(16).padStart(2, '0');
    }
    return fallback;
}

// define the shape for a RefreshToken function that can be called by the GraphQLDataProvider whenever it receives an exception that the JWT it has already is expired
export type RefreshTokenFunction = () => Promise<string>;

/**
 * The URL and credentials each GraphQL client was built with (recorded by CreateNewGraphQLClient).
 * A client's headers are fixed at construction, so a connect bringing different credentials must
 * build a new client rather than reuse one that would keep sending the old identity (#4887).
 */
const clientCredentials = new WeakMap<GraphQLClient, string>();

function credentialsKey(url: string, token: string, mjAPIKey: string, userAPIKey?: string): string {
    return JSON.stringify([url, token ?? null, mjAPIKey ?? null, userAPIKey ?? null]);
}

/**
 * State of the provider's graphql-ws WebSocket connection.
 * - 'connected': socket is open and ready
 * - 'disconnected': socket failed after graphql-ws exhausted its retries
 * - 'unknown': no active socket (never opened, or cleanly disposed). Consumers
 *   should treat this as "no signal" — not a failure.
 */
import {
    WS_KEEPALIVE_MS,
    WS_PONG_TIMEOUT_MS,
    WS_CONNECTION_ACK_TIMEOUT_MS,
    type SocketConnectionState,
} from './wsConstants';
export {
    WS_KEEPALIVE_MS,
    WS_PONG_TIMEOUT_MS,
    WS_CONNECTION_ACK_TIMEOUT_MS,
} from './wsConstants';
export type { SocketConnectionState } from './wsConstants';

/** Parameters passed to {@link GraphQLDataProvider.PreviewSmartFilter}. */
export interface SmartFilterPreviewParams {
    EntityName: string;
    Prompt: string;
    AlternateBaseView?: string;
    CurrentColumns?: string[];
    CurrentOrderBy?: string;
    CurrentViewType?: string;
    CurrentWhereClause?: string;
    CurrentSmartFilterPrompt?: string;
}

/** Result returned by {@link GraphQLDataProvider.PreviewSmartFilter}. */
export interface SmartFilterPreviewResult {
    Success: boolean;
    WhereClause: string;
    HasWhereClauseChange?: boolean;
    SmartFilterPrompt?: string;
    ClearFilter?: boolean;
    UserExplanation: string;
    ErrorMessage?: string;
    OrderBy?: string;
    Columns?: string[];
    AddColumns?: string[];
    RemoveColumns?: string[];
    ViewTypeName?: string;
    GroupByField?: string;
    ViewTypeConfigJson?: string;
}

/**
 * Callback invoked when token refresh fails irrecoverably (e.g., session fully expired).
 * The client application should use this to notify the user and force re-authentication.
 */
export type AuthenticationErrorCallback = (error: Error) => void;

interface QueuedEntityRecordNameRequest {
    entityName: string;
    compositeKey: CompositeKey;
    resolve: (value: EntityRecordNameResult) => void;
    reject: (reason: Error) => void;
}

/** One (entity, key) lookup in a coalesced batch; settling it settles every caller that asked for it. */
interface UniqueRecordNameBatchItem extends CoalescedCaller<EntityRecordNameResult> {
    key: string;
    entityName: string;
    compositeKey: CompositeKey;
    callers: QueuedEntityRecordNameRequest[];
}

/** The entity a BaseEntity event changed, as the record-name cache needs it. */
interface RecordNameSourceChange {
    Name: string;
    Info: EntityInfo | undefined;
}

// These fixed documents have no comments or string literals. Compact them
// once. Never normalize caller-supplied GraphQL or filter text this way.
function runViewsDocument(includeAggregates: boolean): string {
    const aggregates = includeAggregates ? 'AggregateResults { alias expression value error } AggregateExecutionTime' : '';
    return gql`
        query RunViewsQuery ($input: [RunViewGenericInput!]!) {
            RunViews(input: $input) {
                Columns PrimaryKeyColumnIndices RowsJSON EntityID UserViewRunID
                RowCount TotalRowCount ExecutionTime Success ErrorMessage ${aggregates}
            }
        }
    `.trim().replace(/\s+/g, ' ');
}

const RUN_VIEWS_QUERY = runViewsDocument(false);
const RUN_VIEWS_WITH_AGGREGATES_QUERY = runViewsDocument(true);
// Checked results are reconstructed solely from columns and tuples. Unlike the
// ordinary RunViews envelope, neither result level exposes entity IDs or key indices.
const RUN_VIEWS_CACHE_CHECK_QUERY = gql`
    query RunViewsWithCacheCheckQuery($input: [RunViewWithCacheCheckInput!]!) {
        RunViewsWithCacheCheck(input: $input) {
            success errorMessage
            results {
                viewIndex status maxUpdatedAt rowCount
                aggregateResults { expression alias value error }
                errorMessage Columns RowsJSON
                differentialData { Columns RowsJSON deletedRecordIDs }
            }
        }
    }
`.trim().replace(/\s+/g, ' ');

/** RunView and RunViews carry columnar tuples or legacy rows alongside the result metadata. */
type RunViewWireResult = Omit<RunViewResult, 'Results'> & {
    EntityID?: string;
    Columns?: string[] | null;
    PrimaryKeyColumnIndices?: number[] | null;
    RowsJSON?: string | null;
    Results?: Array<Record<string, unknown>> | null;
};

/** Dense batches cross the worker boundary as tuples only. Other replies already contain Results. */
type DenseKernelView = Omit<RunViewWireResult, 'Results' | 'RowsJSON'> & { RowsJSON: string };

/** A stale checked view carries only one row representation between tabs. */
type DenseCheckedView<T> = Omit<RunViewWithCacheCheckResult<T>, 'results'> & {
    Columns?: string[];
    RowsJSON: string;
};

/** The RunQueriesWithCacheCheck response as it arrives over GraphQL. */
interface RunQueriesCacheCheckGQLResponse {
    success: boolean;
    errorMessage?: string;
    results: Array<{
        queryIndex: number;
        queryId: string;
        status: string;
        Results?: string;
        maxUpdatedAt?: string;
        rowCount?: number;
        errorMessage?: string;
        definitionHash?: string | null;
    }>;
}

/**
 * Options for {@link GraphQLDataProvider.ExecuteGQL}.
 */
export interface ExecuteGQLOptions {
    /** Recheck a scoped request before refreshing an expired token and again before replaying it. */
    CheckRetryScope?: () => void;
    /**
     * The entities a mutation is known to write. After a mutation the provider drops its RunView
     * dedup-linger entries; with this set, only the entries touching these entities are dropped
     * instead of every entry. The entity `Save()`/`Delete()` paths pass their own entity — the same
     * scope the local BaseEntity save/delete event already invalidates. Leave it unset for any
     * mutation whose writes are not known up front (Remote Operations, Actions, agent runs): those
     * drop everything, because a stale replay is worse than a re-query. Ignored for queries.
     *
     * Rows a server-side save hook writes to OTHER entities are outside the scope, exactly as they
     * were before mutations invalidated at all; code that reads such rows right after the save can
     * call `InvalidateRunViewDedupCache()` itself.
     */
    AffectedEntityNames?: readonly string[];
}

/** One logical lookup, including every caller waiting for this exact name in the current window. */
interface DatasetStatusCheck extends CoalescedCaller<DatasetStatusResultType> {
    datasetName: string;
    callers: CoalescedCaller<DatasetStatusResultType>[];
}

interface DatasetStatusScope {
    userId: string;
    queue: Map<string, DatasetStatusCheck>;
    pending: Set<DatasetStatusCheck>;
    timer?: ReturnType<typeof setTimeout>;
}

/**
 * One dispatcher lifecycle frame for a durable workflow run (task graph), as delivered by the
 * `taskGraphFrames` subscription. Mirrors the server's `TaskGraphFrameNotification` — the graph's
 * owner is a server-side filter key and never appears here.
 */
export interface TaskGraphFrameEvent {
    /** What happened — 'TaskStarted' | 'TaskCompleted' | 'TaskFailed' | 'TaskBlocked' | 'TaskSkipped'
     *  | 'TaskAwaitingHuman' | 'GraphSettled' | 'GateDecision' | 'ClaimChanged' | 'PassCompleted'
     *  | 'GraphPaused' | 'GraphResumed' | 'BreakpointHit' | 'NodeProgress'. Open string so a newer
     *  server can add kinds without breaking an older client, which should ignore what it does not know. */
    kind: string;
    parentTaskId: string;
    taskId?: string;
    taskName?: string;
    status?: string;
    errorMessage?: string;
    assignedUserId?: string;
    completedCount?: number;
    totalCount?: number;
    /** GateDecision */
    edgeId?: string;
    dependsOnTaskId?: string;
    verdict?: 'satisfied' | 'notTaken' | 'held';
    conditionText?: string;
    reason?: string;
    /** ClaimChanged */
    claimEvent?: 'claimed' | 'heartbeat-lost' | 'reclaimed' | 'retry-scheduled';
    claimedBy?: string;
    claimExpiresAt?: string;
    /** On a 'retry-scheduled' claim event: which retry is coming, counting from 1. */
    attempt?: number;
    /** On a 'retry-scheduled' claim event: the earliest moment the retry may run. */
    nextAttemptAt?: string;
    /** PassCompleted */
    passNumber?: number;
    eligibleCount?: number;
    heldCount?: number;
    claimedCount?: number;
    /** The dispatcher instance's own load across every graph — not this graph's in-flight count. */
    instanceInFlightCount?: number;
    /** NodeProgress */
    progressMessage?: string;
    progressPercent?: number;
    date?: string;
}

/**
 * Shared, stateless FieldMapper instance. FieldMapper holds no per-call state (only static
 * prefix constants), so a single shared instance is reused everywhere instead of allocating a
 * new FieldMapper per row in the RunView(s) deserialization loops (ConvertBackToMJFields) and
 * per query in the field-list builders.
 */
const SharedFieldMapper = new FieldMapper();

/** RO-3 attached-progress subscription opened per-call (filtered by a client-generated channelId). */
const REMOTE_OP_PROGRESS_SUBSCRIPTION = gql`subscription RemoteOperationProgress($channelId: ID!) {
    RemoteOperationProgress(channelId: $channelId) {
        ChannelId
        ProgressJSON
    }
}`;

/**
 * The GraphQLProviderConfigData class is used to configure the GraphQLDataProvider. It is passed to the Config method of the GraphQLDataProvider
 */
export class GraphQLProviderConfigData extends ProviderConfigDataBase {
    /**
     * Token is the JWT token that is used to authenticate the user with the server
     */
    get Token(): string { return this.Data.Token }

    set Token(token: string) { this.Data.Token = token}

    /**
     * This optional parameter is used when using a shared secret key that is static and provided by the publisher of the MJAPI server. Providing this value will result in
     * a special header x-mj-api-key being set with this value in the HTTP request to the server. This is useful when the server is configured to require this key for certain requests.
     *
     * WARNING: This should NEVER BE USED IN A CLIENT APP like a browser. The only suitable use for this is if you are using GraphQLDataProvider on the server side from another MJAPI, or
     * some other secure computing environment where the key can be kept secure.
     */
    get MJAPIKey(): string { return this.Data.MJAPIKey }
    set MJAPIKey(key: string) { this.Data.MJAPIKey = key }

    /**
     * This optional parameter is used when authenticating with a MemberJunction user API key (format: mj_sk_*).
     * When provided, it will be sent in the X-API-Key header. This authenticates as the specific user who owns the API key.
     *
     * Unlike MJAPIKey (system key), this is a user-specific key that can be used for automated access on behalf of a user.
     * Use this when you want to make API calls as a specific user without requiring OAuth authentication.
     */
    get UserAPIKey(): string { return this.Data.UserAPIKey }
    set UserAPIKey(key: string) { this.Data.UserAPIKey = key }

    /**
     * URL is the URL to the GraphQL endpoint
     */
    get URL(): string { return this.Data.URL }
    /**
     * WSURL is the URL to the GraphQL websocket endpoint. This is used for subscriptions, if you are not using subscriptions, you can pass in a blank string for this
     */
    get WSURL(): string { return this.Data.WSURL }

    /**
     * URL of the MJAPI server for routes other than GraphQL, such as `/oauth/*` and `/media/*` (MJ #5674),
     * set from the host's `MJAPI_URI`. `undefined` when the host has not configured one; callers then keep
     * their pre-#5674 behaviour.
     */
    get MJAPIURL(): string | undefined { return ResolveMJAPIURL(this.Data.MJAPIURL) }
    set MJAPIURL(url: string) { this.Data.MJAPIURL = url }

    /**
     * Opt in to logging the *values* of GraphQL variables when a request fails.
     *
     * Defaults to `false`, in which case a failed request logs the operation's
     * diagnostics plus the variables' **shape** (key names and value types) — enough
     * to answer "was the field sent?", "was it empty?", "is the nesting right?" —
     * but never a value.
     *
     * Set to `true` while debugging to log values verbatim. Do this only in a
     * development environment: the values of a mutation's input routinely include
     * credentials, and console output on a server is typically captured to a
     * persistent log file that outlives any later rotation of the secret.
     *
     * This mirrors the server-side `loggingSettings.graphql.logVariables` tier, which
     * is likewise off by default.
     *
     * @default false
     */
    get LogVariableValues(): boolean { return this.Data.LogVariableValues === true }
    set LogVariableValues(value: boolean) { this.Data.LogVariableValues = value }

    /**
     * RefreshTokenFunction is a function that can be called by the GraphQLDataProvider whenever it receives an exception that the JWT it has already is expired
     */
    get RefreshTokenFunction(): RefreshTokenFunction { return this.Data.RefreshFunction }

    /**
     * Optional callback invoked when token refresh fails irrecoverably.
     * Use this to notify the user and force re-authentication (e.g., logout and redirect to login).
     */
    get OnAuthenticationError(): AuthenticationErrorCallback | undefined { return this.Data.OnAuthenticationError }
    set OnAuthenticationError(callback: AuthenticationErrorCallback | undefined) { this.Data.OnAuthenticationError = callback }


    /**
     *
     * @param token Token is the JWT token that is used to authenticate the user with the server
     * @param url the URL to the GraphQL endpoint
     * @param wsurl the URL to the GraphQL websocket endpoint. This is used for subscriptions, if you are not using subscriptions, you can pass in a blank string for this
     * @param refreshTokenFunction is a function that can be called by the GraphQLDataProvider whenever it receives an exception that the JWT it has already is expired
     * @param MJCoreSchemaName the name of the MJ Core schema, if it is not the default name of __mj
     * @param includeSchemas optional, an array of schema names to include in the metadata. If not passed, all schemas are included
     * @param excludeSchemas optional, an array of schema names to exclude from the metadata. If not passed, no schemas are excluded
     * @param mjAPIKey optional, a shared secret key that is static and provided by the publisher of the MJAPI server.
     * @param userAPIKey optional, a user-specific API key (mj_sk_* format) for authenticating as a specific user
     * @param onAuthenticationError optional callback invoked when token refresh fails irrecoverably
     */
    constructor(token: string,
                url: string,
                wsurl: string,
                refreshTokenFunction: RefreshTokenFunction,
                MJCoreSchemaName?: string,
                includeSchemas?: string[],
                excludeSchemas?: string[],
                mjAPIKey?: string,
                userAPIKey?: string,
                onAuthenticationError?: AuthenticationErrorCallback) {
        super(
                {
                    Token: token,
                    URL: url,
                    WSURL: wsurl,
                    MJAPIKey: mjAPIKey,
                    UserAPIKey: userAPIKey,
                    RefreshTokenFunction: refreshTokenFunction,
                    OnAuthenticationError: onAuthenticationError,
                },
                MJCoreSchemaName,
                includeSchemas,
                excludeSchemas
            );
    }
}



// WS_KEEPALIVE_MS, WS_PONG_TIMEOUT_MS, and WS_CONNECTION_ACK_TIMEOUT_MS live in ./wsConstants.ts
// so the lightweight @memberjunction/graphql-dataprovider/worker entry point does not import this module.

// The GraphQLDataProvider implements both the IEntityDataProvider and IMetadataProvider interfaces.
/**
 * The GraphQLDataProvider class is a data provider for MemberJunction that implements the IEntityDataProvider, IMetadataProvider, IRunViewProvider, IRunQueryProvider interfaces and connects to the
 * MJAPI server using GraphQL. This class is used to interact with the server to get and save data, as well as to get metadata about the entities and fields in the system.
 */
export class GraphQLDataProvider extends ProviderBase implements IEntityDataProvider, IMetadataProvider {
    /**
     * Opt-in verbose logging for the real-time cache-invalidation subscription. Off by default — these
     * messages fire on every cross-server save/delete and flood the console. Set to `true` (e.g. from
     * the console: `GraphQLDataProvider.VerboseCacheInvalidationLogging = true`) only when debugging
     * cache-invalidation / cross-server sync behavior.
     */
    public static VerboseCacheInvalidationLogging = false;

    /**
     * Controls whether concurrent `GetEntityRecordName` calls within the same microtask turn
     * are coalesced into a single batched `GetEntityRecordNames` network request.
     */
    public static CoalesceEntityRecordNames: boolean = true;

    /**
     * Off switch for the per-connection record-name cache. When false, every `GetEntityRecordName(s)`
     * call goes to the server (still coalesced when {@link CoalesceEntityRecordNames} is on), no name
     * is stored, and the synchronous `*CachedRecordName*` accessors report nothing cached.
     */
    public static CacheEntityRecordNames: boolean = true;

    /**
     * The GraphQL `extensions.code` the record-name resolvers attach to an entity read refusal.
     * A denial drops the cached name; any other failure keeps it.
     */
    private static readonly RECORD_NAME_FORBIDDEN_CODE = 'FORBIDDEN';

    /**
     * Global Object Store key — follows BaseSingleton's naming convention so the
     * singleton is discoverable in the same way as BaseSingleton-derived classes.
     *
     * NOTE: GraphQLDataProvider cannot extend BaseSingleton because it already
     * extends ProviderBase (TypeScript single-inheritance constraint). Instead we
     * use GetGlobalObjectStore() directly with the same key format.
     */
    private static readonly _globalStoreKey = '___SINGLETON__GraphQLDataProvider';

    /**
     * Writable fields on specific entities that are computed or mutated server-side inside
     * `BaseEntity.Save()` subclasses (e.g. `MJUserViewEntityServer` generating `WhereClause`,
     * `SmartFilterWhereClause`, and `SmartFilterExplanation` via AI or stamping approval fields).
     * Even when clean on the client, these fields must be requested in the GraphQL `Update`
     * selection set so the client entity and local engine caches receive the server-derived values.
     */
    private static readonly _serverDerivedUpdateFieldsByEntity: ReadonlyMap<string, ReadonlySet<string>> = new Map([
        [
            'MJ: User Views',
            new Set([
                'WhereClause',
                'SmartFilterWhereClause',
                'SmartFilterExplanation',
                'ApprovedByUserID',
                'ApprovedAt',
                'ApprovedFingerprint',
            ]),
        ],
        [
            'MJ: Queries',
            new Set([
                'ApprovedByUserID',
                'ApprovedAt',
                'ApprovedFingerprint',
                'UsesTemplate',
                'TechnicalDescription',
                'EmbeddingVector',
                'EmbeddingModelID',
            ]),
        ],
    ]);

    /**
     * Returns the singleton instance of GraphQLDataProvider.
     * Uses the Global Object Store to guarantee a single instance across the
     * entire process, even if bundlers duplicate this module.
     */
    public static get Instance(): GraphQLDataProvider {
        const g = GetGlobalObjectStore();
        return g ? g[GraphQLDataProvider._globalStoreKey] as GraphQLDataProvider : undefined;
    }

    constructor(ignoreExistingSingleton: boolean = false) {
        super();
        if (!ignoreExistingSingleton) {
            const g = GetGlobalObjectStore();
            if (g && g[GraphQLDataProvider._globalStoreKey]) {
                const existing = g[GraphQLDataProvider._globalStoreKey] as GraphQLDataProvider;
                // Allow a more-specific UI-layer subclass (e.g. AngularGraphQLDataProvider) constructed
                // prior to Config() to upgrade an unconfigured base singleton, while preserving strict
                // singleton identity for same-class or already-configured instances.
                if (this.constructor === GraphQLDataProvider || existing instanceof this.constructor || existing.ConfigData) {
                    return existing as this;
                }
            }
            if (g) {
                g[GraphQLDataProvider._globalStoreKey] = this;
            }
        }
    }

    /**
     * Lifecycle hook invoked around background transport operations (WebSocket connection
     * creation/teardown, ping/pong watchdog timers, subscription frame listeners, and periodic
     * maintenance intervals) that should not trigger host UI framework render/tick cycles on
     * every frame.
     *
     * Default implementation executes `fn()` directly with zero framework coupling. UI framework
     * subclasses override this hook to run background transport I/O outside their framework's
     * automatic change-detection tracking.
     */
    protected ExecuteInBackgroundScope<T>(fn: () => T): T {
        return fn();
    }

    private _client: GraphQLClient;
    private _configData: GraphQLProviderConfigData;
    private _sessionId: string;
    private _aiClient: GraphQLAIClient;
    private _refreshPromise: Promise<void> | null = null;
    private _dynamicHeaders: Map<string, string> = new Map();
    private _platformKey: DatabasePlatform = DEFAULT_DATABASE_PLATFORM;

    /**
     * Returns the database platform key reported by the connected server
     * (e.g. `'sqlserver'` or `'postgresql'`), learned from the
     * `CurrentDatabasePlatform` query batched into {@link GetCurrentUser}.
     * Defaults to {@link DEFAULT_DATABASE_PLATFORM} until the first response.
     */
    public override get PlatformKey(): DatabasePlatform {
        return this._platformKey;
    }

    public get ConfigData(): GraphQLProviderConfigData {
        return this._configData;
    }


    /**
     * Gets the AI client for executing AI operations through GraphQL.
     * The client is lazily initialized on first access.
     * @returns The GraphQLAIClient instance
     */
    public get AI(): GraphQLAIClient {
        if (!this._aiClient) {
            this._aiClient = new GraphQLAIClient(this);
        }
        return this._aiClient;
    }

    /**
     * This getter is not implemented for the GraphQLDataProvider class.
     */
    public get DatabaseConnection(): any {
        throw new Error("DatabaseConnection not implemented for the GraphQLDataProvider");
    }

    /**
     * Spec-based query execution is not supported by this provider.
     */
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec, _contextUser?: UserInfo): Promise<RunQueryResult> {
        throw new Error('ExecuteQueryFromSpec is not supported by this provider.');
    }

    /**
     * The connection string for each GraphQLProvider instance is simply the URL for the GraphQL endpoint. This is because each GraphQLDataProvider instance can be configured with a different URL and each URL
     * is a unique combination of host/port/etc.
     */
    public get InstanceConnectionString(): string {
        return this._configData.URL
    }

    public GenerateUUID() {
        return uuidv4();
    }

    /**
     * The GraphQLDataProvider uses a prefix for local storage that is equal to the URL of the GraphQL endpoint. This is because the GraphQLDataProvider can be configured multiple times with different URLs and each
     * configuration will have its own local storage. This is useful when you want to have multiple connections to different servers and you don't want the local storage to be shared between them. The URL is 
     * normalized to remove special characters and replace anything other than alphanumeric characters with an underscore.
     */
    protected override get LocalStoragePrefix(): string {
        if (this._configData === undefined || this._configData.URL === undefined) {
            throw new Error("GraphQLDataProvider: ConfigData is not set. Please call Config() first.");
        }

        const replacementString = this._configData.URL.replace(/[^a-zA-Z0-9]/g, '_');
        return replacementString + "."; // add a period at the end to separate the prefix from the key
    }

    /**
     * Retrieves the stored session ID from the LocalStorageProvider if available.
     * If no session ID is found, returns null.
     * The session ID is stored using the same storage mechanism as other persistent data
     * with a key specific to the current URL to ensure uniqueness across different 
     * server connections.
     * 
     * @returns The stored session ID or null if not found
     */
    public async GetStoredSessionID(): Promise<string> {
        try {
            const ls = this.LocalStorageProvider;
            if (ls) {
                const key = this.LocalStoragePrefix + "sessionId";
                // Session ID is a plain string — typed retrieval avoids the generic 'unknown' default.
                const storedSession = await ls.GetItem<string>(key);
                return storedSession;
            }
            return null;
        } catch (e) {
            // If any error occurs, return null
            console.error("Error retrieving session ID from local storage:", e);
            return null;
        }
    }

    /**
     * Stores the session ID using the configured LocalStorageProvider for persistence.
     * Uses the same URL-specific key pattern as other storage methods to ensure
     * proper isolation between different server connections.
     * 
     * @param sessionId The session ID to store
     */
    private async saveStoredSessionID(sessionId: string): Promise<void> {
        try {
            const ls = this.LocalStorageProvider;
            if (ls) {
                const key = this.LocalStoragePrefix + "sessionId";
                await ls.SetItem(key, sessionId);
            }
        } catch (e) {
            // Silently fail if storage is not available
        }
    }

    public async GetPreferredUUID(_forceRefreshSessionId?: boolean): Promise<string> {
        // Always generate a fresh per-tab/runtime UUID rather than reusing a shared
        // localStorage sessionId across browser tabs. Sharing a single sessionId in
        // localStorage caused other tabs in the same browser to treat remote
        // CacheInvalidation events as self-originated (OriginSessionID === this.sessionId)
        // and silently drop cross-tab updates.
        return this.GenerateUUID();
    }


    /**
     * This method configures the class instance. If separateConnection is false or not provided, the global/static variables are set that means that the Config() call
     * will affect all callers to the GraphQLDataProvider including via wrappers like the Metadata class. If separateConnection is true, then the instance variables are set
     * and only this instance of the GraphQLDataProvider will be affected by the Config() call.
     * @important If separateConnection is true, metadata for the provider will be loaded but will NOT affect the Metadata class/singleton. 
     * This is because the Metadata class is a singleton that binds to the first Config() call in the process where separateConnection is falsy. 
     * @param configData 
     * @param separateConnection 
     * @returns 
     */
    public async Config(configData: GraphQLProviderConfigData, providerToUse?: IMetadataProvider, separateConnection?: boolean, forceRefreshSessionId?: boolean): Promise<boolean> {
        try {
            await this.connectClient(configData, separateConnection, forceRefreshSessionId);
            const result = await super.Config(configData); // now parent class can do it's config
            if (!separateConnection && GraphQLDataProvider.Instance === this) {
                this.initOrUpdateSharedTabKernel();
            }
            return result;
        }
        catch (e) {
            LogError(e);
            throw (e)
        }
    }

    /**
     * The authenticate-only half of {@link Config}, for embedded/anonymous surfaces that only make
     * their own GraphQL calls. After it resolves, {@link ExecuteGQL} works. No metadata is fetched,
     * so entity metadata (`Entities`, `EntityByName`, `RunView`, `GetEntityObject`) is NOT available
     * until the full boot runs (`SetupGraphQLClient`, or {@link Config}) on this same instance.
     * Uses the shared singleton connection (a secondary instance keeps its own). A later Connect/Config with a different URL,
     * token or API key rebuilds that connection's client (keeping the session id).
     */
    public async Connect(configData: GraphQLProviderConfigData): Promise<void> {
        await this.connectClient(configData, false, false);
    }

    /**
     * The connection half of {@link Config}: stores the config, resolves the session id and creates the
     * GraphQL client (this instance's own client when separateConnection is true or this is not the
     * global singleton, otherwise the shared singleton client, which is reused unless the credentials
     * changed). Loads no metadata.
     */
    private async connectClient(configData: GraphQLProviderConfigData, separateConnection?: boolean, forceRefreshSessionId?: boolean): Promise<void> {
        // Enhanced logging to diagnose token issues
        // const tokenPreview = configData.Token ? `${configData.Token.substring(0, 20)}...${configData.Token.substring(configData.Token.length - 10)}` : 'NO TOKEN';
        // console.log('[GraphQL] Config called with token:', {
        //     tokenPreview,
        //     tokenLength: configData.Token?.length,
        //     separateConnection,
        //     hasRefreshFunction: !!configData.Data?.RefreshTokenFunction
        // });

        // A queued check or a failed batch's fallback must never migrate to a new connection.
        if (this._client && (separateConnection || forceRefreshSessionId || GraphQLDataProvider.Instance !== this ||
            this.isBuiltWithOtherCredentials(this._client, configData))) {
            this.cancelDatasetStatusChecks();
        }

        // CRITICAL: Always set this instance's _configData first
        // This ensures BuildDatasetFilterFromConfig() can access ConfigData.IncludeSchemas
        const previousUrl = this._configData?.URL;
        this._configData = configData;
        if (previousUrl !== undefined && previousUrl !== configData.URL) {
            this._platformKey = DEFAULT_DATABASE_PLATFORM;
        }
        this.setTimeZoneHeader();

        // An instance that is not the global singleton (built while the global-store slot was
        // parked) owns its own connection, even when a re-entry path omits the flag:
        // ProviderBase.Refresh() re-runs Config(this._ConfigData) without separateConnection.
        // Taking the shared branch from such an instance would hand the global provider this
        // instance's credentials, and every global call would then run as its user (#4887).
        if (separateConnection || GraphQLDataProvider.Instance !== this) {
            // Get UUID after setting the configData, so that it can be used to get any stored session ID
            this._sessionId = await this.GetPreferredUUID(forceRefreshSessionId);;

            this._client = this.CreateNewGraphQLClient(configData.URL, configData.Token, this._sessionId, configData.MJAPIKey, configData.UserAPIKey);
            // Store the session ID for this connection
            await this.saveStoredSessionID(this._sessionId);
        }
        else {
            // Update the singleton instance
            GraphQLDataProvider.Instance._configData = configData;

            if (GraphQLDataProvider.Instance._sessionId === undefined || forceRefreshSessionId) {
                GraphQLDataProvider.Instance._sessionId = await this.GetPreferredUUID(forceRefreshSessionId);
            }

            // Create the client if there is none, or rebuild it (same session id) when this config
            // brings different credentials — e.g. an anonymous connect upgraded to a login.
            const existing = GraphQLDataProvider.Instance._client;
            if (!existing || this.isBuiltWithOtherCredentials(existing, configData))
                GraphQLDataProvider.Instance._client = this.CreateNewGraphQLClient(configData.URL, configData.Token, GraphQLDataProvider.Instance._sessionId, configData.MJAPIKey, configData.UserAPIKey);

            // Store the session ID for the global instance
            await GraphQLDataProvider.Instance.saveStoredSessionID(GraphQLDataProvider.Instance._sessionId);

            // CRITICAL: Sync this instance with the singleton
            // This ensures ExecuteGQL() can use this._client.request()
            this._sessionId = GraphQLDataProvider.Instance._sessionId;
            this._client = GraphQLDataProvider.Instance._client;

            this.initOrUpdateSharedTabKernel();
            if (this._sharedTabKernel && configData.Token) {
                this._sharedTabKernel.UpdateAuthToken(configData.Token, Boolean(configData.Data?.RefreshTokenFunction));
            }
        }
    }

    /**
     * Sends this runtime's IANA time zone on every request (`x-mj-timezone`), so the server works
     * date tokens out in the caller's zone. A value the host set first is kept; where `Intl` gives
     * no zone, nothing is sent and the server uses UTC.
     */
    private setTimeZoneHeader(): void {
        const timeZone = GetLocalTimeZone();
        if (timeZone && !this._dynamicHeaders.has(TIME_ZONE_HEADER)) {
            this.SetDynamicHeader(TIME_ZONE_HEADER, timeZone);
        }
    }

    /**
     * True when `client` was built with a URL or credentials other than `configData`'s. A client this
     * class did not record (a subclass's own CreateNewGraphQLClient, a test harness) is kept as-is.
     */
    private isBuiltWithOtherCredentials(client: GraphQLClient, configData: GraphQLProviderConfigData): boolean {
        const builtWith = clientCredentials.get(client);
        return builtWith !== undefined &&
            builtWith !== credentialsKey(configData.URL, configData.Token, configData.MJAPIKey, configData.UserAPIKey);
    }

    public get sessionId(): string {
        return this._sessionId;
    }

    protected get AllowRefresh(): boolean {
        return true; // this provider doesn't have any issues with allowing refreshes at any time
    }

    /**
     * Sets a dynamic header that will be included in all subsequent GraphQL requests.
     * Dynamic headers survive token refreshes and client re-creation.
     *
     * This is useful for passing per-session context (e.g., organization selection)
     * that the server needs on every request but isn't part of the auth token.
     *
     * @param key The header name (e.g., 'x-organization-id')
     * @param value The header value
     */
    public SetDynamicHeader(key: string, value: string): void {
        if (this._dynamicHeaders.get(key) !== value) {
            this.beforeDatasetHeaderChange(key);
        }
        this._dynamicHeaders.set(key, value);
        if (this._client) {
            this._client.setHeader(key, value);
        }
        // Also update the singleton's client if this instance is the singleton
        if (GraphQLDataProvider.Instance &&
            GraphQLDataProvider.Instance !== this &&
            GraphQLDataProvider.Instance._configData === this._configData) {
            if (GraphQLDataProvider.Instance._dynamicHeaders.get(key) !== value) {
                GraphQLDataProvider.Instance.beforeDatasetHeaderChange(key);
            }
            GraphQLDataProvider.Instance._dynamicHeaders.set(key, value);
            if (GraphQLDataProvider.Instance._client) {
                GraphQLDataProvider.Instance._client.setHeader(key, value);
            }
        }
    }

    /**
     * Removes a previously set dynamic header. The header will no longer be
     * included in subsequent GraphQL requests.
     *
     * @param key The header name to remove
     */
    public RemoveDynamicHeader(key: string): void {
        if (this._dynamicHeaders.has(key)) {
            this.beforeDatasetHeaderChange(key);
            this._dynamicHeaders.delete(key);
        }
        if (this._client) {
            // graphql-request's setHeader with empty string effectively removes it;
            // but to be safe, we recreate with all current headers
            this._client.setHeader(key, '');
        }
        if (GraphQLDataProvider.Instance &&
            GraphQLDataProvider.Instance !== this &&
            GraphQLDataProvider.Instance._configData === this._configData) {
            if (GraphQLDataProvider.Instance._dynamicHeaders.has(key)) {
                GraphQLDataProvider.Instance.beforeDatasetHeaderChange(key);
                GraphQLDataProvider.Instance._dynamicHeaders.delete(key);
            }
            if (GraphQLDataProvider.Instance._client) {
                GraphQLDataProvider.Instance._client.setHeader(key, '');
            }
        }
    }

    /**
     * Returns a read-only copy of all currently set dynamic headers.
     */
    public GetDynamicHeaders(): ReadonlyMap<string, string> {
        return this._dynamicHeaders;
    }

    protected async GetCurrentUser(): Promise<UserInfo> {
        const d = await this.ExecuteGQL(this._currentUserQuery, null);
        if (d) {
            // convert the user and the user roles _mj__*** fields back to __mj_***
            const convertedUser = this.ConvertBackToMJFields(d.CurrentUser) as Record<string, unknown> & {
                Roles?: Record<string, unknown>[];
            };
            const { Roles: rawRoles, ...userFields } = convertedUser;
            const roles = (rawRoles ?? []).map((r: Record<string, unknown>) => this.ConvertBackToMJFields(r));
            // Drop the transport `Roles` field so UserInfo only sees the converted UserRoles copy.
            const userInfo = new UserInfo(this, {...userFields, UserRoles: roles});

            // Auto-stamp TenantContext from the batched CurrentUserTenantContext query.
            // The server serializes whatever TenantContext the middleware set.
            // This makes plugins stack-layer agnostic — no client-side code needed.
            if (d.CurrentUserTenantContext && typeof d.CurrentUserTenantContext === 'object') {
                userInfo.TenantContext = d.CurrentUserTenantContext as TenantContext;
            }

            // Record the server's real database platform from the batched CurrentDatabasePlatform query
            // so client-side PlatformSQL resolution (e.g., RunView params, entity grid OrderBy) selects
            // the matching dialect variant instead of always falling back to sqlserver.
            if (typeof d.CurrentDatabasePlatform === 'string' && d.CurrentDatabasePlatform.length > 0) {
                this._platformKey = ResolvePlatformKey({ PlatformKey: d.CurrentDatabasePlatform });
            }

            return userInfo;
        }
    }


    /**************************************************************************/
    // START ---- IRunQueryProvider
    /**************************************************************************/
    protected async InternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        // This is the internal implementation - pre/post processing is handled by ProviderBase.RunQuery()
        this.refuseServerOnlyQueryParams(params);
        if (params.SQL) {
            return this.RunAdhocQuery(params.SQL, params.MaxRows, params.TimeoutSeconds, params.StartRow);
        }
        else if (params.QueryID) {
            return this.RunQueryByID(params.QueryID, params.CategoryID, params.CategoryPath, contextUser, params.Parameters, params.MaxRows, params.StartRow, params.Enrichment, params.DataSource);
        }
        else if (params.QueryName) {
            return this.RunQueryByName(params.QueryName, params.CategoryID, params.CategoryPath, contextUser, params.Parameters, params.MaxRows, params.StartRow, params.Enrichment, params.DataSource);
        }
        else {
            throw new Error("No SQL, QueryID, or QueryName provided to RunQuery");
        }
    }

    /**
     * `RequireApproved` and `ServerParameters` are honoured only by server code, and no GraphQL run
     * input carries them, so a browser run that sets either throws rather than running without it.
     */
    private refuseServerOnlyQueryParams(params: RunQueryParams): void {
        if (params.RequireApproved || params.ServerParameters !== undefined) {
            throw new Error('RequireApproved and ServerParameters are set only by server code; a run sent from the browser cannot carry them.');
        }
    }

    /**
     * Executes an ad-hoc SQL query via the ExecuteAdhocQuery GraphQL resolver.
     * The server validates the SQL (SELECT/WITH only) and executes on a read-only connection.
     */
    protected async RunAdhocQuery(sql: string, maxRows?: number, timeoutSeconds?: number, startRow?: number): Promise<RunQueryResult> {
        const query = gql`
            query ExecuteAdhocQuery($input: AdhocQueryInput!) {
                ExecuteAdhocQuery(input: $input) {
                    ${this.QueryReturnFieldList}
                }
            }
        `;

        const input: { SQL: string; TimeoutSeconds?: number; MaxRows?: number; StartRow?: number } = { SQL: sql };
        if (timeoutSeconds !== undefined) {
            input.TimeoutSeconds = timeoutSeconds;
        }
        if (maxRows !== undefined) {
            input.MaxRows = maxRows;
        }
        if (startRow !== undefined) {
            input.StartRow = startRow;
        }

        const result = await this.ExecuteGQL(query, { input });
        if (result?.ExecuteAdhocQuery) {
            return this.TransformQueryPayload(result.ExecuteAdhocQuery);
        }
        return {
            QueryID: '',
            QueryName: 'Ad-Hoc Query',
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: 'Ad-hoc query execution failed — no response from server'
        };
    }

    /**
     * Resolves a RunQuery request for the RunQuery cache from `QueryEngine` — the engine bound to
     * this provider's connection — rather than from the metadata object, which holds no saved
     * queries unless the provider is configured with `LoadQueryMetadata`. The answer names the
     * cache slot (the resolved query's ID, name and category path), the `Context.*` tokens the query
     * reads (so a result that depends on the user or the day is not reused across them), and whether
     * `user` may run it (`MJQueryEntityExtended.UserCanRun`). No `definition`: the server validates a
     * client's slots. Non-throwing: an engine that is not loaded, or a lookup that fails, answers
     * unresolvable, and the cache gate falls back to its warmer rule.
     */
    protected override ResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
        try {
            const engine = this.cacheQueryEngine();
            const query = engine ? GraphQLDataProvider.findCacheQuery(engine, params) : undefined;
            if (!engine || !query) {
                return { resolvable: false, authorized: false };
            }
            return {
                resolvable: true,
                authorized: !user || query.UserCanRun(user).canRun,
                categoryPath: query.CategoryPath,
                queryName: query.Name,
                contextTokens: GraphQLDataProvider.queryContextTokens(engine, query.ID),
                queryId: query.ID
            };
        } catch (e) {
            LogStatusEx({ message: `ResolveQueryCacheAuthorization: resolution failed (${e instanceof Error ? e.message : String(e)}) — treating as unresolvable.`, verboseOnly: true });
            return { resolvable: false, authorized: false };
        }
    }

    /** The loaded `QueryEngine` for this provider's connection, or null while it is not loaded. */
    private cacheQueryEngine(): QueryEngine | null {
        const engine = QueryEngine.GetProviderInstance(this, QueryEngine) as QueryEngine;
        return engine.Loaded ? engine : null;
    }

    /**
     * The query a request names: by ID when it has one, otherwise by name (case- and
     * whitespace-insensitive), where a stated category path must also match.
     */
    private static findCacheQuery(engine: QueryEngine, params: RunQueryParams): MJQueryEntityExtended | undefined {
        if (params.QueryID) {
            return engine.Queries.find(q => UUIDsEqual(q.ID, params.QueryID));
        }
        const name = params.QueryName?.trim().toLowerCase();
        if (!name) {
            return undefined;
        }
        const path = params.CategoryPath?.trim().toLowerCase();
        return engine.Queries.find(q => q.Name?.trim().toLowerCase() === name
            && (!path || q.CategoryPath?.trim().toLowerCase() === path));
    }

    /** The `Context.*` tokens query `queryID` reads, with every query it composes and their platform variants. */
    private static queryContextTokens(engine: QueryEngine, queryID: string): ContextToken[] {
        return FindQueryContextTokens(
            queryID,
            id => [engine.Queries.find(q => UUIDsEqual(q.ID, id))?.SQL, ...engine.QuerySQLs.filter(s => UUIDsEqual(s.QueryID, id)).map(s => s.SQL)],
            id => engine.Dependencies.filter(d => UUIDsEqual(d.QueryID, id)).map(d => d.DependsOnQueryID)
        );
    }

    protected async InternalRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        // This is the internal implementation - pre/post processing is handled by ProviderBase.RunQueries()
        // Make a single batch GraphQL call for efficiency (single network roundtrip)
        params.forEach(p => this.refuseServerOnlyQueryParams(p));
        const query = gql`
            query RunQueriesBatch($input: [RunQueryInput!]!) {
                RunQueries(input: $input) {
                    ${this.QueryReturnFieldList}
                }
            }
        `;

        // Convert params to the input format expected by the GraphQL resolver
        const input = params.map(p => ({
            QueryID: p.QueryID,
            QueryName: p.QueryName,
            CategoryID: p.CategoryID,
            CategoryPath: p.CategoryPath,
            Parameters: p.Parameters,
            MaxRows: p.MaxRows,
            StartRow: p.StartRow,
            ForceAuditLog: p.ForceAuditLog,
            AuditLogDescription: p.AuditLogDescription,
            Enrichment: p.Enrichment,
            DataSource: p.DataSource // forward so a batched DataSource:'Materialized' isn't silently downgraded to live
        }));

        const result = await this.ExecuteGQL(query, { input });
        if (result && result.RunQueries) {
            // Transform each result in the batch
            return result.RunQueries.map((r: unknown) => this.TransformQueryPayload(r));
        }
        return [];
    }

    public async RunQueryByID(QueryID: string, CategoryID?: string, CategoryPath?: string, contextUser?: UserInfo, Parameters?: Record<string, any>, MaxRows?: number, StartRow?: number, Enrichment?: RunQueryEnrichment, DataSource?: 'Live' | 'Materialized'): Promise<RunQueryResult> {
        const query = gql`
            query GetQueryDataQuery($QueryID: String!, $CategoryID: String, $CategoryPath: String, $Parameters: JSONObject, $MaxRows: Int, $StartRow: Int, $Enrichment: JSONObject, $DataSource: String) {
                GetQueryData(QueryID: $QueryID, CategoryID: $CategoryID, CategoryPath: $CategoryPath, Parameters: $Parameters, MaxRows: $MaxRows, StartRow: $StartRow, Enrichment: $Enrichment, DataSource: $DataSource) {
                    ${this.QueryReturnFieldList}
                }
            }
        `;

        // Build the variables object, adding optional parameters if defined.
        const variables: { QueryID: string; CategoryID?: string; CategoryPath?: string; Parameters?: Record<string, any>; MaxRows?: number; StartRow?: number; Enrichment?: RunQueryEnrichment; DataSource?: 'Live' | 'Materialized' } = { QueryID };
        if (CategoryID !== undefined) {
            variables.CategoryID = CategoryID;
        }
        if (CategoryPath !== undefined) {
            variables.CategoryPath = CategoryPath;
        }
        if (Parameters !== undefined) {
            variables.Parameters = Parameters;
        }
        if (MaxRows !== undefined) {
            variables.MaxRows = MaxRows;
        }
        if (StartRow !== undefined) {
            variables.StartRow = StartRow;
        }
        if (Enrichment !== undefined) {
            variables.Enrichment = Enrichment;
        }
        if (DataSource !== undefined) {
            variables.DataSource = DataSource;
        }

        const result = await this.ExecuteGQL(query, variables);
        if (result && result.GetQueryData) {
            return this.TransformQueryPayload(result.GetQueryData);
        }
    }

    public async RunQueryByName(QueryName: string, CategoryID?: string, CategoryPath?: string, contextUser?: UserInfo, Parameters?: Record<string, any>, MaxRows?: number, StartRow?: number, Enrichment?: RunQueryEnrichment, DataSource?: 'Live' | 'Materialized'): Promise<RunQueryResult> {
        const query = gql`
            query GetQueryDataByNameQuery($QueryName: String!, $CategoryID: String, $CategoryPath: String, $Parameters: JSONObject, $MaxRows: Int, $StartRow: Int, $Enrichment: JSONObject, $DataSource: String) {
                GetQueryDataByName(QueryName: $QueryName, CategoryID: $CategoryID, CategoryPath: $CategoryPath, Parameters: $Parameters, MaxRows: $MaxRows, StartRow: $StartRow, Enrichment: $Enrichment, DataSource: $DataSource) {
                    ${this.QueryReturnFieldList}
                }
            }
        `;

        // Build the variables object, adding optional parameters if defined.
        const variables: { QueryName: string; CategoryID?: string; CategoryPath?: string; Parameters?: Record<string, any>; MaxRows?: number; StartRow?: number; Enrichment?: RunQueryEnrichment; DataSource?: 'Live' | 'Materialized' } = { QueryName };
        if (CategoryID !== undefined) {
            variables.CategoryID = CategoryID;
        }
        if (CategoryPath !== undefined) {
            variables.CategoryPath = CategoryPath;
        }
        if (Parameters !== undefined) {
            variables.Parameters = Parameters;
        }
        if (MaxRows !== undefined) {
            variables.MaxRows = MaxRows;
        }
        if (StartRow !== undefined) {
            variables.StartRow = StartRow;
        }
        if (Enrichment !== undefined) {
            variables.Enrichment = Enrichment;
        }
        if (DataSource !== undefined) {
            variables.DataSource = DataSource;
        }

        const result = await this.ExecuteGQL(query, variables);
        if (result && result.GetQueryDataByName) {
            return this.TransformQueryPayload(result.GetQueryDataByName);
        }
    }

    protected get QueryReturnFieldList(): string {
        return `
                Success
                QueryID
                QueryName
                Results
                RowCount
                TotalRowCount
                ExecutionTime
                ErrorMessage
                AppliedParameters`
    }
    protected TransformQueryPayload(data: any): RunQueryResult {
        try {
            return {
                QueryID: data.QueryID,
                QueryName: data.QueryName,
                Success: data.Success,
                Results: JSON.parse(data.Results),
                RowCount: data.RowCount,
                TotalRowCount: data.TotalRowCount,
                ExecutionTime: data.ExecutionTime,
                ErrorMessage: data.ErrorMessage,
                AppliedParameters: data.AppliedParameters ? JSON.parse(data.AppliedParameters) : undefined
            };    
        }
        catch (e) {
            LogError(`Error transforming query payload: ${e}`);
            return null;
        }
    }

    /**
     * RunQueriesWithCacheCheck - Smart cache validation for batch RunQueries.
     * For each query, if cacheStatus is provided, the server checks if the cache is current
     * using the Query's CacheValidationSQL. If current, returns status='current' with no data.
     * If stale, returns status='stale' with fresh data.
     *
     * A server older than the query-definition check rejects the `definitionHash` field. The call
     * is then retried once without it (the server falls back to data-only validation), and the field
     * is left out of later calls for {@link DEFINITION_HASH_RETRY_MS} before it is tried again, so a
     * client that outlives a rolling deploy picks the check up once the servers are upgraded.
     *
     * @param params - Array of RunQuery requests with optional cache status
     * @param contextUser - Optional user context
     * @returns Response containing results for each query in the batch
     */
    public async RunQueriesWithCacheCheck<T = unknown>(
        params: RunQueryWithCacheCheckParams[],
        contextUser?: UserInfo
    ): Promise<RunQueriesWithCacheCheckResponse<T>> {
        try {
            params.forEach(item => this.refuseServerOnlyQueryParams(item.params));
            const sendDefinition = this._definitionHashUnsupportedUntil == null || Date.now() >= this._definitionHashUnsupportedUntil;
            try {
                return await this.executeRunQueriesWithCacheCheck<T>(params, sendDefinition);
            } catch (e) {
                if (!sendDefinition || !GraphQLDataProvider.isUnsupportedDefinitionHashError(e)) {
                    throw e;
                }
                this._definitionHashUnsupportedUntil = Date.now() + GraphQLDataProvider.DEFINITION_HASH_RETRY_MS;
                LogStatusEx({ message: 'RunQueriesWithCacheCheck: the server does not support query definition hashes — validating cached query results by data only', verboseOnly: true });
                return await this.executeRunQueriesWithCacheCheck<T>(params, false);
            }
        } catch (e) {
            LogError(`Error in RunQueriesWithCacheCheck: ${e}`);
            return {
                success: false,
                results: [],
                errorMessage: e instanceof Error ? e.message : String(e),
            };
        }
    }

    /** How long, in milliseconds, to leave `definitionHash` out after a server rejected it. */
    private static readonly DEFINITION_HASH_RETRY_MS = 5 * 60_000;

    /**
     * When a server last rejected `definitionHash`, the time (ms) until which it is left out of
     * RunQueriesWithCacheCheck calls. Null while the server is assumed to support it.
     */
    private _definitionHashUnsupportedUntil: number | null = null;

    /**
     * The errors a server whose schema predates `definitionHash` returns for this request, with the
     * code Apollo gives each: the selected output field fails query validation, and the input field
     * fails variable coercion. Only these mean "older server"; any other error that happens to name
     * the field is an ordinary failure, and must not relax the check to data-only validation.
     */
    private static readonly UNSUPPORTED_DEFINITION_HASH_ERRORS: ReadonlyArray<{ Code: string; Message: string }> = [
        { Code: 'GRAPHQL_VALIDATION_FAILED', Message: 'Cannot query field "definitionHash" on type "RunQueryWithCacheCheckResultOutput"' },
        { Code: 'BAD_USER_INPUT', Message: 'Field "definitionHash" is not defined by type "RunQueryCacheStatusInput"' },
    ];

    /**
     * True when the server's schema rejected the `definitionHash` field (a server that predates it):
     * one of the GraphQL errors is one of {@link UNSUPPORTED_DEFINITION_HASH_ERRORS}, with that
     * error's code when the server sends one. Reads the structured GraphQL errors when the thrown
     * error carries them, and its message otherwise.
     */
    private static isUnsupportedDefinitionHashError(e: unknown): boolean {
        return GraphQLDataProvider.isSchemaRejection(e, GraphQLDataProvider.UNSUPPORTED_DEFINITION_HASH_ERRORS);
    }

    /**
     * True when one of the GraphQL errors `e` carries is one of `rejections`, with that rejection's
     * code when the server sends one. Reads the structured GraphQL errors when the thrown error
     * carries them, and its message otherwise.
     */
    private static isSchemaRejection(e: unknown, rejections: ReadonlyArray<{ Code: string; Message: string }>): boolean {
        const errors = (e as { response?: { errors?: Array<{ message?: string; extensions?: { code?: string } }> } } | null)?.response?.errors;
        if (errors && errors.length > 0) {
            return errors.some(error => GraphQLDataProvider.matchesSchemaRejection(rejections, error.message, error.extensions?.code));
        }
        return e instanceof Error && GraphQLDataProvider.matchesSchemaRejection(rejections, e.message, undefined);
    }

    /** True when `message` is one of `rejections` and `code`, if given, is its code. */
    private static matchesSchemaRejection(rejections: ReadonlyArray<{ Code: string; Message: string }>, message: string | undefined, code: string | undefined): boolean {
        return rejections.some(rejection =>
            !!message && message.includes(rejection.Message) && (code === undefined || code === rejection.Code));
    }

    /** One RunQueriesWithCacheCheck round trip; throws on a transport or GraphQL error. */
    private async executeRunQueriesWithCacheCheck<T>(
        params: RunQueryWithCacheCheckParams[],
        includeDefinition: boolean
    ): Promise<RunQueriesWithCacheCheckResponse<T>> {
        const input = GraphQLDataProvider.buildRunQueriesCacheCheckInput(params, includeDefinition);
        const query = includeDefinition
            ? GraphQLDataProvider.RUN_QUERIES_CACHE_CHECK_GQL
            : GraphQLDataProvider.RUN_QUERIES_CACHE_CHECK_GQL_WITHOUT_DEFINITION;
        const responseData = await this.ExecuteGQL(query, { input });
        const response = responseData?.['RunQueriesWithCacheCheck'] as RunQueriesCacheCheckGQLResponse | undefined;
        if (!response) {
            return {
                success: false,
                results: [],
                errorMessage: 'No response from server',
            };
        }
        return {
            success: response.success,
            results: response.results.map(result => GraphQLDataProvider.toRunQueryCacheCheckResult<T>(result)),
            errorMessage: response.errorMessage,
        };
    }

    /** The GraphQL input for a RunQueriesWithCacheCheck call. */
    private static buildRunQueriesCacheCheckInput(params: RunQueryWithCacheCheckParams[], includeDefinition: boolean) {
        return params.map(item => ({
            params: {
                QueryID: item.params.QueryID || null,
                QueryName: item.params.QueryName || null,
                CategoryID: item.params.CategoryID || null,
                CategoryPath: item.params.CategoryPath || null,
                Parameters: item.params.Parameters || null,
                MaxRows: item.params.MaxRows ?? null,
                StartRow: item.params.StartRow ?? null,
                ForceAuditLog: item.params.ForceAuditLog || false,
                AuditLogDescription: item.params.AuditLogDescription || null,
                Enrichment: item.params.Enrichment || null,
                DataSource: item.params.DataSource || null,
            },
            cacheStatus: item.cacheStatus ? {
                maxUpdatedAt: item.cacheStatus.maxUpdatedAt,
                rowCount: item.cacheStatus.rowCount,
                // Only sent when the slot has one (or '' for a slot without): the server skips
                // the definition check when the field is absent.
                ...(includeDefinition && item.cacheStatus.definitionHash != null ? { definitionHash: item.cacheStatus.definitionHash } : {}),
            } : null,
        }));
    }

    /** Converts one result row, deserializing the rows of a stale or no_validation result. */
    private static toRunQueryCacheCheckResult<T>(result: RunQueriesCacheCheckGQLResponse['results'][number]): RunQueryWithCacheCheckResult<T> {
        const converted: RunQueryWithCacheCheckResult<T> = {
            queryIndex: result.queryIndex,
            queryId: result.queryId,
            status: result.status as 'current' | 'stale' | 'no_validation' | 'error',
            maxUpdatedAt: result.maxUpdatedAt,
            rowCount: result.rowCount,
            errorMessage: result.errorMessage,
            definitionHash: result.definitionHash ?? undefined,
        };
        if ((result.status === 'stale' || result.status === 'no_validation') && result.Results) {
            converted.results = JSON.parse(result.Results) as T[];
        }
        return converted;
    }

    private static readonly RUN_QUERIES_CACHE_CHECK_GQL = gql`
        query RunQueriesWithCacheCheckQuery($input: [RunQueryWithCacheCheckInput!]!) {
            RunQueriesWithCacheCheck(input: $input) {
                success
                errorMessage
                results {
                    queryIndex
                    queryId
                    status
                    Results
                    maxUpdatedAt
                    rowCount
                    errorMessage
                    definitionHash
                }
            }
        }
    `;

    /** The same request for a server that predates query definition hashes. */
    private static readonly RUN_QUERIES_CACHE_CHECK_GQL_WITHOUT_DEFINITION = gql`
        query RunQueriesWithCacheCheckQuery($input: [RunQueryWithCacheCheckInput!]!) {
            RunQueriesWithCacheCheck(input: $input) {
                success
                errorMessage
                results {
                    queryIndex
                    queryId
                    status
                    Results
                    maxUpdatedAt
                    rowCount
                    errorMessage
                }
            }
        }
    `;

    /**************************************************************************/
    // END ---- IRunQueryProvider
    /**************************************************************************/



    public override InvalidateRunViewDedupCache(entityNames?: readonly string[]): void {
        super.InvalidateRunViewDedupCache(entityNames);
        if (this._sharedTabKernel?.IsKernelConnected) {
            this._sharedTabKernel.NotifyMutation(entityNames);
        }
    }

    private collectEntityNamesForKernel(entityName: string): string[] {
        const names: string[] = [];
        let current = entityName ? this.EntityByName(entityName) : undefined;
        while (current) {
            names.push(current.Name);
            current = current.ParentEntityInfo ?? undefined;
        }
        if (names.length === 0 && entityName) {
            names.push(entityName);
        }
        return names;
    }

    private canUseKernelForRunViewItem(params: RunViewParams): boolean {
        // A worker hit would bypass Core's opt-out and source freshness checks.
        return !(
            params.BypassCache ||
            params.CacheLocal === false ||
            IsMaterializedDataSource(params.DataSource) ||
            this.isMaterializedWrapperEntity(params) ||
            this.isAlternateBaseViewCacheBypassed(params) ||
            GraphQLDataProvider.requiresRuntimeFilterCompilationForParams(params) ||
            params.SaveViewResults ||
            params.ForceAuditLog ||
            params.AfterKey ||
            params.ExcludeUserViewRunID ||
            params.ExcludeDataFromAllPriorViewRuns
        );
    }

    private async getReadySharedTabKernel(): Promise<SharedTabKernelClient | null> {
        const kernel = this._sharedTabKernel;
        if (!kernel || kernel.IsDisposed) {
            return null;
        }
        if (kernel.IsKernelConnected) {
            return kernel;
        }
        if (kernel.Mode === 'connecting') {
            const connected = await kernel.WaitUntilReady();
            return connected && kernel.IsKernelConnected ? kernel : null;
        }
        return null;
    }

    /**
     * Coordinates a batch of RunView/RunViewsWithCacheCheck items against the worker L1 cache
     * and in-flight coalescing registry, executing only missing/non-coalesced indices over HTTP.
     */
    private async executeBatchWithKernelCoalescing<TResult>(
        kernel: SharedTabKernelClient,
        items: ReadonlyArray<{ Eligible: boolean; CacheKey: string; EntityNames: string[] }>,
        executeSubset: (indices: number[]) => Promise<TResult[]>,
        isCacheable: (result: TResult) => boolean
    ): Promise<TResult[]> {
        const results = new Array<TResult>(items.length);
        // One worker request per eligible key, even if the transport goes away
        // during acquisition. Audited, bypassed and other ineligible calls stay distinct.
        const firstByKey = new Map<string, number>();
        const duplicates = new Map<number, number>();
        const slots = await Promise.all(items.map((item, index) => {
            if (!item.Eligible) return null;
            const first = firstByKey.get(item.CacheKey);
            if (first !== undefined) {
                duplicates.set(index, first);
                return null;
            }
            firstByKey.set(item.CacheKey, index);
            return kernel.AcquireRunViewSlot<TResult>(item.CacheKey, item.EntityNames, true, true);
        }));

        const dispatch = async (indices: number[]): Promise<void> => {
            try {
                const fresh = await executeSubset(indices);
                for (const [offset, index] of indices.entries()) {
                    const result = fresh[offset];
                    results[index] = result;
                    const slot = slots[index];
                    if (slot) {
                        // Failed views reach waiters but must never populate L1 (#6278).
                        kernel.CompleteRunViewSlot(
                            slot.RequestId, items[index].CacheKey, items[index].EntityNames,
                            result != null && isCacheable(result), slot.Epoch, { Success: true, Data: result }
                        );
                    }
                }
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                for (const index of indices) {
                    const slot = slots[index];
                    if (slot) {
                        kernel.CompleteRunViewSlot(
                            slot.RequestId, items[index].CacheKey, items[index].EntityNames,
                            false, slot.Epoch, { Success: false, ErrorMessage: message }
                        );
                    }
                }
                throw err;
            }
        };

        // Disposal rejects every pending waiter together. Batch those retries (or
        // simultaneous promotions) without waiting for unrelated owners to finish.
        let retries: number[] = [];
        let retryBatch: Promise<void> | undefined;
        const retry = (index: number): Promise<void> => {
            retries.push(index);
            return retryBatch ??= Promise.resolve().then(() => {
                const indices = retries;
                retries = [];
                retryBatch = undefined;
                return dispatch(indices);
            });
        };

        const owned: number[] = [];
        const pending: Promise<void>[] = [];
        for (const [index, slot] of slots.entries()) {
            if (duplicates.has(index)) continue;
            // The kernel client already hands each hit and waiter its own deep copy.
            if (slot?.Outcome === 'l1_hit') {
                results[index] = slot.Data as TResult;
            } else if (slot?.Outcome === 'wait' && slot.WaitForCoalescedOrFailover) {
                pending.push(slot.WaitForCoalescedOrFailover().then(
                    followUp => {
                        if (followUp.Outcome === 'coalesced_result') {
                            results[index] = followUp.Data as TResult;
                            return;
                        }
                        // Another tab may already be waiting on this promoted slot.
                        slots[index] = { Outcome: 'execute', RequestId: slot.RequestId, Epoch: followUp.Epoch };
                        return retry(index);
                    },
                    err => {
                        if (kernel.IsKernelConnected) throw err;
                        slots[index] = null;
                        return retry(index);
                    }
                ));
            } else {
                owned.push(index);
            }
        }

        // A peer executing an overlapping batch may be waiting for one of our results.
        if (owned.length) pending.push(dispatch(owned));
        await Promise.all(pending);
        for (const [index, first] of duplicates) {
            results[index] = CloneKernelValue(results[first]);
        }
        return results;
    }

    /**************************************************************************/
    // START ---- IRunViewProvider
    /**************************************************************************/
    protected async InternalRunView<T = any>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        // This is the internal implementation - pre/post processing is handled by ProviderBase.RunView()
        try {
            let qName: string = ''
            let paramType: string = ''
            if (params) {
                const innerParams: any = {}
                let entity: string, viewEntity: any;
                if (params.ViewEntity) {
                    viewEntity = params.ViewEntity
                    entity = viewEntity.Entity
                }
                else {
                    const {entityName, v} = await this.getEntityNameAndUserView(params, contextUser)
                    viewEntity = v;
                    entity = entityName;
                }

                // get entity metadata
                const e = this.EntityByName(entity);
                if (!e)
                    throw new Error(`Entity ${entity} not found in metadata`);

                let dynamicView = false;

                if (params.ViewID) {
                    qName = 'RunViewByID';
                    paramType = 'RunViewByIDInput';
                    innerParams.ViewID = params.ViewID;
                }
                else if (params.ViewName) {
                    qName = 'RunViewByName';
                    paramType = 'RunViewByNameInput';
                    innerParams.ViewName = params.ViewName;
                }
                else {
                    dynamicView = true;
                    qName = 'RunDynamicView';
                    paramType = 'RunDynamicViewInput';
                    innerParams.EntityName = params.EntityName;
                }
                innerParams.WireFormat = 'columnar';
                // ExtraFilter/OrderBy are resolved to strings by ProviderBase.PreRunView
                innerParams.ExtraFilter = params.ExtraFilter ? (params.ExtraFilter as string) : '';
                const serializedSingleFilter = this.serializeRunViewFilter(params.Filter);
                if (serializedSingleFilter !== undefined) {
                    innerParams.Filter = serializedSingleFilter;
                }
                innerParams.OrderBy = params.OrderBy ? (params.OrderBy as string) : '';
                innerParams.UserSearchString = params.UserSearchString ? params.UserSearchString : '';
                innerParams.Fields = params.Fields; // pass it straight through, either null or array of strings
                innerParams.IgnoreMaxRows = params.IgnoreMaxRows ? params.IgnoreMaxRows : false;
                if (params.MaxRows !== undefined)
                    innerParams.MaxRows = params.MaxRows;
                if (params.StartRow !== undefined)
                    innerParams.StartRow = params.StartRow; // Add StartRow parameter
                innerParams.ForceAuditLog = params.ForceAuditLog ? params.ForceAuditLog : false;
                innerParams.ResultType = params.ResultType ? params.ResultType : 'simple';
                if (params.AuditLogDescription && params.AuditLogDescription.length > 0)
                    innerParams.AuditLogDescription = params.AuditLogDescription;
                // BypassCache instructs the server to skip its RunView cache layer for this
                // query — used for cross-entity subqueries the cache invalidator can't follow
                // (e.g. WHERE … IN (SELECT … FROM vwListDetails …)) or for maintenance reads
                // that need true DB state. Only forward when explicitly set so default behavior
                // (server caching enabled) is unchanged.
                if (params.BypassCache !== undefined)
                    innerParams.BypassCache = params.BypassCache;
                // DataSource lets a caller opt into an entity's materialized snapshot ('Materialized')
                // vs its live base view ('Live', default). Only forward when set so default is unchanged.
                if (params.DataSource !== undefined)
                    innerParams.DataSource = params.DataSource;
                // Binary fields (base64 strings) are left out unless requested. Only forward when set
                // so the default request is unchanged.
                if (params.IncludeBinaryFields !== undefined)
                    innerParams.IncludeBinaryFields = params.IncludeBinaryFields;
                // Only forward when set so the default request is unchanged.
                if (params.SkipTotalRowCount !== undefined)
                    innerParams.SkipTotalRowCount = params.SkipTotalRowCount;
                // AlternateBaseView selects a registered EntityAlternateBaseView by Name, or "" to
                // force the entity's default BaseView over a saved UserView pin. Also forwards a
                // ViewEntity pin when ViewEntity itself is not serialized over the wire.
                const singleEffectiveAbv = GetEffectiveAlternateBaseViewName(params) ?? params.AlternateBaseView;
                if (singleEffectiveAbv !== undefined)
                    innerParams.AlternateBaseView = singleEffectiveAbv;

                if (!dynamicView) {
                    innerParams.ExcludeUserViewRunID = params.ExcludeUserViewRunID ? params.ExcludeUserViewRunID : "";
                    innerParams.ExcludeDataFromAllPriorViewRuns = params.ExcludeDataFromAllPriorViewRuns ? params.ExcludeDataFromAllPriorViewRuns : false;
                    innerParams.OverrideExcludeFilter = params.OverrideExcludeFilter ? params.OverrideExcludeFilter : '';
                    innerParams.SaveViewResults = params.SaveViewResults ? params.SaveViewResults : false;
                }
                this.applyViewPropertiesToInput(params, innerParams, dynamicView);
                if (params.Parameters !== undefined) {
                    innerParams.Parameters = params.Parameters;
                }

                // Include Aggregates if provided
                if (params.Aggregates && params.Aggregates.length > 0) {
                    innerParams.Aggregates = params.Aggregates.map((a: AggregateExpression) => ({
                        expression: a.expression,
                        alias: a.alias
                    }));
                }

                // Build aggregate fields for response if aggregates requested
                const aggregateResponseFields = params.Aggregates && params.Aggregates.length > 0
                    ? `
                        AggregateResults {
                            alias
                            expression
                            value
                            error
                        }
                        AggregateExecutionTime`
                    : '';

                const query = gql`
                    query RunViewQuery ($input: ${paramType}!) {
                    ${qName}(input: $input) {
                        Columns
                        PrimaryKeyColumnIndices
                        RowsJSON
                        EntityID
                        UserViewRunID
                        RowCount
                        TotalRowCount
                        ExecutionTime
                        Success
                        ErrorMessage${aggregateResponseFields}
                    }
                }`

                // Log aggregate request for debugging
                if (innerParams.Aggregates?.length > 0) {
                    LogStatusEx({
                        message: '[GraphQLDataProvider] Sending RunView with aggregates:',
                        verboseOnly: true,
                        additionalArgs: [{
                            entityName: entity,
                            queryName: qName,
                            aggregateCount: innerParams.Aggregates.length,
                            aggregates: innerParams.Aggregates
                        }]
                    });
                }

                const executeSingleRunView = async (): Promise<RunViewResult<T> | null> => {
                    const viewData = await this.ExecuteGQL(query, {input: innerParams} );
                    if (viewData && viewData[qName]) {
                        // Log aggregate response for debugging
                        const responseAggregates = viewData[qName].AggregateResults;
                        if (innerParams.Aggregates?.length > 0) {
                            LogStatusEx({
                                message: '[GraphQLDataProvider] Received aggregate results:',
                                verboseOnly: true,
                                additionalArgs: [{
                                    entityName: entity,
                                    aggregateResultCount: responseAggregates?.length || 0,
                                    aggregateResults: responseAggregates,
                                    aggregateExecutionTime: viewData[qName].AggregateExecutionTime
                                }]
                            });
                        }

                        const result = this.decodeRunViewResult<T>(viewData[qName]);
                        if (result.Results.length > 0) {
                            const codeNameDiffFields = e.Fields.filter(f => f.CodeName !== f.Name && f.CodeName !== undefined);
                            if (codeNameDiffFields.length > 0) {
                                for (const row of result.Results) {
                                    const rec = row as Record<string, unknown>;
                                    for (const f of codeNameDiffFields) {
                                        if (f.CodeName in rec && !(f.Name in rec)) {
                                            rec[f.Name] = rec[f.CodeName];
                                        }
                                    }
                                }
                            }
                        }
                        return result;
                    }
                    return null;
                };

                const kernel = this._sharedTabKernel && this.canUseKernelForRunViewItem(params)
                    ? await this.getReadySharedTabKernel()
                    : null;
                if (kernel) {
                    // Only the single-view kernel key depends on the expanded field list.
                    const fieldList = this.getViewRunTimeFieldList(e, viewEntity, params, dynamicView);
                    const cacheKey = CanonicalizeKernelRequestKey('rv', { qName, innerParams, fieldList });
                    const entityNames = this.collectEntityNamesForKernel(e.Name);
                    return await kernel.ExecuteWithKernelCoalescing<RunViewResult<T> | null>(
                        cacheKey,
                        entityNames,
                        true,
                        true,
                        executeSingleRunView
                    );
                }

                return await executeSingleRunView();
            }
            else
                throw ("No parameters passed to RunView");
        }
        catch (e) {
            LogError(e);
            throw (e)
        }
    }

    private serializeRunViewFilter(filter: RunViewParams['Filter']): string | undefined {
        if (!filter) {
            return undefined;
        }
        return filter instanceof CompositeFilter ? filter.ToJSON() : JSON.stringify(filter);
    }

    /**
     * Puts a run's view-property values on its GraphQL input. Only a stored-view run takes them,
     * and `ServerProperties` never leave the server, so either mistake throws rather than being dropped.
     */
    private applyViewPropertiesToInput(params: RunViewParams, input: { Properties?: ViewPropertyValues }, dynamicView: boolean): void {
        if (params.ServerProperties !== undefined) {
            throw new Error('ServerProperties are set only by server code; send client values in Properties.');
        }
        if (params.Properties === undefined) {
            return;
        }
        if (dynamicView) {
            throw new Error('Properties apply only to a stored view: run it by ViewID or ViewName.');
        }
        input.Properties = params.Properties;
    }

    protected async InternalRunViews<T = any>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {

        try {
            let innerParams: any[] = [];
            let entityInfos: EntityInfo[] = [];

            for(const param of params){
                    const innerParam: any = {}
                    let entity: string | null = null;
                    let viewEntity: MJUserViewEntityExtended | null = null;
                    if (param.ViewEntity) {
                        viewEntity = param.ViewEntity as MJUserViewEntityExtended;
                        entity = viewEntity.Get("Entity");
                    }
                    else {
                        const {entityName} = await this.getEntityNameAndUserView(param, contextUser)
                        entity = entityName;
                    }

                    // get entity metadata
                    const e = this.EntityByName(entity);
                    if (!e){
                        throw new Error(`Entity ${entity} not found in metadata`);
                    }

                    entityInfos.push(e);
                    let dynamicView: boolean = false;

                    if (param.ViewID) {
                        innerParam.ViewID = param.ViewID;
                    }
                    else if (param.ViewName) {
                        innerParam.ViewName = param.ViewName;
                    }
                    else {
                        dynamicView = true;
                        innerParam.EntityName = param.EntityName;
                    }

                    // ExtraFilter/OrderBy are resolved to strings by ProviderBase.PreRunViews
                    innerParam.ExtraFilter = (param.ExtraFilter as string) || '';
                    const serializedBatchFilter = this.serializeRunViewFilter(param.Filter);
                    if (serializedBatchFilter !== undefined) {
                        innerParam.Filter = serializedBatchFilter;
                    }
                    innerParam.OrderBy = (param.OrderBy as string) || '';
                    innerParam.UserSearchString = param.UserSearchString || '';
                    // pass it straight through, either null or array of strings
                    innerParam.Fields = param.Fields;
                    innerParam.IgnoreMaxRows = param.IgnoreMaxRows || false;
                    if (param.MaxRows !== undefined)
                        innerParam.MaxRows = param.MaxRows;
                    if (param.StartRow !== undefined)
                        innerParam.StartRow = param.StartRow; // Add StartRow parameter
                    if (param.AfterKey) {
                        // Keyset (seek) pagination cursor. Server validates and throws
                        // AfterKeyNotSupportedError on composite-PK / unsupported types.
                        innerParam.AfterKey = { KeyValuePairs: param.AfterKey.KeyValuePairs };
                    }
                    innerParam.ForceAuditLog = param.ForceAuditLog || false;
                    innerParam.ResultType = param.ResultType || 'simple';
                    if (param.AuditLogDescription && param.AuditLogDescription.length > 0){
                        innerParam.AuditLogDescription = param.AuditLogDescription;
                    }
                    if (param.BypassCache !== undefined) {
                        innerParam.BypassCache = param.BypassCache;
                    }
                    if (param.DataSource !== undefined) {
                        innerParam.DataSource = param.DataSource;
                    }
                    if (param.IncludeBinaryFields !== undefined) {
                        innerParam.IncludeBinaryFields = param.IncludeBinaryFields;
                    }
                    if (param.SkipTotalRowCount !== undefined) {
                        innerParam.SkipTotalRowCount = param.SkipTotalRowCount;
                    }
                    const batchEffectiveAbv = GetEffectiveAlternateBaseViewName(param) ?? param.AlternateBaseView;
                    if (batchEffectiveAbv !== undefined) {
                        innerParam.AlternateBaseView = batchEffectiveAbv;
                    }

                    if (!dynamicView) {
                        innerParam.ExcludeUserViewRunID = param.ExcludeUserViewRunID || "";
                        innerParam.ExcludeDataFromAllPriorViewRuns = param.ExcludeDataFromAllPriorViewRuns || false;
                        innerParam.OverrideExcludeFilter = param.OverrideExcludeFilter || '';
                        innerParam.SaveViewResults = param.SaveViewResults || false;
                    }
                    this.applyViewPropertiesToInput(param, innerParam, dynamicView);
                    if (param.Parameters !== undefined) {
                        innerParam.Parameters = param.Parameters;
                    }

                    // Include Aggregates if provided
                    if (param.Aggregates && param.Aggregates.length > 0) {
                        innerParam.Aggregates = param.Aggregates.map((a: AggregateExpression) => ({
                            expression: a.expression,
                            alias: a.alias
                        }));
                    }

                    innerParam.WireFormat = 'columnar';
                    innerParams.push(innerParam);
            }

            // Check if any view in the batch has aggregates
            const hasAnyAggregates = params.some(p => p.Aggregates && p.Aggregates.length > 0);
            const query = hasAnyAggregates ? RUN_VIEWS_WITH_AGGREGATES_QUERY : RUN_VIEWS_QUERY;

            const executeRunViewsSubset = async (subsetInnerParams: unknown[]): Promise<RunViewWireResult[] | null> => {
                const viewData: { RunViews?: RunViewWireResult[] } = await this.ExecuteGQL(query, {input: subsetInnerParams});
                return viewData?.RunViews ?? null;
            };

            const kernel = params.length > 0 ? await this.getReadySharedTabKernel() : null;
            if (kernel && params.some((p) => this.canUseKernelForRunViewItem(p))) {
                const kernelItems = params.map((param, idx) => ({
                    Eligible: this.canUseKernelForRunViewItem(param),
                    // Older tabs expect decoded Results and may share the same running worker.
                    CacheKey: CanonicalizeKernelRequestKey('rvs2', {
                        innerParam: innerParams[idx],
                        resultType: param.ResultType ?? 'simple',
                    }),
                    EntityNames: this.collectEntityNamesForKernel(entityInfos[idx]?.Name ?? ''),
                }));
                const owned = new WeakMap<DenseKernelView, RunViewResult<T>>();
                const batch = await this.executeBatchWithKernelCoalescing<RunViewResult<T> | DenseKernelView>(
                    kernel,
                    kernelItems,
                    async (indices) => {
                        const subsetInput = indices.map((i) => innerParams[i]);
                        const subsetResults = await executeRunViewsSubset(subsetInput);
                        if (!subsetResults) {
                            throw new Error('RunViews returned empty response');
                        }
                        return subsetResults.map((wire, offset) => this.prepareKernelView<T>(
                            wire, kernelItems[indices[offset]]?.Eligible === true, owned
                        ));
                    },
                    (result) => result.Success !== false
                );
                return batch.map(item => {
                    if (item == null) return undefined;
                    return 'RowsJSON' in item ? owned.get(item) ?? this.decodeRunViewResult<T>(item) : item;
                });
            }

            const results = await executeRunViewsSubset(innerParams);
            return results?.map(result => this.decodeRunViewResult<T>(result)) ?? null;

        }
        catch (e) {
            LogError(e);
            throw (e);
        }
    }

    /**
     * RunViewsWithCacheCheck - Smart cache validation for batch RunViews.
     * For each view, if cacheStatus is provided, the server checks if the cache is current.
     * If current, returns status='current' with no data. If stale, returns status='stale' with fresh data.
     *
     * @param params - Array of RunView requests with optional cache status
     * @param contextUser - Optional user context
     * @returns Response containing results for each view in the batch
     */
    public async RunViewsWithCacheCheck<T = unknown>(
        params: RunViewWithCacheCheckParams[],
        contextUser?: UserInfo
    ): Promise<RunViewsWithCacheCheckResponse<T>> {
        try {
            // Build a single GraphQL input item
            const buildSingleInput = (item: RunViewWithCacheCheckParams, includeFieldSecurityKey: boolean) => ({
                params: {
                    EntityName: item.params.EntityName || '',
                    // ExtraFilter/OrderBy are resolved to strings by ProviderBase
                    ExtraFilter: (item.params.ExtraFilter as string) || '',
                    ...(item.params.Filter ? { Filter: this.serializeRunViewFilter(item.params.Filter) } : {}),
                    OrderBy: (item.params.OrderBy as string) || '',
                    Fields: item.params.Fields,
                    UserSearchString: item.params.UserSearchString || '',
                    IgnoreMaxRows: item.params.IgnoreMaxRows || false,
                    MaxRows: item.params.MaxRows,
                    StartRow: item.params.StartRow,
                    AfterKey: item.params.AfterKey ? { KeyValuePairs: item.params.AfterKey.KeyValuePairs } : null,
                    ForceAuditLog: item.params.ForceAuditLog || false,
                    AuditLogDescription: item.params.AuditLogDescription || '',
                    ResultType: item.params.ResultType || 'simple',
                    // Aggregates were silently OMITTED from this input map (B40's true root
                    // cause): the schema accepted them, the server could compute them, the
                    // response could carry them — but the request never asked. Every layer
                    // downstream looked correct while the caller got Success with no aggregates.
                    Aggregates: item.params.Aggregates ?? null,
                    // DataSource MUST be forwarded here too (as on the InternalRunView/InternalRunViews maps):
                    // a CacheLocal batch routes through this smart-cache-check path, so omitting it silently
                    // downgrades a DataSource:'Materialized' request to a live read.
                    DataSource: item.params.DataSource,
                    // AlternateBaseView must be forwarded on the smart-cache-check batch transport too
                    // (including a ViewEntity pin when ViewEntity itself is not serialized over the wire):
                    // otherwise a CacheLocal batch requesting an alternate base view silently reads BaseView.
                    AlternateBaseView: GetEffectiveAlternateBaseViewName(item.params) ?? item.params.AlternateBaseView,
                    // Forwarded on this transport too, so a CacheLocal batch that asked for binary
                    // fields gets them (the slot fingerprint already distinguishes the two widths).
                    IncludeBinaryFields: item.params.IncludeBinaryFields,
                    SkipTotalRowCount: item.params.SkipTotalRowCount,
                    // BypassCache needs the same forwarding as the fields above, and omitting it INVERTED
                    // the caller's intent rather than merely losing it. A param that bypasses the cache is
                    // ineligible for a cache status, so none is attached below —
                    // and the server reads a missing cacheStatus as "the client has nothing cached", which
                    // is its cue to answer from the SERVER cache without touching the database. So the
                    // strongest available "read true database state" arrived as its opposite, and
                    // BaseEngine.Config(true) in a browser could not escape a stale server slot.
                    BypassCache: item.params.BypassCache,
                    WireFormat: 'columnar',
                    ...(item.params.Parameters !== undefined ? { Parameters: item.params.Parameters } : {}),
                },
                cacheStatus: item.cacheStatus ? {
                    maxUpdatedAt: item.cacheStatus.maxUpdatedAt,
                    rowCount: item.cacheStatus.rowCount,
                    // Lets the server answer "stale" when this user's columns changed but no row did.
                    // Left out for a server that predates it (see executeRunViewsCacheCheckGQL).
                    ...(includeFieldSecurityKey && item.cacheStatus.fieldSecurityKey != null
                        ? { fieldSecurityKey: item.cacheStatus.fieldSecurityKey } : {}),
                } : null,
            });

            const query = RUN_VIEWS_CACHE_CHECK_QUERY;

            type RawCacheCheckResponse = {
                success: boolean;
                errorMessage?: string;
                results: Array<{
                    viewIndex: number;
                    status: string;
                    maxUpdatedAt?: string;
                    rowCount?: number;
                    errorMessage?: string;
                    Columns?: string[];
                    RowsJSON?: string;
                    Results?: Array<{ PrimaryKey: Array<{ FieldName: string; Value: string }>; EntityID: string; Data: string }>;
                    aggregateResults?: Array<{ expression: string; alias: string; value?: string; error?: string }>;
                    differentialData?: {
                        Columns?: string[];
                        RowsJSON?: string;
                        updatedRows?: Array<{ PrimaryKey: Array<{ FieldName: string; Value: string }>; EntityID: string; Data: string }>;
                        deletedRecordIDs: string[];
                    };
                }>;
            };

            const transformCacheCheckResults = (rawResults: RawCacheCheckResponse['results']): RunViewWithCacheCheckResult<T>[] => {
                return rawResults.map((result) => {
                    if (result.status === 'differential' && result.differentialData) {
                        const deserializedUpdatedRows: T[] = result.differentialData.RowsJSON !== undefined
                            ? DeserializeColumnarRows<T>(
                                result.differentialData.Columns,
                                result.differentialData.RowsJSON,
                                (col) => SharedFieldMapper.ReverseMapFieldName(col),
                            )
                            : (result.differentialData.updatedRows ?? []).map(r => {
                                const data = JSON.parse(r.Data);
                                this.ConvertBackToMJFields(data);
                                return data as T;
                            });

                        return {
                            viewIndex: result.viewIndex,
                            status: result.status as 'current' | 'stale' | 'differential' | 'error',
                            results: undefined,
                            differentialData: {
                                updatedRows: deserializedUpdatedRows,
                                deletedRecordIDs: result.differentialData.deletedRecordIDs,
                            },
                            maxUpdatedAt: result.maxUpdatedAt,
                            rowCount: result.rowCount,
                            errorMessage: result.errorMessage,
                        };
                    }

                    if (result.status === 'stale' && (result.RowsJSON !== undefined || result.Results)) {
                        const deserializedResults: T[] = result.RowsJSON !== undefined
                            ? DeserializeColumnarRows<T>(
                                result.Columns,
                                result.RowsJSON,
                                (col) => SharedFieldMapper.ReverseMapFieldName(col),
                            )
                            : (result.Results ?? []).map(r => {
                                const data = JSON.parse(r.Data);
                                this.ConvertBackToMJFields(data);
                                return data as T;
                            });

                        // Aggregates ride the stale reply (B40). The resolver JSON-stringifies each
                        // value to preserve its type across GraphQL; parse it back so consumers get
                        // the native number/string the AggregateResult contract declares.
                        const aggregateResults = result.aggregateResults?.map(a => ({
                            expression: a.expression,
                            alias: a.alias,
                            value: a.value !== undefined && a.value !== null ? JSON.parse(a.value) : null,
                            error: a.error,
                        }));

                        return {
                            viewIndex: result.viewIndex,
                            status: result.status as 'current' | 'stale' | 'differential' | 'error',
                            results: deserializedResults,
                            maxUpdatedAt: result.maxUpdatedAt,
                            rowCount: result.rowCount,
                            errorMessage: result.errorMessage,
                            aggregateResults,
                        };
                    }

                    return {
                        viewIndex: result.viewIndex,
                        status: result.status as 'current' | 'stale' | 'differential' | 'error',
                        results: undefined,
                        maxUpdatedAt: result.maxUpdatedAt,
                        rowCount: result.rowCount,
                        errorMessage: result.errorMessage,
                    };
                });
            };

            const executeSubset = async (subsetItems: RunViewWithCacheCheckParams[]): Promise<RawCacheCheckResponse> => {
                const subsetBuildInput = (includeFieldSecurityKey: boolean) =>
                    subsetItems.map(item => buildSingleInput(item, includeFieldSecurityKey));
                const responseData = await this.executeRunViewsCacheCheckGQL(query, subsetBuildInput);
                const response = responseData?.['RunViewsWithCacheCheck'] as RawCacheCheckResponse | undefined;

                if (!response) {
                    return {
                        success: false,
                        results: [],
                        errorMessage: 'No response from server',
                    };
                }

                return response;
            };

            const kernel = params.length > 0 ? await this.getReadySharedTabKernel() : null;
            if (kernel && params.some((item) => this.canUseKernelForRunViewItem(item.params))) {
                const kernelItems = params.map((item) => ({
                    Eligible: this.canUseKernelForRunViewItem(item.params),
                    // Older clients expect decoded rows and may still use this worker.
                    CacheKey: CanonicalizeKernelRequestKey('rvcc2', buildSingleInput(item, true)),
                    EntityNames: this.collectEntityNamesForKernel(item.params.EntityName ?? ''),
                }));
                let subsetErrorMessage: string | undefined;
                const owned = new WeakMap<DenseCheckedView<T>, RunViewWithCacheCheckResult<T>>();
                const coalesced = await this.executeBatchWithKernelCoalescing<RunViewWithCacheCheckResult<T> | DenseCheckedView<T>>(
                    kernel,
                    kernelItems,
                    async (indices) => {
                        const subsetItems = indices.map((i) => params[i]);
                        const res = await executeSubset(subsetItems);
                        if (!res.success) {
                            subsetErrorMessage = res.errorMessage || 'RunViewsWithCacheCheck failed';
                            throw new Error(subsetErrorMessage);
                        }
                        // A checked result belongs to its server-subset index. Do not publish
                        // an incomplete reply or attach another view's rows to this key.
                        const ordered = new Array<RawCacheCheckResponse['results'][number]>(indices.length);
                        if (res.results.length !== indices.length) throw new Error('Incomplete RunViewsWithCacheCheck result');
                        for (const result of res.results) {
                            const index = result?.viewIndex;
                            if (!Number.isInteger(index) || index < 0 || index >= ordered.length || ordered[index]) {
                                throw new Error('Invalid RunViewsWithCacheCheck view index');
                            }
                            ordered[index] = result;
                        }
                        // Decode all rows and aggregates before publishing anything to waiters.
                        return transformCacheCheckResults(ordered).map((item, offset) =>
                            this.prepareCheckedView(item, ordered[offset], kernelItems[indices[offset]]?.Eligible === true, owned));
                    },
                    (result) => result.status !== 'error'
                );
                const results = coalesced.map((item, index) => {
                    if (!item) return item;
                    const decoded = 'RowsJSON' in item ? owned.get(item) ?? this.expandCheckedView(item) : item;
                    decoded.viewIndex = index;
                    return decoded;
                });
                return { success: true, results, errorMessage: subsetErrorMessage };
            }

            const response = await executeSubset(params);
            return {
                success: response.success,
                results: transformCacheCheckResults(response.results),
                errorMessage: response.errorMessage,
            };
        } catch (e) {
            LogError(e);
            return {
                success: false,
                results: [],
                errorMessage: e instanceof Error ? e.message : String(e),
            };
        }
    }

    /**
     * Runs the RunViewsWithCacheCheck query, sending each cache status's `fieldSecurityKey`.
     *
     * A server older than the field-security key rejects the field. The call is then retried once
     * without it (the server falls back to row-only validation), and the field is left out of later
     * calls for {@link DEFINITION_HASH_RETRY_MS} before it is tried again, the same pattern as the
     * query definition hash.
     *
     * @param query - The RunViewsWithCacheCheck document
     * @param buildInput - Builds the `input` variable, with or without the key
     */
    private async executeRunViewsCacheCheckGQL<TInput>(query: string, buildInput: (includeFieldSecurityKey: boolean) => TInput): Promise<Record<string, unknown> | null | undefined> {
        const sendKey = this._fieldSecurityKeyUnsupportedUntil == null || Date.now() >= this._fieldSecurityKeyUnsupportedUntil;
        try {
            return await this.ExecuteGQL(query, { input: buildInput(sendKey) });
        } catch (e) {
            if (!sendKey || !GraphQLDataProvider.isSchemaRejection(e, GraphQLDataProvider.UNSUPPORTED_FIELD_SECURITY_KEY_ERRORS)) {
                throw e;
            }
            this._fieldSecurityKeyUnsupportedUntil = Date.now() + GraphQLDataProvider.DEFINITION_HASH_RETRY_MS;
            LogStatusEx({ message: 'RunViewsWithCacheCheck: the server does not support field-security cache keys — validating cached views by rows only', verboseOnly: true });
            return await this.ExecuteGQL(query, { input: buildInput(false) });
        }
    }

    /**
     * When a server last rejected `fieldSecurityKey`, the time (ms) until which it is left out of
     * RunViewsWithCacheCheck calls. Null while the server is assumed to support it.
     */
    private _fieldSecurityKeyUnsupportedUntil: number | null = null;

    /** The error a server whose schema predates `fieldSecurityKey` returns: the input field fails variable coercion. */
    private static readonly UNSUPPORTED_FIELD_SECURITY_KEY_ERRORS: ReadonlyArray<{ Code: string; Message: string }> = [
        { Code: 'BAD_USER_INPUT', Message: 'Field "fieldSecurityKey" is not defined by type "RunViewCacheStatusInput"' },
    ];

    protected async getEntityNameAndUserView(params: RunViewParams, contextUser?: UserInfo): Promise<{entityName: string, v: MJUserViewEntityExtended}> {
        let entityName: string;
        let v: MJUserViewEntityExtended;

        if (!params.EntityName) {
            if (params.ViewID) {
                v = await ViewInfo.GetViewEntity(params.ViewID, contextUser)
                entityName = v.Entity
            }
            else if (params.ViewName) {
                v = await ViewInfo.GetViewEntityByName(params.ViewName, contextUser);
                entityName = v.Entity
            }
            else
                throw new Error(`No EntityName, ViewID or ViewName passed to RunView`)
        }
        else
            entityName = params.EntityName

        return {entityName, v}
    }

    protected getViewRunTimeFieldList(e: EntityInfo, v: MJUserViewEntityExtended, params: RunViewParams, dynamicView: boolean): string[] {
        const fieldList = [];
        if (params.Fields) {
            for (const kv of e.PrimaryKeys) {
                if (params.Fields.find(f => f.trim().toLowerCase() === kv.Name.toLowerCase()) === undefined)
                    fieldList.push(SharedFieldMapper.MapFieldName(kv.Name)); // always include the primary key fields; MapFieldName sanitizes a '__mj_'-prefixed PK (materialization surrogate) to '_mj__' to match the server GraphQL type field — a raw '__mj_' name makes the grid RunView query fail with "Cannot query field __mj_MaterializedRowID"
            }

            // now add any other fields that were passed in
            params.Fields.forEach(f => {
              fieldList.push(SharedFieldMapper.MapFieldName(f))
            });
        }
        else {
            // no fields were passed in. So, let's check to see if we are running an dynamic view.
            // If so, we need to include all fields since the caller didn't specify the fields they want
            // otherwise, we include the fields that are part of the view definition.
            if (dynamicView) {
                // include all fields since no fields were passed in — except binary fields
                // (large base64 values), which are fetched only when IncludeBinaryFields is set
                e.Fields.forEach(f => {
                    if (!f.IsBinaryFieldType || params.IncludeBinaryFields === true) {
                      fieldList.push(SharedFieldMapper.MapFieldName(f.CodeName));
                    }
                });
            }
            else {
                // NOTE: in the below, c.EntityField SHOULD always exist, however there is a possibility that at some point a VIEW was created that used fields
                // and those fields are NO LONGER part of an entity, in that situation we should just remove them, rather than letting the whole view blow up which
                // would happen if we dno't check for c.EntityField? in the below

                // first make sure we have the primary key field in the view column list, always should, but make sure
                for (const kv of e.PrimaryKeys) {
                    if (fieldList.find(f => f.trim().toLowerCase() === kv.Name.toLowerCase()) === undefined)
                        fieldList.push(SharedFieldMapper.MapFieldName(kv.Name)); // always include the primary key fields; MapFieldName sanitizes a '__mj_'-prefixed PK (materialization surrogate) to '_mj__' to match the server GraphQL type field — a raw '__mj_' name makes the grid RunView query fail with "Cannot query field __mj_MaterializedRowID"
                }

                // Now: include the fields that are part of the view definition
                v.Columns.forEach(c => {
                    if (c.hidden === false && !fieldList.find(item => item.trim().toLowerCase() === c.EntityField?.Name.trim().toLowerCase())) { // don't include hidden fields and don't include the pkey field again
                        if (!c.EntityField) {
                            // this can happen if a field was previously included in a view, but is no longer part of the entity
                            // simply don't include it in the field list
                        }
                        else if (c.EntityField.IsBinaryFieldType && params.IncludeBinaryFields !== true) {
                            // binary columns are fetched only on request — the server leaves them
                            // out of a saved view's column list too, so selecting one here would
                            // hydrate a null instead of a not-loaded field
                        }
                        else
                            fieldList.push(SharedFieldMapper.MapFieldName(c.EntityField.CodeName));
                    }
                });
            }
        }
        return fieldList;
    }
    /**************************************************************************/
    // END ---- IRunViewProvider
    /**************************************************************************/


    /**************************************************************************/
    // START ---- IEntityDataProvider
    /**************************************************************************/
    public get ProviderType(): ProviderType {
        return ProviderType.Network;
    }

    public async GetRecordChanges(entityName: string, primaryKey: CompositeKey): Promise<RecordChange[]> {
        try {
            const p: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: `RecordID = '${primaryKey.Values()}' AND Entity = '${entityName}'`,
                //OrderBy: 'ChangedAt DESC',
            }
            const result = await this.RunView(p);
            if (result) {
                // sort the results client side because, for now, the RunViewParams doesn't support OrderBy dynamically like we tried. Later change this to do via the SQL query
                return result.Results.sort((a: RecordChange, b: RecordChange) => {
                    return (a.ChangedAt > b.ChangedAt) ? -1 : 1 // sort descending on the date.... GraphQL passes back the date as time since base date
                 });
            }
            else
                return null;
        }
        catch (e) {
            LogError(e);
            throw (e)
        }
    }


    /**
     * Returns a list of dependencies - records that are linked to the specified Entity/KeyValuePairs combination. A dependency is as defined by the relationships in the database. The MemberJunction metadata that is used
     * for this simply reflects the foreign key relationships that exist in the database. The CodeGen tool is what detects all of the relationships and generates the metadata that is used by MemberJunction. The metadata in question
     * is within the EntityField table and specifically the RelatedEntity and RelatedEntityField columns. In turn, this method uses that metadata and queries the database to determine the dependencies. To get the list of entity dependencies
     * you can use the utility method GetEntityDependencies(), which doesn't check for dependencies on a specific record, but rather gets the metadata in one shot that can be used for dependency checking.
     * @param entityName the name of the entity to check
     * @param KeyValuePairs the KeyValuePairs of the record to check
     */
    public async GetRecordDependencies(
        entityName: string,
        primaryKey: CompositeKey,
        _contextUser?: UserInfo | GetRecordDependenciesOptions,
        options?: GetRecordDependenciesOptions
    ): Promise<RecordDependency[]> {
        try {
            const resolvedOptions =
                options !== undefined
                    ? options
                    : _contextUser && !(_contextUser instanceof UserInfo) && !('UserRoles' in _contextUser) && !('Email' in _contextUser)
                      ? (_contextUser as GetRecordDependenciesOptions)
                      : undefined;

            // execute the gql query to get the dependencies
            const query = resolvedOptions
                ? gql`query GetRecordDependenciesQuery ($entityName: String!, $CompositeKey: CompositeKeyInputType!, $options: RecordDependencyOptionsInput) {
                GetRecordDependencies(entityName: $entityName, CompositeKey: $CompositeKey, options: $options) {
                    EntityName
                    RelatedEntityName
                    FieldName
                    FieldDisplayName
                    PrimaryKey {
                        KeyValuePairs {
                            FieldName
                            Value
                        }
                    }
                    IsSoftLink
                    EntityIDFieldName
                }
            }`
                : gql`query GetRecordDependenciesQuery ($entityName: String!, $CompositeKey: CompositeKeyInputType!) {
                GetRecordDependencies(entityName: $entityName, CompositeKey: $CompositeKey) {
                    EntityName
                    RelatedEntityName
                    FieldName
                    FieldDisplayName
                    PrimaryKey {
                        KeyValuePairs {
                            FieldName
                            Value
                        }
                    }
                    IsSoftLink
                    EntityIDFieldName
                }
            }`;

            // now we have our query built, execute it
            const vars: {
                entityName: string;
                CompositeKey: { KeyValuePairs: KeyValuePair[] };
                options?: GetRecordDependenciesOptions;
            } = {
                entityName: entityName,
                CompositeKey: { KeyValuePairs: this.ensureKeyValuePairValueIsString(primaryKey.KeyValuePairs) },
                ...(resolvedOptions ? { options: resolvedOptions } : {}),
            };
            const data = await this.ExecuteGQL(query, vars);

            if (data?.GetRecordDependencies && Array.isArray(data.GetRecordDependencies)) {
                return data.GetRecordDependencies.map((raw: {
                    EntityName: string;
                    RelatedEntityName: string;
                    FieldName: string;
                    FieldDisplayName?: string | null;
                    PrimaryKey?: { KeyValuePairs?: KeyValuePair[] };
                    IsSoftLink?: boolean | null;
                    EntityIDFieldName?: string | null;
                }): RecordDependency => {
                    const dep = new RecordDependency();
                    dep.EntityName = raw.EntityName;
                    dep.RelatedEntityName = raw.RelatedEntityName;
                    dep.FieldName = raw.FieldName;
                    dep.FieldDisplayName = raw.FieldDisplayName ?? undefined;
                    const kvps = (raw.PrimaryKey?.KeyValuePairs ?? []).map(kv => new KeyValuePair(kv.FieldName, kv.Value));
                    const pk = new CompositeKey(kvps);
                    if (pk.KeyValuePairs.length === 0 && kvps.length > 0) {
                        pk.KeyValuePairs = kvps;
                    }
                    dep.PrimaryKey = pk;
                    dep.IsSoftLink = raw.IsSoftLink ?? undefined;
                    dep.EntityIDFieldName = raw.EntityIDFieldName ?? undefined;
                    return dep;
                });
            }
            return [];
        }
        catch (e) {
            LogError(e);
            throw (e)
        }
    }

    protected ensureKeyValuePairValueIsString(kvps: KeyValuePair[]): {FieldName: string, Value: string}[] {
        return kvps.map(kv => {
            return {FieldName: kv.FieldName, Value: kv.Value.toString()}
        })
    }

    public async GetRecordDuplicates(params: PotentialDuplicateRequest, contextUser?: UserInfo): Promise<PotentialDuplicateResponse>
    {
        if(!params){
            return null;
        }

        const query: string = gql`query GetRecordDuplicatesQuery ($params: PotentialDuplicateRequestType!) {
            GetRecordDuplicates(params: $params) {
                Status
                ErrorMessage
                PotentialDuplicateResult {
                    EntityID
                    DuplicateRunDetailMatchRecordIDs
                    RecordPrimaryKeys {
                        KeyValuePairs {
                            FieldName
                            Value
                    }
                }
                    Duplicates {
                        ProbabilityScore
                        KeyValuePairs {
                            FieldName
                            Value
                        }
                    }
                }
            }
        }`

        let request = {
            EntityID: params.EntityID,
            EntityDocumentID: params.EntityDocumentID,
            ListID: params.ListID,
            ProbabilityScore: params.ProbabilityScore,
            Options: params.Options,
            RecordIDs: params.RecordIDs.map(recordID => {
                return recordID.Copy();
            })
        }
        const data = await this.ExecuteGQL(query, {params: request});

        if(data && data.GetRecordDuplicates){
            return data.GetRecordDuplicates;
        }
    }

    /**
     * Generates an ephemeral AI Smart Filter SQL WHERE clause preview via the `PreviewSmartFilter`
     * GraphQL endpoint without saving or mutating a `MJ: User Views` record.
     */
    public async PreviewSmartFilter(params: SmartFilterPreviewParams): Promise<SmartFilterPreviewResult> {
        const entityName = params?.EntityName?.trim() ?? '';
        const prompt = params?.Prompt?.trim() ?? '';
        if (!entityName) {
            return { Success: false, WhereClause: '', UserExplanation: '', ErrorMessage: 'EntityName is required.' };
        }
        if (!prompt) {
            return { Success: false, WhereClause: '', UserExplanation: '', ErrorMessage: 'Prompt is required.' };
        }

        const query = gql`query PreviewSmartFilterQuery(
            $entityName: String!,
            $prompt: String!,
            $alternateBaseView: String,
            $currentColumns: [String!],
            $currentOrderBy: String,
            $currentViewType: String,
            $currentWhereClause: String,
            $currentSmartFilterPrompt: String
        ) {
            PreviewSmartFilter(
                entityName: $entityName,
                prompt: $prompt,
                alternateBaseView: $alternateBaseView,
                currentColumns: $currentColumns,
                currentOrderBy: $currentOrderBy,
                currentViewType: $currentViewType,
                currentWhereClause: $currentWhereClause,
                currentSmartFilterPrompt: $currentSmartFilterPrompt
            ) {
                Success
                WhereClause
                HasWhereClauseChange
                SmartFilterPrompt
                ClearFilter
                UserExplanation
                ErrorMessage
                OrderBy
                Columns
                AddColumns
                RemoveColumns
                ViewTypeName
                GroupByField
                ViewTypeConfigJson
            }
        }`;

        const cleanedColumns = Array.isArray(params.CurrentColumns)
            ? params.CurrentColumns.map((c) => c.trim()).filter((c) => c.length > 0)
            : [];

        try {
            const data = await this.ExecuteGQL(query, {
                entityName,
                prompt,
                alternateBaseView: params.AlternateBaseView?.trim() || null,
                currentColumns: cleanedColumns.length > 0 ? cleanedColumns : null,
                currentOrderBy: params.CurrentOrderBy?.trim() || null,
                currentViewType: params.CurrentViewType?.trim() || null,
                currentWhereClause: params.CurrentWhereClause?.trim() || null,
                currentSmartFilterPrompt: params.CurrentSmartFilterPrompt?.trim() || null,
            }) as { PreviewSmartFilter?: SmartFilterPreviewResult } | null;

            const result = data?.PreviewSmartFilter;
            if (!result) {
                return {
                    Success: false,
                    WhereClause: '',
                    UserExplanation: '',
                    ErrorMessage: 'PreviewSmartFilter returned an empty response.',
                };
            }
            return {
                Success: Boolean(result.Success),
                WhereClause: result.WhereClause ?? '',
                ...(typeof result.HasWhereClauseChange === 'boolean' ? { HasWhereClauseChange: result.HasWhereClauseChange } : {}),
                ...(result.SmartFilterPrompt ? { SmartFilterPrompt: result.SmartFilterPrompt } : {}),
                ...(result.ClearFilter === true ? { ClearFilter: true } : {}),
                UserExplanation: result.UserExplanation ?? '',
                ...(result.ErrorMessage ? { ErrorMessage: result.ErrorMessage } : {}),
                ...(result.OrderBy ? { OrderBy: result.OrderBy } : {}),
                ...(Array.isArray(result.Columns) && result.Columns.length > 0 ? { Columns: result.Columns } : {}),
                ...(Array.isArray(result.AddColumns) && result.AddColumns.length > 0 ? { AddColumns: result.AddColumns } : {}),
                ...(Array.isArray(result.RemoveColumns) && result.RemoveColumns.length > 0 ? { RemoveColumns: result.RemoveColumns } : {}),
                ...(result.ViewTypeName ? { ViewTypeName: result.ViewTypeName } : {}),
                ...(result.GroupByField ? { GroupByField: result.GroupByField } : {}),
                ...(result.ViewTypeConfigJson ? { ViewTypeConfigJson: result.ViewTypeConfigJson } : {}),
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                WhereClause: '',
                UserExplanation: '',
                ErrorMessage: message || 'Failed to preview smart filter.',
            };
        }
    }

    /**
     * Ranked search over many entities in one GraphQL round-trip.
     *
     * Both the singular {@link SearchEntity} and the batched `SearchEntities`
     * forms on the client route through the same plural GQL endpoint — one
     * request, one response, regardless of how many entities are in `params`.
     * The full ranking (lexical + semantic + RRF blend + permission filter)
     * runs server-side against the backing database provider; the client just
     * unpacks the already-ranked, permission-filtered result groups and
     * returns them aligned by input order.
     *
     * Overrides the inherited `Promise.all`-based fan-out on `ProviderBase`
     * because the client has no embedder, no vector pool, and no business
     * doing the work locally — N round-trips to N entities would be silly when
     * one batched payload returns the same answer.
     */
    public async SearchEntities(params: SearchEntityParams[]): Promise<EntitySearchResult[][]> {
        if (!params || params.length === 0) return [];
        const valid = params.filter(p => p?.entityName && p?.searchText && p.searchText.trim());
        if (valid.length === 0) return params.map(() => []);

        const query = gql`query SearchEntitiesQuery($params: [SearchEntityInput!]!) {
            SearchEntities(params: $params) {
                Success
                ErrorMessage
                Groups {
                    EntityName
                    Results {
                        EntityRecordDocumentID
                        RecordID
                        Score
                        MatchType
                        LexicalScore
                        SemanticScore
                    }
                }
            }
        }`;

        const gqlParams = params.map(p => ({
            EntityName: p.entityName,
            SearchText: p.searchText,
            Mode: p.options?.mode ?? 'hybrid',
            RrfK: p.options?.rrfK,
            LexicalWeight: p.options?.weights?.lexical,
            SemanticWeight: p.options?.weights?.semantic,
            TopK: p.options?.topK,
            MinScore: p.options?.minScore,
            EntityDocumentID: p.options?.entityDocumentId,
        }));

        const data = await this.ExecuteGQL(query, { params: gqlParams });
        if (!data?.SearchEntities?.Success) {
            if (data?.SearchEntities?.ErrorMessage) {
                LogError(`SearchEntities GraphQL error: ${data.SearchEntities.ErrorMessage}`);
            }
            return params.map(() => []);
        }

        // Groups arrive aligned by input order; we trust the server to preserve that.
        const groups = data.SearchEntities.Groups as Array<{
            EntityName: string;
            Results: Array<{
                EntityRecordDocumentID: string | null;
                RecordID: string;
                Score: number;
                MatchType: EntitySearchResult['matchType'];
                LexicalScore: number | null;
                SemanticScore: number | null;
            }>;
        }>;

        return groups.map(group => group.Results.map(r => ({
            entityRecordDocumentId: r.EntityRecordDocumentID,
            recordId: r.RecordID,
            score: r.Score,
            matchType: r.MatchType,
            components: {
                lexical: r.LexicalScore ?? undefined,
                semantic: r.SemanticScore ?? undefined,
            },
        })));
    }

    /**
     * Singular form — convenience wrapper that calls the batched
     * {@link SearchEntities} with a single-element params list. Same one
     * GraphQL round-trip; same server-side ranking. Returning `results[0]`
     * is safe even for invalid inputs because `SearchEntities` returns an
     * empty array per slot in that case.
     */
    public async SearchEntity(params: SearchEntityParams): Promise<EntitySearchResult[]> {
        const groups = await this.SearchEntities([params]);
        return groups[0] ?? [];
    }

    /**
     * Unreachable on the client — `SearchEntity` and `SearchEntities` are both
     * overridden above to proxy through one batched GraphQL round-trip, so the
     * inherited template-method orchestration never invokes this. Implementing
     * the abstract method as a no-op is purely a type-system requirement.
     */
    protected async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
        return [];
    }

    /**
     * Client-side transport for a Remote Operation: marshals the operation key + JSON input over the
     * generic `ExecuteRemoteOperation` GraphQL mutation, and parses the JSON output back. The server
     * resolves and executes the operation in-process. Overrides the no-op default on `ProviderBase`;
     * key validation still runs in `ProviderBase.RouteOperation` before this is called.
     */
    protected override async InternalRouteOperation<TInput = unknown, TOutput = unknown>(operationKey: string, input: TInput, options: RemoteOpInvokeOptions): Promise<RemoteOpResult<TOutput>> {
        const mutation = gql`mutation ExecuteRemoteOperation($operationKey: String!, $inputJSON: String!, $invokeMode: String!, $progressChannelId: String, $contractFingerprint: String) {
            ExecuteRemoteOperation(input: { operationKey: $operationKey, inputJSON: $inputJSON, invokeMode: $invokeMode, progressChannelId: $progressChannelId, contractFingerprint: $contractFingerprint }) {
                success
                resultCode
                outputJSON
                handle
                errorMessage
            }
        }`;

        // RO-3 attached over-the-wire: when the caller wants progress, open a channel + subscribe to it BEFORE
        // the mutation, forward each RemoteOpProgress to onProgress, and tear it down when the call ends.
        // Progress is best-effort — a progress-channel error never fails the operation itself.
        let progressChannelId: string | undefined;
        let progressSub: { unsubscribe(): void } | undefined;
        if (options.onProgress) {
            progressChannelId = this.GenerateUUID();
            progressSub = this.Subscribe(REMOTE_OP_PROGRESS_SUBSCRIPTION, { channelId: progressChannelId }).subscribe({
                next: (data: { RemoteOperationProgress?: { ProgressJSON?: string } }) => {
                    const json = data?.RemoteOperationProgress?.ProgressJSON;
                    if (json) {
                        try {
                            options.onProgress!(JSON.parse(json) as RemoteOpProgress);
                        } catch {
                            /* ignore a malformed progress envelope */
                        }
                    }
                },
                error: () => {
                    /* best-effort: swallow progress-channel errors so they never fail the call */
                },
            });
            // Give the subscription socket a moment to establish before the op runs, so a fast op's early
            // progress isn't missed. Negligible for LongRunning ops (the only ones that emit progress).
            await new Promise((resolve) => setTimeout(resolve, 400));
        }

        try {
            const data = await this.ExecuteGQL(mutation, {
                operationKey,
                inputJSON: JSON.stringify(input ?? null),
                invokeMode: options.mode ?? 'attached',
                progressChannelId: progressChannelId ?? null,
                contractFingerprint: options.contractFingerprint ?? null,
            });
            const r = data?.ExecuteRemoteOperation;
            if (!r) {
                return { Success: false, ResultCode: 'NO_RESPONSE', ErrorMessage: 'No response from ExecuteRemoteOperation' };
            }
            return {
                Success: !!r.success,
                ResultCode: r.resultCode ?? undefined,
                Output: r.outputJSON != null ? (JSON.parse(r.outputJSON) as TOutput) : undefined,
                Handle: r.handle ?? undefined,
                ErrorMessage: r.errorMessage ?? undefined,
            };
        } catch (e) {
            return { Success: false, ResultCode: 'TRANSPORT_ERROR', ErrorMessage: e instanceof Error ? e.message : String(e) };
        } finally {
            progressSub?.unsubscribe();
        }
    }

    public async MergeRecords(request: RecordMergeRequest, contextUser?: UserInfo, options?: EntityMergeOptions): Promise<RecordMergeResult> {
        const e = this.Entities.find(e=>e.Name.trim().toLowerCase() === request.EntityName.trim().toLowerCase());
        if (!e || !e.AllowRecordMerge)
            throw new Error(`Entity ${request.EntityName} does not allow record merging, check the AllowRecordMerge property in the entity metadata`);

        try {
            // execute the gql query to get the dependencies
            const mutation = gql`mutation MergeRecordsMutation ($request: RecordMergeRequest!) {
                MergeRecords(request: $request) {
                    Success
                    OverallStatus
                    RecordMergeLogID
                    RecordStatus {
                        CompositeKey {
                            KeyValuePairs {
                                FieldName
                                Value
                            }
                        }
                        Success
                        RecordMergeDeletionLogID
                        Message
                    }
                }
            }`

            // create a new request that is compatible with the server's expectations where field maps and also the primary key values are all strings
            const newRequest = {
                EntityName: request.EntityName,
                SurvivingRecordCompositeKey: {KeyValuePairs: this.ensureKeyValuePairValueIsString(request.SurvivingRecordCompositeKey.KeyValuePairs)},
                FieldMap: request.FieldMap?.map(fm => {
                    return {
                        FieldName: fm.FieldName,
                        Value: fm.Value != null ? fm.Value.toString() : null
                    }
                }),
                ...(request.SubtypeFieldMaps ? {
                    SubtypeFieldMaps: request.SubtypeFieldMaps.map(sm => ({
                        EntityName: sm.EntityName,
                        FieldMap: sm.FieldMap.map(fm => ({
                            FieldName: fm.FieldName,
                            Value: fm.Value != null ? fm.Value.toString() : null
                        }))
                    }))
                } : {}),
                RecordsToMerge: request.RecordsToMerge.map(r => {
                    return r.Copy();
                })
            }

            // now we have our query built, execute it
            const data = await this.ExecuteGQL(mutation, {request: newRequest});

            return data?.MergeRecords; // shape of the result should exactly match the RecordDependency type
        }
        catch (e) {
            LogError(e);
            return {
                Success: false,
                OverallStatus: e && e.message ? e.message : e,
                RecordStatus: [],
                RecordMergeLogID: "",
                Request: request,
            }
            throw (e)
        }
    }

    /**
     * Field-level security, client side. The current user's denied-READ set is computable HERE
     * because `EntityFieldPermission` records ship to clients with entity metadata — so the
     * provider can exclude denied fields from the selection sets it requests (a GraphQL response
     * always contains every REQUESTED key, so key-omission — which drives
     * `EntityField.NotLoaded` marking in the hydration paths — only happens for fields never
     * requested). Empty for unrestricted users and non-FLS entities.
     *
     * **This is an optimization, not the correctness boundary.** It is computed from metadata
     * this client holds, which can lag the server's — and which it may not hold at all once
     * metadata filtering lands (issue #3485). What makes a response correct regardless is the
     * server's own `ReadableFields___`; see {@link ApplyServerFieldAccess}.
     */
    private getDeniedReadFieldNamesForCurrentUser(entityInfo: EntityInfo): Set<string> {
        if (!entityInfo?.EffectiveReadFieldSecurityApplies || !this.CurrentUser) {
            return new Set<string>();
        }
        return entityInfo.GetEffectiveDeniedReadFields(this.CurrentUser);
    }

    /**
     * The `ReadableFields___` selection to append to a query, or `''` when it should not be asked
     * for. See {@link ReadableFieldsTransportKey} for what it carries.
     *
     * **Gated on the ENTITY's field-security flag, deliberately not on whether THIS user currently
     * has denials.** Gating on the user's denied set would re-introduce the dependence on local
     * metadata this key exists to remove: in the window right after a permission change the client
     * believes it is unrestricted, would not ask, and would silently load the server's nulls as
     * real values. The entity-level flag is stable configuration by comparison.
     *
     * Not asking on non-FLS entities — which is nearly all of them — also keeps this client
     * working against a server whose generated schema predates the key. On an FLS-enabled entity
     * the two must match versions, which is the narrow and acceptable coupling: restricting a
     * non-nullable column is broken on such a server regardless.
     */
    private fieldSecurityTransportSelection(entityInfo: EntityInfo): string {
        return entityInfo?.EffectiveReadFieldSecurityApplies ? ReadableFieldsTransportKey : '';
    }

    /**
     * Turns fields the SERVER withheld into genuine key-absence on a response payload, so the
     * hydration paths mark them {@link EntityField.NotLoaded} rather than loading a null over
     * them.
     *
     * This is needed because deleting the key server-side is not sufficient by itself: GraphQL
     * emits every SELECTED field, so a withheld field the client asked for arrives as an explicit
     * `null` that is indistinguishable from a genuine one. Rewriting it back to absence here is
     * what preserves the "key-absence means not-loaded, never means null" contract end to end.
     *
     * Two sources, in priority order:
     *
     * 1. **The server's `ReadableFields___`** — authoritative. It describes the request that
     *    actually ran, so it is correct even when this client's metadata is stale, and it stays
     *    correct once metadata filtering (issue #3485) means the client may not hold the
     *    permission rules at all. Anything not on that list is withheld, whatever value arrived.
     * 2. **This client's own denied set** — the fallback, for a server predating the transport
     *    key. Only null values are pruned here: a non-null arrival means the local set is stale
     *    in the safe direction (the server actually allowed the field), and dropping a real value
     *    would be a regression rather than a protection.
     *
     * The transport key itself is always removed — it is not an entity field, and leaving it on
     * the payload would trip `SetMany`'s field-not-found warning during hydration.
     */
    protected ApplyServerFieldAccess<T>(entityInfo: EntityInfo, row: T): T {
        if (!row || typeof row !== 'object') return row;
        const record = row as Record<string, unknown>;
        const readable = record[ReadableFieldsTransportKey];
        delete record[ReadableFieldsTransportKey];

        if (Array.isArray(readable)) {
            const allowed = new Set(readable.map(n => String(n).trim().toLowerCase()));
            for (const field of entityInfo.Fields) {
                if (allowed.has(field.Name.trim().toLowerCase())) continue;
                delete record[field.Name];
                delete record[field.CodeName];
            }
            return row;
        }

        const denied = this.getDeniedReadFieldNamesForCurrentUser(entityInfo);
        if (denied.size === 0) return row;
        for (const field of entityInfo.Fields) {
            if (!denied.has(field.Name.trim().toLowerCase())) continue;
            if (record[field.Name] === null) delete record[field.Name];
            if (record[field.CodeName] === null) delete record[field.CodeName];
        }
        return row;
    }

    private _isaParentPreSaveSnapshot = new WeakMap<
        BaseEntity,
        {
            wasSaved: boolean;
            fields: Map<string, { dirty: boolean; value: unknown; oldValue: unknown }>;
        }
    >();

    private getParentPreSaveFieldSnapshot(
        entity: BaseEntity,
        field: EntityField
    ): { dirty: boolean; value: unknown; oldValue: unknown } | undefined {
        const entry = this._isaParentPreSaveSnapshot.get(entity);
        if (!entry) {
            return undefined;
        }
        const fSnap = entry.fields.get(field.Name);
        if (!fSnap) {
            return undefined;
        }
        // If a prior chain save aborted after IsParentEntitySave (before provider.Save(leaf) ran)
        // and the caller subsequently reverted or reloaded this field on the parent, the field's
        // current value no longer matches the value captured when IsParentEntitySave finalized it.
        // Evict only the mismatched field entry so other dirty fields on the same parent remain intact.
        if (field.Value !== fSnap.value) {
            entry.fields.delete(field.Name);
            return undefined;
        }
        return fSnap;
    }

    /**
     * Returns true when any ancestor in `entity`'s IS-A parent chain was already persisted
     * before this chain save began. Reads `_isaParentPreSaveSnapshot.wasSaved` when present
     * because `BaseEntity._innerSave` finalizes parent saves in memory (setting `parent.IsSaved = true`)
     * before `GraphQLDataProvider.Save(leaf)` runs.
     */
    private hasSavedISAAncestorBeforeSave(entity: BaseEntity): boolean {
        let parent = entity.ISAParent;
        while (parent) {
            const snap = this._isaParentPreSaveSnapshot.get(parent);
            const wasSaved = snap ? snap.wasSaved : parent.IsSaved === true;
            if (wasSaved) {
                return true;
            }
            parent = parent.ISAParent;
        }
        return false;
    }

    /**
     * Resolves the effective `DefaultValue` for `field`, walking the IS-A parent chain when
     * `field` is an inherited virtual column on a child entity (whose own `__mj.EntityField`
     * row does not duplicate the owning ancestor column's `DefaultValue`).
     */
    private resolveEffectiveDefaultValue(entity: BaseEntity, field: EntityField): string | null {
        const ownDefault = field.EntityFieldInfo.DefaultValue;
        if (ownDefault !== null && ownDefault !== undefined && String(ownDefault).trim().length > 0) {
            return String(ownDefault);
        }
        let parent = entity.ISAParent;
        while (parent) {
            const parentFieldInfo = parent.EntityInfo.Fields.find(ef => ef.Name === field.Name);
            if (
                parentFieldInfo?.DefaultValue !== null &&
                parentFieldInfo?.DefaultValue !== undefined &&
                String(parentFieldInfo.DefaultValue).trim().length > 0
            ) {
                return String(parentFieldInfo.DefaultValue);
            }
            parent = parent.ISAParent;
        }
        if (entity.EntityInfo.IsChildType) {
            const inherited = entity.EntityInfo.AllParentFields.find(pf => pf.Name === field.Name);
            if (
                inherited?.DefaultValue !== null &&
                inherited?.DefaultValue !== undefined &&
                String(inherited.DefaultValue).trim().length > 0
            ) {
                return String(inherited.DefaultValue);
            }
        }
        return null;
    }

    /**
     * Extracts a literal UUID string from a column's `DefaultValue` if and only if the default
     * represents a static UUID (e.g. `F51358F3-9447-4176-B313-BF8025FD8D09` or
     * `'F51358F3-9447-4176-B313-BF8025FD8D09'::uuid`). SQL generator expressions such as
     * `newsequentialid()`, `newid()`, or `gen_random_uuid()` return `null` so they are never
     * serialized as literal strings.
     */
    private extractLiteralUuidDefault(defaultValue: string | null): string | null {
        if (!defaultValue) {
            return null;
        }
        let candidate = defaultValue.trim();
        candidate = candidate.replace(/::uuid$/i, '').trim();
        while (candidate.startsWith('(') && candidate.endsWith(')')) {
            candidate = candidate.slice(1, -1).trim();
        }
        if (candidate.startsWith("'") && candidate.endsWith("'") && candidate.length >= 2) {
            candidate = candidate.slice(1, -1).trim();
        }
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate)
            ? candidate
            : null;
    }

    /**
     * Clears any pre-save dirty/OldValue snapshots recorded for `entity`'s `ISAParent` chain.
     */
    public ClearISAParentPreSaveSnapshots(entity: BaseEntity): void {
        let p = entity.ISAParent;
        while (p) {
            this._isaParentPreSaveSnapshot.delete(p);
            p = p.ISAParent;
        }
    }

    /**
     * Checks whether `field` is dirty on `entity` or, for IS-A child entities where parent
     * fields are mirrored as virtual fields, on any ancestor in the `ISAParent` chain.
     */
    public IsFieldDirtyOnChain(entity: BaseEntity, field: EntityField): boolean {
        return this.isFieldDirtyOnChain(entity, field);
    }

    private isFieldDirtyOnChain(entity: BaseEntity, field: EntityField): boolean {
        const snap = this.getParentPreSaveFieldSnapshot(entity, field);
        if (snap?.dirty) {
            return true;
        }
        if (entity.ISAParent && entity.EntityInfo?.ParentEntityFieldNames?.has(field.Name)) {
            const parentField = entity.ISAParent.Fields.find(pf => pf.Name === field.Name);
            if (parentField) {
                return this.isFieldDirtyOnChain(entity.ISAParent, parentField) || field.Dirty;
            }
        }
        return field.Dirty;
    }

    /**
     * Retrieves the pre-mutation `OldValue` for `field` on `entity`, consulting the `ISAParent`
     * chain for the authoritative `OldValue` of parent-owned fields.
     */
    private getFieldOldValueOnChain(entity: BaseEntity, field: EntityField): unknown {
        const snap = this.getParentPreSaveFieldSnapshot(entity, field);
        if (snap !== undefined) {
            return snap.oldValue;
        }
        if (entity.ISAParent && entity.EntityInfo?.ParentEntityFieldNames?.has(field.Name)) {
            const parentField = entity.ISAParent.Fields.find(pf => pf.Name === field.Name);
            if (parentField) {
                return this.getFieldOldValueOnChain(entity.ISAParent, parentField);
            }
        }
        return field.OldValue;
    }

    /**
     * Merges a delta GraphQL mutation response (`converted`) onto the entity's currently loaded
     * in-memory field map (`entity.GetAll()`) so `BaseEntity.finalizeSave()` retains clean loaded
     * fields without marking them `NotLoaded`, while keeping previously `NotLoaded` fields absent.
     *
     * Fields that are denied read access for the current user are stripped from the base map, and
     * for any field where `Name !== CodeName` (e.g. `'First Name'` vs `'First_Name'`) whose
     * `CodeName` arrived in `converted`, the pre-save `Name` key is removed so the server's
     * returned value is authoritative without duplicate keys.
     */
    private mergeDeltaResponseWithEntity(
        entity: BaseEntity,
        converted: Record<string, unknown>,
        isDeniedRead: (fieldName: string) => boolean
    ): Record<string, unknown> {
        if (!converted || typeof converted !== 'object' || typeof entity.GetAll !== 'function') {
            return converted;
        }
        const base: Record<string, unknown> = { ...(entity.GetAll() as Record<string, unknown>) };
        for (const field of entity.Fields) {
            if (isDeniedRead(field.Name)) {
                delete base[field.Name];
                delete base[field.CodeName];
                continue;
            }
            if (field.Name !== field.CodeName && Object.prototype.hasOwnProperty.call(converted, field.CodeName)) {
                delete base[field.Name];
            }
        }
        return { ...base, ...converted };
    }

    /**
     * Persists a `BaseEntity` over GraphQL via the generated `Create<Type>` or `Update<Type>` mutation.
     *
     * ### Delta-Only Update Wire Protocol
     * - **Create (`!entity.IsSaved` or IS-A promotion create)**: Sends all loaded, writable,
     *   non-denied-read fields in `vars.input` (plus the shared primary key on an IS-A promotion create),
     *   ensuring client-initialized `NewRecord()` defaults and required `Create*Input` fields are transmitted,
     *   and requests all readable fields in the mutation selection set.
     * - **Update (`entity.IsSaved && !isaPromotionCreate`)**: Sends **only** primary keys and dirty
     *   writable fields (`f.IsPrimaryKey || (!f.ReadOnly && !f.NotLoaded && f.Dirty)`) in both
     *   `vars.input` and `vars.input.OldValues___`. Clean fields, read-only fields (`__mj_CreatedAt`,
     *   `__mj_UpdatedAt`), virtual fields, and `NotLoaded` fields are omitted from the mutation input.
     * - **Response selection on Update**: Requests primary keys, `__mj_CreatedAt` / `__mj_UpdatedAt`,
     *   dirty fields, server-derived fields, and every other loaded non-binary field, so a concurrent
     *   change the server preserved on an untouched column reaches the entity. `NotLoaded` and binary
     *   fields are not requested. The response is merged onto `entity.GetAll()` before
     *   `ApplyServerFieldAccess` so `BaseEntity.finalizeSave()` preserves `NotLoaded` on unloaded fields.
     * - **`datestamps_only` return mode**: Requests only primary keys and `__mj_CreatedAt` /
     *   `__mj_UpdatedAt` and merges the response onto `entity.GetAll()`.
     * - **Forced full save (`options?.IgnoreDirtyState === true`)**: Bypasses the dirty-only filter on
     *   `Update`, sending all loaded writable fields and requesting all readable fields.
     */
    public async Save(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions) : Promise<{}> {
        // IS-A parent entity save: the full ORM pipeline (permissions, validation, events)
        // already ran in BaseEntity._InnerSave(). Skip the network call — the leaf entity's
        // mutation will include all chain fields. Return current entity state.
        if (options?.IsParentEntitySave) {
            const snapshot = new Map<string, { dirty: boolean; value: unknown; oldValue: unknown }>();
            for (const f of entity.Fields) {
                snapshot.set(f.Name, {
                    dirty: this.isFieldDirtyOnChain(entity, f),
                    value: f.Value,
                    oldValue: this.getFieldOldValueOnChain(entity, f),
                });
            }
            this._isaParentPreSaveSnapshot.set(entity, {
                wasSaved: entity.IsSaved === true,
                fields: snapshot,
            });
            const result = new BaseEntityResult();
            result.StartedAt = new Date();
            result.EndedAt = new Date();
            result.Type = entity.IsSaved ? 'update' : 'create';
            result.Success = true;
            result.NewValues = entity.GetAll();
            entity.RegisterResultHistoryEntry(result);
            return result.NewValues;
        }

        const result = new BaseEntityResult();
        let deferParentSnapshotCleanup = false;
        try {
            entity.RegisterTransactionPreprocessing(); // as of the time of writing, this isn't technically needed because we are not doing any async preprocessing, but it is good to have it here for future use in case something is added with async between here and the TransactionItem being added.

            const vars = { input: {} };
            const type: string = entity.IsSaved ? "Update" : "Create";

            result.StartedAt = new Date();
            result.Type = entity.IsSaved ? 'update' : 'create';
            result.OriginalValues = entity.Fields.map(f => { return {FieldName: f.CodeName, Value: f.Value} });
            entity.RegisterResultHistoryEntry(result); // push the new result as we have started a process

            // Create the query for the mutation first, we will provide the specific
            // input values later in the loop below. Here we are just setting up the mutation
            // and the fields that will be returned since the mutation returns back the latest
            // values for the entity and we need to have those values to update the entity after the
            // save

            const graphQLTypeName = getGraphQLTypeNameBase(entity.EntityInfo);
            const mutationName = `${type}${graphQLTypeName}`

            // Only pass along writable fields, AND the primary key when the server must NOT mint it:
            // on an update, and on an IS-A PROMOTION create. An IS-A child's key is ReadOnly because
            // in IS-A the shared key IS the relationship — it belongs to the root, not to this table.
            // A promotion is a NEW child bound to a parent that already EXISTS (an Animal that is now
            // also a Dog): the parent's own Save() is short-circuited above (IsParentEntitySave) on
            // the premise that this mutation carries the whole chain, so if the key were dropped
            // here nothing would tell the server which parent row this is about — it would mint a
            // fresh GUID and INSERT a second copy of the parent. The key is sent ONLY when the
            // parent is saved: a whole-chain create (new parent + new child) keeps sending no key,
            // so the server still mints the root identity and pays no parent lookup on that path.
            //
            // On an Update (when options.IgnoreDirtyState is not set), only primary keys and dirty
            // writable fields are included in vars.input (generated Update*Input types mark all
            // non-PK fields optional).
            //
            // NotLoaded fields are OMITTED from the mutation input entirely (legal — the
            // generated Update input types mark every non-PK field optional): their value is
            // a construction artifact the user was never shown, and the NOT-NULL fabrication
            // fallback below must never run for them. An explicitly (blind-)set field has its
            // flag cleared and flows normally — the write-only case.
            // Denied-READ fields are dropped from both the input and the response selection.
            // Input: the loop below calls entity.Get(), which throws for a denied field.
            // Response: a never-requested key comes back absent, which is what marks the field
            // NotLoaded on the refresh, and a denied NOT-NULL column no longer breaks response
            // serialization.
            //
            // Only the READ verb is filtered here. A readable-but-update-denied field that was
            // dirtied is still SENT so the server can reject the attempt to change it — its check
            // is dirty-only (BaseEntity.CheckFieldLevelUpdatePermissions). Create-denied values are
            // dropped server-side (ApplyFieldLevelCreateSuppression). Filtering either verb
            // here would replace a visible refusal with a silent success.
            const isaPromotionCreate = !entity.IsSaved && entity.EntityInfo.IsChildType && this.hasSavedISAAncestorBeforeSave(entity);
            const isUpdate = entity.IsSaved && !isaPromotionCreate;
            const filterToDirtyOnly = isUpdate && !options?.IgnoreDirtyState;
            const effectiveReturnMode = options?.SaveReturnMode ?? entity.EntityInfo.SaveReturnMode;
            const shouldMergeDeltaResponse = filterToDirtyOnly || IsDatestampsOnlyReturnMode(effectiveReturnMode, !isUpdate);
            const deniedReadFields = this.getDeniedReadFieldNamesForCurrentUser(entity.EntityInfo);
            const isDeniedRead = (fieldName: string) => deniedReadFields.has(fieldName.trim().toLowerCase());
            // Exclude non-Active (Deprecated / Disabled) fields from Save() unless the caller
            // explicitly modified them, avoiding false-positive BaseEntity.Get / BaseEntity.SetMany
            // deprecation warnings on Create or forced full saves.
            const isNonActiveField = (f: EntityField) =>
                Boolean(f.EntityFieldInfo.Status && f.EntityFieldInfo.Status !== 'Active');
            const isFieldWrittenForSave = (f: EntityField): boolean => {
                if (this.isFieldDirtyOnChain(entity, f)) {
                    return true;
                }
                if (!isUpdate) {
                    if (!f.NeverSet) {
                        return true;
                    }
                    if (entity.ISAParent && entity.EntityInfo.ParentEntityFieldNames?.has(f.Name)) {
                        const parentField = entity.ISAParent.Fields.find(pf => pf.Name === f.Name);
                        if (parentField && !parentField.NeverSet) {
                            return true;
                        }
                    }
                }
                return false;
            };
            const filteredFields = entity.Fields.filter(f =>
                (!f.ReadOnly || (f.IsPrimaryKey && (entity.IsSaved || isaPromotionCreate))) &&
                (f.IsPrimaryKey || (
                    !f.NotLoaded &&
                    !isDeniedRead(f.Name) &&
                    (!isNonActiveField(f) || isFieldWrittenForSave(f)) &&
                    (!filterToDirtyOnly || this.isFieldDirtyOnChain(entity, f))
                )));
            const serverDerivedFields = GraphQLDataProvider._serverDerivedUpdateFieldsByEntity.get(entity.EntityInfo.Name);
            const returnFields = entity.Fields.filter(f => {
                if (isDeniedRead(f.Name)) {
                    return false;
                }
                if (effectiveReturnMode === 'datestamps_only') {
                    return (
                        f.IsPrimaryKey ||
                        f.EntityFieldInfo.IsSpecialDateField ||
                        f.EntityFieldInfo.IsSpecialUserAuditField
                    );
                }
                if (filterToDirtyOnly) {
                    // Every loaded non-binary field comes back, not only the dirty ones: the server
                    // merges a concurrent change to an untouched column into the saved row, and the
                    // entity can only reflect that change if the response carries the column.
                    return (
                        f.IsPrimaryKey ||
                        f.EntityFieldInfo.IsSpecialDateField ||
                        f.EntityFieldInfo.IsSpecialUserAuditField ||
                        this.isFieldDirtyOnChain(entity, f) ||
                        Boolean(serverDerivedFields?.has(f.Name)) ||
                        (!f.NotLoaded && !f.EntityFieldInfo.IsBinaryFieldType)
                    );
                }
                return true;
            });
                const inner = `                ${mutationName}(input: $input) {
                ${returnFields
                    .map(f => SharedFieldMapper.MapFieldName(f.CodeName)).join("\n                    ")}
                    ${this.fieldSecurityTransportSelection(entity.EntityInfo)}
            }`
            const outer = gql`mutation ${type}${graphQLTypeName} ($input: ${mutationName}Input!) {
                ${inner}
            }
            `
            for (let i = 0; i < filteredFields.length; i++) {
                const f = filteredFields[i];
                // use entity.Get() instead of f.Value
                // in case there is an IsA relationship where parent entity 
                // is where the value is. f.Value would still be old value
                let val = entity.Get(f.Name); 
                if (val) {
                    // type conversions as needed for GraphQL
                    switch(f.EntityFieldInfo.TSType) {
                        case EntityFieldTSType.Date:
                            val = val.getTime();
                            break;
                        case EntityFieldTSType.Boolean:
                            if (typeof val !== 'boolean') {
                                val = parseInt(val) === 0 ? false : true; // convert to boolean
                            }
                            break;
                        case EntityFieldTSType.Number:
                            if (typeof val !== 'number') {
                                const numValue = Number(val);
                                if (!isNaN(numValue)) {
                                  val = numValue;
                                }      
                            }
                            break;
                    }
                }

                if ((val === null || val === undefined) && f.EntityFieldInfo.AllowsNull === false) {
                    // No value on a NOT NULL column: resolve the effective default across the IS-A
                    // chain (child virtual fields do not copy the owning ancestor's DefaultValue).
                    const effectiveDefault = this.resolveEffectiveDefaultValue(entity, f);
                    if (f.EntityFieldInfo.IsUniqueIdentifier) {
                        const literalUuid = this.extractLiteralUuidDefault(effectiveDefault);
                        if (literalUuid !== null) {
                            val = literalUuid;
                        } else {
                            // Never fabricate '' for a uniqueidentifier/uuid column: '' is never
                            // a valid GUID and crashes SQL parameter binding. Omit the field so
                            // the server/DB default fires (or validation reports the missing field).
                            continue;
                        }
                    } else if (effectiveDefault !== null) {
                        val = effectiveDefault;
                    } else {
                        // no default value, null value and field doesn't allow nulls, so set to either 0 or empty string
                        if (f.FieldType === EntityFieldTSType.Number || f.FieldType === EntityFieldTSType.Boolean)
                            val = 0;
                        else
                            val = '';
                    }
                }
                vars.input[SharedFieldMapper.MapFieldName(f.CodeName)] = val;
            }

            // Carry restore lineage across the network.
            // BaseEntity._restoreContext is a client-side-only field — it doesn't
            // serialize through GraphQL automatically. When set, mirror it onto the
            // mutation input as RestoreContext___ so the server-side resolver can
            // call SetRestoreContext() on the freshly-constructed BaseEntity before
            // Save(). Without this, the data provider on the server reads
            // entity.RestoreContext as null and writes Source='Internal' with NULL
            // lineage columns — i.e., the restore audit trail is silently lost.
            const clientRestoreContext = entity.RestoreContext;
            if (clientRestoreContext) {
                vars.input['RestoreContext___'] = {
                    SourceChangeID: clientRestoreContext.SourceChangeID,
                    Reason: clientRestoreContext.Reason,
                };
            }

            // On Update (when SkipOldValuesCheck === false), attach OldValues___ for server-side
            // optimistic concurrency checking.
            // Delta-only OldValues___: on normal updates (!options?.IgnoreDirtyState), include ONLY
            // primary keys and dirty writable fields (matching the delta sent in vars.input),
            // omitting clean fields, read-only fields, virtual fields, and NotLoaded fields.
            // When options?.IgnoreDirtyState is true, include all loaded writable fields alongside
            // primary keys.
            let wireOldValues: { Key: string; Value: string | null }[] | undefined;
            if (isUpdate && options?.SkipOldValuesCheck === false) {
                const oldValueFields = options?.IgnoreDirtyState
                    ? entity.Fields.filter(f => f.IsPrimaryKey || (!f.NotLoaded && !f.ReadOnly && !isDeniedRead(f.Name)))
                    : entity.Fields.filter(f => f.IsPrimaryKey || (!f.NotLoaded && !f.ReadOnly && !isDeniedRead(f.Name) && this.isFieldDirtyOnChain(entity, f)));
                const ov = oldValueFields.map(f => {
                    const rawOldVal = this.getFieldOldValueOnChain(entity, f);
                    let val: string | null = null;
                    if (rawOldVal !== null && rawOldVal !== undefined) {
                        if (f.EntityFieldInfo.TSType === EntityFieldTSType.Date)
                            val = (rawOldVal instanceof Date ? rawOldVal.getTime() : new Date(String(rawOldVal)).getTime()).toString();
                        else if (f.EntityFieldInfo.TSType === EntityFieldTSType.Boolean)
                            val = rawOldVal === true ? "1" : "0";
                        else if (typeof rawOldVal !== "string")
                            val = String(rawOldVal);
                        else
                            val = rawOldVal;
                    }
                    return { Key: SharedFieldMapper.MapFieldName(f.CodeName), Value: val };
                });
                vars.input['OldValues___'] = ov; // add the OldValues prop to the input property that is part of the vars already
                wireOldValues = ov;
            }

            if (entity.TransactionGroup) {
                const mutationInputTypes = [
                    {
                        varName: 'input',
                        inputType: mutationName + 'Input!'
                    }
                ];
                const extraData: {
                    mutationName: string;
                    mutationInputTypes: { varName: string; inputType: string }[];
                    ignoreDirtyState?: boolean;
                    oldValues?: { Key: string; Value: string | null }[];
                } = {
                    mutationName,
                    mutationInputTypes: mutationInputTypes
                };
                if (options?.IgnoreDirtyState) {
                    extraData.ignoreDirtyState = true;
                }
                // The group sends these with the item so the server checks this update for
                // concurrent changes exactly as it checks a single-record update.
                if (wireOldValues && wireOldValues.length > 0) {
                    extraData.oldValues = wireOldValues;
                }

                entity.RaiseReadyForTransaction(); // let the entity know we're ready to be part of the transaction

                // we are part of a transaction group, so just add our query to the list
                // and when the transaction is committed, we will send all the queries at once
                entity.TransactionGroup.AddTransaction(new TransactionItem(        entity, 
                                                                                   result.Type === 'create' ? 'Create' : 'Update', 
                                                                                   inner, vars, 
                                                                                   extraData,
                                                                                   (results: any, success: boolean) => {
                    // we get here whenever the transaction group does gets around to committing
                    // our query. We need to update our entity with the values that were returned
                    // from the mutation if it was successful.
                    result.EndedAt = new Date();
                    if (success && results) {
                        // got our data, send it back to the caller, which is the entity object
                        // and that object needs to update itself from this data.
                        result.Success = true;
                        const converted = this.ConvertBackToMJFields(results);
                        const merged = shouldMergeDeltaResponse
                            ? this.mergeDeltaResponseWithEntity(entity, converted, isDeniedRead)
                            : converted;
                        // Prune stale-metadata nulls so the entity's post-save refresh
                        // (finalizeSave) sees key-omission and marks NotLoaded correctly.
                        const hydrated = this.ApplyServerFieldAccess(entity.EntityInfo, merged);
                        if (shouldMergeDeltaResponse && results && typeof results === 'object') {
                            for (const key of Object.keys(results)) {
                                delete results[key];
                            }
                            Object.assign(results, hydrated);
                        }
                        result.NewValues = hydrated;
                    }
                    else {
                        // the transaction failed, nothing to update, but we need to call Reject so the
                        // promise resolves with a rejection so our outer caller knows
                        result.Success = false;
                        result.Message = 'Transaction failed';
                    }
                }));

                deferParentSnapshotCleanup = true;
                return true; // part of a TG always return true after we setup the transaction group item above
            }
            else {
                // not part of a transaction group, so just go for it and send across our GQL. The
                // mutation writes this entity, so only its dedup-linger entries are dropped.
                const d = await this.ExecuteGQL(outer, vars, true, { AffectedEntityNames: [entity.EntityInfo.Name] })
                if (d && d[mutationName]) {
                    result.Success = true;
                    result.EndedAt = new Date();
                    const converted = this.ConvertBackToMJFields(d[mutationName]);
                    const merged = shouldMergeDeltaResponse
                        ? this.mergeDeltaResponseWithEntity(entity, converted, isDeniedRead)
                        : converted;
                    // Prune stale-metadata nulls so finalizeSave's re-hydration sees
                    // key-omission and marks NotLoaded correctly on the refresh.
                    result.NewValues = this.ApplyServerFieldAccess(entity.EntityInfo, merged);
                    return result.NewValues;
                }
                else
                    throw new Error(`Save failed for ${entity.EntityInfo.ClassName}`);
            }
        }
        catch (e) {
            result.Success = false;
            result.EndedAt = new Date();
            result.Message = e.response?.errors?.length > 0 ? e.response.errors[0].message : e.message;
            // A refusal from Validate()/ValidateAsync() on the server arrives twice: as the prose in
            // `message` (kept above, for the toast) and as `extensions.validationErrors`, the same
            // reasons with their field names. Rehydrating them here — the result is already
            // registered on the entity — means `record.LatestResult.Errors` reads exactly as it does
            // after a local Validate() refusal, so the form paints the fields either way. Empty when
            // the server sent none (a SQL error, a permission refusal).
            const extensions = e.response?.errors?.[0]?.extensions;
            result.Errors = DeserializeValidationErrors(extensions?.validationErrors);
            // Whether `Message` already renders those errors is a fact only the SERVER knows (it threw
            // the message), so it states it on the wire and we repeat it — never inferred here. Without
            // the statement CompleteMessage keeps today's behaviour (the text may read twice).
            result.MessageIncludesErrors = result.Errors.length > 0 && extensions?.messageIncludesValidationErrors === true;
            // A field-level concurrency refusal (ResolverBase throws it with this code) is reported the
            // way a server-side save reports it, so a caller can tell "the row changed since it was
            // loaded" from any other failure and reload the row before saving again.
            if (extensions?.code === 'CONCURRENT_MODIFICATION_CONFLICT') {
                const fields: unknown = extensions.conflictingFields;
                result.ConcurrencyConflict = {
                    ConflictingFields: Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [],
                };
            }
            // A unique-key or foreign-key refusal names its kind on the wire, so browser code reads
            // `LatestResult.ConstraintViolation` exactly as server code does, not the message text.
            result.ConstraintViolation = ReadConstraintViolation(extensions?.constraintViolation);
            LogError(e);
            return null;
        }
        finally {
            if (!deferParentSnapshotCleanup) {
                this.ClearISAParentPreSaveSnapshots(entity);
            }
        }
    }

    /**
     * Resolves the `EntityField` on `entity` that one of a CompositeKey's `FieldName`s refers to.
     *
     * The direct, case- and whitespace-insensitive name match is the normal path. It misses when
     * the caller built the key from a HARDCODED column name — `CompositeKey.FromID(id)` invents
     * `'ID'` — while the entity's real primary key is called something else (`cst_key`,
     * `individual_id`). Every MJ core entity happens to be `ID`-keyed, so that mismatch is
     * invisible across the whole core product and appears only on entities mapped from an
     * external schema.
     *
     * When the key names exactly ONE column and the entity has exactly ONE primary key, the
     * caller's intent is unambiguous — the single name it supplied can only mean "the primary
     * key" — so the entity's primary key is used regardless of what the name was. Anything else
     * (a composite key, or a name that is genuinely not a primary-key column) is a real defect
     * and is now reported as one, naming the entity and the key it was handed. Previously both
     * cases dereferenced `undefined` and surfaced as the bare TypeError
     * `Cannot read properties of undefined (reading 'EntityFieldInfo')`, which says nothing
     * about which entity or which key name was wrong.
     */
    protected ResolvePrimaryKeyField(entity: BaseEntity, keyFieldName: string, keyColumnCount: number): EntityField {
        // next's indexed, case- and whitespace-insensitive lookup
        const direct: EntityField | null = entity.GetFieldByName(keyFieldName);
        if (direct) {
            return direct;
        }
        if (keyColumnCount === 1 && entity.PrimaryKeys.length === 1) {
            const single: EntityField | undefined = entity.FirstPrimaryKey; // first-pk-ok: guarded on BOTH lengths being 1 — a one-column key against a one-column PK, so the caller's single name can only mean this field
            // A primary key declared in metadata but absent from the field collection would make
            // this undefined; fall through to the named error rather than hand back nothing.
            if (single) {
                return single;
            }
        }
        const declared: string = entity.EntityInfo.PrimaryKeys.map(pk => pk.Name).join(', ') || '(none)';
        throw new Error(
            `Primary key field '${keyFieldName}' does not exist on entity '${entity.EntityInfo.Name}' ` +
            `(its primary key is: ${declared}). The record key was built with a field name this entity does not have.`
        );
    }

    public async Load(entity: BaseEntity, primaryKey: CompositeKey, _EntityRelationshipsToLoad: string[] = null, _user: UserInfo) : Promise<{}> {
        try {
            const pkInputs: Array<{ FieldName: string; Value: string }> = [];
            for (let i = 0; i < primaryKey.KeyValuePairs.length; i++) {
                const field: EntityFieldInfo = this.ResolvePrimaryKeyField(entity, primaryKey.KeyValuePairs[i].FieldName, primaryKey.KeyValuePairs.length).EntityFieldInfo;
                const val = primaryKey.GetValueByIndex(i);
                if (field.TSType === EntityFieldTSType.Number) {
                    if (isNaN(val)) {
                        throw new Error(`Primary Key value ${val} (${field.Name}) is not a valid number`);
                    }
                }
                pkInputs.push({ FieldName: field.Name, Value: String(val) });
            }

            const query = gql`query GetEntityRecord($EntityName: String!, $PrimaryKey: [KeyValuePairInputType!]!) {
                GetEntityRecord(EntityName: $EntityName, PrimaryKey: $PrimaryKey) {
                    EntityID
                    EntityName
                    Data
                }
            }`;

            const d = await this.ExecuteGQL(query, { EntityName: entity.EntityInfo.Name, PrimaryKey: pkInputs });
            if (d?.GetEntityRecord?.Data) {
                const parsed = JSON.parse(d.GetEntityRecord.Data) as Record<string, unknown>;
                return this.ApplyServerFieldAccess(entity.EntityInfo, this.ConvertBackToMJFields(parsed));
            }
            return null;
        }
        catch (e) {
            LogError(e);
            return null;
        }
    }

    /** Decode before publishing so malformed responses fail for the owner and all waiters.
     * Retain that decode only for this caller. Sparse tuples can cost more to transfer
     * than their decoded rows because each missing cell carries a long sentinel. */
    private prepareKernelView<T>(
        wire: RunViewWireResult, eligible: boolean, owned: WeakMap<DenseKernelView, RunViewResult<T>>
    ): RunViewResult<T> | DenseKernelView {
        const decoded = this.decodeRunViewResult<T>(wire);
        if (!eligible || !wire.Success || !GraphQLDataProvider.canSendTuples(wire.RowsJSON, wire.Columns, decoded.Results.length)) {
            return decoded;
        }
        const { Results, ...metadata } = decoded;
        const compact = { ...metadata, RowsJSON: wire.RowsJSON };
        owned.set(compact, decoded);
        return compact;
    }

    private prepareCheckedView<T>(
        decoded: RunViewWithCacheCheckResult<T>, wire: { RowsJSON?: string; Columns?: string[] },
        eligible: boolean, owned: WeakMap<DenseCheckedView<T>, RunViewWithCacheCheckResult<T>>
    ): RunViewWithCacheCheckResult<T> | DenseCheckedView<T> {
        if (!eligible || decoded.status !== 'stale' || !decoded.results ||
            !GraphQLDataProvider.canSendTuples(wire.RowsJSON, wire.Columns, decoded.results.length)) return decoded;
        const { results, ...metadata } = decoded;
        const compact = { ...metadata, Columns: wire.Columns, RowsJSON: wire.RowsJSON };
        owned.set(compact, decoded);
        return compact;
    }

    private expandCheckedView<T>({ RowsJSON, Columns, ...metadata }: DenseCheckedView<T>): RunViewWithCacheCheckResult<T> {
        const results = DeserializeColumnarRows<T>(Columns, RowsJSON, col => SharedFieldMapper.ReverseMapFieldName(col));
        return { ...metadata, results };
    }

    private static canSendTuples(
        rows: string | null | undefined, columns: string[] | null | undefined, count: number
    ): rows is string {
        return !!rows && !rows.includes(COLUMNAR_OMITTED_SENTINEL) &&
            !GraphQLDataProvider.mayExpandKernelText(rows, columns, count);
    }

    // Mixed-width or escaped text may cost more than the repeated field names we remove.
    private static mayExpandKernelText(rows: string, columns: string[] | null | undefined, count: number): boolean {
        // A field name in object JSON includes its two quotes and colon.
        const nameCost = columns?.reduce((cost, name) => cost + name.length + '"":'.length, 0) ?? 0;
        return rows.length > count * nameCost && /[\\\u0100-\uffff]/.test(rows);
    }

    /** Provider callers receive only decoded rows. Never retain both forms in a cache. */
    private decodeRunViewResult<T>({ RowsJSON, Results, ...metadata }: RunViewWireResult): RunViewResult<T> {
        const rows = RowsJSON != null
            ? DeserializeColumnarRows<T>(metadata.Columns, RowsJSON, col => SharedFieldMapper.ReverseMapFieldName(col))
            : this.decodeLegacyRunViewRows<T>(Results);
        return { ...metadata, Results: rows };
    }

    /** Older servers may return Results[].Data JSON strings or plain objects. */
    private decodeLegacyRunViewRows<T>(results: RunViewWireResult['Results']): T[] {
        if (!Array.isArray(results)) {
            return [];
        }
        return results.map((entry) => {
            if (entry && typeof entry === 'object' && typeof entry['Data'] === 'string') {
                const parsed: T = JSON.parse(entry['Data']);
                this.ConvertBackToMJFields(parsed);
                return parsed;
            }
            if (entry && typeof entry === 'object') {
                this.ConvertBackToMJFields(entry);
            }
            return entry as T;
        });
    }

    /**
     * This method will convert back any fields that start with _mj__ back to __mj_ so that the entity object can properly update itself with the data that was returned from the server
     * @param ret
     * @returns
     */
    protected ConvertBackToMJFields(ret: any): any {
        SharedFieldMapper.ReverseMapFields(ret);
        return ret; // clean object to pass back here
    }

    protected getRelatedEntityString(entityInfo: EntityInfo, EntityRelationshipsToLoad: string[]): string {
        let rel = '';
        for (let i = 0; i < entityInfo.RelatedEntities.length; i++) {
            if (EntityRelationshipsToLoad.indexOf(entityInfo.RelatedEntities[i].RelatedEntity) >= 0) {
                const r = entityInfo.RelatedEntities[i];
                const re = this.EntityByID(r.RelatedEntityID);
                let uniqueCodeName: string = '';
                if (r.Type.toLowerCase().trim() === 'many to many') {
                    uniqueCodeName = `${r.RelatedEntityCodeName}_${r.JoinEntityJoinField.replace(/\s/g, '')}`;
                }
                else {
                    uniqueCodeName = `${r.RelatedEntityCodeName}_${r.RelatedEntityJoinField.replace(/\s/g, '')}`;
                }
                rel += `
                ${uniqueCodeName} {
                    ${re.Fields.map(f => f.CodeName).join("\n                    ")}
                }
                `;
            }
        }
        return rel;
    }

    public async Delete(entity: BaseEntity, options: EntityDeleteOptions, user: UserInfo) : Promise<boolean> {
        // IS-A parent delete: the leaf's delete mutation already deleted the whole chain on the
        // server, so the parent has nothing left to send. Record the success and return, as
        // Save() does for IsParentEntitySave (MJ#4864).
        if (options?.IsParentEntityDelete) {
            const parentResult = new BaseEntityResult();
            parentResult.StartedAt = new Date();
            parentResult.EndedAt = new Date();
            parentResult.Type = 'delete';
            parentResult.Success = true;
            entity.RegisterResultHistoryEntry(parentResult);
            return true;
        }

        const result = new BaseEntityResult();
        try {
            entity.RegisterTransactionPreprocessing();

            result.StartedAt = new Date();
            result.Type = 'delete';
            result.OriginalValues = entity.Fields.map(f => { return {FieldName: f.CodeName, Value: f.Value} });
            entity.RegisterResultHistoryEntry(result); // push the new result as we have started a process

            const vars = {};
            const mutationInputTypes = [];
            let pkeyInnerParamString: string = '';
            let pkeyOuterParamString: string = '';
            let returnValues: string = '';
            for (let kv of entity.PrimaryKey.KeyValuePairs) {
                // Same resolution as the single-record Load above — one helper so the two cannot drift.
                const pk: EntityField = this.ResolvePrimaryKeyField(entity, kv.FieldName, entity.PrimaryKey.KeyValuePairs.length);
                vars[pk.CodeName] = pk.Value;
                mutationInputTypes.push({varName: pk.CodeName, inputType: pk.EntityFieldInfo.GraphQLType + '!'}); // only used when doing a transaction group, but it is easier to do in this main loop
                // GraphQL forbids '__'-prefixed arg/field names; sanitize a '__mj_'-prefixed PK to '_mj__' to match
                // the server (same rule as the single-record Load). The client VARIABLE name keeps the raw CodeName.
                // (Materialized entities are read-only virtual so no Delete resolver is generated — this is defense-in-depth.)
                const pkGraphQLName = pk.CodeName.startsWith('__mj_') ? pk.CodeName.replace('__mj_', '_mj__') : pk.CodeName;
                if (pkeyInnerParamString.length > 0)
                    pkeyInnerParamString += ', ';
                pkeyInnerParamString += `${pkGraphQLName}: $${pk.CodeName}`;

                if (pkeyOuterParamString.length > 0)
                    pkeyOuterParamString += ', ';
                pkeyOuterParamString += `$${pk.CodeName}: ${pk.EntityFieldInfo.GraphQLType}!`;

                if (returnValues.length > 0)
                    returnValues += '\n                    ';
                returnValues += `${pkGraphQLName}`;
            }

            mutationInputTypes.push({varName: "options___", inputType: 'DeleteOptionsInput!'}); // only used when doing a transaction group, but it is easier to do in this main loop

            // Build delete options ensuring all required fields are present.
            // IMPORTANT: Must be kept in sync with DeleteOptionsInput in @memberjunction/server
            // and EntityDeleteOptions in @memberjunction/core
            vars["options___"] = {
                SkipEntityAIActions: options?.SkipEntityAIActions ?? false,
                SkipEntityActions: options?.SkipEntityActions ?? false,
                ReplayOnly: options?.ReplayOnly ?? false,
                IsParentEntityDelete: options?.IsParentEntityDelete ?? false,
                SkipRecordChanges: options?.SkipRecordChanges ?? false
            };

            const graphQLTypeName = getGraphQLTypeNameBase(entity.EntityInfo);
            const queryName: string = 'Delete' + graphQLTypeName;
            const inner = gql`${queryName}(${pkeyInnerParamString}, options___: $options___) {
                ${returnValues}
            }
            `
            const query = gql`mutation ${queryName} (${pkeyOuterParamString}, $options___: DeleteOptionsInput!) {
                ${inner}
            }
            `

            if (entity.TransactionGroup) {
                // we have a transaction group, need to play nice and be part of it
                entity.RaiseReadyForTransaction();
                // we are part of a transaction group, so just add our query to the list
                // and when the transaction is committed, we will send all the queries at once
                entity.TransactionGroup.AddTransaction(new TransactionItem(entity, 'Delete', inner, vars, {mutationName: queryName,
                                                                                            mutationInputTypes: mutationInputTypes},
                                                                                        (results: any, success: boolean) => {
                    // we get here whenever the transaction group does gets around to committing
                    // our query.
                    result.EndedAt = new Date(); // done processing
                    if (success && results) {
                        // success indicated by the entity.PrimaryKey.Value matching the return value of the mutation
                        let success: boolean = true;
                        for (const pk of entity.PrimaryKey.KeyValuePairs) {
                            // check each primary key value to see if it matches the return value of the mutation
                            if (pk.Value !== results[pk.FieldName]) {
                                success = false;
                            }
                        }
                        if (success) {
                            result.Success = true;
                        }
                        else {
                            // the transaction failed, nothing to update, but we need to call Reject so the
                            // promise resolves with a rejection so our outer caller knows
                            result.Success = false;
                            result.Message = 'Transaction failed to commit'
                        }
                    }
                    else {
                        // the transaction failed, nothing to update, but we need to call Reject so the
                        // promise resolves with a rejection so our outer caller knows
                        result.Success = false;
                        result.Message = 'Transaction failed to commit'
                    }
                }));
                return true;
            }
            else {
                // no transaction just go for it (scoped like Save: the delete writes this entity)
                const d = await this.ExecuteGQL(query, vars, true, { AffectedEntityNames: [entity.EntityInfo.Name] })
                if (d && d[queryName]) {
                    const data = d[queryName];
                    for (let key of entity.PrimaryKey.KeyValuePairs) {
                        // we want to now compare key.Value against data[key.FieldName]
                        let returnedVal = data[key.FieldName];
                        let originalVal = key.Value;
                        // we want to ignore types so we should convert numbers to strings for the comparison
                        if (typeof originalVal === 'number')
                            originalVal = originalVal.toString();
                        if (typeof returnedVal === 'number')
                            returnedVal = returnedVal.toString();
                        // now compare the two values; a UUID key compares case-insensitively (the server echoes its own casing)
                        const isUUIDKey = entity.EntityInfo.Fields.find((f) => f.Name === key.FieldName)?.IsUniqueIdentifier === true;
                        const keysMatch = isUUIDKey ? UUIDsEqual(originalVal, returnedVal) : originalVal === returnedVal;
                        if (!keysMatch) {
                            throw new Error (`Primary key value mismatch in server Delete response. Field: ${key.FieldName}, Original: ${originalVal}, Returned: ${returnedVal}`);
                        }
                    }
                    result.Success = true;
                    result.EndedAt = new Date(); // done processing
                    return true; // all of the return values match the primary key values, so we are good and delete worked
                }
                else
                    throw new Error(`Delete failed for ${entity.EntityInfo.Name}: ${entity.PrimaryKey.ToString()} `);
            }
        }
        catch (e) {
            result.EndedAt = new Date(); // done processing
            result.Success = false;
            result.Message = e.response?.errors?.length > 0 ? e.response.errors[0].message : e.message;
            // Same rehydration as Save(): a delete refused with field-named reasons keeps them.
            const extensions = e.response?.errors?.[0]?.extensions;
            result.Errors = DeserializeValidationErrors(extensions?.validationErrors);
            result.MessageIncludesErrors = result.Errors.length > 0 && extensions?.messageIncludesValidationErrors === true;
            result.ConstraintViolation = ReadConstraintViolation(extensions?.constraintViolation);
            LogError(e);

            return false;
        }
    }
    /**************************************************************************/
    // END ---- IEntityDataProvider
    /**************************************************************************/


    /**************************************************************************/
    // START ---- IMetadataProvider
    /**************************************************************************/
    /**
     * Returns a dataset by name
     * @param datasetName 
     * @param itemFilters 
     * @returns 
     */
    protected override supportsNativeDatasetItemDelta(): boolean {
        return true;
    }

    private _datasetColumnsUnsupportedUntil = 0;
    /** Until when this endpoint is known to reject `BypassCache` on dataset reads (an older server). */
    private _datasetBypassUnsupportedUntil = 0;

    /** Only request the new argument for the system catalog. Old workers reject
     * the query before execution. Follow the schema retry interval used by view checks. */
    private async readDataset(
        operation: 'GetDatasetByName' | 'GetDatasetItemsByCode',
        query: (format: string) => string,
        variables: { DatasetName: string; ItemFilters?: DatasetItemFilterType[]; ItemCodes?: string[] },
        bypassCache: boolean = false
    ): Promise<DatasetResultType> {
        const scope = variables.DatasetName === ProviderBase._mjMetadataDatasetName ? this.datasetReadScope() : undefined;
        let compact = scope != null && Date.now() >= this._datasetColumnsUnsupportedUntil;
        // Only the system catalog's retry asks the server to skip its memoized copy and caches.
        let bypass = bypassCache && scope != null && Date.now() >= this._datasetBypassUnsupportedUntil;
        const extraArgs = (): string => (compact ? ', WireFormat: "columnar"' : '') + (bypass ? ', BypassCache: true' : '');
        // A schema rejection can arrive after a caller edits its filters.
        if (scope) this.checkDatasetStatusScope(scope);
        const request = scope ? {
            ...variables,
            ...(variables.ItemCodes ? { ItemCodes: [...variables.ItemCodes] } : {}),
            ItemFilters: variables.ItemFilters?.map(filter => filter == null ? filter : { ...filter }),
        } : variables;
        const options: ExecuteGQLOptions = scope ? { CheckRetryScope: () => this.checkDatasetStatusScope(scope) } : undefined;
        const fetch = async (format: string): Promise<Omit<DatasetResultType, 'Results' | 'LatestUpdateDate'> &
            { Results: string; LatestUpdateDate: string }> => (await this.ExecuteGQL(query(format), request, true, options))?.[operation];
        const result = await fetch(extraArgs()).catch(error => {
            if (scope) this.checkDatasetStatusScope(scope);
            const rejects = (argument: string): boolean => GraphQLDataProvider.isSchemaRejection(error, [{
                Code: 'GRAPHQL_VALIDATION_FAILED',
                Message: 'Unknown argument "' + argument + '" on field "Query.' + operation + '"',
            }]);
            const formatRejected = compact && rejects('WireFormat');
            const bypassRejected = bypass && rejects('BypassCache');
            if (!formatRejected && !bypassRejected) throw error;
            if (formatRejected) {
                compact = false;
                this._datasetColumnsUnsupportedUntil = Date.now() + GraphQLDataProvider.DEFINITION_HASH_RETRY_MS;
            }
            if (bypassRejected) {
                bypass = false;
                this._datasetBypassUnsupportedUntil = Date.now() + GraphQLDataProvider.DEFINITION_HASH_RETRY_MS;
            }
            // Turn a failure during a tenant switch into cancellation as well.
            // Otherwise the cache wrapper can start a full read in the new context.
            return fetch(extraArgs()).catch(retryError => {
                if (scope) this.checkDatasetStatusScope(scope);
                throw retryError;
            });
        });
        if (scope) this.checkDatasetStatusScope(scope);
        if (!result?.Success) {
            return {
                DatasetID: result?.DatasetID ?? '', DatasetName: variables.DatasetName, Success: false,
                Status: result?.Status || 'Unknown', LatestUpdateDate: null, Results: null,
            };
        }
        return {
            DatasetID: result.DatasetID, DatasetName: result.DatasetName, Success: true, Status: result.Status,
            LatestUpdateDate: new Date(result.LatestUpdateDate),
            Results: compact ? DecodeDatasetItems(result.Results) : JSON.parse(result.Results),
        };
    }

    public override async GetDatasetItemsByCode(
        datasetName: string,
        itemCodes: string[],
        itemFilters?: DatasetItemFilterType[],
    ): Promise<DatasetResultType> {
        const query = (format: string) => gql`query GetDatasetItemsByCode($DatasetName: String!, $ItemCodes: [String!]!, $ItemFilters: [DatasetItemFilterTypeGQL!]) {
            GetDatasetItemsByCode(DatasetName: $DatasetName, ItemCodes: $ItemCodes, ItemFilters: $ItemFilters${format}) {
                DatasetID
                DatasetName
                Success
                Status
                LatestUpdateDate
                Results
            }
        }`;
        return this.readDataset('GetDatasetItemsByCode', query, {
            DatasetName: datasetName, ItemCodes: itemCodes, ItemFilters: itemFilters,
        });
    }

    /**
     * @param forceRefresh - for `MJ_Metadata`, asks the server to skip its memoized copy and caches
     *        (`BypassCache`): `ProviderBase` sets it when it retries after receiving rows older than a
     *        live status, which another server behind the same endpoint may have answered.
     */
    public async GetDatasetByName(
        datasetName: string,
        itemFilters?: DatasetItemFilterType[],
        _contextUser?: UserInfo,
        _providerToUse?: IMetadataProvider,
        forceRefresh?: boolean,
    ): Promise<DatasetResultType> {
        const query = (format: string) => gql`query GetDatasetByName($DatasetName: String!, $ItemFilters: [DatasetItemFilterTypeGQL!]) {
            GetDatasetByName(DatasetName: $DatasetName, ItemFilters: $ItemFilters${format}) {
                DatasetID
                DatasetName
                Success
                Status
                LatestUpdateDate
                Results
            }
        }`
        return this.readDataset('GetDatasetByName', query, { DatasetName: datasetName, ItemFilters: itemFilters }, forceRefresh === true);
    }

    // ── Dataset Status Coalescing ──────────────────────────────────────
    // A provider owns its own timer and callers, even when another instance uses the same endpoint.
    private _datasetStatusScope: DatasetStatusScope | null = null;
    private static _datasetStatusCoalesceMs = 10;

    private datasetReadScope(): DatasetStatusScope {
        const userId = NormalizeUUID(this.CurrentUser?.ID ?? '');
        if (this._datasetStatusScope && this._datasetStatusScope.userId !== userId) {
            this.cancelDatasetStatusChecks();
        }
        return this._datasetStatusScope ??= { userId, queue: new Map(), pending: new Set() };
    }

    public async GetDatasetStatusByName(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<DatasetStatusResultType> {
        const scope = this.datasetReadScope();
        // preValidateAndRefresh checks MJ_Metadata alone before engines start. Don't delay it.
        const batch = GraphQLDataProvider._datasetStatusCoalesceMs > 0 && !itemFilters &&
            !(datasetName === ProviderBase._mjMetadataDatasetName && scope.queue.size === 0);

        return new Promise<DatasetStatusResultType>((resolve, reject) => {
            const existing = batch && scope.queue.get(datasetName);
            if (existing) {
                existing.callers.push({ resolve, reject });
                return;
            }
            const check = this.createDatasetStatusCheck(scope, datasetName, { resolve, reject });
            if (!batch) {
                void this.executeDatasetStatusByName(scope, datasetName, itemFilters).then(check.resolve, check.reject);
                return;
            }
            scope.queue.set(datasetName, check);
            scope.timer ??= setTimeout(() => this.flushDatasetStatusQueue(scope), GraphQLDataProvider._datasetStatusCoalesceMs);
        });
    }

    private createDatasetStatusCheck(scope: DatasetStatusScope, datasetName: string, first: CoalescedCaller<DatasetStatusResultType>): DatasetStatusCheck {
        const check: DatasetStatusCheck = {
            datasetName,
            callers: [first],
            resolve: result => {
                if (!scope.pending.has(check)) return;
                try {
                    this.checkDatasetStatusScope(scope);
                    // Each caller owns its dates, array and nested entries. No copy for a single caller.
                    check.callers.forEach((caller, i) => caller.resolve(i === 0 ? result : structuredClone(result)));
                    scope.pending.delete(check);
                } catch (error) {
                    check.reject(error);
                }
            },
            reject: error => {
                if (scope.pending.delete(check)) {
                    check.callers.forEach(caller => caller.reject(error));
                    check.callers.length = 0;
                }
            },
        };
        scope.pending.add(check);
        return check;
    }

    private checkDatasetStatusScope(scope: DatasetStatusScope): void {
        // The config is mutable. Also catch an in-place credential change before Connect rebuilds the client.
        if (scope !== this._datasetStatusScope || scope.userId !== NormalizeUUID(this.CurrentUser?.ID ?? '') ||
            (this._client && this._configData && this.isBuiltWithOtherCredentials(this._client, this._configData))) {
            throw new DatasetContextChangedError();
        }
    }

    private beforeDatasetHeaderChange(key: string): void {
        const scope = this._datasetStatusScope;
        if (!scope) return;
        // Only this observability header is known to leave the data scope intact.
        // Arbitrary headers can select another tenant, so keep cancelling those.
        if (key.toLowerCase() !== 'x-mj-diagnostic-session') {
            this.cancelDatasetStatusChecks();
            return;
        }
        // Drain the old window before mutating the client. Already-dispatched
        // callers remain in pending so logout or a credential change can cancel them.
        if (scope.queue.size) {
            clearTimeout(scope.timer);
            void this.flushDatasetStatusQueue(scope);
        }
    }

    private cancelDatasetStatusChecks(): void {
        const scope = this._datasetStatusScope;
        if (!scope) return;
        this._datasetStatusScope = null;
        clearTimeout(scope.timer);
        scope.queue.clear();
        // Include requests already on the wire. A late reply or fallback cannot settle new callers.
        const error = new DatasetContextChangedError();
        for (const check of scope.pending) check.reject(error);
    }

    private async flushDatasetStatusQueue(scope: DatasetStatusScope): Promise<void> {
        scope.timer = undefined;
        const queue = Array.from(scope.queue.values());
        scope.queue.clear(); // A later window always rechecks freshness, even during an outstanding request.
        // The fallback rechecks scope before sending a single request per unique name.
        await SettleCoalescedBatch(
            queue,
            entries => this.fetchDatasetStatusBatch(scope, entries.map(e => e.datasetName)),
            entry => this.executeDatasetStatusByName(scope, entry.datasetName),
            'GraphQLDataProvider.flushDatasetStatusQueue'
        );
    }

    /**
     * Fetches the status of every named dataset in one GetMultipleDatasetStatusByName query and
     * returns them in the order asked. Throws when the query fails as a whole.
     */
    private async fetchDatasetStatusBatch(scope: DatasetStatusScope, names: string[]): Promise<DatasetStatusResultType[]> {
        this.checkDatasetStatusScope(scope);
        LogStatusEx({
            message: `⚡ [Coalesce] Batching ${names.length} dataset status checks into 1 request: [${names.join(', ')}]`,
            verboseOnly: true
        });

        const batchQuery = gql`query GetMultipleDatasetStatusByName($DatasetNames: [String!]!) {
            GetMultipleDatasetStatusByName(DatasetNames: $DatasetNames) {
                DatasetID
                DatasetName
                Success
                Status
                LatestUpdateDate
                EntityUpdateDates
            }
        }`;
        const data = await this.ExecuteGQL(batchQuery, { DatasetNames: names }, true, { CheckRetryScope: () => this.checkDatasetStatusScope(scope) });
        const results: DatasetStatusResultType[] = (data?.GetMultipleDatasetStatusByName || []).map((r: Record<string, unknown>) => ({
            DatasetID: r.DatasetID as string,
            DatasetName: r.DatasetName as string,
            Success: r.Success as boolean,
            Status: r.Status as string,
            LatestUpdateDate: r.LatestUpdateDate ? new Date(r.LatestUpdateDate as string) : null,
            EntityUpdateDates: r.EntityUpdateDates ? JSON.parse(r.EntityUpdateDates as string) : null,
        }));

        // Preserve exact, first-match semantics, independent of response order.
        const byName = new Map<string, DatasetStatusResultType>();
        for (const row of results) {
            if (!byName.has(row.DatasetName)) byName.set(row.DatasetName, row);
        }
        return names.map(name => byName.get(name) ?? {
            DatasetID: "",
            DatasetName: name,
            Success: false,
            Status: 'Not found in batch response',
            LatestUpdateDate: null,
            EntityUpdateDates: null
        });
    }

    private async executeDatasetStatusByName(scope: DatasetStatusScope, datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<DatasetStatusResultType> {
        this.checkDatasetStatusScope(scope);
        const query = gql`query GetDatasetStatusByName($DatasetName: String!, $ItemFilters: [DatasetItemFilterTypeGQL!]) {
            GetDatasetStatusByName(DatasetName: $DatasetName, ItemFilters: $ItemFilters) {
                DatasetID
                DatasetName
                Success
                Status
                LatestUpdateDate
                EntityUpdateDates
            }
        }`;
        const data = await this.ExecuteGQL(query, { DatasetName: datasetName, ItemFilters: itemFilters }, true, {
            CheckRetryScope: () => this.checkDatasetStatusScope(scope),
        });
        if (data && data.GetDatasetStatusByName && data.GetDatasetStatusByName.Success) {
            return {
                DatasetID: data.GetDatasetStatusByName.DatasetID,
                DatasetName: data.GetDatasetStatusByName.DatasetName,
                Success: data.GetDatasetStatusByName.Success,
                Status: data.GetDatasetStatusByName.Status,
                LatestUpdateDate: new Date(data.GetDatasetStatusByName.LatestUpdateDate),
                EntityUpdateDates: JSON.parse(data.GetDatasetStatusByName.EntityUpdateDates)
            };
        }
        else {
            return {
                DatasetID: data?.GetDatasetStatusByName?.DatasetID ?? "",
                DatasetName: datasetName,
                Success: false,
                Status: data?.GetDatasetStatusByName?.Status || 'Unknown',
                LatestUpdateDate: null,
                EntityUpdateDates: null
            };
        }
    }

    public async CreateTransactionGroup(): Promise<TransactionGroupBase> {
        return new GraphQLTransactionGroup(this);
    }

    public async GetRecordFavoriteStatus(userId: string, entityName: string, primaryKey: CompositeKey): Promise<boolean> {
        const valResult = primaryKey.Validate();
        if (!valResult.IsValid)
            return false;

        const e = this.EntityByName(entityName)
        if (!e)
            throw new Error(`Entity ${entityName} not found in metadata`);

        const query = gql`query GetRecordFavoriteStatus($params: UserFavoriteSearchParams!) {
            GetRecordFavoriteStatus(params: $params) {
                Success
                IsFavorite
            }
        }`

        const data = await this.ExecuteGQL(query,  {params: {
                                                                            UserID: userId,
                                                                            EntityID: e.ID,
                                                                            CompositeKey: {KeyValuePairs: this.ensureKeyValuePairValueIsString(primaryKey.KeyValuePairs)}
                                                                            }
                                                                  }
                                                         );
        if (data && data.GetRecordFavoriteStatus && data.GetRecordFavoriteStatus.Success)
            return data.GetRecordFavoriteStatus.IsFavorite;
    }

    public async SetRecordFavoriteStatus(userId: string, entityName: string, primaryKey: CompositeKey, isFavorite: boolean, contextUser: UserInfo): Promise<void> {
        const e = this.EntityByName(entityName)
        if (!e){
            throw new Error(`Entity ${entityName} not found in metadata`);
        }

        const query = gql`mutation SetRecordFavoriteStatus($params: UserFavoriteSetParams!) {
            SetRecordFavoriteStatus(params: $params){
                Success
            }
        }`

        const data = await this.ExecuteGQL(query,  { params: {
                                                                                UserID: userId,
                                                                                EntityID: e.ID,
                                                                                CompositeKey: {KeyValuePairs: this.ensureKeyValuePairValueIsString(primaryKey.KeyValuePairs)},
                                                                                IsFavorite: isFavorite}
                                                                 }
                                                         );
        if (data && data.SetRecordFavoriteStatus !== null)
            return data.SetRecordFavoriteStatus.Success;
    }

    /**
     * Record names this connection has seen, for synchronous display code. Safe to keep here
     * because every request on a connection is answered as the same user. Reach it through
     * {@link recordNames}, which subscribes the listener that keeps it coherent.
     */
    private readonly _recordNames = new EntityRecordNameCache();
    /** The one MJGlobal listener that marks names stale on save, delete and remote-invalidate. */
    private _recordNameListener: Subscription | null = null;
    private readonly _recordNameCoalesceQueue: QueuedEntityRecordNameRequest[] = [];
    private _recordNameCoalesceMicrotaskScheduled = false;

    /** The record-name cache, with its invalidation listener subscribed on first use. */
    private get recordNames(): EntityRecordNameCache {
        this.ensureRecordNameListener();
        return this._recordNames;
    }

    /**
     * The cached name for a record. With `loadIfNeeded`, a missing or stale name is looked up
     * (see {@link GetEntityRecordName}); without it, a stale name is returned as it is.
     */
    public override async GetCachedRecordName(entityName: string, compositeKey: CompositeKey, loadIfNeeded?: boolean): Promise<string | undefined> {
        const entry = this.peekRecordName(entityName, compositeKey);
        if (loadIfNeeded && (!entry || entry.Stale)) {
            return this.GetEntityRecordName(entityName, compositeKey);
        }
        return entry?.Name;
    }

    /** Whether a name, current or stale, is cached for a record. */
    public override HasCachedRecordName(entityName: string, compositeKey: CompositeKey): boolean {
        return this.peekRecordName(entityName, compositeKey) !== undefined;
    }

    /** The cached name for a record, current or stale, for synchronous display; never fetches. */
    public override GetCachedRecordNameOnlyIfCached(entityName: string, compositeKey: CompositeKey): string | undefined {
        return this.peekRecordName(entityName, compositeKey)?.Name;
    }

    public override SetCachedRecordName(entityName: string, compositeKey: CompositeKey, recordName: string): void {
        if (GraphQLDataProvider.CacheEntityRecordNames) {
            this.recordNames.Set(entityName, compositeKey, recordName);
        }
    }

    private peekRecordName(entityName: string, compositeKey: CompositeKey): EntityRecordNameCacheEntry | undefined {
        return GraphQLDataProvider.CacheEntityRecordNames ? this.recordNames.Peek(entityName, compositeKey) : undefined;
    }

    /**
     * A record's name: from the cache when a current one is held, otherwise from the lookup
     * already on the wire for it, otherwise from a new lookup (coalesced with other lookups made
     * in the same turn). A stale name whose lookup fails is returned; a denied entity rejects, as
     * does a failed lookup with no stale name to fall back on.
     */
    public override async GetEntityRecordName(entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo, forceRefresh: boolean = false): Promise<string> {
        if (!entityName || !compositeKey || !compositeKey.KeyValuePairs || compositeKey.KeyValuePairs.length === 0) {
            return this.InternalGetEntityRecordName(entityName, compositeKey);
        }
        const fetch = () => this.fetchRecordNameOutcome(entityName, compositeKey);
        const result = GraphQLDataProvider.CacheEntityRecordNames
            ? await this.recordNames.GetOrFetch(entityName, compositeKey, forceRefresh, fetch)
            : EntityRecordNameCache.ResolveSingleOutcome({ EntityName: entityName, CompositeKey: compositeKey }, await fetch(), undefined);
        return result.Success ? result.RecordName : undefined;
    }

    /** Looks one record's name up, through the coalescer when it is on, and reports how that went. */
    private async fetchRecordNameOutcome(entityName: string, compositeKey: CompositeKey): Promise<EntityRecordNameFetchOutcome> {
        try {
            const result = GraphQLDataProvider.CoalesceEntityRecordNames
                ? await this.enqueueRecordNameLookup(entityName, compositeKey)
                : await this.querySingleRecordName(entityName, compositeKey);
            return { Kind: 'Answered', Result: result };
        } catch (err) {
            return GraphQLDataProvider.recordNameFailureOutcome(err);
        }
    }

    /** A thrown record-name request as an outcome: `Denied` for an entity read refusal, otherwise `Failed`. */
    private static recordNameFailureOutcome(err: unknown): EntityRecordNameFetchOutcome {
        const error = err instanceof Error ? err : new Error(String(err));
        return GraphQLDataProvider.isRecordNameDenial(error) ? { Kind: 'Denied', Error: error } : { Kind: 'Failed', Error: error };
    }

    /** True when the server refused the entity to this user, read from `extensions.code`, never from the message. */
    private static isRecordNameDenial(error: Error): boolean {
        return error instanceof SafeGraphQLError && error.Code === GraphQLDataProvider.RECORD_NAME_FORBIDDEN_CODE;
    }

    /** Queues one lookup for the next coalesced batch; settles with that lookup's own answer or error. */
    private enqueueRecordNameLookup(entityName: string, compositeKey: CompositeKey): Promise<EntityRecordNameResult> {
        return new Promise<EntityRecordNameResult>((resolve, reject) => {
            this._recordNameCoalesceQueue.push({ entityName, compositeKey, resolve, reject });
            if (!this._recordNameCoalesceMicrotaskScheduled) {
                this._recordNameCoalesceMicrotaskScheduled = true;
                this.scheduleRecordNameMicrotaskCoalesceDrain(this._recordNameCoalesceQueue.length, 1);
            }
        });
    }

    private scheduleRecordNameMicrotaskCoalesceDrain(seenLength: number, hop: number): void {
        queueMicrotask(() => {
            const currentLength = this._recordNameCoalesceQueue.length;
            if (currentLength === 0) {
                this._recordNameCoalesceMicrotaskScheduled = false;
                return;
            }
            if (hop < 5 || (currentLength > seenLength && hop < 16)) {
                this.scheduleRecordNameMicrotaskCoalesceDrain(currentLength, hop + 1);
                return;
            }
            this._recordNameCoalesceMicrotaskScheduled = false;
            void this.flushRecordNameCoalesceQueue();
        });
    }

    private async flushRecordNameCoalesceQueue(): Promise<void> {
        const queue = this._recordNameCoalesceQueue.splice(0);
        // Answers a merged batch did return, kept for the per-lookup re-run below when the batch
        // failed only because the server skipped some lookups: those answers cost no second request.
        const answeredByBatch = new Map<string, EntityRecordNameResult>();
        // The callers do not know about each other, so a batch that fails as a whole (the server
        // throws for the entire GetEntityRecordNames query when one entity is denied) is re-run per
        // lookup: one bad lookup never fails another (#6278).
        await SettleCoalescedBatch(
            this.groupRecordNameRequests(queue),
            items => this.queryRecordNameBatch(items, answeredByBatch),
            item => this.answerRecordNameAlone(item, answeredByBatch),
            'GraphQLDataProvider.flushRecordNameCoalesceQueue'
        );
    }

    private async answerRecordNameAlone(item: UniqueRecordNameBatchItem, answeredByBatch: Map<string, EntityRecordNameResult>): Promise<EntityRecordNameResult> {
        return answeredByBatch.get(item.key) ?? this.querySingleRecordName(item.entityName, item.compositeKey);
    }

    /**
     * Folds queued record-name requests into one lookup per (entity, key), each settling every
     * caller that asked for it. With the cache on, the cache's in-flight map already shares one
     * lookup per record; this still dedupes when the cache is off.
     */
    private groupRecordNameRequests(queue: QueuedEntityRecordNameRequest[]): UniqueRecordNameBatchItem[] {
        const uniqueMap = new Map<string, UniqueRecordNameBatchItem>();
        for (const item of queue) {
            const key = EntityRecordNameCache.KeyOf(item.entityName, item.compositeKey);
            const existing = uniqueMap.get(key);
            if (existing) {
                existing.callers.push(item);
                continue;
            }
            const callers: QueuedEntityRecordNameRequest[] = [item];
            uniqueMap.set(key, {
                key,
                entityName: item.entityName,
                compositeKey: item.compositeKey,
                callers,
                resolve: (result: EntityRecordNameResult) => callers.forEach(caller => caller.resolve(result)),
                reject: (err: unknown) => {
                    const error = err instanceof Error ? err : new Error(String(err));
                    callers.forEach(caller => caller.reject(error));
                },
            });
        }
        return Array.from(uniqueMap.values());
    }

    /**
     * Asks for every lookup's record name in one GetEntityRecordNames query and returns the
     * answers in lookup order, recording each answer in `answered`. Throws when the query fails
     * as a whole or leaves a lookup unanswered.
     */
    private async queryRecordNameBatch(
        uniqueItems: readonly UniqueRecordNameBatchItem[],
        answered: Map<string, EntityRecordNameResult>
    ): Promise<EntityRecordNameResult[]> {
        const inputs: EntityRecordNameInput[] = uniqueItems.map((u) => ({ EntityName: u.entityName, CompositeKey: u.compositeKey }));
        const results = await this.InternalGetEntityRecordNames(inputs);
        const matched = inputs.map((input, i) => GraphQLDataProvider.matchRecordNameResult(input, results, i));
        matched.forEach((result, i) => {
            if (result) {
                answered.set(uniqueItems[i].key, result);
            }
        });
        const answeredCount = matched.filter(r => r !== undefined).length;
        if (answeredCount !== uniqueItems.length) {
            throw new Error(`GetEntityRecordNames answered ${answeredCount} of ${uniqueItems.length} lookups`);
        }
        return matched;
    }

    /** The server's answer for `input`: the one at its own position, else the first that matches it. */
    private static matchRecordNameResult(
        input: EntityRecordNameInput,
        results: EntityRecordNameResult[] | null | undefined,
        index: number
    ): EntityRecordNameResult | undefined {
        const matches = (r: EntityRecordNameResult | null | undefined): boolean =>
            !!r && r.EntityName?.toLowerCase() === input.EntityName.toLowerCase() &&
            !!r.CompositeKey && input.CompositeKey.Equals(r.CompositeKey);
        const atIndex = results?.[index];
        return matches(atIndex) ? atIndex : results?.find(matches);
    }

    /**
     * Record names for a batch, in input order, served from the cache where a current name is
     * held. Never rejects: a lookup that failed answers `Status: 'Error'` (or its stale name), and
     * an entity the server denies answers `Success: false` with the denial as its status, without
     * failing the other entities in the batch.
     */
    public override async GetEntityRecordNames(info: EntityRecordNameInput[], contextUser?: UserInfo, forceRefresh: boolean = false): Promise<EntityRecordNameResult[]> {
        if (!info || info.length === 0) {
            return [];
        }
        if (!GraphQLDataProvider.CacheEntityRecordNames) {
            const outcomes = await this.fetchRecordNameOutcomes(info);
            return info.map((item, i) => EntityRecordNameCache.ResolveBatchOutcome(item, outcomes[i], undefined));
        }
        return this.recordNames.GetOrFetchMany(info, forceRefresh, (inputs) => this.fetchRecordNameOutcomes(inputs));
    }

    /**
     * Looks a batch up in one query and reports each lookup's outcome. The server refuses the
     * whole query when any one entity is denied, so a denial of a batch spanning several
     * entities is split by entity and each group asked again: only the groups that are themselves
     * denied report `Denied`, and the others answer normally.
     */
    private async fetchRecordNameOutcomes(inputs: EntityRecordNameInput[]): Promise<EntityRecordNameFetchOutcome[]> {
        try {
            const results = await this.InternalGetEntityRecordNames(inputs);
            return inputs.map((input, i): EntityRecordNameFetchOutcome => {
                const result = GraphQLDataProvider.matchRecordNameResult(input, results, i);
                return result
                    ? { Kind: 'Answered', Result: result }
                    : { Kind: 'Failed', Error: new Error(`GetEntityRecordNames returned no answer for a ${input.EntityName} record`) };
            });
        } catch (err) {
            const failure = GraphQLDataProvider.recordNameFailureOutcome(err);
            const groups = GraphQLDataProvider.groupRecordNameInputsByEntity(inputs);
            return failure.Kind === 'Denied' && groups.length > 1
                ? this.fetchRecordNameOutcomesPerEntity(inputs, groups)
                : inputs.map(() => failure);
        }
    }

    /** Asks each entity's lookups as their own batch, in parallel, and puts the outcomes back in input order. */
    private async fetchRecordNameOutcomesPerEntity(inputs: EntityRecordNameInput[], groups: number[][]): Promise<EntityRecordNameFetchOutcome[]> {
        const outcomes: EntityRecordNameFetchOutcome[] = new Array(inputs.length);
        await Promise.all(groups.map(async (indexes) => {
            const groupOutcomes = await this.fetchRecordNameOutcomes(indexes.map(i => inputs[i]));
            indexes.forEach((inputIndex, j) => {
                outcomes[inputIndex] = groupOutcomes[j];
            });
        }));
        return outcomes;
    }

    /** Input positions grouped by entity (names compared case-insensitively), in first-seen order. */
    private static groupRecordNameInputsByEntity(inputs: EntityRecordNameInput[]): number[][] {
        const groups = new Map<string, number[]>();
        inputs.forEach((input, i) => {
            const entityKey = (input.EntityName ?? '').trim().toLowerCase();
            const group = groups.get(entityKey) ?? [];
            group.push(i);
            groups.set(entityKey, group);
        });
        return Array.from(groups.values());
    }

    /** Subscribes the record-name listener once; {@link DisposeWebSocketResources} releases it. */
    private ensureRecordNameListener(): void {
        if (this._recordNameListener) {
            return;
        }
        this._recordNameListener = MJGlobal.Instance.GetEventListener(false).subscribe((event: MJEvent) => this.onRecordNameSourceChanged(event));
    }

    private releaseRecordNameListener(): void {
        this._recordNameListener?.unsubscribe();
        this._recordNameListener = null;
    }

    /**
     * Marks stale the names of an entity that was saved, deleted or remotely invalidated, and the
     * names of every entity whose record-name template reads it (directly or through other
     * templates, including a virtual-column provenance edge).
     */
    private onRecordNameSourceChanged(event: MJEvent): void {
        if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
            return;
        }
        const changed = this.recordNameSourceOf(event.args as BaseEntityEvent);
        if (changed) {
            const dependents = changed.Info?.RecordNameTemplateDependents ?? [];
            this._recordNames.InvalidateEntities([changed.Name, ...dependents.map(d => d.Name)]);
        }
    }

    /**
     * The entity a save, delete or remote-invalidate event changed, or null for any other event
     * and for an event raised for a different provider (another server's records).
     */
    private recordNameSourceOf(event: BaseEntityEvent | null | undefined): RecordNameSourceChange | null {
        if (!event) {
            return null;
        }
        if (event.type === 'remote-invalidate') {
            if (!event.entityName || (event.provider && event.provider !== this)) {
                return null;
            }
            return { Name: event.entityName, Info: this.EntityByName(event.entityName) };
        }
        const info = event.baseEntity?.EntityInfo;
        if ((event.type !== 'save' && event.type !== 'delete') || !info) {
            return null;
        }
        const source = event.provider ?? event.baseEntity.ProviderToUse;
        return source && source !== this ? null : { Name: info.Name, Info: info };
    }

    /**
     * Marks every cached record name stale and detaches every lookup on the wire: invalidation
     * events may have been missed (a full refresh from the server, or a socket reconnect).
     */
    private markAllRecordNamesStale(): void {
        this._recordNames.InvalidateAll();
    }

    protected async InternalGetEntityRecordName(entityName: string, primaryKey: CompositeKey): Promise<string> {
        if (!entityName || !primaryKey || primaryKey.KeyValuePairs?.length === 0){
            return null;
        }
        const result = await this.querySingleRecordName(entityName, primaryKey);
        if (EntityRecordNameResult.IsLookupFailure(result)) {
            throw EntityRecordNameResult.LookupFailureError(entityName);
        }
        return result.Success ? result.RecordName : undefined;
    }

    /**
     * Asks the server for one record's name with the single-record query. A response that carries
     * no answer is reported as a failed lookup ({@link EntityRecordNameResult.ErrorStatus}).
     */
    private async querySingleRecordName(entityName: string, primaryKey: CompositeKey): Promise<EntityRecordNameResult> {
        const query = gql`query GetEntityRecordNameQuery ($EntityName: String!, $CompositeKey: CompositeKeyInputType!) {
            GetEntityRecordName(EntityName: $EntityName, CompositeKey: $CompositeKey) {
                Success
                Status
                RecordName
            }
        }`

        const data = await this.ExecuteGQL(query, {
                                                                    EntityName: entityName,
                                                                    CompositeKey: {KeyValuePairs: this.ensureKeyValuePairValueIsString(primaryKey.KeyValuePairs)}
                                                                });
        const answer = data?.GetEntityRecordName;
        if (!answer) {
            return { EntityName: entityName, CompositeKey: primaryKey, Success: false, Status: EntityRecordNameResult.ErrorStatus };
        }
        return { EntityName: entityName, CompositeKey: primaryKey, Success: answer.Success === true, Status: answer.Status, RecordName: answer.RecordName };
    }

    protected async InternalGetEntityRecordNames(info: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> {
        if (!info)
            return null;

        const query = gql`query GetEntityRecordNamesQuery ($info: [EntityRecordNameInput!]!) {
            GetEntityRecordNames(info: $info) {
                Success
                Status
                CompositeKey {
                    KeyValuePairs {
                        FieldName
                        Value
                    }
                }
                EntityName
                RecordName
            }
        }`

        const data = await this.ExecuteGQL(query,  {info: info.map(i => {
            return {
                     EntityName: i.EntityName,
                     CompositeKey: {KeyValuePairs: this.ensureKeyValuePairValueIsString(i.CompositeKey.KeyValuePairs)}
                    }
                })});
        if (data && data.GetEntityRecordNames) {
            // Convert plain CompositeKey objects from GraphQL response to real CompositeKey instances
            return data.GetEntityRecordNames.map((result: EntityRecordNameResult) => ({
                ...result,
                CompositeKey: new CompositeKey(result.CompositeKey.KeyValuePairs)
            }));
        }
    }

    /**
     * Retrieves all of the data context data for the specified data context ID.
     * @param dataContextID 
     * @returns 
     */
    public async GetDataContextData(dataContextID: string) {
        try {
            const query = gql`query GetDataContextData ($DataContextID: String!) {
                GetDataContextData(DataContextID: $DataContextID) {
                    Success
                    ErrorMessages
                    Results
                }
            }`
    
            const data = await this.ExecuteGQL(query,  {DataContextID: dataContextID});
            if (data && data.GetDataContextData) {
                if (data.GetDataContextData.Success) {
                    return data.GetDataContextData.Results.map((item: any) => {
                        return JSON.parse(item);
                    });
                }
                else {
                    throw new Error(data.GetDataContextData.ErrorMessages.join(', '));
                }
            }
            else {
                throw new Error('GraphQL query failed');
            }    
        }
        catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**
     * Retrieves the data context item data for the specified data context item ID.
     * @param dataContextItemID 
     * @returns 
     */
    public async GetDataContextItemData(dataContextItemID: string) {
        try {
            const query = gql`query GetDataContextItemData ($DataContextItemID: String!) {
                GetDataContextItemData(DataContextItemID: $DataContextItemID) {
                    Success
                    ErrorMessage
                    Result
                }
            }`
    
            const data = await this.ExecuteGQL(query,  {DataContextItemID: dataContextItemID});
            if (data && data.GetDataContextItemData) {
                if (data.GetDataContextItemData.Success) {
                    return JSON.parse(data.GetDataContextItemData.Result);
                }
                else {
                    throw new Error(data.GetDataContextItemData.ErrorMessage);
                }
            }
            else {
                throw new Error('GraphQL query failed');
            }    
        }
        catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**
     * Static version of the ExecuteGQL method that will use the global instance of the GraphQLDataProvider and execute the specified query with the provided variables. 
     * If the token is expired, it will attempt to refresh the token and then re-execute the query. If the token is expired and the refresh fails, it will throw an error.
     * @param query 
     * @param variables 
     * @param refreshTokenIfNeeded 
     * @returns 
     */
    public static async ExecuteGQL(query: string, variables: any, refreshTokenIfNeeded: boolean = true, options?: ExecuteGQLOptions): Promise<any> {
        return GraphQLDataProvider.Instance.ExecuteGQL(query, variables, refreshTokenIfNeeded, options);
    }

    /**
     * Mints a W3C Trace Context `traceparent` header (`00-<32-hex-traceId>-<16-hex-spanId>-01`).
     * Reuses `existingTraceId` when provided (e.g. across a `JWT_EXPIRED` retry).
     */
    public static MintTraceparent(existingTraceId?: string): { traceparent: string; traceId: string; spanId: string } {
        const traceId = existingTraceId && /^[0-9a-f]{32}$/i.test(existingTraceId)
            ? existingTraceId.toLowerCase()
            : generateHexId(16);
        const spanId = generateHexId(8);
        return {
            traceparent: `00-${traceId}-${spanId}-01`,
            traceId,
            spanId,
        };
    }

    /**
     * True when a network diagnostic observer is registered or telemetry is on. Payload sizes are
     * only measured then, so the JSON serialization never costs anything on an idle client.
     */
    private shouldMeasurePayloadSizes(): boolean {
        if (_networkDiagnosticObservers.size > 0) {
            return true;
        }
        const tm = typeof TelemetryManager !== 'undefined' ? TelemetryManager?.Instance : undefined;
        return Boolean(tm?.IsEnabled);
    }

    /** Length of the JSON text of `value`; 0 when it is missing or cannot be serialized. */
    private static approximateJsonSize(value: unknown): number {
        if (value == null) {
            return 0;
        }
        try {
            return JSON.stringify(value)?.length ?? 0;
        } catch {
            return 0;
        }
    }

    private emitNetworkTelemetry(obs: NetworkDiagnosticObservation): void {
        try {
            const suppressed = typeof IsDiagnosticCaptureSuppressed === 'function' && IsDiagnosticCaptureSuppressed();
            if (!suppressed) {
                for (const listener of _networkDiagnosticObservers) {
                    try {
                        listener(obs);
                    } catch {
                        // Never allow diagnostic observers to disrupt network execution
                    }
                }
            }
            const tm = typeof TelemetryManager !== 'undefined' ? TelemetryManager?.Instance : undefined;
            if (tm && typeof tm.RecordEvent === 'function' && tm.IsEnabled) {
                tm.RecordEvent(
                    'Network',
                    `GraphQL.${obs.operationKind}.${obs.operationName}`,
                    {
                        operationType: obs.operationKind,
                        operationName: obs.operationName,
                        traceId: obs.traceId,
                        retryCount: obs.retryCount,
                        requestSize: obs.requestBytes,
                        responseSize: obs.responseBytes,
                        statusCode: obs.succeeded ? 200 : 500,
                        status: obs.succeeded ? 200 : 500,
                    },
                    obs.durationMs,
                );
            }
        } catch {
            // Never allow telemetry errors to propagate out of GraphQL transport
        }
    }

    /**
     * Executes a GraphQL query/mutation with real upload progress tracking via XMLHttpRequest.
     * Useful for large payload mutations such as file uploads where byte-level progress reporting is required.
     */
    public static async ExecuteGQLWithProgress<T = unknown>(
        query: string,
        variables: Record<string, unknown>,
        onProgress?: (event: { loaded: number; total: number; percent: number }) => void,
        refreshTokenIfNeeded: boolean = true
    ): Promise<T> {
        return GraphQLDataProvider.Instance.ExecuteGQLWithProgress<T>(query, variables, onProgress, refreshTokenIfNeeded);
    }

    /**
     * Executes a GraphQL query/mutation with real upload progress tracking via XMLHttpRequest.
     */
    public async ExecuteGQLWithProgress<T = unknown>(
        query: string,
        variables: Record<string, unknown>,
        onProgress?: (event: { loaded: number; total: number; percent: number }) => void,
        refreshTokenIfNeeded: boolean = true,
        existingTraceId?: string,
        retryCount: number = 0
    ): Promise<T> {
        if (!this._configData?.URL) {
            throw new Error('GraphQLDataProvider is not configured with a URL.');
        }

        const url = this._configData.URL;
        const payload = JSON.stringify({ query, variables });
        const isMutation = IsGraphQLMutation(query);
        const operationKind = FirstGraphQLOperationKind(query) ?? 'query';
        const operationName = ExtractGraphQLOperationName(query);
        const { traceparent, traceId, spanId } = GraphQLDataProvider.MintTraceparent(existingTraceId);
        const diagCtx = typeof GetDiagnosticContext === 'function' ? GetDiagnosticContext() : undefined;
        const startTime = performance.now();
        const variableKeys = variables && typeof variables === 'object' ? Object.keys(variables) : [];

        const settle = () => {
            // see ExecuteGQL — a mutation can write server-side without a local BaseEntity event
            if (isMutation) {
                this.InvalidateRunViewDedupCache();
            }
        };

        return new Promise<T>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', url);
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.setRequestHeader('traceparent', traceparent);
            if (diagCtx?.sessionId) {
                xhr.setRequestHeader('x-mj-diagnostic-session', diagCtx.sessionId);
            }

            if (this._sessionId) {
                xhr.setRequestHeader('x-session-id', this._sessionId);
            }
            if (this._configData?.Token) {
                xhr.setRequestHeader('authorization', 'Bearer ' + this._configData.Token);
            }
            if (this._configData?.MJAPIKey) {
                xhr.setRequestHeader('x-mj-api-key', this._configData.MJAPIKey);
            }
            if (this._configData?.UserAPIKey) {
                xhr.setRequestHeader('x-api-key', this._configData.UserAPIKey);
            }
            for (const [key, value] of this._dynamicHeaders) {
                xhr.setRequestHeader(key, value);
            }

            if (xhr.upload && onProgress) {
                xhr.upload.onprogress = (evt) => {
                    if (evt.lengthComputable && evt.total > 0) {
                        const percent = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
                        onProgress({ loaded: evt.loaded, total: evt.total, percent });
                    }
                };
            }

            xhr.onload = async () => {
                const durationMs = performance.now() - startTime;
                const responseBytes = xhr.responseText ? xhr.responseText.length : 0;
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        const json = JSON.parse(xhr.responseText) as { data?: T; errors?: Array<{ message?: string; extensions?: { code?: string } }> };
                        if (json.errors && json.errors.length > 0) {
                            const error = json.errors[0];
                            const code = error?.extensions?.code?.toUpperCase()?.trim();
                            if (code === 'JWT_EXPIRED' && refreshTokenIfNeeded) {
                                await this.RefreshToken();
                                resolve(await this.ExecuteGQLWithProgress<T>(query, variables, onProgress, false, traceId, retryCount + 1));
                                return;
                            }
                            this.emitNetworkTelemetry({
                                operationName,
                                operationKind,
                                traceId,
                                spanId,
                                traceparent,
                                durationMs,
                                requestBytes: payload.length,
                                responseBytes,
                                succeeded: false,
                                errorCode: code,
                                errorMessage: error.message || 'GraphQL Error',
                                retryCount,
                                variableKeys,
                                timestamp: Date.now(),
                            });
                            reject(new Error(error.message || 'GraphQL Error'));
                        } else {
                            this.emitNetworkTelemetry({
                                operationName,
                                operationKind,
                                traceId,
                                spanId,
                                traceparent,
                                durationMs,
                                requestBytes: payload.length,
                                responseBytes,
                                succeeded: true,
                                retryCount,
                                variableKeys,
                                timestamp: Date.now(),
                            });
                            resolve(json.data as T);
                        }
                    } catch (err) {
                        reject(err);
                    }
                } else {
                    this.emitNetworkTelemetry({
                        operationName,
                        operationKind,
                        traceId,
                        spanId,
                        traceparent,
                        durationMs,
                        requestBytes: payload.length,
                        responseBytes,
                        succeeded: false,
                        errorCode: `HTTP_${xhr.status}`,
                        errorMessage: `HTTP error ${xhr.status}: ${xhr.statusText}`,
                        retryCount,
                        variableKeys,
                        timestamp: Date.now(),
                    });
                    reject(new Error(`HTTP error ${xhr.status}: ${xhr.statusText}`));
                }
            };

            xhr.onerror = () => {
                this.emitNetworkTelemetry({
                    operationName,
                    operationKind,
                    traceId,
                    spanId,
                    traceparent,
                    durationMs: performance.now() - startTime,
                    requestBytes: payload.length,
                    responseBytes: 0,
                    succeeded: false,
                    errorCode: 'NETWORK_ERROR',
                    errorMessage: 'Network error during request',
                    retryCount,
                    variableKeys,
                    timestamp: Date.now(),
                });
                reject(new Error('Network error during request'));
            };
            xhr.onabort = () => reject(new Error('Request aborted'));

            xhr.send(payload);
        }).finally(settle);
    }

    /**
     * Executes the GQL query with the provided variables. If the token is expired, it will attempt to refresh the token and then re-execute the query. If the token is expired and the refresh fails, it will throw an error.
     * @param query 
     * @param variables 
     * @param refreshTokenIfNeeded 
     * @param options - see {@link ExecuteGQLOptions}
     * @returns 
     */
    public async ExecuteGQL(query: string, variables: any, refreshTokenIfNeeded: boolean = true, options?: ExecuteGQLOptions): Promise<any> {
        return this.executeGQLInternal(query, variables, refreshTokenIfNeeded, options, undefined, 0);
    }

    private async executeGQLInternal(
        query: string,
        variables: any,
        refreshTokenIfNeeded: boolean,
        options: ExecuteGQLOptions | undefined,
        existingTraceId: string | undefined,
        retryCount: number
    ): Promise<any> {
        const isMutation = IsGraphQLMutation(query);
        const operationKind = FirstGraphQLOperationKind(query) ?? 'query';
        const operationName = ExtractGraphQLOperationName(query);
        const { traceparent, traceId, spanId } = GraphQLDataProvider.MintTraceparent(existingTraceId);
        const diagCtx = typeof GetDiagnosticContext === 'function' ? GetDiagnosticContext() : undefined;
        const requestHeaders: Record<string, string> = {
            traceparent,
            ...(diagCtx?.sessionId ? { 'x-mj-diagnostic-session': diagCtx.sessionId } : {}),
        };
        const startTime = performance.now();
        const variableKeys = variables && typeof variables === 'object' ? Object.keys(variables as Record<string, unknown>) : [];
        const measureSizes = this.shouldMeasurePayloadSizes();
        const approxReqBytes = (typeof query === 'string' ? query.length : 0)
            + (measureSizes ? GraphQLDataProvider.approximateJsonSize(variables) : 0);

        try {
            const data = await this._client.request(query, variables, requestHeaders);
            const durationMs = performance.now() - startTime;
            this.emitNetworkTelemetry({
                operationName,
                operationKind,
                traceId,
                spanId,
                traceparent,
                durationMs,
                requestBytes: approxReqBytes,
                responseBytes: measureSizes ? GraphQLDataProvider.approximateJsonSize(data) : 0,
                succeeded: true,
                retryCount,
                variableKeys,
                timestamp: Date.now(),
            });
            return data;
        }
        catch (e) {
            const durationMs = performance.now() - startTime;
            // Enhanced error logging to diagnose 500 errors.
            //
            // SECURITY: the error thrown by the underlying graphql-request client
            // serialises the originating request — INCLUDING its `variables` — into its
            // own `message` at construction time, and V8 then embeds that message in
            // `stack`. Any mutation carrying a secret therefore has that secret sitting
            // in three places on the error object at once. Logging the error directly,
            // or stringifying it, writes the secret in plaintext to whatever this
            // process's console output is captured to — on a server, typically a
            // persistent log file.
            //
            // `SanitizeGraphQLError` builds a fresh diagnostic object from known-safe
            // fields only, re-deriving the message from `response.errors[0]` rather than
            // reusing the upstream one. It does not mutate `e`, so the control flow
            // below — and every caller that catches the rethrown error — is unaffected.
            // `LogVariableValues` is the developer opt-in — off by default, mirroring
            // the server's `loggingSettings.graphql.logVariables` tier.
            const safeError = SanitizeGraphQLError(e, this._configData?.LogVariableValues === true);
            console.error('[GraphQL] ExecuteGQL error caught:', safeError);

            // SECURITY: what propagates out of here must ALSO be free of the payload.
            // Sanitising the log line above fixes one log statement; the raw error is
            // caught and logged by ~178 call sites across the repo (19 `LogError(e)` in
            // this file alone), each of which would stringify the serialised request.
            // Rethrowing a SafeGraphQLError closes all of them at once, including
            // callers not yet written. It preserves `response.status`,
            // `response.errors` and `request.query` — everything known consumers read.
            const safeToThrow = ToSafeGraphQLError(e);

            if (e && e.response && e.response.errors?.length > 0) {//e.code === 'JWT_EXPIRED') {
                const error = e.response.errors[0];
                const code = error?.extensions?.code?.toUpperCase().trim()
                if (code === 'JWT_EXPIRED') {
                    if (refreshTokenIfNeeded) {
                        // token expired, so we need to refresh it and try again, preserving traceId
                        options?.CheckRetryScope?.();
                        await this.RefreshToken();
                        options?.CheckRetryScope?.();
                        return await this.executeGQLInternal(query, variables, false/*don't attempt to refresh again*/, options, traceId, retryCount + 1);
                    }
                    else {
                        // token expired but the caller doesn't want a refresh, so just return the error
                        this.emitNetworkTelemetry({
                            operationName,
                            operationKind,
                            traceId,
                            spanId,
                            traceparent,
                            durationMs,
                            requestBytes: approxReqBytes,
                            responseBytes: measureSizes ? GraphQLDataProvider.approximateJsonSize(e.response) : 0,
                            succeeded: false,
                            errorCode: code,
                            errorMessage: safeToThrow.message,
                            retryCount,
                            variableKeys,
                            timestamp: Date.now(),
                        });
                        LogError(`JWT_EXPIRED and refreshTokenIfNeeded is false`);
                        throw safeToThrow;
                    }
                }
                else {
                    this.emitNetworkTelemetry({
                        operationName,
                        operationKind,
                        traceId,
                        spanId,
                        traceparent,
                        durationMs,
                        requestBytes: approxReqBytes,
                        responseBytes: measureSizes ? GraphQLDataProvider.approximateJsonSize(e.response) : 0,
                        succeeded: false,
                        errorCode: code,
                        errorMessage: safeToThrow.message,
                        retryCount,
                        variableKeys,
                        timestamp: Date.now(),
                    });
                    throw safeToThrow;
                }
            }
            else {
                this.emitNetworkTelemetry({
                    operationName,
                    operationKind,
                    traceId,
                    spanId,
                    traceparent,
                    durationMs,
                    requestBytes: approxReqBytes,
                    responseBytes: measureSizes ? GraphQLDataProvider.approximateJsonSize(e?.response) : 0,
                    succeeded: false,
                    errorCode: safeToThrow.Code,
                    errorMessage: safeToThrow.message,
                    retryCount,
                    variableKeys,
                    timestamp: Date.now(),
                });
                // LogError() stringifies its argument (String(message) internally), which
                // for the raw error class yields the full serialised request.
                LogError(JSON.stringify(safeError));
                throw safeToThrow; // force the caller to handle the error
            }
        }
        finally {
            // A mutation can write server-side (Remote Operations, Actions, agent runs, server-side
            // save hooks) without a BaseEntity event ever reaching this process, so drop the RunView
            // dedup-linger entries — otherwise an identical RunView in the next DedupLingerMs replays
            // pre-mutation rows. Runs on failure too: a failed mutation may have written part-way.
            // A caller that knows exactly what it wrote (entity Save/Delete) scopes the drop.
            if (isMutation) {
                this.InvalidateRunViewDedupCache(options?.AffectedEntityNames);
            }
        }
    }

    public async RefreshToken(): Promise<void> {
        // Check if we're in singleton mode
        const isInstanceSingleton = GraphQLDataProvider.Instance &&
                                    GraphQLDataProvider.Instance._configData === this._configData;

        // If singleton has a refresh in progress, wait for it
        if (isInstanceSingleton && GraphQLDataProvider.Instance._refreshPromise) {
            return GraphQLDataProvider.Instance._refreshPromise;
        }

        // If this instance has a refresh in progress, wait for it
        if (this._refreshPromise) {
            return this._refreshPromise;
        }

        // Start a new refresh
        LogStatusEx({ message: '[GraphQL] Starting token refresh...', verboseOnly: true });
        this._refreshPromise = this.performTokenRefresh();

        // Also store on singleton if in singleton mode
        if (isInstanceSingleton) {
            GraphQLDataProvider.Instance._refreshPromise = this._refreshPromise;
        }

        try {
            await this._refreshPromise;
            LogStatusEx({ message: '[GraphQL] Token refresh completed successfully', verboseOnly: true });
        } finally {
            // Clear the promise when done
            this._refreshPromise = null;
            if (isInstanceSingleton && GraphQLDataProvider.Instance) {
                GraphQLDataProvider.Instance._refreshPromise = null;
            }
        }
    }

    // A status retry may outlive the login that requested it. A completed refresh must never
    // install the previous user's bearer token on a replacement client or report errors to it.
    private isRefreshClientCurrent(client: GraphQLClient): boolean {
        return client === this._client && (!client || !this.isBuiltWithOtherCredentials(client, this._configData));
    }

    private async performTokenRefresh(): Promise<void> {
        const client = this._client;
        if (this._configData.Data.RefreshTokenFunction) {
            try {
                const candidateKernel = this._sharedTabKernel;
                const shouldCoordinate =
                    candidateKernel &&
                    !candidateKernel.IsDisposed &&
                    (candidateKernel.IsKernelConnected || candidateKernel.Mode === 'connecting');
                if (shouldCoordinate) {
                    const kernel = await this.getReadySharedTabKernel();
                    if (!this.isRefreshClientCurrent(client)) return;
                    if (kernel) {
                        const newToken = await kernel.CoordinateTokenRefresh(() => this.executeLocalRefreshTokenFn(client));
                        if (this.isRefreshClientCurrent(client)) this.applySyncedAuthToken(newToken);
                        return;
                    }
                }
                await this.executeLocalRefreshTokenFn(client);
            }
            catch (e) {
                const error = e instanceof Error ? e : new Error(String(e));
                if (this.isRefreshClientCurrent(client)) this.notifyAuthenticationError(error);
                throw e;
            }
        }
        else {
            const error = new Error('No refresh token function provided');
            this.notifyAuthenticationError(error);
            throw error;
        }
    }

    private async executeLocalRefreshTokenFn(client = this._client): Promise<string> {
        if (!this.isRefreshClientCurrent(client)) throw new Error('Token refresh cancelled because the provider context changed');
        const refreshFn = this._configData?.Data?.RefreshTokenFunction;
        if (!refreshFn) {
            throw new Error('No refresh token function provided');
        }
        const newToken = await refreshFn();
        if (!this.isRefreshClientCurrent(client)) throw new Error('Token refresh cancelled because the provider context changed');
        if (!newToken) {
            const error = new Error('Refresh token function returned null or undefined token');
            this.notifyAuthenticationError(error);
            throw error;
        }
        this.applySyncedAuthToken(newToken);
        return newToken;
    }

    private applySyncedAuthToken(newToken: string): void {
        if (!newToken || !this._configData) {
            return;
        }
        this._configData.Token = newToken; // update the token
        const newClient = this.CreateNewGraphQLClient(this._configData.URL,
                                                      this._configData.Token,
                                                      this._sessionId,
                                                      this._configData.MJAPIKey,
                                                      this._configData.UserAPIKey);

        // Update this instance's client
        this._client = newClient;

        // CRITICAL: Also update the singleton's client if we're in singleton mode
        // Check if this._configData is the same reference as Instance._configData
        if (GraphQLDataProvider.Instance &&
            GraphQLDataProvider.Instance._configData === this._configData) {
            GraphQLDataProvider.Instance._client = newClient;
        }
    }

    /**
     * Invokes the OnAuthenticationError callback if one is configured.
     * Called when token refresh fails irrecoverably, giving the client app
     * a chance to notify the user and force re-authentication.
     */
    private notifyAuthenticationError(error: Error): void {
        try {
            const callback = this._configData?.OnAuthenticationError;
            if (callback) {
                callback(error);
            }
        }
        catch (callbackError) {
            console.error('[GraphQLDataProvider] Error in OnAuthenticationError callback:', callbackError);
        }
    }

    public static async RefreshToken(): Promise<void> {
        return GraphQLDataProvider.Instance.RefreshToken();
    }

    /**
     * Clears all MJ client-side caches that are tied to a user session.
     *
     * Call this on logout to ensure that a subsequent login as a different user
     * does not see stale metadata or cached data rows from the previous session.
     *
     * Specifically clears:
     * - The `MJ_Metadata` IndexedDB database (entity definitions, RunView/RunQuery/Dataset caches)
     * - The `MJ_Diagnostics` IndexedDB database, if it exists
     * - All localStorage keys except those in `preservedKeys`
     *
     * @param preservedKeys localStorage keys to keep across logout (e.g. theme preference).
     *        Defaults to an empty set.
     */
    public static async ClearClientCache(preservedKeys: Set<string> = new Set<string>()): Promise<void> {
        // Clear all localStorage except explicitly preserved keys
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && !preservedKeys.has(key)) {
                keysToRemove.push(key);
            }
        }
        keysToRemove.forEach(key => localStorage.removeItem(key));

        // Delete the `MJ_Metadata` and `MJ_Diagnostics` IndexedDB databases
        await Promise.all(['MJ_Metadata', 'MJ_Diagnostics'].map((name) => GraphQLDataProvider.deleteIndexedDb(name)));
    }

    /** Deletes one IndexedDB database; resolves when the deletion ends, fails or is blocked. */
    private static deleteIndexedDb(name: string): Promise<void> {
        return new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
            req.onblocked = () => resolve();
        });
    }

    /** @deprecated Use {@link ClearClientCache}. */
    public static async clearClientCache(preservedKeys: Set<string> = new Set<string>()): Promise<void> {
        return this.ClearClientCache(preservedKeys);
    }

    protected CreateNewGraphQLClient(url: string, token: string, sessionId: string, mjAPIKey: string, userAPIKey?: string): GraphQLClient {
        // Enhanced logging to diagnose token issues
        // const tokenPreview = token ? `${token.substring(0, 20)}...${token.substring(token.length - 10)}` : 'NO TOKEN';
        // console.log('[GraphQL] Creating new client:', {
        //     url,
        //     tokenPreview,
        //     tokenLength: token?.length,
        //     sessionId,
        //     hasMJAPIKey: !!mjAPIKey,
        //     hasUserAPIKey: !!userAPIKey
        // });

        const headers: Record<string, string> = {
            'x-session-id': sessionId,
        };
        if (token)
            headers.authorization = 'Bearer ' + token;
        if (mjAPIKey)
            headers['x-mj-api-key'] = mjAPIKey;
        if (userAPIKey)
            headers['x-api-key'] = userAPIKey;

        const client = new GraphQLClient(url, {
            headers,
            responseMiddleware: (response) => {
                this.inspectResponseCacheHeaders(response);
                notifyResponseHeaderObservers(response);
            },
        });

        // Re-apply any dynamic headers so they survive client re-creation (e.g., token refresh)
        for (const [key, value] of this._dynamicHeaders) {
            client.setHeader(key, value);
        }

        clientCredentials.set(client, credentialsKey(url, token, mjAPIKey, userAPIKey));
        return client;
    }

    private _innerCurrentUserQueryString = `CurrentUser {
        ${this.userInfoString()}
        Roles {
            ${this.userRoleInfoString()}
        }
    }
    `


    private _currentUserQuery = gql`query CurrentUserAndRoles {
        ${this._innerCurrentUserQueryString}
        CurrentUserTenantContext
        CurrentDatabasePlatform
    }`



    private userInfoString(): string {
        return this.infoString(new UserInfo(null, null))
    }
    private userRoleInfoString(): string {
        return this.infoString(new UserRoleInfo(null))
    }
    private infoString(object: any): string {
        let sOutput: string = '';
        const keys = Object.keys(object)
        for (const k of keys) {
            if (k.startsWith('__mj_')) {
                sOutput += k.replace('__mj_', '_mj__') + '\n            '
            }
            else if (!k.startsWith('_')) {
                sOutput += k + '\n            '
            }
        }
        return sOutput
    }


    private _localStorageProvider: ILocalStorageProvider;
    private _fallbackLocalStorageProvider: ILocalStorageProvider | null = null;

    private getFallbackLocalStorageProvider(): ILocalStorageProvider {
        if (!this._fallbackLocalStorageProvider) {
            // Use BrowserIndexedDBStorageProvider in browser environments where indexedDB is available,
            // otherwise fall back to InMemoryLocalStorageProvider for Node.js/server environments
            if (typeof indexedDB !== 'undefined') {
                this._fallbackLocalStorageProvider = new BrowserIndexedDBStorageProvider();
            } else {
                this._fallbackLocalStorageProvider = new InMemoryLocalStorageProvider();
            }
        }
        return this._fallbackLocalStorageProvider;
    }

    get LocalStorageProvider(): ILocalStorageProvider {
        if (!this._localStorageProvider) {
            this._localStorageProvider = new SharedTabKernelStorageProvider(
                () => this._sharedTabKernel,
                () => this.getFallbackLocalStorageProvider()
            );
        }

        return this._localStorageProvider;
    }


    /**************************************************************************/
    // END ---- IMetadataProvider
    /**************************************************************************/
    protected get Metadata(): IMetadataProvider {
        return this;
    }

    private _wsClient: Client = null;
    private _wsClientCreatedAt: number = null;
    private _socketStateSubject = new BehaviorSubject<SocketConnectionState>('unknown');
    private _socketReconnectedSubject = new Subject<void>();
    private _isDisposingSocketIntentionally = false;
    /** Disarms the current client's pong watchdog. Each client owns its own timer. */
    private _disarmPongWatchdog: (() => void) | null = null;

    /**
     * Fires each time the socket comes back up after having dropped — never on the first
     * connect. Subscribers should treat it as "you may have missed events while you were
     * away; re-read authoritative state", because the push topic has no replay buffer.
     */
    public get SocketReconnected$(): Observable<void> {
        return this._socketReconnectedSubject.asObservable();
    }

    /**
     * Observable of the WebSocket (graphql-ws) connection state. Used by
     * connectivity monitors as the primary signal for server reachability,
     * with /healthcheck polling as a fallback when 'disconnected' is emitted.
     */
    public get SocketConnectivity$(): Observable<SocketConnectionState> {
        return this._socketStateSubject.asObservable();
    }

    /**
     * Current WebSocket connection state (synchronous snapshot).
     */
    public get SocketConnectionState(): SocketConnectionState {
        return this._socketStateSubject.value;
    }

    /**
     * How many WebSocket subscriptions are currently open. Zero means nothing is waiting on
     * push frames, so a socket that is down is delivering nothing and costing nothing.
     */
    public get ActiveSubscriptionCount(): number {
        return this._activeSubscriptionCount;
    }

    /**
     * Force-dispose the current WebSocket client so the next subscription
     * creates a fresh connection. Called by ServerConnectivityService after
     * /healthcheck confirms the server is back online.
     */
    public ForceSocketReconnect(): void {
        if (this._sharedTabKernel?.IsKernelConnected) {
            this._sharedTabKernel.ForceSocketReconnect();
        }
        this.disposeWSClient();
    }
    private _pushStatusSubjects: Map<string, {
        subject: Subject<string>,
        subscription: Subscription,
        createdAt: number,
        lastRequestedAt: number,
        lastEmissionAt: number,
        activeSubscribers: number
    }> = new Map();
    // Tracks total WebSocket subscriptions (not component subscribers)
    // Used to prevent disposing client when subscriptions are active
    private _activeSubscriptionCount = 0;
    private readonly WS_CLIENT_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes
    private readonly SUBSCRIPTION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
    private readonly SUBSCRIPTION_IDLE_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
    private _subscriptionCleanupTimer: NodeJS.Timeout = null;
    private _isCleaningUp = false; // Prevent concurrent cleanup

    /**
     * Gets or creates a WebSocket client with health checking and automatic cleanup
     * @returns Active WebSocket client
     */
    private getOrCreateWSClient(): Client {
        return this.ExecuteInBackgroundScope(() => {
            const now = Date.now();

            // Check if existing client is too old and should be recreated
            if (this._wsClient && this._wsClientCreatedAt) {
                const age = now - this._wsClientCreatedAt;
                if (age > this.WS_CLIENT_MAX_AGE_MS && this._activeSubscriptionCount === 0) {
                    // Client is old and no active subscriptions, recreate it
                    this.disposeWSClient();
                }
            }

            // Create new client if needed
            if (!this._wsClient) {
                this._isDisposingSocketIntentionally = false;
                // Bind handlers to this LOCAL client, not to `this._wsClient`. A pong watchdog armed
                // on one socket must never be able to terminate a *replacement* socket created while
                // that timer was still pending.
                const client = createClient({
                    url: this.ConfigData.WSURL,
                    // Function form: re-evaluated on every connection attempt (including
                    // retries after 4403 "Token expired"). This lets the client pick up a
                    // freshly-refreshed token instead of reusing the stale one.
                    connectionParams: () => ({
                        Authorization: 'Bearer ' + this.ConfigData.Token,
                        // Also carry the API keys (if configured) so API-key / MCP / Node clients can authenticate
                        // the subscription socket — the server validates these the same way it does the HTTP headers.
                        ...(this.ConfigData.MJAPIKey ? { 'x-mj-api-key': this.ConfigData.MJAPIKey } : {}),
                        ...(this.ConfigData.UserAPIKey ? { 'x-mj-user-api-key': this.ConfigData.UserAPIKey } : {}),
                    }),
                    keepAlive: WS_KEEPALIVE_MS,
                    connectionAckWaitTimeout: WS_CONNECTION_ACK_TIMEOUT_MS,
                    retryAttempts: 3,
                    shouldRetry: () => true,
                });
                this._wsClient = client;
                this._wsClientCreatedAt = now;

                // The pong timer belongs to this client alone, so a late event from a replaced client
                // can never disarm the watchdog of the client that took its place.
                let pongTimeout: ReturnType<typeof setTimeout> | null = null;
                const disarmPongWatchdog = (): void => {
                    if (pongTimeout !== null) {
                        clearTimeout(pongTimeout);
                        pongTimeout = null;
                    }
                };
                this._disarmPongWatchdog = disarmPongWatchdog;

                // ── Pong watchdog (MJ #4222) ──
                // graphql-ws sends the keepalive ping but deliberately does nothing when no pong
                // comes back, and re-arms the ping ONLY on pong receipt. So on a half-open socket
                // the library emits exactly one 'ping' and then falls permanently silent: no close,
                // no error, no retry. This watchdog is what converts that silence into a real close
                // event, which is the single signal the retry logic, `_socketStateSubject`,
                // ServerConnectivityService, ConversationStreaming and FireAndForgetHelper all wait on.
                client.on('ping', (received: boolean) => {
                    // `received === true` is a server-initiated ping, which graphql-ws answers on our
                    // behalf — it tells us nothing about whether OUR traffic is getting through. Only
                    // a ping we sent starts the countdown.
                    if (received) {
                        return;
                    }
                    disarmPongWatchdog();
                    pongTimeout = this.ExecuteInBackgroundScope(() => setTimeout(() => {
                        pongTimeout = null;
                        try {
                            // Issues a synthetic `4499 Terminated` close. graphql-ws treats terminate
                            // as non-fatal, so `retryAttempts`/`shouldRetry` reconnect as normal.
                            client.terminate();
                        } catch {
                            // Socket already gone — the close we wanted has effectively happened.
                        }
                    }, WS_PONG_TIMEOUT_MS));
                });
                client.on('pong', (received: boolean) => {
                    // The link is proven alive in both directions; stand the watchdog down.
                    if (received) {
                        disarmPongWatchdog();
                    }
                });

                // Emit connectivity events — consumed by ServerConnectivityService
                client.on('connected', (_socket: unknown, _payload: unknown, wasRetry: boolean) => {
                    this._socketStateSubject.next('connected');
                    if (wasRetry) {
                        // A RECONNECT, not a first connect. This is the only trustworthy reconnect
                        // signal available: graphql-ws re-establishes subscriptions transparently, so
                        // the RxJS stream may never error or complete, and `_socketStateSubject` can
                        // re-emit 'connected' without an intervening 'disconnected' when the close was
                        // suppressed. Anything published while the socket was down was dropped with no
                        // replay, so a listener must reconcile against durable state (MJ #4222).
                        this.onSocketReconnected();
                    }
                });
                client.on('closed', (event: unknown) => {
                    // Whatever closed the socket, no pong can arrive on it now. Disarm first so a
                    // pending watchdog cannot fire against an already-dead client.
                    disarmPongWatchdog();
                    // A replaced client's late close says nothing about the socket in use now.
                    if (this._wsClient !== client) {
                        return;
                    }
                    // Ignore closes we initiated via disposeWSClient() — those already
                    // emit 'unknown' themselves. Only treat unexpected closes (retries
                    // exhausted) as 'disconnected'.
                    if (this._isDisposingSocketIntentionally) {
                        return;
                    }
                    this._socketStateSubject.next('disconnected');

                    // If the server closed with 4403 "Token expired", eagerly refresh
                    // the token so that graphql-ws retries use a fresh one. Without this,
                    // all retry attempts would reuse the stale token and fail.
                    const closeCode = (event as { code?: number })?.code;
                    if (closeCode === 4403 && this._configData.Data.RefreshTokenFunction) {
                        this.RefreshToken().catch(() => {
                            // RefreshToken failure is handled via notifyAuthenticationError
                        });
                    }
                });

                // Start cleanup timer if not already running
                if (!this._subscriptionCleanupTimer) {
                    this._subscriptionCleanupTimer = this.ExecuteInBackgroundScope(() => setInterval(() => {
                        this.cleanupStaleSubscriptions();
                    }, this.SUBSCRIPTION_CLEANUP_INTERVAL_MS));
                }
            }

            return this._wsClient;
        });
    }

    /**
     * Disposes of the WebSocket client
     * Does NOT complete subjects - caller should handle that separately to avoid double-cleanup
     */
    private disposeWSClient(): void {
        this.ExecuteInBackgroundScope(() => {
            if (this._wsClient) {
                this._isDisposingSocketIntentionally = true;
                // Disarm before disposing: a deliberate teardown must not leave a watchdog running
                // against a client that is going away.
                this._disarmPongWatchdog?.();
                this._disarmPongWatchdog = null;
                try {
                    this._wsClient.dispose();
                } catch (e) {
                    console.error('[GraphQLDataProvider] Error disposing WebSocket client:', e);
                }
                this._wsClient = null;
                this._wsClientCreatedAt = null;
                this._socketStateSubject.next('unknown');
            }
        });
    }

    /**
     * Completes all subjects and clears the cache
     * Separate from disposeWSClient to avoid double-cleanup
     */
    private completeAllSubjects(): void {
        this._pushStatusSubjects.forEach((entry, sessionId) => {
            try {
                entry.subject.complete();
                entry.subscription.unsubscribe();
            } catch (e) {
                console.error(`[GraphQLDataProvider] Error cleaning up subject for ${sessionId}:`, e);
            }
        });
        this._pushStatusSubjects.clear();

        this._taskGraphFrameStreams.forEach((entry, parentTaskId) => {
            try {
                entry.subject.complete();
                entry.subscription.unsubscribe();
            } catch (e) {
                console.error(`[GraphQLDataProvider] Error cleaning up frame stream for ${parentTaskId}:`, e);
            }
        });
        this._taskGraphFrameStreams.clear();
    }

    /**
     * Cleans up stale subscription subjects that haven't been used recently
     * Uses cleanup flag to prevent concurrent execution
     * Uses Map snapshot to avoid concurrent modification issues
     */
    private cleanupStaleSubscriptions(): void {
        // Prevent concurrent cleanup
        if (this._isCleaningUp) {
            return;
        }
        this._isCleaningUp = true;

        try {
            const now = Date.now();
            const initialCount = this._pushStatusSubjects.size;

            // Create snapshot to avoid concurrent modification during iteration
            const entries = Array.from(this._pushStatusSubjects.entries());
            const toRemove: string[] = [];

            // Identify stale subscriptions (must have no active subscribers AND be idle)
            entries.forEach(([sessionId, value]) => {
                const timeSinceRequested = now - value.lastRequestedAt;
                const timeSinceEmission = now - value.lastEmissionAt;

                // Clean up if ALL conditions are true:
                // 1. No active subscribers (no component is listening)
                // 2. Not requested recently (no component has requested it)
                // 3. Not receiving data (no active server communication)
                const shouldCleanup = value.activeSubscribers === 0 &&
                    timeSinceRequested >= this.SUBSCRIPTION_IDLE_TIMEOUT_MS &&
                    timeSinceEmission >= this.SUBSCRIPTION_IDLE_TIMEOUT_MS;

                if (shouldCleanup) {
                    LogStatusEx({
                        message: `[GraphQLDataProvider] Marking session ${sessionId} for cleanup: ` +
                            `activeSubscribers=${value.activeSubscribers}, ` +
                            `timeSinceRequested=${Math.round(timeSinceRequested/1000)}s, ` +
                            `timeSinceEmission=${Math.round(timeSinceEmission/1000)}s`,
                        verboseOnly: true
                    });
                    toRemove.push(sessionId);
                }
            });

            // Complete subjects and unsubscribe from WebSocket
            toRemove.forEach(sessionId => {
                const entry = this._pushStatusSubjects.get(sessionId);
                if (entry) {
                    try {
                        entry.subject.complete(); // Completes for ALL subscribers
                        entry.subscription.unsubscribe(); // Closes WebSocket subscription
                        this._pushStatusSubjects.delete(sessionId);
                        LogStatusEx({ message: `[GraphQLDataProvider] Cleaned up stale subscription for session: ${sessionId}`, verboseOnly: true });
                    } catch (e) {
                        console.error(`[GraphQLDataProvider] Error cleaning up subscription for ${sessionId}:`, e);
                    }
                }
            });

            if (toRemove.length > 0) {
                LogStatusEx({ message: `[GraphQLDataProvider] Cleaned up ${toRemove.length} stale subscription(s)`, verboseOnly: true });
            }

            // If no subscriptions remain and client is old, dispose of it
            if (this._pushStatusSubjects.size === 0 && this._wsClient && this._wsClientCreatedAt) {
                const clientAge = now - this._wsClientCreatedAt;
                if (clientAge > this.WS_CLIENT_MAX_AGE_MS) {
                    LogStatusEx({ message: '[GraphQLDataProvider] Disposing of idle WebSocket client', verboseOnly: true });
                    this.disposeWSClient();
                }
            }
        } finally {
            this._isCleaningUp = false;
        }
    }

    /**
     * Opens a GraphQL subscription over the direct per-tab `graphql-ws` client.
     */
    private openDirectWebSocketSubscription(
        subscription: string,
        variables?: Record<string, unknown>,
        extensions?: Record<string, unknown>
    ): Observable<unknown> {
        return new Observable((observer) => {
            const client = this.getOrCreateWSClient();
            this._activeSubscriptionCount++;
            const effectiveExtensions = extensions ?? (() => {
                const { traceparent } = GraphQLDataProvider.MintTraceparent();
                const diagCtx = typeof GetDiagnosticContext === 'function' ? GetDiagnosticContext() : undefined;
                return {
                    traceparent,
                    ...(diagCtx?.sessionId ? { diagnosticSessionId: diagCtx.sessionId } : {}),
                };
            })();

            const unsubscribe = this.ExecuteInBackgroundScope(() => client.subscribe(
                { query: subscription, variables, extensions: effectiveExtensions },
                {
                    next: (data) => {
                        observer.next(data.data);
                    },
                    error: async (error: unknown) => {
                        // Check if error is JWT_EXPIRED
                        const errorObj = error as { extensions?: { code?: string }, message?: string };
                        const isTokenExpired =
                            errorObj?.extensions?.code === 'JWT_EXPIRED' ||
                            errorObj?.message?.includes('token has expired') ||
                            errorObj?.message?.includes('JWT_EXPIRED');

                        if (isTokenExpired) {
                            LogStatusEx({ message: '[GraphQLDataProvider] WebSocket JWT token expired, refreshing and reconnecting...', verboseOnly: true });
                            try {
                                // Refresh the token
                                await this.RefreshToken();

                                // Dispose old WebSocket client
                                this.disposeWSClient();

                                // Observer will be completed, and caller should re-subscribe
                                // which will create a new WebSocket connection with the new token
                                observer.complete();
                            } catch (refreshError) {
                                console.error('[GraphQLDataProvider] Failed to refresh token for WebSocket:', refreshError);
                                observer.error(refreshError);
                            }
                        } else {
                            observer.error(error);
                        }
                    },
                    complete: () => {
                        observer.complete();
                    },
                }
            ));

            // Return cleanup function - this is ALWAYS called when subscription ends
            // whether by error, completion, or manual unsubscribe
            return () => {
                this._activeSubscriptionCount--;
                this.ExecuteInBackgroundScope(() => unsubscribe());
            };
        });
    }

    /**
     * Subscribes via the SharedTabKernelHost single origin WebSocket when active/connecting,
     * transparently falling back to the direct per-tab WebSocket when unavailable.
     */
    private subscribeViaKernelOrDirect(
        kind: 'cache_invalidation' | 'status_updates' | 'generic',
        channelKey: string,
        subscription: string,
        variables?: Record<string, unknown>,
        sessionId?: string
    ): Observable<unknown> {
        const { traceparent } = GraphQLDataProvider.MintTraceparent();
        const diagCtx = typeof GetDiagnosticContext === 'function' ? GetDiagnosticContext() : undefined;
        const extensions: Record<string, unknown> = {
            traceparent,
            ...(diagCtx?.sessionId ? { diagnosticSessionId: diagCtx.sessionId } : {}),
        };

        const kernel = this._sharedTabKernel;
        if (!kernel || kernel.IsDisposed) {
            return this.openDirectWebSocketSubscription(subscription, variables, extensions);
        }

        if (kernel.IsKernelConnected) {
            return new Observable((observer) => {
                this._activeSubscriptionCount++;
                const sub = kernel.Subscribe(kind, channelKey, subscription, variables, sessionId, extensions).subscribe(observer);
                return () => {
                    this._activeSubscriptionCount--;
                    sub.unsubscribe();
                };
            });
        }

        if (kernel.Mode === 'connecting') {
            return new Observable((observer) => {
                let cancelled = false;
                let innerSub: Subscription | null = null;
                void kernel.WaitUntilReady().then((connected) => {
                    if (cancelled) {
                        return;
                    }
                    if (connected && kernel.IsKernelConnected) {
                        this._activeSubscriptionCount++;
                        const s = kernel.Subscribe(kind, channelKey, subscription, variables, sessionId, extensions).subscribe(observer);
                        innerSub = new Subscription(() => {
                            this._activeSubscriptionCount--;
                            s.unsubscribe();
                        });
                    } else {
                        innerSub = this.openDirectWebSocketSubscription(subscription, variables, extensions).subscribe(observer);
                    }
                });
                return () => {
                    cancelled = true;
                    innerSub?.unsubscribe();
                };
            });
        }

        return this.openDirectWebSocketSubscription(subscription, variables, extensions);
    }

    /**
     * Generic subscription method for GraphQL subscriptions
     * @param subscription The GraphQL subscription query
     * @param variables Variables to pass to the subscription
     * @returns Observable that emits subscription data
     */
    public Subscribe(subscription: string, variables?: any): Observable<any> {
        const channelKey = CanonicalizeKernelRequestKey('sub', {
            subscription,
            variables: variables ?? null,
        });
        return this.subscribeViaKernelOrDirect(
            'generic',
            channelKey,
            subscription,
            variables as Record<string, unknown> | undefined
        );
    }

    /** @deprecated Use {@link Subscribe}. */
    public subscribe(subscription: string, variables?: any): Observable<any> {
        return this.Subscribe(subscription, variables);
    }

    public PushStatusUpdates(sessionId: string = null): Observable<string> {
        if (!sessionId)
            sessionId = this.sessionId;

        const now = Date.now();

        // Check for existing subject
        const existing = this._pushStatusSubjects.get(sessionId);
        if (existing) {
            // Update last requested time
            existing.lastRequestedAt = now;
            // Wrap with defer to increment on subscribe and finalize to decrement on unsubscribe
            return new Observable<string>((observer) => {
                // Increment subscriber count when Observable is subscribed to
                existing.activeSubscribers++;

                // Subscribe to the underlying Subject
                const subscription = existing.subject.subscribe(observer);

                // Return teardown function that decrements count
                return () => {
                    const entry = this._pushStatusSubjects.get(sessionId);
                    if (entry && entry.activeSubscribers > 0) {
                        entry.activeSubscribers--;
                    }
                    subscription.unsubscribe();
                };
            });
        }

        const SUBSCRIBE_TO_STATUS = gql`subscription StatusUpdates($sessionId: String!) {
            statusUpdates(sessionId: $sessionId) {
                date
                message
                sessionId
            }
        }
        `;

        // Create new Subject for status updates (no buffering - status updates are ephemeral)
        const subject = new Subject<string>();
        const channelKey = `status_updates:${sessionId}`;

        // Subscribe to SharedTabKernel single WS (or direct WS fallback) and pipe data to Subject
        const subscription = new Subscription();
        subscription.add(
            this.subscribeViaKernelOrDirect(
                'status_updates',
                channelKey,
                SUBSCRIBE_TO_STATUS,
                { sessionId },
                sessionId
            ).subscribe({
                next: (rawPayload: unknown) => {
                    const entry = this._pushStatusSubjects.get(sessionId);
                    if (entry) {
                        entry.lastEmissionAt = Date.now();
                    }
                    const payload = rawPayload as {
                        statusUpdates?: { message?: string };
                        data?: { statusUpdates?: { message?: string } };
                    } | null | undefined;
                    const message = payload?.statusUpdates?.message ?? payload?.data?.statusUpdates?.message;
                    if (message !== undefined) {
                        subject.next(message);
                    }
                },
                error: (error) => {
                    // On error, complete subject and remove from cache
                    subject.error(error);
                    this._pushStatusSubjects.delete(sessionId);
                },
                complete: () => {
                    // On completion, complete subject and remove from cache
                    subject.complete();
                    this._pushStatusSubjects.delete(sessionId);
                }
            })
        );

        // Store subject with tracking data
        this._pushStatusSubjects.set(sessionId, {
            subject,
            subscription,
            createdAt: now,
            lastRequestedAt: now,
            lastEmissionAt: now,
            activeSubscribers: 0  // Will be incremented when first component subscribes
        });

        // Wrap return Observable to track subscribers
        return new Observable<string>((observer) => {
            // Increment subscriber count when Observable is subscribed to
            const entry = this._pushStatusSubjects.get(sessionId);
            if (entry) {
                entry.activeSubscribers++;
            }

            // Subscribe to the underlying Subject
            const sub = subject.subscribe(observer);

            // Return teardown function that decrements count
            return () => {
                const entry = this._pushStatusSubjects.get(sessionId);
                if (entry && entry.activeSubscribers > 0) {
                    entry.activeSubscribers--;
                }
                sub.unsubscribe();
            };
        });
    }

    /**
     * Shared, refcounted frame streams per watched graph — the client half of the
     * `taskGraphFrames` subscription. Torn down when the last subscriber leaves; frames are
     * graph-scoped and a settled graph stops emitting, so no idle reaper is needed.
     */
    private _taskGraphFrameStreams: Map<string, {
        subject: Subject<TaskGraphFrameEvent>;
        subscription: Subscription;
        activeSubscribers: number;
    }> = new Map();

    /**
     * Live dispatcher lifecycle frames for one workflow run (durable task graph), keyed by the
     * graph's parent task ID.
     *
     * This is the push channel the run console rides: `TaskStarted` / `TaskCompleted` /
     * `TaskFailed` / `TaskBlocked` / `TaskSkipped` / `TaskAwaitingHuman` / `GraphSettled`, plus the
     * debugger frames (`GateDecision`, `ClaimChanged`, `PassCompleted`, `GraphPaused`,
     * `GraphResumed`, `BreakpointHit`, `NodeProgress`). Addressed by graph rather than by session on
     * purpose — a durable graph outlives the tab that submitted it, so "watch this workflow run"
     * survives a refresh and works for whoever the server authorizes (the server filter is
     * owner-scoped and fails closed).
     *
     * **Frames are advisory; rows are truth.** Delivery is best-effort and in-process on the server,
     * so consumers should treat a frame as a trigger to render and reconcile from `MJ: Tasks` rows
     * on attach, on reconnect, and on `GraphSettled` — never as a substitute for them.
     *
     * The stream is shared and refcounted per graph: ten components watching one run cost one
     * WebSocket subscription. Errors and completions tear the shared entry down so the next call
     * re-subscribes fresh (the same posture `PushStatusUpdates` takes).
     */
    public TaskGraphFrames(parentTaskId: string): Observable<TaskGraphFrameEvent> {
        const attachTo = (entry: { subject: Subject<TaskGraphFrameEvent>; activeSubscribers: number }): Observable<TaskGraphFrameEvent> => {
            return new Observable<TaskGraphFrameEvent>((observer) => {
                entry.activeSubscribers++;
                const sub = entry.subject.subscribe(observer);
                return () => {
                    sub.unsubscribe();
                    const current = this._taskGraphFrameStreams.get(parentTaskId);
                    if (!current) return;
                    current.activeSubscribers--;
                    if (current.activeSubscribers <= 0) {
                        // Last watcher left — close the WebSocket subscription rather than letting
                        // a settled run's stream linger until an idle reaper notices.
                        current.subscription.unsubscribe();
                        current.subject.complete();
                        this._taskGraphFrameStreams.delete(parentTaskId);
                    }
                };
            });
        };

        const existing = this._taskGraphFrameStreams.get(parentTaskId);
        if (existing) {
            return attachTo(existing);
        }

        const SUBSCRIBE_TO_FRAMES = gql`subscription TaskGraphFrames($parentTaskId: ID!) {
            taskGraphFrames(parentTaskId: $parentTaskId) {
                kind
                parentTaskId
                taskId
                taskName
                status
                errorMessage
                assignedUserId
                completedCount
                totalCount
                edgeId
                dependsOnTaskId
                verdict
                conditionText
                reason
                claimEvent
                claimedBy
                claimExpiresAt
                attempt
                nextAttemptAt
                passNumber
                eligibleCount
                heldCount
                claimedCount
                instanceInFlightCount
                progressMessage
                progressPercent
                date
            }
        }`;

        const subject = new Subject<TaskGraphFrameEvent>();
        const subscription = new Subscription();
        subscription.add(
            // `subscribe()` already owns the WS client lifecycle, JWT refresh, and reconnect
            // posture — riding it keeps one implementation of that machinery.
            this.Subscribe(SUBSCRIBE_TO_FRAMES, { parentTaskId }).subscribe({
                next: (data: { taskGraphFrames?: TaskGraphFrameEvent }) => {
                    if (data?.taskGraphFrames) {
                        subject.next(data.taskGraphFrames);
                    }
                },
                error: (error) => {
                    subject.error(error);
                    this._taskGraphFrameStreams.delete(parentTaskId);
                },
                complete: () => {
                    // Token refresh completes the stream by design; consumers re-subscribe and land
                    // on a fresh WebSocket. Completing the subject propagates that signal.
                    subject.complete();
                    this._taskGraphFrameStreams.delete(parentTaskId);
                },
            })
        );

        const entry = { subject, subscription, activeSubscribers: 0 };
        this._taskGraphFrameStreams.set(parentTaskId, entry);
        return attachTo(entry);
    }

    /**
     * Public method to dispose of WebSocket resources
     * Call this when shutting down the provider or on logout
     */
    public DisposeWebSocketResources(): void {
        this.releaseRecordNameListener();
        this.ExecuteInBackgroundScope(() => {
            // Stop cleanup timer
            if (this._subscriptionCleanupTimer) {
                clearInterval(this._subscriptionCleanupTimer);
                this._subscriptionCleanupTimer = null;
            }

            // Unsubscribe from cache invalidation
            this.UnsubscribeFromCacheInvalidation();

            // Complete all subjects and clear cache
            this.completeAllSubjects();

            // Reset counters
            this._activeSubscriptionCount = 0;

            // Dispose WebSocket client
            this.disposeWSClient();
        });
    }

    /** @deprecated Use {@link DisposeWebSocketResources}. */
    public disposeWebSocketResources(): void {
        return this.DisposeWebSocketResources();
    }

    /**************************************************************************
     * Cache Invalidation Subscription
     *
     * Subscribes to server-side cache invalidation events broadcast via
     * GraphQL subscriptions. When a remote server updates an entity (via
     * Redis pub/sub), the MJAPI server publishes a CACHE_INVALIDATION event.
     * This client subscribes and fires MJGlobal BaseEntityEvent with
     * type='remote-invalidate' so BaseEngine instances can re-fetch data.
     **************************************************************************/

    private _cacheInvalidationSubscription: Subscription | null = null;
    private _lastCacheInvalidationSequence = 0;
    private _lastCacheServerProcessId: string | null = null;
    private _catchUpInFlight: Promise<boolean> | null = null;
    private _tabMuxEnv: TabMultiplexerEnvironment | null = null;
    private _tabInvalidationMultiplexer: ClientTabInvalidationMultiplexer | null = null;
    private static _sharedWorkerFactory: SharedWorkerFactory | null = null;
    private _sharedTabKernelEnv: SharedTabKernelEnvironment | null = null;
    private _sharedTabKernel: SharedTabKernelClient | null = null;
    private _sharedTabKernelScopeKey: string | null = null;

    /**
     * Enables or disables the cross-tab SharedWorker WebSocket, L1 cache, and IDB owner kernel.
     * Falls back automatically to {@link ClientTabInvalidationMultiplexer} (`BroadcastChannel` + Web Locks)
     * when `SharedWorker` is unavailable in the runtime (e.g. mobile Safari, SSR, Node).
     */
    public static EnableSharedTabKernel: boolean = true;

    /**
     * Registers a browser `SharedWorker` factory (called at app bootstrap, e.g. in `MJExplorer` with
     * `() => new SharedWorker(new URL('./shared-tab-kernel.worker', import.meta.url), { type: 'module' })`)
     * so Angular's bundler compiles the worker natively without leaking worker URLs into `@memberjunction/graphql-dataprovider`.
     */
    public static SetSharedWorkerFactory(factory: SharedWorkerFactory | null): void {
        GraphQLDataProvider._sharedWorkerFactory = factory;
    }

    /**
     * Returns the currently registered browser `SharedWorker` factory, if any.
     */
    public static GetSharedWorkerFactory(): SharedWorkerFactory | null {
        return GraphQLDataProvider._sharedWorkerFactory;
    }

    /**
     * Enables or disables multi-tab cache invalidation multiplexing across tabs.
     * When true (default) and Web Locks + BroadcastChannel/SharedWorker are supported,
     * tabs coordinate to elect a single leader tab that maintains the WebSocket subscription
     * and relays invalidations to follower tabs.
     */
    public static EnableMultiTabInvalidationMultiplexing: boolean = true;

    /**
     * Injects a test or custom browser environment for multi-tab cache invalidation multiplexing.
     * Allows deterministic simulation of Web Locks and BroadcastChannel in tests.
     */
    public SetTabInvalidationMultiplexerEnvironment(env: TabMultiplexerEnvironment | null): void {
        this._tabMuxEnv = env;
    }

    /**
     * Injects a test or custom Shared Tab Kernel environment (`CreateKernelPort` / `CreateKernelWorker` /
     * fallback `BroadcastChannel` + `Locks`) and starts/reconfigures the kernel when already configured.
     */
    public SetSharedTabKernelEnvironment(env: SharedTabKernelEnvironment | null): void {
        this._sharedTabKernelEnv = env;
    }

    /**
     * Gets the active Shared Tab Kernel client, if initialized.
     */
    public get SharedTabKernel(): SharedTabKernelClient | null {
        return this._sharedTabKernel;
    }

    /**
     * Queries live runtime metrics from the SharedWorker kernel host (returns `null` in fallback or non-kernel mode).
     */
    public async GetSharedTabKernelStats(): Promise<SharedTabKernelStats | null> {
        if (!this._sharedTabKernel) {
            return null;
        }
        return this._sharedTabKernel.GetKernelStats();
    }

    /**
     * Gets the active multi-tab invalidation multiplexer, if initialized.
     */
    public get TabInvalidationMultiplexer(): ClientTabInvalidationMultiplexer | null {
        return this._sharedTabKernel ?? this._tabInvalidationMultiplexer;
    }

    /**
     * Latest monotonic cache invalidation sequence number observed from the server.
     */
    public get LastCacheInvalidationSequence(): number {
        return this._lastCacheInvalidationSequence;
    }

    /**
     * Server process ID (`X-MJ-Server-ID`) associated with {@link LastCacheInvalidationSequence}.
     */
    public get LastCacheServerProcessId(): string | null {
        return this._lastCacheServerProcessId;
    }

    /**
     * Inspects `X-MJ-Cache-Seq` and `X-MJ-Server-ID` HTTP response headers returned by MJServer.
     */
    private inspectResponseCacheHeaders(response: unknown): void {
        if (!response || typeof response !== 'object' || response instanceof Error) {
            return;
        }
        const headers = (response as { headers?: { get?: (name: string) => string | null } }).headers;
        if (!headers || typeof headers.get !== 'function') {
            return;
        }
        const seqHeader = headers.get('x-mj-cache-seq');
        const serverIdHeader = headers.get('x-mj-server-id');
        if (seqHeader !== null && seqHeader !== undefined) {
            const parsedSeq = parseInt(seqHeader, 10);
            if (!Number.isNaN(parsedSeq) && parsedSeq >= 0) {
                this.ProcessServerCacheSequenceHeader(parsedSeq, serverIdHeader);
            }
        }
    }

    /**
     * Resets the client-side cache invalidation sequence watermarks and server process ID.
     * Useful when reconnecting to a new server endpoint or resetting state in tests.
     */
    public ResetCacheSequenceState(): void {
        this.cancelDatasetStatusChecks();
        this._lastCacheInvalidationSequence = 0;
        this._lastCacheServerProcessId = null;
        this._catchUpInFlight = null;
        if (this._sharedTabKernel) {
            void this._sharedTabKernel.Dispose();
            this._sharedTabKernel = null;
            this._sharedTabKernelScopeKey = null;
        }
        if (this._tabInvalidationMultiplexer) {
            void this._tabInvalidationMultiplexer.Dispose();
            this._tabInvalidationMultiplexer = null;
        }
    }

    /**
     * Processes a server cache invalidation sequence number and server process ID observed
     * from an `X-MJ-Cache-Seq` / `X-MJ-Server-ID` HTTP header. When a sequence gap is detected
     * on the same server process, triggers {@link CatchUpCacheInvalidations} in the background.
     */
    public ProcessServerCacheSequenceHeader(
        serverSequence: number,
        serverProcessId?: string | null
    ): void {
        if (serverProcessId && this._lastCacheServerProcessId && this._lastCacheServerProcessId !== serverProcessId) {
            // Server process changed (restart or different replica): adopt the new baseline
            this._lastCacheServerProcessId = serverProcessId;
            this._lastCacheInvalidationSequence = serverSequence;
            return;
        }
        if (serverProcessId && !this._lastCacheServerProcessId) {
            this._lastCacheServerProcessId = serverProcessId;
        }
        if (this._lastCacheInvalidationSequence === 0) {
            this._lastCacheInvalidationSequence = serverSequence;
            return;
        }
        if (serverSequence > this._lastCacheInvalidationSequence) {
            const mux = this.TabInvalidationMultiplexer;
            if (mux && !mux.IsLeader) {
                void mux.RequestCatchUp(
                    serverSequence,
                    serverProcessId ?? this._lastCacheServerProcessId
                );
            } else {
                void this.CatchUpCacheInvalidations(this._lastCacheInvalidationSequence);
            }
        }
    }

    /**
     * Queries `GetCacheInvalidationsSince` on the server to replay any cache invalidation events
     * missed between `sinceSequence` and the server's current sequence number.
     *
     * @returns `true` if the delta was replayed cleanly, or `false` if the server indicated
     *          `RequiresFullRefresh = true` (e.g., sequence fell off the ring buffer).
     */
    public async CatchUpCacheInvalidations(sinceSequence?: number): Promise<boolean> {
        if (this._catchUpInFlight) {
            return this._catchUpInFlight;
        }
        const targetSince = sinceSequence ?? this._lastCacheInvalidationSequence;
        const promise = this.performCacheInvalidationCatchUp(targetSince);
        this._catchUpInFlight = promise;
        try {
            return await promise;
        } finally {
            this._catchUpInFlight = null;
        }
    }

    private async executeCacheInvalidationCatchUpQuery(sinceSequence: number): Promise<SharedTabKernelCatchUpPayload> {
        if (!this._client) {
            return {
                Success: false,
                CurrentSequence: this._lastCacheInvalidationSequence,
                ServerProcessId: this._lastCacheServerProcessId,
                RequiresFullRefresh: false,
                Events: [],
            };
        }
        const query = gql`
            query GetCacheInvalidationsSince($sinceSequence: Int!) {
                GetCacheInvalidationsSince(sinceSequence: $sinceSequence) {
                    RequiresFullRefresh
                    CurrentSequence
                    ServerProcessID
                    Events {
                        EntityName
                        PrimaryKeyValues
                        Action
                        SourceServerID
                        Timestamp
                        OriginSessionID
                        RecordData
                        Sequence
                    }
                }
            }
        `;
        try {
            const response = await this._client.request<{
                GetCacheInvalidationsSince?: {
                    RequiresFullRefresh: boolean;
                    CurrentSequence: number;
                    ServerProcessID: string;
                    Events: Array<{
                        EntityName: string;
                        PrimaryKeyValues: string | null;
                        Action: string;
                        SourceServerID: string;
                        Timestamp: string;
                        OriginSessionID?: string;
                        RecordData?: string;
                        Sequence?: number;
                    }>;
                };
            }>(query, { sinceSequence });
            const catchUp = response?.GetCacheInvalidationsSince;
            if (!catchUp) {
                return {
                    Success: false,
                    CurrentSequence: this._lastCacheInvalidationSequence,
                    ServerProcessId: this._lastCacheServerProcessId,
                    RequiresFullRefresh: false,
                    Events: [],
                };
            }
            return {
                Success: true,
                CurrentSequence: catchUp.CurrentSequence,
                ServerProcessId: catchUp.ServerProcessID,
                RequiresFullRefresh: catchUp.RequiresFullRefresh,
                Events: catchUp.Events,
            };
        } catch (err) {
            if (GraphQLDataProvider.VerboseCacheInvalidationLogging) {
                console.warn('[GraphQLDataProvider] CatchUpCacheInvalidations failed:', err);
            }
            return {
                Success: false,
                CurrentSequence: this._lastCacheInvalidationSequence,
                ServerProcessId: this._lastCacheServerProcessId,
                RequiresFullRefresh: false,
                Events: [],
            };
        }
    }

    private async performCacheInvalidationCatchUp(sinceSequence: number): Promise<boolean> {
        const catchUp = await this.executeCacheInvalidationCatchUpQuery(sinceSequence);
        if (!catchUp.Success) {
            return false;
        }
        this._lastCacheServerProcessId = catchUp.ServerProcessId;
        if (catchUp.CurrentSequence > this._lastCacheInvalidationSequence) {
            this._lastCacheInvalidationSequence = catchUp.CurrentSequence;
        }
        if (catchUp.RequiresFullRefresh) {
            this.markAllRecordNamesStale();
            if (this._tabInvalidationMultiplexer?.IsLeader) {
                this._tabInvalidationMultiplexer.PublishWatermarkSync(
                    catchUp.CurrentSequence,
                    catchUp.ServerProcessId,
                    true
                );
            }
            return false;
        }
        for (const event of catchUp.Events) {
            this.dispatchCacheInvalidationEvent(event);
            if (this._tabInvalidationMultiplexer?.IsLeader) {
                this._tabInvalidationMultiplexer.PublishInvalidationToFollowers(event, this._lastCacheServerProcessId);
            }
        }
        if (this._tabInvalidationMultiplexer?.IsLeader) {
            this._tabInvalidationMultiplexer.PublishWatermarkSync(
                catchUp.CurrentSequence,
                catchUp.ServerProcessId,
                false
            );
        }
        return true;
    }

    /**
     * A leader tab's watermark broadcast, applied by a follower: adopt the server process and the
     * newer sequence, and when the leader could not replay what was missed, mark every cached
     * record name stale and catch up.
     */
    private applyWatermarkSync(sequence: number, serverProcessId: string | null, requiresFullRefresh: boolean): void {
        if (serverProcessId) {
            this._lastCacheServerProcessId = serverProcessId;
        }
        if (sequence > this._lastCacheInvalidationSequence) {
            this._lastCacheInvalidationSequence = sequence;
        }
        if (requiresFullRefresh) {
            this.markAllRecordNamesStale();
            void this.CatchUpCacheInvalidations(this._lastCacheInvalidationSequence);
        }
    }

    /**
     * The socket reconnected: anything published while it was down was dropped, so every cached
     * record name is marked stale before the reconnect is announced to listeners.
     */
    private onSocketReconnected(): void {
        this.markAllRecordNamesStale();
        this._socketReconnectedSubject.next();
    }

    private dispatchCacheInvalidationEvent(event: CacheInvalidationEventData): void {
        if (typeof event.Sequence === 'number' && event.Sequence > this._lastCacheInvalidationSequence) {
            this._lastCacheInvalidationSequence = event.Sequence;
        }

        // Skip events that originated from this browser session — we already
        // handled the cache update locally via the BaseEntity.Save()/Delete() event.
        if (event.OriginSessionID && (UUIDsEqual(event.OriginSessionID, this.sessionId) || event.OriginSessionID === this.sessionId)) {
            if (GraphQLDataProvider.VerboseCacheInvalidationLogging) {
                console.debug(`[GraphQLDataProvider] Skipping self-originated cache invalidation for "${event.EntityName}" (action: ${event.Action})`);
            }
            return;
        }

        if (GraphQLDataProvider.VerboseCacheInvalidationLogging) {
            console.debug(`[GraphQLDataProvider] Cache invalidation received: ${event.Action} for "${event.EntityName}" from server ${event.SourceServerID?.substring(0, 8) || 'unknown'}`);
        }

        // Raise a MJGlobal event so BaseEngine instances can react
        const baseEntityEvent: BaseEntityEvent = {
            type: 'remote-invalidate',
            entityName: event.EntityName,
            baseEntity: null,
            // Attach the publishing provider so multi-provider client setups can resolve
            // entity metadata against the correct server (instead of the global default).
            provider: this,
            payload: {
                primaryKeyValues: event.PrimaryKeyValues,
                action: event.Action,
                sourceServerId: event.SourceServerID,
                timestamp: event.Timestamp,
                recordData: event.RecordData,
            },
        };

        MJGlobal.Instance.RaiseEvent({
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: baseEntityEvent,
            component: this,
        });
    }

    /**
     * Subscribe to client tool requests for a specific agent session.
     * The returned Observable emits ClientToolRequestNotification objects
     * when the server-side agent wants to invoke a browser-side tool.
     *
     * @param sessionId - The agent session ID to filter requests for
     * @returns Observable that emits tool request notifications
     */
    public ClientToolRequests(sessionId: string): Observable<Record<string, unknown>> {
        const query = `
            subscription ClientToolRequest($sessionID: String!) {
                ClientToolRequest(sessionID: $sessionID) {
                    AgentRunID
                    SessionID
                    RequestID
                    ToolName
                    Params
                    TimeoutMs
                    Description
                }
            }
        `;
        return this.Subscribe(query, { sessionID: sessionId });
    }

    private _shouldSubscribeCacheInvalidation = false;

    /**
     * Tabs with the same scope key share one token. Until `CurrentUser` loads, the key uses the
     * token's issuer and subject so that two users never share a scope.
     */
    private computeSharedTabKernelScopeKey(): string {
        const wsOrHttpUrl = this.ConfigData?.WSURL || this.ConfigData?.URL || 'default';
        return `${wsOrHttpUrl}|${this.CurrentUser?.ID ?? this.computeAnonymousScopeId()}`;
    }

    private computeAnonymousScopeId(): string {
        const identity = GetJwtIdentityKey(this.ConfigData?.Token ?? '');
        return identity ? `anon:${identity}` : 'anon';
    }

    private shouldUseSharedTabKernel(): boolean {
        return (
            GraphQLDataProvider.EnableSharedTabKernel &&
            GraphQLDataProvider.EnableMultiTabInvalidationMultiplexing &&
            (this._sharedTabKernelEnv !== null || GraphQLDataProvider._sharedWorkerFactory !== null)
        );
    }

    /**
     * Initializes or upgrades the {@link SharedTabKernelClient} when a worker factory or test
     * kernel environment is registered. Re-keys seamlessly when `CurrentUser` resolves.
     */
    private initOrUpdateSharedTabKernel(): void {
        if (!this.shouldUseSharedTabKernel() || !this.ConfigData) {
            return;
        }
        const scopeKey = this.computeSharedTabKernelScopeKey();
        if (this._sharedTabKernel && !this._sharedTabKernel.IsDisposed && this._sharedTabKernelScopeKey === scopeKey) {
            return;
        }

        const replacesKernel = this._sharedTabKernel !== null;
        if (this._sharedTabKernel) {
            this.closeCacheInvalidationSubscription();
            void this._sharedTabKernel.Dispose();
            this._sharedTabKernel = null;
            this._sharedTabKernelScopeKey = null;
        }

        const kernel = new SharedTabKernelClient({
            ScopeKey: scopeKey,
            SessionId: this._sessionId || uuidv4(),
            WsUrl: this.ConfigData.WSURL || '',
            GraphQLUrl: this.ConfigData.URL || '',
            Token: this.ConfigData.Token || '',
            MJAPIKey: this.ConfigData.MJAPIKey,
            UserAPIKey: this.ConfigData.UserAPIKey,
            CanRefreshToken: Boolean(this.ConfigData.Data?.RefreshTokenFunction),
            Environment: this._sharedTabKernelEnv ?? undefined,
            WorkerFactory: GraphQLDataProvider._sharedWorkerFactory,
            OnTokenSynced: (newToken: string) => {
                this.applySyncedAuthToken(newToken);
            },
            OnRefreshTokenRequested: () => this.executeLocalRefreshTokenFn(),
            OnSocketStateChanged: (state: SocketConnectionState, reconnected: boolean) => {
                this._socketStateSubject.next(state);
                if (reconnected) {
                    this.onSocketReconnected();
                }
            },
            OnAuthError: (err: Error) => {
                this.notifyAuthenticationError(err);
            },
            OnPerformDelegateCatchUp: (sinceSequence: number) =>
                this.executeCacheInvalidationCatchUpQuery(sinceSequence),
            OnRemoteMutationNotice: (entityNames?: readonly string[]) => {
                super.InvalidateRunViewDedupCache(entityNames);
            },
            Callbacks: {
                OnBecomeLeader: async () => {
                    if (this._shouldSubscribeCacheInvalidation) {
                        this.openCacheInvalidationSubscription();
                        if (this._lastCacheInvalidationSequence > 0) {
                            await this.CatchUpCacheInvalidations(this._lastCacheInvalidationSequence);
                        }
                    }
                },
                OnLoseLeadership: () => {
                    this.closeCacheInvalidationSubscription();
                },
                OnRemoteInvalidation: (event: CacheInvalidationEventData, serverProcessId: string | null) => {
                    if (serverProcessId) {
                        this._lastCacheServerProcessId = serverProcessId;
                    }
                    this.dispatchCacheInvalidationEvent(event);
                },
                OnPerformCatchUp: async (_targetSeq: number, _srvProcId: string | null) => {
                    return this.CatchUpCacheInvalidations(this._lastCacheInvalidationSequence);
                },
                GetCurrentSequence: () => this._lastCacheInvalidationSequence,
                GetServerProcessId: () => this._lastCacheServerProcessId,
                OnWatermarkSync: (sequence: number, serverProcessId: string | null, requiresFullRefresh: boolean) =>
                    this.applyWatermarkSync(sequence, serverProcessId, requiresFullRefresh),
            },
        });

        this._sharedTabKernel = kernel;
        this._sharedTabKernelScopeKey = scopeKey;
        this.ExecuteInBackgroundScope(() => kernel.Start());
        if (replacesKernel && this._shouldSubscribeCacheInvalidation) {
            this.SubscribeToCacheInvalidation();
        }
    }

    private openKernelCacheInvalidationSubscription(kernel: SharedTabKernelClient): void {
        if (this._cacheInvalidationSubscription || !this.ConfigData?.WSURL || kernel.IsDisposed) {
            return;
        }

        const CACHE_INVALIDATION_SUB = gql`subscription CacheInvalidation {
            cacheInvalidation {
                EntityName
                PrimaryKeyValues
                Action
                SourceServerID
                Timestamp
                OriginSessionID
                RecordData
                Sequence
            }
        }`;

        this._activeSubscriptionCount++;
        const sub = kernel.Subscribe(
            'cache_invalidation',
            'cache_invalidation',
            CACHE_INVALIDATION_SUB
        ).subscribe({
            next: (rawData: unknown) => {
                const event = (rawData as { cacheInvalidation?: CacheInvalidationEventData } | null | undefined)?.cacheInvalidation;
                if (event) {
                    this.dispatchCacheInvalidationEvent(event);
                }
            },
            error: (error: unknown) => {
                console.error('[GraphQLDataProvider] Kernel cache invalidation subscription error:', error);
                this._cacheInvalidationSubscription = null;
            },
            complete: () => {
                this._cacheInvalidationSubscription = null;
            },
        });

        this._cacheInvalidationSubscription = new Subscription(() => {
            this._activeSubscriptionCount = Math.max(0, this._activeSubscriptionCount - 1);
            sub.unsubscribe();
        });
    }

    public SubscribeToCacheInvalidation(): void {
        this._shouldSubscribeCacheInvalidation = true;
        if (this._cacheInvalidationSubscription || this._tabInvalidationMultiplexer) {
            return; // Already subscribed or legacy multiplexing active
        }

        if (!this.ConfigData?.WSURL) {
            return; // No WebSocket URL configured, skip
        }

        if (this.shouldUseSharedTabKernel()) {
            this.initOrUpdateSharedTabKernel();
            const kernel = this._sharedTabKernel;
            if (kernel && !kernel.IsDisposed) {
                void kernel.WaitUntilReady().then((connected) => {
                    if (!this._shouldSubscribeCacheInvalidation || kernel.IsDisposed || this._cacheInvalidationSubscription) {
                        return;
                    }
                    if (connected && kernel.IsKernelConnected) {
                        this.openKernelCacheInvalidationSubscription(kernel);
                    } else if (ClientTabInvalidationMultiplexer.IsSupported(this._sharedTabKernelEnv)) {
                        if (kernel.IsLeader) {
                            this.openCacheInvalidationSubscription();
                        }
                    } else {
                        this.openCacheInvalidationSubscription();
                    }
                });
                return;
            }
        }

        if (GraphQLDataProvider.EnableMultiTabInvalidationMultiplexing &&
            ClientTabInvalidationMultiplexer.IsSupported(this._tabMuxEnv)) {
            const userId = this.CurrentUser?.ID ?? 'anon';
            const scopeKey = `${this.ConfigData.WSURL}|${userId}`;
            this._tabInvalidationMultiplexer = new ClientTabInvalidationMultiplexer({
                ScopeKey: scopeKey,
                Environment: this._tabMuxEnv,
                Callbacks: {
                    OnBecomeLeader: async () => {
                        this.openCacheInvalidationSubscription();
                        if (this._lastCacheInvalidationSequence > 0) {
                            await this.CatchUpCacheInvalidations(this._lastCacheInvalidationSequence);
                        }
                    },
                    OnLoseLeadership: () => {
                        this.closeCacheInvalidationSubscription();
                    },
                    OnRemoteInvalidation: (event: CacheInvalidationEventData, serverProcessId: string | null) => {
                        if (serverProcessId) {
                            this._lastCacheServerProcessId = serverProcessId;
                        }
                        this.dispatchCacheInvalidationEvent(event);
                    },
                    OnPerformCatchUp: async (_targetSeq: number, _srvProcId: string | null) => {
                        return this.CatchUpCacheInvalidations(this._lastCacheInvalidationSequence);
                    },
                    GetCurrentSequence: () => this._lastCacheInvalidationSequence,
                    GetServerProcessId: () => this._lastCacheServerProcessId,
                    OnWatermarkSync: (sequence: number, serverProcessId: string | null, requiresFullRefresh: boolean) =>
                        this.applyWatermarkSync(sequence, serverProcessId, requiresFullRefresh),
                },
            });
            const mux = this._tabInvalidationMultiplexer;
            this.ExecuteInBackgroundScope(() => mux.Start());
            return;
        }

        this.openCacheInvalidationSubscription();
    }

    private openCacheInvalidationSubscription(): void {
        if (this._cacheInvalidationSubscription) {
            return;
        }
        if (!this.ConfigData?.WSURL) {
            return;
        }

        const CACHE_INVALIDATION_SUB = gql`subscription CacheInvalidation {
            cacheInvalidation {
                EntityName
                PrimaryKeyValues
                Action
                SourceServerID
                Timestamp
                OriginSessionID
                RecordData
                Sequence
            }
        }`;

        const observable = this.Subscribe(CACHE_INVALIDATION_SUB);

        this._cacheInvalidationSubscription = observable.subscribe({
            next: (data: Record<string, CacheInvalidationEventData>) => {
                const event = data?.cacheInvalidation;
                if (!event) return;
                this.dispatchCacheInvalidationEvent(event);
                if (this._tabInvalidationMultiplexer?.IsLeader) {
                    this._tabInvalidationMultiplexer.PublishInvalidationToFollowers(event, this._lastCacheServerProcessId);
                }
            },
            error: (error: unknown) => {
                console.error('[GraphQLDataProvider] Cache invalidation subscription error:', error);
                // Clear the subscription so it can be re-established
                this._cacheInvalidationSubscription = null;
            },
            complete: () => {
                LogStatusEx({ message: '[GraphQLDataProvider] Cache invalidation subscription completed, will re-establish on next WebSocket creation', verboseOnly: true });
                this._cacheInvalidationSubscription = null;
            },
        });
    }

    private closeCacheInvalidationSubscription(): void {
        if (this._cacheInvalidationSubscription) {
            this._cacheInvalidationSubscription.unsubscribe();
            this._cacheInvalidationSubscription = null;
        }
    }

    /**
     * Minimum client-side coalescing window after a metadata member write, in milliseconds.
     * See {@link MetadataMemberRefreshDelayMs} for why this is tens of seconds and jittered.
     */
    public static ClientMemberRefreshWindowMinMs: number = 15_000;

    /**
     * Random jitter added on top of {@link ClientMemberRefreshWindowMinMs} each time the window
     * is armed, so the fleet of connected browsers never runs its checks in the same instant.
     */
    public static ClientMemberRefreshWindowJitterMs: number = 30_000;

    /**
     * The client's window is long and RANDOMIZED where the server's is a short debounce,
     * because the economics are inverted. MJ_Metadata's members are not only permission
     * entities — they include entities ordinary users and agents write routinely
     * (`MJ: Dashboards`, `MJ: Queries` and its children, `MJ: Libraries`), and the server
     * broadcasts every save to every connected browser. With the server-style 500ms window,
     * one dashboard save would make EVERY session run a staleness check and — since the member
     * table's timestamp genuinely moved — re-pull the multi-megabyte metadata graph, all
     * within the same half-second: at 200 sessions, gigabytes of egress per routine save.
     * A window of 15–45s (uniform jitter per arming) caps each browser at one status check and
     * at most one pull per window regardless of org-wide write rate, and spreads those pulls
     * so they cannot stampede the server. Client metadata freshness is a UX nicety, not an
     * enforcement surface — the server enforces from its OWN metadata on its unchanged ~1–2s
     * path, so a browser rendering a just-revoked column for up to a window is display-only
     * (the wire strips it regardless).
     */
    protected get MetadataMemberRefreshDelayMs(): number {
        return GraphQLDataProvider.ClientMemberRefreshWindowMinMs
            + Math.random() * GraphQLDataProvider.ClientMemberRefreshWindowJitterMs;
    }

    /**
     * Coalesce instead of debounce: with a window this long, re-arming on every event would let
     * steady org-wide write activity postpone the refresh forever. Joining the armed window
     * guarantees at most one refresh per window at any write rate.
     */
    protected get MetadataMemberRefreshRearmsOnNewEvents(): boolean {
        return false;
    }

    /**
     * How this client refreshes after one of the entities its metadata is built from changes
     * (see ProviderBase.handleMetadataMemberEntityEvent — membership comes from the MJ_Metadata
     * dataset definition, not a list). A browser must not re-pull the full metadata graph on
     * every such write, so instead of the base class's hard Refresh this runs the staleness
     * check: `RefreshIfNeeded` compares server timestamps and refetches only when genuinely
     * stale, so a spurious event costs one cheap status round-trip. The check-interval throttle
     * is bypassed because by the time the coalescing window fires, the caller holds positive
     * evidence at least one member entity was written since the window was armed — the throttle
     * would otherwise silently drop it. Volume is governed by the window above, not the
     * throttle.
     */
    protected async RefreshAfterMetadataMemberChange(): Promise<boolean> {
        return this.RefreshIfNeeded(undefined, true);
    }

    /**
     * Unsubscribes from cache invalidation events. Called during cleanup/logout.
     */
    public UnsubscribeFromCacheInvalidation(): void {
        this._shouldSubscribeCacheInvalidation = false;
        this.cancelDatasetStatusChecks();
        this.CancelPendingMetadataMemberRefresh();
        if (this._sharedTabKernel) {
            void this._sharedTabKernel.Dispose();
            this._sharedTabKernel = null;
            this._sharedTabKernelScopeKey = null;
        }
        if (this._tabInvalidationMultiplexer) {
            void this._tabInvalidationMultiplexer.Dispose();
            this._tabInvalidationMultiplexer = null;
        }
        this.closeCacheInvalidationSubscription();
    }

    /**************************************************************************
     * IS-A Child Entity Discovery
     *
     * Discovers which IS-A child entity, if any, has a record with the given
     * primary key. Calls the server-side FindISAChildEntity GraphQL query
     * which executes a single UNION ALL for efficiency.
     **************************************************************************/

    /**
     * Discovers which IS-A child entity has a record matching the given PK.
     * Calls the server-side FindISAChildEntity resolver via GraphQL.
     *
     * @param entityInfo The parent entity to check children for
     * @param recordPKValue The primary key value to search for in child tables
     * @param contextUser Optional context user (unused on client, present for interface parity)
     * @returns The child entity name if found, or null if no child record exists
     */
    public async FindISAChildEntity(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string } | null> {
        if (!entityInfo.IsParentType) return null;

        const gql = `query FindISAChildEntity($EntityName: String!, $RecordID: String!) {
            FindISAChildEntity(EntityName: $EntityName, RecordID: $RecordID) {
                Success
                ChildEntityName
                ErrorMessage
            }
        }`;

        try {
            const result = await this.ExecuteGQL(gql, {
                EntityName: entityInfo.Name,
                RecordID: recordPKValue
            });

            if (result?.FindISAChildEntity?.Success && result.FindISAChildEntity.ChildEntityName) {
                return { ChildEntityName: result.FindISAChildEntity.ChildEntityName };
            }
            return null;
        }
        catch (e) {
            LogError(`FindISAChildEntity failed for ${entityInfo.Name}: ${e}`);
            return null;
        }
    }

    /**
     * Discovers ALL IS-A child entities that have records matching the given PK.
     * Used for overlapping subtype parents (AllowMultipleSubtypes = true).
     * Calls the server-side FindISAChildEntities resolver via GraphQL.
     *
     * @param entityInfo The parent entity to check children for
     * @param recordPKValue The primary key value to search for in child tables
     * @param contextUser Optional context user (unused on client, present for interface parity)
     * @returns Array of child entity names found (empty if none)
     */
    public async FindISAChildEntities(
        entityInfo: EntityInfo,
        recordPKValue: string,
        contextUser?: UserInfo
    ): Promise<{ ChildEntityName: string }[]> {
        if (!entityInfo.IsParentType) return [];

        const gql = `query FindISAChildEntities($EntityName: String!, $RecordID: String!) {
            FindISAChildEntities(EntityName: $EntityName, RecordID: $RecordID) {
                Success
                ChildEntityNames
                ErrorMessage
            }
        }`;

        try {
            const result = await this.ExecuteGQL(gql, {
                EntityName: entityInfo.Name,
                RecordID: recordPKValue
            });

            if (result?.FindISAChildEntities?.Success && result.FindISAChildEntities.ChildEntityNames) {
                return result.FindISAChildEntities.ChildEntityNames.map(
                    (name: string) => ({ ChildEntityName: name })
                );
            }
            return [];
        }
        catch (e) {
            LogError(`FindISAChildEntities failed for ${entityInfo.Name}: ${e}`);
            return [];
        }
    }
}

