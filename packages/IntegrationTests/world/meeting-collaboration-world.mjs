// @world-module core-mj/meeting-collaboration
/**
 * Multi-entity domain world fixture for persistent meeting chat (Everyone/DM/replies/files/reactions),
 * strict DM RLS boundary enforcement, ChatPolicy transitions, server BaseSpeechToText captions + WebVTT
 * sidecar (D6, D9), FIFO raise-hand queues, and chunk-free whiteboard snapshots.
 */
export const MEETING_COLLABORATION_WORLD = {
  Companies: [
    { ID: '61111111-1111-4111-8111-666666660001', Name: 'Helios BioLabs' },
    { ID: '61111111-1111-4111-8111-666666660002', Name: 'Kestrel Financial Partners' },
  ],
  Users: [
    {
      Key: 'host',
      Name: 'Diana Reyes (Host)',
      Email: 'diana.reyes@helios-collab.test',
      Role: 'Host',
    },
    {
      Key: 'alice',
      Name: 'Alice Patel (Participant)',
      Email: 'alice.patel@helios-collab.test',
      Role: 'Attendee',
    },
    {
      Key: 'bob',
      Name: 'Bob Chen (Participant)',
      Email: 'bob.chen@helios-collab.test',
      Role: 'Attendee',
    },
    {
      Key: 'eve',
      Name: 'Eve Mallory (Outsider)',
      Email: 'eve.mallory@kestrel-outsider.test',
      Role: 'Outsider',
    },
  ],
  Meetings: [
    {
      Key: 'primary',
      Title: 'Q4 Clinical Roadmap & Architecture Review',
      InitialChatPolicy: 'Everyone',
    },
    {
      Key: 'restricted',
      Title: 'Executive Incident Briefing',
      InitialChatPolicy: 'HostOnly',
    },
  ],
  ChatMessages: [
    { Key: 'pub-1', SenderKey: 'host', Scope: 'Everyone', Body: 'Welcome everyone to Q4 review.' },
    { Key: 'pub-2', SenderKey: 'alice', Scope: 'Everyone', Body: 'Attached the telemetry benchmark deck.', ReplyToKey: 'pub-1' },
    { Key: 'dm-1', SenderKey: 'alice', RecipientKey: 'bob', Scope: 'DM', Body: 'Confidential DM: review vendor pricing before Q&A.' },
    { Key: 'dm-2', SenderKey: 'bob', RecipientKey: 'alice', Scope: 'DM', Body: 'Copy that, looks good internally.', ReplyToKey: 'dm-1' },
  ],
  Attachments: [
    { Key: 'att-deck', FileName: 'q4-telemetry-deck.pdf', MimeType: 'application/pdf', SizeBytes: 421_880 },
    { Key: 'att-webvtt', FileName: 'q4-clinical-roadmap.vtt', MimeType: 'text/vtt', SizeBytes: 1_024 },
  ],
  Reactions: [
    { Emoji: '👍', UserKey: 'bob' },
    { Emoji: '🎉', UserKey: 'host' },
  ],
  CaptionSegments: [
    { SpeakerKey: 'host', Text: 'Let us begin the Q4 clinical roadmap review.', StartTimeMs: 500, EndTimeMs: 3200, IsFinal: true },
    { SpeakerKey: 'alice', Text: 'Latencies dropped thirty percent after streaming migration.', StartTimeMs: 3600, EndTimeMs: 7400, IsFinal: true },
    { SpeakerKey: 'bob', Text: 'Confirming zero chunk drops on large whiteboard diagrams.', StartTimeMs: 7800, EndTimeMs: 11200, IsFinal: true },
    { SpeakerKey: 'host', Text: 'Saving board state to MemberJunction Artifacts now.', StartTimeMs: 11600, EndTimeMs: 14900, IsFinal: true },
  ],
  WhiteboardShapes: [
    { id: 'wb-node-1', type: 'rect', label: 'Client (mj.whiteboard TextStream)', x: 80, y: 60 },
    { id: 'wb-node-2', type: 'rect', label: 'LiveKit Room Server (SFU)', x: 340, y: 60 },
    { id: 'wb-node-3', type: 'rect', label: 'MJ: Artifacts / Versions', x: 620, y: 60 },
    { id: 'wb-edge-1', type: 'arrow', from: 'wb-node-1', to: 'wb-node-2' },
    { id: 'wb-edge-2', type: 'arrow', from: 'wb-node-2', to: 'wb-node-3' },
  ],
};

