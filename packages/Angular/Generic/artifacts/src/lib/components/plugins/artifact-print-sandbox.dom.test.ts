import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { DocxArtifactViewerComponent } from './docx-artifact-viewer.component';
import { JsonArtifactViewerComponent } from './json-artifact-viewer.component';
import { ImageArtifactViewerComponent } from './image-artifact-viewer.component';

@Component({ standalone: true, selector: 'mj-markdown', template: '' })
class MarkdownStub { @Input() data = ''; @Input() enableCollapsibleHeadings = false; @Input() enableLineNumbers = false; @Input() enableSmartypants = false; @Input() enableHtml = false; }
@Component({ standalone: true, selector: 'mj-code-editor', template: '' })
class CodeEditorStub { @Input() language = ''; @Input() readonly = false; }

/**
 * Every artifact print / open-in-window path renders artifact HTML in a sandboxed frame: never a
 * same-origin popup written with document.write. The component methods are called on minimal
 * stand-ins for `this`, so the test covers the real method bodies without the Angular render path.
 */

const HOSTILE_HTML = '<p>Quarterly</p><script>window.__pwned = true;</script><img src="x" onerror="window.__pwned = true">';

function printFrames(): HTMLIFrameElement[] {
  return Array.from(document.body.querySelectorAll('iframe'));
}

function expectSandboxedPrintFrame(): HTMLIFrameElement {
  const frames = printFrames();
  expect(frames).toHaveLength(1);
  const frame = frames[0];
  const sandbox = frame.getAttribute('sandbox') ?? '';
  expect(sandbox).toBe('allow-modals allow-scripts');
  expect(sandbox).not.toContain('allow-same-origin');
  const srcdoc = frame.getAttribute('srcdoc') ?? frame.srcdoc;
  expect(srcdoc).toContain('Quarterly');
  expect(srcdoc).not.toContain('window.__pwned = true;</script>');
  expect(srcdoc).not.toContain('onerror');
  return frame;
}

/** A popup stand-in whose document.write is observable. */
function fakePopup(): { win: Window; write: ReturnType<typeof vi.fn> } {
  const write = vi.fn();
  const win = { document: { write, close: vi.fn() }, focus: vi.fn(), print: vi.fn(), close: vi.fn() } as unknown as Window;
  return { win, write };
}

describe('artifact viewer plugins — open and print without writing into a same-origin window', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.querySelectorAll('iframe').forEach((f) => f.remove());
  });

  it('JSON viewer opens HTML in a no-opener blob window, never document.write', () => {
    const { win, write } = fakePopup();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(win);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview-1');

    const open = (JsonArtifactViewerComponent.prototype as unknown as { openInNewWindow: () => void }).openInNewWindow;
    open.call({ displayHtml: '<script>alert(1)</script><p>Hi</p>' });

    expect(write).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith('blob:preview-1', '_blank', 'noopener,noreferrer');
  });

  it('DOCX viewer prints in a sandboxed iframe with the title escaped, never a popup', () => {
    const { win, write } = fakePopup();
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(win);

    const print = (DocxArtifactViewerComponent.prototype as unknown as { openPrintWindow: (html: string) => void }).openPrintWindow;
    print.call(
      { sanitizer: { sanitize: (_ctx: unknown, html: string) => html }, artifactVersion: { FileName: '</title><script>alert(1)</script>' } },
      '<p>Doc</p><img src=x onerror="alert(2)">',
    );

    expect(openSpy).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    const iframe = document.body.querySelector('iframe[sandbox]') as HTMLIFrameElement | null;
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe?.srcdoc).toContain('<p>Doc</p>');
    expect(iframe?.srcdoc).not.toContain('onerror');
    expect(iframe?.srcdoc).not.toContain('<script>alert(1)');
  });

  it('image viewer: printing inline SVG uses a sandboxed iframe with the SVG sanitized, not a popup', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Quarterly</text><script>window.__pwned = true;</script><rect onload="window.__pwned = true"/></svg>';
    const self = Object.create(ImageArtifactViewerComponent.prototype) as ImageArtifactViewerComponent;
    Object.assign(self, {
      imageUrl: `data:image/svg+xml;base64,${btoa(svg)}`,
      artifactVersion: { FileName: 'q3.svg', MimeType: 'image/svg+xml', ContentMode: 'Text' },
    });

    self.onPrint();

    expect(openSpy).not.toHaveBeenCalled();
    const frames = printFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frames[0].srcdoc).toContain('Quarterly');
    expect(frames[0].srcdoc).not.toContain('__pwned');
  });

  it('image viewer: printing a raster image uses an <img> in a sandboxed iframe, not a popup', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const self = Object.create(ImageArtifactViewerComponent.prototype) as ImageArtifactViewerComponent;
    Object.assign(self, {
      imageUrl: 'https://storage.example/q3.png',
      artifactVersion: { FileName: 'q3.png', MimeType: 'image/png', ContentMode: 'File' },
    });

    self.onPrint();

    expect(openSpy).not.toHaveBeenCalled();
    const frames = printFrames();
    expect(frames).toHaveLength(1);
    expect(frames[0].srcdoc).toContain('<img src="https://storage.example/q3.png"');
  });

  it('json viewer: the inline HTML preview is an opaque srcdoc frame with scripts only, never a host-origin blob URL', () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL');
    vi.spyOn(JsonArtifactViewerComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(JsonArtifactViewerComponent, {
      imports: [FormsModule, MarkdownStub, CodeEditorStub],
      declarations: [JsonArtifactViewerComponent],
      setup: (c) => {
        c.displayHtml = HOSTILE_HTML;
        (c as unknown as { safeDisplayHtml: unknown }).safeDisplayHtml =
          (c as unknown as { sanitizer: { bypassSecurityTrustHtml: (v: string) => unknown } }).sanitizer.bypassSecurityTrustHtml(HOSTILE_HTML);
      },
    });

    const frame = (f.nativeElement as HTMLElement).querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame?.getAttribute('src')).toBeNull();
    expect(frame?.srcdoc).toContain('Quarterly');
    expect(createUrlSpy).not.toHaveBeenCalled();
  });

  it('json viewer: print renders the HTML in a sandboxed print frame, not the host page', () => {
    const hostPrint = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const print = (JsonArtifactViewerComponent.prototype as unknown as { printHtml: () => void }).printHtml;
    print.call({ displayHtml: HOSTILE_HTML });

    expectSandboxedPrintFrame();
    expect(hostPrint).not.toHaveBeenCalled();
  });
});
