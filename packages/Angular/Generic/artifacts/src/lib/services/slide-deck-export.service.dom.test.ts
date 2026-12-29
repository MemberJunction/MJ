import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { SlideDeckEngine } from '@memberjunction/core-entities';
import { SlideDeckExportService } from './slide-deck-export.service';

it('M02 aborts Slides printing after a failed logo and delayed font, reporting the failure to the host', async () => {
  vi.useFakeTimers();
  try {
    const report = vi.fn();
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck();
    deck.Master.LogoUrl = 'https://example.org/missing.png';
    new SlideDeckExportService().ExportPrintablePdf(deck, new Map(), false, null, { OnReadinessOutcome: report });
    const iframe = document.querySelector('iframe')!;
    expect(iframe.srcdoc).toContain('missing.png');
    const script = iframe.srcdoc.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)![1];
    const frame = new EventTarget();
    const print = vi.fn();
    const relay = (data: object) => window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow }));
    const ready = new Promise<void>(resolve => setTimeout(resolve, 200));
    const decode = async () => { throw new Error('Missing logo'); };
    runInNewContext(script, {
      window: Object.assign(frame, { print, focus: vi.fn() }), parent: { postMessage: relay },
      getComputedStyle: () => ({ visibility: 'visible' }),
      document: { fonts: { ready }, images: [{ getClientRects: () => [1], decode }] },
      setTimeout, clearTimeout,
    });
    frame.dispatchEvent(new Event('DOMContentLoaded'));
    frame.dispatchEvent(new Event('load'));
    await vi.advanceTimersByTimeAsync(199);
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect.soft(print).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledExactlyOnceWith('partial-asset-failure');
    expect(iframe.isConnected).toBe(false);
  } finally {
    vi.useRealTimers();
    document.body.innerHTML = '';
  }
});
