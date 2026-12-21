import { ObjectType, InputType, Field } from 'type-graphql';

@ObjectType()
export class MeetingParticipantType {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  UserID?: string;

  @Field(() => String, { nullable: true })
  UserName?: string;

  @Field(() => String, { nullable: true })
  UserEmail?: string;

  @Field(() => String, { nullable: true })
  AgentID?: string;

  @Field(() => String, { nullable: true })
  AgentName?: string;

  @Field(() => String, { nullable: true })
  ExternalName?: string;

  @Field(() => String, { nullable: true })
  ExternalEmail?: string;

  @Field(() => String, { nullable: true })
  ExternalPhone?: string;

  @Field(() => String)
  Role: string;

  @Field(() => String)
  InviteStatus: string;

  @Field(() => Date, { nullable: true })
  JoinedAt?: Date;

  @Field(() => Date, { nullable: true })
  LeftAt?: Date;

  @Field(() => Boolean)
  CanShareScreen: boolean;

  @Field(() => Date, { nullable: true })
  PromotedToCoHostAt?: Date;

  @Field(() => Date, { nullable: true })
  BannedAt?: Date;
}

@ObjectType()
export class MeetingType {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  Title: string;

  @Field(() => String, { nullable: true })
  Description?: string;

  @Field(() => String)
  HostUserID: string;

  @Field(() => String, { nullable: true })
  HostUserName?: string;

  @Field(() => String)
  RoomName: string;

  @Field(() => String)
  Status: string;

  @Field(() => Date, { nullable: true })
  ScheduledStartAt?: Date;

  @Field(() => Date, { nullable: true })
  ScheduledEndAt?: Date;

  @Field(() => Date, { nullable: true })
  StartedAt?: Date;

  @Field(() => Date, { nullable: true })
  EndedAt?: Date;

  @Field(() => Boolean)
  AllowPhoneDialIn: boolean;

  @Field(() => String, { nullable: true })
  DialInPhoneNumberID?: string;

  @Field(() => String, { nullable: true })
  DialInPhoneNumber?: string;

  @Field(() => String, { nullable: true })
  DialInCode?: string;

  @Field(() => String)
  RecordingPolicy: string;

  @Field(() => String)
  ChatPolicy: string;

  @Field(() => String, { nullable: true })
  JoinCode?: string;

  @Field(() => String)
  AccessPolicy: string;

  @Field(() => Boolean)
  WaitingRoomEnabled: boolean;

  @Field(() => Boolean)
  HasPasscode: boolean;

  @Field(() => Boolean, { nullable: true })
  IsRecording?: boolean;

  @Field(() => String)
  ScreenSharePolicy: string;

  @Field(() => String)
  LockState: string;

  @Field(() => String, { nullable: true })
  SourceEntityID?: string;

  @Field(() => String, { nullable: true })
  SourceRecordID?: string;

  @Field(() => String, { nullable: true })
  TranscriptID?: string;

  @Field(() => String, { nullable: true })
  CaptionsFileID?: string;

  @Field(() => String, { nullable: true })
  ConversationID?: string;

  @Field(() => [MeetingParticipantType], { nullable: true })
  Participants?: MeetingParticipantType[];

  @Field(() => Date)
  CreatedAt: Date;

  @Field(() => Date)
  UpdatedAt: Date;
}

@ObjectType()
export class MeetingResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => MeetingType, { nullable: true })
  Meeting?: MeetingType;
}

@ObjectType()
export class StartMeetingResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => MeetingType, { nullable: true })
  Meeting?: MeetingType;

  @Field(() => String, { nullable: true })
  RoomName?: string;

  @Field(() => String, { nullable: true })
  ClientToken?: string;
}

@ObjectType()
export class DialInPhoneNumberType {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  Number: string;

  @Field(() => String, { nullable: true })
  Label?: string;
}

@InputType()
export class MeetingParticipantInput {
  @Field(() => String, { nullable: true })
  UserID?: string;

