import { randomBytes, randomUUID } from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type {
  MJMeetingEntity,
  MJMeetingParticipantEntity,
  MJMeetingWaitingRoomEntryEntity,
  MJResourceTypeEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
  DirectGuestParticipantIdentity,
  GuestParticipantIdentity,
  LiveKitTokenService,
} from '@memberjunction/livekit-room-server';
import { BuildSessionClaims, GenerateSessionId } from '../../auth/magicLink/magicLinkCore.js';
import { MagicLinkKeyManager } from '../../auth/magicLink/MagicLinkKeys.js';
import { ANONYMOUS_USER_ID, MagicLinkService, ResolveAnonymousPrincipalEmail } from '../../auth/magicLink/MagicLinkService.js';
import type { MagicLinkScopeEntry } from '../../auth/magicLink/types.js';
import { configInfo } from '../../config.js';
import { IsMeetingRoomRecordingActive, IsUserHostOrCoHost } from './meetingHelpers.js';
import {
  BuildMeetingMagicLinkScope,
  GUEST_LIVEKIT_TOKEN_TTL_SECONDS,
  GuestBanTracker,
  HasMeetingResourceScope,
  HashSessionNonce,
  MEETING_MAGIC_LINK_RESOURCE_TYPE,
  NormalizeJoinCode,
  PasscodeRateLimiter,
  VerifyMeetingPasscode,
  VerifySessionNonce,
} from './meetingSecurityHelpers.js';
import type { MeetingMagicLinkScope } from './meetingSecurityHelpers.js';

export { BuildMeetingMagicLinkScope, HasMeetingResourceScope, MEETING_MAGIC_LINK_RESOURCE_TYPE };
export type { MeetingMagicLinkScope };
import type {
  CreateMeetingGuestInviteInput,
  CreateMeetingGuestInviteResult,
  DecideWaitingRoomEntryInput,
  GuestMeetingPreviewType,
  GuestMeetingSessionResult,
  PollGuestAdmissionInput,
  PostWaitingRoomLobbyMessageInput,
  RequestWaitingRoomAdmissionInput,
  StartGuestMeetingSessionInput,
  WaitingRoomAdmissionResult,
  WaitingRoomEntryType,
  WaitingRoomLobbyMessageType,
} from './meetingTypes.js';

/** Lifetime in seconds of an external guest meeting session JWT issued by StartGuestMeetingSession. */
const GUEST_MEETING_SESSION_TTL_SECONDS = 3600; // 1-hour session lifetime limits exposure window

/** Random byte count used for waiting-room session nonces preventing sibling session hijacking. */
const WAITING_ROOM_NONCE_BYTES = 24; // 192 bits of entropy for guest polling authorization

/** Maximum characters accepted per waiting-room lobby chat message body. */
const MAX_LOBBY_MESSAGE_LENGTH = 1000; // prevents unbounded LobbyMessagesJSON growth

/** Maximum lobby chat messages retained on a single waiting-room entry. */
const MAX_LOBBY_MESSAGES_PER_ENTRY = 50; // caps waiting-room lobby transcript length per guest

/** Maximum length for guest display name entries. */
const MAX_GUEST_DISPLAY_NAME_LENGTH = 200; // matches WaitingRoomEntry.GuestDisplayName column width

/** Default invitation expiration in hours when issuing Magic Link guest invites for a meeting. */
const DEFAULT_MEETING_INVITE_HOURS = 24; // 24-hour default invite lifetime

/** Per-entry in-memory serialization mutex so concurrent Admit/Deny calls never create duplicate participants. */
const entryDecisionLocks = new Map<string, Promise<void>>();

async function withEntryDecisionLock<T>(entryID: string, task: () => Promise<T>): Promise<T> {
  const key = entryID.trim().toLowerCase();
  const prev = entryDecisionLocks.get(key) ?? Promise.resolve();
  let releaseCurrent: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = prev.then(() => current);
  entryDecisionLocks.set(key, chained);
  await prev;
  try {
    return await task();
  } finally {
    releaseCurrent();
    if (entryDecisionLocks.get(key) === chained) {
      entryDecisionLocks.delete(key);
    }
  }
}

/** Parses `LobbyMessagesJSON` safely into typed DTO items without failing on legacy/empty values. */
export function ParseWaitingRoomLobbyMessages(raw: string | null | undefined): WaitingRoomLobbyMessageType[] {
  if (!raw || !raw.trim()) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    const items: WaitingRoomLobbyMessageType[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const rec = item as Partial<WaitingRoomLobbyMessageType>;
      if (typeof rec.MessageID === 'string' && typeof rec.Body === 'string') {
        items.push({
          MessageID: rec.MessageID,
          SenderRole: typeof rec.SenderRole === 'string' ? rec.SenderRole : 'Guest',
          SenderName: typeof rec.SenderName === 'string' ? rec.SenderName : 'Guest',
          Body: rec.Body,
          SentAt: typeof rec.SentAt === 'string' ? rec.SentAt : new Date().toISOString(),
        });
      }
    }
    return items;
  } catch {
    return [];
  }
}

function getPrivilegedUser(fallback?: UserInfo): UserInfo {
  const sys = UserCache.Instance?.GetSystemUser();
  if (sys) {
    return sys;
  }
  if (fallback) {
    return fallback;
  }
  throw new Error('System user unavailable for guest meeting server operation.');
}

function resolveAnonymousPrincipalEmail(anonymousOverride?: UserInfo): string | null {
  if (anonymousOverride) {
    const overrideEmail = anonymousOverride.Email?.trim();
    return overrideEmail ? overrideEmail : null;
  }
  return ResolveAnonymousPrincipalEmail();
}

function resolveMeetApplicationID(provider: IMetadataProvider, fallbackMeetingID: string): string {
  const apps = provider?.Applications ?? [];
  const meetApp = apps.find(
    (a) =>
      a.Name?.trim().toLowerCase() === 'meet' ||
      a.Path?.trim().toLowerCase() === 'meet',
  );
  return meetApp?.ID || apps[0]?.ID || fallbackMeetingID;
}

