import { describe, it, expect } from 'vitest';
import { CommonModule } from '@angular/common';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { SvgArtifactViewerComponent } from './svg-artifact-viewer.component';

describe('SvgArtifactViewerComponent (DOM)', () => {
    it("keeps an artifact's own <style> inside the preview, so it cannot hide the page", () => {
        const f = renderComponentFixture(SvgArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [SvgArtifactViewerComponent],
            inputs: { artifactVersion: { Content: '<svg xmlns="http://www.w3.org/2000/svg"><style>body{display:none}</style><circle r="4"/></svg>' } },
        });
        const root = f.nativeElement as HTMLElement;
        const pageStyles = [...Array.from(document.querySelectorAll('style')), ...Array.from(root.querySelectorAll('style'))].map((el) => el.textContent);
        expect(pageStyles.join('')).not.toContain('body{display:none}');
        const preview = root.querySelector<HTMLElement>('.svg-preview')!;
        expect(preview.firstElementChild?.shadowRoot?.querySelector('svg circle')).not.toBeNull();
    });

    it('shows the Preview/Source/Copy toolbar by default', () => {
        const defaultFixture = renderComponentFixture(SvgArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [SvgArtifactViewerComponent],
            inputs: { artifactVersion: { Content: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>' } },
        });
        expect((defaultFixture.nativeElement as HTMLElement).querySelector('.svg-toolbar')).not.toBeNull();
    });

    it('hides the Preview/Source/Copy toolbar when ShowToolbar is false', () => {
        const embeddedFixture = renderComponentFixture(SvgArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [SvgArtifactViewerComponent],
            inputs: {
                artifactVersion: { Content: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>' },
                ShowToolbar: false,
            },
        });
        expect((embeddedFixture.nativeElement as HTMLElement).querySelector('.svg-toolbar')).toBeNull();
    });

    it('unwraps JSON-wrapped SVG payloads so legacy or custom-key artifacts still render their chart', () => {
        const wrapped = JSON.stringify({
            actionsChart: {
                svg: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="420"><rect width="54" height="260" fill="#2E7D32"/></svg>',
            },
        });
        const f = renderComponentFixture(SvgArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [SvgArtifactViewerComponent],
            inputs: {
                artifactVersion: { Content: wrapped },
                ShowToolbar: false,
            },
        });
        const preview = (f.nativeElement as HTMLElement).querySelector<HTMLElement>('.svg-preview')!;
        const rect = preview.firstElementChild?.shadowRoot?.querySelector('svg rect');
        expect(rect).not.toBeNull();
        expect(rect?.getAttribute('height')).toBe('260');
        expect(f.componentInstance.SvgContent.startsWith('<svg')).toBe(true);
    });

    it('scales embedded SVGs with viewBox to fill their dashboard card while preserving aspect ratio', () => {
        const f = renderComponentFixture(SvgArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [SvgArtifactViewerComponent],
            inputs: {
                artifactVersion: {
                    Content: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="420" viewBox="0 0 800 420"><rect width="800" height="420"/></svg>',
                },
                ShowToolbar: false,
            },
        });
        const preview = (f.nativeElement as HTMLElement).querySelector<HTMLElement>('.svg-preview')!;
        const shadowStyles = Array.from(preview.firstElementChild?.shadowRoot?.querySelectorAll('style') ?? [])
            .map((s) => s.textContent ?? '')
            .join('\n');
        expect(shadowStyles).toContain('width:100%');
        expect(shadowStyles).toContain('height:100%');
    });

    it('keeps interactive MJ architecture diagrams full-width without squeezing .mjd-shell inside embedded dashboard cards', () => {
        const interactiveSvg = `<svg xmlns="http://www.w3.org/2000/svg" data-mj-diagram="1" data-mj-kind="workflow" viewBox="0 0 900 320" width="900" height="320"><g data-mj-node="n1"><rect width="120" height="40"/></g></svg>`;
        const f = renderComponentFixture(SvgArtifactViewerComponent, {
            imports: [CommonModule],
            declarations: [SvgArtifactViewerComponent],
            inputs: {
                artifactVersion: { Content: interactiveSvg },
                ShowToolbar: false,
            },
        });
        const preview = (f.nativeElement as HTMLElement).querySelector<HTMLElement>('.svg-preview')!;
        const frame = preview.firstElementChild as HTMLElement | null;
        expect(frame?.shadowRoot?.querySelector('.mjd-shell')).not.toBeNull();
        const shadowStyles = Array.from(frame?.shadowRoot?.querySelectorAll('style') ?? [])
            .map((s) => s.textContent ?? '')
            .join('\n');
        expect(shadowStyles).toContain('.mjd-shell{width:100%;height:100%');
    });
});
