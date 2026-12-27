import { GetGlobalObjectStore, RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    BaseArtifactToolLibrary,
    type ArtifactToolArgs,
    type ArtifactToolDefinition,
    type ArtifactToolExecutionContext,
    type ArtifactToolResult,
    type WorkflowPreviewOutput,
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation,
    ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument,
    type WorkflowDraftOperation,
    type WorkflowDraftDiff,
} from '@memberjunction/workflow-studio-core';

export interface WorkflowToolRequest {
    Draft: WorkflowDraftDocument;
    ArtifactID: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
}
/** Deliberately has no live execution, consent or publication capability. */
export interface IWorkflowToolRuntimeHost {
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

@RegisterClass(BaseArtifactToolLibrary, 'WorkflowToolLibrary')
export class WorkflowToolLibrary extends BaseArtifactToolLibrary {
    protected override getSubclassToolList(): ArtifactToolDefinition[] {
        const readTools: ArtifactToolDefinition[] = Object.entries(reads).map(([name, description]) => ({
            name,
            description,
            inputSchema: { type: 'object', properties: {} },
        }));
        return readTools.concat(
            Object.entries(edits).map(([name, fields]) => {
                const required = ['ExpectedRevision', ...fields];
                const properties = Object.fromEntries(Object.entries(schema).filter(([k]) => required.includes(k)));
                return {
                    name,
                    description: name.replaceAll('_', ' ') + ' in the attached draft at the current revision.',
                    inputSchema: { type: 'object', properties, required, additionalProperties: false },
                };
            })
        );
    }

    protected override async invokeSubclassTool(
        name: string,
        input: ArtifactToolArgs,
        content: string | Buffer,
        context?: ArtifactToolExecutionContext
    ): Promise<ArtifactToolResult> {
        try {
            if (!context?.contextUser?.ID) throw new Error('Authenticated workflow caller required.');
            const draft: WorkflowDraftDocument = JSON.parse(content.toString());
            if (draft.Kind !== 'Flow' || draft.SchemaVersion !== 1) throw new Error('Expected a v1 Flow draft.');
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
            if (!Object.hasOwn(edits, name)) throw new Error('Unsupported workflow tool.');
            if (!context.isEditor || context.agentName !== 'Agent Manager')
                throw new Error('Only Agent Manager with draft edit access may co-author.');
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
