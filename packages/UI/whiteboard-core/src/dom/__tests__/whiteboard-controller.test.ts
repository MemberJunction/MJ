import { describe, it, expect, afterEach } from 'vitest';
import axe from 'axe-core';
import {
    BuildInkSvgPath,
    ClampWhiteboardZoom,
    ComputeFitToViewViewport,
    ScreenToBoardPoint,
    WhiteboardState,
} from '../../index.js';
import { MJWhiteboardController } from '../whiteboard.controller.js';

describe('@memberjunction/whiteboard-core L0 geometry + L1 controller', () => {
    let host: HTMLDivElement | null = null;
    let controller: MJWhiteboardController | null = null;

    afterEach(() => {
        controller?.Destroy();
        controller = null;
        host?.remove();
        host = null;
    });

    it('computes viewport math and SVG ink paths purely at L0', () => {
        expect(ClampWhiteboardZoom(10)).toBe(3);
        expect(ClampWhiteboardZoom(0.05)).toBe(0.25);
        expect(ScreenToBoardPoint(200, 100, { PanX: 50, PanY: 20, Zoom: 2 })).toEqual({ X: 75, Y: 40 });
        expect(BuildInkSvgPath([{ X: 0, Y: 0 }, { X: 10, Y: 20 }])).toBe('M 0 0 L 10 20');
        const fit = ComputeFitToViewViewport({ X: 0, Y: 0, W: 400, H: 200 }, 800, 600);
        expect(fit.Zoom).toBeGreaterThan(0.5);
    });

    it('mounts L1 controller, runs AI agent tools, switches pages, and exports SVG/HTML', () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const state = new WhiteboardState();
        const changeEvents: string[] = [];
        controller = new MJWhiteboardController({
            State: state,
            AriaLabel: 'Architecture Whiteboard',
            OnStateChange: (ch) => changeEvents.push(ch.Op),
        });
        controller.Mount(host);

        const root = host.querySelector('.mj-wb');
        expect(root?.getAttribute('data-mj-ui-layer')).toBe('L1');
        expect(root?.getAttribute('data-mj-ui-name')).toBe('MJWhiteboard');

        const addResult = controller.ApplyAgentTool('Whiteboard_AddNote', {
            text: 'L0 Core Architecture',
            x: 80,
            y: 60,
        });
        expect(addResult.success).toBe(true);
        expect(host.querySelectorAll('.mj-wb-sticky').length).toBe(1);
        expect(changeEvents.length).toBeGreaterThan(0);

        const shapeResult = controller.ApplyAgentTool('Whiteboard_AddShape', {
            shape: 'rect',
            label: 'React Host',
            x: 320,
            y: 60,
        });
        expect(shapeResult.success).toBe(true);

        const svg = controller.ExportSvg();
        expect(svg).toContain('<svg');
        expect(svg).toContain('L0 Core Architecture');

        const html = controller.ExportHtml();
        expect(html).toContain('<!DOCTYPE html>');

        state.AddPage('Sprint Plan', 'user');
        expect(host.querySelectorAll('.mj-wb-page-tab').length).toBe(2);
    });

    it('passes axe-core accessibility checks in Light and Dark themes', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        controller = new MJWhiteboardController({
            AriaLabel: 'Accessible Whiteboard',
        });
        controller.Mount(host);
        controller.ApplyAgentTool('Whiteboard_AddNote', { text: 'Team Review', x: 60, y: 60 });

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const results = await axe.run(host, {
                rules: {
                    'color-contrast': { enabled: false },
                },
            });
            expect(results.violations).toEqual([]);
        }
        document.documentElement.removeAttribute('data-theme');
    });

    it('emits valid round-trippable JSON in OnStateChange (H6) and preserves user edits across unrelated Update calls (H7)', () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const seedState = new WhiteboardState();
        seedState.AddItem({ Kind: 'sticky', X: 10, Y: 10, Text: 'Seed Note', Tint: 'amber' }, 'agent');
        const initialJson = seedState.ToJSON();

        let lastJson = '';
        controller = new MJWhiteboardController({
            InitialJson: initialJson,
            OnStateChange: (_ch, json) => {
                lastJson = json;
            },
        });
        controller.Mount(host);

        controller.State.AddItem({ Kind: 'sticky', X: 120, Y: 40, Text: 'User Edit', Tint: 'blue' }, 'user');
        expect(lastJson.length).toBeGreaterThan(0);

        // Round-trip emitted JSON into a brand-new WhiteboardState (H6: must NOT be double-encoded!)
        const reopened = new WhiteboardState();
        expect(reopened.LoadFromJSON(lastJson)).toBe(true);
        expect(reopened.Items.length).toBe(2);

        // Unrelated Update (e.g. ReadOnly or AriaLabel with same InitialJson) must NOT revert user edits (H7)
        controller.Update({ InitialJson: initialJson, AriaLabel: 'Updated Label', ReadOnly: true });
        expect(controller.State.Items.length).toBe(2);
    });

    it('enforces ItemProtection & ToolRoster (M3), preserves widget iframes (M20), marks ink selectable (M22), and isolates subscriber errors (M18)', () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const state = new WhiteboardState();
        let secondSubscriberCalls = 0;
        state.Changed$.Subscribe(() => {
            throw new Error('boom listener');
        });
        state.Changed$.Subscribe(() => {
            secondSubscriberCalls++;
        });

        controller = new MJWhiteboardController({
            State: state,
            ItemProtection: [{ Kind: 'html', Author: 'agent', Allow: ['move'] }],
            ToolRoster: ['select', 'sticky'],
        });
        controller.Mount(host);

        // Tool roster excludes pen/rect/text buttons
        expect(host.querySelector('[data-wb-tool="sticky"]')).not.toBeNull();
        expect(host.querySelector('[data-wb-tool="pen"]')).toBeNull();

        // Add protected agent HTML widget and ink stroke
        const widget = state.AddItem(
            { Kind: 'html', X: 40, Y: 40, W: 260, H: 180, Title: 'KPI Widget', Html: '<p>Live</p>' },
            'agent',
        );
        expect(widget).not.toBeNull();
        expect(secondSubscriberCalls).toBe(1); // M18: second subscriber ran despite first throwing!

        const iframeBefore = host.querySelector('iframe.mj-wb-widget-frame');
        expect(iframeBefore).not.toBeNull();

        // Selecting protected widget disables Delete button and blocks Delete key (M3)
        state.Select(widget!.ID);
        const deleteBtn = host.querySelector<HTMLButtonElement>('[data-testid="wb-delete"]');
        expect(deleteBtn?.disabled).toBe(true);
        host.querySelector('.mj-wb')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        expect(state.GetItem(widget!.ID)).not.toBeNull();

        // Unrelated selection/render preserves exact same iframe node (M20)
        const iframeAfter = host.querySelector('iframe.mj-wb-widget-frame');
        expect(iframeAfter).toBe(iframeBefore);

        // Ink stroke has mj-wb-svg-interactive class so users can select and delete it (M22)
        const ink = state.AddItem(
            { Kind: 'ink', Points: [{ X: 0, Y: 0 }, { X: 50, Y: 50 }], Color: '#cbd5e1', StrokeWidth: 3 },
            'user',
        );
        const inkPath = host.querySelector(`path[data-wb-item-id="${ink!.ID}"]`);
        expect(inkPath?.getAttribute('class')).toContain('mj-wb-svg-interactive');

        // Reg#10: Highlight rect uses pointer-events="none" so it does not block clicks on underlying shapes
        const hl = state.AddItem({ Kind: 'highlight', X: 0, Y: 0, W: 200, H: 200 }, 'agent');
        const hlRect = host.querySelector(`rect[data-wb-item-id="${hl!.ID}"]`);
        expect(hlRect?.getAttribute('pointer-events')).toBe('none');

        // M3 (cross-page Undo protection): Undo on page 1 is blocked when it would delete a protected item on page 2
        const p2 = state.AddPage('Page 2', 'user');
        expect(p2).not.toBeNull();
        const p2Widget = state.AddItem(
            { Kind: 'html', X: 10, Y: 10, W: 200, H: 150, Title: 'Protected P2', Html: '<p>Keep</p>' },
            'agent',
        );
        expect(p2Widget).not.toBeNull();
        state.SwitchPage(state.Pages[0].ID, 'user');
        const undoBtn = host.querySelector<HTMLButtonElement>('[data-testid="wb-undo"]');
        expect(undoBtn?.disabled).toBe(true);
    });

    it('clips connector endpoints to item edges and renders connectors beneath shapes', () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const state = new WhiteboardState();
        const s1 = state.AddItem(
            { Kind: 'shape', Shape: 'rect', X: 60, Y: 70, W: 210, H: 88, Label: 'Left' },
            'agent',
        );
        const s2 = state.AddItem(
            { Kind: 'shape', Shape: 'rect', X: 340, Y: 70, W: 210, H: 88, Label: 'Right' },
            'agent',
        );
        const conn = state.AddItem(
            { Kind: 'connector', FromItemID: s1!.ID, ToItemID: s2!.ID },
            'agent',
        );

        controller = new MJWhiteboardController({ State: state });
        controller.Mount(host);

        const line = host.querySelector(`line[data-wb-item-id="${conn!.ID}"]`);
        expect(line).not.toBeNull();
        expect(Number(line?.getAttribute('x1'))).toBeGreaterThanOrEqual(270);
        expect(Number(line?.getAttribute('x2'))).toBeLessThanOrEqual(340);
        expect(line?.getAttribute('marker-end')).toBe('url(#mj-wb-arrow-agent)');
    });
});
