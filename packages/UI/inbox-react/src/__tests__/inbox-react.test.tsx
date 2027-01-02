import { act, createRef } from 'react';
import { render, fireEvent, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  SANDBOXED_HTML_PREVIEW_CSP,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import {
  MJInboxAttachModal,
  MJInboxAttachmentPreviewModal,
  MJInboxChannelRegistryModal,
  MJInboxComposeModal,
  MJInboxComposer,
  MJInboxRulesModal,
  MJInboxThreadDetail,
  MJInboxThreadList,
  MJInboxWorkspace,
  type MJInboxAttachmentPreviewModalHandle,
  type MJInboxWorkspaceHandle,
} from '../index.js';

function makeData(): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
        ID: 'ch-1',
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
        ChannelTypeID: 'ch-1',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Work Mail',
        AddressOrHandle: 'user@acme.internal',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: [
      {
        ID: 't-1',
        AccountID: 'acct-1',
        ChannelTypeID: 'ch-1',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'Board Packet Review',
        Snippet: 'Please approve the final draft.',
        SenderName: 'Maya Chen',
        SenderAddress: 'maya@acme.internal',
        Participants: [{ Name: 'Maya Chen', Address: 'maya@acme.internal', Role: 'To', IsExternal: false }],
        LastActivityAt: '2026-12-25T09:00:00.000Z',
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
        PromotionState: 'None',
        EntityLinks: [],
        Messages: [
          {
            ID: 'm-1',
            ThreadID: 't-1',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Maya Chen',
            SenderAddress: 'maya@acme.internal',
            Recipients: [{ Name: 'User', Address: 'user@acme.internal', Role: 'To', IsExternal: false }],
            Subject: 'Board Packet Review',
            BodyPlainText: 'Please approve the final draft.',
            SentOrReceivedAt: '2026-12-25T09:00:00.000Z',
            IsExternalAudience: false,
          },
        ],
      },
    ],
    Rules: [],
    Governance: {
      EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: ['acme.internal'] },
      LockedByTier: { AllowExternalAutoSend: 'Organization' },
      AppliedPolicyIDs: ['org-1'],
    },
    PromotionSinks: [
      {
        ID: 's-1',
        Name: 'Core Snapshot',
        DisplayName: 'Core Inbox Snapshot',
        DriverClass: 'CoreInboxSnapshot',
        SupportsRedaction: true,
        SupportsWORM: false,
      },
    ],
    PromotionTargets: [
      { EntityID: 'e-1', EntityName: 'Members', RecordID: 'r-1', DisplayName: 'Maya Chen' },
    ],
    RecipientCandidates: [
      { ID: 'c-1', Name: 'Maya Chen', Address: 'maya@acme.internal', IsExternal: false },
    ],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

