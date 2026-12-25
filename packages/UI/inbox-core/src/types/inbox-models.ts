/**
 * Pure L0 Unified Inbox data models (zero framework, zero DOM, zero MJ runtime deps).
 */

/** Built-in Inbox navigation views. */
export type InboxViewKey = 'inbox' | 'needsReply' | 'starred' | 'snoozed' | 'archive' | 'sent';

/** Stream list row density. */
export type InboxDensity = 'comfortable' | 'compact';

/** Composer operating mode. */
export type InboxComposeMode = 'reply' | 'replyAll' | 'forward' | 'compose';

/** Channel provider registration category. */
export type InboxChannelCategory = 'FirstParty' | 'OpenApp' | 'Custom';

/** Account health state. */
export type InboxAccountHealth = 'Healthy' | 'ReauthRequired' | 'Throttled' | 'Disconnected';

/** Thread lifecycle status. */
export type InboxThreadStatus = 'Open' | 'Snoozed' | 'Archived' | 'Deleted';

/** Promotion attachment mode. */
export type InboxPromotionMode = 'Private Link' | 'Shared Snapshot';

/** 3-tier monotonic governance scope levels. */
export type InboxGovernanceScopeLevel = 'Organization' | 'Department' | 'Role' | 'User';

/** Zero-footprint UI agent extension slot names. */
export type InboxUISlotName = 'TopBannerSlot' | 'InlineThreadSlot' | 'RightRailSlot';

/** Thread action verbs supported by the workspace. */
export type InboxThreadActionKind = 'MarkRead' | 'MarkUnread' | 'Archive' | 'Reopen' | 'Snooze' | 'Star' | 'Unstar';

/** Feedback verbs on deterministic entity links. */
export type InboxLinkFeedbackKind = 'Confirm' | 'Dismiss' | 'Correct';

/** Channel capability contract shared between L0/L1 UI and hosts. */
export interface InboxChannelCapabilitiesModel {
  Shape: 'Mail' | 'Conversation' | 'Ticket';
  SupportsRichHtml: boolean;
  SupportsThreads: boolean;
  SupportsAttachments: boolean;
  ReadStateMode: 'Bidirectional' | 'SourceToMJ' | 'LocalOnly';
  CachePolicy: 'NoCache' | 'EncryptedBodyCache';
  ExternalAudienceAware: boolean;
}

/** Registered channel provider type (`MJ: Inbox Channel Types`). */
export interface InboxChannelTypeModel {
  ID: string;
  Name: string;
  DisplayName: string;
  DriverClass: string;
  Category: InboxChannelCategory;
  AuthMode: string;
  Icon: string;
  BrandToken?: string | null;
  IsActive: boolean;
  Capabilities: InboxChannelCapabilitiesModel;
}

/** Connected account (`MJ: Inbox Accounts`). */
export interface InboxAccountModel {
  ID: string;
  ChannelTypeID: string;
  ChannelTypeName: string;
  DriverClass: string;
  Category: InboxChannelCategory;
  DisplayLabel: string;
  AddressOrHandle: string;
  AccountScope: 'Personal' | 'OrgShared' | 'NativeVirtual';
  HealthStatus: InboxAccountHealth;
  LastSyncedAt?: string | null;
  IsActive: boolean;
}

/** Message or thread participant. */
export interface InboxParticipantModel {
  Name: string;
  Address: string;
  Role?: 'To' | 'CC' | 'BCC' | 'From';
  IsExternal: boolean;
}

/** Autocomplete candidate for People / Organization recipient picker. */
export interface InboxRecipientCandidate {
  ID: string;
  Name: string;
  Address: string;
  Organization?: string | null;
  EntityName?: string | null;
  IsExternal: boolean;
}

/** W3C-style TextQuoteAnchor for durable inline entity links and click-to-redact spans. */
export interface InboxTextQuoteAnchor {
  Exact: string;
  Prefix: string;
  Suffix: string;
  StartOffset: number;
  EndOffset: number;
}

/** Principal-bound inline entity link (`MJ: Inbox Entity Links`). */
export interface InboxEntityLinkModel {
  ID: string;
  ThreadID: string;
  MessageID?: string | null;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  MatchedText: string;
  StartOffset?: number | null;
  EndOffset?: number | null;
  State: 'Proposed' | 'Confirmed' | 'Dismissed' | 'Corrected';
  Confidence?: number | null;
}

/** Live RLS/FLS-verified entity hovercard payload. */
export interface InboxHovercardModel {
  Allowed: boolean;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  Fields: Record<string, string>;
  Reason?: string | null;
}

/** Attachment descriptor shown on a message or composer. */
export interface InboxAttachmentModel {
  ID: string;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  ScanStatus?: 'Clean' | 'Pending' | 'Blocked';
}

