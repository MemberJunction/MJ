/**
 * Focused L1 DOM renderer for Chat-Stream threads (Teams, Slack, SMS, Chat, MJ Collaboration).
 * Renders dense, native-DOM chat bubbles (ZERO `<iframe>`), right-aligned brand-tinted self bubbles,
 * 5-minute consecutive-sender grouping, date-separator pills, unread `New` boundary divider,
 * compact quoted-reply header cards, inline entity hyperlinks, lightweight reaction pills,
 * and hover/focus-only floating action pills.
 */

import {
  BuildChatStreamPlan,
  type InboxChatQuotedReplyModel,
  type InboxChatStreamItemModel,
  type InboxChatStreamPlanModel,
} from '../engines/chat-stream.engine.js';
import {
  BuildInboxPersonSeed,
  HasActionablePersonIdentity,
  type InboxPersonIdentitySeed,
} from '../engines/person-hovercard.engine.js';
import { IsUuidIdentifier } from '../engines/compose-reply.engine.js';
import { GetLatestRealInboxMessage } from '../engines/stream-state.engine.js';
import type {
  InboxChannelTypeModel,
  InboxEntityLinkModel,
  InboxMessageActionOfferModel,
  InboxMessageModel,
  InboxMessageReactionModel,
  InboxReactionCapabilities,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  OverlayInlineEntityLinksOnDom,
  ParseAndSanitizeChatMessage,
} from './chat-html-sanitizer.js';
import {
  AppendProviderQuickReactionButtons,
  BuildMessageReactionsBar,
} from './reaction-bar.js';
import {
  AttachLazyAvatarPhoto,
  CreateBtn,
  CreateEl,
  ExtractInitials,
  InboxDomListenerBag,
  InboxIdsEqual,
  ResolveAvatarToneIndex,
} from './dom-helpers.js';

/** Callbacks and state injected from {@link MJInboxThreadDetailController} into the chat stream renderer. */
export interface ChatStreamRenderContext {
  Document: Document;
  Thread: InboxThreadModel;
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  VisibleMessages: ReadonlyArray<InboxMessageModel>;
  VisibleCount: number;
  CurrentUserAddress?: string | null;
  AccountAddress?: string | null;
  AllLinks: ReadonlyArray<InboxEntityLinkModel>;
  Listeners: InboxDomListenerBag;
  RawViewMessageIds: ReadonlySet<string>;
  ExpandedQuoteMessageIds: ReadonlySet<string>;
  OpenMessageActionsMenuId: string | null;
  OpenOverflowMenuMsgId?: string | null;
  OnToggleOverflowMenu?: (messageID: string) => void;
  MessageActionOffers: ReadonlyArray<InboxMessageActionOfferModel>;
  CanShowMessageActions: (message: InboxMessageModel) => boolean;
  BuildMessageActionsDropdown: (message: InboxMessageModel) => HTMLElement;
  /** Render contextual action items directly inside the `⋯` overflow menu when actions exist. */
  AppendOverflowMessageActions?: (menu: HTMLElement, message: InboxMessageModel) => void;
  SupportsQuoteReply?: boolean;
  IsReactionCapable: boolean;
  ReactionCapabilities: InboxReactionCapabilities;
  OpenMoreReactionsMsgId: string | null;
  GetEffectiveReactions: (message: InboxMessageModel) => InboxMessageReactionModel[];
  GetReactionError: (messageID: string) => string | null;
  OnToggleReaction: (
    message: InboxMessageModel,
    reactionType: string,
    emoji: string,
    action: 'add' | 'remove',
  ) => void;
  OnToggleMoreReactionsPicker: (messageID: string) => void;
  OnOpenEmojiPicker?: (message: InboxMessageModel, anchorEl: HTMLElement) => void;
  OnDismissReactionError: (messageID: string) => void;
  OnBindReactionPillHover?: (
    anchorEl: HTMLElement,
    hoverTargetEl: HTMLElement,
    message: InboxMessageModel,
    reaction: InboxMessageReactionModel,
    allReactions: ReadonlyArray<InboxMessageReactionModel>,
  ) => void;
  OnBindPersonHover?: (
    anchorEl: HTMLElement,
    hoverTargetEl: HTMLElement,
    seed: InboxPersonIdentitySeed,
    key: string,
    pinOnClick?: boolean,
  ) => void;
  BindEntityTrigger: (btn: HTMLButtonElement, link: InboxEntityLinkModel) => void;
  ResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  BuildAttachmentsRow: (message: InboxMessageModel) => HTMLElement;
  BuildSpecialStateBanner: (message: InboxMessageModel) => HTMLElement | null;
  OnLoadEarlier: () => void;
  OnToggleRawView: (messageID: string) => void;
  OnToggleExpandQuote: (messageID: string) => void;
  OnReplyToMessage?: (message: InboxMessageModel) => void;
  OnQuoteMessage?: (message: InboxMessageModel, quoteSnippet: string) => void;
  OnCopyMessage: (message: InboxMessageModel, plainText: string) => void;
  OnOpenAttachModal?: (thread: InboxThreadModel) => void;
  OnMessageContextMenu?: (
    thread: InboxThreadModel,
    message: InboxMessageModel,
    event: MouseEvent,
  ) => void;
}

