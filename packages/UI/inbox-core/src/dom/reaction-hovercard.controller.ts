/**
 * L1 Vanilla DOM Controller: `MJInboxReactionHovercardController`.
 * Polished Teams/Outlook-style floating hover card ("Who Reacted") for Unified Inbox message
 * reaction pills. Supports hover intent with smooth open/close delays, keyboard focus & Escape
 * dismissal, viewport-safe clamping with automatic top/bottom flip, "You"-first highlighting,
 * avatar initials + lazy photo hydration, optional timestamps, multi-emoji tab / "All" grouped
 * breakdown, and graceful fallbacks for legacy count-only or ID-only reaction records.
 *
 * Zero framework dependencies; 100% semantic `--mj-*` / `--mj-inbox-*` design tokens.
 */

import {
  BuildReactionHovercardSummary,
  DEFAULT_REACTION_HOVERCARD_MAX_VISIBLE_USERS,
  type ReactionHovercardBucketViewModel,
  type ReactionHovercardReactorViewModel,
  type ReactionHovercardSummaryModel,
  type ReactionHovercardViewerContext,
} from '../engines/reactions.engine.js';
import type { InboxMessageReactionModel } from '../types/inbox-models.js';
import {
  AttachLazyAvatarPhoto,
  ClearEl,
  CreateEl,
  FormatShortTime,
  InboxDomListenerBag,
  ResolveAvatarToneIndex,
} from './dom-helpers.js';

/** Default hover intent open delay (ms) preventing accidental flicker when sweeping across pills. */
export const DEFAULT_REACTION_HOVER_OPEN_DELAY_MS = 160; // smooth pointer hover intent cadence matching modern chat/mail clients

/** Default close grace delay (ms) allowing pointer travel from a reaction pill onto the hover card. */
export const DEFAULT_REACTION_HOVER_CLOSE_DELAY_MS = 180; // allows smooth pointer entry into the floating card without snapping shut

/** Minimum viewport edge padding (px) keeping the floating hover card inside visible bounds. */
const REACTION_HOVERCARD_VIEWPORT_MARGIN_PX = 8; // guarantees hover card never clips off left, right, top, or bottom viewport edges

/** Vertical gap (px) separating the floating hover card from its anchor reaction pill. */
const REACTION_HOVERCARD_ANCHOR_GAP_PX = 8; // clean visual separation between anchor pill and floating card

/** Fallback hover card width (px) used when layout measurements return zero (e.g. jsdom). */
const REACTION_HOVERCARD_FALLBACK_WIDTH_PX = 256; // matches typical rendered card width for deterministic jsdom positioning

/** Fallback hover card height (px) used when layout measurements return zero (e.g. jsdom). */
const REACTION_HOVERCARD_FALLBACK_HEIGHT_PX = 164; // matches typical rendered card height for deterministic jsdom flip math

/** Fallback viewport width (px) used when window dimensions are unavailable (e.g. headless DOM). */
const REACTION_HOVERCARD_FALLBACK_VIEWPORT_WIDTH_PX = 1024; // standard desktop viewport width fallback for clamping math

/** Fallback viewport height (px) used when window dimensions are unavailable (e.g. headless DOM). */
const REACTION_HOVERCARD_FALLBACK_VIEWPORT_HEIGHT_PX = 768; // standard desktop viewport height fallback for clamping math

/** Per-emoji visible reactor limit inside the grouped "All" tab so multi-emoji summaries remain scannable. */
const REACTION_HOVERCARD_ALL_BUCKET_MAX_USERS = 4; // balances grouped overview compactness across several emoji sections

/** Special tab key representing the grouped "All" breakdown across all emojis on a message. */
const ALL_REACTIONS_TAB_KEY = '__all__';

/** Configuration passed into {@link MJInboxReactionHovercardController}. */
export interface InboxReactionHovercardOptions {
  /** Active account ID forwarded to lazy participant avatar resolution. */
  GetAccountID?: () => string | null;
  /** Viewer identity context used to highlight "You" first. */
  GetViewerContext?: () => ReactionHovercardViewerContext;
  /** Optional lazy participant avatar resolver (`accountID, userIdentifier -> dataUrl | null`). */
  ResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  /** Hover open delay in milliseconds (defaults to 160ms; keyboard focus opens immediately). */
  HoverDelayMs?: number;
  /** Close grace delay in milliseconds (defaults to 180ms). */
  CloseDelayMs?: number;
  /** Maximum visible reactor rows per single-emoji view before "+N more" truncation. */
  MaxVisibleUsers?: number;
}