/** Individual message inside a thread (`MJ: Inbox Messages`). */
export interface InboxMessageModel {
  ID: string;
  ThreadID: string;
  MessageKind: 'Original' | 'Reply' | 'Reply All' | 'Forward' | 'Draft';
  Direction: 'Inbound' | 'Outbound';
  SenderName: string;
  SenderAddress: string;
  Recipients: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
  QuotedText?: string | null;
  SentOrReceivedAt: string;
  IsExternalAudience: boolean;
  OutboxState?: 'None' | 'Queued' | 'Sending' | 'Sent' | 'Cancelled' | 'Failed';
  OutboxSendsAt?: string | null;
  Attachments?: InboxAttachmentModel[];
}

/** Thread item rendered in the stream and hydrated in the detail pane (`MJ: Inbox Threads`). */
export interface InboxThreadModel {
  ID: string;
  AccountID: string;
  ChannelTypeID: string;
  ChannelDisplayName: string;
  ChannelDriverClass: string;
  ChannelCategory: InboxChannelCategory;
  ChannelShape: 'Mail' | 'Conversation' | 'Ticket';
  Subject: string;
  Snippet: string;
  SenderName: string;
  SenderAddress: string;
  Participants: InboxParticipantModel[];
  LastActivityAt: string;
  Status: InboxThreadStatus;
  IsRead: boolean;
  IsStarred: boolean;
  NeedsReply: boolean;
  IsExternalAudience: boolean;
  HasSentMessage: boolean;
  MessageCount: number;
  MessagesPerHour: number;
  MentionsCurrentUser: boolean;
  SnoozedUntil?: string | null;
  AudienceHash?: string | null;
  Tags: string[];
  PromotionState?: 'None' | 'Private Link' | 'Shared Snapshot';
  EntityLinks: InboxEntityLinkModel[];
  Messages: InboxMessageModel[];
}

/** Deterministic T0 Inbox rule (`MJ: Inbox Rules`, zero AI). */
export interface InboxRuleModel {
  ID: string;
  Name: string;
  Scope: 'Org Lock' | 'Org Default' | 'User';
  Priority: number;
  ConditionField: 'SenderDomain' | 'SenderAddress' | 'SubjectContains' | 'BodyContains' | 'ChannelDriver' | 'IsExternal';
  ConditionValue: string;
  ActionType: 'ApplyTag' | 'Archive' | 'MarkRead' | 'SnoozeHours' | 'Star';
  ActionValue: string;
  IsActive: boolean;
}

/** Promotion sink (`MJ: Inbox Promotion Sinks`). */
export interface InboxPromotionSinkModel {
  ID: string;
  Name: string;
  DisplayName: string;
  DriverClass: string;
  SupportsRedaction: boolean;
  SupportsWORM: boolean;
}

/** Candidate MJ business record target for Attach-to-Record. */
export interface InboxPromotionTargetModel {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
}

/** Click-to-redact span attached to a Shared Snapshot preview. */
export interface InboxRedactionSpanModel {
  StartOffset: number;
  EndOffset: number;
  ExpectedText: string;
  Anchor: InboxTextQuoteAnchor;
  ReplacementLabel: string;
}

/** Pre-flight governance finding before creating a Shared Snapshot. */
export interface InboxPreflightWarningModel {
  Code: string;
  Severity: 'Blocking' | 'Warning';
  Message: string;
  MatchedSample?: string;
}

/** Prompt selector option for swappable Triage and Draft prompts. */
export interface InboxPromptOptionModel {
  ID: string;
  Name: string;
  Description?: string | null;
}

/** Monotonic governance policy values (`MJ: Inbox Governance Policies`). */
export interface InboxGovernancePolicyModel {
  AllowExternalAutoSend: boolean;
  AllowInternalAutoSend: boolean;
  AllowAgentDrafting: boolean;
  RequireApprovalForExternal: boolean;
  MaxAutoSendsPerHour: number;
  UndoWindowSeconds: number;
  ReadDwellMs: number;
  BusyChatCollapseThreshold: number;
  BodyRetentionDays: number;
  EnableAITriage: boolean;
  DefaultTriagePromptID: string | null;
  DefaultDraftPromptID: string | null;
  DefaultEntityLinkPromptID: string | null;
  InternalDomains: string[];
}

/** Map of policy field -> highest tier that locked/bounded it. */
export type InboxLockedByTierMap = Partial<Record<keyof InboxGovernancePolicyModel, InboxGovernanceScopeLevel>>;

/** Policy tier row used in 3-tier monotonic resolution. */
export interface InboxGovernanceTierRow {
  ID: string;
  Name: string;
  ScopeLevel: InboxGovernanceScopeLevel;
  Priority: number;
  Policy: Partial<InboxGovernancePolicyModel>;
  IsActive: boolean;
}

