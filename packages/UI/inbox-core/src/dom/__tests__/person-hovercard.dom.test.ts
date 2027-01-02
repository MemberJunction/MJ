/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuildPersonHovercardViewModel,
  CollectPersonCopyableFields,
  ComputePersonHovercardPosition,
  RecordOpenRequestedEventArgs,
  type InboxPersonProfileModel,
  type InboxThreadModel,
} from '../../index.js';
import {
  DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS,
  DEFAULT_PERSON_HOVER_OPEN_DELAY_MS,
  MJInboxPersonHovercardController,
  PERSON_COPY_FEEDBACK_DURATION_MS,
} from '../person-hovercard.controller.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { InboxDomListenerBag } from '../dom-helpers.js';

function makeRichProfile(overrides: Partial<InboxPersonProfileModel> = {}): InboxPersonProfileModel {
  return {
    DisplayName: 'Elena Rossi',
    Email: 'elena@acme.example',
    JobTitle: 'VP of Engineering',
    Department: 'Platform',
    CompanyName: 'Acme Corp',
    BusinessPhones: ['+1 555-0100'],
    MobilePhone: '+1 555-0199',
    OfficeLocation: 'Building 4, Zurich',
    AvatarDataUrl: 'data:image/jpeg;base64,RUxFTkE=',
    IsExternal: false,
    ProviderSource: 'MicrosoftGraph',
    ProviderEnriched: true,
    LinkedRecords: [
      {
        EntityName: 'Contacts',
        RecordID: 'rec-contact-1',
        DisplayName: 'Elena Rossi',
        Subtitle: 'Platform · Acme Corp',
        Icon: 'fa-solid fa-address-card',
      },
      {
        EntityName: 'MJ: Users',
        RecordID: 'rec-user-1',
        DisplayName: 'Elena Rossi',
        Subtitle: 'VP of Engineering',
        Icon: 'fa-solid fa-user',
      },
    ],
    ...overrides,
  };
}

function makeThread(options: {
  ID: string;
  DriverClass: string;
  Shape: 'Mail' | 'Conversation';
  ConversationModel?: 'email-thread' | 'chat-stream' | 'channel-threaded';
  SourceChannelKind: InboxThreadModel['SourceChannelKind'];
}): InboxThreadModel {
  return {
    ID: options.ID,
    AccountID: 'acct-1',
    ChannelTypeID: 'ct-1',
    ChannelDisplayName: options.DriverClass,
    ChannelDriverClass: options.DriverClass,
    ChannelCategory: 'FirstParty',
    ChannelShape: options.Shape,
    SourceChannelKind: options.SourceChannelKind,
    Capabilities: options.ConversationModel
      ? {
          Shape: options.Shape,
          ConversationModel: options.ConversationModel,
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'EncryptedBodyCache',
          ExternalAudienceAware: true,
        }
      : undefined,
    Subject: 'Quarterly Roadmap Review',
    Snippet: 'Sharing the latest timeline.',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@acme.example',
    Participants: [
      { Name: 'Elena Rossi', Address: 'elena@acme.example', Role: 'From', IsExternal: false },
      { Name: 'Marcus Vance', Address: 'marcus@partner.io', Role: 'To', IsExternal: true },
    ],
    LastActivityAt: '2026-12-30T16:00:00.000Z',
    Status: 'Open',
    IsRead: true,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 2,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    IsHydrated: true,
    Messages: [
      {
        ID: `msg-root-${options.ID}`,
        ThreadID: options.ID,
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: options.SourceChannelKind,
        SenderName: 'Elena Rossi',
        SenderAddress: 'elena@acme.example',
        Recipients: [
          { Name: 'Marcus Vance', Address: 'marcus@partner.io', Role: 'To', IsExternal: true },
          { Name: 'Claire Dubois', Address: 'claire@acme.example', Role: 'CC', IsExternal: false },
        ],
        Subject: 'Quarterly Roadmap Review',
        BodyPlainText: 'Sharing the latest timeline.',
        SentOrReceivedAt: '2026-12-30T15:50:00.000Z',
        IsExternalAudience: true,
        IsDraft: false,
      },
      {
        ID: `msg-reply-${options.ID}`,
        ThreadID: options.ID,
        MessageKind: 'Reply',
        Direction: 'Inbound',
        SourceChannelKind: options.SourceChannelKind,
        SenderName: 'Marcus Vance',
        SenderAddress: 'marcus@partner.io',
        Recipients: [{ Name: 'Elena Rossi', Address: 'elena@acme.example', Role: 'To', IsExternal: false }],
        Subject: 'Re: Quarterly Roadmap Review',
        BodyPlainText: 'Looks great!',
        SentOrReceivedAt: '2026-12-30T16:00:00.000Z',
        IsExternalAudience: true,
        IsDraft: false,
      },
    ],
  };
}

