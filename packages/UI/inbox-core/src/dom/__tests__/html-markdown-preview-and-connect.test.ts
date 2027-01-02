// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuildSandboxedHtmlPreviewDocument,
  CanPreviewInboxDocument,
  ClassifyAttachmentForPreview,
  CreateFailClosedGovernancePolicy,
  ParseMarkdownDocument,
  RenderMarkdownDocumentToSafeHtml,
  SANDBOXED_HTML_PREVIEW_CSP,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { MJInboxAttachmentPreviewModalController } from '../attachment-preview-modal.controller.js';
import { MJInboxChannelRegistryController } from '../channel-registry.controller.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function toBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Deliverable 1 — Sandboxed HTML & Formatted Markdown Attachment Previews + Preview | Source Toggle', () => {
  it('classifies .html/.htm/.md/.markdown and marks them eligible for inline document preview', () => {
    expect(ClassifyAttachmentForPreview('ICF Incident Report.html', 'text/html')).toMatchObject({
      Kind: 'html',
      KindLabel: 'HTML Document',
      CanPrint: true,
    });
    expect(ClassifyAttachmentForPreview('bulletin.htm', 'application/octet-stream')).toMatchObject({
      Kind: 'html',
      NormalizedContentType: 'text/html',
    });
    expect(ClassifyAttachmentForPreview('ICF-Q1-Operations.md', 'text/markdown')).toMatchObject({
      Kind: 'markdown',
      KindLabel: 'Markdown',
      CanPrint: true,
    });
    expect(ClassifyAttachmentForPreview('runbook.markdown', 'application/octet-stream')).toMatchObject({
      Kind: 'markdown',
      NormalizedContentType: 'text/markdown',
    });
    expect(CanPreviewInboxDocument('ICF Incident Report.html', 'text/html', 4096)).toBe(true);
    expect(CanPreviewInboxDocument('ICF-Q1-Operations.md', 'text/markdown', 2048)).toBe(true);
  });

  it('defensively strips scripts/iframes/objects/embeds/links/event-handlers/external-beacons and injects strict CSP into srcdoc', () => {
    const hostileReport = `<!doctype html>
<html>
<head>
  <title>ICF Incident Report</title>
  <link rel="stylesheet" href="https://tracker.evil.example/leak.css">
  <meta http-equiv="refresh" content="0;url=https://phish.evil.example">
  <style>
    body { font-family: Georgia, serif; }
    .hero { background: url(https://tracker.evil.example/bg.png); color: #1f2937; }
    @import url("https://tracker.evil.example/import.css");
  </style>
  <script>window.parent.postMessage('pwned', '*');</script>
</head>
<body onload="alert('xss')">
  <h1 onclick="steal()">ICF Pavilion Cold-Chain Incident Report</h1>
  <img src="https://tracker.evil.example/pixel.gif">
  <img src="data:image/png;base64,iVBORw0KGgo=" alt="ICF Seal">
  <iframe src="https://evil.example/frame"></iframe>
  <object data="https://evil.example/exploit.swf"></object>
  <embed src="https://evil.example/plugin.swf">
  <a href="javascript:alert(1)">Bad Link</a>
  <a href="vbscript:msgbox(1)">VB Link</a>
  <a href="data:text/html,<script>alert(1)</script>">Data Link</a>
</body>
</html>`;

    const safeDoc = BuildSandboxedHtmlPreviewDocument(hostileReport);

    // Strict CSP injected at the top of <head>
    expect(safeDoc).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${SANDBOXED_HTML_PREVIEW_CSP}">`,
    );
    expect(SANDBOXED_HTML_PREVIEW_CSP).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;",
    );

    // Active / embedding / exfiltration elements strictly removed
    expect(safeDoc.toLowerCase()).not.toContain('<script');
    expect(safeDoc.toLowerCase()).not.toContain('window.parent.postmessage');
    expect(safeDoc.toLowerCase()).not.toContain('<iframe');
    expect(safeDoc.toLowerCase()).not.toContain('<object');
    expect(safeDoc.toLowerCase()).not.toContain('<embed');
    expect(safeDoc.toLowerCase()).not.toContain('<link');
    expect(safeDoc.toLowerCase()).not.toContain('http-equiv="refresh"');
    expect(safeDoc.toLowerCase()).not.toContain('onload=');
    expect(safeDoc.toLowerCase()).not.toContain('onclick=');
    expect(safeDoc.toLowerCase()).not.toContain('javascript:');
    expect(safeDoc.toLowerCase()).not.toContain('vbscript:');
    expect(safeDoc.toLowerCase()).not.toContain('data:text/html');

    // External image / CSS tracking beacons neutralized while preserving inline styles & data: images
    expect(safeDoc).not.toMatch(/(?:^|[\s<])src="https:\/\/tracker\.evil\.example\/pixel\.gif"/i);
    expect(safeDoc).toContain('data-mj-blocked-src="https://tracker.evil.example/pixel.gif"');
    expect(safeDoc).not.toContain('url(https://tracker.evil.example/bg.png)');
    expect(safeDoc).not.toContain('@import');
    expect(safeDoc).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(safeDoc).toContain('font-family: Georgia, serif;');
    expect(safeDoc).toContain('ICF Pavilion Cold-Chain Incident Report');

    // Fragment without <html>/<head> also receives full document wrapper + strict CSP
    const fragment = BuildSandboxedHtmlPreviewDocument('<div class="card">Hello ICF</div><script>evil()</script>');
    expect(fragment).toContain('<!DOCTYPE html><html><head>');
    expect(fragment).toContain(SANDBOXED_HTML_PREVIEW_CSP);
    expect(fragment).not.toContain('<script');
    expect(fragment).toContain('Hello ICF');

    // Adversarial hardening: quoted `>` in `<head>`, entity-encoded `javascript:`, slash-separated `onload`, `<meta http-equiv="set-cookie">`, and `srcdoc=`
    const adversarial = BuildSandboxedHtmlPreviewDocument(
      '<!doctype html><html><head data-x=">"><meta http-equiv="set-cookie" content="a=1"></head>' +
        '<body><img/onload=alert(1)><a href="&#106;avascript:alert(2)">x</a><div srcdoc="<script>alert(3)</script>">ok</div></body></html>',
    );
    expect(adversarial).toContain(`<head data-x=">"><meta http-equiv="Content-Security-Policy" content="${SANDBOXED_HTML_PREVIEW_CSP}">`);
    expect(adversarial.toLowerCase()).not.toContain('set-cookie');
    expect(adversarial.toLowerCase()).not.toContain('onload=');
    expect(adversarial.toLowerCase()).not.toContain('&#106;avascript:');
    expect(adversarial).not.toMatch(/(?:^|[\s<])srcdoc=/i);
    expect(adversarial).toContain('data-mj-stripped-srcdoc="blocked"');
  });

  it('renders .html attachment in strictly sandboxed <iframe sandbox="" srcdoc="..."> by default and toggles cleanly to Source', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const htmlReport = `<!doctype html><html><head><style>h1{color:#1d4ed8;}</style></head><body><h1>ICF Incident Report</h1><script>alert('nope')</script></body></html>`;
    const ctrl = new MJInboxAttachmentPreviewModalController({ IsOpen: false, Presentation: 'pane' });
    ctrl.Mount(host);

    ctrl.OpenPreview({
      FileName: 'ICF Incident Report.html',
      ContentType: 'text/html',
      SizeBytes: htmlReport.length,
      ContentBase64: toBase64(htmlReport),
    });

    // Defaults to Preview mode with strictly sandboxed iframe (ZERO allow-* tokens!)
    expect(ctrl.GetContentViewMode()).toBe('preview');
    const previewBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-mode-preview"]')!;
    const sourceBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-mode-source"]')!;
    expect(previewBtn.getAttribute('aria-pressed')).toBe('true');
    expect(sourceBtn.getAttribute('aria-pressed')).toBe('false');

    const frame = host.querySelector<HTMLIFrameElement>('[data-testid="inbox-att-preview-html-frame"]')!;
    expect(frame).not.toBeNull();
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.srcdoc).toContain(SANDBOXED_HTML_PREVIEW_CSP);
    expect(frame.srcdoc).toContain('ICF Incident Report');
    expect(frame.srcdoc.toLowerCase()).not.toContain('<script');
    expect(host.querySelector('[data-testid="inbox-att-preview-text"]')).toBeNull();

    // Flip to Source mode -> raw HTML rendered safely inside <pre><code>.textContent
    sourceBtn.click();
    expect(ctrl.GetContentViewMode()).toBe('source');
    expect(host.querySelector('[data-testid="inbox-att-preview-html-frame"]')).toBeNull();
    const pre = host.querySelector<HTMLElement>('[data-testid="inbox-att-preview-text"]')!;
    expect(pre).not.toBeNull();
    expect(pre.textContent).toBe(htmlReport);

    // Flip back to Preview mode
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-mode-preview"]')!.click();
    expect(ctrl.GetContentViewMode()).toBe('preview');
    expect(host.querySelector('[data-testid="inbox-att-preview-html-frame"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('renders rich Markdown (.md) attachment cleanly with headings, tables, lists, code blocks, safe links, zero XSS, and Preview | Source toggle', () => {
    const mdDoc = [
      '# ICF Regional Cold-Chain Runbook',
      '',
      'Prepared by **Claire Dubois** for the *Geneva Summit* (`v2.4`).',
      '',
      '## Storage Zones',
      '',
      '| Zone | Temp (C) | Status |',
      '| :--- | :---: | ---: |',
      '| Alpine Vault | 11.2 | **Nominal** |',
      '| Loire Cellar | 12.8 | ~~Alert~~ Cleared |',
      '',
      '- [x] Calibrate glycol sensors',
      '- [ ] Sign off customs manifest',
      '',
      '> Audit note: verify [ICF Portal](https://icf.cheese-federation.org/audit) and ignore [bad](javascript:alert(1)).',
      '',
      '```sql',
      'SELECT ZoneName, TempC FROM ColdChainReadings WHERE Alert = 1;',
      '```',
      '',
      '<script>alert("xss")</script>',
    ].join('\n');

    const blocks = ParseMarkdownDocument(mdDoc);
    expect(blocks.some((b) => b.Kind === 'heading' && b.Level === 1)).toBe(true);
    expect(blocks.some((b) => b.Kind === 'table')).toBe(true);
    expect(blocks.some((b) => b.Kind === 'code' && b.Language === 'sql')).toBe(true);

    const safeHtml = RenderMarkdownDocumentToSafeHtml(mdDoc);
    expect(safeHtml).not.toContain('<script>');
    expect(safeHtml).not.toContain('javascript:');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxAttachmentPreviewModalController({ IsOpen: false, Presentation: 'pane' });
    ctrl.Mount(host);

    ctrl.OpenPreview({
      FileName: 'ICF-Cold-Chain-Runbook.md',
      ContentType: 'text/markdown',
      SizeBytes: mdDoc.length,
      ContentBase64: toBase64(mdDoc),
    });

    expect(ctrl.GetContentViewMode()).toBe('preview');
    const article = host.querySelector<HTMLElement>('[data-testid="inbox-att-preview-markdown"]')!;
    expect(article).not.toBeNull();
    expect(article.querySelector('h1')?.textContent).toBe('ICF Regional Cold-Chain Runbook');
    expect(article.querySelector('h2')?.textContent).toBe('Storage Zones');
    expect(article.querySelectorAll('table thead th')).toHaveLength(3);
    expect(article.querySelectorAll('table tbody tr')).toHaveLength(2);
    expect(article.querySelectorAll('table thead th')[1]?.getAttribute('data-align')).toBe('center');
    expect(article.querySelectorAll('table thead th')[2]?.getAttribute('data-align')).toBe('right');
    expect(article.querySelectorAll('.mj-inbox-md-task-item')).toHaveLength(2);
    expect(article.querySelector('.mj-inbox-md-code-lang')?.textContent).toBe('sql');
    expect(article.querySelector('pre code')?.textContent).toContain('SELECT ZoneName');

    // Strictly allowlisted links only; zero <script> nodes in live DOM
    const links = Array.from(article.querySelectorAll('a'));
    expect(links).toHaveLength(1);
    expect(links[0]!.href).toBe('https://icf.cheese-federation.org/audit');
    expect(links[0]!.target).toBe('_blank');
    expect(links[0]!.rel).toBe('noopener noreferrer');
    expect(article.querySelector('script')).toBeNull();
    expect(article.textContent).toContain('<script>alert("xss")</script>');

    // Toggle to Source mode and verify raw Markdown text
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-att-preview-mode-source"]')!.click();
    expect(ctrl.GetContentViewMode()).toBe('source');
    expect(host.querySelector('[data-testid="inbox-att-preview-markdown"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-att-preview-text"]')?.textContent).toBe(mdDoc);

    ctrl.Destroy();
  });
});

