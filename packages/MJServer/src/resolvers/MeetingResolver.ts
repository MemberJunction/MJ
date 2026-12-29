import { Resolver, Mutation, Query, Arg, Ctx } from 'type-graphql';
import {
  IMetadataProvider,
  LogError,
} from '@memberjunction/core';
import type {
  MJMeetingEntity,
  MJMeetingParticipantEntity,
  MJPhoneNumberEntity,
  MJInteractionEntity,
  MJInteractionEventEntity,
} from '@memberjunction/core-entities';
import { AppContext } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadWriteProvider } from '../util.js';
import { SessionManager } from '../agentSessions/SessionManager.js';

import {
  MeetingParticipantType,
  MeetingRecordingSegmentType,
  MeetingType,
  MeetingResult,
  StartMeetingResult,
  DialInPhoneNumberType,
  CreateMeetingInput,
  CreateInstantMeetingInput,
  UpdateMeetingInput,
  RSVPMeetingInput,
  StartMeetingInput,
  MeetingChatMessageType,
  SendMeetingChatMessageInput,
  SendMeetingChatMessageResult,
  ToggleMeetingChatReactionInput,
  UpdateMeetingChatPolicyInput,
  MeetingCaptionsResult,
  ModerationActionResult,
  MuteAllResult,
  PromoteToCoHostInput,
  HostMuteParticipantInput,
  RemoveAndBanParticipantInput,
  LockMeetingInput,
  SetParticipantScreenShareInput,
  UpdateMeetingScreenSharePolicyInput,
} from './meetings/meetingTypes.js';
import {
  LoadMeetingEntity,
  LoadParticipants,
  IsUserHostOrCoHost,
  ResolveDefaultPhoneNumber,
  GenerateUniqueDialInCode,
  EnsureMeetingInteraction,
  RecordInteractionEvent,
  CloseMeetingInteraction,
  SendMeetingInviteNotification,
  NormalizeParticipantRole,
  NormalizeRecordingPolicy,
  MapMeetingToType,
  MapParticipantToType,
} from './meetings/meetingHelpers.js';
import {
  ExecuteMyMeetings,
  ExecuteMeeting,
  ExecuteMeetingParticipants,
  ExecuteMeetingRecordingSegments,
  ExecuteAvailableDialInPhoneNumbers,
} from './meetings/meetingQueries.js';
import {
  ExecuteCreateMeeting,
  ExecuteCreateInstantMeeting,
  ExecuteUpdateMeeting,
  ExecuteStartMeeting,
  ExecuteEndMeeting,
  ExecuteCancelMeeting,
  ExecuteRSVPMeeting,
  type MeetingHelpers,
} from './meetings/meetingMutations.js';
import {
  ExecutePromoteToCoHost,
  ExecuteHostMuteParticipant,
  ExecuteHostMuteAll,
  ExecuteRequestParticipantUnmute,
  ExecuteStopParticipantVideo,
  ExecuteRemoveAndBanParticipant,
  ExecuteLockMeeting,
  ExecuteReclaimHost,
  ExecuteSetParticipantScreenSharePermission,
  ExecuteUpdateMeetingScreenSharePolicy,
} from './meetings/meetingModeration.js';
import {
  ExecuteMeetingChatMessages,
  ExecuteSendMeetingChatMessage,
  ExecuteToggleMeetingChatReaction,
  ExecuteUpdateMeetingChatPolicy,
  ExecuteStartMeetingCaptions,
  ExecuteStopMeetingCaptions,
} from './meetings/meetingChatAndCaptions.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';

// Re-export core meeting types and helpers for external consumers (keep guest operations on GuestMeetingResolver
// so importing MeetingResolver does not trigger top-level config/MagicLink bootstrapping).
export * from './meetings/meetingTypes.js';
export * from './meetings/meetingHelpers.js';
export * from './meetings/meetingQueries.js';
export * from './meetings/meetingMutations.js';
export * from './meetings/meetingChatAndCaptions.js';
export * from './meetings/meetingSecurityHelpers.js';
export * from './meetings/meetingModeration.js';

