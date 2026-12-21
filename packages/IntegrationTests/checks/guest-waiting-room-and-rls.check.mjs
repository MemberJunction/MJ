import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createInMemoryGuestRlsDb,
  GUEST_WAITING_ROOM_AND_RLS_WORLD,
  SHIPPED_MEETING_RLS_FILTER_IDS,
} from '../world/guest-waiting-room-and-rls-world.mjs';

const require = createRequire(import.meta.url);
const UI_ROLE_ID = 'e0afccec-6a37-ef11-86d4-000d3a4e707e';
const SYSTEM_USER_FALLBACK_ID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';
const SYSTEM_ROLE_ID = 'd372ee5d-e56d-472c-b2e7-3d26b81548c1';

function resolvePlatformConfig(options = {}) {
  const platform = (options.platform ?? process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
  const cfg = options.config ?? {};
  const coreSchema = cfg.coreSchema ?? process.env.MJ_CORE_SCHEMA ?? '__mj';

  if (platform === 'postgresql') {
    const database =
      cfg.database ??
      process.env.PG_DATABASE ??
      ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_DATABASE : undefined);
    const host =
      cfg.host ??
      process.env.PG_HOST ??
      ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_HOST : '127.0.0.1');
    const port = Number(
      cfg.port ??
        process.env.PG_PORT ??
        ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_PORT : 5432),
    );
    const user =
      cfg.user ??
      process.env.PG_USERNAME ??
      ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_USERNAME : 'postgres');
    const password =
      cfg.password ??
      process.env.PG_PASSWORD ??
      ((process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql' ? process.env.DB_PASSWORD : '') ??
      '';
    if (!database) {
      throw new Error(
        'PostgreSQL integration check requires PG_DATABASE (or DB_DATABASE when DB_PLATFORM=postgresql). Refusing to substitute in-memory simulation.',
      );
    }
    return { platform: 'postgresql', host, port, database, user, password, coreSchema };
  }

  const database = cfg.database ?? process.env.SQLSERVER_DATABASE ?? process.env.DB_DATABASE;
  const host = cfg.host ?? process.env.SQLSERVER_HOST ?? process.env.DB_HOST ?? '127.0.0.1';
  const port = Number(cfg.port ?? process.env.SQLSERVER_PORT ?? process.env.DB_PORT ?? 1433);
  const user = cfg.user ?? process.env.SQLSERVER_USERNAME ?? process.env.DB_USERNAME ?? 'sa';
  const password = cfg.password ?? process.env.SQLSERVER_PASSWORD ?? process.env.DB_PASSWORD ?? '';
  if (!database || !password) {
    throw new Error(
      'SQL Server integration check requires DB_DATABASE and DB_PASSWORD (or SQLSERVER_* overrides). Refusing to substitute in-memory simulation.',
    );
  }
  return { platform: 'sqlserver', host, port, database, user, password, coreSchema };
}

function tbl(platform, coreSchema, name) {
  return platform === 'postgresql' ? `${coreSchema}."${name}"` : `[${coreSchema}].[${name}]`;
}

function col(platform, name) {
  return platform === 'postgresql' ? `"${name}"` : `[${name}]`;
}

