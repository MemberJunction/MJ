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
