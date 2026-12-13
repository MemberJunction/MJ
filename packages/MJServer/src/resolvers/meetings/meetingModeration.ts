import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type {
  MJMeetingEntity,
  MJMeetingParticipantEntity,
  MJMeetingWaitingRoomEntryEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
  GuestParticipantIdentity,
  LiveKitParticipantService,
  LiveKitTokenService,
  LiveKitUserIdentity,
} from '@memberjunction/livekit-room-server';
import {
  HostMuteParticipantInput,
  LockMeetingInput,
  ModerationActionResult,
  MuteAllResult,
  PromoteToCoHostInput,
  RemoveAndBanParticipantInput,
  StartMeetingResult,
} from './meetingTypes.js';
import * as defaultHelpers from './meetingHelpers.js';
import { NormalizeLockState } from './meetingSecurityHelpers.js';

export type ModerationHelpers = typeof defaultHelpers;

function resolveHelpers(overrides?: Partial<ModerationHelpers>): ModerationHelpers {
  return { ...defaultHelpers, ...overrides };
}

function getSystemOrUser(fallbackUser: UserInfo): UserInfo {
  return UserCache.Instance?.GetSystemUser() ?? fallbackUser;
}

async function loadParticipantEntity(
  participantID: string,
  user: UserInfo,
  provider: IMetadataProvider,
): Promise<MJMeetingParticipantEntity | null> {
  const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
  const res = await rv.RunView<MJMeetingParticipantEntity>(
    {
      EntityName: 'MJ: Meeting Participants',
      ExtraFilter: `ID = '${EscapeSQLString(participantID.trim())}'`,
      ResultType: 'entity_object',
    },
    user,
  );
  return res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : null;
}

/**
 * Promotes or demotes a meeting participant to/from `CoHost`. Only the original `Meeting.HostUserID`
 * may promote or demote CoHosts, and AI `Agent` participants cannot be promoted.
 */
export async function ExecutePromoteToCoHost(
  provider: IMetadataProvider,
  user: UserInfo,
  input: PromoteToCoHostInput,
  helpers?: Partial<ModerationHelpers>,
): Promise<ModerationActionResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!UUIDsEqual(meeting.HostUserID, user.ID)) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the meeting host may promote or demote co-hosts.' };
    }

    const participant = await loadParticipantEntity(input.ParticipantID, user, provider);
    if (!participant || !UUIDsEqual(participant.MeetingID, meeting.ID)) {
      return { Success: false, ErrorMessage: 'Participant not found in this meeting.' };
    }
    if (participant.Role === 'Agent') {
      return { Success: false, ErrorMessage: 'AI agent participants cannot be promoted to co-host.' };
    }
    if (participant.UserID && UUIDsEqual(participant.UserID, meeting.HostUserID)) {
      return { Success: false, ErrorMessage: 'The primary meeting host cannot be changed to CoHost.' };
    }

    const promote = input.Promote !== false;
    participant.Role = promote ? 'CoHost' : participant.UserID ? 'Attendee' : 'Guest';
    participant.PromotedToCoHostAt = promote ? new Date() : null;
    if (!(await participant.Save())) {
      return { Success: false, ErrorMessage: participant.LatestResult?.CompleteMessage ?? 'Failed to update participant role.' };
    }

    const updatedParticipants = await h.LoadParticipants(meeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(meeting, updatedParticipants),
      Participant: h.MapParticipantToType(participant),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] PromoteToCoHost exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/** Server-side audio mute/unmute of a live participant authorized for Host or active CoHost. */
export async function ExecuteHostMuteParticipant(
  provider: IMetadataProvider,
  user: UserInfo,
  input: HostMuteParticipantInput,
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
  helpers?: Partial<ModerationHelpers>,
): Promise<ModerationActionResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await h.IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may mute participants.' };
    }
    const muted = input.Muted !== false;
    const res = await participantService.MuteParticipantAudio(meeting.RoomName, input.TargetIdentity.trim(), muted);
    if (!res.Success) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to mute participant.' };
    }
    return { Success: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] HostMuteParticipant exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/** Server-side mutes audio for every active non-caller participant in the meeting room. */
