/**
 * L1 Vanilla DOM Controller #1: `MJInboxThreadListController`.
 * Renders the middle stream pane: header, Unread/Density toggles, active filter bar, and thread rows.
 */

import {
  IsChatConversationModel,
  ResolveThreadCapabilities,
} from '../engines/channel-capabilities.engine.js';
import { CoalesceInboxConnectedRecords, CollectInboxRecordLinks } from '../engines/connected-records.engine.js';
import { ComputeInboxThreadRowFingerprint } from '../engines/fingerprint.engine.js';
import {
  FormatCompactMeetingPreview,
  FormatMeetingStatusPill,
} from '../engines/meeting-invite.engine.js';
import {
  DecideSurface,
  DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  INBOX_VIEW_LABELS,
  ResolveThreadAttachmentCount,
  ResolveThreadPreviewAttribution,
} from '../engines/stream-state.engine.js';
import {
  AfterThreadSelectEventArgs,
  BeforeThreadSelectEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxChannelTypeModel,
  InboxDensity,
  InboxMeetingInviteModel,
  InboxThreadModel,
  InboxViewKey,
} from '../types/inbox-models.js';
import {
  BuildThreadAvatarElement,
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateVendorChannelIcon,
  FormatFriendlyThreadSourceLabel,
  FormatShortTime,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveVendorIconKind,
} from './dom-helpers.js';

const MAX_UNREAD_PILL_DISPLAY_COUNT = 99; // standard compact badge ceiling ("99+") for thread list unread pills
const INFINITE_SCROLL_ROOT_MARGIN = '240px 0px'; // trigger seamless append ~3 rows before reaching the scroll bottom
const DEEPLINK_HIGHLIGHT_DURATION_MS = 2200; // transient highlight pulse duration after deep-link auto-scroll
const LEGACY_TEAMS_PREFIX_RE = /^Teams:\s*/i;

function normalizeConversationGroupTitle(subject: string | null | undefined): string {
  const trimmed = (subject ?? '').trim();
  if (!trimmed || trimmed === '(No subject)') return '';
  return trimmed.replace(LEGACY_TEAMS_PREFIX_RE, '').trim();
}

function isMultiPartyConversationThread(
  thread: InboxThreadModel,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): boolean {
  const caps = ResolveThreadCapabilities(thread, channelTypes);
  if (!IsChatConversationModel(caps)) return false;
  const title = normalizeConversationGroupTitle(thread.Subject);
  if (!title) return false;
  const nonSelfCount = thread.Participants.filter((pt) => !pt.IsSelf && (pt.Name || pt.Address || pt.ExternalUserID)).length;
  const senderLower = (thread.SenderName ?? '').trim().toLowerCase();
  const titleDiffersFromSender = senderLower.length === 0 || title.toLowerCase() !== senderLower;
  return nonSelfCount > 1 || thread.Participants.length > 2 || titleDiffersFromSender;
}

function resolveThreadUnreadPillCount(thread: InboxThreadModel): number {
  if (thread.IsRead) return 0;
  if (typeof thread.UnreadCount === 'number' && Number.isFinite(thread.UnreadCount) && thread.UnreadCount > 0) {
    return Math.floor(thread.UnreadCount);
  }
  return 1;
}

function formatUnreadPillLabel(count: number): string {
  return count > MAX_UNREAD_PILL_DISPLAY_COUNT ? `${MAX_UNREAD_PILL_DISPLAY_COUNT}+` : String(count);
}

/** Configuration passed into {@link MJInboxThreadListController}. */
export interface InboxThreadListControllerOptions {
  Threads: InboxThreadModel[];
  TotalCount?: number;
  ActiveView: InboxViewKey;
  SelectedThreadID: string | null;
  UnreadOnly: boolean;
  HasAttachmentsOnly?: boolean;
  Density: InboxDensity;
  ActiveChannelLabel?: string | null;
  BusyChatCollapseThreshold?: number;
  /** Connected account / current user addresses used to attribute self-sent replies as `"You: "`. */
  CurrentUserAddresses?: ReadonlyArray<string>;
  /** Channel type metadata used to resolve provider capabilities without hardcoded vendor checks. */
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  /** True while an incremental infinite-scroll load is awaiting server results (when user outruns prefetch). */
  IsLoadingMoreThreads?: boolean;
  OnBeforeThreadSelect?: (args: BeforeThreadSelectEventArgs) => void;
  OnAfterThreadSelect?: (args: AfterThreadSelectEventArgs) => void;
  OnToggleUnreadOnly?: (nextUnreadOnly: boolean) => void;
  OnToggleHasAttachmentsOnly?: (nextHasAttachmentsOnly: boolean) => void;
  OnToggleDensity?: (nextDensity: InboxDensity) => void;
  OnClearChannelFilter?: () => void;
  OnLoadMoreThreads?: () => void;
  /** On-demand older history backfill across active accounts (bounded by org `Inbox.MaxSyncLookbackDays`). */
  OnLoadOlderHistory?: () => void;
  /** True while an on-demand older history backfill is in progress. */
  IsLoadingOlderHistory?: boolean;
  /** Optional caption describing the configured lookback ceiling (e.g. `"within 30d window"`). */
  OlderHistoryHint?: string | null;
  OnCollapseList?: () => void;
  OnResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  /** Monotonic sequence incremented by the host when a programmatic/deep-link selection should smoothly scroll & highlight in the list. */
  ScrollToSelectedSeq?: number;
  /** Invoked when the user right-clicks a thread row in the middle rail. */
  OnThreadContextMenu?: (thread: InboxThreadModel, event: MouseEvent) => void;
}

