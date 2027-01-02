/**
 * @memberjunction/ng-inbox-workspace — L3A MJ-bound Unified Inbox workspace and Embedded Record Timeline.
 */

export {
  DEFAULT_INBOX_PAGE_SIZE,
  InboxRemoteDataAdapter,
  MapAccountHealth,
  MapAccountScope,
  MapChannelCategory,
  MapEntityLinkState,
  MapOutboxState,
  MapThreadStatus,
  ParseSlotContributionsJSON,
  RuleModelToServerJson,
  ServerRuleRowToModel,
  type InboxAccountRow,
  type InboxChannelTypeRow,
  type InboxEntityLinkRow,
  type InboxMessageRow,
  type InboxRuleRow,
  type InboxThreadRow,
  type InboxThreadSummaryRow,
  type ReanchoredInboxLinkRow,
  type ServerInboxRuleActions,
  type ServerInboxRuleConditions,
  type SharedSnapshotSummaryRow,
} from './lib/inbox-remote-adapter';
export {
  MJInboxConnectedWorkspaceComponent,
  type InboxWorkspaceNotificationEvent,
} from './lib/mj-inbox-connected-workspace.component';
export {
  MJInboxRecordTimelineComponent,
  TimelineThreadOpenRequestedEventArgs,
} from './lib/mj-inbox-record-timeline.component';
export {
  BuildInboxViewCacheKey,
  INBOX_PREFETCH_PAGE_SIZE,
  InboxEngine,
  type InboxCachedViewSnapshot,
  type InboxPrefetchedPage,
} from './lib/inbox-engine';
export type { InboxDocumentUrlProvider } from './lib/inbox-document-preview';
export {
  MJInboxSchedulingPanelComponent,
  type InboxSchedulingNotificationEvent,
  type InboxSchedulingSubView,
} from './lib/mj-inbox-scheduling-panel.component';
export {
  INBOX_HIDE_CONNECT_BANNER_SETTING_KEY,
  InboxNotificationAdapter,
  type AgentRequestSubmitResult,
  type MarkAllReadResult,
  type OwnedNotificationResult,
  type ParsedInboxFeedResult,
} from './lib/inbox-notification-adapter';
export {
  InboxNotificationDetailRenderer,
  MapNotificationFeedItemToInboxThread,
  type InboxNotificationDetailCallbacks,
  type InboxNotificationDetailRenderInput,
} from './lib/inbox-notification-detail-renderer';
export {
  MJInboxChannelSubscriptionPickerComponent,
} from './lib/mj-inbox-channel-subscription-picker.component';
export {
  BaseInboxProviderDetailRenderer,
  BaseInboxProviderRowRenderer,
  CreateMJInboxProviderRendererRegistry,
  type MJInboxProviderRendererRegistryHandle,
} from './lib/inbox-provider-renderer-registry';
export {
  EnsureMJInboxClientOpenClassFactoryBridge,
  LoadInboxClientOpenDrivers,
  MJBaseInboxClientOpenDriver,
  MJGmailInboxClientOpenDriver,
  MJGoogleChatInboxClientOpenDriver,
  MJOutlookInboxClientOpenDriver,
  MJSlackInboxClientOpenDriver,
  MJTeamsInboxClientOpenDriver,
} from './lib/inbox-client-open-registry';
