import { LogError, type IMetadataProvider } from '@memberjunction/core';
import { gql } from 'graphql-request';
import { GraphQLDataProvider } from './graphQLDataProvider';

/** Summary metadata for an invited, active, host, AI agent, or guest meeting participant. */
export interface MeetingParticipantInfo {
  ID: string;
  MeetingID: string;
  UserID?: string;
  UserName?: string;
  UserEmail?: string;
  AgentID?: string;
  AgentName?: string;
  ExternalName?: string;
  ExternalEmail?: string;
  ExternalPhone?: string;
  Role: 'Host' | 'CoHost' | 'Attendee' | 'Agent' | 'Guest';
  InviteStatus: 'Accepted' | 'Declined' | 'Invited' | 'Tentative';
  JoinedAt?: string;
  LeftAt?: string;
  CanShareScreen?: boolean;
  PromotedToCoHostAt?: string;
  BannedAt?: string;
}

/** Canonical MemberJunction meeting record including room coordinates, security/moderation policy, and participants. */
export interface MeetingInfo {
  ID: string;
  Title: string;
  Description?: string;
  HostUserID: string;
  HostUserName?: string;
  RoomName: string;
  Status: 'Scheduled' | 'Live' | 'Ended' | 'Cancelled';
  ScheduledStartAt?: string;
  ScheduledEndAt?: string;
  StartedAt?: string;
  EndedAt?: string;
  AllowPhoneDialIn: boolean;
  DialInPhoneNumberID?: string;
  DialInPhoneNumber?: string;
  DialInCode?: string;
  RecordingPolicy: 'Off' | 'Allowed' | 'Automatic';
  ChatPolicy: 'Everyone' | 'HostOnly' | 'Disabled';
  JoinCode?: string;
  AccessPolicy?: 'AuthenticatedOnly' | 'InvitedOnly' | 'Passcode' | 'MagicLink' | 'Open';
  WaitingRoomEnabled?: boolean;
  HasPasscode?: boolean;
  ScreenSharePolicy?: 'Everyone' | 'HostOnly' | 'Disabled';
  LockState?: 'Unlocked' | 'Locked';
  IsRecording?: boolean;
  SourceEntityID?: string;
  SourceRecordID?: string;
  TranscriptID?: string;
  CaptionsFileID?: string;
  ConversationID?: string;
  Participants?: MeetingParticipantInfo[];
  CreatedAt: string;
  UpdatedAt: string;
}

/** Optional configuration input for creating an unscheduled instant meeting via `CreateInstantMeeting`. */
export interface CreateInstantMeetingInput {
  Title?: string;
  Description?: string;
  AccessPolicy?: string;
  WaitingRoomEnabled?: boolean;
  Passcode?: string;
  ScreenSharePolicy?: string;
  RecordingPolicy?: string;
  ChatPolicy?: string;
  SourceEntityID?: string;
  SourceRecordID?: string;
}

/** Mutation response payload returned by host and co-host meeting moderation operations. */
export interface ModerationActionResult {
  Success: boolean;
  ErrorMessage?: string;
  Meeting?: MeetingInfo;
  Participant?: MeetingParticipantInfo;
}

/** Per-participant failure detail returned by batch `HostMuteAll` moderation calls. */
export interface MuteAllFailedIdentityInfo {
  Identity: string;
  ErrorMessage: string;
}

/** Batch mute response reporting both muted LiveKit identities and any individual participant mute failures. */
export interface MuteAllResult {
  Success: boolean;
  ErrorMessage?: string;
  MutedIdentities: string[];
  FailedIdentities?: MuteAllFailedIdentityInfo[];
}

/** Input specifying a participant to promote to or demote from Co-Host privileges. */
export interface PromoteToCoHostInput {
  MeetingID: string;
  ParticipantID: string;
  Promote?: boolean;
}

/** Input targeting a participant LiveKit identity for audio mute, unmute request, or video-stop moderation. */
export interface HostMuteParticipantInput {
  MeetingID: string;
  TargetIdentity: string;
  Muted?: boolean;
}

/** Input identifying an attendee or guest participant to evict from the room and persistently ban from rejoining. */
export interface RemoveAndBanParticipantInput {
  MeetingID: string;
  TargetParticipantID?: string;
  TargetIdentity?: string;
  TargetWaitingRoomEntryID?: string;
  Reason?: string;
}

/** Input toggling a meeting's admission lock state (`Unlocked` vs `Locked`). */
export interface LockMeetingInput {
  MeetingID: string;
  LockState: string;
}

/** Input updating whether a specific participant is authorized to publish a screen-share track. */
export interface SetParticipantScreenShareInput {
  MeetingID: string;
  ParticipantID?: string;
  TargetIdentity?: string;
  CanShareScreen: boolean;
}

/** Input updating a meeting's room-wide screen-share policy (`Everyone`, `HostOnly`, or `Disabled`). */
export interface UpdateMeetingScreenSharePolicyInput {
  MeetingID: string;
  ScreenSharePolicy: 'Everyone' | 'HostOnly' | 'Disabled';
}

