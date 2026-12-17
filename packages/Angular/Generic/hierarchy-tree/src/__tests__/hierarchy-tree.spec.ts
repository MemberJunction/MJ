import '@angular/compiler';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { ElementRef, SimpleChange } from '@angular/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { select } from 'd3';
import { HierarchyTreeComponent } from '../lib/components/hierarchy-tree.component';
import { CancelableHierarchyNodeEvent, CancelableReparentEvent } from '../lib/events/hierarchy-tree.events';
import { HierarchyNodeData } from '../lib/models/hierarchy-tree.types';
import { CompositeKey } from '@memberjunction/core';

describe('HierarchyTreeComponent Unit Tests', () => {
    const mockItems = [
        { ID: 'org-1', Name: 'Acme Holding Corp', ParentID: null, Type: 'Holding' },
        { ID: 'org-2', Name: 'Acme Americas', ParentID: 'org-1', Type: 'Subsidiary' },
        { ID: 'org-3', Name: 'Acme Europe', ParentID: 'org-1', Type: 'Subsidiary' },
        { ID: 'org-4', Name: 'Acme USA', ParentID: 'org-2', Type: 'Division' },
        { ID: 'org-5', Name: 'Acme Canada', ParentID: 'org-2', Type: 'Division' },
        { ID: 'org-6', Name: 'Acme UK', ParentID: 'org-3', Type: 'Division' },
        { ID: 'org-7', Name: 'Independent Partner', ParentID: null, Type: 'Partner' }
    ];

    it('should build hierarchical tree structure correctly from flat data', () => {
        const comp = new HierarchyTreeComponent();
        comp.Config = {
            EntityName: 'TestEntity',
            ParentField: 'ParentID',
            NameField: 'Name',
            SubtitleField: 'Type'
        };

        comp.buildTreeFromData(mockItems);

        expect(comp.AllNodes.length).toBe(7);
        expect(comp.RootNodes.length).toBe(2); // org-1 and org-7

        const root1 = comp.RootNodes.find(r => r.ID === 'org-1');
        expect(root1).toBeDefined();
        expect(root1!.Name).toBe('Acme Holding Corp');
        expect(root1!.Depth).toBe(0);
        expect(root1!.DirectChildCount).toBe(2); // org-2, org-3
        expect(root1!.TotalDescendantCount).toBe(5); // org-2, org-3, org-4, org-5, org-6

        const org2 = root1!.Children.find(c => c.ID === 'org-2');
        expect(org2).toBeDefined();
        expect(org2!.Depth).toBe(1);
        expect(org2!.DirectChildCount).toBe(2); // org-4, org-5
        expect(org2!.TotalDescendantCount).toBe(2);

        const root2 = comp.RootNodes.find(r => r.ID === 'org-7');
        expect(root2).toBeDefined();
        expect(root2!.DirectChildCount).toBe(0);
        expect(root2!.TotalDescendantCount).toBe(0);
    });

    it('should detect and safely break circular references without crashing', () => {
        const cyclicItems = [
            { ID: 'node-A', Name: 'Node A', ParentID: 'node-C' },
            { ID: 'node-B', Name: 'Node B', ParentID: 'node-A' },
            { ID: 'node-C', Name: 'Node C', ParentID: 'node-B' }
        ];

        const comp = new HierarchyTreeComponent();
        comp.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };

        // Should not enter infinite loop or stack overflow
        expect(() => comp.buildTreeFromData(cyclicItems)).not.toThrow();
        expect(comp.AllNodes.length).toBe(3);
    });

    it('should search nodes and auto-expand all ancestor paths', () => {
        const comp = new HierarchyTreeComponent();
        comp.Config = {
            EntityName: 'TestEntity',
            ParentField: 'ParentID',
            NameField: 'Name',
            InitialExpandDepth: 1
        };

        comp.buildTreeFromData(mockItems);

        // Initially collapsed past depth 1
        const org2 = comp.AllNodes.find(n => n.ID === 'org-2')!;
        expect(org2.IsExpanded).toBe(false);

        // Search for 'Canada' (org-5 under org-2)
        comp.SearchQuery = 'Canada';
        comp.onSearchInput();

        expect(comp.MatchingNodeCount).toBe(1);
        const org5 = comp.AllNodes.find(n => n.ID === 'org-5')!;
        expect(org5.IsHighlighted).toBe(true);

        // Ancestor org-2 must now be auto-expanded
        expect(org2.IsExpanded).toBe(true);
    });

    it('should support subtree focus and reset', () => {
        const comp = new HierarchyTreeComponent();
        comp.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };
        comp.buildTreeFromData(mockItems);

        comp.setFocusRoot('org-2');
        expect(comp.FocusedNode).toBeDefined();
        expect(comp.FocusedNode!.ID).toBe('org-2');
        expect(comp.FocusedNode!.IsFocusRoot).toBe(true);

        comp.resetFocus();
        expect(comp.FocusedNode).toBeNull();
    });

    it('should respect CancelableHierarchyNodeEvent when expanding or collapsing', () => {
        const comp = new HierarchyTreeComponent();
        comp.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };
        comp.buildTreeFromData(mockItems);

        const root1 = comp.RootNodes.find(r => r.ID === 'org-1')!;
        expect(root1.IsExpanded).toBe(true);

        // Subscribe to BeforeNodeCollapse and cancel it
        comp.BeforeNodeCollapse.subscribe((evt: CancelableHierarchyNodeEvent) => {
            if (evt.Node.ID === 'org-1') {
                evt.Cancel('Collapse not allowed for root');
            }
        });

        comp.toggleNodeExpansion(root1);
        // Should remain expanded because event was canceled
        expect(root1.IsExpanded).toBe(true);
    });

    it('should respect CancelableReparentEvent cancellation', () => {
        const node: HierarchyNodeData = {
            ID: 'child-1',
            PrimaryKey: new CompositeKey(),
            Name: 'Child 1',
            DirectChildCount: 0,
            TotalDescendantCount: 0,
            Depth: 1,
            IsExpanded: true,
            IsSelected: false,
            IsHighlighted: false,
            IsFocusRoot: false,
            Children: []
        };

        const event = new CancelableReparentEvent(node, 'parent-1', 'parent-2');
        expect(event.IsCanceled).toBe(false);

        event.Cancel('Permission denied');
        expect(event.IsCanceled).toBe(true);
        expect(event.CancelReason).toBe('Permission denied');
    });

    describe('parent cycles', () => {
        const twoRowCycle = [
            { ID: 'node-A', Name: 'Node A', ParentID: 'node-B' },
            { ID: 'node-B', Name: 'Node B', ParentID: 'node-A' },
            { ID: 'node-C', Name: 'Node C', ParentID: null }
        ];

        it('builds a two-row cycle with an active record set: both rows become roots, and the active root is focused', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const comp = new HierarchyTreeComponent();
            comp.Config = { EntityName: 'TestEntity', ParentField: 'ParentID', AutoRootFocus: true };
            comp.ActiveRecordID = 'node-A';

            comp.buildTreeFromData(twoRowCycle);

            expect(comp.RootNodes.map(r => r.ID).sort()).toEqual(['node-A', 'node-B', 'node-C']);
            expect(comp.SelectedNode?.ID).toBe('node-A');
            expect(comp.FocusedNode?.ID).toBe('node-A');
            warn.mockRestore();
        });

        it('returns from expandAncestors on a cyclic chain and warns once per build', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const comp = new HierarchyTreeComponent();
            comp.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };
            comp.buildTreeFromData(twoRowCycle);
            warn.mockClear();

            const nodeA = comp.AllNodes.find(n => n.ID === 'node-A')!;
            const expand = (comp as unknown as { expandAncestors(n: HierarchyNodeData): void }).expandAncestors.bind(comp);
            expand(nodeA);
            expand(nodeA);

            expect(comp.AllNodes.find(n => n.ID === 'node-B')!.IsExpanded).toBe(true);
            const cycleWarnings = warn.mock.calls.filter(c => String(c[0]).includes('Circular parent chain'));
            expect(cycleWarnings.length).toBeLessThanOrEqual(1);
            warn.mockRestore();
        });

        it('attaches a row whose parent chain leads into a cycle it is not part of', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const comp = new HierarchyTreeComponent();
            comp.Config = { EntityName: 'TestEntity', ParentField: 'ParentID' };

            // node-D -> node-A -> node-B -> node-A: the walk from node-D's parent must stop.
            comp.buildTreeFromData([...twoRowCycle, { ID: 'node-D', Name: 'Node D', ParentID: 'node-A' }]);

            const nodeA = comp.AllNodes.find(n => n.ID === 'node-A')!;
            expect(nodeA.Children.map(c => c.ID)).toContain('node-D');
            warn.mockRestore();
        });
    });
});

