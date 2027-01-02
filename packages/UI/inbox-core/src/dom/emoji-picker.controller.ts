/**
 * L1 Framework-Agnostic Vanilla DOM Controller: `MJInboxEmojiPickerController`.
 * Rich, Teams/Slack-caliber Emoji Picker Popover for Unified Inbox message reactions:
 * - Instant search input filtering by name, shortcode, keywords, or emoji
 * - Recently Used strip (persisted via host callback -> `UserInfoEngine`, NEVER `localStorage`)
 * - 5 curated workplace category tabs (Smileys & People, Gestures, Celebration & Hearts,
 *   Objects & Work, Symbols & Checkmarks) or provider allowlist filtering when restricted
 * - Smart viewport-aware clamping, top/bottom flip, scroll tracking, and live anchor reconciliation
 * - Full keyboard navigation (Arrow keys seamlessly across Recents + Category grid, Tablist arrows,
 *   Enter/Space select, Escape close + focus restore)
 * - 100% `--mj-*` / `--mj-inbox-*` semantic design tokens (Light & Dark mode, zero hardcoded colors)
 */

import {
  FilterRecentEmojis,
  GetEmojiCatalog,
  GetEmojiCatalogByCategory,
  INBOX_EMOJI_CATEGORIES,
  LookupEmojiEntry,
  SearchEmojiCatalog,
  type InboxEmojiCategoryId,
  type InboxEmojiEntry,
} from '../engines/emoji-catalog.engine.js';
import {
  DeriveCanonicalReactionType,
  GetReactionEmojiLabel,
  ReactionEmojisEqual,
} from '../engines/reactions.engine.js';
import type {
  InboxMessageReactionModel,
  InboxReactionCapabilities,
} from '../types/inbox-models.js';
import { ClearEl, CreateEl, InboxDomListenerBag } from './dom-helpers.js';

/** Viewport padding (px) preventing the floating emoji picker from touching screen edges. */
const EMOJI_PICKER_VIEWPORT_MARGIN_PX = 8; // guarantees popover never clips outside visible viewport bounds

/** Vertical spacing (px) separating the floating emoji picker from its anchor trigger button. */
const EMOJI_PICKER_ANCHOR_GAP_PX = 6; // clean visual breathing room between trigger button and popover

/** Fallback picker width (px) when layout measurements are zero (e.g. jsdom). */
const EMOJI_PICKER_FALLBACK_WIDTH_PX = 328; // matches rendered 8-column desktop popover width

/** Fallback picker height (px) when layout measurements are zero (e.g. jsdom). */
const EMOJI_PICKER_FALLBACK_HEIGHT_PX = 368; // matches rendered popover height with search, tabs, grid, and footer

/** Fallback viewport width (px) when window dimensions are unavailable (e.g. headless DOM). */
const EMOJI_PICKER_FALLBACK_VIEWPORT_WIDTH_PX = 1024; // standard desktop viewport width fallback for clamping

/** Fallback viewport height (px) when window dimensions are unavailable (e.g. headless DOM). */
const EMOJI_PICKER_FALLBACK_VIEWPORT_HEIGHT_PX = 768; // standard desktop viewport height fallback for clamping

/** Number of columns in the emoji grid (drives ArrowUp / ArrowDown keyboard navigation). */
const EMOJI_PICKER_GRID_COLUMNS = 8; // 8 compact 34px emoji cells fit cleanly inside 328px popover width

/** Maximum restricted allowlist size rendered directly without category tabs. */
const COMPACT_ALLOWLIST_TAB_THRESHOLD = 12; // small provider allowlists (e.g. 6 emojis) read cleaner without empty tabs

/** Computed fixed-position coordinates and placement for the floating emoji picker. */
export interface EmojiPickerPosition {
  Left: number;
  Top: number;
  Placement: 'top' | 'bottom';
}

/** Options supplied when opening the emoji picker popover for a message. */
export interface InboxEmojiPickerOpenOptions {
  AnchorEl: HTMLElement;
  /** Optional live anchor resolver invoked after parent DOM redraws so focus/positioning never go stale. */
  GetAnchorEl?: () => HTMLElement | null;
  MessageID: string;
  Capabilities: InboxReactionCapabilities;
  CurrentReactions?: ReadonlyArray<InboxMessageReactionModel>;
  RecentEmojis?: ReadonlyArray<string>;
  /** When true, marks the picker busy while a reaction mutation is in flight on this message. */
  IsBusy?: boolean;
  OnSelectEmoji: (emoji: string, reactionType: string, action: 'add' | 'remove') => void;
  OnClose?: (restoreFocus: boolean) => void;
}

