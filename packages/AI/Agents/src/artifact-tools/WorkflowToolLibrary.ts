import { createHash } from 'node:crypto';
import { GetGlobalObjectStore, IsValidUUID, RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BaseArtifactToolLibrary,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type ArtifactToolResult,
    type WorkflowOpenDraftInput,
    type WorkflowOpenDraftOutput,
    type WorkflowPreviewOutput,
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation,
    ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument,
    type WorkflowDraftOperation,
    type WorkflowDraftDiff,
} from '@memberjunction/workflow-studio-core';
import {
    ExecuteArtifactCommentTool,
    ExecuteListSuggestionsTool,
    ExecuteProposeSuggestionTool,
    ExecuteReviewSuggestionTool,
    GetSharedCommentAndSuggestionToolDefinitions,
    ParseSuggestionAnchor,
} from './artifact-comment-suggestion-helper';
import {
    CheckWorkflowAgentManagerAuthority,
    ContainsExecutableWorkflowOperation,
    ExecuteWorkflowVisualTool,
    GetWorkflowVisualToolDefinitions,
    WORKFLOW_VISUAL_TOOL_NAMES,
    type WorkflowDraftWithVisuals,
} from './workflow-visual-tools';
import {
    ApplyWorkflowVisualSuggestion,
    ValidateWorkflowSuggestionTarget,
} from './workflow-visual-suggestion-helper';

export interface WorkflowToolRequest {
    Draft: WorkflowDraftDocument;
    ArtifactID: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
}
/** Deliberately has no live execution, consent or publication capability. */
export interface IWorkflowToolRuntimeHost {
    OpenDraft(input: WorkflowOpenDraftInput, user: UserInfo, provider: IMetadataProvider): Promise<WorkflowOpenDraftOutput>;
    Diff(request: WorkflowToolRequest): Promise<WorkflowDraftDiff>;
    Preview(request: WorkflowToolRequest): Promise<WorkflowPreviewOutput>;
}

function runtimeRegistry(): { WorkflowToolRuntimeHost?: IWorkflowToolRuntimeHost } {
    const store = GetGlobalObjectStore();
    if (!store) throw new Error('Workflow runtime unavailable.');
    return store;
}
export function RegisterWorkflowToolRuntimeHost(host: IWorkflowToolRuntimeHost): void {
    runtimeRegistry().WorkflowToolRuntimeHost = host;
}

const edits: Record<WorkflowDraftOperation['Type'], string[]> = {
    add_step: ['StepID', 'Step'],
    update_step: ['StepID', 'Changes'],
    remove_step: ['StepID'],
    connect_steps: ['PathID', 'Path'],
    update_path: ['PathID', 'Changes'],
    remove_path: ['PathID'],
    set_trigger: ['TriggerID', 'Trigger'],
    remove_trigger: ['TriggerID'],
    set_mapping: ['StepID', 'Field', 'Mapping'],
    set_fixture: ['StepID', 'Fixture'],
    set_agent_fields: ['Changes'],
};
const schema = {
    ExpectedRevision: { type: 'integer', minimum: 0 },
    StepID: { type: 'string' },
    PathID: { type: 'string' },
    TriggerID: { type: 'string' },
    Changes: { type: 'object', description: 'Only changed fields.' },
    Step: {
        type: 'object',
        required: ['Name', 'StepType', 'StartingStep'],
        description: 'Step fields including ActionID, PromptID or SubAgentID as needed.',
    },
    Path: {
        type: 'object',
        required: ['OriginStepID', 'DestinationStepID', 'Priority'],
        description: 'Optionally include Condition, Sequence, DependencyType and ExclusiveGroup.',
    },
    Trigger: {
        type: 'object',
        required: ['Type'],
        description: 'Schedule with Cron and Timezone, EntityEvent with EntityName and InvocationType, or OnDemand.',
    },
    Field: { enum: ['ActionInputMapping', 'ActionOutputMapping'] },
    Mapping: { type: ['object', 'string', 'null'] },
    Fixture: {
        type: ['object', 'null'],
        description: 'FixtureID, SchemaVersion 1 and Synthetic or Redacted Provenance. Never supply raw data.',
    },
};
const reads = {
    get_workflow: 'Read the current draft and revision.',
    validate_workflow: 'Find structural problems without saving.',
    diff_workflow: 'Compare the draft to the live workflow.',
    preview_workflow: 'Simulate without sending changes or consenting to AI calls.',
};
const WORKFLOW_COMMENT_TOOLS = new Set(['list_comments', 'add_comment', 'reply_comment', 'resolve_comment']);

