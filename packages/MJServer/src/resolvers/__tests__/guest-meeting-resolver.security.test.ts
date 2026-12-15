import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type {
  MJMeetingEntity,
  MJMeetingParticipantEntity,
  MJMeetingWaitingRoomEntryEntity,
} from '@memberjunction/core-entities';

const mocks = vi.hoisted(() => ({
  assertConfigured: vi.fn((): void => undefined),
  mintToken: vi.fn(async (params: { RoomName: string; Identity: string; Role?: string; TtlSeconds?: number }) => ({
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

vi.mock('@memberjunction/livekit-room-server', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/livekit-room-server')>('@memberjunction/livekit-room-server');
  return {
    ...actual,
    LiveKitTokenService: class {
      IsConfigured = true;
      AssertConfigured = mocks.assertConfigured;
      MintToken = mocks.mintToken;
    },
  };
});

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
    public CreateInvite = mocks.createInvite;
  },
}));

import {
  GenerateUniqueJoinCode,
  GUEST_LIVEKIT_TOKEN_TTL_SECONDS,
  GuestBanTracker,
  HashMeetingPasscode,
  VerifyMeetingPasscode,
  PasscodeRateLimiter,
  JOIN_CODE_LENGTH,
  PASSCODE_CLIENT_MAX_ATTEMPTS,
  PASSCODE_MEETING_MAX_ATTEMPTS,
  PASSCODE_RATE_WINDOW_MS,
} from '../meetings/meetingSecurityHelpers.js';
import {
  AdmitAllWaitingRoomOp,
  AdmitWaitingRoomEntryOp,
  DenyWaitingRoomEntryOp,
  HasMeetingResourceScope,
  PollGuestAdmissionStatusOp,
  PostWaitingRoomLobbyMessageOp,
  RequestWaitingRoomAdmissionOp,
  ResolveGuestMeetingPreviewOp,
  StartGuestMeetingSessionOp,
} from '../meetings/guestMeetingOperations.js';
import { MagicLinkKeyManager } from '../../auth/magicLink/MagicLinkKeys.js';

interface InMemoryMeetingStore {
  meetings: MJMeetingEntity[];
  participants: MJMeetingParticipantEntity[];
  waitingRoomEntries: MJMeetingWaitingRoomEntryEntity[];
}

function makeUser(id: string, name: string, isMagicLinkAnonymous = false): UserInfo {
  const user: Partial<UserInfo> = {
    ID: id,
    Name: name,
    Email: `${id.toLowerCase()}@example.com`,
    IsMagicLinkAnonymous: isMagicLinkAnonymous,
  };
  return user as UserInfo;
}

function createMeetingRecord(overrides: Partial<MJMeetingEntity>): MJMeetingEntity {
  const record: Partial<MJMeetingEntity> = {
    ID: '11111111-1111-4111-8111-111111111111',
    Title: 'External Guest Design Review',
    Description: 'Design walkthrough',
    HostUserID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    RoomName: 'mj-mtg-secret-room-id',
    Status: 'Live',
    AllowPhoneDialIn: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    JoinCode: 'ABCD234567',
    AccessPolicy: 'Passcode',
    WaitingRoomEnabled: true,
    PasscodeHash: HashMeetingPasscode('secret-42'),
    ScreenSharePolicy: 'Everyone',
    LockState: 'Unlocked',
    Save: vi.fn(async () => true),
    ...overrides,
  };
  return record as MJMeetingEntity;
}

function createWaitingRoomEntryRecord(
  store: InMemoryMeetingStore,
  overrides: Partial<MJMeetingWaitingRoomEntryEntity>,
): MJMeetingWaitingRoomEntryEntity {
  const entry: Partial<MJMeetingWaitingRoomEntryEntity> = {
    ID: `wr-${store.waitingRoomEntries.length + 1}`,
    MeetingID: store.meetings[0]?.ID ?? '11111111-1111-4111-8111-111111111111',
    GuestDisplayName: 'External Guest',
    GuestEmail: 'guest@external.example',
    Status: 'Waiting',
    SessionNonceHash: '',
    LobbyMessagesJSON: '[]',
    RequestedAt: new Date(),
    Save: vi.fn(async () => {
      if (!store.waitingRoomEntries.some((e) => e.ID === entry.ID)) {
        store.waitingRoomEntries.push(entry as MJMeetingWaitingRoomEntryEntity);
      }
      return true;
    }),
    ...overrides,
  };
  return entry as MJMeetingWaitingRoomEntryEntity;
}

function createParticipantRecord(
  store: InMemoryMeetingStore,
  overrides: Partial<MJMeetingParticipantEntity>,
): MJMeetingParticipantEntity {
  const participant: Partial<MJMeetingParticipantEntity> = {
    ID: `part-${store.participants.length + 1}`,
    MeetingID: store.meetings[0]?.ID ?? '11111111-1111-4111-8111-111111111111',
    Role: 'Guest',
    InviteStatus: 'Accepted',
    CanShareScreen: true,
    BannedAt: null,
    Save: vi.fn(async () => {
      if (!store.participants.some((p) => p.ID === participant.ID)) {
        store.participants.push(participant as MJMeetingParticipantEntity);
      }
      return true;
    }),
    ...overrides,
  };
  return participant as MJMeetingParticipantEntity;
}

function createStoreProvider(store: InMemoryMeetingStore): IMetadataProvider {
  const matchFilter = <T extends { ID?: string; JoinCode?: string | null; MeetingID?: string; ExternalEmail?: string | null; BannedAt?: Date | null; Status?: string }>(
    rows: T[],
    filter: string | undefined,
  ): T[] => {
    if (!filter) {
      return rows;
    }
    return rows.filter((row) => {
      const idMatch = filter.match(/\bID\s*=\s*'([^']+)'/i);
      if (idMatch && row.ID?.toLowerCase() !== idMatch[1].toLowerCase()) {
        return false;
      }
      const codeMatch = filter.match(/JoinCode\s*=\s*'([^']+)'/i);
      if (codeMatch && (row.JoinCode ?? '').toUpperCase() !== codeMatch[1].toUpperCase()) {
        return false;
      }
      const mtgMatch = filter.match(/MeetingID\s*=\s*'([^']+)'/i);
      if (mtgMatch && row.MeetingID?.toLowerCase() !== mtgMatch[1].toLowerCase()) {
        return false;
      }
      const emailMatch = filter.match(/ExternalEmail\s*=\s*'([^']+)'/i);
      if (emailMatch && (row.ExternalEmail ?? '').toLowerCase() !== emailMatch[1].toLowerCase()) {
        return false;
      }
      if (/BannedAt\s+IS\s+NOT\s+NULL/i.test(filter) && row.BannedAt == null) {
        return false;
      }
      const statusMatch = filter.match(/Status\s*=\s*'([^']+)'/i);
      if (statusMatch && row.Status !== statusMatch[1]) {
        return false;
      }
      return true;
    });
  };

  const mockRunView = {
    RunView: vi.fn(async (params: RunViewParams) => {
      switch (params.EntityName) {
        case 'MJ: Meetings':
          return { Success: true, Results: matchFilter(store.meetings, params.ExtraFilter) };
        case 'MJ: Meeting Participants':
          return { Success: true, Results: matchFilter(store.participants, params.ExtraFilter) };
        case 'MJ: Meeting Waiting Room Entries':
          return { Success: true, Results: matchFilter(store.waitingRoomEntries, params.ExtraFilter) };
        default:
          return { Success: true, Results: [] };
      }
    }),
  };

  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(mockRunView as unknown as RunView);

  const provider: Partial<IMetadataProvider> = {
    GetEntityObject: vi.fn(async <T>(entityName: string): Promise<T> => {
      if (entityName === 'MJ: Meeting Waiting Room Entries') {
        return createWaitingRoomEntryRecord(store, {}) as T;
      }
      if (entityName === 'MJ: Meeting Participants') {
        return createParticipantRecord(store, {}) as T;
      }
      throw new Error(`Unexpected GetEntityObject: ${entityName}`);
    }),
  };
  return provider as IMetadataProvider;
}

