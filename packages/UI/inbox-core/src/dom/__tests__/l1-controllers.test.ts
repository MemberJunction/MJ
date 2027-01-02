import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  GetLatestRealInboxMessage,
  IsExternalSendConfirmationError,
  IsRealInboxMessage,
  type InboxAttachSubmission,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import {
  MJInboxAttachModalController,
  MJInboxAttachmentPreviewModal,
  MJInboxChannelRegistryController,
  MJInboxComposeModalController,
  MJInboxComposerController,
  MJInboxRulesController,
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  MJInboxWorkspaceController,
} from '../index.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createFixtureData(overrides: Partial<InboxWorkspaceData> = {}): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
        ID: 'ch-outlook',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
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
      },
    ],
    Accounts: [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Work Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: [
      {
        ID: 'thread-1',
        AccountID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'Renewal Contract Q1',
        Snippet: 'SSN 123-45-6789 for Elena Vance contract review.',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        Participants: [
          { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true },
        ],
        LastActivityAt: '2026-12-25T10:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        IsExternalAudience: true,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        AudienceHash: 'server-hmac-thread-1',
        Tags: ['Renewals'],
        PromotionState: 'None',
        EntityLinks: [
          {
            ID: 'link-1',
            ThreadID: 'thread-1',
            MessageID: 'msg-1',
            EntityID: 'ent-member',
            EntityName: 'Members',
            RecordID: 'rec-101',
            DisplayName: 'Elena Vance',
            MatchedText: 'Elena Vance',
            StartOffset: 20,
            EndOffset: 31,
            State: 'Confirmed',
          },
          {
            ID: 'link-retracted',
            ThreadID: 'thread-1',
            MessageID: 'msg-1',
            EntityID: 'ent-member',
            EntityName: 'Members',
            RecordID: 'rec-999',
            DisplayName: 'Retracted Contact',
            MatchedText: 'contract',
            State: 'Retracted',
          },
          {
            ID: 'link-empty-match',
            ThreadID: 'thread-1',
            MessageID: 'msg-1',
            EntityID: 'ent-member',
            EntityName: 'Members',
            RecordID: 'rec-888',
            DisplayName: 'Unanchored Record',
            MatchedText: '',
            State: 'Active',
          },
        ],
        Messages: [
          {
            ID: 'msg-1',
            ThreadID: 'thread-1',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Elena Vance',
            SenderAddress: 'elena@memberorg.org',
            Recipients: [{ Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
            Subject: 'Renewal Contract Q1',
            BodyPlainText: 'SSN 123-45-6789 for Elena Vance contract review.',
            BodyHTML: '<p>Hello <b>Elena Vance</b></p>',
            SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
            IsExternalAudience: true,
          },
        ],
      },
      {
        ID: 'thread-2',
        AccountID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'Internal Team Sync',
        Snippet: 'Agenda for Friday.',
        SenderName: 'Alex Rivera',
        SenderAddress: 'alex@acme.internal',
        Participants: [
          { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'To', IsExternal: false },
        ],
        LastActivityAt: '2026-12-25T09:00:00.000Z',
        Status: 'Open',
        IsRead: true,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: false,
        HasSentMessage: true,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: [],
        PromotionState: 'None',
        EntityLinks: [],
        Messages: [
          {
            ID: 'msg-2',
            ThreadID: 'thread-2',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Alex Rivera',
            SenderAddress: 'alex@acme.internal',
            Recipients: [{ Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
            Subject: 'Internal Team Sync',
            BodyPlainText: 'Agenda for Friday.',
            SentOrReceivedAt: '2026-12-25T09:00:00.000Z',
            IsExternalAudience: false,
          },
        ],
      },
    ],
    Rules: [
      {
        ID: 'rule-1',
        Name: 'Tag Renewals',
        Scope: 'Org Lock',
        Priority: 10,
        ConditionField: 'SubjectContains',
        ConditionValue: 'renewal',
        ActionType: 'AddTags',
        ActionValue: 'Renewals',
        IsActive: true,
      },
    ],
    Governance: {
      EffectivePolicy: {
        ...CreateFailClosedGovernancePolicy(),
        UndoWindowSeconds: 10,
        RequireExternalSendConfirm: true,
        InternalDomains: ['acme.internal'],
      },
      LockedByTier: {
        AllowExternalAutoSend: 'Organization',
        RequireApprovalForExternal: 'Organization',
      },
      AppliedPolicyIDs: ['org-policy-1'],
    },
    PromotionSinks: [
      {
        ID: 'sink-core',
        Name: 'Core Snapshot',
        DisplayName: 'Core Inbox Snapshot',
        DriverClass: 'CoreInboxSnapshot',
        SupportsRedaction: true,
        SupportsWORM: false,
      },
    ],
    PromotionTargets: [
      {
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-101',
        DisplayName: 'Elena Vance',
      },
    ],
    RecipientCandidates: [
      {
        ID: 'cand-1',
        Name: 'Elena Vance',
        Address: 'elena@memberorg.org',
        Organization: 'MemberOrg',
        EntityName: 'Members',
        IsExternal: true,
      },
      {
        ID: 'cand-2',
        Name: 'Jordan Lee',
        Address: 'jordan@acme.internal',
        Organization: 'Acme Corp',
        EntityName: 'Employees',
        IsExternal: false,
      },
    ],
    TriagePromptOptions: [{ ID: 'p-triage', Name: 'Inbox: Fast Triage' }],
    DraftPromptOptions: [{ ID: 'p-draft', Name: 'Inbox: Draft Reply' }],
    SlotContributions: [],
    ...overrides,
  };
}

describe('L1 Vanilla DOM Inbox Controllers (All 8)', () => {
  it('1. MJInboxThreadListController renders rows, filters retracted links, and honors cancelable BeforeThreadSelect', () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const afterSpy = vi.fn();
    const ctrl = new MJInboxThreadListController({
      Threads: data.Threads,
      ActiveView: 'inbox',
      SelectedThreadID: null,
      UnreadOnly: false,
      Density: 'comfortable',
      OnBeforeThreadSelect: (e) => {
        e.Cancel = true;
      },
      OnAfterThreadSelect: afterSpy,
    });
    ctrl.Mount(host);

    const row = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]')!;
    // Only 2 non-retracted links (link-1 + link-empty-match), NOT link-retracted
    expect(row.textContent).toContain('2 linked');
    row.click();
    expect(afterSpy).not.toHaveBeenCalled();

    ctrl.Update({ OnBeforeThreadSelect: undefined });
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]')!.click();
    expect(afterSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('2. MJInboxThreadDetailController hides Retracted links, refuses empty inline match buttons, and renders HydrationError', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const openRecordSpy = vi.fn();
    const retrySpy = vi.fn();
    const ctrl = new MJInboxThreadDetailController({
      Thread: data.Threads[0]!,
      OnResolveHovercard: async (link) => ({
        Allowed: true,
        EntityID: link.EntityID,
        EntityName: link.EntityName,
        RecordID: link.RecordID,
        DisplayName: link.DisplayName,
        Fields: { Status: 'Active Member' },
      }),
      OnRecordOpenRequested: openRecordSpy,
      OnRetryHydrateThread: retrySpy,
    });
    ctrl.Mount(host);

    // Dual-body message renders sanitized Rich HTML by default when BodyHTML is present, with Plain Text toggle
    const initialIframe = host.querySelector('iframe');
    expect(initialIframe?.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
    expect(host.querySelector('.mj-inbox-msg-body')).toBeNull();
    const htmlToggle = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-html-toggle-msg-1"]')!;
    expect(htmlToggle).not.toBeNull();
    expect(htmlToggle.textContent).toBe('Plain Text');

    // Retracted link MUST NOT appear in strip
    expect(host.querySelector('[data-testid="inbox-entity-pill-link-retracted"]')).toBeNull();

    // Toggling to Plain Text shows entity-linked plain text and removes iframe
    htmlToggle.click();
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.querySelector('.mj-inbox-msg-body')).not.toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-html-toggle-msg-1"]')!.textContent,
    ).toBe('Rich HTML');

    // Retracted & empty MatchedText links MUST NOT render inline buttons in body (F-8)
    expect(host.querySelector('[data-testid="inbox-inline-link-link-retracted"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-inline-link-link-empty-match"]')).toBeNull();
    // Valid anchored link renders inline button with real text and opens universal record preview
    const inlineLink = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
    expect(inlineLink.textContent).toBe('Elena Vance');
    inlineLink.click();
    await flushMicrotasks();

    const popover = host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]')!;
    expect(popover).not.toBeNull();
    expect(popover.getAttribute('role')).toBe('dialog');
    expect(popover.textContent).toContain('Elena Vance');
    expect(popover.textContent).toContain('Active Member');
    popover.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
    expect(openRecordSpy).toHaveBeenCalledTimes(1);

    // Toggling back restores Rich HTML iframe and removes plain-text body
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-html-toggle-msg-1"]')!.click();
    const iframe = host.querySelector('iframe');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
    expect(host.querySelector('.mj-inbox-msg-body')).toBeNull();

    // HydrationError renders alert + Retry button (F-15)
    ctrl.Update({
      Thread: { ...data.Threads[0]!, Messages: [], HydrationError: 'Connection reset by server' },
    });
    expect(host.querySelector('[data-testid="inbox-hydration-error"]')?.textContent).toContain(
      'Connection reset by server',
    );
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-hydration-retry-btn"]')!.click();
    expect(retrySpy).toHaveBeenCalledWith('thread-1');

    ctrl.Destroy();
  });

  it('3. MJInboxComposerController preserves unsent drafts, fetches server AudienceHash on mode switch, and supports two-step confirmation', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const previewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Recipients: [
        { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To' as const, IsExternal: true },
        { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'CC' as const, IsExternal: false },
      ],
      HasExternalRecipient: true,
      AudienceHash: 'hmac-server-preview-replyall',
    });
    const sendSpy = vi.fn().mockResolvedValue({
      Success: true,
      MessageID: 'out-1',
      OutboxState: 'Queued' as const,
    });
    const ctrl = new MJInboxComposerController({
      Thread: data.Threads[0]!,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnPreviewAudience: previewSpy,
      OnSendReply: sendSpy,
      OnDraftReply: async () => ({ Success: true, BodyPlainText: 'Drafted by AI for human review.' }),
    });
    ctrl.Mount(host);

    // Trigger Draft Reply
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!.click();
    await flushMicrotasks();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(textarea.value).toContain('Drafted by AI');

    // Background update (e.g., Starred toggled on thread) MUST NOT wipe typed draft (F-12)
    ctrl.Update({ Thread: { ...data.Threads[0]!, IsStarred: true } });
    expect(
      host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
    ).toContain('Drafted by AI');

    // Switch to Reply All -> clears reply-only hash and fetches server preview hash (F-1)
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!.click();
    await flushMicrotasks();
    expect(previewSpy).toHaveBeenCalled();

    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]![0].ExpectedAudienceHash).toBe('hmac-server-preview-replyall');
    ctrl.Destroy();
  });

  it('4. MJInboxComposeModalController supports attachments, To/CC/BCC autocomplete, and two-step AudienceHash refusal recovery', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const sendSpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-server-two-step-hash',
        ErrorMessage: 'Audience hash confirmation required.',
      })
      .mockResolvedValueOnce({
        Success: true,
        MessageID: 'compose-1',
        OutboxState: 'Queued' as const,
      });

    const ctrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: data.Accounts,
      RecipientCandidates: data.RecipientCandidates,
      Governance: data.Governance,
      OnSendMessage: sendSpy,
    });
    ctrl.Mount(host);

    // To autocomplete
    const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toInput.value = 'Elena';
    toInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();

    // CC autocomplete (F-11)
    const ccInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-cc"]')!;
    ccInput.value = 'Jordan';
    ccInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cc-cand-2"]')!.click();

    // Attach a file (F-11)
    const fileInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-attachment-input"]')!;
    const file = new File(['hello attachment'], 'brief.txt', { type: 'text/plain' });
    Object.defineProperty(fileInput, 'files', {
      value: { length: 1, item: (i: number) => (i === 0 ? file : null), 0: file },
      configurable: true,
    });
    fileInput.dispatchEvent(new Event('change'));
    await vi.waitFor(() => {
      expect(host.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent).toContain(
        'brief.txt',
      );
    });

    const subj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
    subj.value = 'Welcome aboard';
    subj.dispatchEvent(new Event('input'));

    const body = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
    body.value = 'Hello Elena!';
    body.dispatchEvent(new Event('input'));

    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));

    // First send: NO client-made FNV hash sent! Server refuses with real HMAC hash -> asks user to re-confirm
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]![0].ExpectedAudienceHash).toBeUndefined();
    expect(sendSpy.mock.calls[0]![0].CC).toHaveLength(1);
    expect(sendSpy.mock.calls[0]![0].Attachments).toHaveLength(1);
    expect(host.querySelector('[data-testid="inbox-compose-error"]')?.textContent).toContain('re-check');

    // Re-confirm and resend with server-provided HMAC hash
    const ack2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
    ack2.checked = true;
    ack2.dispatchEvent(new Event('change'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(sendSpy.mock.calls[1]![0].ExpectedAudienceHash).toBe('hmac-server-two-step-hash');
    ctrl.Destroy();
  });

  it('5. MJInboxChannelRegistryController hides plugin registration tab when host provides no handler (F-16)', () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const ctrlNoHandler = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: data.ChannelTypes,
      Accounts: data.Accounts,
    });
    ctrlNoHandler.Mount(host);
    expect(host.querySelector('[data-testid="inbox-channels-tab-register"]')).toBeNull();
    ctrlNoHandler.Destroy();

    const openAcctSpy = vi.fn();
    const registerSpy = vi.fn().mockResolvedValue({ Success: true });
    const ctrlWithHandler = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: data.ChannelTypes,
      Accounts: data.Accounts,
      OnOpenConnectedAccounts: openAcctSpy,
      OnRegisterDownstreamPlugin: registerSpy,
    });
    ctrlWithHandler.Mount(host);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-channels-tab-register"]')!.click();
    const nameInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-plugin-name-input"]')!;
    nameInput.value = 'Support Tickets';
    nameInput.dispatchEvent(new Event('input'));
    const driverInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-plugin-driver-input"]')!;
    driverInput.value = 'BizAppsSupportTicket';
    driverInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-plugin-register-btn"]')!.click();
    expect(registerSpy).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-connected-accounts-btn"]')!.click();
    expect(openAcctSpy).toHaveBeenCalledTimes(1);
    ctrlWithHandler.Destroy();
  });

  it('6. MJInboxAttachModalController merges thread links + search targets and gates Shared Snapshot on blocking SSN', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const attachSpy = vi.fn().mockResolvedValue({ Success: true });
    const searchSpy = vi.fn().mockResolvedValue([
      { EntityID: 'ent-org', EntityName: 'Companies', RecordID: 'comp-7', DisplayName: 'Meridian Corp' },
    ]);
    const ctrl = new MJInboxAttachModalController({
      IsOpen: false,
      Thread: null,
      Sinks: data.PromotionSinks,
      Targets: [], // empty global list — should still populate from thread links + search! (F-7)
      OnSearchTargets: searchSpy,
      OnAttachToRecord: attachSpy,
    });
    ctrl.Mount(host);
    ctrl.Open(data.Threads[0]!);

    const targetSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-attach-target-select"]')!;
    expect(targetSelect.options.length).toBeGreaterThan(0);

    const searchInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-target-search"]')!;
    searchInput.value = 'Meridian';
    searchInput.dispatchEvent(new Event('input'));
    await flushMicrotasks();
    expect(searchSpy).toHaveBeenCalledWith('Meridian');

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled).toBe(true);

    const ssnBtn = host.querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-SSN_PATTERN"]')!;
    ssnBtn.click();

    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));

    const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!;
    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await flushMicrotasks();
    expect(attachSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('7. MJInboxRulesController exposes condition/action selectors, persists server RuleID, and applies server-returned governance', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const saveRuleSpy = vi.fn().mockResolvedValue({ Success: true, RuleID: 'server-rule-uuid-1' });
    const saveGovSpy = vi.fn().mockResolvedValue({
      Success: true,
      Governance: {
        ...data.Governance,
        EffectivePolicy: { ...data.Governance.EffectivePolicy, UndoWindowSeconds: 15 },
        LockedByTier: { ...data.Governance.LockedByTier, UndoWindowSeconds: 'Department' as const },
      },
    });
    const resolvedSpy = vi.fn();

    const ctrl = new MJInboxRulesController({
      IsOpen: true,
      Mode: 'rules',
      Rules: data.Rules,
      Governance: data.Governance,
      TriagePromptOptions: data.TriagePromptOptions,
      DraftPromptOptions: data.DraftPromptOptions,
      Threads: data.Threads,
      ChannelTypes: data.ChannelTypes,
      OnSaveRule: saveRuleSpy,
      OnSaveGovernance: saveGovSpy,
      OnGovernanceResolved: resolvedSpy,
    });
    ctrl.Mount(host);

    // Select SubjectContains + Archive (F-16)
    const fieldSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-new-rule-field"]')!;
    fieldSelect.value = 'SubjectContains';
    fieldSelect.dispatchEvent(new Event('change'));
    const actionSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-new-rule-action"]')!;
    actionSelect.value = 'Archive';
    actionSelect.dispatchEvent(new Event('change'));

    const nameIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-new-rule-name"]')!;
    nameIn.value = 'Auto Archive Newsletters';
    nameIn.dispatchEvent(new Event('input'));
    const valIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-new-rule-value"]')!;
    valIn.value = 'newsletter';
    valIn.dispatchEvent(new Event('input'));

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-add-rule-btn"]')!.click();
    await flushMicrotasks();

    expect(saveRuleSpy).toHaveBeenCalledTimes(1);
    expect(saveRuleSpy.mock.calls[0]![0].ConditionField).toBe('SubjectContains');
    expect(saveRuleSpy.mock.calls[0]![0].ActionType).toBe('Archive');
    // Server RuleID stored in DOM row so subsequent toggle updates instead of duplicating (F-6)
    expect(host.querySelector('[data-testid="inbox-rule-row-server-rule-uuid-1"]')).not.toBeNull();

    // Governance Settings applies server-resolved policy + locks (F-16)
    ctrl.Open('governance');
    expect(host.querySelector('[data-testid="inbox-gov-lock-AllowExternalAutoSend"]')?.textContent).toContain(
      'Locked by Organization',
    );
    const undoIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-UndoWindowSeconds"]')!;
    undoIn.value = '15';
    undoIn.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
    await flushMicrotasks();
    expect(resolvedSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EffectivePolicy: expect.objectContaining({ UndoWindowSeconds: 15 }),
      }),
    );

    ctrl.Open('search');
    expect(host.querySelector('[data-testid="inbox-search-results"]')?.textContent).toContain('Renewal Contract Q1');

    ctrl.Open('shortcuts');
    expect(host.querySelector('[data-testid="inbox-shortcuts-grid"]')?.textContent).toContain('Compose new message');
    ctrl.Destroy();
  });

  it('8. MJInboxWorkspaceController enforces keyboard persistence + Before veto (F-3), failure states (F-4), draft preservation (F-12), Pending Approval (F-13), and LoadError vs onboarding (F-15)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const openConnectedSpy = vi.fn();
    try {

    // Case A: LoadError renders error + Retry, NOT 0-accounts onboarding (F-15)
    const retrySpy = vi.fn();
    const errCtrl = new MJInboxWorkspaceController({
      Data: createFixtureData({ Accounts: [], LoadError: 'Inbox.ListChannels failed: 503' }),
      Callbacks: { OnRetryLoad: retrySpy },
    });
    errCtrl.Mount(host);
    expect(host.querySelector('[data-testid="inbox-load-error"]')?.textContent).toContain('503');
    expect(host.querySelector('[data-testid="inbox-onboarding-empty"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-load-retry-btn"]')!.click();
    expect(retrySpy).toHaveBeenCalledTimes(1);
    errCtrl.Destroy();

    // Case B: 0 connected accounts (no LoadError) -> onboarding CTA
    const zeroCtrl = new MJInboxWorkspaceController({
      Data: createFixtureData({ Accounts: [] }),
      Callbacks: { OnOpenConnectedAccountsRequested: openConnectedSpy },
    });
    zeroCtrl.Mount(host);
    expect(host.querySelector('[data-testid="inbox-onboarding-empty"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-slot-top-banner"]')?.childElementCount).toBe(0);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-onboarding-connect-cta"]')!.click();
    expect(openConnectedSpy).toHaveBeenCalledTimes(1);
    zeroCtrl.Destroy();

    // Case C: Active workspace — keyboard e/u/s call OnThreadAction, honor Cancel, handle failures, preserve drafts!
    let vetoNextAction = false;
    let actionShouldSucceed = true;
    const actionSpy = vi.fn(async () => actionShouldSucceed);
    const cancelOutboxSpy = vi.fn(async () => false);
    const sendReplySpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        MessageID: 'pending-1',
        OutboxState: 'Pending Approval' as const,
      })
      .mockResolvedValueOnce({
        Success: true,
        MessageID: 'queued-1',
        OutboxState: 'Queued' as const,
      });

    const activeCtrl = new MJInboxWorkspaceController({
      Data: createFixtureData(),
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnBeforeThreadAction: (e) => {
          if (vetoNextAction) e.Cancel = true;
        },
        OnThreadAction: actionSpy,
        OnSendReply: sendReplySpy,
        OnCancelUndoOutbox: cancelOutboxSpy,
      },
    });
    activeCtrl.Mount(host);

    // 0px agent slots at rest + UI Name = Inbox
    expect(host.querySelector('[data-testid="inbox-slot-top-banner"]')?.childElementCount).toBe(0);
    expect(host.querySelector('[data-testid="inbox-slot-inline-thread"]')?.childElementCount).toBe(0);
    expect(host.querySelector('[data-testid="inbox-slot-right-rail"]')?.childElementCount).toBe(0);
    expect(host.textContent).not.toContain('Unified Inbox');

    // Type an unsent reply draft, then Star the thread -> draft MUST survive! (F-12)
    const composerArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    composerArea.value = 'Draft reply that must survive star and refresh';
    composerArea.dispatchEvent(new Event('input'));

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-star"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledWith('thread-1', 'Star');
    expect(
      host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
    ).toBe('Draft reply that must survive star and refresh');

    // Failure path: Star fails -> local state NOT mutated and error toast displayed! (F-4)
    actionShouldSucceed = false;
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-star"]')!.click();
    await flushMicrotasks();
    expect(host.querySelector('[data-testid="inbox-toast"]')?.getAttribute('data-tone')).toBe('error');
    // Still starred because Unstar failed (button continues to read "Unstar")
    expect(host.querySelector('[data-testid="inbox-action-star"]')?.textContent).toBe('Unstar');

    // Keyboard shortcut veto via BeforeThreadAction.Cancel (F-3)
    actionShouldSucceed = true;
    vetoNextAction = true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(2); // NOT called for vetoed 'e'
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).not.toBeNull();

    // Keyboard 'u' (Toggle Read) and 's' (Snooze) and 'e' (Archive) go through OnThreadAction (F-3)
    vetoNextAction = false;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenLastCalledWith('thread-1', 'MarkRead');

    // Pending Approval send shows warning toast WITHOUT Undo countdown (F-13)
    const ackBox = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackBox.checked = true;
    ackBox.dispatchEvent(new Event('change'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent).toContain('approval');

    // Queued send -> NO redundant floating Queued toast; inline Queued Undo failure shows explicit error toast! (F-4)
    const area2 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    area2.value = 'Second reply for undo failure test';
    area2.dispatchEvent(new Event('input'));
    const ackBox2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackBox2.checked = true;
    ackBox2.dispatchEvent(new Event('change'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
    const undoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-queued-1"]')!;
    expect(undoBtn).not.toBeNull();
    undoBtn.click();
    await flushMicrotasks();
    expect(cancelOutboxSpy).toHaveBeenCalledWith('queued-1');
    expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent).toContain(
      'may already have been sent',
    );

    // Keyboard 's' Snooze calls OnThreadAction and removes thread-1 from Inbox
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenLastCalledWith('thread-1', 'Snooze');
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBeNull();

    // Keyboard 'e' Archive on thread-2 calls OnThreadAction
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenLastCalledWith('thread-2', 'Archive');

    activeCtrl.Destroy();
    } finally {
      host.remove();
    }
  });

  it('9. Cycle 2 F-3: global shortcuts ignore detached hosts, hidden hosts, external event targets, and open modals without calling preventDefault', async () => {
    const host = document.createElement('div');
    const otherAppBtn = document.createElement('button');
    otherAppBtn.textContent = 'Other Explorer App';
    document.body.append(host, otherAppBtn);

    const actionSpy = vi.fn(async () => true);
    const ctrl = new MJInboxWorkspaceController({
      Data: createFixtureData(),
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    try {
      // Case 1: Detached host (simulating Explorer ComponentCacheManager detaching Inbox)
      host.remove();
      const detachedArchive = new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true });
      otherAppBtn.dispatchEvent(detachedArchive);
      const detachedSearch = new KeyboardEvent('keydown', {
        key: 'k',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      otherAppBtn.dispatchEvent(detachedSearch);
      await flushMicrotasks();
      expect(actionSpy).not.toHaveBeenCalled();
      expect(detachedArchive.defaultPrevented).toBe(false);
      expect(detachedSearch.defaultPrevented).toBe(false);
      expect(host.querySelector('[data-testid="inbox-utility-modal-search"]')?.getAttribute('data-open')).not.toBe('true');

      // Case 2: Connected but hidden host (display: none / visibility: hidden / hidden attr)
      document.body.appendChild(host);
      for (const hide of [
        () => {
          host.style.display = 'none';
        },
        () => {
          host.style.display = '';
          host.style.visibility = 'hidden';
        },
        () => {
          host.style.visibility = '';
          host.hidden = true;
        },
      ]) {
        hide();
        const hiddenArchive = new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true });
        document.body.dispatchEvent(hiddenArchive);
        const hiddenSearch = new KeyboardEvent('keydown', {
          key: 'k',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        });
        document.body.dispatchEvent(hiddenSearch);
        await flushMicrotasks();
        expect(actionSpy).not.toHaveBeenCalled();
        expect(hiddenArchive.defaultPrevented).toBe(false);
        expect(hiddenSearch.defaultPrevented).toBe(false);
      }
      host.hidden = false;

      // Case 3: Host visible, but event target is inside another element outside Inbox
      const outsideEvt = new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true });
      otherAppBtn.dispatchEvent(outsideEvt);
      const outsideSearch = new KeyboardEvent('keydown', {
        key: 'k',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      otherAppBtn.dispatchEvent(outsideSearch);
      await flushMicrotasks();
      expect(actionSpy).not.toHaveBeenCalled();
      expect(outsideEvt.defaultPrevented).toBe(false);
      expect(outsideSearch.defaultPrevented).toBe(false);

      // Case 4: Any Inbox modal open (Compose, Attach, Rules) blocks thread commands & Cmd+K without preventDefault
      ctrl.OpenComposeModal();
      const modalArchive = new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true });
      document.body.dispatchEvent(modalArchive);
      const modalSearch = new KeyboardEvent('keydown', {
        key: 'k',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(modalSearch);
      await flushMicrotasks();
      expect(actionSpy).not.toHaveBeenCalled();
      expect(modalArchive.defaultPrevented).toBe(false);
      expect(modalSearch.defaultPrevented).toBe(false);

      // Escape still closes the open modal
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-compose-modal"]')?.getAttribute('data-open')).toBe('false');

      // Attach modal open also blocks shortcuts
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')?.click();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
      await flushMicrotasks();
      expect(actionSpy).not.toHaveBeenCalled();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      // Rules modal open also blocks shortcuts
      ctrl.OpenRulesModal();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }));
      await flushMicrotasks();
      expect(actionSpy).not.toHaveBeenCalled();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      // Once visible and no modal is open, 'e' inside Inbox works normally
      const insideTarget = host.querySelector<HTMLElement>('[data-testid="inbox-workspace-root"]')!;
      insideTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }));
      await flushMicrotasks();
      expect(actionSpy).toHaveBeenCalledWith('thread-1', 'Archive');
    } finally {
      ctrl.Destroy();
      host.remove();
      otherAppBtn.remove();
    }
  });

  it('10. Cycle 2 F-4: MJInboxWorkspaceController excludes the thread account AddressOrHandle and user Email from Reply All', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData({
      Accounts: [
        {
          ID: 'acct-shared',
          ChannelTypeID: 'ch-outlook',
          ChannelTypeName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Shared Support',
          AddressOrHandle: 'support@acme.com',
          AccountScope: 'OrgShared',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      Threads: [
        {
          ...createFixtureData().Threads[0]!,
          ID: 'thr-shared-1',
          AccountID: 'acct-shared',
          Participants: [
            { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true },
            { Name: 'Support', Address: 'support@acme.com', Role: 'To', IsExternal: false },
            { Name: 'Jane', Address: 'jane@acme.com', Role: 'CC', IsExternal: false },
            { Name: 'Bob', Address: 'bob@acme.com', Role: 'CC', IsExternal: false },
          ],
          Messages: [
            {
              ID: 'msg-s1',
              ThreadID: 'thr-shared-1',
              MessageKind: 'Original',
              Direction: 'Inbound',
              SenderName: 'Elena Vance',
              SenderAddress: 'elena@memberorg.org',
              Recipients: [
                { Name: 'Support', Address: 'support@acme.com', Role: 'To', IsExternal: false },
                { Name: 'Jane', Address: 'jane@acme.com', Role: 'CC', IsExternal: false },
                { Name: 'Bob', Address: 'bob@acme.com', Role: 'CC', IsExternal: false },
              ],
              Subject: 'Renewal Contract Q1',
              BodyPlainText: 'Need support.',
              SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
              IsExternalAudience: true,
            },
          ],
        },
      ],
    });

    const sendReplySpy = vi.fn().mockResolvedValue({ Success: true, OutboxState: 'Queued' as const });
    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      CurrentUserAddress: 'jane@acme.com',
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: { OnSendReply: sendReplySpy },
    });
    ctrl.Mount(host);

    try {
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!.click();
      const composerText = host.querySelector('[data-testid="inbox-composer"]')?.textContent ?? '';
      expect(composerText).toContain('elena@memberorg.org');
      expect(composerText).toContain('bob@acme.com');
      expect(composerText).not.toContain('support@acme.com');
      expect(composerText).not.toContain('jane@acme.com');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('11. Cycle 2 F-6: MJInboxComposeModalController handles empty-recipient preview race, resetDraft race, focus preservation, and partial-address suggestion click', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();

    type PreviewResolver = (res: {
      Success: boolean;
      Recipients: Array<{ Name: string; Address: string; Role?: 'To' | 'CC' | 'BCC'; IsExternal: boolean }>;
      HasExternalRecipient: boolean;
      AudienceHash: string | null;
    }) => void;

    const pendingPreviews: PreviewResolver[] = [];
    const previewSpy = vi.fn(
      () =>
        new Promise<{
          Success: boolean;
          Recipients: Array<{ Name: string; Address: string; Role?: 'To' | 'CC' | 'BCC'; IsExternal: boolean }>;
          HasExternalRecipient: boolean;
          AudienceHash: string | null;
        }>((resolve) => {
          pendingPreviews.push(resolve);
        }),
    );

    const ctrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: data.Accounts,
      RecipientCandidates: data.RecipientCandidates,
      Governance: data.Governance,
      OnPreviewAudience: previewSpy,
    });
    ctrl.Mount(host);

    try {
      // Case 1: Empty-recipient race — removing the only recipient while preview is in flight MUST NOT put it back
      const toInput1 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput1.value = 'Elena';
      toInput1.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();
      expect(pendingPreviews).toHaveLength(1);

      // Remove Elena while preview #1 is still pending
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-chip-to-elena@memberorg.org"]')!.click();
      expect(ctrl.GetDraftSnapshot().To).toHaveLength(0);

      // Now stale preview #1 resolves -> MUST be ignored!
      pendingPreviews[0]!({
        Success: true,
        Recipients: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }],
        HasExternalRecipient: true,
        AudienceHash: 'stale-hash-empty-race',
      });
      await flushMicrotasks();
      expect(ctrl.GetDraftSnapshot().To).toHaveLength(0);
      expect(ctrl.GetDraftSnapshot().ServerAudienceHash).toBeNull();

      // Case 2: resetDraft race — preview from closed draft MUST NOT fill a newly opened draft on the same account
      const toInput2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput2.value = 'Elena';
      toInput2.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();
      expect(pendingPreviews).toHaveLength(2);

      ctrl.Close();
      ctrl.Open();
      expect(ctrl.GetDraftSnapshot().To).toHaveLength(0);

      pendingPreviews[1]!({
        Success: true,
        Recipients: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }],
        HasExternalRecipient: true,
        AudienceHash: 'stale-hash-closed-draft',
      });
      await flushMicrotasks();
      expect(ctrl.GetDraftSnapshot().To).toHaveLength(0);
      expect(ctrl.GetDraftSnapshot().ServerAudienceHash).toBeNull();

      // Case 3: Focus preservation — preview completion updates guardrail & hash WITHOUT rebuilding focused Subject input
      const toInput3 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput3.value = 'Elena';
      toInput3.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();
      expect(pendingPreviews).toHaveLength(3);

      const subjectInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      subjectInput.focus();
      subjectInput.value = 'Drafting subject';
      subjectInput.dispatchEvent(new Event('input'));
      expect(document.activeElement).toBe(subjectInput);

      pendingPreviews[2]!({
        Success: true,
        Recipients: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }],
        HasExternalRecipient: true,
        AudienceHash: 'fresh-hash-1234567890',
      });
      await flushMicrotasks();
      // Exact same input element remains mounted and focused!
      expect(document.activeElement).toBe(subjectInput);
      expect(host.querySelector('[data-testid="inbox-compose-audience-hash"]')?.textContent).toContain(
        'Verified recipients',
      );
      expect(host.textContent).not.toContain('fresh-hash-1');
      expect(ctrl.GetDraftSnapshot().ServerAudienceHash).toBe('fresh-hash-1234567890');

      // Case 4: Partial address containing '@' + clicking a suggestion commits the suggestion, NOT the partial address
      const toInput4 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput4.focus();
      toInput4.value = 'jordan@acme';
      toInput4.dispatchEvent(new Event('input'));
      const suggestionBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-2"]')!;
      expect(suggestionBtn).not.toBeNull();

      // Simulate browser pointer sequence: mousedown (preventDefault) + blur + click
      const mdEvt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      suggestionBtn.dispatchEvent(mdEvt);
      expect(mdEvt.defaultPrevented).toBe(true);
      toInput4.dispatchEvent(new FocusEvent('blur', { relatedTarget: suggestionBtn }));
      suggestionBtn.click();

      const committedAddresses = ctrl.GetDraftSnapshot().To.map((r) => r.Address);
      expect(committedAddresses).toContain('jordan@acme.internal');
      expect(committedAddresses).not.toContain('jordan@acme');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('12. Cycle 3 F-1: MJInboxComposerController scopes pending AI draft replies to their originating thread and handles null active thread safely', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const thread1 = data.Threads[0]!;
    const thread2 = data.Threads[1]!;

    type DraftResolver = (res: { Success: boolean; BodyPlainText?: string; ErrorMessage?: string }) => void;
    const pendingDrafts: DraftResolver[] = [];
    const draftSpy = vi.fn(
      () =>
        new Promise<{ Success: boolean; BodyPlainText?: string; ErrorMessage?: string }>((resolve) => {
          pendingDrafts.push(resolve);
        }),
    );

    const ctrl = new MJInboxComposerController({
      Thread: thread1,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnDraftReply: draftSpy,
    });
    ctrl.Mount(host);

    try {
      // Trigger Draft Reply on thread-1
      const draftBtn1 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!;
      draftBtn1.click();
      expect(pendingDrafts).toHaveLength(1);
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!.disabled).toBe(true);

      // Switch to thread-2 while draft is pending and type custom text
      ctrl.Update({ Thread: thread2 });
      const t2Area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t2Area.value = 'my typed text for t2';
      t2Area.dispatchEvent(new Event('input'));

      // Resolve thread-1's AI draft while thread-2 is active
      pendingDrafts[0]!({ Success: true, BodyPlainText: 'AI DRAFT ABOUT T1' });
      await flushMicrotasks();

      // Thread-2's text and status MUST be completely unchanged
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'my typed text for t2',
      );
      expect(host.querySelector('[data-testid="inbox-composer-status"]')).toBeNull();

      // Switch back to thread-1: receives AI draft and Draft Reply button is enabled again
      ctrl.Update({ Thread: thread1 });
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'AI DRAFT ABOUT T1',
      );
      const draftBtnReturned = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!;
      expect(draftBtnReturned.disabled).toBe(false);
      expect(draftBtnReturned.textContent).toBe('Draft with AI');

      // Case B: No thread selected (null) when AI draft returns -> never spreads null draft
      draftBtnReturned.click();
      expect(pendingDrafts).toHaveLength(2);
      ctrl.Update({ Thread: null });
      expect(ctrl.GetDraftSnapshot()).toBeNull();

      pendingDrafts[1]!({ Success: true, BodyPlainText: 'SECOND AI DRAFT T1' });
      await flushMicrotasks();

      expect(ctrl.GetDraftSnapshot()).toBeNull();
      expect(host.querySelector('[data-testid="inbox-composer"]')).toBeNull();

      ctrl.Update({ Thread: thread1 });
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'SECOND AI DRAFT T1',
      );
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!.disabled).toBe(
        false,
      );
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('13. Cycle 3 F-2: MJInboxComposerController scopes send completion, send failures, and pre-send preview strictly to the sending thread', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const thread1 = data.Threads[0]!;
    const thread2 = data.Threads[1]!;

    type SendResult = {
      Success: boolean;
      ThreadID?: string;
      MessageID?: string;
      OutboxState: 'None' | 'Queued' | 'Sent' | 'Pending Approval';
      AudienceHash?: string;
      ErrorMessage?: string;
    };
    const pendingSends: Array<(res: SendResult) => void> = [];
    const sendSpy = vi.fn(
      () =>
        new Promise<SendResult>((resolve) => {
          pendingSends.push(resolve);
        }),
    );

    type PreviewResult = {
      Success: boolean;
      Recipients: Array<{ Name: string; Address: string; Role?: 'To' | 'CC' | 'BCC'; IsExternal: boolean }>;
      HasExternalRecipient: boolean;
      AudienceHash: string | null;
    };
    const pendingPreviews: Array<(res: PreviewResult) => void> = [];
    const previewSpy = vi.fn(
      () =>
        new Promise<PreviewResult>((resolve) => {
          pendingPreviews.push(resolve);
        }),
    );

    const ctrl = new MJInboxComposerController({
      Thread: thread1,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnSendReply: sendSpy,
      OnPreviewAudience: previewSpy,
    });
    ctrl.Mount(host);

    try {
      // Subcase 1: Switch threads during a SUCCESSFUL send
      const t1Area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t1Area.value = 'reply to t1';
      t1Area.dispatchEvent(new Event('input'));
      const ack1 = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack1.checked = true;
      ack1.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      expect(pendingSends).toHaveLength(1);
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.textContent).toBe(
        'Queueing...',
      );

      // Switch to thread-2 while thread-1 send is in flight
      ctrl.Update({ Thread: thread2 });
      const t2Area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t2Area.value = 'unsent t2 text';
      t2Area.dispatchEvent(new Event('input'));
      const t2SendBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
      expect(t2SendBtn.textContent).not.toBe('Queueing...');
      expect(t2SendBtn.disabled).toBe(false);

      // Complete thread-1 send while viewing thread-2
      pendingSends[0]!({
        Success: true,
        ThreadID: 'thread-1',
        MessageID: 'out-t1-1',
        OutboxState: 'Queued',
      });
      await flushMicrotasks();

      // Thread-2's draft MUST survive untouched
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'unsent t2 text',
      );
      expect(host.querySelector('[data-testid="inbox-composer-status"]')).toBeNull();

      // Returning to thread-1 shows a fresh empty composer (NOT the already-sent 'reply to t1')
      ctrl.Update({ Thread: thread1 });
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.textContent).toContain(
        'Send',
      );

      // Subcase 2: Switch threads during a FAILED send with AudienceHash recovery
      const t1AreaFail = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t1AreaFail.value = 'reply to t1 that fails';
      t1AreaFail.dispatchEvent(new Event('input'));
      const ackFail = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ackFail.checked = true;
      ackFail.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      expect(pendingSends).toHaveLength(2);

      ctrl.Update({ Thread: thread2 });
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'unsent t2 text',
      );

      pendingSends[1]!({
        Success: false,
        OutboxState: 'None',
        AudienceHash: 'recovered-hmac-t1',
        ErrorMessage: 'Audience changed on t1',
      });
      await flushMicrotasks();

      // Thread-2 MUST NOT receive thread-1's hash or error notice
      expect(ctrl.GetDraftSnapshot()?.ServerAudienceHash).not.toBe('recovered-hmac-t1');
      expect(host.querySelector('[data-testid="inbox-composer-status"]')).toBeNull();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'unsent t2 text',
      );

      // Thread-1 receives the recovered AudienceHash and keeps its unsent text
      ctrl.Update({ Thread: thread1 });
      expect(ctrl.GetDraftSnapshot()?.BodyPlainText).toBe('reply to t1 that fails');
      expect(ctrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('recovered-hmac-t1');
      expect(ctrl.GetDraftSnapshot()?.ExternalAcknowledged).toBe(false);

      // Subcase 3: Switch threads during pre-send OnPreviewAudience await
      const thread1NoHash = { ...thread1, ID: 'thread-1-nohash', AudienceHash: null };
      ctrl.Update({ Thread: thread1NoHash });
      const areaPre = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      areaPre.value = 'captured pre-send body';
      areaPre.dispatchEvent(new Event('input'));
      const ackPre = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ackPre.checked = true;
      ackPre.dispatchEvent(new Event('change'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      expect(previewSpy).toHaveBeenCalledTimes(1);
      expect(pendingPreviews).toHaveLength(1);
      expect(sendSpy).toHaveBeenCalledTimes(2); // Not called yet while preview is pending

      // Switch to thread-2 during pre-send preview
      ctrl.Update({ Thread: thread2 });
      const t2DuringPreview = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t2DuringPreview.value = 't2 draft while t1 preview runs';
      t2DuringPreview.dispatchEvent(new Event('input'));

      // Resolve pre-send preview for thread-1-nohash
      pendingPreviews[0]!({
        Success: true,
        Recipients: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }],
        HasExternalRecipient: true,
        AudienceHash: 'presend-hmac-t1-nohash',
      });
      await flushMicrotasks();

      // Send MUST use captured thread-1-nohash draft & hash, NEVER thread-2!
      expect(sendSpy).toHaveBeenCalledTimes(3);
      const sentPayload = sendSpy.mock.calls[2]![0];
      expect(sentPayload.ThreadID).toBe('thread-1-nohash');
      expect(sentPayload.BodyPlainText).toBe('captured pre-send body');
      expect(sentPayload.ExpectedAudienceHash).toBe('presend-hmac-t1-nohash');

      // Complete the send and verify thread-2 stays untouched while thread-1-nohash resets cleanly
      pendingSends[2]!({
        Success: true,
        ThreadID: 'thread-1-nohash',
        MessageID: 'out-pre-1',
        OutboxState: 'Queued',
      });
      await flushMicrotasks();

      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        't2 draft while t1 preview runs',
      );
      ctrl.Update({ Thread: thread1NoHash });
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('14. Cycle 3 F-3: MJInboxWorkspaceController expires Undo Outbox toast at OutboxSendsAt and skips Undo if already elapsed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'));

    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const sendReplySpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thread-1',
        MessageID: 'out-short-1',
        OutboxState: 'Queued' as const,
        // Only 2.5s left even though Governance UndoWindowSeconds is 10s
        OutboxSendsAt: '2026-12-25T12:00:02.500Z',
      })
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thread-1',
        MessageID: 'out-expired-2',
        OutboxState: 'Queued' as const,
        // Already elapsed by the time the response arrived
        OutboxSendsAt: '2026-12-25T11:59:59.000Z',
      });

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnSendReply: sendReplySpy,
        OnCancelUndoOutbox: vi.fn(async () => true),
      },
    });
    ctrl.Mount(host);

    try {
      // Send #1: OutboxSendsAt is 2500ms in the future (vs 10s UndoWindowSeconds)
      const area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      area.value = 'Reply with 2.5s remaining';
      area.dispatchEvent(new Event('input'));
      const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack.checked = true;
      ack.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await Promise.resolve();
      await Promise.resolve();

      // No redundant floating Queued toast — inline Queued card in thread stream owns the Undo button!
      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-outbox-undo-btn"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-queued-undo-out-short-1"]')).not.toBeNull();

      // Still visible right before OutboxSendsAt
      vi.advanceTimersByTime(2400);
      expect(host.querySelector('[data-testid="inbox-queued-undo-out-short-1"]')).not.toBeNull();

      // Expires right at OutboxSendsAt (2500ms) — well before 10,000ms UndoWindowSeconds!
      vi.advanceTimersByTime(150);
      expect(host.querySelector('[data-testid="inbox-queued-undo-out-short-1"]')).toBeNull();

      // Send #2: OutboxSendsAt already in the past -> MUST NOT render a dead Undo button
      const area2 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      area2.value = 'Reply whose window elapsed';
      area2.dispatchEvent(new Event('input'));
      const ack2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack2.checked = true;
      ack2.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-outbox-undo-btn"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-queued-undo-out-expired-2"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
      vi.useRealTimers();
    }
  });

  it('15. Cycle 3 F-5: MJInboxComposeModalController commits subsequent blur after suggestion pick, preserves focus on blur & Enter, and validates uncommitted recipient text before Send', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const sendSpy = vi.fn().mockResolvedValue({
      Success: true,
      MessageID: 'compose-f5-1',
      OutboxState: 'Queued' as const,
    });

    const ctrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: data.Accounts,
      RecipientCandidates: data.RecipientCandidates,
      Governance: data.Governance,
      OnSendMessage: sendSpy,
    });
    ctrl.Mount(host);

    try {
      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      const ccInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-cc"]')!;
      const subjectInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      const bodyInput = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;

      // 1. Pick suggestion on mousedown (jordan@acme.internal)
      toInput.focus();
      toInput.value = 'jordan@acme';
      toInput.dispatchEvent(new Event('input'));
      const suggestionBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-2"]')!;
      const mdEvt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      suggestionBtn.dispatchEvent(mdEvt);
      expect(mdEvt.defaultPrevented).toBe(true);
      expect(ctrl.GetDraftSnapshot().To.map((r) => r.Address)).toEqual(['jordan@acme.internal']);
      expect(document.activeElement).toBe(toInput);

      // 2. Immediately type a SECOND address and Tab/move to Subject -> MUST commit second@acme.internal AND keep focus on Subject!
      toInput.value = 'second@acme.internal';
      toInput.dispatchEvent(new Event('input'));
      subjectInput.focus();
      toInput.dispatchEvent(new FocusEvent('blur', { relatedTarget: subjectInput }));

      expect(ctrl.GetDraftSnapshot().To.map((r) => r.Address)).toEqual([
        'jordan@acme.internal',
        'second@acme.internal',
      ]);
      expect(toInput.value).toBe('');
      expect(document.activeElement).toBe(subjectInput);

      // 3. Commit via Enter key -> MUST commit third@acme.internal AND keep focus on To input!
      toInput.focus();
      toInput.value = 'third@acme.internal';
      toInput.dispatchEvent(new Event('input'));
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

      expect(ctrl.GetDraftSnapshot().To.map((r) => r.Address)).toEqual([
        'jordan@acme.internal',
        'second@acme.internal',
        'third@acme.internal',
      ]);
      expect(toInput.value).toBe('');
      expect(document.activeElement).toBe(toInput);

      // Fill Subject and Body
      subjectInput.value = 'Team Plan';
      subjectInput.dispatchEvent(new Event('input'));
      bodyInput.value = 'Please review the updated plan.';
      bodyInput.dispatchEvent(new Event('input'));

      // 4. Uncommitted INVALID recipient text blocks Send with a clear error message!
      toInput.value = 'not-a-valid-email';
      toInput.dispatchEvent(new Event('input'));
      subjectInput.focus();
      toInput.dispatchEvent(new FocusEvent('blur', { relatedTarget: subjectInput }));
      expect(toInput.value).toBe('not-a-valid-email');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();
      expect(sendSpy).not.toHaveBeenCalled();
      expect(host.querySelector('[data-testid="inbox-compose-error"]')?.textContent).toContain(
        'not-a-valid-email',
      );

      // 5. Clearing invalid text and leaving a VALID uncommitted CC address commits it automatically before Send!
      toInput.value = '';
      toInput.dispatchEvent(new Event('input'));
      ccInput.value = 'fourth@acme.internal';
      ccInput.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();

      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy.mock.calls[0]![0].To.map((r: { Address: string }) => r.Address)).toEqual([
        'jordan@acme.internal',
        'second@acme.internal',
        'third@acme.internal',
      ]);
      expect(sendSpy.mock.calls[0]![0].CC.map((r: { Address: string }) => r.Address)).toEqual([
        'fourth@acme.internal',
      ]);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('16. Cycle 4 F-1: MJInboxWorkspaceController hides cross-thread slots immediately and binds insert-draft to its source thread', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const data = createFixtureData({
      SlotContributionsThreadID: 'thread-1',
      SlotContributions: [
        {
          ExtensionDriverClass: 'DraftExt',
          Slot: 'InlineThreadSlot',
          ThreadID: 'thread-1',
          Title: 'Slots for thread-1',
          ActionLabel: 'Insert AI Draft',
          ActionDraftText: 'AI draft about thread-1',
        },
      ],
    });

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AlwaysShowEmailComposer: true },
    });
    ctrl.Mount(host);

    try {
      // On thread-1, slot renders and insert-draft button works for thread-1
      const inlineSlot = host.querySelector<HTMLElement>('[data-testid="inbox-slot-inline-thread"]')!;
      expect(inlineSlot.textContent).toContain('Slots for thread-1');
      const insertBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-slot-insert-draft"]')!;
      expect(insertBtn).not.toBeNull();

      // Switch to thread-2 -> slot scoped to thread-1 clears immediately (0px) even before host updates data!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-2"]')!.click();
      expect(inlineSlot.childElementCount).toBe(0);
      expect(host.querySelector('[data-testid="inbox-slot-insert-draft"]')).toBeNull();

      // Type in thread-2 composer and verify stale thread-1 insert-draft button click is a no-op
      const t2Area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t2Area.value = 'my own reply to Alex';
      t2Area.dispatchEvent(new Event('input'));
      insertBtn.click();
      expect(
        host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
      ).toBe('my own reply to Alex');

      // Direct L1 composer InsertDraftText with mismatched expectedThreadID also does nothing
      const composerCtrl = new MJInboxComposerController({
        Thread: data.Threads[1]!,
        Governance: data.Governance,
        CurrentUserAddress: 'claire@cheese-federation.org',
        AlwaysShowEmailComposer: true,
      });
      const composerHost = document.createElement('div');
      composerCtrl.Mount(composerHost);
      const area = composerHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      area.value = 'my own reply to Alex';
      area.dispatchEvent(new Event('input'));
      expect(composerCtrl.InsertDraftText('AI draft about thread-1', 'thread-1')).toBe(false);
      expect(composerCtrl.GetDraftSnapshot()?.BodyPlainText).toBe('my own reply to Alex');
      expect(composerCtrl.InsertDraftText('AI draft about thread-2', 'thread-2')).toBe(true);
      expect(composerCtrl.GetDraftSnapshot()?.BodyPlainText).toBe('AI draft about thread-2');
      composerCtrl.Destroy();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('17. Cycle 4 F-2: MJInboxComposeModalController blocks double-click Send during pre-send preview (in-order & reverse-order) and scopes sending state to session', async () => {
    type PreviewRes = {
      Success: boolean;
      Recipients: Array<{ Name: string; Address: string; Role?: 'To' | 'CC' | 'BCC'; IsExternal: boolean }>;
      HasExternalRecipient: boolean;
      AudienceHash: string | null;
    };

    const runDoubleClickScenario = async (order: 'in-order' | 'reverse-order' | 'failed-first') => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const data = createFixtureData();
      const pendingPreviews: Array<{ resolve: (r: PreviewRes) => void; reject: (err: Error) => void }> = [];
      const previewSpy = vi.fn(
        () =>
          new Promise<PreviewRes>((resolve, reject) => {
            pendingPreviews.push({ resolve, reject });
          }),
      );
      const sendSpy = vi.fn().mockResolvedValue({
        Success: true,
        MessageID: `msg-${order}`,
        OutboxState: 'Queued' as const,
      });

      const ctrl = new MJInboxComposeModalController({
        IsOpen: true,
        Accounts: data.Accounts,
        RecipientCandidates: data.RecipientCandidates,
        Governance: data.Governance,
        OnPreviewAudience: previewSpy,
        OnSendMessage: sendSpy,
      });
      ctrl.Mount(host);

      try {
        const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
        toInput.value = 'Elena';
        toInput.dispatchEvent(new Event('input'));
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();
        expect(pendingPreviews).toHaveLength(1);

        if (order === 'failed-first') {
          pendingPreviews[0]!.reject(new Error('transient preview failure'));
          await flushMicrotasks();
        }

        const subj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
        subj.value = `Subject ${order}`;
        subj.dispatchEvent(new Event('input'));
        const body = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
        body.value = `Body ${order}`;
        body.dispatchEvent(new Event('input'));
        const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
        ack.checked = true;
        ack.dispatchEvent(new Event('change'));

        // First click starts pre-send preview and MUST disable Send immediately
        const sendBtnBefore = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!;
        expect(sendBtnBefore.disabled).toBe(false);
        sendBtnBefore.click();

        const sendBtnDuring = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!;
        expect(sendBtnDuring.disabled).toBe(true);
        expect(sendBtnDuring.textContent).toBe('Queueing...');
        expect(pendingPreviews).toHaveLength(2);

        // Second click while preview is pending MUST NOT trigger a second preview or second send
        sendBtnDuring.click();
        expect(pendingPreviews).toHaveLength(2);
        expect(sendSpy).not.toHaveBeenCalled();

        const previewPayload = (hash: string): PreviewRes => ({
          Success: true,
          Recipients: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }],
          HasExternalRecipient: true,
          AudienceHash: hash,
        });

        if (order === 'in-order') {
          pendingPreviews[0]!.resolve(previewPayload('stale-hash-1'));
          await flushMicrotasks();
          expect(sendSpy).not.toHaveBeenCalled();
          pendingPreviews[1]!.resolve(previewPayload('server-hmac-hash-2'));
          await flushMicrotasks();
        } else if (order === 'reverse-order') {
          pendingPreviews[1]!.resolve(previewPayload('server-hmac-hash-2'));
          await flushMicrotasks();
          pendingPreviews[0]!.resolve(previewPayload('stale-hash-1'));
          await flushMicrotasks();
        } else {
          pendingPreviews[1]!.resolve(previewPayload('server-hmac-hash-2'));
          await flushMicrotasks();
        }

        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(sendSpy.mock.calls[0]![0].ExpectedAudienceHash).toBe('server-hmac-hash-2');
      } finally {
        ctrl.Destroy();
        host.remove();
      }
    };

    await runDoubleClickScenario('in-order');
    await runDoubleClickScenario('reverse-order');
    await runDoubleClickScenario('failed-first');

    // Early exits (cancelled Before event, post-preview validation failure) and session-scoped sending flag
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    let cancelBefore = true;
    const pendingSends: Array<(res: { Success: boolean; MessageID?: string; OutboxState: 'Queued' }) => void> = [];
    const sendSpy = vi.fn(
      () =>
        new Promise<{ Success: boolean; MessageID?: string; OutboxState: 'Queued' }>((resolve) => {
          pendingSends.push(resolve);
        }),
    );

    const ctrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: data.Accounts,
      RecipientCandidates: data.RecipientCandidates,
      Governance: data.Governance,
      OnBeforeSendMessage: (args) => {
        if (cancelBefore) args.Cancel = true;
      },
      OnPreviewAudience: async (req) => ({
        Success: true,
        Recipients: req.Recipients,
        HasExternalRecipient: req.Recipients.some((r) => r.IsExternal),
        AudienceHash: 'valid-hash-1',
      }),
      OnSendMessage: sendSpy,
    });
    ctrl.Mount(host);

    try {
      // 1. Cancelled BeforeSendMessage clears isSending and re-enables Send
      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput.value = 'jordan@acme.internal';
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const subj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      subj.value = 'Check cancel';
      subj.dispatchEvent(new Event('input'));
      const body = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      body.value = 'Body text';
      body.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();
      expect(sendSpy).not.toHaveBeenCalled();
      const sendAfterCancel = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!;
      expect(sendAfterCancel.disabled).toBe(false);
      expect(sendAfterCancel.textContent).toContain('Send');

      // 2. Session-scoped flag: closing & starting a new send means old session finishing cannot clear new session's flag
      cancelBefore = false;
      sendAfterCancel.click();
      await flushMicrotasks();
      expect(pendingSends).toHaveLength(1);
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.disabled).toBe(true);

      // Close modal while send #1 is still in flight, reopen, and start send #2
      ctrl.Close();
      ctrl.Open();
      const toInput2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput2.value = 'jordan@acme.internal';
      toInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const subj2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      subj2.value = 'Session 2';
      subj2.dispatchEvent(new Event('input'));
      const body2 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      body2.value = 'Session 2 body';
      body2.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();
      expect(pendingSends).toHaveLength(2);
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.disabled).toBe(true);

      // Session 1 completes -> MUST NOT clear session 2's sending flag or close session 2!
      pendingSends[0]!({ Success: true, MessageID: 'm-sess-1', OutboxState: 'Queued' });
      await flushMicrotasks();
      expect(ctrl.GetIsOpen()).toBe(true);
      const sess2Btn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!;
      expect(sess2Btn.disabled).toBe(true);
      expect(sess2Btn.textContent).toBe('Queueing...');

      // Clicking Send again while session 2 is still in flight MUST NOT start a 3rd send
      sess2Btn.click();
      expect(pendingSends).toHaveLength(2);

      // Complete session 2
      pendingSends[1]!({ Success: true, MessageID: 'm-sess-2', OutboxState: 'Queued' });
      await flushMicrotasks();
      expect(ctrl.GetIsOpen()).toBe(false);

      // 3. Validation failure after pre-send preview (server escalates another recipient to external)
      //    clears isSending, does NOT send, and surfaces the blocking error.
      let failNextPreview = true;
      const hostEsc = document.createElement('div');
      document.body.appendChild(hostEsc);
      const sendEscSpy = vi.fn();
      const ctrlEsc = new MJInboxComposeModalController({
        IsOpen: true,
        Accounts: data.Accounts,
        RecipientCandidates: data.RecipientCandidates,
        Governance: data.Governance,
        OnPreviewAudience: async (req) => {
          if (failNextPreview) {
            failNextPreview = false;
            throw new Error('initial preview failed');
          }
          return {
            Success: true,
            Recipients: req.Recipients.map((r) => ({ ...r, IsExternal: true })),
            HasExternalRecipient: true,
            AudienceHash: 'escalated-hash-1',
          };
        },
        OnSendMessage: sendEscSpy,
      });
      ctrlEsc.Mount(hostEsc);
      try {
        const toEsc = hostEsc.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
        toEsc.value = 'elena@memberorg.org, contractor@acme.internal';
        toEsc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await flushMicrotasks(); // initial preview fails, leaving ServerAudienceHash = null

        const subjEsc = hostEsc.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
        subjEsc.value = 'Escalation check';
        subjEsc.dispatchEvent(new Event('input'));
        const bodyEsc = hostEsc.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
        bodyEsc.value = 'Escalation body';
        bodyEsc.dispatchEvent(new Event('input'));
        const ackEsc = hostEsc.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
        ackEsc.checked = true;
        ackEsc.dispatchEvent(new Event('change'));

        hostEsc.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
        await flushMicrotasks();

        expect(sendEscSpy).not.toHaveBeenCalled();
        expect(hostEsc.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.textContent).toContain(
          'Send',
        );
        expect(hostEsc.querySelector('[data-testid="inbox-compose-error"]')?.textContent).toContain('Acknowledge');
      } finally {
        ctrlEsc.Destroy();
        hostEsc.remove();
      }
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('18. Cycle 4 F-3: MJInboxComposerController keeps reply and forward bodies separate across mode switches and makes SetMode a no-op when already active', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const previewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Recipients: [{ Name: 'Legal', Address: 'legal@outside.io', Role: 'To' as const, IsExternal: true }],
      HasExternalRecipient: true,
      AudienceHash: 'hmac-forward-legal',
    });

    const ctrl = new MJInboxComposerController({
      Thread: data.Threads[0]!,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnPreviewAudience: previewSpy,
    });
    ctrl.Mount(host);

    try {
      // 1. Reply -> Forward -> Reply preserves typed reply and NEVER copies forwarded block into reply
      const replyArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      replyArea.value = 'my typed reply';
      replyArea.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      const forwardArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      expect(forwardArea.value).toContain('---------- Forwarded message ----------');
      expect(forwardArea.value).toContain('Elena Vance');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      const restoredReplyArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      expect(restoredReplyArea.value).toBe('my typed reply');
      expect(restoredReplyArea.value).not.toContain('Forwarded message');

      // 2. Reply All -> Forward -> Reply All preserves typed Reply All text and NEVER copies forwarded block
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!.click();
      const replyAllArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      replyAllArea.value = 'my typed reply-all message';
      replyAllArea.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      expect(
        host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
      ).toContain('---------- Forwarded message ----------');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!.click();
      const restoredReplyAllArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      expect(restoredReplyAllArea.value).toBe('my typed reply-all message');
      expect(restoredReplyAllArea.value).not.toContain('Forwarded message');

      // 3. Clicking Forward twice with recipients and a note entered is a no-op (keeps recipients & note!)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      const fwdToInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
      fwdToInput.value = 'legal@outside.io';
      fwdToInput.dispatchEvent(new Event('change'));
      await flushMicrotasks();

      const fwdNoteArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      const customForwardText = `Please review this renewal ASAP.\n${fwdNoteArea.value}`;
      fwdNoteArea.value = customForwardText;
      fwdNoteArea.dispatchEvent(new Event('input'));

      const previewCallsBeforeSecondForward = previewSpy.mock.calls.length;
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      ctrl.SetMode('forward');

      expect(ctrl.GetDraftSnapshot()?.Mode).toBe('forward');
      expect(ctrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['legal@outside.io']);
      expect(host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!.value).toBe(
        'legal@outside.io',
      );
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        customForwardText,
      );
      expect(previewSpy.mock.calls.length).toBe(previewCallsBeforeSecondForward);

      // 4. Switching from Forward (with recipients + note) -> Reply -> Forward preserves BOTH!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'my typed reply-all message',
      );
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      expect(ctrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['legal@outside.io']);
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        customForwardText,
      );

      // 5. Empty Reply -> Forward -> Reply keeps Reply empty (never leaks generated forward block)
      ctrl.Update({ Thread: data.Threads[1]! });
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toContain(
        '---------- Forwarded message ----------',
      );
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('19. Cycle 5 F-1: composer rebuilds Reply and Reply All recipients & AudienceHash together when a newer inbound sender arrives and protects typed drafts from hash/recipient mismatch', async () => {
    const makeAliceBobThreads = () => {
      const base = createFixtureData();
      const threadAlice = {
        ...base.Threads[0]!,
        ID: 'thread-ab',
        SenderName: 'Alice Mercer',
        SenderAddress: 'alice@partner.org',
        AudienceHash: 'hmac-reply-alice',
        Participants: [
          { Name: 'Alice Mercer', Address: 'alice@partner.org', Role: 'To' as const, IsExternal: true },
          { Name: 'Dave Internal', Address: 'dave@acme.internal', Role: 'CC' as const, IsExternal: false },
        ],
        Messages: [
          {
            ID: 'msg-alice-1',
            ThreadID: 'thread-ab',
            MessageKind: 'Original' as const,
            Direction: 'Inbound' as const,
            SenderName: 'Alice Mercer',
            SenderAddress: 'alice@partner.org',
            Recipients: [
              { Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To' as const, IsExternal: false },
              { Name: 'Dave Internal', Address: 'dave@acme.internal', Role: 'CC' as const, IsExternal: false },
            ],
            Subject: 'Renewal Contract Q1',
            BodyPlainText: 'Hi team, Alice here.',
            SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
            IsExternalAudience: true,
          },
        ],
      };

      const threadWithBob = {
        ...threadAlice,
        SenderName: 'Bob Carter',
        SenderAddress: 'bob@client.io',
        AudienceHash: 'hmac-reply-bob',
        MessageCount: 2,
        LastActivityAt: '2026-12-25T10:15:00.000Z',
        Participants: [
          { Name: 'Alice Mercer', Address: 'alice@partner.org', Role: 'To' as const, IsExternal: true },
          { Name: 'Bob Carter', Address: 'bob@client.io', Role: 'To' as const, IsExternal: true },
          { Name: 'Carol Peer', Address: 'carol@acme.internal', Role: 'CC' as const, IsExternal: false },
          { Name: 'Dave Internal', Address: 'dave@acme.internal', Role: 'CC' as const, IsExternal: false },
        ],
        Messages: [
          ...threadAlice.Messages,
          {
            ID: 'msg-bob-2',
            ThreadID: 'thread-ab',
            MessageKind: 'Reply' as const,
            Direction: 'Inbound' as const,
            SenderName: 'Bob Carter',
            SenderAddress: 'bob@client.io',
            Recipients: [
              { Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To' as const, IsExternal: false },
              { Name: 'Carol Peer', Address: 'carol@acme.internal', Role: 'CC' as const, IsExternal: false },
            ],
            Subject: 'Re: Renewal Contract Q1',
            BodyPlainText: 'Jumping in — please reply directly to me, Bob.',
            SentOrReceivedAt: '2026-12-25T10:15:00.000Z',
            IsExternalAudience: true,
          },
        ],
      };
      return { base, threadAlice, threadWithBob };
    };

    // Case 1: Exact WorkspaceController repro — Alice writes, Bob replies, user clicks Reply and answers Bob
    const wsHost = document.createElement('div');
    document.body.appendChild(wsHost);
    const { base, threadAlice, threadWithBob } = makeAliceBobThreads();
    const wsSendSpy = vi.fn().mockResolvedValue({
      Success: true,
      ThreadID: 'thread-ab',
      MessageID: 'out-bob-1',
      OutboxState: 'Queued' as const,
    });
    const wsCtrl = new MJInboxWorkspaceController({
      Data: { ...base, Threads: [threadAlice, base.Threads[1]!] },
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: { OnSendReply: wsSendSpy },
    });
    wsCtrl.Mount(wsHost);

    try {
      expect(wsHost.querySelector('[data-testid="inbox-composer"]')?.textContent).toContain('alice@partner.org');

      // Bob replies on the same thread while Reply draft is still blank
      wsCtrl.UpdateData({ ...base, Threads: [threadWithBob, base.Threads[1]!] });

      // Clicking Reply (already active) or pressing 'r' keeps Bob's rebuilt recipients
      wsHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      expect(wsHost.querySelector('[data-testid="inbox-composer"]')?.textContent).toContain('bob@client.io');
      expect(wsHost.querySelector('[data-testid="inbox-composer"]')?.textContent).not.toContain('alice@partner.org');

      const wsArea = wsHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      wsArea.value = 'Thanks Bob, on it!';
      wsArea.dispatchEvent(new Event('input'));
      const wsAck = wsHost.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      wsAck.checked = true;
      wsAck.dispatchEvent(new Event('change'));
      wsHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      expect(wsSendSpy).toHaveBeenCalledTimes(1);
      const sentPayload = wsSendSpy.mock.calls[0]![0];
      expect(sentPayload.Recipients.map((r: { Address: string }) => r.Address)).toEqual(['bob@client.io']);
      expect(sentPayload.ExpectedAudienceHash).toBe('hmac-reply-bob');
    } finally {
      wsCtrl.Destroy();
      wsHost.remove();
    }

    // Case 2: Blank Reply All with newer inbound sender rebuilds To/CC, clears stale hash, refreshes server preview,
    // and preserves preview hash across unrelated Star update
    const raHost = document.createElement('div');
    document.body.appendChild(raHost);
    const raPreviewSpy = vi.fn(async (req: { Recipients: Array<{ Name: string; Address: string; Role?: 'To' | 'CC' | 'BCC'; IsExternal: boolean }> }) => ({
      Success: true,
      Recipients: req.Recipients,
      HasExternalRecipient: req.Recipients.some((r) => r.IsExternal),
      AudienceHash: req.Recipients.some((r) => r.Address === 'bob@client.io')
        ? 'hmac-replyall-bob-full'
        : 'hmac-replyall-alice-only',
    }));
    const raSendSpy = vi.fn().mockResolvedValue({
      Success: true,
      ThreadID: 'thread-ab',
      MessageID: 'out-ra-1',
      OutboxState: 'Queued' as const,
    });
    const raCtrl = new MJInboxComposerController({
      Thread: threadAlice,
      Governance: base.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnPreviewAudience: raPreviewSpy,
      OnSendReply: raSendSpy,
    });
    raCtrl.Mount(raHost);

    try {
      raHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!.click();
      await flushMicrotasks();
      expect(raCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-replyall-alice-only');
      expect(raCtrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['alice@partner.org']);

      // Pre-check external ack before Bob arrives to ensure recipient change resets ExternalAcknowledged
      const preAck = raHost.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      preAck.checked = true;
      preAck.dispatchEvent(new Event('change'));
      expect(raCtrl.GetDraftSnapshot()?.ExternalAcknowledged).toBe(true);

      // Bob arrives on the thread while Reply All draft is blank
      raCtrl.Update({ Thread: threadWithBob });
      await flushMicrotasks();

      const snapAfterBob = raCtrl.GetDraftSnapshot()!;
      expect(snapAfterBob.To.map((r) => r.Address)).toEqual(['bob@client.io']);
      // R4-H13: Reply All derives strictly from Bob's eligible anchor message (never unioning
      // dropped/historical thread.Participants like alice/dave who may have been removed or BCC'd).
      expect(snapAfterBob.CC.map((r) => r.Address)).toEqual(['carol@acme.internal']);
      expect(snapAfterBob.ExternalAcknowledged).toBe(false);
      expect(snapAfterBob.ServerAudienceHash).toBe('hmac-replyall-bob-full');

      // Unrelated Star update MUST NOT re-trigger preview or wipe ServerAudienceHash
      const previewCallsBeforeStar = raPreviewSpy.mock.calls.length;
      raCtrl.Update({ Thread: { ...threadWithBob, IsStarred: true } });
      await flushMicrotasks();
      expect(raPreviewSpy.mock.calls.length).toBe(previewCallsBeforeStar);
      expect(raCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-replyall-bob-full');

      const raArea = raHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      raArea.value = 'Replying all to Bob and team.';
      raArea.dispatchEvent(new Event('input'));
      const raAck = raHost.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      raAck.checked = true;
      raAck.dispatchEvent(new Event('change'));
      raHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      expect(raSendSpy).toHaveBeenCalledTimes(1);
      const raSent = raSendSpy.mock.calls[0]![0];
      expect(raSent.MessageKind).toBe('Reply All');
      expect(raSent.Recipients.map((r: { Address: string; Role?: string }) => `${r.Role}:${r.Address}`)).toEqual([
        'To:bob@client.io',
        'CC:carol@acme.internal',
      ]);
      expect(raSent.ExpectedAudienceHash).toBe('hmac-replyall-bob-full');
    } finally {
      raCtrl.Destroy();
      raHost.remove();
    }

    // Case 3: Typed draft keeps text & pairs existing recipients+hash (NEVER adopting Bob's hash with Alice!),
    // shows a clear recipients-changed notice, and updates cleanly when user clicks "Update recipients".
    // Also verifies returning to a thread whose blank draft changed while viewing another thread.
    const typedHost = document.createElement('div');
    document.body.appendChild(typedHost);
    const typedSendSpy = vi.fn().mockResolvedValue({
      Success: true,
      ThreadID: 'thread-ab',
      MessageID: 'out-typed-1',
      OutboxState: 'Queued' as const,
    });
    const typedCtrl = new MJInboxComposerController({
      Thread: threadAlice,
      Governance: base.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnSendReply: typedSendSpy,
    });
    typedCtrl.Mount(typedHost);

    try {
      // First check blank draft reconciliation across thread switch: view threadAlice (blank) -> thread2 -> back to threadWithBob
      typedCtrl.Update({ Thread: base.Threads[1]! });
      typedCtrl.Update({ Thread: threadWithBob });
      expect(typedCtrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['bob@client.io']);
      expect(typedCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-reply-bob');

      // Reset to fresh threadAlice on a new thread ID and type a reply to Alice before Bob arrives
      const typedAlice = { ...threadAlice, ID: 'thread-typed' };
      const typedBob = { ...threadWithBob, ID: 'thread-typed' };
      typedCtrl.Update({ Thread: typedAlice });

      const area = typedHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      area.focus();
      area.value = 'Hi Alice, here is your draft.';
      area.dispatchEvent(new Event('input'));

      // Bob arrives while user has already typed text
      typedCtrl.Update({ Thread: typedBob });

      // Text is preserved, recipients & hash STAY PAIRED on Alice (NEVER Alice + hmac-reply-bob!), and notice renders
      const snapWhileStale = typedCtrl.GetDraftSnapshot()!;
      expect(snapWhileStale.BodyPlainText).toBe('Hi Alice, here is your draft.');
      expect(snapWhileStale.To.map((r) => r.Address)).toEqual(['alice@partner.org']);
      expect(snapWhileStale.ServerAudienceHash).toBe('hmac-reply-alice');
      const noticeEl = typedHost.querySelector('[data-testid="inbox-composer-recipients-changed"]');
      expect(noticeEl?.textContent).toContain('bob@client.io');

      // Clicking "Update recipients" switches recipients + hash to Bob together while preserving typed text
      typedHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-refresh-recipients-btn"]')!.click();
      const snapRefreshed = typedCtrl.GetDraftSnapshot()!;
      expect(snapRefreshed.BodyPlainText).toBe('Hi Alice, here is your draft.');
      expect(snapRefreshed.To.map((r) => r.Address)).toEqual(['bob@client.io']);
      expect(snapRefreshed.ServerAudienceHash).toBe('hmac-reply-bob');
      expect(typedHost.querySelector('[data-testid="inbox-composer-recipients-changed"]')).toBeNull();
    } finally {
      typedCtrl.Destroy();
      typedHost.remove();
    }
  });

  it('20. Cycle 5 F-2: MJInboxThreadDetailController drops stale hovercard responses (out-of-order success, late error, denied-then-late-allowed, close/thread-change, and stale feedback)', async () => {
    type HovercardRes = {
      Allowed: boolean;
      EntityID: string;
      EntityName: string;
      RecordID: string;
      DisplayName: string;
      Fields: Record<string, string>;
      Reason?: string | null;
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const base = createFixtureData();
    const linkA = {
      ID: 'link-A',
      ThreadID: 'thread-1',
      MessageID: 'msg-1',
      EntityID: 'ent-member',
      EntityName: 'Members',
      RecordID: 'rec-A',
      DisplayName: 'Alice Mercer',
      MatchedText: 'Alice Mercer',
      State: 'Active' as const,
    };
    const linkB = {
      ID: 'link-B',
      ThreadID: 'thread-1',
      MessageID: 'msg-1',
      EntityID: 'ent-member',
      EntityName: 'Members',
      RecordID: 'rec-B',
      DisplayName: 'Bob Carter',
      MatchedText: 'Bob Carter',
      State: 'Active' as const,
    };
    const threadWithTwoLinks = {
      ...base.Threads[0]!,
      EntityLinks: [linkA, linkB],
      Messages: [
        {
          ...base.Threads[0]!.Messages[0]!,
          BodyHTML: null,
          BodyPlainText: 'Discuss Alice Mercer and Bob Carter today.',
        },
      ],
    };

    const pendingByLink = new Map<
      string,
      Array<{ resolve: (r: HovercardRes) => void; reject: (err: Error) => void }>
    >();
    const resolveSpy = vi.fn(
      (link: { ID: string }) =>
        new Promise<HovercardRes>((resolve, reject) => {
          const list = pendingByLink.get(link.ID) ?? [];
          list.push({ resolve, reject });
          pendingByLink.set(link.ID, list);
        }),
    );
    const pendingFeedback = new Map<string, Array<(ok: boolean) => void>>();
    const feedbackSpy = vi.fn(
      (linkID: string) =>
        new Promise<boolean>((resolve) => {
          const list = pendingFeedback.get(linkID) ?? [];
          list.push(resolve);
          pendingFeedback.set(linkID, list);
        }),
    );
    const openRecordSpy = vi.fn();

    const ctrl = new MJInboxThreadDetailController({
      Thread: threadWithTwoLinks,
      InspectorCollapsed: true,
      OnResolveHovercard: resolveSpy,
      OnSubmitLinkFeedback: feedbackSpy,
      OnRecordOpenRequested: openRecordSpy,
    });
    ctrl.Mount(host);

    const clickLink = (id: string) => {
      host.querySelector<HTMLButtonElement>(`[data-testid="inbox-inline-link-${id}"]`)!.click();
    };
    const popPending = (id: string) => pendingByLink.get(id)!.shift()!;

    try {
      // 1. Out-of-order success: click A, click B, B resolves first, A resolves second
      clickLink('link-A');
      clickLink('link-B');
      popPending('link-B').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-B',
        DisplayName: 'Bob Carter',
        Fields: { Role: 'CTO' },
      });
      await flushMicrotasks();

      popPending('link-A').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-A',
        DisplayName: 'Alice Mercer',
        Fields: { Role: 'CEO' },
      });
      await flushMicrotasks();

      const getPopover = () =>
        host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]');

      const pop1 = getPopover()!;
      expect(pop1).not.toBeNull();
      expect(pop1.textContent).toContain('Bob Carter');
      expect(pop1.textContent).toContain('CTO');
      expect(pop1.textContent).not.toContain('Alice Mercer');
      expect(pop1.textContent).not.toContain('CEO');

      pop1.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
      expect(openRecordSpy).toHaveBeenCalledTimes(1);
      expect(openRecordSpy.mock.calls[0]![0].RecordID).toBe('rec-B');
      expect(getPopover()).toBeNull();

      // 2. Late error: click A, click B, B resolves Allowed, A rejects -> B stays intact without error!
      clickLink('link-A');
      clickLink('link-B');
      popPending('link-B').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-B',
        DisplayName: 'Bob Carter',
        Fields: { Tier: 'Enterprise' },
      });
      await flushMicrotasks();

      popPending('link-A').reject(new Error('Late network failure for A'));
      await flushMicrotasks();

      const pop2 = getPopover()!;
      expect(pop2).not.toBeNull();
      expect(pop2.textContent).toContain('Enterprise');
      expect(pop2.textContent).not.toContain('Late network failure');

      // 3. Denied-then-late-allowed: click A, click B, B resolves Allowed=false, A resolves Allowed=true -> B stays Restricted!
      clickLink('link-A');
      clickLink('link-B');
      popPending('link-B').resolve({
        Allowed: false,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-B',
        DisplayName: 'Bob Carter',
        Fields: {},
        Reason: 'Row-Level Security denied access to Bob',
      });
      await flushMicrotasks();

      popPending('link-A').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-A',
        DisplayName: 'Alice Mercer',
        Fields: { Secret: 'Should never show' },
      });
      await flushMicrotasks();

      const pop3 = getPopover()!;
      expect(pop3).not.toBeNull();
      expect(pop3.textContent).toContain('Restricted');
      expect(pop3.textContent).toContain('Row-Level Security denied access to Bob');
      expect(pop3.textContent).not.toContain('Should never show');
      // Clicking title or open-in-new-tab on a restricted card MUST NOT emit OnRecordOpenRequested
      pop3.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
      pop3.querySelector<HTMLButtonElement>('.mj-record-preview-new-tab-btn')!.click();
      expect(openRecordSpy).toHaveBeenCalledTimes(1);

      // 4. Stale link feedback for A finishing while B is open MUST NOT close or error B's card
      clickLink('link-A');
      popPending('link-A').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-A',
        DisplayName: 'Alice Mercer',
        Fields: { Status: 'Active' },
      });
      await flushMicrotasks();
      const pop4a = getPopover()!;
      pop4a.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-confirm"]')!.click();
      clickLink('link-B');
      popPending('link-B').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-B',
        DisplayName: 'Bob Carter',
        Fields: { Status: 'Confirmed' },
      });
      await flushMicrotasks();
      pendingFeedback.get('link-A')!.shift()!(true);
      await flushMicrotasks();
      const pop4 = getPopover()!;
      expect(pop4).not.toBeNull();
      expect(pop4.textContent).toContain('Bob Carter');

      // 5. Close before resolve/reject keeps card closed
      clickLink('link-A');
      ctrl.CloseHovercard();
      popPending('link-A').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-A',
        DisplayName: 'Alice Mercer',
        Fields: { Status: 'Late after close' },
      });
      await flushMicrotasks();
      expect(getPopover()).toBeNull();

      clickLink('link-A');
      ctrl.CloseHovercard();
      popPending('link-A').reject(new Error('Late error after close'));
      await flushMicrotasks();
      expect(getPopover()).toBeNull();

      // 6. Thread change before resolve/reject keeps card closed on new thread
      clickLink('link-A');
      ctrl.Update({ Thread: base.Threads[1]! });
      popPending('link-A').resolve({
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-A',
        DisplayName: 'Alice Mercer',
        Fields: { Status: 'Late after thread change' },
      });
      await flushMicrotasks();
      expect(getPopover()).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('21. Cycle 7 F-1 & F-2: MJInboxRulesController submits only edited governance fields, preserves null on prompt clear, resets tracking on reseed/cancel, and allows relaxing user bounds within org limits', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData({
      Governance: {
        EffectivePolicy: {
          ...CreateFailClosedGovernancePolicy(),
          MaxAutoSendsPerHour: 5,
          UndoWindowSeconds: 30,
          AllowAgentDrafting: true,
          EnableAITriage: true,
          DefaultTriagePromptID: 'p-triage',
          DefaultDraftPromptID: 'p-draft',
          InternalDomains: ['acme.internal'],
        },
        LockedByTier: {
          AllowExternalAutoSend: 'Organization',
          RequireApprovalForExternal: 'Organization',
          MaxAutoSendsPerHour: 'Organization',
          UndoWindowSeconds: 'Organization',
        },
        AppliedPolicyIDs: ['org-policy-1', 'user-policy-1'],
        UserPolicyID: 'user-policy-1',
      },
    });

    let currentGovernance = data.Governance;
    const saveGovSpy = vi.fn().mockImplementation(async (patch: Record<string, unknown>) => {
      currentGovernance = {
        ...currentGovernance,
        EffectivePolicy: {
          ...currentGovernance.EffectivePolicy,
          ...patch,
        },
      };
      return {
        Success: true,
        Governance: currentGovernance,
      };
    });

    const ctrl = new MJInboxRulesController({
      IsOpen: false,
      Mode: 'governance',
      Rules: data.Rules,
      Governance: data.Governance,
      TriagePromptOptions: data.TriagePromptOptions,
      DraftPromptOptions: data.DraftPromptOptions,
      Threads: data.Threads,
      ChannelTypes: data.ChannelTypes,
      OnSaveGovernance: saveGovSpy,
    });
    ctrl.Mount(host);

    try {
      // 1. Changing ONLY UndoWindowSeconds (30 -> 15) sends a patch containing ONLY UndoWindowSeconds
      //    (no DefaultTriagePromptID, DefaultDraftPromptID, MaxAutoSendsPerHour, or booleans) and does NOT ratchet back to 30!
      ctrl.Open('governance');
      const undoInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-UndoWindowSeconds"]')!;
      undoInput.value = '15';
      undoInput.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();

      expect(saveGovSpy).toHaveBeenCalledTimes(1);
      expect(saveGovSpy.mock.calls[0]![0]).toEqual({ UndoWindowSeconds: 15 });
      expect(Object.keys(saveGovSpy.mock.calls[0]![0])).toEqual(['UndoWindowSeconds']);

      // 2. Re-opening after save reseeds dirty tracking; raising MaxAutoSendsPerHour (5 -> 20) sends ONLY MaxAutoSendsPerHour
      ctrl.Open('governance');
      const capInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-MaxAutoSendsPerHour"]')!;
      capInput.value = '20';
      capInput.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();

      expect(saveGovSpy).toHaveBeenCalledTimes(2);
      expect(saveGovSpy.mock.calls[1]![0]).toEqual({ MaxAutoSendsPerHour: 20 });
      expect(Object.keys(saveGovSpy.mock.calls[1]![0])).toEqual(['MaxAutoSendsPerHour']);

      // 3. Clearing a prompt override sends explicit `null` for ONLY that prompt field
      ctrl.Open('governance');
      const triageSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-gov-select-DefaultTriagePromptID"]')!;
      triageSelect.value = '';
      triageSelect.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();

      expect(saveGovSpy).toHaveBeenCalledTimes(3);
      expect(saveGovSpy.mock.calls[2]![0]).toEqual({ DefaultTriagePromptID: null });
      expect(Object.keys(saveGovSpy.mock.calls[2]![0])).toEqual(['DefaultTriagePromptID']);

      // 4. Clicking Save with NO edits skips OnSaveGovernance and closes cleanly (Cycle 8 F-1)
      ctrl.Open('governance');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();

      expect(saveGovSpy).toHaveBeenCalledTimes(3);
      expect(ctrl.GetIsOpen()).toBe(false);

      // 4b. Editing a field then reverting it back to its opened baseline before Save also skips OnSaveGovernance
      ctrl.Open('governance');
      const undoInputRevert = host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-UndoWindowSeconds"]')!;
      undoInputRevert.value = '45';
      undoInputRevert.dispatchEvent(new Event('input'));
      undoInputRevert.value = '15';
      undoInputRevert.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();

      expect(saveGovSpy).toHaveBeenCalledTimes(3);
      expect(ctrl.GetIsOpen()).toBe(false);

      // 5. Cancelling edits and re-opening via Update({ IsOpen: true, Mode: 'governance' }) resets dirty tracking
      ctrl.Open('governance');
      const capCancelInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-MaxAutoSendsPerHour"]')!;
      capCancelInput.value = '1';
      capCancelInput.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-cancel-btn"]')!.click();

      ctrl.Update({ IsOpen: true, Mode: 'governance' });
      const triageToggle = host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-EnableAITriage"]')!;
      triageToggle.checked = false;
      triageToggle.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();

      expect(saveGovSpy).toHaveBeenCalledTimes(4);
      expect(saveGovSpy.mock.calls[3]![0]).toEqual({ EnableAITriage: false });
      expect(Object.keys(saveGovSpy.mock.calls[3]![0])).toEqual(['EnableAITriage']);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('Slice I5 F-2: renders strictly one body per message when both BodyHTML and BodyPlainText exist, toggles cleanly with usable iframe height, and omits empty driver pill (F-5)', () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const baseThread = data.Threads[0]!;
    const dualMessage = {
      ...baseThread.Messages[0]!,
      ID: 'msg-dual',
      BodyPlainText: 'Bonjour Member Services,\n\nLine two.\n\nMerci,\nHenri Dubois',
      BodyHTML: '<p>Bonjour Member Services,</p><p>Line two.</p><p>Merci,<br/>Henri Dubois</p>',
    };
    const htmlOnlyMessage = {
      ...baseThread.Messages[0]!,
      ID: 'msg-html-only',
      BodyPlainText: '',
      BodyHTML: '<p>HTML only notice</p>',
    };
    const plainOnlyMessage = {
      ...baseThread.Messages[0]!,
      ID: 'msg-plain-only',
      BodyPlainText: 'Plain text only body',
      BodyHTML: null,
    };

    const ctrl = new MJInboxThreadDetailController({
      Thread: {
        ...baseThread,
        ChannelDisplayName: 'Local Multi-Source Fixture',
        ChannelDriverClass: 'LocalJsonMultiSource',
        SourceChannelKind: 'Email',
        Messages: [dualMessage, htmlOnlyMessage, plainOnlyMessage],
      },
    });
    ctrl.Mount(host);

    try {
      // F-5 & 1B.2/1B.3: thread header renders ONLY the friendly individual source badge (never raw driver class or "Local Multi-Source Fixture")
      const headerProvenance = host.querySelector('.mj-inbox-reader-meta .mj-inbox-entity-strip')!;
      expect(headerProvenance.textContent?.trim()).toBe('Email');
      expect(host.querySelectorAll('.mj-inbox-mono-tag')).toHaveLength(0);
      expect(headerProvenance.textContent).not.toContain('LocalJsonMultiSource');
      expect(headerProvenance.textContent).not.toContain('Local Multi-Source Fixture');

      // Earlier messages auto-collapse in multi-message threads -> expand dual & html-only cards to inspect bodies
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-msg-dual"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-msg-html-only"]')!.click();

      // F-2: dual-body card renders ONLY Rich HTML iframe by default (never duplicated with plain text)
      const dualCard = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-dual"]')!;
      expect(dualCard.querySelectorAll('.mj-inbox-msg-body')).toHaveLength(0);
      const htmlFrames = dualCard.querySelectorAll('iframe');
      expect(htmlFrames).toHaveLength(1);
      expect(htmlFrames[0]!.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
      const frameHeight = Number.parseInt(htmlFrames[0]!.style.height, 10);
      expect(frameHeight).toBeGreaterThanOrEqual(44);
      expect(frameHeight).toBeLessThan(180);
      const toggleBtn = dualCard.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-html-toggle-msg-dual"]')!;
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn.textContent).toBe('Plain Text');

      // Toggling shows ONLY plain text with no iframe duplicate and flips button to "Rich HTML"
      toggleBtn.click();
      const dualCardPlain = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-dual"]')!;
      expect(dualCardPlain.querySelectorAll('.mj-inbox-msg-body')).toHaveLength(1);
      expect(dualCardPlain.querySelectorAll('iframe')).toHaveLength(0);
      expect(
        dualCardPlain.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-html-toggle-msg-dual"]')!
          .textContent,
      ).toBe('Rich HTML');

      // HTML-only message renders ONLY the sandboxed iframe with NO toggle button
      const htmlOnlyCard = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-html-only"]')!;
      expect(htmlOnlyCard.querySelectorAll('iframe')).toHaveLength(1);
      expect(htmlOnlyCard.querySelectorAll('.mj-inbox-msg-body')).toHaveLength(0);
      expect(htmlOnlyCard.querySelector('[data-testid="inbox-msg-html-toggle-msg-html-only"]')).toBeNull();

      // Plain-text-only message renders ONLY the plain-text body with NO toggle button
      const plainOnlyCard = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-plain-only"]')!;
      expect(plainOnlyCard.querySelectorAll('.mj-inbox-msg-body')).toHaveLength(1);
      expect(plainOnlyCard.querySelectorAll('iframe')).toHaveLength(0);
      expect(plainOnlyCard.querySelector('[data-testid="inbox-msg-html-toggle-msg-plain-only"]')).toBeNull();
    } finally {
      ctrl.Destroy();
    }
  });

  it('Slice I5 1B: strips raw developer jargon from end-user UI, renders friendly individual multi-source badges, formats human entity labels, hides cancelled undo sends, and keeps driver names inside Plugins Registry modal', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const base = createFixtureData();

    const wsData: InboxWorkspaceData = {
      ...base,
      ChannelTypes: [
        ...base.ChannelTypes,
        {
          ID: 'ch-collab',
          Name: 'MJCollaboration',
          DisplayName: 'MJ Collaboration',
          DriverClass: 'MJCollaboration',
          Category: 'FirstParty',
          AuthMode: 'Native MJ Auth',
          Icon: 'fa-solid fa-users',
          IsActive: true,
          Capabilities: {
            Shape: 'Conversation',
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'Bidirectional',
            CachePolicy: 'NoCache',
            ExternalAudienceAware: false,
          },
        },
        {
          ID: 'ch-local',
          Name: 'LocalJsonMultiSource',
          DisplayName: 'Local Multi-Source Fixture',
          DriverClass: 'LocalJsonMultiSource',
          Category: 'Custom',
          AuthMode: 'Local Fixture',
          Icon: 'fa-solid fa-database',
          IsActive: true,
          Capabilities: {
            Shape: 'Mail',
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'Bidirectional',
            CachePolicy: 'NoCache',
            ExternalAudienceAware: true,
          },
        },
        {
          ID: 'ch-forum',
          Name: 'BizAppsCommunityForum',
          DisplayName: 'Community Forum DMs (OpenApp)',
          DriverClass: 'BizAppsCommunityForum',
          Category: 'OpenApp',
          AuthMode: 'Native MJ Auth',
          Icon: 'fa-solid fa-comments',
          IsActive: true,
          Capabilities: {
            Shape: 'Conversation',
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'Bidirectional',
            CachePolicy: 'NoCache',
            ExternalAudienceAware: true,
          },
        },
      ],
      Accounts: [
        ...base.Accounts,
        {
          ...base.Accounts[0]!,
          ID: 'acct-local',
          ChannelTypeID: 'ch-local',
          ChannelTypeName: 'Local Multi-Source Fixture',
          DriverClass: 'LocalJsonMultiSource',
          DisplayLabel: 'Executive Multi-Source',
          AddressOrHandle: 'exec@acme.internal',
          IsActive: true,
        },
      ],
      Threads: [
        {
          ...base.Threads[0]!,
          ID: 'thr-email',
          ChannelTypeID: 'ch-local',
          ChannelDisplayName: 'Local Multi-Source Fixture',
          ChannelDriverClass: 'LocalJsonMultiSource',
          SourceChannelKind: 'Email',
          EntityLinks: [
            {
              ID: 'lnk-user',
              ThreadID: 'thr-email',
              MessageID: 'msg-1',
              EntityID: 'ent-users',
              EntityName: 'MJ: Users',
              RecordID: 'usr-1',
              DisplayName: 'Henri Dubois',
              MatchedText: 'Henri Dubois',
              State: 'Active',
            },
            {
              ID: 'lnk-comp',
              ThreadID: 'thr-email',
              MessageID: 'msg-1',
              EntityID: 'ent-companies',
              EntityName: 'MJ: Companies',
              RecordID: 'comp-1',
              DisplayName: 'Fromagerie Saint-Clair',
              MatchedText: 'Fromagerie Saint-Clair',
              State: 'Active',
            },
          ],
          Messages: [
            {
              ...base.Threads[0]!.Messages[0]!,
              ID: 'msg-1',
              BodyPlainText: 'Bonjour from Henri Dubois at Fromagerie Saint-Clair.',
              OutboxState: 'None',
            },
          ],
        },
        {
          ...base.Threads[1]!,
          ID: 'thr-slack',
          ChannelTypeID: 'ch-local',
          ChannelDisplayName: 'Local Multi-Source Fixture',
          ChannelDriverClass: 'LocalJsonMultiSource',
          SourceChannelKind: 'Slack',
          Subject: '#member-inbox-triage',
        },
        {
          ...base.Threads[1]!,
          ID: 'thr-teams',
          ChannelTypeID: 'ch-local',
          ChannelDisplayName: 'Local Multi-Source Fixture',
          ChannelDriverClass: 'LocalJsonMultiSource',
          SourceChannelKind: 'Teams',
          Subject: 'Marketing & Comms',
        },
        {
          ...base.Threads[1]!,
          ID: 'thr-cal',
          ChannelTypeID: 'ch-local',
          ChannelDisplayName: 'Local Multi-Source Fixture',
          ChannelDriverClass: 'LocalJsonMultiSource',
          SourceChannelKind: 'Calendar',
          Subject: 'Sponsorship Amendment Review',
        },
      ],
    };

    const ctrl = new MJInboxWorkspaceController({
      Data: wsData,
      Callbacks: {
        OnResolveHovercard: async (link) => ({
          Allowed: true,
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: link.DisplayName,
          Fields: { Name: link.DisplayName },
        }),
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Left sidebar hides ALL raw driver class names and developer fixture labels
      const railText = host.querySelector('.mj-inbox-rail')?.textContent ?? '';
      expect(railText).not.toContain('OutlookGraph');
      expect(railText).not.toContain('MJCollaboration');
      expect(railText).not.toContain('LocalJsonMultiSource');
      expect(railText).not.toContain('BizAppsCommunityForum');
      expect(railText).not.toContain('Local Multi-Source Fixture');
      expect(railText).toContain('Email, Slack & Teams');
      expect(railText).toContain('Community Forum DMs');

      // 2. Thread rows display friendly individual source badges (Email, Slack, Teams, Calendar)
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-email"] .mj-inbox-chip')?.textContent).toBe('Email');
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-slack"] .mj-inbox-chip')?.textContent).toBe('Slack');
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-teams"] .mj-inbox-chip')?.textContent).toBe('Teams');
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-cal"] .mj-inbox-chip')?.textContent).toBe('Calendar');
      const streamText = host.querySelector('[data-testid="inbox-thread-list"]')?.textContent ?? '';
      expect(streamText).not.toContain('Local Multi-Source Fixture');

      // 3. Thread detail header hides raw driver pills and docked right-rail cards format human entity names without "MJ: " prefixes
      const detailHeaderText = host.querySelector('.mj-inbox-reader-header')?.textContent ?? '';
      expect(detailHeaderText).not.toContain('LocalJsonMultiSource');
      expect(detailHeaderText).not.toContain('MJ: Users:');
      expect(detailHeaderText).not.toContain('MJ: Companies:');
      await flushMicrotasks();
      expect(host.querySelector('[data-testid="inbox-record-lnk-user"]')?.textContent).toContain('Henri Dubois');
      expect(host.querySelector('[data-testid="inbox-record-lnk-comp"]')?.textContent).toContain(
        'Fromagerie Saint-Clair',
      );

      // 4. Primary message renders cleanly
      expect(host.querySelector('[data-testid="inbox-msg-msg-1"]')).not.toBeNull();

      // 5. Docked universal MJRecordPreviewCardController strips "MJ: " prefix from entity badge
      const compCard = host.querySelector<HTMLElement>(
        '[data-testid="inbox-record-lnk-comp"] [data-mj-ui-name="MJRecordPreviewCardController"]',
      );
      expect(compCard).not.toBeNull();
      const hovercardText = compCard?.textContent ?? '';
      expect(hovercardText).toContain('Fromagerie Saint-Clair');
      expect(hovercardText).toContain('Companies');
      expect(hovercardText).not.toContain('MJ: Companies');

      // 6. Attach-to-Record modal uses calm plain English, clean human targets, and friendly destination labels
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
      const attachModal = host.querySelector<HTMLElement>('[data-testid="inbox-attach-modal"]')!;
      expect(attachModal.textContent).toContain('Click highlighted spans to redact sensitive details before sharing.');
      expect(attachModal.textContent).not.toContain('TextQuoteAnchor');
      expect(attachModal.textContent).not.toContain('Promotion Sink (@RegisterClass)');
      expect(attachModal.textContent).toContain('Share Destination');
      const targetOpts = [...attachModal.querySelectorAll<HTMLOptionElement>('[data-testid="inbox-attach-target-select"] option')].map(
        (o) => o.textContent,
      );
      expect(targetOpts).toContain('Henri Dubois');
      expect(targetOpts).toContain('Fromagerie Saint-Clair');
      expect(targetOpts.join(' ')).not.toContain('MJ: Users');
      expect(targetOpts.join(' ')).not.toContain('MJ: Companies');
      const sinkOpts = [...attachModal.querySelectorAll<HTMLOptionElement>('[data-testid="inbox-attach-sink-select"] option')].map(
        (o) => o.textContent,
      );
      expect(sinkOpts).toEqual(['Shared Snapshot']);
      expect(sinkOpts.join(' ')).not.toContain('CoreInboxSnapshot');
      attachModal.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-close"]')!.click();

      // 7. Connected Accounts & Channels modal uses calm copy in headers/subtitles (no @RegisterClass jargon)
      ctrl.OpenChannelRegistry();
      const registryModal = host.querySelector<HTMLElement>('[data-testid="inbox-channel-registry-modal"]')!;
      expect(registryModal.textContent).toContain(
        'Manage email, chat, and team channel sources synced into your Unified Inbox.',
      );
      expect(registryModal.textContent).not.toContain('@RegisterClass');
      expect(registryModal.textContent).not.toContain('BaseInboxChannelProvider');
      expect(registryModal.textContent).not.toContain('Type-Table');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('Cycle 4 F-1a: reply/forward Undo restores body, mode, recipients, and attachments into thread composer and hides only the restored undone message', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const cancelSpy = vi.fn(async () => true);
    const discardSpy = vi.fn(async () => true);
    const sendReplySpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thread-1',
        MessageID: 'msg-queued-fwd-1',
        OutboxState: 'Queued' as const,
        OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
      })
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thread-1',
        MessageID: 'msg-queued-fwd-2',
        OutboxState: 'Queued' as const,
        OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
      });

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnSendReply: sendReplySpy,
        OnCancelUndoOutbox: cancelSpy,
        OnDiscardDraft: discardSpy,
      },
    });
    ctrl.Mount(host);

    try {
      // Switch to Forward mode, enter recipient & body, acknowledge external, and queue send
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      const fwdTo = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
      fwdTo.value = 'legal@outside.example';
      fwdTo.dispatchEvent(new Event('change'));

      const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      textarea.value = 'Please review the attached renewal terms before Friday.';
      textarea.dispatchEvent(new Event('input'));

      const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack.checked = true;
      ack.dispatchEvent(new Event('change'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      expect(sendReplySpy).toHaveBeenCalledTimes(1);
      // Composer reset after queueing
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');

      // Simulate server hydrating the queued message before Undo
      ctrl.UpdateData({
        ...data,
        Threads: data.Threads.map((t) =>
          t.ID === 'thread-1'
            ? {
                ...t,
                Messages: [
                  ...t.Messages,
                  {
                    ID: 'msg-queued-fwd-1',
                    ThreadID: 'thread-1',
                    MessageKind: 'Forward' as const,
                    Direction: 'Outbound' as const,
                    SenderName: 'Claire',
                    SenderAddress: 'claire@cheese-federation.org',
                    Recipients: [
                      { Name: 'legal@outside.example', Address: 'legal@outside.example', Role: 'To' as const, IsExternal: true },
                    ],
                    Subject: 'Fwd: Renewal Contract Q1',
                    BodyPlainText: 'Please review the attached renewal terms before Friday.',
                    SentOrReceivedAt: '2026-12-25T10:05:00.000Z',
                    IsExternalAudience: true,
                    OutboxState: 'Queued' as const,
                  },
                ],
              }
            : t,
        ),
      });

      // Click Undo on the inline Queued message card inside the thread stream (no duplicate floating toast)
      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
      const undoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-queued-fwd-1"]')!;
      expect(undoBtn).not.toBeNull();
      undoBtn.click();
      await flushMicrotasks();

      expect(cancelSpy).toHaveBeenCalledWith('msg-queued-fwd-1');
      // Restored mode (Forward), recipient, and exact body text into composer!
      expect(
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!.value,
      ).toBe('legal@outside.example');
      expect(
        host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
      ).toBe('Please review the attached renewal terms before Friday.');

      // Undone message whose text WAS restored is hidden from the thread detail list (no duplicate card)
      expect(host.querySelector('[data-testid="inbox-msg-msg-queued-fwd-1"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-msg-msg-1"]')).not.toBeNull();

      // Re-sending after edit discards the superseded cancelled draft cleanly
      const ack2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack2.checked = true;
      ack2.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      expect(sendReplySpy).toHaveBeenCalledTimes(2);
      expect(discardSpy).toHaveBeenCalledWith('msg-queued-fwd-1');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('Cycle 4 F-1b: compose Undo reopens Compose modal with Account, To/CC/BCC, Subject, Body, and Attachments', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData({
      Accounts: [
        {
          ID: 'acct-1',
          ChannelTypeID: 'ch-outlook',
          ChannelTypeName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Work Outlook',
          AddressOrHandle: 'claire@cheese-federation.org',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
        {
          ID: 'acct-2',
          ChannelTypeID: 'ch-outlook',
          ChannelTypeName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Shared Support',
          AddressOrHandle: 'support@acme.internal',
          AccountScope: 'OrgShared',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
    });

    const sendMsgSpy = vi.fn().mockResolvedValue({
      Success: true,
      ThreadID: 'thread-new-1',
      MessageID: 'msg-compose-1',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    });
    const cancelSpy = vi.fn(async () => true);

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnSendMessage: sendMsgSpy,
        OnCancelUndoOutbox: cancelSpy,
      },
    });
    ctrl.Mount(host);

    try {
      ctrl.OpenComposeModal();
      const acctSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      acctSelect.value = 'acct-2';
      acctSelect.dispatchEvent(new Event('change'));

      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput.value = 'Elena';
      toInput.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();

      const ccInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-cc"]')!;
      ccInput.value = 'Jordan';
      ccInput.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cc-cand-2"]')!.click();

      const bccInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-bcc"]')!;
      bccInput.value = 'audit@acme.internal';
      bccInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      const fileInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-attachment-input"]')!;
      const file = new File(['proposal body'], 'proposal.txt', { type: 'text/plain' });
      Object.defineProperty(fileInput, 'files', {
        value: { length: 1, item: (i: number) => (i === 0 ? file : null), 0: file },
        configurable: true,
      });
      fileInput.dispatchEvent(new Event('change'));
      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent).toContain('proposal.txt');
      });

      const subj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      subj.value = 'Keynote Sponsorship Proposal';
      subj.dispatchEvent(new Event('input'));

      const body = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      body.value = 'Hello Elena — attaching our Q1 sponsorship brief.';
      body.dispatchEvent(new Event('input'));

      const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
      ack.checked = true;
      ack.dispatchEvent(new Event('change'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();

      // Modal closed after queuing (no duplicate floating Queued toast)
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-compose-modal"]')?.dataset['open']).toBe('false');
      expect(host.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();

      // Trigger Undo via keyboard shortcut 'z' -> Compose modal reopens with EVERY field restored!
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
      await flushMicrotasks();

      expect(cancelSpy).toHaveBeenCalledWith('msg-compose-1');
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-compose-modal"]')?.dataset['open']).toBe('true');
      expect(host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!.value).toBe('acct-2');
      expect(host.querySelector('[data-testid="inbox-compose-chip-to-elena@memberorg.org"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-chip-cc-jordan@acme.internal"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-compose-chip-bcc-audit@acme.internal"]')).not.toBeNull();
      expect(host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!.value).toBe(
        'Keynote Sponsorship Proposal',
      );
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!.value).toBe(
        'Hello Elena — attaching our Q1 sponsorship brief.',
      );
      expect(host.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent).toContain('proposal.txt');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('Cycle 4 F-1c: Undo NEVER overwrites newer text typed in the thread composer or in a reopened Compose modal', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const cancelSpy = vi.fn(async () => true);
    const sendReplySpy = vi.fn().mockResolvedValue({
      Success: true,
      ThreadID: 'thread-1',
      MessageID: 'msg-undo-dirty-1',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    });
    const sendMsgSpy = vi.fn().mockResolvedValue({
      Success: true,
      MessageID: 'msg-compose-dirty-1',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    });

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnSendReply: sendReplySpy,
        OnSendMessage: sendMsgSpy,
        OnCancelUndoOutbox: cancelSpy,
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Reply Undo must NOT clobber newer text typed into composer
      const area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      area.value = 'First reply text before undo';
      area.dispatchEvent(new Event('input'));
      const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack.checked = true;
      ack.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      // User immediately starts typing newer text before clicking inline Undo
      const newerArea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      newerArea.value = 'Newer reply text that MUST NOT be clobbered!';
      newerArea.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-undo-dirty-1"]')!.click();
      await flushMicrotasks();

      // Newer composer text stays intact!
      expect(
        host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
      ).toBe('Newer reply text that MUST NOT be clobbered!');
      // Because the undone text was NOT restored into the composer, the cancelled card stays visible with Edit/Discard
      const cancelledCard = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-undo-dirty-1"]')!;
      expect(cancelledCard).not.toBeNull();
      expect(cancelledCard.textContent).toContain('Not sent');
      expect(cancelledCard.textContent).toContain('First reply text before undo');
      expect(cancelledCard.querySelector('[data-testid="inbox-msg-edit-msg-undo-dirty-1"]')).not.toBeNull();
      expect(cancelledCard.querySelector('[data-testid="inbox-msg-discard-msg-undo-dirty-1"]')).not.toBeNull();

      // 2. Compose Undo must NOT clobber newer text typed in a freshly opened Compose modal
      ctrl.OpenComposeModal();
      const toIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toIn.value = 'Jordan';
      toIn.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-2"]')!.click();
      const subjIn = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      subjIn.value = 'Original Compose Subject';
      subjIn.dispatchEvent(new Event('input'));
      const bodyIn = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      bodyIn.value = 'Original Compose Body';
      bodyIn.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();

      // Reopen Compose and type newer content before clicking Undo
      ctrl.OpenComposeModal();
      const newerSubj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      newerSubj.value = 'Brand New Draft Subject';
      newerSubj.dispatchEvent(new Event('input'));
      const newerBody = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
      newerBody.value = 'Brand New Draft Body';
      newerBody.dispatchEvent(new Event('input'));

      await ctrl.CancelQueuedMessage('msg-compose-dirty-1');
      await flushMicrotasks();

      expect(host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!.value).toBe(
        'Brand New Draft Subject',
      );
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!.value).toBe(
        'Brand New Draft Body',
      );
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('Cycle 4 F-1d: server-cancelled and approval-rejected messages show Not sent card with OutboxError, body, Edit, and Discard (never filtered out)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const serverCancelledMsg = {
      ID: 'msg-srv-cancel-1',
      ThreadID: 'thread-1',
      MessageKind: 'Reply All' as const,
      Direction: 'Outbound' as const,
      SenderName: 'Claire',
      SenderAddress: 'claire@cheese-federation.org',
      Recipients: [
        { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To' as const, IsExternal: true },
        { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'CC' as const, IsExternal: false },
      ],
      Subject: 'Re: Renewal Contract Q1',
      BodyPlainText: 'Blocked reply text that must stay visible to the user.',
      SentOrReceivedAt: '2026-12-25T10:15:00.000Z',
      IsExternalAudience: true,
      OutboxState: 'Cancelled' as const,
      OutboxError: 'Account or channel type is inactive at dispatch.',
      IsDraft: true,
    };

    // 1. Standalone MJInboxThreadDetailController repro (exact F-1 repro!)
    const standaloneDetail = new MJInboxThreadDetailController({
      Thread: {
        ...data.Threads[0]!,
        Messages: [...data.Threads[0]!.Messages, serverCancelledMsg],
      },
      // Even if a message ID were in HiddenUndoneMessageIDs, non-empty OutboxError MUST NEVER be hidden!
      HiddenUndoneMessageIDs: ['msg-srv-cancel-1'],
    });
    standaloneDetail.Mount(host);
    try {
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-srv-cancel-1"]')!;
      expect(card).not.toBeNull();
      expect(card.textContent).toContain('Not sent');
      expect(card.textContent).toContain('Account or channel type is inactive at dispatch.');
      expect(card.textContent).toContain('Blocked reply text that must stay visible to the user.');
      expect(card.querySelector('[data-testid="inbox-msg-edit-msg-srv-cancel-1"]')).not.toBeNull();
      expect(card.querySelector('[data-testid="inbox-msg-discard-msg-srv-cancel-1"]')).not.toBeNull();
    } finally {
      standaloneDetail.Destroy();
    }

    // 2. Full MJInboxWorkspaceController: Edit loads into composer (preserving Reply All & recipients), Discard calls OnDiscardDraft and removes card
    const discardSpy = vi.fn(async () => true);
    const approvalRejectedMsg = {
      ...serverCancelledMsg,
      ID: 'msg-approval-rejected-1',
      OutboxError: "Approval request ended with status 'Rejected'.",
      BodyPlainText: 'Reply awaiting approval that was rejected.',
    };
    const wsCtrl = new MJInboxWorkspaceController({
      Data: {
        ...data,
        Threads: data.Threads.map((t) =>
          t.ID === 'thread-1'
            ? { ...t, Messages: [...t.Messages, approvalRejectedMsg] }
            : t,
        ),
      },
      Callbacks: { OnDiscardDraft: discardSpy },
    });
    wsCtrl.Mount(host);
    try {
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-approval-rejected-1"]')!;
      expect(card).not.toBeNull();
      expect(card.textContent).toContain('Not sent');
      expect(card.textContent).toContain("Approval request ended with status 'Rejected'.");
      expect(card.textContent).toContain('Reply awaiting approval that was rejected.');

      // Click Edit -> restores body and Reply All mode into composer while keeping the error banner visible
      card.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-approval-rejected-1"]')!.click();
      expect(
        host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
      ).toBe('Reply awaiting approval that was rejected.');
      expect(
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-replyAll"]')!.getAttribute('aria-pressed'),
      ).toBe('true');
      expect(host.querySelector('[data-testid="inbox-msg-msg-approval-rejected-1"]')).not.toBeNull();

      // Click Discard -> invokes OnDiscardDraft and removes the Not sent card
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-discard-msg-approval-rejected-1"]')!.click();
      await flushMicrotasks();
      expect(discardSpy).toHaveBeenCalledWith('msg-approval-rejected-1');
      expect(host.querySelector('[data-testid="inbox-msg-msg-approval-rejected-1"]')).toBeNull();
    } finally {
      wsCtrl.Destroy();
      host.remove();
    }
  });

  it('Cycle 5 F-1 (L1): editing & re-sending a cancelled message with a server-stored attachment uses OnSendDraft without discarding, and fails visibly without OnSendDraft or on account switch', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData({
      Accounts: [
        {
          ID: 'acct-1',
          ChannelTypeID: 'ch-outlook',
          ChannelTypeName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Work Outlook',
          AddressOrHandle: 'claire@cheese-federation.org',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
        {
          ID: 'acct-2',
          ChannelTypeID: 'ch-outlook',
          ChannelTypeName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Shared Support',
          AddressOrHandle: 'support@acme.internal',
          AccountScope: 'OrgShared',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      Threads: [
        {
          ID: 'thread-compose-cancelled',
          AccountID: 'acct-1',
          ChannelTypeID: 'ch-outlook',
          ChannelDisplayName: 'Outlook Mail',
          ChannelDriverClass: 'OutlookGraph',
          ChannelCategory: 'FirstParty',
          ChannelShape: 'Mail',
          Subject: 'Signed Contract',
          Snippet: 'Please find contract attached.',
          SenderName: 'Claire',
          SenderAddress: 'claire@cheese-federation.org',
          Participants: [
            { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
          ],
          LastActivityAt: '2026-12-25T10:00:00.000Z',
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
          PromotionState: 'None',
          EntityLinks: [],
          Messages: [
            {
              ID: 'msg-cancelled-att-1',
              ThreadID: 'thread-compose-cancelled',
              MessageKind: 'Original',
              Direction: 'Outbound',
              SenderName: 'Claire',
              SenderAddress: 'claire@cheese-federation.org',
              Recipients: [
                { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
              ],
              Subject: 'Signed Contract',
              BodyPlainText: 'Please find contract attached.',
              SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
              IsExternalAudience: false,
              OutboxState: 'Cancelled',
              OutboxError: 'Approval rejected',
              IsDraft: true,
              Attachments: [
                {
                  ID: 'att-contract-1',
                  FileName: 'contract.pdf',
                  ContentType: 'application/pdf',
                  SizeBytes: 24576,
                  // Intentionally NO ContentBase64 (server holds bytes in MetadataJSON.outboundAttachments)
                },
              ],
            },
          ],
        },
      ],
    });

    // Part 1: Host WITHOUT OnSendDraft -> MUST NOT call OnSendMessage or OnDiscardDraft; MUST show visible error!
    const sendMsgNoDraftSpy = vi.fn(async () => ({
      Success: true,
      MessageID: 'bad-new-msg',
      OutboxState: 'Queued' as const,
    }));
    const discardNoDraftSpy = vi.fn(async () => true);
    const ctrlNoDraft = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnSendMessage: sendMsgNoDraftSpy,
        OnDiscardDraft: discardNoDraftSpy,
      },
    });
    ctrlNoDraft.Mount(host);
    try {
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-cancelled-att-1"]')!.click();
      expect(host.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent).toContain('contract.pdf');

      // Switching From Account away from acct-1 blocks visibly with error message!
      const acctSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      acctSelect.value = 'acct-2';
      acctSelect.dispatchEvent(new Event('change'));
      expect(host.querySelector('[data-testid="inbox-compose-error"]')?.textContent).toContain('contract.pdf');
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.disabled).toBe(true);

      // Switch back to acct-1 and click Send -> still blocked because host has no OnSendDraft!
      acctSelect.value = 'acct-1';
      acctSelect.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();
      expect(sendMsgNoDraftSpy).not.toHaveBeenCalled();
      expect(discardNoDraftSpy).not.toHaveBeenCalled();
      expect(host.querySelector('[data-testid="inbox-compose-error"]')?.textContent).toContain('contract.pdf');
    } finally {
      ctrlNoDraft.Destroy();
    }

    // Part 2: Host WITH OnSendDraft -> re-sends existing row via OnSendDraft with StoredOnDraftMessageID intact, NEVER calls OnSendMessage or OnDiscardDraft!
    const sendMsgSpy = vi.fn(async () => ({ Success: true, OutboxState: 'Queued' as const }));
    const discardSpy = vi.fn(async () => true);
    const sendDraftSpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 'thread-compose-cancelled',
      MessageID: 'msg-cancelled-att-1',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    }));
    const ctrlWithDraft = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnSendMessage: sendMsgSpy,
        OnSendDraft: sendDraftSpy,
        OnDiscardDraft: discardSpy,
      },
    });
    ctrlWithDraft.Mount(host);
    try {
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-cancelled-att-1"]')!.click();
      const subj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
      subj.value = 'Signed Contract (Revised)';
      subj.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();

      expect(sendDraftSpy).toHaveBeenCalledTimes(1);
      const sentPayload = sendDraftSpy.mock.calls[0]![0];
      expect(sentPayload.MessageID).toBe('msg-cancelled-att-1');
      expect(sentPayload.Subject).toBe('Signed Contract (Revised)');
      expect(sentPayload.Attachments).toHaveLength(1);
      expect(sentPayload.Attachments[0]!.ID).toBe('att-contract-1');
      expect(sentPayload.Attachments[0]!.StoredOnDraftMessageID).toBe('msg-cancelled-att-1');
      expect(sendMsgSpy).not.toHaveBeenCalled();
      expect(discardSpy).not.toHaveBeenCalled();
    } finally {
      ctrlWithDraft.Destroy();
      host.remove();
    }
  });

  it('Cycle 5 F-2 (L1): Queued, Sending, and Pending Approval show visible status labels; elapsed undo window triggers bounded OnOutboxWindowElapsed and shows Not sent card + error toast', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const detail = new MJInboxThreadDetailController({
      Thread: {
        ...data.Threads[0]!,
        Messages: [
          ...data.Threads[0]!.Messages,
          {
            ID: 'msg-queued-label',
            ThreadID: 'thread-1',
            MessageKind: 'Reply',
            Direction: 'Outbound',
            SenderName: 'Claire',
            SenderAddress: 'claire@cheese-federation.org',
            Recipients: [],
            Subject: 'Re: Renewal Contract Q1',
            BodyPlainText: 'Queued body',
            SentOrReceivedAt: '2026-12-25T10:05:00.000Z',
            IsExternalAudience: false,
            OutboxState: 'Queued',
          },
          {
            ID: 'msg-sending-label',
            ThreadID: 'thread-1',
            MessageKind: 'Reply',
            Direction: 'Outbound',
            SenderName: 'Claire',
            SenderAddress: 'claire@cheese-federation.org',
            Recipients: [],
            Subject: 'Re: Renewal Contract Q1',
            BodyPlainText: 'Sending body',
            SentOrReceivedAt: '2026-12-25T10:06:00.000Z',
            IsExternalAudience: false,
            OutboxState: 'Sending',
          },
          {
            ID: 'msg-approval-label',
            ThreadID: 'thread-1',
            MessageKind: 'Reply',
            Direction: 'Outbound',
            SenderName: 'Claire',
            SenderAddress: 'claire@cheese-federation.org',
            Recipients: [],
            Subject: 'Re: Renewal Contract Q1',
            BodyPlainText: 'Approval body',
            SentOrReceivedAt: '2026-12-25T10:07:00.000Z',
            IsExternalAudience: true,
            OutboxState: 'Pending Approval',
          },
        ],
      },
    });
    detail.Mount(host);
    try {
      expect(host.querySelector('[data-testid="inbox-msg-status-badge-msg-queued-label"]')?.textContent).toBe('Queued');
      expect(host.querySelector('[data-testid="inbox-msg-status-msg-queued-label"]')?.textContent).toContain('not sent yet');
      expect(host.querySelector('[data-testid="inbox-msg-status-badge-msg-sending-label"]')?.textContent).toBe('Sending');
      expect(host.querySelector('[data-testid="inbox-msg-status-badge-msg-approval-label"]')?.textContent).toBe('Pending Approval');
    } finally {
      detail.Destroy();
    }

    // Full workspace: undo window ends without Undo -> bounded retry -> Cancelled + OutboxError shows card & error toast
    let pollCount = 0;
    const onElapsedSpy = vi.fn(async () => {
      pollCount++;
      if (pollCount === 1) {
        return {
          ID: 'msg-settled-1',
          ThreadID: 'thread-2',
          MessageKind: 'Reply' as const,
          Direction: 'Outbound' as const,
          SenderName: 'Claire',
          SenderAddress: 'claire@cheese-federation.org',
          Recipients: [{ Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'To' as const, IsExternal: false }],
          Subject: 'Re: Internal Team Sync',
          BodyPlainText: 'See you Friday.',
          SentOrReceivedAt: '2026-12-25T10:20:00.000Z',
          IsExternalAudience: false,
          OutboxState: 'Queued' as const,
        };
      }
      return {
        ID: 'msg-settled-1',
        ThreadID: 'thread-2',
        MessageKind: 'Reply' as const,
        Direction: 'Outbound' as const,
        SenderName: 'Claire',
        SenderAddress: 'claire@cheese-federation.org',
        Recipients: [{ Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'To' as const, IsExternal: false }],
        Subject: 'Re: Internal Team Sync',
        BodyPlainText: 'See you Friday.',
        SentOrReceivedAt: '2026-12-25T10:20:00.000Z',
        IsExternalAudience: false,
        OutboxState: 'Cancelled' as const,
        OutboxError: 'Dispatch blocked: channel policy denied.',
        IsDraft: true,
      };
    });

    const ws = new MJInboxWorkspaceController({
      Data: createFixtureData({ InitialThreadID: 'thread-2' }),
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      OutboxSettlementRetryDelayMs: 15,
      Callbacks: {
        OnSendReply: async () => ({
          Success: true,
          ThreadID: 'thread-2',
          MessageID: 'msg-settled-1',
          OutboxState: 'Queued',
          OutboxSendsAt: new Date(Date.now() + 25).toISOString(),
        }),
        OnOutboxWindowElapsed: onElapsedSpy,
      },
    });
    ws.Mount(host);
    try {
      const ta = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      ta.value = 'See you Friday.';
      ta.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      await vi.waitFor(
        () => {
          expect(onElapsedSpy).toHaveBeenCalledTimes(2);
          const card = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-settled-1"]');
          expect(card?.textContent).toContain('Not sent');
          expect(card?.textContent).toContain('Dispatch blocked: channel policy denied.');
          expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent).toContain(
            'Dispatch blocked: channel policy denied.',
          );
        },
        { timeout: 1500 },
      );
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 5 F-3 (L1): persisted drafts (IsDraft=true, OutboxState=None) render Draft — not sent card with Edit and Discard, never like a sent message', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const persistedDraftMsg = {
      ID: 'msg-agent-draft-1',
      ThreadID: 'thread-1',
      MessageKind: 'Reply' as const,
      Direction: 'Outbound' as const,
      SenderName: 'Unknown',
      SenderAddress: '',
      Recipients: [
        { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To' as const, IsExternal: true },
      ],
      Subject: 'Re: Renewal Contract Q1',
      BodyPlainText: 'Proposed agent draft reply awaiting human review.',
      SentOrReceivedAt: '2026-12-25T10:30:00.000Z',
      IsExternalAudience: true,
      OutboxState: 'None' as const,
      IsDraft: true,
    };

    const sendDraftSpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 'thread-1',
      MessageID: 'msg-agent-draft-1',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    }));
    const discardSpy = vi.fn(async () => true);

    const ws = new MJInboxWorkspaceController({
      Data: {
        ...data,
        Threads: data.Threads.map((t) =>
          t.ID === 'thread-1' ? { ...t, Messages: [...t.Messages, persistedDraftMsg] } : t,
        ),
      },
      Callbacks: {
        OnSendDraft: sendDraftSpy,
        OnDiscardDraft: discardSpy,
      },
    });
    ws.Mount(host);
    try {
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-agent-draft-1"]')!;
      expect(card).not.toBeNull();
      expect(card.className).toContain('mj-inbox-msg-card-draft');
      expect(card.dataset['draft']).toBe('true');
      expect(card.querySelector('[data-testid="inbox-msg-draft-badge-msg-agent-draft-1"]')?.textContent).toBe(
        'Draft — not sent',
      );
      expect(card.querySelector('[data-testid="inbox-msg-draft-msg-agent-draft-1"]')?.textContent).toContain(
        'Draft — not sent',
      );
      expect(card.textContent).not.toContain('Unknown');
      expect(card.textContent).toContain('Proposed agent draft reply awaiting human review.');
      expect(card.querySelector('[data-testid="inbox-msg-edit-msg-agent-draft-1"]')).not.toBeNull();
      expect(card.querySelector('[data-testid="inbox-msg-discard-msg-agent-draft-1"]')).not.toBeNull();

      // Edit loads into composer, and Send uses OnSendDraft (never DiscardDraft!)
      card.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-agent-draft-1"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'Proposed agent draft reply awaiting human review.',
      );
      const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
      ack.checked = true;
      ack.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      expect(sendDraftSpy).toHaveBeenCalledTimes(1);
      expect(sendDraftSpy.mock.calls[0]![0].MessageID).toBe('msg-agent-draft-1');
      expect(discardSpy).not.toHaveBeenCalled();
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 5 F-4 (L1): Forward-then-Reply without typing allows Edit and Undo; clearing a reply before Edit succeeds; real user-edited Forward draft is still protected', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const cancelledMsg = {
      ID: 'msg-f4-cancelled-1',
      ThreadID: 'thread-2',
      MessageKind: 'Reply' as const,
      Direction: 'Outbound' as const,
      SenderName: 'Claire',
      SenderAddress: 'claire@cheese-federation.org',
      Recipients: [
        { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'To' as const, IsExternal: false },
      ],
      Subject: 'Re: Internal Team Sync',
      BodyPlainText: 'Unsent reply to load after mode switch.',
      SentOrReceivedAt: '2026-12-25T10:15:00.000Z',
      IsExternalAudience: false,
      OutboxState: 'Cancelled' as const,
      OutboxError: 'Transient policy block.',
      IsDraft: true,
    };

    const ws = new MJInboxWorkspaceController({
      Data: {
        ...data,
        InitialThreadID: 'thread-2',
        Threads: data.Threads.map((t) =>
          t.ID === 'thread-2' ? { ...t, Messages: [...t.Messages, cancelledMsg] } : t,
        ),
      },
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnSendReply: async () => ({
          Success: true,
          ThreadID: 'thread-2',
          MessageID: 'msg-f4-undo-1',
          OutboxState: 'Queued',
          OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
        }),
        OnCancelUndoOutbox: async () => true,
      },
    });
    ws.Mount(host);
    try {
      // 1. Switch to Forward (auto-populates default forward header) then back to Reply without typing -> Edit MUST work!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toContain(
        'Forwarded message',
      );
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-f4-cancelled-1"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'Unsent reply to load after mode switch.',
      );

      // 2. Type text in Reply -> switch to Forward -> switch back to Reply -> clear textarea -> Edit MUST work (stale memory.ReplyBody ignored)!
      const ta1 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      ta1.value = 'Temporary reply text';
      ta1.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      const ta2 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      expect(ta2.value).toBe('Temporary reply text');
      ta2.value = '';
      ta2.dispatchEvent(new Event('input'));

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-f4-cancelled-1"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'Unsent reply to load after mode switch.',
      );

      // 3. Control: genuinely adding a recipient in Forward STILL protects against clobbering on Edit!
      const taClear = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      taClear.value = '';
      taClear.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      const fwdTo = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
      fwdTo.value = 'boss@acme.internal';
      fwdTo.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-f4-cancelled-1"]')!.click();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe('');
      expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent).toContain('unsent text');

      // Clear the Forward recipient so we can test Undo after Forward->Reply cleanly
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      const fwdToClear = host.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
      fwdToClear.value = '';
      fwdToClear.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();

      // 4. Queue a reply -> Forward -> Reply without typing -> Undo MUST restore cleanly!
      const ta3 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      ta3.value = 'Reply to undo after touching Forward';
      ta3.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-forward"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-mode-reply"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-f4-undo-1"]')!.click();
      await flushMicrotasks();
      expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value).toBe(
        'Reply to undo after touching Forward',
      );
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 6 F-1 (L1): re-sending an older cancelled message via OnSendDraft stamps current time and moves the card to the end of the thread', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const olderCancelled = {
      ID: 'msg-old-cancelled-c6',
      ThreadID: 'thread-2',
      MessageKind: 'Reply' as const,
      Direction: 'Outbound' as const,
      SenderName: 'Claire',
      SenderAddress: 'claire@cheese-federation.org',
      Recipients: [
        { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'To' as const, IsExternal: false },
      ],
      Subject: 'Re: Internal Team Sync',
      BodyPlainText: 'Cancelled two days ago.',
      SentOrReceivedAt: '2026-12-23T08:00:00.000Z',
      IsExternalAudience: false,
      OutboxState: 'Cancelled' as const,
      OutboxError: 'Undone by user',
      IsDraft: true,
    };
    const newerInbound = {
      ID: 'msg-newer-inbound-c6',
      ThreadID: 'thread-2',
      MessageKind: 'Reply' as const,
      Direction: 'Inbound' as const,
      SenderName: 'Alex Rivera',
      SenderAddress: 'alex@acme.internal',
      Recipients: [
        { Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To' as const, IsExternal: false },
      ],
      Subject: 'Re: Internal Team Sync',
      BodyPlainText: 'Following up yesterday!',
      SentOrReceivedAt: '2026-12-24T12:00:00.000Z',
      IsExternalAudience: false,
      OutboxState: 'None' as const,
    };

    const ws = new MJInboxWorkspaceController({
      Data: {
        ...data,
        InitialThreadID: 'thread-2',
        Threads: data.Threads.map((t) =>
          t.ID === 'thread-2' ? { ...t, Messages: [olderCancelled, ...t.Messages, newerInbound] } : t,
        ),
      },
      Callbacks: {
        OnSendDraft: async (payload) => ({
          Success: true,
          ThreadID: 'thread-2',
          MessageID: payload.MessageID,
          OutboxState: 'Queued',
          OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
        }),
      },
    });
    ws.Mount(host);
    try {
      const beforeCards = Array.from(host.querySelectorAll<HTMLElement>('[data-testid^="inbox-msg-"]')).filter(
        (el) => /^inbox-msg-(?!status-|edit-|discard-)/.test(el.getAttribute('data-testid') ?? ''),
      );
      expect(beforeCards[0]!.getAttribute('data-testid')).toBe('inbox-msg-msg-old-cancelled-c6');

      const beforeSendMs = Date.now();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-old-cancelled-c6"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      const afterCards = Array.from(host.querySelectorAll<HTMLElement>('[data-testid^="inbox-msg-"]')).filter(
        (el) => /^inbox-msg-(?!status-|edit-|discard-)/.test(el.getAttribute('data-testid') ?? ''),
      );
      const lastCard = afterCards[afterCards.length - 1]!;
      expect(lastCard.getAttribute('data-testid')).toBe('inbox-msg-msg-old-cancelled-c6');
      expect(
        host.querySelector('[data-testid="inbox-msg-status-badge-msg-old-cancelled-c6"]')?.textContent,
      ).toBe('Queued');
      // Verify rendered card timestamp was refreshed (not the 2-day-old Dec 23 timestamp!)
      const renderedTime = lastCard.querySelector('.mj-inbox-thread-time')?.textContent?.trim() ?? '';
      expect(renderedTime).not.toContain('Dec 23');
      expect(renderedTime).not.toBe('2d');
      expect(renderedTime).toBeTruthy();
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 9 F-2 (L1): handleDraftResentInPlace omits bogus LastMessageAt, keeps thread LastActivityAt unchanged while Queued, advances LastActivityAt on Sent, and DiscardDraft does not decrement MessageCount for unsent drafts', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const originalLastActivity = '2026-12-24T09:00:00.000Z';
    const cancelledDraft = {
      ID: 'msg-c9-f2-cancelled',
      ThreadID: 'thread-2',
      MessageKind: 'Reply' as const,
      Direction: 'Outbound' as const,
      SenderName: 'Claire',
      SenderAddress: 'claire@cheese-federation.org',
      Recipients: [
        { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'To' as const, IsExternal: false },
      ],
      Subject: 'Re: Internal Team Sync',
      BodyPlainText: 'Resend test body.',
      SentOrReceivedAt: '2026-12-24T09:05:00.000Z',
      IsExternalAudience: false,
      OutboxState: 'Cancelled' as const,
      OutboxError: 'Undone by user',
      IsDraft: true,
    };

    let nextOutboxState: 'Queued' | 'Sent' = 'Queued';
    const ws = new MJInboxWorkspaceController({
      Data: {
        ...data,
        InitialThreadID: 'thread-2',
        Threads: data.Threads.map((t) =>
          t.ID === 'thread-2'
            ? {
                ...t,
                LastActivityAt: originalLastActivity,
                MessageCount: 1,
                Messages: [...t.Messages, cancelledDraft],
              }
            : t,
        ),
      },
      Callbacks: {
        OnSendDraft: async (payload) => ({
          Success: true,
          ThreadID: 'thread-2',
          MessageID: payload.MessageID,
          OutboxState: nextOutboxState,
          OutboxSendsAt: nextOutboxState === 'Queued' ? new Date(Date.now() + 10_000).toISOString() : undefined,
        }),
        OnDiscardDraft: async () => true,
      },
    });
    ws.Mount(host);
    try {
      const readThread2 = () => {
        const internalThreads = (ws as unknown as { data: { Threads: Array<Record<string, unknown>> } }).data.Threads;
        return internalThreads.find((t) => t.ID === 'thread-2')!;
      };

      // 1. Re-send into Queued state: LastActivityAt stays at originalLastActivity, and NO bogus LastMessageAt exists!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-c9-f2-cancelled"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      const afterQueue = readThread2();
      expect('LastMessageAt' in afterQueue).toBe(false);
      expect(afterQueue.LastActivityAt).toBe(originalLastActivity);

      // 2. Re-send with immediate Sent dispatch: LastActivityAt advances and still NO bogus LastMessageAt!
      const msgList = afterQueue.Messages as Array<Record<string, unknown>>;
      const draftRow = msgList.find((m) => m.ID === 'msg-c9-f2-cancelled')!;
      draftRow.OutboxState = 'Cancelled';
      draftRow.IsDraft = true;
      ws.UpdateData({
        ...(ws as unknown as { data: typeof data }).data,
      });

      nextOutboxState = 'Sent';
      const beforeSentMs = Date.now();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-c9-f2-cancelled"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      const afterSent = readThread2();
      expect('LastMessageAt' in afterSent).toBe(false);
      expect(Date.parse(String(afterSent.LastActivityAt))).toBeGreaterThanOrEqual(beforeSentMs - 1000);

      // 3. Discarding an unsent cancelled draft preserves MessageCount (never decrements below real count)!
      const msgList2 = afterSent.Messages as Array<Record<string, unknown>>;
      const draftRow2 = msgList2.find((m) => m.ID === 'msg-c9-f2-cancelled')!;
      draftRow2.OutboxState = 'Cancelled';
      draftRow2.IsDraft = true;
      afterSent.MessageCount = 1;
      ws.UpdateData({
        ...(ws as unknown as { data: typeof data }).data,
      });
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-discard-msg-c9-f2-cancelled"]')!.click();
      await flushMicrotasks();
      expect(readThread2().MessageCount).toBe(1);
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 10 F-2 (L1): discarding the sole unsent message of a MessageCount=0 compose thread removes the emptied thread from the list, moves selection to a valid thread, and also prunes superseded compose threads on account switch', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const baseData = createFixtureData();
    const emptyComposeThread = {
      ...baseData.Threads[0]!,
      ID: 'thread-ghost-compose',
      Subject: 'Ghost Compose Draft',
      Snippet: 'Text the user undid and discarded.',
      MessageCount: 0,
      UnreadCount: 0,
      IsRead: true,
      IsExternalAudience: true,
      LastActivityAt: '2026-12-26T12:00:00.000Z',
      Messages: [
        {
          ID: 'msg-ghost-compose-1',
          ThreadID: 'thread-ghost-compose',
          MessageKind: 'Original' as const,
          Direction: 'Outbound' as const,
          SenderName: 'Claire',
          SenderAddress: 'claire@cheese-federation.org',
          Recipients: [
            { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To' as const, IsExternal: true },
          ],
          Subject: 'Ghost Compose Draft',
          BodyPlainText: 'Text the user undid and discarded.',
          SentOrReceivedAt: '2026-12-26T12:00:00.000Z',
          IsExternalAudience: true,
          OutboxState: 'Cancelled' as const,
          OutboxError: 'Undone by user',
          IsDraft: true,
        },
      ],
    };

    const viewStateChanges: Array<{ SelectedThreadID: string | null }> = [];
    const discardSpy = vi.fn(async () => true);
    const sendMessageSpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 'thread-new-acct-send',
      MessageID: 'msg-new-acct-send',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    }));

    const secondAccount = {
      ...baseData.Accounts[0]!,
      ID: 'acct-secondary',
      DisplayLabel: 'Secondary Shared Account',
      AddressOrHandle: 'shared@acme.internal',
    };

    const ws = new MJInboxWorkspaceController({
      Data: {
        ...baseData,
        Accounts: [...baseData.Accounts, secondAccount],
        InitialThreadID: 'thread-ghost-compose',
        TotalThreadCount: baseData.Threads.length + 1,
        Threads: [emptyComposeThread, ...baseData.Threads],
      },
      Callbacks: {
        OnDiscardDraft: discardSpy,
        OnSendMessage: sendMessageSpy,
        OnViewStateChanged: (args) => {
          viewStateChanges.push({ SelectedThreadID: args.SelectedThreadID });
        },
      },
    });
    ws.Mount(host);

    try {
      // 1. Discarding the sole cancelled message of a MessageCount=0 compose thread removes the thread row and selects a valid thread!
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-ghost-compose"]')).not.toBeNull();
      expect(ws.GetStreamState().SelectedThreadID).toBe('thread-ghost-compose');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-discard-msg-ghost-compose-1"]')!.click();
      await flushMicrotasks();

      expect(discardSpy).toHaveBeenCalledWith('msg-ghost-compose-1');
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-ghost-compose"]')).toBeNull();
      expect(ws.GetStreamState().SelectedThreadID).toBe(baseData.Threads[0]!.ID);
      expect(viewStateChanges[viewStateChanges.length - 1]?.SelectedThreadID).toBe(baseData.Threads[0]!.ID);

      // 2. Superseded compose path (Edit -> switch From account -> Send -> cleanupSupersededDraft) also removes the emptied compose thread!
      const supersededComposeThread = {
        ...emptyComposeThread,
        ID: 'thread-superseded-compose',
        Subject: 'Superseded Compose',
        Messages: [
          {
            ...emptyComposeThread.Messages[0]!,
            ID: 'msg-superseded-compose-1',
            ThreadID: 'thread-superseded-compose',
            Subject: 'Superseded Compose',
            Recipients: [
              { Name: 'Jordan', Address: 'jordan@acme.internal', Role: 'To' as const, IsExternal: false },
            ],
            IsExternalAudience: false,
          },
        ],
      };
      ws.UpdateData({
        ...baseData,
        Accounts: [...baseData.Accounts, secondAccount],
        TotalThreadCount: baseData.Threads.length + 1,
        Threads: [supersededComposeThread, ...baseData.Threads],
      });
      ws.ApplyNavigationState({ SelectedThreadID: 'thread-superseded-compose' });
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-superseded-compose"]')).not.toBeNull();

      // Open Edit into Compose modal, switch From account, and Send -> triggers OnSupersededDraftSent -> cleanupSupersededDraft
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-msg-superseded-compose-1"]')!.click();
      const acctSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      acctSelect.value = 'acct-secondary';
      acctSelect.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
      await flushMicrotasks();
      await flushMicrotasks();

      expect(sendMessageSpy).toHaveBeenCalledTimes(1);
      expect(discardSpy).toHaveBeenCalledWith('msg-superseded-compose-1');
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-superseded-compose"]')).toBeNull();
      // Selection moves to the newly queued Compose thread so its inline [Undo] card is immediately accessible
      expect(ws.GetStreamState().SelectedThreadID).toBe('thread-new-acct-send');
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 12 F-1 (L0+L1): Attach-to-Record always uses the latest real message after reply->undo->server refresh, disables attach on unsent-only threads, and surfaces server DiscardDraft errors in UI toasts', async () => {
    const baseData = createFixtureData();
    const realMsg1 = {
      ...baseData.Threads[0]!.Messages[0]!,
      ID: 'msg-1',
      SenderName: 'Jordan',
      SenderAddress: 'jordan@acme.internal',
      Recipients: [{ Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To' as const, IsExternal: false }],
      IsExternalAudience: false,
      BodyPlainText: 'Initial inbound inquiry.',
      OutboxState: 'None' as const,
      IsDraft: false,
    };
    const realMsg2 = {
      ...realMsg1,
      ID: 'msg-2',
      BodyPlainText: 'Confirmed real message #2 body (no sensitive SSN).',
      OutboxState: 'None' as const,
      IsDraft: false,
    };

    // 1. Direct L0 helper contract across every real and unsent state
    expect(IsRealInboxMessage(realMsg2)).toBe(true);
    expect(
      IsRealInboxMessage({ IsDraft: false, MessageKind: 'Reply', OutboxState: 'Sent' }),
    ).toBe(true);
    for (const unsent of [
      { IsDraft: true, MessageKind: 'Reply' as const, OutboxState: 'None' as const },
      { IsDraft: false, MessageKind: 'Draft' as const, OutboxState: 'None' as const },
      { IsDraft: false, MessageKind: 'Reply' as const, OutboxState: 'Queued' as const },
      { IsDraft: false, MessageKind: 'Reply' as const, OutboxState: 'Sending' as const },
      { IsDraft: false, MessageKind: 'Reply' as const, OutboxState: 'Pending Approval' as const },
      { IsDraft: true, MessageKind: 'Reply' as const, OutboxState: 'Cancelled' as const },
      { IsDraft: false, MessageKind: 'Reply' as const, OutboxState: 'Failed' as const },
    ]) {
      expect(IsRealInboxMessage(unsent)).toBe(false);
    }
    expect(
      GetLatestRealInboxMessage({
        Messages: [
          realMsg1,
          realMsg2,
          { ...realMsg2, ID: 'msg-cancelled', IsDraft: true, OutboxState: 'Cancelled' },
        ],
      })?.ID,
    ).toBe('msg-2');
    expect(
      GetLatestRealInboxMessage({
        Messages: [{ ...realMsg2, ID: 'msg-only-draft', IsDraft: true, OutboxState: 'None' }],
      }),
    ).toBeNull();

    // 2. Real MJInboxWorkspaceController scenario: reply -> Undo -> server refresh appends cancelled row -> Attach uses msg-2!
    const host = document.createElement('div');
    document.body.appendChild(host);
    const threadWithTwoReal = {
      ...baseData.Threads[0]!,
      ID: 'thread-c12-attach',
      Subject: 'Q4 Member Renewal',
      Snippet: 'Confirmed real message #2 body (no sensitive SSN).',
      SenderName: 'Jordan',
      SenderAddress: 'jordan@acme.internal',
      Participants: [
        { Name: 'Jordan', Address: 'jordan@acme.internal', Role: 'To' as const, IsExternal: false },
      ],
      IsExternalAudience: false,
      MessageCount: 2,
      Messages: [realMsg1, realMsg2],
      EntityLinks: [
        {
          ...baseData.Threads[0]!.EntityLinks[0]!,
          ThreadID: 'thread-c12-attach',
          MessageID: 'msg-2',
        },
      ],
    };
    const attachSubmissions: InboxAttachSubmission[] = [];
    const attachSpy = vi.fn(async (submission: InboxAttachSubmission) => {
      attachSubmissions.push(submission);
      return { Success: true };
    });
    const wsData: InboxWorkspaceData = {
      ...baseData,
      InitialThreadID: 'thread-c12-attach',
      Threads: [threadWithTwoReal],
    };

    const ws = new MJInboxWorkspaceController({
      Data: wsData,
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnSendReply: async () => ({
          Success: true,
          ThreadID: 'thread-c12-attach',
          MessageID: 'msg-undone',
          OutboxState: 'Queued',
          OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
        }),
        OnCancelUndoOutbox: async () => true,
        OnAttachToRecord: attachSpy,
        OnDiscardDraft: async () => ({
          Success: false,
          ErrorMessage: 'Cannot discard this message because it is referenced by a Shared Snapshot.',
        }),
      },
    });
    ws.Mount(host);

    try {
      // Reply -> Send -> Undo
      const composerArea = host.querySelector<HTMLTextAreaElement>(
        '[data-testid="inbox-composer-textarea"]',
      )!;
      composerArea.value = 'UNSENT reply text';
      composerArea.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();

      const undoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-undone"]')!;
      expect(undoBtn).not.toBeNull();
      undoBtn.click();
      await flushMicrotasks();

      // Simulate host refresh returning the cancelled row as the last message in the thread!
      const undoneServerMsg = {
        ...realMsg2,
        ID: 'msg-undone',
        MessageKind: 'Reply' as const,
        Direction: 'Outbound' as const,
        BodyPlainText: 'UNSENT reply text',
        IsDraft: true,
        OutboxState: 'Cancelled' as const,
        OutboxError: null,
      };
      ws.UpdateData({
        ...wsData,
        Threads: [
          {
            ...threadWithTwoReal,
            Messages: [realMsg1, realMsg2, undoneServerMsg],
          },
        ],
      });

      // The undone card remains hidden in the detail stream
      expect(host.querySelector('[data-testid="inbox-msg-msg-undone"]')).toBeNull();

      // Click Attach to Record -> switch to Shared Snapshot -> preview MUST show realMsg2, NOT 'UNSENT reply text'!
      const attachBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!;
      expect(attachBtn.disabled).toBe(false);
      attachBtn.click();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
      const previewEl = host.querySelector<HTMLElement>('[data-testid="inbox-redact-preview"]')!;
      expect(previewEl.textContent).toContain('Confirmed real message #2 body');
      expect(previewEl.textContent).not.toContain('UNSENT reply text');

      // Confirm Shared Snapshot -> submits realMsg2 ID ('msg-2'), NEVER 'msg-undone'!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
      await flushMicrotasks();
      expect(attachSubmissions).toHaveLength(1);
      expect(attachSubmissions[0]!.MessageID).toBe('msg-2');
      expect(attachSubmissions[0]!.Mode).toBe('Shared Snapshot');

      // Re-open Attach -> submit Private Link -> ALSO submits 'msg-2'!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
      await flushMicrotasks();
      expect(attachSubmissions).toHaveLength(2);
      expect(attachSubmissions[1]!.MessageID).toBe('msg-2');
      expect(attachSubmissions[1]!.Mode).toBe('Private Link');

      // 3. Unsent-only compose thread: Attach button disabled, keyboard 'l' does not open modal,
      //    and DiscardDraft server error message is shown directly in error toast (not 'Please try again')!
      const unsentOnlyThread = {
        ...threadWithTwoReal,
        ID: 'thread-unsent-only',
        Subject: 'Unsent Compose Only',
        Snippet: 'Unsent compose snippet that must never be shared',
        MessageCount: 0,
        Messages: [
          {
            ...undoneServerMsg,
            ID: 'msg-unsent-only-1',
            ThreadID: 'thread-unsent-only',
            MessageKind: 'Original' as const,
            BodyPlainText: 'Unsent compose body text.',
            OutboxError: 'Cancelled before dispatch',
          },
        ],
      };
      ws.UpdateData({
        ...wsData,
        InitialThreadID: 'thread-unsent-only',
        Threads: [unsentOnlyThread],
      });
      ws.ApplyNavigationState({ SelectedThreadID: 'thread-unsent-only' });

      const disabledAttachBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-action-attach"]',
      )!;
      expect(disabledAttachBtn.disabled).toBe(true);

      // Keyboard shortcut 'l' must NOT open attach modal on unsent-only thread
      const rootEl = host.querySelector<HTMLElement>('[data-testid="inbox-workspace-root"]')!;
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
      expect(
        host.querySelector('[data-testid="inbox-attach-modal"]')?.getAttribute('data-open'),
      ).toBe('false');

      // Clicking Discard surfaces the exact server error instead of generic 'Please try again'
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-discard-msg-unsent-only-1"]')!.click();
      await flushMicrotasks();
      const toastText = host.querySelector('[data-testid="inbox-toast-region"]')?.textContent ?? '';
      expect(toastText).toContain('referenced by a Shared Snapshot');
      expect(toastText).not.toContain('Please try again');
      expect(host.querySelector('[data-testid="inbox-msg-msg-unsent-only-1"]')).not.toBeNull();

      // 4. Direct MJInboxAttachModalController.Open(unsentOnlyThread) shows clear explanation and disables confirm
      const modalHost = document.createElement('div');
      const modalCtrl = new MJInboxAttachModalController({
        IsOpen: false,
        Thread: null,
        Sinks: baseData.PromotionSinks,
        Targets: baseData.PromotionTargets,
        OnAttachToRecord: attachSpy,
      });
      modalCtrl.Mount(modalHost);
      modalCtrl.Open(unsentOnlyThread);
      expect(
        modalHost.querySelector('[data-testid="inbox-attach-no-real-message"]')?.textContent,
      ).toContain('no sent or received messages');
      expect(
        modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!
          .disabled,
      ).toBe(true);
      modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
      expect(modalHost.querySelector('[data-testid="inbox-redact-preview"]')).toBeNull();
      expect(modalHost.textContent).not.toContain('Unsent compose snippet');
      expect(modalHost.textContent).not.toContain('Unsent compose body text');
      modalCtrl.Destroy();
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('Cycle 13 F-1 (L1 workspace): pins Attach-to-Record target across undo-window settlement (ack + redactions + Private Link), mid-review inbound arrival, body/audience changes, disappearance, and closed-to-open transitions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00.000Z'));

    try {
      const baseData = createFixtureData();
      const baseThread = baseData.Threads[0]!;
      const makeThread = (
        id: string,
        messages: InboxMessageModel[],
        overrides: Partial<InboxThreadModel> = {},
      ): InboxThreadModel => ({
        ...baseThread,
        ID: id,
        Subject: 'Renewal Terms Review',
        Snippet: messages[messages.length - 1]?.BodyPlainText ?? '',
        IsExternalAudience: true,
        MessageCount: messages.filter((m) => IsRealInboxMessage(m)).length,
        Messages: messages,
        EntityLinks: [
          {
            ...baseThread.EntityLinks[0]!,
            ThreadID: id,
            MessageID: messages[0]?.ID ?? 'msg-recv',
          },
        ],
        ...overrides,
      });

      const makeInbound = (id: string, body: string): InboxMessageModel => ({
        ...baseThread.Messages[0]!,
        ID: id,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        Recipients: [{ Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        BodyPlainText: body,
        BodyHTML: null,
        IsExternalAudience: true,
        IsDraft: false,
        OutboxState: 'None',
        OutboxSendsAt: null,
      });

      // (a) Reply -> open Attach during undo window -> Shared Snapshot + acknowledge -> reply settles to 'Sent'
      //     Preview & submitted MessageID MUST stay on originally reviewed received message (never switch to reply)!
      {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const receivedMsg = makeInbound('msg-recv-a', 'Vendor accepts the renewal terms.');
        const replyBody = 'INTERNAL: strictly confidential - our walk-away price is 40k.';
        const initialThread = makeThread('thread-c13-a', [receivedMsg]);
        let replySettledMsg: InboxMessageModel | null = null;
        const submissions: InboxAttachSubmission[] = [];

        const ws = new MJInboxWorkspaceController({
          Data: {
            ...baseData,
            InitialThreadID: 'thread-c13-a',
            Threads: [initialThread],
          },
          LayoutPrefs: { AlwaysShowEmailComposer: true },
          OutboxSettlementRetryDelayMs: 50,
          Callbacks: {
            OnSendReply: async (payload) => {
              replySettledMsg = {
                ...receivedMsg,
                ID: 'msg-reply-a',
                ThreadID: 'thread-c13-a',
                Direction: 'Outbound',
                MessageKind: 'Reply',
                SenderName: 'Claire',
                SenderAddress: 'claire@cheese-federation.org',
                BodyPlainText: payload.BodyPlainText,
                IsDraft: false,
                OutboxState: 'Sent',
                OutboxSendsAt: null,
              };
              return {
                Success: true,
                ThreadID: 'thread-c13-a',
                MessageID: 'msg-reply-a',
                OutboxState: 'Queued',
                OutboxSendsAt: new Date(Date.now() + 1_000).toISOString(),
              };
            },
            OnOutboxWindowElapsed: async () => replySettledMsg,
            OnAttachToRecord: async (sub) => {
              submissions.push(sub);
              return { Success: true };
            },
          },
        });
        ws.Mount(host);

        try {
          // Send reply (enters 1s undo window)
          const area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
          area.value = replyBody;
          area.dispatchEvent(new Event('input'));
          const extAck = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
          extAck.checked = true;
          extAck.dispatchEvent(new Event('change'));
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
          await Promise.resolve();
          await Promise.resolve();

          // Host refreshes with the queued reply appended while still in the undo window
          const queuedReply: InboxMessageModel = {
            ...replySettledMsg!,
            OutboxState: 'Queued',
            OutboxSendsAt: new Date(Date.now() + 1_000).toISOString(),
          };
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-a',
            Threads: [makeThread('thread-c13-a', [receivedMsg, queuedReply])],
          });

          // Open Attach during undo window -> choose Shared Snapshot -> acknowledge external warning
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          expect(host.querySelector('[data-testid="inbox-redact-preview"]')?.textContent).toBe(
            'Vendor accepts the renewal terms.',
          );
          const ackBox = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
          ackBox.checked = true;
          ackBox.dispatchEvent(new Event('change'));
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(false);

          // Let the 1s undo window expire so reply settles to 'Sent' and refreshes the open modal!
          await vi.advanceTimersByTimeAsync(1_200);

          // Preview MUST STILL show the original received message, NOT the newly settled confidential reply!
          const previewAfterSettle =
            host.querySelector('[data-testid="inbox-redact-preview"]')?.textContent ?? '';
          expect(previewAfterSettle).toBe('Vendor accepts the renewal terms.');
          expect(previewAfterSettle).not.toContain('walk-away price');
          expect(host.querySelector('[data-testid="inbox-attach-content-changed"]')).toBeNull();
          expect(
            host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!.checked,
          ).toBe(true);

          // Clicking Publish submits the originally reviewed received message ID ('msg-recv-a'), NOT 'msg-reply-a'!
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
          await Promise.resolve();
          await Promise.resolve();
          expect(submissions).toHaveLength(1);
          expect(submissions[0]!.MessageID).toBe('msg-recv-a');
          expect(submissions[0]!.Mode).toBe('Shared Snapshot');
          expect(submissions[0]!.AcknowledgeWarnings).toBe(true);

          // Private Link mode ALSO stays pinned when a newer message settles mid-review
          const threadPriv = makeThread('thread-c13-priv', [receivedMsg]);
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-priv',
            Threads: [threadPriv],
          });
          ws.ApplyNavigationState({ SelectedThreadID: 'thread-c13-priv' });
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-priv',
            Threads: [
              makeThread('thread-c13-priv', [
                receivedMsg,
                { ...replySettledMsg!, ID: 'msg-priv-sent', ThreadID: 'thread-c13-priv' },
              ]),
            ],
          });
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
          await Promise.resolve();
          await Promise.resolve();
          expect(submissions).toHaveLength(2);
          expect(submissions[1]!.MessageID).toBe('msg-recv-a');
          expect(submissions[1]!.Mode).toBe('Private Link');
        } finally {
          ws.Destroy();
          host.remove();
        }
      }

      // (b) Same undo-window settlement flow with a staged SSN redaction -> redaction stays bound to original message!
      {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const recvWithSsn = makeInbound(
          'msg-recv-ssn',
          'Vendor accepts renewal. Tax contact SSN 123-45-6789.',
        );
        const submissions: InboxAttachSubmission[] = [];
        let settledReply: InboxMessageModel | null = null;

        const ws = new MJInboxWorkspaceController({
          Data: {
            ...baseData,
            InitialThreadID: 'thread-c13-b',
            Threads: [makeThread('thread-c13-b', [recvWithSsn])],
          },
          LayoutPrefs: { AlwaysShowEmailComposer: true },
          OutboxSettlementRetryDelayMs: 50,
          Callbacks: {
            OnSendReply: async (payload) => {
              settledReply = {
                ...recvWithSsn,
                ID: 'msg-reply-b',
                ThreadID: 'thread-c13-b',
                Direction: 'Outbound',
                MessageKind: 'Reply',
                BodyPlainText: payload.BodyPlainText,
                OutboxState: 'Sent',
                OutboxSendsAt: null,
              };
              return {
                Success: true,
                ThreadID: 'thread-c13-b',
                MessageID: 'msg-reply-b',
                OutboxState: 'Queued',
                OutboxSendsAt: new Date(Date.now() + 1_000).toISOString(),
              };
            },
            OnOutboxWindowElapsed: async () => settledReply,
            OnAttachToRecord: async (sub) => {
              submissions.push(sub);
              return { Success: true };
            },
          },
        });
        ws.Mount(host);

        try {
          const area = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
          area.value = 'Thanks — sending countersigned PDF now.';
          area.dispatchEvent(new Event('input'));
          const extAck = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
          extAck.checked = true;
          extAck.dispatchEvent(new Event('change'));
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
          await Promise.resolve();
          await Promise.resolve();

          // Open Attach during undo window, choose Shared Snapshot, redact SSN, acknowledge external warning
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          host
            .querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-SSN_PATTERN"]')!
            .click();
          const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
          ack.checked = true;
          ack.dispatchEvent(new Event('change'));

          // Let reply settle to 'Sent'
          await vi.advanceTimersByTimeAsync(1_200);

          // Redacted SSN span & preview MUST remain on recvWithSsn!
          const ssnBtnAfter = host.querySelector<HTMLButtonElement>(
            '[data-testid^="inbox-redact-span-SSN_PATTERN"]',
          );
          expect(ssnBtnAfter).not.toBeNull();
          expect(ssnBtnAfter?.dataset['redacted']).toBe('true');
          expect(host.querySelector('[data-testid="inbox-redact-preview"]')?.textContent).toContain(
            '[REDACTED: SSN]',
          );

          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
          await Promise.resolve();
          await Promise.resolve();
          expect(submissions).toHaveLength(1);
          expect(submissions[0]!.MessageID).toBe('msg-recv-ssn');
          expect(submissions[0]!.RedactionSpans).toHaveLength(1);
          expect(submissions[0]!.RedactionSpans[0]!.ExpectedText).toBe('123-45-6789');
        } finally {
          ws.Destroy();
          host.remove();
        }
      }

      // (c) New inbound message arriving mid-review -> pinned message, redaction, and ack stay on original message!
      {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const msg1 = makeInbound('msg-inbound-1', 'Original message with $45,000 fee.');
        const msg2 = makeInbound(
          'msg-inbound-2',
          'Newer inbound message: strictly confidential legal hold.',
        );
        const submissions: InboxAttachSubmission[] = [];

        const ws = new MJInboxWorkspaceController({
          Data: {
            ...baseData,
            InitialThreadID: 'thread-c13-c',
            Threads: [makeThread('thread-c13-c', [msg1])],
          },
          Callbacks: {
            OnAttachToRecord: async (sub) => {
              submissions.push(sub);
              return { Success: true };
            },
          },
        });
        ws.Mount(host);

        try {
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          host
            .querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-CURRENCY_AMOUNT"]')!
            .click();
          const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
          ack.checked = true;
          ack.dispatchEvent(new Event('change'));

          // Mid-review refresh adds newer inbound msg2
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-c',
            Threads: [makeThread('thread-c13-c', [msg1, msg2])],
          });

          const preview = host.querySelector('[data-testid="inbox-redact-preview"]')?.textContent ?? '';
          expect(preview).toContain('Original message with [REDACTED: AMOUNT] fee.');
          expect(preview).not.toContain('legal hold');

          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
          await Promise.resolve();
          await Promise.resolve();
          expect(submissions).toHaveLength(1);
          expect(submissions[0]!.MessageID).toBe('msg-inbound-1');
          expect(submissions[0]!.RedactionSpans[0]!.ExpectedText).toBe('$45,000');
        } finally {
          ws.Destroy();
          host.remove();
        }
      }

      // (d) Recorded message body changing, IsExternalAudience changing, recorded message disappearing or becoming non-real:
      //     clears redactions & acknowledgement, warns user, and blocks stale publish!
      {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const origMsg = makeInbound(
          'msg-mut-1',
          'Renewal quote $45,000 for external review.\nSSN 123-45-6789.',
        );
        const fallbackOtherMsg = makeInbound('msg-other-2', 'Unrelated older message.');
        const submissions: InboxAttachSubmission[] = [];

        const ws = new MJInboxWorkspaceController({
          Data: {
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [makeThread('thread-c13-d', [fallbackOtherMsg, origMsg])],
          },
          Callbacks: {
            OnAttachToRecord: async (sub) => {
              submissions.push(sub);
              return { Success: true };
            },
          },
        });
        ws.Mount(host);

        try {
          // 1. Body text changes mid-review -> clears redactions & ack, shows content-changed notice, disables Publish
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          host
            .querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-SSN_PATTERN"]')!
            .click();
          const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
          ack.checked = true;
          ack.dispatchEvent(new Event('change'));
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(false);

          // CRLF-only normalization difference does NOT falsely clear redactions/ack!
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [
              makeThread('thread-c13-d', [
                fallbackOtherMsg,
                {
                  ...origMsg,
                  BodyPlainText: origMsg.BodyPlainText.replace('\n', '\r\n'),
                },
              ]),
            ],
          });
          expect(host.querySelector('[data-testid="inbox-attach-content-changed"]')).toBeNull();
          expect(
            host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!.checked,
          ).toBe(true);

          // Actual body text change clears redactions + ack and displays clear notice
          const changedBodyMsg: InboxMessageModel = {
            ...origMsg,
            BodyPlainText: 'Updated strictly confidential body with new SSN 987-65-4321.',
          };
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [makeThread('thread-c13-d', [fallbackOtherMsg, changedBodyMsg])],
          });

          expect(
            host.querySelector('[data-testid="inbox-attach-content-changed"]')?.textContent,
          ).toContain('content changed');
          expect(host.textContent).toContain('0 redaction(s) staged');
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(true);
          // Clicking disabled confirm cannot publish stale content
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
          await Promise.resolve();
          expect(submissions).toHaveLength(0);

          // 2. Thread IsExternalAudience changes from false -> true mid-review -> clears redactions & ack and notifies user
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-close"]')!.click();
          const internalMsg = makeInbound(
            'msg-int-1',
            'Internal pricing $12,000 — strictly confidential.',
          );
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [
              makeThread('thread-c13-d', [internalMsg], { IsExternalAudience: false }),
            ],
          });
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          host
            .querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-CURRENCY_AMOUNT"]')!
            .click();
          const ackInt = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
          ackInt.checked = true;
          ackInt.dispatchEvent(new Event('change'));
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(false);

          // External participant joins thread -> IsExternalAudience becomes true
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [
              makeThread('thread-c13-d', [internalMsg], { IsExternalAudience: true }),
            ],
          });
          expect(
            host.querySelector('[data-testid="inbox-attach-content-changed"]')?.textContent,
          ).toContain('audience changed');
          expect(host.textContent).toContain('0 redaction(s) staged');
          expect(
            host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!.checked,
          ).toBe(false);
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(true);

          // 3. Recorded message disappears while another message still exists -> MUST NOT auto-switch!
          //    Clears redactions & ack, disables confirm, asks user to reopen.
          host
            .querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-CURRENCY_AMOUNT"]')!
            .click();
          const ackBeforeGone = host.querySelector<HTMLInputElement>(
            '[data-testid="inbox-attach-ack-warnings"]',
          )!;
          ackBeforeGone.checked = true;
          ackBeforeGone.dispatchEvent(new Event('change'));

          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [makeThread('thread-c13-d', [fallbackOtherMsg], { IsExternalAudience: true })],
          });
          expect(
            host.querySelector('[data-testid="inbox-attach-message-unavailable"]')?.textContent,
          ).toContain('reopen');
          expect(host.querySelector('[data-testid="inbox-redact-preview"]')).toBeNull();
          expect(host.textContent).toContain('0 redaction(s) staged');
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(true);
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
          await Promise.resolve();
          expect(submissions).toHaveLength(0);

          // 4. Recorded message becomes non-real (Cancelled draft) -> same unavailable guard, no auto-switch!
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-close"]')!.click();
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [makeThread('thread-c13-d', [fallbackOtherMsg, internalMsg])],
          });
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [
              makeThread('thread-c13-d', [
                fallbackOtherMsg,
                { ...internalMsg, IsDraft: true, OutboxState: 'Cancelled' },
              ]),
            ],
          });
          expect(
            host.querySelector('[data-testid="inbox-attach-message-unavailable"]')?.textContent,
          ).toContain('reopen');
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(true);

          // 5. Thread itself disappears from workspace while modal is open -> modal stays usable with unavailable notice & disabled confirm!
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-close"]')!.click();
          ws.UpdateData({
            ...baseData,
            InitialThreadID: 'thread-c13-d',
            Threads: [makeThread('thread-c13-d', [internalMsg])],
          });
          host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
          ws.UpdateData({
            ...baseData,
            InitialThreadID: null,
            Threads: [],
          });
          expect(
            host.querySelector('[data-testid="inbox-attach-message-unavailable"]')?.textContent,
          ).toContain('reopen');
          expect(
            host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled,
          ).toBe(true);
        } finally {
          ws.Destroy();
          host.remove();
        }
      }

      // (e) Direct MJInboxAttachModalController: closed-to-open Update pins target, and opening with NO real message
      //     selects a later-arriving real message with empty redactions & no acknowledgement!
      {
        const modalHost = document.createElement('div');
        const submissions: InboxAttachSubmission[] = [];
        const unsentOnlyThread = makeThread('thread-c13-e', [
          {
            ...makeInbound('msg-queued-only', 'Still queued.'),
            Direction: 'Outbound',
            OutboxState: 'Queued',
          },
        ]);
        const realMsg = makeInbound('msg-arrived-real', 'Arrived real message with SSN 123-45-6789.');
        const laterMsg = makeInbound('msg-arrived-later', 'Later message that must not hijack pin.');

        const modalCtrl = new MJInboxAttachModalController({
          IsOpen: false,
          Thread: unsentOnlyThread,
          Sinks: baseData.PromotionSinks,
          Targets: baseData.PromotionTargets,
          OnAttachToRecord: async (sub) => {
            submissions.push(sub);
            return { Success: true };
          },
        });
        modalCtrl.Mount(modalHost);

        try {
          // Closed-to-open transition with no real message
          modalCtrl.Update({ IsOpen: true });
          expect(modalCtrl.GetTargetMessageID()).toBeNull();
          expect(
            modalHost.querySelector('[data-testid="inbox-attach-no-real-message"]'),
          ).not.toBeNull();
          expect(
            modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!
              .disabled,
          ).toBe(true);

          // Real message arrives while open -> selects it cleanly with empty redactions & no ack
          modalCtrl.Update({ Thread: makeThread('thread-c13-e', [realMsg]) });
          expect(modalCtrl.GetTargetMessageID()).toBe('msg-arrived-real');
          modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
          expect(modalHost.textContent).toContain('0 redaction(s) staged');
          expect(
            modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!
              .disabled,
          ).toBe(true); // blocked by SSN + unacknowledged external warning

          // Redact SSN and acknowledge, then a newer real message arrives -> MUST keep pinned to msg-arrived-real!
          modalHost
            .querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-SSN_PATTERN"]')!
            .click();
          const ack = modalHost.querySelector<HTMLInputElement>(
            '[data-testid="inbox-attach-ack-warnings"]',
          )!;
          ack.checked = true;
          ack.dispatchEvent(new Event('change'));
          modalCtrl.Update({ Thread: makeThread('thread-c13-e', [realMsg, laterMsg]) });
          expect(modalCtrl.GetTargetMessageID()).toBe('msg-arrived-real');

          modalHost
            .querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!
            .click();
          await Promise.resolve();
          await Promise.resolve();
          expect(submissions).toHaveLength(1);
          expect(submissions[0]!.MessageID).toBe('msg-arrived-real');
          expect(submissions[0]!.RedactionSpans).toHaveLength(1);
        } finally {
          modalCtrl.Destroy();
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('Universal Record Preview: entity pill hover & focus mount MJRecordPreviewPopoverController directly with Quick Edit, Copy ID, Escape dismissal, and clean Destroy teardown', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    data.Threads[0]!.Messages[0]!.BodyHTML = null;
    const openSpy = vi.fn();
    const saveSpy = vi.fn(async (req) => ({
      Success: true,
      Preview: {
        ...req.Summary,
        Title: String(req.UpdatedFields['Name'] ?? req.Summary.Title),
        Fields: req.Summary.Fields.map((f) =>
          f.FieldName === 'City' && req.UpdatedFields['City']
            ? { ...f, Value: String(req.UpdatedFields['City']), RawValue: req.UpdatedFields['City'] }
            : f,
        ),
      },
    }));

    const ctrl = new MJInboxThreadDetailController({
      Thread: data.Threads[0]!,
      PreviewHoverDelayMs: 10,
      PreviewCloseDelayMs: 25,
      OnResolveHovercard: async (link) => ({
        Allowed: true,
        EntityID: link.EntityID,
        EntityName: link.EntityName,
        RecordID: link.RecordID,
        DisplayName: link.DisplayName,
        Fields: { City: 'Madison', Status: 'Active' },
        Preview: {
          EntityName: 'MJ: Members',
          EntityDisplayName: 'MJ: Members',
          EntityIcon: 'fa-solid fa-user',
          RecordID: link.RecordID,
          Title: 'Elena Vance',
          StatusValue: 'Active',
          CanEditRecord: true,
          NameFieldName: 'Name',
          NameFieldEditable: true,
          Fields: [
            {
              FieldName: 'City',
              Label: 'City',
              Value: 'Madison',
              RawValue: 'Madison',
              IsStatusField: false,
              IsWide: false,
              IsEditable: true,
              InputType: 'text',
            },
          ],
        },
      }),
      OnSaveRecordPreview: saveSpy,
      OnRecordOpenRequested: openSpy,
    });
    ctrl.Mount(host);

    try {
      const pill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
      expect(pill.getAttribute('aria-haspopup')).toBe('dialog');
      expect(pill.getAttribute('aria-expanded')).toBe('false');
      expect(host.querySelector('.mj-inbox-hovercard')).toBeNull();

      // 1. Hover opens MJRecordPreviewPopoverController directly after hover intent delay
      pill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 30));
      await flushMicrotasks();

      const popover = host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]')!;
      expect(popover).not.toBeNull();
      expect(popover.dataset['mjUiLayer']).toBe('L1');
      expect(popover.getAttribute('role')).toBe('dialog');
      expect(pill.getAttribute('aria-expanded')).toBe('true');
      expect(popover.textContent).toContain('Members');
      expect(popover.textContent).not.toContain('MJ: Members');
      expect(popover.textContent).toContain('Elena Vance');
      expect(popover.textContent).toContain('Madison');
      expect(popover.querySelector('[aria-label="Copy Record ID"]')).not.toBeNull();
      expect(popover.querySelector('[aria-label="Open in new tab"]')).not.toBeNull();

      // 2. Quick Edit inside universal popover saves via OnSaveRecordPreview and updates rendered fields
      const editBtn = popover.querySelector<HTMLButtonElement>('[aria-label="Quick edit summary fields"]')!;
      expect(editBtn).not.toBeNull();
      editBtn.click();
      const cityInput = popover.querySelector<HTMLInputElement>('[aria-label="Edit City"]')!;
      expect(cityInput).not.toBeNull();
      cityInput.value = 'Milwaukee';
      cityInput.dispatchEvent(new Event('input', { bubbles: true }));
      const saveBtn = [...popover.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Save',
      )!;
      saveBtn.click();
      await flushMicrotasks();
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0]![0].UpdatedFields).toEqual({ City: 'Milwaukee' });
      expect(popover.textContent).toContain('Milwaukee');
      expect(host.querySelector('[data-testid="inbox-record-link-1"]')?.textContent).toContain('Milwaukee');

      // 3. Escape closes the universal popover cleanly without reopening when focus returns to trigger
      popover.querySelector<HTMLButtonElement>('[aria-label="Copy Record ID"]')!.focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await flushMicrotasks();
      expect(host.querySelector('[data-mj-ui-name="MJRecordPreviewPopoverController"]')).toBeNull();
      expect(pill.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(pill);

      // 4. Focus opens immediately, and Destroy() removes the controller and popover completely
      pill.dispatchEvent(new FocusEvent('focus'));
      await flushMicrotasks();
      expect(host.querySelector('[data-mj-ui-name="MJRecordPreviewPopoverController"]')).not.toBeNull();

      ctrl.Destroy();
      expect(host.querySelector('[data-mj-ui-name="MJRecordPreviewPopoverController"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-record-preview-host"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });


  it('Universal Record Preview (Opus F-1, F-5, F-7, F-10, F-12): Confirm/Dismiss UI actions (success, cancel, failure), idempotent hover/focus/click, OpenInNewTab modifiers, mismatched payload exit, and fail-closed default resolver', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const openSpy = vi.fn();
    let feedbackResult = true;
    let cancelFeedback = false;
    const feedbackSpy = vi.fn(async () => feedbackResult);
    let resolveMode: 'allowed' | 'mismatch' = 'allowed';
    const resolveSpy = vi.fn(async (link) => {
      if (resolveMode === 'mismatch') {
        return {
          Allowed: true,
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: link.DisplayName,
          Fields: {},
          Preview: {
            EntityName: link.EntityName,
            EntityDisplayName: link.EntityName,
            EntityIcon: 'fa-solid fa-user',
            RecordID: 'wrong-nested-record-id',
            Title: 'Wrong Record',
            StatusValue: null,
            Fields: [],
          },
        };
      }
      return {
        Allowed: true,
        EntityID: link.EntityID,
        EntityName: link.EntityName,
        RecordID: link.RecordID,
        DisplayName: link.DisplayName,
        Fields: { Status: 'Active' },
      };
    });

    const threadWithActiveLink = {
      ...data.Threads[0]!,
      Messages: data.Threads[0]!.Messages.map((m) => ({ ...m, BodyHTML: null })),
      EntityLinks: data.Threads[0]!.EntityLinks.map((l) =>
        l.ID === 'link-1' ? { ...l, State: 'Active' as const } : l,
      ),
    };
    const ctrl = new MJInboxThreadDetailController({
      Thread: threadWithActiveLink,
      InspectorCollapsed: true,
      PreviewHoverDelayMs: 0,
      PreviewCloseDelayMs: 30,
      OnResolveHovercard: resolveSpy,
      OnBeforeLinkFeedback: (args) => {
        if (cancelFeedback) args.Cancel = true;
      },
      OnSubmitLinkFeedback: feedbackSpy,
      OnRecordOpenRequested: openSpy,
    });
    ctrl.Mount(host);

    try {
      const pill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;

      // F-5: mouseenter -> focus -> click -> mouseleave -> mouseenter on one pill resolves ONLY ONCE with no Loading reset
      pill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      await flushMicrotasks();
      pill.dispatchEvent(new FocusEvent('focus'));
      pill.click();
      pill.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      pill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      await flushMicrotasks();
      expect(resolveSpy).toHaveBeenCalledTimes(1);
      const pop = host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]')!;
      expect(pop.querySelector('.mj-record-preview-loading')).toBeNull();

      // F-1: Confirm & Dismiss buttons live inside the universal popover footer
      const confirmBtn = pop.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-confirm"]')!;
      const dismissBtn = pop.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-dismiss"]')!;
      expect(confirmBtn).not.toBeNull();
      expect(dismissBtn).not.toBeNull();

      // F-1 (cancel via BeforeLinkFeedback): keeps popover open without calling OnSubmitLinkFeedback or showing error
      cancelFeedback = true;
      confirmBtn.click();
      await flushMicrotasks();
      expect(feedbackSpy).not.toHaveBeenCalled();
      expect(host.querySelector('[data-mj-ui-name="MJRecordPreviewPopoverController"]')).not.toBeNull();
      expect(pop.querySelector('[role="alert"]')).toBeNull();

      // F-1 (failure): shows visible inline error and keeps popover open
      cancelFeedback = false;
      feedbackResult = false;
      pop.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-confirm"]')!.click();
      await flushMicrotasks();
      expect(feedbackSpy).toHaveBeenCalledWith('link-1', 'Confirm');
      expect(pop.querySelector('[role="alert"]')?.textContent).toContain('Unable to confirm entity link.');

      // F-1 (success): closes popover cleanly
      feedbackResult = true;
      pop.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-dismiss"]')!.click();
      await flushMicrotasks();
      expect(feedbackSpy).toHaveBeenCalledWith('link-1', 'Dismiss');
      expect(host.querySelector('[data-mj-ui-name="MJRecordPreviewPopoverController"]')).toBeNull();

      // Dismiss unwraps the trigger. Reload the active fixture before testing navigation.
      expect(pill.isConnected).toBe(false);
      ctrl.Update({ Thread: threadWithActiveLink });
      const activePill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;

      // F-7: Title click -> OpenInNewTab=false; New-tab button, Ctrl+click, middle-click -> OpenInNewTab=true
      activePill.click();
      await flushMicrotasks();
      host.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
      expect(openSpy).toHaveBeenLastCalledWith(expect.objectContaining({ OpenInNewTab: false }));

      activePill.click();
      await flushMicrotasks();
      host.querySelector<HTMLButtonElement>('.mj-record-preview-new-tab-btn')!.click();
      expect(openSpy).toHaveBeenLastCalledWith(expect.objectContaining({ OpenInNewTab: true }));

      activePill.click();
      await flushMicrotasks();
      host
        .querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
      expect(openSpy).toHaveBeenLastCalledWith(expect.objectContaining({ OpenInNewTab: true }));

      activePill.click();
      await flushMicrotasks();
      host
        .querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!
        .dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
      expect(openSpy).toHaveBeenLastCalledWith(expect.objectContaining({ OpenInNewTab: true }));

      // F-10: Nested Preview RecordID mismatch exits Loading cleanly with 'Preview unavailable.'
      resolveMode = 'mismatch';
      activePill.click();
      await flushMicrotasks();
      const mismatchPop = host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]')!;
      expect(mismatchPop.querySelector('.mj-record-preview-loading')).toBeNull();
      expect(mismatchPop.querySelector('[role="alert"]')?.textContent).toContain('Preview unavailable.');
      expect(mismatchPop.textContent).not.toContain('Wrong Record');

      // F-12: Omitting OnResolveHovercard fails closed with 'Preview unavailable.' and blocks navigation
      ctrl.CloseHovercard();
      ctrl.Update({ OnResolveHovercard: undefined });
      const prevOpenCalls = openSpy.mock.calls.length;
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!.click();
      await flushMicrotasks();
      const noResolverPop = host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]')!;
      expect(noResolverPop.querySelector('[role="alert"]')?.textContent).toContain('Preview unavailable.');
      noResolverPop.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
      expect(openSpy).toHaveBeenCalledTimes(prevOpenCalls);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('Universal Record Preview (Opus F-4, F-6, F-9): hover re-render/dismissal races, loading/denied guards, focusout Tab-out, outside click, mouseleave/pointer travel, Escape edit cancel, and Quick Edit save races/errors', async () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    const openSpy = vi.fn();

    let resolveHover!: (value: unknown) => void;
    const resolveSpy = vi.fn(
      () =>
        new Promise((res) => {
          resolveHover = res;
        }),
    );

    let resolveSave!: (value: { Success: boolean; ErrorMessage?: string }) => void;
    let rejectSave!: (err: Error) => void;
    const saveSpy = vi.fn(
      () =>
        new Promise<{ Success: boolean; ErrorMessage?: string }>((res, rej) => {
          resolveSave = res;
          rejectSave = rej;
        }),
    );

    const link1 = data.Threads[0]!.EntityLinks.find((l) => l.ID === 'link-1')!;
    const editablePreview = (recordID = link1.RecordID) => ({
      Allowed: true,
      EntityID: link1.EntityID,
      EntityName: link1.EntityName,
      RecordID: recordID,
      DisplayName: 'Elena Vance',
      Fields: { City: 'Madison' },
      Preview: {
        EntityName: link1.EntityName,
        EntityDisplayName: link1.EntityName,
        EntityIcon: 'fa-solid fa-user',
        RecordID: recordID,
        Title: 'Elena Vance',
        StatusValue: 'Active',
        CanEditRecord: true,
        NameFieldName: 'Name',
        NameFieldEditable: true,
        Fields: [
          {
            FieldName: 'City',
            Label: 'City',
            Value: 'Madison',
            RawValue: 'Madison',
            IsStatusField: false,
            IsEditable: true,
            InputType: 'text' as const,
          },
        ],
      },
    });

    data.Threads[0]!.Messages[0]!.BodyHTML = null;
    const ctrl = new MJInboxThreadDetailController({
      Thread: data.Threads[0]!,
      InspectorCollapsed: true,
      PreviewHoverDelayMs: 200,
      PreviewCloseDelayMs: 150,
      OnResolveHovercard: resolveSpy as unknown as (link: typeof data.Threads[0]['EntityLinks'][0]) => Promise<never>,
      OnSaveRecordPreview: saveSpy,
      OnRecordOpenRequested: openSpy,
    });
    ctrl.Mount(host);

    const getPopover = () =>
      host.querySelector<HTMLElement>('[data-mj-ui-name="MJRecordPreviewPopoverController"]');

    try {
      // 1. F-4: Re-render during hover delay re-resolves the new connected trigger cleanly
      const oldPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
      oldPill.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      vi.advanceTimersByTime(100);
      ctrl.Update({ Thread: { ...data.Threads[0]!, Subject: 'Updated Subject Mid-Hover' } });
      expect(oldPill.isConnected).toBe(false);
      vi.advanceTimersByTime(120);
      expect(getPopover()).not.toBeNull();
      expect(resolveSpy).toHaveBeenCalledTimes(1);

      // F-9: While Loading, clicking title or open-in-new-tab MUST NOT navigate, and Quick Edit button is absent
      const loadingPop = getPopover()!;
      expect(loadingPop.querySelector('[aria-label="Quick edit summary fields"]')).toBeNull();
      loadingPop.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
      loadingPop.querySelector<HTMLButtonElement>('.mj-record-preview-new-tab-btn')!.click();
      expect(openSpy).not.toHaveBeenCalled();

      // F-6(b): Focus inside loading card is preserved when preview resolves
      loadingPop.querySelector<HTMLButtonElement>('[aria-label="Copy Record ID"]')!.focus();
      expect(loadingPop.contains(document.activeElement)).toBe(true);
      resolveHover(editablePreview());
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()!.contains(document.activeElement)).toBe(true);

      // F-9: mouseleave starts close timer, pointer travel into card cancels it, leaving card closes after grace delay
      const livePill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
      livePill.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      vi.advanceTimersByTime(80);
      getPopover()!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      vi.advanceTimersByTime(200);
      expect(getPopover()).not.toBeNull();

      getPopover()!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      vi.advanceTimersByTime(160);
      expect(getPopover()).toBeNull();

      // 2. F-4: Link dismissed during hover delay aborts cleanly and never opens
      const livePill2 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
      livePill2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      vi.advanceTimersByTime(100);
      ctrl.Update({
        Thread: {
          ...data.Threads[0]!,
          EntityLinks: data.Threads[0]!.EntityLinks.map((l) =>
            l.ID === 'link-1' ? { ...l, State: 'Dismissed' as const } : l,
          ),
        },
      });
      vi.advanceTimersByTime(150);
      expect(getPopover()).toBeNull();

      // Restore link-1 for remaining assertions
      ctrl.Update({ Thread: data.Threads[0]! });

      // 3. F-9: Restricted card hides Quick Edit even when OnSaveRecordPreview is supplied
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!.click();
      resolveHover({
        Allowed: false,
        EntityID: link1.EntityID,
        EntityName: link1.EntityName,
        RecordID: link1.RecordID,
        DisplayName: 'Elena Vance',
        Fields: {},
        Reason: 'RLS Denied',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()!.querySelector('[aria-label="Quick edit summary fields"]')).toBeNull();
      ctrl.CloseHovercard();

      // 4. F-6(a): focusout when tabbing outside card & trigger closes popover and resets aria-expanded
      const pillForFocus = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
      pillForFocus.click();
      resolveHover(editablePreview());
      await vi.advanceTimersByTimeAsync(0);
      const outsideBtn = document.createElement('button');
      document.body.appendChild(outsideBtn);
      try {
        const previewHost = host.querySelector<HTMLElement>('[data-testid="inbox-record-preview-host"]')!;
        previewHost.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outsideBtn }));
        vi.advanceTimersByTime(160);
        expect(getPopover()).toBeNull();
        expect(pillForFocus.getAttribute('aria-expanded')).toBe('false');
      } finally {
        outsideBtn.remove();
      }

      // 5. F-9: Outside pointerdown closes card cleanly
      pillForFocus.click();
      resolveHover(editablePreview());
      await vi.advanceTimersByTimeAsync(0);
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(getPopover()).toBeNull();

      // 6. F-9: Escape cancels Quick Edit without closing popover; failed & rejected saves show inline error
      pillForFocus.click();
      resolveHover(editablePreview());
      await vi.advanceTimersByTimeAsync(0);
      getPopover()!.querySelector<HTMLButtonElement>('[aria-label="Quick edit summary fields"]')!.click();
      expect(getPopover()!.querySelector('[aria-label="Edit City"]')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(getPopover()).not.toBeNull();
      expect(getPopover()!.querySelector('[aria-label="Edit City"]')).toBeNull();

      // Failed save (Success: false) keeps edit mode open with error alert
      getPopover()!.querySelector<HTMLButtonElement>('[aria-label="Quick edit summary fields"]')!.click();
      const cityInput = getPopover()!.querySelector<HTMLInputElement>('[aria-label="Edit City"]')!;
      cityInput.value = 'Austin';
      cityInput.dispatchEvent(new Event('input', { bubbles: true }));
      const clickSave = () =>
        [...getPopover()!.querySelectorAll<HTMLButtonElement>('button')].find(
          (b) => b.textContent?.trim() === 'Save',
        )!.click();
      clickSave();
      resolveSave({ Success: false, ErrorMessage: 'Validation rejected city.' });
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()!.querySelector('[role="alert"]')?.textContent).toContain('Validation rejected city.');
      expect(getPopover()!.querySelector('[aria-label="Edit City"]')).not.toBeNull();

      // Rejected save promise shows error message
      clickSave();
      rejectSave(new Error('Network offline during save'));
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()!.querySelector('[role="alert"]')?.textContent).toContain('Network offline during save');

      // 7. F-9: Quick Edit save race — thread switch or Close mid-save ignores late save resolution
      clickSave();
      ctrl.Update({ Thread: data.Threads[1]! });
      resolveSave({ Success: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()).toBeNull();

      // Close mid-save ignores late rejection
      ctrl.Update({ Thread: data.Threads[0]! });
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!.click();
      resolveHover(editablePreview());
      await vi.advanceTimersByTimeAsync(0);
      getPopover()!.querySelector<HTMLButtonElement>('[aria-label="Quick edit summary fields"]')!.click();
      const cityInput2 = getPopover()!.querySelector<HTMLInputElement>('[aria-label="Edit City"]')!;
      cityInput2.value = 'Denver';
      cityInput2.dispatchEvent(new Event('input', { bubbles: true }));
      clickSave();
      ctrl.CloseHovercard();
      rejectSave(new Error('Late error after close'));
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()).toBeNull();

      // Destroy mid-save ignores late resolution
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!.click();
      resolveHover(editablePreview());
      await vi.advanceTimersByTimeAsync(0);
      getPopover()!.querySelector<HTMLButtonElement>('[aria-label="Quick edit summary fields"]')!.click();
      const cityInput3 = getPopover()!.querySelector<HTMLInputElement>('[aria-label="Edit City"]')!;
      cityInput3.value = 'Seattle';
      cityInput3.dispatchEvent(new Event('input', { bubbles: true }));
      clickSave();
      ctrl.Destroy();
      resolveSave({ Success: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(getPopover()).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
      vi.useRealTimers();
    }
  });

  it('Dogfood 6-fix suite: splitters + collapse emit OnLayoutChange, Active/Hidden hides account threads, Folders picker saves Outlook folders, and 1-click AI Triage renders collapsible triage strip', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    data.Accounts.push({
      ID: 'acct-demo-hidden',
      ChannelTypeID: 'ch-outlook',
      ChannelTypeName: 'OutlookGraph',
      DriverClass: 'OutlookGraph',
      Category: 'FirstParty',
      DisplayLabel: 'Demo Hidden Account',
      AddressOrHandle: 'demo@morecheese.org',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
      IncludedFolders: ['Inbox'],
    });
    data.Threads.push({
      ...data.Threads[0]!,
      ID: 'thr-demo-1',
      AccountID: 'acct-demo-hidden',
      Subject: 'Demo Cheese Thread',
      IsRead: false,
    });

    const layoutSpy = vi.fn();
    const listFoldersSpy = vi.fn(async () => ({
      Success: true,
      Folders: [
        { ID: 'f-inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 3, IsSystemFolder: true },
        { ID: 'f-archive', Name: 'Archive', DisplayName: 'Archive', MessageCount: 40, IsSystemFolder: true },
      ],
      IncludedFolders: ['Inbox'],
    }));
    const updatePolicySpy = vi.fn(async (req: { AccountID: string; IncludedFolders?: string[]; IsActive?: boolean }) => ({
      Success: true,
      AccountID: req.AccountID,
      IsActive: req.IsActive,
      IncludedFolders: req.IncludedFolders,
    }));
    const triageSpy = vi.fn(async (threadID: string) => ({
      Success: true,
      ThreadID: threadID,
      Priority: 'High' as const,
      CategoryName: 'Action Required',
      Summary: 'Customer requested follow-up on renewal invoice.',
      NeedsReply: true,
      SuggestedTags: ['renewal'],
    }));

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      LayoutPrefs: { NavWidth: 260, ListWidth: 360, NavCollapsed: false, ListCollapsed: false },
      Callbacks: {
        OnLayoutChange: layoutSpy,
        OnListAccountFolders: listFoldersSpy,
        OnUpdateAccountSyncPolicy: updatePolicySpy,
        OnTriageThread: triageSpy,
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Splitters & collapsible panes emit OnLayoutChange
      expect(host.querySelector('[data-testid="inbox-splitter-nav"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-splitter-list"]')).not.toBeNull();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-slim-nav-btn"]')!.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(expect.objectContaining({ NavMode: 'slim', NavCollapsed: false }));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-hide-nav-btn"]')!.click();
      expect(host.querySelector('[data-testid="inbox-nav-collapsed-strip"]')).not.toBeNull();
      expect(layoutSpy).toHaveBeenLastCalledWith(expect.objectContaining({ NavCollapsed: true }));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-expand-nav-btn"]')!.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(expect.objectContaining({ NavCollapsed: false }));

      // Double-click splitter resets width to default 248px
      host.querySelector<HTMLElement>('[data-testid="inbox-splitter-nav"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(layoutSpy).toHaveBeenLastCalledWith(expect.objectContaining({ NavWidth: 248 }));

      // 2. Active/Hidden toggle in Connected Accounts modal filters out hidden account threads immediately
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-demo-1"]')).not.toBeNull();
      ctrl.OpenChannelRegistry();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-account-row-acct-demo-hidden"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-toggle-acct-acct-demo-hidden"]')!.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith({ AccountID: 'acct-demo-hidden', IsActive: false });
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-demo-1"]')).toBeNull();

      // 3. Outlook Folders tab loads folders and saves updated selection via sticky modal footer
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-account-row-acct-1"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-folders-acct-acct-1"]')!.click();
      await flushMicrotasks();
      expect(listFoldersSpy).toHaveBeenCalledWith('acct-1');
      const archiveCb = host.querySelector<HTMLInputElement>('[data-testid="inbox-folder-checkbox-acct-1-Archive"]')!;
      archiveCb.checked = true;
      archiveCb.dispatchEvent(new Event('change'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channels-save-btn"]')!.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith(
        expect.objectContaining({ AccountID: 'acct-1', IncludedFolders: ['Inbox', 'Archive'], ResetCursor: true }),
      );
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channels-cancel-btn"]')!.click();

      // 4. 1-click AI Triage button renders collapsible AI triage strip (0px before clicked)
      expect(host.querySelector('[data-testid="inbox-thread-triage-strip"]')).toBeNull();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-ai-triage"]')!.click();
      await flushMicrotasks();
      expect(triageSpy).toHaveBeenCalledWith('thread-1');
      const triageStrip = host.querySelector('[data-testid="inbox-thread-triage-strip"]')!;
      expect(triageStrip).not.toBeNull();
      expect(triageStrip.textContent).toContain('High');
      expect(triageStrip.textContent).toContain('Action Required');
      expect(triageStrip.textContent).toContain('Customer requested follow-up');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});

describe('Canvas workspace layout and connected records', () => {
  function element<T extends HTMLElement = HTMLButtonElement>(host: HTMLElement, id: string): T {
    const match = host.querySelector<T>(`[data-testid="${id}"]`);
    if (!match) throw new Error('Missing ' + id);
    return match;
  }

  it('migrates legacy hidden navigation, switches slim flyouts, and retains the selected view through a full restore', async () => {
    const host = document.createElement('div');
    const changed = vi.fn();
    const folders = vi.fn(async () => ({ Success: true, Folders: [], IncludedFolders: ['Inbox'] }));
    const policy = vi.fn(async () => ({ Success: true, AccountID: 'acct-1', IsActive: false }));
    const ctrl = new MJInboxWorkspaceController({
      Data: createFixtureData(), LayoutPrefs: { NavCollapsed: true },
      Callbacks: { OnLayoutChange: changed, OnListAccountFolders: folders, OnUpdateAccountSyncPolicy: policy },
    });
    ctrl.Mount(host);
    try {
      expect(ctrl.GetLayoutPrefs().NavMode).toBe('hidden');
      expect(host.querySelector('.mj-inbox-rail')).toBeNull();
      element(host, 'inbox-restore-slim-btn').click();
      expect(ctrl.GetLayoutPrefs()).toMatchObject({ NavMode: 'slim', NavCollapsed: false });
      expect(element(host, 'inbox-splitter-nav').style.display).toBe('none');
      const flyout = element(host, 'inbox-nav-flyout');
      element(host, 'inbox-slim-views').dispatchEvent(new MouseEvent('mouseenter'));
      expect(flyout.hidden).toBe(false);
      expect(element(flyout, 'inbox-view-starred')).toBeTruthy();
      element(host, 'inbox-slim-channels').dispatchEvent(new MouseEvent('mouseenter'));
      element(flyout, 'inbox-rail-folders-acct-1').click();
      await flushMicrotasks();
      expect(folders).toHaveBeenCalledWith('acct-1');
      element(host, 'inbox-slim-rail').dispatchEvent(new MouseEvent('mouseleave'));
      element(host, 'inbox-folder-panel-acct-1').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(flyout.hidden).toBe(false);
      expect(element<HTMLInputElement>(host, 'inbox-folder-checkbox-acct-1-Inbox').checked).toBe(true);
      element(host, 'inbox-cancel-folders-acct-1').click();
      element(host, 'inbox-slim-accounts').click();
      element(flyout, 'inbox-rail-toggle-acct-1').click();
      await flushMicrotasks();
      expect(policy).toHaveBeenCalledWith({ AccountID: 'acct-1', IsActive: false });
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBeNull();
      element(host, 'inbox-slim-flagged').click();
      element(host, 'inbox-hide-nav-btn').click();
      expect(ctrl.GetLayoutPrefs().NavCollapsed).toBe(true);
      element(host, 'inbox-expand-nav-btn').click();
      expect(ctrl.GetStreamState().ActiveView).toBe('starred');
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ NavMode: 'full', NavCollapsed: false }));
      ctrl.UpdateLayoutPrefs({ NavCollapsed: true });
      expect(ctrl.GetLayoutPrefs().NavMode).toBe('hidden');
    } finally { ctrl.Destroy(); }
  });

  it('switches the reading surface, preserves draft and HTML preferences, and groups earlier turns', () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const thread = data.Threads[0]!;
    const message = thread.Messages[0]!;
    thread.Messages = ['early-a', 'early-b', 'previous'].map(ID => ({ ...message, ID, BodyHTML: null }));
    thread.Messages.push(message);
    const changed = vi.fn();
    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: { OnLayoutChange: changed },
    });
    ctrl.Mount(host);
    try {
      const draft = host.querySelector<HTMLTextAreaElement>('.mj-inbox-reply-dock [data-testid="inbox-composer-textarea"]')!;
      draft.value = 'Keep my reply';
      draft.dispatchEvent(new Event('input', { bubbles: true }));
      expect(host.querySelector('.mj-inbox-classic')).toBeTruthy();
      expect(element(host, 'inbox-earlier-messages').textContent).toBe('2 earlier messages');
      element(host, 'inbox-earlier-messages').click();
      expect(host.querySelectorAll('.mj-inbox-msg-card')).toHaveLength(4);
      element(host, 'inbox-msg-html-toggle-msg-1').click();
      element(host, 'inbox-open-governance-btn').click();
      element(host, 'inbox-settings-menu-preferences').click();
      element(host, 'inbox-view-mode-timeline').click();
      expect(host.querySelectorAll('.mj-inbox-timeline .mj-inbox-msg-card')).toHaveLength(4);
      expect(host.querySelector('[data-testid="inbox-msg-msg-1"] iframe')).toBeNull();
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ ThreadViewMode: 'timeline' }));
      element(host, 'inbox-density-toggle').click();
      element(host, 'inbox-view-mode-classic').click();
      element(host, 'inbox-utility-close').click();
      expect(ctrl.GetLayoutPrefs()).toMatchObject({ ThreadViewMode: 'classic', Density: 'compact' });
      expect(host.querySelector<HTMLTextAreaElement>('.mj-inbox-reply-dock [data-testid="inbox-composer-textarea"]')!.value).toBe('Keep my reply');
    } finally { ctrl.Destroy(); }
  });

  it('deduplicates across sources, opens, copies and resolves the universal preview, and links from the empty state', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const thread = data.Threads[0]!;
    const link = thread.EntityLinks[0]!;
    thread.RecordLinks = [{ ...link, ID: 'other', State: 'Active' }];
    thread.Messages[0]!.EntityLinks = [{ ...link, ID: 'message-link', RecordID: 'rec-102' }];
    thread.EntityReferences = [{ ...link, ID: 'foreign', ThreadID: 'another-thread' }];
    const open = vi.fn();
    const copy = vi.fn(async () => undefined);
    const oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true });
    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnRecordOpenRequested: open,
        OnResolveHovercard: async item => ({
          ...item, Allowed: true, Fields: { City: 'Madison', Status: 'Active' },
        }),
      },
    });
    ctrl.Mount(host);
    try {
      await flushMicrotasks();
      expect(host.querySelectorAll('[data-mj-ui-name="MJRecordPreviewCardController"]')).toHaveLength(3);
      expect(host.querySelector('.mj-inbox-reader-header [data-mj-ui-name="MJRecordPreviewCardController"]')).toBeNull();
      expect(element(host, 'inbox-toggle-inspector').textContent).toContain('3');
      const firstCard = element(host, 'inbox-record-link-1');
      expect(firstCard.textContent).toContain('Madison');
      firstCard.querySelector<HTMLButtonElement>('.mj-record-preview-title-link')!.click();
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ EntityID: link.EntityID, RecordID: link.RecordID }));
      const copyBtn = firstCard.querySelector<HTMLButtonElement>('[aria-label="Copy Record ID"]')!;
      copyBtn.click();
      await flushMicrotasks();
      expect(copy).toHaveBeenCalledWith(link.RecordID);
      expect(copyBtn.textContent).toContain('Copied!');
      element(host, 'inbox-collapse-inspector').click();
      expect(element(host, 'inbox-inspector').hidden).toBe(true);
      element(host, 'inbox-toggle-inspector').click();
      expect(element(host, 'inbox-inspector').hidden).toBe(false);
      const empty = createFixtureData();
      empty.Threads[0]!.EntityLinks = [];
      ctrl.UpdateData(empty);
      expect(host.querySelectorAll('[data-mj-ui-name="MJRecordPreviewCardController"]')).toHaveLength(0);
      element(host, 'inbox-link-record-empty').click();
      expect(element(host, 'inbox-attach-modal').dataset['open']).toBe('true');
    } finally {
      ctrl.Destroy();
      if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('resizes all three panes, resets on double-click and releases iframe and selection locks on teardown', () => {
    const host = document.createElement('div');
    const changed = vi.fn();
    const ctrl = new MJInboxWorkspaceController({ Data: createFixtureData(), Callbacks: { OnLayoutChange: changed } });
    ctrl.Mount(host);
    const before = document.body.style.userSelect;
    try {
      expect(host.querySelectorAll('.mj-inbox-splitter[role="separator"][aria-orientation="vertical"]')).toHaveLength(4);
      expect(element(host, 'inbox-splitter-preview').style.display).toBe('none');
      expect(host.querySelector('[data-testid="inbox-composer-resizer"]')?.getAttribute('aria-orientation')).toBe('horizontal');
      expect(host.querySelector('.mj-inbox-sandbox-frame')).toBeTruthy();
      for (const [pane, field, direction] of [['nav', 'NavWidth', 1], ['list', 'ListWidth', 1], ['inspector', 'InspectorWidth', -1]] as const) {
        const splitter = element(host, 'inbox-splitter-' + pane);
        const initial = ctrl.GetLayoutPrefs()[field];
        changed.mockClear();
        splitter.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100 }));
        expect(document.body.style.userSelect).toBe('none');
        expect(document.body.dataset['mjInboxResizing']).toBe('true');
        expect(element(host, 'inbox-workspace-root').dataset['resizing']).toBe('true');
        window.dispatchEvent(new MouseEvent('pointermove', { clientX: 130 }));
        expect(ctrl.GetLayoutPrefs()[field]).toBe(initial + direction * 30);
        expect(changed).not.toHaveBeenCalled();
        window.dispatchEvent(new MouseEvent('pointerup'));
        expect(changed).toHaveBeenCalledTimes(1);
        expect(document.body.style.userSelect).toBe(before);
        splitter.dispatchEvent(new MouseEvent('dblclick'));
        expect(ctrl.GetLayoutPrefs()[field]).toBe(initial);
      }
      element(host, 'inbox-collapse-list-btn').click();
      expect(element(host, 'inbox-splitter-nav').style.display).toBe('none');
      expect(element(host, 'inbox-splitter-list').style.display).toBe('none');
      element(host, 'inbox-expand-list-btn').click();
      element(host, 'inbox-splitter-inspector').dispatchEvent(new MouseEvent('pointerdown'));
    } finally { ctrl.Destroy(); }
    expect(document.body.style.userSelect).toBe(before);
    expect(document.body.dataset['mjInboxResizing']).toBeUndefined();
  });

  it('Live dogfooding fixes: editable To bar, dark HTML canvas toggle, attachment downloads, composer expand, GroupLabel, and 1-click Sync UX', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    document.documentElement.setAttribute('data-theme', 'dark');
    const data = createFixtureData();
    data.Accounts[0]!.GroupLabel = 'ICF Demo';
    data.Threads[0]!.Messages[0]!.BodyHTML = '<p style="color:#000;background:#fff">ICF Q1 Standards Plan</p>';
    data.Threads[0]!.Messages[0]!.Attachments = [
      { ID: 'att-q1', FileName: 'ICF-Q1-Standards.pdf', ContentType: 'application/pdf', SizeBytes: 253952 },
    ];
    const getAttachmentSpy = vi.fn().mockResolvedValue({
      Success: true,
      Name: 'ICF-Q1-Standards.pdf',
      ContentType: 'application/pdf',
      Base64Content: btoa('PDF'),
      SizeBytes: 3,
    });
    const syncSpy = vi.fn().mockResolvedValue({
      Success: true,
      AccountID: data.Accounts[0]!.ID,
      SyncedThreads: 3,
      SyncedMessages: 3,
    });

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnGetAttachmentContent: getAttachmentSpy,
        OnSyncAccount: syncSpy,
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Instance-configured GroupLabel renders cleanly in sidebar without hardcoding in core
      expect(host.querySelector(`[data-testid="inbox-channel-${data.ChannelTypes[0]!.ID}"]`)?.textContent).toContain('ICF Demo');

      // 2. Dark-mode HTML iframe renders with dark surface + 1-click light background toggle
      const darkFrame = host.querySelector<HTMLIFrameElement>('.mj-inbox-sandbox-frame')!;
      expect(darkFrame.dataset['themeSurface']).toBe('dark');
      expect(darkFrame.srcdoc).toContain('color-scheme:dark');
      const canvasToggle = element(host, `inbox-msg-canvas-toggle-${data.Threads[0]!.Messages[0]!.ID}`);
      canvasToggle.click();
      const lightFrame = host.querySelector<HTMLIFrameElement>('.mj-inbox-sandbox-frame')!;
      expect(lightFrame.dataset['themeSurface']).toBe('light');
      expect(lightFrame.srcdoc).toContain('background:#ffffff');

      // 3. Clickable attachment chip triggers OnGetAttachmentContent
      const attBtn = element(host, 'inbox-msg-attachment-att-q1');
      expect(attBtn.textContent).toContain('ICF-Q1-Standards.pdf');
      expect(attBtn.textContent).toContain('248 KB');
      attBtn.click();
      await flushMicrotasks();
      expect(getAttachmentSpy).toHaveBeenCalledWith(data.Threads[0]!.Messages[0]!.ID, 'att-q1');

      // 4. Editable To: input in Reply mode adds recipient and activates Send
      const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-composer-to-input"]')!;
      toInput.value = 'colleague@acme.internal';
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-composer-to-chip-colleague@acme.internal"]')).not.toBeNull();

      // 5. Expand/restore composer button toggles full-pane composer state
      const expandBtn = element(host, 'inbox-composer-expand-btn');
      expandBtn.click();
      expect(host.querySelector('.mj-inbox-reader-pane')?.getAttribute('data-composer-expanded')).toBe('true');
      element(host, 'inbox-composer-expand-btn').click();
      expect(host.querySelector('.mj-inbox-reader-pane')?.getAttribute('data-composer-expanded')).toBeNull();

      // 6. 1-click Sync button in left rail syncs active accounts quietly (no success toast)
      element(host, 'inbox-sync-all-btn').click();
      await flushMicrotasks();
      expect(syncSpy).toHaveBeenCalledWith(data.Accounts[0]!.ID);
      expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent ?? '').toBe('');
    } finally {
      document.documentElement.removeAttribute('data-theme');
      ctrl.Destroy();
      host.remove();
    }
  });
});

describe('Inbox Pass 2 L1 DOM upgrades (chat-native Teams composer, participant stack, reactions, avatars, SVG vendor icons, Rule chip, coalescing, Settings drawer)', () => {
  it('renders chat-native Teams composer header, participant stack popover, reaction pills + quick-react optimistic toggle, SVG vendor icons, Rule chip, and 4-tab Settings drawer', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    data.ChannelTypes = [
      {
        ...data.ChannelTypes[0]!,
        ID: 'ch-outlook',
        Name: 'OutlookGraph',
        DisplayName: 'Microsoft Outlook',
        DriverClass: 'OutlookGraph',
      },
      {
        ...data.ChannelTypes[0]!,
        ID: 'ch-teams',
        Name: 'TeamsDelegatedChat',
        DisplayName: 'Microsoft Teams Chat',
        DriverClass: 'TeamsDelegatedChat',
        Capabilities: { ...data.ChannelTypes[0]!.Capabilities, Shape: 'Conversation', SupportsReactions: true },
      },
    ];
    data.Accounts = [
      ...data.Accounts,
      {
        ...data.Accounts[0]!,
        ID: 'acct-teams',
        ChannelTypeID: 'ch-teams',
        ChannelTypeName: 'Microsoft Teams Chat',
        DriverClass: 'TeamsDelegatedChat',
        DisplayLabel: 'Claire — Teams',
        AddressOrHandle: 'claire@cheese-federation.org',
        IsActive: true,
      },
    ];
    data.Categories = [{ ID: 'cat-1', Name: 'Key Sponsors', Description: 'Executive sponsors' }];
    data.TriageSteering = 'Prioritize board members.';

    const teamsThread = {
      ...data.Threads[0]!,
      ID: 'thr-teams-icf-leadership',
      AccountID: data.Accounts[0]!.ID,
      ChannelTypeID: 'ch-teams',
      ChannelDisplayName: 'Microsoft Teams Chat',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation' as const,
      SourceChannelKind: 'Teams' as const,
      SupportsReactions: true,
      Subject: 'ICF Leadership',
      IsExternalAudience: false,
      TriagePriority: 'Urgent' as const,
      TriageCategoryName: 'Key Sponsors',
      TriageSummary: null,
      TriagePromptRunID: null,
      Participants: [
        { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', IsExternal: false },
        { Name: 'Astrid Lindqvist', Address: 'astrid@cheese-federation.org', IsExternal: false },
        { Name: 'Sarah Chen', Address: 'elena@cheese-federation.org', IsExternal: false },
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
      ],
      EntityLinks: [
        {
          ID: 'link-p', ThreadID: 'thr-teams-icf-leadership', EntityID: 'e-people', EntityName: 'People', RecordID: 'p-1',
          DisplayName: 'Marco Bellini', MatchedText: 'marco@cheese-federation.org', State: 'Confirmed' as const, Confidence: 0.95,
        },
        {
          ID: 'link-u', ThreadID: 'thr-teams-icf-leadership', EntityID: 'e-users', EntityName: 'MJ: Users', RecordID: 'u-1',
          DisplayName: 'Marco Bellini', MatchedText: 'marco@cheese-federation.org', State: 'Active' as const, Confidence: 0.9,
        },
      ],
      Messages: [
        {
          ...data.Threads[0]!.Messages[0]!,
          ID: 'msg-teams-1',
          ThreadID: 'thr-teams-icf-leadership',
          SourceChannelKind: 'Teams' as const,
          SenderName: 'Marco Bellini',
          SenderAddress: '00000000-0000-4000-8000-00000000a001',
          SenderExternalUserID: '00000000-0000-4000-8000-00000000a001',
          Recipients: [],
          BodyPlainText: 'Agenda ready for ICF Leadership.',
          BodyHTML: null,
          IsExternalAudience: false,
          Reactions: [
            { Emoji: '👍', ReactionType: 'like', Count: 2, Users: [{ Name: 'Astrid Lindqvist' }, { Name: 'Sarah Chen' }], ReactedByMe: false },
          ],
        },
      ],
    };
    data.Threads = [teamsThread];

    const toggleReaction = vi.fn(async () => ({
      Success: true,
      MessageID: 'msg-teams-1',
      Reactions: [
        { Emoji: '👍', ReactionType: 'like', Count: 3, Users: [{ Name: 'Astrid Lindqvist' }, { Name: 'Sarah Chen' }, { Name: 'Claire' }], ReactedByMe: true },
      ],
    }));
    const resolveAvatar = vi.fn(async () => 'data:image/jpeg;base64,/9j/4AAQ');
    const saveSteering = vi.fn(async () => true);

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnToggleMessageReaction: toggleReaction,
        OnResolveParticipantAvatar: resolveAvatar,
        OnSaveTriageSteering: saveSteering,
      },
    });
    ctrl.Mount(host);
    try {
      await flushMicrotasks();

      // 1. Clean vendor names + inline SVG icons in left rail & thread list & detail
      expect(host.querySelector('[data-testid="inbox-channel-ch-outlook"]')!.textContent).toContain('Outlook');
      expect(host.querySelector('[data-testid="inbox-channel-ch-teams"]')!.textContent).toContain('Teams');
      expect(host.querySelector('[data-testid="inbox-channel-ch-teams"] svg[data-vendor="teams"]')).toBeTruthy();

      // 2. Compact chat-native composer (NO redundant participant banner, NO email tabs/To bar, NO bogus external banner, inline expand!)
      expect(host.querySelector('[data-testid="inbox-chat-composer-header"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-composer-expand-btn"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-composer-mode-replyAll"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-composer-to-input"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-composer-external-guardrail"]')).toBeNull();

      // 3. Raw GUID never rendered in message subtitle
      expect(host.querySelector('[data-testid="inbox-msg-msg-teams-1"]')!.textContent).not.toContain('00000000-0000-4000');

      // 4. Participant stack + popover
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="inbox-participants-trigger"]')!;
      expect(trigger.textContent).toContain('Marco Bellini, Astrid Lindqvist, Sarah Chen + 1 other');
      trigger.click();
      const popover = host.querySelector('[data-testid="inbox-participants-popover"]');
      expect(popover).toBeTruthy();
      expect(popover!.textContent).toContain('Participants (4)');
      expect(popover!.textContent).toContain('Internal');

      // 5. Rule triage source chip (NOT "AI Triage" when TriageSummary & TriagePromptRunID are null)
      const triageChip = host.querySelector('[data-testid="inbox-triage-source-chip"]');
      expect(triageChip!.textContent).toBe('Rule');

      // 6. Coalesced Connected Records: 1 primary People card + "Also: Users ↗" chip
      expect(host.querySelectorAll('[data-mj-ui-name="MJRecordPreviewCardController"]')).toHaveLength(1);
      expect(host.querySelector('[data-testid="inbox-record-also-link-u"]')!.textContent).toContain('Also: Users');

      // 7. Reactions pill + click toggle
      const likePill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-teams-1-like"]')!;
      expect(likePill.textContent).toContain('👍');
      expect(likePill.textContent).toContain('2');
      likePill.click();
      await flushMicrotasks();
      expect(toggleReaction).toHaveBeenCalledWith({ MessageID: 'msg-teams-1', ReactionType: 'like', Action: 'add' });

      // 8. Lazy avatar resolver called
      expect(resolveAvatar).toHaveBeenCalled();

      // 9. Unified 4-tab Settings Slide-In Drawer (Display & Layout, AI & Categories, Rules, Governance) via Settings menu
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      expect(host.querySelector('[data-testid="inbox-settings-drawer"]')).toBeTruthy();
      expect(host.querySelector('[data-testid="inbox-tab-display"]')).toBeTruthy();
      expect(host.querySelector('[data-testid="inbox-tab-ai"]')).toBeTruthy();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-tab-ai"]')!.click();
      const steeringInput = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-triage-steering-input"]')!;
      expect(steeringInput.value).toBe('Prioritize board members.');
      steeringInput.value = 'Flag Leadership threads High';
      steeringInput.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-save-triage-steering-btn"]')!.click();
      await flushMicrotasks();
      expect(saveSteering).toHaveBeenCalledWith('Flag Leadership threads High');
    } finally {
      ctrl.Destroy();
    }
  });
});

describe('Live smoke-test 8-fix suite (attachments, scroll preservation, default immediate send, external confirmation pref, gear icon, quiet sync, hide inactive accounts)', () => {
  it('surfaces attachments from collapsed earlier messages in thread header + collapsed bar and downloads on click', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const baseMsg = data.Threads[0]!.Messages[0]!;
    data.Threads[0]!.MessageCount = 3;
    data.Threads[0]!.Messages = [
      {
        ...baseMsg,
        ID: 'msg-att-original',
        Subject: 'Claire Q1 Priorities',
        BodyPlainText: 'Attached is the ICF Q1 standards doc.',
        BodyHTML: null,
        Attachments: [
          {
            ID: 'att-docx-1',
            FileName: 'ICF Q1 Standards Review.docx',
            ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            SizeBytes: 15904,
            IsInline: false,
          },
        ],
      },
      { ...baseMsg, ID: 'msg-reply-1', Subject: 'Re: Claire Q1 Priorities', BodyPlainText: 'Thanks!', BodyHTML: null, Attachments: [] },
      { ...baseMsg, ID: 'msg-reply-2', Subject: 'Re: Claire Q1 Priorities', BodyPlainText: 'Sounds good.', BodyHTML: null, Attachments: [] },
    ];
    const getAttachmentSpy = vi.fn(async () => ({
      Success: true,
      Name: 'ICF Q1 Standards Review.docx',
      ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      Base64Content: btoa('fake-docx'),
      SizeBytes: 15904,
    }));

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: { OnGetAttachmentContent: getAttachmentSpy },
    });
    ctrl.Mount(host);
    try {
      // Compact thread header attachments icon pill (📎 1) opens popover listing all thread attachments
      const headerAttBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-header-attachments-btn"]')!;
      expect(headerAttBtn).not.toBeNull();
      expect(headerAttBtn.textContent).toContain('1');
      headerAttBtn.click();
      const headerChip = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-attachment-att-docx-1"]')!;
      expect(headerChip).not.toBeNull();
      expect(headerChip.textContent).toContain('ICF Q1 Standards Review.docx');
      expect(headerChip.textContent).toContain('15.5 KB');

      const collapsedBadge = host.querySelector('[data-testid="inbox-msg-collapsed-att-msg-att-original"]');
      expect(collapsedBadge).not.toBeNull();
      expect(collapsedBadge?.textContent).toContain('1');

      headerChip.click();
      await flushMicrotasks();
      expect(getAttachmentSpy).toHaveBeenCalledWith('msg-att-original', 'att-docx-1');
    } finally {
      ctrl.Destroy();
    }
  });

  it('preserves scrollTop on thread list click and on reaction click, resetting detail scrollTop only when ThreadID changes', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    data.Threads[0]!.SupportsReactions = true;
    data.Threads[0]!.SourceChannelKind = 'Teams';
    data.Threads[0]!.Messages[0]!.Reactions = [
      { Emoji: '👍', ReactionType: 'like', Count: 1, Users: [{ Name: 'Marco' }], ReactedByMe: false },
    ];
    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnToggleMessageReaction: async (req) => ({
          Success: true,
          MessageID: req.MessageID,
          Reactions: [{ Emoji: '👍', ReactionType: 'like', Count: 2, Users: [{ Name: 'Marco' }, { Name: 'You' }], ReactedByMe: true }],
        }),
      },
    });
    ctrl.Mount(host);
    try {
      const readerScroll = host.querySelector<HTMLElement>('.mj-inbox-reader-scroll')!;
      readerScroll.scrollTop = 310;

      // Reaction click preserves reader scrollTop!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-pill-msg-1-like"]')!.click();
      await flushMicrotasks();
      expect(readerScroll.scrollTop).toBe(310);

      // Thread list click preserves stream list scrollTop AND resets reader scrollTop because ThreadID changed!
      const listBefore = host.querySelector<HTMLElement>('.mj-inbox-stream-list')!;
      listBefore.scrollTop = 240;
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-2"]')!.click();
      await flushMicrotasks();
      const listAfter = host.querySelector<HTMLElement>('.mj-inbox-stream-list')!;
      expect(listAfter.scrollTop).toBe(240);
      expect(readerScroll.scrollTop).toBe(0);
    } finally {
      ctrl.Destroy();
    }
  });

  it('defaults external confirmation OFF and immediate send (0s) ON, configures both in Display & Layout, uses gear icon, hides inactive accounts/channels, and runs quiet batched sync', async () => {
    const host = document.createElement('div');
    const data = createFixtureData({
      Governance: {
        EffectivePolicy: {
          ...CreateFailClosedGovernancePolicy(),
          InternalDomains: ['acme.internal'],
        },
        LockedByTier: {
          AllowExternalAutoSend: 'Organization',
          RequireApprovalForExternal: 'Organization',
        },
        AppliedPolicyIDs: ['org-1'],
      },
      ChannelTypes: [
        ...createFixtureData().ChannelTypes,
        {
          ID: 'ch-icf',
          Name: 'LocalJsonMultiSource',
          DisplayName: 'ICF Demo',
          DriverClass: 'LocalJsonMultiSource',
          Category: 'Custom',
          AuthMode: 'Local',
          Icon: 'fa-solid fa-database',
          IsActive: true,
          Capabilities: {
            Shape: 'Mail',
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: 'LocalOnly',
            CachePolicy: 'EncryptedBodyCache',
            ExternalAudienceAware: true,
          },
        },
      ],
      Accounts: [
        ...createFixtureData().Accounts,
        {
          ...createFixtureData().Accounts[0]!,
          ID: 'acct-icf-hidden',
          ChannelTypeID: 'ch-icf',
          ChannelTypeName: 'ICF Demo',
          DriverClass: 'LocalJsonMultiSource',
          DisplayLabel: 'ICF Executive Inbox',
          AddressOrHandle: 'demo@morecheese.org',
          IsActive: false,
        },
      ],
    });
    const sendReplySpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 'thread-1',
      MessageID: 'sent-1',
      OutboxState: 'Sent' as const,
    }));
    const saveGovSpy = vi.fn(async (patch: Partial<InboxWorkspaceData['Governance']['EffectivePolicy']>) => ({
      Success: true,
      Governance: {
        ...data.Governance,
        EffectivePolicy: { ...data.Governance.EffectivePolicy, ...patch },
      },
    }));
    const syncAllSpy = vi.fn(async () => {});

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: {
        OnSendReply: sendReplySpy,
        OnSaveGovernance: saveGovSpy,
        OnSyncAllAccounts: syncAllSpy,
      },
    });
    ctrl.Mount(host);
    try {
      // 1. Gear icon Settings & help menu button (no word "Settings")
      const settingsBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!;
      expect(settingsBtn.textContent?.trim()).toBe('');
      expect(settingsBtn.querySelector('i.fa-solid.fa-gear')).not.toBeNull();
      expect(settingsBtn.getAttribute('aria-label')).toBe('Settings & help');
      expect(settingsBtn.getAttribute('aria-haspopup')).toBe('menu');

      // 2. Inactive account and empty channel group ("ICF Demo") are hidden from left rail, visible in Accounts & Plugins via footer gear menu
      const rail = host.querySelector('.mj-inbox-rail')!;
      expect(rail.textContent).not.toContain('ICF Demo');
      expect(rail.textContent).not.toContain('ICF Executive Inbox');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-settings-btn"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-accounts-btn"]')!.click();
      expect(host.querySelector('[data-testid="inbox-channel-registry-modal"]')?.textContent).toContain('ICF Executive Inbox');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channels-close"]')!.click();

      // 3. Default external confirmation OFF (no amber checkbox) and immediate send ("Send" button)
      expect(host.querySelector('[data-testid="inbox-external-guardrail"]')).toBeNull();
      const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
      expect(sendBtn.textContent).toBe('Send');
      const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      textarea.value = 'Sending immediately without extra friction!';
      textarea.dispatchEvent(new Event('input'));
      expect(sendBtn.disabled).toBe(false);
      sendBtn.click();
      await flushMicrotasks();
      expect(sendReplySpy).toHaveBeenCalledTimes(1);
      // R3-H4: Client accurately submits ExternalAcknowledged=false when no confirmation checkbox was shown/checked.
      expect(sendReplySpy.mock.calls[0]![0].ExternalAcknowledged).toBe(false);

      // 4. Settings -> Display & Layout lets user toggle External Confirmation ON and configure Undo Send Delay
      settingsBtn.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-ext-confirm-on"]')!.click();
      expect(host.querySelector('[data-testid="inbox-external-guardrail"]')).not.toBeNull();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-undo-delay-15"]')!.click();
      await flushMicrotasks();
      expect(saveGovSpy).toHaveBeenCalledWith({ UndoWindowSeconds: 15 });
      expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.textContent).toBe(
        'Send (15s Undo)',
      );

      // 5. Quiet batched Sync All invokes OnSyncAllAccounts once with zero sync success toasts
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-utility-close"]')!.click();
      const toastsBefore = host.querySelector('[data-testid="inbox-toast-region"]')?.textContent ?? '';
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-sync-all-btn"]')!.click();
      await flushMicrotasks();
      expect(syncAllSpy).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-testid="inbox-toast-region"]')?.textContent ?? '').toBe(toastsBefore);
    } finally {
      ctrl.Destroy();
    }
  });

  it('renders source tag & correlation sync toggles in Settings -> AI & Categories and thread tag pills with add/remove', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    data.ChannelTypes[0]!.Capabilities = {
      ...data.ChannelTypes[0]!.Capabilities,
      SupportsSourceTags: true,
      SupportsSourceCorrelationMetadata: true,
    };
    data.Accounts[0] = {
      ...data.Accounts[0]!,
      SyncTagsToSource: true,
      WriteCorrelationIdToSource: true,
    };

    const updatePolicySpy = vi.fn().mockImplementation(async (req: { AccountID: string; SyncTagsToSource?: boolean; WriteCorrelationIdToSource?: boolean }) => ({
      Success: true,
      AccountID: req.AccountID,
      SyncTagsToSource: req.SyncTagsToSource ?? true,
      WriteCorrelationIdToSource: req.WriteCorrelationIdToSource ?? true,
    }));
    const setTagsSpy = vi.fn().mockImplementation(async (req: { ThreadID: string; Tags: string[]; Mode: 'add' | 'remove' | 'replace' }) => ({
      Success: true,
      ThreadID: req.ThreadID,
      Tags: req.Mode === 'add' ? ['Renewals', ...req.Tags] : [],
      PropagatedToSource: true,
    }));

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnUpdateAccountSyncPolicy: updatePolicySpy,
        OnSetThreadTags: setTagsSpy,
      },
    });
    ctrl.Mount(host);
    try {
      // 1. Existing tag renders in thread detail & thread list
      expect(host.querySelectorAll('[data-testid="inbox-thread-tag-pill"]')).toHaveLength(1);
      expect(host.querySelector('[data-testid="inbox-thread-tag-pill"]')?.textContent).toContain('Renewals');
      expect(host.querySelector('[data-testid="inbox-list-tag-pill"]')?.textContent).toBe('Renewals');

      // 2. Quick + Tag adds a new tag via OnSetThreadTags
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-add-tag-btn"]')!.click();
      const input = host.querySelector<HTMLInputElement>('[data-testid="inbox-thread-add-tag-input"]')!;
      input.value = 'Funny Message';
      input.dispatchEvent(new Event('input'));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-add-tag-submit"]')!.click();
      await flushMicrotasks();
      expect(setTagsSpy).toHaveBeenCalledWith({
        ThreadID: 'thread-1',
        Tags: ['Funny Message'],
        Mode: 'add',
      });
      expect(host.querySelectorAll('[data-testid="inbox-thread-tag-pill"]')).toHaveLength(2);

      // 3. Clicking × on a tag removes it via OnSetThreadTags
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-tag-remove-Renewals"]')!.click();
      await flushMicrotasks();
      expect(setTagsSpy).toHaveBeenLastCalledWith({
        ThreadID: 'thread-1',
        Tags: ['Renewals'],
        Mode: 'remove',
      });

      // 4. Settings -> AI & Categories shows both global Source Tag & Correlation Sync toggles and calls OnUpdateAccountSyncPolicy
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-tab-ai"]')!.click();
      expect(host.querySelector('[data-testid="inbox-source-sync-section"]')).not.toBeNull();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-sync-tags-off"]')!.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith({ AccountID: 'acct-1', SyncTagsToSource: false });

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-write-corr-off"]')!.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith({ AccountID: 'acct-1', WriteCorrelationIdToSource: false });
    } finally {
      ctrl.Destroy();
    }
  });
});

describe('Extensible Triage Provenance, Dry-Run Replay & Provider Capabilities', () => {
  it('opens Triage Provenance popover with reasoning, confidence, follow-up, recommended actions (with Confirm LEFT / Cancel RIGHT), and Tune in Settings', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const explainSpy = vi.fn(async (threadID: string) => ({
      Success: true,
      Found: true,
      ThreadID: threadID,
      Provenance: {
        MatchedRuleIDs: ['rule-vip'],
        MatchedRuleNames: ['VIP Board Escalation'],
        Reasoning: 'Board member requested Q2 renewal deck by Friday.',
        Confidence: 0.94,
        Disposition: 'Keep' as const,
        FollowUp: {
          DueAtIso: '2026-03-20T17:00:00.000Z',
          Owner: 'Me' as const,
          CommitmentText: 'Send Q2 renewal deck',
        },
        DraftProposal: {
          ShouldPropose: true,
          IntentSummary: 'Confirm Friday delivery',
          Tone: 'concise',
          ReplyKind: 'Reply' as const,
        },
        RecommendedActions: [
          {
            Kind: 'ProviderAction' as const,
            Key: 'outlook.setFlag',
            Label: 'Flag for Follow-Up',
            Params: { flagStatus: 'flagged' },
            RequiresConfirmation: false,
          },
          {
            Kind: 'ProviderAction' as const,
            Key: 'outlook.moveToFolder',
            Label: 'Move to Executive',
            Params: { folderName: 'Executive' },
            RequiresConfirmation: true,
          },
        ],
        SmartOverrideApplied: true,
        PromptRunID: 'run-smart-99',
        AppliedAt: '2026-03-18T12:00:00.000Z',
        ExecutedActions: [],
      },
      LockedByTier: {},
      AvailableProviderActions: [],
    }));

    const execActionSpy = vi.fn(async (req) => ({
      Success: true,
      ThreadID: req.ThreadID,
      ActionKey: req.ActionKey ?? null,
      PropagatedToSource: true,
    }));

    const data = createFixtureData();
    data.Threads = [
      {
        ...data.Threads[0]!,
        TriagePriority: 'High',
        TriageCategoryName: 'Executive',
        TriageSummary: 'Board member requested Q2 renewal deck.',
        TriagePromptRunID: 'run-smart-99',
        TriageProvenance: {
          MatchedRuleIDs: ['rule-vip'],
          MatchedRuleNames: ['VIP Board Escalation'],
          Reasoning: 'Board member requested Q2 renewal deck by Friday.',
          Confidence: 0.94,
          Disposition: 'Keep',
          FollowUp: { DueAtIso: '2026-03-20T17:00:00.000Z', Owner: 'Me', CommitmentText: 'Send Q2 renewal deck' },
          DraftProposal: null,
          RecommendedActions: [
            {
              Kind: 'ProviderAction',
              Key: 'outlook.setFlag',
              Label: 'Flag for Follow-Up',
              Params: { flagStatus: 'flagged' },
              RequiresConfirmation: false,
            },
            {
              Kind: 'ProviderAction',
              Key: 'outlook.moveToFolder',
              Label: 'Move to Executive',
              Params: { folderName: 'Executive' },
              RequiresConfirmation: true,
            },
          ],
          SmartOverrideApplied: true,
          PromptRunID: 'run-smart-99',
          AppliedAt: '2026-03-18T12:00:00.000Z',
          ExecutedActions: [],
        },
      },
    ];

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnExplainThreadTriage: explainSpy,
        OnExecuteProviderAction: execActionSpy,
      },
    });
    ctrl.Mount(host);

    try {
      // Inline Follow-Up pill and Smart Override chip render in triage strip immediately
      expect(host.querySelector('[data-testid="inbox-triage-smart-override-chip"]')?.textContent).toBe('Smart Override');
      expect(host.querySelector('[data-testid="inbox-triage-followup-pill"]')?.textContent).toContain('Follow-up (Me)');

      // Clicking AI Triage chip opens Provenance popover & invokes OnExplainThreadTriage
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-triage-source-chip"]')!.click();
      await flushMicrotasks();

      expect(explainSpy).toHaveBeenCalledWith(data.Threads[0]!.ID);
      const popover = host.querySelector('[data-testid="inbox-triage-provenance-popover"]')!;
      expect(popover).not.toBeNull();
      expect(popover.querySelector('[data-testid="inbox-provenance-reasoning"]')?.textContent).toContain(
        'Board member requested Q2 renewal deck',
      );
      expect(popover.querySelector('[data-testid="inbox-provenance-confidence"]')?.textContent).toBe('94% confidence');
      expect(popover.querySelector('[data-testid="inbox-provenance-rules"]')?.textContent).toContain(
        'VIP Board Escalation',
      );

      // Clicking non-confirm provider action executes immediately
      popover.querySelector<HTMLButtonElement>('[data-testid="inbox-recommended-action-outlook.setFlag"]')!.click();
      await flushMicrotasks();
      expect(execActionSpy).toHaveBeenCalledWith({
        ThreadID: data.Threads[0]!.ID,
        ActionKey: 'outlook.setFlag',
        Params: { flagStatus: 'flagged' },
        ConfirmedByHuman: false,
      });

      // Clicking confirmation-required action renders 2-step confirmation (Confirm LEFT, Cancel RIGHT)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-recommended-action-outlook.moveToFolder"]')!.click();
      const confirmBox = host.querySelector('[data-testid="inbox-recommended-confirm-outlook.moveToFolder"]')!;
      expect(confirmBox).not.toBeNull();
      const btns = [...confirmBox.querySelectorAll('button')];
      expect(btns[0]?.textContent).toBe('Confirm');
      expect(btns[1]?.textContent).toBe('Cancel');

      // Cancel dismisses without calling executor
      btns[1]!.click();
      expect(execActionSpy).toHaveBeenCalledTimes(1);

      // Confirm executes with ConfirmedByHuman: true
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-recommended-action-outlook.moveToFolder"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-recommended-confirm-yes-outlook.moveToFolder"]')!.click();
      await flushMicrotasks();
      expect(execActionSpy).toHaveBeenLastCalledWith({
        ThreadID: data.Threads[0]!.ID,
        ActionKey: 'outlook.moveToFolder',
        Params: { folderName: 'Executive' },
        ConfirmedByHuman: true,
      });

      // Clicking "Tune in Settings" opens Settings Drawer directly on AI & Categories tab
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-provenance-tune-btn"]')!.click();
      expect(host.querySelector('[data-testid="inbox-utility-modal-ai"]')?.getAttribute('data-open')).toBe('true');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('renders Dry-Run Replay preview, Rollback button, 2 global source sync toggles, and active-only Provider — address capabilities', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const simulateSpy = vi.fn(async () => ({
      Success: true,
      EvaluatedThreadCount: 2,
      ChangedThreadCount: 1,
      Threads: [
        {
          ThreadID: 'thr-1',
          Subject: 'Weekly Newsletter Digest',
          Sender: 'news@vendor.io',
          Changed: true,
          Before: { CategoryName: null, Priority: 'Normal' as const, Tags: [], Status: 'Open' as const, NeedsReply: false, Collapsed: false },
          After: { CategoryName: 'Newsletters', Priority: 'Low' as const, Tags: ['Digest'], Status: 'Archived' as const, NeedsReply: false, Collapsed: false },
          MatchedRuleNames: ['Auto-Archive Vendor Digests'],
          ProposedActions: ['Archive', 'AddTags(Digest)'],
          WouldSkipAI: true,
        },
        {
          ThreadID: 'thr-2',
          Subject: 'Board Update',
          Sender: 'chair@example.org',
          Changed: false,
          Before: { CategoryName: 'Executive', Priority: 'High' as const, Tags: [], Status: 'Open' as const, NeedsReply: true, Collapsed: false },
          After: { CategoryName: 'Executive', Priority: 'High' as const, Tags: [], Status: 'Open' as const, NeedsReply: true, Collapsed: false },
          MatchedRuleNames: [],
          ProposedActions: [],
          WouldSkipAI: false,
        },
      ],
      Warnings: [],
    }));
    const rollbackSpy = vi.fn(async (revId?: string | null) => ({
      Success: true,
      RestoredRevisionID: revId ?? 'rev-42',
      RestoredRuleCount: 2,
      DeactivatedRuleCount: 1,
      RestoredSteering: true,
    }));
    const updatePolicySpy = vi.fn(async (req) => ({
      Success: true,
      AccountID: req.AccountID,
      SyncTagsToSource: req.SyncTagsToSource,
      WriteCorrelationIdToSource: req.WriteCorrelationIdToSource,
    }));
    const layoutChangeSpy = vi.fn();

    const data = createFixtureData();
    data.ChannelTypes = [
      {
        ...data.ChannelTypes[0]!,
        ID: 'ch-outlook',
        Name: 'OutlookGraph',
        DisplayName: 'Microsoft Outlook',
        DriverClass: 'OutlookGraph',
        Capabilities: { ...data.ChannelTypes[0]!.Capabilities, SupportsSourceTags: true, SupportsSourceCorrelationMetadata: true },
      },
      {
        ...data.ChannelTypes[0]!,
        ID: 'ch-teams',
        Name: 'TeamsDelegatedChat',
        DisplayName: 'Microsoft Teams Chat',
        DriverClass: 'TeamsDelegatedChat',
        Capabilities: { ...data.ChannelTypes[0]!.Capabilities, SupportsReactions: true, SupportsSourceTags: false, SupportsSourceCorrelationMetadata: false },
      },
    ];
    data.Accounts = [
      {
        ...data.Accounts[0]!,
        ID: 'acct-outlook-active',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Microsoft Outlook',
        DriverClass: 'OutlookGraph',
        DisplayLabel: 'Claire Dubois',
        AddressOrHandle: 'claire@cheese-federation.org',
        IsActive: true,
        SyncTagsToSource: true,
        WriteCorrelationIdToSource: true,
      },
      {
        ...data.Accounts[0]!,
        ID: 'acct-teams-active',
        ChannelTypeID: 'ch-teams',
        ChannelTypeName: 'Microsoft Teams Chat',
        DriverClass: 'TeamsDelegatedChat',
        DisplayLabel: 'Claire Dubois',
        AddressOrHandle: 'claire@cheese-federation.org',
        IsActive: true,
      },
      {
        ...data.Accounts[0]!,
        ID: 'acct-demo-inactive',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Microsoft Outlook',
        DriverClass: 'OutlookGraph',
        DisplayLabel: 'ICF Demo',
        AddressOrHandle: 'demo@icf.example',
        IsActive: false,
        SyncTagsToSource: true,
        WriteCorrelationIdToSource: true,
      },
    ];
    data.LastPlanRevisionID = 'rev-42';

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnSimulateTriagePlan: simulateSpy,
        OnRollbackTriagePlan: rollbackSpy,
        OnUpdateAccountSyncPolicy: updatePolicySpy,
        OnLayoutChange: layoutChangeSpy,
      },
    });
    ctrl.Mount(host);

    try {
      ctrl.OpenSettings('ai');

      // 1. Source Tag & Correlation Sync has 3 global toggle rows (Sync Tags, Correlation ID, opt-in Mirror Snooze — never repeated per account, never shows inactive ICF Demo)
      const syncSection = host.querySelector('[data-testid="inbox-source-sync-section"]')!;
      expect(syncSection.querySelectorAll('.mj-inbox-pref-row')).toHaveLength(3);
      expect(syncSection.textContent).not.toContain('ICF Demo');
      expect(host.querySelector('[data-testid="inbox-pref-mirror-snooze-off"]')?.getAttribute('aria-pressed')).toBe('true');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-mirror-snooze-on"]')!.click();
      await flushMicrotasks();
      expect(layoutChangeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ MirrorSnoozeToFolder: true }),
      );

      // Clicking Off updates active capable account(s) ONLY and persists default preference in LayoutPrefs
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-pref-sync-tags-off"]')!.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledTimes(1);
      expect(updatePolicySpy).toHaveBeenCalledWith({
        AccountID: 'acct-outlook-active',
        SyncTagsToSource: false,
      });
      expect(layoutChangeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ SyncTagsToSourceDefault: false }),
      );

      // 2. Connected Provider Capabilities shows active accounts ONLY formatted as "Provider — address"
      const capsSection = host.querySelector('[data-testid="inbox-provider-capabilities-section"]')!;
      expect(capsSection).not.toBeNull();
      expect(capsSection.textContent).toContain('Outlook — claire@cheese-federation.org');
      expect(capsSection.textContent).toContain('Move to Folder');
      expect(capsSection.textContent).toContain('Flag for Follow-Up');
      expect(capsSection.textContent).toContain('Sync Categories');
      expect(capsSection.textContent).toContain('Teams — claire@cheese-federation.org');
      expect(capsSection.textContent).toContain('Emoji Reactions');
      expect(capsSection.textContent).not.toContain('ICF Demo');
      expect(capsSection.textContent).not.toContain('Claire Dubois');

      // 3. Dry-Run Preview calls OnSimulateTriagePlan and renders Before -> After diff table
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-dry-run-preview-btn"]')!.click();
      await flushMicrotasks();
      expect(simulateSpy).toHaveBeenCalledWith({
        ProposedSteeringText: null,
        SampleSize: 20,
        IncludeAITriage: false,
      });
      const resultsEl = host.querySelector('[data-testid="inbox-dry-run-results"]')!;
      expect(resultsEl).not.toBeNull();
      expect(resultsEl.querySelector('[data-testid="inbox-dry-run-summary"]')?.textContent).toContain(
        'Evaluated 2 threads · 1 would change',
      );
      expect(resultsEl.querySelector('[data-testid="inbox-dry-run-row-thr-1"]')?.textContent).toContain(
        'Skips AI ($0)',
      );
      expect(resultsEl.querySelector('[data-testid="inbox-dry-run-row-thr-2"]')).toBeNull();

      // 4. Undo Last Plan Change invokes OnRollbackTriagePlan with LastPlanRevisionID
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rollback-plan-btn"]')!.click();
      await flushMicrotasks();
      expect(rollbackSpy).toHaveBeenCalledWith('rev-42');
      expect(host.querySelector('[data-testid="inbox-rollback-status"]')?.textContent).toContain(
        'Restored prior plan (2 rules restored, 1 deactivated)',
      );
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});

function buildStoredZipBase64(fileName: string, contentUtf8: string): string {
  const enc = new TextEncoder();
  const nameBytes = enc.encode(fileName);
  const dataBytes = enc.encode(contentUtf8);
  const localHeaderSize = 30 + nameBytes.byteLength;
  const centralHeaderSize = 46 + nameBytes.byteLength;
  const out = new Uint8Array(localHeaderSize + dataBytes.byteLength + centralHeaderSize + 22);
  const view = new DataView(out.buffer);

  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint32(18, dataBytes.byteLength, true);
  view.setUint32(22, dataBytes.byteLength, true);
  view.setUint16(26, nameBytes.byteLength, true);
  out.set(nameBytes, 30);
  out.set(dataBytes, localHeaderSize);

  const cdOffset = localHeaderSize + dataBytes.byteLength;
  view.setUint32(cdOffset, 0x02014b50, true);
  view.setUint16(cdOffset + 4, 20, true);
  view.setUint16(cdOffset + 6, 20, true);
  view.setUint32(cdOffset + 20, dataBytes.byteLength, true);
  view.setUint32(cdOffset + 24, dataBytes.byteLength, true);
  view.setUint16(cdOffset + 28, nameBytes.byteLength, true);
  out.set(nameBytes, cdOffset + 46);

  const eocdOffset = cdOffset + centralHeaderSize;
  view.setUint32(eocdOffset, 0x06054b50, true);
  view.setUint16(eocdOffset + 8, 1, true);
  view.setUint16(eocdOffset + 10, 1, true);
  view.setUint32(eocdOffset + 12, centralHeaderSize, true);
  view.setUint32(eocdOffset + 16, cdOffset, true);

  let binary = '';
  for (let i = 0; i < out.byteLength; i++) {
    binary += String.fromCharCode(out[i]!);
  }
  return btoa(binary);
}

describe('Overnight Track A1 — L1 Inline Attachment Preview Modal & Fix 4 Auto-Clear Hidden Channel Filter', () => {
  it('renders Images (including XSS-safe SVG via <img>), PDF sandboxed iframe + Blob cleanup, Text/JSON/HTML-XSS via <pre>, DOCX extraction/fallback, Unsupported card, Download, Print, and Escape close', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    const downloadSpy = vi.fn();
    const modal = new MJInboxAttachmentPreviewModal({
      IsOpen: false,
      OnDownload: downloadSpy,
    });
    modal.Mount(host);

    try {
      // 1. PNG Image preview + zoom fit toggle
      modal.OpenPreview({
        FileName: 'chart.png',
        ContentType: 'image/png',
        SizeBytes: 2048,
        ContentBase64: 'iVBORw0KGgo=',
      });
      await flushMicrotasks();
      expect(modal.GetIsOpen()).toBe(true);
      const img = host.querySelector<HTMLImageElement>('[data-testid="inbox-att-preview-image"]')!;
      expect(img).not.toBeNull();
      expect(img.src).toBe('data:image/png;base64,iVBORw0KGgo=');
      expect(img.dataset['zoom']).toBe('fit');
      expect(host.querySelector('[data-testid="inbox-att-preview-size"]')?.textContent).toBe('2 KB');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-zoom"]')!.click();
      expect(host.querySelector<HTMLImageElement>('[data-testid="inbox-att-preview-image"]')?.dataset['zoom']).toBe(
        'actual',
      );

      // 2. SVG XSS safety: MUST render via <img src="data:image/svg+xml;base64,...">, NEVER inline <svg> or <script>!
      const maliciousSvg = '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss=1</script></svg>';
      modal.OpenPreview({
        FileName: 'logo.svg',
        ContentType: 'image/svg+xml',
        SizeBytes: maliciousSvg.length,
        ContentBase64: btoa(maliciousSvg),
      });
      await flushMicrotasks();
      const svgImg = host.querySelector<HTMLImageElement>('[data-testid="inbox-att-preview-image"]')!;
      expect(svgImg.src).toContain('data:image/svg+xml;base64,');
      expect(host.querySelector('svg')).toBeNull();
      expect(host.querySelector('script')).toBeNull();

      // 3. PDF preview via verified %PDF- Blob URL inside UNSANDBOXED iframe (no Chromium sad-face) + Download CTA + Blob cleanup on Close
      modal.OpenPreview({
        FileName: 'contract.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 128000,
        ContentBase64: btoa('%PDF-1.7 sample'),
      });
      await flushMicrotasks();
      const pdfFrame = host.querySelector<HTMLIFrameElement>('[data-testid="inbox-att-preview-pdf"]')!;
      expect(pdfFrame).not.toBeNull();
      expect(pdfFrame.hasAttribute('sandbox')).toBe(false);
      expect(pdfFrame.src).toBe('blob:mock-1');
      expect(host.querySelector('[data-testid="inbox-att-preview-pdf-fallback-download"]')).not.toBeNull();

      // Escape key closes modal AND revokes the PDF Blob URL
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(modal.GetIsOpen()).toBe(false);
      expect(revokedUrls).toContain('blob:mock-1');

      // 4. JSON & HTML-XSS payload decoded safely via TextDecoder into <pre><code>.textContent (zero XSS)
      const jsonPayload = '{"title":"<script>alert(1)</script>","total":42}';
      modal.OpenPreview({
        FileName: 'summary.json',
        ContentType: 'application/json',
        SizeBytes: jsonPayload.length,
        ContentBase64: btoa(jsonPayload),
      });
      await flushMicrotasks();
      const pre = host.querySelector<HTMLPreElement>('[data-testid="inbox-att-preview-text"]')!;
      expect(pre).not.toBeNull();
      expect(pre.textContent).toContain('"title": "<script>alert(1)</script>"');
      expect(pre.textContent).toContain('"total": 42');
      expect(host.querySelector('script')).toBeNull();

      // Header Download button invokes OnDownload with exact decoded bytes
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-download"]')!.click();
      expect(downloadSpy).toHaveBeenCalledWith('summary.json', 'application/json', expect.any(Uint8Array));

      // Header Print button creates hidden print iframe strictly using DOM textContent (zero <script> execution!)
      const printSpy = vi.fn();
      const origCreateElement = document.createElement.bind(document);
      const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
        const el = origCreateElement(tagName);
        if (tagName.toLowerCase() === 'iframe') {
          Object.defineProperty(el, 'contentWindow', {
            value: {
              focus: vi.fn(),
              print: printSpy,
              addEventListener: vi.fn(),
            },
            configurable: true,
          });
        }
        return el;
      }) as typeof document.createElement);
      try {
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-print"]')!.click();
        expect(printSpy).toHaveBeenCalledTimes(1);
        const printFrame = document.body.querySelector<HTMLIFrameElement>('[data-testid="inbox-att-preview-print-frame"]');
        expect(printFrame).not.toBeNull();
        expect(printFrame?.contentDocument?.querySelector('script')).toBeNull();
        expect(printFrame?.contentDocument?.querySelector('pre')?.textContent).toContain(
          '"title": "<script>alert(1)</script>"',
        );
      } finally {
        createSpy.mockRestore();
      }

      // 5. DOCX preview: extracts paragraphs safely when valid ZIP, falls back to Word card when binary unreadable
      const docxXml =
        '<w:document><w:body><w:p><w:r><w:t>Board Charter &lt;img onerror=alert(1)&gt;</w:t></w:r></w:p></w:body></w:document>';
      modal.OpenPreview({
        FileName: 'charter.docx',
        ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        SizeBytes: 4096,
        ContentBase64: buildStoredZipBase64('word/document.xml', docxXml),
      });
      await flushMicrotasks();
      const docxEl = host.querySelector('[data-testid="inbox-att-preview-docx"]')!;
      expect(docxEl).not.toBeNull();
      expect(docxEl.textContent).toContain('Board Charter <img onerror=alert(1)>');
      expect(docxEl.querySelector('img')).toBeNull();

      modal.OpenPreview({
        FileName: 'encrypted.docx',
        ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        SizeBytes: 8192,
        ContentBase64: btoa('NOT-A-ZIP'),
      });
      await flushMicrotasks();
      expect(host.querySelector('[data-testid="inbox-att-preview-docx-card"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-att-preview-print"]')).toBeNull();

      // 6. Unsupported binary renders clean metadata card + Download button (no Print button)
      modal.OpenPreview({
        FileName: 'backup.zip',
        ContentType: 'application/zip',
        SizeBytes: 512000,
        ContentBase64: btoa('PK'),
      });
      await flushMicrotasks();
      const unsupported = host.querySelector('[data-testid="inbox-att-preview-unsupported"]')!;
      expect(unsupported).not.toBeNull();
      expect(unsupported.textContent).toContain('backup.zip');
      expect(host.querySelector('[data-testid="inbox-att-preview-print"]')).toBeNull();

      // 7. Async loading & error/retry via Inbox.GetAttachmentContent fetcher
      let shouldFail = true;
      const fetcher = vi.fn(async () => {
        if (shouldFail) {
          shouldFail = false;
          return { Success: false, ErrorMessage: 'Provider timeout' };
        }
        return {
          Success: true,
          Name: 'readme.txt',
          ContentType: 'text/plain',
          Base64Content: btoa('Loaded after retry!'),
          SizeBytes: 19,
        };
      });
      modal.OpenPreview(
        {
          MessageID: 'm-1',
          AttachmentID: 'a-1',
          FileName: 'readme.txt',
          ContentType: 'text/plain',
          SizeBytes: 19,
        },
        fetcher,
      );
      await flushMicrotasks();
      expect(host.querySelector('[data-testid="inbox-att-preview-error"]')?.textContent).toContain('Provider timeout');
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-retry"]')!.click();
      await flushMicrotasks();
      expect(host.querySelector('[data-testid="inbox-att-preview-text"]')?.textContent).toBe('Loaded after retry!');
    } finally {
      modal.Destroy();
      host.remove();
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('Fix 4: auto-clears active channel filter back to All (Unified Inbox) when hiding the channel account via toggle OR UpdateData', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const data = createFixtureData();
    data.ChannelTypes.push({
      ...data.ChannelTypes[0]!,
      ID: 'ch-icf',
      Name: 'LocalJsonMultiSource',
      DisplayName: 'ICF Demo',
      DriverClass: 'LocalJsonMultiSource',
      IsActive: true,
    });
    data.Accounts.push({
      ...data.Accounts[0]!,
      ID: 'acct-icf',
      ChannelTypeID: 'ch-icf',
      ChannelTypeName: 'LocalJsonMultiSource',
      DriverClass: 'LocalJsonMultiSource',
      DisplayLabel: 'ICF Demo Mailbox',
      AddressOrHandle: 'demo@icf.org',
      GroupLabel: 'ICF Demo',
      IsActive: true,
    });
    data.Threads.push({
      ...data.Threads[0]!,
      ID: 'thr-icf-1',
      AccountID: 'acct-icf',
      ChannelTypeID: 'ch-icf',
      ChannelDisplayName: 'ICF Demo',
      Subject: 'ICF Demo Thread',
    });

    const viewChanges: Array<{ ChannelID: string | null }> = [];
    const updatePolicySpy = vi.fn(async (req: { AccountID: string; IsActive?: boolean }) => ({
      Success: true,
      AccountID: req.AccountID,
      IsActive: req.IsActive,
    }));

    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnUpdateAccountSyncPolicy: updatePolicySpy,
        OnViewStateChanged: (args) => viewChanges.push({ ChannelID: args.ChannelID }),
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Filter to ICF Demo channel
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-ch-icf"]')!.click();
      expect(ctrl.GetStreamState().ChannelTypeID).toBe('ch-icf');
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-icf-1"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBeNull();

      // 2. Hide ICF Demo account via left-rail eye toggle -> MUST auto-clear ChannelTypeID to null!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-icf"]')!.click();
      await flushMicrotasks();
      expect(ctrl.GetStreamState().ChannelTypeID).toBeNull();
      expect(viewChanges[viewChanges.length - 1]?.ChannelID).toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-icf-1"]')).toBeNull();

      // 3. Re-enable ICF Demo, select it again, then deactivate via host UpdateData() -> MUST also auto-clear!
      const reenabled: InboxWorkspaceData = {
        ...data,
        Accounts: data.Accounts.map((a) => (a.ID === 'acct-icf' ? { ...a, IsActive: true } : a)),
      };
      ctrl.UpdateData(reenabled);
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-ch-icf"]')!.click();
      expect(ctrl.GetStreamState().ChannelTypeID).toBe('ch-icf');

      const hiddenViaUpdateData: InboxWorkspaceData = {
        ...reenabled,
        Accounts: reenabled.Accounts.map((a) => (a.ID === 'acct-icf' ? { ...a, IsActive: false } : a)),
      };
      ctrl.UpdateData(hiddenViaUpdateData);
      expect(ctrl.GetStreamState().ChannelTypeID).toBeNull();
      expect(viewChanges[viewChanges.length - 1]?.ChannelID).toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).not.toBeNull();

      // 4. Multi-account channel preserves filter when 1 account remains active, clears when last is hidden
      const multiAcctData: InboxWorkspaceData = {
        ...data,
        Accounts: [
          ...data.Accounts.map((a) => (a.ID === 'acct-icf' ? { ...a, IsActive: true } : a)),
          {
            ...data.Accounts[0]!,
            ID: 'acct-icf-2',
            ChannelTypeID: 'ch-icf',
            DisplayLabel: 'ICF Secondary',
            AddressOrHandle: 'second@icf.org',
            IsActive: true,
          },
        ],
      };
      ctrl.UpdateData(multiAcctData);
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-ch-icf"]')!.click();
      expect(ctrl.GetStreamState().ChannelTypeID).toBe('ch-icf');

      // Hide only 1 of 2 -> filter stays on ch-icf
      ctrl.UpdateData({
        ...multiAcctData,
        Accounts: multiAcctData.Accounts.map((a) => (a.ID === 'acct-icf-2' ? { ...a, IsActive: false } : a)),
      });
      expect(ctrl.GetStreamState().ChannelTypeID).toBe('ch-icf');

      // Hide remaining active account -> filter auto-clears to null!
      ctrl.UpdateData({
        ...multiAcctData,
        Accounts: multiAcctData.Accounts.map((a) =>
          a.ChannelTypeID === 'ch-icf' ? { ...a, IsActive: false } : a,
        ),
      });
      expect(ctrl.GetStreamState().ChannelTypeID).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('IsExternalSendConfirmationError and composers NEVER append external-confirmation suffix on ChatMessage.Send or other permission errors', async () => {
    const teamsPermError =
      'Microsoft Teams reply requires the ChatMessage.Send permission — enable it on your Microsoft 365 app registration and reconnect in My Connected Accounts.';

    // 1. Pure L0 predicate checks
    expect(
      IsExternalSendConfirmationError({
        Success: false,
        OutboxState: 'Failed',
        AudienceHash: 'hmac-server-hash',
        ErrorMessage: teamsPermError,
      }),
    ).toBe(false);
    expect(
      IsExternalSendConfirmationError({
        Success: false,
        OutboxState: 'None',
        AudienceHash: 'hmac-server-hash',
        ErrorMessage: teamsPermError,
      }),
    ).toBe(false);
    expect(
      IsExternalSendConfirmationError({
        Success: false,
        OutboxState: 'None',
        AudienceHash: 'hmac-server-hash',
        ErrorMessage: 'Channel type is not permitted by active governance policy.',
      }),
    ).toBe(false);
    expect(
      IsExternalSendConfirmationError({
        Success: false,
        OutboxState: 'None',
        AudienceHash: 'hmac-server-hash',
        ErrorMessage: 'External recipients detected. Explicit ExternalAcknowledged confirmation is required.',
      }),
    ).toBe(true);
    expect(
      IsExternalSendConfirmationError({
        Success: false,
        OutboxState: 'None',
        AudienceHash: 'hmac-server-hash',
        ErrorMessage: 'Audience changed since preview (AudienceHash TOCTOU check failed). Please re-review recipients.',
      }),
    ).toBe(true);

    // 2. MJInboxComposerController surfaces permission error cleanly without stray external-send suffix
    const data = createFixtureData();
    const host = document.createElement('div');
    const sendSpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'Failed' as const,
        AudienceHash: 'hmac-teams-hash',
        ErrorMessage: teamsPermError,
      })
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-external-hash',
        ErrorMessage: 'External recipients detected. Explicit ExternalAcknowledged confirmation is required.',
      });

    const composer = new MJInboxComposerController({
      Thread: data.Threads[0]!,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AlwaysShowEmailComposer: true,
      OnSendReply: sendSpy,
    });
    composer.Mount(host);

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    textarea.value = 'Testing Teams reply';
    textarea.dispatchEvent(new Event('input'));

    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));

    // First send: Teams ChatMessage.Send failure with AudienceHash -> NO stray "Confirm external send" suffix!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    const noticeAfterPermErr = host.querySelector('[data-testid="inbox-composer-status"]')?.textContent ?? '';
    expect(noticeAfterPermErr).toContain('ChatMessage.Send');
    expect(noticeAfterPermErr).not.toContain('Confirm external send');

    // Second send: Genuine external-recipient confirmation error -> DOES include "Confirm external send" suffix!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    const noticeAfterExtErr = host.querySelector('[data-testid="inbox-composer-status"]')?.textContent ?? '';
    expect(noticeAfterExtErr).toContain('Confirm external send');
    composer.Destroy();

    // 3. MJInboxComposeModalController also omits stray external-audience suffix on permission errors
    const modalHost = document.createElement('div');
    const modalSendSpy = vi.fn().mockResolvedValueOnce({
      Success: false,
      OutboxState: 'Failed' as const,
      AudienceHash: 'hmac-teams-modal-hash',
      ErrorMessage: teamsPermError,
    });
    const modal = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: data.Accounts,
      RecipientCandidates: data.RecipientCandidates,
      Governance: data.Governance,
      OnSendMessage: modalSendSpy,
    });
    modal.Mount(modalHost);
    const toInput = modalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toInput.value = 'colleague@acme.internal';
    toInput.dispatchEvent(new Event('input'));
    const subj = modalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
    subj.value = 'Teams Check';
    subj.dispatchEvent(new Event('input'));
    const body = modalHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
    body.value = 'Hello Teams';
    body.dispatchEvent(new Event('input'));
    modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    const modalErrText = modalHost.querySelector('[data-testid="inbox-compose-error"]')?.textContent ?? '';
    expect(modalErrText).toContain('ChatMessage.Send');
    expect(modalErrText).not.toContain('Acknowledge external audience');
    modal.Destroy();
  });

  it('Teams/Slack chat reply pre-fetches AudienceHash when unhydrated, renders Confirm external send on external guests, and recovers cleanly from TOCTOU participant changes', async () => {
    const data = createFixtureData();
    const teamsThread: InboxThreadModel = {
      ...data.Threads[0]!,
      ID: 'thr-teams-toctou',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Teams',
      Subject: 'Product Launch Chat',
      Participants: [{ Name: 'Marco Bellini', Address: 'marco@acme.internal', IsExternal: false }],
      AudienceHash: null,
      IsExternalAudience: false,
      Messages: [
        {
          ...data.Threads[0]!.Messages[0]!,
          ID: 'msg-teams-1',
          ThreadID: 'thr-teams-toctou',
          SourceChannelKind: 'Teams',
          SenderName: 'Marco Bellini',
          SenderAddress: 'marco@acme.internal',
          Recipients: [],
        },
      ],
    };

    const host = document.createElement('div');
    const previewSpy = vi
      .fn()
      // 1st call: pre-send preview on unhydrated chat reply (empty To) -> internal colleague only
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [{ Name: 'Marco Bellini', Address: 'marco@acme.internal', Role: 'To' as const, IsExternal: false }],
        HasExternalRecipient: false,
        AudienceHash: 'hmac-teams-t0-internal',
      })
      // 2nd call: post-TOCTOU refusal preview -> new external guest joined the Teams chat!
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [
          { Name: 'Marco Bellini', Address: 'marco@acme.internal', Role: 'To' as const, IsExternal: false },
          { Name: 'Vendor Guest', Address: 'guest@partner.io', Role: 'To' as const, IsExternal: true },
        ],
        HasExternalRecipient: true,
        AudienceHash: 'hmac-teams-t1-external',
      });

    const sendSpy = vi
      .fn()
      // 1st send: true TOCTOU refusal because Vendor Guest joined between t0 and t1
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-teams-t1-external',
        ErrorMessage: 'Audience changed since preview (AudienceHash TOCTOU check failed). Please re-review recipients.',
      })
      // 2nd send: after user checks Confirm external send, succeeds with fresh hash!
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thr-teams-toctou',
        MessageID: 'msg-teams-sent-1',
        OutboxState: 'Sent' as const,
        AudienceHash: 'hmac-teams-t1-external',
      });

    const composer = new MJInboxComposerController({
      Thread: teamsThread,
      Governance: data.Governance,
      CurrentUserAddress: 'alex@acme.internal',
      AccountAddress: 'alex@acme.internal',
      OnPreviewAudience: previewSpy,
      OnSendReply: sendSpy,
    });
    composer.Mount(host);

    // Compact chat reply omits redundant header banner and To: editor
    expect(host.querySelector('[data-testid="inbox-chat-composer-header"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-composer-to-input"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-external-ack-checkbox"]')).toBeNull();

    composer.SetDraftBody('Sharing the latest roadmap deck.');
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();

    // Pre-send preview ran with Recipients: [] for unhydrated chat thread, then send used t0 hash
    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(previewSpy.mock.calls[0]![0]).toMatchObject({
      ThreadID: 'thr-teams-toctou',
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]![0]).toMatchObject({
      ThreadID: 'thr-teams-toctou',
      Recipients: [],
      ExpectedAudienceHash: 'hmac-teams-t0-internal',
    });

    // After TOCTOU refusal + automatic audience refresh, the Confirm external send checkbox MUST appear!
    const ackCheckbox = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]');
    expect(ackCheckbox).not.toBeNull();
    expect(ackCheckbox!.checked).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.disabled).toBe(true);
    expect(host.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toContain('Confirm external send');

    // Checking Confirm external send enables Send and submits the fresh t1 hash + ExternalAcknowledged: true
    ackCheckbox!.checked = true;
    ackCheckbox!.dispatchEvent(new Event('change'));
    const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
    expect(sendBtn.disabled).toBe(false);
    sendBtn.click();
    await flushMicrotasks();

    expect(sendSpy).toHaveBeenCalledTimes(2);
    expect(sendSpy.mock.calls[1]![0]).toMatchObject({
      ThreadID: 'thr-teams-toctou',
      Recipients: [],
      ExpectedAudienceHash: 'hmac-teams-t1-external',
      ExternalAcknowledged: true,
    });
    expect(host.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toContain('Reply sent.');
    composer.Destroy();

    // Subcase: Internal-only TOCTOU change (no external recipients) refreshes hash cleanly without demanding a nonexistent checkbox
    const internalHost = document.createElement('div');
    const slackThread: InboxThreadModel = {
      ...teamsThread,
      ID: 'thr-slack-toctou-internal',
      ChannelDisplayName: 'Slack',
      ChannelDriverClass: 'LocalJsonMultiSource',
      SourceChannelKind: 'Slack',
      Subject: '#eng-launch',
      AudienceHash: 'hmac-slack-t0',
    };
    const slackPreviewSpy = vi.fn().mockResolvedValueOnce({
      Success: true,
      Recipients: [
        { Name: 'Marco Bellini', Address: 'marco@acme.internal', Role: 'To' as const, IsExternal: false },
        { Name: 'Nora Lin', Address: 'nora@acme.internal', Role: 'To' as const, IsExternal: false },
      ],
      HasExternalRecipient: false,
      AudienceHash: 'hmac-slack-t1',
    });
    const slackSendSpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-slack-t1',
        ErrorMessage: 'Audience changed since preview (AudienceHash TOCTOU check failed). Please re-review recipients.',
      })
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thr-slack-toctou-internal',
        MessageID: 'msg-slack-sent-1',
        OutboxState: 'Sent' as const,
        AudienceHash: 'hmac-slack-t1',
      });

    const slackComposer = new MJInboxComposerController({
      Thread: slackThread,
      Governance: data.Governance,
      CurrentUserAddress: 'alex@acme.internal',
      AccountAddress: 'alex@acme.internal',
      OnPreviewAudience: slackPreviewSpy,
      OnSendReply: slackSendSpy,
    });
    slackComposer.Mount(internalHost);
    slackComposer.SetDraftBody('Deploying build 42.');
    internalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();

    const slackNotice = internalHost.querySelector('[data-testid="inbox-composer-status"]')?.textContent ?? '';
    expect(slackNotice).toContain('audience refreshed');
    expect(slackNotice).not.toContain('Confirm external send');
    expect(internalHost.querySelector('[data-testid="inbox-external-ack-checkbox"]')).toBeNull();
    const slackRetryBtn = internalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
    expect(slackRetryBtn.disabled).toBe(false);
    slackRetryBtn.click();
    await flushMicrotasks();

    expect(slackSendSpy).toHaveBeenCalledTimes(2);
    expect(slackSendSpy.mock.calls[1]![0].ExpectedAudienceHash).toBe('hmac-slack-t1');
    slackComposer.Destroy();
  });

  it('Astra Round 1 regressions (H1, H2, M8-M15, L4): reopened UUID chat drafts, preview race invalidation, chat header updates, modal session isolation, and missing-hash vs ExternalAcknowledged distinction', async () => {
    const data = createFixtureData();
    const uuidId = '65000000-0000-4000-8000-000000000001';
    const uuidId2 = '65000000-0000-4000-8000-000000000002';

    // H1: Reopening a Teams draft with a UUID-only participant keeps IsChatReply=true so Send is enabled!
    const chris = { Name: 'Chris', Address: uuidId, IsExternal: false };
    const teamsThread: InboxThreadModel = {
      ...data.Threads[0]!,
      ID: 'thr-teams-h1',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Teams',
      Subject: 'Design Sync',
      IsExternalAudience: false,
      AudienceHash: 'hmac-teams-h1',
      Participants: [{ Name: 'Chris', Address: '', ExternalUserID: uuidId, IsExternal: false }],
      Messages: [
        {
          ...data.Threads[0]!.Messages[0]!,
          ID: 'msg-in-h1',
          ThreadID: 'thr-teams-h1',
          SourceChannelKind: 'Teams',
          SenderName: 'Chris',
          SenderAddress: '',
          Recipients: [],
          IsExternalAudience: false,
        },
        {
          ...data.Threads[0]!.Messages[0]!,
          ID: 'dr1',
          ThreadID: 'thr-teams-h1',
          Direction: 'Outbound',
          MessageKind: 'Reply',
          SourceChannelKind: 'Teams',
          IsDraft: true,
          OutboxState: 'None',
          Recipients: [chris],
          BodyPlainText: 'Saved Teams draft',
          IsExternalAudience: false,
        },
      ],
    };
    const ws = new MJInboxWorkspaceController({
      Data: { ...data, Threads: [teamsThread], InitialThreadID: teamsThread.ID },
    });
    const pane = document.createElement('div');
    ws.Mount(pane);
    try {
      pane.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-edit-dr1"]')!.click();
      await flushMicrotasks();
      expect(
        pane.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.disabled,
      ).toBe(false);
    } finally {
      ws.Destroy();
    }

    // H2: Removing the last email recipient invalidates an in-flight refusal refresh preview
    let resolveDelayedPreview!: () => void;
    const delayedPreviewGate = new Promise<void>((resolve) => {
      resolveDelayedPreview = resolve;
    });
    const h2Host = document.createElement('div');
    const h2PreviewSpy = vi.fn().mockImplementationOnce(async () => {
      await delayedPreviewGate;
      return {
        Success: true,
        Recipients: data.Threads[0]!.Participants,
        HasExternalRecipient: true,
        AudienceHash: 'hmac-stale-refresh',
      };
    });
    const h2SendSpy = vi.fn().mockResolvedValueOnce({
      Success: false,
      OutboxState: 'None' as const,
      AudienceHash: 'hmac-stale-refresh',
      ErrorMessage: 'Audience changed since preview',
    });
    const h2Composer = new MJInboxComposerController({
      Thread: data.Threads[0]!,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: h2PreviewSpy,
      OnSendReply: h2SendSpy,
    });
    h2Composer.Mount(h2Host);
    h2Composer.SetDraftBody('Hello');
    const h2Ack = h2Host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    h2Ack.checked = true;
    h2Ack.dispatchEvent(new Event('change'));
    h2Host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    // M9: While refresh is still pending, composer MUST NOT claim "Verified recipients" or "audience refreshed"
    expect(h2Host.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toContain('refreshing');
    expect(h2Composer.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    // Remove last recipient while preview is in flight -> invalidates pending preview
    h2Host.querySelector<HTMLButtonElement>('.mj-inbox-recipient-chip-remove')!.click();
    expect(h2Composer.GetDraftSnapshot()!.To).toHaveLength(0);
    resolveDelayedPreview();
    await flushMicrotasks();
    expect(h2Composer.GetDraftSnapshot()!.To).toHaveLength(0);
    h2Composer.Destroy();

    // M8 + M10 + M11 + R2-L5 + R2-M6: Late preview cannot overwrite successful send; chat header stays updated after successful retry; UUID-only swap detected
    let resolveLateRefresh!: () => void;
    const lateRefreshGate = new Promise<void>((resolve) => {
      resolveLateRefresh = resolve;
    });
    const chatHost = document.createElement('div');
    const chatPreviewSpy = vi
      .fn()
      .mockImplementationOnce(async () => ({
        Success: true,
        Recipients: [
          { Name: 'Sam', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Sue', Address: 'sue@cheese-federation.org', Role: 'To' as const, IsExternal: false },
        ],
        HasExternalRecipient: false,
        AudienceHash: 'hmac-sam-sue',
      }))
      .mockImplementationOnce(async () => {
        await lateRefreshGate;
        return {
          Success: true,
          Recipients: [{ Name: 'Old', Address: 'old@cheese-federation.org', Role: 'To' as const, IsExternal: false }],
          HasExternalRecipient: false,
          AudienceHash: 'hmac-late-stale',
        };
      })
      .mockImplementationOnce(async () => ({
        Success: true,
        Recipients: [
          { Name: 'Sam', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Sue', Address: 'sue@cheese-federation.org', Role: 'To' as const, IsExternal: false },
        ],
        HasExternalRecipient: false,
        AudienceHash: 'hmac-sam-sue-retry',
      }));
    const chatSendSpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-sam-sue',
        ErrorMessage: 'Audience changed since preview',
      })
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-mid',
        ErrorMessage: 'Audience changed since preview',
      })
      .mockResolvedValueOnce({
        Success: true,
        ThreadID: 'thr-teams-h1',
        MessageID: 'sent-m8',
        OutboxState: 'Sent' as const,
        AudienceHash: 'hmac-sam-sue-retry',
      });
    const chatComposer = new MJInboxComposerController({
      Thread: {
        ...teamsThread,
        Participants: [{ Name: 'Sam', Address: 'sam@cheese-federation.org', IsExternal: false }],
      },
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: chatPreviewSpy,
      OnSendReply: chatSendSpy,
    });
    chatComposer.Mount(chatHost);
    chatComposer.SetDraftBody('First attempt');
    chatHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    // M10: Audience notice roster MUST display refreshed participant Sue!
    expect(chatPreviewSpy).toHaveBeenCalledTimes(1);
    expect(chatHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain('Sue');

    // Trigger second refusal whose refresh stays pending while retry pre-fetches fresh hash and succeeds
    chatHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(chatPreviewSpy).toHaveBeenCalledTimes(2);
    chatHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(chatPreviewSpy).toHaveBeenCalledTimes(3);
    expect(chatSendSpy).toHaveBeenCalledTimes(3);
    expect(chatSendSpy.mock.calls[2]?.[0]?.ExpectedAudienceHash).toBe('hmac-sam-sue-retry');
    expect(chatHost.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toContain('Reply sent.');
    // R2-M6: Successful retry retains refreshed chat participants & hash until newer hydration supersedes!
    expect(chatComposer.GetDraftSnapshot()?.To.map((p) => p.Name)).toContain('Sue');
    expect(chatComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-sam-sue-retry');
    resolveLateRefresh();
    await flushMicrotasks();
    expect(chatHost.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toContain('Reply sent.');
    expect(chatComposer.GetDraftSnapshot()?.To.map((p) => p.Name)).toContain('Sue');
    expect(chatComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-sam-sue-retry');

    // M11: Swapping a UUID-only participant for a DIFFERENT UUID-only participant while typing triggers stale-recipients notice
    const uuidThread1: InboxThreadModel = {
      ...teamsThread,
      ID: 'thr-uuid-swap',
      Participants: [{ Name: 'Member A', Address: '', ExternalUserID: uuidId, IsExternal: false }],
      AudienceHash: 'hmac-uuid-a',
    };
    chatComposer.Update({ Thread: uuidThread1 });
    chatComposer.SetDraftBody('Drafting reply to Member A');
    chatComposer.Update({
      Thread: {
        ...uuidThread1,
        Participants: [{ Name: 'Member B', Address: '', ExternalUserID: uuidId2, IsExternal: false }],
        AudienceHash: 'hmac-uuid-b',
      },
    });
    expect(chatHost.querySelector('[data-testid="inbox-composer-recipients-changed"]')).not.toBeNull();
    expect(chatComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-uuid-a');
    chatComposer.Destroy();

    // L4: Missing-hash error with RequireExternalSendConfirm=false must NOT force external checkbox!
    const l4Host = document.createElement('div');
    const l4Composer = new MJInboxComposerController({
      Thread: {
        ...data.Threads[0]!,
        AudienceHash: null,
      },
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: false },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnSendReply: vi.fn().mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-missing-hash-only',
        ErrorMessage: 'External sends require ExpectedAudienceHash from thread/compose preview.',
      }),
    });
    l4Composer.Mount(l4Host);
    l4Composer.SetDraftBody('External note without confirm policy');
    l4Host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(l4Host.querySelector('[data-testid="inbox-external-ack-checkbox"]')).toBeNull();
    expect(l4Composer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-missing-hash-only');
    l4Composer.Destroy();

    // M12 + M15: Compose modal applies connected account domain when InternalDomains is empty AND invalidates in-flight sends on account switch!
    let finishAccountASend!: (val: {
      Success: false;
      OutboxState: 'None';
      AudienceHash: string;
      ErrorMessage: string;
    }) => void;
    const modalSendSpy = vi.fn(
      () =>
        new Promise<{
          Success: false;
          OutboxState: 'None';
          AudienceHash: string;
          ErrorMessage: string;
        }>((resolve) => {
          finishAccountASend = resolve;
        }),
    );
    const modalHost = document.createElement('div');
    const twoAccounts = [
      { ...data.Accounts[0]!, ID: 'acct-a', AddressOrHandle: 'claire@cheese-federation.org' },
      { ...data.Accounts[0]!, ID: 'acct-b', DisplayLabel: 'Second Work', AddressOrHandle: 'claire@other-corp.org' },
    ];
    const modal = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: twoAccounts,
      RecipientCandidates: [],
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, InternalDomains: [], RequireExternalSendConfirm: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      OnSendMessage: modalSendSpy,
    });
    modal.Mount(modalHost);
    // M15: Same-domain colleague under acct-a ('cheese-federation.org') is internal even when org InternalDomains=[]!
    const toEl = modalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toEl.value = 'marco@cheese-federation.org';
    toEl.dispatchEvent(new Event('input'));
    toEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(modal.GetDraftSnapshot().To[0]?.IsExternal).toBe(false);
    expect(modalHost.querySelector('[data-testid="inbox-compose-external-ack"]')).toBeNull();

    const subjEl = modalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
    subjEl.value = 'Hello';
    subjEl.dispatchEvent(new Event('input'));
    const bodyEl = modalHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
    bodyEl.value = 'Body';
    bodyEl.dispatchEvent(new Event('input'));
    modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();

    // M12: Switch from acct-a to acct-b while acct-a's send is pending -> acct-a's refusal MUST NOT contaminate acct-b!
    const acctSelect = modalHost.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
    acctSelect.value = 'acct-b';
    acctSelect.dispatchEvent(new Event('change'));
    // marco@cheese-federation.org is now external relative to acct-b ('other-corp.org')
    expect(modal.GetDraftSnapshot().To[0]?.IsExternal).toBe(true);

    finishAccountASend({
      Success: false,
      OutboxState: 'None',
      AudienceHash: 'hmac-from-acct-a',
      ErrorMessage: 'External recipients detected. Explicit ExternalAcknowledged confirmation is required.',
    });
    await flushMicrotasks();
    expect(modal.GetDraftSnapshot().ServerAudienceHash).toBeNull();
    // R2-M7 + R3-L4: Switching accounts while a send is in-flight MUST re-enable the actual rich-text editor!
    const modalEditor = modalHost.querySelector<HTMLElement>('[data-testid="inbox-compose-body"]');
    expect(modalEditor).not.toBeNull();
    expect(modalEditor!.getAttribute('contenteditable')).toBe('true');
    expect(modalEditor!.getAttribute('aria-disabled')).toBeNull();
    modal.Destroy();
  });

  it('Astra Round 2 & 3 regressions (R2-H1..R3-H5, R3-M4..R3-M7, R3-L1..R3-L5): chat Forward guard, restored legacy draft parity, cross-thread preview isolation, deferred/interrupted refusal refresh, failed/changed pre-send preview guard, background chat retry retention, modal send lock, and strict types', async () => {
    const data = createFixtureData();

    // R2-H1: Chat composer ignores SetMode('forward') and keeps reply mode cleanly
    const teamsChat: InboxThreadModel = {
      ...data.Threads[0]!,
      ID: 'thr-r2-teams-chat',
      ChannelShape: 'Conversation',
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Subject: 'Ops Chat',
      AudienceHash: 'hmac-ops-1',
      Participants: [
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsSelf: true, IsExternal: false },
        { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', IsExternal: false },
        { Name: 'Nora Lin', Address: 'nora@cheese-federation.org', IsExternal: false },
      ],
    };
    const r2ChatHost = document.createElement('div');
    const r2ChatComposer = new MJInboxComposerController({
      Thread: teamsChat,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
    });
    r2ChatComposer.Mount(r2ChatHost);
    r2ChatComposer.SetMode('forward');
    expect(r2ChatComposer.GetDraftSnapshot()?.Mode).toBe('reply');
    r2ChatComposer.Destroy();

    // R3-H4 + R3-H5: Failed pre-send preview on chat NEVER dispatches; changing pre-send preview pauses for user review;
    // client NEVER fabricates ExternalAcknowledged=true; hash-only update resets ExternalAcknowledged=false!
    for (const hash of ['server-hash', null]) {
      const h45Host = document.createElement('div');
      const h45Send = vi.fn().mockResolvedValue({ Success: true, OutboxState: 'Sent' as const });
      const h45Composer = new MJInboxComposerController({
        Thread: { ...teamsChat, AudienceHash: hash },
        Governance: data.Governance,
        AccountAddress: 'claire@cheese-federation.org',
        CurrentUserAddress: 'claire@cheese-federation.org',
        OnPreviewAudience: vi.fn().mockRejectedValue(new Error('Unavailable')),
        OnSendReply: h45Send,
      });
      h45Composer.Mount(h45Host);
      h45Composer.SetDraftBody('Review this');
      h45Host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await flushMicrotasks();
      if (hash) {
        expect(h45Send).toHaveBeenCalledTimes(1);
        expect(h45Send.mock.calls[0]?.[0]?.ExternalAcknowledged).toBe(false);
      } else {
        expect(h45Send).not.toHaveBeenCalled();
        expect(h45Host.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toMatch(/Unable to verify/i);
      }
      h45Composer.Destroy();
    }

    // R3-H5: Pre-send preview that discovers an additional participant (Nora) pauses and renders Nora before sending!
    const h5ChangeHost = document.createElement('div');
    const h5ChangeSend = vi.fn().mockResolvedValue({ Success: true, OutboxState: 'Sent' as const });
    const h5ChangeComposer = new MJInboxComposerController({
      Thread: {
        ...teamsChat,
        AudienceHash: null,
        Participants: [{ Name: 'Sam Patel', Address: 'sam@cheese-federation.org', IsExternal: false }],
      },
      Governance: data.Governance,
      AccountAddress: 'claire@cheese-federation.org',
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: vi.fn().mockResolvedValue({
        Success: true,
        Recipients: [
          { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Nora Lin', Address: 'nora@cheese-federation.org', Role: 'To' as const, IsExternal: false },
        ],
        HasExternalRecipient: false,
        AudienceHash: 'hmac-sam-nora-new',
      }),
      OnSendReply: h5ChangeSend,
    });
    h5ChangeComposer.Mount(h5ChangeHost);
    h5ChangeComposer.SetDraftBody('Adding check');
    h5ChangeHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(h5ChangeSend).not.toHaveBeenCalled();
    // R3-L2: Both refreshed peers are shown in the audience-change notice roster even when stale thread.Participants omitted self!
    expect(h5ChangeHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain('Sam Patel');
    expect(h5ChangeHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain('Nora Lin');
    h5ChangeComposer.Destroy();

    // R2-H2 + R3-L5: Restored legacy same-domain email draft normalizes IsExternal=false identically across Preview & SendDraft
    const previewPayloads: Array<Array<{ IsExternal: boolean }>> = [];
    const sendDraftPayloads: Array<Array<{ IsExternal: boolean }>> = [];
    const legacyHost = document.createElement('div');
    const legacyComposer = new MJInboxComposerController({
      Thread: {
        ...data.Threads[0]!,
        ID: 'thr-r2-legacy-email',
        AudienceHash: null,
      },
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, InternalDomains: [], RequireExternalSendConfirm: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: vi.fn(async (req: { Recipients: Array<{ IsExternal: boolean; Name: string; Address: string; Role?: 'To' | 'CC' | 'BCC' | 'From' }> }) => {
        previewPayloads.push(req.Recipients.map((r) => ({ IsExternal: r.IsExternal })));
        return {
          Success: true,
          Recipients: req.Recipients,
          HasExternalRecipient: req.Recipients.some((r) => r.IsExternal),
          AudienceHash: req.Recipients.some((r) => r.IsExternal) ? 'hmac-ext' : 'hmac-internal',
        };
      }),
      OnSendDraft: vi.fn(async (sub: { MessageID: string; ExpectedAudienceHash?: string | null; Recipients: Array<{ IsExternal: boolean }> }) => {
        sendDraftPayloads.push(sub.Recipients.map((r) => ({ IsExternal: r.IsExternal })));
        return {
          Success: true,
          ThreadID: 'thr-r2-legacy-email',
          MessageID: sub.MessageID,
          OutboxState: 'Sent' as const,
          AudienceHash: sub.ExpectedAudienceHash ?? 'hmac-internal',
        };
      }),
    });
    legacyComposer.Mount(legacyHost);
    legacyComposer.RestoreDraft(
      {
        Mode: 'reply',
        AccountID: data.Accounts[0]!.ID,
        AccountAddress: 'claire@cheese-federation.org',
        ThreadID: 'thr-r2-legacy-email',
        To: [{ Name: 'Marco', Address: 'marco@cheese-federation.org', Role: 'To', IsExternal: true }],
        CC: [],
        BCC: [],
        Subject: 'Re: Legacy',
        BodyPlainText: 'Restored body',
        Attachments: [],
        ExternalAcknowledged: false,
        IsDraftingAI: false,
        ServerAudienceHash: null,
        SourceDraftMessageID: 'draft-legacy-r2h2',
      },
      { Force: true, SourceDraftMessageID: 'draft-legacy-r2h2' },
    );
    await flushMicrotasks();
    expect(previewPayloads[0]?.[0]?.IsExternal).toBe(false);
    expect(legacyComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-internal');
    legacyHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(sendDraftPayloads).toHaveLength(1);
    expect(sendDraftPayloads[0]?.[0]?.IsExternal).toBe(false);
    legacyComposer.Destroy();

    // R2-M2 + R2-M3: Successful send on thread A does NOT cancel thread B's refusal refresh; background chat refusal refreshes on return!
    let finishThreadASend!: (val: { Success: true; ThreadID: string; MessageID: string; OutboxState: 'Sent'; AudienceHash: string }) => void;
    let finishThreadBPreview!: (val: {
      Success: true;
      Recipients: Array<{ Name: string; Address: string; Role: 'To'; IsExternal: boolean }>;
      HasExternalRecipient: boolean;
      AudienceHash: string;
    }) => void;
    let finishThreadCSend!: (val: { Success: false; OutboxState: 'None'; AudienceHash: string; ErrorMessage: string }) => void;
    const threadA = { ...teamsChat, ID: 'thr-r2-a', Subject: 'Chat A', AudienceHash: 'hmac-a' };
    const threadB = { ...teamsChat, ID: 'thr-r2-b', Subject: 'Chat B', AudienceHash: 'hmac-b-old' };
    const threadC = {
      ...teamsChat,
      ID: 'thr-r2-c',
      Subject: 'Chat C',
      AudienceHash: 'hmac-c-old',
      Participants: [
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsSelf: true, IsExternal: false },
        { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', IsExternal: false },
      ],
    };
    const crossPreviewSpy = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishThreadBPreview = resolve;
          }),
      )
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [
          { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Sue Guest', Address: 'sue@outside.io', Role: 'To' as const, IsExternal: true },
        ],
        HasExternalRecipient: true,
        AudienceHash: 'hmac-c-refreshed',
      });
    const crossSendSpy = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishThreadASend = resolve;
          }),
      )
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-b-new',
        ErrorMessage: 'Audience changed on B',
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishThreadCSend = resolve;
          }),
      );
    const crossHost = document.createElement('div');
    const crossComposer = new MJInboxComposerController({
      Thread: threadA,
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: crossPreviewSpy,
      OnSendReply: crossSendSpy,
    });
    crossComposer.Mount(crossHost);
    crossComposer.SetDraftBody('Sending on A');
    crossHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();

    // Switch to B, trigger refusal -> B starts async preview
    crossComposer.Update({ Thread: threadB });
    crossComposer.SetDraftBody('Sending on B');
    crossHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(crossPreviewSpy).toHaveBeenCalledTimes(1);

    // Thread A send completes while B's preview is in flight -> MUST NOT cancel B's preview!
    finishThreadASend({ Success: true, ThreadID: 'thr-r2-a', MessageID: 'sent-a', OutboxState: 'Sent', AudienceHash: 'hmac-a' });
    await flushMicrotasks();
    finishThreadBPreview({
      Success: true,
      Recipients: [{ Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To', IsExternal: false }],
      HasExternalRecipient: false,
      AudienceHash: 'hmac-b-new',
    });
    await flushMicrotasks();
    expect(crossComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-b-new');
    // R2-L7 + R5-M12: Group chat shrinking from 2 others to 1 other preserves exact disambiguated peer in draft & audience notice!
    expect(crossComposer.GetDraftSnapshot()?.To.map((p) => p.Name)).toEqual(['Sam Patel']);
    expect(crossHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain(
      'Sam Patel <sam@cheese-federation.org>',
    );

    // R2-M3: Send on C -> switch away -> C gets TOCTOU refusal in background -> returning to C refreshes live roster!
    crossComposer.Update({ Thread: threadC });
    crossComposer.SetDraftBody('Sending on C');
    crossHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    crossComposer.Update({ Thread: threadB });
    finishThreadCSend({
      Success: false,
      OutboxState: 'None',
      AudienceHash: 'hmac-c-refreshed',
      ErrorMessage: 'Audience changed on C',
    });
    await flushMicrotasks();
    // Return to C -> immediately calls OnPreviewAudience and updates header + guardrail + hash!
    crossComposer.Update({ Thread: threadC });
    await flushMicrotasks();
    expect(crossPreviewSpy).toHaveBeenCalledTimes(2);
    expect(crossHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain('Sue Guest');
    expect(crossComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-c-refreshed');
    expect(crossHost.querySelector('[data-testid="inbox-external-ack-checkbox"]')).not.toBeNull();
    crossComposer.Destroy();

    // R2-M4 + R2-M5 + R2-L6: Removing last recipient survives ordinary thread updates & clears refresh notice; missing server hash clears open nonblank reply; preview without hash does not claim "audience refreshed"
    const m45Host = document.createElement('div');
    const m45Thread: InboxThreadModel = {
      ...data.Threads[0]!,
      ID: 'thr-r2-m45',
      AudienceHash: 'hmac-initial-m45',
    };
    const m45Composer = new MJInboxComposerController({
      Thread: m45Thread,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: vi.fn().mockResolvedValue({
        Success: true,
        Recipients: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To' as const, IsExternal: true }],
        HasExternalRecipient: true,
        AudienceHash: undefined,
      }),
      OnSendReply: vi.fn().mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-refusal-trigger',
        ErrorMessage: 'AudienceHash missing',
      }),
    });
    m45Composer.Mount(m45Host);
    m45Composer.SetDraftBody('Open nonblank reply');
    expect(m45Composer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-initial-m45');
    // R2-M5: Thread refreshes with same participants and AudienceHash=null -> clears cached hash!
    m45Composer.Update({ Thread: { ...m45Thread, AudienceHash: null } });
    expect(m45Composer.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    expect(m45Host.querySelector('.mj-inbox-verified-hint')?.textContent).toContain('Recipients checked on send');

    // R2-L6: Refusal refresh returning Success:true WITHOUT AudienceHash must NOT claim "audience refreshed"!
    const m45Ack = m45Host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]');
    if (m45Ack) {
      m45Ack.checked = true;
      m45Ack.dispatchEvent(new Event('change'));
    }
    m45Host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(m45Host.querySelector('[data-testid="inbox-composer-status"]')?.textContent).toMatch(/unable to verify/i);

    // R2-M4 + R3-L1: Remove last recipient chip -> clears completed audience-refresh notice AND ordinary thread update MUST NOT restore removed recipient!
    m45Host.querySelector<HTMLButtonElement>('.mj-inbox-recipient-chip-remove')!.click();
    expect(m45Composer.GetDraftSnapshot()?.To).toHaveLength(0);
    expect(m45Host.querySelector('[data-testid="inbox-composer-status"]')).toBeNull();
    m45Composer.Update({ Thread: { ...m45Thread, IsStarred: true } });
    expect(m45Composer.GetDraftSnapshot()?.To).toHaveLength(0);
    expect(m45Composer.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    m45Composer.Destroy();

    // R3-M4 + R3-M5: Navigating away during refusal refresh preserves recovery on return; background retry success caches refreshed audience!
    let resolveAbortedPreview!: (val: { Success: true; Recipients: Array<{ Name: string; Address: string; Role: 'To'; IsExternal: boolean }>; HasExternalRecipient: boolean; AudienceHash: string }) => void;
    let resolveBgSuccess!: (val: { Success: true; ThreadID: string; MessageID: string; OutboxState: 'Sent'; AudienceHash: string }) => void;
    const m45ChatPreview = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAbortedPreview = resolve;
          }),
      )
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [
          { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Sue Guest', Address: 'sue@cheese-federation.org', Role: 'To' as const, IsExternal: false },
        ],
        HasExternalRecipient: false,
        AudienceHash: 'hmac-m4-recovered',
      });
    const m45ChatSend = vi
      .fn()
      .mockResolvedValueOnce({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-m4-recovered',
        ErrorMessage: 'Audience changed',
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBgSuccess = resolve;
          }),
      );
    const m45ChatHost = document.createElement('div');
    const m45ChatComposer = new MJInboxComposerController({
      Thread: threadC,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: m45ChatPreview,
      OnSendReply: m45ChatSend,
    });
    m45ChatComposer.Mount(m45ChatHost);
    m45ChatComposer.SetDraftBody('First try');
    m45ChatHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    // Navigate away while refusal refresh is in-flight!
    m45ChatComposer.Update({ Thread: threadB });
    resolveAbortedPreview({
      Success: true,
      Recipients: [{ Name: 'Stale', Address: 'stale@cheese-federation.org', Role: 'To', IsExternal: false }],
      HasExternalRecipient: false,
      AudienceHash: 'hmac-aborted',
    });
    await flushMicrotasks();
    // Returning to threadC MUST trigger a fresh recovery preview (R3-M4)!
    m45ChatComposer.Update({ Thread: threadC });
    await flushMicrotasks();
    expect(m45ChatPreview).toHaveBeenCalledTimes(2);
    expect(m45ChatComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-m4-recovered');
    expect(m45ChatHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain('Sue Guest');

    // Now retry send on threadC, switch away to threadB BEFORE send completes, then complete send (R3-M5)!
    m45ChatHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    m45ChatComposer.Update({ Thread: threadB });
    resolveBgSuccess({
      Success: true,
      ThreadID: threadC.ID,
      MessageID: 'sent-bg-m5',
      OutboxState: 'Sent',
      AudienceHash: 'hmac-m4-recovered',
    });
    await flushMicrotasks();
    // Returning to threadC before newer hydration MUST retain Sue Guest & hmac-m4-recovered!
    m45ChatComposer.Update({ Thread: threadC });
    expect(m45ChatComposer.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-m4-recovered');
    expect(m45ChatComposer.GetDraftSnapshot()?.To.map((p) => p.Name)).toContain('Sue Guest');
    m45ChatComposer.Destroy();

    // R2-M8 + R3-M7: Modal SendDraft preserves IsExternal=true on cloned recipients AND blocks duplicate concurrent sends!
    let resolveDupSend!: (val: { Success: true; MessageID: string; OutboxState: 'Sent'; AudienceHash: string }) => void;
    const dupSendSpy = vi.fn(
      () =>
        new Promise<{ Success: true; MessageID: string; OutboxState: 'Sent'; AudienceHash: string }>((resolve) => {
          resolveDupSend = resolve;
        }),
    );
    const dupModalHost = document.createElement('div');
    const dupModal = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: data.Accounts,
      RecipientCandidates: [],
      Governance: data.Governance,
      OnSendMessage: dupSendSpy,
    });
    dupModal.Mount(dupModalHost);
    const dupTo = dupModalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    dupTo.value = 'sam@cheese-federation.org';
    dupTo.dispatchEvent(new Event('input'));
    dupTo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const dupSubj = dupModalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
    dupSubj.value = 'Single send';
    dupSubj.dispatchEvent(new Event('input'));
    const dupBody = dupModalHost.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
    dupBody.value = 'Must not duplicate';
    dupBody.dispatchEvent(new Event('input'));
    dupModalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    expect(dupSendSpy).toHaveBeenCalledTimes(1);
    // Attempting to add another recipient and click Send while first send is still pending MUST be ignored (R3-M7)!
    const dupToWhileSending = dupModalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    expect(dupToWhileSending.disabled).toBe(true);
    dupToWhileSending.value = 'nora@cheese-federation.org';
    dupToWhileSending.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    dupModalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    expect(dupSendSpy).toHaveBeenCalledTimes(1);
    resolveDupSend({ Success: true, MessageID: 'sent-single', OutboxState: 'Sent', AudienceHash: 'hmac-1' });
    await flushMicrotasks();
    dupModal.Destroy();

    const modalSendDraftSpy = vi.fn().mockResolvedValue({
      Success: true,
      MessageID: 'draft-modal-m8',
      OutboxState: 'Sent' as const,
      AudienceHash: 'hmac-modal-ext',
    });
    const m8ModalHost = document.createElement('div');
    const m8Modal = new MJInboxComposeModalController({
      IsOpen: false,
      Accounts: data.Accounts,
      RecipientCandidates: [],
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      OnSendDraft: modalSendDraftSpy,
    });
    m8Modal.Mount(m8ModalHost);
    m8Modal.RestoreDraftAndOpen(
      {
        Mode: 'compose',
        AccountID: data.Accounts[0]!.ID,
        AccountAddress: data.Accounts[0]!.AddressOrHandle,
        ThreadID: null,
        To: [{ Name: 'Partner', Address: 'partner@outside.io', Role: 'To', IsExternal: true }],
        CC: [],
        BCC: [],
        Subject: 'External proposal',
        BodyPlainText: 'Please review',
        Attachments: [],
        ExternalAcknowledged: false,
        IsDraftingAI: false,
        ServerAudienceHash: 'hmac-modal-ext',
        SourceDraftMessageID: 'draft-modal-m8',
      },
      { Force: true, SourceDraftMessageID: 'draft-modal-m8' },
    );
    const extAck = m8ModalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
    extAck.checked = true;
    extAck.dispatchEvent(new Event('change'));
    m8ModalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    expect(modalSendDraftSpy).toHaveBeenCalledTimes(1);
    expect(modalSendDraftSpy.mock.calls[0]?.[0]?.Recipients?.[0]?.IsExternal).toBe(true);
    m8Modal.Destroy();
  });

  it('Astra Round 4 UI regressions (R4-H10, R4-H12, R4-H14, R4-H16, R4-M6..M9, R4-L3): background preview invalidates consent on internal expansion, empty preview fails closed, restored BCC-only replies preserve recipients on Star, pending modal file reads cannot cross-contaminate sessions, pre-send preview supersedes refusal refresh, AI draft survives preview failure, attachments/ack lock during send, and >3 chat peers expand cleanly', async () => {
    const data = createFixtureData();
    const baseThread = data.Threads[0]!;

    // R4-H10 + R4-H12: Background preview adding internal recipient B resets ExternalAcknowledged=false;
    // preview returning empty Recipients: [] MUST NOT install a new hash onto stale draft.To!
    let resolveBgPreview!: (res: {
      Success: boolean;
      Recipients: Array<{ Name: string; Address: string; Role: 'To'; IsExternal: boolean }>;
      HasExternalRecipient: boolean;
      AudienceHash: string;
    }) => void;
    const bgPreviewSpy = vi.fn().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBgPreview = resolve;
        }),
    );
    const h10Host = document.createElement('div');
    const h10Ctrl = new MJInboxComposerController({
      Thread: { ...baseThread, ID: 'thr-r4-h10', AudienceHash: null },
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: bgPreviewSpy,
    });
    h10Ctrl.Mount(h10Host);
    h10Ctrl.RestoreDraft(
      {
        Mode: 'reply',
        AccountID: data.Accounts[0]!.ID,
        AccountAddress: 'claire@cheese-federation.org',
        ThreadID: 'thr-r4-h10',
        To: [{ Name: 'Ext A', Address: 'a@outside.io', Role: 'To', IsExternal: true }],
        CC: [],
        BCC: [],
        Subject: 'Re: Ext',
        BodyPlainText: 'Draft body',
        Attachments: [],
        ExternalAcknowledged: false,
        IsDraftingAI: false,
        ServerAudienceHash: null,
        SourceDraftMessageID: 'draft-h10',
      },
      { Force: true, SourceDraftMessageID: 'draft-h10' },
    );
    // Acknowledge Ext A while preview is in flight
    const ackBox = h10Host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackBox.checked = true;
    ackBox.dispatchEvent(new Event('change'));
    expect(h10Ctrl.GetDraftSnapshot()?.ExternalAcknowledged).toBe(true);
    // Background preview resolves adding internal B -> MUST reset ExternalAcknowledged=false!
    resolveBgPreview({
      Success: true,
      Recipients: [
        { Name: 'Ext A', Address: 'a@outside.io', Role: 'To', IsExternal: true },
        { Name: 'Int B', Address: 'b@cheese-federation.org', Role: 'To', IsExternal: false },
      ],
      HasExternalRecipient: true,
      AudienceHash: 'hmac-a-plus-b',
    });
    await flushMicrotasks();
    expect(h10Ctrl.GetDraftSnapshot()?.ExternalAcknowledged).toBe(false);
    expect(h10Ctrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-a-plus-b');
    h10Ctrl.Destroy();

    // R4-H14: Restored BCC-only reply survives unrelated thread Star update without gaining visible To!
    const h14Host = document.createElement('div');
    const bccThread = { ...baseThread, ID: 'thr-r4-h14', IsStarred: false };
    const h14Ctrl = new MJInboxComposerController({
      Thread: bccThread,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
    });
    h14Ctrl.Mount(h14Host);
    h14Ctrl.RestoreDraft(
      {
        Mode: 'reply',
        AccountID: data.Accounts[0]!.ID,
        AccountAddress: 'claire@cheese-federation.org',
        ThreadID: 'thr-r4-h14',
        To: [],
        CC: [],
        BCC: [{ Name: 'Audit', Address: 'audit@cheese-federation.org', Role: 'BCC', IsExternal: false }],
        Subject: 'Re: BCC Only',
        BodyPlainText: 'Private reply',
        Attachments: [],
        ExternalAcknowledged: false,
        IsDraftingAI: false,
        ServerAudienceHash: null,
        SourceDraftMessageID: 'draft-bcc-only',
      },
      { Force: true, SourceDraftMessageID: 'draft-bcc-only', CurrentThread: bccThread },
    );
    h14Ctrl.Update({ Thread: { ...bccThread, IsStarred: true } });
    expect(h14Ctrl.GetDraftSnapshot()?.To).toHaveLength(0);
    expect(h14Ctrl.GetDraftSnapshot()?.CC).toHaveLength(0);
    expect(h14Ctrl.GetDraftSnapshot()?.BCC.map((r) => r.Address)).toEqual(['audit@cheese-federation.org']);
    h14Ctrl.Destroy();

    // R4-M6 + R4-M7 + R4-M8 + R4-M9:
    // 1) Pre-send preview supersedes an earlier in-flight refusal refresh (hash B not overwritten by hash A)
    // 2) AI drafting completing during failed pre-send preview keeps AI body & clears IsDraftingAI=false
    // 3) Attachment removal & external ack checkbox are disabled during in-flight send
    // 4) Chat header expands full verified roster when >3 peers (showing peer #4 change clearly!)
    let resolveRefusalPreview!: (res: {
      Success: boolean;
      Recipients: Array<{ Name: string; Address: string; Role: 'To'; IsExternal: boolean }>;
      HasExternalRecipient: boolean;
      AudienceHash: string;
    }) => void;
    let resolveAiDraft!: (res: { Success: boolean; BodyPlainText: string }) => void;
    const chatThreadR4 = {
      ...baseThread,
      ID: 'thr-r4-chat-4peers',
      ChannelShape: 'Conversation' as const,
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams' as const,
      Subject: 'Ops Room',
      AudienceHash: null,
      Participants: [
        { Name: 'Peer 1', Address: 'p1@co.org', Role: 'To' as const, IsExternal: false },
        { Name: 'Peer 2', Address: 'p2@co.org', Role: 'To' as const, IsExternal: false },
        { Name: 'Peer 3', Address: 'p3@co.org', Role: 'To' as const, IsExternal: false },
        { Name: 'Guest 4 Old', Address: 'g4old@outside.io', Role: 'To' as const, IsExternal: true },
      ],
    };
    const previewSpyR4 = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefusalPreview = resolve;
          }),
      )
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [
          { Name: 'Peer 1', Address: 'p1@co.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Peer 2', Address: 'p2@co.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Peer 3', Address: 'p3@co.org', Role: 'To' as const, IsExternal: false },
          { Name: 'Guest 4 New', Address: 'g4new@outside.io', Role: 'To' as const, IsExternal: true },
        ],
        HasExternalRecipient: true,
        AudienceHash: 'hmac-newer-B',
      })
      .mockResolvedValueOnce({
        Success: false,
        Recipients: [],
        HasExternalRecipient: true,
        AudienceHash: null,
        ErrorMessage: 'Graph timeout',
      });
    const sendSpyR4 = vi.fn().mockResolvedValueOnce({
      Success: false,
      OutboxState: 'Cancelled' as const,
      AudienceHash: 'hmac-stale-A',
      ErrorMessage: 'Dispatch blocked: AudienceHash missing or does not match current recipients.',
    });
    const draftAiSpy = vi.fn().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAiDraft = resolve;
        }),
    );
    const chatHostR4 = document.createElement('div');
    const chatCtrlR4 = new MJInboxComposerController({
      Thread: chatThreadR4,
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: true, AllowAgentDrafting: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      CurrentUserAddress: 'claire@co.org',
      AccountAddress: 'claire@co.org',
      OnPreviewAudience: previewSpyR4,
      OnSendReply: sendSpyR4,
      OnDraftReply: draftAiSpy,
    });
    chatCtrlR4.Mount(chatHostR4);
    // Compact chat composer omits redundant roster banner by default
    expect(chatHostR4.querySelector('[data-testid="inbox-chat-composer-header"]')).toBeNull();

    // Seed an initial hash so first Send hits server refusal and starts slow refusal refresh (preview call #1)
    chatCtrlR4.RestoreDraft(
      {
        ...chatCtrlR4.GetDraftSnapshot()!,
        BodyPlainText: 'Hello team',
        ServerAudienceHash: 'hmac-initial',
        ExternalAcknowledged: false,
      },
      { Force: true, CurrentThread: chatThreadR4 },
    );
    const ackInitial = chatHostR4.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackInitial.checked = true;
    ackInitial.dispatchEvent(new Event('change'));
    chatHostR4.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    // Refusal refresh (preview #1) is now pending! Click Send again -> triggers pre-send preview (#2) returning hash B!
    const ackAfterRefusal = chatHostR4.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackAfterRefusal.checked = true;
    ackAfterRefusal.dispatchEvent(new Event('change'));
    chatHostR4.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(chatCtrlR4.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-newer-B');
    // Expanded roster automatically surfaces Guest 4 New!
    expect(chatHostR4.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain('Guest 4 New');
    // Now resolve the earlier stale refusal refresh with hash A -> MUST be ignored (R4-M6)!
    resolveRefusalPreview({
      Success: true,
      Recipients: [
        { Name: 'Peer 1', Address: 'p1@co.org', Role: 'To', IsExternal: false },
      ],
      HasExternalRecipient: false,
      AudienceHash: 'hmac-older-A',
    });
    await flushMicrotasks();
    expect(chatCtrlR4.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-newer-B');

    // R4-M7: AI draft resolves while pre-send preview fails -> preserves AI body & IsDraftingAI=false!
    chatCtrlR4.RestoreDraft(
      {
        ...chatCtrlR4.GetDraftSnapshot()!,
        BodyPlainText: 'Old body',
        ServerAudienceHash: null,
        ExternalAcknowledged: true,
      },
      { Force: true, CurrentThread: chatThreadR4 },
    );
    // Start AI draft, then resolve it immediately before Send's preview failure settles
    chatHostR4.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!.click();
    expect(chatCtrlR4.GetDraftSnapshot()?.IsDraftingAI).toBe(true);
    const ackM7 = chatHostR4.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackM7.checked = true;
    ackM7.dispatchEvent(new Event('change'));
    const sendPromise = (async () => {
      chatHostR4.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    })();
    resolveAiDraft({ Success: true, BodyPlainText: 'Fresh AI drafted response' });
    await sendPromise;
    await flushMicrotasks();
    expect(chatCtrlR4.GetDraftSnapshot()?.IsDraftingAI).toBe(false);
    expect(chatCtrlR4.GetDraftSnapshot()?.BodyPlainText).toBe('Fresh AI drafted response');
    chatCtrlR4.Destroy();

    // R4-H16: Compose modal file read started in session 1 then modal closed & reopened in session 2
    // MUST NOT leak old.txt into session 2!
    const origFileReader = globalThis.FileReader;
    let triggerReadFinish!: () => void;
    class DeferredFileReader {
      public result: string | null = null;
      public onload: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public readAsDataURL(): void {
        triggerReadFinish = () => {
          this.result = 'data:text/plain;base64,b2xk';
          this.onload?.();
        };
      }
    }
    Object.defineProperty(globalThis, 'FileReader', { value: DeferredFileReader, configurable: true });
    try {
      const attModalHost = document.createElement('div');
      const attModal = new MJInboxComposeModalController({
        IsOpen: true,
        Accounts: data.Accounts,
        RecipientCandidates: [],
        Governance: data.Governance,
      });
      attModal.Mount(attModalHost);
      const fileInput = attModalHost.querySelector<HTMLInputElement>('[data-testid="inbox-compose-attachment-input"]')!;
      const fakeFile = new File(['old'], 'old.txt', { type: 'text/plain' });
      Object.defineProperty(fileInput, 'files', {
        value: {
          length: 1,
          item: (idx: number) => (idx === 0 ? fakeFile : null),
          0: fakeFile,
        },
        configurable: true,
      });
      fileInput.dispatchEvent(new Event('change'));
      // Close and open a fresh compose session BEFORE FileReader finishes!
      attModal.Close();
      attModal.Open();
      triggerReadFinish();
      await flushMicrotasks();
      expect(attModalHost.querySelector('[data-testid="inbox-compose-attachments"]')).toBeNull();
      attModal.Destroy();
    } finally {
      Object.defineProperty(globalThis, 'FileReader', { value: origFileReader, configurable: true });
    }
  });

  it('Astra Round 5 UI regressions (R5-H9, R5-M5..M8, R5-M10, R5-M12, R5-L1): chat refusal without preview blocks hashless retry, malformed preview roles/booleans rejected, modal applies full preview roster & locks account switch during pending file reads, superseded pre-send preview discarded, LocalJson email->Teams flips IsChatReply, Hide all collapses during audience notice, and small/colliding chat rosters stay distinct', async () => {
    const data = createFixtureData();
    const baseThread = data.Threads[0]!;

    // 1) R5-H9: Chat refusal WITHOUT OnPreviewAudience blocks hashless retry!
    const noPreviewHost = document.createElement('div');
    const noPreviewSendSpy = vi.fn(async () => ({
      Success: false,
      OutboxState: 'None' as const,
      AudienceHash: 'hmac-refused-new',
      ErrorMessage: 'Audience changed: another colleague joined this chat.',
    }));
    const teamsChatR5 = {
      ...baseThread,
      ID: 'thr-r5-nopreview',
      ChannelShape: 'Conversation' as const,
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams' as const,
      AudienceHash: 'hmac-old',
      AudienceRecipients: [
        { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
      ],
      Participants: [
        { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To' as const, IsExternal: false },
      ],
    };
    const noPreviewCtrl = new MJInboxComposerController({
      Thread: teamsChatR5,
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: true },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnSendReply: noPreviewSendSpy,
    });
    noPreviewCtrl.Mount(noPreviewHost);
    noPreviewCtrl.SetDraftBody('First send attempt');
    noPreviewHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(noPreviewSendSpy).toHaveBeenCalledTimes(1);
    expect(noPreviewCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    expect(noPreviewCtrl.GetDraftSnapshot()?.ServerRequiresAudienceVerification).toBe(true);
    const retryBtn = noPreviewHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
    expect(retryBtn.disabled).toBe(true);
    retryBtn.click();
    await flushMicrotasks();
    expect(noPreviewSendSpy).toHaveBeenCalledTimes(1); // Hashless retry blocked!

    // R5-M12: Audience notice exposes the verified roster details inline when a chat refusal occurs!
    expect(noPreviewHost.querySelector('[data-testid="inbox-chat-roster-list"]')?.textContent).toContain(
      'Sam Patel <sam@cheese-federation.org>',
    );
    noPreviewCtrl.Destroy();

    // 2) R5-M5: Preview returning Role: 'From' or string IsExternal: "false" MUST fail closed!
    const badPreviewHost = document.createElement('div');
    const badPreviewSpy = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [{ Name: 'Sender Only', Address: 'from@outside.io', Role: 'From', IsExternal: true }],
        HasExternalRecipient: true,
        AudienceHash: 'hmac-from-role-bad',
      })
      .mockResolvedValueOnce({
        Success: true,
        Recipients: [{ Name: 'Bad Bool', Address: 'bad@outside.io', Role: 'To', IsExternal: 'false' }],
        HasExternalRecipient: false,
        AudienceHash: 'hmac-str-bool-bad',
      });
    const badPreviewCtrl = new MJInboxComposerController({
      Thread: { ...teamsChatR5, ID: 'thr-r5-badpreview', AudienceHash: null },
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: badPreviewSpy as never,
      OnSendReply: vi.fn(async () => ({ Success: true, OutboxState: 'Sent' as const })),
    });
    badPreviewCtrl.Mount(badPreviewHost);
    badPreviewCtrl.SetDraftBody('Check From role');
    badPreviewHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(badPreviewCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    badPreviewHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(badPreviewCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    badPreviewCtrl.Destroy();

    // 3) R5-M7: Pre-send preview superseded when switching away & back starts a newer refusal refresh!
    let resolveSlowPreSend!: (v: unknown) => void;
    let resolveNewerRefresh!: (v: unknown) => void;
    let previewCallIdx = 0;
    const racePreviewSpy = vi.fn(() => {
      previewCallIdx++;
      return new Promise((resolve) => {
        if (previewCallIdx === 1) resolveSlowPreSend = resolve;
        else resolveNewerRefresh = resolve;
      });
    });
    const raceThreadA = { ...teamsChatR5, ID: 'thr-r5-m7-a', AudienceHash: null };
    const raceThreadB = { ...teamsChatR5, ID: 'thr-r5-m7-b', AudienceHash: 'hmac-b' };
    const raceHost = document.createElement('div');
    const raceCtrl = new MJInboxComposerController({
      Thread: raceThreadA,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnPreviewAudience: racePreviewSpy as never,
      OnSendReply: vi.fn(async () => ({
        Success: false,
        OutboxState: 'None' as const,
        AudienceHash: 'hmac-refusal',
        ErrorMessage: 'Audience changed',
      })),
    });
    raceCtrl.Mount(raceHost);
    raceCtrl.SetDraftBody('Sending A');
    // Start slow pre-send preview (#1) on A
    raceHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(previewCallIdx).toBe(1);
    // Simulate a pending refusal refresh queued on A when switching away & back (launches preview #2!)
    (raceCtrl as unknown as { pendingRefusalRefreshByThread: Map<string, { ErrorMessage: string; ServerDemandsExternalAck: boolean }> }).pendingRefusalRefreshByThread.set(
      'thr-r5-m7-a',
      { ErrorMessage: 'Audience changed', ServerDemandsExternalAck: false },
    );
    raceCtrl.Update({ Thread: raceThreadB });
    raceCtrl.Update({ Thread: raceThreadA });
    await flushMicrotasks();
    expect(previewCallIdx).toBe(2);
    // Resolve newer refresh (#2) FIRST with hmac-newer
    resolveNewerRefresh({
      Success: true,
      Recipients: [{ Name: 'Newer Peer', Address: 'newer@cheese-federation.org', Role: 'To', IsExternal: false }],
      HasExternalRecipient: false,
      AudienceHash: 'hmac-newer-r5m7',
    });
    await flushMicrotasks();
    expect(raceCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-newer-r5m7');
    // Now resolve older pre-send preview (#1) with hmac-stale -> MUST BE DISCARDED!
    resolveSlowPreSend({
      Success: true,
      Recipients: [{ Name: 'Stale Peer', Address: 'stale@cheese-federation.org', Role: 'To', IsExternal: false }],
      HasExternalRecipient: false,
      AudienceHash: 'hmac-stale-r5m7',
    });
    await flushMicrotasks();
    expect(raceCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-newer-r5m7');
    raceCtrl.Destroy();

    // 4) R5-M8: LocalJson email-shaped thread hydrating into Teams flips draft.IsChatReply = true!
    const flipHost = document.createElement('div');
    const localPreHydrate = {
      ...baseThread,
      ID: 'thr-r5-m8-local',
      ChannelShape: 'Mail' as const,
      ChannelDriverClass: 'LocalJsonMultiSource',
      SourceChannelKind: 'Email' as const,
      AudienceHash: 'hmac-email-pre',
    };
    const flipCtrl = new MJInboxComposerController({
      Thread: localPreHydrate,
      Governance: data.Governance,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
    });
    flipCtrl.Mount(flipHost);
    expect(flipCtrl.GetDraftSnapshot()?.IsChatReply).toBeFalsy();
    flipCtrl.SetDraftBody('Typed before hydration finished');
    flipCtrl.Update({
      Thread: {
        ...localPreHydrate,
        SourceChannelKind: 'Teams',
        AudienceHash: 'hmac-teams-post',
        AudienceRecipients: [
          { Name: 'Sam Patel', Address: 'sam@cheese-federation.org', Role: 'To', IsExternal: false },
        ],
      },
    });
    expect(flipCtrl.GetDraftSnapshot()?.IsChatReply).toBe(true);
    expect(flipCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBe('hmac-teams-post');
    flipCtrl.Destroy();

    // 5) R5-M6 + R5-M10: Compose modal compares full returned response roster (applying added
    // recipient & clearing ExternalAcknowledged) AND locks account select during pending file read!
    const modalHostR5 = document.createElement('div');
    const modalR5 = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: [
        ...data.Accounts,
        {
          ...data.Accounts[0]!,
          ID: 'acct-r5-second',
          DisplayLabel: 'Second Account',
          AddressOrHandle: 'claire@other-corp.org',
        },
      ],
      RecipientCandidates: [],
      Governance: {
        EffectivePolicy: { ...data.Governance.EffectivePolicy, RequireExternalSendConfirm: true, InternalDomains: ['cheese-federation.org'] },
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      OnPreviewAudience: vi.fn(async () => ({
        Success: true,
        Recipients: [
          { Name: 'Alice', Address: 'alice@outside.io', Role: 'To' as const, IsExternal: true },
          { Name: 'Expanded Bob', Address: 'bob@outside.io', Role: 'CC' as const, IsExternal: true },
        ],
        HasExternalRecipient: true,
        AudienceHash: 'hmac-modal-expanded-2',
      })),
    });
    modalR5.Mount(modalHostR5);
    const toInputR5 = modalHostR5.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toInputR5.value = 'alice@outside.io';
    toInputR5.dispatchEvent(new Event('input'));
    toInputR5.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();
    // Modal MUST apply the server's expanded CC recipient AND keep ExternalAcknowledged=false!
    expect(modalR5.GetDraftSnapshot().To.map((r) => r.Address)).toEqual(['alice@outside.io']);
    expect(modalR5.GetDraftSnapshot().CC.map((r) => r.Address)).toEqual(['bob@outside.io']);
    expect(modalR5.GetDraftSnapshot().ServerAudienceHash).toBe('hmac-modal-expanded-2');
    expect(modalR5.GetDraftSnapshot().ExternalAcknowledged).toBe(false);

    // R5-M10: While FileReader is pending, account selector MUST be disabled and ignore change!
    const origFR = globalThis.FileReader;
    let finishR5Read!: () => void;
    class PendingFR {
      public result: string | null = null;
      public onload: (() => void) | null = null;
      public onerror: (() => void) | null = null;
      public readAsDataURL(): void {
        finishR5Read = () => {
          this.result = 'data:text/plain;base64,aGk=';
          this.onload?.();
        };
      }
    }
    Object.defineProperty(globalThis, 'FileReader', { value: PendingFR, configurable: true });
    try {
      const fileInputR5 = modalHostR5.querySelector<HTMLInputElement>('[data-testid="inbox-compose-attachment-input"]')!;
      const fileR5 = new File(['hi'], 'pending.txt', { type: 'text/plain' });
      Object.defineProperty(fileInputR5, 'files', {
        value: { length: 1, item: (i: number) => (i === 0 ? fileR5 : null), 0: fileR5 },
        configurable: true,
      });
      const initialAcct = modalR5.GetDraftSnapshot().AccountID;
      fileInputR5.dispatchEvent(new Event('change'));
      const acctSelectR5 = modalHostR5.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      expect(acctSelectR5.disabled).toBe(true);
      acctSelectR5.value = 'acct-r5-second';
      acctSelectR5.dispatchEvent(new Event('change'));
      // Account switch rejected while file read pending!
      expect(modalR5.GetDraftSnapshot().AccountID).toBe(initialAcct);
      finishR5Read();
      await flushMicrotasks();
      expect(modalR5.GetDraftSnapshot().Attachments.map((a) => a.FileName)).toEqual(['pending.txt']);
      expect(modalHostR5.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!.disabled).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'FileReader', { value: origFR, configurable: true });
    }
    modalR5.Destroy();

    // 6) R5-M12: ThreadDetailController MUST NOT merge an email-only and a UID-only participant
    // from AudienceRecipients merely because they share a display name!
    const detailHostR5 = document.createElement('div');
    const collidingThread = {
      ...teamsChatR5,
      ID: 'thr-r5-m12-detail',
      AudienceRecipients: [
        { Name: 'Alex Smith', Address: 'alex@cheese-federation.org', Role: 'To' as const, IsExternal: false },
        { Name: 'Alex Smith', Address: '', ExternalUserID: '11111111-1111-4111-8111-111111111111', Role: 'To' as const, IsExternal: false },
      ],
      Participants: [],
      Messages: [],
    };
    const detailCtrlR5 = new MJInboxThreadDetailController({
      Thread: collidingThread,
      AccountAddress: 'claire@cheese-federation.org',
    });
    detailCtrlR5.Mount(detailHostR5);
    detailHostR5.querySelector<HTMLButtonElement>('[data-testid="inbox-participants-trigger"]')!.click();
    const popoverR5 = detailHostR5.querySelector('[data-testid="inbox-participants-popover"]');
    expect(popoverR5?.textContent).toContain('Participants (2)');
    detailCtrlR5.Destroy();

    // 7) R6-10..R6-13: Modal pre-send expansion pauses instead of sending on same click; revoked
    // thread scrubs cached hash/recipients even with unsent body; LocalJson Forward->Teams flips
    // cleanly to Reply chat mode; post-send differing result hash does NOT pair with old roster!
    const govNoConfirm = {
      ...data.Governance,
      EffectivePolicy: {
        ...data.Governance.EffectivePolicy,
        RequireExternalSendConfirm: false,
        InternalDomains: ['cheese-federation.org'],
      },
    };
    const partnerR6 = { Name: 'Partner', Address: 'partner@outside.io', Role: 'To' as const, IsExternal: true };
    const extraR6 = { Name: 'Extra', Address: 'extra@outside.io', Role: 'CC' as const, IsExternal: true };
    const r6ModalHost = document.createElement('div');
    const r6ModalSend = vi.fn(async () => ({ Success: true, OutboxState: 'Sent' as const }));
    let r6PrevCount = 0;
    const r6Modal = new MJInboxComposeModalController({
      IsOpen: false,
      Accounts: data.Accounts,
      RecipientCandidates: [],
      Governance: govNoConfirm,
      OnPreviewAudience: async () =>
        ++r6PrevCount === 1
          ? { Success: false, Recipients: [], HasExternalRecipient: true, AudienceHash: null }
          : { Success: true, Recipients: [partnerR6, extraR6], HasExternalRecipient: true, AudienceHash: 'hmac-expanded-r6' },
      OnSendMessage: r6ModalSend,
    });
    r6Modal.Mount(r6ModalHost);
    r6Modal.RestoreDraftAndOpen({
      Mode: 'compose',
      AccountID: data.Accounts[0]!.ID,
      ThreadID: null,
      To: [partnerR6],
      CC: [],
      BCC: [],
      Subject: 'R6-10',
      BodyPlainText: 'Pause on expansion',
      Attachments: [],
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: null,
    });
    await flushMicrotasks();
    r6ModalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await flushMicrotasks();
    expect(r6ModalSend).not.toHaveBeenCalled(); // Paused for review instead of sending on same click!
    expect(r6Modal.GetDraftSnapshot().CC.map((r) => r.Address)).toEqual(['extra@outside.io']);
    r6Modal.Destroy();

    // R6-11: Revoked/errored hydration scrubs cached hash and recipients even with unsent body!
    const r6RevokeHost = document.createElement('div');
    const r6Initial = {
      ...teamsChatR5,
      ID: 'thr-r6-revoke',
      Participants: [],
      AudienceRecipients: [partnerR6],
      AudienceHash: 'hmac-r6-initial',
    };
    const r6RevokeCtrl = new MJInboxComposerController({ Thread: r6Initial, Governance: govNoConfirm });
    r6RevokeCtrl.Mount(r6RevokeHost);
    r6RevokeCtrl.SetDraftBody('Unsent work');
    r6RevokeCtrl.Update({
      Thread: {
        ...r6Initial,
        Messages: [],
        AudienceHash: null,
        AudienceRecipients: null,
        IsHydrated: false,
        HydrationError: 'Access revoked',
      },
    });
    expect(r6RevokeCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    expect(r6RevokeCtrl.GetDraftSnapshot()?.To).toEqual([]);
    expect(r6RevokeHost.textContent).not.toContain('Verified recipients');
    r6RevokeCtrl.Destroy();

    // R6-12: LocalJson thread in Forward mode hydrating into Teams flips cleanly to Reply chat mode!
    const r6FwdHost = document.createElement('div');
    const r6Mail = {
      ...baseThread,
      ID: 'thr-r6-fwd-flip',
      ChannelShape: 'Mail' as const,
      ChannelDriverClass: 'LocalJsonMultiSource',
      SourceChannelKind: 'Email' as const,
      AudienceHash: null,
    };
    const r6FwdCtrl = new MJInboxComposerController({ Thread: r6Mail, Governance: govNoConfirm });
    r6FwdCtrl.Mount(r6FwdHost);
    r6FwdCtrl.SetMode('forward');
    r6FwdCtrl.Update({
      Thread: { ...r6Mail, SourceChannelKind: 'Teams', AudienceRecipients: [partnerR6], AudienceHash: 'hmac-r6-teams' },
    });
    expect(r6FwdCtrl.GetDraftSnapshot()?.Mode).toBe('reply');
    expect(r6FwdCtrl.GetDraftSnapshot()?.IsChatReply).toBe(true);
    r6FwdCtrl.Destroy();

    // R6-13: Post-send response returning a DIFFERENT AudienceHash MUST NOT pair it with old roster!
    const r6PostHost = document.createElement('div');
    const r6PostCtrl = new MJInboxComposerController({
      Thread: r6Initial,
      Governance: govNoConfirm,
      OnSendReply: async () => ({ Success: true, OutboxState: 'Sent' as const, AudienceHash: 'hmac-different-r6' }),
    });
    r6PostCtrl.Mount(r6PostHost);
    r6PostCtrl.SetDraftBody('Hi');
    r6PostHost.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(r6PostCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    r6PostCtrl.Destroy();

    // Opus M1: Transient HydrationError clears hash & ack while preserving user-typed Forward
    // recipients and user-edited Reply BCC recipients!
    const m1FwdHost = document.createElement('div');
    const m1Mail = {
      ...baseThread,
      ID: 'thr-m1-transient-fwd',
      ChannelShape: 'Mail' as const,
      ChannelDriverClass: 'OutlookGraph',
      SourceChannelKind: 'Email' as const,
      AudienceHash: 'hmac-m1-orig',
    };
    const m1FwdCtrl = new MJInboxComposerController({ Thread: m1Mail, Governance: govNoConfirm });
    m1FwdCtrl.Mount(m1FwdHost);
    m1FwdCtrl.SetMode('forward');
    const fwdInput = m1FwdHost.querySelector<HTMLInputElement>('[data-testid="inbox-forward-to-input"]')!;
    fwdInput.value = 'carol@partner.io';
    fwdInput.dispatchEvent(new Event('change'));
    expect(m1FwdCtrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['carol@partner.io']);
    m1FwdCtrl.Update({
      Thread: {
        ...m1Mail,
        Messages: [],
        AudienceHash: null,
        AudienceRecipients: null,
        IsHydrated: false,
        HydrationError: 'Connection reset by server',
      },
    });
    expect(m1FwdCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    expect(m1FwdCtrl.GetDraftSnapshot()?.ExternalAcknowledged).toBe(false);
    expect(m1FwdCtrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['carol@partner.io']);
    m1FwdCtrl.Destroy();

    const m1BccHost = document.createElement('div');
    const m1BccCtrl = new MJInboxComposerController({ Thread: m1Mail, Governance: govNoConfirm });
    m1BccCtrl.Mount(m1BccHost);
    m1BccCtrl.RestoreDraft(
      {
        ...m1BccCtrl.GetDraftSnapshot()!,
        To: [{ Name: 'Carol', Address: 'carol@partner.io', Role: 'To', IsExternal: true }],
        BCC: [{ Name: 'Boss', Address: 'boss@cheese-federation.org', Role: 'BCC', IsExternal: false }],
        ServerAudienceHash: 'hmac-m1-bcc',
        ExternalAcknowledged: true,
      },
      { Force: true, CurrentThread: m1Mail },
    );
    m1BccCtrl.Update({
      Thread: {
        ...m1Mail,
        Messages: [],
        AudienceHash: null,
        AudienceRecipients: null,
        IsHydrated: false,
        HydrationError: 'Connection reset by server',
      },
    });
    expect(m1BccCtrl.GetDraftSnapshot()?.ServerAudienceHash).toBeNull();
    expect(m1BccCtrl.GetDraftSnapshot()?.ExternalAcknowledged).toBe(false);
    expect(m1BccCtrl.GetDraftSnapshot()?.To.map((r) => r.Address)).toEqual(['carol@partner.io']);
    expect(m1BccCtrl.GetDraftSnapshot()?.BCC.map((r) => r.Address)).toEqual(['boss@cheese-federation.org']);
    m1BccCtrl.Destroy();
  });
});
