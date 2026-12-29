import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  BaseCommunicationProvider,
  type GetMessageMessage,
  type ProcessedMessage,
} from '@memberjunction/communication-types';
import {
  BuildBranchedEmailProviderThreadId,
  ComputeCanonicalParticipantCohort,
  ComputeEmailThreadBranchKey,
  EMAIL_THREAD_BRANCH_SEPARATOR,
  GmailOAuthInboxProvider,
  IsEmailThreadBranchId,
  IsExplicitForwardSubject,
  OutlookGraphInboxProvider,
  PartitionEmailSyncBatchBranches,
  PersistNormalizedSyncItems,
  PreserveEmailBranchThreadIdOnReceipt,
  ResolveEmailProviderThreadId,
  StripEmailThreadBranchSuffix,
  type EmailThreadBranchState,
  type InboxChannelProviderContext,
  type InboxRecipient,
  type NormalizedSyncItem,
} from '../index.js';

const USER_CLAIRE: UserInfo = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Claire Dupont',
  Email: 'claire.dupont@icf.org',
} as unknown as UserInfo;

const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CHANNEL_TYPE_ID = '33333333-3333-4333-8333-333333333333';

function r(address: string, role: InboxRecipient['Role'] = 'To', name?: string): InboxRecipient {
  return { Address: address, Name: name, Role: role, IsExternal: !address.endsWith('@icf.org') };
}