  @Field(() => String, { nullable: true })
  AgentID?: string;

  @Field(() => String, { nullable: true })
  ExternalName?: string;

  @Field(() => String, { nullable: true })
  ExternalEmail?: string;

  @Field(() => String, { nullable: true })
  ExternalPhone?: string;

  @Field(() => String, { nullable: true })
  Role?: string;
}

@InputType()
export class CreateMeetingInput {
  @Field(() => String)
  Title: string;

  @Field(() => String, { nullable: true })
  Description?: string;

  @Field(() => Date, { nullable: true })
  ScheduledStartAt?: Date;

  @Field(() => Date, { nullable: true })
  ScheduledEndAt?: Date;

  @Field(() => Boolean, { nullable: true })
  AllowPhoneDialIn?: boolean;

  @Field(() => String, { nullable: true })
  DialInPhoneNumberID?: string;

  @Field(() => String, { nullable: true })
  RecordingPolicy?: string;

  @Field(() => String, { nullable: true })
  ChatPolicy?: string;

  @Field(() => String, { nullable: true })
  AccessPolicy?: string;

  @Field(() => Boolean, { nullable: true })
  WaitingRoomEnabled?: boolean;

  @Field(() => String, { nullable: true })
  Passcode?: string;

  @Field(() => String, { nullable: true })
  ScreenSharePolicy?: string;

  @Field(() => String, { nullable: true })
  SourceEntityID?: string;

  @Field(() => String, { nullable: true })
  SourceRecordID?: string;

  @Field(() => [MeetingParticipantInput], { nullable: true })
  Participants?: MeetingParticipantInput[];
}

@InputType()
export class CreateInstantMeetingInput {
  @Field(() => String, { nullable: true })
  Title?: string;

  @Field(() => String, { nullable: true })
  Description?: string;

  @Field(() => String, { nullable: true })
  AccessPolicy?: string;

  @Field(() => Boolean, { nullable: true })
  WaitingRoomEnabled?: boolean;

  @Field(() => String, { nullable: true })
  Passcode?: string;

  @Field(() => String, { nullable: true })
  ScreenSharePolicy?: string;

  @Field(() => String, { nullable: true })
  RecordingPolicy?: string;

  @Field(() => String, { nullable: true })
  ChatPolicy?: string;

  @Field(() => String, { nullable: true })
  SourceEntityID?: string;

  @Field(() => String, { nullable: true })
  SourceRecordID?: string;
}

@InputType()
export class UpdateMeetingInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  Title?: string;

  @Field(() => String, { nullable: true })
  Description?: string;

  @Field(() => Date, { nullable: true })
  ScheduledStartAt?: Date;

  @Field(() => Date, { nullable: true })
  ScheduledEndAt?: Date;

  @Field(() => Boolean, { nullable: true })
  AllowPhoneDialIn?: boolean;

  @Field(() => String, { nullable: true })
  DialInPhoneNumberID?: string;

  @Field(() => String, { nullable: true })
  RecordingPolicy?: string;

  @Field(() => String, { nullable: true })
  ChatPolicy?: string;

  @Field(() => String, { nullable: true })
  AccessPolicy?: string;

  @Field(() => Boolean, { nullable: true })
  WaitingRoomEnabled?: boolean;

  @Field(() => String, { nullable: true })
  Passcode?: string;

  @Field(() => Boolean, { nullable: true })
  ClearPasscode?: boolean;

  @Field(() => String, { nullable: true })
  ScreenSharePolicy?: string;

  @Field(() => String, { nullable: true })
  LockState?: string;

  @Field(() => [MeetingParticipantInput], { nullable: true })
  Participants?: MeetingParticipantInput[];

  /**
   * Agents to take OFF the meeting roster (`MJ: AI Agents.ID`). `Participants` only upserts, so replacing a scheduled
   * AI co-host or choosing none sends the previous agent here.
   */
  @Field(() => [String], { nullable: true })
  RemoveAgentIDs?: string[];
}

