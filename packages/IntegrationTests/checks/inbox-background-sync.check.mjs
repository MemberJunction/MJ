/**
 * Dual-DB Live Integration Check for Unified Inbox Scheduled Background Sync (P0-1).
 *
 * SAFETY GUARD (H14):
 *   - Requires `MJ_LIVE_DB_INTEGRATION_TEST=1` and an explicit disposable `DB_DATABASE` / `PG_DATABASE`.
 *   - Restricts scheduled discovery strictly to newly created fixture `AccountIDs`.
 *   - Rejects any non-fixture account inside the driver test harness.
 *   - Always restores `MJ: Scheduled Jobs` status, restores `ChannelRegistry.ResolveDriver`,
 *     and deactivates fixture accounts/users in `finally`.
 *
 * Exercises REAL PostgreSQLDataProvider and REAL SQLServerDataProvider (with native RLS
 * mode=sensitive), REAL guarded DB lease stored procedures (`spInboxAcquireAccountSyncLease`,
 * `spInboxRenewAccountSyncLease`, `spInboxReleaseAccountSyncLease`), REAL `PersistNormalizedSyncItems`,
 * REAL `InboxService.SyncAccount`, REAL `InboxBackgroundSyncScheduledJobDriver`,
 * REAL `MJInboxAccountEntityServer` client-write guard, REAL `MJUserConnectedAccountEntityServer`
 * reauth reset, REAL `GetInboxBriefingSummaryAction`, and REAL `DiscoverInboxCoveredWorkSurfaces`
 * to prove all 6 "Done When" criteria + Work Surface Poll dedup + Round 1 security/durability fixes.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

import { RunInEntityTransaction, RunView, SetProvider } from '../../MJCore/dist/index.js';
import { MJGlobal, UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { BaseAction } from '../../Actions/Engine/dist/index.js';
import '../../MJCoreEntities/dist/index.js';
import '../../MJCoreEntitiesServer/dist/index.js';
import {
  DiscoverInboxCoveredWorkSurfaces,
  InboxBackgroundSyncScheduledJobDriver,
  IsInboxAccountCoveredByBackgroundSync,
  ResolveActiveInboxBackgroundSyncCoverage,
} from '../../Scheduling/engine/dist/index.js';
import {
  AcquireAccountSyncLease,
  AssertAccountSyncLeaseHeldInTransaction,
  AssertReauthNotificationClaimHeldInTransaction,
  ClaimReauthNotificationDelivery,
  CommitAccountSyncBookkeeping,
  CreateAccountSyncLeaseOwner,
  GetInboxBriefingSummaryAction,
  GetSharedInboxService,
  InboxChannelError,
  MarkReauthNotificationDelivered,
  PersistNormalizedSyncItems,
  ReleaseAccountSyncLease,
  RenewAccountSyncLease,
  ResetInboxAccountAfterReconnect,
  SendOnceOnlyReauthNotification,
  UpdateInboxAccountSyncConfig,
} from '../../Communication/inbox-server/dist/index.js';

const require = createRequire(import.meta.url);

async function createLiveProvider() {
  if (process.env.MJ_LIVE_DB_INTEGRATION_TEST !== '1') {
    throw new Error(
      'Refusing to run live DB integration check without MJ_LIVE_DB_INTEGRATION_TEST=1 against an isolated disposable database.',
    );
  }
  const platform = (process.env.DB_PLATFORM ?? 'postgresql').toLowerCase();
  const host = process.env.DB_HOST ?? process.env.PG_HOST ?? '127.0.0.1';
  const port = Number(process.env.DB_PORT ?? process.env.PG_PORT ?? (platform === 'postgresql' ? 5441 : 1445));
  const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE;
  const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME;
  const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD;
  const coreSchema = process.env.MJ_CORE_SCHEMA ?? '__mj';

  if (!database || !user) {
    throw new Error('Explicit DB_DATABASE/PG_DATABASE and DB_USERNAME/PG_USERNAME are required for live DB checks.');
  }

  if (platform === 'postgresql') {
    const cfg = new PostgreSQLProviderConfigData(
      { Host: host, Port: port, Database: database, User: user, Password: password },
      coreSchema,
      30,
      undefined,
      undefined,
      false,
    );
    const provider = new PostgreSQLDataProvider();
    const ok = await provider.Config(cfg);
    assert.equal(ok, true, 'PostgreSQLDataProvider.Config must succeed');
    if (typeof provider.ConfigureRLSEnforcementRollout === 'function') {
      provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
    }
    return {
      platform: 'postgresql',
      provider,
      pgConfig: { host, port, database, user, password },
      async close() {
        if (typeof provider.Dispose === 'function') await provider.Dispose();
        else if (provider.Pool && typeof provider.Pool.end === 'function') await provider.Pool.end();
      },
    };
  }

  const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
  const pool = await new mssql.ConnectionPool({
    server: host,
    port,
    database,
    user,
    password,
    options: { encrypt: false, trustServerCertificate: true },
  }).connect();
  const cfg = new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false);
  const provider = new SQLServerDataProvider();
  const ok = await provider.Config(cfg);
  assert.equal(ok, true, 'SQLServerDataProvider.Config must succeed');
  if (typeof provider.ConfigureRLSEnforcementRollout === 'function') {
    provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
  }
  return {
    platform: 'sqlserver',
    provider,
    mssql,
    sqlPool: pool,
    async close() {
      await pool.close();
    },
  };
}

async function createUserWithUIRole(provider, systemUser, label, suffix, tracker) {
  const rv = RunView.FromMetadataProvider(provider);
  const uiRoleRes = await rv.RunView(
    { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'UI'`, ResultType: 'simple' },
    systemUser,
  );
  assert.equal(uiRoleRes.Success && uiRoleRes.Results.length > 0, true, 'UI role must exist');
  const uiRoleId = uiRoleRes.Results[0].ID;

  const userEntity = await provider.GetEntityObject('MJ: Users', systemUser);
  userEntity.NewRecord();
  userEntity.Name = `${label} BgSync ${suffix}`;
  userEntity.FirstName = label;
  userEntity.LastName = `BgSync${suffix}`;
  userEntity.Email = `${label.toLowerCase()}.bgsync.${suffix}@example.test`;
  userEntity.Type = 'User';
  userEntity.IsActive = true;
  const savedUser = await userEntity.Save();
  assert.equal(savedUser, true, `Failed to create ${label}: ${userEntity.LatestResult?.CompleteMessage}`);
  tracker.userIds.push(userEntity.ID);

  const urEntity = await provider.GetEntityObject('MJ: User Roles', systemUser);
  urEntity.NewRecord();
  urEntity.UserID = userEntity.ID;
  urEntity.RoleID = uiRoleId;
  const savedUr = await urEntity.Save();
  assert.equal(savedUr, true, `Failed to assign UI role to ${label}: ${urEntity.LatestResult?.CompleteMessage}`);
  tracker.userRoleIds.push(urEntity.ID);

  await UserCache.Instance.Refresh(provider, true);
  const cached = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userEntity.ID));
  assert.ok(cached, `User ${label} must be in UserCache after refresh`);
  return cached;
}

function makeItem(params) {
  const now = new Date();
  return {
    ProviderThreadID: params.threadId,
    ProviderMessageID: params.msgId,
    SourceChannelKind: params.kind,
    Direction: 'Inbound',
    SenderName: params.senderName,
    SenderAddress: params.senderAddress,
    Recipients: [{ Name: params.recipientName, Address: params.recipientAddress, Type: 'To' }],
    Subject: params.subject,
    BodyPlainText: params.body,
    SentAt: now,
    ReceivedAt: now,
    IsRead: false,
    HasExplicitReadState: true,
    CursorTimestampMs: now.getTime(),
  };
}

async function main() {
  process.env.INBOX_HMAC_SECRET = process.env.INBOX_HMAC_SECRET || 'dual-db-inbox-bg-sync-hmac-secret-test';
  const suffix = crypto.randomBytes(4).toString('hex');
  const conn = await createLiveProvider();
  const { provider, platform } = conn;
  console.log(`\n=== Running Unified Inbox Background Sync Live Dual-DB Verification [${platform.toUpperCase()}] ===`);

  const svc = GetSharedInboxService();
  let origResolveDriver = null;
  let tempFixtureJob = null;
  let systemUser = null;
  const fixtureAccountIds = [];
  const fixtureUserIds = [];
  const fixtureUserRoleIds = [];
  const fixtureUcaIds = [];
  const fixtureRuleIds = [];
  const fixtureTracker = { userIds: fixtureUserIds, userRoleIds: fixtureUserRoleIds };
  let mainError = null;

  try {
    SetProvider(provider);
    await UserCache.Instance.Refresh(provider, true);
    systemUser = UserCache.Instance.GetSystemUser();
    assert.ok(systemUser, 'System user must be present');

    const rv = RunView.FromMetadataProvider(provider);

    // 0. R2-M03: Inspect persistent org-wide job read-only (NEVER mutate it!), and verify it ships Active.
    const jobRes = await rv.RunView(
      {
        EntityName: 'MJ: Scheduled Jobs',
        ExtraFilter: `Name = 'Unified Inbox Background Sync'`,
        ResultType: 'simple',
      },
      systemUser,
    );
    assert.equal(jobRes.Success && jobRes.Results.length === 1, true, 'Unified Inbox Background Sync job must exist');
    const persistedJob = jobRes.Results[0];
    assert.equal(persistedJob.Status, 'Active', 'Persistent org-wide Unified Inbox Background Sync job must ship Active');

    // Lookup the OutlookGraph, TeamsDelegatedChat and TeamsDelegatedChannels channel types
    const chRes = await rv.RunView(
      {
        EntityName: 'MJ: Inbox Channel Types',
        ExtraFilter: `DriverClass IN ('OutlookGraph', 'TeamsDelegatedChat', 'TeamsDelegatedChannels')`,
        ResultType: 'simple',
      },
      systemUser,
    );
    const outlookCh = chRes.Results.find((c) => c.DriverClass === 'OutlookGraph');
    const teamsCh = chRes.Results.find((c) => c.DriverClass === 'TeamsDelegatedChat');
    assert.ok(outlookCh, 'OutlookGraph channel type must exist');
    assert.ok(teamsCh, 'TeamsDelegatedChat channel type must exist');
    const teamsChannelsCh = chRes.Results.find((c) => c.DriverClass === 'TeamsDelegatedChannels');
    assert.ok(teamsChannelsCh, 'TeamsDelegatedChannels channel type must exist');

    // Lookup Microsoft User Connected Account Type
    const ucaTypeRes = await rv.RunView(
      { EntityName: 'MJ: User Connected Account Types', MaxRows: 20, ResultType: 'simple' },
      systemUser,
    );
    assert.equal(ucaTypeRes.Success && ucaTypeRes.Results.length > 0, true, 'User Connected Account Type must exist');
    const msType = ucaTypeRes.Results.find((t) => String(t.Name ?? '').toLowerCase().includes('microsoft')) ?? ucaTypeRes.Results[0];
    const ucaTypeId = msType.ID;

    // Seed Alice & Bob (real non-owner UI users)
    const alice = await createUserWithUIRole(provider, systemUser, 'Alice', suffix, fixtureTracker);
    const bob = await createUserWithUIRole(provider, systemUser, 'Bob', suffix, fixtureTracker);

    // Seed Alice's UserConnectedAccount (so we prove real re-auth reset hook!)
    const aliceUca = await provider.GetEntityObject('MJ: User Connected Accounts', systemUser);
    aliceUca.NewRecord();
    aliceUca.UserID = alice.ID;
    aliceUca.TypeID = ucaTypeId;
    aliceUca.Status = 'Connected';
    aliceUca.ExternalAccountID = `ms-alice-${suffix}`;
    aliceUca.ExternalEmail = alice.Email;
    aliceUca.DisplayName = 'Alice Microsoft 365';
    aliceUca.ConnectedAt = new Date(Date.now() - 3600_000);
    assert.equal(await aliceUca.Save(), true, `Failed to create Alice UCA: ${aliceUca.LatestResult?.CompleteMessage}`);
    fixtureUcaIds.push(aliceUca.ID);
    const getLiveAliceUcaConnectedAt = async () => {
      const r = await rv.RunView(
        { EntityName: 'MJ: User Connected Accounts', ExtraFilter: `ID = '${aliceUca.ID}'`, Fields: ['ConnectedAt'], ResultType: 'simple', BypassCache: true },
        systemUser,
      );
      assert.equal(r.Success && r.Results.length === 1 && Boolean(r.Results[0].ConnectedAt), true, 'Alice UCA live ConnectedAt must be readable');
      return new Date(r.Results[0].ConnectedAt);
    };

    // Seed Alice's Outlook & Teams Inbox accounts + Bob's Outlook Inbox account
    const aliceOutlook = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    aliceOutlook.NewRecord();
    aliceOutlook.ChannelTypeID = outlookCh.ID;
    aliceOutlook.OwnerUserID = alice.ID;
    aliceOutlook.UserConnectedAccountID = aliceUca.ID;
    aliceOutlook.AccountScope = 'Personal';
    aliceOutlook.DisplayLabel = `Alice Outlook ${suffix}`;
    aliceOutlook.AddressOrHandle = alice.Email;
    aliceOutlook.IsActive = true;
    aliceOutlook.HealthStatus = 'Healthy';
    assert.equal(await aliceOutlook.Save(), true, `Failed to create Alice Outlook: ${aliceOutlook.LatestResult?.CompleteMessage}`);
    fixtureAccountIds.push(aliceOutlook.ID);

    const aliceTeams = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    aliceTeams.NewRecord();
    aliceTeams.ChannelTypeID = teamsCh.ID;
    aliceTeams.OwnerUserID = alice.ID;
    aliceTeams.UserConnectedAccountID = aliceUca.ID;
    aliceTeams.AccountScope = 'Personal';
    aliceTeams.DisplayLabel = `Alice Teams ${suffix}`;
    aliceTeams.AddressOrHandle = alice.Email;
    aliceTeams.IsActive = true;
    aliceTeams.HealthStatus = 'Healthy';
    assert.equal(await aliceTeams.Save(), true, `Failed to create Alice Teams: ${aliceTeams.LatestResult?.CompleteMessage}`);
    fixtureAccountIds.push(aliceTeams.ID);

    const bobOutlook = await provider.GetEntityObject('MJ: Inbox Accounts', bob);
    bobOutlook.NewRecord();
    bobOutlook.ChannelTypeID = outlookCh.ID;
    bobOutlook.OwnerUserID = bob.ID;
    bobOutlook.AccountScope = 'Personal';
    bobOutlook.DisplayLabel = `Bob Outlook ${suffix}`;
    bobOutlook.AddressOrHandle = bob.Email;
    bobOutlook.IsActive = true;
    bobOutlook.HealthStatus = 'Healthy';
    assert.equal(await bobOutlook.Save(), true, `Failed to create Bob Outlook: ${bobOutlook.LatestResult?.CompleteMessage}`);
    fixtureAccountIds.push(bobOutlook.ID);

    // R2-M03: Create a dedicated temporary fixture-scoped Active scheduled job targeting ONLY fixtureAccountIds
    // (zero mutation of the persistent org-wide Unified Inbox Background Sync job!).
    tempFixtureJob = await provider.GetEntityObject('MJ: Scheduled Jobs', systemUser);
    tempFixtureJob.NewRecord();
    tempFixtureJob.Name = `Inbox BgSync Fixture ${suffix}`;
    tempFixtureJob.JobTypeID = persistedJob.JobTypeID;
    tempFixtureJob.CronExpression = '0 * * * * *';
    tempFixtureJob.Timezone = 'UTC';
    tempFixtureJob.Status = 'Active';
    tempFixtureJob.ConcurrencyMode = 'Skip';
    tempFixtureJob.Configuration = JSON.stringify({
      BatchSize: 50,
      MaxConcurrency: 4,
      MaxStaggerMs: 5,
      LeaseDurationSeconds: 420,
      AccountIDs: fixtureAccountIds,
    });
    assert.equal(
      await tempFixtureJob.Save(),
      true,
      `R2-M03: Failed to create temporary fixture job: ${tempFixtureJob.LatestResult?.CompleteMessage}`,
    );

    // R2-H08: Verify org-wide Active job covers inbound accounts globally AND account-targeted fixture job predicate covers only fixtureAccountIds!
    const liveCoverage = await ResolveActiveInboxBackgroundSyncCoverage(provider, systemUser);
    assert.equal(liveCoverage.Status, 'active', 'Active org-wide & fixture jobs must produce active coverage');
    assert.equal(
      IsInboxAccountCoveredByBackgroundSync(aliceOutlook.ID, 'OutlookGraph', liveCoverage),
      true,
      'R2-H08: Fixture Outlook account must be covered by active background sync coverage',
    );
    const unrelatedAccountId = crypto.randomUUID();
    assert.equal(
      IsInboxAccountCoveredByBackgroundSync(unrelatedAccountId, 'OutlookGraph', liveCoverage),
      true,
      'Org-wide Active Unified Inbox Background Sync job must cover inbound-capable Outlook accounts globally',
    );
    const fixturePredicates = (liveCoverage.JobPredicates ?? []).filter((p) => UUIDsEqual(p.JobID, tempFixtureJob.ID));
    assert.equal(fixturePredicates.length, 1, 'R2-H08: Account-targeted fixture job must produce a distinct coverage predicate');
    const fixtureOnlyCoverage = {
      Status: 'active',
      AllowedDriverClasses: new Set(),
      JobPredicates: fixturePredicates,
    };
    assert.equal(
      IsInboxAccountCoveredByBackgroundSync(aliceOutlook.ID, 'OutlookGraph', fixtureOnlyCoverage),
      true,
      'R2-H08: Fixture Outlook account must be covered by fixture-scoped job predicate',
    );
    assert.equal(
      IsInboxAccountCoveredByBackgroundSync(unrelatedAccountId, 'OutlookGraph', fixtureOnlyCoverage),
      false,
      'R2-H08: Unrelated Outlook account must NOT be advertised as covered by account-targeted job predicate',
    );

    // =========================================================================
    // R2-H02 LIVE GUARD: Non-system client Create AND Update CANNOT tamper with server-managed operational fields
    // =========================================================================
    const forgedCreate = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    forgedCreate.NewRecord();
    forgedCreate.ChannelTypeID = outlookCh.ID;
    forgedCreate.OwnerUserID = alice.ID;
    forgedCreate.AccountScope = 'Personal';
    forgedCreate.DisplayLabel = `Forged Create ${suffix}`;
    forgedCreate.AddressOrHandle = alice.Email;
    forgedCreate.IsActive = true;
    // R3-M02: Verify SyncCursorJSON/LastSyncError/LastSyncedAt/ReauthEpisodeID/CursorResetRevision are read-only AllowUpdateAPI=0 getters!
    const acctProto = Object.getPrototypeOf(forgedCreate);
    for (const roCol of ['SyncCursorJSON', 'LastSyncError', 'LastSyncedAt', 'SyncLeaseOwner', 'ReauthEpisodeID', 'CursorResetRevision']) {
      const desc = Object.getOwnPropertyDescriptor(acctProto, roCol);
      assert.equal(desc?.set, undefined, `R3-M02: ${roCol} must be read-only (AllowUpdateAPI = 0) on generated MJInboxAccountEntity`);
    }
    forgedCreate.HealthStatus = 'Reauth Required';
    const createTamperSaved = await forgedCreate.Save();
    assert.equal(createTamperSaved, false, 'R2-H02: Non-system client Create must NOT set forged HealthStatus');

    const tamperHealth = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await tamperHealth.Load(aliceOutlook.ID), true);
    tamperHealth.HealthStatus = 'Reauth Required';
    const healthTamperSaved = await tamperHealth.Save();
    assert.equal(healthTamperSaved, false, 'R2-H02: Non-system client Update must NOT mutate HealthStatus');

    // R3-M02 LIVE STALE-SNAPSHOT PRESERVATION: load stale snapshot as Alice, advance lease/cursor/health in DB, save DisplayLabel edit -> live operational state MUST survive intact on BOTH SQL & PG!
    const staleDisplayEdit = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await staleDisplayEdit.Load(aliceOutlook.ID), true);
    const m02Lease = CreateAccountSyncLeaseOwner('r3-m02-live');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, m02Lease, 120)).Acquired, true);
    const m02Commit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: m02Lease,
      ExpectedConfigRevision: 0,
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
      HealthStatus: 'Throttled',
      UpdateLastSyncError: true,
      LastSyncError: 'HTTP 429 live throttle',
      UpdateCursor: true,
      SyncCursorJSON: '{"cursor":"live-m02-cursor"}',
      ConsecutiveSyncErrors: 2,
    });
    assert.equal(m02Commit.Committed, true);
    staleDisplayEdit.DisplayLabel = `Alice Outlook Renamed ${suffix}`;
    assert.equal(await staleDisplayEdit.Save(), true, `R3-M02: Non-operational DisplayLabel edit failed: ${staleDisplayEdit.LatestResult?.CompleteMessage}`);
    const afterStaleGenericSave = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterStaleGenericSave.DisplayLabel, `Alice Outlook Renamed ${suffix}`);
    assert.equal(afterStaleGenericSave.SyncLeaseOwner, m02Lease, 'R3-M02: Stale generic Save must preserve live SyncLeaseOwner');
    assert.equal(afterStaleGenericSave.SyncCursorJSON, '{"cursor":"live-m02-cursor"}', 'R3-M02: Stale generic Save must preserve live SyncCursorJSON');
    assert.equal(afterStaleGenericSave.HealthStatus, 'Throttled', 'R3-M02: Stale generic Save must preserve live HealthStatus');
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, m02Lease), true);
    const restoreLabel = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await restoreLabel.Load(aliceOutlook.ID), true);
    restoreLabel.DisplayLabel = `Alice Outlook ${suffix}`;
    assert.equal(await restoreLabel.Save(), true, `Failed restoring DisplayLabel: ${restoreLabel.LatestResult?.CompleteMessage}`);
    // Restore Healthy & original label/null cursor for Criteria 1-6
    await (async () => {
      const resetLease = CreateAccountSyncLeaseOwner('r3-m02-reset');
      assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, resetLease, 60)).Acquired, true);
      await CommitAccountSyncBookkeeping(provider, systemUser, {
        AccountID: aliceOutlook.ID,
        LeaseOwner: resetLease,
        ExpectedConfigRevision: 0,
        ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
        HealthStatus: 'Healthy',
        UpdateLastSyncError: true,
        LastSyncError: null,
        UpdateCursor: true,
        SyncCursorJSON: null,
        UpdateNextBackgroundSyncAt: true,
        NextBackgroundSyncAt: null,
        ConsecutiveSyncErrors: 0,
        ClearProviderRetryAfter: true,
      });
      await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, resetLease);
    })();
    console.log(`  ✅ R2-H02 + R3-M02 + R2-H08 + R2-M03 PASSED [${platform}]: Unified Create/Update guard, AllowUpdateAPI=0 CRUD stripping + stale-snapshot preservation, fixture-scoped job, account-targeted coverage verified`);

    // Seed a deterministic triage rule for Alice (Urgent Board Deck -> Priority = Urgent, SkipAITriage = true)
    const aliceRule = await provider.GetEntityObject('MJ: Inbox Rules', alice);
    aliceRule.NewRecord();
    aliceRule.Name = `Urgent Board Rule ${suffix}`;
    aliceRule.Scope = 'User';
    aliceRule.OwnerUserID = alice.ID;
    aliceRule.Priority = 1;
    aliceRule.IsActive = true;
    aliceRule.ConditionsJSON = JSON.stringify({ SubjectContains: 'Urgent Board Deck' });
    aliceRule.ActionsJSON = JSON.stringify({
      Priority: 'Urgent',
      SkipAITriage: true,
    });
    assert.equal(await aliceRule.Save(), true, `Failed to create Alice rule: ${aliceRule.LatestResult?.CompleteMessage}`);
    fixtureRuleIds.push(aliceRule.ID);

    // Deterministic driver harness restricted strictly to fixtureAccountIds!
    const seenPrincipals = [];
    let phase = 'initial';
    let raceFetchCount = 0;
    let outlook401FetchCount = 0;

    origResolveDriver = svc.ChannelRegistry.ResolveDriver.bind(svc.ChannelRegistry);
    svc.ChannelRegistry.ResolveDriver = (channelType) => {
      const realDriver = origResolveDriver(channelType);
      if (['OutlookGraph', 'TeamsDelegatedChat', 'TeamsDelegatedChannels'].includes(channelType.DriverClass)) {
        return Object.assign(Object.create(realDriver), {
          SyncAccount: async (ctx) => {
            // H14: Strictly reject any non-fixture account entering test harness!
            if (!fixtureAccountIds.some((id) => UUIDsEqual(id, ctx.Account.ID))) {
              throw new Error(`H14 safety violation: non-fixture account '${ctx.Account.ID}' entered test harness.`);
            }
            seenPrincipals.push({
              AccountID: ctx.Account.ID,
              UserID: ctx.Principal.ContextUser.ID,
              Driver: channelType.DriverClass,
              Phase: phase,
            });

            if (phase === 'initial') {
              if (UUIDsEqual(ctx.Account.ID, aliceOutlook.ID)) {
                return PersistNormalizedSyncItems(
                  ctx,
                  [
                    makeItem({
                      threadId: `ext-th-alice-ol-1-${suffix}`,
                      msgId: `ext-msg-alice-ol-1-${suffix}`,
                      kind: 'Email',
                      senderName: 'CFO Office',
                      senderAddress: 'cfo@partner.example',
                      recipientName: 'Alice',
                      recipientAddress: alice.Email,
                      subject: `Urgent Board Deck Q1 ${suffix}`,
                      body: 'Overnight background-synced Outlook message: Q1 board deck ready.',
                    }),
                  ],
                  'LiveTestOutlook',
                );
              }
              if (UUIDsEqual(ctx.Account.ID, aliceTeams.ID)) {
                return PersistNormalizedSyncItems(
                  ctx,
                  [
                    makeItem({
                      threadId: `ext-th-alice-tm-1-${suffix}`,
                      msgId: `ext-msg-alice-tm-1-${suffix}`,
                      kind: 'Teams',
                      senderName: 'Engineering Lead',
                      senderAddress: 'lead@partner.example',
                      recipientName: 'Alice',
                      recipientAddress: alice.Email,
                      subject: `Teams Standup Notes ${suffix}`,
                      body: 'Overnight background-synced Teams message: all checks green.',
                    }),
                  ],
                  'LiveTestTeams',
                );
              }
              if (UUIDsEqual(ctx.Account.ID, bobOutlook.ID)) {
                return PersistNormalizedSyncItems(
                  ctx,
                  [
                    makeItem({
                      threadId: `ext-th-bob-ol-1-${suffix}`,
                      msgId: `ext-msg-bob-ol-1-${suffix}`,
                      kind: 'Email',
                      senderName: 'Finance',
                      senderAddress: 'finance@partner.example',
                      recipientName: 'Bob',
                      recipientAddress: bob.Email,
                      subject: `Bob Private Budget ${suffix}`,
                      body: 'Strictly private message for Bob only.',
                    }),
                  ],
                  'LiveTestBobOutlook',
                );
              }
            }

            if (phase === 'race') {
              raceFetchCount++;
              await new Promise((r) => setTimeout(r, 250));
              return PersistNormalizedSyncItems(
                ctx,
                [
                  makeItem({
                    threadId: `ext-th-alice-race-${suffix}`,
                    msgId: `ext-msg-alice-race-${suffix}`,
                    kind: 'Email',
                    senderName: 'Concurrency Tester',
                    senderAddress: 'race@partner.example',
                    recipientName: 'Alice',
                    recipientAddress: alice.Email,
                    subject: `Race Proof Subject ${suffix}`,
                    body: 'Must only ingest once under concurrent workers.',
                  }),
                ],
                'LiveTestRace',
              );
            }

            if (phase === 'crash_recovery') {
              return PersistNormalizedSyncItems(
                ctx,
                [
                  makeItem({
                    threadId: `ext-th-alice-race-${suffix}`,
                    msgId: `ext-msg-alice-race-${suffix}`,
                    kind: 'Email',
                    senderName: 'Concurrency Tester',
                    senderAddress: 'race@partner.example',
                    recipientName: 'Alice',
                    recipientAddress: alice.Email,
                    subject: `Race Proof Subject ${suffix}`,
                    body: 'Must only ingest once under concurrent workers.',
                  }),
                  makeItem({
                    threadId: `ext-th-alice-recovery-${suffix}`,
                    msgId: `ext-msg-alice-recovery-${suffix}`,
                    kind: 'Email',
                    senderName: 'Recovery Tester',
                    senderAddress: 'recovery@partner.example',
                    recipientName: 'Alice',
                    recipientAddress: alice.Email,
                    subject: `Post-Crash Recovery ${suffix}`,
                    body: 'Recovered cleanly after expired lease takeover.',
                  }),
                ],
                'LiveTestCrashRecovery',
              );
            }

            if (phase === 'reauth_401') {
              if (UUIDsEqual(ctx.Account.ID, aliceOutlook.ID)) {
                outlook401FetchCount++;
                throw new InboxChannelError(
                  'Microsoft Graph access token expired (HTTP 401)',
                  'Reauth Required',
                  'Definite',
                );
              }
              if (UUIDsEqual(ctx.Account.ID, aliceTeams.ID)) {
                return PersistNormalizedSyncItems(
                  ctx,
                  [
                    makeItem({
                      threadId: `ext-th-alice-tm-2-${suffix}`,
                      msgId: `ext-msg-alice-tm-2-${suffix}`,
                      kind: 'Teams',
                      senderName: 'Teammate',
                      senderAddress: 'teammate@partner.example',
                      recipientName: 'Alice',
                      recipientAddress: alice.Email,
                      subject: `Teams Keeps Syncing During Outlook 401 ${suffix}`,
                      body: 'Account B keeps syncing while Account A needs reauth.',
                    }),
                  ],
                  'LiveTestTeamsIsolation',
                );
              }
            }

            return { SyncedThreads: 0, SyncedMessages: 0, NewMessageIDs: [], NextCursorJSON: ctx.Account.SyncCursorJSON ?? '{}' };
          },
        });
      }
      return realDriver;
    };

    const driver = new InboxBackgroundSyncScheduledJobDriver();
    const runScheduledSweep = async (label) => {
      return driver.Execute({
        Schedule: {
          ID: tempFixtureJob.ID,
          Name: tempFixtureJob.Name,
          Configuration: JSON.stringify({
            BatchSize: 50,
            MaxConcurrency: 4,
            MaxStaggerMs: 5,
            LeaseDurationSeconds: 420,
            AccountIDs: fixtureAccountIds,
          }),
        },
        Run: { ID: crypto.randomUUID() },
        ContextUser: systemUser,
        Provider: provider,
        heartbeat: async () => true,
        LockOwner: `live-db-test-${label}-${suffix}`,
      });
    };

    // =========================================================================
    // CRITERION 1: No browser open -> Outlook & Teams messages arrive, triaged
    // =========================================================================
    phase = 'initial';
    const sweep1 = await runScheduledSweep('sweep1');
    assert.equal(sweep1.Success, true, `Sweep 1 failed: ${sweep1.ErrorMessage}`);
    assert.equal(sweep1.Details?.AccountsSucceeded, 3, `Expected strictly 3 fixture accounts succeeded, got ${JSON.stringify(sweep1.Details)}`);

    const aliceThreadsRes = await rv.RunView(
      { EntityName: 'MJ: Inbox Threads', ExtraFilter: `AccountID IN ('${aliceOutlook.ID}', '${aliceTeams.ID}')`, ResultType: 'simple' },
      alice,
    );
    assert.equal(aliceThreadsRes.Success, true);
    const aliceOutlookThread = aliceThreadsRes.Results.find((t) => String(t.Subject).includes(`Urgent Board Deck Q1 ${suffix}`));
    const aliceTeamsThread = aliceThreadsRes.Results.find((t) => String(t.Subject).includes(`Teams Standup Notes ${suffix}`));
    assert.ok(aliceOutlookThread, 'Criterion 1: Alice Outlook thread must exist via background sync');
    assert.ok(aliceTeamsThread, 'Criterion 1: Alice Teams thread must exist via background sync');
    assert.equal(aliceOutlookThread.TriagePriority, 'Urgent', 'Criterion 1: Deterministic triage rule must set TriagePriority=Urgent');

    // H07: Verify INGESTION_PENDING crash-recovery marker was cleanly cleared before cursor commit
    const aliceOlMsgRes = await rv.RunView(
      { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ProviderMessageID = 'ext-msg-alice-ol-1-${suffix}'`, ResultType: 'simple' },
      alice,
    );
    assert.equal(aliceOlMsgRes.Results.length, 1);
    assert.equal(
      String(aliceOlMsgRes.Results[0].MetadataJSON ?? '').includes('INGESTION_PENDING'),
      false,
      'H07: INGESTION_PENDING marker must be cleared once post-sync triage finishes before cursor commit',
    );

    const aliceOutlookReload = await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      alice,
    );
    assert.ok(aliceOutlookReload.Results[0].LastSyncedAt, 'LastSyncedAt must be stamped');
    assert.ok(aliceOutlookReload.Results[0].LastBackgroundSyncAt, 'LastBackgroundSyncAt must be stamped');
    assert.ok(aliceOutlookReload.Results[0].NextBackgroundSyncAt, 'NextBackgroundSyncAt must be scheduled');
    assert.ok(new Date(aliceOutlookReload.Results[0].NextBackgroundSyncAt).getTime() > Date.now() - 5000);

    // H06: Atomic RequireBackgroundDue=true in spInboxAcquireAccountSyncLease rejects not-yet-due account!
    const notDueToken = CreateAccountSyncLeaseOwner('not-due-check');
    const notDueAcquire = await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, notDueToken, 420, () => new Date(), true);
    assert.equal(notDueAcquire.Acquired, false, 'H06: RequireBackgroundDue=true must atomically refuse acquiring a future-scheduled account');
    console.log(`  ✅ Criterion 1 + H06 + H07 PASSED [${platform}]: Outlook & Teams ingested without browser, triaged (Priority=Urgent), INGESTION_PENDING cleared, atomic due-check enforced`);

    // =========================================================================
    // CRITERION 5: Strict Principal / Owner Isolation (System discovers; Owner syncs; RLS isolates)
    // =========================================================================
    const initialCalls = seenPrincipals.filter((c) => c.Phase === 'initial');
    for (const call of initialCalls) {
      if (UUIDsEqual(call.AccountID, aliceOutlook.ID) || UUIDsEqual(call.AccountID, aliceTeams.ID)) {
        assert.equal(UUIDsEqual(call.UserID, alice.ID), true, 'Alice account MUST sync under Alice ContextUser');
      }
      if (UUIDsEqual(call.AccountID, bobOutlook.ID)) {
        assert.equal(UUIDsEqual(call.UserID, bob.ID), true, 'Bob account MUST sync under Bob ContextUser');
      }
    }
    const bobSeesAliceThreads = await rv.RunView(
      { EntityName: 'MJ: Inbox Threads', ExtraFilter: `Subject LIKE '%${suffix}%'`, ResultType: 'simple' },
      bob,
    );
    assert.equal(
      bobSeesAliceThreads.Results.some((t) => String(t.Subject).includes('Urgent Board Deck') || String(t.Subject).includes('Teams Standup')),
      false,
      'Criterion 5: Bob MUST NEVER see Alice threads under live RLS',
    );
    assert.equal(
      bobSeesAliceThreads.Results.some((t) => String(t.Subject).includes('Bob Private Budget')),
      true,
      'Criterion 5: Bob must see his own thread',
    );
    const aliceSeesBobThreads = await rv.RunView(
      { EntityName: 'MJ: Inbox Threads', ExtraFilter: `Subject LIKE '%Bob Private Budget ${suffix}%'`, ResultType: 'simple' },
      alice,
    );
    assert.equal(aliceSeesBobThreads.Results.length, 0, 'Criterion 5: Alice MUST NEVER see Bob threads under live RLS');
    console.log(`  ✅ Criterion 5 PASSED [${platform}]: Per-owner ContextUser enforced & live RLS zero cross-user leakage`);

    // Helper for simulating low-level DB crash / lock states on operational columns (AllowUpdateAPI = 0)
    const schemaName = process.env.MJ_CORE_SCHEMA ?? '__mj';
    const execDirectSql = async (ssSql, pgSql, params = []) => {
      return provider.ExecuteSQL(platform === 'postgresql' ? pgSql : ssSql, params, { isMutation: true }, systemUser);
    };
    const execAdminOpSql = async (ssSql, pgSql, params = []) => {
      const safeParams = params.map((p) => (p instanceof Date ? p.toISOString() : p));
      return RunInEntityTransaction(provider, async () => {
        if (platform === 'postgresql') {
          await provider.ExecuteSQL("SELECT set_config('mj.inbox_op_write', '1', true)", [], { isMutation: true }, systemUser);
          return provider.ExecuteSQL(pgSql, safeParams, { isMutation: true }, systemUser);
        }
        await provider.ExecuteSQL("EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1, @read_only = 0", [], { isMutation: true }, systemUser);
        try {
          return await provider.ExecuteSQL(ssSql, safeParams, { isMutation: true }, systemUser);
        } finally {
          await provider.ExecuteSQL("EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0, @read_only = 0", [], { isMutation: true }, systemUser);
        }
      });
    };

    // =========================================================================
    // CRITERION 2: Two concurrent workers racing on SAME account -> 0 duplicates
    // =========================================================================
    const makeDueRes = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: null,
    });
    assert.equal(makeDueRes.Updated, true, 'UpdateInboxAccountSyncConfig must mark account due');

    phase = 'race';
    raceFetchCount = 0;
    const [r1, r2] = await Promise.all([
      svc.SyncAccount(provider, alice, aliceOutlook.ID, false, { Mode: 'background' }),
      svc.SyncAccount(provider, alice, aliceOutlook.ID, false, { Mode: 'foreground' }),
    ]);
    const winners = [r1, r2].filter((r) => r.Success && !r.AlreadyInProgress);
    const skipped = [r1, r2].filter((r) => r.AlreadyInProgress === true);
    assert.equal(winners.length, 1, `Criterion 2: Exactly 1 concurrent worker must win DB lease, got ${JSON.stringify([r1, r2])}`);
    assert.equal(skipped.length, 1, `Criterion 2: Exactly 1 concurrent worker must receive AlreadyInProgress=true, got ${JSON.stringify([r1, r2])}`);
    assert.equal(raceFetchCount, 1, 'Criterion 2: Provider SyncAccount must be invoked strictly ONCE under concurrency');

    const raceMsgsRes = await rv.RunView(
      { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ProviderMessageID = 'ext-msg-alice-race-${suffix}'`, ResultType: 'simple' },
      alice,
    );
    assert.equal(raceMsgsRes.Results.length, 1, 'Criterion 2: Exactly 1 message row (0 duplicates!)');
    console.log(`  ✅ Criterion 2 PASSED [${platform}]: Concurrent DB lease race -> 1 winner, 1 AlreadyInProgress, 0 duplicates`);

    // =========================================================================
    // CRITERION 3 + M01: Simulated mid-sync crash -> expired lease takeover, 0 lost/dup
    // =========================================================================
    const crashedToken = CreateAccountSyncLeaseOwner('crashed-worker');
    const acquiredCrashed = await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, crashedToken, 420);
    assert.equal(acquiredCrashed.Acquired, true, 'Crashed worker must acquire initial lease');

    // Before expiry, takeover is refused
    const earlyToken = CreateAccountSyncLeaseOwner('early-takeover');
    const earlyAcquire = await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, earlyToken, 420);
    assert.equal(earlyAcquire.Acquired, false, 'Active lease must block premature takeover');

    // Simulate worker crash & TTL expiry directly in DB (without releasing crashedToken)
    await execDirectSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [SyncLeaseExpiresAt] = DATEADD(SECOND, -60, SYSDATETIMEOFFSET()), [NextBackgroundSyncAt] = NULL WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "SyncLeaseExpiresAt" = clock_timestamp() - interval '60 seconds', "NextBackgroundSyncAt" = NULL WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );

    // M01: Expired lease CANNOT be renewed by the crashed owner!
    assert.equal(
      await RenewAccountSyncLease(provider, alice, aliceOutlook.ID, crashedToken, 420),
      false,
      'M01: spInboxRenewAccountSyncLease must refuse renewing an already-expired lease',
    );

    // Recovery worker syncs cleanly after expired lease takeover
    phase = 'crash_recovery';
    const recoveredSync = await svc.SyncAccount(provider, alice, aliceOutlook.ID, false, { Mode: 'background' });
    assert.equal(recoveredSync.Success, true, `Criterion 3: Recovery sync failed: ${recoveredSync.ErrorMessage}`);
    assert.notEqual(recoveredSync.AlreadyInProgress, true, 'Criterion 3: Recovery worker must take over expired lease');

    const recoveryMsgs = await rv.RunView(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ProviderMessageID IN ('ext-msg-alice-race-${suffix}', 'ext-msg-alice-recovery-${suffix}')`,
        ResultType: 'simple',
      },
      alice,
    );
    assert.equal(recoveryMsgs.Results.length, 2, 'Criterion 3: Both pre-crash and post-crash messages present with 0 lost and 0 duplicated');

    // Prove zombie release from crashedToken CANNOT clear a newly acquired active lease!
    const freshToken = CreateAccountSyncLeaseOwner('fresh-active');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, freshToken, 420)).Acquired, true);
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, crashedToken), false, 'Zombie crashedToken must NOT release freshToken lease');
    assert.equal(await RenewAccountSyncLease(provider, alice, aliceOutlook.ID, freshToken, 420), true, 'freshToken lease must remain intact');
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, freshToken), true, 'freshToken releases cleanly');
    console.log(`  ✅ Criterion 3 + M01 PASSED [${platform}]: Mid-sync crash expired lease takeover -> expired renew blocked, 0 lost, 0 duplicated, zombie release blocked`);

    // =========================================================================
    // CRITERION 6: Morning Chief of Staff briefing sees overnight background-synced messages
    // =========================================================================
    const briefingAction = MJGlobal.Instance.ClassFactory.CreateInstance(BaseAction, 'Get Inbox Briefing Summary') ?? new GetInboxBriefingSummaryAction();
    const briefingParams = [
      { Name: 'HorizonDays', Value: '1', Type: 'Input' },
      { Name: 'MaxItems', Value: '10', Type: 'Input' },
    ];
    const briefingRes = await briefingAction.Run({
      ContextUser: alice,
      Provider: provider,
      Params: briefingParams,
    });
    assert.equal(briefingRes.Success, true, `Criterion 6: Briefing action failed: ${briefingRes.Message}`);
    const summaryParam = briefingParams.find((p) => p.Name === 'BriefingSummaryJSON');
    const rawJson = typeof summaryParam?.Value === 'string' ? summaryParam.Value : String(briefingRes.Message ?? '{}');
    const briefingPayload = JSON.parse(rawJson);
    assert.ok(briefingPayload.UrgentCount >= 1, 'Criterion 6: Briefing must count urgent overnight thread');
    assert.ok(briefingPayload.LatestAccountSyncAt, 'Criterion 6: Briefing must expose LatestAccountSyncAt');
    const subjects = (briefingPayload.RecentHighlights ?? []).map((h) => String(h.Subject ?? ''));
    assert.ok(subjects.some((sub) => sub.includes(`Urgent Board Deck Q1 ${suffix}`)), `Criterion 6: Briefing must include overnight Outlook thread, got: ${JSON.stringify(subjects)}`);
    assert.ok(subjects.some((sub) => sub.includes(`Teams Standup Notes ${suffix}`)), `Criterion 6: Briefing must include overnight Teams thread, got: ${JSON.stringify(subjects)}`);
    assert.equal(subjects.some((sub) => sub.includes(`Bob Private Budget ${suffix}`)), false, 'Criterion 6: Briefing must NEVER leak Bob messages');
    console.log(`  ✅ Criterion 6 PASSED [${platform}]: Morning Chief of Staff briefing surfaced overnight Outlook & Teams threads cleanly`);

    // =========================================================================
    // BONUS: Work Surface Poll deduplication
    // =========================================================================
    const discoverAliceCoverage = async () => {
      const coverage = await DiscoverInboxCoveredWorkSurfaces({
        ContextUser: systemUser,
        Provider: provider,
        EligibleUserIDs: [alice.ID],
      });
      assert.equal(coverage.Status, 'active', 'Coverage status must be active');
      assert.equal(coverage.InboxBackgroundSyncActive, true, 'InboxBackgroundSyncActive must be true');
      const covered = coverage.CoveredSurfacesByUser.Get(alice.ID);
      assert.ok(covered, 'Alice must appear in inbox-covered work surfaces map');
      return covered;
    };

    // The TeamsChat surface polls chats AND channels, so an Inbox account for chats alone must not stop it.
    const chatOnlyCoverage = await discoverAliceCoverage();
    assert.equal(chatOnlyCoverage.has('teamschat'), false, 'TeamsChat must keep polling while Inbox BG Sync covers only Teams chats');

    // The briefing action in Criterion 6 discovers Alice's connected accounts, which created her Teams channels
    // account. Subscribe it to every channel.
    const channelsAccountRes = await rv.RunView(
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `UserConnectedAccountID = '${aliceUca.ID}' AND ChannelTypeID = '${teamsChannelsCh.ID}'`,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
      },
      alice,
    );
    assert.equal(channelsAccountRes.Success, true, `Alice Teams channels account query failed: ${channelsAccountRes.ErrorMessage}`);
    assert.equal(channelsAccountRes.Results.length, 1, 'Alice must have one Teams channels account');
    const aliceTeamsChannels = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await aliceTeamsChannels.Load(channelsAccountRes.Results[0].ID), true, 'Alice Teams channels account must load');
    aliceTeamsChannels.IsActive = true;
    aliceTeamsChannels.SyncPolicyJSON = JSON.stringify({ channelSubscription: { Mode: 'all_except_suppressed', FilterMode: 'all_messages' } });
    assert.equal(await aliceTeamsChannels.Save(), true, `Failed to subscribe Alice's Teams channels: ${aliceTeamsChannels.LatestResult?.CompleteMessage}`);
    fixtureAccountIds.push(aliceTeamsChannels.ID);

    const aliceCovered = await discoverAliceCoverage();
    assert.equal(aliceCovered.has('microsoftmail'), true, 'MicrosoftMail must be skipped by Work Surface Poll when Inbox BG Sync is active');
    assert.equal(aliceCovered.has('teamschat'), true, 'TeamsChat must be skipped by Work Surface Poll when Inbox BG Sync covers Teams chats and channels');
    assert.equal(aliceCovered.has('microsoftcalendar'), false, 'MicrosoftCalendar must remain handled by Work Surface Poll');
    assert.equal(aliceCovered.has('googlechat'), false, 'GoogleChat must remain handled by Work Surface Poll');
    assert.equal(aliceCovered.has('slack'), false, 'H10: Slack must remain handled by Work Surface Poll until live inbound Slack sync exists');
    console.log(`  ✅ Work Surface Poll Deduplication PASSED [${platform}]: MicrosoftMail + TeamsChat skipped while Calendars/Slack/GoogleChat stay active`);

    // =========================================================================
    // CRITERION 4 + M09 + M15: Expired token stops retrying, notifies ONCE, Account B continues, verified reauth resets!
    // =========================================================================
    phase = 'reauth_401';
    outlook401FetchCount = 0;

    for (const acctId of [aliceOutlook.ID, aliceTeams.ID]) {
      const dueRes = await UpdateInboxAccountSyncConfig(provider, systemUser, {
        AccountID: acctId,
        UpdateNextBackgroundSyncAt: true,
        NextBackgroundSyncAt: null,
      });
      assert.equal(dueRes.Updated, true);
    }

    const reauthSweep1 = await runScheduledSweep('reauth1');
    assert.equal(reauthSweep1.Success, true, `Reauth sweep 1 failed: ${reauthSweep1.ErrorMessage}`);
    assert.equal(outlook401FetchCount, 1, 'Account A should fail once on 401');

    const acctAAfter401 = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      alice,
    )).Results[0];
    assert.equal(acctAAfter401.HealthStatus, 'Reauth Required', 'Account A must be marked Reauth Required');
    assert.equal(acctAAfter401.NextBackgroundSyncAt, null, 'Account A must pause scheduled retries (NextBackgroundSyncAt = null)');
    assert.ok(acctAAfter401.ReauthNotifiedAt, 'Account A must stamp ReauthNotifiedAt');

    // M15: Work Surface Poll coverage excludes Reauth Required Outlook while keeping healthy Teams covered
    const coverageDuringReauth = await DiscoverInboxCoveredWorkSurfaces({
      ContextUser: systemUser,
      Provider: provider,
      EligibleUserIDs: [alice.ID],
    });
    const aliceCoveredDuringReauth = coverageDuringReauth.CoveredSurfacesByUser.Get(alice.ID);
    assert.equal(aliceCoveredDuringReauth?.has('microsoftmail') ?? false, false, 'M15: Reauth Required Outlook account must not be reported as actively covered');
    assert.equal(aliceCoveredDuringReauth?.has('teamschat') ?? false, true, 'M15: Healthy Teams account remains covered');

    // Verify Account B (Teams) synced cleanly despite Account A throwing 401!
    const teamsIsolationRes = await rv.RunView(
      { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ProviderMessageID = 'ext-msg-alice-tm-2-${suffix}'`, ResultType: 'simple' },
      alice,
    );
    assert.equal(teamsIsolationRes.Results.length, 1, 'Criterion 4: Account B (Teams) must continue syncing cleanly');

    // Verify EXACTLY 1 reauth notification exists in DB for Alice
    const notifsAfter1 = await rv.RunView(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: `UserID = '${alice.ID}' AND Title LIKE '%Alice Outlook ${suffix}%'`,
        ResultType: 'simple',
        BypassCache: true,
      },
      systemUser,
    );
    assert.equal(notifsAfter1.Results.length, 1, `Criterion 4: Alice must receive EXACTLY 1 reauth notification, got ${notifsAfter1.Results.length}`);

    // Sweep #2: Account A is SKIPPED automatically (zero extra fetches, zero extra notifications!)
    const reauthSweep2 = await runScheduledSweep('reauth2');
    assert.equal(reauthSweep2.Success, true);
    assert.equal(outlook401FetchCount, 1, 'Criterion 4: Scheduled sweep #2 must NOT retry paused Reauth Required Account A');

    // Foreground manual retry while still 401 -> still ONLY 1 notification!
    const manualRetry401 = await svc.SyncAccount(provider, alice, aliceOutlook.ID, false, { Mode: 'foreground' });
    assert.equal(manualRetry401.Success, false);
    assert.equal(manualRetry401.ReauthNotified, false, 'Second 401 must NOT re-notify while ReauthNotifiedAt is set');
    const notifsAfter2 = await rv.RunView(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: `UserID = '${alice.ID}' AND Title LIKE '%Alice Outlook ${suffix}%'`,
        ResultType: 'simple',
        BypassCache: true,
      },
      systemUser,
    );
    assert.equal(notifsAfter2.Results.length, 1, 'Criterion 4: Notification count must STILL be strictly 1 (never twice!)');

    // M09: Routine token refresh (LastRefreshedAt only, no Status transition or ConnectedAt update) MUST NOT clear Reauth Required!
    const ucaRefreshOnly = await provider.GetEntityObject('MJ: User Connected Accounts', systemUser);
    assert.equal(await ucaRefreshOnly.Load(aliceUca.ID), true);
    ucaRefreshOnly.LastRefreshedAt = new Date();
    assert.equal(await ucaRefreshOnly.Save(), true);
    const acctAfterRefreshOnly = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      alice,
    )).Results[0];
    assert.equal(acctAfterRefreshOnly.HealthStatus, 'Reauth Required', 'M09: Routine LastRefreshedAt update must NOT clear Reauth Required');

    // Verified re-authentication (ConnectedAt updated) -> automatically clears ReauthNotifiedAt & restores Healthy!
    const ucaReload = await provider.GetEntityObject('MJ: User Connected Accounts', systemUser);
    assert.equal(await ucaReload.Load(aliceUca.ID), true);
    ucaReload.Status = 'Connected';
    ucaReload.ConnectedAt = new Date();
    assert.equal(await ucaReload.Save(), true, `Failed to save re-authenticated UCA: ${ucaReload.LatestResult?.CompleteMessage}`);

    const acctAAfterReauth = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      alice,
    )).Results[0];
    assert.equal(acctAAfterReauth.HealthStatus, 'Healthy', 'Re-authentication must restore HealthStatus=Healthy');
    assert.equal(acctAAfterReauth.ReauthNotifiedAt, null, 'Re-authentication must clear ReauthNotifiedAt');
    assert.equal(acctAAfterReauth.ConsecutiveSyncErrors, 0, 'Re-authentication must reset ConsecutiveSyncErrors=0');
    console.log(`  ✅ Criterion 4 + M09 + M15 PASSED [${platform}]: 401 paused Account A, notified ONCE, kept Account B syncing, ignored routine refresh, auto-reset on verified re-auth`);

    // =========================================================================
    // R2-L05 LIVE FAILURE-WINDOW PROOFS (R2-H03, R2-H04, R2-H05, R2-H06, R2-H07, R2-H12, R2-M04, R2-M16)
    // =========================================================================

    // R2-H03: Active worker loses lease -> stale CommitAccountSyncBookkeeping returns LEASE_LOST and leaves winner's cursor intact
    const w1Token = CreateAccountSyncLeaseOwner('r2-h03-w1');
    const w2Token = CreateAccountSyncLeaseOwner('r2-h03-w2');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, w1Token, 120)).Acquired, true);
    // R3-H02: AssertAccountSyncLeaseHeldInTransaction succeeds inside RunInEntityTransaction while w1 holds lease!
    const w1HeldTx = await RunInEntityTransaction(provider, async () =>
      AssertAccountSyncLeaseHeldInTransaction(provider, alice, aliceOutlook.ID, w1Token),
    );
    assert.equal(w1HeldTx, true, 'R3-H02: spInboxAssertAccountSyncLeaseHeld must succeed when w1 holds unexpired lease');
    await execDirectSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [SyncLeaseExpiresAt] = DATEADD(SECOND, -10, SYSDATETIMEOFFSET()) WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "SyncLeaseExpiresAt" = clock_timestamp() - interval '10 seconds' WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, w2Token, 120)).Acquired, true);
    // R3-H02: After w2 takes over, w1 transactional fence MUST return false before any thread/message write!
    const w1LostTx = await RunInEntityTransaction(provider, async () =>
      AssertAccountSyncLeaseHeldInTransaction(provider, alice, aliceOutlook.ID, w1Token),
    );
    assert.equal(w1LostTx, false, 'R3-H02: spInboxAssertAccountSyncLeaseHeld must reject stale worker w1 inside transaction');
    const revNowRow = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    const w2Commit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: w2Token,
      ExpectedConfigRevision: Number(revNowRow.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
      HealthStatus: 'Healthy',
      UpdateLastSyncError: true,
      LastSyncError: null,
      UpdateCursor: true,
      SyncCursorJSON: '{"cursor":"worker2-winner"}',
      LastSyncedAt: new Date(),
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: new Date(Date.now() + 300_000),
      ConsecutiveSyncErrors: 0,
      ClearProviderRetryAfter: true,
    });
    assert.equal(w2Commit.Committed, true, 'R2-H03: Winner w2 commit must succeed');
    const staleW1Commit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: w1Token,
      ExpectedConfigRevision: Number(revNowRow.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
      HealthStatus: 'Disconnected',
      UpdateLastSyncError: true,
      LastSyncError: 'Stale worker overwrite',
      UpdateCursor: true,
      SyncCursorJSON: '{"cursor":"worker1-stale"}',
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: null,
      ConsecutiveSyncErrors: 5,
    });
    assert.equal(staleW1Commit.Committed, false, 'R2-H03: Stale worker w1 commit MUST be rejected');
    assert.equal(staleW1Commit.Reason, 'LEASE_LOST', 'R2-H03: Rejection reason must be LEASE_LOST');
    const afterH03 = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterH03.SyncCursorJSON, '{"cursor":"worker2-winner"}', 'R2-H03: Winner cursor must remain intact');
    assert.equal(afterH03.HealthStatus, 'Healthy', 'R2-H03: Winner health must remain Healthy');
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, w2Token), true);

    // R2-H12 + R2-M16: Active ProviderRetryAfterUntil cooldown survives cursor reset & interval edit, and SyncConfigRevision fences stale cursor!
    const cooldownUntil = new Date(Date.now() + 600_000);
    const revBeforeCfg = Number(afterH03.SyncConfigRevision ?? 0);
    const h12Token = CreateAccountSyncLeaseOwner('r2-h12-worker');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, h12Token, 120)).Acquired, true);
    const throttledCommit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h12Token,
      ExpectedConfigRevision: revBeforeCfg,
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
      HealthStatus: 'Throttled',
      UpdateLastSyncError: true,
      LastSyncError: 'HTTP 429 Retry-After 600s',
      UpdateCursor: false,
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: cooldownUntil,
      ConsecutiveSyncErrors: 1,
      ProviderRetryAfterUntil: cooldownUntil,
    });
    assert.equal(throttledCommit.Committed, true);
    // User resets cursor and sets 60m interval while worker still holds lease -> revision bumps, cooldown preserved!
    const cfgUpdate = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      ResetCursor: true,
      UpdateBgInterval: true,
      BackgroundSyncIntervalMinutes: 60,
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: null,
    });
    assert.equal(cfgUpdate.Updated, true);
    assert.equal(cfgUpdate.SyncConfigRevision, revBeforeCfg + 1, 'R2-H12: SyncConfigRevision must increment');
    // R3-M08: Stale ExpectedConfigRevision returns Conflict=true without mutating row!
    const staleCfgConflict = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      ExpectedConfigRevision: revBeforeCfg,
      UpdateIsActive: true,
      IsActive: false,
    });
    assert.equal(staleCfgConflict.Updated, false, 'R3-M08: Stale ExpectedConfigRevision must NOT update');
    assert.equal(staleCfgConflict.Conflict, true, 'R3-M08: Stale ExpectedConfigRevision must return Conflict=true');
    // R3-M09: Interval-only update with ResetCursor=false increments SyncConfigRevision while keeping CursorResetRevision unchanged!
    const cursorRevAfterReset = cfgUpdate.CursorResetRevision;
    const intervalOnlyCfg = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      ExpectedConfigRevision: cfgUpdate.SyncConfigRevision,
      UpdateBgInterval: true,
      BackgroundSyncIntervalMinutes: 30,
    });
    assert.equal(intervalOnlyCfg.Updated, true);
    assert.equal(intervalOnlyCfg.SyncConfigRevision, cfgUpdate.SyncConfigRevision + 1, 'R3-M09: SyncConfigRevision increments on interval edit');
    assert.equal(intervalOnlyCfg.CursorResetRevision, cursorRevAfterReset, 'R3-M09: CursorResetRevision must NOT increment on interval-only edit');
    assert.ok(
      cfgUpdate.NextBackgroundSyncAt && cfgUpdate.NextBackgroundSyncAt.getTime() >= cooldownUntil.getTime() - 2000,
      'R2-M16: ResetCursor must preserve active ProviderRetryAfterUntil cooldown',
    );
    // Stale worker commits with OLD ExpectedConfigRevision trying to write old cursor & 5m interval -> cursor stays NULL!
    const staleRevCommit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h12Token,
      ExpectedConfigRevision: revBeforeCfg,
      ExpectedCursorResetRevision: Number(afterH03.CursorResetRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
      HealthStatus: 'Healthy',
      UpdateLastSyncError: true,
      LastSyncError: null,
      UpdateCursor: true,
      SyncCursorJSON: '{"cursor":"pre-reset-stale"}',
      LastSyncedAt: new Date(),
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: new Date(Date.now() + 60_000),
      ConsecutiveSyncErrors: 0,
      ClearProviderRetryAfter: false,
    });
    assert.equal(staleRevCommit.Committed, true);
    const afterH12 = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterH12.SyncCursorJSON, null, 'R2-H12: Stale revision commit must NOT overwrite cursor reset');
    assert.ok(
      new Date(afterH12.NextBackgroundSyncAt).getTime() >= cooldownUntil.getTime() - 2000,
      'R2-M16: Active ProviderRetryAfterUntil cooldown must remain enforced',
    );
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, h12Token), true);
    // Clear cooldown for subsequent tests
    await execDirectSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [ProviderRetryAfterUntil] = NULL, [NextBackgroundSyncAt] = NULL WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "ProviderRetryAfterUntil" = NULL, "NextBackgroundSyncAt" = NULL WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );

    // R2-H05 + R2-H06 + R2-H07: Durable reauth pending + reconnect during delivery + ReconcileReauthAccounts self-healing!
    const ucaLiveBefore = (await rv.RunView(
      { EntityName: 'MJ: User Connected Accounts', ExtraFilter: `ID = '${aliceUca.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    const oldConnAt = new Date(ucaLiveBefore.ConnectedAt);
    const h06Token = CreateAccountSyncLeaseOwner('r2-h06-worker');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, h06Token, 120)).Acquired, true);
    const enterReauthRes = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h06Token,
      ExpectedConfigRevision: Number(afterH12.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: oldConnAt,
      HealthStatus: 'Reauth Required',
      UpdateLastSyncError: true,
      LastSyncError: 'HTTP 401 simulated',
      ConsecutiveSyncErrors: 1,
      EnterReauthEpisode: true,
    });
    assert.equal(enterReauthRes.Committed, true);
    assert.equal(enterReauthRes.ShouldSendReauthNotification, true);
    const epA = enterReauthRes.ReauthEpisodeID;
    assert.ok(epA, 'R3-H05: Entering reauth episode must mint immutable ReauthEpisodeID');

    // R3-H05: Expire initial claim TTL and race TWO concurrent reconcilers calling spInboxClaimReauthNotificationDelivery -> EXACTLY ONE wins!
    await execDirectSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [ReauthNotificationClaimExpiresAt] = DATEADD(SECOND, -5, SYSDATETIMEOFFSET()) WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "ReauthNotificationClaimExpiresAt" = clock_timestamp() - interval '5 seconds' WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );
    const [liveClaim1, liveClaim2] = await Promise.all([
      ClaimReauthNotificationDelivery(provider, systemUser, aliceOutlook.ID, 120),
      ClaimReauthNotificationDelivery(provider, systemUser, aliceOutlook.ID, 120),
    ]);
    assert.equal(
      [liveClaim1.Claimed, liveClaim2.Claimed].filter(Boolean).length,
      1,
      'R3-H05: Concurrent spInboxClaimReauthNotificationDelivery must grant exclusive delivery to EXACTLY ONE reconciler',
    );

    // R3-H07: Mid-sync UCA binding mismatch must be rejected as BINDING_CHANGED!
    const wrongUcaCommit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h06Token,
      ExpectedConfigRevision: Number(afterH12.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: crypto.randomUUID(),
      ExpectedConnectedAt: oldConnAt,
      HealthStatus: 'Healthy',
      UpdateLastSyncError: true,
      LastSyncError: null,
      ConsecutiveSyncErrors: 0,
    });
    assert.equal(wrongUcaCommit.Committed, false);
    assert.equal(wrongUcaCommit.Reason, 'BINDING_CHANGED', 'R3-H07: Mismatched ExpectedConnectedAccountID must return BINDING_CHANGED');

    // User reconnects WHILE notification delivery is in flight!
    const ucaReconnect2 = await provider.GetEntityObject('MJ: User Connected Accounts', systemUser);
    assert.equal(await ucaReconnect2.Load(aliceUca.ID), true);
    ucaReconnect2.Status = 'Connected';
    ucaReconnect2.ConnectedAt = new Date(Date.now() + 5000);
    assert.equal(await ucaReconnect2.Save(), true);

    // Late MarkReauthNotificationDelivered MUST return false and NEVER restore Reauth Required!
    assert.equal(
      await MarkReauthNotificationDelivered(provider, systemUser, aliceOutlook.ID, epA, aliceUca.ID),
      false,
      'R2-H06/R3-H05: Late MarkReauthNotificationDelivered after reconnect must return false',
    );
    // R3-H07: Late stale Healthy commit with oldConnAt MUST ALSO be fenced as RECONNECTED!
    const staleHealthyRes = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h06Token,
      ExpectedConfigRevision: Number(afterH12.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: oldConnAt,
      HealthStatus: 'Healthy',
      UpdateCursor: true,
      SyncCursorJSON: '{"cursor":"stale-pre-reconnect"}',
      ConsecutiveSyncErrors: 0,
    });
    assert.equal(staleHealthyRes.Committed, false);
    assert.equal(staleHealthyRes.Reason, 'RECONNECTED', 'R3-H07: Stale Healthy commit after reconnect must be fenced as RECONNECTED');

    // Late stale EnterReauthEpisode with oldConnAt MUST return RECONNECTED and keep Healthy!
    const staleReauthRes = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h06Token,
      ExpectedConfigRevision: Number(afterH12.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: oldConnAt,
      HealthStatus: 'Reauth Required',
      UpdateLastSyncError: true,
      LastSyncError: 'Stale 401 after reconnect',
      ConsecutiveSyncErrors: 2,
      EnterReauthEpisode: true,
    });
    assert.equal(staleReauthRes.Committed, false);
    assert.equal(staleReauthRes.Reason, 'RECONNECTED', 'R2-H06: Stale 401 after reconnect must be fenced as RECONNECTED');

    // R3-H05: Enter Episode B -> verify stale Episode A acknowledgement CANNOT consume Episode B!
    const enterEpB = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h06Token,
      ExpectedConfigRevision: Number(afterH12.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: ucaReconnect2.ConnectedAt,
      HealthStatus: 'Reauth Required',
      UpdateLastSyncError: true,
      LastSyncError: 'HTTP 401 episode B',
      ConsecutiveSyncErrors: 1,
      EnterReauthEpisode: true,
    });
    assert.equal(enterEpB.Committed, true);
    const epB = enterEpB.ReauthEpisodeID;
    assert.ok(epB && epB !== epA, 'R3-H05: Episode B must mint a distinct ReauthEpisodeID');
    assert.equal(
      await MarkReauthNotificationDelivered(provider, systemUser, aliceOutlook.ID, epA, aliceUca.ID),
      false,
      'R3-H05: Stale Episode A mark MUST NOT consume Episode B',
    );
    assert.equal(
      await MarkReauthNotificationDelivered(provider, systemUser, aliceOutlook.ID, epB, aliceUca.ID),
      true,
      'R3-H05: Matching Episode B mark must succeed',
    );
    // R3-H07: Episode-fenced ResetInboxAccountAfterReconnect rejects wrong episode ID!
    assert.equal(
      await ResetInboxAccountAfterReconnect(provider, systemUser, aliceOutlook.ID, aliceUca.ID, epA),
      false,
      'R3-H07: ResetInboxAccountAfterReconnect with stale Episode A must return false',
    );
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, h06Token), true);

    // R2-H07: Simulate a missed reconnect reset (DB row stuck in Reauth Required with older LastReauthEpisodeConnectedAt)
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Reauth Required', [ReauthNotificationPending] = 1, [ReauthNotifiedAt] = NULL, [LastReauthEpisodeConnectedAt] = @p1 WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Reauth Required', "ReauthNotificationPending" = TRUE, "ReauthNotifiedAt" = NULL, "LastReauthEpisodeConnectedAt" = $2 WHERE "ID" = $1`,
      [aliceOutlook.ID, oldConnAt],
    );
    const reconcileResetOutcome = await svc.ReconcileReauthAccounts(provider, systemUser, { AccountIDs: [aliceOutlook.ID] });
    assert.equal(reconcileResetOutcome.AccountsResetAfterReconnect, 1, 'R2-H07: ReconcileReauthAccounts must self-heal missed reconnect reset');

    // R2-H05/R3-H05: Simulate failed notification delivery (Reauth Required with current episode ConnectedAt, ReauthEpisodeID, expired claim TTL & ReauthNotificationPending = 1)
    const simEpC = crypto.randomUUID();
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Reauth Required', [ReauthNotificationPending] = 1, [ReauthNotifiedAt] = NULL, [ReauthEpisodeID] = @p2, [ReauthNotificationClaimExpiresAt] = NULL, [LastReauthEpisodeConnectedAt] = @p1 WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Reauth Required', "ReauthNotificationPending" = TRUE, "ReauthNotifiedAt" = NULL, "ReauthEpisodeID" = $3, "ReauthNotificationClaimExpiresAt" = NULL, "LastReauthEpisodeConnectedAt" = $2 WHERE "ID" = $1`,
      [aliceOutlook.ID, ucaReconnect2.ConnectedAt, simEpC],
    );
    const reconcileNotifOutcome = await svc.ReconcileReauthAccounts(provider, systemUser, { AccountIDs: [aliceOutlook.ID] });
    assert.equal(reconcileNotifOutcome.PendingNotificationsDelivered, 1, 'R2-H05: ReconcileReauthAccounts must deliver durable pending reauth notification');
    const afterPendingRetry = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.ok(afterPendingRetry.ReauthNotifiedAt, 'R2-H05: ReauthNotifiedAt must be stamped after delivery retry');
    assert.equal(Boolean(afterPendingRetry.ReauthNotificationPending), false, 'R2-H05: ReauthNotificationPending must clear after delivery');
    // Restore Healthy for R2-H04 & R2-M04 tests
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Healthy', [ReauthNotifiedAt] = NULL, [ReauthNotificationPending] = 0, [NextBackgroundSyncAt] = NULL WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Healthy', "ReauthNotifiedAt" = NULL, "ReauthNotificationPending" = FALSE, "NextBackgroundSyncAt" = NULL WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );

    // R2-H04: Crash immediately after message creation -> recovery runs FULL ingestion & clears INGESTION_PENDING even when provider returns 0 new messages!
    const crashItem = makeItem({
      threadId: `ext-thr-h04-crash-${suffix}`,
      msgId: `ext-msg-h04-crash-${suffix}`,
      kind: 'Email',
      senderName: 'CFO',
      senderAddress: 'cfo@example.test',
      recipientName: 'Alice',
      recipientAddress: alice.Email,
      subject: `Urgent Board Deck Q1 Crash Recovery ${suffix}`,
      body: 'Persisted right before worker crash',
    });
    const aliceOutlookEntity = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await aliceOutlookEntity.Load(aliceOutlook.ID), true);
    const outlookChEntity = await provider.GetEntityObject('MJ: Inbox Channel Types', alice);
    assert.equal(await outlookChEntity.Load(outlookCh.ID), true);
    const crashedPersist = await PersistNormalizedSyncItems(
      {
        Provider: provider,
        Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false },
        ChannelType: outlookChEntity,
        Account: aliceOutlookEntity,
        HmacSecret: process.env.INBOX_HMAC_SECRET,
      },
      [crashItem],
      'live-r2-h04-crash-sim',
    );
    assert.equal(crashedPersist.SyncedMessages, 1);
    // Confirm INGESTION_PENDING is persisted right after crash BEFORE recovery runs
    const preRecoveryMsg = (await rv.RunView(
      { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ProviderMessageID = 'ext-msg-h04-crash-${suffix}'`, ResultType: 'simple', BypassCache: true },
      alice,
    )).Results[0];
    assert.equal(String(preRecoveryMsg.MetadataJSON ?? '').includes('INGESTION_PENDING'), true, 'R2-H04: Pre-recovery message must carry INGESTION_PENDING');
    // Recovery sync with provider returning 0 new messages (deduped!) must STILL replay full ingestion + deterministic Urgent rule!
    phase = 'r2_h04_dedupe_noop';
    const h04RecoverySync = await svc.SyncAccount(provider, alice, aliceOutlook.ID, false, { Mode: 'background' });
    assert.equal(h04RecoverySync.Success, true, `R2-H04 recovery sync failed: ${h04RecoverySync.ErrorMessage}`);
    const postRecoveryMsg = (await rv.RunView(
      { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ProviderMessageID = 'ext-msg-h04-crash-${suffix}'`, ResultType: 'simple', BypassCache: true },
      alice,
    )).Results[0];
    assert.equal(String(postRecoveryMsg.MetadataJSON ?? '').includes('INGESTION_PENDING'), false, 'R2-H04: INGESTION_PENDING must be cleared after full recovery');
    const postRecoveryThread = (await rv.RunView(
      { EntityName: 'MJ: Inbox Threads', ExtraFilter: `ID = '${postRecoveryMsg.ThreadID}'`, ResultType: 'simple', BypassCache: true },
      alice,
    )).Results[0];
    assert.equal(postRecoveryThread.TriagePriority, 'Urgent', 'R2-H04: Deterministic rule must run on recovered INGESTION_PENDING message');

    // R2-M04: Blocked row-lock wait on second DB connection verifies lease expiry is sampled AFTER lock release!
    const lockWaitMs = 2500;
    let lockReleasedAtMs = 0;
    if (platform === 'postgresql') {
      const pgMod = require('../../PostgreSQLDataProvider/node_modules/pg');
      const client = new pgMod.Client(conn.pgConfig);
      await client.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT "ID" FROM "${schemaName}"."InboxAccount" WHERE "ID" = $1 FOR UPDATE`, [aliceOutlook.ID]);
        const waiterPromise = AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, CreateAccountSyncLeaseOwner('r2-m04-pg'), 30);
        await new Promise((r) => setTimeout(r, lockWaitMs));
        lockReleasedAtMs = Date.now();
        await client.query('COMMIT');
        const acquiredAfterWait = await waiterPromise;
        assert.equal(acquiredAfterWait.Acquired, true, 'R2-M04 PG: Lease acquisition must succeed after lock release');
        assert.ok(
          acquiredAfterWait.ExpiresAt && acquiredAfterWait.ExpiresAt.getTime() - lockReleasedAtMs >= 29_000,
          `R2-M04 PG: Lease TTL must be sampled AFTER lock release (remaining=${acquiredAfterWait.ExpiresAt ? acquiredAfterWait.ExpiresAt.getTime() - lockReleasedAtMs : -1}ms)`,
        );
        await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, acquiredAfterWait.LeaseOwner);
      } finally {
        await client.end();
      }
    } else {
      const sqlMod = conn.mssql;
      const tx = new sqlMod.Transaction(conn.sqlPool);
      await tx.begin();
      try {
        const req = new sqlMod.Request(tx);
        req.input('id', sqlMod.UniqueIdentifier, aliceOutlook.ID);
        await req.query(`SELECT [ID] FROM [${schemaName}].[InboxAccount] WITH (UPDLOCK, ROWLOCK) WHERE [ID] = @id`);
        const waiterPromise = AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, CreateAccountSyncLeaseOwner('r2-m04-ss'), 30);
        await new Promise((r) => setTimeout(r, lockWaitMs));
        lockReleasedAtMs = Date.now();
        await tx.commit();
        const acquiredAfterWait = await waiterPromise;
        assert.equal(acquiredAfterWait.Acquired, true, 'R2-M04 SQL Server: Lease acquisition must succeed after lock release');
        assert.ok(
          acquiredAfterWait.ExpiresAt && acquiredAfterWait.ExpiresAt.getTime() - lockReleasedAtMs >= 29_000,
          `R2-M04 SQL Server: Lease TTL must be sampled AFTER lock release (remaining=${acquiredAfterWait.ExpiresAt ? acquiredAfterWait.ExpiresAt.getTime() - lockReleasedAtMs : -1}ms)`,
        );
        await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, acquiredAfterWait.LeaseOwner);
      } catch (lockErr) {
        try { await tx.rollback(); } catch { /* already closed */ }
        throw lockErr;
      }
    }
    console.log(`  ✅ R2-L05 Failure-Window Proofs PASSED [${platform}]: H03 stale-lease fence, H04 crash recovery, H05/H06/H07 durable reauth & reconnect healing, H12/M16 revision+cooldown fence, M04 post-lock lease TTL!`);

    // =========================================================================
    // ROUND 4 LIVE DUAL-DB FAILURE-WINDOW PROOFS (Gates 6, 7, 8, 12 + R4-M11)
    // =========================================================================

    // --- LIVE Gate 6 (R4-H05): Expire reauth notification claim while Worker A is suspended before send -> exact 1 durable row! ---
    const epLiveH05 = crypto.randomUUID();
    const liveUcaTsH05 = await getLiveAliceUcaConnectedAt();
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Reauth Required', [ReauthNotificationPending] = 1, [ReauthNotifiedAt] = NULL, [ReauthEpisodeID] = @p2, [ReauthNotificationClaimExpiresAt] = NULL, [LastReauthEpisodeConnectedAt] = @p1 WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Reauth Required', "ReauthNotificationPending" = TRUE, "ReauthNotifiedAt" = NULL, "ReauthEpisodeID" = $3, "ReauthNotificationClaimExpiresAt" = NULL, "LastReauthEpisodeConnectedAt" = $2 WHERE "ID" = $1`,
      [aliceOutlook.ID, liveUcaTsH05, epLiveH05],
    );
    const liveClaimA = await ClaimReauthNotificationDelivery(provider, systemUser, aliceOutlook.ID, 60, Date.now(), epLiveH05);
    assert.equal(liveClaimA.Claimed, true, 'R4-H05: Worker A must acquire initial DB claim');
    assert.ok(liveClaimA.ClaimExpiresAt, 'R4-H05: Claim must return exact ClaimExpiresAt');
    let liveWorkerBSent = false;
    const liveWorkerASent = await SendOnceOnlyReauthNotification({
      Provider: provider,
      OwnerUser: alice,
      AccountID: aliceOutlook.ID,
      AccountDisplayLabel: aliceOutlook.DisplayLabel,
      AddressOrHandle: aliceOutlook.AddressOrHandle,
      ReauthEpisodeID: epLiveH05,
      ClaimExpiresAt: liveClaimA.ClaimExpiresAt,
      ExpectedConnectedAccountID: aliceUca.ID,
      MarkDeliveredAtomically: true,
      OnBeforeDeliveryCommitForTest: async () => {
        // Expire Worker A's DB claim while Worker A is suspended immediately before atomic delivery!
        await execDirectSql(
          `UPDATE [${schemaName}].[InboxAccount] SET [ReauthNotificationClaimExpiresAt] = DATEADD(SECOND, -10, SYSDATETIMEOFFSET()) WHERE [ID] = @p0`,
          `UPDATE "${schemaName}"."InboxAccount" SET "ReauthNotificationClaimExpiresAt" = clock_timestamp() - interval '10 seconds' WHERE "ID" = $1`,
          [aliceOutlook.ID],
        );
        const liveClaimB = await ClaimReauthNotificationDelivery(provider, systemUser, aliceOutlook.ID, 60, Date.now(), epLiveH05);
        assert.equal(liveClaimB.Claimed, true, 'R4-H05: Worker B must acquire replacement claim after expiry');
        liveWorkerBSent = await SendOnceOnlyReauthNotification({
          Provider: provider,
          OwnerUser: alice,
          AccountID: aliceOutlook.ID,
          AccountDisplayLabel: aliceOutlook.DisplayLabel,
          AddressOrHandle: aliceOutlook.AddressOrHandle,
          ReauthEpisodeID: epLiveH05,
          ClaimExpiresAt: liveClaimB.ClaimExpiresAt,
          ExpectedConnectedAccountID: aliceUca.ID,
          MarkDeliveredAtomically: true,
        });
      },
    });
    assert.equal(liveWorkerBSent, true, 'R4-H05: Worker B must succeed');
    assert.equal(liveWorkerASent, false, 'R4-H05: Suspended Worker A must abort via spInboxAssertReauthClaimHeld');
    const h05NotifRes = await rv.RunView(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: `UserID = '${alice.ID}' AND ResourceRecordID = '${aliceOutlook.ID}' AND ResourceConfiguration LIKE '%${epLiveH05}%'`,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
      },
      systemUser,
    );
    assert.equal(h05NotifRes.Success && h05NotifRes.Results.length === 1, true, `R4-H05: Expected EXACTLY 1 durable notification row for episode ${epLiveH05}, got ${h05NotifRes.Results.length}`);

    // --- LIVE Gate 7 (R4-H06 / R5-L10): Two concurrent reconnects across TWO INDEPENDENT DB PROVIDERS/POOLS (bypassing in-process mutex) -> strictly increasing ConnectedAt generations + bound account NULL ExpectedConnectedAt fails closed! ---
    const conn2 = await createLiveProvider();
    try {
      const ucaSnap1 = await provider.GetEntityObject('MJ: User Connected Accounts', systemUser);
      const ucaSnap2 = await conn2.provider.GetEntityObject('MJ: User Connected Accounts', systemUser);
      assert.equal(await ucaSnap1.Load(aliceUca.ID), true);
      assert.equal(await ucaSnap2.Load(aliceUca.ID), true);
      const staleBaseDate = new Date(Date.now() - 86_400_000);
      const preRaceLiveTs = (await getLiveAliceUcaConnectedAt()).getTime();
      ucaSnap1.Status = 'Connected';
      ucaSnap1.ConnectedAt = new Date(staleBaseDate.getTime());
      ucaSnap2.Status = 'Connected';
      ucaSnap2.ConnectedAt = new Date(staleBaseDate.getTime());
      const [rSnap1, rSnap2] = await Promise.all([ucaSnap1.Save(), ucaSnap2.Save()]);
      assert.equal(rSnap1 && rSnap2, true, 'R4-H06/R5-L10: Both cross-connection concurrent reconnect saves must succeed under DB row lock');
      const gen1 = new Date(ucaSnap1.ConnectedAt).getTime();
      const gen2 = new Date(ucaSnap2.ConnectedAt).getTime();
      assert.ok(Math.min(gen1, gen2) > preRaceLiveTs, `R4-H06: Both generations (${gen1}, ${gen2}) must strictly exceed pre-race DB ConnectedAt (${preRaceLiveTs})`);
      assert.notEqual(gen1, gen2, `R4-H06/R5-L10: Cross-connection concurrent reconnects must produce strictly distinct increasing generations (${gen1} vs ${gen2})`);
    } finally {
      await conn2.close();
    }

    // Also prove bound account CommitAccountSyncBookkeeping with NULL ExpectedConnectedAt FAILS CLOSED!
    const nullGenLease = CreateAccountSyncLeaseOwner('r4-h06-null-gen');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, nullGenLease, 60)).Acquired, true);
    const nullGenCommit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: nullGenLease,
      ExpectedConfigRevision: Number((await rv.RunView({ EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, Fields: ['SyncConfigRevision'], ResultType: 'simple', BypassCache: true }, systemUser)).Results[0].SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: null,
      HealthStatus: 'Healthy',
      UpdateLastSyncError: true,
      LastSyncError: null,
      ConsecutiveSyncErrors: 0,
    });
    assert.equal(nullGenCommit.Committed, false, 'R4-H06: Bound account commit with NULL ExpectedConnectedAt MUST fail closed');
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, nullGenLease), true);

    // --- LIVE Gate 8 (R4-H07): DB trigger TR_InboxAccount_GuardOperationalUpdate preserves live HealthStatus on interleaved generic spUpdateInboxAccount AND bumps SyncConfigRevision on generic SyncPolicyJSON write! ---
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Healthy', [ReauthNotificationPending] = 0, [ReauthNotifiedAt] = NULL, [ReauthEpisodeID] = NULL WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Healthy', "ReauthNotificationPending" = FALSE, "ReauthNotifiedAt" = NULL, "ReauthEpisodeID" = NULL WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );
    const genericSnapH07 = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await genericSnapH07.Load(aliceOutlook.ID), true);
    assert.equal(genericSnapH07.HealthStatus, 'Healthy');

    // Background worker transitions DB row to Reauth Required right before generic UPDATE executes!
    const h07Lease = CreateAccountSyncLeaseOwner('r4-h07-bg');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, h07Lease, 60)).Acquired, true);
    const h07LiveUca = await getLiveAliceUcaConnectedAt();
    const h07Enter = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: h07Lease,
      ExpectedConfigRevision: Number(genericSnapH07.SyncConfigRevision ?? 0),
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: h07LiveUca,
      HealthStatus: 'Reauth Required',
      UpdateLastSyncError: true,
      LastSyncError: 'HTTP 401 interleaved before generic UPDATE',
      ConsecutiveSyncErrors: 1,
      EnterReauthEpisode: true,
      ReauthClaimDurationSeconds: 120,
    });
    assert.equal(h07Enter.Committed, true);
    const epLiveH07 = h07Enter.ReauthEpisodeID;
    assert.ok(epLiveH07, 'R4-H07: Must mint ReauthEpisodeID');
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, h07Lease), true);

    // Save generic DisplayLabel edit from stale 'Healthy' snapshot -> trigger MUST preserve 'Reauth Required' + episode while saving DisplayLabel!
    genericSnapH07.DisplayLabel = `Alice Outlook R4H07 ${suffix}`;
    assert.equal(await genericSnapH07.Save(), true, `R4-H07 generic DisplayLabel save failed: ${genericSnapH07.LatestResult?.CompleteMessage}`);
    const afterH07Generic = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterH07Generic.DisplayLabel, `Alice Outlook R4H07 ${suffix}`, 'R4-H07: Generic DisplayLabel edit must apply');
    assert.equal(afterH07Generic.HealthStatus, 'Reauth Required', 'R4-H07: TR_InboxAccount_GuardOperationalUpdate MUST preserve live Reauth Required');
    assert.equal(UUIDsEqual(afterH07Generic.ReauthEpisodeID, epLiveH07), true, 'R4-H07: Live ReauthEpisodeID must survive');
    assert.equal(Boolean(afterH07Generic.ReauthNotificationPending), true, 'R4-H07: Live ReauthNotificationPending must survive');

    // Generic SyncPolicyJSON edit -> trigger MUST increment SyncConfigRevision atomically!
    const revBeforePolicyEdit = Number(afterH07Generic.SyncConfigRevision ?? 0);
    const policySnapH07 = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await policySnapH07.Load(aliceOutlook.ID), true);
    policySnapH07.SyncPolicyJSON = JSON.stringify({ IncludedFolders: ['Inbox'] });
    assert.equal(await policySnapH07.Save(), true, `R4-H07 generic SyncPolicyJSON save failed: ${policySnapH07.LatestResult?.CompleteMessage}`);
    const afterPolicyEdit = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(
      Number(afterPolicyEdit.SyncConfigRevision),
      revBeforePolicyEdit + 1,
      'R4-H07: Generic SyncPolicyJSON update MUST increment SyncConfigRevision via trigger',
    );

    // --- LIVE Gate 8b (R5-M02): Stale DisplayLabel generic save preserves concurrent SyncPolicyJSON/IsActive WITHOUT bumping SyncConfigRevision, AND stale SyncPolicyJSON edit is REFUSED! ---
    const staleFormSnapA = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    const staleFormSnapB = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await staleFormSnapA.Load(aliceOutlook.ID), true);
    assert.equal(await staleFormSnapB.Load(aliceOutlook.ID), true);
    const newerPolicyJson = JSON.stringify({ IncludedFolders: ['Inbox', 'Sent'] });
    const cfgUpdateM02 = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      UpdateSyncPolicy: true,
      SyncPolicyJSON: newerPolicyJson,
      UpdateIsActive: true,
      IsActive: false,
      DefaultIntervalMinutes: 5,
      MinIntervalMinutes: 1,
      AllowUserOverride: true,
    });
    assert.equal(cfgUpdateM02.Updated, true, 'R5-M02: Dedicated sync config update must succeed');
    const revAfterDedicatedCfg = cfgUpdateM02.SyncConfigRevision;

    // 1) Stale DisplayLabel-only save MUST preserve newer SyncPolicyJSON & IsActive=false AND NOT spuriously bump SyncConfigRevision!
    staleFormSnapA.DisplayLabel = `Alice Outlook R5M02 Label ${suffix}`;
    assert.equal(await staleFormSnapA.Save(), true, `R5-M02 stale DisplayLabel save failed: ${staleFormSnapA.LatestResult?.CompleteMessage}`);
    const afterStaleLabelSave = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterStaleLabelSave.DisplayLabel, `Alice Outlook R5M02 Label ${suffix}`, 'R5-M02: DisplayLabel edit must apply');
    assert.equal(afterStaleLabelSave.SyncPolicyJSON, newerPolicyJson, 'R5-M02: Stale DisplayLabel save MUST preserve concurrent SyncPolicyJSON');
    assert.equal(Boolean(afterStaleLabelSave.IsActive), false, 'R5-M02: Stale DisplayLabel save MUST preserve concurrent IsActive=false');
    assert.equal(Number(afterStaleLabelSave.SyncConfigRevision), revAfterDedicatedCfg, 'R5-M02: Stale DisplayLabel save MUST NOT spuriously bump SyncConfigRevision');

    // 2) Stale SyncPolicyJSON save from outdated SyncConfigRevision MUST be refused!
    staleFormSnapB.SyncPolicyJSON = JSON.stringify({ IncludedFolders: ['StaleOverwrite'] });
    assert.equal(await staleFormSnapB.Save(), false, 'R5-M02: Stale SyncPolicyJSON edit MUST fail closed on stale SyncConfigRevision');
    const afterRefusedStalePolicy = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterRefusedStalePolicy.SyncPolicyJSON, newerPolicyJson, 'R5-M02: Live SyncPolicyJSON must remain untouched after conflict refusal');

    // Re-activate aliceOutlook for subsequent checks
    const reactivateM02 = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      UpdateIsActive: true,
      IsActive: true,
      DefaultIntervalMinutes: 5,
      MinIntervalMinutes: 1,
      AllowUserOverride: true,
    });
    assert.equal(reactivateM02.Updated, true);
    afterPolicyEdit.SyncConfigRevision = reactivateM02.SyncConfigRevision;

    // --- LIVE R5-L04: ResetAccountAfterReconnect does NOT clear unrelated Throttled backoff when not in reauth state ---
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Throttled', [ConsecutiveSyncErrors] = 3, [ReauthNotificationPending] = 0, [ReauthNotifiedAt] = NULL, [ReauthEpisodeID] = NULL WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Throttled', "ConsecutiveSyncErrors" = 3, "ReauthNotificationPending" = FALSE, "ReauthNotifiedAt" = NULL, "ReauthEpisodeID" = NULL WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );
    const staleResetNonReauth = await ResetInboxAccountAfterReconnect(provider, systemUser, aliceOutlook.ID, aliceUca.ID);
    assert.equal(staleResetNonReauth, false, 'R5-L04: ResetAccountAfterReconnect MUST return false when account is Throttled (not in reauth state)');
    const afterStaleReset = (await rv.RunView(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${aliceOutlook.ID}'`, ResultType: 'simple', BypassCache: true },
      systemUser,
    )).Results[0];
    assert.equal(afterStaleReset.HealthStatus, 'Throttled', 'R5-L04: HealthStatus=Throttled must remain intact');
    assert.equal(Number(afterStaleReset.ConsecutiveSyncErrors), 3, 'R5-L04: ConsecutiveSyncErrors must remain intact');

    // --- LIVE R4-M11: Interval edit recalculates NextBackgroundSyncAt from LIVE locked LastSyncedAt ---
    await execAdminOpSql(
      `UPDATE [${schemaName}].[InboxAccount] SET [HealthStatus] = 'Healthy', [ReauthNotificationPending] = 0, [ReauthNotifiedAt] = NULL, [ReauthEpisodeID] = NULL, [ProviderRetryAfterUntil] = NULL WHERE [ID] = @p0`,
      `UPDATE "${schemaName}"."InboxAccount" SET "HealthStatus" = 'Healthy', "ReauthNotificationPending" = FALSE, "ReauthNotifiedAt" = NULL, "ReauthEpisodeID" = NULL, "ProviderRetryAfterUntil" = NULL WHERE "ID" = $1`,
      [aliceOutlook.ID],
    );
    const m11Rev = Number(afterPolicyEdit.SyncConfigRevision);
    const m11Lease = CreateAccountSyncLeaseOwner('r4-m11-sync');
    assert.equal((await AcquireAccountSyncLease(provider, alice, aliceOutlook.ID, m11Lease, 60)).Acquired, true);
    const liveSyncTs = new Date(Date.now() - 120_000); // 2 minutes ago
    const m11SyncCommit = await CommitAccountSyncBookkeeping(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      LeaseOwner: m11Lease,
      ExpectedConfigRevision: m11Rev,
      ExpectedConnectedAccountID: aliceUca.ID,
      ExpectedConnectedAt: await getLiveAliceUcaConnectedAt(),
      HealthStatus: 'Healthy',
      UpdateLastSyncError: true,
      LastSyncError: null,
      LastSyncedAt: liveSyncTs,
      UpdateNextBackgroundSyncAt: true,
      NextBackgroundSyncAt: new Date(liveSyncTs.getTime() + 5 * 60_000),
      ConsecutiveSyncErrors: 0,
      ClearProviderRetryAfter: true,
    });
    assert.equal(m11SyncCommit.Committed, true);
    assert.equal(await ReleaseAccountSyncLease(provider, alice, aliceOutlook.ID, m11Lease), true);
    const m11Cfg = await UpdateInboxAccountSyncConfig(provider, systemUser, {
      AccountID: aliceOutlook.ID,
      ExpectedConfigRevision: m11Rev,
      UpdateBgInterval: true,
      BackgroundSyncIntervalMinutes: 30,
      RecalculateNextSyncFromInterval: true,
      OrgDefaultIntervalMinutes: 5,
      OrgMinIntervalMinutes: 5,
      JitterMaxPercent: 0,
    });
    assert.equal(m11Cfg.Updated, true);
    const expectedNextM11 = liveSyncTs.getTime() + 30 * 60_000;
    assert.ok(
      m11Cfg.NextBackgroundSyncAt && Math.abs(m11Cfg.NextBackgroundSyncAt.getTime() - expectedNextM11) < 5_000,
      `R4-M11: Expected NextBackgroundSyncAt near liveSyncTs+30m (${new Date(expectedNextM11).toISOString()}), got ${m11Cfg.NextBackgroundSyncAt?.toISOString()}`,
    );

    // --- LIVE Gate 12 (R4-M10): PostgreSQL runtime execution under deployed cdp_UI role (both security_invoker=true and false) ---
    if (platform === 'postgresql') {
      const pgMod = require('../../PostgreSQLDataProvider/node_modules/pg');
      const roleClient = new pgMod.Client(conn.pgConfig);
      await roleClient.connect();
      try {
        const liveUcaForRole = await getLiveAliceUcaConnectedAt();
        for (const invokerFlag of [false, true]) {
          await roleClient.query('BEGIN');
          await roleClient.query(`ALTER VIEW "${schemaName}"."vwInboxAccounts" SET (security_invoker = ${invokerFlag})`);
          await roleClient.query('SET LOCAL ROLE "cdp_UI"');
          await roleClient.query(`SELECT set_config('mj.current_user_id', $1, true)`, [alice.ID]);
          // When security_invoker=false (deployed default because vwInboxAccounts joins Credential), cdp_UI reads vwInboxAccounts directly without needing Credential table SELECT!
          if (!invokerFlag) {
            const viewCheck = await roleClient.query(`SELECT "ID", "ReauthEpisodeID", "CursorResetRevision" FROM "${schemaName}"."vwInboxAccounts" WHERE "ID" = $1`, [aliceOutlook.ID]);
            assert.equal(viewCheck.rows.length, 1, 'R4-M10 (security_invoker=false): cdp_UI must SELECT vwInboxAccounts');
          }
          // ALL 10 guarded routines MUST execute cleanly under cdp_UI in BOTH security_invoker configurations!
          const cdpOwner = `cdp-ui-role-test-${invokerFlag}`;
          const acq = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxAcquireAccountSyncLease"($1, $2, 60, FALSE)`, [aliceOutlook.ID, cdpOwner]);
          assert.equal(Number(acq.rows[0].Acquired), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxAcquireAccountSyncLease`);
          const held = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxAssertAccountSyncLeaseHeld"($1, $2)`, [aliceOutlook.ID, cdpOwner]);
          assert.equal(Number(held.rows[0].Held), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxAssertAccountSyncLeaseHeld`);
          const ren = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxRenewAccountSyncLease"($1, $2, 60)`, [aliceOutlook.ID, cdpOwner]);
          assert.equal(Number(ren.rows[0].Renewed), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxRenewAccountSyncLease`);
          const commitReauth = await roleClient.query(
            `SELECT * FROM "${schemaName}"."spInboxCommitAccountSyncBookkeeping"($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
            [aliceOutlook.ID, cdpOwner, m11Cfg.SyncConfigRevision, aliceUca.ID, liveUcaForRole, 'Reauth Required', true, 'cdp_UI role test 401', false, null, null, null, false, null, 1, null, false, true, 5, 5, null, true, 60, true],
          );
          assert.equal(Number(commitReauth.rows[0].Committed), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxCommitAccountSyncBookkeeping`);
          const roleEp = commitReauth.rows[0].ReauthEpisodeID;
          const roleClaimExp = commitReauth.rows[0].ClaimExpiresAt;
          const assertClaim = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxAssertReauthClaimHeld"($1, $2, $3)`, [aliceOutlook.ID, roleEp, roleClaimExp]);
          assert.equal(Number(assertClaim.rows[0].Held), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxAssertReauthClaimHeld`);
          const claimAttempt = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxClaimReauthNotificationDelivery"($1, 60, $2)`, [aliceOutlook.ID, roleEp]);
          assert.equal(Number(claimAttempt.rows[0].Claimed), 0, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxClaimReauthNotificationDelivery`);
          const markDeliv = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxMarkReauthNotificationDelivered"($1, $2, $3)`, [aliceOutlook.ID, roleEp, aliceUca.ID]);
          assert.equal(Number(markDeliv.rows[0].Marked), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxMarkReauthNotificationDelivered`);
          const resetR = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxResetAccountAfterReconnect"($1, $2, $3)`, [aliceOutlook.ID, aliceUca.ID, roleEp]);
          assert.ok(resetR.rows.length === 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxResetAccountAfterReconnect`);
          const cfgR = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxUpdateAccountSyncConfig"($1::uuid, FALSE, NULL::text, FALSE, FALSE, NULL::integer, FALSE, NULL::boolean, FALSE, NULL::timestamptz, NULL::integer, FALSE, 5, 1, TRUE)`, [aliceOutlook.ID]);
          assert.equal(Number(cfgR.rows[0].Updated), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxUpdateAccountSyncConfig`);
          const rel = await roleClient.query(`SELECT * FROM "${schemaName}"."spInboxReleaseAccountSyncLease"($1, $2)`, [aliceOutlook.ID, cdpOwner]);
          assert.equal(Number(rel.rows[0].Released), 1, `R4-M10 (security_invoker=${invokerFlag}): cdp_UI must execute spInboxReleaseAccountSyncLease`);
          await roleClient.query('ROLLBACK');
        }
      } finally {
        await roleClient.end();
      }
    }
    console.log(`  ✅ Round 4 Live Failure-Window Proofs PASSED [${platform}]: Gate 6 (R4-H05 expired-claim once-only delivery), Gate 7 (R4-H06 concurrent reconnect generations + fail-closed NULL), Gate 8 (R4-H07 DB trigger health/revision guard), R4-M11 (live LastSyncedAt reschedule)${platform === 'postgresql' ? ', Gate 12 (R4-M10 cdp_UI role execution with security_invoker=true/false)' : ''}!`);

    console.log(`\n🎉 ALL 6 DONE-WHEN CRITERIA + ALL ROUND 1 & ROUND 2 LIVE FAILURE-WINDOW PROOFS PASSED 100% ON LIVE ${platform.toUpperCase()}!\n`);
  } catch (err) {
    mainError = err;
    throw err;
  } finally {
    const cleanupErrors = [];
    if (origResolveDriver) {
      svc.ChannelRegistry.ResolveDriver = origResolveDriver;
    }
    if (systemUser) {
      const rvCleanup = RunView.FromMetadataProvider(provider);
      const deleteEntityStrict = async (entityName, id, label) => {
        const ent = await provider.GetEntityObject(entityName, systemUser);
        const loaded = await ent.Load(id);
        if (!loaded) {
          cleanupErrors.push(`Failed to Load ${label} (${entityName} ${id}) during strict teardown`);
          return;
        }
        const deleted = await ent.Delete();
        if (!deleted) {
          cleanupErrors.push(`Failed to Delete ${label} (${entityName} ${id}): ${ent.LatestResult?.CompleteMessage ?? 'unknown'}`);
        }
      };

      // 1. Delete scheduled job runs & temp fixture job strictly (no Disabled fallback!)
      if (tempFixtureJob && tempFixtureJob.ID) {
        try {
          const runsRes = await rvCleanup.RunView(
            { EntityName: 'MJ: Scheduled Job Runs', ExtraFilter: `ScheduledJobID = '${tempFixtureJob.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            systemUser,
          );
          if (!runsRes.Success) {
            cleanupErrors.push(`Failed querying MJ: Scheduled Job Runs for job ${tempFixtureJob.ID}: ${runsRes.ErrorMessage}`);
          } else {
            for (const runRow of runsRes.Results) {
              await deleteEntityStrict('MJ: Scheduled Job Runs', runRow.ID, 'scheduled job run');
            }
          }
          await deleteEntityStrict('MJ: Scheduled Jobs', tempFixtureJob.ID, 'tempFixtureJob');
        } catch (err) {
          cleanupErrors.push(`Exception cleaning tempFixtureJob ${tempFixtureJob.ID}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 2. Delete fixture notifications for fixture users/accounts strictly
      if (fixtureUserIds.length > 0) {
        try {
          const uIn = fixtureUserIds.map((id) => `'${id}'`).join(',');
          const notifRes = await rvCleanup.RunView(
            { EntityName: 'MJ: User Notifications', ExtraFilter: `UserID IN (${uIn})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            systemUser,
          );
          if (!notifRes.Success) {
            cleanupErrors.push(`Failed querying MJ: User Notifications during teardown: ${notifRes.ErrorMessage}`);
          } else {
            for (const nRow of notifRes.Results) {
              await deleteEntityStrict('MJ: User Notifications', nRow.ID, 'fixture notification');
            }
          }
        } catch (err) {
          cleanupErrors.push(`Exception cleaning fixture notifications: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 3. Delete fixture rules strictly
      for (const ruleId of fixtureRuleIds) {
        try {
          await deleteEntityStrict('MJ: Inbox Rules', ruleId, 'fixture rule');
        } catch (err) {
          cleanupErrors.push(`Exception deleting fixture rule ${ruleId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 3b. Delete flow-agent triage execution rows (AIAgentRunStep -> AIAgentRun -> ActionExecutionLog) created for fixture users
      if (fixtureUserIds.length > 0) {
        try {
          const uIn = fixtureUserIds.map((id) => `'${id}'`).join(',');
          const schemaNameClean = process.env.MJ_CORE_SCHEMA ?? '__mj';
          const execCleanSql = async (ssSql, pgSql) =>
            provider.ExecuteSQL(platform === 'postgresql' ? pgSql : ssSql, [], { isMutation: true }, systemUser);
          await execCleanSql(
            `DELETE FROM [${schemaNameClean}].[AIAgentRunStep] WHERE [AgentRunID] IN (SELECT [ID] FROM [${schemaNameClean}].[AIAgentRun] WHERE [UserID] IN (${uIn}))`,
            `DELETE FROM "${schemaNameClean}"."AIAgentRunStep" WHERE "AgentRunID" IN (SELECT "ID" FROM "${schemaNameClean}"."AIAgentRun" WHERE "UserID" IN (${uIn}))`,
          );
          await execCleanSql(
            `DELETE FROM [${schemaNameClean}].[AIAgentRun] WHERE [UserID] IN (${uIn})`,
            `DELETE FROM "${schemaNameClean}"."AIAgentRun" WHERE "UserID" IN (${uIn})`,
          );
          await execCleanSql(
            `DELETE FROM [${schemaNameClean}].[ActionExecutionLog] WHERE [UserID] IN (${uIn})`,
            `DELETE FROM "${schemaNameClean}"."ActionExecutionLog" WHERE "UserID" IN (${uIn})`,
          );
          await execCleanSql(
            `DELETE FROM [${schemaNameClean}].[UserSetting] WHERE [UserID] IN (${uIn})`,
            `DELETE FROM "${schemaNameClean}"."UserSetting" WHERE "UserID" IN (${uIn})`,
          );
          const extraAcctsRes = await rvCleanup.RunView(
            { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `OwnerUserID IN (${uIn})`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            systemUser,
          );
          if (!extraAcctsRes.Success) {
            cleanupErrors.push(`Failed querying all Inbox Accounts owned by fixture users: ${extraAcctsRes.ErrorMessage}`);
          } else {
            for (const row of extraAcctsRes.Results) {
              if (!fixtureAccountIds.some((id) => UUIDsEqual(id, row.ID))) {
                fixtureAccountIds.push(row.ID);
              }
            }
          }
        } catch (err) {
          cleanupErrors.push(`Exception cleaning fixture user execution artifacts: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 4. Delete fixture threads -> messages -> entity links -> accounts strictly (checking EVERY nested result!)
      for (const acctId of fixtureAccountIds) {
        try {
          const thrRes = await rvCleanup.RunView(
            { EntityName: 'MJ: Inbox Threads', ExtraFilter: `AccountID = '${acctId}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            systemUser,
          );
          if (!thrRes.Success) {
            cleanupErrors.push(`Failed querying MJ: Inbox Threads for account ${acctId}: ${thrRes.ErrorMessage}`);
          } else {
            for (const thrRow of thrRes.Results) {
              const msgRes = await rvCleanup.RunView(
                { EntityName: 'MJ: Inbox Messages', ExtraFilter: `ThreadID = '${thrRow.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                systemUser,
              );
              if (!msgRes.Success) {
                cleanupErrors.push(`Failed querying MJ: Inbox Messages for thread ${thrRow.ID}: ${msgRes.ErrorMessage}`);
              } else {
                for (const msgRow of msgRes.Results) {
                  const linkRes = await rvCleanup.RunView(
                    { EntityName: 'MJ: Inbox Entity Links', ExtraFilter: `MessageID = '${msgRow.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                    systemUser,
                  );
                  if (!linkRes.Success) {
                    cleanupErrors.push(`Failed querying MJ: Inbox Entity Links for message ${msgRow.ID}: ${linkRes.ErrorMessage}`);
                  } else {
                    for (const linkRow of linkRes.Results) {
                      await deleteEntityStrict('MJ: Inbox Entity Links', linkRow.ID, 'entity link');
                    }
                  }
                  await deleteEntityStrict('MJ: Inbox Messages', msgRow.ID, 'inbox message');
                }
              }
              await deleteEntityStrict('MJ: Inbox Threads', thrRow.ID, 'inbox thread');
            }
          }
          await deleteEntityStrict('MJ: Inbox Accounts', acctId, 'fixture account');
        } catch (err) {
          cleanupErrors.push(`Exception cleaning fixture account ${acctId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 5. Delete fixture UCAs, User Roles, and Users strictly (NO IsActive=false / Disconnected fallback!)
      for (const ucaId of fixtureUcaIds) {
        try {
          await deleteEntityStrict('MJ: User Connected Accounts', ucaId, 'fixture UCA');
        } catch (err) {
          cleanupErrors.push(`Exception deleting fixture UCA ${ucaId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      for (const urId of fixtureUserRoleIds) {
        try {
          await deleteEntityStrict('MJ: User Roles', urId, 'fixture user role');
        } catch (err) {
          cleanupErrors.push(`Exception deleting fixture user role ${urId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      for (const uid of fixtureUserIds) {
        try {
          await deleteEntityStrict('MJ: Users', uid, 'fixture user');
        } catch (err) {
          cleanupErrors.push(`Exception deleting fixture user ${uid}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 6. R4-L01: Assert the final fixture inventory across ALL created entities is 100% EMPTY!
      try {
        const checkEmpty = async (entityName, filter, label) => {
          const r = await rvCleanup.RunView(
            { EntityName: entityName, ExtraFilter: filter, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            systemUser,
          );
          if (!r.Success) {
            cleanupErrors.push(`Post-teardown inventory check failed for ${label}: ${r.ErrorMessage}`);
          } else if (r.Results.length > 0) {
            cleanupErrors.push(`Post-teardown leak: ${r.Results.length} ${label} row(s) still present after deletion`);
          }
        };
        if (tempFixtureJob && tempFixtureJob.ID) {
          await checkEmpty('MJ: Scheduled Jobs', `ID = '${tempFixtureJob.ID}'`, 'MJ: Scheduled Jobs');
        }
        if (fixtureRuleIds.length > 0) {
          await checkEmpty('MJ: Inbox Rules', `ID IN (${fixtureRuleIds.map((id) => `'${id}'`).join(',')})`, 'MJ: Inbox Rules');
        }
        if (fixtureAccountIds.length > 0) {
          const aIn = fixtureAccountIds.map((id) => `'${id}'`).join(',');
          await checkEmpty('MJ: Inbox Threads', `AccountID IN (${aIn})`, 'MJ: Inbox Threads');
          await checkEmpty('MJ: Inbox Accounts', `ID IN (${aIn})`, 'MJ: Inbox Accounts');
        }
        if (fixtureUcaIds.length > 0) {
          await checkEmpty('MJ: User Connected Accounts', `ID IN (${fixtureUcaIds.map((id) => `'${id}'`).join(',')})`, 'MJ: User Connected Accounts');
        }
        if (fixtureUserIds.length > 0) {
          const uIn = fixtureUserIds.map((id) => `'${id}'`).join(',');
          await checkEmpty('MJ: User Notifications', `UserID IN (${uIn})`, 'MJ: User Notifications');
          await checkEmpty('MJ: Users', `ID IN (${uIn})`, 'MJ: Users');
        }
      } catch (invErr) {
        cleanupErrors.push(`Post-teardown inventory verification threw: ${invErr instanceof Error ? invErr.message : String(invErr)}`);
      }
    }
    await conn.close();
    if (cleanupErrors.length > 0) {
      if (mainError) {
        console.error(`Primary test error BEFORE teardown failure:`, mainError);
      }
      throw new Error(`R4-L01 Strict Teardown Failure: ${cleanupErrors.join('; ')}`);
    }
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('❌ Live Dual-DB Inbox Background Sync Verification FAILED:', err);
  process.exit(1);
});