/** Registration descriptor binding one reaction pill (or summary trigger) to the hover card. */
export interface InboxReactionHoverTriggerBinding {
  /** Unique trigger key scoped to message + reaction (e.g. `msgId::like` or `msgId::__all__`). */
  Key: string;
  MessageID: string;
  /** Specific reaction type to highlight first, or `null` to open the grouped "All" breakdown. */
  ReactionType: string | null;
  /** All active reactions on the message (powers multi-emoji tabs & grouped "All" view). */
  AllReactions: ReadonlyArray<InboxMessageReactionModel>;
  /** Visible anchor element used for positioning and ARIA linking. */
  AnchorEl: HTMLElement;
  /** Interactive element receiving hover and keyboard focus events. */
  HoverTargetEl: HTMLElement;
  /** Listener bag owned by the parent render cycle for deterministic cleanup. */
  Listeners: InboxDomListenerBag;
}

/** Viewport geometry calculation result exposed for deterministic positioning verification. */
export interface ReactionHovercardPosition {
  Left: number;
  Top: number;
  Placement: 'top' | 'bottom';
}

/** Pure viewport clamping math preferring above-anchor placement and flipping below when tight. */
export function ComputeReactionHovercardPosition(
  anchorRect: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  cardSize: { width: number; height: number },
  viewport: { width: number; height: number },
): ReactionHovercardPosition {
  const margin = REACTION_HOVERCARD_VIEWPORT_MARGIN_PX;
  const gap = REACTION_HOVERCARD_ANCHOR_GAP_PX;
  const cardW = cardSize.width > 0 ? cardSize.width : REACTION_HOVERCARD_FALLBACK_WIDTH_PX;
  const cardH = cardSize.height > 0 ? cardSize.height : REACTION_HOVERCARD_FALLBACK_HEIGHT_PX;
  const vw = viewport.width > 0 ? viewport.width : REACTION_HOVERCARD_FALLBACK_VIEWPORT_WIDTH_PX;
  const vh = viewport.height > 0 ? viewport.height : REACTION_HOVERCARD_FALLBACK_VIEWPORT_HEIGHT_PX;

  const spaceAbove = anchorRect.top - margin;
  const spaceBelow = vh - anchorRect.bottom - margin;
  const fitsAbove = spaceAbove >= cardH + gap;
  const fitsBelow = spaceBelow >= cardH + gap;
  const placement: 'top' | 'bottom' = fitsAbove || (!fitsBelow && spaceAbove >= spaceBelow) ? 'top' : 'bottom';

  const rawTop = placement === 'top' ? anchorRect.top - cardH - gap : anchorRect.bottom + gap;
  const maxTop = Math.max(margin, vh - cardH - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  const centeredLeft = anchorRect.left + anchorRect.width / 2 - cardW / 2;
  const maxLeft = Math.max(margin, vw - cardW - margin);
  const left = Math.min(Math.max(margin, centeredLeft), maxLeft);

  return {
    Left: Math.round(left),
    Top: Math.round(top),
    Placement: placement,
  };
}

/** Reusable L1 floating reaction hover card ("Who Reacted") controller. */
// mj-ui-layers-allow: mounted internally by MJInboxThreadDetailController inside MJInboxWorkspaceController (hosted in @memberjunction/ng-inbox)
export class MJInboxReactionHovercardController {
  private container: HTMLElement | null = null;
  private cardEl: HTMLElement | null = null;
  private readonly cardListeners = new InboxDomListenerBag();
  private readonly docListeners = new InboxDomListenerBag();
  private readonly triggersByKey = new Map<string, InboxReactionHoverTriggerBinding>();
  private readonly cardDomId = `mj-inbox-reaction-hc-${Math.random().toString(36).slice(2, 9)}`;

  private options: InboxReactionHovercardOptions;
  private activeKey: string | null = null;
  private activeTabKey: string | null = null;
  private activeAnchorEl: HTMLElement | null = null;
  private activeCardIsDialog = false;
  private lastRenderSignature: string | null = null;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingOpenKey: string | null = null;
  private isPointerInsideCard = false;
  private suppressNextFocusOpen = false;
  private isDestroyed = false;

  constructor(options: InboxReactionHovercardOptions = {}) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
  }

  public Update(next: Partial<InboxReactionHovercardOptions>): void {
    this.options = { ...this.options, ...next };
  }

  public GetIsOpen(): boolean {
    return this.activeKey !== null && this.cardEl !== null;
  }

  public GetActiveKey(): string | null {
    return this.activeKey;
  }

  public ClearRegisteredTriggers(): void {
    this.triggersByKey.clear();
  }

  /** Register a reaction pill or summary chip to open this hover card on hover or keyboard focus. */
  public BindTrigger(binding: InboxReactionHoverTriggerBinding): void {
    const key = binding.Key.toLowerCase();
    this.triggersByKey.set(key, binding);

    const { HoverTargetEl: target, Listeners: listeners } = binding;
    const isMultiEmoji = binding.AllReactions.filter((r) => r.Count > 0).length > 1;
    if (isMultiEmoji) {
      binding.AnchorEl.setAttribute('aria-haspopup', 'dialog');
      binding.AnchorEl.setAttribute('aria-expanded', String(this.activeKey === key));
      binding.AnchorEl.setAttribute('aria-keyshortcuts', 'ArrowDown');
    }

    listeners.Add(target, 'mouseenter', () => {
      this.scheduleOpen(key, this.getHoverDelayMs());
    });
    listeners.Add(target, 'mouseleave', () => {
      if (this.pendingOpenKey === key) {
        this.cancelOpenTimer();
      }
      const activeEl = target.ownerDocument.activeElement;
      if (activeEl === target || (activeEl && this.cardEl?.contains(activeEl))) {
        return;
      }
      if (this.activeKey === key) {
        this.scheduleClose();
      }
    });
    listeners.Add(target, 'focus', () => {
      if (this.suppressNextFocusOpen) return;
      this.scheduleOpen(key, 0);
    });
    listeners.Add(target, 'blur', (evt) => {
      const related = (evt as FocusEvent).relatedTarget as Node | null;
      if (related && this.cardEl?.contains(related)) {
        return;
      }
      if (this.pendingOpenKey === key) {
        this.cancelOpenTimer();
      }
      if (this.activeKey === key) {
        this.scheduleClose();
      }
    });
    listeners.Add(target, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Escape' && (this.activeKey === key || this.pendingOpenKey === key)) {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        this.Close(false);
        return;
      }
      // Keyboard access into multi-emoji dialog tablist (M3): ArrowDown moves focus to the selected tab.
      if (keyEvt.key === 'ArrowDown' && this.activeKey === key && this.activeCardIsDialog && this.cardEl) {
        const selectedTab =
          this.cardEl.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]') ??
          this.cardEl.querySelector<HTMLButtonElement>('[role="tab"]');
        if (selectedTab) {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          this.cancelCloseTimer();
          selectedTab.focus();
        }
      }
    });
  }

  /**
   * Reconcile an open hover card after the parent thread detail re-renders (e.g. after an
   * optimistic reaction toggle or background sync update). Avoids tearing down and flickering
   * the card when reaction content is unchanged; updates ARIA/position in place otherwise (M5).
   */
  public ReconcileActiveTrigger(): void {
    if (this.pendingOpenKey && !this.triggersByKey.has(this.pendingOpenKey)) {
      this.cancelOpenTimer();
    }
    if (!this.activeKey) return;
    const binding = this.triggersByKey.get(this.activeKey);
    if (!binding || binding.AllReactions.filter((r) => r.Count > 0).length === 0) {
      this.Close(false);
      return;
    }
    const prevAnchor = this.activeAnchorEl;
    if (prevAnchor && prevAnchor !== binding.AnchorEl) {
      this.clearAnchorAria(prevAnchor);
    }
    this.activeAnchorEl = binding.AnchorEl;

    const summary = this.buildSummaryForBinding(binding);
    const nextSignature = this.computeSummarySignature(binding.MessageID, summary);
    if (this.cardEl && this.lastRenderSignature === nextSignature) {
      this.applyAnchorAria(binding.AnchorEl, summary.ShowTabs);
      this.positionCard(binding.AnchorEl.ownerDocument, this.cardEl, binding.AnchorEl);
      return;
    }

    const doc = this.container?.ownerDocument;
    const activeInCard =
      doc && this.cardEl && doc.activeElement && this.cardEl.contains(doc.activeElement)
        ? (doc.activeElement as HTMLElement).dataset['testid'] ?? null
        : null;
    this.renderCard(binding, true);
    if (activeInCard && this.cardEl) {
      this.cardEl.querySelector<HTMLElement>(`[data-testid="${activeInCard}"]`)?.focus();
    }
  }

  /** Close the hover card immediately and cancel any pending hover timers. */
  public Close(restoreFocus = false): void {
    this.cancelOpenTimer();
    this.cancelCloseTimer();
    this.isPointerInsideCard = false;
    const prevAnchor = this.activeAnchorEl;
    if (prevAnchor) {
      this.clearAnchorAria(prevAnchor);
    }
    this.cardListeners.Clear();
    this.docListeners.Clear();
    if (this.cardEl) {
      this.cardEl.remove();
      this.cardEl = null;
    }
    this.activeKey = null;
    this.activeTabKey = null;
    this.activeAnchorEl = null;
    this.activeCardIsDialog = false;
    this.lastRenderSignature = null;
    if (restoreFocus && prevAnchor && prevAnchor.isConnected) {
      this.suppressNextFocusOpen = true;
      try {
        prevAnchor.focus();
      } finally {
        this.suppressNextFocusOpen = false;
      }
    }
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.Close(false);
    this.triggersByKey.clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private getHoverDelayMs(): number {
    const raw = this.options.HoverDelayMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
      ? raw
      : DEFAULT_REACTION_HOVER_OPEN_DELAY_MS;
  }

  private getCloseDelayMs(): number {
    const raw = this.options.CloseDelayMs;
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
      ? raw
      : DEFAULT_REACTION_HOVER_CLOSE_DELAY_MS;
  }

  private cancelOpenTimer(): void {
    if (this.openTimer !== null) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    this.pendingOpenKey = null;
  }

  private cancelCloseTimer(): void {
    if (this.closeTimer !== null) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private scheduleOpen(key: string, delayMs: number): void {
    if (this.isDestroyed || !this.container) return;
    this.cancelCloseTimer();
    if (this.activeKey === key && this.cardEl) {
      return;
    }
    this.cancelOpenTimer();
    const binding = this.triggersByKey.get(key);
    if (!binding) return;

    // If a card is already open for another pill, transition cleanly without an extra pause.
    const effectiveDelay = this.activeKey !== null ? 0 : delayMs;
    if (effectiveDelay <= 0) {
      this.openForKey(key);
      return;
    }
    this.pendingOpenKey = key;
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      this.pendingOpenKey = null;
      this.openForKey(key);
    }, effectiveDelay);
  }

  private scheduleClose(): void {
    if (this.isDestroyed) return;
    this.cancelCloseTimer();
    const delayMs = this.getCloseDelayMs();
    if (delayMs <= 0) {
      if (!this.isPointerInsideCard) {
        this.Close(false);
      }
      return;
    }
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      if (!this.isPointerInsideCard) {
        this.Close(false);
      }
    }, delayMs);
  }

  private openForKey(key: string): void {
    if (this.isDestroyed || !this.container) return;
    const binding = this.triggersByKey.get(key);
    if (!binding || !binding.AnchorEl.isConnected) return;

    if (this.activeAnchorEl && this.activeAnchorEl !== binding.AnchorEl) {
      this.clearAnchorAria(this.activeAnchorEl);
    }

    this.activeKey = key;
    this.activeAnchorEl = binding.AnchorEl;
    this.activeTabKey = binding.ReactionType === null ? ALL_REACTIONS_TAB_KEY : binding.ReactionType;
    this.renderCard(binding, false);
  }

  private buildSummaryForBinding(binding: InboxReactionHoverTriggerBinding): ReactionHovercardSummaryModel {
    const viewer = this.options.GetViewerContext?.();
    const maxUsers = this.options.MaxVisibleUsers ?? DEFAULT_REACTION_HOVERCARD_MAX_VISIBLE_USERS;
    const requestedReaction =
      this.activeTabKey === ALL_REACTIONS_TAB_KEY ? null : (this.activeTabKey ?? binding.ReactionType);
    return BuildReactionHovercardSummary(binding.AllReactions, requestedReaction, viewer, maxUsers);
  }

  private computeSummarySignature(messageID: string, summary: ReactionHovercardSummaryModel): string {
    return JSON.stringify([
      messageID,
      this.activeTabKey ?? '',
      summary.TotalCount,
      summary.ActiveReactionType ?? '',
      summary.ShowTabs,
      summary.Buckets.map((b) => [
        b.Emoji,
        b.ReactionType,
        b.Count,
        b.ReactedByMe,
        b.FallbackSummary ?? '',
        b.VisibleReactors.map((r) => [
          r.Key,
          r.DisplayName,
          r.SecondaryText ?? '',
          r.IsSelf,
          r.ReactedAt ?? '',
        ]),
      ]),
    ]);
  }

  private applyAnchorAria(anchorEl: HTMLElement, isDialog: boolean): void {
    if (isDialog) {
      if (anchorEl.getAttribute('aria-describedby') === this.cardDomId) {
        anchorEl.removeAttribute('aria-describedby');
      }
      anchorEl.setAttribute('aria-haspopup', 'dialog');
      anchorEl.setAttribute('aria-expanded', 'true');
      anchorEl.setAttribute('aria-controls', this.cardDomId);
    } else {
      anchorEl.setAttribute('aria-describedby', this.cardDomId);
    }
  }

  private clearAnchorAria(anchorEl: HTMLElement): void {
    if (anchorEl.getAttribute('aria-describedby') === this.cardDomId) {
      anchorEl.removeAttribute('aria-describedby');
    }
    if (anchorEl.getAttribute('aria-controls') === this.cardDomId) {
      anchorEl.removeAttribute('aria-controls');
    }
    if (anchorEl.hasAttribute('aria-expanded')) {
      anchorEl.setAttribute('aria-expanded', 'false');
    }
  }

  private renderCard(binding: InboxReactionHoverTriggerBinding, isRefresh = false): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    const summary = this.buildSummaryForBinding(binding);

    if (summary.Buckets.length === 0) {
      this.Close(false);
      return;
    }

    const isAllTab = this.activeTabKey === ALL_REACTIONS_TAB_KEY && summary.ShowTabs;
    const activeBucket = isAllTab
      ? null
      : (summary.Buckets.find((b) => b.ReactionType === summary.ActiveReactionType) ?? summary.Buckets[0]!);

    this.cardListeners.Clear();
    this.docListeners.Clear();
    if (this.cardEl) {
      this.cardEl.remove();
      this.cardEl = null;
    }

    const card = CreateEl(doc, 'div', 'mj-inbox-reaction-hovercard');
    card.id = this.cardDomId;
    card.dataset['testid'] = `inbox-reaction-hovercard-${binding.MessageID}`;
    card.dataset['messageId'] = binding.MessageID;
    card.dataset['activeTab'] = isAllTab ? 'all' : (activeBucket?.ReactionType ?? '');
    if (isRefresh) {
      card.dataset['refresh'] = 'true';
    }
    card.setAttribute('role', summary.ShowTabs ? 'dialog' : 'tooltip');
    card.setAttribute(
      'aria-label',
      isAllTab
        ? `All reactions (${summary.TotalCount})`
        : `${activeBucket!.Label} reactions (${activeBucket!.Count})`,
    );

    card.appendChild(
      summary.ShowTabs
        ? this.buildTabsHeader(doc, summary, isAllTab ? ALL_REACTIONS_TAB_KEY : activeBucket!.ReactionType, binding)
        : this.buildSingleHeader(doc, activeBucket!),
    );
    card.appendChild(
      isAllTab ? this.buildAllBucketsBody(doc, summary) : this.buildSingleBucketBody(doc, activeBucket!),
    );

    this.cardEl = card;
    this.activeCardIsDialog = summary.ShowTabs;
    this.lastRenderSignature = this.computeSummarySignature(binding.MessageID, summary);
    this.container.appendChild(card);
    this.applyAnchorAria(binding.AnchorEl, summary.ShowTabs);

    this.positionCard(doc, card, binding.AnchorEl);
    this.bindCardAndDocumentListeners(doc, card);
  }

  private buildSingleHeader(doc: Document, bucket: ReactionHovercardBucketViewModel): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-header');
    header.dataset['testid'] = 'inbox-reaction-hc-header';

    const titleWrap = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-title-wrap');
    const emojiEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-emoji', bucket.Emoji);
    emojiEl.setAttribute('aria-hidden', 'true');
    const labelEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-label', bucket.Label);
    titleWrap.append(emojiEl, labelEl);

    const countEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-count', String(bucket.Count));
    header.append(titleWrap, countEl);
    return header;
  }

  private buildTabsHeader(
    doc: Document,
    summary: ReactionHovercardSummaryModel,
    selectedKey: string,
    binding: InboxReactionHoverTriggerBinding,
  ): HTMLElement {
    const tablist = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-tabs');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Filter reactions by emoji');
    tablist.dataset['testid'] = 'inbox-reaction-hc-tabs';

    const tabEntries: Array<{ Key: string; Label: string; Emoji?: string; Count: number; TestId: string }> = [
      {
        Key: ALL_REACTIONS_TAB_KEY,
        Label: `All ${summary.TotalCount}`,
        Count: summary.TotalCount,
        TestId: 'inbox-reaction-hc-tab-all',
      },
      ...summary.Buckets.map((b) => ({
        Key: b.ReactionType,
        Label: `${b.Label} (${b.Count})`,
        Emoji: b.Emoji,
        Count: b.Count,
        TestId: `inbox-reaction-hc-tab-${b.ReactionType}`,
      })),
    ];

    for (const entry of tabEntries) {
      tablist.appendChild(this.buildTabButton(doc, entry, entry.Key === selectedKey, binding));
    }

    this.bindTablistKeyboardNavigation(tablist, tabEntries, selectedKey, binding);
    return tablist;
  }

  private buildTabButton(
    doc: Document,
    entry: { Key: string; Label: string; Emoji?: string; Count: number; TestId: string },
    isSelected: boolean,
    binding: InboxReactionHoverTriggerBinding,
  ): HTMLButtonElement {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'mj-inbox-reaction-hc-tab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(isSelected));
    btn.setAttribute('aria-label', entry.Label);
    btn.tabIndex = isSelected ? 0 : -1;
    btn.dataset['selected'] = String(isSelected);
    btn.dataset['tabKey'] = entry.Key;
    btn.dataset['testid'] = entry.TestId;

    if (entry.Emoji) {
      const emojiSpan = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-tab-emoji', entry.Emoji);
      emojiSpan.setAttribute('aria-hidden', 'true');
      const countSpan = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-tab-count', String(entry.Count));
      btn.append(emojiSpan, countSpan);
    } else {
      const textSpan = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-tab-all-label', 'All');
      const countSpan = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-tab-count', String(entry.Count));
      btn.append(textSpan, countSpan);
    }

    this.cardListeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      if (this.activeTabKey === entry.Key) return;
      this.activeTabKey = entry.Key;
      this.renderCard(binding, true);
      const refocused = this.cardEl?.querySelector<HTMLButtonElement>(`[data-testid="${entry.TestId}"]`);
      refocused?.focus();
    });
    return btn;
  }

  private bindTablistKeyboardNavigation(
    tablist: HTMLElement,
    tabEntries: ReadonlyArray<{ Key: string; TestId: string }>,
    selectedKey: string,
    binding: InboxReactionHoverTriggerBinding,
  ): void {
    this.cardListeners.Add(tablist, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(keyEvt.key)) return;
      keyEvt.preventDefault();
      keyEvt.stopPropagation();
      const idx = tabEntries.findIndex((t) => t.Key === selectedKey);
      let nextIdx = idx >= 0 ? idx : 0;
      if (keyEvt.key === 'ArrowRight') nextIdx = (nextIdx + 1) % tabEntries.length;
      else if (keyEvt.key === 'ArrowLeft') nextIdx = (nextIdx - 1 + tabEntries.length) % tabEntries.length;
      else if (keyEvt.key === 'Home') nextIdx = 0;
      else if (keyEvt.key === 'End') nextIdx = tabEntries.length - 1;
      const nextEntry = tabEntries[nextIdx]!;
      this.activeTabKey = nextEntry.Key;
      this.renderCard(binding, true);
      const nextBtn = this.cardEl?.querySelector<HTMLButtonElement>(`[data-testid="${nextEntry.TestId}"]`);
      nextBtn?.focus();
    });
  }

  private buildSingleBucketBody(doc: Document, bucket: ReactionHovercardBucketViewModel): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-body');
    body.setAttribute('role', 'tabpanel');
    body.dataset['testid'] = 'inbox-reaction-hc-body';
    this.appendBucketRows(doc, body, bucket, bucket.VisibleReactors.length);
    return body;
  }

  private buildAllBucketsBody(doc: Document, summary: ReactionHovercardSummaryModel): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-body mj-inbox-reaction-hc-body-grouped');
    body.setAttribute('role', 'tabpanel');
    body.dataset['testid'] = 'inbox-reaction-hc-body';

    for (const bucket of summary.Buckets) {
      const section = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-group');
      section.dataset['testid'] = `inbox-reaction-hc-group-${bucket.ReactionType}`;

      const sectionHead = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-group-head');
      const emojiEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-group-emoji', bucket.Emoji);
      emojiEl.setAttribute('aria-hidden', 'true');
      const labelEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-group-label', bucket.Label);
      const countEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-group-count', String(bucket.Count));
      sectionHead.append(emojiEl, labelEl, countEl);
      section.appendChild(sectionHead);

      const perGroupCap = Math.min(bucket.VisibleReactors.length, REACTION_HOVERCARD_ALL_BUCKET_MAX_USERS);
      this.appendBucketRows(doc, section, bucket, perGroupCap);
      body.appendChild(section);
    }

    return body;
  }

  private appendBucketRows(
    doc: Document,
    container: HTMLElement,
    bucket: ReactionHovercardBucketViewModel,
    visibleCap: number,
  ): void {
    const shown = bucket.VisibleReactors.slice(0, visibleCap);
    if (shown.length > 0) {
      const list = CreateEl(doc, 'ul', 'mj-inbox-reaction-hc-list');
      for (const reactor of shown) {
        list.appendChild(this.buildReactorRow(doc, reactor));
      }
      container.appendChild(list);
    }

    const effectiveOverflow = Math.max(0, bucket.Count - shown.length);
    if (shown.length === 0 && bucket.FallbackSummary) {
      const fallback = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-fallback', bucket.FallbackSummary);
      fallback.dataset['testid'] = 'inbox-reaction-hc-fallback';
      container.appendChild(fallback);
    } else if (effectiveOverflow > 0) {
      const overflowLabel =
        shown.length === bucket.VisibleReactors.length && bucket.FallbackSummary
          ? bucket.FallbackSummary
          : `+${effectiveOverflow} more`;
      const overflow = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-overflow', overflowLabel);
      overflow.dataset['testid'] = 'inbox-reaction-hc-overflow';
      container.appendChild(overflow);
    }
  }

  private buildReactorRow(doc: Document, reactor: ReactionHovercardReactorViewModel): HTMLLIElement {
    const row = CreateEl(doc, 'li', 'mj-inbox-reaction-hc-row');
    row.dataset['testid'] = 'inbox-reaction-hc-row';
    if (reactor.IsSelf) {
      row.dataset['self'] = 'true';
    }

    const avatar = CreateEl(doc, 'div', 'mj-inbox-avatar mj-inbox-reaction-hc-avatar', reactor.Initials);
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(reactor.AvatarToneSeed));
    avatar.setAttribute('aria-hidden', 'true');
    this.hydrateReactorAvatar(avatar, reactor);

    const textCol = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-person');
    const nameRow = CreateEl(doc, 'div', 'mj-inbox-reaction-hc-name-row');
    const nameEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-name', reactor.DisplayName);
    nameRow.appendChild(nameEl);
    if (reactor.IsSelf) {
      const badge = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-self-badge', 'You');
      badge.setAttribute('aria-hidden', 'true');
      // Only show the subtle self badge when the primary name isn't literally "You" to avoid duplication.
      if (reactor.DisplayName.toLowerCase() !== 'you') {
        nameRow.appendChild(badge);
      }
    }
    textCol.appendChild(nameRow);

    if (reactor.SecondaryText) {
      const subEl = CreateEl(doc, 'span', 'mj-inbox-reaction-hc-secondary', reactor.SecondaryText);
      textCol.appendChild(subEl);
    }

    row.append(avatar, textCol);

    if (reactor.ReactedAt) {
      const timeLabel = FormatShortTime(reactor.ReactedAt);
      if (timeLabel) {
        const timeEl = CreateEl(doc, 'time', 'mj-inbox-reaction-hc-time', timeLabel);
        timeEl.setAttribute('datetime', reactor.ReactedAt);
        row.appendChild(timeEl);
      }
    }

    return row;
  }

  private hydrateReactorAvatar(
    avatarEl: HTMLElement,
    reactor: ReactionHovercardReactorViewModel,
  ): void {
    const accountId = this.options.GetAccountID?.() ?? '';
    if (accountId && reactor.AvatarLookupId && this.options.ResolveParticipantAvatar) {
      AttachLazyAvatarPhoto(
        avatarEl,
        accountId,
        reactor.AvatarLookupId,
        this.options.ResolveParticipantAvatar,
        reactor.DisplayName,
      );
    }
  }

  private positionCard(doc: Document, card: HTMLElement, anchorEl: HTMLElement): void {
    const win = doc.defaultView;
    const anchorRect = anchorEl.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const pos = ComputeReactionHovercardPosition(
      anchorRect,
      { width: cardRect.width, height: cardRect.height },
      {
        width: win?.innerWidth ?? REACTION_HOVERCARD_FALLBACK_VIEWPORT_WIDTH_PX,
        height: win?.innerHeight ?? REACTION_HOVERCARD_FALLBACK_VIEWPORT_HEIGHT_PX,
      },
    );
    card.style.left = `${pos.Left}px`;
    card.style.top = `${pos.Top}px`;
    card.dataset['placement'] = pos.Placement;
  }

  private getLiveTriggerEl(): HTMLElement | null {
    if (!this.activeKey) return this.activeAnchorEl;
    return this.triggersByKey.get(this.activeKey)?.HoverTargetEl ?? this.activeAnchorEl;
  }

  private bindCardAndDocumentListeners(doc: Document, card: HTMLElement): void {
    this.cardListeners.Add(card, 'mouseenter', () => {
      this.isPointerInsideCard = true;
      this.cancelCloseTimer();
    });
    this.cardListeners.Add(card, 'mouseleave', () => {
      this.isPointerInsideCard = false;
      this.scheduleClose();
    });
    this.cardListeners.Add(card, 'focusin', () => {
      this.cancelCloseTimer();
    });
    this.cardListeners.Add(card, 'focusout', (evt) => {
      const related = (evt as FocusEvent).relatedTarget as Node | null;
      const liveTrigger = this.getLiveTriggerEl();
      if (related && (card.contains(related) || liveTrigger?.contains(related))) {
        return;
      }
      this.scheduleClose();
    });

    this.docListeners.Add(doc, 'keydown', (evt) => {
      if ((evt as KeyboardEvent).key !== 'Escape') return;
      const liveTrigger = this.getLiveTriggerEl();
      const focusInsideCard = Boolean(doc.activeElement && card.contains(doc.activeElement));
      const focusOnTrigger = Boolean(doc.activeElement && liveTrigger?.contains(doc.activeElement));
      if (focusInsideCard || focusOnTrigger) {
        evt.preventDefault();
        evt.stopPropagation();
      }
      this.Close(focusInsideCard);
    });
    this.docListeners.Add(
      doc,
      'pointerdown',
      (evt) => {
        const target = evt.target as Node | null;
        const liveTrigger = this.getLiveTriggerEl();
        if (target && (card.contains(target) || liveTrigger?.contains(target))) {
          return;
        }
        this.Close(false);
      },
      { capture: true },
    );
    this.docListeners.Add(
      doc,
      'scroll',
      (evt) => {
        const target = evt.target as Node | null;
        if (target && card.contains(target)) {
          return;
        }
        this.Close(false);
      },
      { capture: true },
    );
    if (doc.defaultView) {
      this.docListeners.Add(doc.defaultView, 'resize', () => {
        this.Close(false);
      });
    }
  }
}
