// @world-module core-mj/guest-waiting-room-and-rls
/**
 * Multi-entity domain world fixture for External Guest Access, Waiting Room (D3/D5),
 * Host/Co-Host Moderation, MagicLink Resource Scope isolation, and native DB RLS
 * enforcement across `Meeting`, `MeetingParticipant`, and `MeetingWaitingRoomEntry`.
 */
export const GUEST_WAITING_ROOM_AND_RLS_WORLD = {
  Companies: [
    { ID: '71111111-1111-4111-8111-777777770001', Name: 'Northstar Oncology Systems' },
    { ID: '71111111-1111-4111-8111-777777770002', Name: 'Vanguard External Advisory' },
  ],
  Users: [
    { Key: 'host', Name: 'Morgan Vance (Host)', Email: 'morgan.vance@northstar.test', Role: 'Host' },
    { Key: 'cohost', Name: 'Priya Nair (CoHost)', Email: 'priya.nair@northstar.test', Role: 'CoHost' },
    { Key: 'attendee', Name: 'Liam Brooks (Attendee)', Email: 'liam.brooks@northstar.test', Role: 'Attendee' },
    { Key: 'banned', Name: 'Victor Kane (Banned)', Email: 'victor.kane@northstar.test', Role: 'Attendee' },
    { Key: 'outsider', Name: 'Nora Sterling (Outsider)', Email: 'nora.sterling@vanguard-ext.test', Role: 'Outsider' },
  ],
  Meetings: [
    {
      Key: 'protected',
      Title: 'Q1 Board & External Auditor Briefing',
      JoinCode: 'BRD9482716',
      AccessPolicy: 'Passcode',
      WaitingRoomEnabled: true,
      ScreenSharePolicy: 'HostOnly',
      RecordingPolicy: 'Automatic',
      LockState: 'Unlocked',
    },
    {
      Key: 'instant',
      Title: 'Instant Triage Huddle',
      JoinCode: 'INS8392045',
      AccessPolicy: 'MagicLink',
      WaitingRoomEnabled: false,
      ScreenSharePolicy: 'Everyone',
      RecordingPolicy: 'Allowed',
      LockState: 'Unlocked',
    },
  ],
  ExternalGuests: [
    { Key: 'guestA', DisplayName: 'Dr. Elena Rostova', Email: 'elena@vanguard-ext.test', Note: 'Lead External Auditor' },
    { Key: 'guestB', DisplayName: 'Marcus Chen', Email: 'marcus@vanguard-ext.test', Note: 'Compliance Observer' },
    { Key: 'guestBanned', DisplayName: 'Unauthorized Scraper', Email: 'blocked@rogue-ext.test', Note: 'Denied & Banned' },
  ],
  WaitingRoomMessages: [
    { GuestKey: 'guestA', SenderRole: 'Guest', Body: 'External auditor ready in waiting room.' },
    { GuestKey: 'guestA', SenderRole: 'Host', Body: 'Welcome Dr. Rostova, admitting you momentarily.' },
    { GuestKey: 'guestB', SenderRole: 'Guest', Body: 'Joining from Vanguard compliance team.' },
    { GuestKey: 'guestBanned', SenderRole: 'Guest', Body: 'Attempting unauthorized entry.' },
  ],
  Artifacts: [
    { Key: 'auditBrief', Name: 'Q1 Audit Summary Packet' },
    { Key: 'incidentRunbook', Name: 'Triage Escalation Checklist' },
    { Key: 'consentTranscript', Name: 'Automatic Recording Notice' },
  ],
  Interactions: [
    { Key: 'protectedLog', Title: 'Protected Meeting Lifecycle Audit' },
    { Key: 'instantLog', Title: 'Instant Meeting Lifecycle Audit' },
    { Key: 'banAuditLog', Title: 'Participant Removal Audit' },
  ],
};

export function countGuestWaitingRoomWorldRecords() {
  return (
    GUEST_WAITING_ROOM_AND_RLS_WORLD.Companies.length +
    GUEST_WAITING_ROOM_AND_RLS_WORLD.Users.length +
    GUEST_WAITING_ROOM_AND_RLS_WORLD.Meetings.length +
    GUEST_WAITING_ROOM_AND_RLS_WORLD.ExternalGuests.length +
    GUEST_WAITING_ROOM_AND_RLS_WORLD.WaitingRoomMessages.length +
    GUEST_WAITING_ROOM_AND_RLS_WORLD.Artifacts.length +
    GUEST_WAITING_ROOM_AND_RLS_WORLD.Interactions.length
  );
}

