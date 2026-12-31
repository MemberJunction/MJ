/**
 * @fileoverview Shared NW-3 anchored comment and Suggest-Mode review tools for
 * `DiagramToolLibrary` (§2.6, §4.2, PR1-S32).
 */
import { createHash } from 'node:crypto';
import type {
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import { CanonicalDiagramJsonStringify } from '@memberjunction/artifacts-core';
import {
    ApplyDiagramOperations,
    CanonicalDiagramKey,
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    DiagramIdsEqual,
    SerializeDiagramJson,
    type DiagramAnnotation,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramNode,
    type DiagramOperation,
} from '@memberjunction/diagram-core';
import {
    ExecuteArtifactCommentTool,
    ExecuteListSuggestionsTool,
    ExecuteProposeSuggestionTool,
    ExecuteReviewSuggestionTool,
    GetSharedCommentAndSuggestionToolDefinitions,
    ParseSuggestionAnchor,
    type ArtifactSuggestionAnchor,
    type ArtifactSuggestionRecord,
} from './artifact-comment-suggestion-helper';
import { ResolveGovernedBrandKitTheme, ValidateDiagramOperationCards } from './diagram-edit-tools';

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

type DiagramTextElementKind = 'node' | 'edge' | 'group' | 'annotation';

type ResolvedDiagramElement =
    | { Kind: 'node'; Element: DiagramNode; Text: string }
    | { Kind: 'edge'; Element: DiagramEdge; Text: string }
    | { Kind: 'group'; Element: DiagramGroup; Text: string }
    | { Kind: 'annotation'; Element: DiagramAnnotation; Text: string };

/** Returns the 7 shared NW-3 comment & suggestion tool definitions scoped to `'diagram'`. */
export function GetDiagramReviewToolDefinitions(): ArtifactToolDefinition[] {
    return GetSharedCommentAndSuggestionToolDefinitions('diagram');
}

function sha256Hex(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function deepEqualValue(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((item, idx) => deepEqualValue(item, right[idx]));
    }
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) || Array.isArray(right)) {
        return false;
    }
    const leftEntries = Object.entries(left as Record<string, unknown>);
    const rightObj = right as Record<string, unknown>;
    return (
        leftEntries.length === Object.keys(rightObj).length &&
        leftEntries.every(([k, v]) => Object.hasOwn(rightObj, k) && deepEqualValue(v, rightObj[k]))
    );
}

function parseDiagramOperationsFromRaw(rawReplacement: string): DiagramOperation[] | null {
    const raw = rawReplacement.trim();
    if (!raw.startsWith('{') && !raw.startsWith('[')) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
            const ops = parsed.filter(
                (item): item is DiagramOperation =>
                    typeof item === 'object' && item !== null && typeof (item as { Type?: unknown }).Type === 'string',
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
                        typeof item === 'object' && item !== null && typeof (item as { Type?: unknown }).Type === 'string',
                );
                return ops.length > 0 ? ops : null;
            }
        }
    } catch {
        return null;
    }
    return null;
}

function isDiagramTextElementKind(raw: string): raw is DiagramTextElementKind {
    return raw === 'node' || raw === 'edge' || raw === 'group' || raw === 'annotation';
}

function resolveAnchoredDiagramElement(
    doc: DiagramDocument,
    anchor: ArtifactSuggestionAnchor,
): { Ok: true; Resolved: ResolvedDiagramElement } | { Ok: false; ErrorMessage: string } {
    const elementKind = (anchor.ElementKind ?? '').trim().toLowerCase();
    const elementId = (anchor.ElementId ?? '').trim();
    if (!isDiagramTextElementKind(elementKind) || !elementId) {
        return {
            Ok: false,
            ErrorMessage: 'Diagram suggestion anchor must specify elementKind (node, edge, group, annotation) and elementId.',
        };
    }

    let resolved: ResolvedDiagramElement | null = null;
    if (elementKind === 'node') {
        const found = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, elementId));
        if (found) resolved = { Kind: 'node', Element: found, Text: found.Label ?? '' };
    } else if (elementKind === 'edge') {
        const found = doc.Edges.find((e) => DiagramIdsEqual(e.ID, elementId));
        if (found) resolved = { Kind: 'edge', Element: found, Text: found.Label ?? '' };
    } else if (elementKind === 'group') {
        const found = doc.Groups.find((g) => DiagramIdsEqual(g.ID, elementId));
        if (found) resolved = { Kind: 'group', Element: found, Text: found.Label ?? '' };
    } else {
        const found = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, elementId));
        if (found) resolved = { Kind: 'annotation', Element: found, Text: found.Text ?? '' };
    }

    if (!resolved) {
        return { Ok: false, ErrorMessage: `Target ${elementKind} "${elementId}" was not found in diagram.` };
    }
    if (anchor.PageId && resolved.Element.PageID && !DiagramIdsEqual(resolved.Element.PageID, anchor.PageId)) {
        return {
            Ok: false,
            ErrorMessage: `Target ${elementKind} "${elementId}" is on page "${resolved.Element.PageID}", not "${anchor.PageId}".`,
        };
    }
    return { Ok: true, Resolved: resolved };
}

