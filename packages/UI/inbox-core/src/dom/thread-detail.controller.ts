/**
 * L1 Vanilla DOM Controller #2: `MJInboxThreadDetailController`.
 * Renders thread header, provenance, entity link strip, message cards (with strict sandboxed HTML
 * + inline T0 entity buttons), busy-chat collapse toggle, and mounts MJ's universal L0/L1
 * `MJRecordPreviewPopoverController` (`@memberjunction/record-preview-core/dom`) via
 * {@link InboxRecordPreviewHost}.
 */

import {
  DecideSurface,
  DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  GetLatestRealInboxMessage,
} from '../engines/stream-state.engine.js';
import {
  AfterLinkFeedbackEventArgs,
  AfterThreadActionEventArgs,
  BeforeLinkFeedbackEventArgs,
  BeforeThreadActionEventArgs,
  RecordOpenRequestedEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxEntityLinkModel,
  InboxHovercardModel,
  InboxLinkFeedbackKind,
  InboxMessageModel,
  InboxRecordPreviewSaveRequest,
  InboxRecordPreviewSaveResult,
  InboxThreadActionKind,
  InboxThreadModel,
  InboxTriageThreadResult,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateSandboxedHtmlFrame,
  ExtractInitials,
  FormatCleanQuotedText,
  FormatFriendlyEntityName,
  FormatFriendlyThreadSourceLabel,
  FormatShortTime,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveAvatarToneIndex,
  ResolveThreadSourceDotKind,
  SplitPlainTextBodySegments,
} from './dom-helpers.js';
import { InboxRecordPreviewHost, type InboxLinkFeedbackExecutionResult } from './record-preview-host.js';

/** Configuration passed into {@link MJInboxThreadDetailController}. */
export interface InboxThreadDetailControllerOptions {
  Thread: InboxThreadModel | null;
  BusyChatCollapseThreshold?: number;
  OnBeforeThreadAction?: (args: BeforeThreadActionEventArgs) => void;
  OnAfterThreadAction?: (args: AfterThreadActionEventArgs) => void;
  OnThreadAction?: (threadID: string, action: InboxThreadActionKind) => Promise<boolean> | boolean;
  /** Optional unified action dispatcher supplied by workspace controller so button & keyboard paths are identical. */
  OnExecuteThreadAction?: (threadID: string, action: InboxThreadActionKind) => Promise<void> | void;
  OnRetryHydrateThread?: (threadID: string) => Promise<void> | void;
  OnOpenAttachModal?: (thread: InboxThreadModel) => void;
  /** Optional 1-click user-initiated AI Triage callback (`Inbox.TriageThread`). */
  OnTriageThread?: (threadID: string) => Promise<InboxTriageThreadResult>;
  /** Message IDs whose text was restored into a composer/compose modal via Undo and should stay hidden. */
  HiddenUndoneMessageIDs?: ReadonlyArray<string>;
  /** Invoked when the user clicks Edit on a Cancelled ('Not sent') message card. */
  OnEditCancelledMessage?: (thread: InboxThreadModel, message: InboxMessageModel) => void;
  /** Invoked when the user clicks Discard on a Cancelled ('Not sent') message card. */
  OnDiscardCancelledMessage?: (
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ) => Promise<boolean> | boolean;
  OnResolveHovercard?: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  /** Optional host handler persisting inline Quick Edit changes made in the universal record preview card. */
  OnSaveRecordPreview?: (
    request: InboxRecordPreviewSaveRequest,
  ) => Promise<InboxRecordPreviewSaveResult>;
  /** Optional hover intent open delay in ms (defaults to 220ms). */
  PreviewHoverDelayMs?: number;
  /** Optional hover intent close grace period in ms (defaults to 180ms). */
  PreviewCloseDelayMs?: number;
  OnBeforeLinkFeedback?: (args: BeforeLinkFeedbackEventArgs) => void;
  OnAfterLinkFeedback?: (args: AfterLinkFeedbackEventArgs) => void;
  OnSubmitLinkFeedback?: (linkID: string, feedback: InboxLinkFeedbackKind) => Promise<boolean> | boolean;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/** Standalone L1 Vanilla DOM Thread Detail controller backed by MJ's universal Record Preview popover. */
export class MJInboxThreadDetailController {
  private container: HTMLElement | null = null;
  private contentHostEl: HTMLElement | null = null;
  private previewHost: InboxRecordPreviewHost | null = null;
  private options: InboxThreadDetailControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private isDestroyed = false;
  private expandedCollapsedThreads = new Set<string>();
  private openQuotedMessageIds = new Set<string>();
  /** Message IDs explicitly toggled by the user to Plain Text when `BodyHTML` is available (HTML is default). */
  private plainTextViewMessageIds = new Set<string>();
  /** Per-message expand/collapse overrides for multi-message threads (older messages auto-collapse by default). */
  private messageExpandedOverrides = new Map<string, boolean>();
  private triagingThreadIds = new Set<string>();
  private collapsedTriageSummaryThreads = new Set<string>();
  private readonly discardingMessageIds = new Set<string>();
  private themeObserver: MutationObserver | null = null;

