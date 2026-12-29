// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  MJInboxAttachModalController,
  MJInboxAttachmentPreviewModalController,
  MJInboxChannelRegistryController,
  MJInboxComposeModalController,
  MJInboxMessageActionPopoverController,
  MJInboxRulesController,
  MJInboxThreadDetailController,
  MJInboxUserViewsModalController,
} from '../index.js';
import { CreateFailClosedGovernancePolicy } from '../../engines/governance-settings.engine.js';
import type {
  InboxAccountModel,
  InboxChannelTypeModel,
  InboxSaveUserViewRequest,
  InboxThreadModel,
  InboxUserViewModel,
} from '../../types/inbox-models.js';

function makeSavedView(overrides: Partial<InboxUserViewModel> = {}): InboxUserViewModel {
  return {
    ID: 'view-smart-1',
    Name: 'Urgent External',
    Description: 'External escalations needing reply',
    IsStandard: false,
    StandardViewKey: null,
    IsCustom: true,
    IsShared: false,
    IsDefault: false,
    HasSentOnly: false,
    SmartFilterEnabled: true,
    SmartFilterPrompt: 'urgent external threads that are open',
    FilterStateJSON: null,
    WhereClause: "DeletionState = 'Active' AND (TriagePriority = 'Urgent' AND IsExternalAudience = 1 AND Status = 'Open')",
    SortStateJSON: JSON.stringify([{ field: 'LastMessageAt', direction: 'desc' }]),
    CanEdit: true,
    HasUnstructuredWhereClause: false,
    ...overrides,
  };
}

function assertPrimaryBeforeSecondary(
  primary: Element | null,
  secondary: Element | null,
  label: string,
): void {
  expect(primary, `${label}: primary button should exist`).not.toBeNull();
  expect(secondary, `${label}: secondary/cancel button should exist`).not.toBeNull();
  const rel = primary!.compareDocumentPosition(secondary!);
  expect(
    Boolean(rel & Node.DOCUMENT_POSITION_FOLLOWING),
    `${label}: primary action MUST precede Cancel/Close/secondary in DOM order`,
  ).toBe(true);
}

