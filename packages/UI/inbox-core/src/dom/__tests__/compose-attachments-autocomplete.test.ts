import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  FormatAttachmentFileSize,
  RankAndMergeRecipientCandidates,
  ResolveAccountCapabilities,
  ResolveChannelCapabilities,
  ResolveDefaultComposeAccount,
  ResolveAttachmentFileTone,
  SanitizeOutboundAttachmentFileName,
  ValidateClientOutboundAttachment,
  ValidateOutboundAttachmentMimeType,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxRecipientCandidate,
  type InboxThreadModel,
} from '../../index.js';
import {
  MJInboxComposeModalController,
  MJInboxComposerController,
  MJInboxWorkspaceController,
} from '../index.js';

function makeGovernance(overrides?: Partial<InboxEffectiveGovernanceState['EffectivePolicy']>): InboxEffectiveGovernanceState {
  return {
    EffectivePolicy: {
      ...CreateFailClosedGovernancePolicy(),
      InternalDomains: ['cheese-federation.org'],
      UndoWindowSeconds: 10,
      RequireExternalSendConfirm: false,
      ...overrides,
    },
    LockedByTier: {},
    AppliedPolicyIDs: ['pol-1'],
  };
}

function makeChannelTypes(): InboxChannelTypeModel[] {
  return [
    {
      ID: 'ch-outlook',
      Name: 'Outlook',
      DisplayName: 'Outlook Mail',
      DriverClass: 'OutlookGraph',
      Category: 'FirstParty',
      AuthMode: 'OAuth',
      Icon: 'fa-solid fa-envelope',
      IsActive: true,
      Capabilities: {
        Shape: 'Mail',
        ConversationModel: 'email-threaded',
        SupportedReplyModes: ['reply', 'reply-all', 'forward'],
        SupportsRecipientEditing: true,
        SupportsSubjectEditing: true,
        SupportsRichHtml: true,
        SupportsThreads: true,
        SupportsAttachments: true,
        SupportsOutboundAttachments: true,
        MaxAttachmentSizeBytes: 3 * 1024 * 1024,
        MaxAttachmentCount: 3,
        ReadStateMode: 'Bidirectional',
        CachePolicy: 'EncryptedBodyCache',
        ExternalAudienceAware: true,
      },
    },
    {
      ID: 'ch-teams',
      Name: 'Teams',
      DisplayName: 'Microsoft Teams',
      DriverClass: 'TeamsDelegatedChat',
      Category: 'FirstParty',
      AuthMode: 'OAuth',
      Icon: 'fa-solid fa-comments',
      IsActive: true,
      Capabilities: {
        Shape: 'Conversation',
        ConversationModel: 'chat-stream',
        SupportedReplyModes: ['reply'],
        SupportsRecipientEditing: false,
        SupportsSubjectEditing: false,
        SupportsRichHtml: true,
        SupportsThreads: true,
        SupportsAttachments: false,
        SupportsOutboundAttachments: false,
        ReadStateMode: 'Bidirectional',
        CachePolicy: 'EncryptedBodyCache',
        ExternalAudienceAware: true,
      },
    },
  ];
}

function makeAccounts(): InboxAccountModel[] {
  return [
    {
      ID: 'acct-teams',
      ChannelTypeID: 'ch-teams',
      ChannelTypeName: 'Microsoft Teams',
      DriverClass: 'TeamsDelegatedChat',
      Category: 'FirstParty',
      DisplayLabel: 'Claire Dubois — Teams',
      AddressOrHandle: 'claire.dubois@cheese-federation.org',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
    },
    {
      ID: 'acct-outlook',
      ChannelTypeID: 'ch-outlook',
      ChannelTypeName: 'Outlook Mail',
      DriverClass: 'OutlookGraph',
      Category: 'FirstParty',
      DisplayLabel: 'Claire Dubois — Outlook',
      AddressOrHandle: 'claire.dubois@cheese-federation.org',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
    },
  ];
}

