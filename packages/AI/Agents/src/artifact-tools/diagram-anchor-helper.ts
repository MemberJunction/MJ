/**
 * @fileoverview Diagram and Workflow canonical anchor key encoding and field extraction
 * for shared NW-3 comments and suggestions (§2.6).
 */
import { createHash } from 'node:crypto';
import type { ArtifactJsonValue, ArtifactToolArgs } from '@memberjunction/ai-core-plus';
import type { MJConversationEntity_IConversationAnchorMetadata } from '@memberjunction/core-entities';

/** MJ: Conversations.AnchorKey column length ceiling (§2.6). */
const MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH = 255;

/** Minimal anchor shape needed to build canonical Diagram/Workflow keys. */
export interface DiagramWorkflowAnchorInput {
    Domain: 'diagram' | 'workflow';
    BlockId?: string;
    Heading?: string;
    Quote?: string;
    ElementId?: string;
    PageId?: string;
    ElementKind?: string;
    Point?: { X: number; Y: number };
}

/** Parses an optional canvas `{ X, Y }` coordinate from raw tool input. */
export function ParseAnchorCanvasPoint(raw: ArtifactJsonValue | undefined): { X: number; Y: number } | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as ArtifactToolArgs;
    const x = typeof obj.X === 'number' ? obj.X : typeof obj.x === 'number' ? obj.x : undefined;
    const y = typeof obj.Y === 'number' ? obj.Y : typeof obj.y === 'number' ? obj.y : undefined;
    if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
        return { X: x, Y: y };
    }
    return undefined;
}

/** Extracts the first non-empty diagram/workflow element ID alias from a raw anchor object. */
export function ExtractDiagramWorkflowElementId(
    obj: ArtifactToolArgs,
    str: (val: ArtifactJsonValue | undefined) => string | undefined,
): string | undefined {
    return str(
        obj.elementId ?? obj.ElementId ?? obj.ElementID ??
        obj.stepId ?? obj.StepID ?? obj.pathId ?? obj.PathID ??
        obj.nodeId ?? obj.NodeID ?? obj.edgeId ?? obj.EdgeID ??
        obj.groupId ?? obj.GroupID ?? obj.annotationId ?? obj.AnnotationID ??
        obj.regionId ?? obj.RegionId ?? obj.RegionID,
    );
}

/**
 * Encodes an unambiguous escaped length-prefixed `DocBlock` anchor key for Diagram/Workflow
 * anchors, falling back to `<domain>:sha256:<hex>` when the tuple exceeds 255 chars (§2.6).
 */
export function BuildDiagramWorkflowCanonicalAnchorKey(anchor: DiagramWorkflowAnchorInput): {
    anchorKey: string;
    displayName: string;
    metadata: MJConversationEntity_IConversationAnchorMetadata;
} {
    const pageId = anchor.PageId ?? (anchor.Domain === 'workflow' ? 'flow' : 'page-1');
    const kind = anchor.ElementKind ?? (anchor.Point ? 'canvas' : anchor.Domain === 'workflow' ? 'step' : 'node');
    const elementPart =
        kind === 'canvas' && anchor.Point
            ? `${Math.round(anchor.Point.X)},${Math.round(anchor.Point.Y)}`
            : anchor.ElementId ?? anchor.BlockId ?? 'canvas';
    const canonicalTuple = [anchor.Domain, pageId, kind, elementPart].map((p) => `${p.length}:${p}`).join('|');
    const anchorKey =
        canonicalTuple.length <= MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH
            ? canonicalTuple
            : `${anchor.Domain}:sha256:${createHash('sha256').update(canonicalTuple).digest('hex')}`;
    const displayName = anchor.Heading ?? `${kind}:${elementPart}`;
    return {
        anchorKey,
        displayName,
        metadata: {
            anchorDisplayName: displayName,
            blockId: anchorKey,
            quotedText: anchor.Quote,
        },
    };
}
