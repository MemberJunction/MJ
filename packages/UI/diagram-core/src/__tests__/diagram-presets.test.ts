import { describe, expect, it } from 'vitest';
import {
    ApplyDiagramOperations,
    BuildDiagramScene,
    ComputeDiagramRevision,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    LIGHT_DIAGRAM_THEME,
    ValidateDiagramDocument,
} from '../index.js';
import {
    ComputeDeclarativeDiagramLayout,
    DeclarativeSpecToDiagramDocument,
    RenderDeclarativeDiagramSvg,
    ValidateDeclarativeDiagramSpec,
    type DeclarativeDiagramSpec,
} from '../presets/index.js';

const ICF_PRESET_FIXTURES: Record<DeclarativeDiagramSpec['kind'], Record<string, unknown>> = {
    workflow: {
        kind: 'workflow',
        title: 'ICF World Cheese Cup Entry Review',
        subtitle: 'Claire Dubois intake and committee escalation',
        lanes: [
            { id: 'member', label: 'Artisan Member' },
            { id: 'staff', label: 'ICF Jury Desk' },
            { id: 'exceptions', label: 'Exceptions', role: 'exceptions' },
        ],
        nodes: [
            { id: 'submit', lane: 'member', kind: 'start', label: 'Submit Flight', sublabel: 'entry form' },
            { id: 'check', lane: 'staff', kind: 'decision', label: 'Complete?', sublabel: 'provenance check' },
            { id: 'hold', lane: 'exceptions', kind: 'error', label: 'Return Entry', sublabel: 'missing certificate' },
            { id: 'score', lane: 'staff', kind: 'end', label: 'Jury Scoring', sublabel: 'anonymized flight' },
        ],
        edges: [
            { from: 'submit', to: 'check', label: 'intake' },
            { from: 'check', to: 'score', label: 'complete' },
            { from: 'check', to: 'hold', label: 'missing docs', role: 'error' },
        ],
        mainPath: ['submit', 'check', 'score'],
        cards: [
            { id: 'blind-rule', title: 'Blind Tasting Rule', body: 'Producer names stay masked until medal tally.', nodes: ['score'], tone: 'accent' },
        ],
    },
    lifecycle: {
        kind: 'lifecycle',
        title: 'ICF Member Certification Lifecycle',
        groups: [
            { id: 'active-grp', label: 'Active Standing' },
            { id: 'grace', label: 'Grace Window', role: 'waiting' },
            { id: 'terminal', label: 'Lapsed', role: 'terminal' },
        ],
        states: [
            { id: 'certified', lane: 'active-grp', kind: 'start', label: 'Certified', step: '01', sublabel: 'dues current' },
            { id: 'renewal-due', lane: 'grace', kind: 'waiting', label: 'Renewal Due', step: '02', sublabel: '30-day window' },
            { id: 'reinstated', lane: 'active-grp', kind: 'success', label: 'Reinstated', step: '03' },
            { id: 'expired', lane: 'terminal', kind: 'error', label: 'Expired', sublabel: 'requires review' },
        ],
        transitions: [
            { from: 'certified', to: 'renewal-due', label: 'Nov 1' },
            { from: 'renewal-due', to: 'reinstated', label: 'evidence verified' },
            { from: 'renewal-due', to: 'expired', label: 'past grace', role: 'error' },
        ],
        cards: [
            { id: 'grace-policy', title: 'Grace Period', body: 'Claire Dubois reviews late evidence within 30 days.', nodes: ['renewal-due'], tone: 'warning' },
        ],
    },
    sequence: {
        kind: 'sequence',
        title: 'ICF Sponsorship Proposal Sequence',
        participants: [
            { id: 'sponsor', label: 'Sponsor', sublabel: 'partner' },
            { id: 'desk', label: 'ICF Desk', sublabel: 'Claire Dubois' },
            { id: 'board', label: 'Board Chair', sublabel: 'approval' },
        ],
        phases: [
            { id: 'intake', label: 'Qualification', fromMessage: 0, toMessage: 1 },
            { id: 'decision', label: 'Approval', fromMessage: 2, toMessage: 3 },
        ],
        messages: [
            { from: 'sponsor', to: 'desk', label: 'submit package ICF-SPN-2026-001', role: 'emphasis' },
            { from: 'desk', to: 'sponsor', label: 'confirm tier eligibility', role: 'return' },
            { from: 'desk', to: 'board', label: 'request brand review', role: 'emphasis' },
            { from: 'board', to: 'desk', label: 'approve draft terms', role: 'return' },
        ],
        cards: [
            { id: 'tier-rule', title: 'Approved Benefits Only', body: 'Proposals cite only published tier benefits.', nodes: ['board'], tone: 'success' },
        ],
    },
    dataflow: {
        kind: 'dataflow',
        title: 'ICF Renewal Signals Data Flow',
        stages: [
            { id: 'capture', label: 'Capture' },
            { id: 'verify', label: 'Verify' },
            { id: 'store', label: 'Archive' },
        ],
        nodes: [
            { id: 'portal', lane: 'capture', kind: 'external', label: 'Member Portal', sublabel: 'attendance log' },
            { id: 'rules', lane: 'verify', kind: 'decision', label: 'Score Check', sublabel: 'threshold >= 70' },
            { id: 'ledger', lane: 'store', kind: 'database', label: 'ICF Registry', sublabel: 'verified record' },
        ],
        flows: [
            { from: 'portal', to: 'rules', label: 'aggregate engagement', data: 'member_id', role: 'emphasis' },
            { from: 'rules', to: 'ledger', label: 'record renewal score', data: 'score_tier', role: 'emphasis' },
        ],
        cards: [
            { id: 'privacy-rule', title: 'Preference Respect', body: 'Honor recorded outreach preferences on every export.', nodes: ['ledger'], tone: 'neutral' },
        ],
    },
};

