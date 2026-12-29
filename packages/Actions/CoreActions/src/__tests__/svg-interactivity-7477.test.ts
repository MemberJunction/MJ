/**
 * Regression test for #6477:
 * CreateSVGNetworkAction and CreateSVGSketchDiagramAction previously emitted inline <script>
 * tags for EnablePanZoom and EnableTooltips that SVGUtils.SanitizeSVG immediately stripped.
 *
 * Verifies the script-free contract:
 * - No <script> tags or dead hidden #mj-tooltip / #mj-tooltip-bg nodes in returned SVG
 * - EnableTooltips emits native SVG <title> elements alongside data-tooltip attributes
 * - EnablePanZoom / ShowZoomControls emit declarative data-pan-zoom* / data-zoom-controls
 *   metadata for host-side viewers and return explicit warnings
 * - SVGUtils.SanitizeSVG remains strict (still strips <script> and event handlers)
 */
import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import type { RunActionParams } from '@memberjunction/actions-base';

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/global');
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});
vi.mock('@memberjunction/actions-base', () => ({}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));

import { CreateSVGNetworkAction } from '../custom/visualization/create-svg-network.action';
import { CreateSVGSketchDiagramAction } from '../custom/visualization/create-svg-sketch-diagram.action';
import { SVGUtils } from '../custom/visualization/shared/svg-utils';
import type { SVGActionResult } from '../custom/visualization/shared/svg-types';

class TestableNetworkAction extends CreateSVGNetworkAction {
    public RunForTest(params: RunActionParams): Promise<SVGActionResult> {
        return this.InternalRunAction(params);
    }
}

class TestableSketchAction extends CreateSVGSketchDiagramAction {
    public RunForTest(params: RunActionParams): Promise<SVGActionResult> {
        return this.InternalRunAction(params);
    }
}

function buildParams(inputs: Record<string, string>): RunActionParams {
    return {
        Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Type: 'Input', Value })),
    } as RunActionParams;
}

function parseSvg(markup: string): SVGElement {
    const dom = new JSDOM(markup);
    const svg = dom.window.document.querySelector('svg');
    if (!svg) {
        throw new Error(`Expected <svg> element in output: ${markup}`);
    }
    return svg;
}

function assertDirectTitle(el: Element, expectedText: string): void {
    const titleEl = Array.from(el.children).find((child) => child.tagName.toLowerCase() === 'title');
    expect(titleEl?.textContent).toBe(expectedText);
}

function getOutputParams(params: RunActionParams) {
    return params.Params.filter((p) => p.Type === 'Output' || p.Type === 'Both');
}

function getDirectiveMessages(result: { AIDirectives?: Array<{ Message: string; Type: string; Priority: string }> }): string[] | undefined {
    if (!result.AIDirectives) return undefined;
    for (const d of result.AIDirectives) {
        expect(d.Type).toBe('context');
        expect(d.Priority).toBe('medium');
    }
    return result.AIDirectives.map((d) => d.Message);
}

