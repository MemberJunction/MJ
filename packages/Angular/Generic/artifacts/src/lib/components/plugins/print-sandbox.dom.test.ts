import { describe, it, expect, vi, afterEach } from 'vitest';
import { SecurityContext, Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ImageArtifactViewerComponent } from './image-artifact-viewer.component';
import { JsonArtifactViewerComponent } from './json-artifact-viewer.component';
import { DocxArtifactViewerComponent } from './docx-artifact-viewer.component';
import jsonViewerSource from './json-artifact-viewer.component.ts?raw';

@Component({ standalone: true, selector: 'mj-markdown', template: '' })
class MarkdownStub { @Input() data = ''; @Input() enableCollapsibleHeadings = false; @Input() enableLineNumbers = false; @Input() enableSmartypants = false; @Input() enableHtml = false; }
@Component({ standalone: true, selector: 'mj-code-editor', template: '' })
class CodeEditorStub { @Input() language = ''; @Input() readonly = false; }

const HOSTILE_HTML = '<p>Quarterly</p><script>window.__pwned = true;</script><img src="x" onerror="window.__pwned = true">';

/** Builds a viewer instance without Angular DI: these cases only exercise print / open helpers. */
function bare<T extends object>(ctor: { prototype: T }, fields: Record<string, unknown>): T {
  return Object.assign(Object.create(ctor.prototype) as T, fields);
}

function printFrame(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>('iframe[sandbox]');
}

afterEach(() => {
  vi.restoreAllMocks();
  document.querySelectorAll('iframe').forEach((frame) => frame.remove());
});

describe('artifact viewers print in a sandboxed frame', () => {
  it('image viewer prints an inline SVG in a sandboxed frame with scripts removed, never in a new tab', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="5" height="5" onload="alert(2)"/></svg>';
    const viewer = bare(ImageArtifactViewerComponent, {
      ImageUrl: `data:image/svg+xml;base64,${btoa(svg)}`,
      artifactVersion: { ContentMode: 'Text', MimeType: 'image/svg+xml', FileName: 'chart.svg' },
    });

    viewer.OnPrint();

    expect(openSpy).not.toHaveBeenCalled();
    const frame = printFrame();
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame!.srcdoc).toContain('<rect');
    expect(frame!.srcdoc).not.toContain('alert(1)');
    expect(frame!.srcdoc).not.toContain('onload');
  });

  it('image viewer prints a raster image as an <img> in a sandboxed frame, not a popup', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const viewer = bare(ImageArtifactViewerComponent, {
      ImageUrl: 'https://storage.example/q3.png',
      artifactVersion: { FileName: 'q3.png', MimeType: 'image/png', ContentMode: 'File' },
    });

    viewer.OnPrint();

    expect(openSpy).not.toHaveBeenCalled();
    const frame = printFrame();
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame!.srcdoc).toContain('<img src="https://storage.example/q3.png"');
  });

  it('Word viewer prints sanitized HTML in a sandboxed frame, never in a new window', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const viewer = bare(DocxArtifactViewerComponent, {
      artifactVersion: { FileName: 'report.docx' },
      sanitizer: { sanitize: (_ctx: SecurityContext, html: string) => html },
    });

    (viewer as unknown as { openPrintWindow(html: string): void }).openPrintWindow('<p>Doc</p><img src=x onerror="alert(1)">');

    expect(openSpy).not.toHaveBeenCalled();
    const frame = printFrame();
    expect(frame).not.toBeNull();
    expect(frame!.srcdoc).toContain('<p>Doc</p>');
    expect(frame!.srcdoc).not.toContain('onerror');
  });

  it('JSON viewer opens HTML through a blob URL with no opener, never document.write', () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const viewer = bare(JsonArtifactViewerComponent, {
      DisplayHtml: '<p>Preview</p>',
    });

    viewer.OpenInNewWindow();

    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith('blob:preview', '_blank', 'noopener,noreferrer');
  });

  it('JSON viewer display frame does not let popups leave the sandbox', () => {
    const sandboxAttrs = [...jsonViewerSource.matchAll(/sandbox="([^"]*)"/g)].map((m) => m[1]);
    expect(sandboxAttrs.length).toBeGreaterThan(0);
    for (const attr of sandboxAttrs) {
      expect(attr).not.toContain('allow-popups');
      expect(attr).not.toContain('allow-same-origin');
    }
  });

  it('JSON viewer inline preview is an opaque srcdoc frame with scripts only, never a host-origin blob URL', () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL');
    vi.spyOn(JsonArtifactViewerComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(JsonArtifactViewerComponent, {
      imports: [FormsModule, MarkdownStub, CodeEditorStub],
      declarations: [JsonArtifactViewerComponent],
      setup: (c) => {
        const viewer = c as unknown as Record<string, unknown> & { sanitizer: { bypassSecurityTrustHtml(v: string): unknown } };
        viewer['DisplayHtml'] = HOSTILE_HTML;
        viewer['SafeDisplayHtml'] = viewer.sanitizer.bypassSecurityTrustHtml(HOSTILE_HTML);
      },
    });

    const frame = (f.nativeElement as HTMLElement).querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame!.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame!.getAttribute('src')).toBeNull();
    expect(frame!.srcdoc).toContain('Quarterly');
    expect(createUrlSpy).not.toHaveBeenCalled();
  });

  it('JSON viewer prints the HTML in a sandboxed print frame with scripts removed, not the host page', () => {
    const hostPrint = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const viewer = bare(JsonArtifactViewerComponent, {
      DisplayHtml: HOSTILE_HTML,
      artifactVersion: { Name: 'Q3 report' },
    });

    viewer.PrintHtml();

    expect(hostPrint).not.toHaveBeenCalled();
    const frames = Array.from(document.body.querySelectorAll('iframe'));
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frames[0].srcdoc).toContain('Quarterly');
    expect(frames[0].srcdoc).not.toContain('window.__pwned = true;</script>');
    expect(frames[0].srcdoc).not.toContain('onerror');
  });
});
