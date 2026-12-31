import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  BuildGmailRfc2822Message,
  ConvertGmailBase64UrlToBase64,
  DecodeGmailBase64UrlToBuffer,
  DecodeGmailBase64UrlToUtf8,
  DecodeRfc2047EncodedWords,
  DeriveSourceChannelKind,
  EncodeBufferToGmailBase64Url,
  ExtractGmailMimeContent,
  GMAIL_API_BASE_URL,
  GMAIL_DECLARED_ACTIONS,
  GmailOAuthInboxProvider,
  InboxChannelError,
  InboxChannelRegistry,
  LoadInboxServer,
  ParseGmailIncludedFolders,
  ParseRfc5322Address,
  ParseRfc5322AddressList,
  type InboxChannelProviderContext,
} from '../index.js';

LoadInboxServer();

const TEST_HMAC_SECRET = 'gmail-driver-unit-test-hmac-secret';
const USER_ALICE_ID = '31000000-0000-4000-8000-000000000011';
const ROLE_EXEC_ID = '21000000-0000-4000-8000-000000000011';
const CH_GMAIL_ID = 'C260BFB6-136E-483A-AB12-48CEDFC22B3F';
const ACCOUNT_GMAIL_ID = '51000000-0000-4000-8000-000000000011';
const UCA_GMAIL_ID = '61000000-0000-4000-8000-000000000011';
const UCA_OTHER_ID = '61000000-0000-4000-8000-000000000099';

interface StoredRecord {
  ID: string;
  [key: string]: unknown;
}

interface MockInMemoryDb {
  Provider: IMetadataProvider;
  Threads: StoredRecord[];
  Messages: StoredRecord[];
}

function makeAliceUser(): UserInfo {
  const userObj = {
    ID: USER_ALICE_ID,
    Name: 'Alice Example',
    Email: 'alice@contoso-ops.test',
    Type: 'User',
    IsActive: true,
    IsOwner: false,
    UserRoles: [{ RoleID: ROLE_EXEC_ID, Role: 'Executive' }],
  };
  return userObj as unknown as UserInfo;
}

function extractEqFilterValue(filter: string, fieldName: string): string | null {
  const re = new RegExp(`${fieldName}\\s*=\\s*'([^']*)'`, 'i');
  const match = re.exec(filter);
  return match ? match[1]!.replace(/''/g, "'") : null;
}

function createInMemoryGmailProvider(seed?: {
  Threads?: StoredRecord[];
  Messages?: StoredRecord[];
}): MockInMemoryDb {
  const threads: StoredRecord[] = [...(seed?.Threads ?? [])];
  const messages: StoredRecord[] = [...(seed?.Messages ?? [])];
  let seq = 1;

  const getTable = (entityName: string): StoredRecord[] => {
    if (entityName === 'MJ: Inbox Threads') return threads;
    if (entityName === 'MJ: Inbox Messages') return messages;
    return [];
  };

  const wrapEntity = (entityName: string, initial?: StoredRecord): StoredRecord => {
    const table = getTable(entityName);
    const record: StoredRecord = initial
      ? initial
      : { ID: `70000000-0000-4000-8000-${String(seq++).padStart(12, '0')}` };

    record['Save'] = async (): Promise<boolean> => {
      const idx = table.findIndex((row) => row.ID === record.ID);
      if (idx >= 0) {
        table[idx] = record;
      } else {
        table.push(record);
      }
      return true;
    };
    record['Delete'] = async (): Promise<boolean> => {
      const idx = table.findIndex((row) => row.ID === record.ID);
      if (idx >= 0) {
        table.splice(idx, 1);
      }
      return true;
    };
    return record;
  };

  const providerStub = {
    EntityByName: (name: string) => ({
      Name: name,
      Fields: [
        { Name: 'Subject', MaxLength: 500 },
        { Name: 'Snippet', MaxLength: 1000 },
        { Name: 'SenderName', MaxLength: 255 },
        { Name: 'SenderAddress', MaxLength: 320 },
      ],
    }),
    RunView: async (params: RunViewParams) => {
      const table = getTable(params.EntityName ?? '');
      const filter = params.ExtraFilter ?? '';
      const accountFilter = extractEqFilterValue(filter, 'AccountID');
      const providerMsgFilter = extractEqFilterValue(filter, 'ProviderMessageID');
      const providerThreadFilter = extractEqFilterValue(filter, 'ProviderThreadID');

      const matched = table.filter((row) => {
        if (accountFilter && String(row['AccountID'] ?? '').toLowerCase() !== accountFilter.toLowerCase()) {
          return false;
        }
        if (providerMsgFilter && String(row['ProviderMessageID'] ?? '') !== providerMsgFilter) {
          return false;
        }
        if (providerThreadFilter && String(row['ProviderThreadID'] ?? '') !== providerThreadFilter) {
          return false;
        }
        return true;
      });

      const results =
        params.ResultType === 'entity_object'
          ? matched.map((row) => wrapEntity(params.EntityName ?? '', row))
          : matched.map((row) => ({ ...row }));
      return { Success: true, Results: results };
    },
    GetEntityObject: async (entityName: string) => wrapEntity(entityName),
  };

  return {
    Provider: providerStub as unknown as IMetadataProvider,
    Threads: threads,
    Messages: messages,
  };
}

function makeGmailContext(options?: {
  Provider?: IMetadataProvider;
  SyncPolicyJSON?: string | null;
  SyncCursorJSON?: string | null;
  ChannelActive?: boolean;
  AccountActive?: boolean;
  UserConnectedAccountID?: string | null;
  InternalDomains?: ReadonlyArray<string>;
}): InboxChannelProviderContext {
  const db = options?.Provider ? null : createInMemoryGmailProvider();
  const channelType = {
    ID: CH_GMAIL_ID,
    Name: 'GmailOAuth',
    DisplayName: 'Gmail',
    DriverClass: 'GmailOAuth',
    CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
    IsActive: options?.ChannelActive ?? true,
  } as unknown as MJInboxChannelTypeEntity;

  const account = {
    ID: ACCOUNT_GMAIL_ID,
    DisplayLabel: 'Alice Gmail',
    AddressOrHandle: 'alice@contoso-ops.test',
    AccountScope: 'Personal',
    OwnerUserID: USER_ALICE_ID,
    UserConnectedAccountID:
      options?.UserConnectedAccountID !== undefined ? options.UserConnectedAccountID : UCA_GMAIL_ID,
    SyncPolicyJSON: options?.SyncPolicyJSON ?? null,
    SyncCursorJSON: options?.SyncCursorJSON ?? null,
    IsActive: options?.AccountActive ?? true,
  } as unknown as MJInboxAccountEntity;

  return {
    Provider: options?.Provider ?? db!.Provider,
    Principal: {
      UserID: USER_ALICE_ID,
      ContextUser: makeAliceUser(),
      RoleIDs: [ROLE_EXEC_ID],
    },
    ChannelType: channelType,
    Account: account,
    HmacSecret: TEST_HMAC_SECRET,
    InternalDomains: options?.InternalDomains ?? ['contoso-ops.test'],
  };
}

