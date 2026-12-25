import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxWorkspaceData,
} from '../../index.js';
import {
  MJInboxAttachModalController,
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
        AddressOrHandle: 'amith@acme.internal',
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
            Recipients: [{ Name: 'Amith', Address: 'amith@acme.internal', Role: 'To', IsExternal: false }],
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
            Recipients: [{ Name: 'Amith', Address: 'amith@acme.internal', Role: 'To', IsExternal: false }],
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

    const iframe = host.querySelector('iframe');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');

    // Retracted link MUST NOT appear in strip or body
    expect(host.querySelector('[data-testid="inbox-entity-pill-link-retracted"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-inline-link-link-retracted"]')).toBeNull();
    // Empty MatchedText link MUST NOT render an empty inline button in body (F-8)
    expect(host.querySelector('[data-testid="inbox-inline-link-link-empty-match"]')).toBeNull();
    // Valid anchored link renders inline button with real text
    const inlineLink = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
    expect(inlineLink.textContent).toBe('Elena Vance');
    inlineLink.click();
    await flushMicrotasks();

    const hc = host.querySelector<HTMLElement>('[data-testid="inbox-entity-hovercard"]')!;
    expect(hc.dataset['open']).toBe('true');
    expect(hc.textContent).toContain('RLS Verified');
    hc.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-open"]')!.click();
    expect(openRecordSpy).toHaveBeenCalledTimes(1);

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
      CurrentUserAddress: 'amith@acme.internal',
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
    await flushMicrotasks();
    expect(host.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent).toContain('brief.txt');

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
    const openConnectedSpy = vi.fn();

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

    // Queued send -> Undo failure shows explicit error toast! (F-4)
    const area2 = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    area2.value = 'Second reply for undo failure test';
    area2.dispatchEvent(new Event('input'));
    const ackBox2 = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackBox2.checked = true;
    ackBox2.dispatchEvent(new Event('change'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    const undoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-outbox-undo-btn"]')!;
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
  });
});
