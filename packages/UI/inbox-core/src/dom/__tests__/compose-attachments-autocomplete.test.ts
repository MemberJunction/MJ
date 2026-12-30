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
      expect(host.querySelector('[data-testid="inbox-compose-attachment-error"]')?.textContent).toContain('does not support outbound file attachments');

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

      // Verify ZERO duplicate floating Queued toast, inline Undo restores the exact attachment bytes,
      // and resending transmits identical ContentBase64 (L4)!
      const originalBytes = sendReplySpy.mock.calls[0]![0].Attachments[0].ContentBase64;
      expect(typeof originalBytes).toBe('string');
      expect(originalBytes.length).toBeGreaterThan(0);
      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
      const inlineUndoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-reply-att-1"]')!;
      expect(inlineUndoBtn).not.toBeNull();
      inlineUndoBtn.click();
      await vi.waitFor(() => {
        expect(cancelSpy).toHaveBeenCalledWith('msg-reply-att-1');
        expect(host.querySelector('[data-testid="inbox-composer-attachments"]')?.textContent).toContain('scores.csv');
      });
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await vi.waitFor(() => {
        expect(sendReplySpy).toHaveBeenCalledTimes(2);
      });
      expect(sendReplySpy.mock.calls[1]![0].Attachments[0].ContentBase64).toBe(originalBytes);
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

  it('Round 1 Astra regressions: Forward autocomplete (H1), Tab exact email (H3), Scroll-into-view (L5), H8 capability purity, L1 icon branding, L2 chat send leftmost', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const channelTypes = makeChannelTypes();
    const accounts = makeAccounts();
    const thread = makeEmailThread();

    // H1: Forward autocomplete replaces active token while preserving prior comma-separated recipients AND drops replaced addresses
    const bob: InboxRecipientCandidate = {
      ID: 'cand-bob',
      Name: 'Bob Affineur',
      Address: 'bob@cheese-federation.org',
      IsExternal: false,
      Source: 'Recent',
    };
    const joann: InboxRecipientCandidate = {
      ID: 'cand-joann',
      Name: 'Joann Comté',
      Address: 'joann@cheese-federation.org',
      IsExternal: false,
      Source: 'Directory',
    };
    const fwdCtrl = new MJInboxComposerController({
      Thread: thread,
      Governance: makeGovernance(),
      ChannelTypes: channelTypes,
      AlwaysShowEmailComposer: true,
      InitialMode: 'forward',
      RecipientCandidates: [bob, joann],
      CurrentUserAddress: 'claire.dubois@cheese-federation.org',
    });
    fwdCtrl.Mount(host);
    const fwdInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
    fwdInput.value = 'alice@cheese-federation.org, bo';
    fwdInput.dispatchEvent(new Event('input', { bubbles: true }));
    fwdInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(fwdCtrl.GetDraftSnapshot()?.To.map((p) => p.Address)).toEqual([
      'alice@cheese-federation.org',
      'bob@cheese-federation.org',
    ]);
    // Replacing alice with 'bo' keeps only Bob
    const fwdInput2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
    fwdInput2.value = 'bo';
    fwdInput2.dispatchEvent(new Event('input', { bubbles: true }));
    fwdInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(fwdCtrl.GetDraftSnapshot()?.To.map((p) => p.Address)).toEqual(['bob@cheese-federation.org']);
    // H1 (Round 2): Manually editing Forward input and re-rendering before change/submit preserves edited value!
    const liveFwd = () => host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
    liveFwd().value = 'alice@cheese-federation.org';
    liveFwd().dispatchEvent(new Event('input', { bubbles: true }));
    fwdCtrl.Render();
    expect(liveFwd().value).toBe('alice@cheese-federation.org');
    fwdCtrl.Destroy();

    // H3 + L5: Tab does NOT hijack an explicitly typed complete email (`ann@cheese-federation.org`) with `joann@...`,
    // and ArrowDown scrolls active option into view
    const scrollSpy = vi.fn();
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      const composeCtrl = new MJInboxComposeModalController({
        IsOpen: true,
        Accounts: accounts,
        ChannelTypes: channelTypes,
        RecipientCandidates: [joann, bob],
        Governance: makeGovernance(),
      });
      composeCtrl.Mount(host);
      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput.value = 'ann@cheese-federation.org';
      toInput.dispatchEvent(new Event('input', { bubbles: true }));
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      expect(composeCtrl.GetDraftSnapshot().To.map((r) => r.Address)).not.toContain('joann@cheese-federation.org');

      // ArrowDown triggers scrollIntoView on highlighted option (L5)
      toInput.value = 'cheese';
      toInput.dispatchEvent(new Event('input', { bubbles: true }));
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
      composeCtrl.Destroy();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }

    // H8 (including explicit ChannelShape='Mail' with zero capabilities objects): Email channel with driver name
    // containing "Slack" (`SlackMailBridge`) honors Mail shape over driver-name regex and submits recipients!
    const submitSpy = vi.fn().mockResolvedValue({ Success: true, OutboxState: 'Sent' as const });
    const bridgeThread: InboxThreadModel = {
      ...thread,
      Capabilities: undefined,
      ChannelDriverClass: 'SlackMailBridge',
    };
    const h8Ctrl = new MJInboxComposerController({
      Thread: bridgeThread,
      Governance: makeGovernance(),
      ChannelTypes: [],
      AlwaysShowEmailComposer: true,
      CurrentUserAddress: 'claire.dubois@cheese-federation.org',
      OnSendReply: submitSpy,
    });
    h8Ctrl.Mount(host);
    const bodyEl = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    bodyEl.value = 'Honoring email capabilities!';
    bodyEl.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await vi.waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    expect(submitSpy.mock.calls[0]![0].Recipients.length).toBeGreaterThan(0);
    h8Ctrl.Destroy();

    // L1: Gmail account in Compose From selector does NOT receive Outlook branding
    const gmailChannel: InboxChannelTypeModel = {
      ...channelTypes[0]!,
      ID: 'ch-gmail',
      Name: 'Gmail',
      DisplayName: 'Gmail',
      DriverClass: 'GmailOAuth',
      Icon: 'fa-solid fa-envelope',
    };
    const gmailAcct: InboxAccountModel = {
      ...accounts[1]!,
      ID: 'acct-gmail',
      ChannelTypeID: 'ch-gmail',
      ChannelTypeName: 'Gmail',
      DriverClass: 'GmailOAuth',
      DisplayLabel: 'Claire Gmail',
    };
    const l1Ctrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: [gmailAcct],
      ChannelTypes: [gmailChannel],
      RecipientCandidates: [],
      Governance: makeGovernance(),
    });
    l1Ctrl.Mount(host);
    const badgeHtml = host.querySelector('.mj-inbox-from-provider-badge')?.innerHTML ?? '';
    expect(badgeHtml.toLowerCase()).not.toContain('outlook');
    l1Ctrl.Destroy();

    // L2: Compact chat composer puts primary Send button LEFTMOST
    const chatThread: InboxThreadModel = {
      ...thread,
      ID: 'thr-chat-l2',
      AccountID: 'acct-teams',
      ChannelTypeID: 'ch-teams',
      ChannelShape: 'Conversation',
      ChannelDriverClass: 'TeamsDelegatedChat',
      Capabilities: { ...channelTypes[1]!.Capabilities, SupportsOutboundAttachments: true },
    };
    const l2Ctrl = new MJInboxComposerController({
      Thread: chatThread,
      Governance: makeGovernance(),
      ChannelTypes: channelTypes,
      OnToggleExpanded: vi.fn(),
    });
    l2Ctrl.Mount(host);
    const chatActionBtns = host.querySelectorAll('.mj-inbox-chat-composer-actions button');
    expect(chatActionBtns.length).toBeGreaterThanOrEqual(2);
    expect(chatActionBtns[0]!.getAttribute('data-testid')).toBe('inbox-composer-send-btn');
    l2Ctrl.Destroy();
    host.remove();
  });

  it('Round 1 Astra regressions: M1 SupportsNewConversation, M3 hidden Cc query cleared, M4 attachment limits revalidated, H2/M2 stale search races, H7 draft-gen reads, H4/H5/H6 Undo lifecycle', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const channelTypes = makeChannelTypes();
    const strictEmailCh: InboxChannelTypeModel = {
      ...channelTypes[0]!,
      ID: 'ch-strict',
      DisplayName: 'Strict Mail',
      Capabilities: {
        ...channelTypes[0]!.Capabilities,
        MaxAttachmentCount: 1,
      },
    };
    const replyOnlyTeamsCh: InboxChannelTypeModel = {
      ...channelTypes[1]!,
      Capabilities: {
        ...channelTypes[1]!.Capabilities,
        SupportsNewConversation: false,
      },
    };
    const collabChatCh: InboxChannelTypeModel = {
      ...channelTypes[1]!,
      ID: 'ch-collab',
      Name: 'MJ Collaboration',
      DisplayName: 'MJ Collaboration',
      DriverClass: 'MJCollaboration',
      Capabilities: {
        ...channelTypes[1]!.Capabilities,
        SupportsNewConversation: true,
      },
    };
    const accounts: InboxAccountModel[] = [
      { ...makeAccounts()[0]!, ID: 'acct-teams-ro', ChannelTypeID: 'ch-teams' },
      { ...makeAccounts()[1]!, ID: 'acct-outlook-3', ChannelTypeID: 'ch-outlook' },
      { ...makeAccounts()[1]!, ID: 'acct-strict-1', ChannelTypeID: 'ch-strict', DisplayLabel: 'Strict Mail (max 1)' },
      { ...makeAccounts()[0]!, ID: 'acct-collab', ChannelTypeID: 'ch-collab', DisplayLabel: 'ICF Collab' },
    ];

    // H2: Delayed remote search finishing after modal re-render MUST NOT desync keyboard state from visible DOM!
    let resolveDelayedSearch!: (rows: InboxRecipientCandidate[]) => void;
    const delayedSearchPromise = new Promise<InboxRecipientCandidate[]>((r) => {
      resolveDelayedSearch = r;
    });
    const sendSpy = vi.fn().mockResolvedValue({ Success: true, OutboxState: 'Sent' as const });
    const composeCtrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: accounts,
      ChannelTypes: [channelTypes[0]!, replyOnlyTeamsCh, strictEmailCh, collabChatCh],
      RecipientCandidates: [
        { ID: 'c-bob', Name: 'Bob Affineur', Address: 'bob@cheese-federation.org', IsExternal: false },
      ],
      Governance: makeGovernance(),
      OnSearchRecipients: () => delayedSearchPromise,
      OnSendMessage: sendSpy,
    });
    composeCtrl.Mount(host);

    // M1: reply-only Teams account is excluded from Compose From selector
    const options = Array.from(
      host.querySelectorAll<HTMLOptionElement>('[data-testid="inbox-compose-account-select"] option'),
    ).map((o) => o.value);
    expect(options).not.toContain('acct-teams-ro');
    expect(options).toContain('acct-outlook-3');
    expect(options).toContain('acct-collab');

    // Trigger search, then attach 2 files (which re-renders modal!), then resolve stale search -> Enter MUST pick Bob (visible), NOT Bobby (stale)!
    const toIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toIn.value = 'bo';
    toIn.dispatchEvent(new Event('input', { bubbles: true }));
    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-attachment-input"]')!;
    Object.defineProperty(fileInput, 'files', {
      value: createFakeFileList([
        new File(['a'], 'a.txt', { type: 'text/plain' }),
        new File(['b'], 'b.txt', { type: 'text/plain' }),
      ]),
    });
    fileInput.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(host.querySelectorAll('[data-testid^="inbox-compose-remove-att-"]').length).toBe(2);
    });
    resolveDelayedSearch([
      { ID: 'c-bobby', Name: 'Bobby Stale', Address: 'bobby@cheese-federation.org', IsExternal: false, Source: 'Recent', Frequency: 99 },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    const toInLive = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toInLive.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(composeCtrl.GetDraftSnapshot().To.map((r) => r.Address)).toEqual(['bob@cheese-federation.org']);

    // M4: switch from 3-max account to 1-max account with 2 files -> Send disabled & error shown!
    host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!.value = 'Subject';
    host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!.dispatchEvent(new Event('input'));
    host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!.value = 'Body';
    host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!.dispatchEvent(new Event('input'));

    const selectEl = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
    selectEl.value = 'acct-strict-1';
    selectEl.dispatchEvent(new Event('change'));
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.disabled).toBe(true);
    expect(host.querySelector('[data-testid="inbox-compose-attachment-error"]')?.textContent).toContain('allows up to 1');

    // M3: type incomplete Cc text, remove attachments, switch to chat account -> hidden Cc text MUST NOT block Send!
    host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-cc"]')!.value = 'incomplete-cc';
    host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-cc"]')!.dispatchEvent(new Event('input'));
    let rmBtn: HTMLButtonElement | null;
    while ((rmBtn = host.querySelector<HTMLButtonElement>('[data-testid^="inbox-compose-remove-att-"]'))) {
      rmBtn.click();
    }
    const selectEl2 = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
    selectEl2.value = 'acct-collab';
    selectEl2.dispatchEvent(new Event('change'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    composeCtrl.Destroy();

    // M2: Reply search results from Thread A MUST NOT bleed into Thread B after switching threads
    const threadA = makeEmailThread();
    const threadB: InboxThreadModel = {
      ...threadA,
      ID: 'thr-email-b',
      AccountID: 'acct-strict-1',
      Subject: 'Thread B',
    };
    let resolveThreadASearch!: (rows: InboxRecipientCandidate[]) => void;
    const replySearchSpy = vi.fn().mockImplementation((_q: string, acctId?: string | null) => {
      if (acctId === threadA.AccountID) {
        return new Promise<InboxRecipientCandidate[]>((r) => {
          resolveThreadASearch = r;
        });
      }
      return new Promise<InboxRecipientCandidate[]>(() => undefined);
    });
    const m2Ctrl = new MJInboxComposerController({
      Thread: threadA,
      Governance: makeGovernance(),
      ChannelTypes: channelTypes,
      AlwaysShowEmailComposer: true,
      OnSearchRecipients: replySearchSpy,
    });
    m2Ctrl.Mount(host);
    const rToA = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-to-input"]')!;
    rToA.value = 'he';
    rToA.dispatchEvent(new Event('input', { bubbles: true }));
    m2Ctrl.Update({ Thread: threadB });
    resolveThreadASearch([
      { ID: 'c-leak', Name: 'Leaked From A', Address: 'leak@cheese-federation.org', IsExternal: false },
    ]);
    await Promise.resolve();
    const rToB = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-to-input"]')!;
    rToB.value = 'he';
    rToB.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.querySelector('[data-testid="inbox-composer-suggest-to-c-leak"]')).toBeNull();
    m2Ctrl.Destroy();

    // H7: Pending attachment read counts as authored content (Force:false returns skipped-dirty)
    // and when Force:true restores an earlier draft, the stale file read MUST NOT mutate it!
    const origFileReader = globalThis.FileReader;
    let triggerDelayedReadLoad!: () => void;
    class DelayedMockFileReader {
      public result: string | ArrayBuffer | null = null;
      public error: DOMException | null = null;
      public onload: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;
      public onerror: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;
      public readAsDataURL(): void {
        triggerDelayedReadLoad = () => {
          this.result = 'data:text/plain;base64,bGF0ZS1maWxl';
          this.onload?.call(this as unknown as FileReader, {} as ProgressEvent<FileReader>);
        };
      }
    }
    globalThis.FileReader = DelayedMockFileReader as unknown as typeof FileReader;
    try {
      const h7Ctrl = new MJInboxComposerController({
        Thread: threadA,
        Governance: makeGovernance(),
        ChannelTypes: channelTypes,
        AlwaysShowEmailComposer: true,
        CurrentUserAddress: 'claire.dubois@cheese-federation.org',
      });
      h7Ctrl.Mount(host);
      const rFileIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-attachment-input"]')!;
      Object.defineProperty(rFileIn, 'files', {
        value: createFakeFileList([new File(['late'], 'late.txt', { type: 'text/plain' })]),
      });
      rFileIn.dispatchEvent(new Event('change'));
      // While read is pending, non-forced RestoreDraft must NOT clobber!
      const restoredDraft = {
        ...h7Ctrl.GetDraftSnapshot()!,
        BodyPlainText: 'Earlier undone reply body',
        Attachments: [],
      };
      expect(h7Ctrl.RestoreDraft(restoredDraft, { Force: false })).toBe('skipped-dirty');
      // Forced restore bumps draft generation so when delayed FileReader finishes, late.txt is discarded!
      expect(h7Ctrl.RestoreDraft(restoredDraft, { Force: true })).toBe('restored');
      triggerDelayedReadLoad();
      await Promise.resolve();
      await Promise.resolve();
      expect(h7Ctrl.GetDraftSnapshot()?.BodyPlainText).toBe('Earlier undone reply body');
      expect(h7Ctrl.GetDraftSnapshot()?.Attachments).toHaveLength(0);
      h7Ctrl.Destroy();
    } finally {
      globalThis.FileReader = origFileReader;
    }

    // H4: Without OnCancelUndoOutbox, inline Undo button is NOT rendered
    const wsNoCancel = new MJInboxWorkspaceController({
      Data: {
        Threads: [
          {
            ...threadA,
            Messages: [
              ...threadA.Messages,
              {
                ...threadA.Messages[0]!,
                ID: 'm-queued-nocancel',
                Direction: 'Outbound',
                OutboxState: 'Queued',
                OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
              },
            ],
          },
        ],
        TotalThreadCount: 1,
        ChannelTypes: channelTypes,
        Accounts: makeAccounts(),
        Rules: [],
        Governance: makeGovernance(),
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      },
      CurrentUserAddress: 'claire.dubois@cheese-federation.org',
    });
    wsNoCancel.Mount(host);
    expect(host.querySelector('[data-testid="inbox-queued-undo-m-queued-nocancel"]')).toBeNull();
    wsNoCancel.Destroy();

    // H5 + H6: Brand-new Compose message with new ThreadID immediately displays inline [Undo],
    // and failed Undo keeps deadline timer alive so OnOutboxWindowElapsed still executes!
    vi.useFakeTimers();
    try {
      const elapsedSpy = vi.fn().mockResolvedValue(null);
      const wsCompose = new MJInboxWorkspaceController({
        Data: {
          Threads: [threadA],
          TotalThreadCount: 1,
          ChannelTypes: channelTypes,
          Accounts: makeAccounts(),
          Rules: [],
          Governance: makeGovernance({ UndoWindowSeconds: 5 }),
          PromotionSinks: [],
          PromotionTargets: [],
          RecipientCandidates: [],
          TriagePromptOptions: [],
          DraftPromptOptions: [],
          SlotContributions: [],
        },
        CurrentUserAddress: 'claire.dubois@cheese-federation.org',
        Callbacks: {
          OnSendMessage: vi.fn().mockResolvedValue({
            Success: true,
            ThreadID: 'thr-brand-new-compose-1',
            MessageID: 'msg-brand-new-compose-1',
            OutboxState: 'Queued',
            OutboxSendsAt: new Date(Date.now() + 5_000).toISOString(),
          }),
          OnCancelUndoOutbox: vi.fn().mockResolvedValue(false),
          OnOutboxWindowElapsed: elapsedSpy,
        },
      });
      wsCompose.Mount(host);
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-btn"]')!.click();
      const cTo = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      cTo.value = 'henri@cheese-federation.org';
      cTo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const cSubj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      cSubj.value = 'New ICF Directive';
      cSubj.dispatchEvent(new Event('input'));
      const cBody = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      cBody.value = 'Please review before Friday.';
      cBody.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await vi.advanceTimersByTimeAsync(10);

      // H6: Newly queued Compose thread is immediately selected with visible inline [Undo] button,
      // AND survives a subsequent UpdateData() refresh that does not yet contain the new thread!
      const newUndoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-brand-new-compose-1"]');
      expect(newUndoBtn).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();

      wsCompose.UpdateData({
        Threads: [threadA],
        TotalThreadCount: 1,
        ChannelTypes: channelTypes,
        Accounts: makeAccounts(),
        Rules: [],
        Governance: makeGovernance({ UndoWindowSeconds: 5 }),
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      });
      // Also verify partially hydrated server refresh (thread ID present with Messages: []) STILL retains inline [Undo]!
      wsCompose.UpdateData({
        Threads: [
          {
            ...threadA,
            ID: 'thr-brand-new-compose-1',
            Subject: 'New ICF Directive',
            IsHydrated: false,
            Messages: [],
          },
          threadA,
        ],
        TotalThreadCount: 2,
        ChannelTypes: channelTypes,
        Accounts: makeAccounts(),
        Rules: [],
        Governance: makeGovernance({ UndoWindowSeconds: 5 }),
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      });
      const survivingUndoBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-queued-undo-msg-brand-new-compose-1"]',
      );
      expect(survivingUndoBtn).not.toBeNull();

      // H5: Failed Undo keeps deadline timer alive and fires OnOutboxWindowElapsed EXACTLY ONCE (never twice)!
      survivingUndoBtn!.click();
      await vi.advanceTimersByTimeAsync(10);
      expect(elapsedSpy).toHaveBeenCalledTimes(0);
      await vi.advanceTimersByTimeAsync(5_500);
      expect(elapsedSpy).toHaveBeenCalledTimes(1);
      wsCompose.Destroy();
    } finally {
      vi.useRealTimers();
    }

    // Round 2 H3 + M2 + H5 late-cancel regressions:
    // H3: Preserves explicit keyboard selection by normalized address across delayed remote reranking!
    const person = (Name: string): InboxRecipientCandidate => ({
      ID: Name,
      Name,
      Address: `${Name.toLowerCase()}@cheese-federation.org`,
      IsExternal: false,
    });
    const h3Modal = new MJInboxComposeModalController({
      Accounts: makeAccounts(),
      ChannelTypes: channelTypes,
      IsOpen: true,
      Governance: makeGovernance(),
      RecipientCandidates: [person('Alan'), person('Alice')],
      OnSearchRecipients: async () => [{ ...person('Alfred'), Source: 'Recent' as const, Frequency: 20 }],
    });
    h3Modal.Mount(host);
    const h3Input = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    h3Input.value = 'al';
    h3Input.dispatchEvent(new Event('input', { bubbles: true }));
    h3Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    h3Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(h3Modal.GetDraftSnapshot().To[0]?.Name).toBe('Alice');
    h3Modal.Destroy();

    // M2 (Round 2): Updating the SAME thread with a different AccountID updates search scope immediately!
    const m2SameThreadSpy = vi.fn().mockResolvedValue([]);
    const m2SameCtrl = new MJInboxComposerController({
      Thread: threadA,
      Governance: makeGovernance(),
      ChannelTypes: channelTypes,
      AlwaysShowEmailComposer: true,
      OnSearchRecipients: m2SameThreadSpy,
    });
    m2SameCtrl.Mount(host);
    m2SameCtrl.Update({ Thread: { ...threadA, AccountID: 'acct-strict-1' } });
    const sameTo = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-to-input"]')!;
    sameTo.value = 'al';
    sameTo.dispatchEvent(new Event('input', { bubbles: true }));
    expect(m2SameThreadSpy).toHaveBeenCalledWith('al', 'acct-strict-1');
    m2SameCtrl.Destroy();

    // H5 (Round 2): Slow failed cancel returning AFTER timer expiry MUST NOT invoke OnOutboxWindowElapsed twice!
    vi.useFakeTimers();
    try {
      let resolveSlowCancel!: (ok: boolean) => void;
      const slowElapsedSpy = vi.fn().mockResolvedValue(null);
      const wsSlow = new MJInboxWorkspaceController({
        Data: {
          Threads: [threadA],
          TotalThreadCount: 1,
          ChannelTypes: channelTypes,
          Accounts: makeAccounts(),
          Rules: [],
          Governance: makeGovernance({ UndoWindowSeconds: 5 }),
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
          OnSendReply: vi.fn().mockResolvedValue({
            Success: true,
            ThreadID: threadA.ID,
            MessageID: 'msg-slow-cancel-1',
            OutboxState: 'Queued',
            OutboxSendsAt: new Date(Date.now() + 5_000).toISOString(),
          }),
          OnCancelUndoOutbox: () => new Promise<boolean>((r) => { resolveSlowCancel = r; }),
          OnOutboxWindowElapsed: slowElapsedSpy,
        },
      });
      wsSlow.Mount(host);
      const rBody = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      rBody.value = 'Slow cancel reply';
      rBody.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await vi.advanceTimersByTimeAsync(10);
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-slow-cancel-1"]')!.click();
      // Deadline passes while cancel is still in flight -> timer fires settlement ONCE
      await vi.advanceTimersByTimeAsync(5_500);
      expect(slowElapsedSpy).toHaveBeenCalledTimes(1);
      // Now slow cancel resolves false -> MUST NOT fire settlement a second time!
      resolveSlowCancel(false);
      await vi.advanceTimersByTimeAsync(10);
      expect(slowElapsedSpy).toHaveBeenCalledTimes(1);
      wsSlow.Destroy();
    } finally {
      vi.useRealTimers();
    }
    host.remove();
  });
});