/** Result returned by {@link RenderChatStreamList}. */
export interface ChatStreamRenderResult {
  Element: HTMLElement;
  Plan: InboxChatStreamPlanModel;
}

/** Render the continuous chat-stream DOM container for a conversation thread. */
export function RenderChatStreamList(ctx: ChatStreamRenderContext): ChatStreamRenderResult {
  const { Document: doc, Thread: thread } = ctx;
  const plan = BuildChatStreamPlan(ctx.VisibleMessages, {
    CurrentUserAddress: ctx.CurrentUserAddress,
    AccountAddress: ctx.AccountAddress,
    Participants: thread.Participants,
    IsRead: thread.IsRead,
    UnreadCount: thread.UnreadCount,
    VisibleCount: ctx.VisibleCount,
  });

  const stream = CreateEl(doc, 'div', 'mj-inbox-chat-stream');
  stream.dataset['testid'] = 'inbox-chat-stream';
  stream.setAttribute('role', 'log');
  stream.setAttribute('aria-label', `${thread.Subject || 'Chat'} messages`);

  if (plan.HiddenEarlierCount > 0) {
    stream.appendChild(buildLoadEarlierBar(ctx, plan.HiddenEarlierCount));
  }

  for (const item of plan.Items) {
    if (item.DateSeparatorLabel) {
      stream.appendChild(buildDateSeparator(doc, item.DateSeparatorLabel));
    }
    if (item.ShowUnreadDividerBefore) {
      stream.appendChild(buildUnreadDivider(doc));
    }
    stream.appendChild(buildChatRow(ctx, item));
  }

  return { Element: stream, Plan: plan };
}

function buildLoadEarlierBar(ctx: ChatStreamRenderContext, hiddenCount: number): HTMLElement {
  const wrap = CreateEl(ctx.Document, 'div', 'mj-inbox-chat-load-earlier-wrap');
  const label = `Load earlier messages (${hiddenCount})`;
  const btn = CreateBtn(ctx.Document, 'mj-inbox-chat-load-earlier', label, 'inbox-chat-load-earlier');
  ctx.Listeners.Add(btn, 'click', () => ctx.OnLoadEarlier());
  wrap.appendChild(btn);
  return wrap;
}

const QUOTED_REPLY_EXPAND_THRESHOLD_CHARS = 140; // show Show more/less toggle when quote snippet exceeds ~2 lines

