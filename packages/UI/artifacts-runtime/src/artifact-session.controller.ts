/**
 * Zero-RxJS L3 Artifact Session Controller (`MJArtifactSessionController`).
 * Exposes canonical `Subscribe(listener): () => void` + `GetSnapshot()` compatible with
 * React `useSyncExternalStore`, Angular signals, Svelte runes, and Vanilla DOM.
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import type {
    ArtifactBrandKitTokens,
    ArtifactEmbedSlotRequest,
} from '@memberjunction/artifacts-core';
import {
    LoadArtifactVersionContent,
    LoadLiveArtifact,
    ResolveBrandKitFromConfiguration,
    type LiveArtifactVersionSummary,
    type LoadedLiveArtifact,
} from './artifact-loader.js';
import { HydrateArtifactEmbedSlot, type HydratedEmbedResult } from './embed-hydrator.js';

export interface ArtifactSessionSnapshot {
    Status: 'idle' | 'loading' | 'ready' | 'error';
    Loaded: LoadedLiveArtifact | null;
    ActiveVersion: LiveArtifactVersionSummary | null;
    CompareVersion: LiveArtifactVersionSummary | null;
    DiffMode: boolean;
    BrandKitOverride: ArtifactBrandKitTokens | null;
    ErrorMessage: string | null;
    HydratedEmbeds: ReadonlyMap<string, HydratedEmbedResult>;
}

/**
 * Compute a deterministic cache key for an embed slot request so duplicated author-supplied
 * `BlockID` directives with distinct queries/filters never collide (M6).
 */
export function ComputeEmbedCacheKey(request: ArtifactEmbedSlotRequest): string {
    return JSON.stringify({
        BlockID: request.BlockID,
        Kind: request.Kind,
        Mode: request.Mode ?? 'Live',
        EntityName: request.EntityName ?? null,
        ViewID: request.ViewID ?? null,
        ViewName: request.ViewName ?? null,
        ExtraFilter: request.ExtraFilter ?? null,
        QueryID: request.QueryID ?? null,
        QueryName: request.QueryName ?? null,
        Parameters: request.Parameters ?? null,
        ArtifactID: request.ArtifactID ?? null,
        ArtifactVersionID: request.ArtifactVersionID ?? null,
        MaxRows: request.MaxRows ?? null,
    });
}

/**
 * Headless L3 session coordinator managing a single live MJ Artifact view, version switcher,
 * diff comparison version, Brand Kit override, and per-session deduplicated hydrated embeds.
 */
export class MJArtifactSessionController {
    private readonly listeners = new Set<() => void>();
    private readonly embedCache = new Map<string, HydratedEmbedResult>();
    private readonly inFlightEmbeds = new Map<string, Promise<HydratedEmbedResult>>();
    private loadGeneration = 0;
    private destroyed = false;

    private snapshot: ArtifactSessionSnapshot = {
        Status: 'idle',
        Loaded: null,
        ActiveVersion: null,
        CompareVersion: null,
        DiffMode: false,
        BrandKitOverride: null,
        ErrorMessage: null,
        HydratedEmbeds: this.embedCache,
    };

    constructor(
        private readonly provider: IMetadataProvider,
        private readonly contextUser?: UserInfo,
    ) {}

    public Subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    public GetSnapshot(): ArtifactSessionSnapshot {
        return this.snapshot;
    }

