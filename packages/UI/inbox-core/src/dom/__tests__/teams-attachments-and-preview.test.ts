// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InferAttachmentMimeType,
  InferAttachmentSourceLabel,
  ResolveAttachmentFileTypeBadge,
  ValidateSafeHttpsUrl,
} from '../../engines/attachment-preview.engine.js';
import { ComputeInboxThreadRowFingerprint } from '../../engines/fingerprint.engine.js';
import {
  HasVisibleHtmlContent,
  SanitizeInboxChannelHtml,
  StripTeamsAttachmentPlaceholders,
  StripTeamsHostedContentImages,
} from '../../engines/message-format.engine.js';
import { ResolveThreadPreviewAttribution } from '../../engines/stream-state.engine.js';
import type { InboxAttachmentModel, InboxMessageModel, InboxThreadModel } from '../../types/inbox-models.js';
import { MJInboxAttachmentPreviewModalController } from '../attachment-preview-modal.controller.js';
import { SanitizeEmailHtml } from '../dom-helpers.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { MJInboxThreadListController } from '../thread-list.controller.js';

function makeBaseThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-teams-dm-marcus',
    AccountID: 'acc-teams-1',
    ChannelTypeID: 'ch-teams-1',
    ChannelDisplayName: 'Microsoft Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'Marcus Chen',
    Snippet: "Let's run both in parallel",
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    LastMessageDirection: 'Outbound',
    LastMessageSenderName: 'Claire Dubois',
    LastMessageSenderAddress: 'claire@cheese-federation.org',
    Participants: [
      { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-28T15:25:00.000Z',
    Status: 'Open',
    IsRead: true,
    UnreadCount: 0,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: true,
    MessageCount: 2,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [],
    ...overrides,
  };
}