function buildDateSeparator(doc: Document, label: string): HTMLElement {
  const row = CreateEl(doc, 'div', 'mj-inbox-chat-date-sep');
  row.dataset['testid'] = 'inbox-chat-date-sep';
  row.setAttribute('role', 'separator');
  row.setAttribute('aria-label', label);
  row.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-date-pill', label));
  return row;
}

function buildUnreadDivider(doc: Document): HTMLElement {
  const row = CreateEl(doc, 'div', 'mj-inbox-chat-unread-divider');
  row.dataset['testid'] = 'inbox-chat-unread-divider';
  row.setAttribute('role', 'separator');
  row.setAttribute('aria-label', 'New unread messages');
  row.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-unread-label', 'New'));
  return row;
}

function buildChatRow(ctx: ChatStreamRenderContext, item: InboxChatStreamItemModel): HTMLElement {
  const { Document: doc, Thread: thread } = ctx;
  const message = item.Message;
  const isActionMenuOpen = InboxIdsEqual(ctx.OpenMessageActionsMenuId, message.ID);
  const isOverflowMenuOpen = InboxIdsEqual(ctx.OpenOverflowMenuMsgId, message.ID);

  const row = CreateEl(doc, 'article', 'mj-inbox-chat-row');
  row.dataset['messageId'] = message.ID;
  row.dataset['testid'] = `inbox-msg-${message.ID}`;
  row.dataset['self'] = String(item.IsSelf);
  row.dataset['grouped'] = String(item.IsGroupedWithPrevious);
  const isMoreReactionsOpen = InboxIdsEqual(ctx.OpenMoreReactionsMsgId, message.ID);
  if (isActionMenuOpen || isMoreReactionsOpen || isOverflowMenuOpen) {
    row.dataset['actionsOpen'] = 'true';
  }
  if (message.OutboxState && message.OutboxState !== 'None') {
    row.dataset['outboxState'] = message.OutboxState;
  }
  if (message.IsDraft) {
    row.dataset['draft'] = 'true';
  }
  if (ctx.OnMessageContextMenu) {
    ctx.Listeners.Add(row, 'contextmenu', (evt) => {
      if (evt.target instanceof Element && evt.target.closest('a[href], input, textarea, [contenteditable="true"]')) {
        return;
      }
      const selectedText = doc.getSelection?.()?.toString().trim() ?? '';
      if (selectedText.length > 0) return;
      evt.preventDefault();
      ctx.OnMessageContextMenu?.(thread, message, evt as MouseEvent);
    });
  }

  if (!item.IsSelf) {
    row.appendChild(buildParticipantAvatarSlot(ctx, message, item.IsGroupedWithPrevious));
  }

  const stack = CreateEl(doc, 'div', 'mj-inbox-chat-stack');
  if (!item.IsGroupedWithPrevious) {
    stack.appendChild(buildBubbleMetaRow(ctx, item));
  }

  let sanitized: ReturnType<typeof ParseAndSanitizeChatMessage>;
  try {
    sanitized = ParseAndSanitizeChatMessage(doc, message);
  } catch {
    const fallbackFrag = doc.createDocumentFragment();
    const fallbackText = (message.BodyPlainText || '').trim();
    if (fallbackText) {
      fallbackFrag.appendChild(CreateEl(doc, 'p', undefined, fallbackText));
    }
    sanitized = {
      Fragment: fallbackFrag,
      QuotedReply: null,
      HasBodyContent: fallbackText.length > 0,
      StrippedImageCount: 0,
      StrippedAttachmentTagCount: 0,
      PlainTextSummary: fallbackText,
    };
  }
  const plainForActions = sanitized.PlainTextSummary || (message.BodyPlainText || '').trim();
  const bubbleWrap = CreateEl(doc, 'div', 'mj-inbox-chat-bubble-wrap');
  const bubble = buildChatBubble(ctx, item, sanitized);

  bubbleWrap.appendChild(bubble);
  if (item.IsGroupedWithPrevious) {
    const groupedTime = CreateEl(doc, 'time', 'mj-inbox-chat-grouped-time', item.ShortTimeLabel);
    groupedTime.setAttribute('datetime', message.SentOrReceivedAt);
    groupedTime.title = item.FullTimestampLabel;
    groupedTime.dataset['testid'] = `inbox-chat-time-${message.ID}`;
    bubbleWrap.appendChild(groupedTime);
  }
  bubbleWrap.appendChild(buildHoverActionPill(ctx, item, plainForActions));
  stack.appendChild(bubbleWrap);

  const reactionsBar = buildCompactReactionPills(ctx, message);
  if (reactionsBar) {
    stack.appendChild(reactionsBar);
  }

  row.appendChild(stack);
  return row;
}

