/**
 * Focused L1 DOM renderer for Channel-Threaded conversations (`ConversationModel === 'channel-threaded'`),
 * such as Microsoft Teams Channels, Slack Channels, Google Chat Spaces, and Collaboration Spaces.
 *
 * Renders:
 * - A crisp, full-width, left-aligned **Root Post Card** (NEVER a right-aligned DM bubble,
 *   even when authored by the signed-in user).
 * - A cleanly nested **Threaded Replies** section below the root post with a vertical thread rail,
 *   left-aligned reply items, inline entity overlays, attachments, hover action bars, and reaction pills.
 *
 * 100% provider-agnostic (zero vendor hardcoding) and 100% MJ semantic design tokens.
 */

import {
  FormatChatFullTimestamp,
  FormatChatMessageTimestamp,
  IsChatMessageFromSelf,
  type InboxChatQuotedReplyModel,
} from '../engines/chat-stream.engine.js';
import { ResolveThreadChannelContext } from '../engines/channel-context.engine.js';
import { IsUuidIdentifier } from '../engines/compose-reply.engine.js';
import {
  BuildInboxPersonSeed,
  HasActionablePersonIdentity,
} from '../engines/person-hovercard.engine.js';
import { GetLatestRealInboxMessage } from '../engines/stream-state.engine.js';
import type {
  InboxMessageModel,
} from '../types/inbox-models.js';
import {
  OverlayInlineEntityLinksOnDom,
  ParseAndSanitizeChatMessage,
} from './chat-html-sanitizer.js';
import type { ChatStreamRenderContext } from './chat-stream-renderer.js';
import {
  AttachLazyAvatarPhoto,
  CreateBtn,
  CreateEl,
  ExtractInitials,
  InboxIdsEqual,
  ResolveAvatarToneIndex,
  ResolveMessageSenderAvatarLookupId,
} from './dom-helpers.js';
import {
  AppendProviderQuickReactionButtons,
  BuildMessageReactionsBar,
} from './reaction-bar.js';

const QUOTED_REPLY_EXPAND_THRESHOLD_CHARS = 140; // show Show more/less toggle when quote snippet exceeds ~2 lines

/** Result returned by {@link RenderChannelThreadView}. */
export interface ChannelThreadRenderResult {
  Element: HTMLElement;
  ReplyCount: number;
  HiddenEarlierReplyCount: number;
}

/**
 * Render the left-aligned root channel post card + nested threaded replies layout
 * for `ConversationModel === 'channel-threaded'`.
 */
