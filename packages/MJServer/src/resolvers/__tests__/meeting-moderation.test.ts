import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type {
  MJInteractionEntity,
  MJMeetingEntity,
  MJMeetingParticipantEntity,
  MJMeetingWaitingRoomEntryEntity,
} from '@memberjunction/core-entities';
import type { LiveKitParticipantService } from '@memberjunction/livekit-room-server';

const tokenMocks = vi.hoisted(() => ({
  assertConfigured: vi.fn((): void => undefined),
  mintToken: vi.fn(async (params: { RoomName: string; Identity: string; Role?: string }) => ({
    Token: `lk-jwt-${params.RoomName}-${params.Identity}-${params.Role ?? 'participant'}`,
    Identity: params.Identity,
    RoomName: params.RoomName,
    ServerUrl: 'wss://livekit.example.com',
  })),
  createInvite: vi.fn(async () => ({
    Ok: true,
    InviteID: 'invite-1',
    RawToken: 'raw-ml-token-123',
    RedeemUrl: 'https://api.example.com/magic-link/redeem?token=raw-ml-token-123',
  })),
  startRecording: vi.fn(async (roomName: string) => ({
    EgressID: `egress-${roomName}`,
  })),
}));

vi.mock('../meetingRecordingStorage.js', () => ({
  StartMeetingRoomRecording: (roomName: string) => tokenMocks.startRecording(roomName),
}));

vi.mock('../../config.js', () => ({
  configInfo: {
    publicUrl: 'https://api.example.com',
    magicLink: {
      audience: 'mj-magic-link',
      restrictedRoleName: 'Magic Link Baseline',
      explorerUrl: 'https://explorer.example.com',
      meetingGuestSharing: { enabled: true },
    },
  },
}));

vi.mock('../../auth/magicLink/MagicLinkService.js', () => ({
  ANONYMOUS_USER_ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
  ResolveAnonymousPrincipalEmail: () => null,
  MagicLinkService: class {
    public get PublicUrl(): string {
      return 'https://api.example.com';
    }
    public static GetActiveInstance(): { PublicUrl: string } {
      return { PublicUrl: 'https://api.example.com' };
    }
    public static SetActiveInstance(): void {
      // no-op for unit tests
    }
    public CreateInvite = tokenMocks.createInvite;
  },
}));

vi.mock('@memberjunction/livekit-room-server', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/livekit-room-server')>('@memberjunction/livekit-room-server');
  return {
    ...actual,
    LiveKitTokenService: class {
      IsConfigured = true;
      AssertConfigured = tokenMocks.assertConfigured;
      MintToken = tokenMocks.mintToken;
    },
  };
});

import {
  ExecuteCreateInstantMeeting,
  ExecuteCreateMeeting,
  ExecuteUpdateMeeting,
  ResolveStartMeetingAgentTurnSettings,
} from '../meetings/meetingMutations.js';
import { StartGuestMeetingSessionOp } from '../meetings/guestMeetingOperations.js';
import {
  ExecuteHostMuteAll,
  ExecuteHostMuteParticipant,
  ExecuteLockMeeting,
  ExecutePromoteToCoHost,
  ExecuteReclaimHost,
  ExecuteRemoveAndBanParticipant,
  ExecuteRequestParticipantUnmute,
  ExecuteSetParticipantScreenSharePermission,
  ExecuteStopParticipantVideo,
  ExecuteUpdateMeetingScreenSharePolicy,
} from '../meetings/meetingModeration.js';
import { GuestBanTracker, HashMeetingPasscode, JOIN_CODE_LENGTH } from '../meetings/meetingSecurityHelpers.js';

interface ModerationStore {
  meetings: MJMeetingEntity[];
  participants: MJMeetingParticipantEntity[];
  waitingRoomEntries: MJMeetingWaitingRoomEntryEntity[];
  interactions: MJInteractionEntity[];
}

function makeUser(id: string, name: string): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
  } as UserInfo;
}

