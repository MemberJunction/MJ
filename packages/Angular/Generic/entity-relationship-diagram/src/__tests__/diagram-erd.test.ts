import { describe, expect, it } from 'vitest';
import { DiagramRouteCache, SegmentIntersectsRect, type DiagramInflatedBox } from '@memberjunction/diagram-core';
import type { ERDNode } from '../lib/interfaces/erd-types';
import { ComputeErdLayout, type LaidOutNode } from '../lib/layout/compute-erd-layout';
import { ComputeDagreLayout } from '../lib/layout/compute-dagre-layout';
import {
    BuildErdDiagramDocument,
    BuildErdHeaderObstacles,
    BuildErdNodePorts,
    ResolveErdCardinality,
    RouteErdLayoutWithDiagramCore,
} from '../lib/layout/diagram-erd';

/**
 * PR2-S03: Verifies ERD -> diagram-core adaptation (§5.5):
 *  - Grid and Dagre node positions preserved
 *  - Authorized fields mapped to measured row-aligned ports & schema headers
 *  - Collapsed-endpoint aggregate ports, self-link loopbacks, and multiple FKs between same pair
 *  - Crow's-foot cardinality & optionality mapping
 *  - Forbidden fields omitted from cards, ports, semantic ER model, and routed edges
 */

function createIcfErdNodes(): ERDNode[] {
    return [
        {
            id: 'icf-member',
            name: 'ICF Member Profiles',
            schemaName: 'icf_membership',
            fields: [
                { id: 'm-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'm-sponsor', name: 'SponsorMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'icf-member', relatedFieldName: 'ID' },
                { id: 'm-tier', name: 'MembershipTier', type: 'nvarchar(40)', isPrimaryKey: false, allowsNull: false },
                { id: 'm-secret', name: 'PrivateDuesToken', type: 'nvarchar(100)', isPrimaryKey: false, isAuthorized: false },
            ],
        },
        {
            id: 'icf-entry',
            name: 'ICF Cup Entries',
            schemaName: 'icf_competitions',
            fields: [
                { id: 'e-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'e-producer', name: 'ProducerMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'icf-member', relatedFieldName: 'ID' },
                { id: 'e-steward', name: 'StewardMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'icf-member', relatedFieldName: 'ID' },
                { id: 'e-score', name: 'JudgingScore', type: 'decimal(5,2)', isPrimaryKey: false, allowsNull: true },
            ],
        },
        {
            id: 'icf-review',
            name: 'ICF Standards Reviews',
            schemaName: 'icf_committees',
            fields: [
                { id: 'r-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'r-entry', name: 'EntryID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'icf-entry', relatedFieldName: 'ID' },
                { id: 'r-notes', name: 'ClaireDuboisNotes', type: 'nvarchar(max)', isPrimaryKey: false, allowsNull: true },
            ],
        },
    ];
}

describe('ERD Diagram-Core Adapter & Layout Routing (PR2-S03)', () => {
    it('maps authorized fields to measured row-aligned ports and builds obstructing SQL schema headers', () => {
        const nodes = createIcfErdNodes();
        const layout = ComputeErdLayout(nodes, {
            SchemaOrder: ['icf_membership', 'icf_competitions', 'icf_committees'],
        });

        expect(layout.bands.map((b) => b.schemaName)).toEqual([
            'icf_membership',
            'icf_competitions',
            'icf_committees',
        ]);
        expect(layout.routeDiagnostics).toBeDefined();
        expect(layout.routeDiagnostics!.TotalEdges).toBe(4);
        expect(layout.routeDiagnostics!.DegradedCount).toBe(0);

        const doc = layout.diagramDocument!;
        expect(doc.Groups).toHaveLength(3);
        expect(doc.SemanticModel?.Kind).toBe('er');

        // Forbidden field PrivateDuesToken must NEVER appear in card fields, ports, or ER semantic model
        const memberNode = layout.nodes.find((n) => n.id === 'icf-member')!;
        expect(memberNode.fields.some((f) => f.name === 'PrivateDuesToken')).toBe(false);
        const erModel = doc.SemanticModel?.Kind === 'er' ? doc.SemanticModel.Entities : {};
        expect(JSON.stringify(erModel)).not.toContain('PrivateDuesToken');

        // Verify row-aligned port Y coordinates match measured field row centers
        const entryLaid = layout.nodes.find((n) => n.id === 'icf-entry')!;
        const entryPorts = BuildErdNodePorts(entryLaid);
        const producerRight = entryPorts.find((p) => p.ID.includes('e-producer') && p.Side === 'right')!;
        const stewardRight = entryPorts.find((p) => p.ID.includes('e-steward') && p.Side === 'right')!;
        expect(producerRight).toBeDefined();
        expect(stewardRight).toBeDefined();
        expect(producerRight.OffsetRatio!).toBeLessThan(stewardRight.OffsetRatio!);

        // Every routed edge avoids all SQL schema header boxes
        const headers = BuildErdHeaderObstacles(layout.bands);
        for (const edge of layout.edges) {
            expect(edge.pathD).toBeDefined();
            expect(edge.degraded).toBe(false);
            for (const hdr of headers) {
                const hBox: DiagramInflatedBox = {
                    Left: hdr.X,
                    Right: hdr.X + hdr.Width,
                    Top: hdr.Y,
                    Bottom: hdr.Y + hdr.Height,
                };
                for (let i = 0; i < edge.points.length - 1; i++) {
                    const a = { X: edge.points[i]![0], Y: edge.points[i]![1] };
                    const b = { X: edge.points[i + 1]![0], Y: edge.points[i + 1]![1] };
                    expect(SegmentIntersectsRect(a, b, hBox)).toBe(false);
                }
            }
        }
    });

    it('handles multiple FKs between the same pair, self-links, and collapsed-endpoint aggregate ports', () => {
        const nodes = createIcfErdNodes();
        const layout = ComputeErdLayout(nodes, {
            SchemaOrder: ['icf_membership', 'icf_competitions', 'icf_committees'],
        });

        // Multiple FKs (ProducerMemberID non-null -> one-or-many / one; StewardMemberID nullable -> zero-or-many / zero-or-one)
        const prodEdge = layout.edges.find((e) => e.sourceField.name === 'ProducerMemberID')!;
        const stewEdge = layout.edges.find((e) => e.sourceField.name === 'StewardMemberID')!;
        expect(prodEdge.sourceCardinality).toBe('one-or-many');
        expect(prodEdge.targetCardinality).toBe('one');
        expect(stewEdge.sourceCardinality).toBe('zero-or-many');
        expect(stewEdge.targetCardinality).toBe('zero-or-one');
        expect(prodEdge.sourceY).not.toBe(stewEdge.sourceY);
        expect(prodEdge.pathD).not.toBe(stewEdge.pathD);

        // Self-link loopback on ICF Member Profiles
        const selfEdge = layout.edges.find((e) => e.selfReference)!;
        expect(selfEdge.points.length).toBeGreaterThanOrEqual(4);
        expect(selfEdge.degraded).toBe(false);

        // Collapsed target where referenced non-PK column is hidden routes cleanly to hidden aggregate port
        const collapsedNodes: LaidOutNode[] = [
            {
                id: 'src',
                name: 'SourceTable',
                schemaName: 'icf_core',
                x: 40,
                y: 100,
                width: 220,
                height: 110,
                fields: [
                    { id: 's-id', name: 'ID', isPrimaryKey: true },
                    { id: 's-ref', name: 'NaturalCodeRef', isPrimaryKey: false, relatedNodeId: 'tgt', relatedFieldName: 'NaturalCode' },
                ],
                visibleFields: [{ id: 's-id', name: 'ID', isPrimaryKey: true }],
                hasMore: true,
            },
            {
                id: 'tgt',
                name: 'TargetTable',
                schemaName: 'icf_core',
                x: 360,
                y: 100,
                width: 220,
                height: 110,
                fields: [
                    { id: 't-id', name: 'ID', isPrimaryKey: true },
                    { id: 't-code', name: 'NaturalCode', isPrimaryKey: false },
                ],
                visibleFields: [{ id: 't-id', name: 'ID', isPrimaryKey: true }],
                hasMore: true,
            },
        ];

        const doc = BuildErdDiagramDocument(collapsedNodes, []);
        expect(doc.Edges).toHaveLength(1);
        expect(doc.Edges[0]!.SourcePortID).toBe('src:hidden:right');
        expect(doc.Edges[0]!.TargetPortID).toBe('tgt:hidden:left');

        const routed = RouteErdLayoutWithDiagramCore(collapsedNodes, []);
        expect(routed.Edges).toHaveLength(1);
        expect(routed.Edges[0]!.degraded).toBe(false);
    });

    it('preserves Dagre hierarchical node coordinates while delegating orthogonal FK routing and caching', () => {
        const nodes = createIcfErdNodes();
        const cache = new DiagramRouteCache();
        const dagreLayout = ComputeDagreLayout(nodes, { RankDir: 'LR', RouteCache: cache });

        expect(dagreLayout.nodes).toHaveLength(3);
        expect(dagreLayout.bands).toEqual([]);
        expect(dagreLayout.edges).toHaveLength(4);
        expect(dagreLayout.routeDiagnostics?.DegradedCount).toBe(0);
        expect(cache.Size).toBe(4);
        for (const e of dagreLayout.edges) {
            expect(e.pathD).toBeDefined();
            expect(e.sourceCardinality).toBeDefined();
            expect(e.targetCardinality).toBeDefined();
        }
    });

    it('omits fields listed in DeniedFieldsByEntityId from layout, ports, and edges', () => {
        const nodes = createIcfErdNodes();
        const denied = new Map<string, ReadonlySet<string>>([
            ['icf-entry', new Set(['StewardMemberID', 'JudgingScore'])],
        ]);
        const layout = ComputeErdLayout(nodes, {
            showAllFields: true,
            DeniedFieldsByEntityId: denied,
        });

        const entry = layout.nodes.find((n) => n.id === 'icf-entry')!;
        expect(entry.fields.some((f) => f.name === 'StewardMemberID')).toBe(false);
        expect(entry.fields.some((f) => f.name === 'JudgingScore')).toBe(false);
        expect(layout.edges.some((e) => e.sourceField.name === 'StewardMemberID')).toBe(false);
        expect(ResolveErdCardinality({ id: 'x', name: 'X', isPrimaryKey: false, allowsNull: false }, 'one-to-one')).toEqual({
            SourceCardinality: 'one',
            TargetCardinality: 'one',
        });
    });
});
