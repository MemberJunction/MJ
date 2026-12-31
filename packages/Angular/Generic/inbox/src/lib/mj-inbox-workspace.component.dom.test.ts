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
          InboxUnread: 2,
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
      expect(attNav?.querySelector('.mj-inbox-rail-count')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-view-archive"] .mj-inbox-rail-count')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-view-sent"] .mj-inbox-rail-count')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-view-snoozed"] .mj-inbox-rail-count')).toBeNull();
      expect(root.querySelector('[data-testid="inbox-view-needsReply"] .mj-inbox-rail-count')?.textContent).toBe('3');
      expect(root.querySelector('[data-testid="inbox-view-starred"] .mj-inbox-rail-count')?.textContent).toBe('1');
      attNav!.click();
      expect(root.querySelector('[data-testid="inbox-thread-row-thr-att"]')).not.toBeNull();
      expect(root.querySelector('[data-testid="inbox-thread-row-thr-no-att"]')).toBeNull();
      expect(root.querySelector('.mj-inbox-stream-count')?.textContent).toBe('1');
      const inboxNav = root.querySelector<HTMLButtonElement>('[data-testid="inbox-view-inbox"]');
      expect(inboxNav?.title).toBe('2 unread · 12 total');
      expect(inboxNav?.querySelector('.mj-inbox-rail-count')?.textContent).toBe('2');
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

  it('forwards Wave 4 multi-select events, bulk actions, and collapsed Aa formatting toolbar through L1A Angular wrapper', async () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, {
      imports: [MJInboxWorkspaceComponent],
    });
    try {
      const comp = fixture.componentInstance;
      comp.Data = {
        ...buildTestData(),
        ChannelTypes: [
          {
            ID: 'ch-mail',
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
              ReadStateMode: 'Bidirectional',
              CachePolicy: 'EncryptedBodyCache',
              ExternalAudienceAware: true,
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
            DisplayLabel: 'Claire Outlook',
            AddressOrHandle: 'claire@icf.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
          {
            ID: 'acc-teams',
            ChannelTypeID: 'ch-teams',
            ChannelTypeName: 'Teams',
            DriverClass: 'TeamsDelegatedChat',
            Category: 'FirstParty',
            DisplayLabel: 'Claire Teams',
            AddressOrHandle: 'claire@icf.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ],
        Threads: [
          {
            ID: 't-1',
            AccountID: 'acc-mail',
            ChannelTypeID: 'ch-mail',
            ChannelDisplayName: 'Outlook',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            SourceChannelKind: 'Email',
            Subject: 'Geneva Pavilion Catering',
            Snippet: 'Finalizing pavilion menu',
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@icf.example',
            Participants: [{ Name: 'Marco Bellini', Address: 'marco@icf.example', Role: 'To', IsExternal: false }],
            LastActivityAt: '2026-12-27T12:00:00.000Z',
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
            IsHydrated: true,
            Messages: [
              {
                ID: 'm-1',
                ThreadID: 't-1',
                MessageKind: 'Original',
                Direction: 'Inbound',
                SourceChannelKind: 'Email',
                SenderName: 'Marco Bellini',
                SenderAddress: 'marco@icf.example',
                Recipients: [{ Name: 'Claire Dubois', Address: 'claire@icf.example', Role: 'To', IsExternal: false }],
                Subject: 'Geneva Pavilion Catering',
                BodyPlainText: 'Finalizing pavilion menu',
                SentOrReceivedAt: '2026-12-27T12:00:00.000Z',
                IsExternalAudience: false,
              },
            ],
          },
          {
            ID: 't-2',
            AccountID: 'acc-teams',
            ChannelTypeID: 'ch-teams',
            ChannelDisplayName: 'Teams',
            ChannelDriverClass: 'TeamsDelegatedChat',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Conversation',
            SourceChannelKind: 'Teams',
            Subject: 'ICF Teams Judging Sync',
            Snippet: 'Confirming jury room assignment',
            SenderName: 'Henrik Lindqvist',
            SenderAddress: 'henrik@icf.example',
            Participants: [{ Name: 'Henrik Lindqvist', Address: 'henrik@icf.example', Role: 'To', IsExternal: false }],
            LastActivityAt: '2026-12-27T11:00:00.000Z',
            Status: 'Open',
            IsRead: false,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            MessageCount: 1,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            EntityLinks: [],
            IsHydrated: true,
            Messages: [],
          },
        ],
      };
      comp.LayoutPrefs = { AlwaysShowEmailComposer: true };

      const multiChanges: string[][] = [];
      const bulkCompleted: number[] = [];
      comp.MultiSelectChanged.subscribe((e) => multiChanges.push([...e.SelectedThreadIDs]));
      comp.AfterBulkThreadAction.subscribe((e) => bulkCompleted.push(e.Result.SucceededCount));
      comp.Callbacks = { OnThreadAction: async () => true };
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;

      // Formatting toolbar hidden by default; Aa toggle opens and closes it cleanly
      const fmtToolbar = root.querySelector<HTMLElement>('.mj-he-toolbar[role="toolbar"]')!;
      const fmtBtn = root.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-format-toggle"]')!;
      expect(fmtToolbar.hidden).toBe(true);
      fmtBtn.click();
      expect(fmtToolbar.hidden).toBe(false);
      expect(fmtBtn.getAttribute('aria-expanded')).toBe('true');

      // Select both rows via checkboxes & star via Bulk Action Bar
      root.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-t-1"]')!.click();
      root.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-t-2"]')!.click();
      expect(comp.GetMultiSelectedThreadIDs()).toEqual(['t-1', 't-2']);
      expect(multiChanges[multiChanges.length - 1]).toEqual(['t-1', 't-2']);

      root.querySelector<HTMLButtonElement>('[data-testid="inbox-bulk-star-btn"]')!.click();
      await vi.waitFor(() => {
        expect(bulkCompleted).toEqual([2]);
      });

      comp.ClearMultiSelection();
      expect(comp.GetMultiSelectedThreadIDs()).toEqual([]);
    } finally {
      fixture.destroy();
    }
  });

  it('hydrates real image thumbnails, inline audio & video player tiles, and Preview Pane expand via Angular L1A wrapper', async () => {
    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const origIO = globalThis.IntersectionObserver;
    class ImmediateIntersectionObserver {
      private readonly cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) { this.cb = cb; }
      observe(el: Element): void {
        queueMicrotask(() => this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
      }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] { return []; }
      readonly root = null;
      readonly rootMargin = '200px 0px';
      readonly thresholds = [0];
    }
    globalThis.IntersectionObserver = ImmediateIntersectionObserver as unknown as typeof IntersectionObserver;
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      const data = buildTestData();
      data.ChannelTypes = [
        {
          ID: "ch-teams",
          Name: "TeamsDelegatedChat",
          DisplayName: "Teams",
          DriverClass: "TeamsDelegatedChat",
          Category: "FirstParty",
          AuthMode: "OAuthDelegated",
          Icon: "fa-solid fa-comments",
          IsActive: true,
          Capabilities: {
            Shape: "Conversation",
            SupportsRichHtml: true,
            SupportsThreads: true,
            SupportsAttachments: true,
            ReadStateMode: "Bidirectional",
            CachePolicy: "NoCache",
            ExternalAudienceAware: true,
            SupportsReactions: true,
          },
        },
      ];
      data.Accounts = [
        {
          ID: "acc-teams",
          ChannelTypeID: "ch-teams",
          ChannelTypeName: "Teams",
          DriverClass: "TeamsDelegatedChat",
          Category: "FirstParty",
          DisplayLabel: "Claire Teams",
          AddressOrHandle: "claire@icf.example",
          AccountScope: "Personal",
          HealthStatus: "Healthy",
          IsActive: true,
        },
      ];
      data.Threads = [
        {
          ID: "t-media-a1",
          AccountID: "acc-teams",
          ChannelTypeID: "ch-teams",
          ChannelDisplayName: "Teams",
          ChannelDriverClass: "TeamsDelegatedChat",
          ChannelCategory: "FirstParty",
          ChannelShape: "Conversation",
          SourceChannelKind: "Teams",
          Subject: "ICF Media Pack",
          Snippet: "Media attachments",
          SenderName: "Marco Bellini",
          SenderAddress: "marco@icf.example",
          Participants: [{ Name: "Marco Bellini", Address: "marco@icf.example", Role: "From", IsExternal: false }],
          LastActivityAt: "2026-12-27T12:00:00.000Z",
          Status: "Open",
          IsRead: false,
          IsStarred: false,
          NeedsReply: false,
          IsExternalAudience: false,
          HasSentMessage: false,
          MessageCount: 1,
          AttachmentCount: 3,
          MessagesPerHour: 1,
          MentionsCurrentUser: false,
          Tags: [],
          EntityLinks: [],
          IsHydrated: true,
          Messages: [
            {
              ID: "m-media-a1",
              ThreadID: "t-media-a1",
              MessageKind: "Original",
              Direction: "Inbound",
              SourceChannelKind: "Teams",
              SenderName: "Marco Bellini",
              SenderAddress: "marco@icf.example",
              Recipients: [],
              Subject: "ICF Media Pack",
              BodyPlainText: "Media pack",
              SentOrReceivedAt: "2026-12-27T12:00:00.000Z",
              IsExternalAudience: false,
              OutboxState: "Sent",
              Attachments: [
        {
          ID: 'hosted:hc-a1',
          FileName: 'teams-image-1.png',
          ContentType: 'image/png',
          SizeBytes: 68,
          AttachmentKind: 'HostedImage',
          SourceLabel: 'Teams',
        },
        {
          ID: 'att-aud-a1',
          FileName: 'briefing.wav',
          ContentType: 'audio/wav',
          SizeBytes: 1024,
        },
        {
          ID: 'att-vid-a1',
          FileName: 'walkthrough.mp4',
          ContentType: 'video/mp4',
          SizeBytes: 4096,
        },
      ],
            },
          ],
        },
      ];
      comp.Data = data;
      comp.Callbacks = {
        OnGetAttachmentThumbnail: async () => ({
          Success: true,
          Name: 'teams-image-1.png',
          ContentType: 'image/png',
          Base64Content: tinyPng,
          SizeBytes: 68,
        }),
        OnGetAttachmentContent: async (_msgId, attId) =>
          attId === 'att-vid-a1'
            ? { Success: true, Name: 'walkthrough.mp4', ContentType: 'video/mp4', Base64Content: btoa('ftypisom'), SizeBytes: 8 }
            : { Success: true, Name: 'briefing.wav', ContentType: 'audio/wav', Base64Content: btoa('RIFFWAVE'), SizeBytes: 8 },
      };
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      await vi.waitFor(() => {
        expect(root.querySelector('[data-testid="inbox-attachment-thumb-hosted:hc-a1"]')).not.toBeNull();
        expect(root.querySelector('[data-testid="inbox-audio-el-att-aud-a1"]')).not.toBeNull();
        expect(root.querySelector('[data-testid="inbox-video-el-att-vid-a1"]')).not.toBeNull();
      });

      root.querySelector<HTMLButtonElement>('[data-testid="inbox-media-expand-att-aud-a1"]')?.click();
      await vi.waitFor(() => {
        expect(root.querySelector('[data-testid="inbox-att-preview-audio"]')).not.toBeNull();
      });
    } finally {
      fixture.destroy();
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('fences previous user loader when Angular updates CurrentUserID before Callbacks on user switch', async () => {
    const now = new Date();
    const eventStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0, 0).toISOString();
    const eventEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 11, 0, 0, 0).toISOString();
    const userASource = {
      SourceID: 'acct-a::primary',
      AccountID: 'acct-a',
      CalendarID: 'primary',
      DisplayName: 'Work',
      AccountEmail: 'a@example.com',
      ProviderDriver: 'OutlookGraph',
      ProviderName: 'Microsoft Graph',
      ColorSlot: 'brand' as const,
      IsPrimary: true,
      CanEdit: true,
      Visible: true,
      BlocksAvailability: true,
      HealthStatus: 'Healthy' as const,
      Capabilities: {
        SupportsCalendarRead: true,
        SupportsCalendarWrite: true,
        SupportsFreeBusy: true,
        SupportsFindMeetingTimes: true,
        SupportsRSVP: true,
        SupportsRecurrence: true,
        SupportsOnlineMeetingCreation: true,
        OnlineMeetingProvider: 'teams' as const,
        SupportsMultipleCalendars: true,
        SupportsRoomResources: false,
        SupportsIncrementalSync: false,
      },
    };
    const userAEvent = {
      ID: 'acct-a::primary::secret-a',
      SourceID: 'acct-a::primary',
      AccountID: 'acct-a',
      CalendarID: 'primary',
      ExternalEventID: 'secret-a',
      Subject: 'User A Confidential',
      StartIso: eventStart,
      EndIso: eventEnd,
      IsAllDay: false,
      IsOrganizer: true,
      Attendees: [],
      IsCancelled: false,
      ShowAs: 'busy' as const,
      ResponseStatus: 'Accepted' as const,
      ColorSlot: 'brand' as const,
      ProviderLabel: 'Outlook',
    };
    const loaderA = vi.fn(async () => ({
      Success: true,
      Events: [userAEvent],
      Sources: [userASource],
      IncompleteSources: [],
    }));
    const loaderB = vi.fn(async () => ({
      Success: true,
      Events: [],
      Sources: [userASource],
      IncompleteSources: [],
    }));

    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, {
      imports: [MJInboxWorkspaceComponent],
      inputs: {
        Data: { ...buildTestData(), InitialView: 'calendar' },
        CurrentUserID: 'user-a',
        Callbacks: { OnLoadCalendarEvents: loaderA },
      },
    });
    try {
      const comp = fixture.componentInstance;
      const root = fixture.nativeElement as HTMLElement;
      await vi.waitFor(() => {
        expect(root.textContent).toContain('User A Confidential');
      });

      // Simulate Angular updating CurrentUserID BEFORE Callbacks in the same change detection pass!
      comp.CurrentUserID = 'user-b';
      comp.Callbacks = { OnLoadCalendarEvents: loaderB };
      fixture.detectChanges();

      await vi.waitFor(() => {
        expect(loaderB).toHaveBeenCalled();
        expect(root.textContent).not.toContain('User A Confidential');
      });

      // Switching Day -> Week must NOT resurrect User A's event from cache!
      root.querySelector<HTMLButtonElement>('[data-testid="cal-view-day-btn"]')?.click();
      root.querySelector<HTMLButtonElement>('[data-testid="cal-view-week-btn"]')?.click();
      await new Promise((r) => setTimeout(r, 20));
      expect(root.textContent).not.toContain('User A Confidential');
    } finally {
      fixture.destroy();
    }
  });
});
