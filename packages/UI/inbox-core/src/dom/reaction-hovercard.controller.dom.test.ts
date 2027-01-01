/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  TEAMS_ALLOWED_EMOJIS,
  type InboxMessageReactionModel,
  type InboxReactionCapabilities,
  type InboxThreadModel,
  type InboxToggleReactionRequest,
  type InboxToggleReactionResult,
} from '../index.js';
import { ComputeReactionHovercardPosition } from './reaction-hovercard.controller.js';
import { MJInboxThreadDetailController } from './thread-detail.controller.js';

function makeReactionThread(options: {
  ID: string;
  DriverClass?: string;
  SourceChannelKind?: InboxThreadModel['SourceChannelKind'];
  Shape?: 'Mail' | 'Conversation';
  ReactionCapabilities?: InboxReactionCapabilities;
  Reactions: InboxMessageReactionModel[];
}): InboxThreadModel {
  const driverClass = options.DriverClass ?? 'TeamsDelegatedChat';
  const sourceKind = options.SourceChannelKind ?? 'Teams';
  const shape = options.Shape ?? 'Conversation';
  return {
    ID: options.ID,
    AccountID: 'acct-icf-1',
    ChannelTypeID: `ct-${driverClass.toLowerCase()}`,
    ChannelDisplayName: driverClass,
    ChannelDriverClass: driverClass,
    ChannelCategory: 'FirstParty',
    ChannelShape: shape,
    SourceChannelKind: sourceKind,
    Subject: 'Gruyere Reserve Release',
    Snippet: 'The 24-month wheels are ready for tasting!',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@cheese-federation.org',
    Participants: [
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', Role: 'From', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-30T16:00:00.000Z',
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
    SupportsReactions: options.ReactionCapabilities?.Supported ?? true,
    ReactionCapabilities: options.ReactionCapabilities ?? {
      Supported: true,
      AllowedEmojis: TEAMS_ALLOWED_EMOJIS,
      SupportsRemove: true,
    },
    EntityLinks: [],
    IsHydrated: true,
    Messages: [
      {
        ID: `msg-${options.ID}`,
        ThreadID: options.ID,
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: sourceKind,
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: 'Gruyere Reserve Release',
        BodyPlainText: 'The 24-month wheels are ready for tasting!',
        SentOrReceivedAt: '2026-12-30T16:00:00.000Z',
        IsExternalAudience: false,
        IsDraft: false,
        Reactions: options.Reactions,
      },
    ],
  };
}

describe('MJInboxReactionHovercardController & Reaction Pill Hover Card DOM behavior', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens on hover after open delay, highlights "You" first with avatar/email/timestamp, stays open while pointer enters card, and closes after leave delay', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T16:30:00.000Z'));

    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeReactionThread({
      ID: 'thr-hc-single',
      Reactions: [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 3,
          ReactedByMe: true,
          Users: [
            {
              ID: 'u-marco',
              Name: 'Marco Bellini',
              Email: 'marco@cheese-federation.org',
              ReactedAt: '2026-12-30T16:15:00.000Z',
            },
            {
              ID: 'u-claire',
              Name: 'Claire Dubois',
              Email: 'claire@cheese-federation.org',
              IsSelf: true,
              ReactedAt: '2026-12-30T16:25:00.000Z',
            },
            {
              ID: 'u-elena',
              Name: 'Elena Rossi',
              Email: 'elena@artisanal-dairy.example',
              ReactedAt: '2026-12-30T16:10:00.000Z',
            },
          ],
        },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserAddress: 'claire@cheese-federation.org',
      ReactionHoverDelayMs: 150,
      ReactionCloseDelayMs: 180,
    });
    ctrl.Mount(host);

    try {
      const pill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-hc-single-like"]');
      expect(pill).not.toBeNull();
      // Native browser title is omitted when rich hover card is active so OS tooltips don't overlap.
      expect(pill!.title).toBe('');
      expect(pill!.getAttribute('aria-label')).toContain('Thumbs up');

      // Hover opens after the configured delay, not before.
      pill!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      vi.advanceTimersByTime(100);
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-single"]')).toBeNull();

      vi.advanceTimersByTime(60);
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-single"]');
      expect(card).not.toBeNull();
      expect(card!.getAttribute('role')).toBe('tooltip');
      expect(pill!.getAttribute('aria-describedby')).toBe(card!.id);

      // Single emoji renders crisp emoji + label + count header (no tabs).
      expect(card!.querySelector('[data-testid="inbox-reaction-hc-header"]')?.textContent).toContain('👍');
      expect(card!.querySelector('[data-testid="inbox-reaction-hc-header"]')?.textContent).toContain('Thumbs up');
      expect(card!.querySelector('[data-testid="inbox-reaction-hc-header"]')?.textContent).toContain('3');
      expect(card!.querySelector('[data-testid="inbox-reaction-hc-tabs"]')).toBeNull();

      // "You" is highlighted first with secondary display info and timestamp.
      const rows = Array.from(card!.querySelectorAll<HTMLElement>('[data-testid="inbox-reaction-hc-row"]'));
      expect(rows).toHaveLength(3);
      expect(rows[0]!.dataset['self']).toBe('true');
      expect(rows[0]!.querySelector('.mj-inbox-reaction-hc-name')?.textContent).toBe('You');
      expect(rows[0]!.querySelector('.mj-inbox-reaction-hc-secondary')?.textContent).toContain('Claire Dubois');
      expect(rows[0]!.querySelector('.mj-inbox-reaction-hc-avatar')?.textContent).toBe('CD');
      expect(rows[0]!.querySelector('.mj-inbox-reaction-hc-time')?.textContent).toBe('5m');
      expect(rows[1]!.querySelector('.mj-inbox-reaction-hc-name')?.textContent).toBe('Marco Bellini');
      expect(rows[2]!.querySelector('.mj-inbox-reaction-hc-name')?.textContent).toBe('Elena Rossi');

      // Moving pointer off pill and into hover card within grace window keeps card open.
      pill!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      vi.advanceTimersByTime(100);
      card!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      vi.advanceTimersByTime(300);
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-single"]')).not.toBeNull();

      // Leaving the hover card closes it after the close delay.
      card!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      vi.advanceTimersByTime(200);
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-single"]')).toBeNull();
      expect(pill!.hasAttribute('aria-describedby')).toBe(false);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('opens immediately on keyboard focus, supports multi-emoji tabs + grouped "All" view + arrow keys, and dismisses on Escape', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeReactionThread({
      ID: 'thr-hc-multi',
      DriverClass: 'OutlookGraph',
      SourceChannelKind: 'Email',
      Shape: 'Mail',
      ReactionCapabilities: {
        Supported: true,
        AllowedEmojis: ['👍', '❤️', '🎉'],
        SupportsRemove: true,
      },
      Reactions: [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 2,
          ReactedByMe: true,
          Users: [
            { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', IsSelf: true },
            { Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
          ],
        },
        {
          Emoji: '❤️',
          ReactionType: 'heart',
          Count: 1,
          ReactedByMe: false,
          Users: [{ Name: 'Elena Rossi', Email: 'elena@artisanal-dairy.example' }],
        },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserAddress: 'claire@cheese-federation.org',
      ReactionHoverDelayMs: 160,
      ReactionCloseDelayMs: 180,
    });
    ctrl.Mount(host);

    try {
      const heartPill = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-reaction-pill-msg-thr-hc-multi-heart"]',
      );
      expect(heartPill).not.toBeNull();

      // Keyboard focus opens immediately with zero timer delay.
      heartPill!.focus();
      heartPill!.dispatchEvent(new FocusEvent('focus'));

      const card = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-multi"]');
      expect(card).not.toBeNull();
      expect(card!.getAttribute('role')).toBe('dialog');
      expect(heartPill!.getAttribute('aria-haspopup')).toBe('dialog');
      expect(heartPill!.getAttribute('aria-expanded')).toBe('true');
      expect(heartPill!.getAttribute('aria-controls')).toBe(card!.id);
      expect(heartPill!.hasAttribute('aria-describedby')).toBe(false);
      expect(card!.dataset['activeTab']).toBe('heart');
      expect(card!.querySelectorAll('[data-testid="inbox-reaction-hc-row"]')).toHaveLength(1);
      expect(card!.textContent).toContain('Elena Rossi');

      // M3: Pressing ArrowDown on the focused pill moves keyboard focus into the dialog tablist.
      heartPill!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      const focusedHeartTab = card!.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-hc-tab-heart"]');
      expect(document.activeElement).toBe(focusedHeartTab);

      // Multi-emoji tab strip includes All (3), 👍 (2), ❤️ (1).
      const allTab = card!.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-hc-tab-all"]');
      const likeTab = card!.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-hc-tab-like"]');
      expect(allTab?.textContent).toContain('All');
      expect(allTab?.textContent).toContain('3');
      expect(focusedHeartTab?.getAttribute('aria-selected')).toBe('true');

      // Clicking "All" switches to grouped breakdown by emoji.
      allTab!.click();
      const updatedCard = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-multi"]')!;
      expect(updatedCard.dataset['activeTab']).toBe('all');
      expect(updatedCard.querySelector('[data-testid="inbox-reaction-hc-group-like"]')?.textContent).toContain('Marco Bellini');
      expect(updatedCard.querySelector('[data-testid="inbox-reaction-hc-group-heart"]')?.textContent).toContain('Elena Rossi');

      // ArrowRight from All tab advances to 👍 tab.
      const tablist = updatedCard.querySelector<HTMLElement>('[data-testid="inbox-reaction-hc-tabs"]')!;
      tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      const afterArrowCard = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-multi"]')!;
      expect(afterArrowCard.dataset['activeTab']).toBe('like');
      expect(afterArrowCard.textContent).toContain('You');
      expect(likeTab).not.toBeNull();

      // Escape dismisses the hover card cleanly and restores focus to the anchor pill without reopening.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-multi"]')).toBeNull();
      expect(heartPill!.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(heartPill);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('truncates large reaction rosters with "+N more", gracefully renders legacy count-only reactions, and works on disabled/read-only pills', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const manyUsers = Array.from({ length: 12 }, (_, idx) => ({
      ID: `user-${idx + 1}`,
      Name: `Taster ${idx + 1}`,
      Email: `taster${idx + 1}@cheese-federation.org`,
    }));

    const thread = makeReactionThread({
      ID: 'thr-hc-legacy',
      ReactionCapabilities: { Supported: false, AllowedEmojis: null, SupportsRemove: false },
      Reactions: [
        { Emoji: '👍', ReactionType: 'like', Count: 12, ReactedByMe: false, Users: manyUsers },
        // Legacy count-only reaction with empty Users array.
        { Emoji: '🎉', ReactionType: 'celebrate', Count: 4, ReactedByMe: false, Users: [] },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      ReactionHoverDelayMs: 0,
      ReactionCloseDelayMs: 0,
    });
    ctrl.Mount(host);

    try {
      // M4: Read-only pills use aria-disabled="true" directly (no wrapper span) so they stay focusable and hoverable.
      const likePill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-hc-legacy-like"]');
      expect(likePill).not.toBeNull();
      expect(likePill?.getAttribute('aria-disabled')).toBe('true');
      expect(likePill?.disabled).toBe(false);

      // L2: Clicking a read-only aria-disabled pill stops propagation and never bubbles to ancestors.
      const parentClickSpy = vi.fn();
      host.addEventListener('click', parentClickSpy);
      likePill!.click();
      expect(parentClickSpy).not.toHaveBeenCalled();

      likePill!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-legacy"]');
      expect(card).not.toBeNull();
      expect(card!.querySelectorAll('[data-testid="inbox-reaction-hc-row"]')).toHaveLength(8);
      expect(card!.querySelector('[data-testid="inbox-reaction-hc-overflow"]')?.textContent).toBe('+4 more');

      // Switching to the legacy count-only 🎉 reaction shows graceful fallback copy instead of empty card.
      const celebrateTab = card!.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-hc-tab-celebrate"]');
      celebrateTab!.click();
      const updated = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-legacy"]')!;
      expect(updated.querySelector('[data-testid="inbox-reaction-hc-fallback"]')?.textContent).toBe('4 people reacted');

      // M5 + L1: Unrelated re-render keeps the exact same card DOM element AND pointerdown on the
      // newly re-rendered trigger pill does not mistakenly close the card as an outside click.
      ctrl.Render();
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-legacy"]')).toBe(updated);
      const refreshedPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-hc-legacy-like"]')!;
      refreshedPill.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-legacy"]')).toBe(updated);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('M1-a: never labels the mailbox owner as "You" when a delegate or Org Shared viewer hovers the owner reaction', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeReactionThread({
      ID: 'thr-hc-delegate',
      Reactions: [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 1,
          ReactedByMe: false,
          Users: [
            // Server already projected IsSelf away for delegate Marco; mailbox owner Claire reacted.
            { ID: 'user-claire', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
          ],
        },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserID: 'user-marco',
      CurrentUserAddress: 'marco@cheese-federation.org',
      // AccountAddress is the mailbox owner's address (Claire), NOT Marco's!
      AccountAddress: 'claire@cheese-federation.org',
      ReactionHoverDelayMs: 0,
      ReactionCloseDelayMs: 0,
    });
    ctrl.Mount(host);

    try {
      const pill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-hc-delegate-like"]')!;
      pill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

      const card = host.querySelector<HTMLElement>('[data-testid="inbox-reaction-hovercard-msg-thr-hc-delegate"]');
      expect(card).not.toBeNull();
      const rows = Array.from(card!.querySelectorAll<HTMLElement>('[data-testid="inbox-reaction-hc-row"]'));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.dataset['self']).toBeUndefined();
      expect(rows[0]!.querySelector('.mj-inbox-reaction-hc-name')?.textContent).toBe('Claire Dubois');
      expect(rows[0]!.textContent).not.toContain('You');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('reconciles live when a hovered reaction is toggled and closes cleanly when the last reaction is removed', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const onToggle = vi.fn(
      async (req: InboxToggleReactionRequest): Promise<InboxToggleReactionResult> => ({
        Success: true,
        MessageID: req.MessageID,
        Reactions: [],
      }),
    );

    const thread = makeReactionThread({
      ID: 'thr-hc-live',
      Reactions: [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 1,
          ReactedByMe: true,
          Users: [{ Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', IsSelf: true }],
        },
      ],
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserAddress: 'claire@cheese-federation.org',
      ReactionHoverDelayMs: 0,
      ReactionCloseDelayMs: 0,
      OnToggleMessageReaction: onToggle,
    });
    ctrl.Mount(host);

    try {
      const pill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-thr-hc-live-like"]')!;
      pill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-live"]')).not.toBeNull();

      // Clicking the pill removes the only reaction; hover card closes immediately without leaving a ghost popover.
      pill.click();
      expect(host.querySelector('[data-testid="inbox-reaction-hovercard-msg-thr-hc-live"]')).toBeNull();
      await vi.waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('computes viewport-safe clamped coordinates and flips below anchor when near the top edge', () => {
    // Near top-right corner -> flips to bottom and clamps inside right viewport margin.
    const topRight = ComputeReactionHovercardPosition(
      { left: 940, top: 20, right: 990, bottom: 44, width: 50, height: 24 },
      { width: 260, height: 150 },
      { width: 1000, height: 700 },
    );
    expect(topRight.Placement).toBe('bottom');
    expect(topRight.Left).toBe(732); // 1000 - 260 - 8
    expect(topRight.Top).toBe(52); // 44 + 8

    // Near bottom-left corner -> stays above anchor and clamps inside left viewport margin.
    const bottomLeft = ComputeReactionHovercardPosition(
      { left: 10, top: 640, right: 60, bottom: 664, width: 50, height: 24 },
      { width: 260, height: 150 },
      { width: 1000, height: 700 },
    );
    expect(bottomLeft.Placement).toBe('top');
    expect(bottomLeft.Left).toBe(8);
    expect(bottomLeft.Top).toBe(482); // 640 - 150 - 8
  });
});
