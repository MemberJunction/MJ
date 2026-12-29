import { createHash, randomUUID } from 'node:crypto';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
    BuildBlockIdentityBinding,
    ValidateFrozenBlockSnapshot,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { CanonicalDiagramKey, DiagramIdsEqual, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { ParseWorkflowDraftContent, type ArtifactJsonValue } from '@memberjunction/ai-core-plus';
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { ArtifactRoomKind } from '../collaboration/artifact-room-kind.js';

export const MAX_DOC_BLOCK_ANCHOR_KEY_CHARS = 255; // Matches MJ: Conversations.AnchorKey NVARCHAR(255) column width
export const MAX_FROZEN_SPEC_UTF8_BYTES = 512 * 1024; // 512 KiB UTF-8 network/storage ceiling for frozen block specs
const MAX_MENTION_ADJACENT_ELEMENTS = 12; // Bounds prompt neighborhood size for anchored comment mentions
const MAX_MENTION_TEXT_CHARS = 500; // Caps individual element text excerpts in mention framing
export const FROZEN_SCENE_CARD_MASK_LABEL = 'Restricted card';

export type VisualReviewDomain = 'diagram' | 'workflow';
export type ReviewAuthorizationAction = 'read-threads' | 'comment' | 'propose' | 'resolve-thread' | 'review-suggestion' | 'edit';

export interface VisualReviewAnchor {
    Domain: VisualReviewDomain;
    PageID: string;
    Kind: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: { X: number; Y: number };
    Quote?: string;
}

export interface EncodedDocBlockAnchor {
    AnchorType: 'DocBlock';
    AnchorKey: string;
    AnchorMetadata: string;
    UsedDigest: boolean;
    CanonicalTuple: string;
}

export interface ReviewAuthorizationResult {
    Allowed: boolean;
    CanRead: boolean;
    CanEdit: boolean;
    IsOwner: boolean;
    Reason?: string;
}

export interface SelectorAwareDocumentBlockSpec extends DocumentBlockSpec {
    VersionID?: string;
    PageID?: string;
}

const ALLOWED_FROZEN_SCENE_FIELDS = new Set<string>([
    'SceneSchema', 'SourceType', 'SourceArtifactID', 'SourceVersionID', 'PageID',
    'Bounds', 'Width', 'Height', 'Theme', 'Elements', 'Primitives', 'Groups',
    'Nodes', 'Edges', 'Annotations', 'Cards', 'Title',
]);

const FORBIDDEN_RAW_SCENE_KEYS = new Set<string>([
    'PromptText', 'ActionInputMapping', 'ActionOutputMapping', 'TypeConfiguration',
    'StepsByID', 'PathsByID', 'ActionsByID', 'PromptsByID', 'SubAgentsByID',
    'TriggersByID', 'FixtureRefsByStepID', 'Notifications', 'RawQuery',
    'ResolvedValue', 'ResolvedValues', 'Parameters',
]);

const lengthPrefix = (part: string): string => `${part.length}:${part}`;

function readLengthPrefixed(input: string, offset: number): { value: string; nextOffset: number } | null {
    const colonIdx = input.indexOf(':', offset);
    if (colonIdx <= offset) return null;
    const lenStr = input.slice(offset, colonIdx);
    if (!/^\d+$/.test(lenStr)) return null;
    const len = Number(lenStr);
    const start = colonIdx + 1;
    const end = start + len;
    return Number.isSafeInteger(len) && end <= input.length ? { value: input.slice(start, end), nextOffset: end } : null;
}

/** Encodes a Diagram/Workflow anchor into a length-prefixed `DocBlock` tuple (<=255 chars) or verified SHA-256 digest (§2.6). */
export function EncodeDiagramDocBlockAnchor(anchor: VisualReviewAnchor): EncodedDocBlockAnchor {
    const pageId = CanonicalDiagramKey(anchor.PageID);
    if (!pageId) throw new Error('Visual review anchor requires a non-empty PageID.');
    let targetPart: string;
    if (anchor.Kind === 'canvas') {
        if (!anchor.Point || !Number.isFinite(anchor.Point.X) || !Number.isFinite(anchor.Point.Y)) {
            throw new Error('Canvas visual review anchor requires finite X and Y coordinates.');
        }
        targetPart = `${Math.round(anchor.Point.X * 100) / 100},${Math.round(anchor.Point.Y * 100) / 100}`;
    } else {
        targetPart = CanonicalDiagramKey(anchor.ElementID);
        if (!targetPart) throw new Error(`Visual review anchor of kind '${anchor.Kind}' requires a non-empty ElementID.`);
    }
    const tuple = [lengthPrefix(anchor.Domain), lengthPrefix(pageId), lengthPrefix(anchor.Kind), lengthPrefix(targetPart)].join('|');
    const digest = createHash('sha256').update(tuple, 'utf8').digest('hex');
    const usedDigest = tuple.length > MAX_DOC_BLOCK_ANCHOR_KEY_CHARS;
    const safeQuote = typeof anchor.Quote === 'string' ? anchor.Quote.slice(0, MAX_MENTION_TEXT_CHARS) : undefined;
    const metadata = JSON.stringify({
        Domain: anchor.Domain, PageID: pageId, Kind: anchor.Kind,
        ...(anchor.Kind === 'canvas' ? { Point: anchor.Point } : { ElementID: targetPart }),
        ...(safeQuote ? { Quote: safeQuote } : {}),
        CanonicalTuple: tuple, Digest: digest,
    });
    return { AnchorType: 'DocBlock', AnchorKey: usedDigest ? `dig:sha256:${digest}` : tuple, AnchorMetadata: metadata, UsedDigest: usedDigest, CanonicalTuple: tuple };
}

/** Decodes and verifies a length-prefixed or digest-backed `DocBlock` visual review anchor (§2.6). */
export function DecodeAndVerifyDiagramDocBlockAnchor(
    anchorKey: string | null | undefined,
    rawAnchorMetadata?: string | null
): VisualReviewAnchor | null {
    const trimmedKey = (anchorKey ?? '').trim();
    if (!trimmedKey) return null;
    let parsedMeta: Record<string, unknown> | null = null;
    if (rawAnchorMetadata?.trim()) {
        try {
            const c = JSON.parse(rawAnchorMetadata) as unknown;
            if (c && typeof c === 'object' && !Array.isArray(c)) parsedMeta = c as Record<string, unknown>;
        } catch {
            return null;
        }
    }
    let tuple = trimmedKey;
    if (trimmedKey.startsWith('dig:sha256:')) {
        const expectedDigest = trimmedKey.slice('dig:sha256:'.length);
        if (!parsedMeta || typeof parsedMeta['CanonicalTuple'] !== 'string') return null;
        const metaTuple = parsedMeta['CanonicalTuple'];
        if (createHash('sha256').update(metaTuple, 'utf8').digest('hex') !== expectedDigest) return null;
        if (typeof parsedMeta['Digest'] === 'string' && parsedMeta['Digest'] !== expectedDigest) return null;
        tuple = metaTuple;
    } else if (parsedMeta && typeof parsedMeta['CanonicalTuple'] === 'string' && parsedMeta['CanonicalTuple'] !== trimmedKey) {
        return null;
    }

    const parts: string[] = [];
    let offset = 0;
    for (let i = 0; i < 4; i++) {
        if (i > 0) { if (tuple[offset] !== '|') return null; offset += 1; }
        const read = readLengthPrefixed(tuple, offset);
        if (!read) return null;
        parts.push(read.value);
        offset = read.nextOffset;
    }
    if (offset !== tuple.length) return null;
    const [domain, pageId, kind, target] = parts as [string, string, string, string];
    if ((domain !== 'diagram' && domain !== 'workflow') || !pageId) return null;
    if (parsedMeta) {
        if (typeof parsedMeta['Domain'] === 'string' && parsedMeta['Domain'] !== domain) return null;
        if (typeof parsedMeta['PageID'] === 'string' && CanonicalDiagramKey(parsedMeta['PageID']) !== pageId) return null;
        if (typeof parsedMeta['Kind'] === 'string' && parsedMeta['Kind'] !== kind) return null;
    }
    const quote = typeof parsedMeta?.['Quote'] === 'string' ? parsedMeta['Quote'] : undefined;
    if (kind === 'canvas') {
        const [sx, sy, extra] = target.split(',');
        const x = Number(sx);
        const y = Number(sy);
        if (extra !== undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
        if (parsedMeta?.['Point'] && typeof parsedMeta['Point'] === 'object') {
            const pt = parsedMeta['Point'] as { X?: number; Y?: number };
            if ((typeof pt.X === 'number' && Math.round(pt.X * 100) / 100 !== x) || (typeof pt.Y === 'number' && Math.round(pt.Y * 100) / 100 !== y)) return null;
        }
        return { Domain: domain, PageID: pageId, Kind: 'canvas', Point: { X: x, Y: y }, ...(quote ? { Quote: quote } : {}) };
    }
    if ((kind !== 'node' && kind !== 'edge' && kind !== 'group' && kind !== 'annotation') || !target) return null;
    if (parsedMeta && typeof parsedMeta['ElementID'] === 'string' && CanonicalDiagramKey(parsedMeta['ElementID']) !== target) return null;
    return { Domain: domain, PageID: pageId, Kind: kind, ElementID: target, ...(quote ? { Quote: quote } : {}) };
}

/** Authorizes a Diagram/Workflow review action, rejecting revoked users, Magic Link guests, and foreign threads (§2.6). */
export async function AuthorizeVisualReviewAction(params: {
    Provider: IMetadataProvider;
    User: UserInfo | null | undefined;
    ArtifactID: string;
    Action: ReviewAuthorizationAction;
    ThreadOwnerArtifactID?: string | null;
    ThreadAuthorUserID?: string | null;
}): Promise<ReviewAuthorizationResult> {
    const deny = (Reason: string, CanRead = false): ReviewAuthorizationResult => ({ Allowed: false, CanRead, CanEdit: false, IsOwner: false, Reason });
    if (!params.User || params.User.IsActive === false) return deny('Authenticated active user required.');
    if (params.User.IsMagicLinkAnonymous || params.User.MagicLinkScope) return deny('Guest / Magic Link sessions cannot access Diagram or Workflow review operations.');
    const artifactId = (params.ArtifactID ?? '').trim();
    if (!artifactId) return deny('ArtifactID is required.');
    if (params.ThreadOwnerArtifactID && !UUIDsEqual(params.ThreadOwnerArtifactID, artifactId)) {
        return deny('Foreign thread denied: conversation does not belong to target artifact.');
    }
    const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(params.Provider, artifactId, params.User);
    if (!perms.CanRead) return deny(perms.Reason || 'Permission denied: read access revoked or unavailable.');
    const isOwner = perms.Source === 'Owner';
    if (params.Action === 'read-threads' || params.Action === 'comment' || params.Action === 'propose') {
        return { Allowed: true, CanRead: true, CanEdit: perms.CanEdit, IsOwner: isOwner };
    }
    if (params.Action === 'resolve-thread') {
        const isAuthor = Boolean(params.ThreadAuthorUserID && UUIDsEqual(params.ThreadAuthorUserID, params.User.ID));
        return perms.CanEdit || isAuthor
            ? { Allowed: true, CanRead: true, CanEdit: perms.CanEdit, IsOwner: isOwner }
            : deny('Permission denied: resolving a thread requires CanEdit or thread authorship.', true);
    }
    return perms.CanEdit
        ? { Allowed: true, CanRead: true, CanEdit: true, IsOwner: isOwner }
        : deny('Permission denied: CanEdit permission is required to accept, reject, or apply edits.', true);
}

/** Validates that a Workflow suggestion proposal only modifies visual overlay properties (§2.6, §4.3). */
export function ValidateWorkflowVisualOnlySuggestion(
    currentDraftJson: string,
    proposedDraftJson: string
): { Valid: boolean; Reason?: string } {
    const current = ParseWorkflowDraftContent(currentDraftJson);
    const proposed = ParseWorkflowDraftContent(proposedDraftJson);
    if (!current || !proposed) return { Valid: false, Reason: 'Invalid Workflow draft content in suggestion.' };
    const visualKeys = new Set(['Revision', 'VisualNodesByID', 'VisualEdgesByID', 'VisualGroupsByID', 'VisualAnnotationsByID', 'VisualSettings']);
    const strip = (d: Record<string, unknown>): string =>
        JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k]) => !visualKeys.has(k))));
    if (strip(current as unknown as Record<string, unknown>) !== strip(proposed as unknown as Record<string, unknown>)) {
        return { Valid: false, Reason: 'Workflow visual suggestions cannot mutate executable steps, paths, prompts, actions, or triggers.' };
    }
    return { Valid: true };
}