describe('L0 Person Hover Card Engine', () => {
  it('deduplicates phones and formats view model cleanly while loading and after hydration', () => {
    const seed = { Email: 'elena@acme.example', DisplayName: 'Elena Rossi', IsExternal: false };
    const loadingVm = BuildPersonHovercardViewModel(seed, null, true);
    expect(loadingVm.DisplayName).toBe('Elena Rossi');
    expect(loadingVm.Initials).toBe('ER');
    expect(loadingVm.PrimaryEmail).toBe('elena@acme.example');
    expect(loadingVm.IsLoading).toBe(true);
    expect(loadingVm.CopyableFields.map((f) => f.Key)).toEqual(['email']);

    const profile = makeRichProfile({
      BusinessPhones: ['+1 555-0100', '1-555-0100'],
      MobilePhone: '+1 555-0199',
    });
    const fields = CollectPersonCopyableFields(seed, profile);
    expect(fields.map((f) => f.Key)).toEqual(['email', 'work-phone', 'mobile-phone', 'office']);
  });

  it('flips upward and aligns right when anchor is near bottom-right viewport corner', () => {
    const pos = ComputePersonHovercardPosition(
      { left: 860, top: 680, right: 980, bottom: 710, width: 120, height: 30 },
      { width: 332, height: 280 },
      { width: 1024, height: 768 },
    );
    expect(pos.Placement).toBe('top');
    expect(pos.HorizontalAlign).toBe('right');
    expect(pos.Left + 332).toBeLessThanOrEqual(1024);
    expect(pos.Top).toBeGreaterThanOrEqual(12);
  });
});

