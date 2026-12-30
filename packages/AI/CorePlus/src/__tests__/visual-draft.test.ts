import { describe, expect, it } from 'vitest';
import {
    ApplyWorkflowNodeGeometry,
    CreateWorkflowDraft,
    type WorkflowDiagramOverlay,
} from '@memberjunction/workflow-studio-core';
import { ApplyWorkflowVisualOperation } from '@memberjunction/workflow-studio-core/diagram';
import { AgentSpecToWorkflowDraft, WorkflowDraftToAgentSpec } from '../workflow-draft/workflow-draft-adapter';
import { RequirePublishableFields } from '../workflow-draft/strict-workflow-fields';
import {
    AreWorkflowDraftContentsEqual,
    ReadWorkflowDraftMap,
    SerializeWorkflowDraftForCollaboration,
    WriteWorkflowDraftMap,
    type WorkflowMapValue,
} from '../workflow-draft/workflow-collaboration';
import { CompileFlowToTaskGraph } from '../task-graph/flow-graph-compiler';
import type { AgentSpec } from '../agent-spec';

function createFakeSharedMap() {
    const store = new Map<string, WorkflowMapValue>();
    const map = {
        get size() {
            return store.size;
        },
        keys() {
            return store.keys();
        },
        get(key: string) {
            return store.get(key);
        },
        set(key: string, value: WorkflowMapValue) {
            store.set(key, value);
        },
        delete(key: string) {
            store.delete(key);
        },
        toJSON() {
            const out: Record<string, unknown> = {};
            for (const [k, v] of store.entries()) {
                out[k] = v && typeof v === 'object' && 'toJSON' in v && typeof v.toJSON === 'function' ? v.toJSON() : v;
            }
            return out;
        },
    };
    return map;
}