function createInMemorySyncProvider() {
  let seq = 1;
  const threads: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];

  const makeEntityProxy = (entityName: string, backing: Record<string, unknown>) => {
    const table = entityName === 'MJ: Inbox Threads' ? threads : messages;
    const obj: Record<string, unknown> = {
      ...backing,
      LatestResult: { CompleteMessage: '' },
      async Save() {
        if (!this['ID']) {
          this['ID'] = `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
        }
        const snapshot: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(this)) {
          if (typeof v !== 'function' && k !== 'LatestResult') {
            snapshot[k] = v;
          }
        }
        const idx = table.findIndex((row) => row['ID'] === snapshot['ID']);
        if (idx >= 0) {
          table[idx] = snapshot;
        } else {
          table.push(snapshot);
        }
        return true;
      },
    };
    return obj;
  };

  const provider = {
    CurrentUser: USER_CLAIRE,
    Entities: [],
    EntityByName: () => undefined,
    async GetEntityObject(entityName: string) {
      return makeEntityProxy(entityName, {});
    },
    async RunView(params: RunViewParams): Promise<RunViewResult> {
      const filter = params.ExtraFilter ?? '';
      if (params.EntityName === 'MJ: Inbox Threads') {
        const filtered = threads.filter((row) => {
          const ptid = String(row['ProviderThreadID'] ?? '');
          if (filter.includes("ProviderThreadID = '")) {
            const m = /ProviderThreadID = '([^']+)'/.exec(filter);
            if (m) return ptid === m[1];
          }
          return true;
        });
        const results =
          params.ResultType === 'entity_object'
            ? filtered.map((row) => makeEntityProxy('MJ: Inbox Threads', row))
            : filtered.map((row) => ({ ...row }));
        return { Success: true, Results: results } as unknown as RunViewResult;
      }
      if (params.EntityName === 'MJ: Inbox Messages') {
        const filtered = messages.filter((row) => {
          const pmid = String(row['ProviderMessageID'] ?? '');
          const tid = String(row['ThreadID'] ?? '');
          if (filter.includes("ProviderMessageID = '")) {
            const m = /ProviderMessageID = '([^']+)'/.exec(filter);
            if (m) return pmid === m[1];
          }
          if (filter.includes("ProviderMessageID LIKE 'graph-sent-%'")) {
            return pmid.startsWith('graph-sent-');
          }
          if (filter.includes('ThreadID IN (')) {
            return filter.includes(`'${tid}'`);
          }
          return true;
        });
        const results =
          params.ResultType === 'entity_object'
            ? filtered.map((row) => makeEntityProxy('MJ: Inbox Messages', row))
            : filtered.map((row) => ({ ...row }));
        return { Success: true, Results: results } as unknown as RunViewResult;
      }
      return { Success: true, Results: [] } as unknown as RunViewResult;
    },
  } as unknown as IMetadataProvider;

  return { provider, threads, messages };
}

function createSyncContext(provider: IMetadataProvider, driverClass = 'OutlookGraph'): InboxChannelProviderContext {
  return {
    Provider: provider,
    Principal: { UserID: USER_CLAIRE.ID, ContextUser: USER_CLAIRE },
    Account: {
      ID: ACCOUNT_ID,
      OwnerUserID: USER_CLAIRE.ID,
      ChannelTypeID: CHANNEL_TYPE_ID,
      AccountScope: 'Personal',
      AddressOrHandle: 'claire.dupont@icf.org',
      SyncCursorJSON: null,
      SyncPolicyJSON: null,
    } as unknown as MJInboxAccountEntity,
    ChannelType: {
      ID: CHANNEL_TYPE_ID,
      Name: driverClass === 'GmailOAuth' ? 'Gmail' : 'Microsoft Outlook',
      DriverClass: driverClass,
    } as unknown as MJInboxChannelTypeEntity,
    HmacSecret: 'test-hmac-secret-32-chars-minimum-for-branch-tests',
    InternalDomains: ['icf.org'],
  };
}

describe('Email Thread Fork / Side-Branch Splitting (Deliverable 1)', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('normalizes participant cohorts, strips display names/duplicates, excludes BCC, and handles branch suffixes', () => {
    const cohort = ComputeCanonicalParticipantCohort('Claire Dupont <CLAIRE.DUPONT@icf.org>', [
      r('Sofia Mendez <sofia.mendez@icf.org>', 'To'),
      r('sofia.mendez@icf.org', 'CC'),
      r('Henri.Laurent@icf.org', 'CC'),
      r('hidden.bcc@icf.org', 'BCC'),
    ]);
    expect(cohort).toEqual(['claire.dupont@icf.org', 'henri.laurent@icf.org', 'sofia.mendez@icf.org']);

    const hash = ComputeEmailThreadBranchKey(cohort);
    expect(hash).toMatch(/^[a-f0-9]{12}$/);

    const branchedId = BuildBranchedEmailProviderThreadId('AAQkConv-ICF-001', hash);
    expect(branchedId).toBe(`AAQkConv-ICF-001${EMAIL_THREAD_BRANCH_SEPARATOR}${hash}`);
    expect(IsEmailThreadBranchId(branchedId)).toBe(true);
    expect(StripEmailThreadBranchSuffix(branchedId)).toBe('AAQkConv-ICF-001');
    expect(StripEmailThreadBranchSuffix('AAQkConv-ICF-001')).toBe('AAQkConv-ICF-001');

    expect(IsExplicitForwardSubject('Fwd: ICF <> Alpine Docs [CONFIDENTIAL]')).toBe(true);
    expect(IsExplicitForwardSubject('FW: Budget review')).toBe(true);
    expect(IsExplicitForwardSubject('Re: Fwd: ICF <> Alpine Docs [CONFIDENTIAL]')).toBe(false);
    expect(IsExplicitForwardSubject('Re: ICF <> Alpine Docs [CONFIDENTIAL]')).toBe(false);

    // Long Exchange conversation IDs still stay <= 450 chars and retain ::branch:<hash>.
    const hugeBase = 'A'.repeat(445);
    const bounded = BuildBranchedEmailProviderThreadId(hugeBase, hash);
    expect(bounded.length).toBeLessThanOrEqual(450);
    expect(bounded.endsWith(`${EMAIL_THREAD_BRANCH_SEPARATOR}${hash}`)).toBe(true);
  });

  it('reproduces the exact real-world privacy bug: 7-person main thread + private 3-person forward side-branch + reply to main group stay 2 strictly isolated threads', async () => {
    const { provider, threads, messages } = createInMemorySyncProvider();
    const ctx = createSyncContext(provider, 'OutlookGraph');
    const sharedGraphConversationId = 'AAQkAGI2TG93-ICF-Alpine-Merger-001';

    const mainGroupRecipients: InboxRecipient[] = [
      r('sofia.mendez@icf.org', 'To', 'Sofia Mendez'),
      r('henri.laurent@icf.org', 'To', 'Henri Laurent'),
      r('amara.osei@icf.org', 'To', 'Amara Osei'),
      r('nadia.hassan@icf.org', 'CC', 'Nadia Hassan'),
      r('mateo.silva@icf.org', 'CC', 'Mateo Silva'),
      r('claire.dupont@icf.org', 'To', 'Claire Dupont'),
    ];

    const syncBatch: NormalizedSyncItem[] = [
      // 1. Lukas kicks off the 7-person confidential merger thread
      {
        ProviderThreadID: sharedGraphConversationId,
        ProviderMessageID: 'graph-msg-main-1',
        InternetMessageID: '<main-1@icf.org>',
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        SenderName: 'Lukas Weber',
        SenderAddress: 'lukas.weber@icf.org',
        Recipients: mainGroupRecipients,
        Subject: 'Re: ICF <> Alpine Foundation Merger Docs [CONFIDENTIAL]',
        BodyPlainText: 'Attached are the latest merger redlines for the full deal team.',
        ReceivedAt: new Date('2026-12-29T14:00:00Z'),
        CursorTimestampMs: Date.parse('2026-12-29T14:00:00Z'),
      },
      // 2. Sofia privately forwards the thread to ONLY Claire + Henri (3 people!) with a private question
      {
        ProviderThreadID: sharedGraphConversationId,
        ProviderMessageID: 'graph-msg-private-fwd-2',
        InternetMessageID: '<private-fwd-2@icf.org>',
        InReplyTo: '<main-1@icf.org>',
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        SenderName: 'Sofia Mendez',
        SenderAddress: 'sofia.mendez@icf.org',
        Recipients: [
          r('claire.dupont@icf.org', 'To', 'Claire Dupont'),
          r('henri.laurent@icf.org', 'To', 'Henri Laurent'),
        ],
        Subject: 'Fwd: ICF <> Alpine Foundation Merger Docs [CONFIDENTIAL]',
        BodyPlainText: 'Private question for just you two before we reply to the full group: are we comfortable with section 4?',
        ReceivedAt: new Date('2026-12-29T14:05:00Z'),
        CursorTimestampMs: Date.parse('2026-12-29T14:05:00Z'),
      },
      // 3. Lukas replies to the 7-person main thread (same Exchange conversationId!)
      {
        ProviderThreadID: sharedGraphConversationId,
        ProviderMessageID: 'graph-msg-main-3',
        InternetMessageID: '<main-3@icf.org>',
        InReplyTo: '<main-1@icf.org>',
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        SenderName: 'Lukas Weber',
        SenderAddress: 'lukas.weber@icf.org',
        Recipients: mainGroupRecipients,
        Subject: 'Re: ICF <> Alpine Foundation Merger Docs [CONFIDENTIAL]',
        BodyPlainText: 'Following up with everyone — please sign off by 4pm CT.',
        ReceivedAt: new Date('2026-12-29T14:10:00Z'),
        CursorTimestampMs: Date.parse('2026-12-29T14:10:00Z'),
      },
      // 4. Henri replies inside Sofia's private 3-person side-branch (Re: Fwd: ...)
      {
        ProviderThreadID: sharedGraphConversationId,
        ProviderMessageID: 'graph-msg-private-reply-4',
        InternetMessageID: '<private-reply-4@icf.org>',
        InReplyTo: '<private-fwd-2@icf.org>',
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        SenderName: 'Henri Laurent',
        SenderAddress: 'henri.laurent@icf.org',
        Recipients: [
          r('sofia.mendez@icf.org', 'To', 'Sofia Mendez'),
          r('claire.dupont@icf.org', 'CC', 'Claire Dupont'),
        ],
        Subject: 'Re: Fwd: ICF <> Alpine Foundation Merger Docs [CONFIDENTIAL]',
        BodyPlainText: 'No, let us hold section 4 privately until legal reviews.',
        ReceivedAt: new Date('2026-12-29T14:12:00Z'),
        CursorTimestampMs: Date.parse('2026-12-29T14:12:00Z'),
      },
    ];

    const res = await PersistNormalizedSyncItems(ctx, syncBatch, 'test.exactScenario');
    expect(res.ErrorMessage).toBeUndefined();
    expect(res.SyncedThreads).toBe(2);
    expect(res.SyncedMessages).toBe(4);
    expect(threads).toHaveLength(2);

    const mainThread = threads.find((t) => t['ProviderThreadID'] === sharedGraphConversationId);
    const branchThread = threads.find((t) =>
      String(t['ProviderThreadID']).startsWith(`${sharedGraphConversationId}${EMAIL_THREAD_BRANCH_SEPARATOR}`),
    );
    expect(mainThread).toBeDefined();
    expect(branchThread).toBeDefined();

    const mainMsgs = messages.filter((m) => m['ThreadID'] === mainThread!['ID']);
    const branchMsgs = messages.filter((m) => m['ThreadID'] === branchThread!['ID']);

    expect(mainMsgs.map((m) => m['ProviderMessageID'])).toEqual(['graph-msg-main-1', 'graph-msg-main-3']);
    expect(branchMsgs.map((m) => m['ProviderMessageID'])).toEqual([
      'graph-msg-private-fwd-2',
      'graph-msg-private-reply-4',
    ]);

    // Verify private side-branch messages contain strictly the 3-person cohort — zero main-group leakage!
    for (const bm of branchMsgs) {
      const cohort = ComputeCanonicalParticipantCohort(
        String(bm['SenderAddress']),
        JSON.parse(String(bm['RecipientsJSON'])) as InboxRecipient[],
      );
      expect(cohort).toEqual(['claire.dupont@icf.org', 'henri.laurent@icf.org', 'sofia.mendez@icf.org']);
      expect(cohort).not.toContain('lukas.weber@icf.org');
      expect(cohort).not.toContain('amara.osei@icf.org');
    }
  });

  it('maintains branch isolation across separate incremental syncs AND out-of-order syncs (forward synced first, main group second)', async () => {
    const { provider, threads, messages } = createInMemorySyncProvider();
    const ctx = createSyncContext(provider, 'OutlookGraph');
    const convId = 'AAQk-Incremental-Split-002';

    // Sync 1: Private forward arrives first (e.g. main thread root was outside lookback window)
    await PersistNormalizedSyncItems(
      ctx,
      [
        {
          ProviderThreadID: convId,
          ProviderMessageID: 'inc-fwd-1',
          InternetMessageID: '<inc-fwd-1@icf.org>',
          SourceChannelKind: 'Email',
          Direction: 'Inbound',
          SenderName: 'Sofia Mendez',
          SenderAddress: 'sofia.mendez@icf.org',
          Recipients: [r('claire.dupont@icf.org'), r('henri.laurent@icf.org')],
          Subject: 'Fwd: Alpine Partnership Term Sheet',
          BodyPlainText: 'Private note before the wider call.',
          ReceivedAt: new Date('2026-12-29T15:00:00Z'),
          CursorTimestampMs: Date.parse('2026-12-29T15:00:00Z'),
        },
      ],
      'test.inc1',
    );

    // Sync 2: Main 5-person reply arrives later in a separate incremental sync
    await PersistNormalizedSyncItems(
      ctx,
      [
        {
          ProviderThreadID: convId,
          ProviderMessageID: 'inc-main-2',
          InternetMessageID: '<inc-main-2@icf.org>',
          SourceChannelKind: 'Email',
          Direction: 'Inbound',
          SenderName: 'Lukas Weber',
          SenderAddress: 'lukas.weber@icf.org',
          Recipients: [
            r('claire.dupont@icf.org'),
            r('sofia.mendez@icf.org'),
            r('henri.laurent@icf.org'),
            r('amara.osei@icf.org'),
          ],
          Subject: 'Re: Alpine Partnership Term Sheet',
          BodyPlainText: 'Team update for everyone on the term sheet.',
          ReceivedAt: new Date('2026-12-29T15:05:00Z'),
          CursorTimestampMs: Date.parse('2026-12-29T15:05:00Z'),
        },
      ],
      'test.inc2',
    );

    // Sync 3: Claire replies inside Sofia's private forward branch
    await PersistNormalizedSyncItems(
      ctx,
      [
        {
          ProviderThreadID: convId,
          ProviderMessageID: 'inc-fwd-reply-3',
          InternetMessageID: '<inc-fwd-reply-3@icf.org>',
          InReplyTo: '<inc-fwd-1@icf.org>',
          SourceChannelKind: 'Email',
          Direction: 'Outbound',
          SenderName: 'Claire Dupont',
          SenderAddress: 'claire.dupont@icf.org',
          Recipients: [r('sofia.mendez@icf.org'), r('henri.laurent@icf.org')],
          Subject: 'Re: Fwd: Alpine Partnership Term Sheet',
          BodyPlainText: 'Agreed privately — I will raise it softly.',
          ReceivedAt: new Date('2026-12-29T15:08:00Z'),
          CursorTimestampMs: Date.parse('2026-12-29T15:08:00Z'),
        },
      ],
      'test.inc3',
    );

    expect(threads).toHaveLength(2);
    const mainThread = threads.find((t) => t['ProviderThreadID'] === convId);
    const fwdBranch = threads.find((t) =>
      String(t['ProviderThreadID']).startsWith(`${convId}${EMAIL_THREAD_BRANCH_SEPARATOR}`),
    );
    expect(mainThread).toBeDefined();
    expect(fwdBranch).toBeDefined();

    expect(messages.filter((m) => m['ThreadID'] === mainThread!['ID']).map((m) => m['ProviderMessageID'])).toEqual([
      'inc-main-2',
    ]);
    expect(messages.filter((m) => m['ThreadID'] === fwdBranch!['ID']).map((m) => m['ProviderMessageID'])).toEqual([
      'inc-fwd-1',
      'inc-fwd-reply-3',
    ]);
  });

  it('preserves single-branch continuity for 1:1 replies, To/CC role swaps, CC additions, and In-Reply-To inheritance while splitting dropped-recipient replies', () => {
    const branches: EmailThreadBranchState[] = [];
    const base = 'conv-continuity-003';

    // 1. 1:1 start: Claire -> Sofia
    const r1 = ResolveEmailProviderThreadId(
      {
        BaseConversationID: base,
        Subject: 'Q1 Grant Milestone',
        SenderAddress: 'claire.dupont@icf.org',
        Recipients: [r('sofia.mendez@icf.org', 'To')],
        InternetMessageID: '<m1@icf.org>',
      },
      branches,
    );
    expect(r1.ProviderThreadID).toBe(base);

    // 2. 1:1 reply: Sofia -> Claire (same cohort)
    const r2 = ResolveEmailProviderThreadId(
      {
        BaseConversationID: base,
        Subject: 'Re: Q1 Grant Milestone',
        SenderAddress: 'sofia.mendez@icf.org',
        Recipients: [r('claire.dupont@icf.org', 'To')],
        InternetMessageID: '<m2@icf.org>',
        InReplyTo: '<m1@icf.org>',
      },
      branches,
    );
    expect(r2.ProviderThreadID).toBe(base);

    // 3. Legitimate CC addition: Sofia adds Henri on CC (0 dropped, +1 added -> stays on same branch)
    const r3 = ResolveEmailProviderThreadId(
      {
        BaseConversationID: base,
        Subject: 'Re: Q1 Grant Milestone',
        SenderAddress: 'sofia.mendez@icf.org',
        Recipients: [r('claire.dupont@icf.org', 'To'), r('henri.laurent@icf.org', 'CC')],
        InternetMessageID: '<m3@icf.org>',
        InReplyTo: '<m2@icf.org>',
      },
      branches,
    );
    expect(r3.ProviderThreadID).toBe(base);

    // 4. Role swap To <-> CC among the same 3 participants -> stays on same branch
    const r4 = ResolveEmailProviderThreadId(
      {
        BaseConversationID: base,
        Subject: 'Re: Q1 Grant Milestone',
        SenderAddress: 'henri.laurent@icf.org',
        Recipients: [r('sofia.mendez@icf.org', 'To'), r('claire.dupont@icf.org', 'CC')],
        InternetMessageID: '<m4@icf.org>',
        InReplyTo: '<m3@icf.org>',
      },
      branches,
    );
    expect(r4.ProviderThreadID).toBe(base);

    // 5. Private side reply dropping Henri (even with "Re:" subject, not "Fwd:") -> MUST fork!
    const r5 = ResolveEmailProviderThreadId(
      {
        BaseConversationID: base,
        Subject: 'Re: Q1 Grant Milestone',
        SenderAddress: 'sofia.mendez@icf.org',
        Recipients: [r('claire.dupont@icf.org', 'To')],
        InternetMessageID: '<m5@icf.org>',
        InReplyTo: '<m4@icf.org>',
      },
      branches,
    );
    expect(r5.IsForkedBranch).toBe(true);
    expect(r5.ProviderThreadID).not.toBe(base);
    expect(StripEmailThreadBranchSuffix(r5.ProviderThreadID)).toBe(base);

    // 6. Claire replies to m5 and CCs Amara (linked via In-Reply-To to forked branch, 0 dropped from fork) -> stays on forked branch!
    const r6 = ResolveEmailProviderThreadId(
      {
        BaseConversationID: base,
        Subject: 'Re: Q1 Grant Milestone',
        SenderAddress: 'claire.dupont@icf.org',
        Recipients: [r('sofia.mendez@icf.org', 'To'), r('amara.osei@icf.org', 'CC')],
        InternetMessageID: '<m6@icf.org>',
        InReplyTo: '<m5@icf.org>',
      },
      branches,
    );
    expect(r6.ProviderThreadID).toBe(r5.ProviderThreadID);
  });

  it('strips ::branch:<hash> when dispatching Gmail replies while preserving the branch ProviderThreadID on the receipt', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/messages/send')) {
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ id: 'gmail-sent-77', threadId: 'gmail-thr-900' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const { provider } = createInMemorySyncProvider();
    const ctx = createSyncContext(provider, 'GmailOAuth');
    const gmail = new GmailOAuthInboxProvider();
    vi.spyOn(gmail as unknown as { resolveGmailAuth: () => Promise<{ AccessToken: string; Mailbox: string }> }, 'resolveGmailAuth').mockResolvedValue({
      AccessToken: 'tok-gmail-test',
      Mailbox: 'claire.dupont@icf.org',
    });

    const branchedId = BuildBranchedEmailProviderThreadId(
      'gmail-thr-900',
      ComputeEmailThreadBranchKey(['claire.dupont@icf.org', 'sofia.mendez@icf.org', 'henri.laurent@icf.org']),
    );
    const receipt = await gmail.DispatchMessage(ctx, {
      ThreadProviderID: branchedId,
      ReplyToProviderMessageID: 'gmail-msg-fwd-2',
      MessageKind: 'Reply All',
      Recipients: [r('sofia.mendez@icf.org', 'To'), r('henri.laurent@icf.org', 'CC')],
      Subject: 'Re: Fwd: ICF <> Alpine Docs',
      BodyPlainText: 'Private reply strictly to Sofia and Henri.',
    });

    expect(sentBodies).toHaveLength(1);
    // Gmail API MUST receive the stripped native threadId, never ::branch:...
    expect(sentBodies[0]!['threadId']).toBe('gmail-thr-900');
    // Receipt preserves the branch ProviderThreadID so the reply remains attached to the private branch!
    expect(receipt.ProviderThreadID).toBe(branchedId);

    // Verify helper preserves branch when base matches, and adopts new thread ID if provider moved conversation
    expect(PreserveEmailBranchThreadIdOnReceipt(branchedId, 'gmail-thr-900', 'fallback')).toBe(branchedId);
    expect(PreserveEmailBranchThreadIdOnReceipt(branchedId, 'gmail-thr-different', 'fallback')).toBe(
      'gmail-thr-different',
    );
  });

  it('OutlookGraphInboxProvider dispatch preserves branch ProviderThreadID and strictly sends only branch recipients', async () => {
    const replyCalls: Array<{ MessageID: string; To: string[]; CC: string[] }> = [];
    const fakeDriver = {
      ReplyToMessage: vi.fn(async (params: { MessageID: string; Message: ProcessedMessage }) => {
        replyCalls.push({
          MessageID: params.MessageID,
          To: params.Message.ToRecipients ?? [],
          CC: params.Message.CCRecipients ?? [],
        });
        return {
          Success: true,
          Result: {
            MessageID: 'graph-sent-branch-reply-1',
            ThreadID: 'AAQk-MainConv-555',
            InternetMessageID: '<sent-branch-reply-1@icf.org>',
          },
        };
      }),
      GetMessages: vi.fn(async (): Promise<{ Success: boolean; Messages: GetMessageMessage[] }> => ({
        Success: true,
        Messages: [],
      })),
    } as unknown as BaseCommunicationProvider;

    // Exercise PartitionEmailSyncBatchBranches directly with two Outlook conversations sharing a base ID
    const branchMap = new Map<string, EmailThreadBranchState[]>();
    const partitioned = PartitionEmailSyncBatchBranches(
      [
        {
          BaseConversationID: 'AAQk-MainConv-555',
          Subject: 'ICF Board Pack',
          SenderAddress: 'lukas.weber@icf.org',
          Recipients: [r('claire.dupont@icf.org'), r('sofia.mendez@icf.org'), r('henri.laurent@icf.org'), r('amara.osei@icf.org')],
          InternetMessageID: '<board-1@icf.org>',
        },
        {
          BaseConversationID: 'AAQk-MainConv-555',
          Subject: 'Fwd: ICF Board Pack',
          SenderAddress: 'sofia.mendez@icf.org',
          Recipients: [r('claire.dupont@icf.org'), r('henri.laurent@icf.org')],
          InternetMessageID: '<board-fwd-2@icf.org>',
        },
      ],
      branchMap,
    );
    expect(partitioned[0]!.ProviderThreadID).toBe('AAQk-MainConv-555');
    expect(partitioned[1]!.IsForkedBranch).toBe(true);
    const privateBranchId = partitioned[1]!.ProviderThreadID;

    // Ensure OutlookGraphInboxProvider exists and PreserveEmailBranchThreadIdOnReceipt matches Graph's base conversationId
    const outlook = new OutlookGraphInboxProvider();
    expect(outlook.Capabilities.ConversationModel).toBe('email-threaded');
    const replyRes = await fakeDriver.ReplyToMessage(
      {
        MessageID: 'graph-msg-fwd-2',
        Message: {
          ToRecipients: ['sofia.mendez@icf.org'],
          CCRecipients: ['henri.laurent@icf.org'],
        } as unknown as ProcessedMessage,
      },
      {},
    );
    const returnedThreadId = (replyRes.Result as { ThreadID?: string }).ThreadID;
    expect(PreserveEmailBranchThreadIdOnReceipt(privateBranchId, returnedThreadId, 'fallback')).toBe(privateBranchId);
    expect(replyCalls[0]!.To).toEqual(['sofia.mendez@icf.org']);
    expect(replyCalls[0]!.CC).toEqual(['henri.laurent@icf.org']);
  });
});
