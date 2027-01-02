/**
 * Pure L0 domain contracts for Notifications in the Unified Inbox.
 * Zero Angular, React, DOM, or MJ runtime dependencies.
 */

/** Semantic notification priority level aligned with `UserNotification.Priority`. */
export type NotificationPriority = 'Low' | 'Normal' | 'High';

/** Kind discriminator for items in the unified zero-copy Inbox feed. */
export type InboxFeedItemKind = 'thread' | 'notification';

/** Attention bucket grouping inside the unified Inbox feed (Decision A2). */
export type InboxFeedBucket = 'needsYou' | 'fyi';

/** How a notification body should be rendered. */
export type NotificationMessageKind = 'html' | 'markdown' | 'text';

/** Normalized L0 projection of an `MJ: User Notifications` row enriched with type metadata. */
export interface NotificationFeedRecord {
  ID: string;
  UserID: string;
  Title: string | null;
  Message: string | null;
  Unread: boolean;
  ReadAt: string | null;
  CreatedAt: string;
  UpdatedAt: string | null;
  Priority: NotificationPriority;
  EffectivePriority: NotificationPriority;
  NeedsAction: boolean;
  ActionCompletedAt: string | null;
  NotificationTypeID: string | null;
  NotificationTypeName: string | null;
  NotificationTypeIcon: string | null;
  NotificationTypeColor: string | null;
  CardDriverClass: string | null;
  ResourceTypeID: string | null;
  ResourceTypeName: string | null;
  ResourceRecordID: string | null;
  ResourceConfiguration: string | null;
  SourceApplicationID: string | null;
  SourceApplicationName: string | null;
  SourceAgentID: string | null;
  SourceAgentName: string | null;
  SourceConversationDetailID: string | null;
  SourceInboxMessageID: string | null;
}

/** Shared base shape for all items in the unified zero-copy Inbox feed. */
export interface InboxFeedItemBase {
  Kind: InboxFeedItemKind;
  ID: string;
  SortTimestamp: string;
  IsUnread: boolean;
  NeedsAction: boolean;
  Bucket: InboxFeedBucket;
  Priority: NotificationPriority;
  Title: string;
  Snippet: string;
  SourceAppName: string | null;
  IconClass: string | null;
  AccentColor: string | null;
}

/** Notification entry inside the unified Inbox feed. */
export interface InboxNotificationFeedItem extends InboxFeedItemBase {
  Kind: 'notification';
  Notification: NotificationFeedRecord;
  CardDriverClass: string | null;
  ActionCompletedAt: string | null;
}

/** Thread entry inside the unified Inbox feed (payload kept structurally loose at L0). */
export interface InboxThreadFeedItem<TThread = Record<string, unknown>, TSummary = Record<string, unknown>>
  extends InboxFeedItemBase {
  Kind: 'thread';
  Thread: TThread;
  Summary?: TSummary | null;
}

/** Discriminated union of thread and notification items in the unified feed. */
export type InboxFeedItem<TThread = Record<string, unknown>, TSummary = Record<string, unknown>> =
  | InboxThreadFeedItem<TThread, TSummary>
  | InboxNotificationFeedItem;

/** Authoritative unified view counts returned by `Inbox.ListFeed`. */
export interface InboxFeedViewCounts {
  Inbox: number;
  InboxUnread: number;
  NeedsReply: number;
  NeedsYou: number;
  Notifications: number;
  NotificationsUnread: number;
  Unread: number;
  Starred: number;
  Snoozed: number;
  Archive: number;
  Sent: number;
  Attachments: number;
  Trash?: number;
}

/** Resolved/expired status banner shown when deep-linking to an already-handled item. */
export interface NotificationResolvedBanner {
  Status: 'completed' | 'approved' | 'rejected' | 'responded' | 'canceled' | 'expired';
  Label: string;
  ResolvedByName: string | null;
  ResolvedAt: string | null;
  FallbackRoute: string | null;
  FallbackLabel: string | null;
}

