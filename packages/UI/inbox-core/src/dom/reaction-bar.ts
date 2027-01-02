/**
 * Reusable L1 DOM builder for provider-capability-driven message emoji reaction bars,
 * restricted/unrestricted pickers, and inline rollback error notices.
 * Shared across both classic Email cards (`thread-detail.controller.ts`) and Chat Stream bubbles.
 */

import {
  DeriveCanonicalReactionType,
  GetReactionEmojiLabel,
  ReactionEmojisEqual,
  ResolveReactionPickerEmojis,
  UNRESTRICTED_PICKER_EXTRA_EMOJIS,
} from '../engines/reactions.engine.js';
import type {
  InboxMessageModel,
  InboxMessageReactionModel,
  InboxReactionCapabilities,
} from '../types/inbox-models.js';
import { CreateEl, type InboxDomListenerBag } from './dom-helpers.js';

/** Options passed to {@link BuildMessageReactionsBar} and {@link BuildProviderQuickReactionButtons}. */
export interface MessageReactionsBarOptions {
  Document: Document;
  Listeners: InboxDomListenerBag;
  Message: InboxMessageModel;
  Capabilities: InboxReactionCapabilities;
  Reactions: ReadonlyArray<InboxMessageReactionModel>;
  /** True when the "+ more" unrestricted emoji popover is open for this message. */
  IsMorePickerOpen: boolean;
  /** Inline error message shown directly beneath the reaction bar on provider rollback. */
  InlineErrorMessage?: string | null;
  /** Optional extra CSS class appended to the root reactions bar element. */
  BarClassName?: string;
  /** When false, renders existing reaction pills + error notice only (used when quick picker lives in a hover toolbar). */
  ShowQuickPicker?: boolean;
  OnToggleReaction: (
    message: InboxMessageModel,
    reactionType: string,
    emoji: string,
    action: 'add' | 'remove',
  ) => void;
  OnToggleMorePicker: (messageID: string) => void;
  /** Optional anchored rich emoji picker opener (receives the clicked trigger button for viewport-aware positioning). */
  OnOpenEmojiPicker?: (message: InboxMessageModel, anchorEl: HTMLElement) => void;
  OnDismissError: (messageID: string) => void;
  /** Optional hover card binder invoked for every rendered reaction pill (including read-only/disabled pills). */
  OnBindReactionPillHover?: (
    anchorEl: HTMLElement,
    hoverTargetEl: HTMLElement,
    message: InboxMessageModel,
    reaction: InboxMessageReactionModel,
    allReactions: ReadonlyArray<InboxMessageReactionModel>,
  ) => void;
}

/**
 * Resolve the reaction type token to send for a clicked picker emoji, matching any existing
 * persisted bucket so pill test IDs and server reconciliation stay consistent.
 */
function resolveReactionTypeForEmoji(
  emoji: string,
  existing: InboxMessageReactionModel | undefined,
): string {
  if (existing?.ReactionType?.trim()) {
    return existing.ReactionType.trim();
  }
  return DeriveCanonicalReactionType(emoji) || emoji;
}

/**
 * Append provider-scoped quick reaction buttons (and optional unrestricted "+" popover)
 * to a target container element. Renders ONLY `Capabilities.AllowedEmojis` when restricted.
 */
