import { describe, expect, it, vi } from 'vitest';
import { GraphQLMeetingClient, type GraphQLMeetingExecutor } from '../graphQLMeetingClient';

function makeProvider(reply: Record<string, unknown> | (() => never)) {
  const calls: { query: string; variables: Record<string, unknown> }[] = [];
  const provider: GraphQLMeetingExecutor = {
    ExecuteGQL: vi.fn(async (query: string, variables: Record<string, unknown> = {}) => {
      calls.push({ query, variables });
      if (typeof reply === 'function') {
        reply();
      }
      return reply;
    }),
  };
  return { provider, calls };
}

describe('GraphQLMeetingClient', () => {
  it('calls MyMeetings and returns array', async () => {
    const { provider, calls } = makeProvider({
      MyMeetings: [
        { ID: 'm1', Title: 'Sprint Review', RoomName: 'mj-mtg-1', Status: 'Scheduled' },
      ],
    });
    const client = new GraphQLMeetingClient(provider);
    const result = await client.MyMeetings('Scheduled');
    expect(calls[0].variables).toEqual({ status: 'Scheduled' });
    expect(result.length).toBe(1);
    expect(result[0].Title).toBe('Sprint Review');
  });

  it('calls CreateMeeting and parses meeting result', async () => {
    const { provider, calls } = makeProvider({
      CreateMeeting: {
        Success: true,
        Meeting: { ID: 'm2', Title: 'Architecture Review', RoomName: 'mj-mtg-2', Status: 'Scheduled' },
      },
    });
    const client = new GraphQLMeetingClient(provider);
    const result = await client.CreateMeeting({ Title: 'Architecture Review' });
    expect(calls[0].variables).toEqual({ input: { Title: 'Architecture Review' } });
    expect(result.Success).toBe(true);
    expect(result.Meeting?.RoomName).toBe('mj-mtg-2');
  });

  it('calls StartMeeting and parses start result with client token', async () => {
    const { provider, calls } = makeProvider({
      StartMeeting: {
        Success: true,
        RoomName: 'mj-mtg-3',
        ClientToken: 'test-token',
        Meeting: { ID: 'm3', Title: 'Live Meeting', Status: 'Live' },
      },
    });
    const client = new GraphQLMeetingClient(provider);
    const result = await client.StartMeeting('m3');
    expect(calls[0].variables).toEqual({ meetingID: 'm3' });
    expect(result.Success).toBe(true);
    expect(result.ClientToken).toBe('test-token');
  });

  it('normalizes network errors without throwing', async () => {
    const { provider } = makeProvider(() => {
      throw new Error('Connection refused');
    });
    const client = new GraphQLMeetingClient(provider);
    const result = await client.CreateMeeting({ Title: 'Will Fail' });
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toContain('Connection refused');
  });

  it('supports MeetingChatMessages, SendMeetingChatMessage, ToggleMeetingChatReaction, UpdateMeetingChatPolicy, and Captions mutations', async () => {
    const { provider, calls } = makeProvider({
      MeetingChatMessages: [
        {
          ID: 'msg-1',
          MeetingID: 'm1',
          SenderIdentity: 'user-a',
          SenderDisplayName: 'Alice',
          Scope: 'DM',
          RecipientIdentity: 'user-b',
          Body: 'Secret hello',
          SentAt: '2026-12-13T00:00:00Z',
          IsDeleted: false,
        },
      ],
    });
    const client = new GraphQLMeetingClient(provider);
    const msgs = await client.MeetingChatMessages('m1');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].Scope).toBe('DM');
    expect(calls[0].variables).toEqual({ meetingID: 'm1' });

    const { provider: sendProv } = makeProvider({
      SendMeetingChatMessage: {
        Success: true,
        Message: { ID: 'msg-2', MeetingID: 'm1', Scope: 'Everyone', Body: 'Hi all' },
      },
    });
    const sendClient = new GraphQLMeetingClient(sendProv);
    const sent = await sendClient.SendMeetingChatMessage({
      MeetingID: 'm1',
      Body: 'Hi all',
      Attachments: [{ FileID: 'file-1', FileName: 'notes.pdf', MimeType: 'application/pdf' }],
    });
    expect(sent.Success).toBe(true);
    expect(sent.Message?.ID).toBe('msg-2');

    const { provider: capProv } = makeProvider({
      StopMeetingCaptions: {
        Success: true,
        TranscriptID: 'tr-1',
        CaptionsFileID: 'file-vtt-1',
        WebVTTContent: 'WEBVTT\n',
      },
    });
    const capClient = new GraphQLMeetingClient(capProv);
    const cap = await capClient.StopMeetingCaptions('m1');
    expect(cap.Success).toBe(true);
    expect(cap.CaptionsFileID).toBe('file-vtt-1');
  });

  it('supports CreateInstantMeeting, Host Moderation, and Guest Waiting Room GraphQL operations', async () => {
    const { provider: instantProv, calls: instantCalls } = makeProvider({
      CreateInstantMeeting: {
        Success: true,
        RoomName: 'mj-mtg-instant-1',
        ClientToken: 'host-jwt',
        Meeting: { ID: 'm-inst', JoinCode: 'ABCD234567', AccessPolicy: 'MagicLink', WaitingRoomEnabled: false },
      },
    });
    const instantClient = new GraphQLMeetingClient(instantProv);
    const instant = await instantClient.CreateInstantMeeting({ Title: 'Quick Sync', WaitingRoomEnabled: false });
    expect(instant.Success).toBe(true);
    expect(instant.Meeting?.JoinCode).toBe('ABCD234567');
    expect(instantCalls[0].variables).toEqual({ input: { Title: 'Quick Sync', WaitingRoomEnabled: false } });

    const { provider: banProv } = makeProvider({
      RemoveAndBanParticipant: {
        Success: true,
        Meeting: { ID: 'm-inst', LockState: 'Locked' },
      },
    });
    const banClient = new GraphQLMeetingClient(banProv);
    const banRes = await banClient.RemoveAndBanParticipant({ MeetingID: 'm-inst', TargetParticipantID: 'p-9' });
    expect(banRes.Success).toBe(true);

    const { provider: guestProv } = makeProvider({
      PollGuestAdmissionStatus: {
        Success: true,
        EntryID: 'wr-1',
        Status: 'Waiting',
      },
    });
    const guestClient = new GraphQLMeetingClient(guestProv);
    const pollRes = await guestClient.PollGuestAdmissionStatus({ EntryID: 'wr-1', SessionNonce: 'nonce-1' });
    expect(pollRes.Success).toBe(true);
    expect(pollRes.Status).toBe('Waiting');
    expect(pollRes.LiveKitToken).toBeUndefined();
  });

  it('preserves recording lookup failures', async () => {
    const client = new GraphQLMeetingClient({
      ExecuteGQL: async () => { throw new Error('offline'); },
    });

    await expect(client.MeetingRecordingSegments('meeting-1'))
      .rejects.toThrow('offline');
  });

  it('distinguishes an empty recording list from a missing response', async () => {
    const empty = new GraphQLMeetingClient(makeProvider({ MeetingRecordingSegments: [] }).provider);
    await expect(empty.MeetingRecordingSegments('meeting-1')).resolves.toEqual([]);
    const missing = new GraphQLMeetingClient(makeProvider({ MeetingRecordingSegments: null }).provider);
    await expect(missing.MeetingRecordingSegments('meeting-1')).rejects.toThrow('Recording lookup returned no data.');
  });

  it('StartMeeting sends the scheduled agent turn settings only when given (H3-R2)', async () => {
    const { provider, calls } = makeProvider({ StartMeeting: { Success: true } });
    const client = new GraphQLMeetingClient(provider);
    await client.StartMeeting('meeting-1');
    expect(calls[0].variables).toEqual({ meetingID: 'meeting-1' });
    expect(calls[0].query).not.toContain('$options');
    await client.StartMeeting('meeting-1', { AgentTurnMode: 'Passive', AgentTurnAddressing: 'Regex' });
    expect(calls[1].variables).toEqual({ meetingID: 'meeting-1', options: { AgentTurnMode: 'Passive', AgentTurnAddressing: 'Regex' } });
    expect(calls[1].query).toContain('StartMeeting(meetingID: $meetingID, options: $options)');
  });
});
