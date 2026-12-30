// @vitest-environment jsdom
import createDOMPurify from 'dompurify';
import { describe, expect, it } from 'vitest';
import { RenderDeclarativeDiagramSvg, ValidateDeclarativeDiagramSpec } from '@memberjunction/diagram-core/presets';
import {
    DIAGRAM_CSS,
    GetDiagramReference,
    MeasureTextWidth,
    RenderDiagram,
    RenderDiagramSvg,
    ValidateDiagramSpec,
} from '../index.js';
import { MountDiagramViewer, MountInteractiveDiagram } from '../viewer.js';

const SAMPLE_WORKFLOW = {
    kind: 'workflow',
    title: 'ICF Claire Dubois Triage',
    lanes: [
        { id: 'intake', label: 'Intake' },
        { id: 'review', label: 'Committee' },
    ],
    nodes: [
        { id: 'start', lane: 'intake', kind: 'start', label: 'Receive Submission', detail: 'Claire logs entry.' },
        { id: 'check', lane: 'review', kind: 'decision', label: 'Evidence Complete?' },
        { id: 'approve', lane: 'review', kind: 'end', label: 'Issue Draft' },
    ],
    edges: [
        { from: 'start', to: 'check', label: 'forward' },
        { from: 'check', to: 'approve', label: 'ready' },
    ],
    mainPath: ['start', 'check', 'approve'],
    cards: [{ id: 'c1', title: 'Draft Only', body: 'Human review required before publication.', nodes: ['approve'] }],
};

describe('PR1-S17: @memberjunction/ai-diagrams compatibility wrappers and viewer lifecycle', () => {
    it('delegates validation and SVG rendering to @memberjunction/diagram-core/presets with byte-identical output', () => {
        const aiVal = ValidateDiagramSpec(SAMPLE_WORKFLOW);
        const coreVal = ValidateDeclarativeDiagramSpec(SAMPLE_WORKFLOW);
        expect(aiVal).toEqual(coreVal);
        if (!aiVal.Valid || !coreVal.Valid) throw new Error('Expected valid fixture');

        expect(RenderDiagramSvg(aiVal.Spec)).toBe(RenderDeclarativeDiagramSvg(coreVal.Spec));
        expect(RenderDiagramSvg(aiVal.Spec, 'icf-compat')).toBe(RenderDeclarativeDiagramSvg(coreVal.Spec, 'icf-compat'));
        expect(MeasureTextWidth('Claire Dubois', 13.5)).toBeGreaterThan(0);
        expect(DIAGRAM_CSS).toContain('.mjd');

        const rendered = RenderDiagram(SAMPLE_WORKFLOW);
        expect(rendered.Success).toBe(true);
        if (rendered.Success) {
            expect(rendered.Kind).toBe('workflow');
            expect(rendered.Svg).toContain('data-mj-diagram="1"');
        }

        const ref = GetDiagramReference('workflow');
        expect(ref.Success).toBe(true);
    });

    it('mounts, selects, focuses, traces, and cleanly disposes interactive viewers via both viewer entry points', () => {
        const val = ValidateDiagramSpec(SAMPLE_WORKFLOW);
        if (!val.Valid) throw new Error('Expected valid fixture');
        const svgMarkup = RenderDiagramSvg(val.Spec, 'compat-view');

        // 1. MountDiagramViewer on direct SVG element
        const container1 = document.createElement('div');
        container1.innerHTML = svgMarkup;
        document.body.appendChild(container1);
        const svgEl = container1.querySelector<SVGSVGElement>('svg[data-mj-diagram="1"]')!;
        const viewer1 = MountDiagramViewer(svgEl);

        const states: Array<string | null> = [];
        viewer1.OnState((s) => states.push(s.Selected));
        viewer1.Select('start');
        expect(states).toContain('start');

        viewer1.Trace('check', 'both');
        expect(svgEl.querySelector('[data-node-id="approve"]')?.classList.contains('lit')).toBe(true);

        viewer1.Destroy();
        expect(container1.querySelector('.mjd-shell')).toBeNull();
        expect(container1.querySelector('svg[data-mj-diagram="1"]')).toBe(svgEl);
        container1.remove();

        // 2. MountInteractiveDiagram inside shadow-host container with DOMPurify sanitizer
        const purifier = createDOMPurify(window);
        const sanitize = (raw: string): string =>
            purifier.sanitize(raw, {
                USE_PROFILES: { svg: true, svgFilters: true },
                ADD_TAGS: ['style'],
                ADD_ATTR: [
                    'data-mj-diagram',
                    'data-mj-kind',
                    'data-lane-id',
                    'data-lane-role',
                    'data-node-id',
                    'data-node-kind',
                    'data-lane',
                    'data-label',
                    'data-main-path',
                    'data-edge-id',
                    'data-edge-from',
                    'data-edge-to',
                    'data-edge-role',
                    'data-edge-order',
                    'data-card-id',
                    'data-card-nodes',
                    'data-card-tone',
                    'tabindex',
                    'role',
                    'aria-label',
                ],
            });
        const container2 = document.createElement('div');
        document.body.appendChild(container2);
        const viewer2 = MountInteractiveDiagram(container2, svgMarkup, sanitize);
        expect(viewer2).not.toBeNull();
        viewer2!.Select('approve');
        viewer2!.Destroy();
        container2.remove();
    });
});
