import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  ARTIFACT_BADGE_LABELS, FormatMeetingElapsed, FormatMeetingRange, FormatMeetingTimestamp,
  GetMeetAgentBehaviorPreset, InferMeetAgentBehaviorMode, IsWhiteboardArtifactForMeeting,
  MapMeetAgentBehaviorToTurnSettings, MEET_AGENT_BEHAVIOR_PRESETS, MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
  ParseWhiteboardArtifactMeetingMarker, ResolveMeetAgentPresenceStatus,
  ResolveMeetingArtifactReadiness, ResolveMeetingEmbedCardViewModel,
} from '../../LiveKitRoomCore/dist/index.js';
import {
  BuildReplayPlaylist, BuildWebVttForSegment, BuildWebVttFromTranscriptCues,
  DeriveMeetingRecapChapters, IsPlayableReplaySegment, ResolveReplaySegmentMediaKind, ResolveTranscriptCueSeekTarget,
} from '../../Angular/Generic/mj-livekit-room/dist/lib/replay/meeting-replay-utils.js';
import { ReadMeetScheduledAgentBehavior } from '../../Angular/Generic/mj-livekit-room/dist/lib/meetings/meet-scheduled-behavior.js';
import {
  CleanupMjMeetWorld, MJ_MEET_NOW, readMjMeetWorld, SeedMjMeetWorld,
} from '../world/mj-meet-world.mjs';

const require = createRequire(import.meta.url);

const SYSTEM_USER_FALLBACK_ID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';
const SYSTEM_ROLE_ID = 'd372ee5d-e56d-472c-b2e7-3d26b81548c1';