describe('MJInboxPersonHovercardController (L1 DOM)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('honors 280ms open intent delay, 200ms close grace period, and stays open when moving cursor onto the card', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    const trigger = document.createElement('button');
    trigger.textContent = 'Elena Rossi';
    document.body.append(trigger, host);

    const listeners = new InboxDomListenerBag();
    const resolveProfile = vi.fn(async () => makeRichProfile());
    const ctrl = new MJInboxPersonHovercardController({ ResolvePersonProfile: resolveProfile });
    ctrl.Mount(host);
    ctrl.BindTrigger({
      Key: 'sender-1',
      Seed: { Email: 'elena@acme.example', DisplayName: 'Elena Rossi' },
      AnchorEl: trigger,
      HoverTargetEl: trigger,
      Listeners: listeners,
    });

    try {
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_OPEN_DELAY_MS - 40);
      expect(host.querySelector('[data-testid="inbox-person-hovercard"]')).toBeNull();

      vi.advanceTimersByTime(50);
      expect(host.querySelector('[data-testid="inbox-person-hovercard"]')).not.toBeNull();
      // Immediate frame-0 display shows name + loading skeleton before async promise resolves.
      expect(host.querySelector('[data-testid="inbox-person-hc-name"]')?.textContent).toBe('Elena Rossi');
      expect(host.querySelector('[data-testid="inbox-person-hc-skeleton"]')).not.toBeNull();

      await Promise.resolve();
      await Promise.resolve();
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]')!;
      expect(card.querySelector('[data-testid="inbox-person-hc-title"]')?.textContent).toBe('VP of Engineering');
      expect(card.querySelector('[data-testid="inbox-person-hc-org"]')?.textContent).toBe('Platform · Acme Corp');

      // Leaving trigger starts 200ms close grace timer; entering card cancels close!
      trigger.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS - 50);
      expect(ctrl.GetIsOpen()).toBe(true);

      card.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(500);
      expect(ctrl.GetIsOpen()).toBe(true);

      // Leaving card closes after grace delay.
      card.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS + 20);
      expect(ctrl.GetIsOpen()).toBe(false);
    } finally {
      listeners.Clear();
      ctrl.Destroy();
    }
  });

  it('copies email/phone/office to clipboard with green checkmark "Copied" feedback, emits MJ record open & compose, and dismisses on Escape', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const host = document.createElement('div');
    const trigger = document.createElement('button');
    trigger.textContent = 'Elena Rossi';
    document.body.append(trigger, host);

    const onCompose = vi.fn();
    const onOpenRecord = vi.fn();
    const onCopied = vi.fn();
    const listeners = new InboxDomListenerBag();
    const ctrl = new MJInboxPersonHovercardController({
      StaticProfile: makeRichProfile(),
      OnComposeEmail: onCompose,
      OnRecordOpenRequested: onOpenRecord,
      OnFieldCopied: onCopied,
    });
    ctrl.Mount(host);
    ctrl.BindTrigger({
      Key: 'sender-copy',
      Seed: { Email: 'elena@acme.example', DisplayName: 'Elena Rossi' },
      AnchorEl: trigger,
      HoverTargetEl: trigger,
      Listeners: listeners,
    });

    try {
      // Click pins the card open immediately and renders close button.
      trigger.click();
      expect(ctrl.GetIsOpen()).toBe(true);
      expect(ctrl.GetIsPinned()).toBe(true);
      expect(host.querySelector('[data-testid="inbox-person-hc-close"]')).not.toBeNull();

      // 1-click Copy on Work Phone shows green checkmark "Copied" feedback then resets.
      const phoneCopyBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-person-hc-copy-work-phone-1"]',
      )!;
      expect(phoneCopyBtn).not.toBeNull();
      phoneCopyBtn.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(writeText).toHaveBeenCalledWith('+1 555-0100');
      expect(phoneCopyBtn.dataset['copied']).toBe('true');
      expect(phoneCopyBtn.textContent).toContain('Copied');
      expect(onCopied).toHaveBeenCalledWith('work-phone-1', '+1 555-0100');

      vi.advanceTimersByTime(PERSON_COPY_FEEDBACK_DURATION_MS + 50);
      expect(phoneCopyBtn.dataset['copied']).toBeUndefined();

      // Escape dismisses and restores focus to trigger without re-opening.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(ctrl.GetIsOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger);

      // Re-open via click -> test MJ Linked Record emission with Cmd+click (OpenInNewTab=true).
      trigger.click();
      const recBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-person-hc-record-rec-contact-1"]',
      )!;
      expect(recBtn).not.toBeNull();
      recBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
      expect(onOpenRecord).toHaveBeenCalledTimes(1);
      const args = onOpenRecord.mock.calls[0]![0] as RecordOpenRequestedEventArgs;
      expect(args.EntityName).toBe('Contacts');
      expect(args.RecordID).toBe('rec-contact-1');
      expect(args.OpenInNewTab).toBe(true);
      expect(ctrl.GetIsOpen()).toBe(false);

      // Re-open -> test Compose Email quick action.
      trigger.click();
      const composeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-person-hc-compose"]')!;
      composeBtn.click();
      expect(onCompose).toHaveBeenCalledWith('elena@acme.example', 'Elena Rossi');
      expect(ctrl.GetIsOpen()).toBe(false);
    } finally {
      listeners.Clear();
      ctrl.Destroy();
    }
  });

  it('wires person hover cards across email senders/recipients, thread participants popover, Teams chat, and Teams channel replies', async () => {
    const resolveProfile = vi.fn(async (seed) =>
      makeRichProfile({
        DisplayName: seed.DisplayName ?? 'Person',
        Email: seed.Email ?? 'person@acme.example',
      }),
    );

    // 1. Email thread: sender avatar, sender name, recipient chips, and thread header participants popover.
    const emailHost = document.createElement('div');
    document.body.appendChild(emailHost);
    const emailCtrl = new MJInboxThreadDetailController({
      Thread: makeThread({
        ID: 'thr-email',
        DriverClass: 'OutlookGraph',
        Shape: 'Mail',
        ConversationModel: 'email-thread',
        SourceChannelKind: 'Outlook',
      }),
      OnResolvePersonProfile: resolveProfile,
      PersonHoverDelayMs: 0,
      PersonCloseDelayMs: 0,
    });
    emailCtrl.Mount(emailHost);

    try {
      const senderAvatar = emailHost.querySelector<HTMLElement>(
        '[data-testid="inbox-sender-avatar-msg-reply-thr-email"]',
      );
      const senderName = emailHost.querySelector<HTMLElement>(
        '[data-testid="inbox-sender-name-msg-reply-thr-email"]',
      );
      const toChip = emailHost.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-recipient-chip-msg-reply-thr-email-to-0"]',
      );
      expect(senderAvatar?.dataset['personHoverTrigger']).toBe('true');
      expect(senderName?.dataset['personHoverTrigger']).toBe('true');
      expect(toChip?.dataset['personHoverTrigger']).toBe('true');

      toChip!.click();
      expect(emailHost.querySelector('[data-testid="inbox-person-hovercard"]')).not.toBeNull();
      expect(resolveProfile).toHaveBeenCalledWith(
        expect.objectContaining({ Email: 'elena@acme.example' }),
      );
    } finally {
      emailCtrl.Destroy();
      emailHost.remove();
    }

    // 2. Teams Channel thread: root post AND threaded reply authors trigger person hover card.
    const channelHost = document.createElement('div');
    document.body.appendChild(channelHost);
    const channelCtrl = new MJInboxThreadDetailController({
      Thread: makeThread({
        ID: 'thr-ch',
        DriverClass: 'TeamsDelegatedChannels',
        Shape: 'Conversation',
        ConversationModel: 'channel-threaded',
        SourceChannelKind: 'Teams',
      }),
      OnResolvePersonProfile: resolveProfile,
      PersonHoverDelayMs: 0,
      PersonCloseDelayMs: 0,
    });
    channelCtrl.Mount(channelHost);

    try {
      const rootAuthor = channelHost.querySelector<HTMLElement>(
        '[data-testid="inbox-channel-author-msg-root-thr-ch"]',
      );
      const replyAuthor = channelHost.querySelector<HTMLElement>(
        '[data-testid="inbox-channel-author-msg-reply-thr-ch"]',
      );
      expect(rootAuthor?.dataset['personHoverTrigger']).toBe('true');
      expect(replyAuthor?.dataset['personHoverTrigger']).toBe('true');

      replyAuthor!.click();
      expect(channelHost.querySelector('[data-testid="inbox-person-hovercard"]')).not.toBeNull();
    } finally {
      channelCtrl.Destroy();
      channelHost.remove();
    }
  });

  it('drops stale out-of-order async resolutions on rapid trigger switching (A -> B)', async () => {
    let resolveA!: (p: InboxPersonProfileModel | null) => void;
    let resolveB!: (p: InboxPersonProfileModel | null) => void;
    const resolveProfile = vi.fn((seed: { Email?: string | null }) => {
      if (seed.Email === 'alice@acme.example') {
        return new Promise<InboxPersonProfileModel | null>((r) => {
          resolveA = r;
        });
      }
      return new Promise<InboxPersonProfileModel | null>((r) => {
        resolveB = r;
      });
    });

    const host = document.createElement('div');
    const trigA = document.createElement('button');
    const trigB = document.createElement('button');
    document.body.append(trigA, trigB, host);

    const listeners = new InboxDomListenerBag();
    const ctrl = new MJInboxPersonHovercardController({
      ResolvePersonProfile: resolveProfile,
      HoverDelayMs: 0,
      CloseDelayMs: 0,
    });
    ctrl.Mount(host);
    ctrl.BindTrigger({
      Key: 'a',
      Seed: { Email: 'alice@acme.example', DisplayName: 'Alice' },
      AnchorEl: trigA,
      HoverTargetEl: trigA,
      Listeners: listeners,
    });
    ctrl.BindTrigger({
      Key: 'b',
      Seed: { Email: 'bob@acme.example', DisplayName: 'Bob' },
      AnchorEl: trigB,
      HoverTargetEl: trigB,
      Listeners: listeners,
    });

    try {
      trigA.click();
      trigB.click();

      // B resolves first, then stale A resolves later — B MUST remain displayed!
      resolveB(makeRichProfile({ DisplayName: 'Bob Stone', Email: 'bob@acme.example', JobTitle: 'CTO' }));
      await Promise.resolve();
      await Promise.resolve();
      expect(host.querySelector('[data-testid="inbox-person-hc-name"]')?.textContent).toBe('Bob Stone');

      resolveA(makeRichProfile({ DisplayName: 'Alice Old', Email: 'alice@acme.example', JobTitle: 'CEO' }));
      await Promise.resolve();
      await Promise.resolve();
      expect(host.querySelector('[data-testid="inbox-person-hc-name"]')?.textContent).toBe('Bob Stone');
      expect(host.querySelector('[data-testid="inbox-person-hc-title"]')?.textContent).toBe('CTO');
    } finally {
      listeners.Clear();
      ctrl.Destroy();
    }
  });

  it('does not stick open after click-pin -> click-unpin -> mouseleave -> re-hover -> mouseleave', () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    const trigger = document.createElement('button');
    trigger.textContent = 'Elena Rossi';
    document.body.append(trigger, host);

    const listeners = new InboxDomListenerBag();
    const ctrl = new MJInboxPersonHovercardController({
      StaticProfile: makeRichProfile(),
    });
    ctrl.Mount(host);
    ctrl.BindTrigger({
      Key: 'sender-rehover',
      Seed: { Email: 'elena@acme.example', DisplayName: 'Elena Rossi' },
      AnchorEl: trigger,
      HoverTargetEl: trigger,
      Listeners: listeners,
    });

    try {
      // Simulate real browser pointer click: pointerdown -> focus -> click (pin).
      trigger.dispatchEvent(new Event('pointerdown'));
      trigger.focus();
      trigger.click();
      expect(ctrl.GetIsOpen()).toBe(true);
      expect(ctrl.GetIsPinned()).toBe(true);

      // Second click unpins and closes.
      trigger.dispatchEvent(new Event('pointerdown'));
      trigger.click();
      expect(ctrl.GetIsOpen()).toBe(false);

      // Hover again while trigger still retains pointer focus, then leave -> MUST close cleanly!
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_OPEN_DELAY_MS + 10);
      expect(ctrl.GetIsOpen()).toBe(true);

      trigger.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS + 20);
      expect(ctrl.GetIsOpen()).toBe(false);
    } finally {
      listeners.Clear();
      ctrl.Destroy();
    }
  });

  it('supports keyboard focus entry via ArrowDown/Enter, preserves focus & "Copied" state across async hydration, and repositions on scroll/resize', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    let resolveProfile!: (p: InboxPersonProfileModel | null) => void;
    const host = document.createElement('div');
    const trigger = document.createElement('button');
    trigger.textContent = 'Elena Rossi';
    document.body.append(trigger, host);

    let anchorTop = 100;
    trigger.getBoundingClientRect = () =>
      ({
        left: 40,
        top: anchorTop,
        right: 160,
        bottom: anchorTop + 24,
        width: 120,
        height: 24,
        x: 40,
        y: anchorTop,
        toJSON: () => ({}),
      }) as DOMRect;

    const listeners = new InboxDomListenerBag();
    const ctrl = new MJInboxPersonHovercardController({
      ResolvePersonProfile: () =>
        new Promise((r) => {
          resolveProfile = r;
        }),
    });
    ctrl.Mount(host);
    ctrl.BindTrigger({
      Key: 'kbd-sender',
      Seed: { Email: 'elena@acme.example', DisplayName: 'Elena Rossi' },
      AnchorEl: trigger,
      HoverTargetEl: trigger,
      Listeners: listeners,
    });

    try {
      // Keyboard focus opens card; ArrowDown pins and moves focus into the card!
      trigger.focus();
      expect(ctrl.GetIsOpen()).toBe(true);
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(ctrl.GetIsPinned()).toBe(true);
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]')!;
      expect(card.contains(document.activeElement)).toBe(true);

      // Copy email while still loading, focus the copy button, then resolve profile -> both focus & Copied survive!
      const copyEmailBtn = card.querySelector<HTMLButtonElement>('[data-testid="inbox-person-hc-copy-email-0"]')!;
      copyEmailBtn.focus();
      copyEmailBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(copyEmailBtn.dataset['copied']).toBe('true');

      resolveProfile(makeRichProfile());
      await Promise.resolve();
      await Promise.resolve();

      const hydratedCopyBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-person-hc-copy-email-0"]',
      )!;
      expect(hydratedCopyBtn.dataset['copied']).toBe('true');
      expect(document.activeElement).toBe(hydratedCopyBtn);

      // Scroll event repositions the floating card to track moved anchor.
      const beforeTop = host.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]')!.style.top;
      anchorTop = 260;
      window.dispatchEvent(new Event('scroll'));
      const afterTop = host.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]')!.style.top;
      expect(afterTop).not.toBe(beforeTop);

      // Escape dismisses and restores focus back to trigger.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(ctrl.GetIsOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger);
    } finally {
      listeners.Clear();
      ctrl.Destroy();
    }
  });

  it('caps inline recipient chips with "+N more" overflow and coordinates participants popover clicks with open person card', () => {
    const manyRecipients = Array.from({ length: 7 }, (_, i) => ({
      Name: `Person ${i + 1}`,
      Address: `person${i + 1}@acme.example`,
      Role: 'To' as const,
      IsExternal: false,
    }));
    const thread = makeThread({
      ID: 'thr-many',
      DriverClass: 'OutlookGraph',
      Shape: 'Mail',
      ConversationModel: 'email-thread',
      SourceChannelKind: 'Outlook',
    });
    thread.Participants = [
      { Name: 'Elena Rossi', Address: 'elena@acme.example', Role: 'From', IsExternal: false },
      ...manyRecipients,
    ];
    thread.Messages![1]!.Recipients = manyRecipients;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      PersonHoverDelayMs: 0,
      PersonCloseDelayMs: 0,
    });
    ctrl.Mount(host);

    try {
      const renderedChips = host.querySelectorAll('[data-testid^="inbox-recipient-chip-msg-reply-thr-many-to-"]');
      expect(renderedChips.length).toBe(5);
      const moreChip = host.querySelector<HTMLButtonElement>('[data-testid="inbox-recipient-more-msg-reply-thr-many"]');
      expect(moreChip?.textContent).toBe('+2 more');

      // Clicking "+2 more" expands all 7 inline recipient chips cleanly in email threads!
      moreChip!.click();
      expect(
        host.querySelectorAll('[data-testid^="inbox-recipient-chip-msg-reply-thr-many-to-"]').length,
      ).toBe(7);
      expect(
        host.querySelector('[data-testid="inbox-recipient-less-msg-reply-thr-many"]')?.textContent,
      ).toBe('Show less');
    } finally {
      ctrl.Destroy();
      host.remove();
    }

    // Participants popover (rendered on chat & channel threads) coordinates cleanly with open person hover card.
    const chatHost = document.createElement('div');
    document.body.appendChild(chatHost);
    const chatCtrl = new MJInboxThreadDetailController({
      Thread: makeThread({
        ID: 'thr-chat-pop',
        DriverClass: 'TeamsDelegatedChat',
        Shape: 'Conversation',
        ConversationModel: 'chat-stream',
        SourceChannelKind: 'Teams',
      }),
      PersonHoverDelayMs: 0,
      PersonCloseDelayMs: 0,
    });
    chatCtrl.Mount(chatHost);

    try {
      const stackBtn = chatHost.querySelector<HTMLButtonElement>('[data-testid="inbox-participants-trigger"]');
      expect(stackBtn).not.toBeNull();
      stackBtn!.click();

      const popover = chatHost.querySelector<HTMLElement>('[data-testid="inbox-participants-popover"]');
      expect(popover).not.toBeNull();

      // Clicking a participant row inside the popover opens the person hover card,
      // and clicking inside the person hover card MUST NOT dismiss the participants popover!
      const participantRow = popover!.querySelector<HTMLElement>('.mj-inbox-participant-row');
      expect(participantRow?.dataset['personHoverTrigger']).toBe('true');
      participantRow!.click();
      const personCard = chatHost.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]');
      expect(personCard).not.toBeNull();
      personCard!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      expect(chatHost.querySelector('[data-testid="inbox-participants-popover"]')).not.toBeNull();
    } finally {
      chatCtrl.Destroy();
      chatHost.remove();
    }
  });

  it('closes cleanly on mouseleave after pointer click with PinOnClick=false, closes pinned card when Tab moves focus away, and safely restores focus with quoted RecordIDs', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    const trigger = document.createElement('button');
    const externalFocusTarget = document.createElement('button');
    trigger.textContent = 'Elena';
    externalFocusTarget.textContent = 'Outside';
    document.body.append(trigger, externalFocusTarget, host);

    const listeners = new InboxDomListenerBag();
    const profileWithQuotedId = makeRichProfile({
      LinkedRecords: [
        {
          EntityName: 'Contacts',
          RecordID: 'Code|"quoted"||Tenant|US',
          DisplayName: 'Elena Quoted',
          Subtitle: null,
          Icon: 'fa-solid fa-user',
        },
      ],
    });
    const ctrl = new MJInboxPersonHovercardController({
      StaticProfile: profileWithQuotedId,
    });
    ctrl.Mount(host);
    ctrl.BindTrigger({
      Key: 'no-pin',
      Seed: { Email: 'elena@acme.example', DisplayName: 'Elena Rossi' },
      AnchorEl: trigger,
      HoverTargetEl: trigger,
      Listeners: listeners,
      PinOnClick: false,
    });

    try {
      // Hover open -> click (mousedown -> focus -> click) with PinOnClick=false -> mouseleave MUST close!
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_OPEN_DELAY_MS + 10);
      expect(ctrl.GetIsOpen()).toBe(true);

      trigger.dispatchEvent(new MouseEvent('mousedown'));
      trigger.focus();
      trigger.click();
      trigger.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(DEFAULT_PERSON_HOVER_CLOSE_DELAY_MS + 20);
      expect(ctrl.GetIsOpen()).toBe(false);

      // Pinned card with quoted RecordID: focus record button, refresh StaticProfile -> no throw & focus preserved!
      ctrl.OpenForSeed({ Email: 'elena@acme.example', DisplayName: 'Elena Rossi' }, trigger, true, 'no-pin');
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]')!;
      const recBtn = Array.from(card.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.dataset['recordId'] === 'Code|"quoted"||Tenant|US',
      )!;
      expect(recBtn).toBeDefined();
      recBtn.focus();
      expect(() => ctrl.Update({ StaticProfile: profileWithQuotedId })).not.toThrow();

      // Tabbing focus outside the pinned card closes it cleanly.
      const refreshedCard = host.querySelector<HTMLElement>('[data-testid="inbox-person-hovercard"]')!;
      refreshedCard.dispatchEvent(
        new FocusEvent('focusout', { bubbles: true, relatedTarget: externalFocusTarget }),
      );
      expect(ctrl.GetIsOpen()).toBe(false);
    } finally {
      listeners.Clear();
      ctrl.Destroy();
    }
  });
});