describe('Workflow visual overlay adapter, strict publish, Yjs map codec, and compiler equivalence (PR1-S19)', () => {
    it('lifts TypeConfiguration.diagram alongside paths without mutating null TypeConfiguration and materializes even with zero paths', () => {
        const nullConfigSpec: AgentSpec = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'ICF Single-Step Flow',
            TypeConfiguration: null,
            Steps: [{ ID: '22222222-2222-4222-8222-222222222222', Name: 'Claire Intake', StepType: 'Human', StartingStep: true }],
            Paths: [],
        };
        const opened = AgentSpecToWorkflowDraft(nullConfigSpec);
        expect(opened.Agent.TypeConfiguration).toBeNull();

        // Add visual geometry + decorative group with ZERO paths.
        let edited = ApplyWorkflowNodeGeometry(opened, '22222222-2222-4222-8222-222222222222', {
            Position: { X: 240, Y: 120 },
            Size: { Width: 260, Height: 96 },
            Shape: 'start-end',
        });
        edited = ApplyWorkflowVisualOperation(edited, {
            ExpectedRevision: edited.Revision,
            Type: 'upsert_visual_group',
            GroupID: 'intake-zone',
            Group: {
                Kind: 'group',
                Label: 'Intake Zone',
                Position: { X: 200, Y: 60 },
                Size: { Width: 340, Height: 200 },
                AccentToken: 'var(--mj-brand-primary)',
            },
        });

        RequirePublishableFields(edited);
        const materialized = WorkflowDraftToAgentSpec(edited, { StrictForPublish: true, ServerBaseline: opened });
        expect(materialized.Spec.Paths).toEqual([]);
        expect(materialized.Spec.TypeConfiguration).toBeTruthy();
        const cfg = JSON.parse(materialized.Spec.TypeConfiguration!) as { diagram?: WorkflowDiagramOverlay; paths?: unknown };
        expect(cfg.paths).toBeUndefined();
        expect(cfg.diagram?.SchemaVersion).toBe(1);
        expect(cfg.diagram?.NodesByStepID['22222222-2222-4222-8222-222222222222']?.Position).toEqual({ X: 240, Y: 120 });
        expect(cfg.diagram?.GroupsByID['intake-zone']?.AccentToken).toBe('var(--mj-brand-primary)');

        // Reopen and verify round-trip equality.
        const reopened = AgentSpecToWorkflowDraft(materialized.Spec);
        expect(reopened.VisualNodesByID?.['22222222-2222-4222-8222-222222222222']?.Position).toEqual({ X: 240, Y: 120 });
        expect(reopened.VisualGroupsByID?.['intake-zone']?.Label).toBe('Intake Zone');
    });

    it('preserves unrelated TypeConfiguration properties and enforces ServerBaseline identity security', () => {
        const stepId = '33333333-3333-4333-8333-333333333333';
        const spec: AgentSpec = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'ICF Standards Review',
            TypeConfiguration: JSON.stringify({
                failurePolicy: 'CompensateCompleted',
                traversalMode: 'sequential',
                diagram: {
                    SchemaVersion: 1,
                    Direction: 'TB',
                    NodesByStepID: { [stepId.toUpperCase()]: { Position: { X: 160, Y: 80 } } },
                    EdgesByPathID: {},
                    GroupsByID: {},
                    AnnotationsByID: {},
                },
            }),
            Steps: [{ ID: stepId, Name: 'Review Standards', StepType: 'Human', StartingStep: true }],
            Paths: [],
        };
        const draft = AgentSpecToWorkflowDraft(spec);
        expect(draft.VisualNodesByID?.[stepId]?.Position).toEqual({ X: 160, Y: 80 });
        expect(JSON.parse(draft.Agent.TypeConfiguration!)).toEqual({
            failurePolicy: 'CompensateCompleted',
            traversalMode: 'sequential',
        });

        // Forging an unrecognized persisted UUID in StepsByID must fail ServerBaseline check.
        const forged = structuredClone(draft);
        forged.StepsByID['99999999-9999-4999-8999-999999999999'] = {
            Name: 'Injected',
            StepType: 'Human',
            StartingStep: false,
        };
        expect(() => WorkflowDraftToAgentSpec(forged, { StrictForPublish: false, ServerBaseline: draft })).toThrow(/Unrecognized persisted/i);
    });

    it('uses depth 2 for visual maps in Yjs codec and preserves saved visuals on legacy partial writes omitting visual roots', () => {
        let draft = CreateWorkflowDraft({ Name: 'ICF Yjs Visual Draft' });
        draft.StepsByID = { s1: { Name: 'Intake', StepType: 'Human', StartingStep: true } };
        draft = ApplyWorkflowNodeGeometry(draft, 's1', { Position: { X: 120, Y: 80 } });
        draft = ApplyWorkflowVisualOperation(draft, {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_group',
            GroupID: 'phase-1',
            Group: { Kind: 'group', Label: 'Phase 1', Position: { X: 60, Y: 40 }, Size: { Width: 300, Height: 200 } },
        });

        const root = createFakeSharedMap();
        expect(WriteWorkflowDraftMap(root, JSON.stringify(draft), createFakeSharedMap)).toBe(true);

        // Verify depth-2 structure (VisualGroupsByID -> phase-1 -> SharedMap of fields).
        const groupsMap = root.get('VisualGroupsByID');
        expect(groupsMap && typeof groupsMap === 'object' && 'get' in groupsMap).toBe(true);
        const phaseMap = (groupsMap as ReturnType<typeof createFakeSharedMap>).get('phase-1');
        expect(phaseMap && typeof phaseMap === 'object' && 'get' in phaseMap).toBe(true);

        // Legacy client emits draft WITHOUT any of the 5 Visual* keys: existing visual roots MUST survive.
        const legacyPayload = CreateWorkflowDraft({ Name: 'ICF Yjs Visual Draft Renamed' });
        legacyPayload.StepsByID = draft.StepsByID;
        legacyPayload.Revision = draft.Revision + 1;
        expect(WriteWorkflowDraftMap(root, JSON.stringify(legacyPayload), createFakeSharedMap)).toBe(true);

        const afterLegacy = JSON.parse(ReadWorkflowDraftMap(root)!) as typeof draft;
        expect(afterLegacy.Agent.Name).toBe('ICF Yjs Visual Draft Renamed');
        expect(afterLegacy.VisualGroupsByID?.['phase-1']?.Label).toBe('Phase 1');
        expect(afterLegacy.VisualNodesByID?.s1?.Position).toEqual({ X: 120, Y: 80 });

        // Legacy client edits only StepsByID.s1 PositionX/PositionY/Width/Height while overlay already exists (F-10).
        const legacyGeometryWrite = structuredClone(afterLegacy);
        legacyGeometryWrite.StepsByID.s1.PositionX = 340;
        legacyGeometryWrite.StepsByID.s1.PositionY = 220;
        legacyGeometryWrite.StepsByID.s1.Width = 280;
        legacyGeometryWrite.StepsByID.s1.Height = 112;
        legacyGeometryWrite.Revision = afterLegacy.Revision + 1;
        expect(WriteWorkflowDraftMap(root, JSON.stringify(legacyGeometryWrite), createFakeSharedMap)).toBe(true);

        const afterLegacyGeom = JSON.parse(ReadWorkflowDraftMap(root)!) as typeof draft;
        expect(afterLegacyGeom.VisualNodesByID?.s1?.Position).toEqual({ X: 340, Y: 220 });
        expect(afterLegacyGeom.VisualNodesByID?.s1?.Size).toEqual({ Width: 280, Height: 112 });
        expect(afterLegacyGeom.StepsByID.s1.PositionX).toBe(340);
        expect(afterLegacyGeom.StepsByID.s1.Width).toBe(280);
    });

    it('reaches the collaboration room when undoing the very first visual edit while keeping preserve-on-absence for legacy clients (F-4)', () => {
        const preVisualDraft = CreateWorkflowDraft({ Name: 'ICF First Visual Undo' });
        preVisualDraft.StepsByID = { s1: { Name: 'Intake', StepType: 'Human', StartingStep: true } };
        expect(preVisualDraft.VisualAnnotationsByID).toBeUndefined();
        expect(preVisualDraft.VisualSettings).toBeUndefined();

        const root = createFakeSharedMap();
        // 1. Seed room from a draft with no visual roots.
        expect(WriteWorkflowDraftMap(root, JSON.stringify(preVisualDraft), createFakeSharedMap)).toBe(true);
        expect(AreWorkflowDraftContentsEqual(JSON.stringify(preVisualDraft), ReadWorkflowDraftMap(root)!)).toBe(true);

        // 2. First visual edit: add a sticky note and switch direction to LR.
        let edited = ApplyWorkflowVisualOperation(preVisualDraft, {
            ExpectedRevision: preVisualDraft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'first-note',
            Annotation: {
                Kind: 'sticky',
                Text: 'Temporary note from Claire',
                Position: { X: 320, Y: 80 },
                Size: { Width: 180, Height: 90 },
            },
        });
        edited = ApplyWorkflowVisualOperation(edited, {
            ExpectedRevision: edited.Revision,
            Type: 'set_visual_direction',
            Direction: 'LR',
        });
        expect(WriteWorkflowDraftMap(root, SerializeWorkflowDraftForCollaboration(edited), createFakeSharedMap)).toBe(true);
        const afterEdit = JSON.parse(ReadWorkflowDraftMap(root)!) as typeof preVisualDraft;
        expect(afterEdit.VisualAnnotationsByID?.['first-note']?.Text).toBe('Temporary note from Claire');
        expect(afterEdit.VisualSettings?.Direction).toBe('LR');

        // 3. Modern client undoes back to pre-note snapshot at higher revision via SerializeWorkflowDraftForCollaboration.
        const undoSnapshot = { ...structuredClone(preVisualDraft), Revision: edited.Revision + 1 };
        expect(WriteWorkflowDraftMap(root, SerializeWorkflowDraftForCollaboration(undoSnapshot), createFakeSharedMap)).toBe(true);

        const afterUndo = JSON.parse(ReadWorkflowDraftMap(root)!) as typeof preVisualDraft;
        expect(afterUndo.VisualAnnotationsByID).toEqual({});
        expect(afterUndo.VisualSettings?.Direction).toBeUndefined();
    });

    it('guarantees zero execution drift in CompileFlowToTaskGraph after adding decorative groups, annotations, and layout changes', () => {
        const base = CreateWorkflowDraft({ Name: 'ICF Equivalence Check' });
        base.StepsByID = {
            s1: { Name: 'Intake', StepType: 'Human', StartingStep: true, Status: 'Active' },
            s2: { Name: 'Review', StepType: 'Human', StartingStep: false, Status: 'Active' },
        };
        base.PathsByID = {
            p1: { OriginStepID: 's1', DestinationStepID: 's2', Priority: 0, Sequence: 0 },
        };

        let decorated = ApplyWorkflowNodeGeometry(base, 's1', { Position: { X: 120, Y: 60 }, Shape: 'start-end' });
        decorated = ApplyWorkflowVisualOperation(decorated, {
            ExpectedRevision: decorated.Revision,
            Type: 'upsert_visual_group',
            GroupID: 'zone-1',
            Group: { Kind: 'swimlane', Label: 'Claire Lane', Position: { X: 40, Y: 20 }, Size: { Width: 400, Height: 300 } },
        });
        decorated = ApplyWorkflowVisualOperation(decorated, {
            ExpectedRevision: decorated.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: 'note-1',
            Annotation: { Kind: 'sticky', Text: 'Decorative note', Position: { X: 460, Y: 40 }, Size: { Width: 180, Height: 90 } },
        });

        const beforeMat = WorkflowDraftToAgentSpec(base);
        const afterMat = WorkflowDraftToAgentSpec(decorated);

        const compile = (mat: ReturnType<typeof WorkflowDraftToAgentSpec>) =>
            CompileFlowToTaskGraph(
                mat.Spec.Steps!.map((s) => ({
                    ID: s.ID,
                    Name: s.Name,
                    StepType: s.StepType,
                    StartingStep: s.StartingStep,
                    Status: s.Status ?? 'Active',
                })),
                mat.Spec.Paths!.map((p) => ({
                    ID: p.ID,
                    OriginStepID: p.OriginStepID,
                    DestinationStepID: p.DestinationStepID,
                    Priority: p.Priority,
                })),
                {
                    WorkflowName: mat.Spec.Name,
                    TypeConfiguration: mat.Spec.TypeConfiguration ? JSON.parse(mat.Spec.TypeConfiguration) : undefined,
                    ResolveActionName: () => null,
                    ResolveAgentName: () => null,
                    ResolvePromptName: () => null,
                },
            );

        const beforeCompiled = compile(beforeMat);
        const afterCompiled = compile(afterMat);
        expect(beforeCompiled.Success).toBe(true);
        expect(afterCompiled.Success).toBe(true);
        expect(afterCompiled.Spec).toEqual(beforeCompiled.Spec);
    });
});
