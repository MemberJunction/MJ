import { describe, expect, it } from 'vitest';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { CreateWorkflowDraft, type WorkflowDraftDocument } from '../index.js';
import {
    ApplyWorkflowVisualOperation,
    ApplyWorkflowVisualOperations,
    ConvertDiagramToWorkflowCandidate,
    DEFAULT_WORKFLOW_NODE_SEPARATION_PX,
    DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX,
    FormatWorkflowEdgePillLabel,
    MAX_WORKFLOW_EDGE_PILL_CHARS,
    ProjectWorkflowToDiagram,
    ResolveWorkflowDirection,
} from '../diagram/index.js';

function createIcfWorkflow(): WorkflowDraftDocument {
    const draft = CreateWorkflowDraft({ Name: 'ICF Inbox Triage' });
    draft.StepsByID = {
        intake: { Name: 'Intake Inquiry', StepType: 'Human', StartingStep: true },
        classify: {
            Name: 'Route Inquiry',
            StepType: 'Decision',
            StartingStep: false,
            PromptText: 'SECRET_PROMPT_DO_NOT_LEAK',
            Configuration: { key: 'route', state: 'payload', questions: {} },
        },
        loop: { Name: 'Enrich Dossier', StepType: 'ForEach', StartingStep: false, LoopBodyType: 'Action' },
        disabled: { Name: 'Legacy Archive', StepType: 'Action', StartingStep: false, Status: 'Disabled' },
    };
    draft.PathsByID = {
        p1: {
            OriginStepID: 'intake',
            DestinationStepID: 'classify',
            Priority: 0,
            Sequence: 0,
            Description: 'Always forward incoming ICF member correspondence directly to the triage classifier without skipping validation checks or audit logging',
        },
        p2: {
            OriginStepID: 'classify',
            DestinationStepID: 'loop',
            Priority: 10,
            Sequence: 0,
            Condition: "decisions.route.bucket === 'member-renewal-priority-escalation'",
            Description: 'Escalate high-value ICF member renewal inquiries to Claire Dubois dossier enrichment pipeline',
        },
    };
    return draft;
}

