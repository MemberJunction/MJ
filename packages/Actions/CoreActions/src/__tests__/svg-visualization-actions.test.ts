import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { RunActionParams, ActionParam } from '@memberjunction/actions-base';
import { CreateSVGChartAction } from '../custom/visualization/create-svg-chart.action';
import { CreateSVGDiagramAction } from '../custom/visualization/create-svg-diagram.action';
import { CreateSVGSketchDiagramAction } from '../custom/visualization/create-svg-sketch-diagram.action';
import { CreateSVGNetworkAction } from '../custom/visualization/create-svg-network.action';
import { CreateSVGWordCloudAction } from '../custom/visualization/create-svg-word-cloud.action';
import { CreateSVGInfographicAction } from '../custom/visualization/create-svg-infographic.action';
import { SVGUtils } from '../custom/visualization/shared/svg-utils';

function makeParams(actionName: string, values: Record<string, unknown>): RunActionParams {
    const params: ActionParam[] = Object.entries(values).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    return {
        Action: { Name: actionName } as RunActionParams['Action'],
        Params: params,
        ContextUser: { ID: 'user-1', Name: 'Test', Email: 'test@example.com' } as RunActionParams['ContextUser'],
        Filters: [],
    };
}

function parseSvg(svgMarkup: string): {
    svg: SVGSVGElement;
    vb: { x: number; y: number; width: number; height: number };
} {
    const dom = new JSDOM(svgMarkup);
    const svg = dom.window.document.querySelector('svg') as SVGSVGElement;
    expect(svg).not.toBeNull();
    const parts = (svg.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
    expect(parts.length).toBe(4);
    expect(parts.every((n) => Number.isFinite(n))).toBe(true);
    return {
        svg,
        vb: { x: parts[0], y: parts[1], width: parts[2], height: parts[3] },
    };
}

function parseTranslate(transform: string | null): { x: number; y: number } {
    if (!transform) return { x: 0, y: 0 };
    const m = transform.match(/translate\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/);
    return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };
}

