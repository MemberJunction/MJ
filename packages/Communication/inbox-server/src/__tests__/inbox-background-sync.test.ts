import { MJInboxAccountEntityServer } from '../entities/MJInboxAccountEntityServer.server.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DatabaseProviderBase,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJScheduledJobEntity,
  MJScheduledJobRunEntity,
} from '@memberjunction/core-entities';
import { NotificationEngine } from '@memberjunction/notifications';
import {
  InboxBackgroundSyncScheduledJobDriver,
  type DueInboxAccountCandidate,
} from '@memberjunction/scheduling-engine';
import {
  AcquireAccountSyncLease,
  AllowInMemoryAccountSyncLeaseForTestProvider,
  ClaimReauthNotificationDelivery,
  ClearInMemoryReauthNotificationClaim,
  CreateAccountSyncLeaseOwner,
  ForceExpireInMemoryAccountSyncLeaseForTest,
  InboxAccountSyncLeaseLostError,
  MarkReauthNotificationDelivered,
  ReleaseAccountSyncLease,
  RenewAccountSyncLease,
  RunWithAccountSyncLease,
} from '../engine/inbox-account-sync-lease.js';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { GmailOAuthInboxProvider } from '../registries/gmail-channel-provider.js';
import {
  ClassifyInboxSyncFailure,
  ResolveOrgBackgroundSyncPolicy,
  ComputeEffectiveAccountSyncIntervalMinutes,
  ComputeNextBackgroundSyncAt,
  SanitizeInboxSyncErrorMessage,
} from '../engine/inbox-background-sync-policy.js';
import {
  ExtractRetryAfterSecondsFromError,
  InboxChannelError,
  ParseRetryAfterSeconds,
  PersistNormalizedSyncItems,
  TeamsDelegatedChatInboxProvider,
} from '../registries/base-channel-provider.js';
import { InboxService } from '../engine/inbox-service.js';
import { GetInboxBriefingSummaryAction } from '../actions/inbox-actions.js';

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_USER_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const ACCT_A_ID = 'AAAA1111-1111-4111-8111-111111111111';
const ACCT_B_ID = 'BBBB2222-2222-4222-8222-222222222222';

function makeUser(id: string, name: string): UserInfo {
  return { ID: id, Name: name, Email: `${name.toLowerCase()}@example.com`, IsActive: true } as UserInfo;
}