// Keep the whole check on one connection with MJ RLS session context stamped.
// Rollback is a second line of defense if a constraint, a failed assertion, or an interrupted cleanup aborts the run.
async function openDatabase() {
  const env = process.env;
  const platform = (env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
  assert.ok(['sqlserver', 'postgresql'].includes(platform), 'Unsupported DB_PLATFORM');
  const pg = platform === 'postgresql';
  const config = key => env[(pg ? 'PG_' : 'SQLSERVER_') + key] || env['DB_' + key];
  const coreSchema = env.MJ_CORE_SCHEMA || '__mj';
  const host = config('HOST') || 'localhost';
  const database = config('DATABASE');
  assert.ok(database, 'Specify an integration database for mj-meet-world');
  const options = {
    database, port: Number(config('PORT') || (pg ? 5432 : 1433)),
    user: config('USERNAME') || (pg ? 'postgres' : 'sa'), password: config('PASSWORD'),
  };
  if (pg) {
    const { Client } = require('../../PostgreSQLDataProvider/node_modules/pg');
    const client = new Client({ ...options, host });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('mj.user_id', $1, true), set_config('mj.role_ids', $2, true)`,
        [SYSTEM_USER_FALLBACK_ID, SYSTEM_ROLE_ID],
      );
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      await client.end();
      throw error;
    }
    return {
      platform, coreSchema,
      async query(sql, params) { return (await client.query(sql, params)).rows; },
      async close() {
        try { await client.query('ROLLBACK'); } finally { await client.end(); }
      },
    };
  }
  const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
  const pool = await new mssql.ConnectionPool({
    ...options, server: host, options: { trustServerCertificate: true },
  }).connect();
  const transaction = pool.transaction();
  try {
    await transaction.begin();
    const setReq = new mssql.Request(transaction);
    setReq.input('uid', mssql.NVarChar(100), SYSTEM_USER_FALLBACK_ID);
    setReq.input('rids', mssql.NVarChar(200), SYSTEM_ROLE_ID);
    await setReq.query(`
      EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
      EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
    `);
  } catch (error) {
    try { await transaction.rollback(); } catch {}
    await pool.close();
    throw error;
  }
  return {
    platform, coreSchema,
    async query(sql, params) {
      const request = transaction.request();
      params.forEach((value, i) => request.input('p' + (i + 1), value));
      return (await request.query(sql)).recordset ?? [];
    },
    async close() {
      try {
        try {
          await new mssql.Request(transaction).query(`
            EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
            EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
          `);
        } catch {}
        await transaction.rollback();
      } finally {
        await pool.close();
      }
    },
  };
}

function checkTimes(world) {
  const { ScheduledStartAt: start, ScheduledEndAt: end } = world.Meetings[1];
  assert.equal(world.HostConfig.TimeZone, 'America/Chicago');
  for (const [TimeZone, time, finish] of [
    ['America/Chicago', '9:00 AM', '10:00 AM'],
    ['UTC', '3:00 PM', '4:00 PM'],
    ['America/New_York', '10:00 AM', '11:00 AM'],
  ]) {
    const label = 'Dec 22, ' + time;
    assert.equal(FormatMeetingTimestamp(start, { TimeZone }), label);
    const range = label + ' – ' + finish;
    assert.equal(FormatMeetingRange(start, end, TimeZone), range);
    assert.equal(resolveMjMeetCard(world, world.Meetings[1], TimeZone).card.ScheduleLabel, range);
  }
  assert.equal(FormatMeetingElapsed(Date.parse(MJ_MEET_NOW) - Date.parse(world.Meetings[0].StartedAt)), '12:00');
}

function boardsFor(world, meeting) {
  return world.Artifacts.filter(a => a.TypeID.toUpperCase() === MJ_WHITEBOARD_ARTIFACT_TYPE_ID
    && IsWhiteboardArtifactForMeeting(a.Description, meeting.ID, meeting.RoomName));
}

function recordingFlags(world, meeting) {
  // Only a resolved client segment carries MediaUrl. A persisted FileID or
  // ProviderKey alone says nothing about whether the viewer can play it.
  const segments = world.RecordingSegments.filter(s => s.MeetingID === meeting.ID);
  const kinds = segments.filter(IsPlayableReplaySegment).map(ResolveReplaySegmentMediaKind);
  const ready = kinds.length > 0;
  return {
    HasRecording: ready,
    RecordingProcessing: !ready && segments.some(s => s.Status === 'Processing' || s.Status === 'Recording'),
    RecordingMediaKind: ready ? (kinds.includes('video') ? 'video' : 'audio') : null,
  };
}

export function recapFor(world, meeting) {
  if (!meeting.TranscriptID) return {};
  const transcript = world.Transcripts.find(t => t.ID === meeting.TranscriptID);
  assert.ok(transcript, 'Missing Meet transcript for ' + meeting.Title);
  const metadata = JSON.parse(transcript.MetadataJSON);
  const encoded = metadata?.providerMetadata?.meetRecapJSON;
  assert.equal(typeof encoded, 'string', 'Expected providerMetadata.meetRecapJSON for ' + meeting.Title);
  const recap = JSON.parse(encoded);
  assert.ok(Array.isArray(recap?.Decisions), 'Missing recap decisions for ' + meeting.Title);
  return recap;
}

export function resolveMjMeetCard(world, meeting, TimeZone = world.HostConfig.TimeZone) {
  const recap = recapFor(world, meeting);
  const input = {
    ...meeting, MeetingID: meeting.ID, BaseUrl: world.HostConfig.BaseUrl, TimeZone,
    ParticipantCount: world.Participants.filter(p => p.MeetingID === meeting.ID).length,
    ...recordingFlags(world, meeting),
    HasNotes: Boolean(recap.Notes?.trim() || recap.Decisions?.length),
    HasSummary: Boolean(recap.ExecutiveSummary?.trim()), HasWhiteboard: boardsFor(world, meeting).length > 0,
  };
  return {
    readiness: ResolveMeetingArtifactReadiness(input),
    card: ResolveMeetingEmbedCardViewModel(input, new Date(MJ_MEET_NOW)),
  };
}

function checkCards(world) {
  const expectations = [
    ['Live', 'Live Now', 'notes_only', null, 'Join Live'],
    ['Scheduled', 'Scheduled', 'no_recording', null, 'Start / Join'],
    ['NotesReady', 'Notes Ready', 'notes_only', 'Notes only', 'View Recap'],
    ['NotesReady', 'Notes Ready', 'notes_only', 'Notes only', 'View Recap'],
    ['Ended', 'Ended', 'no_recording', 'No recording', 'Ended'],
    ['Ended', 'Cancelled', 'no_recording', null, 'Cancelled'],
  ];
  const cards = world.Meetings.map((meeting, i) => {
    const { readiness, card } = resolveMjMeetCard(world, meeting);
    const [state, status, kind, badge, action] = expectations[i];
    assert.equal(readiness.Kind, kind, meeting.Title);
    assert.equal(card.State, state);
    assert.equal(card.StatusBadgeLabel, status);
    assert.equal(card.ArtifactBadgeLabel, badge);
    assert.equal(card.ArtifactBadgeKind, badge ? kind : null);
    if (badge) assert.equal(ARTIFACT_BADGE_LABELS[kind], badge);
    assert.equal(card.PrimaryActionLabel, action);
    assert.equal(card.CanOpenReplay, state === 'RecordingReady');
    assert.equal(card.CanOpenRecap, state === 'NotesReady' || state === 'RecordingReady');
    assert.equal(card.CanJoin, state === 'Live' || state === 'Scheduled');
    return card;
  });
  const [live, summit, roadmap, notes, empty, cancelled] = cards;
  assert.equal(live.ParticipantCount, 5);
  assert.equal(summit.CanCopyGuestLink && summit.CanDownloadIcs && summit.WaitingRoomEnabled, true);
  assert.equal(summit.JoinUrl, world.HostConfig.BaseUrl + '/meet/nsummit27');
  assert.equal(summit.DialInTelUri, null);
  assert.ok(roadmap.HasSummary && roadmap.HasWhiteboard && !roadmap.HasRecording);
  assert.ok(notes.HasNotes && !notes.HasRecording);
  assert.ok(!empty.HasNotes && !empty.HasWhiteboard && !empty.HasRecording);
  assert.ok(cancelled.IsCancelled);
  assert.equal(cancelled.CanCopyGuestLink, false);
  assert.equal(cancelled.CanDownloadIcs, false);
}

function checkBoards(world) {
  const [live, , roadmap] = world.Meetings;
  const boards = boardsFor(world, roadmap);
  assert.equal(boards.length, 2);
  const [direct, legacy] = boards;
  assert.equal(ParseWhiteboardArtifactMeetingMarker(direct.Description), roadmap.ID);
  assert.equal(IsWhiteboardArtifactForMeeting(direct.Description, roadmap.ID.toUpperCase(), null), true);
  assert.equal(IsWhiteboardArtifactForMeeting(direct.Description, live.ID, roadmap.RoomName), false);
  const version = world.ArtifactVersions.find(v => v.ArtifactID === direct.ID);
  assert.deepEqual(JSON.parse(version.Configuration), { meetMeetingID: roadmap.ID, meetRoomName: roadmap.RoomName });
  assert.ok(JSON.parse(version.Content).elements.length > 0);
  assert.equal(ParseWhiteboardArtifactMeetingMarker(legacy.Description), null);
  assert.equal(legacy.Description, 'Whiteboard snapshot from room ' + roadmap.RoomName);
  assert.equal(IsWhiteboardArtifactForMeeting(legacy.Description, roadmap.ID, live.RoomName), false);
  const foreign = boardsFor(world, live);
  assert.equal(foreign.length, 1);
  assert.equal(ParseWhiteboardArtifactMeetingMarker(foreign[0].Description), live.ID);
  assert.equal(IsWhiteboardArtifactForMeeting(foreign[0].Description, roadmap.ID, live.RoomName), false);
}

function checkBehavior(world) {
  const [live, scheduled, , pricing] = world.Meetings;
  for (const [meeting, mode, TurnMode, TurnAddressing, voice, presence] of [
    [live, 'on_cue', 'Passive', 'Auto', 'Speaks', 'On Cue'],
    [scheduled, 'silent_scribe', 'Passive', 'Regex', 'Muted', 'Scribing'],
    [pricing, 'co_host', 'Hybrid', 'Auto', 'Speaks', 'Listening'],
  ]) {
    const store = {
      GetSetting: key => world.UserSettings.find(s => s.UserID === meeting.HostUserID && s.Setting === key)?.Value,
    };
    const saved = ReadMeetScheduledAgentBehavior(meeting.ID.toUpperCase(), store);
    assert.equal(saved, mode);
    const preset = GetMeetAgentBehaviorPreset(saved);
    assert.deepEqual(preset, MEET_AGENT_BEHAVIOR_PRESETS.find(p => p.Mode === mode));
    assert.equal(preset.VoiceOutput, voice);
    const settings = MapMeetAgentBehaviorToTurnSettings(saved);
    assert.deepEqual(settings, { TurnMode, TurnAddressing, MuteVoiceOutput: voice === 'Muted' });
    assert.equal(InferMeetAgentBehaviorMode(settings.TurnMode, settings.MuteVoiceOutput), mode);
    assert.equal(ResolveMeetAgentPresenceStatus(saved, false, null), presence);
    assert.equal(ResolveMeetAgentPresenceStatus(saved, true, 'speaking'), 'Voice muted');
    assert.ok(world.Participants.some(p => p.MeetingID === meeting.ID && p.Role === 'Agent' && p.AgentID === world.Agent.ID));
  }
}

function checkDecisions(world) {
  const [live, , roadmap, pricing] = world.Meetings;
  const recap = recapFor(world, roadmap);
  assert.ok(recap.ExecutiveSummary.includes('Harborline Events'));
  const ledger = world.UserSettings.find(s => s.Setting === 'Meet/ProposalDecisions/' + roadmap.ID && s.UserID === roadmap.HostUserID);
  const { Approved, Dismissed } = JSON.parse(ledger.Value);
  const action = recap.Decisions.find(item => item.Kind === 'task');
  assert.deepEqual(Approved, [action.ID]);
  assert.ok(!Dismissed.includes(action.ID));
  assert.equal(action.EntityName, 'MJ: Tasks');
  const task = world.Tasks.find(t => t.ID === action.RecordID);
  assert.equal(task.Name, action.Title);
  assert.equal(task.UserID, roadmap.HostUserID);
  assert.equal(task.Status, 'Pending');
  assert.equal(live.SourceRecordID, task.ID);
  assert.ok(live.SourceEntityID);
  assert.equal(recap.Decisions.filter(d => d.Kind === 'decision').length, 2);
  const huddle = recapFor(world, pricing);
  assert.ok(huddle.Notes && huddle.Decisions.some(d => d.Kind === 'decision'));
}

export function resolveMjMeetTranscriptOrigin(transcript, meeting) {
  return Date.parse(transcript.__mj_CreatedAt ?? meeting.StartedAt);
}

function checkReplay(world) {
  const meeting = world.Meetings[2];
  // Test the recording timeline independently of URL resolution. The stored
  // segments have durations and wall-clock times even when playback is unavailable.
  const segments = world.RecordingSegments.filter(s => s.MeetingID === meeting.ID);
  assert.ok(segments.every(s => !IsPlayableReplaySegment(s)));
  const playlist = BuildReplayPlaylist(segments.reverse());
  assert.deepEqual(playlist.map(e => [e.Segment.SegmentIndex, e.CumulativeStartSeconds, e.CumulativeEndSeconds]),
    [[1, 0, 300], [2, 300, 600]]);
  const transcript = world.Transcripts.find(t => t.ID === meeting.TranscriptID);
  const cues = world.TranscriptSegments.filter(s => s.TranscriptID === transcript.ID && s.TranscriptionRunID === transcript.ActiveTranscriptionRunID)
    .sort((a, b) => a.Sequence - b.Sequence);
  assert.ok(cues.length >= 8);
  assert.equal(cues.length, transcript.SegmentCount);
  assert.equal(transcript.__mj_CreatedAt, meeting.StartedAt);
  assert.equal(transcript.__mj_CreatedAt, playlist[0].Segment.StartedAt);
  const origin = resolveMjMeetTranscriptOrigin(transcript, meeting);
  const retry = cues.find(c => c.Text.toLowerCase().includes('backoff'));
  assert.equal(retry.SpeakerLabel, 'Marcus Hale');
  assert.deepEqual(ResolveTranscriptCueSeekTarget(playlist, retry.StartMs, origin),
    { PlaylistIndex: 1, OffsetSeconds: 5, CumulativeSeconds: 305 });
  assert.deepEqual(ResolveTranscriptCueSeekTarget(playlist, 330000, origin),
    { PlaylistIndex: 1, OffsetSeconds: 0, CumulativeSeconds: 300 });
  const chapters = recapFor(world, meeting).Chapters;
  assert.deepEqual(chapters.map(c => FormatMeetingElapsed(c.StartMs)), ['00:05', '06:05', '09:12']);
  assert.ok(chapters.every(c => c.Label && cues.some(cue => cue.StartMs === c.StartMs)));
  const highlights = DeriveMeetingRecapChapters(cues);
  assert.deepEqual(highlights.map(c => c.StartMs), [5000, 152000, 245000, 365000, 485000, 552000]);
  assert.equal(world.Files.find(f => f.ID === meeting.CaptionsFileID)?.ContentType, 'text/vtt');
  const full = BuildWebVttFromTranscriptCues(cues);
  assert.ok(full.startsWith('WEBVTT\n\n'));
  assert.equal(full.match(/ --> /g).length, cues.length);
  assert.match(full, /00:06:05\.000 --> 00:06:11\.000\n<v Marcus Hale>Retries &amp; backoff/);
  const [first, second] = playlist.map(entry => BuildWebVttForSegment(cues, entry, origin));
  assert.match(first, /<v Elena Vance>Which teams/);
  assert.doesNotMatch(first, /backoff/);
  assert.match(second, /00:00:05\.000 --> 00:00:11\.000\n<v Marcus Hale>Retries &amp; backoff/);
  assert.doesNotMatch(second, /Which teams/);
}

function valuesEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (left == null || right == null || typeof left !== typeof right) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((v, i) => valuesEqual(v, right[i]));
  }
  if (typeof left === 'object') {
    const keys = Object.keys(left);
    const other = Object.keys(right);
    return keys.length === other.length && keys.every(k => Object.hasOwn(right, k) && valuesEqual(left[k], right[k]));
  }
  return false;
}

// Compare worlds structurally without echoing raw DB values (e.g. Email, Name, Title, Body, Text) in error messages.
function assertWorldsMatch(actual, expected, stage) {
  assert.deepEqual(Object.keys(actual), Object.keys(expected), `Meet world table keys mismatch (${stage})`);
  for (const key of Object.keys(expected)) {
    const actualVal = actual[key];
    const expectedVal = expected[key];
    if (Array.isArray(expectedVal)) {
      assert.equal(Array.isArray(actualVal) ? actualVal.length : -1, expectedVal.length,
        `Meet world ${key} row count mismatch (${stage}): expected ${expectedVal.length}, got ${Array.isArray(actualVal) ? actualVal.length : 'non-array'}`);
      for (let i = 0; i < expectedVal.length; i++) {
        const expRow = expectedVal[i];
        const actRow = actualVal[i];
        const rowID = String(expRow?.ID ?? actRow?.ID ?? `#${i}`);
        assert.equal(actRow?.ID, expRow?.ID, `Meet world ${key}[${i}] ID mismatch (${stage})`);
        const fields = new Set([...Object.keys(expRow ?? {}), ...Object.keys(actRow ?? {})]);
        const changed = [...fields].filter(f => !valuesEqual(actRow?.[f], expRow?.[f]));
        if (changed.length > 0) {
          assert.fail(`Meet world mismatch (${stage}): ${key}[${rowID}] differed on field(s) [${changed.join(', ')}]`);
        }
      }
    } else if (!valuesEqual(actualVal, expectedVal)) {
      const fields = new Set([...Object.keys(expectedVal ?? {}), ...Object.keys(actualVal ?? {})]);
      const changed = [...fields].filter(f => !valuesEqual(actualVal?.[f], expectedVal?.[f]));
      assert.fail(`Meet world mismatch (${stage}): ${key} differed on field(s) [${changed.join(', ')}]`);
    }
  }
}