export async function ExecuteHostMuteAll(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
  helpers?: Partial<ModerationHelpers>,
): Promise<MuteAllResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(meetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.', MutedIdentities: [] };
    }
    if (!(await h.IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may mute all participants.', MutedIdentities: [] };
    }

    const callerIdentity = LiveKitUserIdentity(user.ID);
    const participants = await h.LoadParticipants(meeting.ID, user, provider);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const wrRes = await rv.RunView<{ ID: string; MeetingParticipantID: string | null }>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND Status = 'Admitted'`,
        Fields: ['ID', 'MeetingParticipantID'],
        ResultType: 'simple',
      },
      user,
    );

    const identities = new Set<string>();
    for (const p of participants) {
      if (p.BannedAt) {
        continue;
      }
      if (p.UserID) {
        const id = LiveKitUserIdentity(p.UserID);
        if (id !== callerIdentity) {
          identities.add(id);
        }
      }
    }
    if (wrRes.Success && wrRes.Results) {
      for (const entry of wrRes.Results) {
        identities.add(GuestParticipantIdentity(entry.ID));
      }
    }

    if (identities.size === 0) {
      return { Success: true, MutedIdentities: [] };
    }

    const batchRes = await participantService.MuteAllParticipantsAudio(meeting.RoomName, Array.from(identities));
    return {
      Success: batchRes.Success,
      ErrorMessage: batchRes.ErrorMessage,
      MutedIdentities: batchRes.MutedIdentities,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] HostMuteAll exception: ${msg}`);
    return { Success: false, ErrorMessage: msg, MutedIdentities: [] };
  }
}

/** Sends a server-routed `mj.moderation` prompt asking a muted participant to unmute. */
export async function ExecuteRequestParticipantUnmute(
  provider: IMetadataProvider,
  user: UserInfo,
  input: HostMuteParticipantInput,
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
  helpers?: Partial<ModerationHelpers>,
): Promise<ModerationActionResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await h.IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may request unmute.' };
    }
    const res = await participantService.RequestParticipantUnmute(
      meeting.RoomName,
      input.TargetIdentity.trim(),
      LiveKitUserIdentity(user.ID),
    );
    if (!res.Success) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to request participant unmute.' };
    }
    return { Success: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] RequestParticipantUnmute exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/** Stops a participant's camera video track server-side. */
export async function ExecuteStopParticipantVideo(
  provider: IMetadataProvider,
  user: UserInfo,
  input: HostMuteParticipantInput,
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
  helpers?: Partial<ModerationHelpers>,
): Promise<ModerationActionResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await h.IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may stop participant video.' };
    }
    const res = await participantService.StopParticipantVideo(meeting.RoomName, input.TargetIdentity.trim());
    if (!res.Success) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to stop participant video.' };
    }
    return { Success: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] StopParticipantVideo exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Removes a participant from LiveKit and permanently bans them from rejoining this meeting (`BannedAt` set,
 * Waiting Room entry marked `Denied`, LiveKit `removeParticipant` executed). Protects the primary Host from
 * removal and prevents CoHosts from banning fellow CoHosts.
 */