function buildParticipantAvatarSlot(
  ctx: ChatStreamRenderContext,
  message: InboxMessageModel,
  isGrouped: boolean,
): HTMLElement {
  const slot = CreateEl(ctx.Document, 'div', 'mj-inbox-chat-avatar-col');
  if (isGrouped) {
    slot.setAttribute('aria-hidden', 'true');
    return slot;
  }
  const displayName = message.SenderName || 'Unknown';
  const avatar = CreateEl(ctx.Document, 'div', 'mj-inbox-avatar mj-inbox-chat-avatar', ExtractInitials(displayName));
  avatar.dataset['tone'] = String(ResolveAvatarToneIndex(message.SenderAddress || displayName));
  const lookupId =
    (message.SenderAddress && !IsUuidIdentifier(message.SenderAddress) && message.SenderAddress.includes('@')
      ? message.SenderAddress
      : null) ??
    message.SenderExternalUserID ??
    null;
  AttachLazyAvatarPhoto(avatar, ctx.Thread.AccountID, lookupId, ctx.ResolveParticipantAvatar, displayName);
  if (ctx.OnBindPersonHover && !message.IsDraft) {
    const seed = BuildInboxPersonSeed({
      Address: message.SenderAddress,
      DisplayName: displayName,
      ExternalUserID: message.SenderExternalUserID,
      AccountID: ctx.Thread.AccountID,
      ProviderType: ctx.Thread.ChannelDriverClass,
      IsUuidAddress: Boolean(message.SenderAddress && IsUuidIdentifier(message.SenderAddress)),
    });
    if (HasActionablePersonIdentity(seed)) {
      avatar.tabIndex = 0;
      avatar.setAttribute('role', 'button');
      avatar.setAttribute('aria-label', `View profile for ${displayName}`);
      ctx.OnBindPersonHover(avatar, avatar, seed, `chat-avatar::${message.ID}`, true);
    }
  }
  slot.appendChild(avatar);
  return slot;
}

function buildBubbleMetaRow(ctx: ChatStreamRenderContext, item: InboxChatStreamItemModel): HTMLElement {
  const doc = ctx.Document;
  const message = item.Message;
  const meta = CreateEl(doc, 'div', 'mj-inbox-chat-meta');
  if (!item.IsSelf) {
    const senderName =
      message.IsDraft && (!message.SenderName || message.SenderName === 'Unknown')
        ? 'Draft'
        : message.SenderName;
    const senderEl = CreateEl(doc, 'span', 'mj-inbox-chat-sender', senderName);
    if (ctx.OnBindPersonHover && !message.IsDraft) {
      const seed = BuildInboxPersonSeed({
        Address: message.SenderAddress,
        DisplayName: senderName,
        ExternalUserID: message.SenderExternalUserID,
        AccountID: ctx.Thread.AccountID,
        ProviderType: ctx.Thread.ChannelDriverClass,
        IsUuidAddress: Boolean(message.SenderAddress && IsUuidIdentifier(message.SenderAddress)),
      });
      if (HasActionablePersonIdentity(seed)) {
        senderEl.tabIndex = 0;
        senderEl.setAttribute('role', 'button');
        senderEl.setAttribute('aria-label', `View profile for ${senderName}`);
        ctx.OnBindPersonHover(senderEl, senderEl, seed, `chat-sender::${message.ID}`, true);
      }
    }
    meta.appendChild(senderEl);
  }

  const time = CreateEl(doc, 'time', 'mj-inbox-chat-time', item.ExactTimestampLabel);
  time.setAttribute('datetime', message.SentOrReceivedAt);
  time.title = item.FullTimestampLabel;
  time.dataset['testid'] = `inbox-chat-time-${message.ID}`;
  meta.appendChild(time);

  const statusChip = buildSpecialStateChip(doc, message);
  if (statusChip) {
    meta.appendChild(statusChip);
  }
  return meta;
}

