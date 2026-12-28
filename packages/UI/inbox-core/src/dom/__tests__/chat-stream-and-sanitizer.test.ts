// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxEntityLinkModel,
  type InboxMessageModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import {
  EstimateSandboxedHtmlHeightPx,
  IsSafeChatHref,
  MJInboxComposerController,
  MJInboxThreadDetailController,
  MJInboxWorkspaceController,
  ParseAndSanitizeChatMessage,
} from '../index.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeTeamsMessage(overrides: Partial<InboxMessageModel> = {}): InboxMessageModel {
  return {
    ID: 'msg-teams-1',
    ThreadID: 'thr-teams-icf',
    MessageKind: 'Original',
    Direction: 'Inbound',
    SourceChannelKind: 'Teams',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Recipients: [],
    Subject: 'ICF Summit Planning',
    BodyPlainText: 'Ready for the Pavilion review?',
    BodyHTML: '<p>Ready for the Pavilion review?</p>',
    SentOrReceivedAt: '2026-12-28T17:35:00.000Z',
    IsExternalAudience: false,
    ...overrides,
  };
}

function makeTeamsThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-teams-icf',
    AccountID: 'acct-teams',
    ChannelTypeID: 'ch-teams',
    ChannelDisplayName: 'Microsoft Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    SupportsReactions: true,
    Subject: 'ICF Summit Planning',
    Snippet: 'Based on this, let us confirm Booth A12.',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Participants: [
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
      { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', IsExternal: false },
      { Name: 'Desmond Oyelaran', Address: 'desmond@cheese-federation.org', IsExternal: false },
      { Name: 'Wei-Lin Tsai', Address: 'weilin@cheese-federation.org', IsExternal: false },
    ],
    LastActivityAt: '2026-12-28T17:50:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 2,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: true,
    MessageCount: 3,
    MessagesPerHour: 12,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [makeTeamsMessage()],
    ...overrides,
  };
}

