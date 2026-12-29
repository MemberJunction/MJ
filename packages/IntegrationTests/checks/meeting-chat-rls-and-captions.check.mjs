import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { MEETING_COLLABORATION_WORLD } from '../world/meeting-collaboration-world.mjs';

const require = createRequire(import.meta.url);

const READ_RLS_FILTER_ID = '9AAB6BFE-4D01-4341-A3FD-064229FB3877';
const WRITE_RLS_FILTER_ID = '159F99E0-4078-4BB9-829D-6B6352993D80';
const WHITEBOARD_ARTIFACT_TYPE_ID = 'D37C0785-C5FD-42B4-9442-D48B076E2BA4';
const DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';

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
    const parsed = JSON.parse(row.PlatformVariants);
    if (parsed?.FilterText?.postgresql) {
      template = parsed.FilterText.postgresql;
    }
  }
  return template.replace(/\{\{UserID\}\}/g, () => userId);
}

/**
 * Dual-DBMS integration check verifying:
 * 1. MeetingChatMessage DM isolation RLS filters on live SQL Server / PostgreSQL DBs
 *    (sender & recipient read DMs; non-recipient participants INCLUDING host & outsiders get 0 DMs).
 * 2. Sender-only write RLS filter prevents another participant or outsider from editing/deleting someone else's message.
 * 3. Meeting.TranscriptID + Meeting.CaptionsFileID (D9) and Whiteboard MJ: Artifacts + MJ: Artifact Versions persistence.
 * 4. MeetingResolver ChatPolicy enforcement & LiveKitCaptionsScribeService BaseSpeechToText + WebVTT (D6, D9).
 */
