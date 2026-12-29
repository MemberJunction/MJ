// @world-module core-mj/mj-meet
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  BuildLegacyWhiteboardArtifactDescription, BuildWhiteboardArtifactAssociation,
  BuildWhiteboardArtifactDescription, MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
} from '../../LiveKitRoomCore/dist/index.js';

export const MJ_MEET_NOW = '2026-12-16T15:00:00.000Z';
const minute = 60_000;
const day = 1440 * minute;
// Shipped MJ metadata is reference-only. Never insert or clean up these rows.
const tasksEntityID = '64ad3c8d-0570-48af-af4c-d0a2b173fde1';
const sage = { ID: '3ab78346-897f-4238-aa6a-f10a131cc691', Name: 'Sage' };

// Name-based UUIDv5 in a namespace reserved for this fixture.
export function mjMeetUUID(key) {
  const namespace = Buffer.from('7932d0ecf39e408088f6dba9d974d03e', 'hex');
  const bytes = createHash('sha1').update(namespace).update(key).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x50;
  bytes[8] = (bytes[8] & 63) | 0x80;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
}

function person(Name, Title, domain = 'northstar-demo.example') {
  const [FirstName, LastName] = Name.split(' ');
  const Email = Name.toLowerCase().replace(' ', '.') + '@meet.' + domain;
  return { ID: mjMeetUUID(Email), Name, FirstName, LastName, Email, Title, Type: 'User', IsActive: true };
}

function buildTranscript(meeting, lines, recap) {
  const TranscriptID = meeting.TranscriptID;
  const TranscriptionRunID = mjMeetUUID(TranscriptID + '/run');
  const segments = lines.map(([start, speaker, Text], Sequence) => ({
    ID: mjMeetUUID(TranscriptID + '/' + Sequence), TranscriptID, TranscriptionRunID, Sequence,
    StartMs: start * 1000, EndMs: (start + 6) * 1000, SpeakerLabel: speaker.Name,
    SpeakerUserID: speaker.ID, Text, IsFinal: true,
  }));
  const transcript = {
    ID: TranscriptID, Title: meeting.Title, OwnerUserID: meeting.HostUserID, SourceKind: 'LiveKit',
    VisibilityScope: 'Participants', LanguageCode: 'en-US', Status: 'Ready', SegmentCount: segments.length,
    WordCount: segments.reduce((sum, s) => sum + s.Text.split(/\s+/).length, 0),
    DurationMs: Date.parse(meeting.EndedAt) - Date.parse(meeting.StartedAt),
    ActiveTranscriptionRunID: TranscriptionRunID, __mj_CreatedAt: meeting.StartedAt,
    // ITranscriptMetadata allows scalar provider values. The host supplies the
    // structured recap to replay from this fixture-specific JSON string.
    MetadataJSON: JSON.stringify({ sourceProvider: 'LiveKit', providerMetadata: { meetRecapJSON: JSON.stringify(recap) } }),
  };
  const run = {
    ID: TranscriptionRunID, TranscriptID, RunNumber: 1, Status: 'Completed', SegmentCount: segments.length,
    StartedAt: meeting.StartedAt, CompletedAt: meeting.EndedAt, DiarizationMethod: 'ProviderLabels',
  };
  return { transcript, run, segments };
}

function buildBoard(meeting, Name, labels, legacy = false) {
  const { ID, RoomName, HostUserID: UserID } = meeting;
  const ArtifactID = mjMeetUUID(Name);
  const artifact = {
    ID: ArtifactID, UserID, Name, TypeID: MJ_WHITEBOARD_ARTIFACT_TYPE_ID.toLowerCase(),
    Description: legacy ? BuildLegacyWhiteboardArtifactDescription(RoomName) : BuildWhiteboardArtifactDescription(RoomName, ID),
  };
  const elements = labels.map((text, i) => ({ id: mjMeetUUID(text), type: 'text', x: 80, y: 80 + 100 * i, text }));
  const version = {
    ID: mjMeetUUID(ArtifactID + '/1'), ArtifactID, UserID, VersionNumber: 1, ContentMode: 'Text',
    Content: JSON.stringify({ elements }),
    Configuration: legacy ? null : JSON.stringify(BuildWhiteboardArtifactAssociation(ID, RoomName)),
  };
  return { artifact, version };
}