function makeParticipant(store: ModerationStore, overrides: Partial<MJMeetingParticipantEntity>): MJMeetingParticipantEntity {
  const p: Partial<MJMeetingParticipantEntity> = {
    ID: `part-${store.participants.length + 1}`,
    MeetingID: 'mtg-1',
    UserID: null,
    Role: 'Attendee',
    InviteStatus: 'Accepted',
    CanShareScreen: true,
    PromotedToCoHostAt: null,
    BannedAt: null,
    LeftAt: null,
    Save: vi.fn(async () => {
      if (!store.participants.some((existing) => existing.ID === p.ID)) {
        store.participants.push(p as MJMeetingParticipantEntity);
      }
      return true;
    }),
    ...overrides,
  };
  return p as MJMeetingParticipantEntity;
}

function makeStoreProvider(store: ModerationStore): IMetadataProvider {
  const match = <
    T extends {
      ID?: string;
      MeetingID?: string;
      UserID?: string | null;
      JoinCode?: string | null;
      Status?: string;
      Role?: string;
      BannedAt?: Date | null;
      AgentID?: string | null;
    },
  >(
    rows: T[],
    filter?: string,
  ): T[] => {
    if (!filter) {
      return rows;
    }
    return rows.filter((row) => {
      const idMatch = filter.match(/\bID\s*=\s*'([^']+)'/i);
      if (idMatch && row.ID?.toLowerCase() !== idMatch[1].toLowerCase()) {
        return false;
      }
      const mtgMatch = filter.match(/MeetingID\s*=\s*'([^']+)'/i);
      if (mtgMatch && row.MeetingID?.toLowerCase() !== mtgMatch[1].toLowerCase()) {
        return false;
      }
      const uidMatch = filter.match(/UserID\s*=\s*'([^']+)'/i);
      if (uidMatch && (row.UserID ?? '').toLowerCase() !== uidMatch[1].toLowerCase()) {
        return false;
      }
      const codeMatch = filter.match(/JoinCode\s*=\s*'([^']+)'/i);
      if (codeMatch && (row.JoinCode ?? '').toUpperCase() !== codeMatch[1].toUpperCase()) {
        return false;
      }
      const statusMatch = filter.match(/Status\s*=\s*'([^']+)'/i);
      if (statusMatch && row.Status !== statusMatch[1]) {
        return false;
      }
      const roleInMatch = filter.match(/Role\s+IN\s*\(([^)]+)\)/i);
      if (roleInMatch) {
        const allowedRoles = roleInMatch[1]
          .split(',')
          .map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase());
        if (!row.Role || !allowedRoles.includes(row.Role.toLowerCase())) {
          return false;
        }
      } else {
        const roleEqMatch = filter.match(/Role\s*=\s*'([^']+)'/i);
        if (roleEqMatch && (row.Role ?? '').toLowerCase() !== roleEqMatch[1].toLowerCase()) {
          return false;
        }
      }
      if (/BannedAt\s+IS\s+NULL/i.test(filter) && row.BannedAt != null) {
        return false;
      }
      const agentInMatch = filter.match(/AgentID\s+IN\s*\(([^)]+)\)/i);
      if (agentInMatch) {
        const agents = agentInMatch[1].split(',').map((a) => a.trim().replace(/^'|'$/g, '').toLowerCase());
        if (!row.AgentID || !agents.includes(row.AgentID.toLowerCase())) {
          return false;
        }
      }
      return true;
    });
  };

  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
    RunView: vi.fn(async (params: RunViewParams) => {
      switch (params.EntityName) {
        case 'MJ: Meetings':
          return { Success: true, Results: match(store.meetings, params.ExtraFilter) };
        case 'MJ: Meeting Participants':
          return { Success: true, Results: match(store.participants, params.ExtraFilter) };
        case 'MJ: Meeting Waiting Room Entries':
          return { Success: true, Results: match(store.waitingRoomEntries, params.ExtraFilter) };
        default:
          return { Success: true, Results: [] };
      }
    }),
  } as unknown as RunView);

  const provider: Partial<IMetadataProvider> = {
    GetEntityObject: vi.fn(async <T>(entityName: string): Promise<T> => {
      if (entityName === 'MJ: Meetings') {
        const m: Partial<MJMeetingEntity> = {
          ID: `mtg-${store.meetings.length + 1}`,
          Title: '',
          Description: null,
          HostUserID: '',
          RoomName: '',
          Status: 'Live',
          AllowPhoneDialIn: false,
          RecordingPolicy: 'Allowed',
          ChatPolicy: 'Everyone',
          ScreenSharePolicy: 'Everyone',
          LockState: 'Unlocked',
          Save: vi.fn(async () => {
            store.meetings.push(m as MJMeetingEntity);
            return true;
          }),
        };
        return m as T;
      }
      if (entityName === 'MJ: Meeting Participants') {
        return makeParticipant(store, {}) as T;
      }
      if (entityName === 'MJ: Interactions') {
        const i: Partial<MJInteractionEntity> = {
          ID: `int-${store.interactions.length + 1}`,
          Save: vi.fn(async () => {
            store.interactions.push(i as MJInteractionEntity);
            return true;
          }),
        };
        return i as T;
      }
      if (entityName === 'MJ: Interaction Events') {
        return { ID: 'evt-1', Save: vi.fn(async () => true) } as T;
      }
      throw new Error(`Unexpected entity: ${entityName}`);
    }),
  };
  return provider as IMetadataProvider;
}