function makeGovernance() {
  return {
    EffectivePolicy: {
      ...CreateFailClosedGovernancePolicy(),
      UndoWindowSeconds: 0,
      RequireExternalSendConfirm: false,
      InternalDomains: ['cheese-federation.org'],
    },
    LockedByTier: {},
    AppliedPolicyIDs: ['policy-1'],
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
        ID: 'ch-teams',
        Name: 'TeamsDelegatedChat',
        DisplayName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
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
      },
      {
        ID: 'ch-outlook',
        Name: 'OutlookGraph',
        DisplayName: 'Outlook',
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
        ID: 'acct-teams',
        ChannelTypeID: 'ch-teams',
        ChannelTypeName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        DisplayLabel: 'Claire — Teams',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
      {
        ID: 'acct-outlook',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Claire — Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: threads,
    Rules: [],
    Governance: makeGovernance(),
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Chat HTML Strict-Allowlist Sanitizer (XSS Fortress & Quoted Replies)', () => {
  it('strips scripts, event handlers, inline styles, SVG/MathML, iframes, objects, forms, images, and dangerous URLs', () => {
    const hostileHtml = [
      '<script>window.__xss = 1;</script>',
      '<style>body { display: none !important; }</style>',
      '<p style="position:fixed;background:url(javascript:alert(1))" onclick="alert(1)" onmouseover="alert(2)">',
      'Safe <strong>bold</strong> <em>italic</em> <u>under</u> <s>strike</s> <code>const x = 1</code> ',
      '<a href="https://cheese-federation.org/summit" onclick="evil()">Summit</a> ',
      '<a href="mailto:claire@cheese-federation.org">Email Claire</a> ',
      '<a href="javascript:alert(1)">Bad JS</a> ',
      '<a href="  JaVaScRiPt:alert(2)">Bad Mixed JS</a> ',
      '<a href="java&#x09;script:alert(3)">Bad Tab JS</a> ',
      '<a href="data:text/html,<script>alert(1)</script>">Bad Data</a> ',
      '<a href="vbscript:msgbox(1)">Bad VBS</a> ',
      '<a href="//evil.example/phish">Bad Protocol Rel</a>',
      '</p>',
      '<img src="x" onerror="alert(1)" />',
      '<svg onload="alert(1)"><script>alert(2)</script><text>evil-svg</text></svg>',
      '<math><mtext><img src="x" onerror="alert(1)"></mtext></math>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<object data="javascript:alert(1)"></object>',
      '<embed src="https://evil.example/swf">',
      '<form action="javascript:alert(1)"><input value="secret"><button>Submit</button></form>',
      '<template><img src="x" onerror="alert(1)"></template>',
      '<noscript><img src="x" onerror="alert(1)"></noscript>',
      '<p><at id="0">Claire Dubois</at> check <emoji alt="🎉"></emoji></p>',
      '<p>&nbsp;</p>',
    ].join('');

    const res = ParseAndSanitizeChatMessage(document, {
      BodyHTML: hostileHtml,
      BodyPlainText: 'fallback',
    });

    const host = document.createElement('div');
    host.appendChild(res.Fragment);

    // Zero dangerous elements anywhere in output
    expect(
      host.querySelector(
        'script, style, iframe, object, embed, form, input, button, svg, math, img, template, noscript',
      ),
    ).toBeNull();
    expect(host.textContent).not.toContain('window.__xss');
    expect(host.textContent).not.toContain('display: none');
    expect(host.textContent).not.toContain('evil-svg');

    // Zero inline style or on* attributes on ANY element
    for (const el of Array.from(host.querySelectorAll('*'))) {
      expect(el.getAttribute('style')).toBeNull();
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith('on')).toBe(false);
      }
    }

    // Only https:, http:, mailto: anchors survive, with target=_blank and rel=noopener noreferrer
    const anchors = Array.from(host.querySelectorAll('a'));
    expect(anchors).toHaveLength(2);
    expect(anchors[0]!.getAttribute('href')).toBe('https://cheese-federation.org/summit');
    expect(anchors[0]!.getAttribute('target')).toBe('_blank');
    expect(anchors[0]!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(anchors[1]!.getAttribute('href')).toBe('mailto:claire@cheese-federation.org');

    // Unsafe link labels survive as inert text (never clickable <a>)
    expect(host.textContent).toContain('Bad JS');
    expect(host.textContent).toContain('Bad Data');

    // Allowed formatting tags + Teams <at> mention + <emoji> alt text preserved cleanly
    expect(host.querySelector('strong')?.textContent).toBe('bold');
    expect(host.querySelector('em')?.textContent).toBe('italic');
    expect(host.querySelector('code')?.textContent).toBe('const x = 1');
    expect(host.querySelector('.mj-inbox-chat-mention')?.textContent).toBe('@Claire Dubois');
    expect(host.textContent).toContain('🎉');

    // Trailing empty <p>&nbsp;</p> trimmed
    expect(host.querySelectorAll('p')).toHaveLength(2);
  });

  it('validates IsSafeChatHref strictly', () => {
    expect(IsSafeChatHref('https://cheese-federation.org/path?a=1')).toBe(true);
    expect(IsSafeChatHref('http://localhost:4285/app')).toBe(true);
    expect(IsSafeChatHref('mailto:claire@cheese-federation.org')).toBe(true);
    expect(IsSafeChatHref('javascript:alert(1)')).toBe(false);
    expect(IsSafeChatHref('data:text/html,hi')).toBe(false);
    expect(IsSafeChatHref('vbscript:foo')).toBe(false);
    expect(IsSafeChatHref('//evil.example')).toBe(false);
    expect(IsSafeChatHref('https://')).toBe(false);
    expect(IsSafeChatHref('mailto:')).toBe(false);
    expect(IsSafeChatHref('java\tscript:alert(1)')).toBe(false);
  });

  it('extracts Microsoft Teams schema.skype.com/Reply blockquote into a compact quoted-reply card', () => {
    const teamsReplyHtml =
      '<div>' +
      '<blockquote itemscope="" itemtype="http://schema.skype.com/Reply" itemid="1735329123456">' +
      '<strong itemprop="mri" itemid="8:orgid:abc">Marcus Chen</strong>' +
      '<span itemprop="time" itemid="1735329123456">12/27/2026 2:15 PM</span>' +
      '<p itemprop="preview">Can we lock the ICF Pavilion floor plan before Friday?</p>' +
      '</blockquote>' +
      '<p>Based on this, let us confirm Booth A12 and send the revised deck to Desmond Oyelaran.</p>' +
      '</div>';

    const res = ParseAndSanitizeChatMessage(document, {
      BodyHTML: teamsReplyHtml,
      BodyPlainText: 'Based on this, let us confirm Booth A12.',
    });

    expect(res.QuotedReply).toEqual({
      SenderName: 'Marcus Chen',
      TimestampLabel: '12/27/2026 2:15 PM',
      PreviewText: 'Can we lock the ICF Pavilion floor plan before Friday?',
    });
    const host = document.createElement('div');
    host.appendChild(res.Fragment);
    expect(host.querySelector('blockquote')).toBeNull();
    expect(host.textContent).toContain('Based on this, let us confirm Booth A12');
  });

  it('extracts leading Slack blockquote followed by reply text, while keeping standalone blockquotes inline', () => {
    const slackQuoted = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<blockquote><p>Wei-Lin Tsai: Send updated keynote schedule</p></blockquote><p>Uploaded to the Pavilion folder.</p>',
      BodyPlainText: '',
    });
    expect(slackQuoted.QuotedReply).toEqual({
      SenderName: 'Wei-Lin Tsai',
      TimestampLabel: null,
      PreviewText: 'Send updated keynote schedule',
    });
    const host1 = document.createElement('div');
    host1.appendChild(slackQuoted.Fragment);
    expect(host1.querySelector('blockquote')).toBeNull();
    expect(host1.textContent).toContain('Uploaded to the Pavilion folder.');

    const standaloneQuote = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<blockquote><p>All tasting booths open at 9:00 AM sharp.</p></blockquote>',
      BodyPlainText: '',
    });
    expect(standaloneQuote.QuotedReply).toBeNull();
    const host2 = document.createElement('div');
    host2.appendChild(standaloneQuote.Fragment);
    expect(host2.querySelector('blockquote')?.textContent).toContain('All tasting booths open');
  });
});

