import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BuildDiagramScene, ResolveDiagramExportTheme } from '@memberjunction/diagram-core';
import {
    ValidateWorkflowDiagramOverlay,
    ValidateWorkflowDraftStructure,
    type WorkflowDiagramOverlay,
} from '@memberjunction/workflow-studio-core';
import {
    MAX_WORKFLOW_EDGE_PILL_CHARS,
    ProjectWorkflowToDiagram,
} from '@memberjunction/workflow-studio-core/diagram';
import type { AgentSpec, AgentStep, AgentStepPath } from '../agent-spec';
import { CompileFlowToTaskGraph, type IFlowAgentTypeConfiguration } from '../task-graph/flow-graph-compiler';
import { CompileWorkflowSpec, WorkflowCompilerStep } from '../workflow-draft/compile-workflow';
import { AgentSpecToWorkflowDraft } from '../workflow-draft/workflow-draft-adapter';

type Row<T> = { primaryKey: { ID: string }; fields: T; deleteRecord?: { delete?: boolean } };
type PathsContainer = {
    'MJ: AI Agent Step Paths'?: Row<Omit<AgentStepPath, 'ID' | 'Condition'> & { Condition?: string | null }> [];
};
type StepRow = Row<
    Omit<AgentStep, 'ID' | 'StartingStep'> & {
        StartingStep: boolean | number;
    }
> & { relatedEntities?: PathsContainer };
type AgentRow = Row<{
    Name: string;
    TypeID?: string;
    Status?: string;
    TypeConfiguration?: IFlowAgentTypeConfiguration;
}> & {
    relatedEntities?: PathsContainer & {
        'MJ: AI Agent Steps'?: StepRow[];
        'MJ: AI Agents'?: AgentRow[];
    };
};

interface Rect {
    X: number;
    Y: number;
    Width: number;
    Height: number;
}

const AGENTS_DIR = new URL('../../../../../metadata/agents/', import.meta.url);
const DENIED_EMPLOYEES_STEP_ID = 'CB7B4615-1CCB-403F-B406-25F51130D703';
const LOOKUP_NAME = (ref: string): string => ref.split('.Name=').pop() ?? ref;
const NAMES = { ResolveActionName: LOOKUP_NAME, ResolvePromptName: LOOKUP_NAME, ResolveAgentName: LOOKUP_NAME };

const EXPECTED_SHIPPED_FLOW_NAMES = [
    'Agent Learning: Canon Cycle Workflow',
    'Agent Spec Loader',
    'Auth: Connected Account Expiry and Remediation Workflow',
    'Betty',
    'Content Pipeline',
    'Data Governance: Duplicate Review and Governed Merge Workflow',
    'Demo Flow Agent',
    'Flow Workflow Base Template',
    'Governance: Query and Action Code Approval Workflow',
    'Inbox: Message Triage Workflow',
    'Knowledge Hub: Ingestion and Canon Promotion Workflow',
    'Schema Documentation Sweep',
    'Testing: Sampled Agent Eval and Regression Triage Workflow',
    'User Onboarding Flow Agent',
    'Users: Post-Creation Onboarding Workflow',
] as const;

function collectFlowAgents(node: unknown, file: string, out: Array<{ file: string; agent: AgentRow }>): void {
    if (Array.isArray(node)) {
        for (const item of node) collectFlowAgents(item, file, out);
        return;
    }
    if (!node || typeof node !== 'object') return;
    const candidate = node as AgentRow;
    if (candidate.fields && typeof candidate.fields.TypeID === 'string' && candidate.fields.TypeID.includes('Name=Flow')) {
        out.push({ file, agent: candidate });
    }
    if (candidate.relatedEntities && typeof candidate.relatedEntities === 'object') {
        for (const child of Object.values(candidate.relatedEntities)) {
            collectFlowAgents(child, file, out);
        }
    }
}

function loadAllShippedFlowAgents(): Array<{ file: string; agent: AgentRow }> {
    const out: Array<{ file: string; agent: AgentRow }> = [];
    for (const file of readdirSync(AGENTS_DIR).sort()) {
        if (!file.endsWith('.json') || file === '.mj-sync.json' || file === '.mj-folder.json') continue;
        const raw = readFileSync(new URL(file, AGENTS_DIR), 'utf8');
        if (!raw.includes('Name=Flow')) continue;
        collectFlowAgents(JSON.parse(raw) as unknown, file, out);
    }
    return out;
}

