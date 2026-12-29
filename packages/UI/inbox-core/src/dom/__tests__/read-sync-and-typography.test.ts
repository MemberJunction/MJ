// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboxThreadModel, InboxWorkspaceData } from '../../types/inbox-models.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolveFn) => {
    setTimeout(resolveFn, 0);
  });
}

function makeThread(id: string, overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: id,
    AccountID: 'acc-teams-icf',
    ChannelTypeID: 'ch-teams-icf',
    ChannelDisplayName: 'Microsoft Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'ICF Tasting Board',
    Snippet: 'Agenda posted for Friday review.',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@cheese-federation.org',
    Participants: [
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', IsExternal: false },
      { Name: 'Astrid Lindqvist', Address: 'astrid@cheese-federation.org', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-28T10:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 2,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 2,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: `${id}-m1`,
        ThreadID: id,
        Direction: 'Inbound',
        MessageKind: 'Original',
        AuthoredBy: 'External Sender',
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: 'ICF Tasting Board',
        BodyPlainText: 'Agenda posted for Friday review.',
        SentAt: '2026-12-28T10:00:00.000Z',
        IsRead: false,
        IsDraft: false,
        OutboxState: 'None',
      },
    ],
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    Accounts: [
      {
        ID: 'acc-teams-icf',
        ChannelTypeID: 'ch-teams-icf',
        ChannelTypeName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        DisplayLabel: 'Claire — Teams',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    ChannelTypes: [
      {
        ID: 'ch-teams-icf',
        Name: 'TeamsDelegatedChat',
        DisplayName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        AuthMode: 'OAuth2',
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
    Threads: threads,
    Rules: [],
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    AgentExtensions: [],
    SlotContributions: [],
    Governance: {
      EffectivePolicy: {
        AutoSend: 'AllowWithApproval',
        ExternalSend: 'AllowWithApproval',
        MaxAutoSendsPerHour: 10,
        UndoSendWindowSeconds: 0,
        TrustedAgentIDs: [],
        InternalDomains: ['cheese-federation.org'],
        AllowAgentReply: true,
        AllowAgentCompose: false,
        AllowExternalAgentReply: false,
        AllowExternalAgentCompose: false,
        AllowSharedSnapshotPromotion: true,
        RequireHumanApprovalForExternal: true,
        AllowAutoTriage: true,
      },
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Open-thread auto MarkRead & native UI typography', () => {
  it('optimistically marks an unread thread read when clicked and invokes OnThreadAction("MarkRead")', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveAction!: (ok: boolean) => void;
    const actionSpy = vi.fn(
      () =>
        new Promise<boolean>((resolveFn) => {
          resolveAction = resolveFn;
        }),
    );

    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([
        makeThread('thr-icf-1', { LastActivityAt: '2026-12-28T11:00:00.000Z', Subject: 'ICF Standards' }),
        makeThread('thr-icf-2', { LastActivityAt: '2026-12-28T10:00:00.000Z', Subject: 'ICF Tasting Board' }),
      ]),
      LayoutPrefs: { AutoMarkReadDelaySeconds: 0 },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    // Passive initial mount does NOT silently mark thread 1 read.
    expect(actionSpy).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-icf-1"]')?.dataset['unread']).toBe('true');

    // Clicking unread thread 2 optimistically clears unread immediately and invokes server MarkRead.
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-icf-2"]')!.click();
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-icf-2"]')?.dataset['unread']).toBe('false');
    expect(
      host.querySelector('[data-testid="inbox-thread-row-thr-icf-2"] [data-testid="inbox-thread-unread-pill"]'),
    ).toBeNull();

    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thr-icf-2', 'MarkRead');

    resolveAction(true);
    await flushMicrotasks();
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-icf-2"]')?.dataset['unread']).toBe('false');

    ctrl.Destroy();
  });

  it('rolls back optimistic MarkRead if server rejects and no newer read toggle superseded it', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const actionSpy = vi.fn(async () => false);
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([
        makeThread('thr-icf-1', { LastActivityAt: '2026-12-28T11:00:00.000Z' }),
        makeThread('thr-icf-2', { LastActivityAt: '2026-12-28T10:00:00.000Z', UnreadCount: 3 }),
      ]),
      LayoutPrefs: { AutoMarkReadDelaySeconds: 0 },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-icf-2"]')!.click();
    // Optimistically read right away.
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-icf-2"]')?.dataset['unread']).toBe('false');

    // After server returns false, unread badge & count roll back cleanly.
    await flushMicrotasks();
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-icf-2"]')?.dataset['unread']).toBe('true');
    expect(
      host.querySelector('[data-testid="inbox-thread-row-thr-icf-2"] [data-testid="inbox-thread-unread-pill"]')?.textContent,
    ).toBe('3');

    ctrl.Destroy();
  });

  it('defines crisp native UI typography on .mj-inbox-root without thin 200/300 headings or hardcoded hex colors', () => {
    const tokensCss = readFileSync(resolve(process.cwd(), 'styles/inbox-tokens.css'), 'utf8');
    const widgetsCss = readFileSync(resolve(process.cwd(), 'styles/inbox-widgets.css'), 'utf8');
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
    const tokensCssBody = stripComments(tokensCss);
    const widgetsCssBody = stripComments(widgetsCss);

    // Native system UI font stack (no geometric display font inheritance).
    expect(tokensCssBody).toContain(
      "--mj-inbox-font-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif;",
    );
    expect(tokensCssBody).not.toContain('--mj-inbox-font-sans: var(--mj-font-family)');

    // Crisp font rendering on .mj-inbox-root and unlayered heading weight/size shields.
    expect(widgetsCssBody).toContain('-webkit-font-smoothing: antialiased;');
    expect(widgetsCssBody).toContain('-moz-osx-font-smoothing: grayscale;');
    expect(widgetsCssBody).toContain('text-rendering: optimizeLegibility;');
    expect(widgetsCssBody).toContain('font-feature-settings: normal;');
    expect(widgetsCssBody).toMatch(/\.mj-inbox-root\s+\.mj-inbox-reader-subject\s*\{[^}]*font-weight:\s*600;/s);
    expect(widgetsCssBody).toMatch(/\.mj-inbox-root\s+\.mj-inbox-stream-title\s*\{[^}]*font-weight:\s*600;/s);
    expect(widgetsCssBody).toMatch(/\.mj-inbox-chat-bubble[^}]*font-weight:\s*400;/s);
    expect(widgetsCssBody).toMatch(/\.mj-inbox-chat-bubble[^}]*line-height:\s*1\.48;/s);
    expect(widgetsCssBody).toMatch(/\.mj-inbox-chat-time[^}]*font-variant-numeric:\s*tabular-nums;/s);

    // Zero thin 200 or 300 font-weights anywhere in inbox CSS declarations.
    expect(widgetsCssBody).not.toMatch(/font-weight:\s*(?:200|300)\b/);

    // Compact 16px-17px thread header sizing + Related Records heading shield (R1-M7).
    expect(widgetsCssBody).toMatch(/\.mj-inbox-root\s+\.mj-inbox-reader-subject\s*\{[^}]*font-size:\s*1\.0625rem;/s);
    expect(widgetsCssBody).toMatch(/\.mj-inbox-records-heading\s+h3/);

    // Expanded composer full-height flex fill for both Chat & Email + docked bottom actions footer.
    expect(widgetsCssBody).toMatch(
      /\.mj-inbox-reader-pane\[data-composer-expanded='true'\]\s+\.mj-inbox-chat-composer-row\s*\{[^}]*flex-direction:\s*column;[^}]*flex:\s*1\s+1\s+auto;/s,
    );
    expect(widgetsCssBody).toMatch(
      /\.mj-inbox-reader-pane\[data-composer-expanded='true'\]\s+\.mj-inbox-rich-editor\s+\.mj-he-surface\s*\{[^}]*flex:\s*1\s+1\s+auto;[^}]*max-height:\s*none;/s,
    );
    expect(widgetsCssBody).toMatch(
      /\.mj-inbox-reader-pane\[data-composer-expanded='true'\]\s+\.mj-inbox-chat-composer-actions\s*\{[^}]*justify-content:\s*flex-end;/s,
    );

    // Zero hardcoded hex colors in either stylesheet (100% semantic --mj-* tokens).
    expect(tokensCssBody).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(widgetsCssBody).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('keeps an unread thread pinned and selected when clicked in UnreadOnly filter even after UpdateData reflects IsRead=true', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const t1 = makeThread('thr-icf-1', { LastActivityAt: '2026-12-28T11:00:00.000Z', Subject: 'ICF Standards' });
    const t2 = makeThread('thr-icf-2', { LastActivityAt: '2026-12-28T10:00:00.000Z', Subject: 'ICF Tasting Board' });
    const baseData = makeWorkspaceData([t1, t2]);

    const ctrl = new MJInboxWorkspaceController({
      Data: baseData,
      LayoutPrefs: { AutoMarkReadDelaySeconds: 0 },
      Callbacks: { OnThreadAction: vi.fn(async () => true) },
    });
    ctrl.Mount(host);

    // Toggle UnreadOnly filter on.
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-icf-2"]')).not.toBeNull();

    // Click unread thread 2 -> optimistically marked read AND stays selected & pinned!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-icf-2"]')!.click();
    expect(ctrl.GetStreamState().SelectedThreadID).toBe('thr-icf-2');

    // Simulate host UpdateData propagating IsRead=true back into controller -> MUST NOT jump back to thr-icf-1!
    ctrl.UpdateData({
      ...baseData,
      Threads: [t1, { ...t2, IsRead: true, UnreadCount: 0 }],
    });
    expect(ctrl.GetStreamState().SelectedThreadID).toBe('thr-icf-2');
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-icf-2"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('expanded composer removes inline max-height cap on the rich editor surface so flex fill spans 100% height', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([makeThread('thr-icf-1')]),
    });
    ctrl.Mount(host);

    const expandBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-expand-btn"]');
    expect(expandBtn).not.toBeNull();
    expandBtn!.click();

    const readerPane = host.querySelector<HTMLElement>('.mj-inbox-reader-pane');
    expect(readerPane?.dataset['composerExpanded']).toBe('true');
    const surface = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]');
    expect(surface).not.toBeNull();
    // MaxHeight: null must NOT fall back to 18rem inline style!
    expect(surface!.style.maxHeight).toBe('');

    ctrl.Destroy();
  });
});
