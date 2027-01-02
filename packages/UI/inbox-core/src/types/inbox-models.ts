import type { RecordPreviewData } from '@memberjunction/record-preview-core';
import type { ChannelSubscriptionConfig } from '../engines/channel-subscription.engine.js';
import type {
  InboxChannelTypeConfiguration,
  InboxThreadExternalOpenMeta,
} from '../engines/client-open.engine.js';

/**
 * Pure L0 Unified Inbox data models (zero framework, zero DOM, zero MJ runtime deps).
 */

/** Built-in Inbox navigation views. */
export type InboxViewKey = 'inbox' | 'needsYou' | 'notifications' | 'unread' | 'needsReply' | 'starred' | 'snoozed' | 'archive' | 'sent' | 'attachments' | 'trash' | 'calendar';

/** Stream list row density. */
export type InboxDensity = 'comfortable' | 'compact';

/** Composer operating mode. */
export type InboxComposeMode = 'reply' | 'replyAll' | 'forward' | 'compose';

/** Channel provider registration category. */
export type InboxChannelCategory = 'FirstParty' | 'OpenApp' | 'Custom';

/** Account health state. */
export type InboxAccountHealth = 'Healthy' | 'ReauthRequired' | 'Throttled' | 'Disconnected';

/** Thread lifecycle status matching `MJ: Inbox Threads.Status`. */
export type InboxThreadStatus = 'Open' | 'Snoozed' | 'Archived' | 'Trash';

/** Outbound message outbox state. */
export type InboxOutboxState =
  | 'None'
  | 'Queued'
  | 'Pending Approval'
  | 'Sending'
  | 'Sent'
  | 'Cancelled'
  | 'Failed';

/** Promotion attachment mode. */
export type InboxPromotionMode = 'Private Link' | 'Shared Snapshot';

/** 3-tier monotonic governance scope levels. */
export type InboxGovernanceScopeLevel = 'Organization' | 'Department' | 'Role' | 'User';

/** Zero-footprint UI agent extension slot names. */
export type InboxUISlotName = 'TopBannerSlot' | 'InlineThreadSlot' | 'RightRailSlot';

/** Thread action verbs supported by the workspace. */
export type InboxThreadActionKind =
  | 'MarkRead'
  | 'MarkUnread'
  | 'Archive'
  | 'Reopen'
  | 'Snooze'
  | 'Star'
  | 'Unstar'
  | 'Delete'
  | 'Restore'
  | 'PermanentDelete';

/** Request payload for emptying deleted items across one or more trash-capable accounts. */
export interface InboxEmptyTrashRequest {
  AccountID?: string | null;
  ChannelTypeID?: string | null;
}

/** Per-account outcome entry inside {@link InboxEmptyTrashResult}. */
export interface InboxEmptyTrashAccountOutcome {
  AccountID: string;
  DisplayLabel: string;
  ProviderName: string;
  DeletedCount: number;
  Success: boolean;
  ErrorMessage?: string | null;
}

/** Result returned after emptying Deleted items across trash-capable providers. */
export interface InboxEmptyTrashResult {
  Success: boolean;
  DeletedCount: number;
  EmptiedAccounts: InboxEmptyTrashAccountOutcome[];
  ErrorMessage?: string | null;
}

/** Optional metadata passed alongside a thread action (e.g. explicit Snooze target timestamp). */
export interface InboxThreadActionOptions {
  SnoozedUntil?: string | null;
}

/** Feedback verbs on deterministic entity links. */
export type InboxLinkFeedbackKind = 'Confirm' | 'Dismiss' | 'Correct';

/** Provider-driven emoji reaction capability contract shared across server providers and UI. */
export interface InboxReactionCapabilities {
  Supported: boolean;
  /**
   * When non-null, restricts the UI reaction picker and server-side validator to this exact
   * ordered set of provider-supported emojis (e.g. a restricted provider's allowlist).
   * When null and Supported=true, any standard Unicode emoji is allowed.
   */
  AllowedEmojis: ReadonlyArray<string> | null;
  /**
   * Explicit indicator that the provider accepts full Unicode emoji reactions (`AllowedEmojis === null`).
   */
  SupportsFullUnicodeReactions?: boolean;
  /**
   * When true, validates that added reactions normalize to an actual Unicode emoji (rejecting
   * arbitrary ASCII text or unknown `:shortcodes:` before calling providers like Microsoft Graph).
   */
  RequireUnicodeEmoji?: boolean;
  /**
   * Ordered quick-reaction emojis surfaced in the hover bar for one-click access while full
   * Unicode reactions remain available via the `+` emoji picker (e.g. Teams' 6 quick emojis).
   */
  QuickReactions?: ReadonlyArray<string>;
  /** Whether a user can toggle/remove their own reaction after adding it. */
  SupportsRemove?: boolean;
  /** Optional provider hint for display/tooltips (e.g. max distinct reactions per message per user). */
  MaxPerMessagePerUser?: number;
}

/** Provider conversation presentation & reply model. */
export type InboxConversationModel = 'email-threaded' | 'chat-stream' | 'channel-threaded';

/** Provider-supported reply capability verbs. */
export type InboxReplyCapabilityMode = 'reply' | 'reply-all' | 'forward';

/** User preference for default reply mode on multi-recipient email threads. */
export type InboxDefaultEmailReplyMode = 'reply' | 'reply-all';

/** Reading pane horizontal layout preference persisted per user (`'full'` default). */
export type InboxReadingPaneWidthMode = 'full' | 'focused';

/** Thread list re-sort behavior when the signed-in user sends a reply (`'chat-only'` default). */
export type InboxBumpOnOwnReplyMode = 'chat-only' | 'always' | 'never';

/** Channel capability contract shared between L0/L1 UI and hosts. */
export interface InboxChannelCapabilitiesModel {
  Shape: 'Mail' | 'Conversation' | 'Ticket';
  /** Provider conversation presentation model driving thread layout and composer ergonomics. */
  ConversationModel?: InboxConversationModel;
  /** Ordered reply verbs supported by this provider (e.g. `['reply', 'reply-all', 'forward']` vs `['reply']`). */
  SupportedReplyModes?: ReadonlyArray<InboxReplyCapabilityMode>;
  /** Whether users may edit To/CC/BCC recipients in the inline reply composer. */
  SupportsRecipientEditing?: boolean;
  /** Whether users may edit the conversation subject line. */
  SupportsSubjectEditing?: boolean;
  SupportsRichHtml: boolean;
  /** Whether the provider supports rich-text formatting controls (`Aa` toolbar toggle & shortcuts); defaults to `SupportsRichHtml`. */
  SupportsRichFormatting?: boolean;
  /** Whether threads from this provider can be archived / reopened (defaults to `true`). */
  SupportsArchive?: boolean;
  /** Whether threads/messages from this provider can be deleted (moved to Trash or deleted; defaults to `false`). */
  SupportsDelete?: boolean;
  /** Whether this provider exposes a Deleted Items / Trash folder aggregated in the `Deleted` view (defaults to `false`). */
  SupportsTrash?: boolean;
  /** Whether deleted items from this provider can be restored back to Inbox (defaults to `SupportsTrash`). */
  SupportsRestoreFromTrash?: boolean;
  /** Whether this provider supports permanently emptying its Deleted Items / Trash folder (defaults to `false`). */
  SupportsEmptyTrash?: boolean;
  /** Whether threads from this provider can be snoozed (defaults to `true`). */
  SupportsSnooze?: boolean;
  /** Whether threads from this provider can be starred / unstarred (defaults to `true`). */
  SupportsStar?: boolean;
  /** Whether threads from this provider support adding/removing tags (defaults to `true`). */
  SupportsTags?: boolean;
  SupportsThreads: boolean;
  SupportsAttachments: boolean;
  /** Whether the provider accepts outbound file attachments on new messages and replies/forwards. */
  SupportsOutboundAttachments?: boolean;
  /** Maximum per-file attachment size in bytes permitted by this provider. */
  MaxAttachmentSizeBytes?: number;
  /** Maximum number of attachments permitted per outbound message by this provider. */
  MaxAttachmentCount?: number;
  /** Whether the provider can start brand-new conversations from `+ Compose` without an existing thread/channel target (defaults to true). */
  SupportsNewConversation?: boolean;
  /** Whether the channel supports calendar/meeting invite cards and RSVP actions. */
  SupportsCalendar?: boolean;
  /** Whether the channel supports quoting an individual message into the reply composer. */
  SupportsQuoteReply?: boolean;
  ReadStateMode: 'Bidirectional' | 'SourceToMJ' | 'LocalOnly';
  CachePolicy: 'NoCache' | 'EncryptedBodyCache';
  ExternalAudienceAware: boolean;
  SupportsReactions?: boolean;
  /** Ordered quick emoji palette supported by the provider (empty when `!SupportsReactions`). */
  ReactionPalette?: ReadonlyArray<string>;
  /** Provider-driven emoji reaction capabilities for this channel type. */
  ReactionCapabilities?: InboxReactionCapabilities;
  /** Optional per-source-channel reaction capabilities for multi-source channel providers. */
  ReactionCapabilitiesByChannel?: Partial<Record<InboxChannelType, InboxReactionCapabilities>>;
  SupportsSourceTags?: boolean;
  SupportsSourceCorrelationMetadata?: boolean;
  /** Whether the channel supports opt-in mirroring of snoozed emails to an `MJ Snoozed` folder/label. */
  SupportsSnoozeFolderMirror?: boolean;
}

/** Parameter types supported by declarative channel-provider actions. */
export type InboxProviderActionParamType =
  | 'string'
  | 'boolean'
  | 'date'
  | 'enum'
  | 'folder'
  | 'label'
  | 'channel';

/** Cross-provider semantic alias for portable compiled workflow actions. */
export type InboxProviderActionSemanticAlias =
  | 'MoveBucket'
  | 'FlagForFollowUp'
  | 'SyncCategory'
  | 'React'
  | 'ForwardToChannel'
  | 'TransitionStatus'
  | 'Assign';

/** Safety risk classification for declarative provider actions. */
export type InboxProviderActionRiskLevel = 'ReadOnly' | 'LocalMutation' | 'ExternalBroadcast';

/** Strongly typed parameter schema for a declarative provider action. */
export interface InboxProviderActionParamModel {
  Name: string;
  Label: string;
  Type: InboxProviderActionParamType;
  Required: boolean;
  Options?: ReadonlyArray<{ Value: string; Label: string }>;
  DynamicOptionsSource?: string;
}

/** Declarative capability descriptor published by an Inbox channel provider. */
export interface InboxProviderActionDescriptorModel {
  ActionKey: string;
  DisplayName: string;
  Description: string;
  SemanticAlias?: InboxProviderActionSemanticAlias;
  RiskLevel: InboxProviderActionRiskLevel;
  SupportsUndo: boolean;
  Params: ReadonlyArray<InboxProviderActionParamModel>;
}

/** Provider action evaluated against the caller's effective governance ceiling. */
export interface InboxAvailableProviderActionModel {
  Descriptor: InboxProviderActionDescriptorModel;
  Allowed: boolean;
  RequiresConfirmation: boolean;
  DisabledReason?: string;
}

/** Triage disposition proposed by rules or AI triage. */
export type InboxTriageDisposition = 'Keep' | 'Archive' | 'Snooze' | 'Collapse' | 'BundleDigest';

/** Follow-up commitment extracted during triage. */
export interface InboxTriageFollowUpModel {
  DueAtIso?: string | null;
  Owner: 'Me' | 'Them' | 'Team';
  CommitmentText?: string | null;
}

/** Optional reply draft proposal emitted by AI triage. */
export interface InboxTriageDraftProposalModel {
  ShouldPropose: boolean;
  IntentSummary?: string | null;
  Tone?: string | null;
  ReplyKind?: 'Reply' | 'Reply All';
}

/** Recommended follow-on action shown in the thread provenance popover. */
export interface InboxRecommendedActionModel {
  Kind: 'ProviderAction' | 'MJAction' | 'FlowAgent';
  Key: string;
  Label?: string;
  Params?: Record<string, string | number | boolean>;
  RequiresConfirmation: boolean;
}

/** Compact audit entry for an automation executed during ingestion. */
export interface InboxExecutedAutomationSummaryModel {
  RuleID: string;
  RuleName: string;
  Kind: 'ProviderAction' | 'MJAction' | 'FlowAgent';
  Key: string;
  Success: boolean;
  PropagatedToSource?: boolean;
  ExecutedAt: string;
  ErrorMessage?: string;
}

/** Compact triage provenance stored on the thread's latest message `MetadataJSON.triageProvenance`. */
export interface InboxTriageProvenanceModel {
  MatchedRuleIDs: string[];
  MatchedRuleNames: string[];
  Reasoning: string | null;
  Confidence: number | null;
  Disposition: InboxTriageDisposition | null;
  FollowUp: InboxTriageFollowUpModel | null;
  DraftProposal: InboxTriageDraftProposalModel | null;
  RecommendedActions: InboxRecommendedActionModel[];
  SmartOverrideApplied: boolean;
  PromptRunID: string | null;
  AppliedAt: string;
  ExecutedActions: InboxExecutedAutomationSummaryModel[];
}

/** Result returned by `Inbox.ExplainThreadTriage` ($0 instant lookup). */
export interface InboxExplainThreadTriageResult {
  Success: boolean;
  Found: boolean;
  ThreadID: string;
  Provenance: InboxTriageProvenanceModel | null;
  LockedByTier: InboxLockedByTierMap;
  AvailableProviderActions: InboxAvailableProviderActionModel[];
  ErrorMessage?: string | null;
}

/** Request payload for `Inbox.ExecuteProviderAction`. */
export interface InboxExecuteProviderActionRequest {
  ThreadID: string;
  MessageID?: string | null;
  ActionKey?: string | null;
  SemanticAlias?: InboxProviderActionSemanticAlias | null;
  Params?: Record<string, string | number | boolean | null>;
  ConfirmedByHuman?: boolean;
}

/** Result returned by `Inbox.ExecuteProviderAction`. */
export interface InboxExecuteProviderActionResult {
  Success: boolean;
  ThreadID: string;
  ActionKey?: string | null;
  PropagatedToSource: boolean;
  RequiresConfirmation?: boolean;
  UndoToken?: Record<string, string | number | boolean | null>;
  ErrorMessage?: string | null;
}

/** Proposed rule definition for read-only simulation or transactional plan apply. */
export interface InboxProposedRuleInputModel {
  ID?: string | null;
  Name: string;
  Scope?: 'Org Lock' | 'Org Default' | 'User';
  Priority?: number;
  IsActive?: boolean;
  ConditionsJSON: string;
  ActionsJSON: string;
}

/** Request payload for read-only `Inbox.SimulateTriagePlan`. */
export interface InboxSimulateTriagePlanRequest {
  ProposedRules?: InboxProposedRuleInputModel[];
  ProposedSteeringText?: string | null;
  SampleSize?: number;
  IncludeAITriage?: boolean;
  AccountID?: string | null;
}

/** Simulated Before/After state of one thread in a triage plan dry-run. */
export interface InboxSimulatedThreadStateModel {
  CategoryName: string | null;
  Priority: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  Tags: string[];
  Status: InboxThreadStatus;
  NeedsReply: boolean;
  Collapsed: boolean;
  Disposition?: InboxTriageDisposition | null;
}

/** Per-thread Before/After diff returned by `Inbox.SimulateTriagePlan`. */
export interface InboxSimulatedThreadDiffModel {
  ThreadID: string;
  Subject: string;
  Sender: string;
  Changed: boolean;
  Before: InboxSimulatedThreadStateModel;
  After: InboxSimulatedThreadStateModel;
  MatchedRuleNames: string[];
  ProposedActions: string[];
  WouldSkipAI: boolean;
}