describe('Workflow diagram projection, TB layout, visual ops, and flowchart conversion (PR1-S20)', () => {
    it('defaults to TB vertical direction, uses generous spacing (>=90px ranksep, >=70px nodesep), and maps semantic shapes', () => {
        const draft = createIcfWorkflow();
        expect(ResolveWorkflowDirection(draft)).toBe('TB');
        expect(DEFAULT_WORKFLOW_TB_RANK_GUTTER_PX).toBeGreaterThanOrEqual(90);
        expect(DEFAULT_WORKFLOW_NODE_SEPARATION_PX).toBeGreaterThanOrEqual(70);

        const projected = ProjectWorkflowToDiagram(draft, { SafeLabelsOnly: false });
        expect(projected.Direction).toBe('vertical');
        expect(projected.Pages?.[0]?.ID).toBe('flow');

        const byId = new Map(projected.Nodes.map((n) => [n.ID, n]));
        expect(byId.get('intake')?.Kind).toBe('start-end');
        expect(byId.get('classify')?.Kind).toBe('decision');
        expect(byId.get('loop')?.Kind).toBe('subprocess');
        expect(byId.get('disabled')?.Status).toBe('disabled');

        // Unpositioned TB vertical layout places child below parent with >= 90px clear vertical gap.
        const intake = byId.get('intake')!;
        const classify = byId.get('classify')!;
        const verticalGap = classify.Position.Y - (intake.Position.Y + intake.Size.Height);
        expect(verticalGap).toBeGreaterThanOrEqual(90);
        // Projection never auto-saves computed fallback positions onto the source draft.
        expect(draft.VisualNodesByID).toBeUndefined();
        expect(draft.StepsByID.intake.PositionX).toBeUndefined();
    });

    it('hard-caps connector pills at 32 chars with ellipsis + full tooltip and strips secrets in SafeLabelsOnly mode', () => {
        const draft = createIcfWorkflow();

        // Authoring mode: verbose 120-char unconditional Description must NOT become a giant pill.
        const unconditional = FormatWorkflowEdgePillLabel(draft.PathsByID.p1, { SafeLabelsOnly: false });
        expect(unconditional.Label).toBeUndefined();
        expect(unconditional.LabelDetail).toContain('Always forward incoming ICF member correspondence');

        // Authoring mode: long condition is truncated cleanly <= 32 chars with full condition+description in tooltip.
        const conditional = FormatWorkflowEdgePillLabel(draft.PathsByID.p2, { SafeLabelsOnly: false, StudioMode: 'pro' });
        expect(conditional.Label).toBeDefined();
        expect(conditional.Label!.length).toBeLessThanOrEqual(MAX_WORKFLOW_EDGE_PILL_CHARS);
        expect(conditional.Label!.endsWith('…')).toBe(true);
        expect(conditional.LabelDetail).toContain("decisions.route.bucket === 'member-renewal-priority-escalation'");
        expect(conditional.LabelDetail).toContain('Claire Dubois dossier enrichment');

        // Safe mode: strips executable conditions, prompts, descriptions, and arbitrary annotations.
        const annotated = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'internal-note',
            Annotation: { Kind: 'sticky', Text: 'SENSITIVE_NOTE_TEXT', Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 80 } },
        });
        const safeDoc = ProjectWorkflowToDiagram(annotated, { SafeLabelsOnly: true });
        const serialized = JSON.stringify(safeDoc);
        expect(serialized).not.toContain('SECRET_PROMPT_DO_NOT_LEAK');
        expect(serialized).not.toContain('member-renewal-priority-escalation');
        expect(serialized).not.toContain('SENSITIVE_NOTE_TEXT');
        expect(safeDoc.Edges.find((e) => e.ID === 'p2')?.Label).toBe('Branch 1');
        expect(safeDoc.Annotations).toEqual([]);
    });

    it('applies guarded visual operations atomically including decorative groups/annotations with zero execution impact', () => {
        const draft = createIcfWorkflow();
        const updated = ApplyWorkflowVisualOperations(
            draft,
            [
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_group',
                    GroupID: 'zone-triage',
                    Group: {
                        Kind: 'group',
                        Label: 'Triage Zone',
                        Position: { X: 20, Y: 20 },
                        Size: { Width: 420, Height: 300 },
                        AccentToken: 'var(--mj-status-info)',
                    },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_annotation',
                    AnnotationID: 'callout-1',
                    Annotation: {
                        Kind: 'callout',
                        Text: 'Claire reviews escalations weekly',
                        Position: { X: 460, Y: 40 },
                        Size: { Width: 200, Height: 96 },
                        Tone: 'warning',
                    },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'set_visual_direction',
                    Direction: 'LR',
                },
            ],
            { AtomicBatch: true },
        );

        expect(updated.Revision).toBe(draft.Revision + 1);
        expect(updated.VisualGroupsByID?.['zone-triage']?.AccentToken).toBe('var(--mj-status-info)');
        expect(updated.VisualAnnotationsByID?.['callout-1']?.Text).toBe('Claire reviews escalations weekly');
        expect(updated.VisualSettings?.Direction).toBe('LR');
        // Executable steps and paths are untouched.
        expect(updated.StepsByID).toEqual(draft.StepsByID);
        expect(updated.PathsByID).toEqual(draft.PathsByID);
    });

    it('converts a valid flowchart to unbound draft candidates, rejects ambiguous starts/cycles, and never infers executable conditions', () => {
        const target = CreateWorkflowDraft({ Name: 'ICF Imported Flow' });
        const validFlowchart: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'icf-chart',
            Title: 'ICF Board Motion',
            Pages: [{ ID: 'page-1', Name: 'Page 1', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'n1', Kind: 'start-end', Label: 'Receive Motion', Position: { X: 100, Y: 40 }, Size: { Width: 180, Height: 64 }, Ports: [] },
                { ID: 'n2', Kind: 'decision', Label: 'Quorum Met?', Position: { X: 100, Y: 180 }, Size: { Width: 180, Height: 96 }, Ports: [] },
                { ID: 'n3', Kind: 'process', Label: 'Draft Briefing', Position: { X: 100, Y: 360 }, Size: { Width: 200, Height: 88 }, Ports: [] },
                {
                    ID: 'card-1',
                    Kind: 'card',
                    Label: 'Live KPI',
                    Position: { X: 400, Y: 40 },
                    Size: { Width: 200, Height: 120 },
                    Ports: [],
                    Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'ICF Motions', Display: 'kpi' },
                },
            ],
            Edges: [
                { ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2' },
                { ID: 'e2', SourceNodeID: 'n2', TargetNodeID: 'n3', Label: 'Approved by committee' },
            ],
            Groups: [
                { ID: 'g1', Kind: 'swimlane', Label: 'Governance Lane', Position: { X: 40, Y: 20 }, Size: { Width: 320, Height: 460 } },
            ],
            Annotations: [
                { ID: 'a1', PageID: 'page-1', LayerID: 'layer-1', Kind: 'sticky', Text: 'Claire prepares agenda', Position: { X: 380, Y: 200 }, Size: { Width: 180, Height: 90 } },
            ],
        };

        const converted = ConvertDiagramToWorkflowCandidate(validFlowchart, { TargetDraft: target });
        expect(converted.Success).toBe(true);
        expect(converted.Errors).toEqual([]);
        expect(converted.Losses.some((l) => l.Code === 'LiveCardStripped')).toBe(true);
        expect(converted.UnresolvedBindings.length).toBe(3);
        expect(converted.PreviewDraft).toBeDefined();

        // Edge label MUST be stored as Description only — Condition is NEVER synthesized!
        const paths = Object.values(converted.PreviewDraft!.PathsByID);
        expect(paths.every((p) => p.Condition === undefined)).toBe(true);
        expect(paths.some((p) => p.Description === 'Approved by committee')).toBe(true);
        // No step receives a fabricated ActionID, PromptID, or SubAgentID.
        for (const step of Object.values(converted.PreviewDraft!.StepsByID)) {
            expect(step.ActionID).toBeUndefined();
            expect(step.PromptID).toBeUndefined();
            expect(step.SubAgentID).toBeUndefined();
        }
        // Source draft was not mutated (dry-run semantics).
        expect(Object.keys(target.StepsByID)).toEqual([]);

        // Reject ambiguous multi-root flowchart.
        const ambiguous: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'ambiguous',
            Nodes: [
                { ID: 'r1', Kind: 'start-end', Label: 'Start A', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 64 }, Ports: [] },
                { ID: 'r2', Kind: 'start-end', Label: 'Start B', Position: { X: 240, Y: 0 }, Size: { Width: 160, Height: 64 }, Ports: [] },
            ],
            Edges: [],
            Groups: [],
        };
        const ambRes = ConvertDiagramToWorkflowCandidate(ambiguous, { TargetDraft: target });
        expect(ambRes.Success).toBe(false);
        expect(ambRes.Errors.some((e) => e.Code === 'AmbiguousStart')).toBe(true);

        // Reject unsupported directed cycle.
        const cyclic: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'cyclic',
            Nodes: [
                { ID: 's', Kind: 'start-end', Label: 'Start', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 64 }, Ports: [] },
                { ID: 'a', Kind: 'process', Label: 'A', Position: { X: 0, Y: 140 }, Size: { Width: 160, Height: 64 }, Ports: [] },
                { ID: 'b', Kind: 'process', Label: 'B', Position: { X: 0, Y: 280 }, Size: { Width: 160, Height: 64 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e1', SourceNodeID: 's', TargetNodeID: 'a' },
                { ID: 'e2', SourceNodeID: 'a', TargetNodeID: 'b' },
                { ID: 'e3', SourceNodeID: 'b', TargetNodeID: 'a' },
            ],
            Groups: [],
        };
        const cycRes = ConvertDiagramToWorkflowCandidate(cyclic, { TargetDraft: target });
        expect(cycRes.Success).toBe(false);
        expect(cycRes.Errors.some((e) => e.Code === 'UnsupportedCycle')).toBe(true);
    });
});