function mockValidGmailToken(overrides?: {
  ConnectedAccountID?: string;
  AccessToken?: string;
  ExternalEmail?: string | null;
}) {
  return vi
    .spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
    .mockResolvedValue({
      Provider: 'Google',
      AccountTypeCode: 'google',
      TypeID: 'google-type-1',
      ConnectedAccountID: overrides?.ConnectedAccountID ?? UCA_GMAIL_ID,
      ExternalEmail:
        overrides && 'ExternalEmail' in overrides
          ? overrides.ExternalEmail ?? null
          : 'alice@contoso-ops.test',
      AccessToken: overrides?.AccessToken ?? 'ya29.test-gmail-access-token',
      ExpiresAt: new Date(Date.now() + 3600_000),
    });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GmailOAuthInboxProvider — Registration, Capabilities & Metadata', () => {
  it('registers under ClassFactory key GmailOAuth with expected capabilities and declared actions', () => {
    const registry = new InboxChannelRegistry();
    const driver = registry.ResolveDriver('GmailOAuth');
    expect(driver).toBeInstanceOf(GmailOAuthInboxProvider);
    expect(driver.DriverClass).toBe('GmailOAuth');
    expect(DeriveSourceChannelKind({ DriverClass: 'GmailOAuth', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', Name: 'GmailOAuth' })).toBe('Email');

    expect(driver.Capabilities).toMatchObject({
      Shape: 'Mail',
      SupportsRichHtml: true,
      SupportsThreads: true,
      ReadState: { Granularity: 'Message', Bidirectional: true },
      SupportsAttachments: true,
      SupportsSourceTags: true,
      SupportsSourceCorrelationMetadata: false,
    });

    const actions = driver.GetDeclaredActions();
    expect(actions).toEqual(GMAIL_DECLARED_ACTIONS);
    expect(actions.map((a) => a.ActionKey)).toEqual([
      'gmail.applyLabels',
      'gmail.archive',
      'gmail.star',
    ]);
    expect(driver.ResolveActionKeyBySemanticAlias('SyncCategory')?.ActionKey).toBe('gmail.applyLabels');
    expect(driver.ResolveActionKeyBySemanticAlias('MoveBucket')?.ActionKey).toBe('gmail.archive');
    expect(driver.ResolveActionKeyBySemanticAlias('FlagForFollowUp')?.ActionKey).toBe('gmail.star');
  });

  it('ships GmailOAuth seed row in metadata/inbox-channel-types/.inbox-channel-types.json', () => {
    const metaPath = path.resolve(
      process.cwd(),
      '../../../metadata/inbox-channel-types/.inbox-channel-types.json',
    );
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Array<{
      fields: {
        Name: string;
        DriverClass: string;
        UserConnectedAccountTypeID: string | null;
        CapabilitiesJSON: Record<string, unknown>;
        IsActive: boolean;
      };
      primaryKey: { ID: string };
    }>;
    const gmail = raw.find((entry) => entry.fields.Name === 'GmailOAuth');
    expect(gmail).toBeDefined();
    expect(gmail!.fields.DriverClass).toBe('GmailOAuth');
    expect(gmail!.fields.UserConnectedAccountTypeID).toBe(
      '@lookup:MJ: User Connected Account Types.Code=google',
    );
    expect(gmail!.fields.IsActive).toBe(true);
    expect(gmail!.fields.CapabilitiesJSON).toMatchObject({
      Shape: 'Mail',
      SupportsRichHtml: true,
      SupportsAttachments: true,
      SupportsSourceTags: true,
      SupportsSourceCorrelationMetadata: false,
    });
    expect(gmail!.primaryKey.ID).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
  });
});

describe('GmailOAuthInboxProvider — Pure MIME, Base64url, RFC 5322 & Folder Policy Helpers', () => {
  it('round-trips base64url <-> standard base64 and UTF-8 bytes including URL-safe chars and unpadded inputs', () => {
    const original = Buffer.from([0xfb, 0xff, 0xfe, 0x3e, 0x3f, 0x41, 0x42]);
    const b64url = EncodeBufferToGmailBase64Url(original);
    expect(b64url).toMatch(/[-_]/);
    expect(b64url).not.toContain('=');
    const std = ConvertGmailBase64UrlToBase64(b64url);
    expect(std).toBe(original.toString('base64'));
    expect(DecodeGmailBase64UrlToBuffer(b64url).equals(original)).toBe(true);

    const utf8Text = 'Quarterly review — café €125,000 🚀';
    const utf8Encoded = EncodeBufferToGmailBase64Url(Buffer.from(utf8Text, 'utf8'));
    expect(DecodeGmailBase64UrlToUtf8(utf8Encoded)).toBe(utf8Text);
  });

  it('defaults ParseGmailIncludedFolders strictly to INBOX and normalizes Inbox casing', () => {
    expect(ParseGmailIncludedFolders(null)).toEqual(['INBOX']);
    expect(ParseGmailIncludedFolders('')).toEqual(['INBOX']);
    expect(ParseGmailIncludedFolders('{not-valid-json')).toEqual(['INBOX']);
    expect(ParseGmailIncludedFolders(JSON.stringify({ includedFolders: [] }))).toEqual(['INBOX']);
    expect(ParseGmailIncludedFolders(JSON.stringify({ includedFolders: ['Inbox', 'Board'] }))).toEqual([
      'INBOX',
      'Board',
    ]);
  });

  it('parses RFC 5322 addresses and RFC 2047 encoded headers accurately', () => {
    const b64Name = `=?UTF-8?B?${Buffer.from('José García', 'utf8').toString('base64')}?=`;
    expect(DecodeRfc2047EncodedWords(`${b64Name} <jose@acme-assist.test>`)).toBe(
      'José García <jose@acme-assist.test>',
    );
    expect(DecodeRfc2047EncodedWords('=?UTF-8?Q?Caf=C3=A9_Update?=')).toBe('Café Update');

    expect(ParseRfc5322Address('"Doe, Jane" <jane@acme-assist.test>')).toEqual({
      Name: 'Doe, Jane',
      Address: 'jane@acme-assist.test',
    });
    expect(ParseRfc5322Address('bob@contoso-ops.test')).toEqual({
      Name: null,
      Address: 'bob@contoso-ops.test',
    });

    const list = ParseRfc5322AddressList(
      '"Doe, Jane" <jane@acme-assist.test>, Bob Smith <bob@contoso-ops.test>, ops@contoso-ops.test',
    );
    expect(list).toEqual([
      { Name: 'Doe, Jane', Address: 'jane@acme-assist.test' },
      { Name: 'Bob Smith', Address: 'bob@contoso-ops.test' },
      { Name: null, Address: 'ops@contoso-ops.test' },
    ]);
  });

  it('extracts nested multipart text/plain, text/html, downloadable attachments, and inline CID image metadata', () => {
    const plain = EncodeBufferToGmailBase64Url(Buffer.from('Hello plain body', 'utf8'));
    const html = EncodeBufferToGmailBase64Url(Buffer.from('<p>Hello <b>HTML</b> body</p>', 'utf8'));
    const extracted = ExtractGmailMimeContent({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: plain } },
            { mimeType: 'text/html', body: { data: html } },
          ],
        },
        {
          mimeType: 'image/png',
          filename: 'logo.png',
          headers: [
            { name: 'Content-Disposition', value: 'inline; filename="logo.png"' },
            { name: 'Content-ID', value: '<logo@cid>' },
          ],
          body: { attachmentId: 'att-inline', size: 1200 },
        },
        {
          mimeType: 'application/pdf',
          filename: 'Q2-Board-Pack.pdf',
          headers: [{ name: 'Content-Disposition', value: 'attachment; filename="Q2-Board-Pack.pdf"' }],
          body: { attachmentId: 'att-pdf-1', size: 48200 },
        },
      ],
    });

    expect(extracted.PlainText).toBe('Hello plain body');
    expect(extracted.HtmlBody).toBe('<p>Hello <b>HTML</b> body</p>');
    expect(extracted.Attachments).toEqual([
      {
        ID: 'att-inline',
        FileName: 'logo.png',
        ContentType: 'image/png',
        SizeBytes: 1200,
        IsInline: true,
        ContentID: 'logo@cid',
      },
      {
        ID: 'att-pdf-1',
        FileName: 'Q2-Board-Pack.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 48200,
        IsInline: false,
      },
    ]);

    // HTML-only fallback derives clean plain text
    const htmlOnly = ExtractGmailMimeContent({
      mimeType: 'text/html',
      body: { data: html },
    });
    expect(htmlOnly.HtmlBody).toBe('<p>Hello <b>HTML</b> body</p>');
    expect(htmlOnly.PlainText).toContain('Hello HTML body');
  });

  it('composes valid RFC 2822 MIME with threading headers, X-MJ correlation headers, HTML+text, and attachments', () => {
    const built = BuildGmailRfc2822Message({
      From: 'alice@contoso-ops.test',
      To: [{ Address: 'jane@acme-assist.test', Name: 'Doe, Jane', Role: 'To', IsExternal: true }],
      CC: [{ Address: 'bob@contoso-ops.test', Name: 'Bob', Role: 'CC', IsExternal: false }],
      Subject: 'Re: Q2 Renewal\r\nBcc: injected@evil.test',
      BodyPlainText: 'Plain reply text',
      BodyHTML: '<p>Plain <strong>reply</strong> text</p>',
      InReplyTo: '<orig-1@acme-assist.test>',
      References: '<orig-0@acme-assist.test> <orig-1@acme-assist.test>',
      CorrelationThreadID: 'mj-thread-42',
      CorrelationMessageID: 'mj-msg-99',
      Attachments: [
        {
          ID: 'att-out-1',
          FileName: 'summary.txt',
          ContentType: 'text/plain',
          SizeBytes: 11,
          ContentBase64: Buffer.from('hello world', 'utf8').toString('base64'),
        },
      ],
      BoundarySeed: 'seed1234',
      Date: new Date('2026-12-26T15:00:00.000Z'),
    });

    expect(built.InternetMessageID).toBe('<mj-inbox.seed1234@contoso-ops.test>');
    expect(built.RawMessage).toContain('From: alice@contoso-ops.test\r\n');
    expect(built.RawMessage).toContain('To: "Doe, Jane" <jane@acme-assist.test>\r\n');
    expect(built.RawMessage).toContain('Cc: Bob <bob@contoso-ops.test>\r\n');
    // CRLF injection collapsed onto Subject line, never emitted as separate Bcc header
    expect(built.RawMessage).not.toContain('\r\nBcc: injected@evil.test');
    expect(built.RawMessage).toContain('In-Reply-To: <orig-1@acme-assist.test>\r\n');
    expect(built.RawMessage).toContain('References: <orig-0@acme-assist.test> <orig-1@acme-assist.test>\r\n');
    expect(built.RawMessage).toContain('X-MJ-Thread-ID: mj-thread-42\r\n');
    expect(built.RawMessage).toContain('X-MJ-Message-ID: mj-msg-99\r\n');
    expect(built.RawMessage).toContain('Content-Type: multipart/mixed; boundary="mj_mixed_seed1234"');
    expect(built.RawMessage).toContain('Content-Type: multipart/alternative; boundary="mj_alt_seed1234"');
    expect(built.RawMessage).toContain('Content-Disposition: attachment; filename="summary.txt"');
  });
});