  constructor(options: InboxThreadDetailControllerOptions) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    ClearEl(container);

    const doc = container.ownerDocument;
    this.contentHostEl = CreateEl(doc, 'div');
    this.contentHostEl.style.display = 'contents';
    container.appendChild(this.contentHostEl);

    this.previewHost = new InboxRecordPreviewHost({
      GetActiveThreadID: () => this.options.Thread?.ID ?? null,
      GetActiveLinks: () => this.options.Thread?.EntityLinks ?? [],
      GetHoverDelayMs: () => this.options.PreviewHoverDelayMs,
      GetCloseDelayMs: () => this.options.PreviewCloseDelayMs,
      ResolvePreview: async (link) =>
        this.options.OnResolveHovercard
          ? this.options.OnResolveHovercard(link)
          : {
              Allowed: false,
              EntityID: link.EntityID,
              EntityName: link.EntityName,
              RecordID: link.RecordID,
              DisplayName: link.DisplayName,
              Fields: {},
              Reason: 'Preview unavailable.',
            },
      GetSavePreview: () => this.options.OnSaveRecordPreview,
      SubmitLinkFeedback: (linkID, feedback) => this.executeLinkFeedback(linkID, feedback),
      OnRecordOpenRequested: (args) => this.options.OnRecordOpenRequested?.(args),
    });
    this.previewHost.Mount(container);

    this.attachThemeObserver(doc);
    this.Render();
  }

  public Update(next: Partial<InboxThreadDetailControllerOptions>): void {
    const prevId = this.options.Thread?.ID ?? null;
    const nextId = next.Thread !== undefined ? (next.Thread?.ID ?? null) : prevId;
    const sameThread = prevId === null && nextId === null ? true : InboxIdsEqual(prevId, nextId);
    this.options = { ...this.options, ...next };
    if (!sameThread) {
      this.CloseHovercard();
    }
    this.Render();
  }

  /** Close the active universal record preview popover and invalidate any in-flight preview loads. */
  public CloseHovercard(): void {
    this.previewHost?.Close();
  }

  /** Programmatically submit Confirm/Dismiss feedback for a linked entity on this thread. */
  public async SubmitLinkFeedback(
    linkID: string,
    feedback: InboxLinkFeedbackKind,
  ): Promise<boolean> {
    const res = await this.executeLinkFeedback(linkID, feedback);
    if (
      res.Success &&
      !this.isDestroyed &&
      InboxIdsEqual(this.previewHost?.GetActiveLinkID(), linkID)
    ) {
      this.CloseHovercard();
    }
    return res.Success;
  }

  private async executeLinkFeedback(
    linkID: string,
    feedback: InboxLinkFeedbackKind,
  ): Promise<InboxLinkFeedbackExecutionResult> {
    const before = new BeforeLinkFeedbackEventArgs(linkID, feedback);
    this.options.OnBeforeLinkFeedback?.(before);
    if (before.Cancel) {
      return { Cancelled: true, Success: false };
    }

    let ok = false;
    try {
      ok = this.options.OnSubmitLinkFeedback
        ? await this.options.OnSubmitLinkFeedback(linkID, feedback)
        : true;
    } catch {
      ok = false;
    }
    this.options.OnAfterLinkFeedback?.(new AfterLinkFeedbackEventArgs(linkID, feedback, ok));
    return { Cancelled: false, Success: ok };
  }