describe('@memberjunction/inbox-react (L1R wrappers over @memberjunction/inbox-core/dom)', () => {
  it('mounts MJInboxWorkspace with 0px empty agent slots and delegates Compose click', () => {
    const data = makeData();
    const { getByTestId } = render(<MJInboxWorkspace Data={data} />);

    expect(getByTestId('inbox-workspace-root')).toBeTruthy();
    expect(getByTestId('inbox-slot-top-banner').childElementCount).toBe(0);
    expect(getByTestId('inbox-slot-inline-thread').childElementCount).toBe(0);
    expect(getByTestId('inbox-slot-right-rail').childElementCount).toBe(0);

    fireEvent.click(getByTestId('inbox-compose-btn'));
    expect(getByTestId('inbox-compose-modal').dataset['open']).toBe('true');
  });

  it('mounts all 7 individual L1R wrappers cleanly over L1 DOM controllers', () => {
    const data = makeData();
    const selectSpy = vi.fn();

    const r1 = render(
      <MJInboxThreadList
        Threads={data.Threads}
        ActiveView="inbox"
        SelectedThreadID="t-1"
        UnreadOnly={false}
        Density="comfortable"
        OnAfterThreadSelect={selectSpy}
      />,
    );
    fireEvent.click(r1.getByTestId('inbox-thread-row-t-1'));
    expect(selectSpy).toHaveBeenCalledTimes(1);

    const r2 = render(<MJInboxThreadDetail Thread={data.Threads[0]!} />);
    expect(r2.getByTestId('inbox-thread-detail')).toBeTruthy();

    const r3 = render(<MJInboxComposer Thread={data.Threads[0]!} Governance={data.Governance} />);
    expect(r3.getByTestId('inbox-composer')).toBeTruthy();

    const r4 = render(
      <MJInboxComposeModal
        IsOpen={true}
        Accounts={data.Accounts}
        RecipientCandidates={data.RecipientCandidates}
        Governance={data.Governance}
      />,
    );
    expect(r4.getByTestId('inbox-compose-modal').dataset['open']).toBe('true');

    const r5 = render(
      <MJInboxAttachModal
        IsOpen={true}
        Thread={data.Threads[0]!}
        Sinks={data.PromotionSinks}
        Targets={data.PromotionTargets}
      />,
    );
    expect(r5.getByTestId('inbox-attach-modal').dataset['open']).toBe('true');

    const r6 = render(
      <MJInboxChannelRegistryModal
        IsOpen={true}
        ChannelTypes={data.ChannelTypes}
        Accounts={data.Accounts}
      />,
    );
    expect(r6.getByTestId('inbox-channel-registry-modal').dataset['open']).toBe('true');

    const r7 = render(
      <MJInboxRulesModal
        IsOpen={true}
        Mode="governance"
        Rules={data.Rules}
        Governance={data.Governance}
        TriagePromptOptions={data.TriagePromptOptions}
        DraftPromptOptions={data.DraftPromptOptions}
        Threads={data.Threads}
        ChannelTypes={data.ChannelTypes}
      />,
    );
    expect(r7.getByTestId('inbox-utility-modal-governance').dataset['open']).toBe('true');
  });

  it('forwards layout updates and accepts controlled changes without echoing them', () => {
    const data = makeData();
    const change = vi.fn();
    const { container, rerender } = render(
      <MJInboxWorkspace Data={data} LayoutPrefs={{ NavMode: 'slim', InspectorWidth: 333, Density: 'compact' }}
        OnLayoutChange={change} />,
    );
    const { getByTestId } = within(container);
    fireEvent.click(getByTestId('inbox-open-governance-btn'));
    fireEvent.click(getByTestId('inbox-settings-menu-preferences'));
    fireEvent.click(getByTestId('inbox-view-mode-timeline'));
    fireEvent.click(getByTestId('inbox-utility-close'));
    expect(container.querySelector('.mj-inbox-timeline')).toBeTruthy();
    fireEvent.click(getByTestId('inbox-collapse-inspector'));
    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
      NavMode: 'slim', InspectorWidth: 333, InspectorCollapsed: true, ThreadViewMode: 'timeline', Density: 'compact',
    }));
    rerender(<MJInboxWorkspace Data={data} LayoutPrefs={{ InspectorCollapsed: false, ThreadViewMode: 'classic' }}
      OnLayoutChange={change} />);
    expect(container.querySelector('.mj-inbox-classic')).toBeTruthy();
    expect(getByTestId('inbox-inspector').hidden).toBe(false);
    expect(change).toHaveBeenCalledTimes(2);
  });

  it('supports Wave 3.5 L1R parity: full-width preview expand/Esc collapse, inline Queued Undo, and deep-link scrollIntoView', () => {
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    const cancelSpy = vi.fn(async () => true);

    const data = makeData();
    data.Threads[0]!.Messages[0]!.Attachments = [
      {
        ID: 'att-react-1',
        FileName: 'icf-brief.txt',
        ContentType: 'text/plain',
        SizeBytes: 32,
        ContentBase64: Buffer.from('ICF React parity preview content', 'utf8').toString('base64'),
      },
    ];
    data.Threads[0]!.Messages.push({
      ID: 'm-queued-react',
      ThreadID: 't-1',
      MessageKind: 'Reply',
      Direction: 'Outbound',
      SenderName: 'User',
      SenderAddress: 'user@acme.internal',
      Recipients: [{ Name: 'Maya Chen', Address: 'maya@acme.internal', Role: 'To', IsExternal: false }],
      Subject: 'Re: Board Packet Review',
      BodyPlainText: 'Queued reply in React L1R',
      SentOrReceivedAt: '2026-12-25T09:05:00.000Z',
      IsExternalAudience: false,
      OutboxState: 'Queued',
    });
    data.InitialThreadID = 't-1';

    const { container, getByTestId } = render(
      <MJInboxWorkspace Data={data} Callbacks={{ OnCancelUndoOutbox: cancelSpy }} />,
    );

    // Deep-link initial thread auto-scrolled & highlighted
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });

    // Inline Queued [Undo] button cancels cleanly
    const inlineUndo = getByTestId('inbox-queued-undo-m-queued-react');
    fireEvent.click(inlineUndo);
    expect(cancelSpy).toHaveBeenCalledWith('m-queued-react');

    // Expand first message (older message in 2-message email thread) -> open attachment preview -> expand to full width -> Esc collapses back to split view
    const collapsedBar = container.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-m-1"]');
    if (collapsedBar) {
      fireEvent.click(collapsedBar);
    }
    const attCard = container.querySelector<HTMLButtonElement>('.mj-inbox-att-doc-card');
    expect(attCard).not.toBeNull();
    fireEvent.click(attCard!);
    const expandBtn = getByTestId('inbox-att-preview-expand');
    fireEvent.click(expandBtn);
    expect(container.querySelector<HTMLElement>('.mj-inbox-att-preview-host')?.dataset['expanded']).toBe('true');
    expect(container.querySelector<HTMLElement>('.mj-inbox-reader-pane')?.hidden).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector<HTMLElement>('.mj-inbox-att-preview-host')?.dataset['expanded']).toBe('false');
    expect(container.querySelector<HTMLElement>('.mj-inbox-reader-pane')?.hidden).toBe(false);
  });

  it('supports L1R React parity for sandboxed HTML & Markdown previews with Preview | Source toggle', () => {
    const modalRef = createRef<MJInboxAttachmentPreviewModalHandle>();
    const { container } = render(
      <MJInboxAttachmentPreviewModal ref={modalRef} IsOpen={false} Presentation="pane" />,
    );

    const htmlReport = '<!doctype html><html><head><style>h1{color:#1d4ed8;}</style></head><body><h1>ICF Audit Summary</h1><script>alert(1)</script></body></html>';
    modalRef.current!.OpenPreview({
      FileName: 'ICF Audit Summary.html',
      ContentType: 'text/html',
      SizeBytes: htmlReport.length,
      ContentBase64: Buffer.from(htmlReport, 'utf8').toString('base64'),
    });

    const frame = container.querySelector<HTMLIFrameElement>('[data-testid="inbox-att-preview-html-frame"]');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('sandbox')).toBe('');
    expect(frame?.srcdoc).toContain(SANDBOXED_HTML_PREVIEW_CSP);
    expect(frame?.srcdoc.toLowerCase()).not.toContain('<script');

    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-mode-source"]')!);
    expect(container.querySelector('[data-testid="inbox-att-preview-text"]')?.textContent).toBe(htmlReport);

    const mdReport = '# ICF Tasting Notes\n\n| Region | Score |\n| --- | ---: |\n| Savoie | 96 |';
    modalRef.current!.OpenPreview({
      FileName: 'ICF-Tasting-Notes.md',
      ContentType: 'text/markdown',
      SizeBytes: mdReport.length,
      ContentBase64: Buffer.from(mdReport, 'utf8').toString('base64'),
    });

    const mdArticle = container.querySelector<HTMLElement>('[data-testid="inbox-att-preview-markdown"]');
    expect(mdArticle?.querySelector('h1')?.textContent).toBe('ICF Tasting Notes');
    expect(mdArticle?.querySelector('table tbody td')?.textContent).toBe('Savoie');

    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-mode-source"]')!);
    expect(container.querySelector('[data-testid="inbox-att-preview-text"]')?.textContent).toBe(mdReport);
  });

  it('renders sleek paperclip badge strictly when AttachmentCount > 0 and supports built-in Attachments view in React L1R', () => {
    const data = makeData();
    const withAtt = {
      ...data.Threads[0]!,
      ID: 't-att-2',
      Subject: 'ICF Grant Audit Pack',
      AttachmentCount: 2,
    };
    const withoutAtt = {
      ...data.Threads[0]!,
      ID: 't-no-att',
      Subject: 'ICF Quick Check-In',
      AttachmentCount: 0,
      Messages: [
        {
          ...data.Threads[0]!.Messages[0]!,
          ID: 'm-no-att',
          ThreadID: 't-no-att',
          Attachments: [],
        },
      ],
    };
    data.Threads = [withAtt, withoutAtt];
    data.ViewCounts = {
      Inbox: 18,
      InboxUnread: 3,
      NeedsReply: 4,
      Starred: 2,
      Snoozed: 0,
      Archive: 9,
      Sent: 6,
      Attachments: 3,
    };

    const { container, getByTestId } = render(<MJInboxWorkspace Data={data} />);

    // Paperclip badge present with exact count on thread with attachments, strictly hidden on 0-attachment thread
    const badge = getByTestId('inbox-thread-attachment-badge-t-att-2');
    expect(badge.textContent?.trim()).toBe('2');
    expect(badge.querySelector('i.fa-paperclip')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-thread-attachment-badge-t-no-att"]')).toBeNull();

    // Expand More and verify left rail hides Archive/Sent/Attachments badges and 0-count badges (Snoozed)
    fireEvent.click(getByTestId('inbox-views-more-toggle'));
    const attachmentsNav = getByTestId('inbox-view-attachments');
    expect(attachmentsNav.querySelector('.mj-inbox-rail-count')).toBeNull();
    expect(getByTestId('inbox-view-archive').querySelector('.mj-inbox-rail-count')).toBeNull();
    expect(getByTestId('inbox-view-sent').querySelector('.mj-inbox-rail-count')).toBeNull();
    expect(getByTestId('inbox-view-snoozed').querySelector('.mj-inbox-rail-count')).toBeNull();
    expect(getByTestId('inbox-view-needsReply').querySelector('.mj-inbox-rail-count')?.textContent).toBe('4');
    expect(getByTestId('inbox-view-starred').querySelector('.mj-inbox-rail-count')?.textContent).toBe('2');

    // Switching to Attachments filters to attachment threads, keeps center list header count, and preserves Inbox unread badge (3) + tooltip
    fireEvent.click(attachmentsNav);
    expect(container.querySelector('[data-testid="inbox-thread-row-t-att-2"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-thread-row-t-no-att"]')).toBeNull();
    expect(container.querySelector('.mj-inbox-stream-count')?.textContent).toBe('1');
    const inboxNav = getByTestId('inbox-view-inbox');
    expect(inboxNav.title).toBe('3 unread · 18 total');
    expect(inboxNav.querySelector('.mj-inbox-rail-count')?.textContent).toBe('3');
  });

  it('renders optimistic subject + shimmer skeleton in MJInboxThreadDetail for uncached threads and hides it immediately when hydrated', () => {
    const data = makeData();
    const uncached = {
      ...data.Threads[0]!,
      ID: 't-uncached-react',
      Subject: 'ICF Cold-Chain Audit Briefing',
      Messages: [],
      IsHydrated: false,
    };
    const { container, rerender } = render(
      <MJInboxThreadDetail Thread={uncached} LoadingThread={true} />,
    );
    expect(container.querySelector('.mj-inbox-reader-subject')?.textContent).toBe('ICF Cold-Chain Audit Briefing');
    expect(container.querySelector('[data-testid="inbox-thread-loading-skeleton"]')).not.toBeNull();

    const hydrated = {
      ...data.Threads[0]!,
      ID: 't-uncached-react',
      Subject: 'ICF Cold-Chain Audit Briefing',
      IsHydrated: true,
    };
    rerender(<MJInboxThreadDetail Thread={hydrated} LoadingThread={false} />);
    expect(container.querySelector('[data-testid="inbox-thread-loading-skeleton"]')).toBeNull();
  });

  it('supports L1R React parity: Compose From account selector dynamic fields, smart recipient autocomplete, outbound attachments, and zero duplicate floating queued toast', async () => {
    const data = makeData();
    data.ChannelTypes[0]!.Capabilities = {
      ...data.ChannelTypes[0]!.Capabilities,
      SupportsOutboundAttachments: true,
      MaxAttachmentSizeBytes: 10 * 1024 * 1024,
      MaxAttachmentCount: 5,
    };
    data.ChannelTypes.push({
      ID: 'ch-collab',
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
    });
    data.Accounts.push({
      ID: 'acct-collab',
      ChannelTypeID: 'ch-collab',
      ChannelTypeName: 'MJ Collaboration',
      DriverClass: 'MJCollaboration',
      Category: 'FirstParty',
      DisplayLabel: 'ICF Collaboration Chat',
      AddressOrHandle: 'claire@icf.example',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
    });

    const searchSpy = vi.fn(async () => [
      {
        ID: 'cand-icf-1',
        Name: 'Henri Delacroix',
        Address: 'henri.delacroix@icf.example',
        Organization: 'ICF Cellar',
        IsExternal: false,
        Source: 'Recent' as const,
        Frequency: 7,
      },
    ]);
    const sendReplySpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 't-1',
      MessageID: 'm-queued-no-toast',
      OutboxState: 'Queued' as const,
      OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
    }));

    const cancelSpy = vi.fn(async () => true);

    const { container, getByTestId } = render(
      <MJInboxWorkspace
        Data={data}
        LayoutPrefs={{ AlwaysShowEmailComposer: true }}
        Callbacks={{
          OnSearchRecipients: searchSpy,
          OnSendReply: sendReplySpy,
          OnCancelUndoOutbox: cancelSpy,
        }}
      />,
    );

    // 1. Compose modal From selector adapts dynamically by provider capabilities
    fireEvent.click(getByTestId('inbox-compose-btn'));
    expect(container.querySelector('[data-testid="inbox-compose-attach-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-compose-subject"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-compose-cc-bcc-row"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-compose-provider-mode"]')?.textContent).toBe('Email');

    // Smart autocomplete with Recent pill + Enter selection
    const toInput = getByTestId('inbox-compose-to-input') as HTMLInputElement;
    fireEvent.input(toInput, { target: { value: 'henri' } });
    await vi.waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith('henri', 'acct-1');
      expect(container.querySelector('.mj-inbox-suggest-source')?.textContent).toBe('Recent');
    });
    fireEvent.keyDown(toInput, { key: 'Enter' });
    expect(container.querySelector('[data-testid="inbox-compose-chip-to-henri.delacroix@icf.example"]')).not.toBeNull();

    // Switching From selector to chat-stream account hides Cc/Bcc, Subject, Attach button, and updates mode pill to Chat
    const acctSelect = getByTestId('inbox-compose-account-select') as HTMLSelectElement;
    fireEvent.change(acctSelect, { target: { value: 'acct-collab' } });
    expect(container.querySelector('[data-testid="inbox-compose-provider-mode"]')?.textContent).toBe('Chat');
    expect(container.querySelector('[data-testid="inbox-compose-cc-bcc-row"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-compose-subject"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-compose-attach-btn"]')).toBeNull();
    fireEvent.click(getByTestId('inbox-compose-cancel-btn'));

    // 2. Thread reply composer exposes Attach button and sending queues inline card WITHOUT duplicate floating queued toast
    expect(container.querySelector('[data-testid="inbox-composer-attach-btn"]')).not.toBeNull();
    const replyArea = getByTestId('inbox-composer-textarea') as HTMLTextAreaElement;
    fireEvent.input(replyArea, { target: { value: 'ICF reply with clean inline Undo only.' } });
    fireEvent.click(getByTestId('inbox-composer-send-btn'));
    await vi.waitFor(() => {
      expect(sendReplySpy).toHaveBeenCalledTimes(1);
    });
    expect(container.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-queued-undo-m-queued-no-toast"]')).not.toBeNull();
  });

  it('supports Wave 4 multi-select bulk bar, right-click bulk menu, and collapsed Aa formatting toolbar with L1R imperative handle', async () => {
    const data = makeData();
    const secondThread = {
      ...data.Threads[0]!,
      ID: 't-2',
      Subject: 'ICF Teams Cellar Sync',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation' as const,
      SourceChannelKind: 'Teams' as const,
      LastActivityAt: '2026-12-27T11:00:00.000Z',
    };
    data.Threads = [data.Threads[0]!, secondThread];

    const actionSpy = vi.fn(async () => true);
    const wsRef = createRef<MJInboxWorkspaceHandle>();

    const { container, getByTestId } = render(
      <MJInboxWorkspace
        ref={wsRef}
        Data={data}
        LayoutPrefs={{ AlwaysShowEmailComposer: true }}
        Callbacks={{ OnThreadAction: actionSpy }}
      />,
    );

    // Formatting toolbar hidden by default in inline reply; Aa toggle reveals it
    const replyToolbar = container.querySelector<HTMLElement>('.mj-he-toolbar[role="toolbar"]')!;
    const replyToggle = getByTestId('inbox-composer-format-toggle');
    expect(replyToolbar.hidden).toBe(true);
    expect(replyToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(replyToggle);
    expect(replyToolbar.hidden).toBe(false);
    expect(replyToggle.getAttribute('aria-expanded')).toBe('true');

    // Multi-select both mixed threads via checkboxes
    fireEvent.click(getByTestId('inbox-thread-select-checkbox-t-1'));
    fireEvent.click(getByTestId('inbox-thread-select-checkbox-t-2'));
    expect(wsRef.current?.GetMultiSelectedThreadIDs()).toEqual(['t-1', 't-2']);
    expect(getByTestId('inbox-bulk-count').textContent).toBe('2 selected');

    // Right-click inside selection opens bulk context menu with badge
    fireEvent.contextMenu(getByTestId('inbox-thread-row-t-1'), { clientX: 100, clientY: 140 });
    expect(getByTestId('inbox-ctx-bulk-header').textContent).toContain('2 threads selected');
    fireEvent.click(getByTestId('inbox-ctx-bulk-star'));
    await vi.waitFor(() => {
      expect(actionSpy).toHaveBeenCalledTimes(2);
    });

    // Clear selection via imperative L1R handle
    wsRef.current?.ClearMultiSelection();
    expect(wsRef.current?.GetMultiSelectedThreadIDs()).toEqual([]);
  });

  it('renders real image thumbnails, inline video & audio player tiles, speed toggle, and Preview Pane expand in React L1R', async () => {
    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const data = makeData();
    data.Threads[0]!.Messages[0]!.Attachments = [
      {
        ID: 'hosted:hc-r1',
        FileName: 'teams-image-1.png',
        ContentType: 'image/png',
        SizeBytes: 68,
        AttachmentKind: 'HostedImage',
        SourceLabel: 'Teams',
      },
      {
        ID: 'att-vid-r1',
        FileName: 'cellar-demo.mp4',
        ContentType: 'video/mp4',
        SizeBytes: 4096,
      },
      {
        ID: 'att-aud-r1',
        FileName: 'tasting-voice.mp3',
        ContentType: 'audio/mpeg',
        SizeBytes: 2048,
      },
    ];

    const thumbSpy = vi.fn(async () => ({
      Success: true,
      Name: 'teams-image-1.png',
      ContentType: 'image/png',
      Base64Content: tinyPng,
      SizeBytes: 68,
    }));
    const contentSpy = vi.fn(async (_msgId: string, attId: string) => {
      if (attId === 'att-vid-r1') {
        return { Success: true, Name: 'cellar-demo.mp4', ContentType: 'video/mp4', Base64Content: btoa('ftypisom'), SizeBytes: 8 };
      }
      if (attId === 'att-aud-r1') {
        return { Success: true, Name: 'tasting-voice.mp3', ContentType: 'audio/mpeg', Base64Content: btoa('ID3demo'), SizeBytes: 7 };
      }
      return { Success: true, Name: 'teams-image-1.png', ContentType: 'image/png', Base64Content: tinyPng, SizeBytes: 68 };
    });

    const { getByTestId } = render(
      <MJInboxWorkspace
        Data={data}
        Callbacks={{
          OnGetAttachmentThumbnail: thumbSpy,
          OnGetAttachmentContent: contentSpy,
        }}
      />,
    );

    await vi.waitFor(() => {
      expect(getByTestId('inbox-attachment-thumb-hosted:hc-r1')).toBeTruthy();
      expect(getByTestId('inbox-video-el-att-vid-r1')).toBeTruthy();
      expect(getByTestId('inbox-audio-el-att-aud-r1')).toBeTruthy();
    });

    const speedBtn = getByTestId('inbox-audio-speed-att-aud-r1');
    expect(speedBtn.textContent).toBe('1x');
    fireEvent.click(speedBtn);
    expect(speedBtn.textContent).toBe('1.5x');

    fireEvent.click(getByTestId('inbox-media-expand-att-vid-r1'));
    await vi.waitFor(() => {
      expect(getByTestId('inbox-att-preview-video')).toBeTruthy();
    });
  });

  it('renders unified single-row 3-tab switcher (Inbox | Calendar | Scheduling) and mounts SchedulingContent below topbar', () => {
    const data = makeData();
    const onSchedChange = vi.fn();

    const { getByTestId, queryByTestId, rerender } = render(
      <MJInboxWorkspace
        Data={data}
        ShowSchedulingTab={true}
        SchedulingActive={false}
        OnSchedulingActiveChange={onSchedChange}
        Callbacks={{
          OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
        }}
        SchedulingContent={<div data-testid="react-scheduling-body">Unified Scheduling View</div>}
      />,
    );

    expect(getByTestId('inbox-workspace-switcher')).toBeTruthy();
    expect(getByTestId('inbox-mode-inbox-btn').getAttribute('aria-pressed')).toBe('true');
    expect(getByTestId('inbox-mode-calendar-btn').getAttribute('aria-pressed')).toBe('false');
    expect(getByTestId('inbox-mode-scheduling-btn').getAttribute('aria-pressed')).toBe('false');
    expect(queryByTestId('react-scheduling-body')).toBeNull();

    fireEvent.click(getByTestId('inbox-mode-scheduling-btn'));
    expect(onSchedChange).toHaveBeenCalledWith(true);

    rerender(
      <MJInboxWorkspace
        Data={data}
        ShowSchedulingTab={true}
        SchedulingActive={true}
        OnSchedulingActiveChange={onSchedChange}
        Callbacks={{
          OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
        }}
        SchedulingContent={<div data-testid="react-scheduling-body">Unified Scheduling View</div>}
      />,
    );

    expect(getByTestId('inbox-mode-scheduling-btn').getAttribute('aria-pressed')).toBe('true');
    expect(getByTestId('react-scheduling-body').textContent).toBe('Unified Scheduling View');

    fireEvent.click(getByTestId('inbox-mode-calendar-btn'));
    expect(onSchedChange).toHaveBeenCalledWith(false, 'calendar');
  });

  it('supports uncontrolled/imperative Scheduling sync (Astra M2) and suppresses stale Inbox ViewStateChanged when Data and SchedulingActive change together (Astra M3)', () => {
    const emptyLoadingData: InboxWorkspaceData = { ...makeData(), Threads: [], IsLoading: true };
    const loadedData: InboxWorkspaceData = { ...makeData(), IsLoading: false };
    const onViewStateChanged = vi.fn();

    // Astra M3: rerendering loading -> loaded data + SchedulingActive=true together must NOT emit Inbox ViewStateChanged!
    const { rerender, unmount } = render(
      <MJInboxWorkspace
        Data={emptyLoadingData}
        ShowSchedulingTab={true}
        SchedulingActive={false}
        Callbacks={{ OnViewStateChanged: onViewStateChanged }}
        SchedulingContent={<div data-testid="sched-m3">Scheduling M3</div>}
      />,
    );
    onViewStateChanged.mockClear();
    rerender(
      <MJInboxWorkspace
        Data={loadedData}
        ShowSchedulingTab={true}
        SchedulingActive={true}
        Callbacks={{ OnViewStateChanged: onViewStateChanged }}
        SchedulingContent={<div data-testid="sched-m3">Scheduling M3</div>}
      />,
    );
    expect(onViewStateChanged).not.toHaveBeenCalled();
    unmount();

    // Astra M2: uncontrolled React wrapper keeps SchedulingContent synced on both click and imperative UpdateSchedulingActive
    const ref = createRef<MJInboxWorkspaceHandle>();
    const view = render(
      <MJInboxWorkspace
        ref={ref}
        Data={loadedData}
        ShowSchedulingTab={true}
        SchedulingContent={<div data-testid="sched-m2">Uncontrolled Scheduling</div>}
      />,
    );
    expect(view.queryByTestId('sched-m2')).toBeNull();
    fireEvent.click(view.getByTestId('inbox-mode-scheduling-btn'));
    expect(view.getByTestId('sched-m2').textContent).toBe('Uncontrolled Scheduling');
    expect(ref.current?.GetSchedulingActive()).toBe(true);

    fireEvent.click(view.getByTestId('inbox-mode-inbox-btn'));
    expect(view.queryByTestId('sched-m2')).toBeNull();
    expect(ref.current?.GetSchedulingActive()).toBe(false);
    view.unmount();

    // Astra M2b & R3-M1/M2: controlled SchedulingActive stays authoritative on clicks, imperative calls, and declined exits
    const declinedRef = createRef<MJInboxWorkspaceHandle>();
    const onViewChangedDeclined = vi.fn();
    const declined = render(
      <MJInboxWorkspace
        ref={declinedRef}
        Data={loadedData}
        ShowSchedulingTab={true}
        SchedulingActive={false}
        Callbacks={{
          OnViewStateChanged: onViewChangedDeclined,
          OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
        }}
        OnSchedulingActiveChange={() => {
          // Intentionally decline by keeping SchedulingActive={false}
        }}
        SchedulingContent={<div data-testid="sched-m2b">Declined</div>}
      />,
    );
    fireEvent.click(declined.getByTestId('inbox-mode-scheduling-btn'));
    expect(declinedRef.current?.GetSchedulingActive()).toBe(false);
    expect(declined.queryByTestId('sched-m2b')).toBeNull();
    expect(declined.getByTestId('inbox-mode-inbox-btn').getAttribute('aria-pressed')).toBe('true');

    // Imperative UpdateSchedulingActive(true) must also respect controlled SchedulingActive={false} (Astra R3-M1, R4-L1)
    act(() => {
      declinedRef.current?.UpdateSchedulingActive(true);
    });
    expect(declinedRef.current?.GetSchedulingActive()).toBe(false);

    // Declined Calendar exit while controlled SchedulingActive={true} must NOT emit Calendar view change (Astra R3-M2)
    declined.rerender(
      <MJInboxWorkspace
        ref={declinedRef}
        Data={loadedData}
        ShowSchedulingTab={true}
        SchedulingActive={true}
        Callbacks={{
          OnViewStateChanged: onViewChangedDeclined,
          OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
        }}
        OnSchedulingActiveChange={() => {
          // Intentionally decline exit by keeping SchedulingActive={true}
        }}
        SchedulingContent={<div data-testid="sched-m2b">Active Scheduling</div>}
      />,
    );
    onViewChangedDeclined.mockClear();
    fireEvent.click(declined.getByTestId('inbox-mode-calendar-btn'));
    expect(declinedRef.current?.GetSchedulingActive()).toBe(true);
    expect(onViewChangedDeclined).not.toHaveBeenCalled();

    // Delayed controlled acceptance after forced sync tick still completes transition to Calendar (Astra R4-M1)
    declined.rerender(
      <MJInboxWorkspace
        ref={declinedRef}
        Data={loadedData}
        ShowSchedulingTab={true}
        SchedulingActive={false}
        Callbacks={{
          OnViewStateChanged: onViewChangedDeclined,
          OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
        }}
        OnSchedulingActiveChange={() => {}}
        SchedulingContent={<div data-testid="sched-m2b">Active Scheduling</div>}
      />,
    );
    expect(declinedRef.current?.GetSchedulingActive()).toBe(false);
    expect(declined.getByTestId('inbox-mode-calendar-btn').getAttribute('aria-pressed')).toBe('true');

    // Hiding ShowSchedulingTab while Scheduling is active cleanly exits Scheduling (Astra R3-M3)
    declined.rerender(
      <MJInboxWorkspace
        ref={declinedRef}
        Data={loadedData}
        ShowSchedulingTab={false}
        SchedulingActive={true}
        Callbacks={{
          OnViewStateChanged: onViewChangedDeclined,
          OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }),
        }}
        SchedulingContent={<div data-testid="sched-m2b">Should Hide</div>}
      />,
    );
    expect(declinedRef.current?.GetSchedulingActive()).toBe(false);
    expect(declined.queryByTestId('sched-m2b')).toBeNull();
    declined.unmount();

    // Astra M10: explicit ShowSchedulingTab={false} hides Scheduling button even when SchedulingContent/callback are supplied
    const hidden = render(
      <MJInboxWorkspace
        Data={loadedData}
        ShowSchedulingTab={false}
        SchedulingActive={false}
        OnSchedulingActiveChange={vi.fn()}
        Callbacks={{ OnLoadCalendarEvents: async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }) }}
        SchedulingContent={<div>Hidden</div>}
      />,
    );
    expect(hidden.queryByTestId('inbox-mode-scheduling-btn')).toBeNull();
    hidden.unmount();

    // Astra R5-L1: imperative UpdateSchedulingActive(true) without Scheduling props still syncs wrapper layout back on exit
    const impRef = createRef<MJInboxWorkspaceHandle>();
    const imp = render(<MJInboxWorkspace ref={impRef} Data={loadedData} />);
    const l1Host = imp.container.querySelector('[data-testid="mj-inbox-react-workspace"] > div') as HTMLElement;
    act(() => {
      impRef.current?.UpdateSchedulingActive(true);
    });
    expect(impRef.current?.GetSchedulingActive()).toBe(true);
    expect(l1Host.style.height).toBe('auto');
    fireEvent.click(imp.getByTestId('inbox-mode-inbox-btn'));
    expect(impRef.current?.GetSchedulingActive()).toBe(false);
    expect(l1Host.style.height).toBe('100%');
    imp.unmount();
  });
});
