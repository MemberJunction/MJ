import { describe, expect, it } from 'vitest';
import {
    ApplyWorkflowCompoundLayout,
    ApplyWorkflowEdgeGeometry,
    ApplyWorkflowNodeGeometry,
    CreateWorkflowDraft,
    HasAuthoredWorkflowVisuals,
    HasWorkflowVisualSchema,
    PruneWorkflowVisualReferences,
    ReadWorkflowNodeGeometry,
    ReconcileLegacyWorkflowGeometry,
    RemapWorkflowDiagramIdentifiers,
    SyncWorkflowVisualMirrors,
    ValidateWorkflowVisualRoots,
    type WorkflowDiagramOverlay,
    type WorkflowDraftDocument,
} from '../index.js';

function createIcfDraft(): WorkflowDraftDocument {
    const draft = CreateWorkflowDraft({ Name: 'ICF Grant Review' });
    draft.StepsByID = {
        intake: { Name: 'Intake Grant Application', StepType: 'Human', StartingStep: true },
        review: { Name: 'Claire Dubois Panel Review', StepType: 'Decision', StartingStep: false },
    };
    draft.PathsByID = {
        'to-review': { OriginStepID: 'intake', DestinationStepID: 'review', Priority: 0, Sequence: 0 },
    };
    return draft;
}