describe('Redesigned Custom Views Modal (Master-Detail, Smart Filter, Type-Aware Rules)', () => {
  it('renders clean human header without internal jargon, master-detail panes, and closes on Escape or backdrop click', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const modal = new MJInboxUserViewsModalController({
      Views: [makeSavedView()],
      ActiveViewID: 'view-smart-1',
    });
    modal.Mount(host);
    modal.Open();

    const text = host.textContent ?? '';
    expect(text).toContain('Custom Views');
    expect(text).not.toContain('MJ: User Views');
    expect(text).not.toContain('Advanced view manager');

    // Close button lives inside header alongside title (never wrapped underneath into body)
    const header = host.querySelector('.mj-inbox-modal-header');
    expect(header).not.toBeNull();
    expect(header?.querySelector('.mj-inbox-modal-title')?.textContent).toBe('Custom Views');
    expect(header?.querySelector('[data-testid="inbox-views-modal-close"]')).not.toBeNull();

    // Master-detail 2-column panes exist
    expect(host.querySelector('[data-testid="inbox-custom-views-sidebar"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-custom-views-editor"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-custom-view-active-dot-view-smart-1"]')).not.toBeNull();

    // Escape closes cleanly
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(modal.GetIsOpen()).toBe(false);

    // Reopen & backdrop click closes cleanly
    modal.Open();
    expect(modal.GetIsOpen()).toBe(true);
    const backdrop = host.querySelector<HTMLElement>('[data-testid="inbox-views-advanced-modal"]')!;
    backdrop.click();
    expect(modal.GetIsOpen()).toBe(false);

    modal.Destroy();
    host.remove();
  });

  it('shows crisp empty state with 1-click starter templates when 0 custom views exist', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const modal = new MJInboxUserViewsModalController({ Views: [] });
    modal.Mount(host);
    modal.Open();

    expect(host.querySelector('[data-testid="inbox-custom-views-empty"]')).not.toBeNull();
    const starterBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-custom-view-empty-starter-urgent-external"]',
    );
    expect(starterBtn).not.toBeNull();
    starterBtn!.click();

    const nameInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-name"]')!;
    const smartPrompt = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-custom-view-smart-prompt"]')!;
    expect(nameInput.value).toBe('Urgent External');
    expect(smartPrompt.value).toBe('urgent external threads that are open');
    expect(host.querySelector('[data-testid="inbox-custom-view-smart-preview"]')?.textContent).toContain(
      'Priority is Urgent',
    );

    modal.Destroy();
    host.remove();
  });

  it('supports live Smart Filter preview in-place without losing textarea focus, plus all 4 Smart Starter chips', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const saved: InboxSaveUserViewRequest[] = [];

    const modal = new MJInboxUserViewsModalController({
      Views: [],
      OnSaveUserView: async (req) => {
        saved.push(req);
        return { Success: true, View: makeSavedView({ ID: 'view-new', Name: req.Name }) };
      },
    });
    modal.Mount(host);
    modal.Open();

    // Type into Smart Filter textarea and verify live preview updates IN-PLACE without detaching the textarea
    const promptEl = host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-custom-view-smart-prompt"]')!;
    promptEl.focus();
    promptEl.value = 'unread external threads that need reply';
    promptEl.dispatchEvent(new Event('input'));

    expect(host.querySelector('[data-testid="inbox-custom-view-smart-prompt"]')).toBe(promptEl);
    expect(document.activeElement).toBe(promptEl);
    const preview = host.querySelector('[data-testid="inbox-custom-view-smart-preview"]')!;
    expect(preview.getAttribute('data-state')).toBe('valid');
    expect(preview.textContent).toContain('Read is No');
    expect(preview.textContent).toContain('External Audience is Yes');
    expect(preview.textContent).toContain('Needs Reply is Yes');

    // Click "Teams & Slack mentions" starter chip -> populates Name + Smart Filter prompt
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-starter-teams-slack-mentions"]')!.click();
    expect(host.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-name"]')!.value).toBe(
      'Teams & Slack Mentions',
    );
    expect(host.querySelector<HTMLTextAreaElement>('[data-testid="inbox-custom-view-smart-prompt"]')!.value).toContain(
      'Teams',
    );

    // Save and verify SmartFilterEnabled + SmartFilterPrompt are sent
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-save"]')!.click();
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.SmartFilterEnabled).toBe(true);
    expect(saved[0]!.SmartFilterPrompt).toBe('unread and (subject contains "Teams" or subject contains "Slack")');

    modal.Destroy();
    host.remove();
  });

  it('renders type-aware controls for boolean (Yes/No segmented pills), enum (styled select), date, number, and text rules', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const saved: InboxSaveUserViewRequest[] = [];

    const modal = new MJInboxUserViewsModalController({
      Views: [],
      Categories: [{ ID: 'cat-1', Name: 'Governance' }, { ID: 'cat-2', Name: 'Conference' }],
      OnSaveUserView: async (req) => {
        saved.push(req);
        return { Success: true, View: makeSavedView({ ID: 'view-typed', Name: req.Name }) };
      },
    });
    modal.Mount(host);
    modal.Open();

    // Default rule 0 is NeedsReply (boolean) -> renders Yes/No segmented toggle, NOT a text input!
    const boolGroup = host.querySelector<HTMLElement>('[data-testid="inbox-custom-view-rule-val-0"]')!;
    expect(boolGroup.tagName).toBe('DIV');
    expect(boolGroup.getAttribute('role')).toBe('group');
    const yesBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-rule-val-0-true"]')!;
    const noBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-rule-val-0-false"]')!;
    expect(yesBtn.getAttribute('aria-pressed')).toBe('true');
    expect(noBtn.getAttribute('aria-pressed')).toBe('false');
    noBtn.click();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-rule-val-0-false"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Add rule 1 -> defaults to TriagePriority (enum) -> renders <select> with Urgent/High/Normal/Low
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-add-rule"]')!.click();
    const enumSelect = host.querySelector<HTMLSelectElement>('[data-testid="inbox-custom-view-rule-val-1"]')!;
    expect(enumSelect.tagName).toBe('SELECT');
    expect(Array.from(enumSelect.options).map((o) => o.value)).toEqual(['Urgent', 'High', 'Normal', 'Low']);
    enumSelect.value = 'High';
    enumSelect.dispatchEvent(new Event('change'));

    // Add rule 2 -> switch to LastMessageAt (date) -> renders <input type="date">
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-add-rule"]')!.click();
    const field2 = host.querySelector<HTMLSelectElement>('[data-testid="inbox-custom-view-rule-field-2"]')!;
    field2.value = 'LastMessageAt';
    field2.dispatchEvent(new Event('change'));
    const dateInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-rule-val-2"]')!;
    expect(dateInput.type).toBe('date');
    dateInput.value = '2026-12-28';
    dateInput.dispatchEvent(new Event('input'));

    // Switch logic to Match ANY (OR) and sort direction to Oldest first
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-logic-or"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-sort-dir-asc"]')!.click();

    // Enter name and save
    const nameInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-name"]')!;
    nameInput.value = 'Typed Rules Check';
    nameInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-save"]')!.click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.FilterSpec).toEqual({
      Logic: 'or',
      Filters: [
        { Field: 'NeedsReply', Operator: 'eq', Value: false },
        { Field: 'TriagePriority', Operator: 'eq', Value: 'High' },
        { Field: 'LastMessageAt', Operator: 'eq', Value: '2026-12-28' },
      ],
    });
    expect(saved[0]!.SortItems).toEqual([{ Field: 'LastMessageAt', Direction: 'asc' }]);

    modal.Destroy();
    host.remove();
  });

  it('supports duplicating and deleting custom views cleanly from sidebar quick-actions and footer', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const saved: InboxSaveUserViewRequest[] = [];
    const deleted: string[] = [];

    const existing = makeSavedView({ ID: 'view-orig', Name: 'Board Escalations' });
    const modal = new MJInboxUserViewsModalController({
      Views: [existing],
      OnSaveUserView: async (req) => {
        saved.push(req);
        return { Success: true, View: makeSavedView({ ID: 'view-copy', Name: req.Name }) };
      },
      OnDeleteUserView: async (id) => {
        deleted.push(id);
        return { Success: true };
      },
    });
    modal.Mount(host);
    modal.Open();

    // Duplicate -> loads copy draft with ID undefined (creates new view, never overwrites original!)
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-duplicate-view-orig"]')!.click();
    const nameInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-name"]')!;
    expect(nameInput.value).toBe('Board Escalations (Copy)');
    expect(host.querySelector('[data-testid="inbox-custom-view-save"]')?.textContent).toBe('Create View');

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-save"]')!.click();
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.ID).toBeUndefined();
    expect(saved[0]!.Name).toBe('Board Escalations (Copy)');

    // Reopen editing existing view -> footer displays Delete View button on far right
    modal.Open(existing);
    const footerDel = host.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-footer-delete"]');
    expect(footerDel).not.toBeNull();
    footerDel!.click();
    await vi.waitFor(() => expect(deleted).toEqual(['view-orig']));

    modal.Destroy();
    host.remove();
  });
});