describe('Chat-Stream Mode vs Email-Cards Mode in MJInboxThreadDetailController', () => {
  it('renders 19 Teams messages immediately with zero iframes, right-aligned self bubbles, 5-min grouping, quoted reply card, inline entity links, and hover actions', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const baseMs = new Date(2026, 11, 28, 12, 0, 0).getTime();
    const messages: InboxMessageModel[] = Array.from({ length: 19 }, (_, idx) => {
      const isSelf = idx % 3 === 1;
      const isGroupedBurst = idx === 3; // 2 min after idx 2 (both Marcus)
      const sentAt = new Date(
        baseMs + (isGroupedBurst ? 2 * 6 * 60_000 + 2 * 60_000 : idx * 6 * 60_000),
      ).toISOString();
      if (idx === 18) {
        return makeTeamsMessage({
          ID: 'msg-19',
          Direction: 'Outbound',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          SentOrReceivedAt: new Date(baseMs + 19 * 6 * 60_000).toISOString(),
          BodyHTML:
            '<blockquote itemscope itemtype="http://schema.skype.com/Reply">' +
            '<strong itemprop="mri">Marcus Chen</strong>' +
            '<span itemprop="time">12:42 PM</span>' +
            '<p itemprop="preview">Should Artisan Creamery take Booth A12?</p>' +
            '</blockquote>' +
            '<p>Based on this, yes — confirmed with <strong>Artisan Creamery</strong>!</p>',
          BodyPlainText: 'Based on this, yes — confirmed with Artisan Creamery!',
          Reactions: [
            { Emoji: '👍', ReactionType: 'like', Count: 2, Users: [{ Name: 'Marcus Chen' }, { Name: 'Wei-Lin Tsai' }], ReactedByMe: false },
          ],
        });
      }
      return makeTeamsMessage({
        ID: `msg-${idx + 1}`,
        Direction: isSelf ? 'Outbound' : 'Inbound',
        SenderName: isSelf ? 'Claire Dubois' : idx === 2 || idx === 3 ? 'Marcus Chen' : 'Desmond Oyelaran',
        SenderAddress: isSelf
          ? 'claire@cheese-federation.org'
          : idx === 2 || idx === 3
            ? 'marcus@cheese-federation.org'
            : 'desmond@cheese-federation.org',
        SentOrReceivedAt: sentAt,
        BodyHTML: `<p>Chat turn #${idx + 1}</p>`,
        BodyPlainText: `Chat turn #${idx + 1}`,
      });
    });

    const entityLink: InboxEntityLinkModel = {
      ID: 'link-artisan',
      ThreadID: 'thr-teams-icf',
      MessageID: 'msg-19',
      EntityID: 'ent-org',
      EntityName: 'Organizations',
      RecordID: 'org-42',
      DisplayName: 'Artisan Creamery',
      MatchedText: 'Artisan Creamery',
      State: 'Confirmed',
    };

    const thread = makeTeamsThread({
      MessageCount: 19,
      UnreadCount: 3,
      IsRead: false,
      EntityLinks: [entityLink],
      Messages: messages,
    });

    const quoteSpy = vi.fn();
    const replySpy = vi.fn();
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserAddress: 'claire@cheese-federation.org',
      AccountAddress: 'claire@cheese-federation.org',
      OnReplyToMessage: replySpy,
      OnQuoteMessage: quoteSpy,
      OnResolveHovercard: async (link) => ({
        Allowed: true,
        EntityID: link.EntityID,
        EntityName: link.EntityName,
        RecordID: link.RecordID,
        DisplayName: link.DisplayName,
        Fields: { Tier: 'Gold Sponsor' },
      }),
    });
    ctrl.Mount(host);

    // 1. Chat stream rendered with ALL 19 messages visible and ZERO iframes or 2-message email collapse!
    expect(host.querySelector('[data-testid="inbox-chat-stream"]')).not.toBeNull();
    expect(host.querySelectorAll('.mj-inbox-chat-row')).toHaveLength(19);
    expect(host.querySelectorAll('iframe')).toHaveLength(0);
    expect(host.querySelector('[data-testid="inbox-earlier-messages"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-collapsed-banner"]')).toBeNull();

    // 2. Zero email-card per-message chrome (no Plain Text toggle, no collapse chevron, no repeated email address)
    expect(host.querySelector('[data-testid^="inbox-msg-html-toggle-"]')).toBeNull();
    expect(host.querySelector('[data-testid^="inbox-msg-collapse-"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-msg-msg-1"]')?.textContent).not.toContain('@cheese-federation.org');

    // 3. Self messages right-aligned (`data-self="true"`), others left-aligned (`data-self="false"`)
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-1"]')?.dataset['self']).toBe('false');
    expect(host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-2"]')?.dataset['self']).toBe('true');

    // 4. Consecutive 5-min grouping omits repeated avatar & sender header on msg-4 (grouped with msg-3)
    const msg4Row = host.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-4"]')!;
    expect(msg4Row.dataset['grouped']).toBe('true');
    expect(msg4Row.querySelector('.mj-inbox-chat-sender')).toBeNull();
    expect(msg4Row.querySelector('.mj-inbox-chat-avatar')).toBeNull();
    expect(msg4Row.querySelector('.mj-inbox-chat-grouped-time')).not.toBeNull();

    // 4b. Date separator pill & unread New boundary divider render in DOM
    expect(host.querySelector('[data-testid="inbox-chat-date-sep"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-chat-unread-divider"]')?.textContent).toBe('New');

    // 5. Quoted-reply header card + inline entity hyperlink inside Teams HTML message!
    const quoteCard = host.querySelector('[data-testid="inbox-chat-quote-msg-19"]');
    expect(quoteCard).not.toBeNull();
    expect(quoteCard?.textContent).toContain('Marcus Chen');
    expect(quoteCard?.textContent).toContain('Should Artisan Creamery take Booth A12?');

    const inlineEntityBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-link-artisan"]')!;
    expect(inlineEntityBtn).not.toBeNull();
    expect(inlineEntityBtn.textContent).toBe('Artisan Creamery');
    inlineEntityBtn.click();
    await flushMicrotasks();
    const popover = host.querySelector('[data-mj-ui-name="MJRecordPreviewPopoverController"]');
    expect(popover?.textContent).toContain('Gold Sponsor');

    // 6. Lightweight reaction pills only on messages that have reactions
    expect(host.querySelector('[data-testid="inbox-reaction-pill-msg-19-like"]')?.textContent).toContain('👍');
    expect(host.querySelector('[data-testid="inbox-msg-reactions-msg-1"]')).toBeNull();

    // 7. Hover actions (Reply, Quote, View Raw) work cleanly
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-reply-msg-19"]')!.click();
    expect(replySpy).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-quote-msg-19"]')!.click();
    expect(quoteSpy).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-raw-msg-19"]')!.click();
    expect(host.querySelector('[data-testid="inbox-chat-raw-msg-19"]')?.textContent).toContain('schema.skype.com/Reply');
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-raw-msg-19"]')!.click();
    expect(host.querySelector('[data-testid="inbox-chat-raw-msg-19"]')).toBeNull();

    ctrl.Destroy();
  });

  it('loads 20 most recent messages for a 32-message Slack stream and expands earlier messages on click', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const baseMs = Date.parse('2026-12-28T10:00:00.000Z');
    const messages = Array.from({ length: 32 }, (_, idx) =>
      makeTeamsMessage({
        ID: `slack-${idx + 1}`,
        SourceChannelKind: 'Slack',
        SentOrReceivedAt: new Date(baseMs + idx * 60_000).toISOString(),
        BodyHTML: `<p>Slack message ${idx + 1}</p>`,
        BodyPlainText: `Slack message ${idx + 1}`,
      }),
    );
    const slackThread = makeTeamsThread({
      ID: 'thr-slack-ops',
      ChannelDisplayName: 'Slack',
      ChannelDriverClass: 'SlackWorkspace',
      SourceChannelKind: 'Slack',
      Subject: '#summit-ops',
      MessageCount: 32,
      Messages: messages,
    });

    const ctrl = new MJInboxThreadDetailController({ Thread: slackThread });
    ctrl.Mount(host);

    expect(host.querySelectorAll('.mj-inbox-chat-row')).toHaveLength(20);
    const loadEarlierBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-load-earlier"]')!;
    expect(loadEarlierBtn.textContent).toBe('Load earlier messages (12)');

    loadEarlierBtn.click();
    expect(host.querySelectorAll('.mj-inbox-chat-row')).toHaveLength(32);
    expect(host.querySelector('[data-testid="inbox-chat-load-earlier"]')).toBeNull();
    ctrl.Destroy();
  });

  it('keeps Email threads in Email Cards mode with tightened short HTML iframe height (44-80px instead of 220px)', () => {
    expect(EstimateSandboxedHtmlHeightPx('<p>Confirmed for Friday at 2 PM.</p>')).toBeLessThanOrEqual(56);
    expect(EstimateSandboxedHtmlHeightPx('<p>Confirmed for Friday at 2 PM.</p>')).toBeGreaterThanOrEqual(44);
    expect(
      EstimateSandboxedHtmlHeightPx(
        '<html><head><style>P { margin: 0; }</style></head><body><!-- Outlook comment --><div><p>Approved!</p></div></body></html>',
      ),
    ).toBeLessThanOrEqual(56);

    const host = document.createElement('div');
    const mailThread: InboxThreadModel = {
      ...makeTeamsThread(),
      ID: 'thr-mail-1',
      AccountID: 'acct-outlook',
      ChannelTypeID: 'ch-outlook',
      ChannelDisplayName: 'Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelShape: 'Mail',
      SourceChannelKind: 'Email',
      Subject: 'Pavilion Sign-Off',
      Messages: [
        makeTeamsMessage({
          ID: 'mail-msg-1',
          ThreadID: 'thr-mail-1',
          SourceChannelKind: 'Email',
          BodyHTML: '<p>Approved for Q1 — proceed with Booth A12.</p>',
          BodyPlainText: 'Approved for Q1 — proceed with Booth A12.',
        }),
      ],
    };

    const ctrl = new MJInboxThreadDetailController({ Thread: mailThread });
    ctrl.Mount(host);

    expect(host.querySelector('[data-testid="inbox-chat-stream"]')).toBeNull();
    const iframe = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame')!;
    expect(iframe).not.toBeNull();
    const px = Number.parseInt(iframe.style.height, 10);
    expect(px).toBeGreaterThanOrEqual(44);
    expect(px).toBeLessThanOrEqual(60);
    ctrl.Destroy();
  });
});

