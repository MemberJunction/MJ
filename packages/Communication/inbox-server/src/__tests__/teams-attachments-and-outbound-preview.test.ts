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
  ExtractTeamsAttachmentFallbackText,
  GmailOAuthInboxProvider,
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
    obj.GetAll = () => {
      const copy: Record<string, unknown> = { ...obj };
      delete copy.Save;
      delete copy.GetAll;
      delete copy.LoadFromData;
      return copy;
    };
    obj.LoadFromData = async (data: Record<string, unknown>) => {
      Object.assign(obj, data);
      return true;
    };
    obj.Save = async () => {
      const table = getTable(entityName);
      if (!obj.ID) obj.ID = randomUUID();
      const idx = table.findIndex((r) => r.ID.toLowerCase() === obj.ID.toLowerCase());
      const stored: MockRow = { ...obj };
      delete stored.Save;
      delete stored.GetAll;
      delete stored.LoadFromData;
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
      CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache', Shape: 'Conversation', SupportsAttachments: true }),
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

  it('syncing a verified Sent Items Outlook email classifies it as Outbound and clears unread, while a forged From in Inbox never clears unread (M6)', async () => {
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
        {
          ID: '72000000-0000-4000-8000-000000000099',
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'conv-outlook-forged',
          Subject: 'Wire Transfer Notice',
          Snippet: 'Earlier genuine inbound message.',
          LastMessageAt: new Date('2026-12-28T10:00:00Z'),
          Status: 'Open',
          IsRead: false,
          UnreadCount: 1,
          IsArchived: false,
          IsExternalAudience: true,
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
      ListFolders: vi.fn(async () => ({
        Success: true,
        Folders: [
          { ID: 'inbox-folder-id', Name: 'Inbox', SystemFolderType: 'inbox' },
          { ID: 'sent-folder-id', Name: 'Sent Items', SystemFolderType: 'sent' },
        ],
      })),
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
              Direction: 'Outbound',
            },
            {
              ExternalSystemRecordID: 'msg-outlook-forged-inbox',
              ThreadID: 'conv-outlook-forged',
              From: 'claire@cheese-federation.org',
              To: 'claire@cheese-federation.org',
              ToRecipients: ['claire@cheese-federation.org'],
              Subject: 'Re: Wire Transfer Notice',
              Body: 'Spoofed from-self message sitting unread in Inbox.',
              ReceivedAt: new Date('2026-12-28T10:35:00Z'),
              // Simulate MSGraphProvider tagging From===mailbox as Outbound even though it's unread in Inbox!
              Direction: 'Outbound',
            },
          ],
          SourceData: [
            { isRead: true, hasAttachments: false, parentFolderId: 'sent-folder-id' },
            { isRead: false, hasAttachments: false, parentFolderId: 'inbox-folder-id' },
          ],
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
        CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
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
    expect(res.SyncedMessages).toBe(2);

    const sentMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'msg-outlook-self-2')!;
    expect(sentMsg.Direction).toBe('Outbound');
    expect(sentMsg.IsRead).toBe(true);

    const sentThread = tables['MJ: Inbox Threads']!.find((t) => t.ID === THREAD_GROUP_ID)!;
    expect(sentThread.IsRead).toBe(true);
    expect(sentThread.UnreadCount).toBe(0);
    expect(sentThread.Snippet).toBe('Confirmed — 48 booths locked in.');

    // Forged From sitting unread in Inbox MUST remain unread and NEVER clear thread unread state!
    const forgedMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'msg-outlook-forged-inbox')!;
    expect(forgedMsg.IsRead).toBe(false);
    const forgedThread = tables['MJ: Inbox Threads']!.find(
      (t) => t.ID === '72000000-0000-4000-8000-000000000099',
    )!;
    expect(forgedThread.IsRead).toBe(false);
    expect(forgedThread.UnreadCount).toBe(2);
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
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache', Shape: 'Conversation' }),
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
    expect(summary.LastMessageIsCurrentUser).toBe(true);
  });

  it('H4 & M2: ListThreads ignores Queued Undo replies for attribution and distinguishes Org Shared teammate replies from current user', async () => {
    const USER_ASTRID_ID = '32000000-0000-4000-8000-000000000099';
    const ACCOUNT_SHARED_ID = '52000000-0000-4000-8000-000000000099';
    const THREAD_QUEUED_ID = '72000000-0000-4000-8000-000000000031';
    const THREAD_SHARED_ID = '72000000-0000-4000-8000-000000000032';

    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Channel Types': [
        {
          ID: CH_OUTLOOK_ID,
          Name: 'OutlookGraph',
          DisplayName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'First Party',
          CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache', Shape: 'Mail' }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_OUTLOOK_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          ChannelType: 'OutlookGraph',
          OwnerUserID: USER_CLAIRE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Claire — Outlook',
          AddressOrHandle: 'claire@cheese-federation.org',
          IsActive: true,
        },
        {
          ID: ACCOUNT_SHARED_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          ChannelType: 'OutlookGraph',
          OwnerUserID: USER_ASTRID_ID,
          AccountScope: 'Org Shared',
          DisplayLabel: 'Events Desk',
          AddressOrHandle: 'events@cheese-federation.org',
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [
        {
          ID: THREAD_QUEUED_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'conv-queued-1',
          Subject: 'Budget Approval',
          Snippet: 'Can you send the budget?',
          LastMessageAt: new Date('2026-12-28T15:20:00Z'),
          Status: 'Open',
          DeletionState: 'Active',
          IsRead: true,
          UnreadCount: 0,
          IsArchived: false,
          IsStarred: false,
          NeedsReply: false,
          IsExternalAudience: false,
          MessageCount: 1,
        },
        {
          ID: THREAD_SHARED_ID,
          AccountID: ACCOUNT_SHARED_ID,
          OwnerUserID: USER_ASTRID_ID,
          ProviderThreadID: 'conv-shared-1',
          Subject: 'Press Pass Request',
          Snippet: 'Passes issued — see attached.',
          LastMessageAt: new Date('2026-12-28T15:30:00Z'),
          Status: 'Open',
          DeletionState: 'Active',
          IsRead: true,
          UnreadCount: 0,
          IsArchived: false,
          IsStarred: false,
          NeedsReply: false,
          IsExternalAudience: true,
          MessageCount: 2,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000041',
          ThreadID: THREAD_QUEUED_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'm-q-1',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderName: 'Marcus Chen',
          SenderAddress: 'marcus@cheese-federation.org',
          RecipientsJSON: '[]',
          BodyPlainText: 'Can you send the budget?',
          ReceivedAt: new Date('2026-12-28T15:20:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'None',
        },
        {
          ID: '82000000-0000-4000-8000-000000000042',
          ThreadID: THREAD_QUEUED_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'm-q-2',
          Direction: 'Outbound',
          SourceChannelKind: 'Email',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          SendAuthorizedByUserID: USER_CLAIRE_ID,
          RecipientsJSON: '[]',
          BodyPlainText: 'Sending shortly!',
          ReceivedAt: new Date('2026-12-28T15:21:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'Queued Undo',
        },
        {
          ID: '82000000-0000-4000-8000-000000000043',
          ThreadID: THREAD_SHARED_ID,
          AccountID: ACCOUNT_SHARED_ID,
          OwnerUserID: USER_ASTRID_ID,
          ProviderMessageID: 'm-s-1',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderName: 'Press Desk',
          SenderAddress: 'press@external-news.example',
          RecipientsJSON: '[]',
          BodyPlainText: 'Requesting two press passes.',
          ReceivedAt: new Date('2026-12-28T15:10:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'None',
        },
        {
          ID: '82000000-0000-4000-8000-000000000044',
          ThreadID: THREAD_SHARED_ID,
          AccountID: ACCOUNT_SHARED_ID,
          OwnerUserID: USER_ASTRID_ID,
          ProviderMessageID: 'm-s-2',
          Direction: 'Outbound',
          SourceChannelKind: 'Email',
          SenderName: 'Astrid Lindqvist',
          SenderAddress: 'events@cheese-federation.org',
          SendAuthorizedByUserID: USER_ASTRID_ID,
          RecipientsJSON: '[]',
          BodyPlainText: 'Passes issued — see attached.',
          SentAt: new Date('2026-12-28T15:30:00Z'),
          ReceivedAt: new Date('2026-12-28T15:30:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'Sent',
        },
      ],
    };

    const provider = createInMemoryProvider(tables);
    const service = new InboxService({ HmacSecret: TEST_SECRET });
    const listRes = await service.ListThreads(provider, makeClaireUser(), {});

    // H4: Queued Undo reply must NOT flip attribution to Outbound while Snippet still holds Marcus's text
    const queuedSummary = listRes.ThreadSummaries.find((s) => s.ThreadID === THREAD_QUEUED_ID)!;
    expect(queuedSummary.LastMessageDirection).toBe('Inbound');
    expect(queuedSummary.LastMessageSenderName).toBe('Marcus Chen');
    expect(queuedSummary.LastMessageIsCurrentUser).toBe(false);

    // M2: Org Shared reply authorized by Astrid must NOT claim LastMessageIsCurrentUser=true for Claire
    const sharedSummary = listRes.ThreadSummaries.find((s) => s.ThreadID === THREAD_SHARED_ID)!;
    expect(sharedSummary.LastMessageDirection).toBe('Outbound');
    expect(sharedSummary.LastMessageSenderName).toBe('Astrid Lindqvist');
    expect(sharedSummary.LastMessageIsCurrentUser).toBe(false);
  });
});

describe('Adversarial hardening regressions (H1, H2, H3, H5, M1, M3, M5, L2, L3)', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('H1 & H2: parses SharePoint URLs with spaces/apostrophes and preserves URL-less card, code-snippet, and forwarded messages', () => {
    const parsed = ParseTeamsGraphAttachments({
      Attachments: [
        {
          id: 'att-sp-spaces',
          contentType: 'reference',
          name: "Director's Floorplan.pdf",
          contentUrl:
            "https://icf.sharepoint.com/sites/events/Shared Documents/Microsoft Teams Chat Files/Director's Floorplan.pdf",
        },
      ],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.ExternalUrl).toBe(
      'https://icf.sharepoint.com/sites/events/Shared%20Documents/Microsoft%20Teams%20Chat%20Files/Director%27s%20Floorplan.pdf',
    );

    const cardFallback = ExtractTeamsAttachmentFallbackText([
      {
        id: 'c1',
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: JSON.stringify({ type: 'AdaptiveCard', body: [{ type: 'TextBlock', text: 'Pavilion Status: Ready' }] }),
      },
    ]);
    expect(cardFallback).toContain('Pavilion Status: Ready');

    const codeFallback = ExtractTeamsAttachmentFallbackText([
      {
        id: 's1',
        contentType: 'application/vnd.microsoft.card.codesnippet',
        content: JSON.stringify({ language: 'typescript' }),
      },
    ]);
    expect(codeFallback).toContain('Code snippet (typescript)');

    const fwdFallback = ExtractTeamsAttachmentFallbackText([
      {
        id: 'f1',
        contentType: 'forwardedMessageReference',
        content: JSON.stringify({ messagePreview: 'Meet at Gate B at 9am' }),
      },
    ]);
    expect(fwdFallback).toBe('[Forwarded message] Meet at Gate B at 9am');
  });

  it('H3, H5, M1, M3, L3: Teams re-sync backfills old <attachment> rows, preserves manual Mark unread, rejects same-name guest impersonation, strips hosted img HTML, and decrements older flipped unread rows', async () => {
    const THREAD_BACKFILL_ID = '72000000-0000-4000-8000-000000000051';
    const THREAD_MANUAL_UNREAD_ID = '72000000-0000-4000-8000-000000000052';
    const THREAD_GUEST_ID = '72000000-0000-4000-8000-000000000053';
    const THREAD_OLDER_FLIP_ID = '72000000-0000-4000-8000-000000000054';

    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Threads': [
        {
          ID: THREAD_BACKFILL_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:chat-backfill',
          Subject: 'Marcus Chen',
          Snippet: '<attachment id="att-old"></attachment>',
          LastMessageAt: new Date('2026-12-28T14:00:00Z'),
          Status: 'Open',
          IsRead: true,
          UnreadCount: 0,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 1,
        },
        {
          ID: THREAD_MANUAL_UNREAD_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:chat-manual-unread',
          Subject: 'Marcus Chen',
          Snippet: 'Already sent earlier',
          LastMessageAt: new Date('2026-12-28T14:10:00Z'),
          Status: 'Open',
          // User explicitly marked thread unread as a follow-up reminder!
          IsRead: false,
          UnreadCount: 1,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 1,
        },
        {
          ID: THREAD_GUEST_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:chat-guest',
          Subject: 'External Guest',
          Snippet: 'Earlier note',
          LastMessageAt: new Date('2026-12-28T14:00:00Z'),
          Status: 'Open',
          IsRead: false,
          UnreadCount: 1,
          IsArchived: false,
          IsExternalAudience: true,
          MessageCount: 1,
        },
        {
          ID: THREAD_OLDER_FLIP_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:chat-older-flip',
          Subject: 'Marcus Chen',
          Snippet: 'Newer inbound from Marcus',
          LastMessageAt: new Date('2026-12-28T15:00:00Z'),
          Status: 'Open',
          IsRead: false,
          UnreadCount: 2,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 2,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: '82000000-0000-4000-8000-000000000061',
          ThreadID: THREAD_BACKFILL_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:chat-backfill-m-old',
          Direction: 'Inbound',
          SenderName: 'Marcus Chen',
          BodyPlainText: '<attachment id="att-old"></attachment>',
          BodyHTML: '<div><attachment id="att-old"></attachment></div>',
          AttachmentsJSON: null,
          ReceivedAt: new Date('2026-12-28T14:00:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'None',
        },
        {
          ID: '82000000-0000-4000-8000-000000000062',
          ThreadID: THREAD_MANUAL_UNREAD_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:chat-manual-unread-m-self',
          Direction: 'Outbound',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          BodyPlainText: 'Already sent earlier',
          ReceivedAt: new Date('2026-12-28T14:10:00Z'),
          IsRead: true,
          IsDraft: false,
          OutboxState: 'Sent',
        },
        {
          ID: '82000000-0000-4000-8000-000000000063',
          ThreadID: THREAD_OLDER_FLIP_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:chat-older-flip-m-older-self',
          Direction: 'Inbound',
          SenderName: 'Claire Dubois',
          BodyPlainText: 'My older message misclassified before this PR',
          ReceivedAt: new Date('2026-12-28T14:00:00Z'),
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
            id: 'entra-claire-real',
            mail: 'claire@cheese-federation.org',
            userPrincipalName: 'claire@cheese-federation.org',
            displayName: 'Claire Dubois',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-backfill/members')) {
        return new Response(
          JSON.stringify({
            value: [
              { userId: 'entra-claire-real', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org', tenantId: 'tenant-icf' },
              { userId: 'entra-marcus', displayName: 'Marcus Chen', email: 'marcus@cheese-federation.org', tenantId: 'tenant-icf' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-backfill/messages')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'm-old',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:00:00Z',
                from: { user: { id: 'entra-marcus', displayName: 'Marcus Chen' } },
                body: { contentType: 'html', content: '<div><attachment id="att-old"></attachment></div>' },
                attachments: [
                  {
                    id: 'att-old',
                    contentType: 'reference',
                    name: 'icf-pavilion-floorplan.pdf',
                    contentUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
                  },
                ],
              },
              {
                id: 'm-hosted-img-only',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:05:00Z',
                from: { user: { id: 'entra-marcus', displayName: 'Marcus Chen' } },
                body: {
                  contentType: 'html',
                  content:
                    '<p><img src="https://graph.microsoft.com/v1.0/chats/19:chat-backfill/messages/m-hosted-img-only/hostedContents/hc-only-1/$value"></p>',
                },
              },
              {
                id: 'm-card-only',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:06:00Z',
                from: { user: { id: 'entra-marcus', displayName: 'Marcus Chen' } },
                body: { contentType: 'html', content: '<attachment id="card-only-1"></attachment>' },
                attachments: [
                  {
                    id: 'card-only-1',
                    contentType: 'application/vnd.microsoft.card.adaptive',
                    content: JSON.stringify({ type: 'AdaptiveCard', body: [{ type: 'TextBlock', text: 'Vote closes at 5pm' }] }),
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-manual-unread/members')) {
        return new Response(
          JSON.stringify({
            value: [
              { userId: 'entra-claire-real', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org', tenantId: 'tenant-icf' },
              { userId: 'entra-marcus', displayName: 'Marcus Chen', email: 'marcus@cheese-federation.org', tenantId: 'tenant-icf' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-manual-unread/messages')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'm-self',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:10:00Z',
                from: { user: { id: 'entra-claire-real', displayName: 'Claire Dubois' } },
                body: { contentType: 'text', content: 'Already sent earlier' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-guest/members')) {
        return new Response(
          JSON.stringify({
            value: [
              // Guest listed FIRST with identical display name "Claire Dubois" but DIFFERENT userId & external tenant!
              { userId: 'entra-guest-imposter', displayName: 'Claire Dubois', email: 'claire@external-guest.example', tenantId: 'tenant-external' },
              { userId: 'entra-claire-real', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org', tenantId: 'tenant-icf' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-guest/messages')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'm-guest-1',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:20:00Z',
                from: { user: { id: 'entra-guest-imposter', displayName: 'Claire Dubois' } },
                body: { contentType: 'text', content: 'Hello from external Claire!' },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-older-flip/members')) {
        return new Response(
          JSON.stringify({
            value: [
              { userId: 'entra-claire-real', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org', tenantId: 'tenant-icf' },
              { userId: 'entra-marcus', displayName: 'Marcus Chen', email: 'marcus@cheese-federation.org', tenantId: 'tenant-icf' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/chats/19%3Achat-older-flip/messages')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'm-older-self',
                messageType: 'message',
                createdDateTime: '2026-12-28T14:00:00Z',
                from: { user: { id: 'entra-claire-real', displayName: 'Claire Dubois' } },
                body: { contentType: 'text', content: 'My older message misclassified before this PR' },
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
              { id: '19:chat-backfill', chatType: 'oneOnOne' },
              { id: '19:chat-manual-unread', chatType: 'oneOnOne' },
              { id: '19:chat-guest', chatType: 'oneOnOne' },
              { id: '19:chat-older-flip', chatType: 'oneOnOne' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }) as typeof fetch;

    const provider = createInMemoryProvider(tables);
    const driver = new TeamsDelegatedChatInboxProvider();
    await driver.SyncAccount(makeTeamsCtx(provider), true);

    // H3: Pre-existing attachment-only message has BodyPlainText, BodyHTML, AttachmentsJSON & Snippet cleanly backfilled!
    const oldMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'teams-19:chat-backfill-m-old')!;
    expect(oldMsg.BodyPlainText).toBe('');
    expect(oldMsg.BodyHTML).toBeNull();
    expect(JSON.parse(String(oldMsg.AttachmentsJSON))[0].FileName).toBe('icf-pavilion-floorplan.pdf');

    // M3: Hosted-image-only message stores no dead Graph <img> BodyHTML while extracting HostedImage attachment
    const imgOnlyMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'teams-19:chat-backfill-m-hosted-img-only')!;
    expect(imgOnlyMsg.BodyHTML).toBeUndefined();
    expect(JSON.parse(String(imgOnlyMsg.AttachmentsJSON))[0].ID).toBe('hosted:hc-only-1');

    // H2: Card-only message is preserved with readable card text
    const cardOnlyMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'teams-19:chat-backfill-m-card-only')!;
    expect(cardOnlyMsg).toBeDefined();
    expect(cardOnlyMsg.BodyPlainText).toContain('Vote closes at 5pm');

    // M1: Manual "Mark unread" on already-outbound thread is preserved across re-sync!
    const manualUnreadThread = tables['MJ: Inbox Threads']!.find((t) => t.ID === THREAD_MANUAL_UNREAD_ID)!;
    expect(manualUnreadThread.IsRead).toBe(false);
    expect(manualUnreadThread.UnreadCount).toBe(1);

    // H5: Same-name external guest is classified Inbound + Unread (never Outbound, never clears unread!)
    const guestMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'teams-19:chat-guest-m-guest-1')!;
    expect(guestMsg.Direction).toBe('Inbound');
    expect(guestMsg.IsRead).toBe(false);
    const guestThread = tables['MJ: Inbox Threads']!.find((t) => t.ID === THREAD_GUEST_ID)!;
    expect(guestThread.IsRead).toBe(false);
    expect(guestThread.UnreadCount).toBe(2);
    expect(guestThread.IsExternalAudience).toBe(true);

    // L3: Flipping an older misclassified unread message to Outbound decrements UnreadCount (2 -> 1) without clearing newer unread mail
    const olderFlipThread = tables['MJ: Inbox Threads']!.find((t) => t.ID === THREAD_OLDER_FLIP_ID)!;
    expect(olderFlipThread.UnreadCount).toBe(1);
    expect(olderFlipThread.IsRead).toBe(false);
  });

  it('M5 & L2: GetAttachmentContent cancels oversized chunked streams without Content-Length and rejects non-Microsoft redirect hosts', async () => {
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

    let streamCancelled = false;
    let evilHostFetched = false;
    const spBigUrl = 'https://icf.sharepoint.com/sites/events/huge-video.mp4';
    const spEvilRedirectUrl = 'https://icf.sharepoint.com/sites/events/evil-redirect.pdf';
    const bigShareToken = Buffer.from(spBigUrl, 'utf8').toString('base64url');
    const evilShareToken = Buffer.from(spEvilRedirectUrl, 'utf8').toString('base64url');

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(bigShareToken)) {
        // Chunked stream with NO Content-Length that yields 1 MiB chunks exceeding 25 MiB cap
        let emitted = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            emitted++;
            if (emitted > 30) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(1024 * 1024));
          },
          cancel() {
            streamCancelled = true;
          },
        });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      }
      if (url.includes(evilShareToken)) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://attacker.example.com/steal.pdf' },
        });
      }
      if (url.includes('attacker.example.com')) {
        evilHostFetched = true;
        return new Response('should never be fetched', { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const driver = new TeamsDelegatedChatInboxProvider();
    const ctx = makeTeamsCtx(createInMemoryProvider({}));

    // M5: oversized chunked response cancels stream and gracefully falls back to safe ExternalUrl
    const bigRes = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: 'teams-19:c-m1',
      AttachmentID: 'att-big',
      Attachment: {
        ID: 'att-big',
        FileName: 'huge-video.mp4',
        ContentType: 'video/mp4',
        SizeBytes: 0,
        ExternalUrl: spBigUrl,
        AttachmentKind: 'Reference',
      },
    });
    expect(streamCancelled).toBe(true);
    expect(bigRes.Success).toBe(true);
    expect(bigRes.Base64Content).toBeUndefined();
    expect(bigRes.ExternalUrl).toBe(spBigUrl);

    // L2: redirect to non-Microsoft host is NEVER fetched, gracefully falls back to safe ExternalUrl
    const evilRes = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: 'teams-19:c-m2',
      AttachmentID: 'att-evil',
      Attachment: {
        ID: 'att-evil',
        FileName: 'evil-redirect.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 0,
        ExternalUrl: spEvilRedirectUrl,
        AttachmentKind: 'Reference',
      },
    });
    expect(evilHostFetched).toBe(false);
    expect(evilRes.Success).toBe(true);
    expect(evilRes.Base64Content).toBeUndefined();
    expect(evilRes.ExternalUrl).toBe(spEvilRedirectUrl);
  });

  it('Round 2 fixes: preserves emoji-only and GIF-only Teams messages and keeps unread Gmail forged-From messages Inbound & unread', async () => {
    const tables: Record<string, MockRow[]> = {};

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      AccessToken: 'delegated-token',
      ConnectedAccountID: 'uca-teams-claire',
      ExternalEmail: 'claire@cheese-federation.org',
    } as Awaited<
      ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>
    >);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('gmail.googleapis.com/gmail/v1/users/me/profile')) {
        return new Response(JSON.stringify({ emailAddress: 'claire@cheese-federation.org', historyId: '1000' }), { status: 200 });
      }
      if (url.includes('gmail.googleapis.com/gmail/v1/users/me/labels')) {
        return new Response(
          JSON.stringify({
            labels: [
              { id: 'INBOX', name: 'INBOX', type: 'system' },
              { id: 'UNREAD', name: 'UNREAD', type: 'system' },
              { id: 'SENT', name: 'SENT', type: 'system' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/gm-forged-1')) {
        return new Response(
          JSON.stringify({
            id: 'gm-forged-1',
            threadId: 'gthr-forged-1',
            labelIds: ['INBOX', 'UNREAD'],
            internalDate: String(Date.parse('2026-12-28T16:05:00Z')),
            snippet: 'Website contact form submission',
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'From', value: 'Claire Dubois <claire@cheese-federation.org>' },
                { name: 'To', value: 'claire@cheese-federation.org' },
                { name: 'Subject', value: 'Contact Form Inquiry' },
              ],
              body: { data: Buffer.from('Website contact form submission', 'utf8').toString('base64url') },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages')) {
        return new Response(JSON.stringify({ messages: [{ id: 'gm-forged-1', threadId: 'gthr-forged-1' }] }), {
          status: 200,
        });
      }
      if (url.includes('/me?$select=')) {
        return new Response(
          JSON.stringify({ id: 'entra-claire', mail: 'claire@cheese-federation.org', displayName: 'Claire Dubois' }),
          { status: 200 },
        );
      }
      if (url.includes('/members')) {
        return new Response(
          JSON.stringify({
            value: [
              { userId: 'entra-claire', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org', tenantId: 't1' },
              { userId: 'entra-marcus', displayName: 'Marcus Chen', email: 'marcus@cheese-federation.org', tenantId: 't1' },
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
                id: 'm-emoji-only',
                messageType: 'message',
                createdDateTime: '2026-12-28T16:00:00Z',
                from: { user: { id: 'entra-marcus', displayName: 'Marcus Chen' } },
                body: { contentType: 'html', content: '<p><emoji id="1f600" alt="😀" title="Grinning face"></emoji></p>' },
              },
              {
                id: 'm-gif-only',
                messageType: 'message',
                createdDateTime: '2026-12-28T16:01:00Z',
                from: { user: { id: 'entra-marcus', displayName: 'Marcus Chen' } },
                body: {
                  contentType: 'html',
                  content: '<p><img alt="Party (GIF Image)" src="https://media.giphy.com/media/abc/giphy.gif"></p>',
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/me/chats')) {
        return new Response(JSON.stringify({ value: [{ id: '19:chat-emoji-gif', chatType: 'oneOnOne' }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }) as typeof fetch;

    const provider = createInMemoryProvider(tables);
    const teamsDriver = new TeamsDelegatedChatInboxProvider();
    await teamsDriver.SyncAccount(makeTeamsCtx(provider), true);

    const emojiMsg = tables['MJ: Inbox Messages']!.find((m) => String(m.ProviderMessageID).endsWith('m-emoji-only'))!;
    expect(emojiMsg).toBeDefined();
    expect(emojiMsg.BodyPlainText).toBe('😀');

    const gifMsg = tables['MJ: Inbox Messages']!.find((m) => String(m.ProviderMessageID).endsWith('m-gif-only'))!;
    expect(gifMsg).toBeDefined();
    expect(gifMsg.BodyPlainText).toBe('Party (GIF Image)');

    const teamsThread = tables['MJ: Inbox Threads']!.find((t) => t.ProviderThreadID === 'teams-19:chat-emoji-gif')!;
    expect(teamsThread.Snippet).toBe('Party (GIF Image)');

    // Gmail forged/contact-form From sitting in INBOX+UNREAD without SENT stays Inbound & Unread!
    const gmailCtx: InboxChannelProviderContext = {
      Provider: provider,
      Principal: { UserID: USER_CLAIRE_ID, ContextUser: makeClaireUser(), IsSystem: false },
      ChannelType: {
        ID: '42000000-0000-4000-8000-000000000012',
        Name: 'Gmail',
        DisplayName: 'Gmail',
        DriverClass: 'Gmail',
        Category: 'First Party',
        IsActive: true,
      } as unknown as MJInboxChannelTypeEntity,
      Account: {
        ID: '52000000-0000-4000-8000-000000000012',
        ChannelTypeID: '42000000-0000-4000-8000-000000000012',
        AccountScope: 'Personal',
        DisplayLabel: 'Claire — Gmail',
        AddressOrHandle: 'claire@cheese-federation.org',
        UserConnectedAccountID: 'uca-teams-claire',
        IsActive: true,
        SyncCursorJSON: null,
      } as unknown as MJInboxAccountEntity,
      HmacSecret: TEST_SECRET,
      InternalDomains: ['cheese-federation.org'],
    };
    const gmailDriver = new GmailOAuthInboxProvider();
    await gmailDriver.SyncAccount(gmailCtx, true);

    const forgedGmailMsg = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'gm-forged-1')!;
    expect(forgedGmailMsg.Direction).toBe('Inbound');
    expect(forgedGmailMsg.IsRead).toBe(false);
    const forgedGmailThread = tables['MJ: Inbox Threads']!.find((t) => t.ProviderThreadID === 'gthr-forged-1')!;
    expect(forgedGmailThread.IsRead).toBe(false);
    expect(forgedGmailThread.UnreadCount).toBe(1);
  });
});
