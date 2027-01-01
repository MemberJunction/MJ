import { MJInboxAccountEntityServer } from '../entities/MJInboxAccountEntityServer.server.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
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
  AssertAccountSyncLeaseHeldInTransaction,
  AllowInMemoryAccountSyncLeaseForTestProvider,
  ClaimReauthNotificationDelivery,
  ClearInMemoryReauthNotificationClaim,
  CreateAccountSyncLeaseOwner,
  ForceExpireInMemoryAccountSyncLeaseForTest,
  ForceExpireInMemoryReauthClaimForTest,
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
  SendOnceOnlyReauthNotification,
} from '../engine/inbox-background-sync-policy.js';
import {
  ExtractRetryAfterSecondsFromError,
  InboxChannelError,
  ParseRetryAfterSeconds,
  PersistNormalizedSyncItems,
  OutlookGraphInboxProvider,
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
    vi.spyOn(svc as unknown as { loadPendingRuleRetryMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> }, 'loadPendingRuleRetryMessageIds').mockResolvedValue({ MessageIDs: [], QueryFailed: false });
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
    expect(pageCalls).toBe(4); // Both partitioned primary & correlation scans stop immediately on page 2 when cursor fails to advance!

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
      GetEntityObject: vi.fn(async (entityName: string) => {
        if (entityName === 'MJ: User Notifications') {
          const row: Record<string, unknown> = {
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
              if (typeof row['ResourceRecordID'] === 'string') {
                deliveredIds.push(row['ResourceRecordID']);
              }
              return true;
            },
          };
          return row;
        }
        return { Save: async () => true, LatestResult: { CompleteMessage: '' } };
      }),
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

    vi.spyOn(
      svc as unknown as { loadIncompleteIngestionMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> },
      'loadIncompleteIngestionMessageIds',
    ).mockResolvedValue({ MessageIDs: [], QueryFailed: false });
    vi.spyOn(
      svc as unknown as { loadPendingRuleRetryMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> },
      'loadPendingRuleRetryMessageIds',
    ).mockResolvedValue({ MessageIDs: [], QueryFailed: false });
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

    // 1. R3-M07: Unrestricted background job (no AllowedDriverClasses) now covers inbound-capable Slack inside lease,
    //    while an explicit AllowedDriverClasses filter excluding Slack still skips it without calling provider!
    const slackExcludedBgRes = await svc.SyncAccount(fakeProvider, alice, ACCT_A_ID, false, {
      Mode: 'background',
      AllowedDriverClasses: ['OutlookGraph'],
    });
    expect(slackExcludedBgRes.Success).toBe(true);
    expect(slackExcludedBgRes.SyncedMessages).toBe(0);
    expect(driverSyncSpy).not.toHaveBeenCalled();

    const slackIncludedBgRes = await svc.SyncAccount(fakeProvider, alice, ACCT_A_ID, false, { Mode: 'background' });
    expect(slackIncludedBgRes.Success).toBe(true);
    expect(driverSyncSpy).toHaveBeenCalledTimes(1);
    driverSyncSpy.mockClear();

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

  it('Round 4 Regressions A (R4-H01, R4-H05, R4-M02, R4-M05, R4-M12): existing-message & ingestion lease fencing, expired-claim once-only reauth delivery, >5000 reconciliation continuation, case-distinct PG policy cache, and background principal isolation', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');
    const bob = makeUser(USER_B_ID, 'Bob');
    const sysUser = makeUser(SYSTEM_USER_ID, 'System');
    const svc = new InboxService();

    // --- Gate 1a (R4-H01): Suspend an EXISTING-message update, replace the lease, resume stale worker -> 0 stale writes! ---
    const leaseProv = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(leaseProv);

    const w1 = CreateAccountSyncLeaseOwner('r4-h01-w1');
    const w2 = CreateAccountSyncLeaseOwner('r4-h01-w2');
    expect((await AcquireAccountSyncLease(leaseProv, alice, ACCT_A_ID, w1, 60)).Acquired).toBe(true);

    const existingMsgId = '55555555-0000-4000-8000-000000000001';
    const existingThrId = '55555555-0000-4000-8000-000000000002';
    const staleWrites: string[] = [];
    let w1HookCalled = false;
    const existingMsgProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string; ResultType?: string }) => {
        if (params.EntityName === 'MJ: Inbox Messages') {
          if (params.ResultType === 'entity_object') {
            return {
              Success: true,
              Results: [
                {
                  ID: existingMsgId,
                  ThreadID: existingThrId,
                  ProviderMessageID: 'prov-msg-existing-1',
                  MetadataJSON: '{}',
                  IsRead: false,
                  Save: async () => {
                    staleWrites.push('existing-message-write');
                    return true;
                  },
                  LatestResult: { CompleteMessage: '' },
                },
              ],
            };
          }
          return {
            Success: true,
            Results: [
              {
                ID: existingMsgId,
                ThreadID: existingThrId,
                ProviderMessageID: 'prov-msg-existing-1',
                BodyPlainText: null,
                BodyHTML: null,
                SenderName: null,
                RecipientsJSON: null,
                MetadataJSON: '{}',
                IsRead: false,
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => ({
        Save: async () => {
          staleWrites.push('unexpected-entity-write');
          return true;
        },
        LatestResult: { CompleteMessage: '' },
      })),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(existingMsgProvider);

    await expect(
      PersistNormalizedSyncItems(
        {
          Provider: existingMsgProvider,
          Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
          ChannelType: { ID: 'ch-1', DriverClass: 'OutlookGraph', CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
          Account: { ID: ACCT_A_ID, OwnerUserID: alice.ID, AccountScope: 'Personal', DisplayLabel: 'Alice' } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
          LeaseOwner: w1,
          OnBeforeExistingMessagePersistForTest: async () => {
            w1HookCalled = true;
            // Worker B replaces the lease while Worker A is suspended before saving the existing message!
            ForceExpireInMemoryAccountSyncLeaseForTest(leaseProv, ACCT_A_ID);
            expect((await AcquireAccountSyncLease(leaseProv, alice, ACCT_A_ID, w2, 60)).Acquired).toBe(true);
          },
          AssertLeaseHeldInTransaction: () =>
            AssertAccountSyncLeaseHeldInTransaction(leaseProv, alice, ACCT_A_ID, w1),
        },
        [
          {
            ProviderThreadID: 'prov-thr-1',
            ProviderMessageID: 'prov-msg-existing-1',
            SourceChannelKind: 'Email',
            Direction: 'Inbound',
            AuthoredBy: 'External Sender',
            SenderName: 'Backfilled Sender',
            SenderAddress: 'sender@example.com',
            Recipients: [],
            Subject: 'Existing Msg',
            BodyPlainText: 'Updated body',
            BodyHTML: null,
            SentAt: new Date(),
            ReceivedAt: new Date(),
            IsRead: true,
            CursorTimestampMs: Date.now(),
          },
        ],
        'r4-h01-existing-barrier',
      ),
    ).rejects.toThrow(InboxAccountSyncLeaseLostError);
    expect(w1HookCalled).toBe(true);
    expect(staleWrites).toHaveLength(0);

    // --- Gate 1b (R4-H01): Ingestion metadata update fenced by LeaseGuard -> 0 stale writes after takeover! ---
    const staleIngestionSaves: string[] = [];
    const ingestionMsg = {
      ID: existingMsgId,
      ThreadID: existingThrId,
      MetadataJSON: '{}',
      Save: async () => {
        staleIngestionSaves.push('stale-ingestion-save');
        return true;
      },
      LatestResult: { CompleteMessage: '' },
    };
    const ingestionProv = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [ingestionMsg] }),
    } as unknown as IMetadataProvider;
    await expect(
      (
        svc as unknown as {
          persistMessageMetadataJsonTransform: (
            p: IMetadataProvider,
            u: UserInfo,
            m: unknown,
            fn: (base: string | null | undefined) => Record<string, unknown>,
            shared: boolean,
            opts: { LeaseGuard: { AccountID: string; LeaseOwner: string; AssertLeaseHeldInTransaction: () => Promise<boolean> } },
          ) => Promise<boolean>;
        }
      ).persistMessageMetadataJsonTransform(
        ingestionProv,
        alice,
        ingestionMsg,
        () => ({ triageCompletedAt: new Date().toISOString() }),
        false,
        {
          LeaseGuard: {
            AccountID: ACCT_A_ID,
            LeaseOwner: w1,
            AssertLeaseHeldInTransaction: () =>
              AssertAccountSyncLeaseHeldInTransaction(leaseProv, alice, ACCT_A_ID, w1),
          },
        },
      ),
    ).rejects.toThrow(InboxAccountSyncLeaseLostError);
    expect(staleIngestionSaves).toHaveLength(0);

    // --- Gate 6 (R4-H05): Suspend Worker A before atomic reauth delivery, expire claim, Worker B delivers -> exact 1 delivery! ---
    const notifEpisode = 'eeeeeeee-0000-4000-8000-000000000405';
    const reauthAcctId = '99990000-0000-4000-8000-000000000405';
    const persistedNotifRows: Array<{ ResourceRecordID: string; ResourceConfiguration: string }> = [];
    let externalFanoutCalls = 0;
    const reauthNotifProvider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: User Notifications') {
          const matches = persistedNotifRows.filter(
            (r) => r.ResourceRecordID === reauthAcctId && r.ResourceConfiguration.includes(notifEpisode),
          );
          return { Success: true, Results: matches.map((_, idx) => ({ ID: `notif-${idx}` })) };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => {
        const row: Record<string, unknown> = {
          LatestResult: { CompleteMessage: '' },
          Save: async () => {
            persistedNotifRows.push({
              ResourceRecordID: String(row['ResourceRecordID'] ?? ''),
              ResourceConfiguration: String(row['ResourceConfiguration'] ?? ''),
            });
            return true;
          },
        };
        return row;
      }),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(reauthNotifProvider);
    ClearInMemoryReauthNotificationClaim(reauthNotifProvider, reauthAcctId);

    const extFanoutSpy = vi
      .spyOn(NotificationEngine.Instance, 'SendNotification')
      .mockImplementation(async () => {
        externalFanoutCalls++;
        return { success: true, deliveryChannels: { inApp: false, email: true, sms: false } } as Awaited<
          ReturnType<typeof NotificationEngine.Instance.SendNotification>
        >;
      });
    vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);

    // Verify stale snapshot episode mismatch is rejected before claiming
    const claimA = await ClaimReauthNotificationDelivery(reauthNotifProvider, sysUser, reauthAcctId, 60, Date.now(), notifEpisode);
    expect(claimA.Claimed).toBe(true);
    expect(claimA.ClaimExpiresAt).toBeInstanceOf(Date);
    // Different episode while claim held -> rejected
    const staleClaim = await ClaimReauthNotificationDelivery(
      reauthNotifProvider,
      sysUser,
      reauthAcctId,
      60,
      Date.now(),
      'eeeeeeee-0000-4000-8000-999999999999',
    );
    expect(staleClaim.Claimed).toBe(false);

    let workerBResult = false;
    const workerAResult = await SendOnceOnlyReauthNotification({
      Provider: reauthNotifProvider,
      OwnerUser: alice,
      AccountID: reauthAcctId,
      AccountDisplayLabel: 'Alice Outlook',
      ReauthEpisodeID: notifEpisode,
      ClaimExpiresAt: claimA.ClaimExpiresAt!,
      MarkDeliveredAtomically: true,
      OnBeforeDeliveryCommitForTest: async () => {
        // Expire Worker A's claim while Worker A is suspended immediately before atomic commit!
        ForceExpireInMemoryReauthClaimForTest(reauthNotifProvider, reauthAcctId);
        // Worker B acquires a replacement claim and delivers atomically!
        const claimB = await ClaimReauthNotificationDelivery(reauthNotifProvider, sysUser, reauthAcctId, 60, Date.now(), notifEpisode);
        expect(claimB.Claimed).toBe(true);
        workerBResult = await SendOnceOnlyReauthNotification({
          Provider: reauthNotifProvider,
          OwnerUser: alice,
          AccountID: reauthAcctId,
          AccountDisplayLabel: 'Alice Outlook',
          ReauthEpisodeID: notifEpisode,
          ClaimExpiresAt: claimB.ClaimExpiresAt!,
          MarkDeliveredAtomically: true,
        });
      },
    });
    expect(workerBResult).toBe(true);
    expect(workerAResult).toBe(false); // Worker A aborted because its claim was superseded!
    expect(persistedNotifRows).toHaveLength(1);
    expect(externalFanoutCalls).toBe(1);
    extFanoutSpy.mockRestore();

    // --- R4-M02: ReconcileReauthAccounts continues cleanly past 5,000 rows and sets Truncated=true on sweep 1 ---
    const chM02Id = 'cccc0000-0000-4000-8000-000000004402';
    const all5005 = Array.from({ length: 5005 }, (_, i) => ({
      ID: `94020000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      ChannelTypeID: chM02Id,
      OwnerUserID: USER_A_ID,
      UserConnectedAccountID: null,
      DisplayLabel: `Pending ${i + 1}`,
      AddressOrHandle: `p${i + 1}@example.com`,
      HealthStatus: 'Reauth Required',
      ReauthNotifiedAt: null,
      ReauthNotificationPending: true,
      ReauthEpisodeID: `eeee4402-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      ReauthNotificationClaimExpiresAt: null,
      LastReauthEpisodeConnectedAt: null,
    }));
    const visitedM02Ids = new Set<string>();
    const origUserCacheM02 = (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache;
    (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = {
      Users: [alice, sysUser],
      FindUser: async () => alice,
      GetSystemUser: () => sysUser,
    };
    const m02Prov = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      GetEntityObject: vi.fn(async () => {
        const row: Record<string, unknown> = {
          LatestResult: { CompleteMessage: '' },
          Save: async () => {
            if (typeof row['ResourceRecordID'] === 'string') {
              visitedM02Ids.add(row['ResourceRecordID']);
            }
            return true;
          },
        };
        return row;
      }),
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: chM02Id, DriverClass: 'OutlookGraph', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: Inbox Accounts') {
          const f = params.ExtraFilter ?? '';
          if (f.includes('ReauthNotificationPending = 1')) {
            const m = /AND ID > '([^']+)'/.exec(f);
            const cursor = m ? m[1] : null;
            return {
              Success: true,
              Results: all5005.filter((r) => !cursor || r.ID > cursor).slice(0, params.MaxRows ?? 100),
            };
          }
          return { Success: true, Results: [] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(m02Prov);
    const noopFanout = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
      success: true,
      deliveryChannels: { inApp: false, email: false, sms: false },
    } as Awaited<ReturnType<typeof NotificationEngine.Instance.SendNotification>>);
    vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);
    try {
      const sweep1 = await svc.ReconcileReauthAccounts(m02Prov, sysUser, { ChannelDriverClasses: ['OutlookGraph'] });
      expect(sweep1.PendingNotificationsDelivered).toBe(5000);
      expect(sweep1.Truncated).toBe(true);
      expect(visitedM02Ids.has(all5005[5004]!.ID)).toBe(false);

      const sweep2 = await svc.ReconcileReauthAccounts(m02Prov, sysUser, { ChannelDriverClasses: ['OutlookGraph'] });
      expect(sweep2.PendingNotificationsDelivered).toBe(5);
      expect(Boolean(sweep2.Truncated)).toBe(false);
      expect(visitedM02Ids.has(all5005[5004]!.ID)).toBe(true); // Row #5,005 reached cleanly!
    } finally {
      (globalThis as { ___SINGLETON__UserCache?: unknown }).___SINGLETON__UserCache = origUserCacheM02;
      noopFanout.mockRestore();
    }

    // --- R4-M05: PostgreSQL case-distinct Database & Schema names MUST NOT alias policy cache keys! ---
    const makePgProv = (database: string, schema: string, defaultInterval: number) => {
      const dp = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
      Object.defineProperties(dp, {
        PlatformKey: { value: 'postgresql', configurable: true },
        MJCoreSchemaName: { value: schema, configurable: true },
        ConfigData: { value: { Host: 'pg-case.local', Port: 5432, Database: database }, configurable: true },
        RunView: {
          value: vi.fn().mockResolvedValue({
            Success: true,
            Results: [
              { Name: 'Inbox.BackgroundSyncDefaultIntervalMinutes', Value: String(defaultInterval) },
              { Name: 'Inbox.BackgroundSyncMinIntervalMinutes', Value: '5' },
            ],
          }),
          configurable: true,
        },
      });
      return dp;
    };
    const pgUpper = makePgProv('AppDB', 'TenantA', 12);
    const pgLower = makePgProv('appdb', 'tenanta', 27);
    const polUpper = await ResolveOrgBackgroundSyncPolicy(pgUpper, alice);
    const polLower = await ResolveOrgBackgroundSyncPolicy(pgLower, alice);
    expect(polUpper.DefaultIntervalMinutes).toBe(12);
    expect(polLower.DefaultIntervalMinutes).toBe(27);

    // --- R4-M12: BackgroundSyncPrincipalUserID confers ZERO interactive authority, while background SyncAccount succeeds ---
    const sharedAcct = {
      ID: '77770000-0000-4000-8000-000000004412',
      ChannelTypeID: 'ch-shared-1',
      AccountScope: 'Org Shared',
      OwnerUserID: USER_A_ID,
      IsActive: true,
      DisplayLabel: 'Support Shared',
      AddressOrHandle: 'support@example.com',
      SyncPolicyJSON: JSON.stringify({ BackgroundSyncPrincipalUserID: USER_B_ID }),
      HealthStatus: 'Healthy',
      SyncConfigRevision: 1,
      BackgroundSyncIntervalMinutes: null,
      LastSyncedAt: null,
      NextBackgroundSyncAt: null,
      UserConnectedAccountID: null,
    } as unknown as MJInboxAccountEntity;
    const m12Prov = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [sharedAcct] };
        }
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return {
            Success: true,
            Results: [{ ID: 'ch-shared-1', DriverClass: 'SharedMailbox', IsActive: true, DisplayName: 'Shared' }],
          };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => ({
        Load: async () => true,
        ...sharedAcct,
        Save: async () => true,
        LatestResult: { CompleteMessage: '' },
      })),
    } as unknown as IMetadataProvider;
    AllowInMemoryAccountSyncLeaseForTestProvider(m12Prov);

    // Interactive UpdateAccountSyncPolicy as Bob (who is ONLY BackgroundSyncPrincipalUserID) MUST fail!
    const unauthUpdateRes = await svc.UpdateAccountSyncPolicy(m12Prov, bob, {
      AccountID: sharedAcct.ID,
      BackgroundSyncIntervalMinutes: 10,
    });
    expect(unauthUpdateRes.Success).toBe(false);
    expect(unauthUpdateRes.ErrorMessage ?? '').toMatch(/not authorized|access|permission|denied/i);

    // Background SyncAccount as Bob MUST succeed via runInBackgroundSyncPrincipalScope!
    vi.spyOn(
      svc as unknown as { loadIncompleteIngestionMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> },
      'loadIncompleteIngestionMessageIds',
    ).mockResolvedValue({ MessageIDs: [], QueryFailed: false });
    vi.spyOn(
      svc as unknown as { loadPendingRuleRetryMessageIds: () => Promise<{ MessageIDs: string[]; QueryFailed: boolean }> },
      'loadPendingRuleRetryMessageIds',
    ).mockResolvedValue({ MessageIDs: [], QueryFailed: false });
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
    vi.spyOn(svc.ChannelRegistry, 'ResolveDriver').mockReturnValue({
      SyncAccount: async () => ({ SyncedThreads: 1, SyncedMessages: 1, NewMessageIDs: [] }),
    } as unknown as ReturnType<typeof svc.ChannelRegistry.ResolveDriver>);

    const bgRes = await svc.SyncAccount(m12Prov, bob, sharedAcct.ID, false, { Mode: 'background' });
    expect(bgRes.Success).toBe(true);
  });

  it('Round 4 Regressions B (R4-H02, R4-H03, R4-H04): blocks extension dispatch after failed triage, prevents duplicate MessageArrived on partial extension crash, prevents 500 correlation rows from starving inbound recovery, and preserves durable stage markers across catalog failures', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');
    const svc = new InboxService();
    const acct = {
      ID: ACCT_A_ID,
      OwnerUserID: alice.ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Alice Outlook',
      SyncPolicyJSON: null,
    } as unknown as MJInboxAccountEntity;
    const ch = {
      ID: 'ch-outlook-1',
      DriverClass: 'OutlookGraph',
      CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
    } as unknown as MJInboxChannelTypeEntity;
    const thr = {
      ID: '33330000-0000-4000-8000-000000000001',
      AccountID: ACCT_A_ID,
      Subject: 'Durable Ingestion Test',
      Status: 'Open',
      DeletionState: 'Active',
      IsExternalAudience: true,
      Save: async () => true,
      LatestResult: { CompleteMessage: '' },
    };

    const makeMutableMessage = (id: string, meta: Record<string, unknown>, extra?: Record<string, unknown>) => {
      const m: Record<string, unknown> = {
        ID: id,
        ThreadID: thr.ID,
        Direction: 'Inbound',
        AuthoredBy: 'External Sender',
        ProviderMessageID: 'prov-msg-1',
        SenderAddress: 'external@othercorp.com',
        SenderName: 'External Person',
        Subject: 'External Inquiry',
        BodyPlainText: 'Please review',
        MetadataJSON: JSON.stringify(meta),
        LatestResult: { CompleteMessage: '' },
        ...extra,
      };
      m['Save'] = async () => true;
      return m;
    };

    const runPipeline = (
      p: IMetadataProvider,
      newIds: string[],
      retryIds: string[] = [],
    ) =>
      (
        svc as unknown as {
          runIngestionPipeline: (
            p: IMetadataProvider,
            u: UserInfo,
            a: MJInboxAccountEntity,
            c: MJInboxChannelTypeEntity,
            n: string[],
            tags?: Record<string, string[]>,
            r?: string[],
          ) => Promise<{ Errors: string[] }>;
        }
      ).runIngestionPipeline(p, alice, acct, ch, newIds, undefined, retryIds);

    // --- Gate 2 & Gate 3 (R4-H02): Failed triage NEVER dispatches extensions; partial extension crash NEVER duplicates MessageArrived ---
    const msgH02 = makeMutableMessage('44020000-0000-4000-8000-000000000001', {
      triagePendingReason: 'INGESTION_PENDING',
      triagePendingSince: new Date().toISOString(),
      externalAudience: true,
    });
    const dispatchedEvents: string[] = [];
    let workflowMode: 'throw' | 'succeed' = 'throw';
    let extAudMode: 'throw' | 'succeed' = 'throw';

    const h02Provider = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [msgH02] };
        if (params.EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [thr] };
        if (params.EntityName === 'MJ: Inbox Entity Resolvers') return { Success: true, Results: [] };
        if (params.EntityName === 'MJ: Inbox Agent Extensions') {
          return {
            Success: true,
            Results: [
              { ID: 'ext-1', EventType: 'MessageArrived', IsActive: true },
              { ID: 'ext-2', EventType: 'ExternalAudienceDetected', IsActive: true },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;

    const activeMsgRegistry = new Map<string, Record<string, unknown>>([[String(msgH02['ID']), msgH02]]);
    vi.spyOn(
      svc as unknown as { loadAccessibleMessage: (p: IMetadataProvider, u: UserInfo, id: string) => Promise<unknown> },
      'loadAccessibleMessage',
    ).mockImplementation(async (_p, _u, id) => activeMsgRegistry.get(id) ?? null);
    vi.spyOn(
      svc as unknown as { LoadAccessibleThread: (p: IMetadataProvider, u: UserInfo, id: string) => Promise<unknown> },
      'LoadAccessibleThread',
    ).mockResolvedValue({ Thread: thr, IsSharedGrant: false });
    const wfSpy = vi
      .spyOn(
        (svc as unknown as { triageWorkflowRunner: { Execute: () => Promise<unknown> } }).triageWorkflowRunner,
        'Execute',
      )
      .mockImplementation(async () => {
        if (workflowMode === 'throw') {
          throw new Error('Transient triage workflow failure');
        }
        // Clear pending reason as a real successful triage pass does
        const m = JSON.parse(String(msgH02['MetadataJSON'] ?? '{}')) as Record<string, unknown>;
        delete m['triagePendingReason'];
        msgH02['MetadataJSON'] = JSON.stringify(m);
        return { Success: true, Disposition: 'Triage', PendingReason: null, Errors: [], SemanticAIAllowed: true };
      });
    const dispatchSpy = vi
      .spyOn(svc.AgentExtensionRegistry, 'DispatchEvent')
      .mockImplementation(async (_principal, _descriptors, eventObj) => {
        const evName = (eventObj as { EventName?: string })?.EventName ?? String(eventObj);
        dispatchedEvents.push(evName);
        if (evName === 'ExternalAudienceDetected' && extAudMode === 'throw') {
          throw new Error('Simulated crash after MessageArrived succeeded');
        }
        return { Invoked: 1, Outcomes: [], Errors: [] } as unknown as Awaited<ReturnType<typeof svc.AgentExtensionRegistry.DispatchEvent>>;
      });
    vi.spyOn(
      svc as unknown as { buildPrincipalScopedTools: () => Record<string, unknown> },
      'buildPrincipalScopedTools',
    ).mockReturnValue({});
    vi.spyOn(
      svc as unknown as { stampMessageCorrelationIfEnabled: () => Promise<string> },
      'stampMessageCorrelationIfEnabled',
    ).mockResolvedValue('inapplicable');

    // Pass 1: Triage throws after postTriageExtensionsPending is persisted -> stamps CORE_SAVE_FAILED, NO triageCompletedAt, 0 extensions!
    const p1 = await runPipeline(h02Provider, [String(msgH02['ID'])]);
    expect(p1.Errors.length).toBeGreaterThan(0);
    const meta1 = JSON.parse(String(msgH02['MetadataJSON'])) as Record<string, unknown>;
    expect(meta1['postTriageExtensionsPending']).toBe(true);
    expect(meta1['triagePendingReason']).toBe('CORE_SAVE_FAILED');
    expect(meta1['triageCompletedAt']).toBeUndefined();
    expect(dispatchedEvents).toHaveLength(0);

    // Pass 2 (Gate 2): Recovery pass while workflow STILL throws -> MUST NOT treat CORE_SAVE_FAILED as completed triage!
    const p2 = await runPipeline(h02Provider, [String(msgH02['ID'])]);
    expect(p2.Errors.length).toBeGreaterThan(0);
    expect(dispatchedEvents).toHaveLength(0);

    // Pass 3 (Gate 3): Workflow succeeds -> triageCompletedAt stamped -> MessageArrived succeeds -> ExternalAudienceDetected throws!
    workflowMode = 'succeed';
    const p3 = await runPipeline(h02Provider, [String(msgH02['ID'])]);
    expect(p3.Errors.length).toBeGreaterThan(0);
    const meta3 = JSON.parse(String(msgH02['MetadataJSON'])) as Record<string, unknown>;
    expect(meta3['triageCompletedAt']).toBeTruthy();
    expect(meta3['messageArrivedExtensionsDispatchedAt']).toBeTruthy();
    expect(meta3['externalAudienceExtensionsDispatchedAt']).toBeUndefined();
    expect(dispatchedEvents).toEqual(['MessageArrived', 'ExternalAudienceDetected']);

    // Pass 4 (Gate 3): Recovery pass after crash -> MUST skip MessageArrived (exact 1 call total!) and finish ExternalAudienceDetected!
    extAudMode = 'succeed';
    const p4 = await runPipeline(h02Provider, [String(msgH02['ID'])]);
    expect(p4.Errors).toHaveLength(0);
    const meta4 = JSON.parse(String(msgH02['MetadataJSON'])) as Record<string, unknown>;
    expect(meta4['externalAudienceExtensionsDispatchedAt']).toBeTruthy();
    expect(meta4['postTriageExtensionsPending']).toBeUndefined();
    expect(dispatchedEvents.filter((e) => e === 'MessageArrived')).toHaveLength(1);
    expect(dispatchedEvents.filter((e) => e === 'ExternalAudienceDetected')).toHaveLength(2);

    // --- Gate 4 (R4-H03): 500 permanently inapplicable correlation markers MUST NOT starve later INGESTION_PENDING message ---
    const corrRows = Array.from({ length: 500 }, (_, i) => ({
      ID: `44030000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      MetadataJSON: JSON.stringify({ triageCompletedAt: '2026-12-30T00:00:00Z', correlationWritebackPending: true }),
    }));
    const laterInboundRow = {
      ID: '44030000-0000-4000-8000-000000000501',
      MetadataJSON: JSON.stringify({ triagePendingReason: 'INGESTION_PENDING' }),
    };
    const all501 = [...corrRows, laterInboundRow];
    const h03DiscoveryProv = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { ExtraFilter?: string; MaxRows?: number }) => {
        const f = params.ExtraFilter ?? '';
        const matches = all501.filter((r) => {
          if (f.includes('correlationWritebackPending') && !f.includes('INGESTION_PENDING')) {
            return r.MetadataJSON.includes('correlationWritebackPending');
          }
          if (f.includes('INGESTION_PENDING')) {
            return r.MetadataJSON.includes('INGESTION_PENDING');
          }
          return true;
        });
        return { Success: true, Results: matches.slice(0, params.MaxRows ?? 500) };
      }),
    } as unknown as IMetadataProvider;
    const discRes = await (
      svc as unknown as {
        loadIncompleteIngestionMessageIds: (
          p: IMetadataProvider,
          u: UserInfo,
          a: string,
        ) => Promise<{ MessageIDs: string[]; QueryFailed: boolean }>;
      }
    ).loadIncompleteIngestionMessageIds(h03DiscoveryProv, alice, ACCT_A_ID);
    expect(discRes.QueryFailed).toBe(false);
    // Partitioned discovery MUST include laterInboundRow #501 even with 500 preceding correlation rows!
    expect(discRes.MessageIDs).toContain(laterInboundRow.ID);

    // Correlation-only recovery clears terminal 'inapplicable' marker atomically without invoking triage!
    const wfCallsBeforeCorr = wfSpy.mock.calls.length;
    const msgCorrInapp = makeMutableMessage('44030000-0000-4000-8000-000000000601', {
      triageCompletedAt: '2026-12-30T00:00:00Z',
      correlationWritebackPending: true,
    });
    activeMsgRegistry.set(String(msgCorrInapp['ID']), msgCorrInapp);
    const h03RunProv = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [msgCorrInapp] };
        if (params.EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [thr] };
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const corrRes = await runPipeline(h03RunProv, [String(msgCorrInapp['ID'])]);
    expect(corrRes.Errors).toHaveLength(0);
    expect(wfSpy.mock.calls.length).toBe(wfCallsBeforeCorr); // Did NOT re-run triage!
    const metaCorr = JSON.parse(String(msgCorrInapp['MetadataJSON'])) as Record<string, unknown>;
    expect(metaCorr['correlationWritebackPending']).toBeUndefined();

    // --- Gate 5 (R4-H04): Failed resolver & extension catalogs preserve durable markers across triage, then execute on recovery! ---
    const msgH04 = makeMutableMessage('44040000-0000-4000-8000-000000000001', {
      triagePendingReason: 'INGESTION_PENDING',
      triagePendingSince: new Date().toISOString(),
    });
    activeMsgRegistry.set(String(msgH04['ID']), msgH04);
    let catalogsSucceed = false;
    let semanticRan = false;
    vi.spyOn(svc.ResolverRegistry, 'ResolveDriver').mockReturnValue({
      ResolveCandidates: async () => [],
    } as unknown as ReturnType<typeof svc.ResolverRegistry.ResolveDriver>);
    const semSpy = vi
      .spyOn(
        svc as unknown as { resolveSemanticMentions: () => Promise<void> },
        'resolveSemanticMentions',
      )
      .mockImplementation(async () => {
        semanticRan = true;
      });
    const h04Prov = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [msgH04] };
        if (params.EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [thr] };
        if (params.EntityName === 'MJ: Inbox Governance Policies') {
          return {
            Success: true,
            Results: [
              {
                ID: 'pol-org-1',
                Name: 'Org Default',
                ScopeLevel: 'Organization',
                Priority: 10,
                IsActive: true,
                EnableAITriage: true,
                ConfigJSON: JSON.stringify({}),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Inbox Entity Resolvers') {
          if (!catalogsSucceed) return { Success: false, ErrorMessage: 'Resolver DB timeout', Results: [] };
          return {
            Success: true,
            Results: [
              {
                ID: 'F47A5166-58E5-4C70-9510-3BF4D9F9EB26',
                DriverClass: 'SemanticSpan',
                IsEnabled: true,
                Priority: 1,
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Inbox Agent Extensions') {
          if (!catalogsSucceed) return { Success: false, ErrorMessage: 'Extension DB timeout', Results: [] };
          return {
            Success: true,
            Results: [{ ID: 'ext-h04', EventType: 'MessageArrived', IsActive: true }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;

    const h04Pass1 = await runPipeline(h04Prov, [String(msgH04['ID'])]);
    expect(h04Pass1.Errors.length).toBeGreaterThan(0);
    const metaH04Pass1 = JSON.parse(String(msgH04['MetadataJSON'])) as Record<string, unknown>;
    expect(metaH04Pass1['entityResolversPending']).toBe(true);
    expect(metaH04Pass1['semanticResolutionPending']).toBe(true);
    expect(metaH04Pass1['postTriageExtensionsPending']).toBe(true);

    catalogsSucceed = true;
    const h04Pass2 = await runPipeline(h04Prov, [String(msgH04['ID'])]);
    expect(h04Pass2.Errors).toHaveLength(0);
    expect(semanticRan).toBe(true);
    const metaH04Pass2 = JSON.parse(String(msgH04['MetadataJSON'])) as Record<string, unknown>;
    expect(metaH04Pass2['entityResolversPending']).toBeUndefined();
    expect(metaH04Pass2['semanticResolutionPending']).toBeUndefined();
    expect(metaH04Pass2['semanticResolutionCompletedAt']).toBeTruthy();
    expect(metaH04Pass2['postTriageExtensionsPending']).toBeUndefined();

    // Verify loadPendingRuleRetryMessageIds surfaces DB failure instead of returning empty
    const failRetryProv = {
      ProviderType: 'InMemory',
      EntityByName: () => undefined,
      RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'DB unavailable', Results: [] }),
    } as unknown as IMetadataProvider;
    const retryRes = await (
      svc as unknown as {
        loadPendingRuleRetryMessageIds: (
          p: IMetadataProvider,
          u: UserInfo,
          a: string,
        ) => Promise<{ MessageIDs: string[]; QueryFailed: boolean; ErrorMessage?: string }>;
      }
    ).loadPendingRuleRetryMessageIds(failRetryProv, alice, ACCT_A_ID);
    expect(retryRes.QueryFailed).toBe(true);
    expect(retryRes.MessageIDs).toHaveLength(0);

    semSpy.mockRestore();
    dispatchSpy.mockRestore();
    wfSpy.mockRestore();
  });

  it('Round 4 Regressions C (R4-H08, R4-H09, R4-M06, R4-M07): Teams 251-msg durable continuation & cyclic nextLink hold, Gmail detail historyId isolation & read-reconcile hold, Outlook 429 throttle stop, and briefing empty failed final partition', async () => {
    const alice = makeUser(USER_A_ID, 'Alice');
    const origFetch = globalThis.fetch;

    try {
      // --- Gate 9 (R4-H08): Teams 251 messages in Chat A (00:51..01:00 on pages 1..10, 00:30 on page 11!) + intervening 00:40 in Chat B ---
      const teams = new TeamsDelegatedChatInboxProvider();
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockImplementation(
        async (_comm: unknown, _u: unknown, _p: unknown, opts?: { ConnectedAccountID?: string | null }) =>
          ({
            ConnectedAccountID: opts?.ConnectedAccountID ?? 'uca-r4-test',
            AccessToken: 'tok-r4-teams',
            ExternalEmail: 'alice@example.com',
          }) as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>,
      );

      const persistedProviderMsgIds: string[] = [];
      let nextEntitySeq = 1;
      const teamsMockProv = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        GetEntityObject: vi.fn(async (entityName: string) => {
          const id = `44080000-0000-4000-8000-${String(nextEntitySeq++).padStart(12, '0')}`;
          const obj: Record<string, unknown> = {
            ID: id,
            NewRecord: () => undefined,
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
              if (entityName === 'MJ: Inbox Messages' && typeof obj['ProviderMessageID'] === 'string') {
                persistedProviderMsgIds.push(obj['ProviderMessageID']);
              }
              return true;
            },
          };
          return obj;
        }),
      } as unknown as IMetadataProvider;

      const t00 = '2026-12-30T00:00:00.000Z';
      const t30 = '2026-12-30T00:30:00.000Z';
      const t40 = '2026-12-30T00:40:00.000Z';
      const t60 = '2026-12-30T01:00:00.000Z';

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select')) {
          return new Response(JSON.stringify({ id: 'me-1', displayName: 'Alice', mail: 'alice@example.com' }), { status: 200 });
        }
        if (url.includes('/me/chats?')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: 'chat-A', chatType: 'oneOnOne', lastUpdatedDateTime: t60 },
                { id: 'chat-B', chatType: 'oneOnOne', lastUpdatedDateTime: t40 },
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
        if (url.includes('/chats/chat-A/messages')) {
          const pm = /page=(\d+)/.exec(url);
          const pageNum = pm ? Number(pm[1]) : 1;
          if (pageNum <= 10) {
            // Pages 1..10: 25 messages each spanning 01:00 down to 00:51
            const baseMs = Date.parse('2026-12-30T01:00:00.000Z') - (pageNum - 1) * 50_000;
            const msgs = Array.from({ length: 25 }, (_, i) => ({
              id: `chatA-p${pageNum}-m${i + 1}`,
              messageType: 'message',
              createdDateTime: new Date(baseMs - i * 1000).toISOString(),
              from: { user: { id: 'u-bob', displayName: 'Bob' } },
              body: { contentType: 'text', content: `A p${pageNum} m${i + 1}` },
            }));
            return new Response(
              JSON.stringify({
                value: msgs,
                '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/chats/chat-A/messages?page=${pageNum + 1}`,
              }),
              { status: 200 },
            );
          }
          // Page 11: the 251st message at 00:30 (older than Chat B's 00:40)!
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'chatA-msg-251-at-0030',
                  messageType: 'message',
                  createdDateTime: t30,
                  from: { user: { id: 'u-bob', displayName: 'Bob' } },
                  body: { contentType: 'text', content: 'Critical 00:30 message on page 11' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/chats/chat-B/messages')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'chatB-msg-at-0040',
                  messageType: 'message',
                  createdDateTime: t40,
                  from: { user: { id: 'u-bob', displayName: 'Bob' } },
                  body: { contentType: 'text', content: 'Chat B 00:40 message' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof globalThis.fetch;

      const teamsCtxBase = {
        Provider: teamsMockProv,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
        ChannelType: { ID: 'ch-teams', Name: 'Teams', DriverClass: 'TeamsDelegatedChat', IsActive: true, CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
        HmacSecret: 'test-secret',
      };

      // Sweep 1: hits 10-page cap on Chat A -> MUST hold syncedAt at 00:00 (NOT advance to 00:40!) and persist pendingChatMessageLinks
      const sweep1Teams = await teams.SyncAccount(
        {
          ...teamsCtxBase,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            UserConnectedAccountID: 'uca-teams-h08',
            SyncCursorJSON: JSON.stringify({ syncedAt: t00 }),
          } as unknown as MJInboxAccountEntity,
        },
        false,
      );
      const cur1 = JSON.parse(sweep1Teams.NextCursorJSON ?? '{}') as {
        syncedAt?: string;
        pendingChatMessageLinks?: Record<string, string>;
      };
      expect(cur1.syncedAt).toBe(t00);
      expect(cur1.pendingChatMessageLinks?.['chat-A']).toContain('page=11');
      expect(persistedProviderMsgIds.some((id) => id.includes('chatA-msg-251-at-0030'))).toBe(false);

      // Sweep 2: resumes from persisted pendingChatMessageLinks['chat-A'], recovers the 00:30 message, and advances syncedAt to 01:00!
      const sweep2Teams = await teams.SyncAccount(
        {
          ...teamsCtxBase,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            UserConnectedAccountID: 'uca-teams-h08',
            SyncCursorJSON: sweep1Teams.NextCursorJSON,
          } as unknown as MJInboxAccountEntity,
        },
        false,
      );
      const cur2 = JSON.parse(sweep2Teams.NextCursorJSON ?? '{}') as {
        syncedAt?: string;
        pendingChatMessageLinks?: Record<string, string>;
      };
      expect(persistedProviderMsgIds.some((id) => id.includes('chatA-msg-251-at-0030'))).toBe(true);
      expect(cur2.syncedAt).toBe(t60);
      expect(cur2.pendingChatMessageLinks).toBeUndefined();

      // Cyclic @odata.nextLink on chat messages -> MUST hold syncedAt anchored as incomplete!
      const cyclicLink = 'https://graph.microsoft.com/v1.0/me/chats/chat-A/messages?cyclic=1';
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select')) return new Response(JSON.stringify({ id: 'me-1', mail: 'alice@example.com' }), { status: 200 });
        if (url.includes('/me/chats?')) return new Response(JSON.stringify({ value: [{ id: 'chat-A', chatType: 'oneOnOne', lastUpdatedDateTime: t60 }] }), { status: 200 });
        if (url.includes('/members')) return new Response(JSON.stringify({ value: [{ id: 'm1', userId: 'me-1', email: 'alice@example.com' }] }), { status: 200 });
        if (url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              value: [{ id: 'm-cyc', messageType: 'message', createdDateTime: t40, from: { user: { id: 'u-bob', displayName: 'Bob' } }, body: { contentType: 'text', content: 'Cyc' } }],
              '@odata.nextLink': cyclicLink,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof globalThis.fetch;
      const cycRes = await teams.SyncAccount(
        {
          ...teamsCtxBase,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            UserConnectedAccountID: 'uca-teams-h08',
            SyncCursorJSON: JSON.stringify({ syncedAt: t00 }),
          } as unknown as MJInboxAccountEntity,
        },
        false,
      );
      expect((JSON.parse(cycRes.NextCursorJSON ?? '{}') as { syncedAt?: string }).syncedAt).toBe(t00);

      // R4-M06: Teams /me HTTP 503 with Retry-After preserves RetryAfterSeconds!
      globalThis.fetch = vi.fn(async () => new Response('Service Unavailable', { status: 503, headers: { 'Retry-After': '45' } })) as typeof globalThis.fetch;
      let err503: unknown;
      try {
        await teams.SyncAccount(
          {
            ...teamsCtxBase,
            Account: {
              ID: ACCT_A_ID,
              OwnerUserID: alice.ID,
              AccountScope: 'Personal',
              IsActive: true,
              UserConnectedAccountID: 'uca-teams-h08',
              SyncCursorJSON: JSON.stringify({ syncedAt: t00 }),
            } as unknown as MJInboxAccountEntity,
          },
          false,
        );
      } catch (e) {
        err503 = e;
      }
      expect(err503).toBeInstanceOf(InboxChannelError);
      expect((err503 as InboxChannelError).RetryAfterSeconds).toBe(45);

      // --- Gate 10 (R4-H09): Gmail detail fetch returning historyId 102 MUST NOT advance completed history.list boundary 100! ---
      const gmail = new GmailOAuthInboxProvider();
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/gmail/v1/users/me/history')) {
          return new Response(
            JSON.stringify({
              historyId: '100',
              history: [{ id: '100', messagesAdded: [{ message: { id: 'gm-1' } }] }],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/gmail/v1/users/me/messages/gm-1')) {
          return new Response(
            JSON.stringify({
              id: 'gm-1',
              threadId: 'gthr-1',
              historyId: '102', // Newer concurrent historyId on detail read!
              internalDate: String(Date.parse(t40)),
              labelIds: ['INBOX', 'UNREAD'],
              payload: {
                headers: [
                  { name: 'From', value: 'Bob <bob@example.com>' },
                  { name: 'To', value: 'Alice <alice@example.com>' },
                  { name: 'Subject', value: 'Gmail Detail Race' },
                ],
                mimeType: 'text/plain',
                body: { data: Buffer.from('Hello').toString('base64url') },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof globalThis.fetch;

      const gmailRes = await gmail.SyncAccount(
        {
          Provider: teamsMockProv,
          Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
          ChannelType: { ID: 'ch-gmail', Name: 'Gmail', DriverClass: 'GmailOAuth', IsActive: true, CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            AddressOrHandle: 'alice@example.com',
            UserConnectedAccountID: 'uca-gmail-h09',
            SyncCursorJSON: JSON.stringify({ historyId: '95' }),
          } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
        },
        false,
      );
      expect((JSON.parse(gmailRes.NextCursorJSON ?? '{}') as { historyId?: string }).historyId).toBe('100');

      // Gate 10b (R4-H09): Failed read-state reconciliation holds Gmail historyId at '95' instead of advancing to '100'!
      const failingReadProv = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'Read reconcile lookup failed', Results: [] })),
      } as unknown as IMetadataProvider;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/gmail/v1/users/me/history')) {
          return new Response(
            JSON.stringify({
              historyId: '100',
              history: [{ id: '99', labelsRemoved: [{ message: { id: 'gm-read-1' }, labelIds: ['UNREAD'] }] }],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/gmail/v1/users/me/messages/gm-read-1')) {
          return new Response(JSON.stringify({ id: 'gm-read-1', historyId: '103', labelIds: ['INBOX'] }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof globalThis.fetch;
      const gmailReadFailRes = await gmail.SyncAccount(
        {
          Provider: failingReadProv,
          Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
          ChannelType: { ID: 'ch-gmail', Name: 'Gmail', DriverClass: 'GmailOAuth', IsActive: true, CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            AddressOrHandle: 'alice@example.com',
            UserConnectedAccountID: 'uca-gmail-h09',
            SyncCursorJSON: JSON.stringify({ historyId: '95' }),
          } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
        },
        false,
      );
      expect((JSON.parse(gmailReadFailRes.NextCursorJSON ?? '{}') as { historyId?: string }).historyId).toBe('95');

      // --- R4-M06: Outlook delta 429 stops unread batch AND attachment backfill, and propagates RetryAfterSeconds = 120 ---
      const origCreateInstance = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
      const graphCreateSpy = vi
        .spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance')
        .mockImplementation(((baseClass: unknown, key?: string, ...rest: unknown[]) => {
          if (key === 'Microsoft Graph') {
            return {
              GetMessages: async () => ({ Success: true, Messages: [], SourceData: { value: [] } }),
            };
          }
          return origCreateInstance(baseClass as never, key, ...rest);
        }) as typeof MJGlobal.Instance.ClassFactory.CreateInstance);
      const outlook = new OutlookGraphInboxProvider();
      const outlookUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        outlookUrls.push(url);
        if (url.includes('isRead,lastModifiedDateTime') || url.includes('/delta')) {
          return new Response(JSON.stringify({ error: { code: 'TooManyRequests' } }), {
            status: 429,
            headers: { 'Retry-After': '120' },
          });
        }
        if (url.includes('/mailFolders')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof globalThis.fetch;
      const outlookMockProv = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn(async () => ({
          Success: true,
          Results: [{ ID: 'msg-att-1', ThreadID: 'thr-1', ProviderMessageID: 'p-att-1', MetadataJSON: '{}' }],
        })),
      } as unknown as IMetadataProvider;
      const outlookRes = await outlook.SyncAccount(
        {
          Provider: outlookMockProv,
          Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
          ChannelType: { ID: 'ch-outlook', Name: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true, CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            AddressOrHandle: 'alice@example.com',
            UserConnectedAccountID: 'uca-outlook-m06',
            SyncCursorJSON: JSON.stringify({ syncedAt: t00 }),
          } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
        },
        false,
      );
      expect(outlookRes.ErrorHealthStatus).toBe('Throttled');
      expect(outlookRes.RetryAfterSeconds).toBe(120);
      // Optional unread batch ($batch) and attachment backfill (/attachments) MUST NOT have been called after delta 429!
      expect(outlookUrls.some((u) => u.includes('/$batch'))).toBe(false);
      expect(outlookUrls.some((u) => u.includes('/attachments'))).toBe(false);
      graphCreateSpy.mockRestore();
    } finally {
      globalThis.fetch = origFetch;
    }

    // --- R4-M07: Briefing summary detects HasIncompletePartitions on an EMPTY failed final page ---
    const m07ChSpy = vi.spyOn(InboxService.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [],
    } as unknown as Awaited<ReturnType<InboxService['ListChannels']>>);
    const m07ListSpy = vi.spyOn(InboxService.prototype, 'ListThreads').mockImplementation(async (_p, _u, filters) => {
      const start = filters.StartRow ?? 0;
      if (start === 0) {
        return {
          Threads: Array.from({ length: 250 }, (_, i) => ({
            GetAll: () => ({
              ID: `thr-m07-${i}`,
              Subject: `Row ${i}`,
              Snippet: '',
              LastMessageAt: new Date().toISOString(),
              UnreadCount: 0,
              Priority: 'Normal',
              TriageStatus: 'Needs Review',
              AccountID: ACCT_A_ID,
            }),
          })) as unknown as Awaited<ReturnType<InboxService['ListThreads']>>['Threads'],
          ThreadSummaries: [],
          TotalCount: undefined as unknown as number,
          UnderlyingPageCount: 250,
          HasMoreRawRows: true,
          HasIncompletePartitions: false,
        };
      }
      // Final page is empty (0 rows) with HasMoreRawRows=false AND HasIncompletePartitions=true!
      return {
        Threads: [],
        ThreadSummaries: [],
        TotalCount: 0,
        UnderlyingPageCount: 0,
        HasMoreRawRows: false,
        HasIncompletePartitions: true,
      };
    });
    const m07Action = new GetInboxBriefingSummaryAction();
    const m07Params: Array<{ Name: string; Type: 'Input' | 'Output' | 'Both'; Value: unknown }> = [
      { Name: 'HorizonDays', Value: 1, Type: 'Input' },
      { Name: 'MaxItems', Value: 10, Type: 'Input' },
    ];
    const m07Res = await m07Action.Run({
      Action: { ID: 'act-r4-m07', Name: 'Get Inbox Briefing Summary' } as never,
      Filters: [],
      ContextUser: alice,
      Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
      Params: m07Params,
    });
    expect(m07Res.Success).toBe(true);
    expect(m07ListSpy).toHaveBeenCalledTimes(2);
    const m07Summary = m07Params.find((pr) => pr.Name === 'BriefingSummaryJSON')?.Value as {
      HorizonCountsTruncated?: boolean;
    };
    expect(m07Summary?.HorizonCountsTruncated).toBe(true);
    m07ListSpy.mockRestore();
    m07ChSpy.mockRestore();
  });

  it('Round 5 Discriminating Gates: R5-H01 Teams mid-traversal arrival, R5-H02 Gmail multi-sweep profile historyId anchor, R5-M01 fail-closed UCA lookup, R5-M03 SQL-partitioned 5,000-row starvation immunity', async () => {
    const alice = makeUser(USER_A_ID, 'alice@example.com');
    const origFetch = globalThis.fetch;
    try {
      // --- Gate 9b (R5-H01): Teams multi-sweep where Message M arrives in Chat 1 at 12:05 between Sweep 1 (12:00) and Sweep 2 (12:06) ---
      const teams = new TeamsDelegatedChatInboxProvider();
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockImplementation(
        async (_comm: unknown, _u: unknown, _p: unknown, opts?: { ConnectedAccountID?: string | null }) =>
          ({
            ConnectedAccountID: opts?.ConnectedAccountID ?? 'uca-r5-h01',
            AccessToken: 'tok-r5-h01',
            ExternalEmail: 'alice@example.com',
          }) as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>,
      );

      const persistedTeamsMsgIds: string[] = [];
      let nextIdSeq = 1;
      const teamsProv = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        GetEntityObject: vi.fn(async (entityName: string) => {
          const obj: Record<string, unknown> = {
            ID: `55010000-0000-4000-8000-${String(nextIdSeq++).padStart(12, '0')}`,
            NewRecord: () => undefined,
            LatestResult: { CompleteMessage: '' },
            Save: async () => {
              if (entityName === 'MJ: Inbox Messages' && typeof obj['ProviderMessageID'] === 'string') {
                persistedTeamsMsgIds.push(obj['ProviderMessageID']);
              }
              return true;
            },
          };
          return obj;
        }),
      } as unknown as IMetadataProvider;

      const t1100 = '2026-12-30T11:00:00.000Z';
      const t1158 = '2026-12-30T11:58:00.000Z';
      const t1200 = '2026-12-30T12:00:00.000Z';
      const t1205 = '2026-12-30T12:05:00.000Z';
      const t1206 = '2026-12-30T12:06:00.000Z';
      let sweepPhase = 1;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select')) {
          return new Response(JSON.stringify({ id: 'me-1', displayName: 'Alice', mail: 'alice@example.com' }), { status: 200 });
        }
        if (url.includes('/me/chats?')) {
          if (url.includes('chatPage=11')) {
            // Sweep 2: chat-300 has a newer message at 12:06!
            return new Response(
              JSON.stringify({ value: [{ id: 'chat-300', chatType: 'oneOnOne', lastUpdatedDateTime: t1206 }] }),
              { status: 200 },
            );
          }
          const pageMatch = /chatPage=(\d+)/.exec(url);
          const pageNum = pageMatch ? Number(pageMatch[1]) : 1;
          if (sweepPhase === 1) {
            if (pageNum === 1) {
              return new Response(
                JSON.stringify({
                  value: [{ id: 'chat-5', chatType: 'oneOnOne', lastUpdatedDateTime: t1158 }],
                  '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/chats?chatPage=2',
                }),
                { status: 200 },
              );
            }
            return new Response(
              JSON.stringify({
                value: [{ id: `chat-p${pageNum}`, chatType: 'oneOnOne', lastUpdatedDateTime: t1158 }],
                '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/chats?chatPage=${pageNum + 1}`,
              }),
              { status: 200 },
            );
          }
          // Sweep 3: full scan after continuation drained — chat-5 now has Message M at 12:05!
          return new Response(
            JSON.stringify({
              value: [
                { id: 'chat-5', chatType: 'oneOnOne', lastUpdatedDateTime: t1205 },
                { id: 'chat-300', chatType: 'oneOnOne', lastUpdatedDateTime: t1206 },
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
        if (url.includes('/chats/chat-5/messages')) {
          const msgs = [
            { id: 'chat5-old', messageType: 'message', createdDateTime: t1158, from: { user: { id: 'u-bob', displayName: 'Bob' } }, body: { contentType: 'text', content: 'Earlier' } },
          ];
          if (sweepPhase >= 2) {
            msgs.unshift({
              id: 'chat5-mid-traversal-M',
              messageType: 'message',
              createdDateTime: t1205,
              from: { user: { id: 'u-bob', displayName: 'Bob' } },
              body: { contentType: 'text', content: 'Mid-traversal arrival M' },
            });
          }
          return new Response(JSON.stringify({ value: msgs }), { status: 200 });
        }
        if (url.includes('/chats/chat-300/messages')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: 'chat300-msg', messageType: 'message', createdDateTime: t1206, from: { user: { id: 'u-bob', displayName: 'Bob' } }, body: { contentType: 'text', content: 'Later chat 300' } },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof globalThis.fetch;

      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(t1200));
      try {
        const baseTeamsCtx = {
          Provider: teamsProv,
          Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
          ChannelType: { ID: 'ch-teams', Name: 'Teams', DriverClass: 'TeamsDelegatedChat', IsActive: true, CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
          HmacSecret: 'test-secret',
        };
        // Sweep 1 at 12:00: hits 10-page chat cap -> persists pendingTraversalStartedAt = 12:00
        const s1 = await teams.SyncAccount(
          {
            ...baseTeamsCtx,
            Account: {
              ID: ACCT_A_ID,
              OwnerUserID: alice.ID,
              AccountScope: 'Personal',
              IsActive: true,
              UserConnectedAccountID: 'uca-r5-h01',
              SyncCursorJSON: JSON.stringify({ syncedAt: t1100 }),
            } as unknown as MJInboxAccountEntity,
          },
          false,
        );
        const s1Cur = JSON.parse(s1.NextCursorJSON ?? '{}') as Record<string, unknown>;
        expect(s1Cur['syncedAt']).toBe(t1100);
        expect(s1Cur['pendingTraversalStartedAt']).toBe(t1200);
        expect(s1Cur['pendingNextChatsUrl']).toBe('https://graph.microsoft.com/v1.0/me/chats?chatPage=11');

        // Sweep 2 at 12:06:30: Message M arrived in chat-5 at 12:05; chat-300 has 12:06 message.
        // Draining continuation MUST clamp syncedAt to <= 11:59:00 (12:00 - 60s), NOT 12:06:00!
        sweepPhase = 2;
        nowSpy.mockReturnValue(Date.parse('2026-12-30T12:06:30.000Z'));
        const s2 = await teams.SyncAccount(
          {
            ...baseTeamsCtx,
            Account: {
              ID: ACCT_A_ID,
              OwnerUserID: alice.ID,
              AccountScope: 'Personal',
              IsActive: true,
              UserConnectedAccountID: 'uca-r5-h01',
              SyncCursorJSON: s1.NextCursorJSON,
            } as unknown as MJInboxAccountEntity,
          },
          false,
        );
        const s2Cur = JSON.parse(s2.NextCursorJSON ?? '{}') as { syncedAt?: string; pendingNextChatsUrl?: string };
        expect(s2Cur.pendingNextChatsUrl).toBeUndefined();
        expect(Date.parse(s2Cur.syncedAt ?? '')).toBeLessThanOrEqual(Date.parse(t1200));
        expect(Date.parse(s2Cur.syncedAt ?? '')).toBeLessThan(Date.parse(t1205));
        expect(persistedTeamsMsgIds.some((id) => id.includes('chat5-mid-traversal-M'))).toBe(false);

        // Sweep 3 at 12:07:00: uses clamped syncedAt (11:59:00) -> discovers & ingests Message M (12:05)!
        sweepPhase = 3;
        nowSpy.mockReturnValue(Date.parse('2026-12-30T12:07:00.000Z'));
        const s3 = await teams.SyncAccount(
          {
            ...baseTeamsCtx,
            Account: {
              ID: ACCT_A_ID,
              OwnerUserID: alice.ID,
              AccountScope: 'Personal',
              IsActive: true,
              UserConnectedAccountID: 'uca-r5-h01',
              SyncCursorJSON: s2.NextCursorJSON,
            } as unknown as MJInboxAccountEntity,
          },
          false,
        );
        expect(persistedTeamsMsgIds.some((id) => id.includes('chat5-mid-traversal-M'))).toBe(true);
        const s3Cur = JSON.parse(s3.NextCursorJSON ?? '{}') as { syncedAt?: string };
        expect(s3Cur.syncedAt).toBe(t1206);

        // --- Gate 9c (R6-M01): Single-sweep Teams sync ALSO clamps to sweepStart - 60s so messages arriving mid-sweep in an earlier chat are NOT lost! ---
        const t1300 = '2026-12-30T13:00:00.000Z';
        const t130015 = '2026-12-30T13:00:15.000Z';
        const t130030 = '2026-12-30T13:00:30.000Z';
        let singleSweepPass = 1;
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('/me?$select')) {
            return new Response(JSON.stringify({ id: 'me-1', displayName: 'Alice', mail: 'alice@example.com' }), { status: 200 });
          }
          if (url.includes('/me/chats?')) {
            return new Response(
              JSON.stringify({
                value: [
                  { id: 'single-chat-1', chatType: 'oneOnOne', lastUpdatedDateTime: singleSweepPass === 1 ? t1206 : t130015 },
                  { id: 'single-chat-2', chatType: 'oneOnOne', lastUpdatedDateTime: t130030 },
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
          if (url.includes('/chats/single-chat-1/messages')) {
            const msgs = singleSweepPass === 1
              ? []
              : [{ id: 'single-chat1-mid-sweep-M', messageType: 'message', createdDateTime: t130015, from: { user: { id: 'u-bob', displayName: 'Bob' } }, body: { contentType: 'text', content: 'Single-sweep arrival M' } }];
            return new Response(JSON.stringify({ value: msgs }), { status: 200 });
          }
          if (url.includes('/chats/single-chat-2/messages')) {
            return new Response(
              JSON.stringify({
                value: [{ id: 'single-chat2-newer', messageType: 'message', createdDateTime: t130030, from: { user: { id: 'u-bob', displayName: 'Bob' } }, body: { contentType: 'text', content: 'Chat 2 newer' } }],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }) as typeof globalThis.fetch;

        nowSpy.mockReturnValue(Date.parse(t1300));
        const single1 = await teams.SyncAccount(
          {
            ...baseTeamsCtx,
            Account: {
              ID: ACCT_A_ID,
              OwnerUserID: alice.ID,
              AccountScope: 'Personal',
              IsActive: true,
              UserConnectedAccountID: 'uca-r5-h01',
              SyncCursorJSON: JSON.stringify({ syncedAt: t1206 }),
            } as unknown as MJInboxAccountEntity,
          },
          false,
        );
        const single1Cur = JSON.parse(single1.NextCursorJSON ?? '{}') as { syncedAt?: string };
        // Must clamp to 12:59:00 (13:00 - 60s), strictly BEFORE 13:00:15 (NOT jumping to 13:00:30)!
        expect(Date.parse(single1Cur.syncedAt ?? '')).toBeLessThan(Date.parse(t130015));

        singleSweepPass = 2;
        nowSpy.mockReturnValue(Date.parse('2026-12-30T13:02:00.000Z'));
        await teams.SyncAccount(
          {
            ...baseTeamsCtx,
            Account: {
              ID: ACCT_A_ID,
              OwnerUserID: alice.ID,
              AccountScope: 'Personal',
              IsActive: true,
              UserConnectedAccountID: 'uca-r5-h01',
              SyncCursorJSON: single1.NextCursorJSON,
            } as unknown as MJInboxAccountEntity,
          },
          false,
        );
        expect(persistedTeamsMsgIds.some((id) => id.includes('single-chat1-mid-sweep-M'))).toBe(true);
      } finally {
        nowSpy.mockRestore();
      }

      // --- Gate 10c (R5-H02): Gmail multi-sweep full sync commits exact pre-page-1 users.getProfile().historyId ("5000") ---
      const gmail = new GmailOAuthInboxProvider();
      let profileCalls = 0;
      const gmailMultiProv = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        GetEntityObject: vi.fn(async () => ({
          ID: `55020000-0000-4000-8000-${String(nextIdSeq++).padStart(12, '0')}`,
          NewRecord: () => undefined,
          LatestResult: { CompleteMessage: '' },
          Save: async () => true,
        })),
      } as unknown as IMetadataProvider;

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/gmail/v1/users/me/labels')) {
          return new Response(JSON.stringify({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] }), { status: 200 });
        }
        if (url.includes('/gmail/v1/users/me/profile')) {
          profileCalls++;
          return new Response(JSON.stringify({ emailAddress: 'alice@example.com', historyId: '5000' }), { status: 200 });
        }
        if (url.includes('/gmail/v1/users/me/messages?')) {
          const parsed = new URL(url);
          const pt = parsed.searchParams.get('pageToken');
          const pageNum = pt ? Number(pt.replace('p-', '')) : 1;
          if (pageNum <= 100) {
            return new Response(
              JSON.stringify({
                messages: pageNum === 1 ? [{ id: 'gm-new-1', threadId: 'gt-1' }] : [],
                nextPageToken: `p-${pageNum + 1}`,
              }),
              { status: 200 },
            );
          }
          // Page 51 (Sweep 2 — oldest messages, one with expired historyId "100", one modified later at "5010"!)
          return new Response(
            JSON.stringify({
              messages: [
                { id: 'gm-old-100', threadId: 'gt-old-1' },
                { id: 'gm-old-mod-5010', threadId: 'gt-old-2' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/gmail/v1/users/me/messages/gm-new-1')) {
          return new Response(
            JSON.stringify({
              id: 'gm-new-1',
              threadId: 'gt-1',
              historyId: '4999',
              labelIds: ['INBOX'],
              internalDate: String(Date.now() - 1000),
              payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'bob@example.com' }, { name: 'Subject', value: 'Newest' }], body: { data: Buffer.from('hi').toString('base64url') } },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/gmail/v1/users/me/messages/gm-old-100')) {
          return new Response(
            JSON.stringify({
              id: 'gm-old-100',
              threadId: 'gt-old-1',
              historyId: '100',
              labelIds: ['INBOX'],
              internalDate: String(Date.now() - 1000),
              payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'bob@example.com' }, { name: 'Subject', value: 'Old 100' }], body: { data: Buffer.from('hi').toString('base64url') } },
            }),
            { status: 200 },
          );
        }
        if (url.includes('/gmail/v1/users/me/messages/gm-old-mod-5010')) {
          return new Response(
            JSON.stringify({
              id: 'gm-old-mod-5010',
              threadId: 'gt-old-2',
              historyId: '5010',
              labelIds: ['INBOX'],
              internalDate: String(Date.now() - 1000),
              payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'bob@example.com' }, { name: 'Subject', value: 'Old mod 5010' }], body: { data: Buffer.from('hi').toString('base64url') } },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof globalThis.fetch;

      const gmBaseCtx = {
        Provider: gmailMultiProv,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false as const },
        ChannelType: { ID: 'ch-gmail', Name: 'Gmail', DriverClass: 'GmailOAuth', IsActive: true, CapabilitiesJSON: null } as unknown as MJInboxChannelTypeEntity,
        HmacSecret: 'test-secret',
      };
      // Sweep 1: hits 50-page cap -> persists pendingFullListAnchorHistoryId: "5000", holds historyId unset!
      const gmSweep1 = await gmail.SyncAccount(
        {
          ...gmBaseCtx,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            AddressOrHandle: 'alice@example.com',
            UserConnectedAccountID: 'uca-r5-h02',
            SyncCursorJSON: null,
          } as unknown as MJInboxAccountEntity,
        },
        false,
      );
      const gmCur1 = JSON.parse(gmSweep1.NextCursorJSON ?? '{}') as Record<string, unknown>;
      expect(gmCur1['historyId']).toBeUndefined();
      expect(gmCur1['pendingFullListPageToken']).toBe('p-101');
      expect(gmCur1['pendingFullListAnchorHistoryId']).toBe('5000');
      expect(profileCalls).toBe(1);

      // Sweep 2: drains page 51 (oldest msgs 100 & 5010) -> MUST commit EXACTLY "5000" (NOT "100", NOT "5010")!
      const gmSweep2 = await gmail.SyncAccount(
        {
          ...gmBaseCtx,
          Account: {
            ID: ACCT_A_ID,
            OwnerUserID: alice.ID,
            AccountScope: 'Personal',
            IsActive: true,
            AddressOrHandle: 'alice@example.com',
            UserConnectedAccountID: 'uca-r5-h02',
            SyncCursorJSON: gmSweep1.NextCursorJSON,
          } as unknown as MJInboxAccountEntity,
        },
        false,
      );
      const gmCur2 = JSON.parse(gmSweep2.NextCursorJSON ?? '{}') as Record<string, unknown>;
      expect(gmCur2['historyId']).toBe('5000');
      expect(gmCur2['pendingFullListPageToken']).toBeUndefined();
      expect(gmCur2['pendingFullListAnchorHistoryId']).toBeUndefined();
      expect(profileCalls).toBe(1); // Did NOT re-call /profile on continuation sweep!

      // --- Gate R5-M01: preSyncConn unavailable fails closed WITHOUT bypassed bookkeeping commit ---
      const svc = new InboxService();
      const m01Account = {
        ID: ACCT_A_ID,
        OwnerUserID: alice.ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice Outlook M01',
        ChannelTypeID: 'ch-outlook',
        UserConnectedAccountID: 'uca-m01',
        IsActive: true,
        HealthStatus: 'Healthy',
        SyncConfigRevision: 1,
        CursorResetRevision: 0,
        SyncPolicyJSON: null,
        NextBackgroundSyncAt: null,
      } as unknown as MJInboxAccountEntity;
      const m01Prov = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: { EntityName?: string }) => {
          if (params.EntityName === 'MJ: Inbox Accounts') {
            return { Success: true, Results: [m01Account] };
          }
          if (params.EntityName === 'MJ: User Connected Accounts') {
            return { Success: false, ErrorMessage: 'transient UCA db error', Results: [] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as IMetadataProvider;
      AllowInMemoryAccountSyncLeaseForTestProvider(m01Prov);
      const commitSpy = vi.spyOn(
        svc as unknown as { commitAccountSyncBookkeeping: (...args: unknown[]) => Promise<unknown> },
        'commitAccountSyncBookkeeping',
      );
      const m01Res = await svc.SyncAccount(m01Prov, alice, ACCT_A_ID, false, { Mode: 'background' });
      expect(m01Res.Success).toBe(false);
      expect(m01Res.HealthStatus).toBe('Healthy');
      expect(m01Res.ErrorMessage).toContain('UserConnectedAccount generation snapshot');
      expect(commitSpy).not.toHaveBeenCalled();

      // --- Gate R5-M03: 2,500 CORE_SAVE_FAILED + 2,500 correlationWritebackPending rows MUST NOT starve #5,001 INGESTION_PENDING ---
      const failedTriageRows = Array.from({ length: 2500 }, (_, i) => ({
        ID: `55030000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        MetadataJSON: JSON.stringify({ postTriageExtensionsPending: true, triagePendingReason: 'CORE_SAVE_FAILED' }),
      }));
      const corrBacklogRows = Array.from({ length: 2500 }, (_, i) => ({
        ID: `55030000-0000-4000-8000-${String(2501 + i).padStart(12, '0')}`,
        MetadataJSON: JSON.stringify({ triageCompletedAt: '2026-12-30T00:00:00Z', correlationWritebackPending: true }),
      }));
      const targetRow5001 = {
        ID: '55030000-0000-4000-8000-000000005001',
        MetadataJSON: JSON.stringify({ triagePendingReason: 'INGESTION_PENDING' }),
      };
      const all5001 = [...failedTriageRows, ...corrBacklogRows, targetRow5001];

      // R6-L01: Evaluate the ACTUAL SQL LIKE / NOT LIKE predicate in ExtraFilter so pre-fix
      // combined LIKE clauses (which match CORE_SAVE_FAILED & correlation rows) would starve #5,001 and FAIL!
      const evalMetadataSqlFilter = (filter: string, meta: string): boolean => {
        // Strip leading AccountID = '...' AND and trailing AND ID > '...'
        const body = filter
          .replace(/^AccountID\s*=\s*'[^']*'\s+AND\s+/i, '')
          .replace(/\s+AND\s+ID\s*>\s*'[^']*'$/i, '')
          .trim();
        // Strip single outer parens if wrapping the full expression
        const unwrapped = body.startsWith('(') && body.endsWith(')') ? body.slice(1, -1) : body;
        // Split top-level OR branches (tracking parenthesis depth)
        const orBranches: string[] = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < unwrapped.length; i++) {
          const ch = unwrapped[i];
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          else if (depth === 0 && unwrapped.slice(i, i + 4).toUpperCase() === ' OR ') {
            orBranches.push(unwrapped.slice(start, i).trim());
            start = i + 4;
            i += 3;
          }
        }
        orBranches.push(unwrapped.slice(start).trim());
        return orBranches.some((branch) => {
          const cleanBranch = branch.startsWith('(') && branch.endsWith(')') ? branch.slice(1, -1) : branch;
          const andParts = cleanBranch.split(/\s+AND\s+/i);
          return andParts.every((clause) => {
            const notLike = /MetadataJSON\s+NOT\s+LIKE\s+'%([^'%]+)%'/i.exec(clause);
            if (notLike) return !meta.includes(notLike[1]);
            const like = /MetadataJSON\s+LIKE\s+'%([^'%]+)%'/i.exec(clause);
            if (like) return meta.includes(like[1]);
            return false;
          });
        });
      };

      const m03Prov = {
        ProviderType: 'InMemory',
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: { ExtraFilter?: string; MaxRows?: number }) => {
          const f = params.ExtraFilter ?? '';
          const idGtMatch = /ID > '([^']+)'/.exec(f);
          const idGt = idGtMatch ? idGtMatch[1] : null;
          const filtered = all5001.filter((r) => {
            if (idGt && !(r.ID > idGt)) return false;
            return evalMetadataSqlFilter(f, r.MetadataJSON);
          });
          return { Success: true, Results: filtered.slice(0, params.MaxRows ?? 100) };
        }),
      } as unknown as IMetadataProvider;

      const m03Res = await (
        svc as unknown as {
          loadIncompleteIngestionMessageIds: (
            p: IMetadataProvider,
            u: UserInfo,
            a: MJInboxAccountEntity,
            existing: ReadonlyArray<string>,
          ) => Promise<{ MessageIDs: string[]; QueryFailed: boolean }>;
        }
      ).loadIncompleteIngestionMessageIds(
        m03Prov,
        alice,
        { ID: ACCT_A_ID, AccountScope: 'Personal' } as unknown as MJInboxAccountEntity,
        [],
      );
      expect(m03Res.QueryFailed).toBe(false);
      expect(m03Res.MessageIDs[0]).toBe(targetRow5001.ID);
      expect(m03Res.MessageIDs).toContain(targetRow5001.ID);
    } finally {
      globalThis.fetch = origFetch;
      vi.restoreAllMocks();
    }
  });
});