describe('Deliverable 2 — In-Inbox + Connect Account triggers (Channel Registry, Empty State, Left Rail)', () => {
  it('renders + Connect Account primary button in Connected Accounts modal header & empty state and invokes OnConnectAccount', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onConnect = vi.fn();
    const onOpenMyConnectedAccounts = vi.fn();

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [],
      Accounts: [],
      OnConnectAccount: onConnect,
      OnOpenConnectedAccounts: onOpenMyConnectedAccounts,
    });
    ctrl.Mount(host);

    const headerConnectBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-channels-header-connect-btn"]');
    expect(headerConnectBtn).not.toBeNull();
    expect(headerConnectBtn!.textContent).toContain('Connect Account');

    // Sticky footer still keeps primary Save Changes left of Cancel
    const footerActions = host.querySelectorAll<HTMLButtonElement>('.mj-inbox-modal-footer .mj-inbox-modal-actions button');
    expect(footerActions.length).toBe(2);
    expect(footerActions[0]!.dataset['testid']).toBe('inbox-channels-save-btn');
    expect(footerActions[1]!.dataset['testid']).toBe('inbox-channels-cancel-btn');

    headerConnectBtn!.click();
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(ctrl.GetIsOpen()).toBe(false);

    ctrl.Destroy();
  });

  it('wires + Connect Account in zero-account onboarding empty state and expanded left rail', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onConnect = vi.fn();

    const emptyData: InboxWorkspaceData = {
      Threads: [],
      ChannelTypes: [],
      Accounts: [],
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

    const ctrl = new MJInboxWorkspaceController({
      Data: emptyData,
      Callbacks: { OnConnectAccountRequested: onConnect },
    });
    ctrl.Mount(host);

    const emptyCta = host.querySelector<HTMLButtonElement>('[data-testid="inbox-onboarding-connect-cta"]')!;
    expect(emptyCta).not.toBeNull();
    expect(emptyCta.textContent).toContain('Connect Account');
    emptyCta.click();
    expect(onConnect).toHaveBeenCalledTimes(1);

    const railConnectBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-connect-account-btn"]')!;
    expect(railConnectBtn).not.toBeNull();
    railConnectBtn.click();
    expect(onConnect).toHaveBeenCalledTimes(2);

    ctrl.Destroy();
  });
});

