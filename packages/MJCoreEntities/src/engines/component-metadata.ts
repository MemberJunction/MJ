import { BaseEngine, BaseEnginePropertyConfig, IMetadataProvider, Metadata, PlatformSQL, RunView, UserInfo } from "@memberjunction/core";
import { EscapeSQLString } from "@memberjunction/global";
import { MJComponentEntityExtended } from "../custom/MJComponentEntityExtended";
import {
    MJComponentEntity,
    MJComponentLibraryEntity,
    MJComponentLibraryLinkEntity,
    MJComponentRegistryEntity,
    MJComponentDependencyEntity
} from "../generated/entity_subclasses";

/**
 * Approval filter accepted by {@link FindComponentOptions.approvalStatus}, derived from
 * {@link MJComponentEntity.ApprovalStatus} plus `'Any'` to opt out of status filtering.
 */
export type ComponentApprovalFilter = MJComponentEntity['ApprovalStatus'] | 'Any';

/**
 * Strongly-typed lookup options for {@link ComponentMetadataEngine.FindComponent}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FindComponentOptions {
    /** Optional component namespace filter. */
    namespace?: string;
    /** Optional source registry name filter. */
    registry?: string;
    /** Optional exact semantic version filter (e.g., `'1.2.0'`). */
    version?: string;
    /**
     * Optional P10 approval status filter.
     * Passing `'Approved'`, `'Pending'`, or `'Rejected'` restricts the query to that status;
     * passing `'Any'` or omitting returns components regardless of approval status.
     */
    approvalStatus?: ComponentApprovalFilter;
    /**
     * When `true` (or when omitted in options mode without an exact `version`), orders matches by
     * `VersionSequence DESC` so the highest version sequence is returned deterministically.
     */
    orderByLatestVersion?: boolean;
    /** Optional user context for server-side RunView execution. */
    contextUser?: UserInfo;
    /** Optional explicit metadata/RunView provider for multi-provider isolation. */
    provider?: IMetadataProvider;
}

const VALID_APPROVAL_FILTER_VALUES: ReadonlySet<ComponentApprovalFilter> = new Set([
    'Approved',
    'Pending',
    'Rejected',
    'Any',
]);

/**
 * Caching of metadata for component libraries, registries, and dependencies.
 *
 * NOTE: The `MJ: Components` entity is intentionally NOT loaded by this engine.
 * Component records contain large nvarchar(MAX) columns (Specification, vectors,
 * prose fields) totaling ~150+ MB on production databases. Loading them via the
 * engine forced all that data into the browser on every page refresh (~20s cold
 * load) and poisoned the server-side LocalCacheManager by exceeding its memory
 * budget and evicting all other cached entries. Callers that need component data
 * should use RunView with targeted filters instead of bulk-loading all components.
 */
export class ComponentMetadataEngine extends BaseEngine<ComponentMetadataEngine> {
    /**
     * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application. Do not directly create new instances of it, always use this method to get the instance.
     */
    public static get Instance(): ComponentMetadataEngine {
       return super.getInstance<ComponentMetadataEngine>();
    }

