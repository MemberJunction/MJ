import { describe, it, expect, vi, afterEach } from 'vitest';
import { SecurityContext } from '@angular/core';
import { ArtifactViewerPanelComponent } from './artifact-viewer-panel.component';
import { DocxArtifactViewerComponent } from './plugins/docx-artifact-viewer.component';
import { JsonArtifactViewerComponent } from './plugins/json-artifact-viewer.component';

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
});
