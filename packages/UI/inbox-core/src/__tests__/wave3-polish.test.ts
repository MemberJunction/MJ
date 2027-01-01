// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  ApplyThreadMutationToViewCounts,
  ClassifyAttachmentForPreview,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  IsFallbackSenderName,
  IsValidPdfBytes,
  NormalizeInboxLayoutPrefs,
  ParseSpreadsheetAttachment,
  ResolveChannelCapabilities,
  ResolveFallbackThreadSenderLabel,
  ResolveInboxKeyboardCommand,
  ResolveThreadCapabilities,
  ResolveThreadDisplaySenderName,
  SelectVisibleThreads,
  type InboxChannelTypeModel,
  type InboxMessageModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../index.js';
import {
  BuildThreadAvatarElement,
  ExtractInitials,
  MJInboxAttachmentPreviewModalController,
  MJInboxComposerController,
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  MJInboxWorkspaceController,
} from '../dom/index.js';

function makeSampleWorkspaceData(): InboxWorkspaceData {
  const thread = makeBaseThread();
  return {
    Accounts: [
      {
        ID: 'acc-w3-mail',
        ChannelTypeID: 'ch-w3-mail',
        DisplayLabel: 'Claire Moreau — Outlook',
        AddressOrHandle: 'claire@cheese-federation.example',
        AccountScope: 'Personal',
        IsActive: true,
        SyncStatus: 'Healthy',
        LastSyncedAt: '2026-12-28T15:00:00.000Z',
        Capabilities: {
          ConversationModel: 'email-threaded',
          SupportedReplyModes: ['reply', 'reply-all', 'forward'],
          SupportsRecipientEditing: true,
          SupportsSubjectEditing: true,
          SupportsReactions: false,
          ReactionPalette: [],
          SupportsQuoteReply: true,
          SupportsCalendar: true,
          SupportsDirectSend: true,
          SupportsReply: true,
          SupportsReplyAll: true,
          SupportsForward: true,
          SupportsAttachments: true,
          SupportsDrafts: true,
          SupportsReadSync: true,
          SupportsArchive: true,
          SupportsFolders: true,
          SupportsLabels: true,
          SupportsSearch: true,
          SupportsThreads: true,
          SupportsRealTimePush: true,
          AuthType: 'OAuth2',
          IsBidirectional: true,
        },
      },
    ],
    ChannelTypes: [
      {
        ID: 'ch-w3-mail',
        Name: 'Outlook',
        DisplayName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Shape: 'Mail',
        Capabilities: {
          ConversationModel: 'email-threaded',
          SupportedReplyModes: ['reply', 'reply-all', 'forward'],
          SupportsRecipientEditing: true,
          SupportsSubjectEditing: true,
          SupportsReactions: false,
          ReactionPalette: [],
          SupportsQuoteReply: true,
          SupportsCalendar: true,
          SupportsDirectSend: true,
          SupportsReply: true,
          SupportsReplyAll: true,
          SupportsForward: true,
          SupportsAttachments: true,
          SupportsDrafts: true,
          SupportsReadSync: true,
          SupportsArchive: true,
          SupportsFolders: true,
          SupportsLabels: true,
          SupportsSearch: true,
          SupportsThreads: true,
          SupportsRealTimePush: true,
          AuthType: 'OAuth2',
          IsBidirectional: true,
        },
      },
    ],
    Threads: [thread],
    Governance: {
      EffectivePolicy: {
        SendingMode: 'HumanReviewOnly',
        AllowAgentDrafting: true,
        AllowAgentAutoSend: false,
        RequireExternalSendConfirm: false,
        UndoWindowSeconds: 0,
        InternalDomains: ['cheese-federation.example'],
        AllowedWriteChannelTypes: [],
        MaxAttachmentsBytes: 25 * 1024 * 1024,
      },
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    Rules: [],
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    TotalCount: 1,
    InitialThreadID: thread.ID,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

function makeCustomChatChannelType(overrides: Partial<InboxChannelTypeModel> = {}): InboxChannelTypeModel {
  return {
    ID: 'ch-custom-chat',
    Name: 'Federation Huddle',
    DisplayName: 'Federation Huddle',
    DriverClass: 'CustomHuddleProvider',
    Shape: 'Conversation',
    Capabilities: {
      ConversationModel: 'chat-stream',
      SupportedReplyModes: ['reply'],
      SupportsRecipientEditing: false,
      SupportsSubjectEditing: false,
      SupportsReactions: true,
      ReactionPalette: ['🚀', '👏', '❤️'],
      SupportsQuoteReply: true,
      SupportsCalendar: false,
      SupportsDirectSend: true,
      SupportsReply: true,
      SupportsReplyAll: false,
      SupportsForward: false,
      SupportsAttachments: true,
      SupportsDrafts: false,
      SupportsReadSync: true,
      SupportsArchive: true,
      SupportsFolders: false,
      SupportsLabels: false,
      SupportsSearch: true,
      SupportsThreads: true,
      SupportsRealTimePush: true,
      AuthType: 'OAuth2',
      IsBidirectional: true,
    },
    ...overrides,
  };
}

function makeBaseThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  const now = '2026-12-28T15:00:00.000Z';
  const msg1: InboxMessageModel = {
    ID: 'msg-w3-1',
    ThreadID: 'thr-w3-1',
    Direction: 'Inbound',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@icf-partners.example',
    Recipients: [
      { Name: 'Claire Moreau', Address: 'claire@cheese-federation.example', Role: 'To', IsExternal: false },
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.example', Role: 'CC', IsExternal: false },
    ],
    Subject: 'ICF Q2 Tasting Schedule',
    BodyPlainText: 'Please review the attached tasting sheet and PDF summary.',
    BodyHTML: '<p>Please review the attached tasting sheet and PDF summary.</p>',
    SentOrReceivedAt: now,
    IsDraft: false,
    IsRead: false,
    Attachments: [
      {
        ID: 'att-w3-pdf',
        FileName: 'ICF-Tasting-Summary.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 881000,
        IsInline: false,
      },
      {
        ID: 'att-w3-xlsx',
        FileName: 'ICF-Client-Allocations.xlsx',
        ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        SizeBytes: 6400,
        IsInline: false,
      },
    ],
    Reactions: [],
  };
  return {
    ID: 'thr-w3-1',
    AccountID: 'acc-w3-mail',
    ChannelTypeID: 'ch-w3-mail',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: 'ICF Q2 Tasting Schedule',
    Snippet: 'Please review the attached tasting sheet.',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@icf-partners.example',
    Participants: [
      { Name: 'Elena Rossi', Address: 'elena@icf-partners.example', Role: 'To', IsExternal: true },
      { Name: 'Claire Moreau', Address: 'claire@cheese-federation.example', Role: 'To', IsExternal: false, IsSelf: true },
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.example', Role: 'CC', IsExternal: false },
    ],
    MessageCount: 1,
    UnreadCount: 1,
    IsRead: false,
    IsStarred: false,
    Status: 'Open',
    LastActivityAt: now,
    IsExternalAudience: true,
    IsHydrated: true,
    Messages: [msg1],
    EntityLinks: [],
    RecordLinks: [],
    Tags: [],
    ...overrides,
  };
}

describe('Inbox Wave 3 Pre-Build Polish & Architecture (L0 + L1)', () => {
  it('1. validates %PDF- magic bytes strictly, renders verified PDFs unsandboxed, and rejects spoofed HTML PDFs', async () => {
    expect(IsValidPdfBytes(new TextEncoder().encode('%PDF-1.7\n1 0 obj'))).toBe(true);
    expect(IsValidPdfBytes(new TextEncoder().encode('<html><script>alert(1)</script></html>'))).toBe(false);

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const createdUrls: string[] = [];
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:w3-pdf-${++seq}`;
      createdUrls.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const modal = new MJInboxAttachmentPreviewModalController();
    modal.Mount(host);

    try {
      // Valid PDF renders unsandboxed blob iframe (no Chromium sad-page sandbox block)
      modal.OpenPreview({
        FileName: 'ICF-Writeup.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 881000,
        ContentBase64: btoa('%PDF-1.7\n%%EOF'),
      });
      await flushMicrotasks();
      const frame = host.querySelector<HTMLIFrameElement>('[data-testid="inbox-att-preview-pdf"]');
      expect(frame).not.toBeNull();
      expect(frame!.hasAttribute('sandbox')).toBe(false);
      expect(frame!.src).toBe('blob:w3-pdf-1');

      // Spoofed HTML bytes disguised as application/pdf MUST NOT create an unsandboxed blob iframe!
      const urlsBeforeSpoof = createdUrls.length;
      modal.OpenPreview({
        FileName: 'spoofed.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 42,
        ContentBase64: btoa('<html><script>alert(1)</script></html>'),
      });
      await flushMicrotasks();
      expect(host.querySelector('[data-testid="inbox-att-preview-pdf"]')).toBeNull();
      expect(createdUrls.length).toBe(urlsBeforeSpoof);
      expect(host.querySelector('[data-testid="inbox-att-preview-unsupported"]')).not.toBeNull();
    } finally {
      modal.Destroy();
      host.remove();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('2. renders OneDrive FallbackReason cleanly and PreviewConvertedFrom badge for Office-to-PDF previews', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const modal = new MJInboxAttachmentPreviewModalController();
    modal.Mount(host);

    try {
      modal.OpenPreview(
        {
          MessageID: 'msg-onedrive-1',
          AttachmentID: 'att-onedrive-1',
          FileName: 'ICF-Incident-Report.pdf',
          ContentType: 'application/pdf',
          SizeBytes: 120000,
          ExternalUrl: 'https://icf01-my.sharepoint.com/personal/claire/Documents/ICF-Incident-Report.pdf',
          SourceLabel: 'OneDrive',
        },
        async () => ({
          Success: true,
          Name: 'ICF-Incident-Report.pdf',
          ContentType: 'application/pdf',
          SizeBytes: 120000,
          ExternalUrl: 'https://icf01-my.sharepoint.com/personal/claire/Documents/ICF-Incident-Report.pdf',
          FallbackReason: 'Inline preview requires Microsoft 365 Files.Read permission.',
        }),
      );
      await flushMicrotasks();
      expect(host.textContent).toContain('Inline preview requires Microsoft 365 Files.Read permission.');
      expect(host.querySelector('[data-testid="inbox-att-preview-open-external"]')).not.toBeNull();
    } finally {
      modal.Destroy();
      host.remove();
    }
  });

  it('3. parses and previews multi-sheet .xlsx workbooks and .csv files inline with sheet tabs and right-aligned numerics', async () => {
    expect(ClassifyAttachmentForPreview('ICF-Clients.xlsx', 'application/vnd.ms-excel').Kind).toBe('spreadsheet');
    expect(ClassifyAttachmentForPreview('allocations.csv', 'text/csv').Kind).toBe('spreadsheet');

    // Build a real 2-sheet XLSX workbook in memory
    const wb = XLSX.utils.book_new();
    const sheet1 = XLSX.utils.aoa_to_sheet([
      ['Region', 'Cheese Variety', 'Wheels', 'Revenue'],
      ['Normandy', 'Camembert AOP', 120, '$14,400'],
      ['Savoie', 'Beaufort Chalet', 45, '$9,900'],
    ]);
    const sheet2 = XLSX.utils.aoa_to_sheet([
      ['Quarter', 'Status'],
      ['Q1 2026', 'Approved'],
    ]);
    XLSX.utils.book_append_sheet(wb, sheet1, 'Allocations');
    XLSX.utils.book_append_sheet(wb, sheet2, 'Approvals');
    const xlsxBytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);

    const parsed = await ParseSpreadsheetAttachment(xlsxBytes, 'ICF-Clients.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(parsed.Sheets).toHaveLength(2);
    expect(parsed.Sheets[0]!.Name).toBe('Allocations');
    expect(parsed.Sheets[0]!.Headers).toEqual(['Region', 'Cheese Variety', 'Wheels', 'Revenue']);
    expect(parsed.Sheets[0]!.Rows).toHaveLength(2);
    expect(parsed.Sheets[0]!.ColumnAlignments).toEqual(['left', 'left', 'right', 'right']);

    // Mount preview modal and switch tabs
    const host = document.createElement('div');
    document.body.appendChild(host);
    const modal = new MJInboxAttachmentPreviewModalController();
    modal.Mount(host);

    let binary = '';
    for (let i = 0; i < xlsxBytes.length; i++) binary += String.fromCharCode(xlsxBytes[i]!);
    const base64 = btoa(binary);

    try {
      modal.OpenPreview({
        FileName: 'ICF-Clients.xlsx',
        ContentType: 'application/vnd.ms-excel',
        SizeBytes: xlsxBytes.byteLength,
        ContentBase64: base64,
      });
      await flushMicrotasks();

      const sheetView = host.querySelector('[data-testid="inbox-att-preview-spreadsheet"]');
      expect(sheetView).not.toBeNull();
      expect(sheetView!.textContent).toContain('Camembert AOP');
      expect(sheetView!.textContent).toContain('$14,400');

      const tab1 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-sheet-tab-1"]');
      expect(tab1?.textContent).toContain('Approvals');
      tab1!.click();
      expect(host.querySelector('[data-testid="inbox-att-preview-spreadsheet"]')!.textContent).toContain('Approved');
    } finally {
      modal.Destroy();
      host.remove();
    }
  });

  it('4. declutters thread header with compact attachment popover and zero-chrome Tag icon + searchable picker + L shortcut', async () => {
    expect(
      ResolveInboxKeyboardCommand({
        Key: 'l',
        ShiftKey: false,
        CtrlKey: false,
        MetaKey: false,
        AltKey: false,
        IsEditableTarget: false,
      }),
    ).toBe('OpenTagPicker');
    expect(
      ResolveInboxKeyboardCommand({
        Key: 'L',
        ShiftKey: true,
        CtrlKey: false,
        MetaKey: false,
        AltKey: false,
        IsEditableTarget: false,
      }),
    ).toBe('AttachToRecord');

    const setTagsSpy = vi.fn(async (req: { ThreadID: string; Tags: string[]; Mode: string }) => ({
      Success: true,
      ThreadID: req.ThreadID,
      Tags: req.Tags,
    }));
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeBaseThread({ Tags: [] });
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      AvailableTags: ['Board', 'Renewal', 'Urgent'],
      OnSetThreadTags: setTagsSpy,
      OnGetAttachmentContent: async () => ({ Success: true, Name: 'ICF-Tasting-Summary.pdf', ContentType: 'application/pdf', Base64Content: btoa('%PDF-1.7'), SizeBytes: 100 }),
    });
    ctrl.Mount(host);

    try {
      // No expanded attachment strip at header bottom; instead compact 📎 2 button in top-right actions
      expect(host.querySelector('[data-testid="inbox-thread-attachments-bar"]')).toBeNull();
      const attBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-header-attachments-btn"]');
      expect(attBtn).not.toBeNull();
      expect(attBtn!.textContent).toContain('2');
      attBtn!.click();
      const attPop = host.querySelector('[data-testid="inbox-header-attachments-popover"]');
      expect(attPop).not.toBeNull();
      expect(attPop!.textContent).toContain('ICF-Tasting-Summary.pdf');
      expect(attPop!.textContent).toContain('ICF-Client-Allocations.xlsx');

      // Zero tags -> tag bar hidden; Tag icon button lives in top-right actions
      expect(host.querySelector('[data-testid="inbox-thread-tags-bar"]')).toBeNull();
      const tagBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-header-tag-btn"]');
      expect(tagBtn).not.toBeNull();
      tagBtn!.click();

      const tagInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-thread-add-tag-input"]');
      expect(tagInput).not.toBeNull();
      tagInput!.value = 'Ren';
      tagInput!.dispatchEvent(new Event('input'));
      const suggestion = host.querySelector<HTMLButtonElement>('[data-testid="inbox-tag-picker-opt-Renewal"]');
      expect(suggestion).not.toBeNull();
      suggestion!.click();
      await flushMicrotasks();
      expect(setTagsSpy).toHaveBeenCalledWith({ ThreadID: 'thr-w3-1', Tags: ['Renewal'], Mode: 'add' });
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('5. drives reply modes, compact chat composer, DefaultEmailReplyMode, and collapsed 44px email action bar strictly from capabilities & prefs', () => {
    const customChatType = makeCustomChatChannelType();
    const resolved = ResolveChannelCapabilities(customChatType.Capabilities, customChatType.Shape);
    expect(resolved.ConversationModel).toBe('chat-stream');
    expect(resolved.SupportedReplyModes).toEqual(['reply']);
    expect(resolved.SupportsRecipientEditing).toBe(false);
    expect(resolved.SupportsReactions).toBe(true);
    expect(resolved.ReactionPalette).toEqual(['🚀', '👏', '❤️']);

    const prefs = NormalizeInboxLayoutPrefs({});
    expect(prefs.DefaultEmailReplyMode).toBe('reply');
    expect(prefs.AlwaysShowEmailComposer).toBe(false);

    // Email thread defaults to sleek 44px collapsed action bar when AlwaysShowEmailComposer is false
    const emailHost = document.createElement('div');
    document.body.appendChild(emailHost);
    const sample = makeSampleWorkspaceData();
    const emailThread = makeBaseThread();
    const emailComposer = new MJInboxComposerController({
      Thread: emailThread,
      Governance: sample.Governance,
      CurrentUserAddress: 'claire@cheese-federation.example',
      AccountAddress: 'claire@cheese-federation.example',
      DefaultEmailReplyMode: 'reply-all',
      AlwaysShowEmailComposer: false,
    });
    emailComposer.Mount(emailHost);

    try {
      expect(emailHost.querySelector('[data-testid="inbox-composer-collapsed-bar"]')).not.toBeNull();
      expect(emailHost.querySelector('[data-testid="inbox-composer-textarea"]')).toBeNull();
      // Click Reply All -> expands composer immediately in Reply All mode with CC bar visible!
      emailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapsed-replyAll"]')!.click();
      expect(emailHost.querySelector('[data-testid="inbox-composer-textarea"]')).not.toBeNull();
      expect(emailHost.querySelector('[data-testid="inbox-composer-mode-replyAll"]')?.getAttribute('aria-pressed')).toBe('true');
      // Collapse button returns to compact bar
      emailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapse-btn"]')!.click();
      expect(emailHost.querySelector('[data-testid="inbox-composer-collapsed-bar"]')).not.toBeNull();
    } finally {
      emailComposer.Destroy();
      emailHost.remove();
    }

    // Custom chat-stream provider (NOT named Teams or Slack!) gets compact always-ready chat composer with inline expand icon
    const chatHost = document.createElement('div');
    document.body.appendChild(chatHost);
    const chatThread = makeBaseThread({
      ID: 'thr-custom-huddle',
      ChannelTypeID: 'ch-custom-chat',
      ChannelDisplayName: 'Federation Huddle',
      ChannelDriverClass: 'CustomHuddleProvider',
      ChannelShape: 'Conversation',
      SourceChannelKind: undefined,
      Capabilities: ResolveThreadCapabilities(
        makeBaseThread({ ChannelTypeID: 'ch-custom-chat', ChannelDriverClass: 'CustomHuddleProvider' }),
        [customChatType],
      ),
    });
    const chatComposer = new MJInboxComposerController({
      Thread: chatThread,
      ChannelTypes: [customChatType],
      Governance: sample.Governance,
      AlwaysShowEmailComposer: false,
      OnToggleExpanded: vi.fn(),
    });
    chatComposer.Mount(chatHost);

    try {
      expect(chatHost.querySelector('[data-testid="inbox-composer-collapsed-bar"]')).toBeNull();
      expect(chatHost.querySelector('[data-testid="inbox-chat-composer-header"]')).toBeNull();
      expect(chatHost.querySelector('[data-testid="inbox-composer-textarea"]')).not.toBeNull();
      const actionsBar = chatHost.querySelector('.mj-inbox-chat-composer-actions');
      expect(actionsBar?.querySelector('[data-testid="inbox-composer-expand-btn"]')).not.toBeNull();
    } finally {
      chatComposer.Destroy();
      chatHost.remove();
    }
  });

  it('6. shows Teams-style upper-right quick reactions on ALL messages (past & latest) and NEVER renders empty Actions trigger', () => {
    const customChatType = makeCustomChatChannelType();
    const pastMsg: InboxMessageModel = {
      ...makeBaseThread().Messages[0]!,
      ID: 'msg-huddle-past',
      BodyPlainText: 'Earlier huddle update.',
      BodyHTML: '<p>Earlier huddle update.</p>',
      SentOrReceivedAt: '2026-12-28T14:00:00.000Z',
      Attachments: [],
    };
    const latestMsg: InboxMessageModel = {
      ...pastMsg,
      ID: 'msg-huddle-latest',
      BodyPlainText: 'Latest huddle follow-up.',
      BodyHTML: '<p>Latest huddle follow-up.</p>',
      SentOrReceivedAt: '2026-12-28T14:15:00.000Z',
    };
    const huddleThread = makeBaseThread({
      ID: 'thr-huddle-reactions',
      ChannelTypeID: 'ch-custom-chat',
      ChannelDisplayName: 'Federation Huddle',
      ChannelDriverClass: 'CustomHuddleProvider',
      ChannelShape: 'Conversation',
      SourceChannelKind: undefined,
      MessageCount: 2,
      Messages: [pastMsg, latestMsg],
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({
      Thread: huddleThread,
      ChannelTypes: [customChatType],
      MessageActionOffers: [],
      OnExecuteMessageAction: vi.fn(),
      OnListMessageActions: vi.fn(async () => ({ Success: true, ThreadID: huddleThread.ID, Offers: [] })),
    });
    ctrl.Mount(host);

    try {
      // Quick reactions MUST appear on BOTH past AND latest messages using provider palette!
      const pastPill = host.querySelector('[data-testid="inbox-msg-quick-react-msg-huddle-past"]');
      const latestPill = host.querySelector('[data-testid="inbox-msg-quick-react-msg-huddle-latest"]');
      expect(pastPill).not.toBeNull();
      expect(latestPill).not.toBeNull();
      expect(pastPill!.textContent).toContain('🚀');
      expect(pastPill!.textContent).toContain('👏');
      expect(latestPill!.textContent).toContain('🚀');

      // ZERO empty Actions buttons anywhere when offers.length === 0!
      expect(host.querySelector('[data-testid="inbox-msg-actions-trigger-msg-huddle-past"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-msg-actions-trigger-msg-huddle-latest"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('7. preserves authoritative Inbox unread badge & tooltip when viewing Needs Reply, hides 0 unread badge, and applies optimistic mutations cleanly', () => {
    const sample = makeSampleWorkspaceData();
    const data: InboxWorkspaceData = {
      ...sample,
      ViewCounts: {
        Inbox: 50,
        InboxUnread: 6,
        NeedsReply: 7,
        Starred: 4,
        Snoozed: 2,
        Archive: 120,
        Sent: 33,
        Attachments: 9,
      },
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({ Data: data });
    ctrl.Mount(host);

    try {
      // Simulate switching to Needs Reply where workspace Threads slice only holds 1 Needs Reply thread
      ctrl.UpdateData({
        ...data,
        Threads: [data.Threads[0]!],
      });
      const inboxNavBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-view-inbox"]');
      const inboxCountEl = inboxNavBtn?.querySelector<HTMLElement>('.mj-inbox-rail-count');
      expect(inboxCountEl?.textContent).toBe('6');
      expect(inboxCountEl?.dataset['emphasis']).toBe('unread');
      expect(inboxNavBtn?.title).toBe('6 unread · 50 total');
      expect(host.querySelector('[data-testid="inbox-view-archive"] .mj-inbox-rail-count')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-view-sent"] .mj-inbox-rail-count')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-view-attachments"] .mj-inbox-rail-count')).toBeNull();

      // When InboxUnread drops to 0, hide the Inbox left-rail badge completely while preserving tooltip
      ctrl.UpdateData({
        ...data,
        ViewCounts: { ...data.ViewCounts!, InboxUnread: 0 },
      });
      const inboxZeroBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-view-inbox"]');
      expect(inboxZeroBtn?.querySelector('.mj-inbox-rail-count')).toBeNull();
      expect(inboxZeroBtn?.title).toBe('0 unread · 50 total');

      const prevThread = { ...data.Threads[0]!, Status: 'Open' as const, IsRead: false, IsStarred: false };
      const archivedThread = { ...prevThread, Status: 'Archived' as const };
      const updated = ApplyThreadMutationToViewCounts(
        data.ViewCounts!,
        prevThread,
        archivedThread,
      );
      expect(updated.Inbox).toBe(49);
      expect(updated.InboxUnread).toBe(5);
      expect(updated.Archive).toBe(121);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('8. triggers seamless infinite scroll via IntersectionObserver sentinel and shows spinner when outrunning prefetch', () => {
    const origIO = globalThis.IntersectionObserver;
    let observerCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
    class MockIntersectionObserver {
      public readonly observe = vi.fn();
      public readonly disconnect = vi.fn();
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        observerCallback = cb;
      }
    }
    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

    const loadMoreSpy = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadListController({
      Threads: [makeBaseThread()],
      TotalCount: 50,
      ActiveView: 'inbox',
      SelectedThreadID: 'thr-w3-1',
      UnreadOnly: false,
      Density: 'comfortable',
      IsLoadingMoreThreads: false,
      OnLoadMoreThreads: loadMoreSpy,
    });
    ctrl.Mount(host);

    try {
      expect(host.querySelector('[data-testid="inbox-scroll-sentinel"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-load-more-threads-btn"]')).toBeNull();
      observerCallback?.([{ isIntersecting: true }]);
      expect(loadMoreSpy).toHaveBeenCalledTimes(1);

      // When user outruns prefetch, subtle loading spinner appears
      ctrl.Update({ IsLoadingMoreThreads: true });
      expect(host.querySelector('[data-testid="inbox-loading-more-spinner"]')).not.toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('9. renders Teams channel icon, 1:1 DM other-participant avatar, and 2/3/4-quadrant composite group avatars', async () => {
    const resolveAvatar = vi.fn(async (_acc: string, id: string) => `data:image/jpeg;base64,${btoa(id)}`);
    const teamsBase = {
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation' as const,
      SourceChannelKind: 'Teams' as const,
    };

    // Channel icon URL
    const chIconThread = makeBaseThread({
      ...teamsBase,
      ChannelIconUrl: 'https://cdn.icf.example/channel-icon.png',
    });
    const chEl = BuildThreadAvatarElement(document, chIconThread, resolveAvatar, { Size: 'list' });
    expect(chEl.dataset['testid']).toBe('inbox-thread-channel-icon-avatar');
    expect(chEl.querySelector('img')?.getAttribute('src')).toBe('https://cdn.icf.example/channel-icon.png');

    // 1:1 DM renders OTHER participant's photo (not self!)
    const dmThread = makeBaseThread({
      ...teamsBase,
      Messages: [],
      Participants: [
        { Name: 'Claire Moreau', Address: 'claire@cheese-federation.example', IsExternal: false, IsSelf: true },
        { Name: 'Jean-Luc Picard', Address: 'jeanluc@cheese-federation.example', IsExternal: false },
      ],
    });
    const dmEl = BuildThreadAvatarElement(document, dmThread, resolveAvatar, {
      CurrentUserAddresses: ['claire@cheese-federation.example'],
      Size: 'list',
    });
    expect(dmEl.dataset['testid']).toBe('inbox-dm-avatar');
    expect(dmEl.dataset['avatarMode']).toBe('dm-photo');
    await flushMicrotasks();
    expect(resolveAvatar).toHaveBeenCalledWith('acc-w3-mail', 'jeanluc@cheese-federation.example');

    // 3-person group chat -> 3-quadrant composite avatar
    const grp3 = makeBaseThread({
      ...teamsBase,
      Messages: [],
      Participants: [
        { Name: 'Claire Moreau', Address: 'claire@cheese-federation.example', IsExternal: false, IsSelf: true },
        { Name: 'Elena Rossi', Address: 'elena@cheese-federation.example', IsExternal: false },
        { Name: 'Marco Bellini', Address: 'marco@cheese-federation.example', IsExternal: false },
        { Name: 'Astrid Lindqvist', Address: 'astrid@cheese-federation.example', IsExternal: false },
      ],
    });
    const grp3El = BuildThreadAvatarElement(document, grp3, resolveAvatar, { Size: 'list' });
    expect(grp3El.dataset['testid']).toBe('inbox-composite-avatar');
    expect(grp3El.dataset['count']).toBe('3');
    expect(grp3El.querySelectorAll('.mj-inbox-composite-avatar-cell')).toHaveLength(3);

    // 5-person group chat -> 4-quadrant composite avatar (first 4 non-self peers)
    const grp5 = makeBaseThread({
      ...teamsBase,
      Participants: [
        ...grp3.Participants,
        { Name: 'Henri Laurent', Address: 'henri@cheese-federation.example', IsExternal: false },
        { Name: 'Sofia Alvarez', Address: 'sofia@cheese-federation.example', IsExternal: false },
      ],
    });
    const grp5El = BuildThreadAvatarElement(document, grp5, resolveAvatar, { Size: 'list' });
    expect(grp5El.dataset['testid']).toBe('inbox-composite-avatar');
    expect(grp5El.dataset['count']).toBe('4');
    expect(grp5El.querySelectorAll('.mj-inbox-composite-avatar-cell')).toHaveLength(4);
  });

  it('10. preserves full bottom border on Queued/Draft/Not-Sent cards when they are the last card in .mj-inbox-turns', () => {
    const css = readFileSync(resolve(process.cwd(), 'styles/inbox-widgets.css'), 'utf8');
    expect(css).toContain(
      '.mj-inbox-turns > :last-child:not(.mj-inbox-msg-card-pending):not(.mj-inbox-msg-card-not-sent):not(.mj-inbox-msg-card-draft):not(.mj-inbox-msg-card-approval)',
    );
    // Smoke Fix #3 + Astra M11/L3: scope assertions to the exact chat hover pill rules
    const chatHoverPillBlock = css.match(/\.mj-inbox-chat-hover-pill\s*\{[^}]*\}/)?.[0] ?? '';
    expect(chatHoverPillBlock).toContain('top: -26px;');
    expect(chatHoverPillBlock).toContain('left: 4px;');
    const selfChatHoverPillBlock =
      css.match(/\.mj-inbox-chat-row\[data-self='true'\]\s+\.mj-inbox-chat-hover-pill\s*\{[^}]*\}/)?.[0] ?? '';
    expect(selfChatHoverPillBlock).toContain('right: 4px;');
    const reactGroupBlock = css.match(/\.mj-inbox-chat-hover-react-group\s*\{[^}]*\}/)?.[0] ?? '';
    expect(reactGroupBlock).toContain('pointer-events: inherit;');
    const pickerBlock =
      css.match(/\.mj-inbox-chat-hover-pill\s+\.mj-inbox-quick-react-picker\s*\{[^}]*\}/)?.[0] ?? '';
    expect(pickerBlock).toContain('pointer-events: inherit;');
    expect(css).toContain('.mj-inbox-chat-bubble:hover ~ .mj-inbox-chat-hover-pill');
    expect(css).toContain('.mj-inbox-chat-hover-pill:hover');
    expect(css).not.toContain('.mj-inbox-chat-row:hover .mj-inbox-chat-hover-pill');
    expect(css).toContain('.mj-inbox-header-popover--align-left');
    expect(css).toContain(".mj-inbox-reader-pane[data-reading-width='focused'] .mj-inbox-reader-inner");
    expect(css).toContain('max-width: 860px;');
    expect(css).toContain(".mj-inbox-snippet-speaker[data-self='true']");
  });

  it('11. supports ReadingPaneWidth (full default vs focused 860px) and metadata-driven BumpOnOwnReply (chat-only default vs always/never)', () => {
    const prefs = NormalizeInboxLayoutPrefs({});
    expect(prefs.ReadingPaneWidth).toBe('full');
    expect(prefs.BumpOnOwnReply).toBe('chat-only');

    const customChatType = makeCustomChatChannelType();
    // Email thread received at 10:00, replied by user at 14:00 (LastInboundAt 10:00, LastActivityAt 14:00)
    const repliedEmail = makeBaseThread({
      ID: 'thr-email-replied',
      LastInboundAt: '2026-12-28T10:00:00.000Z',
      LastActivityAt: '2026-12-28T14:00:00.000Z',
    });
    // Newer incoming email received at 12:00
    const newerEmail = makeBaseThread({
      ID: 'thr-email-newer',
      LastInboundAt: '2026-12-28T12:00:00.000Z',
      LastActivityAt: '2026-12-28T12:00:00.000Z',
    });
    // Chat-stream thread received at 09:00, replied by user at 15:00
    const repliedChat = makeBaseThread({
      ID: 'thr-chat-replied',
      ChannelTypeID: 'ch-custom-chat',
      ChannelDriverClass: 'CustomHuddleProvider',
      ChannelShape: 'Conversation',
      SourceChannelKind: undefined,
      LastInboundAt: '2026-12-28T09:00:00.000Z',
      LastActivityAt: '2026-12-28T15:00:00.000Z',
    });

    const streamState = {
      ActiveView: 'inbox' as const,
      ActiveUserViewID: null,
      ActiveUserViewIsCustom: false,
      ChannelTypeID: null,
      AccountID: null,
      UnreadOnly: false,
      Density: 'comfortable' as const,
      SelectedThreadID: null,
      BusyChatCollapseThreshold: 12,
    };

    // chat-only (default): chat reply (15:00) bumps above newer email (12:00), which stays above replied email (inbound 10:00)!
    const chatOnlyOrder = SelectVisibleThreads([repliedEmail, newerEmail, repliedChat], streamState, {
      BumpOnOwnReply: 'chat-only',
      ChannelTypes: [customChatType],
    }).map((t) => t.ID);
    expect(chatOnlyOrder).toEqual(['thr-chat-replied', 'thr-email-newer', 'thr-email-replied']);

    // always: chat (15:00) -> replied email (14:00) -> newer email (12:00)
    const alwaysOrder = SelectVisibleThreads([repliedEmail, newerEmail, repliedChat], streamState, {
      BumpOnOwnReply: 'always',
      ChannelTypes: [customChatType],
    }).map((t) => t.ID);
    expect(alwaysOrder).toEqual(['thr-chat-replied', 'thr-email-replied', 'thr-email-newer']);

    // never: purely by LastInboundAt: newer email (12:00) -> replied email (10:00) -> replied chat (09:00)
    const neverOrder = SelectVisibleThreads([repliedEmail, newerEmail, repliedChat], streamState, {
      BumpOnOwnReply: 'never',
      ChannelTypes: [customChatType],
    }).map((t) => t.ID);
    expect(neverOrder).toEqual(['thr-email-newer', 'thr-email-replied', 'thr-chat-replied']);

    // ReadingPaneWidth updates readerPane dataset cleanly via Settings
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({ Data: makeSampleWorkspaceData() });
    ctrl.Mount(host);
    try {
      const readerPane = host.querySelector<HTMLElement>('.mj-inbox-reader-pane')!;
      expect(readerPane.dataset['readingWidth']).toBe('full');
      ctrl.UpdateLayoutPrefs({ ReadingPaneWidth: 'focused' });
      expect(readerPane.dataset['readingWidth']).toBe('focused');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('12. never renders "(Sender loading...)" or "(L" avatar initials for Automatic reply / missing-sender threads and strips punctuation in ExtractInitials', () => {
    expect(ExtractInitials('Elena Rossi')).toBe('ER');
    expect(ExtractInitials('(Sender loading...)')).toBe('SL');
    expect(ExtractInitials('(Automatic Reply)')).toBe('AR');
    expect(ExtractInitials('"Acme" (Support)')).toBe('AS');
    expect(ExtractInitials('---')).toBe('?');

    expect(ResolveFallbackThreadSenderLabel('Automatic reply: Out of office this week')).toBe('Automatic Reply');
    expect(ResolveFallbackThreadSenderLabel('RE: Automatic reply: Out of office this week')).toBe('Automatic Reply');
    expect(ResolveFallbackThreadSenderLabel('[EXT] Out of Office - Vacation')).toBe('Automatic Reply');
    expect(ResolveFallbackThreadSenderLabel('Undeliverable: Quarterly Report')).toBe('System Notification');
    expect(ResolveFallbackThreadSenderLabel('Quarterly Report')).toBe('Unknown sender');

    expect(
      ResolveThreadDisplaySenderName('(Sender loading...)', '', 'Automatic reply: Q4 Planning'),
    ).toBe('Automatic Reply');
    expect(ResolveThreadDisplaySenderName('', '', 'Random Subject')).toBe('Unknown sender');
    expect(ResolveThreadDisplaySenderName('(Sender loading...)', 'ooo@partner.org', 'Automatic reply: Hi')).toBe(
      'ooo@partner.org',
    );
    expect(
      ResolveThreadDisplaySenderName('', '11111111-1111-4111-8111-111111111111', 'Teams Thread'),
    ).toBe('Unknown sender');
    expect(IsFallbackSenderName('(Sender loading...)')).toBe(true);
    expect(IsFallbackSenderName('Automatic Reply')).toBe(true);
    expect(IsFallbackSenderName('Unknown sender')).toBe(true);
    expect(IsFallbackSenderName('Elena Rossi')).toBe(false);

    const autoReplyThread = makeBaseThread({
      ID: 'thr-auto-reply',
      Subject: 'Automatic reply: Q4 Board Meeting',
      SenderName: '(Sender loading...)',
      SenderAddress: '',
      Participants: [],
      Messages: [],
    });
    const avatarEl = BuildThreadAvatarElement(document, autoReplyThread, undefined, { Size: 'list' });
    expect(avatarEl.textContent?.trim()).toBe('');
    expect(avatarEl.dataset['fallbackSender']).toBe('auto-reply');
    expect(avatarEl.querySelector('i.fa-reply')).not.toBeNull();

    const unknownThread = makeBaseThread({
      ID: 'thr-unknown-sender',
      Subject: 'Mystery Notice',
      SenderName: '',
      SenderAddress: '',
      Participants: [],
      Messages: [],
    });
    const unknownAvatar = BuildThreadAvatarElement(document, unknownThread, undefined, { Size: 'list' });
    expect(unknownAvatar.dataset['fallbackSender']).toBe('unknown');
    expect(unknownAvatar.querySelector('i.fa-user')).not.toBeNull();

    // Thread list controller also sanitizes any legacy "(Sender loading...)" sender string on render
    const listHost = document.createElement('div');
    document.body.appendChild(listHost);
    const listCtrl = new MJInboxThreadListController({
      Threads: [autoReplyThread, unknownThread],
      TotalCount: 2,
      ActiveView: 'inbox',
      SelectedThreadID: null,
      UnreadOnly: false,
      Density: 'comfortable',
      ChannelTypes: [],
    });
    listCtrl.Mount(listHost);
    try {
      const senderTexts = Array.from(listHost.querySelectorAll('.mj-inbox-thread-sender')).map((e) =>
        e.textContent?.trim(),
      );
      expect(senderTexts).toContain('Automatic Reply');
      expect(senderTexts).toContain('Unknown sender');
      expect(listHost.textContent).not.toContain('(Sender loading...)');
      expect(listHost.textContent).not.toContain('(L');
    } finally {
      listCtrl.Destroy();
      listHost.remove();
    }

    // ApplyNavigationState to Notifications channel from Starred + HasAttachmentsOnly resets to a notification-compatible stream
    const wsHost = document.createElement('div');
    document.body.appendChild(wsHost);
    const wsCtrl = new MJInboxWorkspaceController({ Data: makeSampleWorkspaceData() });
    wsCtrl.Mount(wsHost);
    try {
      wsCtrl.ApplyNavigationState({ View: 'starred' });
      wsCtrl.ApplyNavigationState({ ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID });
      const st = wsCtrl.GetStreamState();
      expect(st.ChannelTypeID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);
      expect(st.ActiveView).toBe('inbox');
      expect(st.HasAttachmentsOnly).toBe(false);

      // Switching explicitly to an account while Notifications is open MUST release Notifications and apply the account (Opus M5)
      wsCtrl.ApplyNavigationState({ AccountID: 'acc-w3-mail' });
      const afterAccount = wsCtrl.GetStreamState();
      expect(afterAccount.ChannelTypeID).toBeNull();
      expect(afterAccount.AccountID).toBe('acc-w3-mail');
    } finally {
      wsCtrl.Destroy();
      wsHost.remove();
    }
  });
});
