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

import { RunView, SetProvider } from '../../MJCore/dist/index.js';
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
} from '../../Scheduling/engine/dist/index.js';
import {
  AcquireAccountSyncLease,
  CreateAccountSyncLeaseOwner,
  GetInboxBriefingSummaryAction,
  GetSharedInboxService,
  InboxChannelError,
  PersistNormalizedSyncItems,
  ReleaseAccountSyncLease,
  RenewAccountSyncLease,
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
    async close() {
      await pool.close();
    },
  };
}

async function createUserWithUIRole(provider, systemUser, label, suffix) {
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

  const urEntity = await provider.GetEntityObject('MJ: User Roles', systemUser);
  urEntity.NewRecord();
  urEntity.UserID = userEntity.ID;
  urEntity.RoleID = uiRoleId;
  const savedUr = await urEntity.Save();
  assert.equal(savedUr, true, `Failed to assign UI role to ${label}: ${urEntity.LatestResult?.CompleteMessage}`);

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
  let bgJob = null;
  let origJobStatus = null;
  let systemUser = null;
  const fixtureAccountIds = [];
  const fixtureUserIds = [];

  try {
    SetProvider(provider);
    await UserCache.Instance.Refresh(provider, true);
    systemUser = UserCache.Instance.GetSystemUser();
    assert.ok(systemUser, 'System user must be present');

    const rv = RunView.FromMetadataProvider(provider);

    // 0. Save original job status and activate Unified Inbox Background Sync scheduled job in DB
    const jobRes = await rv.RunView(
      {
        EntityName: 'MJ: Scheduled Jobs',
        ExtraFilter: `Name = 'Unified Inbox Background Sync'`,
        ResultType: 'entity_object',
      },
      systemUser,
    );
    assert.equal(jobRes.Success && jobRes.Results.length === 1, true, 'Unified Inbox Background Sync job must exist');
    bgJob = jobRes.Results[0];
    origJobStatus = bgJob.Status;
    bgJob.Status = 'Active';
    assert.equal(await bgJob.Save(), true, `Failed to activate job: ${bgJob.LatestResult?.CompleteMessage}`);

    // Lookup OutlookGraph and TeamsDelegatedChat channel types
    const chRes = await rv.RunView(
      {
        EntityName: 'MJ: Inbox Channel Types',
        ExtraFilter: `DriverClass IN ('OutlookGraph', 'TeamsDelegatedChat')`,
        ResultType: 'simple',
      },
      systemUser,
    );
    const outlookCh = chRes.Results.find((c) => c.DriverClass === 'OutlookGraph');
    const teamsCh = chRes.Results.find((c) => c.DriverClass === 'TeamsDelegatedChat');
    assert.ok(outlookCh, 'OutlookGraph channel type must exist');
    assert.ok(teamsCh, 'TeamsDelegatedChat channel type must exist');

    // Lookup Microsoft User Connected Account Type
    const ucaTypeRes = await rv.RunView(
      { EntityName: 'MJ: User Connected Account Types', MaxRows: 20, ResultType: 'simple' },
      systemUser,
    );
    assert.equal(ucaTypeRes.Success && ucaTypeRes.Results.length > 0, true, 'User Connected Account Type must exist');
    const msType = ucaTypeRes.Results.find((t) => String(t.Name ?? '').toLowerCase().includes('microsoft')) ?? ucaTypeRes.Results[0];
    const ucaTypeId = msType.ID;

    // Seed Alice & Bob (real non-owner UI users)
    const alice = await createUserWithUIRole(provider, systemUser, 'Alice', suffix);
    const bob = await createUserWithUIRole(provider, systemUser, 'Bob', suffix);
    fixtureUserIds.push(alice.ID, bob.ID);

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

    // =========================================================================
    // H04 LIVE GUARD: Non-system client Save() CANNOT tamper with lease/policy fields
    // =========================================================================
    const tamperLease = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await tamperLease.Load(aliceOutlook.ID), true);
    tamperLease.SyncLeaseOwner = 'forged-client-lease';
    const leaseTamperSaved = await tamperLease.Save();
    assert.equal(leaseTamperSaved, false, 'H04: Non-system client must NOT be allowed to mutate SyncLeaseOwner');

    const tamperInterval = await provider.GetEntityObject('MJ: Inbox Accounts', alice);
    assert.equal(await tamperInterval.Load(aliceOutlook.ID), true);
    tamperInterval.BackgroundSyncIntervalMinutes = 1;
    const intervalTamperSaved = await tamperInterval.Save();
    assert.equal(intervalTamperSaved, false, 'H04: Non-system client must NOT bypass UpdateAccountSyncPolicy via direct BackgroundSyncIntervalMinutes Save()');
    console.log(`  ✅ H04 Client-Write Guard PASSED [${platform}]: Direct non-system mutation of SyncLeaseOwner & BackgroundSyncIntervalMinutes blocked`);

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

    // Deterministic driver harness restricted strictly to fixtureAccountIds!
    const seenPrincipals = [];
    let phase = 'initial';
    let raceFetchCount = 0;
    let outlook401FetchCount = 0;

    origResolveDriver = svc.ChannelRegistry.ResolveDriver.bind(svc.ChannelRegistry);
    svc.ChannelRegistry.ResolveDriver = (channelType) => {
      const realDriver = origResolveDriver(channelType);
      if (channelType.DriverClass === 'OutlookGraph' || channelType.DriverClass === 'TeamsDelegatedChat') {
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
          ID: bgJob.ID,
          Name: bgJob.Name,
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

    // =========================================================================
    // CRITERION 2: Two concurrent workers racing on SAME account -> 0 duplicates
    // =========================================================================
    const makeDueForRace = await provider.GetEntityObject('MJ: Inbox Accounts', systemUser);
    assert.equal(await makeDueForRace.Load(aliceOutlook.ID), true);
    makeDueForRace.NextBackgroundSyncAt = null;
    assert.equal(await makeDueForRace.Save(), true);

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

    // Simulate worker crash & TTL expiry in DB (using systemUser via entity save without releasing crashedToken)
    const acctForExpiry = await provider.GetEntityObject('MJ: Inbox Accounts', systemUser);
    assert.equal(await acctForExpiry.Load(aliceOutlook.ID), true);
    acctForExpiry.SyncLeaseExpiresAt = new Date(Date.now() - 60_000);
    acctForExpiry.NextBackgroundSyncAt = null;
    assert.equal(await acctForExpiry.Save(), true, `Failed to simulate expired lease: ${acctForExpiry.LatestResult?.CompleteMessage}`);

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
    const coverage = await DiscoverInboxCoveredWorkSurfaces({
      ContextUser: systemUser,
      Provider: provider,
      EligibleUserIDs: [alice.ID],
    });
    assert.equal(coverage.Status, 'active', 'Coverage status must be active');
    assert.equal(coverage.InboxBackgroundSyncActive, true, 'InboxBackgroundSyncActive must be true');
    const aliceCovered = coverage.CoveredSurfacesByUser.Get(alice.ID);
    assert.ok(aliceCovered, 'Alice must appear in inbox-covered work surfaces map');
    assert.equal(aliceCovered.has('microsoftmail'), true, 'MicrosoftMail must be skipped by Work Surface Poll when Inbox BG Sync is active');
    assert.equal(aliceCovered.has('teamschat'), true, 'TeamsChat must be skipped by Work Surface Poll when Inbox BG Sync is active');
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
      const e = await provider.GetEntityObject('MJ: Inbox Accounts', systemUser);
      assert.equal(await e.Load(acctId), true);
      e.NextBackgroundSyncAt = null;
      assert.equal(await e.Save(), true);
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

    console.log(`\n🎉 ALL 6 DONE-WHEN CRITERIA + H04/H06/H07/M01/M09/M15 + WORK SURFACE POLL DEDUP PASSED 100% ON LIVE ${platform.toUpperCase()}!\n`);
  } finally {
    if (origResolveDriver) {
      svc.ChannelRegistry.ResolveDriver = origResolveDriver;
    }
    if (bgJob && origJobStatus !== null) {
      try {
        bgJob.Status = origJobStatus;
        await bgJob.Save();
      } catch {
        // best-effort cleanup
      }
    }
    if (systemUser) {
      for (const acctId of fixtureAccountIds) {
        try {
          const e = await provider.GetEntityObject('MJ: Inbox Accounts', systemUser);
          if (await e.Load(acctId)) {
            e.IsActive = false;
            await e.Save();
          }
        } catch {
          // best-effort cleanup
        }
      }
      for (const uid of fixtureUserIds) {
        try {
          const u = await provider.GetEntityObject('MJ: Users', systemUser);
          if (await u.Load(uid)) {
            u.IsActive = false;
            await u.Save();
          }
        } catch {
          // best-effort cleanup
        }
      }
    }
    await conn.close();
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('❌ Live Dual-DB Inbox Background Sync Verification FAILED:', err);
  process.exit(1);
});
