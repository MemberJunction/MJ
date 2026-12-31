/**
 * @fileoverview Metadata cache for `MJ: Remote Operations` rows — the `@RegisterForStartup` engine
 * consulted by the central Remote Operation dispatcher (`DispatchRemoteOperationInProcess`) to gate
 * dispatch on status, AI code approval, exposure tier, operator overrides, scopes, rate limits,
 * payload caps, timeouts, and contract fingerprints.
 *
 * **Per-provider isolation:** callers operating against a non-default database provider (multi-tenant
 * or multi-database servers, or unit tests passing isolated mock providers) get a dedicated
 * provider-scoped store via {@link RemoteOperationEngineBase.ForProvider} keyed strictly by provider
 * object identity (`WeakMap`), eliminating cross-provider state bleed and cross-server database-name
 * collisions while keeping {@link RemoteOperationEngineBase.Instance} fast and entity-event-synced
 * for the default host provider.
 *
 * @module @memberjunction/core-entities
 */
import {
    BaseEngine,
    BaseEnginePropertyConfig,
    ComputeRemoteOperationContractFingerprint,
    ComputeEffectiveRemoteOpPolicy,
    EvaluateRemoteOpInvokability,
    IMetadataProvider,
    Metadata,
    RegisterForStartup,
    RemoteOpMetadataSnapshot,
    RemoteOpPrincipalClass,
    RemoteOperationGovernanceRegistry,
    ResolveRegisteredRemoteOpCodeDeclaration,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { MJRemoteOperationEntity } from '../generated/entity_subclasses';

/** Bounded freshness TTL for non-default provider catalog scopes so metadata changes never stay stale indefinitely. */
export const DEFAULT_REMOTE_OP_SCOPE_TTL_MS = 30_000; // CacheTTL: 30s bounded freshness for non-default provider scopes without entity-event listeners

/** Why an operation is not currently invokable (for a clear caller-facing rejection). */
export interface RemoteOperationInvokabilityResult {
    /** True when the operation may be dispatched. */
    Invokable: boolean;
    /** Machine-readable reason code when not invokable (e.g. `OPERATION_DISABLED`, `OPERATION_NOT_APPROVED`). */
    ResultCode?: string;
    /** Human-readable reason when not invokable. */
    Reason?: string;
}

/**
 * Isolated per-provider Remote Operation catalog store for non-default providers (distinct DB
 * connections or unit-test mock providers). Never extends `BaseSingleton` so separate providers
 * cannot overwrite each other's cached rows, uses monotonic load generations so older in-flight
 * loads can never overwrite newer refreshes, and enforces bounded TTL freshness.
 */
export class RemoteOperationCatalogScope {
    private remoteOperations: MJRemoteOperationEntity[] = [];
    private byKey: Map<string, MJRemoteOperationEntity> | null = null;
    private loaded = false;
    private lastLoadedAtMs = 0;
    private loadGeneration = 0;
    private activeLoadGeneration = 0;
    private committedGeneration = 0;
    private loadPromise: Promise<void> | null = null;
    private readonly provider: IMetadataProvider;
    private readonly ttlMs: number;

    constructor(provider: IMetadataProvider, ttlMs: number = DEFAULT_REMOTE_OP_SCOPE_TTL_MS) {
        this.provider = provider;
        this.ttlMs = ttlMs;
    }

    /** Marks the cached catalog stale and detaches any obsolete in-flight load so callers start a fresh load. */
    public Invalidate(): void {
        this.loaded = false;
        this.lastLoadedAtMs = 0;
        this.loadGeneration++;
        this.loadPromise = null;
        this.activeLoadGeneration = 0;
    }

    /** True when the scope has committed the current generation and has not exceeded its freshness TTL. */
    public get IsFresh(): boolean {
        return (
            this.loaded &&
            this.committedGeneration === this.loadGeneration &&
            Date.now() - this.lastLoadedAtMs < this.ttlMs
        );
    }

    /**
     * Loads (or refreshes) `MJ: Remote Operations` rows from this scope's provider.
     * Throws on provider query failure instead of silently caching an empty catalog, detaches
     * invalidated in-flight loads, discards superseded out-of-order responses, and guarantees
     * callers only return after a current generation has been committed.
     */
    public async Config(forceRefresh: boolean = false, contextUser?: UserInfo): Promise<void> {
        if (!forceRefresh && this.IsFresh) {
            return;
        }
        if (!forceRefresh && this.loadPromise && this.activeLoadGeneration === this.loadGeneration) {
            await this.loadPromise;
            if (this.IsFresh) {
                return;
            }
            return this.Config(false, contextUser);
        }

        const capturedGeneration = ++this.loadGeneration;
        const run = async (): Promise<void> => {
            const rv = RunView.FromMetadataProvider(this.provider);
            const result = await rv.RunView<MJRemoteOperationEntity>(
                {
                    EntityName: 'MJ: Remote Operations',
                    ResultType: 'entity_object',
                    CacheLocal: false,
                },
                contextUser,
            );
            if (!result.Success || !Array.isArray(result.Results)) {
                throw new Error(
                    `Failed to load MJ: Remote Operations catalog: ${result.ErrorMessage || 'RunView returned unsuccessful result'}`,
                );
            }
            // Discard superseded out-of-order responses so an older load can never clobber a newer refresh.
            if (capturedGeneration !== this.loadGeneration) {
                return;
            }
            this.remoteOperations = result.Results;
            this.byKey = null;
            this.loaded = true;
            this.committedGeneration = capturedGeneration;
            this.lastLoadedAtMs = Date.now();
        };

        const p = run();
        this.loadPromise = p;
        this.activeLoadGeneration = capturedGeneration;
        try {
            await p;
        } finally {
            if (this.loadPromise === p) {
                this.loadPromise = null;
                this.activeLoadGeneration = 0;
            }
        }

        // If invalidated or superseded while in flight (even if the replacement already committed
        // and subsequently expired past TTL before this obsolete load returned), await any active
        // replacement and revalidate freshness so callers never return expired or stale data.
        if (capturedGeneration !== this.loadGeneration || this.committedGeneration < this.loadGeneration) {
            if (this.loadPromise && this.activeLoadGeneration === this.loadGeneration) {
                await this.loadPromise;
            }
            if (!this.IsFresh) {
                return this.Config(false, contextUser);
            }
        }
    }

    /** All cached Remote Operation rows for this provider scope. */
    public get RemoteOperations(): MJRemoteOperationEntity[] {
        return this.remoteOperations;
    }

    /** Case-insensitive lookup by `OperationKey`. */
    public GetOperationByKey(operationKey: string): MJRemoteOperationEntity | undefined {
        if (!operationKey) {
            return undefined;
        }
        if (!this.byKey) {
            this.byKey = new Map(this.remoteOperations.map((o) => [o.OperationKey.trim().toLowerCase(), o]));
        }
        return this.byKey.get(operationKey.trim().toLowerCase());
    }

    /** Evaluates invokability (including operator kill-switch) for `operationKey`. */
    public IsInvokable(operationKey: string): RemoteOperationInvokabilityResult {
        return EvaluateRemoteOperationRowInvokability(operationKey, this.GetOperationByKey(operationKey));
    }

    /** Computes the structural contract fingerprint for `operationKey`, or `undefined` if uncataloged. */
    public GetContractFingerprint(operationKey: string): string | undefined {
        const row = this.GetOperationByKey(operationKey);
        return row ? ComputeRowContractFingerprint(row) : undefined;
    }

    /** Returns the normalized governance snapshot for `operationKey`, or `undefined` if uncataloged. */
    public GetPolicySnapshot(operationKey: string): RemoteOpMetadataSnapshot | undefined {
        const row = this.GetOperationByKey(operationKey);
        return row ? BuildRemoteOpMetadataSnapshot(row) : undefined;
    }

    /**
     * Returns all registered, active, invokable operations whose real effective exposure tier
     * (intersecting the registered class's Code Floor with metadata and operator overrides) is
     * external (`AuthenticatedExternal` or `PublicAnonymous`) and eligible for `principalClass`.
     */
    public ListExternalOperations(principalClass?: RemoteOpPrincipalClass): RemoteOpMetadataSnapshot[] {
        return CollectExternalOperationSnapshots(this.remoteOperations, principalClass);
    }
}

/**
 * Caches every `MJ: Remote Operations` row for the default host provider and provides
 * provider-isolated scopes via {@link ForProvider} for multi-provider environments.
 */
@RegisterForStartup()
export class RemoteOperationEngineBase extends BaseEngine<RemoteOperationEngineBase> {
    private _remoteOperations: MJRemoteOperationEntity[] = [];
    private _byKey: Map<string, MJRemoteOperationEntity> | null = null;
    private readonly _providerScopes = new WeakMap<IMetadataProvider, RemoteOperationCatalogScope>();

    /** The process-wide default-provider singleton. */
    public static get Instance(): RemoteOperationEngineBase {
        return super.getInstance<RemoteOperationEngineBase>();
    }

    /**
     * Returns the catalog engine or isolated provider scope for `provider`.
     * - When `provider` is omitted or strictly identical (`===`) to the default host provider, returns `Instance`.
     * - For every distinct provider object, returns a dedicated {@link RemoteOperationCatalogScope}
     *   keyed strictly by provider object identity (`WeakMap`), preventing cross-server DB-name collisions.
     */
    public static ForProvider(
        provider?: IMetadataProvider,
        ttlMs?: number,
    ): RemoteOperationEngineBase | RemoteOperationCatalogScope {
        const instance = RemoteOperationEngineBase.Instance;
        if (!provider || isDefaultProvider(provider)) {
            return instance;
        }
        let scoped = instance._providerScopes.get(provider);
        if (!scoped) {
            scoped = new RemoteOperationCatalogScope(provider, ttlMs);
            instance._providerScopes.set(provider, scoped);
        }
        return scoped;
    }

    /** Loads (or refreshes) the cached Remote Operation rows for the default or supplied provider. */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (provider && !isDefaultProvider(provider)) {
            const scoped = RemoteOperationEngineBase.ForProvider(provider);
            if (scoped !== this) {
                await scoped.Config(Boolean(forceRefresh), contextUser);
                return;
            }
        }
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            {
                PropertyName: '_remoteOperations',
                EntityName: 'MJ: Remote Operations',
                CacheLocal: true,
            },
        ];
        this._byKey = null; // invalidate the key index; rebuilt lazily after (re)load
        await this.Load(configs, provider, forceRefresh, contextUser);
    }

    /** All cached Remote Operation rows for the default provider. */
    public get RemoteOperations(): MJRemoteOperationEntity[] {
        return this._remoteOperations;
    }

    /** Case-insensitive lookup of an operation row by its `OperationKey` (`undefined` if there is no row). */
    public GetOperationByKey(operationKey: string): MJRemoteOperationEntity | undefined {
        if (!operationKey) {
            return undefined;
        }
        if (!this._byKey) {
            this._byKey = new Map(this._remoteOperations.map((o) => [o.OperationKey.trim().toLowerCase(), o]));
        }
        return this._byKey.get(operationKey.trim().toLowerCase());
    }

    /**
     * Decides whether the operation key may be dispatched, from its metadata row.
     * Uses the single shared {@link EvaluateRemoteOpInvokability} predicate from `@memberjunction/core`.
     */
    public IsInvokable(operationKey: string): RemoteOperationInvokabilityResult {
        return EvaluateRemoteOperationRowInvokability(operationKey, this.GetOperationByKey(operationKey));
    }

    /**
     * Computes the structural contract fingerprint for the cached `MJ: Remote Operations` row
     * matching `operationKey`, or returns `undefined` if no metadata row exists.
     */
    public GetContractFingerprint(operationKey: string): string | undefined {
        const row = this.GetOperationByKey(operationKey);
        return row ? ComputeRowContractFingerprint(row) : undefined;
    }

    /** Returns the normalized governance snapshot for `operationKey`, or `undefined` if uncataloged. */
    public GetPolicySnapshot(operationKey: string): RemoteOpMetadataSnapshot | undefined {
        const row = this.GetOperationByKey(operationKey);
        return row ? BuildRemoteOpMetadataSnapshot(row) : undefined;
    }

    /**
     * Returns all registered, active, invokable operations whose real effective exposure tier is
     * external (`AuthenticatedExternal` or `PublicAnonymous`) and eligible for `principalClass`.
     */
    public ListExternalOperations(principalClass?: RemoteOpPrincipalClass): RemoteOpMetadataSnapshot[] {
        return CollectExternalOperationSnapshots(this._remoteOperations, principalClass);
    }
}

