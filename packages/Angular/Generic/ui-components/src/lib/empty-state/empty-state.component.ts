import { Component, EventEmitter, HostBinding, Input, Output } from '@angular/core';
import { MJButtonDirective } from '../button/button.directive';

/**
 * Visual intent of an `<mj-empty-state>`. Drives the default icon and the icon's
 * color treatment so callers don't restate either for the common cases.
 *
 * - `empty`      — nothing exists yet (default). Neutral/disabled icon tone.
 * - `no-results` — a search/filter matched nothing. Muted icon tone, magnifier default.
 * - `success`    — a positive "all clear" empty (e.g. "No Errors Found"). Success icon tone, check default.
 * - `warning`    — a non-error blocking condition (disabled/misconfigured feature). Warning icon tone.
 * - `error`      — a load/operation failed. Error icon tone, triangle default.
 */
export type MJEmptyStateVariant = 'empty' | 'no-results' | 'success' | 'warning' | 'error';

/** Density of an `<mj-empty-state>` — controls padding and icon size. */
export type MJEmptyStateSize = 'inline' | 'compact' | 'default' | 'large';

/** Horizontal alignment of an `<mj-empty-state>` (content and actions row). */
export type MJEmptyStateAlign = 'center' | 'start';

/**
 * mj-empty-state — Canonical centered empty/no-results/error placeholder.
 *
 * Replaces the ~213 inline empty-state `<div>`s that pages were each hand-rolling
 * (icon + title + message, optionally a CTA), e.g.:
 * ```html
 * <div class="empty-state">
 *   <i class="fa-solid fa-inbox"></i>
 *   <h3>No Permissions Found</h3>
 *   <p>Try adjusting your filters or refresh the data.</p>
 *   <button mjButton variant="primary" (click)="refreshData()">Refresh</button>
 * </div>
 * ```
 *
 * Usage:
 * ```html
 * <!-- Simplest: nothing-here placeholder -->
 * <mj-empty-state Title="No runs found" Message="No runs match the selected filters." />
 *
 * <!-- Search/filter produced nothing -->
 * <mj-empty-state Variant="no-results" Title="No icons found" Message="Try a different search term." />
 *
 * <!-- Load failed, retry CTA -->
 * <mj-empty-state Variant="error" Title="Couldn't load permissions" [Message]="error"
 *                 ActionText="Try Again" ActionIcon="fa-solid fa-rotate-right" (Action)="loadData()" />
 *
 * <!-- Invitation to create the first record -->
 * <mj-empty-state Icon="fa-solid fa-key" Title="No API keys yet"
 *                 Message="Generate a key to start calling the API."
 *                 ActionText="Generate Your First Key" ActionIcon="fa-solid fa-plus"
 *                 (Action)="requestCreate()" />
 *
 * <!-- Multiple / bespoke CTAs: project them into the [actions] slot -->
 * <mj-empty-state Title="No pinned items yet" Message="Pin dashboards for quick access.">
 *   <button mjButton variant="primary" (click)="addPin()">Add your first pin</button>
 *   <button mjButton variant="flat" (click)="dismiss()">Don't show again</button>
 * </mj-empty-state>
 * ```
 *
 * For dynamic messages (e.g. "No keys matching X" vs "No keys yet"), compute the
 * string in the parent and bind it to `[Message]`, or project richer body content
 * as default `<ng-content>` (rendered between the message and the actions).
 */
