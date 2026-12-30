import { BaseEngine, BaseEnginePropertyConfig, IMetadataProvider, IRunViewProvider, LogStatus, ProviderType, RunView, UserInfo } from "@memberjunction/core";
import { EscapeSQLString, IndexByUUID, UUIDMap } from "@memberjunction/global";
import {
    ResolveArtifactCapabilityPolicy,
    ResolveArtifactTypeChain,
    type ArtifactCapabilityDescriptor,
    type ArtifactTypeCapabilityNode,
    type ResolvedArtifactTypeChain,
} from "@memberjunction/artifacts-core";
import {
    MJArtifactTypeEntity,
    MJArtifactEntity,
    MJArtifactVersionEntity
} from "../generated/entity_subclasses";
import {
    ResolveArtifactTypeByMime,
    FindArtifactTypeConflicts,
    type ArtifactTypeMatcher,
} from "./artifact-mime-resolver";

/**
 * Caching of metadata for artifacts, artifact versions, and artifact types.
 *
 * ## Boot payload is bounded by design
 *
 * Only **artifact types** are eagerly loaded at `Config()` time — a small,
 * fixed registry. Artifacts and artifact versions are NOT bulk-loaded: a
 * version's `Content` column holds arbitrarily large payloads (base64 blobs,
 * snapshots, etc.), so eager-loading every version made cold boot download the
 * entire artifact corpus and — because the result dwarfed the local cache
 * budget — wiped the whole client cache on each login. Instead, artifacts and
 * versions are fetched **on demand** for a specific artifact via
 * {@link LoadVersionsForArtifact} / {@link GetVersionContent}, keeping startup
 * cost independent of how much artifact content a deployment has accumulated.
 *
 * The on-demand results are memoized in per-ID maps so the synchronous
 * accessors ({@link FindCachedArtifactByID}, {@link FindCachedArtifactVersionByID},
 * {@link GetCachedVersionsForArtifact}) serve anything already fetched this
 * session. A cache miss is not an error — callers fall back to a direct entity
 * load.
 *
 * ## Naming: `Cached*` accessors are session-scoped, NOT the full corpus
 *
 * The synchronous artifact/version accessors are deliberately prefixed
 * `Cached` (`CachedArtifacts`, `CachedArtifactVersions`, `FindCachedArtifactByID`,
 * `FindCachedArtifactVersionByID`, `GetCachedVersionsForArtifact`) to make it
 * unmistakable that they return only what has been fetched on demand this
 * session — never the entire system's artifacts. They replace the former
 * unprefixed accessors (`Artifacts`, `ArtifactVersions`, `FindArtifactByID`,
 * `FindArtifactVersionByID`, `GetVersionsForArtifact`) whose names implied a
 * full boot-time load that no longer happens. The rename is intentional: it
 * turns any consumer that assumed full-corpus semantics into a hard compile
 * error rather than a silent empty-result regression.
 */
export class ArtifactMetadataEngine extends BaseEngine<ArtifactMetadataEngine> {
    /**
     * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application. Do not directly create new instances of it, always use this method to get the instance.
     */
    public static get Instance(): ArtifactMetadataEngine {
       return super.getInstance<ArtifactMetadataEngine>();
    }

    private _artifactTypes: MJArtifactTypeEntity[] = [];

