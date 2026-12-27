// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnnounceLive,
  ApplyRovingTabIndex,
  ClearLiveAnnouncements,
  DisposeLiveAnnouncer,
  EnsureLiveAnnouncerRegion,
  FlushLiveAnnouncements,
  GetLastLiveAnnouncement,
  ResolveGridRovingIndex,
  SubscribeAnnouncements,
  type LiveAnnouncementEvent,
} from '../core/index.js';

describe('Shared singleton live-region announcer (A1-A4)', () => {
  afterEach(() => {
    DisposeLiveAnnouncer(document);
    vi.useRealTimers();
  });

  it('creates at most one polite and one assertive live region per Document across multiple callers', () => {
    const p1 = EnsureLiveAnnouncerRegion('polite', document);
    const p2 = EnsureLiveAnnouncerRegion('polite', document);
    const a1 = EnsureLiveAnnouncerRegion('assertive', document);
    const a2 = EnsureLiveAnnouncerRegion('assertive', document);

    expect(p1).toBe(p2);
    expect(a1).toBe(a2);
    expect(p1).not.toBe(a1);

    const politeRegions = document.querySelectorAll('[aria-live="polite"]');
    const assertiveRegions = document.querySelectorAll('[aria-live="assertive"]');
    expect(politeRegions.length).toBe(1);
    expect(assertiveRegions.length).toBe(1);
    expect(politeRegions[0]?.getAttribute('aria-atomic')).toBe('true');
    expect(assertiveRegions[0]?.getAttribute('aria-atomic')).toBe('true');
  });

  it('clears and writes across frame/timer boundaries so repeated identical messages are never dropped', () => {
    vi.useFakeTimers();
    const events: LiveAnnouncementEvent[] = [];
    const unsub = SubscribeAnnouncements((e) => events.push(e), document);

    AnnounceLive('Moved card to Done', 'polite', document);
    const politeEl = document.getElementById('mj-live-announcer-polite')!;
    expect(politeEl.textContent).toBe('');
    vi.runAllTimers();
    expect(politeEl.textContent).toBe('Moved card to Done');

    AnnounceLive('Moved card to Done', 'polite', document);
    expect(politeEl.textContent).toBe('');
    FlushLiveAnnouncements(document);
    expect(politeEl.textContent).toBe('Moved card to Done');

    expect(events).toEqual([
      { Message: 'Moved card to Done', Politeness: 'polite' },
      { Message: 'Moved card to Done', Politeness: 'polite' },
    ]);
    expect(GetLastLiveAnnouncement('polite', document)).toBe('Moved card to Done');
    unsub();
  });

  it('routes assertive errors independently from polite status announcements', () => {
    AnnounceLive('Loaded 12 rows', 'polite', document);
    AnnounceLive('Failed to save change', 'assertive', document);
    FlushLiveAnnouncements(document);

    expect(document.getElementById('mj-live-announcer-polite')?.textContent).toBe('Loaded 12 rows');
    expect(document.getElementById('mj-live-announcer-assertive')?.textContent).toBe('Failed to save change');

    ClearLiveAnnouncements(document);
    expect(document.getElementById('mj-live-announcer-polite')?.textContent).toBe('');
    expect(document.getElementById('mj-live-announcer-assertive')?.textContent).toBe('');
  });
});

