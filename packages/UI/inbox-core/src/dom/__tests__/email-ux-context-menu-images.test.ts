// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MJInboxWorkspaceController } from '../workspace.controller.js';
import type {
  InboxAccountModel,
  InboxChannelTypeModel,
  InboxEffectiveGovernanceState,
  InboxMessageModel,
  InboxThreadModel,
  InboxWorkspaceData,
} from '../../types/inbox-models.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const DEFAULT_GOV: InboxEffectiveGovernanceState = {
  EffectivePolicy: {
    AllowExternalAutoSend: false,
    AllowInternalAutoSend: false,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: false,
    RequireExternalSendConfirm: false,
    MaxAutoSendsPerHour: 10,
    UndoWindowSeconds: 0,
    ReadDwellMs: 600,
    BusyChatCollapseThreshold: 8,
    BodyRetentionDays: 30,
    EnableAITriage: true,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    DefaultEntityLinkPromptID: null,
    InternalDomains: ['cheese-federation.org'],
  },
  LockedByTier: {},
  AppliedPolicyIDs: [],
  UserPolicyID: null,
};

const OUTLOOK_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-outlook',
  Name: 'OutlookGraph',
  DisplayName: 'Outlook',
  DriverClass: 'OutlookGraph',
  Category: 'FirstParty',
  Icon: 'fa-solid fa-envelope',
  IsActive: true,
  Capabilities: {
    Shape: 'Mail',
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'Bidirectional',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
  },
};

const TEAMS_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-teams',
  Name: 'TeamsDelegatedChat',
  DisplayName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  Category: 'FirstParty',
  Icon: 'fa-solid fa-comments',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'Bidirectional',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: true,
  },
};

const OUTLOOK_ACCOUNT: InboxAccountModel = {
  ID: 'acct-icf-mail',
  ChannelTypeID: 'ch-outlook',
  ChannelTypeName: 'Outlook',
  DriverClass: 'OutlookGraph',
  DisplayLabel: 'Claire Dubois',
  AddressOrHandle: 'claire@cheese-federation.org',
  Scope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
};

const TEAMS_ACCOUNT: InboxAccountModel = {
  ID: 'acct-icf-teams',
  ChannelTypeID: 'ch-teams',
  ChannelTypeName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  DisplayLabel: 'Claire Teams',
  AddressOrHandle: 'claire@cheese-federation.org',
  Scope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
};

function makeEmailThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  const id = overrides.ID ?? 'thread-email-1';
  const defaultMsg: InboxMessageModel = {
    ID: `${id}-msg-1`,
    ThreadID: id,
    MessageKind: 'Original',
    Direction: 'Inbound',
    SourceChannelKind: 'Email',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@partner-dairy.test',
    Recipients: [
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
      { Name: 'Marcus Vance', Address: 'marcus@cheese-federation.org', Role: 'To', IsExternal: false },
      { Name: 'Sofia Patel', Address: 'sofia@partner-dairy.test', Role: 'CC', IsExternal: true },
    ],
    Subject: 'Autumn Cave Aging Allocation',
    BodyPlainText: 'Please review the attached cave aging allocation before Friday.',
    BodyHTML: `
      <div>
        <p>Please review the attached cave aging allocation before Friday.</p>
        <p style="color:#004B87">Elena Rossi · Alpine Partner Dairy</p>
        <img src="cid:logo@partner-dairy.test" alt="Partner Logo">
        <img src="https://track.partner-dairy.test/open.png" alt="Banner">
      </div>
      <hr>
      <div id="divRplyFwdMsg">
        <p><b>From:</b> Claire Dubois<br><b>Sent:</b> Dec 20, 2026<br>Earlier allocation notes.</p>
      </div>
    `,
    SentOrReceivedAt: '2026-12-28T14:00:00.000Z',
    IsExternalAudience: true,
    Attachments: [
      {
        ID: 'att-inline-logo',
        FileName: 'logo.png',
        ContentType: 'image/png',
        SizeBytes: 120,
        IsInline: true,
        ContentID: 'logo@partner-dairy.test',
      },
      {
        ID: 'att-pdf-1',
        FileName: 'Q4-Allocation.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 42000,
        IsInline: false,
      },
    ],
  };

  return {
    ID: id,
    AccountID: OUTLOOK_ACCOUNT.ID,
    ChannelTypeID: OUTLOOK_CHANNEL.ID,
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: 'Autumn Cave Aging Allocation',
    Snippet: 'Please review the attached cave aging allocation before Friday.',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@partner-dairy.test',
    Participants: [
      { Name: 'Elena Rossi', Address: 'elena@partner-dairy.test', Role: 'From', IsExternal: true },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
      { Name: 'Marcus Vance', Address: 'marcus@cheese-federation.org', Role: 'To', IsExternal: false },
      { Name: 'Sofia Patel', Address: 'sofia@partner-dairy.test', Role: 'CC', IsExternal: true },
    ],
    LastActivityAt: '2026-12-28T14:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: ['Renewal'],
    EntityLinks: [],
    Messages: [defaultMsg],
    IsHydrated: true,
    ...overrides,
  };
}

function makeTeamsThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thread-teams-1',
    AccountID: TEAMS_ACCOUNT.ID,
    ChannelTypeID: TEAMS_CHANNEL.ID,
    ChannelDisplayName: 'Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'Tasting Panel Ops',
    Snippet: 'Samples arrived in Geneva.',
    SenderName: 'Marcus Vance',
    SenderAddress: 'marcus@cheese-federation.org',
    Participants: [
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
      { Name: 'Marcus Vance', Address: 'marcus@cheese-federation.org', IsExternal: false },
      { Name: 'Priya Nair', Address: 'priya@cheese-federation.org', IsExternal: false },
    ],
    LastActivityAt: '2026-12-28T13:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: 'teams-msg-1',
        ThreadID: 'thread-teams-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Marcus Vance',
        SenderAddress: 'marcus@cheese-federation.org',
        Recipients: [],
        Subject: 'Tasting Panel Ops',
        BodyPlainText: 'Samples arrived in Geneva.',
        SentOrReceivedAt: '2026-12-28T13:00:00.000Z',
        IsExternalAudience: false,
      },
    ],
    IsHydrated: true,
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    Threads: threads,
    TotalThreadCount: threads.length,
    ChannelTypes: [OUTLOOK_CHANNEL, TEAMS_CHANNEL],
    Accounts: [OUTLOOK_ACCOUNT, TEAMS_ACCOUNT],
    Rules: [],
    Governance: DEFAULT_GOV,
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    IsLoading: false,
    LoadError: null,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('Inbox Email UX, Smart Image Privacy, Context Menus, Auto-Mark-Read & Composer Modes', () => {
  let host: HTMLElement;
  let ctrl: MJInboxWorkspaceController | null = null;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    ctrl?.Destroy();
    ctrl = null;
    host.remove();
    document.documentElement.removeAttribute('data-theme');
    vi.useRealTimers();
  });

  it('de-duplicates Email thread header to 2 clean lines (no participant strip) while keeping participant bar on Teams chat', () => {
    const emailThread = makeEmailThread();
    const teamsThread = makeTeamsThread();
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([emailThread, teamsThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnSetThreadTags: async () => ({ Success: true, ThreadID: emailThread.ID, Tags: ['Renewal'] }),
        OnTriageThread: async () => ({ Success: true, ThreadID: emailThread.ID }),
      },
    });
    ctrl.Mount(host);

    // Email thread: NO redundant participant strip; crisp 2-line header
    expect(host.querySelector('[data-testid="inbox-participants-bar"]')).toBeNull();
    const line1 = host.querySelector('[data-testid="inbox-email-header-line1"]');
    const line2 = host.querySelector('[data-testid="inbox-email-header-line2"]');
    expect(line1).not.toBeNull();
    expect(line1?.textContent).toContain('Autumn Cave Aging Allocation');
    expect(line1?.textContent).toContain('External');
    expect(line1?.textContent).toContain('Renewal');
    expect(line1?.querySelector('[data-testid="inbox-action-ai-triage"]')).not.toBeNull();
    expect(line1?.querySelector('[data-testid="inbox-toggle-inspector"]')).not.toBeNull();
    expect(line2).not.toBeNull();
    expect(line2?.textContent).toContain('Outlook');
    expect(line2?.textContent).toContain('1 message');
    // Thread already has ['Renewal'], so subtle inline `+` sits next to the tag pill on line 1 (and line 2 has zero tag chrome)
    expect(line1?.querySelector('[data-testid="inbox-thread-add-tag-btn"]')).not.toBeNull();
    expect(line2?.querySelector('[data-testid="inbox-thread-add-tag-btn"]')).toBeNull();

    // Switch to Teams group chat -> participant strip IS preserved
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-teams-1"]')!.click();
    expect(host.querySelector('[data-testid="inbox-participants-bar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-email-header-line1"]')).toBeNull();
  });

  it('resolves inline cid: images without showing them as download chips, blocks external remote images with privacy bar, trusts sender via UserInfoEngine callback, and keeps forwarded emails blocked', async () => {
    const getAttachmentSpy = vi.fn().mockResolvedValue({
      Success: true,
      Name: 'logo.png',
      ContentType: 'image/png',
      Base64Content: TINY_PNG_BASE64,
    });
    const layoutChangeSpy = vi.fn();

    const extThread = makeEmailThread({ ID: 'thread-ext' });
    const internalThread = makeEmailThread({
      ID: 'thread-int',
      SenderName: 'Marcus Vance',
      SenderAddress: 'marcus@cheese-federation.org',
      IsExternalAudience: false,
      Messages: [
        {
          ID: 'msg-int-1',
          ThreadID: 'thread-int',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderName: 'Marcus Vance',
          SenderAddress: 'marcus@cheese-federation.org',
          Recipients: [],
          Subject: 'Internal Digest',
          BodyPlainText: 'Digest',
          BodyHTML: '<p>Internal update</p><img src="https://intranet.cheese-federation.org/chart.png">',
          SentOrReceivedAt: '2026-12-28T13:30:00.000Z',
          IsExternalAudience: false,
        },
      ],
    });
    const forwardedInternalThread = makeEmailThread({
      ID: 'thread-fwd-int',
      Subject: 'Fwd: External Promo',
      SenderName: 'Marcus Vance',
      SenderAddress: 'marcus@cheese-federation.org',
      Messages: [
        {
          ID: 'msg-fwd-1',
          ThreadID: 'thread-fwd-int',
          MessageKind: 'Forward',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderName: 'Marcus Vance',
          SenderAddress: 'marcus@cheese-federation.org',
          Recipients: [],
          Subject: 'Fwd: External Promo',
          BodyPlainText: 'FYI',
          BodyHTML: '<p>FYI</p><img src="https://tracker.external-promo.test/px.png">',
          SentOrReceivedAt: '2026-12-28T13:10:00.000Z',
          IsExternalAudience: true,
        },
      ],
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([extThread, internalThread, forwardedInternalThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnGetAttachmentContent: getAttachmentSpy,
        OnLayoutChange: layoutChangeSpy,
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();
    await flushMicrotasks();

    // 1. Inline cid: attachment fetched via OnGetAttachmentContent & injected as data:image/png; NOT in download chips!
    expect(getAttachmentSpy).toHaveBeenCalledWith('thread-ext-msg-1', 'att-inline-logo');
    const attChips = host.querySelectorAll('[data-testid="inbox-msg-attachments-thread-ext-msg-1"] button');
    expect(attChips.length).toBe(1);
    expect(attChips[0]?.textContent).toContain('Q4-Allocation.pdf');
    expect(attChips[0]?.textContent).not.toContain('logo.png');

    const iframe = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame')!;
    expect(iframe.srcdoc).toContain(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(iframe.srcdoc).toContain("img-src data: blob:;");
    expect(iframe.srcdoc).toContain('data-mj-blocked-src="https://track.partner-dairy.test/open.png"');

    // 2. Privacy bar shown with Load images + Always trust sender
    const privacyBar = host.querySelector('[data-testid="inbox-image-privacy-bar-thread-ext-msg-1"]');
    expect(privacyBar).not.toBeNull();
    expect(privacyBar?.textContent).toContain('External images hidden to protect privacy');
    expect(privacyBar?.textContent).toContain('Always trust elena@partner-dairy.test');

    // Click "Load images" -> permits https: in THAT iframe's CSP with no-referrer
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-load-images-thread-ext-msg-1"]')!.click();
    const loadedFrame = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame')!;
    expect(loadedFrame.srcdoc).toContain('img-src data: blob: https:');
    expect(loadedFrame.srcdoc).toContain('referrerpolicy="no-referrer"');
    expect(host.querySelector('[data-testid="inbox-image-privacy-bar-thread-ext-msg-1"]')).toBeNull();

    // 3. Internal colleague sender auto-loads external images without banner
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-int"]')!.click();
    expect(host.querySelector('[data-testid="inbox-image-privacy-bar-msg-int-1"]')).toBeNull();
    const intFrame = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame')!;
    expect(intFrame.srcdoc).toContain('img-src data: blob: https:');

    // 4. Forwarded email from internal colleague STILL blocks external images by default!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-fwd-int"]')!.click();
    const fwdBar = host.querySelector('[data-testid="inbox-image-privacy-bar-msg-fwd-1"]');
    expect(fwdBar).not.toBeNull();
    expect(fwdBar?.textContent).toContain('forwarded message');
    const fwdFrame = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame')!;
    expect(fwdFrame.srcdoc).toContain('img-src data: blob:;');

    // 5. Clicking "Always trust <sender>" persists to LayoutPrefs (UserInfoEngine)
    ctrl.Destroy();
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([extThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: { OnLayoutChange: layoutChangeSpy },
    });
    ctrl.Mount(host);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-trust-sender-thread-ext-msg-1"]')!.click();
    expect(layoutChangeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        TrustedImageSenders: ['elena@partner-dairy.test'],
      }),
    );
    expect(host.querySelector('[data-testid="inbox-image-privacy-bar-thread-ext-msg-1"]')).toBeNull();
  });

  it('lifts dark corporate colors (#004B87) in dark mode and collapses Outlook quoted history behind •••', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const thread = makeEmailThread();
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
    });
    ctrl.Mount(host);

    const frame = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame')!;
    expect(frame.dataset['themeSurface']).toBe('dark');
    expect(frame.srcdoc).not.toContain('#004B87');
    expect(frame.srcdoc).not.toContain('divRplyFwdMsg');

    // Quoted HTML tucked behind ••• disclosure button
    const quoteBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-msg-quote-toggle-thread-email-1-msg-1"]',
    )!;
    expect(quoteBtn).not.toBeNull();
    expect(quoteBtn.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-testid="inbox-msg-quoted-html-thread-email-1-msg-1"]')).toBeNull();

    quoteBtn.click();
    const quotedFrame = host.querySelector<HTMLIFrameElement>(
      '[data-testid="inbox-msg-quoted-html-thread-email-1-msg-1"]',
    )!;
    expect(quotedFrame).not.toBeNull();
    expect(quotedFrame.srcdoc).toContain('Earlier allocation notes.');
  });

  it('supports middle-rail right-click context menu (Mark Read, Snooze submenu, keyboard nav, Escape) and live Unread filter toggle', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const t1 = makeEmailThread({ ID: 'thread-1', IsRead: false, Subject: 'Unread First' });
    const t2 = makeEmailThread({
      ID: 'thread-2',
      IsRead: true,
      Subject: 'Already Read Second',
      LastActivityAt: '2026-12-28T12:00:00.000Z',
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([t1, t2]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'manual' },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    // Enable Unread filter -> only t1 visible
    const unreadBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!;
    unreadBtn.click();
    expect(host.querySelectorAll('.mj-inbox-thread-row').length).toBe(1);
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).not.toBeNull();

    // Right-click thread-1 -> open context menu
    const row1 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]')!;
    row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 160 }));

    const menu = host.querySelector('[data-testid="inbox-thread-context-menu"]');
    expect(menu).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-ctx-thread-toggle-read"]')?.textContent).toContain('Mark as Read');

    // Keyboard ArrowDown -> moves focus cleanly, Escape closes menu
    menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-ctx-thread-toggle-star');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('[data-testid="inbox-thread-context-menu"]')).toBeNull();

    // Reopen and use Snooze -> Tomorrow 9 AM submenu
    row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 160 }));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-thread-snooze"]')!.click();
    const tomorrowBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-snooze-tomorrow"]')!;
    expect(tomorrowBtn).not.toBeNull();
    tomorrowBtn.click();
    await flushMicrotasks();

    expect(actionSpy).toHaveBeenCalledWith(
      'thread-1',
      'Snooze',
      expect.objectContaining({ SnoozedUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) }),
    );

    // Disable Unread filter -> thread-2 visible -> right-click -> Mark as Unread updates Unread filter live!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!.click();
    const row2 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-2"]')!;
    row2.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 200 }));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-thread-toggle-read"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenLastCalledWith('thread-2', 'MarkUnread');

    // Re-enable Unread filter -> thread-2 now appears immediately!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).not.toBeNull();
  });

  it('supports message card right-click context menu (Quote Reply, View Raw, Mark Thread Unread)', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeEmailThread({ ID: 'thread-ctx-msg', IsRead: true });
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'manual' },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    const card = host.querySelector<HTMLElement>('[data-testid="inbox-msg-thread-ctx-msg-msg-1"]')!;
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 480, clientY: 260 }));
    expect(host.querySelector('[data-testid="inbox-message-context-menu"]')).not.toBeNull();

    // Quote Reply inserts rich HTML blockquote citation into composer
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-msg-quote-reply"]')!.click();
    const editor = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(editor.querySelector('blockquote')?.textContent ?? editor.textContent).toContain('Elena Rossi:');

    // View Raw opens raw inspector panel
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 480, clientY: 260 }));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-msg-view-raw"]')!.click();
    const rawPanel = host.querySelector('[data-testid="inbox-msg-raw-thread-ctx-msg-msg-1"]');
    expect(rawPanel).not.toBeNull();
    expect(rawPanel?.textContent).toContain('Record-ID: thread-ctx-msg-msg-1');

    // Mark Thread Unread triggers MarkUnread (re-query card after View Raw re-render)
    const freshCard = host.querySelector<HTMLElement>('[data-testid="inbox-msg-thread-ctx-msg-msg-1"]')!;
    freshCard.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 480, clientY: 260 }));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-msg-toggle-unread"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledWith('thread-ctx-msg', 'MarkUnread');
  });

  it('implements all 3 Outlook-style AutoMarkReadMode behaviors + sticky Mark Unread + Settings drawer controls', async () => {
    vi.useFakeTimers();
    const actionSpy = vi.fn().mockResolvedValue(true);
    const layoutChangeSpy = vi.fn();

    const t1 = makeEmailThread({ ID: 'thread-a', IsRead: false, Subject: 'First Unread' });
    const t2 = makeEmailThread({
      ID: 'thread-b',
      IsRead: false,
      Subject: 'Second Unread',
      LastActivityAt: '2026-12-28T13:00:00.000Z',
    });
    const t3 = makeEmailThread({
      ID: 'thread-c',
      IsRead: false,
      Subject: 'Third Unread',
      LastActivityAt: '2026-12-28T12:00:00.000Z',
    });

    // Mode 1: Default 'on-open' Outlook-style linger (600ms dwell; switching away early cancels timer!) + sticky Mark Unread
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([t1, t2, t3]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      AutoMarkReadDelayMs: 600,
      Callbacks: { OnThreadAction: actionSpy, OnLayoutChange: layoutChangeSpy },
    });
    ctrl.Mount(host);

    // Switching from thread-a -> thread-b BEFORE 600ms elapses cancels thread-a's linger timer (thread-a stays unread!)
    // and schedules thread-b for 600ms.
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-b"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalledWith('thread-a', 'MarkRead');
    expect(actionSpy).not.toHaveBeenCalledWith('thread-b', 'MarkRead');

    // Advance 600ms -> thread-b auto-marks read!
    await vi.advanceTimersByTimeAsync(600);
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledWith('thread-b', 'MarkRead');

    // Explicit "Mark Unread" on thread-b stays sticky while selected AND even after switching away to thread-c!
    actionSpy.mockClear();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-read"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledWith('thread-b', 'MarkUnread');
    await vi.advanceTimersByTimeAsync(1200);
    expect(actionSpy).not.toHaveBeenCalledWith('thread-b', 'MarkRead');

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-c"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalledWith('thread-b', 'MarkRead');

    // Open Settings drawer -> verify Outlook-style Auto-Mark-Read mode, Linger Delay presets & Trusted Image Senders
    ctrl.OpenSettings('display');
    expect(host.querySelector('[data-testid="inbox-pref-auto-mark-read-on-open"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-testid="inbox-pref-auto-mark-read-delay-row"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-pref-auto-mark-read-delay-2"]')?.getAttribute('aria-pressed')).toBe('true');
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-auto-mark-read-delay-5"]')!.click();
    expect(layoutChangeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ AutoMarkReadDelaySeconds: 5 }),
    );

    // Mode 2: 'on-selection-change' hides the linger delay row
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-auto-mark-read-on-selection-change"]')!.click();
    expect(layoutChangeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ AutoMarkReadMode: 'on-selection-change' }),
    );
    expect(host.querySelector('[data-testid="inbox-pref-auto-mark-read-delay-row"]')).toBeNull();

    // Invalid trusted sender entry is rejected with inline error (never persisted!)
    const addSenderInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-trusted-sender-add-input"]')!;
    addSenderInput.value = 'com';
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-trusted-sender-add-btn"]')!.click();
    expect(host.querySelector('[data-testid="inbox-trusted-sender-error"]')).not.toBeNull();

    // Add & remove valid Trusted Image Senders right in Settings (index-based testids, zero email PII in testid)
    const freshAddInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-trusted-sender-add-input"]')!;
    freshAddInput.value = 'ops@partner-dairy.test';
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-trusted-sender-add-btn"]')!.click();
    expect(layoutChangeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ TrustedImageSenders: ['ops@partner-dairy.test'] }),
    );
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-trusted-sender-remove-0"]')!.click();
    expect(layoutChangeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ TrustedImageSenders: [] }),
    );

    // Close Settings and test 'on-selection-change' behavior on fresh unread threads
    ctrl.Destroy();
    actionSpy.mockClear();
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([
        makeEmailThread({ ID: 'sc-1', IsRead: false }),
        makeEmailThread({ ID: 'sc-2', IsRead: false, LastActivityAt: '2026-12-28T11:00:00.000Z' }),
      ]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'on-selection-change' },
      AutoMarkReadDelayMs: 600,
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    // Selecting sc-2 marks sc-1 read on leave, but sc-2 stays unread even after 1500ms while still open
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-sc-2"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledWith('sc-1', 'MarkRead');
    await vi.advanceTimersByTimeAsync(1500);
    expect(actionSpy).not.toHaveBeenCalledWith('sc-2', 'MarkRead');

    // Mode 3: 'manual' never auto-marks read on open OR on leaving
    ctrl.Destroy();
    actionSpy.mockClear();
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([
        makeEmailThread({ ID: 'man-1', IsRead: false }),
        makeEmailThread({ ID: 'man-2', IsRead: false, LastActivityAt: '2026-12-28T11:00:00.000Z' }),
      ]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'manual' },
      AutoMarkReadDelayMs: 600,
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-man-2"]')!.click();
    await vi.advanceTimersByTimeAsync(1500);
    expect(actionSpy).not.toHaveBeenCalled();

    // Keyboard rapid 'j' skim under 'on-open' respects 600ms settle delay (does NOT mark skipped threads read!)
    ctrl.Destroy();
    actionSpy.mockClear();
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([
        makeEmailThread({ ID: 'skim-1', IsRead: false }),
        makeEmailThread({ ID: 'skim-2', IsRead: false, LastActivityAt: '2026-12-28T12:00:00.000Z' }),
        makeEmailThread({ ID: 'skim-3', IsRead: false, LastActivityAt: '2026-12-28T11:00:00.000Z' }),
      ]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'on-open' },
      AutoMarkReadDelayMs: 600,
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalledWith('skim-1', 'MarkRead');
    expect(actionSpy).not.toHaveBeenCalledWith('skim-2', 'MarkRead');
    await vi.advanceTimersByTimeAsync(600);
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledWith('skim-3', 'MarkRead');
  });

  it('regression: Reply -> Reply All -> Forward -> Reply toggles reliably, populates editable To/Cc chips excluding self, and recomputes PreviewAudience', async () => {
    const previewSpy = vi.fn().mockImplementation(async (req: { Recipients: Array<{ Address: string; Role?: string; Name: string; IsExternal: boolean }> }) => ({
      Success: true,
      Recipients: req.Recipients,
      HasExternalRecipient: req.Recipients.some((r) => r.IsExternal),
      AudienceHash: `hmac-${req.Recipients.length}`,
    }));

    const multiThread = makeEmailThread({ ID: 'thread-multi-rec' });
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([multiThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'manual', AlwaysShowEmailComposer: true },
      Callbacks: { OnPreviewAudience: previewSpy },
    });
    ctrl.Mount(host);

    // 1. Starts in Reply mode: only original sender in To:, no Cc bar
    const replyBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!;
    const replyAllBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!;
    const forwardBtn = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!;

    expect(replyBtn().getAttribute('aria-pressed')).toBe('true');
    expect(replyAllBtn().disabled).toBe(false);
    expect(host.querySelector('[data-testid="inbox-composer-to-chip-elena@partner-dairy.test"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-cc-editor"]')).toBeNull();

    // Even if user was typing in To: input right before clicking Reply All, mousedown preventDefault prevents blur-teardown
    const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-to-input"]')!;
    toInput.focus();
    toInput.value = 'temp@partner-dairy.test';
    toInput.dispatchEvent(new Event('input', { bubbles: true }));
    const mdEvt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    replyAllBtn().dispatchEvent(mdEvt);
    expect(mdEvt.defaultPrevented).toBe(true);
    replyAllBtn().click();
    await flushMicrotasks();

    // 2. Reply All active: To has sender, editable Cc bar has ALL other recipients (excluding self!)
    expect(replyAllBtn().getAttribute('aria-pressed')).toBe('true');
    expect(replyBtn().getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('[data-testid="inbox-composer-to-chip-elena@partner-dairy.test"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-cc-editor"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-cc-chip-marcus@cheese-federation.org"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-cc-chip-sofia@partner-dairy.test"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-cc-chip-claire@cheese-federation.org"]')).toBeNull();
    expect(previewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        MessageKind: 'Reply All',
        ThreadID: 'thread-multi-rec',
      }),
    );

    // 3. Forward clears To & hides Cc, showing Forward To input
    forwardBtn().click();
    await flushMicrotasks();
    expect(forwardBtn().getAttribute('aria-pressed')).toBe('true');
    expect(replyAllBtn().getAttribute('aria-pressed')).toBe('false');
    const fwdInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
    expect(fwdInput).not.toBeNull();
    expect(fwdInput.value).toBe('');
    expect(host.querySelector('[data-testid="inbox-composer-cc-editor"]')).toBeNull();

    // 4. Reply restores ONLY original sender
    replyBtn().click();
    await flushMicrotasks();
    expect(replyBtn().getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-testid="inbox-composer-to-chip-elena@partner-dairy.test"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-cc-editor"]')).toBeNull();
  });

  it('hardens quoted-history tracker blocking on internal replies and keeps non-raster inline parts downloadable', async () => {
    const internalReplyWithExternalQuote = makeEmailThread({
      ID: 'thread-int-quote',
      Subject: 'Re: External Dairy Newsletter',
      Messages: [
        {
          ID: 'msg-int-quote-1',
          ThreadID: 'thread-int-quote',
          SenderName: 'Marcus Vance',
          SenderAddress: 'marcus@cheese-federation.org',
          Recipients: [
            { Address: 'claire@cheese-federation.org', Name: 'Claire Dubois', Role: 'To', IsExternal: false },
          ],
          Subject: 'Re: External Dairy Newsletter',
          BodyPlainText: 'Thoughts on this?',
          BodyHTML:
            '<p>Thoughts on this?</p><img src="cid:diagram@cheese-federation.org">' +
            '<div id="divRplyFwdMsg"><p>Newsletter</p><img src="https://track.vendor.test/pixel.gif"></div>',
          SentOrReceivedAt: '2026-12-28T15:00:00.000Z',
          IsExternalAudience: false,
          Attachments: [
            {
              ID: 'att-inline-svg',
              FileName: 'diagram.svg',
              ContentType: 'image/svg+xml',
              SizeBytes: 512,
              IsInline: true,
              ContentID: 'diagram@cheese-federation.org',
            },
          ],
        },
      ],
    });

    const getAttachmentSpy = vi.fn().mockResolvedValue({
      Success: true,
      Name: 'diagram.svg',
      ContentType: 'image/svg+xml',
      Base64Content: btoa('<svg/>'),
      SizeBytes: 6,
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([internalReplyWithExternalQuote]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'manual' },
      Callbacks: { OnGetAttachmentContent: getAttachmentSpy },
    });
    ctrl.Mount(host);
    await flushMicrotasks();
    await flushMicrotasks();

    // Expand ••• quoted history on the internal colleague's reply -> quoted frame MUST STILL block external trackers!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-quote-toggle-msg-int-quote-1"]')!.click();
    const quotedFrame = host.querySelector<HTMLIFrameElement>('[data-testid="inbox-msg-quoted-html-msg-int-quote-1"]')!;
    expect(quotedFrame).not.toBeNull();
    expect(quotedFrame.srcdoc).toContain('img-src data: blob:;');
    expect(quotedFrame.srcdoc).toContain('data-mj-blocked-src="https://track.vendor.test/pixel.gif"');
    // Privacy bar surfaces so user can explicitly load quoted images if desired
    expect(host.querySelector('[data-testid="inbox-image-privacy-bar-msg-int-quote-1"]')).not.toBeNull();

    // Non-raster inline SVG was rejected for inline rendering, so its attachment chip stays accessible for download!
    const chips = host.querySelector('[data-testid="inbox-msg-attachments-msg-int-quote-1"]');
    expect(chips?.textContent).toContain('diagram.svg');
  });
});