    // On-demand caches — populated lazily by the loaders below, NOT at boot.
    // Keyed by lowercased ID for case-insensitive lookup across SQL Server
    // (uppercase UUIDs) and PostgreSQL (lowercase UUIDs).
    private _artifactCache = new Map<string, MJArtifactEntity>();
    private _versionCache = new Map<string, MJArtifactVersionEntity>();
    private _versionsByArtifact = new Map<string, MJArtifactVersionEntity[]>();

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider) {
        const c: Partial<BaseEnginePropertyConfig>[] = [
            {
                Type: 'entity',
                EntityName: 'MJ: Artifact Types',
                PropertyName: "_artifactTypes",
                CacheLocal: true
            }
        ]
        await this.Load(c, provider, forceRefresh, contextUser);
    }

    public get ArtifactTypes(): MJArtifactTypeEntity[] {
        return this.GetConfigData<MJArtifactTypeEntity>('_artifactTypes');
    }

    private canUseSessionMemoCache(provider?: IMetadataProvider): boolean {
        const resolved = provider ?? this.ProviderToUse;
        return resolved?.ProviderType === ProviderType.Network;
    }

    /**
     * Artifacts fetched on demand this session (via {@link LoadVersionsForArtifact}).
     * NOT the full system corpus — artifacts are no longer bulk-loaded at boot.
     * Server (`Database`) providers do not populate or read this process-global map.
     */
    public get CachedArtifacts(): MJArtifactEntity[] {
        if (!this.canUseSessionMemoCache()) return [];
        return Array.from(this._artifactCache.values());
    }

    /**
     * Artifact versions fetched on demand this session (via
     * {@link LoadVersionsForArtifact} / {@link GetVersionContent}). NOT the full
     * system corpus — versions are no longer bulk-loaded at boot.
     * Server (`Database`) providers do not populate or read this process-global map.
     */
    public get CachedArtifactVersions(): MJArtifactVersionEntity[] {
        if (!this.canUseSessionMemoCache()) return [];
        return Array.from(this._versionCache.values());
    }

    /**
     * Finds an artifact type on a case-insensitive match of name
     */
    public FindArtifactType(name: string): MJArtifactTypeEntity | undefined {
        if (!this._artifactTypes || !name) {
            return undefined;
        }
        return this._artifactTypes.find(c => c.Name.trim().toLowerCase() === name.trim().toLowerCase());
    }

    /**
     * Find an artifact by its ID among those fetched on demand this session.
     * Returns undefined on a cache miss — call {@link LoadVersionsForArtifact}
     * first, or fall back to a direct entity load.
     */
    public FindCachedArtifactByID(id: string, provider?: IMetadataProvider): MJArtifactEntity | undefined {
        if (!id || !this.canUseSessionMemoCache(provider)) return undefined;
        return this._artifactCache.get(id.trim().toLowerCase());
    }

    /**
     * Find an artifact version by its ID among those fetched on demand this
     * session. Returns undefined on a cache miss — call {@link GetVersionContent}
     * or {@link LoadVersionsForArtifact} first, or fall back to a direct load.
     */
    public FindCachedArtifactVersionByID(id: string, provider?: IMetadataProvider): MJArtifactVersionEntity | undefined {
        if (!id || !this.canUseSessionMemoCache(provider)) return undefined;
        return this._versionCache.get(id.trim().toLowerCase());
    }

    /**
     * Get all versions for a given artifact that were fetched on demand this
     * session, sorted by VersionNumber descending. Returns [] if
     * {@link LoadVersionsForArtifact} has not been called for this artifact —
     * this is a synchronous cache read, not a loader.
     */
    public GetCachedVersionsForArtifact(artifactId: string, provider?: IMetadataProvider): MJArtifactVersionEntity[] {
        if (!artifactId || !this.canUseSessionMemoCache(provider)) return [];
        const cached = this._versionsByArtifact.get(artifactId.trim().toLowerCase());
        return cached ? [...cached] : [];
    }

    /**
     * Loads all versions (including the `Content` column) for a single artifact
     * from the database and memoizes them on single-user client (`Network`) providers.
     * Server (`Database`) providers query directly for `contextUser` on every call so
     * process-global singleton maps never share `MJ: Artifact Versions` rows across users.
     *
     * @param artifactId - the artifact whose versions to load
     * @param contextUser - required server-side for correct user scoping
     * @param provider - optional non-default provider (multi-provider clients)
     * @param forceRefresh - re-query even if already cached this session
     * @returns the artifact's versions, sorted by VersionNumber descending
     */
    public async LoadVersionsForArtifact(
        artifactId: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        forceRefresh?: boolean
    ): Promise<MJArtifactVersionEntity[]> {
        if (!artifactId) return [];
        const canMemoize = this.canUseSessionMemoCache(provider);
        const key = artifactId.trim().toLowerCase();
        if (canMemoize && !forceRefresh && this._versionsByArtifact.has(key)) {
            return [...(this._versionsByArtifact.get(key) ?? [])];
        }

        const rvProvider = (provider as unknown as IRunViewProvider) ?? this.RunViewProviderToUse;
        const rv = new RunView(rvProvider);
        // conversation-scope: artifact-wide lookup; server providers never memoize across callers
        const result = await rv.RunView<MJArtifactVersionEntity>({
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
            OrderBy: 'VersionNumber DESC',
            ResultType: 'entity_object'
        }, contextUser);

        if (!result.Success) {
            LogStatus(`WARN ArtifactMetadataEngine.LoadVersionsForArtifact: failed to load versions for artifact ${artifactId}: ${result.ErrorMessage}`);
            return canMemoize ? [...(this._versionsByArtifact.get(key) ?? [])] : [];
        }

        const versions = result.Results || [];
        if (canMemoize) {
            this._versionsByArtifact.set(key, versions);
            for (const v of versions) {
                this._versionCache.set(v.ID.trim().toLowerCase(), v);
            }
        }
        return [...versions];
    }

    /**
     * Loads a single artifact version (including `Content`) by ID on demand and
     * memoizes it on single-user client (`Network`) providers. Server (`Database`)
     * providers always load directly for `contextUser` without process-global memoization.
     *
     * @param versionId - the artifact version to load
     * @param contextUser - required server-side for correct user scoping
     * @param provider - optional non-default provider (multi-provider clients)
     * @param forceRefresh - re-load even if already cached this session
     */
    public async GetVersionContent(
        versionId: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        forceRefresh?: boolean
    ): Promise<MJArtifactVersionEntity | undefined> {
        if (!versionId) return undefined;
        const canMemoize = this.canUseSessionMemoCache(provider);
        const key = versionId.trim().toLowerCase();
        if (canMemoize && !forceRefresh) {
            const existing = this._versionCache.get(key);
            if (existing) return existing;
        }

        const p = provider ?? this.ProviderToUse;
        const version = await p.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', contextUser);
        const loaded = await version.Load(versionId);
        if (!loaded) {
            LogStatus(`WARN ArtifactMetadataEngine.GetVersionContent: failed to load version ${versionId}`);
            return undefined;
        }
        if (canMemoize) {
            this._versionCache.set(key, version);
        }
        return version;
    }

    /** Find an artifact type by its ID using normalized UUID comparison */
    public FindArtifactTypeByID(id: string): MJArtifactTypeEntity | undefined {
        if (!id || !this._artifactTypes?.length) return undefined;
        const byId: UUIDMap<MJArtifactTypeEntity> = IndexByUUID(this._artifactTypes);
        return byId.Get(id);
    }

    /**
     * Resolves the leaf-to-root `ParentID` hierarchy chain for an artifact type ID,
     * detecting missing parents and cycles with normalized UUID matching (§2.2).
     */
    public ResolveArtifactTypeChain(typeId: string | null | undefined): ResolvedArtifactTypeChain {
        return ResolveArtifactTypeChain(typeId, this.toCapabilityNodes());
    }

    /**
     * Resolves the explicit capability policy (family, edit mode, room kind, review mode,
     * guest share exclusion, messaging mode, structural thumbnail policy) for a trusted leaf ID (§2.2).
     */
    public ResolveArtifactCapabilityPolicy(
        typeId: string | null | undefined,
        registeredDriverClasses?: ReadonlySet<string>,
    ): ArtifactCapabilityDescriptor {
        return ResolveArtifactCapabilityPolicy(typeId, this.toCapabilityNodes(), {
            RegisteredDriverClasses: registeredDriverClasses,
        });
    }

    private toCapabilityNodes(): ArtifactTypeCapabilityNode[] {
        return (this._artifactTypes ?? []).map(t => ({
            ID: t.ID,
            Name: t.Name,
            ParentID: t.ParentID,
            DriverClass: t.DriverClass,
            ToolLibraryClass: t.ToolLibraryClass,
            ContentType: t.ContentType,
            IsEnabled: t.IsEnabled,
        }));
    }

    /**
     * Returns true if the given artifact version stores its content as a binary
     * file in MJStorage (ContentMode === 'File') rather than inline text.
     */
    public IsFileArtifact(version: MJArtifactVersionEntity): boolean {
        return version?.ContentMode === 'File';
    }

    /**
     * Resolves an upload's MIME type (and optional file extension) to the
     * highest-priority registered Artifact Type. Supports exact matches and
     * subtype wildcards (e.g. `text/*`, `image/*`), with deterministic
     * tiebreaking via Priority → SystemSupplied → ID. See
     * `artifact-mime-resolver.ts` for the full algorithm.
     */
    public GetArtifactTypeByMimeType(mimeType: string, fileExtension?: string): MJArtifactTypeEntity | undefined {
        const matchers = this._artifactTypes.map(t => this.toMatcher(t));
        const found = ResolveArtifactTypeByMime(matchers, mimeType, fileExtension);
        return found ? this.FindArtifactTypeByID(found.id) : undefined;
    }

    /**
     * Logs WARN for any pair of registered Artifact Types that share an
     * identical (ContentType, Priority, SystemSupplied) triple — almost always
     * a configuration mistake, and the ID-tiebreaker would otherwise hide it.
     * Call after Config() to surface registry ambiguity at boot.
     */
    public LogArtifactTypeRegistryConflicts(): void {
        const matchers = this._artifactTypes.map(t => this.toMatcher(t));
        const conflicts = FindArtifactTypeConflicts(matchers);
        for (const c of conflicts) {
            LogStatus(
                `WARN ArtifactMetadataEngine: ${c.matcherNames.length} Artifact Types share (ContentType=${c.contentType}, Priority=${c.priority}, SystemSupplied=${c.systemSupplied}): ${c.matcherNames.join(', ')}. Resolution will use lowest-ID tiebreaker — set Priority explicitly to disambiguate.`
            );
        }
    }

    private toMatcher(t: MJArtifactTypeEntity): ArtifactTypeMatcher {
        return {
            id: t.ID,
            name: t.Name,
            contentType: t.ContentType,
            priority: t.Priority,
            systemSupplied: t.SystemSupplied,
        };
    }
}