@RegisterClass(BaseArtifactToolLibrary, 'WorkflowToolLibrary')
export class WorkflowToolLibrary extends BaseArtifactToolLibrary {
    /** Workspace entry point shared by direct library invocation and the session manager.
     * The tool receives only name or target ID. It cannot choose the actor or bypass publication. */
    public static async OpenDraft(input: ArtifactToolArgs, context: ArtifactToolExecutionContext): Promise<WorkflowOpenDraftOutput> {
        const auth = CheckWorkflowAgentManagerAuthority(context, false);
        if (!auth.Allowed || !context.provider || !context.contextUser) {
            throw new Error('Only an authenticated Agent Manager workspace can open workflow drafts.');
        }
        const host = runtimeRegistry().WorkflowToolRuntimeHost;
        if (!host) throw new Error('Workflow runtime unavailable.');
        if (Object.keys(input).some(key => key !== 'Name' && key !== 'AgentID'))
            throw new Error('Supply a workflow Name or an existing AgentID.');
        if (input.AgentID !== undefined) {
            if (typeof input.AgentID !== 'string' || !IsValidUUID(input.AgentID)) throw new Error('Invalid workflow AgentID.');
            return host.OpenDraft({ AgentID: input.AgentID }, context.contextUser, context.provider);
        }
        if (typeof input.Name !== 'string' || !input.Name.trim()) throw new Error('A workflow Name is required.');
        return host.OpenDraft({ Name: input.Name.trim() }, context.contextUser, context.provider);
    }

    /** Leaf-owned revision hash over canonical Workflow draft JSON including Revision and visual overlays (§4.3). */
    public ComputeRevisionHash(content: string): string {
        try {
            const parsed = JSON.parse(content) as WorkflowDraftWithVisuals;
            const canonical = JSON.stringify({
                Kind: parsed.Kind,
                SchemaVersion: parsed.SchemaVersion,
                Revision: parsed.Revision,
                Agent: parsed.Agent,
                StepsByID: parsed.StepsByID,
                PathsByID: parsed.PathsByID,
                VisualNodesByID: parsed.VisualNodesByID ?? null,
                VisualEdgesByID: parsed.VisualEdgesByID ?? null,
                VisualGroupsByID: parsed.VisualGroupsByID ?? null,
                VisualAnnotationsByID: parsed.VisualAnnotationsByID ?? null,
                VisualSettings: parsed.VisualSettings ?? null,
            });
            return `wf:${parsed.Revision}:${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`;
        } catch {
            return `wf:raw:${createHash('sha256').update(content).digest('hex').slice(0, 16)}`;
        }
    }