async function isUserIdHostOrCoHostPrivileged(
  meeting: MJMeetingEntity,
  deciderUserID: string | null | undefined,
  provider: IMetadataProvider,
  privilegedUser: UserInfo,
): Promise<boolean> {
  if (!deciderUserID?.trim()) {
    return false;
  }
  if (UUIDsEqual(meeting.HostUserID, deciderUserID)) {
    return true;
  }
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Meeting Participants',
      ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND UserID = '${EscapeSQLString(deciderUserID.trim())}' AND Role IN ('Host', 'CoHost') AND BannedAt IS NULL`,
      Fields: ['ID'],
      MaxRows: 1,
      ResultType: 'simple',
    },
    privilegedUser,
  );
  return Boolean(res.Success && res.Results && res.Results.length > 0);
}

async function loadMeetingByJoinCode(
  joinCode: string,
  provider: IMetadataProvider,
  privilegedUser: UserInfo,
): Promise<MJMeetingEntity | null> {
  const normalized = NormalizeJoinCode(joinCode);
  if (!normalized) {
    return null;
  }
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  const res = await rv.RunView<MJMeetingEntity>(
    {
      EntityName: 'MJ: Meetings',
      ExtraFilter: `JoinCode = '${EscapeSQLString(normalized)}'`,
      ResultType: 'entity_object',
    },
    privilegedUser,
  );
  if (!res.Success) {
    LogError(`[GuestMeeting] loadMeetingByJoinCode RunView failed: ${res.ErrorMessage}`);
    return null;
  }
  return res.Results && res.Results.length > 0 ? res.Results[0] : null;
}

async function loadMeetingByIDPrivileged(
  meetingID: string,
  provider: IMetadataProvider,
  privilegedUser: UserInfo,
): Promise<MJMeetingEntity | null> {
  if (!meetingID?.trim()) {
    return null;
  }
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  const res = await rv.RunView<MJMeetingEntity>(
    {
      EntityName: 'MJ: Meetings',
      ExtraFilter: `ID = '${EscapeSQLString(meetingID.trim())}'`,
      ResultType: 'entity_object',
    },
    privilegedUser,
  );
  if (!res.Success) {
    LogError(`[GuestMeeting] loadMeetingByIDPrivileged RunView failed: ${res.ErrorMessage}`);
    return null;
  }
  return res.Results && res.Results.length > 0 ? res.Results[0] : null;
}

async function isEmailOrUserBannedFromMeeting(
  meetingID: string,
  email: string | undefined,
  provider: IMetadataProvider,
  privilegedUser: UserInfo,
): Promise<boolean> {
  if (!email?.trim()) {
    return false;
  }
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Meeting Participants',
      ExtraFilter: `MeetingID = '${EscapeSQLString(meetingID)}' AND ExternalEmail = '${EscapeSQLString(email.trim())}' AND BannedAt IS NOT NULL`,
      Fields: ['ID'],
      MaxRows: 1,
      ResultType: 'simple',
    },
    privilegedUser,
  );
  return Boolean(res.Success && res.Results && res.Results.length > 0);
}

/**
 * Unauthenticated guest-safe meeting metadata lookup by `JoinCode` or active `MeetingID` (when holding a Magic Link scope).
 * Deliberately strips sensitive fields (`PasscodeHash`, `RoomName`, host email, participant roster, LiveKit JWT).
 */
export async function ResolveGuestMeetingPreviewOp(
  provider: IMetadataProvider,
  args: {
    joinCode?: string;
    meetingID?: string;
    magicLinkScopes?: readonly MagicLinkScopeEntry[];
    systemUserOverride?: UserInfo;
  },
): Promise<GuestMeetingPreviewType> {
  try {
    const sysUser = getPrivilegedUser(args.systemUserOverride);
    let meeting: MJMeetingEntity | null = null;
    if (args.joinCode?.trim()) {
      meeting = await loadMeetingByJoinCode(args.joinCode, provider, sysUser);
    } else if (args.meetingID?.trim() && HasMeetingResourceScope(args.magicLinkScopes, args.meetingID)) {
      meeting = await loadMeetingByIDPrivileged(args.meetingID, provider, sysUser);
    } else if (args.magicLinkScopes && args.magicLinkScopes.length > 0) {
      const scopedMeeting = args.magicLinkScopes.find(
        (s) => s.resourceType?.trim() === MEETING_MAGIC_LINK_RESOURCE_TYPE && Boolean(s.resourceId?.trim()),
      );
      if (scopedMeeting?.resourceId) {
        meeting = await loadMeetingByIDPrivileged(scopedMeeting.resourceId, provider, sysUser);
      }
    }

    if (!meeting) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        ErrorMessage: 'Meeting not found for the supplied code.',
      };
    }

    if (meeting.AccessPolicy === 'AuthenticatedOnly' || meeting.AccessPolicy === 'InvitedOnly') {
      if (!HasMeetingResourceScope(args.magicLinkScopes, meeting.ID)) {
        return {
          Success: false,
          ErrorCode: 'EXTERNAL_ACCESS_DISABLED',
          ErrorMessage: 'This meeting requires signing in as an invited workspace member.',
        };
      }
    }

    return {
      Success: true,
      MeetingID: meeting.ID,
      Title: meeting.Title,
      Status: meeting.Status,
      JoinCode: meeting.JoinCode ?? undefined,
      AccessPolicy: meeting.AccessPolicy,
      WaitingRoomEnabled: Boolean(meeting.WaitingRoomEnabled),
      RequiresPasscode: Boolean(meeting.PasscodeHash),
      LockState: meeting.LockState ?? 'Unlocked',
      RecordingPolicy: meeting.RecordingPolicy,
      ScreenSharePolicy: meeting.ScreenSharePolicy,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[GuestMeeting] ResolveGuestMeetingPreview failed: ${msg}`);
    return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
  }
}

/**
 * Initiates an external guest session against a meeting via `JoinCode` + optional `Passcode`
 * (or existing `MJ: Meetings` MagicLink scope). Enforces dual-key rate limiting on passcodes
 * and issues **zero** LiveKit JWT whenever `WaitingRoomEnabled` is true or waiting-room admission is required.
 */