describe('PR1-S17: @memberjunction/diagram-core/presets editable conversions', () => {
    it.each(['workflow', 'lifecycle', 'sequence', 'dataflow'] as const)(
        'converts %s preset into a valid editable DiagramDocument reusing exact layout coordinates',
        (kind) => {
            const validation = ValidateDeclarativeDiagramSpec(ICF_PRESET_FIXTURES[kind]);
            expect(validation.Valid).toBe(true);
            if (!validation.Valid) throw new Error(JSON.stringify(validation.Diagnostics));

            const spec = validation.Spec;
            const layout = ComputeDeclarativeDiagramLayout(spec);
            const svg = RenderDeclarativeDiagramSvg(spec, 'icf');
            expect(svg).toContain(`data-mj-kind="${kind}"`);

            const doc = DeclarativeSpecToDiagramDocument(spec);
            expect(doc.Preset).toBe(kind);
            expect(ValidateDiagramDocument(doc)).toEqual([]);

            // Exact layout geometry reuse on nodes & groups
            expect(doc.Nodes).toHaveLength(spec.nodes.length);
            for (let i = 0; i < spec.nodes.length; i++) {
                const raw = spec.nodes[i]!;
                const positioned = layout.Nodes[raw.id]!;
                const mappedNode = doc.Nodes[i]!;
                expect(mappedNode.Position.X).toBe(Math.round(positioned.X - positioned.Width / 2));
                expect(mappedNode.Position.Y).toBe(Math.round(positioned.Y - positioned.Height / 2));
            }
            expect(doc.Groups).toHaveLength(layout.Lanes.length);
            expect(doc.Edges).toHaveLength(spec.edges.length);
            expect(doc.Annotations).toHaveLength(spec.cards?.length ?? 0);

            // Kind-specific structural assertions
            if (kind === 'workflow') {
                expect(doc.Nodes.some((n) => n.Kind === 'start-end')).toBe(true);
                expect(doc.Nodes.some((n) => n.Kind === 'decision')).toBe(true);
                expect(doc.Edges.some((e) => e.LineStyle === 'dashed')).toBe(true);
            } else if (kind === 'lifecycle') {
                expect(doc.SemanticModel?.Kind).toBe('state');
                expect(doc.Nodes[0]!.Badges?.some((b) => b.Label === 'Step' && b.Value === '01')).toBe(true);
            } else if (kind === 'sequence') {
                expect(doc.SemanticModel?.Kind).toBe('sequence');
                expect(doc.Nodes.every((n) => n.Kind === 'lifeline')).toBe(true);
                expect(doc.Groups.map((g) => g.Label)).toEqual(['Qualification', 'Approval']);
            } else if (kind === 'dataflow') {
                expect(doc.Groups.every((g) => g.Orientation === 'vertical')).toBe(true);
                expect(doc.Nodes.some((n) => n.Kind === 'database')).toBe(true);
                expect(doc.Nodes.some((n) => n.Kind === 'data')).toBe(true);
                expect(doc.Edges[0]!.LabelDetail).toBe('member_id');
            }

            // Round-trips cleanly through JSON, BuildDiagramScene, and shared interactive operations
            const roundTripped = ImportDiagramFromJson(ExportDiagramToJson(doc));
            const scene = BuildDiagramScene(roundTripped, roundTripped.Pages![0]!.ID, LIGHT_DIAGRAM_THEME);
            expect(scene.Nodes).toHaveLength(spec.nodes.length);

            const rev = ComputeDiagramRevision(roundTripped);
            const edited = ApplyDiagramOperations(
                roundTripped,
                [{ Type: 'update_node', NodeID: roundTripped.Nodes[0]!.ID, Changes: { Label: 'Edited via Studio' } }],
                { ExpectedRevision: rev },
            );
            expect(edited.Success).toBe(true);
            if (edited.Success) {
                expect(edited.Document.Nodes[0]!.Label).toBe('Edited via Studio');
            }
        },
    );
});
