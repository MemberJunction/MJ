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
  NormalizeSafeChatHref,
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

    // 7. Hover actions (Reply, Quote, Overflow -> View Raw) work cleanly
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-reply-msg-19"]')!.click();
    expect(replySpy).toHaveBeenCalledTimes(1);
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-quote-msg-19"]')!.click();
    expect(quoteSpy).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-more-msg-19"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-raw-msg-19"]')!.click();
    expect(host.querySelector('[data-testid="inbox-chat-raw-msg-19"]')?.textContent).toContain('schema.skype.com/Reply');
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-more-msg-19"]')!.click();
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

describe('Adversarial Security, Layout & UX Regressions (DOM Clobbering, Scroll, Caret, Quote, Height)', () => {
  it('survives DOM-clobbering <form> payloads and rejects scheme-relative http:evil.example links', () => {
    const clobberingHtml =
      '<form><input name="tagName"><input name="nodeName"><input name="firstChild">' +
      '<input name="nextSibling"><input name="remove"><input name="getAttribute"></form>' +
      '<p>Safe sibling <a href="http:evil.example/phish">bad</a> <a href="https://cheese-federation.org/pavilion">good</a></p>';

    const res = ParseAndSanitizeChatMessage(document, {
      BodyHTML: clobberingHtml,
      BodyPlainText: '',
    });

    const host = document.createElement('div');
    host.appendChild(res.Fragment);
    expect(host.querySelector('form, input')).toBeNull();
    expect(host.textContent).toContain('Safe sibling');
    const anchors = Array.from(host.querySelectorAll('a'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute('href')).toBe('https://cheese-federation.org/pavilion');

    expect(NormalizeSafeChatHref('http:evil.example/x')).toBeNull();
    expect(NormalizeSafeChatHref('https:evil.example/x')).toBeNull();
    expect(NormalizeSafeChatHref('https://cheese-federation.org/summit')).toBe(
      'https://cheese-federation.org/summit',
    );
    expect(NormalizeSafeChatHref('mailto:claire@cheese-federation.org')).toBe(
      'mailto:claire@cheese-federation.org',
    );
  });

  it('renders clean media placeholder for image-only Teams messages without leaking raw HTML tags', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const imgOnlyMsg = makeTeamsMessage({
      ID: 'msg-img-only',
      BodyHTML: '<p><img src="https://graph.microsoft.com/v1.0/chats/1/hostedContents/abc/$value" alt="Floor plan" /></p>',
      BodyPlainText: '<p><img src="https://graph.microsoft.com/v1.0/chats/1/hostedContents/abc/$value" /></p>',
    });
    const sanitized = ParseAndSanitizeChatMessage(document, imgOnlyMsg);
    expect(sanitized.HasBodyContent).toBe(false);
    expect(sanitized.StrippedImageCount).toBe(1);

    const ctrl = new MJInboxThreadDetailController({
      Thread: makeTeamsThread({ Messages: [imgOnlyMsg] }),
    });
    ctrl.Mount(host);

    const placeholder = host.querySelector('[data-testid="inbox-chat-media-placeholder-msg-img-only"]');
    expect(placeholder?.textContent).toContain('Inline image (view in source channel)');
    expect(host.textContent).not.toContain('<img');
    expect(host.textContent).not.toContain('<p>');
    ctrl.Destroy();
  });

  it('preserves user-authored inline <blockquote> when ReplyTo is present and toggles Show more/less on long quotes', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const longQuote =
      'Please verify whether Artisan Creamery and More Cheese Pavilion booths need dual refrigeration lines installed before Thursday evening setup at Hall B.';
    const msg = makeTeamsMessage({
      ID: 'msg-long-quote',
      ReplyTo: {
        SenderName: 'Wei-Lin Tsai',
        TimestampLabel: '12:10 PM',
        PreviewText: longQuote,
      },
      BodyHTML: '<blockquote><p>Budget item #42: dual refrigeration</p></blockquote><p>Confirmed with venue ops.</p>',
      BodyPlainText: 'Confirmed with venue ops.',
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: makeTeamsThread({ Messages: [msg] }),
    });
    ctrl.Mount(host);

    const quoteCard = host.querySelector<HTMLElement>('[data-testid="inbox-chat-quote-msg-long-quote"]')!;
    expect(quoteCard.textContent).toContain('Wei-Lin Tsai');
    // User-authored inline blockquote MUST survive inside the body when ReplyTo already provided the quote card!
    expect(host.querySelector('[data-testid="inbox-chat-body-msg-long-quote"] blockquote')?.textContent).toContain(
      'Budget item #42',
    );

    const toggleBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-quote-toggle-msg-long-quote"]')!;
    expect(toggleBtn.textContent).toBe('Show more');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    toggleBtn.click();

    const expandedToggle = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-chat-quote-toggle-msg-long-quote"]',
    )!;
    expect(expandedToggle.textContent).toBe('Show less');
    expect(expandedToggle.getAttribute('aria-expanded')).toBe('true');
    ctrl.Destroy();
  });

  it('matches inline entity links on word boundaries only, adds date separator aria-label, and reports honest copy feedback', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const infoSpy = vi.fn();
    const errorSpy = vi.fn();
    const msg = makeTeamsMessage({
      ID: 'msg-wb-copy',
      BodyHTML: '<p>Annual review is ready — send it to Ann today.</p>',
      BodyPlainText: '',
    });
    const entityLink: InboxEntityLinkModel = {
      ID: 'link-ann',
      ThreadID: 'thr-teams-icf',
      MessageID: 'msg-wb-copy',
      EntityID: 'ent-person',
      EntityName: 'Contacts',
      RecordID: 'contact-ann',
      DisplayName: 'Ann',
      MatchedText: 'Ann',
      State: 'Confirmed',
    };

    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      const ctrl = new MJInboxThreadDetailController({
        Thread: makeTeamsThread({ Messages: [msg], EntityLinks: [entityLink] }),
        OnNotifyInfo: infoSpy,
        OnNotifyError: errorSpy,
      });
      ctrl.Mount(host);

      // Inline link highlights standalone "Ann", NOT "Ann" inside "Annual"
      const body = host.querySelector('[data-testid="inbox-chat-body-msg-wb-copy"]')!;
      const inlineButtons = Array.from(body.querySelectorAll<HTMLButtonElement>('button.mj-inbox-inline-entity-btn'));
      expect(inlineButtons).toHaveLength(1);
      expect(inlineButtons[0]!.textContent).toBe('Ann');
      expect(body.textContent).toContain('Annual review');

      // Date separator exposes accessible label
      const dateSep = host.querySelector('[data-testid="inbox-chat-date-sep"]')!;
      expect(dateSep.getAttribute('role')).toBe('separator');
      expect(dateSep.getAttribute('aria-label')?.trim().length).toBeGreaterThan(0);

      // Copy action without clipboard MUST report failure via OnNotifyError and NEVER claim success
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-more-msg-wb-copy"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-copy-msg-wb-copy"]')!.click();
      expect(infoSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/clipboard/i));

      ctrl.Destroy();
    } finally {
      if (origClipboard) {
        Object.defineProperty(navigator, 'clipboard', origClipboard);
      }
    }
  });

  it('snaps chat scroll to bottom once an unhydrated thread hydrates with messages and preserves reading position when scrolled up', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const baseMs = Date.parse('2026-12-28T10:00:00.000Z');
    const makeSeries = (count: number) =>
      Array.from({ length: count }, (_, idx) =>
        makeTeamsMessage({
          ID: `m-${idx + 1}`,
          SentOrReceivedAt: new Date(baseMs + idx * 60_000).toISOString(),
          BodyHTML: `<p>Turn ${idx + 1}</p>`,
          BodyPlainText: `Turn ${idx + 1}`,
        }),
      );

    // 1. Mount unhydrated chat thread with 0 messages inside a scrollable host
    const unhydrated = makeTeamsThread({ Messages: [], MessageCount: 35 });
    let mockScrollHeight = 1400;
    const mockClientHeight = 500;
    Object.defineProperty(host, 'scrollHeight', { configurable: true, get: () => mockScrollHeight });
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => mockClientHeight });
    host.scrollTop = 0;

    const ctrl = new MJInboxThreadDetailController({ Thread: unhydrated });
    ctrl.Mount(host);

    // 2. Hydrate with 35 messages -> MUST snap to bottom (not stuck at 0!)
    ctrl.Update({ Thread: makeTeamsThread({ Messages: makeSeries(35), MessageCount: 35 }) });
    expect(host.scrollTop).toBe(mockScrollHeight);
    expect(host.querySelectorAll('.mj-inbox-chat-row')).toHaveLength(20);
    expect(host.querySelector('[data-testid="inbox-msg-m-16"]')).not.toBeNull();

    // 3. User scrolls up to read history -> 3 new messages arrive -> top message m-16 stays pinned!
    host.scrollTop = 100;
    mockScrollHeight = 1520;
    ctrl.Update({ Thread: makeTeamsThread({ Messages: makeSeries(38), MessageCount: 38 }) });
    expect(host.querySelectorAll('.mj-inbox-chat-row')).toHaveLength(23);
    expect(host.querySelector('[data-testid="inbox-msg-m-16"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-msg-m-38"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('submits mid-text Enter cleanly without splitting, ignores Enter inside <li>, restores focus after send, and renders stale recipients banner in chat mode', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sendSpy = vi.fn(async () => ({
      Success: true,
      ThreadID: 'thr-teams-icf',
      MessageID: 'sent-chat-mid',
      OutboxState: 'Sent' as const,
    }));

    const initialThread = makeTeamsThread();
    const ctrl = new MJInboxComposerController({
      Thread: initialThread,
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: sendSpy,
    });
    ctrl.Mount(host);

    const surface = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    surface.focus();
    surface.value = 'Hello world';
    surface.dispatchEvent(new Event('input'));

    // Place caret in the middle ("Hello| world") and press Enter -> must send verbatim without splitting
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    let firstTextNode: Text | null = null;
    let cur = walker.nextNode();
    while (cur) {
      if ((cur.nodeValue ?? '').includes('Hello world')) {
        firstTextNode = cur as Text;
        break;
      }
      cur = walker.nextNode();
    }
    const sel = window.getSelection();
    if (firstTextNode && sel) {
      const range = document.createRange();
      range.setStart(firstTextNode, 5);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    const enterEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    surface.dispatchEvent(enterEvt);
    expect(enterEvt.defaultPrevented).toBe(true);
    await flushMicrotasks();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0]![0].BodyPlainText).toBe('Hello world');

    // Focus restored to composer surface after async send completes
    const postSendSurface = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(document.activeElement === postSendSurface || postSendSurface.contains(document.activeElement)).toBe(true);

    // Enter inside a <li> MUST NOT submit prematurely
    const ul = document.createElement('ul');
    const li = document.createElement('li');
    li.textContent = 'Item one';
    ul.appendChild(li);
    postSendSurface.appendChild(ul);
    if (sel) {
      const liRange = document.createRange();
      liRange.setStart(li.firstChild!, 4);
      liRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(liRange);
    }
    const listEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    li.dispatchEvent(listEnter);
    await flushMicrotasks();
    expect(sendSpy).toHaveBeenCalledTimes(1);

    // InsertQuotedMessage preserves existing rich HTML and moves caret to end
    ctrl.SetDraftBody('Existing bold note', '<p><strong>Existing</strong> bold note</p>');
    ctrl.InsertQuotedMessage('Marcus Chen', 'Lock Booth A12');
    const draftAfterQuote = ctrl.GetDraftSnapshot()!;
    expect(draftAfterQuote.BodyHTML).toContain('<strong>Existing</strong>');
    expect(draftAfterQuote.BodyHTML).toContain('<blockquote>');
    expect(draftAfterQuote.BodyPlainText).toContain('> Marcus Chen: Lock Booth A12');
    const caretAfterQuote = window.getSelection();
    expect(caretAfterQuote?.isCollapsed).toBe(true);
    const surfaceAfterQuote = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(caretAfterQuote?.anchorNode).toBe(surfaceAfterQuote);
    expect(caretAfterQuote?.anchorOffset).toBe(surfaceAfterQuote.childNodes.length);

    // Stale recipients banner renders in compact chat mode when thread participants change with non-empty draft
    const updatedThread = makeTeamsThread({
      Participants: [
        ...initialThread.Participants,
        { Name: 'Priya Nair', Address: 'priya@cheese-federation.org', IsExternal: false },
      ],
      Messages: [
        ...initialThread.Messages,
        makeTeamsMessage({
          ID: 'msg-new-participant',
          SenderName: 'Priya Nair',
          SenderAddress: 'priya@cheese-federation.org',
          BodyPlainText: 'Looping myself in.',
        }),
      ],
    });
    ctrl.Update({ Thread: updatedThread });
    expect(host.querySelector('[data-testid="inbox-composer-recipients-changed"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('estimates short HTML email height accurately for blank lines, headings, <hr>, and strips unclosed comments in linear time', () => {
    const singleLine = EstimateSandboxedHtmlHeightPx('<p>Confirmed!</p>');
    const withBlankLinesAndHeading = EstimateSandboxedHtmlHeightPx(
      '<h2>ICF Pavilion</h2><p>Line 1</p><br><br><hr><p>Line 2</p>',
    );
    expect(withBlankLinesAndHeading).toBeGreaterThan(singleLine + 40);

    // Adversarial 80KB unclosed HTML comment completes in linear time (< 50ms)
    const hostileComment = `<!--${'a'.repeat(80_000)}`;
    const start = performance.now();
    const h = EstimateSandboxedHtmlHeightPx(hostileComment);
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(50);
    expect(h).toBeGreaterThanOrEqual(44);
  });

  it('keeps chat editor enabled and focused during slow in-flight send so follow-up typing never drops focus to <body>, and restores draft/focus on failure or cancel (H1, L3)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveSend!: (res: { Success: boolean; ThreadID: string; MessageID: string; OutboxState: 'Sent' | 'None'; ErrorMessage?: string }) => void;
    const sendSpy = vi.fn(
      () =>
        new Promise<{ Success: boolean; ThreadID: string; MessageID: string; OutboxState: 'Sent' | 'None'; ErrorMessage?: string }>((resolve) => {
          resolveSend = resolve;
        }),
    );

    const ctrl = new MJInboxComposerController({
      Thread: makeTeamsThread(),
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: sendSpy,
    });
    ctrl.Mount(host);

    const surface = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    surface.focus();
    surface.value = 'On my way';
    surface.dispatchEvent(new Event('input'));

    // Trigger send via Enter while network request stays pending
    const enterEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    surface.dispatchEvent(enterEvt);
    expect(sendSpy).toHaveBeenCalledTimes(1);

    // Editor MUST remain mounted, enabled, focused, and optimistically cleared while sending!
    const liveSurface = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    expect(liveSurface).toBe(surface);
    expect(document.activeElement === liveSurface || liveSurface.contains(document.activeElement)).toBe(true);
    expect(liveSurface.value).toBe('');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.disabled).toBe(true);

    // User immediately types follow-up while first send is still in flight -> preserved cleanly!
    liveSurface.value = 'see you shortly';
    liveSurface.dispatchEvent(new Event('input'));
    resolveSend({ Success: true, ThreadID: 'thr-teams-icf', MessageID: 'sent-1', OutboxState: 'Sent' });
    await flushMicrotasks();

    expect(ctrl.GetDraftSnapshot()?.BodyPlainText).toBe('see you shortly');
    expect(document.activeElement === liveSurface || liveSurface.contains(document.activeElement)).toBe(true);

    // Send failure restores the optimistically cleared draft when editor is empty AND keeps focus
    const failSend = vi.fn(async () => ({
      Success: false,
      OutboxState: 'None' as const,
      ErrorMessage: 'Network timeout',
    }));
    ctrl.Update({ OnSendReply: failSend });
    const surfaceBeforeFail = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    surfaceBeforeFail.focus();
    surfaceBeforeFail.value = 'Retry this message';
    surfaceBeforeFail.dispatchEvent(new Event('input'));
    surfaceBeforeFail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flushMicrotasks();

    expect(ctrl.GetDraftSnapshot()?.BodyPlainText).toBe('Retry this message');
    const surfaceAfterFail = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(document.activeElement === surfaceAfterFail || surfaceAfterFail.contains(document.activeElement)).toBe(true);

    // Expanded chat composer keeps formatting toolbar collapsed by default with the Aa toggle accessible
    expect(host.querySelector('[data-testid="inbox-chat-format-toggle"]')).not.toBeNull();
    ctrl.Update({ IsExpanded: true });
    const expandedFmtToggle = host.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-format-toggle"]');
    expect(expandedFmtToggle).not.toBeNull();
    expect(expandedFmtToggle?.getAttribute('aria-expanded')).toBe('false');

    ctrl.Destroy();
  });

  it('renders plain-text HTML tag mentions safely, preserves line breaks & inline runs in PlainTextSummary, shows media indicator alongside text, and preserves deep text (M4, M5, M8, L2)', () => {
    // M4: Plain-text message (no BodyHTML) mentioning HTML tags MUST render as text, not "(Empty message)"
    const plainTagRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '',
      BodyPlainText: 'Wrap the header in a <div> and add a <br> after it',
    });
    expect(plainTagRes.HasBodyContent).toBe(true);
    const h1 = document.createElement('div');
    h1.appendChild(plainTagRes.Fragment);
    expect(h1.textContent).toBe('Wrap the header in a <div> and add a <br> after it');
    expect(h1.querySelector('div, br')).toBeNull();

    // M5: PlainTextSummary preserves <br> and <li> newlines without breaking inline formatting onto new lines
    const brRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<p>Line one<br>Line two</p>',
      BodyPlainText: '',
    });
    expect(brRes.PlainTextSummary).toBe('Line one\nLine two');

    const listRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<ul><li>Alpha</li><li>Beta</li></ul>',
      BodyPlainText: '',
    });
    expect(listRes.PlainTextSummary).toBe('Alpha\nBeta');

    const inlineRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<p>Hello <strong>team</strong>, please review</p>',
      BodyPlainText: '',
    });
    expect(inlineRes.PlainTextSummary).toBe('Hello team, please review');

    // M8: Message with BOTH text and stripped <img> displays text AND media placeholder
    const host = document.createElement('div');
    document.body.appendChild(host);
    const mixedMsg = makeTeamsMessage({
      ID: 'msg-mixed-media',
      BodyHTML: '<p>See the booth layout chart:</p><img src="https://example.org/chart.png" />',
      BodyPlainText: 'See the booth layout chart:',
    });
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeTeamsThread({ Messages: [mixedMsg] }),
    });
    ctrl.Mount(host);
    expect(host.querySelector('[data-testid="inbox-chat-body-msg-mixed-media"]')?.textContent).toContain(
      'See the booth layout chart:',
    );
    expect(host.querySelector('[data-testid="inbox-chat-media-placeholder-msg-mixed-media"]')).not.toBeNull();
    ctrl.Destroy();

    // L2: Text nested >48 levels deep is preserved as plain text instead of vanishing (even 120 levels deep!)
    const deepHtml = `${'<div>'.repeat(120)}Deeply nested pavilion note${'</div>'.repeat(120)}`;
    const deepRes = ParseAndSanitizeChatMessage(document, { BodyHTML: deepHtml, BodyPlainText: '' });
    expect(deepRes.HasBodyContent).toBe(true);
    const h2 = document.createElement('div');
    h2.appendChild(deepRes.Fragment);
    expect(h2.textContent).toContain('Deeply nested pavilion note');

    // L6 & R4-L4: Copy/Quote PlainTextSummary preserves leading indentation inside <pre> blocks
    // AND does not emit extra blank lines for pretty-printed HTML between <p> and <ul>
    const preRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<pre>    if x:\n        return "A12"</pre>',
      BodyPlainText: '',
    });
    expect(preRes.PlainTextSummary).toBe('    if x:\n        return "A12"');

    const prettyListRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<p>Checklist:</p>\n  <ul>\n    <li>Power drop</li>\n    <li>Signage</li>\n  </ul>',
      BodyPlainText: '',
    });
    expect(prettyListRes.PlainTextSummary).toBe('Checklist:\nPower drop\nSignage');

    // R5-L1: <pre> ending in a whitespace-only indented line does NOT bleed indentation into the following <p>
    const preTrailingWsRes = ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<pre>    if x:\n        return 1\n    </pre><p>After</p>',
      BodyPlainText: '',
    });
    expect(preTrailingWsRes.PlainTextSummary).toBe('    if x:\n        return 1\nAfter');

    // R4-L3: Copying <pre> message preserves first-line leading spaces verbatim in clipboard.writeText
    const writtenTexts: string[] = [];
    const origClip = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (txt: string) => {
          writtenTexts.push(txt);
        },
      },
    });
    try {
      const preHost = document.createElement('div');
      document.body.appendChild(preHost);
      const preMsg = makeTeamsMessage({
        ID: 'msg-pre-copy',
        BodyHTML: '<pre>    if x:\n        return 1</pre>',
        BodyPlainText: '',
      });
      const preCtrl = new MJInboxThreadDetailController({
        Thread: makeTeamsThread({ Messages: [preMsg] }),
      });
      preCtrl.Mount(preHost);
      preHost.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-more-msg-pre-copy"]')!.click();
      preHost.querySelector<HTMLButtonElement>('[data-testid="inbox-chat-action-copy-msg-pre-copy"]')!.click();
      expect(writtenTexts).toEqual(['    if x:\n        return 1']);
      preCtrl.Destroy();
    } finally {
      if (origClip) Object.defineProperty(navigator, 'clipboard', origClip);
    }
  });

  it('keeps separate paragraphs when merging real editor bare-inline HTML + multi-paragraph plain text on failed send, clears IsDraftingAI, and re-reconciles stale recipients (R4 M1, L1, L2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveFail!: (res: { Success: boolean; OutboxState: 'None'; ErrorMessage: string }) => void;
    const failSend = vi.fn(
      () =>
        new Promise<{ Success: boolean; OutboxState: 'None'; ErrorMessage: string }>((r) => {
          resolveFail = r;
        }),
    );

    const baseThread = makeTeamsThread({ ID: 'thr-merge-html' });
    const ctrl = new MJInboxComposerController({
      Thread: baseThread,
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: failSend,
    });
    ctrl.Mount(host);

    // Seed bare single-line editor HTML (no <p> wrapper, matching @memberjunction/html-editor-core)
    ctrl.SetDraftBody('Booth A12 is confirmed', 'Booth A12 is confirmed');
    const surf = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    surf.focus();
    surf.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(failSend).toHaveBeenCalledTimes(1);

    // While send is in flight: (a) type bare-inline follow-up HTML, AND (b) new participant joins chat
    ctrl.SetDraftBody('Can you send the invoice?', 'Can you send the invoice?');
    const joinedThread = makeTeamsThread({
      ID: 'thr-merge-html',
      Participants: [
        ...baseThread.Participants,
        { Name: 'Priya Nair', Address: 'priya@cheese-federation.org', IsExternal: false },
      ],
      Messages: [
        ...baseThread.Messages,
        makeTeamsMessage({
          ID: 'msg-joined',
          ThreadID: 'thr-merge-html',
          SenderName: 'Priya Nair',
          SenderAddress: 'priya@cheese-federation.org',
          BodyPlainText: 'Joining the thread!',
        }),
      ],
    });
    ctrl.Update({ Thread: joinedThread });

    // Send fails -> MUST keep separate <p> blocks (never "confirmedCan you") AND show stale-recipients banner!
    resolveFail({ Success: false, OutboxState: 'None', ErrorMessage: 'Timeout' });
    await flushMicrotasks();

    const merged = ctrl.GetDraftSnapshot()!;
    expect(merged.BodyHTML).toContain('<p>Booth A12 is confirmed</p>');
    expect(merged.BodyHTML).toContain('<p>Can you send the invoice?</p>');
    expect(merged.BodyHTML).not.toContain('confirmedCan');
    expect(merged.IsDraftingAI).toBe(false);
    expect(host.querySelector('[data-testid="inbox-composer-recipients-changed"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('surfaces stale-recipients banner and external confirmation checkbox when an external vendor joins mid-send and NO follow-up was typed (R5 M1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let resolveAttempt!: (res: { Success: boolean; OutboxState: 'None'; ErrorCode?: string; ErrorMessage?: string; AudienceHash?: string }) => void;
    const mockSend = vi.fn(
      () =>
        new Promise<{ Success: boolean; OutboxState: 'None'; ErrorCode?: string; ErrorMessage?: string; AudienceHash?: string }>((r) => {
          resolveAttempt = r;
        }),
    );

    const internalThread = makeTeamsThread({ ID: 'thr-vendor-join', IsExternalAudience: false });
    const ctrl = new MJInboxComposerController({
      Thread: internalThread,
      Governance: {
        ...makeGovernance(),
        EffectivePolicy: {
          ...makeGovernance().EffectivePolicy,
          RequireExternalSendConfirm: true,
        },
      },
      RequireExternalConfirmation: true,
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: mockSend,
    });
    ctrl.Mount(host);

    // Type message and send — do NOT type any follow-up while in flight!
    ctrl.SetDraftBody('Internal budget numbers', 'Internal budget numbers');
    const surf = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    surf.focus();
    surf.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(mockSend).toHaveBeenCalledTimes(1);

    // While send is in flight (composer is blank), an external vendor joins the chat!
    const threadWithExternalVendor = makeTeamsThread({
      ID: 'thr-vendor-join',
      IsExternalAudience: true,
      Participants: [
        ...internalThread.Participants,
        { Name: 'External Vendor', Address: 'vendor@outside-partner.example', IsExternal: true },
      ],
      Messages: [
        ...internalThread.Messages,
        makeTeamsMessage({
          ID: 'msg-vendor-joined',
          ThreadID: 'thr-vendor-join',
          SenderName: 'External Vendor',
          SenderAddress: 'vendor@outside-partner.example',
          IsExternalAudience: true,
          BodyPlainText: 'Hello everyone!',
        }),
      ],
    });
    ctrl.Update({ Thread: threadWithExternalVendor });

    // Case 1: Send fails -> stale-recipients banner MUST appear even though no follow-up was typed!
    resolveAttempt({ Success: false, OutboxState: 'None', ErrorMessage: 'Temporary network error' });
    await flushMicrotasks();
    expect(ctrl.GetDraftSnapshot()?.BodyPlainText).toBe('Internal budget numbers');
    expect(host.querySelector('[data-testid="inbox-composer-recipients-changed"]')).not.toBeNull();

    // Case 2: Retry returns server ExternalSendConfirmationRequired -> MUST refresh recipients,
    // show external confirmation checkbox unchecked, and disable Send until explicitly confirmed!
    const retrySurf = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    retrySurf.focus();
    retrySurf.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(mockSend).toHaveBeenCalledTimes(2);
    resolveAttempt({
      Success: false,
      OutboxState: 'None',
      ErrorCode: 'EXTERNAL_SEND_CONFIRMATION_REQUIRED',
      ErrorMessage: 'External recipients detected — ExternalAcknowledged confirmation required',
      AudienceHash: 'hmac-new-vendor-hash',
    });
    await flushMicrotasks();

    const ackCheckbox = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]');
    expect(ackCheckbox).not.toBeNull();
    expect(ackCheckbox!.checked).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.disabled).toBe(true);

    ctrl.Destroy();
  });

  it('preserves manually edited email Reply recipients on external refusal, restores stale key across inactive thread switch, and forces external checkbox even when local recipients are still internal (R6 H1, M1, M2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    // 1. R6-H1: Email Reply with manually added external recipient + BCC MUST keep edited recipients after server refusal
    const emailThread: InboxThreadModel = {
      ...makeTeamsThread({
        ID: 'thr-email-edit',
        AccountID: 'acct-outlook',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook',
        ChannelDriverClass: 'OutlookGraph',
        ChannelShape: 'Mail',
        SourceChannelKind: 'Email',
        IsExternalAudience: false,
      }),
      Messages: [
        makeTeamsMessage({
          ID: 'emsg-1',
          ThreadID: 'thr-email-edit',
          SourceChannelKind: 'Email',
          SenderName: 'Marcus Chen',
          SenderAddress: 'marcus@cheese-federation.org',
          IsExternalAudience: false,
        }),
      ],
    };
    const emailSend = vi.fn(async () => ({
      Success: false,
      OutboxState: 'None' as const,
      ErrorMessage: 'External recipients detected — ExternalAcknowledged confirmation required',
      AudienceHash: 'hmac-email-ext-1',
    }));
    const emailCtrl = new MJInboxComposerController({
      Thread: emailThread,
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: emailSend,
    });
    emailCtrl.Mount(host);

    const baseEmailDraft = emailCtrl.GetDraftSnapshot()!;
    emailCtrl.RestoreDraft(
      {
        ...baseEmailDraft,
        To: [
          { Name: 'External Vendor', Address: 'vendor@outside.example', Role: 'To', IsExternal: true },
        ],
        BCC: [
          { Name: 'Audit Archive', Address: 'audit@cheese-federation.org', Role: 'BCC', IsExternal: false },
        ],
        BodyPlainText: 'Please review attached invoice.',
      },
      { Force: true },
    );
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();

    const afterRefusal = emailCtrl.GetDraftSnapshot()!;
    // Manually edited To & BCC MUST survive untouched (NOT reset back to Marcus Chen!)
    expect(afterRefusal.To.map((r) => r.Address)).toEqual(['vendor@outside.example']);
    expect(afterRefusal.BCC.map((r) => r.Address)).toEqual(['audit@cheese-federation.org']);
    expect(host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')?.checked).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.disabled).toBe(true);
    emailCtrl.Destroy();

    // 2. R6-M2: Server refuses chat send for external audience BEFORE local thread updates (preview fails)
    // -> checkbox MUST STILL appear unchecked and Send MUST be disabled!
    const chatLocalInternal = makeTeamsThread({
      ID: 'thr-r6-m2',
      IsExternalAudience: false,
      AudienceHash: 'hmac-initial-internal',
    });
    const m2Send = vi.fn(async () => ({
      Success: false,
      OutboxState: 'None' as const,
      ErrorMessage: 'External recipients detected — ExternalAcknowledged confirmation required',
      AudienceHash: 'hmac-server-only-vendor',
    }));
    const m2Ctrl = new MJInboxComposerController({
      Thread: chatLocalInternal,
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: m2Send,
      OnPreviewAudience: async () => ({ Success: false, Recipients: [], AudienceHash: '' }),
    });
    m2Ctrl.Mount(host);
    m2Ctrl.SetDraftBody('Sensitive schedule', 'Sensitive schedule');
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    expect(host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')?.checked).toBe(false);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.disabled).toBe(true);
    m2Ctrl.Destroy();

    // 3. R6-M1: Vendor joins mid-send while user switches away to Thread B -> send fails -> user returns
    // -> stale-recipients warning banner MUST appear!
    let resolveInactiveFail!: (res: { Success: boolean; OutboxState: 'None'; ErrorMessage: string }) => void;
    const m1Send = vi.fn(
      () =>
        new Promise<{ Success: boolean; OutboxState: 'None'; ErrorMessage: string }>((r) => {
          resolveInactiveFail = r;
        }),
    );
    const thrA = makeTeamsThread({ ID: 'thr-r6-a', IsExternalAudience: false });
    const thrB = makeTeamsThread({ ID: 'thr-r6-b', Subject: 'Other Chat' });
    const m1Ctrl = new MJInboxComposerController({
      Thread: thrA,
      Governance: makeGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: m1Send,
    });
    m1Ctrl.Mount(host);
    m1Ctrl.SetDraftBody('Internal pricing', 'Internal pricing');
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();

    // Vendor joins thrA while blank, THEN user switches away to thrB BEFORE send fails
    const thrAWithVendor = makeTeamsThread({
      ID: 'thr-r6-a',
      IsExternalAudience: true,
      Participants: [
        ...thrA.Participants,
        { Name: 'Outside Vendor', Address: 'vendor@outside.example', IsExternal: true },
      ],
      Messages: [
        ...thrA.Messages,
        makeTeamsMessage({
          ID: 'msg-r6-vendor',
          ThreadID: 'thr-r6-a',
          SenderName: 'Outside Vendor',
          SenderAddress: 'vendor@outside.example',
          IsExternalAudience: true,
          BodyPlainText: 'Hi team',
        }),
      ],
    });
    m1Ctrl.Update({ Thread: thrAWithVendor });
    m1Ctrl.Update({ Thread: thrB });

    resolveInactiveFail({ Success: false, OutboxState: 'None', ErrorMessage: 'Temporary failure' });
    await flushMicrotasks();

    // Switch back to thrA (with vendor) -> MUST show stale-recipients banner!
    m1Ctrl.Update({ Thread: thrAWithVendor });
    expect(host.querySelector('[data-testid="inbox-composer-recipients-changed"]')).not.toBeNull();
    m1Ctrl.Destroy();
  });

  it('refocuses chat editor on Send button click before disabling Send, clears attachment chip, merges original+follow-up on failure, preserves follow-up across thread switch, and syncs external checkbox (R3 H1, H2, M3, M4, L8)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    // 1. Click Send (not Enter) during slow send -> focus moves immediately back to editor before sendBtn disables,
    //    attachment chip disappears immediately, AND failure merges BOTH original + follow-up!
    let resolveSlow!: (res: { Success: boolean; ThreadID?: string; MessageID?: string; OutboxState: 'Sent' | 'None'; ErrorMessage?: string }) => void;
    const slowSend = vi.fn(
      () =>
        new Promise<{ Success: boolean; ThreadID?: string; MessageID?: string; OutboxState: 'Sent' | 'None'; ErrorMessage?: string }>((r) => {
          resolveSlow = r;
        }),
    );

    const threadA = makeTeamsThread({
      ID: 'thr-chat-a',
      IsExternalAudience: true,
      Participants: [
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
        { Name: 'External Partner', Address: 'partner@artisan-creamery.example', IsExternal: true },
      ],
      Messages: [
        makeTeamsMessage({
          ID: 'msg-ext-1',
          ThreadID: 'thr-chat-a',
          SenderName: 'External Partner',
          SenderAddress: 'partner@artisan-creamery.example',
          IsExternalAudience: true,
        }),
      ],
    });
    const threadB = makeTeamsThread({ ID: 'thr-chat-b', Subject: 'Secondary Crew' });

    const ctrl = new MJInboxComposerController({
      Thread: threadA,
      Governance: {
        ...makeGovernance(),
        EffectivePolicy: {
          ...makeGovernance().EffectivePolicy,
          RequireExternalSendConfirm: true,
        },
      },
      RequireExternalConfirmation: true,
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: slowSend,
    });
    ctrl.Mount(host);

    // Seed body + attachment + check external ack checkbox
    ctrl.SetDraftBody('ORIGINAL', null);
    const snapshotWithAtt = ctrl.GetDraftSnapshot()!;
    ctrl.RestoreDraft(
      {
        ...snapshotWithAtt,
        ExternalAcknowledged: true,
        Attachments: [
          {
            ID: 'att-1',
            FileName: 'budget.xlsx',
            MimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            SizeBytes: 2048,
            ContentBase64: 'UEsDBBQ=',
          },
        ],
      },
      { Force: true },
    );
    expect(host.querySelector('[data-testid="inbox-composer-attachments"]')).not.toBeNull();

    const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!;
    const ackBox = host.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]')!;
    ackBox.click();
    expect(ackBox.checked).toBe(true);
    // Simulate real browser click: focus lands on sendBtn first, then click fires
    sendBtn.focus();
    sendBtn.click();

    // H1: focus moved into editor BEFORE sendBtn became disabled (never fell to <body>!)
    const surface = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    expect(sendBtn.disabled).toBe(true);
    expect(document.activeElement === surface || surface.contains(document.activeElement)).toBe(true);
    // M4: sent attachment chip removed immediately from DOM
    expect(host.querySelector('[data-testid="inbox-composer-attachments"]')).toBeNull();
    // L8: external ack checkbox unchecked in sync with reset ExternalAcknowledged
    expect(ackBox.checked).toBe(false);

    // Type follow-up while send is in flight, then fail the send -> H2: BOTH texts merged, neither lost!
    surface.value = 'and also check power';
    surface.dispatchEvent(new Event('input'));
    resolveSlow({ Success: false, OutboxState: 'None', ErrorMessage: 'Network timeout' });
    await flushMicrotasks();

    const mergedDraft = ctrl.GetDraftSnapshot()!;
    expect(mergedDraft.BodyPlainText).toContain('ORIGINAL');
    expect(mergedDraft.BodyPlainText).toContain('and also check power');
    expect(mergedDraft.Attachments).toHaveLength(1);
    expect(mergedDraft.Attachments[0]!.FileName).toBe('budget.xlsx');

    // M3: Send succeeds AFTER switching to another thread -> follow-up typed before switch is preserved!
    let resolveSwitchSend!: (res: { Success: boolean; ThreadID?: string; MessageID?: string; OutboxState: 'Sent' | 'None' }) => void;
    const switchSend = vi.fn(
      () =>
        new Promise<{ Success: boolean; ThreadID?: string; MessageID?: string; OutboxState: 'Sent' | 'None' }>((r) => {
          resolveSwitchSend = r;
        }),
    );
    ctrl.Update({ Thread: threadB, OnSendReply: switchSend });
    const surfB = host.querySelector<HTMLElement & { value: string }>('[data-testid="inbox-composer-textarea"]')!;
    surfB.focus();
    surfB.value = 'First message';
    surfB.dispatchEvent(new Event('input'));
    surfB.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    // Immediately type follow-up on Thread B, then switch away to Thread A before send finishes
    surfB.value = 'Follow-up after switch';
    surfB.dispatchEvent(new Event('input'));
    ctrl.Update({ Thread: threadA });

    resolveSwitchSend({ Success: true, ThreadID: 'thr-chat-b', MessageID: 'sent-b-1', OutboxState: 'Sent' });
    await flushMicrotasks();

    // Switch back to Thread B -> follow-up MUST still be intact!
    ctrl.Update({ Thread: threadB });
    expect(ctrl.GetDraftSnapshot()?.BodyPlainText).toBe('Follow-up after switch');

    ctrl.Destroy();
  });

  it('runs in linear time on adversarial repeated open tags and ignores pretty-printed HTML indentation in email height estimation (M6, M7)', () => {
    // M6: Linear time against 30,000 repeated unclosed tags
    const t0 = performance.now();
    ParseAndSanitizeChatMessage(document, {
      BodyHTML: '<p><img src="x" /></p>',
      BodyPlainText: '<p '.repeat(30_000),
    });
    EstimateSandboxedHtmlHeightPx('<hr '.repeat(30_000));
    EstimateSandboxedHtmlHeightPx('<head>'.repeat(30_000));
    expect(performance.now() - t0).toBeLessThan(250);

    // M7: Pretty-printed 5-row HTML table is NOT inflated by source indentation newlines
    const prettyTable = `<table>\n${Array.from(
      { length: 5 },
      (_, i) => `  <tr>\n    <td>Booth A${i + 1}</td>\n    <td>Confirmed</td>\n  </tr>`,
    ).join('\n')}\n</table>`;
    const tableHeight = EstimateSandboxedHtmlHeightPx(prettyTable);
    expect(tableHeight).toBeGreaterThanOrEqual(120);
    expect(tableHeight).toBeLessThan(260);
  });

  it('pins scroll window across the 20-message boundary when scrolled up and snaps to bottom for new self messages (M2, L1)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const baseMs = Date.parse('2026-12-28T10:00:00.000Z');
    const makeSeries = (count: number) =>
      Array.from({ length: count }, (_, idx) =>
        makeTeamsMessage({
          ID: `pin-${idx + 1}`,
          Direction: 'Inbound',
          SenderName: 'Marcus Chen',
          SenderAddress: 'marcus@cheese-federation.org',
          SentOrReceivedAt: new Date(baseMs + idx * 60_000).toISOString(),
          BodyHTML: `<p>Msg ${idx + 1}</p>`,
          BodyPlainText: `Msg ${idx + 1}`,
        }),
      );

    let mockScrollHeight = 1200;
    const mockClientHeight = 500;
    Object.defineProperty(host, 'scrollHeight', { configurable: true, get: () => mockScrollHeight });
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => mockClientHeight });

    // Start at exactly 20 messages (not yet truncated), scroll up to top, then receive 1 inbound message -> 21
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeTeamsThread({ Messages: makeSeries(20), MessageCount: 20 }),
      CurrentUserAddress: 'claire@cheese-federation.org',
    });
    ctrl.Mount(host);
    host.scrollTop = 50; // scrolled up while reading pin-1
    mockScrollHeight = 1260;

    ctrl.Update({ Thread: makeTeamsThread({ Messages: makeSeries(21), MessageCount: 21 }) });
    // M2: pin-1 MUST NOT be evicted! All 21 rows remain visible so scroll stays pinned
    expect(host.querySelectorAll('.mj-inbox-chat-row')).toHaveLength(21);
    expect(host.querySelector('[data-testid="inbox-msg-pin-1"]')).not.toBeNull();
    expect(host.scrollTop).toBe(50);

    // L1: User sends their own outbound message while scrolled up -> MUST snap to bottom!
    const withSelfSent = [
      ...makeSeries(21),
      makeTeamsMessage({
        ID: 'pin-self-22',
        Direction: 'Outbound',
        SenderName: 'Claire Dubois',
        SenderAddress: 'claire@cheese-federation.org',
        SentOrReceivedAt: new Date(baseMs + 22 * 60_000).toISOString(),
        BodyHTML: '<p>Just sent this!</p>',
        BodyPlainText: 'Just sent this!',
      }),
    ];
    mockScrollHeight = 1320;
    ctrl.Update({ Thread: makeTeamsThread({ Messages: withSelfSent, MessageCount: 22 }) });
    expect(host.scrollTop).toBe(1320);

    ctrl.Destroy();
  });
});