/** Builds bounded, sanitized element and adjacent neighborhood context for anchored `@mention` invocations (§2.6). */
export function BuildSafeVisualMentionContext(params: {
    RoomKind: ArtifactRoomKind;
    CurrentContent: string;
    Anchor?: VisualReviewAnchor | null;
    AnchorQuote?: string;
}): string | null {
    if (params.RoomKind === 'diagram') {
        let doc: DiagramDocument;
        try {
            doc = ImportDiagramFromJson(params.CurrentContent);
        } catch {
            return null;
        }
        const pageId = params.Anchor?.PageID ?? doc.Pages?.[0]?.ID;
        const safeNodes = doc.Nodes.filter((n) => !pageId || DiagramIdsEqual(n.PageID, pageId));
        const safeEdges = doc.Edges.filter((e) => !pageId || DiagramIdsEqual(e.PageID, pageId));
        const focusNode = params.Anchor?.ElementID ? safeNodes.find((n) => DiagramIdsEqual(n.ID, params.Anchor!.ElementID)) : undefined;
        const neighborIds = new Set<string>();
        if (focusNode) {
            for (const e of safeEdges) {
                if (DiagramIdsEqual(e.SourceNodeID, focusNode.ID)) neighborIds.add(CanonicalDiagramKey(e.TargetNodeID));
                if (DiagramIdsEqual(e.TargetNodeID, focusNode.ID)) neighborIds.add(CanonicalDiagramKey(e.SourceNodeID));
            }
        }
        return JSON.stringify({
            Domain: 'diagram',
            Title: (doc.Title ?? '').slice(0, MAX_MENTION_TEXT_CHARS),
            PageID: pageId ?? null,
            Focus: focusNode
                ? { ID: focusNode.ID, Kind: focusNode.Kind, Label: focusNode.Label.slice(0, MAX_MENTION_TEXT_CHARS), Subtitle: (focusNode.Subtitle ?? '').slice(0, MAX_MENTION_TEXT_CHARS), HasCard: Boolean(focusNode.Card) }
                : null,
            AdjacentNodes: safeNodes
                .filter((n) => neighborIds.has(CanonicalDiagramKey(n.ID)))
                .slice(0, MAX_MENTION_ADJACENT_ELEMENTS)
                .map((n) => ({ ID: n.ID, Kind: n.Kind, Label: n.Label.slice(0, MAX_MENTION_TEXT_CHARS), HasCard: Boolean(n.Card) })),
            TotalPageNodes: safeNodes.length,
            TotalPageEdges: safeEdges.length,
            ...(params.AnchorQuote ? { Quote: params.AnchorQuote.slice(0, MAX_MENTION_TEXT_CHARS) } : {}),
        });
    }
    if (params.RoomKind === 'workflow') {
        const draft = ParseWorkflowDraftContent(params.CurrentContent);
        if (!draft) return null;
        const steps = Object.entries(draft.StepsByID ?? {});
        const paths = Object.entries(draft.PathsByID ?? {});
        const focusEntry = params.Anchor?.ElementID ? steps.find(([id]) => DiagramIdsEqual(id, params.Anchor!.ElementID)) : undefined;
        const neighborIds = new Set<string>();
        if (focusEntry) {
            for (const [, p] of paths) {
                if (DiagramIdsEqual(p.OriginStepID, focusEntry[0])) neighborIds.add(CanonicalDiagramKey(p.DestinationStepID));
                if (DiagramIdsEqual(p.DestinationStepID, focusEntry[0])) neighborIds.add(CanonicalDiagramKey(p.OriginStepID));
            }
        }
        return JSON.stringify({
            Domain: 'workflow',
            AgentName: (draft.Agent?.Name ?? '').slice(0, MAX_MENTION_TEXT_CHARS),
            PageID: 'flow',
            FocusStep: focusEntry
                ? { ID: focusEntry[0], Name: (focusEntry[1].Name ?? '').slice(0, MAX_MENTION_TEXT_CHARS), StepType: focusEntry[1].StepType, StartingStep: Boolean(focusEntry[1].StartingStep) }
                : null,
            AdjacentSteps: steps
                .filter(([id]) => neighborIds.has(CanonicalDiagramKey(id)))
                .slice(0, MAX_MENTION_ADJACENT_ELEMENTS)
                .map(([id, step]) => ({ ID: id, Name: (step.Name ?? '').slice(0, MAX_MENTION_TEXT_CHARS), StepType: step.StepType })),
            StepCount: steps.length,
            PathCount: paths.length,
            ...(params.AnchorQuote ? { Quote: params.AnchorQuote.slice(0, MAX_MENTION_TEXT_CHARS) } : {}),
        });
    }
    return null;
}