@Component({
  selector: 'mj-empty-state',
  standalone: true,
  imports: [MJButtonDirective],
  template: `
    @if (ResolvedIcon) {
      <i class="mj-empty-state__icon {{ ResolvedIcon }}" aria-hidden="true"></i>
    }
    @if (Title) {
      <h3 class="mj-empty-state__title">{{ Title }}</h3>
    }
    @if (Message) {
      <p class="mj-empty-state__message">{{ Message }}</p>
    }

    <!-- Optional richer body content (feature lists, dynamic text, links) -->
    <ng-content></ng-content>

    <!-- Actions: the built-in single CTA and/or projected [actions] buttons.
         Hidden via :empty when neither is present. -->
    <div class="mj-empty-state__actions">
      @if (ActionText) {
        <button type="button" mjButton [variant]="ActionVariant" (click)="OnAction($event)">
          @if (ActionIcon) {
            <i class="{{ ActionIcon }}" aria-hidden="true"></i>
          }
          {{ ActionText }}
        </button>
      }
      <ng-content select="[actions]"></ng-content>
    </div>
  `,
  styles: [`
    :host {
      --_mj-empty-state-padding: var(--mj-space-12);
      --_mj-empty-state-icon-size: 3rem;
      --_mj-empty-state-icon-gap: var(--mj-space-4);
      --_mj-empty-state-title-font-size: var(--mj-text-lg);
      --_mj-empty-state-title-font-weight: 600;

      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      justify-content: safe center;
      text-align: center;
      box-sizing: border-box;
      padding: var(--mj-empty-state-padding, var(--_mj-empty-state-padding));
      background: var(--mj-empty-state-bg, transparent);
      border: var(--mj-empty-state-border-width, 0) solid var(--mj-empty-state-border, transparent);
      border-radius: var(--mj-empty-state-radius, 0);
      box-shadow: var(--mj-empty-state-shadow, none);
      color: var(--mj-empty-state-text, var(--mj-text-secondary));
    }

    .mj-empty-state__icon {
      font-size: var(--mj-empty-state-icon-size, var(--_mj-empty-state-icon-size));
      line-height: 1;
      margin-bottom: var(--_mj-empty-state-icon-gap);
      color: var(--mj-empty-state-icon-text, var(--mj-text-disabled));
    }

    .mj-empty-state__title {
      margin: 0;
      /* Same chain as Explorer's h3 rule, so the title keeps the app font inside a container that sets its own. */
      font-family: var(
        --mj-empty-state-title-font-family,
        var(--mj-font-family-display, var(--mj-font-family, inherit))
      );
      font-size: var(--mj-empty-state-title-font-size, var(--_mj-empty-state-title-font-size));
      font-weight: var(--mj-empty-state-title-font-weight, var(--_mj-empty-state-title-font-weight));
      color: var(--mj-empty-state-title-text, var(--mj-text-primary));
    }

    .mj-empty-state__message {
      margin: var(--mj-space-2) 0 0;
      font-size: var(--mj-empty-state-message-font-size, var(--mj-text-sm));
      color: var(--mj-empty-state-message-text, var(--mj-text-muted));
      max-width: var(--mj-empty-state-message-max-width, 420px);
    }

    .mj-empty-state__actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: var(--mj-empty-state-actions-gap, var(--mj-space-2));
      margin-top: var(--mj-space-6);
    }
    /* Collapse the actions row entirely when no CTA is rendered (modern browsers
       treat an element containing only Angular's @if comment-anchors as :empty). */
    .mj-empty-state__actions:empty {
      display: none;
    }

    /* ── Sizes ────────────────────────────────────────────────── */
    /* Sizes set private defaults only. Padding is declared once, on :host, so a consumer class that sets padding
       always wins. It used to tie with the size rule, and the stylesheet that loaded later won. */
    :host(.mj-empty-state--inline) {
      --_mj-empty-state-padding: 8px 12px;
      --_mj-empty-state-icon-size: 1.25rem;
      --_mj-empty-state-icon-gap: 4px;
      --_mj-empty-state-title-font-size: var(--mj-text-sm);
      --_mj-empty-state-title-font-weight: 500;
      justify-content: flex-start;
    }

    :host(.mj-empty-state--compact) {
      --_mj-empty-state-padding: var(--mj-space-8);
      --_mj-empty-state-icon-size: 2rem;
      --_mj-empty-state-icon-gap: var(--mj-space-3);
    }

    :host(.mj-empty-state--large) {
      --_mj-empty-state-padding: var(--mj-space-16) var(--mj-space-10);
      --_mj-empty-state-icon-size: 4rem;
    }

    /* ── Alignment ────────────────────────────────────────────── */
    :host(.mj-empty-state--start) {
      align-items: flex-start;
      text-align: start;
    }
    :host(.mj-empty-state--start) .mj-empty-state__actions {
      justify-content: flex-start;
    }

    /* ── Variants (icon tone) ─────────────────────────────────── */
    :host(.mj-empty-state--no-results) .mj-empty-state__icon {
      color: var(--mj-empty-state-icon-text, var(--mj-text-muted));
    }
    :host(.mj-empty-state--success) .mj-empty-state__icon {
      color: var(--mj-status-success);
    }
    :host(.mj-empty-state--warning) .mj-empty-state__icon {
      color: var(--mj-status-warning);
    }
    :host(.mj-empty-state--error) .mj-empty-state__icon {
      color: var(--mj-status-error);
    }
  `]
})
export class MJEmptyStateComponent {
  /**
   * Font Awesome icon class string (e.g. "fa-solid fa-key"). When omitted, a
   * sensible default is chosen from `Variant`. Pass an empty string AND no
   * variant default applies — set this explicitly to "" to render no icon.
   */
  @Input() Icon: string | null = null;