function makeMessage(overrides: Partial<InboxMessageModel> = {}): InboxMessageModel {
  return {
    ID: 'msg-teams-pdf-1',
    ThreadID: 'thr-teams-dm-marcus',
    MessageKind: 'Original',
    Direction: 'Inbound',
    SourceChannelKind: 'Teams',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false }],
    Subject: 'Marcus Chen',
    BodyPlainText: 'Here is the pavilion floorplan PDF.',
    BodyHTML:
      '<div><attachment id="att-pdf-1"></attachment><p>Here is the pavilion floorplan PDF.</p></div>',
    SentOrReceivedAt: '2026-12-28T15:10:00.000Z',
    IsExternalAudience: false,
    Attachments: [
      {
        ID: 'att-pdf-1',
        FileName: 'icf-pavilion-floorplan.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 0,
        IsInline: false,
        ExternalUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
        AttachmentKind: 'Reference',
        SourceLabel: 'SharePoint',
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Bug 1 — Attachment URL security, MIME inference, <attachment> stripping, and attachment cards', () => {
  it('strictly validates https:// URLs and infers MIME types, source labels, and semantic file badges', () => {
    expect(ValidateSafeHttpsUrl('https://icf.sharepoint.com/sites/events/floorplan.pdf')).toBe(
      'https://icf.sharepoint.com/sites/events/floorplan.pdf',
    );
    expect(ValidateSafeHttpsUrl('javascript:alert(1)')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('http://icf.sharepoint.com/floorplan.pdf')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('vbscript:msgbox(1)')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('https://user:pass@icf.sharepoint.com/floorplan.pdf')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('//icf.sharepoint.com/floorplan.pdf')).toBeUndefined();

    expect(InferAttachmentMimeType('icf-pavilion-floorplan.pdf', 'reference')).toBe('application/pdf');
    expect(InferAttachmentMimeType('brief.docx', 'reference')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(InferAttachmentMimeType('budget.xlsx', 'reference')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(InferAttachmentMimeType('deck.pptx', 'reference')).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    expect(InferAttachmentMimeType('booth.png', 'reference')).toBe('image/png');

    expect(InferAttachmentSourceLabel('https://icf.sharepoint.com/sites/events/file.pdf')).toBe('SharePoint');
    expect(InferAttachmentSourceLabel('https://icf-my.sharepoint.com/personal/claire/file.pdf')).toBe('OneDrive');
    expect(InferAttachmentSourceLabel('https://icf.sharepoint.com/personal/claire/file.pdf')).toBe('OneDrive');

    expect(ResolveAttachmentFileTypeBadge('icf-pavilion-floorplan.pdf', 'application/pdf')).toEqual({
      Label: 'PDF',
      Tone: 'pdf',
    });
    expect(ResolveAttachmentFileTypeBadge('brief.docx')).toEqual({ Label: 'DOC', Tone: 'doc' });
    expect(ResolveAttachmentFileTypeBadge('budget.xlsx')).toEqual({ Label: 'XLS', Tone: 'xls' });
    expect(ResolveAttachmentFileTypeBadge('deck.pptx')).toEqual({ Label: 'PPT', Tone: 'ppt' });
    expect(ResolveAttachmentFileTypeBadge('booth.png')).toEqual({ Label: 'IMG', Tone: 'img' });
    expect(ResolveAttachmentFileTypeBadge('archive.bin')).toEqual({ Label: 'FILE', Tone: 'file' });
  });

  it('strips Teams <attachment> placeholder markup cleanly across sanitizers and detects empty attachment-only HTML', () => {
    const withText = '<div><div><attachment id="att-1"></attachment></div><p>Ready for review.</p></div>';
    expect(StripTeamsAttachmentPlaceholders(withText)).toBe('<div><p>Ready for review.</p></div>');
    expect(HasVisibleHtmlContent(withText)).toBe(true);
    expect(SanitizeInboxChannelHtml(withText)).not.toContain('<attachment');
    expect(SanitizeEmailHtml(withText)).not.toContain('<attachment');

    const attachmentOnly = '<div><attachment id="att-only"></attachment></div>';
    expect(StripTeamsAttachmentPlaceholders(attachmentOnly)).toBe('');
    expect(HasVisibleHtmlContent(attachmentOnly)).toBe(false);
  });

  it('renders crisp attachment cards with PDF/DOC/XLS/PPT/IMG badges, safe target="_blank" rel="noopener noreferrer" links, and rejects unsafe URLs in DOM', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const attachments: InboxAttachmentModel[] = [
      {
        ID: 'att-pdf',
        FileName: 'icf-pavilion-floorplan.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 0,
        ExternalUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
        AttachmentKind: 'Reference',
        SourceLabel: 'SharePoint',
      },
      {
        ID: 'att-docx',
        FileName: 'exhibitor-notes.docx',
        ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        SizeBytes: 42_500,
        ExternalUrl: 'https://icf-my.sharepoint.com/personal/marcus/exhibitor-notes.docx',
        AttachmentKind: 'Reference',
        SourceLabel: 'OneDrive',
      },
      {
        ID: 'att-evil',
        FileName: 'malicious.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 0,
        ExternalUrl: 'javascript:alert(1)',
        AttachmentKind: 'Reference',
      },
    ];

    const attachmentOnlyMsg = makeMessage({
      ID: 'msg-att-only',
      BodyPlainText: '',
      BodyHTML: '<div><attachment id="att-pdf"></attachment></div>',
      Attachments: attachments,
    });

    const thread = makeBaseThread({
      Messages: [attachmentOnlyMsg],
      IsHydrated: true,
    });

    const ctrl = new MJInboxThreadDetailController({ Thread: thread });
    ctrl.Mount(host);

    // Attachment-only Teams message must NOT render a blank 220px iframe or empty body div!
    expect(host.querySelector('iframe.mj-inbox-sandbox-frame')).toBeNull();
    expect(host.querySelector('.mj-inbox-msg-body')).toBeNull();

    // SharePoint PDF card renders as a safe external <a> link with PDF badge and SharePoint source hint
    const pdfCard = host.querySelector<HTMLAnchorElement>('[data-testid="inbox-msg-attachment-att-pdf"]')!;
    expect(pdfCard.tagName).toBe('A');
    expect(pdfCard.href).toBe('https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf');
    expect(pdfCard.target).toBe('_blank');
    expect(pdfCard.rel).toBe('noopener noreferrer');
    expect(pdfCard.querySelector('[data-testid="inbox-attachment-badge-att-pdf"]')?.textContent).toBe('PDF');
    expect(pdfCard.querySelector('[data-testid="inbox-attachment-badge-att-pdf"]')?.getAttribute('data-file-tone')).toBe('pdf');
    expect(pdfCard.textContent).toContain('icf-pavilion-floorplan.pdf');
    expect(pdfCard.textContent).toContain('SharePoint');
    expect(pdfCard.textContent).toContain('Open');

    // OneDrive DOCX card renders DOC badge + OneDrive + formatted size
    const docxCard = host.querySelector<HTMLAnchorElement>('[data-testid="inbox-msg-attachment-att-docx"]')!;
    expect(docxCard.tagName).toBe('A');
    expect(docxCard.querySelector('[data-testid="inbox-attachment-badge-att-docx"]')?.textContent).toBe('DOC');
    expect(docxCard.textContent).toContain('OneDrive');
    expect(docxCard.textContent).toContain('41.5 KB');

    // Malicious javascript: URL NEVER renders an <a> link and stays disabled!
    const evilCard = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-att-evil"]')!;
    expect(evilCard.tagName).toBe('BUTTON');
    expect(evilCard.disabled).toBe(true);
    expect(evilCard.getAttribute('href')).toBeNull();

    ctrl.Destroy();
  });

  it('Attachment Preview Modal displays a safe external Open link when GetAttachmentContent returns ExternalUrl without Base64Content', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const modal = new MJInboxAttachmentPreviewModalController({ IsOpen: false });
    modal.Mount(host);

    const fetcher = vi.fn(async () => ({
      Success: true,
      Name: 'icf-pavilion-floorplan.pdf',
      ContentType: 'application/pdf',
      ExternalUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
    }));

    modal.OpenAttachment(
      { ID: 'msg-1' },
      {
        ID: 'att-pdf',
        FileName: 'icf-pavilion-floorplan.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 0,
        AttachmentKind: 'Reference',
        SourceLabel: 'SharePoint',
      },
      fetcher,
    );

    await vi.waitFor(() => {
      const openLink = host.querySelector<HTMLAnchorElement>('[data-testid="inbox-att-preview-card-open-external"]');
      expect(openLink).not.toBeNull();
      expect(openLink!.href).toBe('https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf');
      expect(openLink!.target).toBe('_blank');
      expect(openLink!.rel).toBe('noopener noreferrer');
      expect(openLink!.textContent).toContain('Open in SharePoint');
    });

    modal.Destroy();
  });
});