    protected override getSubclassToolList(): ArtifactToolDefinition[] {
        const readTools: ArtifactToolDefinition[] = Object.entries(reads).map(([name, description]) => ({
            name,
            description,
            inputSchema: { type: 'object', properties: {} }, Mutates: false, Permission: 'read' as const,
        }));
        readTools.push({
            name: 'create_workflow_draft',
            description: 'Create a visible draft with Name or open the shared draft for an existing Flow AgentID.',
            inputSchema: { type: 'object', properties: { Name: { type: 'string' }, AgentID: { type: 'string' } }, additionalProperties: false }, Mutates: true, Permission: 'create-draft',
        });
        const editTools: ArtifactToolDefinition[] = Object.entries(edits).map(([name, fields]) => {
            const required = ['ExpectedRevision', ...fields];
            const properties = Object.fromEntries(Object.entries(schema).filter(([k]) => required.includes(k)));
            return {
                name,
                description: name.replaceAll('_', ' ') + ' in the attached draft at the current revision.',
                inputSchema: { type: 'object', properties, required, additionalProperties: false }, Mutates: true, Permission: 'edit' as const,
            };
        });
        return [
            ...readTools,
            ...editTools,
            ...GetWorkflowVisualToolDefinitions(),
            ...GetSharedCommentAndSuggestionToolDefinitions('workflow'),
        ];
    }