function participants(meeting, ...people) {
  return people.map(([role, person], index) => {
    const agent = role === 'Agent';
    const guest = role === 'Guest';
    return {
      ID: mjMeetUUID(meeting.ID + '/' + (person.ID ?? person.Email)), MeetingID: meeting.ID,
      Role: role, UserID: guest || agent ? null : person.ID, AgentID: agent ? person.ID : null,
      ExternalName: guest ? person.Name : null, ExternalEmail: guest ? person.Email : null,
      InviteStatus: meeting.StartedAt || role === 'Host' ? 'Accepted' : 'Invited',
      JoinedAt: meeting.StartedAt ? new Date(Date.parse(meeting.StartedAt) + index * 1000).toISOString() : null,
      LeftAt: meeting.EndedAt,
    };
  });
}

function chat(meeting, sender, seconds, Body) {
  return {
    ID: mjMeetUUID(meeting.ID + '/chat/' + seconds), MeetingID: meeting.ID, SenderUserID: sender.ID,
    SenderIdentity: 'user_' + sender.ID, SenderDisplayName: sender.Name, Scope: 'Everyone', Body,
    SentAt: new Date(Date.parse(meeting.StartedAt) + seconds * 1000).toISOString(),
  };
}

function setting(meeting, key, Value) {
  const Setting = 'Meet/' + key + '/' + meeting.ID;
  return { ID: mjMeetUUID(Setting), UserID: meeting.HostUserID, Setting, Value };
}