describe('Bug 2 — Middle-rail thread preview attribution ("You: ") and read-state invariants', () => {
  it('prefixes "You: " on 1:1 Teams DM and Email threads when latest message is Outbound, without unread dot', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const teamsDmReply = makeBaseThread({
      ID: 'thr-dm-self',
      SenderName: 'Marcus Chen',
      Snippet: "Let's run both in parallel",
      LastMessageDirection: 'Outbound',
      LastMessageSenderName: 'Claire Dubois',
      IsRead: true,
      UnreadCount: 0,
    });
    const emailSelfReply = makeBaseThread({
      ID: 'thr-email-self',
      ChannelDriverClass: 'OutlookGraph',
      ChannelDisplayName: 'Outlook',
      ChannelShape: 'Mail',
      SourceChannelKind: 'Email',
      Subject: 'Pavilion Catering Contract',
      SenderName: 'Marcus Chen',
      Snippet: 'Signed and returned.',
      LastMessageDirection: 'Outbound',
      IsRead: true,
      UnreadCount: 0,
    });
    const teamsDmInbound = makeBaseThread({
      ID: 'thr-dm-inbound',
      SenderName: 'Marcus Chen',
      Snippet: 'Can you review the floorplan?',
      LastMessageDirection: 'Inbound',
      LastMessageSenderName: 'Marcus Chen',
      LastMessageSenderAddress: 'marcus@cheese-federation.org',
      IsRead: false,
      UnreadCount: 1,
    });

    const ctrl = new MJInboxThreadListController({
      Threads: [teamsDmReply, emailSelfReply, teamsDmInbound],
      ActiveView: 'inbox',
      SelectedThreadID: null,
      UnreadOnly: false,
      Density: 'comfortable',
      CurrentUserAddresses: ['claire@cheese-federation.org'],
    });
    ctrl.Mount(host);

    // 1. 1:1 Teams DM where You replied: header shows Marcus Chen, NO unread dot, snippet starts with "You: "
    const dmSelfRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-dm-self"]')!;
    expect(dmSelfRow.querySelector('.mj-inbox-thread-sender')?.textContent).toBe('Marcus Chen');
    expect(dmSelfRow.querySelector('.mj-inbox-unread-dot')).toBeNull();
    const dmSpeaker = dmSelfRow.querySelector<HTMLElement>('[data-testid="inbox-thread-snippet-speaker"]')!;
    expect(dmSpeaker.textContent).toBe('You: ');
    expect(dmSpeaker.dataset['self']).toBe('true');
    expect(dmSelfRow.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe(
      "You: Let's run both in parallel",
    );

    // 2. 1:1 Email where You replied: also prefixes "You: "
    const emailRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-email-self"]')!;
    expect(emailRow.querySelector('.mj-inbox-thread-sender')?.textContent).toBe('Marcus Chen');
    expect(emailRow.querySelector('[data-testid="inbox-thread-snippet-speaker"]')?.textContent).toBe('You: ');
    expect(emailRow.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe('You: Signed and returned.');

    // 3. 1:1 Teams DM where Marcus spoke last: clean snippet without redundant prefix, unread dot present
    const dmInRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-dm-inbound"]')!;
    expect(dmInRow.querySelector('.mj-inbox-unread-dot')).not.toBeNull();
    expect(dmInRow.querySelector('[data-testid="inbox-thread-snippet-speaker"]')).toBeNull();
    expect(dmInRow.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe('Can you review the floorplan?');

    ctrl.Destroy();
  });

  it('attributes group-chat replies to "You: " when outbound and to the actual latest participant when inbound', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const groupSelfReply = makeBaseThread({
      ID: 'thr-group-self',
      Subject: 'ICF Leadership',
      SenderName: 'Marcus Chen', // latest inbound was Marcus, but YOU sent the latest reply!
      Snippet: 'Approved — kicking off now.',
      LastMessageDirection: 'Outbound',
      LastMessageSenderName: 'Claire Dubois',
      LastMessageSenderAddress: 'claire@cheese-federation.org',
      Participants: [
        { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', IsExternal: false },
        { Name: 'Astrid Lindqvist', Address: 'astrid@cheese-federation.org', IsExternal: false },
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
      ],
      IsRead: true,
      UnreadCount: 0,
    });

    const groupOtherReply = makeBaseThread({
      ID: 'thr-group-other',
      Subject: 'ICF Leadership',
      SenderName: 'Marcus Chen',
      Snippet: 'Slides are uploaded.',
      LastMessageDirection: 'Inbound',
      LastMessageSenderName: 'Astrid Lindqvist',
      LastMessageSenderAddress: 'astrid@cheese-federation.org',
      Participants: groupSelfReply.Participants,
      IsRead: false,
      UnreadCount: 1,
    });

    const ctrl = new MJInboxThreadListController({
      Threads: [groupSelfReply, groupOtherReply],
      ActiveView: 'inbox',
      SelectedThreadID: null,
      UnreadOnly: false,
      Density: 'comfortable',
    });
    ctrl.Mount(host);

    const selfGroupRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-group-self"]')!;
    expect(selfGroupRow.dataset['conversationGroup']).toBe('true');
    expect(selfGroupRow.querySelector('[data-testid="inbox-thread-snippet-speaker"]')?.textContent).toBe('You: ');
    expect(selfGroupRow.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe(
      'You: Approved — kicking off now.',
    );
    expect(selfGroupRow.querySelector('[data-testid="inbox-thread-unread-pill"]')).toBeNull();

    const otherGroupRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-group-other"]')!;
    expect(otherGroupRow.querySelector('[data-testid="inbox-thread-snippet-speaker"]')?.textContent).toBe(
      'Astrid Lindqvist: ',
    );
    expect(otherGroupRow.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe(
      'Astrid Lindqvist: Slides are uploaded.',
    );

    ctrl.Destroy();
  });

  it('detects self via CurrentUserAddresses fallback, avoids double "You: " prefix, and invalidates row fingerprint when attribution changes', () => {
    const legacyRow = makeBaseThread({
      LastMessageDirection: null,
      LastMessageSenderAddress: 'CLAIRE@CHEESE-FEDERATION.ORG',
      Snippet: 'On it!',
    });
    expect(ResolveThreadPreviewAttribution(legacyRow, false, ['claire@cheese-federation.org'])).toEqual({
      SpeakerPrefix: 'You',
      IsSelf: true,
    });

    const alreadyPrefixed = makeBaseThread({
      LastMessageDirection: 'Outbound',
      Snippet: 'You: Already prefixed',
    });
    expect(ResolveThreadPreviewAttribution(alreadyPrefixed, false)).toEqual({
      SpeakerPrefix: null,
      IsSelf: true,
    });

    const fpInbound = ComputeInboxThreadRowFingerprint(
      makeBaseThread({ LastMessageDirection: 'Inbound', LastMessageSenderName: 'Marcus Chen' }),
    );
    const fpOutbound = ComputeInboxThreadRowFingerprint(
      makeBaseThread({ LastMessageDirection: 'Outbound', LastMessageSenderName: 'Claire Dubois' }),
    );
    expect(fpInbound).not.toBe(fpOutbound);

    // M2: OrgShared teammate outbound reply must NOT be labeled "You: "
    const sharedTeammateReply = makeBaseThread({
      LastMessageDirection: 'Outbound',
      LastMessageIsCurrentUser: false,
      LastMessageSenderName: 'Astrid Lindqvist',
      LastMessageSenderAddress: 'astrid@cheese-federation.org',
      SenderName: 'External Partner',
      Snippet: 'We sent the revised contract.',
    });
    expect(ResolveThreadPreviewAttribution(sharedTeammateReply, false)).toEqual({
      SpeakerPrefix: 'Astrid Lindqvist',
      IsSelf: false,
    });
    const fpSharedTeammate = ComputeInboxThreadRowFingerprint(sharedTeammateReply);
    const fpSharedSelf = ComputeInboxThreadRowFingerprint({
      ...sharedTeammateReply,
      LastMessageIsCurrentUser: true,
    });
    expect(fpSharedTeammate).not.toBe(fpSharedSelf);
  });
});

describe('Security & edge-case regressions (ReDoS, URL encoding, Unicode, hosted images, unclosed tags)', () => {
  it('C1: StripTeamsAttachmentPlaceholders and StripTeamsHostedContentImages execute in linear time on adversarial NBSP, <br>, unclosed <attachment>, and repeated hostedContents URLs', () => {
    const nbspAttack = `<attachment id="x"></attachment><p>${'\u00a0'.repeat(500)}x</p>`;
    const brAttack = `<attachment id="x"></attachment>hi${'<br>\r\n'.repeat(500)}x`;
    const hostedImgAttack = `<img src="https://graph.microsoft.com/v1.0/chats/${'/messages/a/hostedContents/a'.repeat(1500)}">`;
    const unclosedAttAttack = `${'<attachment id="1">'.repeat(3000)}tail`;
    const repeatedOpenPAttack = `<attachment id="x"></attachment>${'<p\t'.repeat(3000)}ok`;

    const t0 = performance.now();
    const out1 = StripTeamsAttachmentPlaceholders(nbspAttack);
    const out2 = StripTeamsAttachmentPlaceholders(brAttack);
    const out3 = StripTeamsHostedContentImages(hostedImgAttack);
    const out4 = StripTeamsAttachmentPlaceholders(unclosedAttAttack);
    const out5 = StripTeamsAttachmentPlaceholders(repeatedOpenPAttack);
    const elapsedMs = performance.now() - t0;

    expect(out1).toBe(`<p>${'\u00a0'.repeat(500)}x</p>`);
    expect(out2.startsWith('hi')).toBe(true);
    expect(out2.endsWith('x')).toBe(true);
    expect(out3).toBe(hostedImgAttack);
    expect(out4).toBe('tail');
    expect(out5.endsWith('ok')).toBe(true);
    expect(elapsedMs).toBeLessThan(200);

    // Fixed-point sanitizer strips nested script tags and closing tags with trailing whitespace
    expect(SanitizeInboxChannelHtml('<scr<script></script >ipt>alert(1)</script >hello')).toBe('hello');
    expect(SanitizeEmailHtml('<scr<script></script >ipt>alert(1)</script ><p>safe</p>')).toBe('<p>safe</p>');
    // Dot-anchored OneDrive/SharePoint host detection never matches spoofed prefixes
    expect(InferAttachmentSourceLabel('https://icf-my.sharepoint.com/personal/a/doc.pdf')).toBe('OneDrive');
    expect(InferAttachmentSourceLabel('https://evil-my.sharepoint.com.attacker.test/doc.pdf')).toBe(
      'evil-my.sharepoint.com.attacker.test',
    );
  });

  it('H1: ValidateSafeHttpsUrl encodes SharePoint spaces and apostrophes while rejecting unsafe schemes and hostnames', () => {
    const spWithSpaces =
      "https://icf.sharepoint.com/sites/events/Shared Documents/Microsoft Teams Chat Files/Director's Floorplan.pdf";
    expect(ValidateSafeHttpsUrl(spWithSpaces)).toBe(
      'https://icf.sharepoint.com/sites/events/Shared%20Documents/Microsoft%20Teams%20Chat%20Files/Director%27s%20Floorplan.pdf',
    );
    expect(ValidateSafeHttpsUrl('https://evil .example.com/file.pdf')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('https://icf.sharepoint.com/file\n.pdf')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('https://icf.sharepoint.com/"onload=alert(1)')).toBeUndefined();
    expect(ValidateSafeHttpsUrl('https://icf.sharepoint.com/<script>')).toBeUndefined();
  });

  it('M4 & L1: handles Unicode İ case expansion and unclosed <attachment> tags without corrupting message content', () => {
    expect(
      StripTeamsAttachmentPlaceholders('<p>İİİ hi</p><attachment id="1"></attachment><p>After</p>'),
    ).toBe('<p>İİİ hi</p><p>After</p>');

    expect(
      StripTeamsAttachmentPlaceholders('<attachment id="1"><p>KEEP ME</p><attachment id="2"></attachment>'),
    ).toBe('<p>KEEP ME</p>');
  });

  it('M3: strips Teams hostedContents <img> tags and does not count CSP-blocked external images as visible HTML', () => {
    const hostedOnlyHtml =
      '<p><img src="https://graph.microsoft.com/v1.0/chats/19:dm/messages/1/hostedContents/hc1/$value" alt="screenshot"></p>';
    expect(StripTeamsHostedContentImages(hostedOnlyHtml)).toBe('');
    expect(HasVisibleHtmlContent(hostedOnlyHtml)).toBe(false);
    expect(SanitizeEmailHtml(hostedOnlyHtml)).toBe('');

    const externalOnlyHtml = '<p><img src="https://cdn.example.com/pixel.png"></p>';
    expect(HasVisibleHtmlContent(externalOnlyHtml)).toBe(false);

    const inlineDataImg = '<p><img src="data:image/png;base64,iVBORw0KGgo="></p>';
    expect(HasVisibleHtmlContent(inlineDataImg)).toBe(true);
  });
});