export async function ExecuteRemoveAndBanParticipant(
  provider: IMetadataProvider,
  user: UserInfo,
  input: RemoveAndBanParticipantInput,
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
  helpers?: Partial<ModerationHelpers>,
): Promise<ModerationActionResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await h.IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may remove and ban participants.' };
    }

    const sysUser = getSystemOrUser(user);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const isCallerHost = UUIDsEqual(meeting.HostUserID, user.ID);
    const now = new Date();

    let participant: MJMeetingParticipantEntity | null = null;
    if (input.TargetParticipantID?.trim()) {
      participant = await loadParticipantEntity(input.TargetParticipantID, sysUser, provider);
    } else if (input.TargetWaitingRoomEntryID?.trim()) {
      const wrLookup = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
        {
          EntityName: 'MJ: Meeting Waiting Room Entries',
          ExtraFilter: `ID = '${EscapeSQLString(input.TargetWaitingRoomEntryID.trim())}' AND MeetingID = '${EscapeSQLString(meeting.ID)}'`,
          ResultType: 'entity_object',
        },
        sysUser,
      );
      const entry = wrLookup.Success && wrLookup.Results?.[0] ? wrLookup.Results[0] : null;
      if (entry?.MeetingParticipantID) {
        participant = await loadParticipantEntity(entry.MeetingParticipantID, sysUser, provider);
      }
      if (entry) {
        entry.Status = 'Denied';
        entry.DecidedAt = now;
        entry.DecidedByUserID = user.ID;
        entry.DecisionNote = input.Reason?.trim() || 'Removed and banned by host.';
        await entry.Save();
      }
    } else if (input.TargetIdentity?.trim()) {
      const tid = input.TargetIdentity.trim().toLowerCase();
      if (tid.startsWith('user-')) {
        const uid = tid.slice('user-'.length);
        const pLookup = await rv.RunView<MJMeetingParticipantEntity>(
          {
            EntityName: 'MJ: Meeting Participants',
            ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND UserID = '${EscapeSQLString(uid)}'`,
            ResultType: 'entity_object',
          },
          sysUser,
        );
        participant = pLookup.Success && pLookup.Results?.[0] ? pLookup.Results[0] : null;
      } else if (tid.startsWith('guest-')) {
        const wrId = tid.slice('guest-'.length);
        const wrLookup = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
          {
            EntityName: 'MJ: Meeting Waiting Room Entries',
            ExtraFilter: `ID = '${EscapeSQLString(wrId)}' AND MeetingID = '${EscapeSQLString(meeting.ID)}'`,
            ResultType: 'entity_object',
          },
          sysUser,
        );
        const entry = wrLookup.Success && wrLookup.Results?.[0] ? wrLookup.Results[0] : null;
        if (entry) {
          if (entry.MeetingParticipantID) {
            participant = await loadParticipantEntity(entry.MeetingParticipantID, sysUser, provider);
          }
          entry.Status = 'Denied';
          entry.DecidedAt = now;
          entry.DecidedByUserID = user.ID;
          entry.DecisionNote = input.Reason?.trim() || 'Removed and banned by host.';
          await entry.Save();
        }
      }
    }

    if (participant) {
      if (!UUIDsEqual(participant.MeetingID, meeting.ID)) {
        return { Success: false, ErrorMessage: 'Participant does not belong to this meeting.' };
      }
      if (participant.UserID && UUIDsEqual(participant.UserID, meeting.HostUserID)) {
        return { Success: false, ErrorMessage: 'Cannot remove or ban the meeting host.' };
      }
      if (!isCallerHost && participant.Role === 'CoHost') {
        return { Success: false, ErrorMessage: 'Only the primary host may remove or ban a co-host.' };
      }

      participant.BannedAt = now;
      participant.LeftAt = participant.LeftAt ?? now;
      participant.Role = participant.UserID ? 'Attendee' : participant.Role;
      if (!(await participant.Save())) {
        return { Success: false, ErrorMessage: participant.LatestResult?.CompleteMessage ?? 'Failed to record ban.' };
      }

      // Also mark any waiting-room entries linked to this participant as Denied
      const linkedEntries = await rv.RunView<MJMeetingWaitingRoomEntryEntity>(
        {
          EntityName: 'MJ: Meeting Waiting Room Entries',
          ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND MeetingParticipantID = '${EscapeSQLString(participant.ID)}'`,
          ResultType: 'entity_object',
        },
        sysUser,
      );
      if (linkedEntries.Success && linkedEntries.Results) {
        for (const le of linkedEntries.Results) {
          le.Status = 'Denied';
          le.DecidedAt = now;
          le.DecidedByUserID = user.ID;
          le.DecisionNote = input.Reason?.trim() || 'Removed and banned by host.';
          await le.Save();
        }
      }
    }

    const identityToEvict =
      input.TargetIdentity?.trim() ||
      (participant?.UserID ? LiveKitUserIdentity(participant.UserID) : undefined) ||
      (input.TargetWaitingRoomEntryID?.trim() ? GuestParticipantIdentity(input.TargetWaitingRoomEntryID.trim()) : undefined);

    if (identityToEvict && participantService.IsConfigured) {
      await participantService.RemoveParticipant(meeting.RoomName, identityToEvict);
    }

    const updatedParticipants = await h.LoadParticipants(meeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(meeting, updatedParticipants),
      Participant: participant ? h.MapParticipantToType(participant) : undefined,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] RemoveAndBanParticipant exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/** Locks or unlocks a meeting so new non-host entrants are blocked when `Locked`. */
export async function ExecuteLockMeeting(
  provider: IMetadataProvider,
  user: UserInfo,
  input: LockMeetingInput,
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
  helpers?: Partial<ModerationHelpers>,
): Promise<ModerationActionResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(input.MeetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await h.IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may lock or unlock this meeting.' };
    }

    const nextLockState = NormalizeLockState(input.LockState);
    meeting.LockState = nextLockState;
    if (!(await meeting.Save())) {
      return { Success: false, ErrorMessage: meeting.LatestResult?.CompleteMessage ?? 'Failed to update meeting lock state.' };
    }

    if (participantService.IsConfigured) {
      await participantService.UpdateRoomLockState(meeting.RoomName, nextLockState, meeting.AccessPolicy);
    }

    const participants = await h.LoadParticipants(meeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(meeting, participants),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] LockMeeting exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Allows the original `Meeting.HostUserID` to reclaim Host authority and obtain a fresh `host` LiveKit token
 * even if they disconnected or the meeting is currently locked.
 */
export async function ExecuteReclaimHost(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  demoteCoHosts = false,
  helpers?: Partial<ModerationHelpers>,
): Promise<StartMeetingResult> {
  const h = resolveHelpers(helpers);
  try {
    const meeting = await h.LoadMeetingEntity(meetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!UUIDsEqual(meeting.HostUserID, user.ID)) {
      return { Success: false, ErrorMessage: 'Unauthorized: only the original meeting host can reclaim host control.' };
    }
    if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
      return { Success: false, ErrorMessage: `Cannot reclaim host on a meeting with status '${meeting.Status}'.` };
    }

    const tokenService = new LiveKitTokenService();
    tokenService.AssertConfigured();

    const sysUser = getSystemOrUser(user);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const pRes = await rv.RunView<MJMeetingParticipantEntity>(
      {
        EntityName: 'MJ: Meeting Participants',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}'`,
        ResultType: 'entity_object',
      },
      sysUser,
    );

    if (pRes.Success && pRes.Results) {
      for (const p of pRes.Results) {
        if (p.UserID && UUIDsEqual(p.UserID, meeting.HostUserID)) {
          if (p.Role !== 'Host' || p.BannedAt != null) {
            p.Role = 'Host';
            p.BannedAt = null;
            await p.Save();
          }
        } else if (demoteCoHosts && p.Role === 'CoHost') {
          p.Role = p.UserID ? 'Attendee' : 'Guest';
          p.PromotedToCoHostAt = null;
          await p.Save();
        }
      }
    }

    const tokenResult = await tokenService.MintToken({
      RoomName: meeting.RoomName,
      Identity: LiveKitUserIdentity(user.ID),
      DisplayName: user.Name?.trim() || user.Email || 'Host',
      Role: 'host',
      CanPublish: true,
      CanSubscribe: true,
      CanPublishData: true,
    });

    const updatedParticipants = await h.LoadParticipants(meeting.ID, user, provider);
    return {
      Success: true,
      RoomName: meeting.RoomName,
      ClientToken: tokenResult.Token,
      Meeting: h.MapMeetingToType(meeting, updatedParticipants),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] ReclaimHost exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}