  public Render(): void {
    if (!this.container || !this.contentHostEl) return;
    this.listeners.Clear();
    this.previewHost?.ClearRegisteredTriggers();
    ClearEl(this.contentHostEl);

    const doc = this.container.ownerDocument;
    const thread = this.options.Thread;
    if (!thread) {
      const empty = CreateEl(doc, 'div', 'mj-inbox-onboarding');
      empty.dataset['testid'] = 'inbox-detail-empty';
      empty.append(
        CreateEl(doc, 'strong', undefined, 'Select a conversation'),
        CreateEl(
          doc,
          'span',
          'mj-inbox-modal-sub',
          'Choose a thread on the left or press c to compose a new message.',
        ),
      );
      this.contentHostEl.appendChild(empty);
      return;
    }

    const wrapper = CreateEl(doc, 'div');
    wrapper.dataset['testid'] = 'inbox-thread-detail';
    wrapper.appendChild(this.buildHeader(doc, thread));
    wrapper.appendChild(this.buildMessagesSection(doc, thread));
    this.contentHostEl.appendChild(wrapper);

    this.previewHost?.ReconcileActiveTrigger(thread.EntityLinks);
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.previewHost?.Destroy();
    this.previewHost = null;
    this.listeners.Clear();
    this.discardingMessageIds.clear();
    this.contentHostEl = null;
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private attachThemeObserver(doc: Document): void {
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (typeof MutationObserver === 'undefined' || !doc.documentElement) {
      return;
    }
    this.themeObserver = new MutationObserver(() => {
      if (this.isDestroyed || !this.container) return;
      const hasVisibleHtmlFrame = this.options.Thread?.Messages.some((m) =>
        this.shouldRenderHtmlBody(m),
      );
      if (hasVisibleHtmlFrame) {
        this.Render();
      }
    });
    this.themeObserver.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  private buildHeader(doc: Document, thread: InboxThreadModel): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-reader-header');

    const titleRow = CreateEl(doc, 'div', 'mj-inbox-reader-title-row');
    titleRow.appendChild(CreateEl(doc, 'h2', 'mj-inbox-reader-subject', thread.Subject));

    const actions = CreateEl(doc, 'div', 'mj-inbox-reader-actions');
    actions.append(
      this.makeActionBtn(doc, thread, thread.IsRead ? 'MarkUnread' : 'MarkRead', thread.IsRead ? 'Mark Unread' : 'Mark Read', 'inbox-action-read'),
      this.makeActionBtn(doc, thread, thread.Status === 'Archived' ? 'Reopen' : 'Archive', thread.Status === 'Archived' ? 'Reopen' : 'Archive', 'inbox-action-archive'),
      this.makeActionBtn(doc, thread, 'Snooze', 'Snooze', 'inbox-action-snooze'),
      this.makeActionBtn(doc, thread, thread.IsStarred ? 'Unstar' : 'Star', thread.IsStarred ? 'Unstar' : 'Star', 'inbox-action-star'),
    );

    const hasAttachableMessage = GetLatestRealInboxMessage(thread) !== null;
    const attachBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Attach to Record', 'inbox-action-attach');
    attachBtn.dataset['active'] = String(thread.PromotionState === 'Shared Snapshot');
    attachBtn.disabled = !hasAttachableMessage;
    if (!hasAttachableMessage) {
      attachBtn.title = 'Send or receive a message before attaching this thread to a record.';
    }
    this.listeners.Add(attachBtn, 'click', () => {
      if (!hasAttachableMessage) return;
      this.options.OnOpenAttachModal?.(thread);
    });
    actions.appendChild(attachBtn);

    if (this.options.OnTriageThread) {
      const isTriaging = this.triagingThreadIds.has(thread.ID.toLowerCase());
      const triageBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '', 'inbox-action-ai-triage');
      const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
      sparkIcon.setAttribute('aria-hidden', 'true');
      triageBtn.append(sparkIcon, doc.createTextNode(isTriaging ? 'Triaging...' : 'AI Triage'));
      triageBtn.disabled = isTriaging;
      triageBtn.title = 'Summarize, categorize, and prioritize this thread with AI';
      this.listeners.Add(triageBtn, 'click', () => {
        void this.handleTriageThread(thread.ID);
      });
      actions.appendChild(triageBtn);
    }
    titleRow.appendChild(actions);

    const meta = CreateEl(doc, 'div', 'mj-inbox-reader-meta');
    const provenance = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
    const sourceLabel = FormatFriendlyThreadSourceLabel(thread);
    if (sourceLabel) {
      const sourceBadge = CreateEl(doc, 'span', 'mj-inbox-chip');
      const sourceDot = CreateEl(doc, 'span', 'mj-inbox-chip-dot');
      sourceDot.dataset['source'] = ResolveThreadSourceDotKind(thread);
      sourceBadge.append(sourceDot, doc.createTextNode(sourceLabel));
      provenance.appendChild(sourceBadge);
    }
    if (thread.PromotionState && thread.PromotionState !== 'None') {
      provenance.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-link', thread.PromotionState));
    }

    const entityStrip = CreateEl(doc, 'div', 'mj-inbox-entity-strip');
    const uniqueLinks = new Map<string, InboxEntityLinkModel>();
    for (const link of thread.EntityLinks) {
      if (link.State === 'Dismissed' || link.State === 'Retracted') continue;
      const key = `${link.EntityName.trim().toLowerCase()}::${link.RecordID.trim().toLowerCase()}`;
      const prev = uniqueLinks.get(key);
      if (
        !prev ||
        (link.State === 'Confirmed' && prev.State !== 'Confirmed') ||
        (link.State === prev.State && (link.Confidence ?? 0) > (prev.Confidence ?? 0))
      ) {
        uniqueLinks.set(key, link);
      }
    }
    for (const link of uniqueLinks.values()) {
      const friendlyEntity = FormatFriendlyEntityName(link.EntityName);
      const pillLabel = link.DisplayName.trim() || friendlyEntity;
      const pill = CreateBtn(
        doc,
        'mj-inbox-entity-pill',
        pillLabel,
        `inbox-entity-pill-${link.ID}`,
      );
      pill.title = `${pillLabel} (${friendlyEntity})`;
      pill.setAttribute('aria-label', `${pillLabel} (${friendlyEntity})`);
      this.previewHost?.BindTrigger(pill, link, 'pill', this.listeners);
      entityStrip.appendChild(pill);
    }

    meta.append(provenance, entityStrip);
    header.append(titleRow, meta);

    // Strictly 0px when untriaged — only render triage strip once AI triage metadata exists.
    if (thread.TriagePriority || thread.TriageCategoryName || thread.TriageSummary) {
      header.appendChild(this.buildTriageStrip(doc, thread));
    }
    return header;
  }

