import { describe, expect, it } from 'vitest';
import {
    BuildDiagramScene,
    ComputeDiagramRoutes,
    type DiagramDocument,
    type DiagramRect,
} from '@memberjunction/diagram-core';
import {
    ApplyWorkflowDraftOperation,
    ApplyWorkflowEdgeGeometry,
    ApplyWorkflowNodeGeometry,
    ComputeWorkflowDraftDiff,
    CreateWorkflowDraft,
    MergeWorkflowDrafts,
    type WorkflowDraftDocument,
} from '../index.js';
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
        const annotated = ApplyWorkflowVisualOperation(
            ApplyWorkflowVisualOperation(draft, {
                ExpectedRevision: draft.Revision,
                Type: 'upsert_visual_annotation',
                AnnotationID: 'internal-note',
                Annotation: { Kind: 'sticky', Text: 'SENSITIVE_NOTE_TEXT', Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 80 } },
            }),
            {
                ExpectedRevision: draft.Revision + 1,
                Type: 'set_visual_edge',
                PathID: 'p2',
                Geometry: { Label: 'Urgent / VIP' },
            },
        );
        const authoringDoc = ProjectWorkflowToDiagram(annotated, { SafeLabelsOnly: false, StudioMode: 'pro' });
        expect(authoringDoc.Edges.find((e) => e.ID === 'p2')?.Label).toBe('Urgent / VIP');
        expect(authoringDoc.Edges.find((e) => e.ID === 'p2')?.LabelDetail).toContain("decisions.route.bucket === 'member-renewal-priority-escalation'");

        const safeDoc = ProjectWorkflowToDiagram(annotated, { SafeLabelsOnly: true });
        const serialized = JSON.stringify(safeDoc);
        expect(serialized).not.toContain('SECRET_PROMPT_DO_NOT_LEAK');
        expect(serialized).not.toContain('member-renewal-priority-escalation');
        expect(serialized).not.toContain('SENSITIVE_NOTE_TEXT');
        expect(serialized).not.toContain('Urgent / VIP');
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

        // Parallel edges with distinct labels must emit ParallelEdgeDropped in Losses (F-8).
        const parallelDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'parallel-edges',
            Nodes: [
                { ID: 's', Kind: 'start-end', Label: 'Start', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 64 }, Ports: [] },
                { ID: 't', Kind: 'process', Label: 'Target', Position: { X: 0, Y: 180 }, Size: { Width: 160, Height: 64 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e1', SourceNodeID: 's', TargetNodeID: 't', Label: 'Approved' },
                { ID: 'e2', SourceNodeID: 's', TargetNodeID: 't', Label: 'Escalated' },
            ],
            Groups: [],
        };
        const parRes = ConvertDiagramToWorkflowCandidate(parallelDoc, { TargetDraft: target });
        expect(parRes.Success).toBe(true);
        expect(parRes.Losses.some((l) => l.Code === 'ParallelEdgeDropped' && l.Message.includes('Escalated'))).toBe(true);
    });

    it('recomputes member group bounds and clears stale waypoints across TB -> LR -> TB while respecting locks (F-3)', () => {
        let draft = CreateWorkflowDraft({ Name: 'ICF Phase Relay' });
        draft.StepsByID = {
            s1: { Name: 'Intake', StepType: 'Human', StartingStep: true },
            s2: { Name: 'Classify', StepType: 'Decision', StartingStep: false },
            s3: { Name: 'Archive', StepType: 'Action', StartingStep: false },
            sLocked: { Name: 'Audit Lock', StepType: 'Action', StartingStep: false },
        };
        draft.PathsByID = {
            p1: { OriginStepID: 's1', DestinationStepID: 's2', Priority: 0, Sequence: 0 },
            p2: { OriginStepID: 's2', DestinationStepID: 's3', Priority: 0, Sequence: 0 },
            pLocked: { OriginStepID: 'sLocked', DestinationStepID: 'sLocked', Priority: 0, Sequence: 0 },
        };

        // Place s1, s2, s3 vertically inside a narrow TB phase box and add an empty decorative box + locked group.
        draft = ApplyWorkflowVisualOperations(
            draft,
            [
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_group',
                    GroupID: 'phase',
                    Group: { Kind: 'group', Label: 'Core Phase', Position: { X: 16, Y: 16 }, Size: { Width: 304, Height: 640 } },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_group',
                    GroupID: 'empty-zone',
                    Group: { Kind: 'group', Label: 'Notes Zone', Position: { X: 900, Y: 40 }, Size: { Width: 200, Height: 140 } },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_group',
                    GroupID: 'locked-zone',
                    Group: { Kind: 'group', Label: 'Locked Zone', Position: { X: 700, Y: 400 }, Size: { Width: 280, Height: 160 } },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'set_visual_geometry',
                    StepID: 's1',
                    Geometry: { Position: { X: 48, Y: 64 }, Size: { Width: 240, Height: 96 }, GroupID: 'phase' },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'set_visual_geometry',
                    StepID: 's2',
                    Geometry: { Position: { X: 48, Y: 256 }, Size: { Width: 240, Height: 96 }, GroupID: 'phase' },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'set_visual_geometry',
                    StepID: 's3',
                    Geometry: { Position: { X: 48, Y: 448 }, Size: { Width: 240, Height: 96 }, GroupID: 'phase' },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'set_visual_geometry',
                    StepID: 'sLocked',
                    Geometry: { Position: { X: 720, Y: 440 }, Size: { Width: 240, Height: 96 }, GroupID: 'locked-zone' },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_annotation',
                    AnnotationID: 'note-corridor',
                    Annotation: { Kind: 'sticky', Text: 'Review checklist', Position: { X: 460, Y: 60 }, Size: { Width: 180, Height: 90 } },
                },
            ],
            { AtomicBatch: true },
        );
        draft = ApplyWorkflowEdgeGeometry(draft, 'p1', { Waypoints: [{ X: 500, Y: 300 }] });
        draft = ApplyWorkflowEdgeGeometry(draft, 'pLocked', { Waypoints: [{ X: 840, Y: 560 }] });

        const revBeforeLR = draft.Revision;
        const lrDraft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'set_visual_direction',
            Direction: 'LR',
            Relayout: true,
            LockedStepIDs: ['sLocked'],
        });

        // Single revision increment for layout + group resize + waypoint clear.
        expect(lrDraft.Revision).toBe(revBeforeLR + 1);
        expect(lrDraft.VisualSettings?.Direction).toBe('LR');

        const phaseLR = lrDraft.VisualGroupsByID!.phase!;
        for (const id of ['s1', 's2', 's3']) {
            const node = lrDraft.VisualNodesByID![id]!;
            const pos = node.Position!;
            const size = node.Size!;
            expect(pos.X).toBeGreaterThanOrEqual(phaseLR.Position.X);
            expect(pos.X + size.Width).toBeLessThanOrEqual(phaseLR.Position.X + phaseLR.Size.Width);
            expect(pos.Y).toBeGreaterThanOrEqual(phaseLR.Position.Y);
            expect(pos.Y + size.Height).toBeLessThanOrEqual(phaseLR.Position.Y + phaseLR.Size.Height);
        }
        expect(phaseLR.Size.Width).toBeGreaterThan(phaseLR.Size.Height);

        // Stale waypoints and legacy PathPoints on moved edge are cleared; locked step, its group, empty zone, and locked edge stay intact.
        expect(lrDraft.VisualEdgesByID?.p1?.Waypoints).toBeUndefined();
        expect(lrDraft.PathsByID.p1.PathPoints).toBeUndefined();
        expect(lrDraft.VisualNodesByID?.sLocked?.Position).toEqual({ X: 720, Y: 440 });
        expect(lrDraft.VisualGroupsByID?.['locked-zone']?.Position).toEqual({ X: 700, Y: 400 });
        expect(lrDraft.VisualGroupsByID?.['empty-zone']?.Position).toEqual({ X: 900, Y: 40 });
        // Sticky note parked in the TB right margin relocates cleanly clear of LR steps/groups.
        const movedNote = lrDraft.VisualAnnotationsByID!['note-corridor']!;
        for (const id of ['s1', 's2', 's3']) {
            const node = lrDraft.VisualNodesByID![id]!;
            const overlapsNode =
                movedNote.Position.X < node.Position!.X + node.Size!.Width &&
                movedNote.Position.X + movedNote.Size.Width > node.Position!.X &&
                movedNote.Position.Y < node.Position!.Y + node.Size!.Height &&
                movedNote.Position.Y + movedNote.Size.Height > node.Position!.Y;
            expect(overlapsNode).toBe(false);
        }
        expect(lrDraft.VisualEdgesByID?.pLocked?.Waypoints).toEqual([{ X: 840, Y: 560 }]);

        // Toggle back LR -> TB and verify phase box adapts vertically around all three members again.
        const tbDraft = ApplyWorkflowVisualOperation(lrDraft, {
            ExpectedRevision: lrDraft.Revision,
            Type: 'set_visual_direction',
            Direction: 'TB',
            Relayout: true,
            LockedStepIDs: ['sLocked'],
        });
        expect(tbDraft.Revision).toBe(lrDraft.Revision + 1);
        const phaseTB = tbDraft.VisualGroupsByID!.phase!;
        for (const id of ['s1', 's2', 's3']) {
            const node = tbDraft.VisualNodesByID![id]!;
            const pos = node.Position!;
            const size = node.Size!;
            expect(pos.X).toBeGreaterThanOrEqual(phaseTB.Position.X);
            expect(pos.X + size.Width).toBeLessThanOrEqual(phaseTB.Position.X + phaseTB.Size.Width);
            expect(pos.Y).toBeGreaterThanOrEqual(phaseTB.Position.Y);
            expect(pos.Y + size.Height).toBeLessThanOrEqual(phaseTB.Position.Y + phaseTB.Size.Height);
        }
        expect(phaseTB.Size.Height).toBeGreaterThan(phaseTB.Size.Width);
    });

    it('avoids pairwise connector pill overlap for fan-out and fan-in in both TB and LR and honors LabelPlacement (F-4)', () => {
        const rectsOverlap = (a: DiagramRect, b: DiagramRect): boolean =>
            a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;

        let draft = CreateWorkflowDraft({ Name: 'ICF Diamond Convergence' });
        draft.StepsByID = {
            intake: { Name: 'Intake Motion', StepType: 'Human', StartingStep: true },
            triage: { Name: 'Triage Decision', StepType: 'Decision', StartingStep: false },
            fast: { Name: 'Fast Track', StepType: 'Action', StartingStep: false },
            jury: { Name: 'Jury Panel', StepType: 'Human', StartingStep: false },
            publish: { Name: 'Publish Ruling', StepType: 'Action', StartingStep: false },
        };
        draft.PathsByID = {
            pStart: { OriginStepID: 'intake', DestinationStepID: 'triage', Priority: 0, Sequence: 0, Condition: 'true', Description: 'Start Triage' },
            pFast: { OriginStepID: 'triage', DestinationStepID: 'fast', Priority: 1, Sequence: 0, Condition: 'fastTrack', Description: 'Fast Route' },
            pJury: { OriginStepID: 'triage', DestinationStepID: 'jury', Priority: 2, Sequence: 1, Condition: 'needsJury', Description: 'Jury Review' },
            pApprove: { OriginStepID: 'fast', DestinationStepID: 'publish', Priority: 1, Sequence: 0, Condition: 'ok', Description: 'Approved' },
            pVerdict: { OriginStepID: 'jury', DestinationStepID: 'publish', Priority: 2, Sequence: 0, Condition: 'verdict', Description: 'Jury Verdict' },
        };

        for (const direction of ['TB', 'LR'] as const) {
            const laidOut = ApplyWorkflowVisualOperation(draft, {
                ExpectedRevision: draft.Revision,
                Type: 'layout_workflow',
                Direction: direction,
            });
            const doc = ProjectWorkflowToDiagram(laidOut, { SafeLabelsOnly: false });
            const routes = ComputeDiagramRoutes(doc);
            const scene = BuildDiagramScene(doc);

            const routeBounds = Array.from(routes.Values())
                .map((r) => r.LabelRect)
                .filter((b): b is DiagramRect => Boolean(b));
            expect(routeBounds.length).toBeGreaterThanOrEqual(4);
            for (let i = 0; i < routeBounds.length; i++) {
                for (let j = i + 1; j < routeBounds.length; j++) {
                    expect(rectsOverlap(routeBounds[i]!, routeBounds[j]!)).toBe(false);
                }
            }

            const sceneBounds = scene.Edges.map((e) => e.LabelBounds).filter((b): b is DiagramRect => Boolean(b));
            expect(sceneBounds.length).toBeGreaterThanOrEqual(4);
            for (let i = 0; i < sceneBounds.length; i++) {
                for (let j = i + 1; j < sceneBounds.length; j++) {
                    expect(rectsOverlap(sceneBounds[i]!, sceneBounds[j]!)).toBe(false);
                }
            }

            // Specifically confirm converging 'Approved' and 'Jury Verdict' labels do not overlap.
            const approvedEdge = scene.Edges.find((e) => e.ID === 'pApprove');
            const verdictEdge = scene.Edges.find((e) => e.ID === 'pVerdict');
            expect(approvedEdge?.LabelBounds).toBeDefined();
            expect(verdictEdge?.LabelBounds).toBeDefined();
            expect(rectsOverlap(approvedEdge!.LabelBounds!, verdictEdge!.LabelBounds!)).toBe(false);
        }

        // Persisted LabelPlacement ('start' vs 'end') must project distinct routing guides and shift pill position.
        const lr = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'layout_workflow',
            Direction: 'LR',
        });
        const startPlaced = ApplyWorkflowEdgeGeometry(lr, 'pApprove', { LabelPlacement: 'start' });
        const endPlaced = ApplyWorkflowEdgeGeometry(lr, 'pApprove', { LabelPlacement: 'end' });
        const docStart = ProjectWorkflowToDiagram(startPlaced, { SafeLabelsOnly: false });
        const docEnd = ProjectWorkflowToDiagram(endPlaced, { SafeLabelsOnly: false });
        expect(docStart.Edges.find((e) => e.ID === 'pApprove')?.Waypoints).not.toEqual(
            docEnd.Edges.find((e) => e.ID === 'pApprove')?.Waypoints,
        );
        const sceneStart = BuildDiagramScene(docStart).Edges.find((e) => e.ID === 'pApprove')!.LabelBounds!;
        const sceneEnd = BuildDiagramScene(docEnd).Edges.find((e) => e.ID === 'pApprove')!.LabelBounds!;
        const dist = Math.hypot(
            sceneEnd.X + sceneEnd.Width / 2 - (sceneStart.X + sceneStart.Width / 2),
            sceneEnd.Y + sceneEnd.Height / 2 - (sceneStart.Y + sceneStart.Height / 2),
        );
        expect(dist).toBeGreaterThan(20);
    });

    it('projects AccentToken onto DiagramAnnotation.Tone and tints rendered scene annotations (F-7)', () => {
        let draft = createIcfWorkflow();
        draft = ApplyWorkflowVisualOperations(
            draft,
            [
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_annotation',
                    AnnotationID: 'sticky-error',
                    Annotation: {
                        Kind: 'sticky',
                        Text: 'Urgent Claire review',
                        Position: { X: 480, Y: 40 },
                        Size: { Width: 200, Height: 100 },
                        AccentToken: 'var(--mj-status-error)',
                    },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_annotation',
                    AnnotationID: 'sticky-plain',
                    Annotation: {
                        Kind: 'sticky',
                        Text: 'Plain note',
                        Position: { X: 480, Y: 180 },
                        Size: { Width: 200, Height: 100 },
                    },
                },
                {
                    ExpectedRevision: draft.Revision,
                    Type: 'upsert_visual_annotation',
                    AnnotationID: 'callout-success',
                    Annotation: {
                        Kind: 'callout',
                        Text: 'Verified by ICF',
                        Position: { X: 480, Y: 320 },
                        Size: { Width: 200, Height: 90 },
                        AccentToken: 'var(--mj-status-success)',
                    },
                },
            ],
            { AtomicBatch: true },
        );

        const projected = ProjectWorkflowToDiagram(draft, { SafeLabelsOnly: false });
        const errorAnn = projected.Annotations?.find((a) => a.ID === 'sticky-error');
        const calloutAnn = projected.Annotations?.find((a) => a.ID === 'callout-success');
        expect(errorAnn?.Tone).toBe('error');
        expect(calloutAnn?.Tone).toBe('success');

        const scene = BuildDiagramScene(projected);
        const sceneError = scene.Annotations.find((a) => a.ID === 'sticky-error')!;
        const scenePlain = scene.Annotations.find((a) => a.ID === 'sticky-plain')!;
        const sceneCallout = scene.Annotations.find((a) => a.ID === 'callout-success')!;
        expect(sceneError.Tone).toBe('error');
        expect(sceneError.Paths[0]?.Fill).not.toBe(scenePlain.Paths[0]?.Fill);
        expect(sceneError.Paths[0]?.Stroke).not.toBe(scenePlain.Paths[0]?.Stroke);
        expect(sceneCallout.Tone).toBe('success');
        expect(sceneCallout.Paths[0]?.Fill).not.toBe(scenePlain.Paths[0]?.Fill);
        expect(sceneCallout.Paths[0]?.Stroke).not.toBe(scenePlain.Paths[0]?.Stroke);
    });

    it('allows adding, moving, and editing annotations in a draft containing orphan node/edge overlay rows while enforcing strict anchors on the written note (F-3)', () => {
        let draft = createIcfWorkflow();
        draft.VisualNodesByID = {
            '44444444-4444-4444-8444-444444444444': { Position: { X: 200, Y: 200 } },
        };
        draft.VisualEdgesByID = {
            '55555555-5555-4555-8555-555555555555': { Routing: 'curved' },
        };
        draft.VisualAnnotationsByID = {
            'note-claire': {
                ID: 'note-claire',
                Kind: 'sticky',
                Text: 'Initial Claire reminder',
                Position: { X: 400, Y: 60 },
                Size: { Width: 180, Height: 90 },
            },
        };

        // Editing an existing sticky note succeeds despite the unrelated orphan VisualNodesByID/VisualEdgesByID rows.
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'note-claire',
            Annotation: {
                Kind: 'sticky',
                Text: 'Updated Claire reminder',
                Position: { X: 440, Y: 96 },
                Size: { Width: 200, Height: 100 },
                Anchor: { Kind: 'step', ElementID: 'intake' },
            },
        });
        expect(draft.VisualAnnotationsByID?.['note-claire']?.Text).toBe('Updated Claire reminder');
        expect(draft.VisualAnnotationsByID?.['note-claire']?.Position).toEqual({ X: 440, Y: 96 });

        // Adding a brand-new note also succeeds.
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'note-new',
            Annotation: {
                Kind: 'callout',
                Text: 'ICF compliance check',
                Position: { X: 440, Y: 220 },
                Size: { Width: 200, Height: 90 },
            },
        });
        expect(draft.VisualAnnotationsByID?.['note-new']?.Text).toBe('ICF compliance check');

        // Strict reference validation STILL rejects an invalid anchor on the annotation being written.
        expect(() =>
            ApplyWorkflowVisualOperation(draft, {
                ExpectedRevision: draft.Revision,
                Type: 'upsert_visual_annotation',
                AnnotationID: 'note-bad-anchor',
                Annotation: {
                    Kind: 'sticky',
                    Text: 'Broken anchor',
                    Position: { X: 440, Y: 340 },
                    Size: { Width: 180, Height: 90 },
                    Anchor: { Kind: 'step', ElementID: '44444444-4444-4444-8444-444444444444' },
                },
            }),
        ).toThrow(/anchor references missing step/i);
    });

    it('diffs, merges, clears, and safe-strips VisualEdgesByID.Label cleanly without touching executable path conditions', () => {
        const base = createIcfWorkflow();
        const withLabel = ApplyWorkflowEdgeGeometry(base, 'p2', { Label: 'Priority Escalation' });
        const withPlacement = ApplyWorkflowEdgeGeometry(base, 'p2', { LabelPlacement: 'start' });

        // Diff detects concise visual Label separately from executable PathsByID
        const diff = ComputeWorkflowDraftDiff(base, withLabel);
        expect(diff).toEqual([
            {
                Section: 'VisualEdgesByID',
                Key: 'p2',
                Field: undefined,
                Before: undefined,
                After: { Label: 'Priority Escalation' },
                Kind: 'Added',
            },
        ]);

        // Disjoint concurrent edits (Label vs LabelPlacement on the same new visual edge) merge cleanly
        const merged = MergeWorkflowDrafts(base, withLabel, withPlacement);
        expect(merged).not.toBeNull();
        expect(merged!.VisualEdgesByID?.p2).toEqual({
            Label: 'Priority Escalation',
            LabelPlacement: 'start',
        });

        // Clearing Label with null removes it cleanly while retaining LabelPlacement
        const cleared = ApplyWorkflowEdgeGeometry(merged!, 'p2', { Label: null });
        expect(cleared.VisualEdgesByID?.p2).toEqual({ LabelPlacement: 'start' });
        expect(cleared.PathsByID.p2.Condition).toBe(base.PathsByID.p2.Condition);
    });

    it('clears stale VisualEdgesByID.Label when update_path changes Condition or unconditional Description, while preserving Label on unrelated path edits (PR1-M08 F-2)', () => {
        const base = createIcfWorkflow();
        const labelled = ApplyWorkflowEdgeGeometry(
            ApplyWorkflowEdgeGeometry(base, 'p2', {
                Routing: 'orthogonal',
                LabelPlacement: 'start',
                Label: 'High Confidence',
            }),
            'p1',
            { Label: 'Always Forward' },
        );

        // 1. Unrelated path edits (Priority, Sequence, or Description on a conditional path whose Condition is unchanged) keep the authored Label.
        const reprioritized = ApplyWorkflowDraftOperation(labelled, {
            ExpectedRevision: labelled.Revision,
            Type: 'update_path',
            PathID: 'p2',
            Changes: { Priority: 250, Description: 'Updated hover tooltip without changing condition' },
        });
        expect(reprioritized.VisualEdgesByID?.p2?.Label).toBe('High Confidence');
        expect(ProjectWorkflowToDiagram(reprioritized, { SafeLabelsOnly: false }).Edges.find((e) => e.ID === 'p2')?.Label).toBe('High Confidence');

        // No-op Condition patch with identical string also preserves Label.
        const noopCondition = ApplyWorkflowDraftOperation(reprioritized, {
            ExpectedRevision: reprioritized.Revision,
            Type: 'update_path',
            PathID: 'p2',
            Changes: { Condition: reprioritized.PathsByID.p2.Condition },
        });
        expect(noopCondition.VisualEdgesByID?.p2?.Label).toBe('High Confidence');

        // 2. Editing Condition on a labelled conditional path clears the stale Label while preserving Routing/LabelPlacement.
        const reconditioned = ApplyWorkflowDraftOperation(noopCondition, {
            ExpectedRevision: noopCondition.Revision,
            Type: 'update_path',
            PathID: 'p2',
            Changes: {
                Condition: 'payload.totallyDifferent === true',
                Description: 'New route',
            },
        });
        expect(reconditioned.VisualEdgesByID?.p2?.Label).toBeUndefined();
        expect(reconditioned.VisualEdgesByID?.p2?.Routing).toBe('orthogonal');
        expect(reconditioned.VisualEdgesByID?.p2?.LabelPlacement).toBe('start');
        const projectedAfterCond = ProjectWorkflowToDiagram(reconditioned, { SafeLabelsOnly: false, StudioMode: 'pro' });
        const edgeP2 = projectedAfterCond.Edges.find((e) => e.ID === 'p2');
        expect(edgeP2?.Label).not.toBe('High Confidence');
        expect(edgeP2?.Label).toContain('payload.totallyDifferent');

        // 3. Editing Description on a labelled unconditional path clears its stale Label (and removes empty visual edge row).
        const unchangedPriorityP1 = ApplyWorkflowDraftOperation(reconditioned, {
            ExpectedRevision: reconditioned.Revision,
            Type: 'update_path',
            PathID: 'p1',
            Changes: { Priority: 50 },
        });
        expect(unchangedPriorityP1.VisualEdgesByID?.p1?.Label).toBe('Always Forward');

        const redescribedP1 = ApplyWorkflowDraftOperation(unchangedPriorityP1, {
            ExpectedRevision: unchangedPriorityP1.Revision,
            Type: 'update_path',
            PathID: 'p1',
            Changes: { Description: 'Next Stage' },
        });
        expect(redescribedP1.VisualEdgesByID?.p1).toBeUndefined();
        expect(ProjectWorkflowToDiagram(redescribedP1, { SafeLabelsOnly: false }).Edges.find((e) => e.ID === 'p1')?.Label).toBe('Next Stage');
    });
});