/** Evaluates invokability for a single metadata row (or uncataloged code-only op) via the shared core predicate. */
export function EvaluateRemoteOperationRowInvokability(
    operationKey: string,
    row: MJRemoteOperationEntity | undefined,
): RemoteOperationInvokabilityResult {
    const snapshot = row ? BuildRemoteOpMetadataSnapshot(row) : undefined;
    const evaluated = EvaluateRemoteOpInvokability(operationKey, snapshot);
    return {
        Invokable: evaluated.Invokable,
        ResultCode: evaluated.UnavailableResultCode,
        Reason: evaluated.UnavailableReason,
    };
}

/** Builds a `RemoteOpMetadataSnapshot` from an `MJRemoteOperationEntity` row. */
export function BuildRemoteOpMetadataSnapshot(row: MJRemoteOperationEntity): RemoteOpMetadataSnapshot {
    return {
        OperationKey: row.OperationKey,
        Status: row.Status,
        GenerationType: row.GenerationType,
        CodeApprovalStatus: row.CodeApprovalStatus,
        RequiredScope: row.RequiredScope,
        RequiresSystemUser: row.RequiresSystemUser,
        ContractFingerprint: ComputeRowContractFingerprint(row),
        ExposureTier: row.ExposureTier,
        ApplicationID: row.ApplicationID,
        AuthorizationID: row.AuthorizationID,
        AllowedPrincipalClasses: row.AllowedPrincipalClasses,
        SideEffectClass: row.SideEffectClass,
        MaxCallsPerMinute: row.MaxCallsPerMinute,
        MaxInputBytes: row.MaxInputBytes,
        DefaultAuditLevel: row.DefaultAuditLevel,
        TimeoutMS: row.TimeoutMS,
        MaxConcurrency: row.MaxConcurrency,
        CacheTTLSeconds: row.CacheTTLSeconds,
        OperatorExposureOverride: row.OperatorExposureOverride,
        OperatorIsInvokableOverride: row.OperatorIsInvokableOverride,
        OperatorMaxCallsPerMinuteOverride: row.OperatorMaxCallsPerMinuteOverride,
    };
}