export function AppendProviderQuickReactionButtons(
  container: HTMLElement,
  options: {
    Document: Document;
    Listeners: InboxDomListenerBag;
    Message: InboxMessageModel;
    Capabilities: InboxReactionCapabilities;
    Reactions: ReadonlyArray<InboxMessageReactionModel>;
    IsMorePickerOpen: boolean;
    ButtonClassName: string;
    OnToggleReaction: MessageReactionsBarOptions['OnToggleReaction'];
    OnToggleMorePicker: (messageID: string) => void;
    OnOpenEmojiPicker?: (message: InboxMessageModel, anchorEl: HTMLElement) => void;
  },
): void {
  const { Document: doc, Message: message, Capabilities: caps, Reactions: reactions } = options;
  if (!caps.Supported || message.IsDraft) {
    return;
  }

  const pickerEmojis = ResolveReactionPickerEmojis(caps);
  const canRemove = caps.SupportsRemove !== false;

  for (const emoji of pickerEmojis) {
    const existing = reactions.find((r) => ReactionEmojisEqual(r.Emoji, emoji));
    const reactionType = resolveReactionTypeForEmoji(emoji, existing);
    const label = GetReactionEmojiLabel(emoji);
    const alreadyMine = Boolean(existing?.ReactedByMe);
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = options.ButtonClassName;
    btn.textContent = emoji;
    btn.dataset['emoji'] = emoji;
    btn.dataset['reacted'] = String(alreadyMine);
    btn.dataset['testid'] = `inbox-quick-react-${message.ID}-${reactionType}`;
    btn.setAttribute('aria-pressed', String(alreadyMine));

    if (alreadyMine && !canRemove) {
      btn.disabled = true;
      btn.title = `${label} (cannot remove on this provider)`;
      btn.setAttribute('aria-label', btn.title);
    } else {
      const hint = caps.MaxPerMessagePerUser === 1 && !alreadyMine ? ' (replaces current reaction)' : '';
      btn.title = alreadyMine ? `Remove ${label}` : `React with ${label}${hint}`;
      btn.setAttribute('aria-label', btn.title);
      options.Listeners.Add(btn, 'click', (evt) => {
        evt.stopPropagation();
        options.OnToggleReaction(message, reactionType, emoji, alreadyMine ? 'remove' : 'add');
      });
    }
    container.appendChild(btn);
  }

  // Providers supporting additional emojis beyond the quick bar (AllowedEmojis === null, or a wider allowlist)
  // render a crisp "+" trigger button that opens the rich searchable Emoji Picker popover.
  // Restricted 6-emoji providers whose entire allowlist is already in the quick bar do NOT render dead extra emojis.
  const hasMoreEmojis =
    caps.AllowedEmojis === null ||
    (Array.isArray(caps.AllowedEmojis) && caps.AllowedEmojis.length > pickerEmojis.length);
  if (hasMoreEmojis) {
    const moreWrap = CreateEl(doc, 'div', 'mj-inbox-reaction-more-wrap');
    const moreBtn = doc.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = `${options.ButtonClassName} mj-inbox-reaction-more-btn`;
    moreBtn.title = 'Add reaction';
    moreBtn.setAttribute('aria-label', 'Add reaction');
    moreBtn.setAttribute('aria-expanded', String(options.IsMorePickerOpen));
    moreBtn.setAttribute('aria-haspopup', 'dialog');
    moreBtn.dataset['testid'] = `inbox-reaction-more-btn-${message.ID}`;
    const icon = CreateEl(doc, 'i', 'fa-solid fa-plus');
    icon.setAttribute('aria-hidden', 'true');
    moreBtn.appendChild(icon);
    options.Listeners.Add(moreBtn, 'click', (evt) => {
      evt.stopPropagation();
      if (options.OnOpenEmojiPicker) {
        options.OnOpenEmojiPicker(message, moreBtn);
      } else {
        options.OnToggleMorePicker(message.ID);
      }
    });
    moreWrap.appendChild(moreBtn);

    // Fallback compact popover only when a caller has not wired the rich anchored MJInboxEmojiPickerController.
    if (options.IsMorePickerOpen && !options.OnOpenEmojiPicker) {
      const popover = CreateEl(doc, 'div', 'mj-inbox-reaction-more-popover');
      popover.setAttribute('role', 'group');
      popover.setAttribute('aria-label', 'More emoji reactions');
      popover.dataset['testid'] = `inbox-reaction-more-popover-${message.ID}`;
      for (const extraEmoji of UNRESTRICTED_PICKER_EXTRA_EMOJIS) {
        const existing = reactions.find((r) => ReactionEmojisEqual(r.Emoji, extraEmoji));
        const reactionType = resolveReactionTypeForEmoji(extraEmoji, existing);
        const label = GetReactionEmojiLabel(extraEmoji);
        const alreadyMine = Boolean(existing?.ReactedByMe);
        const eBtn = doc.createElement('button');
        eBtn.type = 'button';
        eBtn.className = 'mj-inbox-quick-react-btn';
        eBtn.textContent = extraEmoji;
        eBtn.dataset['emoji'] = extraEmoji;
        eBtn.dataset['reacted'] = String(alreadyMine);
        eBtn.dataset['testid'] = `inbox-more-react-${message.ID}-${reactionType}`;
        eBtn.title = alreadyMine ? `Remove ${label}` : `React with ${label}`;
        eBtn.setAttribute('aria-label', eBtn.title);
        options.Listeners.Add(eBtn, 'click', (evt) => {
          evt.stopPropagation();
          options.OnToggleReaction(message, reactionType, extraEmoji, alreadyMine ? 'remove' : 'add');
        });
        popover.appendChild(eBtn);
      }
      moreWrap.appendChild(popover);
      options.Listeners.Add(doc, 'click', (evt) => {
        const target = evt.target as Node | null;
        if (target && !moreWrap.contains(target)) {
          options.OnToggleMorePicker(message.ID);
        }
      });
      options.Listeners.Add(doc, 'keydown', (evt) => {
        if ((evt as KeyboardEvent).key === 'Escape') {
          options.OnToggleMorePicker(message.ID);
        }
      });
    }
    container.appendChild(moreWrap);
  }
}

