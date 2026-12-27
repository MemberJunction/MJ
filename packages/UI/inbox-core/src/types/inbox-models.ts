import type { RecordPreviewData } from '@memberjunction/record-preview-core';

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
  SupportsReactions?: boolean;
  SupportsSourceTags?: boolean;
  SupportsSourceCorrelationMetadata?: boolean;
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
  /** Optional display group label override configured via `SyncPolicyJSON.GroupLabel` / `DisplayName`. */
  GroupLabel?: string | null;
  /** Configured mail folders included in sync (e.g. `['Inbox']` for Outlook Graph). */
  IncludedFolders?: string[];
  /** Whether MJ tags/categories mirror back to the source channel (e.g. Outlook categories). */
  SyncTagsToSource?: boolean;
  /** Whether MJ stamps thread/message correlation IDs onto source message metadata. */
  WriteCorrelationIdToSource?: boolean;
}

/** Result returned by host `OnSyncAccount` callback (`Inbox.SyncAccount`). */
export interface InboxSyncAccountResult {
  Success: boolean;
  AccountID: string;
  SyncedThreads: number;
  SyncedMessages: number;
  ErrorMessage?: string | null;
}

/** Result returned by host `OnGetAttachmentContent` callback (`Inbox.GetAttachmentContent`). */
export interface InboxAttachmentContentResult {
  Success: boolean;
  Name?: string;
  ContentType?: string;
  Base64Content?: string;
  SizeBytes?: number;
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
}

/** Result returned by host `OnUpdateAccountSyncPolicy` callback (`Inbox.UpdateAccountSyncPolicy`). */
export interface InboxUpdateAccountSyncPolicyResult {
  Success: boolean;
  AccountID: string;
  IsActive?: boolean;
  IncludedFolders?: string[];
  SyncTagsToSource?: boolean;
  WriteCorrelationIdToSource?: boolean;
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
  ErrorMessage?: string | null;
}

export type InboxNavMode = 'full' | 'slim' | 'hidden';
export type InboxThreadViewMode = 'classic' | 'timeline';
export type InboxHtmlEmailCanvasMode = 'match-theme' | 'light-paper';

/** Persisted multi-pane layout dimensions and collapse flags (stored via `UserInfoEngine`). */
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
  /** Whether sending to external recipients prompts for explicit confirmation (default false). */
  RequireExternalConfirmation?: boolean;
  /** User-configured Undo Send delay in seconds (`0` = send immediately, default `0`). */
  UndoSendDelaySeconds?: number;
  /** Silent background auto-sync interval in seconds (`0` = Off, default `90`). */
  AutoSyncIntervalSeconds?: number;
}