function ComputeRowContractFingerprint(row: MJRemoteOperationEntity): string {
    return ComputeRemoteOperationContractFingerprint({
        OperationKey: row.OperationKey,
        ExecutionMode: row.ExecutionMode,
        InputTypeName: row.InputTypeName,
        InputTypeDefinition: row.InputTypeDefinition,
        InputTypeIsArray: row.InputTypeIsArray,
        OutputTypeName: row.OutputTypeName,
        OutputTypeDefinition: row.OutputTypeDefinition,
        OutputTypeIsArray: row.OutputTypeIsArray,
    });
}

function CollectExternalOperationSnapshots(
    rows: ReadonlyArray<MJRemoteOperationEntity>,
    principalClass?: RemoteOpPrincipalClass,
): RemoteOpMetadataSnapshot[] {
    const out: RemoteOpMetadataSnapshot[] = [];
    for (const row of rows) {
        // Resolve the real registered class's Code Floor declaration so discovery can never
        // advertise an unregistered operation or an operation whose code locks ExposureTier='Internal'.
        const realCodeDecl = ResolveRegisteredRemoteOpCodeDeclaration(row.OperationKey);
        if (!realCodeDecl) {
            continue;
        }
        const snapshot = BuildRemoteOpMetadataSnapshot(row);
        const effective = ComputeEffectiveRemoteOpPolicy(realCodeDecl, snapshot);
        if (!effective.Invokable || effective.ExposureTier === 'Internal') {
            continue;
        }
        if (principalClass) {
            if (principalClass === 'PublicAnonymous' && effective.ExposureTier !== 'PublicAnonymous') {
                continue;
            }
            if (effective.AllowedPrincipalClasses && !effective.AllowedPrincipalClasses.includes(principalClass)) {
                continue;
            }
        }
        out.push(snapshot);
    }
    return out;
}