export async function StartGuestMeetingSessionOp(
  provider: IMetadataProvider,
  input: StartGuestMeetingSessionInput,
  ctx: {
    clientIp?: string;
    sessionId?: string;
    magicLinkScopes?: readonly MagicLinkScopeEntry[];
    systemUserOverride?: UserInfo;
    anonymousUserOverride?: UserInfo;
    rateLimiter?: PasscodeRateLimiter;
    banTracker?: GuestBanTracker;
    tokenService?: LiveKitTokenService;
  },
): Promise<GuestMeetingSessionResult> {
  const limiter = ctx.rateLimiter ?? PasscodeRateLimiter.Instance;
  const banTracker = ctx.banTracker ?? GuestBanTracker.Instance;
  try {
    const sysUser = getPrivilegedUser(ctx.systemUserOverride);
    const meeting = await loadMeetingByJoinCode(input.JoinCode, provider, sysUser);
    if (!meeting) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Meeting not found.' };
    }

    if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
      return {
        Success: false,
        ErrorCode: 'MEETING_ENDED',
        ErrorMessage: `This meeting has ${meeting.Status.toLowerCase()}.`,
      };
    }

    if (meeting.LockState === 'Locked') {
      return {
        Success: false,
        ErrorCode: 'MEETING_LOCKED',
        ErrorMessage: 'This meeting has been locked by the host.',
      };
    }

    const hasMagicScope = HasMeetingResourceScope(ctx.magicLinkScopes, meeting.ID);
    if (meeting.AccessPolicy === 'AuthenticatedOnly' || meeting.AccessPolicy === 'InvitedOnly') {
      if (!hasMagicScope) {
        return {
          Success: false,
          ErrorCode: 'EXTERNAL_ACCESS_DISABLED',
          ErrorMessage: 'External guests are not permitted in this meeting without an invitation.',
        };
      }
    }

    if (meeting.AccessPolicy === 'MagicLink' && !hasMagicScope) {
      return {
        Success: false,
        ErrorCode: 'MAGIC_LINK_REQUIRED',
        ErrorMessage: 'This meeting requires an invitation link.',
      };
    }

    if (
      banTracker.IsBanned(meeting.ID, { sessionId: ctx.sessionId, clientIp: ctx.clientIp }) ||
      (await isEmailOrUserBannedFromMeeting(meeting.ID, input.GuestEmail, provider, sysUser))
    ) {
      return {
        Success: false,
        ErrorCode: 'BANNED',
        ErrorMessage: 'You have been removed from this meeting by the host.',
      };
    }

    if (meeting.AccessPolicy === 'Passcode' && !meeting.PasscodeHash) {
      return {
        Success: false,
        ErrorCode: 'PASSCODE_NOT_CONFIGURED',
        ErrorMessage: 'This passcode-protected meeting does not have a passcode configured.',
      };
    }

    const clientKey = ctx.clientIp?.trim() || 'unknown-client';
    if (meeting.PasscodeHash) {
      const rateCheck = limiter.Check(clientKey, meeting.ID);
      if (!rateCheck.Allowed) {
        return {
          Success: false,
          ErrorCode: 'RATE_LIMITED',
          ErrorMessage: 'Too many incorrect passcode attempts. Please wait before trying again.',
          RetryAfterSeconds: rateCheck.RetryAfterSeconds,
        };
      }
      if (!input.Passcode || !VerifyMeetingPasscode(input.Passcode, meeting.PasscodeHash)) {
        const afterFailure = limiter.RecordFailure(clientKey, meeting.ID);
        return {
          Success: false,
          ErrorCode: afterFailure.Allowed ? 'INVALID_PASSCODE' : 'RATE_LIMITED',
          ErrorMessage: afterFailure.Allowed
            ? 'Invalid meeting passcode.'
            : 'Too many incorrect passcode attempts. Please wait before trying again.',
          RetryAfterSeconds: afterFailure.RetryAfterSeconds,
        };
      }
      limiter.RecordSuccess(clientKey, meeting.ID);
    }

    // Mint short-lived RS256 Magic Link scope JWT bound strictly to { ResourceType: 'MJ: Meetings', ResourceID: meeting.ID }.
    // Always sign with the shared Anonymous principal's email (never client-supplied GuestEmail) to prevent impersonation.
    const anonymousEmail = resolveAnonymousPrincipalEmail(ctx.anonymousUserOverride);
    if (!anonymousEmail) {
      LogError(`[GuestMeeting] Anonymous principal ${ANONYMOUS_USER_ID} is not configured in UserCache.`);
      return {
        Success: false,
        ErrorCode: 'ANONYMOUS_NOT_CONFIGURED',
        ErrorMessage: 'Anonymous guest access is not configured on this server.',
      };
    }

    const magicConfig = configInfo.magicLink;
    const issuer =
      MagicLinkService.GetActiveInstance()?.PublicUrl?.trim() ||
      configInfo.publicUrl?.trim() ||
      magicConfig?.explorerUrl?.trim() ||
      'http://localhost:4000';
    const audience = magicConfig?.audience || 'mj-magic-link';
    const roleName = magicConfig?.restrictedRoleName || 'Magic Link Baseline';
    const sessionId = GenerateSessionId();
    const nowSec = Math.floor(Date.now() / 1000);
    const scope = BuildMeetingMagicLinkScope(meeting.ID);
    const applicationId = resolveMeetApplicationID(provider, meeting.ID);

    MagicLinkKeyManager.Instance.Initialize(magicConfig?.rsaPrivateKey);
    const sessionClaims = BuildSessionClaims({
      issuer,
      audience,
      inviteId: `mtg-guest-${meeting.ID}`,
      email: anonymousEmail,
      firstName: input.DisplayName?.trim() || 'Guest',
      applicationId,
      roleName,
      anonymous: true,
      sessionId,
      priorScopes: ctx.magicLinkScopes,
      resourceType: scope.ResourceType,
      resourceId: scope.ResourceID,
      nowSeconds: nowSec,
      ttlSeconds: GUEST_MEETING_SESSION_TTL_SECONDS,
    });
    const sessionToken = MagicLinkKeyManager.Instance.Sign(sessionClaims);
    const expiresAt = new Date((nowSec + GUEST_MEETING_SESSION_TTL_SECONDS) * 1000).toISOString();

    const isRecording = await IsMeetingRoomRecordingActive(meeting);

    // FAIL-CLOSED WAIT RULE (D3/D5): When WaitingRoomEnabled, NEVER emit LiveKit JWT in StartGuestMeetingSession.
    if (meeting.WaitingRoomEnabled || meeting.Status !== 'Live') {
      return {
        Success: true,
        MeetingID: meeting.ID,
        SessionToken: sessionToken,
        ExpiresAt: expiresAt,
        RequiresWaitingRoom: true,
        RecordingPolicy: meeting.RecordingPolicy,
        IsRecording: isRecording,
        LiveKitToken: undefined,
        RoomName: undefined,
      };
    }

    // Direct entry (Open/Passcode meeting with WaitingRoomEnabled = false AND Status = Live):
    const tokenService = ctx.tokenService ?? new LiveKitTokenService();
    tokenService.AssertConfigured();

    const guestParticipant = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', sysUser);
    guestParticipant.MeetingID = meeting.ID;
    guestParticipant.ExternalName = (input.DisplayName?.trim() || 'Guest').slice(0, MAX_GUEST_DISPLAY_NAME_LENGTH);
    guestParticipant.ExternalEmail = input.GuestEmail?.trim() || null;
    guestParticipant.Role = 'Guest';
    guestParticipant.InviteStatus = 'Accepted';
    guestParticipant.JoinedAt = new Date();
    guestParticipant.CanShareScreen = meeting.ScreenSharePolicy === 'Everyone';
    const savedParticipant = await guestParticipant.Save().catch((err) => {
      LogError(`[GuestMeeting] Direct guest participant save threw: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    });
    if (!savedParticipant) {
      return {
        Success: false,
        ErrorCode: 'SAVE_FAILED',
        ErrorMessage: guestParticipant.LatestResult?.CompleteMessage ?? 'Failed to persist guest participant record.',
      };
    }

    banTracker.RecordOrigin(meeting.ID, {
      participantId: guestParticipant.ID,
      sessionId,
      clientIp: ctx.clientIp,
    });

    const participantIdentity = DirectGuestParticipantIdentity(guestParticipant.ID);
    const lkToken = await tokenService.MintToken({
      RoomName: meeting.RoomName,
      Identity: participantIdentity,
      DisplayName: guestParticipant.ExternalName ?? 'Guest',
      Role: 'participant',
      CanPublish: true,
      CanSubscribe: true,
      CanPublishData: true,
      TtlSeconds: GUEST_LIVEKIT_TOKEN_TTL_SECONDS,
      Metadata: {
        mjRole: 'guest',
        meetingParticipantId: guestParticipant.ID,
      },
    });

    return {
      Success: true,
      MeetingID: meeting.ID,
      SessionToken: sessionToken,
      ExpiresAt: expiresAt,
      RequiresWaitingRoom: false,
      LiveKitUrl: lkToken.ServerUrl,
      RoomName: meeting.RoomName,
      LiveKitToken: lkToken.Token,
      ParticipantIdentity: participantIdentity,
      RecordingPolicy: meeting.RecordingPolicy,
      IsRecording: isRecording,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[GuestMeeting] StartGuestMeetingSession failed: ${msg}`);
    return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
  }
}