describe('Issue #6477: SVG network & sketch interactivity after sanitization', () => {
    describe('CreateSVGNetworkAction', () => {
        const forceNodes = JSON.stringify([
            { id: '1', label: 'Node A', group: 'G1' },
            { id: '2', label: 'Node B', group: 'G2' },
        ]);
        const forceEdges = JSON.stringify([{ source: '1', target: '2', weight: 1 }]);
        const treeNodes = JSON.stringify({
            id: 'root',
            label: 'Decision',
            children: [
                { id: 'opt-a', label: 'Option A', value: 0.6 },
                { id: 'opt-b', label: 'Option B', value: 0.4 },
            ],
        });

        it('delivers script-free tooltips and host-side pan/zoom metadata for force networks', async () => {
            const action = new TestableNetworkAction();
            const runParams = buildParams({
                NetworkType: 'force',
                Nodes: forceNodes,
                Edges: forceEdges,
                Seed: '42',
                EnableTooltips: 'true',
                EnablePanZoom: 'true',
                ShowZoomControls: 'true',
            });
            const result = await action.RunForTest(runParams);

            expect(result.Success).toBe(true);
            const markup = result.svg ?? '';
            expect(result.Message).toBe(markup);
            expect(markup).not.toMatch(/<script/i);
            expect(markup).not.toContain('mj-tooltip');

            const svg = parseSvg(markup);
            expect(svg.getAttribute('data-pan-zoom')).toBe('true');
            expect(svg.getAttribute('data-pan-zoom-container')).toBe('pan-zoom-container');
            expect(svg.getAttribute('data-pan-zoom-min-scale')).toBe('0.5');
            expect(svg.getAttribute('data-pan-zoom-max-scale')).toBe('3');
            expect(svg.getAttribute('data-zoom-controls')).toBe('true');
            expect(svg.querySelector('#pan-zoom-container')).not.toBeNull();

            const nodeA = svg.querySelector('[data-node-id="1"]');
            expect(nodeA).not.toBeNull();
            expect(nodeA?.getAttribute('data-tooltip')).toBe('Node A (G1)');
            assertDirectTitle(nodeA!, 'Node A (G1)');

            expect(result.warnings?.some((w) => /<script>|sanitiz/i.test(w) && /pan\/zoom|host-side/i.test(w))).toBe(true);
            expect(getOutputParams(runParams)).toEqual([]);
            expect(result.Message).toBe(result.svg);
            expect(result.Message).toContain('<svg');
            const directiveWarnings = getDirectiveMessages(result);
            expect(directiveWarnings).toEqual(result.warnings);
            expect(directiveWarnings?.some((w) => /<script>|sanitiz/i.test(w) && /pan\/zoom|host-side/i.test(w))).toBe(true);
        });

        it('delivers script-free tooltips and host-side pan/zoom metadata for tree networks', async () => {
            const action = new TestableNetworkAction();
            const runParams = buildParams({
                NetworkType: 'tree',
                Nodes: treeNodes,
                EnableTooltips: 'true',
                EnablePanZoom: 'true',
                ShowZoomControls: 'true',
            });
            const result = await action.RunForTest(runParams);

            expect(result.Success).toBe(true);
            const markup = result.svg ?? '';
            expect(result.Message).toBe(markup);
            expect(markup).not.toMatch(/<script/i);
            expect(markup).not.toContain('mj-tooltip');

            const svg = parseSvg(markup);
            expect(svg.getAttribute('data-pan-zoom')).toBe('true');
            expect(svg.getAttribute('data-zoom-controls')).toBe('true');
            expect(svg.querySelector('#pan-zoom-container')).not.toBeNull();

            const optA = svg.querySelector('[data-node-id="opt-a"]');
            expect(optA).not.toBeNull();
            expect(optA?.getAttribute('data-tooltip')).toBe('Option A: 0.6');
            assertDirectTitle(optA!, 'Option A: 0.6');

            expect(result.warnings?.some((w) => /pan\/zoom|host-side/i.test(w))).toBe(true);
            expect(getOutputParams(runParams)).toEqual([]);
            expect(result.Message).toBe(result.svg);
            expect(result.Message).toContain('<svg');
            expect(getDirectiveMessages(result)).toEqual(result.warnings);
        });

        it('delivers script-free tooltips and host-side pan/zoom metadata for radial networks', async () => {
            const action = new TestableNetworkAction();
            const runParams = buildParams({
                NetworkType: 'radial',
                Nodes: forceNodes,
                Edges: forceEdges,
                Seed: '42',
                EnableTooltips: 'true',
                EnablePanZoom: 'true',
            });
            const result = await action.RunForTest(runParams);

            expect(result.Success).toBe(true);
            const markup = result.svg ?? '';
            expect(result.Message).toBe(markup);
            expect(markup).not.toMatch(/<script/i);
            expect(markup).not.toContain('mj-tooltip');

            const svg = parseSvg(markup);
            expect(svg.getAttribute('data-pan-zoom')).toBe('true');
            expect(svg.getAttribute('data-zoom-controls')).toBeNull();
            expect(svg.querySelector('#pan-zoom-container')).not.toBeNull();

            const nodeA = svg.querySelector('[data-node-id="1"]');
            expect(nodeA).not.toBeNull();
            expect(nodeA?.getAttribute('data-tooltip')).toBe('Node A (G1)');
            assertDirectTitle(nodeA!, 'Node A (G1)');

            expect(result.warnings?.some((w) => /pan\/zoom|host-side/i.test(w))).toBe(true);
            expect(getOutputParams(runParams)).toEqual([]);
            expect(result.Message).toBe(result.svg);
            expect(result.Message).toContain('<svg');
            expect(getDirectiveMessages(result)).toEqual(result.warnings);
        });

        it('omits interactivity metadata and warnings when EnableTooltips and EnablePanZoom are false', async () => {
            const action = new TestableNetworkAction();
            const runParams = buildParams({
                NetworkType: 'force',
                Nodes: forceNodes,
                Edges: forceEdges,
                Seed: '42',
            });
            const result = await action.RunForTest(runParams);

            expect(result.Success).toBe(true);
            const svg = parseSvg(result.svg ?? '');
            expect(svg.getAttribute('data-pan-zoom')).toBeNull();
            expect(svg.getAttribute('data-zoom-controls')).toBeNull();
            expect(svg.querySelector('#content-container')).not.toBeNull();
            expect(svg.querySelector('[data-node-id="1"] > title')).toBeNull();
            expect(result.warnings).toBeUndefined();
            expect(result.AIDirectives).toBeUndefined();
            expect(getOutputParams(runParams)).toEqual([]);
        });

        it('warns when ShowZoomControls is enabled without EnablePanZoom', async () => {
            const action = new TestableNetworkAction();
            const runParams = buildParams({
                NetworkType: 'force',
                Nodes: forceNodes,
                Edges: forceEdges,
                Seed: '42',
                ShowZoomControls: 'true',
            });
            const result = await action.RunForTest(runParams);

            expect(result.Success).toBe(true);
            expect(result.warnings?.some((w) => /ShowZoomControls/i.test(w) && /EnablePanZoom/i.test(w))).toBe(true);
            expect(getOutputParams(runParams)).toEqual([]);
            expect(result.Message).toBe(result.svg);
            expect(result.Message).toContain('<svg');
            expect(getDirectiveMessages(result)).toEqual(result.warnings);
        });
    });

    describe('CreateSVGSketchDiagramAction', () => {
        it.each([
            {
                name: 'flow',
                nodes: JSON.stringify([
                    { id: 's1', kind: 'start', label: 'Start' },
                    { id: 's2', kind: 'end', label: 'Done' },
                ]),
                edges: JSON.stringify([{ from: 's1', to: 's2' }]),
                expectedNodeId: 's1',
                expectedTooltip: 'Start',
            },
            {
                name: 'org',
                nodes: JSON.stringify({
                    id: 'ceo',
                    label: 'Ada Lovelace',
                    role: 'CEO',
                    children: [{ id: 'cto', label: 'Grace Hopper', role: 'CTO' }],
                }),
                edges: '',
                expectedNodeId: 'ceo',
                expectedTooltip: 'Ada Lovelace - CEO',
            },
            {
                name: 'er',
                nodes: JSON.stringify([
                    { id: 'tbl-users', name: 'Users', attrs: [{ name: 'ID', type: 'int', pk: true }] },
                ]),
                edges: JSON.stringify([]),
                expectedNodeId: 'tbl-users',
                expectedTooltip: 'Users (1 attributes)',
            },
        ])('delivers script-free tooltips and host-side pan/zoom metadata for $name sketch diagrams', async ({
            name,
            nodes,
            edges,
            expectedNodeId,
            expectedTooltip,
        }) => {
            const action = new TestableSketchAction();
            const params: Record<string, string> = {
                DiagramType: name,
                Nodes: nodes,
                EnableTooltips: 'true',
                EnablePanZoom: 'true',
                ShowZoomControls: 'true',
                WrapWithContainer: 'true',
            };
            if (edges) {
                params.Edges = edges;
            }

            const runParams = buildParams(params);
            const result = await action.RunForTest(runParams);
            expect(result.Success).toBe(true);

            const markup = result.svg ?? '';
            expect(result.Message).toBe(markup);
            expect(markup).not.toMatch(/<script/i);
            expect(markup).not.toContain('mj-tooltip');

            const svg = parseSvg(markup);
            expect(svg.getAttribute('data-pan-zoom')).toBe('true');
            expect(svg.getAttribute('data-pan-zoom-container')).toBe('pan-zoom-container');
            expect(svg.getAttribute('data-zoom-controls')).toBe('true');
            expect(svg.querySelector('#pan-zoom-container')).not.toBeNull();

            const targetNode = svg.querySelector(`[data-node-id="${expectedNodeId}"]`);
            expect(targetNode).not.toBeNull();
            expect(targetNode?.getAttribute('data-tooltip')).toBe(expectedTooltip);
            assertDirectTitle(targetNode!, expectedTooltip);

            expect(result.warnings?.some((w) => /<script>|sanitiz/i.test(w) && /host-side/i.test(w))).toBe(true);
            expect(getOutputParams(runParams)).toEqual([]);
            expect(result.Message).toBe(result.svg);
            expect(result.Message).toContain('<svg');
            const directiveWarnings = getDirectiveMessages(result);
            expect(directiveWarnings).toEqual(result.warnings);
            expect(directiveWarnings?.some((w) => /<script>|sanitiz/i.test(w) && /host-side/i.test(w))).toBe(true);
        });
    });

    describe('SVGUtils.AddTooltipSupport', () => {
        it('inserts native <title> elements without scripts, duplicates, or dead tooltip nodes', () => {
            const dom = new JSDOM(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
                    '<g id="n1" data-tooltip="First tooltip"><rect width="10" height="10"/></g>' +
                    '<g id="n2" data-tooltip="Second tooltip"><title>Existing title</title><rect width="10" height="10"/></g>' +
                    '<g id="n3" data-tooltip="   "><rect width="10" height="10"/></g>' +
                    '<g id="n4" data-tooltip="<script>alert(1)</script>"><rect width="10" height="10"/></g>' +
                    '</svg>'
            );
            const doc = dom.window.document;
            const svg = doc.querySelector('svg')!;

            SVGUtils.AddTooltipSupport(svg, doc);
            const sanitized = SVGUtils.SanitizeSVG(svg.outerHTML);

            expect(sanitized).toContain('<title>&lt;script&gt;alert(1)&lt;/script&gt;</title>');
            expect(sanitized).not.toContain('mj-tooltip');

            const outSvg = parseSvg(sanitized);
            expect(outSvg.querySelectorAll('script')).toHaveLength(0);
            assertDirectTitle(outSvg.querySelector('#n1')!, 'First tooltip');
            expect(outSvg.querySelectorAll('#n2 > title')).toHaveLength(1);
            assertDirectTitle(outSvg.querySelector('#n2')!, 'Existing title');
            expect(outSvg.querySelector('#n3 > title')).toBeNull();
            assertDirectTitle(outSvg.querySelector('#n4')!, '<script>alert(1)</script>');
        });

        it('keeps SVGUtils.SanitizeSVG strict when interactivity metadata is present', () => {
            const raw =
                '<svg xmlns="http://www.w3.org/2000/svg" data-pan-zoom="true" onclick="alert(1)">' +
                '<g id="pan-zoom-container" data-tooltip="Safe"><title>Safe</title><rect/></g>' +
                '<script>alert(2)</script>' +
                '</svg>';
            const sanitized = SVGUtils.SanitizeSVG(raw);

            expect(sanitized).not.toMatch(/<script/i);
            expect(sanitized).not.toMatch(/\sonclick=/i);
            expect(sanitized).toContain('data-pan-zoom="true"');
            expect(sanitized).toContain('data-tooltip="Safe"');
            expect(sanitized).toContain('<title>Safe</title>');
        });
    });
});