function makeEmailThread(): InboxThreadModel {
  return {
    ID: 'thr-email-1',
    AccountID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook Mail',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Subject: 'ICF Annual Cheese Tasting Brief',
    Snippet: 'Please send over the tasting sheet.',
    SenderName: 'Jean-Luc Moreau',
    SenderAddress: 'jeanluc.moreau@cheese-federation.org',
    Participants: [
      {
        Name: 'Jean-Luc Moreau',
        Address: 'jeanluc.moreau@cheese-federation.org',
        Role: 'To',
        IsExternal: false,
      },
    ],
    LastActivityAt: '2026-12-28T10:00:00.000Z',
    Status: 'Open',
    IsRead: true,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    MessageCount: 1,
    IsHydrated: true,
    Messages: [
      {
        ID: 'msg-email-1',
        ThreadID: 'thr-email-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Jean-Luc Moreau',
        SenderAddress: 'jeanluc.moreau@cheese-federation.org',
        Recipients: [
          {
            Name: 'Claire Dubois',
            Address: 'claire.dubois@cheese-federation.org',
            Role: 'To',
            IsExternal: false,
          },
        ],
        Subject: 'ICF Annual Cheese Tasting Brief',
        BodyPlainText: 'Please send over the tasting sheet.',
        SentOrReceivedAt: '2026-12-28T10:00:00.000Z',
        IsExternalAudience: false,
      },
    ],
    HasSentMessage: false,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    EntityLinks: [],
    Tags: [],
    Capabilities: makeChannelTypes()[0]!.Capabilities,
  };
}

function createFakeFileList(files: File[]): FileList {
  const obj: Record<string | number, unknown> = {
    length: files.length,
    item: (idx: number) => files[idx] ?? null,
    [Symbol.iterator]: function* () {
      for (const f of files) yield f;
    },
  };
  files.forEach((f, idx) => {
    obj[idx] = f;
  });
  return obj as unknown as FileList;
}