    private _componentLibraries: MJComponentLibraryEntity[];
    private _componentLibraryLinks: MJComponentLibraryLinkEntity[];
    private _componentRegistries: MJComponentRegistryEntity[];
    private _componentDependencies: MJComponentDependencyEntity[];

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider) {
        const c: Partial<BaseEnginePropertyConfig>[] = [
            {
                Type: 'entity',
                EntityName: 'MJ: Component Libraries',
                PropertyName: "_componentLibraries",
                CacheLocal: true
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Component Library Links',
                PropertyName: "_componentLibraryLinks",
                CacheLocal: true
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Component Registries',
                PropertyName: "_componentRegistries",
                CacheLocal: true
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Component Dependencies',
                PropertyName: "_componentDependencies",
                CacheLocal: true
            }
        ]
        await this.Load(c, provider, forceRefresh, contextUser);
    }

    public get ComponentLibraries(): MJComponentLibraryEntity[] {
        return this._componentLibraries;
    }

    public get ComponentLibraryLinks(): MJComponentLibraryLinkEntity[] {
        return this._componentLibraryLinks;
    }

    public get ComponentRegistries(): MJComponentRegistryEntity[] {
        return this._componentRegistries;
    }

    public get ComponentDependencies(): MJComponentDependencyEntity[] {
        return this._componentDependencies;
    }

    /**
     * Finds a component by its primary key ID.
     * Performs a targeted RunView query instead of searching a bulk-loaded cache.
     */
    public async FindComponentByID(id: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<MJComponentEntityExtended | undefined> {
        const md = provider ?? this.ProviderToUse ?? new Metadata(); // global-provider-ok: fallback when no provider passed
        const entity = await md.GetEntityObject<MJComponentEntityExtended>('MJ: Components', contextUser);
        if (await entity.Load(id)) {
            return entity;
        }
        return undefined;
    }

    /**
     * Finds a component by name (case-insensitive), with strongly-typed filtering for
     * namespace, registry, exact version, P10 approval status, latest `VersionSequence DESC`
     * selection, and custom metadata provider.
     *
     * Preserves 100% backward compatibility with legacy positional arguments
     * `(name, namespace?, registry?, contextUser?)`.
     */
    public async FindComponent(
        name: string,
        options?: FindComponentOptions
    ): Promise<MJComponentEntityExtended | undefined>;
    public async FindComponent(
        name: string,
        namespace?: string,
        registry?: string,
        contextUser?: UserInfo
    ): Promise<MJComponentEntityExtended | undefined>;
    public async FindComponent(
        name: string,
        namespaceOrOptions?: string | FindComponentOptions,
        registry?: string,
        contextUser?: UserInfo
    ): Promise<MJComponentEntityExtended | undefined> {
        if (typeof name !== 'string' || !name.trim()) {
            return undefined;
        }
        const resolved = this.resolveFindComponentArgs(namespaceOrOptions, registry, contextUser);
        const effectiveProvider = resolved.provider ?? this.ProviderToUse;
        const rv = effectiveProvider ? RunView.FromMetadataProvider(effectiveProvider) : new RunView();
        const extraFilter = this.buildFindComponentExtraFilter(name, resolved);

        const result = await rv.RunView<MJComponentEntityExtended>({
            EntityName: 'MJ: Components',
            ExtraFilter: extraFilter,
            ...(resolved.orderByLatestVersion ? { OrderBy: 'VersionSequence DESC' } : {}),
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object'
        }, resolved.contextUser);

        if (result.Success && result.Results.length > 0) {
            if (resolved.orderByLatestVersion && result.Results.length > 1) {
                const sorted = [...result.Results].sort(
                    (a, b) => (b.VersionSequence ?? 0) - (a.VersionSequence ?? 0)
                );
                return sorted[0];
            }
            return result.Results[0];
        }
        return undefined;
    }

    private resolveFindComponentArgs(
        namespaceOrOptions?: string | FindComponentOptions,
        registry?: string,
        contextUser?: UserInfo
    ): {
        namespace?: string;
        registry?: string;
        version?: string;
        approvalStatus?: ComponentApprovalFilter;
        orderByLatestVersion: boolean;
        contextUser?: UserInfo;
        provider?: IMetadataProvider;
    } {
        if (typeof namespaceOrOptions === 'object' && namespaceOrOptions !== null) {
            const opts = namespaceOrOptions;
            if (opts.approvalStatus !== undefined && !VALID_APPROVAL_FILTER_VALUES.has(opts.approvalStatus)) {
                throw new Error(
                    `Invalid FindComponentOptions.approvalStatus "${String(opts.approvalStatus)}"`
                );
            }
            const hasExactVersion = Boolean(opts.version?.trim());
            return {
                namespace: opts.namespace,
                registry: opts.registry,
                version: opts.version,
                approvalStatus: opts.approvalStatus,
                orderByLatestVersion: opts.orderByLatestVersion ?? !hasExactVersion,
                contextUser: opts.contextUser,
                provider: opts.provider,
            };
        }

        return {
            namespace: typeof namespaceOrOptions === 'string' ? namespaceOrOptions : undefined,
            registry,
            orderByLatestVersion: false,
            contextUser,
        };
    }

    private buildFindComponentExtraFilter(
        name: string,
        args: {
            namespace?: string;
            registry?: string;
            version?: string;
            approvalStatus?: ComponentApprovalFilter;
        }
    ): PlatformSQL {
        const nameLiteral = EscapeSQLString(name.trim());
        const otherParts: string[] = [];

        if (args.namespace?.trim()) {
            otherParts.push(`Namespace='${EscapeSQLString(args.namespace.trim())}'`);
        }
        if (args.registry?.trim()) {
            otherParts.push(`SourceRegistry='${EscapeSQLString(args.registry.trim())}'`);
        }
        if (args.version?.trim()) {
            otherParts.push(`Version='${EscapeSQLString(args.version.trim())}'`);
        }
        if (args.approvalStatus && args.approvalStatus !== 'Any') {
            otherParts.push(`ApprovalStatus='${EscapeSQLString(args.approvalStatus)}'`);
        }

        const otherFilter = otherParts.map((part) => ` AND ${part}`).join('');
        return {
            default: `Name='${nameLiteral}'${otherFilter}`,
            sqlserver: `Name=N'${nameLiteral}'${otherFilter}`,
        };
    }
}
