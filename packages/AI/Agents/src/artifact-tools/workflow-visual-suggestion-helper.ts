/**
 * @fileoverview Applies accepted Workflow visual suggestions through the governed
 * `ExecuteWorkflowVisualTool` pipeline so Agent Manager authority, optimistic concurrency,
 * and schema validation always execute (§4.3).
 */
import type { ArtifactToolArgs, ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import {
    ContainsExecutableWorkflowOperation,
    ExecuteWorkflowVisualTool,
    WORKFLOW_VISUAL_TOOL_NAMES,
    type WorkflowDraftWithVisuals,
} from './workflow-visual-tools';

function isObjectRecord(value: unknown): value is ArtifactToolArgs {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface ParsedWorkflowVisualCommand {
    ToolName: string;
    Input: ArtifactToolArgs;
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

/**
 * Applies an accepted Workflow visual suggestion through the governed `ExecuteWorkflowVisualTool`
 * pipeline (Agent Manager gate, revision increment, validation). Refuses non-visual or unapplicable
 * suggestions with an explicit error so the suggestion stays `Pending` (§4.3).
 */
export function ApplyWorkflowVisualSuggestion(params: {
    Draft: WorkflowDraftWithVisuals;
    ProposedReplacement: string;
    AnchorElementKind?: string;
    AnchorElementId?: string;
    Context?: ArtifactToolExecutionContext;
}): { Ok: true; UpdatedDraft: WorkflowDraftWithVisuals; UpdatedContent: string } | { Ok: false; ErrorMessage: string } {
    if (ContainsExecutableWorkflowOperation(params.ProposedReplacement)) {
        return { Ok: false, ErrorMessage: 'Cannot apply a suggestion encoding an executable workflow operation.' };
    }

    const commands = parseWorkflowVisualCommandsFromReplacement(params.ProposedReplacement);
    if (commands && commands.length > 0) {
        let workingDraft = params.Draft;
        let updatedContent = JSON.stringify(workingDraft);
        for (const cmd of commands) {
            const res = ExecuteWorkflowVisualTool(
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
            workingDraft = JSON.parse(updatedContent) as WorkflowDraftWithVisuals;
        }
        return { Ok: true, UpdatedDraft: workingDraft, UpdatedContent: updatedContent };
    }

    const kind = (params.AnchorElementKind ?? '').trim().toLowerCase();
    const elementId = (params.AnchorElementId ?? '').trim();
    const replacementText = params.ProposedReplacement.trim();
    if (replacementText && elementId && kind === 'group') {
        const existingGroup = params.Draft.VisualGroupsByID?.[elementId];
        if (!existingGroup) {
            return { Ok: false, ErrorMessage: `Visual group "${elementId}" not found in workflow draft.` };
        }
        const res = ExecuteWorkflowVisualTool(
            'upsert_visual_group',
            {
                ExpectedRevision: params.Draft.Revision,
                GroupID: elementId,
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
            UpdatedDraft: JSON.parse(res.data.updatedContent) as WorkflowDraftWithVisuals,
            UpdatedContent: res.data.updatedContent,
        };
    }

    if (replacementText && elementId && kind === 'annotation') {
        const existingAnn = params.Draft.VisualAnnotationsByID?.[elementId];
        if (!existingAnn) {
            return { Ok: false, ErrorMessage: `Visual annotation "${elementId}" not found in workflow draft.` };
        }
        const res = ExecuteWorkflowVisualTool(
            'upsert_visual_annotation',
            {
                ExpectedRevision: params.Draft.Revision,
                AnnotationID: elementId,
                Annotation: {
                    Kind: existingAnn.Kind,
                    Text: replacementText,
                    Position: { X: existingAnn.Position.X, Y: existingAnn.Position.Y },
                    Size: { Width: existingAnn.Size.Width, Height: existingAnn.Size.Height },
                    ...(existingAnn.Anchor ? { Anchor: JSON.parse(JSON.stringify(existingAnn.Anchor)) as ArtifactToolArgs } : {}),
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
            UpdatedDraft: JSON.parse(res.data.updatedContent) as WorkflowDraftWithVisuals,
            UpdatedContent: res.data.updatedContent,
        };
    }

    return {
        Ok: false,
        ErrorMessage:
            'Accepted workflow suggestion must encode a valid visual tool operation (e.g. set_visual_geometry, set_visual_edge, upsert_visual_group, upsert_visual_annotation) or target an existing visual group or annotation.',
    };
}
