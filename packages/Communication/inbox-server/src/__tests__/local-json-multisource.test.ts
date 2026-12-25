import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  Metadata,
  SetProvider,
  type IMetadataProvider,
  type RunViewParams,
  type UserInfo,
} from '@memberjunction/core';
import {
  AppendLocalJsonItems,
  LocalJsonCommunicationProvider,
  MJ_MOCK_COMM_DIR_ENV,
  type LocalJsonMailboxState,
} from '@memberjunction/communication-engine';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  InboxAIService,
  InboxChannelRegistry,
  InboxService,
  LocalJsonMultiSourceInboxProvider,
  ParseSafeLocalJsonSyncPolicy,
} from '../index.js';

const TEST_SECRET = 'unit-test-multisource-hmac-secret';
const USER_EXEC_ID = '31000000-0000-4000-8000-000000000001';
const CH_LOCAL_ID = '41000000-0000-4000-8000-000000000001';
const ACCOUNT_ID = '51000000-0000-4000-8000-000000000001';
const ORG_POLICY_ID = '11000000-0000-4000-8000-000000000001';
const CAT_ACTION_ID = '21000000-0000-4000-8000-000000000001';
const RESOLVER_T0_ID = 'cdac2eb0-2902-42ba-9e94-3d1d16977232';

type FakeRow = Record<string, unknown>;

function makeUser(): UserInfo {
  const user: Record<string, unknown> = {
    ID: USER_EXEC_ID,
    Name: 'Exec Principal',
    Email: 'inbox.exec@meridian.example',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
  };
  Object.defineProperty(user, 'IsOwner', { get: () => true, enumerable: true });
  return user as unknown as UserInfo;
}

interface FakeProviderOptions {
  /** Simulates GenericDatabaseProvider's entity UserViewMaxRows cap (e.g. 1000) when IgnoreMaxRows !== true. */
  DefaultMaxRowsCap?: number;
  /** Enforces UQ_InboxMessage_Account_ProviderMessage on Save(). */
  EnforceUniqueProviderMessageId?: boolean;
  /** Optional hook to fail RunView for a specific entity name. */
  FailRunViewForEntity?: string;
  /** Records RunViewParams passed to RunView for assertions. */
  RecordedRunViews?: RunViewParams[];
}

function makeInMemoryProvider(
  tables: Record<string, FakeRow[]>,
  options: FakeProviderOptions = {},
): IMetadataProvider {
  const ensureTable = (name: string): FakeRow[] => {
    if (!tables[name]) tables[name] = [];
    return tables[name];
  };

  const wrapEntity = (entityName: string, row: FakeRow, isNew: boolean): FakeRow => {
    const obj: FakeRow = {
      ...row,
      IsSaved: !isNew,
      LatestResult: { CompleteMessage: '' },
      GetAll: () => {
        const plain: FakeRow = {};
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v !== 'function' && k !== 'LatestResult' && k !== 'PrimaryKey') {
            plain[k] = v;
          }
        }
        return plain;
      },
      CheckPermissions: () => true,
      InnerLoad: async (key: CompositeKey) => {
        const list = ensureTable(entityName);
        const targetId = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
        const found = list.find((r) => String(r.ID ?? '').toLowerCase() === targetId);
        if (!found) return false;
        Object.assign(obj, found);
        obj.IsSaved = true;
        return true;
      },
      Save: async () => {
        const list = ensureTable(entityName);
        if (!obj.ID) obj.ID = randomUUID();
        const idx = list.findIndex((r) => String(r.ID ?? '').toLowerCase() === String(obj.ID).toLowerCase());
        if (options.EnforceUniqueProviderMessageId && entityName === 'MJ: Inbox Messages' && idx < 0) {
          const dup = list.some(
            (r) =>
              String(r.AccountID ?? '').toLowerCase() === String(obj.AccountID ?? '').toLowerCase() &&
              String(r.ProviderMessageID ?? '') === String(obj.ProviderMessageID ?? ''),
          );
          if (dup) {
            obj.LatestResult = {
              CompleteMessage: `Violation of UNIQUE KEY constraint 'UQ_InboxMessage_Account_ProviderMessage' for '${String(obj.ProviderMessageID)}'.`,
            };
            return false;
          }
        }
        const snapshot = obj.GetAll as () => FakeRow;
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...snapshot() };
        } else {
          list.push(snapshot());
        }
        obj.IsSaved = true;
        return true;
      },
      Delete: async () => {
        const list = ensureTable(entityName);
        const idx = list.findIndex((r) => String(r.ID ?? '').toLowerCase() === String(obj.ID).toLowerCase());
        if (idx >= 0) list.splice(idx, 1);
        return true;
      },
    };
    Object.defineProperty(obj, 'PrimaryKey', {
      get: () => CompositeKey.FromID(String(obj.ID ?? '')),
      enumerable: false,
    });
    return obj;
  };

  const applyFilter = (rows: FakeRow[], filter?: string): FakeRow[] => {
    if (!filter || !filter.trim()) return rows;
    return rows.filter((row) => {
      const idMatch = /\bID\s*=\s*'([^']+)'/i.exec(filter);
      if (idMatch && String(row.ID ?? '').toLowerCase() !== idMatch[1].toLowerCase()) return false;
      const acctMatch = /\bAccountID\s*=\s*'([^']+)'/i.exec(filter);
      if (acctMatch && String(row.AccountID ?? '').toLowerCase() !== acctMatch[1].toLowerCase()) return false;
      const thrMatch = /\bThreadID\s*=\s*'([^']+)'/i.exec(filter);
      if (thrMatch && String(row.ThreadID ?? '').toLowerCase() !== thrMatch[1].toLowerCase()) return false;
      const ptMatch = /\bProviderThreadID\s*=\s*'([^']+)'/i.exec(filter);
      if (ptMatch && String(row.ProviderThreadID ?? '') !== ptMatch[1]) return false;
      const pmMatch = /\bProviderMessageID\s*=\s*'([^']+)'/i.exec(filter);
      if (pmMatch && String(row.ProviderMessageID ?? '') !== pmMatch[1]) return false;
      if (/\bIsActive\s*=\s*1\b/i.test(filter) && row.IsActive === false) return false;
      if (/\bIsEnabled\s*=\s*1\b/i.test(filter) && row.IsEnabled !== true) return false;
      return true;
    });
  };

  const provider = {
    Entities: [],
    EntityByName: () => undefined,
    GetEntityObject: async <T extends BaseEntity>(entityName: string): Promise<T> => {
      return wrapEntity(entityName, {}, true) as unknown as T;
    },
    RunView: async (params: RunViewParams) => {
      options.RecordedRunViews?.push(params);
      if (options.FailRunViewForEntity && params.EntityName === options.FailRunViewForEntity) {
        return {
          Success: false,
          Results: [],
          TotalRowCount: 0,
          RowCount: 0,
          ErrorMessage: `Simulated RunView failure on ${params.EntityName}`,
        };
      }
      const raw = applyFilter(ensureTable(params.EntityName), params.ExtraFilter);
      const effectiveCap = params.IgnoreMaxRows
        ? Infinity
        : params.MaxRows && params.MaxRows > 0
          ? params.MaxRows
          : (options.DefaultMaxRowsCap ?? Infinity);
      const sliced = Number.isFinite(effectiveCap) ? raw.slice(0, effectiveCap) : raw;
      const results =
        params.ResultType === 'entity_object'
          ? sliced.map((r) => wrapEntity(params.EntityName, r, false))
          : sliced.map((r) => ({ ...r }));
      return { Success: true, Results: results, TotalRowCount: raw.length, RowCount: results.length };
    },
    RunViews: async (paramsList: RunViewParams[]) => {
      const out = [];
      for (const p of paramsList) {
        out.push(await provider.RunView(p));
      }
      return out;
    },
  };
  return provider as unknown as IMetadataProvider;
}