/** Builds a canonical structured suggestion record for `'diagram'` or `'workflow'` visual review (§2.6). */
export function BuildVisualSuggestionRecord(params: {
    Domain: VisualReviewDomain;
    ArtifactID: string;
    Anchor: VisualReviewAnchor;
    OriginalSlice: string;
    ProposedReplacement: string;
    Rationale: string;
    AuthorName: string;
    AuthorUserID: string;
    ExpectedRevisionHash?: string;
}): Record<string, ArtifactJsonValue> {
    const encoded = EncodeDiagramDocBlockAnchor(params.Anchor);
    return {
        SuggestionID: randomUUID(),
        Domain: params.Domain,
        ArtifactID: params.ArtifactID,
        Anchor: {
            domain: params.Domain,
            pageId: params.Anchor.PageID,
            kind: params.Anchor.Kind,
            ...(params.Anchor.ElementID ? { elementId: params.Anchor.ElementID } : {}),
            ...(params.Anchor.Point ? { point: params.Anchor.Point } : {}),
            anchorKey: encoded.AnchorKey,
            ...(params.Anchor.Quote ? { quote: params.Anchor.Quote } : {}),
        },
        OriginalSlice: params.OriginalSlice,
        ProposedReplacement: params.ProposedReplacement,
        Rationale: params.Rationale,
        AuthorName: params.AuthorName,
        AuthorUserID: params.AuthorUserID,
        CreatedAt: new Date().toISOString(),
        Status: 'Pending',
        ...(params.ExpectedRevisionHash ? { ExpectedRevisionHash: params.ExpectedRevisionHash } : {}),
    };
}