export function RenderChannelThreadView(ctx: ChatStreamRenderContext): ChannelThreadRenderResult {
  const { Document: doc, Thread: thread, VisibleMessages: messages } = ctx;

  const channelCtx = ResolveThreadChannelContext(thread, ctx.ChannelTypes);
  const ariaTitle = channelCtx.CleanSubject || channelCtx.ChannelHashtagLabel || thread.Subject || 'Channel';
  const root = CreateEl(doc, 'div', 'mj-inbox-channel-thread');
  root.dataset['testid'] = 'inbox-channel-thread';
  root.setAttribute('role', 'log');
  root.setAttribute('aria-label', `${ariaTitle} discussion`);

  if (messages.length === 0) {
    return { Element: root, ReplyCount: 0, HiddenEarlierReplyCount: 0 };
  }

  // Prefer the explicit Original root post when present; fall back to oldest message otherwise (L1).
  const rootIdx = messages.findIndex((m) => m.MessageKind === 'Original');
  const effectiveRootIdx = rootIdx >= 0 ? rootIdx : 0;
  const rootMessage = messages[effectiveRootIdx]!;
  const allReplies = messages.filter((_, idx) => idx !== effectiveRootIdx);
  const maxVisibleReplies = Math.max(1, ctx.VisibleCount - 1);
  const hiddenEarlierReplyCount =
    allReplies.length > maxVisibleReplies ? allReplies.length - maxVisibleReplies : 0;
  const visibleReplies =
    hiddenEarlierReplyCount > 0 ? allReplies.slice(hiddenEarlierReplyCount) : allReplies;

  // Root post card — ALWAYS left-aligned, even when authored by the signed-in user
  const rootPostWrap = CreateEl(doc, 'div', 'mj-inbox-channel-root-wrap');
  rootPostWrap.dataset['testid'] = 'inbox-channel-root-post';
  rootPostWrap.appendChild(buildChannelMessageCard(ctx, rootMessage, true));
  root.appendChild(rootPostWrap);

  // Nested threaded replies section below the root post
  if (allReplies.length > 0) {
    const repliesSection = CreateEl(doc, 'section', 'mj-inbox-channel-replies');
    repliesSection.dataset['testid'] = 'inbox-channel-replies';
    repliesSection.setAttribute(
      'aria-label',
      `${allReplies.length} ${allReplies.length === 1 ? 'reply' : 'replies'}`,
    );

    const repliesHeader = CreateEl(doc, 'div', 'mj-inbox-channel-replies-header');
    repliesHeader.dataset['testid'] = 'inbox-channel-replies-header';
    const repliesIcon = CreateEl(doc, 'i', 'fa-regular fa-comments');
    repliesIcon.setAttribute('aria-hidden', 'true');
    const repliesLabel = CreateEl(
      doc,
      'span',
      'mj-inbox-channel-replies-count',
      `${allReplies.length} ${allReplies.length === 1 ? 'reply' : 'replies'}`,
    );
    repliesHeader.append(repliesIcon, repliesLabel);
    repliesSection.appendChild(repliesHeader);

    if (hiddenEarlierReplyCount > 0) {
      const loadWrap = CreateEl(doc, 'div', 'mj-inbox-chat-load-earlier-wrap');
      const loadBtn = CreateBtn(
        doc,
        'mj-inbox-chat-load-earlier',
        `Load earlier replies (${hiddenEarlierReplyCount})`,
        'inbox-chat-load-earlier',
      );
      ctx.Listeners.Add(loadBtn, 'click', () => ctx.OnLoadEarlier());
      loadWrap.appendChild(loadBtn);
      repliesSection.appendChild(loadWrap);
    }

    const repliesList = CreateEl(doc, 'div', 'mj-inbox-channel-replies-list');
    for (const reply of visibleReplies) {
      repliesList.appendChild(buildChannelMessageCard(ctx, reply, false));
    }
    repliesSection.appendChild(repliesList);
    root.appendChild(repliesSection);
  }

  return {
    Element: root,
    ReplyCount: allReplies.length,
    HiddenEarlierReplyCount: hiddenEarlierReplyCount,
  };
}