function buildMultiSourceFixture(mailbox: string): LocalJsonMailboxState {
  return {
    Mailbox: mailbox,
    SeededAt: '2026-12-25T08:00:00.000Z',
    Folders: ['Inbox', 'Sent', 'Archive', 'Drafts', 'Trash'],
    Messages: [
      {
        ID: 'em-init-1',
        ThreadID: 'thr-em-init-1',
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'client@acme.example',
        FromName: 'Acme Client',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: ['ops@meridian.example'],
        BCCRecipients: [],
        Subject: 'Q1 Partnership Scope',
        Body: 'Please confirm Q1 milestones.',
        HTMLBody: '<p>Please confirm Q1 milestones.</p>',
        IsRead: false,
        CreatedAt: '2026-12-25T08:00:00.000Z',
        ReceivedAt: '2026-12-25T08:00:00.000Z',
      },
    ],
    Events: [
      {
        ID: 'cal-init-1',
        SeriesID: null,
        ICalUID: 'ical-cal-init-1@meridian.example',
        Subject: 'Board Prep Sync',
        Body: 'Align on executive metrics.',
        StartTime: '2026-12-26T14:00:00.000Z',
        EndTime: '2026-12-26T15:00:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Room 101',
        Organizer: 'ops@meridian.example',
        Attendees: [{ Email: mailbox, Required: true, Response: 'Accepted' }],
        IsCancelled: false,
        OnlineMeetingUrl: null,
        ShowAs: 'Busy',
        LastModified: '2026-12-25T08:05:00.000Z',
        ConflictsWithEventIDs: ['cal-append-1'],
        IsRead: false,
      },
    ],
    SlackChannels: [
      {
        ID: 'ch-exec',
        Name: 'exec-ops',
        Kind: 'Channel',
        IsBusy: true,
        Participants: [
          { Email: mailbox, Name: 'Exec' },
          { Email: 'ops@meridian.example', Name: 'Ops Lead' },
        ],
        LastReadTs: null,
      },
    ],
    SlackMessages: [
      {
        ID: 'sl-init-1',
        ChannelID: 'ch-exec',
        ThreadTs: null,
        Ts: '1766649900.000100',
        SenderEmail: 'ops@meridian.example',
        SenderName: 'Ops Lead',
        Body: 'Build pipeline green across all packages.',
        CreatedAt: '2026-12-25T08:10:00.000Z',
        IsRead: false,
      },
    ],
    TeamsChats: [
      {
        ID: 'chat-exec-cfo',
        Topic: 'Exec / CFO 1:1',
        ChatType: 'OneOnOne',
        Participants: [
          { Email: mailbox, Name: 'Exec' },
          { Email: 'cfo@meridian.example', Name: 'CFO' },
        ],
        LastReadAt: null,
      },
    ],
    TeamsMessages: [
      {
        ID: 'tm-init-1',
        ChatID: 'chat-exec-cfo',
        ReplyToMessageID: null,
        SenderEmail: 'cfo@meridian.example',
        SenderName: 'CFO',
        Body: 'Budget signoff ready.',
        CreatedAt: '2026-12-25T08:15:00.000Z',
        IsRead: false,
      },
    ],
  };
}

