/**
 * L1 Vanilla DOM Controller #2: `MJInboxThreadDetailController`.
 * Renders thread header, provenance, entity link strip, message cards (with strict sandboxed HTML
 * + inline T0 entity buttons), busy-chat collapse toggle, and live RLS-verified Hovercard.
 */

import {
  ClampHovercardPosition,
  CreateClosedHovercardState,
  OpenHovercardLoading,
  ResolveHovercardState,
  type InboxHovercardState,
} from '../engines/hovercard-state.engine.js';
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
  InboxThreadActionKind,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateSandboxedHtmlFrame,
  ExtractInitials,
  FormatFriendlyEntityName,
  FormatFriendlyThreadSourceLabel,
  FormatShortTime,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveThreadSourceDotKind,
} from './dom-helpers.js';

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
  OnBeforeLinkFeedback?: (args: BeforeLinkFeedbackEventArgs) => void;
  OnAfterLinkFeedback?: (args: AfterLinkFeedbackEventArgs) => void;
  OnSubmitLinkFeedback?: (linkID: string, feedback: InboxLinkFeedbackKind) => Promise<boolean> | boolean;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/** Standalone L1 Vanilla DOM Thread Detail + RLS Hovercard controller. */
export class MJInboxThreadDetailController {
  private container: HTMLElement | null = null;
  private options: InboxThreadDetailControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly hovercardListeners = new InboxDomListenerBag();
  private hovercardState: InboxHovercardState = CreateClosedHovercardState();
  private hovercardRequestSeq = 0;
  private isDestroyed = false;
  private expandedCollapsedThreads = new Set<string>();
  private openQuotedMessageIds = new Set<string>();
  private htmlViewMessageIds = new Set<string>();
  private readonly discardingMessageIds = new Set<string>();
  private hovercardEl: HTMLElement | null = null;
  private themeObserver: MutationObserver | null = null;

