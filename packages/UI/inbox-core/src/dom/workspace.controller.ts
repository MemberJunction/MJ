/**
 * L1 Vanilla DOM Controller #8: `MJInboxWorkspaceController`.
 * Single-source-of-truth four-pane Inbox workspace mounted identically by
 * `@memberjunction/inbox-react` (L1R) and `@memberjunction/ng-inbox` (L1A).
 *
 * Enforces:
 * - UI Name = `Inbox` (never "Unified Inbox" in user-facing nav/header chrome)
 * - 0px AI chrome at rest (`TopBannerSlot`, `InlineThreadSlot`, `RightRailSlot` stay empty when 0 contributions)
 * - Persistent child controllers updated incrementally via `.Update(...)` (NEVER wipes unsent drafts or open modals!)
 * - Single shared async action path for both buttons AND keyboard shortcuts (`e`, `u`, `s`), honoring `Before*` veto & failure states
 * - Dedicated load-error UI with Retry distinct from 0-accounts onboarding CTA
 */

import {
  FormatEmptyTrashConfirmationMessage,
  FormatPermanentDeleteConfirmationMessage,
  GetEmptyTrashCapableAccounts,
  GetTrashCapableAccounts,
  HasTrashCapableAccount,
  IsChannelThreadedModel,
  IsChatConversationModel,
  IsReplyModeSupported,
  ResolveThreadCapabilities,
} from '../engines/channel-capabilities.engine.js';
import { GetAgentOwnedAccounts, IsAgentOwnedAccount } from '../engines/agent-inbox-provenance.engine.js';
import type { InboxClientOpenTarget } from '../engines/client-open.engine.js';
import {
  CreateThreadReplyDraft,
  IsChatChannelThread,
  IsUuidIdentifier,
  NormalizeRecipientClassification,
  type InboxComposerDraftState,
} from '../engines/compose-reply.engine.js';
import {
  ComputeSnoozePresetIso,
  NormalizeTrustedImageSenders,
  type InboxSnoozePreset,
} from '../engines/email-html.engine.js';
import { ExtractVisibleTextFromHtml } from '../engines/email-quote.engine.js';
import { ResolveInboxKeyboardCommand } from '../engines/keyboard-shortcuts.engine.js';
import {
  CollectBulkTagStates,
  CreateEmptyMultiSelectState,
  EvaluateBulkActionEligibility,
  FormatBulkActionFeedback,
  PruneMultiSelectState,
  ResolveBulkToggleAction,
  ResolveContextMenuTargetThreads,
  SelectAllVisibleThreads,
  SelectThreadRange,
  SummarizeBulkThreadSelection,
  ToggleThreadMultiSelect,
  type InboxBulkActionExecutionResult,
  type InboxMultiSelectState,
} from '../engines/multi-select.engine.js';
import {
  ApplyThreadMutationToViewCounts,
  ComputeViewCounts,
  CreateInitialStreamState,
  ResolveRailViewBadge,
  GetLatestRealInboxMessage,
  INBOX_VIEW_LABELS,
  PartitionNeedsYouThreads,
  ResolveAdjacentThreadID,
  ResolveThreadAttachmentCount,
  SelectVisibleThreads,
  ThreadMatchesListFilter,
  ThreadMatchesView,
  type InboxStreamFilterState,
  type InboxViewCounts,
} from '../engines/stream-state.engine.js';
import {
  AreLeftRailExpandedStatesEqual,
  CountDistinctSelectedOutlookFolders,
  FormatLeftRailSettingsTooltip,
  GroupLeftRailAccounts,
  INBOX_CUSTOM_VIEW_ICON,
  INBOX_PRIMARY_VIEW_ORDER,
  INBOX_PROJECT_DEFAULT_ICON,
  INBOX_SECONDARY_VIEW_ORDER,
  INBOX_VIEW_ICONS,
  InboxAccountPolicyReconciler,
  IsLeftRailChannelItemSelected,
  IsLeftRailNodeExpanded,
  ToggleLeftRailNode,
  ToggleOutlookIncludedFolders,
  type InboxLeftRailAccountGroup,
  type InboxLeftRailChannelItem,
} from '../engines/left-rail.engine.js';
import {
  AfterAttachToRecordEventArgs,
  AfterBulkThreadActionEventArgs,
  AfterCancelUndoOutboxEventArgs,
  AfterDraftReplyEventArgs,
  AfterGovernanceSaveEventArgs,
  AfterLinkFeedbackEventArgs,
  AfterReplySendEventArgs,
  AfterRuleSaveEventArgs,
  AfterSendMessageEventArgs,
  AfterThreadActionEventArgs,
  AfterThreadSelectEventArgs,
  BeforeAttachToRecordEventArgs,
  BeforeBulkThreadActionEventArgs,
  BeforeCancelUndoOutboxEventArgs,
  BeforeDraftReplyEventArgs,
  BeforeGovernanceSaveEventArgs,
  BeforeLinkFeedbackEventArgs,
  BeforeReplySendEventArgs,
  BeforeRuleSaveEventArgs,
  BeforeSendMessageEventArgs,
  BeforeThreadActionEventArgs,
  BeforeThreadSelectEventArgs,
  InboxMultiSelectChangedEventArgs,
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  RecordOpenRequestedEventArgs,
} from '../events/inbox-events.js';
import { RecordRecentEmoji } from '../engines/emoji-catalog.engine.js';
import {
  DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS,
  DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX,
  DEFAULT_INBOX_SYNC_LOOKBACK_DAYS,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  IsNotificationsChannel,
  IsNotificationsChannelID,
  IsNotificationThread,
  type InboxAccountModel,
  type InboxEmptyTrashRequest,
  type InboxEmptyTrashResult,
  type InboxApplyTriagePlanRequest,
  type InboxApplyTriagePlanResult,
  type InboxAttachmentContentResult,
  type InboxAttachmentModel,
  type InboxNavMode,
  NormalizeInboxLayoutPrefs,
  NormalizeLeftRailExpandedState,
  type InboxAccountFolderModel,
  type InboxAccountFoldersResult,
  type InboxAttachSubmission,
  type InboxConfirmSenderCandidateRequest,
  type InboxConfirmSenderCandidateResult,
  type InboxSaveUserViewRequest,
  type InboxSaveUserViewResult,
  type InboxUserViewModel,
  type InboxAudiencePreviewRequest,
  type InboxAudiencePreviewResult,
  type InboxChannelTypeModel,
  type InboxComposeSubmission,
  type InboxDensity,
  type InboxDiscardDraftResult,
  type InboxDraftRequestModel,
  type InboxDraftResultModel,
  type InboxEffectiveGovernanceState,
  type InboxEntityLinkModel,
  type InboxExecuteMessageActionRequest,
  type InboxExecuteMessageActionResult,
  type InboxExecuteProviderActionRequest,
  type InboxExecuteProviderActionResult,
  type InboxExplainThreadTriageResult,
  type InboxGovernancePolicyModel,
  type InboxGovernanceSaveResult,
  type InboxHovercardModel,
  type InboxListMessageActionsResult,
  type InboxRecordPreviewSaveRequest,
  type InboxRecordPreviewSaveResult,
  type InboxLinkFeedbackKind,
  type InboxMessageActionOfferModel,
  type InboxMessageModel,
  type InboxOutboxTicketModel,
  type InboxParticipantModel,
  type InboxPromotionTargetModel,
  type InboxRecipientCandidate,
  type InboxReplySubmission,
  type InboxRespondToMeetingInviteRequest,
  type InboxRespondToMeetingInviteResult,
  type InboxRollbackTriagePlanResult,
  type InboxRuleModel,
  type InboxRuleSaveResult,
  type InboxSearchResultItem,
  type InboxSendDraftSubmission,
  type InboxSendResultModel,
  type InboxSetThreadTagsRequest,
  type InboxSetThreadTagsResult,
  type InboxSimulateTriagePlanRequest,
  type InboxSimulateTriagePlanResult,
  type InboxSlotContributionModel,
  type InboxSyncAccountResult,
  type InboxThreadActionKind,
  type InboxThreadActionOptions,
  type InboxThreadModel,
  type InboxToastModel,
  type InboxToggleReactionRequest,
  type InboxToggleReactionResult,
  type InboxTriageThreadResult,
  type InboxUpdateAccountSyncPolicyRequest,
  type InboxUpdateAccountSyncPolicyResult,
  type InboxViewKey,
  type InboxWorkspaceData,
  type InboxWorkspaceLayoutPrefs,
} from '../types/inbox-models.js';
import type {
  InboxPersonIdentitySeed,
  InboxPersonProfileModel,
} from '../engines/person-hovercard.engine.js';
import type {
  InboxListDiscoverableChannelsResult,
  InboxUpdateChannelSubscriptionRequest,
  InboxUpdateChannelSubscriptionResult,
} from '../engines/channel-subscription.engine.js';
import { MJInboxAttachModalController } from './attach-modal.controller.js';
import { CanPreviewInboxDocument } from '../engines/attachment-preview.engine.js';
import { CollectInboxRecordLinks } from '../engines/connected-records.engine.js';
import { ApplyInboxMentionFeedback } from '../engines/semantic-mention-feedback.engine.js';
import { MJInboxAttachmentPreviewModalController, type InboxAttachmentPreviewItem } from './attachment-preview-modal.controller.js';
import { MJInboxChannelRegistryController } from './channel-registry.controller.js';
import { MJInboxComposeModalController } from './compose-modal.controller.js';
import { MJInboxComposerController } from './composer.controller.js';
import {
  MJInboxContextMenuController,
  type InboxContextMenuItem,
} from './context-menu.controller.js';
import {
  AttachLazyAvatarPhoto,
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateInboxIconButton,
  CreateVendorChannelIcon,
  ExtractInitials,
  FormatFriendlySidebarChannelName,
  InboxDomListenerBag,
  InboxIdsEqual,
  IsEditableDomTarget,
  ResolveAvatarToneIndex,
  ResolveVendorIconKind,
} from './dom-helpers.js';
import { InboxPaneSplitters } from './pane-splitter.js';
import type {
  RelatedContextConfirmRequest,
  RelatedContextConfirmResult,
  RelatedContextDismissRequest,
  RelatedContextDismissResult,
} from '@memberjunction/record-preview-core';
import {
  InboxRelatedContextBridge,
  type InboxRelatedContextLoadResult,
} from './inbox-related-context.bridge.js';
import type {
  CalendarAttendeeOption,
  CalendarConflictCheckResult,
  CalendarEventDossierModel,
  CalendarEventDraftInput,
  CalendarEventModel,
  CalendarSourceSummary,
  CalendarViewMode,
} from '@memberjunction/calendar-core';
import {
  AddDays,
  BuildCalendarCacheScopeKey,
  CalendarEventStableKey,
  CalendarWindowCache,
  ComputeAdjacentPrefetchWindows,
  ComputeCalendarVisibleWindow,
  ComputeFetchWindowForMode,
  ComputeMyDaySummary,
  DoesEventOverlapWindow,
  FormatCalendarDateKey,
  type CalendarIncompleteSourceModel,
  type CalendarWindowCacheOptions,
} from '@memberjunction/calendar-core';
import { MJInboxCalendarWorkspaceController } from './calendar-workspace.controller.js';
import { MJInboxMyDayRailController } from './calendar-my-day-rail.controller.js';
import { MJInboxRulesController } from './rules.controller.js';
import { MJInboxUserViewsModalController } from './views-advanced-modal.controller.js';
import { InboxMediaPlaybackCoordinator } from '../engines/media-attachment-cache.engine.js';
import {
  DefaultInboxProviderRendererRegistry,
  type InboxProviderRendererRegistry,
} from './provider-renderer-registry.js';
import { MJInboxThreadDetailController } from './thread-detail.controller.js';
import { MJInboxThreadListController } from './thread-list.controller.js';

/** Default toast dismissal lifetime in milliseconds when not tracking an Undo Outbox ticket. */
const DEFAULT_TOAST_TTL_MS = 4500; // gives users calm time to read feedback before auto-clearing

/** Bounded re-hydration attempts after a queued message's Undo window elapses without Undo. */
const OUTBOX_SETTLEMENT_MAX_ATTEMPTS = 6; // covers ~12s of background InboxOutboxDispatcher sweeps without unbounded polling

/** Default delay between post-undo outbox settlement retries in milliseconds. */
const DEFAULT_OUTBOX_SETTLEMENT_RETRY_DELAY_MS = 2_000; // matches InboxOutboxDispatcher 2s sweep cadence

/** Max unread threads triaged in a single 1-click "AI Triage Unread" batch. */
const MAX_BATCH_TRIAGE_UNREAD = 10; // bounds interactive LLM latency and cost per explicit user click

/** Fallback multiplier converting `AutoMarkReadDelaySeconds` to milliseconds. */
const MS_PER_SECOND = 1000; // unit conversion from seconds to milliseconds

/** Interactive controls inside the right reading pane whose activation signals active reading. */
const INTERACTIVE_DETAIL_CLICK_SELECTOR =
  'button, a[href], a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], input, textarea, select, [contenteditable="true"], [contenteditable=""], summary';

/** Editable form controls inside detail/notification panes whose focus signals active reading. */
const INTERACTIVE_DETAIL_FOCUS_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

/** Custom ARIA interactive elements that may activate via Enter/Space without dispatching a native click. */
const CUSTOM_ACTIVATABLE_ROLE_SELECTOR = '[role="button"], [role="link"]';

/** Native interactive elements that already handle Enter/Space via click or focusin. */
const NATIVE_INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, [contenteditable="true"], [contenteditable=""]';

/** Explicit read-state toggles and layout/triage actions excluded from automatic mark-read-on-interaction. */
const SKIP_AUTO_MARK_READ_SELECTOR = [
  '[data-skip-auto-mark-read="true"]',
  '[data-skip-auto-mark-read=""]',
  '.mj-inbox-mark-unread',
  '[data-action="toggle-read"]',
  '[data-action="mark-unread"]',
  '[data-action="mark-read"]',
  '[data-action-key="mark-unread"]',
  '[data-action-key="mark-read"]',
  '[data-testid="inbox-action-read"]',
  '[data-testid="inbox-notif-action-read"]',
].join(', ');

/** Maximum concurrent per-thread calls issued during a cross-provider bulk action. */
const BULK_ACTION_CONCURRENCY = 4; // bounds parallel server/provider mutations to respect API rate limits

/** Host callbacks accepted by {@link MJInboxWorkspaceController}. */
export interface InboxWorkspaceControllerCallbacks {
  OnBeforeThreadSelect?: (args: BeforeThreadSelectEventArgs) => void;
  OnAfterThreadSelect?: (args: AfterThreadSelectEventArgs) => void;
  OnBeforeThreadAction?: (args: BeforeThreadActionEventArgs) => void;
  OnAfterThreadAction?: (args: AfterThreadActionEventArgs) => void;
  OnBeforeBulkThreadAction?: (args: BeforeBulkThreadActionEventArgs) => void;
  OnAfterBulkThreadAction?: (args: AfterBulkThreadActionEventArgs) => void;
  OnMultiSelectChanged?: (args: InboxMultiSelectChangedEventArgs) => void;
  OnThreadAction?: (
    threadID: string,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
  ) => Promise<boolean> | boolean;
  /** Empties Deleted (Trash) across trash-capable connected accounts (respecting optional AccountID / ChannelTypeID filter). */
  OnEmptyTrash?: (request: InboxEmptyTrashRequest) => Promise<InboxEmptyTrashResult>;
  OnBeforeSendMessage?: (args: BeforeSendMessageEventArgs) => void;
  OnAfterSendMessage?: (args: AfterSendMessageEventArgs) => void;
  OnSendMessage?: (payload: InboxComposeSubmission) => Promise<InboxSendResultModel>;
  OnBeforeReplySend?: (args: BeforeReplySendEventArgs) => void;
  OnAfterReplySend?: (args: AfterReplySendEventArgs) => void;
  OnSendReply?: (payload: InboxReplySubmission) => Promise<InboxSendResultModel>;
  /** Re-send an existing persisted draft or cancelled message in place (`Inbox.SendDraft`), preserving stored attachments. */
  OnSendDraft?: (payload: InboxSendDraftSubmission) => Promise<InboxSendResultModel>;
  OnPreviewAudience?: (request: InboxAudiencePreviewRequest) => Promise<InboxAudiencePreviewResult>;
  OnBeforeDraftReply?: (args: BeforeDraftReplyEventArgs) => void;
  OnAfterDraftReply?: (args: AfterDraftReplyEventArgs) => void;
  OnDraftReply?: (request: InboxDraftRequestModel) => Promise<InboxDraftResultModel>;
  OnBeforeCancelUndoOutbox?: (args: BeforeCancelUndoOutboxEventArgs) => void;
  OnAfterCancelUndoOutbox?: (args: AfterCancelUndoOutboxEventArgs) => void;
  OnCancelUndoOutbox?: (messageID: string) => Promise<boolean> | boolean;
  /**
   * Invoked when a queued message's Server Undo Outbox window elapses without an Undo,
   * and retried up to a bounded limit while the message remains in `'Queued'` or `'Sending'`.
   * Hosts should force re-hydration of `ticket.ThreadID` and may return the refreshed message.
   */
  OnOutboxWindowElapsed?: (
    ticket: InboxOutboxTicketModel,
  ) => Promise<InboxMessageModel | null | void> | InboxMessageModel | null | void;
  /** Permanently discard an owner-only draft or cancelled outbound message (`Inbox.DiscardDraft`). */
  OnDiscardDraft?: (
    messageID: string,
  ) => Promise<InboxDiscardDraftResult | boolean> | InboxDiscardDraftResult | boolean;
  OnBeforeAttach?: (args: BeforeAttachToRecordEventArgs) => void;
  OnAfterAttach?: (args: AfterAttachToRecordEventArgs) => void;
  OnAttachToRecord?: (submission: InboxAttachSubmission) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnSearchPromotionTargets?: (query: string) => Promise<InboxPromotionTargetModel[]>;
  OnSearchRecipients?: (
    query: string,
    accountID?: string | null,
  ) => Promise<InboxRecipientCandidate[]>;
  OnOpenSemanticDocumentPreview?: (link: InboxEntityLinkModel, hovercard?: InboxHovercardModel | null) => Promise<boolean> | boolean;
  OnResolveHovercard?: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  OnSaveRecordPreview?: (request: InboxRecordPreviewSaveRequest) => Promise<InboxRecordPreviewSaveResult>;
  OnBeforeLinkFeedback?: (args: BeforeLinkFeedbackEventArgs) => void;
  OnAfterLinkFeedback?: (args: AfterLinkFeedbackEventArgs) => void;
  OnSubmitLinkFeedback?: (linkID: string, feedback: InboxLinkFeedbackKind) => Promise<boolean> | boolean;
  OnBeforeRuleSave?: (args: BeforeRuleSaveEventArgs) => void;
  OnAfterRuleSave?: (args: AfterRuleSaveEventArgs) => void;
  OnSaveRule?: (
    rule: InboxRuleModel,
  ) => Promise<InboxRuleSaveResult | boolean> | InboxRuleSaveResult | boolean;
  OnBeforeGovernanceSave?: (args: BeforeGovernanceSaveEventArgs) => void;
  OnAfterGovernanceSave?: (args: AfterGovernanceSaveEventArgs) => void;
  OnSaveGovernance?: (
    patch: Partial<InboxGovernancePolicyModel>,
  ) => Promise<InboxGovernanceSaveResult | boolean> | InboxGovernanceSaveResult | boolean;
  OnSyncAccount?: (accountID: string) => Promise<InboxSyncAccountResult | void> | void;
  /** Optional batched sync handler invoked when clicking "Sync all active accounts" (refreshes workspace once). */
  OnSyncAllAccounts?: () => Promise<void> | void;
  /** On-demand older history backfill bounded by the account's clamped `SyncLookbackDays` & org `Inbox.MaxSyncLookbackDays`. */
  OnLoadOlderHistory?: (accountID?: string) => Promise<InboxSyncAccountResult | void> | void;
  OnGetAttachmentContent?: (
    messageID: string,
    attachmentID: string,
  ) => Promise<InboxAttachmentContentResult>;
  /** Optional lightweight attachment thumbnail fetcher (`Inbox.GetAttachmentContent` with `Variant: 'thumbnail'`). */
  OnGetAttachmentThumbnail?: (
    messageID: string,
    attachmentID: string,
  ) => Promise<InboxAttachmentContentResult>;
  OnListAccountFolders?: (accountID: string) => Promise<InboxAccountFoldersResult>;
  OnUpdateAccountSyncPolicy?: (
    request: InboxUpdateAccountSyncPolicyRequest,
  ) => Promise<InboxUpdateAccountSyncPolicyResult>;
  OnListDiscoverableChannels?: (accountID: string) => Promise<InboxListDiscoverableChannelsResult>;
  OnUpdateChannelSubscription?: (
    request: InboxUpdateChannelSubscriptionRequest,
  ) => Promise<InboxUpdateChannelSubscriptionResult>;
  OnTriageThread?: (threadID: string) => Promise<InboxTriageThreadResult>;
  OnExplainThreadTriage?: (threadID: string) => Promise<InboxExplainThreadTriageResult>;
  OnExecuteProviderAction?: (
    request: InboxExecuteProviderActionRequest,
  ) => Promise<InboxExecuteProviderActionResult>;
  /** Discover eligible Axis 5 contextual message action offers (`Inbox.ListMessageActions`). */
  OnListMessageActions?: (
    threadID: string,
    messageID?: string | null,
  ) => Promise<InboxListMessageActionsResult>;
  /** Execute an eligible Axis 5 contextual message action offer (`Inbox.ExecuteMessageAction`). */
  OnExecuteMessageAction?: (
    request: InboxExecuteMessageActionRequest,
  ) => Promise<InboxExecuteMessageActionResult>;
  OnSimulateTriagePlan?: (
    request: InboxSimulateTriagePlanRequest,
  ) => Promise<InboxSimulateTriagePlanResult>;
  OnApplyTriagePlan?: (
    request: InboxApplyTriagePlanRequest,
  ) => Promise<InboxApplyTriagePlanResult>;
  OnRollbackTriagePlan?: (revisionID?: string | null) => Promise<InboxRollbackTriagePlanResult>;
  OnSetThreadTags?: (request: InboxSetThreadTagsRequest) => Promise<InboxSetThreadTagsResult>;
  OnToggleMessageReaction?: (request: InboxToggleReactionRequest) => Promise<InboxToggleReactionResult>;
  OnRespondToMeetingInvite?: (
    request: InboxRespondToMeetingInviteRequest,
  ) => Promise<InboxRespondToMeetingInviteResult>;
  OnResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  OnResolvePersonProfile?: (seed: InboxPersonIdentitySeed) => Promise<InboxPersonProfileModel | null>;
  OnSaveTriageSteering?: (steering: string) => Promise<boolean> | boolean;
  OnLayoutChange?: (prefs: InboxWorkspaceLayoutPrefs) => void;
  OnRemoteSearch?: (query: string) => Promise<InboxSearchResultItem[]>;
  OnLoadMoreThreads?: () => Promise<void> | void;
  OnRetryLoad?: () => Promise<void> | void;
  OnRetryHydrateThread?: (threadID: string) => Promise<void> | void;
  OnRegisterDownstreamPlugin?: (
    plugin: InboxChannelTypeModel,
  ) => Promise<{ Success: boolean; Plugin?: InboxChannelTypeModel; ErrorMessage?: string } | void> | void;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
  /** Load Decision-Model Related Context items (`Graph.GetRelatedContext`) for the active thread. */
  OnLoadRelatedContext?: (
    threadID: string,
    options?: { BypassCache?: boolean },
  ) => Promise<InboxRelatedContextLoadResult>;
  /** Confirm a Related Context item (`Graph.ConfirmRelatedContext`) and lock its edge type/weight. */
  OnConfirmRelatedContext?: (
    threadID: string,
    request: RelatedContextConfirmRequest,
  ) => Promise<RelatedContextConfirmResult>;
  /** Dismiss a Related Context suggestion (`Graph.DismissRelatedContext`) so it stays suppressed. */
  OnDismissRelatedContext?: (
    threadID: string,
    request: RelatedContextDismissRequest,
  ) => Promise<RelatedContextDismissResult>;
  OnOpenConnectedAccountsRequested?: (args: OpenConnectedAccountsRequestedEventArgs) => void;
  /** Launch the shared L2 Connect Account OAuth dialog directly inside Unified Inbox. */
  OnConnectAccountRequested?: () => void;
  /** Launch the targeted OAuth reconnect flow for a specific account & optional missing scopes. */
  OnReconnectAccountRequested?: (account: InboxAccountModel, missingScopes?: readonly string[]) => void;
  /** Dismiss the zero-accounts Connect Email & Teams invitation banner (persisted via UserInfoEngine). */
  OnDismissConnectBanner?: () => void;
  /** Launch the Guided Tour Spotlight pointing to Connect Account inside Unified Inbox. */
  OnStartConnectTourRequested?: () => void;
  /** Render the active Notification Card plugin (L1 MJNotificationCardController or Angular override) inside the standard right reading pane. */
  OnRenderNotificationDetail?: (container: HTMLElement, thread: InboxThreadModel | null) => void;
  /** Mark all unread notifications read from the Notifications stream header. */
  OnMarkAllNotificationsRead?: () => void;
  /** Mark a single notification action completed (`ActionCompletedAt = now`). */
  OnNotificationMarkDone?: (notificationId: string) => void;
  /** Clear a missing/forbidden `?notification=<id>` deep link from the reading pane. */
  OnClearNotificationDeepLink?: () => void;
  /** Confirm a candidate in the inline sender disambiguation picker ("Which Maya Chen?"). */
  OnConfirmSenderCandidate?: (
    request: InboxConfirmSenderCandidateRequest,
  ) => Promise<InboxConfirmSenderCandidateResult>;
  /** Activate a standard or custom `MJ: User Views` view while keeping calm native thread rendering. */
  OnSelectUserView?: (view: InboxUserViewModel | null) => Promise<void> | void;
  /** Create or update a custom `MJ: User Views` record (`Entity = 'MJ: Inbox Threads'`). */
  OnSaveUserView?: (request: InboxSaveUserViewRequest) => Promise<InboxSaveUserViewResult>;
  /** Delete a user-owned custom `MJ: User Views` record. */
  OnDeleteUserView?: (userViewID: string) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnViewStateChanged?: (args: InboxViewStateChangedEventArgs) => void;
  /** Load user's accessible calendar sources and capabilities. */
  OnLoadCalendarSources?: () => Promise<{ Sources: CalendarSourceSummary[]; AllowProviderWriteback?: boolean }>;
  /** Load user's calendar events across a bounded ISO time window. */
  OnLoadCalendarEvents?: (
    windowStartIso: string,
    windowEndIso: string,
  ) => Promise<{
    Success?: boolean;
    ErrorMessage?: string;
    Events: CalendarEventModel[];
    Sources?: CalendarSourceSummary[];
    IncompleteSources?: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
  }>;
  /** Load read-only Meeting Prep Dossier for one event. */
  OnLoadCalendarDossier?: (event: CalendarEventModel) => Promise<CalendarEventDossierModel | null>;
  /** Create a new calendar event. */
  OnCreateCalendarEvent?: (
    draft: CalendarEventDraftInput,
  ) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  /** Update an existing calendar event. */
  OnUpdateCalendarEvent?: (
    draft: CalendarEventDraftInput,
  ) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  /** Cancel an existing calendar event. */
  OnCancelCalendarEvent?: (event: CalendarEventModel) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  /** Submit RSVP for a calendar event. */
  OnRespondToCalendarEvent?: (
    event: CalendarEventModel,
    response: 'Accept' | 'TentativelyAccept' | 'Decline',
  ) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  /** Launch record attachment flow for an existing calendar event. */
  OnAttachCalendarEventToRecord?: (event: CalendarEventModel) => void;
  /** Live invite conflict check for a message card. */
  OnCheckInviteConflicts?: (
    messageID: string,
  ) => Promise<{ Result?: CalendarConflictCheckResult; CheckedSourceCount: number } | null>;
  /** Smart attendee autocomplete for the Create / Edit Event modal. */
  OnSearchCalendarAttendees?: (query: string) => Promise<CalendarAttendeeOption[]>;
  /** Optional hook to switch into a host-managed Scheduling view from the topbar workspace pill. */
  OnOpenScheduling?: () => void;
  /**
   * Optional integrated 3-tab Scheduling mode callback invoked when the user clicks
   * Scheduling (active=true) or exits Scheduling directly to Inbox/Calendar (active=false, targetMode).
   */
  OnSchedulingActiveChange?: (active: boolean, targetMode?: 'inbox' | 'calendar') => void;
  /** Opens the Cross-App Link-to-Project modal for an Inbox thread. */
  OnLinkThreadToProject?: (thread: InboxThreadModel) => void;
  /** Opens a Cross-App Project when clicked from a thread pill. */
  OnOpenProject?: (projectID: string) => void;
  /** Optional override invoked when the user clicks "Open in <Provider>" (native app or browser). */
  OnOpenInClient?: (
    target: InboxClientOpenTarget,
    url: string,
    mode: 'native' | 'web',
  ) => Promise<void> | void;
}

/** Configuration passed into {@link MJInboxWorkspaceController}. */
export interface InboxWorkspaceControllerOptions {
  Data: InboxWorkspaceData;
  Callbacks?: InboxWorkspaceControllerCallbacks;
  CurrentUserAddress?: string | null;
  /** Optional authenticated user ID used to isolate instance-scoped client caches per user. */
  CurrentUserID?: string | null;
  EnableGlobalShortcuts?: boolean;
  /** Initial pane widths and collapsed states (persisted by L3/L4 host via `UserInfoEngine`). */
  LayoutPrefs?: Partial<InboxWorkspaceLayoutPrefs> | null;
  /** Optional retry interval (ms) between post-undo outbox settlement checks (defaults to 2000ms). */
  OutboxSettlementRetryDelayMs?: number;
  /** Optional settle delay (ms) before `'on-open'` auto-mark-read fires (defaults to 0ms for immediate MarkRead on explicit open). */
  AutoMarkReadDelayMs?: number;
  /** Optional initial calendar sources (for fixture/hydrated hosts). */
  CalendarSources?: CalendarSourceSummary[];
  /** Optional initial calendar events (for fixture/hydrated hosts). */
  CalendarEvents?: CalendarEventModel[];
  /** Optional clock override for deterministic calendar/My Day rendering and tests. */
  CalendarNow?: Date;
  /** Optional TTL / LRU / clock configuration for the instance-scoped {@link CalendarWindowCache}. */
  CalendarCacheOptions?: CalendarWindowCacheOptions;
  /** Whether to display the Scheduling tab inside the unified 3-tab topbar workspace switcher. */
  ShowSchedulingTab?: boolean;
  /** Whether the host-managed Scheduling view is currently active under the unified topbar. */
  SchedulingActive?: boolean;
  /** When true, Scheduling entry/exit clicks defer state mutations until the host confirms via `UpdateSchedulingActive`. */
  ControlledScheduling?: boolean;
  /** Optional per-provider row & detail preview renderer override registry (defaults to {@link DefaultInboxProviderRendererRegistry}). */
  ProviderRendererRegistry?: InboxProviderRendererRegistry | null;
}

const SLIM_FLYOUT_CLOSE_DELAY_MS = 250; // 250ms hover-close grace so pointer traversal from slim-rail icon to flyout popover does not dismiss it

/** Complete L1 Vanilla DOM Inbox Workspace controller. */
export class MJInboxWorkspaceController {
  private container: HTMLElement | null = null;
  private data: InboxWorkspaceData;
  private callbacks: InboxWorkspaceControllerCallbacks;
  private currentUserAddress: string | null;
  private currentUserID: string | null;
  private enableGlobalShortcuts: boolean;
  private readonly outboxSettlementRetryDelayMs: number;
  private explicitAutoMarkReadDelayMsOverride: number | null;
  private isDestroyed = false;
  private streamState: InboxStreamFilterState;
  private pendingSelectedThreadID: string | null = null;
  private pendingScrollToThreadID: string | null = null;
  private scrollToSelectedSeq = 0;
  private lastEmittedStateKey = '';
  private toasts: InboxToastModel[] = [];
  private activeOutboxTicket: InboxOutboxTicketModel | null = null;
  private layoutPrefs: InboxWorkspaceLayoutPrefs;
  private isBatchTriagingUnread = false;
  private batchTriageProgressLabel: string | null = null;
  private isSyncingAccounts = false;
  private isLoadingOlderHistory = false;
  private isComposerExpanded = false;
  private composerCustomHeightPx: number | null = null;
  private isAttachmentPreviewExpandedWidth = false;
  private inspectorWasOpenBeforePreview = false;
  private lastTopbarFingerprint: string | null = null;
  private lastTopbarRightFingerprint: string | null = null;
  private lastLeftRailFingerprint: string | null = null;
  private lastCollapsedListStripFingerprint: string | null = null;
  private lastConnectBannerFingerprint: string | null = null;
  private needsYouCollapsed = false;
  private messageActionOffers: InboxMessageActionOfferModel[] = [];
  private messageActionThreadKey: string | null = null;
  private messageActionLinksSignature = '';
  private isLoadingMessageActions = false;
  private executingMessageActionOfferID: string | null = null;
  private messageActionRequestSeq = 0;
  private providerRendererRegistry: InboxProviderRendererRegistry | null = null;

  private readonly topbarListeners = new InboxDomListenerBag();
  private readonly topbarRightListeners = new InboxDomListenerBag();
  private topbarEl: HTMLElement | null = null;
  private topbarNavRestoreEl: HTMLElement | null = null;
  private topbarInboxModeBtn: HTMLButtonElement | null = null;
  private topbarInboxCountEl: HTMLElement | null = null;
  private topbarCalendarModeBtn: HTMLButtonElement | null = null;
  private topbarSchedulingModeBtn: HTMLButtonElement | null = null;
  private topbarSettingsBtn: HTMLButtonElement | null = null;
  private isSettingsMenuOpen = false;
  private topbarRightEl: HTMLElement | null = null;
  private topbarStructuralKey: string | null = null;
  private syncAllBtnEl: HTMLButtonElement | null = null;
  private syncAllIconEl: HTMLElement | null = null;
  private railSettingsBtn: HTMLButtonElement | null = null;
  private isRailSettingsMenuOpen = false;
  private readonly inlineFoldersByAccountId = new Map<string, InboxAccountFolderModel[]>();
  private readonly inlineFoldersLoadingIds = new Set<string>();
  private readonly inlineFoldersSavingIds = new Set<string>();
  private readonly inlineFoldersErrorByAccountId = new Map<string, string>();
  private readonly inlineFolderLoadSeqByAccountId = new Map<string, number>();
  private readonly inlineFolderPolicyRevByAccountId = new Map<string, number>();
  private readonly inlineFolderPolicyWritesInFlight = new Map<string, number>();
  private readonly accountPolicyReconciler = new InboxAccountPolicyReconciler();
  private pendingLeftRailFocusRestore: {
    TestId: string;
    FallbackTestId?: string;
    AccountKey?: string;
  } | null = null;
  private showSchedulingTab: boolean | undefined = undefined;
  private schedulingActive = false;
  private controlledScheduling = false;
  private pendingControlledExitTarget: 'inbox' | 'calendar' | null = null;
  private readonly railListeners = new InboxDomListenerBag();
  private readonly listStripListeners = new InboxDomListenerBag();
  private readonly splitters = new InboxPaneSplitters(
    () => this.layoutPrefs,
    patch => {
      this.layoutPrefs = NormalizeInboxLayoutPrefs(patch, this.layoutPrefs);
      this.applyLayoutStyles();
    },
    () => this.emitLayoutChange(),
  );
  private readonly slotListeners = new InboxDomListenerBag();
  private readonly stateListeners = new InboxDomListenerBag();
  private readonly readerInteractionListeners = new InboxDomListenerBag();
  private readonly connectBannerListeners = new InboxDomListenerBag();
  private readonly mediaPlaybackCoordinator = new InboxMediaPlaybackCoordinator();
  private readonly globalListeners = new InboxDomListenerBag();
  private readonly toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly outboxWindowTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly outboxTicketsByMessageId = new Map<string, InboxOutboxTicketModel>();
  private readonly optimisticQueuedThreadsById = new Map<string, InboxThreadModel>();
  private readonly settlementInitiatedOutboxIds = new Set<string>();
  private slimFlyoutCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private autoMarkReadTimer: ReturnType<typeof setTimeout> | null = null;
  private autoMarkReadPendingThreadId: string | null = null;
  private readonly manuallyMarkedUnreadThreadIds = new Set<string>();
  private readonly autoMarkReadInFlight = new Map<string, Promise<void>>();
  private isEmptyingTrash = false;
  private emptyTrashConfirmBackdropEl: HTMLElement | null = null;
  private readonly emptyTrashConfirmListeners = new InboxDomListenerBag();
  private readonly pendingInteractionMarkReadThreadIds = new Set<string>();
  private readonly outboxSettlementTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingOutboxSettlements = new Map<
    string,
    { Ticket: InboxOutboxTicketModel; Attempts: number }
  >();
  private readonly notifiedOutboxFailureIds = new Set<string>();
  private readonly readActionSeqByThread = new Map<string, number>();
  /** Keeps a thread that was just auto-marked read pinned in the UnreadOnly stream until the user navigates away. */
  private pinnedReadThreadIDInUnreadView: string | null = null;
  private readonly cancellingOutboxIds = new Set<string>();
  private revocationEpoch = 0;
  private readonly pendingUndoDraftsByMessageId = new Map<string, InboxComposerDraftState>();
  private readonly restoredUndoneMessageIds = new Set<string>();
  private latestQueuedDraft: { Source: 'reply' | 'compose'; Draft: InboxComposerDraftState } | null = null;
  private multiSelectState: InboxMultiSelectState = CreateEmptyMultiSelectState();
  private multiSelectRevision = 0;
  private isBulkContextMenuOpen = false;
  private bulkContextMenuFingerprint: string | null = null;
  private bulkContextMenuTargetIds: string[] = [];
  private isBulkActionPending = false;
  private bulkOpGeneration = 0;

  // Persistent child L1 controllers (created once on Mount, updated via .Update())
  private threadListCtrl: MJInboxThreadListController | null = null;
  private threadDetailCtrl: MJInboxThreadDetailController | null = null;
  private composerCtrl: MJInboxComposerController | null = null;
  private composeModalCtrl: MJInboxComposeModalController | null = null;
  private channelRegistryCtrl: MJInboxChannelRegistryController | null = null;
  private attachModalCtrl: MJInboxAttachModalController | null = null;
  private attachmentPreviewModalCtrl: MJInboxAttachmentPreviewModalController | null = null;
  private rulesCtrl: MJInboxRulesController | null = null;
  private viewsModalCtrl: MJInboxUserViewsModalController | null = null;
  private contextMenuCtrl: MJInboxContextMenuController | null = null;

  // Persistent DOM region references
  private rootEl: HTMLElement | null = null;
  private topbarHostEl: HTMLElement | null = null;
  private topBannerSlotEl: HTMLElement | null = null;
  private connectBannerHostEl: HTMLElement | null = null;
  private errorStateHostEl: HTMLElement | null = null;
  private onboardingHostEl: HTMLElement | null = null;
  private workspaceEl: HTMLElement | null = null;
  private leftRailHostEl: HTMLElement | null = null;
  private navSplitterEl: HTMLElement | null = null;
  private listHostEl: HTMLElement | null = null;
  private listCollapsedStripHostEl: HTMLElement | null = null;
  private listSplitterEl: HTMLElement | null = null;
  private readerPaneEl: HTMLElement | null = null;
  private detailHostEl: HTMLElement | null = null;
  private notificationDetailHostEl: HTMLElement | null = null;
  private composerDockEl: HTMLElement | null = null;
  private previewSplitterEl: HTMLElement | null = null;
  private previewPaneHostEl: HTMLElement | null = null;
  private inspectorSplitterEl: HTMLElement | null = null;
  private inspectorPaneEl: HTMLElement | null = null;
  private inlineThreadSlotEl: HTMLElement | null = null;
  private rightRailSlotEl: HTMLElement | null = null;
  private relatedContextSlotEl: HTMLElement | null = null;
  private calendarHostEl: HTMLElement | null = null;
  private calendarWorkspaceCtrl: MJInboxCalendarWorkspaceController | null = null;
  private myDayRailHostEl: HTMLElement | null = null;
  private myDayRailCtrl: MJInboxMyDayRailController | null = null;
  private calendarSources: CalendarSourceSummary[] = [];
  private calendarEvents: CalendarEventModel[] = [];
  private myDayEvents: CalendarEventModel[] = [];
  private calendarWindowRequestGen = 0;
  private calendarSessionEpoch = 0;
  private hasAuthoritativeCalendarSources = false;
  private calendarLoaderAtLastScrub: InboxWorkspaceControllerCallbacks['OnLoadCalendarEvents'] | undefined = undefined;
  private hasPendingLoaderSwapAfterScrub = false;
  private pendingCalendarWindow: { StartIso: string; EndIso: string } | null = null;
  private activeCalendarWindow: {
    StartIso: string;
    EndIso: string;
    AnchorDateKey: string;
    Mode: CalendarViewMode;
  } | null = null;
  private readonly calendarWindowCache: CalendarWindowCache;
  private calendarDataVersion = 0;
  private calendarIncompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> = [];
  private calendarIsLoading = false;
  private calendarLoadedOnce = false;
  private loadedCalendarWindowKey: string | null = null;
  private calendarNow?: Date;
  private lastNonCalendarView: InboxViewKey = 'inbox';
  private lastNonCalendarThreadID: string | null = null;
  private lastNonCalendarUserViewID: string | null = null;
  private lastNonCalendarUserViewIsCustom = false;
  private explicitDeepLinkThreadID: string | null = null;
  private hasUserChangedView = false;
  private relatedContextBridge: InboxRelatedContextBridge | null = null;
  private toastRegionEl: HTMLElement | null = null;

  constructor(options: InboxWorkspaceControllerOptions) {
    this.data = this.cloneData(options.Data);
    this.callbacks = options.Callbacks ?? {};
    this.currentUserAddress = options.CurrentUserAddress ?? null;
    this.currentUserID = options.CurrentUserID ?? null;
    this.calendarWindowCache = new CalendarWindowCache(options.CalendarCacheOptions);
    this.enableGlobalShortcuts = options.EnableGlobalShortcuts ?? true;
    this.layoutPrefs = NormalizeInboxLayoutPrefs(options.LayoutPrefs);
    this.outboxSettlementRetryDelayMs =
      typeof options.OutboxSettlementRetryDelayMs === 'number' &&
      options.OutboxSettlementRetryDelayMs >= 0
        ? options.OutboxSettlementRetryDelayMs
        : DEFAULT_OUTBOX_SETTLEMENT_RETRY_DELAY_MS;
    this.calendarSources = this.applyHiddenCalendarSourcePrefs(options.CalendarSources ?? []);
    this.hasAuthoritativeCalendarSources = this.calendarSources.length > 0;
    this.calendarEvents = [...(options.CalendarEvents ?? [])];
    this.myDayEvents = [...this.calendarEvents];
    if (options.CalendarNow) this.calendarNow = options.CalendarNow;
    this.calendarLoadedOnce = this.calendarSources.length > 0 || this.calendarEvents.length > 0;
    this.showSchedulingTab = options.ShowSchedulingTab;
    this.schedulingActive =
      options.ShowSchedulingTab === false ? false : Boolean(options.SchedulingActive);
    this.controlledScheduling = Boolean(options.ControlledScheduling);
    this.providerRendererRegistry = options.ProviderRendererRegistry ?? null;
    this.explicitAutoMarkReadDelayMsOverride =
      typeof options.AutoMarkReadDelayMs === 'number' &&
      options.AutoMarkReadDelayMs >= 0
        ? options.AutoMarkReadDelayMs
        : null;
    const rawInitialView = options.Data.InitialView ?? 'inbox';
    const rawInitialChannel = options.Data.InitialChannelID ?? null;
    const normalizedInitial = this.normalizeNotificationNavTarget(rawInitialView, rawInitialChannel);
    const initialView = normalizedInitial.View;
    const matchedInitialUserView =
      initialView !== 'calendar' && options.Data.InitialUserViewID
        ? (options.Data.UserViews ?? []).find((v) => InboxIdsEqual(v.ID, options.Data.InitialUserViewID))
        : undefined;
    const initialThreadId = initialView === 'calendar' ? null : (options.Data.InitialThreadID ?? null);
    this.streamState = CreateInitialStreamState({
      Density: this.layoutPrefs.Density,
      UnreadOnly: Boolean(this.layoutPrefs.UnreadOnly),
      HasAttachmentsOnly:
        initialView === 'attachments' ? false : Boolean(this.layoutPrefs.HasAttachmentsOnly),
      ActiveView: initialView,
      ActiveUserViewID: matchedInitialUserView?.ID ?? null,
      ActiveUserViewIsCustom: Boolean(matchedInitialUserView?.IsCustom),
      ChannelTypeID: normalizedInitial.ChannelTypeID,
      AccountID: options.Data.InitialAccountID ?? null,
      SelectedThreadID: initialThreadId,
      BusyChatCollapseThreshold:
        options.Data.Governance.EffectivePolicy.BusyChatCollapseThreshold,
    });
    if (initialThreadId) {
      this.explicitDeepLinkThreadID = initialThreadId;
      this.pendingScrollToThreadID = initialThreadId;
      const foundInitial = this.data.Threads.find((t) => InboxIdsEqual(t.ID, initialThreadId));
      if (foundInitial) {
        this.streamState = this.relaxStreamFiltersForDeepLinkedThread(this.streamState, foundInitial);
      } else {
        this.pendingSelectedThreadID = initialThreadId;
      }
    }
    this.clearHiddenChannelFilterIfNeeded();
    this.ensureValidSelection();
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    this.bindGlobalShortcuts();
    this.buildShellOnce();
    this.syncView(false);
  }

  public UpdateData(nextData: InboxWorkspaceData): void {
    const wasLoading = Boolean(this.data.IsLoading);
    const prevKey = `${this.streamState.ActiveView}|${this.streamState.ChannelTypeID ?? ''}|${this.streamState.SelectedThreadID ?? ''}|${Boolean(this.streamState.HasAttachmentsOnly)}`;
    const prevAccountSig = this.data.Accounts.map((a) => a.ID.trim().toLowerCase()).sort().join(',');
    const nextAccountSig = nextData.Accounts.map((a) => a.ID.trim().toLowerCase()).sort().join(',');
    const prevActiveAccountSig = this.data.Accounts
      .filter((a) => a.IsActive)
      .map((a) => a.ID.trim().toLowerCase())
      .sort()
      .join(',');
    const nextActiveAccountSig = nextData.Accounts
      .filter((a) => a.IsActive)
      .map((a) => a.ID.trim().toLowerCase())
      .sort()
      .join(',');
    if (this.isBulkActionPending && (prevAccountSig !== nextAccountSig || nextData.Threads.length === 0)) {
      this.bulkOpGeneration++;
      this.isBulkActionPending = false;
    }
    const prevFoldersByAcct = new Map<string, string>();
    for (const prevAcct of this.data.Accounts) {
      prevFoldersByAcct.set(
        prevAcct.ID.trim().toLowerCase(),
        JSON.stringify(prevAcct.IncludedFolders ?? []),
      );
    }
    for (const nextAcct of nextData.Accounts) {
      const acctKey = nextAcct.ID.trim().toLowerCase();
      const prevSig = prevFoldersByAcct.get(acctKey);
      const nextSig = JSON.stringify(nextAcct.IncludedFolders ?? []);
      if (prevSig !== undefined && prevSig !== nextSig) {
        this.inlineFolderPolicyRevByAccountId.set(
          acctKey,
          (this.inlineFolderPolicyRevByAccountId.get(acctKey) ?? 0) + 1,
        );
      }
    }
    this.data = this.cloneData(nextData);
    if (prevActiveAccountSig !== nextActiveAccountSig) {
      this.scrubCalendarSessionState({
        ClearRenderedState: prevActiveAccountSig !== '',
        ResetLoadedFlag: true,
        ReloadIfVisible: false,
      });
    }
    this.reconcileOptimisticQueuedThreadsIntoData();

    let nextState: InboxStreamFilterState = {
      ...this.streamState,
      BusyChatCollapseThreshold:
        nextData.Governance.EffectivePolicy.BusyChatCollapseThreshold,
    };

    if (wasLoading && !nextData.IsLoading) {
      if (nextData.InitialView && !this.hasUserChangedView) {
        const normalized = this.normalizeNotificationNavTarget(
          nextData.InitialView,
          nextData.InitialChannelID !== undefined ? nextData.InitialChannelID : nextState.ChannelTypeID,
        );
        nextState = {
          ...nextState,
          ActiveView: normalized.View,
          ChannelTypeID: normalized.ChannelTypeID,
          HasAttachmentsOnly:
            normalized.View === 'attachments' ? false : Boolean(nextState.HasAttachmentsOnly),
        };
      }
      if (nextData.InitialUserViewID !== undefined && !this.hasUserChangedView) {
        const matchedView =
          nextState.ActiveView !== 'calendar' && nextData.InitialUserViewID
            ? (nextData.UserViews ?? []).find((v) => InboxIdsEqual(v.ID, nextData.InitialUserViewID))
            : undefined;
        nextState = {
          ...nextState,
          ActiveUserViewID: matchedView?.ID ?? null,
          ActiveUserViewIsCustom: Boolean(matchedView?.IsCustom),
        };
      }
      if (nextData.InitialChannelID !== undefined && !this.hasUserChangedView) {
        nextState = {
          ...nextState,
          ChannelTypeID: IsNotificationsChannelID(nextData.InitialChannelID)
            ? INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID
            : nextData.InitialChannelID,
        };
      }
      if (nextData.InitialAccountID !== undefined && !this.hasUserChangedView) {
        nextState = { ...nextState, AccountID: nextData.InitialAccountID };
      }
      if (
        nextState.ActiveView !== 'calendar' &&
        nextData.InitialThreadID !== undefined &&
        nextData.InitialThreadID !== null
      ) {
        this.explicitDeepLinkThreadID = nextData.InitialThreadID;
        nextState = { ...nextState, SelectedThreadID: nextData.InitialThreadID };
        this.pendingScrollToThreadID = nextData.InitialThreadID;
        const foundInitial = this.data.Threads.find((t) =>
          InboxIdsEqual(t.ID, nextData.InitialThreadID),
        );
        if (!foundInitial) {
          this.pendingSelectedThreadID = nextData.InitialThreadID;
        } else {
          nextState = this.relaxStreamFiltersForDeepLinkedThread(nextState, foundInitial);
        }
      }
    }

    this.streamState = nextState;
    this.clearHiddenChannelFilterIfNeeded();

    if (this.pendingSelectedThreadID && this.streamState.ActiveView !== 'calendar') {
      const pending = this.data.Threads.find((t) =>
        InboxIdsEqual(t.ID, this.pendingSelectedThreadID),
      );
      if (pending) {
        this.pendingSelectedThreadID = null;
        this.pendingScrollToThreadID = pending.ID;
        const viewForPending = ThreadMatchesView(pending, this.streamState.ActiveView)
          ? this.streamState.ActiveView
          : this.resolveViewForThread(pending);
        const channelMatches =
          !this.streamState.ChannelTypeID ||
          InboxIdsEqual(pending.ChannelTypeID, this.streamState.ChannelTypeID);
        const pendingAccount = this.data.Accounts.find((a) => InboxIdsEqual(a.ID, pending.AccountID));
        const nextPendingAccountId = IsAgentOwnedAccount(pendingAccount)
          ? pending.AccountID
          : this.streamState.AccountID && !InboxIdsEqual(this.streamState.AccountID, pending.AccountID)
            ? null
            : this.streamState.AccountID;
        this.streamState = this.relaxStreamFiltersForDeepLinkedThread(
          {
            ...this.streamState,
            ActiveView: viewForPending,
            ChannelTypeID:
              channelMatches && !IsAgentOwnedAccount(pendingAccount)
                ? this.streamState.ChannelTypeID
                : null,
            AccountID: nextPendingAccountId,
            SelectedThreadID: pending.ID,
          },
          pending,
        );
        if (
          !this.schedulingActive &&
          this.streamState.ActiveView !== 'calendar' &&
          (this.layoutPrefs.AutoMarkReadMode ?? 'on-open') === 'on-open' &&
          !pending.IsRead
        ) {
          this.scheduleAutoMarkReadOnOpen(pending.ID);
        }
      }
    } else {
      this.ensureValidSelection();
    }

    const nextKey = `${this.streamState.ActiveView}|${this.streamState.ChannelTypeID ?? ''}|${this.streamState.SelectedThreadID ?? ''}|${Boolean(this.streamState.HasAttachmentsOnly)}`;
    if (this.isBulkContextMenuOpen) {
      const liveMenuTargets = this.resolveLiveTargetsByIds(this.bulkContextMenuTargetIds);
      const nextMenuFp =
        liveMenuTargets.length > 0 ? this.computeBulkContextMenuFingerprint(liveMenuTargets) : null;
      if (prevKey !== nextKey || nextMenuFp !== this.bulkContextMenuFingerprint) {
        this.multiSelectRevision++;
        this.contextMenuCtrl?.Close(false);
      }
    }
    this.reconcilePendingOutboxSettlementsFromData();
    if (this.autoMarkReadPendingThreadId) {
      const pendingThread = this.data.Threads.find((t) =>
        InboxIdsEqual(t.ID, this.autoMarkReadPendingThreadId),
      );
      if (!pendingThread || pendingThread.IsRead) {
        this.clearAutoMarkReadTimer();
      }
    }
    this.syncView(prevKey !== nextKey);
  }

  /** Update the optional per-provider row & detail preview renderer override registry. */
  public UpdateProviderRendererRegistry(
    registry: InboxProviderRendererRegistry | null | undefined,
  ): void {
    this.providerRendererRegistry = registry ?? null;
    if (this.container) {
      this.syncView(false);
    }
  }

  public UpdateCallbacks(nextCallbacks: InboxWorkspaceControllerCallbacks): void {
    const prevCanTag = Boolean(this.callbacks.OnSetThreadTags);
    const bulkHandlersChanged =
      nextCallbacks.OnThreadAction !== this.callbacks.OnThreadAction ||
      nextCallbacks.OnSetThreadTags !== this.callbacks.OnSetThreadTags;
    const loaderSwappedAfterScrub =
      this.hasPendingLoaderSwapAfterScrub &&
      nextCallbacks.OnLoadCalendarEvents !== this.calendarLoaderAtLastScrub;
    this.callbacks = nextCallbacks;
    if (loaderSwappedAfterScrub) {
      this.hasPendingLoaderSwapAfterScrub = false;
      this.calendarLoaderAtLastScrub = undefined;
      this.scrubCalendarSessionState({
        ClearRenderedState: true,
        ResetLoadedFlag: true,
        ReloadIfVisible: true,
        TrackLoaderForSwap: false,
      });
    }
    if (bulkHandlersChanged) {
      this.bulkOpGeneration++;
      this.isBulkActionPending = false;
    }
    if (this.isBulkContextMenuOpen && Boolean(nextCallbacks.OnSetThreadTags) !== prevCanTag) {
      this.multiSelectRevision++;
      this.contextMenuCtrl?.Close(false);
    }
    this.relatedContextBridge?.UpdateCallbacks({
      OnLoadRelatedContext: this.callbacks.OnLoadRelatedContext,
      OnSubmitMentionFeedback: this.callbacks.OnSubmitLinkFeedback
        ? (linkID, feedback) => this.threadDetailCtrl?.SubmitLinkFeedback(linkID, feedback) ?? Promise.resolve(false)
        : undefined,
      OnConfirmRelatedContext: this.callbacks.OnConfirmRelatedContext,
      OnDismissRelatedContext: this.callbacks.OnDismissRelatedContext,
      OnResolveHovercard: this.callbacks.OnResolveHovercard,
      OnRecordOpenRequested: this.callbacks.OnRecordOpenRequested,
    });
    this.syncView(false);
  }

  public UpdateCurrentUserAddress(address: string | null): void {
    const prevAddr = (this.currentUserAddress ?? '').trim().toLowerCase();
    const nextAddr = (address ?? '').trim().toLowerCase();
    this.currentUserAddress = address;
    if (prevAddr !== nextAddr) {
      this.bulkOpGeneration++;
      this.isBulkActionPending = false;
      if (this.isBulkContextMenuOpen) {
        this.multiSelectRevision++;
        this.contextMenuCtrl?.Close(false);
      }
      // Only scrub calendar session state when email is the active user scope key (no authenticated CurrentUserID).
      if (!this.currentUserID) {
        this.scrubCalendarSessionState({
          ClearRenderedState: true,
          ResetLoadedFlag: true,
          ReloadIfVisible: true,
        });
      }
    }
    this.composerCtrl?.Update({ CurrentUserAddress: address });
    this.threadDetailCtrl?.Update({ CurrentUserAddress: address });
  }

  public UpdateCurrentUserID(userId: string | null): void {
    const prevId = (this.currentUserID ?? '').trim().toLowerCase();
    const nextId = (userId ?? '').trim().toLowerCase();
    this.currentUserID = userId;
    if (prevId !== nextId) {
      this.clearInlineFolderState();
      this.scrubCalendarSessionState({
        ClearRenderedState: true,
        ResetLoadedFlag: true,
        ReloadIfVisible: true,
      });
    }
    this.threadDetailCtrl?.Update({ CurrentUserID: userId });
  }

  /** Clear all in-memory calendar window cache entries and invalidate in-flight calendar loads cleanly. */
  public InvalidateCalendarCache(): void {
    this.scrubCalendarSessionState({
      ClearRenderedState: false,
      ResetLoadedFlag: true,
      ReloadIfVisible: false,
    });
  }

  /** Force a fresh foreground fetch for the active calendar window, clearing stale scope cache and re-prefetching adjacent windows. */
  public async RefreshCalendar(options?: { BypassStaleWhileRevalidate?: boolean }): Promise<void> {
    if (this.isDestroyed || !this.callbacks.OnLoadCalendarEvents) return;
    const active = this.resolveActiveCalendarWindow();
    await this.loadCalendarWindow(active.StartIso, active.EndIso, {
      ForceRefresh: true,
      BypassStaleWhileRevalidate: options?.BypassStaleWhileRevalidate,
      AnchorDateKey: active.AnchorDateKey,
      Mode: active.Mode,
    });
  }

  /** Apply persisted or updated multi-pane layout dimensions & collapsed states without firing `OnLayoutChange`. */
  public UpdateLayoutPrefs(prefs: Partial<InboxWorkspaceLayoutPrefs> | null | undefined): void {
    if (!prefs) return;
    const previous = this.layoutPrefs;
    const next = NormalizeInboxLayoutPrefs(prefs, previous);
    this.layoutPrefs = next;
    let needsFullSync = false;
    if (next.Density !== previous.Density) {
      this.streamState = { ...this.streamState, Density: next.Density };
      this.threadListCtrl?.Update({ Density: next.Density });
    }
    const nextUnreadOnly = Boolean(next.UnreadOnly);
    const nextHasAttachmentsOnly =
      this.streamState.ActiveView === 'attachments' ? false : Boolean(next.HasAttachmentsOnly);
    if (
      nextUnreadOnly !== Boolean(previous.UnreadOnly) ||
      Boolean(next.HasAttachmentsOnly) !== Boolean(previous.HasAttachmentsOnly)
    ) {
      if (
        nextUnreadOnly !== this.streamState.UnreadOnly ||
        nextHasAttachmentsOnly !== Boolean(this.streamState.HasAttachmentsOnly)
      ) {
        this.pinnedReadThreadIDInUnreadView = null;
        let updatedStream: InboxStreamFilterState = {
          ...this.streamState,
          UnreadOnly: nextUnreadOnly,
          HasAttachmentsOnly: nextHasAttachmentsOnly,
        };
        if (this.explicitDeepLinkThreadID && updatedStream.ActiveView !== 'calendar') {
          const deepThread = this.data.Threads.find((t) =>
            InboxIdsEqual(t.ID, this.explicitDeepLinkThreadID),
          );
          if (deepThread) {
            updatedStream = this.relaxStreamFiltersForDeepLinkedThread(
              { ...updatedStream, SelectedThreadID: deepThread.ID },
              deepThread,
            );
          }
        }
        this.streamState = updatedStream;
        this.ensureValidSelection();
        needsFullSync = true;
      }
    }
    if (
      next.ThreadViewMode !== previous.ThreadViewMode ||
      next.InspectorCollapsed !== previous.InspectorCollapsed ||
      next.HtmlEmailCanvasMode !== previous.HtmlEmailCanvasMode ||
      !areStringListsEqual(next.TrustedImageSenders, previous.TrustedImageSenders) ||
      !areStringListsEqual(next.RecentReactionEmojis, previous.RecentReactionEmojis)
    ) {
      this.threadDetailCtrl?.Update({
        ThreadViewMode: next.ThreadViewMode,
        InspectorCollapsed: next.InspectorCollapsed,
        HtmlEmailCanvasMode: next.HtmlEmailCanvasMode ?? 'match-theme',
        TrustedImageSenders: next.TrustedImageSenders ?? [],
        RecentReactionEmojis: next.RecentReactionEmojis ?? [],
      });
    }
    if (
      next.AutoMarkReadMode !== previous.AutoMarkReadMode ||
      next.AutoMarkReadDelaySeconds !== previous.AutoMarkReadDelaySeconds
    ) {
      if (next.AutoMarkReadDelaySeconds !== previous.AutoMarkReadDelaySeconds) {
        this.explicitAutoMarkReadDelayMsOverride = null;
      }
      if (next.AutoMarkReadMode !== 'on-open') {
        this.clearAutoMarkReadTimer();
      } else if (this.streamState.SelectedThreadID && this.autoMarkReadPendingThreadId) {
        this.scheduleAutoMarkReadOnOpen(this.streamState.SelectedThreadID);
      } else if (next.AutoMarkReadMode !== previous.AutoMarkReadMode && this.streamState.SelectedThreadID) {
        this.scheduleAutoMarkReadOnOpen(this.streamState.SelectedThreadID);
      }
    }
    if (
      next.RequireExternalConfirmation !== previous.RequireExternalConfirmation ||
      next.UndoSendDelaySeconds !== previous.UndoSendDelaySeconds ||
      next.DefaultEmailReplyMode !== previous.DefaultEmailReplyMode ||
      next.AlwaysShowEmailComposer !== previous.AlwaysShowEmailComposer
    ) {
      const requireExternal = this.resolveRequireExternalConfirmation();
      const undoDelay = next.UndoSendDelaySeconds ?? 0;
      this.composerCtrl?.Update({
        RequireExternalConfirmation: requireExternal,
        UndoSendDelaySeconds: undoDelay,
        DefaultEmailReplyMode: next.DefaultEmailReplyMode ?? 'reply',
        AlwaysShowEmailComposer: Boolean(next.AlwaysShowEmailComposer),
      });
      this.composeModalCtrl?.Update({
        RequireExternalConfirmation: requireExternal,
        UndoSendDelaySeconds: undoDelay,
      });
    }
    if (next.ShowMyDayRail !== previous.ShowMyDayRail) {
      if (next.ShowMyDayRail) {
        void this.ensureCalendarDataLoaded();
      }
      needsFullSync = true;
    }
    if (
      next.CalendarViewMode !== previous.CalendarViewMode ||
      !areStringListsEqual(next.HiddenCalendarSourceIDs, previous.HiddenCalendarSourceIDs)
    ) {
      const prevHidden = new Set(
        (previous.HiddenCalendarSourceIDs ?? []).map((id) => id.trim().toLowerCase()),
      );
      const nextHidden = new Set(
        (next.HiddenCalendarSourceIDs ?? []).map((id) => id.trim().toLowerCase()),
      );
      this.calendarSources = this.calendarSources.map((source) => {
        const key = source.SourceID.trim().toLowerCase();
        if (nextHidden.has(key)) return { ...source, Visible: false };
        if (prevHidden.has(key)) return { ...source, Visible: true };
        return source;
      });
      this.syncCalendarControllers();
    }
    if (next.BumpOnOwnReply !== previous.BumpOnOwnReply) {
      needsFullSync = true;
    }
    this.rulesCtrl?.Update({ LayoutPrefs: next });
    if (this.container && this.rootEl) {
      const doc = this.container.ownerDocument;
      if (needsFullSync) {
        this.syncView(false);
      } else {
        if (next.NavMode !== previous.NavMode) {
          this.renderTopbar(doc);
          this.renderLeftRail(doc);
        } else if (!AreLeftRailExpandedStatesEqual(next.LeftRailExpanded, previous.LeftRailExpanded)) {
          this.renderLeftRail(doc);
        }
        if (next.ListCollapsed !== previous.ListCollapsed) this.renderCollapsedListStrip(doc);
        this.applyLayoutStyles();
      }
    }
  }

  /** Return a snapshot of the current pane widths and collapse states. */
  /** Push updated calendar sources and events into the Calendar workspace & My Day split rail. */
  public UpdateCalendarData(
    sources: CalendarSourceSummary[],
    events: CalendarEventModel[],
    incompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> = [],
  ): void {
    // Authoritative external update invalidates any older in-flight window load and clears stale cached windows (M7).
    const nextIds = new Set(sources.map((s) => s.SourceID.trim().toLowerCase()));
    const removedAnySource = this.calendarSources.some((prev) => !nextIds.has(prev.SourceID.trim().toLowerCase()));
    if (removedAnySource || sources.length === 0) {
      this.calendarSessionEpoch++;
      if (sources.length === 0) {
        this.calendarWorkspaceCtrl?.CloseEventModal();
      }
    }
    this.calendarWindowCache.Clear();
    this.calendarWindowRequestGen++;
    this.pendingCalendarWindow = null;
    this.calendarSources = this.applyHiddenCalendarSourcePrefs(sources);
    this.hasAuthoritativeCalendarSources = true;
    this.calendarEvents = [...events];
    this.myDayEvents = [...events];
    this.calendarDataVersion++;
    this.calendarIncompleteSources = [...incompleteSources];
    this.calendarIsLoading = false;
    this.calendarLoadedOnce = true;
    this.syncCalendarControllers();
    if (this.container) {
      this.lastTopbarFingerprint = null;
      this.lastTopbarRightFingerprint = null;
      this.renderTopbar(this.container.ownerDocument);
    }
  }

  /** Toggle the collapsible My Day / Today's Agenda split rail beside Inbox threads. */
  public ToggleMyDayRail(): void {
    const next = !this.layoutPrefs.ShowMyDayRail;
    this.changeLayout({ ShowMyDayRail: next });
    if (next) {
      void this.ensureCalendarDataLoaded();
    }
    this.syncView(false);
  }

  /** Synchronize whether the host-managed Scheduling panel is active under the unified topbar. */
  public UpdateSchedulingActive(active: boolean): void {
    const next = this.showSchedulingTab === false ? false : Boolean(active);
    if (this.schedulingActive === next) {
      // Do NOT clear pendingControlledExitTarget when a controlled sync tick replays active=true
      // before an asynchronous host acceptance transitions SchedulingActive to false (Astra R4-M1).
      return;
    }
    this.schedulingActive = next;
    if (next) {
      this.pendingControlledExitTarget = null;
      this.clearAutoMarkReadTimer();
      this.syncView(false);
      if (this.controlledScheduling) {
        this.callbacks.OnOpenScheduling?.();
      }
      return;
    }
    const deferredTarget = this.pendingControlledExitTarget;
    this.pendingControlledExitTarget = null;
    if (deferredTarget === 'calendar') {
      this.applyCalendarViewTransition(true);
      return;
    }
    if (deferredTarget === 'inbox') {
      this.applyInboxViewTransition(true);
      return;
    }
    if (this.streamState.ActiveView === 'calendar') {
      void this.ensureCalendarDataLoaded();
    }
    this.syncView(false);
  }

  /** Synchronize whether Scheduling transitions are strictly host-controlled. */
  public UpdateControlledScheduling(controlled: boolean): void {
    this.controlledScheduling = Boolean(controlled);
    if (!this.controlledScheduling) {
      this.pendingControlledExitTarget = null;
    }
  }

  /** Synchronize whether the Scheduling segment is shown in the topbar workspace switcher. */
  public UpdateShowSchedulingTab(show: boolean | undefined): void {
    if (this.showSchedulingTab === show) return;
    this.showSchedulingTab = show;
    if (show === false && this.schedulingActive) {
      this.schedulingActive = false;
      this.pendingControlledExitTarget = null;
    }
    this.syncView(false);
  }

  /** Return whether the unified workspace switcher currently has Scheduling active. */
  public GetSchedulingActive(): boolean {
    return this.schedulingActive;
  }

  public GetLayoutPrefs(): InboxWorkspaceLayoutPrefs {
    return { ...this.layoutPrefs };
  }

  /** Return true while the user is actively dragging any vertical pane splitter. */
  public IsDraggingSplitter(): boolean {
    return this.splitters.IsDragging();
  }

  /** Programmatically synchronize view / channel / account / thread selection (used by L4A query-param round-trip). */
  public ApplyNavigationState(state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    AccountID?: string | null;
    SelectedThreadID?: string | null;
    PreserveUserView?: boolean;
  }): void {
    const rawNextView = state.View ?? this.streamState.ActiveView;
    const rawNextChannel =
      state.ChannelTypeID !== undefined ? state.ChannelTypeID : this.streamState.ChannelTypeID;
    const normalizedNav = this.normalizeNotificationNavTarget(rawNextView, rawNextChannel);
    const nextView = normalizedNav.View;
    const nextChannel = normalizedNav.ChannelTypeID;
    const nextAccount =
      state.AccountID !== undefined ? state.AccountID : this.streamState.AccountID;

    // Clear stale declined controlled exit intent whenever explicit navigation supersedes it (Astra R5-M3).
    if (this.pendingControlledExitTarget !== null && state.View !== undefined) {
      const matchesPending =
        (this.pendingControlledExitTarget === 'calendar' && nextView === 'calendar') ||
        (this.pendingControlledExitTarget === 'inbox' && nextView === 'inbox');
      if (!matchesPending) {
        this.pendingControlledExitTarget = null;
      }
    }

    if (nextView === 'calendar') {
      if (this.streamState.ActiveView !== 'calendar') {
        this.lastNonCalendarView = this.streamState.ActiveView;
        this.lastNonCalendarThreadID = this.streamState.SelectedThreadID;
        this.lastNonCalendarUserViewID = this.streamState.ActiveUserViewID ?? null;
        this.lastNonCalendarUserViewIsCustom = Boolean(this.streamState.ActiveUserViewIsCustom);
      }
      this.pendingSelectedThreadID = null;
      this.pendingScrollToThreadID = null;
      this.explicitDeepLinkThreadID = null;
      this.streamState = {
        ...this.streamState,
        ActiveView: 'calendar',
        ActiveUserViewID: null,
        ActiveUserViewIsCustom: false,
        ChannelTypeID: nextChannel,
        SelectedThreadID: null,
      };
      this.syncView(true);
      return;
    }

    const viewChanged = state.View !== undefined && state.View !== this.streamState.ActiveView;
    const channelChanged =
      state.ChannelTypeID !== undefined &&
      !InboxIdsEqual(state.ChannelTypeID, this.streamState.ChannelTypeID);
    const requestedThreadOutsideCustomView = Boolean(
      !state.PreserveUserView &&
        state.SelectedThreadID &&
        this.streamState.ActiveUserViewID &&
        !this.data.Threads.some((t) => InboxIdsEqual(t.ID, state.SelectedThreadID)),
    );
    const releaseCustomView = viewChanged || channelChanged || requestedThreadOutsideCustomView;
    const nextThread =
      state.SelectedThreadID !== undefined
        ? state.SelectedThreadID
        : this.streamState.SelectedThreadID;

    const clearCustomView = state.AccountID !== undefined && state.AccountID !== null;
    const isNotifChannel =
      IsNotificationsChannelID(nextChannel) &&
      (state.ChannelTypeID !== undefined || !clearCustomView);
    const targetAccount = nextAccount
      ? (this.data.Accounts.find((a) => InboxIdsEqual(a.ID, nextAccount)) ?? null)
      : null;
    const isCompatibleAccountChannelPair = Boolean(
      targetAccount &&
        !IsAgentOwnedAccount(targetAccount) &&
        nextChannel &&
        !IsNotificationsChannelID(nextChannel) &&
        InboxIdsEqual(targetAccount.ChannelTypeID, nextChannel),
    );
    const shouldClearStaleAccountForChannelChange = Boolean(
      state.ChannelTypeID !== undefined &&
        state.AccountID === undefined &&
        nextAccount &&
        (!nextChannel || (targetAccount && !InboxIdsEqual(targetAccount.ChannelTypeID, nextChannel))),
    );
    this.streamState = {
      ...this.streamState,
      ActiveView: nextView,
      ...(releaseCustomView || clearCustomView || isNotifChannel
        ? {
            ActiveUserViewID: null,
            ActiveUserViewIsCustom: false,
            ...(viewChanged || isNotifChannel ? { HasAttachmentsOnly: false } : {}),
          }
        : {}),
      ChannelTypeID:
        clearCustomView && !isNotifChannel && !isCompatibleAccountChannelPair ? null : nextChannel,
      AccountID: isNotifChannel || shouldClearStaleAccountForChannelChange ? null : nextAccount,
      SelectedThreadID: nextThread,
    };
    this.clearHiddenChannelFilterIfNeeded();

    if (state.SelectedThreadID === undefined || state.SelectedThreadID === null) {
      this.pendingSelectedThreadID = null;
      this.pendingScrollToThreadID = null;
      if (state.SelectedThreadID === null || viewChanged) {
        this.explicitDeepLinkThreadID = null;
      }
      this.ensureValidSelection();
    } else {
      this.explicitDeepLinkThreadID = state.SelectedThreadID;
      this.pendingScrollToThreadID = state.SelectedThreadID;
      const requested = this.data.Threads.find((t) => InboxIdsEqual(t.ID, state.SelectedThreadID));
      if (requested) {
        this.pendingSelectedThreadID = null;
        const channelMatches =
          !this.streamState.ChannelTypeID ||
          InboxIdsEqual(requested.ChannelTypeID, this.streamState.ChannelTypeID);
        const requestedAccount = this.data.Accounts.find((a) => InboxIdsEqual(a.ID, requested.AccountID));
        const nextAccountId =
          IsAgentOwnedAccount(requestedAccount)
            ? requested.AccountID
            : this.streamState.AccountID && !InboxIdsEqual(this.streamState.AccountID, requested.AccountID)
              ? null
              : this.streamState.AccountID;
        this.streamState = this.relaxStreamFiltersForDeepLinkedThread(
          {
            ...this.streamState,
            ActiveView: ThreadMatchesView(requested, this.streamState.ActiveView)
              ? this.streamState.ActiveView
              : this.resolveViewForThread(requested),
            ChannelTypeID:
              channelMatches && !IsAgentOwnedAccount(requestedAccount)
                ? this.streamState.ChannelTypeID
                : null,
            AccountID: nextAccountId,
            SelectedThreadID: requested.ID,
          },
          requested,
        );
      } else {
        this.pendingSelectedThreadID = state.SelectedThreadID;
      }
    }

    this.syncView(true);
  }

  public GetStreamState(): InboxStreamFilterState {
    return { ...this.streamState };
  }

  /** Return the currently multi-selected thread IDs in display order. */
  public GetMultiSelectedThreadIDs(): ReadonlyArray<string> {
    return [...this.multiSelectState.SelectedIDs];
  }

  /** Clear all multi-selected threads and close any bulk popovers. */
  public ClearMultiSelection(): void {
    if (this.multiSelectState.SelectedIDs.length === 0) return;
    this.setMultiSelectState(CreateEmptyMultiSelectState());
    this.threadListCtrl?.CloseBulkPopover();
    this.syncView(false);
  }

  private setMultiSelectState(next: InboxMultiSelectState): void {
    const prevIds = this.multiSelectState.SelectedIDs;
    const changed = !areStringListsEqual(prevIds, next.SelectedIDs);
    this.multiSelectState = next;
    if (changed) {
      this.multiSelectRevision++;
      if (this.isBulkContextMenuOpen) {
        this.contextMenuCtrl?.Close(false);
      }
      this.callbacks.OnMultiSelectChanged?.(
        new InboxMultiSelectChangedEventArgs([...next.SelectedIDs]),
      );
    }
  }

  private resolveLiveTargetsByIds(ids: ReadonlyArray<string>): InboxThreadModel[] {
    if (ids.length === 0) return [];
    const visible = this.selectVisibleThreadsForStream(this.getActiveAccountThreads());
    const wantedKeys = new Set(ids.map((id) => id.trim().toLowerCase()));
    return visible.filter((t) => wantedKeys.has(t.ID.trim().toLowerCase()));
  }

  private computeBulkContextMenuFingerprint(targets: ReadonlyArray<InboxThreadModel>): string {
    const channelTypes = this.data.ChannelTypes;
    return JSON.stringify([
      Boolean(this.callbacks.OnSetThreadTags),
      this.collectAvailableWorkspaceTags().join('|'),
      targets.map((t) => {
        const caps = ResolveThreadCapabilities(t, channelTypes);
        return [
          t.ID.trim().toLowerCase(),
          t.IsRead ? 1 : 0,
          t.IsStarred ? 1 : 0,
          t.Status,
          (t.Tags ?? []).join(','),
          caps.SupportsArchive ? 1 : 0,
          caps.SupportsDelete ? 1 : 0,
          caps.SupportsTrash ? 1 : 0,
          caps.SupportsRestoreFromTrash ? 1 : 0,
          caps.SupportsSnooze ? 1 : 0,
          caps.SupportsStar ? 1 : 0,
          caps.SupportsTags ? 1 : 0,
        ];
      }),
    ]);
  }

  private resolveLiveBulkContextTargets(
    capturedRevision: number,
    capturedIds: ReadonlyArray<string>,
    capturedMenuFingerprint: string,
  ): InboxThreadModel[] | null {
    if (this.isDestroyed || this.multiSelectRevision !== capturedRevision) {
      return null;
    }
    const resolved = this.resolveLiveTargetsByIds(capturedIds);
    if (resolved.length === 0) return null;
    if (this.computeBulkContextMenuFingerprint(resolved) !== capturedMenuFingerprint) {
      return null;
    }
    return resolved;
  }

  private getSelectedVisibleThreads(visibleThreads?: ReadonlyArray<InboxThreadModel>): InboxThreadModel[] {
    if (this.multiSelectState.SelectedIDs.length === 0) return [];
    const list = visibleThreads ?? this.selectVisibleThreadsForStream(this.getActiveAccountThreads());
    const idKeys = new Set(this.multiSelectState.SelectedIDs.map((id) => id.trim().toLowerCase()));
    return list.filter((t) => idKeys.has(t.ID.trim().toLowerCase()));
  }

  public OpenComposeModal(prefill?: { To?: InboxParticipantModel[] }): boolean {
    return this.composeModalCtrl?.Open(prefill) ?? false;
  }

  /** Cancel an active queued Server Undo Outbox message by ID (same path as inline `[Undo]` button). */
  public async CancelQueuedMessage(messageID: string): Promise<void> {
    await this.handleCancelQueuedMessageById(messageID);
  }

  public OpenSearchModal(): void {
    this.rulesCtrl?.Open('search');
  }

  public OpenSettings(tab: 'display' | 'ai' | 'rules' | 'governance' = 'display'): void {
    this.rulesCtrl?.Open(tab);
  }

  public OpenGovernanceSettings(): void {
    this.rulesCtrl?.Open('governance');
  }

  public OpenRulesModal(): void {
    this.rulesCtrl?.Open('rules');
  }

  public OpenChannelRegistry(): void {
    this.channelRegistryCtrl?.Open('active');
  }

  /** Open the Advanced custom `MJ: User Views` manager modal. */
  public OpenAdvancedViewsModal(viewToEdit?: InboxUserViewModel | null): void {
    this.viewsModalCtrl?.Open(viewToEdit ?? null);
  }

  /** Invalidate cached right-rail record previews (e.g. on refresh or `SpaceGrantRevoked`). */
  public InvalidatePreviewCache(recordKey?: string): void {
    this.revocationEpoch++;
    if (!recordKey) {
      this.scrubCalendarSessionState({
        ClearRenderedState: true,
        ResetLoadedFlag: true,
        ReloadIfVisible: false,
      });
    }
    if (this.semanticPreviewOpen) this.CloseAttachmentPreview();
    this.threadDetailCtrl?.InvalidatePreviewCache(recordKey);
    this.relatedContextBridge?.Invalidate(recordKey);
  }

  private semanticPreviewOpen = false;

  /** Hosts must reauthorize the target before supplying preview bytes. */
  public OpenDocumentInPreviewPane(item: InboxAttachmentPreviewItem): boolean {
    if (!this.attachmentPreviewModalCtrl || this.isDestroyed || !item.ContentBase64) return false;
    if (!CanPreviewInboxDocument(item.FileName, item.ContentType, item.SizeBytes)) return false;
    this.semanticPreviewOpen = true;
    this.attachmentPreviewModalCtrl.OpenPreview(item);
    return true;
  }

  public OpenAttachmentPreview(
    message: Pick<InboxMessageModel, 'ID'>,
    attachment: InboxAttachmentModel,
  ): void {
    this.semanticPreviewOpen = false;
    this.mediaPlaybackCoordinator.PauseAll();
    this.attachmentPreviewModalCtrl?.OpenAttachment(
      message,
      attachment,
      this.callbacks.OnGetAttachmentContent,
    );
    this.applyLayoutStyles();
    this.threadDetailCtrl?.Update({
      ActivePreviewAttachmentKey: this.attachmentPreviewModalCtrl?.GetActiveAttachmentKey() ?? null,
    });
  }

  public CloseAttachmentPreview(): void {
    this.attachmentPreviewModalCtrl?.Close();
  }

  /** Re-sync all DOM regions and persistent child controllers without destroying unsent drafts. */
  public Render(): void {
    if (!this.container) return;
    if (!this.rootEl) {
      this.buildShellOnce();
    }
    this.syncView(false);
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.calendarSessionEpoch++;
    this.calendarWindowCache.Clear();
    this.calendarWindowRequestGen++;
    this.pendingCalendarWindow = null;
    this.activeCalendarWindow = null;
    this.bulkOpGeneration++;
    this.multiSelectRevision++;
    this.isBulkActionPending = false;
    this.isBulkContextMenuOpen = false;
    this.mediaPlaybackCoordinator.Clear();
    this.closeEmptyTrashConfirmModal();
    this.teardownChildren();
    this.topbarListeners.Clear();
    this.topbarRightListeners.Clear();
    this.topbarEl = null;
    this.topbarNavRestoreEl = null;
    this.topbarInboxModeBtn = null;
    this.topbarInboxCountEl = null;
    this.topbarCalendarModeBtn = null;
    this.topbarSchedulingModeBtn = null;
    this.topbarSettingsBtn = null;
    this.isSettingsMenuOpen = false;
    this.railSettingsBtn = null;
    this.isRailSettingsMenuOpen = false;
    this.clearInlineFolderState();
    this.topbarRightEl = null;
    this.topbarStructuralKey = null;
    this.railListeners.Clear();
    this.listStripListeners.Clear();
    this.splitters.Destroy();
    this.slotListeners.Clear();
    this.stateListeners.Clear();
    this.readerInteractionListeners.Clear();
    this.globalListeners.Clear();
    for (const timer of this.toastTimers.values()) {
      clearTimeout(timer);
    }
    this.toastTimers.clear();
    for (const timer of this.outboxWindowTimers.values()) {
      clearTimeout(timer);
    }
    this.outboxWindowTimers.clear();
    this.outboxTicketsByMessageId.clear();
    this.clearSlimFlyoutCloseTimer();
    this.clearAutoMarkReadTimer();
    this.manuallyMarkedUnreadThreadIds.clear();
    this.autoMarkReadInFlight.clear();
    this.pendingInteractionMarkReadThreadIds.clear();
    for (const timer of this.outboxSettlementTimers.values()) {
      clearTimeout(timer);
    }
    this.outboxSettlementTimers.clear();
    this.pendingOutboxSettlements.clear();
    this.notifiedOutboxFailureIds.clear();
    this.readActionSeqByThread.clear();
    this.pinnedReadThreadIDInUnreadView = null;
    this.cancellingOutboxIds.clear();
    this.pendingUndoDraftsByMessageId.clear();
    this.restoredUndoneMessageIds.clear();
    this.latestQueuedDraft = null;
    this.lastTopbarFingerprint = null;
    this.lastTopbarRightFingerprint = null;
    this.lastLeftRailFingerprint = null;
    this.lastCollapsedListStripFingerprint = null;
    this.lastConnectBannerFingerprint = null;
    this.connectBannerListeners.Clear();
    this.connectBannerHostEl = null;
    this.readerPaneEl = null;
    this.detailHostEl = null;
    this.notificationDetailHostEl = null;
    this.composerDockEl = null;
    this.inspectorPaneEl = null;
    this.messageActionOffers = [];
    this.messageActionThreadKey = null;
    this.messageActionLinksSignature = '';
    this.isLoadingMessageActions = false;
    this.executingMessageActionOfferID = null;
    this.messageActionRequestSeq++;
    this.rootEl = null;
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private cloneData(d: InboxWorkspaceData): InboxWorkspaceData {
    return {
      ...d,
      Threads: [...d.Threads],
      ChannelTypes: [...d.ChannelTypes],
      Accounts: [...d.Accounts],
      Rules: [...d.Rules],
      PromotionSinks: [...d.PromotionSinks],
      PromotionTargets: [...d.PromotionTargets],
      RecipientCandidates: [...d.RecipientCandidates],
      TriagePromptOptions: [...d.TriagePromptOptions],
      DraftPromptOptions: [...d.DraftPromptOptions],
      SlotContributions: [...d.SlotContributions],
    };
  }

  private teardownChildren(): void {
    this.threadListCtrl?.Destroy();
    this.threadDetailCtrl?.Destroy();
    this.composerCtrl?.Destroy();
    this.composeModalCtrl?.Destroy();
    this.channelRegistryCtrl?.Destroy();
    this.attachModalCtrl?.Destroy();
    this.attachmentPreviewModalCtrl?.Destroy();
    this.rulesCtrl?.Destroy();
    this.viewsModalCtrl?.Destroy();
    this.contextMenuCtrl?.Destroy();
    this.relatedContextBridge?.Destroy();
    this.calendarWorkspaceCtrl?.Destroy();
    this.myDayRailCtrl?.Destroy();
    this.threadListCtrl = null;
    this.threadDetailCtrl = null;
    this.composerCtrl = null;
    this.composeModalCtrl = null;
    this.channelRegistryCtrl = null;
    this.attachModalCtrl = null;
    this.attachmentPreviewModalCtrl = null;
    this.rulesCtrl = null;
    this.viewsModalCtrl = null;
    this.contextMenuCtrl = null;
    this.relatedContextBridge = null;
    this.relatedContextSlotEl = null;
    this.calendarWorkspaceCtrl = null;
    this.calendarHostEl = null;
    this.myDayRailCtrl = null;
    this.myDayRailHostEl = null;
  }

  /**
   * Auto-clear the active channel filter back to `null` (All / Unified Inbox) whenever
   * the user hides/deactivates all accounts under that channel (or the channel itself is inactive),
   * preventing stranded empty `"Channel: <X> · All caught up"` views.
   */
  private relaxStreamFiltersForDeepLinkedThread(
    state: InboxStreamFilterState,
    thread: InboxThreadModel,
  ): InboxStreamFilterState {
    const clearUnread = state.UnreadOnly && thread.IsRead;
    const clearAttachments =
      Boolean(state.HasAttachmentsOnly) && ResolveThreadAttachmentCount(thread) <= 0;
    const clearListFilter =
      Boolean(state.ListFilterQuery?.trim()) && !ThreadMatchesListFilter(thread, state.ListFilterQuery);
    if (!clearUnread && !clearAttachments && !clearListFilter) {
      return state;
    }
    return {
      ...state,
      UnreadOnly: clearUnread ? false : state.UnreadOnly,
      HasAttachmentsOnly: clearAttachments ? false : state.HasAttachmentsOnly,
      ListFilterQuery: clearListFilter ? '' : state.ListFilterQuery,
    };
  }

  private hasNotificationsChannel(): boolean {
    return (
      Boolean(this.data.NotificationsEnabled) ||
      this.data.ChannelTypes.some((c) => c.IsActive && IsNotificationsChannel(c))
    );
  }

  private normalizeNotificationNavTarget(
    view: InboxViewKey,
    channelTypeID: string | null,
  ): { View: InboxViewKey; ChannelTypeID: string | null } {
    if (view === 'notifications') {
      return { View: 'inbox', ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID };
    }
    if (IsNotificationsChannelID(channelTypeID)) {
      const notifCompatibleView: InboxViewKey =
        view === 'inbox' || view === 'needsYou' || view === 'unread' ? view : 'inbox';
      return { View: notifCompatibleView, ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID };
    }
    return { View: view, ChannelTypeID: channelTypeID };
  }

  private clearHiddenChannelFilterIfNeeded(): boolean {
    if (this.data.IsLoading) {
      return false;
    }
    let cleared = false;
    const activeAccountId = this.streamState.AccountID;
    if (activeAccountId) {
      const matchedAccount = this.data.Accounts.find((a) => InboxIdsEqual(a.ID, activeAccountId));
      if (matchedAccount && !matchedAccount.IsActive) {
        const remainingActiveForChannel = this.streamState.ChannelTypeID
          ? this.data.Accounts.some(
              (a) =>
                a.IsActive &&
                !IsAgentOwnedAccount(a) &&
                InboxIdsEqual(a.ChannelTypeID, this.streamState.ChannelTypeID),
            )
          : false;
        this.streamState = {
          ...this.streamState,
          AccountID: null,
          ChannelTypeID: remainingActiveForChannel ? this.streamState.ChannelTypeID : null,
        };
        cleared = true;
      }
    }
    const activeChannelId = this.streamState.ChannelTypeID;
    if (!activeChannelId) {
      return cleared;
    }
    if (IsNotificationsChannelID(activeChannelId) && this.hasNotificationsChannel()) {
      return cleared;
    }
    const accountsForChannel = this.data.Accounts.filter((a) =>
      InboxIdsEqual(a.ChannelTypeID, activeChannelId),
    );
    const hasHiddenAccountsOnly =
      accountsForChannel.length > 0 && !accountsForChannel.some((a) => a.IsActive);
    const channelMeta = this.data.ChannelTypes.find((c) => InboxIdsEqual(c.ID, activeChannelId));
    const isChannelInactive = Boolean(channelMeta && !channelMeta.IsActive);
    if (hasHiddenAccountsOnly || isChannelInactive) {
      this.streamState = { ...this.streamState, ChannelTypeID: null, AccountID: null };
      return true;
    }
    return cleared;
  }

  private getActiveAccountThreads(): InboxThreadModel[] {
    const selectedAccountLower = (this.streamState.AccountID ?? '').trim().toLowerCase();
    const excludedAccountIds = new Set(
      this.data.Accounts
        .filter((a) => {
          if (!a.IsActive) return true;
          // Exclude Agent-owned inboxes from Combined View ("All Inboxes") unless explicitly selected.
          if (IsAgentOwnedAccount(a) && a.ID.toLowerCase() !== selectedAccountLower) {
            return true;
          }
          return false;
        })
        .map((a) => a.ID.toLowerCase()),
    );
    if (excludedAccountIds.size === 0) {
      return this.data.Threads;
    }
    return this.data.Threads.filter(
      (t) => IsNotificationThread(t) || !excludedAccountIds.has(t.AccountID.toLowerCase()),
    );
  }

  /**
   * Select visible threads for the active stream while keeping a thread that was just
   * auto-marked read on click/keyboard-open pinned in the `UnreadOnly` list until the user
   * navigates away, so clicking an unread item never yanks it out from under the reader.
   */
  private getStreamSelectOptions(): {
    BumpOnOwnReply: InboxWorkspaceLayoutPrefs['BumpOnOwnReply'];
    ChannelTypes: ReadonlyArray<InboxChannelTypeModel>;
  } {
    return {
      BumpOnOwnReply: this.layoutPrefs.BumpOnOwnReply ?? 'chat-only',
      ChannelTypes: this.data.ChannelTypes,
    };
  }

  private selectVisibleThreadsForStream(activeAccountThreads: ReadonlyArray<InboxThreadModel>): InboxThreadModel[] {
    const selectOpts = this.getStreamSelectOptions();
    const visible = SelectVisibleThreads(activeAccountThreads, this.streamState, selectOpts);
    if (!this.streamState.UnreadOnly || !this.pinnedReadThreadIDInUnreadView) {
      return visible;
    }
    const pinnedId = this.pinnedReadThreadIDInUnreadView;
    if (visible.some((t) => InboxIdsEqual(t.ID, pinnedId))) {
      return visible;
    }
    const withoutUnread = SelectVisibleThreads(
      activeAccountThreads,
      {
        ...this.streamState,
        UnreadOnly: false,
      },
      selectOpts,
    );
    const pinnedThread = withoutUnread.find((t) => InboxIdsEqual(t.ID, pinnedId));
    if (!pinnedThread) {
      this.pinnedReadThreadIDInUnreadView = null;
      return visible;
    }
    const pinnedIdx = withoutUnread.findIndex((t) => InboxIdsEqual(t.ID, pinnedId));
    const merged = [...visible];
    // Re-insert in its natural stream position so the row never jumps.
    const insertAt = merged.findIndex(
      (t) => withoutUnread.findIndex((w) => InboxIdsEqual(w.ID, t.ID)) > pinnedIdx,
    );
    if (insertAt === -1) {
      merged.push(pinnedThread);
    } else {
      merged.splice(insertAt, 0, pinnedThread);
    }
    return merged;
  }

  private shouldShowNeedsYouSection(): boolean {
    return (
      this.hasNotificationsChannel() &&
      (this.streamState.ActiveView === 'inbox' || this.streamState.ActiveView === 'notifications') &&
      !this.streamState.ActiveUserViewIsCustom
    );
  }

  private orderVisibleThreadsForDisplay(
    visible: ReadonlyArray<InboxThreadModel>,
    excludeCollapsedNeedsYou = false,
  ): InboxThreadModel[] {
    if (!this.shouldShowNeedsYouSection()) {
      return [...visible];
    }
    const { NeedsYou, Chronological } = PartitionNeedsYouThreads(visible);
    if (excludeCollapsedNeedsYou && this.needsYouCollapsed) {
      return [...Chronological];
    }
    return [...NeedsYou, ...Chronological];
  }

  private ensureValidSelection(): void {
    if (this.streamState.ActiveView === 'calendar') {
      if (this.streamState.SelectedThreadID !== null) {
        this.streamState = { ...this.streamState, SelectedThreadID: null };
      }
      return;
    }
    const visible = this.orderVisibleThreadsForDisplay(
      this.selectVisibleThreadsForStream(this.getActiveAccountThreads()),
      true,
    );
    if (visible.length === 0) {
      this.streamState = { ...this.streamState, SelectedThreadID: null };
      return;
    }
    const stillVisible =
      this.streamState.SelectedThreadID !== null &&
      visible.some((t) => InboxIdsEqual(t.ID, this.streamState.SelectedThreadID));
    if (!stillVisible) {
      this.streamState = { ...this.streamState, SelectedThreadID: visible[0]?.ID ?? null };
    }
  }

  private resolveViewForThread(thread: InboxThreadModel): InboxViewKey {
    if (thread.Status === 'Archived') return 'archive';
    if (thread.Status === 'Snoozed') return 'snoozed';
    if (thread.Status === 'Open') return 'inbox';
    if (thread.IsStarred) return 'starred';
    if (thread.HasSentMessage) return 'sent';
    return 'inbox';
  }

  private emitViewStateChangedIfNeeded(force = false): void {
    if (this.schedulingActive) {
      return;
    }
    const hasAtt = Boolean(this.streamState.HasAttachmentsOnly);
    const accountId = this.streamState.AccountID ?? null;
    const key = `${this.streamState.ActiveView}|${this.streamState.ChannelTypeID ?? ''}|${accountId ?? ''}|${this.streamState.SelectedThreadID ?? ''}|${hasAtt}`;
    if (!force && key === this.lastEmittedStateKey) {
      return;
    }
    this.lastEmittedStateKey = key;
    this.callbacks.OnViewStateChanged?.(
      new InboxViewStateChangedEventArgs(
        this.streamState.ActiveView,
        this.streamState.ChannelTypeID,
        this.streamState.SelectedThreadID,
        hasAtt,
        accountId,
      ),
    );
  }

  private buildShellOnce(): void {
    if (!this.container) return;
    this.teardownChildren();
    this.lastTopbarFingerprint = null;
    this.lastTopbarRightFingerprint = null;
    this.lastLeftRailFingerprint = null;
    this.lastCollapsedListStripFingerprint = null;
    this.lastConnectBannerFingerprint = null;
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const root = CreateEl(doc, 'div', 'mj-inbox-root');
    root.dataset['mjUiLayer'] = 'L1';
    root.dataset['mjUiName'] = 'MJInboxWorkspaceController';
    root.dataset['testid'] = 'inbox-workspace-root';
    this.rootEl = root;

    this.topbarHostEl = CreateEl(doc, 'div');
    root.appendChild(this.topbarHostEl);

    // Agent UI Slot #1: TopBannerSlot (STRICTLY 0px / empty when 0 contributions!)
    this.topBannerSlotEl = CreateEl(doc, 'section', 'mj-inbox-slot-top');
    this.topBannerSlotEl.setAttribute('aria-label', 'Top Banner Agent Slot');
    this.topBannerSlotEl.dataset['testid'] = 'inbox-slot-top-banner';
    root.appendChild(this.topBannerSlotEl);

    // Subtle, dismissible zero-external-accounts Connect Account banner (sits above the 3-pane workspace — NEVER replaces the left rail!)
    this.connectBannerHostEl = CreateEl(doc, 'div', 'mj-inbox-connect-banner-host');
    this.connectBannerHostEl.style.display = 'none';
    root.appendChild(this.connectBannerHostEl);

    // Dedicated load error host (distinct from 0-accounts onboarding)
    this.errorStateHostEl = CreateEl(doc, 'div');
    this.errorStateHostEl.style.display = 'none';
    root.appendChild(this.errorStateHostEl);

    // Serene 0-accounts onboarding host
    this.onboardingHostEl = CreateEl(doc, 'div');
    this.onboardingHostEl.style.display = 'none';
    root.appendChild(this.onboardingHostEl);

    // Four-pane workspace shell (persistent child controllers live here!)
    const workspace = CreateEl(doc, 'div', 'mj-inbox-workspace');
    this.workspaceEl = workspace;

    this.leftRailHostEl = CreateEl(doc, 'div');
    this.leftRailHostEl.style.display = 'contents';
    workspace.appendChild(this.leftRailHostEl);

    this.navSplitterEl = this.splitters.Create(doc, 'nav');
    workspace.appendChild(this.navSplitterEl);

    this.listCollapsedStripHostEl = CreateEl(doc, 'div');
    this.listCollapsedStripHostEl.style.display = 'contents';
    workspace.appendChild(this.listCollapsedStripHostEl);

    const listHost = CreateEl(doc, 'div');
    listHost.style.display = 'flex';
    listHost.className = 'mj-inbox-list-host';
    listHost.style.minHeight = '0';
    this.listHostEl = listHost;
    this.threadListCtrl = new MJInboxThreadListController({
      Threads: [],
      ActiveView: this.streamState.ActiveView,
      SelectedThreadID: this.streamState.SelectedThreadID,
      UnreadOnly: this.streamState.UnreadOnly,
      HasAttachmentsOnly: Boolean(this.streamState.HasAttachmentsOnly),
      Density: this.streamState.Density,
      BusyChatCollapseThreshold: this.streamState.BusyChatCollapseThreshold,
    });
    this.threadListCtrl.Mount(listHost);
    workspace.appendChild(listHost);

    this.listSplitterEl = this.splitters.Create(doc, 'list');
    workspace.appendChild(this.listSplitterEl);

    const readerPane = CreateEl(doc, 'main', 'mj-inbox-reader-pane');
    readerPane.setAttribute('aria-label', 'Thread detail');
    readerPane.dataset['readingWidth'] = this.layoutPrefs.ReadingPaneWidth ?? 'full';
    this.readerPaneEl = readerPane;
    const readerScroll = CreateEl(doc, 'div', 'mj-inbox-reader-scroll');
    const readerInner = CreateEl(doc, 'div', 'mj-inbox-reader-inner');

    const inspector = CreateEl(doc, 'aside', 'mj-inbox-inspector');
    inspector.setAttribute('aria-label', 'Connected Records');
    inspector.dataset['testid'] = 'inbox-inspector';
    this.inspectorPaneEl = inspector;
    const records = CreateEl(doc, 'div');
    inspector.appendChild(records);
    const relatedContextSlot = CreateEl(doc, 'div', 'mj-inbox-related-context-slot');
    relatedContextSlot.dataset['testid'] = 'inbox-related-context-slot';
    relatedContextSlot.hidden = true;
    inspector.appendChild(relatedContextSlot);
    this.relatedContextSlotEl = relatedContextSlot;
    this.relatedContextBridge?.Destroy();
    this.relatedContextBridge = new InboxRelatedContextBridge();
    this.relatedContextBridge.Mount(relatedContextSlot, {
      OnLoadRelatedContext: this.callbacks.OnLoadRelatedContext,
      OnSubmitMentionFeedback: this.callbacks.OnSubmitLinkFeedback
        ? (linkID, feedback) => this.threadDetailCtrl?.SubmitLinkFeedback(linkID, feedback) ?? Promise.resolve(false)
        : undefined,
      OnConfirmRelatedContext: this.callbacks.OnConfirmRelatedContext,
      OnDismissRelatedContext: this.callbacks.OnDismissRelatedContext,
      OnResolveHovercard: this.callbacks.OnResolveHovercard,
      OnRecordOpenRequested: this.callbacks.OnRecordOpenRequested,
    });
    const detailHost = CreateEl(doc, 'div', 'mj-inbox-thread-detail-host');
    this.detailHostEl = detailHost;
    this.threadDetailCtrl = new MJInboxThreadDetailController({
      InspectorHost: records,
      InspectorCollapsed: this.layoutPrefs.InspectorCollapsed,
      ThreadViewMode: this.layoutPrefs.ThreadViewMode,
      OnThreadViewModeChange: ThreadViewMode => {
        this.layoutPrefs = { ...this.layoutPrefs, ThreadViewMode };
        this.emitLayoutChange();
      },
      OnInspectorToggle: InspectorCollapsed => this.changeLayout({ InspectorCollapsed }),
      Thread: null,
      BusyChatCollapseThreshold: this.streamState.BusyChatCollapseThreshold,
    });
    this.threadDetailCtrl.Mount(detailHost);
    readerInner.appendChild(detailHost);

    // Native Notification Card host inside the SAME standard right reading pane
    const notifDetailHost = CreateEl(doc, 'div', 'mj-inbox-notification-detail-host');
    notifDetailHost.dataset['testid'] = 'inbox-notification-detail-host';
    notifDetailHost.hidden = true;
    this.notificationDetailHostEl = notifDetailHost;
    readerInner.appendChild(notifDetailHost);

    // Agent UI Slot #2: InlineThreadSlot (STRICTLY 0px / empty when 0 contributions!)
    this.inlineThreadSlotEl = CreateEl(doc, 'div', 'mj-inbox-slot-inline');
    this.inlineThreadSlotEl.setAttribute('aria-label', 'Inline Thread Agent Slot');
    this.inlineThreadSlotEl.dataset['testid'] = 'inbox-slot-inline-thread';
    readerInner.appendChild(this.inlineThreadSlotEl);

    const composerHost = CreateEl(doc, 'div');
    this.composerCtrl = new MJInboxComposerController({
      Thread: null,
      Governance: this.data.Governance,
      CurrentUserAddress: this.currentUserAddress,
    });
    this.composerCtrl.Mount(composerHost);
    composerHost.className = 'mj-inbox-reply-dock';
    this.composerDockEl = composerHost;

    readerScroll.appendChild(readerInner);
    readerPane.append(readerScroll, composerHost);

    // Slide-in side-by-side Document Preview Pane (sits right beside the active thread!)
    this.previewSplitterEl = this.splitters.Create(doc, 'preview');
    this.previewSplitterEl.style.display = 'none';
    const previewHost = CreateEl(doc, 'div', 'mj-inbox-att-preview-host');
    previewHost.hidden = true;
    this.previewPaneHostEl = previewHost;
    this.attachmentPreviewModalCtrl = new MJInboxAttachmentPreviewModalController({
      IsOpen: false,
      Presentation: 'pane',
      IsExpandedWidth: this.isAttachmentPreviewExpandedWidth,
      PlaybackCoordinator: this.mediaPlaybackCoordinator,
      OnToggleExpandedWidth: () => this.toggleAttachmentPreviewWidth(),
      OnOpenChange: (isOpen) => this.handleAttachmentPreviewOpenChange(isOpen),
    });
    this.attachmentPreviewModalCtrl.Mount(previewHost);

    this.inspectorSplitterEl = this.splitters.Create(doc, 'inspector');
    workspace.append(readerPane, this.previewSplitterEl, previewHost, this.inspectorSplitterEl, inspector);
    this.bindReaderInteractionListeners(readerPane);

    // Agent UI Slot #3: RightRailSlot (STRICTLY 0px / empty when 0 contributions!)
    this.rightRailSlotEl = CreateEl(doc, 'aside', 'mj-inbox-slot-right');
    this.rightRailSlotEl.setAttribute('aria-label', 'Right Rail Agent Slot');
    this.rightRailSlotEl.dataset['testid'] = 'inbox-slot-right-rail';
    inspector.appendChild(this.rightRailSlotEl);

    const myDayHost = CreateEl(doc, 'div');
    myDayHost.style.display = 'none';
    myDayHost.style.minHeight = '0';
    myDayHost.style.flexShrink = '0';
    this.myDayRailHostEl = myDayHost;
    this.myDayRailCtrl = new MJInboxMyDayRailController({
      Events: this.myDayEvents,
      Now: this.calendarNow,
      CanCreateEvent: this.calendarSources.some((s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit),
      Callbacks: {
        OnClose: () => {
          this.changeLayout({ ShowMyDayRail: false });
          this.syncView(false);
        },
        OnOpenFullCalendar: (dateKey) => {
          this.openCalendarView(dateKey);
        },
        OnSelectEvent: (evt) => {
          this.openCalendarView(FormatCalendarDateKey(new Date(evt.StartIso)), evt.ID);
        },
        OnCreateEvent: (dateKey) => {
          this.openCalendarView(dateKey);
          this.calendarWorkspaceCtrl?.OpenCreateModal(dateKey);
        },
      },
    });
    this.myDayRailCtrl.Mount(myDayHost);
    workspace.appendChild(myDayHost);

    root.appendChild(workspace);

    const calHost = CreateEl(doc, 'div');
    calHost.style.display = 'none';
    calHost.style.flex = '1 1 auto';
    calHost.style.minHeight = '0';
    calHost.style.overflow = 'hidden';
    this.calendarHostEl = calHost;
    this.calendarWorkspaceCtrl = new MJInboxCalendarWorkspaceController({
      Sources: this.calendarSources,
      Now: this.calendarNow,
      Events: this.calendarEvents,
      IncompleteSources: this.calendarIncompleteSources,
      IsLoading: this.calendarIsLoading,
      ViewMode: this.layoutPrefs.CalendarViewMode ?? 'week',
      Callbacks: {
        OnViewModeChanged: (mode: CalendarViewMode) => {
          this.changeLayout({ CalendarViewMode: mode });
        },
        OnToggleSourceVisibility: (sourceId: string, visible: boolean) => {
          this.handleCalendarSourceVisibilityToggle(sourceId, visible);
        },
        OnDateRangeChanged: (startIso, endIso, anchorDateKey) => {
          void this.loadCalendarWindow(startIso, endIso, {
            AnchorDateKey: anchorDateKey,
            Mode: this.layoutPrefs.CalendarViewMode ?? 'week',
          });
        },
        OnRefresh: this.callbacks.OnLoadCalendarEvents
          ? () => {
              void this.RefreshCalendar();
            }
          : undefined,
        OnLoadEventDossier: this.callbacks.OnLoadCalendarDossier
          ? (evt) => this.callbacks.OnLoadCalendarDossier!(evt)
          : undefined,
        OnCreateEvent: this.callbacks.OnCreateCalendarEvent
          ? async (draft) => {
              const sessionEpoch = this.calendarSessionEpoch;
              const res = await this.callbacks.OnCreateCalendarEvent!(draft);
              if (
                this.isDestroyed ||
                sessionEpoch !== this.calendarSessionEpoch ||
                !this.isCalendarSourceAuthorized(res.Event?.SourceID ?? draft.SourceID)
              ) {
                return { Success: false, ErrorMessage: 'Session changed while creating event.' };
              }
              if (res.Success && res.Event) {
                this.reconcileCalendarMutation('create', res.Event);
              }
              return res;
            }
          : undefined,
        OnUpdateEvent: this.callbacks.OnUpdateCalendarEvent
          ? async (draft) => {
              const sessionEpoch = this.calendarSessionEpoch;
              const priorEvent = draft.ExistingEventID
                ? (this.calendarEvents.find((e) => InboxIdsEqual(e.ID, draft.ExistingEventID)) ??
                  this.myDayEvents.find((e) => InboxIdsEqual(e.ID, draft.ExistingEventID)) ??
                  this.calendarWindowCache.FindEventByID(this.getCalendarScopeKey(), draft.ExistingEventID))
                : null;
              const res = await this.callbacks.OnUpdateCalendarEvent!(draft);
              if (
                this.isDestroyed ||
                sessionEpoch !== this.calendarSessionEpoch ||
                !this.isCalendarSourceAuthorized(res.Event?.SourceID ?? draft.SourceID)
              ) {
                return { Success: false, ErrorMessage: 'Session changed while updating event.' };
              }
              if (res.Success && res.Event) {
                this.reconcileCalendarMutation('update', res.Event, priorEvent);
              }
              return res;
            }
          : undefined,
        OnCancelEvent: this.callbacks.OnCancelCalendarEvent
          ? async (evt) => {
              const sessionEpoch = this.calendarSessionEpoch;
              const res = await this.callbacks.OnCancelCalendarEvent!(evt);
              if (
                this.isDestroyed ||
                sessionEpoch !== this.calendarSessionEpoch ||
                !this.isCalendarSourceAuthorized(evt.SourceID)
              ) {
                return { Success: false, ErrorMessage: 'Session changed while cancelling event.' };
              }
              if (res.Success) {
                this.reconcileCalendarMutation('cancel', evt);
              }
              return res;
            }
          : undefined,
        OnRespondToEvent: this.callbacks.OnRespondToCalendarEvent
          ? async (evt, response) => {
              const sessionEpoch = this.calendarSessionEpoch;
              const res = await this.callbacks.OnRespondToCalendarEvent!(evt, response);
              if (
                this.isDestroyed ||
                sessionEpoch !== this.calendarSessionEpoch ||
                !this.isCalendarSourceAuthorized(evt.SourceID)
              ) {
                return { Success: false, ErrorMessage: 'Session changed while submitting RSVP.' };
              }
              if (res.Success) {
                const nextStatus =
                  response === 'Accept' ? 'Accepted' : response === 'TentativelyAccept' ? 'Tentative' : 'Declined';
                this.reconcileCalendarMutation('update', { ...evt, ResponseStatus: nextStatus });
              }
              return res;
            }
          : undefined,
        OnAttachEventToRecord: (evt) => this.callbacks.OnAttachCalendarEventToRecord?.(evt),
        OnOpenRecord: (entityName, recordId) => {
          this.callbacks.OnRecordOpenRequested?.(
            new RecordOpenRequestedEventArgs(entityName, recordId),
          );
        },
        OnOpenThread: (threadId) => {
          this.streamState = { ...this.streamState, ActiveView: this.lastNonCalendarView, SelectedThreadID: threadId };
          this.pendingSelectedThreadID = threadId;
          this.persistStreamPrefs({ ActiveView: this.lastNonCalendarView });
          this.syncView(true);
        },
        OnSearchAttendees: (q) => this.callbacks.OnSearchCalendarAttendees?.(q) ?? Promise.resolve([]),
      },
    });
    this.calendarWorkspaceCtrl.Mount(calHost);
    root.appendChild(calHost);

    // Mount persistent modal controllers ONCE
    this.mountModalsOnce(doc, root);

    // Toast & Server Undo Outbox region
    this.toastRegionEl = CreateEl(doc, 'div', 'mj-inbox-toast-region');
    this.toastRegionEl.setAttribute('aria-live', 'polite');
    this.toastRegionEl.dataset['testid'] = 'inbox-toast-region';
    root.appendChild(this.toastRegionEl);

    this.container.appendChild(root);
  }

  private mountModalsOnce(doc: Document, root: HTMLElement): void {
    const composeHost = CreateEl(doc, 'div');
    this.composeModalCtrl = new MJInboxComposeModalController({
      IsOpen: false,
      Accounts: this.data.Accounts,
      ChannelTypes: this.data.ChannelTypes,
      ActiveChannelTypeID: this.streamState.ChannelTypeID,
      DefaultAccountID: this.streamState.AccountID,
      RecipientCandidates: this.data.RecipientCandidates,
      Governance: this.data.Governance,
    });
    this.composeModalCtrl.Mount(composeHost);
    root.appendChild(composeHost);

    const channelsHost = CreateEl(doc, 'div');
    this.channelRegistryCtrl = new MJInboxChannelRegistryController({
      IsOpen: false,
      ChannelTypes: this.data.ChannelTypes,
      Accounts: this.data.Accounts,
      OnConnectAccount: this.callbacks.OnConnectAccountRequested,
      OnReconnectAccount: this.callbacks.OnReconnectAccountRequested,
    });
    this.channelRegistryCtrl.Mount(channelsHost);
    root.appendChild(channelsHost);

    const attachHost = CreateEl(doc, 'div');
    this.attachModalCtrl = new MJInboxAttachModalController({
      IsOpen: false,
      Thread: null,
      Sinks: this.data.PromotionSinks,
      Targets: this.data.PromotionTargets,
    });
    this.attachModalCtrl.Mount(attachHost);
    root.appendChild(attachHost);

    const rulesHost = CreateEl(doc, 'div');
    this.rulesCtrl = new MJInboxRulesController({
      IsOpen: false,
      Mode: 'rules',
      Rules: this.data.Rules,
      Governance: this.data.Governance,
      TriagePromptOptions: this.data.TriagePromptOptions,
      DraftPromptOptions: this.data.DraftPromptOptions,
      Threads: this.data.Threads,
      ChannelTypes: this.data.ChannelTypes,
    });
    this.rulesCtrl.Mount(rulesHost);

    const viewsModalHost = CreateEl(doc, 'div');
    root.appendChild(viewsModalHost);
    this.viewsModalCtrl = new MJInboxUserViewsModalController({
      Views: this.data.UserViews ?? [],
      ActiveViewID: this.streamState.ActiveUserViewID ?? null,
      Categories: this.data.Categories ?? [],
      OnSaveUserView: (req) => this.handleSaveUserView(req),
      OnDeleteUserView: (id) => this.handleDeleteUserView(id),
      OnSelectUserView: (view) => this.selectUserView(view),
    });
    this.viewsModalCtrl.Mount(viewsModalHost);
    root.appendChild(rulesHost);

    const contextMenuHost = CreateEl(doc, 'div');
    this.contextMenuCtrl = new MJInboxContextMenuController();
    this.contextMenuCtrl.Mount(contextMenuHost);
    root.appendChild(contextMenuHost);
  }

  private syncView(notifyHostIfChanged: boolean): void {
    if (!this.container || !this.rootEl) return;
    const doc = this.container.ownerDocument;
    const isSchedulingActive = this.schedulingActive;
    this.rootEl.dataset['schedulingActive'] = isSchedulingActive ? 'true' : 'false';

    this.renderTopbar(doc);

    this.slotListeners.Clear();
    if (this.topBannerSlotEl) {
      if (isSchedulingActive) {
        this.topBannerSlotEl.style.display = 'none';
      } else {
        this.topBannerSlotEl.style.display = '';
        this.populateAgentSlot(doc, this.topBannerSlotEl, 'TopBannerSlot');
      }
    }

    const hasLoadError = Boolean(this.data.LoadError && this.data.LoadError.trim());
    const showZeroAccounts =
      !hasLoadError &&
      this.data.Accounts.length === 0 &&
      !this.data.IsLoading &&
      !this.hasNotificationsChannel();

    this.renderConnectBanner(doc, !isSchedulingActive && !hasLoadError && Boolean(this.data.ShowConnectAccountsBanner));

    this.stateListeners.Clear();
    if (this.errorStateHostEl) {
      ClearEl(this.errorStateHostEl);
      this.errorStateHostEl.style.display = !isSchedulingActive && hasLoadError ? 'flex' : 'none';
      if (!isSchedulingActive && hasLoadError) {
        this.errorStateHostEl.appendChild(this.buildLoadErrorState(doc, this.data.LoadError!));
      }
    }
    if (this.onboardingHostEl) {
      ClearEl(this.onboardingHostEl);
      this.onboardingHostEl.style.display = !isSchedulingActive && showZeroAccounts ? 'flex' : 'none';
      if (!isSchedulingActive && showZeroAccounts) {
        this.onboardingHostEl.appendChild(this.buildZeroAccountsOnboarding(doc));
      }
    }
    const isCalendarMode = !isSchedulingActive && this.streamState.ActiveView === 'calendar';
    if (this.streamState.ActiveView !== 'calendar') {
      this.lastNonCalendarView = this.streamState.ActiveView;
    } else if (isCalendarMode && !this.calendarLoadedOnce) {
      void this.ensureCalendarDataLoaded();
    }
    if (this.onboardingHostEl && isCalendarMode && (this.calendarSources.length > 0 || Boolean(this.callbacks.OnLoadCalendarEvents))) {
      this.onboardingHostEl.style.display = 'none';
    }
    if (this.workspaceEl) {
      this.workspaceEl.style.display =
        isSchedulingActive || hasLoadError || showZeroAccounts || isCalendarMode ? 'none' : '';
    }
    if (this.calendarHostEl) {
      this.calendarHostEl.style.display = !isSchedulingActive && !hasLoadError && isCalendarMode ? 'flex' : 'none';
    }
    if (this.myDayRailHostEl) {
      const showMyDay =
        !isSchedulingActive &&
        !hasLoadError &&
        !showZeroAccounts &&
        !isCalendarMode &&
        Boolean(this.layoutPrefs.ShowMyDayRail);
      this.myDayRailHostEl.style.display = showMyDay ? 'flex' : 'none';
      if (showMyDay && !this.calendarLoadedOnce) {
        void this.ensureCalendarDataLoaded();
      }
    }
    this.syncCalendarControllers();

    // Fall back to Inbox if user was viewing Deleted and no trash-capable accounts remain.
    if (
      this.streamState.ActiveView === 'trash' &&
      !HasTrashCapableAccount(this.data.Accounts, this.data.ChannelTypes)
    ) {
      this.streamState = { ...this.streamState, ActiveView: 'inbox' };
    }

    // Update left rail, collapsed list strip, and splitter dimensions
    this.renderLeftRail(doc);
    this.renderCollapsedListStrip(doc);
    this.applyLayoutStyles();

    const activeAccountThreads = this.getActiveAccountThreads();
    const visibleThreads = this.selectVisibleThreadsForStream(activeAccountThreads);
    const activeChannel = this.streamState.ChannelTypeID
      ? this.data.ChannelTypes.find((c) => InboxIdsEqual(c.ID, this.streamState.ChannelTypeID))
      : null;

    const selectedThread =
      visibleThreads.find((t) => InboxIdsEqual(t.ID, this.streamState.SelectedThreadID)) ??
      activeAccountThreads.find((t) => InboxIdsEqual(t.ID, this.streamState.SelectedThreadID)) ??
      null;

    // Prune multi-selection against the current visible stream so hidden/archived rows never linger.
    const prunedMulti = PruneMultiSelectState(this.multiSelectState, visibleThreads);
    if (prunedMulti !== this.multiSelectState) {
      this.setMultiSelectState(prunedMulti);
    }

    const availableTagsForStream = this.collectAvailableWorkspaceTags();

    // Update persistent child controllers WITHOUT destroying them
    const currentUserAddresses = this.collectCurrentUserAddresses();
    if (
      this.pendingScrollToThreadID &&
      InboxIdsEqual(this.streamState.SelectedThreadID, this.pendingScrollToThreadID) &&
      visibleThreads.some((t) => InboxIdsEqual(t.ID, this.pendingScrollToThreadID))
    ) {
      this.scrollToSelectedSeq++;
      this.pendingScrollToThreadID = null;
    }
    const isNotificationsChannelActive = IsNotificationsChannelID(this.streamState.ChannelTypeID);
    const showNeedsYouSection = this.shouldShowNeedsYouSection();
    const effectiveCountsForList = this.getEffectiveViewCounts();
    const unreadUntriagedCount = this.callbacks.OnTriageThread
      ? visibleThreads.filter(
          (t) => !IsNotificationThread(t) && !t.IsRead && !t.TriageSummary && !t.TriagePriority,
        ).length
      : 0;

    this.threadListCtrl?.Update({
      Threads: visibleThreads,
      TotalCount: this.data.TotalThreadCount,
      IsLoadingMoreThreads: Boolean(this.data.IsLoadingMoreThreads),
      ChannelTypes: this.data.ChannelTypes,
      ActiveView: this.streamState.ActiveView,
      SelectedThreadID: this.streamState.SelectedThreadID,
      ScrollToSelectedSeq: this.scrollToSelectedSeq,
      UnreadOnly: this.streamState.UnreadOnly,
      HasAttachmentsOnly: Boolean(this.streamState.HasAttachmentsOnly),
      ListFilterQuery: this.streamState.ListFilterQuery ?? '',
      OnListFilterQueryChange: (query: string) => {
        this.explicitDeepLinkThreadID = null;
        this.pinnedReadThreadIDInUnreadView = null;
        this.streamState = { ...this.streamState, ListFilterQuery: query };
        this.ensureValidSelection();
        this.syncView(true);
      },
      OnBatchTriageUnread: this.callbacks.OnTriageThread
        ? () => {
            void this.handleBatchTriageUnread();
          }
        : undefined,
      UnreadUntriagedCount: unreadUntriagedCount,
      IsBatchTriagingUnread: this.isBatchTriagingUnread,
      BatchTriageProgressLabel: this.batchTriageProgressLabel,
      IsBatchTriageDisabled: Boolean(this.data.LoadError),
      MaxBatchTriageUnread: MAX_BATCH_TRIAGE_UNREAD,
      Density: this.streamState.Density,
      ActiveChannelLabel: activeChannel
        ? FormatFriendlySidebarChannelName(activeChannel, this.data.Accounts)
        : null,
      ShowNeedsYouSection: showNeedsYouSection,
      NeedsYouCollapsed: this.needsYouCollapsed,
      OnToggleNeedsYouCollapsed: (collapsed) => {
        this.needsYouCollapsed = collapsed;
        this.ensureValidSelection();
        this.syncView(true);
      },
      SecondarySectionLabel: isNotificationsChannelActive ? 'Just so you know' : 'All messages',
      OnMarkAllNotificationsRead:
        isNotificationsChannelActive && this.callbacks.OnMarkAllNotificationsRead
          ? () => this.callbacks.OnMarkAllNotificationsRead?.()
          : undefined,
      CanMarkAllNotificationsRead: (effectiveCountsForList.NotificationsUnread ?? 0) > 0,
      BusyChatCollapseThreshold: this.streamState.BusyChatCollapseThreshold,
      CurrentUserAddresses: currentUserAddresses,
      MultiSelectedThreadIDs: this.multiSelectState.SelectedIDs,
      AvailableTags: availableTagsForStream,
      CanTagThreads: Boolean(this.callbacks.OnSetThreadTags),
      IsBulkActionPending: this.isBulkActionPending,
      OnToggleMultiSelectThread: (threadId) => {
        this.setMultiSelectState(ToggleThreadMultiSelect(this.multiSelectState, threadId));
        this.syncView(false);
      },
      OnShiftSelectThread: (threadId, additive) => {
        const currentVisible = this.selectVisibleThreadsForStream(this.getActiveAccountThreads());
        this.setMultiSelectState(
          SelectThreadRange(
            this.multiSelectState,
            currentVisible,
            threadId,
            this.streamState.SelectedThreadID,
            additive,
          ),
        );
        this.syncView(false);
      },
      OnSelectAllVisibleThreads: () => {
        const currentVisible = this.selectVisibleThreadsForStream(this.getActiveAccountThreads());
        this.setMultiSelectState(SelectAllVisibleThreads(currentVisible));
        this.syncView(false);
      },
      OnClearMultiSelect: () => {
        this.ClearMultiSelection();
      },
      OnBulkThreadAction: (action, options, snoozeLabel) => {
        const targets = this.getSelectedVisibleThreads();
        if (targets.length > 0) {
          void this.executeBulkThreadAction(targets, action, options, snoozeLabel);
        }
      },
      OnBulkSetTag: (tag, mode) => {
        const targets = this.getSelectedVisibleThreads();
        if (targets.length > 0) {
          void this.executeBulkSetTag(targets, tag, mode);
        }
      },
      OnRowQuickAction: (threadID, action) => {
        void this.executeThreadAction(threadID, action);
      },
      CanEmptyTrash:
        this.streamState.ActiveView === 'trash' &&
        GetEmptyTrashCapableAccounts(this.data.Accounts, this.data.ChannelTypes, {
          AccountID: this.streamState.AccountID,
          ChannelTypeID: this.streamState.ChannelTypeID,
        }).length > 0,
      IsEmptyingTrash: this.isEmptyingTrash,
      OnEmptyTrash: () => {
        this.openEmptyTrashConfirmModal();
      },
      OnBeforeThreadSelect: (args) => this.callbacks.OnBeforeThreadSelect?.(args),
      OnAfterThreadSelect: (args) => {
        const previousThreadId = this.streamState.SelectedThreadID;
        this.explicitDeepLinkThreadID = null;
        this.pendingSelectedThreadID = null;
        this.pendingScrollToThreadID = null;
        if (!InboxIdsEqual(previousThreadId, args.ThreadID)) {
          this.isComposerExpanded = false;
          this.pinnedReadThreadIDInUnreadView = null;
          if (this.isAttachmentPreviewExpandedWidth) {
            this.isAttachmentPreviewExpandedWidth = false;
            this.attachmentPreviewModalCtrl?.Update({ IsExpandedWidth: false });
          }
        }
        this.streamState = { ...this.streamState, SelectedThreadID: args.ThreadID };
        this.callbacks.OnAfterThreadSelect?.(args);
        this.handleUserThreadSelectionChange(previousThreadId, args.ThreadID, 'pointer', false);
        this.syncView(true);
      },
      OnThreadContextMenu: (thread, event) => {
        this.openThreadContextMenu(thread, event);
      },
      OnToggleUnreadOnly: (next) => {
        this.explicitDeepLinkThreadID = null;
        this.pinnedReadThreadIDInUnreadView = null;
        this.streamState = { ...this.streamState, UnreadOnly: next };
        this.persistStreamPrefs({ UnreadOnly: next });
        this.ensureValidSelection();
        this.syncView(true);
      },
      OnToggleHasAttachmentsOnly: (next) => {
        this.explicitDeepLinkThreadID = null;
        this.pinnedReadThreadIDInUnreadView = null;
        this.streamState = { ...this.streamState, HasAttachmentsOnly: next };
        this.persistStreamPrefs({ HasAttachmentsOnly: next });
        this.ensureValidSelection();
        this.syncView(true);
      },
      OnToggleDensity: (next: InboxDensity) => {
        this.changeLayout({ Density: next });
      },
      OnClearChannelFilter: () => {
        this.streamState = { ...this.streamState, ChannelTypeID: null, AccountID: null };
        this.persistStreamPrefs({ ChannelTypeID: null });
        this.ensureValidSelection();
        this.syncView(true);
      },
      OnCollapseList: () => this.changeLayout({ ListCollapsed: true }),
      OnLoadMoreThreads: this.callbacks.OnLoadMoreThreads
        ? () => {
            void this.callbacks.OnLoadMoreThreads?.();
          }
        : undefined,
      OnLoadOlderHistory: this.callbacks.OnLoadOlderHistory && this.data.Accounts.some((a) => a.IsActive && a.DriverClass !== 'MJCollaboration')
        ? () => {
            void this.handleLoadOlderHistory();
          }
        : undefined,
      IsLoadingOlderHistory: this.isLoadingOlderHistory,
      OlderHistoryHint: this.formatActiveOlderHistoryHint(),
      OnResolveParticipantAvatar: this.callbacks.OnResolveParticipantAvatar,
      ProviderRendererRegistry: this.providerRendererRegistry ?? DefaultInboxProviderRendererRegistry,
      OnChannelEyebrowClick: (thread) => {
        if (!thread.ChannelTypeID) return false;
        if (InboxIdsEqual(this.streamState.ChannelTypeID, thread.ChannelTypeID)) {
          return false;
        }
        this.explicitDeepLinkThreadID = null;
        this.pinnedReadThreadIDInUnreadView = null;
        this.streamState = { ...this.streamState, ChannelTypeID: thread.ChannelTypeID, AccountID: null };
        this.persistStreamPrefs({ ChannelTypeID: thread.ChannelTypeID });
        this.ensureValidSelection();
        this.syncView(true);
        return true;
      },
    });

    const isNotificationDetailMode = Boolean(
      (selectedThread && IsNotificationThread(selectedThread)) ||
        this.data.NotificationDeepLinkUnavailable,
    );
    const activeDetailThread = isNotificationDetailMode ? null : selectedThread;

    const selectedAccount = activeDetailThread
      ? (this.data.Accounts.find((a) => InboxIdsEqual(a.ID, activeDetailThread.AccountID)) ?? null)
      : null;
    const selectedAccountAddress = selectedAccount?.AddressOrHandle ?? null;
    const selectedAccountAgentName = IsAgentOwnedAccount(selectedAccount)
      ? (selectedAccount?.AgentName ?? selectedAccount?.DisplayLabel ?? null)
      : null;

    this.ensureMessageActionsCurrent(activeDetailThread);
    const activeMessageActionOffers =
      activeDetailThread &&
      this.messageActionThreadKey !== null &&
      InboxIdsEqual(this.messageActionThreadKey, activeDetailThread.ID)
        ? this.messageActionOffers
        : [];

    if (this.readerPaneEl) {
      if (isNotificationDetailMode) {
        this.readerPaneEl.dataset['itemMode'] = 'notification';
        this.readerPaneEl.dataset['threadMode'] = 'email';
      } else {
        delete this.readerPaneEl.dataset['itemMode'];
        const selectedCaps = activeDetailThread
          ? ResolveThreadCapabilities(activeDetailThread, this.data.ChannelTypes)
          : null;
        this.readerPaneEl.dataset['threadMode'] =
          selectedCaps && IsChannelThreadedModel(selectedCaps)
            ? 'channel-thread'
            : selectedCaps && IsChatConversationModel(selectedCaps)
              ? 'chat'
              : 'email';
      }
    }
    if (this.detailHostEl) {
      this.detailHostEl.hidden = isNotificationDetailMode;
    }
    if (this.composerDockEl) {
      this.composerDockEl.hidden =
        isNotificationDetailMode || (this.threadDetailCtrl?.IsCustomDetailHidingComposer() ?? false);
    }
    if (this.notificationDetailHostEl) {
      this.notificationDetailHostEl.hidden = !isNotificationDetailMode;
      if (isNotificationDetailMode) {
        this.renderNotificationDetailPane(doc, selectedThread);
      } else {
        this.callbacks.OnRenderNotificationDetail?.(this.notificationDetailHostEl, null);
      }
    }
    this.applyLayoutStyles();

    const availableTags = this.collectAvailableWorkspaceTags();
    const isLoadingSelectedThread = Boolean(
      activeDetailThread &&
        !activeDetailThread.HydrationError &&
        activeDetailThread.IsHydrated !== true &&
        activeDetailThread.Messages.length === 0 &&
        (activeDetailThread.IsHydrated === false ||
          (this.data.LoadingThreadID != null &&
            InboxIdsEqual(this.data.LoadingThreadID, activeDetailThread.ID))),
    );
    this.threadDetailCtrl?.Update({
      Thread: activeDetailThread,
      LoadingThread: isLoadingSelectedThread,
      CurrentUserID: this.currentUserID,
      CurrentUserAddress: this.currentUserAddress,
      AccountAddress: selectedAccountAddress,
      AgentAccountName: selectedAccountAgentName,
      ChannelTypes: this.data.ChannelTypes,
      ProviderRendererRegistry: this.providerRendererRegistry ?? DefaultInboxProviderRendererRegistry,
      OnCustomDetailLayoutChange: (hideComposer) => {
        if (this.composerDockEl) {
          const currentSelected =
            this.data.Threads.find((t) => InboxIdsEqual(t.ID, this.streamState.SelectedThreadID)) ??
            null;
          const isNotif = Boolean(
            (currentSelected && IsNotificationThread(currentSelected)) ||
              this.data.NotificationDeepLinkUnavailable,
          );
          this.composerDockEl.hidden = isNotif || hideComposer;
        }
      },
      AvailableTags: availableTags,
      InternalDomains: this.data.Governance.EffectivePolicy.InternalDomains,
      TrustedImageSenders: this.layoutPrefs.TrustedImageSenders ?? [],
      OnTrustImageSender: (senderAddress) => this.handleTrustImageSender(senderAddress),
      OnMessageContextMenu: (thread, message, event) =>
        this.openMessageContextMenu(thread, message, event),
      BusyChatCollapseThreshold: this.streamState.BusyChatCollapseThreshold,
      HiddenUndoneMessageIDs: [...this.restoredUndoneMessageIds],
      OnCancelQueuedMessage: this.callbacks.OnCancelUndoOutbox
        ? (messageID) => this.handleCancelQueuedMessageById(messageID)
        : undefined,
      CancellingOutboxMessageIDs: [...this.cancellingOutboxIds],
      MessageActionOffers: activeMessageActionOffers,
      IsLoadingMessageActions: this.isLoadingMessageActions,
      ExecutingMessageActionOfferID: this.executingMessageActionOfferID,
      OnListMessageActions: this.callbacks.OnListMessageActions,
      OnExecuteMessageAction: this.callbacks.OnExecuteMessageAction
        ? (threadID, offer, messageID, inputs) =>
            this.handleExecuteMessageAction(threadID, offer, messageID ?? null, inputs)
        : undefined,
      OnExecuteThreadAction: (threadID, action) => {
        void this.executeThreadAction(threadID, action);
      },
      OnDetailInteraction: (threadID) => {
        this.scheduleInteractionMarkRead(threadID);
      },
      OnRetryHydrateThread: this.callbacks.OnRetryHydrateThread,
      OnOpenAttachModal: (thread) => this.attachModalCtrl?.Open(thread),
      OnLinkThreadToProject: this.callbacks.OnLinkThreadToProject,
      OnOpenProject: this.callbacks.OnOpenProject,
      OnOpenInClient: this.callbacks.OnOpenInClient,
      OnReplyToMessage: () => this.composerCtrl?.ExpandEmailComposer('reply'),
      OnQuoteMessage: (message, snippet) => {
        this.composerCtrl?.ExpandEmailComposer('reply');
        this.composerCtrl?.InsertQuotedMessage(message.SenderName, snippet);
      },
      OnNotifyInfo: (msg) => this.pushToast(msg, 'info'),
      HtmlEmailCanvasMode: this.layoutPrefs.HtmlEmailCanvasMode ?? 'match-theme',
      OnGetAttachmentContent: this.callbacks.OnGetAttachmentContent,
      OnGetAttachmentThumbnail: this.callbacks.OnGetAttachmentThumbnail,
      PlaybackCoordinator: this.mediaPlaybackCoordinator,
      ActivePreviewAttachmentKey: this.attachmentPreviewModalCtrl?.GetActiveAttachmentKey() ?? null,
      OnPreviewAttachment: (message, attachment) => {
        this.OpenAttachmentPreview(message, attachment);
      },
      OnToggleMessageReaction: this.callbacks.OnToggleMessageReaction,
      RecentReactionEmojis: this.layoutPrefs.RecentReactionEmojis ?? [],
      OnRecordRecentEmoji: (emoji) => {
        const nextRecents = RecordRecentEmoji(
          this.layoutPrefs.RecentReactionEmojis ?? [],
          emoji,
        );
        this.persistStreamPrefs({ RecentReactionEmojis: nextRecents });
        this.threadDetailCtrl?.Update({ RecentReactionEmojis: nextRecents });
      },
      OnRespondToMeetingInvite: this.callbacks.OnRespondToMeetingInvite
        ? (request) => this.handleRespondToMeetingInvite(request)
        : undefined,
      CalendarDataVersion: this.calendarDataVersion,
      OnCheckInviteConflicts: this.callbacks.OnCheckInviteConflicts,
      OnProposeNewTime: (_msg, slots) => {
        const lines = slots.slice(0, 3).map((slot) => `• ${slot.Label}`);
        const proposal =
          lines.length > 0
            ? `Hi — I have a scheduling conflict at that time. Would any of these alternative times work instead?\n${lines.join('\n')}`
            : 'Hi — I have a scheduling conflict at that time. Could we look at an alternative slot?';
        this.composerCtrl?.SetDraftBody(proposal, null, selectedThread?.ID ?? null);
        this.pushToast('Proposed alternative times added to your reply draft.', 'info');
      },
      OnResolveParticipantAvatar: this.callbacks.OnResolveParticipantAvatar,
      OnResolvePersonProfile: this.callbacks.OnResolvePersonProfile,
      OnComposeToPerson: (email, displayName) => {
        const applied = this.OpenComposeModal({
          To: [
            {
              Address: email,
              Name: displayName?.trim() || email,
              Role: 'To',
              IsExternal: false,
            },
          ],
        });
        if (!applied) {
          this.pushToast(
            `You already have a draft open — finish or close it to compose to ${displayName?.trim() || email}.`,
            'info',
          );
        }
      },
      OnConfirmSenderCandidate: this.callbacks.OnConfirmSenderCandidate
        ? (req) => this.handleConfirmSenderCandidate(req)
        : undefined,
      OnNotifyError: (msg) => this.pushToast(msg, 'error'),
      OnTriageThread: this.callbacks.OnTriageThread
        ? (threadID) => this.runTriageForThread(threadID)
        : undefined,
      OnExplainThreadTriage: this.callbacks.OnExplainThreadTriage,
      OnExecuteProviderAction: this.callbacks.OnExecuteProviderAction
        ? (request) => this.handleExecuteProviderAction(request)
        : undefined,
      OnOpenTriageSettings: () => this.rulesCtrl?.Open('ai'),
      OnSetThreadTags: this.callbacks.OnSetThreadTags
        ? (request) => this.handleSetThreadTags(request)
        : undefined,
      OnEditCancelledMessage: (thread, message) => this.handleEditCancelledMessage(thread, message),
      OnDiscardCancelledMessage: (thread, message) =>
        this.handleDiscardCancelledMessage(thread, message),
      OnResolveHovercard: this.callbacks.OnResolveHovercard,
      OnSaveRecordPreview: this.callbacks.OnSaveRecordPreview,
      OnOpenSemanticDocumentPreview: this.callbacks.OnOpenSemanticDocumentPreview,
      OnBeforeLinkFeedback: this.callbacks.OnBeforeLinkFeedback,
      OnAfterLinkFeedback: (args) => {
        this.callbacks.OnAfterLinkFeedback?.(args);
        if (args.Success) {
          const feedback = args.Feedback;
          if (feedback !== 'Correct') {
            this.data.Threads = this.data.Threads.map(thread =>
              InboxIdsEqual(thread.ID, selectedThread?.ID)
                ? ApplyInboxMentionFeedback(thread, args.LinkID, feedback) : thread);
            this.relatedContextBridge?.Invalidate();
            this.syncView(false);
          }
          this.pushToast(`Link ${args.Feedback.toLowerCase()}ed.`, 'info');
        } else {
          this.pushToast(`Failed to ${args.Feedback.toLowerCase()} entity link.`, 'error');
        }
      },
      OnSubmitLinkFeedback: this.callbacks.OnSubmitLinkFeedback,
      OnRecordOpenRequested: this.callbacks.OnRecordOpenRequested,
    });

    if (this.inlineThreadSlotEl) {
      this.inlineThreadSlotEl.hidden = isNotificationDetailMode;
      if (activeDetailThread) {
        this.populateAgentSlot(doc, this.inlineThreadSlotEl, 'InlineThreadSlot');
      } else {
        ClearEl(this.inlineThreadSlotEl);
      }
    }

    this.relatedContextBridge?.Sync(
      activeDetailThread?.ID ?? null,
      Boolean(this.layoutPrefs.InspectorCollapsed) || isNotificationDetailMode,
      activeDetailThread ? CollectInboxRecordLinks(activeDetailThread) : [],
    );

    const requireExternalConfirm = this.resolveRequireExternalConfirmation();
    const undoSendDelaySeconds = this.layoutPrefs.UndoSendDelaySeconds ?? 0;

    this.composerCtrl?.Update({
      Thread: activeDetailThread,
      Governance: this.data.Governance,
      CurrentUserAddress: this.currentUserAddress,
      AccountAddress: selectedAccountAddress,
      ChannelTypes: this.data.ChannelTypes,
      RecipientCandidates: this.data.RecipientCandidates,
      OnSearchRecipients: this.callbacks.OnSearchRecipients,
      DefaultEmailReplyMode: this.layoutPrefs.DefaultEmailReplyMode ?? 'reply',
      AlwaysShowEmailComposer: Boolean(this.layoutPrefs.AlwaysShowEmailComposer),
      RequireExternalConfirmation: requireExternalConfirm,
      UndoSendDelaySeconds: undoSendDelaySeconds,
      IsExpanded: this.isComposerExpanded,
      OnToggleExpanded: (expanded) => {
        this.isComposerExpanded = expanded;
        if (this.readerPaneEl) {
      this.readerPaneEl.dataset['readingWidth'] = this.layoutPrefs.ReadingPaneWidth ?? 'full';
    }
    this.applyComposerLayoutStyles();
        this.composerCtrl?.Update({ IsExpanded: expanded });
      },
      CustomHeightPx: this.composerCustomHeightPx,
      OnResizeHeight: (heightPx) => {
        this.composerCustomHeightPx = heightPx;
        if (this.readerPaneEl) {
      this.readerPaneEl.dataset['readingWidth'] = this.layoutPrefs.ReadingPaneWidth ?? 'full';
    }
    this.applyComposerLayoutStyles();
      },
      OnReplyQueuedDraft: (draft) => {
        this.latestQueuedDraft = { Source: 'reply', Draft: draft };
      },
      OnSupersededDraftSent: (sourceDraftMessageID) => {
        void this.cleanupSupersededDraft(sourceDraftMessageID);
      },
      OnDraftResentInPlace: (draftMessageID, result) => {
        this.handleDraftResentInPlace(draftMessageID, result);
      },
      OnBeforeReplySend: this.callbacks.OnBeforeReplySend,
      OnAfterReplySend: (args) => {
        const queuedDraft =
          this.latestQueuedDraft?.Source === 'reply' ? this.latestQueuedDraft.Draft : null;
        this.latestQueuedDraft = null;
        this.callbacks.OnAfterReplySend?.(args);
        if (args.Result.Success) {
          const capturedDraft =
            queuedDraft ?? this.buildReplyDraftFromSubmission(args.Payload);
          this.handleSendSuccessToast(
            args.Result,
            args.Payload.Subject,
            args.Payload.Recipients.map((r) => r.Address).join(', '),
            capturedDraft,
          );
        }
      },
      OnSendReply: this.callbacks.OnSendReply,
      OnSendDraft: this.callbacks.OnSendDraft,
      OnPreviewAudience: this.callbacks.OnPreviewAudience,
      OnBeforeDraftReply: this.callbacks.OnBeforeDraftReply,
      OnAfterDraftReply: this.callbacks.OnAfterDraftReply,
      OnDraftReply: this.callbacks.OnDraftReply,
    });

    // Re-anchor chat stream scroll AFTER composer dock has finished sizing so final messages are never cut off.
    this.threadDetailCtrl?.EnsureChatAnchoredAtBottom();

    if (this.rightRailSlotEl) {
      this.populateAgentSlot(doc, this.rightRailSlotEl, 'RightRailSlot');
    }

    // Update persistent modal controllers WITHOUT resetting IsOpen or in-progress drafts!
    const activeAccounts = this.data.Accounts.filter((a) => a.IsActive);
    this.composeModalCtrl?.Update({
      Accounts: activeAccounts,
      ChannelTypes: this.data.ChannelTypes,
      ActiveChannelTypeID: this.streamState.ChannelTypeID,
      DefaultAccountID: this.streamState.AccountID,
      RecipientCandidates: this.data.RecipientCandidates,
      Governance: this.data.Governance,
      RequireExternalConfirmation: requireExternalConfirm,
      UndoSendDelaySeconds: undoSendDelaySeconds,
      OnClose: (abandonedSourceDraftMessageID) => {
        if (abandonedSourceDraftMessageID) {
          this.restoredUndoneMessageIds.delete(abandonedSourceDraftMessageID.toLowerCase());
          this.syncView(false);
        }
      },
      OnComposeQueuedDraft: (draft) => {
        this.latestQueuedDraft = { Source: 'compose', Draft: draft };
      },
      OnSupersededDraftSent: (sourceDraftMessageID) => {
        void this.cleanupSupersededDraft(sourceDraftMessageID);
      },
      OnDraftResentInPlace: (draftMessageID, result) => {
        this.handleDraftResentInPlace(draftMessageID, result);
      },
      OnBeforeSendMessage: this.callbacks.OnBeforeSendMessage,
      OnAfterSendMessage: (args) => {
        const queuedDraft =
          this.latestQueuedDraft?.Source === 'compose' ? this.latestQueuedDraft.Draft : null;
        this.latestQueuedDraft = null;
        this.callbacks.OnAfterSendMessage?.(args);
        if (args.Result.Success) {
          const capturedDraft =
            queuedDraft ?? this.buildComposeDraftFromSubmission(args.Payload);
          this.handleSendSuccessToast(
            args.Result,
            args.Payload.Subject,
            args.Payload.To.map((r) => r.Address).join(', '),
            capturedDraft,
          );
        }
      },
      OnSendMessage: this.callbacks.OnSendMessage,
      OnSendDraft: this.callbacks.OnSendDraft,
      OnPreviewAudience: this.callbacks.OnPreviewAudience,
      OnSearchRecipients: this.callbacks.OnSearchRecipients,
    });

    const hostPluginHandler = this.callbacks.OnRegisterDownstreamPlugin;
    this.channelRegistryCtrl?.Update({
      ChannelTypes: this.data.ChannelTypes,
      Accounts: this.data.Accounts,
      OnSyncAccount: this.callbacks.OnSyncAccount
        ? (accountID) => this.handleSyncSingleAccount(accountID)
        : undefined,
      OnLoadOlderHistory: this.callbacks.OnLoadOlderHistory
        ? (accountID) => this.handleLoadOlderHistory(accountID)
        : undefined,
      OnListAccountFolders: this.callbacks.OnListAccountFolders,
      OnUpdateAccountSyncPolicy: this.callbacks.OnUpdateAccountSyncPolicy
        ? (req) => this.handleUpdateAccountSyncPolicy(req)
        : undefined,
      OnListDiscoverableChannels: this.callbacks.OnListDiscoverableChannels,
      OnUpdateChannelSubscription: this.callbacks.OnUpdateChannelSubscription
        ? (req) => this.handleUpdateChannelSubscription(req)
        : undefined,
      OnOpenConnectedAccounts: this.callbacks.OnOpenConnectedAccountsRequested,
      OnConnectAccount: this.callbacks.OnConnectAccountRequested,
      OnReconnectAccount: this.callbacks.OnReconnectAccountRequested,
      OnRegisterDownstreamPlugin: hostPluginHandler
        ? async (plugin) => {
            const res = await hostPluginHandler(plugin);
            if (res && res.Success === false) {
              this.pushToast(res.ErrorMessage ?? 'Failed to register channel plugin.', 'error');
              return res;
            }
            const added = res?.Plugin ?? plugin;
            this.data.ChannelTypes = [...this.data.ChannelTypes, added];
            this.pushToast(
              `Registered channel plugin "${added.DisplayName}" (${added.DriverClass}).`,
              'success',
            );
            this.syncView(false);
            return { Success: true, Plugin: added };
          }
        : undefined,
    });

    const openAttachThreadId = this.attachModalCtrl?.GetIsOpen()
      ? this.attachModalCtrl.GetThreadID()
      : null;
    const refreshedAttachThread = openAttachThreadId
      ? (this.data.Threads.find((t) => InboxIdsEqual(t.ID, openAttachThreadId)) ?? null)
      : undefined;

    this.attachModalCtrl?.Update({
      ...(openAttachThreadId && (refreshedAttachThread !== null || !this.data.IsLoading)
        ? { Thread: refreshedAttachThread }
        : {}),
      Sinks: this.data.PromotionSinks,
      Targets: this.data.PromotionTargets,
      OnBeforeAttach: this.callbacks.OnBeforeAttach,
      OnAfterAttach: (args) => {
        this.callbacks.OnAfterAttach?.(args);
        if (args.Success) {
          this.pushToast(
            `${args.Submission.Mode} saved to ${args.Submission.TargetEntityName}.`,
            'success',
          );
        } else {
          this.pushToast(args.ErrorMessage ?? 'Failed to attach to record.', 'error');
        }
      },
      OnAttachToRecord: this.callbacks.OnAttachToRecord,
      OnSearchTargets: this.callbacks.OnSearchPromotionTargets,
    });

    this.viewsModalCtrl?.Update({
      Views: this.data.UserViews ?? [],
      ActiveViewID: this.streamState.ActiveUserViewID ?? null,
      Categories: this.data.Categories ?? [],
    });

    this.rulesCtrl?.Update({
      Rules: this.data.Rules,
      Governance: this.data.Governance,
      TriagePromptOptions: this.data.TriagePromptOptions,
      DraftPromptOptions: this.data.DraftPromptOptions,
      Threads: this.data.Threads,
      ChannelTypes: this.data.ChannelTypes,
      Accounts: this.data.Accounts,
      LayoutPrefs: this.layoutPrefs,
      Categories: this.data.Categories ?? [],
      TriageSteering: this.data.TriageSteering ?? '',
      LastPlanRevisionID: this.data.LastPlanRevisionID ?? null,
      OnLayoutChange: (patch) => this.changeLayout(patch),
      OnUndoDelayChange: (seconds) => {
        void this.handleUndoDelayChange(seconds);
      },
      OnResetLayout: () =>
        this.changeLayout({
          ...NormalizeInboxLayoutPrefs(null),
          UnreadOnly: this.layoutPrefs.UnreadOnly,
          HasAttachmentsOnly: this.layoutPrefs.HasAttachmentsOnly,
          ActiveView: this.layoutPrefs.ActiveView,
          ActiveUserViewID: this.layoutPrefs.ActiveUserViewID,
          ChannelTypeID: this.layoutPrefs.ChannelTypeID,
          HiddenCalendarSourceIDs: [...(this.layoutPrefs.HiddenCalendarSourceIDs ?? [])],
          SchedulingOpen: this.layoutPrefs.SchedulingOpen,
          SchedulingSubView: this.layoutPrefs.SchedulingSubView,
        }),
      OnSimulateTriagePlan: this.callbacks.OnSimulateTriagePlan,
      OnApplyTriagePlan: this.callbacks.OnApplyTriagePlan,
      OnRollbackTriagePlan: this.callbacks.OnRollbackTriagePlan
        ? async (revisionID) => {
            const res = await this.callbacks.OnRollbackTriagePlan!(revisionID);
            if (!this.isDestroyed) {
              if (res.Success) {
                this.pushToast('Restored previous triage plan.', 'success');
              } else if (res.ErrorMessage) {
                this.pushToast(res.ErrorMessage, 'error');
              }
            }
            return res;
          }
        : undefined,
      OnUpdateAccountSyncPolicy: this.callbacks.OnUpdateAccountSyncPolicy
        ? (req) => this.handleUpdateAccountSyncPolicy(req)
        : undefined,
      OnSaveTriageSteering: this.callbacks.OnSaveTriageSteering
        ? async (steering) => {
            const ok = await this.callbacks.OnSaveTriageSteering!(steering);
            if (ok) {
              this.data = { ...this.data, TriageSteering: steering };
              this.pushToast('AI triage preferences saved.', 'success');
            }
            return ok;
          }
        : undefined,
      OnBeforeRuleSave: this.callbacks.OnBeforeRuleSave,
      OnAfterRuleSave: (args) => {
        this.callbacks.OnAfterRuleSave?.(args);
        if (args.Success) {
          const idx = this.data.Rules.findIndex((r) => InboxIdsEqual(r.ID, args.Rule.ID));
          if (idx >= 0) this.data.Rules[idx] = args.Rule;
          else this.data.Rules = [...this.data.Rules, args.Rule];
          this.pushToast(`Saved Inbox rule "${args.Rule.Name}".`, 'success');
          this.renderLeftRail(doc);
        } else {
          this.pushToast(`Failed to save Inbox rule "${args.Rule.Name}".`, 'error');
        }
      },
      OnSaveRule: this.callbacks.OnSaveRule,
      OnBeforeGovernanceSave: this.callbacks.OnBeforeGovernanceSave,
      OnGovernanceResolved: (resolvedGov: InboxEffectiveGovernanceState) => {
        this.data.Governance = resolvedGov;
        this.streamState = {
          ...this.streamState,
          BusyChatCollapseThreshold: resolvedGov.EffectivePolicy.BusyChatCollapseThreshold,
        };
      },
      OnAfterGovernanceSave: (args) => {
        this.callbacks.OnAfterGovernanceSave?.(args);
        if (args.Success) {
          if (!this.callbacks.OnSaveGovernance) {
            // Standalone/demo mode without a server handler: reflect the clamped patch locally.
            this.data.Governance = {
              ...this.data.Governance,
              EffectivePolicy: { ...this.data.Governance.EffectivePolicy, ...args.Patch },
            };
          }
          this.pushToast('Governance settings updated.', 'success');
          this.syncView(false);
        } else {
          this.pushToast('Failed to save governance settings.', 'error');
        }
      },
      OnSaveGovernance: this.callbacks.OnSaveGovernance,
      OnRemoteSearch: this.callbacks.OnRemoteSearch,
      OnSelectSearchThread: (threadID) => {
        const previousThreadId = this.streamState.SelectedThreadID;
        const loaded = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
        this.pendingSelectedThreadID = loaded ? null : threadID;
        this.pendingScrollToThreadID = threadID;
        const nextView =
          loaded && !ThreadMatchesView(loaded, this.streamState.ActiveView)
            ? this.resolveViewForThread(loaded)
            : this.streamState.ActiveView;
        const baseState: InboxStreamFilterState = {
          ...this.streamState,
          ActiveView: nextView,
          ChannelTypeID: null,
          AccountID: null,
          SelectedThreadID: threadID,
        };
        this.streamState = loaded
          ? this.relaxStreamFiltersForDeepLinkedThread(baseState, loaded)
          : { ...baseState, ListFilterQuery: '' };
        if (loaded) {
          this.handleUserThreadSelectionChange(previousThreadId, threadID, 'pointer', false);
        } else {
          this.clearAutoMarkReadTimer();
        }
        this.syncView(true);
      },
      OnRecordOpenRequested: this.callbacks.OnRecordOpenRequested,
    });

    this.renderToasts();

    if (notifyHostIfChanged) {
      this.emitViewStateChangedIfNeeded();
    }
  }

  private isIntegratedSchedulingMode(): boolean {
    if (this.showSchedulingTab === false) {
      return false;
    }
    return Boolean(
      this.showSchedulingTab ||
        this.schedulingActive ||
        this.callbacks.OnSchedulingActiveChange,
    );
  }

  private hasSchedulingIntegration(): boolean {
    if (this.showSchedulingTab === false) {
      return false;
    }
    return this.isIntegratedSchedulingMode() || Boolean(this.callbacks.OnOpenScheduling);
  }

  private openInboxView(): void {
    const wasScheduling = this.schedulingActive;
    const wasCalendar = this.streamState.ActiveView === 'calendar';
    if (!wasScheduling && !wasCalendar) {
      return;
    }
    if (wasScheduling && this.controlledScheduling) {
      this.pendingControlledExitTarget = 'inbox';
      this.callbacks.OnSchedulingActiveChange?.(false, 'inbox');
      return;
    }
    this.schedulingActive = false;
    this.applyInboxViewTransition(wasScheduling, true);
  }

  private applyInboxViewTransition(wasScheduling: boolean, notifySchedulingExit = false): void {
    const wasCalendar = this.streamState.ActiveView === 'calendar';
    this.hasUserChangedView = true;
    if (wasCalendar) {
      const restoreUserViewId = this.lastNonCalendarUserViewID;
      const restoreIsCustom = this.lastNonCalendarUserViewIsCustom;
      this.streamState = {
        ...this.streamState,
        ActiveView: this.lastNonCalendarView,
        ActiveUserViewID: restoreUserViewId,
        ActiveUserViewIsCustom: restoreIsCustom,
        SelectedThreadID: this.lastNonCalendarThreadID ?? this.streamState.SelectedThreadID,
      };
      this.persistStreamPrefs({
        ActiveView: this.lastNonCalendarView,
        ActiveUserViewID: restoreUserViewId,
        SchedulingOpen: false,
      });
    }
    this.ensureValidSelection();
    if (wasScheduling && notifySchedulingExit) {
      this.callbacks.OnSchedulingActiveChange?.(false, 'inbox');
    }
    this.syncView(true);
  }

  private openSchedulingView(): void {
    if (!this.isIntegratedSchedulingMode()) {
      this.callbacks.OnOpenScheduling?.();
      return;
    }
    if (this.schedulingActive) {
      return;
    }
    if (this.controlledScheduling) {
      // Defer OnOpenScheduling side effect until the controlled host accepts via UpdateSchedulingActive(true) (Astra R4-M2).
      this.callbacks.OnSchedulingActiveChange?.(true);
      return;
    }
    // Intentionally do NOT set hasUserChangedView here so pending cold-boot hydration of the
    // underlying saved Inbox view / channel still flows into streamState until the user clicks Inbox/Calendar (Astra H3).
    this.schedulingActive = true;
    this.clearAutoMarkReadTimer();
    this.syncView(false);
    this.callbacks.OnSchedulingActiveChange?.(true);
    this.callbacks.OnOpenScheduling?.();
  }

  private computeTopbarRenderState(): {
    Fingerprint: string;
    RightFingerprint: string;
    IsSchedulingActive: boolean;
    IsCalendarView: boolean;
    IsInboxActive: boolean;
    HasCalendarIntegration: boolean;
    HasSchedulingIntegration: boolean;
    IsIntegratedScheduling: boolean;
    InboxUnread: number;
    ActiveAccountCount: number;
    CanCreateCalendarEvent: boolean;
    TodayCount: number;
  } {
    const activeAccountCount = this.data.Accounts.filter((a) => a.IsActive).length;
    const isSchedulingActive = this.schedulingActive;
    const isCalendarView = !isSchedulingActive && this.streamState.ActiveView === 'calendar';
    const isInboxActive = !isSchedulingActive && !isCalendarView;
    const hasCalendarIntegration =
      Boolean(this.callbacks.OnLoadCalendarEvents) ||
      Boolean(this.callbacks.OnLoadCalendarSources) ||
      this.calendarSources.length > 0 ||
      this.calendarEvents.length > 0 ||
      this.streamState.ActiveView === 'calendar';
    const hasSchedulingIntegration = this.hasSchedulingIntegration();
    const isIntegratedScheduling = this.isIntegratedSchedulingMode();
    const inboxUnread = this.getEffectiveViewCounts().InboxUnread;
    const now = this.calendarNow ?? new Date();
    const todayCount =
      !isSchedulingActive && hasCalendarIntegration && !isCalendarView
        ? ComputeMyDaySummary(this.myDayEvents, FormatCalendarDateKey(now), now).TotalTodayCount
        : 0;
    const hasWritableCalendar = this.calendarSources.some(
      (s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit && s.HealthStatus === 'Healthy',
    );
    const canCreateCalendarEvent = Boolean(this.callbacks.OnCreateCalendarEvent) && hasWritableCalendar;
    const rightFingerprint = JSON.stringify([
      isSchedulingActive,
      isCalendarView,
      hasCalendarIntegration,
      Boolean(this.layoutPrefs.ShowMyDayRail),
      todayCount,
      canCreateCalendarEvent,
      activeAccountCount === 0 || Boolean(this.data.LoadError),
      Boolean(this.data.LoadError),
    ]);
    const fingerprint = JSON.stringify([
      this.layoutPrefs.NavMode === 'hidden',
      isIntegratedScheduling,
      hasSchedulingIntegration,
      inboxUnread,
      rightFingerprint,
    ]);
    return {
      Fingerprint: fingerprint,
      RightFingerprint: rightFingerprint,
      IsSchedulingActive: isSchedulingActive,
      IsCalendarView: isCalendarView,
      IsInboxActive: isInboxActive,
      HasCalendarIntegration: hasCalendarIntegration,
      HasSchedulingIntegration: hasSchedulingIntegration,
      IsIntegratedScheduling: isIntegratedScheduling,
      InboxUnread: inboxUnread,
      ActiveAccountCount: activeAccountCount,
      CanCreateCalendarEvent: canCreateCalendarEvent,
      TodayCount: todayCount,
    };
  }

  private renderTopbar(doc: Document): void {
    if (!this.topbarHostEl) return;
    const state = this.computeTopbarRenderState();
    if (
      this.lastTopbarFingerprint === state.Fingerprint &&
      this.topbarHostEl.childElementCount > 0
    ) {
      return;
    }
    this.lastTopbarFingerprint = state.Fingerprint;

    const isSchedulingActive = state.IsSchedulingActive;
    const isCalendarView = state.IsCalendarView;
    const isInboxActive = state.IsInboxActive;
    const hasCalendarIntegration = state.HasCalendarIntegration;
    const hasSchedulingIntegration = state.HasSchedulingIntegration;
    const isIntegratedScheduling = state.IsIntegratedScheduling;
    const inboxUnread = state.InboxUnread;
    const structuralKey = `${hasCalendarIntegration}|${hasSchedulingIntegration}`;

    // Preserve topbar & switcher DOM across mode switches so keyboard focus stays intact
    // and Option C's CSS anchor morphing pill smoothly transitions between buttons (Astra M4).
    if (
      !this.topbarEl ||
      !this.topbarHostEl.contains(this.topbarEl) ||
      this.topbarStructuralKey !== structuralKey
    ) {
      if (this.isSettingsMenuOpen) {
        this.contextMenuCtrl?.Close(false);
      }
      this.topbarListeners.Clear();
      this.topbarRightListeners.Clear();
      ClearEl(this.topbarHostEl);
      this.topbarStructuralKey = structuralKey;
      this.lastTopbarRightFingerprint = null;
      this.topbarInboxModeBtn = null;
      this.topbarInboxCountEl = null;
      this.topbarCalendarModeBtn = null;
      this.topbarSchedulingModeBtn = null;
      this.topbarSettingsBtn = null;

      const topbar = CreateEl(doc, 'header', 'mj-inbox-topbar');
      const left = CreateEl(doc, 'div', 'mj-inbox-topbar-left');

      const restore = CreateEl(doc, 'div', 'mj-inbox-nav-restore');
      restore.dataset['testid'] = 'inbox-nav-collapsed-strip';
      const slim = CreateInboxIconButton(doc, 'fa-solid fa-bars', 'Restore slim rail', 'inbox-restore-slim-btn');
      const full = CreateInboxIconButton(doc, 'fa-solid fa-angles-right', 'Expand navigation', 'inbox-expand-nav-btn');
      this.topbarListeners.Add(slim, 'click', () => this.changeLayout({ NavMode: 'slim' }));
      this.topbarListeners.Add(full, 'click', () => this.changeLayout({ NavMode: 'full' }));
      restore.append(slim, full);
      this.topbarNavRestoreEl = restore;
      left.appendChild(restore);

      if (hasCalendarIntegration || hasSchedulingIntegration) {
        // Option C: Morphing Workspace Switcher Pill replaces redundant static "Inbox" title next to toggle.
        const modeSwitch = CreateEl(doc, 'nav', 'mj-cal-mode-switch');
        modeSwitch.setAttribute('aria-label', 'Workspace switcher');
        modeSwitch.dataset['testid'] = 'inbox-workspace-switcher';

        const inboxModeBtn = CreateBtn(doc, 'mj-cal-mode-btn', '', 'inbox-mode-inbox-btn');
        inboxModeBtn.setAttribute('aria-label', 'Inbox');
        inboxModeBtn.title = 'Inbox';
        const mailIcon = CreateEl(doc, 'i', 'fa-solid fa-envelope');
        mailIcon.setAttribute('aria-hidden', 'true');
        const inboxLabel = CreateEl(doc, 'span', 'mj-cal-mode-label', 'Inbox');
        const badge = CreateEl(doc, 'span', 'mj-cal-mode-count', '');
        badge.dataset['testid'] = 'inbox-mode-unread-badge';
        inboxModeBtn.append(mailIcon, inboxLabel, badge);
        this.topbarListeners.Add(inboxModeBtn, 'click', () => {
          this.openInboxView();
        });
        modeSwitch.appendChild(inboxModeBtn);
        this.topbarInboxModeBtn = inboxModeBtn;
        this.topbarInboxCountEl = badge;

        if (hasCalendarIntegration) {
          const calModeBtn = CreateBtn(doc, 'mj-cal-mode-btn', '', 'inbox-mode-calendar-btn');
          calModeBtn.setAttribute('aria-label', 'Calendar');
          calModeBtn.title = 'Calendar';
          const calIcon = CreateEl(doc, 'i', 'fa-regular fa-calendar');
          calIcon.setAttribute('aria-hidden', 'true');
          const calLabel = CreateEl(doc, 'span', 'mj-cal-mode-label', 'Calendar');
          calModeBtn.append(calIcon, calLabel);
          this.topbarListeners.Add(calModeBtn, 'click', () => {
            this.openCalendarView();
          });
          modeSwitch.appendChild(calModeBtn);
          this.topbarCalendarModeBtn = calModeBtn;
        }

        if (hasSchedulingIntegration) {
          const schedBtn = CreateBtn(doc, 'mj-cal-mode-btn', '', 'inbox-mode-scheduling-btn');
          schedBtn.setAttribute('aria-label', 'Scheduling');
          schedBtn.title = 'Scheduling';
          const schedIcon = CreateEl(doc, 'i', 'fa-regular fa-clock');
          schedIcon.setAttribute('aria-hidden', 'true');
          const schedLabel = CreateEl(doc, 'span', 'mj-cal-mode-label', 'Scheduling');
          schedBtn.append(schedIcon, schedLabel);
          this.topbarListeners.Add(schedBtn, 'click', () => {
            this.openSchedulingView();
          });
          modeSwitch.appendChild(schedBtn);
          this.topbarSchedulingModeBtn = schedBtn;
        }

        left.appendChild(modeSwitch);
      } else {
        // Standalone Inbox-only host without calendar integration keeps compact Inbox brand label.
        const brand = CreateEl(doc, 'div', 'mj-inbox-brand');
        const mark = CreateEl(doc, 'span', 'mj-inbox-brand-mark');
        const icon = CreateEl(doc, 'i', 'fa-solid fa-envelope');
        icon.setAttribute('aria-hidden', 'true');
        mark.appendChild(icon);
        brand.append(mark, CreateEl(doc, 'span', undefined, 'Inbox'));
        left.appendChild(brand);
      }

      const right = CreateEl(doc, 'div', 'mj-inbox-topbar-right');
      topbar.append(left, right);
      this.topbarHostEl.appendChild(topbar);
      this.topbarEl = topbar;
      this.topbarRightEl = right;
    }

    // Update persistent left-side switcher & nav-restore state in place
    if (this.topbarNavRestoreEl) {
      this.topbarNavRestoreEl.hidden = !isInboxActive || this.layoutPrefs.NavMode !== 'hidden';
    }
    if (this.topbarInboxModeBtn) {
      this.topbarInboxModeBtn.setAttribute('aria-pressed', String(isInboxActive));
      if (isInboxActive) {
        this.topbarInboxModeBtn.setAttribute('aria-current', 'page');
      } else {
        this.topbarInboxModeBtn.removeAttribute('aria-current');
      }
      this.topbarInboxModeBtn.setAttribute(
        'aria-label',
        inboxUnread > 0 ? `Inbox (${inboxUnread} unread)` : 'Inbox',
      );
    }
    if (this.topbarInboxCountEl) {
      this.topbarInboxCountEl.textContent = inboxUnread > 0 ? String(inboxUnread) : '';
      this.topbarInboxCountEl.hidden = inboxUnread <= 0;
    }
    if (this.topbarCalendarModeBtn) {
      this.topbarCalendarModeBtn.setAttribute('aria-pressed', String(isCalendarView));
      if (isCalendarView) {
        this.topbarCalendarModeBtn.setAttribute('aria-current', 'page');
      } else {
        this.topbarCalendarModeBtn.removeAttribute('aria-current');
      }
    }
    if (this.topbarSchedulingModeBtn) {
      if (isIntegratedScheduling) {
        this.topbarSchedulingModeBtn.setAttribute('aria-pressed', String(isSchedulingActive));
        if (isSchedulingActive) {
          this.topbarSchedulingModeBtn.setAttribute('aria-current', 'page');
        } else {
          this.topbarSchedulingModeBtn.removeAttribute('aria-current');
        }
      } else {
        this.topbarSchedulingModeBtn.removeAttribute('aria-pressed');
        this.topbarSchedulingModeBtn.removeAttribute('aria-current');
      }
    }

    // Refresh contextual right-side controls (My Day, + Compose / + New Event, Settings & Help menu)
    // only when right-side state actually changes so unread badge updates never tear down live buttons.
    const right = this.topbarRightEl;
    if (!right) return;
    if (this.lastTopbarRightFingerprint === state.RightFingerprint && right.childElementCount > 0) {
      return;
    }
    if (this.isSettingsMenuOpen) {
      this.contextMenuCtrl?.Close(false);
    }
    this.lastTopbarRightFingerprint = state.RightFingerprint;
    this.topbarRightListeners.Clear();
    ClearEl(right);

    const activeAccountCount = state.ActiveAccountCount;
    const canCreateCalendarEvent = state.CanCreateCalendarEvent;
    const todayCount = state.TodayCount;

    if (!isSchedulingActive && hasCalendarIntegration && !isCalendarView) {
      const myDayBtn = CreateBtn(doc, 'mj-cal-myday-toggle', '', 'inbox-my-day-toggle-btn');
      myDayBtn.setAttribute('aria-pressed', String(Boolean(this.layoutPrefs.ShowMyDayRail)));
      const myDayIcon = CreateEl(doc, 'i', 'fa-regular fa-calendar-check');
      myDayIcon.setAttribute('aria-hidden', 'true');
      myDayBtn.append(myDayIcon, CreateEl(doc, 'span', '', 'My Day'));
      if (todayCount > 0) {
        myDayBtn.appendChild(CreateEl(doc, 'span', 'mj-cal-myday-badge', `${todayCount} today`));
      }
      this.topbarRightListeners.Add(myDayBtn, 'click', () => this.ToggleMyDayRail());
      right.appendChild(myDayBtn);
    }

    // Contextual right-side primary CTA (+ Compose in Inbox, + New Event in Calendar; omitted cleanly in Scheduling)
    if (!isSchedulingActive) {
      if (isCalendarView) {
        const newEventCta = CreateBtn(doc, 'mj-inbox-btn-primary', '+ New Event', 'inbox-topbar-new-event-btn');
        newEventCta.disabled = !canCreateCalendarEvent || Boolean(this.data.LoadError);
        this.topbarRightListeners.Add(newEventCta, 'click', () => {
          this.calendarWorkspaceCtrl?.OpenCreateModal();
        });
        right.appendChild(newEventCta);
      } else {
        const composeBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '+ Compose', 'inbox-compose-btn');
        composeBtn.disabled = activeAccountCount === 0 || Boolean(this.data.LoadError);
        this.topbarRightListeners.Add(composeBtn, 'click', () => this.OpenComposeModal());
        right.appendChild(composeBtn);
      }
    }

    const govBtn = CreateInboxIconButton(
      doc,
      'fa-solid fa-gear',
      'Settings & help',
      'inbox-open-governance-btn',
    );
    govBtn.setAttribute('aria-haspopup', 'menu');
    govBtn.setAttribute('aria-expanded', 'false');
    govBtn.dataset['skipAutoMarkRead'] = 'true';
    this.topbarSettingsBtn = govBtn;
    this.topbarRightListeners.Add(govBtn, 'click', () => this.toggleSettingsMenu(govBtn));

    right.appendChild(govBtn);
  }

  private toggleSettingsMenu(triggerBtn: HTMLButtonElement): void {
    if (!this.contextMenuCtrl) return;
    if (this.isSettingsMenuOpen && this.contextMenuCtrl.GetIsOpen()) {
      this.contextMenuCtrl.Close(true);
      return;
    }
    const rect = triggerBtn.getBoundingClientRect();
    const win = triggerBtn.ownerDocument.defaultView;
    const anchorRight = rect.right > 0 ? rect.right : (win?.innerWidth || 1280) - 16;
    const anchorTop = rect.bottom > 0 ? rect.bottom + 6 : 52;
    this.isSettingsMenuOpen = true;
    triggerBtn.setAttribute('aria-expanded', 'true');
    this.contextMenuCtrl.Open({
      X: anchorRight,
      Y: anchorTop,
      AlignRightToX: true,
      AnchorTriggerEl: triggerBtn,
      AriaLabel: 'Settings and help',
      TestId: 'inbox-settings-menu',
      ReturnFocusEl: triggerBtn,
      OnClose: () => {
        this.isSettingsMenuOpen = false;
        this.topbarSettingsBtn?.setAttribute('aria-expanded', 'false');
      },
      Items: [
        {
          Kind: 'action',
          ID: 'preferences',
          Label: 'Preferences',
          IconClass: 'fa-solid fa-sliders',
          TestId: 'inbox-settings-menu-preferences',
          OnSelect: () => this.OpenSettings('display'),
        },
        { Kind: 'separator', ID: 'settings-menu-sep' },
        {
          Kind: 'action',
          ID: 'shortcuts',
          Label: 'Keyboard Shortcuts',
          IconClass: 'fa-regular fa-circle-question',
          ShortcutHint: '?',
          TestId: 'inbox-settings-menu-shortcuts',
          OnSelect: () => this.rulesCtrl?.Open('shortcuts'),
        },
      ],
    });
  }

  private buildLoadErrorState(doc: Document, errorMessage: string): HTMLElement {
    const box = CreateEl(doc, 'section', 'mj-inbox-onboarding');
    box.dataset['testid'] = 'inbox-load-error';
    box.setAttribute('role', 'alert');

    const iconWrap = CreateEl(doc, 'div', 'mj-inbox-onboarding-icon');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation');
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const title = CreateEl(doc, 'h2', 'mj-inbox-onboarding-title', 'Unable to load Inbox');
    const desc = CreateEl(doc, 'p', 'mj-inbox-onboarding-desc', errorMessage);
    box.append(iconWrap, title, desc);

    if (this.callbacks.OnRetryLoad) {
      const retryBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Retry', 'inbox-load-retry-btn');
      this.stateListeners.Add(retryBtn, 'click', () => {
        void this.callbacks.OnRetryLoad?.();
      });
      box.appendChild(retryBtn);
    }
    return box;
  }

  private buildZeroAccountsOnboarding(doc: Document): HTMLElement {
    const empty = CreateEl(doc, 'section', 'mj-inbox-onboarding');
    empty.dataset['testid'] = 'inbox-onboarding-empty';
    const iconWrap = CreateEl(doc, 'div', 'mj-inbox-onboarding-icon');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-envelope');
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const title = CreateEl(doc, 'h2', 'mj-inbox-onboarding-title', 'Welcome to Inbox');
    const desc = CreateEl(
      doc,
      'p',
      'mj-inbox-onboarding-desc',
      this.callbacks.OnConnectAccountRequested
        ? 'Connect your Microsoft 365, Google, or Slack account right here to start reading and replying from one calm workspace.'
        : 'Connect your email, messaging, or shared team accounts in My Connected Accounts to start reading and replying from one calm workspace.',
    );

    const actions = CreateEl(doc, 'div', 'mj-inbox-onboarding-actions');
    if (this.callbacks.OnConnectAccountRequested) {
      const cta = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-onboarding-connect-cta');
      const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plusIcon.setAttribute('aria-hidden', 'true');
      cta.append(plusIcon, doc.createTextNode('Connect Account'));
      this.stateListeners.Add(cta, 'click', () => {
        this.callbacks.OnConnectAccountRequested?.();
      });
      actions.appendChild(cta);

      if (this.callbacks.OnOpenConnectedAccountsRequested) {
        const manageBtn = CreateBtn(
          doc,
          'mj-inbox-btn-secondary',
          'Open My Connected Accounts',
          'inbox-onboarding-open-connected-accounts-btn',
        );
        this.stateListeners.Add(manageBtn, 'click', () => {
          this.callbacks.OnOpenConnectedAccountsRequested?.(
            new OpenConnectedAccountsRequestedEventArgs('EmptyOnboarding'),
          );
        });
        actions.appendChild(manageBtn);
      }
    } else {
      const cta = CreateBtn(
        doc,
        'mj-inbox-btn-primary',
        'Connect an Account in My Connected Accounts',
        'inbox-onboarding-connect-cta',
      );
      this.stateListeners.Add(cta, 'click', () => {
        this.callbacks.OnOpenConnectedAccountsRequested?.(
          new OpenConnectedAccountsRequestedEventArgs('EmptyOnboarding'),
        );
      });
      actions.appendChild(cta);
    }

    empty.append(iconWrap, title, desc, actions);
    return empty;
  }

  private collectAvailableWorkspaceTags(): string[] {
    const map = new Map<string, string>();
    for (const thread of this.data.Threads) {
      for (const raw of thread.Tags ?? []) {
        const cleaned = raw.trim();
        if (cleaned && !map.has(cleaned.toLowerCase())) {
          map.set(cleaned.toLowerCase(), cleaned);
        }
      }
    }
    for (const cat of this.data.Categories ?? []) {
      const cleaned = cat.Name?.trim();
      if (cleaned && !map.has(cleaned.toLowerCase())) {
        map.set(cleaned.toLowerCase(), cleaned);
      }
    }
    return [...map.values()].sort((a, b) => a.localeCompare(b));
  }

  private getEffectiveViewCounts(): InboxViewCounts & { InboxUnread: number } {
    if (this.data.ViewCounts) {
      const inboxUnread =
        typeof this.data.ViewCounts.InboxUnread === 'number' &&
        Number.isFinite(this.data.ViewCounts.InboxUnread)
          ? Math.max(0, this.data.ViewCounts.InboxUnread)
          : (ComputeViewCounts(this.getActiveAccountThreads()).InboxUnread ?? 0);
      return {
        Inbox: this.data.ViewCounts.Inbox,
        InboxUnread: inboxUnread,
        NeedsYou: this.data.ViewCounts.NeedsYou,
        Notifications: this.data.ViewCounts.Notifications,
        NotificationsUnread: this.data.ViewCounts.NotificationsUnread,
        Unread: this.data.ViewCounts.Unread,
        NeedsReply: this.data.ViewCounts.NeedsReply,
        Starred: this.data.ViewCounts.Starred,
        Snoozed: this.data.ViewCounts.Snoozed,
        Archive: this.data.ViewCounts.Archive,
        Sent: this.data.ViewCounts.Sent,
        Attachments: this.data.ViewCounts.Attachments ?? 0,
      };
    }
    const computed = ComputeViewCounts(this.getActiveAccountThreads());
    return {
      ...computed,
      InboxUnread: computed.InboxUnread ?? 0,
    };
  }

  private computeLeftRailFingerprint(): string {
    const navMode = this.layoutPrefs.NavMode;
    if (navMode === 'hidden') {
      return JSON.stringify(['hidden']);
    }
    const counts = this.getEffectiveViewCounts();
    const channels = this.data.ChannelTypes.filter((c) => c.IsActive).map((ch) => [
      ch.ID.trim().toLowerCase(),
      ch.DisplayName,
      ch.DriverClass,
      ch.Category,
      FormatFriendlySidebarChannelName(ch, this.data.Accounts),
    ]);
    const authoritativeUnreadByAccount = new Map<string, number>();
    if (this.data.ViewCounts?.AccountUnreadCounts) {
      for (const [acctKey, count] of Object.entries(this.data.ViewCounts.AccountUnreadCounts)) {
        const normalizedKey = acctKey.trim().toLowerCase();
        if (normalizedKey && typeof count === 'number' && Number.isFinite(count)) {
          authoritativeUnreadByAccount.set(normalizedKey, Math.max(0, Math.floor(count)));
        }
      }
    }
    const unreadByAccount = new Map<string, number>();
    for (const t of this.data.Threads) {
      if (!t.IsRead && t.Status !== 'Archived' && t.Status !== 'Trash') {
        const key = t.AccountID.trim().toLowerCase();
        unreadByAccount.set(key, (unreadByAccount.get(key) ?? 0) + 1);
      }
    }
    const accounts = this.data.Accounts.map((a) => {
      const key = a.ID.trim().toLowerCase();
      const loadedFolders = this.inlineFoldersByAccountId.get(key);
      const effectiveUnread = authoritativeUnreadByAccount.has(key)
        ? authoritativeUnreadByAccount.get(key)!
        : (unreadByAccount.get(key) ?? 0);
      return [
        key,
        a.ChannelTypeID.trim().toLowerCase(),
        a.DisplayLabel,
        a.AddressOrHandle,
        a.HealthStatus,
        a.IsActive,
        a.DriverClass,
        a.GroupLabel ?? '',
        a.IncludedFolders ?? [],
        a.AgentID ?? '',
        a.AgentName ?? '',
        effectiveUnread,
        this.inlineFoldersLoadingIds.has(key),
        this.inlineFoldersSavingIds.has(key),
        this.inlineFoldersErrorByAccountId.get(key) ?? '',
        loadedFolders ? loadedFolders.map((f) => [f.ID, f.Name, f.DisplayName, f.UnreadCount ?? 0]) : null,
      ];
    });
    const userViews = (this.data.UserViews ?? []).map((v) => [
      v.ID.trim().toLowerCase(),
      v.Name,
      v.IsStandard,
      v.StandardViewKey ?? '',
      v.IsCustom,
      v.SmartFilterEnabled,
    ]);
    const projects = (this.data.Projects ?? []).map((p) => {
      const pid = p.ID.trim().toLowerCase();
      let matchCount = 0;
      for (const t of this.data.Threads) {
        if ((t.Projects ?? []).some((tp) => InboxIdsEqual(tp.ProjectID, p.ID))) {
          matchCount++;
        }
      }
      return [pid, p.Name, p.Color ?? '', p.Icon ?? '', matchCount];
    });
    return JSON.stringify([
      navMode,
      NormalizeLeftRailExpandedState(this.layoutPrefs.LeftRailExpanded),
      this.streamState.ActiveView,
      (this.streamState.ActiveUserViewID ?? '').trim().toLowerCase(),
      (this.streamState.ProjectID ?? '').trim().toLowerCase(),
      projects,
      Boolean(this.callbacks.OnSaveUserView),
      userViews,
      (this.streamState.ChannelTypeID ?? '').trim().toLowerCase(),
      (this.streamState.AccountID ?? '').trim().toLowerCase(),
      this.streamState.UnreadOnly,
      Boolean(this.callbacks.OnConnectAccountRequested),
      Boolean(this.callbacks.OnSyncAllAccounts || this.callbacks.OnSyncAccount),
      Boolean(this.callbacks.OnUpdateAccountSyncPolicy),
      Boolean(this.callbacks.OnListAccountFolders),
      counts.Inbox,
      counts.InboxUnread,
      counts.NeedsYou ?? 0,
      counts.Notifications ?? 0,
      counts.NotificationsUnread ?? 0,
      counts.Unread ?? 0,
      counts.NeedsReply,
      counts.Starred,
      counts.Snoozed,
      counts.Archive,
      counts.Sent,
      counts.Attachments,
      counts.Trash ?? 0,
      Boolean(this.data.ShowConnectAccountsBanner),
      this.data.Rules.length,
      channels,
      accounts,
    ]);
  }

  private syncLeftRailSyncButtonState(): void {
    if (!this.syncAllBtnEl || !this.syncAllIconEl) return;
    const isBusy = this.isSyncingAccounts || Boolean(this.data.IsRefreshing);
    const hasActiveAccount = this.data.Accounts.some((a) => a.IsActive);
    const label = isBusy ? 'Syncing active accounts…' : 'Sync all active accounts';
    const iconClass = isBusy ? 'fa-solid fa-arrows-rotate fa-spin' : 'fa-solid fa-arrows-rotate';
    if (this.syncAllIconEl.className !== iconClass) {
      this.syncAllIconEl.className = iconClass;
    }
    this.syncAllBtnEl.disabled = isBusy || !hasActiveAccount;
    if (this.syncAllBtnEl.title !== label) {
      this.syncAllBtnEl.title = label;
    }
    if (this.syncAllBtnEl.getAttribute('aria-label') !== label) {
      this.syncAllBtnEl.setAttribute('aria-label', label);
    }
  }

  private renderLeftRail(doc: Document): void {
    if (!this.leftRailHostEl) return;
    const nextFingerprint = this.computeLeftRailFingerprint();
    if (this.lastLeftRailFingerprint === nextFingerprint) {
      this.syncLeftRailSyncButtonState();
      return;
    }
    this.lastLeftRailFingerprint = nextFingerprint;
    if (this.isRailSettingsMenuOpen) {
      this.contextMenuCtrl?.Close(false);
    }
    const prevRailScroll = this.leftRailHostEl.querySelector<HTMLElement>('.mj-inbox-rail-scroll');
    const prevRailScrollTop = prevRailScroll ? prevRailScroll.scrollTop : 0;
    const activeEl = doc.activeElement as HTMLElement | null;
    const focusInsideRail = Boolean(activeEl && this.leftRailHostEl.contains(activeEl));
    const savedFocusTestId = focusInsideRail ? (activeEl?.dataset?.['testid'] ?? null) : null;
    if (activeEl && activeEl !== doc.body && !focusInsideRail) {
      // User intentionally moved focus outside the rail — never steal focus back.
      this.pendingLeftRailFocusRestore = null;
    }

    this.clearSlimFlyoutCloseTimer();
    this.railListeners.Clear();
    this.syncAllBtnEl = null;
    this.syncAllIconEl = null;
    this.railSettingsBtn = null;
    ClearEl(this.leftRailHostEl);

    if (this.layoutPrefs.NavMode === 'hidden') return;
    if (this.layoutPrefs.NavMode === 'slim') {
      this.leftRailHostEl.appendChild(this.buildSlimRail(doc));
      return;
    }

    const rail = CreateEl(doc, 'aside', 'mj-inbox-rail');
    rail.setAttribute('aria-label', 'Inbox navigation');
    rail.style.width = `${this.layoutPrefs.NavWidth}px`;

    const viewsExpanded = this.isRailNodeExpanded('views');
    rail.appendChild(this.buildLeftRailHead(doc, viewsExpanded));

    const scroll = CreateEl(doc, 'div', 'mj-inbox-rail-scroll');
    if (viewsExpanded) {
      scroll.appendChild(this.buildViews(doc));
    }

    // Collapsible PROJECTS section directly beneath VIEWS
    const accessibleProjects = this.data.Projects ?? [];
    if (accessibleProjects.length > 0) {
      scroll.appendChild(this.buildProjectsFilterSection(doc, accessibleProjects));
    }

    // Dedicated collapsible Agent Inboxes section (excluded from Combined View unless selected)
    const activeAgentAccounts = GetAgentOwnedAccounts(this.data.Accounts).filter((a) => a.IsActive);
    if (activeAgentAccounts.length > 0) {
      scroll.appendChild(this.buildAgentInboxesSection(doc, activeAgentAccounts));
    }

    // CHANNELS section pinned near the bottom (margin-top: auto) above the compact footer
    const primaryChannels = this.getVisibleLeftRailChannels(
      this.data.ChannelTypes.filter((c) => c.Category !== 'OpenApp' && c.IsActive),
      false,
    );
    const openApps = this.getVisibleLeftRailChannels(
      this.data.ChannelTypes.filter((c) => c.Category === 'OpenApp' && c.IsActive),
      true,
    );
    const pendingFolderLoads: InboxAccountModel[] = [];
    const channelsSection = this.buildChannelsSection(doc, primaryChannels, openApps, pendingFolderLoads);
    if (channelsSection) {
      scroll.appendChild(channelsSection);
    }

    rail.appendChild(scroll);
    rail.appendChild(this.buildLeftRailFooter(doc));
    this.leftRailHostEl.appendChild(rail);
    if (prevRailScrollTop > 0) {
      scroll.scrollTop = prevRailScrollTop;
    }
    this.restoreLeftRailFocus(savedFocusTestId);
    if (pendingFolderLoads.length > 0) {
      queueMicrotask(() => {
        if (this.isDestroyed) return;
        for (const acct of pendingFolderLoads) {
          void this.loadInlineRailFolders(acct);
        }
      });
    }
  }

  private isFocusableRailControl(el: HTMLElement | null): el is HTMLElement {
    if (!el) return false;
    if ('disabled' in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) {
      return false;
    }
    return true;
  }

  private restoreLeftRailFocus(savedFocusTestId: string | null): void {
    if (!this.leftRailHostEl) return;
    const pending = this.pendingLeftRailFocusRestore;
    const primaryTestId = savedFocusTestId ?? pending?.TestId ?? null;
    if (!primaryTestId) return;

    const queryByTestId = (id: string): HTMLElement | null =>
      this.leftRailHostEl?.querySelector<HTMLElement>(
        `[data-testid="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`,
      ) ?? null;

    const target = queryByTestId(primaryTestId);
    if (this.isFocusableRailControl(target)) {
      target.focus({ preventScroll: true });
      if (pending && pending.TestId === primaryTestId) {
        this.pendingLeftRailFocusRestore = null;
      }
      return;
    }

    if (pending) {
      const stillSaving = Boolean(
        pending.AccountKey && this.inlineFoldersSavingIds.has(pending.AccountKey),
      );
      if (stillSaving) {
        // Keep pending focus identity alive until the async mutation finishes and re-enables the control.
        return;
      }
      const fallback = pending.FallbackTestId ? queryByTestId(pending.FallbackTestId) : null;
      if (this.isFocusableRailControl(fallback)) {
        fallback.focus({ preventScroll: true });
      }
      this.pendingLeftRailFocusRestore = null;
    }
  }

  private buildLeftRailHead(doc: Document, viewsExpanded: boolean): HTMLElement {
    const railHead = CreateEl(doc, 'div', 'mj-inbox-rail-head');
    const viewsToggle = this.buildSectionToggleButton(
      doc,
      'Views',
      'views',
      viewsExpanded,
      'inbox-rail-toggle-section-views',
    );
    const collapseBtn = this.navModeButton(
      doc,
      'slim',
      'fa-solid fa-angles-left',
      'Collapse navigation',
      'inbox-slim-nav-btn',
    );
    railHead.append(viewsToggle, collapseBtn);
    return railHead;
  }

  private buildSectionToggleButton(
    doc: Document,
    label: string,
    nodeKey: string,
    expanded: boolean,
    testId: string,
  ): HTMLButtonElement {
    const toggleBtn = CreateBtn(doc, 'mj-inbox-rail-section-toggle', '', testId);
    toggleBtn.setAttribute('aria-expanded', String(expanded));
    const chevron = CreateEl(doc, 'i', 'fa-solid fa-chevron-down mj-inbox-rail-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    toggleBtn.append(chevron, CreateEl(doc, 'span', 'mj-inbox-rail-label', label));
    this.railListeners.Add(toggleBtn, 'click', () => this.toggleLeftRailNode(nodeKey));
    return toggleBtn;
  }

  private buildLeftRailFooter(doc: Document): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-rail-footer');
    footer.dataset['testid'] = 'inbox-rail-footer';

    if (this.callbacks.OnConnectAccountRequested) {
      const connectBtn = CreateBtn(
        doc,
        'mj-inbox-rail-connect-btn',
        '',
        'inbox-rail-connect-account-btn',
      );
      if (!this.data.ShowConnectAccountsBanner) {
        connectBtn.setAttribute('data-mj-tour-anchor', 'comm.inbox-connect-accounts');
      }
      const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plusIcon.setAttribute('aria-hidden', 'true');
      connectBtn.append(plusIcon, CreateEl(doc, 'span', undefined, 'Connect'));
      this.railListeners.Add(connectBtn, 'click', () => {
        this.callbacks.OnConnectAccountRequested?.();
      });
      footer.appendChild(connectBtn);
    }

    const activeAccountCount = this.data.Accounts.filter(
      (a) => a.IsActive && a.AccountScope !== 'NativeVirtual',
    ).length;
    const tooltip = FormatLeftRailSettingsTooltip(activeAccountCount, this.data.Rules.length);
    const settingsBtn = CreateInboxIconButton(
      doc,
      'fa-solid fa-gear',
      tooltip,
      'inbox-rail-settings-btn',
    );
    settingsBtn.classList.add('mj-inbox-rail-settings-btn');
    settingsBtn.setAttribute('aria-haspopup', 'menu');
    settingsBtn.setAttribute('aria-expanded', 'false');
    settingsBtn.dataset['skipAutoMarkRead'] = 'true';
    this.railSettingsBtn = settingsBtn;
    this.railListeners.Add(settingsBtn, 'click', () => this.toggleRailSettingsMenu(settingsBtn));
    footer.appendChild(settingsBtn);

    return footer;
  }

  private toggleRailSettingsMenu(triggerBtn: HTMLButtonElement): void {
    if (!this.contextMenuCtrl) return;
    if (this.isRailSettingsMenuOpen && this.contextMenuCtrl.GetIsOpen()) {
      this.contextMenuCtrl.Close(true);
      return;
    }
    const rect = triggerBtn.getBoundingClientRect();
    const win = triggerBtn.ownerDocument.defaultView;
    const anchorRight = rect.right > 0 ? rect.right : 240;
    const anchorBottom = rect.top > 0 ? rect.top - 6 : (win?.innerHeight || 800) - 52;
    const activeAccountCount = this.data.Accounts.filter(
      (a) => a.IsActive && a.AccountScope !== 'NativeVirtual',
    ).length;
    const items: InboxContextMenuItem[] = [
      {
        Kind: 'action',
        ID: 'accounts',
        Label: 'Accounts & Plugins',
        IconClass: 'fa-solid fa-plug',
        BadgeText: `${activeAccountCount} active`,
        TestId: 'inbox-open-accounts-btn',
        OnSelect: () => this.OpenChannelRegistry(),
      },
      {
        Kind: 'action',
        ID: 'rules',
        Label: 'Rules & Governance',
        IconClass: 'fa-solid fa-sliders',
        BadgeText: `${this.data.Rules.length} ${this.data.Rules.length === 1 ? 'rule' : 'rules'}`,
        TestId: 'inbox-open-rules-btn',
        OnSelect: () => this.OpenRulesModal(),
      },
      { Kind: 'separator', ID: 'rail-settings-sep' },
      {
        Kind: 'action',
        ID: 'preferences',
        Label: 'Display & Preferences',
        IconClass: 'fa-solid fa-gear',
        TestId: 'inbox-rail-settings-preferences',
        OnSelect: () => this.OpenSettings('display'),
      },
    ];
    if (this.callbacks.OnSaveUserView || (this.data.UserViews && this.data.UserViews.length > 0)) {
      items.push({
        Kind: 'action',
        ID: 'custom-views',
        Label: 'Manage Custom Views',
        IconClass: 'fa-solid fa-filter',
        TestId: 'inbox-rail-settings-custom-views',
        OnSelect: () => this.OpenAdvancedViewsModal(),
      });
    }
    this.isRailSettingsMenuOpen = true;
    triggerBtn.setAttribute('aria-expanded', 'true');
    this.contextMenuCtrl.Open({
      X: anchorRight,
      Y: anchorBottom,
      AlignRightToX: true,
      AlignBottomToY: true,
      AnchorTriggerEl: triggerBtn,
      AriaLabel: 'Accounts, rules, and settings',
      TestId: 'inbox-rail-settings-menu',
      ReturnFocusEl: triggerBtn,
      OnClose: () => {
        this.isRailSettingsMenuOpen = false;
        this.railSettingsBtn?.setAttribute('aria-expanded', 'false');
      },
      Items: items,
    });
  }

  private isRailNodeExpanded(nodeKey: string): boolean {
    return IsLeftRailNodeExpanded(this.layoutPrefs.LeftRailExpanded, nodeKey);
  }

  private toggleLeftRailNode(nodeKey: string): void {
    const nextExpanded = ToggleLeftRailNode(this.layoutPrefs.LeftRailExpanded, nodeKey);
    this.changeLayout({ LeftRailExpanded: nextExpanded });
  }

  private renderLeftRailIfMounted(): void {
    if (this.isDestroyed || !this.container || !this.rootEl) return;
    this.renderLeftRail(this.container.ownerDocument);
  }

  private clearInlineFolderState(): void {
    for (const key of this.inlineFolderLoadSeqByAccountId.keys()) {
      this.inlineFolderLoadSeqByAccountId.set(
        key,
        (this.inlineFolderLoadSeqByAccountId.get(key) ?? 0) + 1,
      );
    }
    this.inlineFoldersByAccountId.clear();
    this.inlineFoldersLoadingIds.clear();
    this.inlineFoldersSavingIds.clear();
    this.inlineFoldersErrorByAccountId.clear();
    this.inlineFolderPolicyRevByAccountId.clear();
    this.inlineFolderPolicyWritesInFlight.clear();
    this.accountPolicyReconciler.Clear();
    this.pendingLeftRailFocusRestore = null;
  }

  private buildViews(doc: Document, options?: { ForceExpandAll?: boolean }): HTMLElement {
    const counts = this.getEffectiveViewCounts();
    const hasTrashCapableAccount = HasTrashCapableAccount(this.data.Accounts, this.data.ChannelTypes);
    const viewsWrap = CreateEl(doc, 'div', 'mj-inbox-rail-views-body');
    viewsWrap.dataset['testid'] = 'inbox-rail-views-section';

    const primaryList = CreateEl(doc, 'ul', 'mj-inbox-rail-list');
    for (const viewKey of INBOX_PRIMARY_VIEW_ORDER) {
      primaryList.appendChild(this.buildViewItemRow(doc, viewKey, counts));
    }
    viewsWrap.appendChild(primaryList);

    const secondaryViews = INBOX_SECONDARY_VIEW_ORDER.filter(
      (viewKey) => viewKey !== 'trash' || hasTrashCapableAccount,
    );
    const customViews = (this.data.UserViews ?? []).filter((v) => v.IsCustom);
    const moreExpanded = options?.ForceExpandAll ? true : this.isRailNodeExpanded('moreViews');

    if (!options?.ForceExpandAll) {
      const moreToggle = CreateBtn(
        doc,
        'mj-inbox-rail-item mj-inbox-rail-more-toggle',
        '',
        'inbox-views-more-toggle',
      );
      moreToggle.setAttribute('aria-expanded', String(moreExpanded));
      const hasActiveHiddenSecondary =
        !moreExpanded &&
        (secondaryViews.some((v) => this.isStandardViewActive(v)) ||
          customViews.some(
            (cv) =>
              !this.streamState.ChannelTypeID &&
              InboxIdsEqual(this.streamState.ActiveUserViewID, cv.ID),
          ));
      if (hasActiveHiddenSecondary) {
        moreToggle.dataset['hasActiveChild'] = 'true';
      }
      const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
      const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-view-icon-slot');
      iconSlot.setAttribute('aria-hidden', 'true');
      const chev = CreateEl(
        doc,
        'i',
        moreExpanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down',
      );
      iconSlot.appendChild(chev);
      left.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', moreExpanded ? 'Less' : 'More'));
      moreToggle.appendChild(left);
      if (hasActiveHiddenSecondary) {
        moreToggle.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-more-dot'));
      }
      this.railListeners.Add(moreToggle, 'click', () => this.toggleLeftRailNode('moreViews'));
      viewsWrap.appendChild(moreToggle);
    }

    if (moreExpanded) {
      const secondaryList = CreateEl(doc, 'ul', 'mj-inbox-rail-list mj-inbox-rail-more-list');
      secondaryList.dataset['testid'] = 'inbox-views-more-list';
      for (const viewKey of secondaryViews) {
        secondaryList.appendChild(this.buildViewItemRow(doc, viewKey, counts));
      }
      for (const view of customViews) {
        secondaryList.appendChild(this.buildCustomViewItemRow(doc, view));
      }
      if (this.callbacks.OnSaveUserView || (this.data.UserViews && this.data.UserViews.length > 0)) {
        const manageLi = CreateEl(doc, 'li');
        const manageBtn = CreateBtn(
          doc,
          'mj-inbox-rail-item mj-inbox-rail-manage-views-btn',
          '',
          'inbox-views-advanced-btn',
        );
        const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
        const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-view-icon-slot');
        iconSlot.setAttribute('aria-hidden', 'true');
        iconSlot.appendChild(CreateEl(doc, 'i', 'fa-solid fa-sliders'));
        left.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', 'Manage Views'));
        manageBtn.appendChild(left);
        this.railListeners.Add(manageBtn, 'click', () => this.OpenAdvancedViewsModal());
        manageLi.appendChild(manageBtn);
        secondaryList.appendChild(manageLi);
      }
      viewsWrap.appendChild(secondaryList);
    }

    return viewsWrap;
  }

  private isStandardViewActive(viewKey: InboxViewKey): boolean {
    const activeCustomId = this.streamState.ActiveUserViewID ?? null;
    const matchingStdView = (this.data.UserViews ?? []).find(
      (v) => v.IsStandard && v.StandardViewKey === viewKey,
    );
    return viewKey === 'trash'
      ? this.streamState.ActiveView === 'trash'
      : !this.streamState.ChannelTypeID &&
          !this.streamState.AccountID &&
          ((Boolean(activeCustomId && matchingStdView && InboxIdsEqual(activeCustomId, matchingStdView.ID))) ||
            (!activeCustomId && this.streamState.ActiveView === viewKey));
  }

  private buildViewItemRow(
    doc: Document,
    viewKey: InboxViewKey,
    counts: InboxViewCounts,
  ): HTMLLIElement {
    const li = CreateEl(doc, 'li');
    const btn = CreateBtn(doc, 'mj-inbox-rail-item', '', `inbox-view-${viewKey}`);
    const matchingStdView = (this.data.UserViews ?? []).find(
      (v) => v.IsStandard && v.StandardViewKey === viewKey,
    );
    if (this.isStandardViewActive(viewKey)) {
      btn.setAttribute('aria-current', 'page');
    }
    const badge = ResolveRailViewBadge(viewKey, counts);
    if (badge.Title) {
      btn.title = badge.Title;
    }

    const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
    const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-view-icon-slot');
    iconSlot.setAttribute('aria-hidden', 'true');
    const icon = CreateEl(doc, 'i', `${INBOX_VIEW_ICONS[viewKey]} mj-inbox-rail-view-icon`);
    iconSlot.appendChild(icon);
    left.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', INBOX_VIEW_LABELS[viewKey]));
    btn.appendChild(left);

    if (badge.BadgeCount !== null) {
      const countEl = CreateEl(doc, 'span', 'mj-inbox-rail-count', String(badge.BadgeCount));
      if (badge.Emphasize) {
        countEl.dataset['emphasis'] = 'unread';
      }
      btn.appendChild(countEl);
    }

    this.railListeners.Add(btn, 'click', () => this.activateStandardView(viewKey, matchingStdView));
    li.appendChild(btn);
    return li;
  }

  private activateStandardView(viewKey: InboxViewKey, matchingStdView?: InboxUserViewModel): void {
    this.hasUserChangedView = true;
    this.pendingSelectedThreadID = null;
    const nextUserViewId = matchingStdView?.ID ?? null;
    let nextChannelId: string | null = null;
    let nextAccountId: string | null = null;
    if (viewKey === 'trash' && (this.streamState.ChannelTypeID || this.streamState.AccountID)) {
      const keepsFilter =
        GetTrashCapableAccounts(this.data.Accounts, this.data.ChannelTypes, {
          AccountID: this.streamState.AccountID,
          ChannelTypeID: this.streamState.ChannelTypeID,
        }).length > 0;
      if (keepsFilter) {
        nextChannelId = this.streamState.ChannelTypeID;
        nextAccountId = this.streamState.AccountID;
      }
    }
    this.streamState = {
      ...this.streamState,
      ActiveView: viewKey,
      ActiveUserViewID: nextUserViewId,
      ActiveUserViewIsCustom: false,
      ChannelTypeID: nextChannelId,
      AccountID: nextAccountId,
      HasAttachmentsOnly: false,
    };
    this.persistStreamPrefs({
      ActiveView: viewKey,
      ActiveUserViewID: nextUserViewId,
      ChannelTypeID: nextChannelId,
      HasAttachmentsOnly: false,
    });
    void this.callbacks.OnSelectUserView?.(matchingStdView ?? null);
    this.ensureValidSelection();
    this.syncView(true);
  }

  private buildCustomViewItemRow(doc: Document, view: InboxUserViewModel): HTMLLIElement {
    const li = CreateEl(doc, 'li');
    const btn = CreateBtn(doc, 'mj-inbox-rail-item', '', `inbox-custom-view-${view.ID}`);
    if (!this.streamState.ChannelTypeID && InboxIdsEqual(this.streamState.ActiveUserViewID, view.ID)) {
      btn.setAttribute('aria-current', 'page');
    }
    const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
    const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-view-icon-slot');
    iconSlot.setAttribute('aria-hidden', 'true');
    iconSlot.appendChild(CreateEl(doc, 'i', `${INBOX_CUSTOM_VIEW_ICON} mj-inbox-rail-view-icon`));
    left.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', view.Name));
    btn.appendChild(left);
    if (view.SmartFilterEnabled) {
      btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-pill', 'Smart'));
    }
    this.railListeners.Add(btn, 'click', () => this.selectUserView(view));
    li.appendChild(btn);
    return li;
  }

  private selectUserView(view: InboxUserViewModel): void {
    this.hasUserChangedView = true;
    this.pendingSelectedThreadID = null;
    const nextView = view.StandardViewKey ?? 'inbox';
    this.streamState = {
      ...this.streamState,
      ActiveView: nextView,
      ActiveUserViewID: view.ID,
      ActiveUserViewIsCustom: view.IsCustom,
      ChannelTypeID: null,
      AccountID: null,
    };
    this.persistStreamPrefs({
      ActiveView: nextView,
      ActiveUserViewID: view.ID,
      ChannelTypeID: null,
    });
    void this.callbacks.OnSelectUserView?.(view);
    this.ensureValidSelection();
    this.syncView(true);
  }

  private async handleSaveUserView(request: InboxSaveUserViewRequest): Promise<InboxSaveUserViewResult> {
    if (!this.callbacks.OnSaveUserView) {
      return { Success: false, ErrorMessage: 'Custom view saving is not configured.' };
    }
    const res = await this.callbacks.OnSaveUserView(request);
    if (res.Success && res.View) {
      const existing = [...(this.data.UserViews ?? [])];
      const idx = existing.findIndex((v) => InboxIdsEqual(v.ID, res.View!.ID));
      if (idx >= 0) existing[idx] = res.View;
      else existing.push(res.View);
      this.data = { ...this.data, UserViews: existing };
      this.pushToast(`Saved view "${res.View.Name}".`, 'success');
      this.syncView(false);
    }
    return res;
  }

  private async handleDeleteUserView(userViewID: string): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (!this.callbacks.OnDeleteUserView) {
      return { Success: false, ErrorMessage: 'Custom view deletion is not configured.' };
    }
    const res = await this.callbacks.OnDeleteUserView(userViewID);
    if (res.Success) {
      const remaining = (this.data.UserViews ?? []).filter((v) => !InboxIdsEqual(v.ID, userViewID));
      this.data = { ...this.data, UserViews: remaining };
      if (InboxIdsEqual(this.streamState.ActiveUserViewID, userViewID)) {
        this.streamState = { ...this.streamState, ActiveView: 'inbox', ActiveUserViewID: null, ActiveUserViewIsCustom: false };
        this.persistStreamPrefs({ ActiveView: 'inbox', ActiveUserViewID: null });
        void this.callbacks.OnSelectUserView?.(null);
      }
      this.pushToast('Custom view deleted.', 'info');
      this.syncView(true);
    }
    return res;
  }

  private async handleRespondToMeetingInvite(
    request: InboxRespondToMeetingInviteRequest,
  ): Promise<InboxRespondToMeetingInviteResult> {
    if (!this.callbacks.OnRespondToMeetingInvite) {
      return {
        Success: false,
        MessageID: request.MessageID,
        ErrorMessage: 'Meeting RSVP is unavailable.',
      };
    }
    const res = await this.callbacks.OnRespondToMeetingInvite(request);
    if ((res.Success || res.PropagatedToSource) && res.MeetingInvite) {
      const updatedInvite = res.MeetingInvite;
      let changed = false;
      const nextThreads = this.data.Threads.map((t) => {
        const hasMsg = t.Messages.some((m) => InboxIdsEqual(m.ID, request.MessageID));
        if (!hasMsg) return t;
        changed = true;
        const nextMessages = t.Messages.map((m) =>
          InboxIdsEqual(m.ID, request.MessageID) ? { ...m, MeetingInvite: updatedInvite } : m,
        );
        const latestInvite = [...nextMessages].reverse().find((m) => m.MeetingInvite)?.MeetingInvite ?? null;
        return {
          ...t,
          MeetingInvite: latestInvite,
          Messages: nextMessages,
        };
      });
      if (changed) {
        this.data = { ...this.data, Threads: nextThreads };
        this.syncView(false);
      }
      if (res.Warning) {
        this.pushToast(res.Warning, 'warning');
      } else {
        this.pushToast(`Meeting ${updatedInvite.MyResponseStatus.toLowerCase()}.`, 'success');
      }
    }
    return res;
  }

  private async handleConfirmSenderCandidate(
    request: InboxConfirmSenderCandidateRequest,
  ): Promise<InboxConfirmSenderCandidateResult> {
    if (!this.callbacks.OnConfirmSenderCandidate) {
      return { Success: false, ErrorMessage: 'Sender disambiguation is not configured.' };
    }
    const res = await this.callbacks.OnConfirmSenderCandidate(request);
    if (res.Success && res.FrontDoorContext) {
      this.data = {
        ...this.data,
        Threads: this.data.Threads.map((t) =>
          InboxIdsEqual(t.ID, request.ThreadID) ? { ...t, FrontDoorContext: res.FrontDoorContext } : t,
        ),
      };
      this.InvalidatePreviewCache();
      this.pushToast('Sender confirmed.', 'success');
      this.syncView(false);
    }
    return res;
  }

  private navModeButton(doc: Document, mode: InboxNavMode, icon: string, label: string, testId: string): HTMLButtonElement {
    const button = CreateInboxIconButton(doc, icon, label, testId);
    this.railListeners.Add(button, 'click', () => this.changeLayout({ NavMode: mode }));
    return button;
  }

  private buildSlimRail(doc: Document): HTMLElement {
    const rail = CreateEl(doc, 'aside', 'mj-inbox-slim');
    rail.dataset['testid'] = 'inbox-slim-rail';
    rail.setAttribute('aria-label', 'Slim inbox navigation');
    const icons = CreateEl(doc, 'div', 'mj-inbox-slim-icons');
    rail.appendChild(icons);
    const action = (name: string, icon: string, title: string, handler: () => void) => {
      const button = CreateInboxIconButton(doc, 'fa-solid fa-' + icon, title, 'inbox-slim-' + name);
      this.railListeners.Add(button, 'click', handler);
      icons.appendChild(button);
      return button;
    };
    const select = (view: InboxViewKey, unread: boolean) => {
      this.hasUserChangedView = true;
      this.pendingSelectedThreadID = null;
      this.streamState = {
        ...this.streamState,
        ActiveView: view,
        ActiveUserViewID: null,
        ActiveUserViewIsCustom: false,
        ChannelTypeID: null,
        AccountID: null,
        UnreadOnly: unread,
        HasAttachmentsOnly: false,
      };
      this.persistStreamPrefs({
        ActiveView: view,
        ActiveUserViewID: null,
        ChannelTypeID: null,
        UnreadOnly: unread,
        HasAttachmentsOnly: false,
      });
      void this.callbacks.OnSelectUserView?.(null);
      this.ensureValidSelection();
      this.syncView(true);
    };
    const compose = action('compose', 'pen-to-square', 'Compose', () => this.OpenComposeModal());
    compose.disabled = !this.data.Accounts.some(account => account.IsActive);
    const all = action('all', 'inbox', 'All inbox messages', () => select('inbox', false));
    const unread = action('unread', 'envelope', 'Unread', () => select('inbox', true));
    const flagged = action('flagged', 'star', 'Flagged', () => select('starred', false));
    const attachments = action('attachments', 'paperclip', 'Attachments', () => select('attachments', false));
    const state = this.streamState;
    all.setAttribute('aria-pressed', String(state.ActiveView === 'inbox' && !state.UnreadOnly && !state.ChannelTypeID));
    unread.setAttribute('aria-pressed', String(state.UnreadOnly));
    flagged.setAttribute('aria-pressed', String(state.ActiveView === 'starred'));
    attachments.setAttribute('aria-pressed', String(state.ActiveView === 'attachments'));
    if (HasTrashCapableAccount(this.data.Accounts, this.data.ChannelTypes)) {
      const trash = action('trash', 'trash-can', 'Deleted', () => select('trash', false));
      trash.setAttribute('aria-pressed', String(state.ActiveView === 'trash'));
    }
    this.addSlimFlyouts(doc, rail, icons);
    const slimChannels = this.getVisibleLeftRailChannels(
      this.data.ChannelTypes.filter((c) => c.IsActive),
      false,
    );
    for (const ch of slimChannels) {
      const chBtn = doc.createElement('button');
      chBtn.type = 'button';
      chBtn.className = 'mj-inbox-icon-btn mj-inbox-slim-vendor-btn';
      const label = FormatFriendlySidebarChannelName(ch, this.data.Accounts);
      chBtn.title = label;
      chBtn.setAttribute('aria-label', label);
      chBtn.dataset['testid'] = `inbox-slim-channel-${ch.ID}`;
      const isSelected = InboxIdsEqual(this.streamState.ChannelTypeID, ch.ID);
      chBtn.setAttribute('aria-pressed', String(isSelected));
      chBtn.appendChild(CreateVendorChannelIcon(doc, ResolveVendorIconKind(ch), 15));
      this.railListeners.Add(chBtn, 'click', () => {
        this.hasUserChangedView = true;
        this.pendingSelectedThreadID = null;
        const isNotif = IsNotificationsChannel(ch);
        const nextChannelId = isSelected ? null : ch.ID;
        this.streamState = {
          ...this.streamState,
          ...(isNotif && nextChannelId
            ? { ActiveView: 'inbox', ActiveUserViewID: null, ActiveUserViewIsCustom: false, HasAttachmentsOnly: false }
            : {}),
          ChannelTypeID: nextChannelId,
          AccountID: null,
        };
        this.persistStreamPrefs({
          ...(isNotif && nextChannelId ? { ActiveView: 'inbox', ActiveUserViewID: null, HasAttachmentsOnly: false } : {}),
          ChannelTypeID: nextChannelId,
        });
        this.ensureValidSelection();
        this.syncView(true);
      });
      icons.appendChild(chBtn);
    }
    action('rules', 'sliders', 'Rules', () => this.OpenRulesModal());
    action('settings', 'gear', 'Settings', () => this.OpenSettings('display'));
    if (this.callbacks.OnSyncAllAccounts || this.callbacks.OnSyncAccount) {
      const isBusy = this.isSyncingAccounts || Boolean(this.data.IsRefreshing);
      const syncBtn = CreateInboxIconButton(
        doc,
        isBusy ? 'fa-solid fa-arrows-rotate fa-spin' : 'fa-solid fa-arrows-rotate',
        isBusy ? 'Syncing active accounts…' : 'Sync all active accounts',
        'inbox-sync-all-btn',
      );
      syncBtn.disabled = isBusy || !this.data.Accounts.some((a) => a.IsActive);
      this.railListeners.Add(syncBtn, 'click', () => {
        void this.handleSyncAllAccounts();
      });
      this.syncAllBtnEl = syncBtn;
      this.syncAllIconEl = syncBtn.querySelector('i');
      icons.appendChild(syncBtn);
    }
    icons.append(
      this.navModeButton(doc, 'full', 'fa-solid fa-angles-right', 'Expand navigation', 'inbox-expand-nav-btn'),
      this.navModeButton(doc, 'hidden', 'fa-solid fa-angles-left', 'Hide navigation', 'inbox-hide-nav-btn'),
    );
    return rail;
  }

  private clearSlimFlyoutCloseTimer(): void {
    if (this.slimFlyoutCloseTimer !== null) {
      clearTimeout(this.slimFlyoutCloseTimer);
      this.slimFlyoutCloseTimer = null;
    }
  }

  private addSlimFlyouts(doc: Document, rail: HTMLElement, icons: HTMLElement): void {
    const flyout = CreateEl(doc, 'div', 'mj-inbox-nav-flyout');
    flyout.dataset['testid'] = 'inbox-nav-flyout';
    flyout.hidden = true;
    rail.appendChild(flyout);
    let active: HTMLButtonElement | null = null;
    let pinned = false;
    const dismiss = () => {
      this.clearSlimFlyoutCloseTimer();
      active?.setAttribute('aria-expanded', 'false');
      active = null;
      pinned = false;
      flyout.hidden = true;
    };
    const scheduleDismiss = () => {
      this.clearSlimFlyoutCloseTimer();
      this.slimFlyoutCloseTimer = setTimeout(() => {
        this.slimFlyoutCloseTimer = null;
        if (!pinned) dismiss();
      }, SLIM_FLYOUT_CLOSE_DELAY_MS);
    };
    const add = (key: string, icon: string, label: string, content: HTMLElement) => {
      const button = CreateInboxIconButton(doc, 'fa-solid fa-' + icon, label, 'inbox-slim-' + key);
      button.setAttribute('aria-expanded', 'false');
      const show = () => {
        dismiss();
        active = button;
        button.setAttribute('aria-expanded', 'true');
        flyout.hidden = false;
        flyout.replaceChildren(CreateEl(doc, 'strong', undefined, label), content);
      };
      this.railListeners.Add(button, 'mouseenter', () => {
        this.clearSlimFlyoutCloseTimer();
        if (!pinned) show();
      });
      this.railListeners.Add(button, 'click', () => {
        this.clearSlimFlyoutCloseTimer();
        if (pinned && button === active) {
          dismiss();
        } else {
          if (button !== active || flyout.hidden) show();
          pinned = true;
          content.querySelector('button')?.focus({ preventScroll: true });
        }
      });
      icons.appendChild(button);
    };
    add('views', 'list', 'Views', this.buildViews(doc, { ForceExpandAll: true }));
    const channels = this.getVisibleLeftRailChannels(
      this.data.ChannelTypes.filter(channel => channel.IsActive),
      false,
    );
    add('channels', 'folder-open', 'Channels & Folders', this.buildChannelSection(doc, '', channels));
    const accounts = CreateEl(doc, 'div', 'mj-inbox-account-list');
    for (const account of this.data.Accounts.filter((a) => a.IsActive)) {
      accounts.appendChild(this.buildAccountRow(doc, account, false));
    }
    if (this.callbacks.OnConnectAccountRequested) {
      const connectBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-rail-connect-account-btn');
      const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plusIcon.setAttribute('aria-hidden', 'true');
      connectBtn.append(plusIcon, doc.createTextNode('Connect Account'));
      this.railListeners.Add(connectBtn, 'click', () => {
        dismiss();
        this.callbacks.OnConnectAccountRequested?.();
      });
      accounts.appendChild(connectBtn);
    }
    const manage = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Manage accounts', 'inbox-open-accounts-btn');
    this.railListeners.Add(manage, 'click', () => { dismiss(); this.OpenChannelRegistry(); });
    accounts.appendChild(manage);
    add('accounts', 'users', 'Accounts', accounts);
    // Bridge hover across the slim rail & flyout popover so moving the mouse to "Manage accounts" stays open.
    this.railListeners.Add(rail, 'mouseenter', () => { this.clearSlimFlyoutCloseTimer(); });
    this.railListeners.Add(flyout, 'mouseenter', () => { this.clearSlimFlyoutCloseTimer(); });
    this.railListeners.Add(flyout, 'mouseleave', () => { if (!pinned) scheduleDismiss(); });
    this.railListeners.Add(rail, 'mouseleave', () => { if (!pinned) scheduleDismiss(); });
    // Keep the Channels flyout anchored while its nested Outlook picker receives pointer events.
    this.railListeners.Add(flyout, 'click', () => {
      this.clearSlimFlyoutCloseTimer();
      pinned = true;
    });
    this.railListeners.Add(doc, 'pointerdown', event => {
      if (event.target instanceof Element && event.target.closest('.mj-inbox-folder-flyout')) return;
      if (event.target instanceof Node && !rail.contains(event.target)) dismiss();
    });
    this.railListeners.Add(rail, 'keydown', event => {
      if ((event as KeyboardEvent).key === 'Escape') {
        active?.focus();
        dismiss();
      }
    });
  }

  private buildAccountRow(doc: Document, account: InboxAccountModel, showFolders: boolean): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-account');
    row.dataset['active'] = String(account.IsActive);
    const name = CreateEl(doc, 'span', 'mj-inbox-account-name', account.DisplayLabel || account.AddressOrHandle);
    name.title = account.AddressOrHandle;
    if (account.AddressOrHandle && account.DisplayLabel && account.AddressOrHandle !== account.DisplayLabel) {
      name.appendChild(CreateEl(doc, 'small', undefined, account.AddressOrHandle));
    }
    row.appendChild(name);
    if (this.callbacks.OnUpdateAccountSyncPolicy) {
      const button = CreateInboxIconButton(doc, account.IsActive ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash',
        (account.IsActive ? 'Hide ' : 'Show ') + name.title, 'inbox-rail-toggle-' + account.ID);
      button.setAttribute('aria-pressed', String(account.IsActive));
      this.railListeners.Add(button, 'click', () => {
        button.disabled = true;
        void this.handleUpdateAccountSyncPolicy({ AccountID: account.ID, IsActive: !account.IsActive })
          .finally(() => { button.disabled = false; });
      });
      row.appendChild(button);
    }
    if (showFolders && account.DriverClass === 'OutlookGraph') {
      const folders = CreateEl(doc, 'div', 'mj-inbox-account-folders');
      const names = account.IncludedFolders?.length ? account.IncludedFolders : ['Inbox'];
      folders.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip', names.length === 1 ? names[0] : names.length + ' selected'));
      if (this.callbacks.OnListAccountFolders && this.callbacks.OnUpdateAccountSyncPolicy) {
        const trigger = CreateBtn(doc, 'mj-inbox-link-btn', 'Folders ▾', 'inbox-rail-folders-' + account.ID);
        this.railListeners.Add(trigger, 'click', () => this.channelRegistryCtrl?.OpenFolders(account, trigger));
        folders.appendChild(trigger);
      }
      row.appendChild(folders);
    }
    return row;
  }

  private renderCollapsedListStrip(doc: Document): void {
    if (!this.listCollapsedStripHostEl) return;
    const visibleCount = this.layoutPrefs.ListCollapsed
      ? SelectVisibleThreads(this.getActiveAccountThreads(), this.streamState).length
      : 0;
    const nextFingerprint = JSON.stringify([
      this.layoutPrefs.ListCollapsed,
      this.streamState.ActiveView,
      visibleCount,
    ]);
    if (this.lastCollapsedListStripFingerprint === nextFingerprint) {
      return;
    }
    this.lastCollapsedListStripFingerprint = nextFingerprint;
    this.listStripListeners.Clear();
    ClearEl(this.listCollapsedStripHostEl);

    if (!this.layoutPrefs.ListCollapsed) {
      return;
    }

    const strip = CreateEl(doc, 'aside', 'mj-inbox-collapsed-strip');
    strip.setAttribute('aria-label', 'Collapsed thread list');
    strip.dataset['testid'] = 'inbox-list-collapsed-strip';

    const expandBtn = CreateBtn(doc, 'mj-inbox-pane-collapse-btn', '', 'inbox-expand-list-btn');
    expandBtn.title = 'Expand thread list';
    expandBtn.setAttribute('aria-label', 'Expand thread list');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-angles-right');
    icon.setAttribute('aria-hidden', 'true');
    expandBtn.appendChild(icon);
    this.listStripListeners.Add(expandBtn, 'click', () => this.changeLayout({ ListCollapsed: false }));

    strip.append(
      expandBtn,
      CreateEl(doc, 'span', 'mj-inbox-pill', String(visibleCount)),
      CreateEl(doc, 'span', 'mj-inbox-collapsed-strip-label', INBOX_VIEW_LABELS[this.streamState.ActiveView]),
    );
    this.listCollapsedStripHostEl.appendChild(strip);
  }

  private applyLayoutStyles(): void {
    const railEl = this.leftRailHostEl?.querySelector<HTMLElement>('.mj-inbox-rail');
    if (railEl) {
      railEl.style.width = `${this.layoutPrefs.NavWidth}px`;
    }
    if (this.navSplitterEl) {
      this.navSplitterEl.style.display = this.layoutPrefs.NavMode !== 'full' || this.layoutPrefs.ListCollapsed ? 'none' : '';
      this.navSplitterEl.setAttribute('aria-valuenow', String(this.layoutPrefs.NavWidth));
    }
    if (this.listHostEl) {
      this.listHostEl.style.display = this.layoutPrefs.ListCollapsed ? 'none' : 'flex';
      this.listHostEl.style.width = `${this.layoutPrefs.ListWidth}px`;
    }
    if (this.listSplitterEl) {
      this.listSplitterEl.style.display = this.layoutPrefs.ListCollapsed ? 'none' : '';
      this.listSplitterEl.setAttribute('aria-valuenow', String(this.layoutPrefs.ListWidth));
    }
    const isPreviewOpen = Boolean(this.attachmentPreviewModalCtrl?.GetIsOpen());
    const isPreviewFullWidth = isPreviewOpen && this.isAttachmentPreviewExpandedWidth;
    if (this.readerPaneEl) {
      this.readerPaneEl.hidden = isPreviewFullWidth;
      this.readerPaneEl.dataset['readingWidth'] = this.layoutPrefs.ReadingPaneWidth ?? 'full';
    }
    if (this.previewPaneHostEl) {
      this.previewPaneHostEl.hidden = !isPreviewOpen;
      this.previewPaneHostEl.dataset['expanded'] = String(isPreviewFullWidth);
      if (isPreviewFullWidth) {
        this.previewPaneHostEl.style.width = '';
      } else {
        const previewWidth =
          this.layoutPrefs.PreviewPaneWidth ?? DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX;
        this.previewPaneHostEl.style.width = `${previewWidth}px`;
      }
    }
    if (this.previewSplitterEl) {
      this.previewSplitterEl.style.display = isPreviewOpen && !isPreviewFullWidth ? '' : 'none';
      this.previewSplitterEl.setAttribute(
        'aria-valuenow',
        String(this.layoutPrefs.PreviewPaneWidth ?? DEFAULT_INBOX_PREVIEW_PANE_WIDTH_PX),
      );
    }
    const isNotificationMode = this.readerPaneEl?.dataset['itemMode'] === 'notification';
    const hideInspectorForPreview = isPreviewOpen || isNotificationMode;
    if (this.inspectorPaneEl) {
      this.inspectorPaneEl.hidden = this.layoutPrefs.InspectorCollapsed || hideInspectorForPreview;
      this.inspectorPaneEl.style.width = this.layoutPrefs.InspectorWidth + 'px';
    }
    if (this.inspectorSplitterEl) {
      this.inspectorSplitterEl.style.display =
        this.layoutPrefs.InspectorCollapsed || hideInspectorForPreview ? 'none' : '';
      this.inspectorSplitterEl.setAttribute('aria-valuenow', String(this.layoutPrefs.InspectorWidth));
    }
    this.applyComposerLayoutStyles();
  }

  private handleAttachmentPreviewOpenChange(isOpen: boolean): void {
    if (isOpen) {
      this.inspectorWasOpenBeforePreview = !this.layoutPrefs.InspectorCollapsed;
    } else {
      this.semanticPreviewOpen = false;
      this.isAttachmentPreviewExpandedWidth = false;
      this.attachmentPreviewModalCtrl?.Update({ IsExpandedWidth: false });
      this.inspectorWasOpenBeforePreview = false;
    }
    this.applyLayoutStyles();
    this.threadDetailCtrl?.Update({
      ActivePreviewAttachmentKey: this.attachmentPreviewModalCtrl?.GetActiveAttachmentKey() ?? null,
    });
  }

  private toggleAttachmentPreviewWidth(): void {
    this.isAttachmentPreviewExpandedWidth = !this.isAttachmentPreviewExpandedWidth;
    this.attachmentPreviewModalCtrl?.Update({
      IsExpandedWidth: this.isAttachmentPreviewExpandedWidth,
    });
    this.applyLayoutStyles();
  }

  private formatActiveOlderHistoryHint(): string | null {
    const activeSyncable = this.data.Accounts.filter(
      (a) => a.IsActive && a.DriverClass !== 'MJCollaboration',
    );
    if (activeSyncable.length === 0) return null;
    const days = activeSyncable.reduce((max, acct) => {
      const cap = acct.MaxSyncLookbackDays ?? 365;
      const configured = acct.SyncLookbackDays ?? DEFAULT_INBOX_SYNC_LOOKBACK_DAYS;
      return Math.max(max, Math.min(configured, cap));
    }, 0);
    if (days <= 0) return null;
    return days === 365 ? '1 year' : `${days}d`;
  }

  private async handleLoadOlderHistory(accountID?: string): Promise<InboxSyncAccountResult | void> {
    if (!this.callbacks.OnLoadOlderHistory || this.isLoadingOlderHistory) {
      return;
    }
    this.isLoadingOlderHistory = true;
    this.syncView(false);
    try {
      const res = await this.callbacks.OnLoadOlderHistory(accountID);
      if (this.isDestroyed) return res;
      if (res && typeof res === 'object' && 'Success' in res) {
        if (res.Success) {
          this.pushToast(
            res.SyncedMessages > 0
              ? `Loaded ${res.SyncedMessages} older message${res.SyncedMessages === 1 ? '' : 's'}.`
              : 'History is already up to date for your configured lookback window.',
            'info',
          );
        } else {
          this.pushToast(res.ErrorMessage || 'Failed to load older history.', 'error');
        }
      }
      return res;
    } catch (err) {
      if (!this.isDestroyed) {
        this.pushToast(err instanceof Error ? err.message : 'Failed to load older history.', 'error');
      }
    } finally {
      this.isLoadingOlderHistory = false;
      if (!this.isDestroyed) {
        this.syncView(false);
      }
    }
  }

  private applyComposerLayoutStyles(): void {
    if (this.readerPaneEl) {
      if (this.isComposerExpanded) {
        this.readerPaneEl.dataset['composerExpanded'] = 'true';
      } else {
        delete this.readerPaneEl.dataset['composerExpanded'];
      }
    }
    if (this.composerDockEl) {
      if (this.isComposerExpanded) {
        this.composerDockEl.style.height = '';
        this.composerDockEl.style.maxHeight = '';
      } else if (this.composerCustomHeightPx !== null) {
        this.composerDockEl.style.height = `${this.composerCustomHeightPx}px`;
        this.composerDockEl.style.maxHeight = '85%';
      } else {
        this.composerDockEl.style.height = '';
        this.composerDockEl.style.maxHeight = '';
      }
    }
  }

  private async handleSyncSingleAccount(accountID: string): Promise<InboxSyncAccountResult | void> {
    if (!this.callbacks.OnSyncAccount) return;
    const acct = this.data.Accounts.find((a) => InboxIdsEqual(a.ID, accountID));
    const label = acct?.DisplayLabel || acct?.AddressOrHandle || 'Account';
    const result = await this.callbacks.OnSyncAccount(accountID);
    if (this.isDestroyed) return result;
    if (result && typeof result === 'object' && 'Success' in result && !result.Success) {
      this.pushToast(result.ErrorMessage || `Failed to sync ${label}.`, 'error');
    }
    return result;
  }

  private async handleSyncAllAccounts(): Promise<void> {
    if (this.isSyncingAccounts || (!this.callbacks.OnSyncAllAccounts && !this.callbacks.OnSyncAccount)) {
      return;
    }
    const activeAccounts = this.data.Accounts.filter((a) => a.IsActive);
    if (activeAccounts.length === 0) return;

    this.isSyncingAccounts = true;
    this.syncLeftRailSyncButtonState();
    let failedCount = 0;
    let lastError: string | null = null;
    try {
      if (this.callbacks.OnSyncAllAccounts) {
        await this.callbacks.OnSyncAllAccounts();
      } else if (this.callbacks.OnSyncAccount) {
        for (const acct of activeAccounts) {
          if (this.isDestroyed) break;
          const res = await this.callbacks.OnSyncAccount(acct.ID);
          if (res && typeof res === 'object' && 'Success' in res && !res.Success) {
            failedCount++;
            lastError = res.ErrorMessage || `Failed to sync ${acct.DisplayLabel}`;
          }
        }
        if (!this.isDestroyed && failedCount > 0) {
          this.pushToast(lastError || `Synced with ${failedCount} error(s).`, 'error');
        }
      }
    } catch (err) {
      if (!this.isDestroyed) {
        this.pushToast(err instanceof Error ? err.message : 'Failed to sync accounts.', 'error');
      }
    } finally {
      this.isSyncingAccounts = false;
      if (!this.isDestroyed) {
        this.syncLeftRailSyncButtonState();
      }
    }
  }

  private resolveRequireExternalConfirmation(): boolean {
    return (
      Boolean(this.data.Governance.EffectivePolicy.RequireExternalSendConfirm) ||
      Boolean(this.layoutPrefs.RequireExternalConfirmation)
    );
  }

  private async handleUndoDelayChange(nextSeconds: number): Promise<void> {
    const clamped = Math.max(0, Math.min(120, Math.round(nextSeconds)));
    this.changeLayout({ UndoSendDelaySeconds: clamped });
    if (this.callbacks.OnSaveGovernance) {
      try {
        const res = await this.callbacks.OnSaveGovernance({ UndoWindowSeconds: clamped });
        if (!this.isDestroyed && res && typeof res === 'object' && res.Success && res.Governance) {
          this.data.Governance = res.Governance;
          this.syncView(false);
        }
      } catch {
        // Local layout preference remains applied even if user-tier governance save fails.
      }
    } else {
      this.data.Governance = {
        ...this.data.Governance,
        EffectivePolicy: {
          ...this.data.Governance.EffectivePolicy,
          UndoWindowSeconds: clamped,
        },
      };
      this.syncView(false);
    }
  }

  private getVisibleLeftRailChannels(
    channels: ReadonlyArray<InboxChannelTypeModel>,
    allowUnassignedOpenApp: boolean,
  ): InboxChannelTypeModel[] {
    return channels.filter((ch) => {
      if (IsNotificationsChannel(ch)) {
        return true;
      }
      const channelAccounts = this.data.Accounts.filter(
        (a) => InboxIdsEqual(a.ChannelTypeID, ch.ID) && !IsAgentOwnedAccount(a),
      );
      const activeChannelAccounts = channelAccounts.filter((a) => a.IsActive);
      if (activeChannelAccounts.length > 0) return true;
      return allowUnassignedOpenApp && ch.Category === 'OpenApp' && channelAccounts.length === 0;
    });
  }

  private changeLayout(patch: Partial<InboxWorkspaceLayoutPrefs>): void {
    this.UpdateLayoutPrefs(patch);
    this.emitLayoutChange();
  }

  private persistStreamPrefs(patch: Partial<InboxWorkspaceLayoutPrefs>): void {
    this.layoutPrefs = NormalizeInboxLayoutPrefs(patch, this.layoutPrefs);
    this.emitLayoutChange();
  }

  private applyHiddenCalendarSourcePrefs(
    sources: ReadonlyArray<CalendarSourceSummary>,
  ): CalendarSourceSummary[] {
    const hiddenSet = new Set(
      (this.layoutPrefs.HiddenCalendarSourceIDs ?? []).map((id) => id.trim().toLowerCase()),
    );
    return sources.map((source) => {
      const isHiddenByPref = hiddenSet.has(source.SourceID.trim().toLowerCase());
      return {
        ...source,
        Visible: isHiddenByPref ? false : source.Visible !== false,
      };
    });
  }

  private handleCalendarSourceVisibilityToggle(sourceId: string, visible: boolean): void {
    const normalizedId = sourceId.trim();
    if (!normalizedId) return;
    const targetLower = normalizedId.toLowerCase();
    this.calendarSources = this.calendarSources.map((source) =>
      source.SourceID.trim().toLowerCase() === targetLower
        ? { ...source, Visible: visible }
        : source,
    );
    const existingHidden = this.layoutPrefs.HiddenCalendarSourceIDs ?? [];
    const filtered = existingHidden.filter((id) => id.trim().toLowerCase() !== targetLower);
    const nextHidden = visible ? filtered : [...filtered, normalizedId];
    this.layoutPrefs = NormalizeInboxLayoutPrefs(
      { HiddenCalendarSourceIDs: nextHidden },
      this.layoutPrefs,
    );
    this.emitLayoutChange();
  }

  private emitLayoutChange(): void {
    this.callbacks.OnLayoutChange?.({ ...this.layoutPrefs });
  }

  private async handleUpdateChannelSubscription(
    request: InboxUpdateChannelSubscriptionRequest,
  ): Promise<InboxUpdateChannelSubscriptionResult> {
    if (!this.callbacks.OnUpdateChannelSubscription) {
      return { Success: false, AccountID: request.AccountID, ErrorMessage: 'Not supported.' };
    }
    let res: InboxUpdateChannelSubscriptionResult;
    try {
      res = await this.callbacks.OnUpdateChannelSubscription(request);
    } catch (error) {
      res = {
        Success: false,
        AccountID: request.AccountID,
        ErrorMessage: error instanceof Error ? error.message : 'Unable to update channel subscription.',
      };
    }
    if (this.isDestroyed) return res;
    if (res.Success) {
      const nextSub = res.Subscription ?? request.Subscription;
      const accounts = this.data.Accounts.map((account) =>
        InboxIdsEqual(account.ID, request.AccountID)
          ? { ...account, ChannelSubscription: nextSub }
          : account,
      );
      this.data = { ...this.data, Accounts: accounts };
      this.syncView(true);
      this.pushToast('Updated channel subscription settings.', 'success');
    } else {
      this.pushToast(res.ErrorMessage ?? 'Failed to update channel subscription.', 'error');
    }
    return res;
  }

  private async handleUpdateAccountSyncPolicy(
    request: InboxUpdateAccountSyncPolicyRequest,
  ): Promise<InboxUpdateAccountSyncPolicyResult> {
    if (!this.callbacks.OnUpdateAccountSyncPolicy) {
      return { Success: false, AccountID: request.AccountID, ErrorMessage: 'Not supported.' };
    }
    const acctKey = request.AccountID.trim().toLowerCase();
    const policyTicket = this.accountPolicyReconciler.BeginWrite(request);
    this.inlineFolderPolicyRevByAccountId.set(
      acctKey,
      (this.inlineFolderPolicyRevByAccountId.get(acctKey) ?? 0) + 1,
    );
    this.inlineFolderPolicyWritesInFlight.set(
      acctKey,
      (this.inlineFolderPolicyWritesInFlight.get(acctKey) ?? 0) + 1,
    );
    let res: InboxUpdateAccountSyncPolicyResult;
    try {
      res = await this.callbacks.OnUpdateAccountSyncPolicy(request);
    } catch (error) {
      res = {
        Success: false,
        AccountID: request.AccountID,
        ErrorMessage: error instanceof Error ? error.message : 'Unable to update account.',
      };
    } finally {
      this.accountPolicyReconciler.FinishWrite(policyTicket);
      const remaining = (this.inlineFolderPolicyWritesInFlight.get(acctKey) ?? 1) - 1;
      if (remaining <= 0) {
        this.inlineFolderPolicyWritesInFlight.delete(acctKey);
      } else {
        this.inlineFolderPolicyWritesInFlight.set(acctKey, remaining);
      }
    }
    if (this.isDestroyed) return res;
    if (res.Success) {
      this.inlineFolderPolicyRevByAccountId.set(
        acctKey,
        (this.inlineFolderPolicyRevByAccountId.get(acctKey) ?? 0) + 1,
      );
      const accounts = this.data.Accounts.map((account) =>
        InboxIdsEqual(account.ID, request.AccountID)
          ? this.accountPolicyReconciler.ApplyResponse(account, request, res, policyTicket)
          : account,
      );
      const prevActiveAccountSig = this.data.Accounts
        .filter((a) => a.IsActive)
        .map((a) => a.ID.trim().toLowerCase())
        .sort()
        .join(',');
      this.data = { ...this.data, Accounts: accounts };
      const nextActiveAccountSig = accounts
        .filter((a) => a.IsActive)
        .map((a) => a.ID.trim().toLowerCase())
        .sort()
        .join(',');
      if (prevActiveAccountSig !== nextActiveAccountSig) {
        this.scrubCalendarSessionState({
          ClearRenderedState: true,
          ResetLoadedFlag: true,
          ReloadIfVisible: false,
        });
      }
      this.clearHiddenChannelFilterIfNeeded();
      this.ensureValidSelection();
      this.syncView(true);
      if (typeof request.IsActive === 'boolean') {
        this.pushToast(request.IsActive ? 'Account shown in Inbox.' : 'Account hidden from Inbox.', 'info');
      } else if (Array.isArray(request.IncludedFolders)) {
        this.pushToast(`Updated sync folders (${request.IncludedFolders.join(', ')}).`, 'success');
      } else if (typeof request.SyncLookbackDays === 'number') {
        const appliedDays = res.SyncLookbackDays ?? request.SyncLookbackDays;
        const clampedNote =
          typeof res.MaxSyncLookbackDays === 'number' && request.SyncLookbackDays > res.MaxSyncLookbackDays
            ? ` (capped at org max ${res.MaxSyncLookbackDays}d)`
            : '';
        this.pushToast(`Sync history window set to ${appliedDays} days${clampedNote}.`, 'success');
      } else if (typeof request.SyncTagsToSource === 'boolean') {
        this.pushToast(
          request.SyncTagsToSource
            ? 'Source tag write-back enabled.'
            : 'Source tag write-back disabled.',
          'info',
        );
      } else if (typeof request.WriteCorrelationIdToSource === 'boolean') {
        this.pushToast(
          request.WriteCorrelationIdToSource
            ? 'Source correlation ID stamping enabled.'
            : 'Source correlation ID stamping disabled.',
          'info',
        );
      }
    } else if (res.ErrorMessage) {
      this.pushToast(res.ErrorMessage, 'error');
    }
    return res;
  }

  private async handleSetThreadTags(
    request: InboxSetThreadTagsRequest,
    internal?: { SuppressToast?: boolean; SkipSyncView?: boolean; ShouldAbort?: () => boolean },
  ): Promise<InboxSetThreadTagsResult> {
    if (internal?.ShouldAbort?.() || this.isDestroyed) {
      return {
        Success: false,
        ThreadID: request.ThreadID,
      };
    }
    if (!this.callbacks.OnSetThreadTags) {
      return {
        Success: false,
        ThreadID: request.ThreadID,
        ErrorMessage: 'Thread tagging is unavailable.',
      };
    }
    const res = await this.callbacks.OnSetThreadTags(request);
    if (internal?.ShouldAbort?.() || this.isDestroyed) {
      return {
        Success: false,
        ThreadID: request.ThreadID,
        ErrorMessage: res.ErrorMessage,
      };
    }
    if (res.Success) {
      this.data.Threads = this.data.Threads.map((t) => {
        if (!InboxIdsEqual(t.ID, request.ThreadID)) return t;
        const nextTags = Array.isArray(res.Tags)
          ? res.Tags
          : request.Mode === 'remove'
            ? t.Tags.filter(
                (existing) =>
                  !request.Tags.some((rem) => rem.trim().toLowerCase() === existing.trim().toLowerCase()),
              )
            : request.Mode === 'replace'
              ? [...request.Tags]
              : [...new Set([...t.Tags, ...request.Tags])];
        return { ...t, Tags: nextTags };
      });
      if (!internal?.SkipSyncView) {
        this.syncView(false);
      }
    } else if (!res.Success && res.ErrorMessage && !internal?.SuppressToast) {
      this.pushToast(`Failed to update tags: ${res.ErrorMessage}`, 'error');
    }
    return res;
  }

  private async handleExecuteProviderAction(
    request: InboxExecuteProviderActionRequest,
  ): Promise<InboxExecuteProviderActionResult> {
    if (!this.callbacks.OnExecuteProviderAction) {
      return {
        Success: false,
        ThreadID: request.ThreadID,
        PropagatedToSource: false,
        ErrorMessage: 'Provider actions are unavailable.',
      };
    }
    const res = await this.callbacks.OnExecuteProviderAction(request);
    if (!this.isDestroyed) {
      if (res.Success) {
        this.pushToast(
          `Executed ${res.ActionKey ?? request.ActionKey ?? request.SemanticAlias ?? 'provider action'}.`,
          'success',
        );
      } else if (res.ErrorMessage && !res.RequiresConfirmation) {
        this.pushToast(res.ErrorMessage, 'error');
      }
    }
    return res;
  }

  private computeThreadLinksSignature(thread: InboxThreadModel): string {
    const activeLinks = (thread.EntityLinks ?? [])
      .filter((l) => l.State !== 'Dismissed' && l.State !== 'Retracted')
      .map((l) => `${l.EntityName.toLowerCase()}:${l.RecordID.toLowerCase()}:${l.State}`)
      .sort();
    return `${thread.IsHydrated ? '1' : '0'}|${activeLinks.join(',')}`;
  }

  private ensureMessageActionsCurrent(selectedThread: InboxThreadModel | null): void {
    if (!selectedThread || !this.callbacks.OnListMessageActions) {
      if (this.messageActionOffers.length > 0 || this.messageActionThreadKey !== null) {
        this.messageActionOffers = [];
        this.messageActionThreadKey = null;
        this.messageActionLinksSignature = '';
        this.isLoadingMessageActions = false;
      }
      return;
    }

    const nextSig = this.computeThreadLinksSignature(selectedThread);
    const sameThread =
      this.messageActionThreadKey !== null &&
      InboxIdsEqual(this.messageActionThreadKey, selectedThread.ID);
    if (sameThread && this.messageActionLinksSignature === nextSig) {
      return;
    }

    if (!sameThread) {
      this.messageActionOffers = [];
    }
    this.messageActionThreadKey = selectedThread.ID;
    this.messageActionLinksSignature = nextSig;
    void this.refreshMessageActions(selectedThread.ID);
  }

  private async refreshMessageActions(threadID: string): Promise<void> {
    if (!this.callbacks.OnListMessageActions || this.isDestroyed) {
      return;
    }
    const seq = ++this.messageActionRequestSeq;
    this.isLoadingMessageActions = true;
    try {
      const res = await this.callbacks.OnListMessageActions(threadID);
      if (this.isDestroyed || seq !== this.messageActionRequestSeq) {
        return;
      }
      if (!InboxIdsEqual(this.streamState.SelectedThreadID, threadID)) {
        return;
      }
      this.messageActionOffers = res.Success && Array.isArray(res.Offers) ? [...res.Offers] : [];
      this.isLoadingMessageActions = false;
      this.syncView(false);
    } catch {
      if (this.isDestroyed || seq !== this.messageActionRequestSeq) {
        return;
      }
      this.isLoadingMessageActions = false;
      this.syncView(false);
    }
  }

  private async handleExecuteMessageAction(
    threadID: string,
    offer: InboxMessageActionOfferModel,
    messageID: string | null,
    inputs?: Record<string, unknown>,
  ): Promise<InboxExecuteMessageActionResult> {
    if (!threadID || !this.callbacks.OnExecuteMessageAction) {
      return {
        Success: false,
        ActionKey: offer.ActionKey,
        OfferID: offer.OfferID,
        ErrorMessage: 'Message action execution is unavailable.',
        RefreshConnectedRecords: false,
        CreatedLinks: [],
      };
    }

    this.executingMessageActionOfferID = offer.OfferID;
    this.syncView(false);

    try {
      const res = await this.callbacks.OnExecuteMessageAction({
        ActionKey: offer.ActionKey,
        OfferID: offer.OfferID,
        ThreadID: threadID,
        MessageID: messageID,
        Inputs: inputs,
      });
      if (this.isDestroyed) {
        return res;
      }
      this.executingMessageActionOfferID = null;
      if (res.Success) {
        this.pushToast(res.Message?.trim() || `${offer.Label} completed.`, 'success');
        if (InboxIdsEqual(this.streamState.SelectedThreadID, threadID)) {
          if (res.RefreshConnectedRecords) {
            this.messageActionLinksSignature = '';
          }
          await this.refreshMessageActions(threadID);
        } else {
          this.syncView(false);
        }
      } else {
        this.pushToast(res.ErrorMessage?.trim() || `Unable to complete "${offer.Label}".`, 'error');
        this.syncView(false);
      }
      return res;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (!this.isDestroyed) {
        this.executingMessageActionOfferID = null;
        this.pushToast(errorMessage, 'error');
        this.syncView(false);
      }
      return {
        Success: false,
        ActionKey: offer.ActionKey,
        OfferID: offer.OfferID,
        ErrorMessage: errorMessage,
        RefreshConnectedRecords: false,
        CreatedLinks: [],
      };
    }
  }

  private async runTriageForThread(threadID: string): Promise<InboxTriageThreadResult> {
    if (!this.callbacks.OnTriageThread) {
      return { Success: false, ThreadID: threadID, ErrorMessage: 'AI triage is unavailable.' };
    }
    // R2-H10: Fence in-flight triage responses against revocation invalidation and respect explicit null clears!
    const revEpoch = this.revocationEpoch;
    const res = await this.callbacks.OnTriageThread(threadID);
    if (this.isDestroyed || this.revocationEpoch !== revEpoch) {
      return {
        Success: false,
        ThreadID: threadID,
        ErrorMessage: 'Discarded stale triage response after permission revocation.',
      };
    }
    if (res.Success) {
      this.data.Threads = this.data.Threads.map((t) =>
        InboxIdsEqual(t.ID, threadID)
          ? {
              ...t,
              TriagePriority: res.Priority !== undefined ? res.Priority : (t.TriagePriority ?? null),
              TriageCategoryName: res.CategoryName !== undefined ? res.CategoryName : (t.TriageCategoryName ?? null),
              TriageSummary: res.Summary !== undefined ? res.Summary : (t.TriageSummary ?? null),
              TriageProvenance: res.Provenance !== undefined ? res.Provenance : (t.TriageProvenance ?? null),
              NeedsReply: res.NeedsReply !== undefined ? res.NeedsReply : t.NeedsReply,
              Tags: res.SuggestedTags && res.SuggestedTags.length > 0
                ? [...new Set([...t.Tags, ...res.SuggestedTags])]
                : t.Tags,
            }
          : t,
      );
      this.syncView(false);
    } else if (!res.Success && res.ErrorMessage) {
      this.pushToast(`AI triage failed: ${res.ErrorMessage}`, 'error');
    }
    return res;
  }

  private async handleBatchTriageUnread(): Promise<void> {
    if (this.isBatchTriagingUnread || !this.callbacks.OnTriageThread) return;
    const targets = this.selectVisibleThreadsForStream(this.getActiveAccountThreads())
      .filter((t) => !IsNotificationThread(t) && !t.IsRead && !t.TriageSummary && !t.TriagePriority)
      .slice(0, MAX_BATCH_TRIAGE_UNREAD);
    if (targets.length === 0) return;

    this.isBatchTriagingUnread = true;
    let succeeded = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        if (this.isDestroyed) break;
        this.batchTriageProgressLabel = `Triaging ${i + 1}/${targets.length}...`;
        this.syncBatchTriageListState();
        const res = await this.runTriageForThread(targets[i]!.ID);
        if (res.Success) succeeded++;
      }
      if (!this.isDestroyed) {
        this.pushToast(
          `AI triaged ${succeeded} of ${targets.length} unread conversation${targets.length === 1 ? '' : 's'}.`,
          succeeded > 0 ? 'success' : 'warning',
        );
      }
    } finally {
      this.isBatchTriagingUnread = false;
      this.batchTriageProgressLabel = null;
      if (!this.isDestroyed) {
        this.syncBatchTriageListState();
      }
    }
  }

  private syncBatchTriageListState(): void {
    const visible = this.selectVisibleThreadsForStream(this.getActiveAccountThreads());
    const unreadUntriagedCount = this.callbacks.OnTriageThread
      ? visible.filter(
          (t) => !IsNotificationThread(t) && !t.IsRead && !t.TriageSummary && !t.TriagePriority,
        ).length
      : 0;
    this.threadListCtrl?.Update({
      UnreadUntriagedCount: unreadUntriagedCount,
      IsBatchTriagingUnread: this.isBatchTriagingUnread,
      BatchTriageProgressLabel: this.batchTriageProgressLabel,
      IsBatchTriageDisabled: Boolean(this.data.LoadError),
    });
  }

  private buildProjectsFilterSection(
    doc: Document,
    projects: ReadonlyArray<{ ID: string; Name: string; Color?: string | null; Icon?: string | null }>,
  ): HTMLElement {
    const section = CreateEl(doc, 'div', 'mj-inbox-projects-rail-section');
    section.dataset['testid'] = 'inbox-rail-projects-section';
    const expanded = this.isRailNodeExpanded('projects');
    const head = CreateEl(doc, 'div', 'mj-inbox-rail-section-head');
    head.appendChild(
      this.buildSectionToggleButton(
        doc,
        'Projects',
        'projects',
        expanded,
        'inbox-rail-toggle-section-projects',
      ),
    );
    section.appendChild(head);
    if (!expanded) {
      return section;
    }

    const list = CreateEl(doc, 'ul', 'mj-inbox-rail-list');
    for (const proj of projects.slice(0, 12)) {
      const li = CreateEl(doc, 'li');
      const btn = CreateBtn(
        doc,
        'mj-inbox-rail-item mj-inbox-project-rail-item',
        '',
        `inbox-rail-project-${proj.ID}`,
      );
      const isSelected = InboxIdsEqual(this.streamState.ProjectID, proj.ID);
      if (isSelected) {
        btn.setAttribute('aria-current', 'page');
      }
      btn.setAttribute('aria-pressed', String(isSelected));
      btn.title = isSelected ? `Clear filter: ${proj.Name}` : `Filter threads by project: ${proj.Name}`;

      const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
      const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-view-icon-slot');
      iconSlot.setAttribute('aria-hidden', 'true');
      const icon = CreateEl(doc, 'i', `${proj.Icon || INBOX_PROJECT_DEFAULT_ICON} mj-inbox-rail-view-icon`);
      iconSlot.appendChild(icon);
      left.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', proj.Name));
      btn.appendChild(left);

      const linkedCount = this.data.Threads.filter((t) =>
        (t.Projects ?? []).some((p) => InboxIdsEqual(p.ProjectID, proj.ID)),
      ).length;
      if (linkedCount > 0) {
        btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-count', String(linkedCount)));
      }

      this.railListeners.Add(btn, 'click', () => {
        const nextProjectId = isSelected ? null : proj.ID;
        this.streamState = {
          ...this.streamState,
          ProjectID: nextProjectId,
        };
        this.syncView(true);
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
    section.appendChild(list);
    return section;
  }

  private buildAgentInboxesSection(
    doc: Document,
    agentAccounts: ReadonlyArray<InboxAccountModel>,
  ): HTMLElement {
    const section = CreateEl(doc, 'div', 'mj-inbox-agent-rail-section');
    section.dataset['testid'] = 'inbox-agent-inboxes-section';
    const expanded = this.isRailNodeExpanded('agentInboxes');
    const head = CreateEl(doc, 'div', 'mj-inbox-rail-section-head');
    head.appendChild(
      this.buildSectionToggleButton(
        doc,
        'Agent Inboxes',
        'agentInboxes',
        expanded,
        'inbox-rail-toggle-section-agentInboxes',
      ),
    );
    section.appendChild(head);
    if (!expanded) {
      return section;
    }
    const list = CreateEl(doc, 'ul', 'mj-inbox-rail-list');
    for (const account of agentAccounts) {
      const li = CreateEl(doc, 'li');
      const btn = CreateBtn(doc, 'mj-inbox-rail-item mj-inbox-agent-rail-item', '', `inbox-agent-account-${account.ID}`);
      const isSelected = InboxIdsEqual(this.streamState.AccountID, account.ID);
      if (isSelected) {
        btn.setAttribute('aria-current', 'page');
      }
      btn.setAttribute('aria-pressed', String(isSelected));
      const agentLabel = (account.AgentName || account.DisplayLabel || 'Agent Inbox').trim();
      const addressLabel = (account.AddressOrHandle || '').trim();
      btn.title = addressLabel ? `${agentLabel} (${addressLabel})` : agentLabel;

      const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
      const badge = CreateEl(doc, 'span', 'mj-inbox-channel-badge mj-inbox-agent-rail-badge');
      const icon = CreateEl(doc, 'i', 'fa-solid fa-robot');
      icon.setAttribute('aria-hidden', 'true');
      badge.appendChild(icon);

      const text = CreateEl(doc, 'span', 'mj-inbox-rail-item-text');
      text.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-item-name', agentLabel));
      if (addressLabel) {
        text.appendChild(CreateEl(doc, 'span', 'mj-inbox-agent-rail-sub', addressLabel));
      }
      left.append(badge, text);
      btn.appendChild(left);

      const unreadCount = this.data.Threads.filter(
        (t) => InboxIdsEqual(t.AccountID, account.ID) && !t.IsRead && t.Status !== 'Archived',
      ).length;
      if (unreadCount > 0) {
        const countEl = CreateEl(doc, 'span', 'mj-inbox-rail-count', String(unreadCount));
        countEl.dataset['emphasis'] = 'unread';
        btn.appendChild(countEl);
      }

      this.railListeners.Add(btn, 'click', () => {
        this.pendingSelectedThreadID = null;
        this.streamState = {
          ...this.streamState,
          ActiveView: 'inbox',
          ActiveUserViewID: null,
          ActiveUserViewIsCustom: false,
          ChannelTypeID: null,
          AccountID: isSelected ? null : account.ID,
          HasAttachmentsOnly: false,
        };
        void this.callbacks.OnSelectUserView?.(null);
        this.ensureValidSelection();
        this.syncView(true);
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
    section.appendChild(list);
    return section;
  }

  private renderConnectBanner(doc: Document, visible: boolean): void {
    if (!this.connectBannerHostEl) return;
    const fp = JSON.stringify([
      visible,
      Boolean(this.callbacks.OnConnectAccountRequested),
      Boolean(this.callbacks.OnStartConnectTourRequested),
      Boolean(this.callbacks.OnDismissConnectBanner),
    ]);
    if (this.lastConnectBannerFingerprint === fp) return;
    this.lastConnectBannerFingerprint = fp;
    this.connectBannerListeners.Clear();
    ClearEl(this.connectBannerHostEl);
    this.connectBannerHostEl.style.display = visible ? 'block' : 'none';
    if (!visible) return;

    const banner = CreateEl(doc, 'div', 'mj-inbox-connect-banner');
    banner.dataset['testid'] = 'inbox-connect-accounts-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Connect accounts');

    const copy = CreateEl(doc, 'div', 'mj-inbox-connect-banner-copy');
    const plugIcon = CreateEl(doc, 'i', 'fa-solid fa-plug');
    plugIcon.setAttribute('aria-hidden', 'true');
    copy.append(
      plugIcon,
      CreateEl(
        doc,
        'span',
        undefined,
        "You're viewing MemberJunction notifications. Connect Email or Microsoft Teams to manage all messages in one Inbox.",
      ),
    );

    const actions = CreateEl(doc, 'div', 'mj-inbox-connect-banner-actions');
    if (this.callbacks.OnConnectAccountRequested) {
      const connectBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-banner-connect-btn');
      // Registered guided-tour anchor: data-mj-tour-anchor="comm.inbox-connect-accounts"
      connectBtn.setAttribute('data-mj-tour-anchor', 'comm.inbox-connect-accounts');
      const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plusIcon.setAttribute('aria-hidden', 'true');
      connectBtn.append(plusIcon, doc.createTextNode('Connect Account'));
      this.connectBannerListeners.Add(connectBtn, 'click', () => {
        this.callbacks.OnConnectAccountRequested?.();
      });
      actions.appendChild(connectBtn);
    }
    if (this.callbacks.OnStartConnectTourRequested) {
      const tourBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Guided Tour', 'inbox-banner-tour-btn');
      this.connectBannerListeners.Add(tourBtn, 'click', () => {
        this.callbacks.OnStartConnectTourRequested?.();
      });
      actions.appendChild(tourBtn);
    }
    if (this.callbacks.OnDismissConnectBanner) {
      const dismissBtn = CreateInboxIconButton(
        doc,
        'fa-solid fa-xmark',
        'Dismiss connect accounts banner',
        'inbox-banner-dismiss-btn',
      );
      this.connectBannerListeners.Add(dismissBtn, 'click', () => {
        this.callbacks.OnDismissConnectBanner?.();
      });
      actions.appendChild(dismissBtn);
    }

    banner.append(copy, actions);
    this.connectBannerHostEl.appendChild(banner);
  }

  private renderNotificationDetailPane(doc: Document, selectedThread: InboxThreadModel | null): void {
    const host = this.notificationDetailHostEl;
    if (!host) return;
    if (this.callbacks.OnRenderNotificationDetail) {
      this.callbacks.OnRenderNotificationDetail(host, selectedThread);
      return;
    }
    ClearEl(host);
    if (this.data.NotificationDeepLinkUnavailable) {
      const box = CreateEl(doc, 'section', 'mj-inbox-onboarding');
      box.dataset['testid'] = 'notif-deeplink-unavailable';
      const title = CreateEl(doc, 'h2', 'mj-inbox-onboarding-title', 'Notification unavailable');
      const desc = CreateEl(
        doc,
        'p',
        'mj-inbox-onboarding-desc',
        'This notification could not be found or belongs to another account.',
      );
      box.append(title, desc);
      if (this.callbacks.OnClearNotificationDeepLink) {
        const backBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Back to Inbox', 'notif-deeplink-back-btn');
        backBtn.dataset['skipAutoMarkRead'] = 'true';
        this.stateListeners.Add(backBtn, 'click', () => this.callbacks.OnClearNotificationDeepLink?.());
        box.appendChild(backBtn);
      }
      host.appendChild(box);
      return;
    }
    if (!selectedThread) return;
    const card = CreateEl(doc, 'article', 'mj-inbox-notification-fallback-card');
    card.append(
      CreateEl(doc, 'h2', 'mj-inbox-notification-fallback-title', selectedThread.Subject),
      CreateEl(doc, 'p', 'mj-inbox-notification-fallback-body', selectedThread.Snippet),
    );
    host.appendChild(card);
  }

  private buildChannelsSection(
    doc: Document,
    primaryChannels: ReadonlyArray<InboxChannelTypeModel>,
    openApps: ReadonlyArray<InboxChannelTypeModel>,
    pendingFolderLoads: InboxAccountModel[],
  ): HTMLElement | null {
    const notificationsChannel = primaryChannels.find((ch) => IsNotificationsChannel(ch)) ?? null;
    const accountGroups = GroupLeftRailAccounts(
      this.data.Accounts,
      this.data.ChannelTypes,
      this.data.Threads,
      this.data.ViewCounts?.AccountUnreadCounts ?? null,
    );
    const unassignedOpenApps = openApps.filter(
      (ch) =>
        !this.data.Accounts.some(
          (a) => !IsAgentOwnedAccount(a) && InboxIdsEqual(a.ChannelTypeID, ch.ID),
        ),
    );
    const hasSyncAction = Boolean(this.callbacks.OnSyncAllAccounts || this.callbacks.OnSyncAccount);
    if (!notificationsChannel && accountGroups.length === 0 && unassignedOpenApps.length === 0 && !hasSyncAction) {
      return null;
    }

    const section = CreateEl(doc, 'div', 'mj-inbox-rail-channels-section');
    section.dataset['testid'] = 'inbox-rail-channels-section';
    const expanded = this.isRailNodeExpanded('channels');
    const head = CreateEl(doc, 'div', 'mj-inbox-rail-section-head');
    head.appendChild(
      this.buildSectionToggleButton(
        doc,
        'Channels',
        'channels',
        expanded,
        'inbox-rail-toggle-section-channels',
      ),
    );
    if (hasSyncAction) {
      const isBusy = this.isSyncingAccounts || Boolean(this.data.IsRefreshing);
      const syncBtn = CreateInboxIconButton(
        doc,
        isBusy ? 'fa-solid fa-arrows-rotate fa-spin' : 'fa-solid fa-arrows-rotate',
        isBusy ? 'Syncing active accounts…' : 'Sync all active accounts',
        'inbox-sync-all-btn',
      );
      syncBtn.classList.add('mj-inbox-rail-sync-btn');
      syncBtn.disabled = isBusy || !this.data.Accounts.some((a) => a.IsActive);
      this.railListeners.Add(syncBtn, 'click', () => {
        void this.handleSyncAllAccounts();
      });
      this.syncAllBtnEl = syncBtn;
      this.syncAllIconEl = syncBtn.querySelector('i');
      head.appendChild(syncBtn);
    }
    section.appendChild(head);
    if (!expanded) {
      return section;
    }

    const body = CreateEl(doc, 'div', 'mj-inbox-rail-channels-body');
    if (notificationsChannel) {
      body.appendChild(this.buildNotificationsChannelRow(doc, notificationsChannel));
    }
    for (const group of accountGroups) {
      body.appendChild(this.buildAccountGroupNode(doc, group, pendingFolderLoads));
    }
    if (unassignedOpenApps.length > 0) {
      const openAppList = CreateEl(doc, 'ul', 'mj-inbox-rail-list mj-inbox-rail-openapps-list');
      for (const ch of unassignedOpenApps) {
        openAppList.appendChild(this.buildUnassignedOpenAppRow(doc, ch));
      }
      body.appendChild(openAppList);
    }
    section.appendChild(body);
    return section;
  }

  private buildNotificationsChannelRow(
    doc: Document,
    channel: InboxChannelTypeModel,
  ): HTMLButtonElement {
    const counts = this.getEffectiveViewCounts();
    const isSelected = InboxIdsEqual(this.streamState.ChannelTypeID, channel.ID);
    const btn = CreateBtn(
      doc,
      'mj-inbox-rail-item mj-inbox-rail-notif-row',
      '',
      'inbox-channel-notifications',
    );
    btn.setAttribute('aria-pressed', String(isSelected));
    if (isSelected) {
      btn.setAttribute('aria-current', 'page');
    }
    const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
    const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-view-icon-slot');
    iconSlot.setAttribute('aria-hidden', 'true');
    iconSlot.appendChild(CreateVendorChannelIcon(doc, ResolveVendorIconKind(channel), 15));
    left.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', 'Notifications'));
    btn.appendChild(left);

    const unreadCount = Math.max(0, counts.NotificationsUnread ?? 0);
    if (unreadCount > 0) {
      const countEl = CreateEl(doc, 'span', 'mj-inbox-rail-count', String(unreadCount));
      countEl.dataset['emphasis'] = 'unread';
      countEl.dataset['testid'] = 'inbox-channel-notifications-unread-badge';
      btn.appendChild(countEl);
    }
    this.railListeners.Add(btn, 'click', () => {
      this.hasUserChangedView = true;
      this.pendingSelectedThreadID = null;
      const nextChannelId = isSelected ? null : channel.ID;
      this.streamState = {
        ...this.streamState,
        ...(nextChannelId
          ? { ActiveView: 'inbox', ActiveUserViewID: null, ActiveUserViewIsCustom: false, HasAttachmentsOnly: false }
          : {}),
        ChannelTypeID: nextChannelId,
        AccountID: null,
      };
      this.persistStreamPrefs({
        ...(nextChannelId ? { ActiveView: 'inbox', ActiveUserViewID: null, HasAttachmentsOnly: false } : {}),
        ChannelTypeID: nextChannelId,
      });
      this.ensureValidSelection();
      this.syncView(true);
    });
    return btn;
  }

  private buildAccountGroupNode(
    doc: Document,
    group: InboxLeftRailAccountGroup,
    pendingFolderLoads: InboxAccountModel[],
  ): HTMLElement {
    const groupEl = CreateEl(doc, 'div', 'mj-inbox-rail-account-group');
    groupEl.dataset['testid'] = `inbox-rail-account-group-${group.IdentityKey}`;
    const expanded = this.isRailNodeExpanded(group.NodeKey);

    const headerBtn = CreateBtn(
      doc,
      'mj-inbox-rail-account-header',
      '',
      `inbox-rail-toggle-account-${group.IdentityKey}`,
    );
    headerBtn.setAttribute('aria-expanded', String(expanded));
    headerBtn.title = group.SecondaryLabel
      ? `${group.SecondaryLabel} — ${group.DisplayLabel}`
      : group.DisplayLabel;

    const chevron = CreateEl(doc, 'i', 'fa-solid fa-chevron-down mj-inbox-rail-chevron');
    chevron.setAttribute('aria-hidden', 'true');

    const avatar = CreateEl(
      doc,
      'span',
      'mj-inbox-rail-account-avatar',
      ExtractInitials(group.InitialsSource),
    );
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(group.IdentityKey));
    avatar.setAttribute('aria-hidden', 'true');
    if (group.AvatarLookupAccountID && group.AvatarLookupEmail && this.callbacks.OnResolveParticipantAvatar) {
      AttachLazyAvatarPhoto(
        avatar,
        group.AvatarLookupAccountID,
        group.AvatarLookupEmail,
        this.callbacks.OnResolveParticipantAvatar,
        group.SecondaryLabel || group.DisplayLabel,
      );
    }

    const label = CreateEl(doc, 'span', 'mj-inbox-rail-account-label', group.DisplayLabel);
    headerBtn.append(chevron, avatar, label);

    if (!expanded && group.TotalUnreadCount > 0) {
      headerBtn.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-count', String(group.TotalUnreadCount)));
    }
    this.railListeners.Add(headerBtn, 'click', () => this.toggleLeftRailNode(group.NodeKey));
    groupEl.appendChild(headerBtn);

    if (expanded) {
      const childrenList = CreateEl(doc, 'ul', 'mj-inbox-rail-account-children');
      childrenList.dataset['testid'] = `inbox-rail-account-children-${group.IdentityKey}`;
      for (const item of group.Channels) {
        childrenList.appendChild(this.buildIndentedChannelRow(doc, item, pendingFolderLoads));
      }
      groupEl.appendChild(childrenList);
    }

    return groupEl;
  }

  private buildIndentedChannelRow(
    doc: Document,
    item: InboxLeftRailChannelItem,
    pendingFolderLoads: InboxAccountModel[],
  ): HTMLLIElement {
    const li = CreateEl(doc, 'li', 'mj-inbox-rail-channel-branch');
    const isMuted = !item.Account.IsActive;
    const isSelected =
      !isMuted &&
      IsLeftRailChannelItemSelected(item, this.streamState.ChannelTypeID, this.streamState.AccountID);
    const friendlyName = FormatFriendlySidebarChannelName(item.ChannelType, [item.Account]);
    const foldersExpanded = item.IsOutlook && !isMuted && this.isRailNodeExpanded(item.FoldersNodeKey);

    const row = CreateEl(doc, 'div', 'mj-inbox-rail-channel-row');
    row.dataset['active'] = String(item.Account.IsActive);
    row.dataset['muted'] = String(isMuted);
    row.dataset['selected'] = String(isSelected);
    row.dataset['testid'] = `inbox-rail-channel-row-${item.Account.ID}`;

    const channelTestId = item.IsFirstForChannelType
      ? `inbox-channel-${item.ChannelType.ID}`
      : `inbox-channel-${item.ChannelType.ID}-${item.Account.ID}`;
    const mainBtn = CreateBtn(doc, 'mj-inbox-rail-channel-btn', '', channelTestId);
    mainBtn.dataset['accountId'] = item.Account.ID;
    mainBtn.dataset['channelId'] = item.ChannelType.ID;
    mainBtn.setAttribute('aria-pressed', String(isSelected));
    if (isSelected) {
      mainBtn.setAttribute('aria-current', 'page');
    }
    mainBtn.disabled = isMuted;
    mainBtn.title = isMuted
      ? `${friendlyName} is hidden — click the eye icon to show`
      : friendlyName;

    const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-channel-icon');
    iconSlot.setAttribute('aria-hidden', 'true');
    iconSlot.appendChild(CreateVendorChannelIcon(doc, ResolveVendorIconKind(item.ChannelType), 15));
    mainBtn.append(iconSlot, CreateEl(doc, 'span', 'mj-inbox-rail-item-name', friendlyName));
    this.railListeners.Add(mainBtn, 'click', () => this.selectLeftRailChannel(item, isSelected));
    row.appendChild(mainBtn);

    const meta = CreateEl(doc, 'div', 'mj-inbox-rail-channel-meta');

    if (item.IsOutlook && !isMuted) {
      const folderPill = CreateBtn(
        doc,
        'mj-inbox-rail-folder-pill',
        '',
        `inbox-rail-folders-${item.Account.ID}`,
      );
      folderPill.setAttribute('aria-expanded', String(foldersExpanded));
      const folderListSummary = item.IncludedFolders.join(', ');
      folderPill.title = `${item.FolderCount} Outlook ${item.FolderCount === 1 ? 'folder' : 'folders'} (${folderListSummary})`;
      folderPill.setAttribute(
        'aria-label',
        `${foldersExpanded ? 'Collapse' : 'Expand'} Outlook folders (${item.FolderCount} selected)`,
      );
      const pillChevron = CreateEl(
        doc,
        'i',
        foldersExpanded ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right',
      );
      pillChevron.setAttribute('aria-hidden', 'true');
      folderPill.append(CreateEl(doc, 'span', undefined, String(item.FolderCount)), pillChevron);
      this.railListeners.Add(folderPill, 'click', () => {
        const willExpand = !this.isRailNodeExpanded(item.FoldersNodeKey);
        this.toggleLeftRailNode(item.FoldersNodeKey);
        if (willExpand) {
          void this.loadInlineRailFolders(item.Account);
        }
      });
      meta.appendChild(folderPill);
    }

    if (this.callbacks.OnUpdateAccountSyncPolicy) {
      const muteTestId = `inbox-rail-toggle-${item.Account.ID}`;
      const muteBtn = CreateInboxIconButton(
        doc,
        isMuted ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye',
        `${isMuted ? 'Show' : 'Hide'} ${friendlyName}`,
        muteTestId,
      );
      muteBtn.classList.add('mj-inbox-rail-mute-btn');
      muteBtn.dataset['muted'] = String(isMuted);
      muteBtn.setAttribute('aria-pressed', String(item.Account.IsActive));
      this.railListeners.Add(muteBtn, 'click', () => {
        if (doc.activeElement === muteBtn) {
          this.pendingLeftRailFocusRestore = {
            TestId: muteTestId,
            FallbackTestId: channelTestId,
          };
        }
        muteBtn.disabled = true;
        void this.handleUpdateAccountSyncPolicy({
          AccountID: item.Account.ID,
          IsActive: !item.Account.IsActive,
        }).finally(() => {
          muteBtn.disabled = false;
        });
      });
      meta.appendChild(muteBtn);
    }

    const pip = CreateEl(doc, 'span', 'mj-inbox-health-pip');
    pip.dataset['health'] = item.Account.HealthStatus;
    pip.dataset['muted'] = String(isMuted);
    pip.title = isMuted ? 'Hidden from Inbox' : `Status: ${item.Account.HealthStatus}`;
    meta.appendChild(pip);

    if (item.UnreadCount > 0) {
      meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-count', String(item.UnreadCount)));
    }

    row.appendChild(meta);
    li.appendChild(row);

    if (foldersExpanded) {
      li.appendChild(this.buildInlineOutlookFolderTree(doc, item, pendingFolderLoads));
    }
    return li;
  }

  private selectLeftRailChannel(item: InboxLeftRailChannelItem, isCurrentlySelected: boolean): void {
    if (!item.Account.IsActive) return;
    this.hasUserChangedView = true;
    this.pendingSelectedThreadID = null;
    const nextChannelId = isCurrentlySelected ? null : item.ChannelType.ID;
    const nextAccountId =
      isCurrentlySelected || item.IsUniqueChannelType ? null : item.Account.ID;
    this.streamState = {
      ...this.streamState,
      ChannelTypeID: nextChannelId,
      AccountID: nextAccountId,
    };
    this.persistStreamPrefs({ ChannelTypeID: nextChannelId });
    this.ensureValidSelection();
    this.syncView(true);
  }

  private buildInlineOutlookFolderTree(
    doc: Document,
    item: InboxLeftRailChannelItem,
    pendingFolderLoads: InboxAccountModel[],
  ): HTMLElement {
    const tree = CreateEl(doc, 'div', 'mj-inbox-rail-folder-tree');
    tree.dataset['testid'] = `inbox-rail-folder-tree-${item.Account.ID}`;
    const acctKey = item.Account.ID.trim().toLowerCase();
    const isLoading = this.inlineFoldersLoadingIds.has(acctKey);
    const isSaving = this.inlineFoldersSavingIds.has(acctKey);
    const errorMsg = this.inlineFoldersErrorByAccountId.get(acctKey) ?? null;
    const cachedFolders = this.inlineFoldersByAccountId.get(acctKey);

    if (
      !cachedFolders &&
      !isLoading &&
      !errorMsg &&
      this.callbacks.OnListAccountFolders
    ) {
      // Schedule missing folder fetch after renderLeftRail finishes appending the rail (no re-entrant render).
      pendingFolderLoads.push(item.Account);
    }

    if (isLoading && !cachedFolders) {
      const loadingRow = CreateEl(doc, 'div', 'mj-inbox-rail-folder-status');
      const spinner = CreateEl(doc, 'i', 'fa-solid fa-spinner fa-spin');
      spinner.setAttribute('aria-hidden', 'true');
      loadingRow.append(spinner, CreateEl(doc, 'span', undefined, 'Loading folders…'));
      tree.appendChild(loadingRow);
      return tree;
    }

    if (errorMsg && !cachedFolders) {
      const errRow = CreateEl(doc, 'div', 'mj-inbox-rail-folder-status mj-inbox-rail-folder-status--error');
      errRow.appendChild(CreateEl(doc, 'span', undefined, errorMsg));
      if (this.callbacks.OnListAccountFolders) {
        const retryBtn = CreateBtn(doc, 'mj-inbox-link-btn', 'Retry', `inbox-rail-folders-retry-${item.Account.ID}`);
        this.railListeners.Add(retryBtn, 'click', () => {
          void this.loadInlineRailFolders(item.Account);
        });
        errRow.appendChild(retryBtn);
      }
      tree.appendChild(errRow);
      return tree;
    }

    const folders: InboxAccountFolderModel[] =
      cachedFolders && cachedFolders.length > 0
        ? cachedFolders
        : item.IncludedFolders.map((name) => ({
            ID: name.toLowerCase(),
            Name: name,
            DisplayName: name,
            IsSystemFolder: name.toLowerCase() === 'inbox',
          }));
    const selectedSet = new Set(item.IncludedFolders.map((f) => f.trim().toLowerCase()));
    const distinctSelectedCount = CountDistinctSelectedOutlookFolders(item.IncludedFolders, folders);
    const canEdit = Boolean(this.callbacks.OnUpdateAccountSyncPolicy);

    for (const folder of folders) {
      const isChecked =
        selectedSet.has(folder.Name.trim().toLowerCase()) ||
        selectedSet.has(folder.ID.trim().toLowerCase());
      const isLastSelected = isChecked && distinctSelectedCount <= 1;
      const label = CreateEl(doc, 'label', 'mj-inbox-rail-folder-item');
      const checkbox = doc.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'mj-inbox-rail-folder-checkbox';
      checkbox.dataset['testid'] = `inbox-folder-checkbox-${item.Account.ID}-${folder.Name}`;
      checkbox.checked = isChecked;
      checkbox.disabled = !canEdit || isSaving || isLastSelected;
      if (isLastSelected) {
        label.title = 'At least one folder must remain synced';
      }
      this.railListeners.Add(checkbox, 'change', () => {
        void this.handleToggleInlineRailFolder(item.Account, folders, folder, checkbox.checked);
      });
      label.append(
        checkbox,
        CreateEl(doc, 'span', 'mj-inbox-rail-folder-name', folder.DisplayName || folder.Name),
      );
      if (typeof folder.UnreadCount === 'number' && folder.UnreadCount > 0) {
        label.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-count', String(folder.UnreadCount)));
      }
      tree.appendChild(label);
    }

    return tree;
  }

  private async loadInlineRailFolders(account: InboxAccountModel): Promise<void> {
    if (!this.callbacks.OnListAccountFolders || this.isDestroyed) return;
    const key = account.ID.trim().toLowerCase();
    if (this.inlineFoldersLoadingIds.has(key)) return;

    const seq = (this.inlineFolderLoadSeqByAccountId.get(key) ?? 0) + 1;
    const policyRevAtStart = this.inlineFolderPolicyRevByAccountId.get(key) ?? 0;
    this.inlineFolderLoadSeqByAccountId.set(key, seq);
    this.inlineFoldersLoadingIds.add(key);
    this.inlineFoldersErrorByAccountId.delete(key);
    this.renderLeftRailIfMounted();

    try {
      const res = await this.callbacks.OnListAccountFolders(account.ID);
      if (this.isDestroyed || this.inlineFolderLoadSeqByAccountId.get(key) !== seq) return;
      if (res.Success) {
        this.inlineFoldersByAccountId.set(key, res.Folders);
        const policyUnchanged =
          (this.inlineFolderPolicyRevByAccountId.get(key) ?? 0) === policyRevAtStart &&
          (this.inlineFolderPolicyWritesInFlight.get(key) ?? 0) === 0;
        if (policyUnchanged && Array.isArray(res.IncludedFolders) && res.IncludedFolders.length > 0) {
          this.data = {
            ...this.data,
            Accounts: this.data.Accounts.map((a) =>
              InboxIdsEqual(a.ID, account.ID) ? { ...a, IncludedFolders: [...res.IncludedFolders] } : a,
            ),
          };
        }
      } else {
        this.inlineFoldersErrorByAccountId.set(key, res.ErrorMessage ?? 'Could not load folders.');
      }
    } catch (error) {
      if (this.isDestroyed || this.inlineFolderLoadSeqByAccountId.get(key) !== seq) return;
      this.inlineFoldersErrorByAccountId.set(
        key,
        error instanceof Error ? error.message : 'Could not load folders.',
      );
    } finally {
      if (this.inlineFolderLoadSeqByAccountId.get(key) === seq) {
        this.inlineFoldersLoadingIds.delete(key);
        this.renderLeftRailIfMounted();
      }
    }
  }

  private async handleToggleInlineRailFolder(
    account: InboxAccountModel,
    folders: ReadonlyArray<InboxAccountFolderModel>,
    targetFolder: InboxAccountFolderModel,
    checked: boolean,
  ): Promise<void> {
    if (!this.callbacks.OnUpdateAccountSyncPolicy || this.isDestroyed) return;
    const key = account.ID.trim().toLowerCase();
    if (this.inlineFoldersSavingIds.has(key)) return;

    const currentIncluded = account.IncludedFolders?.length ? account.IncludedFolders : ['Inbox'];
    const nextIncluded = ToggleOutlookIncludedFolders(
      currentIncluded,
      folders,
      targetFolder,
      checked,
    );
    if (nextIncluded.length === 0) {
      this.renderLeftRailIfMounted();
      return;
    }

    const activeEl = this.container?.ownerDocument?.activeElement as HTMLElement | null;
    if (activeEl && this.leftRailHostEl?.contains(activeEl) && activeEl.dataset?.['testid']) {
      this.pendingLeftRailFocusRestore = {
        TestId: activeEl.dataset['testid'],
        FallbackTestId: `inbox-rail-folders-${account.ID}`,
        AccountKey: key,
      };
    }

    this.inlineFoldersSavingIds.add(key);
    this.renderLeftRailIfMounted();
    try {
      const res = await this.handleUpdateAccountSyncPolicy({
        AccountID: account.ID,
        IncludedFolders: nextIncluded,
        ResetCursor: true,
      });
      if (!res.Success && res.ErrorMessage) {
        this.pushToast(res.ErrorMessage, 'error');
      }
    } finally {
      this.inlineFoldersSavingIds.delete(key);
      this.renderLeftRailIfMounted();
    }
  }

  private buildUnassignedOpenAppRow(
    doc: Document,
    channel: InboxChannelTypeModel,
  ): HTMLLIElement {
    const li = CreateEl(doc, 'li');
    const isSelected = InboxIdsEqual(this.streamState.ChannelTypeID, channel.ID);
    const btn = CreateBtn(doc, 'mj-inbox-rail-item', '', `inbox-channel-${channel.ID}`);
    btn.setAttribute('aria-pressed', String(isSelected));
    if (isSelected) {
      btn.setAttribute('aria-current', 'page');
    }
    const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
    const iconSlot = CreateEl(doc, 'span', 'mj-inbox-rail-channel-icon');
    iconSlot.setAttribute('aria-hidden', 'true');
    iconSlot.appendChild(CreateVendorChannelIcon(doc, ResolveVendorIconKind(channel), 15));
    left.append(
      iconSlot,
      CreateEl(doc, 'span', 'mj-inbox-rail-item-name', FormatFriendlySidebarChannelName(channel, this.data.Accounts)),
    );
    const pip = CreateEl(doc, 'span', 'mj-inbox-health-pip');
    pip.dataset['health'] = 'Healthy';
    btn.append(left, pip);
    this.railListeners.Add(btn, 'click', () => {
      this.hasUserChangedView = true;
      this.pendingSelectedThreadID = null;
      const nextChannelId = isSelected ? null : channel.ID;
      this.streamState = {
        ...this.streamState,
        ChannelTypeID: nextChannelId,
        AccountID: null,
      };
      this.persistStreamPrefs({ ChannelTypeID: nextChannelId });
      this.ensureValidSelection();
      this.syncView(true);
    });
    li.appendChild(btn);
    return li;
  }

  private buildChannelSection(
    doc: Document,
    title: string,
    channels: ReadonlyArray<InboxChannelTypeModel>,
  ): HTMLElement {
    const section = CreateEl(doc, 'div');
    if (title) section.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', title));
    const counts = this.getEffectiveViewCounts();
    const orderedChannels = [
      ...channels.filter((ch) => IsNotificationsChannel(ch)),
      ...channels.filter((ch) => !IsNotificationsChannel(ch)),
    ];
    const list = CreateEl(doc, 'ul', 'mj-inbox-rail-list');
    for (const ch of orderedChannels) {
      const li = CreateEl(doc, 'li');
      const isNotif = IsNotificationsChannel(ch);
      const btn = CreateBtn(
        doc,
        'mj-inbox-rail-item',
        '',
        isNotif ? 'inbox-channel-notifications' : `inbox-channel-${ch.ID}`,
      );
      const isSelected = InboxIdsEqual(this.streamState.ChannelTypeID, ch.ID);
      btn.setAttribute('aria-pressed', String(isSelected));

      const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
      const badge = CreateEl(doc, 'span', 'mj-inbox-channel-badge');
      badge.appendChild(CreateVendorChannelIcon(doc, ResolveVendorIconKind(ch), 15));
      const text = CreateEl(doc, 'span', 'mj-inbox-rail-item-text');
      const friendlyName = FormatFriendlySidebarChannelName(ch, this.data.Accounts);
      text.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-item-name', friendlyName));
      left.append(badge, text);

      if (isNotif) {
        btn.appendChild(left);
        const unreadCount = Math.max(0, counts.NotificationsUnread ?? 0);
        if (unreadCount > 0) {
          const countEl = CreateEl(doc, 'span', 'mj-inbox-rail-count', String(unreadCount));
          countEl.dataset['emphasis'] = 'unread';
          countEl.dataset['testid'] = 'inbox-channel-notifications-unread-badge';
          btn.appendChild(countEl);
        }
      } else {
        const activeAccountsForChannel = this.data.Accounts.filter(
          (a) => a.IsActive && !IsAgentOwnedAccount(a) && InboxIdsEqual(a.ChannelTypeID, ch.ID),
        );
        const acct = activeAccountsForChannel[0];
        const pip = CreateEl(doc, 'span', 'mj-inbox-health-pip');
        pip.dataset['health'] = acct?.HealthStatus ?? 'Healthy';
        btn.append(left, pip);
      }

      this.railListeners.Add(btn, 'click', () => {
        this.hasUserChangedView = true;
        this.pendingSelectedThreadID = null;
        const nextChannelId = isSelected ? null : ch.ID;
        this.streamState = {
          ...this.streamState,
          ...(isNotif && nextChannelId
            ? { ActiveView: 'inbox', ActiveUserViewID: null, ActiveUserViewIsCustom: false, HasAttachmentsOnly: false }
            : {}),
          ChannelTypeID: nextChannelId,
          AccountID: null,
        };
        this.persistStreamPrefs({
          ...(isNotif && nextChannelId ? { ActiveView: 'inbox', ActiveUserViewID: null, HasAttachmentsOnly: false } : {}),
          ChannelTypeID: nextChannelId,
        });
        this.ensureValidSelection();
        this.syncView(true);
      });
      li.appendChild(btn);
      if (!isNotif) {
        const activeAccountsForChannel = this.data.Accounts.filter(
          (a) => a.IsActive && !IsAgentOwnedAccount(a) && InboxIdsEqual(a.ChannelTypeID, ch.ID),
        );
        for (const account of activeAccountsForChannel) {
          li.appendChild(this.buildAccountRow(doc, account, true));
        }
      }
      list.appendChild(li);
    }
    section.appendChild(list);
    return section;
  }

  private populateAgentSlot(
    doc: Document,
    slotEl: HTMLElement,
    slotName: InboxSlotContributionModel['Slot'],
  ): void {
    ClearEl(slotEl);
    const selectedThreadID = this.streamState.SelectedThreadID;
    if (
      this.data.SlotContributionsThreadID !== undefined &&
      !sameThreadSelection(this.data.SlotContributionsThreadID, selectedThreadID)
    ) {
      // Slot payload belongs to a different thread -> keep slot strictly empty (0px).
      return;
    }

    const matching = this.data.SlotContributions.filter(
      (c) =>
        c.Slot === slotName &&
        (c.ThreadID === undefined || sameThreadSelection(c.ThreadID, selectedThreadID)),
    );
    if (matching.length === 0) {
      // Strictly empty -> CSS `:empty { display: none }` guarantees 0px AI chrome at rest!
      return;
    }

    for (const contrib of matching) {
      const card = CreateEl(doc, 'div', 'mj-inbox-slot-card');
      card.dataset['testid'] = `inbox-slot-card-${contrib.ExtensionDriverClass}`;

      const head = CreateEl(doc, 'div', 'mj-inbox-slot-head');
      const title = CreateEl(doc, 'span', 'mj-inbox-slot-title', contrib.Title);
      title.appendChild(CreateEl(doc, 'span', 'mj-inbox-slot-badge', contrib.Slot));
      head.appendChild(title);
      card.appendChild(head);

      if (contrib.Summary) {
        card.appendChild(CreateEl(doc, 'div', 'mj-inbox-slot-summary', contrib.Summary));
      }

      if (contrib.Metrics && contrib.Metrics.length > 0) {
        const grid = CreateEl(doc, 'div', 'mj-inbox-form-grid');
        for (const m of contrib.Metrics) {
          const box = CreateEl(doc, 'div', 'mj-inbox-card-row');
          box.append(
            CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', m.Label),
            CreateEl(doc, 'strong', undefined, m.Value),
          );
          grid.appendChild(box);
        }
        card.appendChild(grid);
      }

      if (contrib.ActionLabel && contrib.ActionDraftText) {
        const draftText = contrib.ActionDraftText;
        const sourceThreadID =
          contrib.ThreadID !== undefined
            ? contrib.ThreadID
            : this.data.SlotContributionsThreadID !== undefined
              ? this.data.SlotContributionsThreadID
              : selectedThreadID;
        const btn = CreateBtn(doc, 'mj-inbox-btn-secondary', contrib.ActionLabel, 'inbox-slot-insert-draft');
        this.slotListeners.Add(btn, 'click', () => {
          if (!sourceThreadID || !InboxIdsEqual(this.streamState.SelectedThreadID, sourceThreadID)) {
            return;
          }
          const inserted = this.composerCtrl?.InsertDraftText(draftText, sourceThreadID) ?? false;
          if (inserted) {
            this.pushToast('Agent draft inserted into composer for human review.', 'info');
          }
        });
        card.appendChild(btn);
      }

      slotEl.appendChild(card);
    }
  }

  private handleTrustImageSender(senderAddress: string): void {
    const cleaned = senderAddress.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) return;
    const current = NormalizeTrustedImageSenders(this.layoutPrefs.TrustedImageSenders);
    if (!current.includes(cleaned)) {
      this.changeLayout({ TrustedImageSenders: [...current, cleaned] });
      this.pushToast(`Always loading images from ${cleaned}.`, 'info');
    }
  }

  private resolveEffectiveAutoMarkReadDelayMs(): number {
    if (this.explicitAutoMarkReadDelayMsOverride !== null) {
      return this.explicitAutoMarkReadDelayMsOverride;
    }
    const seconds =
      this.layoutPrefs.AutoMarkReadDelaySeconds ?? DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS;
    return Math.max(0, seconds) * MS_PER_SECOND;
  }

  /**
   * Synchronizes a host-driven manual read-state mutation (such as a Notification detail header
   * or custom card Mark Read/Unread button) into sticky-unread and auto-mark-read state.
   */
  public NotifyManualReadStateChange(threadID: string, isRead: boolean): void {
    const key = threadID.trim().toLowerCase();
    if (InboxIdsEqual(this.autoMarkReadPendingThreadId, threadID)) {
      this.clearAutoMarkReadTimer();
    }
    this.pendingInteractionMarkReadThreadIds.delete(key);
    this.readActionSeqByThread.set(key, (this.readActionSeqByThread.get(key) ?? 0) + 1);
    if (isRead) {
      this.manuallyMarkedUnreadThreadIds.delete(key);
    } else {
      this.manuallyMarkedUnreadThreadIds.add(key);
    }
  }

  private bindReaderInteractionListeners(readerPane: HTMLElement): void {
    this.readerInteractionListeners.Clear();
    const captureOpts: AddEventListenerOptions = { capture: true };
    this.readerInteractionListeners.Add(
      readerPane,
      'click',
      (event) => this.handleDetailPaneInteraction(event, readerPane, 'click'),
      captureOpts,
    );
    this.readerInteractionListeners.Add(
      readerPane,
      'focusin',
      (event) => this.handleDetailPaneInteraction(event, readerPane, 'focusin'),
      captureOpts,
    );
    this.readerInteractionListeners.Add(
      readerPane,
      'keydown',
      (event) => this.handleDetailPaneInteraction(event, readerPane, 'keydown'),
      captureOpts,
    );
    const win = readerPane.ownerDocument.defaultView;
    if (win) {
      this.readerInteractionListeners.Add(win, 'blur', () => {
        this.handleSandboxedFrameFocusInteraction(readerPane);
      });
    }
  }

  private handleSandboxedFrameFocusInteraction(readerPane: HTMLElement): void {
    if (this.isDestroyed || this.schedulingActive || this.streamState.ActiveView === 'calendar') {
      return;
    }
    if ((this.layoutPrefs.AutoMarkReadMode ?? 'on-open') === 'manual') {
      return;
    }
    const activeEl = readerPane.ownerDocument.activeElement;
    if (!activeEl || activeEl.tagName !== 'IFRAME' || !readerPane.contains(activeEl)) {
      return;
    }
    const selectedId = this.streamState.SelectedThreadID;
    if (!selectedId) {
      return;
    }
    const selected = this.data.Threads.find((t) => InboxIdsEqual(t.ID, selectedId));
    if (!selected || selected.IsRead) {
      return;
    }
    this.scheduleInteractionMarkRead(selected.ID);
  }

  private handleDetailPaneInteraction(
    event: Event,
    scopeEl: HTMLElement,
    kind: 'click' | 'focusin' | 'keydown',
  ): void {
    if (this.isDestroyed || this.schedulingActive || this.streamState.ActiveView === 'calendar') {
      return;
    }
    if ((this.layoutPrefs.AutoMarkReadMode ?? 'on-open') === 'manual') {
      return;
    }
    const selectedId = this.streamState.SelectedThreadID;
    if (!selectedId) {
      return;
    }
    const selected = this.data.Threads.find((t) => InboxIdsEqual(t.ID, selectedId));
    if (!selected || selected.IsRead) {
      return;
    }

    const rawTarget = event.target;
    const targetEl =
      rawTarget instanceof Element
        ? rawTarget
        : rawTarget instanceof Node
          ? rawTarget.parentElement
          : null;
    if (!targetEl || !scopeEl.contains(targetEl)) {
      return;
    }
    if (targetEl.closest(SKIP_AUTO_MARK_READ_SELECTOR)) {
      return;
    }

    let interactiveEl: Element | null = null;
    if (kind === 'click') {
      interactiveEl = targetEl.closest(INTERACTIVE_DETAIL_CLICK_SELECTOR);
    } else if (kind === 'focusin') {
      const inComposer = Boolean(this.composerDockEl && this.composerDockEl.contains(targetEl));
      interactiveEl = targetEl.closest(
        inComposer ? INTERACTIVE_DETAIL_CLICK_SELECTOR : INTERACTIVE_DETAIL_FOCUS_SELECTOR,
      );
    } else {
      const keyEvent = event as KeyboardEvent;
      if (
        (keyEvent.key !== 'Enter' && keyEvent.key !== ' ') ||
        keyEvent.altKey ||
        keyEvent.ctrlKey ||
        keyEvent.metaKey
      ) {
        return;
      }
      if (targetEl.closest(NATIVE_INTERACTIVE_SELECTOR)) {
        return;
      }
      interactiveEl = targetEl.closest(CUSTOM_ACTIVATABLE_ROLE_SELECTOR);
    }

    if (!interactiveEl || !scopeEl.contains(interactiveEl)) {
      return;
    }
    if (interactiveEl.closest(SKIP_AUTO_MARK_READ_SELECTOR)) {
      return;
    }
    if (
      interactiveEl.getAttribute('aria-disabled') === 'true' ||
      ('disabled' in interactiveEl && Boolean((interactiveEl as HTMLButtonElement).disabled))
    ) {
      return;
    }

    this.scheduleInteractionMarkRead(selected.ID);
  }

  private scheduleInteractionMarkRead(threadID: string): void {
    if (this.isDestroyed || this.schedulingActive || this.streamState.ActiveView === 'calendar') {
      return;
    }
    if ((this.layoutPrefs.AutoMarkReadMode ?? 'on-open') === 'manual') {
      return;
    }
    const key = threadID.trim().toLowerCase();
    if (
      this.manuallyMarkedUnreadThreadIds.has(key) ||
      this.autoMarkReadInFlight.has(key) ||
      this.pendingInteractionMarkReadThreadIds.has(key)
    ) {
      return;
    }
    const current = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
    if (!current || current.IsRead) {
      return;
    }

    const capturedReadSeq = this.readActionSeqByThread.get(key) ?? 0;
    this.pendingInteractionMarkReadThreadIds.add(key);

    // Defer via microtask so the clicked control's own synchronous click/focusin handler executes
    // before optimistic syncView() re-renders detail chrome or detaches button listeners.
    queueMicrotask(() => {
      this.pendingInteractionMarkReadThreadIds.delete(key);
      if (this.isDestroyed || this.schedulingActive || this.streamState.ActiveView === 'calendar') {
        return;
      }
      if ((this.layoutPrefs.AutoMarkReadMode ?? 'on-open') === 'manual') {
        return;
      }
      if (!InboxIdsEqual(this.streamState.SelectedThreadID, threadID)) {
        return;
      }
      if ((this.readActionSeqByThread.get(key) ?? 0) !== capturedReadSeq) {
        return;
      }
      if (this.manuallyMarkedUnreadThreadIds.has(key)) {
        return;
      }
      const latest = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
      if (!latest || latest.IsRead) {
        return;
      }
      if (InboxIdsEqual(this.autoMarkReadPendingThreadId, threadID)) {
        this.clearAutoMarkReadTimer();
      }
      this.maybeAutoMarkThreadRead(threadID, true);
    });
  }

  private clearAutoMarkReadTimer(): void {
    if (this.autoMarkReadTimer !== null) {
      clearTimeout(this.autoMarkReadTimer);
      this.autoMarkReadTimer = null;
    }
    this.autoMarkReadPendingThreadId = null;
  }

  private handleUserThreadSelectionChange(
    previousThreadId: string | null,
    nextThreadId: string | null,
    _selectionSource: 'pointer' | 'keyboard' = 'pointer',
    syncAfterOptimistic = true,
  ): void {
    // Switching away before the linger delay elapses ALWAYS cancels the pending mark-read timer
    // so the departed thread stays unread (Outlook-style "Wait N seconds before marking read").
    this.clearAutoMarkReadTimer();
    const mode = this.layoutPrefs.AutoMarkReadMode ?? 'on-open';
    const selectionChanged = Boolean(nextThreadId && !InboxIdsEqual(previousThreadId, nextThreadId));
    const departedPrevious = Boolean(
      previousThreadId && (!nextThreadId || !InboxIdsEqual(previousThreadId, nextThreadId)),
    );

    if (departedPrevious && previousThreadId && mode === 'on-selection-change') {
      this.maybeAutoMarkThreadRead(previousThreadId, syncAfterOptimistic);
    }

    if (!nextThreadId) return;

    if (selectionChanged) {
      // User explicitly navigated to this thread (including from null selection): clear any prior sticky MarkUnread override.
      this.manuallyMarkedUnreadThreadIds.delete(nextThreadId.toLowerCase());
    }

    if (mode === 'on-open') {
      const delayMs = this.resolveEffectiveAutoMarkReadDelayMs();
      if (delayMs <= 0) {
        this.maybeAutoMarkThreadRead(nextThreadId, syncAfterOptimistic);
      } else {
        this.scheduleAutoMarkReadOnOpen(nextThreadId);
      }
    }
  }

  private scheduleAutoMarkReadOnOpen(threadID: string): void {
    if (this.schedulingActive || this.streamState.ActiveView === 'calendar') {
      return;
    }
    const key = threadID.toLowerCase();
    if (this.manuallyMarkedUnreadThreadIds.has(key)) {
      return;
    }
    const thread = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
    if (!thread || thread.IsRead) {
      return;
    }
    const delayMs = this.resolveEffectiveAutoMarkReadDelayMs();
    if (delayMs <= 0) {
      this.maybeAutoMarkThreadRead(threadID, true);
      return;
    }
    this.clearAutoMarkReadTimer();
    this.autoMarkReadPendingThreadId = threadID;
    this.autoMarkReadTimer = setTimeout(() => {
      this.autoMarkReadTimer = null;
      this.autoMarkReadPendingThreadId = null;
      if (this.isDestroyed || this.schedulingActive || this.streamState.ActiveView === 'calendar') return;
      if ((this.layoutPrefs.AutoMarkReadMode ?? 'on-open') !== 'on-open') return;
      if (!InboxIdsEqual(this.streamState.SelectedThreadID, threadID)) return;
      this.maybeAutoMarkThreadRead(threadID, true);
    }, delayMs);
  }

  private maybeAutoMarkThreadRead(threadID: string, syncAfterOptimistic = true): void {
    const key = threadID.trim().toLowerCase();
    if (this.manuallyMarkedUnreadThreadIds.has(key) || this.autoMarkReadInFlight.has(key)) {
      return;
    }
    const target = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
    if (!target || target.IsRead) {
      return;
    }

    const before = new BeforeThreadActionEventArgs(threadID, 'MarkRead');
    this.callbacks.OnBeforeThreadAction?.(before);
    if (before.Cancel) {
      return;
    }

    const prevIsRead = target.IsRead;
    const prevUnreadCount = target.UnreadCount;
    const seq = (this.readActionSeqByThread.get(key) ?? 0) + 1;
    this.readActionSeqByThread.set(key, seq);

    // Pin thread in UnreadOnly view while still selected so UpdateData never jumps away from the reader.
    if (this.streamState.UnreadOnly && InboxIdsEqual(this.streamState.SelectedThreadID, threadID)) {
      this.pinnedReadThreadIDInUnreadView = threadID;
    }

    // Optimistically mark read in UI without yanking the reader pane off the active thread when UnreadOnly is on.
    this.data.Threads = this.data.Threads.map((t) =>
      InboxIdsEqual(t.ID, threadID) ? { ...t, IsRead: true, UnreadCount: 0 } : t,
    );
    if (syncAfterOptimistic) {
      this.syncView(false);
    }

    const onThreadAction = this.callbacks.OnThreadAction;
    if (!onThreadAction) {
      this.callbacks.OnAfterThreadAction?.(new AfterThreadActionEventArgs(threadID, 'MarkRead', true, null));
      return;
    }

    // Wrap inside `Promise.resolve().then(...)` so even a synchronous throw triggers rollback & releases the in-flight slot.
    const inFlightPromise = Promise.resolve()
      .then(() => onThreadAction(threadID, 'MarkRead'))
      .then((ok) => {
        if (this.isDestroyed) return;
        this.callbacks.OnAfterThreadAction?.(
          new AfterThreadActionEventArgs(threadID, 'MarkRead', Boolean(ok), null),
        );
        if (
          !ok &&
          !this.manuallyMarkedUnreadThreadIds.has(key) &&
          this.readActionSeqByThread.get(key) === seq
        ) {
          this.data.Threads = this.data.Threads.map((t) =>
            InboxIdsEqual(t.ID, threadID)
              ? { ...t, IsRead: prevIsRead, UnreadCount: prevUnreadCount }
              : t,
          );
          this.syncView(false);
        }
      })
      .catch((err) => {
        if (this.isDestroyed) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.OnAfterThreadAction?.(
          new AfterThreadActionEventArgs(threadID, 'MarkRead', false, msg),
        );
        if (
          !this.manuallyMarkedUnreadThreadIds.has(key) &&
          this.readActionSeqByThread.get(key) === seq
        ) {
          this.data.Threads = this.data.Threads.map((t) =>
            InboxIdsEqual(t.ID, threadID)
              ? { ...t, IsRead: prevIsRead, UnreadCount: prevUnreadCount }
              : t,
          );
          this.syncView(false);
        }
      })
      .finally(() => {
        if (this.autoMarkReadInFlight.get(key) === inFlightPromise) {
          this.autoMarkReadInFlight.delete(key);
        }
      });

    this.autoMarkReadInFlight.set(key, inFlightPromise);
  }

  private refocusThreadRow(threadID: string): void {
    if (this.isDestroyed || !this.listHostEl) return;
    const rows = this.listHostEl.querySelectorAll<HTMLButtonElement>('.mj-inbox-thread-row');
    for (const row of rows) {
      if (InboxIdsEqual(row.dataset['threadId'], threadID)) {
        row.focus();
        return;
      }
    }
  }

  private openThreadContextMenu(thread: InboxThreadModel, event: MouseEvent): void {
    if (!this.contextMenuCtrl) return;
    if (IsNotificationThread(thread)) {
      const notifItems: InboxContextMenuItem[] = [
        {
          Kind: 'action',
          ID: 'toggle-read',
          Label: thread.IsRead ? 'Mark as Unread' : 'Mark as Read',
          IconClass: thread.IsRead ? 'fa-regular fa-envelope' : 'fa-regular fa-envelope-open',
          ShortcutHint: 'u',
          TestId: 'inbox-ctx-thread-toggle-read',
          OnSelect: () => {
            void this.executeThreadAction(thread.ID, thread.IsRead ? 'MarkUnread' : 'MarkRead').then(() => {
              this.refocusThreadRow(thread.ID);
            });
          },
        },
      ];
      if (thread.NeedsAction && !thread.ActionCompletedAt && this.callbacks.OnNotificationMarkDone) {
        notifItems.push({
          Kind: 'action',
          ID: 'mark-done',
          Label: 'Mark as Done',
          IconClass: 'fa-solid fa-check',
          TestId: 'inbox-ctx-notification-mark-done',
          OnSelect: () => {
            this.callbacks.OnNotificationMarkDone?.(thread.ID);
          },
        });
      }
      this.contextMenuCtrl.Open({
        X: event.clientX,
        Y: event.clientY,
        Items: notifItems,
        AriaLabel: 'Notification actions',
      });
      return;
    }
    const selectedVisible = this.getSelectedVisibleThreads();
    const targets = ResolveContextMenuTargetThreads(thread, selectedVisible);
    if (targets.length > 1) {
      this.openBulkThreadContextMenu(targets, event);
      return;
    }

    const caps = ResolveThreadCapabilities(thread, this.data.ChannelTypes);
    const snoozeWithPreset = (preset: InboxSnoozePreset, label: string): void => {
      const snoozedUntil = ComputeSnoozePresetIso(preset);
      void this.executeThreadAction(thread.ID, 'Snooze', { SnoozedUntil: snoozedUntil }).then((ok) => {
        if (!this.isDestroyed && ok) {
          this.pushToast(`Snoozed until ${label}.`, 'info');
        }
      });
    };

    const items: InboxContextMenuItem[] =
      thread.Status === 'Trash'
        ? [
            {
              Kind: 'action',
              ID: 'toggle-read',
              Label: thread.IsRead ? 'Mark as Unread' : 'Mark as Read',
              IconClass: thread.IsRead ? 'fa-regular fa-envelope' : 'fa-regular fa-envelope-open',
              ShortcutHint: 'u',
              TestId: 'inbox-ctx-thread-toggle-read',
              OnSelect: () => {
                void this.executeThreadAction(thread.ID, thread.IsRead ? 'MarkUnread' : 'MarkRead').then(() => {
                  this.refocusThreadRow(thread.ID);
                });
              },
            },
            ...(caps.SupportsRestoreFromTrash
              ? [
                  {
                    Kind: 'action' as const,
                    ID: 'restore-from-trash',
                    Label: 'Restore to Inbox',
                    IconClass: 'fa-solid fa-rotate-left',
                    TestId: 'inbox-ctx-thread-restore',
                    OnSelect: () => {
                      void this.executeThreadAction(thread.ID, 'Restore');
                    },
                  },
                ]
              : []),
            ...(caps.SupportsDelete || caps.SupportsTrash
              ? [
                  {
                    Kind: 'action' as const,
                    ID: 'permanent-delete',
                    Label: 'Delete Permanently',
                    IconClass: 'fa-solid fa-trash-can',
                    Tone: 'danger' as const,
                    TestId: 'inbox-ctx-thread-permanent-delete',
                    OnSelect: () => {
                      void this.executeThreadAction(thread.ID, 'PermanentDelete');
                    },
                  },
                ]
              : []),
          ]
        : [
            {
              Kind: 'action',
              ID: 'toggle-read',
              Label: thread.IsRead ? 'Mark as Unread' : 'Mark as Read',
              IconClass: thread.IsRead ? 'fa-regular fa-envelope' : 'fa-regular fa-envelope-open',
              ShortcutHint: 'u',
              TestId: 'inbox-ctx-thread-toggle-read',
              OnSelect: () => {
                void this.executeThreadAction(thread.ID, thread.IsRead ? 'MarkUnread' : 'MarkRead').then(() => {
                  this.refocusThreadRow(thread.ID);
                });
              },
            },
            {
              Kind: 'action',
              ID: 'toggle-star',
              Label: thread.IsStarred ? 'Unstar' : 'Star',
              IconClass: thread.IsStarred ? 'fa-solid fa-star' : 'fa-regular fa-star',
              Disabled: !caps.SupportsStar,
              BadgeText: !caps.SupportsStar ? 'Unsupported' : undefined,
              Tooltip: !caps.SupportsStar ? 'Starring is not supported by this channel.' : undefined,
              TestId: 'inbox-ctx-thread-toggle-star',
              OnSelect: () => {
                void this.executeThreadAction(thread.ID, thread.IsStarred ? 'Unstar' : 'Star').then(() => {
                  this.refocusThreadRow(thread.ID);
                });
              },
            },
            ...(caps.SupportsArchive
              ? [
                  {
                    Kind: 'action' as const,
                    ID: 'toggle-archive',
                    Label: thread.Status === 'Archived' ? 'Reopen' : 'Archive',
                    IconClass:
                      thread.Status === 'Archived' ? 'fa-solid fa-box-open' : 'fa-solid fa-box-archive',
                    ShortcutHint: 'e',
                    TestId: 'inbox-ctx-thread-toggle-archive',
                    OnSelect: () => {
                      void this.executeThreadAction(
                        thread.ID,
                        thread.Status === 'Archived' ? 'Reopen' : 'Archive',
                      );
                    },
                  },
                ]
              : []),
            ...(caps.SupportsDelete
              ? [
                  {
                    Kind: 'action' as const,
                    ID: 'delete-thread',
                    Label: 'Delete',
                    IconClass: 'fa-regular fa-trash-can',
                    Tone: 'danger' as const,
                    TestId: 'inbox-ctx-thread-delete',
                    OnSelect: () => {
                      void this.executeThreadAction(thread.ID, 'Delete');
                    },
                  },
                ]
              : []),
            ...(this.callbacks.OnSetThreadTags
              ? [
                  {
                    Kind: 'action' as const,
                    ID: 'edit-tags',
                    Label: 'Add / Edit Tags',
                    IconClass: 'fa-solid fa-tag',
                    ShortcutHint: 'l',
                    Disabled: !caps.SupportsTags,
                    BadgeText: !caps.SupportsTags ? 'Unsupported' : undefined,
                    Tooltip: !caps.SupportsTags ? 'Tagging is not supported by this channel.' : undefined,
                    TestId: 'inbox-ctx-thread-edit-tags',
                    OnSelect: () => {
                      if (!InboxIdsEqual(this.streamState.SelectedThreadID, thread.ID)) {
                        this.streamState = { ...this.streamState, SelectedThreadID: thread.ID };
                        this.syncView(true);
                      }
                      this.threadDetailCtrl?.OpenTagPicker();
                    },
                  },
                ]
              : []),
            {
              Kind: 'submenu',
              ID: 'snooze',
              Label: 'Snooze',
              IconClass: 'fa-regular fa-clock',
              Disabled: !caps.SupportsSnooze,
              BadgeText: !caps.SupportsSnooze ? 'Unsupported' : undefined,
              Tooltip: !caps.SupportsSnooze ? 'Snoozing is not supported by this channel.' : undefined,
              TestId: 'inbox-ctx-thread-snooze',
              Items: [
                {
                  Kind: 'action',
                  ID: 'snooze-later-today',
                  Label: 'Later Today',
                  IconClass: 'fa-regular fa-sun',
                  TestId: 'inbox-ctx-snooze-later-today',
                  OnSelect: () => snoozeWithPreset('laterToday', 'Later Today'),
                },
                {
                  Kind: 'action',
                  ID: 'snooze-tomorrow',
                  Label: 'Tomorrow 9 AM',
                  IconClass: 'fa-regular fa-calendar',
                  TestId: 'inbox-ctx-snooze-tomorrow',
                  OnSelect: () => snoozeWithPreset('tomorrowMorning', 'Tomorrow 9:00 AM'),
                },
                {
                  Kind: 'action',
                  ID: 'snooze-next-week',
                  Label: 'Next Week',
                  IconClass: 'fa-solid fa-calendar-week',
                  TestId: 'inbox-ctx-snooze-next-week',
                  OnSelect: () => snoozeWithPreset('nextWeek', 'Next Monday 9:00 AM'),
                },
              ],
            },
            { Kind: 'separator', ID: 'sep-ai' },
            {
              Kind: 'action',
              ID: 'ai-triage',
              Label: 'AI Triage',
              IconClass: 'fa-solid fa-wand-magic-sparkles',
              Disabled: !this.callbacks.OnTriageThread,
              TestId: 'inbox-ctx-thread-ai-triage',
              OnSelect: () => {
                void this.runTriageForThread(thread.ID);
              },
            },
          ];

    const rowEl =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('.mj-inbox-thread-row')
        : null;
    const returnEl = rowEl ?? (event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
    this.contextMenuCtrl.Open({
      X: event.clientX,
      Y: event.clientY,
      AriaLabel: `Actions for ${thread.Subject || 'conversation'}`,
      TestId: 'inbox-thread-context-menu',
      Items: items,
      ReturnFocusEl: returnEl,
    });
  }

  private openBulkThreadContextMenu(
    targets: ReadonlyArray<InboxThreadModel>,
    event: MouseEvent,
  ): void {
    if (!this.contextMenuCtrl) return;
    const capturedRevision = this.multiSelectRevision;
    const capturedIds = targets.map((t) => t.ID);
    const capturedMenuFingerprint = this.computeBulkContextMenuFingerprint(targets);
    const runWithLiveTargets = (fn: (liveTargets: InboxThreadModel[]) => void): void => {
      const liveTargets = this.resolveLiveBulkContextTargets(
        capturedRevision,
        capturedIds,
        capturedMenuFingerprint,
      );
      if (liveTargets) {
        fn(liveTargets);
      }
    };

    const summary = SummarizeBulkThreadSelection(targets);
    const channelTypes = this.data.ChannelTypes;
    const archiveAction = ResolveBulkToggleAction(targets, 'archive', channelTypes);
    const archiveElig = EvaluateBulkActionEligibility(targets, archiveAction, channelTypes);
    const snoozeElig = EvaluateBulkActionEligibility(targets, 'Snooze', channelTypes);
    const starAction = ResolveBulkToggleAction(targets, 'star', channelTypes);
    const starElig = EvaluateBulkActionEligibility(targets, starAction, channelTypes);
    const tagElig = EvaluateBulkActionEligibility(targets, 'AddTag', channelTypes, {
      HasTagHandler: Boolean(this.callbacks.OnSetThreadTags),
    });

    const formatBadge = (elig: ReturnType<typeof EvaluateBulkActionEligibility>): string | undefined => {
      if (!elig.CanExecute) return 'Unsupported';
      if (elig.UnsupportedThreads.length > 0) {
        return `${elig.EligibleThreads.length}/${targets.length}`;
      }
      return undefined;
    };

    const items: InboxContextMenuItem[] = [
      {
        Kind: 'header',
        ID: 'bulk-header',
        Label: `${summary.Count} threads selected`,
        Subtitle: summary.IsHeterogeneous ? summary.ProviderNames.join(' · ') : summary.ProviderNames[0],
        IconClass: 'fa-solid fa-layer-group',
        TestId: 'inbox-ctx-bulk-header',
      },
      { Kind: 'separator', ID: 'sep-bulk-header' },
    ];

    if (summary.UnreadCount > 0) {
      items.push({
        Kind: 'action',
        ID: 'bulk-mark-read',
        Label: 'Mark as Read',
        IconClass: 'fa-regular fa-envelope-open',
        ShortcutHint: 'u',
        TestId: 'inbox-ctx-bulk-mark-read',
        OnSelect: () => {
          runWithLiveTargets((live) => {
            void this.executeBulkThreadAction(live, 'MarkRead');
          });
        },
      });
    }
    if (summary.ReadCount > 0) {
      items.push({
        Kind: 'action',
        ID: 'bulk-mark-unread',
        Label: 'Mark as Unread',
        IconClass: 'fa-regular fa-envelope',
        TestId: 'inbox-ctx-bulk-mark-unread',
        OnSelect: () => {
          runWithLiveTargets((live) => {
            void this.executeBulkThreadAction(live, 'MarkUnread');
          });
        },
      });
    }

    const allTrash = targets.length > 0 && targets.every((t) => t.Status === 'Trash');
    if (allTrash) {
      const restoreElig = EvaluateBulkActionEligibility(targets, 'Restore', channelTypes);
      const permDeleteElig = EvaluateBulkActionEligibility(targets, 'PermanentDelete', channelTypes);
      if (restoreElig.CanExecute) {
        items.push({
          Kind: 'action',
          ID: 'bulk-restore',
          Label: 'Restore to Inbox',
          IconClass: 'fa-solid fa-rotate-left',
          BadgeText: formatBadge(restoreElig),
          Tooltip: restoreElig.PartialSupportNote ?? undefined,
          TestId: 'inbox-ctx-bulk-restore',
          OnSelect: () => {
            runWithLiveTargets((live) => {
              void this.executeBulkThreadAction(live, 'Restore');
            });
          },
        });
      }
      if (permDeleteElig.CanExecute) {
        items.push({
          Kind: 'action',
          ID: 'bulk-permanent-delete',
          Label: 'Delete Permanently',
          IconClass: 'fa-solid fa-trash-can',
          Tone: 'danger',
          BadgeText: formatBadge(permDeleteElig),
          Tooltip: permDeleteElig.PartialSupportNote ?? undefined,
          TestId: 'inbox-ctx-bulk-permanent-delete',
          OnSelect: () => {
            runWithLiveTargets((live) => {
              void this.executeBulkThreadAction(live, 'PermanentDelete');
            });
          },
        });
      }
    } else {
      if (archiveElig.CanExecute) {
        items.push({
          Kind: 'action',
          ID: 'bulk-archive',
          Label: archiveAction === 'Archive' ? 'Archive' : 'Reopen',
          IconClass: archiveAction === 'Archive' ? 'fa-solid fa-box-archive' : 'fa-solid fa-box-open',
          ShortcutHint: 'e',
          BadgeText: formatBadge(archiveElig),
          Tooltip: archiveElig.DisabledReason ?? archiveElig.PartialSupportNote ?? undefined,
          TestId: 'inbox-ctx-bulk-archive',
          OnSelect: () => {
            runWithLiveTargets((live) => {
              void this.executeBulkThreadAction(live, archiveAction);
            });
          },
        });
      }
      const deleteElig = EvaluateBulkActionEligibility(targets, 'Delete', channelTypes);
      if (deleteElig.CanExecute) {
        items.push({
          Kind: 'action',
          ID: 'bulk-delete',
          Label: 'Delete',
          IconClass: 'fa-regular fa-trash-can',
          Tone: 'danger',
          BadgeText: formatBadge(deleteElig),
          Tooltip: deleteElig.DisabledReason ?? deleteElig.PartialSupportNote ?? undefined,
          TestId: 'inbox-ctx-bulk-delete',
          OnSelect: () => {
            runWithLiveTargets((live) => {
              void this.executeBulkThreadAction(live, 'Delete');
            });
          },
        });
      }
      items.push(
        {
          Kind: 'submenu',
          ID: 'bulk-snooze',
          Label: 'Snooze',
          IconClass: 'fa-regular fa-clock',
          Disabled: !snoozeElig.CanExecute,
          BadgeText: formatBadge(snoozeElig),
          Tooltip: snoozeElig.DisabledReason ?? snoozeElig.PartialSupportNote ?? undefined,
          TestId: 'inbox-ctx-bulk-snooze',
          Items: [
            {
              Kind: 'action',
              ID: 'bulk-snooze-later-today',
              Label: 'Later Today',
              IconClass: 'fa-regular fa-sun',
              TestId: 'inbox-ctx-snooze-later-today',
              OnSelect: () => {
                runWithLiveTargets((live) => {
                  void this.executeBulkThreadAction(
                    live,
                    'Snooze',
                    { SnoozedUntil: ComputeSnoozePresetIso('laterToday') },
                    'Later Today',
                  );
                });
              },
            },
            {
              Kind: 'action',
              ID: 'bulk-snooze-tomorrow',
              Label: 'Tomorrow 9 AM',
              IconClass: 'fa-regular fa-calendar',
              TestId: 'inbox-ctx-snooze-tomorrow',
              OnSelect: () => {
                runWithLiveTargets((live) => {
                  void this.executeBulkThreadAction(
                    live,
                    'Snooze',
                    { SnoozedUntil: ComputeSnoozePresetIso('tomorrowMorning') },
                    'Tomorrow 9:00 AM',
                  );
                });
              },
            },
            {
              Kind: 'action',
              ID: 'bulk-snooze-next-week',
              Label: 'Next Week',
              IconClass: 'fa-solid fa-calendar-week',
              TestId: 'inbox-ctx-snooze-next-week',
              OnSelect: () => {
                runWithLiveTargets((live) => {
                  void this.executeBulkThreadAction(
                    live,
                    'Snooze',
                    { SnoozedUntil: ComputeSnoozePresetIso('nextWeek') },
                    'Next Monday 9:00 AM',
                  );
                });
              },
            },
          ],
        },
        {
          Kind: 'action',
          ID: 'bulk-star',
          Label: starAction === 'Star' ? 'Star' : 'Unstar',
          IconClass: starAction === 'Star' ? 'fa-regular fa-star' : 'fa-solid fa-star',
          Disabled: !starElig.CanExecute,
          BadgeText: formatBadge(starElig),
          Tooltip: starElig.DisabledReason ?? starElig.PartialSupportNote ?? undefined,
          TestId: 'inbox-ctx-bulk-star',
          OnSelect: () => {
            runWithLiveTargets((live) => {
              void this.executeBulkThreadAction(live, starAction);
            });
          },
        },
      );
    }

    const tagStates = CollectBulkTagStates(tagElig.EligibleThreads, this.collectAvailableWorkspaceTags());
    const tagSubmenuItems: InboxContextMenuItem[] = tagStates.map((st) => {
      const nextMode: 'add' | 'remove' = st.Coverage === 'all' ? 'remove' : 'add';
      return {
        Kind: 'action' as const,
        ID: `bulk-tag-${st.Tag.toLowerCase()}`,
        Label: st.Tag,
        IconClass:
          st.Coverage === 'all'
            ? 'fa-solid fa-check'
            : st.Coverage === 'some'
              ? 'fa-solid fa-minus'
              : 'fa-solid fa-tag',
        BadgeText:
          st.Coverage === 'all'
            ? 'Remove'
            : st.Coverage === 'some'
              ? `${st.AppliedCount}/${st.TotalCount}`
              : 'Add',
        TestId: `inbox-ctx-bulk-tag-${st.Tag.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        OnSelect: () => {
          runWithLiveTargets((live) => {
            void this.executeBulkSetTag(live, st.Tag, nextMode);
          });
        },
      };
    });
    if (tagSubmenuItems.length > 0) {
      tagSubmenuItems.push({ Kind: 'separator', ID: 'sep-bulk-tag-new' });
    }
    tagSubmenuItems.push({
      Kind: 'action',
      ID: 'bulk-tag-new',
      Label: 'Add new tag…',
      IconClass: 'fa-solid fa-plus',
      TestId: 'inbox-ctx-bulk-new-tag',
      OnSelect: () => {
        runWithLiveTargets(() => {
          this.threadListCtrl?.OpenBulkTagPopover();
        });
      },
    });

    items.push(
      {
        Kind: 'submenu',
        ID: 'bulk-tags',
        Label: 'Tags',
        IconClass: 'fa-solid fa-tag',
        Disabled: !tagElig.CanExecute,
        BadgeText: formatBadge(tagElig),
        Tooltip: tagElig.DisabledReason ?? tagElig.PartialSupportNote ?? undefined,
        TestId: 'inbox-ctx-bulk-tags',
        Items: tagSubmenuItems,
      },
      { Kind: 'separator', ID: 'sep-bulk-clear' },
      {
        Kind: 'action',
        ID: 'bulk-clear-selection',
        Label: 'Clear Selection',
        IconClass: 'fa-solid fa-xmark',
        ShortcutHint: 'Esc',
        TestId: 'inbox-ctx-bulk-clear',
        OnSelect: () => {
          this.ClearMultiSelection();
        },
      },
    );

    const rowEl =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('.mj-inbox-thread-row')
        : null;
    const returnEl = rowEl ?? (event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
    this.isBulkContextMenuOpen = true;
    this.bulkContextMenuFingerprint = capturedMenuFingerprint;
    this.bulkContextMenuTargetIds = [...capturedIds];
    this.contextMenuCtrl.Open({
      X: event.clientX,
      Y: event.clientY,
      AriaLabel: `Bulk actions for ${summary.Count} selected conversations`,
      TestId: 'inbox-thread-context-menu',
      Items: items,
      ReturnFocusEl: returnEl,
      OnClose: () => {
        this.isBulkContextMenuOpen = false;
        this.bulkContextMenuFingerprint = null;
        this.bulkContextMenuTargetIds = [];
      },
    });
  }

  private openMessageContextMenu(
    thread: InboxThreadModel,
    message: InboxMessageModel,
    event: MouseEvent,
  ): void {
    if (!this.contextMenuCtrl) return;
    const plainBody = extractPlainCopyText(message);
    const canAttach = Boolean(GetLatestRealInboxMessage(thread));

    const items: InboxContextMenuItem[] = [
      {
        Kind: 'action',
        ID: 'reply',
        Label: 'Reply',
        IconClass: 'fa-solid fa-reply',
        ShortcutHint: 'r',
        TestId: 'inbox-ctx-msg-reply',
        OnSelect: () => {
          this.composerCtrl?.SetMode('reply');
          this.composerCtrl?.FocusEditor();
        },
      },
      {
        Kind: 'action',
        ID: 'quote-reply',
        Label: 'Quote Reply',
        IconClass: 'fa-solid fa-quote-left',
        TestId: 'inbox-ctx-msg-quote-reply',
        OnSelect: () => {
          this.composerCtrl?.SetMode('reply');
          this.composerCtrl?.InsertQuotedMessage(
            message.SenderName || message.SenderAddress || 'Sender',
            plainBody.slice(0, 320),
          );
        },
      },
      {
        Kind: 'action',
        ID: 'toggle-thread-unread',
        Label: thread.IsRead ? 'Mark Thread Unread' : 'Mark Thread Read',
        IconClass: thread.IsRead ? 'fa-regular fa-envelope' : 'fa-regular fa-envelope-open',
        TestId: 'inbox-ctx-msg-toggle-unread',
        OnSelect: () => {
          void this.executeThreadAction(thread.ID, thread.IsRead ? 'MarkUnread' : 'MarkRead');
        },
      },
      { Kind: 'separator', ID: 'sep-msg-tools' },
      {
        Kind: 'action',
        ID: 'copy-text',
        Label: 'Copy Text',
        IconClass: 'fa-regular fa-copy',
        Disabled: !plainBody,
        TestId: 'inbox-ctx-msg-copy-text',
        OnSelect: () => {
          void this.copyTextToClipboard(plainBody);
        },
      },
      {
        Kind: 'action',
        ID: 'link-record',
        Label: 'Link Record',
        IconClass: 'fa-solid fa-link',
        Disabled: !canAttach,
        TestId: 'inbox-ctx-msg-link-record',
        OnSelect: () => {
          this.attachModalCtrl?.Open(thread);
        },
      },
      {
        Kind: 'action',
        ID: 'view-raw',
        Label: 'View Raw',
        IconClass: 'fa-solid fa-code',
        TestId: 'inbox-ctx-msg-view-raw',
        OnSelect: () => {
          this.threadDetailCtrl?.ToggleRawView(message.ID);
        },
      },
    ];

    const returnEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.contextMenuCtrl.Open({
      X: event.clientX,
      Y: event.clientY,
      AriaLabel: `Message actions for ${message.SenderName || 'message'}`,
      TestId: 'inbox-message-context-menu',
      Items: items,
      ReturnFocusEl: returnEl,
    });
  }

  private async copyTextToClipboard(text: string): Promise<void> {
    if (!text) return;
    try {
      const nav = this.container?.ownerDocument.defaultView?.navigator;
      if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
        await nav.clipboard.writeText(text);
        this.pushToast('Copied message text.', 'info');
        return;
      }
    } catch {
      // Fall through to toast notice.
    }
    this.pushToast('Clipboard access unavailable in this browser context.', 'warning');
  }

  /**
   * Single shared async path for ALL thread actions (both button clicks, context menus, AND keyboard shortcuts).
   * Fires cancellable Before event -> awaits OnThreadAction -> fires After event -> updates local state ONLY on success.
   */
  private async executeThreadAction(
    threadID: string,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
    internal?: { SuppressToast?: boolean; SkipSyncView?: boolean; ConfirmedPermanentDelete?: boolean },
  ): Promise<boolean> {
    if (action === 'PermanentDelete' && !internal?.ConfirmedPermanentDelete) {
      const target = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
      this.openPermanentDeleteConfirmModal(
        [threadID],
        target?.Subject ?? null,
        () => {
          void this.executeThreadActionDetailed(threadID, 'PermanentDelete', options, internal);
        },
      );
      return false;
    }
    const outcome = await this.executeThreadActionDetailed(threadID, action, options, internal);
    return outcome.Ok;
  }

  private async executeThreadActionDetailed(
    threadID: string,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
    internal?: {
      SuppressToast?: boolean;
      SkipSyncView?: boolean;
      ShouldAbort?: () => boolean;
    },
  ): Promise<{ Ok: boolean; Aborted?: boolean; ErrorMessage: string | null }> {
    if (internal?.ShouldAbort?.() || this.isDestroyed) {
      return { Ok: false, Aborted: true, ErrorMessage: null };
    }
    const targetForAction = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
    if (
      targetForAction &&
      IsNotificationThread(targetForAction) &&
      action !== 'MarkRead' &&
      action !== 'MarkUnread'
    ) {
      return { Ok: false, ErrorMessage: null };
    }
    if (targetForAction) {
      const caps = ResolveThreadCapabilities(targetForAction, this.data.ChannelTypes);
      if ((action === 'Archive' || action === 'Reopen') && !caps.SupportsArchive) {
        return { Ok: false, ErrorMessage: 'Archiving is not supported by this channel.' };
      }
      if (action === 'Delete' && !caps.SupportsDelete) {
        return { Ok: false, ErrorMessage: 'Deleting is not supported by this channel.' };
      }
      if (action === 'Restore' && !caps.SupportsRestoreFromTrash) {
        return { Ok: false, ErrorMessage: 'Restoring deleted items is not supported by this channel.' };
      }
      if (action === 'PermanentDelete' && !caps.SupportsTrash && !caps.SupportsDelete) {
        return { Ok: false, ErrorMessage: 'Permanent deletion is not supported by this channel.' };
      }
    }
    const before = new BeforeThreadActionEventArgs(threadID, action, options?.SnoozedUntil);
    this.callbacks.OnBeforeThreadAction?.(before);
    if (before.Cancel) {
      return { Ok: false, ErrorMessage: null };
    }

    const threadKey = threadID.trim().toLowerCase();
    if (action === 'MarkUnread') {
      if (InboxIdsEqual(this.autoMarkReadPendingThreadId, threadID)) {
        this.clearAutoMarkReadTimer();
      }
      this.manuallyMarkedUnreadThreadIds.add(threadKey);
      this.readActionSeqByThread.set(threadKey, (this.readActionSeqByThread.get(threadKey) ?? 0) + 1);
    } else if (action === 'MarkRead') {
      if (InboxIdsEqual(this.autoMarkReadPendingThreadId, threadID)) {
        this.clearAutoMarkReadTimer();
      }
      this.manuallyMarkedUnreadThreadIds.delete(threadKey);
      this.readActionSeqByThread.set(threadKey, (this.readActionSeqByThread.get(threadKey) ?? 0) + 1);
    }

    // Serialize manual Read/Unread mutations behind any in-flight auto-mark-read for the same thread
    // so an out-of-order provider response cannot overwrite the user's explicit choice.
    if (action === 'MarkUnread' || action === 'MarkRead') {
      const pendingAuto = this.autoMarkReadInFlight.get(threadKey);
      if (pendingAuto) {
        await pendingAuto;
      }
    }

    if (internal?.ShouldAbort?.() || this.isDestroyed) {
      return { Ok: false, Aborted: true, ErrorMessage: null };
    }

    let ok = false;
    let errorMessage: string | null = null;
    try {
      if (this.callbacks.OnThreadAction) {
        ok =
          options !== undefined
            ? await this.callbacks.OnThreadAction(threadID, action, options)
            : await this.callbacks.OnThreadAction(threadID, action);
      } else {
        ok = true;
      }
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : String(err);
    }

    if (internal?.ShouldAbort?.() || this.isDestroyed) {
      return { Ok: false, Aborted: true, ErrorMessage: errorMessage };
    }

    this.callbacks.OnAfterThreadAction?.(new AfterThreadActionEventArgs(threadID, action, ok, errorMessage));
    if (ok) {
      this.applyLocalThreadAction(threadID, action, options, internal?.SkipSyncView);
    } else {
      if (action === 'MarkUnread') {
        this.manuallyMarkedUnreadThreadIds.delete(threadKey);
      }
      if (!internal?.SuppressToast) {
        this.pushToast(
          errorMessage
            ? `Action "${action}" failed: ${errorMessage}`
            : `Could not complete "${action}" action. Please try again.`,
          'error',
        );
      }
    }
    return { Ok: ok, ErrorMessage: errorMessage };
  }

  private async runWithBoundedConcurrency<T>(
    items: ReadonlyArray<T>,
    concurrency: number,
    workerFn: (item: T) => Promise<void>,
    shouldAbort?: () => boolean,
  ): Promise<void> {
    let cursor = 0;
    const workerCount = Math.min(Math.max(1, concurrency), items.length);
    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (cursor < items.length) {
            if (shouldAbort?.()) {
              return;
            }
            const idx = cursor++;
            const item = items[idx];
            if (item !== undefined) {
              await workerFn(item);
            }
          }
        })(),
      );
    }
    await Promise.all(workers);
  }

  private async executeBulkThreadAction(
    targets: ReadonlyArray<InboxThreadModel>,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
    snoozeLabel?: string,
    confirmedPermanentDelete = false,
  ): Promise<InboxBulkActionExecutionResult | null> {
    if (targets.length === 0 || this.isBulkActionPending || this.isDestroyed) return null;
    const eligibility = EvaluateBulkActionEligibility(targets, action, this.data.ChannelTypes);
    if (action === 'PermanentDelete' && !confirmedPermanentDelete) {
      if (!eligibility.CanExecute || eligibility.ActionableThreads.length === 0) {
        this.pushToast('Selected items cannot be permanently deleted.', 'info');
        return null;
      }
      const actionable = eligibility.ActionableThreads;
      this.openPermanentDeleteConfirmModal(
        actionable.map((t) => t.ID),
        actionable.length === 1 ? actionable[0]!.Subject : null,
        () => {
          void this.executeBulkThreadAction(targets, action, options, snoozeLabel, true);
        },
      );
      return null;
    }
    const targetIds = targets.map((t) => t.ID);
    const before = new BeforeBulkThreadActionEventArgs(targetIds, action, options?.SnoozedUntil);
    this.callbacks.OnBeforeBulkThreadAction?.(before);
    if (before.Cancel) {
      return null;
    }

    if (!eligibility.CanExecute || eligibility.ActionableThreads.length === 0) {
      const emptyResult: InboxBulkActionExecutionResult = {
        Action: action,
        TotalRequested: targets.length,
        SucceededCount: 0,
        FailedCount: 0,
        SkippedUnsupportedCount: eligibility.UnsupportedThreads.length,
        SkippedNoOpCount: eligibility.AlreadyInTargetStateCount,
        SnoozeLabel: snoozeLabel ?? null,
        Errors: [],
      };
      this.callbacks.OnAfterBulkThreadAction?.(new AfterBulkThreadActionEventArgs(targetIds, emptyResult));
      const feedback = FormatBulkActionFeedback(emptyResult);
      this.pushToast(feedback.Message, feedback.Tone);
      return emptyResult;
    }

    const opGen = ++this.bulkOpGeneration;
    const isStale = (): boolean => this.isDestroyed || opGen !== this.bulkOpGeneration;

    this.isBulkActionPending = true;
    this.syncView(false);

    let succeededCount = 0;
    let failedCount = 0;
    const errors: string[] = [];

    try {
      await this.runWithBoundedConcurrency(
        eligibility.ActionableThreads,
        BULK_ACTION_CONCURRENCY,
        async (thread) => {
          if (isStale() || !this.data.Threads.some((t) => InboxIdsEqual(t.ID, thread.ID))) return;
          try {
            const outcome = await this.executeThreadActionDetailed(thread.ID, action, options, {
              SuppressToast: true,
              SkipSyncView: true,
              ShouldAbort: isStale,
            });
            if (outcome.Aborted || isStale()) return;
            if (outcome.Ok) {
              succeededCount++;
            } else {
              failedCount++;
              if (outcome.ErrorMessage) {
                errors.push(outcome.ErrorMessage);
              }
            }
          } catch (err) {
            if (isStale()) return;
            failedCount++;
            errors.push(err instanceof Error ? err.message : String(err));
          }
        },
        isStale,
      );
    } finally {
      if (opGen === this.bulkOpGeneration) {
        this.isBulkActionPending = false;
      }
    }

    const result: InboxBulkActionExecutionResult = {
      Action: action,
      TotalRequested: targets.length,
      SucceededCount: succeededCount,
      FailedCount: failedCount,
      SkippedUnsupportedCount: eligibility.UnsupportedThreads.length,
      SkippedNoOpCount: eligibility.AlreadyInTargetStateCount,
      SnoozeLabel: snoozeLabel ?? null,
      Errors: errors,
    };

    if (!isStale()) {
      const prevSelected = this.streamState.SelectedThreadID;
      this.ensureValidSelection();
      this.callbacks.OnAfterBulkThreadAction?.(new AfterBulkThreadActionEventArgs(targetIds, result));
      this.syncView(!sameThreadSelection(prevSelected, this.streamState.SelectedThreadID));
      const feedback = FormatBulkActionFeedback(result);
      this.pushToast(feedback.Message, feedback.Tone);
    }
    return result;
  }

  private async executeBulkSetTag(
    targets: ReadonlyArray<InboxThreadModel>,
    tag: string,
    mode: 'add' | 'remove',
  ): Promise<InboxBulkActionExecutionResult | null> {
    const cleanTag = tag.trim();
    if (!cleanTag || targets.length === 0 || this.isBulkActionPending || this.isDestroyed) return null;
    const bulkAction = mode === 'add' ? 'AddTag' : 'RemoveTag';
    const eligibility = EvaluateBulkActionEligibility(targets, bulkAction, this.data.ChannelTypes, {
      HasTagHandler: Boolean(this.callbacks.OnSetThreadTags),
      Tag: cleanTag,
    });
    const targetIds = targets.map((t) => t.ID);
    const before = new BeforeBulkThreadActionEventArgs(targetIds, bulkAction, null, cleanTag);
    this.callbacks.OnBeforeBulkThreadAction?.(before);
    if (before.Cancel) {
      return null;
    }

    if (!eligibility.CanExecute || eligibility.ActionableThreads.length === 0) {
      const emptyResult: InboxBulkActionExecutionResult = {
        Action: bulkAction,
        TotalRequested: targets.length,
        SucceededCount: 0,
        FailedCount: 0,
        SkippedUnsupportedCount: eligibility.UnsupportedThreads.length,
        SkippedNoOpCount: eligibility.AlreadyInTargetStateCount,
        Tag: cleanTag,
        Errors: [],
      };
      this.callbacks.OnAfterBulkThreadAction?.(new AfterBulkThreadActionEventArgs(targetIds, emptyResult));
      const feedback = FormatBulkActionFeedback(emptyResult);
      this.pushToast(feedback.Message, feedback.Tone);
      return emptyResult;
    }

    const opGen = ++this.bulkOpGeneration;
    const isStale = (): boolean => this.isDestroyed || opGen !== this.bulkOpGeneration;

    this.isBulkActionPending = true;
    this.syncView(false);

    let succeededCount = 0;
    let failedCount = 0;
    const errors: string[] = [];

    const applyToThread = async (thread: InboxThreadModel): Promise<void> => {
      if (isStale() || !this.data.Threads.some((t) => InboxIdsEqual(t.ID, thread.ID))) return;
      try {
        const res = await this.handleSetThreadTags(
          { ThreadID: thread.ID, Tags: [cleanTag], Mode: mode },
          { SuppressToast: true, SkipSyncView: true, ShouldAbort: isStale },
        );
        if (isStale()) return;
        if (res.Success) {
          succeededCount++;
        } else {
          failedCount++;
          if (res.ErrorMessage) errors.push(res.ErrorMessage);
        }
      } catch (err) {
        if (isStale()) return;
        failedCount++;
        errors.push(err instanceof Error ? err.message : String(err));
      }
    };

    try {
      const isNewTag =
        mode === 'add' &&
        !this.collectAvailableWorkspaceTags().some(
          (existing) => existing.trim().toLowerCase() === cleanTag.toLowerCase(),
        );
      const actionable = eligibility.ActionableThreads;
      if (isNewTag && actionable.length > 1) {
        // M8 defense-in-depth: seed brand-new tag once before fanning out remaining threads.
        await applyToThread(actionable[0]!);
        if (!isStale()) {
          await this.runWithBoundedConcurrency(
            actionable.slice(1),
            BULK_ACTION_CONCURRENCY,
            applyToThread,
            isStale,
          );
        }
      } else {
        await this.runWithBoundedConcurrency(
          actionable,
          BULK_ACTION_CONCURRENCY,
          applyToThread,
          isStale,
        );
      }
    } finally {
      if (opGen === this.bulkOpGeneration) {
        this.isBulkActionPending = false;
      }
    }

    const result: InboxBulkActionExecutionResult = {
      Action: bulkAction,
      TotalRequested: targets.length,
      SucceededCount: succeededCount,
      FailedCount: failedCount,
      SkippedUnsupportedCount: eligibility.UnsupportedThreads.length,
      SkippedNoOpCount: eligibility.AlreadyInTargetStateCount,
      Tag: cleanTag,
      Errors: errors,
    };

    if (!isStale()) {
      this.callbacks.OnAfterBulkThreadAction?.(new AfterBulkThreadActionEventArgs(targetIds, result));
      this.syncView(false);
      const feedback = FormatBulkActionFeedback(result);
      this.pushToast(feedback.Message, feedback.Tone);
    }
    return result;
  }

  private applyLocalThreadAction(
    threadID: string,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
    skipSyncView = false,
  ): void {
    const prevSelected = this.streamState.SelectedThreadID;
    let prevThread: InboxThreadModel | undefined;
    let nextThread: InboxThreadModel | undefined;
    let removeThread = false;
    this.data.Threads = this.data.Threads.reduce<InboxThreadModel[]>((acc, t) => {
      if (!InboxIdsEqual(t.ID, threadID)) {
        acc.push(t);
        return acc;
      }
      prevThread = t;
      const caps = ResolveThreadCapabilities(t, this.data.ChannelTypes);
      switch (action) {
        case 'MarkRead':
          nextThread = { ...t, IsRead: true, UnreadCount: 0 };
          acc.push(nextThread);
          return acc;
        case 'MarkUnread':
          nextThread = { ...t, IsRead: false, UnreadCount: Math.max(1, t.UnreadCount ?? 0) };
          acc.push(nextThread);
          return acc;
        case 'Archive':
          nextThread = { ...t, Status: 'Archived' };
          acc.push(nextThread);
          return acc;
        case 'Reopen':
        case 'Restore':
          nextThread = { ...t, Status: 'Open', SnoozedUntil: null };
          acc.push(nextThread);
          return acc;
        case 'Delete':
          if (caps.SupportsTrash) {
            nextThread = { ...t, Status: 'Trash', SnoozedUntil: null };
            acc.push(nextThread);
          } else {
            removeThread = true;
          }
          return acc;
        case 'PermanentDelete':
          removeThread = true;
          return acc;
        case 'Snooze':
          nextThread = {
            ...t,
            Status: 'Snoozed',
            SnoozedUntil: options?.SnoozedUntil ?? t.SnoozedUntil ?? null,
          };
          acc.push(nextThread);
          return acc;
        case 'Star':
          nextThread = { ...t, IsStarred: true };
          acc.push(nextThread);
          return acc;
        case 'Unstar':
          nextThread = { ...t, IsStarred: false };
          acc.push(nextThread);
          return acc;
        default:
          nextThread = t;
          acc.push(t);
          return acc;
      }
    }, []);
    const mutatedAccount = prevThread
      ? this.data.Accounts.find((a) => InboxIdsEqual(a.ID, (prevThread as InboxThreadModel).AccountID))
      : null;
    if (this.data.ViewCounts && prevThread && (nextThread || removeThread) && !IsAgentOwnedAccount(mutatedAccount)) {
      this.data.ViewCounts = {
        ...this.data.ViewCounts,
        ...ApplyThreadMutationToViewCounts(this.data.ViewCounts, prevThread, removeThread ? null : nextThread),
      };
    }
    if (!skipSyncView) {
      this.ensureValidSelection();
      this.syncView(prevSelected !== this.streamState.SelectedThreadID);
    }
  }

  private openEmptyTrashConfirmModal(): void {
    if (this.isDestroyed || this.isEmptyingTrash || !this.container) return;
    const scopeFilters = {
      AccountID: this.streamState.AccountID,
      ChannelTypeID: this.streamState.ChannelTypeID,
    };
    const confirmationText = FormatEmptyTrashConfirmationMessage(
      this.data.Accounts,
      this.data.ChannelTypes,
      scopeFilters,
    );
    this.openDestructiveConfirmModal({
      Title: 'Empty Deleted',
      Message: confirmationText,
      ConfirmLabel: 'Empty Deleted',
      BackdropTestId: 'inbox-empty-trash-confirm-backdrop',
      ModalTestId: 'inbox-empty-trash-confirm-modal',
      CloseTestId: 'inbox-empty-trash-close-btn',
      MessageTestId: 'inbox-empty-trash-confirm-message',
      ConfirmTestId: 'inbox-empty-trash-confirm-btn',
      CancelTestId: 'inbox-empty-trash-cancel-btn',
      OnConfirm: () => {
        void this.executeEmptyTrash(scopeFilters);
      },
    });
  }

  private openPermanentDeleteConfirmModal(
    threadIDs: ReadonlyArray<string>,
    singleSubject: string | null,
    onConfirm: () => void,
  ): void {
    if (this.isDestroyed || !this.container || threadIDs.length === 0) return;
    const confirmationText = FormatPermanentDeleteConfirmationMessage(threadIDs.length, singleSubject);
    this.openDestructiveConfirmModal({
      Title: 'Delete Permanently',
      Message: confirmationText,
      ConfirmLabel: 'Delete Permanently',
      BackdropTestId: 'inbox-permanent-delete-confirm-backdrop',
      ModalTestId: 'inbox-permanent-delete-confirm-modal',
      CloseTestId: 'inbox-permanent-delete-close-btn',
      MessageTestId: 'inbox-permanent-delete-confirm-message',
      ConfirmTestId: 'inbox-permanent-delete-confirm-btn',
      CancelTestId: 'inbox-permanent-delete-cancel-btn',
      OnConfirm: () => {
        this.closeEmptyTrashConfirmModal();
        onConfirm();
      },
    });
  }

  private openDestructiveConfirmModal(config: {
    Title: string;
    Message: string;
    ConfirmLabel: string;
    BackdropTestId: string;
    ModalTestId: string;
    CloseTestId: string;
    MessageTestId: string;
    ConfirmTestId: string;
    CancelTestId: string;
    OnConfirm: () => void;
  }): void {
    if (this.isDestroyed || !this.container) return;
    this.closeEmptyTrashConfirmModal();
    const doc = this.container.ownerDocument;

    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['testid'] = config.BackdropTestId;
    const dialog = CreateEl(doc, 'div', 'mj-inbox-modal mj-inbox-confirm-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', config.Title);
    dialog.dataset['testid'] = config.ModalTestId;

    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    header.appendChild(CreateEl(doc, 'h2', 'mj-inbox-modal-title', config.Title));
    const closeBtn = CreateInboxIconButton(doc, 'fa-solid fa-xmark', 'Close', config.CloseTestId);
    this.emptyTrashConfirmListeners.Add(closeBtn, 'click', () => this.closeEmptyTrashConfirmModal());
    header.appendChild(closeBtn);

    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');
    const msg = CreateEl(doc, 'p', 'mj-inbox-confirm-message', config.Message);
    msg.dataset['testid'] = config.MessageTestId;
    body.appendChild(msg);

    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    // MJ Convention: Confirm/destructive action on the LEFT, Cancel on the RIGHT.
    // Focus Cancel initially so accidental Enter never triggers irreversible deletion.
    const confirmBtn = CreateBtn(doc, 'mj-inbox-btn-danger', config.ConfirmLabel, config.ConfirmTestId);
    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Cancel', config.CancelTestId);
    this.emptyTrashConfirmListeners.Add(cancelBtn, 'click', () => this.closeEmptyTrashConfirmModal());
    this.emptyTrashConfirmListeners.Add(confirmBtn, 'click', () => config.OnConfirm());
    this.emptyTrashConfirmListeners.Add(backdrop, 'click', (evt) => {
      if (evt.target === backdrop) {
        this.closeEmptyTrashConfirmModal();
      }
    });
    const focusables = [closeBtn, confirmBtn, cancelBtn];
    this.emptyTrashConfirmListeners.Add(doc, 'keydown', (evt) => {
      const ke = evt as KeyboardEvent;
      if (ke.key === 'Escape') {
        ke.preventDefault();
        this.closeEmptyTrashConfirmModal();
        return;
      }
      if (ke.key === 'Tab') {
        const active = doc.activeElement as HTMLElement | null;
        const idx = active ? focusables.indexOf(active as HTMLButtonElement) : -1;
        if (ke.shiftKey) {
          ke.preventDefault();
          const prev = focusables[(idx <= 0 ? focusables.length - 1 : idx - 1)]!;
          prev.focus();
        } else {
          ke.preventDefault();
          const next = focusables[(idx < 0 || idx >= focusables.length - 1 ? 0 : idx + 1)]!;
          next.focus();
        }
      }
    });

    actions.append(confirmBtn, cancelBtn);
    footer.appendChild(actions);
    dialog.append(header, body, footer);
    backdrop.appendChild(dialog);
    this.container.appendChild(backdrop);
    this.emptyTrashConfirmBackdropEl = backdrop;
    cancelBtn.focus();
  }

  private closeEmptyTrashConfirmModal(): void {
    this.emptyTrashConfirmListeners.Clear();
    if (this.emptyTrashConfirmBackdropEl) {
      this.emptyTrashConfirmBackdropEl.remove();
      this.emptyTrashConfirmBackdropEl = null;
    }
  }

  private async executeEmptyTrash(filters: { AccountID: string | null; ChannelTypeID: string | null }): Promise<void> {
    if (this.isEmptyingTrash || this.isDestroyed) return;
    this.closeEmptyTrashConfirmModal();
    const targetedAccounts = GetEmptyTrashCapableAccounts(this.data.Accounts, this.data.ChannelTypes, filters);
    if (targetedAccounts.length === 0) {
      this.pushToast('No connected accounts support emptying Deleted items.', 'info');
      return;
    }

    this.isEmptyingTrash = true;
    this.syncView(false);
    try {
      let result: InboxEmptyTrashResult;
      if (this.callbacks.OnEmptyTrash) {
        result = await this.callbacks.OnEmptyTrash({
          AccountID: filters.AccountID,
          ChannelTypeID: filters.ChannelTypeID,
        });
      } else {
        const targetedIds = new Set(targetedAccounts.map((a) => a.ID.trim().toLowerCase()));
        const removed = this.data.Threads.filter(
          (t) => t.Status === 'Trash' && targetedIds.has(t.AccountID.trim().toLowerCase()),
        );
        result = {
          Success: true,
          DeletedCount: removed.length,
          EmptiedAccounts: targetedAccounts.map((a) => ({
            AccountID: a.ID,
            DisplayLabel: a.DisplayLabel,
            ProviderName: a.ChannelTypeName,
            DeletedCount: removed.filter((t) => InboxIdsEqual(t.AccountID, a.ID)).length,
            Success: true,
          })),
        };
      }

      if (this.isDestroyed) return;

      const succeededAccountKeys = new Set(
        (result.EmptiedAccounts ?? [])
          .filter((a) => a.Success)
          .map((a) => a.AccountID.trim().toLowerCase()),
      );
      if (succeededAccountKeys.size === 0 && result.Success) {
        for (const a of targetedAccounts) {
          succeededAccountKeys.add(a.ID.trim().toLowerCase());
        }
      }

      if (succeededAccountKeys.size > 0) {
        const prevTrashCount = this.data.Threads.filter(
          (t) => t.Status === 'Trash' && succeededAccountKeys.has(t.AccountID.trim().toLowerCase()),
        ).length;
        this.data.Threads = this.data.Threads.filter(
          (t) => !(t.Status === 'Trash' && succeededAccountKeys.has(t.AccountID.trim().toLowerCase())),
        );
        if (this.data.ViewCounts && typeof this.data.ViewCounts.Trash === 'number') {
          this.data.ViewCounts = {
            ...this.data.ViewCounts,
            Trash: Math.max(0, this.data.ViewCounts.Trash - prevTrashCount),
          };
        }
        this.ClearMultiSelection();
        this.ensureValidSelection();
      }

      if (result.Success) {
        const noun = result.DeletedCount === 1 ? 'item' : 'items';
        this.pushToast(
          result.DeletedCount > 0
            ? `Permanently deleted ${result.DeletedCount} ${noun} from Deleted.`
            : 'Deleted is now empty.',
          'info',
        );
      } else {
        this.pushToast(result.ErrorMessage || 'Could not empty Deleted items.', 'error');
      }
    } catch (err) {
      if (!this.isDestroyed) {
        this.pushToast(
          err instanceof Error ? err.message : 'Could not empty Deleted items.',
          'error',
        );
      }
    } finally {
      this.isEmptyingTrash = false;
      if (!this.isDestroyed) {
        this.syncView(true);
      }
    }
  }

  private handleSendSuccessToast(
    result: InboxSendResultModel,
    subject: string,
    recipientSummary: string,
    capturedDraft: InboxComposerDraftState | null = null,
  ): void {
    if (result.OutboxState === 'Pending Approval') {
      this.pushToast(`"${subject}" submitted for human approval.`, 'warning');
      return;
    }
    if (result.OutboxState === 'Sent') {
      this.pushToast(`Sent "${subject}".`, 'success');
      return;
    }
    if (result.OutboxState === 'Queued') {
      this.enqueueOutboxToast(result, subject, recipientSummary, capturedDraft);
      return;
    }
    this.pushToast(`Updated "${subject}" (${result.OutboxState}).`, 'info');
  }

  private enqueueOutboxToast(
    result: InboxSendResultModel,
    subject: string,
    recipientSummary: string,
    capturedDraft: InboxComposerDraftState | null = null,
  ): void {
    const windowSecs = this.data.Governance.EffectivePolicy.UndoWindowSeconds;
    const nowMs = Date.now();
    const parsedSendsAtMs = result.OutboxSendsAt ? Date.parse(result.OutboxSendsAt) : Number.NaN;
    const sendsAtMs = Number.isFinite(parsedSendsAtMs)
      ? parsedSendsAtMs
      : nowMs + windowSecs * 1000;
    const remainingMs = sendsAtMs - nowMs;

    const ticket: InboxOutboxTicketModel = {
      MessageID: result.MessageID ?? `outbox-${nowMs}`,
      ThreadID: result.ThreadID ?? capturedDraft?.ThreadID ?? null,
      Subject: subject,
      RecipientSummary: recipientSummary,
      QueuedAtMs: nowMs,
      SendsAtMs: sendsAtMs,
      UndoWindowSeconds: windowSecs,
    };

    // If the server's undo deadline has already elapsed, check settlement instead of offering a dead Undo action.
    if (remainingMs <= 0) {
      if (this.callbacks.OnOutboxWindowElapsed) {
        this.startOutboxSettlementCheck(ticket);
      }
      return;
    }

    const msgKey = ticket.MessageID.toLowerCase();
    if (capturedDraft) {
      this.pendingUndoDraftsByMessageId.set(msgKey, capturedDraft);
    }
    this.notifiedOutboxFailureIds.delete(msgKey);
    this.settlementInitiatedOutboxIds.delete(msgKey);
    this.clearOutboxSettlement(ticket.MessageID);
    this.clearOutboxWindowTimer(ticket.MessageID);
    this.outboxTicketsByMessageId.set(msgKey, ticket);
    this.activeOutboxTicket = ticket;

    // Inline Queued message card inside the thread stream already displays the countdown + [Undo] button;
    // optimistically ensure the inline Queued card is present (including creating/selecting a newly
    // composed thread so Compose Undo is immediately clickable!) without pushing a duplicate toast.
    const inlineCardVisible = this.ensureQueuedMessagePresent(ticket, subject, capturedDraft);
    if (!inlineCardVisible && this.callbacks.OnCancelUndoOutbox) {
      // Fallback ONLY when a synthetic response had no ThreadID to anchor an inline card.
      this.pushToast(
        `Queued "${subject}" (${windowSecs}s Server Undo)`,
        'info',
        ticket,
      );
    }

    const timer = setTimeout(() => {
      this.outboxWindowTimers.delete(msgKey);
      this.outboxTicketsByMessageId.delete(msgKey);
      if (ticket.ThreadID) {
        this.optimisticQueuedThreadsById.delete(ticket.ThreadID.toLowerCase());
      }
      if (this.activeOutboxTicket?.MessageID === ticket.MessageID) {
        this.activeOutboxTicket = null;
      }
      this.pendingUndoDraftsByMessageId.delete(msgKey);
      if (!this.isDestroyed) {
        this.markLocalMessageElapsedToSending(ticket.MessageID);
        this.syncView(false);
        this.startOutboxSettlementCheck(ticket);
      }
    }, remainingMs);
    this.outboxWindowTimers.set(msgKey, timer);
  }

  private markLocalMessageElapsedToSending(messageID: string): void {
    this.data.Threads = this.data.Threads.map((t) => {
      if (!t.Messages.some((m) => InboxIdsEqual(m.ID, messageID) && m.OutboxState === 'Queued')) {
        return t;
      }
      return {
        ...t,
        Messages: t.Messages.map((m) =>
          InboxIdsEqual(m.ID, messageID) && m.OutboxState === 'Queued'
            ? { ...m, OutboxState: 'Sending' as const }
            : m,
        ),
      };
    });
  }

  private ensureQueuedMessagePresent(
    ticket: InboxOutboxTicketModel,
    subject: string,
    captured: InboxComposerDraftState | null,
  ): boolean {
    const targetThreadId = ticket.ThreadID ?? captured?.ThreadID ?? null;
    if (!targetThreadId) return false;

    const recipients = captured
      ? [...captured.To, ...captured.CC, ...captured.BCC]
      : [];
    const buildQueuedMsg = (threadId: string, fallbackSubject: string): InboxMessageModel => ({
      ID: ticket.MessageID,
      ThreadID: threadId,
      MessageKind:
        captured?.Mode === 'replyAll'
          ? 'Reply All'
          : captured?.Mode === 'forward'
            ? 'Forward'
            : captured?.Mode === 'compose'
              ? 'Original'
              : 'Reply',
      Direction: 'Outbound',
      SenderName: this.currentUserAddress || 'Me',
      SenderAddress: this.currentUserAddress || '',
      Recipients: recipients,
      Subject: captured?.Subject || subject || fallbackSubject,
      BodyPlainText: captured?.BodyPlainText ?? '',
      BodyHTML: captured?.BodyHTML ?? null,
      Attachments: captured?.Attachments.map((a) => ({ ...a })) ?? [],
      SentOrReceivedAt: new Date(ticket.QueuedAtMs).toISOString(),
      IsExternalAudience: recipients.some((r) => r.IsExternal),
      IsDraft: false,
      OutboxState: 'Queued',
      OutboxSendsAt: new Date(ticket.SendsAtMs).toISOString(),
    });

    const existingThread = this.data.Threads.find((t) => InboxIdsEqual(t.ID, targetThreadId));
    if (existingThread) {
      if (!existingThread.Messages.some((m) => InboxIdsEqual(m.ID, ticket.MessageID))) {
        const queuedMsg = buildQueuedMsg(existingThread.ID, existingThread.Subject);
        this.data.Threads = this.data.Threads.map((t) =>
          InboxIdsEqual(t.ID, existingThread.ID)
            ? { ...t, Messages: [...t.Messages, queuedMsg] }
            : t,
        );
      }
      const selectionChanged =
        captured?.Mode === 'compose' && !InboxIdsEqual(this.streamState.SelectedThreadID, existingThread.ID);
      if (selectionChanged) {
        this.streamState.SelectedThreadID = existingThread.ID;
      }
      this.syncView(selectionChanged);
      return InboxIdsEqual(this.streamState.SelectedThreadID, existingThread.ID);
    }

    // Brand-new Compose message with a newly assigned ThreadID: synthesize & select the thread
    // immediately so the inline Queued message card + [Undo] button is visible right away.
    const account = captured?.AccountID
      ? this.data.Accounts.find((a) => InboxIdsEqual(a.ID, captured.AccountID)) ?? null
      : this.data.Accounts[0] ?? null;
    const channelType = account
      ? this.data.ChannelTypes.find((c) => InboxIdsEqual(c.ID, account.ChannelTypeID)) ?? null
      : this.data.ChannelTypes[0] ?? null;
    const queuedMsg = buildQueuedMsg(targetThreadId, subject || '(no subject)');
    const optimisticThread: InboxThreadModel = {
      ID: targetThreadId,
      AccountID: account?.ID ?? captured?.AccountID ?? '',
      ChannelTypeID: channelType?.ID ?? account?.ChannelTypeID ?? '',
      ChannelDisplayName: channelType?.DisplayName ?? account?.ChannelTypeName ?? 'Mail',
      ChannelDriverClass: channelType?.DriverClass ?? account?.DriverClass ?? 'OutlookGraph',
      ChannelCategory: channelType?.Category ?? account?.Category ?? 'FirstParty',
      ChannelShape: channelType?.Capabilities?.Shape ?? 'Mail',
      Capabilities: channelType?.Capabilities,
      Subject: captured?.Subject || subject || '(no subject)',
      Snippet: (captured?.BodyPlainText ?? '').trim().slice(0, 140),
      SenderName: this.currentUserAddress || account?.DisplayLabel || 'Me',
      SenderAddress: account?.AddressOrHandle || this.currentUserAddress || '',
      Participants: recipients,
      LastActivityAt: new Date(ticket.QueuedAtMs).toISOString(),
      Status: 'Open',
      IsRead: true,
      IsStarred: false,
      NeedsReply: false,
      IsExternalAudience: recipients.some((r) => r.IsExternal),
      HasSentMessage: true,
      MessageCount: 1,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      IsHydrated: true,
      AttachmentCount: queuedMsg.Attachments?.length ?? 0,
      Tags: [],
      EntityLinks: [],
      Messages: [queuedMsg],
    };
    this.optimisticQueuedThreadsById.set(optimisticThread.ID.toLowerCase(), optimisticThread);
    this.data.Threads = [optimisticThread, ...this.data.Threads];
    this.streamState.SelectedThreadID = optimisticThread.ID;
    this.syncView(true);
    return true;
  }

  private reconcileOptimisticQueuedThreadsIntoData(): void {
    if (this.optimisticQueuedThreadsById.size === 0) return;
    const nowMs = Date.now();
    for (const [threadKey, optThread] of [...this.optimisticQueuedThreadsById.entries()]) {
      const liveTickets = [...this.outboxTicketsByMessageId.values()].filter(
        (ticket) =>
          ticket.ThreadID &&
          InboxIdsEqual(ticket.ThreadID, optThread.ID) &&
          ticket.SendsAtMs > nowMs,
      );
      if (liveTickets.length === 0) {
        this.optimisticQueuedThreadsById.delete(threadKey);
        continue;
      }
      const serverIdx = this.data.Threads.findIndex((t) => InboxIdsEqual(t.ID, optThread.ID));
      if (serverIdx < 0) {
        this.data.Threads = [optThread, ...this.data.Threads];
        continue;
      }
      const serverThread = this.data.Threads[serverIdx]!;
      const missingQueuedMsgs = optThread.Messages.filter(
        (m) =>
          liveTickets.some((t) => InboxIdsEqual(t.MessageID, m.ID)) &&
          !serverThread.Messages.some((sm) => InboxIdsEqual(sm.ID, m.ID)),
      );
      if (missingQueuedMsgs.length === 0) {
        this.optimisticQueuedThreadsById.delete(threadKey);
        continue;
      }
      const mergedThread: InboxThreadModel = {
        ...serverThread,
        Messages: [...serverThread.Messages, ...missingQueuedMsgs],
      };
      this.data.Threads = this.data.Threads.map((t, idx) => (idx === serverIdx ? mergedThread : t));
    }
  }

  private clearOutboxWindowTimer(messageID: string): void {
    const msgKey = messageID.toLowerCase();
    const existing = this.outboxWindowTimers.get(msgKey);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.outboxWindowTimers.delete(msgKey);
    }
    this.outboxTicketsByMessageId.delete(msgKey);
  }

  private pushToast(
    message: string,
    tone: InboxToastModel['Tone'],
    outboxTicket: InboxOutboxTicketModel | null = null,
  ): void {
    const nowMs = Date.now();
    const ttlMs = outboxTicket
      ? Math.max(0, outboxTicket.SendsAtMs - nowMs)
      : DEFAULT_TOAST_TTL_MS;
    if (outboxTicket && ttlMs <= 0) {
      if (this.activeOutboxTicket?.MessageID === outboxTicket.MessageID) {
        this.activeOutboxTicket = null;
      }
      this.startOutboxSettlementCheck(outboxTicket);
      return;
    }

    const toast: InboxToastModel = {
      ID: `toast-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
      Message: message,
      Tone: tone,
      OutboxTicket: outboxTicket,
      CreatedAtMs: nowMs,
    };
    this.toasts = [...this.toasts, toast];
    this.renderToasts();

    const timer = setTimeout(() => {
      this.toastTimers.delete(toast.ID);
      this.toasts = this.toasts.filter((t) => !InboxIdsEqual(t.ID, toast.ID));
      if (outboxTicket && this.activeOutboxTicket?.MessageID === outboxTicket.MessageID) {
        this.activeOutboxTicket = null;
      }
      if (outboxTicket) {
        this.pendingUndoDraftsByMessageId.delete(outboxTicket.MessageID.toLowerCase());
      }
      this.renderToasts();
      if (outboxTicket && !this.isDestroyed) {
        this.startOutboxSettlementCheck(outboxTicket);
      }
    }, ttlMs);
    this.toastTimers.set(toast.ID, timer);
  }

  private startOutboxSettlementCheck(ticket: InboxOutboxTicketModel): void {
    if (this.isDestroyed || !this.callbacks.OnOutboxWindowElapsed) {
      return;
    }
    const msgKey = ticket.MessageID.toLowerCase();
    if (
      this.pendingOutboxSettlements.has(msgKey) ||
      this.settlementInitiatedOutboxIds.has(msgKey)
    ) {
      return;
    }
    this.settlementInitiatedOutboxIds.add(msgKey);
    this.clearOutboxSettlement(ticket.MessageID);
    this.pendingOutboxSettlements.set(msgKey, { Ticket: ticket, Attempts: 0 });
    void this.runOutboxSettlementAttempt(msgKey);
  }

  private clearOutboxSettlement(messageID: string): void {
    const msgKey = messageID.toLowerCase();
    const existingTimer = this.outboxSettlementTimers.get(msgKey);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      this.outboxSettlementTimers.delete(msgKey);
    }
    this.pendingOutboxSettlements.delete(msgKey);
  }

  private async runOutboxSettlementAttempt(msgKey: string): Promise<void> {
    if (this.isDestroyed) return;
    const entry = this.pendingOutboxSettlements.get(msgKey);
    if (!entry) return;

    entry.Attempts += 1;
    let refreshedMessage: InboxMessageModel | null = null;
    try {
      const result = await this.callbacks.OnOutboxWindowElapsed?.(entry.Ticket);
      if (result) {
        refreshedMessage = result;
      }
    } catch {
      // Transient re-hydration failure; fall through to bounded retry.
    }

    if (this.isDestroyed || !this.pendingOutboxSettlements.has(msgKey)) {
      return;
    }

    if (refreshedMessage) {
      this.upsertLocalMessage(refreshedMessage);
    }

    const latest =
      refreshedMessage ?? this.findLocalMessage(entry.Ticket.ThreadID ?? null, entry.Ticket.MessageID);
    const settled = this.isOutboxStateSettled(latest?.OutboxState);

    if (latest && settled) {
      this.completeOutboxSettlement(msgKey, entry.Ticket, latest);
      return;
    }

    if (entry.Attempts >= OUTBOX_SETTLEMENT_MAX_ATTEMPTS) {
      this.clearOutboxSettlement(entry.Ticket.MessageID);
      return;
    }

    const timer = setTimeout(() => {
      this.outboxSettlementTimers.delete(msgKey);
      void this.runOutboxSettlementAttempt(msgKey);
    }, this.outboxSettlementRetryDelayMs);
    this.outboxSettlementTimers.set(msgKey, timer);
  }

  private reconcilePendingOutboxSettlementsFromData(): void {
    if (this.pendingOutboxSettlements.size === 0) return;
    for (const [msgKey, entry] of [...this.pendingOutboxSettlements.entries()]) {
      const local = this.findLocalMessage(entry.Ticket.ThreadID ?? null, entry.Ticket.MessageID);
      if (local && this.isOutboxStateSettled(local.OutboxState)) {
        this.completeOutboxSettlement(msgKey, entry.Ticket, local);
      }
    }
  }

  private isOutboxStateSettled(state: InboxMessageModel['OutboxState'] | undefined): boolean {
    return Boolean(state && state !== 'Queued' && state !== 'Sending');
  }

  private completeOutboxSettlement(
    msgKey: string,
    ticket: InboxOutboxTicketModel,
    message: InboxMessageModel,
  ): void {
    this.clearOutboxSettlement(ticket.MessageID);
    if (message.OutboxState === 'Cancelled' || message.OutboxState === 'Failed') {
      this.restoredUndoneMessageIds.delete(msgKey);
      this.syncView(false);
      if (!this.notifiedOutboxFailureIds.has(msgKey)) {
        this.notifiedOutboxFailureIds.add(msgKey);
        const reason = message.OutboxError?.trim();
        this.pushToast(
          reason
            ? `Message not sent: ${reason}`
            : `Message "${ticket.Subject}" could not be sent.`,
          'error',
        );
      }
      return;
    }
    if (message.OutboxState === 'Pending Approval') {
      this.syncView(false);
      this.pushToast(`"${ticket.Subject}" is awaiting human approval.`, 'warning');
      return;
    }
    this.syncView(false);
  }

  private findLocalMessage(
    threadID: string | null,
    messageID: string,
  ): InboxMessageModel | null {
    for (const t of this.data.Threads) {
      if (threadID && !InboxIdsEqual(t.ID, threadID)) continue;
      const found = t.Messages.find((m) => InboxIdsEqual(m.ID, messageID));
      if (found) return found;
    }
    if (threadID) {
      for (const t of this.data.Threads) {
        const found = t.Messages.find((m) => InboxIdsEqual(m.ID, messageID));
        if (found) return found;
      }
    }
    return null;
  }

  private upsertLocalMessage(message: InboxMessageModel): void {
    let updated = false;
    this.data.Threads = this.data.Threads.map((t) => {
      if (!InboxIdsEqual(t.ID, message.ThreadID)) return t;
      const exists = t.Messages.some((m) => InboxIdsEqual(m.ID, message.ID));
      updated = true;
      return {
        ...t,
        Messages: exists
          ? t.Messages.map((m) => (InboxIdsEqual(m.ID, message.ID) ? message : m))
          : [...t.Messages, message],
      };
    });
    if (updated) {
      this.syncView(false);
    }
  }

  private clearToastTimer(toastID: string): void {
    const existing = this.toastTimers.get(toastID);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.toastTimers.delete(toastID);
    }
  }

  private renderToasts(): void {
    const region = this.toastRegionEl;
    if (!region) return;
    ClearEl(region);
    const doc = region.ownerDocument;
    for (const toast of this.toasts) {
      const card = CreateEl(doc, 'div', 'mj-inbox-toast');
      card.dataset['tone'] = toast.Tone;
      card.dataset['testid'] = toast.OutboxTicket ? 'inbox-outbox-toast' : 'inbox-toast';
      const row = CreateEl(doc, 'div', 'mj-inbox-toast-row');
      row.appendChild(CreateEl(doc, 'span', undefined, toast.Message));

      const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
      if (toast.OutboxTicket) {
        const msgID = toast.OutboxTicket.MessageID;
        const undoBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Undo', 'inbox-outbox-undo-btn');
        undoBtn.disabled = this.cancellingOutboxIds.has(msgID);
        undoBtn.addEventListener('click', () => {
          void this.handleCancelOutbox(msgID, toast.ID);
        });
        actions.appendChild(undoBtn);
      }
      row.appendChild(actions);
      card.appendChild(row);

      if (toast.OutboxTicket) {
        const bar = CreateEl(doc, 'div', 'mj-inbox-outbox-bar');
        const fill = CreateEl(doc, 'div', 'mj-inbox-outbox-fill');
        fill.style.width = '100%';
        bar.appendChild(fill);
        card.appendChild(bar);
      }
      region.appendChild(card);
    }
  }

  private async handleCancelQueuedMessageById(messageID: string): Promise<void> {
    const matchingToast = this.toasts.find(
      (t) => t.OutboxTicket && InboxIdsEqual(t.OutboxTicket.MessageID, messageID),
    );
    await this.handleCancelOutbox(messageID, matchingToast?.ID ?? '');
  }

  private async handleCancelOutbox(messageID: string, toastID: string): Promise<void> {
    if (this.cancellingOutboxIds.has(messageID)) return;
    if (!this.callbacks.OnCancelUndoOutbox) {
      return;
    }
    const before = new BeforeCancelUndoOutboxEventArgs(messageID);
    this.callbacks.OnBeforeCancelUndoOutbox?.(before);
    if (before.Cancel) return;

    const matchingToast = toastID
      ? (this.toasts.find((t) => InboxIdsEqual(t.ID, toastID)) ?? null)
      : (this.toasts.find((t) => t.OutboxTicket && InboxIdsEqual(t.OutboxTicket.MessageID, messageID)) ?? null);
    const capturedKey = messageID.toLowerCase();
    const existingTicket = this.outboxTicketsByMessageId.get(capturedKey) ?? matchingToast?.OutboxTicket ?? null;
    const ticketThreadId =
      existingTicket?.ThreadID ??
      this.streamState.SelectedThreadID ??
      null;
    const capturedDraft = this.pendingUndoDraftsByMessageId.get(capturedKey) ?? null;

    this.cancellingOutboxIds.add(messageID);
    this.renderToasts();
    this.threadDetailCtrl?.Update({ CancellingOutboxMessageIDs: [...this.cancellingOutboxIds] });

    let ok = false;
    try {
      ok = Boolean(await this.callbacks.OnCancelUndoOutbox(messageID));
    } catch {
      ok = false;
    } finally {
      this.cancellingOutboxIds.delete(messageID);
    }
    this.callbacks.OnAfterCancelUndoOutbox?.(new AfterCancelUndoOutboxEventArgs(messageID, ok));

    if (ok) {
      const effectiveToastId = matchingToast?.ID ?? toastID;
      if (effectiveToastId) {
        this.clearToastTimer(effectiveToastId);
        this.toasts = this.toasts.filter((t) => !InboxIdsEqual(t.ID, effectiveToastId));
      }
      this.clearOutboxWindowTimer(messageID);
      this.clearOutboxSettlement(messageID);
      if (ticketThreadId) {
        this.optimisticQueuedThreadsById.delete(ticketThreadId.toLowerCase());
      }
      if (this.activeOutboxTicket?.MessageID === messageID) {
        this.activeOutboxTicket = null;
      }
      this.pendingUndoDraftsByMessageId.delete(capturedKey);
      this.renderToasts();
      this.threadDetailCtrl?.Update({ CancellingOutboxMessageIDs: [...this.cancellingOutboxIds] });
      this.applyUndoRestore(messageID, capturedDraft, ticketThreadId);
    } else {
      // Preserve deadline timer, captured draft, and settlement tracking on failed cancel!
      // If the undo window already elapsed while cancel was in flight AND the timer hasn't already settled it, transition & settle once.
      const stillTracked = this.outboxTicketsByMessageId.has(capturedKey);
      if (existingTicket && stillTracked && Date.now() >= existingTicket.SendsAtMs) {
        this.clearOutboxWindowTimer(messageID);
        if (existingTicket.ThreadID) {
          this.optimisticQueuedThreadsById.delete(existingTicket.ThreadID.toLowerCase());
        }
        if (this.activeOutboxTicket?.MessageID === messageID) {
          this.activeOutboxTicket = null;
        }
        this.pendingUndoDraftsByMessageId.delete(capturedKey);
        this.markLocalMessageElapsedToSending(messageID);
        this.syncView(false);
        this.startOutboxSettlementCheck(existingTicket);
      } else {
        this.renderToasts();
        this.threadDetailCtrl?.Update({ CancellingOutboxMessageIDs: [...this.cancellingOutboxIds] });
      }
      this.pushToast('Could not cancel — the message may already have been sent.', 'error');
    }
  }

  private applyUndoRestore(
    messageID: string,
    captured: InboxComposerDraftState | null,
    ticketThreadId: string | null,
  ): void {
    const msgKey = messageID.toLowerCase();
    this.markLocalMessageCancelled(messageID);

    if (!captured) {
      this.syncView(false);
      this.pushToast('Send cancelled before dispatch.', 'success');
      return;
    }

    if (captured.Mode === 'compose') {
      const outcome =
        this.composeModalCtrl?.RestoreDraftAndOpen(captured, {
          SourceDraftMessageID: messageID,
          SourceDraftAccountID: captured.AccountID,
        }) ?? 'skipped-dirty';
      if (outcome === 'restored') {
        this.restoredUndoneMessageIds.add(msgKey);
        this.syncView(false);
        this.pushToast('Send cancelled — draft restored in Compose.', 'success');
      } else {
        this.ensureCancelledMessagePresent(
          ticketThreadId,
          messageID,
          captured,
          'Cancelled before dispatch — your newer Compose draft was kept.',
        );
        this.syncView(false);
        this.pushToast('Send cancelled. Your newer Compose draft was kept.', 'warning');
      }
      return;
    }

    const targetThreadId = captured.ThreadID ?? ticketThreadId;
    const updatedThread = targetThreadId
      ? (this.data.Threads.find((t) => InboxIdsEqual(t.ID, targetThreadId)) ?? null)
      : null;
    const outcome =
      this.composerCtrl?.RestoreDraft(
        { ...captured, ThreadID: targetThreadId },
        {
          Notice: 'Send cancelled — draft restored.',
          SourceDraftMessageID: messageID,
          SourceDraftAccountID: captured.AccountID,
          CurrentThread: updatedThread,
        },
      ) ?? 'skipped-dirty';

    if (outcome === 'restored') {
      this.restoredUndoneMessageIds.add(msgKey);
      this.syncView(false);
      if (targetThreadId && InboxIdsEqual(this.streamState.SelectedThreadID, targetThreadId)) {
        this.composerCtrl?.FocusEditor();
      }
      this.pushToast('Send cancelled — draft restored to composer.', 'success');
    } else {
      this.ensureCancelledMessagePresent(
        targetThreadId,
        messageID,
        captured,
        'Cancelled before dispatch — your newer draft in the composer was kept.',
      );
      this.syncView(false);
      this.pushToast(
        'Send cancelled. Your newer draft was kept — edit or discard the cancelled message above.',
        'warning',
      );
    }
  }

  private markLocalMessageCancelled(messageID: string): void {
    this.data.Threads = this.data.Threads.map((t) => {
      if (!t.Messages.some((m) => InboxIdsEqual(m.ID, messageID))) return t;
      return {
        ...t,
        Messages: t.Messages.map((m) =>
          InboxIdsEqual(m.ID, messageID)
            ? { ...m, OutboxState: 'Cancelled' as const, IsDraft: true }
            : m,
        ),
      };
    });
  }

  private ensureCancelledMessagePresent(
    threadID: string | null,
    messageID: string,
    captured: InboxComposerDraftState,
    reason: string,
  ): void {
    if (!threadID) return;
    const thread = this.data.Threads.find((t) => InboxIdsEqual(t.ID, threadID));
    if (!thread) return;

    const existing = thread.Messages.find((m) => InboxIdsEqual(m.ID, messageID));
    if (existing) {
      this.data.Threads = this.data.Threads.map((t) =>
        InboxIdsEqual(t.ID, threadID)
          ? {
              ...t,
              Messages: t.Messages.map((m) =>
                InboxIdsEqual(m.ID, messageID)
                  ? {
                      ...m,
                      OutboxState: 'Cancelled' as const,
                      IsDraft: true,
                      OutboxError: m.OutboxError || reason,
                    }
                  : m,
              ),
            }
          : t,
      );
      return;
    }

    const acct = this.data.Accounts.find((a) => InboxIdsEqual(a.ID, captured.AccountID));
    const senderAddr = acct?.AddressOrHandle || this.currentUserAddress || '';
    const senderName = acct?.DisplayLabel || senderAddr || 'You';
    const messageKind: InboxMessageModel['MessageKind'] =
      captured.Mode === 'replyAll'
        ? 'Reply All'
        : captured.Mode === 'forward'
          ? 'Forward'
          : captured.Mode === 'compose'
            ? 'Original'
            : 'Reply';
    const allRecipients = [...captured.To, ...captured.CC, ...captured.BCC];
    const synthesized: InboxMessageModel = {
      ID: messageID,
      ThreadID: threadID,
      MessageKind: messageKind,
      Direction: 'Outbound',
      SenderName: senderName,
      SenderAddress: senderAddr,
      Recipients: allRecipients.map((r) => ({ ...r })),
      Subject: captured.Subject,
      BodyPlainText: captured.BodyPlainText,
      SentOrReceivedAt: new Date().toISOString(),
      IsExternalAudience: allRecipients.some((r) => r.IsExternal),
      OutboxState: 'Cancelled',
      OutboxError: reason,
      IsDraft: true,
      Attachments: captured.Attachments.map((a) => ({ ...a })),
    };

    this.data.Threads = this.data.Threads.map((t) =>
      InboxIdsEqual(t.ID, threadID)
        ? { ...t, Messages: [...t.Messages, synthesized] }
        : t,
    );
  }

  private handleEditCancelledMessage(thread: InboxThreadModel, message: InboxMessageModel): void {
    const isStandaloneCompose =
      message.MessageKind === 'Original' &&
      thread.Messages.every(
        (m) => InboxIdsEqual(m.ID, message.ID) || m.OutboxState === 'Cancelled' || Boolean(m.IsDraft),
      );
    const hasServerError = Boolean(message.OutboxError && message.OutboxError.trim().length > 0);
    const isPersistedDraft =
      Boolean(message.IsDraft) && (!message.OutboxState || message.OutboxState === 'None');
    const shouldKeepCardVisible = hasServerError || isPersistedDraft;

    if (isStandaloneCompose) {
      const draft = this.buildDraftFromCancelledMessage(thread, message, 'compose');
      const res =
        this.composeModalCtrl?.RestoreDraftAndOpen(draft, {
          SourceDraftMessageID: message.ID,
          SourceDraftAccountID: thread.AccountID,
        }) ?? 'skipped-dirty';
      if (res === 'restored') {
        if (!shouldKeepCardVisible) {
          this.restoredUndoneMessageIds.add(message.ID.toLowerCase());
          this.syncView(false);
        }
        this.pushToast(
          isPersistedDraft ? 'Loaded draft into Compose.' : 'Loaded unsent message into Compose.',
          'info',
        );
      } else {
        this.pushToast('Compose already has an unsent draft — clear or close it first.', 'warning');
      }
      return;
    }

    const mode: 'reply' | 'replyAll' | 'forward' =
      message.MessageKind === 'Reply All'
        ? 'replyAll'
        : message.MessageKind === 'Forward'
          ? 'forward'
          : 'reply';
    const draft = this.buildDraftFromCancelledMessage(thread, message, mode);
    const res =
      this.composerCtrl?.RestoreDraft(draft, {
        Notice: isPersistedDraft ? 'Loaded draft for editing.' : 'Loaded unsent message for editing.',
        SourceDraftMessageID: message.ID,
        SourceDraftAccountID: thread.AccountID,
        CurrentThread: thread,
      }) ?? 'skipped-dirty';
    if (res === 'restored') {
      if (!shouldKeepCardVisible) {
        this.restoredUndoneMessageIds.add(message.ID.toLowerCase());
        this.syncView(false);
      }
      this.composerCtrl?.FocusEditor();
      this.pushToast(
        isPersistedDraft ? 'Loaded draft into composer.' : 'Loaded unsent message into composer.',
        'info',
      );
    } else {
      this.pushToast('Composer already has unsent text — clear it first to load this message.', 'warning');
    }
  }

  private async handleDiscardCancelledMessage(
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): Promise<boolean> {
    let ok = false;
    let errorMessage: string | null = null;
    try {
      const raw = this.callbacks.OnDiscardDraft
        ? await this.callbacks.OnDiscardDraft(message.ID)
        : true;
      if (typeof raw === 'boolean') {
        ok = raw;
      } else {
        ok = Boolean(raw.Success);
        errorMessage = raw.ErrorMessage?.trim() || null;
      }
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : String(err);
    }

    if (ok) {
      const msgKey = message.ID.toLowerCase();
      this.restoredUndoneMessageIds.delete(msgKey);
      this.pendingUndoDraftsByMessageId.delete(msgKey);
      this.clearOutboxSettlement(message.ID);
      this.composerCtrl?.ClearSourceDraftReference(message.ID);
      this.composeModalCtrl?.ClearSourceDraftReference(message.ID);
      const selectionChanged = this.removeLocalMessage(thread.ID, message.ID);
      this.syncView(selectionChanged);
      this.pushToast('Discarded unsent message.', 'info');
    } else {
      this.pushToast(
        errorMessage || 'Could not discard unsent message. Please try again.',
        'error',
      );
    }
    return ok;
  }

  private collectCurrentUserAddresses(): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const push = (raw: string | null | undefined): void => {
      const cleaned = (raw ?? '').trim().toLowerCase();
      if (!cleaned || seen.has(cleaned)) return;
      seen.add(cleaned);
      out.push(cleaned);
    };
    push(this.currentUserAddress);
    for (const acct of this.data.Accounts) {
      // Never treat an OrgShared mailbox address as the individual signed-in user's personal address,
      // so teammate replies sent from a shared inbox aren't misattributed as "You: ".
      if (acct.AccountScope === 'OrgShared' || IsAgentOwnedAccount(acct)) continue;
      push(acct.AddressOrHandle);
    }
    return out;
  }

  private handleDraftResentInPlace(
    draftMessageID: string,
    result: InboxSendResultModel,
  ): void {
    const RESENT_SNIPPET_PREVIEW_CHARS = 160; // matches server-side thread snippet preview width
    const msgKey = draftMessageID.toLowerCase();
    const resentAtIso = new Date().toISOString();
    this.restoredUndoneMessageIds.delete(msgKey);
    this.notifiedOutboxFailureIds.delete(msgKey);
    this.data.Threads = this.data.Threads.map((t): InboxThreadModel => {
      const target = t.Messages.find((m) => InboxIdsEqual(m.ID, draftMessageID));
      if (!target) return t;
      const updatedTarget: InboxMessageModel = {
        ...target,
        IsDraft: false,
        OutboxState: result.OutboxState,
        OutboxSendsAt: result.OutboxSendsAt ?? null,
        OutboxError: null,
        SentOrReceivedAt: resentAtIso,
      };
      const remaining = t.Messages.filter((m) => !InboxIdsEqual(m.ID, draftMessageID));
      const resentSnippet = (updatedTarget.BodyPlainText || '').trim().slice(0, RESENT_SNIPPET_PREVIEW_CHARS);
      return {
        ...t,
        ...(result.OutboxState === 'Sent'
          ? {
              LastActivityAt: resentAtIso,
              ...(resentSnippet ? { Snippet: resentSnippet } : {}),
              IsRead: true,
              UnreadCount: 0,
              LastMessageDirection: 'Outbound' as const,
              LastMessageSenderName: updatedTarget.SenderName,
              LastMessageSenderAddress: updatedTarget.SenderAddress,
              LastMessageIsCurrentUser: true,
            }
          : {}),
        Messages: [...remaining, updatedTarget],
      };
    });
    this.syncView(false);
  }

  private async cleanupSupersededDraft(sourceDraftMessageID: string): Promise<void> {
    const msgKey = sourceDraftMessageID.toLowerCase();
    this.restoredUndoneMessageIds.delete(msgKey);
    if (!this.callbacks.OnDiscardDraft) {
      const selectionChanged = this.removeLocalMessage(null, sourceDraftMessageID);
      this.syncView(selectionChanged);
      return;
    }
    let ok = false;
    let errorMessage: string | null = null;
    try {
      const raw = await this.callbacks.OnDiscardDraft(sourceDraftMessageID);
      if (typeof raw === 'boolean') {
        ok = raw;
      } else {
        ok = Boolean(raw.Success);
        errorMessage = raw.ErrorMessage?.trim() || null;
      }
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    if (ok) {
      const selectionChanged = this.removeLocalMessage(null, sourceDraftMessageID);
      this.syncView(selectionChanged);
    } else {
      this.syncView(false);
      this.pushToast(
        errorMessage
          ? `Previous draft could not be removed: ${errorMessage}`
          : 'Previous draft could not be removed and was kept.',
        'warning',
      );
    }
  }

  private removeLocalMessage(threadID: string | null, messageID: string): boolean {
    const prevSelected = this.streamState.SelectedThreadID;
    const removedThreadIds = new Set<string>();
    const nextThreads: InboxThreadModel[] = [];

    for (const t of this.data.Threads) {
      if (threadID && !InboxIdsEqual(t.ID, threadID)) {
        nextThreads.push(t);
        continue;
      }
      const removed = t.Messages.filter((m) => InboxIdsEqual(m.ID, messageID));
      if (removed.length === 0) {
        nextThreads.push(t);
        continue;
      }
      const nextMessages = t.Messages.filter((m) => !InboxIdsEqual(m.ID, messageID));
      const removedCounted = removed.filter(
        (m) =>
          !m.IsDraft &&
          (m.OutboxState === undefined || m.OutboxState === 'None' || m.OutboxState === 'Sent'),
      ).length;
      const nextMessageCount = Math.max(0, t.MessageCount - removedCounted);
      if (nextMessages.length === 0 && nextMessageCount === 0) {
        removedThreadIds.add(t.ID.toLowerCase());
        continue;
      }
      nextThreads.push({
        ...t,
        Messages: nextMessages,
        MessageCount: nextMessageCount,
      });
    }

    this.data.Threads = nextThreads;
    if (removedThreadIds.size > 0) {
      if (typeof this.data.TotalThreadCount === 'number' && this.data.TotalThreadCount > 0) {
        this.data.TotalThreadCount = Math.max(0, this.data.TotalThreadCount - removedThreadIds.size);
      }
      if (
        this.pendingSelectedThreadID &&
        removedThreadIds.has(this.pendingSelectedThreadID.toLowerCase())
      ) {
        this.pendingSelectedThreadID = null;
      }
      this.ensureValidSelection();
    }

    return !InboxIdsEqual(prevSelected, this.streamState.SelectedThreadID);
  }

  private buildDraftFromCancelledMessage(
    thread: InboxThreadModel,
    message: InboxMessageModel,
    mode: InboxComposerDraftState['Mode'],
  ): InboxComposerDraftState {
    const acctAddr =
      this.data.Accounts.find((a) => InboxIdsEqual(a.ID, thread.AccountID))?.AddressOrHandle ?? null;
    const fallbackReply =
      mode === 'compose'
        ? null
        : CreateThreadReplyDraft(thread, mode, this.currentUserAddress, acctAddr);
    const isChatReply = Boolean(fallbackReply?.IsChatReply && mode !== 'forward');
    const resolvedAccountAddress = fallbackReply?.AccountAddress ?? acctAddr ?? this.currentUserAddress ?? null;
    const internalDomains = this.data.Governance.EffectivePolicy.InternalDomains ?? [];
    const sanitizeParticipant = (r: InboxMessageModel['Recipients'][number]) =>
      isChatReply && IsUuidIdentifier(r.Address)
        ? {
            ...r,
            ExternalUserID: r.ExternalUserID ?? r.Address,
            Address: '',
            IsExternal: Boolean(r.IsExternal),
          }
        : { ...r };
    const to = NormalizeRecipientClassification(
      message.Recipients.filter((r) => (r.Role ?? 'To') === 'To').map(sanitizeParticipant),
      internalDomains,
      resolvedAccountAddress,
      isChatReply,
    );
    const cc = NormalizeRecipientClassification(
      message.Recipients.filter((r) => r.Role === 'CC').map(sanitizeParticipant),
      internalDomains,
      resolvedAccountAddress,
      isChatReply,
    );
    const bcc = NormalizeRecipientClassification(
      message.Recipients.filter((r) => r.Role === 'BCC').map(sanitizeParticipant),
      internalDomains,
      resolvedAccountAddress,
      isChatReply,
    );
    const hasExplicitRecipients = to.length + cc.length + bcc.length > 0;
    return {
      Mode: mode,
      AccountID: thread.AccountID,
      ThreadID: mode === 'compose' ? null : thread.ID,
      To: hasExplicitRecipients ? to : (fallbackReply?.To ?? []),
      CC: isChatReply ? [] : hasExplicitRecipients ? cc : (fallbackReply?.CC ?? []),
      BCC: isChatReply ? [] : hasExplicitRecipients ? bcc : [],
      Subject: message.Subject || fallbackReply?.Subject || thread.Subject,
      BodyPlainText: message.BodyPlainText,
      Attachments: (message.Attachments ?? []).map((a) => ({
        ...a,
        ...(!a.ContentBase64 ? { StoredOnDraftMessageID: a.StoredOnDraftMessageID ?? message.ID } : {}),
      })),
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: null,
      IsChatReply: isChatReply,
      AccountAddress: resolvedAccountAddress,
      SourceDraftMessageID: message.ID,
      SourceDraftAccountID: thread.AccountID,
    };
  }

  private buildReplyDraftFromSubmission(payload: InboxReplySubmission): InboxComposerDraftState {
    const thread = this.data.Threads.find((t) => InboxIdsEqual(t.ID, payload.ThreadID));
    const mode: 'reply' | 'replyAll' | 'forward' =
      payload.MessageKind === 'Reply All'
        ? 'replyAll'
        : payload.MessageKind === 'Forward'
          ? 'forward'
          : 'reply';
    const accountId = thread?.AccountID ?? this.data.Accounts[0]?.ID ?? '';
    const acctAddr =
      this.data.Accounts.find((a) => InboxIdsEqual(a.ID, accountId))?.AddressOrHandle ?? null;
    const isChatReply = Boolean(thread && IsChatChannelThread(thread) && mode !== 'forward');
    const fallbackChatTo =
      isChatReply && thread && payload.Recipients.length === 0
        ? CreateThreadReplyDraft(thread, mode, this.currentUserAddress, acctAddr).To
        : [];
    return {
      Mode: mode,
      AccountID: accountId,
      ThreadID: payload.ThreadID,
      To:
        payload.Recipients.length > 0
          ? payload.Recipients.filter((r) => (r.Role ?? 'To') === 'To').map((r) => ({ ...r }))
          : fallbackChatTo,
      CC: isChatReply
        ? []
        : payload.Recipients.filter((r) => r.Role === 'CC').map((r) => ({ ...r })),
      BCC: isChatReply
        ? []
        : payload.Recipients.filter((r) => r.Role === 'BCC').map((r) => ({ ...r })),
      Subject: payload.Subject,
      BodyPlainText: payload.BodyPlainText,
      Attachments: (payload.Attachments ?? []).map((a) => ({ ...a })),
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: payload.ExpectedAudienceHash ?? null,
      IsChatReply: isChatReply,
      AccountAddress: acctAddr ?? this.currentUserAddress ?? null,
    };
  }

  private buildComposeDraftFromSubmission(payload: InboxComposeSubmission): InboxComposerDraftState {
    const acctAddr =
      this.data.Accounts.find((a) => InboxIdsEqual(a.ID, payload.AccountID))?.AddressOrHandle ?? null;
    return {
      Mode: 'compose',
      AccountID: payload.AccountID,
      ThreadID: null,
      To: payload.To.map((r) => ({ ...r })),
      CC: payload.CC.map((r) => ({ ...r })),
      BCC: payload.BCC.map((r) => ({ ...r })),
      Subject: payload.Subject,
      BodyPlainText: payload.BodyPlainText,
      Attachments: payload.Attachments.map((a) => ({ ...a })),
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: payload.ExpectedAudienceHash ?? null,
      AccountAddress: acctAddr ?? this.currentUserAddress ?? null,
    };
  }

  private bindGlobalShortcuts(): void {
    this.globalListeners.Clear();
    if (!this.enableGlobalShortcuts || !this.container) return;
    const doc = this.container.ownerDocument;
    this.globalListeners.Add(doc, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      if (keyEvt.defaultPrevented) return;
      if (!this.isWorkspaceVisible()) return;
      if (!this.isEventTargetForInbox(keyEvt.target, doc)) return;

      const command = ResolveInboxKeyboardCommand({
        Key: keyEvt.key,
        MetaKey: keyEvt.metaKey,
        CtrlKey: keyEvt.ctrlKey,
        AltKey: keyEvt.altKey,
        ShiftKey: keyEvt.shiftKey,
        IsEditableTarget: IsEditableDomTarget(keyEvt.target),
      });
      if (!command) return;

      if (this.hasOpenModal() && command !== 'CloseModal') {
        return;
      }

      if (this.schedulingActive && command !== 'CloseModal' && command !== 'OpenShortcuts') {
        return;
      }

      if (command === 'OpenSearch') {
        keyEvt.preventDefault();
        this.OpenSearchModal();
        return;
      }
      if (
        command === 'CloseModal' &&
        (this.hasOpenModal() ||
          this.attachmentPreviewModalCtrl?.GetIsOpen() ||
          this.multiSelectState.SelectedIDs.length > 0)
      ) {
        keyEvt.preventDefault();
      }
      this.executeKeyboardCommand(command);
    });
  }

  private isWorkspaceVisible(): boolean {
    if (!this.rootEl || !this.rootEl.isConnected) {
      return false;
    }
    const win = this.rootEl.ownerDocument.defaultView;
    let el: HTMLElement | null = this.rootEl;
    while (el) {
      if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) {
        return false;
      }
      if (el.style.display === 'none' || el.style.visibility === 'hidden') {
        return false;
      }
      if (win) {
        const computed = win.getComputedStyle(el);
        if (computed.display === 'none' || computed.visibility === 'hidden') {
          return false;
        }
      }
      el = el.parentElement;
    }
    const checkVisibility = (
      this.rootEl as HTMLElement & {
        checkVisibility?: (opts?: { checkVisibilityCSS?: boolean }) => boolean;
      }
    ).checkVisibility;
    if (typeof checkVisibility === 'function' && !checkVisibility.call(this.rootEl, { checkVisibilityCSS: true })) {
      return false;
    }
    return true;
  }

  private isEventTargetForInbox(target: EventTarget | null, doc: Document): boolean {
    if (!this.rootEl) {
      return false;
    }
    if (target === doc || target === doc.body || target === doc.documentElement) {
      return true;
    }
    if (target instanceof Node && this.rootEl.contains(target)) {
      return true;
    }
    return false;
  }

  private hasOpenModal(): boolean {
    return Boolean(
      this.contextMenuCtrl?.GetIsOpen() ||
        this.composeModalCtrl?.GetIsOpen() ||
        this.channelRegistryCtrl?.GetIsOpen() ||
        this.attachModalCtrl?.GetIsOpen() ||
        this.attachmentPreviewModalCtrl?.GetIsOpen() ||
        this.rulesCtrl?.GetIsOpen() ||
        this.viewsModalCtrl?.GetIsOpen() ||
        this.threadDetailCtrl?.IsActionPopoverOpen(),
    );
  }

  private executeKeyboardCommand(
    command: NonNullable<ReturnType<typeof ResolveInboxKeyboardCommand>>,
  ): void {
    const visible = this.orderVisibleThreadsForDisplay(
      this.selectVisibleThreadsForStream(this.getActiveAccountThreads()),
      true,
    );
    const current =
      visible.find((t) => InboxIdsEqual(t.ID, this.streamState.SelectedThreadID)) ?? null;

    switch (command) {
      case 'Compose':
        if (this.data.Accounts.length > 0 && !this.data.LoadError) this.OpenComposeModal();
        break;
      case 'NextThread':
      case 'PrevThread': {
        const nextId = ResolveAdjacentThreadID(
          visible,
          this.streamState.SelectedThreadID,
          command === 'NextThread' ? 'next' : 'prev',
        );
        if (nextId && !InboxIdsEqual(nextId, this.streamState.SelectedThreadID)) {
          const before = new BeforeThreadSelectEventArgs(nextId, this.streamState.SelectedThreadID);
          this.callbacks.OnBeforeThreadSelect?.(before);
          if (before.Cancel) break;
          const prev = this.streamState.SelectedThreadID;
          this.pinnedReadThreadIDInUnreadView = null;
          this.streamState = { ...this.streamState, SelectedThreadID: nextId };
          this.callbacks.OnAfterThreadSelect?.(new AfterThreadSelectEventArgs(nextId, prev));
          this.handleUserThreadSelectionChange(prev, nextId, 'keyboard', false);
          this.syncView(true);
        }
        break;
      }
      case 'Archive': {
        const bulkTargets = this.getSelectedVisibleThreads(visible);
        if (bulkTargets.length >= 1) {
          const archiveAction = ResolveBulkToggleAction(bulkTargets, 'archive', this.data.ChannelTypes);
          const archiveElig = EvaluateBulkActionEligibility(bulkTargets, archiveAction, this.data.ChannelTypes);
          if (!archiveElig.CanExecute) {
            break;
          }
          void this.executeBulkThreadAction(bulkTargets, archiveAction);
        } else if (current) {
          if (IsNotificationThread(current)) {
            this.pushToast('Notifications cannot be archived — mark as done or read instead.', 'info');
            break;
          }
          if (current.Status === 'Trash') {
            break;
          }
          const caps = ResolveThreadCapabilities(current, this.data.ChannelTypes);
          if (!caps.SupportsArchive) {
            break;
          }
          void this.executeThreadAction(current.ID, current.Status === 'Archived' ? 'Reopen' : 'Archive');
        }
        break;
      }
      case 'ToggleUnread': {
        const bulkTargets = this.getSelectedVisibleThreads(visible);
        if (bulkTargets.length >= 1) {
          const anyUnread = bulkTargets.some((t) => !t.IsRead);
          void this.executeBulkThreadAction(bulkTargets, anyUnread ? 'MarkRead' : 'MarkUnread');
        } else if (current) {
          void this.executeThreadAction(current.ID, current.IsRead ? 'MarkUnread' : 'MarkRead');
        }
        break;
      }
      case 'Reply':
        this.composerCtrl?.ExpandEmailComposer('reply');
        break;
      case 'ReplyAll': {
        const caps = current ? ResolveThreadCapabilities(current, this.data.ChannelTypes) : null;
        if (caps && !IsReplyModeSupported(caps, 'replyAll')) {
          this.composerCtrl?.ExpandEmailComposer('reply');
        } else {
          this.composerCtrl?.ExpandEmailComposer('replyAll');
        }
        break;
      }
      case 'Forward': {
        const caps = current ? ResolveThreadCapabilities(current, this.data.ChannelTypes) : null;
        if (caps && !IsReplyModeSupported(caps, 'forward')) {
          this.pushToast('Forwarding is not supported on this channel.', 'info');
        } else {
          this.composerCtrl?.ExpandEmailComposer('forward');
        }
        break;
      }
      case 'OpenTagPicker': {
        const bulkTargets = this.getSelectedVisibleThreads(visible);
        if (bulkTargets.length >= 1) {
          if (this.callbacks.OnSetThreadTags) {
            this.threadListCtrl?.OpenBulkTagPopover();
          }
          break;
        }
        if (current) {
          if (this.callbacks.OnSetThreadTags) {
            this.threadDetailCtrl?.OpenTagPicker();
          } else if (GetLatestRealInboxMessage(current)) {
            this.attachModalCtrl?.Open(current);
          }
        }
        break;
      }
      case 'AttachToRecord':
        if (current) {
          if (!GetLatestRealInboxMessage(current)) {
            this.pushToast(
              'Send or receive a message before attaching this thread to a record.',
              'info',
            );
          } else {
            this.attachModalCtrl?.Open(current);
          }
        }
        break;
      case 'Snooze': {
        const bulkTargets = this.getSelectedVisibleThreads(visible);
        if (bulkTargets.length >= 1) {
          void this.executeBulkThreadAction(bulkTargets, 'Snooze');
        } else if (current) {
          if (IsNotificationThread(current)) {
            this.pushToast('Notifications cannot be snoozed — mark as done or read instead.', 'info');
            break;
          }
          void this.executeThreadAction(current.ID, 'Snooze');
        }
        break;
      }
      case 'UndoOutbox':
        if (this.activeOutboxTicket) {
          if (Date.now() >= this.activeOutboxTicket.SendsAtMs) {
            this.activeOutboxTicket = null;
            break;
          }
          const toast = this.toasts.find(
            (t) => t.OutboxTicket?.MessageID === this.activeOutboxTicket?.MessageID,
          );
          void this.handleCancelOutbox(this.activeOutboxTicket.MessageID, toast?.ID ?? '');
        }
        break;
      case 'OpenShortcuts':
        this.rulesCtrl?.Open('shortcuts');
        break;
      case 'CloseModal': {
        const hadOpenOverlay = this.hasOpenModal();
        this.contextMenuCtrl?.Close(true);
        this.composeModalCtrl?.Close();
        if (this.channelRegistryCtrl?.GetIsOpen()) {
          this.channelRegistryCtrl.Close();
        }
        this.attachModalCtrl?.Close();
        if (this.attachmentPreviewModalCtrl?.GetIsOpen() && this.isAttachmentPreviewExpandedWidth) {
          this.toggleAttachmentPreviewWidth();
        } else {
          this.attachmentPreviewModalCtrl?.Close();
        }
        this.rulesCtrl?.Close();
        this.viewsModalCtrl?.Close();
        this.threadDetailCtrl?.CloseHovercard();
        this.threadListCtrl?.CloseBulkPopover();
        if (!hadOpenOverlay && this.multiSelectState.SelectedIDs.length > 0) {
          this.ClearMultiSelection();
        }
        break;
      }
      default:
        break;
    }
  }
  private openCalendarView(anchorDateKey?: string, selectEventId?: string): void {
    const wasScheduling = this.schedulingActive;
    if (wasScheduling && this.controlledScheduling) {
      this.pendingControlledExitTarget = 'calendar';
      this.callbacks.OnSchedulingActiveChange?.(false, 'calendar');
      return;
    }
    this.schedulingActive = false;
    this.applyCalendarViewTransition(wasScheduling, true, anchorDateKey, selectEventId);
  }

  private applyCalendarViewTransition(
    wasScheduling: boolean,
    notifySchedulingExit = false,
    anchorDateKey?: string,
    selectEventId?: string,
  ): void {
    this.hasUserChangedView = true;
    if (this.streamState.ActiveView !== 'calendar') {
      this.lastNonCalendarView = this.streamState.ActiveView;
      this.lastNonCalendarThreadID = this.streamState.SelectedThreadID;
      this.lastNonCalendarUserViewID = this.streamState.ActiveUserViewID ?? null;
      this.lastNonCalendarUserViewIsCustom = Boolean(this.streamState.ActiveUserViewIsCustom);
    }
    this.pendingSelectedThreadID = null;
    this.pendingScrollToThreadID = null;
    this.explicitDeepLinkThreadID = null;
    this.streamState = {
      ...this.streamState,
      ActiveView: 'calendar',
      ActiveUserViewID: null,
      ActiveUserViewIsCustom: false,
      SelectedThreadID: null,
    };
    this.persistStreamPrefs({
      ActiveView: 'calendar',
      SchedulingOpen: false,
    });
    if (wasScheduling && notifySchedulingExit) {
      this.callbacks.OnSchedulingActiveChange?.(false, 'calendar');
    }
    if (anchorDateKey) {
      this.calendarWorkspaceCtrl?.Update({ AnchorDateKey: anchorDateKey });
    }
    void this.ensureCalendarDataLoaded();
    this.syncView(true);
    if (selectEventId) {
      this.calendarWorkspaceCtrl?.SelectEventByID(selectEventId);
    }
  }

  private async ensureCalendarDataLoaded(): Promise<void> {
    if (this.calendarLoadedOnce) return;
    this.calendarLoadedOnce = true;
    const active = this.resolveActiveCalendarWindow();
    await this.loadCalendarWindow(active.StartIso, active.EndIso, {
      AnchorDateKey: active.AnchorDateKey,
      Mode: active.Mode,
    });
  }

  private resolveActiveCalendarWindow(): {
    StartIso: string;
    EndIso: string;
    AnchorDateKey: string;
    Mode: CalendarViewMode;
  } {
    if (this.activeCalendarWindow) {
      return this.activeCalendarWindow;
    }
    const now = this.calendarNow ?? new Date();
    const mode = this.layoutPrefs.CalendarViewMode ?? 'week';
    const win = ComputeCalendarVisibleWindow(mode, now);
    return {
      StartIso: win.StartIso,
      EndIso: win.EndIso,
      AnchorDateKey: FormatCalendarDateKey(now),
      Mode: mode,
    };
  }

  private getCalendarPrincipalKey(): string {
    return BuildCalendarCacheScopeKey({
      UserID: this.currentUserID ?? this.currentUserAddress,
      AccountIDs: this.data.Accounts.filter((a) => a.IsActive).map((a) => a.ID),
    });
  }

  private getCalendarScopeKey(): string {
    return BuildCalendarCacheScopeKey({
      UserID: this.currentUserID ?? this.currentUserAddress,
      AccountIDs: this.data.Accounts.filter((a) => a.IsActive).map((a) => a.ID),
      CalendarSourceIDs: this.calendarSources.map((s) => s.SourceID),
    });
  }

  private scrubCalendarSessionState(options: {
    ClearRenderedState: boolean;
    ResetLoadedFlag: boolean;
    ReloadIfVisible: boolean;
    TrackLoaderForSwap?: boolean;
  }): void {
    this.calendarWindowCache.Clear();
    this.calendarWindowRequestGen++;
    this.pendingCalendarWindow = null;
    this.calendarIsLoading = false;
    if (options.ResetLoadedFlag) {
      this.calendarLoadedOnce = false;
    }
    if (options.ClearRenderedState) {
      this.calendarSessionEpoch++;
      if (options.TrackLoaderForSwap !== false) {
        const scrubEpoch = this.calendarSessionEpoch;
        this.calendarLoaderAtLastScrub = this.callbacks.OnLoadCalendarEvents;
        this.hasPendingLoaderSwapAfterScrub = true;
        queueMicrotask(() => {
          if (this.calendarSessionEpoch === scrubEpoch) {
            this.hasPendingLoaderSwapAfterScrub = false;
            this.calendarLoaderAtLastScrub = undefined;
          }
        });
      }
      this.calendarSources = [];
      this.hasAuthoritativeCalendarSources = false;
      this.calendarEvents = [];
      this.myDayEvents = [];
      this.calendarIncompleteSources = [];
      this.loadedCalendarWindowKey = null;
      this.calendarDataVersion++;
      this.calendarWorkspaceCtrl?.CloseEventModal();
      this.calendarWorkspaceCtrl?.SelectEventByID(null);
      this.syncCalendarControllers();
      if (this.container) {
        this.lastTopbarFingerprint = null;
        this.lastTopbarRightFingerprint = null;
        this.renderTopbar(this.container.ownerDocument);
      }
    } else {
      this.syncCalendarControllers();
    }
    if (
      options.ReloadIfVisible &&
      !this.isDestroyed &&
      (this.streamState.ActiveView === 'calendar' || Boolean(this.layoutPrefs.ShowMyDayRail))
    ) {
      void this.ensureCalendarDataLoaded();
    }
  }

  private async loadCalendarWindow(
    startIso: string,
    endIso: string,
    options?: {
      ForceRefresh?: boolean;
      BypassCache?: boolean;
      BypassStaleWhileRevalidate?: boolean;
      AnchorDateKey?: string;
      Mode?: CalendarViewMode;
    },
  ): Promise<void> {
    if (!this.callbacks.OnLoadCalendarEvents || this.isDestroyed) return;
    this.calendarLoadedOnce = true;

    const reqStartMs = new Date(startIso).getTime();
    const reqEndMs = new Date(endIso).getTime();
    const hasValidRange = !Number.isNaN(reqStartMs) && !Number.isNaN(reqEndMs) && reqEndMs > reqStartMs;
    const mode = options?.Mode ?? this.layoutPrefs.CalendarViewMode ?? 'week';
    const anchorDateKey =
      options?.AnchorDateKey ??
      FormatCalendarDateKey(hasValidRange ? new Date(reqStartMs) : (this.calendarNow ?? new Date()));
    const targetWindowKey = `${startIso}|${endIso}`;
    const isSameWindowRefresh = Boolean(
      options?.ForceRefresh &&
        !options?.BypassStaleWhileRevalidate &&
        this.loadedCalendarWindowKey === targetWindowKey &&
        (this.calendarEvents.length > 0 || this.hasAuthoritativeCalendarSources),
    );
    this.activeCalendarWindow = { StartIso: startIso, EndIso: endIso, AnchorDateKey: anchorDateKey, Mode: mode };

    const originPrincipalKey = this.getCalendarPrincipalKey();
    const originSourcesSig = computeCalendarSourcesSignature(this.calendarSources);
    const scopeKey = this.getCalendarScopeKey();
    const bypassCache = Boolean(options?.ForceRefresh || options?.BypassCache);
    if (!bypassCache && hasValidRange) {
      const hit = this.calendarWindowCache.GetCoveredEvents(scopeKey, reqStartMs, reqEndMs);
      if (hit.Hit) {
        this.calendarWindowRequestGen++;
        this.pendingCalendarWindow = null;
        this.calendarIsLoading = false;
        this.loadedCalendarWindowKey = targetWindowKey;
        this.applyLoadedCalendarWindow(hit.Events, hit.IncompleteSources, reqStartMs, reqEndMs);
        this.scheduleAdjacentCalendarPrefetch(
          scopeKey,
          originPrincipalKey,
          originSourcesSig,
          mode,
          reqStartMs,
          reqEndMs,
          this.calendarWindowCache.Generation,
        );
        return;
      }
    }

    if (options?.ForceRefresh) {
      this.calendarWindowCache.InvalidateScope(scopeKey);
    }

    const rawFetchWin = hasValidRange
      ? ComputeFetchWindowForMode(mode, anchorDateKey, reqStartMs, reqEndMs)
      : { StartMs: reqStartMs, EndMs: reqEndMs, StartIso: startIso, EndIso: endIso };
    const fetchWin =
      hasValidRange && rawFetchWin.StartMs === reqStartMs && rawFetchWin.EndMs === reqEndMs
        ? { StartMs: reqStartMs, EndMs: reqEndMs, StartIso: startIso, EndIso: endIso }
        : rawFetchWin;

    const reqGen = ++this.calendarWindowRequestGen;
    this.pendingCalendarWindow = { StartIso: startIso, EndIso: endIso };
    if (!isSameWindowRefresh) {
      this.calendarIsLoading = true;
      this.syncCalendarControllers();
    }

    try {
      const res = await this.calendarWindowCache.GetOrFetchWindow(
        scopeKey,
        fetchWin.StartMs,
        fetchWin.EndMs,
        () => this.callbacks.OnLoadCalendarEvents!(fetchWin.StartIso, fetchWin.EndIso),
        {
          BypassCache: bypassCache,
          ShouldCacheResult: (candidate) => {
            if (this.isDestroyed || this.getCalendarPrincipalKey() !== originPrincipalKey) return false;
            if (!candidate.Sources) return true;
            return computeCalendarSourcesSignature(candidate.Sources) === originSourcesSig;
          },
        },
      );
      if (this.isDestroyed || reqGen !== this.calendarWindowRequestGen) {
        return;
      }
      if (this.getCalendarPrincipalKey() !== originPrincipalKey) {
        this.pendingCalendarWindow = null;
        this.calendarIsLoading = false;
        this.syncCalendarControllers();
        return;
      }
      this.pendingCalendarWindow = null;
      this.calendarIsLoading = false;
      if (res.Success === false) {
        if (this.calendarEvents.length === 0) this.calendarLoadedOnce = false;
        this.syncCalendarControllers();
        this.pushToast(res.ErrorMessage ?? 'Unable to refresh calendar events.', 'error');
        return;
      }
      let sourcesChanged = false;
      if (res.Sources) {
        const nextSig = computeCalendarSourcesSignature(res.Sources);
        sourcesChanged = nextSig !== originSourcesSig;
        const allowedSourceIds = new Set(res.Sources.map((s) => s.SourceID.trim().toLowerCase()));
        this.calendarSources = this.applyHiddenCalendarSourcePrefs(res.Sources);
        this.hasAuthoritativeCalendarSources = true;
        if (res.Sources.length === 0) {
          this.calendarSessionEpoch++;
          this.calendarWorkspaceCtrl?.CloseEventModal();
        }
        this.myDayEvents = this.myDayEvents.filter((evt) =>
          allowedSourceIds.has(evt.SourceID.trim().toLowerCase()),
        );
      }
      const postScopeKey = this.getCalendarScopeKey();
      const postSourcesSig = computeCalendarSourcesSignature(this.calendarSources);
      const isComplete = !res.IncompleteSources || res.IncompleteSources.length === 0;
      if ((postScopeKey !== scopeKey || sourcesChanged) && hasValidRange) {
        this.calendarWindowCache.InvalidateScope(scopeKey);
        if (postScopeKey !== scopeKey) {
          this.calendarWindowCache.InvalidateScope(postScopeKey);
        }
        if (isComplete) {
          this.calendarWindowCache.StoreWindow(
            postScopeKey,
            fetchWin.StartMs,
            fetchWin.EndMs,
            res.Events,
            res.IncompleteSources,
          );
        }
      }
      const displayEvents =
        hasValidRange && (fetchWin.StartMs !== reqStartMs || fetchWin.EndMs !== reqEndMs)
          ? res.Events.filter((evt) => DoesEventOverlapWindow(evt, reqStartMs, reqEndMs))
          : res.Events;
      this.loadedCalendarWindowKey = targetWindowKey;
      this.applyLoadedCalendarWindow(
        displayEvents,
        res.IncompleteSources ?? [],
        fetchWin.StartMs,
        fetchWin.EndMs,
        res.Events,
      );
      if (hasValidRange) {
        this.scheduleAdjacentCalendarPrefetch(
          postScopeKey,
          originPrincipalKey,
          postSourcesSig,
          mode,
          fetchWin.StartMs,
          fetchWin.EndMs,
          this.calendarWindowCache.Generation,
        );
      }
    } catch (err) {
      if (this.isDestroyed || reqGen !== this.calendarWindowRequestGen) return;
      this.pendingCalendarWindow = null;
      this.calendarIsLoading = false;
      if (this.calendarEvents.length === 0) this.calendarLoadedOnce = false;
      this.syncCalendarControllers();
      this.pushToast(err instanceof Error ? err.message : 'Unable to load calendar events.', 'error');
    }
  }

  private applyLoadedCalendarWindow(
    displayEvents: CalendarEventModel[],
    incompleteSources: CalendarIncompleteSourceModel[],
    coverageStartMs: number,
    coverageEndMs: number,
    myDayCandidateEvents?: CalendarEventModel[],
  ): void {
    this.calendarEvents = displayEvents;
    this.calendarIncompleteSources = incompleteSources;
    this.calendarDataVersion++;
    this.refreshMyDayEventsFromWindow(displayEvents, coverageStartMs, coverageEndMs, myDayCandidateEvents);
    this.syncCalendarControllers();
    if (this.container) {
      this.lastTopbarFingerprint = null;
      this.lastTopbarRightFingerprint = null;
      this.renderTopbar(this.container.ownerDocument);
    }
  }

  private refreshMyDayEventsFromWindow(
    displayEvents: CalendarEventModel[],
    coverageStartMs: number,
    coverageEndMs: number,
    myDayCandidateEvents?: CalendarEventModel[],
  ): void {
    const now = this.calendarNow ?? new Date();
    const currentWeek = ComputeCalendarVisibleWindow('week', now);
    // Always prefer full current-week coverage from cache (even when currently viewing another week).
    const cachedWeek = this.calendarWindowCache.GetCoveredEvents(
      this.getCalendarScopeKey(),
      currentWeek.StartMs,
      currentWeek.EndMs,
    );
    if (cachedWeek.Hit) {
      this.myDayEvents = [...cachedWeek.Events];
      return;
    }
    const nowMs = now.getTime();
    if (
      Number.isNaN(coverageStartMs) ||
      Number.isNaN(coverageEndMs) ||
      nowMs < coverageStartMs ||
      nowMs >= coverageEndMs
    ) {
      return;
    }
    if (coverageStartMs <= currentWeek.StartMs && coverageEndMs >= currentWeek.EndMs) {
      this.myDayEvents = [...(myDayCandidateEvents ?? displayEvents)];
      return;
    }
    if (this.myDayEvents.length === 0) {
      this.myDayEvents = [...(myDayCandidateEvents ?? displayEvents)];
    }
  }

  private syncMyDayFromCurrentWeekCache(): void {
    if (this.isDestroyed) return;
    const now = this.calendarNow ?? new Date();
    const scopeKey = this.getCalendarScopeKey();
    const currentWeek = ComputeCalendarVisibleWindow('week', now);
    const cachedWeek = this.calendarWindowCache.GetCoveredEvents(
      scopeKey,
      currentWeek.StartMs,
      currentWeek.EndMs,
    );
    if (cachedWeek.Hit) {
      this.myDayEvents = [...cachedWeek.Events];
    } else {
      // Partial current-week coverage (e.g., Thursday-starting Agenda prefetch): reconcile every covered day in the week.
      const weekStart = new Date(currentWeek.StartMs);
      let updatedAnyDay = false;
      let merged = [...this.myDayEvents];
      for (let d = 0; d < 7; d++) {
        const dayWin = ComputeCalendarVisibleWindow('day', AddDays(weekStart, d));
        const cachedDay = this.calendarWindowCache.GetCoveredEvents(scopeKey, dayWin.StartMs, dayWin.EndMs);
        if (!cachedDay.Hit) continue;
        updatedAnyDay = true;
        const kept = merged.filter((evt) => !DoesEventOverlapWindow(evt, dayWin.StartMs, dayWin.EndMs));
        const byKey = new Map<string, CalendarEventModel>();
        for (const evt of kept) byKey.set(CalendarEventStableKey(evt), evt);
        for (const evt of cachedDay.Events) byKey.set(CalendarEventStableKey(evt), evt);
        merged = Array.from(byKey.values());
      }
      if (!updatedAnyDay) return;
      this.myDayEvents = merged.sort((a, b) => a.StartIso.localeCompare(b.StartIso) || a.ID.localeCompare(b.ID));
    }
    this.syncCalendarControllers();
    if (this.container) {
      this.lastTopbarFingerprint = null;
      this.lastTopbarRightFingerprint = null;
      this.renderTopbar(this.container.ownerDocument);
    }
  }

  private scheduleAdjacentCalendarPrefetch(
    scopeKey: string,
    originPrincipalKey: string,
    originSourcesSig: string,
    mode: CalendarViewMode,
    anchorStartMs: number,
    anchorEndMs: number,
    cacheGen: number,
  ): void {
    if (this.isDestroyed || !this.callbacks.OnLoadCalendarEvents) return;
    if (this.calendarWindowCache.Generation !== cacheGen) return;
    if (this.getCalendarPrincipalKey() !== originPrincipalKey) return;
    const windowsToPrefetch = [...ComputeAdjacentPrefetchWindows(mode, anchorStartMs, anchorEndMs)];
    // If My Day has no current-week data yet (e.g., user switched identity while viewing a distant week),
    // also warm the current week silently so My Day stays accurate without jumping the viewport.
    const currentWeek = ComputeCalendarVisibleWindow('week', this.calendarNow ?? new Date());
    const alreadyCoversCurrentWeek =
      (anchorStartMs <= currentWeek.StartMs && anchorEndMs >= currentWeek.EndMs) ||
      windowsToPrefetch.some((w) => w.StartMs <= currentWeek.StartMs && w.EndMs >= currentWeek.EndMs) ||
      this.calendarWindowCache.GetCoveredEvents(scopeKey, currentWeek.StartMs, currentWeek.EndMs).Hit;
    if (this.myDayEvents.length === 0 && !alreadyCoversCurrentWeek) {
      windowsToPrefetch.push(currentWeek);
    }
    for (const win of windowsToPrefetch) {
      if (this.isDestroyed || this.calendarWindowCache.Generation !== cacheGen) return;
      void this.calendarWindowCache
        .PrefetchWindow(
          scopeKey,
          win.StartMs,
          win.EndMs,
          () => this.callbacks.OnLoadCalendarEvents!(win.StartIso, win.EndIso),
          {
            ShouldCacheResult: (candidate) => {
              if (this.isDestroyed || this.getCalendarPrincipalKey() !== originPrincipalKey) return false;
              if (!candidate.Sources) return true;
              return computeCalendarSourcesSignature(candidate.Sources) === originSourcesSig;
            },
          },
        )
        .then(() => {
          if (
            !this.isDestroyed &&
            this.calendarWindowCache.Generation === cacheGen &&
            this.getCalendarPrincipalKey() === originPrincipalKey
          ) {
            this.syncMyDayFromCurrentWeekCache();
          }
        });
    }
  }

  private isCalendarSourceAuthorized(sourceId: string | null | undefined): boolean {
    if (!this.hasAuthoritativeCalendarSources) return true;
    if (!sourceId) return false;
    return this.calendarSources.some((s) => InboxIdsEqual(s.SourceID, sourceId));
  }

  private reconcileCalendarMutation(
    kind: 'create' | 'update' | 'cancel',
    event: CalendarEventModel,
    previousEvent?: CalendarEventModel | null,
  ): void {
    const existingPrior =
      previousEvent ??
      (kind === 'update' ? this.calendarEvents.find((e) => InboxIdsEqual(e.ID, event.ID)) ?? null : null);
    this.calendarWindowCache.InvalidateEvent(this.getCalendarScopeKey(), event, existingPrior);

    // Never reinsert an event belonging to a source that is no longer in the authoritative source list.
    if (kind !== 'cancel' && !this.isCalendarSourceAuthorized(event.SourceID)) {
      return;
    }

    const applyTo = (list: CalendarEventModel[]): CalendarEventModel[] => {
      if (kind === 'cancel') {
        return list.filter((e) => !InboxIdsEqual(e.ID, event.ID));
      }
      const idx = list.findIndex((e) => InboxIdsEqual(e.ID, event.ID));
      if (idx >= 0) {
        return list.map((e) => (InboxIdsEqual(e.ID, event.ID) ? event : e));
      }
      return [...list, event];
    };
    const pendingWindowToReload = this.pendingCalendarWindow;
    this.pendingCalendarWindow = null;
    this.calendarWindowRequestGen++;
    if (!pendingWindowToReload) {
      this.calendarIsLoading = false;
    }
    this.calendarEvents = applyTo(this.calendarEvents);
    this.myDayEvents = applyTo(this.myDayEvents);
    this.calendarDataVersion++;
    this.syncCalendarControllers();
    this.threadDetailCtrl?.Update({ CalendarDataVersion: this.calendarDataVersion });
    // If a navigation window load was in flight when this mutation succeeded, re-fetch that window
    // fresh after invalidation so the user never stays stranded on the previous month's events.
    if (pendingWindowToReload && !this.isDestroyed) {
      void this.loadCalendarWindow(pendingWindowToReload.StartIso, pendingWindowToReload.EndIso, {
        BypassCache: true,
      });
    }
  }

  private syncCalendarControllers(): void {
    this.calendarWorkspaceCtrl?.Update({
      Sources: this.calendarSources,
      Events: this.calendarEvents,
      IncompleteSources: this.calendarIncompleteSources,
      IsLoading: this.calendarIsLoading,
      ViewMode: this.layoutPrefs.CalendarViewMode ?? 'week',
    });
    this.myDayRailCtrl?.Update({
      Events: this.myDayEvents,
      CanCreateEvent: this.calendarSources.some(
        (s) => s.Capabilities.SupportsCalendarWrite && s.CanEdit && s.HealthStatus === 'Healthy',
      ),
    });
  }

}

function computeCalendarSourcesSignature(sources: ReadonlyArray<CalendarSourceSummary>): string {
  return sources
    .map((s) =>
      [
        s.SourceID.trim().toLowerCase(),
        s.CanEdit ? '1' : '0',
        s.HealthStatus,
        s.Capabilities.SupportsCalendarRead ? '1' : '0',
        s.Capabilities.SupportsCalendarWrite ? '1' : '0',
        s.Capabilities.SupportsFreeBusy ? '1' : '0',
        s.Capabilities.SupportsFindMeetingTimes ? '1' : '0',
        s.Capabilities.SupportsRSVP ? '1' : '0',
        s.Capabilities.SupportsRecurrence ? '1' : '0',
        s.Capabilities.SupportsOnlineMeetingCreation ? '1' : '0',
        s.Capabilities.OnlineMeetingProvider ?? '',
        s.Capabilities.SupportsMultipleCalendars ? '1' : '0',
        s.Capabilities.SupportsRoomResources ? '1' : '0',
        s.Capabilities.SupportsIncrementalSync ? '1' : '0',
      ].join(':'),
    )
    .sort()
    .join('|');
}

function sameThreadSelection(a: string | null, b: string | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return InboxIdsEqual(a, b);
}

function areStringListsEqual(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

function extractPlainCopyText(message: InboxMessageModel): string {
  const plain = (message.BodyPlainText ?? '').trim();
  if (plain) return plain;
  const html = (message.BodyHTML ?? '').trim();
  if (!html) return '';
  return ExtractVisibleTextFromHtml(html);
}
