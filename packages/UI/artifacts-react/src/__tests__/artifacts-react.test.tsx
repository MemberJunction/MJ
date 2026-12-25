import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { createRef } from 'react';
import {
    MJArtifactDiffViewer,
    MJDocViewer,
    MJHtmlEditor,
    MJSheetViewer,
    MJSlideDeckViewer,
    MJWhiteboard,
    type MJDocViewerHandle,
    type MJSheetViewerHandle,
    type MJSlideDeckViewerHandle,
    type MJWhiteboardHandle,
} from '../index.js';

describe('@memberjunction/artifacts-react (L1R wrappers + Light/Dark axe-core)', () => {
    afterEach(() => {
        cleanup();
        document.documentElement.removeAttribute('data-theme');
    });

    it('renders MJDocViewer with React portal embed slot and passes axe-core in Light & Dark', async () => {
        const ref = createRef<MJDocViewerHandle>();
        const { container } = render(
            <MJDocViewer
                ref={ref}
                Title="ICF Research Brief"
                BrandKit={{ BrandName: 'ICF', PrimaryColor: '#264faf' }}
                Markdown={[
                    '# ICF AI Platform Strategy',
                    'Executive findings across L0 to L5.',
                    ':::mj-block {"BlockID":"b1","Kind":"EntityView","Title":"Live Accounts","EntityName":"Accounts"}',
                    ':::',
                    '## Roadmap',
                    'Phase 1 ships React + Angular parity.',
                ].join('\n')}
                RenderEmbedSlot={(req) => (
                    <div data-testid="custom-react-embed">Hydrated React Portal: {req.Title}</div>
                )}
            />,
        );

        expect(screen.getByTestId('mj-doc-viewer').getAttribute('data-mj-ui-layer')).toBe('L1R');
        expect(screen.getByTestId('custom-react-embed').textContent).toContain('Live Accounts');
        expect(ref.current?.NavigateToHeading('roadmap')).toBe(true);

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
            expect(res.violations).toEqual([]);
        }
    });

    it('renders MJSheetViewer, evaluates live formulas via imperative handle, and passes axe-core', async () => {
        const ref = createRef<MJSheetViewerHandle>();
        const { container } = render(
            <MJSheetViewer
                ref={ref}
                Title="Q4 Budget"
                Content={'Category,Amount\nInfra,500\nAI,750\nTotal,=SUM(B2:B3)'}
            />,
        );

        expect(container.querySelector('[data-cell-address="B4"]')?.textContent).toBe('1250');
        expect(ref.current?.CommitCellEdit('B2', '1000')).toBe(true);
        expect(container.querySelector('[data-cell-address="B4"]')?.textContent).toBe('1750');

        const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
        expect(res.violations).toEqual([]);
    });

    it('renders MJSlideDeckViewer, navigates slides via handle, and passes axe-core', async () => {
        const ref = createRef<MJSlideDeckViewerHandle>();
        const { container } = render(
            <MJSlideDeckViewer
                ref={ref}
                Title="ICF Executive Deck"
                BrandKit={{ BrandName: 'ICF', PrimaryColor: '#264faf' }}
                Content={'# Slide 1\nOverview\n---\n# Slide 2\nArchitecture'}
            />,
        );

        expect(screen.getByTestId('slide-counter').textContent).toContain('1 / 2');
        expect(ref.current?.NextSlide()).toBe(true);
        expect(screen.getByTestId('slide-counter').textContent).toContain('2 / 2');

        const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
        expect(res.violations).toEqual([]);
    });

    it('renders MJHtmlEditor, MJWhiteboard, and MJArtifactDiffViewer cleanly with zero axe violations', async () => {
        const wbRef = createRef<MJWhiteboardHandle>();
        const { container } = render(
            <div>
                <MJHtmlEditor Html="<p>Hello <b>React</b></p>" AriaLabel="Rich email editor" />
                <MJWhiteboard ref={wbRef} AriaLabel="System Architecture Board" />
                <MJArtifactDiffViewer BaseContent="v1 line" TargetContent="v2 line" BaseLabel="v1" TargetLabel="v2" />
            </div>,
        );

        const toolRes = wbRef.current?.ApplyAgentTool('Whiteboard_AddNote', { text: 'Live from React!', x: 40, y: 40 });
        expect(toolRes?.success).toBe(true);
        expect(wbRef.current?.ExportSvg()).toContain('Live from React!');

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
            expect(res.violations).toEqual([]);
        }
    });
});
