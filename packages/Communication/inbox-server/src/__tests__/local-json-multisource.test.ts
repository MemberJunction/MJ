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
import {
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

function makeInMemoryProvider(tables: Record<string, FakeRow[]>): IMetadataProvider {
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
      const raw = applyFilter(ensureTable(params.EntityName), params.ExtraFilter);
      const sliced = params.MaxRows && params.MaxRows > 0 ? raw.slice(0, params.MaxRows) : raw;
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

    const teamsReplyRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(teamsThread.ID),
      MessageKind: 'Reply',
      Subject: 'Exec / CFO 1:1',
      BodyPlainText: 'Budget approved in Teams!',
    });
    expect(teamsReplyRes.Success).toBe(true);
    expect(teamsReplyRes.OutboxState).toBe('Sent');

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
});