function buildSpecialStateChip(doc: Document, message: InboxMessageModel): HTMLElement | null {
  const isCancelled = message.OutboxState === 'Cancelled';
  const isFailed = message.OutboxState === 'Failed';
  const isPersistedDraft =
    Boolean(message.IsDraft) && (!message.OutboxState || message.OutboxState === 'None');
  if (isCancelled || isFailed) {
    const chip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-not-sent', 'Not sent');
    chip.dataset['testid'] = `inbox-msg-not-sent-badge-${message.ID}`;
    return chip;
  }
  if (isPersistedDraft) {
    const chip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-draft', 'Draft — not sent');
    chip.dataset['testid'] = `inbox-msg-draft-badge-${message.ID}`;
    return chip;
  }
  if (message.OutboxState === 'Pending Approval') {
    const chip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-approval', 'Pending Approval');
    chip.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
    return chip;
  }
  if (message.OutboxState === 'Queued' || message.OutboxState === 'Sending') {
    const chip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-pending', message.OutboxState);
    chip.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
    return chip;
  }
  return null;
}

function buildChatBubble(
  ctx: ChatStreamRenderContext,
  item: InboxChatStreamItemModel,
  sanitized: ReturnType<typeof ParseAndSanitizeChatMessage>,
): HTMLElement {
  const { Document: doc } = ctx;
  const message = item.Message;
  const bubble = CreateEl(doc, 'div', 'mj-inbox-chat-bubble');
  bubble.dataset['self'] = String(item.IsSelf);
  bubble.dataset['grouped'] = String(item.IsGroupedWithPrevious);
  bubble.dataset['testid'] = `inbox-chat-bubble-${message.ID}`;

  const specialBanner = ctx.BuildSpecialStateBanner(message);
  if (specialBanner) {
    bubble.appendChild(specialBanner);
  }

  if (sanitized.QuotedReply) {
    bubble.appendChild(buildQuotedReplyCard(ctx, message.ID, sanitized.QuotedReply));
  }

  const isRawView = ctx.RawViewMessageIds.has(message.ID.toLowerCase());
  const hasAttachments = Boolean(message.Attachments && message.Attachments.length > 0);
  const hasStrippedMedia =
    !hasAttachments && (sanitized.StrippedImageCount > 0 || sanitized.StrippedAttachmentTagCount > 0);
  if (isRawView) {
    const rawPre = CreateEl(
      doc,
      'pre',
      'mj-inbox-chat-raw',
      (message.BodyHTML && message.BodyHTML.trim()) || message.BodyPlainText || '',
    );
    rawPre.dataset['testid'] = `inbox-chat-raw-${message.ID}`;
    bubble.appendChild(rawPre);
  } else {
    const bodyEl = CreateEl(doc, 'div', 'mj-inbox-chat-body');
    bodyEl.dataset['testid'] = `inbox-chat-body-${message.ID}`;
    if (sanitized.HasBodyContent) {
      bodyEl.appendChild(sanitized.Fragment);
      const activeLinks = ctx.AllLinks.filter(
        (l) =>
          l.State !== 'Dismissed' &&
          l.State !== 'Retracted' &&
          ((!l.MessageID && l.SourceOrigin !== 'SemanticSpan') || InboxIdsEqual(l.MessageID, message.ID)),
      );
      OverlayInlineEntityLinksOnDom(doc, bodyEl, activeLinks, ctx.BindEntityTrigger, message.BodyPlainText ?? undefined);
    }
    if (hasStrippedMedia) {
      const placeholder = CreateEl(doc, 'span', 'mj-inbox-chat-media-placeholder');
      placeholder.dataset['testid'] = `inbox-chat-media-placeholder-${message.ID}`;
      const icon = CreateEl(
        doc,
        'i',
        sanitized.StrippedImageCount > 0 ? 'fa-regular fa-image' : 'fa-solid fa-paperclip',
      );
      icon.setAttribute('aria-hidden', 'true');
      const label =
        sanitized.StrippedImageCount > 1
          ? `${sanitized.StrippedImageCount} inline images (view in source channel)`
          : sanitized.StrippedImageCount === 1
            ? 'Inline image (view in source channel)'
            : 'Attachment (view in source channel)';
      placeholder.append(icon, doc.createTextNode(label));
      bodyEl.appendChild(placeholder);
    } else if (!sanitized.HasBodyContent && !hasAttachments && !sanitized.QuotedReply) {
      bodyEl.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-empty-note', '(Empty message)'));
    }
    if (bodyEl.childNodes.length > 0) {
      bubble.appendChild(bodyEl);
    }
  }

  if (hasAttachments) {
    bubble.appendChild(ctx.BuildAttachmentsRow(message));
  }

  return bubble;
}

