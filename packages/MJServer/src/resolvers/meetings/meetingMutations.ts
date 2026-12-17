import { randomUUID } from 'node:crypto';
import {
  IMetadataProvider,
  LogError,
  RunView,
  UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import type {
  MJMeetingEntity,
  MJMeetingParticipantEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
  LiveKitTokenService,
  LiveKitAgentRoomCoordinator,
  LiveKitUserIdentity,
  type StartAgentRoomSessionParams,
} from '@memberjunction/livekit-room-server';
import { SessionManager } from '../../agentSessions/SessionManager.js';
import { StartMeetingRoomRecording } from '../meetingRecordingStorage.js';
import {
  MeetingResult,
  StartMeetingResult,
  CreateMeetingInput,
  CreateInstantMeetingInput,
  UpdateMeetingInput,
  RSVPMeetingInput,
  MeetingParticipantType,
  MeetingParticipantInput,
  StartMeetingInput,
} from './meetingTypes.js';
import {
  GenerateUniqueJoinCode,
  HashMeetingPasscode,
  NormalizeAccessPolicy,
  NormalizeLockState,
  NormalizeScreenSharePolicy,
} from './meetingSecurityHelpers.js';
import * as defaultHelpers from './meetingHelpers.js';

export type MeetingHelpers = typeof defaultHelpers;

function resolveHelpers(overrides?: Partial<MeetingHelpers>): MeetingHelpers {
  return { ...defaultHelpers, ...overrides };
}

/**
 * Reloads a meeting entity under the System user when available so server-authorized CoHost mutations
 * (under Host-only Update RLS) and PasscodeHash reads/writes (under FLS) succeed without widening
 * direct client permissions. Falls back cleanly to `meeting` in unit tests without `UserCache`.
 */
async function loadWritableMeetingAsSystem(
  meeting: MJMeetingEntity,
  provider: IMetadataProvider,
  h: MeetingHelpers,
): Promise<MJMeetingEntity> {
  const sysUser = UserCache.Instance?.GetSystemUser();
  if (!sysUser) {
    return meeting;
  }
  const reloaded = await h.LoadMeetingEntity(meeting.ID, sysUser, provider);
  return reloaded ?? meeting;
}

/**
 * Indexes a meeting's participants by UserID, AgentID and lower-cased ExternalEmail, and returns a
 * lookup that finds the participant an update input refers to. When the input matches different
 * participants on different keys, the one listed first in `existing` wins, as a single
 * `existing.find` over all three keys would answer.
 */
function indexParticipants(
  existing: MeetingParticipantType[],
): (input: MeetingParticipantInput) => MeetingParticipantType | undefined {
  const byUserID = IndexByUUID(existing.filter((e) => e.UserID), (e) => e.UserID);
  const byAgentID = IndexByUUID(existing.filter((e) => e.AgentID), (e) => e.AgentID);
  const byEmail = new Map<string, MeetingParticipantType>();
  const position = new Map<MeetingParticipantType, number>();
  existing.forEach((e, i) => {
    position.set(e, i);
    const email = e.ExternalEmail?.toLowerCase();
    if (email && !byEmail.has(email)) byEmail.set(email, e);
  });

  return (input) => {
    const candidates = [
      input.UserID ? byUserID.Get(input.UserID) : undefined,
      input.AgentID ? byAgentID.Get(input.AgentID) : undefined,
      input.ExternalEmail ? byEmail.get(input.ExternalEmail.toLowerCase()) : undefined,
    ];
    let first: MeetingParticipantType | undefined;
    for (const candidate of candidates) {
      if (candidate && (!first || (position.get(candidate) ?? 0) < (position.get(first) ?? 0))) first = candidate;
    }
    return first;
  };
}

export async function ExecuteCreateMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  input: CreateMeetingInput,
  helpers?: Partial<MeetingHelpers>,
): Promise<MeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const trimmedTitle = input.Title?.trim();
    if (!trimmedTitle) {
      return { Success: false, ErrorMessage: 'Meeting title is required.' };
    }

    if (input.ScheduledStartAt && input.ScheduledEndAt && input.ScheduledEndAt <= input.ScheduledStartAt) {
      return { Success: false, ErrorMessage: 'Scheduled end time must be after scheduled start time.' };
    }

    const allowDialIn = input.AllowPhoneDialIn ?? false;
    let dialInPhoneNumberID = input.DialInPhoneNumberID?.trim();
    let dialInCode: string | undefined;

    if (allowDialIn) {
      if (!dialInPhoneNumberID) {
        // Select default active phone number
        const defaultNumber = await h.ResolveDefaultPhoneNumber(user, provider);
        if (!defaultNumber) {
          return {
            Success: false,
            ErrorMessage: 'Cannot allow phone dial-in: no active phone numbers are configured in the system.',
          };
        }
        dialInPhoneNumberID = defaultNumber.ID;
      }

      // Generate a random unique dial-in code (6 digits)
      dialInCode = await h.GenerateUniqueDialInCode(dialInPhoneNumberID, user, provider);
      if (!dialInCode) {
        return { Success: false, ErrorMessage: 'Failed to generate a unique dial-in code for this phone number.' };
      }
    }

    const accessPolicy = NormalizeAccessPolicy(input.AccessPolicy, 'AuthenticatedOnly');
    const trimmedPasscode = input.Passcode?.trim() ?? '';
    if (accessPolicy === 'Passcode' && !trimmedPasscode) {
      return { Success: false, ErrorMessage: 'A passcode is required when AccessPolicy is Passcode.' };
    }

    // Room name is always unguessable and generated: mj-mtg-<uuid>; JoinCode is a 10-char external key
    const roomName = `mj-mtg-${randomUUID()}`;
    const joinCode = await GenerateUniqueJoinCode(user, provider);
    if (!joinCode) {
      return { Success: false, ErrorMessage: 'Failed to allocate a unique meeting join code.' };
    }

    // PasscodeHash is FLS-restricted to System; when setting a passcode use System user for the save
    // while explicitly binding HostUserID to the authenticated creator.
    const createActor = trimmedPasscode ? (UserCache.Instance?.GetSystemUser() ?? user) : user;
    const meeting = await provider.GetEntityObject<MJMeetingEntity>('MJ: Meetings', createActor);
    meeting.Title = trimmedTitle;
    meeting.Description = input.Description?.trim() || null;
    meeting.HostUserID = user.ID;
    meeting.RoomName = roomName;
    meeting.Status = 'Scheduled';
    meeting.ScheduledStartAt = input.ScheduledStartAt ?? null;
    meeting.ScheduledEndAt = input.ScheduledEndAt ?? null;
    meeting.AllowPhoneDialIn = allowDialIn;
    meeting.DialInPhoneNumberID = allowDialIn ? dialInPhoneNumberID! : null;
    meeting.DialInCode = allowDialIn ? dialInCode! : null;
    meeting.RecordingPolicy = h.NormalizeRecordingPolicy(input.RecordingPolicy);
    meeting.ChatPolicy = h.NormalizeChatPolicy(input.ChatPolicy);
    meeting.JoinCode = joinCode;
    meeting.AccessPolicy = accessPolicy;
    meeting.WaitingRoomEnabled = Boolean(input.WaitingRoomEnabled);
    meeting.ScreenSharePolicy = NormalizeScreenSharePolicy(input.ScreenSharePolicy, 'Everyone');
    meeting.LockState = 'Unlocked';
    meeting.SourceEntityID = input.SourceEntityID?.trim() || null;
    meeting.SourceRecordID = input.SourceRecordID?.trim() || null;
    if (trimmedPasscode) {
      meeting.PasscodeHash = HashMeetingPasscode(trimmedPasscode);
    }

    if (!(await meeting.Save())) {
      const err = meeting.LatestResult?.CompleteMessage ?? 'Failed to save meeting.';
      LogError(`[MeetingResolver] CreateMeeting save failed: ${err}`);
      return { Success: false, ErrorMessage: err };
    }

    // Add Host as accepted participant
    const hostParticipant = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', user);
    hostParticipant.MeetingID = meeting.ID;
    hostParticipant.UserID = user.ID;
    hostParticipant.Role = 'Host';
    hostParticipant.InviteStatus = 'Accepted';
    const hostSaved = await hostParticipant.Save().catch((err) => {
      LogError(`[MeetingResolver] CreateMeeting host participant save threw: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    });
    if (!hostSaved) {
      if (typeof meeting.Delete === 'function') {
        await meeting.Delete().catch(() => undefined);
      }
      return {
        Success: false,
        ErrorMessage: hostParticipant.LatestResult?.CompleteMessage ?? 'Failed to persist host participant record.',
      };
    }

    // Add other participants
    const participants: MeetingParticipantType[] = [h.MapParticipantToType(hostParticipant, user.Name, user.Email)];

    if (input.Participants && input.Participants.length > 0) {
      for (const pInput of input.Participants) {
        // Skip if duplicate of host
        if (pInput.UserID && UUIDsEqual(pInput.UserID, user.ID)) {
          continue;
        }

        const participant = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', user);
        participant.MeetingID = meeting.ID;

        if (pInput.AgentID && pInput.AgentID.trim()) {
          participant.AgentID = pInput.AgentID.trim();
          participant.Role = 'Agent';
          participant.InviteStatus = 'Accepted';
        } else if (pInput.UserID && pInput.UserID.trim()) {
          participant.UserID = pInput.UserID.trim();
          participant.Role = h.NormalizeParticipantRole(pInput.Role, 'Attendee');
          participant.InviteStatus = 'Invited';
        } else {
          // External guest
          participant.ExternalName = pInput.ExternalName?.trim() || null;
          participant.ExternalEmail = pInput.ExternalEmail?.trim() || null;
          participant.ExternalPhone = pInput.ExternalPhone?.trim() || null;
          participant.Role = h.NormalizeParticipantRole(pInput.Role, 'Attendee');
          participant.InviteStatus = 'Invited';
        }

        if (await participant.Save()) {
          participants.push(h.MapParticipantToType(participant));

          // Send notification for internal users
          if (participant.UserID) {
            void h.SendMeetingInviteNotification(meeting, participant.UserID, user, provider);
          }
        }
      }
    }

    return {
      Success: true,
      Meeting: h.MapMeetingToType(meeting, participants, { hasPasscode: Boolean(trimmedPasscode), isRecording: false }),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] CreateMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

export async function ExecuteUpdateMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  input: UpdateMeetingInput,
  helpers?: Partial<MeetingHelpers>,
): Promise<MeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }

    // Check authorization (host or co-host)
    const authorized = await h.IsUserHostOrCoHost(meeting, user, provider);
    if (!authorized) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may modify this meeting.' };
    }

    if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
      return { Success: false, ErrorMessage: `Cannot modify a meeting with status '${meeting.Status}'.` };
    }

    // Reload under system user when caller is a CoHost (Host-only Update RLS) or when reading/writing FLS-protected PasscodeHash.
    const needsPrivilegedSave =
      !UUIDsEqual(meeting.HostUserID, user.ID) ||
      input.ClearPasscode === true ||
      Boolean(input.Passcode?.trim()) ||
      input.AccessPolicy !== undefined;
    const writableMeeting = needsPrivilegedSave ? await loadWritableMeetingAsSystem(meeting, provider, h) : meeting;

    if (input.Title !== undefined) {
      const trimmedTitle = input.Title.trim();
      if (!trimmedTitle) {
        return { Success: false, ErrorMessage: 'Meeting title cannot be empty.' };
      }
      writableMeeting.Title = trimmedTitle;
    }

    if (input.Description !== undefined) {
      writableMeeting.Description = input.Description?.trim() || null;
    }

    if (input.ScheduledStartAt !== undefined) {
      writableMeeting.ScheduledStartAt = input.ScheduledStartAt;
    }

    if (input.ScheduledEndAt !== undefined) {
      writableMeeting.ScheduledEndAt = input.ScheduledEndAt;
    }

    if (writableMeeting.ScheduledStartAt && writableMeeting.ScheduledEndAt && writableMeeting.ScheduledEndAt <= writableMeeting.ScheduledStartAt) {
      return { Success: false, ErrorMessage: 'Scheduled end time must be after scheduled start time.' };
    }

    if (input.RecordingPolicy !== undefined) {
      writableMeeting.RecordingPolicy = h.NormalizeRecordingPolicy(input.RecordingPolicy);
    }

    if (input.ChatPolicy !== undefined) {
      writableMeeting.ChatPolicy = h.NormalizeChatPolicy(input.ChatPolicy);
    }

    const nextAccessPolicy =
      input.AccessPolicy !== undefined
        ? NormalizeAccessPolicy(input.AccessPolicy, writableMeeting.AccessPolicy)
        : writableMeeting.AccessPolicy;

    const existingHasPasscode = await h.ResolveMeetingHasPasscode(writableMeeting, provider);
    const trimmedNewPasscode = input.Passcode?.trim() ?? '';
    const willHavePasscode = input.ClearPasscode ? false : trimmedNewPasscode ? true : existingHasPasscode;

    if (nextAccessPolicy === 'Passcode' && !willHavePasscode) {
      return {
        Success: false,
        ErrorMessage: 'A passcode is required when AccessPolicy is Passcode. Provide a passcode or switch AccessPolicy before clearing it.',
      };
    }

    if (input.AccessPolicy !== undefined) {
      writableMeeting.AccessPolicy = nextAccessPolicy;
    }

    if (input.WaitingRoomEnabled !== undefined) {
      writableMeeting.WaitingRoomEnabled = Boolean(input.WaitingRoomEnabled);
    }

    if (input.ClearPasscode) {
      writableMeeting.PasscodeHash = null;
    } else if (trimmedNewPasscode) {
      writableMeeting.PasscodeHash = HashMeetingPasscode(trimmedNewPasscode);
    }

    if (input.ScreenSharePolicy !== undefined) {
      writableMeeting.ScreenSharePolicy = NormalizeScreenSharePolicy(input.ScreenSharePolicy, writableMeeting.ScreenSharePolicy);
    }

    if (input.LockState !== undefined) {
      writableMeeting.LockState = NormalizeLockState(input.LockState);
    }

    if (input.AllowPhoneDialIn !== undefined) {
      writableMeeting.AllowPhoneDialIn = input.AllowPhoneDialIn;
      if (writableMeeting.AllowPhoneDialIn && !writableMeeting.DialInCode) {
        let phoneID = input.DialInPhoneNumberID?.trim() || writableMeeting.DialInPhoneNumberID;
        if (!phoneID) {
          const defPhone = await h.ResolveDefaultPhoneNumber(user, provider);
          phoneID = defPhone?.ID;
        }
        if (phoneID) {
          writableMeeting.DialInPhoneNumberID = phoneID;
          writableMeeting.DialInCode = await h.GenerateUniqueDialInCode(phoneID, user, provider);
        }
      }
    }

    if (input.DialInPhoneNumberID !== undefined && input.DialInPhoneNumberID.trim()) {
      writableMeeting.DialInPhoneNumberID = input.DialInPhoneNumberID.trim();
    }

    if (!(await writableMeeting.Save())) {
      const err = writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to update meeting.';
      return { Success: false, ErrorMessage: err };
    }

    // If participants specified in update, sync participants (upsert by UserID/AgentID/ExternalEmail). Every save is
    // acknowledged: a participant that did not persist fails the update BEFORE any agent is removed, so a failed
    // replacement can never delete the previously working scheduled agent, and the caller never reports "Added".
    if (input.Participants !== undefined) {
      const sync = await syncUpdatedParticipants(meeting, input.Participants, user, provider, h);
      if (!sync.Success) {
        return { Success: false, ErrorMessage: sync.ErrorMessage };
      }
    }

    if (input.RemoveAgentIDs && input.RemoveAgentIDs.length > 0) {
      const removal = await removeAgentParticipants(meeting.ID, input.RemoveAgentIDs, user, provider);
      if (!removal.Success) {
        return { Success: false, ErrorMessage: removal.ErrorMessage };
      }
    }

    const updatedParticipants = await h.LoadParticipants(writableMeeting.ID, user, provider);
    const isRecording = await h.IsMeetingRoomRecordingActive(writableMeeting);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(writableMeeting, updatedParticipants, { hasPasscode: willHavePasscode, isRecording }),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] UpdateMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Starts a meeting for the `StartMeeting` mutation (`MeetingResolver`): marks it `Live`, ensures its Interaction, starts
 * each agent participant in the room under an agent session created for it, starts an automatic recording, and mints the
 * caller's client token. An agent that fails to start doesn't fail the meeting; the session created for it is closed
 * (`Error`). When LiveKit is not configured it fails before it writes anything.
 *
 * A meeting that is already `Live` is only rejoined: the caller gets a token and nothing else starts. A second host's
 * join, or a second tab, must not bring a second copy of every agent into the room or start a second recording.
 */
export async function ExecuteStartMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  sessionManager: SessionManager,
  helpers?: Partial<MeetingHelpers>,
  options?: StartMeetingInput | null,
): Promise<StartMeetingResult> {
  const h = resolveHelpers(helpers);
  const turn = ResolveStartMeetingAgentTurnSettings(options);
  try {
    const meeting = await h.LoadMeetingEntity(meetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }

    const authorized = await h.IsUserHostOrCoHost(meeting, user, provider);
    if (!authorized) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may start this meeting.' };
    }

    if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
      return { Success: false, ErrorMessage: `Meeting cannot be started because its status is '${meeting.Status}'.` };
    }

    // Check the LiveKit config before the first write: without it the token mint at the end throws, and a start that
    // fails there would leave the meeting 'Live', its Interaction created and its agent sessions opened and closed (#7091).
    const tokenService = new LiveKitTokenService();
    tokenService.AssertConfigured();

    if (meeting.Status === 'Live') {
      const liveParticipants = await h.LoadParticipants(meeting.ID, user, provider);
      return await mintStartMeetingResult(tokenService, meeting, liveParticipants, user, h);
    }

    const writableMeeting = !UUIDsEqual(meeting.HostUserID, user.ID)
      ? await loadWritableMeetingAsSystem(meeting, provider, h)
      : meeting;

    const now = new Date();
    writableMeeting.Status = 'Live';
    writableMeeting.StartedAt = writableMeeting.StartedAt ?? now;
    if (!(await writableMeeting.Save())) {
      return { Success: false, ErrorMessage: writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to update meeting status to Live.' };
    }

    // 1. Create or get Interaction row for this meeting
    const interaction = await h.EnsureMeetingInteraction(writableMeeting, user, provider);

    // 2. Start all AI agent participants
    const participants = await h.LoadParticipants(writableMeeting.ID, user, provider);
    const agentParticipants = participants.filter((p) => p.Role === 'Agent' && p.AgentID);

    for (const ap of agentParticipants) {
      // Set once this agent's session exists, so a start that fails after it was created can close it.
      let createdSessionID: string | undefined;
      try {
        const createdSession = await sessionManager.CreateSession(
          { agentID: ap.AgentID!, userID: user.ID },
          user,
          provider,
        );
        createdSessionID = createdSession.ID;
        await LiveKitAgentRoomCoordinator.Instance.StartAgentRoomSession({
          AgentSessionID: createdSession.ID,
          RoomName: writableMeeting.RoomName,
          AgentID: ap.AgentID!,
          ContextUser: user,
          MetadataProvider: provider,
          TurnMode: turn.TurnMode,
          TurnAddressing: turn.TurnAddressing,
          // The session exists for this agent's time in the room alone: it closes when the agent leaves (the meeting is
          // ended, everyone leaves, the agent is stopped), not when the janitor finds it idle.
          Host: {
            OnSessionEnded: async (reason) => {
              await sessionManager.CloseSessionForEndedBridge(createdSession.ID, reason, user, provider);
            },
          },
        });
      } catch (agentErr) {
        LogError(`[MeetingResolver] Failed to start agent participant ${ap.AgentID} in room ${writableMeeting.RoomName}: ${agentErr instanceof Error ? agentErr.message : String(agentErr)}`);
        // The agent never joined, so the hook above never runs: close its session now (Error), not when the janitor finds
        // it idle. The coordinator has already closed any model session the start opened (#5308).
        if (createdSessionID) {
          await sessionManager.CloseSessionForFailedStart(createdSessionID, user, provider);
        }
      }
    }

    // 3. Initiate recording if RecordingPolicy is 'Automatic'
    const recordingStart = await startAutomaticMeetingRecordingIfNeeded(writableMeeting, interaction, user, provider, h);
    if (!recordingStart.Success) {
      writableMeeting.Status = 'Scheduled';
      writableMeeting.StartedAt = null;
      writableMeeting.RecordingPolicy = 'Allowed';
      await writableMeeting.Save().catch(() => undefined);
      return {
        Success: false,
        ErrorMessage: recordingStart.ErrorMessage ?? 'Failed to start automatic recording for meeting.',
      };
    }

    // 4. Mint LiveKit client token for the caller
    return await mintStartMeetingResult(tokenService, writableMeeting, participants, user, h, Boolean(recordingStart.EgressID));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] StartMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Shared recording startup lifecycle used by both `ExecuteStartMeeting` and `ExecuteCreateInstantMeeting`.
 * Initiates recording exactly once when `meeting.RecordingPolicy === 'Automatic'` and surfaces failures cleanly.
 */
async function startAutomaticMeetingRecordingIfNeeded(
  meeting: MJMeetingEntity,
  interaction: Awaited<ReturnType<MeetingHelpers['EnsureMeetingInteraction']>>,
  user: UserInfo,
  provider: IMetadataProvider,
  h: MeetingHelpers,
): Promise<{ Success: boolean; EgressID?: string; ErrorMessage?: string }> {
  if (meeting.RecordingPolicy !== 'Automatic') {
    return { Success: true };
  }
  try {
    const egress = await StartMeetingRoomRecording(meeting.RoomName, user, provider);
    if (!egress || !egress.EgressID) {
      const msg = 'Automatic recording did not return an EgressID.';
      LogError(`[MeetingResolver] ${msg} (room ${meeting.RoomName})`);
      return { Success: false, ErrorMessage: msg };
    }
    if (interaction) {
      await h.RecordInteractionEvent(interaction.ID, 'RecordingStarted', user, provider, { EgressID: egress.EgressID });
    }
    return { Success: true, EgressID: egress.EgressID };
  } catch (recErr) {
    const msg = recErr instanceof Error ? recErr.message : String(recErr);
    LogError(`[MeetingResolver] Automatic recording initiation failed for room ${meeting.RoomName}: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/** Mints the caller's client token for the meeting's room and builds the successful `StartMeeting` result. */
async function mintStartMeetingResult(
  tokenService: LiveKitTokenService,
  meeting: MJMeetingEntity,
  participants: Awaited<ReturnType<MeetingHelpers['LoadParticipants']>>,
  user: UserInfo,
  h: MeetingHelpers,
  isRecordingOverride?: boolean,
): Promise<StartMeetingResult> {
  const identity = LiveKitUserIdentity(user.ID);
  const isHost = UUIDsEqual(meeting.HostUserID, user.ID);
  const displayName = user.Name ?? user.Email;
  const mintedToken = isHost
    ? typeof tokenService.MintToken === 'function'
      ? await tokenService.MintToken({
          RoomName: meeting.RoomName,
          Identity: identity,
          DisplayName: displayName,
          Role: 'host',
          CanPublish: true,
          CanSubscribe: true,
          CanPublishData: true,
        })
      : await tokenService.MintClientToken(meeting.RoomName, identity, displayName, undefined, 'host')
    : await tokenService.MintClientToken(meeting.RoomName, identity, displayName);
  const isRecording = isRecordingOverride ?? (await h.IsMeetingRoomRecordingActive(meeting));
  return {
    Success: true,
    Meeting: h.MapMeetingToType(meeting, participants, { isRecording }),
    RoomName: meeting.RoomName,
    ClientToken: mintedToken.Token,
  };
}

export async function ExecuteEndMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  helpers?: Partial<MeetingHelpers>,
): Promise<MeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(meetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }

    const authorized = await h.IsUserHostOrCoHost(meeting, user, provider);
    if (!authorized) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may end this meeting.' };
    }

    const writableMeeting = !UUIDsEqual(meeting.HostUserID, user.ID)
      ? await loadWritableMeetingAsSystem(meeting, provider, h)
      : meeting;

    const now = new Date();
    writableMeeting.Status = 'Ended';
    writableMeeting.EndedAt = now;
    if (!(await writableMeeting.Save())) {
      return { Success: false, ErrorMessage: writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to update meeting status to Ended.' };
    }

    // 1. Stop all AI agents in room
    try {
      await LiveKitAgentRoomCoordinator.Instance.StopAllAgentsInRoom(writableMeeting.RoomName, 'Explicit', user, provider);
    } catch (err) {
      LogError(`[MeetingResolver] Error stopping agents for room ${writableMeeting.RoomName}: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 2. Close Interaction record if exists
    await h.CloseMeetingInteraction(writableMeeting.RoomName, user, provider);

    const participants = await h.LoadParticipants(writableMeeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(writableMeeting, participants, { isRecording: false }),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] EndMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

export async function ExecuteCancelMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  helpers?: Partial<MeetingHelpers>,
): Promise<MeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(meetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }

    const authorized = await h.IsUserHostOrCoHost(meeting, user, provider);
    if (!authorized) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may cancel this meeting.' };
    }

    const writableMeeting = !UUIDsEqual(meeting.HostUserID, user.ID)
      ? await loadWritableMeetingAsSystem(meeting, provider, h)
      : meeting;

    writableMeeting.Status = 'Cancelled';
    if (!(await writableMeeting.Save())) {
      return { Success: false, ErrorMessage: writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to cancel meeting.' };
    }

    const participants = await h.LoadParticipants(writableMeeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(writableMeeting, participants, { isRecording: false }),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] CancelMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

export async function ExecuteRSVPMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  input: RSVPMeetingInput,
  helpers?: Partial<MeetingHelpers>,
): Promise<MeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();

    const validStatuses: MJMeetingParticipantEntity['InviteStatus'][] = ['Accepted', 'Declined', 'Tentative'];
    const statusInput = input.InviteStatus.trim();
    const matchedStatus = validStatuses.find((s) => s.toLowerCase() === statusInput.toLowerCase());
    if (!matchedStatus) {
      return { Success: false, ErrorMessage: `Invalid RSVP status: '${statusInput}'. Expected Accepted, Declined, or Tentative.` };
    }

    const escapedMeetingID = EscapeSQLString(input.MeetingID.trim());
    const escapedUserID = EscapeSQLString(user.ID);

    const pResult = await rv.RunView<MJMeetingParticipantEntity>(
      {
        EntityName: 'MJ: Meeting Participants',
        ExtraFilter: `MeetingID = '${escapedMeetingID}' AND UserID = '${escapedUserID}'`,
        ResultType: 'entity_object',
      },
      user,
    );

    if (!pResult.Success || !pResult.Results || pResult.Results.length === 0) {
      return { Success: false, ErrorMessage: 'Participant record not found for the caller in this meeting.' };
    }

    const participant = pResult.Results[0];
    // Preserve host-only write RLS on MeetingParticipant by performing validated RSVP status save as system user when available
    let targetToSave = participant;
    const systemUser = UserCache.Instance?.GetSystemUser();
    if (systemUser) {
      const sysRes = await rv.RunView<MJMeetingParticipantEntity>(
        {
          EntityName: 'MJ: Meeting Participants',
          ExtraFilter: `ID = '${EscapeSQLString(participant.ID)}'`,
          ResultType: 'entity_object',
        },
        systemUser,
      );
      if (sysRes.Success && sysRes.Results && sysRes.Results.length > 0) {
        targetToSave = sysRes.Results[0];
      }
    }
    targetToSave.InviteStatus = matchedStatus;
    if (!(await targetToSave.Save())) {
      return { Success: false, ErrorMessage: targetToSave.LatestResult?.CompleteMessage ?? 'Failed to save RSVP response.' };
    }

    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }

    const participants = await h.LoadParticipants(meeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(meeting, participants),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] RSVPMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Creates an instant ad-hoc Live meeting with zero required AI agent and a collision-safe
 * 10-character JoinCode, immediately minting the Host's LiveKit JWT so the caller enters
 * the live room in a single round-trip.
 */
export async function ExecuteCreateInstantMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  input?: CreateInstantMeetingInput,
  helpers?: Partial<MeetingHelpers>,
): Promise<StartMeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const trimmedPasscode = input?.Passcode?.trim() ?? '';
    const accessPolicy = NormalizeAccessPolicy(input?.AccessPolicy, trimmedPasscode ? 'Passcode' : 'Open');
    if (accessPolicy === 'Passcode' && !trimmedPasscode) {
      return { Success: false, ErrorMessage: 'A passcode is required when AccessPolicy is Passcode.' };
    }

    const tokenService = new LiveKitTokenService();
    tokenService.AssertConfigured();

    const joinCode = await GenerateUniqueJoinCode(user, provider);
    if (!joinCode) {
      return { Success: false, ErrorMessage: 'Failed to generate a unique join code for this instant meeting.' };
    }

    const now = new Date();
    const roomName = `mj-mtg-${randomUUID()}`;
    const hostDisplay = user.Name?.trim() || user.Email?.trim() || 'Host';
    const title = input?.Title?.trim() || `${hostDisplay}'s Instant Meeting`;

    const createActor = trimmedPasscode ? (UserCache.Instance?.GetSystemUser() ?? user) : user;
    const meeting = await provider.GetEntityObject<MJMeetingEntity>('MJ: Meetings', createActor);
    meeting.Title = title;
    meeting.Description = input?.Description?.trim() || null;
    meeting.HostUserID = user.ID;
    meeting.RoomName = roomName;
    meeting.Status = 'Live';
    meeting.StartedAt = now;
    meeting.AllowPhoneDialIn = false;
    meeting.RecordingPolicy = h.NormalizeRecordingPolicy(input?.RecordingPolicy);
    meeting.ChatPolicy = h.NormalizeChatPolicy(input?.ChatPolicy);
    meeting.JoinCode = joinCode;
    // Default instant meetings to Open + WaitingRoomEnabled so shared /meet/:code links work cleanly while holding external guests behind the host admission gate.
    meeting.AccessPolicy = accessPolicy;
    meeting.WaitingRoomEnabled = input?.WaitingRoomEnabled ?? true;
    meeting.ScreenSharePolicy = NormalizeScreenSharePolicy(input?.ScreenSharePolicy, 'Everyone');
    meeting.LockState = 'Unlocked';
    meeting.SourceEntityID = input?.SourceEntityID?.trim() || null;
    meeting.SourceRecordID = input?.SourceRecordID?.trim() || null;
    if (trimmedPasscode) {
      meeting.PasscodeHash = HashMeetingPasscode(trimmedPasscode);
    }

    if (!(await meeting.Save())) {
      const err = meeting.LatestResult?.CompleteMessage ?? 'Failed to create instant meeting.';
      LogError(`[MeetingResolver] CreateInstantMeeting save failed: ${err}`);
      return { Success: false, ErrorMessage: err };
    }

    const hostParticipant = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', user);
    hostParticipant.MeetingID = meeting.ID;
    hostParticipant.UserID = user.ID;
    hostParticipant.Role = 'Host';
    hostParticipant.InviteStatus = 'Accepted';
    hostParticipant.JoinedAt = now;
    const hostSaved = await hostParticipant.Save().catch((err) => {
      LogError(`[MeetingResolver] CreateInstantMeeting host participant save threw: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    });
    if (!hostSaved) {
      if (typeof meeting.Delete === 'function') {
        await meeting.Delete().catch(() => undefined);
      }
      return {
        Success: false,
        ErrorMessage: hostParticipant.LatestResult?.CompleteMessage ?? 'Failed to persist host participant record.',
      };
    }

    const interaction = await h.EnsureMeetingInteraction(meeting, user, provider);
    const recordingStart = await startAutomaticMeetingRecordingIfNeeded(meeting, interaction, user, provider, h);
    if (!recordingStart.Success) {
      meeting.Status = 'Cancelled';
      meeting.RecordingPolicy = 'Allowed';
      await meeting.Save().catch(() => undefined);
      return {
        Success: false,
        ErrorMessage: recordingStart.ErrorMessage ?? 'Failed to start automatic recording for instant meeting.',
      };
    }

    const participants = [h.MapParticipantToType(hostParticipant, user.Name, user.Email)];
    const tokenResult = await tokenService.MintToken({
      RoomName: meeting.RoomName,
      Identity: LiveKitUserIdentity(user.ID),
      DisplayName: hostDisplay,
      Role: 'host',
      CanPublish: true,
      CanSubscribe: true,
      CanPublishData: true,
    });

    return {
      Success: true,
      RoomName: meeting.RoomName,
      ClientToken: tokenResult.Token,
      Meeting: h.MapMeetingToType(meeting, participants, {
        hasPasscode: Boolean(trimmedPasscode),
        isRecording: Boolean(recordingStart.EgressID),
      }),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] CreateInstantMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Deletes the meeting's `Agent` participants whose `AgentID` is listed (replacing or clearing a scheduled AI co-host).
 * Runs as the updating host, after the update was authorized; a failed delete fails the update with its reason.
 */
async function removeAgentParticipants(
  meetingID: string,
  agentIDs: readonly string[],
  user: UserInfo,
  provider: IMetadataProvider,
): Promise<{ Success: boolean; ErrorMessage?: string }> {
  const wanted = agentIDs.map((id) => id?.trim()).filter((id): id is string => Boolean(id));
  if (wanted.length === 0) {
    return { Success: true };
  }
  const rv = RunView.FromMetadataProvider(provider);
  const list = wanted.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const res = await rv.RunView<MJMeetingParticipantEntity>(
    {
      EntityName: 'MJ: Meeting Participants',
      ExtraFilter: `MeetingID = '${EscapeSQLString(meetingID)}' AND AgentID IN (${list})`,
      ResultType: 'entity_object',
    },
    user,
  );
  if (!res.Success) {
    return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to load the agent participants to remove.' };
  }
  for (const participant of res.Results ?? []) {
    if (!(await participant.Delete())) {
      return { Success: false, ErrorMessage: participant.LatestResult?.CompleteMessage ?? 'Failed to remove an agent from the meeting.' };
    }
  }
  return { Success: true };
}

/** Outcome of syncing an update's participant roster. */
interface ParticipantSyncResult {
  Success: boolean;
  ErrorMessage?: string;
}

/**
 * Upserts an update's participants (by UserID / AgentID / ExternalEmail). Stops at the first participant whose save
 * returns `false` and reports it, so the caller can fail the whole update before removing anything.
 */
async function syncUpdatedParticipants(
  meeting: MJMeetingEntity,
  inputs: MeetingParticipantInput[],
  user: UserInfo,
  provider: IMetadataProvider,
  h: MeetingHelpers,
): Promise<ParticipantSyncResult> {
  const existing = await h.LoadParticipants(meeting.ID, user, provider);
  const findExisting = indexParticipants(existing);
  for (const pInput of inputs) {
    const match = findExisting(pInput);
    const result = match
      ? await updateExistingParticipantRole(match, pInput, user, provider, h)
      : await addUpdatedParticipant(meeting, pInput, user, provider, h);
    if (!result.Success) {
      return result;
    }
  }
  return { Success: true };
}

/** Applies a role change to a participant already on the roster (never the caller's own row). */
async function updateExistingParticipantRole(
  match: MeetingParticipantType,
  pInput: MeetingParticipantInput,
  user: UserInfo,
  provider: IMetadataProvider,
  h: MeetingHelpers,
): Promise<ParticipantSyncResult> {
  const isSelf = pInput.UserID && UUIDsEqual(pInput.UserID, user.ID);
  if (isSelf || !pInput.Role) {
    return { Success: true };
  }
  const rv = RunView.FromMetadataProvider(provider);
  const partRes = await rv.RunView<MJMeetingParticipantEntity>(
    {
      EntityName: 'MJ: Meeting Participants',
      ExtraFilter: `ID = '${EscapeSQLString(match.ID)}'`,
      ResultType: 'entity_object',
    },
    user,
  );
  if (!partRes.Success || !partRes.Results || partRes.Results.length === 0) {
    return { Success: true }; // the row is gone: nothing to update
  }
  const part = partRes.Results[0];
  part.Role = h.NormalizeParticipantRole(pInput.Role, part.Role);
  if (!(await part.Save())) {
    return { Success: false, ErrorMessage: participantSaveError(part, 'update a participant') };
  }
  return { Success: true };
}

/** Seats a participant that was not on the roster yet; the invite notification goes out only after the save succeeds. */
async function addUpdatedParticipant(
  meeting: MJMeetingEntity,
  pInput: MeetingParticipantInput,
  user: UserInfo,
  provider: IMetadataProvider,
  h: MeetingHelpers,
): Promise<ParticipantSyncResult> {
  const newPart = await provider.GetEntityObject<MJMeetingParticipantEntity>('MJ: Meeting Participants', user);
  newPart.MeetingID = meeting.ID;
  if (pInput.AgentID && pInput.AgentID.trim()) {
    newPart.AgentID = pInput.AgentID.trim();
    newPart.Role = 'Agent';
    newPart.InviteStatus = 'Accepted';
  } else if (pInput.UserID && pInput.UserID.trim()) {
    newPart.UserID = pInput.UserID.trim();
    newPart.Role = h.NormalizeParticipantRole(pInput.Role, 'Attendee');
    newPart.InviteStatus = 'Invited';
  } else {
    newPart.ExternalName = pInput.ExternalName?.trim() || null;
    newPart.ExternalEmail = pInput.ExternalEmail?.trim() || null;
    newPart.ExternalPhone = pInput.ExternalPhone?.trim() || null;
    newPart.Role = h.NormalizeParticipantRole(pInput.Role, 'Attendee');
    newPart.InviteStatus = 'Invited';
  }
  if (!(await newPart.Save())) {
    return { Success: false, ErrorMessage: participantSaveError(newPart, 'add a participant') };
  }
  if (newPart.UserID) {
    void h.SendMeetingInviteNotification(meeting, newPart.UserID, user, provider);
  }
  return { Success: true };
}

/** A participant save failure message that names what failed. */
function participantSaveError(part: MJMeetingParticipantEntity, action: string): string {
  const detail = part.LatestResult?.CompleteMessage;
  return `The meeting was updated, but it failed to ${action}${detail ? `: ${detail}` : '.'} No agents were removed.`;
}

/** Bridge turn mode a scheduled agent starts with. */
type StartTurnMode = NonNullable<StartAgentRoomSessionParams['TurnMode']>;
/** Bridge addressing mode a scheduled agent starts with. */
type StartTurnAddressing = NonNullable<StartAgentRoomSessionParams['TurnAddressing']>;

const START_TURN_MODES: readonly StartTurnMode[] = ['Passive', 'Active', 'Hybrid'];
const START_TURN_ADDRESSING: readonly StartTurnAddressing[] = ['Auto', 'ModelSide', 'Regex'];

/**
 * Resolves the turn settings scheduled agents start with: the caller's `AgentTurnMode` / `AgentTurnAddressing` when
 * they name a valid bridge value, else the historic defaults `Active` / `Auto`.
 */
export function ResolveStartMeetingAgentTurnSettings(options?: StartMeetingInput | null): {
  TurnMode: StartTurnMode;
  TurnAddressing: StartTurnAddressing;
} {
  const mode = START_TURN_MODES.find((m) => m === options?.AgentTurnMode?.trim());
  const addressing = START_TURN_ADDRESSING.find((a) => a === options?.AgentTurnAddressing?.trim());
  return { TurnMode: mode ?? 'Active', TurnAddressing: addressing ?? 'Auto' };
}