@RefuseScopeLimitedPrincipals()
@Resolver()
export class MeetingResolver extends ResolverBase {
  protected readonly sessionManager = new SessionManager();

  // ── Queries ──────────────────────────────────────────────────────────────────

  /**
   * Lists meetings accessible to the caller (meetings where user is host or participant).
   */
  @Query(() => [MeetingType])
  async MyMeetings(
    @Arg('status', () => String, { nullable: true }) status?: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingType[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        throw new Error('User is not authenticated.');
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        throw new Error('Database provider is not available.');
      }
      return await ExecuteMyMeetings(provider, user, status);
    } catch (error) {
      LogError(`[MeetingResolver] MyMeetings failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /**
   * Gets a single meeting by ID.
   */
  @Query(() => MeetingType, { nullable: true })
  async Meeting(
    @Arg('id', () => String) id: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingType | null> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        throw new Error('User is not authenticated.');
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        throw new Error('Database provider is not available.');
      }
      return await ExecuteMeeting(provider, user, id);
    } catch (error) {
      LogError(`[MeetingResolver] Meeting query failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Gets participants for a given meeting.
   */
  @Query(() => [MeetingParticipantType])
  async MeetingParticipants(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingParticipantType[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        throw new Error('User is not authenticated.');
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        throw new Error('Database provider is not available.');
      }
      return await ExecuteMeetingParticipants(provider, user, meetingID);
    } catch (error) {
      LogError(`[MeetingResolver] MeetingParticipants failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /**
   * Lists ordered recording segments for a meeting (strictly host or unbanned participant).
   */
  @Query(() => [MeetingRecordingSegmentType])
  async MeetingRecordingSegments(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingRecordingSegmentType[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        throw new Error('User is not authenticated.');
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        throw new Error('Database provider is not available.');
      }
      return await ExecuteMeetingRecordingSegments(provider, user, meetingID);
    } catch (error) {
      // Propagate: an empty list must only ever mean "nothing was recorded", never "the lookup failed".
      LogError(`[MeetingResolver] MeetingRecordingSegments failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }

  /**
   * Lists available active phone numbers suitable for dial-in.
   */
  @Query(() => [DialInPhoneNumberType])
  async AvailableDialInPhoneNumbers(
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<DialInPhoneNumberType[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        throw new Error('User is not authenticated.');
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        throw new Error('Database provider is not available.');
      }
      return await ExecuteAvailableDialInPhoneNumbers(provider, user);
    } catch (error) {
      LogError(`[MeetingResolver] AvailableDialInPhoneNumbers failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /**
   * Lists persisted chat messages for a meeting visible to the authenticated user (enforcing DM/participant RLS).
   */
  @Query(() => [MeetingChatMessageType])
  async MeetingChatMessages(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingChatMessageType[]> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        throw new Error('User is not authenticated.');
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        throw new Error('Database provider is not available.');
      }
      return await ExecuteMeetingChatMessages(provider, user, meetingID);
    } catch (error) {
      LogError(`[MeetingResolver] MeetingChatMessages failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  // ── Mutations ────────────────────────────────────────────────────────────────

  /**
   * Creates and schedules a new meeting.
   */
  @Mutation(() => MeetingResult)
  async CreateMeeting(
    @Arg('input', () => CreateMeetingInput) input: CreateMeetingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteCreateMeeting(provider, user, input, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] CreateMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Updates meeting details and participant list. Host or CoHost only.
   */
  @Mutation(() => MeetingResult)
  async UpdateMeeting(
    @Arg('input', () => UpdateMeetingInput) input: UpdateMeetingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteUpdateMeeting(provider, user, input, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] UpdateMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Starts a meeting: transitions status to 'Live', creates or connects to the
   * meeting Interaction record, launches configured AI agents, initiates recording
   * if configured as Automatic, and returns a LiveKit client token for the caller.
   */
  @Mutation(() => StartMeetingResult)
  async StartMeeting(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
    @Arg('options', () => StartMeetingInput, { nullable: true }) options: StartMeetingInput | null = null,
  ): Promise<StartMeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteStartMeeting(provider, user, meetingID, this.sessionManager, this.getHelperOverrides(), options);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] StartMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Ends a meeting: transitions status to 'Ended', stops all agents in the room,
   * closes the Interaction record, and records lifecycle events.
   */
  @Mutation(() => MeetingResult)
  async EndMeeting(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteEndMeeting(provider, user, meetingID, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] EndMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Cancels a scheduled meeting.
   */
  @Mutation(() => MeetingResult)
  async CancelMeeting(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteCancelMeeting(provider, user, meetingID, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] CancelMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Updates RSVP invite status for the authenticated user.
   */
  @Mutation(() => MeetingResult)
  async RSVPMeeting(
    @Arg('input', () => RSVPMeetingInput) input: RSVPMeetingInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteRSVPMeeting(provider, user, input, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] RSVPMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Sends and persists a meeting chat message (Everyone or strict DM) with optional MJ: Files attachments,
   * enforcing Meeting.ChatPolicy and participant membership.
   */
  @Mutation(() => SendMeetingChatMessageResult)
  async SendMeetingChatMessage(
    @Arg('input', () => SendMeetingChatMessageInput) input: SendMeetingChatMessageInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<SendMeetingChatMessageResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteSendMeetingChatMessage(provider, user, input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] SendMeetingChatMessage exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Toggles the authenticated caller's emoji reaction on a visible meeting chat message.
   */
  @Mutation(() => SendMeetingChatMessageResult)
  async ToggleMeetingChatReaction(
    @Arg('input', () => ToggleMeetingChatReactionInput) input: ToggleMeetingChatReactionInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<SendMeetingChatMessageResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteToggleMeetingChatReaction(provider, user, input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] ToggleMeetingChatReaction exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Updates the meeting's in-call chat policy (Everyone | HostOnly | Disabled). Host or CoHost only.
   */
  @Mutation(() => MeetingResult)
  async UpdateMeetingChatPolicy(
    @Arg('input', () => UpdateMeetingChatPolicyInput) input: UpdateMeetingChatPolicyInput,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteUpdateMeetingChatPolicy(provider, user, input);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] UpdateMeetingChatPolicy exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Starts opt-in server-side BaseSpeechToText live captioning for a meeting and initializes Meeting.TranscriptID.
   */
  @Mutation(() => MeetingCaptionsResult)
  async StartMeetingCaptions(
    @Arg('meetingID', () => String) meetingID: string,
    @Arg('languageCode', () => String, { nullable: true }) languageCode?: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingCaptionsResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteStartMeetingCaptions(provider, user, meetingID, languageCode);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] StartMeetingCaptions exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Stops live captioning for a meeting, emits WebVTT sidecar into MJ: Files, and links Meeting.CaptionsFileID.
   */
  @Mutation(() => MeetingCaptionsResult)
  async StopMeetingCaptions(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext = {} as AppContext,
  ): Promise<MeetingCaptionsResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteStopMeetingCaptions(provider, user, meetingID);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] StopMeetingCaptions exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Creates an immediate meeting room without requiring an AI agent and assigns a unique 10-character JoinCode. */
  @Mutation(() => StartMeetingResult)
  async CreateInstantMeeting(
    @Ctx() context: AppContext,
    @Arg('input', () => CreateInstantMeetingInput, { nullable: true }) input?: CreateInstantMeetingInput,
  ): Promise<StartMeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteCreateInstantMeeting(provider, user, input, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] CreateInstantMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Promotes or demotes a meeting participant's CoHost moderation role. */
  @Mutation(() => ModerationActionResult)
  async PromoteToCoHost(
    @Arg('input', () => PromoteToCoHostInput) input: PromoteToCoHostInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecutePromoteToCoHost(provider, user, input, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] PromoteToCoHost exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Server-enforced audio mute for a single participant by a Host or CoHost. */
  @Mutation(() => ModerationActionResult)
  async HostMuteParticipant(
    @Arg('input', () => HostMuteParticipantInput) input: HostMuteParticipantInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteHostMuteParticipant(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] HostMuteParticipant exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Mutes audio across all active non-host participants in the meeting room. */
  @Mutation(() => MuteAllResult)
  async HostMuteAll(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext,
  ): Promise<MuteAllResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.', MutedIdentities: [] };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.', MutedIdentities: [] };
      }
      return await ExecuteHostMuteAll(provider, user, meetingID, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] HostMuteAll exception: ${msg}`);
      return { Success: false, ErrorMessage: msg, MutedIdentities: [] };
    }
  }

  /** Sends a consent-preserving request asking a muted participant to unmute their microphone. */
  @Mutation(() => ModerationActionResult)
  async RequestParticipantUnmute(
    @Arg('input', () => HostMuteParticipantInput) input: HostMuteParticipantInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteRequestParticipantUnmute(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] RequestParticipantUnmute exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Terminates a participant's camera video track from the LiveKit room and notifies them. */
  @Mutation(() => ModerationActionResult)
  async StopParticipantVideo(
    @Arg('input', () => HostMuteParticipantInput) input: HostMuteParticipantInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteStopParticipantVideo(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] StopParticipantVideo exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Disconnects a participant, stamps `BannedAt` on their record, and blocks reentry. */
  @Mutation(() => ModerationActionResult)
  async RemoveAndBanParticipant(
    @Arg('input', () => RemoveAndBanParticipantInput) input: RemoveAndBanParticipantInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteRemoveAndBanParticipant(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] RemoveAndBanParticipant exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Locks or unlocks a meeting room so unauthorized newcomers cannot admit. */
  @Mutation(() => ModerationActionResult)
  async LockMeeting(
    @Arg('input', () => LockMeetingInput) input: LockMeetingInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteLockMeeting(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] LockMeeting exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Reclaims original host authority for the meeting owner and optionally demotes active CoHosts. */
  @Mutation(() => StartMeetingResult)
  async ReclaimHost(
    @Arg('meetingID', () => String) meetingID: string,
    @Ctx() context: AppContext,
    @Arg('demoteCoHosts', () => Boolean, { nullable: true }) demoteCoHosts?: boolean,
  ): Promise<StartMeetingResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteReclaimHost(provider, user, meetingID, demoteCoHosts ?? false, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] ReclaimHost exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Grants or revokes screen-sharing permission for an individual meeting participant. */
  @Mutation(() => ModerationActionResult)
  async SetParticipantScreenSharePermission(
    @Arg('input', () => SetParticipantScreenShareInput) input: SetParticipantScreenShareInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteSetParticipantScreenSharePermission(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] SetParticipantScreenSharePermission exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Updates the meeting-wide screen-sharing policy (`Everyone`, `HostOnly`, or `Disabled`). */
  @Mutation(() => ModerationActionResult)
  async UpdateMeetingScreenSharePolicy(
    @Arg('input', () => UpdateMeetingScreenSharePolicyInput) input: UpdateMeetingScreenSharePolicyInput,
    @Ctx() context: AppContext,
  ): Promise<ModerationActionResult> {
    try {
      const user = this.GetUserFromPayload(context.userPayload);
      if (!user) {
        return { Success: false, ErrorMessage: 'User is not authenticated.' };
      }
      const provider: IMetadataProvider | null = GetReadWriteProvider(context.providers);
      if (!provider) {
        return { Success: false, ErrorMessage: 'Database provider is not available.' };
      }
      return await ExecuteUpdateMeetingScreenSharePolicy(provider, user, input, undefined, this.getHelperOverrides());
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[MeetingResolver] UpdateMeetingScreenSharePolicy exception: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  // ── Helper Overrides & Delegations ───────────────────────────────────────────

  protected getHelperOverrides(): Partial<MeetingHelpers> {
    return {
      LoadMeetingEntity: (id, user, provider) => this.loadMeetingEntity(id, user, provider),
      LoadParticipants: (meetingID, user, provider) => this.loadParticipants(meetingID, user, provider),
      IsUserHostOrCoHost: (meeting, user, provider) => this.isUserHostOrCoHost(meeting, user, provider),
      ResolveDefaultPhoneNumber: (user, provider) => this.resolveDefaultPhoneNumber(user, provider),
      GenerateUniqueDialInCode: (phoneNumberID, user, provider) => this.generateUniqueDialInCode(phoneNumberID, user, provider),
      EnsureMeetingInteraction: (meeting, user, provider) => this.ensureMeetingInteraction(meeting, user, provider),
      RecordInteractionEvent: (interactionID, eventType, user, provider, details) =>
        this.recordInteractionEvent(interactionID, eventType, user, provider, details),
      CloseMeetingInteraction: (roomName, user, provider) => this.closeMeetingInteraction(roomName, user, provider),
      SendMeetingInviteNotification: (meeting, targetUserID, contextUser, provider) =>
        this.sendMeetingInviteNotification(meeting, targetUserID, contextUser, provider),
      NormalizeParticipantRole: (roleInput, defaultRole) => this.normalizeParticipantRole(roleInput, defaultRole),
      NormalizeRecordingPolicy: (policyInput) => this.normalizeRecordingPolicy(policyInput),
      MapMeetingToType: (m, participants, options) => this.mapMeetingToType(m, participants, options),
      MapParticipantToType: (p, userName, userEmail) => this.mapParticipantToType(p, userName, userEmail),
    };
  }

  protected async loadMeetingEntity(
    id: string,
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<MJMeetingEntity | null> {
    return LoadMeetingEntity(id, user, provider);
  }

  protected async loadParticipants(
    meetingID: string,
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<MeetingParticipantType[]> {
    return LoadParticipants(meetingID, user, provider);
  }

  protected async isUserHostOrCoHost(
    meeting: MJMeetingEntity,
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<boolean> {
    return IsUserHostOrCoHost(meeting, user, provider);
  }

  protected async resolveDefaultPhoneNumber(
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<MJPhoneNumberEntity | null> {
    return ResolveDefaultPhoneNumber(user, provider);
  }

  protected async generateUniqueDialInCode(
    phoneNumberID: string,
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<string | undefined> {
    return GenerateUniqueDialInCode(phoneNumberID, user, provider);
  }

  protected async ensureMeetingInteraction(
    meeting: MJMeetingEntity,
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<MJInteractionEntity | null> {
    return EnsureMeetingInteraction(meeting, user, provider);
  }

  protected async recordInteractionEvent(
    interactionID: string,
    eventType: MJInteractionEventEntity['EventType'],
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
    details?: Record<string, unknown>,
  ): Promise<void> {
    return RecordInteractionEvent(interactionID, eventType, user, provider, details);
  }

  protected async closeMeetingInteraction(
    roomName: string,
    user: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<void> {
    return CloseMeetingInteraction(roomName, user, provider);
  }

  protected async sendMeetingInviteNotification(
    meeting: MJMeetingEntity,
    targetUserID: string,
    contextUser: import('@memberjunction/core').UserInfo,
    provider: IMetadataProvider,
  ): Promise<void> {
    return SendMeetingInviteNotification(meeting, targetUserID, contextUser, provider);
  }

  protected normalizeParticipantRole(
    roleInput?: string,
    defaultRole: MJMeetingParticipantEntity['Role'] = 'Attendee',
  ): MJMeetingParticipantEntity['Role'] {
    return NormalizeParticipantRole(roleInput, defaultRole);
  }

  protected normalizeRecordingPolicy(
    policyInput?: string,
  ): MJMeetingEntity['RecordingPolicy'] {
    return NormalizeRecordingPolicy(policyInput);
  }

  protected mapMeetingToType(
    m: MJMeetingEntity,
    participants?: MeetingParticipantType[],
    options?: { hasPasscode?: boolean; isRecording?: boolean },
  ): MeetingType {
    return MapMeetingToType(m, participants, options);
  }

  protected mapParticipantToType(
    p: MJMeetingParticipantEntity,
    userNameFallback?: string | null,
    userEmailFallback?: string | null,
  ): MeetingParticipantType {
    return MapParticipantToType(p, userNameFallback, userEmailFallback);
  }
}