/**
 * Build the complete message reactions footer (existing reaction pills, provider-scoped quick
 * reaction picker when `ShowQuickPicker !== false`, and inline dismissible error notice on failure).
 * Returns `null` when reactions are unsupported and no historic reactions or error exist.
 */
export function BuildMessageReactionsBar(options: MessageReactionsBarOptions): HTMLElement | null {
  const { Document: doc, Message: message, Capabilities: caps } = options;
  const canReact = Boolean(caps.Supported) && !message.IsDraft;
  const canRemove = caps.SupportsRemove !== false;
  const reactions = options.Reactions.filter((r) => r.Count > 0);
  const showQuickPicker = options.ShowQuickPicker !== false && canReact;
  const errorText = options.InlineErrorMessage?.trim() || null;

  if (!showQuickPicker && reactions.length === 0 && !errorText) {
    return null;
  }

  const wrapper = CreateEl(
    doc,
    'div',
    options.BarClassName ? `mj-inbox-reactions-wrap ${options.BarClassName}` : 'mj-inbox-reactions-wrap',
  );

  if (showQuickPicker || reactions.length > 0) {
    const bar = CreateEl(doc, 'div', 'mj-inbox-reactions-bar');
    bar.dataset['testid'] = `inbox-msg-reactions-${message.ID}`;
    if (options.IsMorePickerOpen) {
      bar.dataset['pickerOpen'] = 'true';
    }

    for (const r of reactions) {
      const pill = doc.createElement('button');
      pill.type = 'button';
      pill.className = 'mj-inbox-reaction-pill';
      pill.dataset['reacted'] = String(Boolean(r.ReactedByMe));
      pill.dataset['reactionType'] = r.ReactionType;
      pill.dataset['emoji'] = r.Emoji;
      pill.dataset['testid'] = `inbox-reaction-pill-${message.ID}-${r.ReactionType}`;
      pill.setAttribute('aria-pressed', String(Boolean(r.ReactedByMe)));
      const emojiLabel = GetReactionEmojiLabel(r.Emoji);
      const names = r.Users.map((u) => (u.IsSelf ? 'You' : u.Name)).filter(Boolean);
      const tooltipBase = names.length > 0 ? names.join(', ') : emojiLabel;
      const blockedRemove = Boolean(r.ReactedByMe) && !canRemove;
      const blockedJoin =
        !r.ReactedByMe &&
        Array.isArray(caps.AllowedEmojis) &&
        !caps.AllowedEmojis.some((allowed) => ReactionEmojisEqual(allowed, r.Emoji));
      const statusSuffix = blockedRemove
        ? ' (cannot remove on this provider)'
        : blockedJoin
          ? ' (not available to add on this provider)'
          : '';
      // Keep aria-label concise when a rich hover card is attached so screen readers don't read
      // reactor names twice via aria-label + aria-describedby.
      const accessibleLabel = options.OnBindReactionPillHover
        ? `${emojiLabel}, ${r.Count} ${r.Count === 1 ? 'reaction' : 'reactions'}${statusSuffix}`
        : names.length > 0
          ? `${emojiLabel}, ${r.Count} ${r.Count === 1 ? 'reaction' : 'reactions'}: ${names.join(', ')}${statusSuffix}`
          : `${emojiLabel}, ${r.Count} ${r.Count === 1 ? 'reaction' : 'reactions'}${statusSuffix}`;
      pill.setAttribute('aria-label', accessibleLabel);
      if (!options.OnBindReactionPillHover) {
        pill.title = `${tooltipBase}${statusSuffix}`;
      }
      pill.append(
        CreateEl(doc, 'span', 'mj-inbox-reaction-emoji', r.Emoji),
        CreateEl(doc, 'span', 'mj-inbox-reaction-count', String(r.Count)),
      );
      const isInteractive = canReact && !blockedRemove && !blockedJoin;
      if (isInteractive) {
        options.Listeners.Add(pill, 'click', (evt) => {
          evt.stopPropagation();
          options.OnToggleReaction(message, r.ReactionType, r.Emoji, r.ReactedByMe ? 'remove' : 'add');
        });
      } else if (options.OnBindReactionPillHover) {
        // Use aria-disabled instead of native disabled so read-only pills remain keyboard-focusable
        // and hoverable for inspecting "Who Reacted" while ignoring clicks and preventing bubble (M4/L2).
        pill.setAttribute('aria-disabled', 'true');
        options.Listeners.Add(pill, 'click', (evt) => {
          evt.stopPropagation();
        });
      } else {
        pill.disabled = true;
      }
      bar.appendChild(pill);
      options.OnBindReactionPillHover?.(pill, pill, message, r, reactions);
    }

    // Inline "+" (Add Reaction) pill rendered right after existing reaction pills (Teams/Slack pattern)
    // whenever the user can add (or switch) a reaction on this message.
    const hasAddableAllowedEmoji =
      caps.AllowedEmojis === null ||
      (Array.isArray(caps.AllowedEmojis) &&
        caps.AllowedEmojis.some((allowed) => {
          const existing = reactions.find((r) => ReactionEmojisEqual(r.Emoji, allowed));
          return !existing?.ReactedByMe || canRemove;
        }));
    if (canReact && reactions.length > 0 && hasAddableAllowedEmoji && options.OnOpenEmojiPicker) {
      const addPill = doc.createElement('button');
      addPill.type = 'button';
      addPill.className = 'mj-inbox-reaction-pill mj-inbox-reaction-add-pill';
      addPill.title = 'Add reaction';
      addPill.setAttribute('aria-label', 'Add reaction');
      addPill.setAttribute('aria-haspopup', 'dialog');
      addPill.setAttribute('aria-expanded', String(options.IsMorePickerOpen));
      addPill.dataset['testid'] = `inbox-reaction-add-btn-${message.ID}`;
      const addIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      addIcon.setAttribute('aria-hidden', 'true');
      addPill.appendChild(addIcon);
      options.Listeners.Add(addPill, 'click', (evt) => {
        evt.stopPropagation();
        options.OnOpenEmojiPicker?.(message, addPill);
      });
      bar.appendChild(addPill);
    }

    if (showQuickPicker) {
      const picker = CreateEl(doc, 'div', 'mj-inbox-quick-react-picker');
      picker.dataset['testid'] = `inbox-msg-quick-react-${message.ID}`;
      picker.dataset['restricted'] = String(caps.AllowedEmojis !== null);
      if (options.IsMorePickerOpen) {
        picker.dataset['open'] = 'true';
      }
      picker.setAttribute('role', 'group');
      picker.setAttribute('aria-label', 'Quick reactions');

      AppendProviderQuickReactionButtons(picker, {
        Document: doc,
        Listeners: options.Listeners,
        Message: message,
        Capabilities: caps,
        Reactions: reactions,
        IsMorePickerOpen: options.IsMorePickerOpen,
        ButtonClassName: 'mj-inbox-quick-react-btn',
        OnToggleReaction: options.OnToggleReaction,
        OnToggleMorePicker: options.OnToggleMorePicker,
        OnOpenEmojiPicker: options.OnOpenEmojiPicker,
      });
      bar.appendChild(picker);
    }

    wrapper.appendChild(bar);
  }

  if (errorText) {
    const notice = CreateEl(doc, 'div', 'mj-inbox-reaction-error');
    notice.setAttribute('role', 'alert');
    notice.dataset['testid'] = `inbox-reaction-error-${message.ID}`;
    const icon = CreateEl(doc, 'i', 'fa-solid fa-circle-exclamation');
    icon.setAttribute('aria-hidden', 'true');
    const textSpan = CreateEl(doc, 'span', 'mj-inbox-reaction-error-text', errorText);
    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'mj-inbox-reaction-error-dismiss';
    dismissBtn.setAttribute('aria-label', 'Dismiss reaction error');
    dismissBtn.dataset['testid'] = `inbox-reaction-error-dismiss-${message.ID}`;
    const closeIcon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
    closeIcon.setAttribute('aria-hidden', 'true');
    dismissBtn.appendChild(closeIcon);
    options.Listeners.Add(dismissBtn, 'click', (evt) => {
      evt.stopPropagation();
      options.OnDismissError(message.ID);
    });
    notice.append(icon, textSpan, dismissBtn);
    wrapper.appendChild(notice);
  }

  return wrapper;
}