export function countMeetingCollaborationWorldRecords() {
  return (
    MEETING_COLLABORATION_WORLD.Companies.length +
    MEETING_COLLABORATION_WORLD.Users.length +
    MEETING_COLLABORATION_WORLD.Meetings.length +
    MEETING_COLLABORATION_WORLD.ChatMessages.length +
    MEETING_COLLABORATION_WORLD.Attachments.length +
    MEETING_COLLABORATION_WORLD.Reactions.length +
    MEETING_COLLABORATION_WORLD.CaptionSegments.length +
    MEETING_COLLABORATION_WORLD.WhiteboardShapes.length
  );
}

const READ_RLS_FILTER_ID = '9AAB6BFE-4D01-4341-A3FD-064229FB3877';
const WRITE_RLS_FILTER_ID = '159F99E0-4078-4BB9-829D-6B6352993D80';

const SHIPPED_RLS_FILTERS = [
  {
    ID: READ_RLS_FILTER_ID,
    FilterText:
      "(([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = '{{UserID}}') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = '{{UserID}}')) AND ([Scope] = N'Everyone' OR ([Scope] = N'DM' AND ([SenderUserID] = '{{UserID}}' OR [RecipientUserID] = '{{UserID}}'))))",
    PlatformVariants: JSON.stringify({
      FilterText: {
        postgresql:
          '(("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = \'{{UserID}}\') OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = \'{{UserID}}\')) AND ("Scope" = \'Everyone\' OR ("Scope" = \'DM\' AND ("SenderUserID" = \'{{UserID}}\' OR "RecipientUserID" = \'{{UserID}}\'))))',
      },
    }),
  },
  {
    ID: WRITE_RLS_FILTER_ID,
    FilterText:
      "(([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = '{{UserID}}') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = '{{UserID}}')) AND [SenderUserID] = '{{UserID}}')",
    PlatformVariants: JSON.stringify({
      FilterText: {
        postgresql:
          '(("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = \'{{UserID}}\') OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = \'{{UserID}}\')) AND "SenderUserID" = \'{{UserID}}\')',
      },
    }),
  },
];