describe('GmailOAuthInboxProvider — OAuth Resolution & Security Guards', () => {
  it('rejects inactive channel/account, missing connected account, and token owner mismatch with Definite InboxChannelError', async () => {
    const driver = new GmailOAuthInboxProvider();

    await expect(
      driver.SyncAccount(makeGmailContext({ ChannelActive: false }), false),
    ).rejects.toMatchObject({ name: 'InboxChannelError', HealthStatus: 'Disconnected', FailureKind: 'Definite' });

    await expect(
      driver.SyncAccount(makeGmailContext({ AccountActive: false }), false),
    ).rejects.toMatchObject({ name: 'InboxChannelError', HealthStatus: 'Disconnected', FailureKind: 'Definite' });

    await expect(
      driver.SyncAccount(makeGmailContext({ UserConnectedAccountID: null }), false),
    ).rejects.toMatchObject({ name: 'InboxChannelError', HealthStatus: 'Reauth Required', FailureKind: 'Definite' });

    mockValidGmailToken({ ConnectedAccountID: UCA_OTHER_ID });
    await expect(driver.SyncAccount(makeGmailContext(), false)).rejects.toMatchObject({
      name: 'InboxChannelError',
      HealthStatus: 'Reauth Required',
      FailureKind: 'Definite',
    });

    vi.restoreAllMocks();
    mockValidGmailToken({ ExternalEmail: null });
    await expect(driver.SyncAccount(makeGmailContext(), false)).rejects.toMatchObject({
      name: 'InboxChannelError',
      HealthStatus: 'Reauth Required',
      FailureKind: 'Definite',
    });
  });
});