/**
 * Optional start-time settings for `StartMeeting`. The host's per-meeting AI co-host behavior (On Cue / Silent Scribe /
 * Co-Host) is not stored on the meeting, so Explorer sends the bridge turn settings it maps to here; omitted fields
 * keep the historic defaults (`Active` / `Auto`).
 */
@InputType()
export class StartMeetingInput {
  /** Bridge turn mode for the meeting's scheduled agents: `Passive`, `Active` or `Hybrid` (default `Active`). */
  @Field(() => String, { nullable: true })
  AgentTurnMode?: string;

  /** How scheduled agents decide they were addressed: `Auto`, `ModelSide` or `Regex` (default `Auto`). */
  @Field(() => String, { nullable: true })
  AgentTurnAddressing?: string;
}

@InputType()
export class RSVPMeetingInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  InviteStatus: string;
}

@ObjectType()
export class MeetingChatAttachmentType {
  @Field(() => String)
  FileID: string;

  @Field(() => String)
  FileName: string;

  @Field(() => String, { nullable: true })
  MimeType?: string;

  @Field(() => Number, { nullable: true })
  SizeBytes?: number;
}

@InputType()
export class MeetingChatAttachmentInput {
  @Field(() => String)
  FileID: string;

  @Field(() => String)
  FileName: string;

  @Field(() => String, { nullable: true })
  MimeType?: string;

  @Field(() => Number, { nullable: true })
  SizeBytes?: number;
}

@ObjectType()
export class MeetingChatMessageType {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  SenderUserID?: string;

  @Field(() => String, { nullable: true })
  SenderAgentID?: string;

  @Field(() => String)
  SenderIdentity: string;

  @Field(() => String)
  SenderDisplayName: string;

  @Field(() => String)
  Scope: string;

  @Field(() => String, { nullable: true })
  RecipientUserID?: string;

  @Field(() => String, { nullable: true })
  RecipientIdentity?: string;

  @Field(() => String, { nullable: true })
  ParentMessageID?: string;

  @Field(() => String)
  Body: string;

  @Field(() => String, { nullable: true })
  AttachmentsJSON?: string;

  @Field(() => String, { nullable: true })
  ReactionsJSON?: string;

  @Field(() => Date)
  SentAt: Date;

  @Field(() => Date, { nullable: true })
  EditedAt?: Date;

  @Field(() => Boolean)
  IsDeleted: boolean;
}

@ObjectType()
export class SendMeetingChatMessageResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => MeetingChatMessageType, { nullable: true })
  Message?: MeetingChatMessageType;
}

@InputType()
export class SendMeetingChatMessageInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  Scope?: string;

  @Field(() => String, { nullable: true })
  RecipientUserID?: string;

  @Field(() => String, { nullable: true })
  RecipientIdentity?: string;

  @Field(() => String, { nullable: true })
  ParentMessageID?: string;

  @Field(() => String)
  Body: string;

  @Field(() => String, { nullable: true })
  SenderIdentity?: string;

  @Field(() => [MeetingChatAttachmentInput], { nullable: true })
  Attachments?: MeetingChatAttachmentInput[];
}

@InputType()
export class ToggleMeetingChatReactionInput {
  @Field(() => String)
  MessageID: string;

  @Field(() => String)
  Emoji: string;
}

@InputType()
export class UpdateMeetingChatPolicyInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  ChatPolicy: string;
}

@ObjectType()
export class MeetingCaptionsResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String, { nullable: true })
  TranscriptID?: string;

  @Field(() => String, { nullable: true })
  CaptionsFileID?: string;

  @Field(() => String, { nullable: true })
  WebVTTContent?: string;
}

@ObjectType()
export class ModerationActionResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => MeetingType, { nullable: true })
  Meeting?: MeetingType;

  @Field(() => MeetingParticipantType, { nullable: true })
  Participant?: MeetingParticipantType;
}

@ObjectType()
export class MuteAllFailedIdentity {
  @Field(() => String)
  Identity: string;