  constructor(options: InboxThreadDetailControllerOptions) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    this.attachThemeObserver(container.ownerDocument);
    this.Render();
  }

  public Update(next: Partial<InboxThreadDetailControllerOptions>): void {
    const prevId = this.options.Thread?.ID ?? null;
    const nextId = next.Thread !== undefined ? (next.Thread?.ID ?? null) : prevId;
    const sameThread = prevId === null && nextId === null ? true : InboxIdsEqual(prevId, nextId);
    if (!sameThread) {
      this.hovercardRequestSeq++;
      this.hovercardState = CreateClosedHovercardState();
    }
    this.options = { ...this.options, ...next };
    this.Render();
  }

  public CloseHovercard(): void {
    this.hovercardRequestSeq++;
    this.hovercardState = CreateClosedHovercardState();
    this.renderHovercard();
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const thread = this.options.Thread;
    if (!thread) {
      const empty = CreateEl(doc, 'div', 'mj-inbox-onboarding');
      empty.dataset['testid'] = 'inbox-detail-empty';
      empty.append(
        CreateEl(doc, 'strong', undefined, 'Select a conversation'),
        CreateEl(doc, 'span', 'mj-inbox-modal-sub', 'Choose a thread on the left or press c to compose a new message.'),
      );
      this.container.appendChild(empty);
      return;
    }

    const wrapper = CreateEl(doc, 'div');
    wrapper.dataset['testid'] = 'inbox-thread-detail';
    wrapper.appendChild(this.buildHeader(doc, thread));
    wrapper.appendChild(this.buildMessagesSection(doc, thread));

    this.hovercardEl = CreateEl(doc, 'div', 'mj-inbox-hovercard');
    this.hovercardEl.setAttribute('role', 'dialog');
    this.hovercardEl.setAttribute('aria-label', 'Entity preview');
    this.hovercardEl.dataset['testid'] = 'inbox-entity-hovercard';
    wrapper.appendChild(this.hovercardEl);
    this.renderHovercard();

    this.container.appendChild(wrapper);
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.hovercardRequestSeq++;
    this.hovercardState = CreateClosedHovercardState();
    this.listeners.Clear();
    this.hovercardListeners.Clear();
    this.discardingMessageIds.clear();
    this.hovercardEl = null;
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
      this.listeners.Add(pill, 'click', (evt) => {
        const rect = (evt.currentTarget as HTMLElement).getBoundingClientRect();
        void this.openHovercard(link, rect.left, rect.bottom);
      });
      entityStrip.appendChild(pill);
    }

    meta.append(provenance, entityStrip);
    header.append(titleRow, meta);
    return header;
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

    for (const message of messagesToRender) {
      list.appendChild(this.buildMessageCard(doc, thread, message));
    }
    return list;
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
    author.appendChild(CreateEl(doc, 'div', 'mj-inbox-avatar', ExtractInitials(displaySenderName)));

    const authorInfo = CreateEl(doc, 'div');
    authorInfo.append(
      CreateEl(doc, 'div', 'mj-inbox-thread-sender', displaySenderName),
      CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', displaySenderSub),
    );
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
        showHtml ? 'View Plain Text' : 'View HTML',
        `inbox-msg-html-toggle-${message.ID}`,
      );
      toggleHtmlBtn.setAttribute('aria-pressed', String(showHtml));
      this.listeners.Add(toggleHtmlBtn, 'click', () => {
        if (this.htmlViewMessageIds.has(message.ID)) {
          this.htmlViewMessageIds.delete(message.ID);
        } else {
          this.htmlViewMessageIds.add(message.ID);
        }
        this.Render();
      });
      headRight.appendChild(toggleHtmlBtn);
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

    // Render strictly ONE primary body per message: entity-linked plain text by default,
    // or the sandboxed HTML original when toggled (or when no plain-text body exists).
    if (showHtml && message.BodyHTML) {
      card.appendChild(CreateSandboxedHtmlFrame(doc, message.BodyHTML, `Message from ${message.SenderName}`));
    } else {
      const body = CreateEl(doc, 'div', 'mj-inbox-msg-body');
      this.appendBodyWithEntityLinks(doc, body, message.BodyPlainText, activeLinks);
      card.appendChild(body);
    }

    if (message.QuotedText && message.QuotedText.trim()) {
      const isOpen = this.openQuotedMessageIds.has(message.ID);
      const toggle = CreateBtn(doc, 'mj-inbox-btn-subtle', isOpen ? 'Hide quoted text' : 'Show quoted text');
      this.listeners.Add(toggle, 'click', () => {
        if (this.openQuotedMessageIds.has(message.ID)) {
          this.openQuotedMessageIds.delete(message.ID);
        } else {
          this.openQuotedMessageIds.add(message.ID);
        }
        this.Render();
      });
      card.appendChild(toggle);
      if (isOpen) {
        card.appendChild(CreateEl(doc, 'blockquote', 'mj-inbox-modal-sub', message.QuotedText));
      }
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

  private shouldRenderHtmlBody(message: InboxMessageModel): boolean {
    const hasHtml = Boolean(message.BodyHTML && message.BodyHTML.trim());
    if (!hasHtml) return false;
    const hasPlain = Boolean(message.BodyPlainText && message.BodyPlainText.trim());
    return !hasPlain || this.htmlViewMessageIds.has(message.ID);
  }

  private appendBodyWithEntityLinks(
    doc: Document,
    container: HTMLElement,
    text: string,
    links: ReadonlyArray<InboxEntityLinkModel>,
  ): void {
    const ranges = links
      .map((link) => {
        if (
          typeof link.StartOffset === 'number' &&
          typeof link.EndOffset === 'number' &&
          link.StartOffset >= 0 &&
          link.EndOffset > link.StartOffset &&
          link.EndOffset <= text.length
        ) {
          return { Start: link.StartOffset, End: link.EndOffset, Link: link };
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
        container.appendChild(doc.createTextNode(text.slice(cursor, range.Start)));
      }
      const btn = CreateBtn(
        doc,
        'mj-inbox-inline-entity-btn',
        snippet,
        `inbox-inline-link-${range.Link.ID}`,
      );
      this.listeners.Add(btn, 'click', (evt) => {
        const rect = (evt.currentTarget as HTMLElement).getBoundingClientRect();
        void this.openHovercard(range.Link, rect.left, rect.bottom);
      });
      container.appendChild(btn);
      cursor = range.End;
    }

    if (cursor < text.length) {
      container.appendChild(doc.createTextNode(text.slice(cursor)));
    }
  }

  private async openHovercard(link: InboxEntityLinkModel, x: number, y: number): Promise<void> {
    const reqSeq = ++this.hovercardRequestSeq;
    const threadId = this.options.Thread?.ID ?? null;
    this.hovercardState = OpenHovercardLoading(link, x, y);
    this.renderHovercard();

    try {
      const data: InboxHovercardModel = this.options.OnResolveHovercard
        ? await this.options.OnResolveHovercard(link)
        : {
            Allowed: true,
            EntityID: link.EntityID,
            EntityName: link.EntityName,
            RecordID: link.RecordID,
            DisplayName: link.DisplayName,
            Fields: { Matched: link.MatchedText, State: link.State },
          };
      if (!this.isHovercardRequestCurrent(reqSeq, link.ID, threadId)) {
        return;
      }
      this.hovercardState = ResolveHovercardState(this.hovercardState, data);
    } catch (error) {
      if (!this.isHovercardRequestCurrent(reqSeq, link.ID, threadId)) {
        return;
      }
      this.hovercardState = {
        ...this.hovercardState,
        IsLoading: false,
        ErrorMessage: error instanceof Error ? error.message : String(error),
      };
    }
    this.renderHovercard();
  }

  private isHovercardRequestCurrent(
    reqSeq: number,
    linkId: string,
    threadId: string | null,
  ): boolean {
    if (this.isDestroyed || reqSeq !== this.hovercardRequestSeq) {
      return false;
    }
    if (!this.hovercardState.IsOpen || !this.hovercardState.Link) {
      return false;
    }
    if (!InboxIdsEqual(this.hovercardState.Link.ID, linkId)) {
      return false;
    }
    if (threadId !== null && !InboxIdsEqual(this.options.Thread?.ID, threadId)) {
      return false;
    }
    return true;
  }

  private renderHovercard(): void {
    const el = this.hovercardEl;
    if (!el) return;
    this.hovercardListeners.Clear();
    ClearEl(el);
    el.dataset['open'] = String(this.hovercardState.IsOpen);
    if (!this.hovercardState.IsOpen || !this.hovercardState.Link) {
      return;
    }

    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const pos = ClampHovercardPosition(
      this.hovercardState.AnchorX,
      this.hovercardState.AnchorY,
      win?.innerWidth ?? 1280,
      win?.innerHeight ?? 800,
    );
    el.style.left = `${pos.Left}px`;
    el.style.top = `${pos.Top}px`;

    const link = this.hovercardState.Link;
    const top = CreateEl(doc, 'div', 'mj-inbox-hc-top');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.append(
      CreateEl(doc, 'div', 'mj-inbox-rail-label', FormatFriendlyEntityName(link.EntityName)),
      CreateEl(doc, 'strong', undefined, this.hovercardState.Data?.DisplayName ?? link.DisplayName),
    );
    const badge = CreateEl(
      doc,
      'span',
      'mj-inbox-hc-rls',
      this.hovercardState.IsLoading
        ? 'Checking RLS...'
        : this.hovercardState.Data?.Allowed
          ? 'RLS Verified'
          : 'Restricted',
    );
    top.append(titleWrap, badge);
    el.appendChild(top);

    if (this.hovercardState.ErrorMessage) {
      el.appendChild(CreateEl(doc, 'div', 'mj-inbox-preflight', this.hovercardState.ErrorMessage));
    } else if (this.hovercardState.Data?.Allowed) {
      const grid = CreateEl(doc, 'div', 'mj-inbox-hc-grid');
      for (const [key, value] of Object.entries(this.hovercardState.Data.Fields)) {
        const cell = CreateEl(doc, 'div');
        cell.append(
          CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', key),
          CreateEl(doc, 'div', undefined, value),
        );
        grid.appendChild(cell);
      }
      el.appendChild(grid);
    }

    const actions = CreateEl(doc, 'div', 'mj-inbox-hc-actions');
    if (this.hovercardState.Data?.Allowed) {
      const openBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Open Record', 'inbox-hc-open');
      this.hovercardListeners.Add(openBtn, 'click', () => {
        this.options.OnRecordOpenRequested?.(
          new RecordOpenRequestedEventArgs(link.EntityName, link.RecordID, link.EntityID),
        );
        this.CloseHovercard();
      });
      actions.appendChild(openBtn);
    }

    const confirmBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Confirm', 'inbox-hc-confirm');
    this.hovercardListeners.Add(confirmBtn, 'click', () => {
      void this.submitFeedback(link.ID, 'Confirm');
    });

    const dismissBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Dismiss', 'inbox-hc-dismiss');
    this.hovercardListeners.Add(dismissBtn, 'click', () => {
      void this.submitFeedback(link.ID, 'Dismiss');
    });

    const closeBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Close', 'inbox-hc-close');
    this.hovercardListeners.Add(closeBtn, 'click', () => this.CloseHovercard());

    actions.append(confirmBtn, dismissBtn, closeBtn);
    el.appendChild(actions);
  }

  private async submitFeedback(linkID: string, feedback: InboxLinkFeedbackKind): Promise<void> {
    const before = new BeforeLinkFeedbackEventArgs(linkID, feedback);
    this.options.OnBeforeLinkFeedback?.(before);
    if (before.Cancel) return;

    let ok = false;
    try {
      ok = this.options.OnSubmitLinkFeedback
        ? await this.options.OnSubmitLinkFeedback(linkID, feedback)
        : true;
    } catch {
      ok = false;
    }
    this.options.OnAfterLinkFeedback?.(new AfterLinkFeedbackEventArgs(linkID, feedback, ok));
    if (
      this.isDestroyed ||
      !this.hovercardState.IsOpen ||
      !InboxIdsEqual(this.hovercardState.Link?.ID, linkID)
    ) {
      return;
    }
    if (ok) {
      this.CloseHovercard();
    } else {
      this.hovercardState = {
        ...this.hovercardState,
        ErrorMessage: `Unable to ${feedback.toLowerCase()} entity link.`,
      };
      this.renderHovercard();
    }
  }
}
