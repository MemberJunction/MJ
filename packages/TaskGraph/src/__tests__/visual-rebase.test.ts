import { describe, expect, it } from 'vitest';
import {
    ApplyWorkflowDraftOperation,
    ApplyWorkflowEdgeGeometry,
    ApplyWorkflowNodeGeometry,
    CreateWorkflowDraft,
    type WorkflowDraftDocument,
} from '@memberjunction/workflow-studio-core';
import { ApplyWorkflowVisualOperation, ProjectWorkflowToDiagram } from '@memberjunction/workflow-studio-core/diagram';
import { RebaseWorkflowDraft } from '../operations/workflow-rebase';

const STEP_A = '11111111-1111-4111-8111-111111111111';
const STEP_B = '22222222-2222-4222-8222-222222222222';
const PATH_AB = '33333333-3333-4333-8333-333333333333';

function createBaseLiveDraft(): WorkflowDraftDocument {
    const draft = CreateWorkflowDraft({ Name: 'ICF Rebase Flow' });
    draft.Base = { AgentID: '99999999-9999-4999-8999-999999999999', LiveFingerprint: 'fp-1' };
    draft.StepsByID = {
        [STEP_A]: { Name: 'Intake', StepType: 'Human', StartingStep: true },
        [STEP_B]: { Name: 'Review', StepType: 'Human', StartingStep: false },
    };
    draft.PathsByID = {
        [PATH_AB]: { OriginStepID: STEP_A, DestinationStepID: STEP_B, Priority: 0, Sequence: 0 },
    };
    return draft;
}

