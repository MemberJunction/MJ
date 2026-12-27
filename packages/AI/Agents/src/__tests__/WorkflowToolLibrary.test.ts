import { describe, it, expect, vi } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { RegisterWorkflowToolRuntimeHost, WorkflowToolLibrary } from '../artifact-tools/WorkflowToolLibrary';
import { ExtractAgentTargetLocation, MUTATING_ARTIFACT_TOOL_NAMES } from '../artifact-presence-locator';

const context = {
    contextUser: { ID: 'claire', Name: 'Claire Dubois' } as UserInfo,
    isEditor: true,
    agentName: 'Agent Manager',
    provider: {} as IMetadataProvider,
    artifactId: 'icf',
};
const content = JSON.stringify(CreateWorkflowDraft({ Name: 'ICF' }));
const add = { StepID: 'roast', ExpectedRevision: 0, Step: { Name: 'Roast', StartingStep: true, StepType: 'Human' } };

describe('WorkflowToolLibrary', () => {
    const library = new WorkflowToolLibrary();
    it('registers every edit for presence and exposes no publishing or live execution tool', () => {
        const names = library.GetToolList().map((t) => t.name);
        expect(names.filter((n) => MUTATING_ARTIFACT_TOOL_NAMES.has(n))).toHaveLength(11);
        expect(names.some((n) => /publish|live/.test(n))).toBe(false);
        expect(ExtractAgentTargetLocation('add_step', add, content, 'Workflow')).toMatchObject({
            Domain: 'workflow',
            StepID: 'roast',
        });
    });
    it('applies one incremental edit, enforcing revision, identity and access', async () => {
        const first = await library.InvokeTool('add_step', add, content, context);
        expect(first.data).toMatchObject({ Revision: 1 });
        for (const c of [{ ...context, isEditor: false }, { ...context, agentName: 'Builder' }, undefined]) {
            expect((await library.InvokeTool('add_step', add, content, c)).success).toBe(false);
        }
        expect((await library.InvokeTool('add_step', { ...add, ExpectedRevision: 1 }, content, context)).success).toBe(false);
    });
    it('passes trusted context only, never accepting model-supplied consent', async () => {
        const Preview = vi.fn();
        RegisterWorkflowToolRuntimeHost({ Diff: vi.fn(), Preview });
        await library.InvokeTool('preview_workflow', { AllowAIExecution: true }, content, context);
        expect(Preview).toHaveBeenCalledWith({
            Draft: JSON.parse(content),
            Provider: context.provider,
            ContextUser: context.contextUser,
            ArtifactID: 'icf',
        });
    });
});