function buildChannelMessageCard(
  ctx: ChatStreamRenderContext,
  message: InboxMessageModel,
  isRootPost: boolean,
): HTMLElement {
  const { Document: doc, Thread: thread } = ctx;
  const isSelf = IsChatMessageFromSelf(
    message,
    ctx.CurrentUserAddress,
    ctx.AccountAddress,
    thread.Participants,
  );
  const isActionMenuOpen = InboxIdsEqual(ctx.OpenMessageActionsMenuId, message.ID);
  const isOverflowMenuOpen = InboxIdsEqual(ctx.OpenOverflowMenuMsgId, message.ID);
  const isMoreReactionsOpen = InboxIdsEqual(ctx.OpenMoreReactionsMsgId, message.ID);

  const article = CreateEl(
    doc,
    'article',
    isRootPost ? 'mj-inbox-channel-post-card' : 'mj-inbox-channel-reply-item',
  );
  article.dataset['messageId'] = message.ID;
  article.dataset['testid'] = `inbox-msg-${message.ID}`;
  article.dataset['role'] = isRootPost ? 'root-post' : 'channel-reply';
  article.dataset['self'] = String(isSelf);
  article.dataset['align'] = 'left';
  if (isActionMenuOpen || isMoreReactionsOpen || isOverflowMenuOpen) {
    article.dataset['actionsOpen'] = 'true';
  }
  if (message.OutboxState && message.OutboxState !== 'None') {
    article.dataset['outboxState'] = message.OutboxState;
  }
  if (message.IsDraft) {
    article.dataset['draft'] = 'true';
  }
  if (ctx.OnMessageContextMenu) {
    ctx.Listeners.Add(article, 'contextmenu', (evt) => {
      if (evt.target instanceof Element && evt.target.closest('a[href], input, textarea, [contenteditable="true"]')) {
        return;
      }
      const selectedText = doc.getSelection?.()?.toString().trim() ?? '';
      if (selectedText.length > 0) return;
      evt.preventDefault();
      ctx.OnMessageContextMenu?.(thread, message, evt as MouseEvent);
    });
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

  // Header row: Author avatar + Name (+ subtle "You" pill) + timestamp + hover actions
  const header = CreateEl(doc, 'header', 'mj-inbox-channel-post-header');
  const authorCluster = CreateEl(doc, 'div', 'mj-inbox-channel-post-author-cluster');
  authorCluster.appendChild(buildAuthorAvatar(ctx, message, isRootPost));

  const authorMeta = CreateEl(doc, 'div', 'mj-inbox-channel-post-author-meta');
  const authorLine = CreateEl(doc, 'div', 'mj-inbox-channel-post-author-line');
  const senderLabel =
    message.IsDraft && (!message.SenderName || message.SenderName === 'Unknown')
      ? 'Draft'
      : message.SenderName || 'Unknown';
  const authorNameEl = CreateEl(doc, 'span', 'mj-inbox-channel-post-author', senderLabel);
  authorNameEl.dataset['testid'] = `inbox-channel-author-${message.ID}`;
  if (ctx.OnBindPersonHover && !message.IsDraft) {
    const seed = BuildInboxPersonSeed({
      Address: message.SenderAddress,
      DisplayName: senderLabel,
      ExternalUserID: message.SenderExternalUserID,
      AccountID: ctx.Thread.AccountID,
      ProviderType: ctx.Thread.ChannelDriverClass,
      IsUuidAddress: Boolean(message.SenderAddress && IsUuidIdentifier(message.SenderAddress)),
    });
    if (HasActionablePersonIdentity(seed)) {
      authorNameEl.tabIndex = 0;
      authorNameEl.setAttribute('role', 'button');
      authorNameEl.setAttribute('aria-label', `View profile for ${senderLabel}`);
      ctx.OnBindPersonHover(authorNameEl, authorNameEl, seed, `channel-author::${message.ID}`, true);
    }
  }
  authorLine.appendChild(authorNameEl);

  if (isSelf) {
    const youPill = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-channel-you-pill', 'You');
    youPill.dataset['testid'] = `inbox-channel-you-pill-${message.ID}`;
    authorLine.appendChild(youPill);
  }

  const timeEl = CreateEl(
    doc,
    'time',
    'mj-inbox-channel-post-time',
    FormatChatMessageTimestamp(message.SentOrReceivedAt),
  );
  timeEl.setAttribute('datetime', message.SentOrReceivedAt);
  timeEl.title = FormatChatFullTimestamp(message.SentOrReceivedAt);
  timeEl.dataset['testid'] = `inbox-chat-time-${message.ID}`;
  authorLine.appendChild(timeEl);

  const statusChip = buildSpecialStateChip(doc, message);
  if (statusChip) {
    authorLine.appendChild(statusChip);
  }
  authorMeta.appendChild(authorLine);
  authorCluster.appendChild(authorMeta);

  header.append(authorCluster, buildChannelActionBar(ctx, message, plainForActions));
  article.appendChild(header);

  // Content body
  const contentWrap = CreateEl(doc, 'div', 'mj-inbox-channel-post-content');

  const specialBanner = ctx.BuildSpecialStateBanner(message);
  if (specialBanner) {
    contentWrap.appendChild(specialBanner);
  }

  if (sanitized.QuotedReply) {
    contentWrap.appendChild(buildQuotedReplyCard(ctx, message.ID, sanitized.QuotedReply));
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
    contentWrap.appendChild(rawPre);
  } else {
    const bodyEl = CreateEl(doc, 'div', 'mj-inbox-chat-body mj-inbox-channel-post-body');
    bodyEl.dataset['testid'] = `inbox-chat-body-${message.ID}`;
    if (sanitized.HasBodyContent) {
      bodyEl.appendChild(sanitized.Fragment);
      const activeLinks = ctx.AllLinks.filter(
        (l) =>
          l.State !== 'Dismissed' &&
          l.State !== 'Retracted' &&
          ((!l.MessageID && l.SourceOrigin !== 'SemanticSpan') || InboxIdsEqual(l.MessageID, message.ID)),
      );
      OverlayInlineEntityLinksOnDom(
        doc,
        bodyEl,
        activeLinks,
        ctx.BindEntityTrigger,
        message.BodyPlainText ?? undefined,
      );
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
      contentWrap.appendChild(bodyEl);
    }
  }

  if (hasAttachments) {
    contentWrap.appendChild(ctx.BuildAttachmentsRow(message));
  }

  const reactionsBar = BuildMessageReactionsBar({
    Document: doc,
    Listeners: ctx.Listeners,
    Message: message,
    Capabilities: ctx.ReactionCapabilities,
    Reactions: ctx.GetEffectiveReactions(message),
    IsMorePickerOpen: InboxIdsEqual(ctx.OpenMoreReactionsMsgId, message.ID),
    InlineErrorMessage: ctx.GetReactionError(message.ID),
    BarClassName: 'mj-inbox-chat-reactions mj-inbox-channel-reactions',
    ShowQuickPicker: false,
    OnToggleReaction: ctx.OnToggleReaction,
    OnToggleMorePicker: ctx.OnToggleMoreReactionsPicker,
    OnOpenEmojiPicker: ctx.OnOpenEmojiPicker,
    OnDismissError: ctx.OnDismissReactionError,
    OnBindReactionPillHover: ctx.OnBindReactionPillHover,
  });
  if (reactionsBar) {
    contentWrap.appendChild(reactionsBar);
  }

  article.appendChild(contentWrap);
  return article;
}

function buildAuthorAvatar(
  ctx: ChatStreamRenderContext,
  message: InboxMessageModel,
  isRootPost: boolean,
): HTMLElement {
  const displayName = message.SenderName || 'Unknown';
  const avatar = CreateEl(
    ctx.Document,
    'div',
    isRootPost
      ? 'mj-inbox-avatar mj-inbox-channel-post-avatar'
      : 'mj-inbox-avatar mj-inbox-channel-reply-avatar',
    ExtractInitials(displayName),
  );
  avatar.dataset['tone'] = String(
    ResolveAvatarToneIndex(message.SenderAddress || message.SenderExternalUserID || displayName),
  );
  const lookupId = ResolveMessageSenderAvatarLookupId(message, ctx.Thread);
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
      ctx.OnBindPersonHover(avatar, avatar, seed, `channel-avatar::${message.ID}`, true);
    }
  }
  return avatar;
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

