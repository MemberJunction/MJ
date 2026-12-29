/**
 * @fileoverview Validates, target-hashes, and applies accepted Workflow visual suggestions
 * through the governed `ExecuteWorkflowVisualTool` pipeline so Agent Manager authority,
 * stale-target detection, optimistic concurrency, and schema validation always execute (§2.6, §4.3).
 */
import { createHash } from 'node:crypto';
import type { ArtifactToolArgs, ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import { CanonicalDiagramJsonStringify } from '@memberjunction/artifacts-core';
import { CanonicalDiagramKey } from '@memberjunction/diagram-core';
import type { ArtifactSuggestionAnchor } from './artifact-comment-suggestion-helper';
import {
    ContainsExecutableWorkflowOperation,
    ExecuteWorkflowVisualTool,
    WORKFLOW_VISUAL_TOOL_NAMES,
} from './workflow-visual-tools';
import type {
    WorkflowDraftDocument,
    WorkflowDraftPath,
    WorkflowDraftStep,
    WorkflowVisualAnnotationRow,
    WorkflowVisualEdgeRow,
    WorkflowVisualGroupRow,
    WorkflowVisualNodeRow,
} from '@memberjunction/workflow-studio-core';

const DEFAULT_STEP_WIDTH = 240; // Fallback Workflow step card width for slice matching when unpositioned
const DEFAULT_STEP_HEIGHT = 88; // Fallback Workflow step card height for slice matching when unpositioned

type WorkflowElementKind = 'step' | 'path' | 'group' | 'annotation';

type ResolvedWorkflowElement =
    | { Kind: 'step'; Key: string; Step: WorkflowDraftStep; Visual?: WorkflowVisualNodeRow; Text: string }
    | { Kind: 'path'; Key: string; Path: WorkflowDraftPath; Visual?: WorkflowVisualEdgeRow; Text: string }
    | { Kind: 'group'; Key: string; Group: WorkflowVisualGroupRow; Text: string }
    | { Kind: 'annotation'; Key: string; Annotation: WorkflowVisualAnnotationRow; Text: string };

interface ParsedWorkflowVisualCommand {
    ToolName: string;
    Input: ArtifactToolArgs;
}

function sha256Hex(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function isObjectRecord(value: unknown): value is ArtifactToolArgs {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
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

function resolveKeyCaseInsensitive<T>(map: Record<string, T> | undefined, key: string): string | undefined {
    if (!map) return undefined;
    if (Object.hasOwn(map, key)) return key;
    const lower = key.toLowerCase();
    return Object.keys(map).find((k) => k.toLowerCase() === lower);
}

function normalizeWorkflowKind(raw: string | undefined): WorkflowElementKind | 'canvas' | '' {
    const k = (raw ?? '').trim().toLowerCase();
    if (k === 'step' || k === 'node') return 'step';
    if (k === 'path' || k === 'edge') return 'path';
    if (k === 'group') return 'group';
    if (k === 'annotation') return 'annotation';
    if (k === 'canvas') return 'canvas';
    return '';
}

function parseWorkflowVisualCommandsFromReplacement(proposedReplacement: string): ParsedWorkflowVisualCommand[] | null {
    const trimmed = proposedReplacement.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return null;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    if (items.length === 0) return null;

    const commands: ParsedWorkflowVisualCommand[] = [];
    for (const item of items) {
        if (!isObjectRecord(item)) return null;
        const toolName =
            typeof item.tool === 'string'
                ? item.tool.trim()
                : typeof item.Type === 'string'
                  ? item.Type.trim()
                  : typeof item.type === 'string'
                    ? item.type.trim()
                    : '';
        if (!toolName || !WORKFLOW_VISUAL_TOOL_NAMES.has(toolName)) {
            return null;
        }
        let opInput: ArtifactToolArgs;
        if (isObjectRecord(item.input)) {
            opInput = { ...item.input };
        } else {
            opInput = {};
            for (const [k, v] of Object.entries(item)) {
                if (k === 'tool' || k === 'Type' || k === 'type') continue;
                if (v !== undefined) opInput[k] = v;
            }
        }
        commands.push({ ToolName: toolName, Input: opInput });
    }
    return commands;
}

function resolveAnchoredWorkflowElement(
    draft: WorkflowDraftDocument,
    elementKind: string | undefined,
    elementId: string | undefined,
): { Ok: true; Resolved: ResolvedWorkflowElement } | { Ok: false; ErrorMessage: string } {
    const normalizedKind = normalizeWorkflowKind(elementKind);
    const trimmedId = (elementId ?? '').trim();
    if (!normalizedKind || normalizedKind === 'canvas' || !trimmedId) {
        return {
            Ok: false,
            ErrorMessage: 'Workflow suggestion anchor must specify elementKind (step, path, group, annotation) and elementId.',
        };
    }

    if (normalizedKind === 'step') {
        const key = resolveKeyCaseInsensitive(draft.StepsByID, trimmedId);
        if (!key) return { Ok: false, ErrorMessage: `Target step "${trimmedId}" was not found in workflow draft.` };
        const step = draft.StepsByID[key];
        const vKey = resolveKeyCaseInsensitive(draft.VisualNodesByID, key);
        const visual = vKey ? draft.VisualNodesByID?.[vKey] : undefined;
        return { Ok: true, Resolved: { Kind: 'step', Key: key, Step: step, Visual: visual, Text: step.Name ?? '' } };
    }
    if (normalizedKind === 'path') {
        const key = resolveKeyCaseInsensitive(draft.PathsByID, trimmedId);
        if (!key) return { Ok: false, ErrorMessage: `Target path "${trimmedId}" was not found in workflow draft.` };
        const path = draft.PathsByID[key];
        const vKey = resolveKeyCaseInsensitive(draft.VisualEdgesByID, key);
        const visual = vKey ? draft.VisualEdgesByID?.[vKey] : undefined;
        return { Ok: true, Resolved: { Kind: 'path', Key: key, Path: path, Visual: visual, Text: path.Description ?? '' } };
    }
    if (normalizedKind === 'group') {
        const key = resolveKeyCaseInsensitive(draft.VisualGroupsByID, trimmedId);
        if (!key) return { Ok: false, ErrorMessage: `Target visual group "${trimmedId}" was not found in workflow draft.` };
        const group = draft.VisualGroupsByID![key];
        return { Ok: true, Resolved: { Kind: 'group', Key: key, Group: group, Text: group.Label ?? '' } };
    }
    const key = resolveKeyCaseInsensitive(draft.VisualAnnotationsByID, trimmedId);
    if (!key) return { Ok: false, ErrorMessage: `Target visual annotation "${trimmedId}" was not found in workflow draft.` };
    const annotation = draft.VisualAnnotationsByID![key];
    return { Ok: true, Resolved: { Kind: 'annotation', Key: key, Annotation: annotation, Text: annotation.Text ?? '' } };
}

function matchesJsonSubset(sliceObj: Record<string, unknown>, candidates: ReadonlyArray<Record<string, unknown>>): boolean {
    const keys = Object.keys(sliceObj);
    if (keys.length === 0) return false;
    return candidates.some((cand) =>
        keys.every((k) => Object.hasOwn(cand, k) && deepEqualValue(sliceObj[k], cand[k])),
    );
}

function matchesWorkflowElementSlice(
    resolved: ResolvedWorkflowElement,
    originalSlice: string,
    isVisualCommand: boolean,
): boolean {
    if (isVisualCommand && originalSlice === '') return true;
    if (originalSlice === resolved.Text) return true;
    if (!isVisualCommand) return false;

    const trimmed = originalSlice.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        const sliceObj = parsed as Record<string, unknown>;
        if (resolved.Kind === 'step') {
            const pos = { X: resolved.Visual?.Position?.X ?? resolved.Step.PositionX ?? 0, Y: resolved.Visual?.Position?.Y ?? resolved.Step.PositionY ?? 0 };
            const size = { Width: resolved.Visual?.Size?.Width ?? resolved.Step.Width ?? DEFAULT_STEP_WIDTH, Height: resolved.Visual?.Size?.Height ?? resolved.Step.Height ?? DEFAULT_STEP_HEIGHT };
            const visualCombined = { ...(resolved.Visual ?? {}), Position: pos, Size: size };
            return matchesJsonSubset(sliceObj, [pos, size, visualCombined, resolved.Step as unknown as Record<string, unknown>]);
        }
        if (resolved.Kind === 'path') {
            return matchesJsonSubset(sliceObj, [(resolved.Visual ?? {}) as Record<string, unknown>, resolved.Path as unknown as Record<string, unknown>]);
        }
        if (resolved.Kind === 'group') {
            return matchesJsonSubset(sliceObj, [resolved.Group.Position as unknown as Record<string, unknown>, resolved.Group.Size as unknown as Record<string, unknown>, resolved.Group as unknown as Record<string, unknown>]);
        }
        return matchesJsonSubset(sliceObj, [resolved.Annotation.Position as unknown as Record<string, unknown>, resolved.Annotation.Size as unknown as Record<string, unknown>, resolved.Annotation as unknown as Record<string, unknown>]);
    } catch {
        return false;
    }
}

function validateVisualCommandTargets(
    draft: WorkflowDraftDocument,
    commands: readonly ParsedWorkflowVisualCommand[],
): string | null {
    const createdGroups = new Set<string>();
    const createdAnnotations = new Set<string>();
    for (const cmd of commands) {
        switch (cmd.ToolName) {
            case 'set_visual_geometry': {
                const stepId = typeof cmd.Input.StepID === 'string' ? cmd.Input.StepID.trim() : '';
                if (!stepId || !resolveKeyCaseInsensitive(draft.StepsByID, stepId)) {
                    return `Workflow visual command set_visual_geometry references nonexistent step "${stepId}".`;
                }
                if (typeof cmd.Input.GroupID === 'string' && cmd.Input.GroupID.trim()) {
                    const gid = cmd.Input.GroupID.trim();
                    if (!createdGroups.has(gid.toLowerCase()) && !resolveKeyCaseInsensitive(draft.VisualGroupsByID, gid)) {
                        return `Workflow visual command set_visual_geometry references nonexistent group "${gid}".`;
                    }
                }
                break;
            }
            case 'set_visual_edge': {
                const pathId = typeof cmd.Input.PathID === 'string' ? cmd.Input.PathID.trim() : '';
                if (!pathId || !resolveKeyCaseInsensitive(draft.PathsByID, pathId)) {
                    return `Workflow visual command set_visual_edge references nonexistent path "${pathId}".`;
                }
                break;
            }
            case 'upsert_visual_group': {
                if (typeof cmd.Input.GroupID === 'string' && cmd.Input.GroupID.trim()) {
                    createdGroups.add(cmd.Input.GroupID.trim().toLowerCase());
                }
                break;
            }
            case 'remove_visual_group': {
                const gid = typeof cmd.Input.GroupID === 'string' ? cmd.Input.GroupID.trim() : '';
                if (!gid || (!createdGroups.has(gid.toLowerCase()) && !resolveKeyCaseInsensitive(draft.VisualGroupsByID, gid))) {
                    return `Workflow visual command remove_visual_group references nonexistent group "${gid}".`;
                }
                break;
            }
            case 'upsert_visual_annotation': {
                if (typeof cmd.Input.AnnotationID === 'string' && cmd.Input.AnnotationID.trim()) {
                    createdAnnotations.add(cmd.Input.AnnotationID.trim().toLowerCase());
                }
                break;
            }
            case 'remove_visual_annotation': {
                const aid = typeof cmd.Input.AnnotationID === 'string' ? cmd.Input.AnnotationID.trim() : '';
                if (!aid || (!createdAnnotations.has(aid.toLowerCase()) && !resolveKeyCaseInsensitive(draft.VisualAnnotationsByID, aid))) {
                    return `Workflow visual command remove_visual_annotation references nonexistent annotation "${aid}".`;
                }
                break;
            }
            default:
                break;
        }
    }
    return null;
}

function collectWorkflowCommandTargetSlice(
    draft: WorkflowDraftDocument,
    commands: readonly ParsedWorkflowVisualCommand[],
    anchorKind: WorkflowElementKind | 'canvas' | '',
    anchorId: string,
): Record<string, unknown> {
    const targets: Record<string, unknown> = {};
    const addStep = (rawId: string): void => {
        const key = resolveKeyCaseInsensitive(draft.StepsByID, rawId);
        const vKey = resolveKeyCaseInsensitive(draft.VisualNodesByID, key ?? rawId);
        targets[`step:${CanonicalDiagramKey(key ?? rawId)}`] = {
            Step: key ? draft.StepsByID[key] : null,
            Visual: vKey ? (draft.VisualNodesByID?.[vKey] ?? null) : null,
        };
    };
    const addPath = (rawId: string): void => {
        const key = resolveKeyCaseInsensitive(draft.PathsByID, rawId);
        const vKey = resolveKeyCaseInsensitive(draft.VisualEdgesByID, key ?? rawId);
        targets[`path:${CanonicalDiagramKey(key ?? rawId)}`] = {
            Path: key ? draft.PathsByID[key] : null,
            Visual: vKey ? (draft.VisualEdgesByID?.[vKey] ?? null) : null,
        };
    };
    const addGroup = (rawId: string): void => {
        const key = resolveKeyCaseInsensitive(draft.VisualGroupsByID, rawId);
        targets[`group:${CanonicalDiagramKey(key ?? rawId)}`] = key ? (draft.VisualGroupsByID?.[key] ?? null) : null;
    };
    const addAnnotation = (rawId: string): void => {
        const key = resolveKeyCaseInsensitive(draft.VisualAnnotationsByID, rawId);
        targets[`annotation:${CanonicalDiagramKey(key ?? rawId)}`] = key ? (draft.VisualAnnotationsByID?.[key] ?? null) : null;
    };

    for (const cmd of commands) {
        switch (cmd.ToolName) {
            case 'set_visual_geometry':
                if (typeof cmd.Input.StepID === 'string' && cmd.Input.StepID.trim()) addStep(cmd.Input.StepID.trim());
                if (typeof cmd.Input.GroupID === 'string' && cmd.Input.GroupID.trim()) addGroup(cmd.Input.GroupID.trim());
                break;
            case 'set_visual_edge':
                if (typeof cmd.Input.PathID === 'string' && cmd.Input.PathID.trim()) addPath(cmd.Input.PathID.trim());
                break;
            case 'upsert_visual_group':
            case 'remove_visual_group':
                if (typeof cmd.Input.GroupID === 'string' && cmd.Input.GroupID.trim()) addGroup(cmd.Input.GroupID.trim());
                break;
            case 'upsert_visual_annotation':
            case 'remove_visual_annotation':
                if (typeof cmd.Input.AnnotationID === 'string' && cmd.Input.AnnotationID.trim()) addAnnotation(cmd.Input.AnnotationID.trim());
                break;
            case 'layout_workflow':
                targets['layout:steps'] = draft.StepsByID;
                targets['layout:visualNodes'] = draft.VisualNodesByID ?? null;
                targets['layout:direction'] = draft.VisualSettings?.Direction ?? null;
                break;
            case 'apply_workflow_theme':
                targets['settings:theme'] = draft.VisualSettings?.Theme ?? null;
                break;
            case 'import_flowchart':
                targets['import:groups'] = draft.VisualGroupsByID ?? null;
                targets['import:annotations'] = draft.VisualAnnotationsByID ?? null;
                break;
        }
    }

    if (anchorId) {
        if (anchorKind === 'step') addStep(anchorId);
        else if (anchorKind === 'path') addPath(anchorId);
        else if (anchorKind === 'group') addGroup(anchorId);
        else if (anchorKind === 'annotation') addAnnotation(anchorId);
    }
    return targets;
}

/** Computes a deterministic target hash for a Workflow suggestion over all touched visual/anchored elements (§2.6, §4.3). */
export function ComputeWorkflowSuggestionTargetHash(params: {
    Draft: WorkflowDraftDocument;
    ProposedReplacement: string;
    AnchorElementKind?: string;
    AnchorElementId?: string;
}): string {
    const commands = parseWorkflowVisualCommandsFromReplacement(params.ProposedReplacement) ?? [];
    const anchorKind = normalizeWorkflowKind(params.AnchorElementKind);
    const anchorId = (params.AnchorElementId ?? '').trim();
    const targets = collectWorkflowCommandTargetSlice(params.Draft, commands, anchorKind, anchorId);
    return sha256Hex(CanonicalDiagramJsonStringify({ Scope: 'workflow-suggestion-target', Targets: targets }));
}

/** Validates a Workflow suggestion's anchor, target existence, and `originalSlice`, returning its expected target hash (§2.6, §4.3). */
export function ValidateWorkflowSuggestionTarget(params: {
    Draft: WorkflowDraftDocument;
    Anchor: ArtifactSuggestionAnchor;
    OriginalSlice: string;
    ProposedReplacement: string;
    CurrentRevisionHash: string;
}):
    | { ok: true; resolvedAnchor: ArtifactSuggestionAnchor; expectedTargetHash: string }
    | { ok: false; errorMessage: string; code: string; data: ArtifactToolArgs } {
    if (params.Anchor.PageId && params.Anchor.PageId.trim().toLowerCase() !== 'flow') {
        return {
            ok: false,
            code: 'target-not-found',
            data: { revisionHash: params.CurrentRevisionHash },
            errorMessage: `Workflow drafts have a single logical page "flow"; page "${params.Anchor.PageId}" was not found.`,
        };
    }

    const commands = parseWorkflowVisualCommandsFromReplacement(params.ProposedReplacement);
    const anchorKind = normalizeWorkflowKind(params.Anchor.ElementKind);

    if (commands && commands.length > 0) {
        let resolvedAnchor: ArtifactSuggestionAnchor = { ...params.Anchor, Domain: 'workflow', PageId: 'flow' };
        if (anchorKind !== 'canvas' && (anchorKind !== '' || Boolean(params.Anchor.ElementId))) {
            const elemRes = resolveAnchoredWorkflowElement(params.Draft, params.Anchor.ElementKind, params.Anchor.ElementId);
            if (elemRes.Ok === false) {
                return {
                    ok: false,
                    code: 'target-not-found',
                    data: { revisionHash: params.CurrentRevisionHash },
                    errorMessage: elemRes.ErrorMessage,
                };
            }
            if (!matchesWorkflowElementSlice(elemRes.Resolved, params.OriginalSlice, true)) {
                return {
                    ok: false,
                    code: 'original-slice-mismatch',
                    data: { revisionHash: params.CurrentRevisionHash },
                    errorMessage: `originalSlice does not match target ${elemRes.Resolved.Kind} "${elemRes.Resolved.Key}".`,
                };
            }
            resolvedAnchor = {
                ...resolvedAnchor,
                ElementKind: elemRes.Resolved.Kind,
                ElementId: elemRes.Resolved.Key,
            };
        }

        const cmdErr = validateVisualCommandTargets(params.Draft, commands);
        if (cmdErr) {
            return {
                ok: false,
                code: 'target-not-found',
                data: { revisionHash: params.CurrentRevisionHash },
                errorMessage: cmdErr,
            };
        }
        return {
            ok: true,
            resolvedAnchor,
            expectedTargetHash: ComputeWorkflowSuggestionTargetHash({
                Draft: params.Draft,
                ProposedReplacement: params.ProposedReplacement,
                AnchorElementKind: resolvedAnchor.ElementKind,
                AnchorElementId: resolvedAnchor.ElementId,
            }),
        };
    }

    const elemRes = resolveAnchoredWorkflowElement(params.Draft, params.Anchor.ElementKind, params.Anchor.ElementId);
    if (elemRes.Ok === false) {
        return {
            ok: false,
            code: 'target-not-found',
            data: { revisionHash: params.CurrentRevisionHash },
            errorMessage: elemRes.ErrorMessage,
        };
    }
    if (elemRes.Resolved.Kind !== 'group' && elemRes.Resolved.Kind !== 'annotation') {
        return {
            ok: false,
            code: 'unsupported-workflow-suggestion-target',
            data: { revisionHash: params.CurrentRevisionHash },
            errorMessage: `Workflow text suggestions are only supported for decorative groups and annotations; use a structured visual tool command for ${elemRes.Resolved.Kind} "${elemRes.Resolved.Key}".`,
        };
    }
    if (!matchesWorkflowElementSlice(elemRes.Resolved, params.OriginalSlice, false)) {
        return {
            ok: false,
            code: 'original-slice-mismatch',
            data: { revisionHash: params.CurrentRevisionHash },
            errorMessage: `originalSlice "${params.OriginalSlice}" does not match current ${elemRes.Resolved.Kind} "${elemRes.Resolved.Key}" text "${elemRes.Resolved.Text}".`,
        };
    }
    const resolvedAnchor: ArtifactSuggestionAnchor = {
        ...params.Anchor,
        Domain: 'workflow',
        PageId: 'flow',
        ElementKind: elemRes.Resolved.Kind,
        ElementId: elemRes.Resolved.Key,
    };
    return {
        ok: true,
        resolvedAnchor,
        expectedTargetHash: ComputeWorkflowSuggestionTargetHash({
            Draft: params.Draft,
            ProposedReplacement: params.ProposedReplacement,
            AnchorElementKind: resolvedAnchor.ElementKind,
            AnchorElementId: resolvedAnchor.ElementId,
        }),
    };
}

/**
 * Applies an accepted Workflow visual suggestion through the governed `ExecuteWorkflowVisualTool`
 * pipeline (stale-target check, Agent Manager gate, revision increment, validation). Refuses
 * stale, non-visual, or unapplicable suggestions with an explicit error so the suggestion stays `Pending` (§2.6, §4.3).
 */
export async function ApplyWorkflowVisualSuggestion(params: {
    Draft: WorkflowDraftDocument;
    ProposedReplacement: string;
    OriginalSlice: string;
    ExpectedTargetHash?: string;
    AnchorElementKind?: string;
    AnchorElementId?: string;
    Context?: ArtifactToolExecutionContext;
}): Promise<
    | { Ok: true; UpdatedDraft: WorkflowDraftDocument; UpdatedContent: string }
    | { Ok: false; Code?: string; ErrorMessage: string }
> {
    if (ContainsExecutableWorkflowOperation(params.ProposedReplacement)) {
        return { Ok: false, ErrorMessage: 'Cannot apply a suggestion encoding an executable workflow operation.' };
    }

    const storedHash = (params.ExpectedTargetHash ?? '').trim();
    if (!storedHash) {
        return {
            Ok: false,
            Code: 'stale-target',
            ErrorMessage: 'Workflow suggestion cannot be accepted because it lacks a proposal-time target hash.',
        };
    }

    const currentTargetHash = ComputeWorkflowSuggestionTargetHash({
        Draft: params.Draft,
        ProposedReplacement: params.ProposedReplacement,
        AnchorElementKind: params.AnchorElementKind,
        AnchorElementId: params.AnchorElementId,
    });
    if (currentTargetHash !== storedHash) {
        return {
            Ok: false,
            Code: 'stale-target',
            ErrorMessage: 'Workflow suggestion target has changed since the suggestion was proposed.',
        };
    }

    const commands = parseWorkflowVisualCommandsFromReplacement(params.ProposedReplacement);
    if (commands && commands.length > 0) {
        let workingDraft = params.Draft;
        let updatedContent = JSON.stringify(workingDraft);
        for (const cmd of commands) {
            const res = await ExecuteWorkflowVisualTool(
                cmd.ToolName,
                { ...cmd.Input, ExpectedRevision: workingDraft.Revision },
                workingDraft,
                params.Context,
            );
            if (!res.success || !isObjectRecord(res.data) || typeof res.data.updatedContent !== 'string') {
                return {
                    Ok: false,
                    ErrorMessage: res.errorMessage ?? `Failed to apply workflow visual suggestion operation '${cmd.ToolName}'.`,
                };
            }
            updatedContent = res.data.updatedContent;
            workingDraft = JSON.parse(updatedContent) as WorkflowDraftDocument;
        }
        return { Ok: true, UpdatedDraft: workingDraft, UpdatedContent: updatedContent };
    }

    const kind = normalizeWorkflowKind(params.AnchorElementKind);
    const elementId = (params.AnchorElementId ?? '').trim();
    const replacementText = params.ProposedReplacement.trim();
    if (replacementText && elementId && kind === 'group') {
        const groupKey = resolveKeyCaseInsensitive(params.Draft.VisualGroupsByID, elementId);
        const existingGroup = groupKey ? params.Draft.VisualGroupsByID?.[groupKey] : undefined;
        if (!groupKey || !existingGroup) {
            return { Ok: false, Code: 'stale-target', ErrorMessage: `Visual group "${elementId}" not found in workflow draft.` };
        }
        if (existingGroup.Label !== params.OriginalSlice) {
            return { Ok: false, Code: 'stale-target', ErrorMessage: `Visual group "${groupKey}" changed since the suggestion was proposed.` };
        }
        const res = await ExecuteWorkflowVisualTool(
            'upsert_visual_group',
            {
                ExpectedRevision: params.Draft.Revision,
                GroupID: groupKey,
                Group: {
                    Kind: existingGroup.Kind,
                    Label: replacementText,
                    Position: { X: existingGroup.Position.X, Y: existingGroup.Position.Y },
                    Size: { Width: existingGroup.Size.Width, Height: existingGroup.Size.Height },
                    ...(existingGroup.ParentGroupID !== undefined ? { ParentGroupID: existingGroup.ParentGroupID } : {}),
                    ...(existingGroup.Orientation ? { Orientation: existingGroup.Orientation } : {}),
                    ...(existingGroup.AccentToken ? { AccentToken: existingGroup.AccentToken } : {}),
                },
            },
            params.Draft,
            params.Context,
        );
        if (!res.success || !isObjectRecord(res.data) || typeof res.data.updatedContent !== 'string') {
            return { Ok: false, ErrorMessage: res.errorMessage ?? 'Failed to update workflow visual group label.' };
        }
        return {
            Ok: true,
            UpdatedDraft: JSON.parse(res.data.updatedContent) as WorkflowDraftDocument,
            UpdatedContent: res.data.updatedContent,
        };
    }

    if (replacementText && elementId && kind === 'annotation') {
        const annKey = resolveKeyCaseInsensitive(params.Draft.VisualAnnotationsByID, elementId);
        const existingAnn = annKey ? params.Draft.VisualAnnotationsByID?.[annKey] : undefined;
        if (!annKey || !existingAnn) {
            return { Ok: false, Code: 'stale-target', ErrorMessage: `Visual annotation "${elementId}" not found in workflow draft.` };
        }
        if (existingAnn.Text !== params.OriginalSlice) {
            return { Ok: false, Code: 'stale-target', ErrorMessage: `Visual annotation "${annKey}" changed since the suggestion was proposed.` };
        }
        const res = await ExecuteWorkflowVisualTool(
            'upsert_visual_annotation',
            {
                ExpectedRevision: params.Draft.Revision,
                AnnotationID: annKey,
                Annotation: {
                    Kind: existingAnn.Kind,
                    Text: replacementText,
                    Position: { X: existingAnn.Position.X, Y: existingAnn.Position.Y },
                    Size: { Width: existingAnn.Size.Width, Height: existingAnn.Size.Height },
                    ...(existingAnn.Anchor ? { Anchor: JSON.parse(JSON.stringify(existingAnn.Anchor)) as ArtifactToolArgs } : {}),
                    ...(existingAnn.Tone ? { Tone: existingAnn.Tone } : {}),
                    ...(existingAnn.AccentToken ? { AccentToken: existingAnn.AccentToken } : {}),
                },
            },
            params.Draft,
            params.Context,
        );
        if (!res.success || !isObjectRecord(res.data) || typeof res.data.updatedContent !== 'string') {
            return { Ok: false, ErrorMessage: res.errorMessage ?? 'Failed to update workflow visual annotation text.' };
        }
        return {
            Ok: true,
            UpdatedDraft: JSON.parse(res.data.updatedContent) as WorkflowDraftDocument,
            UpdatedContent: res.data.updatedContent,
        };
    }

    return {
        Ok: false,
        ErrorMessage:
            'Accepted workflow suggestion must encode a valid visual tool operation (e.g. set_visual_geometry, set_visual_edge, upsert_visual_group, upsert_visual_annotation) or target an existing visual group or annotation.',
    };
}