/** Standalone L1 Vanilla DOM Thread List controller. */
export class MJInboxThreadListController {
  private container: HTMLElement | null = null;
  private options: InboxThreadListControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly loadMoreListeners = new InboxDomListenerBag();
  private lastStreamScopeKey: string | null = null;
  private lastRenderFingerprint: string | null = null;
  private lastShellFingerprint: string | null = null;
  private readonly rowFingerprintById = new Map<string, string>();
  private readonly rowElById = new Map<string, HTMLButtonElement>();
  private headerCountEl: HTMLElement | null = null;
  private unreadBtnEl: HTMLButtonElement | null = null;
  private attachmentsBtnEl: HTMLButtonElement | null = null;
  private densityBtnEl: HTMLButtonElement | null = null;
  private listEl: HTMLElement | null = null;
  private loadMoreWrapEl: HTMLElement | null = null;
  private loadMoreBtnEl: HTMLButtonElement | null = null;
  private loadOlderBtnEl: HTMLButtonElement | null = null;
  private scrollSentinelEl: HTMLElement | null = null;
  private scrollObserver: IntersectionObserver | null = null;
  private lastAutoLoadTriggerLength = -1;
  private lastHandledScrollSeq = 0;
  private highlightClearTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: InboxThreadListControllerOptions) {
    this.options = { ...options, Threads: [...options.Threads] };
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxThreadListControllerOptions>): void {
    this.options = {
      ...this.options,
      ...next,
      Threads: next.Threads ? [...next.Threads] : this.options.Threads,
    };
    if (!this.container) return;
    const hasPendingScroll =
      typeof this.options.ScrollToSelectedSeq === 'number' &&
      this.options.ScrollToSelectedSeq > this.lastHandledScrollSeq;
    const nextRenderFp = this.computeRenderFingerprint();
    if (this.lastRenderFingerprint !== null && nextRenderFp === this.lastRenderFingerprint) {
      if (hasPendingScroll) {
        this.flushPendingScrollToSelected();
      }
      return;
    }
    const nextShellFp = this.computeShellFingerprint();
    const canReconcileInPlace = Boolean(
      this.listEl &&
      this.headerCountEl &&
      this.lastShellFingerprint === nextShellFp &&
      this.options.Threads.length > 0,
    );
    if (canReconcileInPlace) {
      this.reconcileInPlace(nextRenderFp);
      if (hasPendingScroll) {
        this.flushPendingScrollToSelected();
      }
      return;
    }
    this.Render();
  }

  /** Smoothly scroll the currently selected thread row into the center of the thread list with an optional highlight pulse. */
  public ScrollSelectedIntoView(highlight = true): boolean {
    const selectedId = this.options.SelectedThreadID;
    if (!selectedId) return false;
    const rowEl = this.rowElById.get(this.normalizeRowKey(selectedId));
    if (!rowEl) return false;
    if (typeof rowEl.scrollIntoView === 'function') {
      rowEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (highlight) {
      this.clearDeepLinkHighlight();
      rowEl.dataset['deeplinkHighlight'] = 'true';
      this.highlightClearTimer = setTimeout(() => {
        this.highlightClearTimer = null;
        delete rowEl.dataset['deeplinkHighlight'];
      }, DEEPLINK_HIGHLIGHT_DURATION_MS);
    }
    return true;
  }

  private clearDeepLinkHighlight(): void {
    if (this.highlightClearTimer !== null) {
      clearTimeout(this.highlightClearTimer);
      this.highlightClearTimer = null;
    }
    for (const el of this.rowElById.values()) {
      if (el.dataset['deeplinkHighlight']) {
        delete el.dataset['deeplinkHighlight'];
      }
    }
  }

  private flushPendingScrollToSelected(): void {
    const targetSeq = this.options.ScrollToSelectedSeq ?? 0;
    if (targetSeq <= this.lastHandledScrollSeq) {
      return;
    }
    if (this.ScrollSelectedIntoView(true)) {
      this.lastHandledScrollSeq = targetSeq;
    }
  }

  public Render(): void {
    if (!this.container) return;
    const prevListEl = this.listEl ?? this.container.querySelector<HTMLElement>('.mj-inbox-stream-list');
    const prevScrollTop = prevListEl ? prevListEl.scrollTop : 0;
    const scopeKey = `${this.options.ActiveView}|${this.options.ActiveChannelLabel ?? ''}`;
    const scopeChanged = this.lastStreamScopeKey !== null && this.lastStreamScopeKey !== scopeKey;
    this.lastStreamScopeKey = scopeKey;

    this.resetDomCaches();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const pane = CreateEl(doc, 'section', 'mj-inbox-stream-pane');
    pane.setAttribute('aria-label', 'Message stream');
    pane.dataset['testid'] = 'inbox-thread-list';

    pane.appendChild(this.buildHeader(doc));
    if (this.options.ActiveChannelLabel) {
      pane.appendChild(this.buildActiveFilterBar(doc, this.options.ActiveChannelLabel));
    }
    const listEl = this.buildList(doc);
    this.listEl = listEl;
    pane.appendChild(listEl);

    this.container.appendChild(pane);
    listEl.scrollTop = scopeChanged ? 0 : prevScrollTop;
    this.attachInfiniteScrollObserver();
    this.lastShellFingerprint = this.computeShellFingerprint();
    this.lastRenderFingerprint = this.computeRenderFingerprint();
    this.flushPendingScrollToSelected();
  }

  public Destroy(): void {
    this.resetDomCaches();
    this.lastStreamScopeKey = null;
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private resetDomCaches(): void {
    this.clearDeepLinkHighlight();
    this.listeners.Clear();
    this.loadMoreListeners.Clear();
    this.disconnectScrollObserver();
    this.rowFingerprintById.clear();
    this.rowElById.clear();
    this.headerCountEl = null;
    this.unreadBtnEl = null;
    this.attachmentsBtnEl = null;
    this.densityBtnEl = null;
    this.listEl = null;
    this.loadMoreWrapEl = null;
    this.loadMoreBtnEl = null;
    this.loadOlderBtnEl = null;
    this.scrollSentinelEl = null;
    this.lastAutoLoadTriggerLength = -1;
    this.lastShellFingerprint = null;
    this.lastRenderFingerprint = null;
  }

  private disconnectScrollObserver(): void {
    if (this.scrollObserver) {
      this.scrollObserver.disconnect();
      this.scrollObserver = null;
    }
  }

  private attachInfiniteScrollObserver(): void {
    this.disconnectScrollObserver();
    if (!this.listEl || !this.scrollSentinelEl || !this.shouldShowLoadMore()) {
      return;
    }
    const win = this.listEl.ownerDocument.defaultView;
    const ObserverCtor = win?.IntersectionObserver ?? (typeof IntersectionObserver !== 'undefined' ? IntersectionObserver : null);
    if (!ObserverCtor) {
      return;
    }
    this.scrollObserver = new ObserverCtor(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (!this.shouldShowLoadMore() || this.options.IsLoadingMoreThreads) return;
        if (this.lastAutoLoadTriggerLength === this.options.Threads.length) return;
        this.lastAutoLoadTriggerLength = this.options.Threads.length;
        this.options.OnLoadMoreThreads?.();
      },
      {
        root: this.listEl,
        rootMargin: INFINITE_SCROLL_ROOT_MARGIN,
        threshold: 0,
      },
    );
    this.scrollObserver.observe(this.scrollSentinelEl);
  }

  private normalizeRowKey(threadId: string): string {
    return threadId.trim().toLowerCase();
  }

  private computeShellFingerprint(): string {
    return JSON.stringify([
      this.options.ActiveView,
      this.options.ActiveChannelLabel ?? '',
      Boolean(this.options.OnToggleHasAttachmentsOnly),
      Boolean(this.options.OnCollapseList),
      this.options.Threads.length === 0,
      Boolean(this.options.OnResolveParticipantAvatar),
    ]);
  }

  private computeRenderFingerprint(): string {
    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    const showLoadMore = this.shouldShowLoadMore();
    const showLoadOlder = this.shouldShowLoadOlderHistory();
    const selfAddresses = (this.options.CurrentUserAddresses ?? [])
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean)
      .sort();
    return JSON.stringify([
      this.options.ActiveView,
      this.options.ActiveChannelLabel ?? '',
      this.options.UnreadOnly,
      Boolean(this.options.HasAttachmentsOnly),
      this.options.Density,
      Boolean(this.options.OnCollapseList),
      Boolean(this.options.OnResolveParticipantAvatar),
      selfAddresses,
      this.options.SelectedThreadID ? this.normalizeRowKey(this.options.SelectedThreadID) : '',
      showLoadMore,
      showLoadMore ? this.options.TotalCount : null,
      Boolean(this.options.IsLoadingMoreThreads),
      showLoadOlder,
      Boolean(this.options.IsLoadingOlderHistory),
      this.options.OlderHistoryHint ?? '',
      this.options.Threads.map((t) => ComputeInboxThreadRowFingerprint(t, threshold)),
    ]);
  }

  private shouldShowLoadMore(): boolean {
    return Boolean(
      typeof this.options.TotalCount === 'number' &&
      this.options.TotalCount > this.options.Threads.length &&
      this.options.OnLoadMoreThreads,
    );
  }

  private shouldShowLoadOlderHistory(): boolean {
    return Boolean(this.options.OnLoadOlderHistory);
  }

  private reconcileInPlace(nextRenderFp: string): void {
    if (!this.listEl || !this.container) return;
    const doc = this.container.ownerDocument;
    const prevScrollTop = this.listEl.scrollTop;

    this.syncHeaderControlsInPlace();
    this.reconcileRowsInPlace(doc);
    this.reconcileLoadMoreFooter(doc);

    this.listEl.scrollTop = prevScrollTop;
    this.lastRenderFingerprint = nextRenderFp;
  }

  private syncHeaderControlsInPlace(): void {
    const countText = String(this.options.Threads.length);
    if (this.headerCountEl && this.headerCountEl.textContent !== countText) {
      this.headerCountEl.textContent = countText;
    }
    if (this.unreadBtnEl) {
      const pressed = String(this.options.UnreadOnly);
      if (this.unreadBtnEl.getAttribute('aria-pressed') !== pressed) {
        this.unreadBtnEl.setAttribute('aria-pressed', pressed);
      }
    }
    if (this.attachmentsBtnEl) {
      const pressed = String(Boolean(this.options.HasAttachmentsOnly));
      if (this.attachmentsBtnEl.getAttribute('aria-pressed') !== pressed) {
        this.attachmentsBtnEl.setAttribute('aria-pressed', pressed);
      }
    }
    if (this.densityBtnEl) {
      const isCompact = this.options.Density === 'compact';
      const label = isCompact ? 'Cozy' : 'Compact';
      const pressed = String(isCompact);
      const title = isCompact ? 'Switch to comfortable density' : 'Switch to compact density';
      if (this.densityBtnEl.textContent !== label) this.densityBtnEl.textContent = label;
      if (this.densityBtnEl.getAttribute('aria-pressed') !== pressed) {
        this.densityBtnEl.setAttribute('aria-pressed', pressed);
      }
      if (this.densityBtnEl.title !== title) this.densityBtnEl.title = title;
    }
    if (this.listEl && this.listEl.dataset['density'] !== this.options.Density) {
      this.listEl.dataset['density'] = this.options.Density;
    }
  }

  private reconcileRowsInPlace(doc: Document): void {
    if (!this.listEl) return;
    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    const desired = this.options.Threads.map((thread) => ({
      Key: this.normalizeRowKey(thread.ID),
      Thread: thread,
      Fingerprint: ComputeInboxThreadRowFingerprint(thread, threshold),
    }));
    const nextKeys = new Set(desired.map((entry) => entry.Key));

    for (const [key, el] of [...this.rowElById.entries()]) {
      if (!nextKeys.has(key)) {
        el.remove();
        this.rowElById.delete(key);
        this.rowFingerprintById.delete(key);
      }
    }

    let cursor: ChildNode | null = this.listEl.firstChild;
    for (const entry of desired) {
      const existingEl = this.rowElById.get(entry.Key);
      const existingFp = this.rowFingerprintById.get(entry.Key);
      let rowEl: HTMLButtonElement;

      if (existingEl && existingFp === entry.Fingerprint) {
        const selectedAttr = String(InboxIdsEqual(this.options.SelectedThreadID, entry.Thread.ID));
        if (existingEl.getAttribute('aria-selected') !== selectedAttr) {
          existingEl.setAttribute('aria-selected', selectedAttr);
        }
        rowEl = existingEl;
      } else {
        const freshRow = this.buildThreadRow(doc, entry.Thread, threshold);
        if (existingEl) {
          if (cursor === existingEl) {
            cursor = freshRow;
          }
          existingEl.replaceWith(freshRow);
        }
        this.rowElById.set(entry.Key, freshRow);
        this.rowFingerprintById.set(entry.Key, entry.Fingerprint);
        rowEl = freshRow;
      }

      if (rowEl === cursor) {
        cursor = cursor.nextSibling;
      } else {
        this.listEl.insertBefore(rowEl, cursor);
      }
    }
  }

  private reconcileLoadMoreFooter(doc: Document): void {
    if (!this.listEl) return;
    const showMore = this.shouldShowLoadMore();
    const showOlder = this.shouldShowLoadOlderHistory();
    if (!showMore && !showOlder) {
      this.disconnectScrollObserver();
      if (this.loadMoreWrapEl) {
        this.loadMoreListeners.Clear();
        this.loadMoreWrapEl.remove();
        this.loadMoreWrapEl = null;
        this.loadMoreBtnEl = null;
        this.loadOlderBtnEl = null;
        this.scrollSentinelEl = null;
      }
      return;
    }
    if (this.loadMoreWrapEl) {
      this.loadMoreListeners.Clear();
      this.disconnectScrollObserver();
      this.loadMoreWrapEl.remove();
      this.loadMoreWrapEl = null;
      this.loadMoreBtnEl = null;
      this.loadOlderBtnEl = null;
      this.scrollSentinelEl = null;
    }
    const label = showMore ? `Load more (${this.options.Threads.length} of ${this.options.TotalCount})` : null;
    const wrap = this.buildLoadMoreFooter(doc, label);
    this.listEl.appendChild(wrap);
    this.attachInfiniteScrollObserver();
  }

  private buildLoadMoreFooter(doc: Document, label: string | null): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-load-more-wrap');
    this.loadMoreListeners.Clear();
    this.loadMoreBtnEl = null;
    this.loadOlderBtnEl = null;
    this.scrollSentinelEl = null;

    if (label && this.options.OnLoadMoreThreads) {
      const sentinel = CreateEl(doc, 'div', 'mj-inbox-scroll-sentinel');
      sentinel.dataset['testid'] = 'inbox-scroll-sentinel';
      sentinel.setAttribute('aria-hidden', 'true');
      wrap.appendChild(sentinel);
      this.scrollSentinelEl = sentinel;

      if (this.options.IsLoadingMoreThreads) {
        const spinnerRow = CreateEl(doc, 'div', 'mj-inbox-loading-more-row');
        spinnerRow.dataset['testid'] = 'inbox-loading-more-spinner';
        spinnerRow.setAttribute('role', 'status');
        const spinIcon = CreateEl(doc, 'i', 'fa-solid fa-circle-notch fa-spin');
        spinIcon.setAttribute('aria-hidden', 'true');
        spinnerRow.append(spinIcon, doc.createTextNode('Loading more conversations…'));
        wrap.appendChild(spinnerRow);
      } else {
        const hasObserver =
          Boolean(doc.defaultView?.IntersectionObserver) || typeof IntersectionObserver !== 'undefined';
        if (!hasObserver) {
          const moreBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', label, 'inbox-load-more-threads-btn');
          this.loadMoreListeners.Add(moreBtn, 'click', () => {
            this.options.OnLoadMoreThreads?.();
          });
          wrap.appendChild(moreBtn);
          this.loadMoreBtnEl = moreBtn;
        }
      }
    }

    if (this.shouldShowLoadOlderHistory()) {
      const isLoadingOlder = Boolean(this.options.IsLoadingOlderHistory);
      const hint = this.options.OlderHistoryHint?.trim();
      const olderLabel = isLoadingOlder
        ? 'Loading older history…'
        : hint
          ? `Load older history (${hint})`
          : 'Load older history';
      const olderBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-load-older-btn',
        '',
        'inbox-load-older-history-btn',
      );
      const icon = CreateEl(
        doc,
        'i',
        isLoadingOlder ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-clock-rotate-left',
      );
      icon.setAttribute('aria-hidden', 'true');
      olderBtn.append(icon, doc.createTextNode(olderLabel));
      olderBtn.disabled = isLoadingOlder;
      this.loadMoreListeners.Add(olderBtn, 'click', () => {
        this.options.OnLoadOlderHistory?.();
      });
      wrap.appendChild(olderBtn);
      this.loadOlderBtnEl = olderBtn;
    }

    this.loadMoreWrapEl = wrap;
    return wrap;
  }

  private syncSelectedRowState(prevSelectedId: string | null, nextSelectedId: string | null): void {
    if (prevSelectedId) {
      const prevEl = this.rowElById.get(this.normalizeRowKey(prevSelectedId));
      if (prevEl && prevEl.getAttribute('aria-selected') !== 'false') {
        prevEl.setAttribute('aria-selected', 'false');
      }
    }
    if (nextSelectedId) {
      const nextEl = this.rowElById.get(this.normalizeRowKey(nextSelectedId));
      if (nextEl && nextEl.getAttribute('aria-selected') !== 'true') {
        nextEl.setAttribute('aria-selected', 'true');
      }
    }
  }

  private handleRowClick(threadId: string): void {
    const before = new BeforeThreadSelectEventArgs(threadId, this.options.SelectedThreadID);
    this.options.OnBeforeThreadSelect?.(before);
    if (before.Cancel) {
      return;
    }
    const prev = this.options.SelectedThreadID;
    this.options.SelectedThreadID = threadId;
    this.syncSelectedRowState(prev, threadId);
    this.lastRenderFingerprint = this.computeRenderFingerprint();
    this.options.OnAfterThreadSelect?.(new AfterThreadSelectEventArgs(threadId, prev));
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-stream-header');

    const titleGroup = CreateEl(doc, 'div', 'mj-inbox-stream-title-group');
    const title = CreateEl(doc, 'h2', 'mj-inbox-stream-title', INBOX_VIEW_LABELS[this.options.ActiveView]);
    const count = CreateEl(doc, 'span', 'mj-inbox-stream-count', String(this.options.Threads.length));
    this.headerCountEl = count;
    titleGroup.append(title, count);

    const controls = CreateEl(doc, 'div', 'mj-inbox-stream-controls');

    const unreadBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Unread', 'inbox-unread-toggle');
    unreadBtn.setAttribute('aria-pressed', String(this.options.UnreadOnly));
    this.unreadBtnEl = unreadBtn;
    this.listeners.Add(unreadBtn, 'click', () => {
      this.options.OnToggleUnreadOnly?.(!this.options.UnreadOnly);
    });

    const isCompact = this.options.Density === 'compact';
    const densityBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle',
      isCompact ? 'Cozy' : 'Compact',
      'inbox-density-toggle',
    );
    densityBtn.setAttribute('aria-pressed', String(isCompact));
    densityBtn.title = isCompact ? 'Switch to comfortable density' : 'Switch to compact density';
    this.densityBtnEl = densityBtn;
    this.listeners.Add(densityBtn, 'click', () => {
      this.options.OnToggleDensity?.(this.options.Density === 'compact' ? 'comfortable' : 'compact');
    });

    controls.append(unreadBtn);
    if (this.options.ActiveView !== 'attachments' && this.options.OnToggleHasAttachmentsOnly) {
      const attBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-attachments-filter-btn',
        '',
        'inbox-attachments-toggle',
      );
      attBtn.setAttribute('aria-pressed', String(Boolean(this.options.HasAttachmentsOnly)));
      attBtn.setAttribute('aria-label', 'Filter threads with attachments');
      attBtn.title = 'Filter threads with attachments';
      const clipIcon = CreateEl(doc, 'i', 'fa-solid fa-paperclip');
      clipIcon.setAttribute('aria-hidden', 'true');
      attBtn.appendChild(clipIcon);
      this.attachmentsBtnEl = attBtn;
      this.listeners.Add(attBtn, 'click', () => {
        this.options.OnToggleHasAttachmentsOnly?.(!this.options.HasAttachmentsOnly);
      });
      controls.appendChild(attBtn);
    }
    controls.appendChild(densityBtn);
    if (this.options.OnCollapseList) {
      const collapseBtn = CreateBtn(doc, 'mj-inbox-pane-collapse-btn', '', 'inbox-collapse-list-btn');
      collapseBtn.title = 'Collapse thread list';
      collapseBtn.setAttribute('aria-label', 'Collapse thread list');
      const icon = CreateEl(doc, 'i', 'fa-solid fa-angles-left');
      icon.setAttribute('aria-hidden', 'true');
      collapseBtn.appendChild(icon);
      this.listeners.Add(collapseBtn, 'click', () => {
        this.options.OnCollapseList?.();
      });
      controls.appendChild(collapseBtn);
    }
    header.append(titleGroup, controls);
    return header;
  }

  private buildActiveFilterBar(doc: Document, channelLabel: string): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-filter-bar');
    bar.dataset['testid'] = 'inbox-channel-filter-bar';
    const text = CreateEl(doc, 'span', undefined, `Channel: ${channelLabel}`);
    const clearBtn = CreateBtn(doc, 'mj-inbox-link-btn', 'Show all', 'inbox-clear-channel-filter');
    this.listeners.Add(clearBtn, 'click', () => {
      this.options.OnClearChannelFilter?.();
    });
    bar.append(text, clearBtn);
    return bar;
  }

  private buildList(doc: Document): HTMLElement {
    const list = CreateEl(doc, 'div', 'mj-inbox-stream-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Conversations');
    list.dataset['density'] = this.options.Density;

    if (this.options.Threads.length === 0) {
      const empty = CreateEl(doc, 'div', 'mj-inbox-onboarding');
      const title = CreateEl(doc, 'strong', undefined, 'All caught up');
      const sub = CreateEl(doc, 'span', 'mj-inbox-modal-sub', 'No threads match the active view and filters.');
      empty.append(title, sub);
      list.appendChild(empty);
      return list;
    }

    this.listeners.Add(list, 'click', (evt) => {
      const target = evt.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLButtonElement>('.mj-inbox-thread-row');
      if (!row || !list.contains(row)) return;
      const threadId = row.dataset['threadId'];
      if (!threadId) return;
      this.handleRowClick(threadId);
    });

    this.listeners.Add(list, 'contextmenu', (evt) => {
      if (!this.options.OnThreadContextMenu) return;
      const target = evt.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLButtonElement>('.mj-inbox-thread-row');
      if (!row || !list.contains(row)) return;
      const threadId = row.dataset['threadId'];
      if (!threadId) return;
      const thread = this.options.Threads.find((t) => InboxIdsEqual(t.ID, threadId));
      if (!thread) return;
      evt.preventDefault();
      this.options.OnThreadContextMenu(thread, evt as MouseEvent);
    });

    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    for (const thread of this.options.Threads) {
      const row = this.buildThreadRow(doc, thread, threshold);
      const key = this.normalizeRowKey(thread.ID);
      this.rowElById.set(key, row);
      this.rowFingerprintById.set(key, ComputeInboxThreadRowFingerprint(thread, threshold));
      list.appendChild(row);
    }
    if (this.shouldShowLoadMore() || this.shouldShowLoadOlderHistory()) {
      const label = this.shouldShowLoadMore()
        ? `Load more (${this.options.Threads.length} of ${this.options.TotalCount})`
        : null;
      list.appendChild(this.buildLoadMoreFooter(doc, label));
    }
    return list;
  }

  private buildThreadRow(doc: Document, thread: InboxThreadModel, threshold: number): HTMLButtonElement {
    const row = doc.createElement('button');
    row.type = 'button';
    row.className = 'mj-inbox-thread-row';
    row.setAttribute('role', 'option');
    const isSelected = InboxIdsEqual(this.options.SelectedThreadID, thread.ID);
    row.setAttribute('aria-selected', String(isSelected));
    row.dataset['unread'] = String(!thread.IsRead);
    row.dataset['threadId'] = thread.ID;
    row.dataset['testid'] = `inbox-thread-row-${thread.ID}`;

    const isGroupConversation = isMultiPartyConversationThread(thread, this.options.ChannelTypes);
    if (isGroupConversation) {
      row.dataset['conversationGroup'] = 'true';
    }

    const top = isGroupConversation
      ? this.buildGroupConversationTop(doc, thread)
      : this.buildStandardThreadTop(doc, thread);
    const meetingPreview = this.buildThreadMeetingPreview(doc, thread);
    const snippet = this.buildThreadSnippet(doc, thread, isGroupConversation);
    const meta = this.buildThreadMetaChips(doc, thread, threshold);

    if (isGroupConversation) {
      if (meetingPreview) {
        row.append(top, meetingPreview, snippet, meta);
      } else {
        row.append(top, snippet, meta);
      }
    } else {
      const subject = CreateEl(doc, 'div', 'mj-inbox-thread-subject', thread.Subject);
      if (meetingPreview) {
        row.append(top, subject, meetingPreview, snippet, meta);
      } else {
        row.append(top, subject, snippet, meta);
      }
    }
    return row;
  }

  private resolveThreadMeetingInvite(thread: InboxThreadModel): InboxMeetingInviteModel | null {
    if (thread.MeetingInvite) return thread.MeetingInvite;
    for (let i = thread.Messages.length - 1; i >= 0; i--) {
      if (thread.Messages[i]?.MeetingInvite) {
        return thread.Messages[i]!.MeetingInvite ?? null;
      }
    }
    return null;
  }

  private buildThreadMeetingPreview(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    const invite = this.resolveThreadMeetingInvite(thread);
    if (!invite) return null;
    const pillInfo = FormatMeetingStatusPill(invite);
    const preview = CreateEl(doc, 'div', 'mj-inbox-thread-meeting-preview');
    preview.dataset['testid'] = `inbox-thread-meeting-preview-${thread.ID}`;
    preview.dataset['tone'] = pillInfo.Tone;

    const icon = CreateEl(
      doc,
      'i',
      invite.MeetingMessageType === 'Cancellation'
        ? 'fa-regular fa-calendar-xmark'
        : 'fa-regular fa-calendar',
    );
    icon.setAttribute('aria-hidden', 'true');
    const whenSpan = CreateEl(
      doc,
      'span',
      'mj-inbox-thread-meeting-when',
      FormatCompactMeetingPreview(invite),
    );
    const badge = CreateEl(doc, 'span', 'mj-inbox-thread-meeting-badge', pillInfo.CompactLabel);
    badge.dataset['tone'] = pillInfo.Tone;

    preview.append(icon, whenSpan, badge);
    return preview;
  }

  private buildAttachmentBadge(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    const count = ResolveThreadAttachmentCount(thread);
    if (count <= 0) return null;
    const badge = CreateEl(doc, 'span', 'mj-inbox-thread-attachment-badge');
    badge.dataset['testid'] = `inbox-thread-attachment-badge-${thread.ID}`;
    const label = `${count} attachment${count === 1 ? '' : 's'}`;
    badge.title = label;
    badge.setAttribute('aria-label', label);
    const icon = CreateEl(doc, 'i', 'fa-solid fa-paperclip');
    icon.setAttribute('aria-hidden', 'true');
    const num = CreateEl(doc, 'span', 'mj-inbox-thread-attachment-count', String(count));
    badge.append(icon, num);
    return badge;
  }

  private buildStandardThreadTop(doc: Document, thread: InboxThreadModel): HTMLElement {
    const top = CreateEl(doc, 'div', 'mj-inbox-thread-top');
    const senderWrap = CreateEl(doc, 'span', 'mj-inbox-thread-sender-wrap');
    const avatar = BuildThreadAvatarElement(doc, thread, this.options.OnResolveParticipantAvatar, {
      CurrentUserAddresses: this.options.CurrentUserAddresses,
      ChannelTypes: this.options.ChannelTypes,
      Size: 'list',
    });
    senderWrap.appendChild(avatar);
    if (!thread.IsRead) {
      senderWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-unread-dot'));
    }
    senderWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-sender', thread.SenderName));
    const right = CreateEl(doc, 'span', 'mj-inbox-thread-top-right');
    const attachmentBadge = this.buildAttachmentBadge(doc, thread);
    if (attachmentBadge) {
      right.appendChild(attachmentBadge);
    }
    right.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(thread.LastActivityAt)));
    top.append(senderWrap, right);
    return top;
  }

  private buildGroupConversationTop(doc: Document, thread: InboxThreadModel): HTMLElement {
    const top = CreateEl(doc, 'div', 'mj-inbox-thread-top');
    const titleWrap = CreateEl(doc, 'span', 'mj-inbox-thread-sender-wrap');
    const avatarWrap = CreateEl(doc, 'span', 'mj-inbox-avatar-badge-wrap');
    const groupAvatar = BuildThreadAvatarElement(doc, thread, this.options.OnResolveParticipantAvatar, {
      CurrentUserAddresses: this.options.CurrentUserAddresses,
      ChannelTypes: this.options.ChannelTypes,
      Size: 'list',
    });
    const vendorKind = ResolveVendorIconKind(thread);
    const channelCorner = CreateEl(doc, 'span', 'mj-inbox-thread-channel-corner');
    channelCorner.dataset['vendor'] = vendorKind;
    channelCorner.dataset['testid'] = 'inbox-thread-channel-badge';
    channelCorner.setAttribute('aria-hidden', 'true');
    channelCorner.appendChild(CreateVendorChannelIcon(doc, vendorKind, 11));
    avatarWrap.append(groupAvatar, channelCorner);
    titleWrap.appendChild(avatarWrap);

    const groupTitle = normalizeConversationGroupTitle(thread.Subject) || thread.SenderName;
    const titleEl = CreateEl(doc, 'span', 'mj-inbox-thread-sender mj-inbox-thread-group-title', groupTitle);
    titleEl.dataset['testid'] = 'inbox-thread-group-title';
    titleWrap.appendChild(titleEl);

    const right = CreateEl(doc, 'span', 'mj-inbox-thread-top-right');
    const attachmentBadge = this.buildAttachmentBadge(doc, thread);
    if (attachmentBadge) {
      right.appendChild(attachmentBadge);
    }
    right.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(thread.LastActivityAt)));
    const unreadCount = resolveThreadUnreadPillCount(thread);
    if (unreadCount > 0) {
      const pill = CreateEl(doc, 'span', 'mj-inbox-unread-count-pill', formatUnreadPillLabel(unreadCount));
      pill.dataset['testid'] = 'inbox-thread-unread-pill';
      pill.setAttribute('aria-label', `${unreadCount} unread`);
      right.appendChild(pill);
    }
    top.append(titleWrap, right);
    return top;
  }

  private buildThreadSnippet(
    doc: Document,
    thread: InboxThreadModel,
    isGroupConversation: boolean,
  ): HTMLElement {
    const snippetEl = CreateEl(doc, 'div', 'mj-inbox-thread-snippet');
    const rawSnippet = thread.Snippet ?? '';
    const displayedGroupTitle = isGroupConversation
      ? normalizeConversationGroupTitle(thread.Subject) || thread.SenderName
      : null;
    const attribution = ResolveThreadPreviewAttribution(
      thread,
      isGroupConversation,
      this.options.CurrentUserAddresses,
      displayedGroupTitle,
    );
    if (attribution.SpeakerPrefix) {
      const speakerEl = CreateEl(
        doc,
        'span',
        'mj-inbox-snippet-speaker',
        `${attribution.SpeakerPrefix}: `,
      );
      speakerEl.dataset['testid'] = 'inbox-thread-snippet-speaker';
      if (attribution.IsSelf) {
        speakerEl.dataset['self'] = 'true';
      }
      snippetEl.append(speakerEl, doc.createTextNode(rawSnippet));
    } else {
      snippetEl.textContent = rawSnippet;
    }
    return snippetEl;
  }

  private buildThreadMetaChips(
    doc: Document,
    thread: InboxThreadModel,
    threshold: number,
  ): HTMLElement {
    const meta = CreateEl(doc, 'div', 'mj-inbox-thread-meta');

    const chChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-vendor');
    const sourceLabel = FormatFriendlyThreadSourceLabel(thread);
    const vendorIcon = CreateVendorChannelIcon(doc, ResolveVendorIconKind(thread), 13);
    chChip.append(vendorIcon, doc.createTextNode(sourceLabel));
    meta.appendChild(chChip);

    if (thread.IsExternalAudience) {
      meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ext', 'External'));
    }

    if (thread.TriagePriority === 'Urgent' || thread.TriagePriority === 'High') {
      const prioClass =
        thread.TriagePriority === 'Urgent'
          ? 'mj-inbox-chip mj-inbox-chip-priority-urgent'
          : 'mj-inbox-chip mj-inbox-chip-priority-high';
      meta.appendChild(CreateEl(doc, 'span', prioClass, thread.TriagePriority));
    }

    const activeLinks = CoalesceInboxConnectedRecords(CollectInboxRecordLinks(thread));
    if (activeLinks.length > 0) {
      meta.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-link', `${activeLinks.length} linked`),
      );
    }

    const surface = DecideSurface(thread, threshold);
    if (surface.ShouldCollapse) {
      meta.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-collapsed', `+${surface.HiddenCount} collapsed`),
      );
    }

    const threadTags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);
    if (threadTags.length > 0) {
      const maxVisibleTags = 2;
      for (const tag of threadTags.slice(0, maxVisibleTags)) {
        const tagChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-tag', tag);
        tagChip.dataset['testid'] = 'inbox-list-tag-pill';
        meta.appendChild(tagChip);
      }
      if (threadTags.length > maxVisibleTags) {
        meta.appendChild(
          CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-tag', `+${threadTags.length - maxVisibleTags}`),
        );
      }
    }

    return meta;
  }
}