function isDefaultProvider(provider: IMetadataProvider): boolean {
    const defaultProvider = Metadata.Provider; // global-provider-ok: compares supplied provider object identity against host default to choose default vs isolated per-provider scope
    return Boolean(defaultProvider && provider === defaultProvider);
}

function hasRunViewCapability(provider: IMetadataProvider | null | undefined): boolean {
    return Boolean(provider && typeof (provider as { RunView?: unknown }).RunView === 'function');
}

/**
 * Registers the per-provider `RemoteOperationEngineBase` metadata resolver on
 * {@link RemoteOperationGovernanceRegistry} so `DispatchRemoteOperationInProcess` automatically
 * consults provider-scoped metadata governance rows.
 */
export function RegisterRemoteOperationMetadataResolver(): void {
    if (!RemoteOperationGovernanceRegistry || !RemoteOperationGovernanceRegistry.Instance) {
        return;
    }
    RemoteOperationGovernanceRegistry.Instance.RegisterMetadataResolver({
        ResolveMetadata: async (
            operationKey: string,
            provider: IMetadataProvider,
            user?: UserInfo,
        ): Promise<RemoteOpMetadataSnapshot | undefined> => {
            // Minimal unit-test stub providers without RunView cannot query the database; fall back to
            // Code Floor evaluation (which still fails closed to ExposureTier='Internal' on external channels).
            const defaultProvider = Metadata.Provider; // global-provider-ok: checks whether any RunView-capable host provider exists in unit-test environments
            if (!hasRunViewCapability(provider) && !hasRunViewCapability(defaultProvider)) {
                return undefined;
            }
            const scope = RemoteOperationEngineBase.ForProvider(provider);
            await scope.Config(false, user);
            return scope.GetPolicySnapshot(operationKey);
        },
        ListMetadata: async (
            provider: IMetadataProvider,
            user?: UserInfo,
        ): Promise<RemoteOpMetadataSnapshot[]> => {
            const defaultProvider = Metadata.Provider; // global-provider-ok: checks whether any RunView-capable host provider exists in unit-test environments
            if (!hasRunViewCapability(provider) && !hasRunViewCapability(defaultProvider)) {
                return [];
            }
            const scope = RemoteOperationEngineBase.ForProvider(provider);
            await scope.Config(false, user);
            return scope.RemoteOperations.map((row) => BuildRemoteOpMetadataSnapshot(row));
        },
    });
}

try {
    RegisterRemoteOperationMetadataResolver();
} catch {
    // Partial unit-test mocks of @memberjunction/core may omit RemoteOperationGovernanceRegistry.
}
