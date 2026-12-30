import { describe, expect, it } from 'vitest';
import {
    ApplyWorkflowDraftHistoryTransition,
    ApplyWorkflowDraftOperation,
    ApplyWorkflowEdgeGeometry,
    ApplyWorkflowNodeGeometry,
    ComputeWorkflowDraftDiff,
    CreateWorkflowDraft,
    DetectWorkflowDraftConflicts,
    HasWorkflowDraftSchema,
    MergeWorkflowDrafts,
    ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument,
} from '../index.js';
import { ApplyWorkflowVisualOperation, ProjectWorkflowToDiagram } from '../diagram/index.js';

function createBaseDraft(): WorkflowDraftDocument {
    const draft = CreateWorkflowDraft({ Name: 'ICF Competition Judging' });
    draft.StepsByID = {
        intake: { Name: 'Flight Intake', StepType: 'Human', StartingStep: true },
        jury: { Name: 'Jury Scoring', StepType: 'Human', StartingStep: false },
    };
    draft.PathsByID = {
        'to-jury': { OriginStepID: 'intake', DestinationStepID: 'jury', Priority: 0, Sequence: 0 },
    };
    return draft;
}

describe('Workflow visual roots wire contract, diff, merge, and delete paths (PR1-S19)', () => {
    it('treats absent and empty visual containers as equal and excludes duplicate mirror diffs', () => {
        const a = createBaseDraft();
        const b = structuredClone(a);
        b.VisualNodesByID = {};
        b.VisualEdgesByID = {};
        b.VisualGroupsByID = {};
        b.VisualAnnotationsByID = {};
        b.VisualSettings = { SchemaVersion: 1 };

        expect(ComputeWorkflowDraftDiff(a, b)).toEqual([]);

        const moved = ApplyWorkflowNodeGeometry(a, 'intake', { Position: { X: 200, Y: 100 } });
        const diff = ComputeWorkflowDraftDiff(a, moved);
        expect(diff.some((c) => c.Section === 'VisualNodesByID' && c.Key === 'intake')).toBe(true);
        // Legacy mirror PositionX/PositionY must NOT appear as duplicate diffs when covered by VisualNodesByID.
        expect(diff.some((c) => c.Section === 'StepsByID' && (c.Field === 'PositionX' || c.Field === 'PositionY'))).toBe(false);
    });

    it('merges independent additions to the same newly created visual row and rejects divergent overlaps', () => {
        const base = createBaseDraft();
        const local = ApplyWorkflowNodeGeometry(base, 'intake', { Position: { X: 180, Y: 90 } });
        const remote = ApplyWorkflowNodeGeometry(base, 'intake', { Shape: 'start-end', AccentToken: 'var(--mj-status-success)' });

        const merged = MergeWorkflowDrafts(base, local, remote);
        expect(merged).not.toBeNull();
        expect(merged!.VisualNodesByID?.intake).toEqual({
            Position: { X: 180, Y: 90 },
            Shape: 'start-end',
            AccentToken: 'var(--mj-status-success)',
        });
        expect(merged!.StepsByID.intake.PositionX).toBe(180);
        expect(merged!.StepsByID.intake.PositionY).toBe(90);

        // Divergent atomic Position tuples conflict cleanly.
        const remoteMoved = ApplyWorkflowNodeGeometry(base, 'intake', { Position: { X: 400, Y: 90 } });
        expect(DetectWorkflowDraftConflicts(base, local, remoteMoved).length).toBeGreaterThan(0);
        expect(MergeWorkflowDrafts(base, local, remoteMoved)).toBeNull();
    });

    it('merges independent VisualSettings changes alongside unrelated Agent.TypeConfiguration failurePolicy', () => {
        const base = createBaseDraft();
        const local = ApplyWorkflowVisualOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'set_visual_direction',
            Direction: 'LR',
        });
        const remote = ApplyWorkflowDraftOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'set_agent_fields',
            Changes: { TypeConfiguration: JSON.stringify({ failurePolicy: 'CompensateCompleted' }) },
        });
        const merged = MergeWorkflowDrafts(base, local, remote);
        expect(merged).not.toBeNull();
        expect(merged!.VisualSettings?.Direction).toBe('LR');
        expect(merged!.Agent.TypeConfiguration).toContain('CompensateCompleted');
    });

    it('detects group deletion vs membership conflicts and step deletion vs attached visual conflicts', () => {
        let base = createBaseDraft();
        base = ApplyWorkflowVisualOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'upsert_visual_group',
            GroupID: 'phase-intake',
            Group: { Kind: 'group', Label: 'Intake', Position: { X: 40, Y: 40 }, Size: { Width: 320, Height: 220 } },
        });

        const deleteGroup = ApplyWorkflowVisualOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'remove_visual_group',
            GroupID: 'phase-intake',
        });
        const joinGroup = ApplyWorkflowNodeGeometry(base, 'intake', { GroupID: 'phase-intake' });
        expect(DetectWorkflowDraftConflicts(base, deleteGroup, joinGroup).length).toBeGreaterThan(0);
        expect(MergeWorkflowDrafts(base, deleteGroup, joinGroup)).toBeNull();

        const deleteStep = ApplyWorkflowDraftOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'remove_step',
            StepID: 'jury',
        });
        const moveDeleted = ApplyWorkflowNodeGeometry(base, 'jury', { Position: { X: 300, Y: 300 } });
        expect(DetectWorkflowDraftConflicts(base, deleteStep, moveDeleted).length).toBeGreaterThan(0);
        expect(MergeWorkflowDrafts(base, deleteStep, moveDeleted)).toBeNull();
    });

    it('prunes visual rows on remove_step/remove_path and blocks reserved keys in set_agent_fields', () => {
        let draft = createBaseDraft();
        draft = ApplyWorkflowNodeGeometry(draft, 'jury', { Position: { X: 120, Y: 280 } });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'set_visual_edge',
            PathID: 'to-jury',
            Geometry: { Routing: 'curved' },
        });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'jury-note',
            Annotation: {
                Kind: 'callout',
                Text: 'Blind scoring note',
                Position: { X: 400, Y: 280 },
                Size: { Width: 180, Height: 90 },
                Anchor: { Kind: 'step', ElementID: 'jury' },
            },
        });

        const afterRemove = ApplyWorkflowDraftOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'remove_step',
            StepID: 'jury',
        });
        expect(afterRemove.VisualNodesByID?.jury).toBeUndefined();
        expect(afterRemove.VisualEdgesByID?.['to-jury']).toBeUndefined();
        expect(afterRemove.VisualAnnotationsByID?.['jury-note']?.Anchor).toBeUndefined();
        expect(afterRemove.VisualAnnotationsByID?.['jury-note']?.Text).toBe('Blind scoring note');

        // set_agent_fields must never introduce reserved paths or diagram keys.
        expect(() =>
            ApplyWorkflowDraftOperation(draft, {
                ExpectedRevision: draft.Revision,
                Type: 'set_agent_fields',
                Changes: { TypeConfiguration: JSON.stringify({ diagram: { SchemaVersion: 1 } }) },
            }),
        ).toThrow(/reserved/i);

        // Corrupt visual schema fails HasWorkflowDraftSchema without using Losses.
        const corrupt = structuredClone(draft);
        corrupt.VisualSettings = { SchemaVersion: 99 as 1 };
        expect(HasWorkflowDraftSchema(corrupt)).toBe(false);
        expect(ValidateWorkflowDraftStructure(corrupt).some((i) => i.Code === 'VisualSchema')).toBe(true);
    });

    it('reconciles legacy-only move and resize edits during MergeWorkflowDrafts without reverting them (F-10)', () => {
        const base = ApplyWorkflowNodeGeometry(createBaseDraft(), 'intake', {
            Position: { X: 100, Y: 80 },
            Size: { Width: 240, Height: 96 },
        });
        const legacyEdited = structuredClone(base);
        legacyEdited.StepsByID.intake.PositionX = 320;
        legacyEdited.StepsByID.intake.PositionY = 200;
        legacyEdited.StepsByID.intake.Width = 300;
        legacyEdited.StepsByID.intake.Height = 120;

        const remoteRenamed = ApplyWorkflowDraftOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'update_step',
            StepID: 'jury',
            Changes: { Name: 'ICF Jury Panel' },
        });

        const merged = MergeWorkflowDrafts(base, legacyEdited, remoteRenamed);
        expect(merged).not.toBeNull();
        expect(merged!.VisualNodesByID?.intake?.Position).toEqual({ X: 320, Y: 200 });
        expect(merged!.VisualNodesByID?.intake?.Size).toEqual({ Width: 300, Height: 120 });
        expect(merged!.StepsByID.intake.PositionX).toBe(320);
        expect(merged!.StepsByID.intake.Width).toBe(300);
        expect(merged!.StepsByID.jury.Name).toBe('ICF Jury Panel');
    });

    it('clears legacy PathPoints when relayout or edge edit clears Waypoints on one side of a merge (F-2)', () => {
        let base = ApplyWorkflowNodeGeometry(createBaseDraft(), 'intake', { Position: { X: 100, Y: 60 } });
        base = ApplyWorkflowNodeGeometry(base, 'jury', { Position: { X: 100, Y: 260 } });
        base = ApplyWorkflowEdgeGeometry(base, 'to-jury', {
            Waypoints: [
                { X: 900, Y: 10 },
                { X: 900, Y: 290 },
            ],
        });
        expect(base.PathsByID['to-jury']?.PathPoints).toContain('900');

        // Local switches direction TB -> LR with Relayout (clears Waypoints and PathPoints).
        const local = ApplyWorkflowVisualOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'set_visual_direction',
            Direction: 'LR',
            Relayout: true,
        });
        expect(local.VisualEdgesByID?.['to-jury']?.Waypoints).toBeUndefined();
        expect(local.PathsByID['to-jury']?.PathPoints).toBeUndefined();

        // Remote edits only Agent.Description.
        const remote = ApplyWorkflowDraftOperation(base, {
            ExpectedRevision: base.Revision,
            Type: 'set_agent_fields',
            Changes: { Description: 'Updated ICF judging rubric description' },
        });

        // Both merge orders must keep PathPoints cleared and project zero stale (900,10)/(900,290) waypoints.
        for (const merged of [MergeWorkflowDrafts(base, local, remote), MergeWorkflowDrafts(base, remote, local)]) {
            expect(merged).not.toBeNull();
            expect(merged!.VisualSettings?.Direction).toBe('LR');
            expect(merged!.Agent.Description).toBe('Updated ICF judging rubric description');
            expect(merged!.VisualEdgesByID?.['to-jury']?.Waypoints).toBeUndefined();
            expect(merged!.PathsByID['to-jury']?.PathPoints).toBeUndefined();
            const projected = ProjectWorkflowToDiagram(merged!, { SafeLabelsOnly: false });
            const edge = projected.Edges.find((e) => e.ID === 'to-jury');
            expect(edge?.Waypoints ?? []).not.toContainEqual({ X: 900, Y: 10 });
            expect(edge?.Waypoints ?? []).not.toContainEqual({ X: 900, Y: 290 });
        }

        // Also cover field-level Waypoints removal when Routing remains on VisualEdgesByID.
        const routedBase = ApplyWorkflowEdgeGeometry(base, 'to-jury', { Routing: 'curved' });
        const clearedOnlyWaypoints = ApplyWorkflowEdgeGeometry(routedBase, 'to-jury', { Waypoints: null });
        const remoteDesc = ApplyWorkflowDraftOperation(routedBase, {
            ExpectedRevision: routedBase.Revision,
            Type: 'set_agent_fields',
            Changes: { Description: 'Curved routing description' },
        });
        const mergedRouted = MergeWorkflowDrafts(routedBase, clearedOnlyWaypoints, remoteDesc);
        expect(mergedRouted).not.toBeNull();
        expect(mergedRouted!.VisualEdgesByID?.['to-jury']?.Routing).toBe('curved');
        expect(mergedRouted!.VisualEdgesByID?.['to-jury']?.Waypoints).toBeUndefined();
        expect(mergedRouted!.PathsByID['to-jury']?.PathPoints).toBeUndefined();
    });

    it('applies selective undo/redo preserving concurrent collaborator steps and refusing remote deletion conflicts (F-1)', () => {
        const before = createBaseDraft();
        // Local adds first sticky note.
        const afterNote = ApplyWorkflowVisualOperation(before, {
            ExpectedRevision: before.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'claire-note',
            Annotation: {
                Kind: 'sticky',
                Text: 'Check anonymized scores',
                Position: { X: 420, Y: 80 },
                Size: { Width: 180, Height: 90 },
            },
        });
        // Collaborator adds step 'certify' while note is present.
        const currentWithCollab = ApplyWorkflowDraftOperation(afterNote, {
            ExpectedRevision: afterNote.Revision,
            Type: 'add_step',
            StepID: 'certify',
            Step: { Name: 'Issue Certificate', StepType: 'Human', StartingStep: false },
        });

        // Selective Undo removes 'claire-note', keeps collaborator's 'certify', and emits explicit visual roots.
        const undone = ApplyWorkflowDraftHistoryTransition(currentWithCollab, afterNote, before);
        expect(undone).not.toBeNull();
        expect(undone!.StepsByID.certify?.Name).toBe('Issue Certificate');
        expect(undone!.VisualAnnotationsByID).toEqual({});
        expect(undone!.VisualNodesByID).toEqual({});
        expect(undone!.Revision).toBe(currentWithCollab.Revision + 1);

        // Selective Redo restores 'claire-note' while keeping 'certify'.
        const redone = ApplyWorkflowDraftHistoryTransition(undone!, before, afterNote);
        expect(redone).not.toBeNull();
        expect(redone!.StepsByID.certify?.Name).toBe('Issue Certificate');
        expect(redone!.VisualAnnotationsByID?.['claire-note']?.Text).toBe('Check anonymized scores');

        // Refuses to silently restore a step deleted by another user (§2.4.2).
        const localEditedJury = ApplyWorkflowDraftOperation(before, {
            ExpectedRevision: before.Revision,
            Type: 'update_step',
            StepID: 'jury',
            Changes: { Name: 'Blind Jury Review' },
        });
        const remoteDeletedJury = ApplyWorkflowDraftOperation(localEditedJury, {
            ExpectedRevision: localEditedJury.Revision,
            Type: 'remove_step',
            StepID: 'jury',
        });
        expect(ApplyWorkflowDraftHistoryTransition(remoteDeletedJury, localEditedJury, before)).toBeNull();
    });
});
