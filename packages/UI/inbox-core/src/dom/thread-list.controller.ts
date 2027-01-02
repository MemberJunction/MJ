/**
 * L1 Vanilla DOM Controller #1: `MJInboxThreadListController`.
 * Renders the middle stream pane: header, Unread/Density toggles, active filter bar, and thread rows.
 */

import {
  IsChannelThreadedModel,
  IsChatConversationModel,
  ResolveThreadCapabilities,
} from '../engines/channel-capabilities.engine.js';
import {
  ResolveThreadChannelContext,
  type InboxResolvedChannelContext,
} from '../engines/channel-context.engine.js';
import { CoalesceInboxConnectedRecords, CollectInboxRecordLinks } from '../engines/connected-records.engine.js';
import {
  ComputeSnoozePresetIso,
  type InboxSnoozePreset,
} from '../engines/email-html.engine.js';
import { ComputeInboxThreadRowFingerprint } from '../engines/fingerprint.engine.js';
import {
  FormatCompactMeetingPreview,
  FormatMeetingStatusPill,
} from '../engines/meeting-invite.engine.js';
import {
  CollectBulkTagStates,
  EvaluateBulkActionEligibility,
  ResolveBulkToggleAction,
  SummarizeBulkThreadSelection,
} from '../engines/multi-select.engine.js';
import {
  DecideSurface,
  DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  INBOX_VIEW_LABELS,
  PartitionNeedsYouThreads,
  ResolveThreadAttachmentCount,
  ResolveThreadDisplaySenderName,
  ResolveThreadPreviewAttribution,
} from '../engines/stream-state.engine.js';
import {
  AfterThreadSelectEventArgs,
  BeforeThreadSelectEventArgs,
} from '../events/inbox-events.js';
import {
  IsNotificationThread,
  type InboxChannelTypeModel,
  type InboxDensity,
  type InboxMeetingInviteModel,
  type InboxThreadActionKind,
  type InboxThreadActionOptions,
  type InboxThreadModel,
  type InboxViewKey,
} from '../types/inbox-models.js';
import {
  AttachLazyAvatarPhoto,
  BuildThreadAvatarElement,
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateVendorChannelIcon,
  ExtractInitials,
  FormatFriendlyThreadSourceLabel,
  FormatShortTime,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveAvatarToneIndex,
  ResolveSafeThreadIconUrl,
  ResolveThreadSenderAvatarLookupId,
  ResolveVendorIconKind,
} from './dom-helpers.js';
import {
  DefaultInboxProviderRendererRegistry,
  type InboxProviderRendererRegistry,
} from './provider-renderer-registry.js';

const MAX_UNREAD_PILL_DISPLAY_COUNT = 99; // standard compact badge ceiling ("99+") for thread list unread pills
const INFINITE_SCROLL_ROOT_MARGIN = '240px 0px'; // trigger seamless append ~3 rows before reaching the scroll bottom
const DEEPLINK_HIGHLIGHT_DURATION_MS = 2200; // transient highlight pulse duration after deep-link auto-scroll
const DEFAULT_MAX_BATCH_TRIAGE_UNREAD = 10; // bounds interactive LLM latency and cost per explicit batch triage click
const LEGACY_TEAMS_PREFIX_RE = /^Teams:\s*/i;
let nextThreadListInstanceId = 1;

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
  /** When true, pins open `Needs you` items in a collapsible top section above chronological rows. */
  ShowNeedsYouSection?: boolean;
  /** Optional host-controlled collapsed state for the pinned `Needs you` section. */
  NeedsYouCollapsed?: boolean;
  /** Optional host callback invoked when the user collapses or expands the pinned `Needs you` section. */
  OnToggleNeedsYouCollapsed?: (collapsed: boolean) => void;
  /** Label for the secondary chronological divider below the pinned `Needs you` section. */
  SecondarySectionLabel?: string;
  /** Optional handler invoked by the subtle `Mark all read` button when viewing Notifications. */
  OnMarkAllNotificationsRead?: () => void;
  /** True when there is at least one unread notification available to mark read. */
  CanMarkAllNotificationsRead?: boolean;
  /** Current client-side text filter applied to the loaded thread list. */
  ListFilterQuery?: string;
  /** Invoked when the user updates or clears the inline thread list filter input. */
  OnListFilterQueryChange?: (query: string) => void;
  /** Invoked when the user clicks `AI Triage Unread` in the thread list toolbar. */
  OnBatchTriageUnread?: () => void;
  /** Number of untriaged unread non-notification threads currently visible in the stream. */
  UnreadUntriagedCount?: number;
  /** True while a batch AI triage sweep is currently executing. */
  IsBatchTriagingUnread?: boolean;
  /** Optional progress caption displayed while batch AI triage runs (e.g. `"Triaging 1/4..."`). */
  BatchTriageProgressLabel?: string | null;
  /** True when batch AI triage should be disabled due to an external state (e.g. workspace load error). */
  IsBatchTriageDisabled?: boolean;
  /** Maximum threads triaged per click (used for the hover tooltip). */
  MaxBatchTriageUnread?: number;
  OnCollapseList?: () => void;
  OnResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  /** Monotonic sequence incremented by the host when a programmatic/deep-link selection should smoothly scroll & highlight in the list. */
  ScrollToSelectedSeq?: number;
  /** Invoked when the user right-clicks a thread row in the middle rail. */
  OnThreadContextMenu?: (thread: InboxThreadModel, event: MouseEvent) => void;
  /** Ordered list of currently multi-selected thread IDs. */
  MultiSelectedThreadIDs?: ReadonlyArray<string>;
  /** Known workspace tags offered in the inline Bulk Tag popover. */
  AvailableTags?: ReadonlyArray<string>;
  /** True when the workspace supports tagging threads (`OnSetThreadTags` wired). */
  CanTagThreads?: boolean;
  /** True while a bulk action is currently executing across selected threads. */
  IsBulkActionPending?: boolean;
  /** Toggle one thread in/out of multi-select (checkbox or Cmd/Ctrl+Click). */
  OnToggleMultiSelectThread?: (threadId: string) => void;
  /** Select contiguous range of threads from anchor to `threadId` (Shift+Click). */
  OnShiftSelectThread?: (threadId: string, additive: boolean) => void;
  /** Select all currently visible threads in the stream. */
  OnSelectAllVisibleThreads?: () => void;
  /** Clear multi-selection. */
  OnClearMultiSelect?: () => void;
  /** Execute a bulk thread action from the Bulk Action Bar. */
  OnBulkThreadAction?: (
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
    snoozeLabel?: string,
  ) => void;
  /** Optional per-provider row renderer override registry (defaults to {@link DefaultInboxProviderRendererRegistry}). */
  ProviderRendererRegistry?: InboxProviderRendererRegistry | null;
  /**
   * Optional callback invoked when the user clicks a channel eyebrow chip (`#ChannelName · Team`).
   * Return `false` when no filter change occurred (e.g. filter already active) so the click falls
   * through cleanly to normal row selection.
   */
  OnChannelEyebrowClick?: (
    thread: InboxThreadModel,
    channelContext: InboxResolvedChannelContext,
  ) => boolean | void;
  /** Add or remove a tag across the multi-selected threads from the Bulk Action Bar. */
  OnBulkSetTag?: (tag: string, mode: 'add' | 'remove') => void;
  /** Invoked when a row hover quick-action icon is clicked (`MarkRead`, `MarkUnread`, `Archive`, `Reopen`, `Delete`, `Restore`, `PermanentDelete`). */
  OnRowQuickAction?: (threadID: string, action: InboxThreadActionKind) => void;
  /** True when `Empty Deleted` should be displayed in the header of the `Deleted` (`trash`) view. */
  CanEmptyTrash?: boolean;
  /** True while an `Empty Deleted` request is currently in flight. */
  IsEmptyingTrash?: boolean;
  /** Invoked when the user clicks `Empty Deleted` in the `Deleted` view header. */
  OnEmptyTrash?: () => void;
}