function matchesDiagramElementSlice(
    resolved: ResolvedDiagramElement,
    originalSlice: string,
    isOperationSuggestion: boolean,
): boolean {
    if (isOperationSuggestion && originalSlice === '') {
        return true;
    }
    if (originalSlice === resolved.Text) {
        return true;
    }
    if (!isOperationSuggestion) {
        return false;
    }
    const trimmed = originalSlice.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
        return false;
    }
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return false;
        }
        const sliceObj = parsed as Record<string, unknown>;
        const elemObj = resolved.Element as unknown as Record<string, unknown>;
        const keys = Object.keys(sliceObj);
        if (keys.length === 0) return false;
        if (keys.every((k) => Object.hasOwn(elemObj, k) && deepEqualValue(sliceObj[k], elemObj[k]))) {
            return true;
        }
        if ('Position' in elemObj && elemObj.Position && typeof elemObj.Position === 'object') {
            const posObj = elemObj.Position as Record<string, unknown>;
            if (keys.every((k) => Object.hasOwn(posObj, k) && deepEqualValue(sliceObj[k], posObj[k]))) {
                return true;
            }
        }
        if ('Size' in elemObj && elemObj.Size && typeof elemObj.Size === 'object') {
            const sizeObj = elemObj.Size as Record<string, unknown>;
            if (keys.every((k) => Object.hasOwn(sizeObj, k) && deepEqualValue(sliceObj[k], sizeObj[k]))) {
                return true;
            }
        }
        return false;
    } catch {
        return false;
    }
}

function computeDiagramElementTargetHash(resolved: ResolvedDiagramElement): string {
    return sha256Hex(
        CanonicalDiagramJsonStringify({
            Scope: 'diagram-element',
            Kind: resolved.Kind,
            PageID: CanonicalDiagramKey(resolved.Element.PageID ?? ''),
            ElementID: CanonicalDiagramKey(resolved.Element.ID),
            Target: resolved.Element,
        }),
    );
}

function collectScopedElements(
    doc: DiagramDocument,
    pageId?: string,
    layerId?: string,
): Record<string, unknown> {
    const matches = (item: { PageID?: string; LayerID?: string }): boolean => {
        if (pageId && (!item.PageID || !DiagramIdsEqual(item.PageID, pageId))) return false;
        if (layerId && (!item.LayerID || !DiagramIdsEqual(item.LayerID, layerId))) return false;
        return true;
    };
    return {
        Pages: pageId ? (doc.Pages ?? []).filter((p) => DiagramIdsEqual(p.ID, pageId)) : (doc.Pages ?? []),
        Layers: (doc.Layers ?? []).filter((l) => (!pageId || DiagramIdsEqual(l.PageID, pageId)) && (!layerId || DiagramIdsEqual(l.ID, layerId))),
        Nodes: doc.Nodes.filter(matches),
        Edges: doc.Edges.filter(matches),
        Groups: doc.Groups.filter(matches),
        Annotations: (doc.Annotations ?? []).filter(matches),
    };
}

