/**
 * @fileoverview Diagram and Workflow canonical anchor key encoding and field extraction
 * for shared NW-3 comments and suggestions (§2.6).
 */
import { createHash } from 'node:crypto';
import type { ArtifactJsonValue, ArtifactToolArgs, ArtifactToolDefinition } from '@memberjunction/ai-core-plus';
import type { MJConversationEntity_IConversationAnchorMetadata } from '@memberjunction/core-entities';

/** Supported domain discriminator for shared NW-3 comments and suggestions. */
export type SharedArtifactSuggestionDomain = 'document' | 'spreadsheet' | 'slides' | 'diagram' | 'workflow';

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

/** Builds the 7 shared NW-3 comment & suggestion tool definitions for a given domain (§2.6, §4.2). */
export function BuildSharedCommentAndSuggestionToolDefinitions(
    domain: SharedArtifactSuggestionDomain,
): ArtifactToolDefinition[] {
    const anchorExample =
        domain === 'spreadsheet'
            ? '{ "domain": "spreadsheet", "sheet": "Summary", "range": "B2:D6" }'
            : domain === 'slides'
              ? '{ "domain": "slides", "slideId": "slide-1", "slideNumber": 1, "elementId": "region-body" }'
              : domain === 'diagram'
                ? '{ "domain": "diagram", "pageId": "page-1", "elementKind": "node", "elementId": "node-1" }'
                : domain === 'workflow'
                  ? '{ "domain": "workflow", "pageId": "flow", "elementKind": "step", "elementId": "step-1" }'
                  : '{ "domain": "document", "blockId": "blk-2", "heading": "Summary", "quote": "exact text" }';

    const requiresRevisionHash = domain === 'diagram' || domain === 'workflow';
    const expectedRevisionHashProp: ArtifactToolArgs = requiresRevisionHash
        ? { type: 'string', minLength: 1, description: 'Required optimistic concurrency revision hash.' }
        : { type: 'string', description: 'Optional optimistic concurrency revision hash.' };

    return [
        {
            name: 'list_comments',
            description: 'Lists anchored comment threads and replies on this artifact, optionally filtered by status or anchor.',
            inputSchema: {
                type: 'object',
                properties: {
                    status: {
                        type: 'string',
                        enum: ['open', 'resolved', 'all'],
                        description: 'Filter threads by resolution status (default: "all").',
                    },
                    anchorFilter: {
                        type: 'object',
                        description: 'Optional anchor filter (heading, blockId, sheet, range, slideNumber, slideId, elementId, pageId, elementKind).',
                        properties: {
                            heading: { type: 'string' },
                            blockId: { type: 'string' },
                            sheet: { type: 'string' },
                            range: { type: 'string' },
                            slideNumber: { type: 'number' },
                            slideId: { type: 'string' },
                            elementId: { type: 'string' },
                            pageId: { type: 'string' },
                            elementKind: { type: 'string' },
                        },
                    },
                },
            },
            Mutates: false,
            Permission: 'read',
        },
        {
            name: 'add_comment',
            description: `Creates a new anchored comment thread on the artifact. Example anchor: ${anchorExample}.`,
            inputSchema: {
                type: 'object',
                properties: {
                    anchor: { type: 'object', description: `Target anchor coordinates (${anchorExample}).` },
                    body: { type: 'string', description: 'Opening comment text.' },
                },
                required: ['anchor', 'body'],
            },
            Mutates: true,
            Permission: 'comment',
        },
        {
            name: 'reply_comment',
            description: 'Posts a reply message to an existing anchored comment thread on this artifact.',
            inputSchema: {
                type: 'object',
                properties: {
                    threadId: { type: 'string', description: 'Conversation ID of the existing anchored thread.' },
                    body: { type: 'string', description: 'Reply body text.' },
                },
                required: ['threadId', 'body'],
            },
            Mutates: true,
            Permission: 'comment',
        },
        {
            name: 'resolve_comment',
            description: 'Resolves (or re-opens) an anchored comment thread with an optional resolution note.',
            inputSchema: {
                type: 'object',
                properties: {
                    threadId: { type: 'string', description: 'Conversation ID of the anchored thread.' },
                    resolved: { type: 'boolean', description: 'True to resolve (default), false to reopen.' },
                    resolutionNote: { type: 'string', description: 'Optional note posted to the thread.' },
                },
                required: ['threadId'],
            },
            Mutates: true,
            Permission: 'resolve-thread',
        },
        {
            name: 'propose_suggestion',
            description:
                'Creates a non-destructive Suggest-Mode edit proposal anchored to a block, cell range, slide element, or diagram element without modifying canonical artifact content.',
            inputSchema: {
                type: 'object',
                properties: {
                    anchor: { type: 'object', description: `Target anchor coordinates (${anchorExample}).` },
                    originalSlice: { type: 'string', description: 'Exact existing text or JSON cell payload being proposed for change.' },
                    proposedReplacement: { type: 'string', description: 'Suggested replacement text or value.' },
                    rationale: { type: 'string', description: 'Concise rationale explaining why this edit is proposed.' },
                    expectedRevisionHash: expectedRevisionHashProp,
                },
                required: requiresRevisionHash
                    ? ['anchor', 'originalSlice', 'proposedReplacement', 'rationale', 'expectedRevisionHash']
                    : ['anchor', 'originalSlice', 'proposedReplacement', 'rationale'],
            },
            Mutates: true,
            Permission: 'propose',
        },
        {
            name: 'review_suggestion',
            description:
                'Accepts or rejects a pending tracked suggestion by suggestionId. Accepting enforces artifact lock checks and updates canonical content.',
            inputSchema: {
                type: 'object',
                properties: {
                    suggestionId: { type: 'string', description: 'Identifier of the suggestion returned by propose_suggestion.' },
                    decision: { type: 'string', enum: ['accept', 'reject'], description: 'Whether to apply or reject the suggestion.' },
                    comment: { type: 'string', description: 'Optional reviewer comment.' },
                    expectedRevisionHash: expectedRevisionHashProp,
                },
                required: requiresRevisionHash
                    ? ['suggestionId', 'decision', 'expectedRevisionHash']
                    : ['suggestionId', 'decision'],
            },
            Mutates: true,
            Permission: 'edit',
        },
        {
            name: 'list_suggestions',
            description:
                'Lists Suggest-Mode proposals on this artifact, reading from the live collaboration room and persisted version configuration, optionally filtered by status.',
            inputSchema: {
                type: 'object',
                properties: {
                    status: {
                        type: 'string',
                        enum: ['Pending', 'Accepted', 'Rejected', 'All'],
                        description: 'Optional status filter (defaults to All).',
                    },
                },
            },
            Mutates: false,
            Permission: 'read',
        },
    ];
}