/** Lobby text message exchanged between a waiting guest and the host prior to room admission. */
export interface WaitingRoomLobbyMessageInfo {
  MessageID: string;
  SenderRole: string;
  SenderName: string;
  Body: string;
  SentAt: string;
}

/** Waiting Room entry state tracked for an external guest awaiting host admission or denial. */
export interface WaitingRoomEntryInfo {
  ID: string;
  MeetingID: string;
  MeetingParticipantID?: string;
  GuestDisplayName: string;
  GuestEmail?: string;
  Status: string;
  LobbyMessages: WaitingRoomLobbyMessageInfo[];
  RequestedAt: string;
  DecidedAt?: string;
  DecisionNote?: string;
}

/** Public pre-join preview returned for a meeting join code without exposing private credentials or room names. */
export interface GuestMeetingPreviewInfo {
  Success: boolean;
  ErrorMessage?: string;
  ErrorCode?: string;
  MeetingID?: string;
  Title?: string;
  Status?: string;
  JoinCode?: string;
  AccessPolicy?: string;
  WaitingRoomEnabled?: boolean;
  RequiresPasscode?: boolean;
  LockState?: string;
  RecordingPolicy?: string;
  ScreenSharePolicy?: string;
}

/** Result of exchanging a join code (and optional passcode/MagicLink) for a guest session or Waiting Room hold. */
export interface GuestMeetingSessionResult {
  Success: boolean;
  ErrorMessage?: string;
  ErrorCode?: string;
  MeetingID?: string;
  SessionToken?: string;
  ExpiresAt?: string;
  RequiresWaitingRoom?: boolean;
  LiveKitUrl?: string;
  RoomName?: string;
  LiveKitToken?: string;
  ParticipantIdentity?: string;
  RecordingPolicy?: string;
  IsRecording?: boolean;
  RetryAfterSeconds?: number;
}

/** Admission polling, lobby message, or host decision outcome carrying LiveKit credentials only when admitted. */
export interface WaitingRoomAdmissionResult {
  Success: boolean;
  ErrorMessage?: string;
  ErrorCode?: string;
  EntryID?: string;
  Status?: string;
  SessionNonce?: string;
  LobbyMessages?: WaitingRoomLobbyMessageInfo[];
  DecisionNote?: string;
  LiveKitUrl?: string;
  RoomName?: string;
  LiveKitToken?: string;
  ParticipantIdentity?: string;
  RecordingPolicy?: string;
  IsRecording?: boolean;
}

/** Host request parameters for issuing a resource-scoped Magic Link invitation to an external meeting guest. */
export interface CreateMeetingGuestInviteInput {
  MeetingID: string;
  Email?: string;
  ExpiresInHours?: number;
  MaxUses?: number;
}

/** Response containing the created Magic Link invitation identifier, redemption URL, and expiration timestamp. */
export interface CreateMeetingGuestInviteResult {
  Success: boolean;
  ErrorMessage?: string;
  InviteID?: string;
  RedemptionUrl?: string;
  ExpiresAt?: string;
  /** Whether the invite email was actually delivered (`false`: share `RedemptionUrl` another way). */
  EmailSent?: boolean | null;
}

/** Credentials submitted by an external guest on `/meet/:code` to begin pre-admission verification. */
export interface StartGuestMeetingSessionInput {
  JoinCode: string;
  Passcode?: string;
  DisplayName?: string;
  GuestEmail?: string;
}

/** Payload submitted by a verified guest requesting entry into a meeting's pre-JWT Waiting Room. */
export interface RequestWaitingRoomAdmissionInput {
  MeetingID: string;
  DisplayName: string;
  GuestEmail?: string;
}

/** Polling payload carrying the Waiting Room `EntryID` and single-guest `SessionNonce` authorization secret. */
export interface PollGuestAdmissionInput {
  EntryID: string;
  SessionNonce: string;
}

/** Payload for posting a lobby chat message between a waiting guest (with `SessionNonce`) and the meeting host. */
export interface PostWaitingRoomLobbyMessageInput {
  EntryID: string;
  Body: string;
  SessionNonce?: string;
}

/** Host moderation decision payload for admitting or denying (and optionally banning) a Waiting Room guest entry. */
export interface DecideWaitingRoomEntryInput {
  EntryID: string;
  Note?: string;
  Ban?: boolean;
}

/** Phone number metadata available for PSTN dial-in bridges on scheduled or active meetings. */
export interface DialInPhoneNumberInfo {
  ID: string;
  Number: string;
  Label?: string;
}

/** Participant descriptor used when adding users, AI agents, or external contacts during meeting create/update. */
export interface MeetingParticipantInput {
  UserID?: string;
  AgentID?: string;
  ExternalName?: string;
  ExternalEmail?: string;
  ExternalPhone?: string;
  Role?: string;
}