/** Result returned by read-only `Inbox.SimulateTriagePlan`. */
export interface InboxSimulateTriagePlanResult {
  Success: boolean;
  EvaluatedThreadCount: number;
  ChangedThreadCount: number;
  Threads: InboxSimulatedThreadDiffModel[];
  Warnings: string[];
  ErrorMessage?: string | null;
}

/** Request payload for `Inbox.ApplyTriagePlan`. */
export interface InboxApplyTriagePlanRequest {
  ProposedRules?: InboxProposedRuleInputModel[];
  ProposedSteeringText?: string | null;
  Summary?: string | null;
}

/** Result returned by `Inbox.ApplyTriagePlan`. */
export interface InboxApplyTriagePlanResult {
  Success: boolean;
  PlanRevisionID: string | null;
  CreatedRuleIDs: string[];
  UpdatedRuleIDs: string[];
  UpdatedSteering: boolean;
  ErrorMessage?: string | null;
}

/** Result returned by `Inbox.RollbackTriagePlan`. */
export interface InboxRollbackTriagePlanResult {
  Success: boolean;
  RestoredRevisionID: string | null;
  RestoredRuleCount: number;
  DeactivatedRuleCount: number;
  RestoredSteering: boolean;
  ErrorMessage?: string | null;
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
  /** Optional typed JSON configuration from `MJ: Inbox Channel Types.Configuration`. */
  Configuration?: InboxChannelTypeConfiguration | null;
  DeclaredActions?: InboxProviderActionDescriptorModel[];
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
  /** Timestamp of the most recent scheduled background sync attempt for this account. */
  LastBackgroundSyncAt?: string | null;
  /** Next scheduled UTC timestamp when background sync will evaluate this account. */
  NextBackgroundSyncAt?: string | null;
  /** Sanitized diagnostic error from the most recent failed sync attempt, if any. */
  LastSyncError?: string | null;
  /** Count of consecutive failed sync attempts driving exponential backoff. */
  ConsecutiveSyncErrors?: number;
  /** Timestamp when the owner was notified of a required re-authentication. */
  ReauthNotifiedAt?: string | null;
  /** Optional per-account background sync interval override in minutes (null = org default). */
  BackgroundSyncIntervalMinutes?: number | null;
  /** Organization default background sync interval in minutes (Inbox.BackgroundSyncDefaultIntervalMinutes). */
  BackgroundSyncDefaultIntervalMinutes?: number;
  /** Admin-enforced minimum background sync interval in minutes (Inbox.BackgroundSyncMinIntervalMinutes). */
  BackgroundSyncMinIntervalMinutes?: number;
  /** Whether organization policy allows users to override per-account background sync intervals. */
  BackgroundSyncAllowUserOverride?: boolean;
  /** Whether the server-side Unified Inbox Background Sync scheduled job is currently Active. */
  BackgroundSyncJobEnabled?: boolean;
  IsActive: boolean;
  /** Optional display group label override configured via `SyncPolicyJSON.GroupLabel` / `DisplayName`. */
  GroupLabel?: string | null;
  /** Configured mail folders included in sync (e.g. `['Inbox']` for Outlook Graph). */
  IncludedFolders?: string[];
  /** Configured channel subscription (for channel-based providers such as Teams Channels and Slack). */
  ChannelSubscription?: ChannelSubscriptionConfig;
  /** Whether MJ tags/categories mirror back to the source channel (e.g. Outlook categories). */
  SyncTagsToSource?: boolean;
  /** Whether MJ stamps thread/message correlation IDs onto source message metadata. */
  WriteCorrelationIdToSource?: boolean;
  /** Configured initial sync / backfill lookback window in days (`7`, `30`, `90`, `365`; default `30`). */
  SyncLookbackDays?: number;
  /** Server-enforced org governance ceiling (`Inbox.MaxSyncLookbackDays`) capping {@link SyncLookbackDays}. */
  MaxSyncLookbackDays?: number;
  /** Default provider-driven reaction capabilities for this account. */
  ReactionCapabilities?: InboxReactionCapabilities;
  /** Optional per-channel reaction capabilities for multi-source accounts. */
  ReactionCapabilitiesByChannel?: Partial<Record<InboxChannelType, InboxReactionCapabilities>>;
  /** When non-null, this Inbox account is owned by an AI Agent and appears in the dedicated Agent Inboxes rail section. */
  AgentID?: string | null;
  /** Display name of the owning AI Agent (projected from `MJ: Inbox Accounts.Agent`). */
  AgentName?: string | null;
}

/** Result returned by host `OnSyncAccount` callback (`Inbox.SyncAccount`). */
export interface InboxSyncAccountResult {
  Success: boolean;
  AccountID: string;
  SyncedThreads: number;
  SyncedMessages: number;
  /** True when another worker or tab already held the atomic DB sync lease for this account. */
  AlreadyInProgress?: boolean;
  /** Updated account health status after the sync attempt. */
  HealthStatus?: InboxAccountHealth;
  /** Optional provider Retry-After delay in seconds when HTTP 429 throttled. */
  RetryAfterSeconds?: number;
  /** True when a once-only reauth notification was dispatched for this failure. */
  ReauthNotified?: boolean;
  /** Next scheduled background sync timestamp after this attempt. */
  NextBackgroundSyncAt?: string | null;
  /** True when the provider lacks tenant-admin-consented OAuth scopes (e.g. Teams `ChannelMessage.Read.All`). */
  AdminConsentRequired?: boolean;
  /** Missing delegated OAuth scopes reported during graceful scope degradation. */
  MissingScopes?: string[];
  /** Human-readable scope degradation message (non-fatal; does not mark sibling channels broken). */
  ScopeStatusMessage?: string | null;
  ErrorMessage?: string | null;
}

/** Variant requested from `Inbox.GetAttachmentContent` (`'full'` downloads the attachment, `'thumbnail'` fetches a lightweight preview image). */
export type InboxAttachmentContentVariant = 'full' | 'thumbnail';

/** Result returned by host `OnGetAttachmentContent` callback (`Inbox.GetAttachmentContent`). */
export interface InboxAttachmentContentResult {
  Success: boolean;
  Name?: string;
  ContentType?: string;
  Base64Content?: string;
  SizeBytes?: number;
  /** Strictly validated `https://` URL when the attachment is a cloud reference (e.g. Teams SharePoint/OneDrive). */
  ExternalUrl?: string;
  /** Informative non-fatal explanation surfaced when inline bytes couldn't be proxied (e.g. missing Files.Read.All scope). */
  FallbackReason?: string | null;
  /** Original MIME type when the server converted an Office document to PDF for inline preview. */
  PreviewConvertedFrom?: string | null;
  ErrorMessage?: string | null;
}

/** Selectable mail folder returned by `Inbox.ListAccountFolders`. */
export interface InboxAccountFolderModel {
  ID: string;
  Name: string;
  DisplayName: string;
  UnreadCount?: number;
  MessageCount?: number;
  IsSystemFolder?: boolean;
  SystemFolderType?: string;
}

/** Result returned by host `OnListAccountFolders` callback (`Inbox.ListAccountFolders`). */
export interface InboxAccountFoldersResult {
  Success: boolean;
  Folders: InboxAccountFolderModel[];
  IncludedFolders: string[];
  ErrorMessage?: string | null;
}

/** Request payload for `Inbox.UpdateAccountSyncPolicy`. */
export interface InboxUpdateAccountSyncPolicyRequest {
  AccountID: string;
  IncludedFolders?: string[];
  IsActive?: boolean;
  ResetCursor?: boolean;
  SyncTagsToSource?: boolean;
  WriteCorrelationIdToSource?: boolean;
  SyncLookbackDays?: number;
  /** Optional per-account background sync interval override in minutes (null restores org default). */
  BackgroundSyncIntervalMinutes?: number | null;
}

/** Result returned by host `OnUpdateAccountSyncPolicy` callback (`Inbox.UpdateAccountSyncPolicy`). */
export interface InboxUpdateAccountSyncPolicyResult {
  Success: boolean;
  AccountID: string;
  IsActive?: boolean;
  IncludedFolders?: string[];
  SyncTagsToSource?: boolean;
  WriteCorrelationIdToSource?: boolean;
  SyncLookbackDays?: number;
  MaxSyncLookbackDays?: number;
  BackgroundSyncIntervalMinutes?: number | null;
  BackgroundSyncMinIntervalMinutes?: number;
  BackgroundSyncDefaultIntervalMinutes?: number;
  BackgroundSyncAllowUserOverride?: boolean;
  ErrorMessage?: string | null;
}

/** Request payload for `Inbox.SetThreadTags`. */
export interface InboxSetThreadTagsRequest {
  ThreadID: string;
  Tags: string[];
  Mode: 'add' | 'remove' | 'replace';
}

/** Result returned by host `OnSetThreadTags` callback (`Inbox.SetThreadTags`). */
export interface InboxSetThreadTagsResult {
  Success: boolean;
  ThreadID: string;
  Tags?: string[];
  PropagatedToSource?: boolean;
  ErrorMessage?: string | null;
}

/** Result returned by host `OnTriageThread` callback (`Inbox.TriageThread`). */
export interface InboxTriageThreadResult {
  Success: boolean;
  ThreadID: string;
  Priority?: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  CategoryID?: string | null;
  CategoryName?: string | null;
  Summary?: string | null;
  NeedsReply?: boolean;
  SuggestedTags?: string[];
  Provenance?: InboxTriageProvenanceModel | null;
  ErrorMessage?: string | null;
}

export type InboxNavMode = 'full' | 'slim' | 'hidden';
export type InboxThreadViewMode = 'classic' | 'timeline';
export type InboxHtmlEmailCanvasMode = 'match-theme' | 'light-paper';
/** Outlook-style auto-mark-read preference persisted via `UserInfoEngine`. */
export type InboxAutoMarkReadMode = 'on-open' | 'on-selection-change' | 'manual';
/** Calendar workspace view mode persisted per user (`'week'` default). */
export type InboxCalendarViewMode = 'day' | 'week' | 'agenda' | 'month';
/** Scheduling mode sub-view persisted per user (`'team'` default). */
export type InboxSchedulingSubViewMode = 'team' | 'booking';

/** Persisted multi-pane layout, stream filter, calendar, reading, and privacy preferences (stored via `UserInfoEngine`). */
export interface InboxWorkspaceLayoutPrefs {
  NavWidth: number;
  ListWidth: number;
  NavMode: InboxNavMode;
  /** Legacy readers treat only the fully hidden rail as collapsed. */
  NavCollapsed: boolean;
  ListCollapsed: boolean;
  InspectorCollapsed: boolean;
  InspectorWidth: number;
  Density: InboxDensity;
  ThreadViewMode: InboxThreadViewMode;
  HtmlEmailCanvasMode?: InboxHtmlEmailCanvasMode;
  /** Whether the message list filters to unread threads only (`false` = All, `true` = Unread). */
  UnreadOnly?: boolean;
  /** Whether the message list filters to threads containing non-inline attachments (`false` default). */
  HasAttachmentsOnly?: boolean;
  /** Last active Inbox navigation view (`'inbox'` default). Overridden by explicit URL deep-link params. */
  ActiveView?: InboxViewKey;
  /** Last active custom or standard `MJ: User Views` ID (`null` when using built-in views). */
  ActiveUserViewID?: string | null;
  /** Active left-rail channel filter ID (`null` = All channels). */
  ChannelTypeID?: string | null;
  /** Whether sending to external recipients prompts for explicit confirmation (default false). */
  RequireExternalConfirmation?: boolean;
  /** User-configured Undo Send delay in seconds (`0` = send immediately, default `0`). */
  UndoSendDelaySeconds?: number;
  /** Silent background auto-sync interval in seconds (`0` = Off, default `90`). */
  AutoSyncIntervalSeconds?: number;
  /** User default for mirroring MJ tags back to supported source providers on connected accounts (default true). */
  SyncTagsToSourceDefault?: boolean;
  /** User default for stamping invisible MJ correlation IDs onto source messages (default true). */
  WriteCorrelationIdToSourceDefault?: boolean;
  /** Opt-in preference (`Inbox.MirrorSnoozeToFolder`, default `false`) to mirror snoozed emails into an `MJ Snoozed` folder/label. */
  MirrorSnoozeToFolder?: boolean;
  /** Outlook-style auto-mark-read mode (`on-open` default, `on-selection-change`, or `manual`). */
  AutoMarkReadMode?: InboxAutoMarkReadMode;
  /** Outlook-style linger duration in seconds before marking an opened unread thread read (`0` = instant, default `2`). */
  AutoMarkReadDelaySeconds?: number;
  /** Width of the slide-in side-by-side Document Preview Pane in pixels (default `480`). */
  PreviewPaneWidth?: number;
  /** External sender addresses or domains trusted to auto-load remote HTML images (non-forwarded). */
  TrustedImageSenders?: string[];
  /** Default reply mode pre-selected on multi-recipient email-threaded messages (`'reply'` default). */
  DefaultEmailReplyMode?: InboxDefaultEmailReplyMode;
  /** Whether email-threaded conversations keep the full reply composer expanded at the bottom (default `false`). */
  AlwaysShowEmailComposer?: boolean;
  /** Reading pane horizontal measure (`'full'` fluid 100% default, or `'focused'` centered 860px). */
  ReadingPaneWidth?: InboxReadingPaneWidthMode;
  /** Whether sending your own reply bumps the thread to the top (`'chat-only'` default, `'always'`, or `'never'`). */
  BumpOnOwnReply?: InboxBumpOnOwnReplyMode;
  /** Whether the collapsible My Day / Today's Agenda split rail is expanded beside Inbox threads (default `false`). */
  ShowMyDayRail?: boolean;
  /** Preferred Calendar workspace view mode (`'day' | 'week' | 'agenda' | 'month'`, default `'week'`). */
  CalendarViewMode?: InboxCalendarViewMode;
  /** Calendar source IDs toggled off in the My Calendars sidebar (default `[]`). */
  HiddenCalendarSourceIDs?: string[];
  /** Whether the top-level Scheduling & Booking panel is active (default `false`). */
  SchedulingOpen?: boolean;
  /** Active Scheduling & Booking sub-view (`'team' | 'booking'`, default `'team'`). */
  SchedulingSubView?: InboxSchedulingSubViewMode;
  /** Recently used reaction emojis persisted per user via `UserInfoEngine` (MRU order, default `[]`). */
  RecentReactionEmojis?: string[];
  /**
   * Persisted expanded/collapsed state for every node in the left navigation rail hierarchy
   * (`views`, `moreViews`, `projects`, `channels`, `agentInboxes`, `account:<email-or-id>`, `folders:<accountId>`).
   */
  LeftRailExpanded?: InboxLeftRailExpandedState;
}

/** Top-level section node keys in the left-rail expansion hierarchy. */
export type InboxLeftRailSectionKey = 'views' | 'moreViews' | 'projects' | 'channels' | 'agentInboxes';

/** Persisted map of left-rail hierarchy node keys to their expanded (`true`) / collapsed (`false`) states. */
export type InboxLeftRailExpandedState = Record<string, boolean>;

/** Maximum safe character length accepted for any single persisted left-rail node key. */
const MAX_LEFT_RAIL_NODE_KEY_LENGTH = 256; // accommodates email/UUID node keys while rejecting malformed payloads

const CANONICAL_LEFT_RAIL_SECTION_KEYS: Readonly<Record<string, InboxLeftRailSectionKey>> = {
  views: 'views',
  moreviews: 'moreViews',
  projects: 'projects',
  channels: 'channels',
  agentinboxes: 'agentInboxes',
};