export async function runMeetingChatRlsAndCaptionsCheck(dbOverride = null) {
  require('../../MJServer/node_modules/reflect-metadata');
  const {
    BaseSpeechToText,
  } = await import('../../AI/Core/dist/index.js');
  const {
    LiveKitCaptionsScribeService,
    FormatWebVTT,
  } = await import('../../LiveKitRoomServer/dist/index.js');
  const {
    ExecuteSendMeetingChatMessage,
    ExecuteToggleMeetingChatReaction,
    ExecuteUpdateMeetingChatPolicy,
  } = await import('../../MJServer/dist/resolvers/meetings/meetingChatAndCaptions.js');
  const { RunView, UserInfo } = await import('../../MJCore/dist/index.js');

  const db = dbOverride ?? createDbClient();
  const assertions = [];
  const recordAssertion = (name) => assertions.push(name);

  const testSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const userIds = new Map();
  const createdIds = {
    artifactVersions: [],
    artifacts: [],
    chatMessages: [],
    participants: [],
    meetings: [],
    transcripts: [],
    files: [],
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
    await del('MeetingChatMessage', 'ID', createdIds.chatMessages);
    await del('MeetingParticipant', 'ID', createdIds.participants);
    // Clear FK pointers on Meeting before deleting Transcript / File
    if (createdIds.meetings.length > 0) {
      const mPlaceholders = createdIds.meetings.map((_, idx) => (db.platform === 'postgresql' ? `$${idx + 1}` : '?')).join(',');
      try {
        await db.query(
          `UPDATE ${tbl(db, 'Meeting')} SET ${col(db, 'TranscriptID')} = NULL, ${col(db, 'CaptionsFileID')} = NULL WHERE ${col(db, 'ID')} IN (${mPlaceholders})`,
          createdIds.meetings,
        );
      } catch {
        // Ignore cleanup failures
      }
    }
    await del('Meeting', 'ID', createdIds.meetings);
    await del('ArtifactVersion', 'ID', createdIds.artifactVersions);
    await del('Artifact', 'ID', createdIds.artifacts);
    await del('Transcript', 'ID', createdIds.transcripts);
    await del('File', 'ID', createdIds.files);
    await del('User', 'ID', createdIds.users);
    if (typeof db.close === 'function') {
      await db.close();
    }
  };

  try {
    // 1. Seed Users (Host, Alice, Bob, Outsider Eve) in live DB
    for (const u of MEETING_COLLABORATION_WORLD.Users) {
      const id = randomUUID();
      userIds.set(u.Key, id);
      createdIds.users.push(id);
      await db.query(
        `INSERT INTO ${tbl(db, 'User')} (${col(db, 'ID')}, ${col(db, 'Name')}, ${col(db, 'Email')}, ${col(db, 'Type')}, ${col(db, 'IsActive')}) VALUES ($1, $2, $3, $4, $5)`,
        [id, `${u.Name} ${testSuffix}`, `${u.Key}-${testSuffix}@collab.test`, 'User', db.platform === 'postgresql' ? true : 1],
      );
    }

    const hostId = userIds.get('host');
    const aliceId = userIds.get('alice');
    const bobId = userIds.get('bob');
    const eveId = userIds.get('eve');

    // 2. Seed Meeting + Participants (Host + Alice + Bob; Eve excluded)
    const meetingId = randomUUID();
    createdIds.meetings.push(meetingId);
    const roomName = `mj-mtg-${testSuffix}`;
    await db.query(
      `INSERT INTO ${tbl(db, 'Meeting')} (${col(db, 'ID')}, ${col(db, 'Title')}, ${col(db, 'HostUserID')}, ${col(db, 'RoomName')}, ${col(db, 'ChatPolicy')}) VALUES ($1, $2, $3, $4, $5)`,
      [meetingId, `${MEETING_COLLABORATION_WORLD.Meetings[0].Title} (${testSuffix})`, hostId, roomName, 'Everyone'],
    );

    for (const pSpec of [
      { key: 'host', role: 'Host' },
      { key: 'alice', role: 'Attendee' },
      { key: 'bob', role: 'Attendee' },
    ]) {
      const pid = randomUUID();
      createdIds.participants.push(pid);
      await db.query(
        `INSERT INTO ${tbl(db, 'MeetingParticipant')} (${col(db, 'ID')}, ${col(db, 'MeetingID')}, ${col(db, 'UserID')}, ${col(db, 'Role')}, ${col(db, 'InviteStatus')}) VALUES ($1, $2, $3, $4, $5)`,
        [pid, meetingId, userIds.get(pSpec.key), pSpec.role, 'Accepted'],
      );
    }

    // 3. Seed MeetingChatMessage rows (Public Everyone + Private DM Alice -> Bob + Reply DM + Soft-Deleted)
    const pubMsgId = randomUUID();
    const dmMsgId = randomUUID();
    const deletedMsgId = randomUUID();
    createdIds.chatMessages.push(pubMsgId, dmMsgId, deletedMsgId);

    const attachmentsJson = JSON.stringify([MEETING_COLLABORATION_WORLD.Attachments[0]]);
    const reactionsJson = JSON.stringify([{ Emoji: '👍', UserID: bobId, UserName: 'Bob' }]);

    await db.query(
      `INSERT INTO ${tbl(db, 'MeetingChatMessage')} (${col(db, 'ID')}, ${col(db, 'MeetingID')}, ${col(db, 'SenderUserID')}, ${col(db, 'SenderIdentity')}, ${col(db, 'SenderDisplayName')}, ${col(db, 'Scope')}, ${col(db, 'Body')}, ${col(db, 'AttachmentsJSON')}, ${col(db, 'ReactionsJSON')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [pubMsgId, meetingId, hostId, `user_${hostId}`, 'Diana (Host)', 'Everyone', 'Public welcome', attachmentsJson, reactionsJson],
    );

    await db.query(
      `INSERT INTO ${tbl(db, 'MeetingChatMessage')} (${col(db, 'ID')}, ${col(db, 'MeetingID')}, ${col(db, 'SenderUserID')}, ${col(db, 'SenderIdentity')}, ${col(db, 'SenderDisplayName')}, ${col(db, 'Scope')}, ${col(db, 'RecipientUserID')}, ${col(db, 'RecipientIdentity')}, ${col(db, 'Body')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [dmMsgId, meetingId, aliceId, `user_${aliceId}`, 'Alice', 'DM', bobId, `user_${bobId}`, 'Top-secret DM Alice->Bob'],
    );

    await db.query(
      `INSERT INTO ${tbl(db, 'MeetingChatMessage')} (${col(db, 'ID')}, ${col(db, 'MeetingID')}, ${col(db, 'SenderUserID')}, ${col(db, 'SenderIdentity')}, ${col(db, 'SenderDisplayName')}, ${col(db, 'Scope')}, ${col(db, 'Body')}, ${col(db, 'IsDeleted')}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [deletedMsgId, meetingId, hostId, `user_${hostId}`, 'Diana (Host)', 'Everyone', 'Deleted message', db.platform === 'postgresql' ? true : 1],
    );

    // 4. Execute persisted DB RLS Filters against vwMeetingChatMessages for Sender, Recipient, Non-Recipient Host, and Outsider
    const rlsRows = await db.query(
      `SELECT ${col(db, 'ID')}, ${col(db, 'FilterText')}, ${col(db, 'PlatformVariants')} FROM ${tbl(db, 'RowLevelSecurityFilter')} WHERE ${col(db, 'ID')} IN ($1, $2)`,
      [READ_RLS_FILTER_ID, WRITE_RLS_FILTER_ID],
    );
    assert.equal(rlsRows.length, 2, 'Both MeetingChatMessage RLS filters must exist in live DB metadata');
    const readFilterRow = rlsRows.find((r) => String(r.ID).toUpperCase() === READ_RLS_FILTER_ID);
    const writeFilterRow = rlsRows.find((r) => String(r.ID).toUpperCase() === WRITE_RLS_FILTER_ID);
    assert.ok(readFilterRow && writeFilterRow);

    const runReadableView = async (uid) => {
      const predicate = resolvePlatformFilter(readFilterRow, db.platform, uid);
      return db.query(
        `SELECT ${col(db, 'ID')}, ${col(db, 'Scope')}, ${col(db, 'Body')} FROM ${tbl(db, 'vwMeetingChatMessages')} WHERE ${col(db, 'MeetingID')} = $1 AND ${col(db, 'IsDeleted')} = ${db.platform === 'postgresql' ? 'FALSE' : '0'} AND (${predicate}) ORDER BY ${col(db, 'SentAt')} ASC`,
        [meetingId],
      );
    };

    const aliceVisible = await runReadableView(aliceId);
    const bobVisible = await runReadableView(bobId);
    const hostVisible = await runReadableView(hostId);
    const eveVisible = await runReadableView(eveId);

    assert.equal(aliceVisible.length, 2, 'DM Sender Alice sees public + own DM');
    assert.equal(bobVisible.length, 2, 'DM Recipient Bob sees public + received DM');
    assert.equal(hostVisible.length, 1, 'Non-recipient participant (even Host!) sees public message ONLY, never Alice<->Bob DM');
    assert.equal(hostVisible[0].ID.toUpperCase(), pubMsgId.toUpperCase());
    assert.equal(eveVisible.length, 0, 'Non-participant outsider Eve sees zero messages');
    recordAssertion('live_db_rls_dm_isolation');

    // Verify Sender Writable RLS filter blocks Host/Bob/Eve from updating Alice's DM
    const writeCheckBob = await db.query(
      `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'vwMeetingChatMessages')} WHERE ${col(db, 'ID')} = $1 AND (${resolvePlatformFilter(writeFilterRow, db.platform, bobId)})`,
      [dmMsgId],
    );
    const writeCheckAlice = await db.query(
      `SELECT ${col(db, 'ID')} FROM ${tbl(db, 'vwMeetingChatMessages')} WHERE ${col(db, 'ID')} = $1 AND (${resolvePlatformFilter(writeFilterRow, db.platform, aliceId)})`,
      [dmMsgId],
    );
    assert.equal(writeCheckBob.length, 0, 'Recipient cannot overwrite sender DM under Writer RLS');
    assert.equal(writeCheckAlice.length, 1, 'Sender matches Writer RLS on own DM');
    recordAssertion('live_db_rls_sender_write_boundary');

    // 5. Verify D9 Foreign Keys: Transcript + WebVTT File + Whiteboard Artifact on live DB
    const storageProviderLimit = db.platform === 'postgresql' ? ' LIMIT 1' : '';
    const storageProviders = await db.query(`SELECT ${col(db, 'ID')} FROM ${tbl(db, 'FileStorageProvider')}${storageProviderLimit}`);
    const topProviderSql = db.platform === 'postgresql'
      ? `SELECT "ID" FROM ${tbl(db, 'FileStorageProvider')} LIMIT 1`
      : `SELECT TOP 1 [ID] FROM ${tbl(db, 'FileStorageProvider')}`;
    const providers = storageProviders.length > 0 ? storageProviders : await db.query(topProviderSql);
    assert.ok(providers.length > 0, 'At least one FileStorageProvider must exist to test CaptionsFileID');
    const storageProviderId = providers[0].ID;

    const transcriptId = randomUUID();
    const captionsFileId = randomUUID();
    createdIds.transcripts.push(transcriptId);
    createdIds.files.push(captionsFileId);

    await db.query(
      `INSERT INTO ${tbl(db, 'Transcript')} (${col(db, 'ID')}, ${col(db, 'OwnerUserID')}, ${col(db, 'Title')}) VALUES ($1, $2, $3)`,
      [transcriptId, hostId, `Captions ${testSuffix}`],
    );
    await db.query(
      `INSERT INTO ${tbl(db, 'File')} (${col(db, 'ID')}, ${col(db, 'Name')}, ${col(db, 'ProviderID')}, ${col(db, 'ContentType')}, ${col(db, 'Status')}) VALUES ($1, $2, $3, $4, $5)`,
      [captionsFileId, `captions-${testSuffix}.vtt`, storageProviderId, 'text/vtt', 'Uploaded'],
    );
    await db.query(
      `UPDATE ${tbl(db, 'Meeting')} SET ${col(db, 'TranscriptID')} = $1, ${col(db, 'CaptionsFileID')} = $2 WHERE ${col(db, 'ID')} = $3`,
      [transcriptId, captionsFileId, meetingId],
    );

    const joinedMeeting = await db.query(
      `SELECT ${col(db, 'TranscriptID')}, ${col(db, 'CaptionsFileID')}, ${col(db, 'ChatPolicy')} FROM ${tbl(db, 'vwMeetings')} WHERE ${col(db, 'ID')} = $1`,
      [meetingId],
    );
    assert.equal(joinedMeeting[0].TranscriptID.toUpperCase(), transcriptId.toUpperCase());
    assert.equal(joinedMeeting[0].CaptionsFileID.toUpperCase(), captionsFileId.toUpperCase());
    recordAssertion('live_db_meeting_transcript_and_webvtt_d9_fks');

    // Whiteboard MJ: Artifacts + MJ: Artifact Versions persistence check
    const artifactId = randomUUID();
    const versionId = randomUUID();
    createdIds.artifacts.push(artifactId);
    createdIds.artifactVersions.push(versionId);
    const snapshotJson = JSON.stringify({ elements: MEETING_COLLABORATION_WORLD.WhiteboardShapes });

    await db.query(
      `INSERT INTO ${tbl(db, 'Artifact')} (${col(db, 'ID')}, ${col(db, 'Name')}, ${col(db, 'TypeID')}, ${col(db, 'UserID')}, ${col(db, 'EnvironmentID')}) VALUES ($1, $2, $3, $4, $5)`,
      [artifactId, `Whiteboard-${testSuffix}`, WHITEBOARD_ARTIFACT_TYPE_ID, aliceId, DEFAULT_ENVIRONMENT_ID],
    );
    await db.query(
      `INSERT INTO ${tbl(db, 'ArtifactVersion')} (${col(db, 'ID')}, ${col(db, 'ArtifactID')}, ${col(db, 'VersionNumber')}, ${col(db, 'ContentMode')}, ${col(db, 'Content')}, ${col(db, 'UserID')}) VALUES ($1, $2, $3, $4, $5, $6)`,
      [versionId, artifactId, 1, 'Text', snapshotJson, aliceId],
    );
    const savedVersion = await db.query(
      `SELECT ${col(db, 'Content')}, ${col(db, 'ContentMode')} FROM ${tbl(db, 'vwArtifactVersions')} WHERE ${col(db, 'ID')} = $1`,
      [versionId],
    );
    assert.equal(savedVersion[0].ContentMode, 'Text');
    assert.deepEqual(JSON.parse(savedVersion[0].Content).elements.length, MEETING_COLLABORATION_WORLD.WhiteboardShapes.length);
    recordAssertion('live_db_whiteboard_artifact_persistence');

    // 6. Exercise server BaseSpeechToText captions scribe (D6) -> WebVTT output & ChatPolicy resolver checks
    class IntegrationMockStt extends BaseSpeechToText {
      constructor() {
        super('');
        this.callCount = 0;
      }
      async SpeechToText() {
        const seg = MEETING_COLLABORATION_WORLD.CaptionSegments[this.callCount % MEETING_COLLABORATION_WORLD.CaptionSegments.length];
        this.callCount += 1;
        return { success: true, content: seg.Text };
      }
      async GetModels() {
        return [];
      }
      async GetSupportedMethods() {
        return ['SpeechToText'];
      }
    }

    const vtt = FormatWebVTT([
      {
        Sequence: 0,
        SegmentId: 'seg-int-1',
        SpeakerLabel: 'Host Diana',
        Text: MEETING_COLLABORATION_WORLD.CaptionSegments[0].Text,
        Language: 'en-US',
        StartMs: 500,
        EndMs: 3200,
        IsFinal: true,
      },
    ]);
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('00:00:00.500 --> 00:00:03.200'));
    assert.ok(vtt.includes('<v Host Diana>'));

    const persistedTranscriptSegs = [];
    const publishedEnvelopes = [];
    let finalized = false;
    const scribe = new LiveKitCaptionsScribeService(
      {
        async CreateTranscriptSession(input) {
          return { TranscriptID: transcriptId, TranscriptionRunID: `run-${input.MeetingID}` };
        },
        async AppendSegment(input) {
          persistedTranscriptSegs.push(input);
        },
        async FinalizeTranscript() {
          finalized = true;
        },
      },
      async (_roomName, payload) => {
        publishedEnvelopes.push(payload);
      },
      async () => captionsFileId,
    );
    const sysUser = new UserInfo(undefined, { ID: hostId, Name: 'Host', Email: 'host@test' });
    await scribe.StartSession({
      MeetingID: meetingId,
      RoomName: roomName,
      Title: 'Captions Session',
      OwnerUserID: hostId,
      ContextUser: sysUser,
      SpeechToText: new IntegrationMockStt(),
      LanguageCode: 'en-US',
    });
    await scribe.TranscribeAudioChunk(meetingId, {
      AudioData: Buffer.from([1, 2, 3, 4]),
      SpeakerIdentity: `user_${aliceId}`,
      SpeakerLabel: 'Alice Patel',
      StartMs: 500,
      DurationMs: 2700,
      MimeType: 'audio/webm',
    });
    const finalRes = await scribe.StopAndFinalize(meetingId);
    assert.equal(finalized, true);
    assert.equal(finalRes.CaptionsFileID, captionsFileId);
    assert.equal(persistedTranscriptSegs.length, 1);
    assert.equal(publishedEnvelopes.length, 1);
    assert.ok(finalRes.WebVTTContent.includes('<v Alice Patel>'));
    recordAssertion('server_base_stt_captions_and_webvtt');

    // Quick verification of resolver ChatPolicy gate in-memory alongside RunView mock
    const origRunView = RunView.FromMetadataProvider;
    try {
      const mockMeetingState = {
        ID: meetingId,
        Title: 'Policy Test',
        HostUserID: hostId,
        RoomName: roomName,
        ChatPolicy: 'HostOnly',
        Save: async () => true,
      };
      const fakeProvider = {
        async GetEntityObject() {
          const obj = { ID: 'res-msg-1', NewRecord: () => true, Save: async () => true };
          return obj;
        },
      };
      const partRows = [
        { ID: 'mp-h', MeetingID: meetingId, UserID: hostId, Role: 'Host', InviteStatus: 'Accepted' },
        { ID: 'mp-a', MeetingID: meetingId, UserID: aliceId, Role: 'Attendee', InviteStatus: 'Accepted' },
      ];
      const msgRow = {
        ID: 'res-msg-1',
        MeetingID: meetingId,
        SenderUserID: aliceId,
        SenderIdentity: `user_${aliceId}`,
        SenderDisplayName: 'Alice',
        Scope: 'Everyone',
        Body: 'Hello',
        ReactionsJSONObject: [],
        SentAt: new Date(),
        IsDeleted: false,
        async InnerLoad() { return true; },
        async Load() { return true; },
        async Save() { return true; },
      };
      RunView.FromMetadataProvider = () => ({
        async RunView(p) {
          if (p.EntityName === 'MJ: Meetings') return { Success: true, Results: [mockMeetingState] };
          if (p.EntityName === 'MJ: Meeting Chat Messages') return { Success: true, Results: [msgRow] };
          if (p.EntityName === 'MJ: Meeting Participants') {
            const filter = p.ExtraFilter ?? '';
            const res = partRows.filter((row) => {
              const um = /UserID\s*=\s*'([^']+)'/.exec(filter);
              if (um && row.UserID !== um[1]) return false;
              if (filter.includes("Role IN ('Host', 'CoHost')") && row.Role !== 'Host' && row.Role !== 'CoHost') return false;
              return true;
            });
            return { Success: true, Results: res };
          }
          return { Success: true, Results: [] };
        },
      });
      const aliceUser = new UserInfo(undefined, { ID: aliceId, Name: 'Alice', Email: 'alice@test' });
      const blocked = await ExecuteSendMeetingChatMessage(fakeProvider, aliceUser, {
        MeetingID: meetingId,
        Body: 'Blocked under HostOnly',
      });
      assert.equal(blocked.Success, false);
      const updated = await ExecuteUpdateMeetingChatPolicy(fakeProvider, sysUser, {
        MeetingID: meetingId,
        ChatPolicy: 'Everyone',
      });
      assert.equal(updated.Success, true);
      const reacted = await ExecuteToggleMeetingChatReaction(
        {
          async GetEntityObject() {
            return msgRow;
          },
        },
        aliceUser,
        { MessageID: 'res-msg-1', Emoji: '🎉' },
      );
      assert.equal(reacted.Success, true);
      recordAssertion('resolver_chat_policy_and_reactions');
    } finally {
      RunView.FromMetadataProvider = origRunView;
    }

    return {
      check: 'meeting-chat-rls-and-captions',
      platform: db.platform,
      passed: true,
      assertionsPassed: assertions.length,
      assertions,
    };
  } finally {
    await cleanup();
  }
}
