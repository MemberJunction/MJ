/**
 * Narrow host adapter interface decoupling pure L0 {@link SlideDeckEngine} and
 * {@link ExportDeckToPptxBytesInternal} from MemberJunction runtime live-block execution
 * and entity-backed frozen-snapshot FLS projection.
 */

import { GetArtifactsGlobalStore } from '../common/global-store.js';
import type {
    DocumentBlockExecutionResult,
    DocumentBlockSpec,
    FrozenSnapshotViewerProjection,
} from '../docs/document-blocks.js';
import { DefaultProjectFrozenSnapshotForViewer } from '../sheets/spreadsheet-host-adapter.js';

/** Minimal viewer/actor user shape required by slide deck host operations (`UserInfo` satisfies this). */
export interface SlideDeckHostUser {
    ID: string;
    Name?: string | null;
}

/** Opaque metadata/data provider passed through to host operations (`IMetadataProvider` satisfies this). */
export type SlideDeckHostProvider = object;

/**
 * Narrow host adapter for optional live-block execution and viewer FLS projection inside Slides.
 */
export interface SlideDeckHostAdapter {
    /** Executes a live `DocumentBlockSpec` embedded inside a slide region. */
    ExecuteDocumentBlock?: (
        spec: DocumentBlockSpec,
        user: SlideDeckHostUser,
        provider?: SlideDeckHostProvider | null,
    ) => Promise<DocumentBlockExecutionResult>;
    /** Projects a frozen block snapshot through viewer-scoped FLS (optional `hostArtifactId` required for protected Diagram/Workflow scenes). */
    ProjectFrozenSnapshotForViewer?: (
        spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'> &
            Partial<Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'ArtifactType' | 'VersionID' | 'PageID'>>,
        viewerUser: SlideDeckHostUser | null | undefined,
        provider?: SlideDeckHostProvider | null,
        hostArtifactId?: string | null,
    ) => FrozenSnapshotViewerProjection;
}

const DEFAULT_SLIDE_DECK_HOST_ADAPTER_KEY = '___MJ_SLIDE_DECK_DEFAULT_HOST_ADAPTER___';

/**
 * Registers (or clears when `null`) a process-wide default {@link SlideDeckHostAdapter}
 * used by standalone slide export helpers (e.g., `VerifyAndProjectFrozenBlockForExport`
 * and `ExportDeckToPptxBytesInternal`) when callers do not pass an explicit `HostAdapter`.
 */
export function RegisterDefaultSlideDeckHostAdapter(adapter: SlideDeckHostAdapter | null): void {
    const store = GetArtifactsGlobalStore();
    if (adapter) {
        store[DEFAULT_SLIDE_DECK_HOST_ADAPTER_KEY] = adapter;
    } else {
        delete store[DEFAULT_SLIDE_DECK_HOST_ADAPTER_KEY];
    }
}

/**
 * Returns the registered default {@link SlideDeckHostAdapter}, or `null` if running pure L0.
 */
export function GetDefaultSlideDeckHostAdapter(): SlideDeckHostAdapter | null {
    const store = GetArtifactsGlobalStore();
    const candidate = store[DEFAULT_SLIDE_DECK_HOST_ADAPTER_KEY];
    return candidate && typeof candidate === 'object' ? (candidate as SlideDeckHostAdapter) : null;
}

/**
 * Resolves a frozen snapshot viewer projection via an explicit adapter, the registered default
 * host adapter, or the fail-closed L0 default projector.
 */
export function ProjectSlideFrozenSnapshotForViewer(
    spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'> &
        Partial<Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'ArtifactType' | 'VersionID' | 'PageID'>>,
    viewerUser: SlideDeckHostUser | null | undefined,
    provider: SlideDeckHostProvider | null | undefined,
    adapter?: SlideDeckHostAdapter | null,
    hostArtifactId?: string | null,
): FrozenSnapshotViewerProjection {
    const effective = adapter ?? GetDefaultSlideDeckHostAdapter();
    if (effective?.ProjectFrozenSnapshotForViewer) {
        return effective.ProjectFrozenSnapshotForViewer(spec, viewerUser, provider, hostArtifactId);
    }
    return DefaultProjectFrozenSnapshotForViewer(spec, viewerUser, provider, hostArtifactId);
}