function buildQuotedReplyCard(
  ctx: ChatStreamRenderContext,
  messageID: string,
  quote: InboxChatQuotedReplyModel,
): HTMLElement {
  const { Document: doc } = ctx;
  const isExpanded = ctx.ExpandedQuoteMessageIds.has(messageID.toLowerCase());
  const isLong = quote.PreviewText.length > QUOTED_REPLY_EXPAND_THRESHOLD_CHARS;

  const card = CreateEl(doc, 'div', 'mj-inbox-chat-quote-card');
  card.dataset['testid'] = `inbox-chat-quote-${messageID}`;
  if (isExpanded) {
    card.dataset['expanded'] = 'true';
  }

  if (quote.SenderName || quote.TimestampLabel) {
    const head = CreateEl(doc, 'div', 'mj-inbox-chat-quote-head');
    if (quote.SenderName) {
      head.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-quote-sender', quote.SenderName));
    }
    if (quote.TimestampLabel) {
      head.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-quote-time', quote.TimestampLabel));
    }
    card.appendChild(head);
  }

  const snippet = CreateEl(doc, 'div', 'mj-inbox-chat-quote-snippet', quote.PreviewText);
  if (isExpanded) {
    snippet.dataset['expanded'] = 'true';
  }
  card.appendChild(snippet);

  if (isLong) {
    const toggleBtn = CreateBtn(
      doc,
      'mj-inbox-chat-quote-expand-btn',
      isExpanded ? 'Show less' : 'Show more',
      `inbox-chat-quote-toggle-${messageID}`,
    );
    toggleBtn.setAttribute('aria-expanded', String(isExpanded));
    ctx.Listeners.Add(toggleBtn, 'click', (evt) => {
      evt.stopPropagation();
      ctx.OnToggleExpandQuote(messageID);
    });
    card.appendChild(toggleBtn);
  }

  return card;
}