describe('HierarchyTreeComponent lifecycle', () => {
    let tree: HierarchyTreeComponent;
    const detectChanges = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers();
        detectChanges.mockClear();
        tree = new HierarchyTreeComponent({
            detectChanges,
            markForCheck: vi.fn(),
            detach: vi.fn(),
            reattach: vi.fn(),
            checkNoChanges: vi.fn()
        });
        tree.Config = { EntityName: 'TestEntity', ParentField: 'ParentID', NameField: 'Name' };
        tree.Provider = CreateFakeProvider({ runViewResults: [{ ID: 'root', Name: 'Root', ParentID: null }] });
    });

    afterEach(() => {
        tree.ngOnDestroy();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('renders and fits loaded data once, then refits after the toolbar zoom settles', async () => {
        const render = vi.spyOn(tree, 'RenderTree');
        const fit = vi.spyOn(tree, 'FitToScreen');
        await tree.loadData();
        expect(tree.AllNodes).toHaveLength(1);
        expect(render).not.toHaveBeenCalled();
        vi.runOnlyPendingTimers();
        expect(render).toHaveBeenCalledOnce();
        expect(fit).toHaveBeenCalledExactlyOnceWith(false);

        tree.OnFitToViewClick();
        expect(fit).toHaveBeenCalledTimes(2);
        vi.runOnlyPendingTimers();
        expect(fit).toHaveBeenCalledTimes(3);
        expect(fit).toHaveBeenLastCalledWith(false, true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('redraws cached rows when only Data changes after an empty render', async () => {
        tree.Data = [];
        await tree.loadData();
        vi.runOnlyPendingTimers();
        const render = vi.spyOn(tree, 'RenderTree');
        const previous = tree.Data;
        tree.Data = [
            { ID: 'root', Name: 'Director', ParentID: null },
            { ID: 'child', Name: 'Manager', ParentID: 'root' }
        ];

        tree.ngOnChanges({ Data: new SimpleChange(previous, tree.Data, false) });
        vi.runOnlyPendingTimers();

        expect(tree.RootNodes[0].Children[0].Name).toBe('Manager');
        expect(render).toHaveBeenCalledOnce();
    });

    it('keeps newly bound Data when an earlier provider request resolves', async () => {
        const pending = tree.loadData();
        expect(tree.Loading).toBe(true);

        tree.Data = [{ ID: 'current', Name: 'Current director', ParentID: null }];
        tree.ngOnChanges({ Data: new SimpleChange(undefined, tree.Data, false) });
        expect(tree.Loading).toBe(false);

        await pending;
        vi.runOnlyPendingTimers();
        expect(tree.AllNodes.map(node => node.Name)).toEqual(['Current director']);
    });

    it('clears selection and focus when the refreshed data omits the active record', async () => {
        tree.ActiveRecordID = 'former';
        tree.Data = [
            { ID: 'former', Name: 'Former director', ParentID: null },
            { ID: 'remaining', Name: 'Director', ParentID: null }
        ];
        await tree.loadData();
        vi.runOnlyPendingTimers();
        expect(tree.SelectedNode?.ID).toBe('former');
        expect(tree.FocusedNode?.ID).toBe('former');

        const previous = tree.Data;
        tree.Data = previous.slice(1);
        tree.ngOnChanges({ Data: new SimpleChange(previous, tree.Data, false) });
        vi.runOnlyPendingTimers();

        expect(tree.SelectedNode).toBeNull();
        expect(tree.FocusedNode).toBeNull();
        expect(tree.RootNodes.map(node => node.Name)).toEqual(['Director']);
    });

    it('cancels a pending initial render and toolbar refit when switching away', async () => {
        const render = vi.spyOn(tree, 'RenderTree');
        const fit = vi.spyOn(tree, 'FitToScreen');
        await tree.loadData();
        tree.OnFitToViewClick();
        expect(fit).toHaveBeenCalledExactlyOnceWith(false, true);
        expect(vi.getTimerCount()).toBe(2);

        tree.ngOnDestroy();
        expect(vi.getTimerCount()).toBe(0);
        vi.runOnlyPendingTimers();
        expect(render).not.toHaveBeenCalled();
        expect(fit).toHaveBeenCalledOnce();
    });

    it('does not poll for an SVG while the view is unavailable', () => {
        tree.RenderTree();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores a provider response arriving after the view was destroyed', async () => {
        const pending = tree.loadData();
        expect(tree.Loading).toBe(true);
        tree.ngOnDestroy();
        detectChanges.mockClear();
        await pending;

        expect(tree.AllNodes).toHaveLength(0);
        expect(detectChanges).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('interrupts a queued D3 transition and detaches zoom and resize listeners', () => {
        const disconnect = vi.fn();
        vi.stubGlobal('ResizeObserver', class {
            observe = vi.fn();
            disconnect = disconnect;
        });
        // The Node test needs only the event target and canvas lookup used by D3 zoom.
        const svg = new EventTarget() as SVGSVGElement;
        svg.querySelector = () => null;
        tree.SvgRef = new ElementRef(svg);
        const container = new EventTarget() as HTMLDivElement;
        container.getBoundingClientRect = vi.fn();
        tree.SvgContainerRef = new ElementRef(container);
        tree.ngAfterViewInit();
        const selection = select(svg);
        expect(selection.on('wheel.zoom')).toBeDefined();
        const cancel = vi.fn();
        selection.transition().on('cancel', cancel);

        tree.ngOnDestroy();
        expect(cancel).toHaveBeenCalledOnce();
        expect(selection.on('wheel.zoom')).toBeUndefined();
        expect(disconnect).toHaveBeenCalledOnce();
    });
});