/**
 * Enters a guest into `MJ: Meeting Waiting Room Entries` with `Status = 'Waiting'` and **zero LiveKit JWT**.
 * Requires caller's `magicLinkScopes` to authorize `{ ResourceType: 'MJ: Meetings', ResourceID: input.MeetingID }`.
 */
export async function RequestWaitingRoomAdmissionOp(
  provider: IMetadataProvider,
  input: RequestWaitingRoomAdmissionInput,
  ctx: {
    magicLinkScopes?: readonly MagicLinkScopeEntry[];
    user?: UserInfo;
    sessionId?: string;
    clientIp?: string;
    banTracker?: GuestBanTracker;
    systemUserOverride?: UserInfo;
  },
): Promise<WaitingRoomAdmissionResult> {
  const banTracker = ctx.banTracker ?? GuestBanTracker.Instance;
  try {
    const sysUser = getPrivilegedUser(ctx.systemUserOverride);
    const hasScope = HasMeetingResourceScope(ctx.magicLinkScopes, input.MeetingID);
    const isAuthenticatedNonScopeLimited = Boolean(ctx.user && !ctx.user.IsMagicLinkAnonymous);

    if (!hasScope && !isAuthenticatedNonScopeLimited) {
      return {
        Success: false,
        ErrorCode: 'SCOPE_REFUSED',
        ErrorMessage: 'Session scope does not authorize access to this meeting.',
      };
    }

    const meeting = await loadMeetingByIDPrivileged(input.MeetingID, provider, sysUser);
    if (!meeting) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Meeting not found.' };
    }
    if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
      return { Success: false, ErrorCode: 'MEETING_ENDED', ErrorMessage: `Meeting is ${meeting.Status}.` };
    }
    if (meeting.LockState === 'Locked') {
      return { Success: false, ErrorCode: 'MEETING_LOCKED', ErrorMessage: 'Meeting is locked by the host.' };
    }
    const callerSessionId = ctx.sessionId ?? ctx.user?.AnonymousVisitorID;
    if (
      banTracker.IsBanned(meeting.ID, { sessionId: callerSessionId, clientIp: ctx.clientIp }) ||
      (await isEmailOrUserBannedFromMeeting(meeting.ID, input.GuestEmail, provider, sysUser))
    ) {
      return { Success: false, ErrorCode: 'BANNED', ErrorMessage: 'You have been banned from this meeting.' };
    }

    const displayName = input.DisplayName.trim().slice(0, MAX_GUEST_DISPLAY_NAME_LENGTH);
    if (!displayName) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', ErrorMessage: 'Display name is required.' };
    }

    const sessionNonce = randomBytes(WAITING_ROOM_NONCE_BYTES).toString('base64url');
    const entry = await provider.GetEntityObject<MJMeetingWaitingRoomEntryEntity>('MJ: Meeting Waiting Room Entries', sysUser);
    entry.MeetingID = meeting.ID;
    entry.GuestDisplayName = displayName;
    entry.GuestEmail = input.GuestEmail?.trim() || null;
    entry.SessionNonceHash = HashSessionNonce(sessionNonce);
    entry.Status = 'Waiting';
    entry.RequestedAt = new Date();
    entry.LobbyMessagesJSON = JSON.stringify([]);

    if (!(await entry.Save())) {
      return {
        Success: false,
        ErrorCode: 'SAVE_FAILED',
        ErrorMessage: entry.LatestResult?.CompleteMessage ?? 'Failed to enter waiting room.',
      };
    }

    banTracker.RecordOrigin(meeting.ID, {
      entryId: entry.ID,
      sessionId: callerSessionId,
      clientIp: ctx.clientIp,
    });

    // FAIL-CLOSED INVARIANT: NEVER issue LiveKitToken or RoomName while Status === 'Waiting'.
    return {
      Success: true,
      EntryID: entry.ID,
      Status: 'Waiting',
      SessionNonce: sessionNonce,
      LobbyMessages: [],
      LiveKitToken: undefined,
      RoomName: undefined,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[GuestMeeting] RequestWaitingRoomAdmission failed: ${msg}`);
    return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
  }
}

/**
 * Polls waiting-room entry state. Guarantees **zero** LiveKit JWT issuance while `Status === 'Waiting'`,
 * `'Denied'`, or `'Left'`, or if banned; only mints LiveKit JWT once Host/CoHost sets `Status === 'Admitted'`.
 */
export async function PollGuestAdmissionStatusOp(
  provider: IMetadataProvider,
  input: PollGuestAdmissionInput,
  ctx: {
    magicLinkScopes?: readonly MagicLinkScopeEntry[];
    user?: UserInfo;
    sessionId?: string;
    clientIp?: string;
    banTracker?: GuestBanTracker;
    systemUserOverride?: UserInfo;
    tokenService?: LiveKitTokenService;
  },
): Promise<WaitingRoomAdmissionResult> {
  const banTracker = ctx.banTracker ?? GuestBanTracker.Instance;
  try {
    const sysUser = getPrivilegedUser(ctx.systemUserOverride);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const res = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `ID = '${EscapeSQLString(input.EntryID.trim())}'`,
        ResultType: 'entity_object',
      },
      sysUser,
    );
    const entry = res.Success && res.Results?.[0] ? res.Results[0] : null;
    if (!entry) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Waiting room entry not found.' };
    }

    const hasScope = HasMeetingResourceScope(ctx.magicLinkScopes, entry.MeetingID);
    const isAuthenticatedNonScopeLimited = Boolean(ctx.user && !ctx.user.IsMagicLinkAnonymous);
    if (!hasScope && !isAuthenticatedNonScopeLimited) {
      return {
        Success: false,
        ErrorCode: 'SCOPE_REFUSED',
        ErrorMessage: 'Session scope does not match this meeting.',
      };
    }

    if (!VerifySessionNonce(input.SessionNonce, entry.SessionNonceHash)) {
      return {
        Success: false,
        ErrorCode: 'INVALID_NONCE',
        ErrorMessage: 'Invalid waiting room session nonce.',
      };
    }

    const lobbyMessages = ParseWaitingRoomLobbyMessages(entry.LobbyMessagesJSON);

    // Explicitly refuse LiveKit JWT for Waiting / Denied / Left states
    if (entry.Status !== 'Admitted') {
      return {
        Success: true,
        EntryID: entry.ID,
        Status: entry.Status,
        LobbyMessages: lobbyMessages,
        DecisionNote: entry.DecisionNote ?? undefined,
        LiveKitToken: undefined,
        RoomName: undefined,
      };
    }

    const callerSessionId = ctx.sessionId ?? ctx.user?.AnonymousVisitorID;
    if (banTracker.IsBanned(entry.MeetingID, { sessionId: callerSessionId, clientIp: ctx.clientIp })) {
      return {
        Success: false,
        ErrorCode: 'BANNED',
        Status: 'Denied',
        ErrorMessage: 'You have been removed and banned from this meeting.',
        LiveKitToken: undefined,
        RoomName: undefined,
      };
    }

    const meeting = await loadMeetingByIDPrivileged(entry.MeetingID, provider, sysUser);
    if (!meeting || meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
      return {
        Success: false,
        ErrorCode: 'MEETING_ENDED',
        Status: 'Denied',
        ErrorMessage: 'Meeting is no longer active.',
      };
    }

    // Fail-closed anti-forgery verification (A-P0-2): admission MUST have been decided by
    // the meeting's Host or an unbanned CoHost, never self-forged.
    const validDecider = await isUserIdHostOrCoHostPrivileged(meeting, entry.DecidedByUserID, provider, sysUser);
    if (!validDecider) {
      return {
        Success: false,
        ErrorCode: 'UNAUTHORIZED',
        Status: 'Denied',
        ErrorMessage: 'Waiting room admission was not authorized by a meeting host or co-host.',
        LiveKitToken: undefined,
        RoomName: undefined,
      };
    }

    if (entry.MeetingParticipantID) {
      const pRes = await rv.RunView<{ MeetingID: string; BannedAt: Date | string | null }>(
        {
          EntityName: 'MJ: Meeting Participants',
          ExtraFilter: `ID = '${EscapeSQLString(entry.MeetingParticipantID)}'`,
          Fields: ['MeetingID', 'BannedAt'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        sysUser,
      );
      const participantRow = pRes.Success && pRes.Results?.[0] ? pRes.Results[0] : null;
      if (!participantRow || !UUIDsEqual(participantRow.MeetingID, entry.MeetingID)) {
        return {
          Success: false,
          ErrorCode: 'UNAUTHORIZED',
          Status: 'Denied',
          ErrorMessage: 'Waiting room participant record does not belong to this meeting.',
          LiveKitToken: undefined,
          RoomName: undefined,
        };
      }
      if (participantRow.BannedAt != null) {
        return {
          Success: false,
          ErrorCode: 'BANNED',
          Status: 'Denied',
          ErrorMessage: 'You have been removed and banned from this meeting.',
          LiveKitToken: undefined,
          RoomName: undefined,
        };
      }
    }

    const tokenService = ctx.tokenService ?? new LiveKitTokenService();
    tokenService.AssertConfigured();

    const isRecording = await IsMeetingRoomRecordingActive(meeting);
    const identity = GuestParticipantIdentity(entry.ID);
    const minted = await tokenService.MintToken({
      RoomName: meeting.RoomName,
      Identity: identity,
      DisplayName: entry.GuestDisplayName,
      Role: 'participant',
      CanPublish: true,
      CanSubscribe: true,
      CanPublishData: true,
      TtlSeconds: GUEST_LIVEKIT_TOKEN_TTL_SECONDS,
      Metadata: {
        mjRole: 'guest',
        waitingRoomEntryId: entry.ID,
        meetingParticipantId: entry.MeetingParticipantID ?? undefined,
      },
    });

    return {
      Success: true,
      EntryID: entry.ID,
      Status: 'Admitted',
      LobbyMessages: lobbyMessages,
      DecisionNote: entry.DecisionNote ?? undefined,
      LiveKitUrl: minted.ServerUrl,
      RoomName: meeting.RoomName,
      LiveKitToken: minted.Token,
      ParticipantIdentity: identity,
      RecordingPolicy: meeting.RecordingPolicy,
      IsRecording: isRecording,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[GuestMeeting] PollGuestAdmissionStatus failed: ${msg}`);
    return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
  }
}