describe('Roving tabindex shared helpers (K2)', () => {
  it('ApplyRovingTabIndex enforces strictly one tabindex=0 across a collection', () => {
    const els = [document.createElement('button'), document.createElement('button'), document.createElement('button')];
    const active = ApplyRovingTabIndex(els, 1);
    expect(active).toBe(1);
    expect(els.map((e) => e.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
  });

  it('ResolveGridRovingIndex computes 2D navigation bounds accurately', () => {
    expect(ResolveGridRovingIndex({ Key: 'ArrowRight', CurrentIndex: 0, ItemCount: 6, Columns: 3 })).toBe(1);
    expect(ResolveGridRovingIndex({ Key: 'ArrowDown', CurrentIndex: 1, ItemCount: 6, Columns: 3 })).toBe(4);
    expect(ResolveGridRovingIndex({ Key: 'ArrowUp', CurrentIndex: 4, ItemCount: 6, Columns: 3 })).toBe(1);
    expect(ResolveGridRovingIndex({ Key: 'Home', CurrentIndex: 4, ItemCount: 6, Columns: 3 })).toBe(0);
    expect(ResolveGridRovingIndex({ Key: 'End', CurrentIndex: 1, ItemCount: 6, Columns: 3 })).toBe(5);
  });
  it('preserves multiple announcements within one frame window and tags Source (M1/H10)', () => {
    const doc = document;
    DisposeLiveAnnouncer(doc);
    const srcA = { id: 'a' };
    const srcB = { id: 'b' };
    const seenA: string[] = [];
    const unsub = SubscribeAnnouncements((ev) => {
      if (ev.Source === srcA) seenA.push(ev.Message);
    }, doc);

    AnnounceLive('WIP limit reached', 'polite', doc, srcA);
    AnnounceLive('Move canceled', 'polite', doc, srcB);
    FlushLiveAnnouncements(doc);

    expect(GetLastLiveAnnouncement('polite', doc)).toBe('WIP limit reached. Move canceled');
    expect(doc.getElementById('mj-live-announcer-polite')?.textContent).toBe('WIP limit reached. Move canceled');
    expect(seenA).toEqual(['WIP limit reached']);
    unsub();
    DisposeLiveAnnouncer(doc);
  });
});

describe('Live-announcer & roving-tabindex full branch coverage', () => {
  afterEach(() => {
    DisposeLiveAnnouncer(document);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('handles headless (no document/body), empty messages, default arguments, and uninitialized documents cleanly', () => {
    const noBodyDoc = {
      body: null,
      getElementById: () => null,
      createElement: () => ({ id: '' }),
    };
    expect(EnsureLiveAnnouncerRegion('polite', noBodyDoc)).toBeNull();

    // Headless subscribe, announce, get last, clear, and unsubscribe
    const headlessSeen: LiveAnnouncementEvent[] = [];
    const unsubHeadless = SubscribeAnnouncements((e) => headlessSeen.push(e), noBodyDoc);
    AnnounceLive('   ', 'polite', noBodyDoc);
    expect(headlessSeen).toHaveLength(0);
    AnnounceLive('Headless status', 'polite', noBodyDoc);
    AnnounceLive('Headless alert', 'assertive', noBodyDoc, { id: 'h' });
    expect(headlessSeen).toHaveLength(2);
    unsubHeadless();

    // Real null doc path when ambient globalThis.document is temporarily unavailable
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
      Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true });
      expect(EnsureLiveAnnouncerRegion()).toBeNull();
      expect(GetLastLiveAnnouncement()).toBe('Headless status');
      FlushLiveAnnouncements();
      ClearLiveAnnouncements();
      expect(GetLastLiveAnnouncement('polite')).toBe('');
      expect(GetLastLiveAnnouncement('assertive')).toBe('');
      DisposeLiveAnnouncer();
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis, 'document', origDesc);
      }
    }

    // Uninitialized fresh document with no state yet
    const freshDoc = document.implementation.createHTMLDocument('fresh');
    expect(GetLastLiveAnnouncement('polite', freshDoc)).toBe('');
    FlushLiveAnnouncements(freshDoc);
    ClearLiveAnnouncements(freshDoc);
    DisposeLiveAnnouncer(freshDoc);
  });

  it('reuses pre-existing DOM region by ID, tolerates missing el.style, deduplicates identical queued messages, and covers rAF + timeout fallback paths', () => {
    vi.useFakeTimers();

    // Pre-existing region in DOM before announcer state exists
    const existingEl = document.createElement('div');
    existingEl.id = 'mj-live-announcer-polite';
    document.body.appendChild(existingEl);
    expect(EnsureLiveAnnouncerRegion('polite', document)).toBe(existingEl);

    // Clear with only polite region created (assertive region is still null)
    ClearLiveAnnouncements(document);
    DisposeLiveAnnouncer(document);

    // Element without .style property
    const stylelessEl: { id: string; textContent: string; isConnected: boolean; setAttribute: () => void } = {
      id: '',
      textContent: '',
      isConnected: true,
      setAttribute: () => {},
    };
    const fakeDoc = {
      body: { appendChild: () => {} },
      getElementById: () => null,
      createElement: () => stylelessEl,
    };
    const created = EnsureLiveAnnouncerRegion('polite', fakeDoc);
    expect(created).toBe(stylelessEl);
    DisposeLiveAnnouncer(fakeDoc);

    // Document whose body disappears between check and EnsureLiveAnnouncerRegion return
    let bodyReads = 0;
    const vanishingBodyDoc = {
      get body() {
        bodyReads++;
        return bodyReads <= 1 ? { appendChild: () => {} } : null;
      },
      getElementById: () => null,
      createElement: () => ({ id: '' }),
    };
    AnnounceLive('Skipped region', 'polite', vanishingBodyDoc);

    // Exercise rAF + cancelAnimationFrame + deduplication of identical rapid message
    const g = globalThis as {
      requestAnimationFrame?: (cb: () => void) => number;
      cancelAnimationFrame?: (id: number) => void;
    };
    const origRaf = g.requestAnimationFrame;
    const origCancelRaf = g.cancelAnimationFrame;
    const canceledIds: number[] = [];
    let rafSeq = 10;
    let lastRafCb: (() => void) | null = null;
    try {
      g.requestAnimationFrame = (cb: () => void) => {
        lastRafCb = cb;
        return ++rafSeq;
      };
      g.cancelAnimationFrame = (id: number) => {
        canceledIds.push(id);
      };

      AnnounceLive('Same message', 'polite', document);
      AnnounceLive('Same message', 'polite', document); // cancels prior rAF & deduplicates
      expect(canceledIds.length).toBeGreaterThanOrEqual(1);
      expect(lastRafCb).not.toBeNull();
      const staleRaf = lastRafCb!;
      staleRaf();
      vi.runAllTimers();
      expect(document.getElementById('mj-live-announcer-polite')?.textContent).toBe('Same message');
      // Invoking a stale rAF callback after PendingMessages was already drained exercises the empty-queue guard at line 200
      staleRaf();
      vi.runAllTimers();

      // Exercise setTimeout-only path + cancelScheduledWrite clearing PendingTimer (lines 98-99)
      g.requestAnimationFrame = undefined;
      AnnounceLive('Timeout first', 'polite', document);
      AnnounceLive('Timeout second', 'polite', document);
      vi.runAllTimers();
      expect(document.getElementById('mj-live-announcer-polite')?.textContent).toBe('Timeout first. Timeout second');
      // Also exercise commitWrite when region was already cleared/flushed and default politeness on AnnounceLive
      AnnounceLive('Default politeness');
      vi.runAllTimers();
      expect(GetLastLiveAnnouncement('polite', document)).toBe('Default politeness');
    } finally {
      g.requestAnimationFrame = origRaf;
      g.cancelAnimationFrame = origCancelRaf;
    }
  });

  it('covers empty collections and ArrowLeft/unknown keys in roving-tabindex helpers', () => {
    expect(ApplyRovingTabIndex([], 0)).toBe(-1);
    expect(ResolveGridRovingIndex({ Key: 'ArrowRight', CurrentIndex: 0, ItemCount: 0, Columns: 3 })).toBeNull();
    expect(ResolveGridRovingIndex({ Key: 'ArrowLeft', CurrentIndex: 2, ItemCount: 6, Columns: 3 })).toBe(1);
    expect(ResolveGridRovingIndex({ Key: 'Escape', CurrentIndex: 2, ItemCount: 6, Columns: 3 })).toBeNull();
  });
});