describe('LocalJsonMultiSourceInboxProvider — Multi-Source Sync, Bidirectional ApplyAction & Loom Append Preservation', () => {
  let tempDir: string;
  let prevMockDir: string | undefined;
  const mailbox = 'inbox.exec@meridian.example';

  beforeEach(() => {
    prevMockDir = process.env[MJ_MOCK_COMM_DIR_ENV];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-multisource-'));
    process.env[MJ_MOCK_COMM_DIR_ENV] = tempDir;
  });

  afterEach(() => {
    if (prevMockDir === undefined) {
      delete process.env[MJ_MOCK_COMM_DIR_ENV];
    } else {
      process.env[MJ_MOCK_COMM_DIR_ENV] = prevMockDir;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('exposes accurate per-source capabilities and rejects path-traversal FixtureFile in SyncPolicyJSON', () => {
    const provider = new InboxChannelRegistry().ResolveDriver('LocalJsonMultiSource') as LocalJsonMultiSourceInboxProvider;
    expect(provider.GetCapabilitiesForSource('Email').ReadState).toEqual({ Granularity: 'Message', Bidirectional: true });
    expect(provider.GetCapabilitiesForSource('Slack').ReadState).toEqual({
      Granularity: 'Cursor',
      Bidirectional: true,
      CanRewind: true,
    });
    expect(provider.GetCapabilitiesForSource('Teams').ReadState).toEqual({
      Granularity: 'Chat',
      ToSource: 'Supported',
      FromSource: 'Poll',
    });
    expect(provider.GetCapabilitiesForSource('Calendar').SupportsCalendar).toBe(true);

    const badTraversal = ParseSafeLocalJsonSyncPolicy(JSON.stringify({ FixtureFile: '../etc/passwd.json' }), tempDir);
    expect(badTraversal.FixtureFilePath).toBeNull();

    const safeFile = ParseSafeLocalJsonSyncPolicy(
      JSON.stringify({ FixtureFile: 'world.json', PersistWrites: false }),
      tempDir,
    );
    expect(safeFile.PersistWrites).toBe(false);
    expect(safeFile.FixtureFilePath).toBe(path.resolve(tempDir, 'world.json'));
  });

  it('syncs all 4 sources, writes back MarkRead/Archive/Snooze & Slack/Teams replies, and preserves state on Loom append-sync', async () => {
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(buildMultiSourceFixture(mailbox), null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Exec Multi-Source',
          AddressOrHandle: mailbox,
          SyncPolicyJSON: JSON.stringify({ PersistWrites: true }),
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      'MJ: Inbox Governance Policies': [
        {
          ID: ORG_POLICY_ID,
          Name: 'Test Org Policy',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: true,
          AllowAgentDrafting: true,
          RequireApprovalForExternal: true,
          MaxAutoSendsPerHour: 10,
          UndoWindowSeconds: 0,
          ReadDwellMs: 1500,
          BusyChatCollapseThreshold: 5,
          BodyRetentionDays: 90,
          EnableAITriage: false,
          ConfigJSON: JSON.stringify({ InternalDomains: ['meridian.example'] }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: AI Prompts': [
        {
          ID: 'p1000000-0000-4000-8000-000000000001',
          Name: 'Inbox: Draft Reply',
          Status: 'Active',
        },
      ],
    };

    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const execUser = makeUser();

    // 1. Initial sync ingests all 4 virtual sources with accurate SourceChannelKind
    const firstSync = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    expect(firstSync.Success).toBe(true);
    expect(firstSync.SyncedThreads).toBe(4);
    expect(firstSync.SyncedMessages).toBe(4);
    const syncedKinds = new Set(tables['MJ: Inbox Messages'].map((m) => m.SourceChannelKind));
    expect(syncedKinds).toEqual(new Set(['Email', 'Calendar', 'Slack', 'Teams']));

    const emailThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'thr-em-init-1')!;
    const slackThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const teamsThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')!;

    // 2. Bidirectional MarkRead + Snooze + Triage + EntityLink mutations
    const futureSnooze = new Date(Date.now() + 2 * 3_600_000);
    await svc.UpdateAccessibleThread(provider, execUser, String(emailThread.ID), {
      IsRead: true,
      Status: 'Snoozed',
      SnoozedUntil: futureSnooze,
      TriageCategoryID: CAT_ACTION_ID,
      TriagePriority: 'Urgent',
      TriageSummary: 'Pinned executive renewal summary',
    });
    await svc.UpdateAccessibleThread(provider, execUser, String(slackThread.ID), { IsRead: true });
    await svc.UpdateAccessibleThread(provider, execUser, String(teamsThread.ID), { IsRead: true });

    // Persist an entity link and an outbound reply to verify preservation across append-sync
    tables['MJ: Inbox Entity Links'].push({
      ID: 'link-preserve-1',
      ThreadID: emailThread.ID,
      MessageID: tables['MJ: Inbox Messages'].find((m) => m.ProviderMessageID === 'em-init-1')!.ID,
      ResolvedForUserID: USER_EXEC_ID,
      TargetEntityID: 'ent-1',
      TargetRecordID: 'rec-1',
      ResolverID: RESOLVER_T0_ID,
      LinkKind: 'Inline T0',
      Confidence: 0.95,
      State: 'Confirmed',
    });

    // Dispatch replies into Slack & Teams threads (internal recipients, UndoWindowSeconds=0)
    const slackReplyRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(slackThread.ID),
      MessageKind: 'Reply',
      Subject: '#exec-ops',
      BodyPlainText: 'Acknowledged in Slack!',
    });
    expect(slackReplyRes.Success).toBe(true);
    expect(slackReplyRes.OutboxState).toBe('Sent');
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === slackReplyRes.MessageID)?.SourceChannelKind,
    ).toBe('Slack');

    const teamsReplyRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(teamsThread.ID),
      MessageKind: 'Reply',
      Subject: 'Exec / CFO 1:1',
      BodyPlainText: 'Budget approved in Teams!',
    });
    expect(teamsReplyRes.Success).toBe(true);
    expect(teamsReplyRes.OutboxState).toBe('Sent');
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === teamsReplyRes.MessageID)?.SourceChannelKind,
    ).toBe('Teams');

    // Verify bidirectional write-back reached the disk JSON driver!
    const rawDisk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(rawDisk.Messages.find((m) => m.ID === 'em-init-1')?.IsRead).toBe(true);
    expect(rawDisk.Messages.find((m) => m.ID === 'em-init-1')?.SnoozedUntil).toBe(futureSnooze.toISOString());
    expect(rawDisk.SlackChannels?.find((c) => c.ID === 'ch-exec')?.LastReadTs).toBeTruthy();
    expect(rawDisk.SlackMessages?.some((m) => m.Body === 'Acknowledged in Slack!')).toBe(true);
    expect(rawDisk.TeamsChats?.find((c) => c.ID === 'chat-exec-cfo')?.LastReadAt).toBeTruthy();
    expect(rawDisk.TeamsMessages?.some((m) => m.Body === 'Budget approved in Teams!')).toBe(true);

    // 3. Loom Continuous-Append: drop fresh Email, Calendar, Slack, Teams records via chunk + NDJSON
    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        Messages: [
          {
            ID: 'em-append-1',
            ThreadID: 'thr-em-append-1',
            Folder: 'Inbox',
            Direction: 'Inbound',
            From: 'board@meridian.example',
            To: mailbox,
            ToRecipients: [mailbox],
            CCRecipients: [],
            BCCRecipients: [],
            Subject: 'Fresh Loom Email',
            Body: 'Arrived via Loom chunk.',
            IsRead: false,
            CreatedAt: '2026-12-25T11:00:00.000Z',
            ReceivedAt: '2026-12-25T11:00:00.000Z',
          },
        ],
        Events: [
          {
            ID: 'cal-append-1',
            SeriesID: null,
            ICalUID: 'ical-cal-append-1@meridian.example',
            Subject: 'Fresh Loom Calendar Conflict',
            Body: 'Conflicts with Board Prep Sync.',
            StartTime: '2026-12-26T14:15:00.000Z',
            EndTime: '2026-12-26T14:45:00.000Z',
            TimeZone: 'UTC',
            IsAllDay: false,
            Location: 'Zoom',
            Organizer: 'sales@meridian.example',
            Attendees: [{ Email: mailbox, Required: true, Response: 'Tentative' }],
            IsCancelled: false,
            OnlineMeetingUrl: null,
            ShowAs: 'Busy',
            LastModified: '2026-12-25T11:01:00.000Z',
          },
        ],
      },
      { Format: 'chunk' },
    );
    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        SlackMessages: [
          {
            ID: 'sl-append-1',
            ChannelID: 'ch-exec',
            ThreadTs: '1766660000.000500',
            Ts: '1766660000.000500',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Fresh Loom Slack thread.',
            CreatedAt: '2026-12-25T11:02:00.000Z',
            IsRead: false,
          },
        ],
        TeamsMessages: [
          {
            ID: 'tm-append-1',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'Fresh Loom Teams follow-up.',
            CreatedAt: '2026-12-25T11:03:00.000Z',
            IsRead: false,
          },
        ],
      },
      { Format: 'ndjson' },
    );

    // 4. Incremental Sync ingests ONLY the 4 newly appended items and preserves ALL existing state!
    const appendSync = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false);
    expect(appendSync.Success).toBe(true);
    expect(appendSync.SyncedMessages).toBe(4);
    expect(appendSync.SyncedThreads).toBe(3); // new email, new cal, new slack thread (teams joins existing chat)

    // Existing email thread state MUST be 100% preserved!
    const preservedEmail = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'thr-em-init-1')!;
    expect(preservedEmail.IsRead).toBe(true);
    expect(preservedEmail.Status).toBe('Snoozed');
    const snoozedVal = preservedEmail.SnoozedUntil;
    const snoozedIso = snoozedVal instanceof Date ? snoozedVal.toISOString() : new Date(String(snoozedVal)).toISOString();
    expect(snoozedIso).toBe(futureSnooze.toISOString());
    expect(preservedEmail.TriageCategoryID).toBe(CAT_ACTION_ID);
    expect(preservedEmail.TriagePriority).toBe('Urgent');
    expect(preservedEmail.TriageSummary).toBe('Pinned executive renewal summary');
    expect(tables['MJ: Inbox Entity Links'].some((l) => l.ID === 'link-preserve-1')).toBe(true);
    expect(
      tables['MJ: Inbox Messages'].some(
        (m) => m.ID === slackReplyRes.MessageID && m.OutboxState === 'Sent',
      ),
    ).toBe(true);

    // Re-running sync with zero new appends is a clean 0-message no-op!
    const noopSync = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false);
    expect(noopSync.Success).toBe(true);
    expect(noopSync.SyncedMessages).toBe(0);
    expect(noopSync.SyncedThreads).toBe(0);
  });

  // =========================================================================
  // F-1 REGRESSION: >1,000 PERSISTED MESSAGES (IgnoreMaxRows + BypassCache) & FAILED LOOKUP
  // =========================================================================
  it('F-1: dedupes >1,000 persisted messages under a 1,000-row UserViewMaxRows cap and fails cleanly on RunView error', async () => {
    const bulkFixture = buildMultiSourceFixture(mailbox);
    bulkFixture.Messages = [];
    bulkFixture.Events = [];
    bulkFixture.SlackMessages = [];
    bulkFixture.TeamsMessages = [];

    const existingThreads: FakeRow[] = [];
    const existingMessages: FakeRow[] = [];
    const baseMs = Date.parse('2026-12-20T00:00:00.000Z');
    for (let i = 0; i < 1050; i++) {
      const msgId = `em-bulk-${String(i).padStart(4, '0')}`;
      const thrId = `thr-bulk-${String(i).padStart(4, '0')}`;
      const iso = new Date(baseMs + i * 1000).toISOString();
      bulkFixture.Messages.push({
        ID: msgId,
        ThreadID: thrId,
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'ops@meridian.example',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: [],
        BCCRecipients: [],
        Subject: `Bulk Message ${i}`,
        Body: `Body ${i}`,
        IsRead: true,
        CreatedAt: iso,
        ReceivedAt: iso,
      });
      const dbThreadId = randomUUID();
      existingThreads.push({
        ID: dbThreadId,
        AccountID: ACCOUNT_ID,
        OwnerUserID: USER_EXEC_ID,
        ProviderThreadID: thrId,
        Subject: `Bulk Message ${i}`,
        Status: 'Open',
        IsRead: true,
        UnreadCount: 0,
        MessageCount: 1,
        LastMessageAt: new Date(iso),
      });
      existingMessages.push({
        ID: randomUUID(),
        ThreadID: dbThreadId,
        AccountID: ACCOUNT_ID,
        OwnerUserID: USER_EXEC_ID,
        ProviderMessageID: msgId,
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        IsRead: true,
        IsDraft: false,
        OutboxState: 'None',
      });
    }

    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(bulkFixture, null, 2), 'utf8');

    // Append 2 fresh Loom items past the 1,050 existing items
    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        Messages: [
          {
            ID: 'em-bulk-new-1',
            ThreadID: 'thr-bulk-new-1',
            Folder: 'Inbox',
            Direction: 'Inbound',
            From: 'ops@meridian.example',
            To: mailbox,
            ToRecipients: [mailbox],
            CCRecipients: [],
            BCCRecipients: [],
            Subject: 'Fresh Past 1000 #1',
            Body: 'Appended past cap.',
            IsRead: false,
            CreatedAt: '2026-12-25T12:00:00.000Z',
            ReceivedAt: '2026-12-25T12:00:00.000Z',
          },
          {
            ID: 'em-bulk-new-2',
            ThreadID: 'thr-bulk-new-2',
            Folder: 'Inbox',
            Direction: 'Inbound',
            From: 'ops@meridian.example',
            To: mailbox,
            ToRecipients: [mailbox],
            CCRecipients: [],
            BCCRecipients: [],
            Subject: 'Fresh Past 1000 #2',
            Body: 'Second appended past cap.',
            IsRead: false,
            CreatedAt: '2026-12-25T12:01:00.000Z',
            ReceivedAt: '2026-12-25T12:01:00.000Z',
          },
        ],
      },
      { Format: 'chunk' },
    );

    const recordedViews: RunViewParams[] = [];
    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Bulk Account',
          AddressOrHandle: mailbox,
          SyncPolicyJSON: JSON.stringify({ PersistWrites: true }),
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      'MJ: Inbox Governance Policies': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      'MJ: Inbox Threads': existingThreads,
      'MJ: Inbox Messages': existingMessages,
      'MJ: Inbox Entity Links': [],
    };

    const cappedProvider = makeInMemoryProvider(tables, {
      DefaultMaxRowsCap: 1000,
      EnforceUniqueProviderMessageId: true,
      RecordedRunViews: recordedViews,
    });
    SetProvider(cappedProvider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const execUser = makeUser();

    const syncRes = await svc.SyncAccount(cappedProvider, execUser, ACCOUNT_ID, false);
    expect(syncRes.Success).toBe(true);
    expect(syncRes.SyncedMessages).toBe(2);
    expect(syncRes.SyncedThreads).toBe(2);
    expect(tables['MJ: Inbox Accounts'][0].HealthStatus).toBe('Healthy');

    const dedupeQuery = recordedViews.find(
      (v) =>
        v.EntityName === 'MJ: Inbox Messages' &&
        Array.isArray(v.Fields) &&
        v.Fields.includes('ProviderMessageID'),
    );
    expect(dedupeQuery?.IgnoreMaxRows).toBe(true);
    expect(dedupeQuery?.BypassCache).toBe(true);

    // Failed RunView lookup MUST throw InboxChannelError instead of silently returning an empty Set
    const failingProvider = makeInMemoryProvider(tables, {
      DefaultMaxRowsCap: 1000,
      EnforceUniqueProviderMessageId: true,
      FailRunViewForEntity: 'MJ: Inbox Messages',
    });
    SetProvider(failingProvider as unknown as typeof Metadata.Provider);
    const failedSync = await svc.SyncAccount(failingProvider, execUser, ACCOUNT_ID, false);
    expect(failedSync.Success).toBe(false);
    expect(failedSync.SyncedMessages).toBe(0);
    expect(failedSync.ErrorMessage).toContain('Simulated RunView failure');
  });

  // =========================================================================
  // F-2 REGRESSION: LIVE SLACK/TEAMS AUDIENCE GUARDRAIL (QUEUE + DISPATCH) & FORWARD ISOLATION
  // =========================================================================
  it('F-2: enforces live Slack/Teams group participants for AudienceHash & governance at queue + dispatch, and isolates Forward', async () => {
    const fixture = buildMultiSourceFixture(mailbox);
    fixture.TeamsChats = [
      ...(fixture.TeamsChats ?? []),
      {
        ID: 'chat-ext-group',
        Topic: 'Vendor Joint Working Group',
        ChatType: 'Group',
        Participants: [
          { Email: mailbox, Name: 'Exec' },
          { Email: 'ops@meridian.example', Name: 'Ops Lead' },
          { Email: 'vendor@outside.example', Name: 'External Vendor' },
        ],
        LastReadAt: null,
      },
      {
        ID: 'chat-internal-group',
        Topic: 'Internal Strategy Group',
        ChatType: 'Group',
        Participants: [
          { Email: mailbox, Name: 'Exec' },
          { Email: 'ops@meridian.example', Name: 'Ops Lead' },
        ],
        LastReadAt: null,
      },
    ];
    fixture.TeamsMessages = [
      ...(fixture.TeamsMessages ?? []),
      {
        ID: 'tm-ext-1',
        ChatID: 'chat-ext-group',
        ReplyToMessageID: null,
        SenderEmail: 'ops@meridian.example', // Internal sender inside a chat that ALSO has an external participant!
        SenderName: 'Ops Lead',
        Body: 'Internal check-in inside external vendor group.',
        CreatedAt: '2026-12-25T08:20:00.000Z',
        IsRead: false,
      },
      {
        ID: 'tm-int-1',
        ChatID: 'chat-internal-group',
        ReplyToMessageID: null,
        SenderEmail: 'ops@meridian.example',
        SenderName: 'Ops Lead',
        Body: 'Purely internal group chat initially.',
        CreatedAt: '2026-12-25T08:22:00.000Z',
        IsRead: false,
      },
    ];
    fixture.SlackChannels = [
      ...(fixture.SlackChannels ?? []),
      {
        ID: 'dm-cfo',
        Name: 'cfo-dm',
        Kind: 'DM',
        Participants: [
          { Email: mailbox, Name: 'Exec' },
          { Email: 'cfo@meridian.example', Name: 'CFO' },
        ],
        LastReadTs: null,
      },
    ];

    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Exec Multi-Source',
          AddressOrHandle: mailbox,
          SyncPolicyJSON: JSON.stringify({ PersistWrites: true }),
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      'MJ: Inbox Governance Policies': [
        {
          ID: ORG_POLICY_ID,
          Name: 'Strict Org Policy',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: true,
          AllowAgentDrafting: true,
          RequireApprovalForExternal: true,
          MaxAutoSendsPerHour: 10,
          UndoWindowSeconds: 10,
          ReadDwellMs: 1500,
          BusyChatCollapseThreshold: 5,
          BodyRetentionDays: 90,
          EnableAITriage: false,
          ConfigJSON: JSON.stringify({ InternalDomains: ['meridian.example'] }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: AI Agent Requests': [],
    };

    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const execUser = makeUser();

    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const extGroupThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-ext-group')!;
    const intGroupThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-internal-group')!;
    const slackExecThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;

    // 1. GetThread preview AudienceHash MUST include external vendor@outside.example (not just internal sender ops)
    const threadDetail = await svc.GetThread(provider, execUser, String(extGroupThread.ID));
    const expectedExtAudience = [
      { Address: 'ops@meridian.example', Role: 'To' as const, IsExternal: false },
      { Address: 'vendor@outside.example', Role: 'To' as const, IsExternal: true },
    ];
    const expectedExtHash = ComputeAudienceHash(expectedExtAudience, TEST_SECRET);
    expect(threadDetail.AudienceHash).toBe(expectedExtHash);

    // 2. Reply WITHOUT hash/ack MUST be rejected because vendor@outside.example is in the live group chat!
    const unackedReply = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extGroupThread.ID),
      MessageKind: 'Reply',
      Subject: 'Vendor Joint Working Group',
      BodyPlainText: 'Should NOT bypass external guardrail!',
    });
    expect(unackedReply.Success).toBe(false);
    expect(unackedReply.ErrorMessage).toContain('ExpectedAudienceHash');

    // 3. Explicit internal-only recipient override MUST be rejected!
    const spoofedOverride = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extGroupThread.ID),
      MessageKind: 'Reply',
      Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Vendor Joint Working Group',
      BodyPlainText: 'Trying to hide external member.',
    });
    expect(spoofedOverride.Success).toBe(false);
    expect(spoofedOverride.ErrorMessage).toContain('does not match the live Teams conversation audience');

    // 4. Agent reply MUST see hasExternal=true and be blocked from auto-sending (even with AllowInternalAutoSend=true)!
    const agentReply = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extGroupThread.ID),
      MessageKind: 'Reply',
      Subject: 'Vendor Joint Working Group',
      BodyPlainText: 'Agent attempt to reply to mixed group chat.',
      TrustedAgentID: 'a1000000-0000-4000-8000-000000000001',
      ForceAgentGovernance: true,
    });
    expect(agentReply.Success).toBe(true);
    expect(agentReply.OutboxState).toBe('Pending Approval');

    // 5. Valid Reply with live AudienceHash + ExternalAcknowledged succeeds!
    const validExtReply = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extGroupThread.ID),
      MessageKind: 'Reply',
      Subject: 'Vendor Joint Working Group',
      BodyPlainText: 'Acknowledged external vendor group reply.',
      ExpectedAudienceHash: expectedExtHash,
      ExternalAcknowledged: true,
    });
    expect(validExtReply.Success).toBe(true);
    expect(validExtReply.OutboxState).toBe('Queued Undo');

    // 6. Dispatch-time TOCTOU: queue reply while internal group is internal-only, then external participant joins before flush!
    const queuedInternal = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(intGroupThread.ID),
      MessageKind: 'Reply',
      Subject: 'Internal Strategy Group',
      BodyPlainText: 'Queued while purely internal.',
    });
    expect(queuedInternal.Success).toBe(true);
    expect(queuedInternal.OutboxState).toBe('Queued Undo');

    // Mutate disk fixture to add external participant during the 10-second undo window!
    const diskNow = JSON.parse(fs.readFileSync(filePath, 'utf8')) as LocalJsonMailboxState;
    diskNow.TeamsChats?.find((c) => c.ID === 'chat-internal-group')?.Participants.push({
      Email: 'vendor@outside.example',
      Name: 'Late Joiner',
    });
    fs.writeFileSync(filePath, JSON.stringify(diskNow, null, 2), 'utf8');

    // Flush both queued replies: validExtReply flushes, while queuedInternal is CANCELLED due to audience change!
    const flushedCount = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
    expect(flushedCount).toBe(1);
    const cancelledRow = tables['MJ: Inbox Messages'].find((m) => m.ID === queuedInternal.MessageID);
    expect(cancelledRow?.OutboxState).toBe('Cancelled');
    const diskAfterFlush = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(
      diskAfterFlush.TeamsMessages?.some(
        (m) => m.ChatID === 'chat-internal-group' && m.Body === 'Queued while purely internal.',
      ),
    ).toBe(false);

    // 7. Forward from Teams group chat to legal@meridian.example (no matching chat) -> MUST FAIL and NEVER post into source group chat!
    const badTeamsForward = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extGroupThread.ID),
      MessageKind: 'Forward',
      Recipients: [{ Address: 'legal@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: Vendor Joint Working Group',
      BodyPlainText: 'Confidential legal review — must NEVER land in vendor group!',
    });
    expect(badTeamsForward.Success).toBe(false);
    expect(badTeamsForward.ErrorMessage).toContain('refusing to post into source chat');
    const diskAfterBadFwd = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(
      diskAfterBadFwd.TeamsMessages?.some((m) => m.Body.includes('Confidential legal review')),
    ).toBe(false);

    // 8. Forward from Teams group chat to cfo@meridian.example (matches chat-exec-cfo!) -> delivers ONLY to chat-exec-cfo!
    const goodTeamsForward = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extGroupThread.ID),
      MessageKind: 'Forward',
      Recipients: [{ Address: 'cfo@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: Vendor Joint Working Group',
      BodyPlainText: 'Forwarded strictly to CFO 1:1 chat.',
    });
    expect(goodTeamsForward.Success).toBe(true);
    await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
    const diskAfterGoodFwd = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(
      diskAfterGoodFwd.TeamsMessages?.some(
        (m) => m.ChatID === 'chat-exec-cfo' && m.Body === 'Forwarded strictly to CFO 1:1 chat.',
      ),
    ).toBe(true);
    expect(
      diskAfterGoodFwd.TeamsMessages?.some(
        (m) => m.ChatID === 'chat-ext-group' && m.Body === 'Forwarded strictly to CFO 1:1 chat.',
      ),
    ).toBe(false);

    // 9. Forward from Slack: unmatched recipient rejected; matching DM (dm-cfo) delivers ONLY to dm-cfo!
    const badSlackForward = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(slackExecThread.ID),
      MessageKind: 'Forward',
      Recipients: [{ Address: 'legal@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: #exec-ops',
      BodyPlainText: 'Should fail cleanly.',
    });
    expect(badSlackForward.Success).toBe(false);
    expect(badSlackForward.ErrorMessage).toContain('refusing to post into source channel');

    const goodSlackForward = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(slackExecThread.ID),
      MessageKind: 'Forward',
      Recipients: [{ Address: 'cfo@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: #exec-ops',
      BodyPlainText: 'Forwarded to CFO Slack DM.',
    });
    expect(goodSlackForward.Success).toBe(true);
    await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
    const diskAfterSlackFwd = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(
      diskAfterSlackFwd.SlackMessages?.some(
        (m) => m.ChannelID === 'dm-cfo' && m.Body === 'Forwarded to CFO Slack DM.',
      ),
    ).toBe(true);
    expect(
      diskAfterSlackFwd.SlackMessages?.some(
        (m) => m.ChannelID === 'ch-exec' && m.Body === 'Forwarded to CFO Slack DM.',
      ),
    ).toBe(false);
  });

  // =========================================================================
  // F-3 REGRESSION: TWO SLACK THREADS IN ONE CHANNEL & APPEND AFTER ARCHIVE ARRIVES OPEN
  // =========================================================================
  it('F-3: scopes Slack thread read/archive/snooze per ThreadTs and ensures new unread appends in archived conversations arrive Open', async () => {
    const fixture = buildMultiSourceFixture(mailbox);
    fixture.SlackMessages = [
      {
        ID: 'sl-chan-root',
        ChannelID: 'ch-exec',
        ThreadTs: null,
        Ts: '1766649900.000100',
        SenderEmail: 'ops@meridian.example',
        SenderName: 'Ops Lead',
        Body: 'Channel level message.',
        CreatedAt: '2026-12-25T08:10:00.000Z',
        IsRead: false,
      },
      {
        ID: 'sl-t1',
        ChannelID: 'ch-exec',
        ThreadTs: '1.1',
        Ts: '1.1',
        SenderEmail: 'ops@meridian.example',
        SenderName: 'Ops Lead',
        Body: 'Thread 1.1',
        CreatedAt: '2026-12-25T08:11:00.000Z',
        IsRead: false,
      },
      {
        ID: 'sl-t2',
        ChannelID: 'ch-exec',
        ThreadTs: '2.2',
        Ts: '2.2',
        SenderEmail: 'ops@meridian.example',
        SenderName: 'Ops Lead',
        Body: 'Thread 2.2',
        CreatedAt: '2026-12-25T08:12:00.000Z',
        IsRead: false,
      },
    ];
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Exec Multi-Source',
          AddressOrHandle: mailbox,
          SyncPolicyJSON: JSON.stringify({ PersistWrites: true }),
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      'MJ: Inbox Governance Policies': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: AI Prompts': [
        {
          ID: 'p1000000-0000-4000-8000-000000000001',
          Name: 'Inbox: Draft Reply',
          Status: 'Active',
        },
      ],
    };
    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const execUser = makeUser();

    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const chanThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const t1 = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec::1.1')!;
    const teamsThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')!;

    // Archive and mark read thread 1.1 ONLY
    await svc.UpdateAccessibleThread(provider, execUser, String(t1.ID), {
      IsRead: true,
      Status: 'Archived',
      IsArchived: true,
    });

    const disk1 = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk1.SlackChannels?.find((c) => c.ID === 'ch-exec')?.IsArchived).toBeUndefined();
    expect(disk1.SlackChannels?.find((c) => c.ID === 'ch-exec')?.LastReadTs).toBeNull();
    expect(disk1.SlackMessages?.find((m) => m.ID === 'sl-t1')?.IsArchived).toBe(true);
    expect(disk1.SlackMessages?.find((m) => m.ID === 'sl-t1')?.IsRead).toBe(true);
    expect(disk1.SlackMessages?.find((m) => m.ID === 'sl-t2')?.IsArchived).toBeUndefined();
    expect(disk1.SlackMessages?.find((m) => m.ID === 'sl-t2')?.IsRead).toBe(false);

    // Now archive the channel-level thread AND the Teams chat, then append new unread inbound messages!
    await svc.UpdateAccessibleThread(provider, execUser, String(chanThread.ID), {
      Status: 'Archived',
      IsArchived: true,
    });
    await svc.UpdateAccessibleThread(provider, execUser, String(teamsThread.ID), {
      Status: 'Archived',
      IsArchived: true,
    });

    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        SlackMessages: [
          {
            ID: 'sl-t3-new',
            ChannelID: 'ch-exec',
            ThreadTs: '3.3',
            Ts: '3.3',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Brand-new thread after channel archive!',
            CreatedAt: '2026-12-25T11:30:00.000Z',
            IsRead: false,
          },
          {
            ID: 'sl-chan-new',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766662200.000900',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'New unread channel-level message after archive!',
            CreatedAt: '2026-12-25T11:31:00.000Z',
            IsRead: false,
          },
        ],
        TeamsMessages: [
          {
            ID: 'tm-new-after-archive',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'New unread Teams ping after archive!',
            CreatedAt: '2026-12-25T11:32:00.000Z',
            IsRead: false,
          },
        ],
      },
      { Format: 'chunk' },
    );

    const postArchiveSync = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false);
    expect(postArchiveSync.Success).toBe(true);
    expect(postArchiveSync.SyncedMessages).toBe(3);

    // Brand-new Slack thread 3.3 arrives Open; channel-level Slack thread & Teams chat reopen as Open!
    const t3 = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec::3.3')!;
    expect(t3.Status).toBe('Open');
    expect(t3.IsArchived).toBe(false);
    expect(tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')?.Status).toBe('Open');
    expect(tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')?.Status).toBe('Open');
  });

  // =========================================================================
  // F-4, F-5, F-6 REGRESSION: CALENDAR RSVP, SLACK/TEAMS COMPOSE, PER-SOURCE SNOOZE/REOPEN & SourceChannelKind
  // =========================================================================
  it('F-4, F-5, F-6: supports Calendar RSVP + pre-queue errors, Slack/Teams compose, per-source snooze/reopen, and accurate SourceChannelKind', async () => {
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(buildMultiSourceFixture(mailbox), null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Exec Multi-Source',
          AddressOrHandle: mailbox,
          SyncPolicyJSON: JSON.stringify({ PersistWrites: true }),
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      'MJ: Inbox Governance Policies': [
        {
          ID: ORG_POLICY_ID,
          Name: 'Test Org Policy',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: true,
          AllowAgentDrafting: true,
          RequireApprovalForExternal: true,
          MaxAutoSendsPerHour: 10,
          UndoWindowSeconds: 0,
          ReadDwellMs: 1500,
          BusyChatCollapseThreshold: 5,
          BodyRetentionDays: 90,
          EnableAITriage: false,
          ConfigJSON: JSON.stringify({ InternalDomains: ['meridian.example'] }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Rules': [
        {
          ID: 'r1000000-0000-4000-8000-000000000001',
          Name: 'High-Priority Slack Rule',
          Scope: 'Org Default',
          Priority: 10,
          ConditionsJSON: JSON.stringify({ ChannelKind: 'Slack' }),
          ActionsJSON: JSON.stringify({ Priority: 'High' }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: AI Prompts': [
        {
          ID: 'p1000000-0000-4000-8000-000000000001',
          Name: 'Inbox: Draft Reply',
          Status: 'Active',
        },
      ],
    };

    const mockPromptExecutor = {
      async ExecutePrompt() {
        return {
          success: true,
          result: { subject: 'Re: Draft', bodyPlainText: 'Draft reply text', cautions: [] },
        };
      },
    };
    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({
      HmacSecret: TEST_SECRET,
      AIService: new InboxAIService(() => mockPromptExecutor),
    });
    const execUser = makeUser();

    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const emailThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'thr-em-init-1')!;
    const calThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'cal-cal-init-1')!;
    const slackThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const teamsThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')!;

    // F-6: Ingestion pipeline passed SourceChannelKind='Slack' so the Slack deterministic rule matched!
    expect(slackThread.TriagePriority).toBe('High');
    expect(emailThread.TriagePriority).toBeUndefined();

    // F-4: Calendar Reply without CalendarResponse AND Calendar Forward MUST fail cleanly BEFORE queueing!
    const calNoRsvp = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(calThread.ID),
      MessageKind: 'Reply',
      Subject: 'Re: Board Prep Sync',
      BodyPlainText: 'Missing RSVP decision.',
    });
    expect(calNoRsvp.Success).toBe(false);
    expect(calNoRsvp.OutboxState).toBe('None');
    expect(calNoRsvp.ErrorMessage).toContain('CalendarResponse');

    const calForward = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(calThread.ID),
      MessageKind: 'Forward',
      Recipients: [{ Address: 'cfo@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Fwd: Board Prep Sync',
      BodyPlainText: 'Cannot forward calendar via email lookup.',
    });
    expect(calForward.Success).toBe(false);
    expect(calForward.OutboxState).toBe('None');
    expect(calForward.ErrorMessage).toContain('does not support Forward');

    // F-4 & F-6: Calendar Reply WITH CalendarResponse='Decline' succeeds via calendar driver with SourceChannelKind='Calendar'!
    const calRsvpReply = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(calThread.ID),
      MessageKind: 'Reply',
      Subject: 'Re: Board Prep Sync',
      BodyPlainText: 'Conflict at 2pm — declining.',
      CalendarResponse: 'Decline',
    });
    expect(calRsvpReply.Success).toBe(true);
    expect(calRsvpReply.OutboxState).toBe('Sent');
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === calRsvpReply.MessageID)?.SourceChannelKind,
    ).toBe('Calendar');
    let disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Declined');

    // Direct RespondToCalendarThread also updates RSVP cleanly!
    const directRsvp = await svc.RespondToCalendarThread(provider, execUser, {
      ThreadID: String(calThread.ID),
      Response: 'Accept',
      Comment: 'Cleared schedule!',
    });
    expect(directRsvp.Success).toBe(true);
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Accepted');

    // F-4 & F-6: Brand-new Slack & Teams compose via typed ComposeTarget (NOT falling through to Email!)
    const slackCompose = await svc.SendOrReply(provider, execUser, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      ComposeTarget: { Source: 'Slack', ChannelID: 'ch-exec' },
      Subject: '#exec-ops',
      BodyPlainText: 'Brand-new Slack message via ComposeTarget!',
    });
    expect(slackCompose.Success).toBe(true);
    expect(slackCompose.OutboxState).toBe('Sent');
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === slackCompose.MessageID)?.SourceChannelKind,
    ).toBe('Slack');

    const teamsCompose = await svc.SendOrReply(provider, execUser, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      ComposeTarget: { Source: 'Teams', ChatID: 'chat-exec-cfo' },
      Subject: 'Exec / CFO 1:1',
      BodyPlainText: 'Brand-new Teams message via ComposeTarget!',
    });
    expect(teamsCompose.Success).toBe(true);
    expect(teamsCompose.OutboxState).toBe('Sent');
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === teamsCompose.MessageID)?.SourceChannelKind,
    ).toBe('Teams');

    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.SlackMessages?.some((m) => m.Body === 'Brand-new Slack message via ComposeTarget!')).toBe(true);
    expect(disk.TeamsMessages?.some((m) => m.Body === 'Brand-new Teams message via ComposeTarget!')).toBe(true);

    // F-6: DraftReply -> UpdateDraft -> SendDraft preserves SourceChannelKind='Slack' and 'Teams'
    const slackDraft = await svc.DraftReply(provider, execUser, {
      ThreadID: String(slackThread.ID),
      MessageKind: 'Reply',
      PersistDraft: true,
    });
    expect(slackDraft.Success).toBe(true);
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === slackDraft.DraftMessageID)?.SourceChannelKind,
    ).toBe('Slack');
    await svc.UpdateDraft(provider, execUser, slackDraft.DraftMessageID!, {
      BodyPlainText: 'Edited Slack draft body',
    });
    const sentSlackDraft = await svc.SendDraft(provider, execUser, slackDraft.DraftMessageID!);
    expect(sentSlackDraft.Success).toBe(true);
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === slackDraft.DraftMessageID)?.SourceChannelKind,
    ).toBe('Slack');

    const teamsDraft = await svc.DraftReply(provider, execUser, {
      ThreadID: String(teamsThread.ID),
      MessageKind: 'Reply',
      PersistDraft: true,
    });
    expect(teamsDraft.Success).toBe(true);
    const sentTeamsDraft = await svc.SendDraft(provider, execUser, teamsDraft.DraftMessageID!);
    expect(sentTeamsDraft.Success).toBe(true);
    expect(
      tables['MJ: Inbox Messages'].find((m) => m.ID === teamsDraft.DraftMessageID)?.SourceChannelKind,
    ).toBe('Teams');

    // F-5: Per-source Snooze & Reopen across ALL 4 sources + Email Outbound stays in 'Sent' on Reopen!
    // First send an outbound email reply in emailThread so emailThread has BOTH Inbound and Outbound messages!
    const extEmailRecipients = [
      { Address: 'client@acme.example', Role: 'To' as const, IsExternal: true },
    ];
    const emailReply = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(emailThread.ID),
      MessageKind: 'Reply',
      Recipients: extEmailRecipients,
      Subject: 'Re: Q1 Partnership Scope',
      BodyPlainText: 'Confirmed Q1 milestones!',
      ExpectedAudienceHash: ComputeAudienceHash(extEmailRecipients, TEST_SECRET),
      ExternalAcknowledged: true,
    });
    expect(emailReply.Success).toBe(true);

    const snoozeUntil = new Date(Date.now() + 3 * 3_600_000);
    await svc.UpdateAccessibleThread(provider, execUser, String(emailThread.ID), {
      Status: 'Snoozed',
      SnoozedUntil: snoozeUntil,
    });
    await svc.UpdateAccessibleThread(provider, execUser, String(calThread.ID), {
      Status: 'Snoozed',
      SnoozedUntil: snoozeUntil,
    });
    await svc.UpdateAccessibleThread(provider, execUser, String(slackThread.ID), {
      Status: 'Snoozed',
      SnoozedUntil: snoozeUntil,
    });
    await svc.UpdateAccessibleThread(provider, execUser, String(teamsThread.ID), {
      Status: 'Snoozed',
      SnoozedUntil: snoozeUntil,
    });

    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Messages.find((m) => m.ID === 'em-init-1')?.SnoozedUntil).toBe(snoozeUntil.toISOString());
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.SnoozedUntil).toBe(snoozeUntil.toISOString());
    expect(disk.SlackChannels?.find((c) => c.ID === 'ch-exec')?.SnoozedUntil).toBe(snoozeUntil.toISOString());
    expect(disk.TeamsChats?.find((c) => c.ID === 'chat-exec-cfo')?.SnoozedUntil).toBe(snoozeUntil.toISOString());

    // Reopen ALL 4 threads -> SnoozedUntil cleared everywhere, Email Inbound->Inbox & Outbound->Sent!
    for (const t of [emailThread, calThread, slackThread, teamsThread]) {
      await svc.UpdateAccessibleThread(provider, execUser, String(t.ID), {
        Status: 'Open',
        IsArchived: false,
        SnoozedUntil: null,
      });
    }
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    const inboundEmail = disk.Messages.find((m) => m.ID === 'em-init-1')!;
    const outboundEmail = disk.Messages.find((m) => m.ID === emailReply.ProviderMessageID)!;
    expect(inboundEmail.SnoozedUntil).toBeNull();
    expect(inboundEmail.Folder).toBe('Inbox');
    expect(outboundEmail.SnoozedUntil).toBeNull();
    expect(outboundEmail.Folder).toBe('Sent');
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.SnoozedUntil).toBeNull();
    expect(disk.SlackChannels?.find((c) => c.ID === 'ch-exec')?.SnoozedUntil).toBeNull();
    expect(disk.TeamsChats?.find((c) => c.ID === 'chat-exec-cfo')?.SnoozedUntil).toBeNull();

    // F-5: Calendar unsupported action ('Star') MUST NOT return PropagatedToSource=true!
    const localDriver = new InboxChannelRegistry().ResolveDriver('LocalJsonMultiSource') as LocalJsonMultiSourceInboxProvider;
    const calStarRes = await localDriver.ApplyAction(
      {
        Provider: provider,
        Principal: { UserID: USER_EXEC_ID, ContextUser: execUser, IsSystem: false },
        ChannelType: tables['MJ: Inbox Channel Types'][0] as unknown as MJInboxChannelTypeEntity,
        Account: tables['MJ: Inbox Accounts'][0] as unknown as MJInboxAccountEntity,
        HmacSecret: TEST_SECRET,
      },
      {
        Action: 'Star',
        ThreadProviderID: 'cal-cal-init-1',
        ProviderMessageIDs: ['cal-cal-init-1'],
        SourceChannelKind: 'Calendar',
      },
    );
    expect(calStarRes.Success).toBe(true);
    expect(calStarRes.PropagatedToSource).toBe(false);
    expect(calStarRes.UpdatedCount).toBe(0);
  });
});