  @Field(() => String)
  ErrorMessage: string;
}

@ObjectType()
export class MuteAllResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => [String])
  MutedIdentities: string[];

  @Field(() => [MuteAllFailedIdentity], { nullable: true })
  FailedIdentities?: MuteAllFailedIdentity[];
}

@InputType()
export class PromoteToCoHostInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  ParticipantID: string;

  @Field(() => Boolean, { nullable: true })
  Promote?: boolean;
}

@InputType()
export class HostMuteParticipantInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  TargetIdentity: string;

  @Field(() => Boolean, { nullable: true })
  Muted?: boolean;
}

@InputType()
export class RemoveAndBanParticipantInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  TargetParticipantID?: string;

  @Field(() => String, { nullable: true })
  TargetIdentity?: string;

  @Field(() => String, { nullable: true })
  TargetWaitingRoomEntryID?: string;

  @Field(() => String, { nullable: true })
  Reason?: string;
}

@InputType()
export class LockMeetingInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  LockState: string;
}

@InputType()
export class SetParticipantScreenShareInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  ParticipantID?: string;

  @Field(() => String, { nullable: true })
  TargetIdentity?: string;

  @Field(() => Boolean)
  CanShareScreen: boolean;
}

@InputType()
export class UpdateMeetingScreenSharePolicyInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  ScreenSharePolicy: string;
}

@ObjectType()
export class WaitingRoomLobbyMessageType {
  @Field(() => String)
  MessageID: string;

  @Field(() => String)
  SenderRole: string;

  @Field(() => String)
  SenderName: string;

  @Field(() => String)
  Body: string;

  @Field(() => String)
  SentAt: string;
}

@ObjectType()
export class WaitingRoomEntryType {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  MeetingParticipantID?: string;

  @Field(() => String)
  GuestDisplayName: string;

  @Field(() => String, { nullable: true })
  GuestEmail?: string;

  @Field(() => String)
  Status: string;

  @Field(() => [WaitingRoomLobbyMessageType])
  LobbyMessages: WaitingRoomLobbyMessageType[];

  @Field(() => Date)
  RequestedAt: Date;

  @Field(() => Date, { nullable: true })
  DecidedAt?: Date;

  @Field(() => String, { nullable: true })
  DecisionNote?: string;
}

@ObjectType()
export class GuestMeetingPreviewType {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String, { nullable: true })
  ErrorCode?: string;

  @Field(() => String, { nullable: true })
  MeetingID?: string;

  @Field(() => String, { nullable: true })
  Title?: string;

  @Field(() => String, { nullable: true })
  Status?: string;

  @Field(() => String, { nullable: true })
  JoinCode?: string;

  @Field(() => String, { nullable: true })
  AccessPolicy?: string;

  @Field(() => Boolean, { nullable: true })
  WaitingRoomEnabled?: boolean;

  @Field(() => Boolean, { nullable: true })
  RequiresPasscode?: boolean;

  @Field(() => String, { nullable: true })
  LockState?: string;

  @Field(() => String, { nullable: true })
  RecordingPolicy?: string;

  @Field(() => String, { nullable: true })
  ScreenSharePolicy?: string;
}

@ObjectType()
export class GuestMeetingSessionResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String, { nullable: true })
  ErrorCode?: string;

  @Field(() => String, { nullable: true })
  MeetingID?: string;

  @Field(() => String, { nullable: true })
  SessionToken?: string;

  @Field(() => String, { nullable: true })
  ExpiresAt?: string;

  @Field(() => Boolean, { nullable: true })
  RequiresWaitingRoom?: boolean;

  @Field(() => String, { nullable: true })
  LiveKitUrl?: string;

  @Field(() => String, { nullable: true })
  RoomName?: string;

  @Field(() => String, { nullable: true })
  LiveKitToken?: string;

  @Field(() => String, { nullable: true })
  ParticipantIdentity?: string;

  @Field(() => String, { nullable: true })
  RecordingPolicy?: string;

  @Field(() => Boolean, { nullable: true })
  IsRecording?: boolean;

  @Field(() => Number, { nullable: true })
  RetryAfterSeconds?: number;
}

