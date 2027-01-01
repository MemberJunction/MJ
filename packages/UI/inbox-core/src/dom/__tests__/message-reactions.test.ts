/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import {
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  TEAMS_ALLOWED_EMOJIS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  type InboxReactionCapabilities,
  type InboxThreadModel,
  type InboxToggleReactionRequest,
  type InboxToggleReactionResult,
} from '../../index.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';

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

  it('renders ONLY the exact 6 Microsoft Teams allowed emojis with no unrestricted "+ more" button', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeThread({
      ID: 'thr-teams-1',
      DriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Shape: 'Conversation',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: TEAMS_ALLOWED_EMOJIS,
        SupportsRemove: true,
      },
    });

    const ctrl = new MJInboxThreadDetailController({ Thread: thread });
    ctrl.Mount(host);

    try {
      const picker = host.querySelector<HTMLElement>('[data-testid="inbox-msg-quick-react-msg-thr-teams-1"]');
      expect(picker).not.toBeNull();
      const buttons = Array.from(picker!.querySelectorAll<HTMLButtonElement>('.mj-inbox-quick-react-btn'));
      expect(buttons.map((b) => b.textContent)).toEqual(['👍', '❤️', '😂', '😮', '😢', '😡']);
      expect(host.querySelector('[data-testid="inbox-reaction-more-btn-msg-thr-teams-1"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('exposes the "+ more" emoji popover for unrestricted Slack / MJ Collaboration providers', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => ({
        Success: true,
        MessageID: req.MessageID,
        Reactions: [{ Emoji: '🔥', ReactionType: '🔥', Count: 1, Users: [{ Name: 'Claire Dubois' }], ReactedByMe: true }],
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
        SupportsRemove: true,
      },
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnToggleMessageReaction: onToggle,
    });
    ctrl.Mount(host);

    try {
      const moreBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-more-btn-msg-thr-slack-1"]');
      expect(moreBtn).not.toBeNull();
      moreBtn!.click();

      const popover = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-more-popover-msg-thr-slack-1"]');
      expect(popover).not.toBeNull();

      const fireBtn = popover!.querySelector<HTMLButtonElement>('[data-testid="inbox-more-react-msg-thr-slack-1-🔥"]');
      expect(fireBtn).not.toBeNull();
      fireBtn!.click();

      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
      expect(onToggle).toHaveBeenCalledWith({
        MessageID: 'msg-thr-slack-1',
        ReactionType: '🔥',
        Action: 'add',
      });
      // Popover closes automatically after selecting an emoji.
      expect(host.querySelector('[data-testid="inbox-reaction-more-popover-msg-thr-slack-1"]')).toBeNull();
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
});