describe('CreateSVGDiagramAction layout fitting, colors, and contrast', () => {
    it('fits wide LR flowcharts inside viewBox without clipping nodes, gives start nodes their own color, and avoids &quot; font stacks', async () => {
        const action = new CreateSVGDiagramAction();
        const result = await action.Run(
            makeParams('Create SVG Diagram', {
                DiagramType: 'flow',
                Direction: 'LR',
                Title: 'Multi-Agent Request Flow',
                Width: 800,
                Height: 400,
                Nodes: JSON.stringify([
                    { id: 'n1', kind: 'start', label: 'User Request Submitted' },
                    { id: 'n2', kind: 'process', label: 'Sage (Ambient orchestrator & router)' },
                    { id: 'n3', kind: 'process', label: 'Dashboards Expert (Dashboard design & panel composition)' },
                    { id: 'n4', kind: 'process', label: 'Query Builder (Live SQL & saved MJ: Queries)' },
                    { id: 'n5', kind: 'end', label: 'Infographic Agent (Charts & visualizations)' },
                ]),
                Edges: JSON.stringify([
                    { from: 'n1', to: 'n2' },
                    { from: 'n2', to: 'n3' },
                    { from: 'n3', to: 'n4' },
                    { from: 'n4', to: 'n5' },
                ]),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const raw = result.Message ?? '';
        expect(raw).not.toContain('&quot;');
        expect(raw).not.toContain('NaN');

        const { svg, vb } = parseSvg(raw);
        // Every node group must fit strictly within the fitted viewBox
        for (const id of ['n1', 'n2', 'n3', 'n4', 'n5']) {
            const g = svg.querySelector(`#${id}`);
            expect(g, `node ${id} should exist`).not.toBeNull();
            const pos = parseTranslate(g!.getAttribute('transform'));
            expect(pos.x).toBeGreaterThanOrEqual(vb.x);
            expect(pos.x).toBeLessThanOrEqual(vb.x + vb.width);
            expect(pos.y).toBeGreaterThanOrEqual(vb.y);
            expect(pos.y).toBeLessThanOrEqual(vb.y + vb.height);
        }

        // Start node must NOT fall through to process orange (#F57C00) due to 0 || 2
        const startEllipse = svg.querySelector('#n1 ellipse');
        const processPath = svg.querySelector('#n2 path');
        expect(startEllipse?.getAttribute('fill')).toBe('#2E7D32');
        expect(startEllipse?.getAttribute('fill')).not.toBe(processPath?.getAttribute('fill'));

        // Start ellipse must expand wide enough for a long label ("User Request Submitted")
        expect(Number(startEllipse?.getAttribute('rx'))).toBeGreaterThan(80);

        // Dark green start node must use high-contrast light text
        const startText = svg.querySelector('#n1 text');
        expect(startText?.getAttribute('fill')?.toUpperCase()).toBe('#FFFFFF');
    });

    it('fits org charts inside viewBox without clipping edge boxes or overlapping the title', async () => {
        const action = new CreateSVGDiagramAction();
        const result = await action.Run(
            makeParams('Create SVG Diagram', {
                DiagramType: 'org',
                Title: 'Engineering Leadership',
                Width: 800,
                Height: 500,
                Nodes: JSON.stringify({
                    id: 'ceo',
                    label: 'Chief Executive Officer',
                    role: 'Executive',
                    children: [
                        { id: 'c1', label: 'VP Engineering', role: 'Platform' },
                        { id: 'c2', label: 'VP Product', role: 'Product' },
                        { id: 'c3', label: 'VP Design', role: 'Design' },
                        { id: 'c4', label: 'VP Data Science', role: 'Analytics' },
                    ],
                }),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const { svg, vb } = parseSvg(result.Message ?? '');
        const nodeGroups = Array.from(svg.querySelectorAll('g[data-org-node]'));
        expect(nodeGroups.length).toBe(5);
        for (const g of nodeGroups) {
            const pos = parseTranslate(g.getAttribute('transform'));
            const rect = g.querySelector('rect')!;
            const halfW = Number(rect.getAttribute('width')) / 2;
            const halfH = Number(rect.getAttribute('height')) / 2;
            expect(pos.x - halfW).toBeGreaterThanOrEqual(vb.x);
            expect(pos.x + halfW).toBeLessThanOrEqual(vb.x + vb.width);
            expect(pos.y - halfH).toBeGreaterThanOrEqual(vb.y + 36); // clears title headroom
            expect(pos.y + halfH).toBeLessThanOrEqual(vb.y + vb.height);
        }
    });

    it('fits wide ER diagrams inside viewBox without clipping tables', async () => {
        const action = new CreateSVGDiagramAction();
        const result = await action.Run(
            makeParams('Create SVG Diagram', {
                DiagramType: 'er',
                Title: 'Core Schema',
                Width: 600,
                Height: 400,
                Nodes: JSON.stringify([
                    { id: 't1', name: 'Users', attrs: [{ name: 'ID', pk: true, type: 'uniqueidentifier' }, { name: 'Email', type: 'nvarchar(255)' }] },
                    { id: 't2', name: 'Dashboards', attrs: [{ name: 'ID', pk: true, type: 'uniqueidentifier' }, { name: 'UserID', fk: true, type: 'uniqueidentifier' }] },
                    { id: 't3', name: 'Artifacts', attrs: [{ name: 'ID', pk: true, type: 'uniqueidentifier' }, { name: 'Name', type: 'nvarchar(255)' }] },
                    { id: 't4', name: 'Queries', attrs: [{ name: 'ID', pk: true, type: 'uniqueidentifier' }, { name: 'SQL', type: 'nvarchar(max)' }] },
                ]),
                Edges: JSON.stringify([
                    { from: 't1', to: 't2', label: '1:N' },
                    { from: 't1', to: 't3', label: '1:N' },
                    { from: 't1', to: 't4', label: '1:N' },
                ]),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const { svg, vb } = parseSvg(result.Message ?? '');
        for (const id of ['t1', 't2', 't3', 't4']) {
            const g = svg.querySelector(`#${id}`)!;
            const pos = parseTranslate(g.getAttribute('transform'));
            const rect = g.querySelector('rect')!;
            const w = Number(rect.getAttribute('width'));
            const h = Number(rect.getAttribute('height'));
            expect(pos.x).toBeGreaterThanOrEqual(vb.x);
            expect(pos.x + w).toBeLessThanOrEqual(vb.x + vb.width);
            expect(pos.y).toBeGreaterThanOrEqual(vb.y);
            expect(pos.y + h).toBeLessThanOrEqual(vb.y + vb.height);
        }
    });
});

describe('CreateSVGSketchDiagramAction layout fitting and node colors', () => {
    it('fits wide LR sketch flowcharts inside viewBox and fixes start node color', async () => {
        const action = new CreateSVGSketchDiagramAction();
        const result = await action.Run(
            makeParams('Create SVG Sketch Diagram', {
                DiagramType: 'flow',
                Direction: 'LR',
                Title: 'Sketch Flow',
                Width: 600,
                Height: 350,
                Nodes: JSON.stringify([
                    { id: 's1', kind: 'start', label: 'Start Request' },
                    { id: 's2', kind: 'process', label: 'Orchestrator Step One' },
                    { id: 's3', kind: 'process', label: 'Specialist Execution Step Two' },
                    { id: 's4', kind: 'end', label: 'Final Rendered Output' },
                ]),
                Edges: JSON.stringify([
                    { from: 's1', to: 's2' },
                    { from: 's2', to: 's3' },
                    { from: 's3', to: 's4' },
                ]),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const { svg, vb } = parseSvg(result.Message ?? '');
        const nodes = Array.from(svg.querySelectorAll('g[data-node-id]'));
        expect(nodes.length).toBe(4);
        for (const n of nodes) {
            const text = n.querySelector('text')!;
            const cx = Number(text.getAttribute('x'));
            const cy = Number(text.getAttribute('y'));
            expect(cx).toBeGreaterThanOrEqual(vb.x);
            expect(cx).toBeLessThanOrEqual(vb.x + vb.width);
            expect(cy).toBeGreaterThanOrEqual(vb.y);
            expect(cy).toBeLessThanOrEqual(vb.y + vb.height);
        }
        // Start node uses green (#2E7D32) stroke/hachure, not orange (#F57C00)
        const startMarkup = svg.querySelector('g[data-node-id="s1"]')?.innerHTML ?? '';
        expect(startMarkup).toContain('#2E7D32');
        expect(startMarkup).not.toContain('#F57C00');
    });
});

describe('CreateSVGNetworkAction layout fitting and node sizing', () => {
    it('fits force-directed network nodes and labels strictly inside viewBox even under strong repulsion', async () => {
        const action = new CreateSVGNetworkAction();
        const nodes = Array.from({ length: 12 }, (_, i) => ({
            id: `n${i}`,
            label: `Service Node ${i}`,
            group: i % 3 === 0 ? 'API' : i % 3 === 1 ? 'Worker' : 'Store',
        }));
        const edges = Array.from({ length: 8 }, (_, i) => ({
            source: `n${i}`,
            target: `n${i + 1}`,
            directed: true,
        }));
        const result = await action.Run(
            makeParams('Create SVG Network', {
                NetworkType: 'force',
                Title: 'Service Topology',
                Width: 500,
                Height: 350,
                Seed: 42,
                Physics: JSON.stringify({ charge: -500, linkDistance: 120, iterations: 200 }),
                ShowLabels: 'true',
                ShowLegend: 'true',
                Nodes: JSON.stringify(nodes),
                Edges: JSON.stringify(edges),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const { svg, vb } = parseSvg(result.Message ?? '');
        const renderedNodes = Array.from(svg.querySelectorAll('#nodes > g'));
        expect(renderedNodes.length).toBe(12);
        for (const g of renderedNodes) {
            const pos = parseTranslate(g.getAttribute('transform'));
            expect(pos.x).toBeGreaterThanOrEqual(vb.x);
            expect(pos.x).toBeLessThanOrEqual(vb.x + vb.width);
            expect(pos.y).toBeGreaterThanOrEqual(vb.y);
            expect(pos.y).toBeLessThanOrEqual(vb.y + vb.height);
        }
    });

    it('sizes decision tree boxes to fit long labels and keeps all nodes inside viewBox below title', async () => {
        const action = new CreateSVGNetworkAction();
        const result = await action.Run(
            makeParams('Create SVG Network', {
                NetworkType: 'tree',
                Title: 'Routing Decision Tree',
                Width: 600,
                Height: 400,
                Nodes: JSON.stringify({
                    id: 'root',
                    label: 'Incoming Request Classification',
                    children: [
                        { id: 'a', label: 'Interactive ECharts Visualization', value: 0.7 },
                        { id: 'b', label: 'Architecture Workflow Diagram', value: 0.3 },
                    ],
                }),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const { svg, vb } = parseSvg(result.Message ?? '');
        const rects = Array.from(svg.querySelectorAll('rect'));
        expect(rects.length).toBe(3);
        for (const r of rects) {
            expect(Number(r.getAttribute('width'))).toBeGreaterThan(140);
        }
        const treeNodes = Array.from(svg.querySelectorAll('g[data-tree-node]'));
        for (const g of treeNodes) {
            const pos = parseTranslate(g.getAttribute('transform'));
            const r = g.querySelector('rect')!;
            const halfW = Number(r.getAttribute('width')) / 2;
            const halfH = Number(r.getAttribute('height')) / 2;
            expect(pos.x - halfW).toBeGreaterThanOrEqual(vb.x);
            expect(pos.x + halfW).toBeLessThanOrEqual(vb.x + vb.width);
            expect(pos.y - halfH).toBeGreaterThanOrEqual(vb.y + 36);
            expect(pos.y + halfH).toBeLessThanOrEqual(vb.y + vb.height);
        }
    });
});

describe('CreateSVGWordCloudAction edge cases and layout bounds', () => {
    it('handles zero weights, long labels, and many bars in tagbar without NaN or silent clipping', async () => {
        const action = new CreateSVGWordCloudAction();
        const words = Array.from({ length: 15 }, (_, i) => ({
            text: i === 14 ? 'Very Long Category Label With Small Weight' : `Category ${i + 1}`,
            weight: i === 0 ? 0 : 0,
        }));
        const result = await action.Run(
            makeParams('Create SVG Word Cloud', {
                CloudType: 'tagbar',
                Title: 'Top Categories',
                Width: 700,
                Height: 350,
                Words: JSON.stringify(words),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const raw = result.Message ?? '';
        expect(raw).not.toContain('NaN');
        expect(raw).not.toContain('Infinity');
        expect(raw).not.toContain('&quot;');
        // All 15 bars should be rendered rather than silently dropped
        const { svg } = parseSvg(raw);
        expect(svg.querySelectorAll('rect').length).toBe(15);
    });

    it('returns clean failure when Words array is empty instead of producing NaN/Infinity', async () => {
        const action = new CreateSVGWordCloudAction();
        const result = await action.Run(
            makeParams('Create SVG Word Cloud', {
                CloudType: 'cloud',
                Words: '[]',
            })
        );
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('MISSING_PARAMETERS');
    });
});

describe('CreateSVGInfographicAction nested viewBox embedding', () => {
    it('preserves full viewBox of wide or offset child SVGs without clipping or style/id collisions', async () => {
        const action = new CreateSVGInfographicAction();
        const childWide =
            '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="320" viewBox="-40 -20 1600 320"><defs><marker id="arrow-end"><path d="M0,0 L6,3 L0,6 z"/></marker></defs><rect x="-20" y="0" width="1500" height="280" fill="#2E7D32"/></svg>';
        const childViewBoxOnly =
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><circle cx="300" cy="200" r="150" fill="#1976D2"/></svg>';

        const result = await action.Run(
            makeParams('Create SVG Infographic', {
                Spec: JSON.stringify({
                    title: 'Composite Overview',
                    columns: 2,
                    width: 1200,
                    panels: [
                        { svg: childWide, title: 'Wide Flow' },
                        { svg: childViewBoxOnly, title: 'ViewBox-Only Panel' },
                    ],
                }),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const raw = result.Message ?? '';
        expect(raw).not.toContain('NaN');
        expect(raw).not.toContain('&quot;');
        const { svg } = parseSvg(raw);
        // Embedded panels should be nested <svg> elements preserving their viewBox
        const nestedSvgs = Array.from(svg.querySelectorAll('svg svg'));
        expect(nestedSvgs.length).toBe(2);
        expect(nestedSvgs[0].getAttribute('viewBox')).toBe('-40 -20 1600 320');
        expect(nestedSvgs[1].getAttribute('viewBox')).toBe('0 0 600 400');
    });
});

describe('SVG size preservation, grid control, accessibility, and sanitization', () => {
    it('preserves requested Width and Height attributes while fitting viewBox around diagram content', async () => {
        const action = new CreateSVGDiagramAction();
        const result = await action.Run(
            makeParams('Create SVG Diagram', {
                DiagramType: 'flow',
                Width: 1200,
                Height: 300,
                Nodes: JSON.stringify([
                    { id: '1', kind: 'start', label: 'Start' },
                    { id: '2', kind: 'end', label: 'End' },
                ]),
                Edges: JSON.stringify([{ from: '1', to: '2' }]),
            })
        );

        expect(result.Success, result.Message).toBe(true);
        const { svg, vb } = parseSvg(result.Message ?? '');
        expect(svg.getAttribute('width')).toBe('1200');
        expect(svg.getAttribute('height')).toBe('300');
        expect(vb.width).toBeGreaterThan(0);
        expect(vb.height).toBeGreaterThan(0);
    });

    it('omits horizontal split-line gridlines when ShowGrid is false and includes role="img" and <title>', async () => {
        const action = new CreateSVGChartAction();
        const noGrid = await action.Run(
            makeParams('Create SVG Chart', {
                ChartType: 'bar',
                Title: 'Revenue by Quarter',
                ShowGrid: 'false',
                Data: JSON.stringify([
                    { label: 'Q1', value: 10 },
                    { label: 'Q2', value: 25 },
                ]),
            })
        );
        const withGrid = await action.Run(
            makeParams('Create SVG Chart', {
                ChartType: 'bar',
                Title: 'Revenue by Quarter',
                ShowGrid: 'true',
                Data: JSON.stringify([
                    { label: 'Q1', value: 10 },
                    { label: 'Q2', value: 25 },
                ]),
            })
        );

        expect(noGrid.Success, noGrid.Message).toBe(true);
        expect(withGrid.Success, withGrid.Message).toBe(true);

        const noGridSvg = parseSvg(noGrid.Message ?? '').svg;
        const withGridSvg = parseSvg(withGrid.Message ?? '').svg;

        const countDashed = (root: SVGSVGElement) =>
            Array.from(root.querySelectorAll('path, line')).filter((el) => el.getAttribute('stroke-dasharray')).length;
        expect(countDashed(noGridSvg)).toBe(0);
        expect(countDashed(withGridSvg)).toBeGreaterThan(0);

        expect(noGridSvg.getAttribute('role')).toBe('img');
        expect(noGridSvg.querySelector('title')?.textContent).toBe('Revenue by Quarter');
    });

    it('runs SVGUtils.SanitizeSVG on rendered ECharts SVG output', async () => {
        const spy = vi.spyOn(SVGUtils, 'SanitizeSVG');
        try {
            const action = new CreateSVGChartAction();
            const result = await action.Run(
                makeParams('Create SVG Chart', {
                    ChartType: 'bar',
                    Title: 'Safe Chart',
                    Data: JSON.stringify([{ label: 'A', value: 5 }]),
                })
            );
            expect(result.Success, result.Message).toBe(true);
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });
});
