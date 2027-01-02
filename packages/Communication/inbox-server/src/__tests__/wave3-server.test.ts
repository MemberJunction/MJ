import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  BuildLocalJsonSourceCapabilities,
  FetchMicrosoftGraphDriveReferenceContent,
  GmailOAuthInboxProvider,
  InboxService,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  OutlookGraphInboxProvider,
  ResolveOutboundSenderDisplayName,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
  TeamsDelegatedChatInboxProvider,
} from '../index.js';

describe('Inbox Wave 3 Server Deliverables (OneDrive Shares, Capabilities, ViewCounts, 48x48 Avatars, Outbound SenderName)', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('11. ResolveOutboundSenderDisplayName prefers connected account DisplayLabel over unrelated QA MJ: Users.Name', () => {
    const qaUser = { Name: 'QA Test Owner', Email: 'qa-owner@icf-local.example' } as Pick<UserInfo, 'Name' | 'Email'>;

    // Personal Outlook & Teams connected accounts strip channel suffixes and beat QA user name
    expect(
      ResolveOutboundSenderDisplayName(
        { DisplayLabel: 'Elena Rossi', AddressOrHandle: 'elena@cheese-federation.example' },
        qaUser,
      ),
    ).toBe('Elena Rossi');
    expect(
      ResolveOutboundSenderDisplayName(
        { DisplayLabel: 'Elena Rossi — Teams', AddressOrHandle: 'elena@cheese-federation.example' },
        qaUser,
      ),
    ).toBe('Elena Rossi');
    expect(
      ResolveOutboundSenderDisplayName(
        { DisplayLabel: 'Marco Bellini (marco@cheese-federation.example)', AddressOrHandle: 'marco@cheese-federation.example' },
        qaUser,
      ),
    ).toBe('Marco Bellini');

    // Generic label with distinct mailbox address prefers mailbox address over unrelated QA user name
    expect(
      ResolveOutboundSenderDisplayName(
        { DisplayLabel: 'Outlook', AddressOrHandle: 'elena@cheese-federation.example' },
        qaUser,
      ),
    ).toBe('elena@cheese-federation.example');

    // Matching user email with personal nickname keeps real user.Name (e.g. "Alice Work" -> "Alice Mercer")
    expect(
      ResolveOutboundSenderDisplayName(
        { DisplayLabel: 'Elena Work', AddressOrHandle: 'elena@cheese-federation.example', AccountScope: 'Personal' },
        { Name: 'Elena Rossi', Email: 'elena@cheese-federation.example' },
      ),
    ).toBe('Elena Rossi');

    // Matching user email with generic label falls back cleanly to user.Name
    expect(
      ResolveOutboundSenderDisplayName(
        { DisplayLabel: 'Outlook', AddressOrHandle: 'qa-owner@icf-local.example', AccountScope: 'Personal' },
        qaUser,
      ),
    ).toBe('QA Test Owner');
  });

  it('2a. FetchMicrosoftGraphDriveReferenceContent resolves SharePoint PDFs across multi-hop Microsoft redirects without leaking Bearer token or allowing SSRF', async () => {
    const fetchCalls: Array<{ Url: string; Auth?: string | null }> = [];
    const pdfPayload = new TextEncoder().encode('%PDF-1.7\nICF-Incident-Report');

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      fetchCalls.push({ Url: url, Auth: headers.get('Authorization') });

      if (url.startsWith('https://graph.microsoft.com/v1.0/shares/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icf01-my.sharepoint.com/_layouts/15/download.aspx?token=hop1' },
        });
      }
      if (url.includes('_layouts/15/download.aspx')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://southcentralus1-mediap.svc.ms/download?sig=hop2' },
        });
      }
      return new Response(pdfPayload, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }) as typeof fetch;

    // SSRF host blocked immediately with ZERO fetch calls
    const blocked = await FetchMicrosoftGraphDriveReferenceContent(
      'secret-token',
      'https://evil.example/internal.pdf',
      'internal.pdf',
      'application/pdf',
    );
    expect(blocked).toBeNull();
    expect(fetchCalls).toHaveLength(0);

    // Legitimate SharePoint URL resolves across 2 Microsoft redirect hops WITHOUT forwarding Authorization!
    const ok = await FetchMicrosoftGraphDriveReferenceContent(
      'secret-token',
      'https://icf01-my.sharepoint.com/personal/elena/Documents/ICF-Incident-Report.pdf',
      'ICF-Incident-Report.pdf',
      'application/pdf',
    );
    expect(ok).not.toBeNull();
    expect(ok!.Success).toBe(true);
    expect(ok!.ContentType).toBe('application/pdf');
    expect(Buffer.from(ok!.Base64Content!, 'base64').toString('utf8')).toContain('%PDF-1.7');
    expect(fetchCalls).toHaveLength(3);
    expect(fetchCalls[0]!.Auth).toBe('Bearer secret-token');
    expect(fetchCalls[1]!.Auth).toBeNull();
    expect(fetchCalls[2]!.Auth).toBeNull();
  });

  it('2b. FetchMicrosoftGraphDriveReferenceContent converts .docx via ?format=pdf, keeps .xlsx raw, blocks evil redirect, and returns FallbackReason on 403', async () => {
    const requestedUrls: string[] = [];
    const pdfBytes = new TextEncoder().encode('%PDF-1.7 converted-docx');
    const xlsxBytes = new TextEncoder().encode('PK\x03\x04fake-xlsx');

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('?format=pdf')) {
        return new Response(pdfBytes, { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      if (url.includes('denied-share')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (url.includes('evil-redirect')) {
        return new Response(null, { status: 302, headers: { location: 'https://attacker.example/pwn' } });
      }
      return new Response(xlsxBytes, {
        status: 200,
        headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      });
    }) as typeof fetch;

    // 1. .docx uses ?format=pdf and stamps PreviewConvertedFrom = 'docx'
    const docxRes = await FetchMicrosoftGraphDriveReferenceContent(
      'tok',
      'https://icf01-my.sharepoint.com/personal/elena/Documents/ICF-Proposal.docx',
      'ICF-Proposal.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(docxRes?.ContentType).toBe('application/pdf');
    expect(docxRes?.PreviewConvertedFrom).toBe('docx');
    expect(requestedUrls[0]).toContain('?format=pdf');

    // 2. .xlsx skips ?format=pdf so native multi-sheet viewer receives workbook bytes
    const xlsxRes = await FetchMicrosoftGraphDriveReferenceContent(
      'tok',
      'https://icf01-my.sharepoint.com/personal/elena/Documents/ICF-Clients.xlsx',
      'ICF-Clients.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(xlsxRes?.PreviewConvertedFrom).toBeUndefined();
    expect(requestedUrls[1]).not.toContain('?format=pdf');
    expect(xlsxRes?.Base64Content).toBeTruthy();

    // 3. 403 surfaces informative Files.Read.All FallbackReason while keeping ExternalUrl
    const forbiddenUrl = 'https://icf01-my.sharepoint.com/personal/elena/Documents/denied-share.pdf';
    // encodeGraphShareUrlId encodes the URL, so mock HTTP 403 explicitly
    globalThis.fetch = vi.fn(async () => new Response('Forbidden', { status: 403 })) as typeof fetch;
    const deniedRes = await FetchMicrosoftGraphDriveReferenceContent(
      'tok',
      forbiddenUrl,
      'denied-share.pdf',
      'application/pdf',
      4096,
    );
    expect(deniedRes?.Success).toBe(true);
    expect(deniedRes?.Base64Content).toBeUndefined();
    expect(deniedRes?.ExternalUrl).toBe(forbiddenUrl);
    expect(deniedRes?.FallbackReason).toContain('Files.Read.All');

    // 4. Redirect to non-Microsoft host is rejected cleanly
    globalThis.fetch = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'https://attacker.example/steal' } }),
    ) as typeof fetch;
    const evilRedir = await FetchMicrosoftGraphDriveReferenceContent(
      'tok',
      'https://icf01-my.sharepoint.com/personal/elena/Documents/report.pdf',
      'report.pdf',
      'application/pdf',
    );
    expect(evilRedir).toBeNull();
  });

  it('5. All channel providers declare complete metadata-driven capabilities (zero hardcoded UI vendor branches)', () => {
    const outlook = new OutlookGraphInboxProvider();
    expect(outlook.Capabilities.ConversationModel).toBe('email-threaded');
    expect(outlook.Capabilities.SupportedReplyModes).toEqual(['reply', 'reply-all', 'forward']);
    expect(outlook.Capabilities.SupportsRecipientEditing).toBe(true);
    expect(outlook.Capabilities.SupportsSubjectEditing).toBe(true);
    expect(outlook.Capabilities.SupportsReactions).toBe(false);
    expect(outlook.Capabilities.SupportsCalendar).toBe(true);

    const shared = new SharedMailboxInboxProvider();
    expect(shared.Capabilities.ConversationModel).toBe('email-threaded');
    expect(shared.Capabilities.SupportedReplyModes).toEqual(['reply', 'reply-all', 'forward']);

    const gmail = new GmailOAuthInboxProvider();
    expect(gmail.Capabilities.ConversationModel).toBe('email-threaded');
    expect(gmail.Capabilities.SupportedReplyModes).toEqual(['reply', 'reply-all', 'forward']);

    const teams = new TeamsDelegatedChatInboxProvider();
    expect(teams.Capabilities.ConversationModel).toBe('chat-stream');
    expect(teams.Capabilities.SupportedReplyModes).toEqual(['reply']);
    expect(teams.Capabilities.SupportsRecipientEditing).toBe(false);
    expect(teams.Capabilities.SupportsSubjectEditing).toBe(false);
    expect(teams.Capabilities.SupportsReactions).toBe(true);
    expect(teams.Capabilities.ReactionPalette!.length).toBeGreaterThanOrEqual(6);
    expect(teams.Capabilities.SupportsQuoteReply).toBe(true);

    const slack = new SlackInboxProvider();
    expect(slack.Capabilities.ConversationModel).toBe('channel-threaded');
    expect(slack.Capabilities.SupportedReplyModes).toEqual(['reply']);
    expect(slack.Capabilities.SupportsReactions).toBe(true);

    const collab = new MJCollaborationInboxProvider();
    expect(collab.Capabilities.ConversationModel).toBe('chat-stream');
    expect(collab.Capabilities.SupportsReactions).toBe(true);

    const localTeams = BuildLocalJsonSourceCapabilities('Teams');
    expect(localTeams.ConversationModel).toBe('chat-stream');
    expect(localTeams.SupportsReactions).toBe(true);

    const svc = new InboxService({ HmacSecret: 'test-wave3-hmac-secret-0123456789abcdef' });
    const resolvedLocalTeams = svc.ResolveProviderCapabilitiesForDriver('LocalJsonMultiSource', 'Teams');
    expect(resolvedLocalTeams?.ConversationModel).toBe('chat-stream');
    expect(resolvedLocalTeams?.SupportsReactions).toBe(true);
    const resolvedLocalEmail = svc.ResolveProviderCapabilitiesForDriver('LocalJsonMultiSource', 'Email');
    expect(resolvedLocalEmail?.ConversationModel).toBe('email-threaded');
    expect(resolvedLocalEmail?.SupportedReplyModes).toEqual(['reply', 'reply-all', 'forward']);
  });

  it('7. GetViewCounts executes batched count_only RunViews scoped to authorized accounts and returns independent counts', async () => {
    const svc = new InboxService({ HmacSecret: 'test-wave3-hmac-secret-0123456789abcdef' });
    vi.spyOn(svc as unknown as { canReadEntity: () => boolean }, 'canReadEntity').mockReturnValue(true);
    vi.spyOn(
      svc as unknown as { evaluateAgentListScope: () => Promise<unknown> },
      'evaluateAgentListScope',
    ).mockResolvedValue({ Status: 'ok', AllowedAccountIDs: null });
    vi.spyOn(
      svc as unknown as { loadSharedAccountPartition: () => Promise<unknown> },
      'loadSharedAccountPartition',
    ).mockResolvedValue({ AuthorizedIDs: [], UnauthorizedIDs: [], AllIDs: [] });
    vi.spyOn(
      svc as unknown as { loadInactiveAccountIds: () => Promise<unknown> },
      'loadInactiveAccountIds',
    ).mockResolvedValue({ Size: 0, Has: () => false, [Symbol.iterator]: function* () {} });
    vi.spyOn(
      svc as unknown as { findSentThreadIds: () => Promise<string[]> },
      'findSentThreadIds',
    ).mockResolvedValue(['aaaaaaaa-1111-4111-8111-111111111111']);
    vi.spyOn(
      svc as unknown as { findAttachmentThreadIds: () => Promise<string[]> },
      'findAttachmentThreadIds',
    ).mockResolvedValue(['bbbbbbbb-2222-4222-8222-222222222222']);
    vi.spyOn(
      svc as unknown as { resolveDriverAccessExclusions: () => Promise<unknown> },
      'resolveDriverAccessExclusions',
    ).mockResolvedValue({
      ProvenanceByAccount: { Get: () => undefined, [Symbol.iterator]: function* () {} },
      ExcludedAccountIds: { Size: 0, Has: () => false },
      ExcludedThreadIds: { Size: 0, Has: () => false },
      Clauses: [],
      AllCandidateAccountsExcluded: false,
    });

    const { RunView } = await import('@memberjunction/core');
    const runViewsSpy = vi.fn(async (specs: Array<{ ExtraFilter?: string; ResultType?: string }>) =>
      specs.map((spec) => {
        expect(spec.ResultType).toBe('count_only');
        const f = spec.ExtraFilter ?? '';
        if (f.includes('IsRead = 0')) return { Success: true, Results: [], TotalRowCount: 11 };
        if (f.includes('NeedsReply = 1')) return { Success: true, Results: [], TotalRowCount: 7 };
        if (f.includes('IsStarred = 1')) return { Success: true, Results: [], TotalRowCount: 4 };
        if (f.includes("Status = 'Archived'")) return { Success: true, Results: [], TotalRowCount: 120 };
        if (f.includes("Status = 'Trash'")) return { Success: true, Results: [], TotalRowCount: 6 };
        if (f.includes("Status = 'Snoozed' AND (SnoozedUntil IS NULL")) return { Success: true, Results: [], TotalRowCount: 2 };
        if (f.includes('aaaaaaaa-1111-4111-8111-111111111111')) return { Success: true, Results: [], TotalRowCount: 33 };
        if (f.includes('bbbbbbbb-2222-4222-8222-222222222222')) return { Success: true, Results: [], TotalRowCount: 9 };
        return { Success: true, Results: [], TotalRowCount: 50 };
      }),
    );
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViewsSpy } as unknown as InstanceType<typeof RunView>);

    const user = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Claire', Email: 'claire@icf.example' } as UserInfo;
    const counts = await svc.GetViewCounts({} as IMetadataProvider, user);
    expect(counts).toEqual({
      Inbox: 50,
      InboxUnread: 11,
      NeedsReply: 7,
      Starred: 4,
      Snoozed: 2,
      Archive: 120,
      Sent: 33,
      Attachments: 9,
      Trash: 6,
    });
    expect(runViewsSpy).toHaveBeenCalledTimes(1);
  });

  it('7b. GetViewCounts with IncludeAccountUnreadCounts batches authoritative per-account unread counts for active personal accounts only', async () => {
    const svc = new InboxService({ HmacSecret: 'test-wave3-hmac-secret-0123456789abcdef' });
    const acctOutlook = '11111111-1111-4111-8111-111111111111';
    const acctTeams = '22222222-2222-4222-8222-222222222222';
    const acctMuted = '33333333-3333-4333-8333-333333333333';
    const acctAgent = '44444444-4444-4444-8444-444444444444';

    vi.spyOn(svc as unknown as { canReadEntity: () => boolean }, 'canReadEntity').mockReturnValue(true);
    vi.spyOn(
      svc as unknown as { evaluateAgentListScope: () => Promise<unknown> },
      'evaluateAgentListScope',
    ).mockResolvedValue({ Status: 'ok', AllowedAccountIDs: null });
    vi.spyOn(
      svc as unknown as { loadSharedAccountPartition: () => Promise<unknown> },
      'loadSharedAccountPartition',
    ).mockResolvedValue({ AuthorizedIDs: [], UnauthorizedIDs: [], AllIDs: [] });
    vi.spyOn(
      svc as unknown as { loadInactiveAccountIds: () => Promise<unknown> },
      'loadInactiveAccountIds',
    ).mockResolvedValue({ Size: 0, Has: () => false, [Symbol.iterator]: function* () {} });
    vi.spyOn(
      svc as unknown as { findSentThreadIds: () => Promise<string[]> },
      'findSentThreadIds',
    ).mockResolvedValue([]);
    vi.spyOn(
      svc as unknown as { findAttachmentThreadIds: () => Promise<string[]> },
      'findAttachmentThreadIds',
    ).mockResolvedValue([]);
    vi.spyOn(
      svc as unknown as { resolveDriverAccessExclusions: () => Promise<unknown> },
      'resolveDriverAccessExclusions',
    ).mockResolvedValue({
      ProvenanceByAccount: { Get: () => undefined, [Symbol.iterator]: function* () {} },
      ExcludedAccountIds: { Size: 0, Has: () => false },
      ExcludedThreadIds: { Size: 0, Has: () => false },
      Clauses: [],
      AllCandidateAccountsExcluded: false,
    });

    const { RunView } = await import('@memberjunction/core');
    const runViewSpy = vi.fn(async () => ({
      Success: true,
      Results: [
        { ID: acctOutlook, IsActive: true, AgentID: null },
        { ID: acctTeams, IsActive: true, AgentID: null },
        { ID: acctMuted, IsActive: false, AgentID: null },
        { ID: acctAgent, IsActive: true, AgentID: '99999999-9999-4999-8999-999999999999' },
      ],
    }));
    const runViewsSpy = vi.fn(async (specs: Array<{ ExtraFilter?: string; ResultType?: string }>) =>
      specs.map((spec) => {
        expect(spec.ResultType).toBe('count_only');
        const f = spec.ExtraFilter ?? '';
        if (f.includes(`AccountID = '${acctOutlook}'`)) return { Success: true, Results: [], TotalRowCount: 9 };
        if (f.includes(`AccountID = '${acctTeams}'`)) return { Success: true, Results: [], TotalRowCount: 4 };
        if (f.includes('IsRead = 0')) return { Success: true, Results: [], TotalRowCount: 13 };
        return { Success: true, Results: [], TotalRowCount: 20 };
      }),
    );
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
      RunViews: runViewsSpy,
    } as unknown as InstanceType<typeof RunView>);

    const user = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Claire', Email: 'claire@icf.example' } as UserInfo;
    const counts = await svc.GetViewCounts({} as IMetadataProvider, user, {
      IncludeAccountUnreadCounts: true,
    });

    expect(counts.AccountUnreadCounts).toEqual({
      [acctOutlook]: 9,
      [acctTeams]: 4,
    });
    expect(counts.AccountUnreadCounts?.[acctMuted]).toBeUndefined();
    expect(counts.AccountUnreadCounts?.[acctAgent]).toBeUndefined();
    expect(runViewsSpy).toHaveBeenCalledTimes(1);
  });

  it('9. GetParticipantAvatar requests 48x48 first, deduplicates concurrent fetches, negative-caches 404s, and isolates users', async () => {
    const fetchUrls: string[] = [];
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchUrls.push(url);
      if (url.includes('missing%40icf.example')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }) as typeof fetch;

    const svc = new InboxService({ HmacSecret: 'test-wave3-hmac-secret-0123456789abcdef' });
    const fakeAccount = {
      ID: '11111111-1111-4111-8111-111111111111',
      ChannelTypeID: '22222222-2222-4222-8222-222222222222',
      IsActive: true,
      UserConnectedAccountID: '33333333-3333-4333-8333-333333333333',
    };
    const fakeChannelType = {
      ID: '22222222-2222-4222-8222-222222222222',
      DriverClass: 'TeamsDelegatedChat',
      IsActive: true,
    };
    // Stub private lookups + OAuth token resolver cleanly via prototype spy
    vi.spyOn(svc as unknown as { loadAccount: () => Promise<unknown> }, 'loadAccount').mockResolvedValue(fakeAccount);
    vi.spyOn(svc as unknown as { loadChannelType: () => Promise<unknown> }, 'loadChannelType').mockResolvedValue(fakeChannelType);
    const { DefaultUserDelegatedOAuthTokenResolver } = await import('@memberjunction/core-actions');
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: fakeAccount.UserConnectedAccountID,
      AccessToken: 'tok-48x48',
      ExpiresAt: new Date(Date.now() + 3600_000),
      Provider: 'Microsoft Graph',
      Email: 'claire@cheese-federation.example',
    } as never);

    const provider = {} as IMetadataProvider;
    const userA = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Claire', Email: 'claire@icf.example' } as UserInfo;
    const userB = { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'Marco', Email: 'marco@icf.example' } as UserInfo;

    // 4 concurrent requests for the SAME user + peer MUST deduplicate to ONE 48x48 Graph request!
    const concurrent = await Promise.all([
      svc.GetParticipantAvatar(provider, userA, { AccountID: fakeAccount.ID, UserIdentifier: 'elena@icf.example' }),
      svc.GetParticipantAvatar(provider, userA, { AccountID: fakeAccount.ID, UserIdentifier: 'elena@icf.example' }),
      svc.GetParticipantAvatar(provider, userA, { AccountID: fakeAccount.ID, UserIdentifier: 'elena@icf.example' }),
      svc.GetParticipantAvatar(provider, userA, { AccountID: fakeAccount.ID, UserIdentifier: 'elena@icf.example' }),
    ]);
    expect(concurrent.every((r) => r.Success && r.DataUrl?.startsWith('data:image/jpeg;base64,'))).toBe(true);
    expect(fetchUrls).toHaveLength(1);
    expect(fetchUrls[0]).toContain('/photos/48x48/$value');

    // Different user (User B) MUST NOT read User A's cached avatar!
    const resB = await svc.GetParticipantAvatar(provider, userB, { AccountID: fakeAccount.ID, UserIdentifier: 'elena@icf.example' });
    expect(resB.Success).toBe(true);
    expect(resB.Cached).toBe(false);
    expect(fetchUrls).toHaveLength(2);

    // 404 tries 48x48 -> falls back to /photo/$value -> negative-caches null (second call hits cache!)
    const miss1 = await svc.GetParticipantAvatar(provider, userA, { AccountID: fakeAccount.ID, UserIdentifier: 'missing@icf.example' });
    expect(miss1.Success).toBe(true);
    expect(miss1.DataUrl).toBeNull();
    const callsAfterMiss1 = fetchUrls.length;
    expect(callsAfterMiss1).toBe(4); // 48x48 + /photo fallback
    const miss2 = await svc.GetParticipantAvatar(provider, userA, { AccountID: fakeAccount.ID, UserIdentifier: 'missing@icf.example' });
    expect(miss2.Success).toBe(true);
    expect(miss2.Cached).toBe(true);
    expect(fetchUrls.length).toBe(callsAfterMiss1); // zero extra Graph calls!
  });
});
