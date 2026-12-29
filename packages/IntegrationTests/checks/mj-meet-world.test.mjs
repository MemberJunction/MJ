import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as schemas from '../../MJCoreEntities/dist/generated/schemas/__mj.js';
import {
  FormatMeetingRange, FormatMeetingTimestamp, IsWhiteboardArtifactForMeeting,
  MapMeetAgentBehaviorToTurnSettings, ParseWhiteboardArtifactMeetingMarker,
  ResolveMeetAgentPresenceStatus,
} from '../../LiveKitRoomCore/dist/index.js';
import {
  BuildReplayPlaylist, BuildWebVttForSegment, IsPlayableReplaySegment, ResolveTranscriptCueSeekTarget,
} from '../../Angular/Generic/mj-livekit-room/dist/lib/replay/meeting-replay-utils.js';
import {
  buildMjMeetWorldSeed, CleanupMjMeetWorld, countMjMeetWorldRecords, createInMemoryMjMeetDb,
  MJ_MEET_NOW, MJ_MEET_TABLES, MJ_MEET_WORLD, mjMeetUUID, readMjMeetWorld, SeedMjMeetWorld,
} from '../world/mj-meet-world.mjs';
import { WEB_STUDIO_WORLD } from '../world/web-studio-seed.mjs';
import { recapFor, resolveMjMeetCard, resolveMjMeetTranscriptOrigin, runMjMeetWorldCheck } from './mj-meet-world.check.mjs';

const world = MJ_MEET_WORLD;
const [live, summit, roadmap, pricing, vendor, cancelled] = world.Meetings;
// Simulate the meeting client's resolved response, independently of storage rows.
const resolvedVideo = world.RecordingSegments.map(segment => ({
  ...segment, MediaUrl: 'https://meet.northstar-demo.example/replay/' + segment.ID,
}));

