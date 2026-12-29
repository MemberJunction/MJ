import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxExecuteMessageActionRequest,
  type InboxMessageActionOfferModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { MJInboxWorkspaceController } from '../index.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createICFFixtureData(): InboxWorkspaceData {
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
        ID: 'acct-claire',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Claire Dubois (ICF)',
        AddressOrHandle: 'claire.dubois@icf-cheese.example',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: [
      {
        ID: 'thr-henri-1',
        AccountID: 'acct-claire',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'Artisan Creamery 2027 ICF Renewal',
        Snippet: 'Bonjour Claire, ready to review our 2027 renewal.',
        SenderName: 'Henri Dubois',
        SenderAddress: 'henri@artisan-creamery.example',
        Participants: [
          { Name: 'Henri Dubois', Address: 'henri@artisan-creamery.example', Role: 'From', IsExternal: true },
          { Name: 'Claire Dubois', Address: 'claire.dubois@icf-cheese.example', Role: 'To', IsExternal: false },
        ],
        LastActivityAt: '2026-12-27T14:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        IsExternalAudience: true,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        Tags: ['ICF'],
        PromotionState: 'None',
        EntityLinks: [
          {
            ID: 'lnk-henri',
            ThreadID: 'thr-henri-1',
            MessageID: 'msg-henri-1',
            EntityID: 'ent-people',
            EntityName: 'MJ_BizApps_Common: People',
            RecordID: 'person-henri',
            DisplayName: 'Henri Dubois',
            MatchedText: 'Henri Dubois',
            State: 'Confirmed',
          },
        ],
        Messages: [
          {
            ID: 'msg-henri-1',
            ThreadID: 'thr-henri-1',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Henri Dubois',
            SenderAddress: 'henri@artisan-creamery.example',
            Recipients: [
              { Name: 'Claire Dubois', Address: 'claire.dubois@icf-cheese.example', Role: 'To', IsExternal: false },
            ],
            Subject: 'Artisan Creamery 2027 ICF Renewal',
            BodyPlainText: 'Bonjour Claire, Artisan Creamery is ready to review the 2027 ICF sponsorship renewal.',
            SentOrReceivedAt: '2026-12-27T14:00:00.000Z',
            IsExternalAudience: true,
          },
        ],
        IsHydrated: true,
      },
      {
        ID: 'thr-second-2',
        AccountID: 'acct-claire',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'World Cheese Cup Judging Schedule',
        Snippet: 'Draft judging schedule attached.',
        SenderName: 'Marie Laurent',
        SenderAddress: 'marie@icf-cheese.example',
        Participants: [
          { Name: 'Marie Laurent', Address: 'marie@icf-cheese.example', Role: 'From', IsExternal: false },
        ],
        LastActivityAt: '2026-12-26T10:00:00.000Z',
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
            ID: 'msg-marie-1',
            ThreadID: 'thr-second-2',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Marie Laurent',
            SenderAddress: 'marie@icf-cheese.example',
            Recipients: [],
            Subject: 'World Cheese Cup Judging Schedule',
            BodyPlainText: 'Here is the updated judging schedule.',
            SentOrReceivedAt: '2026-12-26T10:00:00.000Z',
            IsExternalAudience: false,
          },
        ],
        IsHydrated: true,
      },
    ],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    InitialThreadID: 'thr-henri-1',
  };
}

