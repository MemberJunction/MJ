import { DOCUMENT, Injectable, OnDestroy, inject } from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core
import {
  AnnounceLive,
  ClearLiveAnnouncements,
  EnsureLiveAnnouncerRegion,
  SubscribeAnnouncements,
  type LiveAnnouncementListener,
  type LivePoliteness,
  type StructuralDocument,
} from '../core/index.js';

/**
 * Angular injectable thin adapter over the shared singleton live-region announcer
 * in `@memberjunction/ui-primitives-core/core` (A1-A4).
 *
 * Shares the exact same document-level polite/assertive live regions used by all
 * L1 vanilla, L1A Angular, L1R React, and L2/L3 display widgets — guaranteeing zero
 * duplicate per-widget `aria-live` regions.
 */
@Injectable({ providedIn: 'root' })
export class MJAnnouncerService implements OnDestroy {
  private readonly doc = inject(DOCUMENT, { optional: true }) as StructuralDocument | null;
  private readonly cleanups: Array<() => void> = [];

  /** Announces `message` via the singleton polite or assertive live region. */
  public Announce(message: string, politeness: LivePoliteness = 'polite'): void {
    AnnounceLive(message, politeness, this.doc);
  }

  /** Ensures the underlying singleton live region exists on the injected document. */
  public EnsureRegion(politeness: LivePoliteness = 'polite'): void {
    EnsureLiveAnnouncerRegion(politeness, this.doc);
  }

  /** Subscribes to announcements issued on this document. */
  public OnAnnouncement(listener: LiveAnnouncementListener): () => void {
    const unsub = SubscribeAnnouncements(listener, this.doc);
    this.cleanups.push(unsub);
    return () => {
      unsub();
      const idx = this.cleanups.indexOf(unsub);
      if (idx >= 0) {
        this.cleanups.splice(idx, 1);
      }
    };
  }

  /** Clears active live-region text and pending writes. */
  public Clear(): void {
    ClearLiveAnnouncements(this.doc);
  }

  public ngOnDestroy(): void {
    while (this.cleanups.length > 0) {
      this.cleanups.pop()?.();
    }
  }
}