/** Options passed into {@link MJInboxEmojiPickerController} (supports popover or standalone inline mode). */
export interface InboxEmojiPickerControllerOptions {
  /** When true, renders inline inside the mounted container without needing an anchor element. */
  InlineMode?: boolean;
  Capabilities?: InboxReactionCapabilities;
  CurrentReactions?: ReadonlyArray<InboxMessageReactionModel>;
  RecentEmojis?: ReadonlyArray<string>;
  MessageID?: string;
  IsBusy?: boolean;
  OnSelectEmoji?: (emoji: string, reactionType: string, action: 'add' | 'remove') => void;
  OnClose?: (restoreFocus: boolean) => void;
}

/**
 * Pure viewport-aware positioning calculator for the floating emoji picker.
 * Prefers opening below the anchor when space permits, flips above when tight at the bottom,
 * and clamps horizontally so the popover NEVER clips off the right or left edge of the viewport.
 */
export function ComputeEmojiPickerPosition(
  anchorRect: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  pickerSize: { width: number; height: number },
  viewport: { width: number; height: number },
): EmojiPickerPosition {
  const margin = EMOJI_PICKER_VIEWPORT_MARGIN_PX;
  const gap = EMOJI_PICKER_ANCHOR_GAP_PX;
  const pickerW = pickerSize.width > 0 ? pickerSize.width : EMOJI_PICKER_FALLBACK_WIDTH_PX;
  const pickerH = pickerSize.height > 0 ? pickerSize.height : EMOJI_PICKER_FALLBACK_HEIGHT_PX;
  const vw = viewport.width > 0 ? viewport.width : EMOJI_PICKER_FALLBACK_VIEWPORT_WIDTH_PX;
  const vh = viewport.height > 0 ? viewport.height : EMOJI_PICKER_FALLBACK_VIEWPORT_HEIGHT_PX;

  const spaceBelow = vh - anchorRect.bottom - margin;
  const spaceAbove = anchorRect.top - margin;
  const fitsBelow = spaceBelow >= pickerH + gap;
  const fitsAbove = spaceAbove >= pickerH + gap;
  const placement: 'top' | 'bottom' =
    fitsBelow || (!fitsAbove && spaceBelow >= spaceAbove) ? 'bottom' : 'top';

  const rawTop = placement === 'bottom' ? anchorRect.bottom + gap : anchorRect.top - pickerH - gap;
  const maxTop = Math.max(margin, vh - pickerH - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  // Align left with anchor if it fits; otherwise align right edge with anchor and clamp inside viewport.
  let rawLeft = anchorRect.left;
  if (rawLeft + pickerW + margin > vw) {
    rawLeft = anchorRect.right - pickerW;
  }
  const maxLeft = Math.max(margin, vw - pickerW - margin);
  const left = Math.min(Math.max(margin, rawLeft), maxLeft);

  return {
    Left: Math.round(left),
    Top: Math.round(top),
    Placement: placement,
  };
}

/** Reusable L1 Vanilla DOM Emoji Picker Popover controller (mounted by L1A Angular wrapper & Thread Detail). */
export class MJInboxEmojiPickerController {
  private container: HTMLElement | null = null;
  private popoverEl: HTMLElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private tabsEl: HTMLElement | null = null;
  private previewEmojiEl: HTMLElement | null = null;
  private previewNameEl: HTMLElement | null = null;
  private previewShortcodeEl: HTMLElement | null = null;

  private readonly popoverListeners = new InboxDomListenerBag();
  private readonly bodyListeners = new InboxDomListenerBag();
  private readonly docListeners = new InboxDomListenerBag();

  private options: InboxEmojiPickerControllerOptions;
  private activeOpen: InboxEmojiPickerOpenOptions | null = null;
  private searchQuery = '';
  private activeCategory: InboxEmojiCategoryId = 'smileys';
  private isDestroyed = false;

  constructor(options: InboxEmojiPickerControllerOptions = {}) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    if (this.options.InlineMode) {
      this.renderInline();
    }
  }

  public Update(next: Partial<InboxEmojiPickerControllerOptions>): void {
    const prevInline = Boolean(this.options.InlineMode);
    this.options = { ...this.options, ...next };
    const nextInline = Boolean(this.options.InlineMode);

    if (prevInline && !nextInline) {
      // Transitioning from inline mode to popover mode clears inline DOM and listeners cleanly.
      this.teardownDom();
      return;
    }

    if (this.activeOpen) {
      if (next.RecentEmojis !== undefined) {
        this.activeOpen = { ...this.activeOpen, RecentEmojis: next.RecentEmojis };
      }
      if (next.CurrentReactions !== undefined) {
        this.activeOpen = { ...this.activeOpen, CurrentReactions: next.CurrentReactions };
      }
      if (next.IsBusy !== undefined) {
        this.activeOpen = { ...this.activeOpen, IsBusy: next.IsBusy };
      }
    }

    if (nextInline && this.container) {
      if (!this.popoverEl) {
        this.renderInline();
      } else {
        // Update tabs, busy state, and body in place without tearing down the search input (preserves focus).
        this.syncBusyAttribute();
        this.renderCategoryTabs();
        this.renderBodyContent();
      }
    } else if (this.popoverEl && this.activeOpen) {
      this.syncBusyAttribute();
      this.renderCategoryTabs();
      this.renderBodyContent();
    }
  }

  public IsOpen(): boolean {
    return this.popoverEl !== null && (this.activeOpen !== null || Boolean(this.options.InlineMode));
  }

  public GetActiveMessageID(): string | null {
    return this.activeOpen?.MessageID ?? this.options.MessageID ?? null;
  }

  public GetSearchQuery(): string {
    return this.searchQuery;
  }

  public GetActiveCategory(): InboxEmojiCategoryId {
    return this.activeCategory;
  }

  /** Open the floating emoji picker popover anchored to `openOptions.AnchorEl`. */
  public Open(openOptions: InboxEmojiPickerOpenOptions): void {
    if (this.isDestroyed || !this.container) return;
    if (!openOptions.Capabilities.Supported) return;

    if (this.activeOpen || this.popoverEl) {
      // Suppress emitting OnClose if replacing an open session via direct Open() re-invocation.
      const prevAnchor = this.resolveLiveAnchorEl();
      if (prevAnchor) {
        prevAnchor.setAttribute('aria-expanded', 'false');
      }
      this.activeOpen = null;
      this.teardownDom();
    }
    this.activeOpen = { ...openOptions };
    this.searchQuery = '';
    this.activeCategory = this.resolveInitialCategory(openOptions.Capabilities.AllowedEmojis);
    this.renderPopover(openOptions);
  }

  /**
   * Reconcile an open popover after parent DOM redraws (e.g. unread auto-mark-read, reaction save,
   * or live sync). Refreshes reactions/busy state/recents and repositions against the live anchor
   * element without losing search input focus; closes cleanly if the anchor is no longer in the DOM.
   */
  public Reconcile(updates?: {
    Capabilities?: InboxReactionCapabilities;
    CurrentReactions?: ReadonlyArray<InboxMessageReactionModel>;
    RecentEmojis?: ReadonlyArray<string>;
    IsBusy?: boolean;
  }): void {
    if (this.isDestroyed || !this.activeOpen || !this.popoverEl) return;
    const liveAnchor = this.resolveLiveAnchorEl();
    if (!liveAnchor || !liveAnchor.isConnected) {
      this.Close(false);
      return;
    }

    this.activeOpen = {
      ...this.activeOpen,
      AnchorEl: liveAnchor,
      ...(updates?.Capabilities !== undefined ? { Capabilities: updates.Capabilities } : {}),
      ...(updates?.CurrentReactions !== undefined ? { CurrentReactions: updates.CurrentReactions } : {}),
      ...(updates?.RecentEmojis !== undefined ? { RecentEmojis: updates.RecentEmojis } : {}),
      ...(updates?.IsBusy !== undefined ? { IsBusy: updates.IsBusy } : {}),
    };

    liveAnchor.setAttribute('aria-expanded', 'true');
    this.syncBusyAttribute();
    this.renderCategoryTabs();
    this.renderBodyContent();
    this.positionPopover(this.popoverEl.ownerDocument, this.popoverEl, liveAnchor);
  }

  /** Close the floating emoji picker popover and optionally restore keyboard focus to its trigger. */
  public Close(restoreFocus = false): void {
    const prev = this.activeOpen;
    const liveAnchor = this.resolveLiveAnchorEl();
    this.activeOpen = null;
    this.searchQuery = '';
    this.teardownDom();

    if (liveAnchor) {
      liveAnchor.setAttribute('aria-expanded', 'false');
    } else if (prev?.AnchorEl) {
      prev.AnchorEl.setAttribute('aria-expanded', 'false');
    }

    prev?.OnClose?.(restoreFocus);

    if (restoreFocus) {
      const targetAnchor = prev?.GetAnchorEl?.() ?? liveAnchor ?? prev?.AnchorEl ?? null;
      if (targetAnchor && targetAnchor.isConnected) {
        targetAnchor.focus({ preventScroll: true });
      }
    }
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.Close(false);
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private teardownDom(): void {
    this.popoverListeners.Clear();
    this.bodyListeners.Clear();
    this.docListeners.Clear();
    if (this.popoverEl) {
      this.popoverEl.remove();
      this.popoverEl = null;
    }
    this.searchInputEl = null;
    this.bodyEl = null;
    this.tabsEl = null;
    this.previewEmojiEl = null;
    this.previewNameEl = null;
    this.previewShortcodeEl = null;
  }

  private resolveLiveAnchorEl(): HTMLElement | null {
    if (!this.activeOpen) return null;
    const resolved = this.activeOpen.GetAnchorEl?.();
    if (resolved && resolved.isConnected) {
      return resolved;
    }
    return this.activeOpen.AnchorEl.isConnected ? this.activeOpen.AnchorEl : null;
  }

  private getEffectiveCapabilities(): InboxReactionCapabilities {
    return (
      this.activeOpen?.Capabilities ??
      this.options.Capabilities ?? {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        SupportsRemove: true,
      }
    );
  }

  private getEffectiveReactions(): ReadonlyArray<InboxMessageReactionModel> {
    return this.activeOpen?.CurrentReactions ?? this.options.CurrentReactions ?? [];
  }

  private getEffectiveRecentEmojis(): ReadonlyArray<string> {
    return this.activeOpen?.RecentEmojis ?? this.options.RecentEmojis ?? [];
  }

  private getEffectiveMessageID(): string {
    return this.activeOpen?.MessageID ?? this.options.MessageID ?? 'picker';
  }

  private isBusy(): boolean {
    return Boolean(this.activeOpen?.IsBusy ?? this.options.IsBusy);
  }

  private syncBusyAttribute(): void {
    if (!this.popoverEl) return;
    const busy = this.isBusy();
    this.popoverEl.dataset['busy'] = String(busy);
    this.popoverEl.setAttribute('aria-busy', String(busy));
    if (busy && this.previewNameEl && this.previewEmojiEl && this.previewShortcodeEl) {
      this.previewEmojiEl.textContent = '⏳';
      this.previewNameEl.textContent = 'Saving reaction...';
      this.previewShortcodeEl.textContent = '';
    }
  }

  private resolveInitialCategory(allowedEmojis: ReadonlyArray<string> | null): InboxEmojiCategoryId {
    if (!Array.isArray(allowedEmojis)) {
      return 'smileys';
    }
    for (const cat of INBOX_EMOJI_CATEGORIES) {
      if (GetEmojiCatalogByCategory(cat.Key, allowedEmojis).length > 0) {
        return cat.Key;
      }
    }
    return 'smileys';
  }

  private shouldShowCategoryTabs(caps: InboxReactionCapabilities): boolean {
    if (this.searchQuery.trim().length > 0) {
      return false;
    }
    if (Array.isArray(caps.AllowedEmojis) && caps.AllowedEmojis.length <= COMPACT_ALLOWLIST_TAB_THRESHOLD) {
      return false;
    }
    return true;
  }

  private renderInline(): void {
    if (!this.container) return;
    this.teardownDom();
    ClearEl(this.container);
    const caps = this.getEffectiveCapabilities();
    if (!caps.Supported) return;
    const panel = this.buildPickerDom(this.container.ownerDocument, true);
    this.popoverEl = panel;
    this.container.appendChild(panel);
    this.syncBusyAttribute();
    this.renderBodyContent();
  }

  private renderPopover(openOptions: InboxEmojiPickerOpenOptions): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    const panel = this.buildPickerDom(doc, false);
    this.popoverEl = panel;
    this.container.appendChild(panel);
    this.syncBusyAttribute();
    this.renderBodyContent();

    const liveAnchor = this.resolveLiveAnchorEl() ?? openOptions.AnchorEl;
    liveAnchor.setAttribute('aria-expanded', 'true');
    this.positionPopover(doc, panel, liveAnchor);
    this.bindGlobalDismissListeners(doc, panel);

    // Focus search input cleanly for immediate keyboard typing.
    if (this.searchInputEl && this.searchInputEl.isConnected) {
      this.searchInputEl.focus({ preventScroll: true });
    }
  }

  private buildPickerDom(doc: Document, isInline: boolean): HTMLElement {
    const messageId = this.getEffectiveMessageID();
    const panel = CreateEl(
      doc,
      'div',
      isInline ? 'mj-inbox-emoji-picker mj-inbox-emoji-picker-inline' : 'mj-inbox-emoji-picker',
    );
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Choose a reaction');
    panel.dataset['testid'] = 'inbox-emoji-picker';
    panel.dataset['messageId'] = messageId;

    // Prevent clicks inside the picker from bubbling into document outside-click handler,
    // while still allowing capture-phase listeners on the reader pane to record detail interaction.
    this.popoverListeners.Add(panel, 'click', (evt) => {
      evt.stopPropagation();
    });

    panel.appendChild(this.buildSearchHeader(doc));

    const tabs = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Emoji categories');
    tabs.dataset['testid'] = 'inbox-emoji-picker-tabs';
    this.tabsEl = tabs;
    panel.appendChild(tabs);

    const body = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-body');
    body.dataset['testid'] = 'inbox-emoji-picker-body';
    this.bodyEl = body;
    panel.appendChild(body);

    panel.appendChild(this.buildPreviewFooter(doc));
    this.renderCategoryTabs();

    return panel;
  }

  private buildSearchHeader(doc: Document): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-search-wrap');
    const searchIcon = CreateEl(doc, 'i', 'fa-solid fa-magnifying-glass mj-inbox-emoji-picker-search-icon');
    searchIcon.setAttribute('aria-hidden', 'true');

    const input = doc.createElement('input');
    input.type = 'search';
    input.className = 'mj-inbox-emoji-picker-search';
    input.placeholder = 'Search emojis...';
    input.value = this.searchQuery;
    input.setAttribute('aria-label', 'Search emojis');
    input.dataset['testid'] = 'inbox-emoji-picker-search';
    this.searchInputEl = input;

    const clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'mj-inbox-emoji-picker-search-clear';
    clearBtn.setAttribute('aria-label', 'Clear emoji search');
    clearBtn.dataset['testid'] = 'inbox-emoji-picker-search-clear';
    clearBtn.hidden = this.searchQuery.length === 0;
    const clearIcon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
    clearIcon.setAttribute('aria-hidden', 'true');
    clearBtn.appendChild(clearIcon);

    this.popoverListeners.Add(input, 'input', () => {
      this.searchQuery = input.value;
      clearBtn.hidden = this.searchQuery.length === 0;
      this.renderCategoryTabs();
      this.renderBodyContent();
    });

    this.popoverListeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Escape') {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        if (this.searchQuery.length > 0) {
          this.searchQuery = '';
          input.value = '';
          clearBtn.hidden = true;
          this.renderCategoryTabs();
          this.renderBodyContent();
        } else if (!this.options.InlineMode) {
          this.Close(true);
        }
      } else if (keyEvt.key === 'ArrowDown') {
        const firstBtn = this.bodyEl?.querySelector<HTMLButtonElement>('.mj-inbox-emoji-picker-btn:not(:disabled)');
        if (firstBtn) {
          keyEvt.preventDefault();
          firstBtn.focus();
        }
      }
    });

    this.popoverListeners.Add(clearBtn, 'click', (evt) => {
      evt.stopPropagation();
      this.searchQuery = '';
      input.value = '';
      clearBtn.hidden = true;
      this.renderCategoryTabs();
      this.renderBodyContent();
      input.focus();
    });

    wrap.append(searchIcon, input, clearBtn);
    return wrap;
  }

  private renderCategoryTabs(): void {
    if (!this.tabsEl) return;
    const doc = this.tabsEl.ownerDocument;
    const caps = this.getEffectiveCapabilities();
    const showTabs = this.shouldShowCategoryTabs(caps);
    this.tabsEl.hidden = !showTabs;
    ClearEl(this.tabsEl);
    if (!showTabs) return;

    const visibleCategories = INBOX_EMOJI_CATEGORIES.filter(
      (cat) => GetEmojiCatalogByCategory(cat.Key, caps.AllowedEmojis).length > 0,
    );
    if (visibleCategories.length === 0) {
      this.tabsEl.hidden = true;
      return;
    }
    if (!visibleCategories.some((c) => c.Key === this.activeCategory)) {
      this.activeCategory = visibleCategories[0]!.Key;
    }

    for (const cat of visibleCategories) {
      const isSelected = cat.Key === this.activeCategory;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'mj-inbox-emoji-picker-tab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(isSelected));
      btn.setAttribute('aria-label', cat.Label);
      btn.title = cat.Label;
      btn.tabIndex = isSelected ? 0 : -1;
      btn.dataset['selected'] = String(isSelected);
      btn.dataset['category'] = cat.Key;
      btn.dataset['testid'] = `inbox-emoji-cat-${cat.Key}`;

      const icon = CreateEl(doc, 'i', cat.IconClass);
      icon.setAttribute('aria-hidden', 'true');
      btn.appendChild(icon);

      this.popoverListeners.Add(btn, 'click', (evt) => {
        evt.stopPropagation();
        if (this.activeCategory === cat.Key) return;
        this.activeCategory = cat.Key;
        this.renderCategoryTabs();
        this.renderBodyContent();
        this.tabsEl?.querySelector<HTMLButtonElement>(`[data-testid="inbox-emoji-cat-${cat.Key}"]`)?.focus();
      });

      this.popoverListeners.Add(btn, 'keydown', (evt) => {
        const keyEvt = evt as KeyboardEvent;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(keyEvt.key)) return;
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        const idx = visibleCategories.findIndex((c) => c.Key === this.activeCategory);
        let nextIdx = idx >= 0 ? idx : 0;
        if (keyEvt.key === 'ArrowRight') nextIdx = (nextIdx + 1) % visibleCategories.length;
        else if (keyEvt.key === 'ArrowLeft')
          nextIdx = (nextIdx - 1 + visibleCategories.length) % visibleCategories.length;
        else if (keyEvt.key === 'Home') nextIdx = 0;
        else if (keyEvt.key === 'End') nextIdx = visibleCategories.length - 1;
        const nextCat = visibleCategories[nextIdx]!;
        this.activeCategory = nextCat.Key;
        this.renderCategoryTabs();
        this.renderBodyContent();
        this.tabsEl?.querySelector<HTMLButtonElement>(`[data-testid="inbox-emoji-cat-${nextCat.Key}"]`)?.focus();
      });

      this.tabsEl.appendChild(btn);
    }
  }

  private renderBodyContent(): void {
    if (!this.bodyEl) return;
    const doc = this.bodyEl.ownerDocument;
    this.bodyListeners.Clear();
    ClearEl(this.bodyEl);

    const caps = this.getEffectiveCapabilities();
    const trimmedQuery = this.searchQuery.trim();

    if (trimmedQuery.length > 0) {
      const results = SearchEmojiCatalog(trimmedQuery, caps.AllowedEmojis);
      if (results.length === 0) {
        const empty = CreateEl(
          doc,
          'div',
          'mj-inbox-emoji-picker-empty',
          `No emojis found for "${trimmedQuery}"`,
        );
        empty.dataset['testid'] = 'inbox-emoji-picker-empty';
        this.bodyEl.appendChild(empty);
        if (!this.isBusy()) this.setPreviewEntry(null);
        return;
      }
      this.appendEmojiSection(
        doc,
        `Search results (${results.length})`,
        results,
        'inbox-emoji-picker-search-results',
        'search',
      );
      if (!this.isBusy()) this.setPreviewEntry(results[0] ?? null);
      return;
    }

    // Recently Used strip (filtered against restricted provider allowlist)
    const filteredRecents = FilterRecentEmojis(this.getEffectiveRecentEmojis(), caps.AllowedEmojis);
    if (filteredRecents.length > 0) {
      const recentEntries: InboxEmojiEntry[] = filteredRecents.map((emoji) => {
        const known = LookupEmojiEntry(emoji);
        return (
          known ?? {
            Emoji: emoji,
            Name: GetReactionEmojiLabel(emoji),
            Shortcode: emoji,
            Keywords: [],
            Category: 'symbols',
          }
        );
      });
      this.appendEmojiSection(
        doc,
        'Recently used',
        recentEntries,
        'inbox-emoji-picker-recents-section',
        'recent',
      );
    }

    // Main emoji section: compact allowlist or selected category
    const showTabs = this.shouldShowCategoryTabs(caps);
    const entries = showTabs
      ? GetEmojiCatalogByCategory(this.activeCategory, caps.AllowedEmojis)
      : GetEmojiCatalog(caps.AllowedEmojis);
    const activeCatMeta = INBOX_EMOJI_CATEGORIES.find((c) => c.Key === this.activeCategory);
    const heading = showTabs ? (activeCatMeta?.Label ?? 'Reactions') : 'Available reactions';
    this.appendEmojiSection(
      doc,
      heading,
      entries,
      'inbox-emoji-picker-category-section',
      'catalog',
    );
    if (!this.isBusy()) this.setPreviewEntry(entries[0] ?? null);
  }

  private appendEmojiSection(
    doc: Document,
    title: string,
    entries: ReadonlyArray<InboxEmojiEntry>,
    sectionTestId: string,
    prefix: 'recent' | 'catalog' | 'search',
  ): void {
    if (!this.bodyEl || entries.length === 0) return;
    const section = CreateEl(doc, 'section', 'mj-inbox-emoji-picker-section');
    section.dataset['testid'] = sectionTestId;

    const heading = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-section-title', title);
    const grid = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', title);

    const caps = this.getEffectiveCapabilities();
    const reactions = this.getEffectiveReactions();
    const canRemove = caps.SupportsRemove !== false;
    const busy = this.isBusy();

    for (const entry of entries) {
      const existing = reactions.find((r) => ReactionEmojisEqual(r.Emoji, entry.Emoji));
      const alreadyMine = Boolean(existing?.ReactedByMe);
      const reactionType =
        existing?.ReactionType?.trim() || DeriveCanonicalReactionType(entry.Emoji) || entry.Emoji;

      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'mj-inbox-emoji-picker-btn';
      btn.textContent = entry.Emoji;
      btn.dataset['emoji'] = entry.Emoji;
      btn.dataset['shortcode'] = entry.Shortcode;
      btn.dataset['reacted'] = String(alreadyMine);
      btn.dataset['testid'] =
        prefix === 'recent'
          ? `inbox-emoji-recent-${entry.Shortcode}`
          : `inbox-emoji-opt-${entry.Shortcode}`;
      btn.setAttribute('aria-pressed', String(alreadyMine));

      if (busy) {
        btn.disabled = true;
        btn.title = 'Saving reaction...';
        btn.setAttribute('aria-label', `${entry.Name} (saving reaction)`);
      } else if (alreadyMine && !canRemove) {
        btn.disabled = true;
        btn.title = `${entry.Name} (cannot remove on this provider)`;
        btn.setAttribute('aria-label', btn.title);
      } else {
        const hint =
          caps.MaxPerMessagePerUser === 1 && !alreadyMine ? ' (replaces current reaction)' : '';
        btn.title = alreadyMine ? `Remove ${entry.Name}` : `${entry.Name}${hint}`;
        btn.setAttribute('aria-label', alreadyMine ? `Remove ${entry.Name}` : `React with ${entry.Name}${hint}`);
        this.bodyListeners.Add(btn, 'click', (evt) => {
          evt.stopPropagation();
          this.handleSelectEmoji(entry.Emoji, reactionType, alreadyMine ? 'remove' : 'add');
        });
      }

      this.bodyListeners.Add(btn, 'mouseenter', () => {
        if (!this.isBusy()) this.setPreviewEntry(entry);
      });
      this.bodyListeners.Add(btn, 'focus', () => {
        if (!this.isBusy()) this.setPreviewEntry(entry);
      });
      this.bodyListeners.Add(btn, 'keydown', (evt) => {
        this.handleGridKeydown(evt as KeyboardEvent, btn);
      });

      grid.appendChild(btn);
    }

    section.append(heading, grid);
    this.bodyEl.appendChild(section);
  }

  private handleGridKeydown(evt: KeyboardEvent, currentBtn: HTMLButtonElement): void {
    if (evt.key === 'Escape' && !this.options.InlineMode) {
      evt.preventDefault();
      evt.stopPropagation();
      this.Close(true);
      return;
    }
    if (!this.bodyEl) return;
    const allButtons = Array.from(
      this.bodyEl.querySelectorAll<HTMLButtonElement>('.mj-inbox-emoji-picker-btn:not(:disabled)'),
    );
    const index = allButtons.indexOf(currentBtn);
    if (index < 0) return;

    let nextIdx = -1;
    if (evt.key === 'ArrowRight') nextIdx = Math.min(allButtons.length - 1, index + 1);
    else if (evt.key === 'ArrowLeft') nextIdx = Math.max(0, index - 1);
    else if (evt.key === 'ArrowDown') {
      nextIdx = Math.min(allButtons.length - 1, index + EMOJI_PICKER_GRID_COLUMNS);
    } else if (evt.key === 'ArrowUp') {
      if (index - EMOJI_PICKER_GRID_COLUMNS < 0 && this.searchInputEl) {
        evt.preventDefault();
        this.searchInputEl.focus();
        return;
      }
      nextIdx = Math.max(0, index - EMOJI_PICKER_GRID_COLUMNS);
    }
    if (nextIdx >= 0 && nextIdx !== index) {
      evt.preventDefault();
      allButtons[nextIdx]?.focus();
    }
  }

  private handleSelectEmoji(emoji: string, reactionType: string, action: 'add' | 'remove'): void {
    if (this.isBusy()) return;
    const callback = this.activeOpen?.OnSelectEmoji ?? this.options.OnSelectEmoji;
    const isPopover = !this.options.InlineMode;
    if (isPopover) {
      this.Close(true);
    }
    callback?.(emoji, reactionType, action);
  }

  private buildPreviewFooter(doc: Document): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-footer');
    footer.dataset['testid'] = 'inbox-emoji-picker-footer';
    const emojiEl = CreateEl(doc, 'span', 'mj-inbox-emoji-picker-preview-emoji', '😀');
    emojiEl.setAttribute('aria-hidden', 'true');
    const metaWrap = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-preview-meta');
    const nameEl = CreateEl(doc, 'span', 'mj-inbox-emoji-picker-preview-name', 'Pick a reaction');
    const shortcodeEl = CreateEl(doc, 'span', 'mj-inbox-emoji-picker-preview-code', '');
    metaWrap.append(nameEl, shortcodeEl);
    footer.append(emojiEl, metaWrap);

    this.previewEmojiEl = emojiEl;
    this.previewNameEl = nameEl;
    this.previewShortcodeEl = shortcodeEl;
    return footer;
  }

  private setPreviewEntry(entry: InboxEmojiEntry | null): void {
    if (!this.previewEmojiEl || !this.previewNameEl || !this.previewShortcodeEl) return;
    if (!entry) {
      this.previewEmojiEl.textContent = '✨';
      this.previewNameEl.textContent = 'Pick a reaction';
      this.previewShortcodeEl.textContent = '';
      return;
    }
    this.previewEmojiEl.textContent = entry.Emoji;
    this.previewNameEl.textContent = entry.Name;
    this.previewShortcodeEl.textContent =
      entry.Shortcode && entry.Shortcode !== entry.Emoji ? `:${entry.Shortcode}:` : '';
  }

  private positionPopover(doc: Document, panel: HTMLElement, anchorEl: HTMLElement): void {
    const win = doc.defaultView;
    const anchorRect = anchorEl.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const pos = ComputeEmojiPickerPosition(
      anchorRect,
      { width: panelRect.width, height: panelRect.height },
      {
        width: win?.innerWidth ?? EMOJI_PICKER_FALLBACK_VIEWPORT_WIDTH_PX,
        height: win?.innerHeight ?? EMOJI_PICKER_FALLBACK_VIEWPORT_HEIGHT_PX,
      },
    );
    panel.style.left = `${pos.Left}px`;
    panel.style.top = `${pos.Top}px`;
    panel.dataset['placement'] = pos.Placement;
  }

  private bindGlobalDismissListeners(doc: Document, panel: HTMLElement): void {
    const handleOutsideEvent = (evt: Event): void => {
      const target = evt.target as Node | null;
      if (!target) return;
      const liveAnchor = this.resolveLiveAnchorEl();
      if (panel.contains(target) || (liveAnchor && liveAnchor.contains(target))) return;
      this.Close(false);
    };

    this.docListeners.Add(doc, 'pointerdown', handleOutsideEvent);
    this.docListeners.Add(doc, 'click', handleOutsideEvent);
    this.docListeners.Add(doc, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Escape') {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        this.Close(true);
      }
    });

    // Reposition smoothly on ancestor scroll (e.g. reader pane scroll); ignore scrolls inside the picker itself.
    this.docListeners.Add(
      doc,
      'scroll',
      (evt) => {
        const target = evt.target as Node | null;
        if (target && panel.contains(target)) return;
        const liveAnchor = this.resolveLiveAnchorEl();
        if (!liveAnchor) {
          this.Close(false);
          return;
        }
        const rect = liveAnchor.getBoundingClientRect();
        const vh = doc.defaultView?.innerHeight ?? EMOJI_PICKER_FALLBACK_VIEWPORT_HEIGHT_PX;
        if ((rect.width > 0 || rect.height > 0) && (rect.bottom < 0 || rect.top > vh)) {
          this.Close(false);
          return;
        }
        this.positionPopover(doc, panel, liveAnchor);
      },
      { capture: true, passive: true },
    );

    const win = doc.defaultView;
    if (win) {
      this.docListeners.Add(win, 'resize', () => {
        const liveAnchor = this.resolveLiveAnchorEl();
        if (this.popoverEl && liveAnchor) {
          this.positionPopover(doc, this.popoverEl, liveAnchor);
        } else {
          this.Close(false);
        }
      });
    }
  }
}