describe('GuestMeetingResolver Security Boundaries & Waiting Room (REQ-7.2, REQ-7.3)', () => {
  let store: InMemoryMeetingStore;
  let provider: IMetadataProvider;
  const hostUser = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Alice Host');
  const otherUser = makeUser('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Mallory Outsider');
  const anonymousUser = {
    ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
    Name: 'Anonymous',
    Email: 'anonymous@mj.local',
    IsMagicLinkAnonymous: true,
  } as unknown as UserInfo;

  beforeEach(() => {
    vi.restoreAllMocks();
    PasscodeRateLimiter.Instance.ResetForTesting();
    GuestBanTracker.Instance.ResetForTesting();
    mocks.assertConfigured.mockClear();
    mocks.mintToken.mockClear();
    MagicLinkKeyManager.Instance.Initialize();
    store = {
      meetings: [createMeetingRecord({})],
      participants: [],
      waitingRoomEntries: [],
    };
    provider = createStoreProvider(store);
  });

  it('generates a collision-safe 10-character JoinCode and fails closed when collisions exhaust retries', async () => {
    const code = await GenerateUniqueJoinCode(hostUser, provider);
    expect(code).toBeDefined();
    expect(code!.length).toBe(JOIN_CODE_LENGTH);
    expect(/^[A-HJ-NP-Z2-9]{10}$/.test(code!)).toBe(true);

    // Force RunView to always report a collision -> returns undefined
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async () => ({ Success: true, Results: [{ ID: 'collision-id' }] })),
    } as unknown as RunView);
    const exhausted = await GenerateUniqueJoinCode(hostUser, provider);
    expect(exhausted).toBeUndefined();
  });

  it('hashes passcodes with salted scrypt and verifies in constant time', () => {
    const hashA = HashMeetingPasscode('948271');
    const hashB = HashMeetingPasscode('948271');
    expect(hashA).not.toBe(hashB); // unique salts
    expect(hashA.startsWith('scrypt$')).toBe(true);
    expect(VerifyMeetingPasscode('948271', hashA)).toBe(true);
    expect(VerifyMeetingPasscode('000000', hashA)).toBe(false);
    expect(() => HashMeetingPasscode('12')).toThrow();
  });

  it('enforces dual-key passcode rate limiting across single IP and distributed IPs', () => {
    const limiter = PasscodeRateLimiter.Instance;
    const baseMs = 1_700_000_000_000; // deterministic baseline epoch ms
    const meetingID = store.meetings[0].ID;

    for (let i = 0; i < PASSCODE_CLIENT_MAX_ATTEMPTS - 1; i++) {
      expect(limiter.RecordFailure('203.0.113.10', meetingID, baseMs + i).Allowed).toBe(true);
    }
    const clientBlocked = limiter.RecordFailure('203.0.113.10', meetingID, baseMs + PASSCODE_CLIENT_MAX_ATTEMPTS);
    expect(clientBlocked.Allowed).toBe(false);
    expect(clientBlocked.Reason).toBe('client_rate_limited');

    // Different IPs trigger aggregate meeting lockout once PASSCODE_MEETING_MAX_ATTEMPTS is reached
    const remainingToAggregate = PASSCODE_MEETING_MAX_ATTEMPTS - PASSCODE_CLIENT_MAX_ATTEMPTS;
    for (let i = 0; i < remainingToAggregate; i++) {
      limiter.RecordFailure(`198.51.100.${i + 1}`, meetingID, baseMs + PASSCODE_CLIENT_MAX_ATTEMPTS + i);
    }
    const freshIpCheck = limiter.Check('192.0.2.99', meetingID, baseMs + PASSCODE_MEETING_MAX_ATTEMPTS);
    expect(freshIpCheck.Allowed).toBe(false);
    expect(freshIpCheck.Reason).toBe('meeting_rate_limited');

    // Window expiry unlocks after PASSCODE_RATE_WINDOW_MS
    const afterWindowCheck = limiter.Check('192.0.2.99', meetingID, baseMs + PASSCODE_RATE_WINDOW_MS + 100);
    expect(afterWindowCheck.Allowed).toBe(true);
  });

  it('strips sensitive room/passcode fields in ResolveGuestMeetingPreview and denies uninvited AuthenticatedOnly rooms', async () => {
    const preview = await ResolveGuestMeetingPreviewOp(provider, {
      joinCode: 'abcd-2345-67',
      systemUserOverride: hostUser,
    });
    expect(preview.Success).toBe(true);
    expect(preview.MeetingID).toBe(store.meetings[0].ID);
    expect(preview.RequiresPasscode).toBe(true);
    expect(preview.WaitingRoomEnabled).toBe(true);
    expect('PasscodeHash' in preview).toBe(false);
    expect('RoomName' in preview).toBe(false);

    store.meetings[0].AccessPolicy = 'AuthenticatedOnly';
    const denied = await ResolveGuestMeetingPreviewOp(provider, {
      joinCode: 'ABCD234567',
      systemUserOverride: hostUser,
    });
    expect(denied.Success).toBe(false);
    expect(denied.ErrorCode).toBe('EXTERNAL_ACCESS_DISABLED');
  });

  it('issues scoped MagicLink session but ZERO LiveKit JWT in StartGuestMeetingSession while WaitingRoomEnabled is true', async () => {
    const session = await StartGuestMeetingSessionOp(
      provider,
      {
        JoinCode: 'ABCD234567',
        DisplayName: 'Clara Guest',
        GuestEmail: 'clara@external.org',
        Passcode: 'secret-42',
      },
      { clientIp: '203.0.113.5', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );

    expect(session.Success).toBe(true);
    expect(session.SessionToken).toBeTruthy();
    expect(session.RequiresWaitingRoom).toBe(true);
    expect(session.RecordingPolicy).toBe('Allowed');
    expect(session.LiveKitToken).toBeUndefined();
    expect(session.RoomName).toBeUndefined();
    expect(mocks.mintToken).not.toHaveBeenCalled();

    // A-P0-1: Verify signed JWT uses shared Anonymous principal email, NEVER self-reported GuestEmail
    const jwtParts = session.SessionToken!.split('.');
    const verified = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8')) as {
      email?: string;
      iss?: string;
      aud?: string;
    };
    expect(verified.email).toBe('anonymous@mj.local');
    expect(verified.email).not.toBe('clara@external.org');
    expect(verified.iss).toBe('https://api.example.com');

    const wrongMeetingToken = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', Passcode: 'wrong-passcode' },
      { clientIp: '203.0.113.5', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(wrongMeetingToken.Success).toBe(false);
    expect(wrongMeetingToken.ErrorCode).toBe('INVALID_PASSCODE');
  });

  it('enforces MagicLinkScope cross-meeting isolation and ZERO LiveKit JWT until Host admits the guest', async () => {
    const meetingID = store.meetings[0].ID;
    const validScope = [{ resourceType: 'MJ: Meetings', resourceId: meetingID }];
    const wrongMeetingScope = [{ resourceType: 'MJ: Meetings', resourceId: '99999999-9999-4999-8999-999999999999' }];
    const wrongResourceTypeScope = [{ resourceType: 'Artifacts', resourceId: meetingID }];

    expect(HasMeetingResourceScope(validScope, meetingID)).toBe(true);
    expect(HasMeetingResourceScope(wrongMeetingScope, meetingID)).toBe(false);
    expect(HasMeetingResourceScope(wrongResourceTypeScope, meetingID)).toBe(false);

    // 1. Guest requests admission into Waiting Room
    const reqResult = await RequestWaitingRoomAdmissionOp(
      provider,
      {
        MeetingID: meetingID,
        DisplayName: 'Clara Guest',
        GuestEmail: 'clara@external.org',
      },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(reqResult.Success).toBe(true);
    expect(reqResult.Status).toBe('Waiting');
    expect(reqResult.EntryID).toBeTruthy();
    expect(reqResult.SessionNonce).toBeTruthy();
    expect(reqResult.LiveKitToken).toBeUndefined();
    expect(mocks.mintToken).not.toHaveBeenCalled();

    // 2. Guest posts a lobby message to the Host
    const msgResult = await PostWaitingRoomLobbyMessageOp(
      provider,
      {
        EntryID: reqResult.EntryID!,
        SessionNonce: reqResult.SessionNonce!,
        Body: 'Hi Alice, external reviewer here!',
      },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(msgResult.Success).toBe(true);
    expect(msgResult.LobbyMessages).toHaveLength(1);
    expect(msgResult.LobbyMessages?.[0].SenderRole).toBe('Guest');

    // 3. Cross-meeting MagicLink token cannot poll another meeting's Waiting Room entry
    const crossScopePoll = await PollGuestAdmissionStatusOp(
      provider,
      { EntryID: reqResult.EntryID!, SessionNonce: reqResult.SessionNonce! },
      { magicLinkScopes: wrongMeetingScope, systemUserOverride: hostUser },
    );
    expect(crossScopePoll.Success).toBe(false);
    expect(crossScopePoll.ErrorCode).toBe('SCOPE_REFUSED');

    // 4. Invalid nonce is rejected even with valid scope
    const badNoncePoll = await PollGuestAdmissionStatusOp(
      provider,
      { EntryID: reqResult.EntryID!, SessionNonce: 'tampered-nonce' },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(badNoncePoll.Success).toBe(false);
    expect(badNoncePoll.ErrorCode).toBe('INVALID_NONCE');

    // 5. While Waiting, PollGuestAdmissionStatus NEVER mints a LiveKit JWT
    const waitingPoll = await PollGuestAdmissionStatusOp(
      provider,
      { EntryID: reqResult.EntryID!, SessionNonce: reqResult.SessionNonce! },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(waitingPoll.Success).toBe(true);
    expect(waitingPoll.Status).toBe('Waiting');
    expect(waitingPoll.LiveKitToken).toBeUndefined();
    expect(mocks.mintToken).not.toHaveBeenCalled();

    // 6. Unauthorized outsider cannot admit guest
    const nonHostAdmit = await AdmitWaitingRoomEntryOp(
      provider,
      otherUser,
      { EntryID: reqResult.EntryID! },
      hostUser,
    );
    expect(nonHostAdmit.Success).toBe(false);
    expect(nonHostAdmit.ErrorCode).toBe('UNAUTHORIZED');

    // 7. Host admits guest -> Waiting Room status flips to Admitted and Guest MeetingParticipant row is created
    const hostAdmit = await AdmitWaitingRoomEntryOp(
      provider,
      hostUser,
      { EntryID: reqResult.EntryID!, Note: 'Welcome aboard!' },
      hostUser,
    );
    expect(hostAdmit.Success).toBe(true);
    expect(hostAdmit.Status).toBe('Admitted');
    expect(store.participants).toHaveLength(1);
    expect(store.participants[0].Role).toBe('Guest');

    // 8. Polling AFTER admission now returns a scoped LiveKit JWT for guest-<entryId>
    const admittedPoll = await PollGuestAdmissionStatusOp(
      provider,
      { EntryID: reqResult.EntryID!, SessionNonce: reqResult.SessionNonce! },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(admittedPoll.Success).toBe(true);
    expect(admittedPoll.Status).toBe('Admitted');
    expect(admittedPoll.LiveKitToken).toContain(`guest-${reqResult.EntryID!.toLowerCase()}`);
    expect(admittedPoll.RoomName).toBe('mj-mtg-secret-room-id');
    expect(mocks.mintToken).toHaveBeenCalledTimes(1);
  });

  it('supports AdmitAllWaitingRoom and DenyWaitingRoomEntry with Ban blocking future joins', async () => {
    const meetingID = store.meetings[0].ID;
    const scope = [{ resourceType: 'MJ: Meetings', resourceId: meetingID }];
    const g1 = await RequestWaitingRoomAdmissionOp(
      provider,
      { MeetingID: meetingID, DisplayName: 'Guest One', GuestEmail: 'g1@ext.test' },
      { magicLinkScopes: scope, systemUserOverride: hostUser },
    );
    const g2 = await RequestWaitingRoomAdmissionOp(
      provider,
      { MeetingID: meetingID, DisplayName: 'Banned Guest', GuestEmail: 'banned@ext.test' },
      { magicLinkScopes: scope, systemUserOverride: hostUser },
    );

    const denyBanned = await DenyWaitingRoomEntryOp(
      provider,
      hostUser,
      { EntryID: g2.EntryID!, Ban: true, Note: 'Unauthorized external domain' },
      hostUser,
    );
    expect(denyBanned.Success).toBe(true);
    expect(denyBanned.Status).toBe('Denied');

    const admittedAll = await AdmitAllWaitingRoomOp(provider, hostUser, meetingID, hostUser);
    expect(admittedAll.map((e) => e.ID)).toEqual([g1.EntryID]);

    // Banned email is immediately refused on subsequent session attempts
    const rejoinBlocked = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', GuestEmail: 'banned@ext.test', Passcode: 'secret-42' },
      { clientIp: '203.0.113.88', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(rejoinBlocked.Success).toBe(false);
    expect(rejoinBlocked.ErrorCode).toBe('BANNED');
  });

  it('keeps the entry Waiting when participant creation fails', async () => {
    const entry = createWaitingRoomEntryRecord(store, {});
    store.waitingRoomEntries.push(entry);
    const participant = createParticipantRecord(store, { Save: vi.fn(async () => false) });
    vi.mocked(provider.GetEntityObject).mockResolvedValueOnce(participant);
    const result = await AdmitWaitingRoomEntryOp(provider, hostUser, { EntryID: entry.ID }, hostUser);
    expect(result.Success).toBe(false);
    expect(entry.Status).toBe('Waiting');
    expect(entry.Save).not.toHaveBeenCalled();
  });

  it('serializes concurrent AdmitWaitingRoomEntry calls and creates only one participant', async () => {
    const entry = createWaitingRoomEntryRecord(store, {});
    store.waitingRoomEntries.push(entry);
    const [r1, r2] = await Promise.all([
      AdmitWaitingRoomEntryOp(provider, hostUser, { EntryID: entry.ID }, hostUser),
      AdmitWaitingRoomEntryOp(provider, hostUser, { EntryID: entry.ID }, hostUser),
    ]);
    expect(r1.Success).toBe(true);
    expect(r2.Success).toBe(true);
    expect(store.participants).toHaveLength(1);
    expect(entry.MeetingParticipantID).toBe(store.participants[0].ID);
  });

  it('fails closed in StartGuestMeetingSession direct join when guest participant Save returns false', async () => {
    store.meetings[0].AccessPolicy = 'Open';
    store.meetings[0].WaitingRoomEnabled = false;
    store.meetings[0].Status = 'Live';
    store.meetings[0].PasscodeHash = null;
    const participant = createParticipantRecord(store, { Save: vi.fn(async () => false) });
    vi.mocked(provider.GetEntityObject).mockResolvedValueOnce(participant);
    const result = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', DisplayName: 'Direct Guest' },
      { clientIp: '203.0.113.90', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(result.Success).toBe(false);
    expect(result.ErrorCode).toBe('SAVE_FAILED');
    expect(result.LiveKitToken).toBeUndefined();
    expect(mocks.mintToken).not.toHaveBeenCalled();
  });

  it('A-P0-1: refuses StartGuestMeetingSession with ANONYMOUS_NOT_CONFIGURED when Anonymous principal is unavailable', async () => {
    const result = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', DisplayName: 'Attacker', GuestEmail: 'ceo@corp.example', Passcode: 'secret-42' },
      { clientIp: '203.0.113.91', systemUserOverride: hostUser },
    );
    expect(result.Success).toBe(false);
    expect(result.ErrorCode).toBe('ANONYMOUS_NOT_CONFIGURED');
    expect(result.SessionToken).toBeUndefined();
  });

  it('A-P0-2: PollGuestAdmissionStatus rejects forged Admitted rows with non-Host DecidedByUserID or cross-meeting MeetingParticipantID', async () => {
    const meetingID = store.meetings[0].ID;
    const validScope = [{ resourceType: 'MJ: Meetings', resourceId: meetingID }];
    const req = await RequestWaitingRoomAdmissionOp(
      provider,
      { MeetingID: meetingID, DisplayName: 'Forger' },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    const entry = store.waitingRoomEntries.find((e) => e.ID === req.EntryID)!;
    // Forged Admitted status without valid Host/CoHost DecidedByUserID
    entry.Status = 'Admitted';
    entry.DecidedByUserID = otherUser.ID;

    const forgedDecider = await PollGuestAdmissionStatusOp(
      provider,
      { EntryID: req.EntryID!, SessionNonce: req.SessionNonce! },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(forgedDecider.Success).toBe(false);
    expect(forgedDecider.ErrorCode).toBe('UNAUTHORIZED');
    expect(forgedDecider.LiveKitToken).toBeUndefined();

    // Valid decider, but MeetingParticipantID points to a DIFFERENT meeting
    const otherMeetingParticipant = createParticipantRecord(store, {
      ID: 'part-other-meeting',
      MeetingID: '99999999-9999-4999-8999-999999999999',
      Role: 'Guest',
    });
    store.participants.push(otherMeetingParticipant);
    entry.DecidedByUserID = hostUser.ID;
    entry.MeetingParticipantID = otherMeetingParticipant.ID;

    const crossMeetingPart = await PollGuestAdmissionStatusOp(
      provider,
      { EntryID: req.EntryID!, SessionNonce: req.SessionNonce! },
      { magicLinkScopes: validScope, systemUserOverride: hostUser },
    );
    expect(crossMeetingPart.Success).toBe(false);
    expect(crossMeetingPart.ErrorCode).toBe('UNAUTHORIZED');
    expect(crossMeetingPart.LiveKitToken).toBeUndefined();
  });

  it('A-P1-2: binds denials and bans to sessionId and clientIp across new GuestEmail values and mints 120s guest LiveKit TTL', async () => {
    const meetingID = store.meetings[0].ID;
    const scope = [{ resourceType: 'MJ: Meetings', resourceId: meetingID }];
    const req = await RequestWaitingRoomAdmissionOp(
      provider,
      { MeetingID: meetingID, DisplayName: 'Guest A', GuestEmail: 'first@ext.test' },
      { magicLinkScopes: scope, sessionId: 'sid-attacker-1', clientIp: '198.51.100.77', systemUserOverride: hostUser },
    );
    expect(req.Success).toBe(true);

    // Deny with Ban = true -> blocks sessionId and clientIp even when guest supplies a fresh email
    await DenyWaitingRoomEntryOp(provider, hostUser, { EntryID: req.EntryID!, Ban: true }, hostUser);

    const retrySameSid = await RequestWaitingRoomAdmissionOp(
      provider,
      { MeetingID: meetingID, DisplayName: 'Guest A Renamed', GuestEmail: 'brandnew@ext.test' },
      { magicLinkScopes: scope, sessionId: 'sid-attacker-1', clientIp: '198.51.100.99', systemUserOverride: hostUser },
    );
    expect(retrySameSid.Success).toBe(false);
    expect(retrySameSid.ErrorCode).toBe('BANNED');

    const retrySameIp = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', DisplayName: 'Guest Fresh Sid', GuestEmail: 'another@ext.test', Passcode: 'secret-42' },
      { sessionId: 'sid-new', clientIp: '198.51.100.77', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(retrySameIp.Success).toBe(false);
    expect(retrySameIp.ErrorCode).toBe('BANNED');

    // Direct join mints guest LiveKit JWT with short 120-second TTL
    store.meetings[0].AccessPolicy = 'Open';
    store.meetings[0].WaitingRoomEnabled = false;
    store.meetings[0].PasscodeHash = null;
    const directRes = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', DisplayName: 'Clean Guest' },
      { sessionId: 'sid-clean', clientIp: '198.51.100.12', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(directRes.Success).toBe(true);
    expect(mocks.mintToken).toHaveBeenCalledWith(
      expect.objectContaining({ TtlSeconds: GUEST_LIVEKIT_TOKEN_TTL_SECONDS }),
    );
    expect(GUEST_LIVEKIT_TOKEN_TTL_SECONDS).toBe(120);
  });

  it('A-P1-3: refuses Passcode meetings that have no PasscodeHash configured', async () => {
    store.meetings[0].AccessPolicy = 'Passcode';
    store.meetings[0].PasscodeHash = null;
    const res = await StartGuestMeetingSessionOp(
      provider,
      { JoinCode: 'ABCD234567', DisplayName: 'Guest', Passcode: 'anything' },
      { clientIp: '203.0.113.55', systemUserOverride: hostUser, anonymousUserOverride: anonymousUser },
    );
    expect(res.Success).toBe(false);
    expect(res.ErrorCode).toBe('PASSCODE_NOT_CONFIGURED');
  });

  it('B-P1-3: ResolveGuestMeetingPreview resolves meeting from magicLinkScopes when neither joinCode nor meetingID is passed', async () => {
    store.meetings[0].AccessPolicy = 'MagicLink';
    const preview = await ResolveGuestMeetingPreviewOp(provider, {
      magicLinkScopes: [{ resourceType: 'MJ: Meetings', resourceId: store.meetings[0].ID }],
      systemUserOverride: hostUser,
    });
    expect(preview.Success).toBe(true);
    expect(preview.MeetingID).toBe(store.meetings[0].ID);
  });
});
