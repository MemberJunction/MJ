import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, Input, SecurityContext } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ArtifactViewerPanelComponent } from './artifact-viewer-panel.component';
import { DocxArtifactViewerComponent } from './plugins/docx-artifact-viewer.component';
import { JsonArtifactViewerComponent } from './plugins/json-artifact-viewer.component';
import { ImageArtifactViewerComponent } from './plugins/image-artifact-viewer.component';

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

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('artifact printing — sandboxed frames only', () => {
  it('artifact viewer panel: the print fallback prints HTML from a sandboxed iframe, not a popup', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const self = { pluginViewer: null, displayHtml: HOSTILE_HTML, displayMarkdown: null, artifact: { Name: 'Q3' } };

    ArtifactViewerPanelComponent.prototype.onPrintDisplayContent.call(self as unknown as ArtifactViewerPanelComponent);

    expect(openSpy).not.toHaveBeenCalled();
    expectSandboxedPrintFrame();
  });

  it('artifact viewer panel: the print fallback prints Markdown as escaped text', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const self = { pluginViewer: null, displayHtml: null, displayMarkdown: '# Quarterly <script>x()</script>', artifact: { Name: 'Q3' } };

    ArtifactViewerPanelComponent.prototype.onPrintDisplayContent.call(self as unknown as ArtifactViewerPanelComponent);

    expect(openSpy).not.toHaveBeenCalled();
    const frame = printFrames()[0];
    expect(frame.getAttribute('sandbox')).toBe('allow-modals allow-scripts');
    expect(frame.srcdoc).toContain('&lt;script&gt;x()&lt;/script&gt;');
  });

  it('docx viewer: printing uses a sandboxed iframe with sanitized HTML', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const sanitize = vi.fn((_ctx: SecurityContext, html: string) => html);
    const self = Object.create(DocxArtifactViewerComponent.prototype) as DocxArtifactViewerComponent;
    Object.assign(self, { rawHtml: HOSTILE_HTML, sanitizer: { sanitize }, artifactVersion: { FileName: 'q3.docx' } });

    self.onPrint();

    expect(openSpy).not.toHaveBeenCalled();
    expect(sanitize).toHaveBeenCalledWith(SecurityContext.HTML, HOSTILE_HTML);
    expectSandboxedPrintFrame();
  });

  it('json viewer: printing uses a sandboxed iframe, and "new window" opens a sandboxed blob with no opener', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sandbox-preview');
    const self = Object.create(JsonArtifactViewerComponent.prototype) as JsonArtifactViewerComponent;
    Object.assign(self, { displayHtml: HOSTILE_HTML, getDisplayTitle: () => 'Q3' });

    self.printHtml();
    expectSandboxedPrintFrame();

    self.openInNewWindow();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith('blob:sandbox-preview', '_blank', 'noopener,noreferrer');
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
});