function collectSingleOpTargets(
    doc: DiagramDocument,
    op: DiagramOperation,
    addElement: (kind: string, id: string | undefined) => void,
    targets: Record<string, unknown>,
): void {
    switch (op.Type) {
        case 'add_node':
            addElement('node', op.Node.ID);
            addElement('page', op.Node.PageID);
            addElement('layer', op.Node.LayerID);
            addElement('group', op.Node.GroupID);
            addElement('page', op.Node.TargetPageID);
            break;
        case 'update_node':
            addElement('node', op.NodeID);
            addElement('page', op.Changes?.PageID);
            addElement('layer', op.Changes?.LayerID);
            addElement('group', op.Changes?.GroupID);
            break;
        case 'delete_node': {
            addElement('node', op.NodeID);
            const incidentEdges = doc.Edges.filter(
                (e) => DiagramIdsEqual(e.SourceNodeID, op.NodeID) || DiagramIdsEqual(e.TargetNodeID, op.NodeID),
            );
            for (const e of incidentEdges) addElement('edge', e.ID);
            targets[`delete-node-edges:${CanonicalDiagramKey(op.NodeID)}`] = incidentEdges.map((e) => CanonicalDiagramKey(e.ID)).sort();
            break;
        }
        case 'add_edge':
            addElement('edge', op.Edge.ID);
            addElement('node', op.Edge.SourceNodeID);
            addElement('node', op.Edge.TargetNodeID);
            addElement('page', op.Edge.PageID);
            addElement('layer', op.Edge.LayerID);
            break;
        case 'update_edge':
            addElement('edge', op.EdgeID);
            addElement('node', op.Changes?.SourceNodeID);
            addElement('node', op.Changes?.TargetNodeID);
            break;
        case 'delete_edge':
            addElement('edge', op.EdgeID);
            break;
        case 'add_group':
            addElement('group', op.Group.ID);
            addElement('group', op.Group.ParentGroupID);
            addElement('page', op.Group.PageID);
            addElement('layer', op.Group.LayerID);
            for (const mid of op.MemberIDs ?? []) addElement('node', mid);
            break;
        case 'update_group':
            addElement('group', op.GroupID);
            addElement('group', op.Changes?.ParentGroupID);
            break;
        case 'delete_group': {
            addElement('group', op.GroupID);
            const members = doc.Nodes.filter((n) => DiagramIdsEqual(n.GroupID, op.GroupID));
            const children = doc.Groups.filter((g) => DiagramIdsEqual(g.ParentGroupID, op.GroupID));
            for (const m of members) addElement('node', m.ID);
            for (const c of children) addElement('group', c.ID);
            targets[`delete-group-members:${CanonicalDiagramKey(op.GroupID)}`] = {
                Nodes: members.map((n) => CanonicalDiagramKey(n.ID)).sort(),
                Groups: children.map((g) => CanonicalDiagramKey(g.ID)).sort(),
            };
            break;
        }
        case 'add_annotation':
            addElement('annotation', op.Annotation.ID);
            addElement('page', op.Annotation.PageID);
            addElement('layer', op.Annotation.LayerID);
            if (op.Annotation.Anchor && op.Annotation.Anchor.Kind !== 'canvas' && op.Annotation.Anchor.Kind !== 'bound-record') {
                addElement(op.Annotation.Anchor.Kind, op.Annotation.Anchor.ElementID);
            }
            break;
        case 'update_annotation':
            addElement('annotation', op.AnnotationID);
            break;
        case 'delete_annotation':
            addElement('annotation', op.AnnotationID);
            break;
        case 'upsert_card':
        case 'remove_card':
            addElement('node', op.NodeID);
            addElement('annotation', op.AnnotationID);
            break;
        case 'add_page':
            addElement('page', op.Page.ID);
            targets['pages:order'] = (doc.Pages ?? []).map((p) => ({ ID: CanonicalDiagramKey(p.ID), Order: p.Order }));
            break;
        case 'update_page':
            addElement('page', op.PageID);
            break;
        case 'delete_page':
            addElement('page', op.PageID);
            addElement('page', op.MoveToPageID);
            addElement('layer', op.MoveToLayerID);
            targets[`scope:page:${CanonicalDiagramKey(op.PageID)}`] = collectScopedElements(doc, op.PageID);
            break;
        case 'upsert_layer':
            addElement('layer', op.Layer.ID);
            addElement('page', op.Layer.PageID);
            break;
        case 'delete_layer':
            addElement('layer', op.LayerID);
            addElement('layer', op.MoveToLayerID);
            targets[`scope:layer:${CanonicalDiagramKey(op.LayerID)}`] = collectScopedElements(doc, undefined, op.LayerID);
            break;
        case 'move_elements':
            for (const id of Object.keys(op.NodePositions ?? {})) addElement('node', id);
            for (const id of Object.keys(op.GroupPositions ?? {})) addElement('group', id);
            for (const id of Object.keys(op.AnnotationPositions ?? {})) addElement('annotation', id);
            for (const id of Object.keys(op.EdgeWaypoints ?? {})) addElement('edge', id);
            break;
        case 'auto_layout':
        case 'auto_size_groups':
            targets[`scope:layout:${CanonicalDiagramKey(op.PageID ?? '*')}:${CanonicalDiagramKey(op.LayerID ?? '*')}`] =
                collectScopedElements(doc, op.PageID, op.LayerID);
            break;
        case 'align_nodes':
        case 'distribute_nodes':
            for (const id of op.NodeIDs) addElement('node', id);
            break;
        case 'apply_brand_kit':
            targets['doc:theme'] = doc.Theme ?? null;
            break;
        case 'update_document':
            targets['doc:header'] = {
                Title: doc.Title,
                Description: doc.Description ?? null,
                Direction: doc.Direction,
                DefaultRouting: doc.DefaultRouting,
                GridSize: doc.GridSize ?? null,
                ...(doc.ShowGrid !== undefined ? { ShowGrid: doc.ShowGrid } : {}),
                Preset: doc.Preset ?? null,
                Theme: doc.Theme ?? null,
                SemanticModel: doc.SemanticModel ?? null,
                Metadata: doc.Metadata ?? null,
            };
            break;
    }
}