function toAgentSpec(agent: AgentRow): AgentSpec {
    const stepRows = (agent.relatedEntities?.['MJ: AI Agent Steps'] ?? []).filter((r) => !r.deleteRecord?.delete);
    const Steps: AgentStep[] = stepRows.map(({ fields, primaryKey }) => ({
        ...fields,
        ...primaryKey,
        StartingStep: Boolean(fields.StartingStep),
    }));
    const idByName = new Map(Steps.map((s) => [s.Name, s.ID]));
    const resolveStep = (ref: string, parentId?: string): string => {
        if (ref === '@parent:ID' && parentId) return parentId;
        const match = /^@lookup:MJ: AI Agent Steps\.Name=(.+)&AgentID=@parent:(?:AgentID|ID)$/.exec(ref);
        const resolved = match?.[1] ? idByName.get(match[1]) : undefined;
        if (!resolved) throw new Error(`Unresolved step reference "${ref}" in ${agent.fields.Name}`);
        return resolved;
    };
    const collectPaths = (container: PathsContainer | undefined, parentId?: string): AgentStepPath[] =>
        (container?.['MJ: AI Agent Step Paths'] ?? [])
            .filter((r) => !r.deleteRecord?.delete)
            .map(({ fields, primaryKey }) => ({
                ...fields,
                ...primaryKey,
                Priority: fields.Priority ?? 0,
                Condition: fields.Condition ?? undefined,
                OriginStepID: resolveStep(fields.OriginStepID, parentId),
                DestinationStepID: resolveStep(fields.DestinationStepID),
            }));

    const Paths = [
        ...stepRows.flatMap((row) => collectPaths(row.relatedEntities, row.primaryKey.ID)),
        ...collectPaths(agent.relatedEntities),
    ];

    return {
        ...agent.primaryKey,
        Name: agent.fields.Name,
        Status: (agent.fields.Status as AgentSpec['Status']) ?? 'Active',
        StartingPayloadValidationMode: 'Fail',
        TypeConfiguration: agent.fields.TypeConfiguration ? JSON.stringify(agent.fields.TypeConfiguration) : undefined,
        Steps,
        Paths,
    };
}

function overlaps(a: Rect, b: Rect, margin = 8): boolean {
    return (
        a.X - margin < b.X + b.Width &&
        a.X + a.Width + margin > b.X &&
        a.Y - margin < b.Y + b.Height &&
        a.Y + a.Height + margin > b.Y
    );
}

const ALL_FLOWS = loadAllShippedFlowAgents();