/** Standalone L1 Vanilla DOM Thread List controller. */
export class MJInboxThreadListController {
  private container: HTMLElement | null = null;
  private options: InboxThreadListControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly loadMoreListeners = new InboxDomListenerBag();
  private readonly bulkBarListeners = new InboxDomListenerBag();
  private readonly emptyStateListeners = new InboxDomListenerBag();
  private readonly filterBarId = `mj-inbox-list-filter-bar-${nextThreadListInstanceId++}`;
  private lastStreamScopeKey: string | null = null;
  private lastRenderFingerprint: string | null = null;
  private lastShellFingerprint: string | null = null;
  private lastBulkBarFingerprint: string | null = null;
  private readonly rowFingerprintById = new Map<string, string>();
  private readonly rowElById = new Map<string, HTMLButtonElement>();
  private readonly rowListenersById = new Map<string, InboxDomListenerBag>();
  private headerCountEl: HTMLElement | null = null;
  private bulkBarHostEl: HTMLElement | null = null;
  private unreadBtnEl: HTMLButtonElement | null = null;
  private triageAllBtnEl: HTMLButtonElement | null = null;
  private triageAllLabelEl: HTMLElement | null = null;
  private filterToggleBtnEl: HTMLButtonElement | null = null;
  private filterBarEl: HTMLElement | null = null;
  private filterInputEl: HTMLInputElement | null = null;
  private filterClearBtnEl: HTMLButtonElement | null = null;
  private filterStatusEl: HTMLElement | null = null;
  private attachmentsBtnEl: HTMLButtonElement | null = null;
  private densityBtnEl: HTMLButtonElement | null = null;
  private emptyTrashBtnEl: HTMLButtonElement | null = null;
  private isListFilterOpen = false;
  private listEl: HTMLElement | null = null;
  private emptyStateEl: HTMLElement | null = null;
  private emptyStateSubEl: HTMLElement | null = null;
  private emptyStateMode: 'none' | 'filtered' | 'empty' = 'none';
  private needsYouSectionEl: HTMLElement | null = null;
  private needsYouHeaderEl: HTMLElement | null = null;
  private needsYouTitleEl: HTMLElement | null = null;
  private secondaryDividerEl: HTMLElement | null = null;
  private loadMoreWrapEl: HTMLElement | null = null;
  private loadMoreBtnEl: HTMLButtonElement | null = null;
  private loadOlderBtnEl: HTMLButtonElement | null = null;
  private scrollSentinelEl: HTMLElement | null = null;
  private scrollObserver: IntersectionObserver | null = null;
  private lastAutoLoadTriggerLength = -1;
  private lastHandledScrollSeq = 0;
  private highlightClearTimer: ReturnType<typeof setTimeout> | null = null;
  private bulkPopoverMode: 'none' | 'snooze' | 'tags' = 'none';
  private bulkNewTagValue = '';
  private needsYouCollapsed = false;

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
      MultiSelectedThreadIDs: next.MultiSelectedThreadIDs
        ? [...next.MultiSelectedThreadIDs]
        : this.options.MultiSelectedThreadIDs,
    };
    if (typeof next.NeedsYouCollapsed === 'boolean') {
      this.needsYouCollapsed = next.NeedsYouCollapsed;
    }
    if ((this.options.ListFilterQuery ?? '').trim().length > 0) {
      this.isListFilterOpen = true;
    }
    if ((this.options.MultiSelectedThreadIDs?.length ?? 0) === 0 && this.bulkPopoverMode !== 'none') {
      this.bulkPopoverMode = 'none';
      this.bulkNewTagValue = '';
    }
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
      this.lastShellFingerprint === nextShellFp,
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
    const doc = this.container.ownerDocument;
    const activeEl = doc.activeElement;
    let restoreFilterFocus = false;
    let restoreFilterSelStart: number | null = null;
    let restoreFilterSelEnd: number | null = null;
    if (this.filterInputEl && activeEl === this.filterInputEl) {
      restoreFilterFocus = true;
      restoreFilterSelStart = this.filterInputEl.selectionStart;
      restoreFilterSelEnd = this.filterInputEl.selectionEnd;
    }
    if ((this.options.ListFilterQuery ?? '').trim().length > 0) {
      this.isListFilterOpen = true;
    }
    const prevListEl = this.listEl ?? this.container.querySelector<HTMLElement>('.mj-inbox-stream-list');
    const prevScrollTop = prevListEl ? prevListEl.scrollTop : 0;
    const scopeKey = `${this.options.ActiveView}|${this.options.ActiveChannelLabel ?? ''}`;
    const scopeChanged = this.lastStreamScopeKey !== null && this.lastStreamScopeKey !== scopeKey;
    this.lastStreamScopeKey = scopeKey;

    this.resetDomCaches();
    ClearEl(this.container);

    const pane = CreateEl(doc, 'section', 'mj-inbox-stream-pane');
    pane.setAttribute('aria-label', 'Message stream');
    pane.dataset['testid'] = 'inbox-thread-list';

    pane.appendChild(this.buildHeader(doc));
    if (this.options.OnListFilterQueryChange) {
      pane.appendChild(this.buildListFilterBar(doc));
    }
    const bulkBarHost = CreateEl(doc, 'div', 'mj-inbox-bulk-bar-host');
    this.bulkBarHostEl = bulkBarHost;
    this.renderBulkActionBar(doc);
    pane.appendChild(bulkBarHost);
    if (this.options.ActiveChannelLabel) {
      pane.appendChild(this.buildActiveFilterBar(doc, this.options.ActiveChannelLabel));
    }
    const listEl = this.buildList(doc);
    this.listEl = listEl;
    pane.appendChild(listEl);

    this.container.appendChild(pane);
    listEl.scrollTop = scopeChanged ? 0 : prevScrollTop;
    if (restoreFilterFocus && this.filterInputEl && !this.filterBarEl?.hidden) {
      this.filterInputEl.focus();
      if (restoreFilterSelStart !== null && restoreFilterSelEnd !== null) {
        try {
          this.filterInputEl.setSelectionRange(restoreFilterSelStart, restoreFilterSelEnd);
        } catch {
          // Ignore selection range errors on unsupported input types.
        }
      }
    }
    this.attachInfiniteScrollObserver();
    this.lastShellFingerprint = this.computeShellFingerprint();
    this.lastRenderFingerprint = this.computeRenderFingerprint();
    this.flushPendingScrollToSelected();
  }

  /** Open the inline Bulk Tag popover in the Bulk Action Bar (e.g. from right-click "New tag..."). */
  public OpenBulkTagPopover(): void {
    if (!this.container || this.getSelectedThreads().length === 0) return;
    this.bulkPopoverMode = 'tags';
    this.renderBulkActionBar(this.container.ownerDocument);
    const input = this.bulkBarHostEl?.querySelector<HTMLInputElement>('[data-testid="inbox-bulk-tag-input"]');
    input?.focus();
  }

  /** Close any open Snooze or Tags popover inside the Bulk Action Bar. */
  public CloseBulkPopover(): void {
    if (this.bulkPopoverMode === 'none') return;
    this.bulkPopoverMode = 'none';
    this.bulkNewTagValue = '';
    if (this.container) {
      this.renderBulkActionBar(this.container.ownerDocument);
    }
  }

  public Destroy(): void {
    this.resetDomCaches();
    this.lastStreamScopeKey = null;
    this.bulkPopoverMode = 'none';
    this.bulkNewTagValue = '';
    this.isListFilterOpen = false;
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private resetDomCaches(): void {
    this.clearDeepLinkHighlight();
    this.listeners.Clear();
    this.loadMoreListeners.Clear();
    this.bulkBarListeners.Clear();
    this.emptyStateListeners.Clear();
    for (const bag of this.rowListenersById.values()) {
      bag.Clear();
    }
    this.rowListenersById.clear();
    this.disconnectScrollObserver();
    this.rowFingerprintById.clear();
    this.rowElById.clear();
    this.headerCountEl = null;
    this.bulkBarHostEl = null;
    this.unreadBtnEl = null;
    this.triageAllBtnEl = null;
    this.triageAllLabelEl = null;
    this.filterToggleBtnEl = null;
    this.filterBarEl = null;
    this.filterInputEl = null;
    this.filterClearBtnEl = null;
    this.filterStatusEl = null;
    this.attachmentsBtnEl = null;
    this.densityBtnEl = null;
    this.emptyTrashBtnEl = null;
    this.listEl = null;
    this.emptyStateEl = null;
    this.emptyStateSubEl = null;
    this.emptyStateMode = 'none';
    this.needsYouSectionEl = null;
    this.needsYouHeaderEl = null;
    this.needsYouTitleEl = null;
    this.secondaryDividerEl = null;
    this.loadMoreWrapEl = null;
    this.loadMoreBtnEl = null;
    this.loadOlderBtnEl = null;
    this.scrollSentinelEl = null;
    this.lastAutoLoadTriggerLength = -1;
    this.lastShellFingerprint = null;
    this.lastRenderFingerprint = null;
    this.lastBulkBarFingerprint = null;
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
    const grouped = this.options.ShowNeedsYouSection
      ? PartitionNeedsYouThreads(this.options.Threads)
      : null;
    const hasNeedsYou = Boolean(grouped && grouped.NeedsYou.length > 0);
    return JSON.stringify([
      this.options.ActiveView,
      this.options.ActiveChannelLabel ?? '',
      Boolean(this.options.OnToggleHasAttachmentsOnly),
      Boolean(this.options.OnCollapseList),
      Boolean(this.options.ShowNeedsYouSection),
      hasNeedsYou,
      this.options.SecondarySectionLabel ?? '',
      this.needsYouCollapsed,
      Boolean(this.options.OnMarkAllNotificationsRead),
      Boolean(this.options.CanMarkAllNotificationsRead),
      Boolean(this.options.OnBatchTriageUnread),
      Boolean(this.options.OnListFilterQueryChange),
      Boolean(this.options.CanEmptyTrash && this.options.OnEmptyTrash),
      this.isMultiSelectEnabled(),
      Boolean(this.options.OnResolveParticipantAvatar),
    ]);
  }

  private computeBulkBarFingerprint(): string {
    const selectedThreads = this.getSelectedThreads();
    if (selectedThreads.length === 0) {
      return 'empty';
    }
    const channelTypes = this.options.ChannelTypes;
    return JSON.stringify([
      this.bulkPopoverMode,
      Boolean(this.options.IsBulkActionPending),
      Boolean(this.options.CanTagThreads && this.options.OnBulkSetTag),
      this.options.Threads.length,
      (this.options.AvailableTags ?? []).join('|'),
      selectedThreads.map((t) => {
        const caps = ResolveThreadCapabilities(t, channelTypes);
        return [
          this.normalizeRowKey(t.ID),
          t.IsRead ? 1 : 0,
          t.IsStarred ? 1 : 0,
          t.Status,
          (t.Tags ?? []).join(','),
          t.ChannelDisplayName ?? '',
          t.SourceChannelKind ?? '',
          caps.SupportsArchive ? 1 : 0,
          caps.SupportsDelete ? 1 : 0,
          caps.SupportsTrash ? 1 : 0,
          caps.SupportsRestoreFromTrash ? 1 : 0,
          caps.SupportsSnooze ? 1 : 0,
          caps.SupportsStar ? 1 : 0,
          caps.SupportsTags ? 1 : 0,
        ];
      }),
    ]);
  }

  private clearRowListeners(rowKey: string): void {
    const existing = this.rowListenersById.get(rowKey);
    if (existing) {
      existing.Clear();
      this.rowListenersById.delete(rowKey);
    }
  }

  private acquireRowListeners(rowKey: string): InboxDomListenerBag {
    this.clearRowListeners(rowKey);
    const bag = new InboxDomListenerBag();
    this.rowListenersById.set(rowKey, bag);
    return bag;
  }

  private getProviderRendererRegistry(): InboxProviderRendererRegistry {
    return this.options.ProviderRendererRegistry ?? DefaultInboxProviderRendererRegistry;
  }

  private computeRowFingerprintWithRegistry(thread: InboxThreadModel, threshold: number): string {
    const base = ComputeInboxThreadRowFingerprint(thread, threshold);
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const capBits = `c${caps.SupportsArchive ? 1 : 0}${caps.SupportsDelete ? 1 : 0}${caps.SupportsTrash ? 1 : 0}${caps.SupportsRestoreFromTrash ? 1 : 0}`;
    const registry = this.getProviderRendererRegistry();
    const hasCustom = registry.HasRowRenderer(thread.ChannelDriverClass);
    const cacheKey = registry.GetCacheKey();
    if (hasCustom) {
      const isSelected = InboxIdsEqual(this.options.SelectedThreadID, thread.ID);
      const isMulti = this.getSelectedThreadKeySet().has(this.normalizeRowKey(thread.ID));
      return `${base}|${capBits}|customRow:${cacheKey}:s${isSelected ? 1 : 0}:m${isMulti ? 1 : 0}:d${this.options.Density}`;
    }
    return `${base}|${capBits}|defaultRow:${cacheKey}`;
  }

  private computeRenderFingerprint(): string {
    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    const showLoadMore = this.shouldShowLoadMore();
    const showLoadOlder = this.shouldShowLoadOlderHistory();
    const selfAddresses = (this.options.CurrentUserAddresses ?? [])
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean)
      .sort();
    const multiSelectedKeys = (this.options.MultiSelectedThreadIDs ?? [])
      .map((id) => this.normalizeRowKey(id))
      .sort();
    return JSON.stringify([
      this.options.ActiveView,
      this.options.ActiveChannelLabel ?? '',
      this.options.UnreadOnly,
      Boolean(this.options.HasAttachmentsOnly),
      this.options.Density,
      Boolean(this.options.OnCollapseList),
      Boolean(this.options.ShowNeedsYouSection),
      this.needsYouCollapsed,
      Boolean(this.options.OnMarkAllNotificationsRead),
      Boolean(this.options.CanMarkAllNotificationsRead),
      Boolean(this.options.OnBatchTriageUnread),
      this.options.UnreadUntriagedCount ?? 0,
      Boolean(this.options.IsBatchTriagingUnread),
      this.options.BatchTriageProgressLabel ?? '',
      Boolean(this.options.IsBatchTriageDisabled),
      this.options.MaxBatchTriageUnread ?? DEFAULT_MAX_BATCH_TRIAGE_UNREAD,
      Boolean(this.options.OnListFilterQueryChange),
      this.options.ListFilterQuery ?? '',
      this.isListFilterOpen,
      Boolean(this.options.OnResolveParticipantAvatar),
      Boolean(this.options.OnChannelEyebrowClick),
      this.getProviderRendererRegistry().GetCacheKey(),
      selfAddresses,
      this.options.SelectedThreadID ? this.normalizeRowKey(this.options.SelectedThreadID) : '',
      multiSelectedKeys,
      this.computeBulkBarFingerprint(),
      showLoadMore,
      showLoadMore ? this.options.TotalCount : null,
      Boolean(this.options.IsLoadingMoreThreads),
      showLoadOlder,
      Boolean(this.options.IsLoadingOlderHistory),
      this.options.OlderHistoryHint ?? '',
      this.options.Threads.map((t) => this.computeRowFingerprintWithRegistry(t, threshold)),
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
    this.renderBulkActionBar(doc);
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
    this.syncTriageButtonInPlace();
    this.syncListFilterControlsInPlace();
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
    if (this.emptyTrashBtnEl) {
      const isDisabled = this.options.Threads.length === 0 || Boolean(this.options.IsEmptyingTrash);
      this.emptyTrashBtnEl.disabled = isDisabled;
      const labelEl = this.emptyTrashBtnEl.querySelector<HTMLElement>('.mj-inbox-empty-trash-label');
      const nextLabel = this.options.IsEmptyingTrash ? 'Emptying…' : 'Empty Deleted';
      if (labelEl && labelEl.textContent !== nextLabel) {
        labelEl.textContent = nextLabel;
      }
    }
    if (this.listEl && this.listEl.dataset['density'] !== this.options.Density) {
      this.listEl.dataset['density'] = this.options.Density;
    }
    if (this.listEl) {
      const multiActive = String(this.getSelectedThreadKeySet().size > 0);
      if (this.listEl.dataset['multiselectActive'] !== multiActive) {
        this.listEl.dataset['multiselectActive'] = multiActive;
      }
    }
  }

  private isMultiSelectEnabled(): boolean {
    return Boolean(
      this.options.OnToggleMultiSelectThread ||
      this.options.OnShiftSelectThread ||
      (this.options.MultiSelectedThreadIDs && this.options.MultiSelectedThreadIDs.length > 0),
    );
  }

  private getSelectedThreadKeySet(): Set<string> {
    const set = new Set<string>();
    for (const id of this.options.MultiSelectedThreadIDs ?? []) {
      const key = this.normalizeRowKey(id);
      if (key) set.add(key);
    }
    return set;
  }

  private getSelectedThreads(): InboxThreadModel[] {
    const keySet = this.getSelectedThreadKeySet();
    if (keySet.size === 0) return [];
    return this.options.Threads.filter((t) => keySet.has(this.normalizeRowKey(t.ID)));
  }

  private reconcileRowsInPlace(doc: Document): void {
    if (!this.listEl) return;
    if (this.options.Threads.length === 0) {
      for (const [key, el] of [...this.rowElById.entries()]) {
        this.clearRowListeners(key);
        el.remove();
        this.rowElById.delete(key);
        this.rowFingerprintById.delete(key);
      }
      if (this.needsYouSectionEl) {
        this.needsYouSectionEl.remove();
        this.needsYouSectionEl = null;
        this.needsYouHeaderEl = null;
        this.needsYouTitleEl = null;
      }
      if (this.secondaryDividerEl) {
        this.secondaryDividerEl.remove();
        this.secondaryDividerEl = null;
      }
      const activeFilter = (this.options.ListFilterQuery ?? '').trim();
      const targetMode: 'filtered' | 'empty' =
        activeFilter.length > 0 && this.options.OnListFilterQueryChange ? 'filtered' : 'empty';
      if (this.emptyStateEl && this.emptyStateMode === targetMode && this.listEl.contains(this.emptyStateEl)) {
        if (targetMode === 'filtered' && this.emptyStateSubEl) {
          const nextSub = `No loaded threads match "${activeFilter}".`;
          if (this.emptyStateSubEl.textContent !== nextSub) {
            this.emptyStateSubEl.textContent = nextSub;
          }
        }
        return;
      }
      this.clearEmptyStateEl();
      const empty = this.buildEmptyState(doc);
      this.emptyStateEl = empty;
      this.listEl.insertBefore(empty, this.loadMoreWrapEl ?? null);
      return;
    }

    this.clearEmptyStateEl();
    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    const multiSelectedKeys = this.getSelectedThreadKeySet();

    if (this.needsYouSectionEl && this.options.ShowNeedsYouSection) {
      const { NeedsYou, Chronological } = PartitionNeedsYouThreads(this.options.Threads);
      if (this.needsYouTitleEl) {
        const nextTitle = `Needs you (${NeedsYou.length})`;
        if (this.needsYouTitleEl.textContent !== nextTitle) {
          this.needsYouTitleEl.textContent = nextTitle;
        }
      }
      const visibleAll = this.needsYouCollapsed ? Chronological : [...NeedsYou, ...Chronological];
      const nextKeys = new Set(visibleAll.map((t) => this.normalizeRowKey(t.ID)));
      for (const [key, el] of [...this.rowElById.entries()]) {
        if (!nextKeys.has(key)) {
          this.clearRowListeners(key);
          el.remove();
          this.rowElById.delete(key);
          this.rowFingerprintById.delete(key);
        }
      }
      if (!this.needsYouCollapsed) {
        this.reconcileRowSliceInContainer(
          doc,
          this.needsYouSectionEl,
          this.needsYouHeaderEl?.nextSibling ?? null,
          NeedsYou,
          threshold,
          multiSelectedKeys,
        );
      }
      if (Chronological.length > 0) {
        if (!this.secondaryDividerEl) {
          const dividerLabel = this.options.SecondarySectionLabel ?? 'All Messages';
          const divider = CreateEl(doc, 'div', 'mj-inbox-section-header mj-inbox-section-divider');
          divider.dataset['testid'] = 'inbox-secondary-section-header';
          divider.appendChild(CreateEl(doc, 'span', 'mj-inbox-section-title', dividerLabel));
          this.secondaryDividerEl = divider;
          this.listEl.insertBefore(divider, this.needsYouSectionEl.nextSibling);
        }
        this.reconcileRowSliceInContainer(
          doc,
          this.listEl,
          this.secondaryDividerEl.nextSibling,
          Chronological,
          threshold,
          multiSelectedKeys,
        );
      } else if (this.secondaryDividerEl) {
        this.secondaryDividerEl.remove();
        this.secondaryDividerEl = null;
      }
      return;
    }

    const nextKeys = new Set(this.options.Threads.map((t) => this.normalizeRowKey(t.ID)));
    for (const [key, el] of [...this.rowElById.entries()]) {
      if (!nextKeys.has(key)) {
        el.remove();
        this.rowElById.delete(key);
        this.rowFingerprintById.delete(key);
      }
    }
    this.reconcileRowSliceInContainer(
      doc,
      this.listEl,
      this.listEl.firstChild,
      this.options.Threads,
      threshold,
      multiSelectedKeys,
    );
  }

  private reconcileRowSliceInContainer(
    doc: Document,
    container: HTMLElement,
    initialCursor: ChildNode | null,
    threads: ReadonlyArray<InboxThreadModel>,
    threshold: number,
    multiSelectedKeys: Set<string>,
  ): void {
    let cursor = initialCursor;
    for (const thread of threads) {
      const key = this.normalizeRowKey(thread.ID);
      const fingerprint = this.computeRowFingerprintWithRegistry(thread, threshold);
      const existingEl = this.rowElById.get(key);
      const existingFp = this.rowFingerprintById.get(key);
      let rowEl: HTMLButtonElement;

      if (existingEl && existingFp === fingerprint) {
        const selectedAttr = String(InboxIdsEqual(this.options.SelectedThreadID, thread.ID));
        if (existingEl.getAttribute('aria-selected') !== selectedAttr) {
          existingEl.setAttribute('aria-selected', selectedAttr);
        }
        const isMulti = multiSelectedKeys.has(key);
        const multiAttr = String(isMulti);
        if (existingEl.dataset['multiSelected'] !== multiAttr) {
          existingEl.dataset['multiSelected'] = multiAttr;
        }
        if (isMulti) {
          existingEl.setAttribute('aria-description', 'Selected for bulk actions. Press Space to toggle.');
        } else {
          existingEl.removeAttribute('aria-description');
        }
        const cb = existingEl.querySelector<HTMLElement>('.mj-inbox-thread-checkbox');
        if (cb && cb.dataset['checked'] !== multiAttr) {
          cb.dataset['checked'] = multiAttr;
        }
        rowEl = existingEl;
      } else {
        const freshRow = this.buildThreadRow(doc, thread, threshold, multiSelectedKeys.has(key));
        if (existingEl) {
          if (cursor === existingEl) {
            cursor = freshRow;
          }
          existingEl.replaceWith(freshRow);
        }
        this.rowElById.set(key, freshRow);
        this.rowFingerprintById.set(key, fingerprint);
        rowEl = freshRow;
      }

      if (rowEl === cursor) {
        cursor = cursor.nextSibling;
      } else {
        container.insertBefore(rowEl, cursor);
      }
    }
  }

  private reconcileLoadMoreFooter(doc: Document): void {
    if (!this.listEl) return;
    const showMore = this.options.Threads.length > 0 && this.shouldShowLoadMore();
    const showOlder = this.options.Threads.length > 0 && this.shouldShowLoadOlderHistory();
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

  private formatBatchTriageLabel(): string {
    return this.options.IsBatchTriagingUnread
      ? (this.options.BatchTriageProgressLabel ?? 'Triaging...')
      : 'AI Triage Unread';
  }

  private formatBatchTriageTooltip(): string {
    const unreadUntriagedCount = this.options.UnreadUntriagedCount ?? 0;
    const maxBatch = this.options.MaxBatchTriageUnread ?? DEFAULT_MAX_BATCH_TRIAGE_UNREAD;
    if (unreadUntriagedCount > 0) {
      const batchCount = Math.min(unreadUntriagedCount, maxBatch);
      return `Run AI triage on ${batchCount} unread conversation${unreadUntriagedCount === 1 ? '' : 's'}`;
    }
    return 'No untriaged unread threads in the current view';
  }

  private isBatchTriageDisabled(): boolean {
    return (
      Boolean(this.options.IsBatchTriagingUnread) ||
      (this.options.UnreadUntriagedCount ?? 0) === 0 ||
      Boolean(this.options.IsBatchTriageDisabled)
    );
  }

  private syncTriageButtonInPlace(): void {
    if (!this.triageAllBtnEl) return;
    const label = this.formatBatchTriageLabel();
    const disabled = this.isBatchTriageDisabled();
    const title = this.formatBatchTriageTooltip();
    if (this.triageAllLabelEl && this.triageAllLabelEl.textContent !== label) {
      this.triageAllLabelEl.textContent = label;
    }
    if (this.triageAllBtnEl.disabled !== disabled) {
      this.triageAllBtnEl.disabled = disabled;
    }
    if (this.triageAllBtnEl.title !== title) {
      this.triageAllBtnEl.title = title;
    }
  }

  private formatListFilterStatusText(): string {
    const activeFilter = (this.options.ListFilterQuery ?? '').trim();
    if (!activeFilter) return '';
    const count = this.options.Threads.length;
    if (count === 0) {
      return `No matching messages for "${activeFilter}".`;
    }
    return `${count} matching ${count === 1 ? 'message' : 'messages'}.`;
  }

  private syncListFilterControlsInPlace(): void {
    const query = this.options.ListFilterQuery ?? '';
    const isExpanded = this.isListFilterOpen || query.trim().length > 0;
    if (this.filterToggleBtnEl) {
      const activeStr = String(isExpanded);
      if (this.filterToggleBtnEl.getAttribute('aria-expanded') !== activeStr) {
        this.filterToggleBtnEl.setAttribute('aria-expanded', activeStr);
      }
    }
    if (this.filterBarEl) {
      this.filterBarEl.hidden = !isExpanded;
    }
    if (this.filterInputEl && this.filterInputEl.value !== query) {
      this.filterInputEl.value = query;
    }
    if (this.filterClearBtnEl) {
      this.filterClearBtnEl.hidden = query.length === 0;
    }
    if (this.filterStatusEl) {
      const nextStatus = this.formatListFilterStatusText();
      if (this.filterStatusEl.textContent !== nextStatus) {
        this.filterStatusEl.textContent = nextStatus;
      }
    }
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
    if (this.options.ActiveView === 'trash' && this.options.CanEmptyTrash && this.options.OnEmptyTrash) {
      const emptyTrashBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-btn-danger-subtle',
        '',
        'inbox-empty-trash-btn',
      );
      emptyTrashBtn.dataset['skipAutoMarkRead'] = 'true';
      emptyTrashBtn.title = 'Permanently delete all items in Deleted';
      emptyTrashBtn.disabled = this.options.Threads.length === 0 || Boolean(this.options.IsEmptyingTrash);
      const trashIcon = CreateEl(doc, 'i', 'fa-solid fa-trash-can');
      trashIcon.setAttribute('aria-hidden', 'true');
      const trashLabel = CreateEl(
        doc,
        'span',
        'mj-inbox-empty-trash-label',
        this.options.IsEmptyingTrash ? 'Emptying…' : 'Empty Deleted',
      );
      emptyTrashBtn.append(trashIcon, trashLabel);
      this.emptyTrashBtnEl = emptyTrashBtn;
      this.listeners.Add(emptyTrashBtn, 'click', () => {
        if (!emptyTrashBtn.disabled) {
          this.options.OnEmptyTrash?.();
        }
      });
      controls.appendChild(emptyTrashBtn);
    }
    if (this.options.OnMarkAllNotificationsRead) {
      const markAllBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        'Mark all read',
        'inbox-mark-all-notifications-read-btn',
      );
      markAllBtn.disabled = !this.options.CanMarkAllNotificationsRead;
      this.listeners.Add(markAllBtn, 'click', () => {
        this.options.OnMarkAllNotificationsRead?.();
      });
      controls.appendChild(markAllBtn);
    }
    if (this.options.OnBatchTriageUnread) {
      const triageAllBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-triage-unread-btn',
        '',
        'inbox-triage-unread-btn',
      );
      triageAllBtn.dataset['skipAutoMarkRead'] = 'true';
      const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
      sparkIcon.setAttribute('aria-hidden', 'true');
      const labelSpan = CreateEl(doc, 'span', undefined, this.formatBatchTriageLabel());
      triageAllBtn.append(sparkIcon, labelSpan);
      triageAllBtn.disabled = this.isBatchTriageDisabled();
      triageAllBtn.title = this.formatBatchTriageTooltip();
      this.triageAllBtnEl = triageAllBtn;
      this.triageAllLabelEl = labelSpan;
      this.listeners.Add(triageAllBtn, 'click', () => {
        if (!triageAllBtn.disabled) {
          this.options.OnBatchTriageUnread?.();
        }
      });
      controls.appendChild(triageAllBtn);
    }
    if (this.options.OnListFilterQueryChange) {
      const isExpanded = this.isListFilterOpen || (this.options.ListFilterQuery ?? '').trim().length > 0;
      const filterBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-list-filter-toggle',
        '',
        'inbox-list-filter-toggle',
      );
      filterBtn.dataset['skipAutoMarkRead'] = 'true';
      filterBtn.setAttribute('aria-expanded', String(isExpanded));
      filterBtn.setAttribute('aria-controls', this.filterBarId);
      filterBtn.setAttribute('aria-label', 'Filter loaded messages');
      filterBtn.title = 'Filter loaded messages';
      const filterIcon = CreateEl(doc, 'i', 'fa-solid fa-magnifying-glass');
      filterIcon.setAttribute('aria-hidden', 'true');
      filterBtn.appendChild(filterIcon);
      this.filterToggleBtnEl = filterBtn;
      this.listeners.Add(filterBtn, 'click', () => {
        const currentlyOpen =
          this.isListFilterOpen || (this.options.ListFilterQuery ?? '').trim().length > 0;
        if (currentlyOpen) {
          this.isListFilterOpen = false;
          if ((this.options.ListFilterQuery ?? '').length > 0) {
            this.options.ListFilterQuery = '';
            this.syncListFilterControlsInPlace();
            this.lastRenderFingerprint = this.computeRenderFingerprint();
            this.options.OnListFilterQueryChange?.('');
          } else {
            this.syncListFilterControlsInPlace();
            this.lastRenderFingerprint = this.computeRenderFingerprint();
          }
        } else {
          this.isListFilterOpen = true;
          this.syncListFilterControlsInPlace();
          this.lastRenderFingerprint = this.computeRenderFingerprint();
          this.filterInputEl?.focus();
        }
      });
      controls.appendChild(filterBtn);
    }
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

  private buildListFilterBar(doc: Document): HTMLElement {
    const query = this.options.ListFilterQuery ?? '';
    const isExpanded = this.isListFilterOpen || query.trim().length > 0;
    const bar = CreateEl(doc, 'div', 'mj-inbox-list-filter-bar');
    bar.id = this.filterBarId;
    bar.dataset['testid'] = 'inbox-list-filter-bar';
    bar.hidden = !isExpanded;
    this.filterBarEl = bar;

    const field = CreateEl(doc, 'div', 'mj-inbox-list-filter-field');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-magnifying-glass mj-inbox-list-filter-icon');
    icon.setAttribute('aria-hidden', 'true');

    const input = doc.createElement('input');
    input.type = 'search';
    input.className = 'mj-inbox-list-filter-input';
    input.dataset['testid'] = 'inbox-list-filter-input';
    input.placeholder = 'Filter messages...';
    input.setAttribute('aria-label', 'Filter loaded messages');
    input.autocomplete = 'off';
    input.value = query;
    this.filterInputEl = input;

    const clearBtn = CreateBtn(doc, 'mj-inbox-list-filter-clear', '', 'inbox-list-filter-clear');
    clearBtn.setAttribute('aria-label', 'Clear filter');
    clearBtn.title = 'Clear filter';
    clearBtn.hidden = query.length === 0;
    const clearIcon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
    clearIcon.setAttribute('aria-hidden', 'true');
    clearBtn.appendChild(clearIcon);
    this.filterClearBtnEl = clearBtn;

    this.listeners.Add(input, 'input', () => {
      const nextValue = input.value;
      clearBtn.hidden = nextValue.length === 0;
      this.options.ListFilterQuery = nextValue;
      this.options.OnListFilterQueryChange?.(nextValue);
    });

    this.listeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key !== 'Escape') return;
      keyEvt.preventDefault();
      keyEvt.stopPropagation();
      if (input.value.length > 0) {
        input.value = '';
        clearBtn.hidden = true;
        this.options.ListFilterQuery = '';
        this.options.OnListFilterQueryChange?.('');
        input.focus();
      } else {
        this.isListFilterOpen = false;
        this.syncListFilterControlsInPlace();
        this.lastRenderFingerprint = this.computeRenderFingerprint();
        this.filterToggleBtnEl?.focus();
      }
    });

    this.listeners.Add(clearBtn, 'click', () => {
      input.value = '';
      clearBtn.hidden = true;
      this.options.ListFilterQuery = '';
      this.options.OnListFilterQueryChange?.('');
      input.focus();
    });

    const statusEl = CreateEl(doc, 'span', 'mj-inbox-sr-only', this.formatListFilterStatusText());
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.dataset['testid'] = 'inbox-list-filter-status';
    this.filterStatusEl = statusEl;

    field.append(icon, input, clearBtn);
    bar.append(field, statusEl);
    return bar;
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

  private renderBulkActionBar(doc: Document): void {
    const host = this.bulkBarHostEl;
    if (!host) return;
    const nextFp = this.computeBulkBarFingerprint();
    const selectedThreads = this.getSelectedThreads();

    if (selectedThreads.length === 0) {
      if (this.lastBulkBarFingerprint === 'empty' && host.style.display === 'none') {
        return;
      }
      this.bulkBarListeners.Clear();
      ClearEl(host);
      host.style.display = 'none';
      this.lastBulkBarFingerprint = 'empty';
      return;
    }

    if (this.lastBulkBarFingerprint === nextFp && host.childElementCount > 0 && host.style.display !== 'none') {
      return;
    }

    // L2: Preserve active focus & text input caret when background updates rebuild the bulk bar.
    const activeEl = doc.activeElement;
    let restoreFocusTestId: string | null = null;
    let restoreSelectionStart: number | null = null;
    let restoreSelectionEnd: number | null = null;
    if (activeEl instanceof HTMLElement && host.contains(activeEl)) {
      restoreFocusTestId = activeEl.dataset['testid'] ?? null;
      if (activeEl instanceof HTMLInputElement) {
        restoreSelectionStart = activeEl.selectionStart;
        restoreSelectionEnd = activeEl.selectionEnd;
      }
    }

    this.bulkBarListeners.Clear();
    ClearEl(host);
    host.style.display = '';

    const summary = SummarizeBulkThreadSelection(selectedThreads);
    const bar = CreateEl(doc, 'div', 'mj-inbox-bulk-bar');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', `${summary.Count} conversations selected`);
    bar.dataset['testid'] = 'inbox-bulk-action-bar';

    bar.appendChild(this.buildBulkBarHeaderRow(doc, summary));
    bar.appendChild(this.buildBulkBarActionsRow(doc, summary));

    if (this.bulkPopoverMode === 'snooze') {
      bar.appendChild(this.buildBulkSnoozePopover(doc));
    } else if (this.bulkPopoverMode === 'tags') {
      const tagEligibleThreads = EvaluateBulkActionEligibility(
        selectedThreads,
        'AddTag',
        this.options.ChannelTypes,
        { HasTagHandler: Boolean(this.options.CanTagThreads && this.options.OnBulkSetTag) },
      ).EligibleThreads;
      bar.appendChild(this.buildBulkTagsPopover(doc, tagEligibleThreads));
    }

    host.appendChild(bar);
    this.lastBulkBarFingerprint = nextFp;

    if (restoreFocusTestId) {
      const escaped = restoreFocusTestId.replace(/["\\]/g, '\\$&');
      const nextFocused = host.querySelector<HTMLElement>(`[data-testid="${escaped}"]`);
      if (nextFocused) {
        nextFocused.focus();
        if (
          nextFocused instanceof HTMLInputElement &&
          restoreSelectionStart !== null &&
          restoreSelectionEnd !== null
        ) {
          try {
            nextFocused.setSelectionRange(restoreSelectionStart, restoreSelectionEnd);
          } catch {
            // Ignore selection range errors on unsupported input types.
          }
        }
      }
    }
  }

  private buildBulkBarHeaderRow(
    doc: Document,
    summary: ReturnType<typeof SummarizeBulkThreadSelection>,
  ): HTMLElement {
    const topRow = CreateEl(doc, 'div', 'mj-inbox-bulk-bar-top');
    const left = CreateEl(doc, 'div', 'mj-inbox-bulk-bar-left');
    const allVisibleSelected =
      this.options.Threads.length > 0 && summary.Count >= this.options.Threads.length;

    const selectAllBtn = CreateBtn(
      doc,
      'mj-inbox-bulk-select-all-check',
      '',
      'inbox-bulk-select-all-btn',
    );
    selectAllBtn.setAttribute('role', 'checkbox');
    selectAllBtn.setAttribute('aria-checked', allVisibleSelected ? 'true' : 'mixed');
    selectAllBtn.title = allVisibleSelected ? 'Clear selection' : 'Select all visible threads';
    selectAllBtn.setAttribute('aria-label', selectAllBtn.title);
    const checkIcon = CreateEl(
      doc,
      'i',
      allVisibleSelected ? 'fa-solid fa-check' : 'fa-solid fa-minus',
    );
    checkIcon.setAttribute('aria-hidden', 'true');
    selectAllBtn.appendChild(checkIcon);
    this.bulkBarListeners.Add(selectAllBtn, 'click', () => {
      if (allVisibleSelected) {
        this.options.OnClearMultiSelect?.();
      } else {
        this.options.OnSelectAllVisibleThreads?.();
      }
    });

    const countBadge = CreateEl(
      doc,
      'span',
      'mj-inbox-bulk-count',
      `${summary.Count} selected`,
    );
    countBadge.dataset['testid'] = 'inbox-bulk-count';
    left.append(selectAllBtn, countBadge);

    if (summary.IsHeterogeneous) {
      const providersPill = CreateEl(
        doc,
        'span',
        'mj-inbox-bulk-providers-pill',
        summary.ProviderNames.join(' · '),
      );
      providersPill.dataset['testid'] = 'inbox-bulk-providers';
      providersPill.title = `Cross-provider selection: ${summary.ProviderNames.join(', ')}`;
      left.appendChild(providersPill);
    }

    const right = CreateEl(doc, 'div', 'mj-inbox-bulk-bar-right');
    if (!allVisibleSelected && this.options.OnSelectAllVisibleThreads) {
      const selAllLink = CreateBtn(
        doc,
        'mj-inbox-link-btn mj-inbox-bulk-select-all-link',
        `Select all (${this.options.Threads.length})`,
        'inbox-bulk-select-all-link',
      );
      this.bulkBarListeners.Add(selAllLink, 'click', () => {
        this.options.OnSelectAllVisibleThreads?.();
      });
      right.appendChild(selAllLink);
    }

    const clearBtn = CreateBtn(
      doc,
      'mj-inbox-icon-btn mj-inbox-bulk-clear-btn',
      '',
      'inbox-bulk-clear-btn',
    );
    clearBtn.title = 'Clear selection (Esc)';
    clearBtn.setAttribute('aria-label', 'Clear selection');
    const clearIcon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
    clearIcon.setAttribute('aria-hidden', 'true');
    clearBtn.appendChild(clearIcon);
    this.bulkBarListeners.Add(clearBtn, 'click', () => {
      this.bulkPopoverMode = 'none';
      this.options.OnClearMultiSelect?.();
    });
    right.appendChild(clearBtn);

    topRow.append(left, right);
    return topRow;
  }

  private buildBulkActionBtn(
    doc: Document,
    config: {
      TestId: string;
      IconClass: string;
      Label: string;
      Tooltip: string;
      Disabled: boolean;
      Pressed?: boolean;
      PartialBadge?: string | null;
      OnClick: () => void;
    },
  ): HTMLButtonElement {
    const btn = CreateBtn(doc, 'mj-inbox-bulk-action-btn', '', config.TestId);
    btn.title = config.Tooltip;
    btn.setAttribute('aria-label', config.Tooltip);
    btn.disabled = config.Disabled;
    if (config.Pressed !== undefined) {
      btn.setAttribute('aria-expanded', String(config.Pressed));
      btn.setAttribute('aria-pressed', String(config.Pressed));
    }
    const icon = CreateEl(doc, 'i', config.IconClass);
    icon.setAttribute('aria-hidden', 'true');
    btn.append(icon, CreateEl(doc, 'span', 'mj-inbox-bulk-action-label', config.Label));
    if (config.PartialBadge) {
      btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-bulk-action-partial', config.PartialBadge));
    }
    this.bulkBarListeners.Add(btn, 'click', () => {
      if (!btn.disabled) config.OnClick();
    });
    return btn;
  }

  private buildBulkBarActionsRow(
    doc: Document,
    summary: ReturnType<typeof SummarizeBulkThreadSelection>,
  ): HTMLElement {
    const actionsRow = CreateEl(doc, 'div', 'mj-inbox-bulk-bar-actions');
    const pending = Boolean(this.options.IsBulkActionPending);
    const channelTypes = this.options.ChannelTypes;
    const threads = summary.Threads;

    const readAction: InboxThreadActionKind = summary.UnreadCount > 0 ? 'MarkRead' : 'MarkUnread';
    const readElig = EvaluateBulkActionEligibility(threads, readAction, channelTypes);
    actionsRow.appendChild(
      this.buildBulkActionBtn(doc, {
        TestId: 'inbox-bulk-toggle-read-btn',
        IconClass: readAction === 'MarkRead' ? 'fa-regular fa-envelope-open' : 'fa-regular fa-envelope',
        Label: readAction === 'MarkRead' ? 'Read' : 'Unread',
        Tooltip:
          readElig.DisabledReason ??
          readElig.PartialSupportNote ??
          (readAction === 'MarkRead' ? 'Mark selected as read' : 'Mark selected as unread'),
        Disabled: pending || !readElig.CanExecute,
        PartialBadge:
          readElig.UnsupportedThreads.length > 0 && readElig.CanExecute
            ? `${readElig.EligibleThreads.length}/${threads.length}`
            : null,
        OnClick: () => {
          this.bulkPopoverMode = 'none';
          this.options.OnBulkThreadAction?.(readAction);
        },
      }),
    );

    if (this.options.ActiveView === 'trash' || (threads.length > 0 && threads.every((t) => t.Status === 'Trash'))) {
      const restoreElig = EvaluateBulkActionEligibility(threads, 'Restore', channelTypes);
      if (restoreElig.CanExecute) {
        actionsRow.appendChild(
          this.buildBulkActionBtn(doc, {
            TestId: 'inbox-bulk-restore-btn',
            IconClass: 'fa-solid fa-rotate-left',
            Label: 'Restore',
            Tooltip: restoreElig.PartialSupportNote ?? 'Restore selected items to Inbox',
            Disabled: pending || !restoreElig.CanExecute,
            PartialBadge:
              restoreElig.UnsupportedThreads.length > 0 && restoreElig.CanExecute
                ? `${restoreElig.EligibleThreads.length}/${threads.length}`
                : null,
            OnClick: () => {
              this.bulkPopoverMode = 'none';
              this.options.OnBulkThreadAction?.('Restore');
            },
          }),
        );
      }

      const permDeleteElig = EvaluateBulkActionEligibility(threads, 'PermanentDelete', channelTypes);
      if (permDeleteElig.CanExecute) {
        actionsRow.appendChild(
          this.buildBulkActionBtn(doc, {
            TestId: 'inbox-bulk-permanent-delete-btn',
            IconClass: 'fa-solid fa-trash-can',
            Label: 'Delete Permanently',
            Tooltip: permDeleteElig.PartialSupportNote ?? 'Permanently delete selected items',
            Disabled: pending || !permDeleteElig.CanExecute,
            PartialBadge:
              permDeleteElig.UnsupportedThreads.length > 0 && permDeleteElig.CanExecute
                ? `${permDeleteElig.EligibleThreads.length}/${threads.length}`
                : null,
            OnClick: () => {
              this.bulkPopoverMode = 'none';
              this.options.OnBulkThreadAction?.('PermanentDelete');
            },
          }),
        );
      }
      return actionsRow;
    }

    const archiveAction = ResolveBulkToggleAction(threads, 'archive', channelTypes);
    const archiveElig = EvaluateBulkActionEligibility(threads, archiveAction, channelTypes);
    if (archiveElig.CanExecute) {
      actionsRow.appendChild(
        this.buildBulkActionBtn(doc, {
          TestId: 'inbox-bulk-archive-btn',
          IconClass: archiveAction === 'Archive' ? 'fa-solid fa-box-archive' : 'fa-solid fa-box-open',
          Label: archiveAction === 'Archive' ? 'Archive' : 'Reopen',
          Tooltip:
            archiveElig.DisabledReason ??
            archiveElig.PartialSupportNote ??
            (archiveAction === 'Archive' ? 'Archive selected threads' : 'Reopen selected threads'),
          Disabled: pending || !archiveElig.CanExecute,
          PartialBadge:
            archiveElig.UnsupportedThreads.length > 0 && archiveElig.CanExecute
              ? `${archiveElig.EligibleThreads.length}/${threads.length}`
              : null,
          OnClick: () => {
            this.bulkPopoverMode = 'none';
            this.options.OnBulkThreadAction?.(archiveAction);
          },
        }),
      );
    }

    const deleteElig = EvaluateBulkActionEligibility(threads, 'Delete', channelTypes);
    if (deleteElig.CanExecute) {
      actionsRow.appendChild(
        this.buildBulkActionBtn(doc, {
          TestId: 'inbox-bulk-delete-btn',
          IconClass: 'fa-regular fa-trash-can',
          Label: 'Delete',
          Tooltip:
            deleteElig.DisabledReason ??
            deleteElig.PartialSupportNote ??
            'Delete selected threads',
          Disabled: pending || !deleteElig.CanExecute,
          PartialBadge:
            deleteElig.UnsupportedThreads.length > 0 && deleteElig.CanExecute
              ? `${deleteElig.EligibleThreads.length}/${threads.length}`
              : null,
          OnClick: () => {
            this.bulkPopoverMode = 'none';
            this.options.OnBulkThreadAction?.('Delete');
          },
        }),
      );
    }

    const snoozeElig = EvaluateBulkActionEligibility(threads, 'Snooze', channelTypes);
    actionsRow.appendChild(
      this.buildBulkActionBtn(doc, {
        TestId: 'inbox-bulk-snooze-btn',
        IconClass: 'fa-regular fa-clock',
        Label: 'Snooze',
        Tooltip: snoozeElig.DisabledReason ?? snoozeElig.PartialSupportNote ?? 'Snooze selected threads',
        Disabled: pending || !snoozeElig.CanExecute,
        Pressed: this.bulkPopoverMode === 'snooze',
        PartialBadge:
          snoozeElig.UnsupportedThreads.length > 0 && snoozeElig.CanExecute
            ? `${snoozeElig.EligibleThreads.length}/${threads.length}`
            : null,
        OnClick: () => {
          this.bulkPopoverMode = this.bulkPopoverMode === 'snooze' ? 'none' : 'snooze';
          this.renderBulkActionBar(doc);
        },
      }),
    );

    const starAction = ResolveBulkToggleAction(threads, 'star', channelTypes);
    const starElig = EvaluateBulkActionEligibility(threads, starAction, channelTypes);
    actionsRow.appendChild(
      this.buildBulkActionBtn(doc, {
        TestId: 'inbox-bulk-star-btn',
        IconClass: starAction === 'Star' ? 'fa-regular fa-star' : 'fa-solid fa-star',
        Label: starAction === 'Star' ? 'Star' : 'Unstar',
        Tooltip:
          starElig.DisabledReason ??
          starElig.PartialSupportNote ??
          (starAction === 'Star' ? 'Star selected threads' : 'Unstar selected threads'),
        Disabled: pending || !starElig.CanExecute,
        PartialBadge:
          starElig.UnsupportedThreads.length > 0 && starElig.CanExecute
            ? `${starElig.EligibleThreads.length}/${threads.length}`
            : null,
        OnClick: () => {
          this.bulkPopoverMode = 'none';
          this.options.OnBulkThreadAction?.(starAction);
        },
      }),
    );

    const tagElig = EvaluateBulkActionEligibility(threads, 'AddTag', channelTypes, {
      HasTagHandler: Boolean(this.options.CanTagThreads && this.options.OnBulkSetTag),
    });
    actionsRow.appendChild(
      this.buildBulkActionBtn(doc, {
        TestId: 'inbox-bulk-tags-btn',
        IconClass: 'fa-solid fa-tag',
        Label: 'Tags',
        Tooltip: tagElig.DisabledReason ?? tagElig.PartialSupportNote ?? 'Add or remove tags',
        Disabled: pending || !tagElig.CanExecute,
        Pressed: this.bulkPopoverMode === 'tags',
        PartialBadge:
          tagElig.UnsupportedThreads.length > 0 && tagElig.CanExecute
            ? `${tagElig.EligibleThreads.length}/${threads.length}`
            : null,
        OnClick: () => {
          this.bulkPopoverMode = this.bulkPopoverMode === 'tags' ? 'none' : 'tags';
          this.renderBulkActionBar(doc);
          if (this.bulkPopoverMode === 'tags') {
            this.bulkBarHostEl
              ?.querySelector<HTMLInputElement>('[data-testid="inbox-bulk-tag-input"]')
              ?.focus();
          }
        },
      }),
    );

    return actionsRow;
  }

  private buildBulkSnoozePopover(doc: Document): HTMLElement {
    const pop = CreateEl(doc, 'div', 'mj-inbox-bulk-popover');
    pop.dataset['testid'] = 'inbox-bulk-snooze-popover';
    const presets: ReadonlyArray<{ Key: InboxSnoozePreset; Label: string; ToastLabel: string; Icon: string }> = [
      { Key: 'laterToday', Label: 'Later Today', ToastLabel: 'Later Today', Icon: 'fa-regular fa-sun' },
      { Key: 'tomorrowMorning', Label: 'Tomorrow 9 AM', ToastLabel: 'Tomorrow 9:00 AM', Icon: 'fa-regular fa-calendar' },
      { Key: 'nextWeek', Label: 'Next Week', ToastLabel: 'Next Monday 9:00 AM', Icon: 'fa-solid fa-calendar-week' },
    ];
    for (const p of presets) {
      const btn = CreateBtn(doc, 'mj-inbox-bulk-popover-item', '', `inbox-bulk-snooze-${p.Key}`);
      const icon = CreateEl(doc, 'i', p.Icon);
      icon.setAttribute('aria-hidden', 'true');
      btn.append(icon, CreateEl(doc, 'span', undefined, p.Label));
      this.bulkBarListeners.Add(btn, 'click', () => {
        this.bulkPopoverMode = 'none';
        const snoozedUntil = ComputeSnoozePresetIso(p.Key);
        this.options.OnBulkThreadAction?.('Snooze', { SnoozedUntil: snoozedUntil }, p.ToastLabel);
      });
      pop.appendChild(btn);
    }
    return pop;
  }

  private buildBulkTagsPopover(
    doc: Document,
    selectedThreads: ReadonlyArray<InboxThreadModel>,
  ): HTMLElement {
    const pop = CreateEl(doc, 'div', 'mj-inbox-bulk-popover mj-inbox-bulk-tags-popover');
    pop.dataset['testid'] = 'inbox-bulk-tags-popover';

    const formRow = CreateEl(doc, 'div', 'mj-inbox-bulk-tag-input-row');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input mj-inbox-bulk-tag-input';
    input.placeholder = 'Add tag to selected...';
    input.value = this.bulkNewTagValue;
    input.dataset['testid'] = 'inbox-bulk-tag-input';

    const applyNewTag = (): void => {
      const tag = input.value.trim();
      if (!tag) return;
      this.bulkNewTagValue = '';
      this.bulkPopoverMode = 'none';
      this.options.OnBulkSetTag?.(tag, 'add');
    };

    const addBtn = CreateBtn(doc, 'mj-inbox-btn-primary mj-inbox-bulk-tag-apply', 'Apply', 'inbox-bulk-tag-apply-btn');
    addBtn.disabled = !this.bulkNewTagValue.trim();

    this.bulkBarListeners.Add(input, 'input', () => {
      this.bulkNewTagValue = input.value;
      addBtn.disabled = !input.value.trim();
    });
    this.bulkBarListeners.Add(input, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key === 'Enter') {
        keyEvt.preventDefault();
        applyNewTag();
      } else if (keyEvt.key === 'Escape') {
        keyEvt.preventDefault();
        keyEvt.stopPropagation();
        this.CloseBulkPopover();
      }
    });
    this.bulkBarListeners.Add(addBtn, 'click', applyNewTag);

    // MJ Convention: Primary button leftmost relative to cancel; here inline input + Apply action
    formRow.append(input, addBtn);
    pop.appendChild(formRow);

    const tagStates = CollectBulkTagStates(selectedThreads, this.options.AvailableTags ?? []);
    if (tagStates.length > 0) {
      const list = CreateEl(doc, 'div', 'mj-inbox-bulk-tag-list');
      for (const st of tagStates) {
        const nextMode: 'add' | 'remove' = st.Coverage === 'all' ? 'remove' : 'add';
        const btn = CreateBtn(
          doc,
          'mj-inbox-bulk-popover-item',
          '',
          `inbox-bulk-tag-option-${st.Tag.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        );
        btn.dataset['coverage'] = st.Coverage;
        const iconClass =
          st.Coverage === 'all'
            ? 'fa-solid fa-square-check'
            : st.Coverage === 'some'
              ? 'fa-solid fa-square-minus'
              : 'fa-regular fa-square';
        const ic = CreateEl(doc, 'i', iconClass);
        ic.setAttribute('aria-hidden', 'true');
        const hint =
          st.Coverage === 'all'
            ? 'Remove'
            : st.Coverage === 'some'
              ? `${st.AppliedCount}/${st.TotalCount}`
              : 'Add';
        btn.append(
          ic,
          CreateEl(doc, 'span', 'mj-inbox-bulk-tag-option-name', st.Tag),
          CreateEl(doc, 'span', 'mj-inbox-bulk-tag-option-hint', hint),
        );
        this.bulkBarListeners.Add(btn, 'click', () => {
          this.bulkPopoverMode = 'none';
          this.options.OnBulkSetTag?.(st.Tag, nextMode);
        });
        list.appendChild(btn);
      }
      pop.appendChild(list);
    }

    return pop;
  }

  private clearEmptyStateEl(): void {
    this.emptyStateListeners.Clear();
    if (this.emptyStateEl) {
      this.emptyStateEl.remove();
      this.emptyStateEl = null;
    }
    this.emptyStateSubEl = null;
    this.emptyStateMode = 'none';
  }

  private buildEmptyState(doc: Document): HTMLElement {
    this.emptyStateListeners.Clear();
    const empty = CreateEl(doc, 'div', 'mj-inbox-onboarding');
    const activeFilter = (this.options.ListFilterQuery ?? '').trim();
    if (activeFilter.length > 0 && this.options.OnListFilterQueryChange) {
      this.emptyStateMode = 'filtered';
      const title = CreateEl(doc, 'strong', undefined, 'No matching messages');
      const sub = CreateEl(
        doc,
        'span',
        'mj-inbox-modal-sub',
        `No loaded threads match "${activeFilter}".`,
      );
      this.emptyStateSubEl = sub;
      const clearBtn = CreateBtn(
        doc,
        'mj-inbox-link-btn',
        'Clear filter',
        'inbox-empty-clear-filter-btn',
      );
      this.emptyStateListeners.Add(clearBtn, 'click', () => {
        this.options.ListFilterQuery = '';
        this.options.OnListFilterQueryChange?.('');
        this.filterInputEl?.focus();
      });
      empty.append(title, sub, clearBtn);
    } else {
      this.emptyStateMode = 'empty';
      const title = CreateEl(doc, 'strong', undefined, 'All caught up');
      const sub = CreateEl(doc, 'span', 'mj-inbox-modal-sub', 'No threads match the active view and filters.');
      this.emptyStateSubEl = sub;
      empty.append(title, sub);
    }
    return empty;
  }

  private buildList(doc: Document): HTMLElement {
    const list = CreateEl(doc, 'div', 'mj-inbox-stream-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Conversations');
    if (this.isMultiSelectEnabled()) {
      list.setAttribute('aria-multiselectable', 'true');
    }
    list.dataset['density'] = this.options.Density;
    const multiSelectedKeys = this.getSelectedThreadKeySet();
    list.dataset['multiselectActive'] = String(multiSelectedKeys.size > 0);

    this.listeners.Add(list, 'click', (evt) => {
      const mouseEvt = evt as MouseEvent;
      const target = mouseEvt.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLButtonElement>('.mj-inbox-thread-row');
      if (!row || !list.contains(row)) return;
      const threadId = row.dataset['threadId'];
      if (!threadId) return;

      const hoverActionHit = target.closest<HTMLElement>('.mj-inbox-row-hover-btn[data-row-action]');
      if (hoverActionHit && this.options.OnRowQuickAction) {
        const actionKind = hoverActionHit.dataset['rowAction'] as InboxThreadActionKind | undefined;
        if (actionKind) {
          mouseEvt.preventDefault();
          mouseEvt.stopPropagation();
          this.options.OnRowQuickAction(threadId, actionKind);
          return;
        }
      }

      const checkboxHit = target.closest('.mj-inbox-thread-checkbox');
      if (checkboxHit && this.isMultiSelectEnabled()) {
        mouseEvt.preventDefault();
        if (mouseEvt.shiftKey && this.options.OnShiftSelectThread) {
          this.options.OnShiftSelectThread(threadId, mouseEvt.metaKey || mouseEvt.ctrlKey);
        } else {
          this.options.OnToggleMultiSelectThread?.(threadId);
        }
        return;
      }

      const eyebrowHit = target.closest('[data-channel-eyebrow-clickable="true"]');
      if (eyebrowHit && this.options.OnChannelEyebrowClick) {
        const clickedThread = this.options.Threads.find((t) => InboxIdsEqual(t.ID, threadId));
        if (clickedThread) {
          const ctx = ResolveThreadChannelContext(clickedThread, this.options.ChannelTypes);
          const handled = this.options.OnChannelEyebrowClick(clickedThread, ctx);
          if (handled !== false) {
            mouseEvt.preventDefault();
            return;
          }
        }
      }

      if (mouseEvt.shiftKey && this.options.OnShiftSelectThread) {
        mouseEvt.preventDefault();
        doc.defaultView?.getSelection?.()?.removeAllRanges?.();
        this.options.OnShiftSelectThread(threadId, mouseEvt.metaKey || mouseEvt.ctrlKey);
        return;
      }

      if ((mouseEvt.metaKey || mouseEvt.ctrlKey) && this.options.OnToggleMultiSelectThread) {
        mouseEvt.preventDefault();
        this.options.OnToggleMultiSelectThread(threadId);
        return;
      }

      if (this.getSelectedThreadKeySet().size > 0) {
        this.options.OnClearMultiSelect?.();
      }
      this.handleRowClick(threadId);
    });

    this.listeners.Add(list, 'keydown', (evt) => {
      if (!this.isMultiSelectEnabled()) return;
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.key !== ' ' && keyEvt.code !== 'Space') return;
      const target = keyEvt.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLButtonElement>('.mj-inbox-thread-row');
      if (!row || !list.contains(row)) return;
      const threadId = row.dataset['threadId'];
      if (!threadId) return;
      keyEvt.preventDefault();
      if (keyEvt.shiftKey && this.options.OnShiftSelectThread) {
        this.options.OnShiftSelectThread(threadId, keyEvt.metaKey || keyEvt.ctrlKey);
      } else {
        this.options.OnToggleMultiSelectThread?.(threadId);
      }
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

    if (this.options.Threads.length === 0) {
      const empty = this.buildEmptyState(doc);
      this.emptyStateEl = empty;
      list.appendChild(empty);
      return list;
    }

    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    if (this.options.ShowNeedsYouSection) {
      const { NeedsYou, Chronological } = PartitionNeedsYouThreads(this.options.Threads);
      if (NeedsYou.length > 0) {
        this.appendPinnedNeedsYouSection(doc, list, NeedsYou, threshold, multiSelectedKeys);
        if (Chronological.length > 0) {
          const dividerLabel = this.options.SecondarySectionLabel ?? 'All Messages';
          const divider = CreateEl(doc, 'div', 'mj-inbox-section-header mj-inbox-section-divider');
          divider.dataset['testid'] = 'inbox-secondary-section-header';
          divider.appendChild(CreateEl(doc, 'span', 'mj-inbox-section-title', dividerLabel));
          this.secondaryDividerEl = divider;
          list.appendChild(divider);
          for (const thread of Chronological) {
            this.appendThreadRowTo(doc, list, thread, threshold, multiSelectedKeys);
          }
        }
      } else {
        for (const thread of this.options.Threads) {
          this.appendThreadRowTo(doc, list, thread, threshold, multiSelectedKeys);
        }
      }
    } else {
      for (const thread of this.options.Threads) {
        this.appendThreadRowTo(doc, list, thread, threshold, multiSelectedKeys);
      }
    }
    if (this.shouldShowLoadMore() || this.shouldShowLoadOlderHistory()) {
      const label = this.shouldShowLoadMore()
        ? `Load more (${this.options.Threads.length} of ${this.options.TotalCount})`
        : null;
      list.appendChild(this.buildLoadMoreFooter(doc, label));
    }
    return list;
  }

  private appendThreadRowTo(
    doc: Document,
    parent: HTMLElement,
    thread: InboxThreadModel,
    threshold: number,
    multiSelectedKeys: Set<string>,
  ): void {
    const key = this.normalizeRowKey(thread.ID);
    const row = this.buildThreadRow(doc, thread, threshold, multiSelectedKeys.has(key));
    this.rowElById.set(key, row);
    this.rowFingerprintById.set(key, this.computeRowFingerprintWithRegistry(thread, threshold));
    parent.appendChild(row);
  }

  private appendPinnedNeedsYouSection(
    doc: Document,
    list: HTMLElement,
    needsYouThreads: ReadonlyArray<InboxThreadModel>,
    threshold: number,
    multiSelectedKeys: Set<string>,
  ): void {
    const section = CreateEl(doc, 'div', 'mj-inbox-needs-you-section');
    section.dataset['testid'] = 'inbox-needs-you-section';
    this.needsYouSectionEl = section;

    const header = CreateEl(doc, 'div', 'mj-inbox-section-header');
    this.needsYouHeaderEl = header;
    const toggleBtn = CreateBtn(doc, 'mj-inbox-section-toggle', '', 'inbox-needs-you-toggle');
    toggleBtn.setAttribute('aria-expanded', String(!this.needsYouCollapsed));
    const chevron = CreateEl(
      doc,
      'i',
      this.needsYouCollapsed ? 'fa-solid fa-chevron-right' : 'fa-solid fa-chevron-down',
    );
    chevron.setAttribute('aria-hidden', 'true');
    const label = CreateEl(doc, 'span', 'mj-inbox-section-title', `Needs you (${needsYouThreads.length})`);
    this.needsYouTitleEl = label;
    toggleBtn.append(chevron, label);
    this.listeners.Add(toggleBtn, 'click', () => {
      this.needsYouCollapsed = !this.needsYouCollapsed;
      if (this.options.OnToggleNeedsYouCollapsed) {
        this.options.OnToggleNeedsYouCollapsed(this.needsYouCollapsed);
      } else {
        this.Render();
      }
    });
    header.appendChild(toggleBtn);
    section.appendChild(header);

    if (!this.needsYouCollapsed) {
      for (const thread of needsYouThreads) {
        this.appendThreadRowTo(doc, section, thread, threshold, multiSelectedKeys);
      }
    }
    list.appendChild(section);
  }

  private applyStandardRowContract(
    row: HTMLButtonElement,
    thread: InboxThreadModel,
    isSelected: boolean,
    isMultiSelected: boolean,
    conversationModel: string,
  ): HTMLButtonElement {
    row.type = 'button';
    if (!row.classList.contains('mj-inbox-thread-row')) {
      row.classList.add('mj-inbox-thread-row');
    }
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(isSelected));
    row.dataset['multiSelected'] = String(isMultiSelected);
    if (isMultiSelected) {
      row.setAttribute('aria-description', 'Selected for bulk actions. Press Space to toggle.');
    } else {
      row.removeAttribute('aria-description');
    }
    row.dataset['unread'] = String(!thread.IsRead);
    row.dataset['threadId'] = thread.ID;
    row.dataset['itemKind'] = IsNotificationThread(thread) ? 'notification' : 'thread';
    row.dataset['conversationModel'] = conversationModel;
    if (!row.dataset['testid']) {
      row.dataset['testid'] = `inbox-thread-row-${thread.ID}`;
    }
    return row;
  }

  private buildThreadRow(
    doc: Document,
    thread: InboxThreadModel,
    threshold: number,
    isMultiSelected = false,
  ): HTMLButtonElement {
    const isSelected = InboxIdsEqual(this.options.SelectedThreadID, thread.ID);
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const channelCtx = ResolveThreadChannelContext(thread, this.options.ChannelTypes);

    const buildDefaultRow = (): HTMLButtonElement =>
      this.buildDefaultThreadRow(doc, thread, threshold, isSelected, isMultiSelected, caps, channelCtx);

    const customRenderer = this.getProviderRendererRegistry().GetRowRenderer(thread.ChannelDriverClass);
    const rowKey = this.normalizeRowKey(thread.ID);
    this.clearRowListeners(rowKey);
    if (customRenderer) {
      const rowListeners = this.acquireRowListeners(rowKey);
      try {
        const customEl = customRenderer.RenderRow({
          Document: doc,
          Thread: thread,
          Capabilities: caps,
          ChannelContext: channelCtx,
          Density: this.options.Density,
          IsSelected: isSelected,
          IsMultiSelected: isMultiSelected,
          IsMultiSelectEnabled: this.isMultiSelectEnabled(),
          BusyChatCollapseThreshold: threshold,
          CurrentUserAddresses: this.options.CurrentUserAddresses,
          ChannelTypes: this.options.ChannelTypes,
          Listeners: rowListeners,
          OnResolveParticipantAvatar: this.options.OnResolveParticipantAvatar,
          RenderDefaultRow: buildDefaultRow,
        });
        if (customEl) {
          if (customEl.tagName === 'BUTTON') {
            const btn = customEl as HTMLButtonElement;
            btn.dataset['customRowRenderer'] = 'true';
            return this.applyStandardRowContract(
              btn,
              thread,
              isSelected,
              isMultiSelected,
              caps.ConversationModel,
            );
          }
          const shell = doc.createElement('button');
          shell.dataset['customRowRenderer'] = 'true';
          this.applyStandardRowContract(
            shell,
            thread,
            isSelected,
            isMultiSelected,
            caps.ConversationModel,
          );
          shell.appendChild(customEl);
          return shell;
        }
        this.clearRowListeners(rowKey);
      } catch {
        // Fall back safely to default ConversationModel row renderer on provider override failure.
        this.clearRowListeners(rowKey);
      }
    }

    return buildDefaultRow();
  }

  private buildDefaultThreadRow(
    doc: Document,
    thread: InboxThreadModel,
    threshold: number,
    isSelected: boolean,
    isMultiSelected: boolean,
    caps: ReturnType<typeof ResolveThreadCapabilities>,
    channelCtx: InboxResolvedChannelContext,
  ): HTMLButtonElement {
    const row = doc.createElement('button');
    this.applyStandardRowContract(row, thread, isSelected, isMultiSelected, caps.ConversationModel);

    // Channel-threaded conversations (`ConversationModel === 'channel-threaded'`):
    // Clean 3-line hierarchy:
    // (1) Channel-first eyebrow `[Provider icon] #ChannelName · Team/Workspace` + timestamp + unread pill
    // (2) Author avatar with crisp `#` badge + clean post title (no `(Team / #Channel)` clutter)
    // (3) `Author: preview snippet...` + only non-redundant status/tag chips
    if (IsChannelThreadedModel(caps) && !IsNotificationThread(thread)) {
      const channelRow = this.buildChannelThreadRow(doc, row, thread, threshold, isMultiSelected, channelCtx);
      const hoverActions = this.buildRowHoverActions(doc, thread, caps);
      if (hoverActions) {
        channelRow.appendChild(hoverActions);
      }
      return channelRow;
    }

    const isGroupConversation = isMultiPartyConversationThread(thread, this.options.ChannelTypes);
    if (isGroupConversation) {
      row.dataset['conversationGroup'] = 'true';
    }

    const top = isGroupConversation
      ? this.buildGroupConversationTop(doc, thread, isMultiSelected)
      : this.buildStandardThreadTop(doc, thread, isMultiSelected);
    const meetingPreview = this.buildThreadMeetingPreview(doc, thread);
    const snippet = this.buildThreadSnippet(doc, thread, isGroupConversation);
    const meta = this.buildThreadMetaChips(doc, thread, threshold);
    const hoverActions = this.buildRowHoverActions(doc, thread, caps);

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
    if (hoverActions) {
      row.appendChild(hoverActions);
    }
    return row;
  }

  private buildRowHoverActions(
    doc: Document,
    thread: InboxThreadModel,
    caps: ReturnType<typeof ResolveThreadCapabilities>,
  ): HTMLElement | null {
    if (!this.options.OnRowQuickAction || IsNotificationThread(thread)) {
      return null;
    }
    const bar = CreateEl(doc, 'span', 'mj-inbox-row-hover-actions');
    bar.dataset['testid'] = `inbox-row-hover-actions-${thread.ID}`;
    bar.setAttribute('aria-hidden', 'true');

    const appendAction = (
      action: InboxThreadActionKind,
      iconClass: string,
      title: string,
      testIdPrefix: string,
      isDanger = false,
    ): void => {
      const btn = CreateEl(
        doc,
        isDanger ? 'span' : 'span',
        isDanger ? 'mj-inbox-row-hover-btn mj-inbox-row-hover-btn--danger' : 'mj-inbox-row-hover-btn',
      );
      btn.dataset['rowAction'] = action;
      btn.dataset['testid'] = `${testIdPrefix}-${thread.ID}`;
      btn.title = title;
      const icon = CreateEl(doc, 'i', iconClass);
      icon.setAttribute('aria-hidden', 'true');
      btn.appendChild(icon);
      bar.appendChild(btn);
    };

    if (thread.Status === 'Trash') {
      if (caps.SupportsRestoreFromTrash) {
        appendAction('Restore', 'fa-solid fa-rotate-left', 'Restore to Inbox', 'inbox-row-hover-restore');
      }
      if (caps.SupportsDelete || caps.SupportsTrash) {
        appendAction(
          'PermanentDelete',
          'fa-solid fa-trash-can',
          'Delete Permanently',
          'inbox-row-hover-permanent-delete',
          true,
        );
      }
    } else {
      appendAction(
        thread.IsRead ? 'MarkUnread' : 'MarkRead',
        thread.IsRead ? 'fa-regular fa-envelope' : 'fa-regular fa-envelope-open',
        thread.IsRead ? 'Mark as Unread' : 'Mark as Read',
        'inbox-row-hover-read',
      );
      if (caps.SupportsArchive) {
        appendAction(
          thread.Status === 'Archived' ? 'Reopen' : 'Archive',
          thread.Status === 'Archived' ? 'fa-solid fa-box-open' : 'fa-solid fa-box-archive',
          thread.Status === 'Archived' ? 'Reopen' : 'Archive',
          'inbox-row-hover-archive',
        );
      }
      if (caps.SupportsDelete) {
        appendAction('Delete', 'fa-regular fa-trash-can', 'Delete', 'inbox-row-hover-delete', true);
      }
    }

    return bar.childElementCount > 0 ? bar : null;
  }

  private buildChannelThreadRow(
    doc: Document,
    row: HTMLButtonElement,
    thread: InboxThreadModel,
    threshold: number,
    isMultiSelected: boolean,
    channelCtx: InboxResolvedChannelContext,
  ): HTMLButtonElement {
    row.dataset['channelThread'] = 'true';
    row.classList.add('mj-inbox-row--channel');
    const vendorKind = ResolveVendorIconKind(thread);

    // Line 1: Channel-first eyebrow chip (`[Provider icon] #ChannelName · Team/Workspace`) + timestamp + unread
    const top = CreateEl(doc, 'div', 'mj-inbox-thread-top mj-inbox-channel-row-top');
    const eyebrow = CreateEl(doc, 'span', 'mj-inbox-channel-eyebrow');
    eyebrow.dataset['testid'] = 'inbox-channel-eyebrow';
    eyebrow.dataset['vendor'] = vendorKind;
    if (this.options.OnChannelEyebrowClick) {
      eyebrow.dataset['channelEyebrowClickable'] = 'true';
      eyebrow.title = `Filter by ${FormatFriendlyThreadSourceLabel(thread)}`;
    }
    eyebrow.appendChild(CreateVendorChannelIcon(doc, vendorKind, 12));

    if (channelCtx.ChannelHashtagLabel) {
      const chNameEl = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-eyebrow-name',
        channelCtx.ChannelHashtagLabel,
      );
      chNameEl.dataset['testid'] = 'inbox-channel-eyebrow-name';
      eyebrow.appendChild(chNameEl);
      if (channelCtx.ContainerName) {
        const sep = CreateEl(doc, 'span', 'mj-inbox-channel-eyebrow-sep', '·');
        sep.setAttribute('aria-hidden', 'true');
        const containerEl = CreateEl(
          doc,
          'span',
          'mj-inbox-channel-eyebrow-container',
          channelCtx.ContainerName,
        );
        containerEl.dataset['testid'] = 'inbox-channel-eyebrow-container';
        eyebrow.append(sep, containerEl);
      }
    } else if (channelCtx.ContainerName) {
      const containerEl = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-eyebrow-name',
        channelCtx.ContainerName,
      );
      containerEl.dataset['testid'] = 'inbox-channel-eyebrow-name';
      eyebrow.appendChild(containerEl);
    } else {
      const fallbackEl = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-eyebrow-name',
        FormatFriendlyThreadSourceLabel(thread),
      );
      fallbackEl.dataset['testid'] = 'inbox-channel-eyebrow-name';
      eyebrow.appendChild(fallbackEl);
    }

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
    top.append(eyebrow, right);

    // Line 2: Author avatar with crisp `#` channel badge + clean post title
    const titleLine = CreateEl(doc, 'div', 'mj-inbox-channel-row-title-line');
    const avatarWrap = this.buildChannelAvatarWithHashBadge(doc, thread);
    titleLine.appendChild(this.buildAvatarWithSelectCheckbox(doc, thread, avatarWrap, isMultiSelected));

    const authorDisplay = ResolveThreadDisplaySenderName(thread.SenderName, thread.SenderAddress, '');
    const hasCleanTitle = channelCtx.CleanSubject.length > 0;
    const line2Text = hasCleanTitle ? channelCtx.CleanSubject : authorDisplay;
    const titleEl = CreateEl(
      doc,
      'span',
      'mj-inbox-thread-subject mj-inbox-channel-row-title',
      line2Text,
    );
    titleEl.dataset['testid'] = 'inbox-channel-row-title';
    titleLine.appendChild(titleEl);

    // Line 3: `Author: preview snippet...`
    const snippet = this.buildChannelThreadSnippet(
      doc,
      thread,
      hasCleanTitle ? channelCtx.CleanSubject : authorDisplay,
    );

    const meetingPreview = this.buildThreadMeetingPreview(doc, thread);
    const meta = this.buildThreadMetaChips(doc, thread, threshold, /* omitSourceChip */ true);

    row.append(top, titleLine);
    if (meetingPreview) {
      row.appendChild(meetingPreview);
    }
    row.appendChild(snippet);
    if (meta.childElementCount > 0) {
      row.appendChild(meta);
    }
    return row;
  }

  private buildChannelAvatarWithHashBadge(doc: Document, thread: InboxThreadModel): HTMLElement {
    const avatarWrap = CreateEl(doc, 'span', 'mj-inbox-avatar-badge-wrap mj-inbox-channel-avatar-wrap');
    const customIconUrl = ResolveSafeThreadIconUrl(thread);
    const buildAuthorFallbackAvatar = (): HTMLElement => {
      const authorLabel = ResolveThreadDisplaySenderName(thread.SenderName, thread.SenderAddress, '');
      const fallback = CreateEl(
        doc,
        'span',
        'mj-inbox-avatar mj-inbox-channel-author-avatar',
        ExtractInitials(authorLabel || '#'),
      );
      fallback.dataset['tone'] = String(
        ResolveAvatarToneIndex(thread.SenderAddress || thread.SenderExternalUserID || authorLabel),
      );
      fallback.dataset['size'] = 'list';
      fallback.setAttribute('aria-hidden', 'true');
      const senderLookupId = ResolveThreadSenderAvatarLookupId(thread, authorLabel);
      AttachLazyAvatarPhoto(
        fallback,
        thread.AccountID,
        senderLookupId,
        this.options.OnResolveParticipantAvatar,
        authorLabel,
      );
      return fallback;
    };

    let avatar: HTMLElement;
    if (customIconUrl) {
      avatar = CreateEl(doc, 'span', 'mj-inbox-avatar mj-inbox-channel-icon-avatar');
      avatar.dataset['hasPhoto'] = 'true';
      avatar.dataset['size'] = 'list';
      avatar.dataset['testid'] = 'inbox-thread-channel-icon-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      const img = doc.createElement('img');
      img.className = 'mj-inbox-avatar-img';
      img.src = customIconUrl;
      img.alt = thread.ContainerName || thread.Subject || 'Channel';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener(
        'error',
        () => {
          if (!avatar.isConnected) return;
          avatar.replaceWith(buildAuthorFallbackAvatar());
        },
        { once: true },
      );
      avatar.appendChild(img);
    } else {
      avatar = buildAuthorFallbackAvatar();
    }

    const hashBadge = CreateEl(doc, 'span', 'mj-inbox-channel-hash-badge', '#');
    hashBadge.dataset['testid'] = 'inbox-channel-hash-badge';
    hashBadge.setAttribute('aria-hidden', 'true');
    avatarWrap.append(avatar, hashBadge);
    return avatarWrap;
  }

  private buildChannelThreadSnippet(
    doc: Document,
    thread: InboxThreadModel,
    displayedLine2Text: string,
  ): HTMLElement {
    const snippetEl = CreateEl(doc, 'div', 'mj-inbox-thread-snippet mj-inbox-channel-row-snippet');
    const rawSnippet = thread.Snippet ?? '';
    const attribution = ResolveThreadPreviewAttribution(
      thread,
      true,
      this.options.CurrentUserAddresses,
      displayedLine2Text,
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

  private resolveThreadMeetingInviteWithContext(thread: InboxThreadModel): {
    Invite: InboxMeetingInviteModel;
    Subject?: string | null;
    SenderName?: string | null;
    SenderAddress?: string | null;
  } | null {
    for (let i = thread.Messages.length - 1; i >= 0; i--) {
      const msg = thread.Messages[i];
      if (msg?.MeetingInvite) {
        return {
          Invite: msg.MeetingInvite,
          Subject: msg.Subject,
          SenderName: msg.SenderName,
          SenderAddress: msg.SenderAddress,
        };
      }
    }
    if (thread.MeetingInvite) {
      return {
        Invite: thread.MeetingInvite,
        Subject: thread.Subject,
        SenderName: thread.SenderName,
        SenderAddress: thread.SenderAddress,
      };
    }
    return null;
  }

  private buildThreadMeetingPreview(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    const resolved = this.resolveThreadMeetingInviteWithContext(thread);
    if (!resolved) return null;
    const { Invite: invite } = resolved;
    const pillInfo = FormatMeetingStatusPill(invite, {
      Subject: resolved.Subject,
      SenderName: resolved.SenderName,
      SenderAddress: resolved.SenderAddress,
    });
    const preview = CreateEl(doc, 'div', 'mj-inbox-thread-meeting-preview');
    preview.dataset['testid'] = `inbox-thread-meeting-preview-${thread.ID}`;
    preview.dataset['tone'] = pillInfo.Tone;

    const icon = CreateEl(
      doc,
      'i',
      pillInfo.Tone === 'cancelled' || pillInfo.Tone === 'declined'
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

  private buildAvatarWithSelectCheckbox(
    doc: Document,
    thread: InboxThreadModel,
    avatarContent: HTMLElement,
    isMultiSelected: boolean,
  ): HTMLElement {
    if (!this.isMultiSelectEnabled()) {
      return avatarContent;
    }
    const slot = CreateEl(doc, 'span', 'mj-inbox-thread-avatar-slot');
    slot.appendChild(avatarContent);
    // Decorative check affordance inside the `<button role="option">` row (keyboard selection
    // is handled on the row via Space / Shift+Space to avoid nested interactive ARIA controls).
    const check = CreateEl(doc, 'span', 'mj-inbox-thread-checkbox');
    check.setAttribute('aria-hidden', 'true');
    check.dataset['checked'] = String(isMultiSelected);
    check.dataset['testid'] = `inbox-thread-select-checkbox-${thread.ID}`;
    const tick = CreateEl(doc, 'i', 'fa-solid fa-check');
    tick.setAttribute('aria-hidden', 'true');
    check.appendChild(tick);
    slot.appendChild(check);
    return slot;
  }

  private buildStandardThreadTop(
    doc: Document,
    thread: InboxThreadModel,
    isMultiSelected: boolean,
  ): HTMLElement {
    const top = CreateEl(doc, 'div', 'mj-inbox-thread-top');
    const senderWrap = CreateEl(doc, 'span', 'mj-inbox-thread-sender-wrap');
    const avatar = BuildThreadAvatarElement(doc, thread, this.options.OnResolveParticipantAvatar, {
      CurrentUserAddresses: this.options.CurrentUserAddresses,
      ChannelTypes: this.options.ChannelTypes,
      Size: 'list',
    });
    senderWrap.appendChild(this.buildAvatarWithSelectCheckbox(doc, thread, avatar, isMultiSelected));
    if (!thread.IsRead) {
      senderWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-unread-dot'));
    }
    const displaySender = ResolveThreadDisplaySenderName(
      thread.SenderName,
      thread.SenderAddress,
      thread.Subject,
    );
    senderWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-sender', displaySender));
    const right = CreateEl(doc, 'span', 'mj-inbox-thread-top-right');
    const attachmentBadge = this.buildAttachmentBadge(doc, thread);
    if (attachmentBadge) {
      right.appendChild(attachmentBadge);
    }
    right.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(thread.LastActivityAt)));
    top.append(senderWrap, right);
    return top;
  }

  private buildGroupConversationTop(
    doc: Document,
    thread: InboxThreadModel,
    isMultiSelected: boolean,
  ): HTMLElement {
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
    titleWrap.appendChild(this.buildAvatarWithSelectCheckbox(doc, thread, avatarWrap, isMultiSelected));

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
    omitSourceChip = false,
  ): HTMLElement {
    const meta = CreateEl(doc, 'div', 'mj-inbox-thread-meta');

    if (!omitSourceChip) {
      const chChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-vendor');
      const sourceLabel = FormatFriendlyThreadSourceLabel(thread);
      const vendorIcon = CreateVendorChannelIcon(doc, ResolveVendorIconKind(thread), 13);
      chChip.append(vendorIcon, doc.createTextNode(sourceLabel));
      meta.appendChild(chChip);
    }

    if (thread.IsExternalAudience) {
      meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ext', 'External'));
    }

    const effectivePriority = thread.TriagePriority ?? (thread.NotificationPriority === 'High' ? 'High' : null);
    if (effectivePriority === 'Urgent' || effectivePriority === 'High') {
      const prioClass =
        effectivePriority === 'Urgent'
          ? 'mj-inbox-chip mj-inbox-chip-priority-urgent'
          : 'mj-inbox-chip mj-inbox-chip-priority-high';
      meta.appendChild(CreateEl(doc, 'span', prioClass, effectivePriority));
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

    const threadProjects = thread.Projects ?? [];
    if (threadProjects.length > 0) {
      const maxVisibleProjects = 2;
      for (const proj of threadProjects.slice(0, maxVisibleProjects)) {
        const projChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-project');
        projChip.dataset['testid'] = 'inbox-list-project-pill';
        const projIcon = CreateEl(doc, 'i', proj.ProjectIcon || 'fa-solid fa-layer-group');
        projIcon.setAttribute('aria-hidden', 'true');
        projChip.append(projIcon, doc.createTextNode(` ${proj.ProjectName}`));
        meta.appendChild(projChip);
      }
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
