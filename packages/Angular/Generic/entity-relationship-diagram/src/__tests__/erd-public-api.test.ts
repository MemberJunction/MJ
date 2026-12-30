import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import {
    EntityRelationshipDiagramModule,
    ERDDiagramComponent,
    MJEntityERDComponent,
    EntityDetailsComponent,
    EntityFilterPanelComponent,
    ERDCompositeComponent,
    EntityFieldToERDField,
    EntityInfoToERDNode,
    EntitiesToERDNodes,
    GetOriginalEntityFromERDNode,
    FindEntityByNodeId,
    BuildERDDataFromEntities,
    type ERDNode,
    type ERDField,
    type ERDLink,
    type ERDConfig,
    type ERDState,
    type ERDNodeClickEvent,
    type ERDNodeDoubleClickEvent,
    type ERDLinkClickEvent,
    type ERDNodeDragEvent,
    type ERDNodeContextMenuEvent,
} from '../public-api';
import { ComputeErdLayout, PointsToPath, GetNeighbors } from '../lib/layout/compute-erd-layout';
import { ComputeDagreLayout } from '../lib/layout/compute-dagre-layout';

/**
 * PR2-S01: Pins the public ERD caller contracts (§5.5) using fictional ICF schemas,
 * rich field rows (PK/FK badges, types, nullability, enum values), collapse/expand states,
 * multi-FK/self-link topology, grid and Dagre placement, and cancelable event shapes.
 */