export function buildMjMeetWorldSeed(now = MJ_MEET_NOW) {
  const epoch = new Date(now).getTime();
  const at = (offset) => new Date(epoch + offset).toISOString();
  const Users = [
    person('Elena Vance', 'Head of platform'),
    person('Marcus Hale', 'Principal architect'),
    person('Priya Raman', 'Product lead'),
    person('Theo Brandt', 'Program director', 'harborline-demo.example'),
    person('Ana Ruiz', 'Commercial lead'),
  ];
  const [elena, marcus, priya, theo, ana] = Users;
  const devon = { Name: 'Devon Cole', Email: 'devon.cole@partner-guest.example' };
  const storage = { ID: mjMeetUUID('storage'), Name: 'Northstar Labs demo media', IsActive: false,
    ServerDriverKey: 'MeetFixtureMedia', ClientDriverKey: 'MeetFixtureMedia' };
  const Files = ['roadmap-1.mp4', 'roadmap-2.mp4', 'roadmap.vtt'].map(Name => ({
    ID: mjMeetUUID(Name), Name, ProviderID: storage.ID, ProviderKey: 'meet/' + Name,
    ContentType: Name.endsWith('.vtt') ? 'text/vtt' : 'video/mp4', Status: 'Uploaded',
  }));
  const actionType = { ID: mjMeetUUID('action-type'), Name: 'Northstar Labs meeting action' };
  const proposalID = mjMeetUUID('approve-pilot');
  const task = {
    ID: mjMeetUUID('pilot-review'), Name: 'Review the export pilot architecture', UserID: elena.ID,
    TypeID: actionType.ID, Status: 'Pending', DueAt: at(2 * day),
    Description: 'Confirm retry limits with the platform team.\nProposed by Sage\nFrom meeting: Platform Roadmap Sync',
  };
  const meeting = (key, Title, Status, host, fields) => ({
    ID: mjMeetUUID(key), Title, Status, HostUserID: host.ID, RoomName: 'mj-meet-' + mjMeetUUID(key),
    Description: null, StartedAt: null, EndedAt: null, ScheduledStartAt: null, ScheduledEndAt: null,
    AccessPolicy: 'AuthenticatedOnly', WaitingRoomEnabled: false, JoinCode: null, AllowPhoneDialIn: false,
    DialInPhoneNumberID: null, DialInCode: null, RecordingPolicy: 'Off', ChatPolicy: 'Everyone',
    TranscriptID: null, CaptionsFileID: null, SourceEntityID: null, SourceRecordID: null, ...fields,
  });
  const live = meeting('review', 'Q4 Enterprise Architecture Review', 'Live', elena, {
    StartedAt: at(-12 * minute), RecordingPolicy: 'Allowed', SourceEntityID: tasksEntityID, SourceRecordID: task.ID,
    Description: 'Review the export pilot retry budget with Northstar Labs and our implementation partner.',
  });
  const summit = meeting('summit', 'Northstar Summit 2027 Kickoff', 'Scheduled', elena, {
    ScheduledStartAt: at(6 * day), ScheduledEndAt: at(6 * day + 60 * minute),
    Description: '1. Confirm the Harborline Events venue hold\n2. Assign breakout hosts\n3. Set the registration launch date',
    AccessPolicy: 'MagicLink', WaitingRoomEnabled: true, JoinCode: 'nsummit27',
    RecordingPolicy: 'Allowed',
  });
  const roadmap = meeting('roadmap', 'Platform Roadmap Sync', 'Ended', elena, {
    StartedAt: at(-day), EndedAt: at(-day + 11 * minute), RecordingPolicy: 'Allowed',
    TranscriptID: mjMeetUUID('roadmap-transcript'), CaptionsFileID: Files[2].ID,
  });
  const pricing = meeting('pricing', 'Quick Pricing & Packaging Huddle', 'Ended', priya, {
    StartedAt: at(-2 * day), EndedAt: at(-2 * day + 5 * minute), TranscriptID: mjMeetUUID('pricing-transcript'),
  });
  const vendor = meeting('vendor', 'Vendor Discovery Intro', 'Ended', ana, {
    StartedAt: at(-3 * day), EndedAt: at(-3 * day + 25 * minute), ChatPolicy: 'Disabled',
  });
  const cancelled = meeting('duplicate', 'Duplicate Dry Run', 'Cancelled', theo, {
    ScheduledStartAt: at(day), ScheduledEndAt: at(day + 30 * minute), JoinCode: 'dryrun27', AccessPolicy: 'MagicLink',
  });

  // Five minutes of video, a one-minute pause, then five minutes more.
  const RecordingSegments = [0, 6].map((start, i) => ({
    ID: mjMeetUUID('video/' + i), MeetingID: roadmap.ID, FileID: Files[i].ID,
    SegmentIndex: i + 1, EgressID: 'demo-' + Files[i].ID, RecordingMode: 'Composite', Status: 'Ready',
    StartedAt: at(-day + start * minute), EndedAt: at(-day + (start + 5) * minute),
    DurationSeconds: 300, FileSizeBytes: [42851700, 39215400][i], MimeType: 'video/mp4',
  }));
  const video = buildTranscript(roadmap, [
    [5, elena, 'Which teams need scheduled exports before the summit?'],
    [32, priya, 'Harborline Events needs a daily registration file for check-in.'],
    [95, marcus, 'We can reuse the nightly queue and isolate each export.'],
    [152, priya, 'Let us pilot with Harborline before opening enrollment.'],
    [245, elena, 'Agreed. One pilot partner keeps the support load manageable.'],
    [285, marcus, 'I will pause while we switch to the architecture board.'],
    [365, marcus, 'Retries & backoff need a hard limit of three attempts.'],
    [408, priya, 'Can the dashboard show when an export needs attention?'],
    [485, marcus, 'Yes, after the third attempt the run moves to manual review.'],
    [552, elena, 'I will review the pilot architecture with the platform team.'],
    [624, priya, 'I will bring the Harborline sample file to the next review.'],
  ], {
    ExecutiveSummary: 'Northstar Labs will pilot daily registration exports with Harborline Events before the summit.',
    Chapters: [
      { ID: 'scope', StartMs: 5000, Label: 'Pilot scope' },
      { ID: 'retry', StartMs: 365000, Label: 'Retry limits' },
      { ID: 'owners', StartMs: 552000, Label: 'Review owners' },
    ],
    Decisions: [
      { ID: 'pilot', Kind: 'decision', Title: 'Limit the pilot to Harborline Events.' },
      { ID: 'limit', Kind: 'decision', Title: 'Require manual review after three attempts.' },
      { ID: proposalID, Kind: 'task', Title: task.Name, EntityName: 'MJ: Tasks', RecordID: task.ID },
    ],
  });
  const notes = buildTranscript(pricing, [
    [10, priya, 'Should scheduled exports be an add-on for the pilot?'],
    [95, ana, 'Include them in the enterprise tier and track usage for a month.'],
    [210, priya, 'Agreed. We will revisit pricing after the first usage report.'],
  ], {
    Notes: 'Ana Ruiz will collect the first month of export usage.',
    Decisions: [{ ID: 'tier', Kind: 'decision', Title: 'Include scheduled exports in the enterprise tier.' }],
  });
  const boards = [
    buildBoard(roadmap, 'Export pilot flow', ['Registration queue', 'Daily export', 'Manual review']),
    buildBoard(roadmap, 'First draft of pilot scope', ['Harborline pilot', 'Summit rollout'], true),
    buildBoard(live, 'Architecture review', ['Retry budget', 'Failure alerts']),
  ];
  return {
    HostConfig: { TimeZone: 'America/Chicago', BaseUrl: 'https://northstar-demo.example' },
    Agent: { ...sage }, Users, FileStorageProviders: [storage],
    Files, TaskTypes: [actionType], Tasks: [task],
    Transcripts: [video.transcript, notes.transcript], TranscriptionRuns: [video.run, notes.run],
    TranscriptSegments: [...video.segments, ...notes.segments],
    Meetings: [live, summit, roadmap, pricing, vendor, cancelled],
    Participants: [
      ...participants(live, ['Host', elena], ['CoHost', marcus], ['Attendee', priya], ['Guest', devon], ['Agent', sage]),
      ...participants(summit, ['Host', elena], ['CoHost', theo], ['Guest', devon], ['Agent', sage]),
      ...participants(roadmap, ['Host', elena], ['Attendee', marcus], ['Attendee', priya], ['Agent', sage]),
      ...participants(pricing, ['Host', priya], ['Attendee', ana], ['Agent', sage]),
      ...participants(vendor, ['Host', ana], ['Guest', devon]),
      ...participants(cancelled, ['Host', theo], ['Attendee', elena]),
    ],
    ChatMessages: [
      chat(live, marcus, 45, 'The retry budget is on the board.'),
      chat(roadmap, priya, 48, 'Harborline needs the first export before doors open.'),
      chat(roadmap, elena, 580, 'I approved the architecture review follow-up.'),
    ],
    RecordingSegments, Artifacts: boards.map(b => b.artifact), ArtifactVersions: boards.map(b => b.version),
    UserSettings: [
      setting(live, 'ScheduledAgentBehavior', 'on_cue'),
      setting(summit, 'ScheduledAgentBehavior', 'silent_scribe'),
      setting(pricing, 'ScheduledAgentBehavior', 'co_host'),
      setting(roadmap, 'ProposalDecisions', JSON.stringify({ Approved: [proposalID], Dismissed: [] })),
    ],
  };
}

