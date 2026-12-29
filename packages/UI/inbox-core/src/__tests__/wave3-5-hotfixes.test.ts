/**
 * @vitest-environment jsdom
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../index.js';
import { MJInboxWorkspaceController } from '../dom/workspace.controller.js';

function makeChatThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-chat-icf-1',
    AccountID: 'acct-teams-1',
    ChannelTypeID: 'ch-teams-1',
    ChannelDisplayName: 'Microsoft Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Chat',
    SourceChannelKind: 'Teams',
    Subject: 'ICF Summit Planning',
    Snippet: 'Queued message preview',
    SenderName: 'Sofia Mendez',
    SenderAddress: 'sofia.mendez@icf.org',
    Participants: [
      { Name: 'Sofia Mendez', Address: 'sofia.mendez@icf.org', Role: 'To', IsExternal: false },
      { Name: 'Claire Dupont', Address: 'claire.dupont@icf.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-29T16:00:00.000Z',
    Status: 'Open',
    IsRead: true,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: true,
    MessageCount: 2,
    MessagesPerHour: 2,
    MentionsCurrentUser: false,
    Tags: [],
    PromotionState: 'None',
    EntityLinks: [],
    IsHydrated: true,
    Messages: [
      {
        ID: 'msg-chat-1',
        ThreadID: 'thr-chat-icf-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Sofia Mendez',
        SenderAddress: 'sofia.mendez@icf.org',
        Recipients: [{ Name: 'Claire Dupont', Address: 'claire.dupont@icf.org', Role: 'To', IsExternal: false }],
        Subject: 'ICF Summit Planning',
        BodyPlainText: 'Did we finalize the Geneva venue brief?',
        SentOrReceivedAt: '2026-12-29T15:58:00.000Z',
        IsExternalAudience: false,
        Attachments: [
          {
            ID: 'att-brief-1',
            FileName: 'ICF-Geneva-Venue-Brief.txt',
            ContentType: 'text/plain',
            SizeBytes: 64,
            ContentBase64: Buffer.from('Geneva Venue Brief — Main Plenary Hall confirmed for 320 guests.', 'utf8').toString('base64'),
          },
        ],
      },
      {
        ID: 'msg-chat-queued-2',
        ThreadID: 'thr-chat-icf-1',
        MessageKind: 'Reply',
        Direction: 'Outbound',
        SenderName: 'Claire Dupont',
        SenderAddress: 'claire.dupont@icf.org',
        Recipients: [{ Name: 'Sofia Mendez', Address: 'sofia.mendez@icf.org', Role: 'To', IsExternal: false }],
        Subject: 'ICF Summit Planning',
        BodyPlainText: 'Yes! Confirmed with the operations desk and uploaded the floorplan.',
        SentOrReceivedAt: '2026-12-29T16:00:00.000Z',
        IsExternalAudience: false,
        OutboxState: 'Queued',
      },
    ],
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
        ID: 'ch-teams-1',
        Name: 'Teams',
        DisplayName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
        Icon: 'fa-brands fa-microsoft',
        IsActive: true,
        Capabilities: {
          Shape: 'Chat',
          ConversationModel: 'chat-stream',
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
        ID: 'acct-teams-1',
        ChannelTypeID: 'ch-teams-1',
        ChannelTypeName: 'Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        DisplayLabel: 'Claire Teams',
        AddressOrHandle: 'claire.dupont@icf.org',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: threads,
    Rules: [],
    Governance: {
      EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: ['icf.org'] },
      LockedByTier: {},
      AppliedPolicyIDs: ['org-1'],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

describe('Inbox Wave 3.5 Hotfixes (Deliverables 3, 4, 5)', () => {
  const mountedHosts: HTMLElement[] = [];

  afterEach(() => {
    for (const h of mountedHosts) {
      h.remove();
    }
    mountedHosts.length = 0;
    vi.restoreAllMocks();
  });

  function mountHost(): HTMLElement {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);
    return host;
  }

  it('Deliverable 3: Document Preview Pane expands to 100% reading workspace width (hiding reader pane), shows Back to Split View, and Esc collapses back to split view before closing', () => {
    const host = mountHost();
    const thread = makeChatThread();
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire.dupont@icf.org',
    });
    ctrl.Mount(host);

    const att = thread.Messages[0]!.Attachments![0]!;
    ctrl.OpenAttachmentPreview(thread.Messages[0]!, att);

    const readerPane = host.querySelector<HTMLElement>('.mj-inbox-reader-pane')!;
    const previewHost = host.querySelector<HTMLElement>('.mj-inbox-att-preview-host')!;
    const expandBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-expand"]')!;

    // Initially open in side-by-side split view
    expect(previewHost.hidden).toBe(false);
    expect(previewHost.dataset['expanded']).toBe('false');
    expect(readerPane.hidden).toBe(false);
    expect(expandBtn.getAttribute('aria-pressed')).toBe('false');
    expect(expandBtn.textContent).toContain('Expand');

    // Click Expand -> takes over 100% of message reading workspace while keeping topbar + thread list visible
    expandBtn.click();
    const collapseBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-expand"]')!;
    expect(previewHost.hidden).toBe(false);
    expect(previewHost.dataset['expanded']).toBe('true');
    expect(previewHost.style.width).toBe('');
    expect(readerPane.hidden).toBe(true);
    expect(collapseBtn.getAttribute('aria-pressed')).toBe('true');
    expect(collapseBtn.textContent).toContain('Back to Split View');
    expect(host.querySelector('[data-testid="inbox-thread-list"]')).not.toBeNull();

    // First Esc -> snaps back to normal side-by-side split view (does NOT close the document)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(previewHost.hidden).toBe(false);
    expect(previewHost.dataset['expanded']).toBe('false');
    expect(readerPane.hidden).toBe(false);

    // Second Esc -> closes preview pane cleanly
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(previewHost.hidden).toBe(true);
    expect(readerPane.hidden).toBe(false);

    ctrl.Destroy();
  });

  it('Deliverable 4: Queued message status banner renders inline [Undo] button that cancels cleanly, and CSS enforces bottom-left toast + 960px left-aligned chat lane', async () => {
    const host = mountHost();
    const cancelSpy = vi.fn(async () => true);
    const thread = makeChatThread();
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire.dupont@icf.org',
      Callbacks: {
        OnCancelUndoOutbox: cancelSpy,
      },
    });
    ctrl.Mount(host);

    const inlineUndoBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-queued-undo-msg-chat-queued-2"]');
    expect(inlineUndoBtn).not.toBeNull();
    expect(inlineUndoBtn?.textContent).toBe('Undo');

    inlineUndoBtn!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelSpy).toHaveBeenCalledWith('msg-chat-queued-2');

    // Verify CSS contract: toast region anchored bottom-left (not bottom-right), chat stream capped at 960px left-aligned, full-width preview host rule present
    const cssPath = path.resolve(process.cwd(), 'styles/inbox-widgets.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/\.mj-inbox-toast-region\s*\{[^}]*left:\s*20px;[^}]*right:\s*auto;/s);
    expect(css).toMatch(/\.mj-inbox-chat-stream\s*\{[^}]*max-width:\s*960px;[^}]*margin-inline-start:\s*0;[^}]*margin-inline-end:\s*auto;/s);
    expect(css).toMatch(/\.mj-inbox-att-preview-host\[data-expanded='true'\]\s*\{[^}]*flex:\s*1 1 auto;[^}]*max-width:\s*none;/s);

    ctrl.Destroy();
  });

  it('Deliverable 5: Deep-link ?thread=<id> clears UnreadOnly if needed, waits for off-page thread hydration, and smoothly scrolls & highlights the target row', () => {
    const host = mountHost();
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    const initialThreads = [
      makeChatThread({ ID: 'thr-1', Subject: 'Thread 1', IsRead: false }),
      makeChatThread({ ID: 'thr-2', Subject: 'Thread 2', IsRead: true }),
    ];
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(initialThreads),
      CurrentUserAddress: 'claire.dupont@icf.org',
    });
    ctrl.Mount(host);

    // Enable UnreadOnly filter so read threads are hidden, then deep-link to an off-page read thread (thr-deep-99)
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-2"]')).toBeNull();

    scrollSpy.mockClear();
    ctrl.ApplyNavigationState({ SelectedThreadID: 'thr-deep-99' });
    expect(scrollSpy).not.toHaveBeenCalled();

    // Off-page thread arrives via FetchThreadByID -> UpdateData!
    const fetchedDeepLinkThread = makeChatThread({
      ID: 'thr-deep-99',
      Subject: 'Deep-Linked ICF Partnership Memo',
      IsRead: true,
    });
    ctrl.UpdateData(makeWorkspaceData([...initialThreads, fetchedDeepLinkThread]));

    const targetRow = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-deep-99"]');
    expect(targetRow).not.toBeNull();
    expect(targetRow?.getAttribute('aria-selected')).toBe('true');
    expect(targetRow?.dataset['deeplinkHighlight']).toBe('true');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });

    ctrl.Destroy();
  });
});