  private buildTriageStrip(doc: Document, thread: InboxThreadModel): HTMLElement {
    const strip = CreateEl(doc, 'div', 'mj-inbox-triage-strip');
    strip.dataset['testid'] = 'inbox-thread-triage-strip';
    const threadKey = thread.ID.toLowerCase();
    const isCollapsed = this.collapsedTriageSummaryThreads.has(threadKey);

    const head = CreateEl(doc, 'div', 'mj-inbox-triage-head');
    const chips = CreateEl(doc, 'div', 'mj-inbox-triage-chips');
    chips.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ai', 'AI Triage'));
    if (thread.TriagePriority) {
      const prioClass =
        thread.TriagePriority === 'Urgent'
          ? 'mj-inbox-chip mj-inbox-chip-priority-urgent'
          : thread.TriagePriority === 'High'
            ? 'mj-inbox-chip mj-inbox-chip-priority-high'
            : 'mj-inbox-chip';
      chips.appendChild(CreateEl(doc, 'span', prioClass, thread.TriagePriority));
    }
    if (thread.TriageCategoryName) {
      chips.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip', thread.TriageCategoryName));
    }
    head.appendChild(chips);

    if (thread.TriageSummary) {
      const toggleBtn = CreateBtn(
        doc,
        'mj-inbox-link-btn',
        isCollapsed ? 'Show summary' : 'Hide summary',
        'inbox-triage-summary-toggle',
      );
      this.listeners.Add(toggleBtn, 'click', () => {
        if (this.collapsedTriageSummaryThreads.has(threadKey)) {
          this.collapsedTriageSummaryThreads.delete(threadKey);
        } else {
          this.collapsedTriageSummaryThreads.add(threadKey);
        }
        this.Render();
      });
      head.appendChild(toggleBtn);
    }

    strip.appendChild(head);
    if (thread.TriageSummary && !isCollapsed) {
      strip.appendChild(CreateEl(doc, 'div', 'mj-inbox-triage-summary', thread.TriageSummary));
    }
    return strip;
  }

  private async handleTriageThread(threadID: string): Promise<void> {
    if (!this.options.OnTriageThread) return;
    const key = threadID.toLowerCase();
    if (this.triagingThreadIds.has(key)) return;
    this.triagingThreadIds.add(key);
    this.Render();
    try {
      await this.options.OnTriageThread(threadID);
    } finally {
      this.triagingThreadIds.delete(key);
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private makeActionBtn(
    doc: Document,
    thread: InboxThreadModel,
    action: InboxThreadActionKind,
    label: string,
    testId: string,
  ): HTMLButtonElement {
    const btn = CreateBtn(doc, 'mj-inbox-btn-subtle', label, testId);
    this.listeners.Add(btn, 'click', () => {
      void this.triggerThreadAction(thread.ID, action);
    });
    return btn;
  }

  private async triggerThreadAction(threadID: string, action: InboxThreadActionKind): Promise<void> {
    if (this.options.OnExecuteThreadAction) {
      await this.options.OnExecuteThreadAction(threadID, action);
      return;
    }
    const before = new BeforeThreadActionEventArgs(threadID, action);
    this.options.OnBeforeThreadAction?.(before);
    if (before.Cancel) {
      return;
    }
    let ok = false;
    let errorMessage: string | null = null;
    try {
      ok = this.options.OnThreadAction ? await this.options.OnThreadAction(threadID, action) : true;
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.options.OnAfterThreadAction?.(new AfterThreadActionEventArgs(threadID, action, ok, errorMessage));
  }

  private buildMessagesSection(doc: Document, thread: InboxThreadModel): HTMLElement {
    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');
    if (thread.HydrationError) {
      const errBox = CreateEl(doc, 'div', 'mj-inbox-preflight');
      errBox.dataset['testid'] = 'inbox-hydration-error';
      errBox.dataset['severity'] = 'Blocking';
      const row = CreateEl(doc, 'div', 'mj-inbox-toast-row');
      row.appendChild(CreateEl(doc, 'span', undefined, `Unable to load messages: ${thread.HydrationError}`));
      if (this.options.OnRetryHydrateThread) {
        const retryBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Retry', 'inbox-hydration-retry-btn');
        this.listeners.Add(retryBtn, 'click', () => {
          void this.options.OnRetryHydrateThread?.(thread.ID);
        });
        row.appendChild(retryBtn);
      }
      errBox.appendChild(row);
      list.appendChild(errBox);
      if (thread.Messages.length === 0) {
        return list;
      }
    }
    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    const surface = DecideSurface(thread, threshold);
    const isExpanded = this.expandedCollapsedThreads.has(thread.ID);

    // Hide ONLY user-undone messages whose text has been restored; always show server-cancelled
    // (OutboxError) or unrestored cancelled messages so users never lose text or miss blocked sends.
    const visibleMessages = thread.Messages.filter((m) => !this.isHiddenRestoredUndoMessage(m));
    let messagesToRender = visibleMessages;
    if (surface.ShouldCollapse && !isExpanded && visibleMessages.length > surface.VisibleTailCount) {
      const banner = CreateEl(doc, 'div', 'mj-inbox-collapsed-banner');
      banner.dataset['testid'] = 'inbox-collapsed-banner';
      banner.appendChild(CreateEl(doc, 'span', undefined, surface.Reason ?? 'Busy conversation collapsed.'));
      const expandBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', `Show all ${visibleMessages.length}`, 'inbox-expand-collapsed');
      this.listeners.Add(expandBtn, 'click', () => {
        this.expandedCollapsedThreads.add(thread.ID);
        this.Render();
      });
      banner.appendChild(expandBtn);
      list.appendChild(banner);
      messagesToRender = visibleMessages.slice(-surface.VisibleTailCount);
    }

    const lastIndex = messagesToRender.length - 1;
    for (let i = 0; i < messagesToRender.length; i++) {
      const message = messagesToRender[i]!;
      const isLatest = i === lastIndex;
      const forceExpanded =
        isLatest ||
        Boolean(message.IsDraft) ||
        (message.OutboxState !== undefined && message.OutboxState !== 'None' && message.OutboxState !== 'Sent');
      const override = this.messageExpandedOverrides.get(message.ID.toLowerCase());
      const isExpanded = override !== undefined ? override : forceExpanded;
      if (!isExpanded && messagesToRender.length > 1) {
        list.appendChild(this.buildCollapsedMessageBar(doc, message));
      } else {
        list.appendChild(this.buildMessageCard(doc, thread, message, messagesToRender.length > 1 && !forceExpanded));
      }
    }
    return list;
  }

  private buildCollapsedMessageBar(doc: Document, message: InboxMessageModel): HTMLButtonElement {
    const bar = doc.createElement('button');
    bar.type = 'button';
    bar.className = 'mj-inbox-msg-collapsed';
    bar.dataset['messageId'] = message.ID;
    bar.dataset['testid'] = `inbox-msg-collapsed-${message.ID}`;
    bar.setAttribute('aria-expanded', 'false');

    const left = CreateEl(doc, 'div', 'mj-inbox-msg-collapsed-left');
    const avatar = CreateEl(doc, 'div', 'mj-inbox-avatar', ExtractInitials(message.SenderName));
    avatar.dataset['size'] = 'sm';
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(message.SenderAddress || message.SenderName));

    const sender = CreateEl(doc, 'span', 'mj-inbox-thread-sender', message.SenderName);
    const cleanPreview = SplitPlainTextBodySegments(message.BodyPlainText || '').MainBody.replace(/\s+/g, ' ').trim();
    const snippet = CreateEl(
      doc,
      'span',
      'mj-inbox-msg-collapsed-snippet',
      cleanPreview || message.Subject || '(No text preview)',
    );
    left.append(avatar, sender, snippet);

    const right = CreateEl(doc, 'div', 'mj-inbox-msg-collapsed-right');
    right.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(message.SentOrReceivedAt)));
    const chev = CreateEl(doc, 'i', 'fa-solid fa-chevron-down');
    chev.setAttribute('aria-hidden', 'true');
    right.appendChild(chev);

    bar.append(left, right);
    this.listeners.Add(bar, 'click', () => {
      this.messageExpandedOverrides.set(message.ID.toLowerCase(), true);
      this.Render();
    });
    return bar;
  }