/** Appends a lobby chat message from either an authorized Host/CoHost or the matching Waiting guest. */
export async function PostWaitingRoomLobbyMessageOp(
  provider: IMetadataProvider,
  input: PostWaitingRoomLobbyMessageInput,
  ctx: {
    user?: UserInfo;
    magicLinkScopes?: readonly MagicLinkScopeEntry[];
    systemUserOverride?: UserInfo;
  },
): Promise<WaitingRoomAdmissionResult> {
  try {
    const body = input.Body.trim().slice(0, MAX_LOBBY_MESSAGE_LENGTH);
    if (!body) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', ErrorMessage: 'Lobby message body cannot be empty.' };
    }

    const sysUser = getPrivilegedUser(ctx.systemUserOverride);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const res = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `ID = '${EscapeSQLString(input.EntryID.trim())}'`,
        ResultType: 'entity_object',
      },
      sysUser,
    );
    const entry = res.Success && res.Results?.[0] ? res.Results[0] : null;
    if (!entry) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Waiting room entry not found.' };
    }

    const meeting = await loadMeetingByIDPrivileged(entry.MeetingID, provider, sysUser);
    if (!meeting) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Meeting not found.' };
    }

    let senderRole: 'Host' | 'CoHost' | 'Guest' = 'Guest';
    let senderName = entry.GuestDisplayName;

    const isInternalUser = Boolean(ctx.user && !ctx.user.IsMagicLinkAnonymous);
    if (isInternalUser && ctx.user && (await IsUserHostOrCoHost(meeting, ctx.user, provider))) {
      senderRole = UUIDsEqual(meeting.HostUserID, ctx.user.ID) ? 'Host' : 'CoHost';
      senderName = ctx.user.Name?.trim() || ctx.user.Email || 'Host';
    } else {
      if (!HasMeetingResourceScope(ctx.magicLinkScopes, meeting.ID)) {
        return { Success: false, ErrorCode: 'SCOPE_REFUSED', ErrorMessage: 'Unauthorized lobby sender scope.' };
      }
      if (!input.SessionNonce || !VerifySessionNonce(input.SessionNonce, entry.SessionNonceHash)) {
        return { Success: false, ErrorCode: 'INVALID_NONCE', ErrorMessage: 'Invalid waiting room session nonce.' };
      }
    }

    const existing = ParseWaitingRoomLobbyMessages(entry.LobbyMessagesJSON);
    const nextMsg: WaitingRoomLobbyMessageType = {
      MessageID: randomUUID(),
      SenderRole: senderRole,
      SenderName: senderName,
      Body: body,
      SentAt: new Date().toISOString(),
    };
    const nextList = [...existing, nextMsg].slice(-MAX_LOBBY_MESSAGES_PER_ENTRY);
    entry.LobbyMessagesJSON = JSON.stringify(nextList);

    if (!(await entry.Save())) {
      return {
        Success: false,
        ErrorCode: 'SAVE_FAILED',
        ErrorMessage: entry.LatestResult?.CompleteMessage ?? 'Failed to save lobby message.',
      };
    }

    return {
      Success: true,
      EntryID: entry.ID,
      Status: entry.Status,
      LobbyMessages: nextList,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[GuestMeeting] PostWaitingRoomLobbyMessage failed: ${msg}`);
    return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
  }
}

/** Host/CoHost operation listing Waiting Room entries for a meeting. Never returns SessionNonceHash. */
export async function ListWaitingRoomEntriesOp(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
): Promise<WaitingRoomEntryType[]> {
  try {
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const meetingRes = await rv.RunView<MJMeetingEntity>(
      {
        EntityName: 'MJ: Meetings',
        ExtraFilter: `ID = '${EscapeSQLString(meetingID.trim())}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    const meeting = meetingRes.Success && meetingRes.Results?.[0] ? meetingRes.Results[0] : null;
    if (!meeting || !(await IsUserHostOrCoHost(meeting, user, provider))) {
      return [];
    }

    const entriesRes = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}'`,
        OrderBy: 'RequestedAt ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    if (!entriesRes.Success || !entriesRes.Results) {
      return [];
    }

    return entriesRes.Results.map((e) => ({
      ID: e.ID,
      MeetingID: e.MeetingID,
      MeetingParticipantID: e.MeetingParticipantID ?? undefined,
      GuestDisplayName: e.GuestDisplayName,
      GuestEmail: e.GuestEmail ?? undefined,
      Status: e.Status,
      LobbyMessages: ParseWaitingRoomLobbyMessages(e.LobbyMessagesJSON),
      RequestedAt: e.RequestedAt,
      DecidedAt: e.DecidedAt ?? undefined,
      DecisionNote: e.DecisionNote ?? undefined,
    }));
  } catch (error) {
    LogError(`[GuestMeeting] ListWaitingRoomEntries failed: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** Host/CoHost operation admitting a single waiting-room guest and creating a `Guest` participant row. */
export async function AdmitWaitingRoomEntryOp(
  provider: IMetadataProvider,
  user: UserInfo,
  input: DecideWaitingRoomEntryInput,
  systemUserOverride?: UserInfo,
): Promise<WaitingRoomAdmissionResult> {
  return withEntryDecisionLock(input.EntryID, async () => {
    try {
      const sysUser = getPrivilegedUser(systemUserOverride ?? user);
      const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
      const eRes = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
        {
          EntityName: 'MJ: Meeting Waiting Room Entries',
          ExtraFilter: `ID = '${EscapeSQLString(input.EntryID.trim())}'`,
          ResultType: 'entity_object',
        },
        user,
      );
      const entry = eRes.Success && eRes.Results?.[0] ? eRes.Results[0] : null;
      if (!entry) {
        return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Waiting room entry not found.' };
      }

      const meeting = await loadMeetingByIDPrivileged(entry.MeetingID, provider, user);
      if (!meeting || !(await IsUserHostOrCoHost(meeting, user, provider))) {
        return { Success: false, ErrorCode: 'UNAUTHORIZED', ErrorMessage: 'Only the host or co-host may admit guests.' };
      }

      if (entry.Status === 'Admitted' && entry.MeetingParticipantID) {
        return {
          Success: true,
          EntryID: entry.ID,
          Status: 'Admitted',
          LobbyMessages: ParseWaitingRoomLobbyMessages(entry.LobbyMessagesJSON),
          DecisionNote: entry.DecisionNote ?? undefined,
        };
      }

      const now = new Date();
      let participantId = entry.MeetingParticipantID ?? null;
      let createdParticipant: MJMeetingParticipantEntity | null = null;
      if (!participantId) {
        const gp = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', sysUser);
        gp.MeetingID = meeting.ID;
        gp.ExternalName = entry.GuestDisplayName;
        gp.ExternalEmail = entry.GuestEmail ?? null;
        gp.Role = 'Guest';
        gp.InviteStatus = 'Accepted';
        gp.JoinedAt = now;
        gp.CanShareScreen = meeting.ScreenSharePolicy === 'Everyone';
        const gpSaved = await gp.Save().catch((err) => {
          LogError(`[GuestMeeting] AdmitWaitingRoomEntry participant save threw: ${err instanceof Error ? err.message : String(err)}`);
          return false;
        });
        if (!gpSaved) {
          return {
            Success: false,
            ErrorCode: 'SAVE_FAILED',
            ErrorMessage: gp.LatestResult?.CompleteMessage ?? 'Failed to persist admitted participant record.',
          };
        }
        participantId = gp.ID;
        createdParticipant = gp;
      }

      const prevStatus = entry.Status;
      const prevParticipantID = entry.MeetingParticipantID;
      const prevDecidedAt = entry.DecidedAt;
      const prevDecidedBy = entry.DecidedByUserID;
      const prevDecisionNote = entry.DecisionNote;

      entry.MeetingParticipantID = participantId;
      entry.Status = 'Admitted';
      entry.DecidedAt = now;
      entry.DecidedByUserID = user.ID;
      if (input.Note !== undefined) {
        entry.DecisionNote = input.Note?.trim() || null;
      }
      const entrySaved = await entry.Save().catch((err) => {
        LogError(`[GuestMeeting] AdmitWaitingRoomEntry entry save threw: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      });
      if (!entrySaved) {
        entry.MeetingParticipantID = prevParticipantID;
        entry.Status = prevStatus;
        entry.DecidedAt = prevDecidedAt;
        entry.DecidedByUserID = prevDecidedBy;
        entry.DecisionNote = prevDecisionNote;
        if (createdParticipant && typeof createdParticipant.Delete === 'function') {
          await createdParticipant.Delete().catch(() => undefined);
        }
        return {
          Success: false,
          ErrorCode: 'SAVE_FAILED',
          ErrorMessage: entry.LatestResult?.CompleteMessage ?? 'Failed to admit guest.',
        };
      }

      return {
        Success: true,
        EntryID: entry.ID,
        Status: 'Admitted',
        LobbyMessages: ParseWaitingRoomLobbyMessages(entry.LobbyMessagesJSON),
        DecisionNote: entry.DecisionNote ?? undefined,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeeting] AdmitWaitingRoomEntry failed: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  });
}