function computeDiagramOpsTargetHash(
    doc: DiagramDocument,
    ops: readonly DiagramOperation[],
    anchor: ArtifactSuggestionAnchor,
): string {
    const targets: Record<string, unknown> = {};
    const addElement = (kind: string, id: string | undefined): void => {
        if (!id || !id.trim()) return;
        const key = `${kind}:${CanonicalDiagramKey(id)}`;
        if (key in targets) return;
        if (kind === 'page') targets[key] = (doc.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, id)) ?? null;
        else if (kind === 'layer') targets[key] = (doc.Layers ?? []).find((l) => DiagramIdsEqual(l.ID, id)) ?? null;
        else if (kind === 'node') targets[key] = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, id)) ?? null;
        else if (kind === 'edge') targets[key] = doc.Edges.find((e) => DiagramIdsEqual(e.ID, id)) ?? null;
        else if (kind === 'group') targets[key] = doc.Groups.find((g) => DiagramIdsEqual(g.ID, id)) ?? null;
        else if (kind === 'annotation') targets[key] = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, id)) ?? null;
    };

    for (const op of ops) {
        collectSingleOpTargets(doc, op, addElement, targets);
    }
    const anchorKind = (anchor.ElementKind ?? '').trim().toLowerCase();
    const anchorId = (anchor.ElementId ?? '').trim();
    if (anchorId && isDiagramTextElementKind(anchorKind)) {
        addElement(anchorKind, anchorId);
    }
    return sha256Hex(CanonicalDiagramJsonStringify({ Scope: 'diagram-ops', Targets: targets }));
}