describe('Compact Auto-Expanding Chat Composer (Enter vs Shift+Enter, IME guard, toolbar toggle, quote wire-up)', () => {
  it('defaults chat composer to compact mode with hidden toolbar, toggles toolbar, submits on Enter, preserves Shift+Enter newline, and guards IME composition', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sendSpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 'thr-teams-icf',
      MessageID: 'sent-chat-1',
      OutboxState: 'Sent' as const,
    }));

    const ctrl = new MJInboxComposerController({
      Thread: makeTeamsThread(),
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: sendSpy,
    });
    ctrl.Mount(host);

    const card = host.querySelector<HTMLElement>('[data-testid="inbox-composer"]')!;
    expect(card.dataset['channelMode']).toBe('chat');
    expect(card.dataset['chatCompact']).toBe('true');
    expect(card.dataset['toolbarOpen']).toBe('false');

    const surface = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    surface.value = 'See you at Booth A12!';
    surface.dispatchEvent(new Event('input'));

    // Toggle formatting toolbar open without clearing typed text
    const fmtToggle = host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-format-toggle"]')!;
    fmtToggle.click();
    expect(card.dataset['toolbarOpen']).toBe('true');
    expect(fmtToggle.getAttribute('aria-pressed')).toBe('true');
    expect(surface.value).toBe('See you at Booth A12!');

    // Shift+Enter MUST NOT send
    const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    surface.dispatchEvent(shiftEnter);
    await flushMicrotasks();
    expect(sendSpy).not.toHaveBeenCalled();

    // IME composing Enter MUST NOT send (including keyCode 229 and Safari post-compositionend window)
    const imeEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    surface.dispatchEvent(imeEnter);
    const ime229Enter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
    surface.dispatchEvent(ime229Enter);
    surface.dispatchEvent(new Event('compositionend', { bubbles: true }));
    const postCompEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    surface.dispatchEvent(postCompEnter);
    await flushMicrotasks();
    expect(sendSpy).not.toHaveBeenCalled();

    // Advance past 50ms Safari compositionend guard via a later event timestamp
    const laterEnterEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(laterEnterEvt, 'timeStamp', { value: postCompEnter.timeStamp + 100 });
    surface.dispatchEvent(laterEnterEvt);
    expect(laterEnterEvt.defaultPrevented).toBe(true);
    await flushMicrotasks();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]![0].BodyPlainText).toBe('See you at Booth A12!');

    ctrl.Destroy();
  });

  it('wires chat bubble Quote action through MJInboxWorkspaceController into the chat composer', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const teamsThread = makeTeamsThread();
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([teamsThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
    });
    ws.Mount(host);

    const quoteBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-quote-msg-teams-1"]')!;
    expect(quoteBtn).not.toBeNull();
    quoteBtn.click();
    await flushMicrotasks();

    const surface = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    expect(surface.value).toContain('> Marcus Chen: Ready for the Pavilion review?');
    ws.Destroy();
  });
});