@ObjectType()
export class WaitingRoomAdmissionResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String, { nullable: true })
  ErrorCode?: string;

  @Field(() => String, { nullable: true })
  EntryID?: string;

  @Field(() => String, { nullable: true })
  Status?: string;

  @Field(() => String, { nullable: true })
  SessionNonce?: string;

  @Field(() => [WaitingRoomLobbyMessageType], { nullable: true })
  LobbyMessages?: WaitingRoomLobbyMessageType[];

  @Field(() => String, { nullable: true })
  DecisionNote?: string;

  @Field(() => String, { nullable: true })
  LiveKitUrl?: string;

  @Field(() => String, { nullable: true })
  RoomName?: string;

  @Field(() => String, { nullable: true })
  LiveKitToken?: string;

  @Field(() => String, { nullable: true })
  ParticipantIdentity?: string;

  @Field(() => String, { nullable: true })
  RecordingPolicy?: string;

  @Field(() => Boolean, { nullable: true })
  IsRecording?: boolean;
}

@ObjectType()
export class CreateMeetingGuestInviteResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;

  @Field(() => String, { nullable: true })
  InviteID?: string;

  @Field(() => String, { nullable: true })
  RedemptionUrl?: string;

  @Field(() => String, { nullable: true })
  ExpiresAt?: string;

  /**
   * Whether the invite email was actually delivered. `false` when no address was given, email sending is not
   * configured, or delivery failed: the invite exists and its `RedemptionUrl` must be shared another way.
   */
  @Field(() => Boolean, { nullable: true })
  EmailSent?: boolean;
}

@InputType()
export class StartGuestMeetingSessionInput {
  @Field(() => String)
  JoinCode: string;

  @Field(() => String, { nullable: true })
  Passcode?: string;

  @Field(() => String, { nullable: true })
  DisplayName?: string;

  @Field(() => String, { nullable: true })
  GuestEmail?: string;
}

@InputType()
export class RequestWaitingRoomAdmissionInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String)
  DisplayName: string;

  @Field(() => String, { nullable: true })
  GuestEmail?: string;
}

@InputType()
export class PollGuestAdmissionInput {
  @Field(() => String)
  EntryID: string;

  @Field(() => String)
  SessionNonce: string;
}

@InputType()
export class PostWaitingRoomLobbyMessageInput {
  @Field(() => String)
  EntryID: string;

  @Field(() => String)
  Body: string;

  @Field(() => String, { nullable: true })
  SessionNonce?: string;
}

@InputType()
export class DecideWaitingRoomEntryInput {
  @Field(() => String)
  EntryID: string;

  @Field(() => String, { nullable: true })
  Note?: string;

  @Field(() => Boolean, { nullable: true })
  Ban?: boolean;
}

@InputType()
export class CreateMeetingGuestInviteInput {
  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  Email?: string;

  @Field(() => Number, { nullable: true })
  ExpiresInHours?: number;

  @Field(() => Number, { nullable: true })
  MaxUses?: number;
}

@ObjectType()
export class MeetingRecordingSegmentType {
  @Field(() => String)
  ID: string;

  @Field(() => String)
  MeetingID: string;

  @Field(() => String, { nullable: true })
  FileID?: string;

  @Field(() => String)
  EgressID: string;

  @Field(() => Number)
  SegmentIndex: number;

  @Field(() => String)
  RecordingMode: string;

  @Field(() => String)
  Status: string;

  @Field(() => Date)
  StartedAt: Date;

  @Field(() => Date, { nullable: true })
  EndedAt?: Date;

  @Field(() => Number, { nullable: true })
  DurationSeconds?: number;

  @Field(() => Number, { nullable: true })
  FileSizeBytes?: number;

  @Field(() => String, { nullable: true })
  MimeType?: string;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}