export const MJ_MEET_WORLD = buildMjMeetWorldSeed();

// Parent tables precede children. Only the transcript's active-run pointer is cyclic.
export const MJ_MEET_TABLES = Object.entries({
  Users: 'User',
  FileStorageProviders: 'FileStorageProvider', Files: 'File', TaskTypes: 'TaskType', Tasks: 'Task',
  Transcripts: 'Transcript', TranscriptionRuns: 'TranscriptionRun', TranscriptSegments: 'TranscriptSegment',
  Meetings: 'Meeting', Participants: 'MeetingParticipant', ChatMessages: 'MeetingChatMessage',
  RecordingSegments: 'MeetingRecordingSegment', Artifacts: 'Artifact', ArtifactVersions: 'ArtifactVersion',
  UserSettings: 'UserSetting',
});

export function countMjMeetWorldRecords(world = MJ_MEET_WORLD) {
  return MJ_MEET_TABLES.reduce((sum, [key]) => sum + world[key].length, 0);
}

function sqlFor(db) {
  const pg = db.platform === 'postgresql';
  if (!pg && db.platform !== 'sqlserver') throw new Error('Unsupported Meet fixture platform');
  const quote = name => pg ? '"' + name.replaceAll('"', '""') + '"' : '[' + name.replaceAll(']', ']]') + ']';
  const table = name => quote(db.coreSchema ?? '__mj') + '.' + quote(name);
  const param = index => (pg ? '$' : '@p') + (index + 1);
  const list = rows => rows.map((_, i) => param(i)).join(', ');
  return { quote, table, param, list };
}

// Project only fixture-owned columns. SQL Server returns upper-case GUIDs,
// PostgreSQL returns bigint as text and SQLite represents booleans as integers.
function normalize(row, template) {
  const result = {};
  for (const [field, value] of Object.entries(row)) {
    if (value == null) result[field] = null;
    else if (field.endsWith('At')) result[field] = new Date(value).toISOString();
    else if (field === 'Type') result[field] = value.trimEnd(); // User.Type is fixed-width CHAR(15).
    else if (field.endsWith('ID') && field !== 'EgressID') result[field] = value.toLowerCase();
    else if (typeof template[field] === 'boolean') result[field] = Boolean(value);
    else if (typeof template[field] === 'number') result[field] = Number(value);
    else result[field] = value;
  }
  return result;
}