/** Normalize a left-rail hierarchy node key to its canonical persistence key. */
export function NormalizeLeftRailNodeKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed || trimmed.length > MAX_LEFT_RAIL_NODE_KEY_LENGTH) {
    return '';
  }
  const lower = trimmed.toLowerCase();
  const section = CANONICAL_LEFT_RAIL_SECTION_KEYS[lower];
  if (section) {
    return section;
  }
  if (lower.startsWith('account:') && lower.length > 'account:'.length) {
    return lower;
  }
  if (lower.startsWith('folders:') && lower.length > 'folders:'.length) {
    return lower;
  }
  return '';
}

/** Sanitize and deterministically sort a persisted left-rail expansion map (retaining valid boolean entries only). */
export function NormalizeLeftRailExpandedState(raw: unknown): InboxLeftRailExpandedState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const entries: Array<[string, boolean]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'boolean') continue;
    const canonical = NormalizeLeftRailNodeKey(k);
    if (!canonical) continue;
    entries.push([canonical, v]);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  const out: InboxLeftRailExpandedState = {};
  for (const [k, v] of entries) {
    out[k] = v;
  }
  return out;
}

/** Default Undo Send delay in seconds (0 = send immediately). */
export const DEFAULT_INBOX_UNDO_SEND_DELAY_SECONDS = 0; // immediate send by default; users may opt into a delayed undo queue
/** Maximum configurable Undo Send delay in seconds. */
export const MAX_INBOX_UNDO_SEND_DELAY_SECONDS = 120; // caps outbox hold window to 2 minutes
/** Default silent background auto-sync interval in seconds. */
export const DEFAULT_INBOX_AUTO_SYNC_INTERVAL_SECONDS = 90; // gentle 90s refresh when Inbox is visible without hammering APIs
/** Default Outlook-style linger delay in seconds before `'on-open'` marks an unread thread read. */
export const DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS = 2; // 2s reading dwell prevents accidental read-marking while skimming
/** Maximum configurable linger delay in seconds for `'on-open'` auto-mark-read. */
export const MAX_INBOX_AUTO_MARK_READ_DELAY_SECONDS = 60; // caps dwell timer at 1 minute
/** Standard preset durations (seconds) offered in Inbox Settings for `'on-open'` auto-mark-read linger. */
export const INBOX_AUTO_MARK_READ_DELAY_PRESETS: ReadonlyArray<number> = Object.freeze([0, 1, 2, 3, 5, 10]);
/** Default initial sync lookback window in days when unset on an account's `SyncPolicyJSON`. */
export const DEFAULT_INBOX_SYNC_LOOKBACK_DAYS = 30; // balances fast onboarding sync with a full month of context
/** Standard preset lookback windows (days) offered per account in Account & Sync settings. */
export const INBOX_SYNC_LOOKBACK_PRESET_DAYS: ReadonlyArray<number> = Object.freeze([7, 30, 90, 365]);

/** Default org background sync interval in minutes when unset in application settings. */
export const DEFAULT_INBOX_BACKGROUND_SYNC_INTERVAL_MINUTES = 5; // 5-minute default cadence across connected Inbox accounts
/** Preset per-account background sync intervals (minutes) offered when org policy allows user overrides. */
export const INBOX_BACKGROUND_SYNC_INTERVAL_PRESET_MINUTES: ReadonlyArray<number> = [1, 5, 10, 15, 30, 60];

/** Default width of the slide-in side-by-side Document Preview Pane in pixels. */
export const DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX = 480; // balanced side-by-side document reading width alongside the thread
/** Minimum resizable width of the Document Preview Pane in pixels. */
export const MIN_INBOX_PREVIEW_PANE_WIDTH_PX = 320; // keeps PDF/DOCX toolbar and document content legible
/** Maximum resizable width of the Document Preview Pane in pixels. */
export const MAX_INBOX_PREVIEW_PANE_WIDTH_PX = 820; // preserves readable conversation column alongside wide previews

/** Default left navigation rail width in pixels. */
export const DEFAULT_INBOX_NAV_WIDTH_PX = 248; // comfortable width for view labels, counts, and channel names
/** Minimum resizable left navigation rail width in pixels. */
export const MIN_INBOX_NAV_WIDTH_PX = 180; // prevents view titles and counts from colliding
/** Maximum resizable left navigation rail width in pixels. */
export const MAX_INBOX_NAV_WIDTH_PX = 380; // preserves adequate reading space on standard viewports
/** Default middle thread list pane width in pixels. */
export const DEFAULT_INBOX_LIST_WIDTH_PX = 344; // fits view header, sender, subject, and metadata chips cleanly
/** Minimum resizable thread list pane width in pixels. */
export const MIN_INBOX_LIST_WIDTH_PX = 260; // keeps stream controls and sender rows readable
/** Maximum resizable thread list pane width in pixels. */
export const MAX_INBOX_LIST_WIDTH_PX = 560; // leaves room for the reading pane on wide displays

/** Fits record titles, status and actions alongside a laptop-sized reader. */
export const DEFAULT_INBOX_INSPECTOR_WIDTH_PX = 304;
/** Keep long record labels readable at the narrow end of a drag. */
export const MIN_INBOX_INSPECTOR_WIDTH_PX = 240;
/** Preserve room for the message surface on larger displays. */
export const MAX_INBOX_INSPECTOR_WIDTH_PX = 420;

type StoredLayout = Partial<InboxWorkspaceLayoutPrefs> & {
  [K in keyof InboxWorkspaceLayoutPrefs as Uncapitalize<K>]?: InboxWorkspaceLayoutPrefs[K];
};

function paneWidth(raw: number | undefined, fallback: number, min: number, max: number): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.round(Math.max(min, Math.min(max, raw))) : fallback;
}

/** Normalize persisted settings and partial updates. An explicit legacy flag overrides the previous mode. */
export function NormalizeInboxLayoutPrefs(
  raw?: StoredLayout | null,
  previous?: InboxWorkspaceLayoutPrefs,
): InboxWorkspaceLayoutPrefs {
  const mode = raw?.NavMode ?? raw?.navMode;
  const legacy = raw?.NavCollapsed ?? raw?.navCollapsed;
  const navMode = mode === 'full' || mode === 'slim' || mode === 'hidden'
    ? mode : typeof legacy === 'boolean' ? (legacy ? 'hidden' : 'full') : previous?.NavMode ?? 'full';
  const list = raw?.ListCollapsed ?? raw?.listCollapsed;
  const inspector = raw?.InspectorCollapsed ?? raw?.inspectorCollapsed;
  const density = raw?.Density ?? raw?.density;
  const view = raw?.ThreadViewMode ?? raw?.threadViewMode;
  const htmlCanvas = raw?.HtmlEmailCanvasMode ?? raw?.htmlEmailCanvasMode;
  const reqExt = raw?.RequireExternalConfirmation ?? raw?.requireExternalConfirmation;
  const rawUndo = raw?.UndoSendDelaySeconds ?? raw?.undoSendDelaySeconds;
  const undoDelay =
    typeof rawUndo === 'number' && Number.isFinite(rawUndo)
      ? Math.round(Math.max(0, Math.min(MAX_INBOX_UNDO_SEND_DELAY_SECONDS, rawUndo)))
      : previous?.UndoSendDelaySeconds ?? DEFAULT_INBOX_UNDO_SEND_DELAY_SECONDS;
  const rawAutoSync = raw?.AutoSyncIntervalSeconds ?? raw?.autoSyncIntervalSeconds;
  const autoSync =
    typeof rawAutoSync === 'number' && Number.isFinite(rawAutoSync)
      ? rawAutoSync <= 0
        ? 0
        : Math.round(Math.max(15, Math.min(3600, rawAutoSync)))
      : previous?.AutoSyncIntervalSeconds ?? DEFAULT_INBOX_AUTO_SYNC_INTERVAL_SECONDS;
  const syncTagsDef = raw?.SyncTagsToSourceDefault ?? raw?.syncTagsToSourceDefault;
  const writeCorrDef = raw?.WriteCorrelationIdToSourceDefault ?? raw?.writeCorrelationIdToSourceDefault;
  const mirrorSnoozeDef = raw?.MirrorSnoozeToFolder ?? raw?.mirrorSnoozeToFolder;
  const rawAutoMark = raw?.AutoMarkReadMode ?? raw?.autoMarkReadMode;
  const autoMarkReadMode: InboxAutoMarkReadMode =
    rawAutoMark === 'on-open' || rawAutoMark === 'on-selection-change' || rawAutoMark === 'manual'
      ? rawAutoMark
      : previous?.AutoMarkReadMode ?? 'on-open';
  const rawAutoMarkDelay = raw?.AutoMarkReadDelaySeconds ?? raw?.autoMarkReadDelaySeconds;
  const autoMarkReadDelaySeconds =
    typeof rawAutoMarkDelay === 'number' && Number.isFinite(rawAutoMarkDelay)
      ? Math.round(Math.max(0, Math.min(MAX_INBOX_AUTO_MARK_READ_DELAY_SECONDS, rawAutoMarkDelay)))
      : previous?.AutoMarkReadDelaySeconds ?? DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS;
  const previewPaneWidth = paneWidth(
    raw?.PreviewPaneWidth ?? raw?.previewPaneWidth,
    previous?.PreviewPaneWidth ?? DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX,
    MIN_INBOX_PREVIEW_PANE_WIDTH_PX,
    MAX_INBOX_PREVIEW_PANE_WIDTH_PX,
  );
  const rawTrusted = raw?.TrustedImageSenders ?? raw?.trustedImageSenders;
  const trustedImageSenders = Array.isArray(rawTrusted)
    ? normalizeTrustedSenderList(rawTrusted)
    : [...(previous?.TrustedImageSenders ?? [])];
  const rawDefaultEmailReplyMode = raw?.DefaultEmailReplyMode ?? raw?.defaultEmailReplyMode;
  const defaultEmailReplyMode: InboxDefaultEmailReplyMode =
    rawDefaultEmailReplyMode === 'reply' || rawDefaultEmailReplyMode === 'reply-all'
      ? rawDefaultEmailReplyMode
      : previous?.DefaultEmailReplyMode ?? 'reply';
  const rawAlwaysShowEmailComposer = raw?.AlwaysShowEmailComposer ?? raw?.alwaysShowEmailComposer;
  const alwaysShowEmailComposer =
    typeof rawAlwaysShowEmailComposer === 'boolean'
      ? rawAlwaysShowEmailComposer
      : previous?.AlwaysShowEmailComposer ?? false;
  const rawReadingPaneWidth = raw?.ReadingPaneWidth ?? raw?.readingPaneWidth;
  const readingPaneWidth: InboxReadingPaneWidthMode =
    rawReadingPaneWidth === 'full' || rawReadingPaneWidth === 'focused'
      ? rawReadingPaneWidth
      : previous?.ReadingPaneWidth ?? 'full';
  const rawShowMyDayRail = raw?.ShowMyDayRail ?? raw?.showMyDayRail;
  const showMyDayRail =
    typeof rawShowMyDayRail === 'boolean'
      ? rawShowMyDayRail
      : previous?.ShowMyDayRail ?? false;
  const rawCalendarViewMode = raw?.CalendarViewMode ?? raw?.calendarViewMode;
  const calendarViewMode: InboxCalendarViewMode = isCalendarViewMode(rawCalendarViewMode)
    ? rawCalendarViewMode
    : previous?.CalendarViewMode ?? 'week';
  const rawBumpOnOwnReply = raw?.BumpOnOwnReply ?? raw?.bumpOnOwnReply;
  const bumpOnOwnReply: InboxBumpOnOwnReplyMode =
    rawBumpOnOwnReply === 'chat-only' || rawBumpOnOwnReply === 'always' || rawBumpOnOwnReply === 'never'
      ? rawBumpOnOwnReply
      : previous?.BumpOnOwnReply ?? 'chat-only';
  const rawUnreadOnly = raw?.UnreadOnly ?? raw?.unreadOnly;
  const unreadOnly =
    typeof rawUnreadOnly === 'boolean' ? rawUnreadOnly : previous?.UnreadOnly ?? false;
  const rawHasAttachmentsOnly = raw?.HasAttachmentsOnly ?? raw?.hasAttachmentsOnly;
  const hasAttachmentsOnly =
    typeof rawHasAttachmentsOnly === 'boolean'
      ? rawHasAttachmentsOnly
      : previous?.HasAttachmentsOnly ?? false;
  const rawActiveView = raw?.ActiveView ?? raw?.activeView;
  const activeView: InboxViewKey = isInboxViewKey(rawActiveView)
    ? rawActiveView
    : previous?.ActiveView ?? 'inbox';
  const hasActiveUserView = raw !== null && raw !== undefined && ('ActiveUserViewID' in raw || 'activeUserViewID' in raw);
  const activeUserViewID = hasActiveUserView
    ? normalizeOptionalId(raw?.ActiveUserViewID ?? raw?.activeUserViewID)
    : previous?.ActiveUserViewID ?? null;
  const hasChannelType = raw !== null && raw !== undefined && ('ChannelTypeID' in raw || 'channelTypeID' in raw);
  const channelTypeID = hasChannelType
    ? normalizeOptionalId(raw?.ChannelTypeID ?? raw?.channelTypeID)
    : previous?.ChannelTypeID ?? null;
  const rawHiddenCalendarIds = raw?.HiddenCalendarSourceIDs ?? raw?.hiddenCalendarSourceIDs;
  const hiddenCalendarSourceIDs = Array.isArray(rawHiddenCalendarIds)
    ? normalizeStringIdList(rawHiddenCalendarIds)
    : [...(previous?.HiddenCalendarSourceIDs ?? [])];
  const rawSchedulingOpen = raw?.SchedulingOpen ?? raw?.schedulingOpen;
  const schedulingOpen =
    typeof rawSchedulingOpen === 'boolean'
      ? rawSchedulingOpen
      : previous?.SchedulingOpen ?? false;
  const rawSchedulingSubView = raw?.SchedulingSubView ?? raw?.schedulingSubView;
  const schedulingSubView: InboxSchedulingSubViewMode = isSchedulingSubViewMode(rawSchedulingSubView)
    ? rawSchedulingSubView
    : previous?.SchedulingSubView ?? 'team';
  const rawRecentEmojis = raw?.RecentReactionEmojis ?? raw?.recentReactionEmojis;
  const recentReactionEmojis = Array.isArray(rawRecentEmojis)
    ? normalizeRecentReactionEmojiList(rawRecentEmojis)
    : [...(previous?.RecentReactionEmojis ?? [])];
  const hasLeftRailExpanded =
    raw !== null && raw !== undefined && ('LeftRailExpanded' in raw || 'leftRailExpanded' in raw);
  const leftRailExpanded = hasLeftRailExpanded
    ? NormalizeLeftRailExpandedState(raw?.LeftRailExpanded ?? raw?.leftRailExpanded)
    : NormalizeLeftRailExpandedState(previous?.LeftRailExpanded);
  return {
    NavMode: navMode,
    NavCollapsed: navMode === 'hidden',
    NavWidth: paneWidth(raw?.NavWidth ?? raw?.navWidth, previous?.NavWidth ?? DEFAULT_INBOX_NAV_WIDTH_PX, MIN_INBOX_NAV_WIDTH_PX, MAX_INBOX_NAV_WIDTH_PX),
    ListWidth: paneWidth(raw?.ListWidth ?? raw?.listWidth, previous?.ListWidth ?? DEFAULT_INBOX_LIST_WIDTH_PX, MIN_INBOX_LIST_WIDTH_PX, MAX_INBOX_LIST_WIDTH_PX),
    InspectorWidth: paneWidth(raw?.InspectorWidth ?? raw?.inspectorWidth, previous?.InspectorWidth ?? DEFAULT_INBOX_INSPECTOR_WIDTH_PX, MIN_INBOX_INSPECTOR_WIDTH_PX, MAX_INBOX_INSPECTOR_WIDTH_PX),
    PreviewPaneWidth: previewPaneWidth,
    ListCollapsed: typeof list === 'boolean' ? list : previous?.ListCollapsed ?? false,
    InspectorCollapsed: typeof inspector === 'boolean' ? inspector : previous?.InspectorCollapsed ?? false,
    Density: density === 'comfortable' || density === 'compact' ? density : previous?.Density ?? 'comfortable',
    ThreadViewMode: view === 'timeline' || view === 'classic' ? view : previous?.ThreadViewMode ?? 'classic',
    HtmlEmailCanvasMode:
      htmlCanvas === 'light-paper' || htmlCanvas === 'match-theme'
        ? htmlCanvas
        : previous?.HtmlEmailCanvasMode ?? 'match-theme',
    UnreadOnly: unreadOnly,
    HasAttachmentsOnly: hasAttachmentsOnly,
    ActiveView: activeView,
    ActiveUserViewID: activeUserViewID,
    ChannelTypeID: channelTypeID,
    RequireExternalConfirmation:
      typeof reqExt === 'boolean' ? reqExt : previous?.RequireExternalConfirmation ?? false,
    UndoSendDelaySeconds: undoDelay,
    AutoSyncIntervalSeconds: autoSync,
    SyncTagsToSourceDefault:
      typeof syncTagsDef === 'boolean' ? syncTagsDef : previous?.SyncTagsToSourceDefault ?? true,
    WriteCorrelationIdToSourceDefault:
      typeof writeCorrDef === 'boolean' ? writeCorrDef : previous?.WriteCorrelationIdToSourceDefault ?? true,
    MirrorSnoozeToFolder:
      typeof mirrorSnoozeDef === 'boolean' ? mirrorSnoozeDef : previous?.MirrorSnoozeToFolder ?? false,
    AutoMarkReadMode: autoMarkReadMode,
    AutoMarkReadDelaySeconds: autoMarkReadDelaySeconds,
    TrustedImageSenders: trustedImageSenders,
    DefaultEmailReplyMode: defaultEmailReplyMode,
    AlwaysShowEmailComposer: alwaysShowEmailComposer,
    ReadingPaneWidth: readingPaneWidth,
    BumpOnOwnReply: bumpOnOwnReply,
    ShowMyDayRail: showMyDayRail,
    CalendarViewMode: calendarViewMode,
    HiddenCalendarSourceIDs: hiddenCalendarSourceIDs,
    SchedulingOpen: schedulingOpen,
    SchedulingSubView: schedulingSubView,
    RecentReactionEmojis: recentReactionEmojis,
    LeftRailExpanded: leftRailExpanded,
  };
}

