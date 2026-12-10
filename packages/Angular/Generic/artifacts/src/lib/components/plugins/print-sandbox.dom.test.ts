import { describe, it, expect, vi, afterEach } from 'vitest';
import { SecurityContext } from '@angular/core';
import { ImageArtifactViewerComponent } from './image-artifact-viewer.component';
import { JsonArtifactViewerComponent } from './json-artifact-viewer.component';
import { DocxArtifactViewerComponent } from './docx-artifact-viewer.component';
import jsonViewerSource from './json-artifact-viewer.component.ts?raw';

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
});