    public async LoadArtifact(artifactId: string, versionNumber?: number): Promise<void> {
        if (this.destroyed) {
            return;
        }
        const gen = ++this.loadGeneration;
        this.embedCache.clear();
        this.inFlightEmbeds.clear();
        this.emit({
            Status: 'loading',
            ErrorMessage: null,
            DiffMode: false,
            CompareVersion: null,
            HydratedEmbeds: new Map(),
        });

        try {
            const loaded = await LoadLiveArtifact(this.provider, artifactId, {
                VersionNumber: versionNumber,
                ContextUser: this.contextUser,
            });
            if (this.destroyed || gen !== this.loadGeneration) {
                return;
            }
            const compareVersion = loaded.Versions.length > 1 ? loaded.Versions[1] : null;
            this.emit({
                Status: 'ready',
                Loaded: loaded,
                ActiveVersion: loaded.ActiveVersion,
                CompareVersion: compareVersion,
                ErrorMessage: null,
                HydratedEmbeds: new Map(this.embedCache),
            });
        } catch (error) {
            if (this.destroyed || gen !== this.loadGeneration) {
                return;
            }
            this.emit({
                Status: 'error',
                Loaded: null,
                ActiveVersion: null,
                CompareVersion: null,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /**
     * Switch active artifact version: bumps loadGeneration to invalidate in-flight embeds (M6),
     * lazy-loads version Content when needed (M8), and re-resolves Brand Kit from the version's
     * Configuration snapshot (M7).
     */
    public SelectVersion(versionNumber: number): void {
        const loaded = this.snapshot.Loaded;
        if (!loaded || this.destroyed || this.snapshot.Status === 'loading') return;
        const matched = loaded.Versions.find((v) => v.VersionNumber === versionNumber);
        if (!matched) return;

        const gen = ++this.loadGeneration;
        this.embedCache.clear();
        this.inFlightEmbeds.clear();
        this.emit({
            Status: 'ready',
            ErrorMessage: null,
            ActiveVersion: matched,
            HydratedEmbeds: new Map(),
        });

        void this.hydrateVersionDetails(gen, loaded, matched);
    }

    public SelectCompareVersion(versionNumber: number | null): void {
        const loaded = this.snapshot.Loaded;
        if (!loaded || this.destroyed) return;
        const matched = versionNumber !== null
            ? loaded.Versions.find((v) => v.VersionNumber === versionNumber) ?? null
            : null;
        this.emit({ CompareVersion: matched });
        if (matched && !matched.ContentLoaded && IsValidUUID(matched.ID)) {
            const gen = this.loadGeneration;
            void LoadArtifactVersionContent(this.provider, matched.ID, this.contextUser)
                .then((res) => {
                    if (this.destroyed || gen !== this.loadGeneration) return;
                    matched.Content = res.Content;
                    matched.ContentLoaded = true;
                    this.emit({ CompareVersion: { ...matched } });
                })
                .catch(() => {
                    // Best-effort lazy compare load
                });
        }
    }

    public SetDiffMode(enabled: boolean): void {
        this.emit({ DiffMode: enabled });
        if (enabled) {
            const cmp = this.snapshot.CompareVersion;
            if (cmp && !cmp.ContentLoaded && IsValidUUID(cmp.ID)) {
                this.SelectCompareVersion(cmp.VersionNumber);
            }
        }
    }

    public SetBrandKitOverride(brandKit: ArtifactBrandKitTokens | null): void {
        this.emit({ BrandKitOverride: brandKit });
    }

    /** Look up a cached hydrated result for `request` using its full request cache key. */
    public GetHydratedEmbed(request: ArtifactEmbedSlotRequest): HydratedEmbedResult | undefined {
        return this.embedCache.get(ComputeEmbedCacheKey(request));
    }

    public async HydrateEmbed(request: ArtifactEmbedSlotRequest): Promise<HydratedEmbedResult> {
        if (this.destroyed) {
            return {
                Kind: 'error',
                Title: request.Title || request.Kind,
                ErrorMessage: 'Artifact session has been destroyed.',
            };
        }
        const cacheKey = ComputeEmbedCacheKey(request);
        const existing = this.embedCache.get(cacheKey);
        if (existing) {
            return existing;
        }
        const pending = this.inFlightEmbeds.get(cacheKey);
        if (pending) {
            return pending;
        }
        const gen = this.loadGeneration;
        const work = HydrateArtifactEmbedSlot(this.provider, request, this.contextUser)
            .then((result) => {
                if (!this.destroyed && gen === this.loadGeneration) {
                    this.embedCache.set(cacheKey, result);
                    this.emit({ HydratedEmbeds: new Map(this.embedCache) });
                }
                return result;
            })
            .finally(() => {
                if (this.inFlightEmbeds.get(cacheKey) === work) {
                    this.inFlightEmbeds.delete(cacheKey);
                }
            });
        this.inFlightEmbeds.set(cacheKey, work);
        return work;
    }

    public Destroy(): void {
        this.destroyed = true;
        this.loadGeneration += 1;
        this.embedCache.clear();
        this.inFlightEmbeds.clear();
        this.listeners.clear();
    }

    private async hydrateVersionDetails(
        gen: number,
        loaded: LoadedLiveArtifact,
        version: LiveArtifactVersionSummary,
    ): Promise<void> {
        try {
            if (!version.ContentLoaded && IsValidUUID(version.ID)) {
                const fetched = await LoadArtifactVersionContent(this.provider, version.ID, this.contextUser);
                if (this.destroyed || gen !== this.loadGeneration) return;
                version.Content = fetched.Content;
                version.ContentLoaded = true;
                if (fetched.Configuration !== null) {
                    version.Configuration = fetched.Configuration;
                }
            }
            const resolvedBrand = await ResolveBrandKitFromConfiguration(
                this.provider,
                version.Configuration ?? null,
                this.contextUser,
            );
            if (this.destroyed || gen !== this.loadGeneration) return;
            const nextLoaded: LoadedLiveArtifact = {
                ...loaded,
                ActiveVersion: { ...version },
                BrandKit: resolvedBrand,
            };
            this.emit({
                Status: 'ready',
                ErrorMessage: null,
                Loaded: nextLoaded,
                ActiveVersion: nextLoaded.ActiveVersion,
            });
        } catch (error) {
            if (this.destroyed || gen !== this.loadGeneration) return;
            this.emit({
                Status: 'error',
                ErrorMessage: error instanceof Error ? error.message : String(error),
            });
        }
    }

    private emit(patch: Partial<ArtifactSessionSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const listener of Array.from(this.listeners)) {
            listener();
        }
    }
}