describe('Outbound Attachments, Compose Provider Selector & Smart Recipient Autocomplete (L0 + L1)', () => {
  it('L0: strictly sanitizes attachment filenames, MIME types, sizes, counts, and file tones', () => {
    expect(SanitizeOutboundAttachmentFileName('../etc/passwd').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('folder/report.pdf').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('bad\\path.pdf').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('evil\r\n.pdf').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('payload.exe').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('script.ps1').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('.hidden').Ok).toBe(false);
    expect(SanitizeOutboundAttachmentFileName('Q4-Tasting-Budget.pdf')).toEqual({
      Ok: true,
      FileName: 'Q4-Tasting-Budget.pdf',
    });

    expect(ValidateOutboundAttachmentMimeType('text/plain\r\nBcc: evil@x.example').Ok).toBe(false);
    expect(ValidateOutboundAttachmentMimeType('application/x-msdownload').Ok).toBe(false);
    expect(ValidateOutboundAttachmentMimeType('text/plain; charset=utf-8')).toEqual({
      Ok: true,
      ContentType: 'text/plain',
    });

    const oversized = ValidateClientOutboundAttachment(
      { FileName: 'huge.pdf', ContentType: 'application/pdf', SizeBytes: 4 * 1024 * 1024 },
      [],
      { MaxAttachmentSizeBytes: 3 * 1024 * 1024, MaxAttachmentCount: 5 },
    );
    expect(oversized.Valid).toBe(false);

    const overCount = ValidateClientOutboundAttachment(
      { FileName: 'third.pdf', ContentType: 'application/pdf', SizeBytes: 500 },
      [{ SizeBytes: 100 }, { SizeBytes: 100 }],
      { MaxAttachmentSizeBytes: 3 * 1024 * 1024, MaxAttachmentCount: 2 },
    );
    expect(overCount.Valid).toBe(false);

    expect(FormatAttachmentFileSize(420)).toBe('420 B');
    expect(FormatAttachmentFileSize(18_432)).toBe('18 KB');
    expect(FormatAttachmentFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(ResolveAttachmentFileTone('tasting.pdf', 'application/pdf').Tone).toBe('pdf');
    expect(ResolveAttachmentFileTone('roster.xlsx', '').Tone).toBe('xls');
  });

  it('L0: resolves outbound attachment capabilities, smart default compose account, and ranked recipient candidates', () => {
    const channelTypes = makeChannelTypes();
    const accounts = makeAccounts();

    const outlookCaps = ResolveAccountCapabilities(accounts[1], channelTypes);
    expect(outlookCaps.SupportsOutboundAttachments).toBe(true);
    expect(outlookCaps.MaxAttachmentCount).toBe(3);

    const teamsCaps = ResolveAccountCapabilities(accounts[0], channelTypes);
    expect(teamsCaps.SupportsOutboundAttachments).toBe(false);
    expect(teamsCaps.ConversationModel).toBe('chat-stream');

    // Unified view (no active filter) prefers healthy personal email account over chat account
    expect(ResolveDefaultComposeAccount(accounts, channelTypes)?.ID).toBe('acct-outlook');
    // Filtering by Teams channel defaults Compose directly to the Teams account
    expect(
      ResolveDefaultComposeAccount(accounts, channelTypes, { ActiveChannelTypeID: 'ch-teams' })?.ID,
    ).toBe('acct-teams');

    const legacyMail = ResolveChannelCapabilities({ Shape: 'Mail', SupportsAttachments: true });
    expect(legacyMail.SupportsOutboundAttachments).toBe(true);

    const ranked = RankAndMergeRecipientCandidates(
      [
        {
          ID: 'dir-1',
          Name: 'Sophie Laurent',
          Address: 'sophie.laurent@cheese-federation.org',
          Organization: 'ICF Standards',
          IsExternal: false,
          Source: 'Directory',
        },
        {
          ID: 'dir-2',
          Name: 'sophie.moreau@cheese-federation.org',
          Address: 'sophie.moreau@cheese-federation.org',
          IsExternal: false,
          Source: 'Directory',
        },
      ],
      [
        {
          ID: 'rec-2',
          Name: 'Sophie Moreau',
          Address: 'sophie.moreau@cheese-federation.org',
          IsExternal: false,
          Source: 'Recent',
          Frequency: 8,
          LastInteractionAt: new Date().toISOString(),
        },
      ],
      'sophie',
      [],
      5,
    );
    expect(ranked).toHaveLength(2);
    expect(ranked[0]!.Address).toBe('sophie.moreau@cheese-federation.org');
    expect(ranked[0]!.Source).toBe('Recent');
    expect(ranked[0]!.Name).toBe('Sophie Moreau');
  });

  it('L1 Compose Modal: smart From selector adapts dynamic fields, supports drag-drop + validation, and keyboard-navigable scoped autocomplete', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const channelTypes = makeChannelTypes();
    const accounts = makeAccounts();
    const searchSpy = vi.fn(
      async (query: string, accountID?: string | null): Promise<InboxRecipientCandidate[]> => [
        {
          ID: 'cand-recent-1',
          Name: 'Henri Beaumont',
          Address: 'henri.beaumont@cheese-federation.org',
          Organization: 'ICF Logistics',
          IsExternal: false,
          Source: 'Recent',
          Frequency: 12,
          LastInteractionAt: new Date().toISOString(),
        },
        {
          ID: 'cand-dir-2',
          Name: `Helene (${accountID ?? 'none'})`,
          Address: 'helene.girard@cheese-federation.org',
          Organization: 'ICF Directory',
          IsExternal: false,
          Source: 'Directory',
        },
      ].filter((c) => c.Name.toLowerCase().includes(query.toLowerCase()) || c.Address.includes(query.toLowerCase())),
    );
    const sendSpy = vi.fn().mockResolvedValue({ Success: true, OutboxState: 'Sent', MessageID: 'm-1' });

    const ctrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: accounts,
      ChannelTypes: channelTypes,
      RecipientCandidates: [],
      Governance: makeGovernance(),
      OnSearchRecipients: searchSpy,
      OnSendMessage: sendSpy,
    });
    ctrl.Mount(host);

    try {
      // Defaults to Outlook email account (even though Teams was first in the array)
      const select = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      expect(select.value).toBe('acct-outlook');
      expect(host.querySelector('[data-testid="inbox-compose-cc-bcc-row"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-subject"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-attach-btn"]')).not.toBeNull();

      // Type in To -> invokes OnSearchRecipients with selected AccountID -> renders avatar + source pills
      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput.value = 'he';
      toInput.dispatchEvent(new Event('input'));
      await vi.waitFor(() => {
        expect(searchSpy).toHaveBeenCalledWith('he', 'acct-outlook');
        expect(host.querySelector('[data-testid="inbox-compose-suggestions"]')).not.toBeNull();
      });
      const pills = host.querySelectorAll('.mj-inbox-suggest-source');
      expect(pills.length).toBeGreaterThanOrEqual(2);
      expect(pills[0]!.textContent).toBe('Recent');

      // Keyboard navigation: ArrowDown selects second option, Enter commits it as a recipient chip
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-compose-chip-to-helene.girard@cheese-federation.org"]')).not.toBeNull();

      // Freeform comma-entry adds another recipient
      const toInput2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput2.value = 'marc.valois@cheese-federation.org';
      toInput2.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-compose-chip-to-marc.valois@cheese-federation.org"]')).not.toBeNull();

      // Drag-and-drop file onto modal attaches crisp chip
      const modal = host.querySelector<HTMLElement>('.mj-inbox-compose-modal-shell')!;
      const validFile = new File(['ICF tasting notes'], 'tasting-notes.pdf', { type: 'application/pdf' });
      const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dropEvt, 'dataTransfer', {
        value: { files: createFakeFileList([validFile]), types: ['Files'] },
      });
      modal.dispatchEvent(dropEvt);
      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent).toContain('tasting-notes.pdf');
      });

      // Blocked executable file surfaces inline validation error (re-query modal after re-render)
      const modalAfterDrop = host.querySelector<HTMLElement>('.mj-inbox-compose-modal-shell')!;
      const exeFile = new File(['MZ'], 'malware.exe', { type: 'application/x-msdownload' });
      const badDrop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(badDrop, 'dataTransfer', {
        value: { files: createFakeFileList([exeFile]), types: ['Files'] },
      });
      modalAfterDrop.dispatchEvent(badDrop);
      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="inbox-compose-attachment-error"]')?.textContent).toContain('blocked');
      });

      // Switch From selector to Teams chat account -> dynamically hides Cc/Bcc, Subject, Attach button, and blocks Send while attachment remains
      const selectAfterDrop = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      selectAfterDrop.value = 'acct-teams';
      selectAfterDrop.dispatchEvent(new Event('change'));
      expect(host.querySelector('[data-testid="inbox-compose-cc-bcc-row"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-subject"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-attach-btn"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-error"]')?.textContent).toContain('does not support outbound file attachments');

      // Remove staged attachment -> chat compose can now send WITHOUT a subject!
      host.querySelector<HTMLButtonElement>('[data-testid^="inbox-compose-remove-att-"]')!.click();
      const bodyArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      bodyArea.value = 'Quick Teams ping from Compose!';
      bodyArea.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await vi.waitFor(() => {
        expect(sendSpy).toHaveBeenCalledTimes(1);
      });
      expect(sendSpy.mock.calls[0]![0].AccountID).toBe('acct-teams');
      expect(sendSpy.mock.calls[0]![0].Subject).toBe('');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('L1 Thread Reply Composer: supports paperclip attach, drag-drop, validation, recipient autocomplete, and Undo attachment restore without floating queued toast', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const channelTypes = makeChannelTypes();
    const accounts = makeAccounts();
    const thread = makeEmailThread();

    const sendReplySpy = vi.fn().mockResolvedValue({
      Success: true,
      ThreadID: thread.ID,
      MessageID: 'msg-reply-att-1',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    });
    const cancelSpy = vi.fn().mockResolvedValue(true);
    const searchSpy = vi.fn().mockResolvedValue([
      {
        ID: 'cand-icf-cc',
        Name: 'Camille Laurent',
        Address: 'camille.laurent@cheese-federation.org',
        Organization: 'ICF Board',
        IsExternal: false,
        Source: 'Recent' as const,
        Frequency: 9,
      },
    ]);

    const ws = new MJInboxWorkspaceController({
      Data: {
        Threads: [thread],
        TotalThreadCount: 1,
        ChannelTypes: channelTypes,
        Accounts: accounts,
        Rules: [],
        Governance: makeGovernance(),
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      },
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      CurrentUserAddress: 'claire.dubois@cheese-federation.org',
      Callbacks: {
        OnSendReply: sendReplySpy,
        OnCancelUndoOutbox: cancelSpy,
        OnSearchRecipients: searchSpy,
      },
    });
    ws.Mount(host);

    try {
      // Attach button visible on Outlook email reply composer
      expect(host.querySelector('[data-testid="inbox-composer-attach-btn"]')).not.toBeNull();

      // Reply To autocomplete works with keyboard Enter
      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-to-input"]')!;
      toInput.value = 'camille';
      toInput.dispatchEvent(new Event('input'));
      await vi.waitFor(() => {
        expect(searchSpy).toHaveBeenCalledWith('camille', 'acct-outlook');
        expect(host.querySelector('[data-testid="inbox-composer-suggestions-to"]')).not.toBeNull();
      });
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-composer-to-chip-camille.laurent@cheese-federation.org"]')).not.toBeNull();

      // Attach file via hidden input on Reply composer
      const fileInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-attachment-input"]')!;
      const csvFile = new File(['cheese,score\nBrie,98'], 'scores.csv', { type: 'text/csv' });
      Object.defineProperty(fileInput, 'files', {
        value: createFakeFileList([csvFile]),
        configurable: true,
      });
      fileInput.dispatchEvent(new Event('change'));
      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="inbox-composer-attachments"]')?.textContent).toContain('scores.csv');
      });

      // Send reply -> queues with attachment, NO floating Queued toast, inline Undo restores attachment!
      const bodyArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      bodyArea.value = 'Attached the final ICF tasting scores.';
      bodyArea.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await vi.waitFor(() => {
        expect(sendReplySpy).toHaveBeenCalledTimes(1);
      });
      expect(sendReplySpy.mock.calls[0]![0].Attachments).toHaveLength(1);
      expect(sendReplySpy.mock.calls[0]![0].Attachments[0].FileName).toBe('scores.csv');

      // Verify ZERO duplicate floating Queued toast, and inline Undo restores the exact attachment!
      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
      const inlineUndoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-reply-att-1"]')!;
      expect(inlineUndoBtn).not.toBeNull();
      inlineUndoBtn.click();
      await vi.waitFor(() => {
        expect(cancelSpy).toHaveBeenCalledWith('msg-reply-att-1');
        expect(host.querySelector('[data-testid="inbox-composer-attachments"]')?.textContent).toContain('scores.csv');
      });
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('L1 Thread Reply Composer: hides Attach button when provider declares SupportsOutboundAttachments=false', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const channelTypes = makeChannelTypes();
    const teamsThread: InboxThreadModel = {
      ...makeEmailThread(),
      ID: 'thr-teams-1',
      AccountID: 'acct-teams',
      ChannelTypeID: 'ch-teams',
      ChannelDisplayName: 'Microsoft Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      Capabilities: channelTypes[1]!.Capabilities,
    };

    const ctrl = new MJInboxComposerController({
      Thread: teamsThread,
      ChannelTypes: channelTypes,
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire.dubois@cheese-federation.org',
    });
    ctrl.Mount(host);

    try {
      expect(host.querySelector('[data-testid="inbox-composer-attach-btn"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-composer-attachment-input"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});
