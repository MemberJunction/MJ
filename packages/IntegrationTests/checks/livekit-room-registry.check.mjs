import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { LIVEKIT_ROOM_REGISTRY_WORLD } from '../world/livekit-room-registry-world.mjs';

const require = createRequire(import.meta.url);

function escapeSql(val) {
  return String(val).replace(/'/g, "''");
}

function sqlLit(val) {
  if (val === null || val === undefined) return 'NULL';
  return `'${escapeSql(val)}'`;
}

function createDbClient() {
  const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
  const host = process.env.DB_HOST ?? 'localhost';
  const port = Number(process.env.DB_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
  const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
  const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'postgres' : 'sa');
  const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';
  const coreSchema = process.env.MJ_CORE_SCHEMA || '__mj';

  if (platform === 'postgresql') {
    const pg = require('../../PostgreSQLDataProvider/node_modules/pg');
    const pool = new pg.Pool({ host, port, database, user, password });
    return {
      platform: 'postgresql',
      coreSchema,
      async query(sqlText, params = []) {
        const res = await pool.query(sqlText, params);
        return res.rows ?? [];
      },
      async close() {
        await pool.end();
      },
    };
  }

  const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
  let poolPromise = null;
  const getPool = async () => {
    if (!poolPromise) {
      poolPromise = new mssql.ConnectionPool({
        server: host,
        port,
        database,
        user,
        password,
        options: {
          encrypt: false,
          trustServerCertificate: true,
        },
      }).connect();
    }
    return poolPromise;
  };

  return {
    platform: 'sqlserver',
    coreSchema,
    async query(sqlText, params = []) {
      const pool = await getPool();
      const request = pool.request();
      let paramIndex = 0;
      const boundSql = sqlText.replace(/\?/g, () => {
        const name = `p${paramIndex}`;
        const val = params[paramIndex];
        paramIndex += 1;
        request.input(name, val === undefined ? null : val);
        return `@${name}`;
      });
      const res = await request.query(boundSql);
      if (res.recordsets && res.recordsets.length > 0) {
        return res.recordsets[res.recordsets.length - 1] ?? [];
      }
      return res.recordset ?? [];
    },
    async close() {
      if (poolPromise) {
        const pool = await poolPromise;
        await pool.close();
      }
    },
  };
}

function tbl(db, name) {
  return db.platform === 'postgresql' ? `${db.coreSchema}."${name}"` : `[${db.coreSchema}].[${name}]`;
}

function col(db, name) {
  return db.platform === 'postgresql' ? `"${name}"` : `[${name}]`;
}

/** Builds an `IMetadataProvider` + `IRunViewProvider` + `ExecuteSQL` adapter backed directly by the live DB pool. */
function buildSqlMetadataProvider(db) {
  return {
    PlatformKey: db.platform,
    ConfigData: { MJCoreSchemaName: db.coreSchema },
    async ExecuteSQL(query, params = []) {
      return db.query(query, params);
    },
    async RunView(params) {
      if (params.EntityName === 'MJ: AI Agent Session Bridges') {
        const idMatch = /ID='([^']+)'/i.exec(params.ExtraFilter ?? '');
        if (!idMatch) {
          return { Success: true, Results: [] };
        }
        const rows = await db.query(
          db.platform === 'postgresql'
            ? `SELECT "ID", "ExternalConnectionID", "BotParticipantID", "HostInstanceID", "Status", "CloseReason", "DisconnectedAt" FROM ${tbl(db, 'AIAgentSessionBridge')} WHERE "ID" = $1`
            : `SELECT [ID], [ExternalConnectionID], [BotParticipantID], [HostInstanceID], [Status], [CloseReason], [DisconnectedAt] FROM ${tbl(db, 'AIAgentSessionBridge')} WHERE [ID] = ?`,
          [idMatch[1]],
        );
        if (rows.length === 0) {
          return { Success: true, Results: [] };
        }
        const row = rows[0];
        return {
          Success: true,
          Results: [
            {
              ...row,
              async Save() {
                await db.query(
                  db.platform === 'postgresql'
                    ? `UPDATE ${tbl(db, 'AIAgentSessionBridge')} SET "Status" = $1, "CloseReason" = $2, "DisconnectedAt" = $3 WHERE "ID" = $4`
                    : `UPDATE ${tbl(db, 'AIAgentSessionBridge')} SET [Status] = ?, [CloseReason] = ?, [DisconnectedAt] = ? WHERE [ID] = ?`,
                  [this.Status, this.CloseReason, this.DisconnectedAt ?? new Date(), this.ID],
                );
                return true;
              },
            },
          ],
        };
      }
      return { Success: true, Results: [] };
    },
  };
}

