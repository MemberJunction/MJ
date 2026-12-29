/**
 * @fileoverview Dependency-inverted runtime host contracts and process-wide registry
 * bridging {@link MediaToolLibrary} (in `@memberjunction/ai-agents`) to server-side
 * media rendition pipelines without introducing circular package dependencies.
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import type { MediaBrandKitCandidate, MediaProjectSpec } from '@memberjunction/artifacts-core';

const GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST = '__MJ_MEDIA_TOOL_RUNTIME_HOST__';

/** Request passed to {@link IMediaToolRuntimeHost.RequestRendition} on explicit `request_rendition` calls. */
export interface MediaRenditionToolRequest {
    Spec: MediaProjectSpec;
    ArtifactID: string;
    RecipeKey?: string;
    Format?: string;
    VariantCount?: number;
    IterationID?: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    AgentRunID?: string;
    AgentName?: string;
    /** Optional cancellation signal propagated from the owning agent run or host caller. */
    CancellationToken?: AbortSignal;
}

/** Structured receipt returned by {@link IMediaToolRuntimeHost.RequestRendition}. */
export interface MediaRenditionToolResult {
    Queued: boolean;
    RenditionID?: string;
    FileID?: string;
    Status: string;
    RecipeKey?: string;
    EstimatedCost?: number;
    Message: string;
    BrandKitSelectionRequired?: boolean;
    BrandKitCandidates?: Array<{ ID: string; Name: string }>;
    /** Optional updated collaborative spec (e.g. appended image variants or rendition refs). */
    UpdatedSpec?: MediaProjectSpec;
}

/** Lookup request passed to {@link IMediaToolRuntimeHost.ResolveBrandKits}. */
export interface MediaBrandKitLookupRequest {
    BrandKitID?: string;
    BrandKitVersionID?: string;
    CompanyID?: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
}

/**
 * Dependency-inverted runtime host bridging `MediaToolLibrary` (in `@memberjunction/ai-agents`)
 * to server-side production pipelines (`ImageProductionEngine`, Video Studio renderers, and
 * `AudioBriefingRenderer`) without introducing circular package dependencies.
 */
export interface IMediaToolRuntimeHost {
    /**
     * Explicitly queues or runs a paid rendition (Image generation/edit, Video render, or Audio export).
     * Never called by passive reads, spec mutations, or suggestion acceptance.
     */
    RequestRendition(request: MediaRenditionToolRequest): Promise<MediaRenditionToolResult>;
    /**
     * Optional hook resolving active Brand Kits so `set_brand_kit` and `request_rendition` enforce
     * `ResolveMediaBrandKitPolicy` before spending.
     */
    ResolveBrandKits?(request: MediaBrandKitLookupRequest): Promise<MediaBrandKitCandidate[]>;
}

function mediaRuntimeRegistry(): Record<string, unknown> {
    const store = GetGlobalObjectStore();
    if (!store) {
        throw new Error('Media tool runtime registry unavailable.');
    }
    return store;
}

/** Registers (or clears when `null`) the process-wide {@link IMediaToolRuntimeHost}. */
export function RegisterMediaToolRuntimeHost(host: IMediaToolRuntimeHost | null): void {
    const registry = mediaRuntimeRegistry();
    if (host) {
        registry[GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST] = host;
    } else {
        delete registry[GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST];
    }
}

/** Returns the currently registered {@link IMediaToolRuntimeHost}, if any. */
export function GetMediaToolRuntimeHost(): IMediaToolRuntimeHost | undefined {
    const store = GetGlobalObjectStore();
    const candidate = store?.[GLOBAL_KEY_MEDIA_TOOL_RUNTIME_HOST];
    return candidate && typeof candidate === 'object' ? (candidate as IMediaToolRuntimeHost) : undefined;
}