/** Maximum number of recently used reaction emojis stored per user in `Inbox/UserSettings` (matches `DEFAULT_MAX_RECENT_EMOJIS`). */
const MAX_PERSISTED_RECENT_REACTION_EMOJIS = 16; // matches DEFAULT_MAX_RECENT_EMOJIS (2 compact 8-column rows in UserInfoEngine)

function normalizeRecentReactionEmojiList(raw: ReadonlyArray<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > 32) continue;
    const key = trimmed.replace(/\uFE0F/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_PERSISTED_RECENT_REACTION_EMOJIS) break;
  }
  return out;
}

function isInboxViewKey(value: unknown): value is InboxViewKey {
  return (
    value === 'inbox' ||
    value === 'needsYou' ||
    value === 'notifications' ||
    value === 'unread' ||
    value === 'needsReply' ||
    value === 'starred' ||
    value === 'snoozed' ||
    value === 'archive' ||
    value === 'sent' ||
    value === 'attachments' ||
    value === 'trash' ||
    value === 'calendar'
  );
}

function isCalendarViewMode(value: unknown): value is InboxCalendarViewMode {
  return value === 'day' || value === 'week' || value === 'agenda' || value === 'month';
}

function isSchedulingSubViewMode(value: unknown): value is InboxSchedulingSubViewMode {
  return value === 'team' || value === 'booking';
}

