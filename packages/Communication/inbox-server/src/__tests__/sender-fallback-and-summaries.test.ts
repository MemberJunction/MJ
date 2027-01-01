import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJInboxThreadEntity } from '@memberjunction/core-entities';
import {
  ExtractSenderAddressFromSourceItem,
  ExtractSenderFromSourceItem,
  ExtractSenderNameFromSourceItem,
} from '../registries/base-channel-provider.js';
import { InboxService } from '../engine/inbox-service.js';

const HMAC_SECRET = 'test-sender-fallback-hmac-secret-0123456789abcdef';
const USER: UserInfo = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Amith Nagarajan',
  Email: 'amith@memberjunction.com',
} as UserInfo;

function makeThreadEntity(id: string, accountId: string, subject: string): MJInboxThreadEntity {
  return {
    ID: id,
    AccountID: accountId,
    Subject: subject,
    Snippet: 'Out of office until Monday.',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: true,
    MessageCount: 2,
    LastMessageAt: new Date('2026-12-31T18:00:00.000Z'),
  } as unknown as MJInboxThreadEntity;
}

describe('Outlook Automatic Reply sender extraction & ThreadSummary fallbacks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ExtractSenderNameFromSourceItem and ExtractSenderAddressFromSourceItem fall back cleanly from from -> sender -> replyTo -> internetMessageHeaders', () => {
    // 1. Standard Graph message with `from`
    expect(
      ExtractSenderNameFromSourceItem({
        from: { emailAddress: { name: 'Elena Vance', address: 'elena@example.com' } },
      }),
    ).toBe('Elena Vance');
    expect(
      ExtractSenderAddressFromSourceItem({
        from: { emailAddress: { name: 'Elena Vance', address: 'elena@example.com' } },
      }),
    ).toBe('elena@example.com');

    // 2. Exchange Online automatic reply with null/empty `from` but populated `sender`
    const oofWithSender = {
      from: null,
      sender: { emailAddress: { name: 'Jordan Lee', address: 'jordan@partner.org' } },
    };
    expect(ExtractSenderNameFromSourceItem(oofWithSender)).toBe('Jordan Lee');
    expect(ExtractSenderAddressFromSourceItem(oofWithSender)).toBe('jordan@partner.org');

    // 3. Automatic reply with empty `from` & `sender` but populated `replyTo`
    const oofWithReplyTo = {
      from: { emailAddress: { name: '', address: '' } },
      sender: { emailAddress: {} },
      replyTo: [{ emailAddress: { name: 'Priya Patel', address: 'priya@client.io' } }],
    };
    expect(ExtractSenderNameFromSourceItem(oofWithReplyTo)).toBe('Priya Patel');
    expect(ExtractSenderAddressFromSourceItem(oofWithReplyTo)).toBe('priya@client.io');

    // 4. Payload with inline RFC `internetMessageHeaders`: ignores empty `<>` Return-Path,
    //    takes first address on multi-address headers, handles quoted `<`, and skips undecoded RFC 2047 names.
    const oofWithHeaders = {
      from: undefined,
      sender: undefined,
      replyTo: [],
      internetMessageHeaders: [
        { name: 'Return-Path', value: '<>' },
        { name: 'Reply-To', value: '"Claire <Lead> Moreau" <claire@icf.example>, Other <other@icf.example>' },
      ],
    };
    expect(ExtractSenderNameFromSourceItem(oofWithHeaders)).toBe('Claire <Lead> Moreau');
    expect(ExtractSenderAddressFromSourceItem(oofWithHeaders)).toBe('claire@icf.example');

    const rfc2047Headers = {
      internetMessageHeaders: [
        { name: 'From', value: '=?utf-8?B?Q2xhaXJl?= <encoded@icf.example>' },
      ],
    };
    expect(ExtractSenderNameFromSourceItem(rfc2047Headers)).toBeNull();
    expect(ExtractSenderAddressFromSourceItem(rfc2047Headers)).toBe('encoded@icf.example');

    // 5. Completely blank source item returns null (never throws)
    expect(ExtractSenderNameFromSourceItem({})).toBeNull();
    expect(ExtractSenderAddressFromSourceItem({})).toBeNull();
  });

  it('prevents cross-mailbox spoofing by taking Name and Address strictly from the same winning source', () => {
    // 1. Bare `from` address (no display name) + named `replyTo` MUST NOT pair Reply-To's display name with From's address
    const spoofedReplyTo = {
      from: { emailAddress: { name: '', address: 'billing@evil.example' } },
      replyTo: [{ emailAddress: { name: 'Jane Smith (CFO)', address: 'jane@corp.example' } }],
    };
    const resolvedStructured = ExtractSenderFromSourceItem(spoofedReplyTo);
    expect(resolvedStructured.Address).toBe('billing@evil.example');
    expect(resolvedStructured.Name).toBeNull();
    expect(ExtractSenderAddressFromSourceItem(spoofedReplyTo)).toBe('billing@evil.example');
    expect(ExtractSenderNameFromSourceItem(spoofedReplyTo)).not.toBe('Jane Smith (CFO)');
    expect(ExtractSenderNameFromSourceItem(spoofedReplyTo)).toBeNull();

    // 2. Bare `from` address + named `sender` MUST NOT pull display name from `sender`
    const spoofedSender = {
      from: { emailAddress: { name: '   ', address: 'billing@evil.example' } },
      sender: { emailAddress: { name: 'Jane Smith (CFO)', address: 'jane@corp.example' } },
    };
    expect(ExtractSenderAddressFromSourceItem(spoofedSender)).toBe('billing@evil.example');
    expect(ExtractSenderNameFromSourceItem(spoofedSender)).toBeNull();

    // 3. Same paired rule inside `internetMessageHeaders`: bare `From` header + named `Reply-To` header
    const spoofedHeaders = {
      internetMessageHeaders: [
        { name: 'From', value: 'billing@evil.example' },
        { name: 'Reply-To', value: '"Jane Smith (CFO)" <jane@corp.example>' },
      ],
    };
    expect(ExtractSenderAddressFromSourceItem(spoofedHeaders)).toBe('billing@evil.example');
    expect(ExtractSenderNameFromSourceItem(spoofedHeaders)).toBeNull();

    // 4. Encoded RFC 2047 `From` header + plain `Reply-To` header MUST NOT borrow `Reply-To`'s display name
    const encodedFromWithReplyTo = {
      internetMessageHeaders: [
        { name: 'From', value: '=?utf-8?B?Q2xhaXJl?= <billing@evil.example>' },
        { name: 'Reply-To', value: '"Jane Smith (CFO)" <jane@corp.example>' },
      ],
    };
    expect(ExtractSenderAddressFromSourceItem(encodedFromWithReplyTo)).toBe('billing@evil.example');
    expect(ExtractSenderNameFromSourceItem(encodedFromWithReplyTo)).toBeNull();

    // 5. Name-only `from` (no address) + full `replyTo` resolves BOTH fields from the winning addressed source
    const nameOnlyFromWithAddressedReplyTo = {
      from: { emailAddress: { name: 'Spoofed Display Only', address: '' } },
      replyTo: [{ emailAddress: { name: 'Real Sender', address: 'real@corp.example' } }],
    };
    expect(ExtractSenderFromSourceItem(nameOnlyFromWithAddressedReplyTo)).toEqual({
      Name: 'Real Sender',
      Address: 'real@corp.example',
    });

    // 6. When NO candidate has an address, falls back to the first candidate with a non-empty name
    const nameOnlyFallback = {
      from: { emailAddress: { name: 'System Responder', address: '' } },
    };
    expect(ExtractSenderFromSourceItem(nameOnlyFallback)).toEqual({
      Name: 'System Responder',
      Address: null,
    });
  });

  it('buildThreadSummaries includes null-OutboxState inbound messages, runs bounded narrow backfill for truncated threads, and never misattributes CC recipients as sender', async () => {
    const svc = new InboxService({ HmacSecret: HMAC_SECRET });
    const accId = '22222222-2222-4222-8222-222222222222';
    const tNullOutbox = makeThreadEntity(
      'bbbb0001-1111-4111-8111-111111111111',
      accId,
      'Automatic reply: Q4 Planning',
    );
    const tBlankLatest = makeThreadEntity(
      'bbbb0002-1111-4111-8111-111111111111',
      accId,
      'Automatic reply: Board Packet',
    );
    const tTruncated = makeThreadEntity(
      'bbbb0003-1111-4111-8111-111111111111',
      accId,
      'Truncated Thread',
    );
    const tBlankOnlyCc = makeThreadEntity(
      'bbbb0004-1111-4111-8111-111111111111',
      accId,
      'Automatic reply: Out of office',
    );

    vi.spyOn(svc as unknown as { canReadEntity: () => boolean }, 'canReadEntity').mockReturnValue(true);
    vi.spyOn(svc as unknown as { getDeniedReadFields: () => Set<string> }, 'getDeniedReadFields').mockReturnValue(
      new Set(),
    );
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
      svc as unknown as { queryPartitionedThreads: () => Promise<unknown> },
      'queryPartitionedThreads',
    ).mockResolvedValue({ Threads: [tNullOutbox, tBlankLatest, tTruncated, tBlankOnlyCc], TotalCount: 4 });
    vi.spyOn(
      svc as unknown as { scrubRevokedThreadTriageSummaries: () => Promise<void> },
      'scrubRevokedThreadTriageSummaries',
    ).mockResolvedValue(undefined);
    vi.spyOn(
      svc as unknown as { loadTagsForThreads: () => Promise<unknown> },
      'loadTagsForThreads',
    ).mockResolvedValue({ Get: () => [] });

    const resolvedProv = {
      ChannelTypeID: '33333333-3333-4333-8333-333333333333',
      ChannelDisplayName: 'Microsoft Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelCategory: 'First Party',
      ChannelShape: 'Mail',
      AccountAddress: 'amith@memberjunction.com',
      AccountScope: 'Personal',
      CachePolicy: 'EncryptedBodyCache',
      ChannelResolved: true,
    };
    const provMap = {
      Get: () => resolvedProv,
      [Symbol.iterator]: function* () {
        yield [accId, resolvedProv];
      },
    };
    vi.spyOn(
      svc as unknown as { loadAccountChannelProvenanceMap: () => Promise<unknown> },
      'loadAccountChannelProvenanceMap',
    ).mockResolvedValue(provMap);
    vi.spyOn(
      svc as unknown as { resolveDriverAccessExclusions: () => Promise<unknown> },
      'resolveDriverAccessExclusions',
    ).mockResolvedValue({
      ProvenanceByAccount: provMap,
      Clauses: [],
      ExcludedAccountIds: { Size: 0, Has: () => false },
      ExcludedThreadIds: { Size: 0, Has: () => false },
    });

    const capturedParams: Array<Record<string, unknown>> = [];
    let msgQueryCount = 0;
    const runViewMock = vi.fn(async (params: Record<string, unknown>) => {
      capturedParams.push(params);
      if (params['EntityName'] === 'MJ: Inbox Messages') {
        msgQueryCount++;
        if (msgQueryCount === 1) {
          // Primary batch returns rows for 3 threads; tTruncated was cut off by row cap
          return {
            Success: true,
            Results: [
              {
                ThreadID: tNullOutbox.ID,
                Direction: 'Inbound',
                SenderName: 'Maya Lin',
                SenderAddress: 'maya@partner.org',
                RecipientsJSON: '[]',
                MetadataJSON: null,
                AttachmentsJSON: null,
                ReceivedAt: new Date('2026-12-31T17:00:00.000Z'),
                SentAt: null,
                __mj_CreatedAt: new Date('2026-12-31T17:00:00.000Z'),
                IsDraft: false,
                OutboxState: null,
              },
              {
                ThreadID: tBlankLatest.ID,
                Direction: 'Inbound',
                SenderName: 'David Chen',
                SenderAddress: 'david@client.org',
                RecipientsJSON: '[]',
                MetadataJSON: null,
                AttachmentsJSON: null,
                ReceivedAt: new Date('2026-12-31T16:00:00.000Z'),
                SentAt: null,
                __mj_CreatedAt: new Date('2026-12-31T16:00:00.000Z'),
                IsDraft: false,
                OutboxState: 'None',
              },
              {
                ThreadID: tBlankLatest.ID,
                Direction: 'Inbound',
                SenderName: '',
                SenderAddress: '',
                RecipientsJSON: '[]',
                MetadataJSON: null,
                AttachmentsJSON: null,
                ReceivedAt: new Date('2026-12-31T18:00:00.000Z'),
                SentAt: null,
                __mj_CreatedAt: new Date('2026-12-31T18:00:00.000Z'),
                IsDraft: false,
                OutboxState: 'None',
              },
              {
                ThreadID: tBlankOnlyCc.ID,
                Direction: 'Inbound',
                SenderName: '',
                SenderAddress: '',
                RecipientsJSON: JSON.stringify([
                  { Name: 'CC Colleague', Address: 'cc-colleague@partner.org', Role: 'CC', IsExternal: true },
                ]),
                MetadataJSON: null,
                AttachmentsJSON: null,
                ReceivedAt: new Date('2026-12-31T18:30:00.000Z'),
                SentAt: null,
                __mj_CreatedAt: new Date('2026-12-31T18:30:00.000Z'),
                IsDraft: false,
                OutboxState: 'None',
              },
            ],
          };
        }
        // Second call: narrow bounded backfill ONLY for tTruncated
        return {
          Success: true,
          Results: [
            {
              ThreadID: tTruncated.ID,
              Direction: 'Inbound',
              SenderName: 'Sofia Alvarez',
              SenderAddress: 'sofia@partner.org',
              ReceivedAt: new Date('2026-12-31T19:00:00.000Z'),
              SentAt: null,
              __mj_CreatedAt: new Date('2026-12-31T19:00:00.000Z'),
              IsDraft: false,
              OutboxState: 'None',
            },
          ],
        };
      }
      return { Success: true, Results: [] };
    });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewMock,
    } as unknown as RunView);

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    const res = await svc.ListThreads(provider, USER, { View: 'inbox', StartRow: 0, Limit: 50 });
    const byId = new Map(res.ThreadSummaries.map((s) => [s.ThreadID, s]));

    // Primary batch stays bounded (no IgnoreMaxRows), narrow backfill queries ONLY tTruncated without BodyPlainText
    const msgQueries = capturedParams.filter((p) => p['EntityName'] === 'MJ: Inbox Messages');
    expect(msgQueries).toHaveLength(2);
    expect(msgQueries[0]?.['IgnoreMaxRows']).toBeUndefined();
    expect(msgQueries[1]?.['ExtraFilter']).toContain(tTruncated.ID);
    expect(msgQueries[1]?.['ExtraFilter']).not.toContain(tNullOutbox.ID);
    expect(msgQueries[1]?.['Fields']).not.toContain('BodyPlainText');
    expect(typeof msgQueries[1]?.['MaxRows']).toBe('number');
    expect((msgQueries[1]?.['OrderBy'] as string) ?? '').toContain('DESC');

    // Thread 1 recovered Maya Lin despite null OutboxState
    expect(byId.get(tNullOutbox.ID)?.SenderName).toBe('Maya Lin');
    expect(byId.get(tNullOutbox.ID)?.SenderAddress).toBe('maya@partner.org');

    // Thread 2 fell back to David Chen when the latest OOF message had blank SenderName/SenderAddress
    expect(byId.get(tBlankLatest.ID)?.SenderName).toBe('David Chen');
    expect(byId.get(tBlankLatest.ID)?.SenderAddress).toBe('david@client.org');

    // Thread 3 recovered Sofia Alvarez via the bounded narrow backfill
    expect(byId.get(tTruncated.ID)?.SenderName).toBe('Sofia Alvarez');
    expect(byId.get(tTruncated.ID)?.SenderAddress).toBe('sofia@partner.org');

    // Thread 4 has ONLY a CC recipient and no sender on any message -> MUST NOT misattribute CC Colleague as sender
    expect(byId.get(tBlankOnlyCc.ID)?.SenderName).toBe('');
    expect(byId.get(tBlankOnlyCc.ID)?.SenderAddress).toBe('');
  });
});
