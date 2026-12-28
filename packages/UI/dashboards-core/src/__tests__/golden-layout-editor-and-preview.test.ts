import { describe, it, expect } from 'vitest';
import {
    BuildDashboardLayoutPreview,
    CreateDefaultDashboardConfig,
    CreateDefaultGoldenLayoutConfig,
    DashboardPropertyResolver,
    DescribePath,
    ExtractPanelsFromLayout,
    FindPanelInLayout,
    FindPanelPath,
    InsertPanel,
    LayoutEditError,
    MovePanel,
    PartInputsEditor,
    QUERY_PART_TYPE_ID,
    RemovePanelFromLayout,
    ResizePanel,
    ResolveDashboardLayoutMode,
    SimplifyLayout,
    SwapPanels,
    ValidateDashboardBindings,
    type DashboardPanel,
    type DashboardPartInterface,
    type DashboardProperty,
} from '../index.js';

function makePanel(id: string, title: string): DashboardPanel {
    return {
        id,
        title,
        partTypeId: QUERY_PART_TYPE_ID,
        config: { type: 'Query', queryId: `q-${id}` },
    };
}

describe('@memberjunction/dashboards-core: Golden Layout editor, preview, properties, and DOM-free runtime', () => {
    it('operates in pure Node with no window or document globals', () => {
        expect(typeof globalThis.document).toBe('undefined');
        const cfg = CreateDefaultDashboardConfig();
        expect(ResolveDashboardLayoutMode(cfg)).toBe('golden-layout');
        const gl = CreateDefaultGoldenLayoutConfig();
        expect(gl.resolved).toBe(true);
    });

    it('inserts, finds, moves, resizes, simplifies, and removes Golden Layout panels immutably', () => {
        const p1 = makePanel('p1', 'Revenue');
        const p2 = makePanel('p2', 'Orders');
        const p3 = makePanel('p3', 'Retention');

        const l1 = InsertPanel(null, p1, { placement: 'end' });
        const l2 = InsertPanel(l1, p2, { relativeTo: 'p1', placement: 'right' });
        const l3 = InsertPanel(l2, p3, { relativeTo: 'p2', placement: 'tab' });

        // Original layout is unchanged
        expect(ExtractPanelsFromLayout(l1).map(p => p.id)).toEqual(['p1']);
        expect(ExtractPanelsFromLayout(l3).map(p => p.id)).toEqual(['p1', 'p2', 'p3']);
        expect(FindPanelInLayout(l3, 'p2')?.title).toBe('Orders');

        const path = FindPanelPath(l3, 'p3');
        expect(path).not.toBeNull();
        expect(DescribePath(path!)).toContain('tab 1');

        const resized = ResizePanel(l3, 'p1', { widthPct: 70 });
        const simplified = SimplifyLayout(resized);
        expect(simplified?.kind).toBe('row');
        expect(simplified?.children?.[0].sizePct).toBe(70);
        expect(simplified?.children?.[1].sizePct).toBe(30);

        const moved = MovePanel(resized, 'p3', { relativeTo: 'p1', placement: 'below' });
        expect(ExtractPanelsFromLayout(moved).map(p => p.id)).toEqual(['p1', 'p3', 'p2']);

        const removed = RemovePanelFromLayout(moved, 'p3');
        expect(ExtractPanelsFromLayout(removed).map(p => p.id)).toEqual(['p1', 'p2']);

        expect(() => RemovePanelFromLayout(removed, 'missing')).toThrow(LayoutEditError);
    });

    it('builds miniature layout preview trees for both Golden Layout and Card Grid configs', () => {
        const l1 = InsertPanel(null, makePanel('a', 'Alpha'), { placement: 'end' });
        const l2 = InsertPanel(l1, makePanel('b', 'Beta'), { relativeTo: 'a', placement: 'right' });

        const glPreview = BuildDashboardLayoutPreview(JSON.stringify({ layout: l2 }));
        expect(glPreview?.Kind).toBe('row');
        if (glPreview?.Kind === 'row') {
            expect(glPreview.Children.map(c => (c.Kind === 'panel' ? c.Title : ''))).toEqual(['Alpha', 'Beta']);
        }

        const cgPreview = BuildDashboardLayoutPreview(JSON.stringify({
            layoutMode: 'card-grid',
            cardGrid: {
                columns: 12,
                globalLayout: {
                    placements: [
                        { placementId: 'top', title: 'Top Hero', colSpan: 12, rowSpan: 1, order: 1 },
                        { placementId: 'left', title: 'Left', colSpan: 6, rowSpan: 1, order: 2 },
                        { placementId: 'right', title: 'Right', colSpan: 6, rowSpan: 1, order: 3 },
                    ],
                },
            },
        }));
        expect(cgPreview?.Kind).toBe('column');
        if (cgPreview?.Kind === 'column') {
            expect(cgPreview.Children).toHaveLength(2);
            expect(cgPreview.Children[0].Kind).toBe('panel');
            expect(cgPreview.Children[1].Kind).toBe('row');
        }
    });

    it('resolves dashboard properties without self-echo loops and validates bindings & PartInputsEditor', () => {
        const props: DashboardProperty[] = [
            { Name: 'AccountID', Type: 'uuid' },
            { Name: 'Region', Type: 'string', Default: { Kind: 'literal', Value: 'West' } },
        ];
        const resolver = new DashboardPropertyResolver(props, () => ({ Now: new Date() }));
        resolver.SetEventValue('AccountID', '11111111-1111-1111-1111-111111111111', 'p1');

        // p1 does NOT see its own event value; p2 DOES see it
        expect(resolver.ValuesFor('p1')['AccountID']).toBeNull();
        expect(resolver.ValuesFor('p2')['AccountID']).toBe('11111111-1111-1111-1111-111111111111');
        expect(resolver.ValuesFor('p2')['Region']).toBe('West');

        const partInterface: DashboardPartInterface = {
            Inputs: [
                { Name: 'accountId', Type: 'uuid', IsRequired: true, HasOwnDefault: false, ServerSet: false },
                { Name: 'region', Type: 'string', IsRequired: false, HasOwnDefault: true, ServerSet: false },
            ],
            Events: [{ Name: 'RowSelected', Values: [{ Name: 'AccountID', Type: 'uuid' }] }],
        };
        const editor = new PartInputsEditor(partInterface, [
            { Input: 'accountId', Property: 'AccountID' },
            { Input: 'staleInput', Property: 'Region' },
        ]);
        expect(editor.Orphans).toHaveLength(1);
        expect(editor.Problems('Orders', props).length).toBeGreaterThan(0);

        editor.RemoveOrphan(0);
        expect(editor.Problems('Orders', props)).toEqual([]);

        const p1 = makePanel('p1', 'Accounts');
        const p2: DashboardPanel = {
            ...makePanel('p2', 'Orders'),
            config: { type: 'Query', queryId: 'q-p2', inputMappings: editor.BuildMappings() },
        };
        const bindingErrors = ValidateDashboardBindings({
            Properties: props,
            Wires: [{ Panel: 'p1', Event: 'RowSelected', Value: 'AccountID', Property: 'AccountID' }],
            Panels: [p1, p2],
            Interfaces: new Map([
                ['p1', partInterface],
                ['p2', partInterface],
            ]),
        });
        expect(bindingErrors).toEqual([]);
    });

    it('SwapPanels exchanges two panels in place while preserving container topology and split percentages', () => {
        const vendors = makePanel('vendors', 'AI Vendors');
        const models = makePanel('models', 'AI Models');
        const count = makePanel('model_count', 'AI Models Count');

        let layout = InsertPanel(CreateDefaultGoldenLayoutConfig(), vendors, { placement: 'end' });
        layout = InsertPanel(layout, models, { relativeTo: 'vendors', placement: 'right' });
        layout = InsertPanel(layout, count, { relativeTo: 'models', placement: 'below' });
        layout = ResizePanel(layout, 'vendors', { widthPct: 40 });
        layout = ResizePanel(layout, 'models', { heightPct: 65 });

        const beforeSnapshot = JSON.stringify(layout);
        const swapped = SwapPanels(layout, 'vendors', 'models');

        // Original layout is untouched
        expect(JSON.stringify(layout)).toBe(beforeSnapshot);

        // Exact topology and proportions are preserved: row [ models (40%), column (60%) [ vendors (65%), model_count (35%) ] ]
        expect(SimplifyLayout(swapped)).toEqual({
            kind: 'row',
            children: [
                {
                    kind: 'stack',
                    sizePct: 40,
                    children: [{ kind: 'panel', panelId: 'models', title: 'AI Models' }],
                },
                {
                    kind: 'column',
                    sizePct: 60,
                    children: [
                        {
                            kind: 'stack',
                            sizePct: 65,
                            children: [{ kind: 'panel', panelId: 'vendors', title: 'AI Vendors' }],
                        },
                        {
                            kind: 'stack',
                            sizePct: 35,
                            children: [{ kind: 'panel', panelId: 'model_count', title: 'AI Models Count' }],
                        },
                    ],
                },
            ],
        });
        expect(DescribePath(FindPanelPath(swapped, 'models')!)).toBe('row/0 › tab 0');
        expect(DescribePath(FindPanelPath(swapped, 'vendors')!)).toBe('row/1 › column/0 › tab 0');
        expect(DescribePath(FindPanelPath(swapped, 'model_count')!)).toBe('row/1 › column/1 › tab 0');

        // Also verifies Golden Layout component item .title itself was exchanged (not only componentState)
        const root = swapped.root as { content: Array<{ content: Array<{ title?: string; content?: Array<{ content: Array<{ title?: string }> }> }> }> };
        expect(root.content[0].content[0].title).toBe('AI Models');
        expect(root.content[1].content[0].content![0].title).toBe('AI Vendors');

        // Rejects swapping a panel with itself or with an unknown panel
        expect(() => SwapPanels(layout, 'vendors', 'vendors')).toThrow(LayoutEditError);
        expect(() => SwapPanels(layout, 'vendors', 'missing')).toThrow(LayoutEditError);
    });
});