/** Host/CoHost operation admitting every currently `Waiting` entry in a meeting. */
export async function AdmitAllWaitingRoomOp(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  systemUserOverride?: UserInfo,
): Promise<WaitingRoomEntryType[]> {
  try {
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const meeting = await loadMeetingByIDPrivileged(meetingID, provider, user);
    if (!meeting || !(await IsUserHostOrCoHost(meeting, user, provider))) {
      return [];
    }

    const waiting = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND Status = 'Waiting'`,
        OrderBy: 'RequestedAt ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    if (!waiting.Success || !waiting.Results) {
      return [];
    }

    const admitted: WaitingRoomEntryType[] = [];
    for (const entry of waiting.Results) {
      const res = await AdmitWaitingRoomEntryOp(provider, user, { EntryID: entry.ID }, systemUserOverride);
      if (res.Success) {
        admitted.push({
          ID: entry.ID,
          MeetingID: entry.MeetingID,
          MeetingParticipantID: entry.MeetingParticipantID ?? undefined,
          GuestDisplayName: entry.GuestDisplayName,
          GuestEmail: entry.GuestEmail ?? undefined,
          Status: 'Admitted',
          LobbyMessages: res.LobbyMessages ?? [],
          RequestedAt: entry.RequestedAt,
          DecidedAt: new Date(),
          DecisionNote: res.DecisionNote,
        });
      }
    }
    return admitted;
  } catch (error) {
    LogError(`[GuestMeeting] AdmitAllWaitingRoom failed: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/** Host/CoHost operation denying (and optionally banning) a Waiting Room entry. */
export async function DenyWaitingRoomEntryOp(
  provider: IMetadataProvider,
  user: UserInfo,
  input: DecideWaitingRoomEntryInput,
  systemUserOverride?: UserInfo,
): Promise<WaitingRoomAdmissionResult> {
  return withEntryDecisionLock(input.EntryID, async () => {
    try {
      const sysUser = getPrivilegedUser(systemUserOverride ?? user);
      const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
      const eRes = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
        {
          EntityName: 'MJ: Meeting Waiting Room Entries',
          ExtraFilter: `ID = '${EscapeSQLString(input.EntryID.trim())}'`,
          ResultType: 'entity_object',
        },
        user,
      );
      const entry = eRes.Success && eRes.Results?.[0] ? eRes.Results[0] : null;
      if (!entry) {
        return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Waiting room entry not found.' };
      }

      const meeting = await loadMeetingByIDPrivileged(entry.MeetingID, provider, user);
      if (!meeting || !(await IsUserHostOrCoHost(meeting, user, provider))) {
        return { Success: false, ErrorCode: 'UNAUTHORIZED', ErrorMessage: 'Only the host or co-host may deny guests.' };
      }

      const now = new Date();
      let createdBannedParticipant: MJMeetingParticipantEntity | null = null;
      const prevParticipantID = entry.MeetingParticipantID;
      if (input.Ban) {
        const bp = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', sysUser);
        bp.MeetingID = meeting.ID;
        bp.ExternalName = entry.GuestDisplayName;
        bp.ExternalEmail = entry.GuestEmail ?? null;
        bp.Role = 'Guest';
        bp.InviteStatus = 'Declined';
        bp.BannedAt = now;
        const bpSaved = await bp.Save().catch((err) => {
          LogError(`[GuestMeeting] DenyWaitingRoomEntry ban participant save threw: ${err instanceof Error ? err.message : String(err)}`);
          return false;
        });
        if (!bpSaved) {
          return {
            Success: false,
            ErrorCode: 'SAVE_FAILED',
            ErrorMessage: bp.LatestResult?.CompleteMessage ?? 'Failed to persist banned guest record.',
          };
        }
        createdBannedParticipant = bp;
        entry.MeetingParticipantID = bp.ID;
      }

      const prevStatus = entry.Status;
      const prevDecidedAt = entry.DecidedAt;
      const prevDecidedBy = entry.DecidedByUserID;
      const prevDecisionNote = entry.DecisionNote;

      entry.Status = 'Denied';
      entry.DecidedAt = now;
      entry.DecidedByUserID = user.ID;
      entry.DecisionNote = input.Note?.trim() || null;
      const entrySaved = await entry.Save().catch((err) => {
        LogError(`[GuestMeeting] DenyWaitingRoomEntry entry save threw: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      });
      if (!entrySaved) {
        entry.MeetingParticipantID = prevParticipantID;
        entry.Status = prevStatus;
        entry.DecidedAt = prevDecidedAt;
        entry.DecidedByUserID = prevDecidedBy;
        entry.DecisionNote = prevDecisionNote;
        if (createdBannedParticipant && typeof createdBannedParticipant.Delete === 'function') {
          await createdBannedParticipant.Delete().catch(() => undefined);
        }
        return {
          Success: false,
          ErrorCode: 'SAVE_FAILED',
          ErrorMessage: entry.LatestResult?.CompleteMessage ?? 'Failed to deny guest.',
        };
      }

      GuestBanTracker.Instance.BanByTarget(meeting.ID, {
        entryId: entry.ID,
        participantId: entry.MeetingParticipantID ?? undefined,
        includeIp: Boolean(input.Ban),
      });

      return {
        Success: true,
        EntryID: entry.ID,
        Status: 'Denied',
        LobbyMessages: ParseWaitingRoomLobbyMessages(entry.LobbyMessagesJSON),
        DecisionNote: entry.DecisionNote ?? undefined,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[GuestMeeting] DenyWaitingRoomEntry failed: ${msg}`);
      return { Success: false, ErrorCode: 'SERVER_ERROR', ErrorMessage: msg };
    }
  });
}

/**
 * Host/CoHost operation creating a resource-scoped Magic Link invite for external meeting access
 * with `MagicLinkScope: { ResourceType: 'MJ: Meetings', ResourceID: meeting.ID }`.
 */
export async function CreateMeetingGuestInviteOp(
  provider: IMetadataProvider,
  user: UserInfo,
  input: CreateMeetingGuestInviteInput,
): Promise<CreateMeetingGuestInviteResult> {
  try {
    const meeting = await loadMeetingByIDPrivileged(input.MeetingID, provider, user);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may issue guest invites.' };
    }

    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const [rtRes, appRes] = await rv.RunViews<{ ID: string; Name: string }>(
      [
        {
          EntityName: 'MJ: Resource Types',
          ExtraFilter: `Name = '${MEETING_MAGIC_LINK_RESOURCE_TYPE}'`,
          Fields: ['ID', 'Name'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Applications',
          ExtraFilter: `Name = 'Meet' OR Path = 'meet'`,
          Fields: ['ID', 'Name'],
          MaxRows: 1,
          ResultType: 'simple',
        },
      ],
      user,
    );

    const resourceType = rtRes.Success && rtRes.Results?.[0] ? (rtRes.Results[0] as MJResourceTypeEntity) : null;
    if (!resourceType?.ID) {
      return { Success: false, ErrorMessage: `Resource type '${MEETING_MAGIC_LINK_RESOURCE_TYPE}' is not registered.` };
    }
    const meetApp = appRes.Success && appRes.Results?.[0] ? appRes.Results[0] : null;
    const applicationId = meetApp?.ID || provider.Applications[0]?.ID;
    if (!applicationId) {
      return { Success: false, ErrorMessage: 'No application metadata found to bind Magic Link invite.' };
    }

    const explorerBase = configInfo.magicLink?.explorerUrl?.trim() || 'http://localhost:4201';
    const joinSlug = meeting.JoinCode ? `/guest/meet?code=${encodeURIComponent(meeting.JoinCode)}` : '/guest/meet';
    const redirectUrl = `${explorerBase.replace(/\/$/, '')}${joinSlug}`;

    const existingService = MagicLinkService.GetActiveInstance();
    const publicUrl = configInfo.publicUrl?.trim() || explorerBase;
    const magicService = existingService ?? new MagicLinkService(publicUrl, configInfo.magicLink ?? {});
    if (!existingService) {
      MagicLinkService.SetActiveInstance(magicService);
    }

    const res = await magicService.CreateResourceShareInvite(
      {
        ApplicationId: applicationId,
        Kind: 'resource-share',
        IdentityMode: 'anonymous',
        ResourceTypeID: resourceType.ID,
        ResourceID: meeting.ID,
        email: input.Email?.trim() || undefined,
        SendEmail: Boolean(input.Email?.trim()),
        ExpiresInHours: input.ExpiresInHours ?? DEFAULT_MEETING_INVITE_HOURS,
        MaxUses: input.MaxUses ?? 1,
        RedirectUrl: redirectUrl,
      },
      user,
      provider,
    );

    if (!res.success) {
      return { Success: false, ErrorMessage: res.error ?? 'Failed to create Magic Link guest invite.' };
    }

    return {
      Success: true,
      InviteID: res.inviteId,
      RedemptionUrl: res.redemptionUrl,
      ExpiresAt: res.expiresAt,
      EmailSent: Boolean(res.emailSent),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[GuestMeeting] CreateMeetingGuestInvite failed: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}