function validateDiagramSuggestionProposal(
    doc: DiagramDocument,
    anchor: ArtifactSuggestionAnchor,
    originalSlice: string,
    proposedReplacement: string,
    currentRevisionHash: string,
):
    | { ok: true; resolvedAnchor: ArtifactSuggestionAnchor; expectedTargetHash: string }
    | { ok: false; errorMessage: string; code: string; data: ArtifactToolArgs } {
    const ops = parseDiagramOperationsFromRaw(proposedReplacement);
    const anchorKind = (anchor.ElementKind ?? '').trim().toLowerCase();

    if (ops && ops.length > 0) {
        let resolvedAnchor: ArtifactSuggestionAnchor = anchor;
        if (anchorKind !== 'canvas' && (anchorKind.length > 0 || Boolean(anchor.ElementId))) {
            const elemRes = resolveAnchoredDiagramElement(doc, anchor);
            if (elemRes.Ok === false) {
                return {
                    ok: false,
                    code: 'target-not-found',
                    data: { revisionHash: currentRevisionHash },
                    errorMessage: elemRes.ErrorMessage,
                };
            }
            if (!matchesDiagramElementSlice(elemRes.Resolved, originalSlice, true)) {
                return {
                    ok: false,
                    code: 'original-slice-mismatch',
                    data: { revisionHash: currentRevisionHash },
                    errorMessage: `originalSlice does not match target ${elemRes.Resolved.Kind} "${elemRes.Resolved.Element.ID}".`,
                };
            }
            resolvedAnchor = {
                ...anchor,
                Domain: 'diagram',
                PageId: elemRes.Resolved.Element.PageID ?? anchor.PageId,
                ElementKind: elemRes.Resolved.Kind,
                ElementId: elemRes.Resolved.Element.ID,
            };
        } else if (anchor.PageId) {
            const page = (doc.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, anchor.PageId!));
            if (!page) {
                return {
                    ok: false,
                    code: 'target-not-found',
                    data: { revisionHash: currentRevisionHash },
                    errorMessage: `Target page "${anchor.PageId}" was not found in diagram.`,
                };
            }
            resolvedAnchor = { ...anchor, Domain: 'diagram', PageId: page.ID };
        }

        const candidate = ComputeDiagramOperationCandidate(doc, ops, { CanEdit: true });
        if (candidate.Success === false) {
            return {
                ok: false,
                code: candidate.Code,
                data: { revisionHash: currentRevisionHash },
                errorMessage: candidate.Message,
            };
        }
        return {
            ok: true,
            resolvedAnchor,
            expectedTargetHash: computeDiagramOpsTargetHash(doc, ops, resolvedAnchor),
        };
    }

    const elemRes = resolveAnchoredDiagramElement(doc, anchor);
    if (elemRes.Ok === false) {
        return {
            ok: false,
            code: 'target-not-found',
            data: { revisionHash: currentRevisionHash },
            errorMessage: elemRes.ErrorMessage,
        };
    }
    if (!matchesDiagramElementSlice(elemRes.Resolved, originalSlice, false)) {
        return {
            ok: false,
            code: 'original-slice-mismatch',
            data: { revisionHash: currentRevisionHash },
            errorMessage: `originalSlice "${originalSlice}" does not match current ${elemRes.Resolved.Kind} "${elemRes.Resolved.Element.ID}" text "${elemRes.Resolved.Text}".`,
        };
    }
    const resolvedAnchor: ArtifactSuggestionAnchor = {
        ...anchor,
        Domain: 'diagram',
        PageId: elemRes.Resolved.Element.PageID ?? anchor.PageId,
        ElementKind: elemRes.Resolved.Kind,
        ElementId: elemRes.Resolved.Element.ID,
    };
    return {
        ok: true,
        resolvedAnchor,
        expectedTargetHash: computeDiagramElementTargetHash(elemRes.Resolved),
    };
}

function getStoredTargetHash(record: ArtifactSuggestionRecord): string {
    if (typeof record.ExpectedTargetHash === 'string' && record.ExpectedTargetHash.trim()) {
        return record.ExpectedTargetHash.trim();
    }
    const legacy = record['ExpectedRevisionHash'];
    return typeof legacy === 'string' && legacy.trim() ? legacy.trim() : '';
}

function requireMatchingDiagramRevision(
    toolName: string,
    input: ArtifactToolArgs,
    currentRevisionHash: string,
): ArtifactToolResult | null {
    const expected = typeof input.expectedRevisionHash === 'string' ? input.expectedRevisionHash.trim() : '';
    if (!expected) {
        return {
            success: false,
            data: { revisionHash: currentRevisionHash, code: 'missing-revision' },
            errorMessage: `${toolName} requires expectedRevisionHash.`,
        };
    }
    if (expected !== currentRevisionHash) {
        return {
            success: false,
            data: { revisionHash: currentRevisionHash, code: 'stale-revision' },
            errorMessage: `Revision mismatch: expected "${expected}", current revision is "${currentRevisionHash}".`,
        };
    }
    return null;
}