describe('GmailOAuthInboxProvider — SyncAccount (INBOX Default, MIME, Labels, Incremental historyId & 404 Fallback)', () => {
  it('syncs INBOX-only by default, decodes MIME + attachments + user labels, and stores historyId cursor', async () => {
    const tokenSpy = mockValidGmailToken();
    const db = createInMemoryGmailProvider();
    const ctx = makeGmailContext({ Provider: db.Provider });
    const calls: string[] = [];

    const plainB64 = EncodeBufferToGmailBase64Url(Buffer.from('Hi Alice, please review the deck.', 'utf8'));
    const htmlB64 = EncodeBufferToGmailBase64Url(Buffer.from('<p>Hi Alice, please review the <b>deck</b>.</p>', 'utf8'));

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url === `${GMAIL_API_BASE_URL}/labels`) {
        return jsonResponse({
          labels: [
            { id: 'INBOX', name: 'INBOX', type: 'system' },
            { id: 'UNREAD', name: 'UNREAD', type: 'system' },
            { id: 'Label_Board', name: 'Board Review', type: 'user', color: { backgroundColor: '#4986e7' } },
          ],
        });
      }
      if (url === `${GMAIL_API_BASE_URL}/profile`) {
        return jsonResponse({ emailAddress: 'alice@example.com', historyId: '900150' });
      }
      if (url.startsWith(`${GMAIL_API_BASE_URL}/messages?`)) {
        expect(url).toContain('labelIds=INBOX');
        expect(url).toContain('q=after%3A');
        return jsonResponse({
          messages: [{ id: 'gmail-msg-1', threadId: 'gmail-thread-1' }],
        });
      }
      if (url === `${GMAIL_API_BASE_URL}/messages/gmail-msg-1?format=full`) {
        const recentInternalMs = Date.now() - 2 * 86_400_000;
        return jsonResponse({
          id: 'gmail-msg-1',
          threadId: 'gmail-thread-1',
          historyId: '900150',
          internalDate: String(recentInternalMs),
          labelIds: ['INBOX', 'UNREAD', 'Label_Board'],
          payload: {
            mimeType: 'multipart/mixed',
            headers: [
              { name: 'From', value: '"Henri Dubois" <henri@acme-assist.test>' },
              { name: 'To', value: 'Alice Example <alice@contoso-ops.test>' },
              { name: 'Cc', value: 'CFO <cfo@contoso-ops.test>' },
              { name: 'Subject', value: 'Q2 Board Deck' },
              { name: 'Date', value: 'Sat, 26 Dec 2026 12:00:00 +0000' },
              { name: 'Message-ID', value: '<henri-1@acme-assist.test>' },
            ],
            parts: [
              {
                mimeType: 'multipart/alternative',
                parts: [
                  { mimeType: 'text/plain', body: { data: plainB64 } },
                  { mimeType: 'text/html', body: { data: htmlB64 } },
                ],
              },
              {
                mimeType: 'application/pdf',
                filename: 'board-deck.pdf',
                body: { attachmentId: 'att-gmail-1', size: 2048 },
              },
            ],
          },
        });
      }
      return jsonResponse({ error: 'unexpected url' }, 404);
    });

    const driver = new GmailOAuthInboxProvider();
    const res = await driver.SyncAccount(ctx, false);

    expect(tokenSpy).toHaveBeenCalledWith('Gmail', ctx.Principal.ContextUser, ctx.Provider, {
      ConnectedAccountID: UCA_GMAIL_ID,
    });
    expect(res.SyncedThreads).toBe(1);
    expect(res.SyncedMessages).toBe(1);
    expect(res.NewMessageIDs).toHaveLength(1);
    expect(res.SourceTagsByMessageID).toEqual({
      [res.NewMessageIDs[0]!]: ['Board Review'],
    });
    expect(JSON.parse(res.NextCursorJSON ?? '{}')).toMatchObject({ historyId: '900150' });

    expect(db.Threads).toHaveLength(1);
    expect(db.Messages).toHaveLength(1);
    const savedThread = db.Threads[0] as unknown as MJInboxThreadEntity;
    const savedMsg = db.Messages[0] as unknown as MJInboxMessageEntity;
    expect(savedThread.ProviderThreadID).toBe('gmail-thread-1');
    expect(savedThread.IsExternalAudience).toBe(true);
    expect(savedMsg.SenderName).toBe('Henri Dubois');
    expect(savedMsg.SenderAddress).toBe('henri@acme-assist.test');
    expect(savedMsg.Subject).toBe('Q2 Board Deck');
    expect(savedMsg.BodyPlainText).toBe('Hi Alice, please review the deck.');
    expect(savedMsg.BodyHTML).toBe('<p>Hi Alice, please review the <b>deck</b>.</p>');
    expect(savedMsg.IsRead).toBe(false);
    expect(JSON.parse(savedMsg.AttachmentsJSON ?? '[]')).toEqual([
      {
        ID: 'att-gmail-1',
        FileName: 'board-deck.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 2048,
        IsInline: false,
      },
    ]);
    expect(JSON.parse(savedMsg.MetadataJSON ?? '{}')).toMatchObject({
      internetMessageId: '<henri-1@acme-assist.test>',
    });
    expect(calls.some((u) => u.includes('/history'))).toBe(false);
  });

  it('uses incremental historyId cursor, skips non-INBOX and DRAFT messages, and falls back cleanly on HTTP 404 expired historyId', async () => {
    mockValidGmailToken();
    const db = createInMemoryGmailProvider();
    const ctxInc = makeGmailContext({
      Provider: db.Provider,
      SyncCursorJSON: JSON.stringify({ historyId: '900150' }),
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${GMAIL_API_BASE_URL}/labels`) {
        return jsonResponse({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] });
      }
      if (url.startsWith(`${GMAIL_API_BASE_URL}/history?`)) {
        expect(url).toContain('startHistoryId=900150');
        expect(url).toContain('historyTypes=messageAdded');
        return jsonResponse({
          historyId: '900200',
          history: [
            {
              id: '900180',
              messagesAdded: [
                { message: { id: 'gmail-msg-inc', threadId: 'gmail-thread-inc' } },
                { message: { id: 'gmail-msg-archived', threadId: 'gmail-thread-arch' } },
                { message: { id: 'gmail-msg-draft', threadId: 'gmail-thread-draft' } },
              ],
            },
          ],
        });
      }
      if (url === `${GMAIL_API_BASE_URL}/messages/gmail-msg-inc?format=full`) {
        return jsonResponse({
          id: 'gmail-msg-inc',
          threadId: 'gmail-thread-inc',
          historyId: '900190',
          labelIds: ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'bob@contoso-ops.test' },
              { name: 'To', value: 'alice@contoso-ops.test' },
              { name: 'Subject', value: 'Incremental Hello' },
            ],
            body: { data: EncodeBufferToGmailBase64Url(Buffer.from('Fresh incremental message', 'utf8')) },
          },
        });
      }
      if (url === `${GMAIL_API_BASE_URL}/messages/gmail-msg-archived?format=full`) {
        return jsonResponse({
          id: 'gmail-msg-archived',
          threadId: 'gmail-thread-arch',
          historyId: '900191',
          labelIds: ['Label_ArchiveOnly'],
          payload: { mimeType: 'text/plain', headers: [], body: { data: EncodeBufferToGmailBase64Url(Buffer.from('skip', 'utf8')) } },
        });
      }
      if (url === `${GMAIL_API_BASE_URL}/messages/gmail-msg-draft?format=full`) {
        return jsonResponse({
          id: 'gmail-msg-draft',
          threadId: 'gmail-thread-draft',
          historyId: '900192',
          labelIds: ['INBOX', 'DRAFT'],
          payload: { mimeType: 'text/plain', headers: [], body: { data: EncodeBufferToGmailBase64Url(Buffer.from('draft', 'utf8')) } },
        });
      }
      return jsonResponse({}, 404);
    });

    const driver = new GmailOAuthInboxProvider();
    const incRes = await driver.SyncAccount(ctxInc, false);
    expect(incRes.SyncedMessages).toBe(1);
    expect(db.Messages.map((m) => m['ProviderMessageID'])).toEqual(['gmail-msg-inc']);
    expect(JSON.parse(incRes.NextCursorJSON ?? '{}')).toMatchObject({ historyId: '900200' });

    // Now simulate expired historyId returning 404 -> automatic fallback to messages.list
    const dbFallback = createInMemoryGmailProvider();
    const ctxExpired = makeGmailContext({
      Provider: dbFallback.Provider,
      SyncCursorJSON: JSON.stringify({ historyId: '100001' }),
    });
    const fallbackUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      fallbackUrls.push(url);
      if (url === `${GMAIL_API_BASE_URL}/labels`) {
        return jsonResponse({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] });
      }
      if (url === `${GMAIL_API_BASE_URL}/profile`) {
        return jsonResponse({ emailAddress: 'alice@example.com', historyId: '999999' });
      }
      if (url.startsWith(`${GMAIL_API_BASE_URL}/history?`)) {
        return jsonResponse({ error: { code: 404, message: 'Start history id not found' } }, 404);
      }
      if (url.startsWith(`${GMAIL_API_BASE_URL}/messages?`)) {
        return jsonResponse({ messages: [{ id: 'gmail-msg-recovered', threadId: 'gmail-thread-rec' }] });
      }
      if (url === `${GMAIL_API_BASE_URL}/messages/gmail-msg-recovered?format=full`) {
        return jsonResponse({
          id: 'gmail-msg-recovered',
          threadId: 'gmail-thread-rec',
          historyId: '999999',
          labelIds: ['INBOX'],
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'carol@contoso-ops.test' },
              { name: 'Subject', value: 'Recovered' },
            ],
            body: { data: EncodeBufferToGmailBase64Url(Buffer.from('Recovered body', 'utf8')) },
          },
        });
      }
      return jsonResponse({}, 404);
    });

    const recRes = await driver.SyncAccount(ctxExpired, false);
    expect(fallbackUrls.some((u) => u.includes('/history?'))).toBe(true);
    expect(fallbackUrls.some((u) => u.includes('/messages?labelIds=INBOX'))).toBe(true);
    expect(recRes.SyncedMessages).toBe(1);
    expect(JSON.parse(recRes.NextCursorJSON ?? '{}')).toMatchObject({ historyId: '999999' });
  });

  it('classifies Gmail HTTP 401, 429, and 503 failures into typed InboxChannelError instances', async () => {
    mockValidGmailToken();
    const driver = new GmailOAuthInboxProvider();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'invalid_token' }, 401));
    await expect(driver.SyncAccount(makeGmailContext(), false)).rejects.toMatchObject({
      HealthStatus: 'Reauth Required',
      FailureKind: 'Definite',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'rate_limit' }, 429));
    await expect(driver.SyncAccount(makeGmailContext(), false)).rejects.toMatchObject({
      HealthStatus: 'Throttled',
      FailureKind: 'Definite',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ error: 'backend_down' }, 503));
    await expect(driver.SyncAccount(makeGmailContext(), false)).rejects.toMatchObject({
      HealthStatus: 'Disconnected',
      FailureKind: 'Unknown',
    });
  });
});

describe('GmailOAuthInboxProvider — DispatchMessage, Attachments, Folders, Tags, ApplyAction & Provider Actions', () => {
  it('dispatches RFC 2822 reply with threadId, In-Reply-To, References, X-MJ-Thread-ID/Message-ID, and attachments', async () => {
    mockValidGmailToken();
    const db = createInMemoryGmailProvider({
      Messages: [
        {
          ID: 'msg-parent-1',
          AccountID: ACCOUNT_GMAIL_ID,
          ProviderMessageID: 'gmail-parent-1',
          MetadataJSON: JSON.stringify({ internetMessageId: '<parent-rfc@acme-assist.test>' }),
        },
      ],
    });
    const ctx = makeGmailContext({ Provider: db.Provider });
    let capturedBody: { raw?: string; threadId?: string } | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${GMAIL_API_BASE_URL}/messages/send` && init?.method === 'POST') {
        capturedBody = JSON.parse(String(init.body ?? '{}')) as { raw?: string; threadId?: string };
        return jsonResponse({ id: 'gmail-sent-77', threadId: 'gmail-thread-1' });
      }
      return jsonResponse({}, 404);
    });

    const driver = new GmailOAuthInboxProvider();
    const receipt = await driver.DispatchMessage(ctx, {
      ThreadProviderID: 'gmail-thread-1',
      ReplyToProviderMessageID: 'gmail-parent-1',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'henri@acme-assist.test', Name: 'Henri Dubois', Role: 'To', IsExternal: true }],
      Subject: 'Re: Q2 Board Deck',
      BodyPlainText: 'Approved and attached.',
      BodyHTML: '<p>Approved and attached.</p>',
      Attachments: [
        {
          ID: 'att-send-1',
          FileName: 'approval.txt',
          ContentType: 'text/plain',
          SizeBytes: 8,
          ContentBase64: Buffer.from('APPROVED', 'utf8').toString('base64'),
        },
      ],
      CorrelationThreadID: 'mj-thread-777',
      CorrelationMessageID: 'mj-msg-888',
    });

    expect(receipt.ProviderMessageID).toBe('gmail-sent-77');
    expect(receipt.ProviderThreadID).toBe('gmail-thread-1');
    expect(receipt.InternetMessageID).toContain('@contoso-ops.test>');
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.threadId).toBe('gmail-thread-1');

    const decodedRaw = DecodeGmailBase64UrlToUtf8(capturedBody!.raw!);
    expect(decodedRaw).toContain('From: alice@contoso-ops.test\r\n');
    expect(decodedRaw).toContain('To: Henri Dubois <henri@acme-assist.test>\r\n');
    expect(decodedRaw).toContain('In-Reply-To: <parent-rfc@acme-assist.test>\r\n');
    expect(decodedRaw).toContain('References: <parent-rfc@acme-assist.test>\r\n');
    expect(decodedRaw).toContain('X-MJ-Thread-ID: mj-thread-777\r\n');
    expect(decodedRaw).toContain('X-MJ-Message-ID: mj-msg-888\r\n');
    expect(decodedRaw).toContain('filename="approval.txt"');

    // R3-H8: BCC-only recipients MUST stay in Bcc: header and NEVER be promoted into visible To:!
    capturedBody = null;
    await driver.DispatchMessage(ctx, {
      MessageKind: 'Original',
      Recipients: [
        { Address: 'first@example.org', Role: 'BCC', IsExternal: true },
        { Address: 'second@example.org', Role: 'BCC', IsExternal: true },
      ],
      Subject: 'Confidential BCC Notice',
      BodyPlainText: 'Hidden recipient distribution.',
    });
    expect(capturedBody).not.toBeNull();
    const decodedBccOnly = DecodeGmailBase64UrlToUtf8(capturedBody!.raw!);
    expect(decodedBccOnly).not.toMatch(/^To:.*first@example\.org/im);
    expect(decodedBccOnly).not.toMatch(/^To:.*second@example\.org/im);
    expect(decodedBccOnly).toMatch(/^Bcc:.*first@example\.org/im);
    expect(decodedBccOnly).toMatch(/^Bcc:.*second@example\.org/im);

    // Empty recipients rejected pre-send as Definite
    await expect(
      driver.DispatchMessage(ctx, {
        MessageKind: 'Original',
        Recipients: [],
        Subject: 'Empty',
        BodyPlainText: 'Hi',
      }),
    ).rejects.toBeInstanceOf(InboxChannelError);
  });

  it('downloads attachments via GetAttachmentContent converting Gmail base64url to standard base64', async () => {
    mockValidGmailToken();
    const binary = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xfb, 0xff, 0xfe]); // %PDF + bytes forcing -/_
    const db = createInMemoryGmailProvider({
      Messages: [
        {
          ID: 'msg-att-1',
          AccountID: ACCOUNT_GMAIL_ID,
          ProviderMessageID: 'gmail-msg-1',
          AttachmentsJSON: JSON.stringify([
            {
              ID: 'att-123',
              FileName: 'invoice.pdf',
              ContentType: 'application/pdf',
              SizeBytes: binary.byteLength,
            },
          ]),
        },
      ],
    });
    const ctx = makeGmailContext({ Provider: db.Provider });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${GMAIL_API_BASE_URL}/messages/gmail-msg-1/attachments/att-123`) {
        return jsonResponse({
          size: binary.byteLength,
          data: EncodeBufferToGmailBase64Url(binary),
        });
      }
      return jsonResponse({ error: 'not found' }, 404);
    });

    const driver = new GmailOAuthInboxProvider();
    const result = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: 'gmail-msg-1',
      AttachmentID: 'att-123',
    });
    expect(result).toEqual({
      Success: true,
      Name: 'invoice.pdf',
      ContentType: 'application/pdf',
      Base64Content: binary.toString('base64'),
      SizeBytes: binary.byteLength,
    });

    const missing = await driver.GetAttachmentContent(ctx, {
      ProviderMessageID: 'gmail-msg-1',
      AttachmentID: 'att-missing',
    });
    expect(missing.Success).toBe(false);
    expect(missing.ErrorMessage).toContain('HTTP 404');
  });

  it('lists Gmail folders/labels via ListAccountFolders excluding DRAFT, TRASH, and SPAM with INBOX first', async () => {
    mockValidGmailToken();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        labels: [
          { id: 'Label_2', name: 'Vendors', type: 'user', messagesUnread: 2, messagesTotal: 15 },
          { id: 'TRASH', name: 'TRASH', type: 'system' },
          { id: 'SPAM', name: 'SPAM', type: 'system' },
          { id: 'DRAFT', name: 'DRAFT', type: 'system' },
          { id: 'SENT', name: 'SENT', type: 'system', messagesTotal: 80 },
          { id: 'INBOX', name: 'INBOX', type: 'system', messagesUnread: 7, messagesTotal: 42 },
          { id: 'Label_1', name: 'Board', type: 'user', messagesUnread: 1, messagesTotal: 5 },
        ],
      }),
    );

    const driver = new GmailOAuthInboxProvider();
    const folders = await driver.ListAccountFolders(makeGmailContext());
    expect(folders.map((f) => f.ID)).toEqual(['INBOX', 'SENT', 'Label_1', 'Label_2']);
    expect(folders[0]).toMatchObject({
      ID: 'INBOX',
      DisplayName: 'Inbox',
      UnreadCount: 7,
      MessageCount: 42,
      IsSystemFolder: true,
      SystemFolderType: 'INBOX',
    });
    expect(folders[2]).toMatchObject({
      ID: 'Label_1',
      DisplayName: 'Board',
      IsSystemFolder: false,
    });
  });

  it('supports GetSourceTags and SetSourceTags (add/remove/replace) auto-creating labels while preserving system labels', async () => {
    mockValidGmailToken();
    const labels: Array<{ id: string; name: string; type: string; color?: { backgroundColor?: string } }> = [
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'UNREAD', name: 'UNREAD', type: 'system' },
      { id: 'STARRED', name: 'STARRED', type: 'system' },
      { id: 'Label_VIP', name: 'VIP', type: 'user', color: { backgroundColor: '#fb4c2f' } },
    ];
    let messageLabels = ['INBOX', 'UNREAD', 'Label_VIP'];
    const createdLabels: string[] = [];
    const modifyBodies: Array<{ addLabelIds?: string[]; removeLabelIds?: string[] }> = [];
    let nextLabelNum = 100;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === `${GMAIL_API_BASE_URL}/labels`) {
        return jsonResponse({ labels });
      }
      if (method === 'POST' && url === `${GMAIL_API_BASE_URL}/labels`) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string };
        const created = { id: `Label_${nextLabelNum++}`, name: body.name, type: 'user' };
        labels.push(created);
        createdLabels.push(body.name);
        return jsonResponse(created, 200);
      }
      if (method === 'GET' && url === `${GMAIL_API_BASE_URL}/messages/gmail-m1?format=minimal`) {
        return jsonResponse({ id: 'gmail-m1', labelIds: [...messageLabels] });
      }
      if (method === 'POST' && url === `${GMAIL_API_BASE_URL}/messages/gmail-m1/modify`) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          addLabelIds?: string[];
          removeLabelIds?: string[];
        };
        modifyBodies.push(body);
        const set = new Set(messageLabels);
        for (const id of body.addLabelIds ?? []) set.add(id);
        for (const id of body.removeLabelIds ?? []) set.delete(id);
        messageLabels = [...set];
        return jsonResponse({ id: 'gmail-m1', labelIds: messageLabels });
      }
      return jsonResponse({}, 404);
    });

    const driver = new GmailOAuthInboxProvider();
    const ctx = makeGmailContext();

    // 1. GetSourceTags omits INBOX/UNREAD system labels
    const got = await driver.GetSourceTags(ctx, { ProviderMessageID: 'gmail-m1' });
    expect(got).toEqual({
      Success: true,
      Tags: [{ Name: 'VIP', SourceID: 'Label_VIP', Color: '#fb4c2f' }],
    });

    // 2. SetSourceTags add -> auto-creates 'Board' and preserves VIP + INBOX + UNREAD
    const addRes = await driver.SetSourceTags(ctx, {
      ProviderMessageIDs: ['gmail-m1', 'draft-placeholder-1'],
      Tags: ['Board', 'vip'],
      Mode: 'add',
    });
    expect(addRes).toMatchObject({
      Success: true,
      PropagatedToSource: true,
      UpdatedCount: 1,
      AppliedTags: ['VIP', 'Board'],
    });
    expect(createdLabels).toEqual(['Board']);
    expect(messageLabels).toEqual(expect.arrayContaining(['INBOX', 'UNREAD', 'Label_VIP', 'Label_100']));

    // 3. SetSourceTags remove -> removes only VIP, keeps Board + INBOX + UNREAD
    const remRes = await driver.SetSourceTags(ctx, {
      ProviderMessageIDs: ['gmail-m1'],
      Tags: ['vip'],
      Mode: 'remove',
    });
    expect(remRes).toMatchObject({
      Success: true,
      AppliedTags: ['Board'],
    });
    expect(messageLabels).toEqual(expect.arrayContaining(['INBOX', 'UNREAD', 'Label_100']));
    expect(messageLabels).not.toContain('Label_VIP');

    // 4. SetSourceTags replace -> replaces user labels with 'Legal' while strictly preserving INBOX & UNREAD
    const repRes = await driver.SetSourceTags(ctx, {
      ProviderMessageIDs: ['gmail-m1'],
      Tags: ['Legal'],
      Mode: 'replace',
    });
    expect(repRes).toMatchObject({
      Success: true,
      AppliedTags: ['Legal'],
    });
    expect(createdLabels).toEqual(['Board', 'Legal']);
    expect(messageLabels).toEqual(expect.arrayContaining(['INBOX', 'UNREAD', 'Label_101']));
    expect(messageLabels).not.toContain('Label_100');
    // Verify NO modify call ever touched system labels INBOX or UNREAD
    for (const body of modifyBodies) {
      expect(body.removeLabelIds ?? []).not.toContain('INBOX');
      expect(body.removeLabelIds ?? []).not.toContain('UNREAD');
    }
  });

  it('executes all 6 bidirectional ApplyAction mutations plus Snooze no-op and placeholder skipping', async () => {
    mockValidGmailToken();
    const sentPayloads: Array<{ addLabelIds?: string[]; removeLabelIds?: string[] }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      sentPayloads.push(
        JSON.parse(String(init?.body ?? '{}')) as { addLabelIds?: string[]; removeLabelIds?: string[] },
      );
      return jsonResponse({ id: 'gmail-a1', labelIds: [] });
    });

    const driver = new GmailOAuthInboxProvider();
    const ctx = makeGmailContext();

    const cases: Array<{
      action: 'MarkRead' | 'MarkUnread' | 'Archive' | 'Reopen' | 'Star' | 'Unstar';
      expected: { addLabelIds?: string[]; removeLabelIds?: string[] };
    }> = [
      { action: 'MarkRead', expected: { removeLabelIds: ['UNREAD'] } },
      { action: 'MarkUnread', expected: { addLabelIds: ['UNREAD'] } },
      { action: 'Archive', expected: { removeLabelIds: ['INBOX'] } },
      { action: 'Reopen', expected: { addLabelIds: ['INBOX'] } },
      { action: 'Star', expected: { addLabelIds: ['STARRED'] } },
      { action: 'Unstar', expected: { removeLabelIds: ['STARRED'] } },
    ];

    for (const c of cases) {
      const res = await driver.ApplyAction(ctx, {
        Action: c.action,
        ProviderMessageIDs: ['gmail-a1', 'draft-ignore-1'],
      });
      expect(res).toEqual({ Success: true, PropagatedToSource: true, UpdatedCount: 1 });
    }
    expect(sentPayloads).toEqual(cases.map((c) => c.expected));

    // Snooze is a clean no-op with 0 HTTP calls
    const beforeCount = sentPayloads.length;
    const snoozeRes = await driver.ApplyAction(ctx, {
      Action: 'Snooze',
      ProviderMessageIDs: ['gmail-a1'],
    });
    expect(snoozeRes).toEqual({ Success: true, PropagatedToSource: false, UpdatedCount: 0 });
    expect(sentPayloads).toHaveLength(beforeCount);
  });

  it('executes declared provider actions gmail.applyLabels, gmail.archive, and gmail.star with UndoTokens', async () => {
    mockValidGmailToken();
    const labels: Array<{ id: string; name: string; type: string }> = [
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'STARRED', name: 'STARRED', type: 'system' },
      { id: 'Label_Proj', name: 'Projects', type: 'user' },
    ];
    const modifyLog: Array<{ addLabelIds?: string[]; removeLabelIds?: string[] }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === `${GMAIL_API_BASE_URL}/labels`) {
        return jsonResponse({ labels });
      }
      if (method === 'GET' && url === `${GMAIL_API_BASE_URL}/messages/gmail-p1?format=minimal`) {
        return jsonResponse({ id: 'gmail-p1', labelIds: ['INBOX'] });
      }
      if (method === 'POST' && url === `${GMAIL_API_BASE_URL}/messages/gmail-p1/modify`) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          addLabelIds?: string[];
          removeLabelIds?: string[];
        };
        modifyLog.push(body);
        return jsonResponse({ id: 'gmail-p1', labelIds: [] });
      }
      return jsonResponse({}, 404);
    });

    const driver = new GmailOAuthInboxProvider();
    const ctx = makeGmailContext();

    // 1. gmail.applyLabels
    const applyLabelsRes = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.applyLabels',
      ProviderMessageIDs: ['gmail-p1'],
      Params: { labels: 'Projects', mode: 'add' },
    });
    expect(applyLabelsRes.Success).toBe(true);
    expect(applyLabelsRes.PropagatedToSource).toBe(true);
    expect(applyLabelsRes.UndoToken).toMatchObject({ action: 'gmail.applyLabels', appliedTags: 'Projects' });

    // Empty labels in add mode fails cleanly
    const badLabelsRes = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.applyLabels',
      ProviderMessageIDs: ['gmail-p1'],
      Params: { labels: '', mode: 'add' },
    });
    expect(badLabelsRes.Success).toBe(false);

    // 2. gmail.archive (default archive, then move to label + archive)
    const archRes = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.archive',
      ProviderMessageIDs: ['gmail-p1'],
      Params: {},
    });
    expect(archRes.Success).toBe(true);
    expect(archRes.UndoToken).toMatchObject({ previousFolderId: 'INBOX', action: 'Reopen' });

    const moveRes = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.archive',
      ProviderMessageIDs: ['gmail-p1'],
      Params: { folder: 'Projects' },
    });
    expect(moveRes.Success).toBe(true);
    expect(moveRes.UndoToken).toMatchObject({ addedLabelId: 'Label_Proj', labelName: 'Projects' });

    // 3. gmail.star (default true, then portable flagStatus='notFlagged' -> Unstar)
    const starRes = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.star',
      ProviderMessageIDs: ['gmail-p1'],
      Params: { starred: true },
    });
    expect(starRes.Success).toBe(true);
    expect(starRes.UndoToken).toMatchObject({ starred: true, previousStarred: false });

    const unstarRes = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.star',
      ProviderMessageIDs: ['gmail-p1'],
      Params: { flagStatus: 'notFlagged' },
    });
    expect(unstarRes.Success).toBe(true);
    expect(unstarRes.UndoToken).toMatchObject({ starred: false, previousStarred: true });

    expect(modifyLog).toEqual([
      { addLabelIds: ['Label_Proj'] },
      { removeLabelIds: ['INBOX'] },
      { addLabelIds: ['Label_Proj'], removeLabelIds: ['INBOX'] },
      { addLabelIds: ['STARRED'] },
      { removeLabelIds: ['STARRED'] },
    ]);

    // 4. Unknown action rejected cleanly
    const unknown = await driver.ExecuteProviderAction(ctx, {
      ActionKey: 'gmail.unknown',
      ProviderMessageIDs: ['gmail-p1'],
    });
    expect(unknown.Success).toBe(false);
    expect(unknown.PropagatedToSource).toBe(false);
  });
});