function createIcfFixtureNodes(): ERDNode[] {
    const icfMemberId = '10000000-0000-0000-0000-000000000001';
    const icfEntryId = '10000000-0000-0000-0000-000000000002';
    const icfCommitteeId = '10000000-0000-0000-0000-000000000003';
    const icfReviewId = '10000000-0000-0000-0000-000000000004';

    return [
        {
            id: icfMemberId,
            name: 'ICF Member Profiles',
            schemaName: 'icf_membership',
            baseTable: 'MemberProfile',
            status: 'Active',
            description: 'International Cheese Federation fictional artisan member registry',
            fields: [
                { id: `${icfMemberId}:id`, name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: `${icfMemberId}:sponsor`, name: 'SponsorMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: icfMemberId, relatedNodeName: 'ICF Member Profiles', relatedFieldName: 'ID' },
                { id: `${icfMemberId}:tier`, name: 'Tier', type: 'nvarchar(50)', isPrimaryKey: false, allowsNull: false, possibleValues: [{ value: 'Artisan' }, { value: 'Guild' }] },
                { id: `${icfMemberId}:notes`, name: 'ReviewNotes', type: 'nvarchar(max)', isPrimaryKey: false, allowsNull: true },
            ],
            customData: { rows: 1420 },
        },
        {
            id: icfEntryId,
            name: 'ICF Cup Entries',
            schemaName: 'icf_competitions',
            baseTable: 'CompetitionEntry',
            status: 'Active',
            description: 'World Cheese Cup competition entries reviewed by Claire Dubois panel',
            fields: [
                { id: `${icfEntryId}:id`, name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: `${icfEntryId}:producer`, name: 'ProducerMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: icfMemberId, relatedNodeName: 'ICF Member Profiles', relatedFieldName: 'ID' },
                { id: `${icfEntryId}:steward`, name: 'StewardMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: icfMemberId, relatedNodeName: 'ICF Member Profiles', relatedFieldName: 'ID' },
                { id: `${icfEntryId}:flight`, name: 'FlightCode', type: 'nvarchar(32)', isPrimaryKey: false, allowsNull: false },
                { id: `${icfEntryId}:aging`, name: 'AgingDays', type: 'int', isPrimaryKey: false, allowsNull: true },
            ],
        },
        {
            id: icfCommitteeId,
            name: 'ICF Committees',
            schemaName: 'icf_committees',
            baseTable: 'Committee',
            status: 'Active',
            fields: [
                { id: `${icfCommitteeId}:id`, name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: `${icfCommitteeId}:parent`, name: 'ParentCommitteeID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: icfCommitteeId, relatedNodeName: 'ICF Committees', relatedFieldName: 'ID' },
                { id: `${icfCommitteeId}:name`, name: 'CommitteeName', type: 'nvarchar(120)', isPrimaryKey: false, allowsNull: false },
            ],
        },
        {
            id: icfReviewId,
            name: 'ICF Standards Reviews',
            schemaName: 'icf_committees',
            baseTable: 'StandardsReview',
            status: 'Active',
            fields: [
                { id: `${icfReviewId}:id`, name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: `${icfReviewId}:committee`, name: 'CommitteeID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: icfCommitteeId, relatedNodeName: 'ICF Committees', relatedFieldName: 'ID' },
                { id: `${icfReviewId}:entry`, name: 'EntryID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: icfEntryId, relatedNodeName: 'ICF Cup Entries', relatedFieldName: 'ID' },
                { id: `${icfReviewId}:verdict`, name: 'Disposition', type: 'nvarchar(40)', isPrimaryKey: false, allowsNull: true },
            ],
        },
    ];
}

describe('ERD Public API & Caller Contracts (PR2-S01)', () => {
    it('exports all public Angular module, components, and adapter functions', () => {
        expect(EntityRelationshipDiagramModule).toBeDefined();
        expect(ERDDiagramComponent).toBeDefined();
        expect(MJEntityERDComponent).toBeDefined();
        expect(EntityDetailsComponent).toBeDefined();
        expect(EntityFilterPanelComponent).toBeDefined();
        expect(ERDCompositeComponent).toBeDefined();
        expect(typeof EntityFieldToERDField).toBe('function');
        expect(typeof EntityInfoToERDNode).toBe('function');
        expect(typeof EntitiesToERDNodes).toBe('function');
        expect(typeof GetOriginalEntityFromERDNode).toBe('function');
        expect(typeof FindEntityByNodeId).toBe('function');
        expect(typeof BuildERDDataFromEntities).toBe('function');
    });

    it('preserves schema bands, rich PK/FK rows, collapse states, multi-FKs, and self-links in schema-grid layout', () => {
        const nodes = createIcfFixtureNodes();
        const collapsed = ComputeErdLayout(nodes, {
            SchemaOrder: ['icf_membership', 'icf_competitions', 'icf_committees'],
        });

        expect(collapsed.bands.map((b) => b.schemaName)).toEqual([
            'icf_membership',
            'icf_competitions',
            'icf_committees',
        ]);
        expect(collapsed.nodes).toHaveLength(4);

        const memberCollapsed = collapsed.nodes.find((n) => n.baseTable === 'MemberProfile')!;
        expect(memberCollapsed.visibleFields.map((f) => f.name)).toEqual(['ID', 'SponsorMemberID']);
        expect(memberCollapsed.hasMore).toBe(true);

        const entryCollapsed = collapsed.nodes.find((n) => n.baseTable === 'CompetitionEntry')!;
        expect(entryCollapsed.visibleFields.map((f) => f.name)).toEqual(['ID', 'ProducerMemberID', 'StewardMemberID']);
        expect(entryCollapsed.hasMore).toBe(true);

        // Multiple FKs from CompetitionEntry -> MemberProfile plus 2 self-references and 2 committee FKs = 6 total edges
        expect(collapsed.edges).toHaveLength(6);
        const multiFks = collapsed.edges.filter(
            (e) => e.sourceId === entryCollapsed.id && e.targetId === memberCollapsed.id,
        );
        expect(multiFks.map((e) => e.sourceField.name).sort()).toEqual(['ProducerMemberID', 'StewardMemberID']);
        expect(collapsed.edges.filter((e) => e.selfReference)).toHaveLength(2);

        // Expanding a node increases its card height and reveals all non-key columns
        const expanded = ComputeErdLayout(nodes, {
            expandedNodeIds: new Set([memberCollapsed.id]),
            SchemaOrder: ['icf_membership', 'icf_competitions', 'icf_committees'],
        });
        const memberExpanded = expanded.nodes.find((n) => n.baseTable === 'MemberProfile')!;
        expect(memberExpanded.visibleFields.map((f) => f.name)).toEqual(['ID', 'SponsorMemberID', 'Tier', 'ReviewNotes']);
        expect(memberExpanded.hasMore).toBe(false);
        expect(memberExpanded.height).toBeGreaterThan(memberCollapsed.height);
    });

    it('preserves Dagre hierarchical layout placement, card dimensions, and edge topology', () => {
        const nodes = createIcfFixtureNodes();
        const dagreLayout = ComputeDagreLayout(nodes, { RankDir: 'LR', showAllFields: true });

        expect(dagreLayout.nodes).toHaveLength(4);
        expect(dagreLayout.bands).toEqual([]);
        expect(dagreLayout.edges).toHaveLength(6);
        for (const n of dagreLayout.nodes) {
            expect(Number.isFinite(n.x)).toBe(true);
            expect(Number.isFinite(n.y)).toBe(true);
            expect(n.hasMore).toBe(false);
            expect(n.visibleFields.length).toBe(n.fields.length);
        }
        expect(dagreLayout.totalWidth).toBeGreaterThan(0);
        expect(dagreLayout.totalHeight).toBeGreaterThan(0);
    });

    it('pins neighbor discovery, SVG polyline serialization, and cancelable event/state contracts', () => {
        const nodes = createIcfFixtureNodes();
        const entryId = nodes[1]!.id;
        const neighbors = GetNeighbors(nodes, entryId);
        expect(neighbors.has(entryId)).toBe(true);
        expect(neighbors.has(nodes[0]!.id)).toBe(true);
        expect(neighbors.has(nodes[3]!.id)).toBe(true);
        expect(neighbors.has(nodes[2]!.id)).toBe(false);

        expect(PointsToPath([[10, 20], [50, 20], [50, 80]])).toBe('M10 20 L50 20 L50 80');

        const field: ERDField = nodes[1]!.fields[1]!;
        const link: ERDLink = {
            sourceNodeId: nodes[1]!.id,
            targetNodeId: nodes[0]!.id,
            sourceField: field,
            targetField: nodes[0]!.fields[0],
            isSelfReference: false,
            relationshipType: 'many-to-one',
        };
        const config: ERDConfig = {
            nodeWidth: 220,
            showFieldDetails: true,
            showAllFields: false,
            showSchemaBands: true,
            crowsFoot: true,
            showMinimap: true,
            layoutAlgorithm: 'schema-grid',
        };
        const state: ERDState = {
            selectedNodeId: entryId,
            highlightedNodeIds: [nodes[0]!.id],
            zoomLevel: 1,
            translateX: 12,
            translateY: 24,
            focusNodeId: entryId,
            focusDepth: 1,
            nodePositions: { [entryId]: { x: 100, y: 200 } },
            layoutAlgorithm: 'schema-grid',
        };
        const clickEvt: ERDNodeClickEvent = { node: nodes[0]!, mouseEvent: {} as MouseEvent, cancel: false };
        const dblClickEvt: ERDNodeDoubleClickEvent = { node: nodes[0]!, mouseEvent: {} as MouseEvent, cancel: false };
        const linkClickEvt: ERDLinkClickEvent = {
            link,
            sourceNode: nodes[1]!,
            targetNode: nodes[0]!,
            mouseEvent: {} as MouseEvent,
            cancel: false,
        };
        const dragEvt: ERDNodeDragEvent = {
            node: nodes[0]!,
            startPosition: { x: 0, y: 0 },
            currentPosition: { x: 20, y: 10 },
            cancel: false,
        };
        const ctxEvt: ERDNodeContextMenuEvent = {
            node: nodes[0]!,
            mouseEvent: {} as MouseEvent,
            cancel: false,
            position: { x: 15, y: 25 },
        };
        clickEvt.cancel = true;
        dblClickEvt.cancel = true;
        linkClickEvt.cancel = true;
        dragEvt.cancel = true;
        ctxEvt.cancel = true;

        expect(config.crowsFoot).toBe(true);
        expect(state.layoutAlgorithm).toBe('schema-grid');
        expect(clickEvt.cancel && dblClickEvt.cancel && linkClickEvt.cancel && dragEvt.cancel && ctxEvt.cancel).toBe(true);
    });
});