async function openRealPlatformHarness(cfg) {
  require('../../MJServer/node_modules/reflect-metadata');
  process.env.LIVEKIT_URL ??= 'wss://livekit.integration.test';
  process.env.LIVEKIT_API_KEY ??= 'lk_dev_key_12345';
  process.env.LIVEKIT_API_SECRET ??= 'lk_dev_secret_67890_abcdefghijklmnopqrstuvwxyz';
  process.env.DB_HOST ??= cfg.host;
  process.env.DB_PORT ??= String(cfg.port);
  process.env.DB_DATABASE ??= cfg.database;
  process.env.DB_USERNAME ??= cfg.user;
  process.env.DB_PASSWORD ??= cfg.password;

  await import('../../MJCoreEntities/dist/index.js');
  await import('../../MJCoreEntitiesServer/dist/index.js');
  const { Metadata, SetProductionStatus } = await import('../../MJCore/dist/index.js');
  SetProductionStatus(false);

  if (cfg.platform === 'postgresql') {
    const pg = require('../../PostgreSQLDataProvider/node_modules/pg');
    const { PostgreSQLDataProvider, PostgreSQLProviderConfigData } = await import(
      '../../PostgreSQLDataProvider/dist/index.js'
    );
    const pool = new pg.Pool({
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      user: cfg.user,
      password: cfg.password,
    });
    const provider = new PostgreSQLDataProvider();
    const ok = await provider.Config(
      new PostgreSQLProviderConfigData(
        {
          Host: cfg.host,
          Port: cfg.port,
          Database: cfg.database,
          User: cfg.user,
          Password: cfg.password,
          MJCoreSchemaName: cfg.coreSchema,
        },
        cfg.coreSchema,
        3600,
        undefined,
        undefined,
        true,
      ),
    );
    assert.equal(ok, true, `PostgreSQLDataProvider.Config failed for ${cfg.database}`);
    provider.EnableRLSSessionStamping = true;
    Metadata.Provider = provider;
    if (!provider.Entities?.some((e) => e.Name === 'MJ: Meetings')) {
      await provider.Refresh();
    }
    return {
      platform: 'postgresql',
      coreSchema: cfg.coreSchema,
      provider,
      previousMetadataProvider: Metadata.Provider,
      async query(sqlText, params = []) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(
            `SELECT set_config('mj.user_id', $1, true), set_config('mj.role_ids', $2, true)`,
            [SYSTEM_USER_FALLBACK_ID, SYSTEM_ROLE_ID],
          );
          const res = await client.query(sqlText, params);
          await client.query('COMMIT');
          return res.rows ?? [];
        } catch (err) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // Ignore rollback error
          }
          throw err;
        } finally {
          client.release();
        }
      },
      async verifyKernelRlsInRollbackTx(meetingId, personas) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`
            DO $$
            BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mj_it_rls_probe') THEN
                CREATE ROLE mj_it_rls_probe NOLOGIN INHERIT;
              END IF;
            END$$;
          `);
          await client.query(`GRANT "cdp_UI" TO mj_it_rls_probe`);
          await client.query(`GRANT USAGE ON SCHEMA ${cfg.coreSchema} TO mj_it_rls_probe`);
          await client.query(
            `GRANT SELECT ON ${cfg.coreSchema}."Meeting", ${cfg.coreSchema}."MeetingParticipant", ${cfg.coreSchema}."MeetingWaitingRoomEntry" TO mj_it_rls_probe`,
          );
          await client.query('SET LOCAL ROLE mj_it_rls_probe');

          for (const p of personas) {
            await client.query(
              `SELECT set_config('mj.user_id', $1, true), set_config('mj.role_ids', $2, true)`,
              [p.userId, UI_ROLE_ID],
            );
            const mRows = await client.query(
              `SELECT COUNT(*)::int AS cnt FROM ${cfg.coreSchema}."Meeting" WHERE "ID" = $1::uuid`,
              [meetingId],
            );
            const mpRows = await client.query(
              `SELECT COUNT(*)::int AS cnt FROM ${cfg.coreSchema}."MeetingParticipant" WHERE "MeetingID" = $1::uuid`,
              [meetingId],
            );
            const wrRows = await client.query(
              `SELECT COUNT(*)::int AS cnt FROM ${cfg.coreSchema}."MeetingWaitingRoomEntry" WHERE "MeetingID" = $1::uuid`,
              [meetingId],
            );
            assert.equal(
              mRows.rows[0].cnt,
              p.expectedMeetings,
              `PG native RLS Meeting count mismatch for ${p.label}`,
            );
            assert.equal(
              mpRows.rows[0].cnt,
              p.expectedParticipants,
              `PG native RLS MeetingParticipant count mismatch for ${p.label}`,
            );
            assert.equal(
              wrRows.rows[0].cnt,
              p.expectedWaiting,
              `PG native RLS MeetingWaitingRoomEntry count mismatch for ${p.label}`,
            );
          }

          await client.query('RESET ROLE');
          await client.query('ROLLBACK');
        } catch (err) {
          try {
            await client.query('RESET ROLE');
            await client.query('ROLLBACK');
          } catch {
            // Ignore rollback error
          }
          throw err;
        } finally {
          client.release();
        }
      },
      async close() {
        await provider.Dispose?.();
        await pool.end();
      },
    };
  }

  const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
  const { SQLServerDataProvider, SQLServerProviderConfigData } = await import(
    '../../SQLServerDataProvider/dist/index.js'
  );
  const pool = await new mssql.ConnectionPool({
    server: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    options: { encrypt: false, trustServerCertificate: true },
  }).connect();
  const provider = new SQLServerDataProvider();
  const ok = await provider.Config(
    new SQLServerProviderConfigData(pool, cfg.coreSchema, 3600, undefined, undefined, true),
  );
  assert.equal(ok, true, `SQLServerDataProvider.Config failed for ${cfg.database}`);
  provider.EnableRLSSessionStamping = true;
  Metadata.Provider = provider;
  if (!provider.Entities?.some((e) => e.Name === 'MJ: Meetings')) {
    await provider.Refresh();
  }
  return {
    platform: 'sqlserver',
    coreSchema: cfg.coreSchema,
    provider,
    previousMetadataProvider: Metadata.Provider,
    async query(sqlText, params = []) {
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      try {
        const setReq = new mssql.Request(tx);
        setReq.input('uid', mssql.NVarChar(100), SYSTEM_USER_FALLBACK_ID);
        setReq.input('rids', mssql.NVarChar(200), SYSTEM_ROLE_ID);
        await setReq.query(`
          EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
          EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
        `);

        const request = new mssql.Request(tx);
        let idx = 0;
        const boundSql = sqlText.replace(/\$\d+|\?/g, () => {
          const name = `p${idx}`;
          const val = params[idx];
          idx += 1;
          request.input(name, val === undefined ? null : val);
          return `@${name}`;
        });
        const res = await request.query(boundSql);

        await new mssql.Request(tx).query(`
          EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
          EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
        `);
        await tx.commit();
        if (res.recordsets && res.recordsets.length > 0) {
          return res.recordsets[res.recordsets.length - 1] ?? [];
        }
        return res.recordset ?? [];
      } catch (err) {
        try {
          await new mssql.Request(tx).query(`
            EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
            EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
          `);
        } catch {
          // Ignore reset error
        }
        try {
          await tx.rollback();
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
    },
    async verifyKernelRlsInRollbackTx(meetingId, personas) {
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      let impersonated = false;
      try {
        const permCheck = await new mssql.Request(tx).query(`
          SELECT
            HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'ALTER ANY USER') AS can_create_user,
            ISNULL(IS_MEMBER(N'mj_rls_bypass'), 0) AS is_bypass;
        `);
        const { can_create_user, is_bypass } = permCheck.recordset[0];
        if (can_create_user === 1) {
          await new mssql.Request(tx).query(`
            IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mj_it_rls_probe')
              CREATE USER [mj_it_rls_probe] WITHOUT LOGIN;
            GRANT SELECT ON [${cfg.coreSchema}].[Meeting] TO [mj_it_rls_probe];
            GRANT SELECT ON [${cfg.coreSchema}].[MeetingParticipant] TO [mj_it_rls_probe];
            GRANT SELECT ON [${cfg.coreSchema}].[MeetingWaitingRoomEntry] TO [mj_it_rls_probe];
            EXECUTE AS USER = N'mj_it_rls_probe';
          `);
          impersonated = true;
        } else {
          assert.equal(
            is_bypass,
            0,
            'SQL Server login cannot impersonate mj_it_rls_probe and is a member of mj_rls_bypass',
          );
        }

        for (const p of personas) {
          const req = new mssql.Request(tx);
          req.input('uid', mssql.NVarChar(100), p.userId);
          req.input('rids', mssql.NVarChar(200), UI_ROLE_ID);
          req.input('mtgId', mssql.UniqueIdentifier, meetingId);
          const res = await req.query(`
            EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
            EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
            SELECT
              ISNULL(IS_MEMBER(N'mj_rls_bypass'), 0) AS is_bypass,
              (SELECT COUNT(*) FROM [${cfg.coreSchema}].[Meeting] WHERE [ID] = @mtgId) AS m_cnt,
              (SELECT COUNT(*) FROM [${cfg.coreSchema}].[MeetingParticipant] WHERE [MeetingID] = @mtgId) AS mp_cnt,
              (SELECT COUNT(*) FROM [${cfg.coreSchema}].[MeetingWaitingRoomEntry] WHERE [MeetingID] = @mtgId) AS wr_cnt;
          `);
          const row = res.recordset[0];
          assert.equal(row.is_bypass, 0, 'SQL Server kernel RLS probe must execute outside mj_rls_bypass');
          assert.equal(row.m_cnt, p.expectedMeetings, `SQL Server native RLS Meeting count mismatch for ${p.label}`);
          assert.equal(
            row.mp_cnt,
            p.expectedParticipants,
            `SQL Server native RLS MeetingParticipant count mismatch for ${p.label}`,
          );
          assert.equal(
            row.wr_cnt,
            p.expectedWaiting,
            `SQL Server native RLS MeetingWaitingRoomEntry count mismatch for ${p.label}`,
          );
        }

        if (impersonated) {
          await new mssql.Request(tx).query('REVERT;');
        }
        await new mssql.Request(tx).query(`
          EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
          EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
        `);
        await tx.rollback();
      } catch (err) {
        if (impersonated) {
          try {
            await new mssql.Request(tx).query('REVERT;');
          } catch {
            // May already be outside EXECUTE AS
          }
        }
        try {
          await new mssql.Request(tx).query(`
            EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
            EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
          `);
        } catch {
          // Ignore reset error
        }
        try {
          await tx.rollback();
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
    },
    async close() {
      await provider.Dispose?.();
      await pool.close();
    },
  };
}

/**
 * Real Dual-DBMS Integration Verification (NO in-memory simulation fallbacks, NO RunView monkey-patching):
 * 1. Connects via real SQLServerDataProvider or PostgreSQLDataProvider against migrated databases.
 * 2. Verifies all 9 shipped RowLevelSecurityFilter rows carry `EnforcementLayer = 'Native'` and non-unverified analyses,
 *    plus live kernel RLS policies (`sys.security_policies` / `pg_policies`) exist on all 3 tables.
 * 3. Seeds multi-entity world records into the database and proves kernel RLS enforces Host/CoHost/Attendee/Banned=0/Outsider=0
 *    inside an isolated non-bypass security context transaction.
 * 4. Runs real-provider `GuestMeetingResolver` operations (preview secret redaction, dual-key passcode rate limiting,
 *    zero-JWT Waiting Room, MagicLinkScope isolation, concurrent idempotent admission, and moderation mute/ban) end to end.
 */
export async function runGuestWaitingRoomAndRlsCheck(options = {}) {
  const cfg = resolvePlatformConfig(options);
  const harness = await openRealPlatformHarness(cfg);
  const { Metadata, UserInfo } = await import('../../MJCore/dist/index.js');
  const { HashMeetingPasscode, PasscodeRateLimiter, VerifyMeetingPasscode } = await import(
    '../../MJServer/dist/resolvers/meetings/meetingSecurityHelpers.js'
  );
  const {
    AdmitWaitingRoomEntryOp,
    HasMeetingResourceScope,
    PollGuestAdmissionStatusOp,
    RequestWaitingRoomAdmissionOp,
    ResolveGuestMeetingPreviewOp,
    StartGuestMeetingSessionOp,
  } = await import('../../MJServer/dist/resolvers/meetings/guestMeetingOperations.js');
  const { ExecuteHostMuteAll, ExecuteRemoveAndBanParticipant } = await import(
    '../../MJServer/dist/resolvers/meetings/meetingModeration.js'
  );
  const { MagicLinkKeyManager } = await import('../../MJServer/dist/auth/magicLink/MagicLinkKeys.js');
  const { GuestParticipantIdentity } = await import('../../LiveKitRoomServer/dist/index.js');

  const assertions = [];
  const recordAssertion = (name) => assertions.push(name);
  const testSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const userIds = new Map();
  const createdIds = { waitingRoom: [], participants: [], meetings: [], users: [] };

  Metadata.Provider = harness.provider;

  const cleanup = async () => {
    const del = async (tableName, column, ids) => {
      if (ids.length === 0) return;
      const placeholders = ids.map((_, idx) => (cfg.platform === 'postgresql' ? `$${idx + 1}` : '?')).join(',');
      try {
        await harness.query(
          `DELETE FROM ${tbl(cfg.platform, cfg.coreSchema, tableName)} WHERE ${col(cfg.platform, column)} IN (${placeholders})`,
          ids,
        );
      } catch {
        // Best-effort cleanup
      }
    };
    const delByMeeting = async (tableName) => {
      if (createdIds.meetings.length === 0) return;
      const placeholders = createdIds.meetings
        .map((_, idx) => (cfg.platform === 'postgresql' ? `$${idx + 1}` : '?'))
        .join(',');
      try {
        await harness.query(
          `DELETE FROM ${tbl(cfg.platform, cfg.coreSchema, tableName)} WHERE ${col(cfg.platform, 'MeetingID')} IN (${placeholders})`,
          createdIds.meetings,
        );
      } catch {
        // Best-effort cleanup
      }
    };
    await del('MeetingWaitingRoomEntry', 'ID', createdIds.waitingRoom);
    await delByMeeting('MeetingWaitingRoomEntry');
    await del('MeetingParticipant', 'ID', createdIds.participants);
    await delByMeeting('MeetingParticipant');
    await del('Meeting', 'ID', createdIds.meetings);
    await del('UserRole', 'UserID', createdIds.users);
    await del('RecordChange', 'UserID', createdIds.users);
    await del('User', 'ID', createdIds.users);
    Metadata.Provider = harness.previousMetadataProvider;
    await harness.close();
  };

  try {
    // 1. Verify shipped RowLevelSecurityFilter rows are all Native & analyzed
    const filterIds = Object.values(SHIPPED_MEETING_RLS_FILTER_IDS);
    const idPlaceholders = filterIds.map((_, idx) => (cfg.platform === 'postgresql' ? `$${idx + 1}` : '?')).join(',');
    const filterRows = await harness.query(
      `SELECT ${col(cfg.platform, 'ID')}, ${col(cfg.platform, 'Name')}, ${col(cfg.platform, 'EnforcementLayer')}, ${col(cfg.platform, 'EnforcementAnalysis')} FROM ${tbl(cfg.platform, cfg.coreSchema, 'RowLevelSecurityFilter')} WHERE ${col(cfg.platform, 'ID')} IN (${idPlaceholders})`,
      filterIds,
    );
    assert.equal(filterRows.length, filterIds.length, `Expected ${filterIds.length} SHIPPED_MEETING_RLS_FILTER_IDS rows on ${cfg.platform}`);

    const allMeetingFilters = await harness.query(
      `SELECT ${col(cfg.platform, 'ID')}, ${col(cfg.platform, 'Name')}, ${col(cfg.platform, 'EnforcementLayer')}, ${col(cfg.platform, 'EnforcementAnalysis')}
       FROM ${tbl(cfg.platform, cfg.coreSchema, 'RowLevelSecurityFilter')}
       WHERE (${col(cfg.platform, 'Name')} LIKE 'UI: Meetings - %'
          OR ${col(cfg.platform, 'Name')} LIKE 'UI: Meeting Participants - %'
          OR ${col(cfg.platform, 'Name')} LIKE 'UI: Meeting Waiting Room Entries - %')`,
    );
    assert.equal(allMeetingFilters.length, 9, `Expected all 9 shipped meeting RLS filters on ${cfg.platform}`);
    for (const row of [...filterRows, ...allMeetingFilters]) {
      assert.equal(row.EnforcementLayer, 'Native', `Filter ${row.Name} must have EnforcementLayer='Native'`);
      assert.ok(row.EnforcementAnalysis && !row.EnforcementAnalysis.includes('"IsUnverified":true'));
    }
    recordAssertion(`native-rls-metadata-classification-${cfg.platform}`);

    // 2. Verify live kernel RLS policy objects exist on all 3 tables
    if (cfg.platform === 'postgresql') {
      const clsRows = await harness.query(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname IN ('Meeting', 'MeetingParticipant', 'MeetingWaitingRoomEntry')`,
        [cfg.coreSchema],
      );
      assert.equal(clsRows.length, 3);
      for (const r of clsRows) {
        assert.equal(r.relrowsecurity, true, `${r.relname} must enable PG rowsecurity`);
        assert.equal(r.relforcerowsecurity, true, `${r.relname} must force PG rowsecurity`);
      }
      const polRows = await harness.query(
        `SELECT tablename, policyname FROM pg_policies WHERE schemaname = $1 AND tablename IN ('Meeting', 'MeetingParticipant', 'MeetingWaitingRoomEntry')`,
        [cfg.coreSchema],
      );
      assert.ok(polRows.length >= 9, 'PG kernel policies must exist on all 3 meeting tables');
    } else {
      const spRows = await harness.query(
        `SELECT name, is_enabled FROM sys.security_policies WHERE name IN (N'sp_rls_Meeting', N'sp_rls_MeetingParticipant', N'sp_rls_MeetingWaitingRoomEntry')`,
      );
      assert.equal(spRows.length, 3, 'All 3 SQL Server native SECURITY POLICY objects must exist');
      for (const r of spRows) {
        assert.equal(r.is_enabled, true, `${r.name} security policy must be enabled`);
      }
    }
    recordAssertion(`native-rls-kernel-objects-${cfg.platform}`);

    // 3. Seed realistic multi-entity world records in the real DB
    for (const u of GUEST_WAITING_ROOM_AND_RLS_WORLD.Users) {
      const id = randomUUID();
      userIds.set(u.Key, id);
      createdIds.users.push(id);
      await harness.query(
        `INSERT INTO ${tbl(cfg.platform, cfg.coreSchema, 'User')} (${col(cfg.platform, 'ID')}, ${col(cfg.platform, 'Name')}, ${col(cfg.platform, 'Email')}, ${col(cfg.platform, 'Type')}, ${col(cfg.platform, 'IsActive')}) VALUES ($1, $2, $3, $4, $5)`,
        [id, `${u.Name} ${testSuffix}`, `${u.Key}-${testSuffix}@northstar.test`, 'User', cfg.platform === 'postgresql' ? true : 1],
      );
    }

    const meetingId = randomUUID();
    const joinCode = `IT${Math.random().toString(36).replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()}`.padEnd(10, '7');
    const passcodeHash = HashMeetingPasscode('audit-9482');
    assert.equal(VerifyMeetingPasscode('audit-9482', passcodeHash), true);
    createdIds.meetings.push(meetingId);
    await harness.query(
      `INSERT INTO ${tbl(cfg.platform, cfg.coreSchema, 'Meeting')} (${col(cfg.platform, 'ID')}, ${col(cfg.platform, 'Title')}, ${col(cfg.platform, 'HostUserID')}, ${col(cfg.platform, 'RoomName')}, ${col(cfg.platform, 'Status')}, ${col(cfg.platform, 'JoinCode')}, ${col(cfg.platform, 'AccessPolicy')}, ${col(cfg.platform, 'WaitingRoomEnabled')}, ${col(cfg.platform, 'PasscodeHash')}, ${col(cfg.platform, 'RecordingPolicy')}, ${col(cfg.platform, 'ScreenSharePolicy')}, ${col(cfg.platform, 'LockState')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        meetingId,
        `${GUEST_WAITING_ROOM_AND_RLS_WORLD.Meetings[0].Title} ${testSuffix}`,
        userIds.get('host'),
        `mj-mtg-it-${testSuffix}`,
        'Live',
        joinCode,
        'Passcode',
        cfg.platform === 'postgresql' ? true : 1,
        passcodeHash,
        'Automatic',
        'HostOnly',
        'Unlocked',
      ],
    );

    for (const roleKey of ['host', 'cohost', 'attendee', 'banned']) {
      const pId = randomUUID();
      createdIds.participants.push(pId);
      const roleMap = { host: 'Host', cohost: 'CoHost', attendee: 'Attendee', banned: 'Attendee' };
      const isBanned = roleKey === 'banned';
      await harness.query(
        `INSERT INTO ${tbl(cfg.platform, cfg.coreSchema, 'MeetingParticipant')} (${col(cfg.platform, 'ID')}, ${col(cfg.platform, 'MeetingID')}, ${col(cfg.platform, 'UserID')}, ${col(cfg.platform, 'ExternalName')}, ${col(cfg.platform, 'ExternalEmail')}, ${col(cfg.platform, 'Role')}, ${col(cfg.platform, 'InviteStatus')}, ${col(cfg.platform, 'BannedAt')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [pId, meetingId, userIds.get(roleKey), null, null, roleMap[roleKey], 'Accepted', isBanned ? new Date() : null],
      );
    }

    const seedWrId = randomUUID();
    createdIds.waitingRoom.push(seedWrId);
    await harness.query(
      `INSERT INTO ${tbl(cfg.platform, cfg.coreSchema, 'MeetingWaitingRoomEntry')} (${col(cfg.platform, 'ID')}, ${col(cfg.platform, 'MeetingID')}, ${col(cfg.platform, 'MeetingParticipantID')}, ${col(cfg.platform, 'GuestDisplayName')}, ${col(cfg.platform, 'GuestEmail')}, ${col(cfg.platform, 'SessionNonceHash')}, ${col(cfg.platform, 'Status')}, ${col(cfg.platform, 'LobbyMessagesJSON')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        seedWrId,
        meetingId,
        null,
        'Pre-Seeded Waiting Guest',
        'waiting@northstar.test',
        randomUUID(),
        'Waiting',
        '[]',
      ],
    );

    // 4. Execute REAL kernel RLS under isolated non-bypass role/user
    await harness.verifyKernelRlsInRollbackTx(meetingId, [
      { label: 'Host', userId: userIds.get('host'), expectedMeetings: 1, expectedParticipants: 4, expectedWaiting: 1 },
      { label: 'CoHost', userId: userIds.get('cohost'), expectedMeetings: 1, expectedParticipants: 1, expectedWaiting: 1 },
      { label: 'Attendee', userId: userIds.get('attendee'), expectedMeetings: 1, expectedParticipants: 1, expectedWaiting: 0 },
      { label: 'BannedUser', userId: userIds.get('banned'), expectedMeetings: 0, expectedParticipants: 0, expectedWaiting: 0 },
      { label: 'Outsider', userId: userIds.get('outsider'), expectedMeetings: 0, expectedParticipants: 0, expectedWaiting: 0 },
    ]);
    recordAssertion(`native-kernel-rls-isolation-${cfg.platform}`);

    // 5. Real DataProvider end-to-end guest & moderation workflows (zero mocks on RunView or GetEntityObject)
    MagicLinkKeyManager.Instance.Initialize();
    PasscodeRateLimiter.Instance.ResetForTesting();

    const sysUser = new UserInfo(harness.provider, {
      ID: SYSTEM_USER_FALLBACK_ID,
      Name: 'System',
      Email: 'system@northstar.test',
      Type: 'Owner',
      IsActive: true,
      UserRoles: [{ UserID: SYSTEM_USER_FALLBACK_ID, RoleID: SYSTEM_ROLE_ID, Role: 'System' }],
    });
    const hostUser = new UserInfo(harness.provider, {
      ID: userIds.get('host'),
      Name: 'Host',
      Email: `host-${testSuffix}@northstar.test`,
      Type: 'User',
      IsActive: true,
      UserRoles: [
        { UserID: userIds.get('host'), RoleID: UI_ROLE_ID, Role: 'UI' },
        { UserID: userIds.get('host'), RoleID: SYSTEM_ROLE_ID, Role: 'System' },
      ],
    });

    const preview = await ResolveGuestMeetingPreviewOp(harness.provider, {
      joinCode,
      systemUserOverride: sysUser,
    });
    assert.equal(preview.Success, true, `ResolveGuestMeetingPreviewOp failed: ${preview.ErrorCode} ${preview.ErrorMessage}`);
    assert.equal(preview.RequiresPasscode, true);
    assert.equal(preview.WaitingRoomEnabled, true);
    assert.equal(preview.ScreenSharePolicy, 'HostOnly');
    assert.equal('PasscodeHash' in preview, false);
    assert.equal('RoomName' in preview, false);
    recordAssertion(`real-provider-guest-preview-${cfg.platform}`);

    for (let attempt = 0; attempt < 5; attempt++) {
      await StartGuestMeetingSessionOp(
        harness.provider,
        { JoinCode: joinCode, Passcode: 'wrong-code', DisplayName: 'Attacker' },
        { clientIp: '198.51.100.44', systemUserOverride: sysUser },
      );
    }
    const blocked = await StartGuestMeetingSessionOp(
      harness.provider,
      { JoinCode: joinCode, Passcode: 'audit-9482', DisplayName: 'Attacker' },
      { clientIp: '198.51.100.44', systemUserOverride: sysUser },
    );
    assert.equal(blocked.Success, false);
    assert.equal(blocked.ErrorCode, 'RATE_LIMITED');
    assert.ok((blocked.RetryAfterSeconds ?? 0) > 0);
    recordAssertion(`real-provider-rate-limiter-${cfg.platform}`);

    const admittedSession = await StartGuestMeetingSessionOp(
      harness.provider,
      { JoinCode: joinCode, Passcode: 'audit-9482', DisplayName: 'Dr. Elena Rostova', GuestEmail: 'elena@vanguard-ext.test' },
      { clientIp: '203.0.113.77', systemUserOverride: sysUser },
    );
    assert.equal(admittedSession.Success, true, `StartGuestMeetingSessionOp failed: ${admittedSession.ErrorCode} ${admittedSession.ErrorMessage}`);
    assert.equal(admittedSession.RequiresWaitingRoom, true);
    assert.equal(admittedSession.LiveKitToken, undefined);

    const guestScope = [{ resourceType: 'MJ: Meetings', resourceId: meetingId }];
    const otherMeetingScope = [{ resourceType: 'MJ: Meetings', resourceId: randomUUID() }];
    assert.equal(HasMeetingResourceScope(guestScope, meetingId), true);
    assert.equal(HasMeetingResourceScope(otherMeetingScope, meetingId), false);

    const wrReq = await RequestWaitingRoomAdmissionOp(
      harness.provider,
      { MeetingID: meetingId, DisplayName: 'Dr. Elena Rostova', GuestEmail: 'elena@vanguard-ext.test' },
      { magicLinkScopes: guestScope, systemUserOverride: sysUser },
    );
    assert.equal(wrReq.Success, true, `RequestWaitingRoomAdmissionOp failed: ${wrReq.ErrorCode} ${wrReq.ErrorMessage}`);
    assert.equal(wrReq.Status, 'Waiting');
    assert.equal(wrReq.LiveKitToken, undefined);
    createdIds.waitingRoom.push(wrReq.EntryID);

    const crossPoll = await PollGuestAdmissionStatusOp(
      harness.provider,
      { EntryID: wrReq.EntryID, SessionNonce: wrReq.SessionNonce },
      { magicLinkScopes: otherMeetingScope, systemUserOverride: sysUser },
    );
    assert.equal(crossPoll.Success, false);
    assert.equal(crossPoll.ErrorCode, 'SCOPE_REFUSED');

    const waitPoll = await PollGuestAdmissionStatusOp(
      harness.provider,
      { EntryID: wrReq.EntryID, SessionNonce: wrReq.SessionNonce },
      { magicLinkScopes: guestScope, systemUserOverride: sysUser },
    );
    assert.equal(waitPoll.Status, 'Waiting');
    assert.equal(waitPoll.LiveKitToken, undefined);
    recordAssertion(`real-provider-pre-jwt-waiting-room-${cfg.platform}`);

    // Concurrent idempotent admission on real DB
    const [admit1, admit2] = await Promise.all([
      AdmitWaitingRoomEntryOp(harness.provider, hostUser, { EntryID: wrReq.EntryID }, sysUser),
      AdmitWaitingRoomEntryOp(harness.provider, hostUser, { EntryID: wrReq.EntryID }, sysUser),
    ]);
    assert.equal(admit1.Success, true, `admit1 failed: ${admit1.ErrorMessage}`);
    assert.equal(admit2.Success, true, `admit2 failed: ${admit2.ErrorMessage}`);

    const livePoll = await PollGuestAdmissionStatusOp(
      harness.provider,
      { EntryID: wrReq.EntryID, SessionNonce: wrReq.SessionNonce },
      { magicLinkScopes: guestScope, systemUserOverride: sysUser },
    );
    assert.equal(livePoll.Status, 'Admitted');
    assert.ok(livePoll.LiveKitToken);
    assert.equal(livePoll.RoomName, `mj-mtg-it-${testSuffix}`);
    assert.equal(livePoll.RecordingPolicy, 'Automatic');
    recordAssertion(`real-provider-admitted-guest-jwt-${cfg.platform}`);

    // Real DB moderation: MuteAll + RemoveAndBanParticipant
    const mutedIdentities = [];
    const lkStub = {
      IsConfigured: true,
      MuteAllParticipantsAudio: async (_room, identities) => {
        mutedIdentities.push(...identities);
        return { Success: true, MutedIdentities: identities, FailedIdentities: [] };
      },
      MuteParticipantAudio: async () => ({ Success: true }),
      RemoveParticipant: async () => ({ Success: true }),
    };
    const muteRes = await ExecuteHostMuteAll(harness.provider, hostUser, meetingId, lkStub);
    assert.equal(muteRes.Success, true);
    assert.ok(
      muteRes.MutedIdentities.includes(GuestParticipantIdentity(wrReq.EntryID)),
      `Expected HostMuteAll to include ${GuestParticipantIdentity(wrReq.EntryID)}, got ${JSON.stringify(muteRes.MutedIdentities)}`,
    );

    const banRes = await ExecuteRemoveAndBanParticipant(
      harness.provider,
      hostUser,
      { MeetingID: meetingId, TargetWaitingRoomEntryID: wrReq.EntryID, Reason: 'Audit removal' },
      lkStub,
    );
    assert.equal(banRes.Success, true);
    recordAssertion(`real-provider-host-moderation-ban-${cfg.platform}`);

    // 6. Verify MeetingResolver retains class-level @RefuseScopeLimitedPrincipals()
    const meetingResolverPath = resolve(import.meta.dirname ?? '.', '../../MJServer/src/resolvers/MeetingResolver.ts');
    const meetingResolverSrc = readFileSync(meetingResolverPath, 'utf8');
    assert.ok(
      /@RefuseScopeLimitedPrincipals\s*\(\s*\)\s*\n\s*@Resolver/.test(meetingResolverSrc),
      'MeetingResolver must retain @RefuseScopeLimitedPrincipals()',
    );
    recordAssertion('meeting-resolver-refuses-scope-limited-principals');

    return { passed: true, platform: cfg.platform, assertionsPassed: assertions.length, assertions };
  } finally {
    await cleanup();
  }
}

/**
 * Pure unit/simulation check without a live SQL Server or PostgreSQL connection.
 * Separated intentionally from `runGuestWaitingRoomAndRlsCheck` so simulation never masquerades as DB evidence.
 */
export async function runGuestWaitingRoomSimulationCheck(dialect = 'postgresql') {
  require('../../MJServer/node_modules/reflect-metadata');
  const { PasscodeRateLimiter, HashMeetingPasscode, VerifyMeetingPasscode, HasMeetingResourceScope } = await import(
    '../../MJServer/dist/resolvers/meetings/meetingSecurityHelpers.js'
  );

  const simDb = createInMemoryGuestRlsDb(dialect);
  try {
    const hash = HashMeetingPasscode('sim-pass-123');
    assert.equal(VerifyMeetingPasscode('sim-pass-123', hash), true);
    assert.equal(VerifyMeetingPasscode('wrong', hash), false);
    PasscodeRateLimiter.Instance.ResetForTesting();

    const mtgId = randomUUID();
    assert.equal(HasMeetingResourceScope([{ resourceType: 'MJ: Meetings', resourceId: mtgId }], mtgId), true);
    assert.equal(HasMeetingResourceScope([{ resourceType: 'MJ: Meetings', resourceId: randomUUID() }], mtgId), false);
    assert.equal(typeof simDb.platform, 'string');
    return { passed: true, simulated: true, assertionsPassed: 4 };
  } finally {
    await simDb.close();
  }
}