describe('MJ Meet 2.0 fixture', () => {
  it('uses only the synthetic roster and reserved domains without phone numbers', () => {
    const serialized = JSON.stringify(world);
    assert.doesNotMatch(serialized, /\d{3}-\d{2}-\d{4}|\d{3}[- ]\d{3}[- ]\d{4}|\+\d{7,15}/);
    assert.doesNotMatch(serialized, /\b(?:sk[-]|AK[I]A|Bearer\s|password|private.key|access.token)/i);
    assert.doesNotMatch(serialized, /\b(?:blue\s*cyp|cimat|soundpo|amit)\w*/i);
    assert.deepEqual(world.Users.map(u => u.Name), ['Elena Vance', 'Marcus Hale', 'Priya Raman', 'Theo Brandt', 'Ana Ruiz']);
    assert.equal(world.Agent.Name, 'Sage');
    const guests = world.Participants.filter(p => p.Role === 'Guest');
    assert.ok(guests.every(p => p.ExternalName === 'Devon Cole' && p.ExternalEmail === 'devon.cole@partner-guest.example'));
    for (const [, domain] of serialized.matchAll(/(?:@|https?:\/\/)([\w.-]+)/gi)) {
      assert.ok(['northstar-demo.example', 'meet.northstar-demo.example', 'meet.harborline-demo.example', 'partner-guest.example'].includes(domain));
    }
    assert.ok(world.Users.every(u => /@meet\.(northstar|harborline)-demo\.example$/.test(u.Email)));
    assert.ok(!('PhoneNumbers' in world) && !('BridgeProviders' in world));
  });

  it('builds 70 distinct, stable UUIDs and shifts timestamps independently of identity', () => {
    const rows = seed => MJ_MEET_TABLES.flatMap(([key]) => seed[key]);
    const ids = rows(world).map(row => row.ID);
    assert.equal(countMjMeetWorldRecords(), 70);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every(id => /^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)));
    assert.deepEqual(buildMjMeetWorldSeed(new Date(MJ_MEET_NOW)), world);
    const later = buildMjMeetWorldSeed(Date.parse(MJ_MEET_NOW) + 3600000);
    assert.deepEqual(rows(later).map(row => row.ID), ids);
    assert.equal(Date.parse(later.Meetings[1].ScheduledStartAt) - Date.parse(summit.ScheduledStartAt), 3600000);
  });

  it('validates every projected column and value against the generated MJ schemas', () => {
    for (const [key, table] of MJ_MEET_TABLES) {
      const projection = schemas['MJ' + table + 'Schema'].partial().strict();
      for (const row of world[key]) {
        const entity = { ...row };
        for (const [field, value] of Object.entries(row)) {
          if (value && field.endsWith('At')) entity[field] = new Date(value);
        }
        projection.parse(entity);
      }
    }
  });

  it('links the live room to the approved task and models five distinct, present participants', () => {
    assert.equal(live.Title, 'Q4 Enterprise Architecture Review');
    assert.equal(live.Status, 'Live');
    assert.ok(live.SourceEntityID && live.SourceRecordID === world.Tasks[0].ID);
    const people = world.Participants.filter(p => p.MeetingID === live.ID);
    assert.deepEqual(people.map(p => p.Role), ['Host', 'CoHost', 'Attendee', 'Guest', 'Agent']);
    assert.deepEqual(people.slice(0, 3).map(p => p.UserID), world.Users.slice(0, 3).map(u => u.ID));
    assert.equal(people[3].ExternalName, 'Devon Cole');
    assert.equal(people[4].AgentID, world.Agent.ID);
    assert.ok(people.every(p => p.JoinedAt <= MJ_MEET_NOW && !p.LeftAt && p.InviteStatus === 'Accepted'));
  });

  it('schedules the summit with an agenda, guest invitation and waiting room without dial-in', () => {
    assert.equal(summit.Title, 'Northstar Summit 2027 Kickoff');
    assert.ok(summit.ScheduledStartAt > MJ_MEET_NOW && summit.ScheduledEndAt > summit.ScheduledStartAt);
    assert.equal(summit.Description.split('\n').length, 3);
    assert.equal(summit.AccessPolicy, 'MagicLink');
    assert.equal(summit.RecordingPolicy, 'Allowed');
    assert.ok(summit.WaitingRoomEnabled && summit.JoinCode);
    assert.equal(summit.AllowPhoneDialIn, false);
    assert.equal(summit.DialInPhoneNumberID, null);
    assert.equal(summit.DialInCode, null);
    assert.ok(world.Participants.some(p => p.MeetingID === summit.ID && p.Role === 'Guest' && p.InviteStatus === 'Invited'));
    const { card } = resolveMjMeetCard(world, summit);
    assert.equal(card.ScheduleLabel, 'Dec 22, 9:00 AM – 10:00 AM');
    assert.equal(card.DialInTelUri, null);
  });

  it('handles midnight and summer time in the display zone', () => {
    const start = '2026-07-10T04:30:00Z';
    const end = '2026-07-10T05:30:00Z';
    assert.equal(FormatMeetingTimestamp(start, { TimeZone: 'UTC' }), 'Jul 10, 4:30 AM');
    assert.equal(FormatMeetingRange(start, end, 'America/Chicago'), 'Jul 9, 11:30 PM – Jul 10, 12:30 AM');
    assert.equal(FormatMeetingRange(start, end, 'America/New_York'), 'Jul 10, 12:30 AM – 1:30 AM');
  });

  it('offers replay only with resolved media and suppresses all cancelled actions', () => {
    assert.deepEqual(world.Meetings.map(m => m.Status), ['Live', 'Scheduled', 'Ended', 'Ended', 'Ended', 'Cancelled']);
    const resolved = { ...world, RecordingSegments: resolvedVideo };
    const cards = world.Meetings.map(m => resolveMjMeetCard(resolved, m).card);
    assert.deepEqual(cards.map(c => c.ArtifactBadgeLabel), [null, null, 'Video + Recap', 'Notes only', 'No recording', null]);
    assert.deepEqual(cards.filter(c => c.CanOpenReplay).map(c => c.Title), ['Platform Roadmap Sync']);
    assert.deepEqual(cards.filter(c => c.CanOpenRecap).map(c => c.MeetingID), [roadmap.ID, pricing.ID]);
    assert.equal(pricing.Title, 'Quick Pricing & Packaging Huddle');
    assert.ok(pricing.TranscriptID && !vendor.TranscriptID);
    assert.equal(vendor.Title, 'Vendor Discovery Intro');
    assert.ok([pricing, vendor].every(m => m.RecordingPolicy === 'Off'));
    assert.ok(world.RecordingSegments.every(s => s.MeetingID === roadmap.ID && s.RecordingMode === 'Composite'));
    assert.ok(!world.ChatMessages.some(c => c.MeetingID === vendor.ID));
    assert.equal(cancelled.Title, 'Duplicate Dry Run');
    assert.ok(cancelled.JoinCode && cancelled.ScheduledStartAt);
    assert.equal(cards[5].StatusBadgeLabel, 'Cancelled');
    assert.deepEqual([cards[5].CanJoin, cards[5].CanCopyGuestLink, cards[5].CanDownloadIcs], [false, false, false]);
  });

  it('does not derive playback URLs from uploaded files on an inactive provider', () => {
    assert.equal(world.FileStorageProviders[0].IsActive, false);
    assert.ok(world.Files.every(f => f.Status === 'Uploaded' && f.ProviderKey));
    const { card } = resolveMjMeetCard(world, roadmap);
    assert.equal(card.CanOpenReplay, false);
    assert.equal(card.ArtifactBadgeLabel, 'Notes only');
    assert.equal(card.PrimaryActionLabel, 'View Recap');
  });

  for (const [scenario, overrides, kind, label, playable] of [
    ['audio only', { RecordingMode: 'AudioOnly', MimeType: 'audio/mp4' }, 'audio_recap', 'Audio + Recap', true],
    ['audio only without MIME', { RecordingMode: 'AudioOnly', MimeType: null }, 'audio_recap', 'Audio + Recap', true],
    ['processing', { Status: 'Processing', MediaUrl: null }, 'processing', 'Processing', false],
    ['per-track archive', { RecordingMode: 'PerTrack', MimeType: 'application/zip' }, 'no_recording', 'No recording', false],
    ['per-track without MIME', { RecordingMode: 'PerTrack', MimeType: null }, 'no_recording', 'No recording', false],
    ['unresolved ready file', { MediaUrl: null }, 'no_recording', 'No recording', false],
    ['failed recording', { Status: 'Failed' }, 'no_recording', 'No recording', false],
  ]) {
    it('classifies ' + scenario + ' consistently across readiness, card and player', () => {
      // Vendor has no other artifacts that could independently earn a recap.
      const segment = { ...resolvedVideo[0], MeetingID: vendor.ID, ...overrides };
      const { readiness, card } = resolveMjMeetCard({ ...world, RecordingSegments: [segment] }, vendor);
      assert.equal(IsPlayableReplaySegment(segment), playable);
      assert.equal(readiness.Kind, kind);
      assert.equal(card.ArtifactBadgeLabel, label);
      assert.equal(card.CanOpenReplay, playable);
    });
  }

  it('prioritizes playable segments over processing and counts only resolved video', () => {
    const audio = { ...resolvedVideo[0], RecordingMode: 'AudioOnly', MimeType: 'audio/mp4' };
    const video = resolvedVideo[1];
    for (const [second, badge] of [
      [{ ...video, Status: 'Processing' }, 'Audio + Recap'],
      [{ ...video, MediaUrl: null }, 'Audio + Recap'],
      [video, 'Video + Recap'],
    ]) {
      const { card } = resolveMjMeetCard({ ...world, RecordingSegments: [audio, second] }, roadmap);
      assert.equal(card.ArtifactBadgeLabel, badge);
      assert.equal(card.CanOpenReplay, true);
    }
  });

  it('offers a notes-only recap and rejects a mismatched transcript metadata shape', () => {
    const { card } = resolveMjMeetCard(world, pricing);
    assert.equal(card.ArtifactBadgeLabel, 'Notes only');
    assert.equal(card.CanOpenReplay, false);
    assert.equal(card.CanOpenRecap, true);
    const transcript = world.Transcripts.find(t => t.ID === pricing.TranscriptID);
    const metadata = JSON.parse(transcript.MetadataJSON);
    assert.equal(metadata.sourceProvider, 'LiveKit');
    assert.match(JSON.parse(metadata.providerMetadata.meetRecapJSON).Notes, /Ana Ruiz/);
    const malformed = { ...transcript, MetadataJSON: metadata.providerMetadata.meetRecapJSON };
    assert.throws(() => resolveMjMeetCard({ ...world, Transcripts: [malformed] }, pricing), /providerMetadata\.meetRecapJSON/);
  });

  it('prefers the marked meeting even when a room name is reused and matches legacy names exactly', () => {
    const [direct, legacy, other] = world.Artifacts;
    assert.equal(ParseWhiteboardArtifactMeetingMarker(direct.Description), roadmap.ID);
    assert.equal(IsWhiteboardArtifactForMeeting(direct.Description, roadmap.ID, 'renamed'), true);
    assert.equal(IsWhiteboardArtifactForMeeting(other.Description, roadmap.ID, live.RoomName), false);
    assert.equal(ParseWhiteboardArtifactMeetingMarker(legacy.Description), null);
    assert.equal(IsWhiteboardArtifactForMeeting(legacy.Description, roadmap.ID, roadmap.RoomName), true);
    assert.equal(IsWhiteboardArtifactForMeeting(legacy.Description, roadmap.ID, roadmap.RoomName.slice(0, -1)), false);
  });

  it('aligns transcript seeks and local captions across the pause', () => {
    const playlist = BuildReplayPlaylist(resolvedVideo.filter(IsPlayableReplaySegment));
    const transcript = world.Transcripts.find(t => t.ID === roadmap.TranscriptID);
    assert.equal(transcript.__mj_CreatedAt, roadmap.StartedAt);
    const origin = resolveMjMeetTranscriptOrigin(transcript, roadmap);
    const cues = world.TranscriptSegments.filter(s => s.TranscriptID === roadmap.TranscriptID);
    for (const cue of cues) {
      const target = ResolveTranscriptCueSeekTarget(playlist, cue.StartMs, origin);
      const seconds = cue.StartMs / 1000;
      const resumed = seconds >= 360;
      assert.equal(target.PlaylistIndex, resumed ? 1 : 0);
      assert.equal(target.OffsetSeconds, resumed ? seconds - 360 : seconds);
      assert.equal(target.CumulativeSeconds, resumed ? seconds - 60 : seconds);
    }
    const resumed = BuildWebVttForSegment(cues, playlist[1], origin);
    assert.match(resumed, /00:00:05\.000 --> 00:00:11\.000/);
    assert.match(resumed, /Retries &amp; backoff/);
    assert.doesNotMatch(resumed, /pause while/);
  });

  it('anchors seeks and WebVTT to transcript creation, falling back to meeting start only when absent', () => {
    const playlist = BuildReplayPlaylist(resolvedVideo.filter(IsPlayableReplaySegment));
    const retry = world.TranscriptSegments.find(s => s.Text.includes('backoff'));
    const late = new Date(Date.parse(roadmap.StartedAt) + 10_000).toISOString();
    for (const [created, offset, timing] of [
      [late, 15, '00:00:15.000 --> 00:00:21.000'],
      [null, 5, '00:00:05.000 --> 00:00:11.000'],
    ]) {
      const origin = resolveMjMeetTranscriptOrigin({ __mj_CreatedAt: created }, roadmap);
      assert.deepEqual(ResolveTranscriptCueSeekTarget(playlist, retry.StartMs, origin),
        { PlaylistIndex: 1, OffsetSeconds: offset, CumulativeSeconds: 300 + offset });
      assert.ok(BuildWebVttForSegment([retry], playlist[1], origin).includes(timing));
    }
  });
});