    protected override async invokeSubclassTool(
        name: string,
        input: ArtifactToolArgs,
        content: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        try {
            if (!context?.contextUser?.ID) throw new Error('Authenticated workflow caller required.');
            if (name === 'create_workflow_draft') {
                const opened = await WorkflowToolLibrary.OpenDraft(input, context);
                return { success: true, data: opened };
            }

            if (WORKFLOW_COMMENT_TOOLS.has(name)) {
                return ExecuteArtifactCommentTool({ toolName: name, domain: 'workflow', input, context });
            }

            const contentStr = content.toString();
            const draft: WorkflowDraftWithVisuals = JSON.parse(contentStr) as WorkflowDraftWithVisuals;
            if (draft.Kind !== 'Flow' || draft.SchemaVersion !== 1) throw new Error('Expected a v1 Flow draft.');

            if (name === 'list_suggestions') {
                return ExecuteListSuggestionsTool({
                    domain: 'workflow',
                    artifactContent: contentStr,
                    input,
                    context,
                });
            }
            if (name === 'propose_suggestion') {
                const auth = CheckWorkflowAgentManagerAuthority(context, true);
                if (!auth.Allowed) return { success: false, data: null, errorMessage: auth.ErrorMessage };
                const proposed = typeof input.proposedReplacement === 'string' ? input.proposedReplacement : '';
                if (ContainsExecutableWorkflowOperation(proposed)) {
                    return {
                        success: false,
                        data: null,
                        errorMessage: 'Workflow visual suggestions cannot encode executable draft operations.',
                    };
                }
                const currentRev = this.ComputeRevisionHash(contentStr);
                const expectedRev = typeof input.expectedRevisionHash === 'string' ? input.expectedRevisionHash.trim() : '';
                if (!expectedRev) {
                    return {
                        success: false,
                        data: { revisionHash: currentRev, code: 'missing-revision' },
                        errorMessage: 'propose_suggestion requires expectedRevisionHash.',
                    };
                }
                if (expectedRev !== currentRev) {
                    return {
                        success: false,
                        data: { revisionHash: currentRev, code: 'stale-revision' },
                        errorMessage: `Revision mismatch: expected "${expectedRev}", current revision is "${currentRev}".`,
                    };
                }
                return ExecuteProposeSuggestionTool({
                    domain: 'workflow',
                    artifactContent: contentStr,
                    input,
                    context,
                    validateTarget: (anchor, originalSlice) =>
                        ValidateWorkflowSuggestionTarget({
                            Draft: draft,
                            Anchor: anchor,
                            OriginalSlice: originalSlice,
                            ProposedReplacement: proposed,
                            CurrentRevisionHash: currentRev,
                        }),
                });
            }
            if (name === 'review_suggestion') {
                const auth = CheckWorkflowAgentManagerAuthority(context, true);
                if (!auth.Allowed) return { success: false, data: null, errorMessage: auth.ErrorMessage };
                const currentRev = this.ComputeRevisionHash(contentStr);
                const expectedRev = typeof input.expectedRevisionHash === 'string' ? input.expectedRevisionHash.trim() : '';
                if (!expectedRev) {
                    return {
                        success: false,
                        data: { revisionHash: currentRev, code: 'missing-revision' },
                        errorMessage: 'review_suggestion requires expectedRevisionHash.',
                    };
                }
                if (expectedRev !== currentRev) {
                    return {
                        success: false,
                        data: { revisionHash: currentRev, code: 'stale-revision' },
                        errorMessage: `Revision mismatch: expected "${expectedRev}", current revision is "${currentRev}".`,
                    };
                }
                return ExecuteReviewSuggestionTool({
                    domain: 'workflow',
                    artifactContent: contentStr,
                    input,
                    context,
                    applyAcceptedSuggestion: async (record) => {
                        const parsedAnchor = ParseSuggestionAnchor(record.Anchor, 'workflow');
                        const storedTargetHash =
                            typeof record.ExpectedTargetHash === 'string' && record.ExpectedTargetHash.trim()
                                ? record.ExpectedTargetHash.trim()
                                : typeof record['ExpectedRevisionHash'] === 'string' && record['ExpectedRevisionHash'].trim()
                                  ? record['ExpectedRevisionHash'].trim()
                                  : undefined;
                        const applied = await ApplyWorkflowVisualSuggestion({
                            Draft: draft,
                            ProposedReplacement: record.ProposedReplacement,
                            OriginalSlice: record.OriginalSlice,
                            ExpectedTargetHash: storedTargetHash,
                            AnchorElementKind: parsedAnchor.ElementKind,
                            AnchorElementId: parsedAnchor.ElementId,
                            Context: context,
                        });
                        if (applied.Ok === false) {
                            return {
                                ok: false,
                                code: applied.Code,
                                data: { revisionHash: currentRev },
                                errorMessage: applied.ErrorMessage,
                            };
                        }
                        return {
                            ok: true,
                            updatedContent: applied.UpdatedContent,
                            revisionHash: this.ComputeRevisionHash(applied.UpdatedContent),
                            extra: { Revision: applied.UpdatedDraft.Revision },
                        };
                    },
                });
            }

            if (name === 'get_workflow') return { success: true, data: draft };
            if (name === 'validate_workflow') return { success: true, data: ValidateWorkflowDraftStructure(draft) };
            if (name === 'preview_workflow' || name === 'diff_workflow') {
                const host = runtimeRegistry().WorkflowToolRuntimeHost;
                if (!host || !context.provider || !context.artifactId)
                    throw new Error('A saved draft and workflow runtime are required.');
                const request = {
                    Draft: draft,
                    ContextUser: context.contextUser,
                    ArtifactID: context.artifactId,
                    Provider: context.provider,
                };
                return { success: true, data: await (name === 'preview_workflow' ? host.Preview(request) : host.Diff(request)) };
            }

            if (WORKFLOW_VISUAL_TOOL_NAMES.has(name)) {
                return await ExecuteWorkflowVisualTool(name, input, draft, context);
            }

            if (!Object.hasOwn(edits, name)) throw new Error('Unsupported workflow tool.');
            const auth = CheckWorkflowAgentManagerAuthority(context, true);
            if (!auth.Allowed) throw new Error(auth.ErrorMessage);
            const fields = edits[name as WorkflowDraftOperation['Type']];
            if (!fields.every((field) => Object.hasOwn(input, field))) throw new Error('Missing required workflow operation fields.');
            const operation: WorkflowDraftOperation = JSON.parse(JSON.stringify({ ...input, Type: name }));
            const next = ApplyWorkflowDraftOperation(draft, operation);
            // fls-guard: only the caller's authorized draft and the validated edit are returned.
            return { success: true, data: { updatedContent: JSON.stringify(next), Revision: next.Revision } };
        } catch (error) {
            return { success: false, data: null, errorMessage: error instanceof Error ? error.message : 'Workflow edit failed.' };
        }
    }
}
