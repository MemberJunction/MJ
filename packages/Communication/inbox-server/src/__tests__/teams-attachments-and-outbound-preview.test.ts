import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  BaseCommunicationProvider,
  type GetMessagesResult,
} from '@memberjunction/communication-types';
import { MJGlobal } from '@memberjunction/global';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  InboxService,
  LoadInboxServer,
  OutlookGraphInboxProvider,
  ParseTeamsGraphAttachments,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
} from '../index.js';

LoadInboxServer();

const TEST_SECRET = 'teams-attachments-preview-unit-test-secret';
const USER_CLAIRE_ID = '32000000-0000-4000-8000-000000000010';
const ACCOUNT_TEAMS_ID = '52000000-0000-4000-8000-000000000010';
const ACCOUNT_OUTLOOK_ID = '52000000-0000-4000-8000-000000000011';
const CH_TEAMS_ID = '42000000-0000-4000-8000-000000000010';
const CH_OUTLOOK_ID = '42000000-0000-4000-8000-000000000011';
const THREAD_DM_ID = '72000000-0000-4000-8000-000000000010';
const THREAD_GROUP_ID = '72000000-0000-4000-8000-000000000011';
const MSG_INBOUND_ID = '82000000-0000-4000-8000-000000000010';

interface MockRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
}

function makeClaireUser(overrides: Partial<UserInfo> = {}): UserInfo {
  return {
    ID: USER_CLAIRE_ID,
    Name: 'Claire Dubois',
    Email: 'claire@cheese-federation.org',
    Type: 'Owner',
    IsActive: true,
    IsOwner: true,
    UserRoles: [],
    ...overrides,
  } as unknown as UserInfo;
}

function matchesFilter(row: MockRow, filter: string): boolean {
  const f = filter.trim();
  if (!f) return true;
  const parts = f.split(/\s+AND\s+/i);
  return parts.every((part) => {
    const trimmed = part.trim().replace(/^\((.*)\)$/, '$1');
    const eqMatch = /^(\w+)\s*=\s*'((?:''|[^'])*)'$/i.exec(trimmed);
    if (eqMatch) {
      const field = eqMatch[1]!;
      const expected = eqMatch[2]!.replace(/''/g, "'");
      return String(row[field] ?? '').toLowerCase() === expected.toLowerCase();
    }
    const inMatch = /^(\w+)\s+IN\s*\((.+)\)$/i.exec(trimmed);
    if (inMatch) {
      const field = inMatch[1]!;
      const values = [...inMatch[2]!.matchAll(/'((?:''|[^'])*)'/g)].map((m) =>
        m[1]!.replace(/''/g, "'").toLowerCase(),
      );
      return values.includes(String(row[field] ?? '').toLowerCase());
    }
    const numEq = /^(\w+)\s*=\s*(\d+)$/i.exec(trimmed);
    if (numEq) {
      const field = numEq[1]!;
      const expected = Number(numEq[2]);
      const actual = row[field];
      return Number(actual === true ? 1 : actual === false ? 0 : actual) === expected;
    }
    return true;
  });
}