/** Resolved governance state presented in Governance Settings. */
export interface InboxEffectiveGovernanceState {
  EffectivePolicy: InboxGovernancePolicyModel;
  LockedByTier: InboxLockedByTierMap;
  AppliedPolicyIDs: string[];
}

/** Declarative contribution payload mounted into one of the 3 zero-footprint agent slots. */
export interface InboxSlotContributionModel {
  ExtensionDriverClass: string;
  Slot: InboxUISlotName;
  Title: string;
  Summary?: string;
  Severity?: 'Info' | 'Warning' | 'Action';
  ActionLabel?: string;
  ActionDraftText?: string;
  Metrics?: Array<{ Label: string; Value: string }>;
  Payload?: Record<string, string | number | boolean | null>;
}

/** Server Undo Outbox ticket tracked while countdown is active. */
export interface InboxOutboxTicketModel {
  MessageID: string;
  ThreadID?: string | null;
  Subject: string;
  RecipientSummary: string;
  QueuedAtMs: number;
  SendsAtMs: number;
  UndoWindowSeconds: number;
}

/** Toast notification model. */
export interface InboxToastModel {
  ID: string;
  Message: string;
  Tone: 'info' | 'success' | 'warning' | 'error';
  OutboxTicket?: InboxOutboxTicketModel | null;
  CreatedAtMs: number;
}

/** Payload emitted when requesting an AI draft reply inside the composer. */
export interface InboxDraftRequestModel {
  ThreadID: string;
  MessageKind: 'Reply' | 'Reply All' | 'Forward';
  Instructions?: string;
}

/** Result returned by host `OnDraftReply` callback. */
export interface InboxDraftResultModel {
  Success: boolean;
  DraftMessageID?: string | null;
  Subject?: string | null;
  BodyPlainText?: string | null;
  Cautions?: string[];
  ErrorMessage?: string | null;
}

/** New-message Compose submission payload. */
export interface InboxComposeSubmission {
  AccountID: string;
  To: InboxParticipantModel[];
  CC: InboxParticipantModel[];
  BCC: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  Attachments: InboxAttachmentModel[];
  ExpectedAudienceHash: string;
  ExternalAcknowledged: boolean;
}

/** Reply / Reply All / Forward submission payload. */
export interface InboxReplySubmission {
  ThreadID: string;
  MessageKind: 'Reply' | 'Reply All' | 'Forward';
  Recipients: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  ExpectedAudienceHash: string;
  ExternalAcknowledged: boolean;
}

/** Attach-to-Record submission payload. */
export interface InboxAttachSubmission {
  ThreadID: string;
  MessageID?: string | null;
  TargetEntityID: string;
  TargetEntityName: string;
  TargetRecordID: string;
  Mode: InboxPromotionMode;
  SinkDriverClass: string;
  RedactionSpans: InboxRedactionSpanModel[];
  AcknowledgeWarnings: boolean;
}

/** Search result item rendered in unified `⌘K` modal. */
export interface InboxSearchResultItem {
  Kind: 'Thread' | 'EntityRecord' | 'Channel';
  ID: string;
  Title: string;
  Subtitle: string;
  MetaLabel?: string;
  ThreadID?: string;
  EntityName?: string;
  RecordID?: string;
}

/** Redacted Shared Snapshot item displayed in `<mj-inbox-record-timeline>`. */
export interface InboxRecordTimelineItem {
  ID: string;
  ThreadID: string;
  Subject: string;
  RedactedSnippet: string;
  ChannelDisplayName: string;
  PromotedByName: string;
  PromotedAt: string;
  SinkDriverClass: string;
  RedactionCount: number;
}

/** Result returned by host send/reply handlers. */
export interface InboxSendResultModel {
  Success: boolean;
  ThreadID?: string;
  MessageID?: string;
  OutboxState: 'None' | 'Queued' | 'Sending' | 'Sent' | 'Cancelled' | 'Failed';
  OutboxSendsAt?: string;
  AudienceHash?: string;
  ErrorMessage?: string;
}

/** Complete input state passed into `MJInboxWorkspaceController`. */
export interface InboxWorkspaceData {
  Threads: InboxThreadModel[];
  ChannelTypes: InboxChannelTypeModel[];
  Accounts: InboxAccountModel[];
  Rules: InboxRuleModel[];
  Governance: InboxEffectiveGovernanceState;
  PromotionSinks: InboxPromotionSinkModel[];
  PromotionTargets: InboxPromotionTargetModel[];
  RecipientCandidates: InboxRecipientCandidate[];
  TriagePromptOptions: InboxPromptOptionModel[];
  DraftPromptOptions: InboxPromptOptionModel[];
  SlotContributions: InboxSlotContributionModel[];
  InitialView?: InboxViewKey;
  InitialChannelID?: string | null;
  InitialThreadID?: string | null;
  IsLoading?: boolean;
}