export const SHIPPED_MEETING_RLS_FILTER_IDS = {
  MEETING_READ: 'FF5FD717-C80C-4359-AF39-C8F7DAE8115B',
  MEETING_UPDATE: 'D488FE0B-84DE-4B7E-A5EE-FB8778C195A0',
  MEETING_DELETE: '8807AA3E-8489-4795-8908-56C2AAF1B9AF',
  PARTICIPANT_READ: 'C6B09C33-CB4E-41A7-AFFF-350319155847',
  PARTICIPANT_WRITE: '3771C549-19BE-4DEA-A5B0-FA29137EBEFA',
  WAITING_ROOM_READ: '71E7A6B9-6E9E-4038-8DBA-C1978693AB8A',
  WAITING_ROOM_WRITE: 'B2E6EB65-6C8F-40B8-8440-FBEE99D49691',
};

const IN_MEMORY_RLS_SQL = [
  {
    ID: SHIPPED_MEETING_RLS_FILTER_IDS.MEETING_READ,
    FilterText:
      "([HostUserID] = '{{UserID}}' OR [ID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = '{{UserID}}' AND [mp].[BannedAt] IS NULL))",
    PlatformVariants: JSON.stringify({
      FilterText: {
        postgresql:
          '("HostUserID" = \'{{UserID}}\' OR "ID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = \'{{UserID}}\' AND mp."BannedAt" IS NULL))',
      },
    }),
  },
  {
    ID: SHIPPED_MEETING_RLS_FILTER_IDS.MEETING_UPDATE,
    FilterText:
      "([HostUserID] = '{{UserID}}' OR [ID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = '{{UserID}}' AND [mp].[Role] IN (N'Host', N'CoHost') AND [mp].[BannedAt] IS NULL))",
    PlatformVariants: JSON.stringify({
      FilterText: {
        postgresql:
          '("HostUserID" = \'{{UserID}}\' OR "ID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = \'{{UserID}}\' AND mp."Role" IN (\'Host\', \'CoHost\') AND mp."BannedAt" IS NULL))',
      },
    }),
  },
  {
    ID: SHIPPED_MEETING_RLS_FILTER_IDS.PARTICIPANT_READ,
    FilterText:
      "([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = '{{UserID}}') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = '{{UserID}}' AND [mp].[BannedAt] IS NULL))",
    PlatformVariants: JSON.stringify({
      FilterText: {
        postgresql:
          '("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = \'{{UserID}}\') OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = \'{{UserID}}\' AND mp."BannedAt" IS NULL))',
      },
    }),
  },
  {
    ID: SHIPPED_MEETING_RLS_FILTER_IDS.WAITING_ROOM_READ,
    FilterText:
      "([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = '{{UserID}}') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = '{{UserID}}' AND [mp].[Role] IN (N'Host', N'CoHost') AND [mp].[BannedAt] IS NULL) OR [MeetingParticipantID] IN (SELECT [mp2].[ID] FROM [__mj].[MeetingParticipant] [mp2] WHERE [mp2].[UserID] = '{{UserID}}' AND [mp2].[BannedAt] IS NULL))",
    PlatformVariants: JSON.stringify({
      FilterText: {
        postgresql:
          '("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = \'{{UserID}}\') OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = \'{{UserID}}\' AND mp."Role" IN (\'Host\', \'CoHost\') AND mp."BannedAt" IS NULL) OR "MeetingParticipantID" IN (SELECT mp2."ID" FROM "__mj"."MeetingParticipant" mp2 WHERE mp2."UserID" = \'{{UserID}}\' AND mp2."BannedAt" IS NULL))',
      },
    }),
  },
];

