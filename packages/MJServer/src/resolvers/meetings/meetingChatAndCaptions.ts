import {
  CompositeKey,
  IMetadataProvider,
  LogError,
  RunView,
  UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type {
  MJMeetingChatMessageEntity,
  MJMeetingChatMessageEntity_IMeetingChatAttachment,
  MJMeetingChatMessageEntity_IMeetingChatReaction,
  MJMeetingEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { BaseSpeechToText, type AudioModel, type SpeechResult, type SpeechToTextParams } from '@memberjunction/ai';
import { AISpeechToTextRunner } from '@memberjunction/ai-prompts';
import {
  LiveKitCaptionsScribeService,
  LiveKitTokenService,
  LiveKitUserIdentity,
  MJCaptionsScribePersistence,
} from '@memberjunction/livekit-room-server';
import {
  MeetingCaptionsResult,
  MeetingChatMessageType,
  MeetingResult,
  SendMeetingChatMessageInput,
  SendMeetingChatMessageResult,
  ToggleMeetingChatReactionInput,
  UpdateMeetingChatPolicyInput,
} from './meetingTypes.js';
import {
  IsUserHostOrCoHost,
  LoadMeetingEntity,
  LoadParticipants,
  MapMeetingChatMessageToType,
  MapMeetingToType,
  NormalizeChatPolicy,
} from './meetingHelpers.js';

const MAX_REACTION_EMOJI_LENGTH = 32; // Upper bound in UTF-16 code units for a single grapheme emoji reaction (supports ZWJ sequences)

let sharedScribeService: LiveKitCaptionsScribeService | null = null;
function getScribeService(): LiveKitCaptionsScribeService {
  if (!sharedScribeService) {
    const tokens = new LiveKitTokenService();
    const publisher = tokens.IsConfigured
      ? LiveKitCaptionsScribeService.CreateLiveKitPublisher({
          ServerUrl: process.env.LIVEKIT_URL ?? '',
          ApiKey: process.env.LIVEKIT_API_KEY ?? '',
          ApiSecret: process.env.LIVEKIT_API_SECRET ?? '',
        })
      : undefined;
    sharedScribeService = new LiveKitCaptionsScribeService(new MJCaptionsScribePersistence(), publisher);
  }
  return sharedScribeService;
}

/** Queries persisted meeting chat messages visible to `user` (enforcing DB RLS for DM isolation). */
export async function ExecuteMeetingChatMessages(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
): Promise<MeetingChatMessageType[]> {
  try {
    const trimmedMeetingID = meetingID.trim();
    if (!trimmedMeetingID) {
      return [];
    }
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const escapedMeetingID = EscapeSQLString(trimmedMeetingID);
    const result = await rv.RunView<MJMeetingChatMessageEntity>(
      {
        EntityName: 'MJ: Meeting Chat Messages',
        ExtraFilter: `MeetingID = '${escapedMeetingID}' AND IsDeleted = 0`,
        OrderBy: 'SentAt ASC, __mj_CreatedAt ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success || !result.Results) {
      return [];
    }
    return result.Results.map(MapMeetingChatMessageToType);
  } catch (error) {
    LogError(`[MeetingResolver] MeetingChatMessages failed: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/**
 * Persists a public (`Everyone`) or private direct (`DM`) chat message, threaded reply,
 * and optional `MJ: Files` attachment descriptors, enforcing `Meeting.ChatPolicy` and
 * sender membership before saving under the caller's `user` context.
 */
export async function ExecuteSendMeetingChatMessage(
  provider: IMetadataProvider,
  user: UserInfo,
  input: SendMeetingChatMessageInput,
): Promise<SendMeetingChatMessageResult> {
  try {
    const meetingID = input.MeetingID.trim();
    const body = input.Body?.trim() ?? '';
    const attachments: MJMeetingChatMessageEntity_IMeetingChatAttachment[] = (input.Attachments ?? []).map((a) => ({
      FileID: a.FileID,
      FileName: a.FileName,
      ...(a.MimeType ? { MimeType: a.MimeType } : {}),
      ...(typeof a.SizeBytes === 'number' ? { SizeBytes: a.SizeBytes } : {}),
    }));

    if (!body && attachments.length === 0) {
      return { Success: false, ErrorMessage: 'Message body or at least one attachment is required.' };
    }

    const meeting = await LoadMeetingEntity(meetingID, user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }

    const isHostOrCoHost = await IsUserHostOrCoHost(meeting, user, provider);
    const participants = await LoadParticipants(meeting.ID, user, provider);
    const isParticipant = isHostOrCoHost || participants.some((p) => p.UserID && UUIDsEqual(p.UserID, user.ID));
    if (!isParticipant) {
      return { Success: false, ErrorMessage: 'Unauthorized: caller is not a host or participant in this meeting.' };
    }

    const policy = meeting.ChatPolicy ?? 'Everyone';
    if (policy === 'Disabled') {
      return { Success: false, ErrorMessage: 'Chat is disabled for this meeting by host policy.' };
    }
    if (policy === 'HostOnly' && !isHostOrCoHost) {
      return { Success: false, ErrorMessage: 'Chat is restricted to hosts and co-hosts (HostOnly policy).' };
    }

    const scope: MJMeetingChatMessageEntity['Scope'] =
      input.Scope?.trim().toLowerCase() === 'dm' ? 'DM' : 'Everyone';

    let recipientUserID: string | null = null;
    let recipientIdentity: string | null = null;
    if (scope === 'DM') {
      recipientUserID = input.RecipientUserID?.trim() || null;
      recipientIdentity = input.RecipientIdentity?.trim() || null;
      if (!recipientUserID && !recipientIdentity) {
        return { Success: false, ErrorMessage: 'Direct messages require RecipientUserID or RecipientIdentity.' };
      }
      if (recipientUserID) {
        const recipientIsMember =
          UUIDsEqual(meeting.HostUserID, recipientUserID) ||
          participants.some((p) => p.UserID && UUIDsEqual(p.UserID, recipientUserID));
        if (!recipientIsMember) {
          return { Success: false, ErrorMessage: 'DM recipient is not a participant in this meeting.' };
        }
        if (!recipientIdentity) {
          recipientIdentity = LiveKitUserIdentity(recipientUserID);
        }
      }
    }

    const msg = await provider.GetEntityObject<MJMeetingChatMessageEntity>('MJ: Meeting Chat Messages', user);
    msg.NewRecord();
    msg.MeetingID = meeting.ID;
    msg.SenderUserID = user.ID;
    msg.SenderIdentity = input.SenderIdentity?.trim() || LiveKitUserIdentity(user.ID);
    msg.SenderDisplayName = user.Name || user.Email || msg.SenderIdentity;
    msg.Scope = scope;
    msg.RecipientUserID = recipientUserID;
    msg.RecipientIdentity = recipientIdentity;
    msg.ParentMessageID = input.ParentMessageID?.trim() || null;
    msg.Body = body || (attachments.length > 0 ? `Shared ${attachments.length} file(s)` : '');
    msg.AttachmentsJSONObject = attachments.length > 0 ? attachments : null;
    msg.SentAt = new Date();
    msg.IsDeleted = false;

    if (!(await msg.Save())) {
      return {
        Success: false,
        ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to persist chat message.',
      };
    }

    return {
      Success: true,
      Message: MapMeetingChatMessageToType(msg),
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] SendMeetingChatMessage failed: ${errMsg}`);
    return { Success: false, ErrorMessage: errMsg };
  }
}

/**
 * Toggles the caller's emoji reaction on a visible chat message. Reads first as `user`
 * so DM/participant RLS rejects access to unreadable messages before applying the toggle.
 */
export async function ExecuteToggleMeetingChatReaction(
  provider: IMetadataProvider,
  user: UserInfo,
  input: ToggleMeetingChatReactionInput,
): Promise<SendMeetingChatMessageResult> {
  try {
    const messageID = input.MessageID.trim();
    const emoji = input.Emoji.trim();
    if (!emoji || emoji.length > MAX_REACTION_EMOJI_LENGTH) {
      return { Success: false, ErrorMessage: 'A valid reaction emoji is required.' };
    }

    // Read under caller's UserInfo so strict ReadRLSFilterID enforces DM/participant visibility.
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const visibleRes = await rv.RunView<MJMeetingChatMessageEntity>(
      {
        EntityName: 'MJ: Meeting Chat Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageID)}' AND IsDeleted = 0`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!visibleRes.Success || !visibleRes.Results || visibleRes.Results.length === 0) {
      return { Success: false, ErrorMessage: 'Chat message not found or access denied.' };
    }

    // Persist the reaction update under system context when another participant reacts
    // (direct client updates remain locked to SenderUserID via UpdateRLSFilterID).
    const sysUser = UserCache.Instance.GetSystemUser();
    const writableMsg = sysUser
      ? await provider.GetEntityObject<MJMeetingChatMessageEntity>('MJ: Meeting Chat Messages', sysUser)
      : visibleRes.Results[0];
    if (sysUser && !(await writableMsg.InnerLoad(CompositeKey.FromID(messageID)))) {
      return { Success: false, ErrorMessage: 'Chat message not found.' };
    }

    const userIdentity = LiveKitUserIdentity(user.ID);
    const existing: MJMeetingChatMessageEntity_IMeetingChatReaction[] = [...(writableMsg.ReactionsJSONObject ?? [])];
    const matchIdx = existing.findIndex(
      (r) => r.Emoji === emoji && ((r.UserID && UUIDsEqual(r.UserID, user.ID)) || r.Identity === userIdentity),
    );
    if (matchIdx >= 0) {
      existing.splice(matchIdx, 1);
    } else {
      existing.push({
        Emoji: emoji,
        UserID: user.ID,
        Identity: userIdentity,
        DisplayName: user.Name || user.Email || userIdentity,
        CreatedAt: new Date().toISOString(),
      });
    }

    writableMsg.ReactionsJSONObject = existing;
    if (!(await writableMsg.Save())) {
      return {
        Success: false,
        ErrorMessage: writableMsg.LatestResult?.CompleteMessage ?? 'Failed to save chat reaction.',
      };
    }

    return {
      Success: true,
      Message: MapMeetingChatMessageToType(writableMsg),
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] ToggleMeetingChatReaction failed: ${errMsg}`);
    return { Success: false, ErrorMessage: errMsg };
  }
}

/** Updates `Meeting.ChatPolicy` (`Everyone | HostOnly | Disabled`); host/co-host only. */
export async function ExecuteUpdateMeetingChatPolicy(
  provider: IMetadataProvider,
  user: UserInfo,
  input: UpdateMeetingChatPolicyInput,
): Promise<MeetingResult> {
  try {
    const meeting = await LoadMeetingEntity(input.MeetingID.trim(), user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only hosts and co-hosts may update chat policy.' };
    }
    const sysUser = UserCache.Instance?.GetSystemUser();
    const writableMeeting = !UUIDsEqual(meeting.HostUserID, user.ID) && sysUser
      ? ((await LoadMeetingEntity(meeting.ID, sysUser, provider)) ?? meeting)
      : meeting;
    writableMeeting.ChatPolicy = NormalizeChatPolicy(input.ChatPolicy);
    if (!(await writableMeeting.Save())) {
      return { Success: false, ErrorMessage: writableMeeting.LatestResult?.CompleteMessage ?? 'Failed to update chat policy.' };
    }
    const participants = await LoadParticipants(writableMeeting.ID, user, provider);
    return { Success: true, Meeting: MapMeetingToType(writableMeeting, participants) };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] UpdateMeetingChatPolicy failed: ${errMsg}`);
    return { Success: false, ErrorMessage: errMsg };
  }
}

class AISpeechToTextDriverAdapter extends BaseSpeechToText {
  private readonly runner = new AISpeechToTextRunner();

  constructor(private readonly contextUser: UserInfo) {
    super('');
  }

  public override async SpeechToText(params: SpeechToTextParams): Promise<SpeechResult> {
    const res = await this.runner.RunSpeechToText({
      ContextUser: this.contextUser,
      audioData: params.audioData,
      audioFile: params.audioFile,
      fileName: params.fileName,
      language: params.language,
      prompt: params.prompt,
      temperature: params.temperature,
      Diarize: params.Diarize,
      SpeakerCountHint: params.SpeakerCountHint,
    });
    if (!res.Success) {
      return {
        success: false,
        content: '',
        errorMessage: res.ErrorMessage ?? 'No SpeechToText model configured for live captions.',
      };
    }
    return (
      res.SpeechResult ?? {
        success: true,
        content: res.Transcript ?? '',
        DurationSeconds: res.DurationSeconds,
        Segments: res.Segments,
        DiarizationMethod: res.DiarizationMethod,
        ExecutionLocation: res.ExecutionLocation,
      }
    );
  }

  public override async GetModels(): Promise<AudioModel[]> {
    return [];
  }

  public override async GetSupportedMethods(): Promise<string[]> {
    return ['SpeechToText'];
  }
}

/** Starts opt-in server-side `BaseSpeechToText` captions (D6) and initializes `Meeting.TranscriptID`. */
export async function ExecuteStartMeetingCaptions(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
  languageCode?: string,
): Promise<MeetingCaptionsResult> {
  try {
    const meeting = await LoadMeetingEntity(meetingID.trim(), user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    const isHostOrCoHost = await IsUserHostOrCoHost(meeting, user, provider);
    const participants = await LoadParticipants(meeting.ID, user, provider);
    const isParticipant = isHostOrCoHost || participants.some((p) => p.UserID && UUIDsEqual(p.UserID, user.ID));
    if (!isParticipant) {
      return { Success: false, ErrorMessage: 'Unauthorized: caller is not a participant in this meeting.' };
    }

    const sysUser = UserCache.Instance.GetSystemUser() ?? user;
    const state = await getScribeService().StartSession({
      MeetingID: meeting.ID,
      RoomName: meeting.RoomName,
      Title: `${meeting.Title} — Captions`,
      OwnerUserID: meeting.HostUserID,
      ContextUser: sysUser,
      SpeechToText: new AISpeechToTextDriverAdapter(sysUser),
      LanguageCode: languageCode?.trim() || 'en-US',
    });

    return {
      Success: true,
      TranscriptID: state.TranscriptID,
      CaptionsFileID: state.CaptionsFileID ?? undefined,
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] StartMeetingCaptions failed: ${errMsg}`);
    return { Success: false, ErrorMessage: errMsg };
  }
}

/** Stops opt-in captions scribe, emits WebVTT sidecar in `MJ: Files`, and sets `Meeting.CaptionsFileID` (D9). */
export async function ExecuteStopMeetingCaptions(
  provider: IMetadataProvider,
  user: UserInfo,
  meetingID: string,
): Promise<MeetingCaptionsResult> {
  try {
    const meeting = await LoadMeetingEntity(meetingID.trim(), user, provider);
    if (!meeting) {
      return { Success: false, ErrorMessage: 'Meeting not found.' };
    }
    if (!(await IsUserHostOrCoHost(meeting, user, provider))) {
      return { Success: false, ErrorMessage: 'Unauthorized: only hosts and co-hosts may finalize captions.' };
    }
    const existing = getScribeService().GetSessionState(meeting.ID);
    if (!existing) {
      return {
        Success: true,
        TranscriptID: meeting.TranscriptID ?? undefined,
        CaptionsFileID: meeting.CaptionsFileID ?? undefined,
      };
    }
    const stopped = await getScribeService().StopAndFinalize(meeting.ID);
    return {
      Success: true,
      TranscriptID: stopped.TranscriptID,
      CaptionsFileID: stopped.CaptionsFileID ?? undefined,
      WebVTTContent: stopped.WebVTTContent,
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingResolver] StopMeetingCaptions failed: ${errMsg}`);
    return { Success: false, ErrorMessage: errMsg };
  }
}
