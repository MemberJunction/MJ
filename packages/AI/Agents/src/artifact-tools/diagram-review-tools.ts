/**
 * @fileoverview Shared NW-3 anchored comment and Suggest-Mode review tools for
 * `DiagramToolLibrary` (§2.6, §4.2, PR1-S32).
 */
import type {
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    ApplyDiagramOperations,
    ComputeDiagramRevision,
    SerializeDiagramJson,
    type DiagramDocument,
    type DiagramOperation,
} from '@memberjunction/diagram-core';
import {
    ExecuteArtifactCommentTool,
    ExecuteListSuggestionsTool,
    ExecuteProposeSuggestionTool,
    ExecuteReviewSuggestionTool,
    GetSharedCommentAndSuggestionToolDefinitions,
    ParseSuggestionAnchor,
    type ArtifactSuggestionRecord,
} from './artifact-comment-suggestion-helper';
import { ValidateDiagramOperationCards } from './diagram-edit-tools';

export const DIAGRAM_COMMENT_TOOL_NAMES: ReadonlySet<string> = new Set([
    'list_comments',
    'add_comment',
    'reply_comment',
    'resolve_comment',
]);

export const DIAGRAM_SUGGESTION_TOOL_NAMES: ReadonlySet<string> = new Set([
    'list_suggestions',
    'propose_suggestion',
    'review_suggestion',
]);

export const DIAGRAM_REVIEW_TOOL_NAMES: ReadonlySet<string> = new Set([
    ...DIAGRAM_COMMENT_TOOL_NAMES,
    ...DIAGRAM_SUGGESTION_TOOL_NAMES,
]);

/** Returns the 7 shared NW-3 comment & suggestion tool definitions scoped to `'diagram'`. */
export function GetDiagramReviewToolDefinitions(): ArtifactToolDefinition[] {
    return GetSharedCommentAndSuggestionToolDefinitions('diagram');
}

function parseDiagramOperationsFromSuggestion(record: ArtifactSuggestionRecord): DiagramOperation[] | null {
    const raw = record.ProposedReplacement.trim();
    if (!raw.startsWith('{') && !raw.startsWith('[')) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
            const ops = parsed.filter(
                (item): item is DiagramOperation =>
                    typeof item === 'object' && item !== null && typeof (item as { Type?: unknown }).Type === 'string'
            );
            return ops.length > 0 ? ops : null;
        }
        if (typeof parsed === 'object' && parsed !== null) {
            const rec = parsed as { Type?: unknown; Operations?: unknown };
            if (typeof rec.Type === 'string') {
                return [parsed as DiagramOperation];
            }
            if (Array.isArray(rec.Operations)) {
                const ops = rec.Operations.filter(
                    (item): item is DiagramOperation =>
                        typeof item === 'object' && item !== null && typeof (item as { Type?: unknown }).Type === 'string'
                );
                return ops.length > 0 ? ops : null;
            }
        }
    } catch {
        return null;
    }
    return null;
}

/** Dispatches any of the 7 shared NW-3 review tools for a Diagram artifact (§2.6, §4.2). */
export async function ExecuteDiagramReviewTool(
    toolName: string,
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext
): Promise<ArtifactToolResult> {
    if (DIAGRAM_COMMENT_TOOL_NAMES.has(toolName)) {
        return ExecuteArtifactCommentTool({
            toolName,
            domain: 'diagram',
            input,
            context,
        });
    }

    const serializedContent = SerializeDiagramJson(doc, false);

    if (toolName === 'list_suggestions') {
        return ExecuteListSuggestionsTool({
            domain: 'diagram',
            artifactContent: serializedContent,
            input,
            context,
        });
    }

    const currentRevisionHash = ComputeDiagramRevision(doc);

    if (toolName === 'propose_suggestion') {
        const expected = typeof input.expectedRevisionHash === 'string' ? input.expectedRevisionHash.trim() : '';
        if (expected && expected !== currentRevisionHash) {
            return {
                success: false,
                data: { revisionHash: currentRevisionHash },
                errorMessage: `Revision mismatch: expected "${expected}", current revision is "${currentRevisionHash}".`,
            };
        }
        return ExecuteProposeSuggestionTool({
            domain: 'diagram',
            artifactContent: serializedContent,
            input,
            context,
            validateTarget: (anchor) => ({ ok: true, resolvedAnchor: anchor }),
        });
    }

    if (toolName === 'review_suggestion') {
        const expected = typeof input.expectedRevisionHash === 'string' ? input.expectedRevisionHash.trim() : '';
        if (expected && expected !== currentRevisionHash) {
            return {
                success: false,
                data: { revisionHash: currentRevisionHash },
                errorMessage: `Revision mismatch: expected "${expected}", current revision is "${currentRevisionHash}".`,
            };
        }
        return ExecuteReviewSuggestionTool({
            domain: 'diagram',
            artifactContent: serializedContent,
            input,
            context,
            applyAcceptedSuggestion: async (record) => {
                const ops = parseDiagramOperationsFromSuggestion(record);
                if (ops && ops.length > 0) {
                    let validatedOps: DiagramOperation[];
                    try {
                        validatedOps = await ValidateDiagramOperationCards(ops, context);
                    } catch (err) {
                        return {
                            ok: false,
                            errorMessage: err instanceof Error ? err.message : 'Diagram suggestion contains an invalid or unauthorized card.',
                        };
                    }
                    const applied = ApplyDiagramOperations(doc, validatedOps, {
                        ExpectedRevision: currentRevisionHash,
                        CanEdit: context?.isEditor ?? true,
                    });
                    if (applied.Success === false) {
                        return { ok: false, errorMessage: applied.Message };
                    }
                    return {
                        ok: true,
                        updatedContent: SerializeDiagramJson(applied.Document, false),
                        revisionHash: applied.Revision,
                    };
                }
                const parsedAnchor = ParseSuggestionAnchor(record.Anchor, 'diagram');
                const elementKind = (parsedAnchor.ElementKind ?? '').trim().toLowerCase();
                const elementId = (parsedAnchor.ElementId ?? '').trim();
                if (elementId && (elementKind === 'node' || elementKind === 'annotation' || elementKind === 'group' || elementKind === 'edge')) {
                    const op: DiagramOperation =
                        elementKind === 'node'
                            ? { Type: 'update_node', NodeID: elementId, Changes: { Label: record.ProposedReplacement } }
                            : elementKind === 'annotation'
                              ? { Type: 'update_annotation', AnnotationID: elementId, Changes: { Text: record.ProposedReplacement } }
                              : elementKind === 'group'
                                ? { Type: 'update_group', GroupID: elementId, Changes: { Label: record.ProposedReplacement } }
                                : { Type: 'update_edge', EdgeID: elementId, Changes: { Label: record.ProposedReplacement } };
                    const applied = ApplyDiagramOperations(doc, [op], {
                        ExpectedRevision: currentRevisionHash,
                        CanEdit: context?.isEditor ?? true,
                    });
                    if (applied.Success === false) {
                        return { ok: false, errorMessage: applied.Message };
                    }
                    return {
                        ok: true,
                        updatedContent: SerializeDiagramJson(applied.Document, false),
                        revisionHash: applied.Revision,
                    };
                }
                return {
                    ok: false,
                    errorMessage: 'Accepted diagram suggestion must encode a valid DiagramOperation or target an existing node, edge, group, or annotation.',
                };
            },
        });
    }

    return { success: false, data: null, errorMessage: `Unsupported diagram review tool "${toolName}".` };
}
