import { BaseRemotableOperation, type RemoteOpExecMode } from '@memberjunction/core';
import type { EmbedChrome, MediaPlayback, SnapshotPolicy } from '@memberjunction/artifacts-core';

export const PAGES_CAPTURE_ARTIFACT_SNAPSHOTS_KEY = 'Pages.CaptureArtifactSnapshots';
export const PAGES_PUBLISH_ARTIFACT_KEY = 'Pages.PublishArtifact';

export interface CapturePageArtifactSnapshotsInput {
    PageID: string;
    PageVersionID: string;
    /** SHA-256 of the canonical, sanitized draft reviewed by the caller. */
    ExpectedSpecDigest: string;
}

export interface CapturePageArtifactSnapshotsOutput {
    Success: boolean;
    PageID: string;
    PageVersionID: string;
    SpecDigest?: string;
    CapturedBlockIDs?: string[];
    ErrorCode?: string;
    ErrorMessage?: string;
}

export interface PublishArtifactToPageInput {
    /** Stable for retries of one authoring intent. Omit for a fresh occurrence on every call. */
    RequestID?: string;
    ArtifactID: string;
    VersionID: string;
    RenditionID?: string;
    Destination: { Kind: 'Existing'; PageID: string } | { Kind: 'New'; Name: string; Slug: string; PageDomainID?: string };
    Audience: 'Public' | 'Authenticated' | 'Both';
    SnapshotPolicy?: SnapshotPolicy;
    ApprovedColumns?: Record<string, string[]>;
    EmbedChrome?: EmbedChrome;
    MediaPlayback?: MediaPlayback;
    PublishImmediately?: boolean;
}

export interface PublishArtifactToPageOutput {
    Success: boolean;
    PageID?: string;
    PageVersionID?: string;
    BlockID?: string;
    PublicURL?: string;
    AuthenticatedURL?: string;
    ErrorCode?: string;
    ErrorMessage?: string;
}

export class CapturePageArtifactSnapshotsOperation extends BaseRemotableOperation<
    CapturePageArtifactSnapshotsInput, CapturePageArtifactSnapshotsOutput
> {
    public override readonly OperationKey = PAGES_CAPTURE_ARTIFACT_SNAPSHOTS_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
}

export class PublishArtifactToPageOperation extends BaseRemotableOperation<
    PublishArtifactToPageInput, PublishArtifactToPageOutput
> {
    public override readonly OperationKey = PAGES_PUBLISH_ARTIFACT_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
}