describe('Inbox Scheduled Background Sync — Lease, Backoff, Retry-After & Policy', () => {
  const prevHmacSecret = process.env.INBOX_HMAC_SECRET;
  beforeAll(() => {
    process.env.INBOX_HMAC_SECRET = 'test-inbox-hmac-secret-background-sync';
  });
  afterAll(() => {
    if (prevHmacSecret === undefined) {
      delete process.env.INBOX_HMAC_SECRET;
    } else {
      process.env.INBOX_HMAC_SECRET = prevHmacSecret;
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses RFC 9110 Retry-After delta-seconds and HTTP-date headers cleanly', () => {
    const nowMs = Date.parse('2026-12-30T12:00:00.000Z');
    expect(ParseRetryAfterSeconds('120', nowMs)).toBe(120);
    expect(ParseRetryAfterSeconds('Wed, 30 Dec 2026 12:03:00 GMT', nowMs)).toBe(180);
    expect(ParseRetryAfterSeconds('Wed, 30 Dec 2026 11:59:00 GMT', nowMs)).toBeUndefined();
    expect(ParseRetryAfterSeconds('0', nowMs)).toBeUndefined();
    expect(ParseRetryAfterSeconds('999999', nowMs)).toBe(86400);
    expect(ParseRetryAfterSeconds('not-a-date', nowMs)).toBeUndefined();

    const err = new InboxChannelError('Graph throttled (429)', 'Throttled', 'Unknown', 75);
    expect(ExtractRetryAfterSecondsFromError(err)).toBe(75);
    expect(ExtractRetryAfterSecondsFromError(new Error('HTTP 429 Retry-After: 45'))).toBe(45);
  });

  it('computes jittered success intervals, pauses on reauth, and honors Retry-After floor over exponential backoff', () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    const orgPolicy = { DefaultIntervalMinutes: 5, MinIntervalMinutes: 2, AllowUserOverride: true };

    // Org override clamping
    expect(ComputeEffectiveAccountSyncIntervalMinutes(1, orgPolicy)).toBe(2);
    expect(ComputeEffectiveAccountSyncIntervalMinutes(10, orgPolicy)).toBe(10);
    expect(
      ComputeEffectiveAccountSyncIntervalMinutes(10, { ...orgPolicy, AllowUserOverride: false }),
    ).toBe(5);

    // Success with deterministic 0% jitter (rng=0.5 -> factor 1.0)
    const nextOk = ComputeNextBackgroundSyncAt({
      Outcome: 'success',
      Now: now,
      OrgPolicy: orgPolicy,
      AccountOverrideMinutes: null,
      Tuning: { JitterMaxPercent: 15, Random: () => 0.5 },
    });
    expect(nextOk?.toISOString()).toBe('2026-12-30T12:05:00.000Z');

    // Reauth pauses retries (NULL NextBackgroundSyncAt)
    const nextReauth = ComputeNextBackgroundSyncAt({
      Outcome: 'reauth_required',
      Now: now,
      OrgPolicy: orgPolicy,
      ConsecutiveSyncErrors: 1,
    });
    expect(nextReauth).toBeNull();

    // Exponential backoff: err 1 -> 60s, err 2 -> 120s, err 3 -> 240s (rng=0 -> 0% positive jitter)
    const err1 = ComputeNextBackgroundSyncAt({
      Outcome: 'transient_error',
      Now: now,
      OrgPolicy: orgPolicy,
      ConsecutiveSyncErrors: 1,
      Tuning: { BaseBackoffSeconds: 60, MaxBackoffMinutes: 60, JitterMaxPercent: 15, Random: () => 0 },
    });
    const err3 = ComputeNextBackgroundSyncAt({
      Outcome: 'transient_error',
      Now: now,
      OrgPolicy: orgPolicy,
      ConsecutiveSyncErrors: 3,
      Tuning: { BaseBackoffSeconds: 60, MaxBackoffMinutes: 60, JitterMaxPercent: 15, Random: () => 0 },
    });
    expect(err1?.toISOString()).toBe('2026-12-30T12:02:00.000Z');
    expect(err3?.toISOString()).toBe('2026-12-30T12:08:00.000Z');

    // Retry-After (300s) overrides smaller exponential backoff (60s)
    const throttled = ComputeNextBackgroundSyncAt({
      Outcome: 'throttled',
      Now: now,
      OrgPolicy: orgPolicy,
      ConsecutiveSyncErrors: 1,
      RetryAfterSeconds: 300,
      Tuning: { BaseBackoffSeconds: 60, MaxBackoffMinutes: 60, JitterMaxPercent: 15, Random: () => 0 },
    });
    expect(throttled?.toISOString()).toBe('2026-12-30T12:05:00.000Z');
  });

  it('classifies 401/expired tokens as Reauth Required, 429 as Throttled, and redacts bearer/refresh tokens', () => {
    const reauth = ClassifyInboxSyncFailure(
      new Error('HTTP 401 Unauthorized Bearer secret.jwt.token refresh_token=abc123'),
    );
    expect(reauth.IsReauthRequired).toBe(true);
    expect(reauth.HealthStatus).toBe('Reauth Required');
    expect(reauth.SanitizedMessage).not.toContain('secret.jwt.token');
    expect(reauth.SanitizedMessage).not.toContain('abc123');
    expect(SanitizeInboxSyncErrorMessage('Bearer my-secret-token')).toBe('Bearer [REDACTED]');

    const throttled = ClassifyInboxSyncFailure(
      new InboxChannelError('Rate limit exceeded (HTTP 429)', 'Throttled', 'Unknown', 90),
    );
    expect(throttled.IsThrottled).toBe(true);
    expect(throttled.RetryAfterSeconds).toBe(90);
  });

  it('emits dialect-accurate SQL Server and PostgreSQL guarded lease procedure calls', async () => {
    const userA = makeUser(USER_A_ID, 'Alice');

    const makeFakeDbProvider = (platform: 'sqlserver' | 'postgresql') => {
      const calls: Array<{ sql: string; params: unknown[] }> = [];
      const proto = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
        ExecuteSQL: ReturnType<typeof vi.fn>;
        PlatformKey: string;
        MJCoreSchemaName: string;
        Dialect: { ProcedureCallSyntax: (s: string, p: string, args: string[]) => string };
      };
      Object.defineProperty(proto, 'PlatformKey', { value: platform, configurable: true });
      Object.defineProperty(proto, 'MJCoreSchemaName', { value: '__mj', configurable: true });
      Object.defineProperty(proto, 'Dialect', {
        configurable: true,
        value: {
        ProcedureCallSyntax: (s: string, p: string, args: string[]) =>
          platform === 'postgresql'
            ? `SELECT * FROM ${s}."${p}"(${args.join(', ')})`
            : `EXEC [${s}].[${p}] ${args.join(', ')}`,
        },
      });
      (proto as unknown as { ExecuteSQL: ReturnType<typeof vi.fn> }).ExecuteSQL = vi.fn(async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        if (sql.includes('spInboxAcquireAccountSyncLease')) {
          return [{ Acquired: 1, SyncLeaseOwner: params[1], SyncLeaseExpiresAt: new Date().toISOString() }];
        }
        if (sql.includes('spInboxRenewAccountSyncLease')) {
          return [{ Renewed: 1, SyncLeaseExpiresAt: new Date().toISOString() }];
        }
        return [{ Released: 1 }];
      });
      return { provider: proto, calls };
    };

    const ss = makeFakeDbProvider('sqlserver');
    const acqSs = await AcquireAccountSyncLease(ss.provider, userA, ACCT_A_ID, 'worker-1', 420);
    expect(acqSs.Acquired).toBe(true);
    expect(await RenewAccountSyncLease(ss.provider, userA, ACCT_A_ID, 'worker-1', 420)).toBe(true);
    expect(await ReleaseAccountSyncLease(ss.provider, userA, ACCT_A_ID, 'worker-1')).toBe(true);
    expect(ss.calls.map((c) => c.sql)).toEqual([
      'EXEC [__mj].[spInboxAcquireAccountSyncLease] @AccountID=@p0, @LeaseOwner=@p1, @LeaseDurationSeconds=@p2, @RequireBackgroundDue=@p3',
      'EXEC [__mj].[spInboxRenewAccountSyncLease] @AccountID=@p0, @LeaseOwner=@p1, @LeaseDurationSeconds=@p2',
      'EXEC [__mj].[spInboxReleaseAccountSyncLease] @AccountID=@p0, @LeaseOwner=@p1',
    ]);

    const pg = makeFakeDbProvider('postgresql');
    const acqPg = await AcquireAccountSyncLease(pg.provider, userA, ACCT_A_ID, 'worker-1', 420);
    expect(acqPg.Acquired).toBe(true);
    expect(await RenewAccountSyncLease(pg.provider, userA, ACCT_A_ID, 'worker-1', 420)).toBe(true);
    expect(await ReleaseAccountSyncLease(pg.provider, userA, ACCT_A_ID, 'worker-1')).toBe(true);
    expect(pg.calls.map((c) => c.sql)).toEqual([
      'SELECT * FROM __mj."spInboxAcquireAccountSyncLease"($1, $2, $3, $4)',
      'SELECT * FROM __mj."spInboxRenewAccountSyncLease"($1, $2, $3)',
      'SELECT * FROM __mj."spInboxReleaseAccountSyncLease"($1, $2)',
    ]);
  });

  it('prevents concurrent double-sync and recovers cleanly after simulated crash / expired lease takeover', async () => {
    const fakeProvider = { ProviderType: 'InMemory' } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(fakeProvider);
    const userA = makeUser(USER_A_ID, 'Alice');
    let releaseFirstWorker!: () => void;
    const firstWorkerGate = new Promise<void>((resolve) => {
      releaseFirstWorker = resolve;
    });
    let driverRuns = 0;

    // 1. Two concurrent workers race on the same account — ONLY worker 1 executes
    const p1 = RunWithAccountSyncLease(
      { Provider: fakeProvider, ContextUser: userA, AccountID: ACCT_A_ID, LeaseOwner: CreateAccountSyncLeaseOwner('w1'), LeaseDurationSeconds: 120 },
      async () => {
        driverRuns++;
        await firstWorkerGate;
        return 'worker-1-done';
      },
    );
    const p2 = RunWithAccountSyncLease(
      { Provider: fakeProvider, ContextUser: userA, AccountID: ACCT_A_ID, LeaseOwner: CreateAccountSyncLeaseOwner('w2'), LeaseDurationSeconds: 120 },
      async () => {
        driverRuns++;
        return 'worker-2-should-not-run';
      },
    );

    const res2 = await p2;
    expect(res2.Acquired).toBe(false);
    releaseFirstWorker();
    const res1 = await p1;
    expect(res1.Acquired).toBe(true);
    expect(driverRuns).toBe(1);

    // 2. Simulated mid-sync server crash: worker-crashed acquires lease and never releases
    const crashedToken = CreateAccountSyncLeaseOwner('crashed');
    const acquiredByCrashed = await AcquireAccountSyncLease(fakeProvider, userA, ACCT_A_ID, crashedToken, 120);
    expect(acquiredByCrashed.Acquired).toBe(true);

    // Before expiry, takeover is refused
    const blockedToken = CreateAccountSyncLeaseOwner('early-takeover');
    expect((await AcquireAccountSyncLease(fakeProvider, userA, ACCT_A_ID, blockedToken, 120)).Acquired).toBe(false);

    // Simulate TTL expiration -> recovery worker takes over atomically
    ForceExpireInMemoryAccountSyncLeaseForTest(fakeProvider, ACCT_A_ID);
    const recoveryToken = CreateAccountSyncLeaseOwner('recovery');
    const recovered = await AcquireAccountSyncLease(fakeProvider, userA, ACCT_A_ID, recoveryToken, 120);
    expect(recovered.Acquired).toBe(true);

    // Late zombie release from crashedToken must NOT clear recoveryToken's active lease!
    expect(await ReleaseAccountSyncLease(fakeProvider, userA, ACCT_A_ID, crashedToken)).toBe(false);
    expect(await RenewAccountSyncLease(fakeProvider, userA, ACCT_A_ID, recoveryToken, 120)).toBe(true);
    expect(await ReleaseAccountSyncLease(fakeProvider, userA, ACCT_A_ID, recoveryToken)).toBe(true);
  });

  it('notifies owner ONCE on expired token (ReauthNotifiedAt guard) and skips second notification until re-authenticated', async () => {
    const userA = makeUser(USER_A_ID, 'Alice');
    const userB = makeUser(USER_B_ID, 'Bob');
    const fakeProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      GetEntityObject: vi.fn(),
      RunView: vi.fn().mockImplementation(async (params: { EntityName?: string }) => {
        if (params.EntityName === 'MJ: User Connected Accounts') {
          return {
            Success: true,
            Results: [
              { ID: 'uca-a', UserID: USER_A_ID, Status: 'Error', ConnectedAt: new Date('2026-12-29T00:00:00Z') },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockResolvedValue([]),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(fakeProvider);

    const sendNotifSpy = vi
      .spyOn(NotificationEngine.Instance, 'SendNotification')
      .mockResolvedValue({ success: true, deliveryChannels: { inApp: true, email: false, sms: false } } as Awaited<
        ReturnType<typeof NotificationEngine.Instance.SendNotification>
      >);
    vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);

    const accountA = {
      ID: ACCT_A_ID,
      ChannelTypeID: 'ch-outlook',
      OwnerUserID: USER_A_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Alice Outlook',
      AddressOrHandle: 'alice@example.com',
      IsActive: true,
      HealthStatus: 'Healthy',
      LastSyncError: null,
      LastSyncedAt: null,
      LastBackgroundSyncAt: null,
      NextBackgroundSyncAt: null,
      ConsecutiveSyncErrors: 0,
      ReauthNotifiedAt: null,
      BackgroundSyncIntervalMinutes: null,
      SyncCursorJSON: null,
      SyncPolicyJSON: null,
      PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: ACCT_A_ID }] },
    } as unknown as MJInboxAccountEntity;

    const accountB = {
      ID: ACCT_B_ID,
      ChannelTypeID: 'ch-teams',
      OwnerUserID: USER_B_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Bob Teams',
      AddressOrHandle: 'bob@example.com',
      IsActive: true,
      HealthStatus: 'Healthy',
      LastSyncError: null,
      LastSyncedAt: null,
      LastBackgroundSyncAt: null,
      NextBackgroundSyncAt: null,
      ConsecutiveSyncErrors: 0,
      ReauthNotifiedAt: null,
      BackgroundSyncIntervalMinutes: null,
      SyncCursorJSON: null,
      SyncPolicyJSON: null,
      PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: ACCT_B_ID }] },
    } as unknown as MJInboxAccountEntity;

    const outlookChannel = { ID: 'ch-outlook', Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true } as unknown as MJInboxChannelTypeEntity;
    const teamsChannel = { ID: 'ch-teams', Name: 'TeamsDelegatedChat', DisplayName: 'Teams', DriverClass: 'TeamsDelegatedChat', IsActive: true } as unknown as MJInboxChannelTypeEntity;

    const svc = new InboxService();
    const seenPrincipals: Array<{ AccountID: string; UserID: string }> = [];

    // Spy internal seams to keep unit test deterministic without live DB
    const svcAny = svc as unknown as Record<string, unknown>;
    vi.spyOn(
      svc as unknown as {
        loadAccountWithStatus: (
          p: IMetadataProvider,
          u: UserInfo,
          id: string,
        ) => Promise<{ Status: 'found'; Account: MJInboxAccountEntity } | { Status: 'not_found' }>;
      },
      'loadAccountWithStatus',
    ).mockImplementation(async (_p, u, id) => {
      if (id === ACCT_A_ID && u.ID === USER_A_ID) return { Status: 'found', Account: accountA };
      if (id === ACCT_B_ID && u.ID === USER_B_ID) return { Status: 'found', Account: accountB };
      return { Status: 'not_found' };
    });
    vi.spyOn(
      svc as unknown as {
        loadChannelTypeWithStatus: (
          p: IMetadataProvider,
          u: UserInfo,
          id: string,
        ) => Promise<{ Status: 'found'; ChannelType: MJInboxChannelTypeEntity }>;
      },
      'loadChannelTypeWithStatus',
    ).mockImplementation(async (_p, _u, id) => ({
      Status: 'found',
      ChannelType: id === 'ch-outlook' ? outlookChannel : teamsChannel,
    }));
    vi.spyOn(
      svc as unknown as {
        commitAccountSyncBookkeeping: (
          p: IMetadataProvider,
          u: UserInfo,
          a: MJInboxAccountEntity,
          h: unknown,
          params: Record<string, unknown>,
        ) => Promise<{ Committed: boolean; Reason: string; ShouldSendReauthNotification: boolean; ResultingNextBackgroundSyncAt?: Date | null }>;
      },
      'commitAccountSyncBookkeeping',
    ).mockImplementation(async (_p, _u, a, _h, params) => {
      const enterReauth = Boolean(params.EnterReauthEpisode);
      const shouldSend = enterReauth && !a.ReauthNotifiedAt;
      Object.assign(a, {
        HealthStatus: params.HealthStatus,
        LastSyncError: params.LastSyncError ?? null,
        ConsecutiveSyncErrors: params.ConsecutiveSyncErrors ?? 0,
        NextBackgroundSyncAt: enterReauth ? null : (params.NextBackgroundSyncAt ?? null),
        ...(params.LastSyncedAt ? { LastSyncedAt: params.LastSyncedAt } : {}),
        ...(params.LastBackgroundSyncAt ? { LastBackgroundSyncAt: params.LastBackgroundSyncAt } : {}),
        ...(shouldSend ? { ReauthNotificationPending: true } : {}),
      });
      const epId = enterReauth ? ((a as unknown as { ReauthEpisodeID?: string | null }).ReauthEpisodeID ?? 'ep-reauth-1') : null;
      if (epId) Object.assign(a, { ReauthEpisodeID: epId });
      return {
        Committed: true,
        Reason: 'OK',
        ShouldSendReauthNotification: shouldSend,
        ReauthEpisodeID: epId,
        ResultingNextBackgroundSyncAt: enterReauth ? null : ((params.NextBackgroundSyncAt as Date | null) ?? null),
      };
    });
    vi.spyOn(
      svc as unknown as {
        markReauthNotificationDelivered: (
          p: IMetadataProvider,
          u: UserInfo,
          a: MJInboxAccountEntity,
          dt: Date,
          ep?: string | null,
        ) => Promise<boolean>;
      },
      'markReauthNotificationDelivered',
    ).mockImplementation(async (_p, _u, a, dt) => {
      if (a.HealthStatus === 'Reauth Required' && !a.ReauthNotifiedAt) {
        Object.assign(a, { ReauthNotifiedAt: dt, ReauthNotificationPending: false });
        return true;
      }
      return false;
    });
    vi.spyOn(
      svc as unknown as { loadIncompleteIngestionMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> },
      'loadIncompleteIngestionMessageIds',
    ).mockResolvedValue({ MessageIDs: [], QueryFailed: false });
    vi.spyOn(svc as unknown as { loadPendingRuleRetryMessageIds: () => Promise<string[]> }, 'loadPendingRuleRetryMessageIds').mockResolvedValue([]);
    vi.spyOn(svc as unknown as { ReconcilePendingSnoozeMirrors: () => Promise<void> }, 'ReconcilePendingSnoozeMirrors').mockResolvedValue(undefined);
    vi.spyOn(svc.ChannelRegistry, 'ResolveDriver').mockImplementation((ch) => ({
      SyncAccount: async (ctx: { Account: MJInboxAccountEntity; Principal: { ContextUser: UserInfo } }) => {
        seenPrincipals.push({ AccountID: ctx.Account.ID, UserID: ctx.Principal.ContextUser.ID });
        if ((typeof ch === 'string' ? ch : ch.DriverClass) === 'OutlookGraph') {
          throw new InboxChannelError('Microsoft Graph token expired (HTTP 401)', 'Reauth Required', 'Definite');
        }
        return { SyncedThreads: 1, SyncedMessages: 2, NewMessageIDs: [], NextCursorJSON: '{"cursor":"v2"}' };
      },
    }) as unknown as ReturnType<typeof svc.ChannelRegistry.ResolveDriver>);
    void svcAny;

    // Run scheduled job driver across Account A (expired token) and Account B (healthy Teams)
    const driver = new InboxBackgroundSyncScheduledJobDriver({
      ReconcileReauthAccounts: async () => ({ AccountsResetAfterReconnect: 0, PendingNotificationsDelivered: 0, Errors: [] }),
      DiscoverAccounts: async () => [
        {
          ID: ACCT_A_ID,
          ChannelTypeID: 'ch-outlook',
          ChannelDriverClass: 'OutlookGraph',
          AccountScope: 'Personal',
          OwnerUserID: USER_A_ID,
          UserConnectedAccountID: 'uca-a',
          CredentialID: null,
          AgentID: null,
          SyncPolicyJSON: null,
          DisplayLabel: 'Alice Outlook',
          NextBackgroundSyncAt: null,
        } as DueInboxAccountCandidate,
        {
          ID: ACCT_B_ID,
          ChannelTypeID: 'ch-teams',
          ChannelDriverClass: 'TeamsDelegatedChat',
          AccountScope: 'Personal',
          OwnerUserID: USER_B_ID,
          UserConnectedAccountID: 'uca-b',
          CredentialID: null,
          AgentID: null,
          SyncPolicyJSON: null,
          DisplayLabel: 'Bob Teams',
          NextBackgroundSyncAt: null,
        } as DueInboxAccountCandidate,
      ],
      ResolveAccountOwner: async ({ Account }) => (Account.OwnerUserID === USER_A_ID ? userA : userB),
      ExecuteAccountSync: async (req) =>
        svc.SyncAccount(req.Provider, req.OwnerUser, req.AccountID, false, {
          Mode: 'background',
          LeaseDurationSeconds: req.LeaseDurationSeconds,
        }),
    });

    const run1 = await driver.Execute({
      Schedule: { ID: 'job-1', Name: 'Unified Inbox Background Sync', Configuration: JSON.stringify({ MaxStaggerMs: 0 }) } as unknown as MJScheduledJobEntity,
      Run: { ID: 'run-1' } as unknown as MJScheduledJobRunEntity,
      ContextUser: makeUser(SYSTEM_USER_ID, 'System'),
      Provider: fakeProvider,
    });

    expect(run1.Success).toBe(true); // Reauth Required is cleanly isolated, not a job crash
    expect(run1.Details?.AccountsReauthRequired).toBe(1);
    expect(run1.Details?.ReauthNotificationsSent).toBe(1);
    expect(run1.Details?.AccountsSucceeded).toBe(1);
    expect(run1.Details?.SyncedMessages).toBe(2);

    // Verify strict per-owner principal isolation
    expect(seenPrincipals).toContainEqual({ AccountID: ACCT_A_ID, UserID: USER_A_ID });
    expect(seenPrincipals).toContainEqual({ AccountID: ACCT_B_ID, UserID: USER_B_ID });

    // Verify Account A paused & stamped ReauthNotifiedAt; User A notified ONCE
    expect(accountA.HealthStatus).toBe('Reauth Required');
    expect(accountA.NextBackgroundSyncAt).toBeNull();
    expect(accountA.ReauthNotifiedAt).toBeInstanceOf(Date);
    expect(sendNotifSpy).toHaveBeenCalledTimes(1);

    // Verify Account B synced cleanly & scheduled NextBackgroundSyncAt in the future
    expect(accountB.HealthStatus).toBe('Healthy');
    expect(accountB.ConsecutiveSyncErrors).toBe(0);
    expect(accountB.NextBackgroundSyncAt).toBeInstanceOf(Date);

    // Second SyncAccount attempt on Account A before re-auth MUST NOT notify User A a second time!
    const retryA = await svc.SyncAccount(fakeProvider, userA, ACCT_A_ID, false, { Mode: 'foreground' });
    expect(retryA.Success).toBe(false);
    expect(retryA.HealthStatus).toBe('Reauth Required');
    expect(retryA.ReauthNotified).toBe(false);
    expect(sendNotifSpy).toHaveBeenCalledTimes(1); // Still strictly ONCE!
  });

  it('GetInboxBriefingSummaryAction surfaces overnight background-synced Outlook & Teams messages for Chief of Staff', async () => {
    const userA = makeUser(USER_A_ID, 'Alice');
    const overnightAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const listThreadsSpy = vi.spyOn(InboxService.prototype, 'ListThreads').mockResolvedValue({
      Threads: [
        {
          GetAll: () => ({
            ID: 'thr-outlook-1',
            Subject: 'Overnight Board Deck Update',
            Snippet: 'Updated Q1 revenue slides attached',
            IsRead: false,
            NeedsReply: true,
            TriagePriority: 'Urgent',
            TriageSummary: 'Board deck requires morning sign-off',
            LastMessageAt: overnightAt,
          }),
        } as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity,
        {
          GetAll: () => ({
            ID: 'thr-teams-1',
            Subject: 'Release Readiness Chat',
            Snippet: 'All checks green overnight',
            IsRead: false,
            NeedsReply: false,
            TriagePriority: 'High',
            TriageSummary: 'Release check passed overnight',
            LastMessageAt: overnightAt,
          }),
        } as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity,
      ],
      ThreadSummaries: [
        {
          ThreadID: 'thr-outlook-1',
          SenderName: 'CFO',
          SenderAddress: 'cfo@example.com',
          Participants: [],
          HasSentMessage: false,
          AttachmentCount: 1,
          MessagesPerHour: 1,
          MentionsCurrentUser: false,
          SourceChannelKind: 'Email',
          ChannelDisplayName: 'Outlook',
          Tags: ['Board', 'Urgent'],
        },
        {
          ThreadID: 'thr-teams-1',
          SenderName: 'Release Lead',
          SenderAddress: 'release@example.com',
          Participants: [],
          HasSentMessage: false,
          AttachmentCount: 0,
          MessagesPerHour: 1,
          MentionsCurrentUser: false,
          SourceChannelKind: 'Teams',
          ChannelDisplayName: 'Teams',
          Tags: ['Release'],
        },
      ],
      TotalCount: 2,
      ViewCounts: { Inbox: 2, InboxUnread: 2, NeedsReply: 1, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 1 },
    });
    vi.spyOn(InboxService.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [
        {
          ID: ACCT_A_ID,
          DisplayLabel: 'Alice Outlook',
          AddressOrHandle: 'alice@example.com',
          HealthStatus: 'Healthy',
          LastSyncedAt: overnightAt,
          LastBackgroundSyncAt: overnightAt,
        } as unknown as MJInboxAccountEntity,
      ],
      ConnectedAccounts: [],
    });

    const action = new GetInboxBriefingSummaryAction();
    const outParams: Array<{ Name: string; Type: 'Input' | 'Output' | 'Both'; Value: unknown }> = [
      { Name: 'HorizonDays', Type: 'Input', Value: 1 },
    ];
    const result = await action.Run({
      Action: { ID: 'act-brief', Name: 'Get Inbox Briefing Summary' } as never,
      Params: outParams,
      Filters: [],
      ContextUser: userA,
      Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
    });

    expect(result.Success).toBe(true);
    expect(listThreadsSpy).toHaveBeenCalledTimes(1);
    const summaryParam = outParams.find((p) => p.Name === 'BriefingSummaryJSON');
    const summary = summaryParam?.Value as {
      UnreadInHorizon: number;
      UrgentCount: number;
      HighPriorityCount: number;
      CountsByChannel: Record<string, number>;
      RecentHighlights: Array<{ ThreadID: string; SourceChannelKind: string }>;
    };
    expect(summary.UnreadInHorizon).toBe(2);
    expect(summary.UrgentCount).toBe(1);
    expect(summary.HighPriorityCount).toBe(1);
    expect(summary.CountsByChannel).toEqual({ Email: 1, Teams: 1 });
    expect(summary.RecentHighlights.map((h) => h.ThreadID)).toEqual(['thr-outlook-1', 'thr-teams-1']);
  });

  it('Round 1 Adversarial Regressions (H04, H13, M05, M06, M08): entity guard blocks client lease tampering, redacts JSON secrets, fails closed on policy DB error, caps jittered backoff, and preserves 429 over 401 regex', async () => {
    // H13: Quoted JSON secret fields and JWTs are redacted cleanly
    const rawDiag = 'Upstream failed {"refresh_token":"rt-xyz-999","client_secret":"cs-abc-888","access_token":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345"}';
    const cleanDiag = SanitizeInboxSyncErrorMessage(rawDiag);
    expect(cleanDiag).not.toContain('rt-xyz-999');
    expect(cleanDiag).not.toContain('cs-abc-888');
    expect(cleanDiag).not.toContain('signature12345');

    // M08: Structured Throttled error whose message contains "401" (e.g. Retry-After: 401) NEVER flips to Reauth Required!
    const throttledWith401 = ClassifyInboxSyncFailure(
      new InboxChannelError('HTTP 429 Retry-After: 401', 'Throttled', 'Unknown', 401),
    );
    expect(throttledWith401.HealthStatus).toBe('Throttled');
    expect(throttledWith401.IsReauthRequired).toBe(false);
    expect(throttledWith401.IsThrottled).toBe(true);
    expect(throttledWith401.RetryAfterSeconds).toBe(401);

    // M06: Backoff obeys org MinIntervalMinutes floor AND never exceeds MaxBackoffMinutes even with max positive jitter
    const now = new Date('2026-12-30T12:00:00.000Z');
    const orgStrict = { DefaultIntervalMinutes: 15, MinIntervalMinutes: 15, AllowUserOverride: false };
    const firstRetry = ComputeNextBackgroundSyncAt({
      Outcome: 'transient_error',
      Now: now,
      OrgPolicy: orgStrict,
      ConsecutiveSyncErrors: 1,
      Tuning: { BaseBackoffSeconds: 60, MaxBackoffMinutes: 60, JitterMaxPercent: 0, Random: () => 0 },
    });
    expect((firstRetry!.getTime() - now.getTime()) / 1000).toBe(900); // floored to 15m org min

    const cappedRetry = ComputeNextBackgroundSyncAt({
      Outcome: 'transient_error',
      Now: now,
      OrgPolicy: { DefaultIntervalMinutes: 5, MinIntervalMinutes: 1, AllowUserOverride: true },
      ConsecutiveSyncErrors: 10,
      Tuning: { BaseBackoffSeconds: 60, MaxBackoffMinutes: 60, JitterMaxPercent: 25, Random: () => 0.999 },
    });
    expect((cappedRetry!.getTime() - now.getTime()) / 1000).toBeLessThanOrEqual(3600); // capped at 60m ceiling

    // M05: Org policy fails closed (AllowUserOverride=false, MinIntervalMinutes=5, PolicyLoadFailed=true) on DB error
    const brokenProvider = {
      RunView: vi.fn().mockResolvedValue({ Success: false, Results: [], ErrorMessage: 'DB timeout' }),
    } as unknown as IMetadataProvider;
    const failedPolicy = await ResolveOrgBackgroundSyncPolicy(brokenProvider, makeUser(USER_A_ID, 'Alice'));
    expect(failedPolicy.PolicyLoadFailed).toBe(true);
    expect(failedPolicy.AllowUserOverride).toBe(false);
    expect(failedPolicy.MinIntervalMinutes).toBeGreaterThanOrEqual(5);

    // H04: MJInboxAccountEntityServer blocks direct non-system client mutation of SyncLeaseOwner / ReauthNotifiedAt / BackgroundSyncIntervalMinutes
    const alice = makeUser(USER_A_ID, 'Alice');
    const entity = Object.create(MJInboxAccountEntityServer.prototype) as MJInboxAccountEntityServer;
    const superSaveSpy = vi.spyOn(Object.getPrototypeOf(MJInboxAccountEntityServer.prototype), 'Save').mockResolvedValue(true);
    Object.defineProperties(entity, {
      ID: { value: ACCT_A_ID, configurable: true },
      IsSaved: { value: true, configurable: true },
      ContextCurrentUser: { value: alice, configurable: true },
      ProviderToUse: { value: { ProviderType: 'Database' }, configurable: true },
      RegisterResultHistoryEntry: { value: vi.fn(), configurable: true },
      GetFieldByName: {
        value: (name: string) =>
          name === 'SyncLeaseOwner' || name === 'BackgroundSyncIntervalMinutes'
            ? { Dirty: true, Value: 'forged' }
            : { Dirty: false, Value: null },
        configurable: true,
      },
    });
    expect(await entity.Save()).toBe(false);
    expect(superSaveSpy).not.toHaveBeenCalled();

    // Authorized server write scope IS permitted
    const allowed = await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Accounts'], () => entity.Save());
    expect(allowed).toBe(true);
    expect(superSaveSpy).toHaveBeenCalledTimes(1);
    superSaveSpy.mockRestore();
  });

  it('Round 2 Regressions (R2-H02, R2-H03, R2-H10, R2-M08, R2-M09): unified create/update guard, strict lease capability, abort-fenced persistence, structured Disconnected, multi-page briefing pagination', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');

    // R2-H02: Create branch enforces the SAME full server-managed field list
    const createEntity = Object.create(MJInboxAccountEntityServer.prototype) as MJInboxAccountEntityServer;
    const superSaveSpy = vi.spyOn(Object.getPrototypeOf(MJInboxAccountEntityServer.prototype), 'Save').mockResolvedValue(true);
    Object.defineProperties(createEntity, {
      ID: { value: ACCT_A_ID, configurable: true },
      IsSaved: { value: false, configurable: true },
      ContextCurrentUser: { value: alice, configurable: true },
      ProviderToUse: { value: { ProviderType: 'Database' }, configurable: true },
      RegisterResultHistoryEntry: { value: vi.fn(), configurable: true },
      GetFieldByName: {
        value: (name: string) =>
          name === 'HealthStatus'
            ? { Dirty: true, Value: 'Reauth Required' }
            : name === 'SyncCursorJSON'
              ? { Dirty: true, Value: '{"cursor":"forged"}' }
              : { Dirty: false, Value: null },
        configurable: true,
      },
    });
    expect(await createEntity.Save()).toBe(false);
    expect(superSaveSpy).not.toHaveBeenCalled();
    superSaveSpy.mockRestore();

    // R2-H10: Unrecognized non-DatabaseProviderBase throws fail-closed
    const unregisteredProvider = { ProviderType: undefined, Entities: [] } as unknown as IMetadataProvider;
    await expect(
      AcquireAccountSyncLease(
        unregisteredProvider,
        alice,
        ACCT_A_ID,
        CreateAccountSyncLeaseOwner('unregistered'),
      ),
    ).rejects.toThrow(/DatabaseProviderBase/);

    // R2-H03: PersistNormalizedSyncItems stops immediately when AbortSignal is aborted
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortedPersist = await PersistNormalizedSyncItems(
      {
        Provider: unregisteredProvider,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
        ChannelType: { ID: 'ch-1', DriverClass: 'OutlookGraph' } as unknown as MJInboxChannelTypeEntity,
        Account: { ID: ACCT_A_ID, OwnerUserID: alice.ID, AccountScope: 'Personal' } as unknown as MJInboxAccountEntity,
        HmacSecret: 'test-secret',
        AbortSignal: abortCtrl.signal,
      },
      [
        {
          ProviderThreadID: 't1',
          ProviderMessageID: 'm1',
          SourceChannelKind: 'Email',
          Direction: 'Inbound',
          AuthoredBy: 'External Sender',
          SenderName: 'Bob',
          SenderAddress: 'bob@example.com',
          Recipients: [],
          Subject: 'Hi',
          BodyPlainText: 'Hello',
          BodyHTML: null,
          SentAt: new Date(),
          ReceivedAt: new Date(),
          CursorTimestampMs: Date.now(),
        },
      ],
      'test-abort',
    );
    expect(abortedPersist.SyncedMessages).toBe(0);
    expect(abortedPersist.ErrorMessage).toContain('aborted');

    // R2-M08: Structured InboxChannelError with HealthStatus='Disconnected' is NOT reclassified to Reauth Required
    const structuredDisconnected = ClassifyInboxSyncFailure(
      new InboxChannelError('Upstream proxy returned 401 gateway diagnostic', 'Disconnected', 'Unknown'),
    );
    expect(structuredDisconnected.HealthStatus).toBe('Disconnected');
    expect(structuredDisconnected.IsReauthRequired).toBe(false);

    // R2-M09: Multi-page briefing pagination counts >500 threads and separates LatestSuccessfulAccountSyncAt from LatestAccountSyncAttemptAt
    const now = new Date();
    const totalThreads = 520;
    const allFakeThreads = Array.from({ length: totalThreads }, (_, i) => ({
      GetAll: () => ({
        ID: `thr-${i}`,
        Subject: `Thread ${i}`,
        Snippet: `Snippet ${i}`,
        IsRead: false,
        NeedsReply: i < 10,
        TriagePriority: i < 5 ? 'Urgent' : 'Normal',
        TriageSummary: null,
        LastMessageAt: new Date(now.getTime() - i * 1000),
      }),
    })) as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity[];
    const listThreadsPagedSpy = vi.spyOn(InboxService.prototype, 'ListThreads').mockImplementation(async (_p, _u, filters) => {
      const start = filters.StartRow ?? 0;
      const limit = filters.Limit ?? 250;
      const slice = allFakeThreads.slice(start, start + limit);
      return {
        Threads: slice,
        ThreadSummaries: slice.map((_, idx) => ({
          ThreadID: `thr-${start + idx}`,
          SenderName: 'Sender',
          SenderAddress: 'sender@example.com',
          Participants: [],
          HasSentMessage: false,
          AttachmentCount: 0,
          MessagesPerHour: 1,
          MentionsCurrentUser: false,
          SourceChannelKind: 'Email' as const,
          ChannelDisplayName: 'Outlook',
          Tags: [],
        })),
        TotalCount: totalThreads,
        ViewCounts: { Inbox: totalThreads, InboxUnread: totalThreads, NeedsReply: 10, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0 },
      };
    });
    vi.spyOn(InboxService.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [
        {
          ID: ACCT_A_ID,
          DisplayLabel: 'Failed First Attempt Account',
          AddressOrHandle: 'alice@example.com',
          HealthStatus: 'Disconnected',
          LastSyncedAt: null,
          LastBackgroundSyncAt: now,
        } as unknown as MJInboxAccountEntity,
      ],
      ConnectedAccounts: [],
    });
    const briefAction = new GetInboxBriefingSummaryAction();
    const briefParams: Array<{ Name: string; Type: 'Input' | 'Output' | 'Both'; Value: unknown }> = [
      { Name: 'HorizonDays', Type: 'Input', Value: 1 },
      { Name: 'MaxItems', Type: 'Input', Value: 5 },
    ];
    const briefRes = await briefAction.Run({
      Action: { ID: 'act-brief-paged', Name: 'Get Inbox Briefing Summary' } as never,
      Params: briefParams,
      Filters: [],
      ContextUser: alice,
      Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
    });
    expect(briefRes.Success).toBe(true);
    expect(listThreadsPagedSpy).toHaveBeenCalledTimes(3);
    const briefSummary = briefParams.find((p) => p.Name === 'BriefingSummaryJSON')?.Value as {
      TotalOpenInHorizon: number;
      UnreadInHorizon: number;
      HorizonCountsTruncated: boolean;
      LatestAccountSyncAt: string | null;
      LatestSuccessfulAccountSyncAt: string | null;
      LatestAccountSyncAttemptAt: string | null;
      RecentHighlights: unknown[];
    };
    expect(briefSummary.TotalOpenInHorizon).toBe(520);
    expect(briefSummary.UnreadInHorizon).toBe(520);
    expect(briefSummary.HorizonCountsTruncated).toBe(false);
    expect(briefSummary.RecentHighlights).toHaveLength(5);
    expect(briefSummary.LatestAccountSyncAt).toBeNull();
    expect(briefSummary.LatestSuccessfulAccountSyncAt).toBeNull();
    expect(briefSummary.LatestAccountSyncAttemptAt).toBe(now.toISOString());
  });

  it('Round 3 Regressions (R3-H02, R3-H03, R3-H04, R3-M03, R3-M16): transactional lease-fencing barrier, source-tag recovery, bounded workflow exception retries, monotonic keyset recovery, and prerequisite failure propagation', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');
    const fakeProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      GetEntityObject: vi.fn(),
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
      RunViews: vi.fn().mockResolvedValue([]),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(fakeProvider);

    // R3-H02: Barrier inside AssertLeaseHeldInTransaction — Worker B takes over lease right before Worker A saves -> throws InboxAccountSyncLeaseLostError and writes 0 records!
    const w1 = CreateAccountSyncLeaseOwner('r3-h02-w1');
    const w2 = CreateAccountSyncLeaseOwner('r3-h02-w2');
    expect((await AcquireAccountSyncLease(fakeProvider, alice, ACCT_A_ID, w1, 60)).Acquired).toBe(true);
    let leaseTakenOver = false;
    const savedWrites: string[] = [];
    const barrierProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
      GetEntityObject: vi.fn().mockImplementation(async () => ({
        NewRecord: () => undefined,
        Save: async () => {
          savedWrites.push('unexpected-write');
          return true;
        },
      })),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(barrierProvider);

    await expect(
      PersistNormalizedSyncItems(
        {
          Provider: barrierProvider,
          Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
          ChannelType: { ID: 'ch-1', DriverClass: 'OutlookGraph', CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
          Account: { ID: ACCT_A_ID, OwnerUserID: alice.ID, AccountScope: 'Personal', DisplayLabel: 'Alice' } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
          LeaseOwner: w1,
          AssertLeaseHeldInTransaction: async () => {
            if (!leaseTakenOver) {
              leaseTakenOver = true;
              ForceExpireInMemoryAccountSyncLeaseForTest(fakeProvider, ACCT_A_ID);
              expect((await AcquireAccountSyncLease(fakeProvider, alice, ACCT_A_ID, w2, 60)).Acquired).toBe(true);
            }
            // Worker A no longer holds lease -> transactional assertion fails!
            return false;
          },
        },
        [
          {
            ProviderThreadID: 'thr-barrier',
            ProviderMessageID: 'msg-barrier',
            SourceChannelKind: 'Email',
            Direction: 'Inbound',
            AuthoredBy: 'External Sender',
            SenderName: 'Bob',
            SenderAddress: 'bob@example.com',
            Recipients: [],
            Subject: 'Barrier Test',
            BodyPlainText: 'Should never persist after lease loss',
            BodyHTML: null,
            SentAt: new Date(),
            ReceivedAt: new Date(),
            SourceTags: ['VIP'],
            CursorTimestampMs: Date.now(),
          },
        ],
        'r3-h02-barrier',
      ),
    ).rejects.toThrow(InboxAccountSyncLeaseLostError);
    expect(savedWrites).toHaveLength(0);

    // R3-H03: Verify PersistNormalizedSyncItems stores triageImportedSourceTags AND legacy key, and InboxService reads it back on recovery
    let persistedMsgMetaJson = '';
    const persistingProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Inbox Threads') {
          return {
            ID: '11111111-1111-4111-8111-111111111191',
            NewRecord: () => undefined,
            Save: async () => true,
            LatestResult: { CompleteMessage: '' },
          };
        }
        const msgObj: Record<string, unknown> = {
          ID: '11111111-1111-4111-8111-111111111192',
          NewRecord: () => undefined,
          Save: async () => {
            persistedMsgMetaJson = String(msgObj['MetadataJSON'] ?? '');
            return true;
          },
          LatestResult: { CompleteMessage: '' },
        };
        return msgObj;
      }),
    } as unknown as IMetadataProvider;
    const persisted = await PersistNormalizedSyncItems(
      {
        Provider: persistingProvider,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
        ChannelType: { ID: 'ch-1', DriverClass: 'OutlookGraph', CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
        Account: { ID: ACCT_A_ID, OwnerUserID: alice.ID, AccountScope: 'Personal', DisplayLabel: 'Alice' } as unknown as MJInboxAccountEntity,
        HmacSecret: 'test-secret',
      },
      [
        {
          ProviderThreadID: 'thr-vip-1',
          ProviderMessageID: 'msg-vip-1',
          SourceChannelKind: 'Email',
          Direction: 'Inbound',
          AuthoredBy: 'External Sender',
          SenderName: 'Board Chair',
          SenderAddress: 'chair@example.com',
          Recipients: [],
          Subject: 'VIP Board Request',
          BodyPlainText: 'Please review',
          BodyHTML: null,
          SentAt: new Date(),
          ReceivedAt: new Date(),
          SourceTags: ['VIP', 'Executive'],
          CursorTimestampMs: Date.now(),
        },
      ],
      'r3-h03-tags',
    );
    expect(persisted.SyncedMessages).toBe(1);
    const parsedMeta = JSON.parse(persistedMsgMetaJson) as Record<string, unknown>;
    expect(parsedMeta['triagePendingReason']).toBe('INGESTION_PENDING');
    expect(parsedMeta['triageImportedSourceTags']).toEqual(['VIP', 'Executive']);

    // R3-M03 & R3-M16: loadIncompleteIngestionMessageIds uses monotonic ID ASC cursor, stops on repeated non-advancing cursor, and marks QueryFailed on error
    const svc = new InboxService();
    const repeatedRow = {
      ID: '50000000-0000-4000-8000-000000000001',
      MetadataJSON: JSON.stringify({ triagePendingReason: 'INGESTION_PENDING' }),
    };
    let pageCalls = 0;
    const repeatedPageProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async () => {
        pageCalls++;
        // Malbehaving store returns full page of identical non-advancing IDs
        return { Success: true, Results: Array.from({ length: 100 }, () => ({ ...repeatedRow })) };
      }),
    } as unknown as IMetadataProvider;
    const dedupRes = await (
      svc as unknown as {
        loadIncompleteIngestionMessageIds: (
          p: IMetadataProvider,
          u: UserInfo,
          a: MJInboxAccountEntity,
          already: string[],
        ) => Promise<{ MessageIDs: string[]; QueryFailed: boolean; ErrorMessage?: string }>;
      }
    ).loadIncompleteIngestionMessageIds(
      repeatedPageProvider,
      alice,
      { ID: ACCT_A_ID, AccountScope: 'Personal' } as unknown as MJInboxAccountEntity,
      [],
    );
    expect(dedupRes.MessageIDs).toEqual([repeatedRow.ID]);
    expect(pageCalls).toBe(2); // Stops immediately when cursor fails to advance on page 2!

    const failingQueryProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'Transient recovery query timeout', Results: [] })),
    } as unknown as IMetadataProvider;
    const failedRes = await (
      svc as unknown as {
        loadIncompleteIngestionMessageIds: (
          p: IMetadataProvider,
          u: UserInfo,
          a: MJInboxAccountEntity,
          already: string[],
        ) => Promise<{ MessageIDs: string[]; QueryFailed: boolean; ErrorMessage?: string }>;
      }
    ).loadIncompleteIngestionMessageIds(
      failingQueryProvider,
      alice,
      { ID: ACCT_A_ID, AccountScope: 'Personal' } as unknown as MJInboxAccountEntity,
      [],
    );
    expect(failedRes.QueryFailed).toBe(true);
    expect(failedRes.ErrorMessage).toContain('Transient recovery query timeout');
  });

  it('Round 3 Regressions (R3-H05, R3-H06, R3-H07): exclusive reauth notification claim, episode-fenced delivery mark, >200 paginated scoped reconciliation, fail-closed channel lookup, and binding-change rejection', async () => {
    const sysUser = makeUser(SYSTEM_USER_ID, 'System');
    const alice = makeUser(USER_A_ID, 'Alice');
    const fakeProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(fakeProvider);

    // R3-H05: Two overlapping claims for the SAME Episode A -> ONLY ONE wins the delivery claim!
    const epA = 'aaaaaaaa-0000-4000-8000-00000000000a';
    const epB = 'bbbbbbbb-0000-4000-8000-00000000000b';
    const nowMs = Date.now();
    const [claim1, claim2] = await Promise.all([
      ClaimReauthNotificationDelivery(fakeProvider, sysUser, ACCT_A_ID, 120, nowMs, epA),
      ClaimReauthNotificationDelivery(fakeProvider, sysUser, ACCT_A_ID, 120, nowMs, epA),
    ]);
    expect([claim1.Claimed, claim2.Claimed].filter(Boolean)).toHaveLength(1);

    // Reconnect clears Episode A claim -> Episode B begins -> Stale Episode A acknowledgement CANNOT consume Episode B!
    ClearInMemoryReauthNotificationClaim(fakeProvider, ACCT_A_ID);
    const claimB = await ClaimReauthNotificationDelivery(fakeProvider, sysUser, ACCT_A_ID, 120, nowMs + 1000, epB);
    expect(claimB.Claimed).toBe(true);
    const staleMarkA = await MarkReauthNotificationDelivered(fakeProvider, sysUser, ACCT_A_ID, epA);
    expect(staleMarkA).toBe(false);
    const validMarkB = await MarkReauthNotificationDelivered(fakeProvider, sysUser, ACCT_A_ID, epB);
    expect(validMarkB).toBe(true);

    // R3-H06: 205 paused accounts + scoped Outlook job reconciles account #205; failed channel lookup on scoped job fails closed without touching Gmail!
    const svc = new InboxService();
    const failingChannelProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: false, ErrorMessage: 'Channel type catalog offline', Results: [] };
        }
        throw new Error('Must NOT query MJ: Inbox Accounts when scoped channel lookup failed!');
      }),
    } as unknown as IMetadataProvider;
    const failClosedRes = await svc.ReconcileReauthAccounts(failingChannelProvider, sysUser, {
      ChannelDriverClasses: ['OutlookGraph'],
    });
    expect(failClosedRes.PendingNotificationsDelivered).toBe(0);
    expect(failClosedRes.Errors.length).toBeGreaterThanOrEqual(1);

    // 205 pending Outlook accounts (pages of 100 -> 3 pages) -> account #205 MUST be visited & delivered!
    const outlookChId = '11111111-1111-4111-8111-111111111101';
    const all205 = Array.from({ length: 205 }, (_, i) => ({
      ID: `90000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      ChannelTypeID: outlookChId,
      OwnerUserID: alice.ID,
      UserConnectedAccountID: null,
      DisplayLabel: `Paused ${i + 1}`,
      AddressOrHandle: `u${i + 1}@example.com`,
      HealthStatus: 'Reauth Required',
      ReauthNotifiedAt: null,
      ReauthNotificationPending: true,
      ReauthEpisodeID: `eeeeeeee-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      ReauthNotificationClaimExpiresAt: null,
      LastReauthEpisodeConnectedAt: null,
      PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: `90000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}` }] },
    }));
    const deliveredIds: string[] = [];
    const origUserCache = (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache;
    (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = {
      Users: [alice, sysUser],
      FindUser: async () => alice,
      GetSystemUser: () => sysUser,
    };
    const sendSpy = vi
      .spyOn(NotificationEngine.Instance, 'SendNotification')
      .mockResolvedValue({ success: true, deliveryChannels: { inApp: true, email: false, sms: false } } as Awaited<
        ReturnType<typeof NotificationEngine.Instance.SendNotification>
      >);
    vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(
      svc as unknown as {
        markReauthNotificationDelivered: (
          p: IMetadataProvider,
          u: UserInfo,
          a: MJInboxAccountEntity,
          dt: Date,
          ep?: string | null,
        ) => Promise<boolean>;
      },
      'markReauthNotificationDelivered',
    ).mockImplementation(async (_p, _u, a) => {
      deliveredIds.push(a.ID);
      return true;
    });
    const pagedReconcileProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: outlookChId, DriverClass: 'OutlookGraph', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: Inbox Accounts') {
          const f = params.ExtraFilter ?? '';
          // Only return rows for Pass 2 (pending notification pass)
          if (f.includes('ReauthNotificationPending = 1')) {
            // Verify channel filter was pushed directly into SQL ExtraFilter!
            expect(f).toContain(outlookChId);
            const m = /AND ID > '([^']+)'/.exec(f);
            const cursor = m ? m[1] : null;
            const slice = all205.filter((r) => !cursor || r.ID > cursor).slice(0, params.MaxRows ?? 100);
            return { Success: true, Results: slice };
          }
          return { Success: true, Results: [] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(pagedReconcileProvider);
    try {
      const recRes = await svc.ReconcileReauthAccounts(pagedReconcileProvider, sysUser, {
        ChannelDriverClasses: ['OutlookGraph'],
      });
      expect(recRes.PendingNotificationsDelivered).toBe(205);
      expect(deliveredIds).toContain(all205[204]!.ID); // Position #205 reached!
    } finally {
      (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = origUserCache;
      sendSpy.mockRestore();
    }
  });

  it('Round 3 Regressions (R3-H10, R3-H11, R3-M06, R3-M10, R3-M11, R3-M12): Gmail 101-page history cursor hold, Teams >25 chats/messages pagination & 503/500 classification, policy cache isolation, and post-filtered briefing pagination', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');

    // R3-M06: Two pool-backed DB providers with empty host/database config MUST NOT alias policy cache keys!
    const dbProv1 = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    const dbProv2 = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    Object.defineProperties(dbProv1, {
      PlatformKey: { value: 'sqlserver', configurable: true },
      MJCoreSchemaName: { value: '__mj', configurable: true },
      ConfigData: { value: { Host: '', Database: '' }, configurable: true },
      RunView: {
        value: vi.fn().mockResolvedValue({
          Success: true,
          Results: [
            { Name: 'Inbox.BackgroundSyncDefaultIntervalMinutes', Value: '15' },
            { Name: 'Inbox.BackgroundSyncMinIntervalMinutes', Value: '10' },
          ],
        }),
        configurable: true,
      },
    });
    Object.defineProperties(dbProv2, {
      PlatformKey: { value: 'sqlserver', configurable: true },
      MJCoreSchemaName: { value: '__mj', configurable: true },
      ConfigData: { value: { Host: '', Database: '' }, configurable: true },
      RunView: {
        value: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'DB 2 offline', Results: [] }),
        configurable: true,
      },
    });
    const pol1 = await ResolveOrgBackgroundSyncPolicy(dbProv1, alice);
    expect(pol1.DefaultIntervalMinutes).toBe(15);
    expect(pol1.MinIntervalMinutes).toBe(10);
    expect(pol1.PolicyLoadFailed).toBe(false);
    // DB 2 fails its read -> MUST NOT inherit DB 1's cached 15m/10m policy!
    const pol2Fallback = await ResolveOrgBackgroundSyncPolicy(dbProv2, alice);
    expect(pol2Fallback.PolicyLoadFailed).toBe(true);
    expect(pol2Fallback.FromLastKnownCache).toBe(false);
    expect(pol2Fallback.DefaultIntervalMinutes).toBe(5);
    expect(pol2Fallback.MinIntervalMinutes).toBe(5);

    // R3-M10: Structured InboxChannelError with Reauth Required preserves RetryAfterSeconds!
    const reauthWithRetryAfter = ClassifyInboxSyncFailure(
      new InboxChannelError('Token revoked with retry header', 'Reauth Required', 'Definite', 420),
    );
    expect(reauthWithRetryAfter.IsReauthRequired).toBe(true);
    expect(reauthWithRetryAfter.RetryAfterSeconds).toBe(420);

    // R3-H10: Gmail 101 history pages holds committed historyId at 1000 and persists pendingHistoryPageToken until page 101 completes!
    const gmail = new GmailOAuthInboxProvider();
    vi.spyOn(
      gmail as unknown as { resolveGmailAuth: () => Promise<{ AccessToken: string; Mailbox: string }> },
      'resolveGmailAuth',
    ).mockResolvedValue({ AccessToken: 'gmail-tok', Mailbox: 'alice@example.com' });
    const origFetch = globalThis.fetch;
    try {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/labels')) {
          return new Response(JSON.stringify({ labels: [{ id: 'INBOX', name: 'INBOX' }] }), { status: 200 });
        }
        if (url.includes('/history')) {
          const parsed = new URL(url);
          const pt = parsed.searchParams.get('pageToken');
          const pageNum = pt ? Number(pt.replace('page-', '')) : 1;
          const isLast = pageNum >= 101;
          return new Response(
            JSON.stringify({
              historyId: String(1000 + pageNum),
              history: [],
              ...(isLast ? {} : { nextPageToken: `page-${pageNum + 1}` }),
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      });
      globalThis.fetch = fetchMock as typeof globalThis.fetch;

      const gmailAccount = {
        ID: ACCT_A_ID,
        OwnerUserID: alice.ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice Gmail',
        AddressOrHandle: 'alice@example.com',
        IsActive: true,
        SyncCursorJSON: JSON.stringify({ historyId: '1000' }),
        SyncPolicyJSON: null,
      } as unknown as MJInboxAccountEntity;
      const gmailCtx = {
        Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
        ChannelType: { ID: 'ch-gmail', DriverClass: 'GmailOAuth', IsActive: true } as unknown as MJInboxChannelTypeEntity,
        Account: gmailAccount,
        HmacSecret: 'test-secret',
      };
      // Pass 1 processes 100 of 101 pages -> MUST NOT advance historyId beyond '1000', MUST persist pendingHistoryPageToken='page-101'!
      const gmailPass1 = await gmail.SyncAccount(gmailCtx, false);
      const cursor1 = JSON.parse(gmailPass1.NextCursorJSON ?? '{}') as Record<string, unknown>;
      expect(cursor1['historyId']).toBe('1000');
      expect(cursor1['pendingStartHistoryId']).toBe('1000');
      expect(cursor1['pendingHistoryPageToken']).toBe('page-101');

      // Pass 2 resumes from pendingHistoryPageToken='page-101' -> completes and advances historyId to '1101' and clears pending tokens!
      Object.assign(gmailAccount, { SyncCursorJSON: gmailPass1.NextCursorJSON });
      const gmailPass2 = await gmail.SyncAccount(gmailCtx, false);
      const cursor2 = JSON.parse(gmailPass2.NextCursorJSON ?? '{}') as Record<string, unknown>;
      expect(cursor2['historyId']).toBe('1101');
      expect(cursor2['pendingHistoryPageToken']).toBeUndefined();
      expect(cursor2['pendingStartHistoryId']).toBeUndefined();

      // R3-H11 & R3-M10 & R3-M11: Teams pagination (>25 chats & >25 messages), HTTP 503 Retry-After preservation, and HTTP 500 with 'Missing scope' -> Disconnected (NOT Reauth Required)!
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: 'uca-teams-1',
        AccessToken: 'teams-tok',
        ExternalEmail: 'alice@example.com',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);
      const teams = new TeamsDelegatedChatInboxProvider();
      const teamsCtx = {
        Provider: {
          EntityByName: () => undefined,
          RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
          GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => ({
            ID: entityName === 'MJ: Inbox Threads' ? 'thr-t1' : `msg-t-${Math.random()}`,
            NewRecord: () => undefined,
            Save: async () => true,
            LatestResult: { CompleteMessage: '' },
          })),
        } as unknown as IMetadataProvider,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
        ChannelType: { ID: 'ch-teams', Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', IsActive: true } as unknown as MJInboxChannelTypeEntity,
        Account: {
          ID: ACCT_B_ID,
          OwnerUserID: alice.ID,
          UserConnectedAccountID: 'uca-teams-1',
          AccountScope: 'Personal',
          DisplayLabel: 'Alice Teams',
          AddressOrHandle: 'alice@example.com',
          IsActive: true,
          SyncCursorJSON: null,
          SyncPolicyJSON: null,
        } as unknown as MJInboxAccountEntity,
        HmacSecret: 'test-secret',
      };

      // R3-M10: Teams HTTP 503 with Retry-After: 900 preserves RetryAfterSeconds=900 and HealthStatus='Disconnected'
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select')) {
          return new Response(JSON.stringify({ id: 'me-1', displayName: 'Alice', mail: 'alice@example.com' }), { status: 200 });
        }
        return new Response('Service temporarily unavailable', { status: 503, headers: { 'Retry-After': '900' } });
      }) as typeof globalThis.fetch;
      let err503: unknown;
      try {
        await teams.SyncAccount(teamsCtx, false);
      } catch (e) {
        err503 = e;
      }
      expect(err503).toBeInstanceOf(InboxChannelError);
      expect((err503 as InboxChannelError).HealthStatus).toBe('Throttled');
      expect((err503 as InboxChannelError).RetryAfterSeconds).toBe(900);

      // R3-M11: Teams HTTP 500 with body containing 'Missing scope' stays Disconnected (NEVER permanent Reauth Required!)
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select')) {
          return new Response(JSON.stringify({ id: 'me-1', displayName: 'Alice', mail: 'alice@example.com' }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: 'Internal backend diagnostic: Missing scope cache miss' } }), { status: 500 });
      }) as typeof globalThis.fetch;
      let err500: unknown;
      try {
        await teams.SyncAccount(teamsCtx, false);
      } catch (e) {
        err500 = e;
      }
      expect(err500).toBeInstanceOf(InboxChannelError);
      expect((err500 as InboxChannelError).HealthStatus).toBe('Disconnected');

      // R3-H11: Teams follows @odata.nextLink across 27 chats (2 pages) AND 27 messages in chat-27 (2 pages)!
      const nowIso = new Date().toISOString();
      const chatPagesSeen: string[] = [];
      const msgPagesSeen: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select')) {
          return new Response(JSON.stringify({ id: 'me-1', displayName: 'Alice', mail: 'alice@example.com' }), { status: 200 });
        }
        if (url.includes('/me/chats?')) {
          chatPagesSeen.push(url);
          if (!url.includes('skiptoken=chats2')) {
            const first25 = Array.from({ length: 25 }, (_, i) => ({
              id: `chat-${i + 1}`,
              chatType: 'oneOnOne',
              lastUpdatedDateTime: nowIso,
            }));
            return new Response(
              JSON.stringify({
                value: first25,
                '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/chats?$top=25&$skiptoken=chats2',
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              value: [
                { id: 'chat-26', chatType: 'oneOnOne', lastUpdatedDateTime: nowIso },
                { id: 'chat-27', chatType: 'oneOnOne', lastUpdatedDateTime: nowIso },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: 'm1', userId: 'me-1', displayName: 'Alice', email: 'alice@example.com' },
                { id: 'm2', userId: 'u-bob', displayName: 'Bob', email: 'bob@example.com' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/chats/chat-27/messages')) {
          msgPagesSeen.push(url);
          if (!url.includes('skiptoken=msgs2')) {
            const first25Msgs = Array.from({ length: 25 }, (_, i) => ({
              id: `m27-${i + 1}`,
              messageType: 'message',
              createdDateTime: nowIso,
              from: { user: { id: 'u-bob', displayName: 'Bob' } },
              body: { contentType: 'text', content: `Msg ${i + 1}` },
            }));
            return new Response(
              JSON.stringify({
                value: first25Msgs,
                '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/chats/chat-27/messages?$top=25&$skiptoken=msgs2',
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'm27-26',
                  messageType: 'message',
                  createdDateTime: nowIso,
                  from: { user: { id: 'u-bob', displayName: 'Bob' } },
                  body: { contentType: 'text', content: 'Msg 26' },
                },
                {
                  id: 'm27-27',
                  messageType: 'message',
                  createdDateTime: nowIso,
                  from: { user: { id: 'u-bob', displayName: 'Bob' } },
                  body: { contentType: 'text', content: 'Msg 27' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof globalThis.fetch;

      const teamsRes = await teams.SyncAccount(teamsCtx, false);
      expect(chatPagesSeen).toHaveLength(2);
      expect(msgPagesSeen).toHaveLength(2);
      expect(teamsRes.SyncedMessages).toBe(27);
    } finally {
      globalThis.fetch = origFetch;
    }

    // R3-M12: GetInboxBriefingSummaryAction pages past a short post-filtered visible page and surfaces HasIncompletePartitions!
    const now = new Date();
    const listThreadsShortSpy = vi.spyOn(InboxService.prototype, 'ListThreads').mockImplementation(async (_p, _u, filters) => {
      const start = filters.StartRow ?? 0;
      if (start === 0) {
        // Post-filtered visible page has ONLY 1 row (<< 250), but UnderlyingPageCount=250 & HasMoreRawRows=true!
        return {
          Threads: [
            {
              GetAll: () => ({
                ID: 'thr-vis-1',
                Subject: 'Visible Page 1',
                Snippet: 'S1',
                IsRead: false,
                NeedsReply: true,
                TriagePriority: 'Urgent',
                TriageSummary: null,
                LastMessageAt: now,
              }),
            },
          ] as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity[],
          ThreadSummaries: [],
          TotalCount: 251,
          UnderlyingPageCount: 250,
          HasMoreRawRows: true,
          HasIncompletePartitions: true,
          ViewCounts: { Inbox: 2, InboxUnread: 2, NeedsReply: 1, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0 },
        };
      }
      return {
        Threads: [
          {
            GetAll: () => ({
              ID: 'thr-vis-2',
              Subject: 'Visible Page 2',
              Snippet: 'S2',
              IsRead: false,
              NeedsReply: false,
              TriagePriority: 'Normal',
              TriageSummary: null,
              LastMessageAt: now,
            }),
          },
        ] as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity[],
        ThreadSummaries: [],
        TotalCount: 251,
        UnderlyingPageCount: 1,
        HasMoreRawRows: false,
        HasIncompletePartitions: false,
        ViewCounts: { Inbox: 2, InboxUnread: 2, NeedsReply: 1, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0 },
      };
    });
    vi.spyOn(InboxService.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [],
      ConnectedAccounts: [],
    });
    const action = new GetInboxBriefingSummaryAction();
    const actionParams: Array<{ Name: string; Type: 'Input' | 'Output' | 'Both'; Value: unknown }> = [
      { Name: 'HorizonDays', Type: 'Input', Value: 1 },
      { Name: 'MaxItems', Type: 'Input', Value: 10 },
    ];
    const r3BriefRes = await action.Run({
      Action: { ID: 'act-r3-m12', Name: 'Get Inbox Briefing Summary' } as never,
      Params: actionParams,
      Filters: [],
      ContextUser: alice,
      Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
    });
    expect(r3BriefRes.Success).toBe(true);
    expect(listThreadsShortSpy).toHaveBeenCalledTimes(2);
    const r3Summary = actionParams.find((p) => p.Name === 'BriefingSummaryJSON')?.Value as {
      TotalOpenInHorizon: number;
      HorizonCountsTruncated: boolean;
    };
    expect(r3Summary.TotalOpenInHorizon).toBe(2);
    expect(r3Summary.HorizonCountsTruncated).toBe(true);
  });

  it('Round 3 Regressions (R3-H09, R3-M07): server auto_foreground enforces cooldown & reauth pause, resumes expired throttle, and re-validates inbound capability inside lease even without AllowedDriverClasses', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');
    const fakeProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(fakeProvider);

    const svc = new InboxService();
    const slackChannel = { ID: 'ch-slack', Name: 'Slack', DisplayName: 'Slack', DriverClass: 'Slack', IsActive: true } as unknown as MJInboxChannelTypeEntity;
    const outlookChannel = { ID: 'ch-outlook', Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true } as unknown as MJInboxChannelTypeEntity;
    let activeAccount = {
      ID: ACCT_A_ID,
      ChannelTypeID: 'ch-slack',
      OwnerUserID: USER_A_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Slack Account',
      IsActive: true,
      HealthStatus: 'Healthy',
      NextBackgroundSyncAt: null,
      ProviderRetryAfterUntil: null,
      PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: ACCT_A_ID }] },
    } as unknown as MJInboxAccountEntity;

    vi.spyOn(
      svc as unknown as {
        loadAccount: () => Promise<MJInboxAccountEntity | null>;
      },
      'loadAccount',
    ).mockImplementation(async () => activeAccount);
    vi.spyOn(
      svc as unknown as {
        loadAccountWithStatus: () => Promise<{ Status: 'found'; Account: MJInboxAccountEntity }>;
      },
      'loadAccountWithStatus',
    ).mockImplementation(async () => ({ Status: 'found', Account: activeAccount }));
    vi.spyOn(
      svc as unknown as {
        loadChannelTypeWithStatus: () => Promise<{ Status: 'found'; ChannelType: MJInboxChannelTypeEntity }>;
      },
      'loadChannelTypeWithStatus',
    ).mockImplementation(async () => ({
      Status: 'found',
      ChannelType: activeAccount.ChannelTypeID === 'ch-slack' ? slackChannel : outlookChannel,
    }));
    const driverSyncSpy = vi.fn().mockResolvedValue({ SyncedThreads: 0, SyncedMessages: 0, NewMessageIDs: [], NextCursorJSON: null });
    vi.spyOn(svc.ChannelRegistry, 'ResolveDriver').mockReturnValue({ SyncAccount: driverSyncSpy } as unknown as ReturnType<typeof svc.ChannelRegistry.ResolveDriver>);

    // 1. R3-M07: Unrestricted background job (no AllowedDriverClasses) skips non-inbound Slack inside lease without calling provider!
    const slackBgRes = await svc.SyncAccount(fakeProvider, alice, ACCT_A_ID, false, { Mode: 'background' });
    expect(slackBgRes.Success).toBe(true);
    expect(slackBgRes.SyncedMessages).toBe(0);
    expect(driverSyncSpy).not.toHaveBeenCalled();

    // 2. R3-H09: auto_foreground respects active future Throttled cooldown without calling provider!
    activeAccount = {
      ...activeAccount,
      ChannelTypeID: 'ch-outlook',
      DisplayLabel: 'Alice Outlook',
      HealthStatus: 'Throttled',
      NextBackgroundSyncAt: new Date(Date.now() + 120_000),
      ProviderRetryAfterUntil: new Date(Date.now() + 120_000),
    } as unknown as MJInboxAccountEntity;
    const cooledAutoRes = await svc.SyncAccount(fakeProvider, alice, ACCT_A_ID, false, { Mode: 'auto_foreground' });
    expect(cooledAutoRes.Success).toBe(true);
    expect(driverSyncSpy).not.toHaveBeenCalled();

    // 3. R3-H09: auto_foreground pauses on Reauth Required without calling provider!
    activeAccount = {
      ...activeAccount,
      HealthStatus: 'Reauth Required',
      NextBackgroundSyncAt: null,
      ProviderRetryAfterUntil: null,
    } as unknown as MJInboxAccountEntity;
    const reauthAutoRes = await svc.SyncAccount(fakeProvider, alice, ACCT_A_ID, false, { Mode: 'auto_foreground' });
    expect(reauthAutoRes.HealthStatus).toBe('Reauth Required');
    expect(driverSyncSpy).not.toHaveBeenCalled();

    // 4. R3-H09: auto_foreground AUTOMATICALLY RESUMES an expired Throttled account!
    vi.spyOn(
      svc as unknown as { loadIncompleteIngestionMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> },
      'loadIncompleteIngestionMessageIds',
    ).mockResolvedValue({ MessageIDs: [], QueryFailed: false });
    vi.spyOn(
      svc as unknown as { loadPendingRuleRetryMessageIds: () => Promise<string[]> },
      'loadPendingRuleRetryMessageIds',
    ).mockResolvedValue([]);
    vi.spyOn(
      svc as unknown as { ReconcilePendingSnoozeMirrors: () => Promise<void> },
      'ReconcilePendingSnoozeMirrors',
    ).mockResolvedValue(undefined);
    vi.spyOn(
      svc as unknown as {
        commitAccountSyncBookkeeping: () => Promise<{ Committed: boolean; Reason: string; ShouldSendReauthNotification: boolean }>;
      },
      'commitAccountSyncBookkeeping',
    ).mockResolvedValue({ Committed: true, Reason: 'OK', ShouldSendReauthNotification: false });
    activeAccount = {
      ...activeAccount,
      HealthStatus: 'Throttled',
      NextBackgroundSyncAt: new Date(Date.now() - 60_000),
      ProviderRetryAfterUntil: new Date(Date.now() - 60_000),
    } as unknown as MJInboxAccountEntity;
    const resumedAutoRes = await svc.SyncAccount(fakeProvider, alice, ACCT_A_ID, false, { Mode: 'auto_foreground' });
    expect(resumedAutoRes.Success).toBe(true);
    expect(driverSyncSpy).toHaveBeenCalledTimes(1);
  });
});