describe('Thread Reading Pane Optimistic Loading Skeleton (uncached vs cached)', () => {
  function makeIcfThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
    return {
      ID: '11111111-aaaa-4bbb-8ccc-111111111111',
      AccountID: 'acct-icf-1',
      ChannelTypeID: 'ct-outlook',
      ChannelDisplayName: 'Outlook Email',
      ChannelDriverClass: 'OutlookGraph',
      ChannelCategory: 'FirstParty',
      ChannelShape: 'Mail',
      Subject: 'ICF Alpine Cave #4 Telemetry Summary',
      Snippet: 'Backup chiller stabilized cave temperature within 19 minutes.',
      SenderName: 'Henrik Lindqvist',
      SenderAddress: 'henrik@alpine-caves.icf-cheese.org',
      Participants: [
        { Name: 'Henrik Lindqvist', Address: 'henrik@alpine-caves.icf-cheese.org', Role: 'From', IsExternal: false },
        { Name: 'Claire Beaumont', Address: 'claire@icf-cheese.org', Role: 'To', IsExternal: false },
      ],
      LastActivityAt: '2026-12-29T16:45:00.000Z',
      Status: 'Open',
      IsRead: false,
      IsStarred: false,
      NeedsReply: false,
      IsExternalAudience: false,
      HasSentMessage: false,
      MessageCount: 3,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      EntityLinks: [],
      Messages: [],
      IsHydrated: false,
      ...overrides,
    };
  }

  it('shows optimistic header + shimmer skeleton for uncached email threads and replaces cleanly once hydrated (never flashing on cached hits)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const uncached = makeIcfThread({ IsHydrated: false, Messages: [] });
    const ctrl = new MJInboxThreadDetailController({
      Thread: uncached,
      LoadingThread: true,
    });
    ctrl.Mount(host);

    // Optimistic header displays subject & channel immediately
    expect(host.querySelector('.mj-inbox-reader-subject')?.textContent).toBe('ICF Alpine Cave #4 Telemetry Summary');
    expect(host.textContent).toContain('Outlook');

    // Loading skeleton displays status, participants, and 3 message cards
    const skeleton = host.querySelector<HTMLElement>('[data-testid="inbox-thread-loading-skeleton"]');
    expect(skeleton).not.toBeNull();
    expect(skeleton?.getAttribute('role')).toBe('status');
    expect(skeleton?.getAttribute('aria-busy')).toBe('true');
    expect(skeleton?.dataset['mode']).toBe('email');
    expect(skeleton?.querySelector('[data-testid="inbox-thread-skeleton-participants"]')?.textContent).toContain('Henrik Lindqvist');
    expect(skeleton?.querySelectorAll('.mj-inbox-msg-skeleton-card')).toHaveLength(3);

    // Once hydrated (or on a cached 0ms hit), skeleton disappears completely and real messages render
    const hydrated = makeIcfThread({
      IsHydrated: true,
      Messages: [
        {
          ID: 'msg-icf-1',
          ThreadID: uncached.ID,
          MessageKind: 'Inbound',
          Direction: 'Inbound',
          SenderName: 'Henrik Lindqvist',
          SenderAddress: 'henrik@alpine-caves.icf-cheese.org',
          Recipients: [{ Name: 'Claire Beaumont', Address: 'claire@icf-cheese.org', Role: 'To', IsExternal: false }],
          Subject: uncached.Subject,
          BodyPlainText: 'All 148 wheels passed QA inspection.',
          SentOrReceivedAt: '2026-12-29T16:45:00.000Z',
          IsExternalAudience: false,
        },
      ],
    });
    ctrl.Update({ Thread: hydrated, LoadingThread: false });
    expect(host.querySelector('[data-testid="inbox-thread-loading-skeleton"]')).toBeNull();
    expect(host.textContent).toContain('All 148 wheels passed QA inspection.');

    // Even if a host mistakenly leaves LoadingThread=true on a cached hydrated thread, skeleton NEVER flashes
    ctrl.Update({ Thread: hydrated, LoadingThread: true });
    expect(host.querySelector('[data-testid="inbox-thread-loading-skeleton"]')).toBeNull();

    ctrl.Destroy();
  });

  it('renders chat bubble skeletons for uncached Teams threads and shows error banner (not skeleton) on HydrationError', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const chatThread = makeIcfThread({
      ChannelTypeID: 'ct-teams',
      ChannelDisplayName: 'Microsoft Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      Subject: 'Affinage Ops — Jura Maintenance',
      IsHydrated: false,
      Messages: [],
    });
    const ctrl = new MJInboxThreadDetailController({
      Thread: chatThread,
      ChannelTypes: [
        {
          ID: 'ct-teams',
          Name: 'TeamsDelegatedChat',
          DisplayName: 'Microsoft Teams',
          DriverClass: 'TeamsDelegatedChat',
          Category: 'FirstParty',
          ChannelShape: 'Conversation',
          IsActive: true,
        },
      ],
    });
    ctrl.Mount(host);

    const skeleton = host.querySelector<HTMLElement>('[data-testid="inbox-thread-loading-skeleton"]');
    expect(skeleton).not.toBeNull();
    expect(skeleton?.dataset['mode']).toBe('chat');
    expect(skeleton?.querySelectorAll('.mj-inbox-chat-skeleton-row')).toHaveLength(3);

    // On HydrationError, show error banner instead of loading skeleton
    ctrl.Update({
      Thread: { ...chatThread, HydrationError: 'Temporary Microsoft Graph timeout.' },
      LoadingThread: false,
    });
    expect(host.querySelector('[data-testid="inbox-thread-loading-skeleton"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-hydration-error"]')?.textContent).toContain('Temporary Microsoft Graph timeout.');

    ctrl.Destroy();
  });
});
