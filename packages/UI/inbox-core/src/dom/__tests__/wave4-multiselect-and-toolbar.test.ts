import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  ResolveThreadCapabilities,
  type InboxAccountModel,
  type InboxBulkActionExecutionResult,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxReplySubmission,
  type InboxThreadActionKind,
  type InboxThreadActionOptions,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { MJInboxComposeModalController } from '../compose-modal.controller.js';
import { MJInboxComposerController } from '../composer.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function createGovernance(): InboxEffectiveGovernanceState {
  return {
    EffectivePolicy: {
      ...CreateFailClosedGovernancePolicy(),
      UndoWindowSeconds: 0,
      RequireExternalSendConfirm: false,
      InternalDomains: ['cheese-federation.org'],
    },
    LockedByTier: {},
    AppliedPolicyIDs: ['policy-1'],
  };
}

const CHANNEL_TYPES: InboxChannelTypeModel[] = [
  {
    ID: 'ch-outlook',
    Name: 'Outlook',
    DisplayName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    AuthMode: 'OAuth2',
    Icon: 'fa-solid fa-envelope',
    IsActive: true,
    Capabilities: {
      Shape: 'Mail',
      ConversationModel: 'email-threaded',
      SupportsRichHtml: true,
      SupportsRichFormatting: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      SupportsOutboundAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-teams',
    Name: 'Teams',
    DisplayName: 'Teams',
    DriverClass: 'TeamsDelegatedChat',
    Category: 'FirstParty',
    AuthMode: 'OAuth2',
    Icon: 'fa-solid fa-comments',
    IsActive: true,
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'chat-stream',
      SupportsRichHtml: true,
      SupportsRichFormatting: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      SupportsOutboundAttachments: false,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-gmail',
    Name: 'Gmail',
    DisplayName: 'Gmail',
    DriverClass: 'GmailOAuth',
    Category: 'FirstParty',
    AuthMode: 'OAuth2',
    Icon: 'fa-solid fa-envelope',
    IsActive: true,
    Capabilities: {
      Shape: 'Mail',
      ConversationModel: 'email-threaded',
      SupportsRichHtml: true,
      SupportsRichFormatting: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      SupportsOutboundAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-sms',
    Name: 'SMS',
    DisplayName: 'SMS Plain',
    DriverClass: 'SmsGateway',
    Category: 'Custom',
    AuthMode: 'ApiKey',
    Icon: 'fa-solid fa-comment-sms',
    IsActive: true,
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'chat-stream',
      SupportsRichHtml: false,
      SupportsRichFormatting: false,
      SupportsArchive: false,
      SupportsTags: false,
      SupportsThreads: false,
      SupportsAttachments: false,
      SupportsOutboundAttachments: false,
      SupportsNewConversation: true,
      ReadStateMode: 'LocalOnly',
      CachePolicy: 'NoCache',
      ExternalAudienceAware: true,
    },
  },
];

const ACCOUNTS: InboxAccountModel[] = [
  {
    ID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelTypeName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    DisplayLabel: 'Claire Outlook',
    AddressOrHandle: 'claire@cheese-federation.org',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
  {
    ID: 'acct-teams',
    ChannelTypeID: 'ch-teams',
    ChannelTypeName: 'Teams',
    DriverClass: 'TeamsDelegatedChat',
    Category: 'FirstParty',
    DisplayLabel: 'Claire Teams',
    AddressOrHandle: 'claire@cheese-federation.org',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
  {
    ID: 'acct-gmail',
    ChannelTypeID: 'ch-gmail',
    ChannelTypeName: 'Gmail',
    DriverClass: 'GmailOAuth',
    Category: 'FirstParty',
    DisplayLabel: 'ICF Press Gmail',
    AddressOrHandle: 'press@cheese-federation.org',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
  {
    ID: 'acct-sms',
    ChannelTypeID: 'ch-sms',
    ChannelTypeName: 'SMS Plain',
    DriverClass: 'SmsGateway',
    Category: 'Custom',
    DisplayLabel: 'ICF Alerts SMS',
    AddressOrHandle: '+1-555-0199',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
];

function makeThread(overrides: Partial<InboxThreadModel> & { ID: string }): InboxThreadModel {
  return {
    AccountID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: `Thread ${overrides.ID}`,
    Snippet: 'Synthetic ICF conversation snippet',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@alpine-dairy.org',
    Participants: [
      { Name: 'Marco Bellini', Address: 'marco@alpine-dairy.org', Role: 'To', IsExternal: true },
    ],
    LastActivityAt: '2026-12-28T12:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: ['Pavilion'],
    EntityLinks: [],
    IsHydrated: true,
    Messages: [
      {
        ID: `msg-${overrides.ID}`,
        ThreadID: overrides.ID,
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: overrides.SourceChannelKind ?? 'Email',
        SenderName: overrides.SenderName ?? 'Marco Bellini',
        SenderAddress: overrides.SenderAddress ?? 'marco@alpine-dairy.org',
        Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: overrides.Subject ?? `Thread ${overrides.ID}`,
        BodyPlainText: 'Confirming pavilion judging schedule for Geneva.',
        SentOrReceivedAt: overrides.LastActivityAt ?? '2026-12-28T12:00:00.000Z',
        IsExternalAudience: true,
      },
    ],
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    Threads: threads,
    ChannelTypes: CHANNEL_TYPES,
    Accounts: ACCOUNTS,
    Rules: [],
    Governance: createGovernance(),
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe('Inbox Wave 4: Multi-Select, Bulk Right-Click Context Menu & Modern Collapsible Toolbar', () => {
  const mountedHosts: HTMLElement[] = [];

  afterEach(() => {
    while (mountedHosts.length > 0) {
      mountedHosts.pop()?.remove();
    }
    vi.restoreAllMocks();
  });

  it('supports checkbox click, Cmd/Ctrl+Click, Shift+Click range, Select All visible, Esc clear, and heterogeneous Bulk Action Bar', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const tOutlook = makeThread({
      ID: 'thr-outlook',
      Subject: 'Geneva Pavilion Catering',
      LastActivityAt: '2026-12-28T12:30:00.000Z',
      IsRead: false,
      Tags: ['Pavilion'],
    });
    const tTeams = makeThread({
      ID: 'thr-teams',
      AccountID: 'acct-teams',
      ChannelTypeID: 'ch-teams',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Teams',
      Subject: 'ICF Tasting Jury',
      SenderName: 'Henrik Lindqvist',
      LastActivityAt: '2026-12-28T12:20:00.000Z',
      IsRead: false,
      Tags: ['Pavilion', 'Jury'],
    });
    const tGmail = makeThread({
      ID: 'thr-gmail',
      AccountID: 'acct-gmail',
      ChannelTypeID: 'ch-gmail',
      ChannelDisplayName: 'Gmail',
      ChannelDriverClass: 'GmailOAuth',
      ChannelShape: 'Mail',
      SourceChannelKind: 'Email',
      Subject: 'Press Pass Confirmations',
      SenderName: 'Sofia Conti',
      LastActivityAt: '2026-12-28T12:10:00.000Z',
      IsRead: true,
      Tags: [],
    });

    const actionCalls: Array<{ id: string; action: InboxThreadActionKind; options?: InboxThreadActionOptions }> = [];
    const tagCalls: Array<{ threadId: string; tags: string[]; mode: 'add' | 'remove' | 'replace' }> = [];
    const selectionChanges: string[][] = [];

    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([tOutlook, tTeams, tGmail]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: async (id, action, options) => {
          actionCalls.push({ id, action, options });
          return true;
        },
        OnSetThreadTags: async (req) => {
          tagCalls.push({ threadId: req.ThreadID, tags: req.Tags, mode: req.Mode });
          return { Success: true, ThreadID: req.ThreadID };
        },
        OnMultiSelectChanged: (args) => {
          selectionChanges.push([...args.SelectedThreadIDs]);
        },
      },
    });
    ws.Mount(host);

    // Initially hidden bulk bar (zero clutter)
    expect(host.querySelector('[data-testid="inbox-bulk-action-bar"]')).toBeNull();

    // 1. Checkbox click toggles thread without clearing active selection
    const cbOutlook = host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-outlook"]')!;
    cbOutlook.click();
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-outlook']);
    expect(host.querySelector('[data-testid="inbox-bulk-count"]')?.textContent).toBe('1 selected');

    // 2. Shift+Click contiguous range from thr-outlook to thr-gmail selects all 3 mixed providers!
    const rowGmail = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-gmail"]')!;
    rowGmail.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-outlook', 'thr-teams', 'thr-gmail']);
    expect(host.querySelector('[data-testid="inbox-bulk-count"]')?.textContent).toBe('3 selected');
    expect(host.querySelector('[data-testid="inbox-bulk-providers"]')?.textContent).toBe('Outlook · Teams · Gmail');

    // 3. Cmd/Ctrl+Click toggles middle thread off
    const rowTeams = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-teams"]')!;
    rowTeams.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-outlook', 'thr-gmail']);

    // 4. Select All visible link re-selects all 3
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-select-all-link"]')!.click();
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-outlook', 'thr-teams', 'thr-gmail']);

    // 5. Bulk Mark Read across heterogeneous providers skips already-read thr-gmail (M7!)
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-toggle-read-btn"]')!.click();
    await flushMicrotasks();
    expect(actionCalls.map((c) => `${c.id}:${c.action}`).sort()).toEqual([
      'thr-outlook:MarkRead',
      'thr-teams:MarkRead',
    ]);

    // 6. Bulk Tag popover adds a new tag across all 3 selected threads
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-tags-btn"]')!.click();
    const tagInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-bulk-tag-input"]')!;
    tagInput.value = 'Geneva2026';
    tagInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-tag-apply-btn"]')!.click();
    await flushMicrotasks();
    expect(tagCalls.map((c) => `${c.threadId}:${c.mode}:${c.tags.join(',')}`).sort()).toEqual([
      'thr-gmail:add:Geneva2026',
      'thr-outlook:add:Geneva2026',
      'thr-teams:add:Geneva2026',
    ]);

    // 7. Escape clears multi-selection cleanly
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(ws.GetMultiSelectedThreadIDs()).toEqual([]);
    expect(host.querySelector('[data-testid="inbox-bulk-action-bar"]')).toBeNull();
    expect(selectionChanges.length).toBeGreaterThan(0);

    ws.Destroy();
  });

  it('opens bulk right-click context menu with badge, Snooze presets, capability-aware partial support, and single-thread fallback outside selection', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const tOutlook = makeThread({ ID: 'thr-1', Subject: 'Outlook Thread', LastActivityAt: '2026-12-28T12:30:00.000Z' });
    const tSms = makeThread({
      ID: 'thr-2',
      AccountID: 'acct-sms',
      ChannelTypeID: 'ch-sms',
      ChannelDisplayName: 'SMS Plain',
      ChannelDriverClass: 'SmsGateway',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'SMS',
      Subject: 'SMS Thread',
      LastActivityAt: '2026-12-28T12:20:00.000Z',
    });
    const tUnselected = makeThread({ ID: 'thr-3', Subject: 'Unselected Thread', LastActivityAt: '2026-12-28T12:10:00.000Z' });

    const calls: Array<{ id: string; action: InboxThreadActionKind; snooze?: string | null }> = [];
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([tOutlook, tSms, tUnselected]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: async (id, action, opts) => {
          calls.push({ id, action, snooze: opts?.SnoozedUntil });
          return true;
        },
        OnSetThreadTags: async (req) => ({ Success: true, ThreadID: req.ThreadID }),
      },
    });
    ws.Mount(host);

    // Multi-select Outlook + SMS (SMS has SupportsArchive: false, SupportsTags: false)
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-1"]')!.click();
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-2"]')!.click();

    // Right-click INSIDE selection -> bulk menu with badge & partial support indicator ("1/2")
    const row1 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-1"]')!;
    row1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }));

    expect(host.querySelector('[data-testid="inbox-ctx-bulk-header"]')?.textContent).toContain('2 threads selected');
    expect(host.querySelector('[data-testid="inbox-ctx-bulk-header"]')?.textContent).toContain('Outlook · SMS Plain');
    const archiveItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-bulk-archive"]')!;
    expect(archiveItem.disabled).toBe(false);
    expect(archiveItem.textContent).toContain('1/2');

    // Open Snooze submenu & click Tomorrow 9 AM -> snoozes both eligible threads
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-bulk-snooze"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-snooze-tomorrow"]')!.click();
    await flushMicrotasks();
    expect(calls.filter((c) => c.action === 'Snooze').map((c) => c.id).sort()).toEqual(['thr-1', 'thr-2']);
    expect(calls.every((c) => typeof c.snooze === 'string' && c.snooze.length > 0)).toBe(true);

    // Re-select thr-1 + thr-2 (still in data or test unselected right-click on thr-3)
    const ws2Host = document.createElement('div');
    document.body.appendChild(ws2Host);
    mountedHosts.push(ws2Host);
    const singleCalls: string[] = [];
    const ws2 = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([
        makeThread({ ID: 'thr-a', LastActivityAt: '2026-12-28T12:30:00.000Z' }),
        makeThread({ ID: 'thr-b', LastActivityAt: '2026-12-28T12:20:00.000Z' }),
        makeThread({ ID: 'thr-c', LastActivityAt: '2026-12-28T12:10:00.000Z' }),
      ]),
      Callbacks: {
        OnThreadAction: async (id, action) => {
          singleCalls.push(`${id}:${action}`);
          return true;
        },
      },
    });
    ws2.Mount(ws2Host);
    ws2Host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-a"]')!.click();
    ws2Host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-b"]')!.click();

    // Right-click OUTSIDE selection (thr-c) -> acts ONLY on thr-c!
    ws2Host
      .querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-c"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 200 }));
    expect(ws2Host.querySelector('[data-testid="inbox-ctx-bulk-header"]')).toBeNull();
    ws2Host.querySelector<HTMLButtonElement>('[data-testid="inbox-ctx-thread-toggle-star"]')!.click();
    await flushMicrotasks();
    expect(singleCalls).toEqual(['thr-c:Star']);

    ws.Destroy();
    ws2.Destroy();
  });

  it('hides formatting toolbar by default in inline Email Reply & + Compose, reveals modern SVG toolbar via Aa toggle, keeps Cmd+B/I/U/K working when collapsed, and omits Aa for plain-text providers', () => {
    const replyHost = document.createElement('div');
    document.body.appendChild(replyHost);
    mountedHosts.push(replyHost);

    const emailThread = makeThread({ ID: 'thr-email-fmt' });
    const composer = new MJInboxComposerController({
      Thread: emailThread,
      ChannelTypes: CHANNEL_TYPES,
      Governance: createGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
    });
    composer.Mount(replyHost);

    const replyToolbar = replyHost.querySelector<HTMLElement>('.mj-he-toolbar[role="toolbar"]')!;
    const replyToggle = replyHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-format-toggle"]')!;
    expect(replyToolbar.hidden).toBe(true);
    expect(replyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(replyToggle.title).toBe('Formatting options');
    expect(replyToolbar.querySelectorAll('svg.mj-inbox-fmt-svg').length).toBeGreaterThanOrEqual(8);

    // Cmd+K still opens inline link popover even while formatting toolbar is collapsed!
    const replySurface = replyHost.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    const linkEvt = new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true });
    replySurface.dispatchEvent(linkEvt);
    expect(linkEvt.defaultPrevented).toBe(true);
    const linkEditor = replyHost.querySelector<HTMLElement>('.mj-he-link-editor');
    expect(linkEditor).not.toBeNull();
    expect(linkEditor?.closest<HTMLElement>('.mj-he-toolbar-host')?.hidden).toBe(false);

    // Ctrl/Cmd+B, I, U format selected text even while toolbar is collapsed!
    const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
    const modInit = isMac ? { metaKey: true } : { ctrlKey: true };
    replySurface.innerHTML = '<div>Geneva tasting</div>';
    const range = document.createRange();
    range.selectNodeContents(replySurface.firstElementChild!);
    const sel = document.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    replySurface.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ...modInit, bubbles: true, cancelable: true }));
    expect(composer.GetDraftSnapshot()?.BodyHTML ?? replySurface.innerHTML).toMatch(/<(?:b|strong)\b/i);
    replySurface.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', ...modInit, bubbles: true, cancelable: true }));
    expect(composer.GetDraftSnapshot()?.BodyHTML ?? replySurface.innerHTML).toMatch(/<(?:i|em)\b/i);
    replySurface.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', ...modInit, bubbles: true, cancelable: true }));
    expect(composer.GetDraftSnapshot()?.BodyHTML ?? replySurface.innerHTML).toMatch(/<u\b/i);

    // Clicking Aa smoothly reveals and then hides the toolbar
    replyToggle.click();
    expect(replyToolbar.hidden).toBe(false);
    expect(replyToggle.getAttribute('aria-expanded')).toBe('true');
    replyToggle.click();
    expect(replyToolbar.hidden).toBe(true);
    expect(replyToggle.getAttribute('aria-expanded')).toBe('false');

    // + Compose Modal: collapsed by default for Outlook, toggled via Aa, completely omitted for plain-text SMS!
    const composeHost = document.createElement('div');
    document.body.appendChild(composeHost);
    mountedHosts.push(composeHost);

    const modal = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: ACCOUNTS,
      ChannelTypes: CHANNEL_TYPES,
      DefaultAccountID: 'acct-outlook',
      RecipientCandidates: [],
      Governance: createGovernance(),
    });
    modal.Mount(composeHost);

    const composeToolbar = composeHost.querySelector<HTMLElement>('.mj-he-toolbar[role="toolbar"]')!;
    const composeToggle = composeHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-format-toggle"]')!;
    expect(composeToolbar.hidden).toBe(true);
    expect(composeToggle.getAttribute('aria-expanded')).toBe('false');
    composeToggle.click();
    expect(composeToolbar.hidden).toBe(false);
    expect(composeToggle.getAttribute('aria-expanded')).toBe('true');

    // Switch Compose From account to plain-text SMS provider -> Aa toggle & toolbar MUST NOT render
    const selectEl = composeHost.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
    selectEl.value = 'acct-sms';
    selectEl.dispatchEvent(new Event('change'));
    expect(composeHost.querySelector('[data-testid="inbox-compose-format-toggle"]')).toBeNull();
    expect(composeHost.querySelector('.mj-he-toolbar')).toBeNull();

    composer.Destroy();
    modal.Destroy();
  });

  it('H5 + H6 + H7: routes 1-checked keyboard shortcuts to checked row, invalidates stale bulk context menu on selection change, and halts queued bulk workers on destroy or callback change', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const t1 = makeThread({ ID: 'thr-open', Subject: 'Open Reader Thread', LastActivityAt: '2026-12-28T12:30:00.000Z', IsRead: false });
    const t2 = makeThread({ ID: 'thr-checked', Subject: 'Checked Row Thread', LastActivityAt: '2026-12-28T12:20:00.000Z', IsRead: false });
    const t3 = makeThread({ ID: 'thr-third', Subject: 'Third Thread', LastActivityAt: '2026-12-28T12:10:00.000Z', IsRead: false });

    const calls: string[] = [];
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([t1, t2, t3]),
      Callbacks: {
        OnThreadAction: async (id, action) => {
          calls.push(`${id}:${action}`);
          return true;
        },
      },
    });
    ws.Mount(host);

    // Select ONLY thr-checked via checkbox while thr-open stays open in reader
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-checked"]')!.click();
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-checked']);

    // Press 'u' -> MUST mark thr-checked read, NOT thr-open!
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true, cancelable: true }));
    await flushMicrotasks();
    expect(calls).toEqual(['thr-checked:MarkRead']);

    // H6: Open bulk context menu on 2 selected threads, then clear multi-selection -> menu closes immediately!
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-open"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-open"]')!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }),
    );
    expect(host.querySelector('[data-testid="inbox-ctx-bulk-header"]')).not.toBeNull();
    ws.ClearMultiSelection();
    expect(host.querySelector('[data-testid="inbox-ctx-bulk-header"]')).toBeNull();

    // H7: Teardown halts queued bulk workers (concurrency 4, 6 threads -> items #5 and #6 never run after Destroy!)
    const threads6 = Array.from({ length: 6 }, (_, i) =>
      makeThread({
        ID: `thr-bulk-${i + 1}`,
        Subject: `Bulk Thread ${i + 1}`,
        LastActivityAt: new Date(Date.parse('2026-12-28T12:00:00.000Z') - i * 60_000).toISOString(),
        IsRead: false,
      }),
    );
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    mountedHosts.push(host2);
    const started: string[] = [];
    const resolvers: Array<() => void> = [];
    const ws2 = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(threads6),
      Callbacks: {
        OnThreadAction: async (id) => {
          started.push(id);
          await new Promise<void>((resolvePromise) => {
            resolvers.push(resolvePromise);
          });
          return true;
        },
      },
    });
    ws2.Mount(host2);
    host2.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-bulk-1"]')!.click();
    host2.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-select-all-link"]')!.click();
    host2.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-toggle-read-btn"]')!.click();
    await flushMicrotasks();
    expect(started.length).toBe(4);
    ws2.Destroy();
    while (resolvers.length > 0) resolvers.pop()!();
    await flushMicrotasks();
    expect(started.length).toBe(4);

    ws.Destroy();
  });

  it('M4 + M5 + M6 + M9 + M13 + L2: computes capability-eligible toggle directions, layers partial capabilities, refreshes bulk bar & preserves tag focus, surfaces bulk errors, and supports Space/Shift+Space a11y selection', async () => {
    // M5: Partial thread.Capabilities MUST inherit omitted false capabilities from channelTypes!
    const partialSmsThread = makeThread({
      ID: 'thr-sms-partial',
      AccountID: 'acct-sms',
      ChannelTypeID: 'ch-sms',
      ChannelDisplayName: 'SMS Plain',
      ChannelDriverClass: 'SmsGateway',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'SMS',
      Capabilities: { SupportsSnooze: true },
    });
    const resolvedSms = ResolveThreadCapabilities(partialSmsThread, CHANNEL_TYPES);
    expect(resolvedSms.SupportsRichFormatting).toBe(false);
    expect(resolvedSms.SupportsArchive).toBe(false);
    expect(resolvedSms.SupportsTags).toBe(false);

    // M4: Starred Outlook + unsupported-star SMS -> Bulk Bar & Context Menu MUST offer Unstar and Remove Tag for eligible Outlook thread!
    const smsNoStarChannels: InboxChannelTypeModel[] = CHANNEL_TYPES.map((c) =>
      c.ID === 'ch-sms'
        ? { ...c, Capabilities: { ...c.Capabilities, SupportsStar: false, SupportsTags: false } }
        : c,
    );
    const tOutlookStarred = makeThread({
      ID: 'thr-star-outlook',
      IsStarred: true,
      Tags: ['VIP'],
      LastActivityAt: '2026-12-28T12:30:00.000Z',
    });
    const tSmsUnstarred = makeThread({
      ID: 'thr-sms-nostar',
      AccountID: 'acct-sms',
      ChannelTypeID: 'ch-sms',
      ChannelDisplayName: 'SMS Plain',
      ChannelDriverClass: 'SmsGateway',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'SMS',
      IsStarred: false,
      Tags: [],
      LastActivityAt: '2026-12-28T12:20:00.000Z',
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);
    const bulkResults: InboxBulkActionExecutionResult[] = [];
    const ws = new MJInboxWorkspaceController({
      Data: { ...makeWorkspaceData([tOutlookStarred, tSmsUnstarred]), ChannelTypes: smsNoStarChannels },
      Callbacks: {
        OnThreadAction: async () => {
          throw new Error('Provider rate limited');
        },
        OnSetThreadTags: async (req) => ({ Success: true, ThreadID: req.ThreadID }),
        OnAfterBulkThreadAction: (args) => {
          bulkResults.push(args.Result);
        },
      },
    });
    ws.Mount(host);

    // M13: No nested interactive role="checkbox" inside <button role="option">; Space & Shift+Space select rows!
    const row1 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-star-outlook"]')!;
    const row2 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-sms-nostar"]')!;
    expect(row1.querySelector('[role="checkbox"]')).toBeNull();
    row1.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-star-outlook']);
    row2.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', shiftKey: true, bubbles: true, cancelable: true }));
    expect(ws.GetMultiSelectedThreadIDs()).toEqual(['thr-star-outlook', 'thr-sms-nostar']);

    // M4: Bulk star button MUST say "Unstar" (only eligible thread is starred!)
    expect(host.querySelector('[data-testid="inbox-bulk-star-btn"]')?.textContent).toContain('Unstar');

    // M4 + L2: Open Tags popover, focus tag input, verify VIP shows "Remove", then push background star update (M6) -> bar updates AND tag input keeps focus!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-tags-btn"]')!.click();
    expect(host.querySelector('[data-testid="inbox-bulk-tag-option-vip"]')?.textContent).toContain('Remove');
    const tagInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-bulk-tag-input"]')!;
    tagInput.focus();
    tagInput.value = 'Geneva';
    tagInput.dispatchEvent(new Event('input'));
    tagInput.setSelectionRange(6, 6);

    ws.UpdateData({
      ...makeWorkspaceData([{ ...tOutlookStarred, IsStarred: false }, tSmsUnstarred]),
      ChannelTypes: smsNoStarChannels,
    });
    expect(host.querySelector('[data-testid="inbox-bulk-star-btn"]')?.textContent).toContain('Star');
    const focusedAfter = document.activeElement as HTMLInputElement | null;
    expect(focusedAfter?.dataset['testid']).toBe('inbox-bulk-tag-input');
    expect(focusedAfter?.value).toBe('Geneva');

    // M9: Clicking Star when OnThreadAction rejects populates Result.Errors with the actual failure message!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-star-btn"]')!.click();
    await flushMicrotasks();
    expect(bulkResults[0]?.FailedCount).toBe(1);
    expect(bulkResults[0]?.Errors).toEqual(['Provider rate limited']);

    ws.Destroy();
  });

  it('M10 + M11 + M12: keeps compact chat Ctrl+K popover visible under shipped CSS, blocks all plain-text formatting/paste/quote HTML, and reacts to same-thread capability changes', async () => {
    // M10: Verify shipped inbox-widgets.css does NOT hide `.mj-he-toolbar-host` in compact chat collapsed mode
    const cssText = readFileSync(resolve(process.cwd(), 'styles/inbox-widgets.css'), 'utf8');
    expect(cssText).not.toMatch(/data-chat-compact='true'\]\[data-toolbar-open='false'\]\s+\.mj-he-toolbar-host/);

    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const smsThread = makeThread({
      ID: 'thr-sms-plain',
      AccountID: 'acct-sms',
      ChannelTypeID: 'ch-sms',
      ChannelDisplayName: 'SMS Plain',
      ChannelDriverClass: 'SmsGateway',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'SMS',
    });

    const sentReplies: InboxReplySubmission[] = [];
    const composer = new MJInboxComposerController({
      Thread: smsThread,
      ChannelTypes: CHANNEL_TYPES,
      Governance: createGovernance(),
      CurrentUserAddress: '+1-555-0199',
      OnSendReply: async (payload) => {
        sentReplies.push(payload);
        return { Success: true, ThreadID: payload.ThreadID, MessageID: 'm-sent', OutboxState: 'Sent' };
      },
    });
    composer.Mount(host);

    expect(host.querySelector('[data-testid="inbox-chat-format-toggle"]')).toBeNull();
    const surface = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    // M11: Shift+X strikethrough shortcut is blocked on plain-text provider
    const strikeEvt = new KeyboardEvent('keydown', { key: 'x', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    surface.dispatchEvent(strikeEvt);
    expect(strikeEvt.defaultPrevented).toBe(true);

    // M11: Pasting rich HTML inserts plain text only and keeps BodyHTML === null
    const pasteEvt = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvt, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/plain' ? 'Plain pasted note' : '<b>Bold pasted note</b>',
      },
    });
    surface.dispatchEvent(pasteEvt);
    expect(pasteEvt.defaultPrevented).toBe(true);
    expect(composer.GetDraftSnapshot()?.BodyPlainText).toContain('Plain pasted note');
    expect(composer.GetDraftSnapshot()?.BodyHTML).toBeNull();

    // M11: InsertQuotedMessage on plain-text provider must NOT emit BodyHTML
    composer.InsertQuotedMessage('Marco', 'Meet at Pavilion B');
    expect(composer.GetDraftSnapshot()?.BodyHTML).toBeNull();

    // M12: Same-thread capability update from rich Email -> plain-text removes Aa toggle & clears BodyHTML
    const richEmail = makeThread({ ID: 'thr-cap-flip' });
    const flipHost = document.createElement('div');
    document.body.appendChild(flipHost);
    mountedHosts.push(flipHost);
    const flipComposer = new MJInboxComposerController({
      Thread: richEmail,
      ChannelTypes: CHANNEL_TYPES,
      Governance: createGovernance(),
      AlwaysShowEmailComposer: true,
    });
    flipComposer.Mount(flipHost);
    flipComposer.SetDraftBody('Hello', '<p><strong>Hello</strong></p>');
    expect(flipHost.querySelector('[data-testid="inbox-composer-format-toggle"]')).not.toBeNull();
    expect(flipComposer.GetDraftSnapshot()?.BodyHTML).toContain('<strong>');

    flipComposer.Update({
      Thread: { ...richEmail, Capabilities: { SupportsRichFormatting: false } },
    });
    expect(flipHost.querySelector('[data-testid="inbox-composer-format-toggle"]')).toBeNull();
    expect(flipComposer.GetDraftSnapshot()?.BodyHTML).toBeNull();

    composer.Destroy();
    flipComposer.Destroy();
  });

  it('R2-H5 + R2-H6 + R2-M5 + R2-M7 + R2-M8: routes L shortcut to bulk tag popover, invalidates bulk menu on capability change, aborts late bulk tag mutation, blocks physical Digit7 shortcut, and preserves paste caret', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const tOpen = makeThread({ ID: 'thr-open-r2', Subject: 'Open Thread', LastActivityAt: '2026-12-28T12:30:00.000Z' });
    const tChecked = makeThread({
      ID: 'thr-checked-r2',
      AccountID: 'acct-sms',
      ChannelTypeID: 'ch-sms',
      ChannelDisplayName: 'SMS Plain',
      ChannelDriverClass: 'SmsGateway',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'SMS',
      Subject: 'Checked SMS Thread',
      LastActivityAt: '2026-12-28T12:20:00.000Z',
    });

    const taggedIds: string[] = [];
    const archivedIds: string[] = [];
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([tOpen, tChecked]),
      Callbacks: {
        OnThreadAction: async (id, action) => {
          if (action === 'Archive') archivedIds.push(id);
          return true;
        },
        OnSetThreadTags: async (req) => {
          taggedIds.push(req.ThreadID);
          return { Success: true, ThreadID: req.ThreadID };
        },
      },
    });
    ws.Mount(host);

    // R2-H5: With thr-open-r2 open in reader and thr-checked-r2 checked, pressing 'l' opens bulk tag popover!
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-checked-r2"]')!.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
    expect(host.querySelector('[data-testid="inbox-bulk-tags-popover"]')).not.toBeNull();

    // R2-H6: Open bulk context menu ("Archive 1/2"), then update channel capabilities so SMS supports archive -> menu closes immediately!
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-open-r2"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-open-r2"]')!.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }),
    );
    expect(host.querySelector('[data-testid="inbox-ctx-bulk-archive"]')?.textContent).toContain('1/2');
    const upgradedChannels: InboxChannelTypeModel[] = CHANNEL_TYPES.map((c) =>
      c.ID === 'ch-sms' ? { ...c, Capabilities: { ...c.Capabilities, SupportsArchive: true } } : c,
    );
    ws.UpdateData({ ...makeWorkspaceData([tOpen, tChecked]), ChannelTypes: upgradedChannels });
    expect(host.querySelector('[data-testid="inbox-ctx-bulk-archive"]')).toBeNull();
    expect(archivedIds).toEqual([]);

    // R2-M7 + R2-M8: Plain-text editor blocks Ctrl+Shift+Digit7 even when key === '/' and preserves caret on paste!
    const plainHost = document.createElement('div');
    document.body.appendChild(plainHost);
    mountedHosts.push(plainHost);
    const plainComposer = new MJInboxComposerController({
      Thread: tChecked,
      ChannelTypes: CHANNEL_TYPES,
      Governance: createGovernance(),
    });
    plainComposer.Mount(plainHost);
    const surface = plainHost.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    const intlListEvt = new KeyboardEvent('keydown', {
      key: '/',
      code: 'Digit7',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    surface.dispatchEvent(intlListEvt);
    expect(intlListEvt.defaultPrevented).toBe(true);

    surface.innerHTML = 'ab';
    const textNode = surface.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 1);
    range.setEnd(textNode, 1);
    const sel = document.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    const pasteEvt = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvt, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? 'Z' : '<b>Z</b>') },
    });
    surface.dispatchEvent(pasteEvt);
    expect(plainComposer.GetDraftSnapshot()?.BodyPlainText).toBe('aZb');
    expect(plainComposer.GetDraftSnapshot()?.BodyHTML).toBeNull();
    // Caret MUST stay right after 'Z' (not reset to offset 0!)
    const afterRange = sel.getRangeAt(0);
    expect(afterRange.collapsed).toBe(true);
    expect(afterRange.startOffset).toBeGreaterThan(0);

    plainComposer.Destroy();
    ws.Destroy();
  });

  it('R2-High3: stops queued bulk tag dispatch immediately when active user or workspace scope switches', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    let scope = 'A';
    const calls: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      releaseFirst = resolveGate;
    });
    const threads = ['thr-scope-a', 'thr-scope-b'].map((ID, idx) =>
      makeThread({
        ID,
        IsRead: true,
        Tags: [],
        LastActivityAt: new Date(Date.parse('2026-12-28T12:00:00.000Z') - idx * 60_000).toISOString(),
      }),
    );

    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(threads),
      CurrentUserAddress: 'a@cheese-federation.org',
      Callbacks: {
        OnSetThreadTags: async (req) => {
          calls.push(`${scope}:${req.ThreadID}`);
          await gate;
          return { Success: true, ThreadID: req.ThreadID };
        },
      },
    });
    ws.Mount(host);

    // Multi-select both threads and trigger adding a brand-new tag (seeds first, then fans out second)
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-scope-a"]')!.click();
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-scope-b"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-tags-btn"]')!.click();
    const tagInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-bulk-tag-input"]')!;
    tagInput.value = 'TenantAPrivate';
    tagInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-tag-apply-btn"]')!.click();
    await flushMicrotasks();
    expect(calls).toEqual(['A:thr-scope-a']);

    // Switch user / workspace scope before releasing the first request!
    scope = 'B';
    ws.UpdateCurrentUserAddress('b@alpine-dairy.org');
    ws.UpdateData(makeWorkspaceData([]));
    releaseFirst();
    await flushMicrotasks();

    // Second thread MUST NOT be dispatched under scope B!
    expect(calls).toEqual(['A:thr-scope-a']);
    ws.Destroy();
  });
});
