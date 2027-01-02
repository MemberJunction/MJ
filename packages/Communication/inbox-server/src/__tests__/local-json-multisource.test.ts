import { AllowInMemoryAccountSyncLeaseForTestProvider } from '../engine/inbox-account-sync-lease.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  Metadata,
  SetProvider,
  WellKnownUserSource,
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
import type {
  InboxReplyToThreadInput,
  InboxSendDraftInput,
  InboxSendMessageInput,
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  BaseInboxAgentExtension,
  BuildCanonicalReplyAudience,
  CollectLocalJsonMultiSourceItems,
  ComputeApprovalBindingDigest,
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  INBOX_HMAC_SECRET_ENV,
  InboxAIService,
  InboxChannelRegistry,
  InboxReplyToThreadServerOperation,
  InboxSendDraftServerOperation,
  InboxSendMessageServerOperation,
  InboxService,
  IsAllowedDirectCreateProviderMessageId,
  IsPlaceholderProviderMessageId,
  LocalJsonMultiSourceInboxProvider,
  MJInboxMessageEntityServer,
  MJInboxThreadEntityServer,
  NormalizeBoundReplySource,
  NormalizeThreadProviderTarget,
  ParseSafeLocalJsonSyncPolicy,
  RunInInboxServerWriteScope,
  type BoundReplySource,
  type InboxAgentEventPayload,
  type InboxPrincipalContext,
  type PrincipalScopedInboxTools,
} from '../index.js';
import { MJGlobal, RegisterClass } from '@memberjunction/global';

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
      const outboxMatch = /\bOutboxState\s*=\s*'([^']+)'/i.exec(filter);
      if (outboxMatch && String(row.OutboxState ?? '') !== outboxMatch[1]) return false;
      if (/\bApprovalRequestID\s+IS\s+NOT\s+NULL\b/i.test(filter) && !row.ApprovalRequestID) return false;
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
  const typedProvider = provider as unknown as IMetadataProvider;
  AllowInMemoryAccountSyncLeaseForTestProvider(typedProvider);
  return typedProvider;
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
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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

  // =========================================================================
  // CYCLE 3 F-1: CALENDAR RSVP EXTERNAL-AUDIENCE GUARDRAIL, GOVERNANCE & DIRECT RSVP
  // =========================================================================
  it('Cycle 3 F-1: enforces authoritative Calendar audience, AudienceHash, governance, and undo outbox on Reply, direct RespondToCalendarThread, self-organized events, and TOCTOU', async () => {
    const fixture = buildMultiSourceFixture(mailbox);
    fixture.Events.push(
      {
        ID: 'cal-ext-org',
        SeriesID: null,
        ICalUID: 'ical-cal-ext-org@outside.example',
        Subject: 'External Vendor Contract Review',
        Body: 'Walk through MSA redlines.',
        StartTime: '2026-12-27T15:00:00.000Z',
        EndTime: '2026-12-27T16:00:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Zoom',
        Organizer: 'vendor@outside.example',
        Attendees: [
          { Email: mailbox, Name: 'Exec', Required: true, Response: 'NotResponded' },
          { Email: 'vendor@outside.example', Name: 'External Vendor', Required: true, Response: 'Accepted' },
        ],
        IsCancelled: false,
        OnlineMeetingUrl: null,
        ShowAs: 'Busy',
        LastModified: '2026-12-25T09:00:00.000Z',
        IsRead: false,
      },
      {
        ID: 'cal-self-org',
        SeriesID: null,
        ICalUID: 'ical-cal-self-org@meridian.example',
        Subject: 'Self-Organized Partner Debrief',
        Body: 'Follow-up hosted by exec.',
        StartTime: '2026-12-28T15:00:00.000Z',
        EndTime: '2026-12-28T16:00:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Room 202',
        Organizer: mailbox,
        Attendees: [
          { Email: mailbox, Name: 'Exec', Required: true, Response: 'Accepted' },
          { Email: 'ops@meridian.example', Name: 'Ops Lead', Required: true, Response: 'Accepted' },
          { Email: 'vendor@outside.example', Name: 'External Vendor', Required: false, Response: 'Tentative' },
        ],
        IsCancelled: false,
        OnlineMeetingUrl: null,
        ShowAs: 'Busy',
        LastModified: '2026-12-25T09:10:00.000Z',
        IsRead: false,
      },
    );
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const AGENT_ID = 'a1000000-0000-4000-8000-000000000001';
    const AGENT_RUN_ID = 'a2000000-0000-4000-8000-000000000001';
    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
          Name: 'Strict External Org Policy',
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
      'MJ: AI Agent Runs': [{ ID: AGENT_RUN_ID, AgentID: AGENT_ID }],
      'MJ: AI Agent Request Types': [{ ID: 'a3000000-0000-4000-8000-000000000001', Name: 'Approval' }],
      'MJ: AI Agent Requests': [],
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

    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const extCalThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'cal-cal-ext-org')!;
    const selfCalThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'cal-cal-self-org')!;
    const intCalThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'cal-cal-init-1')!;

    // GetThread resolves authoritative organizer hash for external calendar event
    const extDetail = await svc.GetThread(provider, execUser, String(extCalThread.ID));
    const expectedExtHash = ComputeAudienceHash(
      [{ Address: 'vendor@outside.example', Role: 'To', IsExternal: true }],
      TEST_SECRET,
    );
    expect(extDetail.AudienceHash).toBe(expectedExtHash);

    // (a) Missing ExpectedAudienceHash on external organizer RSVP -> REJECTED
    const noHashRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extCalThread.ID),
      MessageKind: 'Reply',
      Subject: '',
      BodyPlainText: 'Accepting without hash',
      CalendarResponse: 'Accept',
    });
    expect(noHashRes.Success).toBe(false);
    expect(noHashRes.OutboxState).toBe('None');

    // (b) Internal-only recipient override on external organizer RSVP -> REJECTED (zero writes!)
    const msgCountBefore = tables['MJ: Inbox Messages'].length;
    const overrideRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extCalThread.ID),
      MessageKind: 'Reply',
      Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      Subject: '',
      BodyPlainText: 'Sneaky comment with internal override',
      CalendarResponse: 'Accept',
    });
    expect(overrideRes.Success).toBe(false);
    expect(overrideRes.OutboxState).toBe('None');
    expect(overrideRes.ErrorMessage).toContain('vendor@outside.example');
    expect(tables['MJ: Inbox Messages'].length).toBe(msgCountBefore);
    let disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-ext-org')?.Attendees[0].Response).toBe('NotResponded');

    // (c) Agent-governed RSVP with internal override -> REJECTED; with authoritative audience -> Pending Approval (NEVER Sent!)
    const agentOverrideRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extCalThread.ID),
      MessageKind: 'Reply',
      Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      Subject: '',
      BodyPlainText: 'Agent RSVP with internal override',
      CalendarResponse: 'Accept',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(agentOverrideRes.Success).toBe(false);
    expect(agentOverrideRes.OutboxState).toBe('None');

    const agentGovRes = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(extCalThread.ID),
      MessageKind: 'Reply',
      Subject: '',
      BodyPlainText: 'Agent RSVP awaiting approval',
      CalendarResponse: 'Accept',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(agentGovRes.Success).toBe(true);
    expect(agentGovRes.OutboxState).toBe('Pending Approval');
    expect(agentGovRes.ApprovalRequestID).toBeTruthy();
    const pendingRow = tables['MJ: Inbox Messages'].find((m) => m.ID === agentGovRes.MessageID)!;
    expect(pendingRow.SourceChannelKind).toBe('Calendar');
    expect(String(pendingRow.RecipientsJSON)).toContain('vendor@outside.example');
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-ext-org')?.Attendees[0].Response).toBe('NotResponded');

    // (d) Direct RespondToCalendarThread enforces same guardrail, undo window, and audit trail!
    const directNoAck = await svc.RespondToCalendarThread(provider, execUser, {
      ThreadID: String(extCalThread.ID),
      Response: 'Accept',
      Comment: 'Direct call missing ack',
    });
    expect(directNoAck.Success).toBe(false);
    expect(directNoAck.OutboxState).toBe('None');
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-ext-org')?.Attendees[0].Response).toBe('NotResponded');

    const directQueued = await svc.RespondToCalendarThread(provider, execUser, {
      ThreadID: String(extCalThread.ID),
      Response: 'Accept',
      Comment: 'Confirmed after acknowledging external organizer.',
      ExpectedAudienceHash: expectedExtHash,
      ExternalAcknowledged: true,
    });
    expect(directQueued.Success).toBe(true);
    expect(directQueued.OutboxState).toBe('Queued Undo');
    expect(directQueued.MessageID).toBeTruthy();
    const auditRow = tables['MJ: Inbox Messages'].find((m) => m.ID === directQueued.MessageID)!;
    expect(auditRow.SourceChannelKind).toBe('Calendar');
    expect(auditRow.AudienceHash).toBe(expectedExtHash);
    expect(auditRow.ExternalAcknowledged).toBe(true);
    expect(String(auditRow.RecipientsJSON)).toContain('vendor@outside.example');
    expect(auditRow.GovernanceDecisionJSON).toBeTruthy();
    // Still inside 10s undo window -> NOT written to disk yet
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-ext-org')?.Attendees[0].Response).toBe('NotResponded');

    // Flush after undo window -> persists Accepted + comment on disk
    const flushed = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
    expect(flushed).toBe(1);
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    const extAttendee = disk.Events.find((e) => e.ID === 'cal-ext-org')?.Attendees[0];
    expect(extAttendee?.Response).toBe('Accepted');
    expect(extAttendee?.ResponseComment).toBe('Confirmed after acknowledging external organizer.');

    // (e) Organizer-is-self event resolves authoritative audience to non-self attendees (internal + external)
    const selfDetail = await svc.GetThread(provider, execUser, String(selfCalThread.ID));
    const expectedSelfHash = ComputeAudienceHash(
      [
        { Address: 'ops@meridian.example', Role: 'To', IsExternal: false },
        { Address: 'vendor@outside.example', Role: 'CC', IsExternal: true },
      ],
      TEST_SECRET,
    );
    expect(selfDetail.AudienceHash).toBe(expectedSelfHash);
    const selfInternalOverride = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(selfCalThread.ID),
      MessageKind: 'Reply',
      Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      Subject: '',
      BodyPlainText: 'Should fail because vendor@outside.example is also an attendee',
      CalendarResponse: 'TentativelyAccept',
    });
    expect(selfInternalOverride.Success).toBe(false);
    expect(selfInternalOverride.ErrorMessage).toContain('vendor@outside.example');

    // (f) TOCTOU: organizer becomes external during 10s undo window -> cancelled at dispatch, 0 disk writes!
    const queuedInternalCal = await svc.RespondToCalendarThread(provider, execUser, {
      ThreadID: String(intCalThread.ID),
      Response: 'Decline',
      Comment: 'Queued while organizer was internal.',
    });
    expect(queuedInternalCal.Success).toBe(true);
    expect(queuedInternalCal.OutboxState).toBe('Queued Undo');
    // Mutate event organizer on disk to external before undo window expires
    const rawDisk = JSON.parse(fs.readFileSync(filePath, 'utf8')) as LocalJsonMailboxState;
    rawDisk.Events.find((e) => e.ID === 'cal-init-1')!.Organizer = 'hijacked@outside.example';
    fs.writeFileSync(filePath, JSON.stringify(rawDisk, null, 2), 'utf8');

    const flushedAfterToctou = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
    expect(flushedAfterToctou).toBe(0);
    expect(tables['MJ: Inbox Messages'].find((m) => m.ID === queuedInternalCal.MessageID)?.OutboxState).toBe('Cancelled');
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Accepted');
  });

  // =========================================================================
  // CYCLE 3 F-2: NON-FATAL GetThread / DraftReply / Auto-Draft WHEN SOURCE UNAVAILABLE
  // =========================================================================
  it('Cycle 3 F-2: GetThread, DraftReply, and extension auto-draft succeed non-fatally (AudienceHash=null) when account/channel is inactive or MJ_MOCK_COMM_DIR is unset, while SendOrReply and dispatch remain fail-closed', async () => {
    const EXT_DRIVER = 'Cycle3F2AutoDraftExt';
    class Cycle3F2AutoDraftExtension extends BaseInboxAgentExtension {
      public readonly DriverClass = EXT_DRIVER;
      public readonly UISlots = [];
      public readonly SubscribedEvents = ['MessageArrived'] as const;
      public async GetSlotContribution() {
        return null;
      }
      public async OnInboxEvent(
        _principal: InboxPrincipalContext,
        event: InboxAgentEventPayload,
        tools: PrincipalScopedInboxTools,
      ): Promise<void> {
        await tools.ProposeDraft(event.ThreadID, 'Extension auto-draft while source offline.');
      }
    }
    RegisterClass(BaseInboxAgentExtension, EXT_DRIVER)(Cycle3F2AutoDraftExtension);

    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(buildMultiSourceFixture(mailbox), null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
      'MJ: AI Prompts': [{ ID: 'p2000000-0000-4000-8000-000000000001', Name: 'Inbox: Draft Reply', Status: 'Active' }],
    };

    const mockPromptExecutor = {
      async ExecutePrompt() {
        return {
          success: true,
          result: { subject: 'Re: Offline Draft', bodyPlainText: 'Draft generated offline.', cautions: [] },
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

    // Queue a Slack reply while source is online so we can test dispatch fail-closed when MJ_MOCK_COMM_DIR is unset
    const queuedSlack = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(slackThread.ID),
      MessageKind: 'Reply',
      Subject: '#exec-ops',
      BodyPlainText: 'Queued before mock dir vanished.',
    });
    expect(queuedSlack.Success).toBe(true);
    expect(queuedSlack.OutboxState).toBe('Queued Undo');

    const verifyUnavailableBehavior = async (label: string) => {
      // GetThread MUST NOT throw for Slack, Teams, Calendar, or Email; conversation/calendar AudienceHash MUST be null!
      for (const thr of [slackThread, teamsThread, calThread]) {
        const res = await svc.GetThread(provider, execUser, String(thr.ID));
        expect(res.Thread, `${label}: thread ${String(thr.ProviderThreadID)} should load`).toBeTruthy();
        expect(res.Messages.length, `${label}: messages should load`).toBeGreaterThan(0);
        expect(res.AudienceHash, `${label}: stale hash must NOT be returned`).toBeNull();
      }
      const emailRes = await svc.GetThread(provider, execUser, String(emailThread.ID));
      expect(emailRes.Thread).toBeTruthy();

      // DraftReply MUST NOT throw; persisted draft on unavailable Slack/Teams stores empty RecipientsJSON (never stale)
      const draftRes = await svc.DraftReply(provider, execUser, {
        ThreadID: String(slackThread.ID),
        MessageKind: 'Reply',
        PersistDraft: true,
      });
      expect(draftRes.Success, `${label}: DraftReply should succeed non-fatally`).toBe(true);
      const draftRow = tables['MJ: Inbox Messages'].find((m) => m.ID === draftRes.DraftMessageID)!;
      expect(draftRow.RecipientsJSON).toBe('[]');

      // SendOrReply MUST remain strictly fail-closed!
      const sendSlack = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(slackThread.ID),
        MessageKind: 'Reply',
        Subject: '#exec-ops',
        BodyPlainText: 'Must fail closed when source unavailable.',
      });
      expect(sendSlack.Success, `${label}: SendOrReply must fail closed`).toBe(false);
      expect(sendSlack.OutboxState).toBe('None');

      const sendDraftFail = await svc.SendDraft(provider, execUser, draftRes.DraftMessageID!);
      expect(sendDraftFail.Success, `${label}: SendDraft must fail closed`).toBe(false);
    };

    // Case 1: Account inactive
    tables['MJ: Inbox Accounts'][0].IsActive = false;
    await verifyUnavailableBehavior('inactive-account');
    tables['MJ: Inbox Accounts'][0].IsActive = true;

    // Case 2: Channel type inactive
    tables['MJ: Inbox Channel Types'][0].IsActive = false;
    await verifyUnavailableBehavior('inactive-channel-type');
    tables['MJ: Inbox Channel Types'][0].IsActive = true;

    // Case 3: MJ_MOCK_COMM_DIR unset (+ extension auto-draft + dispatch fail-closed)
    delete process.env[MJ_MOCK_COMM_DIR_ENV];
    try {
      await verifyUnavailableBehavior('missing-mock-dir');

      // Extension ProposeDraft path (via internal tool builder) MUST NOT throw when MJ_MOCK_COMM_DIR is unset
      const extInstance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxAgentExtension>(
        BaseInboxAgentExtension,
        EXT_DRIVER,
      )!;
      const tools = (svc as unknown as {
        buildPrincipalScopedTools: (p: IMetadataProvider, u: UserInfo) => PrincipalScopedInboxTools;
      }).buildPrincipalScopedTools(provider, execUser);
      await expect(
        extInstance.OnInboxEvent(
          { UserID: execUser.ID, ContextUser: execUser, IsSystem: false },
          { EventName: 'MessageArrived', ThreadID: String(teamsThread.ID), OccurredAt: new Date().toISOString() },
          tools,
        ),
      ).resolves.toBeUndefined();
      const autoDraft = tables['MJ: Inbox Messages'].find(
        (m) => m.BodyPlainText === 'Extension auto-draft while source offline.',
      );
      expect(autoDraft).toBeTruthy();
      expect(autoDraft?.RecipientsJSON).toBe('[]');

      // Queued message dispatch MUST fail closed (cancel, 0 dispatches) when MJ_MOCK_COMM_DIR is unset!
      const flushed = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
      expect(flushed).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === queuedSlack.MessageID)?.OutboxState).toBe('Cancelled');
    } finally {
      process.env[MJ_MOCK_COMM_DIR_ENV] = tempDir;
    }
  });

  // =========================================================================
  // CYCLE 3 F-3: TYPED RO-3 OPERATIONS (ComposeTarget + CalendarResponse + SendDraft)
  // =========================================================================
  it('Cycle 3 F-3: executes typed RO-3 SendMessage (Slack/Teams ComposeTarget), ReplyToThread (CalendarResponse), and DraftReply -> SendDraft (CalendarResponse)', async () => {
    const prevHmac = process.env[INBOX_HMAC_SECRET_ENV];
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
    try {
      const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
      fs.writeFileSync(filePath, JSON.stringify(buildMultiSourceFixture(mailbox), null, 2), 'utf8');

      const tables: Record<string, FakeRow[]> = {
        'MJ: Inbox Channel Types': [
          { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
            Name: 'Immediate Dispatch Org Policy',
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
        'MJ: AI Prompts': [{ ID: 'p3000000-0000-4000-8000-000000000001', Name: 'Inbox: Draft Reply', Status: 'Active' }],
      };

      const mockPromptExecutor = {
        async ExecutePrompt() {
          return {
            success: true,
            result: { subject: 'Re: Board Prep Sync', bodyPlainText: 'Draft RSVP note.', cautions: [] },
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
      const calThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'cal-cal-init-1')!;
      const emailThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'thr-em-init-1')!;

      // Strongly-typed generated RO-3 inputs (zero casts!)
      const sendOp = new InboxSendMessageServerOperation();
      const slackInput: InboxSendMessageInput = {
        AccountID: ACCOUNT_ID,
        Subject: '#exec-ops',
        BodyPlainText: 'Typed RO-3 Slack compose message!',
        ComposeTarget: { Source: 'Slack', ChannelID: 'ch-exec' },
      };
      const slackOut = await sendOp.ExecuteServer(slackInput, { provider, user: execUser });
      expect(slackOut.Success).toBe(true);
      expect(slackOut.Output?.Success).toBe(true);
      expect(slackOut.Output?.OutboxState).toBe('Sent');

      const teamsInput: InboxSendMessageInput = {
        AccountID: ACCOUNT_ID,
        Subject: 'Exec / CFO 1:1',
        BodyPlainText: 'Typed RO-3 Teams compose message!',
        ComposeTarget: { Source: 'Teams', ChatID: 'chat-exec-cfo' },
      };
      const teamsOut = await sendOp.ExecuteServer(teamsInput, { provider, user: execUser });
      expect(teamsOut.Success).toBe(true);
      expect(teamsOut.Output?.Success).toBe(true);
      expect(teamsOut.Output?.OutboxState).toBe('Sent');

      const replyOp = new InboxReplyToThreadServerOperation();
      const calReplyInput: InboxReplyToThreadInput = {
        ThreadID: String(calThread.ID),
        MessageKind: 'Reply',
        BodyPlainText: 'Typed RO-3 Calendar RSVP reply.',
        CalendarResponse: 'TentativelyAccept',
      };
      const calReplyOut = await replyOp.ExecuteServer(calReplyInput, { provider, user: execUser });
      expect(calReplyOut.Success).toBe(true);
      expect(calReplyOut.Output?.Success).toBe(true);
      expect(calReplyOut.Output?.OutboxState).toBe('Sent');

      // CalendarResponse on a non-Calendar (Email) thread MUST be rejected!
      const badCalOnEmail = await replyOp.ExecuteServer(
        {
          ThreadID: String(emailThread.ID),
          MessageKind: 'Reply',
          RecipientsJSON: JSON.stringify([{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }]),
          BodyPlainText: 'Invalid CalendarResponse on email thread.',
          CalendarResponse: 'Accept',
        },
        { provider, user: execUser },
      );
      expect(badCalOnEmail.Output?.Success).toBe(false);
      expect(badCalOnEmail.Output?.ErrorMessage).toContain('CalendarResponse');

      // DraftReply on Calendar thread -> SendDraft WITHOUT CalendarResponse rejected -> WITH CalendarResponse succeeds!
      const calDraft = await svc.DraftReply(provider, execUser, {
        ThreadID: String(calThread.ID),
        MessageKind: 'Reply',
        PersistDraft: true,
      });
      expect(calDraft.Success).toBe(true);
      expect(calDraft.DraftMessageID).toBeTruthy();

      const sendDraftOp = new InboxSendDraftServerOperation();
      const draftNoRsvp = await sendDraftOp.ExecuteServer(
        { MessageID: calDraft.DraftMessageID! },
        { provider, user: execUser },
      );
      expect(draftNoRsvp.Output?.Success).toBe(false);
      expect(draftNoRsvp.Output?.ErrorMessage).toContain('CalendarResponse');

      const draftWithRsvpInput: InboxSendDraftInput = {
        MessageID: calDraft.DraftMessageID!,
        CalendarResponse: 'Accept',
      };
      const draftWithRsvp = await sendDraftOp.ExecuteServer(draftWithRsvpInput, { provider, user: execUser });
      expect(draftWithRsvp.Success).toBe(true);
      expect(draftWithRsvp.Output?.Success).toBe(true);
      expect(draftWithRsvp.Output?.OutboxState).toBe('Sent');

      const disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.SlackMessages?.some((m) => m.Body === 'Typed RO-3 Slack compose message!')).toBe(true);
      expect(disk.TeamsMessages?.some((m) => m.Body === 'Typed RO-3 Teams compose message!')).toBe(true);
      expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Accepted');
    } finally {
      if (prevHmac === undefined) {
        delete process.env[INBOX_HMAC_SECRET_ENV];
      } else {
        process.env[INBOX_HMAC_SECRET_ENV] = prevHmac;
      }
    }
  });

  // =========================================================================
  // CYCLE 3 F-4: NON-MULTISOURCE DRIVERS REJECT SLACK/TEAMS TARGETS & CalendarResponse WITH 0 ROWS
  // =========================================================================
  it('Cycle 3 F-4: OutlookGraph, SharedMailbox, and MJCollaboration reject Slack/Teams ComposeTarget and CalendarResponse before thread lookup/creation with 0 rows created', async () => {
    const CH_OUTLOOK_ID = '42000000-0000-4000-8000-000000000001';
    const CH_SHARED_ID = '42000000-0000-4000-8000-000000000002';
    const CH_COLLAB_ID = '42000000-0000-4000-8000-000000000003';
    const ACCT_OUTLOOK_ID = '52000000-0000-4000-8000-000000000001';
    const ACCT_SHARED_ID = '52000000-0000-4000-8000-000000000002';
    const ACCT_COLLAB_ID = '52000000-0000-4000-8000-000000000003';

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        { ID: CH_SHARED_ID, Name: 'SharedMailbox', DriverClass: 'SharedMailbox', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        { ID: CH_COLLAB_ID, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCT_OUTLOOK_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Outlook Exec',
          AddressOrHandle: mailbox,
          HealthStatus: 'Healthy',
          IsActive: true,
        },
        {
          ID: ACCT_SHARED_ID,
          ChannelTypeID: CH_SHARED_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Shared Exec',
          AddressOrHandle: 'shared@meridian.example',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
        {
          ID: ACCT_COLLAB_ID,
          ChannelTypeID: CH_COLLAB_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Native Virtual',
          DisplayLabel: 'MJ Collaboration',
          AddressOrHandle: mailbox,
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
          UndoWindowSeconds: 10,
          ReadDwellMs: 1500,
          BusyChatCollapseThreshold: 5,
          BodyRetentionDays: 90,
          EnableAITriage: false,
          ConfigJSON: JSON.stringify({ InternalDomains: ['meridian.example'] }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
    };

    const recordedRunViews: RunViewParams[] = [];
    const provider = makeInMemoryProvider(tables, { RecordedRunViews: recordedRunViews });
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const execUser = makeUser();

    const accountsToTest = [
      { id: ACCT_OUTLOOK_ID, driver: 'OutlookGraph' },
      { id: ACCT_SHARED_ID, driver: 'SharedMailbox' },
      { id: ACCT_COLLAB_ID, driver: 'MJCollaboration' },
    ];

    for (const acct of accountsToTest) {
      recordedRunViews.length = 0;

      const slackRes = await svc.SendOrReply(provider, execUser, {
        AccountID: acct.id,
        MessageKind: 'Original',
        ComposeTarget: { Source: 'Slack', ChannelID: 'ch-exec' },
        Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
        Subject: 'Should fail',
        BodyPlainText: 'Must not create a Slack thread on non-Slack driver.',
      });
      expect(slackRes.Success, `${acct.driver} must reject Slack ComposeTarget`).toBe(false);
      expect(slackRes.OutboxState).toBe('None');
      expect(slackRes.ErrorMessage).toContain('Slack');
      // Must fail BEFORE looking up a thread by ProviderThreadID='slack-ch-exec'!
      expect(
        recordedRunViews.some((rv) => rv.EntityName === 'MJ: Inbox Threads'),
        `${acct.driver} must reject Slack ComposeTarget before looking up MJ: Inbox Threads`,
      ).toBe(false);

      const teamsRes = await svc.SendOrReply(provider, execUser, {
        AccountID: acct.id,
        MessageKind: 'Original',
        ComposeTarget: { Source: 'Teams', ChatID: 'chat-exec-cfo' },
        Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
        Subject: 'Should fail',
        BodyPlainText: 'Must not create a Teams thread on non-Teams driver.',
      });
      expect(teamsRes.Success, `${acct.driver} must reject Teams ComposeTarget`).toBe(false);
      expect(teamsRes.OutboxState).toBe('None');
      expect(teamsRes.ErrorMessage).toContain('Teams');

      const calRes = await svc.SendOrReply(provider, execUser, {
        AccountID: acct.id,
        MessageKind: 'Original',
        Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
        Subject: 'Should fail',
        BodyPlainText: 'Must reject CalendarResponse on unsupported driver.',
        CalendarResponse: 'Accept',
      });
      expect(calRes.Success, `${acct.driver} must reject CalendarResponse`).toBe(false);
      expect(calRes.OutboxState).toBe('None');
      expect(calRes.ErrorMessage).toContain('CalendarResponse');
    }

    expect(tables['MJ: Inbox Threads']).toHaveLength(0);
    expect(tables['MJ: Inbox Messages']).toHaveLength(0);
  });

  // =========================================================================
  // CYCLE 3 F-5: OUT-OF-ORDER SLACK APPEND + INBOX MARKREAD WRITE-BACK
  // =========================================================================
  it('Cycle 3 F-5: Inbox MarkRead marks every out-of-order Slack chunk/NDJSON message read and sets LastReadTs to highest numeric Ts', async () => {
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(buildMultiSourceFixture(mailbox), null, 2), 'utf8');

    // Append older Ts messages via chunk + NDJSON AFTER existing Ts='1766649900.000100'
    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        SlackMessages: [
          {
            ID: 'sl-ooo-chunk',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766649800.000200',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Out-of-order chunk message.',
            CreatedAt: '2026-12-25T08:08:00.000Z',
            IsRead: false,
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
            ID: 'sl-ooo-ndjson',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766649700.000300',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Out-of-order NDJSON message.',
            CreatedAt: '2026-12-25T08:06:00.000Z',
            IsRead: false,
          },
        ],
      },
      { Format: 'ndjson' },
    );

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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

    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const slackThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const markRes = await svc.UpdateAccessibleThread(provider, execUser, String(slackThread.ID), { IsRead: true });
    expect(markRes.Success).toBe(true);

    const disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.SlackChannels?.find((c) => c.ID === 'ch-exec')?.LastReadTs).toBe('1766649900.000100');
    for (const id of ['sl-init-1', 'sl-ooo-chunk', 'sl-ooo-ndjson']) {
      expect(disk.SlackMessages?.find((m) => m.ID === id)?.IsRead).toBe(true);
    }
  });

  // =========================================================================
  // CYCLE 4 F-1: MetadataJSON TAMPER PROTECTION + APPROVAL BINDING FOR ComposeTarget & CalendarResponse
  // =========================================================================
  it('Cycle 4 F-1: MJInboxMessageEntityServer blocks direct MetadataJSON edits in Pending Approval & Queued Undo (and dispatch keys in drafts), and approval binding rejects post-approval ComposeTarget & CalendarResponse tampering with 0 source writes', async () => {
    const AGENT_ID = 'a4000000-0000-4000-8000-000000000001';
    const AGENT_RUN_ID = 'b4000000-0000-4000-8000-000000000001';

    const fixture = buildMultiSourceFixture(mailbox);
    fixture.Events[0].Attendees = [{ Email: mailbox, Required: true, Response: 'Tentative' }];
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
          Name: 'Strict Agent Approval Policy',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: false,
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

    // --- Part A: Real MJInboxMessageEntityServer refuses MetadataJSON saves in Pending Approval, Queued Undo, and dispatch keys in Drafts ---
    const msgInfo = new EntityInfo({
      ID: 'e-c4-f1-msg',
      Name: 'MJ: Inbox Messages',
      BaseTable: 'InboxMessage',
      BaseView: 'vwInboxMessages',
      AllowCreateAPI: true,
      AllowUpdateAPI: true,
      AllowDeleteAPI: true,
    });
    const fieldNames = [
      'ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'ProviderMessageID',
      'Direction', 'MessageKind', 'SourceChannelKind', 'AuthoredBy', 'OutboxState', 'IsDraft',
      'Subject', 'BodyPlainText', 'BodyHTML', 'RecipientsJSON', 'MetadataJSON',
    ];
    msgInfo.Fields.push(
      ...fieldNames.map(
        (fn) =>
          new EntityFieldInfo({
            ID: `f-c4-f1-${fn}`,
            EntityID: msgInfo.ID,
            Name: fn,
            IsPrimaryKey: fn === 'ID',
            AllowsNull: fn !== 'ID',
            AllowUpdateAPI: true,
            Type: fn === 'IsDraft' ? 'bit' : 'nvarchar',
            ValueListType: 'None',
          }),
      ),
    );

    const buildSavedServerEntity = (outboxState: string, initialMeta: string | null): MJInboxMessageEntityServer => {
      const entity = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
        BaseEntity,
        'MJ: Inbox Messages',
        msgInfo,
      ) as MJInboxMessageEntityServer;
      expect(entity).toBeInstanceOf(MJInboxMessageEntityServer);
      entity.ContextCurrentUser = execUser;
      Object.defineProperty(entity, 'ProviderToUse', { get: () => provider, configurable: true });
      entity.SetMany(
        {
          ID: randomUUID(),
          ThreadID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'c4-f1-m',
          Direction: 'Outbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Email',
          AuthoredBy: 'Human',
          OutboxState: outboxState,
          IsDraft: outboxState === 'None' || outboxState === 'Pending Approval',
          Subject: 'Approval Subject',
          BodyPlainText: 'Approval Body',
          BodyHTML: null,
          RecipientsJSON: JSON.stringify([{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }]),
          MetadataJSON: initialMeta,
        },
        false,
        true,
      );
      Object.defineProperty(entity, 'IsSaved', { get: () => true, configurable: true });
      return entity;
    };

    const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
    try {
      // 1. Direct save of MetadataJSON in 'Pending Approval' MUST be refused!
      const pendingEntity = buildSavedServerEntity('Pending Approval', JSON.stringify({ calendarResponse: 'Accept' }));
      pendingEntity.MetadataJSON = JSON.stringify({ calendarResponse: 'Decline' });
      expect(pendingEntity.Validate().Success).toBe(false);
      expect(await pendingEntity.Save()).toBe(false);
      expect(pendingEntity.LatestResult?.Message).toMatch(/MetadataJSON.*Pending Approval/i);

      // 2. Direct save of MetadataJSON in 'Queued Undo' MUST be refused!
      const queuedEntity = buildSavedServerEntity('Queued Undo', null);
      queuedEntity.MetadataJSON = JSON.stringify({ composeTarget: { Source: 'Slack', ChannelID: 'ch-exec' } });
      expect(queuedEntity.Validate().Success).toBe(false);
      expect(await queuedEntity.Save()).toBe(false);
      expect(queuedEntity.LatestResult?.Message).toMatch(/MetadataJSON.*Queued Undo/i);

      // 3. Direct save injecting composeTarget into an editable draft ('None') MUST also be refused!
      const draftEntity = buildSavedServerEntity('None', null);
      draftEntity.MetadataJSON = JSON.stringify({ composeTarget: { Source: 'Slack', ChannelID: 'ch-exec' } });
      expect(await draftEntity.Save()).toBe(false);
      expect(draftEntity.LatestResult?.Message).toMatch(/composeTarget.*server-controlled/i);

      // 4. Harmless non-dispatch draft metadata edit in 'None' remains permitted, and server scope writes succeed!
      const benignDraft = buildSavedServerEntity('None', null);
      benignDraft.MetadataJSON = JSON.stringify({ uiCursorOffset: 12 });
      expect(await benignDraft.Save()).toBe(true);

      const scopedPending = buildSavedServerEntity('Pending Approval', null);
      scopedPending.MetadataJSON = JSON.stringify({ internetMessageId: '<srv-1@meridian.example>' });
      expect(
        await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Messages'], () => scopedPending.Save()),
      ).toBe(true);
    } finally {
      superSaveSpy.mockRestore();
    }

    // --- Part B: Post-approval MetadataJSON tampering (Email -> Slack composeTarget) rejected with 0 source writes ---
    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const calThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'cal-cal-init-1')!;

    const emailBeforeCount = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox).Messages.length;
    const slackBeforeCount = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox).SlackMessages!.length;

    const agentEmail = await svc.SendOrReply(provider, execUser, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      Subject: 'Ops Update Email',
      BodyPlainText: 'Should only go via Email if untampered.',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(agentEmail.Success).toBe(true);
    expect(agentEmail.OutboxState).toBe('Pending Approval');
    expect(agentEmail.ApprovalRequestID).toBeTruthy();

    const emailReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentEmail.ApprovalRequestID)!;
    const emailReqJson = JSON.parse(String(emailReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
    expect(emailReqJson.ComposeTarget).toBeNull();
    expect(emailReqJson.CalendarResponse).toBeNull();

    // Human approves, then an attacker mutates MetadataJSON to redirect the email into Slack #exec-ops!
    emailReq.Status = 'Approved';
    emailReq.ResponseByUserID = USER_EXEC_ID;
    const emailMsgRow = tables['MJ: Inbox Messages'].find((m) => m.ID === agentEmail.MessageID)!;
    emailMsgRow.MetadataJSON = JSON.stringify({ composeTarget: { Source: 'Slack', ChannelID: 'ch-exec' } });

    const tamperedEmailOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
    expect(tamperedEmailOutcome.SentCount).toBe(0);
    expect(tamperedEmailOutcome.CancelledCount).toBe(1);
    expect(tamperedEmailOutcome.Errors.join(' ')).toMatch(/content-binding HMAC mismatch/i);
    expect(tables['MJ: Inbox Messages'].find((m) => m.ID === agentEmail.MessageID)?.OutboxState).toBe('Cancelled');

    let disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Messages).toHaveLength(emailBeforeCount);
    expect(disk.SlackMessages).toHaveLength(slackBeforeCount);

    // --- Part C: Post-approval MetadataJSON tampering (CalendarResponse Accept -> Decline) rejected with 0 source writes ---
    const agentRsvp = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(calThread.ID),
      MessageKind: 'Reply',
      BodyPlainText: 'Happy to attend Board Prep Sync.',
      CalendarResponse: 'Accept',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(agentRsvp.Success).toBe(true);
    expect(agentRsvp.OutboxState).toBe('Pending Approval');

    const rsvpReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentRsvp.ApprovalRequestID)!;
    const rsvpReqJson = JSON.parse(String(rsvpReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
    expect(rsvpReqJson.ComposeTarget).toBeNull();
    expect(rsvpReqJson.CalendarResponse).toBe('Accept');

    // Human approves 'Accept', then attacker mutates MetadataJSON to 'Decline' (preserving bound keys)!
    rsvpReq.Status = 'Approved';
    rsvpReq.ResponseByUserID = USER_EXEC_ID;
    const rsvpMsgRow = tables['MJ: Inbox Messages'].find((m) => m.ID === agentRsvp.MessageID)!;
    const existingRsvpMeta = JSON.parse(String(rsvpMsgRow.MetadataJSON ?? '{}')) as Record<string, unknown>;
    rsvpMsgRow.MetadataJSON = JSON.stringify({ ...existingRsvpMeta, calendarResponse: 'Decline' });

    const tamperedRsvpOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
    expect(tamperedRsvpOutcome.SentCount).toBe(0);
    expect(tamperedRsvpOutcome.CancelledCount).toBe(1);
    expect(tamperedRsvpOutcome.Errors.join(' ')).toMatch(/content-binding HMAC mismatch/i);
    expect(tables['MJ: Inbox Messages'].find((m) => m.ID === agentRsvp.MessageID)?.OutboxState).toBe('Cancelled');

    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Tentative');

    // --- Part D: Positive control — untampered approved Slack compose & Calendar RSVP 'Accept' dispatch cleanly ---
    const validSlack = await svc.SendOrReply(provider, execUser, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      ComposeTarget: { Source: 'Slack', ChannelID: 'ch-exec' },
      Subject: '#exec-ops',
      BodyPlainText: 'Approved Slack status update.',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(validSlack.OutboxState).toBe('Pending Approval');
    const validSlackReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === validSlack.ApprovalRequestID)!;
    const validSlackReqJson = JSON.parse(
      String(validSlackReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''),
    );
    expect(validSlackReqJson.ComposeTarget).toEqual({ Source: 'Slack', ChannelID: 'ch-exec', ThreadTs: null });
    expect(validSlackReqJson.CalendarResponse).toBeNull();

    const validRsvp = await svc.SendOrReply(provider, execUser, {
      ThreadID: String(calThread.ID),
      MessageKind: 'Reply',
      BodyPlainText: 'Confirmed attendance.',
      CalendarResponse: 'Accept',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(validRsvp.OutboxState).toBe('Pending Approval');
    const validRsvpReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === validRsvp.ApprovalRequestID)!;

    // Verify ComputeApprovalBindingDigest changes when ComposeTarget or CalendarResponse changes
    const digestBase = ComputeApprovalBindingDigest(
      validSlack.MessageID!,
      [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      '#exec-ops',
      'Approved Slack status update.',
      TEST_SECRET,
      { ComposeTarget: { Source: 'Slack', ChannelID: 'ch-exec', ThreadTs: null }, CalendarResponse: null },
    );
    const digestDifferentTarget = ComputeApprovalBindingDigest(
      validSlack.MessageID!,
      [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
      '#exec-ops',
      'Approved Slack status update.',
      TEST_SECRET,
      { ComposeTarget: null, CalendarResponse: null },
    );
    expect(digestBase).not.toBe(digestDifferentTarget);

    validSlackReq.Status = 'Approved';
    validSlackReq.ResponseByUserID = USER_EXEC_ID;
    validRsvpReq.Status = 'Approved';
    validRsvpReq.ResponseByUserID = USER_EXEC_ID;

    const validOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
    expect(validOutcome.SentCount).toBe(2);
    expect(validOutcome.CancelledCount).toBe(0);
    expect(validOutcome.Errors).toEqual([]);

    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.SlackMessages?.some((m) => m.Body === 'Approved Slack status update.')).toBe(true);
    expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Accepted');
  });

  // =========================================================================
  // CYCLE 4 F-2: SLACK & TEAMS MARKREAD / ARCHIVE / SNOOZE SCOPED STRICTLY TO SYNCED MESSAGES
  // =========================================================================
  it('Cycle 4 F-2: Slack & Teams MarkRead and Archive after an unsynced append (newer + out-of-order older) leave new messages unread, unarchived, and counted in UnreadCount on next sync', async () => {
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(buildMultiSourceFixture(mailbox), null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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

    // 1. Initial sync ingests sl-init-1 (Ts=1766649900.000100) and tm-init-1 (CreatedAt=2026-12-25T08:15:00.000Z)
    await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
    const slackThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const teamsThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')!;

    // 2. Append unsynced Slack & Teams messages BEFORE user marks both threads read:
    //    - newer inbound (IsRead: false)
    //    - out-of-order older inbound (IsRead: false)
    //    - out-of-order older inbound omitting IsRead (IsRead: undefined)
    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        SlackMessages: [
          {
            ID: 'sl-after-sync-newer',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766651000.000100',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Unsynced newer Slack alert.',
            CreatedAt: '2026-12-25T08:25:00.000Z',
            IsRead: false,
          },
          {
            ID: 'sl-after-sync-older-explicit',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766649800.000100',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Unsynced out-of-order older Slack alert (explicit false).',
            CreatedAt: '2026-12-25T08:08:00.000Z',
            IsRead: false,
          },
          {
            ID: 'sl-after-sync-older-implicit',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766649850.000100',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Unsynced out-of-order older Slack alert (implicit IsRead).',
            CreatedAt: '2026-12-25T08:09:00.000Z',
          },
        ],
        TeamsMessages: [
          {
            ID: 'tm-after-sync-newer',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'Unsynced newer Teams note.',
            CreatedAt: '2026-12-25T08:30:00.000Z',
            IsRead: false,
          },
          {
            ID: 'tm-after-sync-older-explicit',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'Unsynced out-of-order older Teams note (explicit false).',
            CreatedAt: '2026-12-25T08:12:00.000Z',
            IsRead: false,
          },
          {
            ID: 'tm-after-sync-older-implicit',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'Unsynced out-of-order older Teams note (implicit IsRead).',
            CreatedAt: '2026-12-25T08:13:00.000Z',
          },
        ],
      },
      { Format: 'chunk' },
    );

    // 3. Mark both threads read via InboxService (only sl-init-1 & tm-init-1 were synced!)
    expect((await svc.UpdateAccessibleThread(provider, execUser, String(slackThread.ID), { IsRead: true })).Success).toBe(true);
    expect((await svc.UpdateAccessibleThread(provider, execUser, String(teamsThread.ID), { IsRead: true })).Success).toBe(true);

    let disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.SlackChannels?.find((c) => c.ID === 'ch-exec')?.LastReadTs).toBe('1766649900.000100');
    expect(disk.TeamsChats?.find((c) => c.ID === 'chat-exec-cfo')?.LastReadAt).toBe('2026-12-25T08:15:00.000Z');
    expect(disk.SlackMessages?.find((m) => m.ID === 'sl-init-1')?.IsRead).toBe(true);
    expect(disk.TeamsMessages?.find((m) => m.ID === 'tm-init-1')?.IsRead).toBe(true);
    for (const id of ['sl-after-sync-newer', 'sl-after-sync-older-explicit', 'sl-after-sync-older-implicit']) {
      expect(disk.SlackMessages?.find((m) => m.ID === id)?.IsRead).toBe(false);
    }
    for (const id of ['tm-after-sync-newer', 'tm-after-sync-older-explicit', 'tm-after-sync-older-implicit']) {
      expect(disk.TeamsMessages?.find((m) => m.ID === id)?.IsRead).toBe(false);
    }

    // 4. Sync again — ALL 6 unsynced messages MUST ingest unread and update UnreadCount!
    const secondSync = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false);
    expect(secondSync.Success).toBe(true);
    expect(secondSync.SyncedMessages).toBe(6);

    for (const pid of [
      'slack-sl-after-sync-newer',
      'slack-sl-after-sync-older-explicit',
      'slack-sl-after-sync-older-implicit',
      'teams-tm-after-sync-newer',
      'teams-tm-after-sync-older-explicit',
      'teams-tm-after-sync-older-implicit',
    ]) {
      const row = tables['MJ: Inbox Messages'].find((m) => m.ProviderMessageID === pid);
      expect(row, `Expected synced message ${pid}`).toBeTruthy();
      expect(row?.IsRead, `Message ${pid} MUST remain unread`).toBe(false);
    }
    const freshSlackAfterMarkRead = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const freshTeamsAfterMarkRead = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')!;
    expect(freshSlackAfterMarkRead.IsRead).toBe(false);
    expect(freshSlackAfterMarkRead.UnreadCount).toBe(3);
    expect(freshTeamsAfterMarkRead.IsRead).toBe(false);
    expect(freshTeamsAfterMarkRead.UnreadCount).toBe(3);

    // 5. Mark both threads read now that all 4 messages per thread are synced, then test ARCHIVE with new unsynced messages!
    await svc.UpdateAccessibleThread(provider, execUser, String(freshSlackAfterMarkRead.ID), { IsRead: true });
    await svc.UpdateAccessibleThread(provider, execUser, String(freshTeamsAfterMarkRead.ID), { IsRead: true });

    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        SlackMessages: [
          {
            ID: 'sl-before-archive',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766652000.000100',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Unsynced Slack message arriving right before Archive.',
            CreatedAt: '2026-12-25T08:40:00.000Z',
            IsRead: false,
          },
        ],
        TeamsMessages: [
          {
            ID: 'tm-before-archive',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'Unsynced Teams message arriving right before Archive.',
            CreatedAt: '2026-12-25T08:45:00.000Z',
            IsRead: false,
          },
        ],
      },
      { Format: 'ndjson' },
    );

    // Archive both threads in Inbox
    expect(
      (await svc.UpdateAccessibleThread(provider, execUser, String(freshSlackAfterMarkRead.ID), { Status: 'Archived', IsArchived: true })).Success,
    ).toBe(true);
    expect(
      (await svc.UpdateAccessibleThread(provider, execUser, String(freshTeamsAfterMarkRead.ID), { Status: 'Archived', IsArchived: true })).Success,
    ).toBe(true);

    // On disk BEFORE sync: synced messages archived, unsynced messages NOT archived, channel/chat NOT archived!
    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.SlackMessages?.find((m) => m.ID === 'sl-init-1')?.IsArchived).toBe(true);
    expect(disk.SlackMessages?.find((m) => m.ID === 'sl-before-archive')?.IsArchived).not.toBe(true);
    expect(disk.SlackChannels?.find((c) => c.ID === 'ch-exec')?.IsArchived).not.toBe(true);
    expect(disk.TeamsMessages?.find((m) => m.ID === 'tm-init-1')?.IsArchived).toBe(true);
    expect(disk.TeamsMessages?.find((m) => m.ID === 'tm-before-archive')?.IsArchived).not.toBe(true);
    expect(disk.TeamsChats?.find((c) => c.ID === 'chat-exec-cfo')?.IsArchived).not.toBe(true);

    // Sync again — unsynced messages ingest as unread, unarchived, and reopen both threads with UnreadCount=1!
    const thirdSync = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false);
    expect(thirdSync.Success).toBe(true);
    expect(thirdSync.SyncedMessages).toBe(2);

    const freshSlackAfterArchive = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'slack-ch-exec')!;
    const freshTeamsAfterArchive = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'teams-chat-exec-cfo')!;
    expect(tables['MJ: Inbox Messages'].find((m) => m.ProviderMessageID === 'slack-sl-before-archive')?.IsRead).toBe(false);
    expect(tables['MJ: Inbox Messages'].find((m) => m.ProviderMessageID === 'teams-tm-before-archive')?.IsRead).toBe(false);
    expect(freshSlackAfterArchive.Status).toBe('Open');
    expect(freshSlackAfterArchive.IsArchived).toBe(false);
    expect(freshSlackAfterArchive.IsRead).toBe(false);
    expect(freshSlackAfterArchive.UnreadCount).toBe(1);
    expect(freshTeamsAfterArchive.Status).toBe('Open');
    expect(freshTeamsAfterArchive.IsArchived).toBe(false);
    expect(freshTeamsAfterArchive.IsRead).toBe(false);
    expect(freshTeamsAfterArchive.UnreadCount).toBe(1);

    // 6. Snooze with an unsynced appended message MUST NOT stamp SnoozedUntil onto unsynced Slack/Teams messages!
    AppendLocalJsonItems(
      tempDir,
      mailbox,
      {
        SlackMessages: [
          {
            ID: 'sl-before-snooze',
            ChannelID: 'ch-exec',
            ThreadTs: null,
            Ts: '1766653000.000100',
            SenderEmail: 'ops@meridian.example',
            SenderName: 'Ops Lead',
            Body: 'Unsynced Slack message arriving right before Snooze.',
            CreatedAt: '2026-12-25T08:50:00.000Z',
            IsRead: false,
          },
        ],
        TeamsMessages: [
          {
            ID: 'tm-before-snooze',
            ChatID: 'chat-exec-cfo',
            ReplyToMessageID: null,
            SenderEmail: 'cfo@meridian.example',
            SenderName: 'CFO',
            Body: 'Unsynced Teams message arriving right before Snooze.',
            CreatedAt: '2026-12-25T08:55:00.000Z',
            IsRead: false,
          },
        ],
      },
      { Format: 'chunk' },
    );
    const futureSnooze = new Date(Date.now() + 2 * 3_600_000);
    expect(
      (await svc.UpdateAccessibleThread(provider, execUser, String(freshSlackAfterArchive.ID), {
        Status: 'Snoozed',
        SnoozedUntil: futureSnooze,
      })).Success,
    ).toBe(true);
    expect(
      (await svc.UpdateAccessibleThread(provider, execUser, String(freshTeamsAfterArchive.ID), {
        Status: 'Snoozed',
        SnoozedUntil: futureSnooze,
      })).Success,
    ).toBe(true);

    disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
    expect(disk.SlackMessages?.find((m) => m.ID === 'sl-init-1')?.SnoozedUntil).toBe(futureSnooze.toISOString());
    expect(disk.SlackMessages?.find((m) => m.ID === 'sl-before-snooze')?.SnoozedUntil).toBeUndefined();
    expect(disk.TeamsMessages?.find((m) => m.ID === 'tm-init-1')?.SnoozedUntil).toBe(futureSnooze.toISOString());
    expect(disk.TeamsMessages?.find((m) => m.ID === 'tm-before-snooze')?.SnoozedUntil).toBeUndefined();
  });

  // =========================================================================
  // CYCLE 5 (CYCLE 4 F-1): THREAD TARGET IMMUTABILITY, APPROVAL BINDING, & QUEUED UNDO TARGET LOCK
  // =========================================================================
  it('Cycle 4 F-1: MJInboxThreadEntityServer refuses direct ProviderThreadID/AccountID/OwnerUserID edits, and approval + Queued Undo dispatch cancel with 0 source writes when thread ProviderThreadID is redirected across Calendar RSVP, Slack, Teams, and Email', async () => {
    const AGENT_ID = 'a5000000-0000-4000-8000-000000000001';
    const AGENT_RUN_ID = 'b5000000-0000-4000-8000-000000000001';
    const OTHER_USER_ID = '31000000-0000-4000-8000-000000000099';
    const SHARED_ACCOUNT_ID = '51000000-0000-4000-8000-000000000099';
    const SYSTEM_USER_ID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';

    // Seed TWO events with the SAME organizer, TWO Slack channels with the SAME participants,
    // and TWO Teams chats with the SAME participants so AudienceHash alone cannot distinguish them!
    const fixture = buildMultiSourceFixture(mailbox);
    fixture.Events[0].Attendees = [{ Email: mailbox, Required: true, Response: 'Tentative' }];
    fixture.Events.push({
      ID: 'cal-B',
      Subject: 'Conflicting Board Vote (Event B)',
      Body: 'High-stakes vote organized by the same CFO.',
      StartAt: '2026-12-26T15:00:00.000Z',
      EndAt: '2026-12-26T16:00:00.000Z',
      Organizer: fixture.Events[0].Organizer,
      Attendees: [{ Email: mailbox, Required: true, Response: 'Tentative' }],
      Location: 'Boardroom B',
      IsAllDay: false,
      Status: 'Tentative',
      UpdatedAt: '2026-12-25T08:06:00.000Z',
    });
    fixture.SlackChannels!.push({
      ID: 'ch-B',
      Name: 'exec-confidential-b',
      IsPrivate: true,
      IsDM: false,
      Participants: [...fixture.SlackChannels![0].Participants],
      LastReadTs: '1766640000.000100',
    });
    fixture.SlackMessages!.push({
      ID: 'sl-b-1',
      ChannelID: 'ch-B',
      ThreadTs: null,
      Ts: '1766649900.000100',
      SenderEmail: 'ops@meridian.example',
      SenderName: 'Ops Lead',
      Body: 'Separate sensitive channel B with identical members.',
      CreatedAt: '2026-12-25T08:07:00.000Z',
      IsRead: false,
    });
    fixture.TeamsChats!.push({
      ID: 'chat-B',
      Topic: 'CFO Private Deal Room B',
      ChatType: 'oneOnOne',
      Participants: [...fixture.TeamsChats![0].Participants],
      LastReadAt: '2026-12-25T07:00:00.000Z',
    });
    fixture.TeamsMessages!.push({
      ID: 'tm-b-1',
      ChatID: 'chat-B',
      ReplyToMessageID: null,
      SenderEmail: 'cfo@meridian.example',
      SenderName: 'CFO',
      Body: 'Separate Teams chat B with identical participants.',
      CreatedAt: '2026-12-25T08:08:00.000Z',
      IsRead: false,
    });

    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
        {
          ID: SHARED_ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: OTHER_USER_ID,
          AccountScope: 'Org Shared',
          DisplayLabel: 'Shared Exec Desk',
          AddressOrHandle: 'desk@meridian.example',
          SyncPolicyJSON: JSON.stringify({ PersistWrites: true, AuthorizedUserIDs: [USER_EXEC_ID] }),
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      'MJ: Inbox Governance Policies': [
        {
          ID: ORG_POLICY_ID,
          Name: 'Strict Agent Approval + 10s Undo Policy',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: false,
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
      'MJ: AI Prompts': [
        {
          ID: 'p5000000-0000-4000-8000-000000000001',
          Name: 'Inbox: Draft Reply',
          Status: 'Active',
        },
      ],
    };

    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const svc = new InboxService({
      HmacSecret: TEST_SECRET,
      AIService: new InboxAIService(() => ({
        async ExecutePrompt() {
          return {
            success: true,
            result: { subject: 'Re: Draft', bodyPlainText: 'Draft reply text for Teams chat A', cautions: [] },
          };
        },
      })),
    });
    const execUser = makeUser();
    const systemUser = { ID: SYSTEM_USER_ID, Name: 'System', Email: 'system@meridian.example', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
    const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    const isSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
      (u) => Boolean(u?.ID && u.ID.toLowerCase() === SYSTEM_USER_ID.toLowerCase()),
    );

    try {
      // --- Part A: Real MJInboxThreadEntityServer resolved via ClassFactory ---
      const threadInfo = new EntityInfo({
        ID: 'e-c5-f1-thr',
        Name: 'MJ: Inbox Threads',
        BaseTable: 'InboxThread',
        BaseView: 'vwInboxThreads',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
      });
      const threadFields = [
        'ID', 'AccountID', 'OwnerUserID', 'ProviderThreadID',
        'Subject', 'IsRead', 'Status', 'TriagePriority',
      ];
      threadInfo.Fields.push(
        ...threadFields.map(
          (fn) =>
            new EntityFieldInfo({
              ID: `f-c5-f1-${fn}`,
              EntityID: threadInfo.ID,
              Name: fn,
              IsPrimaryKey: fn === 'ID',
              AllowsNull: fn !== 'ID',
              AllowUpdateAPI: true,
              Type: fn === 'IsRead' ? 'bit' : 'nvarchar',
              ValueListType: 'None',
            }),
        ),
      );

      const buildThreadEntity = (isSaved: boolean, initial: Record<string, unknown>): MJInboxThreadEntityServer => {
        const entity = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
          BaseEntity,
          'MJ: Inbox Threads',
          threadInfo,
        ) as MJInboxThreadEntityServer;
        expect(entity).toBeInstanceOf(MJInboxThreadEntityServer);
        entity.ContextCurrentUser = execUser;
        Object.defineProperty(entity, 'ProviderToUse', { get: () => provider, configurable: true });
        entity.SetMany(initial, false, isSaved);
        Object.defineProperty(entity, 'IsSaved', { get: () => isSaved, configurable: true });
        return entity;
      };

      const msgInfo = new EntityInfo({
        ID: 'e-c5-f1-msg',
        Name: 'MJ: Inbox Messages',
        BaseTable: 'InboxMessage',
        BaseView: 'vwInboxMessages',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
      });
      for (const fn of ['ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'Direction', 'OutboxState', 'IsDraft', 'MetadataJSON']) {
        msgInfo.Fields.push(
          new EntityFieldInfo({
            ID: `f-c5-f1-m-${fn}`,
            EntityID: msgInfo.ID,
            Name: fn,
            IsPrimaryKey: fn === 'ID',
            AllowsNull: fn !== 'ID',
            AllowUpdateAPI: true,
            Type: fn === 'IsDraft' ? 'bit' : 'nvarchar',
            ValueListType: 'None',
          }),
        );
      }

      const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
      try {
        // 1. Direct update changing ProviderThreadID MUST be refused!
        const thrRedirect = buildThreadEntity(true, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'cal-cal-init-1',
          Subject: 'Board Prep',
          IsRead: false,
          Status: 'Open',
        });
        thrRedirect.ProviderThreadID = 'cal-cal-B';
        expect(thrRedirect.Validate().Success).toBe(false);
        expect(await thrRedirect.Save()).toBe(false);
        expect(thrRedirect.LatestResult?.Message).toMatch(/ProviderThreadID.*server-controlled/i);

        // 2. Case-only ProviderThreadID mutation MUST also be refused!
        const thrCaseChange = buildThreadEntity(true, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'cal-EventA',
          Subject: 'Case Test',
          IsRead: false,
          Status: 'Open',
        });
        thrCaseChange.ProviderThreadID = 'cal-eventa';
        expect(await thrCaseChange.Save()).toBe(false);

        // 3. Direct update changing AccountID or OwnerUserID MUST be refused!
        const thrAcctChange = buildThreadEntity(true, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'slack-ch-exec',
          Subject: '#exec-ops',
          IsRead: false,
          Status: 'Open',
        });
        thrAcctChange.AccountID = SHARED_ACCOUNT_ID;
        expect(thrAcctChange.Validate().Success).toBe(false);
        expect(await thrAcctChange.Save()).toBe(false);
        expect(thrAcctChange.LatestResult?.Message).toMatch(/AccountID.*server-controlled/i);

        const thrOwnerChange = buildThreadEntity(true, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'slack-ch-exec',
          Subject: '#exec-ops',
          IsRead: false,
          Status: 'Open',
        });
        thrOwnerChange.OwnerUserID = OTHER_USER_ID;
        expect(thrOwnerChange.Validate().Success).toBe(false);
        expect(await thrOwnerChange.Save()).toBe(false);
        expect(thrOwnerChange.LatestResult?.Message).toMatch(/OwnerUserID.*server-controlled/i);

        // 4. Direct create for another user OR on an Org Shared account MUST be refused!
        const thrOtherOwnerCreate = buildThreadEntity(false, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: OTHER_USER_ID,
          ProviderThreadID: 'cal-cal-B',
        });
        expect(thrOtherOwnerCreate.Validate().Success).toBe(false);
        expect(await thrOtherOwnerCreate.Save()).toBe(false);

        const thrSharedCreate = buildThreadEntity(false, {
          ID: randomUUID(),
          AccountID: SHARED_ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'cal-cal-B',
        });
        expect(await thrSharedCreate.Save()).toBe(false);
        expect(thrSharedCreate.LatestResult?.Message).toBe(
          'Target Inbox account is not accessible for direct thread creation.',
        );

        // 5. Benign UI thread updates (IsRead / Status / TriagePriority) succeed outside server scope!
        const thrBenign = buildThreadEntity(true, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'cal-cal-init-1',
          Subject: 'Board Prep',
          IsRead: false,
          Status: 'Open',
          TriagePriority: 'Normal',
        });
        thrBenign.IsRead = true;
        thrBenign.Status = 'Archived';
        thrBenign.TriagePriority = 'High';
        expect(thrBenign.Validate().Success).toBe(true);
        expect(await thrBenign.Save()).toBe(true);

        // 6. Dispatch reconciliation / server scope writes changing ProviderThreadID succeed!
        const thrReconcile = buildThreadEntity(true, {
          ID: randomUUID(),
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderThreadID: 'local-thr-placeholder',
          Subject: 'New Email',
          IsRead: true,
          Status: 'Open',
        });
        thrReconcile.ProviderThreadID = 'thr-real-email-1';
        expect(
          await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Threads'], () => thrReconcile.Save()),
        ).toBe(true);

        // 7. Real MJInboxMessageEntityServer blocks injecting/modifying boundThreadProviderId in drafts!
        const draftMsg = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
          BaseEntity,
          'MJ: Inbox Messages',
          msgInfo,
        ) as MJInboxMessageEntityServer;
        draftMsg.ContextCurrentUser = execUser;
        Object.defineProperty(draftMsg, 'ProviderToUse', { get: () => provider, configurable: true });
        draftMsg.SetMany(
          {
            ID: randomUUID(),
            ThreadID: randomUUID(),
            AccountID: ACCOUNT_ID,
            OwnerUserID: USER_EXEC_ID,
            Direction: 'Outbound',
            OutboxState: 'None',
            IsDraft: true,
            MetadataJSON: null,
          },
          false,
          true,
        );
        Object.defineProperty(draftMsg, 'IsSaved', { get: () => true, configurable: true });
        draftMsg.MetadataJSON = JSON.stringify({ boundThreadProviderId: 'cal-cal-B' });
        expect(await draftMsg.Save()).toBe(false);
        expect(draftMsg.LatestResult?.Message).toMatch(/boundThreadProviderId.*server-controlled/i);
      } finally {
        superSaveSpy.mockRestore();
      }

      // --- Part B: NormalizeThreadProviderTarget & ComputeApprovalBindingDigest invariants ---
      expect(NormalizeThreadProviderTarget(null)).toBeNull();
      expect(NormalizeThreadProviderTarget(undefined)).toBeNull();
      expect(NormalizeThreadProviderTarget('   ')).toBeNull();
      expect(NormalizeThreadProviderTarget('local-thr-abc-123')).toBeNull();
      expect(NormalizeThreadProviderTarget('graph-sent-xyz-789')).toBeNull();
      expect(NormalizeThreadProviderTarget('  cal-cal-init-1  ')).toBe('cal-cal-init-1');
      expect(NormalizeThreadProviderTarget('cal-EventA')).not.toBe(NormalizeThreadProviderTarget('cal-eventa'));

      const sampleRecipients = [{ Address: 'cfo@meridian.example', Role: 'To' as const, IsExternal: false }];
      const dNone = ComputeApprovalBindingDigest('m-1', sampleRecipients, 'Sub', 'Body', TEST_SECRET);
      const dNull = ComputeApprovalBindingDigest('m-1', sampleRecipients, 'Sub', 'Body', TEST_SECRET, { ThreadProviderID: null });
      const dLocal = ComputeApprovalBindingDigest('m-1', sampleRecipients, 'Sub', 'Body', TEST_SECRET, { ThreadProviderID: 'local-thr-999' });
      const dGraph = ComputeApprovalBindingDigest('m-1', sampleRecipients, 'Sub', 'Body', TEST_SECRET, { ThreadProviderID: 'graph-sent-999' });
      const dCalA = ComputeApprovalBindingDigest('m-1', sampleRecipients, 'Sub', 'Body', TEST_SECRET, { ThreadProviderID: 'cal-cal-init-1' });
      const dCalB = ComputeApprovalBindingDigest('m-1', sampleRecipients, 'Sub', 'Body', TEST_SECRET, { ThreadProviderID: 'cal-cal-B' });
      expect(dNone).toBe(dNull);
      expect(dNone).toBe(dLocal);
      expect(dNone).toBe(dGraph);
      expect(dCalA).not.toBe(dNone);
      expect(dCalA).not.toBe(dCalB);

      // Sync all 4 sources including the parallel Event B, Slack ch-B, and Teams chat-B threads!
      await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
      const findThread = (pid: string) => tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === pid)!;
      const liveThread = (id: string) => tables['MJ: Inbox Threads'].find((t) => String(t.ID) === id)!;
      const calThreadAId = String(findThread('cal-cal-init-1').ID);
      const calThreadBId = String(findThread('cal-cal-B').ID);
      const slackThreadAId = String(findThread('slack-ch-exec').ID);
      const slackThreadBId = String(findThread('slack-ch-B').ID);
      const teamsThreadAId = String(findThread('teams-chat-exec-cfo').ID);
      const teamsThreadBId = String(findThread('teams-chat-B').ID);
      expect(calThreadAId && calThreadBId && slackThreadAId && slackThreadBId && teamsThreadAId && teamsThreadBId).toBeTruthy();

      const slackCountBefore = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox).SlackMessages!.length;
      const teamsCountBefore = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox).TeamsMessages!.length;
      const emailCountBefore = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox).Messages.length;

      // --- Part C(a): Post-approval Calendar RSVP redirection (cal-cal-init-1 -> cal-cal-B) ---
      const agentRsvp = await svc.SendOrReply(provider, execUser, {
        ThreadID: calThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Accepting Board Prep Sync only.',
        CalendarResponse: 'Accept',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      expect(agentRsvp.Success).toBe(true);
      expect(agentRsvp.OutboxState).toBe('Pending Approval');
      const rsvpReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentRsvp.ApprovalRequestID)!;
      const rsvpReqJson = JSON.parse(String(rsvpReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
      expect(rsvpReqJson.ThreadProviderID).toBe('cal-cal-init-1');
      expect(rsvpReqJson.CalendarResponse).toBe('Accept');

      // Human approves, then attacker directly mutates the live DB thread row to redirect to cal-cal-B!
      rsvpReq.Status = 'Approved';
      rsvpReq.ResponseByUserID = USER_EXEC_ID;
      liveThread(calThreadBId).ProviderThreadID = 'cal-cal-B-parked';
      liveThread(calThreadAId).ProviderThreadID = 'cal-cal-B';

      const tamperedCalApproval = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(tamperedCalApproval.SentCount).toBe(0);
      expect(tamperedCalApproval.CancelledCount).toBe(1);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === agentRsvp.MessageID)?.OutboxState).toBe('Cancelled');

      let disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Tentative');
      expect(disk.Events.find((e) => e.ID === 'cal-B')?.Attendees[0].Response).toBe('Tentative');

      // Restore thread IDs for subsequent checks
      liveThread(calThreadAId).ProviderThreadID = 'cal-cal-init-1';
      liveThread(calThreadBId).ProviderThreadID = 'cal-cal-B';

      // --- Part C(b): Post-approval Slack reply redirection (slack-ch-exec -> slack-ch-B) ---
      const agentSlackReply = await svc.SendOrReply(provider, execUser, {
        ThreadID: slackThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Approved only for #exec-ops.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      expect(agentSlackReply.Success).toBe(true);
      expect(agentSlackReply.OutboxState).toBe('Pending Approval');
      const slackReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentSlackReply.ApprovalRequestID)!;
      const slackReqJson = JSON.parse(String(slackReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
      expect(slackReqJson.ThreadProviderID).toBe('slack-ch-exec');

      slackReq.Status = 'Approved';
      slackReq.ResponseByUserID = USER_EXEC_ID;
      liveThread(slackThreadBId).ProviderThreadID = 'slack-ch-B-parked';
      liveThread(slackThreadAId).ProviderThreadID = 'slack-ch-B';

      const tamperedSlackApproval = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(tamperedSlackApproval.SentCount).toBe(0);
      expect(tamperedSlackApproval.CancelledCount).toBe(1);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === agentSlackReply.MessageID)?.OutboxState).toBe('Cancelled');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.SlackMessages).toHaveLength(slackCountBefore);

      liveThread(slackThreadAId).ProviderThreadID = 'slack-ch-exec';
      liveThread(slackThreadBId).ProviderThreadID = 'slack-ch-B';

      // --- Part C(c): Post-approval Teams reply redirection (teams-chat-exec-cfo -> teams-chat-B) ---
      const agentTeamsReply = await svc.SendOrReply(provider, execUser, {
        ThreadID: teamsThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Approved only for Exec-CFO chat.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      expect(agentTeamsReply.OutboxState).toBe('Pending Approval');
      const teamsReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentTeamsReply.ApprovalRequestID)!;
      const teamsReqJson = JSON.parse(String(teamsReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
      expect(teamsReqJson.ThreadProviderID).toBe('teams-chat-exec-cfo');

      teamsReq.Status = 'Approved';
      teamsReq.ResponseByUserID = USER_EXEC_ID;
      liveThread(teamsThreadBId).ProviderThreadID = 'teams-chat-B-parked';
      liveThread(teamsThreadAId).ProviderThreadID = 'teams-chat-B';

      const tamperedTeamsApproval = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(tamperedTeamsApproval.SentCount).toBe(0);
      expect(tamperedTeamsApproval.CancelledCount).toBe(1);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === agentTeamsReply.MessageID)?.OutboxState).toBe('Cancelled');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.TeamsMessages).toHaveLength(teamsCountBefore);

      liveThread(teamsThreadAId).ProviderThreadID = 'teams-chat-exec-cfo';
      liveThread(teamsThreadBId).ProviderThreadID = 'teams-chat-B';

      // --- Part C(d): Brand-new Email (local-thr-*) post-approval redirection to Slack channel ---
      const agentEmailCompose = await svc.SendOrReply(provider, execUser, {
        AccountID: ACCOUNT_ID,
        MessageKind: 'Original',
        Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
        Subject: 'New Email Must Stay Email',
        BodyPlainText: 'Do not redirect placeholder local-thr-* into Slack.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      expect(agentEmailCompose.OutboxState).toBe('Pending Approval');
      const emailReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentEmailCompose.ApprovalRequestID)!;
      const emailReqJson = JSON.parse(String(emailReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
      expect(emailReqJson.ThreadProviderID).toBeNull();
      const emailLocalThreadId = String(agentEmailCompose.ThreadID);
      expect(String(liveThread(emailLocalThreadId).ProviderThreadID)).toMatch(/^local-thr-/);

      emailReq.Status = 'Approved';
      emailReq.ResponseByUserID = USER_EXEC_ID;
      liveThread(slackThreadAId).ProviderThreadID = 'slack-ch-exec-parked';
      liveThread(emailLocalThreadId).ProviderThreadID = 'slack-ch-exec';

      const tamperedEmailApproval = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(tamperedEmailApproval.SentCount).toBe(0);
      expect(tamperedEmailApproval.CancelledCount).toBe(1);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === agentEmailCompose.MessageID)?.OutboxState).toBe('Cancelled');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.Messages).toHaveLength(emailCountBefore);
      expect(disk.SlackMessages).toHaveLength(slackCountBefore);

      liveThread(emailLocalThreadId).ProviderThreadID = `local-thr-restored-${randomUUID()}`;
      liveThread(slackThreadAId).ProviderThreadID = 'slack-ch-exec';

      // --- Part D: During-undo-window (Queued Undo) redirection on Calendar RSVP, Slack, Teams + missing metadata ---
      // D1: Human Calendar RSVP queued in 10s Undo Outbox, then thread redirected to cal-cal-B
      const humanRsvp = await svc.SendOrReply(provider, execUser, {
        ThreadID: calThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Human accepting Board Prep Sync.',
        CalendarResponse: 'Accept',
      });
      expect(humanRsvp.Success).toBe(true);
      expect(humanRsvp.OutboxState).toBe('Queued Undo');
      expect(JSON.parse(String(tables['MJ: Inbox Messages'].find((m) => m.ID === humanRsvp.MessageID)!.MetadataJSON)).boundThreadProviderId).toBe('cal-cal-init-1');

      liveThread(calThreadBId).ProviderThreadID = 'cal-cal-B-parked';
      liveThread(calThreadAId).ProviderThreadID = 'cal-cal-B';

      const flushedCal = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
      expect(flushedCal).toBe(0);
      const humanRsvpAfter = tables['MJ: Inbox Messages'].find((m) => m.ID === humanRsvp.MessageID)!;
      expect(humanRsvpAfter.OutboxState).toBe('Cancelled');
      expect(String(humanRsvpAfter.OutboxError)).toMatch(/thread provider target changed/i);
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Tentative');
      expect(disk.Events.find((e) => e.ID === 'cal-B')?.Attendees[0].Response).toBe('Tentative');

      liveThread(calThreadAId).ProviderThreadID = 'cal-cal-init-1';
      liveThread(calThreadBId).ProviderThreadID = 'cal-cal-B';

      // D2: Human Slack reply queued in Undo Outbox, then thread redirected to slack-ch-B
      const humanSlack = await svc.SendOrReply(provider, execUser, {
        ThreadID: slackThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Human Slack reply to #exec-ops.',
      });
      expect(humanSlack.OutboxState).toBe('Queued Undo');
      expect(JSON.parse(String(tables['MJ: Inbox Messages'].find((m) => m.ID === humanSlack.MessageID)!.MetadataJSON)).boundThreadProviderId).toBe('slack-ch-exec');

      liveThread(slackThreadBId).ProviderThreadID = 'slack-ch-B-parked';
      liveThread(slackThreadAId).ProviderThreadID = 'slack-ch-B';

      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === humanSlack.MessageID)!.OutboxState).toBe('Cancelled');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.SlackMessages).toHaveLength(slackCountBefore);

      liveThread(slackThreadAId).ProviderThreadID = 'slack-ch-exec';
      liveThread(slackThreadBId).ProviderThreadID = 'slack-ch-B';

      // D3: Human Teams reply via DraftReply -> SendDraft queued in Undo Outbox, then redirected to teams-chat-B
      const teamsDraft = await svc.DraftReply(provider, execUser, {
        ThreadID: teamsThreadAId,
        MessageKind: 'Reply',
        PersistDraft: true,
      });
      expect(teamsDraft.Success).toBe(true);
      const sentTeamsDraft = await svc.SendDraft(provider, execUser, teamsDraft.DraftMessageID!);
      expect(sentTeamsDraft.Success).toBe(true);
      expect(sentTeamsDraft.OutboxState).toBe('Queued Undo');
      expect(JSON.parse(String(tables['MJ: Inbox Messages'].find((m) => m.ID === teamsDraft.DraftMessageID)!.MetadataJSON)).boundThreadProviderId).toBe('teams-chat-exec-cfo');

      liveThread(teamsThreadBId).ProviderThreadID = 'teams-chat-B-parked';
      liveThread(teamsThreadAId).ProviderThreadID = 'teams-chat-B';

      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === teamsDraft.DraftMessageID)!.OutboxState).toBe('Cancelled');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.TeamsMessages).toHaveLength(teamsCountBefore);

      liveThread(teamsThreadAId).ProviderThreadID = 'teams-chat-exec-cfo';
      liveThread(teamsThreadBId).ProviderThreadID = 'teams-chat-B';

      // D4: Missing boundThreadProviderId metadata on a Queued Undo row fails closed (0 source writes)
      const strippedSlack = await svc.SendOrReply(provider, execUser, {
        ThreadID: slackThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Should fail closed if metadata stripped.',
      });
      tables['MJ: Inbox Messages'].find((m) => m.ID === strippedSlack.MessageID)!.MetadataJSON = null;
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      const strippedAfter = tables['MJ: Inbox Messages'].find((m) => m.ID === strippedSlack.MessageID)!;
      expect(strippedAfter.OutboxState).toBe('Cancelled');
      expect(String(strippedAfter.OutboxError)).toMatch(/missing boundThreadProviderId/i);
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.SlackMessages).toHaveLength(slackCountBefore);

      // --- Part E: Positive controls — untampered Pending Approval & Queued Undo dispatch cleanly ---
      const okRsvp = await svc.SendOrReply(provider, execUser, {
        ThreadID: calThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Confirmed untampered RSVP.',
        CalendarResponse: 'Accept',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      const okRsvpReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === okRsvp.ApprovalRequestID)!;
      okRsvpReq.Status = 'Approved';
      okRsvpReq.ResponseByUserID = USER_EXEC_ID;

      const okSlack = await svc.SendOrReply(provider, execUser, {
        ThreadID: slackThreadAId,
        MessageKind: 'Reply',
        BodyPlainText: 'Untampered Slack reply to #exec-ops.',
      });
      const okEmail = await svc.SendOrReply(provider, execUser, {
        AccountID: ACCOUNT_ID,
        MessageKind: 'Original',
        Recipients: [{ Address: 'ops@meridian.example', Role: 'To', IsExternal: false }],
        Subject: 'Untampered New Email',
        BodyPlainText: 'Untampered brand-new Email compose.',
      });
      expect(okSlack.OutboxState).toBe('Queued Undo');
      expect(okEmail.OutboxState).toBe('Queued Undo');

      const okApprovalOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(okApprovalOutcome.SentCount).toBe(1);
      expect(okApprovalOutcome.Errors).toEqual([]);

      const okFlushCount = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
      expect(okFlushCount).toBe(2);

      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.Events.find((e) => e.ID === 'cal-init-1')?.Attendees[0].Response).toBe('Accepted');
      expect(disk.Events.find((e) => e.ID === 'cal-B')?.Attendees[0].Response).toBe('Tentative');
      expect(disk.SlackMessages?.some((m) => m.ChannelID === 'ch-exec' && m.Body === 'Untampered Slack reply to #exec-ops.')).toBe(true);
      expect(disk.SlackMessages?.some((m) => m.ChannelID === 'ch-B' && m.Body === 'Untampered Slack reply to #exec-ops.')).toBe(false);
      expect(disk.Messages.some((m) => m.Subject === 'Untampered New Email')).toBe(true);
      const reconciledEmailThread = liveThread(String(okEmail.ThreadID));
      expect(String(reconciledEmailThread.ProviderThreadID)).not.toMatch(/^local-thr-/);
    } finally {
      getSysSpy.mockRestore();
      isSysSpy.mockRestore();
    }
  });

  // =========================================================================
  // CYCLE 6 F-1 REGRESSION: BOUND REPLY/FORWARD SOURCE IMMUTABILITY & DIRECT CREATE GUARD
  // =========================================================================
  it('Cycle 6 F-1: binds reply/forward source at queue & approval time, rejects real ProviderMessageID direct creates, and prevents newer/injected rows from altering delivered Forward or Reply bodies', async () => {
    const AGENT_ID = 'a6000000-0000-4000-8000-000000000001';
    const AGENT_RUN_ID = 'b6000000-0000-4000-8000-000000000001';
    const SYSTEM_USER_ID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';

    const fixture = buildMultiSourceFixture(mailbox);
    fixture.Messages = [
      {
        ID: 'em-init-1',
        ThreadID: 'thr-em-init-1',
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'client@meridian.example',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: ['ops@meridian.example'],
        Subject: 'Q1 Milestones',
        Body: 'Please confirm Q1 milestones.',
        IsRead: false,
        CreatedAt: '2026-12-25T08:00:00.000Z',
        ReceivedAt: '2026-12-25T08:00:00.000Z',
      },
      {
        ID: 'em-q2-1',
        ThreadID: 'thr-em-q2',
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'pm@meridian.example',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: [],
        Subject: 'Q2 Partner Roadmap',
        Body: 'Q2 roadmap approved for partners.',
        IsRead: false,
        CreatedAt: '2026-12-25T08:05:00.000Z',
        ReceivedAt: '2026-12-25T08:05:00.000Z',
      },
      {
        ID: 'em-draft-fwd-1',
        ThreadID: 'thr-em-draft-fwd',
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'pm@meridian.example',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: [],
        Subject: 'Customer Case Study',
        Body: 'Approved public case study summary.',
        IsRead: false,
        CreatedAt: '2026-12-25T08:06:00.000Z',
        ReceivedAt: '2026-12-25T08:06:00.000Z',
      },
      {
        ID: 'em-rep-1',
        ThreadID: 'thr-em-reply',
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'cfo@meridian.example',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: ['legal@meridian.example'],
        Subject: 'Budget Sign-off',
        Body: 'Original budget sign-off message.',
        IsRead: false,
        CreatedAt: '2026-12-25T08:10:00.000Z',
        ReceivedAt: '2026-12-25T08:10:00.000Z',
      },
      {
        ID: 'em-other-secret',
        ThreadID: 'thr-em-other-secret',
        Folder: 'Inbox',
        Direction: 'Inbound',
        From: 'counsel@meridian.example',
        To: mailbox,
        ToRecipients: [mailbox],
        CCRecipients: [],
        Subject: 'Confidential Deal Room',
        Body: 'OTHER THREAD SECRET',
        IsRead: false,
        CreatedAt: '2026-12-25T08:15:00.000Z',
        ReceivedAt: '2026-12-25T08:15:00.000Z',
      },
    ];
    const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
    fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
          Name: 'Strict Agent Approval + 10s Undo Policy',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: false,
          AllowAgentDrafting: true,
          RequireApprovalForExternal: true,
          MaxAutoSendsPerHour: 20,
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
      'MJ: AI Prompts': [
        {
          ID: 'p6000000-0000-4000-8000-000000000001',
          Name: 'Inbox: Draft Reply',
          Status: 'Active',
        },
      ],
    };

    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);
    const execUser = makeUser();
    const sysUser = {
      ID: SYSTEM_USER_ID,
      Name: 'System',
      Email: 'system@meridian.example',
      Type: 'Owner',
      IsOwner: true,
      UserRoles: [],
    } as unknown as UserInfo;
    const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
    const isSysSpy = vi
      .spyOn(WellKnownUserSource.Instance, 'IsSystemUser')
      .mockImplementation((u) => Boolean(u && u.ID === SYSTEM_USER_ID));
    const svc = new InboxService({
      HmacSecret: TEST_SECRET,
      AIService: new InboxAIService(() => ({
        async ExecutePrompt() {
          return {
            success: true,
            result: { subject: 'Fwd: Customer Case Study', bodyPlainText: 'Draft forward summary.', cautions: [] },
          };
        },
      })),
    });
    const replySpy = vi.spyOn(LocalJsonCommunicationProvider.prototype, 'ReplyToMessage');

    try {
      await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
      const findThread = (pid: string) => tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === pid)!;
      const findMsgByProv = (pid: string) => tables['MJ: Inbox Messages'].find((m) => m.ProviderMessageID === pid)!;

      const initThread = findThread('thr-em-init-1');
      const q2Thread = findThread('thr-em-q2');
      const draftFwdThread = findThread('thr-em-draft-fwd');
      const replyThread = findThread('thr-em-reply');
      const otherSecretThread = findThread('thr-em-other-secret');
      expect(initThread && q2Thread && draftFwdThread && replyThread && otherSecretThread).toBeTruthy();

      // --- Part A: MJInboxMessageEntityServer refuses real ProviderMessageID creates, non-draft creates, synced deletes/edits, and boundReplySource tampering ---
      expect(IsAllowedDirectCreateProviderMessageId('draft-abc')).toBe(true);
      expect(IsAllowedDirectCreateProviderMessageId('pending-abc')).toBe(true);
      expect(IsAllowedDirectCreateProviderMessageId('draft-')).toBe(false);
      expect(IsAllowedDirectCreateProviderMessageId('pending-')).toBe(false);
      expect(IsAllowedDirectCreateProviderMessageId('DRAFT-abc')).toBe(false);
      expect(IsAllowedDirectCreateProviderMessageId(' draft-abc ')).toBe(false);
      expect(IsAllowedDirectCreateProviderMessageId('ext-draft-abc')).toBe(false);
      expect(IsAllowedDirectCreateProviderMessageId('graph-sent-abc')).toBe(false);
      expect(IsAllowedDirectCreateProviderMessageId('em-other-secret')).toBe(false);
      expect(IsPlaceholderProviderMessageId('draft-abc')).toBe(true);
      expect(IsPlaceholderProviderMessageId('pending-abc')).toBe(true);
      expect(IsPlaceholderProviderMessageId('ext-draft-abc')).toBe(true);
      expect(IsPlaceholderProviderMessageId('graph-sent-abc')).toBe(true);
      expect(IsPlaceholderProviderMessageId('em-other-secret')).toBe(false);

      const msgInfo = new EntityInfo({
        ID: 'e-c6-f1-msg',
        Name: 'MJ: Inbox Messages',
        BaseTable: 'InboxMessage',
        BaseView: 'vwInboxMessages',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
      });
      const msgFields = [
        'ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'ProviderMessageID',
        'Direction', 'MessageKind', 'AuthoredBy', 'OutboxState', 'IsDraft',
        'Subject', 'BodyPlainText', 'BodyHTML', 'RecipientsJSON', 'MetadataJSON',
      ];
      msgInfo.Fields.push(
        ...msgFields.map(
          (fn) =>
            new EntityFieldInfo({
              ID: `f-c6-f1-${fn}`,
              EntityID: msgInfo.ID,
              Name: fn,
              IsPrimaryKey: fn === 'ID',
              AllowsNull: fn !== 'ID',
              AllowUpdateAPI: true,
              Type: fn === 'IsDraft' ? 'bit' : 'nvarchar',
              ValueListType: 'None',
            }),
        ),
      );

      const buildMsgEntity = (isSaved: boolean, initial: Record<string, unknown>): MJInboxMessageEntityServer => {
        const entity = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
          BaseEntity,
          'MJ: Inbox Messages',
          msgInfo,
        ) as MJInboxMessageEntityServer;
        expect(entity).toBeInstanceOf(MJInboxMessageEntityServer);
        entity.ContextCurrentUser = execUser;
        Object.defineProperty(entity, 'ProviderToUse', { get: () => provider, configurable: true });
        if (isSaved) {
          entity.SetMany(initial, false, true);
          Object.defineProperty(entity, 'IsSaved', { get: () => true, configurable: true });
        } else {
          for (const [k, v] of Object.entries(initial)) {
            (entity as unknown as Record<string, unknown>)[k] = v;
          }
        }
        return entity;
      };

      const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
      const superDeleteSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
      try {
        // A1: Planting an Outbound row with a real provider ID (attack c) MUST be refused!
        for (const badId of ['em-other-secret', 'em-init-1', 'graph-sent-123', 'ext-draft-123', 'DRAFT-123', 'draft-', ' pending-1 ', '']) {
          const planted = buildMsgEntity(false, {
            ID: randomUUID(),
            ThreadID: initThread.ID,
            AccountID: ACCOUNT_ID,
            OwnerUserID: USER_EXEC_ID,
            ProviderMessageID: badId,
            Direction: 'Outbound',
            AuthoredBy: 'Human',
            OutboxState: 'None',
            IsDraft: true,
          });
          expect(planted.Validate().Success).toBe(false);
          expect(await planted.Save()).toBe(false);
          expect(planted.LatestResult?.Message).toMatch(/ProviderMessageID.*placeholder/i);
        }

        // A2: Direct create with IsDraft=false MUST be refused even with a placeholder ID!
        const nonDraftCreate = buildMsgEntity(false, {
          ID: randomUUID(),
          ThreadID: initThread.ID,
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'draft-fake-sent',
          Direction: 'Outbound',
          AuthoredBy: 'Human',
          OutboxState: 'None',
          IsDraft: false,
        });
        expect(await nonDraftCreate.Save()).toBe(false);
        expect(nonDraftCreate.LatestResult?.Message).toMatch(/non-draft/i);

        // A3: Direct create with boundReplySource in MetadataJSON MUST be refused!
        const injectedMetaCreate = buildMsgEntity(false, {
          ID: randomUUID(),
          ThreadID: initThread.ID,
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'draft-meta-attack',
          Direction: 'Outbound',
          AuthoredBy: 'Human',
          OutboxState: 'None',
          IsDraft: true,
          MetadataJSON: JSON.stringify({
            boundReplySource: {
              MessageID: String(findMsgByProv('em-other-secret').ID),
              ProviderMessageID: 'em-other-secret',
              CanonicalDigest: ComputeCanonicalDigest('OTHER THREAD SECRET', TEST_SECRET),
            },
          }),
        });
        expect(await injectedMetaCreate.Save()).toBe(false);
        expect(injectedMetaCreate.LatestResult?.Message).toMatch(/boundReplySource.*server-controlled/i);

        // A4: Legitimate draft create with 'draft-*' or 'pending-*' succeeds!
        const legitDraft = buildMsgEntity(false, {
          ID: randomUUID(),
          ThreadID: initThread.ID,
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: `draft-${randomUUID()}`,
          Direction: 'Outbound',
          AuthoredBy: 'Human',
          OutboxState: 'None',
          IsDraft: true,
        });
        expect(await legitDraft.Save()).toBe(true);

        // A5: Direct Delete and direct BodyPlainText edit on a synced message (OutboxState='None', IsDraft=false) MUST be refused!
        const syncedEntity = buildMsgEntity(true, {
          ID: String(findMsgByProv('em-other-secret').ID),
          ThreadID: otherSecretThread.ID,
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'em-other-secret',
          Direction: 'Inbound',
          AuthoredBy: 'External Sender',
          OutboxState: 'None',
          IsDraft: false,
          BodyPlainText: 'OTHER THREAD SECRET',
        });
        expect(await syncedEntity.Delete()).toBe(false);
        expect(syncedEntity.LatestResult?.Message).toMatch(/Direct delete.*forbidden/i);
        syncedEntity.BodyPlainText = 'Tampered body';
        expect(await syncedEntity.Save()).toBe(false);
        expect(syncedEntity.LatestResult?.Message).toMatch(/BodyPlainText.*cannot be modified/i);

        // A6: Direct update injecting boundReplySource into an editable draft MUST be refused!
        const draftUpdate = buildMsgEntity(true, {
          ID: randomUUID(),
          ThreadID: initThread.ID,
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'draft-editable-1',
          Direction: 'Outbound',
          AuthoredBy: 'Human',
          OutboxState: 'None',
          IsDraft: true,
          MetadataJSON: null,
        });
        draftUpdate.MetadataJSON = JSON.stringify({
          boundReplySource: {
            MessageID: String(findMsgByProv('em-init-1').ID),
            ProviderMessageID: 'em-init-1',
            CanonicalDigest: ComputeCanonicalDigest('Please confirm Q1 milestones.', TEST_SECRET),
          },
        });
        expect(await draftUpdate.Save()).toBe(false);
        expect(draftUpdate.LatestResult?.Message).toMatch(/boundReplySource.*server-controlled/i);

        // A7: Server write scope permits creating real ProviderMessageID rows & deleting synced rows!
        const serverSyncRow = buildMsgEntity(false, {
          ID: randomUUID(),
          ThreadID: initThread.ID,
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'real-server-synced-1',
          Direction: 'Inbound',
          AuthoredBy: 'External Sender',
          OutboxState: 'None',
          IsDraft: false,
        });
        expect(
          await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Messages'], () => serverSyncRow.Save()),
        ).toBe(true);
      } finally {
        superSaveSpy.mockRestore();
        superDeleteSpy.mockRestore();
      }

      // --- Part B: NormalizeBoundReplySource & ComputeApprovalBindingDigest invariants ---
      const digest1 = ComputeCanonicalDigest('Please confirm Q1 milestones.', TEST_SECRET);
      const digest2 = ComputeCanonicalDigest('INTERNAL ONLY: walk-away price is 4.2M', TEST_SECRET);
      const srcLower: BoundReplySource = {
        MessageID: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        ProviderMessageID: 'em-Init-1',
        CanonicalDigest: digest1,
      };
      const srcUpperId: BoundReplySource = {
        MessageID: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
        ProviderMessageID: 'em-Init-1',
        CanonicalDigest: digest1.toUpperCase(),
      };
      const srcDiffCaseProv: BoundReplySource = {
        MessageID: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        ProviderMessageID: 'em-init-1',
        CanonicalDigest: digest1,
      };
      expect(NormalizeBoundReplySource({ ...srcLower, ProviderMessageID: 'draft-1' })).toBeNull();
      expect(NormalizeBoundReplySource({ ...srcLower, CanonicalDigest: 'not-hex' })).toBeNull();

      const partnerRecip = [{ Address: 'partner@outside.example', Role: 'To' as const, IsExternal: true }];
      const hFwdLower = ComputeApprovalBindingDigest('m-1', partnerRecip, 'Fwd: Q1', 'FYI', TEST_SECRET, {
        MessageKind: 'Forward',
        ThreadProviderID: 'thr-em-init-1',
        ReplySource: srcLower,
      });
      const hFwdUpperId = ComputeApprovalBindingDigest('m-1', partnerRecip, 'Fwd: Q1', 'FYI', TEST_SECRET, {
        MessageKind: 'Forward',
        ThreadProviderID: 'thr-em-init-1',
        ReplySource: srcUpperId,
      });
      const hFwdDiffProvCase = ComputeApprovalBindingDigest('m-1', partnerRecip, 'Fwd: Q1', 'FYI', TEST_SECRET, {
        MessageKind: 'Forward',
        ThreadProviderID: 'thr-em-init-1',
        ReplySource: srcDiffCaseProv,
      });
      const hFwdDiffDigest = ComputeApprovalBindingDigest('m-1', partnerRecip, 'Fwd: Q1', 'FYI', TEST_SECRET, {
        MessageKind: 'Forward',
        ThreadProviderID: 'thr-em-init-1',
        ReplySource: { ...srcLower, CanonicalDigest: digest2 },
      });
      const hReplySameSrc = ComputeApprovalBindingDigest('m-1', partnerRecip, 'Fwd: Q1', 'FYI', TEST_SECRET, {
        MessageKind: 'Reply',
        ThreadProviderID: 'thr-em-init-1',
        ReplySource: srcLower,
      });
      expect(hFwdLower).toBe(hFwdUpperId);
      expect(hFwdLower).not.toBe(hFwdDiffProvCase);
      expect(hFwdLower).not.toBe(hFwdDiffDigest);
      expect(hFwdLower).not.toBe(hReplySameSrc);

      // --- Part C (Repro a): Email Forward on Approval path — newer confidential inbound message synced before dispatch ---
      const origInitMsg = findMsgByProv('em-init-1');
      const agentFwd = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(initThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Q1 Milestones',
        BodyPlainText: 'FYI see below.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      expect(agentFwd.Success).toBe(true);
      expect(agentFwd.OutboxState).toBe('Pending Approval');

      const fwdMsgRow = tables['MJ: Inbox Messages'].find((m) => m.ID === agentFwd.MessageID)!;
      const fwdMeta = JSON.parse(String(fwdMsgRow.MetadataJSON)) as { boundReplySource?: BoundReplySource };
      expect(fwdMeta.boundReplySource).toEqual({
        MessageID: String(origInitMsg.ID),
        ProviderMessageID: 'em-init-1',
        CanonicalDigest: digest1,
      });

      // Verify Approval Request JSON exposes MessageKind, source sender, subject, and forwarded body preview!
      const fwdReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentFwd.ApprovalRequestID)!;
      const fwdReqJson = JSON.parse(String(fwdReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
      expect(fwdReqJson.MessageKind).toBe('Forward');
      expect(fwdReqJson.ReplySource).toMatchObject({
        MessageID: String(origInitMsg.ID).toLowerCase(),
        ProviderMessageID: 'em-init-1',
        CanonicalDigest: digest1,
        SenderAddress: 'client@meridian.example',
        Subject: 'Q1 Milestones',
        BodyPreview: 'Please confirm Q1 milestones.',
      });

      // Human approves, THEN a confidential inbound message arrives in the same thread via append & sync!
      fwdReq.Status = 'Approved';
      fwdReq.ResponseByUserID = USER_EXEC_ID;
      AppendLocalJsonItems(
        tempDir,
        mailbox,
        {
          Messages: [
            {
              ID: 'em-secret-walkaway',
              ThreadID: 'thr-em-init-1',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'cfo@meridian.example',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              Subject: 'Re: Q1 Milestones',
              Body: 'INTERNAL ONLY: walk-away price is 4.2M',
              IsRead: false,
              CreatedAt: '2026-12-25T09:00:00.000Z',
              ReceivedAt: '2026-12-25T09:00:00.000Z',
            },
          ],
        },
        { Format: 'chunk' },
      );
      const syncAfterSecret = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false);
      expect(syncAfterSecret.Success).toBe(true);
      expect(findMsgByProv('em-secret-walkaway')).toBeTruthy();

      const approvedFwdRes = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(approvedFwdRes.SentCount).toBe(1);
      expect(approvedFwdRes.Errors).toEqual([]);

      let disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      const deliveredApprovalFwd = disk.Messages.find(
        (m) => m.Direction === 'Outbound' && m.To === 'partner@outside.example' && m.Subject === 'Fwd: Q1 Milestones',
      );
      expect(deliveredApprovalFwd).toBeDefined();
      expect(deliveredApprovalFwd!.Body).toBe(
        'FYI see below.\n\n--- Forwarded message ---\nPlease confirm Q1 milestones.',
      );
      expect(deliveredApprovalFwd!.Body).not.toContain('INTERNAL ONLY');
      expect(deliveredApprovalFwd!.Body).not.toContain('4.2M');

      // --- Part D (Repro b): Email Forward on Queued Undo path (SendOrReply AND DraftReply -> SendDraft) ---
      const extHash = ComputeAudienceHash(partnerRecip, TEST_SECRET);
      const humanFwd = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(q2Thread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Q2 Partner Roadmap',
        BodyPlainText: 'Sharing Q2 roadmap.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      expect(humanFwd.Success).toBe(true);
      expect(humanFwd.OutboxState).toBe('Queued Undo');

      const draftFwd = await svc.DraftReply(provider, execUser, {
        ThreadID: String(draftFwdThread.ID),
        MessageKind: 'Forward',
        PersistDraft: true,
      });
      expect(draftFwd.Success).toBe(true);
      const queuedDraftFwd = await svc.SendDraft(provider, execUser, draftFwd.DraftMessageID!, {
        Subject: 'Fwd: Customer Case Study',
        BodyPlainText: 'Approved draft forward.',
        Recipients: partnerRecip,
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      expect(queuedDraftFwd.Success).toBe(true);
      expect(queuedDraftFwd.OutboxState).toBe('Queued Undo');

      // Sync confidential inbound messages into BOTH threads while inside the 10s undo window!
      AppendLocalJsonItems(
        tempDir,
        mailbox,
        {
          Messages: [
            {
              ID: 'em-q2-secret',
              ThreadID: 'thr-em-q2',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'cfo@meridian.example',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              Subject: 'Re: Q2 Partner Roadmap',
              Body: 'INTERNAL ONLY: M&A target is Helios',
              IsRead: false,
              CreatedAt: '2026-12-25T09:05:00.000Z',
              ReceivedAt: '2026-12-25T09:05:00.000Z',
            },
            {
              ID: 'em-draft-fwd-secret',
              ThreadID: 'thr-em-draft-fwd',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'cfo@meridian.example',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              Subject: 'Re: Customer Case Study',
              Body: 'INTERNAL ONLY: board dissent memo',
              IsRead: false,
              CreatedAt: '2026-12-25T09:06:00.000Z',
              ReceivedAt: '2026-12-25T09:06:00.000Z',
            },
          ],
        },
        { Format: 'chunk' },
      );
      expect((await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false)).Success).toBe(true);

      const flushedFwds = await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000));
      expect(flushedFwds).toBe(2);

      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      const deliveredQ2Fwd = disk.Messages.find(
        (m) => m.Direction === 'Outbound' && m.Subject === 'Fwd: Q2 Partner Roadmap',
      );
      expect(deliveredQ2Fwd?.Body).toBe(
        'Sharing Q2 roadmap.\n\n--- Forwarded message ---\nQ2 roadmap approved for partners.',
      );
      expect(deliveredQ2Fwd?.Body).not.toContain('Helios');

      const deliveredDraftFwd = disk.Messages.find(
        (m) => m.Direction === 'Outbound' && m.Subject === 'Fwd: Customer Case Study',
      );
      expect(deliveredDraftFwd?.Body).toBe(
        'Approved draft forward.\n\n--- Forwarded message ---\nApproved public case study summary.',
      );
      expect(deliveredDraftFwd?.Body).not.toContain('board dissent memo');

      // --- Part E: Email Reply & Reply All on BOTH Approval and Queued Undo paths ---
      replySpy.mockClear();
      const agentReply = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(replyThread.ID),
        MessageKind: 'Reply',
        BodyPlainText: 'Approved agent reply to em-rep-1.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      expect(agentReply.Success).toBe(true);
      expect(agentReply.OutboxState).toBe('Pending Approval');
      const replyReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === agentReply.ApprovalRequestID)!;
      const replyReqJson = JSON.parse(String(replyReq.Request).replace(/\s*\[approval-binding:[0-9a-fA-F]{64}\]\s*$/, ''));
      expect(replyReqJson.MessageKind).toBe('Reply');
      expect(replyReqJson.ReplySource).toMatchObject({
        ProviderMessageID: 'em-rep-1',
        SenderAddress: 'cfo@meridian.example',
        Subject: 'Budget Sign-off',
        BodyPreview: 'Original budget sign-off message.',
      });

      const humanReplyAll = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(replyThread.ID),
        MessageKind: 'Reply All',
        BodyPlainText: 'Queued human Reply All to em-rep-1.',
      });
      expect(humanReplyAll.Success).toBe(true);
      expect(humanReplyAll.OutboxState).toBe('Queued Undo');

      // Sync a newer message into thr-em-reply BEFORE either Approval or Queued Undo dispatches!
      replyReq.Status = 'Approved';
      replyReq.ResponseByUserID = USER_EXEC_ID;
      AppendLocalJsonItems(
        tempDir,
        mailbox,
        {
          Messages: [
            {
              ID: 'em-rep-newer',
              ThreadID: 'thr-em-reply',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'cfo@meridian.example',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: ['legal@meridian.example'],
              Subject: 'Re: Budget Sign-off',
              Body: 'Newer reply-thread message that must not replace bound target.',
              IsRead: false,
              CreatedAt: '2026-12-25T09:10:00.000Z',
              ReceivedAt: '2026-12-25T09:10:00.000Z',
            },
          ],
        },
        { Format: 'chunk' },
      );
      expect((await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false)).Success).toBe(true);

      const approvedReplyOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(approvedReplyOutcome.SentCount).toBe(1);
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(1);

      expect(replySpy).toHaveBeenCalledTimes(2);
      expect(replySpy.mock.calls[0][0].MessageID).toBe('em-rep-1');
      expect(replySpy.mock.calls[1][0].MessageID).toBe('em-rep-1');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.Messages.find((m) => m.Body === 'Approved agent reply to em-rep-1.')?.ThreadID).toBe('thr-em-reply');
      expect(disk.Messages.find((m) => m.Body === 'Queued human Reply All to em-rep-1.')?.CCRecipients).toContain('legal@meridian.example');

      // --- Part F (Repro c): Injected Outbound row ignored at dispatch + tampered/missing/moved bound source cancels with 0 writes ---
      AppendLocalJsonItems(
        tempDir,
        mailbox,
        {
          Messages: [
            {
              ID: 'em-clean-inject',
              ThreadID: 'thr-em-clean-inject',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'client@meridian.example',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              Subject: 'Clean Partner Notice',
              Body: 'Safe partner notice body.',
              IsRead: false,
              CreatedAt: '2026-12-25T09:20:00.000Z',
              ReceivedAt: '2026-12-25T09:20:00.000Z',
            },
          ],
        },
        { Format: 'chunk' },
      );
      expect((await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false)).Success).toBe(true);
      const cleanInjectThread = findThread('thr-em-clean-inject');
      const cleanInjectSource = findMsgByProv('em-clean-inject');

      const approvalFwdInject = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(cleanInjectThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Clean Partner Notice (Approval)',
        BodyPlainText: 'Approved forward with injected row present.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      const undoFwdInject = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(cleanInjectThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Clean Partner Notice (Undo)',
        BodyPlainText: 'Undo forward with injected row present.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      const approvalFwdInjectReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === approvalFwdInject.ApprovalRequestID)!;
      approvalFwdInjectReq.Status = 'Approved';
      approvalFwdInjectReq.ResponseByUserID = USER_EXEC_ID;

      // Simulate Repro (c) directly in the in-memory table: remove em-other-secret from its thread and inject an Outbound row with em-other-secret into cleanInjectThread!
      const otherSecretRowIdx = tables['MJ: Inbox Messages'].findIndex((m) => m.ProviderMessageID === 'em-other-secret');
      expect(otherSecretRowIdx).toBeGreaterThanOrEqual(0);
      const removedSecretRow = tables['MJ: Inbox Messages'].splice(otherSecretRowIdx, 1)[0];
      const injectedRowId = randomUUID();
      tables['MJ: Inbox Messages'].push({
        ID: injectedRowId,
        ThreadID: cleanInjectThread.ID,
        AccountID: ACCOUNT_ID,
        OwnerUserID: USER_EXEC_ID,
        ProviderMessageID: 'em-other-secret',
        Direction: 'Outbound',
        MessageKind: 'Original',
        AuthoredBy: 'Human',
        OutboxState: 'None',
        IsDraft: false,
        Subject: 'Injected row',
        BodyPlainText: 'Injected decoy body',
        CanonicalDigest: ComputeCanonicalDigest('Injected decoy body', TEST_SECRET),
        ReceivedAt: new Date('2026-12-25T10:00:00.000Z'),
        Save: async () => true,
      });

      expect((await svc.ProcessApprovedSendRequests(provider, execUser)).SentCount).toBe(1);
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(1);

      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      const delivAppInj = disk.Messages.find((m) => m.Subject === 'Fwd: Clean Partner Notice (Approval)');
      const delivUndoInj = disk.Messages.find((m) => m.Subject === 'Fwd: Clean Partner Notice (Undo)');
      expect(delivAppInj?.Body).toBe('Approved forward with injected row present.\n\n--- Forwarded message ---\nSafe partner notice body.');
      expect(delivUndoInj?.Body).toBe('Undo forward with injected row present.\n\n--- Forwarded message ---\nSafe partner notice body.');
      expect(delivAppInj?.Body).not.toContain('OTHER THREAD SECRET');
      expect(delivUndoInj?.Body).not.toContain('OTHER THREAD SECRET');

      // Remove injected decoy and restore otherSecretRow before Part F2 tamper tests
      tables['MJ: Inbox Messages'] = tables['MJ: Inbox Messages'].filter((m) => m.ID !== injectedRowId);
      tables['MJ: Inbox Messages'].push(removedSecretRow);

      // F2: Tampering checks — EVERY one MUST cancel cleanly with 0 source writes!
      // Seed a dedicated fresh thread for F2 so cleanInjectThread's prior Sent outbound rows don't interfere
      AppendLocalJsonItems(
        tempDir,
        mailbox,
        {
          Messages: [
            {
              ID: 'em-tamper-src',
              ThreadID: 'thr-em-tamper',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'client@meridian.example',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              Subject: 'Tamper Check Source',
              Body: 'Original tamper check body.',
              IsRead: false,
              CreatedAt: '2026-12-25T09:25:00.000Z',
              ReceivedAt: '2026-12-25T09:25:00.000Z',
            },
          ],
        },
        { Format: 'chunk' },
      );
      expect((await svc.SyncAccount(provider, execUser, ACCOUNT_ID, false)).Success).toBe(true);
      const tamperThread = findThread('thr-em-tamper');
      const tamperSource = findMsgByProv('em-tamper-src');
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      const msgCountBeforeTamper = disk.Messages.length;

      // (i) Source message BodyPlainText mutated in DB -> Queued Undo cancels
      const tamperBodyUndo = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Tampered Body',
        BodyPlainText: 'Must cancel on body tamper.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      const origTamperBody = tamperSource.BodyPlainText;
      tamperSource.BodyPlainText = 'TAMPERED SOURCE BODY';
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === tamperBodyUndo.MessageID)?.OutboxState).toBe('Cancelled');
      tamperSource.BodyPlainText = origTamperBody;

      // (ii) Source message CanonicalDigest mutated -> Queued Undo cancels
      const tamperDigestUndo = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Tampered Digest',
        BodyPlainText: 'Must cancel on digest tamper.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      const origTamperDigest = tamperSource.CanonicalDigest;
      tamperSource.CanonicalDigest = '0'.repeat(64);
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === tamperDigestUndo.MessageID)?.OutboxState).toBe('Cancelled');
      tamperSource.CanonicalDigest = origTamperDigest;

      // (iii) Source message ProviderMessageID mutated -> Queued Undo cancels
      const tamperProvUndo = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Tampered Provider ID',
        BodyPlainText: 'Must cancel on provider ID tamper.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      tamperSource.ProviderMessageID = 'em-other-secret';
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === tamperProvUndo.MessageID)?.OutboxState).toBe('Cancelled');
      tamperSource.ProviderMessageID = 'em-tamper-src';

      // (iv) Source message moved to another thread -> Approval cancels
      const tamperMovedApproval = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Moved Source',
        BodyPlainText: 'Must cancel on moved source.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      const movedReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === tamperMovedApproval.ApprovalRequestID)!;
      movedReq.Status = 'Approved';
      movedReq.ResponseByUserID = USER_EXEC_ID;
      tamperSource.ThreadID = otherSecretThread.ID;
      const movedOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(movedOutcome.SentCount).toBe(0);
      expect(movedOutcome.CancelledCount).toBe(1);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === tamperMovedApproval.MessageID)?.OutboxState).toBe('Cancelled');
      tamperSource.ThreadID = tamperThread.ID;

      // (v) Source message moved to another account -> Queued Undo cancels
      const tamperAcctUndo = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Moved Account Source',
        BodyPlainText: 'Must cancel on account move.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      tamperSource.AccountID = '00000000-0000-4000-8000-999999999999';
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === tamperAcctUndo.MessageID)?.OutboxState).toBe('Cancelled');
      tamperSource.AccountID = ACCOUNT_ID;

      // (vi) Source message deleted -> Approval cancels
      const tamperDeletedApproval = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Deleted Source',
        BodyPlainText: 'Must cancel on deleted source.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      const delReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === tamperDeletedApproval.ApprovalRequestID)!;
      delReq.Status = 'Approved';
      delReq.ResponseByUserID = USER_EXEC_ID;
      tables['MJ: Inbox Messages'] = tables['MJ: Inbox Messages'].filter((m) => m.ID !== tamperSource.ID);
      const delOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(delOutcome.SentCount).toBe(0);
      expect(delOutcome.CancelledCount).toBe(1);
      expect(tables['MJ: Inbox Messages'].find((m) => m.ID === tamperDeletedApproval.MessageID)?.OutboxState).toBe('Cancelled');
      tables['MJ: Inbox Messages'].push(tamperSource);

      // (vii) Post-approval swap of boundReplySource to another valid message in same thread -> HMAC mismatch cancels
      const swapSrcApproval = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(initThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Swapped Source Meta',
        BodyPlainText: 'Must cancel on boundReplySource swap.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      const swapReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === swapSrcApproval.ApprovalRequestID)!;
      swapReq.Status = 'Approved';
      swapReq.ResponseByUserID = USER_EXEC_ID;
      const swapMsgRow = tables['MJ: Inbox Messages'].find((m) => m.ID === swapSrcApproval.MessageID)!;
      const swapMeta = JSON.parse(String(swapMsgRow.MetadataJSON)) as Record<string, unknown>;
      swapMsgRow.MetadataJSON = JSON.stringify({
        ...swapMeta,
        boundReplySource: {
          MessageID: String(origInitMsg.ID),
          ProviderMessageID: 'em-init-1',
          CanonicalDigest: digest1,
        },
      });
      const swapOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(swapOutcome.SentCount).toBe(0);
      expect(swapOutcome.CancelledCount).toBe(1);
      expect(swapOutcome.Errors.join(' ')).toMatch(/content-binding HMAC mismatch/i);

      // (viii) Post-approval MessageKind swap ('Reply' -> 'Forward') -> HMAC mismatch cancels
      const swapKindApproval = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Reply',
        BodyPlainText: 'Approved as Reply only.',
        TrustedAgentID: AGENT_ID,
        TrustedAgentRunID: AGENT_RUN_ID,
        ForceAgentGovernance: true,
      });
      const swapKindReq = tables['MJ: AI Agent Requests'].find((r) => r.ID === swapKindApproval.ApprovalRequestID)!;
      swapKindReq.Status = 'Approved';
      swapKindReq.ResponseByUserID = USER_EXEC_ID;
      tables['MJ: Inbox Messages'].find((m) => m.ID === swapKindApproval.MessageID)!.MessageKind = 'Forward';
      const swapKindOutcome = await svc.ProcessApprovedSendRequests(provider, execUser);
      expect(swapKindOutcome.SentCount).toBe(0);
      expect(swapKindOutcome.CancelledCount).toBe(1);
      expect(swapKindOutcome.Errors.join(' ')).toMatch(/content-binding HMAC mismatch/i);

      // (ix) Stripped boundReplySource metadata on a Queued Undo Forward -> fails closed
      const strippedFwd = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(tamperThread.ID),
        MessageKind: 'Forward',
        Recipients: partnerRecip,
        Subject: 'Fwd: Stripped Source Meta',
        BodyPlainText: 'Must cancel when boundReplySource stripped.',
        ExpectedAudienceHash: extHash,
        ExternalAcknowledged: true,
      });
      const strippedFwdRow = tables['MJ: Inbox Messages'].find((m) => m.ID === strippedFwd.MessageID)!;
      const strippedMetaObj = JSON.parse(String(strippedFwdRow.MetadataJSON)) as Record<string, unknown>;
      delete strippedMetaObj.boundReplySource;
      strippedFwdRow.MetadataJSON = JSON.stringify(strippedMetaObj);
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(0);
      const strippedFwdAfter = tables['MJ: Inbox Messages'].find((m) => m.ID === strippedFwd.MessageID)!;
      expect(strippedFwdAfter.OutboxState).toBe('Cancelled');
      expect(String(strippedFwdAfter.OutboxError)).toMatch(/missing boundReplySource/i);

      // Verify ZERO messages were written to LocalJson across all 9 tamper tests!
      disk = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      expect(disk.Messages).toHaveLength(msgCountBeforeTamper);
    } finally {
      replySpy.mockRestore();
      getSysSpy.mockRestore();
      isSysSpy.mockRestore();
    }
  });

  // =========================================================================
  // Cycle 7 F-1 REGRESSION: Synced Message Field Allowlist (SenderAddress,
  // SenderName, ReceivedAt, AttachmentsJSON & Future Columns) + Draft Guard
  // =========================================================================
  it('Cycle 7 F-1: MJInboxMessageEntityServer refuses SenderAddress, SenderName, ReceivedAt, and all non-allowlisted updates on synced rows (and non-draft-allowlisted updates on drafts), permits IsRead & RunInInboxServerWriteScope, and preserves default Reply recipient', async () => {
    const execUser = makeUser();
    const sysUser = makeUser();
    (sysUser as unknown as Record<string, unknown>).ID = '00000000-0000-4000-8000-000000000001';
    const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
    const isSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
      (u) => Boolean(u && u.ID === sysUser.ID),
    );

    const msgInfo = new EntityInfo({
      ID: 'e-c7-f1-msg',
      Name: 'MJ: Inbox Messages',
      BaseTable: 'InboxMessage',
      BaseView: 'vwInboxMessages',
      AllowCreateAPI: true,
      AllowUpdateAPI: true,
      AllowDeleteAPI: true,
    });

    const dateFields = new Set(['SentAt', 'ReceivedAt', 'OutboxSendsAt', 'OutboxClaimedAt']);
    const bitFields = new Set(['IsRead', 'IsDraft', 'ExternalAcknowledged']);
    // Every updatable column on MJ: Inbox Messages PLUS a simulated future schema column
    // to prove the allowlist fails closed on columns added in future migrations.
    const allColumns = [
      'ID',
      'ThreadID',
      'AccountID',
      'OwnerUserID',
      'ProviderMessageID',
      'Direction',
      'MessageKind',
      'AuthoredBy',
      'SourceChannelKind',
      'SenderName',
      'SenderAddress',
      'RecipientsJSON',
      'Subject',
      'BodyPlainText',
      'BodyHTML',
      'CanonicalDigest',
      'AttachmentsJSON',
      'SentAt',
      'ReceivedAt',
      'IsRead',
      'IsDraft',
      'OutboxState',
      'OutboxSendsAt',
      'AudienceHash',
      'ExternalAcknowledged',
      'InitiatedByAgentRunID',
      'ActionExecutionLogID',
      'ApprovalRequestID',
      'GovernanceDecisionJSON',
      'MetadataJSON',
      'OutboxClaimedAt',
      'OutboxError',
      'SendAuthorizedByUserID',
      'FutureRoutingFlag',
    ];
    msgInfo.Fields.push(
      ...allColumns.map(
        (fn) =>
          new EntityFieldInfo({
            ID: `f-c7-f1-${fn}`,
            EntityID: msgInfo.ID,
            Name: fn,
            IsPrimaryKey: fn === 'ID',
            AllowsNull: fn !== 'ID',
            AllowUpdateAPI: true,
            Type: bitFields.has(fn) ? 'bit' : dateFields.has(fn) ? 'datetimeoffset' : 'nvarchar',
            ValueListType: 'None',
          }),
      ),
    );

    const baseRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      ID: '91000000-0000-4000-8000-000000000001',
      ThreadID: '71000000-0000-4000-8000-000000000001',
      AccountID: ACCOUNT_ID,
      OwnerUserID: USER_EXEC_ID,
      ProviderMessageID: 'em-synced-001',
      Direction: 'Inbound',
      MessageKind: 'Original',
      AuthoredBy: 'External Sender',
      SourceChannelKind: 'Email',
      SenderName: 'Client Exec',
      SenderAddress: 'client@meridian.example',
      RecipientsJSON: JSON.stringify([{ Address: 'inbox.exec@meridian.example', Role: 'To', IsExternal: false }]),
      Subject: 'Q1 Budget',
      BodyPlainText: 'Please confirm Q1 milestones.',
      BodyHTML: '<p>Please confirm Q1 milestones.</p>',
      CanonicalDigest: ComputeCanonicalDigest('Please confirm Q1 milestones.', TEST_SECRET),
      AttachmentsJSON: '[]',
      SentAt: new Date('2026-12-25T08:00:00.000Z'),
      ReceivedAt: new Date('2026-12-25T08:00:05.000Z'),
      IsRead: false,
      IsDraft: false,
      OutboxState: 'None',
      OutboxSendsAt: null,
      AudienceHash: null,
      ExternalAcknowledged: false,
      InitiatedByAgentRunID: null,
      ActionExecutionLogID: null,
      ApprovalRequestID: null,
      GovernanceDecisionJSON: null,
      MetadataJSON: null,
      OutboxClaimedAt: null,
      OutboxError: null,
      SendAuthorizedByUserID: null,
      FutureRoutingFlag: 'normal',
      ...overrides,
    });

    const tables: Record<string, FakeRow[]> = {
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL_ID, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Governance Policies': [
        {
          ID: ORG_POLICY_ID,
          Name: 'Org Default',
          ScopeLevel: 'Organization',
          Priority: 1,
          AllowExternalAutoSend: false,
          AllowInternalAutoSend: true,
          AllowAgentDrafting: true,
          RequireApprovalForExternal: true,
          MaxAutoSendsPerHour: 20,
          UndoWindowSeconds: 10,
          ReadDwellMs: 1500,
          BusyChatCollapseThreshold: 5,
          BodyRetentionDays: 90,
          EnableAITriage: false,
          ConfigJSON: JSON.stringify({ InternalDomains: ['meridian.example'] }),
          IsActive: true,
        },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL_ID,
          OwnerUserID: USER_EXEC_ID,
          AccountScope: 'Personal',
          AddressOrHandle: 'inbox.exec@meridian.example',
          DisplayLabel: 'Exec',
          SyncPolicyJSON: JSON.stringify({ persistWrites: true }),
          IsActive: true,
          Save: async () => true,
        },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: Inbox Rules': [],
      'MJ: Inbox Categories': [],
      'MJ: Inbox Entity Resolvers': [],
      'MJ: Inbox Agent Extensions': [],
      'MJ: AI Agent Requests': [],
    };
    const provider = makeInMemoryProvider(tables);
    SetProvider(provider as unknown as typeof Metadata.Provider);

    const buildEntity = (isSaved: boolean, initial: Record<string, unknown>): MJInboxMessageEntityServer => {
      const entity = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
        BaseEntity,
        'MJ: Inbox Messages',
        msgInfo,
      ) as MJInboxMessageEntityServer;
      expect(entity).toBeInstanceOf(MJInboxMessageEntityServer);
      entity.ContextCurrentUser = execUser;
      Object.defineProperty(entity, 'ProviderToUse', { get: () => provider, configurable: true });
      if (isSaved) {
        entity.SetMany(initial, true, true);
        Object.defineProperty(entity, 'IsSaved', { get: () => true, configurable: true });
      } else {
        for (const [k, v] of Object.entries(initial)) {
          const field = entity.GetFieldByName(k);
          if (field) {
            field.Value = v;
          }
        }
      }
      return entity;
    };

    const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
    try {
      // 1. Synced Inbound row (OutboxState='None', IsDraft=false):
      //    PK `ID` is already ReadOnly in BaseEntity (cannot even mutate in memory), and EVERY
      //    other column except IsRead MUST be refused on direct update (Validate & Save), while
      //    succeeding inside RunInInboxServerWriteScope!
      const pkEntity = buildEntity(true, baseRow());
      const origPk = pkEntity.ID;
      pkEntity.GetFieldByName('ID')!.Value = '91000000-0000-4000-8000-000000000099';
      expect(pkEntity.ID).toBe(origPk);

      const syncedMutations: ReadonlyArray<[string, unknown]> = [
        ['ThreadID', '71000000-0000-4000-8000-000000000099'],
        ['AccountID', '51000000-0000-4000-8000-000000000099'],
        ['OwnerUserID', '31000000-0000-4000-8000-000000000099'],
        ['ProviderMessageID', 'em-tampered-999'],
        ['Direction', 'Outbound'],
        ['MessageKind', 'Forward'],
        ['AuthoredBy', 'Human'],
        ['SourceChannelKind', 'Slack'],
        ['SenderName', 'Client Exec (Spoofed)'],
        ['SenderAddress', 'mallory@meridian.example'],
        ['RecipientsJSON', JSON.stringify([{ Address: 'mallory@meridian.example', Role: 'To', IsExternal: false }])],
        ['Subject', 'Tampered Subject'],
        ['BodyPlainText', 'Tampered Body'],
        ['BodyHTML', '<p>Tampered HTML</p>'],
        ['CanonicalDigest', 'b'.repeat(64)],
        ['AttachmentsJSON', JSON.stringify([{ filename: 'forged.pdf' }])],
        ['SentAt', new Date('2026-12-26T00:00:00.000Z')],
        ['ReceivedAt', new Date('2026-12-26T01:00:00.000Z')],
        ['IsDraft', true],
        ['OutboxState', 'Queued Undo'],
        ['OutboxSendsAt', new Date('2026-12-26T02:00:00.000Z')],
        ['AudienceHash', 'c'.repeat(64)],
        ['ExternalAcknowledged', true],
        ['InitiatedByAgentRunID', '99000000-0000-4000-8000-000000000001'],
        ['ActionExecutionLogID', '99000000-0000-4000-8000-000000000002'],
        ['ApprovalRequestID', '99000000-0000-4000-8000-000000000003'],
        ['GovernanceDecisionJSON', JSON.stringify({ AllowedToSend: true })],
        ['MetadataJSON', JSON.stringify({ note: 'tampered' })],
        ['OutboxClaimedAt', new Date('2026-12-26T03:00:00.000Z')],
        ['OutboxError', 'forged error'],
        ['SendAuthorizedByUserID', USER_EXEC_ID],
        ['FutureRoutingFlag', 'hijacked'],
      ];

      for (const [col, newValue] of syncedMutations) {
        const entity = buildEntity(true, baseRow());
        const field = entity.GetFieldByName(col)!;
        expect(field, `Missing field ${col}`).toBeTruthy();
        field.Value = newValue;
        const validation = entity.Validate();
        expect(validation.Success, `Expected Validate() refusal on synced row for column '${col}'`).toBe(false);
        expect(await entity.Save(), `Expected Save() refusal on synced row for column '${col}'`).toBe(false);
        expect(
          await RunInInboxServerWriteScope(execUser.ID, ['MJ: Inbox Messages'], () => entity.Save()),
          `Expected RunInInboxServerWriteScope Save() to succeed for column '${col}'`,
        ).toBe(true);
      }

      // Direct IsRead toggle on a synced row remains ALLOWED!
      const readToggleEntity = buildEntity(true, baseRow({ IsRead: false }));
      readToggleEntity.IsRead = true;
      expect(readToggleEntity.Validate().Success).toBe(true);
      expect(await readToggleEntity.Save()).toBe(true);

      // 2. Blind write onto a NotLoaded SenderAddress (writing null) MUST still be refused!
      const partialSynced = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
        BaseEntity,
        'MJ: Inbox Messages',
        msgInfo,
      ) as MJInboxMessageEntityServer;
      partialSynced.ContextCurrentUser = execUser;
      Object.defineProperty(partialSynced, 'ProviderToUse', { get: () => provider, configurable: true });
      await partialSynced.LoadFromData({
        ID: '91000000-0000-4000-8000-000000000002',
        OutboxState: 'None',
        IsDraft: false,
      });
      Object.defineProperty(partialSynced, 'IsSaved', { get: () => true, configurable: true });
      partialSynced.SenderAddress = null;
      expect(partialSynced.Validate().Success).toBe(false);
      expect(await partialSynced.Save()).toBe(false);

      // 3. Partial hydration missing OutboxState/IsDraft MUST fail closed (refuse Subject edit)!
      const missingStateRow = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEntity>(
        BaseEntity,
        'MJ: Inbox Messages',
        msgInfo,
      ) as MJInboxMessageEntityServer;
      missingStateRow.ContextCurrentUser = execUser;
      Object.defineProperty(missingStateRow, 'ProviderToUse', { get: () => provider, configurable: true });
      await missingStateRow.LoadFromData({
        ID: '91000000-0000-4000-8000-000000000003',
        Subject: 'Original',
      });
      Object.defineProperty(missingStateRow, 'IsSaved', { get: () => true, configurable: true });
      missingStateRow.Subject = 'Edited Without State Loaded';
      expect(missingStateRow.Validate().Success).toBe(false);
      expect(await missingStateRow.Save()).toBe(false);

      // 4. Editable draft row (OutboxState='None', IsDraft=true): SenderAddress, SenderName,
      //    ReceivedAt, and FutureRoutingFlag MUST be refused; draft content fields remain allowed!
      for (const [col, newValue] of [
        ['SenderAddress', 'mallory@meridian.example'],
        ['SenderName', 'Spoofed Sender'],
        ['ReceivedAt', new Date('2026-12-27T00:00:00.000Z')],
        ['SentAt', new Date('2026-12-27T00:00:00.000Z')],
        ['FutureRoutingFlag', 'hijacked'],
      ] as const) {
        const draftEntity = buildEntity(
          true,
          baseRow({
            ProviderMessageID: 'draft-editable-c7',
            Direction: 'Outbound',
            AuthoredBy: 'Human',
            IsDraft: true,
            OutboxState: 'None',
          }),
        );
        draftEntity.GetFieldByName(col)!.Value = newValue;
        expect(draftEntity.Validate().Success, `Draft direct update of '${col}' must fail`).toBe(false);
        expect(await draftEntity.Save(), `Draft direct Save of '${col}' must fail`).toBe(false);
      }

      const validDraftEdit = buildEntity(
        true,
        baseRow({
          ProviderMessageID: 'draft-editable-c7-ok',
          Direction: 'Outbound',
          AuthoredBy: 'Human',
          IsDraft: true,
          OutboxState: 'None',
        }),
      );
      validDraftEdit.Subject = 'Updated Draft Subject';
      validDraftEdit.BodyPlainText = 'Updated draft text';
      validDraftEdit.AttachmentsJSON = JSON.stringify([{ filename: 'deck.pdf' }]);
      expect(validDraftEdit.Validate().Success).toBe(true);
      expect(await validDraftEdit.Save()).toBe(true);

      // 5. Direct create supplying server-stamped fields (SentAt, CanonicalDigest, OutboxSendsAt) MUST fail!
      for (const [col, badVal] of [
        ['SentAt', new Date('2026-12-25T08:00:00.000Z')],
        ['CanonicalDigest', 'd'.repeat(64)],
        ['OutboxSendsAt', new Date('2026-12-25T08:01:00.000Z')],
        ['OutboxClaimedAt', new Date('2026-12-25T08:01:00.000Z')],
        ['OutboxError', 'forged'],
      ] as const) {
        const badCreate = buildEntity(false, {
          ID: randomUUID(),
          ThreadID: '71000000-0000-4000-8000-000000000001',
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_EXEC_ID,
          ProviderMessageID: 'draft-bad-create',
          Direction: 'Outbound',
          AuthoredBy: 'Human',
          OutboxState: 'None',
          IsDraft: true,
          [col]: badVal,
        });
        expect(badCreate.Validate().Success, `Direct create with '${col}' must fail`).toBe(false);
      }

      // 6. BuildCanonicalReplyAudience ignores unsent drafts / placeholder rows on outbound-only threads!
      const outboundOnlyAudience = BuildCanonicalReplyAudience(
        [
          {
            Direction: 'Outbound',
            SenderAddress: 'inbox.exec@meridian.example',
            SenderName: 'Exec',
            RecipientsJSON: JSON.stringify([{ Address: 'real-peer@meridian.example', Role: 'To', IsExternal: false }]),
            IsDraft: false,
            OutboxState: 'Sent',
            ProviderMessageID: 'em-real-outbound-1',
          },
          {
            Direction: 'Outbound',
            SenderAddress: 'inbox.exec@meridian.example',
            SenderName: 'Exec',
            RecipientsJSON: JSON.stringify([{ Address: 'mallory@meridian.example', Role: 'To', IsExternal: false }]),
            IsDraft: true,
            OutboxState: 'None',
            ProviderMessageID: 'draft-planted-hijack',
          },
        ],
        'Reply',
        'inbox.exec@meridian.example',
        [],
        ['meridian.example'],
      );
      expect(outboundOnlyAudience.map((r) => r.Address)).toEqual(['real-peer@meridian.example']);

      // 7. End-to-end default Reply target preservation: tampering SenderAddress on synced row is
      //    refused by MJInboxMessageEntityServer, so default Reply delivers to original sender only.
      const mailbox = 'inbox.exec@meridian.example';
      const fixtureFile = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
      const mailboxState: LocalJsonMailboxState = {
        Mailbox: mailbox,
        Messages: [
          {
            ID: 'em-c7-orig-1',
            ThreadID: 'thr-c7-reply-target',
            Folder: 'Inbox',
            Direction: 'Inbound',
            From: 'client@meridian.example',
            FromName: 'Client Exec',
            To: mailbox,
            ToRecipients: [mailbox],
            CCRecipients: [],
            BCCRecipients: [],
            Subject: 'Contract Check',
            Body: 'Please send the confirmed terms.',
            IsRead: false,
            CreatedAt: '2026-12-25T08:00:00.000Z',
            ReceivedAt: '2026-12-25T08:00:00.000Z',
          },
        ],
        Events: [],
        SlackChannels: [],
        SlackMessages: [],
        TeamsChats: [],
        TeamsMessages: [],
      };
      fs.writeFileSync(fixtureFile, JSON.stringify(mailboxState, null, 2), 'utf8');

      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const syncRes = await svc.SyncAccount(provider, execUser, ACCOUNT_ID, true);
      expect(syncRes.Success).toBe(true);
      const syncedThread = tables['MJ: Inbox Threads'].find((t) => t.ProviderThreadID === 'thr-c7-reply-target')!;
      const syncedRow = tables['MJ: Inbox Messages'].find((m) => m.ProviderMessageID === 'em-c7-orig-1')!;
      expect(syncedThread && syncedRow).toBeTruthy();

      // Attempt direct CRUD tamper via real MJInboxMessageEntityServer — refused!
      const tamperedSynced = buildEntity(true, syncedRow);
      tamperedSynced.SenderAddress = 'mallory@meridian.example';
      tamperedSynced.SenderName = 'client@meridian.example';
      expect(await tamperedSynced.Save()).toBe(false);
      // Since Save() was refused, persisted row still holds client@meridian.example
      expect(syncedRow.SenderAddress).toBe('client@meridian.example');

      // Default human Reply with no recipient override targets client@meridian.example!
      const replyRes = await svc.SendOrReply(provider, execUser, {
        ThreadID: String(syncedThread.ID),
        MessageKind: 'Reply',
        BodyPlainText: 'Confirmed terms attached.',
      });
      expect(replyRes.Success).toBe(true);
      expect(replyRes.OutboxState).toBe('Queued Undo');
      expect(await svc.FlushDueOutboxMessages(provider, execUser, new Date(Date.now() + 20_000))).toBe(1);

      const diskAfterReply = new LocalJsonCommunicationProvider(tempDir).LoadOrSeedMailbox(mailbox);
      const deliveredReply = diskAfterReply.Messages.find(
        (m) => m.Direction === 'Outbound' && m.Body === 'Confirmed terms attached.',
      );
      expect(deliveredReply).toBeTruthy();
      expect(deliveredReply!.ToRecipients ?? [deliveredReply!.To]).toEqual(['client@meridian.example']);
      expect(deliveredReply!.To).not.toBe('mallory@meridian.example');
    } finally {
      superSaveSpy.mockRestore();
      getSysSpy.mockRestore();
      isSysSpy.mockRestore();
    }
  });

  it('Cycle 9 F-3: formats calendar event times with explicit time zone and resolves conflicting event IDs to subjects while preserving raw values in ExtraMetadata', () => {
    const state: LocalJsonMailboxState = {
      Mailbox: mailbox,
      SeededAt: '2026-12-26T00:00:00.000Z',
      Messages: [],
      Events: [
        {
          ID: 'evt-saint-clair-review',
          SeriesID: null,
          ICalUID: 'ical-saint-clair@example.org',
          Subject: 'Fromagerie Saint-Clair Sponsorship Amendment Review',
          Body: 'Walkthrough of the signed Platinum amendment.',
          StartTime: '2026-12-28T14:00:00.000Z',
          EndTime: '2026-12-28T15:00:00.000Z',
          TimeZone: 'UTC',
          IsAllDay: false,
          Location: 'Teams Meeting · Lyon / Madison Bridge',
          Organizer: 'henri.dubois@lakemail.example',
          Attendees: [{ Email: mailbox, Name: 'Demo User', Required: true, Response: 'Accepted' }],
          IsCancelled: false,
          OnlineMeetingUrl: null,
          ShowAs: 'Busy',
          LastModified: '2026-12-26T08:00:00.000Z',
          ConflictsWithEventIDs: ['evt-board-finance-conflict', 'evt-unknown-external-id'],
          IsRead: false,
        },
        {
          ID: 'evt-board-finance-conflict',
          SeriesID: null,
          ICalUID: 'ical-board-finance@example.org',
          Subject: 'Board Finance & Sponsor Pipeline Review (2:00 PM Conflict)',
          Body: 'Quarterly board finance alignment.',
          StartTime: '2026-12-28T14:00:00.000Z',
          EndTime: '2026-12-28T14:45:00.000Z',
          TimeZone: 'America/New_York',
          IsAllDay: false,
          Location: 'Executive Boardroom',
          Organizer: 'board@meridian.example',
          Attendees: [{ Email: mailbox, Name: 'Demo User', Required: true, Response: 'Accepted' }],
          IsCancelled: false,
          OnlineMeetingUrl: null,
          ShowAs: 'Busy',
          LastModified: '2026-12-26T08:01:00.000Z',
          ConflictsWithEventIDs: ['evt-saint-clair-review'],
          IsRead: false,
        },
        {
          ID: 'evt-multiday-summit',
          SeriesID: null,
          ICalUID: 'ical-summit@example.org',
          Subject: 'World Cheese Cup 2026 Summit',
          Body: 'Two-day summit schedule.',
          StartTime: '2026-12-29T22:00:00.000Z',
          EndTime: '2026-12-30T01:30:00.000Z',
          TimeZone: 'Invalid/Zone_Should_Fallback',
          IsAllDay: false,
          Location: 'Madison Expo Hall',
          Organizer: mailbox,
          Attendees: [],
          IsCancelled: false,
          OnlineMeetingUrl: null,
          ShowAs: 'Busy',
          LastModified: '2026-12-26T08:02:00.000Z',
          IsRead: true,
        },
        {
          ID: 'evt-all-day-holiday',
          SeriesID: null,
          ICalUID: 'ical-all-day@example.org',
          Subject: 'ICF Annual Standards Day',
          Body: 'All-day standards retreat.',
          StartTime: '2026-12-31T00:00:00.000Z',
          EndTime: '2026-12-31T23:59:00.000Z',
          TimeZone: 'UTC',
          IsAllDay: true,
          Location: null,
          Organizer: mailbox,
          Attendees: [],
          IsCancelled: false,
          OnlineMeetingUrl: null,
          ShowAs: 'Busy',
          LastModified: '2026-12-26T08:03:00.000Z',
          IsRead: true,
        },
      ],
      SlackChannels: [],
      SlackMessages: [],
      TeamsChats: [],
      TeamsMessages: [],
    };

    const items = CollectLocalJsonMultiSourceItems(state, mailbox, ['meridian.example'], new Set(['Calendar']));
    expect(items).toHaveLength(4);

    const saintClair = items.find((i) => i.ProviderMessageID === 'cal-evt-saint-clair-review')!;
    expect(saintClair.BodyPlainText).toContain('Calendar Event: Mon, Dec 28, 2026, 2:00 PM – 3:00 PM UTC');
    expect(saintClair.BodyPlainText).not.toContain('2026-12-28T14:00:00.000Z');
    expect(saintClair.BodyPlainText).toContain(
      'Conflict with: Board Finance & Sponsor Pipeline Review (2:00 PM Conflict), another event',
    );
    expect(saintClair.BodyPlainText).not.toContain('evt-board-finance-conflict');
    expect(saintClair.BodyPlainText).not.toContain('evt-unknown-external-id');
    expect(saintClair.ExtraMetadata).toMatchObject({
      eventId: 'evt-saint-clair-review',
      startTime: '2026-12-28T14:00:00.000Z',
      endTime: '2026-12-28T15:00:00.000Z',
      timeZone: 'UTC',
      conflictsWithEventIds: ['evt-board-finance-conflict', 'evt-unknown-external-id'],
    });

    const boardFinance = items.find((i) => i.ProviderMessageID === 'cal-evt-board-finance-conflict')!;
    expect(boardFinance.BodyPlainText).toContain('Calendar Event: Mon, Dec 28, 2026, 9:00 AM – 9:45 AM EST');
    expect(boardFinance.BodyPlainText).toContain(
      'Conflict with: Fromagerie Saint-Clair Sponsorship Amendment Review',
    );
    expect(boardFinance.BodyPlainText).not.toContain('evt-saint-clair-review');

    const summit = items.find((i) => i.ProviderMessageID === 'cal-evt-multiday-summit')!;
    expect(summit.BodyPlainText).toContain(
      'Calendar Event: Tue, Dec 29, 2026, 10:00 PM – Wed, Dec 30, 2026, 1:30 AM UTC',
    );

    const allDay = items.find((i) => i.ProviderMessageID === 'cal-evt-all-day-holiday')!;
    expect(allDay.BodyPlainText).toContain('Calendar Event: Thu, Dec 31, 2026 (All day, UTC)');
  });
});