/** Input payload for scheduling a new meeting via `CreateMeeting`. */
export interface CreateMeetingInput {
  Title: string;
  Description?: string;
  ScheduledStartAt?: Date;
  ScheduledEndAt?: Date;
  AllowPhoneDialIn?: boolean;
  DialInPhoneNumberID?: string;
  RecordingPolicy?: string;
  ChatPolicy?: string;
  AccessPolicy?: string;
  WaitingRoomEnabled?: boolean;
  Passcode?: string;
  ScreenSharePolicy?: string;
  SourceEntityID?: string;
  SourceRecordID?: string;
  Participants?: MeetingParticipantInput[];
}

/** Input payload for updating metadata, security policy, or participant roster of an existing meeting. */
export interface UpdateMeetingInput {
  MeetingID: string;
  Title?: string;
  Description?: string;
  ScheduledStartAt?: Date;
  ScheduledEndAt?: Date;
  AllowPhoneDialIn?: boolean;
  DialInPhoneNumberID?: string;
  RecordingPolicy?: string;
  ChatPolicy?: string;
  AccessPolicy?: string;
  WaitingRoomEnabled?: boolean;
  Passcode?: string;
  ClearPasscode?: boolean;
  ScreenSharePolicy?: string;
  LockState?: string;
  Participants?: MeetingParticipantInput[];
  /** Agents (`MJ: AI Agents.ID`) to remove from the roster (`Participants` only upserts). */
  RemoveAgentIDs?: string[];
}

/** File attachment descriptor stored inside an `MJ: Meeting Chat Messages` record. */
export interface MeetingChatAttachmentInfo {
  FileID: string;
  FileName: string;
  MimeType?: string;
  SizeBytes?: number;
}

/** Persistent meeting chat message returned by `MeetingChatMessages` or `SendMeetingChatMessage`. */
export interface MeetingChatMessageInfo {
  ID: string;
  MeetingID: string;
  SenderUserID?: string;
  SenderAgentID?: string;
  SenderIdentity: string;
  SenderDisplayName: string;
  Scope: 'Everyone' | 'DM';
  RecipientUserID?: string;
  RecipientIdentity?: string;
  ParentMessageID?: string;
  Body: string;
  AttachmentsJSON?: string;
  ReactionsJSON?: string;
  SentAt: string;
  EditedAt?: string;
  IsDeleted: boolean;
}

/** Input payload for persisting and broadcasting a public or direct meeting chat message. */
export interface SendMeetingChatMessageInput {
  MeetingID: string;
  Scope?: 'Everyone' | 'DM';
  RecipientUserID?: string;
  RecipientIdentity?: string;
  ParentMessageID?: string;
  Body: string;
  SenderIdentity?: string;
  Attachments?: MeetingChatAttachmentInfo[];
}

/** Result returned by `SendMeetingChatMessage` containing the persisted chat message record. */
export interface SendMeetingChatMessageResult {
  Success: boolean;
  ErrorMessage?: string;
  Message?: MeetingChatMessageInfo;
}

/** Input specifying a chat message ID and emoji reaction token to toggle for the current user. */
export interface ToggleMeetingChatReactionInput {
  MessageID: string;
  Emoji: string;
}

/** Host moderation input updating a meeting's persistent `ChatPolicy` (`Everyone`, `HostOnly`, or `Disabled`). */
export interface UpdateMeetingChatPolicyInput {
  MeetingID: string;
  ChatPolicy: 'Everyone' | 'HostOnly' | 'Disabled';
}

/** Result returned when starting or stopping live server captions, linking generated transcripts and WebVTT files. */
export interface MeetingCaptionsResult {
  Success: boolean;
  ErrorMessage?: string;
  TranscriptID?: string;
  CaptionsFileID?: string;
  WebVTTContent?: string;
}

/** RSVP update payload indicating an attendee's attendance response. */
export interface RSVPMeetingInput {
  MeetingID: string;
  InviteStatus: 'Accepted' | 'Declined' | 'Tentative';
}

/** Ordered recording segment persisted in `MJ: Meeting Recording Segments` for multi-segment replay. */
export interface MeetingRecordingSegmentInfo {
  ID: string;
  MeetingID: string;
  FileID?: string;
  EgressID: string;
  SegmentIndex: number;
  RecordingMode: 'Composite' | 'AudioOnly' | 'PerTrack';
  Status: 'Recording' | 'Processing' | 'Ready' | 'Failed';
  StartedAt: string;
  EndedAt?: string;
  DurationSeconds?: number;
  FileSizeBytes?: number;
  MimeType?: string;
  ErrorMessage?: string;
}

/** Standard mutation response carrying a single {@link MeetingInfo} record on success. */
export interface MeetingResult {
  Success: boolean;
  ErrorMessage?: string;
  Meeting?: MeetingInfo;
}

/**
 * Optional start-time settings for {@link GraphQLMeetingClient.StartMeeting}. The host's per-meeting AI co-host
 * behavior maps onto these bridge turn settings; omitted fields keep the server defaults (`Active` / `Auto`).
 */
