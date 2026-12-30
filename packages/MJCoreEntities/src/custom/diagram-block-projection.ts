/**
 * Server-boundary frozen & live projection helpers for protected Diagram and Workflow
 * embedded blocks inside `DocumentLiveBlockEngine` (§2.7.1–2.7.4).
 *
 * Enforces:
 * - Authoritative leaf resolution (never trusting caller-supplied `ArtifactType`).
 * - Pure `ProjectDiagramForFreeze()` BEFORE HMAC-SHA256 signing.
 * - Host-bound identity and strict selector matching (`ArtifactID`, `VersionID`, `PageID`, `SourceType`).
 * - Explicit blanking of `ArtifactContentSnapshot` on every denied branch (zero `...snap` spread leaks).
 * - 512 * 1024 character and 512 KiB UTF-8 payload ceilings.
 */

import {
    BuildBlockIdentityBinding,
    ComputeFrozenSnapshotHash,
    IsProtectedDiagramArtifactBlock,
    MAX_FROZEN_SCENE_BYTES,
    NormalizeProtectedDiagramLeafType,
    ProjectDiagramForFreeze,
    ResolveFrozenSnapshotSigningSecret,
    ValidateFrozenBlockSnapshot,
    ValidateFrozenDiagramScenePayload,
    VerifyProtectedDiagramFrozenBlock,
    WORKFLOW_CANONICAL_PAGE_ID,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
    type FrozenSnapshotViewerProjection,
    type ProtectedDiagramLeafType,
} from '@memberjunction/artifacts-core';
import type { UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';

/** Maximum character length permitted for a serialized frozen block spec (matches Resolver 512*1024 chars, §2.7.2). */
export const MAX_FROZEN_SPEC_CHARS = 512 * 1024; // 524,288-character Resolver ceiling per §2.7.2.

/**
 * Constructs a minimal redacted `FrozenBlockSnapshot` shell with `ArtifactContentSnapshot: ''`
 * and zero data, type, display, or identity fields — never spreading the original snapshot (§2.7.3).
 */
export function BuildRedactedDeniedSnapshot(snap: FrozenBlockSnapshot): FrozenBlockSnapshot {
    return {
        FrozenAt: snap.FrozenAt,
        FrozenByUserID: snap.FrozenByUserID,
        FrozenByUserName: snap.FrozenByUserName,
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContentSnapshot: '',
        SecurityWarningAcknowledged: snap.SecurityWarningAcknowledged === true,
    };
}

function measureUtf8Bytes(str: string): number {
    if (typeof Buffer !== 'undefined') {
        return Buffer.byteLength(str, 'utf8');
    }
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(str).byteLength;
    }
    return str.length * 2;
}

/**
 * Rebuilds a protected Diagram/Workflow `DocumentBlockSpec` from an allowlist, projects the
 * validated source through `ProjectDiagramForFreeze()`, signs the projected scene with
 * HMAC-SHA256 bound to `hostArtifactId`, and enforces size ceilings (§2.7.2).
 */