async function resolveAndSanitizeDiagramOpThemes(
    ops: readonly DiagramOperation[],
    context?: ArtifactToolExecutionContext,
): Promise<DiagramOperation[]> {
    const out: DiagramOperation[] = [];
    for (const op of ops) {
        if (op.Type === 'apply_brand_kit') {
            const rawTheme = op.Theme;
            if (!rawTheme) {
                out.push(op);
                continue;
            }
            const resolvedTheme = await ResolveGovernedBrandKitTheme({
                Appearance: rawTheme.Appearance ?? 'system',
                BrandKitID: rawTheme.BrandKitID,
                BrandKitVersionID: rawTheme.BrandKitVersionID,
                PresetID: rawTheme.PresetID,
                Context: context,
            });
            out.push({ ...op, Theme: resolvedTheme });
            continue;
        }
        if (op.Type === 'update_document' && op.Changes?.Theme) {
            const rawTheme = op.Changes.Theme;
            const resolvedTheme = await ResolveGovernedBrandKitTheme({
                Appearance: rawTheme.Appearance ?? 'system',
                BrandKitID: rawTheme.BrandKitID,
                BrandKitVersionID: rawTheme.BrandKitVersionID,
                PresetID: rawTheme.PresetID,
                Context: context,
            });
            out.push({ ...op, Changes: { ...op.Changes, Theme: resolvedTheme } });
            continue;
        }
        out.push(op);
    }
    return out;
}

async function applyAcceptedDiagramSuggestion(
    doc: DiagramDocument,
    record: ArtifactSuggestionRecord,
    currentRevisionHash: string,
    context?: ArtifactToolExecutionContext,
): Promise<
    | { ok: true; updatedContent: string; revisionHash: string }
    | { ok: false; errorMessage: string; code?: string; data?: ArtifactToolArgs }
> {
    const storedHash = getStoredTargetHash(record);
    if (!storedHash) {
        return {
            ok: false,
            code: 'stale-target',
            data: { revisionHash: currentRevisionHash },
            errorMessage: `Suggestion "${record.SuggestionID}" cannot be accepted because it lacks a proposal-time target hash.`,
        };
    }

    const parsedAnchor = ParseSuggestionAnchor(record.Anchor, 'diagram');
    const ops = parseDiagramOperationsFromRaw(record.ProposedReplacement);

    if (ops && ops.length > 0) {
        const anchorKind = (parsedAnchor.ElementKind ?? '').trim().toLowerCase();
        if (anchorKind !== 'canvas' && (anchorKind.length > 0 || Boolean(parsedAnchor.ElementId))) {
            const elemRes = resolveAnchoredDiagramElement(doc, parsedAnchor);
            if (elemRes.Ok === false || !matchesDiagramElementSlice(elemRes.Resolved, record.OriginalSlice, true)) {
                return {
                    ok: false,
                    code: 'stale-target',
                    data: { revisionHash: currentRevisionHash },
                    errorMessage: 'Suggestion target changed or was removed since the suggestion was proposed.',
                };
            }
        }
        const currentTargetHash = computeDiagramOpsTargetHash(doc, ops, parsedAnchor);
        if (currentTargetHash !== storedHash) {
            return {
                ok: false,
                code: 'stale-target',
                data: { revisionHash: currentRevisionHash },
                errorMessage: 'Diagram suggestion target has changed since the suggestion was proposed.',
            };
        }

        let validatedOps: DiagramOperation[];
        try {
            const cardChecked = await ValidateDiagramOperationCards(ops, context);
            validatedOps = await resolveAndSanitizeDiagramOpThemes(cardChecked, context);
        } catch (err) {
            return {
                ok: false,
                data: { revisionHash: currentRevisionHash },
                errorMessage: err instanceof Error ? err.message : 'Diagram suggestion contains an invalid or unauthorized card.',
            };
        }
        const applied = ApplyDiagramOperations(doc, validatedOps, {
            ExpectedRevision: currentRevisionHash,
            CanEdit: context?.isEditor ?? true,
        });
        if (applied.Success === false) {
            return { ok: false, code: applied.Code, data: { revisionHash: currentRevisionHash }, errorMessage: applied.Message };
        }
        return {
            ok: true,
            updatedContent: SerializeDiagramJson(applied.Document, false),
            revisionHash: applied.Revision,
        };
    }

    const elemRes = resolveAnchoredDiagramElement(doc, parsedAnchor);
    if (elemRes.Ok === false) {
        return {
            ok: false,
            code: 'stale-target',
            data: { revisionHash: currentRevisionHash },
            errorMessage: elemRes.ErrorMessage,
        };
    }
    if (!matchesDiagramElementSlice(elemRes.Resolved, record.OriginalSlice, false)) {
        return {
            ok: false,
            code: 'stale-target',
            data: { revisionHash: currentRevisionHash },
            errorMessage: `Target ${elemRes.Resolved.Kind} "${elemRes.Resolved.Element.ID}" changed since the suggestion was proposed.`,
        };
    }
    const currentTargetHash = computeDiagramElementTargetHash(elemRes.Resolved);
    if (currentTargetHash !== storedHash) {
        return {
            ok: false,
            code: 'stale-target',
            data: { revisionHash: currentRevisionHash },
            errorMessage: `Target ${elemRes.Resolved.Kind} "${elemRes.Resolved.Element.ID}" has changed since the suggestion was proposed.`,
        };
    }

    const op: DiagramOperation =
        elemRes.Resolved.Kind === 'node'
            ? { Type: 'update_node', NodeID: elemRes.Resolved.Element.ID, Changes: { Label: record.ProposedReplacement } }
            : elemRes.Resolved.Kind === 'annotation'
              ? { Type: 'update_annotation', AnnotationID: elemRes.Resolved.Element.ID, Changes: { Text: record.ProposedReplacement } }
              : elemRes.Resolved.Kind === 'group'
                ? { Type: 'update_group', GroupID: elemRes.Resolved.Element.ID, Changes: { Label: record.ProposedReplacement } }
                : { Type: 'update_edge', EdgeID: elemRes.Resolved.Element.ID, Changes: { Label: record.ProposedReplacement } };

    const applied = ApplyDiagramOperations(doc, [op], {
        ExpectedRevision: currentRevisionHash,
        CanEdit: context?.isEditor ?? true,
    });
    if (applied.Success === false) {
        return { ok: false, code: applied.Code, data: { revisionHash: currentRevisionHash }, errorMessage: applied.Message };
    }
    return {
        ok: true,
        updatedContent: SerializeDiagramJson(applied.Document, false),
        revisionHash: applied.Revision,
    };
}