describe('Standing MJ Button-Order Audit — Primary Action MUST ALWAYS Be Leftmost Across All Inbox Dialogs', () => {
  const sampleAccount: InboxAccountModel = {
    ID: 'acct-1',
    ChannelTypeID: 'ch-outlook',
    ChannelTypeName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    DisplayLabel: 'ICF Secretariat',
    AddressOrHandle: 'secretariat@icf-demo.org',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
    IncludedFolders: ['Inbox'],
  };

  const sampleChannelType: InboxChannelTypeModel = {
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
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'NoCache',
      ExternalAudienceAware: true,
    },
  };

  const sampleThread: InboxThreadModel = {
    ID: 'thr-audit-1',
    AccountID: 'acct-1',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Subject: 'ICF Annual Congress Venue',
    Snippet: 'Please confirm room blocks',
    SenderName: 'Claire Moreau',
    SenderAddress: 'claire@icf-demo.org',
    Participants: [{ Name: 'Claire Moreau', Address: 'claire@icf-demo.org', Role: 'From', IsExternal: false }],
    LastActivityAt: '2026-12-28T12:00:00Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    TriagePriority: 'Urgent',
    TriageProvenance: {
      MatchedRuleIDs: [],
      MatchedRuleNames: [],
      Reasoning: 'Venue deadline soon',
      Confidence: 0.92,
      Disposition: 'Keep',
      FollowUp: null,
      DraftProposal: null,
      RecommendedActions: [
        {
          Kind: 'ProviderAction',
          Key: 'flag_follow_up',
          Label: 'Flag for Follow-Up',
          RequiresConfirmation: true,
        },
      ],
      SmartOverrideApplied: false,
      PromptRunID: null,
      AppliedAt: '2026-12-28T12:00:00Z',
      ExecutedActions: [],
    },
    Messages: [
      {
        ID: 'msg-audit-1',
        ThreadID: 'thr-audit-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Claire Moreau',
        SenderAddress: 'claire@icf-demo.org',
        Recipients: [],
        Subject: 'ICF Annual Congress Venue',
        BodyPlainText: 'Please confirm room blocks by Friday.',
        SentOrReceivedAt: '2026-12-28T12:00:00Z',
        IsExternalAudience: false,
        Attachments: [],
        EntityLinks: [],
      },
    ],
    IsHydrated: true,
  };

  it('enforces primary-button-leftmost DOM order in Custom Views, Compose, Attach, Channels/Folders, Governance, Message Action Popover, Attachment Preview, and Triage Confirmation', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);

    // 1. Custom Views modal (Create & Edit modes)
    const viewsHost = document.createElement('div');
    root.appendChild(viewsHost);
    const viewsCtrl = new MJInboxUserViewsModalController({
      Views: [makeSavedView()],
      OnSaveUserView: async () => ({ Success: true }),
      OnDeleteUserView: async () => ({ Success: true }),
    });
    viewsCtrl.Mount(viewsHost);
    viewsCtrl.Open();
    assertPrimaryBeforeSecondary(
      viewsHost.querySelector('[data-testid="inbox-custom-view-save"]'),
      viewsHost.querySelector('[data-testid="inbox-custom-view-cancel"]'),
      'Custom Views (Create)',
    );
    viewsCtrl.Open(makeSavedView());
    assertPrimaryBeforeSecondary(
      viewsHost.querySelector('[data-testid="inbox-custom-view-save"]'),
      viewsHost.querySelector('[data-testid="inbox-custom-view-cancel"]'),
      'Custom Views (Edit)',
    );
    viewsCtrl.Destroy();

    // 2. Compose modal
    const composeHost = document.createElement('div');
    root.appendChild(composeHost);
    const composeCtrl = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: [sampleAccount],
      ChannelTypes: [sampleChannelType],
      RecipientCandidates: [],
      Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
    });
    composeCtrl.Mount(composeHost);
    assertPrimaryBeforeSecondary(
      composeHost.querySelector('[data-testid="inbox-compose-send-btn"]'),
      composeHost.querySelector('[data-testid="inbox-compose-cancel-btn"]'),
      'Compose Modal',
    );
    composeCtrl.Destroy();

    // 3. Attach-to-Record modal
    const attachHost = document.createElement('div');
    root.appendChild(attachHost);
    const attachCtrl = new MJInboxAttachModalController({
      IsOpen: true,
      Thread: sampleThread,
      Sinks: [],
      Targets: [],
    });
    attachCtrl.Mount(attachHost);
    assertPrimaryBeforeSecondary(
      attachHost.querySelector('[data-testid="inbox-attach-confirm-btn"]'),
      attachHost.querySelector('[data-testid="inbox-attach-cancel-btn"]'),
      'Attach-to-Record Modal',
    );
    attachCtrl.Destroy();

    // 4. Connected Accounts & Channel Plugins modal + Outlook Folder Picker
    const chanHost = document.createElement('div');
    root.appendChild(chanHost);
    const chanCtrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      Accounts: [sampleAccount],
      ChannelTypes: [sampleChannelType],
      OnListAccountFolders: async () => ({
        Success: true,
        Folders: [{ ID: 'f-1', Name: 'Inbox', DisplayName: 'Inbox', IsSystemFolder: true }],
        IncludedFolders: ['Inbox'],
      }),
      OnUpdateAccountSyncPolicy: async () => ({ Success: true, AccountID: 'acct-1' }),
    });
    chanCtrl.Mount(chanHost);
    assertPrimaryBeforeSecondary(
      chanHost.querySelector('[data-testid="inbox-open-connected-accounts-btn"]'),
      chanHost.querySelector('[data-testid="inbox-channels-done-btn"]'),
      'Channel Registry Modal',
    );
    chanHost.querySelector<HTMLButtonElement>('[data-testid="inbox-folders-acct-acct-1"]')!.click();
    await vi.waitFor(() => {
      expect(chanHost.querySelector('[data-testid="inbox-save-folders-acct-1"]')).not.toBeNull();
    });
    assertPrimaryBeforeSecondary(
      chanHost.querySelector('[data-testid="inbox-save-folders-acct-1"]'),
      chanHost.querySelector('[data-testid="inbox-cancel-folders-acct-1"]'),
      'Channel Registry Folder Picker',
    );
    chanCtrl.Destroy();

    // 5. Governance Settings modal
    const govHost = document.createElement('div');
    root.appendChild(govHost);
    const govCtrl = new MJInboxRulesController({
      IsOpen: true,
      Mode: 'governance',
      Rules: [],
      Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      Threads: [],
      ChannelTypes: [],
    });
    govCtrl.Mount(govHost);
    assertPrimaryBeforeSecondary(
      govHost.querySelector('[data-testid="inbox-gov-save-btn"]'),
      govHost.querySelector('[data-testid="inbox-gov-cancel-btn"]'),
      'Governance Settings Modal',
    );
    govCtrl.Destroy();

    // 6. Message Action Popover
    const actionHost = document.createElement('div');
    root.appendChild(actionHost);
    const actionCtrl = new MJInboxMessageActionPopoverController();
    actionCtrl.Mount(actionHost);
    actionCtrl.Open({
      Offer: {
        OfferID: 'off-1',
        ActionKey: 'LogNote',
        Label: 'Log Member Note',
        IconClass: 'fa-solid fa-note-sticky',
        Group: 'Log',
        Priority: 10,
        AppName: 'ICF',
        InputFields: [{ Name: 'Note', Label: 'Note', Type: 'text', Required: true }],
      },
      ThreadID: 'thr-audit-1',
    });
    assertPrimaryBeforeSecondary(
      actionHost.querySelector('[data-testid="inbox-message-action-popover-submit"]'),
      actionHost.querySelector('[data-testid="inbox-message-action-popover-cancel"]'),
      'Message Action Popover',
    );
    actionCtrl.Destroy();

    // 7. Attachment Preview Modal (local + external reference URL)
    const previewHost = document.createElement('div');
    root.appendChild(previewHost);
    const previewCtrl = new MJInboxAttachmentPreviewModalController({ IsOpen: false });
    previewCtrl.Mount(previewHost);
    previewCtrl.OpenPreview({
      FileName: 'agenda.txt',
      ContentType: 'text/plain',
      SizeBytes: 12,
      ContentBase64: btoa('ICF Agenda\n'),
      ExternalUrl: 'https://contoso.sharepoint.com/sites/icf/agenda.txt',
      SourceLabel: 'SharePoint',
    });
    assertPrimaryBeforeSecondary(
      previewHost.querySelector('[data-testid="inbox-att-preview-download"]'),
      previewHost.querySelector('[data-testid="inbox-att-preview-open-external"]'),
      'Attachment Preview Modal (Download before Open External)',
    );
    assertPrimaryBeforeSecondary(
      previewHost.querySelector('[data-testid="inbox-att-preview-download"]'),
      previewHost.querySelector('[data-testid="inbox-att-preview-close"]'),
      'Attachment Preview Modal (Download before Close)',
    );
    previewCtrl.Destroy();

    // 8. Thread Detail Recommended Action Confirmation
    const detailHost = document.createElement('div');
    root.appendChild(detailHost);
    const detailCtrl = new MJInboxThreadDetailController({
      Thread: sampleThread,
      OnExecuteProviderAction: async () => ({
        Success: true,
        ThreadID: 'thr-audit-1',
        PropagatedToSource: true,
      }),
    });
    detailCtrl.Mount(detailHost);
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-triage-priority-chip"]')!.click();
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-recommended-action-flag_follow_up"]')!.click();
    assertPrimaryBeforeSecondary(
      detailHost.querySelector('[data-testid="inbox-recommended-confirm-yes-flag_follow_up"]'),
      detailHost.querySelector('[data-testid="inbox-recommended-confirm-no-flag_follow_up"]'),
      'Triage Provenance Action Confirmation',
    );
    detailCtrl.Destroy();

    root.remove();
  });
});
