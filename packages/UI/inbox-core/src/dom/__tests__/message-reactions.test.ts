/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import {
  ApplyLayoutPrefsToInboxUserSettings,
  CreateFailClosedGovernancePolicy,
  InboxUserSettingsToLayoutPrefs,
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
  TEAMS_ALLOWED_EMOJIS,
  TEAMS_QUICK_REACTIONS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  type InboxChannelCapabilitiesModel,
  type InboxMessageModel,
  type InboxReactionCapabilities,
  type InboxThreadModel,
  type InboxToggleReactionRequest,
  type InboxToggleReactionResult,
} from '../../index.js';
import { ComputeEmojiPickerPosition } from '../emoji-picker.controller.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function makeThread(options: {
  ID: string;
  DriverClass: string;
  SourceChannelKind: InboxThreadModel['SourceChannelKind'];
  Shape: 'Mail' | 'Conversation';
  ReactionCapabilities?: InboxReactionCapabilities;
  Reactions?: InboxThreadModel['Messages'][number]['Reactions'];
  IsDraft?: boolean;
}): InboxThreadModel {
  return {
    ID: options.ID,
    AccountID: 'acct-icf-1',
    ChannelTypeID: `ct-${options.DriverClass.toLowerCase()}`,
    ChannelDisplayName: options.DriverClass,
    ChannelDriverClass: options.DriverClass,
    ChannelCategory: 'FirstParty',
    ChannelShape: options.Shape,
    SourceChannelKind: options.SourceChannelKind,
    Subject: 'Aged Gouda Tasting Schedule',
    Snippet: 'Can we confirm the Zurich dairy showcase times?',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@cheese-federation.org',
    Participants: [
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', Role: 'From', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-28T16:00:00.000Z',
    Status: 'Open',
    IsRead: true,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    SupportsReactions: options.ReactionCapabilities?.Supported ?? false,
    ReactionCapabilities: options.ReactionCapabilities,
    EntityLinks: [],
    IsHydrated: true,
    Messages: [
      {
        ID: `msg-${options.ID}`,
        ThreadID: options.ID,
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: options.SourceChannelKind,
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: 'Aged Gouda Tasting Schedule',
        BodyPlainText: 'Confirming the 3pm Gruyere and aged Gouda tasting session.',
        SentOrReceivedAt: '2026-12-28T16:00:00.000Z',
        IsExternalAudience: false,
        IsDraft: options.IsDraft ?? false,
        Reactions: options.Reactions ?? [],
      },
    ],
  };
}

describe('Provider-capability-driven Message Reactions DOM behavior', () => {
  it('renders ONLY the exact 6 M365 Outlook Email allowed emojis with no unrestricted "+ more" button', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => ({
        Success: true,
        MessageID: req.MessageID,
        Reactions: [
          { Emoji: '🎉', ReactionType: 'celebrate', Count: 1, Users: [{ Name: 'Claire Dubois' }], ReactedByMe: true },
        ],
      }),
    );

    const thread = makeThread({
      ID: 'thr-outlook-1',
      DriverClass: 'OutlookGraph',
      SourceChannelKind: 'Email',
      Shape: 'Mail',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
        SupportsRemove: true,
        MaxPerMessagePerUser: 1,
      },
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnToggleMessageReaction: onToggle,
    });
    ctrl.Mount(host);

    try {
      const picker = host.querySelector<HTMLElement>('[data-testid="inbox-msg-quick-react-msg-thr-outlook-1"]');
      expect(picker).not.toBeNull();
      expect(picker?.dataset['restricted']).toBe('true');

      const buttons = Array.from(picker!.querySelectorAll<HTMLButtonElement>('.mj-inbox-quick-react-btn'));
      expect(buttons.map((b) => b.textContent)).toEqual(['👍', '❤️', '🎉', '😂', '😮', '😢']);

      // Restricted Outlook Email provider MUST NOT render the "+ more" unrestricted emoji button.
      expect(host.querySelector('[data-testid="inbox-reaction-more-btn-msg-thr-outlook-1"]')).toBeNull();

      // Clicking Celebrate optimistically toggles pill and invokes OnToggleMessageReaction.
      const celebrateBtn = buttons[2]!;
      celebrateBtn.click();

      const optimisticPill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-thr-outlook-1-celebrate"]',
      );
      expect(optimisticPill).not.toBeNull();
      expect(optimisticPill?.dataset['reacted']).toBe('true');
      expect(optimisticPill?.getAttribute('aria-pressed')).toBe('true');

      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
      expect(onToggle).toHaveBeenCalledWith({
        MessageID: 'msg-thr-outlook-1',
        ReactionType: 'celebrate',
        Action: 'add',
      });
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('completely hides reaction triggers and pickers on Gmail / unsupported providers', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeThread({
      ID: 'thr-gmail-1',
      DriverClass: 'GmailOAuth',
      SourceChannelKind: 'Email',
      Shape: 'Mail',
      ReactionCapabilities: { ...UNSUPPORTED_REACTION_CAPABILITIES },
    });

    const ctrl = new MJInboxThreadDetailController({ Thread: thread });
    ctrl.Mount(host);

    try {
      expect(host.querySelector('[data-testid="inbox-msg-reactions-msg-thr-gmail-1"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-msg-quick-react-msg-thr-gmail-1"]')).toBeNull();
      expect(host.querySelector('.mj-inbox-quick-react-btn')).toBeNull();
      expect(host.querySelector('.mj-inbox-reaction-pill')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('renders Teams 6 quick emojis PLUS the "+" rich emoji picker button when full Unicode is enabled', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeThread({
      ID: 'thr-teams-1',
      DriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Shape: 'Conversation',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: TEAMS_QUICK_REACTIONS,
        SupportsRemove: true,
      },
    });

    const ctrl = new MJInboxThreadDetailController({ Thread: thread });
    ctrl.Mount(host);

    try {
      const picker = host.querySelector<HTMLElement>('[data-testid="inbox-msg-quick-react-msg-thr-teams-1"]');
      expect(picker).not.toBeNull();
      const buttons = Array.from(
        picker!.querySelectorAll<HTMLButtonElement>('.mj-inbox-quick-react-btn:not(.mj-inbox-reaction-more-btn)'),
      );
      expect(buttons.map((b) => b.textContent)).toEqual(['👍', '❤️', '😂', '😮', '😢', '😡']);
      expect(host.querySelector('[data-testid="inbox-reaction-more-btn-msg-thr-teams-1"]')).not.toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('exposes the rich searchable "+" Emoji Picker popover for full-Unicode Slack / Teams / Collaboration providers', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onRecordRecent = vi.fn();
    const onDetailInteraction = vi.fn();
    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => ({
        Success: true,
        MessageID: req.MessageID,
        Reactions: [{ Emoji: '🔥', ReactionType: '🔥', Count: 1, Users: [{ Name: 'Claire Dubois', IsSelf: true }], ReactedByMe: true }],
      }),
    );

    const thread = makeThread({
      ID: 'thr-slack-1',
      DriverClass: 'Slack',
      SourceChannelKind: 'Slack',
      Shape: 'Conversation',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        SupportsRemove: true,
      },
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      RecentReactionEmojis: ['🚀'],
      OnToggleMessageReaction: onToggle,
      OnRecordRecentEmoji: onRecordRecent,
      OnDetailInteraction: onDetailInteraction,
    });
    ctrl.Mount(host);

    try {
      const moreBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-thr-slack-1"]');
      expect(moreBtn).not.toBeNull();
      moreBtn!.click();

      const popover = host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]');
      expect(popover).not.toBeNull();
      // Recently used strip renders hydrated UserInfoEngine recents
      expect(popover!.querySelector('[data-testid="inbox-emoji-recent-rocket"]')).not.toBeNull();

      // Search for "fire" and click 🔥
      const searchInput = popover!.querySelector<HTMLInputElement>('[data-testid="inbox-emoji-picker-search"]')!;
      searchInput.value = 'fire';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));

      const fireBtn = popover!.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-opt-fire"]');
      expect(fireBtn).not.toBeNull();
      fireBtn!.click();

      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
      expect(onToggle).toHaveBeenCalledWith({
        MessageID: 'msg-thr-slack-1',
        ReactionType: '🔥',
        Action: 'add',
      });
      expect(onRecordRecent).toHaveBeenCalledWith('🔥');
      expect(onDetailInteraction).toHaveBeenCalledWith('thr-slack-1');
      // Popover closes automatically after selecting an emoji.
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('rolls back optimistically and displays a dismissible inline error notice when the provider rejects a reaction', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onNotifyError = vi.fn();
    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => ({
        Success: false,
        MessageID: req.MessageID,
        ErrorMessage: 'Microsoft Graph denied Outlook email reaction (HTTP 403).',
      }),
    );

    const thread = makeThread({
      ID: 'thr-outlook-err',
      DriverClass: 'OutlookGraph',
      SourceChannelKind: 'Email',
      Shape: 'Mail',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
        SupportsRemove: true,
        MaxPerMessagePerUser: 1,
      },
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnToggleMessageReaction: onToggle,
      OnNotifyError: onNotifyError,
    });
    ctrl.Mount(host);

    try {
      const likeBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-quick-react-msg-thr-outlook-err-like"]',
      );
      expect(likeBtn).not.toBeNull();
      likeBtn!.click();

      // Optimistic pill appears immediately, then rolls back when provider rejects.
      await vi.waitFor(() => {
        const notice = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-error-msg-thr-outlook-err"]');
        expect(notice).not.toBeNull();
        expect(notice?.getAttribute('role')).toBe('alert');
        expect(notice?.textContent).toContain('HTTP 403');
      });

      expect(host.querySelector('[data-testid="inbox-reaction-pill-msg-thr-outlook-err-like"]')).toBeNull();
      expect(onNotifyError).toHaveBeenCalledWith('Microsoft Graph denied Outlook email reaction (HTTP 403).');

      // Dismissing the inline error notice removes it cleanly.
      const dismissBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-error-dismiss-msg-thr-outlook-err"]',
      );
      expect(dismissBtn).not.toBeNull();
      dismissBtn!.click();
      expect(host.querySelector('[data-testid="inbox-reaction-error-msg-thr-outlook-err"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('disables own-reaction removal when provider declares SupportsRemove: false and hides picker on drafts', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const noRemoveThread = makeThread({
      ID: 'thr-noremove',
      DriverClass: 'Custom',
      SourceChannelKind: 'Email',
      Shape: 'Mail',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: ['👍'],
        SupportsRemove: false,
      },
      Reactions: [{ Emoji: '👍', ReactionType: 'like', Count: 1, Users: [{ Name: 'Claire Dubois' }], ReactedByMe: true }],
    });

    const ctrl = new MJInboxThreadDetailController({ Thread: noRemoveThread });
    ctrl.Mount(host);

    try {
      const pill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-noremove-like"]');
      expect(pill).not.toBeNull();
      expect(pill?.getAttribute('aria-disabled')).toBe('true');

      const quickBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-quick-react-msg-thr-noremove-like"]');
      expect(quickBtn?.disabled).toBe(true);

      // Switching to a draft message hides the reaction picker cleanly.
      const draftThread = makeThread({
        ID: 'thr-draft',
        DriverClass: 'OutlookGraph',
        SourceChannelKind: 'Email',
        Shape: 'Mail',
        ReactionCapabilities: { Supported: true, AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS, SupportsRemove: true },
        IsDraft: true,
      });
      ctrl.Update({ Thread: draftThread });
      expect(host.querySelector('[data-testid="inbox-msg-quick-react-msg-thr-draft"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('M1 & M2: allows removing own legacy reaction outside AllowedEmojis, disables joining disallowed pills, and serializes per-message toggles', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveFirst!: (res: InboxToggleReactionResult) => void;
    const onToggle = vi.fn(
      (_req: InboxToggleReactionRequest) =>
        new Promise<InboxToggleReactionResult>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const thread = makeThread({
      ID: 'thr-teams-m1',
      DriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Shape: 'Conversation',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: TEAMS_ALLOWED_EMOJIS,
        SupportsRemove: true,
      },
      Reactions: [
        // Legacy own 🎉 reaction (outside Teams 6-emoji AllowedEmojis) must still be removable!
        { Emoji: '🎉', ReactionType: 'celebrate', Count: 1, Users: [{ Name: 'Claire Dubois' }], ReactedByMe: true },
        // Colleague's 🔥 reaction (outside Teams AllowedEmojis, not reacted by me) must be disabled for joining!
        { Emoji: '🔥', ReactionType: '🔥', Count: 1, Users: [{ Name: 'Marco Bellini' }], ReactedByMe: false },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnToggleMessageReaction: onToggle,
    });
    ctrl.Mount(host);

    try {
      const celebratePill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-teams-m1-celebrate"]');
      expect(celebratePill).not.toBeNull();
      expect(celebratePill?.disabled).toBe(false);
      expect(celebratePill?.getAttribute('aria-disabled')).toBeNull();

      const firePill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-teams-m1-🔥"]');
      expect(firePill).not.toBeNull();
      expect(firePill?.getAttribute('aria-disabled')).toBe('true');
      // Clicking an aria-disabled pill does NOT invoke onToggle.
      firePill!.click();
      expect(onToggle).not.toHaveBeenCalled();

      // Click remove on legacy 🎉, then immediately click 👍 while first request is still in flight -> M2 blocks overlapping click!
      celebratePill!.click();
      const likeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-quick-react-msg-thr-teams-m1-like"]');
      likeBtn!.click();
      expect(onToggle).toHaveBeenCalledTimes(1);
      expect(onToggle).toHaveBeenCalledWith({
        MessageID: 'msg-thr-teams-m1',
        ReactionType: 'celebrate',
        Action: 'remove',
      });

      resolveFirst({
        Success: true,
        MessageID: 'msg-thr-teams-m1',
        Reactions: [{ Emoji: '🔥', ReactionType: '🔥', Count: 1, Users: [{ Name: 'Marco Bellini' }], ReactedByMe: false }],
      });
      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="inbox-reaction-pill-msg-thr-teams-m1-celebrate"]')).toBeNull();
      });
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('toggles an existing Teams reaction pill (🎉 1 -> 🎉 2 -> 🎉 1) on BOTH root channel posts AND threaded sub-message replies, plus inline "+" picker', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onDetailInteraction = vi.fn();
    const onRecordRecent = vi.fn();
    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => {
        if (req.Action === 'add' && req.ReactionType === '🎉') {
          return {
            Success: true,
            MessageID: req.MessageID,
            Reactions: [
              {
                Emoji: '🎉',
                ReactionType: '🎉',
                Count: 2,
                Users: [
                  { Name: 'Robert Smith' },
                  { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', IsSelf: true },
                ],
                ReactedByMe: true,
              },
            ],
          };
        }
        if (req.Action === 'remove' && req.ReactionType === '🎉') {
          return {
            Success: true,
            MessageID: req.MessageID,
            Reactions: [
              {
                Emoji: '🎉',
                ReactionType: '🎉',
                Count: 1,
                Users: [{ Name: 'Robert Smith' }],
                ReactedByMe: false,
              },
            ],
          };
        }
        return {
          Success: true,
          MessageID: req.MessageID,
          Reactions: [
            { Emoji: '🎉', ReactionType: '🎉', Count: 1, Users: [{ Name: 'Robert Smith' }], ReactedByMe: false },
            { Emoji: '🚀', ReactionType: '🚀', Count: 1, Users: [{ Name: 'Claire Dubois', IsSelf: true }], ReactedByMe: true },
          ],
        };
      },
    );

    const channelCaps: InboxChannelCapabilitiesModel = {
      Shape: 'Conversation',
      ConversationModel: 'channel-threaded',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
      SupportsReactions: true,
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: TEAMS_QUICK_REACTIONS,
        SupportsRemove: true,
      },
    };

    const replyMessage: InboxMessageModel = {
      ID: 'msg-teams-ch-reply-1',
      ThreadID: 'thr-teams-ch-1',
      MessageKind: 'Reply',
      Direction: 'Inbound',
      SourceChannelKind: 'Teams',
      SenderName: 'Robert Smith',
      SenderAddress: 'robert@cheese-federation.org',
      Recipients: [],
      BodyPlainText: 'Shipped the v6.3 release notes!',
      SentOrReceivedAt: '2026-12-28T16:05:00.000Z',
      IsExternalAudience: false,
      IsDraft: false,
      Reactions: [
        {
          Emoji: '🎉',
          ReactionType: '🎉',
          Count: 1,
          Users: [{ Name: 'Robert Smith' }],
          ReactedByMe: false,
        },
      ],
    };

    const thread: InboxThreadModel = {
      ...makeThread({
        ID: 'thr-teams-ch-1',
        DriverClass: 'TeamsChannels',
        SourceChannelKind: 'Teams',
        Shape: 'Conversation',
        ReactionCapabilities: channelCaps.ReactionCapabilities,
      }),
      Capabilities: channelCaps,
      Messages: [
        {
          ...makeThread({
            ID: 'thr-teams-ch-1',
            DriverClass: 'TeamsChannels',
            SourceChannelKind: 'Teams',
            Shape: 'Conversation',
            ReactionCapabilities: channelCaps.ReactionCapabilities,
          }).Messages[0]!,
          ID: 'msg-teams-ch-root-1',
          Reactions: [
            { Emoji: '👍', ReactionType: 'like', Count: 1, Users: [{ Name: 'Robert Smith' }], ReactedByMe: false },
          ],
        },
        replyMessage,
      ],
    };

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnToggleMessageReaction: onToggle,
      OnRecordRecentEmoji: onRecordRecent,
      OnDetailInteraction: onDetailInteraction,
    });
    ctrl.Mount(host);

    try {
      // Sub-message reply has Robert's 🎉 1 pill AND an inline "+" button right next to it
      const replyPill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-teams-ch-reply-1-🎉"]',
      )!;
      expect(replyPill).not.toBeNull();
      expect(replyPill.dataset['reacted']).toBe('false');
      expect(replyPill.getAttribute('aria-disabled')).toBeNull();
      expect(replyPill.querySelector('.mj-inbox-reaction-count')?.textContent).toBe('1');

      const inlineAddBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-add-btn-msg-teams-ch-reply-1"]',
      )!;
      expect(inlineAddBtn).not.toBeNull();

      // 1. Click 🎉 1 -> optimistically becomes 🎉 2 (ReactedByMe = true) and calls server add
      replyPill.click();
      const afterAddPill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-teams-ch-reply-1-🎉"]',
      )!;
      expect(afterAddPill.dataset['reacted']).toBe('true');
      expect(afterAddPill.querySelector('.mj-inbox-reaction-count')?.textContent).toBe('2');

      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
      expect(onToggle).toHaveBeenLastCalledWith({
        MessageID: 'msg-teams-ch-reply-1',
        ReactionType: '🎉',
        Action: 'add',
      });
      expect(onDetailInteraction).toHaveBeenCalledWith('thr-teams-ch-1');
      expect(onRecordRecent).toHaveBeenCalledWith('🎉');

      // 2. Click 🎉 2 again -> removes my reaction back to 🎉 1 (ReactedByMe = false)
      const activePill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-teams-ch-reply-1-🎉"]',
      )!;
      activePill.click();
      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(2));
      expect(onToggle).toHaveBeenLastCalledWith({
        MessageID: 'msg-teams-ch-reply-1',
        ReactionType: '🎉',
        Action: 'remove',
      });
      const afterRemovePill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-teams-ch-reply-1-🎉"]',
      )!;
      expect(afterRemovePill.dataset['reacted']).toBe('false');
      expect(afterRemovePill.querySelector('.mj-inbox-reaction-count')?.textContent).toBe('1');

      // 3. Click inline "+" next to 🎉 1 -> opens Emoji Picker, switch to Objects & Work category, pick 🚀
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-add-btn-msg-teams-ch-reply-1"]')!.click();
      const picker = host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]')!;
      expect(picker).not.toBeNull();
      picker.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-cat-objects"]')!.click();
      const rocketBtn = picker.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-opt-rocket"]')!;
      expect(rocketBtn).not.toBeNull();
      rocketBtn.click();

      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(3));
      expect(onToggle).toHaveBeenLastCalledWith({
        MessageID: 'msg-teams-ch-reply-1',
        ReactionType: '🚀',
        Action: 'add',
      });
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();

      // 4. Root channel post reaction pill toggle also works cleanly
      const rootPill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-teams-ch-root-1-like"]',
      )!;
      expect(rootPill).not.toBeNull();
      rootPill.click();
      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(4));
      expect(onToggle).toHaveBeenLastCalledWith({
        MessageID: 'msg-teams-ch-root-1',
        ReactionType: 'like',
        Action: 'add',
      });

      // 5. Escape key & outside-click close the Emoji Picker cleanly and restore focus on Escape
      const rootInlineAdd = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-add-btn-msg-teams-ch-root-1"]',
      )!;
      rootInlineAdd.click();
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
      expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-reaction-add-btn-msg-teams-ch-root-1');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-add-btn-msg-teams-ch-root-1"]')!.click();
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).not.toBeNull();
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('survives parent redraw while open (unread mark-read / sync), unpins on close, switches cleanly between messages, handles busy saves, and restores focus', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveInFlight!: (res: InboxToggleReactionResult) => void;
    let callNum = 0;
    const onRecordRecent = vi.fn();
    const onToggle = vi.fn((req: InboxToggleReactionRequest) => {
      callNum++;
      if (callNum === 1) {
        return new Promise<InboxToggleReactionResult>((resolve) => {
          resolveInFlight = resolve;
        });
      }
      return Promise.resolve<InboxToggleReactionResult>({
        Success: false,
        MessageID: req.MessageID,
        ErrorMessage: 'Provider rejected reaction',
      });
    });

    const teamsCaps: InboxReactionCapabilities = {
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      RequireUnicodeEmoji: true,
      QuickReactions: TEAMS_QUICK_REACTIONS,
      SupportsRemove: true,
    };

    const baseThread = makeThread({
      ID: 'thr-redraw-1',
      DriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Shape: 'Conversation',
      ReactionCapabilities: teamsCaps,
    });
    const msgA: InboxMessageModel = { ...baseThread.Messages[0]!, ID: 'msg-a', Reactions: [] };
    const msgB: InboxMessageModel = {
      ...baseThread.Messages[0]!,
      ID: 'msg-b',
      SentOrReceivedAt: '2026-12-28T16:02:00.000Z',
      Reactions: [],
    };
    const thread: InboxThreadModel = { ...baseThread, IsRead: false, Messages: [msgA, msgB] };

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      RecentReactionEmojis: ['🎉', '🔥'],
      OnToggleMessageReaction: onToggle,
      OnRecordRecentEmoji: onRecordRecent,
    });
    ctrl.Mount(host);

    try {
      // 1. Open picker on msg-a -> msg-a is pinned
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-a"]')!.click();
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).not.toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBe('true');

      // 2. Simulate full redraw while picker is open (e.g. unread auto-mark-read changing IsRead: true)
      ctrl.Update({ Thread: { ...thread, IsRead: true, Snippet: 'Updated after sync' } });
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).not.toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBe('true');

      // Clicking the NEW live "+" button on msg-a toggles the picker CLOSED (does not close-and-reopen) and unpins msg-a!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-a"]')!.click();
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBeUndefined();

      // 3. Real browser pointerdown->click sequence on msg-b while picker is open on msg-a:
      //    pointerdown closes msg-a in place WITHOUT tearing down msg-b's button, so msg-b opens on the FIRST click!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-a"]')!.click();
      const btnB = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-b"]')!;
      btnB.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBeUndefined();
      expect(btnB.isConnected).toBe(true);
      btnB.click();
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).not.toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBeUndefined();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-b"]')?.dataset['actionsOpen']).toBe('true');

      // Also verify direct keyboard switch (no pointerdown) from msg-b back to msg-a and back to msg-b
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-a"]')!.click();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-b"]')?.dataset['actionsOpen']).toBeUndefined();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBe('true');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-b"]')!.click();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-a"]')?.dataset['actionsOpen']).toBeUndefined();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-b"]')?.dataset['actionsOpen']).toBe('true');

      // Verify valid ARIA role="group" (no bare role="grid") and keyboard ArrowDown crosses from Recents into Category grid
      const pickerEl = host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]')!;
      expect(pickerEl.querySelector('[role="grid"]')).toBeNull();
      expect(pickerEl.querySelectorAll('[role="group"]').length).toBeGreaterThanOrEqual(2);
      const firstRecent = pickerEl.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-recent-tada"]')!;
      firstRecent.focus();
      firstRecent.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-emoji-recent-fire');
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(document.activeElement?.getAttribute('data-testid')).toMatch(/^inbox-emoji-opt-/);

      // Escape closes msg-b's picker, unpins msg-b, and restores focus to msg-b's trigger
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-emoji-picker"]')).toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-b"]')?.dataset['actionsOpen']).toBeUndefined();
      expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-reaction-more-btn-msg-b');

      // 4. Busy state while save is in flight: start 👍 save on msg-a, open picker -> data-busy="true" and buttons disabled
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-quick-react-msg-a-like"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-a"]')!.click();
      const busyPicker = host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]')!;
      expect(busyPicker.dataset['busy']).toBe('true');
      expect(busyPicker.getAttribute('aria-busy')).toBe('true');
      const disabledOpt = busyPicker.querySelector<HTMLButtonElement>('.mj-inbox-emoji-picker-btn')!;
      expect(disabledOpt.disabled).toBe(true);

      // Once in-flight save settles, Reconcile clears busy state and enables buttons
      resolveInFlight({
        Success: true,
        MessageID: 'msg-a',
        Reactions: [{ Emoji: '👍', ReactionType: 'like', Count: 1, Users: [{ Name: 'You', IsSelf: true }], ReactedByMe: true }],
      });
      await vi.waitFor(() => {
        expect(host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]')?.dataset['busy']).toBe('false');
      });
      expect(onRecordRecent).toHaveBeenCalledTimes(1);

      // 5. Selecting an emoji whose server call FAILS rolls back, restores focus, and does NOT record into recents
      const optToFail = host.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-recent-fire"]')!;
      optToFail.click();
      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="inbox-reaction-error-msg-a"]')).not.toBeNull();
      });
      // Still only 1 recent recorded (the failed 🔥 was NOT persisted to recents!)
      expect(onRecordRecent).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('auto-marks an unread Teams thread as read (MJ#8660) when picking an emoji from the "+" picker, and clears RecentReactionEmojis cleanly', async () => {
    // Verify clearing RecentReactionEmojis: [] actually clears persisted Reactions in InboxUserSettings
    const withRecents = ApplyLayoutPrefsToInboxUserSettings(ParseInboxUserSettings(null), {
      ...InboxUserSettingsToLayoutPrefs(ParseInboxUserSettings(null)),
      RecentReactionEmojis: ['🎉', '🚀'],
    });
    expect(ParseInboxUserSettings(SerializeInboxUserSettings(withRecents)).Reactions?.RecentEmojis).toEqual(['🎉', '🚀']);
    const cleared = ApplyLayoutPrefsToInboxUserSettings(withRecents, {
      ...InboxUserSettingsToLayoutPrefs(withRecents),
      RecentReactionEmojis: [],
    });
    expect(ParseInboxUserSettings(SerializeInboxUserSettings(cleared)).Reactions).toBeUndefined();

    // End-to-end workspace test: picking an emoji on an unread Teams thread triggers MarkRead
    const host = document.createElement('div');
    document.body.appendChild(host);
    const actionSpy = vi.fn().mockResolvedValue(true);
    const reactionSpy = vi.fn().mockResolvedValue({
      Success: true,
      MessageID: 'msg-unread-teams-1',
      Reactions: [{ Emoji: '🎉', ReactionType: 'celebrate', Count: 1, Users: [{ Name: 'You', IsSelf: true }], ReactedByMe: true }],
    });

    const unreadTeamsThread: InboxThreadModel = {
      ...makeThread({
        ID: 'thr-unread-teams-1',
        DriverClass: 'TeamsDelegatedChat',
        SourceChannelKind: 'Teams',
        Shape: 'Conversation',
        ReactionCapabilities: {
          Supported: true,
          AllowedEmojis: null,
          SupportsFullUnicodeReactions: true,
          RequireUnicodeEmoji: true,
          QuickReactions: TEAMS_QUICK_REACTIONS,
          SupportsRemove: true,
        },
      }),
      IsRead: false,
      UnreadCount: 1,
      Messages: [
        {
          ...makeThread({
            ID: 'thr-unread-teams-1',
            DriverClass: 'TeamsDelegatedChat',
            SourceChannelKind: 'Teams',
            Shape: 'Conversation',
          }).Messages[0]!,
          ID: 'msg-unread-teams-1',
        },
      ],
    };

    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [unreadTeamsThread],
        ChannelTypes: [
          {
            ID: unreadTeamsThread.ChannelTypeID,
            Name: 'TeamsDelegatedChat',
            DisplayName: 'Teams',
            DriverClass: 'TeamsDelegatedChat',
            Category: 'FirstParty',
            AuthMode: 'OAuth2',
            IsActive: true,
            Capabilities: {
              Shape: 'Conversation',
              ConversationModel: 'chat-stream',
              SupportsRichHtml: true,
              SupportsThreads: true,
              SupportsAttachments: false,
              ReadStateMode: 'Bidirectional',
              CachePolicy: 'EncryptedBodyCache',
              ExternalAudienceAware: true,
              SupportsReactions: true,
              ReactionCapabilities: unreadTeamsThread.ReactionCapabilities,
            },
          },
        ],
        Accounts: [
          {
            ID: unreadTeamsThread.AccountID,
            ChannelTypeID: unreadTeamsThread.ChannelTypeID,
            ChannelTypeName: 'Teams',
            DriverClass: 'TeamsDelegatedChat',
            Category: 'FirstParty',
            DisplayLabel: 'Claire Teams',
            AddressOrHandle: 'claire@cheese-federation.org',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ],
        Rules: [],
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: actionSpy,
        OnToggleMessageReaction: reactionSpy,
      },
    });
    ws.Mount(host);

    try {
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-unread-teams-1"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      // Picker remains open even after unread MarkRead redraws the thread!
      const picker = host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]');
      expect(picker).not.toBeNull();
      const search = picker!.querySelector<HTMLInputElement>('[data-testid="inbox-emoji-picker-search"]')!;
      search.value = 'party';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      picker!.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-opt-tada"]')!.click();

      await vi.waitFor(() => expect(reactionSpy).toHaveBeenCalledTimes(1));
      expect(actionSpy).toHaveBeenCalledWith('thr-unread-teams-1', 'MarkRead');
      expect(ws.GetLayoutPrefs().RecentReactionEmojis).toEqual(['🎉']);
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('pins email-card hover pills while picker is open and restores focus to "+" fallback when removing the last reaction deletes the inline add pill', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => ({
        Success: true,
        MessageID: req.MessageID,
        Reactions: [],
      }),
    );

    const thread = makeThread({
      ID: 'thr-email-pin-1',
      DriverClass: 'CustomMail',
      SourceChannelKind: 'Email',
      Shape: 'Mail',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        SupportsRemove: true,
      },
      Reactions: [
        { Emoji: '🎉', ReactionType: 'celebrate', Count: 1, Users: [{ Name: 'Claire Dubois', IsSelf: true }], ReactedByMe: true },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnToggleMessageReaction: onToggle,
    });
    ctrl.Mount(host);

    try {
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-thr-email-pin-1"]')!;
      expect(card.classList.contains('mj-inbox-msg-card')).toBe(true);

      // Open picker from inline "+" add button -> email card gets data-actions-open="true"
      const inlineAdd = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-add-btn-msg-thr-email-pin-1"]')!;
      inlineAdd.click();
      expect(card.dataset['actionsOpen']).toBe('true');

      // Search "party" and click 🎉 to remove the ONLY reaction on the message -> inline add pill disappears
      const picker = host.querySelector<HTMLElement>('[data-testid="inbox-emoji-picker"]')!;
      const search = picker.querySelector<HTMLInputElement>('[data-testid="inbox-emoji-picker-search"]')!;
      search.value = 'party';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      picker.querySelector<HTMLButtonElement>('[data-testid="inbox-emoji-opt-tada"]')!.click();

      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
      expect(host.querySelector('[data-testid="inbox-reaction-add-btn-msg-thr-email-pin-1"]')).toBeNull();
      // Focus falls back cleanly to the hover "+" trigger instead of dropping to document.body!
      expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-reaction-more-btn-msg-thr-email-pin-1');
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-thr-email-pin-1"]')?.dataset['actionsOpen']).toBeUndefined();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('clamps Emoji Picker popover cleanly inside viewport near right and bottom edges', () => {
    const pos = ComputeEmojiPickerPosition(
      { left: 960, top: 710, right: 988, bottom: 736, width: 28, height: 26 },
      { width: 328, height: 368 },
      { width: 1024, height: 768 },
    );
    expect(pos.Placement).toBe('top');
    expect(pos.Left + 328).toBeLessThanOrEqual(1024 - 8);
    expect(pos.Left).toBeGreaterThanOrEqual(8);
    expect(pos.Top).toBeGreaterThanOrEqual(8);
    expect(pos.Top + 368).toBeLessThanOrEqual(768 - 8);
  });
});
