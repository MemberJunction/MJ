import { describe, expect, it } from 'vitest';
import {
    ApplyWorkflowDraftOperation,
    ApplyWorkflowNodeGeometry,
    ComputeWorkflowDraftDiff,
    CreateWorkflowDraft,
    DetectWorkflowDraftConflicts,
    HasWorkflowDraftSchema,
    MergeWorkflowDrafts,
    ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument,
} from '../index.js';
import { ApplyWorkflowVisualOperation } from '../diagram/index.js';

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
});