export async function runMjMeetWorldCheck(dbOverride = null) {
  const db = dbOverride ?? await openDatabase();
  const assertions = [];
  const run = { inserted: {} };
  const errors = [];
  try {
    const seed = await SeedMjMeetWorld(db, MJ_MEET_NOW, run);
    const world = await readMjMeetWorld(db);
    assertWorldsMatch(world, seed, 'after seed');
    await SeedMjMeetWorld(db, MJ_MEET_NOW, run);
    assertWorldsMatch(await readMjMeetWorld(db), world, 'after idempotent reseed');
    assertions.push('idempotent_seed');
    for (const [name, check] of Object.entries({
      timezone_parity: checkTimes, lifecycle_and_artifacts: checkCards, whiteboard_isolation: checkBoards,
      agent_behavior: checkBehavior, approved_follow_up: checkDecisions, replay_and_webvtt: checkReplay,
    })) {
      check(world);
      assertions.push(name);
    }
  } catch (error) {
    errors.push(error);
  }
  // An owned transaction rolls back on close, even when PostgreSQL has
  // aborted it. Overrides need explicit compensation after a failed seed.
  if (dbOverride || !errors.length) {
    try {
      await CleanupMjMeetWorld(db, run.inserted);
      if (!errors.length) {
        assertWorldsMatch(await readMjMeetWorld(db), run.before, 'after cleanup');
        assertions.push('cleanup');
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (!dbOverride) {
    try { await db.close(); } catch (error) { errors.push(error); }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Meet check and cleanup failed', { cause: errors[0] });
  return { check: 'mj-meet-world', platform: db.platform, passed: true, assertionsPassed: assertions.length, assertions };
}