function makeParticipantServiceStub(): LiveKitParticipantService {
  const svc: Partial<LiveKitParticipantService> = {
    IsConfigured: true,
    MuteParticipantAudio: vi.fn(async () => ({ Success: true })),
    MuteAllParticipantsAudio: vi.fn(async (_room: string, identities: string[]) => ({
      Success: true,
      MutedIdentities: identities,
    })),
    RequestParticipantUnmute: vi.fn(async () => ({ Success: true })),
    StopParticipantVideo: vi.fn(async () => ({ Success: true })),
    RemoveParticipant: vi.fn(async () => ({ Success: true })),
    UpdateRoomLockState: vi.fn(async () => ({ Success: true })),
    SetParticipantScreenSharePermission: vi.fn(async () => ({ Success: true })),
    BroadcastModerationEvent: vi.fn(async () => ({ Success: true })),
  };
  return svc as LiveKitParticipantService;
}

describe('CreateInstantMeeting & Host/Co-Host Moderation Suite (REQ-7.2, REQ-7.4)', () => {
  const hostUser = makeUser('11111111-1111-4111-8111-111111111111', 'Alice Host');
  const coHostUser = makeUser('22222222-2222-4222-8222-222222222222', 'Bob CoHost');
  const attendeeUser = makeUser('33333333-3333-4333-8333-333333333333', 'Charlie Attendee');
  let store: ModerationStore;
  let provider: IMetadataProvider;
  let lkService: LiveKitParticipantService;

  beforeEach(() => {
    vi.restoreAllMocks();
    GuestBanTracker.Instance.ResetForTesting();
    tokenMocks.assertConfigured.mockClear();
    tokenMocks.mintToken.mockClear();
    store = {
      meetings: [
        {
          ID: 'mtg-1',
          Title: 'Product Sync',
          HostUserID: hostUser.ID,
          RoomName: 'mj-mtg-product-sync',
          Status: 'Live',
          AllowPhoneDialIn: false,
          RecordingPolicy: 'Allowed',
          ChatPolicy: 'Everyone',
          ScreenSharePolicy: 'Everyone',
          LockState: 'Unlocked',
          AccessPolicy: 'MagicLink',
          WaitingRoomEnabled: true,
          Save: vi.fn(async () => true),
        } as unknown as MJMeetingEntity,
      ],
      participants: [],
      waitingRoomEntries: [],
      interactions: [],
    };
    store.participants.push(
      makeParticipant(store, { ID: 'p-host', MeetingID: 'mtg-1', UserID: hostUser.ID, Role: 'Host' }),
      makeParticipant(store, { ID: 'p-cohost', MeetingID: 'mtg-1', UserID: coHostUser.ID, Role: 'Attendee' }),
      makeParticipant(store, { ID: 'p-att', MeetingID: 'mtg-1', UserID: attendeeUser.ID, Role: 'Attendee' }),
      makeParticipant(store, { ID: 'p-agent', MeetingID: 'mtg-1', UserID: null, AgentID: 'agent-1', Role: 'Agent' }),
    );
    provider = makeStoreProvider(store);
    lkService = makeParticipantServiceStub();
  });

  it('creates an Instant Meeting without requiring any AI agent and assigns a 10-character JoinCode', async () => {
    const res = await ExecuteCreateInstantMeeting(provider, hostUser, {
      Title: 'Ad-Hoc Debug Sync',
      WaitingRoomEnabled: true,
      Passcode: '987654',
    });

    expect(res.Success).toBe(true);
    expect(res.Meeting?.Status).toBe('Live');
    expect(res.Meeting?.JoinCode).toBeDefined();
    expect(res.Meeting?.JoinCode?.length).toBe(JOIN_CODE_LENGTH);
    expect(res.Meeting?.HasPasscode).toBe(true);
    expect(res.Meeting?.WaitingRoomEnabled).toBe(true);
    expect(res.ClientToken).toContain('host');
    expect(store.meetings[1].PasscodeHash?.startsWith('scrypt$')).toBe(true);
  });

  it('allows only HostUserID to promote/demote CoHosts and rejects Agent/Host targets', async () => {
    const attendeeRejected = await ExecutePromoteToCoHost(provider, attendeeUser, {
      MeetingID: 'mtg-1',
      ParticipantID: 'p-cohost',
      Promote: true,
    });
    expect(attendeeRejected.Success).toBe(false);

    const agentRejected = await ExecutePromoteToCoHost(provider, hostUser, {
      MeetingID: 'mtg-1',
      ParticipantID: 'p-agent',
      Promote: true,
    });
    expect(agentRejected.Success).toBe(false);

    const promoted = await ExecutePromoteToCoHost(provider, hostUser, {
      MeetingID: 'mtg-1',
      ParticipantID: 'p-cohost',
      Promote: true,
    });
    expect(promoted.Success).toBe(true);
    expect(promoted.Participant?.Role).toBe('CoHost');
    expect(promoted.Participant?.PromotedToCoHostAt).toBeDefined();
  });

  it('executes Host/Co-Host MuteParticipant, MuteAll, RequestUnmute, StopVideo, LockMeeting, and Ban', async () => {
    // Promote coHost first
    await ExecutePromoteToCoHost(provider, hostUser, {
      MeetingID: 'mtg-1',
      ParticipantID: 'p-cohost',
      Promote: true,
    });

    const deniedMute = await ExecuteHostMuteParticipant(
      provider,
      attendeeUser,
      { MeetingID: 'mtg-1', TargetIdentity: 'user-' + coHostUser.ID, Muted: true },
      lkService,
    );
    expect(deniedMute.Success).toBe(false);

    const coHostMute = await ExecuteHostMuteParticipant(
      provider,
      coHostUser,
      { MeetingID: 'mtg-1', TargetIdentity: `user-${attendeeUser.ID}`, Muted: true },
      lkService,
    );
    expect(coHostMute.Success).toBe(true);
    expect(lkService.MuteParticipantAudio).toHaveBeenCalledWith('mj-mtg-product-sync', `user-${attendeeUser.ID}`, true);

    const muteAll = await ExecuteHostMuteAll(provider, hostUser, 'mtg-1', lkService);
    expect(muteAll.Success).toBe(true);
    expect(muteAll.MutedIdentities).not.toContain(`user-${hostUser.ID}`);
    expect(muteAll.MutedIdentities).toContain(`user-${attendeeUser.ID}`);

    const reqUnmute = await ExecuteRequestParticipantUnmute(
      provider,
      coHostUser,
      { MeetingID: 'mtg-1', TargetIdentity: `user-${attendeeUser.ID}` },
      lkService,
    );
    expect(reqUnmute.Success).toBe(true);
    expect(lkService.RequestParticipantUnmute).toHaveBeenCalledWith(
      'mj-mtg-product-sync',
      `user-${attendeeUser.ID}`,
      `user-${coHostUser.ID.toLowerCase()}`,
    );

    const stopVideo = await ExecuteStopParticipantVideo(
      provider,
      coHostUser,
      { MeetingID: 'mtg-1', TargetIdentity: `user-${attendeeUser.ID}` },
      lkService,
    );
    expect(stopVideo.Success).toBe(true);
    expect(lkService.StopParticipantVideo).toHaveBeenCalledWith('mj-mtg-product-sync', `user-${attendeeUser.ID}`);

    const lockRes = await ExecuteLockMeeting(provider, coHostUser, { MeetingID: 'mtg-1', LockState: 'Locked' }, lkService);
    expect(lockRes.Success).toBe(true);
    expect(lockRes.Meeting?.LockState).toBe('Locked');
    expect(lkService.UpdateRoomLockState).toHaveBeenCalledWith('mj-mtg-product-sync', 'Locked', 'MagicLink');

    // Host cannot be banned
    const banHost = await ExecuteRemoveAndBanParticipant(
      provider,
      coHostUser,
      { MeetingID: 'mtg-1', TargetParticipantID: 'p-host' },
      lkService,
    );
    expect(banHost.Success).toBe(false);

    // Attendee ban marks BannedAt and evicts from LiveKit room
    const banAttendee = await ExecuteRemoveAndBanParticipant(
      provider,
      coHostUser,
      { MeetingID: 'mtg-1', TargetParticipantID: 'p-att', TargetIdentity: `user-${attendeeUser.ID}` },
      lkService,
    );
    expect(banAttendee.Success).toBe(true);
    expect(store.participants.find((p) => p.ID === 'p-att')?.BannedAt).not.toBeNull();
    expect(lkService.RemoveParticipant).toHaveBeenCalledWith('mj-mtg-product-sync', `user-${attendeeUser.ID}`);
  });

  it('allows only original HostUserID to reclaim Host authority and demote CoHosts when requested', async () => {
    await ExecutePromoteToCoHost(provider, hostUser, {
      MeetingID: 'mtg-1',
      ParticipantID: 'p-cohost',
      Promote: true,
    });

    const outsiderReclaim = await ExecuteReclaimHost(provider, coHostUser, 'mtg-1', true);
    expect(outsiderReclaim.Success).toBe(false);

    const hostReclaim = await ExecuteReclaimHost(provider, hostUser, 'mtg-1', true);
    expect(hostReclaim.Success).toBe(true);
    expect(hostReclaim.ClientToken).toContain('host');
    expect(store.participants.find((p) => p.ID === 'p-cohost')?.Role).toBe('Attendee');
  });

  it('makes the default Meet Now invitation usable by its intended guest', async () => {
    const anonymousUser = makeUser('273910DF-28F1-45C1-A8F8-6E9AD8E5F008', 'Anonymous');
    const created = await ExecuteCreateInstantMeeting(provider, hostUser);
    expect(created.Success).toBe(true);
    const guest = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: created.Meeting!.JoinCode!, DisplayName: 'Guest' },
      { systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(guest.ErrorCode).not.toBe('MAGIC_LINK_REQUIRED');
  });

  it('includes directly joined guests in Mute All and surfaces partial failures', async () => {
    store.participants.push(
      makeParticipant(store, { ID: 'direct-one', UserID: null, ExternalName: 'Guest', Role: 'Guest', JoinedAt: new Date() }),
    );
    const result = await ExecuteHostMuteAll(provider, hostUser, 'mtg-1', lkService);
    expect(result.MutedIdentities).toContain('guest-direct-direct-one');

    vi.mocked(lkService.MuteAllParticipantsAudio).mockResolvedValueOnce({
      Success: false,
      MutedIdentities: ['guest-direct-direct-one'],
      FailedIdentities: [{ Identity: 'user-att-1', ErrorMessage: 'No audio track' }],
      ErrorMessage: 'Failed to mute 1 participant(s): user-att-1',
    });
    const partial = await ExecuteHostMuteAll(provider, hostUser, 'mtg-1', lkService);
    expect(partial.Success).toBe(false);
    expect(partial.FailedIdentities).toHaveLength(1);
    expect(partial.ErrorMessage).toContain('user-att-1');
  });

  it('starts automatic recording for instant meetings and fails accurately if recording startup fails', async () => {
    tokenMocks.startRecording.mockClear();
    const ok = await ExecuteCreateInstantMeeting(provider, hostUser, {
      Title: 'Recorded Sync',
      RecordingPolicy: 'Automatic',
    });
    expect(ok.Success).toBe(true);
    expect(tokenMocks.startRecording).toHaveBeenCalledTimes(1);

    tokenMocks.startRecording.mockRejectedValueOnce(new Error('Storage unavailable'));
    const failed = await ExecuteCreateInstantMeeting(provider, hostUser, {
      Title: 'Broken Rec Sync',
      RecordingPolicy: 'Automatic',
    });
    expect(failed.Success).toBe(false);
    expect(failed.ErrorMessage).toContain('Storage unavailable');
    const savedBroken = store.meetings.find((m) => m.Title === 'Broken Rec Sync');
    expect(savedBroken?.Status).toBe('Cancelled');
    expect(savedBroken?.RecordingPolicy).toBe('Allowed');
  });

  it('fails CreateInstantMeeting when host participant persistence fails', async () => {
    const badHost = makeParticipant(store, { Save: vi.fn(async () => false) });
    vi.mocked(provider.GetEntityObject)
      .mockResolvedValueOnce({
        ID: 'mtg-bad-host',
        Title: '',
        HostUserID: '',
        RoomName: '',
        Status: 'Live',
        Save: vi.fn(async () => true),
        Delete: vi.fn(async () => true),
      } as unknown as MJMeetingEntity)
      .mockResolvedValueOnce(badHost);
    const res = await ExecuteCreateInstantMeeting(provider, hostUser, { Title: 'Bad Host' });
    expect(res.Success).toBe(false);
  });

  it('enforces Disabled and HostOnly screen-share policies across participants', async () => {
    store.participants.push(
      makeParticipant(store, { ID: 'p-att-share', UserID: attendeeUser.ID, Role: 'Attendee', CanShareScreen: true }),
    );
    const disabledRes = await ExecuteUpdateMeetingScreenSharePolicy(
      provider,
      hostUser,
      { MeetingID: 'mtg-1', ScreenSharePolicy: 'Disabled' },
      lkService,
    );
    expect(disabledRes.Success).toBe(true);
    expect(disabledRes.Meeting?.ScreenSharePolicy).toBe('Disabled');
    expect(store.participants.find((p) => p.ID === 'p-att-share')?.CanShareScreen).toBe(false);

    const grantRes = await ExecuteSetParticipantScreenSharePermission(
      provider,
      hostUser,
      { MeetingID: 'mtg-1', ParticipantID: 'p-att-share', CanShareScreen: true },
      lkService,
    );
    expect(grantRes.Success).toBe(true);
    expect(store.participants.find((p) => p.ID === 'p-att-share')?.CanShareScreen).toBe(true);
    expect(lkService.SetParticipantScreenSharePermission).toHaveBeenCalled();
  });

  it('A-P1-3: rejects Passcode access policy without a passcode in Create, Instant, Update, and ClearPasscode', async () => {
    const createNoPasscode = await ExecuteCreateMeeting(provider, hostUser, {
      Title: 'No Passcode',
      AccessPolicy: 'Passcode',
    });
    expect(createNoPasscode.Success).toBe(false);
    expect(createNoPasscode.ErrorMessage).toMatch(/passcode/i);

    const instantNoPasscode = await ExecuteCreateInstantMeeting(provider, hostUser, {
      Title: 'Instant No Passcode',
      AccessPolicy: 'Passcode',
    });
    expect(instantNoPasscode.Success).toBe(false);
    expect(instantNoPasscode.ErrorMessage).toMatch(/passcode/i);

    store.meetings[0].AccessPolicy = 'Passcode';
    store.meetings[0].PasscodeHash = HashMeetingPasscode('secret-42');
    const clearWhilePasscode = await ExecuteUpdateMeeting(provider, hostUser, {
      MeetingID: 'mtg-1',
      ClearPasscode: true,
    });
    expect(clearWhilePasscode.Success).toBe(false);
    expect(clearWhilePasscode.ErrorMessage).toMatch(/passcode/i);
  });

  it('H3: UpdateMeeting RemoveAgentIDs deletes the replaced scheduled agent (Participants alone only upserts)', async () => {
    const remove = vi.fn(async () => true);
    store.participants.push(makeParticipant(store, { ID: 'p-agent', AgentID: 'AGENT-SAGE', Role: 'Agent', Delete: remove }));
    const keep = vi.fn(async () => true);
    store.participants.push(makeParticipant(store, { ID: 'p-agent-2', AgentID: 'AGENT-COACH', Role: 'Agent', Delete: keep }));
    const res = await ExecuteUpdateMeeting(provider, hostUser, { MeetingID: 'mtg-1', RemoveAgentIDs: ['agent-sage'] });
    expect(res.Success).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
    expect(keep).not.toHaveBeenCalled();
  });

  it('rejects an update when participant persistence fails', async () => {
    const rejected = makeParticipant(store, {
      Save: vi.fn(async () => false),
    });
    vi.mocked(provider.GetEntityObject).mockResolvedValueOnce(rejected);

    const result = await ExecuteUpdateMeeting(provider, hostUser, {
      MeetingID: 'mtg-1',
      Participants: [{ UserID: 'new-user', Role: 'Attendee' }],
    });

    expect(result.Success).toBe(false);
  });

  it('H8-R2: a failed replacement agent save never deletes the previously working scheduled agent', async () => {
    const remove = vi.fn(async () => true);
    store.participants.push(makeParticipant(store, { ID: 'p-agent', AgentID: 'AGENT-SAGE', Role: 'Agent', Delete: remove }));
    const rejected = makeParticipant(store, { Save: vi.fn(async () => false) });
    Reflect.set(rejected, 'LatestResult', { CompleteMessage: 'Insert denied' });
    vi.mocked(provider.GetEntityObject).mockResolvedValueOnce(rejected);

    const result = await ExecuteUpdateMeeting(provider, hostUser, {
      MeetingID: 'mtg-1',
      Participants: [{ AgentID: 'AGENT-COACH', Role: 'Agent' }],
      RemoveAgentIDs: ['AGENT-SAGE'],
    });

    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toContain('Insert denied');
    expect(remove).not.toHaveBeenCalled();
  });

  it('H3: a failed agent removal fails the update with its reason', async () => {
    const remove = vi.fn(async () => false);
    const agent = makeParticipant(store, { ID: 'p-agent', AgentID: 'AGENT-SAGE', Role: 'Agent', Delete: remove });
    Reflect.set(agent, 'LatestResult', { CompleteMessage: 'Delete denied' });
    store.participants.push(agent);
    const res = await ExecuteUpdateMeeting(provider, hostUser, { MeetingID: 'mtg-1', RemoveAgentIDs: ['AGENT-SAGE'] });
    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toBe('Delete denied');
  });

  it('B-P1-4: broadcasts RoleUpdated moderation event on PromoteToCoHost', async () => {
    const promoted = await ExecutePromoteToCoHost(
      provider,
      hostUser,
      { MeetingID: 'mtg-1', ParticipantID: 'p-cohost', Promote: true },
      undefined,
      lkService,
    );
    expect(promoted.Success).toBe(true);
    expect(lkService.BroadcastModerationEvent).toHaveBeenCalledWith(
      'mj-mtg-product-sync',
      expect.objectContaining({
        Action: 'RoleUpdated',
        TargetIdentity: `user-${coHostUser.ID.toLowerCase()}`,
        Role: 'CoHost',
      }),
    );
  });
});