export function BuildSignedFrozenDiagramBlockSpec(params: {
    Spec: DocumentBlockSpec;
    AuthoritativeLeaf: ProtectedDiagramLeafType;
    RawSourceContent: string;
    ResolvedArtifactID: string;
    ResolvedArtifactName?: string;
    ResolvedVersionID: string;
    ActorUser: UserInfo;
    HostArtifactID: string | null | undefined;
    SigningSecret?: string;
    /** Explicit override recording whether the version pin was introduced by freezing rather than the author. */
    VersionPinnedByFreeze?: boolean;
    PagePinnedByFreeze?: boolean;
}): { Success: boolean; UpdatedSpec?: DocumentBlockSpec; ErrorMessage?: string } {
    const normalizedHostId = typeof params.HostArtifactID === 'string' ? params.HostArtifactID.trim() : '';
    if (!normalizedHostId) {
        return {
            Success: false,
            ErrorMessage: 'Host artifact ID is required to freeze a Diagram or Workflow embed.',
        };
    }
    const normalizedArtifactId = NormalizeUUID(params.ResolvedArtifactID);
    const normalizedVersionId = NormalizeUUID(params.ResolvedVersionID);
    if (!normalizedArtifactId || !normalizedVersionId) {
        return {
            Success: false,
            ErrorMessage: 'Resolved source ArtifactID and persisted VersionID are required before freezing.',
        };
    }
    if (params.Spec.FrozenSnapshot) {
        return {
            Success: false,
            ErrorMessage: 'Cannot freeze a block that already carries a mixed FrozenSnapshot payload.',
        };
    }
    if (!ResolveFrozenSnapshotSigningSecret(params.SigningSecret)) {
        return {
            Success: false,
            ErrorMessage: 'Server HMAC signing secret (>= 32 UTF-8 bytes) is required to freeze protected embeds.',
        };
    }
    if (params.Spec.ArtifactType) {
        const callerLeaf = NormalizeProtectedDiagramLeafType(params.Spec.ArtifactType);
        // Caller-supplied ArtifactType is never trusted; reject conflicting non-protected claims only if non-empty and unrelated?
        // Per §2.7.1–2.7.2, ignore caller's spoofed ArtifactType and bind the authoritative server leaf instead.
        void callerLeaf;
    }

    const requestedPage =
        params.AuthoritativeLeaf === 'Workflow'
            ? WORKFLOW_CANONICAL_PAGE_ID
            : params.Spec.PageID?.trim() || undefined;

    if (
        params.AuthoritativeLeaf === 'Workflow' &&
        params.Spec.PageID &&
        params.Spec.PageID.trim().toLowerCase() !== WORKFLOW_CANONICAL_PAGE_ID
    ) {
        return {
            Success: false,
            ErrorMessage: `Conflicting PageID '${params.Spec.PageID}' for Workflow embed (must be '${WORKFLOW_CANONICAL_PAGE_ID}').`,
        };
    }

    let sceneJson: string;
    let resolvedPageId: string;
    try {
        const projectedScene = ProjectDiagramForFreeze(params.RawSourceContent, {
            SourceType: params.AuthoritativeLeaf,
            SourceArtifactID: normalizedArtifactId,
            SourceVersionID: normalizedVersionId,
            PageID: requestedPage,
            Title: params.Spec.Title || params.ResolvedArtifactName || params.AuthoritativeLeaf,
        });
        resolvedPageId = projectedScene.PageID;
        sceneJson = JSON.stringify(projectedScene);
    } catch (err) {
        return {
            Success: false,
            ErrorMessage: err instanceof Error ? err.message : 'Failed to project Diagram/Workflow scene for freeze.',
        };
    }

    if (sceneJson.length > MAX_FROZEN_SPEC_CHARS || measureUtf8Bytes(sceneJson) > MAX_FROZEN_SCENE_BYTES) {
        return {
            Success: false,
            ErrorMessage: 'Projected frozen scene exceeds the 512 KiB size limit.',
        };
    }

    // Rebuild outgoing spec strictly from an allowlist — omitting live overrides, arbitrary view state, or unsanctioned metadata (§2.7.2).
    const allowlistedSpec: DocumentBlockSpec = {
        BlockID: params.Spec.BlockID.trim(),
        Kind: 'Artifact',
        Mode: 'Frozen',
        ...(typeof params.Spec.Title === 'string' && params.Spec.Title.trim() ? { Title: params.Spec.Title.trim() } : {}),
        ArtifactID: normalizedArtifactId,
        ArtifactType: params.AuthoritativeLeaf,
        VersionID: normalizedVersionId,
        PageID: resolvedPageId,
        EmbedMode: params.Spec.EmbedMode === 'Inline' ? 'Inline' : 'Link',
        EmbedDisplayMode: 'snapshot',
        ...(typeof params.Spec.HeightPx === 'number' && Number.isFinite(params.Spec.HeightPx) && params.Spec.HeightPx > 0
            ? { HeightPx: Math.round(params.Spec.HeightPx) }
            : {}),
        ...(params.Spec.Collapsed === true ? { Collapsed: true } : {}),
        ...(params.Spec.Locked === true ? { Locked: true } : {}),
        ...(typeof params.Spec.LockedByUserID === 'string' && params.Spec.LockedByUserID.trim()
            ? { LockedByUserID: params.Spec.LockedByUserID.trim() }
            : {}),
    };

    const versionPinnedByFreeze =
        params.VersionPinnedByFreeze !== undefined
            ? params.VersionPinnedByFreeze
            : !(typeof params.Spec.VersionID === 'string' && params.Spec.VersionID.trim().length > 0);
    const pagePinnedByFreeze =
        params.PagePinnedByFreeze !== undefined
            ? params.PagePinnedByFreeze
            : !(typeof params.Spec.PageID === 'string' && params.Spec.PageID.trim().length > 0);
    const binding = BuildBlockIdentityBinding(allowlistedSpec, normalizedHostId);
    const snapshotBase: FrozenBlockSnapshot = {
        FrozenAt: new Date().toISOString(),
        FrozenByUserID: params.ActorUser.ID,
        FrozenByUserName: params.ActorUser.Name || params.ActorUser.Email || params.ActorUser.ID,
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContentSnapshot: sceneJson,
        ArtifactTypeSnapshot: params.AuthoritativeLeaf,
        SecurityWarningAcknowledged: true,
        EmbedDisplayMode: 'snapshot',
        VersionPinnedByFreeze: versionPinnedByFreeze,
        PagePinnedByFreeze: pagePinnedByFreeze,
        Binding: binding,
    };
    const signedSnapshot: FrozenBlockSnapshot = {
        ...snapshotBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(snapshotBase, params.SigningSecret),
    };
    const finalSpec: DocumentBlockSpec = {
        ...allowlistedSpec,
        FrozenSnapshot: signedSnapshot,
    };

    const serializedFinal = JSON.stringify(finalSpec);
    if (serializedFinal.length > MAX_FROZEN_SPEC_CHARS || measureUtf8Bytes(serializedFinal) > MAX_FROZEN_SCENE_BYTES) {
        return {
            Success: false,
            ErrorMessage: 'Completed frozen block specification exceeds the 512 KiB size limit.',
        };
    }

    return { Success: true, UpdatedSpec: finalSpec };
}