function findForbiddenKeyRecursive(value: unknown, depth = 0): string | null {
    if (depth > 32 || !value || typeof value !== 'object') return null;
    if (Array.isArray(value)) {
        for (const item of value) { const hit = findForbiddenKeyRecursive(item, depth + 1); if (hit) return hit; }
        return null;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_RAW_SCENE_KEYS.has(k)) return k;
        const hit = findForbiddenKeyRecursive(v, depth + 1);
        if (hit) return hit;
    }
    return null;
}

const normalizeProtectedType = (raw: string | null | undefined): 'Diagram' | 'Workflow' | null => {
    const lowered = (raw ?? '').trim().toLowerCase();
    return lowered === 'diagram' ? 'Diagram' : lowered === 'workflow' ? 'Workflow' : null;
};

/**
 * Verifies frozen block UTF-8 size ceiling, host-bound HMAC signature, and outer-vs-signed
 * selector parity (`VersionID`, `PageID`, `SourceArtifactID`, `SourceType`) (§2.7.2–2.7.3).
 */
export function VerifyProtectedFrozenBlockSpec(params: {
    Spec: SelectorAwareDocumentBlockSpec;
    RawSpecJson?: string;
    HostArtifactID: string;
    SigningSecret?: string;
}): { Valid: boolean; SnapshotVerified: boolean; IsProtectedScene: boolean; ErrorMessage?: string } {
    const fail = (ErrorMessage: string, IsProtectedScene = false) => ({ Valid: false, SnapshotVerified: false, IsProtectedScene, ErrorMessage });
    if (!params.HostArtifactID || !IsValidUUID(params.HostArtifactID)) return fail('A valid hostArtifactId UUID is required.');
    if (Buffer.byteLength(params.RawSpecJson ?? JSON.stringify(params.Spec), 'utf8') > MAX_FROZEN_SPEC_UTF8_BYTES) {
        return fail(`Frozen block specification exceeds ${MAX_FROZEN_SPEC_UTF8_BYTES} UTF-8 byte ceiling.`);
    }
    if (params.Spec.Mode !== 'Frozen' || !params.Spec.FrozenSnapshot) return fail('Block is not a frozen snapshot.');

    const snap: FrozenBlockSnapshot = params.Spec.FrozenSnapshot;
    const baseVal = ValidateFrozenBlockSnapshot(snap, params.SigningSecret, BuildBlockIdentityBinding(params.Spec, params.HostArtifactID));
    if (!baseVal.Valid || !baseVal.SnapshotVerified) return fail(baseVal.ErrorMessage ?? 'Frozen snapshot signature verification failed.');

    const declaredProtected = normalizeProtectedType(snap.ArtifactTypeSnapshot);
    let parsedScene: Record<string, unknown> | null = null;
    if (typeof snap.ArtifactContentSnapshot === 'string' && snap.ArtifactContentSnapshot.trim().startsWith('{')) {
        try {
            const c = JSON.parse(snap.ArtifactContentSnapshot) as unknown;
            if (c && typeof c === 'object' && !Array.isArray(c)) parsedScene = c as Record<string, unknown>;
        } catch {
            if (declaredProtected) return fail('Protected frozen scene content is not valid JSON.', true);
        }
    }
    const sceneType = parsedScene && typeof parsedScene['SourceType'] === 'string' ? normalizeProtectedType(parsedScene['SourceType']) : null;
    const looksRaw = Boolean(
        parsedScene && ('StepsByID' in parsedScene || 'PathsByID' in parsedScene || 'PromptText' in parsedScene || (Array.isArray(parsedScene['Nodes']) && Array.isArray(parsedScene['Edges']) && !('SceneSchema' in parsedScene)))
    );
    if (!declaredProtected && !sceneType && !looksRaw) return { Valid: true, SnapshotVerified: true, IsProtectedScene: false };
    if (looksRaw || !parsedScene || parsedScene['SceneSchema'] !== 1) return fail('Protected frozen snapshot must carry a verified SceneSchema=1 projected scene.', true);
    for (const key of Object.keys(parsedScene)) {
        if (!ALLOWED_FROZEN_SCENE_FIELDS.has(key)) return fail(`Unrecognized field '${key}' in frozen protected scene.`, true);
    }
    const forbidden = findForbiddenKeyRecursive(parsedScene);
    if (forbidden) return fail(`Forbidden sensitive key '${forbidden}' found in frozen protected scene.`, true);
    if (declaredProtected && sceneType && declaredProtected !== sceneType) {
        return fail(`Frozen scene SourceType '${sceneType}' does not match ArtifactTypeSnapshot '${declaredProtected}'.`, true);
    }
    const effectiveType = declaredProtected ?? sceneType;
    const sceneArtifactId = typeof parsedScene['SourceArtifactID'] === 'string' ? parsedScene['SourceArtifactID'].trim() : '';
    const sceneVersionId = typeof parsedScene['SourceVersionID'] === 'string' ? parsedScene['SourceVersionID'].trim() : '';
    const scenePageId = typeof parsedScene['PageID'] === 'string' ? parsedScene['PageID'].trim() : '';
    if (!effectiveType || !sceneArtifactId || !sceneVersionId || !scenePageId) {
        return fail('Frozen protected scene is missing SourceType, SourceArtifactID, SourceVersionID, or PageID.', true);
    }
    if (effectiveType === 'Workflow' && scenePageId !== 'flow') return fail(`Frozen Workflow scene must pin PageID='flow' (found '${scenePageId}').`, true);
    if (params.Spec.ArtifactID && !UUIDsEqual(params.Spec.ArtifactID, sceneArtifactId)) return fail('Selector mismatch: outer ArtifactID does not match signed scene SourceArtifactID.', true);
    if (params.Spec.VersionID && !UUIDsEqual(params.Spec.VersionID, sceneVersionId)) return fail('Selector mismatch: outer VersionID does not match signed scene SourceVersionID.', true);
    if (params.Spec.PageID && CanonicalDiagramKey(params.Spec.PageID) !== CanonicalDiagramKey(scenePageId)) return fail('Selector mismatch: outer PageID does not match signed scene PageID.', true);

    if (Array.isArray(parsedScene['Cards'])) {
        for (const card of parsedScene['Cards']) {
            if (!card || typeof card !== 'object' || (card as Record<string, unknown>)['Label'] !== FROZEN_SCENE_CARD_MASK_LABEL) {
                return fail(`Frozen protected scene cards must be masked with '${FROZEN_SCENE_CARD_MASK_LABEL}'.`, true);
            }
        }
    }
    if ((Array.isArray(snap.Columns) && snap.Columns.length > 0) || (Array.isArray(snap.Rows) && snap.Rows.length > 0) || (typeof snap.TotalRowCount === 'number' && snap.TotalRowCount !== 0)) {
        return fail('Frozen protected scene must carry empty Columns/Rows and TotalRowCount=0.', true);
    }
    if (!snap.Binding?.ArtifactID || !UUIDsEqual(snap.Binding.ArtifactID, NormalizeUUID(params.HostArtifactID))) {
        return fail('Frozen protected scene is missing required hostArtifactId binding.', true);
    }
    return { Valid: true, SnapshotVerified: true, IsProtectedScene: true };
}