describe('ResolveStartMeetingAgentTurnSettings (H3-R2: scheduled agent behavior at start)', () => {
  it('defaults to Active / Auto when omitted', () => {
    expect(ResolveStartMeetingAgentTurnSettings()).toEqual({ TurnMode: 'Active', TurnAddressing: 'Auto' });
    expect(ResolveStartMeetingAgentTurnSettings(null)).toEqual({ TurnMode: 'Active', TurnAddressing: 'Auto' });
  });

  it('passes valid bridge values through (On Cue, Silent Scribe, Co-Host)', () => {
    expect(ResolveStartMeetingAgentTurnSettings({ AgentTurnMode: 'Passive', AgentTurnAddressing: 'Auto' })).toEqual({ TurnMode: 'Passive', TurnAddressing: 'Auto' });
    expect(ResolveStartMeetingAgentTurnSettings({ AgentTurnMode: 'Passive', AgentTurnAddressing: 'Regex' })).toEqual({ TurnMode: 'Passive', TurnAddressing: 'Regex' });
    expect(ResolveStartMeetingAgentTurnSettings({ AgentTurnMode: 'Hybrid', AgentTurnAddressing: 'Auto' })).toEqual({ TurnMode: 'Hybrid', TurnAddressing: 'Auto' });
  });

  it('ignores unknown values instead of passing them to the bridge', () => {
    expect(ResolveStartMeetingAgentTurnSettings({ AgentTurnMode: 'Observer', AgentTurnAddressing: 'Explicit' })).toEqual({ TurnMode: 'Active', TurnAddressing: 'Auto' });
  });
});
