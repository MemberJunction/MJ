import { CSP_NONCE, DOCUMENT, Injectable, NgZone, OnDestroy, inject } from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';

/** Politeness levels supported by {@link MJAnnouncerService}. */
export type MJAnnouncerPoliteness = 'polite' | 'assertive';

interface QueuedAnnouncement {
  Message: string;
  Politeness: MJAnnouncerPoliteness;
  Duration: number | undefined;
  /** Set by `AnnounceLatest`: a newer message with the same key takes this one's place while it waits. */
  Key: string | null;
  /** Settles when the message is shown, or when it is cleared before that. */
  Shown: Promise<void>;
  MarkShown: () => void;
}

const VISUALLY_HIDDEN_STYLE_ID = 'mj-cdk-visually-hidden';

/**
 * Fallback CSS matching `@angular/cdk/a11y-prebuilt.css` for `.cdk-visually-hidden`.
 * `@angular/cdk/a11y`'s `LiveAnnouncer` appends a `.cdk-visually-hidden` element to `document.body`
 * without calling CDK's internal style loader itself (unlike `CdkAriaLive` and `FocusTrapFactory`),
 * so apps that do not import CDK's prebuilt stylesheet would otherwise render the live region
 * visibly at the bottom of the document.
 */
const VISUALLY_HIDDEN_CSS =
  '.cdk-visually-hidden{' +
  'border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;' +
  'padding:0;position:absolute;width:1px;white-space:nowrap;outline:0;' +
  '-webkit-appearance:none;-moz-appearance:none;left:0;' +
  '}' +
  '[dir="rtl"] .cdk-visually-hidden{left:auto;right:0;}';

/**
 * Shared live-region announcement service backed by `@angular/cdk/a11y` `LiveAnnouncer`, so
 * components do not each manage a private live region.
 *
 * `LiveAnnouncer` alone keeps only the latest message: a second one sent within its 100ms delay
 * replaces the first, which is then never read. This service queues instead, so messages from
 * unrelated components do not cancel each other. Each queued message is read in turn, so for a
 * value that changes quickly (a position while reordering, a result count while typing) use
 * {@link AnnounceLatest}, which keeps only the newest.
 *
 * Code that calls `LiveAnnouncer` directly writes to the same region. A queued message it overwrites
 * before the message was written is announced again afterwards. One it overwrites after that is
 * cut short, so send announcements through this service.
 */
@Injectable({ providedIn: 'root' })
export class MJAnnouncerService implements OnDestroy {
  /**
   * How long a message stays in the live region before the next replaces it. Screen readers pick up
   * the change asynchronously, so text replaced at once can be missed. The next message is itself
   * delayed 100ms by `LiveAnnouncer`, which brings the spacing to 250ms.
   */
  public static readonly MIN_DISPLAY_MS = 150;

  private readonly liveAnnouncer = inject(LiveAnnouncer);
  private readonly ngZone = inject(NgZone);
  private readonly doc = inject(DOCUMENT, { optional: true });
  private readonly cspNonce = inject(CSP_NONCE, { optional: true });
  private injectedStyleEl: HTMLStyleElement | null = null;

  private waiting: QueuedAnnouncement[] = [];
  private current: QueuedAnnouncement | null = null;
  /** True from handing `current` to `LiveAnnouncer` until it writes the message, 100ms later. */
  private currentIsPending = false;
  private nextTimer: ReturnType<typeof setTimeout> | undefined;
  private destroyed = false;

  constructor() {
    this.ensureVisuallyHiddenStyles();
  }

  /**
   * Announces a message to assistive technology, after any already waiting. An `assertive` message
   * goes ahead of waiting polite ones. Blank strings are ignored. A message identical to the one it
   * would follow in line, with that one not yet written to the live region, is announced once.
   *
   * @returns a promise that settles when the message is shown, or cleared before that.
   */
  public Announce(
    message: string,
    politeness: MJAnnouncerPoliteness = 'polite',
    duration?: number,
  ): Promise<void> {
    return this.enqueue(this.createItem(message, politeness, duration, null));
  }

  /**
   * Announces the newest value of something that changes quickly. A message sent earlier under the
   * same `key` and not yet written to the live region is dropped and this one takes its place in
   * line, so a burst of updates ends with the last one instead of replaying each.
   *
   * @param key names what is changing, for example `'card-grid-reorder'`. Messages with different
   * keys do not replace each other.
   * @returns a promise that settles when the message is shown, or replaced or cleared before that.
   */
  public AnnounceLatest(
    key: string,
    message: string,
    politeness: MJAnnouncerPoliteness = 'polite',
  ): Promise<void> {
    return this.enqueue(this.createItem(message, politeness, undefined, key));
  }

  private enqueue(item: QueuedAnnouncement): Promise<void> {
    if (!item.Message.trim() || this.destroyed) {
      return Promise.resolve();
    }
    if (item.Key !== null && this.replaceSameKey(item)) {
      return item.Shown;
    }
    const position = this.positionFor(item.Politeness);
    const ahead = position === 0 ? this.unwrittenCurrent() : this.waiting[position - 1];
    if (ahead && this.isSameAnnouncement(ahead, item)) {
      return ahead.Shown;
    }
    this.waiting.splice(position, 0, item);
    if (!this.current) {
      this.showNext();
    }
    return item.Shown;
  }