describe('Axis 5 Inbox UI: Suggested Actions Rail, Message Dropdown & Generic Input Popover', () => {
  let host: HTMLElement | null = null;
  let ctrl: MJInboxWorkspaceController | null = null;

  afterEach(() => {
    ctrl?.Destroy();
    ctrl = null;
    host?.remove();
    host = null;
  });

  it('renders 0px footprint when no message actions are eligible', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    ctrl = new MJInboxWorkspaceController({
      Data: createICFFixtureData(),
      Callbacks: {
        OnListMessageActions: vi.fn(async (threadID) => ({
          Success: true,
          ThreadID: threadID,
          Offers: [],
        })),
        OnExecuteMessageAction: vi.fn(),
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();

    expect(host.querySelector('[data-testid="inbox-suggested-actions"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-msg-actions-trigger-msg-henri-1"]')).toBeNull();
  });

  it('renders Suggested Actions with App badges, chains 1-click Common -> Sales offers, and opens message dropdown', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    let orgLinked = false;
    const commonOffer: InboxMessageActionOfferModel = {
      OfferID: 'link-org:artisan-creamery',
      ActionKey: 'Common.LinkMessageToOrganization',
      Label: 'Link to Organization: Artisan Creamery',
      Subtitle: 'Active relationship for Henri Dubois',
      IconClass: 'fa-solid fa-building',
      Group: 'Link',
      Priority: 20,
      AppName: 'Common',
    };
    const salesOffer: InboxMessageActionOfferModel = {
      OfferID: 'bind-deal:renewal-2027',
      ActionKey: 'Sales.BindMessageToOpenDeal',
      Label: 'Bind to Deal: Artisan Creamery 2027 Renewal (Proposal · $120K)',
      Subtitle: 'Open deal · Owner: Claire Dubois',
      IconClass: 'fa-solid fa-handshake',
      Group: 'Link',
      Priority: 30,
      AppName: 'Sales',
    };

    const listSpy = vi.fn(async (threadID: string) => ({
      Success: true,
      ThreadID: threadID,
      Offers: orgLinked ? [salesOffer] : [commonOffer],
    }));

    const executedRequests: InboxExecuteMessageActionRequest[] = [];
    const execSpy = vi.fn(async (req: InboxExecuteMessageActionRequest) => {
      executedRequests.push(req);
      if (req.OfferID === commonOffer.OfferID) {
        orgLinked = true;
      }
      return {
        Success: true,
        ActionKey: req.ActionKey,
        OfferID: req.OfferID,
        Message: req.OfferID === commonOffer.OfferID ? 'Linked Artisan Creamery' : 'Bound to Deal',
        RefreshConnectedRecords: true,
        CreatedLinks: [],
      };
    });

    ctrl = new MJInboxWorkspaceController({
      Data: createICFFixtureData(),
      Callbacks: {
        OnListMessageActions: listSpy,
        OnExecuteMessageAction: execSpy,
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();

    // Right rail shows Common offer with subtle App badge
    const commonBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-suggested-action-link-org:artisan-creamery"]',
    );
    expect(commonBtn).toBeTruthy();
    expect(
      host.querySelector('[data-testid="inbox-suggested-action-app-link-org:artisan-creamery"]')?.textContent,
    ).toBe('Common');

    // Click 1-click Common offer -> immediately refreshes and chains Sales offer!
    commonBtn!.click();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(executedRequests).toHaveLength(1);
    expect(executedRequests[0]?.OfferID).toBe('link-org:artisan-creamery');

    const salesBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-suggested-action-bind-deal:renewal-2027"]',
    );
    expect(salesBtn).toBeTruthy();
    expect(
      host.querySelector('[data-testid="inbox-suggested-action-app-bind-deal:renewal-2027"]')?.textContent,
    ).toBe('Sales');

    // Message action dropdown also renders the eligible Sales offer and passes MessageID
    const dropdownTrigger = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-msg-actions-trigger-msg-henri-1"]',
    );
    expect(dropdownTrigger).toBeTruthy();
    dropdownTrigger!.click();

    const menuItem = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-msg-action-msg-henri-1-bind-deal:renewal-2027"]',
    );
    expect(menuItem).toBeTruthy();
    menuItem!.click();
    await flushMicrotasks();

    expect(executedRequests).toHaveLength(2);
    expect(executedRequests[1]?.MessageID).toBe('msg-henri-1');
    expect(executedRequests[1]?.OfferID).toBe('bind-deal:renewal-2027');
  });

  it('opens the shared generic typed input popover with MJ Left-Submit / Right-Cancel and validates required fields', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const logCommOffer: InboxMessageActionOfferModel = {
      OfferID: 'log-comm:person-henri',
      ActionKey: 'Common.LogPersonCommunication',
      Label: 'Log Communication on Henri Dubois',
      Subtitle: 'Record a verified activity entry on Henri Dubois',
      IconClass: 'fa-solid fa-clipboard-list',
      Group: 'Log',
      Priority: 40,
      AppName: 'Common',
      InputFields: [
        {
          Name: 'Summary',
          Label: 'Summary Note',
          Type: 'textarea',
          Required: true,
          Placeholder: 'Summarize this conversation...',
        },
        {
          Name: 'ConfirmShare',
          Label: 'I confirm saving this summary to the shared CRM timeline',
          Type: 'checkbox',
          Required: true,
          DefaultValue: false,
        },
      ],
    };

    const execSpy = vi.fn(async (req: InboxExecuteMessageActionRequest) => ({
      Success: true,
      ActionKey: req.ActionKey,
      OfferID: req.OfferID,
      Message: 'Communication logged on Henri Dubois.',
      RefreshConnectedRecords: false,
      CreatedLinks: [],
    }));

    ctrl = new MJInboxWorkspaceController({
      Data: createICFFixtureData(),
      Callbacks: {
        OnListMessageActions: async (threadID) => ({
          Success: true,
          ThreadID: threadID,
          Offers: [logCommOffer],
        }),
        OnExecuteMessageAction: execSpy,
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-suggested-action-log-comm:person-henri"]')!.click();

    const backdrop = host.querySelector('[data-testid="inbox-message-action-popover-backdrop"]');
    expect(backdrop?.getAttribute('data-open')).toBe('true');

    const popover = host.querySelector('[data-testid="inbox-message-action-popover"]');
    expect(popover).toBeTruthy();

    // Verify MJ dialog button order: Submit LEFT, Cancel RIGHT
    const footerButtons = Array.from(popover!.querySelectorAll<HTMLButtonElement>('.mj-inbox-action-popover-footer button'));
    expect(footerButtons.map((b) => b.dataset['testid'])).toEqual([
      'inbox-message-action-popover-submit',
      'inbox-message-action-popover-cancel',
    ]);

    // Submitting without required Summary + consent checkbox blocks locally with alert banner
    footerButtons[0]!.click();
    expect(host.querySelector('[data-testid="inbox-message-action-popover-error"]')?.textContent).toContain('Summary Note');
    expect(execSpy).not.toHaveBeenCalled();

    // Fill summary only (still missing required consent checkbox)
    const summaryEl = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-action-input-Summary"]')!;
    summaryEl.value = 'Agreed on 2027 Artisan Creamery renewal scope.';
    summaryEl.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-message-action-popover-submit"]')!.click();
    expect(host.querySelector('[data-testid="inbox-message-action-popover-error"]')?.textContent).toContain('confirm');
    expect(execSpy).not.toHaveBeenCalled();

    // Check consent and submit -> executes with typed inputs and closes popover!
    const consentEl = host.querySelector<HTMLInputElement>('[data-testid="inbox-action-input-ConfirmShare"]')!;
    consentEl.checked = true;
    consentEl.dispatchEvent(new Event('change'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-message-action-popover-submit"]')!.click();
    await flushMicrotasks();

    expect(execSpy).toHaveBeenCalledWith({
      ActionKey: 'Common.LogPersonCommunication',
      OfferID: 'log-comm:person-henri',
      ThreadID: 'thr-henri-1',
      MessageID: null,
      Inputs: {
        Summary: 'Agreed on 2027 Artisan Creamery renewal scope.',
        ConfirmShare: true,
      },
    });
    expect(host.querySelector('[data-testid="inbox-message-action-popover"]')).toBeNull();
  });

  it('drops stale ListMessageActions responses when switching threads mid-flight', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    let resolveFirst!: (val: { Success: boolean; ThreadID: string; Offers: InboxMessageActionOfferModel[] }) => void;
    const listSpy = vi.fn((threadID: string) => {
      if (threadID === 'thr-henri-1') {
        return new Promise<{ Success: boolean; ThreadID: string; Offers: InboxMessageActionOfferModel[] }>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ Success: true, ThreadID: threadID, Offers: [] });
    });

    ctrl = new MJInboxWorkspaceController({
      Data: createICFFixtureData(),
      Callbacks: {
        OnListMessageActions: listSpy,
        OnExecuteMessageAction: vi.fn(),
      },
    });
    ctrl.Mount(host);

    // Switch immediately to thread 2 BEFORE thread 1's ListMessageActions resolves
    ctrl.ApplyNavigationState({ SelectedThreadID: 'thr-second-2' });
    await flushMicrotasks();

    // Now stale thread 1 response arrives -> MUST be ignored!
    resolveFirst({
      Success: true,
      ThreadID: 'thr-henri-1',
      Offers: [
        {
          OfferID: 'stale-offer',
          ActionKey: 'Common.LinkMessageToOrganization',
          Label: 'Stale Offer From Thread 1',
          IconClass: 'fa-solid fa-building',
          Group: 'Link',
          Priority: 10,
          AppName: 'Common',
        },
      ],
    });
    await flushMicrotasks();

    expect(host.querySelector('[data-testid="inbox-suggested-action-stale-offer"]')).toBeNull();
  });

  it('loads per-message actions when opening an earlier message dropdown (M2)', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const fixture = createICFFixtureData();
    const earlierMsg = {
      ...fixture.Threads[0]!.Messages[0]!,
      ID: 'msg-marie-0',
      SenderName: 'Marie Laurent',
      SenderAddress: 'marie@fromagerie-lyon.example',
      SentOrReceivedAt: '2026-12-26T10:00:00.000Z',
    };
    fixture.Threads[0]!.Messages = [earlierMsg, fixture.Threads[0]!.Messages[0]!];
    fixture.Threads[0]!.MessageCount = 2;

    const listSpy = vi.fn(async (threadID: string, messageID?: string | null) => {
      if (messageID === 'msg-marie-0') {
        return {
          Success: true,
          ThreadID: threadID,
          Offers: [
            {
              OfferID: 'link-person:marie',
              ActionKey: 'Common.LinkMessageToPerson',
              Label: 'Link to Person: Marie Laurent',
              IconClass: 'fa-solid fa-user-plus',
              Group: 'Link' as const,
              Priority: 10,
              AppName: 'Common',
            },
          ],
        };
      }
      return {
        Success: true,
        ThreadID: threadID,
        Offers: [
          {
            OfferID: 'link-person:henri',
            ActionKey: 'Common.LinkMessageToPerson',
            Label: 'Link to Person: Henri Dubois',
            IconClass: 'fa-solid fa-user-plus',
            Group: 'Link' as const,
            Priority: 10,
            AppName: 'Common',
          },
        ],
      };
    });

    ctrl = new MJInboxWorkspaceController({
      Data: fixture,
      Callbacks: {
        OnListMessageActions: listSpy,
        OnExecuteMessageAction: vi.fn(async (req) => ({
          Success: true,
          ActionKey: req.ActionKey,
          OfferID: req.OfferID,
          RefreshConnectedRecords: false,
          CreatedLinks: [],
        })),
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();

    // Expand the earlier collapsed message first if collapsed
    const expandBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-msg-marie-0"]');
    if (expandBtn) {
      expandBtn.click();
      await flushMicrotasks();
    }

    const marieTrigger = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-actions-trigger-msg-marie-0"]');
    expect(marieTrigger).toBeTruthy();
    marieTrigger!.click();
    await flushMicrotasks();

    expect(listSpy).toHaveBeenCalledWith('thr-henri-1', 'msg-marie-0');
    const marieItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-action-msg-marie-0-link-person:marie"]');
    expect(marieItem?.textContent).toContain('Link to Person: Marie Laurent');

    // Execute a non-link action (RefreshConnectedRecords: false) from Marie's menu, then reopen -> MUST invalidate cache & re-fetch!
    const callsBeforeExec = listSpy.mock.calls.filter((c) => c[1] === 'msg-marie-0').length;
    marieItem!.click();
    await flushMicrotasks();

    const marieTriggerAgain = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-actions-trigger-msg-marie-0"]');
    marieTriggerAgain!.click();
    await flushMicrotasks();
    const callsAfterReopen = listSpy.mock.calls.filter((c) => c[1] === 'msg-marie-0').length;
    expect(callsAfterReopen).toBe(callsBeforeExec + 1);
  });

  it('blocks Inbox single-key shortcuts while action popover is open and forces close on thread switch (M3/M4/M5)', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const threadActionSpy = vi.fn(async () => true);
    let resolveExec!: (res: {
      Success: boolean;
      ActionKey: string;
      OfferID: string;
      RefreshConnectedRecords: boolean;
      CreatedLinks: [];
    }) => void;
    const execSpy = vi.fn(
      () =>
        new Promise<{
          Success: boolean;
          ActionKey: string;
          OfferID: string;
          RefreshConnectedRecords: boolean;
          CreatedLinks: [];
        }>((resolve) => {
          resolveExec = resolve;
        }),
    );

    const logOffer: InboxMessageActionOfferModel = {
      OfferID: 'log-comm:person-henri',
      ActionKey: 'Common.LogPersonCommunication',
      Label: 'Log Communication on Henri Dubois',
      IconClass: 'fa-solid fa-clipboard-list',
      Group: 'Log',
      Priority: 40,
      AppName: 'Common',
      InputFields: [
        { Name: 'Summary', Label: 'Summary Note', Type: 'textarea', Required: true },
      ],
    };

    const thread2Offer: InboxMessageActionOfferModel = {
      OfferID: 'link-person:second',
      ActionKey: 'Common.LinkMessageToPerson',
      Label: 'Link to Person: Second Thread',
      IconClass: 'fa-solid fa-user-plus',
      Group: 'Link',
      Priority: 10,
      AppName: 'Common',
    };

    ctrl = new MJInboxWorkspaceController({
      Data: createICFFixtureData(),
      EnableGlobalShortcuts: true,
      Callbacks: {
        OnThreadAction: threadActionSpy,
        OnListMessageActions: async (threadID) => ({
          Success: true,
          ThreadID: threadID,
          Offers: threadID === 'thr-henri-1' ? [logOffer] : [thread2Offer],
        }),
        OnExecuteMessageAction: execSpy,
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();

    // Open typed-input popover -> focus MUST land on first form field, NOT the header close X button!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-suggested-action-log-comm:person-henri"]')!.click();
    expect(host.querySelector('[data-testid="inbox-message-action-popover"]')).toBeTruthy();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-action-input-Summary');

    // Trigger validation error -> focus stays on form input (never Close X or body) and pressing 'e' does NOT archive!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-message-action-popover-submit"]')!.click();
    expect(host.querySelector('[data-testid="inbox-message-action-popover-error"]')).toBeTruthy();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('inbox-action-input-Summary');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    expect(threadActionSpy).not.toHaveBeenCalled();

    // Submit valid summary on thread 1, then switch to thread 2 mid-flight -> popover force-closes
    const summaryEl = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-action-input-Summary"]')!;
    summaryEl.value = 'Thread 1 summary';
    summaryEl.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-message-action-popover-submit"]')!.click();
    await flushMicrotasks();

    ctrl.ApplyNavigationState({ SelectedThreadID: 'thr-second-2' });
    await flushMicrotasks();
    expect(host.querySelector('[data-testid="inbox-message-action-popover"]')).toBeNull();

    // Thread 1 action completes while user is on thread 2 -> thread 2 buttons MUST remain enabled & visible!
    resolveExec({
      Success: true,
      ActionKey: 'Common.LogPersonCommunication',
      OfferID: 'log-comm:person-henri',
      RefreshConnectedRecords: false,
      CreatedLinks: [],
    });
    await flushMicrotasks();

    const secondThreadBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-suggested-action-link-person:second"]');
    expect(secondThreadBtn).toBeTruthy();
    expect(secondThreadBtn?.disabled).toBe(false);
  });
});