/** Dispatches any of the 7 shared NW-3 review tools for a Diagram artifact (§2.6, §4.2). */
export async function ExecuteDiagramReviewTool(
    toolName: string,
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext,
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
        const revErr = requireMatchingDiagramRevision('propose_suggestion', input, currentRevisionHash);
        if (revErr) return revErr;
        const proposedReplacement = typeof input.proposedReplacement === 'string' ? input.proposedReplacement : '';
        const proposedOpsForThemeCheck = parseDiagramOperationsFromRaw(proposedReplacement);
        if (proposedOpsForThemeCheck && proposedOpsForThemeCheck.length > 0) {
            try {
                await resolveAndSanitizeDiagramOpThemes(proposedOpsForThemeCheck, context);
            } catch (err) {
                return {
                    success: false,
                    data: { revisionHash: currentRevisionHash, code: 'invalid-brand-kit' },
                    errorMessage: err instanceof Error ? err.message : 'Diagram suggestion references an invalid or inactive Brand Kit.',
                };
            }
        }
        return ExecuteProposeSuggestionTool({
            domain: 'diagram',
            artifactContent: serializedContent,
            input,
            context,
            validateTarget: (anchor, originalSlice) =>
                validateDiagramSuggestionProposal(doc, anchor, originalSlice, proposedReplacement, currentRevisionHash),
        });
    }

    if (toolName === 'review_suggestion') {
        const revErr = requireMatchingDiagramRevision('review_suggestion', input, currentRevisionHash);
        if (revErr) return revErr;
        return ExecuteReviewSuggestionTool({
            domain: 'diagram',
            artifactContent: serializedContent,
            input,
            context,
            applyAcceptedSuggestion: (record) =>
                applyAcceptedDiagramSuggestion(doc, record, currentRevisionHash, context),
        });
    }

    return { success: false, data: null, errorMessage: `Unsupported diagram review tool "${toolName}".` };
}
