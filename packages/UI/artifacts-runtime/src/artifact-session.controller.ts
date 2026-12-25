/**
 * Zero-RxJS L3 Artifact Session Controller (`MJArtifactSessionController`).
 * Exposes canonical `Subscribe(listener): () => void` + `GetSnapshot()` compatible with
 * React `useSyncExternalStore`, Angular signals, Svelte runes, and Vanilla DOM.
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    ArtifactBrandKitTokens,
    ArtifactEmbedSlotRequest,
} from '@memberjunction/artifacts-core';
import {
    LoadLiveArtifact,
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
 * Headless L3 session coordinator managing a single live MJ Artifact view, version switcher,
 * diff comparison version, Brand Kit override, and per-session hydrated embed results.
 */
export class MJArtifactSessionController {
    private readonly listeners = new Set<() => void>();
    private readonly embedCache = new Map<string, HydratedEmbedResult>();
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

    public SelectVersion(versionNumber: number): void {
        const loaded = this.snapshot.Loaded;
        if (!loaded) return;
        const matched = loaded.Versions.find((v) => v.VersionNumber === versionNumber);
        if (!matched) return;
        this.embedCache.clear();
        this.emit({
            ActiveVersion: matched,
            HydratedEmbeds: new Map(),
        });
    }

    public SelectCompareVersion(versionNumber: number | null): void {
        const loaded = this.snapshot.Loaded;
        if (!loaded) return;
        const matched = versionNumber !== null
            ? loaded.Versions.find((v) => v.VersionNumber === versionNumber) ?? null
            : null;
        this.emit({ CompareVersion: matched });
    }

    public SetDiffMode(enabled: boolean): void {
        this.emit({ DiffMode: enabled });
    }

    public SetBrandKitOverride(brandKit: ArtifactBrandKitTokens | null): void {
        this.emit({ BrandKitOverride: brandKit });
    }

    public async HydrateEmbed(request: ArtifactEmbedSlotRequest): Promise<HydratedEmbedResult> {
        const existing = this.embedCache.get(request.BlockID);
        if (existing) {
            return existing;
        }
        const gen = this.loadGeneration;
        const result = await HydrateArtifactEmbedSlot(this.provider, request, this.contextUser);
        if (!this.destroyed && gen === this.loadGeneration) {
            this.embedCache.set(request.BlockID, result);
            this.emit({ HydratedEmbeds: new Map(this.embedCache) });
        }
        return result;
    }

    public Destroy(): void {
        this.destroyed = true;
        this.loadGeneration += 1;
        this.embedCache.clear();
        this.listeners.clear();
    }

    private emit(patch: Partial<ArtifactSessionSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const listener of Array.from(this.listeners)) {
            listener();
        }
    }
}
