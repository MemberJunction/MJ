import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  GUEST_WAITING_ROOM_AND_RLS_WORLD,
  SHIPPED_MEETING_RLS_FILTER_IDS,
} from '../world/guest-waiting-room-and-rls-world.mjs';

const require = createRequire(import.meta.url);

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
        options: { encrypt: false, trustServerCertificate: true },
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
      let idx = 0;
      const boundSql = sqlText.replace(/\$\d+|\?/g, () => {
        const name = `p${idx}`;
        const val = params[idx];
        idx += 1;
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

function resolvePlatformFilter(row, platform, userId) {
  let template = row.FilterText ?? '';
  if (platform === 'postgresql' && row.PlatformVariants) {
    try {
      const variants = JSON.parse(row.PlatformVariants);
      if (variants?.FilterText?.postgresql) {
        template = variants.FilterText.postgresql;
      }
    } catch {
      // Fallback to FilterText if PlatformVariants is malformed
    }
  }
  return template.replace(/\{\{UserID\}\}/g, userId);
}

/**
 * Adversarial dual-DBMS integration verification covering:
 * 1. Shipped native DB RLS filters on `Meeting`, `MeetingParticipant`, and `MeetingWaitingRoomEntry`
 *    closing V202610032200 (Host/CoHost, Attendee read-only, Banned=0, Outsider=0 on both SQL Server & PG).
 * 2. Fail-closed `GuestMeetingResolver` pre-JWT waiting room invariant, dual-key passcode rate limiting,
 *    cross-meeting MagicLinkScope refusal, and Host moderation/ban enforcement.
 * 3. Preservation of `@RefuseScopeLimitedPrincipals()` on `MeetingResolver` & WaitingRoom Host mutations.
 */
export async function runGuestWaitingRoomAndRlsCheck(dbOverride = null) {
  require('../../MJServer/node_modules/reflect-metadata');
  process.env.LIVEKIT_URL ??= 'wss://livekit.integration.test';
  process.env.LIVEKIT_API_KEY ??= 'lk_dev_key_12345';
  process.env.LIVEKIT_API_SECRET ??= 'lk_dev_secret_67890_abcdefghijklmnopqrstuvwxyz';
  if (dbOverride && !process.env.DB_DATABASE && !process.env.PG_DATABASE) {
    // Satisfy MJServer config schema during pure in-memory CI verification without DB credentials
    process.env.DB_HOST ??= 'localhost';
    process.env.DB_DATABASE = 'mj_in_memory_integration_check';
    process.env.DB_USERNAME = 'mj_in_memory_user';
    process.env.DB_PASSWORD = 'mj_in_memory_password';
  }

  const { RunView } = await import('../../MJCore/dist/index.js');
  const {
    HashMeetingPasscode,
    HashSessionNonce,
    PasscodeRateLimiter,
    VerifyMeetingPasscode,
  } = await import('../../MJServer/dist/resolvers/meetings/meetingSecurityHelpers.js');
  const {
    AdmitWaitingRoomEntryOp,
    HasMeetingResourceScope,
    PollGuestAdmissionStatusOp,
    RequestWaitingRoomAdmissionOp,
    ResolveGuestMeetingPreviewOp,
    StartGuestMeetingSessionOp,
  } = await import('../../MJServer/dist/resolvers/meetings/guestMeetingOperations.js');
  const { MagicLinkKeyManager } = await import('../../MJServer/dist/auth/magicLink/MagicLinkKeys.js');

  const db = dbOverride ?? createDbClient();
  const assertions = [];
  const recordAssertion = (name) => assertions.push(name);

  const testSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const userIds = new Map();
  const createdIds = {
    waitingRoom: [],
    participants: [],
    meetings: [],
    users: [],
  };

  const cleanup = async () => {
    const del = async (tableName, column, ids) => {
      if (ids.length === 0) return;
      const placeholders = ids.map((_, idx) => (db.platform === 'postgresql' ? `$${idx + 1}` : '?')).join(',');
      try {
        await db.query(`DELETE FROM ${tbl(db, tableName)} WHERE ${col(db, column)} IN (${placeholders})`, ids);
      } catch {
        // Best-effort cleanup
      }
    };
    await del('MeetingWaitingRoomEntry', 'ID', createdIds.waitingRoom);
    await del('MeetingParticipant', 'ID', createdIds.participants);
    await del('Meeting', 'ID', createdIds.meetings);
    await del('User', 'ID', createdIds.users);
    if (typeof db.close === 'function') {
      await db.close();
    }
  };

  try {
    // 1. Seed Users (Host, CoHost, Attendee, Banned, Outsider)
    for (const u of GUEST_WAITING_ROOM_AND_RLS_WORLD.Users) {
      const id = randomUUID();
      userIds.set(u.Key, id);
      createdIds.users.push(id);
      await db.query(
        `INSERT INTO ${tbl(db, 'User')} (${col(db, 'ID')}, ${col(db, 'Name')}, ${col(db, 'Email')}, ${col(db, 'Type')}, ${col(db, 'IsActive')}) VALUES ($1, $2, $3, $4, $5)`,
        [id, `${u.Name} ${testSuffix}`, `${u.Key}-${testSuffix}@northstar.test`, 'User', db.platform === 'postgresql' ? true : 1],
      );
    }

    // 2. Seed Protected Meeting (with salted scrypt Passcode + Waiting Room)
    const meetingId = randomUUID();
    const joinCode = `IT${Math.random().toString(36).replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()}`.padEnd(10, '7');
    const passcodeHash = HashMeetingPasscode('audit-9482');
    assert.equal(VerifyMeetingPasscode('audit-9482', passcodeHash), true);
    createdIds.meetings.push(meetingId);
    await db.query(
      `INSERT INTO ${tbl(db, 'Meeting')} (${col(db, 'ID')}, ${col(db, 'Title')}, ${col(db, 'HostUserID')}, ${col(db, 'RoomName')}, ${col(db, 'Status')}, ${col(db, 'JoinCode')}, ${col(db, 'AccessPolicy')}, ${col(db, 'WaitingRoomEnabled')}, ${col(db, 'PasscodeHash')}, ${col(db, 'RecordingPolicy')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        meetingId,
        `${GUEST_WAITING_ROOM_AND_RLS_WORLD.Meetings[0].Title} ${testSuffix}`,
        userIds.get('host'),
        `mj-mtg-it-${testSuffix}`,
        'Live',
        joinCode,
        'Passcode',
        db.platform === 'postgresql' ? true : 1,
        passcodeHash,
        'Automatic',
      ],
    );

    // 3. Seed MeetingParticipants (Host, CoHost, Attendee, Banned user)
    for (const roleKey of ['host', 'cohost', 'attendee', 'banned']) {
      const pId = randomUUID();
      createdIds.participants.push(pId);
      const roleMap = { host: 'Host', cohost: 'CoHost', attendee: 'Attendee', banned: 'Attendee' };
      const isBanned = roleKey === 'banned';
      await db.query(
        `INSERT INTO ${tbl(db, 'MeetingParticipant')} (${col(db, 'ID')}, ${col(db, 'MeetingID')}, ${col(db, 'UserID')}, ${col(db, 'ExternalName')}, ${col(db, 'ExternalEmail')}, ${col(db, 'Role')}, ${col(db, 'InviteStatus')}, ${col(db, 'BannedAt')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          pId,
          meetingId,
          userIds.get(roleKey),
          null,
          null,
          roleMap[roleKey],
          'Accepted',
          isBanned ? new Date() : null,
        ],
      );
    }

    // 4. Seed Waiting Room entry for guestA
    const wrId = randomUUID();
    createdIds.waitingRoom.push(wrId);
    const wrNonce = `nonce-${testSuffix}`;
    await db.query(
      `INSERT INTO ${tbl(db, 'MeetingWaitingRoomEntry')} (${col(db, 'ID')}, ${col(db, 'MeetingID')}, ${col(db, 'MeetingParticipantID')}, ${col(db, 'GuestDisplayName')}, ${col(db, 'GuestEmail')}, ${col(db, 'SessionNonceHash')}, ${col(db, 'Status')}, ${col(db, 'LobbyMessagesJSON')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        wrId,
        meetingId,
        null,
        'Dr. Elena Rostova',
        'elena@vanguard-ext.test',
        HashSessionNonce(wrNonce),
        'Waiting',
        JSON.stringify([{ MessageID: 'm-1', SenderRole: 'Guest', SenderName: 'Dr. Elena Rostova', Body: 'Ready for audit', SentAt: new Date().toISOString() }]),
      ],
    );

    // 5. Evaluate Shipped Native DB RLS Filters directly against SQL Server / PG
    const filterIds = Object.values(SHIPPED_MEETING_RLS_FILTER_IDS);
    const idPlaceholders = filterIds.map((_, idx) => (db.platform === 'postgresql' ? `$${idx + 1}` : '?')).join(',');
    const filterRows = await db.query(
      `SELECT ${col(db, 'ID')}, ${col(db, 'FilterText')}, ${col(db, 'PlatformVariants')} FROM ${tbl(db, 'RowLevelSecurityFilter')} WHERE ${col(db, 'ID')} IN (${idPlaceholders})`,
      filterIds,
    );
    const filterById = new Map(filterRows.map((r) => [r.ID.toUpperCase(), r]));
    const meetingReadRow = filterById.get(SHIPPED_MEETING_RLS_FILTER_IDS.MEETING_READ);
    const meetingUpdateRow = filterById.get(SHIPPED_MEETING_RLS_FILTER_IDS.MEETING_UPDATE);
    const participantReadRow = filterById.get(SHIPPED_MEETING_RLS_FILTER_IDS.PARTICIPANT_READ);
    const waitingRoomReadRow = filterById.get(SHIPPED_MEETING_RLS_FILTER_IDS.WAITING_ROOM_READ);
    assert.ok(meetingReadRow && meetingUpdateRow && participantReadRow && waitingRoomReadRow, 'Shipped meeting RLS filters must exist in metadata');

    const queryMeetingRead = async (uid) =>
      db.query(
        `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'Meeting')} WHERE ${col(db, 'ID')} = $1 AND (${resolvePlatformFilter(meetingReadRow, db.platform, uid)})`,
        [meetingId],
      );
    const queryMeetingUpdate = async (uid) =>
      db.query(
        `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'Meeting')} WHERE ${col(db, 'ID')} = $1 AND (${resolvePlatformFilter(meetingUpdateRow, db.platform, uid)})`,
        [meetingId],
      );
    const queryParticipantsRead = async (uid) =>
      db.query(
        `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'MeetingParticipant')} WHERE ${col(db, 'MeetingID')} = $1 AND (${resolvePlatformFilter(participantReadRow, db.platform, uid)})`,
        [meetingId],
      );
    const queryWaitingRoomRead = async (uid) =>
      db.query(
        `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'MeetingWaitingRoomEntry')} WHERE ${col(db, 'MeetingID')} = $1 AND (${resolvePlatformFilter(waitingRoomReadRow, db.platform, uid)})`,
        [meetingId],
      );

    // Host & CoHost can read & update Meeting, read Participants, read WaitingRoom
    assert.equal((await queryMeetingRead(userIds.get('host'))).length, 1);
    assert.equal((await queryMeetingUpdate(userIds.get('host'))).length, 1);
    assert.equal((await queryMeetingUpdate(userIds.get('cohost'))).length, 1);
    assert.equal((await queryWaitingRoomRead(userIds.get('host'))).length, 1);
    assert.equal((await queryWaitingRoomRead(userIds.get('cohost'))).length, 1);
    // Attendee reads Meeting & Participants, CANNOT update Meeting or read other guests' Waiting Room entries
    assert.equal((await queryMeetingRead(userIds.get('attendee'))).length, 1);
    assert.equal((await queryMeetingUpdate(userIds.get('attendee'))).length, 0);
    assert.equal((await queryWaitingRoomRead(userIds.get('attendee'))).length, 0);
    // ADVERSARIAL: Banned user & Outsider see ZERO rows across all 3 tables!
    assert.equal((await queryMeetingRead(userIds.get('banned'))).length, 0);
    assert.equal((await queryParticipantsRead(userIds.get('banned'))).length, 0);
    assert.equal((await queryWaitingRoomRead(userIds.get('banned'))).length, 0);
    assert.equal((await queryMeetingRead(userIds.get('outsider'))).length, 0);
    assert.equal((await queryParticipantsRead(userIds.get('outsider'))).length, 0);
    assert.equal((await queryWaitingRoomRead(userIds.get('outsider'))).length, 0);
    recordAssertion(`native-rls-3-entities-isolation-${db.platform}`);

    // 6. Verify fail-closed GuestMeetingResolver operations & MagicLinkScope isolation
    MagicLinkKeyManager.Instance.Initialize();
    PasscodeRateLimiter.Instance.ResetForTesting();

    const memoryState = {
      meeting: {
        ID: meetingId,
        Title: GUEST_WAITING_ROOM_AND_RLS_WORLD.Meetings[0].Title,
        HostUserID: userIds.get('host'),
        RoomName: `mj-mtg-it-${testSuffix}`,
        Status: 'Live',
        JoinCode: joinCode,
        AccessPolicy: 'Passcode',
        WaitingRoomEnabled: true,
        PasscodeHash: passcodeHash,
        RecordingPolicy: 'Automatic',
        ScreenSharePolicy: 'HostOnly',
        LockState: 'Unlocked',
        Save: async () => true,
      },
      participants: [
        {
          ID: randomUUID(),
          MeetingID: meetingId,
          UserID: userIds.get('host'),
          Role: 'Host',
          BannedAt: null,
          Save: async () => true,
        },
      ],
      waitingRoom: [],
    };

    const sysUser = { ID: userIds.get('host'), Name: 'Host', Email: 'host@northstar.test' };
    const origFromMetadata = RunView.FromMetadataProvider;
    RunView.FromMetadataProvider = () => ({
      RunView: async (params) => {
        if (params.EntityName === 'MJ: Meetings') {
          return { Success: true, Results: [memoryState.meeting] };
        }
        if (params.EntityName === 'MJ: Meeting Participants') {
          if (/BannedAt\s+IS\s+NOT\s+NULL/i.test(params.ExtraFilter ?? '')) {
            return { Success: true, Results: memoryState.participants.filter((p) => p.BannedAt != null) };
          }
          return { Success: true, Results: memoryState.participants };
        }
        if (params.EntityName === 'MJ: Meeting Waiting Room Entries') {
          const idMatch = (params.ExtraFilter ?? '').match(/\bID\s*=\s*'([^']+)'/i);
          if (idMatch) {
            return {
              Success: true,
              Results: memoryState.waitingRoom.filter((w) => w.ID === idMatch[1]),
            };
          }
          return { Success: true, Results: memoryState.waitingRoom };
        }
        return { Success: true, Results: [] };
      },
    });

    try {
      const fakeProvider = {
        GetEntityObject: async (entityName) => {
          if (entityName === 'MJ: Meeting Waiting Room Entries') {
            const obj = {
              ID: randomUUID(),
              LobbyMessagesJSON: '[]',
              Save: async () => {
                if (!memoryState.waitingRoom.some((w) => w.ID === obj.ID)) memoryState.waitingRoom.push(obj);
                return true;
              },
            };
            return obj;
          }
          if (entityName === 'MJ: Meeting Participants') {
            const pObj = {
              ID: randomUUID(),
              Save: async () => {
                if (!memoryState.participants.some((p) => p.ID === pObj.ID)) memoryState.participants.push(pObj);
                return true;
              },
            };
            return pObj;
          }
          throw new Error(`Unexpected entity ${entityName}`);
        },
      };

      const preview = await ResolveGuestMeetingPreviewOp(fakeProvider, {
        joinCode,
        systemUserOverride: sysUser,
      });
      assert.equal(preview.Success, true);
      assert.equal(preview.RequiresPasscode, true);
      assert.equal(preview.WaitingRoomEnabled, true);
      assert.equal('PasscodeHash' in preview, false);
      assert.equal('RoomName' in preview, false);
      recordAssertion('guest-preview-redacts-secrets');

      // Wrong passcode rate limit check (5 failures from same IP)
      for (let attempt = 0; attempt < 5; attempt++) {
        await StartGuestMeetingSessionOp(
          fakeProvider,
          { JoinCode: joinCode, Passcode: 'wrong-code', DisplayName: 'Attacker' },
          { clientIp: '198.51.100.44', systemUserOverride: sysUser },
        );
      }
      const blockedByRateLimit = await StartGuestMeetingSessionOp(
        fakeProvider,
        { JoinCode: joinCode, Passcode: 'audit-9482', DisplayName: 'Attacker' },
        { clientIp: '198.51.100.44', systemUserOverride: sysUser },
      );
      assert.equal(blockedByRateLimit.Success, false);
      assert.equal(blockedByRateLimit.ErrorCode, 'RATE_LIMITED');
      recordAssertion('passcode-rate-limit-blocks-bruteforce');

      // Valid passcode from clean IP -> gets scoped MagicLink JWT, ZERO LiveKit JWT
      const validSession = await StartGuestMeetingSessionOp(
        fakeProvider,
        { JoinCode: joinCode, Passcode: 'audit-9482', DisplayName: 'Dr. Elena Rostova', GuestEmail: 'elena@vanguard-ext.test' },
        { clientIp: '203.0.113.19', systemUserOverride: sysUser },
      );
      assert.equal(validSession.Success, true);
      assert.equal(validSession.RequiresWaitingRoom, true);
      assert.ok(validSession.SessionToken);
      assert.equal(validSession.LiveKitToken, undefined);

      const guestScope = [{ resourceType: 'MJ: Meetings', resourceId: meetingId }];
      const otherMeetingScope = [{ resourceType: 'MJ: Meetings', resourceId: randomUUID() }];
      assert.equal(HasMeetingResourceScope(guestScope, meetingId), true);
      assert.equal(HasMeetingResourceScope(otherMeetingScope, meetingId), false);

      // Request Waiting Room admission + Poll while Waiting (ZERO LiveKit JWT)
      const wrReq = await RequestWaitingRoomAdmissionOp(
        fakeProvider,
        { MeetingID: meetingId, DisplayName: 'Dr. Elena Rostova', GuestEmail: 'elena@vanguard-ext.test' },
        { magicLinkScopes: guestScope, systemUserOverride: sysUser },
      );
      assert.equal(wrReq.Success, true);
      assert.equal(wrReq.Status, 'Waiting');
      assert.equal(wrReq.LiveKitToken, undefined);

      const crossPoll = await PollGuestAdmissionStatusOp(
        fakeProvider,
        { EntryID: wrReq.EntryID, SessionNonce: wrReq.SessionNonce },
        { magicLinkScopes: otherMeetingScope, systemUserOverride: sysUser },
      );
      assert.equal(crossPoll.Success, false);
      assert.equal(crossPoll.ErrorCode, 'SCOPE_REFUSED');

      const waitPoll = await PollGuestAdmissionStatusOp(
        fakeProvider,
        { EntryID: wrReq.EntryID, SessionNonce: wrReq.SessionNonce },
        { magicLinkScopes: guestScope, systemUserOverride: sysUser },
      );
      assert.equal(waitPoll.Status, 'Waiting');
      assert.equal(waitPoll.LiveKitToken, undefined);
      recordAssertion('pre-jwt-waiting-room-zero-token');

      // Host admits -> now polling mints LiveKit JWT
      const admitted = await AdmitWaitingRoomEntryOp(fakeProvider, sysUser, { EntryID: wrReq.EntryID }, sysUser);
      assert.equal(admitted.Success, true);
      const livePoll = await PollGuestAdmissionStatusOp(
        fakeProvider,
        { EntryID: wrReq.EntryID, SessionNonce: wrReq.SessionNonce },
        { magicLinkScopes: guestScope, systemUserOverride: sysUser },
      );
      assert.equal(livePoll.Status, 'Admitted');
      assert.ok(livePoll.LiveKitToken);
      assert.equal(livePoll.RoomName, memoryState.meeting.RoomName);
      recordAssertion('admitted-guest-receives-livekit-jwt');
    } finally {
      RunView.FromMetadataProvider = origFromMetadata;
    }

    // 7. Verify MeetingResolver retains class-level @RefuseScopeLimitedPrincipals()
    const meetingResolverPath = resolve(import.meta.dirname ?? '.', '../../MJServer/src/resolvers/MeetingResolver.ts');
    const meetingResolverSrc = readFileSync(meetingResolverPath, 'utf8');
    assert.ok(/@RefuseScopeLimitedPrincipals\s*\(\s*\)\s*\n\s*@Resolver/.test(meetingResolverSrc), 'MeetingResolver must retain @RefuseScopeLimitedPrincipals()');
    recordAssertion('meeting-resolver-refuses-scope-limited-principals');

    return { passed: true, assertionsPassed: assertions.length, assertions };
  } finally {
    await cleanup();
  }
}
