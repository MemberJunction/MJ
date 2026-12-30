import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJInboxThreadEntity } from '@memberjunction/core-entities';
import { InboxService } from '../engine/inbox-service.js';
import {
  CountNonEmptyAttachments,
  HasNonEmptyAttachments,
} from '../engine/inbox-triage-workflow-helpers.js';

const HMAC_SECRET = 'test-attachments-view-hmac-secret-0123456789abcdef';
const USER: UserInfo = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Claire Moreau',
  Email: 'claire@icf.example',
} as UserInfo;

function makeThreadEntity(id: string, accountId: string, status: MJInboxThreadEntity['Status'] = 'Open'): MJInboxThreadEntity {
  return {
    ID: id,
    AccountID: accountId,
    Subject: `ICF Thread ${id}`,
    Snippet: 'Snippet',
    Status: status,
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    MessageCount: 2,
    LastMessageAt: new Date('2026-12-28T12:00:00.000Z'),
  } as unknown as MJInboxThreadEntity;
}

describe('InboxServer AttachmentCount batching + HasAttachmentsOnly + Attachments ViewCounts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('CountNonEmptyAttachments counts non-inline attachments and excludes inline PascalCase/camelCase and malformed payloads', () => {
    expect(CountNonEmptyAttachments(null)).toBe(0);
    expect(CountNonEmptyAttachments('')).toBe(0);
    expect(CountNonEmptyAttachments('[]')).toBe(0);
    expect(CountNonEmptyAttachments('{bad-json')).toBe(0);

    const mixedJson = JSON.stringify([
      { ID: 'a1', FileName: 'charter.pdf', IsInline: false },
      { ID: 'a2', FileName: 'inline-logo.png', IsInline: true },
      { id: 'a3', name: 'inline-sig.jpg', isInline: true },
      { id: 'a4', name: 'budget.xlsx' },
    ]);
    expect(CountNonEmptyAttachments(mixedJson)).toBe(2);
    expect(HasNonEmptyAttachments(mixedJson)).toBe(true);

    const inlineOnlyJson = JSON.stringify([
      { ID: 'i1', FileName: 'cid-img.png', IsInline: true },
      { id: 'i2', name: 'cid-img2.png', isInline: true },
    ]);
    expect(CountNonEmptyAttachments(inlineOnlyJson)).toBe(0);
    expect(HasNonEmptyAttachments(inlineOnlyJson)).toBe(false);
  });

  it('ListThreads computes accurate AttachmentCount per thread in ONE batched query (zero N+1) and excludes drafts/inline/cancelled', async () => {
    const svc = new InboxService({ HmacSecret: HMAC_SECRET });
    const accId = '22222222-2222-4222-8222-222222222222';
    const t1 = makeThreadEntity('aaaa0001-1111-4111-8111-111111111111', accId);
    const t2 = makeThreadEntity('aaaa0002-1111-4111-8111-111111111111', accId);
    const t3 = makeThreadEntity('aaaa0003-1111-4111-8111-111111111111', accId);

    vi.spyOn(svc as unknown as { canReadEntity: () => boolean }, 'canReadEntity').mockReturnValue(true);
    vi.spyOn(svc as unknown as { getDeniedReadFields: () => Set<string> }, 'getDeniedReadFields').mockReturnValue(new Set());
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
    ).mockResolvedValue({ Threads: [t1, t2, t3], TotalCount: 3 });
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
      ChannelDisplayName: 'Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelCategory: 'First Party',
      ChannelShape: 'Mail',
      AccountAddress: 'claire@icf.example',
      AccountScope: 'Personal',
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
      ExcludedAccountIds: { Size: 0, Has: () => false },
      ExcludedThreadIds: { Size: 0, Has: () => false },
      Clauses: [],
      AllCandidateAccountsExcluded: false,
    });

    const runViewSpy = vi.fn(async (params: { EntityName: string; Fields?: string[]; ExtraFilter?: string }) => {
      expect(params.EntityName).toBe('MJ: Inbox Messages');
      expect(params.Fields).toContain('AttachmentsJSON');
      return {
        Success: true,
        Results: [
          {
            ThreadID: t1.ID,
            Direction: 'Inbound',
            SenderName: 'Elena Rossi',
            SenderAddress: 'elena@icf.example',
            IsDraft: false,
            OutboxState: 'None',
            AttachmentsJSON: JSON.stringify([
              { ID: '1', FileName: 'report.pdf', IsInline: false },
              { ID: '2', FileName: 'sig.png', IsInline: true },
            ]),
          },
          {
            ThreadID: t1.ID,
            Direction: 'Outbound',
            SenderName: 'Claire Moreau',
            SenderAddress: 'claire@icf.example',
            IsDraft: false,
            OutboxState: 'Sent',
            AttachmentsJSON: JSON.stringify([{ ID: '3', FileName: 'signed.pdf' }]),
          },
          {
            ThreadID: t1.ID,
            Direction: 'Outbound',
            SenderName: 'Claire Moreau',
            SenderAddress: 'claire@icf.example',
            IsDraft: true,
            OutboxState: 'None',
            AttachmentsJSON: JSON.stringify([{ ID: '4', FileName: 'draft-only.docx' }]),
          },
          {
            ThreadID: t2.ID,
            Direction: 'Inbound',
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@icf.example',
            IsDraft: false,
            OutboxState: 'None',
            AttachmentsJSON: JSON.stringify([{ ID: '5', FileName: 'logo.png', isInline: true }]),
          },
          {
            ThreadID: t3.ID,
            Direction: 'Inbound',
            SenderName: 'Nadia Patel',
            SenderAddress: 'nadia@icf.example',
            IsDraft: false,
            OutboxState: 'None',
            AttachmentsJSON: null,
          },
        ],
      };
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as InstanceType<typeof RunView>);

    const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
    const res = await svc.ListThreads(provider, USER, { Status: 'Open' });

    // Single batched RunView across all 3 threads (ZERO N+1!)
    expect(runViewSpy).toHaveBeenCalledTimes(1);
    const byId = new Map(res.ThreadSummaries.map((s) => [s.ThreadID, s]));
    expect(byId.get(t1.ID)?.AttachmentCount).toBe(2);
    expect(byId.get(t2.ID)?.AttachmentCount).toBe(0);
    expect(byId.get(t3.ID)?.AttachmentCount).toBe(0);
  });

  it('ListThreads(HasAttachmentsOnly: true) filters strictly to attachment threads, excludes Trash, and preserves ViewCounts when empty', async () => {
    const svc = new InboxService({ HmacSecret: HMAC_SECRET });
    const accId = '22222222-2222-4222-8222-222222222222';
    const attThreadId = 'bbbb0001-1111-4111-8111-111111111111';
    const inlineOnlyThreadId = 'bbbb0002-1111-4111-8111-111111111111';

    vi.spyOn(svc as unknown as { canReadEntity: () => boolean }, 'canReadEntity').mockReturnValue(true);
    vi.spyOn(svc as unknown as { getDeniedReadFields: () => Set<string> }, 'getDeniedReadFields').mockReturnValue(new Set());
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
    const resolvedProv2 = {
      ChannelTypeID: '33333333-3333-4333-8333-333333333333',
      ChannelDisplayName: 'Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelCategory: 'First Party',
      ChannelShape: 'Mail',
      AccountAddress: 'claire@icf.example',
      AccountScope: 'Personal',
      ChannelResolved: true,
    };
    const provMap2 = {
      Get: () => resolvedProv2,
      [Symbol.iterator]: function* () {
        yield [accId, resolvedProv2];
      },
    };
    vi.spyOn(
      svc as unknown as { resolveDriverAccessExclusions: () => Promise<unknown> },
      'resolveDriverAccessExclusions',
    ).mockResolvedValue({
      ProvenanceByAccount: provMap2,
      ExcludedAccountIds: { Size: 0, Has: () => false },
      ExcludedThreadIds: { Size: 0, Has: () => false },
      Clauses: [],
      AllCandidateAccountsExcluded: false,
    });

    const capturedClauses: string[][] = [];
    vi.spyOn(
      svc as unknown as { queryPartitionedThreads: (...args: unknown[]) => Promise<unknown> },
      'queryPartitionedThreads',
    ).mockImplementation(async (...args: unknown[]) => {
      capturedClauses.push(args[4] as string[]);
      return { Threads: [makeThreadEntity(attThreadId, accId)], TotalCount: 1 };
    });
    vi.spyOn(
      svc as unknown as { scrubRevokedThreadTriageSummaries: () => Promise<void> },
      'scrubRevokedThreadTriageSummaries',
    ).mockResolvedValue(undefined);
    vi.spyOn(
      svc as unknown as { buildThreadSummaries: () => Promise<unknown[]> },
      'buildThreadSummaries',
    ).mockResolvedValue([]);
    const viewCountsSpy = vi.spyOn(svc, 'GetViewCounts').mockResolvedValue({
      Inbox: 15,
      InboxUnread: 4,
      NeedsReply: 3,
      Starred: 2,
      Snoozed: 1,
      Archive: 8,
      Sent: 5,
      Attachments: 1,
    });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [
          {
            ThreadID: attThreadId,
            AttachmentsJSON: JSON.stringify([{ ID: 'x1', FileName: 'plan.pdf', IsInline: false }]),
          },
          {
            ThreadID: inlineOnlyThreadId,
            AttachmentsJSON: JSON.stringify([{ ID: 'x2', FileName: 'logo.png', IsInline: true }]),
          },
        ],
      })),
    } as unknown as InstanceType<typeof RunView>);

    const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
    const res = await svc.ListThreads(provider, USER, {
      HasAttachmentsOnly: true,
      IncludeViewCounts: true,
    });

    expect(res.TotalCount).toBe(1);
    expect(res.ViewCounts?.Inbox).toBe(15);
    expect(res.ViewCounts?.Attachments).toBe(1);
    const clauses = capturedClauses[0] ?? [];
    expect(clauses).toContain(`Status <> 'Trash'`);
    expect(clauses.some((c) => c.includes(attThreadId) && !c.includes(inlineOnlyThreadId))).toBe(true);

    // When AttachmentsJSON is FLS-denied, fail closed (0 rows) while still returning authoritative ViewCounts
    vi.spyOn(svc as unknown as { getDeniedReadFields: () => Set<string> }, 'getDeniedReadFields').mockReturnValue(
      new Set(['attachmentsjson']),
    );
    const deniedRes = await svc.ListThreads(provider, USER, {
      HasAttachmentsOnly: true,
      IncludeViewCounts: true,
    });
    expect(deniedRes.Threads).toEqual([]);
    expect(deniedRes.TotalCount).toBe(0);
    expect(deniedRes.ViewCounts?.Inbox).toBe(15);
    expect(viewCountsSpy).toHaveBeenCalledTimes(2);
  });
});