describe('Workflow visual row, geometry, prune, and identity helpers (PR1-S18)', () => {
    it('writes visual node geometry and legacy mirrors atomically and treats no-ops without revision bump', () => {
        const draft = createIcfDraft();
        const moved = ApplyWorkflowNodeGeometry(draft, 'intake', {
            Position: { X: 120.4, Y: 80.6 },
            Size: { Width: 260.2, Height: 96.8 },
            Shape: 'start-end',
            AccentToken: 'var(--mj-brand-primary)',
        });

        expect(moved.Revision).toBe(1);
        expect(moved.VisualNodesByID?.intake).toEqual({
            Position: { X: 120, Y: 81 },
            Size: { Width: 260, Height: 97 },
            Shape: 'start-end',
            AccentToken: 'var(--mj-brand-primary)',
        });
        expect(moved.StepsByID.intake.PositionX).toBe(120);
        expect(moved.StepsByID.intake.PositionY).toBe(81);
        expect(moved.StepsByID.intake.Width).toBe(260);
        expect(moved.StepsByID.intake.Height).toBe(97);

        // No-op returns exact same draft reference with zero revision increment.
        const same = ApplyWorkflowNodeGeometry(moved, 'intake', {
            Position: { X: 120, Y: 81 },
            Size: { Width: 260, Height: 97 },
        });
        expect(same).toBe(moved);
        expect(same.Revision).toBe(1);
    });

    it('reads authored overlay first, legacy columns second, and null when unpositioned', () => {
        const draft = createIcfDraft();
        expect(ReadWorkflowNodeGeometry(draft, 'intake')).toBeNull();

        draft.StepsByID.intake.PositionX = 40;
        draft.StepsByID.intake.PositionY = 60;
        expect(ReadWorkflowNodeGeometry(draft, 'intake')).toMatchObject({
            Position: { X: 40, Y: 60 },
            Source: 'legacy',
        });

        draft.VisualNodesByID = { intake: { Position: { X: 300, Y: 140 }, Size: { Width: 250, Height: 92 } } };
        expect(ReadWorkflowNodeGeometry(draft, 'intake')).toEqual({
            Position: { X: 300, Y: 140 },
            Size: { Width: 250, Height: 92 },
            Source: 'overlay',
        });
    });

    it('enforces locks, rejects non-finite or tiny sizes, and supports compound single-revision layout', () => {
        const draft = createIcfDraft();
        expect(() =>
            ApplyWorkflowNodeGeometry(draft, 'intake', { Position: { X: 100, Y: 100 } }, { LockedStepIDs: ['intake'] }),
        ).toThrow(/locked/i);
        expect(() => ApplyWorkflowNodeGeometry(draft, 'intake', { Size: { Width: 8, Height: 80 } })).toThrow(/size/i);
        expect(() => ApplyWorkflowNodeGeometry(draft, 'missing-step', { Position: { X: 10, Y: 10 } })).toThrow(/does not exist/i);

        const laidOut = ApplyWorkflowCompoundLayout(
            draft,
            draft.Revision,
            [
                { StepID: 'intake', Position: { X: 100, Y: 50 } },
                { StepID: 'review', Position: { X: 100, Y: 260 } },
            ],
            { Direction: 'TB', GridSize: 8, LockedStepIDs: ['review'] },
        );
        expect(laidOut.Revision).toBe(1);
        expect(laidOut.VisualNodesByID?.intake?.Position).toEqual({ X: 104, Y: 48 });
        expect(laidOut.VisualNodesByID?.review).toBeUndefined();
        expect(laidOut.VisualSettings?.Direction).toBe('TB');
    });

    it('writes visual edge geometry and mirrors PathPoints atomically', () => {
        const draft = createIcfDraft();
        const updated = ApplyWorkflowEdgeGeometry(draft, 'to-review', {
            Routing: 'orthogonal',
            Waypoints: [{ X: 140.2, Y: 160.8 }, { X: 220, Y: 160 }],
            LabelPlacement: 'center',
        });
        expect(updated.Revision).toBe(1);
        expect(updated.VisualEdgesByID?.['to-review']?.Waypoints).toEqual([
            { X: 140, Y: 161 },
            { X: 220, Y: 160 },
        ]);
        expect(updated.PathsByID['to-review'].PathPoints).toBe('[{"X":140,"Y":161},{"X":220,"Y":160}]');
    });

    it('reconciles legacy-only moves and resizes and rejects contradictory dual geometry edits', () => {
        const base = ApplyWorkflowNodeGeometry(createIcfDraft(), 'intake', {
            Position: { X: 100, Y: 100 },
            Size: { Width: 240, Height: 96 },
        });
        const legacyMove = structuredClone(base);
        legacyMove.StepsByID.intake.PositionX = 240;
        legacyMove.StepsByID.intake.PositionY = 180;
        const reconciledMove = ReconcileLegacyWorkflowGeometry(base, legacyMove);
        expect(reconciledMove.VisualNodesByID?.intake?.Position).toEqual({ X: 240, Y: 180 });
        expect(reconciledMove.VisualNodesByID?.intake?.Size).toEqual({ Width: 240, Height: 96 });

        const legacyResize = structuredClone(base);
        legacyResize.StepsByID.intake.Width = 320;
        legacyResize.StepsByID.intake.Height = 128;
        const reconciledResize = ReconcileLegacyWorkflowGeometry(base, legacyResize);
        expect(reconciledResize.VisualNodesByID?.intake?.Size).toEqual({ Width: 320, Height: 128 });
        expect(reconciledResize.VisualNodesByID?.intake?.Position).toEqual({ X: 100, Y: 100 });

        const dualPos = structuredClone(base);
        dualPos.StepsByID.intake.PositionX = 240;
        dualPos.VisualNodesByID!.intake!.Position = { X: 300, Y: 100 };
        expect(() => ReconcileLegacyWorkflowGeometry(base, dualPos)).toThrow(/contradictory/i);

        const dualSize = structuredClone(base);
        dualSize.StepsByID.intake.Width = 320;
        dualSize.VisualNodesByID!.intake!.Size = { Width: 360, Height: 96 };
        expect(() => ReconcileLegacyWorkflowGeometry(base, dualSize)).toThrow(/contradictory/i);
    });

    it('remaps zero-path overlays, normalizes uppercase UUID keys, preserves free text, and rejects many-to-one', () => {
        const upperStepId = '3BE5522D-3BC5-45B0-9E39-DB3B30714BA2';
        const persistedStepId = '9AA1122C-44D1-4B50-8F11-112233445566';
        const overlay: WorkflowDiagramOverlay = {
            SchemaVersion: 1,
            Direction: 'TB',
            NodesByStepID: {
                [upperStepId]: { Position: { X: 200, Y: 80 }, GroupID: 'intake-phase', Shape: 'start-end' },
            },
            EdgesByPathID: {},
            GroupsByID: {
                'intake-phase': {
                    ID: 'intake-phase',
                    Kind: 'group',
                    Label: `Phase mentioning ${upperStepId} verbatim`,
                    Position: { X: 160, Y: 40 },
                    Size: { Width: 360, Height: 220 },
                },
            },
            AnnotationsByID: {
                'claire-note': {
                    ID: 'claire-note',
                    Kind: 'sticky',
                    Text: `Claire Dubois verifies ${upperStepId}`,
                    Position: { X: 540, Y: 80 },
                    Size: { Width: 180, Height: 100 },
                    Anchor: { Kind: 'step', ElementID: upperStepId },
                },
            },
        };

        const remapped = RemapWorkflowDiagramIdentifiers(overlay, {
            StepIDMap: { [upperStepId]: persistedStepId },
        });
        expect(remapped.Changed).toBe(true);
        expect(Object.keys(remapped.Overlay.NodesByStepID)).toEqual([persistedStepId.toLowerCase()]);
        expect(remapped.Overlay.EdgesByPathID).toEqual({});
        expect(remapped.Overlay.AnnotationsByID['claire-note']?.Anchor).toEqual({
            Kind: 'step',
            ElementID: persistedStepId.toLowerCase(),
        });
        // Group & annotation IDs stay stable and free text is never rewritten.
        expect(remapped.Overlay.GroupsByID['intake-phase']?.Label).toContain(upperStepId);
        expect(remapped.Overlay.AnnotationsByID['claire-note']?.Text).toContain(upperStepId);

        // Many-to-one mapping must throw.
        expect(() =>
            RemapWorkflowDiagramIdentifiers(overlay, {
                StepIDMap: {
                    step_a: persistedStepId,
                    step_b: persistedStepId.toLowerCase(),
                },
            }),
        ).toThrow(/many-to-one/i);
    });

    it('prunes deleted step, path, and group visual references while detaching affected anchors and keeping unrelated notes', () => {
        const draft = createIcfDraft();
        draft.VisualGroupsByID = {
            triage: { ID: 'triage', Kind: 'group', Label: 'Triage', Position: { X: 40, Y: 40 }, Size: { Width: 300, Height: 200 } },
        };
        draft.VisualNodesByID = {
            intake: { Position: { X: 80, Y: 80 }, GroupID: 'triage' },
            review: { Position: { X: 80, Y: 240 }, GroupID: 'triage' },
        };
        draft.VisualEdgesByID = { 'to-review': { Routing: 'orthogonal' } };
        draft.VisualAnnotationsByID = {
            'anchored-to-intake': {
                ID: 'anchored-to-intake',
                Kind: 'callout',
                Text: 'Verify ICF dossier',
                Position: { X: 360, Y: 80 },
                Size: { Width: 180, Height: 90 },
                Anchor: { Kind: 'step', ElementID: 'intake' },
            },
            'canvas-note': {
                ID: 'canvas-note',
                Kind: 'sticky',
                Text: 'General ICF reminder',
                Position: { X: 360, Y: 240 },
                Size: { Width: 180, Height: 90 },
            },
        };

        PruneWorkflowVisualReferences(draft, {
            RemovedStepIDs: ['intake'],
            RemovedPathIDs: ['to-review'],
            RemovedGroupIDs: ['triage'],
        });

        expect(draft.VisualNodesByID.intake).toBeUndefined();
        expect(draft.VisualNodesByID.review?.GroupID).toBeUndefined();
        expect(draft.VisualEdgesByID['to-review']).toBeUndefined();
        expect(draft.VisualGroupsByID.triage).toBeUndefined();
        expect(draft.VisualAnnotationsByID['anchored-to-intake']?.Anchor).toBeUndefined();
        expect(draft.VisualAnnotationsByID['canvas-note']?.Text).toBe('General ICF reminder');
    });

    it('validates visual schema strictly, emits warnings for orphan visuals, and treats empty containers as unauthored', () => {
        const draft = createIcfDraft();
        draft.VisualNodesByID = {};
        draft.VisualEdgesByID = {};
        draft.VisualGroupsByID = {};
        draft.VisualAnnotationsByID = {};
        draft.VisualSettings = { SchemaVersion: 1 };
        expect(HasAuthoredWorkflowVisuals(draft)).toBe(false);
        expect(HasWorkflowVisualSchema(draft)).toBe(true);

        draft.VisualNodesByID = { 'ghost-step': { Position: { X: 10, Y: 20 } } };
        const nonStrict = ValidateWorkflowVisualRoots(draft, { StrictReferences: false });
        expect(nonStrict.some((i) => i.Code === 'OrphanVisualNode' && i.Severity === 'warning')).toBe(true);
        expect(HasWorkflowVisualSchema(draft)).toBe(true);

        const strict = ValidateWorkflowVisualRoots(draft, { StrictReferences: true });
        expect(strict.some((i) => i.Code === 'OrphanVisualNode' && i.Severity === 'error')).toBe(true);

        const synced = SyncWorkflowVisualMirrors(ApplyWorkflowNodeGeometry(createIcfDraft(), 'intake', { Position: { X: 64, Y: 96 } }));
        expect(synced.StepsByID.intake.PositionX).toBe(64);
    });
});