export interface StartMeetingInput {
  /** Bridge turn mode for the meeting's scheduled agents: `Passive`, `Active` or `Hybrid`. */
  AgentTurnMode?: string;
  /** How scheduled agents decide they were addressed: `Auto`, `ModelSide` or `Regex`. */
  AgentTurnAddressing?: string;
}

/** Response returned when starting or reclaiming a live meeting with the caller's LiveKit access token. */
export interface StartMeetingResult {
  Success: boolean;
  ErrorMessage?: string;
  Meeting?: MeetingInfo;
  RoomName?: string;
  ClientToken?: string;
}

const PARTICIPANT_FIELDS = `
  ID
  MeetingID
  UserID
  UserName
  UserEmail
  AgentID
  AgentName
  ExternalName
  ExternalEmail
  ExternalPhone
  Role
  InviteStatus
  JoinedAt
  LeftAt
  CanShareScreen
  PromotedToCoHostAt
  BannedAt
`;

const MEETING_FIELDS = `
  ID
  Title
  Description
  HostUserID
  HostUserName
  RoomName
  Status
  ScheduledStartAt
  ScheduledEndAt
  StartedAt
  EndedAt
  AllowPhoneDialIn
  DialInPhoneNumberID
  DialInPhoneNumber
  DialInCode
  RecordingPolicy
  ChatPolicy
  JoinCode
  AccessPolicy
  WaitingRoomEnabled
  HasPasscode
  ScreenSharePolicy
  LockState
  IsRecording
  SourceEntityID
  SourceRecordID
  TranscriptID
  CaptionsFileID
  ConversationID
  CreatedAt
  UpdatedAt
  Participants {
    ${PARTICIPANT_FIELDS}
  }
`;

const MEETING_CHAT_MESSAGE_FIELDS = `
  ID
  MeetingID
  SenderUserID
  SenderAgentID
  SenderIdentity
  SenderDisplayName
  Scope
  RecipientUserID
  RecipientIdentity
  ParentMessageID
  Body
  AttachmentsJSON
  ReactionsJSON
  SentAt
  EditedAt
  IsDeleted
`;

