import { describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    ParseWorkflowDraftContent,
    type ArtifactToolExecutionContext,
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation,
    CreateWorkflowDraft,
    type WorkflowDraftDocument,
    type WorkflowDraftOperation,
    type WorkflowVisualOperation,
} from '@memberjunction/workflow-studio-core';
import { ApplyWorkflowVisualOperation } from '@memberjunction/workflow-studio-core/diagram';
import {
    RegisterWorkflowToolRuntimeHost,
    WorkflowToolLibrary,
    type IWorkflowToolRuntimeHost,
} from '../artifact-tools/WorkflowToolLibrary';
import { AGENT_MANAGER_METADATA_ID } from '../artifact-tools/workflow-visual-tools';

function icfUser(): UserInfo {
    return new UserInfo(undefined, {
        ID: '3feea63a-a62c-41c8-95de-5279f90876ba',
        Name: 'Claire Dubois',
        Type: 'User',
        UserRoles: [],
    });
}

function agentManagerContext(isEditor: boolean = true): ArtifactToolExecutionContext {
    return {
        contextUser: icfUser(),
        provider: {} as IMetadataProvider,
        agentName: 'Agent Manager',
        agentId: AGENT_MANAGER_METADATA_ID,
        isEditor,
    };
}

describe('Agent Manager unbound flowchart import (PR1-S48)', () => {
    it('opens an authorized draft, imports a flowchart with explicit unresolved bindings, validates, and simulates without publication or live execution', async () => {
        const openedDraft = CreateWorkflowDraft({ Name: 'ICF Competition Review Import' });
        const host: IWorkflowToolRuntimeHost = {
            OpenDraft: vi.fn().mockResolvedValue({
                ArtifactID: '9fcf361c-5205-469c-8822-ea99da9400ef',
                ArtifactVersionID: 'c2ed29ea-71db-4a39-bcd4-3f4c64b3e488',
                Draft: openedDraft,
            }),
            Diff: vi.fn().mockResolvedValue([]),
            Preview: vi.fn().mockResolvedValue({
                Status: 'Completed',
                ActualCostUSD: 0,
                UnpinnedAIStepIDs: [],
                Trace: [
                    { StepID: 'step_start', Kind: 'Human', Status: 'Simulated' },
                    { StepID: 'step_triage', Kind: 'Decision', Status: 'Simulated' },
                    { StepID: 'step_brief', Kind: 'Human', Status: 'Simulated' },
                ],
            }),
        };
        RegisterWorkflowToolRuntimeHost(host);

        const library = new WorkflowToolLibrary();
        const ctx = agentManagerContext(true);

        // Verify NO publication or live execution tool exists on WorkflowToolLibrary.
        const toolNames = library.GetToolList().map((t) => t.name);
        expect(toolNames).not.toContain('publish_workflow');
        expect(toolNames).not.toContain('run_live');
        expect(toolNames).not.toContain('execute_workflow');

        // 1. Open authorized new draft via create_workflow_draft.
        const openRes = await library.InvokeTool('create_workflow_draft', { Name: 'ICF Competition Review Import' }, '{}', ctx);
        expect(openRes.success).toBe(true);
        expect(host.OpenDraft).toHaveBeenCalledWith({ Name: 'ICF Competition Review Import' }, ctx.contextUser, ctx.provider);

        // 2. Import a Mermaid flowchart into the new draft.
        const mermaidSource = [
            'flowchart TD',
            '  subgraph Governance',
            '    start([Intake Flight]) --> triage{Quorum Met?}',
            '    triage -->|Approved| brief[Prepare ICF Briefing]',
            '  end',
        ].join('\n');

        let draft: WorkflowDraftDocument = openedDraft;
        const importRes = await library.InvokeTool(
            'import_flowchart',
            { ExpectedRevision: draft.Revision, Format: 'mermaid', Source: mermaidSource, FileName: 'icf-flow.mmd' },
            JSON.stringify(draft),
            ctx,
        );
        expect(importRes.success).toBe(true);
        const importData = importRes.data as {
            updatedContent: string;
            UnresolvedBindings: Array<{ TempStepID: string; RequiredBinding: string }>;
            CandidateSteps: Array<{ TempStepID: string; Label: string }>;
            CandidatePaths: Array<{ TempPathID: string; Description?: string }>;
            StepOperations: Array<{ Type: string; StepID: string; Step: Record<string, unknown> }>;
            PathOperations: Array<{ Type: string; PathID: string; Path: Record<string, unknown> }>;
            ImportedGroupIDs: string[];
        };
        expect(importData.UnresolvedBindings.length).toBe(3);
        expect(importData.CandidateSteps.length).toBe(3);
        expect(importData.CandidatePaths.length).toBe(2);
        expect(importData.ImportedGroupIDs.length).toBeGreaterThanOrEqual(1);
        // Edge label MUST be Description only — never synthesized as Condition!
        expect(importData.PathOperations.every((op) => op.Path.Condition === undefined)).toBe(true);
        expect(importData.CandidatePaths.some((p) => p.Description === 'Approved')).toBe(true);

        draft = ParseWorkflowDraftContent(importData.updatedContent)!;
        expect(draft).not.toBeNull();
        // Executable steps are NOT silently committed by import_flowchart — explicit binding ops are required!
        expect(Object.keys(draft.StepsByID)).toEqual([]);

        // 3. Apply explicit Human/Decision steps and validate + simulate without live execution.
        const applyTool = async (name: string, args: Record<string, unknown>) => {
            const res = await library.InvokeTool(name, { ...args, ExpectedRevision: draft.Revision }, JSON.stringify(draft), ctx);
            expect(res.success, res.errorMessage).toBe(true);
            draft = ParseWorkflowDraftContent((res.data as { updatedContent: string }).updatedContent)!;
        };
        await applyTool('add_step', { StepID: 'step_start', Step: { Name: 'Intake Flight', StepType: 'Human', StartingStep: true } });
        await applyTool('add_step', {
            StepID: 'step_triage',
            Step: {
                Name: 'Quorum Met?',
                StepType: 'Decision',
                StartingStep: false,
                Configuration: {
                    key: 'quorum',
                    state: 'payload',
                    questions: { route: { kind: 'Choice', instructions: 'Select ICF outcome', options: [{ value: 'approved', description: 'Approved' }, { value: 'hold', description: 'Hold' }] } },
                },
            },
        });
        await applyTool('add_step', { StepID: 'step_brief', Step: { Name: 'Prepare ICF Briefing', StepType: 'Human', StartingStep: false } });
        await applyTool('add_step', { StepID: 'step_hold', Step: { Name: 'Hold for Review', StepType: 'Human', StartingStep: false } });
        await applyTool('connect_steps', { PathID: 'p_1', Path: { OriginStepID: 'step_start', DestinationStepID: 'step_triage', Priority: 0 } });
        await applyTool('connect_steps', {
            PathID: 'p_2',
            Path: { OriginStepID: 'step_triage', DestinationStepID: 'step_brief', Priority: 10, Condition: "decisions.quorum.route === 'approved'", Description: 'Approved' },
        });
        await applyTool('connect_steps', {
            PathID: 'p_3',
            Path: { OriginStepID: 'step_triage', DestinationStepID: 'step_hold', Priority: 0, Description: 'Hold fallback' },
        });

        const valRes = await library.InvokeTool('validate_workflow', {}, JSON.stringify(draft), ctx);
        expect(valRes.success).toBe(true);
        expect(valRes.data).toEqual([]);

        const previewRes = await library.InvokeTool(
            'preview_workflow',
            {},
            JSON.stringify(draft),
            { ...ctx, artifactId: '9fcf361c-5205-469c-8822-ea99da9400ef' },
        );
        expect(previewRes.success).toBe(true);
        expect(host.Preview).toHaveBeenCalledTimes(1);
    });

    it('rejects ambiguous flowcharts and blocks non-Agent-Manager or read-only callers', async () => {
        const library = new WorkflowToolLibrary();
        const draft = CreateWorkflowDraft({ Name: 'ICF Guard Test' });

        // Ambiguous two-root flowchart must fail cleanly without mutating the draft.
        const ambiguousRes = await library.InvokeTool(
            'import_flowchart',
            {
                ExpectedRevision: draft.Revision,
                Format: 'mermaid',
                Source: 'flowchart TD\n  A[Start One] --> C[Merge]\n  B[Start Two] --> C',
            },
            JSON.stringify(draft),
            agentManagerContext(true),
        );
        expect(ambiguousRes.success).toBe(false);
        expect(ambiguousRes.errorMessage).toMatch(/ambiguous start/i);

        // Read-only caller is denied.
        const readOnlyRes = await library.InvokeTool(
            'import_flowchart',
            { ExpectedRevision: draft.Revision, Format: 'mermaid', Source: 'flowchart TD\n  A[Start] --> B[End]' },
            JSON.stringify(draft),
            agentManagerContext(false),
        );
        expect(readOnlyRes.success).toBe(false);

        // Non-Agent-Manager caller is denied.
        const foreignAgentRes = await library.InvokeTool(
            'import_flowchart',
            { ExpectedRevision: draft.Revision, Format: 'mermaid', Source: 'flowchart TD\n  A[Start] --> B[End]' },
            JSON.stringify(draft),
            { ...agentManagerContext(true), agentName: 'Sage' },
        );
        expect(foreignAgentRes.success).toBe(false);
    });

    it('restamps returned StepOperations, PathOperations, and VisualOperations from post-import revision so verbatim replay preserves phase membership and shapes (F-8)', async () => {
        const library = new WorkflowToolLibrary();
        const ctx = agentManagerContext(true);
        const initialDraft = CreateWorkflowDraft({ Name: 'ICF Verbatim Replay Import' });

        const mermaidSource = [
            'flowchart TD',
            '  subgraph Governance',
            '    start([Intake Flight]) --> triage{Quorum Met?}',
            '    triage -->|Approved| brief[Prepare ICF Briefing]',
            '    triage -->|Escalated| brief',
            '  end',
        ].join('\n');

        const importRes = await library.InvokeTool(
            'import_flowchart',
            { ExpectedRevision: initialDraft.Revision, Format: 'mermaid', Source: mermaidSource, FileName: 'icf-replay.mmd' },
            JSON.stringify(initialDraft),
            ctx,
        );
        expect(importRes.success, importRes.errorMessage).toBe(true);
        const data = importRes.data as {
            updatedContent: string;
            Revision: number;
            ImportedGroupIDs: string[];
            StepOperations: WorkflowDraftOperation[];
            PathOperations: WorkflowDraftOperation[];
            VisualOperations: WorkflowVisualOperation[];
            Losses: Array<{ Code: string; Message: string }>;
        };

        // Parallel edges with distinct labels must be explicitly reported as Losses.
        expect(data.Losses.some((l) => l.Code === 'ParallelEdgeDropped')).toBe(true);
        expect(data.ImportedGroupIDs.length).toBeGreaterThanOrEqual(1);
        expect(data.VisualOperations.length).toBe(3);

        // Replay StepOperations -> PathOperations -> VisualOperations VERBATIM onto updatedContent
        // WITHOUT rewriting ExpectedRevision (proves zero stale-revision drift!).
        let replayed = ParseWorkflowDraftContent(data.updatedContent)!;
        expect(replayed.Revision).toBe(data.Revision);
        for (const stepOp of data.StepOperations) {
            replayed = ApplyWorkflowDraftOperation(replayed, stepOp);
        }
        for (const pathOp of data.PathOperations) {
            replayed = ApplyWorkflowDraftOperation(replayed, pathOp);
        }
        for (const visOp of data.VisualOperations) {
            replayed = ApplyWorkflowVisualOperation(replayed, visOp);
        }

        // Verify imported phases now contain their member steps AND source shapes are preserved.
        const govGroupId = data.ImportedGroupIDs[0]!;
        const stepIds = Object.keys(replayed.StepsByID);
        expect(stepIds).toHaveLength(3);
        const shapes = new Set<string>();
        for (const stepId of stepIds) {
            const visual = replayed.VisualNodesByID?.[stepId];
            expect(visual?.GroupID).toBe(govGroupId);
            if (visual?.Shape) shapes.add(visual.Shape);
        }
        expect(shapes.has('start-end')).toBe(true);
        expect(shapes.has('decision')).toBe(true);
        expect(shapes.has('process')).toBe(true);
    });
});
