import { describe, it, expect, vi } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { ArtifactToolManager } from '../ArtifactToolManager';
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
    it('creates a visible draft without attachments and registers it for incremental edits in the same turn', async () => {
        const Draft = CreateWorkflowDraft({Name:'Review'});
        const OpenDraft = vi.fn().mockResolvedValue({ArtifactID:'draft',ArtifactVersionID:'v1',VersionNumber:1,Draft});
        RegisterWorkflowToolRuntimeHost({ OpenDraft, Diff:vi.fn(), Preview:vi.fn() });
        const manager = new ArtifactToolManager();
        manager.Initialize([], context);
        expect(manager.GetAvailableToolNames()).toContain('create_workflow_draft');
        const call = { artifactId:'workspace', tool:'create_workflow_draft', input:{Name:'Review'} };
        const result = await manager.ExecuteToolCall(call);
        expect(result.result.success, result.result.errorMessage).toBe(true);
        expect(OpenDraft).toHaveBeenCalledWith({Name:'Review'},context.contextUser,context.provider);
        expect(manager.GetTouchedArtifacts()).toMatchObject([{ArtifactID:'draft',ArtifactTypeName:'Workflow',Operation:'created'}]);
        expect(manager.ExportInputArtifacts()).toMatchObject([{artifactId:'draft',typeName:'Workflow',content:JSON.stringify(Draft)}]);
        expect(result.result.data).toMatchObject({alphaId:'A',Revision:0,availableTools:expect.arrayContaining(['add_step'])});
        const edited = await library.InvokeTool('add_step', add, manager.ExportInputArtifacts()![0].content, context);
        expect(edited.data).toMatchObject({Revision:1});
        manager.Initialize([], {...context,agentName:'Builder'});
        expect((await manager.ExecuteToolCall(call)).result.success).toBe(false);
        expect(OpenDraft).toHaveBeenCalledOnce();
    });

    it('passes trusted context only, never accepting model-supplied consent', async () => {
        const Preview = vi.fn();
        RegisterWorkflowToolRuntimeHost({ OpenDraft: vi.fn(), Diff: vi.fn(), Preview });
        await library.InvokeTool('preview_workflow', { AllowAIExecution: true }, content, context);
        expect(Preview).toHaveBeenCalledWith({
            Draft: JSON.parse(content),
            Provider: context.provider,
            ContextUser: context.contextUser,
            ArtifactID: 'icf',
        });
    });
});
