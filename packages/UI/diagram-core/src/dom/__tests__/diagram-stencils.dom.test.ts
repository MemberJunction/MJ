// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ExportDiagramToSvg, ImportDiagramFromJson, ExportDiagramToJson, RenderDiagramStencil, type DiagramNode } from '../../index.js';

const ns = 'http://www.w3.org/2000/svg';
const kinds = [
    'subprocess',
    'data',
    'document',
    'actor',
    'manual-operation',
    'sticky',
    'callout',
    'page-reference',
    'lifeline',
    'table',
    'card',
] as const;

describe('extended SVG stencils', () => {
    it.each(kinds)('renders %s through the same path in detached SVG and the DOM', (Kind) => {
        const node: DiagramNode = {
            Kind,
            ID: 'n',
            Label: '<script>alert(1)</script>',
            Position: { X: 0, Y: 0 },
            Size: { Width: 120, Height: 80 },
            Ports: [],
            TargetPageID: Kind === 'page-reference' ? 'b' : undefined,
            Card: Kind === 'card' ? { Kind: 'EntityView', ViewID: 'private', EntityName: 'Orders', Display: 'kpi' } : undefined,
        };
        const doc = ImportDiagramFromJson(
            ExportDiagramToJson({
                ID: 'doc',
                Nodes: [node],
                Edges: [],
                Groups: [],
                Pages: ['a', 'b'].map((ID, Order) => ({ ID, Order, Name: ID })),
                Layers: ['a', 'b'].map((PageID) => ({
                    ID: PageID + '-layer',
                    PageID,
                    Order: 0,
                    Name: PageID,
                    Locked: false,
                    Visible: true,
                })),
            }),
        );
        const parent = document.createElementNS(ns, 'svg');
        parent.append(...RenderDiagramStencil(doc.Nodes[0]!, (tag) => document.createElementNS(ns, tag)));
        const svg = new DOMParser().parseFromString(ExportDiagramToSvg(doc), 'image/svg+xml');
        const path = parent.querySelector('path')!.getAttribute('d');
        expect(path).toMatch(/^M/);
        expect(svg.querySelector('[data-node-id="n"] path')!.getAttribute('d')).toBe(path);
        expect(parent.textContent).toBe(node.Label);
        expect(parent.querySelector('script')).toBeNull();
        expect(svg.querySelector('script, parsererror')).toBeNull();
        expect(svg.documentElement.outerHTML).not.toContain('private');
    });
});