function normalizeOptionalId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeStringIdList(values: ReadonlyArray<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function normalizeTrustedSenderList(values: ReadonlyArray<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().toLowerCase();
    if (!cleaned || /\s/.test(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

/** `MJ: User Settings` key storing unified personal Inbox preferences (layout, stream, calendar, sending, sync, triage, reading, privacy). */
export const INBOX_USER_SETTINGS_KEY = 'Inbox/UserSettings';

/** Standalone `MJ: User Settings` preference key for opt-in mailbox snooze folder mirroring (default `false`). */
export const INBOX_MIRROR_SNOOZE_SETTING_KEY = 'Inbox.MirrorSnoozeToFolder';

/** Legacy `MJ: User Settings` key storing pane layout preferences (transparently migrated on read). */
export const LEGACY_INBOX_LAYOUT_SETTING_KEY = 'Inbox/LayoutState';

/** Legacy `MJ: User Settings` key storing plain-English AI Triage Steering (transparently migrated on read). */
export const LEGACY_INBOX_TRIAGE_STEERING_SETTING_KEY = 'Inbox/TriageSteering';

/** Unified personal Inbox settings persisted in `MJ: User Settings` under `Inbox/UserSettings`. */
export interface InboxUserSettings {
  Version: 1;
  Layout: {
    RailMode: 'full' | 'slim' | 'hidden';
    RailWidthPx: number;
    ListWidthPx: number;
    ListCollapsed: boolean;
    InspectorOpen: boolean;
    InspectorWidthPx: number;
    PreviewPaneWidthPx: number;
    ThreadViewStyle: 'classic' | 'timeline';
    Density: 'comfortable' | 'compact';
    EmailBackground: 'theme' | 'light';
    ReadingPaneWidth: InboxReadingPaneWidthMode;
    BumpOnOwnReply: InboxBumpOnOwnReplyMode;
    ShowMyDayRail: boolean;
    CalendarViewMode: InboxCalendarViewMode;
    LeftRailExpanded?: InboxLeftRailExpandedState;
  };
  Stream: {
    UnreadOnly: boolean;
    HasAttachmentsOnly: boolean;
    ActiveView: InboxViewKey;
    ActiveUserViewID: string | null;
    ChannelTypeID: string | null;
  };
  Calendar: {
    ViewMode: InboxCalendarViewMode;
    ShowMyDayRail: boolean;
    HiddenCalendarSourceIDs: string[];
    SchedulingOpen: boolean;
    SchedulingSubView: InboxSchedulingSubViewMode;
  };
  Sending: {
    ConfirmExternalSend: boolean;
    UndoSendDelaySeconds: number;
    DefaultEmailReplyMode: InboxDefaultEmailReplyMode;
    AlwaysShowEmailComposer: boolean;
  };
  Sync: {
    AutoSyncIntervalSeconds: number;
    SyncTagsToSource: boolean;
    WriteCorrelationIdToSource: boolean;
    MirrorSnoozeToFolder: boolean;
  };
  Triage: {
    SteeringInstructions: string;
    EnableSmartModelOverride: boolean;
    SmartOverrideInstructions?: string;
    PreferredSmartPromptID?: string;
  };
  Reading: {
    AutoMarkReadMode: InboxAutoMarkReadMode;
    AutoMarkReadDelaySeconds: number;
  };
  Privacy: {
    TrustedImageSenders: string[];
  };
  Reactions?: {
    RecentEmojis: string[];
  };
}

/** Maximum character length for personal AI Triage steering instructions. */
const MAX_INBOX_USER_STEERING_CHARS = 1500; // matches server-side prompt steering cap

/** Default unified {@link InboxUserSettings} when no persisted settings exist yet. */
export const DEFAULT_INBOX_USER_SETTINGS: Readonly<InboxUserSettings> = Object.freeze({
  Version: 1,
  Layout: Object.freeze({
    RailMode: 'full',
    RailWidthPx: DEFAULT_INBOX_NAV_WIDTH_PX,
    ListWidthPx: DEFAULT_INBOX_LIST_WIDTH_PX,
    ListCollapsed: false,
    InspectorOpen: true,
    InspectorWidthPx: DEFAULT_INBOX_INSPECTOR_WIDTH_PX,
    PreviewPaneWidthPx: DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX,
    ThreadViewStyle: 'classic',
    Density: 'comfortable',
    EmailBackground: 'theme',
    ReadingPaneWidth: 'full' as InboxReadingPaneWidthMode,
    BumpOnOwnReply: 'chat-only' as InboxBumpOnOwnReplyMode,
    ShowMyDayRail: false,
    CalendarViewMode: 'week' as InboxCalendarViewMode,
  }),
  Stream: Object.freeze({
    UnreadOnly: false,
    HasAttachmentsOnly: false,
    ActiveView: 'inbox' as InboxViewKey,
    ActiveUserViewID: null,
    ChannelTypeID: null,
  }),
  Calendar: Object.freeze({
    ViewMode: 'week' as InboxCalendarViewMode,
    ShowMyDayRail: false,
    HiddenCalendarSourceIDs: [] as string[],
    SchedulingOpen: false,
    SchedulingSubView: 'team' as InboxSchedulingSubViewMode,
  }),
  Sending: Object.freeze({
    ConfirmExternalSend: false,
    UndoSendDelaySeconds: DEFAULT_INBOX_UNDO_SEND_DELAY_SECONDS,
    DefaultEmailReplyMode: 'reply' as InboxDefaultEmailReplyMode,
    AlwaysShowEmailComposer: false,
  }),
  Sync: Object.freeze({
    AutoSyncIntervalSeconds: DEFAULT_INBOX_AUTO_SYNC_INTERVAL_SECONDS,
    SyncTagsToSource: true,
    WriteCorrelationIdToSource: true,
    MirrorSnoozeToFolder: false,
  }),
  Triage: Object.freeze({
    SteeringInstructions: '',
    EnableSmartModelOverride: false,
  }),
  Reading: Object.freeze({
    AutoMarkReadMode: 'on-open' as InboxAutoMarkReadMode,
    AutoMarkReadDelaySeconds: DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS,
  }),
  Privacy: Object.freeze({
    TrustedImageSenders: [] as string[],
  }),
});

function createDefaultInboxUserSettingsClone(): InboxUserSettings {
  return {
    Version: 1,
    Layout: { ...DEFAULT_INBOX_USER_SETTINGS.Layout },
    Stream: { ...DEFAULT_INBOX_USER_SETTINGS.Stream },
    Calendar: {
      ...DEFAULT_INBOX_USER_SETTINGS.Calendar,
      HiddenCalendarSourceIDs: [...DEFAULT_INBOX_USER_SETTINGS.Calendar.HiddenCalendarSourceIDs],
    },
    Sending: { ...DEFAULT_INBOX_USER_SETTINGS.Sending },
    Sync: { ...DEFAULT_INBOX_USER_SETTINGS.Sync },
    Triage: { ...DEFAULT_INBOX_USER_SETTINGS.Triage },
    Reading: { ...DEFAULT_INBOX_USER_SETTINGS.Reading },
    Privacy: { TrustedImageSenders: [...DEFAULT_INBOX_USER_SETTINGS.Privacy.TrustedImageSenders] },
  };
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseLayoutSection(layout: Record<string, unknown>, base: InboxUserSettings): void {
  if (layout['RailMode'] === 'full' || layout['RailMode'] === 'slim' || layout['RailMode'] === 'hidden') {
    base.Layout.RailMode = layout['RailMode'];
  }
  base.Layout.RailWidthPx = paneWidth(
    typeof layout['RailWidthPx'] === 'number' ? layout['RailWidthPx'] : undefined,
    base.Layout.RailWidthPx,
    MIN_INBOX_NAV_WIDTH_PX,
    MAX_INBOX_NAV_WIDTH_PX,
  );
  base.Layout.ListWidthPx = paneWidth(
    typeof layout['ListWidthPx'] === 'number' ? layout['ListWidthPx'] : undefined,
    base.Layout.ListWidthPx,
    MIN_INBOX_LIST_WIDTH_PX,
    MAX_INBOX_LIST_WIDTH_PX,
  );
  if (typeof layout['ListCollapsed'] === 'boolean') {
    base.Layout.ListCollapsed = layout['ListCollapsed'];
  }
  if (typeof layout['InspectorOpen'] === 'boolean') {
    base.Layout.InspectorOpen = layout['InspectorOpen'];
  }
  base.Layout.InspectorWidthPx = paneWidth(
    typeof layout['InspectorWidthPx'] === 'number' ? layout['InspectorWidthPx'] : undefined,
    base.Layout.InspectorWidthPx,
    MIN_INBOX_INSPECTOR_WIDTH_PX,
    MAX_INBOX_INSPECTOR_WIDTH_PX,
  );
  base.Layout.PreviewPaneWidthPx = paneWidth(
    typeof layout['PreviewPaneWidthPx'] === 'number' ? layout['PreviewPaneWidthPx'] : undefined,
    base.Layout.PreviewPaneWidthPx,
    MIN_INBOX_PREVIEW_PANE_WIDTH_PX,
    MAX_INBOX_PREVIEW_PANE_WIDTH_PX,
  );
  if (layout['ThreadViewStyle'] === 'classic' || layout['ThreadViewStyle'] === 'timeline') {
    base.Layout.ThreadViewStyle = layout['ThreadViewStyle'];
  }
  if (layout['Density'] === 'comfortable' || layout['Density'] === 'compact') {
    base.Layout.Density = layout['Density'];
  }
  if (layout['EmailBackground'] === 'theme' || layout['EmailBackground'] === 'light') {
    base.Layout.EmailBackground = layout['EmailBackground'];
  }
  if (layout['ReadingPaneWidth'] === 'full' || layout['ReadingPaneWidth'] === 'focused') {
    base.Layout.ReadingPaneWidth = layout['ReadingPaneWidth'];
  }
  if (
    layout['BumpOnOwnReply'] === 'chat-only' ||
    layout['BumpOnOwnReply'] === 'always' ||
    layout['BumpOnOwnReply'] === 'never'
  ) {
    base.Layout.BumpOnOwnReply = layout['BumpOnOwnReply'];
  }
  if (typeof layout['ShowMyDayRail'] === 'boolean') {
    base.Layout.ShowMyDayRail = layout['ShowMyDayRail'];
    base.Calendar.ShowMyDayRail = layout['ShowMyDayRail'];
  }
  if (isCalendarViewMode(layout['CalendarViewMode'])) {
    base.Layout.CalendarViewMode = layout['CalendarViewMode'];
    base.Calendar.ViewMode = layout['CalendarViewMode'];
  }
  const normalizedExpanded = NormalizeLeftRailExpandedState(layout['LeftRailExpanded']);
  if (Object.keys(normalizedExpanded).length > 0) {
    base.Layout.LeftRailExpanded = normalizedExpanded;
  }
}

function parseStreamSection(stream: Record<string, unknown>, base: InboxUserSettings): void {
  if (typeof stream['UnreadOnly'] === 'boolean') {
    base.Stream.UnreadOnly = stream['UnreadOnly'];
  }
  if (typeof stream['HasAttachmentsOnly'] === 'boolean') {
    base.Stream.HasAttachmentsOnly = stream['HasAttachmentsOnly'];
  }
  if (isInboxViewKey(stream['ActiveView'])) {
    base.Stream.ActiveView = stream['ActiveView'];
  }
  if ('ActiveUserViewID' in stream) {
    base.Stream.ActiveUserViewID = normalizeOptionalId(stream['ActiveUserViewID']);
  }
  if ('ChannelTypeID' in stream) {
    base.Stream.ChannelTypeID = normalizeOptionalId(stream['ChannelTypeID']);
  }
}

function parseCalendarSection(calendar: Record<string, unknown>, base: InboxUserSettings): void {
  if (isCalendarViewMode(calendar['ViewMode'])) {
    base.Calendar.ViewMode = calendar['ViewMode'];
    base.Layout.CalendarViewMode = calendar['ViewMode'];
  }
  if (typeof calendar['ShowMyDayRail'] === 'boolean') {
    base.Calendar.ShowMyDayRail = calendar['ShowMyDayRail'];
    base.Layout.ShowMyDayRail = calendar['ShowMyDayRail'];
  }
  if (Array.isArray(calendar['HiddenCalendarSourceIDs'])) {
    base.Calendar.HiddenCalendarSourceIDs = normalizeStringIdList(calendar['HiddenCalendarSourceIDs']);
  }
  if (typeof calendar['SchedulingOpen'] === 'boolean') {
    base.Calendar.SchedulingOpen = calendar['SchedulingOpen'];
  }
  if (isSchedulingSubViewMode(calendar['SchedulingSubView'])) {
    base.Calendar.SchedulingSubView = calendar['SchedulingSubView'];
  }
}

function parseSendingSection(sending: Record<string, unknown>, base: InboxUserSettings): void {
  if (typeof sending['ConfirmExternalSend'] === 'boolean') {
    base.Sending.ConfirmExternalSend = sending['ConfirmExternalSend'];
  }
  if (typeof sending['UndoSendDelaySeconds'] === 'number' && Number.isFinite(sending['UndoSendDelaySeconds'])) {
    base.Sending.UndoSendDelaySeconds = Math.round(
      Math.max(0, Math.min(MAX_INBOX_UNDO_SEND_DELAY_SECONDS, sending['UndoSendDelaySeconds'])),
    );
  }
  if (sending['DefaultEmailReplyMode'] === 'reply' || sending['DefaultEmailReplyMode'] === 'reply-all') {
    base.Sending.DefaultEmailReplyMode = sending['DefaultEmailReplyMode'];
  }
  if (typeof sending['AlwaysShowEmailComposer'] === 'boolean') {
    base.Sending.AlwaysShowEmailComposer = sending['AlwaysShowEmailComposer'];
  }
}

function parseStandaloneMirrorSnooze(raw: string | null | undefined): boolean | null {
  if (typeof raw !== 'string') return null;
  const parsedFlag = raw.trim().toLowerCase();
  if (parsedFlag === 'true' || parsedFlag === '1') return true;
  if (parsedFlag === 'false' || parsedFlag === '0') return false;
  return null;
}

function parseSyncSection(
  sync: Record<string, unknown> | null,
  standaloneMirrorSnoozeRaw: string | null | undefined,
  base: InboxUserSettings,
): void {
  const standalone = parseStandaloneMirrorSnooze(standaloneMirrorSnoozeRaw);
  if (!sync) {
    if (standalone !== null) base.Sync.MirrorSnoozeToFolder = standalone;
    return;
  }
  if (typeof sync['AutoSyncIntervalSeconds'] === 'number' && Number.isFinite(sync['AutoSyncIntervalSeconds'])) {
    const val = sync['AutoSyncIntervalSeconds'];
    base.Sync.AutoSyncIntervalSeconds = val <= 0 ? 0 : Math.round(Math.max(15, Math.min(3600, val)));
  }
  if (typeof sync['SyncTagsToSource'] === 'boolean') {
    base.Sync.SyncTagsToSource = sync['SyncTagsToSource'];
  }
  if (typeof sync['WriteCorrelationIdToSource'] === 'boolean') {
    base.Sync.WriteCorrelationIdToSource = sync['WriteCorrelationIdToSource'];
  }
  if (typeof sync['MirrorSnoozeToFolder'] === 'boolean') {
    base.Sync.MirrorSnoozeToFolder = sync['MirrorSnoozeToFolder'];
  } else if (standalone !== null) {
    base.Sync.MirrorSnoozeToFolder = standalone;
  }
}

function parseTriageSection(triage: Record<string, unknown>, base: InboxUserSettings): void {
  if (typeof triage['SteeringInstructions'] === 'string') {
    base.Triage.SteeringInstructions = triage['SteeringInstructions'].trim().slice(0, MAX_INBOX_USER_STEERING_CHARS);
  }
  if (typeof triage['EnableSmartModelOverride'] === 'boolean') {
    base.Triage.EnableSmartModelOverride = triage['EnableSmartModelOverride'];
  }
  if (typeof triage['SmartOverrideInstructions'] === 'string' && triage['SmartOverrideInstructions'].trim()) {
    base.Triage.SmartOverrideInstructions = triage['SmartOverrideInstructions'].trim().slice(0, MAX_INBOX_USER_STEERING_CHARS);
  }
  if (typeof triage['PreferredSmartPromptID'] === 'string' && triage['PreferredSmartPromptID'].trim()) {
    base.Triage.PreferredSmartPromptID = triage['PreferredSmartPromptID'].trim();
  }
}

function parseReadingSection(reading: Record<string, unknown>, base: InboxUserSettings): void {
  const modeVal = reading['AutoMarkReadMode'];
  if (modeVal === 'on-open' || modeVal === 'on-selection-change' || modeVal === 'manual') {
    base.Reading.AutoMarkReadMode = modeVal;
  }
  const delayVal = reading['AutoMarkReadDelaySeconds'];
  if (typeof delayVal === 'number' && Number.isFinite(delayVal)) {
    base.Reading.AutoMarkReadDelaySeconds = Math.round(
      Math.max(0, Math.min(MAX_INBOX_AUTO_MARK_READ_DELAY_SECONDS, delayVal)),
    );
  }
}

function applyLegacyLayoutMigration(legacyLayoutRaw: string, base: InboxUserSettings): void {
  try {
    const legacyParsed = JSON.parse(legacyLayoutRaw) as StoredLayout;
    const normalizedLegacy = NormalizeInboxLayoutPrefs(legacyParsed);
    base.Layout = {
      RailMode: normalizedLegacy.NavMode,
      RailWidthPx: normalizedLegacy.NavWidth,
      ListWidthPx: normalizedLegacy.ListWidth,
      ListCollapsed: normalizedLegacy.ListCollapsed,
      InspectorOpen: !normalizedLegacy.InspectorCollapsed,
      InspectorWidthPx: normalizedLegacy.InspectorWidth,
      PreviewPaneWidthPx: normalizedLegacy.PreviewPaneWidth ?? DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX,
      ThreadViewStyle: normalizedLegacy.ThreadViewMode,
      Density: normalizedLegacy.Density,
      EmailBackground: normalizedLegacy.HtmlEmailCanvasMode === 'light-paper' ? 'light' : 'theme',
      ReadingPaneWidth: normalizedLegacy.ReadingPaneWidth ?? 'full',
      BumpOnOwnReply: normalizedLegacy.BumpOnOwnReply ?? 'chat-only',
      ShowMyDayRail: normalizedLegacy.ShowMyDayRail ?? false,
      CalendarViewMode: normalizedLegacy.CalendarViewMode ?? 'week',
    };
    base.Stream = {
      UnreadOnly: normalizedLegacy.UnreadOnly ?? false,
      HasAttachmentsOnly: normalizedLegacy.HasAttachmentsOnly ?? false,
      ActiveView: normalizedLegacy.ActiveView ?? 'inbox',
      ActiveUserViewID: normalizedLegacy.ActiveUserViewID ?? null,
      ChannelTypeID: normalizedLegacy.ChannelTypeID ?? null,
    };
    base.Calendar = {
      ViewMode: normalizedLegacy.CalendarViewMode ?? 'week',
      ShowMyDayRail: normalizedLegacy.ShowMyDayRail ?? false,
      HiddenCalendarSourceIDs: [...(normalizedLegacy.HiddenCalendarSourceIDs ?? [])],
      SchedulingOpen: normalizedLegacy.SchedulingOpen ?? false,
      SchedulingSubView: normalizedLegacy.SchedulingSubView ?? 'team',
    };
    base.Sending = {
      ConfirmExternalSend: Boolean(normalizedLegacy.RequireExternalConfirmation),
      UndoSendDelaySeconds: normalizedLegacy.UndoSendDelaySeconds ?? DEFAULT_INBOX_UNDO_SEND_DELAY_SECONDS,
      DefaultEmailReplyMode: normalizedLegacy.DefaultEmailReplyMode ?? 'reply',
      AlwaysShowEmailComposer: normalizedLegacy.AlwaysShowEmailComposer ?? false,
    };
    base.Sync = {
      AutoSyncIntervalSeconds: normalizedLegacy.AutoSyncIntervalSeconds ?? DEFAULT_INBOX_AUTO_SYNC_INTERVAL_SECONDS,
      SyncTagsToSource: normalizedLegacy.SyncTagsToSourceDefault ?? true,
      WriteCorrelationIdToSource: normalizedLegacy.WriteCorrelationIdToSourceDefault ?? true,
      MirrorSnoozeToFolder: normalizedLegacy.MirrorSnoozeToFolder ?? false,
    };
    base.Reading = {
      AutoMarkReadMode: normalizedLegacy.AutoMarkReadMode ?? 'on-open',
      AutoMarkReadDelaySeconds:
        normalizedLegacy.AutoMarkReadDelaySeconds ?? DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS,
    };
    base.Privacy = {
      TrustedImageSenders: [...(normalizedLegacy.TrustedImageSenders ?? [])],
    };
  } catch {
    // Keep defaults on malformed legacy layout JSON.
  }
}

/**
 * Parse unified `Inbox/UserSettings` JSON with transparent backward-compatible fallback migration
 * from legacy `Inbox/LayoutState` and `Inbox/TriageSteering` keys when `Inbox/UserSettings` does not exist yet.
 */
export function ParseInboxUserSettings(
  raw: string | null | undefined,
  legacyLayoutRaw?: string | null,
  legacySteeringRaw?: string | null,
  standaloneMirrorSnoozeRaw?: string | null,
): InboxUserSettings {
  const base = createDefaultInboxUserSettingsClone();

  if (raw && raw.trim()) {
    try {
      const parsed = asPlainObject(JSON.parse(raw));
      if (parsed) {
        const layout = asPlainObject(parsed['Layout']);
        if (layout) parseLayoutSection(layout, base);
        const stream = asPlainObject(parsed['Stream']);
        if (stream) parseStreamSection(stream, base);
        const calendar = asPlainObject(parsed['Calendar']);
        if (calendar) parseCalendarSection(calendar, base);
        const sending = asPlainObject(parsed['Sending']);
        if (sending) parseSendingSection(sending, base);
        parseSyncSection(asPlainObject(parsed['Sync']), standaloneMirrorSnoozeRaw, base);
        const triage = asPlainObject(parsed['Triage']);
        if (triage) parseTriageSection(triage, base);
        const reading = asPlainObject(parsed['Reading']);
        if (reading) parseReadingSection(reading, base);
        const privacy = asPlainObject(parsed['Privacy']);
        if (privacy && Array.isArray(privacy['TrustedImageSenders'])) {
          base.Privacy.TrustedImageSenders = normalizeTrustedSenderList(privacy['TrustedImageSenders']);
        }
        const reactions = asPlainObject(parsed['Reactions']);
        if (reactions && Array.isArray(reactions['RecentEmojis'])) {
          const normalizedRecents = normalizeRecentReactionEmojiList(reactions['RecentEmojis']);
          if (normalizedRecents.length > 0) {
            base.Reactions = { RecentEmojis: normalizedRecents };
          }
        }
        return base;
      }
    } catch {
      // Fall through to legacy migration if Inbox/UserSettings JSON is malformed.
    }
  }

  if (legacyLayoutRaw && legacyLayoutRaw.trim()) {
    applyLegacyLayoutMigration(legacyLayoutRaw, base);
  }

  if (typeof legacySteeringRaw === 'string' && legacySteeringRaw.trim()) {
    base.Triage.SteeringInstructions = legacySteeringRaw.trim().slice(0, MAX_INBOX_USER_STEERING_CHARS);
  }

  const standalone = parseStandaloneMirrorSnooze(standaloneMirrorSnoozeRaw);
  if (standalone !== null) {
    base.Sync.MirrorSnoozeToFolder = standalone;
  }

  return base;
}

/** Serialize normalized {@link InboxUserSettings} to compact JSON for `MJ: User Settings`. */
export function SerializeInboxUserSettings(settings: InboxUserSettings): string {
  return JSON.stringify(ParseInboxUserSettings(JSON.stringify(settings)));
}

/** Project unified {@link InboxUserSettings} into the L1 {@link InboxWorkspaceLayoutPrefs} view model. */
export function InboxUserSettingsToLayoutPrefs(
  settings: InboxUserSettings,
  previousListCollapsed?: boolean,
): InboxWorkspaceLayoutPrefs {
  const showMyDay = settings.Calendar?.ShowMyDayRail ?? settings.Layout.ShowMyDayRail ?? false;
  const calendarViewMode = settings.Calendar?.ViewMode ?? settings.Layout.CalendarViewMode ?? 'week';
  const listCollapsed =
    typeof settings.Layout.ListCollapsed === 'boolean'
      ? settings.Layout.ListCollapsed
      : Boolean(previousListCollapsed);
  return NormalizeInboxLayoutPrefs({
    NavMode: settings.Layout.RailMode,
    NavCollapsed: settings.Layout.RailMode === 'hidden',
    NavWidth: settings.Layout.RailWidthPx,
    ListWidth: settings.Layout.ListWidthPx,
    ListCollapsed: listCollapsed,
    InspectorCollapsed: !settings.Layout.InspectorOpen,
    InspectorWidth: settings.Layout.InspectorWidthPx,
    PreviewPaneWidth: settings.Layout.PreviewPaneWidthPx,
    Density: settings.Layout.Density,
    ThreadViewMode: settings.Layout.ThreadViewStyle,
    HtmlEmailCanvasMode: settings.Layout.EmailBackground === 'light' ? 'light-paper' : 'match-theme',
    UnreadOnly: settings.Stream?.UnreadOnly ?? false,
    HasAttachmentsOnly: settings.Stream?.HasAttachmentsOnly ?? false,
    ActiveView: settings.Stream?.ActiveView ?? 'inbox',
    ActiveUserViewID: settings.Stream?.ActiveUserViewID ?? null,
    ChannelTypeID: settings.Stream?.ChannelTypeID ?? null,
    RequireExternalConfirmation: settings.Sending.ConfirmExternalSend,
    UndoSendDelaySeconds: settings.Sending.UndoSendDelaySeconds,
    DefaultEmailReplyMode: settings.Sending.DefaultEmailReplyMode,
    AlwaysShowEmailComposer: settings.Sending.AlwaysShowEmailComposer,
    ReadingPaneWidth: settings.Layout.ReadingPaneWidth,
    BumpOnOwnReply: settings.Layout.BumpOnOwnReply,
    ShowMyDayRail: showMyDay,
    CalendarViewMode: calendarViewMode,
    HiddenCalendarSourceIDs: [...(settings.Calendar?.HiddenCalendarSourceIDs ?? [])],
    SchedulingOpen: settings.Calendar?.SchedulingOpen ?? false,
    SchedulingSubView: settings.Calendar?.SchedulingSubView ?? 'team',
    AutoSyncIntervalSeconds: settings.Sync.AutoSyncIntervalSeconds,
    SyncTagsToSourceDefault: settings.Sync.SyncTagsToSource,
    WriteCorrelationIdToSourceDefault: settings.Sync.WriteCorrelationIdToSource,
    MirrorSnoozeToFolder: settings.Sync.MirrorSnoozeToFolder,
    AutoMarkReadMode: settings.Reading.AutoMarkReadMode,
    AutoMarkReadDelaySeconds: settings.Reading.AutoMarkReadDelaySeconds,
    TrustedImageSenders: [...settings.Privacy.TrustedImageSenders],
    RecentReactionEmojis: [...(settings.Reactions?.RecentEmojis ?? [])],
    LeftRailExpanded: NormalizeLeftRailExpandedState(settings.Layout.LeftRailExpanded),
  });
}

/** Apply L1 {@link InboxWorkspaceLayoutPrefs} changes onto unified {@link InboxUserSettings}. */
export function ApplyLayoutPrefsToInboxUserSettings(
  current: InboxUserSettings,
  prefs: InboxWorkspaceLayoutPrefs,
): InboxUserSettings {
  const { Reactions: currentReactions, ...baseCurrent } = current;
  const showMyDay = prefs.ShowMyDayRail ?? current.Calendar?.ShowMyDayRail ?? current.Layout.ShowMyDayRail ?? false;
  const calendarViewMode =
    prefs.CalendarViewMode ?? current.Calendar?.ViewMode ?? current.Layout.CalendarViewMode ?? 'week';
  return {
    ...baseCurrent,
    Version: 1,
    Layout: {
      RailMode: prefs.NavMode,
      RailWidthPx: prefs.NavWidth,
      ListWidthPx: prefs.ListWidth,
      ListCollapsed: Boolean(prefs.ListCollapsed),
      InspectorOpen: !prefs.InspectorCollapsed,
      InspectorWidthPx: prefs.InspectorWidth,
      PreviewPaneWidthPx: prefs.PreviewPaneWidth ?? current.Layout.PreviewPaneWidthPx,
      ThreadViewStyle: prefs.ThreadViewMode,
      Density: prefs.Density,
      EmailBackground: prefs.HtmlEmailCanvasMode === 'light-paper' ? 'light' : 'theme',
      ReadingPaneWidth: prefs.ReadingPaneWidth ?? current.Layout.ReadingPaneWidth,
      BumpOnOwnReply: prefs.BumpOnOwnReply ?? current.Layout.BumpOnOwnReply,
      ShowMyDayRail: showMyDay,
      CalendarViewMode: calendarViewMode,
      ...(() => {
        const nextExpanded =
          prefs.LeftRailExpanded !== undefined
            ? NormalizeLeftRailExpandedState(prefs.LeftRailExpanded)
            : NormalizeLeftRailExpandedState(current.Layout.LeftRailExpanded);
        return Object.keys(nextExpanded).length > 0 ? { LeftRailExpanded: nextExpanded } : {};
      })(),
    },
    Stream: {
      UnreadOnly: prefs.UnreadOnly ?? current.Stream?.UnreadOnly ?? false,
      HasAttachmentsOnly: prefs.HasAttachmentsOnly ?? current.Stream?.HasAttachmentsOnly ?? false,
      ActiveView: prefs.ActiveView ?? current.Stream?.ActiveView ?? 'inbox',
      ActiveUserViewID:
        prefs.ActiveUserViewID !== undefined
          ? normalizeOptionalId(prefs.ActiveUserViewID)
          : current.Stream?.ActiveUserViewID ?? null,
      ChannelTypeID:
        prefs.ChannelTypeID !== undefined
          ? normalizeOptionalId(prefs.ChannelTypeID)
          : current.Stream?.ChannelTypeID ?? null,
    },
    Calendar: {
      ViewMode: calendarViewMode,
      ShowMyDayRail: showMyDay,
      HiddenCalendarSourceIDs:
        prefs.HiddenCalendarSourceIDs !== undefined
          ? normalizeStringIdList(prefs.HiddenCalendarSourceIDs)
          : [...(current.Calendar?.HiddenCalendarSourceIDs ?? [])],
      SchedulingOpen: prefs.SchedulingOpen ?? current.Calendar?.SchedulingOpen ?? false,
      SchedulingSubView: prefs.SchedulingSubView ?? current.Calendar?.SchedulingSubView ?? 'team',
    },
    Sending: {
      ConfirmExternalSend: Boolean(prefs.RequireExternalConfirmation),
      UndoSendDelaySeconds: prefs.UndoSendDelaySeconds ?? DEFAULT_INBOX_UNDO_SEND_DELAY_SECONDS,
      DefaultEmailReplyMode: prefs.DefaultEmailReplyMode ?? current.Sending.DefaultEmailReplyMode,
      AlwaysShowEmailComposer:
        prefs.AlwaysShowEmailComposer ?? current.Sending.AlwaysShowEmailComposer,
    },
    Sync: {
      AutoSyncIntervalSeconds: prefs.AutoSyncIntervalSeconds ?? DEFAULT_INBOX_AUTO_SYNC_INTERVAL_SECONDS,
      SyncTagsToSource: prefs.SyncTagsToSourceDefault ?? current.Sync.SyncTagsToSource,
      WriteCorrelationIdToSource: prefs.WriteCorrelationIdToSourceDefault ?? current.Sync.WriteCorrelationIdToSource,
      MirrorSnoozeToFolder: prefs.MirrorSnoozeToFolder ?? current.Sync.MirrorSnoozeToFolder,
    },
    Reading: {
      AutoMarkReadMode: prefs.AutoMarkReadMode ?? current.Reading.AutoMarkReadMode,
      AutoMarkReadDelaySeconds:
        prefs.AutoMarkReadDelaySeconds ?? current.Reading.AutoMarkReadDelaySeconds,
    },
    Privacy: {
      TrustedImageSenders:
        prefs.TrustedImageSenders !== undefined
          ? normalizeTrustedSenderList(prefs.TrustedImageSenders)
          : [...current.Privacy.TrustedImageSenders],
    },
    ...(() => {
      const nextRecents =
        prefs.RecentReactionEmojis !== undefined
          ? normalizeRecentReactionEmojiList(prefs.RecentReactionEmojis)
          : normalizeRecentReactionEmojiList(currentReactions?.RecentEmojis ?? []);
      return nextRecents.length > 0 ? { Reactions: { RecentEmojis: nextRecents } } : {};
    })(),
  };
}

/** Message or thread participant. */
export interface InboxParticipantModel {
  Name: string;
  Address: string;
  Role?: 'To' | 'CC' | 'BCC' | 'From';
  IsExternal: boolean;
  ExternalUserID?: string | null;
  IsSelf?: boolean;
}

/** Single reactor descriptor inside a message reaction bucket. */
export interface InboxMessageReactionUserModel {
  ID?: string;
  Name: string;
  /** Optional email address or handle for secondary display and avatar lookup. */
  Email?: string;
  /** Stable self-identity flag indicating the current viewer/user. */
  IsSelf?: boolean;
  /** Optional ISO-8601 timestamp when this reaction was added. */
  ReactedAt?: string;
}

/** Video conferencing provider inferred from a meeting join URL. */
export type InboxMeetingJoinProvider = 'Teams' | 'Zoom' | 'GoogleMeet' | 'Webex' | 'Other';

/** RSVP status for the current user or an attendee on a meeting invite. */
export type InboxMeetingResponseStatus =
  | 'Accepted'
  | 'Tentative'
  | 'Declined'
  | 'NotResponded'
  | 'Organizer';

/** Attendee participation role on a meeting invite. */
export type InboxMeetingAttendeeType = 'Required' | 'Optional' | 'Resource';

/** Semantic kind of calendar/meeting message (invite, update, response, or cancellation). */
export type InboxMeetingMessageType = 'Request' | 'Response' | 'Cancellation' | 'Update';

/** Action verb sent when responding to a meeting invite. */
export type InboxMeetingRsvpAction = 'Accept' | 'TentativelyAccept' | 'Decline';

/** Specific RSVP decision carried on a Meeting Response notice (`Accepted` / `Tentative` / `Declined`). */
export type InboxMeetingResponseVerb = 'Accepted' | 'Tentative' | 'Declined';

/** Organizer or responder descriptor on a normalized meeting invite/response. */
export interface InboxMeetingOrganizerModel {
  Name?: string;
  Email: string;
}

/** Individual attendee entry on a normalized meeting invite. */
export interface InboxMeetingAttendeeModel {
  Name?: string;
  Email: string;
  Type?: InboxMeetingAttendeeType;
  ResponseStatus?: InboxMeetingResponseStatus;
}

/**
 * Provider-agnostic normalized meeting invite metadata persisted in
 * `MJ: Inbox Messages.MetadataJSON.meetingInvite` (zero new DB tables).
 */
export interface InboxMeetingInviteModel {
  /** Provider calendar event ID (used for Outlook Graph / Google Calendar / LocalJson RSVP). */
  EventID?: string;
  /** RFC 5545 iCalendar UID (`VEVENT.UID`). */
  UID?: string;
  /** Event title / summary. */
  Title: string;
  /** ISO-8601 start timestamp (or YYYY-MM-DD for all-day events). */
  StartISO: string;
  /** ISO-8601 end timestamp (or YYYY-MM-DD for all-day events). */
  EndISO: string;
  /** Optional IANA or Windows timezone identifier from the invite. */
  TimeZone?: string;
  /** True when the meeting spans full calendar day(s) without specific clock times. */
  IsAllDay?: boolean;
  /** Human-readable recurrence summary (e.g., `"Every Monday"`). */
  RecurrenceSummary?: string;
  /** Physical room, address, or meeting location label. */
  Location?: string;
  /** Strictly validated `https:` video join URL (never `javascript:` or non-HTTPS). */
  JoinUrl?: string;
  /** Recognized conferencing provider for {@link JoinUrl}. */
  JoinProvider?: InboxMeetingJoinProvider;
  /** Meeting organizer (name + email). Never populated with the responder on `Response` messages. */
  Organizer?: InboxMeetingOrganizerModel;
  /** Attendee who sent a `MeetingMessageType === 'Response'` notice (strictly separate from `Organizer`). */
  Responder?: InboxMeetingOrganizerModel;
  /** Specific decision sent by {@link Responder} on a `Response` message (`Accepted` / `Tentative` / `Declined`). */
  ResponseVerb?: InboxMeetingResponseVerb;
  /** Attendee list with role and current RSVP status. */
  Attendees: InboxMeetingAttendeeModel[];
  /** Current user's RSVP status. */
  MyResponseStatus: InboxMeetingResponseStatus;
  /** Message classification (`Request`, `Response`, `Cancellation`, `Update`). */
  MeetingMessageType: InboxMeetingMessageType;
  /** True when the user can submit an RSVP from Inbox. */
  CanRespond: boolean;
}

/** Request payload for `Inbox.RespondToMeetingInvite`. */
export interface InboxRespondToMeetingInviteRequest {
  MessageID: string;
  Response: InboxMeetingRsvpAction;
  Comment?: string;
}

/** Result returned by `Inbox.RespondToMeetingInvite` and host `OnRespondToMeetingInvite` callback. */
export interface InboxRespondToMeetingInviteResult {
  Success: boolean;
  MessageID: string;
  MeetingInvite?: InboxMeetingInviteModel | null;
  PropagatedToSource?: boolean;
  Warning?: string | null;
  ErrorMessage?: string | null;
}

/** Aggregated emoji reaction pill rendered below a message. */
export interface InboxMessageReactionModel {
  Emoji: string;
  ReactionType: string;
  Count: number;
  Users: InboxMessageReactionUserModel[];
  ReactedByMe: boolean;
}

/** Request payload for toggling a message emoji reaction. */
export interface InboxToggleReactionRequest {
  MessageID: string;
  ReactionType: string;
  Action: 'add' | 'remove';
}

/** Result returned by host `OnToggleMessageReaction` callback. */
export interface InboxToggleReactionResult {
  Success: boolean;
  MessageID: string;
  Reactions?: InboxMessageReactionModel[];
  ErrorMessage?: string | null;
}

/** Active Inbox Category option shown in Settings -> AI & Categories. */
export interface InboxCategoryOptionModel {
  ID: string;
  Name: string;
  Description?: string | null;
}

/** Origin source hint for a smart recipient autocomplete candidate. */
export type InboxRecipientCandidateSource = 'Recent' | 'Directory';

/** Autocomplete candidate for People / Organization / Recent / Directory recipient picker. */
export interface InboxRecipientCandidate {
  ID: string;
  Name: string;
  Address: string;
  Organization?: string | null;
  EntityName?: string | null;
  IsExternal: boolean;
  /** Ranked origin pill shown in the autocomplete dropdown (`Recent` frequent correspondent vs `Directory`). */
  Source?: InboxRecipientCandidateSource;
  /** Interaction count for `Recent` correspondents (used for ranking). */
  Frequency?: number;
  /** ISO-8601 timestamp of most recent interaction with this correspondent. */
  LastInteractionAt?: string | null;
  /** Optional validated avatar URL when available. */
  AvatarUrl?: string | null;
}

/** W3C-style TextQuoteAnchor for durable inline entity links and click-to-redact spans. */
export interface InboxTextQuoteAnchor {
  Exact: string;
  Prefix: string;
  Suffix: string;
  StartOffset: number;
  EndOffset: number;
}

export type InboxMentionOrigin = 'DeterministicT0' | 'SemanticSpan';
export type InboxMentionVisualCategory = 'EntityRecord' | 'DocumentOrPolicy' | 'SimilarOrCommitment';

/** Authorized display hints. Storage coordinates are identifiers, never access grants. */
export interface InboxMentionPresentation<TTargetKind extends string = string, TRelation extends string = string> {
  SourceOrigin?: InboxMentionOrigin;
  VisualCategory?: InboxMentionVisualCategory;
  TargetKind?: TTargetKind;
  RelationType?: TRelation;
  Rationale?: string | null;
  IsConfirmed?: boolean;
  IsAIMatched?: boolean;
  TargetTypeLabel?: string | null;
  TargetIcon?: string | null;
  StorageAccountID?: string | null;
  StorageObjectID?: string | null;
  StoragePath?: string | null;
}

/** Principal-bound inline entity link (`MJ: Inbox Entity Links`). */
export interface InboxEntityLinkModel extends InboxMentionPresentation {
  ID: string;
  ThreadID: string;
  MessageID?: string | null;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  /** Optional summary already verified for the active principal by the host. */
  Preview?: RecordPreviewData;
  MatchedText: string;
  StartOffset?: number | null;
  EndOffset?: number | null;
  State: 'Active' | 'Confirmed' | 'Corrected' | 'Dismissed' | 'Retracted' | 'Proposed';
  Confidence?: number | null;
}

/** Live RLS/FLS-verified entity hovercard payload. */
export interface InboxHovercardModel extends InboxMentionPresentation {
  LinkID?: string;
  Allowed: boolean;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  Fields: Record<string, string>;
  Reason?: string | null;
  /** Optional universal L0 RecordPreviewData (icon, status, typed Quick Edit fields). */
  Preview?: RecordPreviewData | null;
}

/** Request payload when the user saves Quick Edit changes inside a linked entity preview card. */
export interface InboxRecordPreviewSaveRequest {
  Link: InboxEntityLinkModel;
  Summary: RecordPreviewData;
  UpdatedFields: Record<string, string | number | boolean | null>;
}

/** Result returned by a host Quick Edit save handler for a linked entity preview card. */
export interface InboxRecordPreviewSaveResult {
  Success: boolean;
  ErrorMessage?: string | null;
  Preview?: RecordPreviewData | null;
}

/** Source classification for an Inbox attachment. */
export type InboxAttachmentKind = 'File' | 'Reference' | 'HostedImage' | 'Card';

/** Attachment descriptor shown on a message or composer. */
export interface InboxAttachmentModel {
  ID: string;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  IsInline?: boolean;
  /** Normalized MIME `Content-ID` (without surrounding `< >`) for inline `cid:` image resolution. */
  ContentID?: string | null;
  ContentBase64?: string;
  /**
   * When an attachment's bytes are stored server-side on an existing draft/cancelled message
   * (`MetadataJSON.outboundAttachments`), holds that draft's `MessageID` so `Inbox.SendDraft`
   * can retain it by ID without requiring client-side base64 bytes.
   */
  StoredOnDraftMessageID?: string | null;
  ScanStatus?: 'Clean' | 'Pending' | 'Blocked' | 'Not Scanned';
  /** Strictly validated `https://` URL for cloud-hosted reference attachments (e.g. Teams SharePoint/OneDrive). */
  ExternalUrl?: string | null;
  /** Strictly validated `https://` thumbnail preview URL when provided by the channel. */
  ThumbnailUrl?: string | null;
  /** Distinguishes binary file attachments from cloud reference links, hosted inline images, or cards. */
  AttachmentKind?: InboxAttachmentKind | null;
  /** Human-friendly cloud source label (e.g. `'SharePoint'`, `'OneDrive'`, `'Teams'`). */
  SourceLabel?: string | null;
}

/** Well-known built-in channel type ID for native MemberJunction Notifications. */
export const INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID = 'mj-native-notifications';

/** Well-known driver class for the built-in native Notifications channel plugin. */
export const INBOX_NOTIFICATIONS_DRIVER_CLASS = 'MJNotifications';

/** Well-known synthetic account ID attached to native notification items inside Unified Inbox. */
export const INBOX_NOTIFICATIONS_ACCOUNT_ID = 'mj-native-notifications-account';

/** Return true when `thread` represents a native MemberJunction Notification inside the unified stream. */
export function IsNotificationThread(
  thread: Pick<InboxThreadModel, 'ItemKind' | 'ChannelDriverClass'> | null | undefined,
): boolean {
  if (!thread) return false;
  return (
    thread.ItemKind === 'notification' ||
    thread.ChannelDriverClass === INBOX_NOTIFICATIONS_DRIVER_CLASS
  );
}

/** Return true when `channel` represents the built-in native Notifications channel plugin. */
export function IsNotificationsChannel(
  channel: Pick<InboxChannelTypeModel, 'ID' | 'DriverClass'> | null | undefined,
): boolean {
  if (!channel) return false;
  return (
    channel.DriverClass === INBOX_NOTIFICATIONS_DRIVER_CLASS ||
    channel.ID.trim().toLowerCase() === INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID
  );
}

/** Return true when a channel identifier string refers to the built-in Notifications channel (`'notifications'` or `INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID`). */
export function IsNotificationsChannelID(channelId: string | null | undefined): boolean {
  const norm = (channelId ?? '').trim().toLowerCase();
  return norm === INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID || norm === 'notifications';
}

/** Build the always-active built-in native Notifications channel plugin descriptor. */
export function BuildNativeNotificationsChannelType(): InboxChannelTypeModel {
  return {
    ID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
    Name: 'Notifications',
    DisplayName: 'Notifications',
    DriverClass: INBOX_NOTIFICATIONS_DRIVER_CLASS,
    Category: 'FirstParty',
    AuthMode: 'Native',
    Icon: 'fa-solid fa-bell',
    IsActive: true,
    Capabilities: {
      Shape: 'Ticket',
      SupportsRichHtml: false,
      SupportsRichFormatting: false,
      SupportsArchive: false,
      SupportsDelete: false,
      SupportsTrash: false,
      SupportsRestoreFromTrash: false,
      SupportsEmptyTrash: false,
      SupportsSnooze: false,
      SupportsStar: false,
      SupportsTags: false,
      SupportsThreads: false,
      SupportsAttachments: false,
      SupportsOutboundAttachments: false,
      SupportsNewConversation: false,
      SupportsCalendar: false,
      SupportsQuoteReply: false,
      ReadStateMode: 'LocalOnly',
      CachePolicy: 'NoCache',
      ExternalAudienceAware: false,
    },
  };
}

/** Individual channel source kind for multi-source threads and messages. */
export type InboxSourceChannelKind =
  | 'Email'
  | 'Calendar'
  | 'Slack'
  | 'Teams'
  | 'SMS'
  | 'Chat'
  | 'Collaboration'
  | 'Shared Mailbox'
  | 'Community'
  | 'Portal'
  | 'Ticket'
  | 'Notifications'
  | 'Other';

/** Canonical Inbox channel type used by provider capability contracts. */
export type InboxChannelType = InboxSourceChannelKind;

/** Optional host projections in addition to the canonical, principal-bound EntityLinks. */
export interface InboxRecordSources {
  RecordLinks?: readonly InboxEntityLinkModel[];
  EntityReferences?: readonly InboxEntityLinkModel[];
}

/** Optional structured quoted-reply reference metadata attached to a chat message. */
export interface InboxMessageReplyToModel {
  MessageID?: string | null;
  SenderName?: string | null;
  Timestamp?: string | null;
  PreviewText: string;
}

/** Individual message inside a thread (`MJ: Inbox Messages`). */
export interface InboxMessageModel extends InboxRecordSources {
  EntityLinks?: readonly InboxEntityLinkModel[];
  ID: string;
  ThreadID: string;
  /** Provider-assigned external message identifier (e.g. Graph message ID, Slack ts, Gmail message ID). */
  ProviderMessageID?: string | null;
  /** Validated HTTPS deep-link URL to open this message in the source provider's web client. */
  WebUrl?: string | null;
  MessageKind: 'Original' | 'Reply' | 'Reply All' | 'Forward' | 'Draft';
  Direction: 'Inbound' | 'Outbound';
  SourceChannelKind?: InboxSourceChannelKind | null;
  SenderName: string;
  SenderAddress: string;
  SenderExternalUserID?: string | null;
  Recipients: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
  QuotedText?: string | null;
  /** Optional structured reply-to quote context (Teams/Slack/SMS threaded replies). */
  ReplyTo?: InboxMessageReplyToModel | null;
  SentOrReceivedAt: string;
  IsExternalAudience: boolean;
  OutboxState?: InboxOutboxState;
  OutboxSendsAt?: string | null;
  OutboxError?: string | null;
  IsDraft?: boolean;
  Attachments?: InboxAttachmentModel[];
  /** Aggregated emoji reactions on this message (e.g. Teams / MJ Collaboration). */
  Reactions?: InboxMessageReactionModel[];
  /** Normalized provider-agnostic meeting invite metadata (`MetadataJSON.meetingInvite`). */
  MeetingInvite?: InboxMeetingInviteModel | null;
  /** Sender/content trust classification set by the inbound security gate (`MJ: Inbox Messages.TrustState`). */
  TrustState?: 'Trusted' | 'Untrusted' | 'Quarantined' | null;
  /** Inbound sanitizer outcome (`MJ: Inbox Messages.SanitizerStatus`). */
  SanitizerStatus?: 'Clean' | 'Sanitized' | 'Flagged' | 'Held' | null;
  /** JSON summary of stripped/flagged elements from the inbound sanitizer. */
  SanitizerSummaryJSON?: string | null;
  /** Timestamp when the owning AI Agent finished handling this message (kept separate from human `IsRead`). */
  AgentHandledAt?: string | null;
  /** AI Agent Run ID that handled this message (`MJ: Inbox Messages.AgentHandledByRunID`). */
  AgentHandledByRunID?: string | null;
  /** JSON record of which channel policy rule matched and what decision was taken. */
  RuleEvaluationJSON?: string | null;
}

/** Thread or native Notification item rendered in the unified stream and detail pane. */
/** Lightweight Cross-App Project reference displayed on Inbox threads & left-rail filters. */
export interface InboxProjectLinkModel {
  ProjectID: string;
  ProjectName: string;
  ProjectColor?: string | null;
  ProjectIcon?: string | null;
}

/** Accessible Cross-App Project entry shown in the Unified Inbox left-rail Projects filter. */
export interface InboxProjectFilterModel {
  ID: string;
  Name: string;
  Color?: string | null;
  Icon?: string | null;
}

export interface InboxThreadModel extends InboxRecordSources {
  ID: string;
  /** Cross-App Projects linked to this thread (`MJ: Project Record Links`). */
  Projects?: InboxProjectLinkModel[];
  /** Item discriminator (`'thread'` default; `'notification'` for native MemberJunction Notifications). */
  ItemKind?: 'thread' | 'notification';
  /** True when the item requires action from the user and belongs in the pinned `Needs you` section. */
  NeedsAction?: boolean;
  /** ISO timestamp when a notification's action was completed (moves item out of `Needs you`). */
  ActionCompletedAt?: string | null;
  /** Underlying `MJ: User Notifications.ID` when `ItemKind === 'notification'`. */
  NotificationID?: string | null;
  /** Font Awesome icon class for the notification row avatar (e.g. `fa-solid fa-comment-dots`). */
  NotificationIconClass?: string | null;
  /** Validated hex accent color from `MJ: User Notification Types.Color` (e.g. `#EA580C`). */
  NotificationColor?: string | null;
  /** Source application label shown on notification rows (e.g. `AI`, `Data Explorer`, `Admin`). */
  NotificationSourceAppName?: string | null;
  /** Notification type label (e.g. `Agent Feedback Request`, `Resource Shared`). */
  NotificationTypeName?: string | null;
  /** Normalized notification priority (`'Low' | 'Normal' | 'High'`). */
  NotificationPriority?: 'Low' | 'Normal' | 'High' | null;
  AccountID: string;
  ChannelTypeID: string;
  ChannelDisplayName: string;
  ChannelDriverClass: string;
  ChannelCategory: InboxChannelCategory;
  ChannelShape: 'Mail' | 'Conversation' | 'Ticket';
  SourceChannelKind?: InboxSourceChannelKind | null;
  Subject: string;
  Snippet: string;
  SenderName: string;
  SenderAddress: string;
  /** Optional external provider user ID (e.g. Microsoft Entra / Teams AAD user ID) for primary sender avatar resolution. */
  SenderExternalUserID?: string | null;
  /** Direction of the latest non-draft message driving `Snippet` (`'Inbound' | 'Outbound'`). */
  LastMessageDirection?: 'Inbound' | 'Outbound' | null;
  /** ISO timestamp of the latest inbound non-draft message (used by `BumpOnOwnReply` sorting). */
  LastInboundAt?: string | null;
  /** Display name of the sender of the latest non-draft message driving `Snippet`. */
  LastMessageSenderName?: string | null;
  /** Address/UPN of the sender of the latest non-draft message driving `Snippet`. */
  LastMessageSenderAddress?: string | null;
  /**
   * Authoritative flag indicating whether the latest committed message was authored by the
   * signed-in user (prevents `OrgShared` teammate replies from being labeled `"You: "`).
   */
  LastMessageIsCurrentUser?: boolean | null;
  Participants: InboxParticipantModel[];
  LastActivityAt: string;
  Status: InboxThreadStatus;
  IsRead: boolean;
  UnreadCount?: number;
  IsStarred: boolean;
  NeedsReply: boolean;
  IsExternalAudience: boolean;
  HasSentMessage: boolean;
  /** Total count of non-inline attachments across committed messages in this thread. */
  AttachmentCount?: number;
  MessageCount: number;
  MessagesPerHour: number;
  MentionsCurrentUser: boolean;
  SnoozedUntil?: string | null;
  AudienceHash?: string | null;
  /** Caller-visible authoritative recipient roster bound to {@link AudienceHash} when returned by `Inbox.GetThread`. */
  AudienceRecipients?: InboxParticipantModel[] | null;
  Tags: string[];
  TriagePriority?: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  TriageCategoryName?: string | null;
  TriageSummary?: string | null;
  TriagePromptRunID?: string | null;
  TriageProvenance?: InboxTriageProvenanceModel | null;
  SupportsReactions?: boolean;
  /** Server-authoritative provider capability metadata for this thread (zero hardcoded vendor UI branches). */
  Capabilities?: InboxChannelCapabilitiesModel | null;
  /** Optional provider-supplied chat/channel icon URL (e.g. Teams channel or group icon). */
  ChannelIconUrl?: string | null;
  /** Canonical alias for custom thread/channel/group-chat avatar icon URL when assigned in the source provider. */
  ThreadAvatarUrl?: string | null;
  /** Structured parent Team / Workspace / Space name for `channel-threaded` conversations (e.g. `"Northstar Industrial"`). */
  ContainerName?: string | null;
  /** Structured sub-container / channel / room name without leading `#` (e.g. `"General"`). */
  SubContainerName?: string | null;
  /** Strictly validated `https://` deep-link URL to open this post/channel directly in the source provider. */
  ContainerDeepLinkUrl?: string | null;
  /** Provider-assigned external thread/conversation identifier (`MJ: Inbox Threads.ProviderThreadID`). */
  ProviderThreadID?: string | null;
  /** Strictly validated `https://` deep-link URL to open this thread in the source provider's web client. */
  WebUrl?: string | null;
  /** Structured external IDs surfaced for 2-tier "Open in Native Client" resolution. */
  ExternalOpenMeta?: InboxThreadExternalOpenMeta | null;
  /** Server-authoritative reaction capabilities for this thread's provider and channel type. */
  ReactionCapabilities?: InboxReactionCapabilities;
  PromotionState?: 'None' | 'Private Link' | 'Shared Snapshot';
  EntityLinks: InboxEntityLinkModel[];
  Messages: InboxMessageModel[];
  /** Deterministic `$0` Front Door context (verified sender fact strip, disambiguation, cross-system discrepancies). */
  FrontDoorContext?: InboxFrontDoorContextModel | null;
  /** Latest meeting invite metadata on the thread for compact thread-list scheduling preview. */
  MeetingInvite?: InboxMeetingInviteModel | null;
  IsHydrated?: boolean;
  HydrationError?: string | null;
}

/** Concise 1-line verified fact displayed under the sender header (`$0` deterministic). */
export interface InboxSenderFactItemModel {
  FieldName: string;
  Label: string;
  Value: string;
}

/** Verified 1-line sender fact strip rendered under the sender header (0px when unverified/ambiguous). */
export interface InboxSenderFactStripModel {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  SenderAddress: string | null;
  VerificationState: 'Confirmed' | 'Matched';
  Facts: InboxSenderFactItemModel[];
  SummaryLine: string;
}

/** Candidate record surfaced in the inline "Which <Sender>?" disambiguation picker. */
export interface InboxSenderDisambiguationCandidateModel {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  Subtitle: string | null;
  MatchedEmail: string | null;
  Fields: Record<string, unknown>;
}

/** Inline sender disambiguation prompt when >1 distinct records match a sender. */
export interface InboxSenderDisambiguationModel {
  MessageID: string;
  SenderAddress: string | null;
  SenderName: string | null;
  Prompt: string;
  Reason?: 'ambiguous' | 'shared_role' | 'incomplete';
  Candidates: InboxSenderDisambiguationCandidateModel[];
}

/** Source attribution for one side of a cross-system factual conflict. */
export interface InboxDiscrepancySourceModel {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  FieldName: string;
  Value: string;
}

/** Explicit cross-system discrepancy badge surfaced whenever live-verified sources disagree. */
export interface InboxCrossSystemDiscrepancyModel {
  FieldKey: string;
  Label: string;
  Summary: string;
  Severity: 'Warning' | 'Info';
  Sources: InboxDiscrepancySourceModel[];
}

/** Deterministic `$0` Front Door payload for an open thread (zero LLM brief generation). */
export interface InboxFrontDoorContextModel {
  ThreadID: string;
  SenderFactStrip: InboxSenderFactStripModel | null;
  SenderDisambiguation: InboxSenderDisambiguationModel | null;
  Discrepancies: InboxCrossSystemDiscrepancyModel[];
  EvaluatedAt: string;
}

/** Request payload to confirm a candidate in the inline sender disambiguation picker. */
export interface InboxConfirmSenderCandidateRequest {
  ThreadID: string;
  MessageID?: string;
  EntityID: string;
  RecordID: string;
}

/** Result returned after confirming a sender disambiguation candidate (`State = 'Confirmed'`). */
export interface InboxConfirmSenderCandidateResult {
  Success: boolean;
  LinkID?: string;
  FrontDoorContext?: InboxFrontDoorContextModel | null;
  ErrorMessage?: string;
}

export type InboxUserViewFilterOperator = 'eq' | 'neq' | 'contains' | 'startswith' | 'gt' | 'lt';

export interface InboxUserViewFilterRuleModel {
  Field: string;
  Operator: InboxUserViewFilterOperator;
  Value: string | number | boolean;
}

export interface InboxUserViewFilterSpecModel {
  Logic: 'and' | 'or';
  Filters: InboxUserViewFilterRuleModel[];
}

export interface InboxUserViewSortItemModel {
  Field: string;
  Direction: 'asc' | 'desc';
}

/** Standard or custom `MJ: User Views` record backing the Inbox left-rail Views primitive. */
export interface InboxUserViewModel {
  ID: string;
  Name: string;
  Description: string | null;
  IsStandard: boolean;
  StandardViewKey: InboxViewKey | null;
  IsCustom: boolean;
  IsShared: boolean;
  IsDefault: boolean;
  HasSentOnly: boolean;
  HasAttachmentsOnly?: boolean;
  SmartFilterEnabled: boolean;
  SmartFilterPrompt: string | null;
  FilterStateJSON: string | null;
  WhereClause: string | null;
  SortStateJSON: string | null;
  CanEdit: boolean;
  /** True when view carries a legacy unstructured SQL WhereClause without structured FilterState rules (R2-M5). */
  HasUnstructuredWhereClause?: boolean;
}

/** Request payload for creating/updating a custom `MJ: User Views` record on `MJ: Inbox Threads`. */
export interface InboxSaveUserViewRequest {
  ID?: string;
  Name: string;
  Description?: string;
  FilterSpec?: InboxUserViewFilterSpecModel;
  SmartFilterEnabled?: boolean;
  SmartFilterPrompt?: string;
  SortItems?: InboxUserViewSortItemModel[];
  /** Explicit opt-in required to overwrite a legacy unstructured SQL WhereClause (R2-M5). */
  ReplaceUnstructuredFilter?: boolean;
}

/** Result returned after saving a custom `MJ: User Views` record. */
export interface InboxSaveUserViewResult {
  Success: boolean;
  View?: InboxUserViewModel;
  ErrorMessage?: string;
}

/** Server-supported deterministic Inbox rule condition keys (`InboxRuleConditions`). */
export type InboxRuleConditionField =
  | 'SenderDomain'
  | 'SenderAddressContains'
  | 'SubjectContains'
  | 'ChannelKind'
  | 'IsExternalAudience'
  | 'Direction';

/** Server-supported deterministic Inbox rule action keys (`InboxRuleActions`). */
export type InboxRuleActionType =
  | 'AddTags'
  | 'Archive'
  | 'MarkRead'
  | 'MarkNeedsReply'
  | 'SnoozeMinutes'
  | 'CategoryName'
  | 'Priority'
  | 'Collapse'
  | 'LinkToProjectID';

/** Deterministic T0 Inbox rule (`MJ: Inbox Rules`, zero AI). */
export interface InboxRuleModel {
  ID: string;
  Name: string;
  Scope: 'Org Lock' | 'Org Default' | 'User';
  Priority: number;
  ConditionField: InboxRuleConditionField;
  ConditionValue: string;
  ActionType: InboxRuleActionType;
  ActionValue: string;
  IsActive: boolean;
  /** Original server JSON preserved verbatim so unrepresented keys survive toggle/edits. */
  RawConditionsJSON?: string;
  /** Original server JSON preserved verbatim so unrepresented keys survive toggle/edits. */
  RawActionsJSON?: string;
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
  /** Whether human outbound sends to external recipients require explicit confirmation (default false). */
  RequireExternalSendConfirm?: boolean;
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
  /** Hard org safety ceiling: permits AI triage to apply auto-dispositions (default false). */
  AllowAutoDisposition?: boolean;
  /** Hard org safety ceiling: permits compiled workflow automations (default true). */
  AllowAutoWorkflows?: boolean;
  /** Hard org safety ceiling: permits smart-model final override (default true). */
  AllowSmartModelOverride?: boolean;
  /** Hard org safety ceiling: permits provider-specific write-back actions (default true). */
  AllowProviderWriteback?: boolean;
  /** Optional allowlist of provider action keys (`null` = all non-broadcast actions). */
  AllowedProviderActionKeys?: string[] | null;
  /** Optional allowlist of workflow agent IDs (`null` = any permitted agent). */
  AllowedWorkflowAgentIDs?: string[] | null;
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
  UserPolicyID?: string | null;
}

/** Request payload for server-authoritative audience classification & HMAC AudienceHash preview. */
export interface InboxAudiencePreviewRequest {
  AccountID?: string;
  ThreadID?: string | null;
  /** Optional saved draft message ID so preview preserves explicit additions stored in draft metadata (e.g. MJ Collaboration). */
  DraftMessageID?: string | null;
  MessageKind: 'Original' | 'Reply' | 'Reply All' | 'Forward';
  Recipients: InboxParticipantModel[];
}

/** Response returned by host `OnPreviewAudience` callback (`Inbox.PreviewAudience`). */
export interface InboxAudiencePreviewResult {
  Success: boolean;
  Recipients: InboxParticipantModel[];
  HasExternalRecipient: boolean;
  AudienceHash: string | null;
  ErrorMessage?: string | null;
}

/** Outcome returned by host `OnSaveRule` callback. */
export interface InboxRuleSaveResult {
  Success: boolean;
  RuleID?: string | null;
  ErrorMessage?: string | null;
}

/** Outcome returned by host `OnSaveGovernance` callback. */
export interface InboxGovernanceSaveResult {
  Success: boolean;
  Governance?: InboxEffectiveGovernanceState | null;
  ErrorMessage?: string | null;
}

/** Outcome returned by host `OnDiscardDraft` callback (`Inbox.DiscardDraft`). */
export interface InboxDiscardDraftResult {
  Success: boolean;
  ErrorMessage?: string | null;
}

/** Declarative contribution payload mounted into one of the 3 zero-footprint agent slots. */
export interface InboxSlotContributionModel {
  ExtensionDriverClass: string;
  Slot: InboxUISlotName;
  Title: string;
  /** Originating thread ID when scoped to a thread (`null` = no thread selected; `undefined` = unscoped/static). */
  ThreadID?: string | null;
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
  /** Optional sanitized HTML produced by `@memberjunction/html-editor-core`. */
  BodyHTML?: string | null;
  Attachments: InboxAttachmentModel[];
  /** Server-issued HMAC AudienceHash (never client-computed). */
  ExpectedAudienceHash?: string | null;
  ExternalAcknowledged: boolean;
}

/** Reply / Reply All / Forward submission payload. */
export interface InboxReplySubmission {
  ThreadID: string;
  MessageKind: 'Reply' | 'Reply All' | 'Forward';
  Recipients: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  /** Optional sanitized HTML produced by `@memberjunction/html-editor-core`. */
  BodyHTML?: string | null;
  Attachments?: InboxAttachmentModel[];
  /** Server-issued HMAC AudienceHash (never client-computed). */
  ExpectedAudienceHash?: string | null;
  ExternalAcknowledged: boolean;
}

/** Re-send submission payload for an existing draft or cancelled message via `Inbox.SendDraft`. */
export interface InboxSendDraftSubmission {
  MessageID: string;
  AccountID: string;
  ThreadID?: string | null;
  MessageKind: 'Original' | 'Reply' | 'Reply All' | 'Forward';
  Recipients: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  /** Optional sanitized HTML produced by `@memberjunction/html-editor-core`. */
  BodyHTML?: string | null;
  Attachments: InboxAttachmentModel[];
  /** Server-issued HMAC AudienceHash (never client-computed). */
  ExpectedAudienceHash?: string | null;
  ExternalAcknowledged: boolean;
  /** True when sending an implicit-audience conversation reply draft (Teams, Slack, MJ Collaboration). */
  IsChatReply?: boolean;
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
  /** Non-null ONLY when the viewing principal has live read access to the originating thread. */
  ThreadID: string | null;
  RedactedSnapshotText: string;
  PromotedAt: string | null;
  SinkDriverClass: string | null;
  SinkDisplayName: string | null;
  SinkRecordID: string | null;
  RedactionCount: number;
  PreflightWarnings: string[];
}

/** Result returned by host send/reply handlers. */
export interface InboxSendResultModel {
  Success: boolean;
  ThreadID?: string;
  MessageID?: string;
  OutboxState: InboxOutboxState;
  OutboxSendsAt?: string;
  AudienceHash?: string;
  ApprovalRequestID?: string;
  ErrorMessage?: string;
}

/** Supported typed input field kinds rendered by Inbox's shared generic message action popover. */
export type InboxActionInputFieldType =
  | 'text'
  | 'textarea'
  | 'select'
  | 'checkbox'
  | 'number'
  | 'date';

/** Option item for a `'select'` input field declared on an {@link InboxMessageActionOfferModel}. */
export interface InboxActionInputFieldOptionModel {
  Value: string;
  Label: string;
  Subtitle?: string;
}

/** Declarative input field schema rendered by Inbox's single shared generic action popover. */
export interface InboxActionInputFieldModel {
  Name: string;
  Label: string;
  Type: InboxActionInputFieldType;
  Required?: boolean;
  Placeholder?: string;
  HelpText?: string;
  DefaultValue?: string | number | boolean | null;
  Options?: ReadonlyArray<InboxActionInputFieldOptionModel>;
}

/** Semantic UI grouping for contextual downstream message action offers (Axis 5). */
export type InboxMessageActionGroup = 'Link' | 'Log' | 'Create' | 'Workflow';

/** Eligible contextual action offer returned by `Inbox.ListMessageActions`. */
export interface InboxMessageActionOfferModel {
  OfferID: string;
  ActionKey: string;
  Label: string;
  Subtitle?: string;
  IconClass: string;
  Group: InboxMessageActionGroup;
  Priority: number;
  AppName: string;
  InputFields?: ReadonlyArray<InboxActionInputFieldModel>;
}

/** Confirmed `MJ: Inbox Entity Links` reference created by `Inbox.ExecuteMessageAction`. */
export interface InboxMessageActionCreatedLinkModel {
  LinkID: string;
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName?: string | null;
}

/** Result returned by host `OnListMessageActions` callback (`Inbox.ListMessageActions`). */
export interface InboxListMessageActionsResult {
  Success: boolean;
  ThreadID: string;
  Offers: InboxMessageActionOfferModel[];
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
}

/** Request payload for host `OnExecuteMessageAction` callback (`Inbox.ExecuteMessageAction`). */
export interface InboxExecuteMessageActionRequest {
  ActionKey: string;
  OfferID: string;
  ThreadID: string;
  MessageID?: string | null;
  Inputs?: Record<string, unknown>;
}

/** Result returned by host `OnExecuteMessageAction` callback (`Inbox.ExecuteMessageAction`). */
export interface InboxExecuteMessageActionResult {
  Success: boolean;
  ActionKey: string;
  OfferID: string;
  Message?: string | null;
  ErrorCode?: string | null;
  ErrorMessage?: string | null;
  RefreshConnectedRecords: boolean;
  CreatedLinks: InboxMessageActionCreatedLinkModel[];
  CreatedRecordEntityName?: string | null;
  CreatedRecordID?: string | null;
}

/** Authoritative per-view badge counts (independent of the currently loaded view slice). */
export interface InboxWorkspaceViewCounts {
  Inbox: number;
  /** Authoritative unread open thread count in the Inbox view (drives the Inbox left-rail badge). */
  InboxUnread?: number;
  /** Authoritative open Needs you count across threads and notifications. */
  NeedsYou?: number;
  /** Authoritative total notification count. */
  Notifications?: number;
  /** Authoritative unread notification count (drives Notifications left-rail badge). */
  NotificationsUnread?: number;
  /** Authoritative combined unread count across threads and notifications. */
  Unread?: number;
  NeedsReply: number;
  Starred: number;
  Snoozed: number;
  Archive: number;
  Sent: number;
  Attachments: number;
  /** Authoritative count of items currently in Deleted (Trash) across trash-capable accounts. */
  Trash?: number;
  /** Optional per-custom-view counts keyed by lowercase `MJ: User Views.ID`. */
  CustomViews?: Record<string, number>;
  /**
   * Authoritative per-account unread open thread counts keyed by lowercase `AccountID`,
   * computed across all active personal accounts independently of the active view/page slice.
   */
  AccountUnreadCounts?: Record<string, number>;
}

/** Complete input state passed into `MJInboxWorkspaceController`. */
export interface InboxWorkspaceData {
  Threads: InboxThreadModel[];
  TotalThreadCount?: number;
  /** Authoritative independent per-view counts scoped to the active account/channel filter. */
  ViewCounts?: InboxWorkspaceViewCounts | null;
  /** True while an incremental page load is actively fetching from the server. */
  IsLoadingMoreThreads?: boolean;
  ChannelTypes: InboxChannelTypeModel[];
  Accounts: InboxAccountModel[];
  Rules: InboxRuleModel[];
  Governance: InboxEffectiveGovernanceState;
  PromotionSinks: InboxPromotionSinkModel[];
  PromotionTargets: InboxPromotionTargetModel[];
  RecipientCandidates: InboxRecipientCandidate[];
  TriagePromptOptions: InboxPromptOptionModel[];
  DraftPromptOptions: InboxPromptOptionModel[];
  /** Active Inbox triage categories shown in Settings -> AI & Categories. */
  Categories?: InboxCategoryOptionModel[];
  /** Personal-account plain-English AI Triage Steering persisted in `UserInfoEngine`. */
  TriageSteering?: string | null;
  /** Most recent Coach/Triage plan revision ID available for 1-click rollback (`Inbox/TriagePlanSnapshots`). */
  LastPlanRevisionID?: string | null;
  /** Standard & custom `MJ: User Views` backing the calm Inbox left-rail views primitive. */
  UserViews?: InboxUserViewModel[];
  /** Accessible Cross-App Projects surfaced in the Inbox left-rail filter section. */
  Projects?: ReadonlyArray<InboxProjectFilterModel>;
  SlotContributions: InboxSlotContributionModel[];
  /** Thread ID that `SlotContributions` were loaded for (`null` = global/no thread; `undefined` = unscoped/static). */
  SlotContributionsThreadID?: string | null;
  InitialView?: InboxViewKey;
  InitialUserViewID?: string | null;
  InitialChannelID?: string | null;
  InitialAccountID?: string | null;
  InitialThreadID?: string | null;
  /** When true, native MemberJunction Notifications are enabled so the 3-pane workspace always renders even with 0 external accounts connected. */
  NotificationsEnabled?: boolean;
  /** When true, renders the calm, dismissible "Connect Email & Teams" invitation banner inside the standard 3-pane shell. */
  ShowConnectAccountsBanner?: boolean;
  /** When true, a deep-linked `?notification=<id>` could not be found or is forbidden and the reading pane shows the fail-closed unavailable card. */
  NotificationDeepLinkUnavailable?: boolean;
  IsLoading?: boolean;
  /** True while a stale-while-revalidate refresh is in flight over already-rendered data (never flashes skeletons). */
  IsRefreshing?: boolean;
  /** Thread ID currently fetching full messages over the network (never set for cached hits). */
  LoadingThreadID?: string | null;
  LoadError?: string | null;
}