function parseInsertColumns(sql) {
  const m = /\(([^)]+)\)\s+VALUES/i.exec(sql);
  if (!m) return [];
  return m[1].split(',').map((c) => c.replace(/["[\]\s]/g, ''));
}

function insertObjectFromParams(sql, params) {
  const cols = parseInsertColumns(sql);
  const row = {};
  cols.forEach((col, i) => {
    row[col] = params[i];
  });
  return row;
}

/**
 * Stateful dual-dialect SQL executor (SQL Server + PostgreSQL) simulating MeetingChatMessage
 * RLS filters, D9 Transcript/CaptionsFile foreign keys, and Whiteboard Artifact storage
 * for offline `node --test` and Vitest verification when live DB credentials are absent.
 */
export function createInMemoryMeetingChatDb(platform = 'sqlserver') {
  const tables = {
    User: new Map(),
    Meeting: new Map(),
    MeetingParticipant: new Map(),
    MeetingChatMessage: new Map(),
    Transcript: new Map(),
    File: new Map(),
    Artifact: new Map(),
    ArtifactVersion: new Map(),
  };
  let seq = 0;
  let closed = false;

  const isMember = (meetingId, userId) => {
    const meeting = tables.Meeting.get(meetingId);
    if (meeting && meeting.HostUserID === userId) return true;
    for (const p of tables.MeetingParticipant.values()) {
      if (p.MeetingID === meetingId && p.UserID === userId) return true;
    }
    return false;
  };

  return {
    platform,
    coreSchema: '__mj',
    get isClosed() {
      return closed;
    },
    async query(sqlText, params = []) {
      const sql = sqlText.trim();

      if (sql.startsWith('INSERT INTO')) {
        const tableMatch = /INSERT INTO\s+(?:\[?__mj\]?\.)?["[]?([A-Za-z0-9_]+)["\]]?/i.exec(sql);
        const tableName = tableMatch?.[1];
        const row = insertObjectFromParams(sql, params);
        if (tableName === 'MeetingChatMessage') {
          seq += 1;
          row.SentAt = row.SentAt ?? new Date(1_700_000_000_000 + seq * 1000).toISOString();
          row.IsDeleted = Boolean(row.IsDeleted);
        }
        if (tableName && tables[tableName]) {
          tables[tableName].set(row.ID, row);
        }
        return [];
      }

      if (sql.startsWith('UPDATE') && sql.includes('Meeting')) {
        if (sql.includes('TranscriptID') && sql.includes('= NULL')) {
          for (const id of params) {
            const m = tables.Meeting.get(id);
            if (m) {
              m.TranscriptID = null;
              m.CaptionsFileID = null;
            }
          }
          return [];
        }
        const [transcriptId, captionsFileId, meetingId] = params;
        const m = tables.Meeting.get(meetingId);
        if (m) {
          m.TranscriptID = transcriptId;
          m.CaptionsFileID = captionsFileId;
        }
        return [];
      }

      if (sql.startsWith('DELETE FROM')) {
        const tableMatch = /DELETE FROM\s+(?:\[?__mj\]?\.)?["[]?([A-Za-z0-9_]+)["\]]?/i.exec(sql);
        const tableName = tableMatch?.[1];
        if (tableName && tables[tableName]) {
          for (const id of params) {
            tables[tableName].delete(id);
          }
        }
        return [];
      }

      if (sql.includes('RowLevelSecurityFilter')) {
        const wanted = new Set(params.map((p) => String(p).toUpperCase()));
        return SHIPPED_RLS_FILTERS.filter((r) => wanted.has(r.ID.toUpperCase()));
      }

      if (sql.includes('vwMeetingChatMessages')) {
        const userMatch = /(?:HostUserID|"HostUserID"|\[HostUserID\])\s*=\s*'([^']+)'/.exec(sql);
        const currentUserId = userMatch?.[1] ?? '';
        const expectedSenderOnly = sql.includes('SenderUserID') && !sql.includes("= N'Everyone'") && !sql.includes("= 'Everyone'");
        const filterId = params[0];

        return [...tables.MeetingChatMessage.values()]
          .filter((msg) => {
            if (expectedSenderOnly) {
              if (msg.ID !== filterId) return false;
              return isMember(msg.MeetingID, currentUserId) && msg.SenderUserID === currentUserId;
            }
            if (msg.MeetingID !== filterId || msg.IsDeleted) return false;
            if (!isMember(msg.MeetingID, currentUserId)) return false;
            if (msg.Scope === 'Everyone') return true;
            if (msg.Scope === 'DM') {
              return msg.SenderUserID === currentUserId || msg.RecipientUserID === currentUserId;
            }
            return false;
          })
          .sort((a, b) => String(a.SentAt).localeCompare(String(b.SentAt)))
          .map((msg) => ({ ID: msg.ID, Scope: msg.Scope, Body: msg.Body }));
      }

      if (sql.includes('FileStorageProvider')) {
        return [{ ID: '00000000-0000-0000-0000-000000000101' }];
      }

      if (sql.includes('vwMeetings')) {
        const m = tables.Meeting.get(params[0]);
        return m ? [{ TranscriptID: m.TranscriptID ?? null, CaptionsFileID: m.CaptionsFileID ?? null, ChatPolicy: m.ChatPolicy }] : [];
      }

      if (sql.includes('vwArtifactVersions')) {
        const v = tables.ArtifactVersion.get(params[0]);
        return v ? [{ Content: v.Content, ContentMode: v.ContentMode }] : [];
      }

      return [];
    },
    async close() {
      closed = true;
    },
  };
}
