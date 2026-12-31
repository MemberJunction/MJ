import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type {
  MJMeetingEntity,
  MJMeetingParticipantEntity,
  MJMeetingWaitingRoomEntryEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
  DirectGuestParticipantIdentity,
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
  SetParticipantScreenShareInput,
  StartMeetingResult,
  UpdateMeetingScreenSharePolicyInput,
} from './meetingTypes.js';
import * as defaultHelpers from './meetingHelpers.js';
import { GuestBanTracker, NormalizeLockState, NormalizeScreenSharePolicy } from './meetingSecurityHelpers.js';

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
  participantService: LiveKitParticipantService = new LiveKitParticipantService(),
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

    if (participant.UserID && participantService.IsConfigured && typeof participantService.BroadcastModerationEvent === 'function') {
      await participantService
        .BroadcastModerationEvent(meeting.RoomName, {
          Action: 'RoleUpdated',
          TargetIdentity: LiveKitUserIdentity(participant.UserID),
          Role: participant.Role,
          ParticipantID: participant.ID,
        })
        .catch(() => undefined);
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

    const sysUser = getSystemOrUser(user);
    const callerIdentity = LiveKitUserIdentity(user.ID);
    const participants = await h.LoadParticipants(meeting.ID, sysUser, provider);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const wrRes = await rv.RunView<{ ID: string; MeetingParticipantID: string | null }>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND Status = 'Admitted'`,
        Fields: ['ID', 'MeetingParticipantID'],
        ResultType: 'simple',
      },
      sysUser,
    );

    const activeParticipantById = new Map(
      participants.filter((p) => !p.BannedAt && !p.LeftAt).map((p) => [p.ID.toLowerCase(), p]),
    );
    const admittedParticipantIds = new Set<string>();
    const identities = new Set<string>();
    if (wrRes.Success && wrRes.Results) {
      for (const entry of wrRes.Results) {
        if (entry.MeetingParticipantID) {
          admittedParticipantIds.add(entry.MeetingParticipantID.toLowerCase());
          if (!activeParticipantById.has(entry.MeetingParticipantID.toLowerCase())) {
            continue;
          }
        }
        identities.add(GuestParticipantIdentity(entry.ID));
      }
    }

    for (const p of participants) {
      if (p.BannedAt || p.LeftAt) {
        continue;
      }
      if (p.UserID) {
        const id = LiveKitUserIdentity(p.UserID);
        if (id !== callerIdentity) {
          identities.add(id);
        }
      } else if (!p.AgentID && p.Role === 'Guest' && !admittedParticipantIds.has(p.ID.toLowerCase())) {
        identities.add(DirectGuestParticipantIdentity(p.ID));
      }
    }

    if (identities.size === 0) {
      return { Success: true, MutedIdentities: [], FailedIdentities: [] };
    }

    const batchRes = await participantService.MuteAllParticipantsAudio(meeting.RoomName, Array.from(identities));
    return {
      Success: batchRes.Success,
      ErrorMessage: batchRes.ErrorMessage,
      MutedIdentities: batchRes.MutedIdentities,
      FailedIdentities: batchRes.FailedIdentities,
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
      } else if (tid.startsWith('guest-direct-')) {
        const directParticipantId = tid.slice('guest-direct-'.length);
        participant = await loadParticipantEntity(directParticipantId, sysUser, provider);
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
          GuestBanTracker.Instance.BanByTarget(meeting.ID, {
            entryId: le.ID,
            participantId: participant.ID,
            includeIp: true,
          });
        }
      }
      GuestBanTracker.Instance.BanByTarget(meeting.ID, {
        participantId: participant.ID,
        includeIp: true,
      });
    }

    const rawEntryIdFromIdentity = input.TargetIdentity?.trim().toLowerCase().startsWith('guest-') &&
      !input.TargetIdentity.trim().toLowerCase().startsWith('guest-direct-')
      ? input.TargetIdentity.trim().slice('guest-'.length)
      : undefined;
    const banEntryId = input.TargetWaitingRoomEntryID?.trim() || rawEntryIdFromIdentity;
    if (banEntryId) {
      GuestBanTracker.Instance.BanByTarget(meeting.ID, {
        entryId: banEntryId,
        participantId: participant?.ID,
        includeIp: true,
      });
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
    const sysUser = getSystemOrUser(user);
    const writableMeeting = !UUIDsEqual(meeting.HostUserID, user.ID)
      ? ((await h.LoadMeetingEntity(meeting.ID, sysUser, provider)) ?? meeting)
      : meeting;
    writableMeeting.LockState = nextLockState;
    if (!(await writableMeeting.Save())) {
      return { Success: false, ErrorMessage: writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to update meeting lock state.' };
    }

    if (participantService.IsConfigured) {
      await participantService.UpdateRoomLockState(writableMeeting.RoomName, nextLockState, writableMeeting.AccessPolicy);
    }

    const participants = await h.LoadParticipants(writableMeeting.ID, user, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(writableMeeting, participants),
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

/**
 * Host/Co-Host moderation operation granting or revoking an individual participant's LiveKit
 * screen-share publish source permission and updating `MeetingParticipant.CanShareScreen`.
 */
export async function ExecuteSetParticipantScreenSharePermission(
  provider: IMetadataProvider,
  user: UserInfo,
  input: SetParticipantScreenShareInput,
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
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may change screen-share permissions.' };
    }

    const sysUser = getSystemOrUser(user);
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    let participant: MJMeetingParticipantEntity | null = null;
    let targetIdentity = input.TargetIdentity?.trim() || '';

    if (input.ParticipantID?.trim()) {
      participant = await loadParticipantEntity(input.ParticipantID, sysUser, provider);
      if (!participant || !UUIDsEqual(participant.MeetingID, meeting.ID)) {
        return { Success: false, ErrorMessage: 'Participant does not belong to this meeting.' };
      }
      if (!targetIdentity) {
        if (participant.UserID) {
          targetIdentity = LiveKitUserIdentity(participant.UserID);
        } else if (participant.Role === 'Guest') {
          const wrRes = await rv.RunView<{ ID: string }>(
            {
              EntityName: 'MJ: Meeting Waiting Room Entries',
              ExtraFilter: `MeetingParticipantID = '${EscapeSQLString(participant.ID)}' AND Status = 'Admitted'`,
              Fields: ['ID'],
              ResultType: 'simple',
            },
            sysUser,
          );
          targetIdentity = wrRes.Success && wrRes.Results?.[0]
            ? GuestParticipantIdentity(wrRes.Results[0].ID)
            : DirectGuestParticipantIdentity(participant.ID);
        }
      }
    } else if (targetIdentity) {
      const tid = targetIdentity.toLowerCase();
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
      } else if (tid.startsWith('guest-direct-')) {
        participant = await loadParticipantEntity(tid.slice('guest-direct-'.length), sysUser, provider);
      } else if (tid.startsWith('guest-')) {
        const wrLookup = await rv.RunView<{ MeetingParticipantID: string | null }>(
          {
            EntityName: 'MJ: Meeting Waiting Room Entries',
            ExtraFilter: `ID = '${EscapeSQLString(tid.slice('guest-'.length))}' AND MeetingID = '${EscapeSQLString(meeting.ID)}'`,
            Fields: ['MeetingParticipantID'],
            ResultType: 'simple',
          },
          sysUser,
        );
        const mpId = wrLookup.Success && wrLookup.Results?.[0]?.MeetingParticipantID;
        if (mpId) {
          participant = await loadParticipantEntity(mpId, sysUser, provider);
        }
      }
    }

    if (participant) {
      participant.CanShareScreen = input.CanShareScreen;
      if (!(await participant.Save())) {
        return {
          Success: false,
          ErrorMessage: participant.LatestResult?.CompleteMessage ?? 'Failed to save participant screen-share permission.',
        };
      }
    }

    if (targetIdentity && participantService.IsConfigured) {
      const lkRes = await participantService.SetParticipantScreenSharePermission(
        meeting.RoomName,
        targetIdentity,
        input.CanShareScreen,
      );
      if (!lkRes.Success && !lkRes.NotInRoom) {
        return {
          Success: false,
          ErrorMessage: lkRes.ErrorMessage ?? 'Failed to update LiveKit screen-share permission.',
          Participant: participant ? h.MapParticipantToType(participant) : undefined,
        };
      }
    }

    return {
      Success: true,
      Participant: participant ? h.MapParticipantToType(participant) : undefined,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] SetParticipantScreenSharePermission exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Host/Co-Host moderation operation updating `Meeting.ScreenSharePolicy` (`Everyone | HostOnly | Disabled`)
 * and enforcing participant LiveKit `CanShareScreen` track source permissions across active participants.
 */
export async function ExecuteUpdateMeetingScreenSharePolicy(
  provider: IMetadataProvider,
  user: UserInfo,
  input: UpdateMeetingScreenSharePolicyInput,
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
      return { Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may update screen-share policy.' };
    }

    const policy = NormalizeScreenSharePolicy(input.ScreenSharePolicy, 'Everyone');
    const sysUser = getSystemOrUser(user);
    const writableMeeting = !UUIDsEqual(meeting.HostUserID, user.ID)
      ? ((await h.LoadMeetingEntity(meeting.ID, sysUser, provider)) ?? meeting)
      : meeting;
    writableMeeting.ScreenSharePolicy = policy;
    if (!(await writableMeeting.Save())) {
      return {
        Success: false,
        ErrorMessage: writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to update screen-share policy.',
      };
    }

    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const pRes = await rv.RunView<MJMeetingParticipantEntity>(
      {
        EntityName: 'MJ: Meeting Participants',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND BannedAt IS NULL AND LeftAt IS NULL`,
        ResultType: 'entity_object',
      },
      sysUser,
    );
    const wrRes = await rv.RunView<{ ID: string; MeetingParticipantID: string | null }>(
      {
        EntityName: 'MJ: Meeting Waiting Room Entries',
        ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND Status = 'Admitted'`,
        Fields: ['ID', 'MeetingParticipantID'],
        ResultType: 'simple',
      },
      sysUser,
    );
    const wrByParticipant = new Map<string, string>();
    if (wrRes.Success && wrRes.Results) {
      for (const e of wrRes.Results) {
        if (e.MeetingParticipantID) {
          wrByParticipant.set(e.MeetingParticipantID.toLowerCase(), e.ID);
        }
      }
    }

    if (pRes.Success && pRes.Results) {
      for (const p of pRes.Results) {
        if (p.AgentID) {
          continue;
        }
        const isHostOrCoHost = p.Role === 'Host' || p.Role === 'CoHost';
        const allowShare = policy === 'Everyone' || (policy === 'HostOnly' && isHostOrCoHost);
        if (p.CanShareScreen !== allowShare) {
          p.CanShareScreen = allowShare;
          await p.Save().catch(() => undefined);
        }
        if (participantService.IsConfigured) {
          let targetIdentity: string | null = null;
          if (p.UserID) {
            targetIdentity = LiveKitUserIdentity(p.UserID);
          } else if (p.Role === 'Guest') {
            const entryId = wrByParticipant.get(p.ID.toLowerCase());
            targetIdentity = entryId ? GuestParticipantIdentity(entryId) : DirectGuestParticipantIdentity(p.ID);
          }
          if (targetIdentity) {
            await participantService.SetParticipantScreenSharePermission(meeting.RoomName, targetIdentity, allowShare).catch(() => undefined);
          }
        }
      }
    }

    const updatedParticipants = await h.LoadParticipants(meeting.ID, sysUser, provider);
    return {
      Success: true,
      Meeting: h.MapMeetingToType(meeting, updatedParticipants),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingModeration] UpdateMeetingScreenSharePolicy exception: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}
