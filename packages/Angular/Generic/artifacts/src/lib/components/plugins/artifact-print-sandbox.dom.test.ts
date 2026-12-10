import { describe, it, expect, vi, afterEach } from 'vitest';
import { JsonArtifactViewerComponent } from './json-artifact-viewer.component';
import { DocxArtifactViewerComponent } from './docx-artifact-viewer.component';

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
});
