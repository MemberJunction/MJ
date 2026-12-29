import { describe, it, expect, vi } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { ArtifactToolManager } from '../ArtifactToolManager';
import { RegisterWorkflowToolRuntimeHost, WorkflowToolLibrary } from '../artifact-tools/WorkflowToolLibrary';
import { AGENT_MANAGER_METADATA_ID } from '../artifact-tools/workflow-visual-tools';
import { ExtractAgentTargetLocation } from '../artifact-presence-locator';

const context = {
    contextUser: { ID: 'claire', Name: 'Claire Dubois' } as UserInfo,
    isEditor: true,
    agentId: AGENT_MANAGER_METADATA_ID,
    agentName: 'Agent Manager',
    provider: {} as IMetadataProvider,
    artifactId: 'icf',
};
const content = JSON.stringify(CreateWorkflowDraft({ Name: 'ICF' }));
const add = { StepID: 'roast', ExpectedRevision: 0, Step: { Name: 'Roast', StartingStep: true, StepType: 'Human' } };

describe('WorkflowToolLibrary', () => {
    const library = new WorkflowToolLibrary();
    it('classifies every tool with typed Mutates/Permission flags and exposes no publishing or live execution tool', () => {
        const defs = library.GetToolList();
        const names = defs.map((t) => t.name);
        const executableEdits = [
            'add_step', 'update_step', 'remove_step', 'connect_steps', 'update_path', 'remove_path',
            'set_trigger', 'remove_trigger', 'set_mapping', 'set_fixture', 'set_agent_fields',
        ];
        for (const editName of executableEdits) {
            const def = defs.find((d) => d.name === editName);
            expect(def?.Mutates, `expected ${editName} Mutates=true`).toBe(true);
            expect(def?.Permission, `expected ${editName} Permission=edit`).toBe('edit');
        }
        const visualEdits = [
            'set_visual_geometry', 'set_visual_edge', 'upsert_visual_group', 'remove_visual_group',
            'upsert_visual_annotation', 'remove_visual_annotation', 'layout_workflow', 'apply_workflow_theme', 'import_flowchart',
        ];
        for (const visualName of visualEdits) {
            const def = defs.find((d) => d.name === visualName);
            expect(def?.Mutates, `expected ${visualName} Mutates=true`).toBe(true);
            expect(def?.Permission, `expected ${visualName} Permission=edit`).toBe('edit');
        }
        expect(defs.find((d) => d.name === 'create_workflow_draft')).toMatchObject({ Mutates: true, Permission: 'create-draft' });
        expect(defs.find((d) => d.name === 'get_workflow')).toMatchObject({ Mutates: false, Permission: 'read' });
        expect(names.some((n) => /publish|live/.test(n))).toBe(false);
        expect(ExtractAgentTargetLocation('add_step', add, content, 'Workflow')).toMatchObject({
            Domain: 'workflow',
            StepID: 'roast',
        });
    });
    it('applies one incremental edit, enforcing revision, identity, Agent Manager ID, and access', async () => {
        const first = await library.InvokeTool('add_step', add, content, context);
        expect(first.data).toMatchObject({ Revision: 1 });
        for (const c of [
            { ...context, isEditor: false },
            { ...context, agentName: 'Builder' },
            { ...context, agentId: '00000000-0000-4000-8000-000000000001' },
            undefined,
        ]) {
            expect((await library.InvokeTool('add_step', add, content, c)).success).toBe(false);
        }
        expect((await library.InvokeTool('add_step', { ...add, ExpectedRevision: 1 }, content, context)).success).toBe(false);
    });
    it('guards Workflow visual commands and denies non-Manager or read-only callers', async () => {
        const added = await library.InvokeTool('add_step', add, content, context);
        const draftAfterAdd = (added.data as { updatedContent: string }).updatedContent;

        const moved = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 1, StepID: 'roast', Position: { X: 160, Y: 120 }, Size: { Width: 260, Height: 96 } },
            draftAfterAdd,
            context,
        );
        expect(moved.success).toBe(true);
        expect(moved.data).toMatchObject({ Revision: 2, StepID: 'roast' });

        const deniedNonManager = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 1, StepID: 'roast', Position: { X: 160, Y: 120 } },
            draftAfterAdd,
            { ...context, agentName: 'Sage' },
        );
        expect(deniedNonManager.success).toBe(false);

        const deniedReadOnly = await library.InvokeTool(
            'upsert_visual_group',
            {
                ExpectedRevision: 1,
                GroupID: 'intake',
                Group: { Kind: 'group', Label: 'Intake', Position: { X: 80, Y: 80 }, Size: { Width: 320, Height: 200 } },
            },
            draftAfterAdd,
            { ...context, isEditor: false },
        );
        expect(deniedReadOnly.success).toBe(false);

        const rejectedExecProposal = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'roast' },
                originalSlice: 'Roast',
                proposedReplacement: JSON.stringify({ Type: 'add_step', StepID: 'sneaky' }),
                rationale: 'Attempt executable op in suggestion',
            },
            draftAfterAdd,
            context,
        );
        expect(rejectedExecProposal.success).toBe(false);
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