function buildChannelActionBar(
  ctx: ChatStreamRenderContext,
  message: InboxMessageModel,
  plainFallback: string,
): HTMLElement {
  const { Document: doc, Thread: thread } = ctx;
  const pill = CreateEl(doc, 'div', 'mj-inbox-channel-post-actions');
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
    const btn = CreateBtn(doc, 'mj-inbox-chat-hover-btn', '', `inbox-chat-action-quote-${message.ID}`);
    btn.title = 'Quote reply';
    btn.setAttribute('aria-label', 'Quote reply');
    const ic = CreateEl(doc, 'i', 'fa-solid fa-quote-left');
    ic.setAttribute('aria-hidden', 'true');
    btn.appendChild(ic);
    ctx.Listeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      ctx.OnQuoteMessage?.(message, plainFallback);
    });
    pill.appendChild(btn);
  }

  if (ctx.OnReplyToMessage) {
    const btn = CreateBtn(doc, 'mj-inbox-chat-hover-btn', '', `inbox-chat-action-reply-${message.ID}`);
    btn.title = 'Reply';
    btn.setAttribute('aria-label', 'Reply');
    const ic = CreateEl(doc, 'i', 'fa-solid fa-reply');
    ic.setAttribute('aria-hidden', 'true');
    btn.appendChild(ic);
    ctx.Listeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      ctx.OnReplyToMessage?.(message);
    });
    pill.appendChild(btn);
  }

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