  private isHiddenRestoredUndoMessage(message: InboxMessageModel): boolean {
    if (message.OutboxState !== 'Cancelled') {
      return false;
    }
    if (message.OutboxError && message.OutboxError.trim().length > 0) {
      return false;
    }
    const hiddenIds = this.options.HiddenUndoneMessageIDs;
    if (!hiddenIds || hiddenIds.length === 0) {
      return false;
    }
    return hiddenIds.some((id) => InboxIdsEqual(id, message.ID));
  }

  private buildMessageCard(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
    canCollapse = false,
  ): HTMLElement {
    const isCancelled = message.OutboxState === 'Cancelled';
    const isFailed = message.OutboxState === 'Failed';
    const isNotSent = isCancelled || isFailed;
    const isPersistedDraft =
      Boolean(message.IsDraft) && (!message.OutboxState || message.OutboxState === 'None');
    const isQueued = message.OutboxState === 'Queued';
    const isSending = message.OutboxState === 'Sending';
    const isPendingApproval = message.OutboxState === 'Pending Approval';

    const cardClass = isNotSent
      ? 'mj-inbox-msg-card mj-inbox-msg-card-not-sent'
      : isPersistedDraft
        ? 'mj-inbox-msg-card mj-inbox-msg-card-draft'
        : isPendingApproval
          ? 'mj-inbox-msg-card mj-inbox-msg-card-approval'
          : isQueued || isSending
            ? 'mj-inbox-msg-card mj-inbox-msg-card-pending'
            : 'mj-inbox-msg-card';

    const card = CreateEl(doc, 'article', cardClass);
    card.dataset['messageId'] = message.ID;
    card.dataset['testid'] = `inbox-msg-${message.ID}`;
    if (message.OutboxState && message.OutboxState !== 'None') {
      card.dataset['outboxState'] = message.OutboxState;
    }
    if (isPersistedDraft) {
      card.dataset['draft'] = 'true';
    }

    const displaySenderName =
      isPersistedDraft && (!message.SenderName || message.SenderName === 'Unknown')
        ? 'Draft'
        : message.SenderName;
    const displaySenderSub =
      isPersistedDraft && !message.SenderAddress ? 'Unsent draft' : message.SenderAddress;

    const head = CreateEl(doc, 'div', 'mj-inbox-msg-head');
    const author = CreateEl(doc, 'div', 'mj-inbox-msg-author');
    const avatar = CreateEl(doc, 'div', 'mj-inbox-avatar', ExtractInitials(displaySenderName));
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(message.SenderAddress || displaySenderName));
    author.appendChild(avatar);

