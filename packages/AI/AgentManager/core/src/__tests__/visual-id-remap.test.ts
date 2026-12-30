import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentStepEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';
import {
    AgentSpecToWorkflowDraft,
    WorkflowDraftToAgentSpec,
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation,
    ApplyWorkflowNodeGeometry,
    CreateWorkflowDraft,
    RemapWorkflowDiagramIdentifiers,
    type WorkflowDiagramOverlay,
} from '@memberjunction/workflow-studio-core';
import { ApplyWorkflowVisualOperation } from '@memberjunction/workflow-studio-core/diagram';
import { AgentSpecSync } from '../agent-spec-sync';

const MOCK_USER = { ID: '3feea63a-a62c-41c8-95de-5279f90876ba', Name: 'Claire Dubois' } as UserInfo;

interface FakeEntityHarness {
    provider: IMetadataProvider;
    savedAgent: Partial<MJAIAgentEntity>;
    savedSteps: Array<Partial<MJAIAgentStepEntity>>;
    savedPaths: Array<Partial<MJAIAgentStepPathEntity>>;
}

function createFakeSyncHarness(options?: {
    agentId?: string;
    existingSteps?: Record<string, Partial<MJAIAgentStepEntity>>;
    newStepUuids?: string[];
    newPathUuids?: string[];
}): FakeEntityHarness {
    const agentId = options?.agentId ?? '11111111-1111-4111-8111-111111111111';
    const nextStepIds = [...(options?.newStepUuids ?? ['aaaa1111-1111-4111-8111-111111111111', 'bbbb2222-2222-4222-8222-222222222222'])];
    const nextPathIds = [...(options?.newPathUuids ?? ['cccc3333-3333-4333-8333-333333333333', 'dddd4444-4444-4444-8444-444444444444'])];
    const existingSteps = new Map<string, Partial<MJAIAgentStepEntity>>();
    for (const [k, v] of Object.entries(options?.existingSteps ?? {})) {
        existingSteps.set(k.toLowerCase(), v);
    }

    const savedAgent: Partial<MJAIAgentEntity> = {
        ID: agentId,
        Name: '',
        TypeConfiguration: null,
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
        NewRecord: vi.fn(),
    };
    const savedSteps: Array<Partial<MJAIAgentStepEntity>> = [];
    const savedPaths: Array<Partial<MJAIAgentStepPathEntity>> = [];

    const provider = {
        GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: AI Agents') {
                return savedAgent;
            }
            if (entityName === 'MJ: AI Agent Steps') {
                const record: Partial<MJAIAgentStepEntity> = {
                    ID: '',
                    AgentID: agentId,
                    Load: vi.fn().mockImplementation(async (id: string) => {
                        const existing = existingSteps.get(id.toLowerCase());
                        if (!existing) return false;
                        Object.assign(record, existing);
                        return true;
                    }),
                    NewRecord: vi.fn().mockImplementation(() => {
                        record.ID = nextStepIds.shift() ?? 'eeee5555-5555-4555-8555-555555555555';
                    }),
                    Save: vi.fn().mockImplementation(async () => {
                        if (!record.ID) record.ID = nextStepIds.shift() ?? 'eeee5555-5555-4555-8555-555555555555';
                        savedSteps.push({ ...record });
                        return true;
                    }),
                    Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                };
                return record;
            }
            if (entityName === 'MJ: AI Agent Step Paths') {
                const record: Partial<MJAIAgentStepPathEntity> = {
                    ID: '',
                    Load: vi.fn().mockResolvedValue(false),
                    NewRecord: vi.fn().mockImplementation(() => {
                        record.ID = nextPathIds.shift() ?? 'ffff6666-6666-4666-8666-666666666666';
                    }),
                    Save: vi.fn().mockImplementation(async () => {
                        if (!record.ID) record.ID = nextPathIds.shift() ?? 'ffff6666-6666-4666-8666-666666666666';
                        savedPaths.push({ ...record });
                        return true;
                    }),
                    Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                };
                return record;
            }
            throw new Error(`Unexpected entity lookup in visual-id-remap test: ${entityName}`);
        }),
    } as unknown as IMetadataProvider;

    return { provider, savedAgent, savedSteps, savedPaths };
}