/** Minimal GraphQL query executor accepted by {@link GraphQLMeetingClient} (including standalone unauthenticated adapters). */
export interface GraphQLMeetingExecutor {
  ExecuteGQL(query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/**
 * Typed client for the MemberJunction **Meeting** GraphQL surface (MJServer `MeetingResolver`).
 */
export class GraphQLMeetingClient {
  private _dataProvider: GraphQLMeetingExecutor;

  constructor(dataProvider?: GraphQLMeetingExecutor | IMetadataProvider) {
    if (dataProvider && 'ExecuteGQL' in dataProvider) {
      this._dataProvider = dataProvider;
    } else {
      this._dataProvider = GraphQLDataProvider.Instance;
    }
  }

  public async GetMeeting(id: string): Promise<MeetingInfo | null> {
    return this.Meeting(id);
  }

  public async MyMeetings(status?: string): Promise<MeetingInfo[]> {
    try {
      const query = gql`
        query MyMeetings($status: String) {
          MyMeetings(status: $status) {
            ${MEETING_FIELDS}
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, { status });
      return (result?.MyMeetings ?? []) as MeetingInfo[];
    } catch (error) {
      LogError(`GraphQLMeetingClient.MyMeetings error: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  public async Meeting(id: string): Promise<MeetingInfo | null> {
    try {
      const query = gql`
        query Meeting($id: String!) {
          Meeting(id: $id) {
            ${MEETING_FIELDS}
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, { id });
      return (result?.Meeting ?? null) as MeetingInfo | null;
    } catch (error) {
      LogError(`GraphQLMeetingClient.Meeting error: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  public async MeetingParticipants(meetingID: string): Promise<MeetingParticipantInfo[]> {
    try {
      const query = gql`
        query MeetingParticipants($meetingID: String!) {
          MeetingParticipants(meetingID: $meetingID) {
            ${PARTICIPANT_FIELDS}
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, { meetingID });
      return (result?.MeetingParticipants ?? []) as MeetingParticipantInfo[];
    } catch (error) {
      LogError(`GraphQLMeetingClient.MeetingParticipants error: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  public async AvailableDialInPhoneNumbers(): Promise<DialInPhoneNumberInfo[]> {
    try {
      const query = gql`
        query AvailableDialInPhoneNumbers {
          AvailableDialInPhoneNumbers {
            ID
            Number
            Label
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, {});
      return (result?.AvailableDialInPhoneNumbers ?? []) as DialInPhoneNumberInfo[];
    } catch (error) {
      LogError(`GraphQLMeetingClient.AvailableDialInPhoneNumbers error: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  public async CreateMeeting(input: CreateMeetingInput): Promise<MeetingResult> {
    try {
      const mutation = gql`
        mutation CreateMeeting($input: CreateMeetingInput!) {
          CreateMeeting(input: $input) {
            Success
            ErrorMessage
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.CreateMeeting ?? { Success: false, ErrorMessage: 'No response' }) as MeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.CreateMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async UpdateMeeting(input: UpdateMeetingInput): Promise<MeetingResult> {
    try {
      const mutation = gql`
        mutation UpdateMeeting($input: UpdateMeetingInput!) {
          UpdateMeeting(input: $input) {
            Success
            ErrorMessage
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.UpdateMeeting ?? { Success: false, ErrorMessage: 'No response' }) as MeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.UpdateMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async StartMeeting(meetingID: string, options?: StartMeetingInput | null): Promise<StartMeetingResult> {
    try {
      const hasOptions = Boolean(options?.AgentTurnMode || options?.AgentTurnAddressing);
      const mutation = hasOptions
        ? gql`
        mutation StartMeeting($meetingID: String!, $options: StartMeetingInput) {
          StartMeeting(meetingID: $meetingID, options: $options) {
            Success
            ErrorMessage
            RoomName
            ClientToken
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `
        : gql`
        mutation StartMeeting($meetingID: String!) {
          StartMeeting(meetingID: $meetingID) {
            Success
            ErrorMessage
            RoomName
            ClientToken
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const variables: Record<string, unknown> = hasOptions
        ? {
            meetingID,
            options: {
              ...(options?.AgentTurnMode ? { AgentTurnMode: options.AgentTurnMode } : {}),
              ...(options?.AgentTurnAddressing ? { AgentTurnAddressing: options.AgentTurnAddressing } : {}),
            },
          }
        : { meetingID };
      const result = await this._dataProvider.ExecuteGQL(mutation, variables);
      return (result?.StartMeeting ?? { Success: false, ErrorMessage: 'No response' }) as StartMeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.StartMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async EndMeeting(meetingID: string): Promise<MeetingResult> {
    try {
      const mutation = gql`
        mutation EndMeeting($meetingID: String!) {
          EndMeeting(meetingID: $meetingID) {
            Success
            ErrorMessage
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID });
      return (result?.EndMeeting ?? { Success: false, ErrorMessage: 'No response' }) as MeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.EndMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async CancelMeeting(meetingID: string): Promise<MeetingResult> {
    try {
      const mutation = gql`
        mutation CancelMeeting($meetingID: String!) {
          CancelMeeting(meetingID: $meetingID) {
            Success
            ErrorMessage
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID });
      return (result?.CancelMeeting ?? { Success: false, ErrorMessage: 'No response' }) as MeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.CancelMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async RSVPMeeting(input: RSVPMeetingInput): Promise<MeetingResult> {
    try {
      const mutation = gql`
        mutation RSVPMeeting($input: RSVPMeetingInput!) {
          RSVPMeeting(input: $input) {
            Success
            ErrorMessage
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.RSVPMeeting ?? { Success: false, ErrorMessage: 'No response' }) as MeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.RSVPMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async MeetingChatMessages(meetingID: string): Promise<MeetingChatMessageInfo[]> {
    try {
      const query = gql`
        query MeetingChatMessages($meetingID: String!) {
          MeetingChatMessages(meetingID: $meetingID) {
            ${MEETING_CHAT_MESSAGE_FIELDS}
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, { meetingID });
      return (result?.MeetingChatMessages ?? []) as MeetingChatMessageInfo[];
    } catch (error) {
      LogError(`GraphQLMeetingClient.MeetingChatMessages error: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  public async SendMeetingChatMessage(input: SendMeetingChatMessageInput): Promise<SendMeetingChatMessageResult> {
    try {
      const mutation = gql`
        mutation SendMeetingChatMessage($input: SendMeetingChatMessageInput!) {
          SendMeetingChatMessage(input: $input) {
            Success
            ErrorMessage
            Message {
              ${MEETING_CHAT_MESSAGE_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.SendMeetingChatMessage ?? { Success: false, ErrorMessage: 'No response' }) as SendMeetingChatMessageResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.SendMeetingChatMessage error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async ToggleMeetingChatReaction(input: ToggleMeetingChatReactionInput): Promise<SendMeetingChatMessageResult> {
    try {
      const mutation = gql`
        mutation ToggleMeetingChatReaction($input: ToggleMeetingChatReactionInput!) {
          ToggleMeetingChatReaction(input: $input) {
            Success
            ErrorMessage
            Message {
              ${MEETING_CHAT_MESSAGE_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.ToggleMeetingChatReaction ?? { Success: false, ErrorMessage: 'No response' }) as SendMeetingChatMessageResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.ToggleMeetingChatReaction error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async UpdateMeetingChatPolicy(input: UpdateMeetingChatPolicyInput): Promise<MeetingResult> {
    try {
      const mutation = gql`
        mutation UpdateMeetingChatPolicy($input: UpdateMeetingChatPolicyInput!) {
          UpdateMeetingChatPolicy(input: $input) {
            Success
            ErrorMessage
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.UpdateMeetingChatPolicy ?? { Success: false, ErrorMessage: 'No response' }) as MeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.UpdateMeetingChatPolicy error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async StartMeetingCaptions(meetingID: string, languageCode?: string): Promise<MeetingCaptionsResult> {
    try {
      const mutation = gql`
        mutation StartMeetingCaptions($meetingID: String!, $languageCode: String) {
          StartMeetingCaptions(meetingID: $meetingID, languageCode: $languageCode) {
            Success
            ErrorMessage
            TranscriptID
            CaptionsFileID
            WebVTTContent
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID, languageCode });
      return (result?.StartMeetingCaptions ?? { Success: false, ErrorMessage: 'No response' }) as MeetingCaptionsResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.StartMeetingCaptions error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async StopMeetingCaptions(meetingID: string): Promise<MeetingCaptionsResult> {
    try {
      const mutation = gql`
        mutation StopMeetingCaptions($meetingID: String!) {
          StopMeetingCaptions(meetingID: $meetingID) {
            Success
            ErrorMessage
            TranscriptID
            CaptionsFileID
            WebVTTContent
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID });
      return (result?.StopMeetingCaptions ?? { Success: false, ErrorMessage: 'No response' }) as MeetingCaptionsResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.StopMeetingCaptions error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async CreateInstantMeeting(input?: CreateInstantMeetingInput): Promise<StartMeetingResult> {
    try {
      const mutation = gql`
        mutation CreateInstantMeeting($input: CreateInstantMeetingInput) {
          CreateInstantMeeting(input: $input) {
            Success
            ErrorMessage
            RoomName
            ClientToken
            Meeting {
              ${MEETING_FIELDS}
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, input ? { input } : {});
      return (result?.CreateInstantMeeting ?? { Success: false, ErrorMessage: 'No response' }) as StartMeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.CreateInstantMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async PromoteToCoHost(input: PromoteToCoHostInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation PromoteToCoHost($input: PromoteToCoHostInput!) {
          PromoteToCoHost(input: $input) {
            Success
            ErrorMessage
            Meeting { ${MEETING_FIELDS} }
            Participant { ${PARTICIPANT_FIELDS} }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.PromoteToCoHost ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.PromoteToCoHost error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async HostMuteParticipant(input: HostMuteParticipantInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation HostMuteParticipant($input: HostMuteParticipantInput!) {
          HostMuteParticipant(input: $input) {
            Success
            ErrorMessage
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.HostMuteParticipant ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.HostMuteParticipant error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Mutes every active non-caller participant audio track (including Waiting Room and direct-join guests). */
  public async HostMuteAll(meetingID: string): Promise<MuteAllResult> {
    try {
      const mutation = gql`
        mutation HostMuteAll($meetingID: String!) {
          HostMuteAll(meetingID: $meetingID) {
            Success
            ErrorMessage
            MutedIdentities
            FailedIdentities {
              Identity
              ErrorMessage
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID });
      return (result?.HostMuteAll ?? { Success: false, ErrorMessage: 'No response', MutedIdentities: [] }) as MuteAllResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.HostMuteAll error: ${msg}`);
      return { Success: false, ErrorMessage: msg, MutedIdentities: [] };
    }
  }

  public async RequestParticipantUnmute(input: HostMuteParticipantInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation RequestParticipantUnmute($input: HostMuteParticipantInput!) {
          RequestParticipantUnmute(input: $input) {
            Success
            ErrorMessage
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.RequestParticipantUnmute ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.RequestParticipantUnmute error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async StopParticipantVideo(input: HostMuteParticipantInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation StopParticipantVideo($input: HostMuteParticipantInput!) {
          StopParticipantVideo(input: $input) {
            Success
            ErrorMessage
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.StopParticipantVideo ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.StopParticipantVideo error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async RemoveAndBanParticipant(input: RemoveAndBanParticipantInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation RemoveAndBanParticipant($input: RemoveAndBanParticipantInput!) {
          RemoveAndBanParticipant(input: $input) {
            Success
            ErrorMessage
            Meeting { ${MEETING_FIELDS} }
            Participant { ${PARTICIPANT_FIELDS} }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.RemoveAndBanParticipant ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.RemoveAndBanParticipant error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async LockMeeting(input: LockMeetingInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation LockMeeting($input: LockMeetingInput!) {
          LockMeeting(input: $input) {
            Success
            ErrorMessage
            Meeting { ${MEETING_FIELDS} }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.LockMeeting ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.LockMeeting error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async ReclaimHost(meetingID: string, demoteCoHosts?: boolean): Promise<StartMeetingResult> {
    try {
      const mutation = gql`
        mutation ReclaimHost($meetingID: String!, $demoteCoHosts: Boolean) {
          ReclaimHost(meetingID: $meetingID, demoteCoHosts: $demoteCoHosts) {
            Success
            ErrorMessage
            RoomName
            ClientToken
            Meeting { ${MEETING_FIELDS} }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID, demoteCoHosts });
      return (result?.ReclaimHost ?? { Success: false, ErrorMessage: 'No response' }) as StartMeetingResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.ReclaimHost error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async ResolveGuestMeetingPreview(args: { joinCode?: string; meetingID?: string }): Promise<GuestMeetingPreviewInfo> {
    try {
      const query = gql`
        query ResolveGuestMeetingPreview($joinCode: String, $meetingID: String) {
          ResolveGuestMeetingPreview(joinCode: $joinCode, meetingID: $meetingID) {
            Success
            ErrorMessage
            ErrorCode
            MeetingID
            Title
            Status
            JoinCode
            AccessPolicy
            WaitingRoomEnabled
            RequiresPasscode
            LockState
            RecordingPolicy
            ScreenSharePolicy
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, args);
      return (result?.ResolveGuestMeetingPreview ?? { Success: false, ErrorMessage: 'No response' }) as GuestMeetingPreviewInfo;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.ResolveGuestMeetingPreview error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async StartGuestMeetingSession(input: StartGuestMeetingSessionInput): Promise<GuestMeetingSessionResult> {
    try {
      const mutation = gql`
        mutation StartGuestMeetingSession($input: StartGuestMeetingSessionInput!) {
          StartGuestMeetingSession(input: $input) {
            Success
            ErrorMessage
            ErrorCode
            MeetingID
            SessionToken
            ExpiresAt
            RequiresWaitingRoom
            LiveKitUrl
            RoomName
            LiveKitToken
            ParticipantIdentity
            RecordingPolicy
            IsRecording
            RetryAfterSeconds
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.StartGuestMeetingSession ?? { Success: false, ErrorMessage: 'No response' }) as GuestMeetingSessionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.StartGuestMeetingSession error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async RequestWaitingRoomAdmission(input: RequestWaitingRoomAdmissionInput): Promise<WaitingRoomAdmissionResult> {
    try {
      const mutation = gql`
        mutation RequestWaitingRoomAdmission($input: RequestWaitingRoomAdmissionInput!) {
          RequestWaitingRoomAdmission(input: $input) {
            Success
            ErrorMessage
            ErrorCode
            EntryID
            Status
            SessionNonce
            LobbyMessages {
              MessageID
              SenderRole
              SenderName
              Body
              SentAt
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.RequestWaitingRoomAdmission ?? { Success: false, ErrorMessage: 'No response' }) as WaitingRoomAdmissionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.RequestWaitingRoomAdmission error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async PollGuestAdmissionStatus(input: PollGuestAdmissionInput): Promise<WaitingRoomAdmissionResult> {
    try {
      const query = gql`
        query PollGuestAdmissionStatus($input: PollGuestAdmissionInput!) {
          PollGuestAdmissionStatus(input: $input) {
            Success
            ErrorMessage
            ErrorCode
            EntryID
            Status
            DecisionNote
            LiveKitUrl
            RoomName
            LiveKitToken
            ParticipantIdentity
            RecordingPolicy
            IsRecording
            LobbyMessages {
              MessageID
              SenderRole
              SenderName
              Body
              SentAt
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, { input });
      return (result?.PollGuestAdmissionStatus ?? { Success: false, ErrorMessage: 'No response' }) as WaitingRoomAdmissionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.PollGuestAdmissionStatus error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async PostWaitingRoomLobbyMessage(input: PostWaitingRoomLobbyMessageInput): Promise<WaitingRoomAdmissionResult> {
    try {
      const mutation = gql`
        mutation PostWaitingRoomLobbyMessage($input: PostWaitingRoomLobbyMessageInput!) {
          PostWaitingRoomLobbyMessage(input: $input) {
            Success
            ErrorMessage
            ErrorCode
            EntryID
            Status
            LobbyMessages {
              MessageID
              SenderRole
              SenderName
              Body
              SentAt
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.PostWaitingRoomLobbyMessage ?? { Success: false, ErrorMessage: 'No response' }) as WaitingRoomAdmissionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.PostWaitingRoomLobbyMessage error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async ListWaitingRoomEntries(meetingID: string): Promise<WaitingRoomEntryInfo[]> {
    try {
      const query = gql`
        query ListWaitingRoomEntries($meetingID: String!) {
          ListWaitingRoomEntries(meetingID: $meetingID) {
            ID
            MeetingID
            MeetingParticipantID
            GuestDisplayName
            GuestEmail
            Status
            RequestedAt
            DecidedAt
            DecisionNote
            LobbyMessages {
              MessageID
              SenderRole
              SenderName
              Body
              SentAt
            }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(query, { meetingID });
      return (result?.ListWaitingRoomEntries ?? []) as WaitingRoomEntryInfo[];
    } catch (error) {
      LogError(`GraphQLMeetingClient.ListWaitingRoomEntries error: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  public async AdmitWaitingRoomEntry(input: DecideWaitingRoomEntryInput): Promise<WaitingRoomAdmissionResult> {
    try {
      const mutation = gql`
        mutation AdmitWaitingRoomEntry($input: DecideWaitingRoomEntryInput!) {
          AdmitWaitingRoomEntry(input: $input) {
            Success
            ErrorMessage
            ErrorCode
            EntryID
            Status
            DecisionNote
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.AdmitWaitingRoomEntry ?? { Success: false, ErrorMessage: 'No response' }) as WaitingRoomAdmissionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.AdmitWaitingRoomEntry error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  public async AdmitAllWaitingRoom(meetingID: string): Promise<WaitingRoomEntryInfo[]> {
    try {
      const mutation = gql`
        mutation AdmitAllWaitingRoom($meetingID: String!) {
          AdmitAllWaitingRoom(meetingID: $meetingID) {
            ID
            MeetingID
            MeetingParticipantID
            GuestDisplayName
            GuestEmail
            Status
            RequestedAt
            DecidedAt
            DecisionNote
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { meetingID });
      return (result?.AdmitAllWaitingRoom ?? []) as WaitingRoomEntryInfo[];
    } catch (error) {
      LogError(`GraphQLMeetingClient.AdmitAllWaitingRoom error: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  public async DenyWaitingRoomEntry(input: DecideWaitingRoomEntryInput): Promise<WaitingRoomAdmissionResult> {
    try {
      const mutation = gql`
        mutation DenyWaitingRoomEntry($input: DecideWaitingRoomEntryInput!) {
          DenyWaitingRoomEntry(input: $input) {
            Success
            ErrorMessage
            ErrorCode
            EntryID
            Status
            DecisionNote
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.DenyWaitingRoomEntry ?? { Success: false, ErrorMessage: 'No response' }) as WaitingRoomAdmissionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.DenyWaitingRoomEntry error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Issues a scoped Magic Link guest invitation token (`MJ: Meetings`) for an external recipient. */
  public async CreateMeetingGuestInvite(input: CreateMeetingGuestInviteInput): Promise<CreateMeetingGuestInviteResult> {
    try {
      const mutation = gql`
        mutation CreateMeetingGuestInvite($input: CreateMeetingGuestInviteInput!) {
          CreateMeetingGuestInvite(input: $input) {
            Success
            ErrorMessage
            InviteID
            RedemptionUrl
            ExpiresAt
            EmailSent
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.CreateMeetingGuestInvite ?? { Success: false, ErrorMessage: 'No response' }) as CreateMeetingGuestInviteResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.CreateMeetingGuestInvite error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Grants or revokes screen-share publish permission for an individual participant in an active meeting. */
  public async SetParticipantScreenSharePermission(input: SetParticipantScreenShareInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation SetParticipantScreenSharePermission($input: SetParticipantScreenShareInput!) {
          SetParticipantScreenSharePermission(input: $input) {
            Success
            ErrorMessage
            Participant { ${PARTICIPANT_FIELDS} }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.SetParticipantScreenSharePermission ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.SetParticipantScreenSharePermission error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /** Updates the meeting's persisted `ScreenSharePolicy` (`Everyone` | `HostOnly` | `Disabled`) and syncs LiveKit permissions. */
  public async UpdateMeetingScreenSharePolicy(input: UpdateMeetingScreenSharePolicyInput): Promise<ModerationActionResult> {
    try {
      const mutation = gql`
        mutation UpdateMeetingScreenSharePolicy($input: UpdateMeetingScreenSharePolicyInput!) {
          UpdateMeetingScreenSharePolicy(input: $input) {
            Success
            ErrorMessage
            Meeting { ${MEETING_FIELDS} }
          }
        }
      `;
      const result = await this._dataProvider.ExecuteGQL(mutation, { input });
      return (result?.UpdateMeetingScreenSharePolicy ?? { Success: false, ErrorMessage: 'No response' }) as ModerationActionResult;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`GraphQLMeetingClient.UpdateMeetingScreenSharePolicy error: ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
  }

  /**
   * Lists ordered `MJ: Meeting Recording Segments` for a meeting (strictly host/participant-authorized server-side).
   * A lookup failure (transport or server error) THROWS: an empty array always means "nothing was recorded", so a recap
   * can tell a missing recording from a failed lookup and offer Retry.
   */
  public async MeetingRecordingSegments(meetingID: string): Promise<MeetingRecordingSegmentInfo[]> {
    const query = gql`
      query MeetingRecordingSegments($meetingID: String!) {
        MeetingRecordingSegments(meetingID: $meetingID) {
          ID
          MeetingID
          FileID
          EgressID
          SegmentIndex
          RecordingMode
          Status
          StartedAt
          EndedAt
          DurationSeconds
          FileSizeBytes
          MimeType
          ErrorMessage
        }
      }
    `;
    let result: Record<string, unknown>;
    try {
      result = await this._dataProvider.ExecuteGQL(query, { meetingID });
    } catch (error) {
      LogError(`GraphQLMeetingClient.MeetingRecordingSegments error: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    const segments = result?.MeetingRecordingSegments;
    if (!Array.isArray(segments)) {
      throw new Error('Recording lookup returned no data.');
    }
    return segments as MeetingRecordingSegmentInfo[];
  }
}