export async function readMjMeetWorld(db) {
  const { quote, table, list } = sqlFor(db);
  const world = { HostConfig: { ...MJ_MEET_WORLD.HostConfig }, Agent: { ...sage } };
  for (const [key, name] of MJ_MEET_TABLES) {
    const templates = MJ_MEET_WORLD[key];
    const fields = Object.keys(templates[0]).map(quote).join(', ');
    const rows = await db.query(
      `SELECT ${fields} FROM ${table(name)} WHERE ${quote('ID')} IN (${list(templates)})`,
      templates.map(row => row.ID),
    );
    const byID = new Map(rows.map(row => [row.ID.toLowerCase(), row]));
    world[key] = templates.filter(t => byID.has(t.ID)).map(t => normalize(byID.get(t.ID), t));
  }
  return world;
}

async function setActiveRun(db, transcript, runID) {
  const { quote, table, param } = sqlFor(db);
  await db.query(
    `UPDATE ${table('Transcript')} SET ${quote('ActiveTranscriptionRunID')} = ${param(0)} WHERE ${quote('ID')} = ${param(1)}`,
    [runID, transcript.ID],
  );
}

const CONSTRAINT_ERROR_PATTERN = /UNIQUE constraint failed|PRIMARY KEY constraint failed|FOREIGN KEY constraint failed|CHECK constraint failed|NOT NULL constraint failed|duplicate key|violates (?:unique|foreign key|check|not-null) constraint|Violation of (?:PRIMARY|UNIQUE) KEY constraint/i;

function isDirectConstraintError(error) {
  if (!error || typeof error !== 'object') return false;
  const code = String(error.code ?? '');
  const number = Number(error.number ?? error.errcode ?? NaN);
  if (code.startsWith('23')) return true;
  if ([2627, 2601, 547, 515].includes(number)) return true;
  if (code === 'ERR_SQLITE_ERROR' && [19, 275, 531, 787, 1043, 1299, 1555, 1811, 2067, 2579, 2835, 3091].includes(number)) return true;
  return CONSTRAINT_ERROR_PATTERN.test(String(error.message ?? ''));
}

function isConstraintError(error) {
  const queue = [error];
  const seen = new Set();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    if (isDirectConstraintError(current)) return true;
    if (current.cause) queue.push(current.cause);
    if (current.originalError) queue.push(current.originalError);
    if (Array.isArray(current.precedingErrors)) queue.push(...current.precedingErrors);
    if (Array.isArray(current.errors)) queue.push(...current.errors);
  }
  return false;
}

// A check borrows existing rows read-only. Standalone seeding can still repair
// changed fixtures. Keep the same ledger through both idempotency passes.
export async function SeedMjMeetWorld(db, now = MJ_MEET_NOW, run = null) {
  const seed = buildMjMeetWorldSeed(now);
  const existing = await readMjMeetWorld(db);
  if (run) run.before ??= existing;
  const { quote, table, param, list } = sqlFor(db);
  for (const [key, name] of MJ_MEET_TABLES) {
    for (const row of seed[key]) {
      const previous = existing[key].find(r => r.ID === row.ID);
      if (previous && run) continue;
      const fields = Object.keys(row).filter(f => f !== 'ActiveTranscriptionRunID');
      if (!previous) {
        try {
          await db.query(
            `INSERT INTO ${table(name)} (${fields.map(quote).join(', ')}) VALUES (${list(fields)})`,
            fields.map(f => row[f]),
          );
          if (run) (run.inserted[key] ??= []).push(row);
        } catch (error) {
          // Record the row for compensation only when the write may have committed
          // (e.g. a post-insert transport drop); never delete a row another writer owns.
          if (run && !isConstraintError(error)) (run.inserted[key] ??= []).push(row);
          throw error;
        }
      } else {
        const changed = fields.filter(f => f !== 'ID' && previous[f] !== row[f]);
        if (!changed.length) continue;
        const assignments = changed.map((f, i) => quote(f) + ' = ' + param(i)).join(', ');
        await db.query(
          `UPDATE ${table(name)} SET ${assignments} WHERE ${quote('ID')} = ${param(changed.length)}`,
          [...changed.map(f => row[f]), row.ID],
        );
      }
    }
  }
  for (const transcript of seed.Transcripts) {
    const previous = existing.Transcripts.find(t => t.ID === transcript.ID);
    if (previous && run) continue;
    if (previous?.ActiveTranscriptionRunID !== transcript.ActiveTranscriptionRunID) {
      await setActiveRun(db, transcript, transcript.ActiveTranscriptionRunID);
    }
  }
  return seed;
}

