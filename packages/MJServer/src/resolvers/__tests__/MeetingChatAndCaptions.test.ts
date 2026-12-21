import { describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import type {
  MJMeetingChatMessageEntity,
  MJMeetingEntity,
  MJMeetingParticipantEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
  ExecuteMeetingChatMessages,
  ExecuteSendMeetingChatMessage,
  ExecuteStartMeetingCaptions,
  ExecuteStopMeetingCaptions,
  ExecuteToggleMeetingChatReaction,
  ExecuteUpdateMeetingChatPolicy,
} from '../meetings/meetingChatAndCaptions.js';

function makeUser(id: string, name: string): UserInfo {
  return new UserInfo(undefined, { ID: id, Name: name, Email: `${id}@example.test` });
}

interface MockMeetingRecord {
  ID: string;
  Title: string;
  HostUserID: string;
  RoomName: string;
  ChatPolicy: MJMeetingEntity['ChatPolicy'];
  TranscriptID: string | null;
  CaptionsFileID: string | null;
  __mj_CreatedAt: Date;
  __mj_UpdatedAt: Date;
  Save: ReturnType<typeof vi.fn>;
}

describe('MeetingResolver ChatPolicy, Persistent DM/File Chat & Reactions', () => {
  it('enforces ChatPolicy (Everyone | HostOnly | Disabled) and DM participant validation', async () => {
    const hostUser = makeUser('user-host', 'Host Alice');
    const guestUser = makeUser('user-bob', 'Bob Attendee');
    const outsiderUser = makeUser('user-eve', 'Eve Outsider');

    const meeting: MockMeetingRecord = {
      ID: 'mtg-1',
      Title: 'Sync',
      HostUserID: 'user-host',
      RoomName: 'mj-mtg-sync',
      ChatPolicy: 'HostOnly',
      TranscriptID: null,
      CaptionsFileID: null,
      __mj_CreatedAt: new Date(),
      __mj_UpdatedAt: new Date(),
      Save: vi.fn(async () => true),
    };

    const participants: Array<Partial<MJMeetingParticipantEntity>> = [
      { ID: 'p1', MeetingID: 'mtg-1', UserID: 'user-host', Role: 'Host', InviteStatus: 'Accepted' },
      { ID: 'p2', MeetingID: 'mtg-1', UserID: 'user-bob', Role: 'Attendee', InviteStatus: 'Accepted' },
    ];

    const savedMessages: Array<Partial<MJMeetingChatMessageEntity>> = [];
    const fakeProvider: Pick<IMetadataProvider, 'GetEntityObject'> = {
      GetEntityObject: (async () => {
        const record: Partial<MJMeetingChatMessageEntity> = {
          ID: `msg-${savedMessages.length + 1}`,
          NewRecord: () => true,
          Save: async () => {
            savedMessages.push({ ...record });
            return true;
          },
        };
        return record;
      }) as IMetadataProvider['GetEntityObject'],
    };

    const rvRunner: Pick<RunView, 'RunView'> = {
      RunView: (async (params: { EntityName?: string; ExtraFilter?: string }): Promise<RunViewResult<object>> => {
        if (params.EntityName === 'MJ: Meetings') {
          return { Success: true, Results: [meeting], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 1, RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Meeting Participants') {
          const filter = params.ExtraFilter ?? '';
          const filtered = participants.filter((p) => {
            const userMatch = /UserID\s*=\s*'([^']+)'/.exec(filter);
            if (userMatch && p.UserID !== userMatch[1]) {
              return false;
            }
            if (filter.includes("Role IN ('Host', 'CoHost')")) {
              return p.Role === 'Host' || p.Role === 'CoHost';
            }
            return true;
          });
          return { Success: true, Results: filtered, UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: filtered.length, RowCount: filtered.length };
        }
        return { Success: true, Results: [], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 0, RowCount: 0 };
      }) as RunView['RunView'],
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvRunner as RunView);

    const providerArg = fakeProvider as IMetadataProvider;

    // 1. Outsider is rejected
    const outsiderRes = await ExecuteSendMeetingChatMessage(providerArg, outsiderUser, {
      MeetingID: 'mtg-1',
      Body: 'Hello from outside',
    });
    expect(outsiderRes.Success).toBe(false);
    expect(outsiderRes.ErrorMessage).toContain('Unauthorized');

    // 2. Attendee is blocked under HostOnly policy
    const attendeeRes = await ExecuteSendMeetingChatMessage(providerArg, guestUser, {
      MeetingID: 'mtg-1',
      Body: 'Question from Bob',
    });
    expect(attendeeRes.Success).toBe(false);
    expect(attendeeRes.ErrorMessage).toContain('HostOnly');

    // 3. Host can send under HostOnly policy with attachment + DM scope
    const dmMissingRecipient = await ExecuteSendMeetingChatMessage(providerArg, hostUser, {
      MeetingID: 'mtg-1',
      Scope: 'DM',
      Body: 'Missing recipient',
    });
    expect(dmMissingRecipient.Success).toBe(false);

    const dmOutsiderRecipient = await ExecuteSendMeetingChatMessage(providerArg, hostUser, {
      MeetingID: 'mtg-1',
      Scope: 'DM',
      RecipientUserID: 'user-eve',
      Body: 'Cannot DM outsider',
    });
    expect(dmOutsiderRecipient.Success).toBe(false);

    const validDm = await ExecuteSendMeetingChatMessage(providerArg, hostUser, {
      MeetingID: 'mtg-1',
      Scope: 'DM',
      RecipientUserID: 'user-bob',
      Body: 'Private note for Bob',
      Attachments: [{ FileID: 'file-1', FileName: 'brief.pdf', MimeType: 'application/pdf', SizeBytes: 1024 }],
    });
    expect(validDm.Success).toBe(true);
    expect(savedMessages).toHaveLength(1);
    expect(savedMessages[0].Scope).toBe('DM');
    expect(savedMessages[0].RecipientUserID).toBe('user-bob');

    // 4. Non-host cannot change ChatPolicy; host can switch to Disabled
    const policyFail = await ExecuteUpdateMeetingChatPolicy(providerArg, guestUser, {
      MeetingID: 'mtg-1',
      ChatPolicy: 'Everyone',
    });
    expect(policyFail.Success).toBe(false);

    const policyOk = await ExecuteUpdateMeetingChatPolicy(providerArg, hostUser, {
      MeetingID: 'mtg-1',
      ChatPolicy: 'Disabled',
    });
    expect(policyOk.Success).toBe(true);
    expect(meeting.ChatPolicy).toBe('Disabled');

    const disabledRes = await ExecuteSendMeetingChatMessage(providerArg, hostUser, {
      MeetingID: 'mtg-1',
      Body: 'Blocked when Disabled',
    });
    expect(disabledRes.Success).toBe(false);
    expect(disabledRes.ErrorMessage).toContain('disabled');

    vi.restoreAllMocks();
  });

  it('rejects reactions to RLS-hidden messages and toggles reactions for visible participants', async () => {
    const bobUser = makeUser('user-bob', 'Bob');
    const sysUser = makeUser('user-sys', 'System');
    vi.spyOn(UserCache, 'Instance', 'get').mockReturnValue({
      GetSystemUser: () => sysUser,
    } as UserCache);

    const storedRow: Partial<MJMeetingChatMessageEntity> = {
      ID: 'msg-dm-1',
      MeetingID: 'mtg-1',
      SenderIdentity: 'user-alice',
      SenderDisplayName: 'Alice',
      Scope: 'DM',
      RecipientUserID: 'user-bob',
      Body: 'Private DM',
      ReactionsJSONObject: [],
      SentAt: new Date(),
      IsDeleted: false,
      InnerLoad: vi.fn(async () => true),
      Save: vi.fn(async () => true),
    };

    const fakeProvider: Pick<IMetadataProvider, 'GetEntityObject'> = {
      GetEntityObject: (async () => storedRow) as IMetadataProvider['GetEntityObject'],
    };

    const rvRunner: Pick<RunView, 'RunView'> = {
      RunView: (async (_params: object, contextUser?: UserInfo): Promise<RunViewResult<object>> => {
        if (contextUser?.ID === 'user-eve') {
          return { Success: true, Results: [], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 0, RowCount: 0 };
        }
        return { Success: true, Results: [storedRow], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 1, RowCount: 1 };
      }) as RunView['RunView'],
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvRunner as RunView);

    const providerArg = fakeProvider as IMetadataProvider;
    const eveUser = makeUser('user-eve', 'Eve');
    const eveVisible = await ExecuteMeetingChatMessages(providerArg, eveUser, 'mtg-1');
    expect(eveVisible).toEqual([]);

    const deniedReaction = await ExecuteToggleMeetingChatReaction(providerArg, eveUser, {
      MessageID: 'msg-dm-1',
      Emoji: '👍',
    });
    expect(deniedReaction.Success).toBe(false);
    expect(deniedReaction.ErrorMessage).toContain('access denied');

    const addedReaction = await ExecuteToggleMeetingChatReaction(providerArg, bobUser, {
      MessageID: 'msg-dm-1',
      Emoji: '👍',
    });
    expect(addedReaction.Success).toBe(true);
    expect(storedRow.ReactionsJSONObject).toHaveLength(1);

    const removedReaction = await ExecuteToggleMeetingChatReaction(providerArg, bobUser, {
      MessageID: 'msg-dm-1',
      Emoji: '👍',
    });
    expect(removedReaction.Success).toBe(true);
    expect(storedRow.ReactionsJSONObject).toHaveLength(0);

    vi.restoreAllMocks();
  });

  it('rejects captions start from non-participants and enforces host-only stop', async () => {
    const outsiderUser = makeUser('user-eve', 'Eve Outsider');
    const attendeeUser = makeUser('user-bob', 'Bob Attendee');
    const meeting: MockMeetingRecord = {
      ID: 'mtg-cap-1',
      Title: 'Captions Sync',
      HostUserID: 'user-host',
      RoomName: 'mj-mtg-cap-1',
      ChatPolicy: 'Everyone',
      TranscriptID: 'tr-existing',
      CaptionsFileID: 'file-existing',
      __mj_CreatedAt: new Date(),
      __mj_UpdatedAt: new Date(),
      Save: vi.fn(async () => true),
    };
    const participants: Array<Partial<MJMeetingParticipantEntity>> = [
      { ID: 'p1', MeetingID: 'mtg-cap-1', UserID: 'user-host', Role: 'Host', InviteStatus: 'Accepted' },
      { ID: 'p2', MeetingID: 'mtg-cap-1', UserID: 'user-bob', Role: 'Attendee', InviteStatus: 'Accepted' },
    ];
    const rvRunner: Pick<RunView, 'RunView'> = {
      RunView: (async (params: { EntityName?: string; ExtraFilter?: string }): Promise<RunViewResult<object>> => {
        if (params.EntityName === 'MJ: Meetings') {
          return { Success: true, Results: [meeting], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 1, RowCount: 1 };
        }
        if (params.EntityName === 'MJ: Meeting Participants') {
          const filter = params.ExtraFilter ?? '';
          const filtered = participants.filter((p) => {
            const um = /UserID\s*=\s*'([^']+)'/.exec(filter);
            if (um && p.UserID !== um[1]) return false;
            if (filter.includes("Role IN ('Host', 'CoHost')")) return p.Role === 'Host' || p.Role === 'CoHost';
            return true;
          });
          return { Success: true, Results: filtered, UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: filtered.length, RowCount: filtered.length };
        }
        return { Success: true, Results: [], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 0, RowCount: 0 };
      }) as RunView['RunView'],
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvRunner as RunView);
    const providerArg = {} as IMetadataProvider;

    const deniedStart = await ExecuteStartMeetingCaptions(providerArg, outsiderUser, 'mtg-cap-1');
    expect(deniedStart.Success).toBe(false);
    expect(deniedStart.ErrorMessage).toContain('Unauthorized');

    const deniedStop = await ExecuteStopMeetingCaptions(providerArg, attendeeUser, 'mtg-cap-1');
    expect(deniedStop.Success).toBe(false);
    expect(deniedStop.ErrorMessage).toContain('Unauthorized');

    const hostUser = makeUser('user-host', 'Host Alice');
    const idempotentStop = await ExecuteStopMeetingCaptions(providerArg, hostUser, 'mtg-cap-1');
    expect(idempotentStop.Success).toBe(true);
    expect(idempotentStop.TranscriptID).toBe('tr-existing');
    expect(idempotentStop.CaptionsFileID).toBe('file-existing');

    vi.restoreAllMocks();
  });
});
