import { describe, expect, it } from 'vitest';
import { HierarchyLayoutEngine, type HierarchyNodeInput } from '../index.js';

/**
 * PR2-S01: Pins pure L0 HierarchyLayoutEngine baseline behavior (§5.6) across
 * multi-root forests, radial/TB/LR geometry, cycle breaking, collapse/expand,
 * focus subtrees, and path search using fictional ICF organization fixtures.
 */

const ICF_FOREST: HierarchyNodeInput[] = [
    { ID: 'icf-board', Name: 'ICF Governing Board', ParentID: null, Subtitle: 'Federation Governance' },
    { ID: 'icf-cup', Name: 'World Cheese Cup Division', ParentID: 'icf-board', Subtitle: 'Judging & Flights' },
    { ID: 'icf-standards', Name: 'Raw-Milk Standards Committee', ParentID: 'icf-board', Subtitle: 'Aging Rules' },
    { ID: 'icf-jury', Name: 'Anonymous Tasting Jury', ParentID: 'icf-cup', Subtitle: 'Scoring Panel' },
    { ID: 'icf-stewards', Name: 'Flight Stewards', ParentID: 'icf-cup', Subtitle: 'Intake & Staging' },
    { ID: 'icf-guild', Name: 'Regional Artisan Guilds', ParentID: null, Subtitle: 'Independent Root' },
    { ID: 'icf-alpine', Name: 'Alpine Affineurs Chapter', ParentID: 'icf-guild', Subtitle: 'Mountain Caves' },
];

describe('HierarchyLayoutEngine Baselines (PR2-S01)', () => {
    it('lays out multi-root forests deterministically in top-to-bottom and left-to-right orientations', () => {
        const tb1 = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, { Orientation: 'top-to-bottom' });
        const tb2 = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, { Orientation: 'top-to-bottom' });
        expect(tb1).toEqual(tb2);
        expect(tb1.Nodes).toHaveLength(ICF_FOREST.length);
        expect(tb1.Links).toHaveLength(5);
        expect(tb1.BrokenCycleEdges).toEqual([]);

        const boardTb = tb1.Nodes.find((n) => n.ID === 'icf-board')!;
        const cupTb = tb1.Nodes.find((n) => n.ID === 'icf-cup')!;
        const juryTb = tb1.Nodes.find((n) => n.ID === 'icf-jury')!;
        const guildTb = tb1.Nodes.find((n) => n.ID === 'icf-guild')!;
        expect(boardTb.Depth).toBe(0);
        expect(guildTb.Depth).toBe(0);
        expect(cupTb.Depth).toBe(1);
        expect(juryTb.Depth).toBe(2);
        expect(boardTb.Y).toBeLessThan(cupTb.Y);
        expect(cupTb.Y).toBeLessThan(juryTb.Y);
        expect(boardTb.DirectChildCount).toBe(2);
        expect(boardTb.TotalDescendantCount).toBe(4);
        expect(guildTb.TotalDescendantCount).toBe(1);

        const lr = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, { Orientation: 'left-to-right' });
        const boardLr = lr.Nodes.find((n) => n.ID === 'icf-board')!;
        const cupLr = lr.Nodes.find((n) => n.ID === 'icf-cup')!;
        const juryLr = lr.Nodes.find((n) => n.ID === 'icf-jury')!;
        expect(boardLr.X).toBeLessThan(cupLr.X);
        expect(cupLr.X).toBeLessThan(juryLr.X);
    });

    it('lays out multi-root and single-root radial rings with finite non-overlapping ring radii', () => {
        const multiRadial = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, {
            Orientation: 'radial',
            RadialStepPx: 140,
        });
        expect(multiRadial.Nodes).toHaveLength(ICF_FOREST.length);
        expect(multiRadial.Links).toHaveLength(5);
        for (const node of multiRadial.Nodes) {
            expect(Number.isFinite(node.X)).toBe(true);
            expect(Number.isFinite(node.Y)).toBe(true);
        }
        // Multi-root radial places roots on ring 1 (r = 140), never stacked at (0, 0)
        const boardMulti = multiRadial.Nodes.find((n) => n.ID === 'icf-board')!;
        expect(Math.hypot(boardMulti.X, boardMulti.Y)).toBeCloseTo(140, 1);

        // Focused single-root radial centers the focus root at (0, 0)
        const singleRadial = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, {
            Orientation: 'radial',
            FocusNodeId: 'icf-board',
            RadialStepPx: 140,
        });
        const boardSingle = singleRadial.Nodes.find((n) => n.ID === 'icf-board')!;
        const cupSingle = singleRadial.Nodes.find((n) => n.ID === 'icf-cup')!;
        expect(boardSingle.X).toBe(0);
        expect(boardSingle.Y).toBe(0);
        expect(Math.hypot(cupSingle.X, cupSingle.Y)).toBeCloseTo(140, 1);
    });

    it('applies collapse, initial expand depth, focus subtree, and search ancestor expansion before layout', () => {
        const depthLimited = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, {
            InitialExpandDepth: 1,
        });
        expect(depthLimited.Nodes.some((n) => n.ID === 'icf-cup')).toBe(true);
        expect(depthLimited.Nodes.some((n) => n.ID === 'icf-jury')).toBe(false);

        const searched = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, {
            CollapsedNodeIds: ['icf-board', 'icf-cup'],
            SearchQuery: 'Tasting Jury',
        });
        expect(searched.MatchedNodeIds).toEqual(['icf-jury']);
        expect(searched.ExpandedForSearchIds).toContain('icf-board');
        expect(searched.ExpandedForSearchIds).toContain('icf-cup');
        expect(searched.Nodes.find((n) => n.ID === 'icf-jury')?.IsMatched).toBe(true);
        expect(searched.Nodes.find((n) => n.ID === 'icf-cup')?.IsOnMatchPath).toBe(true);

        const focused = HierarchyLayoutEngine.BuildLayout(ICF_FOREST, {
            FocusNodeId: 'icf-cup',
        });
        expect(focused.Nodes.map((n) => n.ID).sort()).toEqual(['icf-cup', 'icf-jury', 'icf-stewards']);
        expect(HierarchyLayoutEngine.GetAncestorPath(ICF_FOREST, 'icf-jury')).toEqual(['icf-board', 'icf-cup']);
    });

    it('breaks ancestor and self cycles deterministically', () => {
        const cyclic: HierarchyNodeInput[] = [
            { ID: 'c1', Name: 'Cycle A', ParentID: 'c2' },
            { ID: 'c2', Name: 'Cycle B', ParentID: 'c1' },
            { ID: 'c3', Name: 'Self Loop', ParentID: 'c3' },
        ];
        const layout = HierarchyLayoutEngine.BuildLayout(cyclic);
        expect(layout.Nodes).toHaveLength(3);
        expect(layout.BrokenCycleEdges.length).toBeGreaterThanOrEqual(2);
    });
});