/** Declarative navigation intent emitted by notification cards (never calls Router directly). */
export interface NotificationNavigationIntent {
  Kind: 'record' | 'conversation' | 'dashboard' | 'view' | 'query' | 'app' | 'tour' | 'external' | 'inbox';
  EntityName?: string;
  RecordID?: string;
  ConversationID?: string;
  MessageID?: string;
  ThreadID?: string;
  ArtifactID?: string;
  DashboardID?: string;
  ViewID?: string;
  QueryID?: string;
  AppID?: string;
  AppName?: string;
  NavItemName?: string;
  TourKey?: string;
  Url?: string;
  QueryParams?: Record<string, string>;
}

/** Resolved primary jump target displayed in the unified right-pane notification header. */
export interface PrimaryNotificationNavigationTarget {
  Intent: NotificationNavigationIntent;
  Label: string;
  IconClass: string;
}

/** Declarative action button inside a notification card model. */
export interface NotificationCardAction {
  Key: string;
  Label: string;
  IconClass?: string;
  Variant: 'primary' | 'secondary' | 'danger' | 'ghost';
  Disabled?: boolean;
  NavigateIntent?: NotificationNavigationIntent;
}

/** Metadata pill rendered in a notification card header. */
export interface NotificationCardBadge {
  Label: string;
  Tone: 'neutral' | 'info' | 'warning' | 'danger' | 'success';
  IconClass?: string;
}

/** Question field descriptor inside a compact L1 Agent Request form. */
export type AgentRequestQuestionKind =
  | 'text'
  | 'textarea'
  | 'number'
  | 'boolean'
  | 'select'
  | 'multiselect'
  | 'date'
  | 'choice';

export interface AgentRequestQuestionOption {
  Value: string;
  Label: string;
}

export interface AgentRequestFormQuestion {
  ID: string;
  Label: string;
  HelpText?: string;
  Kind: AgentRequestQuestionKind;
  Required: boolean;
  Placeholder?: string;
  DefaultValue?: string | number | boolean | string[] | null;
  Options?: AgentRequestQuestionOption[];
}

/** Pure L0 view-model for rendering an Agent Request inside an inbox card or panel. */
export interface AgentRequestFormModel {
  RequestID: string;
  AgentName: string;
  RequestText: string;
  Status: 'Requested' | 'Approved' | 'Rejected' | 'Responded' | 'Canceled' | 'Expired';
  IsOpen: boolean;
  ExpiresAt: string | null;
  ResponseByName: string | null;
  RespondedAt: string | null;
  ResponseSummary: string | null;
  HasApprovalActions: boolean;
  AllowReassign: boolean;
  Questions: AgentRequestFormQuestion[];
  FallbackConversationID: string | null;
}

/** Framework-agnostic card model rendered by L1 DOM, Angular, React, or React Native hosts. */
export interface NotificationCardModel {
  NotificationID: string;
  DriverKey: string;
  Title: string;
  Subtitle: string | null;
  MessageKind: NotificationMessageKind;
  Body: string;
  Preview: string;
  IconClass: string;
  AccentColor: string | null;
  Priority: NotificationPriority;
  Bucket: InboxFeedBucket;
  IsUnread: boolean;
  ActionCompletedAt: string | null;
  RelativeTime: string;
  Badges: NotificationCardBadge[];
  MetadataRows: Array<{ Label: string; Value: string }>;
  PrimaryAction: NotificationCardAction | null;
  SecondaryActions: NotificationCardAction[];
  ResolvedBanner: NotificationResolvedBanner | null;
  AgentRequestForm?: AgentRequestFormModel | null;
}

/** Result returned by a card driver when executing a user action. */
export interface NotificationActionResult {
  Success: boolean;
  MarkActionCompleted?: boolean;
  MarkRead?: boolean;
  NavigateIntent?: NotificationNavigationIntent | null;
  ToastMessage?: string | null;
  ToastStyle?: 'success' | 'info' | 'warning' | 'error';
  ErrorMessage?: string | null;
}

/** Context passed into L0/L1 notification card drivers. */
export interface NotificationCardContext {
  NowMs?: number;
  ResolvedBanner?: NotificationResolvedBanner | null;
  AgentRequestForm?: AgentRequestFormModel | null;
}