describe('RebaseWorkflowDraft visual roots & restored row identifier remap (PR1-S19)', () => {
    it('merges independent visual group/layout edits against live step edits cleanly', () => {
        const baseline = createBaseLiveDraft();
        let draft = ApplyWorkflowNodeGeometry(baseline, STEP_A, { Position: { X: 160, Y: 80 } });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_group',
            GroupID: 'phase-intake',
            Group: { Kind: 'group', Label: 'Intake Phase', Position: { X: 120, Y: 40 }, Size: { Width: 320, Height: 200 } },
        });

        const live = ApplyWorkflowDraftOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'update_step',
            StepID: STEP_B,
            Changes: { Name: 'Claire Dubois Final Review' },
        });
        live.Base = { ...live.Base, LiveFingerprint: 'fp-2' };

        const rebased = RebaseWorkflowDraft(baseline, draft, live);
        expect(rebased.Conflicts).toEqual([]);
        expect(rebased.Draft.StepsByID[STEP_B]?.Name).toBe('Claire Dubois Final Review');
        expect(rebased.Draft.VisualNodesByID?.[STEP_A]?.Position).toEqual({ X: 160, Y: 80 });
        expect(rebased.Draft.VisualGroupsByID?.['phase-intake']?.Label).toBe('Intake Phase');
        expect(rebased.Draft.StepsByID[STEP_A]?.PositionX).toBe(160);
    });

    it('remaps visual rows and anchors for BOTH restored steps and restored paths (including collision suffixes)', () => {
        let baseline = createBaseLiveDraft();
        baseline = ApplyWorkflowNodeGeometry(baseline, STEP_B, { Position: { X: 160, Y: 280 } });
        baseline = ApplyWorkflowVisualOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'set_visual_edge',
            PathID: PATH_AB,
            Geometry: { Routing: 'curved', LabelPlacement: 'center' },
        });
        baseline = ApplyWorkflowVisualOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'step-note',
            Annotation: {
                Kind: 'sticky',
                Text: 'Step B reminder',
                Position: { X: 440, Y: 280 },
                Size: { Width: 180, Height: 90 },
                Anchor: { Kind: 'step', ElementID: STEP_B },
            },
        });
        baseline = ApplyWorkflowVisualOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'path-note',
            Annotation: {
                Kind: 'callout',
                Text: 'Path AB reminder',
                Position: { X: 300, Y: 180 },
                Size: { Width: 180, Height: 90 },
                Anchor: { Kind: 'path', ElementID: PATH_AB },
            },
        });

        // Live deletes STEP_B (and incident PATH_AB).
        const live = ApplyWorkflowDraftOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'remove_step',
            StepID: STEP_B,
        });
        live.Base = { ...live.Base, LiveFingerprint: 'fp-2' };

        // Draft modifies STEP_B and PATH_AB and chooses keep-draft so both STEP_B and PATH_AB are restored under new temp keys.
        let draft = ApplyWorkflowDraftOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'update_step',
            StepID: STEP_B,
            Changes: { Name: 'Restored Claire Review' },
        });
        draft = ApplyWorkflowDraftOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'update_path',
            PathID: PATH_AB,
            Changes: { Description: 'Restored routing to Claire review' },
        });

        const rebased = RebaseWorkflowDraft(baseline, draft, live, 'keep-draft');
        const restoredStepKey = 'restored-' + STEP_B;
        const restoredPathKey = 'restored-' + PATH_AB;

        expect(rebased.Draft.StepsByID[restoredStepKey]?.Name).toBe('Restored Claire Review');
        expect(rebased.Draft.PathsByID[restoredPathKey]?.DestinationStepID).toBe(restoredStepKey);
        expect(rebased.Draft.VisualNodesByID?.[restoredStepKey]?.Position).toEqual({ X: 160, Y: 280 });
        expect(rebased.Draft.VisualNodesByID?.[STEP_B]).toBeUndefined();
        expect(rebased.Draft.VisualEdgesByID?.[restoredPathKey]?.Routing).toBe('curved');
        expect(rebased.Draft.VisualEdgesByID?.[PATH_AB]).toBeUndefined();
        expect(rebased.Draft.VisualAnnotationsByID?.['step-note']?.Anchor).toEqual({
            Kind: 'step',
            ElementID: restoredStepKey,
        });
        expect(rebased.Draft.VisualAnnotationsByID?.['path-note']?.Anchor).toEqual({
            Kind: 'path',
            ElementID: restoredPathKey,
        });

        // Stale fingerprint keep-draft also restores vanished live rows and remaps visual identifiers.
        const staleDraft = structuredClone(baseline);
        staleDraft.Base.LiveFingerprint = 'fp-stale';
        const staleRebased = RebaseWorkflowDraft(baseline, staleDraft, live, 'keep-draft');
        expect(staleRebased.Draft.VisualNodesByID?.[restoredStepKey]?.Position).toEqual({ X: 160, Y: 280 });
        expect(staleRebased.Draft.VisualEdgesByID?.[restoredPathKey]?.Routing).toBe('curved');
    });

    it('reconciles legacy-only move and resize edits on draft and live during RebaseWorkflowDraft (F-10)', () => {
        const baseline = ApplyWorkflowNodeGeometry(createBaseLiveDraft(), STEP_A, {
            Position: { X: 100, Y: 80 },
            Size: { Width: 240, Height: 96 },
        });
        const draft = structuredClone(baseline);
        draft.StepsByID[STEP_A]!.PositionX = 260;
        draft.StepsByID[STEP_A]!.PositionY = 140;
        draft.StepsByID[STEP_A]!.Width = 290;
        draft.StepsByID[STEP_A]!.Height = 110;

        const live = ApplyWorkflowDraftOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'update_step',
            StepID: STEP_B,
            Changes: { Name: 'Claire Rebased Review' },
        });
        live.Base = { ...live.Base, LiveFingerprint: 'fp-2' };

        const rebased = RebaseWorkflowDraft(baseline, draft, live);
        expect(rebased.Conflicts).toEqual([]);
        expect(rebased.Draft.VisualNodesByID?.[STEP_A]?.Position).toEqual({ X: 260, Y: 140 });
        expect(rebased.Draft.VisualNodesByID?.[STEP_A]?.Size).toEqual({ Width: 290, Height: 110 });
        expect(rebased.Draft.StepsByID[STEP_A]?.PositionX).toBe(260);
        expect(rebased.Draft.StepsByID[STEP_A]?.Width).toBe(290);
        expect(rebased.Draft.StepsByID[STEP_B]?.Name).toBe('Claire Rebased Review');
    });

    it('keeps cleared connector waypoints and legacy PathPoints cleared after RebaseWorkflowDraft when one side relayouts (F-2)', () => {
        let baseline = ApplyWorkflowNodeGeometry(createBaseLiveDraft(), STEP_A, { Position: { X: 100, Y: 60 } });
        baseline = ApplyWorkflowNodeGeometry(baseline, STEP_B, { Position: { X: 100, Y: 260 } });
        baseline = ApplyWorkflowEdgeGeometry(baseline, PATH_AB, {
            Waypoints: [
                { X: 900, Y: 10 },
                { X: 900, Y: 290 },
            ],
        });
        expect(baseline.PathsByID[PATH_AB]?.PathPoints).toContain('900');

        // Draft switches direction TB -> LR with Relayout (clearing Waypoints & PathPoints).
        const draftRelayout = ApplyWorkflowVisualOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'set_visual_direction',
            Direction: 'LR',
            Relayout: true,
        });
        const liveDescEdit = ApplyWorkflowDraftOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'set_agent_fields',
            Changes: { Description: 'Live ICF description update' },
        });
        liveDescEdit.Base = { ...liveDescEdit.Base, LiveFingerprint: 'fp-2' };

        const rebasedDraftRelayout = RebaseWorkflowDraft(baseline, draftRelayout, liveDescEdit);
        expect(rebasedDraftRelayout.Conflicts).toEqual([]);
        expect(rebasedDraftRelayout.Draft.VisualSettings?.Direction).toBe('LR');
        expect(rebasedDraftRelayout.Draft.Agent.Description).toBe('Live ICF description update');
        expect(rebasedDraftRelayout.Draft.VisualEdgesByID?.[PATH_AB]?.Waypoints).toBeUndefined();
        expect(rebasedDraftRelayout.Draft.PathsByID[PATH_AB]?.PathPoints).toBeUndefined();
        const projectedA = ProjectWorkflowToDiagram(rebasedDraftRelayout.Draft, { SafeLabelsOnly: false });
        expect(projectedA.Edges.find((e) => e.ID === PATH_AB)?.Waypoints ?? []).not.toContainEqual({ X: 900, Y: 10 });

        // Reverse: live switches direction TB -> LR with Relayout, draft edits only Agent.Description.
        const liveRelayout = ApplyWorkflowVisualOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'set_visual_direction',
            Direction: 'LR',
            Relayout: true,
        });
        liveRelayout.Base = { ...liveRelayout.Base, LiveFingerprint: 'fp-3' };
        const draftDescEdit = ApplyWorkflowDraftOperation(baseline, {
            ExpectedRevision: baseline.Revision,
            Type: 'set_agent_fields',
            Changes: { Description: 'Draft ICF description update' },
        });

        const rebasedLiveRelayout = RebaseWorkflowDraft(baseline, draftDescEdit, liveRelayout);
        expect(rebasedLiveRelayout.Conflicts).toEqual([]);
        expect(rebasedLiveRelayout.Draft.VisualSettings?.Direction).toBe('LR');
        expect(rebasedLiveRelayout.Draft.Agent.Description).toBe('Draft ICF description update');
        expect(rebasedLiveRelayout.Draft.VisualEdgesByID?.[PATH_AB]?.Waypoints).toBeUndefined();
        expect(rebasedLiveRelayout.Draft.PathsByID[PATH_AB]?.PathPoints).toBeUndefined();
        const projectedB = ProjectWorkflowToDiagram(rebasedLiveRelayout.Draft, { SafeLabelsOnly: false });
        expect(projectedB.Edges.find((e) => e.ID === PATH_AB)?.Waypoints ?? []).not.toContainEqual({ X: 900, Y: 290 });
    });
});
