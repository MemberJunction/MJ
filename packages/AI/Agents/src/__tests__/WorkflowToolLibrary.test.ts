import { afterEach, describe, it, expect, vi } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJBrandKitEntity, type ResolvedBrandKit } from '@memberjunction/core-entities';
import {
    CreateWorkflowDraft,
    WORKFLOW_VISUAL_EDGE_ROUTINGS,
    WORKFLOW_VISUAL_NODE_SHAPES,
    type WorkflowDraftDocument,
} from '@memberjunction/workflow-studio-core';
import { ArtifactToolManager } from '../ArtifactToolManager';
import { RegisterWorkflowToolRuntimeHost, WorkflowToolLibrary } from '../artifact-tools/WorkflowToolLibrary';
import { AGENT_MANAGER_METADATA_ID } from '../artifact-tools/workflow-visual-tools';
import { ExtractAgentTargetLocation, SetArtifactLiveContentReaderHook } from '../artifact-presence-locator';
import { ClearStoredArtifactSuggestions } from '../artifact-tools/artifact-comment-suggestion-helper';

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
    afterEach(() => {
        SetArtifactLiveContentReaderHook(null);
        ClearStoredArtifactSuggestions();
        vi.restoreAllMocks();
    });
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
            { ...context, agentId: undefined },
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

        const deniedMissingId = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 1, StepID: 'roast', Position: { X: 160, Y: 120 } },
            draftAfterAdd,
            { ...context, agentId: undefined },
        );
        expect(deniedMissingId.success).toBe(false);
        expect(deniedMissingId.errorMessage).toMatch(/Agent Manager agent ID/i);

        const deniedWrongId = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 1, StepID: 'roast', Position: { X: 160, Y: 120 } },
            draftAfterAdd,
            { ...context, agentId: '00000000-0000-4000-8000-000000000002' },
        );
        expect(deniedWrongId.success).toBe(false);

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
                expectedRevisionHash: library.ComputeRevisionHash(draftAfterAdd),
            },
            draftAfterAdd,
            context,
        );
        expect(rejectedExecProposal.success).toBe(false);
    });

    it('applies accepted Workflow visual suggestions through the governed visual path and leaves unapplicable suggestions Pending (F-3)', async () => {
        ClearStoredArtifactSuggestions();
        const added = await library.InvokeTool('add_step', add, content, context);
        const draftAfterAdd = (added.data as { updatedContent: string }).updatedContent;
        const revHash = library.ComputeRevisionHash(draftAfterAdd);

        // 1. Propose a set_visual_geometry suggestion, reload via live reader Configuration, accept, and verify actual mutation
        const proposedGeom = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'roast' },
                originalSlice: '{"X":0,"Y":0}',
                proposedReplacement: JSON.stringify({
                    tool: 'set_visual_geometry',
                    input: { StepID: 'roast', Position: { X: 320, Y: 160 }, Size: { Width: 280, Height: 96 } },
                }),
                rationale: 'Align Roast step in primary lane',
                expectedRevisionHash: revHash,
            },
            draftAfterAdd,
            context,
        );
        expect(proposedGeom.success, proposedGeom.errorMessage).toBe(true);
        const geomData = proposedGeom.data as { suggestionId: string; configurationPatch: { suggestions: unknown[] } };
        const persistedCfg = JSON.stringify(geomData.configurationPatch);

        ClearStoredArtifactSuggestions();
        SetArtifactLiveContentReaderHook(async () => ({ Content: draftAfterAdd, Configuration: persistedCfg }));

        const acceptedGeom = await library.InvokeTool(
            'review_suggestion',
            { suggestionId: geomData.suggestionId, decision: 'accept', expectedRevisionHash: revHash },
            draftAfterAdd,
            context,
        );
        expect(acceptedGeom.success, acceptedGeom.errorMessage).toBe(true);
        const updatedJson = (acceptedGeom.data as { updatedContent: string }).updatedContent;
        expect(updatedJson).not.toBe(draftAfterAdd);
        const parsedAfter = JSON.parse(updatedJson) as WorkflowDraftDocument;
        expect(parsedAfter.Revision).toBe(2);
        expect(parsedAfter.VisualNodesByID?.roast?.Position).toEqual({ X: 320, Y: 160 });
        expect(parsedAfter.StepsByID.roast.PositionX).toBe(320);
        expect(parsedAfter.StepsByID.roast.PositionY).toBe(160);

        // 2. Propose an unapplicable plain-text suggestion targeting an executable step -> accepting refuses and leaves it Pending
        SetArtifactLiveContentReaderHook(null);
        ClearStoredArtifactSuggestions();
        const revHash2 = library.ComputeRevisionHash(updatedJson);
        const proposedPlain = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'roast' },
                originalSlice: 'Roast',
                proposedReplacement: 'Rename step directly via prose',
                rationale: 'Not a visual operation',
                expectedRevisionHash: revHash2,
            },
            updatedJson,
            context,
        );
        expect(proposedPlain.success).toBe(false);
        expect((proposedPlain.data as { code?: string }).code).toBe('unsupported-workflow-suggestion-target');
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

    it('publishes real Diagram shape/routing enums and rejects invalid Shape, Routing, LabelPlacement, AccentToken, and visual enum values (F-1)', async () => {
        const defs = library.GetToolList();
        const geomSchema = defs.find((d) => d.name === 'set_visual_geometry')?.inputSchema as {
            properties?: { Shape?: { enum?: string[] } };
        };
        const edgeSchema = defs.find((d) => d.name === 'set_visual_edge')?.inputSchema as {
            properties?: { Routing?: { enum?: string[] }; LabelPlacement?: { enum?: string[] } };
        };
        expect(geomSchema.properties?.Shape?.enum).toEqual([...WORKFLOW_VISUAL_NODE_SHAPES]);
        expect(geomSchema.properties?.Shape?.enum).toContain('decision');
        expect(geomSchema.properties?.Shape?.enum).not.toContain('rectangle');
        expect(geomSchema.properties?.Shape?.enum).not.toContain('diamond');
        expect(geomSchema.properties?.Shape?.enum).not.toContain('page-reference');
        expect(geomSchema.properties?.Shape?.enum).not.toContain('card');
        expect(edgeSchema.properties?.Routing?.enum).toEqual([...WORKFLOW_VISUAL_EDGE_ROUTINGS]);
        expect(edgeSchema.properties?.Routing?.enum).toEqual(['orthogonal', 'curved', 'straight']);
        expect(edgeSchema.properties?.LabelPlacement?.enum).toEqual(['start', 'center', 'end']);

        const addedA = await library.InvokeTool('add_step', add, content, context);
        expect(addedA.success).toBe(true);
        const draft1 = (addedA.data as { updatedContent: string }).updatedContent;
        const addedB = await library.InvokeTool(
            'add_step',
            { StepID: 'judge', ExpectedRevision: 1, Step: { Name: 'Judge', StartingStep: false, StepType: 'Human' } },
            draft1,
            context,
        );
        expect(addedB.success).toBe(true);
        const draft2 = (addedB.data as { updatedContent: string }).updatedContent;
        const connected = await library.InvokeTool(
            'connect_steps',
            {
                PathID: 'p-roast-judge',
                ExpectedRevision: 2,
                Path: { OriginStepID: 'roast', DestinationStepID: 'judge', Priority: 1 },
            },
            draft2,
            context,
        );
        expect(connected.success).toBe(true);
        const draft3 = (connected.data as { updatedContent: string }).updatedContent;

        // Invalid Shape values must be refused
        for (const badShape of ['rectangle', 'diamond', 'page-reference', 'card', '']) {
            const res = await library.InvokeTool(
                'set_visual_geometry',
                { ExpectedRevision: 3, StepID: 'roast', Shape: badShape },
                draft3,
                context,
            );
            expect(res.success, `Shape "${badShape}" must fail`).toBe(false);
        }

        // Invalid AccentToken values must be refused (including unresolved custom CSS vars & currentColor)
        for (const badToken of ['not a color', 'javascript:alert(1)', '--mj-brand-primary', 'var(--unknown-token)', 'currentColor', '']) {
            const res = await library.InvokeTool(
                'set_visual_geometry',
                { ExpectedRevision: 3, StepID: 'roast', AccentToken: badToken },
                draft3,
                context,
            );
            expect(res.success, `AccentToken "${badToken}" must fail`).toBe(false);
        }

        // Invalid Routing & LabelPlacement values must be refused
        for (const badRouting of ['zigzag', 'bezier', 'step', '']) {
            const res = await library.InvokeTool(
                'set_visual_edge',
                { ExpectedRevision: 3, PathID: 'p-roast-judge', Routing: badRouting },
                draft3,
                context,
            );
            expect(res.success, `Routing "${badRouting}" must fail`).toBe(false);
        }
        const badLabelPlacement = await library.InvokeTool(
            'set_visual_edge',
            { ExpectedRevision: 3, PathID: 'p-roast-judge', LabelPlacement: 'diagonal' },
            draft3,
            context,
        );
        expect(badLabelPlacement.success).toBe(false);

        // Invalid group kind / orientation / accentToken / annotation kind / direction / appearance must be refused
        const badGroupKind = await library.InvokeTool(
            'upsert_visual_group',
            {
                ExpectedRevision: 3,
                GroupID: 'phase-1',
                Group: { Kind: 'box', Label: 'Phase', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 120 } },
            },
            draft3,
            context,
        );
        expect(badGroupKind.success).toBe(false);

        const badGroupColor = await library.InvokeTool(
            'upsert_visual_group',
            {
                ExpectedRevision: 3,
                GroupID: 'phase-1',
                Group: {
                    Kind: 'group',
                    Label: 'Phase',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 200, Height: 120 },
                    AccentToken: 'url(https://evil.example/x)',
                },
            },
            draft3,
            context,
        );
        expect(badGroupColor.success).toBe(false);

        const badAnnKind = await library.InvokeTool(
            'upsert_visual_annotation',
            {
                ExpectedRevision: 3,
                AnnotationID: 'note-1',
                Annotation: { Kind: 'tooltip', Text: 'Note', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 60 } },
            },
            draft3,
            context,
        );
        expect(badAnnKind.success).toBe(false);

        const badDir = await library.InvokeTool('layout_workflow', { ExpectedRevision: 3, Direction: 'RL' }, draft3, context);
        expect(badDir.success).toBe(false);

        const badAppearance = await library.InvokeTool(
            'apply_workflow_theme',
            { ExpectedRevision: 3, Appearance: 'neon' },
            draft3,
            context,
        );
        expect(badAppearance.success).toBe(false);
    });

    it('rejects missing expectedRevisionHash, missing targets, wrong originalSlice, and stale Workflow suggestions on accept (Cycle 4 F-2)', async () => {
        ClearStoredArtifactSuggestions();
        const defs = library.GetToolList();
        const proposeDef = defs.find((d) => d.name === 'propose_suggestion');
        const reviewDef = defs.find((d) => d.name === 'review_suggestion');
        expect((proposeDef?.inputSchema as { required?: string[] }).required).toContain('expectedRevisionHash');
        expect((reviewDef?.inputSchema as { required?: string[] }).required).toContain('expectedRevisionHash');

        const added = await library.InvokeTool('add_step', add, content, context);
        expect(added.success).toBe(true);
        const draft1 = (added.data as { updatedContent: string }).updatedContent;
        const grouped = await library.InvokeTool(
            'upsert_visual_group',
            {
                ExpectedRevision: 1,
                GroupID: 'phase-intake',
                Group: { Kind: 'group', Label: 'Intake', Position: { X: 40, Y: 40 }, Size: { Width: 300, Height: 180 } },
            },
            draft1,
            context,
        );
        expect(grouped.success).toBe(true);
        const draft2 = (grouped.data as { updatedContent: string }).updatedContent;
        const rev2 = library.ComputeRevisionHash(draft2);

        // 1. Missing expectedRevisionHash on propose_suggestion -> refused
        const missingHash = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'group', elementId: 'phase-intake' },
                originalSlice: 'Intake',
                proposedReplacement: 'Flight Intake',
                rationale: 'Missing hash',
            },
            draft2,
            context,
        );
        expect(missingHash.success).toBe(false);
        expect(missingHash.data).toMatchObject({ code: 'missing-revision', revisionHash: rev2 });

        // 2. Non-existent element 'ghost' -> refused, not stored
        const ghostProposal = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'group', elementId: 'ghost' },
                originalSlice: 'Intake',
                proposedReplacement: 'Flight Intake',
                rationale: 'Missing group',
                expectedRevisionHash: rev2,
            },
            draft2,
            context,
        );
        expect(ghostProposal.success).toBe(false);
        expect(ghostProposal.data).toMatchObject({ code: 'target-not-found' });

        // 3. Wrong originalSlice on existing group -> refused, not stored
        const wrongSlice = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'group', elementId: 'phase-intake' },
                originalSlice: 'Wrong Group Label',
                proposedReplacement: 'Flight Intake',
                rationale: 'Mismatched slice',
                expectedRevisionHash: rev2,
            },
            draft2,
            context,
        );
        expect(wrongSlice.success).toBe(false);
        expect(wrongSlice.data).toMatchObject({ code: 'original-slice-mismatch' });

        const listAfterInvalid = await library.InvokeTool('list_suggestions', { status: 'Pending' }, draft2, context);
        expect((listAfterInvalid.data as { count: number }).count).toBe(0);

        // 4. Propose group label change -> edit group label -> accept (omitted hash AND current hash) -> refused, stays Pending
        const proposedGroup = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'group', elementId: 'phase-intake' },
                originalSlice: 'Intake',
                proposedReplacement: 'Flight Intake',
                rationale: 'Refine phase title',
                expectedRevisionHash: rev2,
            },
            draft2,
            context,
        );
        expect(proposedGroup.success, proposedGroup.errorMessage).toBe(true);
        const groupSuggId = (proposedGroup.data as { suggestionId: string }).suggestionId;

        const editedGroup = await library.InvokeTool(
            'upsert_visual_group',
            {
                ExpectedRevision: 2,
                GroupID: 'phase-intake',
                Group: { Kind: 'group', Label: 'Human Final Phase', Position: { X: 40, Y: 40 }, Size: { Width: 300, Height: 180 } },
            },
            draft2,
            context,
        );
        expect(editedGroup.success).toBe(true);
        const draft3 = (editedGroup.data as { updatedContent: string }).updatedContent;
        const rev3 = library.ComputeRevisionHash(draft3);

        const acceptGroupOmitted = await library.InvokeTool(
            'review_suggestion',
            { suggestionId: groupSuggId, decision: 'accept' },
            draft3,
            context,
        );
        expect(acceptGroupOmitted.success).toBe(false);
        expect(acceptGroupOmitted.data).toMatchObject({ code: 'missing-revision', revisionHash: rev3 });

        const acceptGroupCurrentHash = await library.InvokeTool(
            'review_suggestion',
            { suggestionId: groupSuggId, decision: 'accept', expectedRevisionHash: rev3 },
            draft3,
            context,
        );
        expect(acceptGroupCurrentHash.success).toBe(false);
        expect(acceptGroupCurrentHash.data).toMatchObject({ code: 'stale-target', revisionHash: rev3 });
        expect((JSON.parse(draft3) as WorkflowDraftDocument).VisualGroupsByID?.['phase-intake']?.Label).toBe('Human Final Phase');

        // 5. Propose visual command on step -> edit step position -> accept with current hash -> refused with stale-target
        const proposedStepMove = await library.InvokeTool(
            'propose_suggestion',
            {
                anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'roast' },
                originalSlice: '{"X":0,"Y":0}',
                proposedReplacement: JSON.stringify({
                    tool: 'set_visual_geometry',
                    input: { StepID: 'roast', Position: { X: 240, Y: 120 } },
                }),
                rationale: 'Move Roast step',
                expectedRevisionHash: rev3,
            },
            draft3,
            context,
        );
        expect(proposedStepMove.success, proposedStepMove.errorMessage).toBe(true);
        const stepSuggId = (proposedStepMove.data as { suggestionId: string }).suggestionId;

        const movedStep = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 3, StepID: 'roast', Position: { X: 480, Y: 240 } },
            draft3,
            context,
        );
        expect(movedStep.success).toBe(true);
        const draft4 = (movedStep.data as { updatedContent: string }).updatedContent;
        const rev4 = library.ComputeRevisionHash(draft4);

        const acceptStepStale = await library.InvokeTool(
            'review_suggestion',
            { suggestionId: stepSuggId, decision: 'accept', expectedRevisionHash: rev4 },
            draft4,
            context,
        );
        expect(acceptStepStale.success).toBe(false);
        expect(acceptStepStale.data).toMatchObject({ code: 'stale-target', revisionHash: rev4 });

        const pendingList = await library.InvokeTool('list_suggestions', { status: 'Pending' }, draft4, context);
        const pendingIds = (pendingList.data as { suggestions: Array<{ SuggestionID: string }> }).suggestions.map((s) => s.SuggestionID);
        expect(pendingIds).toEqual(expect.arrayContaining([groupSuggId, stepSuggId]));
    });

    it('resolves BrandKitID and BrandKitVersionID via BrandKitEngine in apply_workflow_theme and refuses missing or inaccessible kits (Cycle 4 F-3)', async () => {
        const added = await library.InvokeTool('add_step', add, content, context);
        expect(added.success).toBe(true);
        const draft1 = (added.data as { updatedContent: string }).updatedContent;

        // 1. Missing BrandKitID with stub provider MUST fail and must NOT bump Revision
        vi.spyOn(BrandKitEngine.Instance, 'Config').mockResolvedValue();
        const resolveSpy = vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockResolvedValue(null);

        const missingKit = await library.InvokeTool(
            'apply_workflow_theme',
            { ExpectedRevision: 1, BrandKitID: '99999999-9999-4999-8999-999999999999', Appearance: 'light' },
            draft1,
            context,
        );
        expect(missingKit.success).toBe(false);
        expect(missingKit.errorMessage).toMatch(/not found|unpublished|not accessible/i);
        expect(resolveSpy).toHaveBeenCalledWith({
            brandKitId: '99999999-9999-4999-8999-999999999999',
            brandKitVersionId: undefined,
        });

        // 2. Missing BrandKitVersionID alone also refuses
        const missingVer = await library.InvokeTool(
            'apply_workflow_theme',
            { ExpectedRevision: 1, BrandKitVersionID: '88888888-8888-4888-8888-888888888888', Appearance: 'light' },
            draft1,
            context,
        );
        expect(missingVer.success).toBe(false);

        // 3. Resolved active Brand Kit succeeds and persists pinned IDs + derived tokens
        const kitId = 'D862EB80-5635-5870-A342-C85C173EF39B';
        const verId = 'A73B31F5-33A1-5464-B7E6-B9DC587CC781';
        const resolvedKit = {
            BrandKit: { ID: kitId, Name: 'ICF Artisan Heritage', Status: 'Active' } as MJBrandKitEntity,
            BrandKitVersion: { ID: verId, BrandKitID: kitId, Status: 'Published' },
            Brand: null,
            IsPinnedVersion: true,
            VersionNumber: 1,
            Configuration: {
                Style: {
                    Palette: [
                        { Name: 'Primary', Value: '#1D4ED8' },
                        { Name: 'Accent', Value: '#D97706' },
                    ],
                },
            },
            Style: {
                Palette: [
                    { Name: 'Primary', Value: '#1D4ED8' },
                    { Name: 'Accent', Value: '#D97706' },
                ],
            },
            Voice: null,
            EditorialVoice: null,
            GenerationPolicy: { AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false, AvoidSubjects: [] },
            NeverInvent: [],
            WebTokens: null,
            CanonConceptRefs: [],
            AssetSnapshot: [],
        } as unknown as ResolvedBrandKit;
        resolveSpy.mockResolvedValueOnce(resolvedKit);

        const applied = await library.InvokeTool(
            'apply_workflow_theme',
            { ExpectedRevision: 1, BrandKitID: kitId, BrandKitVersionID: verId, Appearance: 'light' },
            draft1,
            context,
        );
        expect(applied.success, applied.errorMessage).toBe(true);
        const updatedDraft = JSON.parse((applied.data as { updatedContent: string }).updatedContent) as WorkflowDraftDocument;
        expect(updatedDraft.Revision).toBe(2);
        expect(updatedDraft.VisualSettings?.Theme?.BrandKitID).toBe(kitId);
        expect(updatedDraft.VisualSettings?.Theme?.BrandKitVersionID).toBe(verId);
        expect(updatedDraft.VisualSettings?.Theme?.Tokens?.Accent).toBeTruthy();

        // 4. Appearance/PresetID without BrandKitID succeeds without invoking BrandKitEngine
        resolveSpy.mockClear();
        const presetOnly = await library.InvokeTool(
            'apply_workflow_theme',
            { ExpectedRevision: 2, Appearance: 'dark', PresetID: 'icf-clean' },
            JSON.stringify(updatedDraft),
            context,
        );
        expect(presetOnly.success, presetOnly.errorMessage).toBe(true);
        expect(resolveSpy).not.toHaveBeenCalled();
    });

    it('delegates visual tools to the single canonical L0 writer: 1px rounding, no-op revision preservation, waypoint clearing, and group-resizing layout (F-9)', async () => {
        const addedA = await library.InvokeTool('add_step', add, content, context);
        expect(addedA.success).toBe(true);
        let cur = (addedA.data as { updatedContent: string }).updatedContent;

        const addedB = await library.InvokeTool(
            'add_step',
            { StepID: 'judge', ExpectedRevision: 1, Step: { Name: 'Judge', StartingStep: false, StepType: 'Human' } },
            cur,
            context,
        );
        expect(addedB.success).toBe(true);
        cur = (addedB.data as { updatedContent: string }).updatedContent;

        const connected = await library.InvokeTool(
            'connect_steps',
            { PathID: 'p-1', ExpectedRevision: 2, Path: { OriginStepID: 'roast', DestinationStepID: 'judge', Priority: 0 } },
            cur,
            context,
        );
        expect(connected.success).toBe(true);
        cur = (connected.data as { updatedContent: string }).updatedContent;

        // 1. 1px rounding (matches Studio, no 8px snap drift).
        const moved = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 3, StepID: 'roast', Position: { X: 123.4, Y: 77.6 } },
            cur,
            context,
        );
        expect(moved.success, moved.errorMessage).toBe(true);
        cur = (moved.data as { updatedContent: string }).updatedContent;
        const afterMove = JSON.parse(cur) as WorkflowDraftDocument;
        expect(afterMove.Revision).toBe(4);
        expect(afterMove.VisualNodesByID?.roast?.Position).toEqual({ X: 123, Y: 78 });
        expect(afterMove.StepsByID.roast.PositionX).toBe(123);
        expect(afterMove.StepsByID.roast.PositionY).toBe(78);

        // 2. Re-applying identical geometry is a no-op with ZERO revision bump.
        const noop = await library.InvokeTool(
            'set_visual_geometry',
            { ExpectedRevision: 4, StepID: 'roast', Position: { X: 123, Y: 78 } },
            cur,
            context,
        );
        expect(noop.success, noop.errorMessage).toBe(true);
        expect((noop.data as { Revision: number }).Revision).toBe(4);

        // 3. Clearing waypoints with [] deletes Waypoints AND legacy PathPoints (never stores '[]').
        const setWp = await library.InvokeTool(
            'set_visual_edge',
            { ExpectedRevision: 4, PathID: 'p-1', Waypoints: [{ X: 500, Y: 300 }] },
            cur,
            context,
        );
        expect(setWp.success, setWp.errorMessage).toBe(true);
        cur = (setWp.data as { updatedContent: string }).updatedContent;
        expect((JSON.parse(cur) as WorkflowDraftDocument).PathsByID['p-1'].PathPoints).toBe('[{"X":500,"Y":300}]');

        const clearWp = await library.InvokeTool(
            'set_visual_edge',
            { ExpectedRevision: 5, PathID: 'p-1', Waypoints: [] },
            cur,
            context,
        );
        expect(clearWp.success, clearWp.errorMessage).toBe(true);
        cur = (clearWp.data as { updatedContent: string }).updatedContent;
        const afterClear = JSON.parse(cur) as WorkflowDraftDocument;
        expect(afterClear.VisualEdgesByID?.['p-1']?.Waypoints).toBeUndefined();
        expect(afterClear.PathsByID['p-1'].PathPoints).toBeUndefined();

        // 4. layout_workflow resizes member group bounds AND clears stale waypoints in ONE revision.
        const grp = await library.InvokeTool(
            'upsert_visual_group',
            {
                ExpectedRevision: afterClear.Revision,
                GroupID: 'phase-main',
                Group: { Kind: 'group', Label: 'Main Phase', Position: { X: 16, Y: 16 }, Size: { Width: 280, Height: 360 } },
            },
            cur,
            context,
        );
        cur = (grp.data as { updatedContent: string }).updatedContent;
        for (const stepId of ['roast', 'judge']) {
            const parsed = JSON.parse(cur) as WorkflowDraftDocument;
            const gRes = await library.InvokeTool(
                'set_visual_geometry',
                { ExpectedRevision: parsed.Revision, StepID: stepId, GroupID: 'phase-main' },
                cur,
                context,
            );
            cur = (gRes.data as { updatedContent: string }).updatedContent;
        }
        const wpBeforeLayout = JSON.parse(cur) as WorkflowDraftDocument;
        const reWp = await library.InvokeTool(
            'set_visual_edge',
            { ExpectedRevision: wpBeforeLayout.Revision, PathID: 'p-1', Waypoints: [{ X: 620, Y: 440 }] },
            cur,
            context,
        );
        cur = (reWp.data as { updatedContent: string }).updatedContent;
        const revBeforeLayout = (JSON.parse(cur) as WorkflowDraftDocument).Revision;

        const lrRes = await library.InvokeTool(
            'layout_workflow',
            { ExpectedRevision: revBeforeLayout, Direction: 'LR' },
            cur,
            context,
        );
        expect(lrRes.success, lrRes.errorMessage).toBe(true);
        const afterLR = JSON.parse((lrRes.data as { updatedContent: string }).updatedContent) as WorkflowDraftDocument;
        expect(afterLR.Revision).toBe(revBeforeLayout + 1);
        expect(afterLR.VisualEdgesByID?.['p-1']?.Waypoints).toBeUndefined();
        expect(afterLR.PathsByID['p-1'].PathPoints).toBeUndefined();
        const phase = afterLR.VisualGroupsByID!['phase-main']!;
        for (const stepId of ['roast', 'judge']) {
            const node = afterLR.VisualNodesByID![stepId]!;
            expect(node.Position!.X).toBeGreaterThanOrEqual(phase.Position.X);
            expect(node.Position!.X + node.Size!.Width).toBeLessThanOrEqual(phase.Position.X + phase.Size.Width);
        }
    });
});