function buildHoverActionPill(
  ctx: ChatStreamRenderContext,
  item: InboxChatStreamItemModel,
  plainFallback: string,
): HTMLElement {
  const { Document: doc, Thread: thread } = ctx;
  const message = item.Message;
  const pill = CreateEl(doc, 'div', 'mj-inbox-chat-hover-pill');
  pill.setAttribute('role', 'toolbar');
  pill.setAttribute('aria-label', `Message actions for ${message.SenderName}`);
  pill.dataset['testid'] = `inbox-chat-actions-${message.ID}`;

  if (ctx.IsReactionCapable && ctx.ReactionCapabilities.Supported && !message.IsDraft) {
    const reactions = ctx.GetEffectiveReactions(message);
    const quickGroup = CreateEl(doc, 'span', 'mj-inbox-quick-react-picker mj-inbox-chat-hover-react-group');
    quickGroup.dataset['testid'] = `inbox-msg-quick-react-${message.ID}`;
    quickGroup.setAttribute('role', 'group');
    quickGroup.setAttribute('aria-label', 'Quick reactions');
    AppendProviderQuickReactionButtons(quickGroup, {
      Document: doc,
      Listeners: ctx.Listeners,
      Message: message,
      Capabilities: ctx.ReactionCapabilities,
      Reactions: reactions,
      IsMorePickerOpen: InboxIdsEqual(ctx.OpenMoreReactionsMsgId, message.ID),
      ButtonClassName: 'mj-inbox-chat-hover-btn mj-inbox-chat-hover-emoji mj-inbox-quick-react-btn',
      OnToggleReaction: ctx.OnToggleReaction,
      OnToggleMorePicker: ctx.OnToggleMoreReactionsPicker,
      OnOpenEmojiPicker: ctx.OnOpenEmojiPicker,
    });
    pill.appendChild(quickGroup);
    pill.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-hover-sep'));
  }

  const supportsQuote = ctx.SupportsQuoteReply !== false;
  if (supportsQuote && ctx.OnQuoteMessage) {
    pill.appendChild(
      makeHoverIconBtn(doc, ctx.Listeners, 'fa-solid fa-quote-left', 'Quote reply', `inbox-chat-action-quote-${message.ID}`, () => {
        ctx.OnQuoteMessage?.(message, plainFallback);
      }),
    );
  }

  if (ctx.OnReplyToMessage) {
    pill.appendChild(
      makeHoverIconBtn(doc, ctx.Listeners, 'fa-solid fa-reply', 'Reply', `inbox-chat-action-reply-${message.ID}`, () => {
        ctx.OnReplyToMessage?.(message);
      }),
    );
  }

  // Sleek Teams-style `⋯` overflow menu (Copy, Link Record, View Raw/Formatted Source, plus Actions ONLY if any apply)
  const overflowWrap = CreateEl(doc, 'div', 'mj-inbox-chat-overflow-wrap');
  const isOverflowOpen = InboxIdsEqual(ctx.OpenOverflowMenuMsgId, message.ID);
  const moreBtn = CreateBtn(doc, 'mj-inbox-chat-hover-btn', '', `inbox-chat-action-more-${message.ID}`);
  moreBtn.title = 'More actions';
  moreBtn.setAttribute('aria-label', 'More actions');
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.setAttribute('aria-expanded', String(isOverflowOpen));
  const moreIcon = CreateEl(doc, 'i', 'fa-solid fa-ellipsis');
  moreIcon.setAttribute('aria-hidden', 'true');
  moreBtn.appendChild(moreIcon);
  ctx.Listeners.Add(moreBtn, 'click', (evt) => {
    evt.stopPropagation();
    ctx.OnToggleOverflowMenu?.(message.ID);
  });
  overflowWrap.appendChild(moreBtn);

  if (isOverflowOpen) {
    const menu = CreateEl(doc, 'div', 'mj-inbox-chat-overflow-menu');
    menu.setAttribute('role', 'menu');
    menu.dataset['testid'] = `inbox-chat-overflow-menu-${message.ID}`;

    const addOverflowItem = (
      iconClass: string,
      label: string,
      testId: string,
      onClick: () => void,
    ): void => {
      const btn = CreateBtn(doc, 'mj-inbox-msg-actions-item', '', testId);
      btn.setAttribute('role', 'menuitem');
      const ic = CreateEl(doc, 'i', iconClass);
      ic.setAttribute('aria-hidden', 'true');
      const txt = CreateEl(doc, 'span', 'mj-inbox-msg-actions-item-label', label);
      btn.append(ic, txt);
      ctx.Listeners.Add(btn, 'click', (evt) => {
        evt.stopPropagation();
        ctx.OnToggleOverflowMenu?.(message.ID);
        onClick();
      });
      menu.appendChild(btn);
    };

    addOverflowItem('fa-regular fa-copy', 'Copy message', `inbox-chat-action-copy-${message.ID}`, () => {
      ctx.OnCopyMessage(message, plainFallback);
    });

    if (ctx.OnOpenAttachModal && GetLatestRealInboxMessage(thread)) {
      addOverflowItem('fa-solid fa-link', 'Link record', `inbox-chat-action-link-${message.ID}`, () => {
        ctx.OnOpenAttachModal?.(thread);
      });
    }

    const hasRawSource = Boolean((message.BodyHTML && message.BodyHTML.trim()) || plainFallback);
    if (hasRawSource) {
      const isRaw = ctx.RawViewMessageIds.has(message.ID.toLowerCase());
      addOverflowItem(
        'fa-solid fa-code',
        isRaw ? 'View formatted message' : 'View raw source',
        `inbox-chat-action-raw-${message.ID}`,
        () => ctx.OnToggleRawView(message.ID),
      );
    }

    if (ctx.CanShowMessageActions(message) && ctx.AppendOverflowMessageActions) {
      menu.appendChild(CreateEl(doc, 'div', 'mj-inbox-chat-overflow-divider'));
      ctx.AppendOverflowMessageActions(menu, message);
    }

    overflowWrap.appendChild(menu);
    ctx.Listeners.Add(doc, 'click', (evt) => {
      const target = evt.target as Node | null;
      if (target && !overflowWrap.contains(target)) {
        ctx.OnToggleOverflowMenu?.(message.ID);
      }
    });
    ctx.Listeners.Add(doc, 'keydown', (evt) => {
      if ((evt as KeyboardEvent).key === 'Escape') {
        ctx.OnToggleOverflowMenu?.(message.ID);
      }
    });
  }

  pill.appendChild(overflowWrap);

  return pill;
}