  /** Bold heading line (e.g. "No API keys yet"). */
  @Input() Title: string = '';

  /** Supporting/help text below the title. */
  @Input() Message: string = '';

  /** When set, renders a primary CTA button with this label. */
  @Input() ActionText: string = '';

  /** Optional Font Awesome icon shown inside the CTA button. */
  @Input() ActionIcon: string = '';

  /** mjButton variant for the built-in CTA. Defaults to 'primary'. */
  @Input() ActionVariant: 'primary' | 'secondary' | 'outline' | 'flat' = 'primary';

  /** Visual intent — drives the default icon and icon color. Defaults to 'empty'. */
  @Input() Variant: MJEmptyStateVariant = 'empty';

  /** Density — controls padding and icon size. Defaults to 'default'. */
  @Input() Size: MJEmptyStateSize = 'default';

  /** Horizontal alignment of the content and actions row. Defaults to 'center'. */
  @Input() Align: MJEmptyStateAlign = 'center';

  /**
   * ARIA live-region role on the host. When unset, it defaults from `Variant`:
   * `error` → `'alert'` (assertive), everything else → `'status'` (polite). This
   * makes a dynamically-appearing empty state announce itself to screen readers —
   * the title + message are read together via the role's implicit
   * `aria-live`/`aria-atomic`. (Empty states present at page load are not
   * announced, per the live-region spec, so static placeholders stay quiet.)
   * Pass an explicit role to override, or `''` to opt out of the live region.
   */
  @Input() Role: string | null = null;

  /** Emitted when the built-in CTA button is clicked. */
  @Output() Action = new EventEmitter<MouseEvent>();

  @HostBinding('class.mj-empty-state--inline')
  get IsInline(): boolean { return this.Size === 'inline'; }

  @HostBinding('class.mj-empty-state--compact')
  get IsCompact(): boolean { return this.Size === 'compact'; }

  @HostBinding('class.mj-empty-state--large')
  get IsLarge(): boolean { return this.Size === 'large'; }

  @HostBinding('class.mj-empty-state--start')
  get IsStartAligned(): boolean { return this.Align === 'start'; }

  @HostBinding('class.mj-empty-state--no-results')
  get IsNoResults(): boolean { return this.Variant === 'no-results'; }

  @HostBinding('class.mj-empty-state--success')
  get IsSuccess(): boolean { return this.Variant === 'success'; }

  @HostBinding('class.mj-empty-state--warning')
  get IsWarning(): boolean { return this.Variant === 'warning'; }

  @HostBinding('class.mj-empty-state--error')
  get IsError(): boolean { return this.Variant === 'error'; }

  /**
   * Live-region role applied to the host. Explicit `Role` wins (`''` ⇒ no role);
   * otherwise an error state is an assertive `alert`, everything else a polite `status`.
   */
  @HostBinding('attr.role')
  get HostRole(): string | null {
    if (this.Role != null) {
      return this.Role || null;
    }
    return this.Variant === 'error' ? 'alert' : 'status';
  }

  /**
   * Icon actually rendered: the explicit `Icon` when provided (including ""
   * to suppress the icon), otherwise the per-variant default.
   */
  get ResolvedIcon(): string {
    if (this.Icon != null) {
      return this.Icon;
    }
    return MJEmptyStateComponent.DefaultIconForVariant(this.Variant);
  }

  /** Default Font Awesome icon for each variant. */
  static DefaultIconForVariant(variant: MJEmptyStateVariant): string {
    switch (variant) {
      case 'no-results':
        return 'fa-solid fa-magnifying-glass';
      case 'success':
        return 'fa-solid fa-circle-check';
      case 'warning':
      case 'error':
        return 'fa-solid fa-triangle-exclamation';
      case 'empty':
      default:
        return 'fa-solid fa-inbox';
    }
  }

  OnAction(event: MouseEvent): void {
    this.Action.emit(event);
  }
}