  /**
   * Puts `item` where an unwritten message with its key is, and settles that message. Returns
   * false when `item` still has to be queued.
   */
  private replaceSameKey(item: QueuedAnnouncement): boolean {
    const index = this.waiting.findIndex((waiting) => waiting.Key === item.Key);
    const replaced = index !== -1 ? this.waiting[index] : this.unwrittenCurrent();
    if (replaced?.Key !== item.Key) {
      return false;
    }
    if (index !== -1 && item.Politeness === 'assertive' && replaced.Politeness !== 'assertive') {
      // Taking the polite message's place would hold an assertive one behind the polite ones ahead.
      this.waiting.splice(index, 1);
      replaced.MarkShown();
      return false;
    }
    if (index !== -1) {
      this.waiting[index] = item;
    } else {
      // LiveAnnouncer has not written the current message yet, and a new announce() replaces it.
      this.current = item;
      this.write(item);
    }
    replaced.MarkShown();
    return true;
  }

  /** The current message while `LiveAnnouncer` has still to write it. */
  private unwrittenCurrent(): QueuedAnnouncement | undefined {
    return this.currentIsPending && this.current ? this.current : undefined;
  }

  private isSameAnnouncement(a: QueuedAnnouncement, b: QueuedAnnouncement): boolean {
    return a.Message === b.Message && a.Politeness === b.Politeness && a.Duration === b.Duration;
  }

  /** Clears the live region and drops every message still waiting. */
  public Clear(): void {
    clearTimeout(this.nextTimer);
    const dropped = this.current ? [this.current, ...this.waiting] : this.waiting;
    const pendingWrite = this.currentIsPending && !this.destroyed;
    this.current = null;
    this.currentIsPending = false;
    this.waiting = [];
    this.liveAnnouncer.clear();
    if (pendingWrite) {
      // LiveAnnouncer.clear() leaves its delayed write in place, so the cleared message would
      // still reach the live region. Announcing nothing replaces that write.
      void this.liveAnnouncer.announce('');
    }
    dropped.forEach((item) => item.MarkShown());
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.Clear();
    this.injectedStyleEl?.remove();
    this.injectedStyleEl = null;
  }

  private createItem(
    message: string,
    politeness: MJAnnouncerPoliteness,
    duration: number | undefined,
    key: string | null,
  ): QueuedAnnouncement {
    let markShown = (): void => undefined;
    const shown = new Promise<void>((resolve) => (markShown = resolve));
    return { Message: message, Politeness: politeness, Duration: duration, Key: key, Shown: shown, MarkShown: markShown };
  }

  /** Where a new message joins the line: an assertive one ahead of the first waiting polite one. */
  private positionFor(politeness: MJAnnouncerPoliteness): number {
    const firstPolite = this.waiting.findIndex((waiting) => waiting.Politeness !== 'assertive');
    return politeness === 'assertive' && firstPolite !== -1 ? firstPolite : this.waiting.length;
  }

  private showNext(): void {
    const item = this.waiting.shift() ?? null;
    this.current = item;
    this.currentIsPending = item !== null;
    if (item) {
      this.write(item);
    }
  }

  private write(item: QueuedAnnouncement): void {
    this.ensureVisuallyHiddenStyles();
    const shown =
      item.Duration === undefined
        ? this.liveAnnouncer.announce(item.Message, item.Politeness)
        : this.liveAnnouncer.announce(item.Message, item.Politeness, item.Duration);
    void shown.then(() => this.onShown(item));
  }

  private onShown(item: QueuedAnnouncement): void {
    if (this.current !== item) {
      // Cleared during LiveAnnouncer's delay. Empty the region unless a newer message has already
      // taken its place.
      if (!this.current) {
        this.liveAnnouncer.clear();
      }
      return;
    }
    this.currentIsPending = false;
    if (this.wasWritten(item)) {
      item.MarkShown();
    } else {
      // A direct LiveAnnouncer caller replaced the write. Its message gets its turn, then this one.
      this.waiting.unshift(item);
    }
    this.ngZone.runOutsideAngular(() => {
      this.nextTimer = setTimeout(() => this.showNext(), MJAnnouncerService.MIN_DISPLAY_MS);
    });
  }

  /** `LiveAnnouncer` resolves one shared promise for whichever message it wrote last. */
  private wasWritten(item: QueuedAnnouncement): boolean {
    const region = this.doc?.querySelector('.cdk-live-announcer-element');
    return !region || region.textContent === item.Message;
  }

  private ensureVisuallyHiddenStyles(): void {
    const doc = this.doc;
    if (!doc || !doc.head || doc.getElementById(VISUALLY_HIDDEN_STYLE_ID)) {
      return;
    }
    const style = doc.createElement('style');
    style.id = VISUALLY_HIDDEN_STYLE_ID;
    if (this.cspNonce) {
      style.setAttribute('nonce', this.cspNonce);
    }
    style.textContent = VISUALLY_HIDDEN_CSS;
    doc.head.appendChild(style);
    this.injectedStyleEl = style;
  }
}