function createInMemoryProvider(tables: Record<string, MockRow[]>): IMetadataProvider {
  const getTable = (entityName: string): MockRow[] => {
    if (!tables[entityName]) tables[entityName] = [];
    return tables[entityName]!;
  };

  const wrapEntity = (entityName: string, backing: MockRow): MockRow => {
    const obj: MockRow = { ...backing };
    obj.Save = async () => {
      const table = getTable(entityName);
      if (!obj.ID) obj.ID = randomUUID();
      const idx = table.findIndex((r) => r.ID.toLowerCase() === obj.ID.toLowerCase());
      const stored: MockRow = { ...obj };
      delete stored.Save;
      if (idx >= 0) {
        table[idx] = stored;
      } else {
        table.push(stored);
      }
      return true;
    };
    return obj;
  };

  const entities = [
    'MJ: Inbox Accounts',
    'MJ: Inbox Channel Types',
    'MJ: Inbox Threads',
    'MJ: Inbox Messages',
    'MJ: Inbox Governance Policies',
    'MJ: Tagged Items',
  ].map((name) => ({
    ID: `ent-${name}`,
    Name: name,
    Fields: [],
    UserHasPermission: () => true,
    CheckPermissions: () => true,
  }));

  return {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
      const rows = getTable(params.EntityName).filter((row) =>
        matchesFilter(row, typeof params.ExtraFilter === 'string' ? params.ExtraFilter : ''),
      );
      const results =
        params.ResultType === 'entity_object'
          ? rows.map((r) => wrapEntity(params.EntityName, r))
          : rows.map((r) => ({ ...r }));
      return {
        Success: true,
        Results: results,
        RowCount: results.length,
        TotalRowCount: results.length,
        ErrorMessage: '',
      };
    },
    GetEntityObject: async (entityName: string) =>
      wrapEntity(entityName, { ID: randomUUID() }),
  } as unknown as IMetadataProvider;
}