/**
 * Dual-DBMS integration test simulating two independent MJAPI instances (`mjapi-west-1` and `mjapi-east-2`)
 * coordinating against the live `LiveKitRoomRegistry` table on SQL Server and PostgreSQL.
 */
export async function runLiveKitRoomRegistryCheck(dbOverride = null) {
  require('../../MJServer/node_modules/reflect-metadata');
  const livekitServer = await import('../../LiveKitRoomServer/dist/index.js');
  const telephonyAdapters = await import('../../TelephonyAdapters/dist/index.js');
  const { RealtimeBridgeResolver } = await import('../../MJServer/dist/resolvers/RealtimeBridgeResolver.js');

  const db = dbOverride ?? createDbClient();
  const sqlProvider = buildSqlMetadataProvider(db);
  const assertions = [];
  const recordAssertion = (name) => assertions.push(name);

  const testSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const sipRoom = `${LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[0].RoomName}-${testSuffix}`;
  const meetRoom = `${LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].RoomName}-${testSuffix}`;
  const egressRoom = `${LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[2].RoomName}-${testSuffix}`;
  const watcherLeaseKey = `${LIVEKIT_ROOM_REGISTRY_WORLD.WatcherLeaseKey}-${testSuffix}`;

  const createdUserIDs = [];
  const createdSessionIDs = [];
  const createdBridgeIDs = [];
  let hostUserID = null;

  const cleanup = async () => {
    const rooms = [sipRoom, meetRoom, egressRoom, watcherLeaseKey].map(sqlLit).join(',');
    const stmts = [
      ...(createdBridgeIDs.length > 0
        ? [`DELETE FROM ${tbl(db, 'AIAgentSessionBridge')} WHERE ${col(db, 'ID')} IN (${createdBridgeIDs.map(sqlLit).join(',')})`]
        : []),
      ...(createdSessionIDs.length > 0
        ? [`DELETE FROM ${tbl(db, 'AIAgentSession')} WHERE ${col(db, 'ID')} IN (${createdSessionIDs.map(sqlLit).join(',')})`]
        : []),
      `DELETE FROM ${tbl(db, 'LiveKitRoomRegistry')} WHERE ${col(db, 'RoomName')} IN (${rooms})`,
      ...createdUserIDs.map((id) => `DELETE FROM ${tbl(db, 'User')} WHERE ${col(db, 'ID')} = ${sqlLit(id)}`),
    ];
    for (const stmt of stmts) {
      try {
        await db.query(stmt);
      } catch {
        // Best-effort cleanup
      }
    }
    livekitServer.LiveKitRoomRegistryService.Instance.SetStore(null);
    livekitServer.LiveKitWebhookDispatcher.Instance.ResetForTesting();
    livekitServer.RoomAuthorizationService.Instance.SetAuthorizerForTesting(undefined);
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(undefined);
    if (typeof db.close === 'function') {
      await db.close();
    }
  };

  try {
    // Ensure we use the real DatabaseLiveKitRoomRegistryStore against SQL Server / PostgreSQL
    livekitServer.LiveKitRoomRegistryService.Instance.SetStore(new livekitServer.DatabaseLiveKitRoomRegistryStore());

    // Look up an existing valid User row for FK satisfaction
    const existingUsers = await db.query(
      db.platform === 'postgresql'
        ? `SELECT ${col(db, 'ID')}, ${col(db, 'Email')} FROM ${tbl(db, 'User')} LIMIT 2`
        : `SELECT TOP 2 ${col(db, 'ID')}, ${col(db, 'Email')} FROM ${tbl(db, 'User')}`,
    );
    assert.ok(existingUsers.length > 0, 'Database must contain at least 1 User row');
    hostUserID = existingUsers[0].ID;

    const hostUser = { ID: hostUserID, Name: 'Host User', Email: existingUsers[0].Email || 'host@example.com' };
    const outsiderUser = { ID: '99999999-9999-4999-8999-999999999999', Name: 'Outsider', Email: 'outsider@example.com' };

    const instanceA = LIVEKIT_ROOM_REGISTRY_WORLD.Instances[0].HostInstanceID;
    const instanceB = LIVEKIT_ROOM_REGISTRY_WORLD.Instances[1].HostInstanceID;

    // 1. Dual-Instance SIP CAS Room Claim Race against live DB (SQL Server / PG)
    const noopSip = {
      ListRooms: async () => [],
      ListParticipants: async () => [],
      RemoveParticipant: async () => undefined,
      HangUp: async () => undefined,
      IsConfigured: true,
    };

    const svcA = new telephonyAdapters.LiveKitSipTelephonyService(
      { roomPrefix: 'call-' },
      { sip: noopSip, registry: livekitServer.LiveKitRoomRegistryService.Instance, instanceId: instanceA },
    );
    const svcB = new telephonyAdapters.LiveKitSipTelephonyService(
      { roomPrefix: 'call-' },
      { sip: noopSip, registry: livekitServer.LiveKitRoomRegistryService.Instance, instanceId: instanceB },
    );

    const [winA, winB] = await Promise.all([
      svcA.ClaimRoom(sipRoom, hostUser, sqlProvider),
      svcB.ClaimRoom(sipRoom, hostUser, sqlProvider),
    ]);
    assert.equal([winA, winB].filter(Boolean).length, 1, 'Exactly one MJAPI instance must win CAS SIP claim');
    const winner = winA ? instanceA : instanceB;
    const winnerSvc = winA ? svcA : svcB;
    const loserSvc = winA ? svcB : svcA;

    const dbRowAfterClaim = await livekitServer.LiveKitRoomRegistryService.Instance.GetRoomRecord(sipRoom, hostUser, sqlProvider);
    assert.equal(dbRowAfterClaim?.SipClaimedBy, winner);
    assert.equal(dbRowAfterClaim?.OwnerUserID?.toLowerCase(), hostUserID.toLowerCase());
    recordAssertion('sip_cas_single_winner_against_live_db');

    // Loser cannot handle webhook for claimed room
    const loserWebhookResult = await loserSvc.HandleWebhookEvent(
      {
        Event: 'participant_joined',
        RoomName: sipRoom,
        ParticipantIdentity: 'sip_+14155550101',
        IsSipParticipant: true,
      },
      hostUser,
      sqlProvider,
    );
    assert.deepEqual(loserWebhookResult, { accepted: false, reason: 'already handled' });

    // Winner renews lease successfully while loser renewal fails
    assert.equal(await winnerSvc.RenewRoomClaim(sipRoom, hostUser, sqlProvider), true);
    assert.equal(await loserSvc.RenewRoomClaim(sipRoom, hostUser, sqlProvider), false);

    // Winner handles room_finished -> releases CAS claim -> loser can now reclaim
    await winnerSvc.HandleWebhookEvent(
      { Event: 'room_finished', RoomName: sipRoom, ParticipantIdentity: '', IsSipParticipant: false },
      hostUser,
      sqlProvider,
    );
    const afterRelease = await livekitServer.LiveKitRoomRegistryService.Instance.GetRoomRecord(sipRoom, hostUser, sqlProvider);
    assert.equal(afterRelease?.SipClaimedBy, null);
    assert.equal(await loserSvc.ClaimRoom(sipRoom, hostUser, sqlProvider), true);
    recordAssertion('sip_cas_release_and_failover');

    // 2. Dual-Instance Extension Watcher Lease CAS against live DB
    assert.equal(
      await livekitServer.LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease(instanceA, hostUser, {
        leaseKey: watcherLeaseKey,
        leaseTtlMs: 30_000,
        provider: sqlProvider,
      }),
      true,
    );
    assert.equal(
      await livekitServer.LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease(instanceB, hostUser, {
        leaseKey: watcherLeaseKey,
        leaseTtlMs: 30_000,
        provider: sqlProvider,
      }),
      false,
    );
    await livekitServer.LiveKitRoomRegistryService.Instance.ReleaseWatcherLease(instanceA, hostUser, {
      leaseKey: watcherLeaseKey,
      provider: sqlProvider,
    });
    assert.equal(
      await livekitServer.LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease(instanceB, hostUser, {
        leaseKey: watcherLeaseKey,
        leaseTtlMs: 30_000,
        provider: sqlProvider,
      }),
      true,
    );
    recordAssertion('extension_watcher_lease_cas_and_failover');

    // 3. Cross-Instance mj.turn Snapshot Persistence & Registry Fallback
    await livekitServer.LiveKitRoomRegistryService.Instance.AdjustSessionBridgeCount(
      meetRoom,
      instanceA,
      1,
      hostUserID,
      hostUser,
      sqlProvider,
    );
    await livekitServer.LiveKitRoomRegistryService.Instance.SetTurnState(
      meetRoom,
      instanceA,
      { V: 1, Room: meetRoom, Holder: 'Sage', HumanSpeaking: true, UpdatedAt: new Date().toISOString() },
      hostUser,
      sqlProvider,
    );
    const persistedTurn = await livekitServer.LiveKitRoomRegistryService.Instance.GetTurnState(meetRoom, hostUser, sqlProvider);
    assert.equal(persistedTurn?.Room, meetRoom);
    assert.equal(persistedTurn?.Holder, 'Sage');
    recordAssertion('turn_state_json_persisted_across_instances');

    // 4. Cross-Instance StopLiveKitAgentRoomSession Authorization & Bot Removal (Instance B stops bridge started on Instance A)
    const agents = await db.query(
      db.platform === 'postgresql'
        ? `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'AIAgent')} LIMIT 1`
        : `SELECT TOP 1 ${col(db, 'ID')} FROM ${tbl(db, 'AIAgent')}`,
    );
    const providers = await db.query(
      db.platform === 'postgresql'
        ? `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'AIBridgeProvider')} LIMIT 1`
        : `SELECT TOP 1 ${col(db, 'ID')} FROM ${tbl(db, 'AIBridgeProvider')}`,
    );
    assert.ok(agents.length > 0 && providers.length > 0, 'Database must contain at least 1 AIAgent and 1 AIBridgeProvider');

    const { randomUUID } = await import('node:crypto');
    const sessionID = randomUUID();
    const bridgeID = randomUUID();
    createdSessionIDs.push(sessionID);
    createdBridgeIDs.push(bridgeID);

    await db.query(
      db.platform === 'postgresql'
        ? `INSERT INTO ${tbl(db, 'AIAgentSession')} ("ID", "AgentID", "UserID", "Status", "HostInstanceID") VALUES ($1, $2, $3, 'Active', $4)`
        : `INSERT INTO ${tbl(db, 'AIAgentSession')} ([ID], [AgentID], [UserID], [Status], [HostInstanceID]) VALUES (?, ?, ?, 'Active', ?)`,
      [sessionID, agents[0].ID, hostUserID, instanceA],
    );
    await db.query(
      db.platform === 'postgresql'
        ? `INSERT INTO ${tbl(db, 'AIAgentSessionBridge')} ("ID", "AgentSessionID", "ProviderID", "Direction", "JoinMethod", "TurnMode", "ExternalConnectionID", "BotParticipantID", "Status", "HostInstanceID") VALUES ($1, $2, $3, 'Outbound', 'OnDemand', 'Passive', $4, $5, 'Connected', $6)`
        : `INSERT INTO ${tbl(db, 'AIAgentSessionBridge')} ([ID], [AgentSessionID], [ProviderID], [Direction], [JoinMethod], [TurnMode], [ExternalConnectionID], [BotParticipantID], [Status], [HostInstanceID]) VALUES (?, ?, ?, 'Outbound', 'OnDemand', 'Passive', ?, ?, 'Connected', ?)`,
      [bridgeID, sessionID, providers[0].ID, meetRoom, LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].BotIdentity, instanceA],
    );

    const authChecks = [];
    livekitServer.RoomAuthorizationService.Instance.SetAuthorizerForTesting(async (room, actingUser) => {
      authChecks.push({ room, userId: actingUser?.ID });
      if (actingUser?.ID?.toLowerCase() === hostUserID.toLowerCase()) {
        return { Authorized: true };
      }
      return { Authorized: false, Reason: 'Outsider lacks room access' };
    });

    const removedCalls = [];
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(
      new livekitServer.LiveKitParticipantService(
        { ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' },
        {
          updateParticipant: async () => ({}),
          removeParticipant: async (room, identity) => {
            removedCalls.push({ room, identity });
          },
        },
      ),
    );

    const resolverB = new (class extends RealtimeBridgeResolver {
      constructor(activeUser) {
        super();
        this.activeUser = activeUser;
      }
      GetUserFromPayload() {
        return this.activeUser;
      }
    })(outsiderUser);

    // Instance B has NO local coordinator entry for `bridgeID`; must still load bridge from DB and deny outsider
    const outsiderStop = await resolverB.StopLiveKitAgentRoomSession(bridgeID, {
      providers: [{ provider: sqlProvider, type: 'Read-Write' }],
      userPayload: { email: outsiderUser.Email },
    });
    assert.equal(outsiderStop, false);
    assert.ok(authChecks.some((c) => c.room === meetRoom && c.userId === outsiderUser.ID));
    assert.equal(removedCalls.length, 0);

    // Missing bridge ID also fails closed without bypassing auth
    const missingStop = await resolverB.StopLiveKitAgentRoomSession('77777777-6666-4777-8777-777777770099', {
      providers: [{ provider: sqlProvider, type: 'Read-Write' }],
      userPayload: { email: outsiderUser.Email },
    });
    assert.equal(missingStop, false);

    // Authorized host stops bridge via Instance B -> evicts participant + updates DB + decrements registry count
    const resolverHostB = new (class extends RealtimeBridgeResolver {
      GetUserFromPayload() {
        return hostUser;
      }
    })();
    const authorizedStop = await resolverHostB.StopLiveKitAgentRoomSession(bridgeID, {
      providers: [{ provider: sqlProvider, type: 'Read-Write' }],
      userPayload: { email: hostUser.Email },
    });
    assert.equal(authorizedStop, true);
    assert.deepEqual(removedCalls, [{ room: meetRoom, identity: LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].BotIdentity }]);

    const bridgeAfterStop = await db.query(
      db.platform === 'postgresql'
        ? `SELECT ${col(db, 'Status')}, ${col(db, 'CloseReason')} FROM ${tbl(db, 'AIAgentSessionBridge')} WHERE ${col(db, 'ID')} = $1`
        : `SELECT ${col(db, 'Status')}, ${col(db, 'CloseReason')} FROM ${tbl(db, 'AIAgentSessionBridge')} WHERE ${col(db, 'ID')} = ?`,
      [bridgeID],
    );
    assert.equal(bridgeAfterStop[0]?.Status, 'Disconnected');
    assert.equal(bridgeAfterStop[0]?.CloseReason, 'Explicit');

    const registryAfterStop = await livekitServer.LiveKitRoomRegistryService.Instance.GetRoomRecord(meetRoom, hostUser, sqlProvider);
    assert.equal(registryAfterStop?.SessionBridgeCount, 0);

    // Authorized host triggers cross-instance turn-state fallback query
    const turnFallback = await resolverHostB.GetLiveKitRoomTurnState(meetRoom, {
      providers: [{ provider: sqlProvider, type: 'Read-Write' }],
      userPayload: { email: hostUser.Email },
    });
    assert.equal(turnFallback.Success, true);
    assert.equal(JSON.parse(turnFallback.StateJSON).Holder, 'Sage');
    recordAssertion('cross_instance_stop_auth_remove_participant_and_turn_fallback');

    // 5. Idempotent egress_ended CAS Tracking across Instances A & B in live DB
    const egressHandledCount = { count: 0 };
    const dispatchEgress = async (eventId) => {
      livekitServer.LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(async (_ev, egress) => {
        egressHandledCount.count += 1;
        return { Success: true, RecordingFileID: 'file-dual-db-1', ConversationID: 'conv-dual-db-1' };
      });
      await livekitServer.LiveKitWebhookDispatcher.Instance.Dispatch({
        EventID: eventId,
        Event: 'egress_ended',
        RoomName: egressRoom,
        ParticipantIdentity: '',
        IsSipParticipant: false,
        Egress: {
          EgressID: `EG_${testSuffix}`,
          RoomName: egressRoom,
          Status: 3,
          IsCompleted: true,
          IsFailed: false,
          OutputLocation: `s3://mj-recordings/${egressRoom}.mp4`,
        },
      });
    };

    // Ensure dispatcher reads from SQL provider during TryClaimEgressProcessing when Metadata.Provider isn't booted globally
    const origClaim = livekitServer.LiveKitRoomRegistryService.Instance.TryClaimEgressProcessing.bind(
      livekitServer.LiveKitRoomRegistryService.Instance,
    );
    const firstClaim = await origClaim(egressRoom, `EG_${testSuffix}`, hostUser, sqlProvider);
    const secondClaim = await origClaim(egressRoom, `EG_${testSuffix}`, hostUser, sqlProvider);
    assert.equal(firstClaim, true);
    assert.equal(secondClaim, false);

    // Also verify Dispatcher single-invocation behavior
    await dispatchEgress(`evt-a-${testSuffix}`);
    livekitServer.LiveKitWebhookDispatcher.Instance.ResetForTesting();
    await dispatchEgress(`evt-b-${testSuffix}`);
    assert.equal(egressHandledCount.count, 1);
    recordAssertion('idempotent_egress_ended_cas_against_live_db');

    return {
      check: 'livekit-room-registry',
      platform: db.platform,
      passed: true,
      assertionsPassed: assertions.length,
      assertions,
    };
  } finally {
    await cleanup();
  }
}
