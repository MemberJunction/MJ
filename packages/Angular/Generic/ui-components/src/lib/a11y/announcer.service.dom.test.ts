import { CSP_NONCE } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJAnnouncerService } from './announcer.service';

describe('MJAnnouncerService (DOM)', () => {
  const getLiveRegion = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('.cdk-live-announcer-element');

  const observers: MutationObserver[] = [];

  afterEach(() => {
    observers.splice(0).forEach((observer) => observer.disconnect());
    vi.useRealTimers();
    document.getElementById('mj-cdk-visually-hidden')?.remove();
  });

  it('announces politely by default and creates a visually hidden atomic live region', async () => {
    vi.useFakeTimers();
    const service = TestBed.inject(MJAnnouncerService);

    const promise = service.Announce('Moved Revenue to position 2 of 4');
    const liveRegion = getLiveRegion();
    expect(liveRegion).not.toBeNull();
    expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
    expect(liveRegion?.getAttribute('aria-atomic')).toBe('true');
    expect(liveRegion?.classList.contains('cdk-visually-hidden')).toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    await promise;

    expect(liveRegion?.textContent).toBe('Moved Revenue to position 2 of 4');
  });

  it('supports switching between polite and assertive live regions', async () => {
    vi.useFakeTimers();
    const service = TestBed.inject(MJAnnouncerService);

    const assertivePromise = service.Announce('Connection lost', 'assertive');
    const liveRegion = getLiveRegion();
    expect(liveRegion?.getAttribute('aria-live')).toBe('assertive');

    await vi.advanceTimersByTimeAsync(100);
    await assertivePromise;
    expect(liveRegion?.textContent).toBe('Connection lost');

    await vi.advanceTimersByTimeAsync(MJAnnouncerService.MIN_DISPLAY_MS);
    const politePromise = service.Announce('Reconnected', 'polite');
    expect(liveRegion?.getAttribute('aria-live')).toBe('polite');

    await vi.advanceTimersByTimeAsync(100);
    await politePromise;
    expect(liveRegion?.textContent).toBe('Reconnected');
  });

  it('ignores empty and whitespace-only announcements', async () => {
    const service = TestBed.inject(MJAnnouncerService);
    const liveAnnouncer = TestBed.inject(LiveAnnouncer);
    const announceSpy = vi.spyOn(liveAnnouncer, 'announce');

    await expect(service.Announce('')).resolves.toBeUndefined();
    await expect(service.Announce('   \t\n  ')).resolves.toBeUndefined();

    expect(announceSpy).not.toHaveBeenCalled();
  });

  it('re-triggers DOM updates for repeated identical announcements without mutating spoken text', async () => {
    vi.useFakeTimers();
    const service = TestBed.inject(MJAnnouncerService);
    const liveAnnouncer = TestBed.inject(LiveAnnouncer);
    const announceSpy = vi.spyOn(liveAnnouncer, 'announce');

    const firstPromise = service.Announce('Moved Alpha to position 2 of 3');
    await vi.advanceTimersByTimeAsync(100);
    await firstPromise;

    const liveRegion = getLiveRegion();
    expect(liveRegion?.textContent).toBe('Moved Alpha to position 2 of 3');

    await vi.advanceTimersByTimeAsync(MJAnnouncerService.MIN_DISPLAY_MS);
    // The region empties before the same text returns, so assistive tech sees a change to announce.
    const secondPromise = service.Announce('Moved Alpha to position 2 of 3');
    expect(liveRegion?.textContent).toBe('');

    await vi.advanceTimersByTimeAsync(100);
    await secondPromise;

    expect(liveRegion?.textContent).toBe('Moved Alpha to position 2 of 3');
    expect(announceSpy).toHaveBeenCalledTimes(2);
    expect(announceSpy).toHaveBeenNthCalledWith(1, 'Moved Alpha to position 2 of 3', 'polite');
    expect(announceSpy).toHaveBeenNthCalledWith(2, 'Moved Alpha to position 2 of 3', 'polite');
  });

  /** Every message the live region has shown, in order. Clearing between messages is not recorded. */
  function recordShown(): string[] {
    const shown: string[] = [];
    const region = getLiveRegion();
    if (!region) {
      throw new Error('the live region is created with the service');
    }
    const observer = new MutationObserver(() => {
      if (region.textContent) {
        shown.push(region.textContent);
      }
    });
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    observers.push(observer);
    return shown;
  }

  describe('messages sent while another is being announced', () => {
    it('announces every message, in order', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const shown = recordShown();

      void service.Announce('First');
      void service.Announce('Second');
      void service.Announce('Third');
      await vi.advanceTimersByTimeAsync(5000);

      expect(shown).toEqual(['First', 'Second', 'Third']);
    });

    it('leaves a message in the region long enough to be picked up before the next replaces it', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);

      const first = service.Announce('First');
      void service.Announce('Second');
      await vi.advanceTimersByTimeAsync(100);
      await first;
      await vi.advanceTimersByTimeAsync(MJAnnouncerService.MIN_DISPLAY_MS - 1);

      expect(getLiveRegion()?.textContent).toBe('First');
    });

    it('announces an assertive message ahead of polite ones that are waiting', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const shown = recordShown();

      void service.Announce('Saving');
      void service.Announce('Saved draft');
      void service.Announce('Connection lost', 'assertive');
      void service.Announce('Working offline', 'assertive');
      await vi.advanceTimersByTimeAsync(5000);

      expect(shown).toEqual(['Saving', 'Connection lost', 'Working offline', 'Saved draft']);
    });

    it('announces a message once when the same one is already next in line', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const shown = recordShown();

      void service.Announce('Loading');
      const queued = service.Announce('3 results');
      const repeat = service.Announce('3 results');
      await vi.advanceTimersByTimeAsync(5000);

      expect(shown).toEqual(['Loading', '3 results']);
      await expect(Promise.all([queued, repeat])).resolves.toBeDefined();
    });

    it('announces an assertive message once when the same one is already waiting ahead of polite ones', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const shown = recordShown();

      void service.Announce('Saving');
      void service.Announce('Saved draft');
      void service.Announce('Connection lost', 'assertive');
      void service.Announce('Connection lost', 'assertive');
      await vi.advanceTimersByTimeAsync(5000);

      expect(shown).toEqual(['Saving', 'Connection lost', 'Saved draft']);
    });

    it('never shows a message cleared before it was announced', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const shown = recordShown();

      void service.Announce('Pending');
      service.Clear();
      await vi.advanceTimersByTimeAsync(5000);

      expect(shown).toEqual([]);
    });

    it('resolves each promise when its own message is shown', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const atResolve: (string | null | undefined)[] = [];

      void service.Announce('First').then(() => atResolve.push(getLiveRegion()?.textContent));
      void service.Announce('Second').then(() => atResolve.push(getLiveRegion()?.textContent));
      await vi.advanceTimersByTimeAsync(5000);

      expect(atResolve).toEqual(['First', 'Second']);
    });

    it('drops waiting messages on Clear() and settles their promises', async () => {
      vi.useFakeTimers();
      const service = TestBed.inject(MJAnnouncerService);
      const shown = recordShown();

      void service.Announce('First');
      const waiting = service.Announce('Second');
      service.Clear();
      const fresh = service.Announce('Fresh');
      await vi.advanceTimersByTimeAsync(5000);

      expect(shown).toEqual(['Fresh']);
      await expect(Promise.all([waiting, fresh])).resolves.toBeDefined();
    });
  });

  it('forwards optional auto-clear duration to CDK LiveAnnouncer', async () => {
    vi.useFakeTimers();
    const service = TestBed.inject(MJAnnouncerService);
    const liveAnnouncer = TestBed.inject(LiveAnnouncer);
    const announceSpy = vi.spyOn(liveAnnouncer, 'announce');

    const promise = service.Announce('Temporary notice', 'polite', 250);
    expect(announceSpy).toHaveBeenCalledWith('Temporary notice', 'polite', 250);

    await vi.advanceTimersByTimeAsync(100);
    await promise;
    expect(getLiveRegion()?.textContent).toBe('Temporary notice');

    await vi.advanceTimersByTimeAsync(250);
    expect(getLiveRegion()?.textContent).toBe('');
  });

  it('clears active and pending announcements when Clear() is called', async () => {
    vi.useFakeTimers();
    const service = TestBed.inject(MJAnnouncerService);

    const activePromise = service.Announce('Active message');
    await vi.advanceTimersByTimeAsync(100);
    await activePromise;
    expect(getLiveRegion()?.textContent).toBe('Active message');

    service.Clear();
    expect(getLiveRegion()?.textContent).toBe('');

    const pendingPromise = service.Announce('Pending message');
    service.Clear();
    await vi.advanceTimersByTimeAsync(100);
    await pendingPromise;
    expect(getLiveRegion()?.textContent).toBe('');

    // Calling Clear() should not leave subsequent announcements blocked.
    const nextPromise = service.Announce('Fresh message');
    await vi.advanceTimersByTimeAsync(100);
    await nextPromise;
    expect(getLiveRegion()?.textContent).toBe('Fresh message');
  });

  it('clears live-region state, removes injected styles, and removes the CDK element on teardown', async () => {
    vi.useFakeTimers();
    const service = TestBed.inject(MJAnnouncerService);
    const liveAnnouncer = TestBed.inject(LiveAnnouncer);
    const clearSpy = vi.spyOn(liveAnnouncer, 'clear');

    const promise = service.Announce('Announcement before destroy');
    await vi.advanceTimersByTimeAsync(100);
    await promise;

    expect(document.getElementById('mj-cdk-visually-hidden')).not.toBeNull();
    expect(getLiveRegion()?.textContent).toBe('Announcement before destroy');

    service.ngOnDestroy();
    expect(clearSpy).toHaveBeenCalled();
    expect(getLiveRegion()?.textContent).toBe('');
    expect(document.getElementById('mj-cdk-visually-hidden')).toBeNull();

    TestBed.resetTestingModule();
    expect(getLiveRegion()).toBeNull();
  });

  it('injects .cdk-visually-hidden fallback CSS once with CSP_NONCE support', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: CSP_NONCE, useValue: 'test-csp-nonce' }],
    });

    TestBed.inject(MJAnnouncerService);

    const styles = document.head.querySelectorAll('#mj-cdk-visually-hidden');
    expect(styles.length).toBe(1);
    const styleEl = styles[0] as HTMLStyleElement;
    expect(styleEl.getAttribute('nonce')).toBe('test-csp-nonce');
    expect(styleEl.textContent).toContain('.cdk-visually-hidden');
  });
});