    const authorInfo = CreateEl(doc, 'div');
    authorInfo.style.minWidth = '0';
    authorInfo.append(
      CreateEl(doc, 'div', 'mj-inbox-thread-sender', displaySenderName),
      CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', displaySenderSub),
    );
    const recipientsLine = this.formatRecipientsSummary(message);
    if (recipientsLine) {
      const recEl = CreateEl(doc, 'div', 'mj-inbox-msg-recipients', recipientsLine);
      recEl.title = recipientsLine;
      authorInfo.appendChild(recEl);
    }
    author.appendChild(authorInfo);

    const hasHtml = Boolean(message.BodyHTML && message.BodyHTML.trim());
    const hasPlain = Boolean(message.BodyPlainText && message.BodyPlainText.trim());
    const showHtml = this.shouldRenderHtmlBody(message);

    const headRight = CreateEl(doc, 'div', 'mj-inbox-msg-head-right');
    if (isNotSent) {
      const notSentBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-not-sent', 'Not sent');
      notSentBadge.dataset['testid'] = `inbox-msg-not-sent-badge-${message.ID}`;
      headRight.appendChild(notSentBadge);
    } else if (isPersistedDraft) {
      const draftBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-draft', 'Draft — not sent');
      draftBadge.dataset['testid'] = `inbox-msg-draft-badge-${message.ID}`;
      headRight.appendChild(draftBadge);
    } else if (isPendingApproval) {
      const approvalBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-approval', 'Pending Approval');
      approvalBadge.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
      headRight.appendChild(approvalBadge);
    } else if (isQueued) {
      const queuedBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-pending', 'Queued');
      queuedBadge.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
      headRight.appendChild(queuedBadge);
    } else if (isSending) {
      const sendingBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-pending', 'Sending');
      sendingBadge.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
      headRight.appendChild(sendingBadge);
    }
    if (hasHtml && hasPlain) {
      const toggleHtmlBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        showHtml ? 'Plain Text' : 'Rich HTML',
        `inbox-msg-html-toggle-${message.ID}`,
      );
      toggleHtmlBtn.setAttribute('aria-pressed', String(!showHtml));
      this.listeners.Add(toggleHtmlBtn, 'click', () => {
        if (this.plainTextViewMessageIds.has(message.ID)) {
          this.plainTextViewMessageIds.delete(message.ID);
        } else {
          this.plainTextViewMessageIds.add(message.ID);
        }
        this.Render();
      });
      headRight.appendChild(toggleHtmlBtn);
    }
    if (canCollapse) {
      const collapseMsgBtn = CreateBtn(doc, 'mj-inbox-pane-collapse-btn', '', `inbox-msg-collapse-${message.ID}`);
      collapseMsgBtn.title = 'Collapse message';
      collapseMsgBtn.setAttribute('aria-label', 'Collapse message');
      const upIcon = CreateEl(doc, 'i', 'fa-solid fa-chevron-up');
      upIcon.setAttribute('aria-hidden', 'true');
      collapseMsgBtn.appendChild(upIcon);
      this.listeners.Add(collapseMsgBtn, 'click', () => {
        this.messageExpandedOverrides.set(message.ID.toLowerCase(), false);
        this.Render();
      });
      headRight.appendChild(collapseMsgBtn);
    }
    const time = CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(message.SentOrReceivedAt));
    headRight.appendChild(time);
    head.append(author, headRight);
    card.appendChild(head);

    if (isNotSent) {
      card.appendChild(this.buildNotSentBanner(doc, thread, message, isCancelled));
    } else if (isPersistedDraft) {
      card.appendChild(this.buildDraftBanner(doc, thread, message));
    } else if (isQueued || isSending || isPendingApproval) {
      card.appendChild(this.buildPendingStatusBanner(doc, message));
    }

    const activeLinks = thread.EntityLinks.filter(
      (l) =>
        l.State !== 'Dismissed' &&
        l.State !== 'Retracted' &&
        (!l.MessageID || InboxIdsEqual(l.MessageID, message.ID)),
    );

    // Render rich sanitized HTML by default when BodyHTML exists, or clean typography +
    // inline smart entity links + auto-collapsed quoted replies when viewing plain text.
    let inlineQuotedText: string | null = null;
    if (showHtml && message.BodyHTML) {
      card.appendChild(CreateSandboxedHtmlFrame(doc, message.BodyHTML, `Message from ${message.SenderName}`));
    } else {
      const segments = SplitPlainTextBodySegments(message.BodyPlainText || '');
      inlineQuotedText = segments.QuotedText;

      const body = CreateEl(doc, 'div', 'mj-inbox-msg-body');
      this.appendBodyWithEntityLinks(doc, body, segments.MainBody, activeLinks, 0);
      card.appendChild(body);

      if (segments.Signature) {
        const sigEl = CreateEl(doc, 'div', 'mj-inbox-msg-signature');
        this.appendBodyWithEntityLinks(doc, sigEl, segments.Signature, activeLinks, segments.SignatureStartOffset);
        card.appendChild(sigEl);
      }
    }

    const effectiveQuotedText =
      (message.QuotedText && message.QuotedText.trim()) ||
      (inlineQuotedText && inlineQuotedText.trim()) ||
      null;
    if (effectiveQuotedText) {
      const isOpen = this.openQuotedMessageIds.has(message.ID);
      const quoteWrap = CreateEl(doc, 'div', 'mj-inbox-quote-wrap');
      const toggle = CreateBtn(
        doc,
        'mj-inbox-quote-pill',
        '•••',
        `inbox-msg-quote-toggle-${message.ID}`,
      );
      toggle.setAttribute('aria-expanded', String(isOpen));
      toggle.setAttribute('aria-label', isOpen ? 'Hide quoted text' : 'Show quoted text');
      toggle.title = isOpen ? 'Hide quoted text' : 'Show quoted text';
      this.listeners.Add(toggle, 'click', () => {
        if (this.openQuotedMessageIds.has(message.ID)) {
          this.openQuotedMessageIds.delete(message.ID);
        } else {
          this.openQuotedMessageIds.add(message.ID);
        }
        this.Render();
      });
      quoteWrap.appendChild(toggle);
      if (isOpen) {
        quoteWrap.appendChild(
          CreateEl(doc, 'blockquote', 'mj-inbox-quoted-block', FormatCleanQuotedText(effectiveQuotedText)),
        );
      }
      card.appendChild(quoteWrap);
    }

    if (message.Attachments && message.Attachments.length > 0) {
      const attRow = CreateEl(doc, 'div', 'mj-inbox-attachments-row');
      for (const att of message.Attachments) {
        const kb = Math.max(1, Math.round(att.SizeBytes / 1024));
        const scanTag = att.ScanStatus ? ` · ${att.ScanStatus}` : '';
        attRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip', `${att.FileName} (${kb} KB${scanTag})`));
      }
      card.appendChild(attRow);
    }

    return card;
  }

  private buildNotSentBanner(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
    isCancelled: boolean,
  ): HTMLElement {
    const banner = CreateEl(doc, 'div', 'mj-inbox-not-sent-banner');
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = `inbox-msg-not-sent-${message.ID}`;

    const reasonText =
      message.OutboxError && message.OutboxError.trim().length > 0
        ? message.OutboxError.trim()
        : isCancelled
          ? 'Cancelled before dispatch — saved as draft.'
          : 'Message delivery failed.';

    const body = CreateEl(doc, 'div', 'mj-inbox-not-sent-body');
    body.append(
      CreateEl(doc, 'strong', undefined, 'Not sent'),
      CreateEl(doc, 'span', undefined, reasonText),
    );
    banner.appendChild(body);

    if (isCancelled) {
      banner.appendChild(this.buildUnsentDraftActions(doc, thread, message));
    }

    return banner;
  }

  private buildDraftBanner(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement {
    const banner = CreateEl(doc, 'div', 'mj-inbox-draft-banner');
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = `inbox-msg-draft-${message.ID}`;

    const body = CreateEl(doc, 'div', 'mj-inbox-not-sent-body');
    body.append(
      CreateEl(doc, 'strong', undefined, 'Draft — not sent'),
      CreateEl(doc, 'span', undefined, 'Saved for human review — edit before sending or discard.'),
    );
    banner.append(body, this.buildUnsentDraftActions(doc, thread, message));
    return banner;
  }

  private buildPendingStatusBanner(
    doc: Document,
    message: InboxMessageModel,
  ): HTMLElement {
    const isApproval = message.OutboxState === 'Pending Approval';
    const isSending = message.OutboxState === 'Sending';
    const banner = CreateEl(
      doc,
      'div',
      isApproval ? 'mj-inbox-approval-banner' : 'mj-inbox-pending-banner',
    );
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = `inbox-msg-status-${message.ID}`;

    const title = isApproval ? 'Pending Approval' : isSending ? 'Sending' : 'Queued';
    const detail = isApproval
      ? message.OutboxError?.trim() || 'Waiting for human approval before sending.'
      : isSending
        ? 'Dispatching through your connected account...'
        : 'Scheduled to send after the Undo window — not sent yet.';

    const body = CreateEl(doc, 'div', 'mj-inbox-not-sent-body');
    body.append(CreateEl(doc, 'strong', undefined, title), CreateEl(doc, 'span', undefined, detail));
    banner.appendChild(body);
    return banner;
  }

  private buildUnsentDraftActions(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement {
    const msgKey = message.ID.toLowerCase();
    const isDiscarding = this.discardingMessageIds.has(msgKey);
    const actions = CreateEl(doc, 'div', 'mj-inbox-not-sent-actions');

    const editBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      'Edit',
      `inbox-msg-edit-${message.ID}`,
    );
    editBtn.disabled = isDiscarding;
    this.listeners.Add(editBtn, 'click', () => {
      this.options.OnEditCancelledMessage?.(thread, message);
    });

    const discardBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle',
      isDiscarding ? 'Discarding...' : 'Discard',
      `inbox-msg-discard-${message.ID}`,
    );
    discardBtn.disabled = isDiscarding;
    this.listeners.Add(discardBtn, 'click', () => {
      void this.handleDiscardCancelledMessage(thread, message);
    });

    actions.append(editBtn, discardBtn);
    return actions;
  }

  private async handleDiscardCancelledMessage(
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): Promise<void> {
    const msgKey = message.ID.toLowerCase();
    if (this.discardingMessageIds.has(msgKey)) return;
    if (!this.options.OnDiscardCancelledMessage) return;

    this.discardingMessageIds.add(msgKey);
    this.Render();
    try {
      await this.options.OnDiscardCancelledMessage(thread, message);
    } finally {
      this.discardingMessageIds.delete(msgKey);
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private formatRecipientsSummary(message: InboxMessageModel): string | null {
    if (!message.Recipients || message.Recipients.length === 0) return null;
    const toList = message.Recipients.filter((r) => !r.Role || r.Role === 'To')
      .map((r) => (r.Name && r.Name !== r.Address ? r.Name : r.Address))
      .filter(Boolean);
    const ccList = message.Recipients.filter((r) => r.Role === 'CC')
      .map((r) => (r.Name && r.Name !== r.Address ? r.Name : r.Address))
      .filter(Boolean);
    const parts: string[] = [];
    if (toList.length > 0) parts.push(`To: ${toList.join(', ')}`);
    if (ccList.length > 0) parts.push(`Cc: ${ccList.join(', ')}`);
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  private shouldRenderHtmlBody(message: InboxMessageModel): boolean {
    const hasHtml = Boolean(message.BodyHTML && message.BodyHTML.trim());
    if (!hasHtml) return false;
    const hasPlain = Boolean(message.BodyPlainText && message.BodyPlainText.trim());
    if (!hasPlain) return true;
    return !this.plainTextViewMessageIds.has(message.ID);
  }

  private appendBodyWithEntityLinks(
    doc: Document,
    container: HTMLElement,
    text: string,
    links: ReadonlyArray<InboxEntityLinkModel>,
    segmentBaseOffset = 0,
  ): void {
    const ranges = links
      .map((link) => {
        if (
          typeof link.StartOffset === 'number' &&
          typeof link.EndOffset === 'number' &&
          link.StartOffset >= segmentBaseOffset &&
          link.EndOffset > link.StartOffset &&
          link.EndOffset <= segmentBaseOffset + text.length
        ) {
          return {
            Start: link.StartOffset - segmentBaseOffset,
            End: link.EndOffset - segmentBaseOffset,
            Link: link,
          };
        }
        const matched = link.MatchedText.trim();
        if (!matched) {
          return null;
        }
        const idx = text.indexOf(link.MatchedText);
        if (idx < 0) return null;
        const end = idx + link.MatchedText.length;
        if (end <= idx || end > text.length) return null;
        return { Start: idx, End: end, Link: link };
      })
      .filter((r): r is { Start: number; End: number; Link: InboxEntityLinkModel } => r !== null)
      .sort((a, b) => a.Start - b.Start);

    let cursor = 0;
    for (const range of ranges) {
      if (range.Start < cursor || range.End <= range.Start || range.End > text.length) continue;
      const snippet = text.slice(range.Start, range.End);
      if (!snippet.trim()) continue;
      if (range.Start > cursor) {
        this.appendLinkifiedPlainText(doc, container, text.slice(cursor, range.Start));
      }
      const btn = CreateBtn(
        doc,
        'mj-inbox-inline-entity-btn',
        snippet,
        `inbox-inline-link-${range.Link.ID}`,
      );
      this.previewHost?.BindTrigger(btn, range.Link, 'inline', this.listeners);
      container.appendChild(btn);
      cursor = range.End;
    }

    if (cursor < text.length) {
      this.appendLinkifiedPlainText(doc, container, text.slice(cursor));
    }
  }

  private appendLinkifiedPlainText(doc: Document, container: HTMLElement, segment: string): void {
    const urlRe = /https?:\/\/[^\s<>()]+/gi;
    let lastIndex = 0;
    let match: RegExpExecArray | null = urlRe.exec(segment);
    while (match !== null) {
      const start = match.index;
      let rawUrl = match[0];
      // Trim trailing sentence punctuation so links like "https://example.com." stay valid.
      let trailing = '';
      while (/[.,;:!?)]$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      if (start > lastIndex) {
        container.appendChild(doc.createTextNode(segment.slice(lastIndex, start)));
      }
      if (rawUrl) {
        const anchor = doc.createElement('a');
        anchor.className = 'mj-inbox-plain-link';
        anchor.href = rawUrl;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.textContent = rawUrl;
        container.appendChild(anchor);
      }
      if (trailing) {
        container.appendChild(doc.createTextNode(trailing));
      }
      lastIndex = start + match[0].length;
      match = urlRe.exec(segment);
    }
    if (lastIndex < segment.length) {
      container.appendChild(doc.createTextNode(segment.slice(lastIndex)));
    }
  }

}
