import { CSP_NONCE, DOCUMENT, Injectable, OnDestroy, inject } from '@angular/core';
import { AriaLivePoliteness, LiveAnnouncer } from '@angular/cdk/a11y';

/** Politeness levels supported by {@link MJAnnouncerService}. */
export type MJAnnouncerPoliteness = 'polite' | 'assertive' | 'off';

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
 * Shared live-region announcement service backed by `@angular/cdk/a11y` `LiveAnnouncer`.
 *
 * Centralizes screen reader announcements across MJ UI components so widgets do not each manage
 * private live-region DOM nodes. Supports `polite` and `assertive` announcements, skips blank
 * strings, supports repeated identical announcements via CDK's clear-then-populate cycle, ensures
 * `.cdk-visually-hidden` styling is active, and cleans up on destroy.
 */
@Injectable({ providedIn: 'root' })
export class MJAnnouncerService implements OnDestroy {
  private readonly liveAnnouncer = inject(LiveAnnouncer);
  private readonly doc = inject(DOCUMENT, { optional: true });
  private readonly cspNonce = inject(CSP_NONCE, { optional: true });
  private injectedStyleEl: HTMLStyleElement | null = null;
  private cleared = false;
  private destroyed = false;

  constructor() {
    this.ensureVisuallyHiddenStyles();
  }

  /**
   * Announces a message to assistive technology with the requested politeness.
   * Whitespace-only strings are ignored and resolve immediately.
   */
  public async Announce(
    message: string,
    politeness: MJAnnouncerPoliteness = 'polite',
    duration?: number,
  ): Promise<void> {
    if (!message.trim()) {
      return;
    }
    this.ensureVisuallyHiddenStyles();
    this.cleared = false;
    const cdkPoliteness: AriaLivePoliteness = politeness;
    const pending =
      duration !== undefined
        ? this.liveAnnouncer.announce(message, cdkPoliteness, duration)
        : this.liveAnnouncer.announce(message, cdkPoliteness);
    await pending;
    if (this.cleared || this.destroyed) {
      this.liveAnnouncer.clear();
    }
  }

  /** Clears any active or pending live-region announcement. */
  public Clear(): void {
    this.cleared = true;
    this.liveAnnouncer.clear();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.liveAnnouncer.clear();
    this.injectedStyleEl?.remove();
    this.injectedStyleEl = null;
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
