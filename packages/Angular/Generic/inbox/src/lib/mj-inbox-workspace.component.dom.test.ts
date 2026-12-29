import { describe, expect, it, vi } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CreateFailClosedGovernancePolicy, type InboxWorkspaceData } from '@memberjunction/inbox-core';
import { MJInboxWorkspaceComponent } from './mj-inbox-workspace.component';

function buildTestData(): InboxWorkspaceData {
  return {
    ChannelTypes: [],
    Accounts: [],
    Threads: [],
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
  };
}

describe('MJInboxWorkspaceComponent (L1A Angular wrapper)', () => {
  it('mounts the exact L1 Vanilla DOM workspace controller with 0px empty slots and onboarding CTA', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, {
      imports: [MJInboxWorkspaceComponent],
    });
    const comp = fixture.componentInstance;
    comp.Data = buildTestData();

    let requestedCount = 0;
    comp.OpenConnectedAccountsRequested.subscribe(() => {
      requestedCount++;
    });

    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="inbox-workspace-root"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="inbox-slot-top-banner"]')?.childElementCount).toBe(0);

    const cta = root.querySelector<HTMLButtonElement>('[data-testid="inbox-onboarding-connect-cta"]');
    expect(cta).not.toBeNull();
    cta!.click();
    expect(requestedCount).toBe(1);

    fixture.destroy();
  });

  it('opens a semantic document through the mounted Wave 2 pane', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      comp.Data = { ...buildTestData(), IsLoading: true };
      fixture.detectChanges();
      expect(comp.OpenDocumentInPreviewPane({
        ContentBase64: 'UG9saWN5', ContentType: 'text/plain', FileName: 'Readme.txt', SizeBytes: 6,
      })).toBe(true);
      const root = fixture.nativeElement as HTMLElement;
      const pane = root.querySelector<HTMLElement>('[data-testid="inbox-attachment-preview-pane"]');
      expect(pane?.hidden).toBe(false);
      expect(pane?.textContent).toContain('Policy');
    } finally {
      fixture.destroy();
    }
  });

  it('upgrades legacy layout inputs and forwards each interaction once through both output paths', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      const output = vi.fn();
      const callback = vi.fn();
      comp.Data = { ...buildTestData(), IsLoading: true };
      comp.LayoutPrefs = { NavCollapsed: true, InspectorWidth: 365, ThreadViewMode: 'timeline' };
      comp.Callbacks = { OnLayoutChange: callback };
      comp.LayoutPrefsChange.subscribe(output);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-restore-slim-btn"]')!.click();
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-collapse-list-btn"]')!.click();
      expect(comp.LayoutPrefs).toMatchObject({
        NavMode: 'slim', NavCollapsed: false, ListCollapsed: true, InspectorWidth: 365, ThreadViewMode: 'timeline',
      });
      expect(callback).toHaveBeenLastCalledWith(comp.LayoutPrefs);
      expect(output).toHaveBeenLastCalledWith(comp.LayoutPrefs);
      comp.LayoutPrefs = { ...comp.LayoutPrefs };
      fixture.detectChanges();
      expect(output).toHaveBeenCalledTimes(2);
      expect(callback).toHaveBeenCalledTimes(2);
    } finally {
      fixture.destroy();
    }
  });

  it('renders thread list paperclip badges when AttachmentCount > 0 and built-in Attachments view in L1A Angular', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      const base = buildTestData();
      comp.Data = {
        ...base,
        ChannelTypes: [
          {
            ID: 'ch-mail',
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
            ID: 'acc-icf',
            ChannelTypeID: 'ch-mail',
            ChannelTypeName: 'Outlook',
            DriverClass: 'OutlookGraph',
            Category: 'FirstParty',
            DisplayLabel: 'ICF Secretariat',
            AddressOrHandle: 'claire@icf.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ],
        ViewCounts: {
          Inbox: 12,
          NeedsReply: 3,
          Starred: 1,
          Snoozed: 0,
          Archive: 4,
          Sent: 5,
          Attachments: 2,
        },
        Threads: [
          {
            ID: 'thr-att',
            AccountID: 'acc-icf',
            ChannelTypeID: 'ch-mail',
            ChannelDisplayName: 'Outlook Mail',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            Subject: 'ICF Policy Annexes',
            Snippet: 'Two PDFs attached.',
            SenderName: 'Elena Rossi',
            SenderAddress: 'elena@icf.example',
            Participants: [],
            LastActivityAt: '2026-12-28T10:00:00.000Z',
            Status: 'Open',
            IsRead: false,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            AttachmentCount: 2,
            MessageCount: 1,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            EntityLinks: [],
            Messages: [],
          },
          {
            ID: 'thr-no-att',
            AccountID: 'acc-icf',
            ChannelTypeID: 'ch-mail',
            ChannelDisplayName: 'Outlook Mail',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            Subject: 'ICF Agenda Sync',
            Snippet: 'No files here.',
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@icf.example',
            Participants: [],
            LastActivityAt: '2026-12-28T09:00:00.000Z',
            Status: 'Open',
            IsRead: true,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            AttachmentCount: 0,
            MessageCount: 1,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            EntityLinks: [],
            Messages: [],
          },
        ],
      };
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('[data-testid="inbox-thread-attachment-badge-thr-att"]')?.textContent?.trim()).toBe('2');
      expect(root.querySelector('[data-testid="inbox-thread-attachment-badge-thr-no-att"]')).toBeNull();
      const attNav = root.querySelector<HTMLButtonElement>('[data-testid="inbox-view-attachments"]');
      expect(attNav?.querySelector('.mj-inbox-rail-count')?.textContent).toBe('2');
      attNav!.click();
      expect(root.querySelector('[data-testid="inbox-thread-row-thr-att"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="inbox-thread-row-thr-no-att"]')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-view-inbox"] .mj-inbox-rail-count')?.textContent).toBe('12');
    } finally {
      fixture.destroy();
    }
  });

  it('supports L1A Angular parity: Compose account/provider selector, smart recipient autocomplete, and outbound attach button', async () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      const base = buildTestData();
      const searchSpy = vi.fn(async () => [
        {
          ID: 'cand-ang-1',
          Name: 'Sophie Marchand',
          Address: 'sophie.marchand@icf.example',
          Organization: 'ICF Standards',
          IsExternal: false,
          Source: 'Directory' as const,
        },
      ]);
      comp.Data = {
        ...base,
        ChannelTypes: [
          {
            ID: 'ch-mail',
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
              SupportsOutboundAttachments: true,
              MaxAttachmentSizeBytes: 15 * 1024 * 1024,
              MaxAttachmentCount: 8,
              ReadStateMode: 'Bidirectional',
              CachePolicy: 'EncryptedBodyCache',
              ExternalAudienceAware: true,
            },
          },
          {
            ID: 'ch-chat',
            Name: 'MJ Collaboration',
            DisplayName: 'MJ Collaboration',
            DriverClass: 'MJCollaboration',
            Category: 'FirstParty',
            AuthMode: 'Native',
            Icon: 'fa-solid fa-comments',
            IsActive: true,
            Capabilities: {
              Shape: 'Conversation',
              ConversationModel: 'chat-stream',
              SupportedReplyModes: ['reply'],
              SupportsRecipientEditing: false,
              SupportsSubjectEditing: false,
              SupportsRichHtml: false,
              SupportsThreads: true,
              SupportsAttachments: true,
              SupportsOutboundAttachments: false,
              SupportsNewConversation: true,
              ReadStateMode: 'Bidirectional',
              CachePolicy: 'EncryptedBodyCache',
              ExternalAudienceAware: false,
            },
          },
        ],
        Accounts: [
          {
            ID: 'acc-mail',
            ChannelTypeID: 'ch-mail',
            ChannelTypeName: 'Outlook',
            DriverClass: 'OutlookGraph',
            Category: 'FirstParty',
            DisplayLabel: 'ICF Secretariat Mail',
            AddressOrHandle: 'claire@icf.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
          {
            ID: 'acc-slack',
            ChannelTypeID: 'ch-chat',
            ChannelTypeName: 'Slack',
            DriverClass: 'SlackChannel',
            Category: 'FirstParty',
            DisplayLabel: 'ICF #cellar-ops',
            AddressOrHandle: '@claire',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ],
      };
      comp.Callbacks = { OnSearchRecipients: searchSpy };
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-btn"]')!.click();
      expect(root.querySelector('[data-testid="inbox-compose-provider-mode"]')?.textContent).toBe('Email');
      expect(root.querySelector('[data-testid="inbox-compose-cc-bcc-row"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="inbox-compose-attach-btn"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="inbox-compose-subject"]')).not.toBeNull();

      const toInput = root.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
      toInput.value = 'soph';
      toInput.dispatchEvent(new Event('input'));
      await vi.waitFor(() => {
        expect(searchSpy).toHaveBeenCalledWith('soph', 'acc-mail');
        expect(root.querySelector('.mj-inbox-suggest-source')?.textContent).toBe('Directory');
      });

      const select = root.querySelector<HTMLSelectElement>('[data-testid="inbox-compose-account-select"]')!;
      select.value = 'acc-slack';
      select.dispatchEvent(new Event('change'));
      expect(root.querySelector('[data-testid="inbox-compose-provider-mode"]')?.textContent).toBe('Chat');
      expect(root.querySelector('[data-testid="inbox-compose-cc-bcc-row"]')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-compose-subject"]')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-compose-attach-btn"]')).toBeNull();
    } finally {
      fixture.destroy();
    }
  });
});
