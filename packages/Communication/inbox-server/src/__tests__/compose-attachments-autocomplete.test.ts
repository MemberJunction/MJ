import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import {
  BuildGmailRfc2822Message,
  ClearInboxRecipientSearchCache,
  EscapeSqlLikePatternValue,
  GmailOAuthInboxProvider,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  OutlookGraphInboxProvider,
  SanitizeGraphODataFilterLiteral,
  SanitizeGraphODataSearchTerm,
  SearchInboxRecipients,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
  TeamsDelegatedChatInboxProvider,
  ValidateAndNormalizeAttachments,
  type BaseInboxChannelProvider,
  type InboxChannelProviderContext,
} from '../index.js';

function makeUser(id: string, email: string): UserInfo {
  return {
    ID: id,
    Name: email.split('@')[0]!,
    Email: email,
    IsActive: true,
    UserRoles: [],
  } as unknown as UserInfo;
}

function makeAccount(id: string, address: string): MJInboxAccountEntity {
  return {
    ID: id,
    DisplayLabel: 'ICF Work Mail',
    AddressOrHandle: address,
    ChannelTypeID: 'ch-1',
    AccountScope: 'Personal',
    IsActive: true,
  } as unknown as MJInboxAccountEntity;
}

describe('Outbound Attachments, Provider Capabilities & Smart Recipient Autocomplete (Server)', () => {
  beforeEach(() => {
    ClearInboxRecipientSearchCache();
  });

  it('exposes explicit metadata-driven SupportsOutboundAttachments & limits on all channel providers', () => {
    const outlook = new OutlookGraphInboxProvider();
    expect(outlook.Capabilities.SupportsOutboundAttachments).toBe(true);
    expect(outlook.Capabilities.MaxAttachmentSizeBytes).toBeGreaterThan(0);
    expect(outlook.Capabilities.MaxAttachmentCount).toBeGreaterThan(0);

    const shared = new SharedMailboxInboxProvider();
    expect(shared.Capabilities.SupportsOutboundAttachments).toBe(true);
    expect(shared.Capabilities.MaxAttachmentSizeBytes).toBeGreaterThan(0);

    const gmail = new GmailOAuthInboxProvider();
    expect(gmail.Capabilities.SupportsOutboundAttachments).toBe(true);
    expect(gmail.Capabilities.MaxAttachmentSizeBytes).toBeGreaterThan(0);
    expect(gmail.Capabilities.MaxAttachmentCount).toBeGreaterThan(0);

    const localJson = new LocalJsonMultiSourceInboxProvider();
    expect(localJson.Capabilities.SupportsOutboundAttachments).toBe(true);

    const teams = new TeamsDelegatedChatInboxProvider();
    expect(teams.Capabilities.SupportsOutboundAttachments).toBe(false);

    const slack = new SlackInboxProvider();
    expect(slack.Capabilities.SupportsOutboundAttachments).toBe(false);

    const collab = new MJCollaborationInboxProvider();
    expect(collab.Capabilities.SupportsOutboundAttachments).toBe(false);
  });

  it('enforces attachment sanitization, MIME safety, size/count caps, and Gmail multipart/mixed encoding', async () => {
    const valid = ValidateAndNormalizeAttachments([
      {
        FileName: 'ICF-Agenda.pdf',
        ContentType: 'application/pdf; name="ignored"',
        ContentBase64: Buffer.from('%PDF-1.7 test').toString('base64'),
      },
    ]);
    expect(valid.Ok).toBe(true);
    if (valid.Ok) {
      expect(valid.Attachments).toHaveLength(1);
      expect(valid.Attachments[0]!.ContentType).toBe('application/pdf');
    }

    // Path traversal rejected
    const traversal = ValidateAndNormalizeAttachments([
      {
        FileName: '../../etc/passwd',
        ContentType: 'text/plain',
        ContentBase64: Buffer.from('x').toString('base64'),
      },
    ]);
    expect(traversal.Ok).toBe(false);

    // MIME CR/LF header injection rejected
    const mimeInjection = ValidateAndNormalizeAttachments([
      {
        FileName: 'notes.txt',
        ContentType: 'text/plain\r\nBcc: attacker@evil.example',
        ContentBase64: Buffer.from('hello').toString('base64'),
      },
    ]);
    expect(mimeInjection.Ok).toBe(false);

    // Executable extension rejected
    const exeBlocked = ValidateAndNormalizeAttachments([
      {
        FileName: 'installer.exe',
        ContentType: 'application/octet-stream',
        ContentBase64: Buffer.from('MZ').toString('base64'),
      },
    ]);
    expect(exeBlocked.Ok).toBe(false);

    // Count cap enforced
    const tooMany = ValidateAndNormalizeAttachments(
      [
        { FileName: 'a.txt', ContentType: 'text/plain', ContentBase64: Buffer.from('a').toString('base64') },
        { FileName: 'b.txt', ContentType: 'text/plain', ContentBase64: Buffer.from('b').toString('base64') },
        { FileName: 'c.txt', ContentType: 'text/plain', ContentBase64: Buffer.from('c').toString('base64') },
      ],
      { MaxAttachmentCount: 2 },
    );
    expect(tooMany.Ok).toBe(false);

    // Provider ValidateOutboundDispatch fails closed on SupportsOutboundAttachments=false
    const teams = new TeamsDelegatedChatInboxProvider();
    const fakeCtx = {
      Account: makeAccount('acct-1', 'claire@cheese-federation.org'),
      ChannelType: { DriverClass: 'TeamsDelegatedChat', IsActive: true } as unknown as MJInboxChannelTypeEntity,
    } as unknown as InboxChannelProviderContext;
    const teamsCheck = await teams.ValidateOutboundDispatch(fakeCtx, {
      MessageKind: 'Reply',
      Recipients: [],
      Attachments: valid.Ok ? valid.Attachments : [],
    });
    expect(teamsCheck.Valid).toBe(false);

    // Gmail RFC 2045/2046 multipart/mixed encoding includes base64 attachment cleanly
    const mime = BuildGmailRfc2822Message({
      From: 'claire.dubois@cheese-federation.org',
      To: [{ Name: 'Henri Beaumont', Address: 'henri.beaumont@cheese-federation.org', Role: 'To', IsExternal: false }],
      Subject: 'ICF Agenda Attached',
      BodyPlainText: 'Please review the attached agenda.',
      Attachments: valid.Ok ? valid.Attachments : [],
      BoundarySeed: 'icftest01',
    });
    expect(mime.RawMessage).toContain('Content-Type: multipart/mixed; boundary="mj_mixed_icftest01"');
    expect(mime.RawMessage).toContain('Content-Disposition: attachment; filename="ICF-Agenda.pdf"');
    expect(mime.RawMessage).toContain('Content-Transfer-Encoding: base64');
  });

  it('neutralizes OData and SQL LIKE wildcard injection in recipient search helpers', () => {
    expect(SanitizeGraphODataSearchTerm('Alice" OR "Bob\\x00')).not.toContain('"');
    expect(SanitizeGraphODataSearchTerm('Alice" OR "Bob\\x00')).not.toContain('\\');
    expect(SanitizeGraphODataFilterLiteral("O'Brien' or 1 eq 1")).toBe("O''Brien'' or 1 eq 1");
    expect(EscapeSqlLikePatternValue("100%_admin[0]'")).toBe("100\\%\\_admin\\[0]''");
  });

  it('aggregates, deduplicates, ranks Recent + Provider Directory + MJ Users and isolates cache strictly per user', async () => {
    const userA = makeUser('11111111-1111-4111-8111-111111111111', 'claire.dubois@cheese-federation.org');
    const userB = makeUser('22222222-2222-4222-8222-222222222222', 'henri.beaumont@cheese-federation.org');
    const account = makeAccount('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'claire.dubois@cheese-federation.org');

    const runViewSpy = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }, contextUser: UserInfo) => {
      if (params.EntityName === 'MJ: Inbox Messages') {
        if (contextUser.ID === userB.ID) {
          return { Success: true, Results: [] };
        }
        return {
          Success: true,
          Results: [
            {
              SenderName: 'Jean-Luc Moreau',
              SenderAddress: 'jeanluc.moreau@cheese-federation.org',
              RecipientsJSON: JSON.stringify([
                { Name: 'Claire Dubois', Address: 'claire.dubois@cheese-federation.org' },
              ]),
              ReceivedAt: new Date().toISOString(),
            },
            {
              SenderName: 'Jean-Luc Moreau',
              SenderAddress: 'jeanluc.moreau@cheese-federation.org',
              RecipientsJSON: '[]',
              ReceivedAt: new Date().toISOString(),
            },
          ],
        };
      }
      if (params.EntityName === 'MJ: Users') {
        return {
          Success: true,
          Results: [
            { ID: 'u-1', Name: 'Jean-Luc Moreau', Email: 'jeanluc.moreau@cheese-federation.org' },
            { ID: 'u-2', Name: 'Jeanne Delacroix', Email: 'jeanne.delacroix@cheese-federation.org' },
          ],
        };
      }
      return { Success: true, Results: [] };
    });

    const mockProvider = {
      EntityByName: (name: string) =>
        name === 'MJ: Inbox Messages' || name === 'MJ: Users'
          ? {
              Name: name,
              Fields: [],
              PrimaryKeys: [{ Name: 'ID' }],
              FieldLevelSecurityApplies: false,
              get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
              GetUserPermisions: () => ({ CanRead: true }),
            }
          : undefined,
      RunView: runViewSpy,
    } as unknown as IMetadataProvider;

    const dirSpy = vi.fn(async () => [
      {
        ID: 'graph-1',
        Name: 'Jean-Pierre Valois',
        Address: 'jp.valois@cheese-federation.org',
        Organization: 'ICF Advisory',
      },
    ]);
    const mockDriver = {
      SearchDirectoryRecipients: dirSpy,
    } as unknown as BaseInboxChannelProvider;
    const mockChannelCtx = {
      Provider: mockProvider,
      Account: account,
    } as unknown as InboxChannelProviderContext;

    const resA = await SearchInboxRecipients({
      Provider: mockProvider,
      User: userA,
      Account: account,
      Driver: mockDriver,
      ChannelContext: mockChannelCtx,
      InternalDomains: ['cheese-federation.org'],
      Query: 'jean',
      Limit: 10,
    });

    expect(resA.Success).toBe(true);
    // Deduplicated across Recent + MJ: Users + Provider Directory; Recent frequent correspondent ranks first,
    // then Directory matches sorted alphabetically ('Jean-Pierre Valois' before 'Jeanne Delacroix')!
    expect(resA.Candidates.map((c) => c.Address)).toEqual([
      'jeanluc.moreau@cheese-federation.org',
      'jp.valois@cheese-federation.org',
      'jeanne.delacroix@cheese-federation.org',
    ]);
    expect(resA.Candidates[0]!.Source).toBe('Recent');
    expect(resA.Candidates[1]!.Source).toBe('Directory');
    expect(resA.Candidates[2]!.Source).toBe('Directory');
    // Self address excluded
    expect(resA.Candidates.some((c) => c.Address === 'claire.dubois@cheese-federation.org')).toBe(false);

    // Second call for User A hits per-user cache (zero additional RunView/directory calls)
    const callsBefore = runViewSpy.mock.calls.length;
    await SearchInboxRecipients({
      Provider: mockProvider,
      User: userA,
      Account: account,
      Driver: mockDriver,
      ChannelContext: mockChannelCtx,
      InternalDomains: ['cheese-federation.org'],
      Query: 'jean',
      Limit: 10,
    });
    expect(runViewSpy.mock.calls.length).toBe(callsBefore);

    // Call for User B NEVER reuses User A's cache entry (strict UserScopedCacheKey isolation!)
    const resB = await SearchInboxRecipients({
      Provider: mockProvider,
      User: userB,
      Account: account,
      Driver: mockDriver,
      ChannelContext: mockChannelCtx,
      InternalDomains: ['cheese-federation.org'],
      Query: 'jean',
      Limit: 10,
    });
    expect(runViewSpy.mock.calls.length).toBeGreaterThan(callsBefore);
    // User B did not have Jean-Luc as Recent in User B's messages
    const jeanLucForB = resB.Candidates.find((c) => c.Address === 'jeanluc.moreau@cheese-federation.org');
    expect(jeanLucForB?.Source).toBe('Directory');
  });
});