function makeTeamsCtx(
  provider: IMetadataProvider,
  user: UserInfo = makeClaireUser(),
): InboxChannelProviderContext {
  return {
    Provider: provider,
    Principal: { UserID: user.ID, ContextUser: user, IsSystem: false },
    ChannelType: {
      ID: CH_TEAMS_ID,
      Name: 'TeamsDelegatedChat',
      DisplayName: 'Microsoft Teams',
      DriverClass: 'TeamsDelegatedChat',
      Category: 'First Party',
      IsActive: true,
      CapabilitiesJSON: JSON.stringify({ Shape: 'Conversation', SupportsAttachments: true }),
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: ACCOUNT_TEAMS_ID,
      ChannelTypeID: CH_TEAMS_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Claire — Teams',
      AddressOrHandle: 'claire@cheese-federation.org',
      UserConnectedAccountID: 'uca-teams-claire',
      IsActive: true,
      SyncCursorJSON: null,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: TEST_SECRET,
    InternalDomains: ['cheese-federation.org'],
  };
}

describe('Bug 1 — ParseTeamsGraphAttachments & TeamsDelegatedChat attachments sync/download', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('parses reference SharePoint/OneDrive files with inferred MIME types, ignores messageReference, extracts hostedContents, and rejects unsafe URLs', () => {
    const parsed = ParseTeamsGraphAttachments({
      Attachments: [
        {
          id: 'att-pdf',
          contentType: 'reference',
          name: 'icf-pavilion-floorplan.pdf',
          contentUrl: 'https://icf.sharepoint.com/sites/events/Shared%20Documents/icf-pavilion-floorplan.pdf',
          thumbnailUrl: 'https://icf.sharepoint.com/_layouts/15/thumb.png',
        },
        {
          id: 'att-docx',
          contentType: 'reference',
          name: 'exhibitor-brief.docx',
          contentUrl: 'https://icf-my.sharepoint.com/personal/marcus_cheese-federation_org/Documents/exhibitor-brief.docx',
          thumbnailUrl: 'javascript:alert(1)', // malicious thumbnail must be dropped while keeping valid file
        },
        {
          id: 'att-xlsx',
          contentType: 'reference',
          name: 'pavilion-budget.xlsx',
          contentUrl: 'https://icf.sharepoint.com/sites/finance/pavilion-budget.xlsx',
        },
        {
          id: 'att-pptx',
          contentType: 'reference',
          name: 'keynote-deck.pptx',
          contentUrl: 'https://icf.sharepoint.com/sites/events/keynote-deck.pptx',
        },
        {
          id: 'att-quote',
          contentType: 'messageReference',
          content: '{"messageId":"m-0"}',
        },
        {
          id: 'att-evil-js',
          contentType: 'reference',
          name: 'evil-click.pdf',
          contentUrl: 'javascript:alert(document.cookie)',
        },
        {
          id: 'att-evil-data',
          contentType: 'reference',
          name: 'evil-data.pdf',
          contentUrl: 'data:text/html,<script>alert(1)</script>',
        },
        {
          id: 'att-evil-http',
          contentType: 'reference',
          name: 'insecure.pdf',
          contentUrl: 'http://icf.sharepoint.com/insecure.pdf',
        },
        {
          id: 'att-evil-creds',
          contentType: 'reference',
          name: 'spoof.pdf',
          contentUrl: 'https://attacker:pass@icf.sharepoint.com/spoof.pdf',
        },
        {
          id: 'att-card',
          contentType: 'application/vnd.microsoft.card.adaptive',
          name: 'Permit Approval Card',
          content: JSON.stringify({
            type: 'AdaptiveCard',
            body: [{ type: 'TextBlock', text: 'Permit Approved' }],
            actions: [{ type: 'Action.OpenUrl', title: 'View', url: 'https://icf.sharepoint.com/permits/42' }],
          }),
        },
      ],
      HostedContents: [
        {
          id: 'hc-1',
          contentType: 'image/png',
          contentBytes: Buffer.from('fake-png-bytes').toString('base64'),
        },
      ],
      BodyHtml:
        '<p>See screenshot:</p><img src="https://graph.microsoft.com/v1.0/chats/19:chat/messages/m1/hostedContents/hc-1/$value">' +
        '<img src="https://graph.microsoft.com/v1.0/chats/19:chat/messages/m1/hostedContents/hc-2/$value">',
    });

    expect(parsed.map((a) => a.ID)).toEqual([
      'att-pdf',
      'att-docx',
      'att-xlsx',
      'att-pptx',
      'att-card',
      'hosted:hc-1',
      'hosted:hc-2',
    ]);

    const pdf = parsed[0]!;
    expect(pdf.FileName).toBe('icf-pavilion-floorplan.pdf');
    expect(pdf.ContentType).toBe('application/pdf');
    expect(pdf.AttachmentKind).toBe('Reference');
    expect(pdf.SourceLabel).toBe('SharePoint');
    expect(pdf.ExternalUrl).toBe(
      'https://icf.sharepoint.com/sites/events/Shared%20Documents/icf-pavilion-floorplan.pdf',
    );
    expect(pdf.ThumbnailUrl).toBe('https://icf.sharepoint.com/_layouts/15/thumb.png');

    const docx = parsed[1]!;
    expect(docx.ContentType).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(docx.SourceLabel).toBe('OneDrive');
    expect(docx.ThumbnailUrl).toBeUndefined();

    expect(parsed[2]!.ContentType).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(parsed[3]!.ContentType).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );

    const card = parsed[4]!;
    expect(card.AttachmentKind).toBe('Card');
    expect(card.ExternalUrl).toBe('https://icf.sharepoint.com/permits/42');

    const hc1 = parsed[5]!;
    expect(hc1.AttachmentKind).toBe('HostedImage');
    expect(hc1.ContentType).toBe('image/png');
    expect(hc1.SizeBytes).toBe(Buffer.from('fake-png-bytes').byteLength);
    expect(hc1.SourceLabel).toBe('Teams');

    const hc2 = parsed[6]!;
    expect(hc2.ID).toBe('hosted:hc-2');
    expect(hc2.AttachmentKind).toBe('HostedImage');
  });

  it('syncs Teams reference PDF attachments, strips <attachment> markup, preserves attachment-only messages, and supports GetAttachmentContent', async () => {
    const tables: Record<string, MockRow[]> = {};
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      AccessToken: 'delegated-teams-token',
      ConnectedAccountID: 'uca-teams-claire',
      ExternalEmail: 'claire@cheese-federation.org',
    } as Awaited<
      ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>
    >);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/me?$select=')) {
        return new Response(
          JSON.stringify({
            id: 'entra-claire-id',
            mail: 'claire@cheese-federation.org',
            userPrincipalName: 'claire@cheese-federation.org',
            displayName: 'Claire Dubois',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/members')) {
        return new Response(
          JSON.stringify({
            value: [
              { userId: 'entra-claire-id', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org' },
              { userId: 'entra-marcus-id', displayName: 'Marcus Chen', email: 'marcus@cheese-federation.org' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/messages?')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'm-pdf-text',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:00:00Z',
                from: { user: { id: 'entra-marcus-id', displayName: 'Marcus Chen' } },
                body: {
                  contentType: 'html',
                  content:
                    '<div><div><attachment id="att-pdf-1"></attachment></div><p>Sharing the updated pavilion floorplan.</p></div>',
                },
                attachments: [
                  {
                    id: 'att-pdf-1',
                    contentType: 'reference',
                    name: 'icf-pavilion-floorplan.pdf',
                    contentUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
                  },
                ],
              },
              {
                id: 'm-pdf-only',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:05:00Z',
                from: { user: { id: 'entra-marcus-id', displayName: 'Marcus Chen' } },
                body: {
                  contentType: 'html',
                  content: '<attachment id="att-pdf-2"></attachment>',
                },
                attachments: [
                  {
                    id: 'att-pdf-2',
                    contentType: 'reference',
                    name: 'catering-schedule.pdf',
                    contentUrl: 'https://icf-my.sharepoint.com/personal/marcus/catering-schedule.pdf',
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/hostedContents/hc-img-9/$value')) {
        return new Response(Uint8Array.from([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (url.includes('/me/chats')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: '19:dm-marcus@unq.gbl.spaces',
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-28T14:05:00Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/shares/') && url.includes('/driveItem/content')) {
        const cateringShareId = `u!${Buffer.from('https://icf-my.sharepoint.com/personal/marcus/catering-schedule.pdf', 'utf8').toString('base64url')}`;
        if (url.includes(encodeURIComponent(cateringShareId))) {
          // Simulate missing Files.Read scope -> graceful fallback to ExternalUrl!
          return new Response('Forbidden', { status: 403 });
        }
        // Simulate 302 pre-signed SharePoint download URL
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icf.sharepoint.com/_download/signed-floorplan.pdf' },
        });
      }
      if (url === 'https://icf.sharepoint.com/_download/signed-floorplan.pdf') {
        // Security check: Authorization header MUST NOT be forwarded to pre-signed redirect URL!
        expect(init?.headers).toBeUndefined();
        return new Response(Buffer.from('%PDF-1.7 floorplan'), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const provider = createInMemoryProvider(tables);
    const ctx = makeTeamsCtx(provider);
    const driver = new TeamsDelegatedChatInboxProvider();

    const syncRes = await driver.SyncAccount(ctx, true);
    expect(syncRes.SyncedThreads).toBe(1);
    expect(syncRes.SyncedMessages).toBe(2);

    const messages = tables['MJ: Inbox Messages']!;
    expect(messages).toHaveLength(2);

    // Message 1: text + PDF reference attachment, <attachment> stripped cleanly
    const msg1 = messages[0]!;
    expect(String(msg1.BodyHTML)).not.toContain('<attachment');
    expect(msg1.BodyPlainText).toBe('Sharing the updated pavilion floorplan.');
    const att1 = JSON.parse(String(msg1.AttachmentsJSON));
    expect(att1).toHaveLength(1);
    expect(att1[0]).toMatchObject({
      ID: 'att-pdf-1',
      FileName: 'icf-pavilion-floorplan.pdf',
      ContentType: 'application/pdf',
      ExternalUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
      AttachmentKind: 'Reference',
      SourceLabel: 'SharePoint',
    });

    // Message 2: attachment-only message is preserved with null BodyHTML and clean fallback snippet
    const msg2 = messages[1]!;
    expect(msg2.BodyHTML).toBeUndefined();
    expect(msg2.BodyPlainText).toBe('');
    const att2 = JSON.parse(String(msg2.AttachmentsJSON));
    expect(att2[0]).toMatchObject({
      ID: 'att-pdf-2',
      FileName: 'catering-schedule.pdf',
      ContentType: 'application/pdf',
      SourceLabel: 'OneDrive',
    });
    expect(tables['MJ: Inbox Threads']![0]!.Snippet).toBe('Attachment: catering-schedule.pdf');

    // GetAttachmentContent: 1) SharePoint 302 pre-signed binary download (without leaking Bearer token)
    const dl1 = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: String(msg1.ProviderMessageID),
      AttachmentID: 'att-pdf-1',
      Attachment: att1[0],
    });
    expect(dl1.Success).toBe(true);
    expect(Buffer.from(dl1.Base64Content!, 'base64').toString('utf8')).toBe('%PDF-1.7 floorplan');
    expect(dl1.ExternalUrl).toBe('https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf');

    // GetAttachmentContent: 2) 403 missing Files.Read gracefully falls back to safe ExternalUrl
    const dl2 = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: String(msg2.ProviderMessageID),
      AttachmentID: 'att-pdf-2',
      Attachment: att2[0],
    });
    expect(dl2.Success).toBe(true);
    expect(dl2.Base64Content).toBeUndefined();
    expect(dl2.ExternalUrl).toBe('https://icf-my.sharepoint.com/personal/marcus/catering-schedule.pdf');

    // GetAttachmentContent: 3) Teams hosted inline image download
    const dlHosted = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: String(msg1.ProviderMessageID),
      AttachmentID: 'hosted:hc-img-9',
      Attachment: {
        ID: 'hosted:hc-img-9',
        FileName: 'teams-image-1.png',
        ContentType: 'image/png',
        SizeBytes: 0,
        AttachmentKind: 'HostedImage',
      },
      MetadataJSON: String(msg1.MetadataJSON),
    });
    expect(dlHosted.Success).toBe(true);
    expect(dlHosted.ContentType).toBe('image/png');
    expect(dlHosted.SizeBytes).toBe(4);
    expect(dlHosted.Base64Content).toBe(Buffer.from([137, 80, 78, 71]).toString('base64'));
  });
});

describe('Bug 2 — Outbound reply read-state and middle-rail summary attribution', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('syncing a self-sent Teams outbound reply NEVER marks thread unread, clears prior unread dot, and matches self via /me Entra ID even when MJ displayName differs', async () => {
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Threads': [
        {
          ID: THREAD_DM_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:dm-marcus@unq.gbl.spaces',
          Subject: 'Marcus Chen',
          Snippet: 'Can we run both tracks in parallel?',
          LastMessageAt: new Date('2026-12-28T15:20:00Z'),
          Status: 'Open',
          IsRead: false,
          UnreadCount: 2,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: MSG_INBOUND_ID,
          ThreadID: THREAD_DM_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:dm-marcus@unq.gbl.spaces-m-1',
          Direction: 'Inbound',
          SenderName: 'Marcus Chen',
          SenderAddress: 'marcus@cheese-federation.org',
          BodyPlainText: 'Can we run both tracks in parallel?',
          ReceivedAt: new Date('2026-12-28T15:20:00Z'),
          IsRead: false,
          IsDraft: false,
          OutboxState: 'None',
        },
      ],
    };

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      AccessToken: 'delegated-teams-token',
      ConnectedAccountID: 'uca-teams-claire',
      ExternalEmail: 'claire@cheese-federation.org',
    } as Awaited<
      ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>
    >);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/me?$select=')) {
        return new Response(
          JSON.stringify({
            id: 'entra-claire-guid-001',
            mail: 'claire.dubois@cheese-federation.org',
            userPrincipalName: 'claire@cheese-federation.org',
            displayName: 'Dubois, Claire (ICF)',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/members')) {
        return new Response(
          JSON.stringify({
            value: [
              // Member email omitted & display name formatted differently from MJ user name
              { userId: 'entra-claire-guid-001', displayName: 'Dubois, Claire (ICF)' },
              { userId: 'entra-marcus-guid-002', displayName: 'Marcus Chen', email: 'marcus@cheese-federation.org' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/messages?')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'm-2-self-reply',
                messageType: 'message',
                createdDateTime: '2026-12-28T15:25:00Z',
                from: { user: { id: 'entra-claire-guid-001', displayName: 'Dubois, Claire (ICF)' } },
                body: { contentType: 'text', content: "Let's run both in parallel" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/me/chats')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: '19:dm-marcus@unq.gbl.spaces',
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-28T15:25:00Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }) as typeof fetch;

    const provider = createInMemoryProvider(tables);
    const driver = new TeamsDelegatedChatInboxProvider();
    // MJ user has Name "Claire D." which does NOT match Teams "Dubois, Claire (ICF)" — must match via /me Entra ID!
    const mjUser = makeClaireUser({ Name: 'Claire D.' });

    const syncRes = await driver.SyncAccount(makeTeamsCtx(provider, mjUser), true);
    expect(syncRes.SyncedMessages).toBe(1);

    const syncedReply = tables['MJ: Inbox Messages']!.find((m) =>
      String(m.ProviderMessageID).endsWith('m-2-self-reply'),
    )!;
    expect(syncedReply.Direction).toBe('Outbound');
    expect(syncedReply.IsRead).toBe(true);

    const updatedThread = tables['MJ: Inbox Threads']![0]!;
    expect(updatedThread.Snippet).toBe("Let's run both in parallel");
    expect(updatedThread.IsRead).toBe(true);
    expect(updatedThread.UnreadCount).toBe(0);
  });

  it('syncing a self-sent Outlook email classifies it as Outbound and clears unread state when it is the newest message', async () => {
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Threads': [
        {
          ID: THREAD_GROUP_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'conv-outlook-1',
          Subject: 'ICF Floorplan Confirmation',
          Snippet: 'Please confirm booth counts.',
          LastMessageAt: new Date('2026-12-28T10:00:00Z'),
          Status: 'Open',
          IsRead: false,
          UnreadCount: 1,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 1,
        },
      ],
    };

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      AccessToken: 'delegated-outlook-token',
      ConnectedAccountID: 'uca-outlook-claire',
      ExternalEmail: 'claire@cheese-federation.org',
    } as Awaited<
      ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>
    >);

    const fakeGraphCommDriver = {
      GetMessages: vi.fn(
        async (): Promise<GetMessagesResult> => ({
          Success: true,
          Messages: [
            {
              ExternalSystemRecordID: 'msg-outlook-self-2',
              ThreadID: 'conv-outlook-1',
              From: 'claire@cheese-federation.org',
              To: 'marcus@cheese-federation.org',
              ToRecipients: ['marcus@cheese-federation.org'],
              Subject: 'Re: ICF Floorplan Confirmation',
              Body: 'Confirmed — 48 booths locked in.',
              ReceivedAt: new Date('2026-12-28T10:30:00Z'),
              SentAt: new Date('2026-12-28T10:30:00Z'),
              // Intentionally omit Direction to verify account-email self-detection!
            },
          ],
          SourceData: [{ isRead: false, hasAttachments: false }],
        }),
      ),
    } as unknown as BaseCommunicationProvider;

    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(fakeGraphCommDriver);

    const provider = createInMemoryProvider(tables);
    const outlookCtx: InboxChannelProviderContext = {
      Provider: provider,
      Principal: { UserID: USER_CLAIRE_ID, ContextUser: makeClaireUser(), IsSystem: false },
      ChannelType: {
        ID: CH_OUTLOOK_ID,
        Name: 'OutlookGraph',
        DisplayName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'First Party',
        IsActive: true,
      } as unknown as MJInboxChannelTypeEntity,
      Account: {
        ID: ACCOUNT_OUTLOOK_ID,
        ChannelTypeID: CH_OUTLOOK_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Claire — Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        UserConnectedAccountID: 'uca-outlook-claire',
        IsActive: true,
        SyncCursorJSON: null,
      } as unknown as MJInboxAccountEntity,
      HmacSecret: TEST_SECRET,
      InternalDomains: ['cheese-federation.org'],
    };

    const driver = new OutlookGraphInboxProvider();
    const res = await driver.SyncAccount(outlookCtx, true);
    expect(res.SyncedMessages).toBe(1);

    const msg = tables['MJ: Inbox Messages']![0]!;
    expect(msg.Direction).toBe('Outbound');
    expect(msg.IsRead).toBe(true);

    const thread = tables['MJ: Inbox Threads']![0]!;
    expect(thread.IsRead).toBe(true);
    expect(thread.UnreadCount).toBe(0);
    expect(thread.Snippet).toBe('Confirmed — 48 booths locked in.');
  });

  it('ListThreads summaries return LastMessageDirection="Outbound" while preserving other participant as SenderName for 1:1 thread header', async () => {
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        {
          ID: CH_TEAMS_ID,
          Name: 'TeamsDelegatedChat',
          DisplayName: 'Microsoft Teams',
          DriverClass: 'TeamsDelegatedChat',
          Category: 'First Party',
          CapabilitiesJSON: JSON.stringify({ Shape: 'Conversation' }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_TEAMS_ID,
          ChannelTypeID: CH_TEAMS_ID,
          ChannelType: 'TeamsDelegatedChat',
          OwnerUserID: USER_CLAIRE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Claire — Teams',
          AddressOrHandle: 'claire@cheese-federation.org',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: THREAD_DM_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:dm-marcus@unq.gbl.spaces',
          Subject: 'Marcus Chen',
          Snippet: "Let's run both in parallel",
          LastMessageAt: new Date('2026-12-28T15:25:00Z'),
          Status: 'Open',
          DeletionState: 'Active',
          IsRead: true,
          UnreadCount: 0,
          IsArchived: false,
          IsStarred: false,
          NeedsReply: false,
          IsExternalAudience: false,
          MessageCount: 2,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: MSG_INBOUND_ID,
          ThreadID: THREAD_DM_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:dm-marcus-1',
          Direction: 'Inbound',
          SourceChannelKind: 'Teams',
          SenderName: 'Marcus Chen',
          SenderAddress: 'marcus@cheese-federation.org',
          RecipientsJSON: JSON.stringify([{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false }]),
          BodyPlainText: 'Can we run both tracks in parallel?',
          ReceivedAt: new Date('2026-12-28T15:20:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'None',
        },
        {
          ID: '82000000-0000-4000-8000-000000000011',
          ThreadID: THREAD_DM_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:dm-marcus-2',
          Direction: 'Outbound',
          SourceChannelKind: 'Teams',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          RecipientsJSON: JSON.stringify([{ Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', IsExternal: false }]),
          BodyPlainText: "Let's run both in parallel",
          SentAt: new Date('2026-12-28T15:25:00Z'),
          ReceivedAt: new Date('2026-12-28T15:25:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'Sent',
        },
      ],
    };

    const provider = createInMemoryProvider(tables);
    const service = new InboxService({ HmacSecret: TEST_SECRET });
    const listRes = await service.ListThreads(provider, makeClaireUser(), {});

    expect(listRes.ThreadSummaries).toHaveLength(1);
    const summary = listRes.ThreadSummaries[0]!;
    // Row header keeps Marcus Chen (the conversation partner), while snippet attribution knows Claire (Outbound) spoke last!
    expect(summary.SenderName).toBe('Marcus Chen');
    expect(summary.LastMessageDirection).toBe('Outbound');
    expect(summary.LastMessageSenderName).toBe('Claire Dubois');
    expect(summary.LastMessageSenderAddress).toBe('claire@cheese-federation.org');
  });
});