export async function CleanupMjMeetWorld(db, owned = MJ_MEET_WORLD) {
  const { quote, table, list } = sqlFor(db);
  for (const transcript of owned.Transcripts ?? []) await setActiveRun(db, transcript, null);
  for (const [key, name] of MJ_MEET_TABLES.toReversed()) {
    if (!owned[key]?.length) continue;
    const ids = owned[key].map(row => row.ID);
    await db.query(`DELETE FROM ${table(name)} WHERE ${quote('ID')} IN (${list(ids)})`, ids);
  }
}

// Execute the same quoted statements and named parameters as the drivers. SQLite
// enforces keys and dependency order, including the two-way transcript/run link.
export function createInMemoryMjMeetDb(platform = 'sqlserver') {
  const coreSchema = '__mj';
  const { quote, table } = sqlFor({ platform, coreSchema });
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const memory = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: false });
  memory.exec("ATTACH DATABASE ':memory:' AS __mj");
  const links = {
    File: { ProviderID: 'FileStorageProvider' },
    Task: { TypeID: 'TaskType', UserID: 'User' },
    Transcript: { OwnerUserID: 'User', ActiveTranscriptionRunID: 'TranscriptionRun' },
    TranscriptionRun: { TranscriptID: 'Transcript' },
    TranscriptSegment: { TranscriptID: 'Transcript', TranscriptionRunID: 'TranscriptionRun', SpeakerUserID: 'User' },
    Meeting: { HostUserID: 'User', TranscriptID: 'Transcript', CaptionsFileID: 'File' },
    MeetingParticipant: { MeetingID: 'Meeting', UserID: 'User' },
    MeetingChatMessage: { MeetingID: 'Meeting', SenderUserID: 'User' },
    MeetingRecordingSegment: { MeetingID: 'Meeting', FileID: 'File' },
    Artifact: { UserID: 'User' },
    ArtifactVersion: { ArtifactID: 'Artifact', UserID: 'User' },
    UserSetting: { UserID: 'User' },
  };
  const constraints = {
    User: 'CONSTRAINT UQ_User_Email UNIQUE(Email COLLATE NOCASE)',
    Meeting: 'UNIQUE(RoomName), CHECK (NOT AllowPhoneDialIn AND DialInPhoneNumberID IS NULL AND DialInCode IS NULL)',
    MeetingParticipant: 'CHECK ((UserID IS NOT NULL) + (AgentID IS NOT NULL) + (ExternalName IS NOT NULL OR ExternalEmail IS NOT NULL) = 1)',
    MeetingRecordingSegment: 'UNIQUE(MeetingID, SegmentIndex), CHECK (SegmentIndex >= 1), UNIQUE(EgressID)',
    TranscriptSegment: 'UNIQUE(TranscriptionRunID, Sequence), CHECK (EndMs >= StartMs AND StartMs >= 0)',
    UserSetting: 'UNIQUE(UserID, Setting)',
  };
  for (const [key, name] of MJ_MEET_TABLES) {
    const columns = Object.keys(MJ_MEET_WORLD[key][0]).map(field => {
      const parent = links[name]?.[field];
      if (field === 'ID') return 'ID TEXT PRIMARY KEY NOT NULL';
      return quote(field) + (parent ? ' REFERENCES ' + quote(parent) + '(ID)' : '');
    });
    if (constraints[name]) columns.push(constraints[name]);
    memory.exec(`CREATE TABLE ${table(name)} (${columns.join(', ')})`);
  }
  return {
    platform, coreSchema,
    async query(sql, params = []) {
      const prefix = platform === 'postgresql' ? '$' : '@p';
      const bindings = Object.fromEntries(params.map((p, i) => [prefix + (i + 1), typeof p === 'boolean' ? Number(p) : p]));
      return memory.prepare(sql).all(bindings);
    },
    async close() { memory.close(); },
  };
}