function makeHoverIconBtn(
  doc: Document,
  listeners: InboxDomListenerBag,
  iconClass: string,
  label: string,
  testId: string,
  onClick: () => void,
): HTMLButtonElement {
  const btn = CreateBtn(doc, 'mj-inbox-chat-hover-btn', '', testId);
  btn.title = label;
  btn.setAttribute('aria-label', label);
  const icon = CreateEl(doc, 'i', iconClass);
  icon.setAttribute('aria-hidden', 'true');
  btn.appendChild(icon);
  listeners.Add(btn, 'click', (evt) => {
    evt.stopPropagation();
    onClick();
  });
  return btn;
}

function buildCompactReactionPills(
  ctx: ChatStreamRenderContext,
  message: InboxMessageModel,
): HTMLElement | null {
  return BuildMessageReactionsBar({
    Document: ctx.Document,
    Listeners: ctx.Listeners,
    Message: message,
    Capabilities: ctx.ReactionCapabilities,
    Reactions: ctx.GetEffectiveReactions(message),
    IsMorePickerOpen: InboxIdsEqual(ctx.OpenMoreReactionsMsgId, message.ID),
    InlineErrorMessage: ctx.GetReactionError(message.ID),
    BarClassName: 'mj-inbox-chat-reactions',
    ShowQuickPicker: false,
    OnToggleReaction: ctx.OnToggleReaction,
    OnToggleMorePicker: ctx.OnToggleMoreReactionsPicker,
    OnOpenEmojiPicker: ctx.OnOpenEmojiPicker,
    OnDismissError: ctx.OnDismissReactionError,
    OnBindReactionPillHover: ctx.OnBindReactionPillHover,
  });
}