for (const platform of ['sqlserver', 'postgresql']) {
  describe(platform + ' in-memory Meet integration', () => {
    function database(t) {
      const db = createInMemoryMjMeetDb(platform);
      t.after(() => db.close());
      return db;
    }

    it('runs the full check with dialect-specific quoted names and parameters', async t => {
      const db = database(t);
      const query = db.query;
      const inserts = [];
      db.query = async (sql, params) => {
        if (sql.startsWith('INSERT INTO')) inserts.push(sql);
        return query(sql, params);
      };
      const result = await runMjMeetWorldCheck(db);
      assert.ok(result.passed);
      assert.equal(result.platform, platform);
      assert.equal(result.assertionsPassed, 8);
      assert.equal(inserts.length, countMjMeetWorldRecords());
      const expected = platform === 'postgresql' ? /^INSERT INTO "__mj"\."\w+".*VALUES \(\$1, \$2/ : /^INSERT INTO \[__mj\]\.\[\w+\].*VALUES \(@p1, @p2/;
      assert.ok(inserts.every(sql => expected.test(sql)));
      assert.equal(countMjMeetWorldRecords(await readMjMeetWorld(db)), 0);
    });

    it('round-trips host settings, approved actions and task references', async t => {
      const db = database(t);
      await SeedMjMeetWorld(db);
      const saved = await readMjMeetWorld(db);
      for (const [meeting, mode] of [[live, 'on_cue'], [summit, 'silent_scribe'], [pricing, 'co_host']]) {
        const setting = saved.UserSettings.find(s => s.Setting === 'Meet/ScheduledAgentBehavior/' + meeting.ID);
        assert.equal(setting.UserID, meeting.HostUserID);
        assert.equal(setting.Value, mode);
        assert.equal(MapMeetAgentBehaviorToTurnSettings(setting.Value).MuteVoiceOutput, meeting === summit);
        assert.equal(ResolveMeetAgentPresenceStatus(mode, true, null), 'Voice muted');
      }
      const decisions = saved.UserSettings.find(s => s.Setting === 'Meet/ProposalDecisions/' + roadmap.ID);
      const { Approved } = JSON.parse(decisions.Value);
      const recap = recapFor(saved, roadmap);
      const action = recap.Decisions.find(d => Approved.includes(d.ID));
      assert.equal(action.RecordID, saved.Tasks[0].ID);
      assert.equal(action.Title, saved.Tasks[0].Name);
    });

    it('normalizes fixed-width text, dates, GUID casing and bigint driver results', async t => {
      const db = database(t);
      await SeedMjMeetWorld(db);
      const query = db.query;
      db.query = async (sql, params) => {
        const rows = await query(sql, params);
        for (const row of rows) {
          if (row.Type) row.Type = row.Type.padEnd(15);
          if (row.StartedAt) row.StartedAt = new Date(row.StartedAt);
          if (row.__mj_CreatedAt) row.__mj_CreatedAt = new Date(row.__mj_CreatedAt);
          if (platform === 'sqlserver') row.ID = row.ID.toUpperCase();
          if (platform === 'postgresql' && row.FileSizeBytes) row.FileSizeBytes = String(row.FileSizeBytes);
        }
        return rows;
      };
      assert.deepEqual(await readMjMeetWorld(db), world);
    });

    it('repairs changed rows and cleans twice without removing unrelated records', async t => {
      const db = database(t);
      const pg = platform === 'postgresql';
      const users = pg ? '"__mj"."User"' : '[__mj].[User]';
      const unrelated = mjMeetUUID('unrelated');
      const id = pg ? '"ID"' : '[ID]';
      await db.query('INSERT INTO ' + users + ' (' + id + ') VALUES (' + (pg ? '$1' : '@p1') + ')', [unrelated]);
      await SeedMjMeetWorld(db, Date.parse(MJ_MEET_NOW) - 60000);
      await SeedMjMeetWorld(db, MJ_MEET_NOW);
      assert.deepEqual(await readMjMeetWorld(db), world);
      await CleanupMjMeetWorld(db);
      await CleanupMjMeetWorld(db);
      assert.equal(countMjMeetWorldRecords(await readMjMeetWorld(db)), 0);
      assert.deepEqual((await db.query('SELECT ' + id + ' FROM ' + users)).map(r => r.ID), [unrelated]);
    });

    it('seeds and cleans alongside the Web Studio owner with UQ_User_Email enforced', async t => {
      const db = database(t);
      const owner = { ...WEB_STUDIO_WORLD.owner, Type: 'Owner', IsActive: true };
      assert.ok(world.Users.every(u => u.Email.toLowerCase() !== owner.Email.toLowerCase()));
      const pg = platform === 'postgresql';
      const users = pg ? '"__mj"."User"' : '[__mj].[User]';
      const fields = Object.keys(owner).map(name => pg ? '"' + name + '"' : '[' + name + ']');
      const params = fields.map((_, i) => (pg ? '$' : '@p') + (i + 1));
      const insert = 'INSERT INTO ' + users + ' (' + fields.join(', ') + ') VALUES (' + params.join(', ') + ')';
      await db.query(insert, Object.values(owner));
      await assert.rejects(db.query(insert, Object.values({ ...owner, ID: mjMeetUUID('duplicate-owner') })),
        /UNIQUE constraint failed: User.Email/);
      const before = await db.query('SELECT * FROM ' + users);
      await SeedMjMeetWorld(db);
      assert.deepEqual((await readMjMeetWorld(db)).Users, world.Users);
      await CleanupMjMeetWorld(db);
      assert.deepEqual(await db.query('SELECT * FROM ' + users), before);
    });

    it('borrows an existing Meet world without writing to it on success', async t => {
      const db = database(t);
      await SeedMjMeetWorld(db);
      const query = db.query;
      db.query = async (sql, params) => {
        assert.match(sql, /^SELECT /);
        return query(sql, params);
      };
      assert.ok((await runMjMeetWorldCheck(db)).passed);
      assert.deepEqual(await readMjMeetWorld(db), world);
    });

    it('does no cleanup writes when the initial SELECT fails on a populated database', async t => {
      const db = database(t);
      await SeedMjMeetWorld(db);
      const query = db.query;
      const calls = [];
      db.query = async (sql, params) => {
        calls.push(sql);
        if (calls.length === 1) throw new Error('Initial read failed');
        return query(sql, params);
      };
      await assert.rejects(runMjMeetWorldCheck(db), /Initial read failed/);
      assert.equal(calls.length, 1);
      assert.match(calls[0], /^SELECT /);
      assert.deepEqual(await readMjMeetWorld(db), world);
    });

    it('removes only new inserts and preserves earlier timestamps and active runs', async t => {
      const db = database(t);
      await SeedMjMeetWorld(db, Date.parse(MJ_MEET_NOW) - 60_000);
      await CleanupMjMeetWorld(db, { ArtifactVersions: world.ArtifactVersions });
      const before = await readMjMeetWorld(db);
      const query = db.query;
      let inserts = 0;
      db.query = async (sql, params) => {
        if (sql.startsWith('INSERT INTO') && sql.includes('ArtifactVersion') && ++inserts === 2) {
          throw new Error('Second version failed');
        }
        return query(sql, params);
      };
      await assert.rejects(runMjMeetWorldCheck(db), /Second version failed/);
      assert.equal(inserts, 2);
      assert.deepEqual(await readMjMeetWorld(db), before);
    });

    it('preserves the primary error when compensation also fails', async t => {
      const db = database(t);
      const query = db.query;
      const primary = new Error('Interrupted file save');
      const cleanup = new Error('Deletion failed');
      db.query = async (sql, params) => {
        if (sql.startsWith('INSERT INTO') && sql.includes('FileStorageProvider')) throw primary;
        if (sql.startsWith('DELETE FROM')) throw cleanup;
        return query(sql, params);
      };
      await assert.rejects(runMjMeetWorldCheck(db), error => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.cause, primary);
        assert.deepEqual(error.errors, [primary, cleanup]);
        return true;
      });
    });

    it('removes partial inserts if the seed fails mid-run', async t => {
      const db = database(t);
      const query = db.query;
      db.query = async (sql, params) => {
        if (sql.startsWith('INSERT INTO') && sql.includes('ArtifactVersion')) throw new Error('Interrupted board save');
        return query(sql, params);
      };
      await assert.rejects(runMjMeetWorldCheck(db), /Interrupted board save/);
      assert.equal(countMjMeetWorldRecords(await readMjMeetWorld(db)), 0);
    });

    it('cleans up a committed row when INSERT succeeds on DB but throws on response', async t => {
      const db = database(t);
      const query = db.query;
      let threw = false;
      db.query = async (sql, params) => {
        const rows = await query(sql, params);
        if (!threw && sql.startsWith('INSERT INTO') && sql.includes('ArtifactVersion')) {
          threw = true;
          throw new Error('Post-insert transport drop');
        }
        return rows;
      };
      await assert.rejects(runMjMeetWorldCheck(db), /Post-insert transport drop/);
      assert.equal(threw, true);
      assert.equal(countMjMeetWorldRecords(await readMjMeetWorld(db)), 0);
    });

    it('never deletes a row inserted concurrently before INSERT collides on primary key (including wrapped errors)', async t => {
      for (const wrapped of [false, true]) {
        const db = database(t);
        const query = db.query;
        let userInserts = 0;
        let collided = false;
        db.query = async (sql, params) => {
          if (sql.startsWith('INSERT INTO') && /\.(?:\[User\]|"User") /.test(sql) && ++userInserts === 2 && !collided) {
            collided = true;
            // Simulate a concurrent writer committing Users[1] with a different Email between readMjMeetWorld and INSERT.
            const foreign = params.slice();
            foreign[4] = 'concurrent-writer@meet.northstar-demo.example';
            await query(sql, foreign);
            if (wrapped) {
              try {
                return await query(sql, params);
              } catch (cause) {
                throw new Error('Query failed', { cause });
              }
            }
          }
          return query(sql, params);
        };
        await assert.rejects(runMjMeetWorldCheck(db), wrapped ? /Query failed/ : /UNIQUE constraint failed/);
        assert.equal(collided, true);
        const surviving = await readMjMeetWorld(db);
        assert.equal(surviving.Users.length, 1, `concurrently committed User row must survive (wrapped=${wrapped})`);
        assert.equal(surviving.Users[0].ID, world.Users[1].ID);
      }
    });

    it('redacts raw DB field values (such as Email) when a borrowed Meet row mismatches the seed', async t => {
      const db = database(t);
      await SeedMjMeetWorld(db);
      const pg = platform === 'postgresql';
      const sentinel = 'sensitive-leak-probe@example.invalid';
      await db.query(
        `UPDATE ${pg ? '"__mj"."User"' : '[__mj].[User]'} SET ${pg ? '"Email" = $1' : '[Email] = @p1'} WHERE ${pg ? '"ID" = $2' : '[ID] = @p2'}`,
        [sentinel, world.Users[0].ID],
      );
      await assert.rejects(runMjMeetWorldCheck(db), error => {
        assert.match(error.message, /Users\[.*\] differed on field\(s\) \[Email\]/);
        assert.equal(error.message.includes(sentinel), false, 'assertion error must not echo raw DB email');
        assert.equal(error.message.includes(world.Users[0].Email), false, 'assertion error must not echo fixture email');
        return true;
      });
    });
  });
}