/** Default Undo Send delay in seconds (0 = send immediately). */
export const DEFAULT_INBOX_UNDO_SEND_DELAY_SECONDS = 0; // immediate send by default; users may opt into a delayed undo queue
/** Maximum configurable Undo Send delay in seconds. */
export const MAX_INBOX_UNDO_SEND_DELAY_SECONDS = 120; // caps outbox hold window to 2 minutes
/** Default silent background auto-sync interval in seconds. */
export const DEFAULT_INBOX_AUTO_SYNC_INTERVAL_SECONDS = 90; // gentle 90s refresh when Inbox is visible without hammering APIs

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
  return {
    NavMode: navMode,
    NavCollapsed: navMode === 'hidden',
    NavWidth: paneWidth(raw?.NavWidth ?? raw?.navWidth, previous?.NavWidth ?? DEFAULT_INBOX_NAV_WIDTH_PX, MIN_INBOX_NAV_WIDTH_PX, MAX_INBOX_NAV_WIDTH_PX),
    ListWidth: paneWidth(raw?.ListWidth ?? raw?.listWidth, previous?.ListWidth ?? DEFAULT_INBOX_LIST_WIDTH_PX, MIN_INBOX_LIST_WIDTH_PX, MAX_INBOX_LIST_WIDTH_PX),
    InspectorWidth: paneWidth(raw?.InspectorWidth ?? raw?.inspectorWidth, previous?.InspectorWidth ?? DEFAULT_INBOX_INSPECTOR_WIDTH_PX, MIN_INBOX_INSPECTOR_WIDTH_PX, MAX_INBOX_INSPECTOR_WIDTH_PX),
    ListCollapsed: typeof list === 'boolean' ? list : previous?.ListCollapsed ?? false,
    InspectorCollapsed: typeof inspector === 'boolean' ? inspector : previous?.InspectorCollapsed ?? false,
    Density: density === 'comfortable' || density === 'compact' ? density : previous?.Density ?? 'comfortable',
    ThreadViewMode: view === 'timeline' || view === 'classic' ? view : previous?.ThreadViewMode ?? 'classic',
    HtmlEmailCanvasMode:
      htmlCanvas === 'light-paper' || htmlCanvas === 'match-theme'
        ? htmlCanvas
        : previous?.HtmlEmailCanvasMode ?? 'match-theme',
    RequireExternalConfirmation:
      typeof reqExt === 'boolean' ? reqExt : previous?.RequireExternalConfirmation ?? false,
    UndoSendDelaySeconds: undoDelay,
    AutoSyncIntervalSeconds: autoSync,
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
  /** Optional summary already verified for the active principal by the host. */
  Preview?: RecordPreviewData;
  MatchedText: string;
  StartOffset?: number | null;
  EndOffset?: number | null;
  State: 'Active' | 'Confirmed' | 'Corrected' | 'Dismissed' | 'Retracted' | 'Proposed';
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

/** Attachment descriptor shown on a message or composer. */
export interface InboxAttachmentModel {
  ID: string;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  IsInline?: boolean;
  ContentBase64?: string;
  /**
   * When an attachment's bytes are stored server-side on an existing draft/cancelled message
   * (`MetadataJSON.outboundAttachments`), holds that draft's `MessageID` so `Inbox.SendDraft`
   * can retain it by ID without requiring client-side base64 bytes.
   */
  StoredOnDraftMessageID?: string | null;
  ScanStatus?: 'Clean' | 'Pending' | 'Blocked' | 'Not Scanned';
}

/** Individual channel source kind for multi-source threads and messages. */
export type InboxSourceChannelKind =
  | 'Email'
  | 'Calendar'
  | 'Slack'
  | 'Teams'
  | 'Collaboration'
  | 'Shared Mailbox'
  | 'Community'
  | 'Portal'
  | 'Ticket'
  | 'Other';

/** Optional host projections in addition to the canonical, principal-bound EntityLinks. */
export interface InboxRecordSources {
  RecordLinks?: readonly InboxEntityLinkModel[];
  EntityReferences?: readonly InboxEntityLinkModel[];
}

/** Individual message inside a thread (`MJ: Inbox Messages`). */
export interface InboxMessageModel extends InboxRecordSources {
  EntityLinks?: readonly InboxEntityLinkModel[];
  ID: string;
  ThreadID: string;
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
  SentOrReceivedAt: string;
  IsExternalAudience: boolean;
  OutboxState?: InboxOutboxState;
  OutboxSendsAt?: string | null;
  OutboxError?: string | null;
  IsDraft?: boolean;
  Attachments?: InboxAttachmentModel[];
  /** Aggregated emoji reactions on this message (e.g. Teams / MJ Collaboration). */
  Reactions?: InboxMessageReactionModel[];
}

/** Thread item rendered in the stream and hydrated in the detail pane (`MJ: Inbox Threads`). */
export interface InboxThreadModel extends InboxRecordSources {
  ID: string;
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
  TriagePriority?: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  TriageCategoryName?: string | null;
  TriageSummary?: string | null;
  TriagePromptRunID?: string | null;
  SupportsReactions?: boolean;
  PromotionState?: 'None' | 'Private Link' | 'Shared Snapshot';
  EntityLinks: InboxEntityLinkModel[];
  Messages: InboxMessageModel[];
  IsHydrated?: boolean;
  HydrationError?: string | null;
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
  | 'Collapse';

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
  Attachments: InboxAttachmentModel[];
  /** Server-issued HMAC AudienceHash (never client-computed). */
  ExpectedAudienceHash?: string | null;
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

/** Complete input state passed into `MJInboxWorkspaceController`. */
export interface InboxWorkspaceData {
  Threads: InboxThreadModel[];
  TotalThreadCount?: number;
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
  SlotContributions: InboxSlotContributionModel[];
  /** Thread ID that `SlotContributions` were loaded for (`null` = global/no thread; `undefined` = unscoped/static). */
  SlotContributionsThreadID?: string | null;
  InitialView?: InboxViewKey;
  InitialChannelID?: string | null;
  InitialThreadID?: string | null;
  IsLoading?: boolean;
  LoadError?: string | null;
}