/** In-memory dual-DBMS simulator used when unit-only CI lacks live DB credentials. */
export function createInMemoryGuestRlsDb(platform = 'sqlserver') {
  const users = new Map();
  const meetings = new Map();
  const participants = new Map();
  const waitingRoomEntries = new Map();

  const canReadMeeting = (m, userId) => {
    if (m.HostUserID === userId) return true;
    for (const p of participants.values()) {
      if (p.MeetingID === m.ID && p.UserID === userId && p.BannedAt == null) return true;
    }
    return false;
  };

  const canUpdateMeeting = (m, userId) => {
    if (m.HostUserID === userId) return true;
    for (const p of participants.values()) {
      if (
        p.MeetingID === m.ID &&
        p.UserID === userId &&
        (p.Role === 'Host' || p.Role === 'CoHost') &&
        p.BannedAt == null
      ) {
        return true;
      }
    }
    return false;
  };

  const canReadWaitingRoom = (wr, userId) => {
    const m = meetings.get(wr.MeetingID);
    if (m && m.HostUserID === userId) return true;
    for (const p of participants.values()) {
      if (p.MeetingID === wr.MeetingID && p.UserID === userId && (p.Role === 'Host' || p.Role === 'CoHost') && p.BannedAt == null) {
        return true;
      }
      if (p.ID === wr.MeetingParticipantID && p.UserID === userId && p.BannedAt == null) {
        return true;
      }
    }
    return false;
  };

  return {
    platform,
    coreSchema: '__mj',
    async query(sqlText, params = []) {
      const sql = sqlText.trim();
      if (/FROM\s+["\[]?__mj["\]]?\.["\[]?RowLevelSecurityFilter["\]]?(?:\s|$)/i.test(sql)) {
        const requestedIds = params.map((p) => String(p).toUpperCase());
        return IN_MEMORY_RLS_SQL.filter((f) => requestedIds.includes(f.ID.toUpperCase()));
      }
      if (/INSERT INTO\s+["\[]?__mj["\]]?\.["\[]?User["\]]?\s*\(/i.test(sql)) {
        users.set(params[0], { ID: params[0], Name: params[1], Email: params[2] });
        return [];
      }
      if (/INSERT INTO\s+["\[]?__mj["\]]?\.["\[]?Meeting["\]]?\s*\(/i.test(sql)) {
        meetings.set(params[0], {
          ID: params[0],
          Title: params[1],
          HostUserID: params[2],
          RoomName: params[3],
          Status: params[4],
          JoinCode: params[5],
          AccessPolicy: params[6],
          WaitingRoomEnabled: Boolean(params[7]),
        });
        return [];
      }
      if (/INSERT INTO\s+["\[]?__mj["\]]?\.["\[]?MeetingParticipant["\]]?\s*\(/i.test(sql)) {
        participants.set(params[0], {
          ID: params[0],
          MeetingID: params[1],
          UserID: params[2],
          ExternalName: params[3],
          ExternalEmail: params[4],
          Role: params[5],
          InviteStatus: params[6],
          BannedAt: params[7] ?? null,
        });
        return [];
      }
      if (/INSERT INTO\s+["\[]?__mj["\]]?\.["\[]?MeetingWaitingRoomEntry["\]]?\s*\(/i.test(sql)) {
        waitingRoomEntries.set(params[0], {
          ID: params[0],
          MeetingID: params[1],
          MeetingParticipantID: params[2] ?? null,
          GuestDisplayName: params[3],
          GuestEmail: params[4] ?? null,
          SessionNonceHash: params[5],
          Status: params[6],
          LobbyMessagesJSON: params[7] ?? '[]',
        });
        return [];
      }
      if (/FROM\s+["\[]?__mj["\]]?\.["\[]?Meeting["\]]?\s+WHERE/i.test(sql)) {
        const uidMatch = sql.match(/=\s*'([^']+)'/);
        const userId = uidMatch?.[1] ?? '';
        const targetId = params[0];
        const m = meetings.get(targetId);
        if (!m) return [];
        const isUpdateCheck = /Role["\]]?\s+IN/i.test(sql);
        const allowed = isUpdateCheck ? canUpdateMeeting(m, userId) : canReadMeeting(m, userId);
        return allowed ? [{ ID: m.ID }] : [];
      }
      if (/FROM\s+["\[]?__mj["\]]?\.["\[]?MeetingParticipant["\]]?\s+WHERE/i.test(sql)) {
        const uidMatch = sql.match(/=\s*'([^']+)'/);
        const userId = uidMatch?.[1] ?? '';
        const targetMeetingId = params[0];
        return Array.from(participants.values()).filter(
          (p) => p.MeetingID === targetMeetingId && canReadMeeting(meetings.get(p.MeetingID), userId),
        );
      }
      if (/FROM\s+["\[]?__mj["\]]?\.["\[]?MeetingWaitingRoomEntry["\]]?\s+WHERE/i.test(sql)) {
        const uidMatch = sql.match(/=\s*'([^']+)'/);
        const userId = uidMatch?.[1] ?? '';
        const targetMeetingId = params[0];
        return Array.from(waitingRoomEntries.values()).filter(
          (wr) => wr.MeetingID === targetMeetingId && canReadWaitingRoom(wr, userId),
        );
      }
      if (/DELETE FROM/i.test(sql)) {
        return [];
      }
      return [];
    },
    async close() {},
  };
}
