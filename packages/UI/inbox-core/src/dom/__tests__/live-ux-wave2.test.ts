// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApplyLayoutPrefsToInboxUserSettings,
  BuildComposeSubmission,
  BuildReplySubmission,
  CreateNewComposeDraft,
  CreateThreadReplyDraft,
  InboxUserSettingsToLayoutPrefs,
  NormalizeInboxLayoutPrefs,
  NormalizeOutboundInboxHtml,
  ParseInboxUserSettings,
  RenderInboxMarkdownToSafeHtml,
  SerializeInboxUserSettings,
  TrimTrailingEmptyHtmlSpacers,
  ValidateComposerDraft,
} from '../../index.js';
import type {
  InboxAccountModel,
  InboxChannelTypeModel,
  InboxEffectiveGovernanceState,
  InboxMessageModel,
  InboxThreadModel,
  InboxWorkspaceData,
} from '../../types/inbox-models.js';
import { EstimateSandboxedHtmlHeightPx, PrepareSandboxedEmailHtml } from '../dom-helpers.js';
import { TryApplyInlineMarkdownShortcut } from '../inline-markdown-shortcuts.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const ICF_GOV: InboxEffectiveGovernanceState = {
  EffectivePolicy: {
    AllowExternalAutoSend: false,
    AllowInternalAutoSend: false,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: false,
    RequireExternalSendConfirm: false,
    MaxAutoSendsPerHour: 10,
    UndoWindowSeconds: 5,
    ReadDwellMs: 600,
    BusyChatCollapseThreshold: 8,
    BodyRetentionDays: 30,
    EnableAITriage: true,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    DefaultEntityLinkPromptID: null,
    InternalDomains: ['cheese-federation.org'],
  },
  LockedByTier: {},
  AppliedPolicyIDs: [],
  UserPolicyID: null,
};

const OUTLOOK_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-outlook',
  Name: 'OutlookGraph',
  DisplayName: 'Outlook',
  DriverClass: 'OutlookGraph',
  Category: 'FirstParty',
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
    SupportsReactions: false,
  },
};

const TEAMS_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-teams',
  Name: 'TeamsDelegatedChat',
  DisplayName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  Category: 'FirstParty',
  Icon: 'fa-solid fa-comments',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'Bidirectional',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: true,
  },
};

const OUTLOOK_ACCOUNT: InboxAccountModel = {
  ID: 'acct-icf-outlook',
  ChannelTypeID: 'ch-outlook',
  ChannelTypeName: 'Outlook',
  DriverClass: 'OutlookGraph',
  DisplayLabel: 'Claire Dubois',
  AddressOrHandle: 'claire@cheese-federation.org',
  Scope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  SyncLookbackDays: 30,
  MaxSyncLookbackDays: 90,
};

const TEAMS_ACCOUNT: InboxAccountModel = {
  ID: 'acct-icf-teams',
  ChannelTypeID: 'ch-teams',
  ChannelTypeName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  DisplayLabel: 'Claire Teams',
  AddressOrHandle: 'claire@cheese-federation.org',
  Scope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  SyncLookbackDays: 30,
  MaxSyncLookbackDays: 90,
};

function makeThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  const id = overrides.ID ?? 'thr-icf-1';
  const defaultMsg: InboxMessageModel = {
    ID: `${id}-msg-1`,
    ThreadID: id,
    MessageKind: 'Original',
    Direction: 'Inbound',
    SourceChannelKind: 'Email',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Recipients: [
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    Subject: 'ICF Cave Aging Spec',
    BodyPlainText: 'Please review the attached PDF spec.',
    BodyHTML: '<p>Please review the attached PDF spec.</p>',
    SentAt: '2026-12-28T14:00:00.000Z',
    OutboxState: 'Sent',
    Attachments: [
      {
        ID: 'att-icf-pdf-1',
        FileName: 'ICF-Cave-Aging-Spec-2026.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 902_144,
        AttachmentKind: 'File',
      },
    ],
  };
  return {
    ID: id,
    AccountID: OUTLOOK_ACCOUNT.ID,
    ChannelTypeID: OUTLOOK_CHANNEL.ID,
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: 'ICF Cave Aging Spec',
    Snippet: 'Please review the attached PDF spec.',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Participants: [
      { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', Role: 'From', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-28T14:00:00.000Z',
    IsRead: false,
    UnreadCount: 1,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Status: 'Open',
    Tags: [],
    Messages: [defaultMsg],
    EntityLinks: [],
    IsHydrated: true,
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    Accounts: [OUTLOOK_ACCOUNT, TEAMS_ACCOUNT],
    ChannelTypes: [OUTLOOK_CHANNEL, TEAMS_CHANNEL],
    Threads: threads,
    Rules: [],
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    Governance: ICF_GOV,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

describe('Inbox Live UX Wave 2 (Items 1, 2B, 3, 5, 6, 7)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  describe('Item 1: Inline Markdown typing shortcuts & outbound HTML normalization', () => {
    it('converts `code`, ```fenced```, **bold**, and *italic* at caret while skipping inside <code> and non-misfiring on **bold*', () => {
      const editor = document.createElement('div');
      editor.contentEditable = 'true';
      document.body.appendChild(editor);

      const placeCaretAtEnd = (textNode: Text): void => {
        const range = document.createRange();
        range.setStart(textNode, textNode.data.length);
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      };

      // Inline backtick code
      editor.textContent = 'Run `mj codegen`';
      placeCaretAtEnd(editor.firstChild as Text);
      expect(TryApplyInlineMarkdownShortcut(document, editor)).toBe(true);
      expect(editor.querySelector('code')?.textContent).toBe('mj codegen');

      // Does not re-trigger inside existing <code>
      const codeText = editor.querySelector('code')!.firstChild as Text;
      codeText.data = '`nested`';
      placeCaretAtEnd(codeText);
      expect(TryApplyInlineMarkdownShortcut(document, editor)).toBe(false);

      // Fenced code block
      editor.textContent = '```pnpm test```';
      placeCaretAtEnd(editor.firstChild as Text);
      expect(TryApplyInlineMarkdownShortcut(document, editor)).toBe(true);
      expect(editor.querySelector('pre > code')?.textContent).toBe('pnpm test');

      // Bold (**text**)
      editor.textContent = 'Confirm **Friday**';
      placeCaretAtEnd(editor.firstChild as Text);
      expect(TryApplyInlineMarkdownShortcut(document, editor)).toBe(true);
      expect(editor.querySelector('strong')?.textContent).toBe('Friday');

      // Partial bold (**text*) must NOT misfire as italic
      editor.textContent = '**still typing*';
      placeCaretAtEnd(editor.firstChild as Text);
      expect(TryApplyInlineMarkdownShortcut(document, editor)).toBe(false);
      expect(editor.querySelector('em')).toBeNull();

      // Italic (*text*)
      editor.textContent = 'Please *check*';
      placeCaretAtEnd(editor.firstChild as Text);
      expect(TryApplyInlineMarkdownShortcut(document, editor)).toBe(true);
      expect(editor.querySelector('em')?.textContent).toBe('check');
    });

    it('normalizes remaining literal backticks and fenced code blocks on outbound reply & compose HTML without touching existing <code> or attributes', () => {
      const normalized = NormalizeOutboundInboxHtml(
        '<p>Use `SyncLookbackDays` or ```const cap = 90;``` and keep <a href="https://cheese-federation.org/?q=`raw`">link</a> plus <code>already_code</code></p>',
      );
      expect(normalized).toContain('<code>SyncLookbackDays</code>');
      expect(normalized).toContain('<pre><code>const cap = 90;</code></pre>');
      expect(normalized).toContain('href="https://cheese-federation.org/?q=`raw`"');
      expect(normalized).toContain('<code>already_code</code>');

      const md = RenderInboxMarkdownToSafeHtml('Hello `world`\n```ts\nconst x = 1;\n```');
      expect(md).toContain('<code>world</code>');
      expect(md).toContain('<pre><code>const x = 1;</code></pre>');

      const replyDraft = {
        ...CreateThreadReplyDraft(makeThread(), 'reply', 'claire@cheese-federation.org'),
        BodyPlainText: 'Run `mj migrate` now',
        BodyHTML: '<p>Run `mj migrate` now</p>',
      };
      const replyValidation = ValidateComposerDraft(replyDraft, ICF_GOV);
      const reply = BuildReplySubmission(replyDraft, replyValidation);
      expect(reply.BodyHTML).toContain('<code>mj migrate</code>');
      expect(reply.BodyHTML).not.toContain('`mj migrate`');

      const composeDraft = {
        ...CreateNewComposeDraft(OUTLOOK_ACCOUNT.ID),
        Subject: 'ICF Release',
        To: [{ Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', Role: 'To' as const, IsExternal: false }],
        BodyPlainText: 'Execute ```pnpm test```',
        BodyHTML: '<p>Execute ```pnpm test```</p>',
      };
      const composeValidation = ValidateComposerDraft(composeDraft, ICF_GOV);
      const compose = BuildComposeSubmission(composeDraft, composeValidation);
      expect(compose.BodyHTML).toContain('<pre><code>pnpm test</code></pre>');

      // L3: Quoted third-party <blockquote> text is never rewritten by outbound backtick normalization
      const quoted = NormalizeOutboundInboxHtml(
        '<p>My reply uses `mj sync`</p><blockquote><p>Their quote has `raw_backticks`</p></blockquote>',
      );
      expect(quoted).toContain('<code>mj sync</code>');
      expect(quoted).toContain('<blockquote><p>Their quote has `raw_backticks`</p></blockquote>');

      // H1: Adversarial 40,000 unclosed <p> tags after ``` completes in strictly linear time (< 100ms, zero ReDoS)
      const hostileUnclosedP = '```' + '<p>'.repeat(40_000);
      const t0 = performance.now();
      NormalizeOutboundInboxHtml(hostileUnclosedP);
      expect(performance.now() - t0).toBeLessThan(150);
    });
  });

  describe('Item 2B & Item 3: Tight Outlook HTML email height & compact queued card styles', () => {
    it('strips trailing Outlook empty spacers and ignores blocked/1x1 images and empty wrapper tables when estimating email height', () => {
      const outlookHtmlWithBloat = [
        '<html><head><style>.MsoNormal{margin:0;}</style></head><body>',
        '<table><tr><td><p class="MsoNormal">Hi Claire,</p></td></tr>',
        '<tr><td><p class="MsoNormal">Attached is the 881 KB ICF Cave Aging PDF.</p></td></tr>',
        '<tr><td><img src="https://tracker.partner-dairy.test/pixel.gif" width="1" height="1" /></td></tr>',
        '<tr><td><img src="https://cdn.partner-dairy.test/logo.png" width="240" height="80" /></td></tr>',
        '</table>',
        '<p class="MsoNormal">&nbsp;</p>',
        '<p class="MsoNormal"><br></p>',
        '<div><span>&nbsp;</span></div>',
        '<p class="MsoNormal">&nbsp;</p>',
        '</body></html>',
      ].join('\n');

      const trimmed = TrimTrailingEmptyHtmlSpacers(outlookHtmlWithBloat);
      expect(trimmed).not.toMatch(/<div><span>&nbsp;<\/span><\/div>/);

      const prepared = PrepareSandboxedEmailHtml(outlookHtmlWithBloat, { AllowExternalImages: false });
      expect(prepared.BlockedExternalImageCount).toBe(2);
      const compactHeight = EstimateSandboxedHtmlHeightPx(prepared.Html);
      // Previously this inflated to 400-550px+ from blocked images + single-col wrapper <tr>s + trailing spacers
      expect(compactHeight).toBeGreaterThanOrEqual(44);
      expect(compactHeight).toBeLessThanOrEqual(140);

      // H2 & M5: Adversarial 30,000 unclosed <tr> tags (with AND without a trailing </tr>) and 15,000 trailing empty <p></p> spacers run in strictly linear time
      const tTr = performance.now();
      EstimateSandboxedHtmlHeightPx('<tr>'.repeat(30_000));
      EstimateSandboxedHtmlHeightPx(`${'<tr>'.repeat(30_000)}</tr>`);
      expect(performance.now() - tTr).toBeLessThan(150);

      const tSpacers = performance.now();
      const peeled = TrimTrailingEmptyHtmlSpacers(`<p>Hello Claire</p>${'<p></p>'.repeat(15_000)}`);
      expect(performance.now() - tSpacers).toBeLessThan(200);
      expect(peeled).toBe('<p>Hello Claire</p>');
    });

    it('keeps queued message cards compact without shaded background wash or hardcoded colors', () => {
      const css = readFileSync(resolve(process.cwd(), 'styles/inbox-widgets.css'), 'utf8');
      expect(css).toMatch(/\.mj-inbox-msg-card-pending\s*\{[^}]*background:\s*var\(--mj-inbox-bg-surface\)/s);
      expect(css).toMatch(/\.mj-inbox-msg-card-pending\s+\.mj-inbox-sandbox-frame\s*\{[^}]*border:\s*none;/s);
      expect(css).toContain('.mj-inbox-att-doc-card');
      expect(css).toContain('.mj-inbox-att-preview-pane');
    });
  });

  describe('Item 5: Outlook-style AutoMarkReadDelaySeconds linger timer & UserInfoEngine settings round-trip', () => {
    it('round-trips AutoMarkReadDelaySeconds and PreviewPaneWidth through InboxUserSettings serialization', () => {
      const base = ParseInboxUserSettings(null);
      expect(base.Reading.AutoMarkReadDelaySeconds).toBe(2);

      const projected = InboxUserSettingsToLayoutPrefs(base);
      expect(projected.AutoMarkReadDelaySeconds).toBe(2);
      expect(projected.PreviewPaneWidth).toBe(480);

      const updated = ApplyLayoutPrefsToInboxUserSettings(base, {
        ...projected,
        AutoMarkReadDelaySeconds: 5,
        PreviewPaneWidth: 560,
      });
      const reloaded = ParseInboxUserSettings(SerializeInboxUserSettings(updated));
      expect(reloaded.Reading.AutoMarkReadDelaySeconds).toBe(5);
      expect(reloaded.Layout.PreviewPaneWidthPx).toBe(560);
      expect(NormalizeInboxLayoutPrefs({ AutoMarkReadDelaySeconds: 10 }).AutoMarkReadDelaySeconds).toBe(10);
    });

    it('lingers for AutoMarkReadDelaySeconds before marking read and cancels cleanly when switching away early', async () => {
      vi.useFakeTimers();
      const host = document.createElement('div');
      document.body.appendChild(host);
      const actionSpy = vi.fn(async () => true);

      const t1 = makeThread({ ID: 'thr-linger-1', IsRead: false, Subject: 'First' });
      const t2 = makeThread({
        ID: 'thr-linger-2',
        IsRead: false,
        Subject: 'Second',
        LastActivityAt: '2026-12-28T13:00:00.000Z',
      });
      const t3 = makeThread({
        ID: 'thr-linger-3',
        IsRead: false,
        Subject: 'Third',
        LastActivityAt: '2026-12-28T12:00:00.000Z',
      });

      const ctrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([t1, t2, t3]),
        CurrentUserAddress: 'claire@cheese-federation.org',
        LayoutPrefs: { AutoMarkReadMode: 'on-open', AutoMarkReadDelaySeconds: 3 },
        Callbacks: { OnThreadAction: actionSpy },
      });
      ctrl.Mount(host);

      // Select t2, wait only 1.5s (< 3s), then switch to t3 -> t2 MUST stay unread!
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-linger-2"]')!.click();
      await vi.advanceTimersByTimeAsync(1500);
      expect(actionSpy).not.toHaveBeenCalled();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-linger-3"]')!.click();
      await vi.advanceTimersByTimeAsync(2000);
      // Still < 3s on t3, and t2's cancelled timer must NEVER fire
      expect(actionSpy).not.toHaveBeenCalled();

      // After full 3s dwell on t3, t3 marks read (and t2 remains unread)
      await vi.advanceTimersByTimeAsync(1000);
      await flushMicrotasks();
      expect(actionSpy).toHaveBeenCalledTimes(1);
      expect(actionSpy).toHaveBeenCalledWith('thr-linger-3', 'MarkRead');

      ctrl.Destroy();
    });
  });

  describe('Item 6: Teams-style large document thumbnail card & slide-in side-by-side preview pane', () => {
    it('renders rich document thumbnail cards, fetches lazy thumbnails once, and opens/closes slide-in side-by-side preview pane while auto-hiding Inspector', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const thumbSpy = vi.fn(async () => ({
        Success: true,
        Name: 'ICF-Cave-Aging-Spec-2026.pdf',
        ContentType: 'image/png',
        Base64Content: TINY_PNG_BASE64,
        SizeBytes: 68,
      }));
      const contentSpy = vi.fn(async () => ({
        Success: true,
        Name: 'ICF-Cave-Aging-Spec-2026.pdf',
        ContentType: 'application/pdf',
        Base64Content: btoa('%PDF-1.4 ICF'),
        SizeBytes: 12,
      }));

      const teamsThread = makeThread({
        ID: 'thr-teams-doc',
        AccountID: TEAMS_ACCOUNT.ID,
        ChannelTypeID: TEAMS_CHANNEL.ID,
        ChannelDisplayName: 'Teams',
        ChannelDriverClass: 'TeamsDelegatedChat',
        ChannelShape: 'Conversation',
        SourceChannelKind: 'Teams',
        Subject: 'ICF Standards Review',
        Messages: [
          {
            ID: 'msg-doc-1',
            ThreadID: 'thr-teams-doc',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SourceChannelKind: 'Teams',
            SenderName: 'Marcus Chen',
            SenderAddress: 'marcus@cheese-federation.org',
            Recipients: [],
            BodyPlainText: 'Shared the Q1 deck in SharePoint.',
            BodyHTML: '<p>Shared the Q1 deck in SharePoint.</p>',
            SentAt: '2026-12-28T14:00:00.000Z',
            OutboxState: 'Sent',
            Attachments: [
              {
                ID: 'att-sp-deck',
                FileName: 'ICF-Q1-Governance-Deck.pptx',
                ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                SizeBytes: 420_000,
                AttachmentKind: 'Reference',
                ExternalUrl: 'https://cheesefed.sharepoint.com/sites/icf/Shared%20Documents/ICF-Q1-Governance-Deck.pptx',
                SourceLabel: 'SharePoint',
              },
            ],
          },
        ],
      });

      const ctrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([teamsThread]),
        CurrentUserAddress: 'claire@cheese-federation.org',
        Callbacks: {
          OnGetAttachmentThumbnail: thumbSpy,
          OnGetAttachmentContent: contentSpy,
        },
      });
      ctrl.Mount(host);
      await flushMicrotasks();

      // Rich Teams-style large document thumbnail card rendered & thumbnail fetched
      const docCard = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-att-sp-deck"]')!;
      expect(docCard).not.toBeNull();
      expect(docCard.classList.contains('mj-inbox-att-doc-card')).toBe(true);
      expect(thumbSpy).toHaveBeenCalledWith('msg-doc-1', 'att-sp-deck');
      expect(docCard.querySelector('img.mj-inbox-att-card-thumb')).not.toBeNull();

      // Click opens slide-in side-by-side preview pane (NOT blocking full-screen modal)
      const inspector = host.querySelector<HTMLElement>('[data-testid="inbox-inspector"]')!;
      expect(inspector.hidden).toBe(false);

      docCard.click();
      await flushMicrotasks();

      const previewPane = host.querySelector<HTMLElement>('[data-testid="inbox-attachment-preview-pane"]');
      expect(previewPane).not.toBeNull();
      expect(previewPane?.dataset['open']).toBe('true');
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-splitter-preview"]')?.style.display).not.toBe('none');
      // Inspector auto-hides while preview pane is open so the conversation + doc sit cleanly side by side
      expect(inspector.hidden).toBe(true);
      // Open-in-source link is available for SharePoint document
      const openLink = previewPane?.querySelector<HTMLAnchorElement>('[data-testid="inbox-att-preview-open-external"]');
      expect(openLink?.href).toContain('cheesefed.sharepoint.com');

      // Escape closes preview pane and restores Inspector
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-attachment-preview-pane"]')?.dataset['open']).toBe('false');
      expect(inspector.hidden).toBe(false);

      ctrl.Destroy();

      // M1: When thumbnail fetch fails, skeleton shimmer MUST clear and render illustrated file sheet (never stuck loading!)
      const hostFail = document.createElement('div');
      document.body.appendChild(hostFail);
      const failCtrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([teamsThread]),
        CurrentUserAddress: 'claire@cheese-federation.org',
        Callbacks: {
          OnGetAttachmentThumbnail: vi.fn(async () => ({ Success: false, ErrorMessage: 'No thumbnail' })),
          OnGetAttachmentContent: contentSpy,
        },
      });
      failCtrl.Mount(hostFail);
      await flushMicrotasks();
      const failedCard = hostFail.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-att-sp-deck"]')!;
      expect(failedCard).not.toBeNull();
      expect(failedCard.querySelector('.mj-inbox-att-card-skeleton')).toBeNull();
      expect(failedCard.querySelector('.mj-inbox-att-card-sheet')).not.toBeNull();
      failCtrl.Destroy();
    });
  });

  describe('Item 7: Per-account SyncLookbackDays presets, org governance cap, and Load older history button', () => {
    it('renders lookback window selector clamped by org cap and triggers OnUpdateAccountSyncPolicy and OnLoadOlderHistory', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const updatePolicySpy = vi.fn(async () => true);
      const loadOlderSpy = vi.fn(async () => true);

      const ctrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([makeThread()]),
        CurrentUserAddress: 'claire@cheese-federation.org',
        Callbacks: {
          OnUpdateAccountSyncPolicy: updatePolicySpy,
          OnLoadOlderHistory: loadOlderSpy,
        },
      });
      ctrl.Mount(host);

      // Thread list footer exposes "Load older history"
      const footerOlderBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-load-older-history-btn"]');
      expect(footerOlderBtn).not.toBeNull();
      footerOlderBtn!.click();
      await flushMicrotasks();
      expect(loadOlderSpy).toHaveBeenCalledTimes(1);

      // Open Channels & Accounts modal and inspect Sync Lookback Window presets
      ctrl.OpenChannelRegistry();
      const preset90 = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-lookback-acct-acct-icf-outlook-90"]',
      )!;
      const preset365 = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-lookback-acct-acct-icf-outlook-365"]',
      )!;
      expect(preset90).not.toBeNull();
      expect(preset90.disabled).toBe(false);
      // Org cap is 90 days -> 365-day preset must be disabled!
      expect(preset365).not.toBeNull();
      expect(preset365.disabled).toBe(true);

      // Selecting 90d invokes OnUpdateAccountSyncPolicy with SyncLookbackDays: 90
      preset90.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          AccountID: 'acct-icf-outlook',
          SyncLookbackDays: 90,
        }),
      );

      // Per-account Load older history button in Accounts tab passes AccountID
      loadOlderSpy.mockClear();
      const acctOlderBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-backfill-acct-acct-icf-outlook"]',
      )!;
      expect(acctOlderBtn).not.toBeNull();
      acctOlderBtn.click();
      await flushMicrotasks();
      expect(loadOlderSpy).toHaveBeenCalledWith('acct-icf-outlook');

      ctrl.Destroy();
    });
  });
});