/**
 * Verifies a protected Diagram/Workflow frozen snapshot against its required host binding,
 * HMAC-SHA256 signature, closed projected scene schema, and outer selectors.
 * Fails closed with a freshly redacted snapshot shell (`ArtifactContentSnapshot: ''`) on any mismatch (§2.7.3).
 */
export function VerifyAndProjectProtectedDiagramSnapshot(
    spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'> &
        Partial<Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'ArtifactType' | 'VersionID' | 'PageID'>>,
    hostArtifactId: string | null | undefined,
    signingSecret?: string,
): FrozenSnapshotViewerProjection {
    const snap = spec.FrozenSnapshot;
    if (!snap) {
        return {
            Allowed: false,
            Snapshot: null,
            Columns: [],
            Rows: [],
            ErrorMessage: 'Frozen block is missing a valid FrozenSnapshot payload.',
        };
    }
    const blockSpec: DocumentBlockSpec = {
        BlockID: spec.BlockID ?? snap.Binding?.BlockID ?? '',
        Kind: spec.Kind,
        Mode: 'Frozen',
        ArtifactID: spec.ArtifactID,
        ArtifactType: spec.ArtifactType,
        VersionID: spec.VersionID,
        PageID: spec.PageID,
        FrozenSnapshot: snap,
    };
    const verification = VerifyProtectedDiagramFrozenBlock(blockSpec, hostArtifactId, signingSecret);
    if (verification.Valid && verification.SnapshotVerified && verification.Scene) {
        return {
            Allowed: true,
            Snapshot: {
                ...snap,
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContentSnapshot: JSON.stringify(verification.Scene),
                ArtifactTypeSnapshot: verification.Scene.SourceType,
            },
            Columns: [],
            Rows: [],
        };
    }

    // Also support structured FrozenDiagramScenePayload snapshots (from #8457 ERD/live-diagram freeze)
    // under the exact same fail-closed host binding, HMAC signature, and selector verification rules.
    const normalizedHostId = typeof hostArtifactId === 'string' ? hostArtifactId.trim() : '';
    const isDiagramType = (snap.ArtifactTypeSnapshot ?? spec.ArtifactType ?? '').trim().toLowerCase() === 'diagram';
    if (isDiagramType && normalizedHostId && blockSpec.BlockID && blockSpec.ArtifactID) {
        const expectedBinding = BuildBlockIdentityBinding(blockSpec, normalizedHostId);
        const sigCheck = ValidateFrozenBlockSnapshot(snap, signingSecret, expectedBinding);
        if (sigCheck.Valid && sigCheck.SnapshotVerified) {
            const payloadCheck = ValidateFrozenDiagramScenePayload(snap.ArtifactContentSnapshot, {
                SourceType: 'Diagram',
                SourceArtifactID: blockSpec.ArtifactID,
                SourceVersionID: blockSpec.VersionID ?? undefined,
                PageID: blockSpec.PageID ?? undefined,
            });
            if (payloadCheck.Valid) {
                return {
                    Allowed: true,
                    Snapshot: {
                        ...snap,
                        Columns: [],
                        Rows: [],
                        TotalRowCount: 0,
                        ArtifactTypeSnapshot: 'Diagram',
                    },
                    Columns: [],
                    Rows: [],
                };
            }
        }
    }

    return {
        Allowed: false,
        Snapshot: BuildRedactedDeniedSnapshot(snap),
        Columns: [],
        Rows: [],
        ErrorMessage: verification.ErrorMessage ?? 'Frozen Diagram/Workflow snapshot verification failed.',
    };
}

/** Re-export check helper for protected Diagram/Workflow block detection inside `DocumentLiveBlockEngine`. */
export { IsProtectedDiagramArtifactBlock };
