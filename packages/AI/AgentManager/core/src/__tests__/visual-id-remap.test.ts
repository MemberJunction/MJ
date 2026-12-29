import { describe, expect, it } from 'vitest';
import {
    RemapWorkflowDiagramIdentifiers,
    type WorkflowDiagramOverlay,
} from '@memberjunction/workflow-studio-core';

describe('AgentSpecSync visual identifier remap contract (PR1-S19)', () => {
    it('remaps temporary step IDs and anchors on zero-path workflows without relying on config.paths or step name aliases', () => {
        const tempStepId = 'step_icf_intake';
        const persistedStepId = 'A1B2C3D4-1111-4222-8333-444455556666';
        const overlay: WorkflowDiagramOverlay = {
            SchemaVersion: 1,
            Direction: 'TB',
            NodesByStepID: {
                [tempStepId]: { Position: { X: 200, Y: 80 }, Size: { Width: 240, Height: 96 }, GroupID: 'phase-intake' },
            },
            EdgesByPathID: {},
            GroupsByID: {
                'phase-intake': {
                    ID: 'phase-intake',
                    Kind: 'group',
                    Label: 'ICF Intake',
                    Position: { X: 160, Y: 40 },
                    Size: { Width: 320, Height: 180 },
                },
            },
            AnnotationsByID: {
                'note-intake': {
                    ID: 'note-intake',
                    Kind: 'callout',
                    Text: 'Claire Dubois reviews incoming dossiers',
                    Position: { X: 520, Y: 80 },
                    Size: { Width: 180, Height: 96 },
                    Anchor: { Kind: 'step', ElementID: tempStepId },
                },
            },
        };

        const exactStepIdMap = new Map<string, string>([[tempStepId, persistedStepId]]);
        const result = RemapWorkflowDiagramIdentifiers(overlay, {
            StepIDMap: exactStepIdMap,
            PathIDMap: new Map(),
        });

        expect(result.Changed).toBe(true);
        expect(result.Overlay.NodesByStepID[persistedStepId.toLowerCase()]?.Position).toEqual({ X: 200, Y: 80 });
        expect(result.Overlay.NodesByStepID[tempStepId]).toBeUndefined();
        expect(result.Overlay.AnnotationsByID['note-intake']?.Anchor).toEqual({
            Kind: 'step',
            ElementID: persistedStepId.toLowerCase(),
        });
    });

    it('remaps both step and path identifiers when mixed uppercase UUIDs and temporary keys are saved together', () => {
        const tempPathId = 'path_icf_route';
        const persistedPathId = 'F1E2D3C4-9999-4888-8777-666655554444';
        const existingStepUpper = 'B2C3D4E5-1234-4567-8901-ABCDEFABCDEF';

        const overlay: WorkflowDiagramOverlay = {
            SchemaVersion: 1,
            Direction: 'LR',
            NodesByStepID: { [existingStepUpper]: { Position: { X: 80, Y: 120 } } },
            EdgesByPathID: { [tempPathId]: { Routing: 'orthogonal', Waypoints: [{ X: 320, Y: 160 }] } },
            GroupsByID: {},
            AnnotationsByID: {
                'path-note': {
                    ID: 'path-note',
                    Kind: 'label',
                    Text: 'Escalation route',
                    Position: { X: 340, Y: 140 },
                    Size: { Width: 140, Height: 48 },
                    Anchor: { Kind: 'path', ElementID: tempPathId },
                },
            },
        };

        const result = RemapWorkflowDiagramIdentifiers(overlay, {
            StepIDMap: new Map([[existingStepUpper, existingStepUpper]]),
            PathIDMap: new Map([[tempPathId, persistedPathId]]),
        });
        expect(result.Changed).toBe(true);
        expect(Object.keys(result.Overlay.NodesByStepID)).toEqual([existingStepUpper.toLowerCase()]);
        expect(Object.keys(result.Overlay.EdgesByPathID)).toEqual([persistedPathId.toLowerCase()]);
        expect(result.Overlay.AnnotationsByID['path-note']?.Anchor).toEqual({
            Kind: 'path',
            ElementID: persistedPathId.toLowerCase(),
        });
    });
});