describe('AgentSpecSync visual identifier remap contract (PR1-S19, F-1)', () => {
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

    it('drives AgentSpecSync end-to-end with a new step, zero paths, and visual overlay without many-to-one collision (F-1)', async () => {
        const assignedStepUuid = 'A1B2C3D4-1111-4222-8333-444455556666';
        let draft = CreateWorkflowDraft({ Name: 'ICF Single-Step Visual Flow' });
        draft = ApplyWorkflowDraftOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'add_step',
            StepID: 'step_new',
            Step: { Name: 'Intake Motion', StepType: 'Human', StartingStep: true },
        });
        draft = ApplyWorkflowNodeGeometry(draft, 'step_new', {
            Position: { X: 220, Y: 90 },
            Size: { Width: 240, Height: 96 },
            Shape: 'start-end',
        });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'note-step',
            Annotation: {
                Kind: 'sticky',
                Text: 'Claire reviews new step',
                Position: { X: 520, Y: 90 },
                Size: { Width: 180, Height: 90 },
                Anchor: { Kind: 'step', ElementID: 'step_new' },
            },
        });

        const materialized = WorkflowDraftToAgentSpec(draft);
        const harness = createFakeSyncHarness({ newStepUuids: [assignedStepUuid] });
        const sync = new AgentSpecSync(materialized.Spec, MOCK_USER, harness.provider);
        await sync.SaveToDatabaseOrThrow(false);

        const cfg = JSON.parse(harness.savedAgent.TypeConfiguration ?? '{}') as { diagram?: WorkflowDiagramOverlay };
        expect(cfg.diagram).toBeDefined();
        expect(cfg.diagram?.NodesByStepID[assignedStepUuid.toLowerCase()]?.Position).toEqual({ X: 220, Y: 90 });
        expect(cfg.diagram?.NodesByStepID.step_new).toBeUndefined();
        expect(cfg.diagram?.AnnotationsByID['note-step']?.Anchor).toEqual({
            Kind: 'step',
            ElementID: assignedStepUuid.toLowerCase(),
        });

        // Reopen persisted spec into a WorkflowDraftDocument and verify visuals survived intact.
        const reopened = AgentSpecToWorkflowDraft(sync.Spec);
        expect(reopened.VisualNodesByID?.[assignedStepUuid.toLowerCase()]?.Position).toEqual({ X: 220, Y: 90 });
        expect(reopened.VisualAnnotationsByID?.['note-step']?.Anchor).toEqual({
            Kind: 'step',
            ElementID: assignedStepUuid.toLowerCase(),
        });
    });

    it('drives AgentSpecSync end-to-end with mixed existing uppercase UUID step, new step, new path, and step/path anchors (F-1)', async () => {
        const existingStepUpper = 'B2C3D4E5-1234-4567-8901-ABCDEFABCDEF';
        const existingStepLower = existingStepUpper.toLowerCase();
        const newStepUuid = 'C3D4E5F6-2345-4678-9012-BCDEF0123456';
        const newPathUuid = 'D4E5F6A7-3456-4789-9123-CDEF01234567';

        let draft = AgentSpecToWorkflowDraft({
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'ICF Mixed Update Flow',
            TypeConfiguration: JSON.stringify({
                diagram: {
                    SchemaVersion: 1,
                    Direction: 'TB',
                    NodesByStepID: { [existingStepUpper]: { Position: { X: 120, Y: 60 }, Size: { Width: 240, Height: 96 } } },
                    EdgesByPathID: {},
                    GroupsByID: {},
                    AnnotationsByID: {},
                },
            }),
            Steps: [{ ID: existingStepUpper, Name: 'Existing Intake', StepType: 'Human', StartingStep: true }],
            Paths: [],
        });
        draft = ApplyWorkflowDraftOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'add_step',
            StepID: 'step_panel',
            Step: { Name: 'Claire Panel', StepType: 'Human', StartingStep: false },
        });
        draft = ApplyWorkflowNodeGeometry(draft, 'step_panel', { Position: { X: 120, Y: 260 }, Size: { Width: 240, Height: 96 } });
        draft = ApplyWorkflowDraftOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'connect_steps',
            PathID: 'path_new',
            Path: { OriginStepID: existingStepLower, DestinationStepID: 'step_panel', Priority: 0 },
        });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'set_visual_edge',
            PathID: 'path_new',
            Geometry: { Routing: 'curved', Waypoints: [{ X: 240, Y: 200 }], LabelPlacement: 'start' },
        });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'path-callout',
            Annotation: {
                Kind: 'callout',
                Text: 'Check dossier before panel',
                Position: { X: 400, Y: 180 },
                Size: { Width: 200, Height: 88 },
                Anchor: { Kind: 'path', ElementID: 'path_new' },
            },
        });

        const materialized = WorkflowDraftToAgentSpec(draft);
        const harness = createFakeSyncHarness({
            agentId: '11111111-1111-4111-8111-111111111111',
            existingSteps: {
                [existingStepUpper]: {
                    ID: existingStepUpper,
                    AgentID: '11111111-1111-4111-8111-111111111111',
                    Name: 'Existing Intake',
                },
            },
            newStepUuids: [newStepUuid],
            newPathUuids: [newPathUuid],
        });
        const sync = new AgentSpecSync(materialized.Spec, MOCK_USER, harness.provider);
        await sync.SaveToDatabaseOrThrow(false);

        const cfg = JSON.parse(harness.savedAgent.TypeConfiguration ?? '{}') as { diagram?: WorkflowDiagramOverlay };
        expect(cfg.diagram?.NodesByStepID[existingStepUpper.toLowerCase()]?.Position).toEqual({ X: 120, Y: 60 });
        expect(cfg.diagram?.NodesByStepID[newStepUuid.toLowerCase()]?.Position).toEqual({ X: 120, Y: 260 });
        expect(cfg.diagram?.EdgesByPathID[newPathUuid.toLowerCase()]?.Routing).toBe('curved');
        expect(cfg.diagram?.EdgesByPathID[newPathUuid.toLowerCase()]?.LabelPlacement).toBe('start');
        expect(cfg.diagram?.AnnotationsByID['path-callout']?.Anchor).toEqual({
            Kind: 'path',
            ElementID: newPathUuid.toLowerCase(),
        });
        expect(harness.savedPaths).toHaveLength(1);
        expect(harness.savedPaths[0]?.DestinationStepID).toBe(newStepUuid);

        const reopened = AgentSpecToWorkflowDraft(sync.Spec);
        expect(reopened.VisualNodesByID?.[newStepUuid.toLowerCase()]?.Position).toEqual({ X: 120, Y: 260 });
        expect(reopened.VisualEdgesByID?.[newPathUuid.toLowerCase()]?.LabelPlacement).toBe('start');
    });
});