describe('PR1-S47 shipped MJ Core Flow visual overlays & execution equivalence', () => {
    it('discovers and upgrades every shipped Flow agent in metadata/agents/', () => {
        const names = ALL_FLOWS.map(({ agent }) => agent.fields.Name).sort();
        expect(names).toEqual([...EXPECTED_SHIPPED_FLOW_NAMES]);
    });

    describe.each(ALL_FLOWS)('$agent.fields.Name ($file)', ({ agent }) => {
        const spec = toAgentSpec(agent);
        const overlay = agent.fields.TypeConfiguration?.diagram as WorkflowDiagramOverlay | undefined;

        it('carries a valid TB overlay with strictly lowercase keys, mirrored geometry, shaded phases, notes, and crisp edge labels', () => {
            expect(overlay).toBeDefined();
            expect(overlay!.SchemaVersion).toBe(1);
            expect(overlay!.Direction).toBe('TB');

            const stepsById = Object.fromEntries((spec.Steps ?? []).map((s) => [s.ID.toLowerCase(), s]));
            const pathsById = Object.fromEntries((spec.Paths ?? []).map((p) => [p.ID.toLowerCase(), p]));

            const strictIssues = ValidateWorkflowDiagramOverlay(overlay, stepsById, pathsById, { StrictReferences: true });
            expect(strictIssues).toEqual([]);

            // Strictly lowercase UUID keys for all nodes and edges
            for (const key of Object.keys(overlay!.NodesByStepID)) {
                expect(key).toBe(key.toLowerCase());
                expect(stepsById[key]).toBeDefined();
            }
            for (const key of Object.keys(overlay!.EdgesByPathID)) {
                expect(key).toBe(key.toLowerCase());
                expect(pathsById[key]).toBeDefined();
            }

            // Every step has an overlay entry and exact mirrored legacy geometry
            expect(Object.keys(overlay!.NodesByStepID).length).toBe((spec.Steps ?? []).length);
            for (const step of spec.Steps ?? []) {
                const visual = overlay!.NodesByStepID[step.ID.toLowerCase()];
                expect(visual?.Position).toBeDefined();
                expect(visual?.Size).toBeDefined();
                expect(step.PositionX).toBe(visual!.Position!.X);
                expect(step.PositionY).toBe(visual!.Position!.Y);
                expect(step.Width).toBe(visual!.Size!.Width);
                expect(step.Height).toBe(visual!.Size!.Height);
            }

            // Shaded phase zones and callout/sticky annotations present with zero collisions
            const groups = Object.values(overlay!.GroupsByID);
            const annotations = Object.values(overlay!.AnnotationsByID);
            expect(groups.length).toBeGreaterThanOrEqual(1);
            expect(annotations.length).toBeGreaterThanOrEqual(1);

            const nodeRects: Rect[] = Object.values(overlay!.NodesByStepID).map((n) => ({
                X: n.Position!.X,
                Y: n.Position!.Y,
                Width: n.Size!.Width,
                Height: n.Size!.Height,
            }));
            for (let i = 0; i < nodeRects.length; i++) {
                for (let j = i + 1; j < nodeRects.length; j++) {
                    expect(overlaps(nodeRects[i], nodeRects[j], 12)).toBe(false);
                }
            }
            for (const ann of annotations) {
                const annRect: Rect = { ...ann.Position, ...ann.Size };
                for (const nr of nodeRects) expect(overlaps(annRect, nr, 8)).toBe(false);
                for (const gr of groups) expect(overlaps(annRect, { ...gr.Position, ...gr.Size }, 8)).toBe(false);
            }

            // Every edge has a crisp 2-5 word pill label (<= 32 chars) and never paragraph prose
            for (const path of spec.Paths ?? []) {
                const edgeOverlay = overlay!.EdgesByPathID[path.ID.toLowerCase()];
                expect(edgeOverlay).toBeDefined();
                expect(edgeOverlay.Label).toBeDefined();
                expect(edgeOverlay.Label!.length).toBeGreaterThan(0);
                expect(edgeOverlay.Label!.length).toBeLessThanOrEqual(MAX_WORKFLOW_EDGE_PILL_CHARS);
                expect(edgeOverlay.Label!.split(/\s+/).length).toBeLessThanOrEqual(5);
            }
        });

        it('round-trips through AgentSpecToWorkflowDraft and ProjectWorkflowToDiagram with zero secret/prose leaks in safe mode', () => {
            const draft = AgentSpecToWorkflowDraft(spec);
            expect(draft.VisualSettings?.Direction).toBe('TB');

            const authoringDoc = ProjectWorkflowToDiagram(draft, { SafeLabelsOnly: false, StudioMode: 'pro' });
            expect(authoringDoc.Direction).toBe('vertical');
            expect(authoringDoc.Nodes).toHaveLength((spec.Steps ?? []).length);
            expect(authoringDoc.Groups).toHaveLength(Object.keys(overlay!.GroupsByID).length);
            expect(authoringDoc.Annotations).toHaveLength(Object.keys(overlay!.AnnotationsByID).length);

            for (const edge of authoringDoc.Edges) {
                const expectedLabel = overlay!.EdgesByPathID[edge.ID]?.Label;
                expect(edge.Label).toBe(expectedLabel);
            }

            // Build the canonical L0 scene and assert zero truncation, zero degraded routes,
            // clean node-in-group containment, and zero edge-pill overlaps with headers/nodes/pills.
            const scene = BuildDiagramScene(authoringDoc, 'flow', ResolveDiagramExportTheme({ Appearance: 'light' }));
            const headerRects: Rect[] = scene.Groups.map((g) => g.HeaderBounds);
            const pillRects: Rect[] = [];
            for (const edge of scene.Edges) {
                expect(edge.Degraded).toBe(false);
                expect(edge.LabelTruncated).toBe(false);
                if (edge.LabelBounds) {
                    for (const h of headerRects) expect(overlaps(edge.LabelBounds, h, 2)).toBe(false);
                    for (const n of authoringDoc.Nodes) expect(overlaps(edge.LabelBounds, { ...n.Position, ...n.Size }, 2)).toBe(false);
                    pillRects.push(edge.LabelBounds);
                }
            }
            for (let i = 0; i < pillRects.length; i++) {
                for (let j = i + 1; j < pillRects.length; j++) {
                    expect(overlaps(pillRects[i], pillRects[j], 2)).toBe(false);
                }
            }
            for (const node of scene.Nodes) {
                expect(node.TextTruncated).toBe(false);
            }
            for (const ann of scene.Annotations) {
                expect(ann.TextTruncated).toBe(false);
            }

            const safeDoc = ProjectWorkflowToDiagram(draft, { SafeLabelsOnly: true });
            expect(safeDoc.Annotations).toEqual([]);
            for (const edge of safeDoc.Edges) {
                if (edge.Label) {
                    expect(edge.Label).toMatch(/^Branch \d+$/);
                }
            }
        });

        it('preserves exact compiler equivalence (and preserves User Onboarding unreachable Employees baseline)', () => {
            const steps = spec.Steps ?? [];
            const paths = spec.Paths ?? [];
            if (steps.length === 0 || agent.fields.Status === 'Disabled') {
                // Disabled or 0-step template flows retain their exact status without inventing steps.
                expect(agent.fields.Status === 'Disabled' || steps.length === 0).toBe(true);
                return;
            }

            const draft = AgentSpecToWorkflowDraft(spec);
            const structuralIssues = ValidateWorkflowDraftStructure(draft);
            const isOnboarding = agent.fields.Name === 'User Onboarding Flow Agent';

            if (isOnboarding) {
                expect(structuralIssues).toEqual([
                    {
                        Key: DENIED_EMPLOYEES_STEP_ID.toLowerCase(),
                        Code: 'Unreachable',
                        Severity: 'error',
                        Message: 'Step cannot be reached from the start.',
                    },
                ]);
                expect(() => CompileWorkflowSpec(spec, NAMES)).toThrow(`Unreachable active step: ${DENIED_EMPLOYEES_STEP_ID}`);
            } else {
                expect(structuralIssues).toEqual([]);
            }

            // Compare compilation WITH overlay vs WITHOUT overlay (pure execution parity)
            const withoutDiagramConfig: IFlowAgentTypeConfiguration | undefined = agent.fields.TypeConfiguration
                ? (() => {
                      const { diagram: _removed, ...rest } = agent.fields.TypeConfiguration;
                      return Object.keys(rest).length > 0 ? rest : undefined;
                  })()
                : undefined;

            const compilerSteps = steps.map((s) => WorkflowCompilerStep(s));
            const withOverlay = CompileFlowToTaskGraph(compilerSteps, paths, {
                ...NAMES,
                WorkflowName: spec.Name,
                TypeConfiguration: agent.fields.TypeConfiguration,
            });
            const withoutOverlay = CompileFlowToTaskGraph(compilerSteps, paths, {
                ...NAMES,
                WorkflowName: spec.Name,
                TypeConfiguration: withoutDiagramConfig,
            });

            expect(withOverlay.Success).toBe(true);
            expect(withOverlay.Errors).toEqual([]);
            expect(withOverlay.Excluded).toEqual(withoutOverlay.Excluded);
            expect(withOverlay.Spec).toEqual(withoutOverlay.Spec);

            if (isOnboarding) {
                expect(withOverlay.Excluded).toEqual([{ StepID: DENIED_EMPLOYEES_STEP_ID, Reason: 'Unreachable' }]);
            } else {
                expect(withOverlay.Excluded).toEqual([]);
            }
        });
    });
});
