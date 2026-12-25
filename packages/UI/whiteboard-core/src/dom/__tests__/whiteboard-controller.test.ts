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
});
