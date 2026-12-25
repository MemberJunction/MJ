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
            State: 'Confirmed',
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
    ],
    Rules: [
      {
        ID: 'rule-1',
        Name: 'Tag Renewals',
        Scope: 'Org Lock',
        Priority: 10,
        ConditionField: 'SubjectContains',
        ConditionValue: 'renewal',
        ActionType: 'ApplyTag',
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
        IsExternal: true,
      },
    ],
    TriagePromptOptions: [{ ID: 'p-triage', Name: 'Inbox: Fast Triage' }],
    DraftPromptOptions: [{ ID: 'p-draft', Name: 'Inbox: Draft Reply' }],
    SlotContributions: [],
    ...overrides,
  };
}

describe('L1 Vanilla DOM Inbox Controllers (All 8)', () => {
  it('1. MJInboxThreadListController renders rows and honors cancelable BeforeThreadSelect', () => {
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
    row.click();
    expect(afterSpy).not.toHaveBeenCalled();

    ctrl.Update({ OnBeforeThreadSelect: undefined });
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]')!.click();
    expect(afterSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('2. MJInboxThreadDetailController renders sandboxed iframe HTML and RLS-verified Hovercard', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const openRecordSpy = vi.fn();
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
    });
    ctrl.Mount(host);

    const iframe = host.querySelector('iframe');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');

    const inlineLink = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-1"]')!;
    inlineLink.click();
    await Promise.resolve();
    await Promise.resolve();

    const hc = host.querySelector<HTMLElement>('[data-testid="inbox-entity-hovercard"]')!;
    expect(hc.dataset['open']).toBe('true');
    expect(hc.textContent).toContain('RLS Verified');

    hc.querySelector<HTMLButtonElement>('[data-testid="inbox-hc-open"]')!.click();
    expect(openRecordSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('3. MJInboxComposerController enforces External Guardrail and executes user-requested Draft Reply', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const sendSpy = vi.fn().mockResolvedValue({
      Success: true,
      MessageID: 'out-1',
      OutboxState: 'Queued' as const,
    });
    const ctrl = new MJInboxComposerController({
      Thread: data.Threads[0]!,
      Governance: data.Governance,
      OnSendReply: sendSpy,
      OnDraftReply: async () => ({ Success: true, BodyPlainText: 'Drafted by AI for human review.' }),
    });
    ctrl.Mount(host);

    // Trigger Draft Reply
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-draft-btn"]')!.click();
    await Promise.resolve();
    await Promise.resolve();

    const textarea = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(textarea.value).toContain('Drafted by AI');

    // External guardrail keeps Send disabled until acknowledged
    const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
    expect(sendBtn.disabled).toBe(true);

    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    expect(sendBtn.disabled).toBe(false);

    sendBtn.click();
    await Promise.resolve();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('4. MJInboxComposeModalController supports Account picker, autocomplete, and External Guardrail', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const sendSpy = vi.fn().mockResolvedValue({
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

    const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toInput.value = 'Elena';
    toInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-suggest-cand-1"]')!.click();

    const subj = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
    subj.value = 'Welcome aboard';
    subj.dispatchEvent(new Event('input'));

    const body = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-compose-body"]')!;
    body.value = 'Hello Elena!';
    body.dispatchEvent(new Event('input'));

    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-external-ack"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!.click();
    await Promise.resolve();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('5. MJInboxChannelRegistryController emits OpenConnectedAccounts and registers live downstream plugins', () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const openAcctSpy = vi.fn();
    const registerSpy = vi.fn();
    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: data.ChannelTypes,
      Accounts: data.Accounts,
      OnOpenConnectedAccounts: openAcctSpy,
      OnRegisterDownstreamPlugin: registerSpy,
    });
    ctrl.Mount(host);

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
    ctrl.Destroy();
  });

  it('6. MJInboxAttachModalController gates Shared Snapshot on blocking SSN until clicked to redact', async () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const attachSpy = vi.fn().mockResolvedValue({ Success: true });
    const ctrl = new MJInboxAttachModalController({
      IsOpen: false,
      Thread: null,
      Sinks: data.PromotionSinks,
      Targets: data.PromotionTargets,
      OnAttachToRecord: attachSpy,
    });
    ctrl.Mount(host);
    ctrl.Open(data.Threads[0]!);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.disabled).toBe(true);

    // Click to redact SSN span
    const ssnBtn = host.querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-SSN_PATTERN"]')!;
    ssnBtn.click();

    // Acknowledge non-blocking external audience warning
    const ack = host.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));

    const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!;
    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await Promise.resolve();
    expect(attachSpy).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });

  it('7. MJInboxRulesController renders lock badges in Governance Settings, rules, search, and shortcuts', () => {
    const host = document.createElement('div');
    const data = createFixtureData();
    const ctrl = new MJInboxRulesController({
      IsOpen: true,
      Mode: 'governance',
      Rules: data.Rules,
      Governance: data.Governance,
      TriagePromptOptions: data.TriagePromptOptions,
      DraftPromptOptions: data.DraftPromptOptions,
      Threads: data.Threads,
      ChannelTypes: data.ChannelTypes,
    });
    ctrl.Mount(host);

    const lockBadge = host.querySelector('[data-testid="inbox-gov-lock-AllowExternalAutoSend"]');
    expect(lockBadge?.textContent).toContain('Locked by Organization');
    expect(
      host.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-AllowExternalAutoSend"]')!.disabled,
    ).toBe(true);

    ctrl.Open('search');
    expect(host.querySelector('[data-testid="inbox-search-results"]')?.textContent).toContain('Renewal Contract Q1');

    ctrl.Open('shortcuts');
    expect(host.querySelector('[data-testid="inbox-shortcuts-grid"]')?.textContent).toContain('Compose new message');
    ctrl.Destroy();
  });

  it('8. MJInboxWorkspaceController guarantees 0px empty agent slots at rest and 0-account onboarding CTA', () => {
    const host = document.createElement('div');
    const openConnectedSpy = vi.fn();

    // Case A: 0 connected accounts -> onboarding CTA navigates to My Connected Accounts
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

    // Case B: Pure Primitive default with accounts -> all 3 agent slots strictly empty (0 children)
    const activeCtrl = new MJInboxWorkspaceController({
      Data: createFixtureData(),
    });
    activeCtrl.Mount(host);
    expect(host.querySelector('[data-testid="inbox-slot-top-banner"]')?.childElementCount).toBe(0);
    expect(host.querySelector('[data-testid="inbox-slot-inline-thread"]')?.childElementCount).toBe(0);
    expect(host.querySelector('[data-testid="inbox-slot-right-rail"]')?.childElementCount).toBe(0);
    expect(host.textContent).not.toContain('Unified Inbox');
    activeCtrl.Destroy();
  });
});
