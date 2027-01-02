import { LoadInboxDocumentPreview, type InboxDocumentUrlProvider } from './inbox-document-preview';
import { InboxEngine } from './inbox-engine';
import { ParseInboxHovercardFields, ParseInboxMention, type GraphMentionPresentation } from './inbox-mention-wire';
import {
  BaseEntity,
  BaseRemotableOperation,
  CompositeKey,
  RunView,
  type EntityFieldInfo,
  type EntityInfo,
  type IMetadataProvider,
} from '@memberjunction/core';
import {
  GraphConfirmRelatedContextOperation,
  GraphDismissRelatedContextOperation,
  GraphGetRelatedContextOperation,
  InboxArchiveOrSnoozeOperation,
  InboxAttachToRecordOperation,
  InboxCancelUndoOutboxOperation,
  InboxDiscardDraftOperation,
  InboxDraftReplyOperation,
  InboxGetAgentSlotContributionsOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListRulesOperation,
  InboxListSnapshotsForRecordOperation,
  InboxListThreadsOperation,
  InboxMarkReadOperation,
  InboxPreviewAudienceOperation,
  InboxReplyToThreadOperation,
  InboxResolveEntityHovercardOperation,
  InboxSaveGovernancePolicyOperation,
  InboxSaveRuleOperation,
  InboxSearchOperation,
  InboxSendDraftOperation,
  InboxSendMessageOperation,
  InboxSetStarredOperation,
  InboxSubmitLinkFeedbackOperation,
  InboxSyncAccountOperation,
  type InboxSaveGovernancePolicyInput,
  type InboxSyncAccountOutput,
  type MJAIPromptEntity,
  type MJCompanyEntity,
  type MJEmployeeEntity,
  type MJInboxAccountEntity,
  type MJInboxChannelTypeEntity,
  type MJInboxEntityLinkEntity,
  type MJInboxGovernancePolicyEntity,
  type MJInboxMessageEntity,
  type MJInboxPromotionSinkEntity,
  type MJInboxRuleEntity,
  type MJInboxThreadEntity,
  type MJUserEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, MJLruCache, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  BuildRecordPreviewData,
  CoercePreviewDraftValue,
  FormatPreviewFieldValue,
  IsPreviewFieldQuickEditable,
  IsPreviewFieldWide,
  ResolvePreviewFieldInputType,
  SelectPreviewCandidateFields,
  type RecordPreviewData,
  type RelatedContextConfirmRequest,
  type RelatedContextConfirmResult,
  type RelatedContextDismissRequest,
  type RelatedContextDismissResult,
  type RelatedContextPanelItem,
} from '@memberjunction/record-preview-core';
import type { InboxRelatedContextLoadResult } from '@memberjunction/inbox-core/dom';
import {
  BuildEffectiveInternalDomains,
  CreateFailClosedGovernancePolicy,
  ExtractChannelContainerMetadataFromObject,
  ExtractInboxExternalOpenMetaFromMetadataObject,
  InferAttachmentMimeType,
  InferAttachmentSourceLabel,
  IsChannelSubscriptionSupportedDriver,
  IsEligibleReplyAnchorMessage,
  IsFallbackSenderName,
  IsUuidIdentifier,
  MergeInboxExternalOpenMeta,
  NormalizeChannelSubContainerName,
  NormalizeChannelSubscriptionConfig,
  NormalizeMessageReactions,
  NormalizePersonLookupKey,
  ParseChannelSubscriptionFromSyncPolicy,
  ParseInboxChannelTypeConfiguration,
  ResolveThreadDisplaySenderName,
  ValidateSafeHttpsUrl,
  type InboxThreadExternalOpenMeta,
  type InboxPersonIdentitySeed,
  type InboxPersonProfileModel,
  type ChannelSubscriptionConfig,
  type InboxAccountFolderModel,
  type InboxAccountFoldersResult,
  type InboxAccountHealth,
  type InboxAccountModel,
  type InboxEmptyTrashAccountOutcome,
  type InboxEmptyTrashRequest,
  type InboxEmptyTrashResult,
  type InboxDiscoverableChannelModel,
  type InboxListDiscoverableChannelsResult,
  type InboxUpdateChannelSubscriptionRequest,
  type InboxUpdateChannelSubscriptionResult,
  type InboxApplyTriagePlanRequest,
  type InboxApplyTriagePlanResult,
  type InboxAvailableProviderActionModel,
  type InboxCategoryOptionModel,
  type InboxAttachSubmission,
  type InboxAttachmentContentResult,
  type InboxAttachmentKind,
  type InboxAttachmentModel,
  type InboxAudiencePreviewRequest,
  type InboxAudiencePreviewResult,
  type InboxChannelCategory,
  type InboxChannelCapabilitiesModel,
  type InboxChannelType,
  type InboxChannelTypeModel,
  type InboxConversationModel,
  type InboxReplyCapabilityMode,
  type InboxComposeSubmission,
  type InboxConfirmSenderCandidateRequest,
  type InboxConfirmSenderCandidateResult,
  type InboxFrontDoorContextModel,
  type InboxSaveUserViewRequest,
  type InboxSaveUserViewResult,
  type InboxUserViewModel,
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
  FormatFriendlyInboxEntityDisplayName,
  InboxEntityKeysEqual,
  InboxRecordKeysEqual,
  type InboxHovercardModel,
  type InboxListMessageActionsResult,
  type InboxMessageActionCreatedLinkModel,
  type InboxMessageActionOfferModel,
  type InboxRecordPreviewSaveRequest,
  type InboxRecordPreviewSaveResult,
  type InboxLinkFeedbackKind,
  type InboxMeetingInviteModel,
  type InboxMeetingRsvpAction,
  type InboxMessageModel,
  type InboxMessageReactionModel,
  type InboxOutboxState,
  type InboxParticipantModel,
  type InboxPromotionSinkModel,
  type InboxPromotionTargetModel,
  type InboxPromptOptionModel,
  type InboxProviderActionDescriptorModel,
  type InboxReactionCapabilities,
  NormalizeMeetingInvite,
  NormalizeReactionCapabilities,
  UNSUPPORTED_REACTION_CAPABILITIES,
  type InboxRecipientCandidate,
  type InboxRecordTimelineItem,
  type InboxReplySubmission,
  type InboxRespondToMeetingInviteResult,
  type InboxRollbackTriagePlanResult,
  type InboxRuleActionType,
  type InboxRuleConditionField,
  type InboxRuleModel,
  type InboxRuleSaveResult,
  type InboxSearchResultItem,
  type InboxSendDraftSubmission,
  type InboxSendResultModel,
  type InboxSetThreadTagsResult,
  type InboxSimulateTriagePlanRequest,
  type InboxSimulateTriagePlanResult,
  type InboxSimulatedThreadDiffModel,
  type InboxSlotContributionModel,
  type InboxSyncAccountResult,
  type InboxThreadActionKind,
  type InboxThreadActionOptions,
  type InboxThreadModel,
  type InboxThreadStatus,
  type InboxToggleReactionResult,
  type InboxTriageProvenanceModel,
  type InboxTriageThreadResult,
  type InboxUISlotName,
  type InboxUpdateAccountSyncPolicyRequest,
  type InboxUpdateAccountSyncPolicyResult,
  type InboxViewKey,
  type InboxWorkspaceData,
  type InboxWorkspaceViewCounts,
} from '@memberjunction/inbox-core';
import {
  type CalendarConflictCheckResult,
  type CalendarEventDossierModel,
  type CalendarEventDraftInput,
  type CalendarEventModel,
  type CalendarFreeBusyInterval,
  type CalendarSourceSummary,
  type CalendarSuggestedTimeSlot,
} from '@memberjunction/calendar-core';

/** Default snooze duration in hours when user clicks the quick Snooze action. */
const DEFAULT_QUICK_SNOOZE_HOURS = 4; // half-workday default snooze interval

/** Maximum threads fetched per page from `Inbox.ListThreads`. */
export const DEFAULT_INBOX_PAGE_SIZE = 50; // calm inbox page size matching server default

/** Maximum initial directory recipient candidates loaded for Compose autocomplete. */
const DEFAULT_RECIPIENT_DIRECTORY_LIMIT = 100; // fast local type-ahead list

/** Maximum records fetched per entity during live recipient/target type-ahead search. */
const DEFAULT_TYPEAHEAD_ENTITY_LIMIT = 15; // keeps interactive autocomplete sub-100ms

/** Fields that label a promotion target when its name field is missing or hidden from the user. */
const PROMOTION_FALLBACK_NAME_FIELDS: ReadonlySet<string> = new Set(['Name', 'FullName', 'Email']);

/** Maximum threads returned by `Inbox.Search`. */
const DEFAULT_SEARCH_LIMIT = 20; // crisp command-palette result list

/** One hour in milliseconds for velocity estimation fallback during thread hydration. */
const ONE_HOUR_MS = 3_600_000; // standard 60-minute window for MessagesPerHour calculation

/** Milliseconds per snooze hour. */
const MS_PER_HOUR = 3_600_000; // converts DEFAULT_QUICK_SNOOZE_HOURS to epoch offset

/** Wire date type for JSON-serialized entity timestamps. */
type WireDate = string | Date | null | undefined;

/** JSON-serialized shape of `MJ: Inbox Channel Types` returned by `Inbox.ListChannels`. */
export type InboxChannelTypeRow = Pick<
  MJInboxChannelTypeEntity,
  | 'ID'
  | 'Name'
  | 'DisplayName'
  | 'DriverClass'
  | 'Category'
  | 'AuthMode'
  | 'CapabilitiesJSON'
  | 'Icon'
  | 'BrandToken'
  | 'IsActive'
> & {
  Configuration?: string | null;
};

/** JSON-serialized shape of `MJ: Inbox Accounts` returned by `Inbox.ListChannels`. */
export type InboxAccountRow = Omit<
  Pick<
    MJInboxAccountEntity,
    | 'ID'
    | 'ChannelTypeID'
    | 'AccountScope'
    | 'DisplayLabel'
    | 'AddressOrHandle'
    | 'HealthStatus'
    | 'LastSyncedAt'
    | 'IsActive'
    | 'SyncPolicyJSON'
    | 'ChannelType'
    | 'AgentID'
    | 'Agent'
  >,
  'LastSyncedAt' | 'SyncPolicyJSON'
> & {
  LastSyncedAt?: WireDate;
  LastBackgroundSyncAt?: WireDate;
  NextBackgroundSyncAt?: WireDate;
  LastSyncError?: string | null;
  ConsecutiveSyncErrors?: number | null;
  ReauthNotifiedAt?: WireDate;
  BackgroundSyncIntervalMinutes?: number | null;
  BackgroundSyncDefaultIntervalMinutes?: number;
  BackgroundSyncMinIntervalMinutes?: number;
  BackgroundSyncAllowUserOverride?: boolean;
  BackgroundSyncJobEnabled?: boolean;
  SyncPolicyJSON?: string | null;
  MaxSyncLookbackDays?: number;
};

/** JSON-serialized shape of `MJ: Inbox Threads` returned by `Inbox.ListThreads` / `Inbox.GetThread`. */
export type InboxThreadRow = Omit<
  Pick<
    MJInboxThreadEntity,
    | 'ID'
    | 'AccountID'
    | 'Subject'
    | 'Snippet'
    | 'LastMessageAt'
    | 'MessageCount'
    | 'IsRead'
    | 'IsStarred'
    | 'NeedsReply'
    | 'SnoozedUntil'
    | 'IsExternalAudience'
    | 'PromotionState'
    | 'TriagePriority'
    | 'TriageSummary'
    | 'TriageCategory'
    | 'Status'
    | '__mj_UpdatedAt'
  >,
  'LastMessageAt' | 'SnoozedUntil' | '__mj_UpdatedAt' | 'TriagePriority' | 'TriageSummary' | 'TriageCategory'
> & {
  ProviderThreadID?: string | null;
  UnreadCount?: number | null;
  LastMessageAt?: WireDate;
  SnoozedUntil?: WireDate;
  __mj_UpdatedAt?: WireDate;
  TriagePriority?: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
  TriageSummary?: string | null;
  TriageCategory?: string | null;
  TriagePromptRunID?: string | null;
};

/** Server-computed summary entry returned in `InboxListThreadsOutput.ThreadSummariesJSON`. */
export interface InboxThreadSummaryRow {
  ThreadID: string;
  SenderName: string;
  SenderAddress: string;
  SenderExternalUserID?: string | null;
  LastInboundAt?: string | null;
  LastMessageDirection?: 'Inbound' | 'Outbound';
  LastMessageSenderName?: string;
  LastMessageSenderAddress?: string;
  LastMessageIsCurrentUser?: boolean;
  Participants: Array<{
    Name?: string;
    Address: string;
    ExternalUserID?: string | null;
    IsSelf?: boolean;
    Role?: 'To' | 'CC' | 'BCC';
    IsExternal?: boolean;
  }>;
  HasSentMessage: boolean;
  AttachmentCount?: number;
  MessagesPerHour: number;
  MentionsCurrentUser: boolean;
  Tags: string[];
  ChannelTypeID?: string;
  ChannelDisplayName?: string;
  ChannelDriverClass?: string;
  ChannelCategory?: MJInboxChannelTypeEntity['Category'];
  ChannelShape?: 'Mail' | 'Conversation' | 'Ticket';
  SourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'];
  ReactionCapabilities?: InboxReactionCapabilities;
  Capabilities?: Partial<InboxChannelCapabilitiesModel>;
  ChannelIconUrl?: string | null;
  ThreadAvatarUrl?: string | null;
  ContainerName?: string | null;
  SubContainerName?: string | null;
  ContainerDeepLinkUrl?: string | null;
  ProviderThreadID?: string | null;
  WebUrl?: string | null;
  ExternalOpenMeta?: InboxThreadExternalOpenMeta | null;
  MeetingInvite?: InboxMeetingInviteModel | null;
}

/** JSON-serialized shape of `MJ: Inbox Messages` returned by `Inbox.GetThread`. */
export type InboxMessageRow = Omit<
  Pick<
    MJInboxMessageEntity,
    | 'ID'
    | 'ThreadID'
    | 'Direction'
    | 'MessageKind'
    | 'SenderName'
    | 'SenderAddress'
    | 'RecipientsJSON'
    | 'Subject'
    | 'BodyPlainText'
    | 'BodyHTML'
    | 'AttachmentsJSON'
    | 'MetadataJSON'
    | 'SentAt'
    | 'ReceivedAt'
    | 'IsDraft'
    | 'OutboxState'
    | 'OutboxSendsAt'
    | 'OutboxError'
    | 'TrustState'
    | 'SanitizerStatus'
    | 'SanitizerSummaryJSON'
    | 'AgentHandledAt'
    | 'AgentHandledByRunID'
    | 'RuleEvaluationJSON'
    | '__mj_CreatedAt'
  >,
  'SentAt' | 'ReceivedAt' | 'OutboxSendsAt' | '__mj_CreatedAt'
> & {
  ProviderMessageID?: string | null;
  SourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'];
  SentAt?: WireDate;
  ReceivedAt?: WireDate;
  OutboxSendsAt?: WireDate;
  __mj_CreatedAt?: WireDate;
};

/** JSON-serialized shape of `MJ: Inbox Entity Links` returned by `Inbox.GetThread`. */
export type InboxEntityLinkRow = Pick<
  MJInboxEntityLinkEntity,
  | 'ID'
  | 'ThreadID'
  | 'MessageID'
  | 'TargetEntityID'
  | 'TargetEntity'
  | 'TargetRecordID'
  | 'TargetDisplayName'
  | 'TextQuoteAnchorJSON'
  | 'Confidence'
  | 'State'
>;

/** Re-anchored link metadata returned in `InboxGetThreadOutput.ReanchoredLinksJSON`. */
export interface ReanchoredInboxLinkRow extends GraphMentionPresentation {
  LinkID: string;
  MessageID: string | null;
  TargetEntityID: string;
  TargetRecordID: string;
  TargetDisplayName?: string | null;
  State: MJInboxEntityLinkEntity['State'];
  Confidence: number;
  MatchedText: string | null;
  Anchor: {
    Matched: boolean;
    Reanchored?: boolean;
    StartOffset: number;
    EndOffset: number;
    Confidence?: number;
    DigestMatches?: boolean;
  } | null;
}

/** JSON-serialized shape of `MJ: Inbox Rules` returned by `Inbox.ListRules`. */
export type InboxRuleRow = Pick<
  MJInboxRuleEntity,
  'ID' | 'Name' | 'Scope' | 'Priority' | 'ConditionsJSON' | 'ActionsJSON' | 'IsActive'
>;

/** Server-supported `InboxRuleConditions` schema (`deterministic-rule-engine.ts`). */
export interface ServerInboxRuleConditions {
  SenderDomain?: string;
  SenderAddressContains?: string;
  SubjectContains?: string;
  ChannelKind?: string;
  IsExternalAudience?: boolean;
  Direction?: 'Inbound' | 'Outbound';
}

/** Server-supported `InboxRuleActions` schema (`deterministic-rule-engine.ts`). */
export interface ServerInboxRuleActions {
  CategoryName?: string;
  Priority?: 'Urgent' | 'High' | 'Normal' | 'Low';
  AddTags?: string[];
  Archive?: boolean;
  MarkRead?: boolean;
  MarkNeedsReply?: boolean;
  SnoozeMinutes?: number;
  Collapse?: boolean;
  LinkToProjectID?: string;
}

/** Server `SharedSnapshotSummary` returned in `InboxListSnapshotsForRecordOutput.SnapshotsJSON`. */
export interface SharedSnapshotSummaryRow {
  LinkID: string;
  TargetEntityID: string;
  TargetRecordID: string;
  RedactedSnapshotText: string | null;
  PreflightWarningsJSON: string | null;
  PromotedAt: string | null;
  SinkRecordID: string | null;
  RedactionCount?: number;
  SinkDriverClass?: string | null;
  SinkDisplayName?: string | null;
  AccessibleThreadID?: string | null;
}

/** Server `InboxSlotContribution` entry inside `ContributionsJSON`. */
interface ServerSlotContributionItem {
  ExtensionDriverClass?: string;
  Slot?: InboxUISlotName;
  Title?: string;
  ThreadID?: string | null;
  Summary?: string;
  Severity?: 'Info' | 'Warning' | 'Action';
  ActionLabel?: string;
  ActionDraftText?: string;
  Metrics?: Array<{ Label: string; Value: string }>;
  Payload?: Record<string, string | number | boolean | null>;
}

interface ParsedCapabilities {
  Shape?: string;
  ConversationModel?: InboxConversationModel;
  SupportedReplyModes?: InboxReplyCapabilityMode[];
  SupportsRecipientEditing?: boolean;
  SupportsSubjectEditing?: boolean;
  ReactionPalette?: string[];
  SupportsQuoteReply?: boolean;
  SupportsCalendar?: boolean;
  SupportsRichHtml?: boolean;
  SupportsRichFormatting?: boolean;
  SupportsArchive?: boolean;
  SupportsDelete?: boolean;
  SupportsTrash?: boolean;
  SupportsRestoreFromTrash?: boolean;
  SupportsEmptyTrash?: boolean;
  SupportsSnooze?: boolean;
  SupportsStar?: boolean;
  SupportsTags?: boolean;
  SupportsThreads?: boolean;
  SupportsAttachments?: boolean;
  SupportsOutboundAttachments?: boolean;
  MaxAttachmentSizeBytes?: number;
  MaxAttachmentCount?: number;
  SupportsNewConversation?: boolean;
  ReadStateMode?: string;
  CachePolicy?: string;
  ExternalAudienceAware?: boolean;
  SupportsReactions?: boolean;
  ReactionCapabilities?: unknown;
  ReactionCapabilitiesByChannel?: Record<string, unknown>;
  SupportsSourceTags?: boolean;
  SupportsSourceCorrelationMetadata?: boolean;
  SupportsSnoozeFolderMirror?: boolean;
  DeclaredActions?: InboxProviderActionDescriptorModel[];
}

interface ParsedTextQuoteAnchor {
  SemanticSpan?: object;
  Exact?: string;
  StartOffset?: number;
  EndOffset?: number;
}

/** Exhaustively maps `MJInboxChannelTypeEntity['Category']` -> UI category. */
export function MapChannelCategory(
  raw: MJInboxChannelTypeEntity['Category'] | string | null | undefined,
): InboxChannelCategory {
  switch (raw) {
    case 'First Party':
      return 'FirstParty';
    case 'Open App':
      return 'OpenApp';
    case 'Custom':
      return 'Custom';
    default:
      return 'Custom';
  }
}

/** Exhaustively maps `MJInboxAccountEntity['AccountScope']` -> UI account scope. */
export function MapAccountScope(
  raw: MJInboxAccountEntity['AccountScope'] | string | null | undefined,
): InboxAccountModel['AccountScope'] {
  switch (raw) {
    case 'Personal':
      return 'Personal';
    case 'Org Shared':
    case 'Shared':
      return 'OrgShared';
    case 'Native Virtual':
      return 'NativeVirtual';
    default:
      return 'Personal';
  }
}

/** Exhaustively maps `MJInboxAccountEntity['HealthStatus']` -> UI health status (fail-closed to Disconnected). */
export function MapAccountHealth(
  raw: MJInboxAccountEntity['HealthStatus'] | string | null | undefined,
): InboxAccountHealth {
  switch (raw) {
    case 'Healthy':
      return 'Healthy';
    case 'Reauth Required':
      return 'ReauthRequired';
    case 'Throttled':
      return 'Throttled';
    case 'Disconnected':
      return 'Disconnected';
    default:
      return 'Disconnected';
  }
}

/** Exhaustively maps `MJInboxThreadEntity['Status']` -> UI thread status. */
export function MapThreadStatus(
  raw: MJInboxThreadEntity['Status'] | string | null | undefined,
): InboxThreadStatus {
  switch (raw) {
    case 'Open':
      return 'Open';
    case 'Snoozed':
      return 'Snoozed';
    case 'Archived':
      return 'Archived';
    case 'Trash':
      return 'Trash';
    default:
      return 'Trash';
  }
}

/** Exhaustively maps `MJInboxMessageEntity['OutboxState']` -> UI outbox state. */
export function MapOutboxState(
  raw: MJInboxMessageEntity['OutboxState'] | string | null | undefined,
): InboxOutboxState {
  switch (raw) {
    case 'Queued Undo':
      return 'Queued';
    case 'Pending Approval':
      return 'Pending Approval';
    case 'Sending':
      return 'Sending';
    case 'Sent':
      return 'Sent';
    case 'Cancelled':
      return 'Cancelled';
    case 'Failed':
      return 'Failed';
    case 'None':
    default:
      return 'None';
  }
}

/** Exhaustively maps `MJInboxEntityLinkEntity['State']` -> UI link state. */
export function MapEntityLinkState(
  raw: MJInboxEntityLinkEntity['State'] | string | null | undefined,
): InboxEntityLinkModel['State'] {
  switch (raw) {
    case 'Active':
      return 'Active';
    case 'Confirmed':
      return 'Confirmed';
    case 'Corrected':
      return 'Corrected';
    case 'Dismissed':
      return 'Dismissed';
    case 'Retracted':
      return 'Retracted';
    default:
      return 'Retracted';
  }
}

/**
 * Flatten `Inbox.GetAgentSlotContributions` `ContributionsJSON` (slot-keyed object or array)
 * into a flat `InboxSlotContributionModel[]`. Preserves `[]` when zero extensions are active.
 */
export function ParseSlotContributionsJSON(
  json: string | undefined | null,
  scopedThreadID?: string | null,
): InboxSlotContributionModel[] {
  if (!json || !json.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];

  const validSlots: ReadonlyArray<InboxUISlotName> = [
    'TopBannerSlot',
    'InlineThreadSlot',
    'RightRailSlot',
  ];
  const out: InboxSlotContributionModel[] = [];

  const pushItem = (item: ServerSlotContributionItem, fallbackSlot?: InboxUISlotName): void => {
    const slot = item.Slot ?? fallbackSlot;
    if (!slot || !validSlots.includes(slot)) return;
    if (!item.Title || !item.ExtensionDriverClass) return;
    const payloadActionLabel =
      typeof item.Payload?.['ActionLabel'] === 'string' ? item.Payload['ActionLabel'] : undefined;
    const payloadDraftText =
      typeof item.Payload?.['ActionDraftText'] === 'string'
        ? item.Payload['ActionDraftText']
        : undefined;
    const resolvedThreadID = item.ThreadID !== undefined ? item.ThreadID : scopedThreadID;
    out.push({
      ExtensionDriverClass: item.ExtensionDriverClass,
      Slot: slot,
      Title: item.Title,
      ...(resolvedThreadID !== undefined ? { ThreadID: resolvedThreadID } : {}),
      Summary: item.Summary,
      Severity: item.Severity,
      ActionLabel: item.ActionLabel ?? payloadActionLabel,
      ActionDraftText: item.ActionDraftText ?? payloadDraftText,
      Metrics: Array.isArray(item.Metrics) ? item.Metrics : undefined,
      Payload: item.Payload,
    });
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        pushItem(item as ServerSlotContributionItem);
      }
    }
    return out;
  }

  const slotMap = parsed as Record<string, unknown>;
  for (const slotName of validSlots) {
    const bucket = slotMap[slotName];
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      if (item && typeof item === 'object') {
        pushItem(item as ServerSlotContributionItem, slotName);
      }
    }
  }
  return out;
}

/**
 * Convert a server `MJ: Inbox Rules` row into a UI {@link InboxRuleModel},
 * preserving `RawConditionsJSON` and `RawActionsJSON` so unrepresented keys survive edits/toggles.
 */
export function ServerRuleRowToModel(row: InboxRuleRow): InboxRuleModel {
  const cond = safeParseRecord<ServerInboxRuleConditions>(row.ConditionsJSON, {});
  const act = safeParseRecord<ServerInboxRuleActions>(row.ActionsJSON, {});

  const { field, value } = extractPrimaryCondition(cond);
  const { actionType, actionValue } = extractPrimaryAction(act);

  return {
    ID: row.ID,
    Name: row.Name || 'Untitled Rule',
    Scope: row.Scope,
    Priority: typeof row.Priority === 'number' && Number.isFinite(row.Priority) ? row.Priority : 100,
    ConditionField: field,
    ConditionValue: value,
    ActionType: actionType,
    ActionValue: actionValue,
    IsActive: Boolean(row.IsActive),
    RawConditionsJSON: row.ConditionsJSON,
    RawActionsJSON: row.ActionsJSON,
  };
}

/**
 * Convert a UI {@link InboxRuleModel} into server-compliant `ConditionsJSON` & `ActionsJSON`
 * matching `InboxRuleConditions` / `InboxRuleActions` in `deterministic-rule-engine.ts`.
 * Preserves unrepresented keys when `RawConditionsJSON` / `RawActionsJSON` are present.
 */
export function RuleModelToServerJson(rule: InboxRuleModel): {
  ConditionsJSON: string;
  ActionsJSON: string;
} {
  const existingCond = rule.RawConditionsJSON
    ? safeParseRecord<ServerInboxRuleConditions>(rule.RawConditionsJSON, {})
    : null;
  const existingAct = rule.RawActionsJSON
    ? safeParseRecord<ServerInboxRuleActions>(rule.RawActionsJSON, {})
    : null;

  let conditionsJson: string;
  if (existingCond && Object.keys(existingCond).length > 0) {
    const orig = extractPrimaryCondition(existingCond);
    if (orig.field === rule.ConditionField && orig.value === rule.ConditionValue) {
      conditionsJson = rule.RawConditionsJSON!;
    } else {
      const merged: ServerInboxRuleConditions = { ...existingCond };
      delete merged[orig.field];
      applyConditionField(merged, rule.ConditionField, rule.ConditionValue);
      conditionsJson = JSON.stringify(merged);
    }
  } else {
    const built: ServerInboxRuleConditions = {};
    applyConditionField(built, rule.ConditionField, rule.ConditionValue);
    conditionsJson = JSON.stringify(built);
  }

  let actionsJson: string;
  if (existingAct && Object.keys(existingAct).length > 0) {
    const orig = extractPrimaryAction(existingAct);
    if (orig.actionType === rule.ActionType && orig.actionValue === rule.ActionValue) {
      actionsJson = rule.RawActionsJSON!;
    } else {
      const merged: ServerInboxRuleActions = { ...existingAct };
      delete merged[orig.actionType];
      applyActionField(merged, rule.ActionType, rule.ActionValue);
      actionsJson = JSON.stringify(merged);
    }
  } else {
    const built: ServerInboxRuleActions = {};
    applyActionField(built, rule.ActionType, rule.ActionValue);
    actionsJson = JSON.stringify(built);
  }

  return { ConditionsJSON: conditionsJson, ActionsJSON: actionsJson };
}

function extractPrimaryCondition(cond: ServerInboxRuleConditions): {
  field: InboxRuleConditionField;
  value: string;
} {
  if (typeof cond.SenderDomain === 'string' && cond.SenderDomain.length > 0) {
    return { field: 'SenderDomain', value: cond.SenderDomain };
  }
  if (typeof cond.SenderAddressContains === 'string' && cond.SenderAddressContains.length > 0) {
    return { field: 'SenderAddressContains', value: cond.SenderAddressContains };
  }
  if (typeof cond.SubjectContains === 'string' && cond.SubjectContains.length > 0) {
    return { field: 'SubjectContains', value: cond.SubjectContains };
  }
  if (typeof cond.ChannelKind === 'string' && cond.ChannelKind.length > 0) {
    return { field: 'ChannelKind', value: cond.ChannelKind };
  }
  if (typeof cond.IsExternalAudience === 'boolean') {
    return { field: 'IsExternalAudience', value: String(cond.IsExternalAudience) };
  }
  if (cond.Direction === 'Inbound' || cond.Direction === 'Outbound') {
    return { field: 'Direction', value: cond.Direction };
  }
  return { field: 'SubjectContains', value: '' };
}

function extractPrimaryAction(act: ServerInboxRuleActions): {
  actionType: InboxRuleActionType;
  actionValue: string;
} {
  if (Array.isArray(act.AddTags) && act.AddTags.length > 0) {
    return { actionType: 'AddTags', actionValue: act.AddTags.join(', ') };
  }
  if (act.Archive === true) {
    return { actionType: 'Archive', actionValue: 'true' };
  }
  if (act.MarkRead === true) {
    return { actionType: 'MarkRead', actionValue: 'true' };
  }
  if (typeof act.MarkNeedsReply === 'boolean') {
    return { actionType: 'MarkNeedsReply', actionValue: String(act.MarkNeedsReply) };
  }
  if (typeof act.SnoozeMinutes === 'number' && act.SnoozeMinutes > 0) {
    return { actionType: 'SnoozeMinutes', actionValue: String(act.SnoozeMinutes) };
  }
  if (typeof act.CategoryName === 'string' && act.CategoryName.length > 0) {
    return { actionType: 'CategoryName', actionValue: act.CategoryName };
  }
  if (act.Priority) {
    return { actionType: 'Priority', actionValue: act.Priority };
  }
  if (act.Collapse === true) {
    return { actionType: 'Collapse', actionValue: 'true' };
  }
  if (typeof act.LinkToProjectID === 'string' && act.LinkToProjectID.length > 0) {
    return { actionType: 'LinkToProjectID', actionValue: act.LinkToProjectID };
  }
  return { actionType: 'AddTags', actionValue: '' };
}

function applyConditionField(
  target: ServerInboxRuleConditions,
  field: InboxRuleConditionField,
  rawValue: string,
): void {
  const trimmed = rawValue.trim();
  switch (field) {
    case 'SenderDomain':
      target.SenderDomain = trimmed.replace(/^@/, '');
      break;
    case 'SenderAddressContains':
      target.SenderAddressContains = trimmed;
      break;
    case 'SubjectContains':
      target.SubjectContains = trimmed;
      break;
    case 'ChannelKind':
      target.ChannelKind = trimmed;
      break;
    case 'IsExternalAudience':
      target.IsExternalAudience = trimmed.toLowerCase() !== 'false';
      break;
    case 'Direction':
      target.Direction = trimmed.toLowerCase() === 'outbound' ? 'Outbound' : 'Inbound';
      break;
  }
}

function applyActionField(
  target: ServerInboxRuleActions,
  actionType: InboxRuleActionType,
  rawValue: string,
): void {
  const trimmed = rawValue.trim();
  switch (actionType) {
    case 'AddTags':
      target.AddTags = trimmed
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      break;
    case 'Archive':
      target.Archive = true;
      break;
    case 'MarkRead':
      target.MarkRead = true;
      break;
    case 'MarkNeedsReply':
      target.MarkNeedsReply = trimmed.toLowerCase() !== 'false';
      break;
    case 'SnoozeMinutes': {
      const mins = Number(trimmed);
      target.SnoozeMinutes = Number.isFinite(mins) && mins > 0 ? Math.round(mins) : 60;
      break;
    }
    case 'CategoryName':
      target.CategoryName = trimmed;
      break;
    case 'Priority': {
      const norm = trimmed.toLowerCase();
      target.Priority =
        norm === 'urgent'
          ? 'Urgent'
          : norm === 'high'
            ? 'High'
            : norm === 'low'
              ? 'Low'
              : 'Normal';
      break;
    }
    case 'LinkToProjectID':
      if (trimmed) {
        target.LinkToProjectID = trimmed;
      }
      break;
    case 'Collapse':
      target.Collapse = true;
      break;
  }
}

function safeParseArray<T>(json: string | undefined | null): T[] {
  if (!json || !json.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item !== null && item !== undefined) as T[];
  } catch {
    return [];
  }
}

function safeParseParticipantArrayStrict(
  json: string | undefined | null,
): { Valid: boolean; Participants: InboxParticipantModel[] } {
  if (!json || !json.trim()) {
    return { Valid: false, Participants: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { Valid: false, Participants: [] };
  }
  if (!Array.isArray(parsed)) {
    return { Valid: false, Participants: [] };
  }
  const participants: InboxParticipantModel[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { Valid: false, Participants: [] };
    }
    const rec = item as Record<string, unknown>;
    // R5-M5: Enforce strict field types and delivery-only roles ('To' | 'CC' | 'BCC') so
    // malformed addresses, string booleans ("false"), or 'From'/unknown roles fail closed!
    if (rec['Address'] !== undefined && typeof rec['Address'] !== 'string') {
      return { Valid: false, Participants: [] };
    }
    if (rec['Name'] !== undefined && typeof rec['Name'] !== 'string') {
      return { Valid: false, Participants: [] };
    }
    if (
      rec['ExternalUserID'] !== undefined &&
      rec['ExternalUserID'] !== null &&
      typeof rec['ExternalUserID'] !== 'string'
    ) {
      return { Valid: false, Participants: [] };
    }
    if (rec['IsExternal'] !== undefined && typeof rec['IsExternal'] !== 'boolean') {
      return { Valid: false, Participants: [] };
    }
    if (rec['IsSelf'] !== undefined && typeof rec['IsSelf'] !== 'boolean') {
      return { Valid: false, Participants: [] };
    }
    const roleRaw = rec['Role'];
    if (roleRaw !== undefined && roleRaw !== 'To' && roleRaw !== 'CC' && roleRaw !== 'BCC') {
      return { Valid: false, Participants: [] };
    }
    const addr = typeof rec['Address'] === 'string' ? rec['Address'].trim() : '';
    const extId = typeof rec['ExternalUserID'] === 'string' ? rec['ExternalUserID'].trim() : '';
    const name = typeof rec['Name'] === 'string' ? rec['Name'].trim() : '';
    if (!addr && !extId && !name) {
      return { Valid: false, Participants: [] };
    }
    const role: InboxParticipantModel['Role'] =
      roleRaw === 'To' || roleRaw === 'CC' || roleRaw === 'BCC' ? roleRaw : undefined;
    participants.push({
      Name: name || addr || extId,
      Address: addr,
      ...(role ? { Role: role } : {}),
      ...(extId ? { ExternalUserID: extId } : {}),
      IsExternal: rec['IsExternal'] === true,
      ...(rec['IsSelf'] !== undefined ? { IsSelf: rec['IsSelf'] === true } : {}),
    });
  }
  return { Valid: true, Participants: participants };
}

function safeParseRecord<T extends object | null>(json: string | undefined | null, fallback: T): T {
  if (!json || !json.trim()) return fallback;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function toIsoString(val: WireDate, fallback = ''): string {
  if (!val) return fallback;
  if (val instanceof Date) return val.toISOString();
  return typeof val === 'string' ? val : fallback;
}

function isExternalAddress(address: string, internalDomains: ReadonlyArray<string>): boolean {
  const lower = address.trim().toLowerCase();
  const atIdx = lower.lastIndexOf('@');
  if (atIdx < 0) return false;
  if (internalDomains.length === 0) return false;
  const domain = lower.slice(atIdx + 1);
  return !internalDomains.some((d) => d.trim().toLowerCase() === domain);
}

/** Build a URL-segment key string supporting both single-column and composite primary keys. */
function buildRowKeyString(
  pkNames: ReadonlyArray<string>,
  row: Record<string, string | null>,
): string | null {
  if (pkNames.length === 0) return null;
  if (pkNames.length === 1) {
    const val = row[pkNames[0]!];
    return val ? String(val) : null;
  }
  const parts: string[] = [];
  for (const name of pkNames) {
    const val = row[name];
    if (!val) return null;
    parts.push(`${name}|${val}`);
  }
  return parts.join('||');
}

/** Lightweight client proxy for `Inbox.GetAttachmentContent` server operation. */
class InboxGetAttachmentContentClientOperation extends BaseRemotableOperation<
  { MessageID: string; AttachmentID: string; Variant?: 'full' | 'thumbnail' },
  {
    Success: boolean;
    Name?: string;
    ContentType?: string;
    Base64Content?: string;
    SizeBytes?: number;
    ExternalUrl?: string;
    FallbackReason?: string;
    PreviewConvertedFrom?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.GetAttachmentContent';
}

/** Lightweight client proxy for `Inbox.GetViewCounts` server operation. */
class InboxGetViewCountsClientOperation extends BaseRemotableOperation<
  {
    AccountID?: string;
    ChannelTypeID?: string;
    IncludeInactiveAccounts?: boolean;
    IncludeAccountUnreadCounts?: boolean;
  },
  { Success: boolean; ViewCountsJSON: string; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.GetViewCounts';
}

/** Lightweight client proxy for `Inbox.ListDeletedItems` server operation. */
class InboxListDeletedItemsClientOperation extends BaseRemotableOperation<
  {
    AccountID?: string;
    ChannelTypeID?: string;
    StartRow?: number;
    Limit?: number;
    IncludeViewCounts?: boolean;
    IncludeAccountUnreadCounts?: boolean;
    SyncFromProvider?: boolean;
  },
  {
    ThreadsJSON: string;
    ThreadSummariesJSON: string;
    TotalCount: number;
    ViewCountsJSON?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ListDeletedItems';
}

/** Lightweight client proxy for `Inbox.DeleteThread` server operation. */
class InboxDeleteThreadClientOperation extends BaseRemotableOperation<
  { ThreadID: string },
  { Success: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.DeleteThread';
}

/** Lightweight client proxy for `Inbox.RestoreThread` server operation. */
class InboxRestoreThreadClientOperation extends BaseRemotableOperation<
  { ThreadID: string },
  { Success: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.RestoreThread';
}

/** Lightweight client proxy for `Inbox.PermanentDeleteThread` server operation. */
class InboxPermanentDeleteThreadClientOperation extends BaseRemotableOperation<
  { ThreadID: string },
  { Success: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.PermanentDeleteThread';
}

/** Lightweight client proxy for `Inbox.EmptyTrash` server operation. */
class InboxEmptyTrashClientOperation extends BaseRemotableOperation<
  { AccountID?: string; ChannelTypeID?: string },
  {
    Success: boolean;
    DeletedCount: number;
    ProviderDeletedCount: number;
    EmptiedAccountsJSON: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.EmptyTrash';
}

/** Lightweight client proxy for `Inbox.SearchRecipients` provider-scoped smart autocomplete. */
class InboxSearchRecipientsClientOperation extends BaseRemotableOperation<
  { AccountID: string; Query: string; Limit?: number },
  { Success: boolean; CandidatesJSON: string; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.SearchRecipients';
}

/** Client-side short-lived cache TTL for provider-scoped recipient autocomplete responses. */
const CLIENT_RECIPIENT_SEARCH_CACHE_TTL_MS = 60_000; // matches server 60s TTL for instant keystroke hits

/** Maximum entries cached client-side for recipient autocomplete queries. */
const CLIENT_RECIPIENT_SEARCH_CACHE_MAX_ENTRIES = 120; // bounds browser memory across accounts and queries

const clientRecipientSearchCache = new MJLruCache<string, InboxRecipientCandidate[]>({
  maxSize: CLIENT_RECIPIENT_SEARCH_CACHE_MAX_ENTRIES,
  ttlMs: CLIENT_RECIPIENT_SEARCH_CACHE_TTL_MS,
});

function escapeAdapterLikePattern(raw: string): string {
  const escapedWildcards = raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[');
  return EscapeSQLString(escapedWildcards);
}

/** Lightweight client proxy for `Inbox.ListAccountFolders` server operation. */
class InboxListAccountFoldersClientOperation extends BaseRemotableOperation<
  { AccountID: string },
  { Success: boolean; FoldersJSON: string; IncludedFoldersJSON: string; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.ListAccountFolders';
}

/** Lightweight client proxy for `Inbox.ListDiscoverableChannels` server operation. */
class InboxListDiscoverableChannelsClientOperation extends BaseRemotableOperation<
  { AccountID: string },
  {
    Success: boolean;
    AccountID: string;
    ChannelsJSON: string;
    SubscriptionJSON: string;
    AdminConsentRequired?: boolean;
    MissingScopesJSON?: string;
    WarningMessage?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ListDiscoverableChannels';
}

/** Lightweight client proxy for `Inbox.UpdateChannelSubscription` server operation. */
class InboxUpdateChannelSubscriptionClientOperation extends BaseRemotableOperation<
  { AccountID: string; SubscriptionJSON: string; ResetCursor?: boolean },
  { Success: boolean; AccountID: string; SubscriptionJSON?: string; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.UpdateChannelSubscription';
}

/** Lightweight client proxy for `Inbox.UpdateAccountSyncPolicy` server operation. */
class InboxUpdateAccountSyncPolicyClientOperation extends BaseRemotableOperation<
  {
    AccountID: string;
    IncludedFolders?: string[];
    IsActive?: boolean;
    ResetCursor?: boolean;
    SyncTagsToSource?: boolean;
    WriteCorrelationIdToSource?: boolean;
    SyncLookbackDays?: number;
    BackgroundSyncIntervalMinutes?: number | null;
  },
  {
    Success: boolean;
    AccountID: string;
    IsActive?: boolean;
    IncludedFoldersJSON?: string;
    SyncTagsToSource?: boolean;
    WriteCorrelationIdToSource?: boolean;
    SyncLookbackDays?: number;
    MaxSyncLookbackDays?: number;
    BackgroundSyncIntervalMinutes?: number | null;
    BackgroundSyncMinIntervalMinutes?: number;
    BackgroundSyncDefaultIntervalMinutes?: number;
    BackgroundSyncAllowUserOverride?: boolean;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.UpdateAccountSyncPolicy';
}

/** Lightweight client proxy for `Inbox.SetThreadTags` server operation. */
class InboxSetThreadTagsClientOperation extends BaseRemotableOperation<
  { ThreadID: string; Tags: string[]; Mode: 'add' | 'remove' | 'replace' },
  {
    Success: boolean;
    ThreadID: string;
    TagsJSON?: string;
    PropagatedToSource?: boolean;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.SetThreadTags';
}

/** Lightweight client proxy for `Inbox.TriageThread` server operation. */
class InboxGetFrontDoorContextClientOperation extends BaseRemotableOperation<
  { ThreadID: string },
  {
    Found: boolean;
    FrontDoorContextJSON?: string;
    ErrorCode?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.GetFrontDoorContext';
  protected override async InternalExecute(): Promise<{ Found: boolean }> {
    throw new Error('Inbox.GetFrontDoorContext executes on the MJ server.');
  }
}

class InboxConfirmSenderCandidateClientOperation extends BaseRemotableOperation<
  InboxConfirmSenderCandidateRequest,
  {
    Success: boolean;
    LinkID?: string;
    FrontDoorContextJSON?: string;
    ErrorCode?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ConfirmSenderCandidate';
  protected override async InternalExecute(): Promise<{ Success: boolean }> {
    throw new Error('Inbox.ConfirmSenderCandidate executes on the MJ server.');
  }
}

class InboxListUserViewsClientOperation extends BaseRemotableOperation<
  { IncludeCustom?: boolean },
  { ViewsJSON: string }
> {
  public readonly OperationKey = 'Inbox.ListUserViews';
  protected override async InternalExecute(): Promise<{ ViewsJSON: string }> {
    throw new Error('Inbox.ListUserViews executes on the MJ server.');
  }
}

class InboxListThreadsByUserViewClientOperation extends BaseRemotableOperation<
  {
    UserViewID: string;
    AccountID?: string;
    ChannelTypeID?: string;
    TagName?: string;
    Query?: string;
    StartRow?: number;
    Limit?: number;
  },
  { ThreadsJSON: string; ThreadSummariesJSON?: string; TotalCount: number }
> {
  public readonly OperationKey = 'Inbox.ListThreadsByUserView';
  protected override async InternalExecute(): Promise<{ ThreadsJSON: string; TotalCount: number }> {
    throw new Error('Inbox.ListThreadsByUserView executes on the MJ server.');
  }
}

class InboxSaveUserViewClientOperation extends BaseRemotableOperation<
  {
    ID?: string;
    Name: string;
    Description?: string;
    FilterSpecJSON?: string;
    SmartFilterEnabled?: boolean;
    SmartFilterPrompt?: string;
    SortStateJSON?: string;
    ReplaceUnstructuredFilter?: boolean;
  },
  { Success: boolean; ViewJSON?: string; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.SaveUserView';
  protected override async InternalExecute(): Promise<{ Success: boolean }> {
    throw new Error('Inbox.SaveUserView executes on the MJ server.');
  }
}

class InboxDeleteUserViewClientOperation extends BaseRemotableOperation<
  { UserViewID: string },
  { Success: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.DeleteUserView';
  protected override async InternalExecute(): Promise<{ Success: boolean }> {
    throw new Error('Inbox.DeleteUserView executes on the MJ server.');
  }
}

class InboxNotifySpaceGrantRevokedClientOperation extends BaseRemotableOperation<
  {
    AccountID?: string;
    ThreadID?: string;
    MessageID?: string;
    SourceEntityID?: string;
    SourceRecordID?: string;
    Reason?: string;
  },
  {
    Success: boolean;
    CachesInvalidated: boolean;
    VectorsDeleted: boolean;
    RetractedPersonalGraphEdges: number;
    ExtensionsNotified: number;
  }
> {
  public readonly OperationKey = 'Inbox.NotifySpaceGrantRevoked';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    CachesInvalidated: boolean;
    VectorsDeleted: boolean;
    RetractedPersonalGraphEdges: number;
    ExtensionsNotified: number;
  }> {
    throw new Error('Inbox.NotifySpaceGrantRevoked executes on the MJ server.');
  }
}

class InboxTriageThreadClientOperation extends BaseRemotableOperation<
  { ThreadID: string },
  {
    Success: boolean;
    ThreadID: string;
    Priority?: 'Urgent' | 'High' | 'Normal' | 'Low' | null;
    CategoryID?: string | null;
    CategoryName?: string | null;
    Summary?: string | null;
    NeedsReply?: boolean;
    SuggestedTagsJSON?: string;
    ProvenanceJSON?: string;
    PromptRunID?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.TriageThread';
}

class InboxSimulateTriagePlanClientOperation extends BaseRemotableOperation<
  {
    ProposedRulesJSON?: string;
    ProposedSteeringText?: string | null;
    SampleSize?: number;
    IncludeAITriage?: boolean;
    AccountID?: string | null;
  },
  {
    Success: boolean;
    EvaluatedThreadCount: number;
    ChangedThreadCount: number;
    ThreadsJSON: string;
    WarningsJSON: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.SimulateTriagePlan';
}

class InboxApplyTriagePlanClientOperation extends BaseRemotableOperation<
  {
    ProposedRulesJSON?: string;
    ProposedSteeringText?: string | null;
    Summary?: string | null;
  },
  {
    Success: boolean;
    PlanRevisionID?: string | null;
    CreatedRuleIDsJSON: string;
    UpdatedRuleIDsJSON: string;
    UpdatedSteering: boolean;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ApplyTriagePlan';
}

class InboxRollbackTriagePlanClientOperation extends BaseRemotableOperation<
  { RevisionID?: string | null },
  {
    Success: boolean;
    RolledBackRevisionID?: string | null;
    RestoredRuleIDsJSON?: string;
    DeactivatedRuleIDsJSON?: string;
    RestoredSteering: boolean;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.RollbackTriagePlan';
}

class InboxExplainThreadTriageClientOperation extends BaseRemotableOperation<
  { ThreadID: string },
  {
    Success: boolean;
    Found: boolean;
    ThreadID: string;
    ProvenanceJSON?: string | null;
    LockedByTierJSON: string;
    AvailableProviderActionsJSON: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ExplainThreadTriage';
}

class InboxExecuteProviderActionClientOperation extends BaseRemotableOperation<
  {
    ThreadID: string;
    MessageID?: string | null;
    ActionKey?: string | null;
    SemanticAlias?: string | null;
    ParamsJSON?: string | null;
    ConfirmedByHuman?: boolean;
  },
  {
    Success: boolean;
    ThreadID: string;
    ActionKey?: string | null;
    PropagatedToSource: boolean;
    RequiresConfirmation?: boolean;
    UndoTokenJSON?: string | null;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ExecuteProviderAction';
}

class InboxToggleMessageReactionClientOperation extends BaseRemotableOperation<
  { MessageID: string; ReactionType: string; Action: 'add' | 'remove' },
  {
    Success: boolean;
    MessageID: string;
    ReactionsJSON?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ToggleMessageReaction';
}

class InboxRespondToMeetingInviteClientOperation extends BaseRemotableOperation<
  { MessageID: string; Response: InboxMeetingRsvpAction; Comment?: string },
  {
    Success: boolean;
    MessageID: string;
    MeetingInviteJSON?: string;
    PropagatedToSource?: boolean;
    Warning?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.RespondToMeetingInvite';
}

class InboxGetParticipantAvatarClientOperation extends BaseRemotableOperation<
  { AccountID: string; UserIdentifier: string },
  {
    Success: boolean;
    DataUrl: string | null;
    Cached?: boolean;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.GetParticipantAvatar';
}

class InboxGetPersonProfileClientOperation extends BaseRemotableOperation<
  {
    Email?: string | null;
    DisplayName?: string | null;
    ExternalUserID?: string | null;
    AccountID?: string | null;
    ProviderType?: string | null;
    BypassCache?: boolean;
  },
  {
    Success: boolean;
    ProfileJSON?: string;
    Cached?: boolean;
    Cacheable?: boolean;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.GetPersonProfile';
}

class InboxListMessageActionsClientOperation extends BaseRemotableOperation<
  { ThreadID: string; MessageID?: string | null },
  {
    Success: boolean;
    ThreadID: string;
    OffersJSON: string;
    ErrorCode?: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ListMessageActions';
}

class InboxExecuteMessageActionClientOperation extends BaseRemotableOperation<
  {
    ActionKey: string;
    OfferID: string;
    ThreadID: string;
    MessageID?: string | null;
    InputsJSON?: string | null;
  },
  {
    Success: boolean;
    ActionKey: string;
    OfferID: string;
    Message?: string;
    ErrorCode?: string;
    ErrorMessage?: string;
    RefreshConnectedRecords: boolean;
    CreatedLinksJSON: string;
    CreatedRecordEntityName?: string;
    CreatedRecordID?: string;
  }
> {
  public readonly OperationKey = 'Inbox.ExecuteMessageAction';
}

/**
 * Typed client adapter routing all Unified Inbox v3 operations through `IMetadataProvider` (RO-3).
 * Never touches global `Metadata.Provider` or Angular Router.
 */
/**
 * Canonical browser-side thread scrubbing helper shared across denied hydration, background
 * hydration failures, and revocation invalidation (R2-H10). Clears all potentially restricted
 * prose, triage metadata, messages, preview snapshots, and Front Door context.
 */
export function ScrubRevokedThreadState(
  thread: InboxThreadModel,
  hydrationError?: string | null,
): InboxThreadModel {
  return {
    ...thread,
    Subject: '',
    Snippet: '',
    ChannelIconUrl: null,
    ThreadAvatarUrl: null,
    SenderExternalUserID: null,
    LastMessageDirection: null,
    LastMessageSenderName: null,
    LastMessageSenderAddress: null,
    LastMessageIsCurrentUser: null,
    TriageSummary: null,
    TriageProvenance: null,
    TriageCategoryName: null,
    TriagePriority: null,
    TriagePromptRunID: null,
    AudienceHash: null,
    MeetingInvite: null,
    AudienceRecipients: null,
    FrontDoorContext: null,
    Messages: [],
    EntityLinks: thread.EntityLinks?.map((l) => ({ ...l, Preview: undefined })) ?? [],
    RecordLinks: thread.RecordLinks?.map((l) => ({ ...l, Preview: undefined })) ?? [],
    IsHydrated: false,
    ...(hydrationError !== undefined ? { HydrationError: hydrationError } : {}),
  };
}


/** Lightweight client proxy for `Calendar.ListSources` server operation. */
class CalendarListSourcesClientOperation extends BaseRemotableOperation<
  { Refresh?: boolean },
  { Success: boolean; Sources: CalendarSourceSummary[]; AllowProviderWriteback: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.ListSources';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Sources: CalendarSourceSummary[];
    AllowProviderWriteback: boolean;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.ListSources executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.ListEvents` server operation. */
class CalendarListEventsClientOperation extends BaseRemotableOperation<
  { WindowStartIso: string; WindowEndIso: string; SourceIDs?: string[]; IncludeCancelled?: boolean; TimeZone?: string },
  {
    Success: boolean;
    Events: CalendarEventModel[];
    Sources: CalendarSourceSummary[];
    IncompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Calendar.ListEvents';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Events: CalendarEventModel[];
    Sources: CalendarSourceSummary[];
    IncompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.ListEvents executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.GetEventDossier` server operation. */
class CalendarGetEventDossierClientOperation extends BaseRemotableOperation<
  { AccountID: string; CalendarID: string; ExternalEventID: string; TimeZone?: string },
  { Success: boolean; Dossier?: CalendarEventDossierModel; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.GetEventDossier';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Dossier?: CalendarEventDossierModel;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.GetEventDossier executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.GetFreeBusy` server operation. */
class CalendarGetFreeBusyClientOperation extends BaseRemotableOperation<
  { WindowStartIso: string; WindowEndIso: string; SourceIDs?: string[]; TimeZone?: string },
  {
    Success: boolean;
    Intervals: CalendarFreeBusyInterval[];
    IsComplete: boolean;
    UncheckedSources: string[];
    CheckedAtIso: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Calendar.GetFreeBusy';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Intervals: CalendarFreeBusyInterval[];
    IsComplete: boolean;
    UncheckedSources: string[];
    CheckedAtIso: string;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.GetFreeBusy executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.SuggestTimes` server operation. */
class CalendarSuggestTimesClientOperation extends BaseRemotableOperation<
  {
    WindowStartIso: string;
    WindowEndIso: string;
    SourceIDs?: string[];
    DurationMinutes?: number;
    BufferMinutes?: number;
    MaxSlots?: number;
    TimeZone?: string;
  },
  {
    Success: boolean;
    Slots: CalendarSuggestedTimeSlot[];
    IsComplete: boolean;
    UncheckedSources: string[];
    CheckedAtIso: string;
    ErrorMessage?: string;
  }
> {
  public readonly OperationKey = 'Calendar.SuggestTimes';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Slots: CalendarSuggestedTimeSlot[];
    IsComplete: boolean;
    UncheckedSources: string[];
    CheckedAtIso: string;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.SuggestTimes executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.CreateEvent` server operation. */
class CalendarCreateEventClientOperation extends BaseRemotableOperation<
  CalendarEventDraftInput,
  { Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.CreateEvent';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Event?: CalendarEventModel;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.CreateEvent executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.UpdateEvent` server operation. */
class CalendarUpdateEventClientOperation extends BaseRemotableOperation<
  CalendarEventDraftInput,
  { Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.UpdateEvent';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Event?: CalendarEventModel;
    ErrorMessage?: string;
  }> {
    throw new Error('Calendar.UpdateEvent executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.CancelEvent` server operation. */
class CalendarCancelEventClientOperation extends BaseRemotableOperation<
  { AccountID: string; CalendarID: string; ExternalEventID: string; Comment?: string },
  { Success: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.CancelEvent';
  protected override async InternalExecute(): Promise<{ Success: boolean; ErrorMessage?: string }> {
    throw new Error('Calendar.CancelEvent executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.RespondToEvent` server operation. */
class CalendarRespondToEventClientOperation extends BaseRemotableOperation<
  { AccountID: string; CalendarID: string; ExternalEventID: string; Response: 'Accept' | 'TentativelyAccept' | 'Decline'; Comment?: string },
  { Success: boolean; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.RespondToEvent';
  protected override async InternalExecute(): Promise<{ Success: boolean; ErrorMessage?: string }> {
    throw new Error('Calendar.RespondToEvent executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Calendar.AttachEventToRecord` server operation. */
class CalendarAttachEventToRecordClientOperation extends BaseRemotableOperation<
  {
    AccountID: string;
    CalendarID: string;
    ExternalEventID: string;
    ExternalSeriesID?: string | null;
    ICalUID?: string | null;
    EntityName: string;
    RecordID: string;
  },
  { Success: boolean; LinkID?: string; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Calendar.AttachEventToRecord';
  protected override async InternalExecute(): Promise<{ Success: boolean; LinkID?: string; ErrorMessage?: string }> {
    throw new Error('Calendar.AttachEventToRecord executes on the MJ server.');
  }
}

/** Lightweight client proxy for `Inbox.CheckInviteConflicts` server operation. */
class InboxCheckInviteConflictsClientOperation extends BaseRemotableOperation<
  { MessageID: string; SourceIDs?: string[]; TimeZone?: string },
  { Success: boolean; Result?: CalendarConflictCheckResult; CheckedSourceCount: number; ErrorMessage?: string }
> {
  public readonly OperationKey = 'Inbox.CheckInviteConflicts';
  protected override async InternalExecute(): Promise<{
    Success: boolean;
    Result?: CalendarConflictCheckResult;
    CheckedSourceCount: number;
    ErrorMessage?: string;
  }> {
    throw new Error('Inbox.CheckInviteConflicts executes on the MJ server.');
  }
}

export class InboxRemoteDataAdapter {
  private readonly avatarCache = new Map<string, string | null>();
  private readonly avatarInFlight = new Map<string, Promise<string | null>>();

  constructor(private readonly provider: IMetadataProvider) {}

  /**
   * Load full initial workspace state (channels, accounts, threads for initial view,
   * rules, governance + user policy ID, sinks, initial targets, recipient candidates, prompts, slots).
   * Explicitly checks `Success` on critical remote operations so failures never masquerade as 0 accounts.
   */
  public async LoadWorkspaceData(options?: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    AccountID?: string | null;
    Limit?: number;
    HasAttachmentsOnly?: boolean;
  }): Promise<InboxWorkspaceData> {
    const view = options?.View ?? 'inbox';
    const listInput: Parameters<InboxListThreadsOperation['Execute']>[0] & {
      HasAttachmentsOnly?: boolean;
      IncludeViewCounts?: boolean;
      IncludeAccountUnreadCounts?: boolean;
    } = {
      ...this.buildListThreadsInput(
        view,
        options?.ChannelTypeID ?? null,
        0,
        options?.Limit,
        Boolean(options?.HasAttachmentsOnly && view !== 'attachments'),
        options?.AccountID ?? null,
      ),
      IncludeViewCounts: true,
      IncludeAccountUnreadCounts: true,
    };

    const [
      channelsRes,
      threadsRes,
      rulesRes,
      govRes,
      slotsRes,
      sinks,
      userPolicyID,
      promptOptions,
    ] = await Promise.all([
      new InboxListChannelsOperation().Execute({ IncludeInactive: true }, { provider: this.provider }),
      new InboxListThreadsOperation().Execute(listInput, { provider: this.provider }),
      new InboxListRulesOperation().Execute({ IncludeInactive: true }, { provider: this.provider }),
      new InboxGetEffectiveGovernancePolicyOperation().Execute({}, { provider: this.provider }),
      new InboxGetAgentSlotContributionsOperation().Execute({}, { provider: this.provider }),
      this.loadPromotionSinks(),
      this.loadExistingUserGovernancePolicyID(),
      this.loadInboxPromptOptions(),
    ]);

    if (!channelsRes.Success || !channelsRes.Output) {
      throw new Error(
        channelsRes.ErrorMessage ?? 'Failed to load Inbox channels and connected accounts.',
      );
    }
    if (!threadsRes.Success || !threadsRes.Output) {
      throw new Error(threadsRes.ErrorMessage ?? 'Failed to load Inbox threads.');
    }
    if (!govRes.Success || !govRes.Output) {
      throw new Error(govRes.ErrorMessage ?? 'Failed to load Inbox governance policy.');
    }
    if (!rulesRes.Success) {
      throw new Error(rulesRes.ErrorMessage ?? 'Failed to load Inbox rules.');
    }

    const rawChannelTypes = safeParseArray<InboxChannelTypeRow>(channelsRes.Output.ChannelTypesJSON);
    const channelTypes = rawChannelTypes
      .map((row) => this.mapChannelType(row))
      .filter((ch) => ch.IsActive);
    const channelById = new UUIDMap<InboxChannelTypeModel>();
    for (const ch of channelTypes) {
      channelById.Set(ch.ID, ch);
    }

    const rawAccounts = safeParseArray<InboxAccountRow>(channelsRes.Output.AccountsJSON);
    const accounts = rawAccounts.map((row) => this.mapAccount(row, channelById));
    const accountById = new UUIDMap<InboxAccountModel>();
    for (const acct of accounts) {
      accountById.Set(acct.ID, acct);
    }

    const summaryByThreadId = this.indexThreadSummaries(threadsRes.Output.ThreadSummariesJSON);
    const rawThreads = safeParseArray<InboxThreadRow>(threadsRes.Output.ThreadsJSON);
    const fallbackNowIso = new Date().toISOString();
    const threads = rawThreads.map((row) =>
      this.mapThreadRow(row, accountById, channelById, summaryByThreadId.Get(row.ID), fallbackNowIso),
    );

    const rawRules = safeParseArray<InboxRuleRow>(rulesRes.Output?.RulesJSON);
    const rules = rawRules.map((row) => ServerRuleRowToModel(row));

    const governance = this.mapGovernance(
      govRes.Output.EffectivePolicyJSON,
      govRes.Output.LockedByTierJSON,
      govRes.Output.AppliedPolicyIDsJSON,
      userPolicyID,
    );

    const slotContributions = slotsRes.Success
      ? ParseSlotContributionsJSON(slotsRes.Output?.ContributionsJSON, null)
      : [];

    const [candidates, promotionTargets, userViews] = await Promise.all([
      this.loadRecipientCandidates(governance.EffectivePolicy.InternalDomains),
      this.loadInitialPromotionTargets(),
      this.LoadUserViews(),
    ]);

    const threadsOutputWithCounts = threadsRes.Output as { ViewCountsJSON?: string };
    const parsedViewCounts = this.parseViewCountsJson(threadsOutputWithCounts.ViewCountsJSON);

    return {
      ChannelTypes: channelTypes,
      Accounts: accounts,
      Threads: threads,
      TotalThreadCount: threadsRes.Output.TotalCount ?? threads.length,
      ...(parsedViewCounts ? { ViewCounts: parsedViewCounts } : {}),
      Rules: rules,
      Governance: governance,
      PromotionSinks: sinks,
      PromotionTargets: promotionTargets,
      RecipientCandidates: candidates,
      TriagePromptOptions: promptOptions.Triage,
      DraftPromptOptions: promptOptions.Draft,
      UserViews: userViews,
      SlotContributions: slotContributions,
      SlotContributionsThreadID: null,
      LoadError: null,
    };
  }

  /** Fetch authoritative independent per-view counts scoped to the optional channel filter. */
  public async GetViewCounts(
    channelTypeID: string | null = null,
  ): Promise<InboxWorkspaceViewCounts | null> {
    try {
      const res = await new InboxGetViewCountsClientOperation().Execute(
        {
          ChannelTypeID: channelTypeID ?? undefined,
          IncludeAccountUnreadCounts: true,
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output || res.Output.Success === false) {
        return null;
      }
      return this.parseViewCountsJson(res.Output.ViewCountsJSON);
    } catch {
      return null;
    }
  }

  private parseViewCountsJson(raw: string | null | undefined): InboxWorkspaceViewCounts | null {
    if (!raw || !raw.trim()) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<InboxWorkspaceViewCounts>;
      if (!parsed || typeof parsed !== 'object') return null;
      let accountUnreadCounts: Record<string, number> | undefined;
      if (parsed.AccountUnreadCounts && typeof parsed.AccountUnreadCounts === 'object') {
        const normalized: Record<string, number> = {};
        for (const [acctKey, count] of Object.entries(parsed.AccountUnreadCounts)) {
          const cleanKey = acctKey.trim().toLowerCase();
          if (cleanKey && typeof count === 'number' && Number.isFinite(count)) {
            normalized[cleanKey] = Math.max(0, Math.floor(count));
          }
        }
        accountUnreadCounts = normalized;
      }
      return {
        Inbox: typeof parsed.Inbox === 'number' && Number.isFinite(parsed.Inbox) ? Math.max(0, parsed.Inbox) : 0,
        ...(typeof parsed.InboxUnread === 'number' && Number.isFinite(parsed.InboxUnread)
          ? { InboxUnread: Math.max(0, parsed.InboxUnread) }
          : {}),
        NeedsReply: typeof parsed.NeedsReply === 'number' && Number.isFinite(parsed.NeedsReply) ? Math.max(0, parsed.NeedsReply) : 0,
        Starred: typeof parsed.Starred === 'number' && Number.isFinite(parsed.Starred) ? Math.max(0, parsed.Starred) : 0,
        Snoozed: typeof parsed.Snoozed === 'number' && Number.isFinite(parsed.Snoozed) ? Math.max(0, parsed.Snoozed) : 0,
        Archive: typeof parsed.Archive === 'number' && Number.isFinite(parsed.Archive) ? Math.max(0, parsed.Archive) : 0,
        Sent: typeof parsed.Sent === 'number' && Number.isFinite(parsed.Sent) ? Math.max(0, parsed.Sent) : 0,
        Attachments:
          typeof parsed.Attachments === 'number' && Number.isFinite(parsed.Attachments)
            ? Math.max(0, parsed.Attachments)
            : 0,
        ...(typeof parsed.Trash === 'number' && Number.isFinite(parsed.Trash)
          ? { Trash: Math.max(0, parsed.Trash) }
          : {}),
        ...(accountUnreadCounts ? { AccountUnreadCounts: accountUnreadCounts } : {}),
      };
    } catch {
      return null;
    }
  }

  /** Fetch a page of threads for a specific view / channel filter via `Inbox.ListThreads` (or `Inbox.ListDeletedItems` for Deleted). */
  public async ListThreadsForView(
    view: InboxViewKey,
    channelTypeID: string | null,
    accounts: ReadonlyArray<InboxAccountModel>,
    channelTypes: ReadonlyArray<InboxChannelTypeModel>,
    startRow = 0,
    limit = DEFAULT_INBOX_PAGE_SIZE,
    includeViewCounts = false,
    hasAttachmentsOnly = false,
    accountID: string | null = null,
  ): Promise<{ Threads: InboxThreadModel[]; TotalCount: number; ViewCounts?: InboxWorkspaceViewCounts | null }> {
    if (view === 'trash') {
      const trashRes = await new InboxListDeletedItemsClientOperation().Execute(
        {
          ChannelTypeID: channelTypeID ?? undefined,
          AccountID: accountID ?? undefined,
          StartRow: startRow > 0 ? startRow : undefined,
          Limit: limit,
          ...(includeViewCounts
            ? { IncludeViewCounts: true, IncludeAccountUnreadCounts: true }
            : {}),
          SyncFromProvider: startRow === 0,
        },
        { provider: this.provider },
      );
      if (trashRes.Success && trashRes.Output) {
        const { accountById, channelById } = this.indexAccountsAndChannels(accounts, channelTypes);
        const summaryByThreadId = this.indexThreadSummaries(trashRes.Output.ThreadSummariesJSON);
        const rawThreads = safeParseArray<InboxThreadRow>(trashRes.Output.ThreadsJSON);
        return {
          Threads: rawThreads.map((row) =>
            this.mapThreadRow(row, accountById, channelById, summaryByThreadId.Get(row.ID)),
          ),
          TotalCount: trashRes.Output.TotalCount ?? rawThreads.length,
          ...(includeViewCounts ? { ViewCounts: this.parseViewCountsJson(trashRes.Output.ViewCountsJSON) } : {}),
        };
      }
    }

    const baseInput: Parameters<InboxListThreadsOperation['Execute']>[0] & {
      HasAttachmentsOnly?: boolean;
      IncludeViewCounts?: boolean;
      IncludeAccountUnreadCounts?: boolean;
    } = {
      ...this.buildListThreadsInput(view, channelTypeID, startRow, limit, hasAttachmentsOnly, accountID),
      ...(includeViewCounts
        ? { IncludeViewCounts: true, IncludeAccountUnreadCounts: true }
        : {}),
    };
    const res = await new InboxListThreadsOperation().Execute(baseInput, { provider: this.provider });
    if (!res.Success || !res.Output) {
      throw new Error(res.ErrorMessage ?? 'Failed to load Inbox threads.');
    }

    const { accountById, channelById } = this.indexAccountsAndChannels(accounts, channelTypes);
    const summaryByThreadId = this.indexThreadSummaries(res.Output.ThreadSummariesJSON);
    const rawThreads = safeParseArray<InboxThreadRow>(res.Output.ThreadsJSON);
    const viewCountsJson =
      'ViewCountsJSON' in res.Output ? (res.Output as { ViewCountsJSON?: string }).ViewCountsJSON : undefined;
    const fallbackNowIso = new Date().toISOString();
    return {
      Threads: rawThreads.map((row) =>
        this.mapThreadRow(row, accountById, channelById, summaryByThreadId.Get(row.ID), fallbackNowIso),
      ),
      TotalCount: res.Output.TotalCount ?? rawThreads.length,
      ...(includeViewCounts ? { ViewCounts: this.parseViewCountsJson(viewCountsJson) } : {}),
    };
  }

  /**
   * Fetch a single thread directly by ID via `Inbox.GetThread` (used for deep links and search hits
   * outside the currently loaded page).
   */
  public async FetchThreadByID(
    threadID: string,
    accounts: ReadonlyArray<InboxAccountModel>,
    channelTypes: ReadonlyArray<InboxChannelTypeModel>,
    internalDomains: ReadonlyArray<string> = [],
  ): Promise<InboxThreadModel | null> {
    const res = await new InboxGetThreadOperation().Execute(
      { ThreadID: threadID },
      { provider: this.provider },
    );
    if (!res.Success) {
      throw new Error(res.ErrorMessage ?? 'Failed to load thread.');
    }
    if (!res.Output?.Found || !res.Output.ThreadJSON) {
      return null;
    }

    const rawThread = safeParseRecord<InboxThreadRow | null>(res.Output.ThreadJSON, null);
    if (!rawThread || !rawThread.ID) {
      return null;
    }
    let { accountById, channelById } = this.indexAccountsAndChannels(accounts, channelTypes);
    let effectiveAccounts: ReadonlyArray<InboxAccountModel> = accounts;
    if (!accountById.Get(rawThread.AccountID)) {
      const allChannelsRes = await new InboxListChannelsOperation().Execute(
        { IncludeInactive: true },
        { provider: this.provider },
      );
      if (allChannelsRes.Success && allChannelsRes.Output) {
        const allChannelTypes = safeParseArray<InboxChannelTypeRow>(
          allChannelsRes.Output.ChannelTypesJSON,
        ).map((row) => this.mapChannelType(row));
        const allChById = new UUIDMap<InboxChannelTypeModel>();
        for (const ch of channelTypes) allChById.Set(ch.ID, ch);
        for (const ch of allChannelTypes) allChById.Set(ch.ID, ch);

        const allAccounts = safeParseArray<InboxAccountRow>(
          allChannelsRes.Output.AccountsJSON,
        ).map((row) => this.mapAccount(row, allChById));
        const allAcctById = new UUIDMap<InboxAccountModel>();
        for (const acct of accounts) allAcctById.Set(acct.ID, acct);
        for (const acct of allAccounts) allAcctById.Set(acct.ID, acct);

        accountById = allAcctById;
        channelById = allChById;
        effectiveAccounts = [...allAcctById.Values()];
      }
    }
    const baseThread = this.mapThreadRow(rawThread, accountById, channelById, undefined);
    const hydrated = this.applyGetThreadPayload(baseThread, res.Output, effectiveAccounts, internalDomains);
    const frontDoor = this.parseFrontDoorContextFromGetThreadOutput(res.Output);
    return { ...hydrated, FrontDoorContext: frontDoor };
  }

  /**
   * Hydrate full messages, server-reanchored RLS-verified entity links, deterministic Front Door context,
   * participants/sender metadata, and AudienceHash for a single thread in a single server roundtrip (R2-L1).
   */
  public async HydrateThread(
    thread: InboxThreadModel,
    accounts: ReadonlyArray<InboxAccountModel> = [],
    internalDomains: ReadonlyArray<string> = [],
  ): Promise<InboxThreadModel> {
    const res = await new InboxGetThreadOperation().Execute(
      { ThreadID: thread.ID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output?.Found) {
      // Scrub all cached sensitive thread state (including Subject, Snippet, TriageSummary, TriageProvenance) on denied re-hydration (R2-H10).
      return {
        ...thread,
        Subject: '',
        Snippet: '',
        ChannelIconUrl: null,
        ThreadAvatarUrl: null,
        LastMessageDirection: undefined,
        LastMessageSenderName: undefined,
        LastMessageSenderAddress: undefined,
        LastMessageIsCurrentUser: undefined,
        TriageSummary: null,
        TriageProvenance: null,
        TriageCategoryName: null,
        TriagePriority: null,
        TriagePromptRunID: null,
        Messages: [],
        EntityLinks: [],
        RecordLinks: [],
        FrontDoorContext: null,
        AudienceHash: null,
        AudienceRecipients: null,
        IsHydrated: false,
        HydrationError: res.ErrorMessage ?? 'Unable to load thread messages from server.',
      };
    }

    const hydrated = this.applyGetThreadPayload(thread, res.Output, accounts, internalDomains);
    const frontDoor = this.parseFrontDoorContextFromGetThreadOutput(res.Output);
    return { ...hydrated, FrontDoorContext: frontDoor };
  }

  private parseFrontDoorContextFromGetThreadOutput(
    output: { Found?: boolean; FrontDoorContextJSON?: string | null },
  ): InboxFrontDoorContextModel | null {
    if (typeof output.FrontDoorContextJSON === 'string' && output.FrontDoorContextJSON.trim()) {
      return safeParseRecord<InboxFrontDoorContextModel | null>(output.FrontDoorContextJSON, null);
    }
    return null;
  }

  /** Fetch `$0` deterministic Front Door context (`SenderFactStrip`, `SenderDisambiguation`, `Discrepancies`). */
  public async GetFrontDoorContext(threadID: string): Promise<InboxFrontDoorContextModel | null> {
    try {
      const res = await new InboxGetFrontDoorContextClientOperation().Execute(
        { ThreadID: threadID },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output?.Found || !res.Output.FrontDoorContextJSON) {
        return null;
      }
      return safeParseRecord<InboxFrontDoorContextModel | null>(res.Output.FrontDoorContextJSON, null);
    } catch {
      return null;
    }
  }

  /** Confirm a candidate in the inline sender disambiguation picker ("Which Maya Chen?"). */
  public async ConfirmSenderCandidate(
    request: InboxConfirmSenderCandidateRequest,
  ): Promise<InboxConfirmSenderCandidateResult> {
    const res = await new InboxConfirmSenderCandidateClientOperation().Execute(request, {
      provider: this.provider,
    });
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        ErrorMessage: res.ErrorMessage ?? 'Unable to confirm sender record.',
      };
    }
    return {
      Success: Boolean(res.Output.Success),
      LinkID: res.Output.LinkID,
      FrontDoorContext: res.Output.FrontDoorContextJSON
        ? safeParseRecord<InboxFrontDoorContextModel | null>(res.Output.FrontDoorContextJSON, null)
        : null,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /** Load standard + user-created `MJ: User Views` backing the Inbox left-rail views primitive. */
  public async LoadUserViews(): Promise<InboxUserViewModel[]> {
    try {
      const res = await new InboxListUserViewsClientOperation().Execute(
        { IncludeCustom: true },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output?.ViewsJSON) {
        return [];
      }
      return safeParseArray<InboxUserViewModel>(res.Output.ViewsJSON);
    } catch {
      return [];
    }
  }

  /** Fetch threads evaluated through an `MJ: User Views` record (`Entity = 'MJ: Inbox Threads'`). */
  public async ListThreadsForUserView(
    userViewID: string,
    accounts: ReadonlyArray<InboxAccountModel>,
    channelTypes: ReadonlyArray<InboxChannelTypeModel>,
    startRow = 0,
    limit = DEFAULT_INBOX_PAGE_SIZE,
    channelTypeID?: string | null,
    accountID?: string | null,
  ): Promise<{ Threads: InboxThreadModel[]; TotalCount: number; ViewCounts?: InboxWorkspaceViewCounts | null }> {
    const res = await new InboxListThreadsByUserViewClientOperation().Execute(
      {
        UserViewID: userViewID,
        AccountID: accountID ?? undefined,
        ChannelTypeID: channelTypeID ?? undefined,
        StartRow: startRow,
        Limit: limit,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      throw new Error(res.ErrorMessage ?? 'Failed to load Inbox view threads.');
    }
    const { accountById, channelById } = this.indexAccountsAndChannels(accounts, channelTypes);
    const summaryByThreadId = this.indexThreadSummaries(res.Output.ThreadSummariesJSON);
    const rawThreads = safeParseArray<InboxThreadRow>(res.Output.ThreadsJSON);
    const fallbackNowIso = new Date().toISOString();
    return {
      Threads: rawThreads.map((row) =>
        this.mapThreadRow(row, accountById, channelById, summaryByThreadId.Get(row.ID), fallbackNowIso),
      ),
      TotalCount: res.Output.TotalCount ?? rawThreads.length,
    };
  }

  /** Create or update a custom `MJ: User Views` record on `MJ: Inbox Threads`. */
  public async SaveUserView(request: InboxSaveUserViewRequest): Promise<InboxSaveUserViewResult> {
    const res = await new InboxSaveUserViewClientOperation().Execute(
      {
        ID: request.ID,
        Name: request.Name,
        Description: request.Description,
        FilterSpecJSON: request.FilterSpec ? JSON.stringify(request.FilterSpec) : undefined,
        SmartFilterEnabled: request.SmartFilterEnabled,
        SmartFilterPrompt: request.SmartFilterPrompt,
        SortStateJSON: request.SortItems ? JSON.stringify(request.SortItems) : undefined,
        ...(request.ReplaceUnstructuredFilter !== undefined
          ? { ReplaceUnstructuredFilter: request.ReplaceUnstructuredFilter }
          : {}),
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to save custom view.' };
    }
    return {
      Success: Boolean(res.Output.Success),
      View: res.Output.ViewJSON
        ? (safeParseRecord<InboxUserViewModel | null>(res.Output.ViewJSON, null) ?? undefined)
        : undefined,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /** Delete a user-owned custom `MJ: User Views` record. */
  public async DeleteUserView(userViewID: string): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const res = await new InboxDeleteUserViewClientOperation().Execute(
      { UserViewID: userViewID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to delete custom view.' };
    }
    return { Success: Boolean(res.Output.Success), ErrorMessage: res.Output.ErrorMessage };
  }

  /** Propagate a `SpaceGrantRevoked` invalidation signal to server caches, vectors, and extensions. */
  public async NotifySpaceGrantRevoked(input: {
    AccountID?: string;
    ThreadID?: string;
    MessageID?: string;
    SourceEntityID?: string;
    SourceRecordID?: string;
    Reason?: string;
  }): Promise<boolean> {
    const res = await new InboxNotifySpaceGrantRevokedClientOperation().Execute(input, {
      provider: this.provider,
    });
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Reload agent slot contributions scoped to the currently selected thread (or global when null). */
  public async LoadSlotContributions(
    threadID?: string | null,
  ): Promise<InboxSlotContributionModel[]> {
    const res = await new InboxGetAgentSlotContributionsOperation().Execute(
      { ThreadID: threadID ?? undefined },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      throw new Error(res.ErrorMessage ?? 'Failed to load agent slot contributions.');
    }
    return ParseSlotContributionsJSON(res.Output.ContributionsJSON, threadID ?? null);
  }

  /** Request server-authoritative recipient classification and HMAC-SHA-256 `AudienceHash`. */
  public async PreviewAudience(
    request: InboxAudiencePreviewRequest,
  ): Promise<InboxAudiencePreviewResult> {
    const opInput: {
      AccountID?: string;
      ThreadID?: string;
      DraftMessageID?: string;
      MessageKind: 'Original' | 'Reply' | 'Reply All' | 'Forward';
      RecipientsJSON: string;
    } = {
      AccountID: request.AccountID,
      ThreadID: request.ThreadID ?? undefined,
      ...(request.DraftMessageID ? { DraftMessageID: request.DraftMessageID } : {}),
      MessageKind: request.MessageKind,
      RecipientsJSON: JSON.stringify(request.Recipients),
    };
    const res = await new InboxPreviewAudienceOperation().Execute(
      opInput,
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: request.Recipients.some((r) => r.IsExternal),
        AudienceHash: null,
        ErrorMessage: res.ErrorMessage ?? 'Failed to preview audience.',
      };
    }

    if (!res.Output.Success) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: Boolean(res.Output.HasExternalRecipient),
        AudienceHash: null,
        ErrorMessage: res.Output.ErrorMessage ?? 'Failed to preview audience.',
      };
    }

    // R4-H12: Require a valid non-empty recipient array from the server; NEVER substitute
    // caller request.Recipients (or empty chat arrays) alongside a server AudienceHash.
    const parsed = safeParseParticipantArrayStrict(res.Output.RecipientsJSON);
    if (!parsed.Valid || parsed.Participants.length === 0) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: Boolean(res.Output.HasExternalRecipient),
        AudienceHash: null,
        ErrorMessage: 'Audience preview returned an empty or invalid recipient list.',
      };
    }

    return {
      Success: true,
      Recipients: parsed.Participants,
      HasExternalRecipient: res.Output.HasExternalRecipient,
      AudienceHash: res.Output.AudienceHash ?? null,
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Load channel types and connected Inbox accounts (including background sync telemetry & org policy). */
  public async ListChannels(includeInactive = true): Promise<{
    ChannelTypes: InboxChannelTypeModel[];
    Accounts: InboxAccountModel[];
  }> {
    const channelsRes = await new InboxListChannelsOperation().Execute(
      { IncludeInactive: includeInactive },
      { provider: this.provider },
    );
    if (!channelsRes.Success || !channelsRes.Output) {
      throw new Error(
        channelsRes.ErrorMessage ?? 'Failed to load Inbox channels and connected accounts.',
      );
    }
    const rawChannelTypes = safeParseArray<InboxChannelTypeRow>(channelsRes.Output.ChannelTypesJSON);
    const channelTypes = rawChannelTypes
      .map((row) => this.mapChannelType(row))
      .filter((ch) => includeInactive || ch.IsActive);
    const channelById = new UUIDMap<InboxChannelTypeModel>();
    for (const ch of channelTypes) {
      channelById.Set(ch.ID, ch);
    }
    const rawAccounts = safeParseArray<InboxAccountRow>(channelsRes.Output.AccountsJSON);
    const accounts = rawAccounts.map((row) => this.mapAccount(row, channelById));
    return { ChannelTypes: channelTypes, Accounts: accounts };
  }

  /** Trigger incremental or full lookback-bounded sync on a connected Inbox account and return thread/message counts. */
  public async SyncAccount(
    accountID: string,
    forceFullSync = false,
    automatic = false,
  ): Promise<InboxSyncAccountResult> {
    const res = await new InboxSyncAccountOperation().Execute(
      {
        AccountID: accountID,
        ForceFullSync: forceFullSync,
        ...(automatic ? { Automatic: true } : {}),
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        AccountID: accountID,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ErrorMessage: res.ErrorMessage ?? 'Failed to sync account.',
      };
    }
    const output: InboxSyncAccountOutput & {
      AdminConsentRequired?: boolean;
      MissingScopes?: string[];
      ScopeStatusMessage?: string;
    } = res.Output;
    return {
      Success: Boolean(output.Success),
      AccountID: output.AccountID || accountID,
      SyncedThreads: typeof output.SyncedThreads === 'number' ? output.SyncedThreads : 0,
      SyncedMessages: typeof output.SyncedMessages === 'number' ? output.SyncedMessages : 0,
      ...(typeof output.AlreadyInProgress === 'boolean' ? { AlreadyInProgress: output.AlreadyInProgress } : {}),
      ...(output.HealthStatus ? { HealthStatus: MapAccountHealth(output.HealthStatus as MJInboxAccountEntity['HealthStatus']) } : {}),
      ...(typeof output.RetryAfterSeconds === 'number' ? { RetryAfterSeconds: output.RetryAfterSeconds } : {}),
      ...(typeof output.ReauthNotified === 'boolean' ? { ReauthNotified: output.ReauthNotified } : {}),
      ...(typeof output.AdminConsentRequired === 'boolean'
        ? { AdminConsentRequired: output.AdminConsentRequired }
        : {}),
      ...(Array.isArray(output.MissingScopes) ? { MissingScopes: output.MissingScopes } : {}),
      ...(typeof output.ScopeStatusMessage === 'string'
        ? { ScopeStatusMessage: output.ScopeStatusMessage }
        : {}),
      ...(output.NextBackgroundSyncAt !== undefined ? { NextBackgroundSyncAt: output.NextBackgroundSyncAt } : {}),
      ErrorMessage: output.ErrorMessage ?? null,
    };
  }

  /** Download attachment bytes (or lightweight `'thumbnail'` preview) on demand via `Inbox.GetAttachmentContent`. */
  public async GetAttachmentContent(
    messageID: string,
    attachmentID: string,
    variant: 'full' | 'thumbnail' = 'full',
  ): Promise<InboxAttachmentContentResult> {
    const res = await new InboxGetAttachmentContentClientOperation().Execute(
      {
        MessageID: messageID,
        AttachmentID: attachmentID,
        ...(variant !== 'full' ? { Variant: variant } : {}),
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        ErrorMessage: res.ErrorMessage ?? 'Failed to load attachment.',
      };
    }
    return {
      Success: Boolean(res.Output.Success),
      Name: res.Output.Name,
      ContentType: res.Output.ContentType,
      Base64Content: res.Output.Base64Content,
      SizeBytes: res.Output.SizeBytes,
      ...(res.Output.ExternalUrl ? { ExternalUrl: ValidateSafeHttpsUrl(res.Output.ExternalUrl) } : {}),
      ...(res.Output.FallbackReason ? { FallbackReason: res.Output.FallbackReason } : {}),
      ...(res.Output.PreviewConvertedFrom ? { PreviewConvertedFrom: res.Output.PreviewConvertedFrom } : {}),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Fetch a lightweight per-user cached page-1/raster thumbnail via `Inbox.GetAttachmentContent` (`Variant: 'thumbnail'`). */
  public async GetAttachmentThumbnail(
    messageID: string,
    attachmentID: string,
  ): Promise<InboxAttachmentContentResult> {
    return this.GetAttachmentContent(messageID, attachmentID, 'thumbnail');
  }

  /** List discoverable Teams/Slack channels and current subscription via `Inbox.ListDiscoverableChannels`. */
  public async ListDiscoverableChannels(accountID: string): Promise<InboxListDiscoverableChannelsResult> {
    const res = await new InboxListDiscoverableChannelsClientOperation().Execute(
      { AccountID: accountID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        AccountID: accountID,
        Channels: [],
        Subscription: ParseChannelSubscriptionFromSyncPolicy(null),
        ErrorMessage: res.ErrorMessage ?? 'Failed to list discoverable channels.',
      };
    }
    let subscription: ChannelSubscriptionConfig;
    try {
      subscription = NormalizeChannelSubscriptionConfig(JSON.parse(res.Output.SubscriptionJSON));
    } catch {
      subscription = ParseChannelSubscriptionFromSyncPolicy(null);
    }
    return {
      Success: Boolean(res.Output.Success),
      AccountID: res.Output.AccountID || accountID,
      Channels: safeParseArray<InboxDiscoverableChannelModel>(res.Output.ChannelsJSON),
      Subscription: subscription,
      ...(res.Output.AdminConsentRequired ? { AdminConsentRequired: true } : {}),
      ...(res.Output.MissingScopesJSON
        ? { MissingScopes: safeParseArray<string>(res.Output.MissingScopesJSON) }
        : {}),
      ...(res.Output.WarningMessage ? { WarningMessage: res.Output.WarningMessage } : {}),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Persist channel subscription settings (`Mode`, `SuppressedChannelIDs`, `SelectedChannelIDs`, `FilterMode`) via `Inbox.UpdateChannelSubscription`. */
  public async UpdateChannelSubscription(
    request: InboxUpdateChannelSubscriptionRequest,
  ): Promise<InboxUpdateChannelSubscriptionResult> {
    const res = await new InboxUpdateChannelSubscriptionClientOperation().Execute(
      {
        AccountID: request.AccountID,
        SubscriptionJSON: JSON.stringify(request.Subscription),
        ...(request.ResetCursor ? { ResetCursor: true } : {}),
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        AccountID: request.AccountID,
        ErrorMessage: res.ErrorMessage ?? 'Failed to update channel subscription.',
      };
    }
    let savedSub: ChannelSubscriptionConfig | undefined;
    if (res.Output.SubscriptionJSON) {
      try {
        savedSub = NormalizeChannelSubscriptionConfig(JSON.parse(res.Output.SubscriptionJSON));
      } catch {
        savedSub = undefined;
      }
    }
    return {
      Success: Boolean(res.Output.Success),
      AccountID: res.Output.AccountID || request.AccountID,
      ...(savedSub ? { Subscription: savedSub } : {}),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** List selectable mail folders for an account via `Inbox.ListAccountFolders`. */
  public async ListAccountFolders(accountID: string): Promise<InboxAccountFoldersResult> {
    const res = await new InboxListAccountFoldersClientOperation().Execute(
      { AccountID: accountID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        Folders: [],
        IncludedFolders: ['Inbox'],
        ErrorMessage: res.ErrorMessage ?? 'Failed to list account folders.',
      };
    }
    return {
      Success: Boolean(res.Output.Success),
      Folders: safeParseArray<InboxAccountFolderModel>(res.Output.FoldersJSON),
      IncludedFolders: safeParseArray<string>(res.Output.IncludedFoldersJSON),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Persist per-account folder selection and/or active visibility via `Inbox.UpdateAccountSyncPolicy`. */
  public async UpdateAccountSyncPolicy(
    request: InboxUpdateAccountSyncPolicyRequest,
  ): Promise<InboxUpdateAccountSyncPolicyResult> {
    const res = await new InboxUpdateAccountSyncPolicyClientOperation().Execute(request, {
      provider: this.provider,
    });
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        AccountID: request.AccountID,
        ErrorMessage: res.ErrorMessage ?? 'Failed to update account settings.',
      };
    }
    return {
      Success: Boolean(res.Output.Success),
      AccountID: res.Output.AccountID || request.AccountID,
      IsActive: res.Output.IsActive,
      IncludedFolders: res.Output.IncludedFoldersJSON
        ? safeParseArray<string>(res.Output.IncludedFoldersJSON)
        : undefined,
      SyncTagsToSource: res.Output.SyncTagsToSource,
      WriteCorrelationIdToSource: res.Output.WriteCorrelationIdToSource,
      ...(typeof res.Output.SyncLookbackDays === 'number' ? { SyncLookbackDays: res.Output.SyncLookbackDays } : {}),
      ...(typeof res.Output.MaxSyncLookbackDays === 'number'
        ? { MaxSyncLookbackDays: res.Output.MaxSyncLookbackDays }
        : {}),
      ...(res.Output.BackgroundSyncIntervalMinutes !== undefined
        ? { BackgroundSyncIntervalMinutes: res.Output.BackgroundSyncIntervalMinutes }
        : {}),
      ...(typeof res.Output.BackgroundSyncMinIntervalMinutes === 'number'
        ? { BackgroundSyncMinIntervalMinutes: res.Output.BackgroundSyncMinIntervalMinutes }
        : {}),
      ...(typeof res.Output.BackgroundSyncDefaultIntervalMinutes === 'number'
        ? { BackgroundSyncDefaultIntervalMinutes: res.Output.BackgroundSyncDefaultIntervalMinutes }
        : {}),
      ...(typeof res.Output.BackgroundSyncAllowUserOverride === 'boolean'
        ? { BackgroundSyncAllowUserOverride: res.Output.BackgroundSyncAllowUserOverride }
        : {}),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Add, remove, or replace native MJ tags on a thread via `Inbox.SetThreadTags` (mirroring to source when enabled). */
  public async SetThreadTags(
    threadID: string,
    tags: string[],
    mode: 'add' | 'remove' | 'replace' = 'add',
  ): Promise<InboxSetThreadTagsResult> {
    try {
      const res = await new InboxSetThreadTagsClientOperation().Execute(
        { ThreadID: threadID, Tags: tags, Mode: mode },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          ThreadID: threadID,
          ErrorMessage: res.ErrorMessage ?? 'Failed to update thread tags.',
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        ThreadID: res.Output.ThreadID || threadID,
        Tags: safeParseArray<string>(res.Output.TagsJSON),
        PropagatedToSource: Boolean(res.Output.PropagatedToSource),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        ThreadID: threadID,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Run user-initiated 1-click AI Triage on a single thread via `Inbox.TriageThread`. */
  /** Toggle an emoji reaction on a message via `Inbox.ToggleMessageReaction`. */
  public async ToggleMessageReaction(
    messageID: string,
    reactionType: string,
    action: 'add' | 'remove',
  ): Promise<InboxToggleReactionResult> {
    try {
      const res = await new InboxToggleMessageReactionClientOperation().Execute(
        { MessageID: messageID, ReactionType: reactionType, Action: action },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          MessageID: messageID,
          ErrorMessage: res.ErrorMessage ?? 'Failed to update reaction.',
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        MessageID: res.Output.MessageID || messageID,
        Reactions: NormalizeMessageReactions(safeParseArray<unknown>(res.Output.ReactionsJSON)),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        MessageID: messageID,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Submit a meeting invite RSVP via `Inbox.RespondToMeetingInvite`. */
  public async RespondToMeetingInvite(
    messageID: string,
    response: InboxMeetingRsvpAction,
    comment?: string,
  ): Promise<InboxRespondToMeetingInviteResult> {
    try {
      const res = await new InboxRespondToMeetingInviteClientOperation().Execute(
        {
          MessageID: messageID,
          Response: response,
          ...(comment?.trim() ? { Comment: comment.trim() } : {}),
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          MessageID: messageID,
          PropagatedToSource: false,
          ErrorMessage: res.ErrorMessage ?? 'Failed to send meeting response.',
        };
      }
      const parsedInvite = res.Output.MeetingInviteJSON
        ? NormalizeMeetingInvite(
            safeParseRecord<Record<string, unknown> | null>(res.Output.MeetingInviteJSON, null),
          )
        : null;
      return {
        Success: Boolean(res.Output.Success),
        MessageID: res.Output.MessageID || messageID,
        MeetingInvite: parsedInvite,
        PropagatedToSource: Boolean(res.Output.PropagatedToSource),
        Warning: res.Output.Warning ?? null,
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        MessageID: messageID,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Lazily resolve a cached external user profile avatar via `Inbox.GetParticipantAvatar`,
   * backed by user-scoped {@link InboxEngine} caching (positive & negative TTL + in-flight dedupe).
   */
  public async ListCalendarSources(refresh = false): Promise<{
    Sources: CalendarSourceSummary[];
    AllowProviderWriteback: boolean;
  }> {
    try {
      const res = await new CalendarListSourcesClientOperation().Execute(
        { Refresh: refresh },
        { provider: this.provider },
      );
      if (res.Success && res.Output?.Success) {
        return {
          Sources: res.Output.Sources ?? [],
          AllowProviderWriteback: res.Output.AllowProviderWriteback !== false,
        };
      }
      return { Sources: [], AllowProviderWriteback: false };
    } catch {
      return { Sources: [], AllowProviderWriteback: false };
    }
  }

  public async ListCalendarEvents(
    windowStartIso: string,
    windowEndIso: string,
    sourceIDs?: string[],
  ): Promise<{
    Success: boolean;
    ErrorMessage?: string;
    Events: CalendarEventModel[];
    Sources: CalendarSourceSummary[];
    IncompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
  }> {
    try {
      const res = await new CalendarListEventsClientOperation().Execute(
        {
          WindowStartIso: windowStartIso,
          WindowEndIso: windowEndIso,
          SourceIDs: sourceIDs,
          TimeZone: this.resolveBrowserTimeZone(),
        },
        { provider: this.provider },
      );
      if (res.Success && res.Output?.Success) {
        return {
          Success: true,
          Events: res.Output.Events ?? [],
          Sources: res.Output.Sources ?? [],
          IncompleteSources: res.Output.IncompleteSources ?? [],
        };
      }
      return {
        Success: false,
        ErrorMessage: res.ErrorMessage ?? res.Output?.ErrorMessage ?? 'Unable to load calendar events.',
        Events: [],
        Sources: [],
        IncompleteSources: [],
      };
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : 'Unable to load calendar events.',
        Events: [],
        Sources: [],
        IncompleteSources: [],
      };
    }
  }

  public async GetCalendarEventDossier(
    accountID: string,
    calendarID: string,
    externalEventID: string,
  ): Promise<CalendarEventDossierModel | null> {
    try {
      const res = await new CalendarGetEventDossierClientOperation().Execute(
        {
          AccountID: accountID,
          CalendarID: calendarID,
          ExternalEventID: externalEventID,
          TimeZone: this.resolveBrowserTimeZone(),
        },
        { provider: this.provider },
      );
      return res.Success && res.Output?.Success ? (res.Output.Dossier ?? null) : null;
    } catch {
      return null;
    }
  }

  public async GetCalendarFreeBusy(windowStartIso: string, windowEndIso: string, sourceIDs?: string[]): Promise<{
    Intervals: CalendarFreeBusyInterval[];
    IsComplete: boolean;
    UncheckedSources: string[];
  }> {
    try {
      const res = await new CalendarGetFreeBusyClientOperation().Execute(
        {
          WindowStartIso: windowStartIso,
          WindowEndIso: windowEndIso,
          SourceIDs: sourceIDs,
          TimeZone: this.resolveBrowserTimeZone(),
        },
        { provider: this.provider },
      );
      if (res.Success && res.Output?.Success) {
        return {
          Intervals: res.Output.Intervals ?? [],
          IsComplete: Boolean(res.Output.IsComplete),
          UncheckedSources: res.Output.UncheckedSources ?? [],
        };
      }
      return { Intervals: [], IsComplete: false, UncheckedSources: [] };
    } catch {
      return { Intervals: [], IsComplete: false, UncheckedSources: [] };
    }
  }

  public async SuggestCalendarTimes(
    windowStartIso: string,
    windowEndIso: string,
    durationMinutes = 30,
  ): Promise<CalendarSuggestedTimeSlot[]> {
    try {
      const res = await new CalendarSuggestTimesClientOperation().Execute(
        {
          WindowStartIso: windowStartIso,
          WindowEndIso: windowEndIso,
          DurationMinutes: durationMinutes,
          TimeZone: this.resolveBrowserTimeZone(),
        },
        { provider: this.provider },
      );
      return res.Success && res.Output?.Success ? (res.Output.Slots ?? []) : [];
    } catch {
      return [];
    }
  }

  public async CreateCalendarEvent(
    draft: CalendarEventDraftInput,
  ): Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }> {
    try {
      const res = await new CalendarCreateEventClientOperation().Execute(draft, { provider: this.provider });
      if (!res.Success || !res.Output) {
        return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to create calendar event.' };
      }
      return res.Output;
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public async UpdateCalendarEvent(
    draft: CalendarEventDraftInput,
  ): Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }> {
    try {
      const res = await new CalendarUpdateEventClientOperation().Execute(draft, { provider: this.provider });
      if (!res.Success || !res.Output) {
        return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to update calendar event.' };
      }
      return res.Output;
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public async CancelCalendarEvent(
    accountID: string,
    calendarID: string,
    externalEventID: string,
    comment?: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    try {
      const res = await new CalendarCancelEventClientOperation().Execute(
        { AccountID: accountID, CalendarID: calendarID, ExternalEventID: externalEventID, Comment: comment },
        { provider: this.provider },
      );
      return res.Success && res.Output
        ? res.Output
        : { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to cancel calendar event.' };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public async RespondToCalendarEvent(
    accountID: string,
    calendarID: string,
    externalEventID: string,
    response: 'Accept' | 'TentativelyAccept' | 'Decline',
    comment?: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    try {
      const res = await new CalendarRespondToEventClientOperation().Execute(
        { AccountID: accountID, CalendarID: calendarID, ExternalEventID: externalEventID, Response: response, Comment: comment },
        { provider: this.provider },
      );
      return res.Success && res.Output
        ? res.Output
        : { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to submit RSVP.' };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  public async AttachCalendarEventToRecord(
    accountID: string,
    calendarID: string,
    externalEventID: string,
    entityName: string,
    recordID: string,
    icalUID?: string | null,
  ): Promise<{ Success: boolean; LinkID?: string; ErrorMessage?: string }> {
    try {
      const res = await new CalendarAttachEventToRecordClientOperation().Execute(
        { AccountID: accountID, CalendarID: calendarID, ExternalEventID: externalEventID, EntityName: entityName, RecordID: recordID, ICalUID: icalUID },
        { provider: this.provider },
      );
      return res.Success && res.Output
        ? res.Output
        : { Success: false, ErrorMessage: res.ErrorMessage ?? 'Failed to attach event to record.' };
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  private resolveBrowserTimeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }

  public async CheckInviteConflicts(
    messageID: string,
    sourceIDs?: string[],
  ): Promise<{ Result?: CalendarConflictCheckResult; CheckedSourceCount: number } | null> {
    try {
      const res = await new InboxCheckInviteConflictsClientOperation().Execute(
        { MessageID: messageID, SourceIDs: sourceIDs, TimeZone: this.resolveBrowserTimeZone() },
        { provider: this.provider },
      );
      if (res.Success && res.Output?.Success) {
        return { Result: res.Output.Result, CheckedSourceCount: res.Output.CheckedSourceCount };
      }
      return null;
    } catch {
      return null;
    }
  }

  public async GetParticipantAvatar(
    accountID: string,
    userIdentifier: string,
  ): Promise<string | null> {
    const acct = accountID.trim();
    const ident = userIdentifier.trim();
    if (!acct || !ident) return null;
    return InboxEngine.GetOrFetchAvatar(this.provider, acct, ident, async () => {
      const res = await new InboxGetParticipantAvatarClientOperation().Execute(
        { AccountID: acct, UserIdentifier: ident },
        { provider: this.provider },
      );
      const ok = Boolean(res.Success && res.Output?.Success);
      const dataUrl =
        ok && typeof res.Output?.DataUrl === 'string' && res.Output.DataUrl.trim()
          ? res.Output.DataUrl.trim()
          : null;
      return { Ok: ok, DataUrl: dataUrl };
    });
  }

  /**
   * Resolve a provider-enriched person profile + caller-visible MJ linked records via
   * `Inbox.GetPersonProfile`, backed by user-scoped `InboxEngine` caching and in-flight deduplication.
   */
  public async GetPersonProfile(
    seed: InboxPersonIdentitySeed,
  ): Promise<InboxPersonProfileModel | null> {
    const key = NormalizePersonLookupKey(seed);
    return InboxEngine.GetOrFetchPersonProfile(this.provider, key, async (bypassServerCache) => {
      const res = await new InboxGetPersonProfileClientOperation().Execute(
        {
          Email: seed.Email ?? null,
          DisplayName: seed.DisplayName ?? null,
          ExternalUserID: seed.ExternalUserID ?? null,
          AccountID: seed.AccountID ?? null,
          ProviderType: seed.ProviderType ?? null,
          ...(bypassServerCache ? { BypassCache: true } : {}),
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output?.Success || !res.Output.ProfileJSON) {
        return { Ok: false, Profile: null, Cacheable: false };
      }
      const parsed = JSON.parse(res.Output.ProfileJSON) as InboxPersonProfileModel;
      if (!parsed || typeof parsed !== 'object') {
        return { Ok: false, Profile: null, Cacheable: false };
      }
      return {
        Ok: true,
        Cacheable: res.Output.Cacheable !== false,
        Profile: {
          ...parsed,
          BusinessPhones: Array.isArray(parsed.BusinessPhones) ? [...parsed.BusinessPhones] : [],
          LinkedRecords: Array.isArray(parsed.LinkedRecords)
            ? parsed.LinkedRecords.map((r) => ({ ...r }))
            : [],
        },
      };
    });
  }

  /** Load active Inbox triage categories for Settings -> AI & Categories (non-fatal). */
  public async LoadActiveCategories(): Promise<InboxCategoryOptionModel[]> {
    try {
      const rv = RunView.FromMetadataProvider(this.provider);
      const res = await rv.RunView<{ ID: string; Name: string; Description?: string | null }>(
        {
          EntityName: 'MJ: Inbox Categories',
          Fields: ['ID', 'Name', 'Description'],
          ExtraFilter: 'IsActive = 1',
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (!res.Success) return [];
      return res.Results.filter((c) => Boolean(c.ID && c.Name)).map((c) => ({
        ID: c.ID,
        Name: c.Name,
        Description: c.Description ?? null,
      }));
    } catch {
      return [];
    }
  }

  public async TriageThread(threadID: string): Promise<InboxTriageThreadResult> {
    const res = await new InboxTriageThreadClientOperation().Execute(
      { ThreadID: threadID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        ThreadID: threadID,
        ErrorMessage: res.ErrorMessage ?? 'Failed to run AI triage.',
      };
    }
    return {
      Success: Boolean(res.Output.Success),
      ThreadID: res.Output.ThreadID || threadID,
      Priority: res.Output.Priority ?? null,
      CategoryID: res.Output.CategoryID ?? null,
      CategoryName: res.Output.CategoryName ?? null,
      Summary: res.Output.Summary ?? null,
      NeedsReply: res.Output.NeedsReply,
      SuggestedTags: safeParseArray<string>(res.Output.SuggestedTagsJSON),
      Provenance: safeParseRecord<InboxTriageProvenanceModel | null>(res.Output.ProvenanceJSON, null),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Read-only dry-run replay of proposed rules and steering across recent threads via `Inbox.SimulateTriagePlan`. */
  public async SimulateTriagePlan(
    request: InboxSimulateTriagePlanRequest,
  ): Promise<InboxSimulateTriagePlanResult> {
    try {
      const res = await new InboxSimulateTriagePlanClientOperation().Execute(
        {
          ProposedRulesJSON: request.ProposedRules ? JSON.stringify(request.ProposedRules) : undefined,
          ProposedSteeringText: request.ProposedSteeringText ?? undefined,
          SampleSize: request.SampleSize,
          IncludeAITriage: request.IncludeAITriage,
          AccountID: request.AccountID ?? undefined,
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          EvaluatedThreadCount: 0,
          ChangedThreadCount: 0,
          Threads: [],
          Warnings: [],
          ErrorMessage: res.ErrorMessage ?? 'Failed to simulate triage plan.',
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        EvaluatedThreadCount: res.Output.EvaluatedThreadCount ?? 0,
        ChangedThreadCount: res.Output.ChangedThreadCount ?? 0,
        Threads: safeParseArray<InboxSimulatedThreadDiffModel>(res.Output.ThreadsJSON),
        Warnings: safeParseArray<string>(res.Output.WarningsJSON),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        EvaluatedThreadCount: 0,
        ChangedThreadCount: 0,
        Threads: [],
        Warnings: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Apply proposed triage rules and steering with rollback snapshot via `Inbox.ApplyTriagePlan`. */
  public async ApplyTriagePlan(
    request: InboxApplyTriagePlanRequest,
  ): Promise<InboxApplyTriagePlanResult> {
    try {
      const res = await new InboxApplyTriagePlanClientOperation().Execute(
        {
          ProposedRulesJSON: request.ProposedRules ? JSON.stringify(request.ProposedRules) : undefined,
          ProposedSteeringText: request.ProposedSteeringText ?? undefined,
          Summary: request.Summary ?? undefined,
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          PlanRevisionID: null,
          CreatedRuleIDs: [],
          UpdatedRuleIDs: [],
          UpdatedSteering: false,
          ErrorMessage: res.ErrorMessage ?? 'Failed to apply triage plan.',
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        PlanRevisionID: res.Output.PlanRevisionID ?? null,
        CreatedRuleIDs: safeParseArray<string>(res.Output.CreatedRuleIDsJSON),
        UpdatedRuleIDs: safeParseArray<string>(res.Output.UpdatedRuleIDsJSON),
        UpdatedSteering: Boolean(res.Output.UpdatedSteering),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        PlanRevisionID: null,
        CreatedRuleIDs: [],
        UpdatedRuleIDs: [],
        UpdatedSteering: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Restore a prior triage plan snapshot via `Inbox.RollbackTriagePlan`. */
  public async RollbackTriagePlan(
    revisionID?: string | null,
  ): Promise<InboxRollbackTriagePlanResult> {
    try {
      const res = await new InboxRollbackTriagePlanClientOperation().Execute(
        { RevisionID: revisionID ?? undefined },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          RestoredRevisionID: null,
          RestoredRuleCount: 0,
          DeactivatedRuleCount: 0,
          RestoredSteering: false,
          ErrorMessage: res.ErrorMessage ?? 'Failed to roll back triage plan.',
        };
      }
      const restoredRuleIDs = safeParseArray<string>(res.Output.RestoredRuleIDsJSON);
      const deactivatedRuleIDs = safeParseArray<string>(res.Output.DeactivatedRuleIDsJSON);
      return {
        Success: Boolean(res.Output.Success),
        RestoredRevisionID: res.Output.RolledBackRevisionID ?? null,
        RestoredRuleCount: restoredRuleIDs.length,
        DeactivatedRuleCount: deactivatedRuleIDs.length,
        RestoredSteering: Boolean(res.Output.RestoredSteering),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        RestoredRevisionID: null,
        RestoredRuleCount: 0,
        DeactivatedRuleCount: 0,
        RestoredSteering: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** $0 instant provenance lookup for a thread via `Inbox.ExplainThreadTriage`. */
  public async ExplainThreadTriage(threadID: string): Promise<InboxExplainThreadTriageResult> {
    try {
      const res = await new InboxExplainThreadTriageClientOperation().Execute(
        { ThreadID: threadID },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          Found: false,
          ThreadID: threadID,
          Provenance: null,
          LockedByTier: {},
          AvailableProviderActions: [],
          ErrorMessage: res.ErrorMessage ?? 'Failed to explain thread triage.',
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        Found: Boolean(res.Output.Found),
        ThreadID: res.Output.ThreadID || threadID,
        Provenance: safeParseRecord<InboxTriageProvenanceModel | null>(res.Output.ProvenanceJSON, null),
        LockedByTier: safeParseRecord<InboxEffectiveGovernanceState['LockedByTier']>(
          res.Output.LockedByTierJSON,
          {},
        ),
        AvailableProviderActions: safeParseArray<InboxAvailableProviderActionModel>(
          res.Output.AvailableProviderActionsJSON,
        ),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        Found: false,
        ThreadID: threadID,
        Provenance: null,
        LockedByTier: {},
        AvailableProviderActions: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Principal-scoped execution of a declarative channel provider action via `Inbox.ExecuteProviderAction`. */
  public async ExecuteProviderAction(
    request: InboxExecuteProviderActionRequest,
  ): Promise<InboxExecuteProviderActionResult> {
    try {
      const res = await new InboxExecuteProviderActionClientOperation().Execute(
        {
          ThreadID: request.ThreadID,
          MessageID: request.MessageID ?? undefined,
          ActionKey: request.ActionKey ?? undefined,
          SemanticAlias: request.SemanticAlias ?? undefined,
          ParamsJSON: request.Params ? JSON.stringify(request.Params) : undefined,
          ConfirmedByHuman: request.ConfirmedByHuman,
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          ThreadID: request.ThreadID,
          ActionKey: request.ActionKey ?? null,
          PropagatedToSource: false,
          ErrorMessage: res.ErrorMessage ?? 'Failed to execute provider action.',
        };
      }
      const undoToken = safeParseRecord<Record<string, string | number | boolean | null> | null>(
        res.Output.UndoTokenJSON,
        null,
      );
      return {
        Success: Boolean(res.Output.Success),
        ThreadID: res.Output.ThreadID || request.ThreadID,
        ActionKey: res.Output.ActionKey ?? request.ActionKey ?? null,
        PropagatedToSource: Boolean(res.Output.PropagatedToSource),
        RequiresConfirmation: res.Output.RequiresConfirmation,
        ...(undoToken ? { UndoToken: undoToken } : {}),
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        ThreadID: request.ThreadID,
        ActionKey: request.ActionKey ?? null,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Discover eligible Axis 5 contextual downstream message actions via `Inbox.ListMessageActions`. */
  public async ListMessageActions(
    threadID: string,
    messageID?: string | null,
  ): Promise<InboxListMessageActionsResult> {
    try {
      const res = await new InboxListMessageActionsClientOperation().Execute(
        {
          ThreadID: threadID,
          MessageID: messageID ?? undefined,
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          ThreadID: threadID,
          Offers: [],
          ErrorMessage: res.ErrorMessage ?? 'Failed to list message actions.',
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        ThreadID: res.Output.ThreadID || threadID,
        Offers: safeParseArray<InboxMessageActionOfferModel>(res.Output.OffersJSON),
        ErrorCode: res.Output.ErrorCode ?? null,
        ErrorMessage: res.Output.ErrorMessage ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        ThreadID: threadID,
        Offers: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Execute an eligible Axis 5 contextual downstream message action via `Inbox.ExecuteMessageAction`. */
  public async ExecuteMessageAction(
    request: InboxExecuteMessageActionRequest,
  ): Promise<InboxExecuteMessageActionResult> {
    try {
      const res = await new InboxExecuteMessageActionClientOperation().Execute(
        {
          ActionKey: request.ActionKey,
          OfferID: request.OfferID,
          ThreadID: request.ThreadID,
          MessageID: request.MessageID ?? undefined,
          InputsJSON: request.Inputs ? JSON.stringify(request.Inputs) : undefined,
        },
        { provider: this.provider },
      );
      if (!res.Success || !res.Output) {
        return {
          Success: false,
          ActionKey: request.ActionKey,
          OfferID: request.OfferID,
          ErrorMessage: res.ErrorMessage ?? 'Failed to execute message action.',
          RefreshConnectedRecords: false,
          CreatedLinks: [],
        };
      }
      return {
        Success: Boolean(res.Output.Success),
        ActionKey: res.Output.ActionKey || request.ActionKey,
        OfferID: res.Output.OfferID || request.OfferID,
        Message: res.Output.Message ?? null,
        ErrorCode: res.Output.ErrorCode ?? null,
        ErrorMessage: res.Output.ErrorMessage ?? null,
        RefreshConnectedRecords: Boolean(res.Output.RefreshConnectedRecords),
        CreatedLinks: safeParseArray<InboxMessageActionCreatedLinkModel>(
          res.Output.CreatedLinksJSON,
        ),
        CreatedRecordEntityName: res.Output.CreatedRecordEntityName ?? null,
        CreatedRecordID: res.Output.CreatedRecordID ?? null,
      };
    } catch (err) {
      return {
        Success: false,
        ActionKey: request.ActionKey,
        OfferID: request.OfferID,
        ErrorMessage: err instanceof Error ? err.message : String(err),
        RefreshConnectedRecords: false,
        CreatedLinks: [],
      };
    }
  }

  /** Reload all visible Inbox rules via `Inbox.ListRules` (e.g. after ApplyTriagePlan or RollbackTriagePlan). */
  public async ListRules(): Promise<InboxRuleModel[]> {
    const res = await new InboxListRulesOperation().Execute(
      { IncludeInactive: true },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) return [];
    const rawRules = safeParseArray<InboxRuleRow>(res.Output.RulesJSON);
    return rawRules.map((row) => ServerRuleRowToModel(row));
  }

  /** Execute server-side search via `Inbox.Search` using real `ThreadSummariesJSON` sender data. */
  public async SearchThreads(query: string, accountID?: string | null): Promise<InboxSearchResultItem[]> {
    const res = await new InboxSearchOperation().Execute(
      { Query: query, Limit: DEFAULT_SEARCH_LIMIT, ...(accountID ? { AccountID: accountID } : {}) },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) return [];
    const rows = safeParseArray<InboxThreadRow>(res.Output.ThreadsJSON);
    const summaries = this.indexThreadSummaries(res.Output.ThreadSummariesJSON);
    return rows.map((row) => {
      const summary = summaries.Get(row.ID);
      const senderLabel = summary?.SenderName || summary?.SenderAddress || '';
      const snippet = row.Snippet ?? '';
      return {
        Kind: 'Thread' as const,
        ID: `thread:${row.ID}`,
        Title: row.Subject || '(No subject)',
        Subtitle: [senderLabel, snippet].filter(Boolean).join(' · '),
        MetaLabel: 'Inbox',
        ThreadID: row.ID,
      };
    });
  }

  /**
   * Execute Read / Unread / Archive / Reopen / Snooze / Star / Unstar via RO-3.
   * Fails closed (`false`) for any unrecognized action.
   */
  public async ApplyThreadAction(
    threadID: string,
    action: InboxThreadActionKind,
    options?: InboxThreadActionOptions,
  ): Promise<boolean> {
    if (action === 'MarkRead' || action === 'MarkUnread') {
      const res = await new InboxMarkReadOperation().Execute(
        { ThreadID: threadID, IsRead: action === 'MarkRead' },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    if (action === 'Archive' || action === 'Reopen' || action === 'Snooze') {
      const snoozedUntil =
        action === 'Snooze'
          ? ResolveEffectiveSnoozeUntilIso(options?.SnoozedUntil)
          : undefined;
      const res = await new InboxArchiveOrSnoozeOperation().Execute(
        { ThreadID: threadID, Operation: action, SnoozedUntil: snoozedUntil },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    if (action === 'Star' || action === 'Unstar') {
      const res = await new InboxSetStarredOperation().Execute(
        { ThreadID: threadID, IsStarred: action === 'Star' },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    if (action === 'Delete') {
      const res = await new InboxDeleteThreadClientOperation().Execute(
        { ThreadID: threadID },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    if (action === 'Restore') {
      const res = await new InboxRestoreThreadClientOperation().Execute(
        { ThreadID: threadID },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    if (action === 'PermanentDelete') {
      const res = await new InboxPermanentDeleteThreadClientOperation().Execute(
        { ThreadID: threadID },
        { provider: this.provider },
      );
      return Boolean(res.Success && res.Output?.Success);
    }
    return false;
  }

  /** Permanently empty Deleted items across all trash-capable accounts (or the active AccountID/ChannelTypeID filter). */
  public async EmptyTrash(request: InboxEmptyTrashRequest = {}): Promise<InboxEmptyTrashResult> {
    const res = await new InboxEmptyTrashClientOperation().Execute(
      {
        ...(request.AccountID ? { AccountID: request.AccountID } : {}),
        ...(request.ChannelTypeID ? { ChannelTypeID: request.ChannelTypeID } : {}),
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        DeletedCount: 0,
        EmptiedAccounts: [],
        ErrorMessage: res.ErrorMessage ?? 'Failed to empty Deleted items.',
      };
    }
    const emptiedAccounts = safeParseArray<InboxEmptyTrashAccountOutcome>(res.Output.EmptiedAccountsJSON);
    return {
      Success: Boolean(res.Output.Success),
      DeletedCount: typeof res.Output.DeletedCount === 'number' ? res.Output.DeletedCount : 0,
      EmptiedAccounts: emptiedAccounts,
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Queue a brand-new Compose message through `Inbox.SendMessage` with attachments & server AudienceHash only. */
  public async SendMessage(payload: InboxComposeSubmission): Promise<InboxSendResultModel> {
    const recipients = [...payload.To, ...payload.CC, ...payload.BCC];
    const expectedHash = payload.ExpectedAudienceHash?.trim() || undefined;
    const attachmentsResult = this.serializeOutboundAttachments(payload.Attachments);
    if (attachmentsResult.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: attachmentsResult.ErrorMessage,
      };
    }
    const res = await new InboxSendMessageOperation().Execute(
      {
        AccountID: payload.AccountID,
        Subject: payload.Subject,
        BodyPlainText: payload.BodyPlainText,
        ...(payload.BodyHTML && payload.BodyHTML.trim() ? { BodyHTML: payload.BodyHTML } : {}),
        RecipientsJSON: JSON.stringify(recipients),
        AttachmentsJSON: attachmentsResult.Json,
        ExpectedAudienceHash: expectedHash,
        ExternalAcknowledged: payload.ExternalAcknowledged,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: res.ErrorMessage ?? 'Send failed.',
      };
    }
    return {
      Success: res.Output.Success,
      ThreadID: res.Output.ThreadID,
      MessageID: res.Output.MessageID,
      OutboxState: MapOutboxState(res.Output.OutboxState),
      OutboxSendsAt: res.Output.OutboxSendsAt,
      AudienceHash: res.Output.AudienceHash,
      ApprovalRequestID: res.Output.ApprovalRequestID,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /** Queue a Reply / Reply All / Forward through `Inbox.ReplyToThread` with attachments & server AudienceHash only. */
  public async ReplyToThread(payload: InboxReplySubmission): Promise<InboxSendResultModel> {
    const expectedHash = payload.ExpectedAudienceHash?.trim() || undefined;
    const attachmentsResult = this.serializeOutboundAttachments(payload.Attachments);
    if (attachmentsResult.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: attachmentsResult.ErrorMessage,
      };
    }
    const res = await new InboxReplyToThreadOperation().Execute(
      {
        ThreadID: payload.ThreadID,
        MessageKind: payload.MessageKind,
        Subject: payload.Subject,
        BodyPlainText: payload.BodyPlainText,
        ...(payload.BodyHTML && payload.BodyHTML.trim() ? { BodyHTML: payload.BodyHTML } : {}),
        RecipientsJSON: JSON.stringify(payload.Recipients),
        AttachmentsJSON: attachmentsResult.Json,
        ExpectedAudienceHash: expectedHash,
        ExternalAcknowledged: payload.ExternalAcknowledged,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: res.ErrorMessage ?? 'Reply failed.',
      };
    }
    return {
      Success: res.Output.Success,
      ThreadID: res.Output.ThreadID,
      MessageID: res.Output.MessageID,
      OutboxState: MapOutboxState(res.Output.OutboxState),
      OutboxSendsAt: res.Output.OutboxSendsAt,
      AudienceHash: res.Output.AudienceHash,
      ApprovalRequestID: res.Output.ApprovalRequestID,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /**
   * Re-send an existing persisted draft or cancelled message in place via `Inbox.SendDraft`,
   * retaining server-stored `MetadataJSON.outboundAttachments` by ID while supporting removal and new uploads.
   */
  public async SendDraft(payload: InboxSendDraftSubmission): Promise<InboxSendResultModel> {
    const expectedHash = payload.ExpectedAudienceHash?.trim() || undefined;
    const attachmentsResult = this.serializeDraftAttachments(
      payload.Attachments,
      payload.MessageID,
    );
    if (attachmentsResult.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: attachmentsResult.ErrorMessage,
      };
    }
    // R4-M2: Omit empty RecipientsJSON ONLY for implicit-audience chat reply drafts so email
    // drafts with an explicit empty list still fail validation loudly.
    const omitEmptyReplyRecipients =
      payload.Recipients.length === 0 &&
      Boolean(payload.IsChatReply) &&
      (payload.MessageKind === 'Reply' || payload.MessageKind === 'Reply All');
    const res = await new InboxSendDraftOperation().Execute(
      {
        MessageID: payload.MessageID,
        Subject: payload.Subject,
        BodyPlainText: payload.BodyPlainText,
        ...(payload.BodyHTML && payload.BodyHTML.trim() ? { BodyHTML: payload.BodyHTML } : {}),
        MessageKind: payload.MessageKind,
        ...(omitEmptyReplyRecipients ? {} : { RecipientsJSON: JSON.stringify(payload.Recipients) }),
        AttachmentsJSON: attachmentsResult.Json,
        ExpectedAudienceHash: expectedHash,
        ExternalAcknowledged: payload.ExternalAcknowledged,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: res.ErrorMessage ?? 'Draft send failed.',
      };
    }
    return {
      Success: res.Output.Success,
      ThreadID: res.Output.ThreadID ?? payload.ThreadID ?? undefined,
      MessageID: res.Output.MessageID ?? payload.MessageID,
      OutboxState: MapOutboxState(res.Output.OutboxState),
      OutboxSendsAt: res.Output.OutboxSendsAt,
      AudienceHash: res.Output.AudienceHash,
      ApprovalRequestID: res.Output.ApprovalRequestID,
      ErrorMessage: res.Output.ErrorMessage,
    };
  }

  /** Cancel a queued Server Undo Outbox message. */
  public async CancelUndoOutbox(messageID: string): Promise<boolean> {
    const res = await new InboxCancelUndoOutboxOperation().Execute(
      { MessageID: messageID },
      { provider: this.provider },
    );
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Permanently discard an owner-only draft or cancelled outbound message. */
  public async DiscardDraft(messageID: string): Promise<InboxDiscardDraftResult> {
    const res = await new InboxDiscardDraftOperation().Execute(
      { MessageID: messageID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Success: false,
        ErrorMessage: res.ErrorMessage ?? 'Failed to discard draft.',
      };
    }
    return {
      Success: Boolean(res.Output.Success),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Invoke user-requested `Inbox.DraftReply`. */
  public async DraftReply(request: InboxDraftRequestModel): Promise<InboxDraftResultModel> {
    const res = await new InboxDraftReplyOperation().Execute(
      {
        ThreadID: request.ThreadID,
        MessageKind: request.MessageKind,
        Instructions: request.Instructions,
        PersistDraft: false,
      },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return { Success: false, ErrorMessage: res.ErrorMessage ?? 'Draft reply failed.' };
    }
    return {
      Success: res.Output.Success,
      DraftMessageID: res.Output.DraftMessageID ?? null,
      Subject: res.Output.Subject ?? null,
      BodyPlainText: res.Output.BodyPlainText ?? null,
      Cautions: safeParseArray<string>(res.Output.CautionsJSON),
      ErrorMessage: res.Output.ErrorMessage ?? null,
    };
  }

  /** Resolve live RLS/FLS-verified Hovercard preview and enrich with universal RecordPreviewData. */
  public async ResolveHovercard(link: InboxEntityLinkModel): Promise<InboxHovercardModel> {
    // Only semantic occurrences have a persisted anchor to verify. Other callers can be synthetic graph rows.
    const input = {
      TargetEntityID: link.EntityID, TargetRecordID: link.RecordID,
      ...(link.SourceOrigin === 'SemanticSpan' ? { LinkID: link.ID } : {}),
    };
    const res = await new InboxResolveEntityHovercardOperation().Execute(input, { provider: this.provider });
    if (!res.Success || !res.Output) {
      return {
        Allowed: false,
        EntityID: link.EntityID,
        EntityName: link.EntityName,
        RecordID: link.RecordID,
        DisplayName: 'Restricted record',
        Fields: {},
        Reason: res.ErrorMessage ?? 'Unable to verify permissions.',
      };
    }

    const returnedEntityName = res.Output.EntityName?.trim() || '';
    const recordID = res.Output.RecordID?.trim() || link.RecordID;
    const displayName = res.Output.DisplayName ?? link.DisplayName;
    if (!res.Output.Allowed || !InboxRecordKeysEqual(recordID, link.RecordID)) {
      return {
        Allowed: false,
        EntityID: link.EntityID,
        EntityName: returnedEntityName || link.EntityName,
        RecordID: recordID,
        DisplayName: 'Restricted record',
        Fields: {},
        Reason: res.Output.Reason ?? null,
      };
    }

    // F-3: Always resolve entity metadata from link.EntityID first and fail closed on entity mismatch.
    const targetEntityInfo = this.resolveEntityInfoById(link.EntityID, link.EntityName);
    if (returnedEntityName) {
      if (targetEntityInfo && !InboxEntityKeysEqual(targetEntityInfo.Name, returnedEntityName)) {
        return {
          Allowed: false,
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: 'Restricted record',
          Fields: {},
          Reason: 'Preview entity mismatch.',
        };
      }
      const byReturnedName = this.provider.EntityByName?.(returnedEntityName);
      if (byReturnedName && link.EntityID.trim() && !UUIDsEqual(byReturnedName.ID, link.EntityID)) {
        return {
          Allowed: false,
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: 'Restricted record',
          Fields: {},
          Reason: 'Preview entity mismatch.',
        };
      }
    }

    const resolvedEntityName = targetEntityInfo?.Name ?? (returnedEntityName || link.EntityName);
    const projection = ParseInboxHovercardFields(
      safeParseRecord<Parameters<typeof ParseInboxHovercardFields>[0]>(res.Output.FieldsJSON, {}),
    );
    // B1 deliberately omits pointer specifications and artifact content. A generic record
    // enrichment would read those fields back into the card and expose Quick Edit.
    const specialized = ['MJ: Artifacts', 'MJ: Files', 'MJ: Graph Concepts'].includes(resolvedEntityName);
    const preview = targetEntityInfo && !specialized
      ? await this.buildPrincipalRecordPreview(targetEntityInfo, recordID, displayName)
      : null;
    return {
      Allowed: true,
      EntityID: link.EntityID,
      EntityName: resolvedEntityName,
      RecordID: recordID,
      DisplayName: preview?.Title || displayName,
      ...projection,
      Reason: res.Output.Reason ?? null,
      Preview: preview,
    };
  }

  /** Recheck access on Open. A denied or indeterminate authorization consumes the request
   * so callers never turn a permission failure into fallback navigation. */
  public async ResolveSemanticDocument(link: InboxEntityLinkModel, urls?: InboxDocumentUrlProvider) {
    const card = await this.ResolveHovercard(link);
    if (!card.Allowed) return { Allowed: false, Item: null };
    try {
      return { Allowed: true, Item: await LoadInboxDocumentPreview(this.provider, card, urls) };
    } catch {
      // Unsupported formats, expired URLs and CORS limitations can use the authorized native viewer.
      return { Allowed: true, Item: null };
    }
  }

  /** Persist inline Quick Edit updates for a linked entity record under the signed-in principal. */
  public async SaveRecordPreview(
    request: InboxRecordPreviewSaveRequest,
  ): Promise<InboxRecordPreviewSaveResult> {
    // F-2: Strictly fail closed when CurrentUser is missing.
    const currentUser = this.provider.CurrentUser;
    if (!currentUser) {
      return { Success: false, ErrorMessage: 'Signed-in user context is required to edit this record.' };
    }

    // F-3: Resolve target entity from Link.EntityID and verify Summary matches Link.
    const entityInfo = this.resolveEntityInfoById(request.Link.EntityID, request.Link.EntityName);
    if (!entityInfo) {
      return { Success: false, ErrorMessage: 'Entity metadata is unavailable.' };
    }
    if (
      !InboxRecordKeysEqual(request.Link.RecordID, request.Summary.RecordID) ||
      !InboxEntityKeysEqual(entityInfo.Name, request.Summary.EntityName)
    ) {
      return { Success: false, ErrorMessage: 'Preview target does not match the linked record.' };
    }

    const userPerms = entityInfo.GetUserPermisions(currentUser);
    if (entityInfo.AllowUpdateAPI === false || userPerms?.CanUpdate !== true) {
      return { Success: false, ErrorMessage: 'You do not have permission to edit this record.' };
    }

    const entries = Object.entries(request.UpdatedFields);
    if (entries.length === 0) {
      return { Success: false, ErrorMessage: 'No editable changes were provided.' };
    }

    // F-2: Validate EVERY field (existence, quick-editability, and FLS CanUpdate) BEFORE loading or setting any value.
    const validatedUpdates: Array<{ Name: string; Value: string | number | boolean | null }> = [];
    for (const [fieldName, rawValue] of entries) {
      const fieldMeta = entityInfo.Fields.find((f) => f.Name === fieldName);
      if (!fieldMeta) {
        return { Success: false, ErrorMessage: `Unknown field "${fieldName}" cannot be edited.` };
      }
      if (!IsPreviewFieldQuickEditable(fieldMeta, true)) {
        return {
          Success: false,
          ErrorMessage: `Field "${fieldMeta.DisplayNameOrName}" is not quick-editable.`,
        };
      }
      if (
        entityInfo.FieldLevelSecurityApplies &&
        fieldMeta.GetUserFieldPermissions(currentUser, true)?.CanUpdate !== true
      ) {
        return {
          Success: false,
          ErrorMessage: `You do not have permission to edit ${fieldMeta.DisplayNameOrName}.`,
        };
      }
      const coerced =
        typeof rawValue === 'string'
          ? CoercePreviewDraftValue(rawValue, fieldMeta)
          : rawValue;
      validatedUpdates.push({ Name: fieldMeta.Name, Value: coerced });
    }

    let pk: CompositeKey;
    try {
      pk = CompositeKey.FromURLSegment(entityInfo, request.Link.RecordID.trim());
    } catch {
      return { Success: false, ErrorMessage: 'Invalid record identifier.' };
    }

    try {
      const record = await this.provider.GetEntityObject<BaseEntity>(entityInfo.Name, currentUser);
      const loaded = await record.InnerLoad(pk);
      if (!loaded) {
        return {
          Success: false,
          ErrorMessage: record.LatestResult?.Message || 'Could not load target record for editing.',
        };
      }

      for (const update of validatedUpdates) {
        // Entity and field names are dynamic at runtime in universal record previews.
        record.Set(update.Name, update.Value);
      }

      const saved = await record.Save();
      if (!saved) {
        return {
          Success: false,
          ErrorMessage: record.LatestResult?.Message || 'Failed to save record changes.',
        };
      }

      const refreshed = await this.buildPrincipalRecordPreview(
        entityInfo,
        request.Link.RecordID,
        request.Summary.Title,
      );
      return { Success: true, Preview: refreshed };
    } catch (error) {
      return {
        Success: false,
        ErrorMessage: error instanceof Error ? error.message : 'Unexpected error while saving.',
      };
    }
  }

  private resolveEntityInfoById(entityID?: string | null, fallbackName?: string | null): EntityInfo | null {
    const entities = this.provider.Entities;
    if (entityID?.trim() && Array.isArray(entities)) {
      const byId = entities.find((e) => UUIDsEqual(e.ID, entityID));
      if (byId) return byId;
    }
    const trimmedName = fallbackName?.trim() ?? '';
    if (!trimmedName) return null;
    const byName = this.provider.EntityByName?.(trimmedName);
    if (byName) {
      if (entityID?.trim() && byName.ID && !UUIDsEqual(byName.ID, entityID)) {
        return null;
      }
      return byName;
    }
    if (Array.isArray(entities)) {
      const byCaseInsensitiveName = entities.find((e) => InboxEntityKeysEqual(e.Name, trimmedName));
      if (byCaseInsensitiveName) {
        if (entityID?.trim() && byCaseInsensitiveName.ID && !UUIDsEqual(byCaseInsensitiveName.ID, entityID)) {
          return null;
        }
        return byCaseInsensitiveName;
      }
    }
    return null;
  }

  private async buildPrincipalRecordPreview(
    entityInfo: EntityInfo,
    recordID: string,
    displayName: string,
  ): Promise<RecordPreviewData | null> {
    if (!recordID.trim()) {
      return null;
    }

    let pk: CompositeKey;
    try {
      pk = CompositeKey.FromURLSegment(entityInfo, recordID.trim());
    } catch {
      return null;
    }

    const candidateFields: EntityFieldInfo[] = SelectPreviewCandidateFields(entityInfo);
    const fieldNamesToFetch = new Set<string>();
    for (const pkField of entityInfo.PrimaryKeys) {
      fieldNamesToFetch.add(pkField.Name);
    }
    if (entityInfo.NameField) {
      fieldNamesToFetch.add(entityInfo.NameField.Name);
    }
    for (const field of candidateFields) {
      fieldNamesToFetch.add(field.Name);
      if (field.RelatedEntityNameFieldMap) {
        fieldNamesToFetch.add(field.RelatedEntityNameFieldMap);
      }
    }

    try {
      const rv = RunView.FromMetadataProvider(this.provider);
      const result = await rv.RunView<Record<string, unknown>>({
        EntityName: entityInfo.Name,
        ExtraFilter: pk.ToWhereClause(),
        Fields: Array.from(fieldNamesToFetch),
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
      });
      const row = result.Success && result.Results?.length > 0 ? result.Results[0] : null;
      if (!row) {
        return null;
      }
      const currentUser = this.provider.CurrentUser;
      const canUpdate =
        entityInfo.AllowUpdateAPI !== false &&
        Boolean(currentUser && entityInfo.GetUserPermisions(currentUser)?.CanUpdate === true);
      const preview = BuildRecordPreviewData<EntityFieldInfo>(
        {
          Name: entityInfo.Name,
          DisplayNameOrName: entityInfo.DisplayNameOrName,
          Icon: entityInfo.Icon,
          Fields: entityInfo.Fields,
          NameField: entityInfo.NameField,
          AllowUpdateAPI: entityInfo.AllowUpdateAPI,
          UserPermissions: { CanUpdate: canUpdate },
        },
        recordID.trim(),
        row,
        displayName,
        candidateFields,
        {
          IsWide: (field, value) => IsPreviewFieldWide(field, value),
          IsQuickEditable: (field, allowed) =>
            IsPreviewFieldQuickEditable(field, allowed) &&
            (!field ||
              !entityInfo.FieldLevelSecurityApplies ||
              (Boolean(currentUser) && field.GetUserFieldPermissions(currentUser!, true)?.CanUpdate === true)),
          ResolveInputType: (field) => ResolvePreviewFieldInputType(field),
          FormatValue: (value, field) => FormatPreviewFieldValue(value, field),
        },
      );
      return {
        ...preview,
        EntityDisplayName: FormatFriendlyInboxEntityDisplayName(preview.EntityDisplayName),
      };
    } catch {
      return null;
    }
  }

  /** Record owner-scoped Confirm / Dismiss / Correct feedback on an entity link. */
  public async SubmitLinkFeedback(linkID: string, feedback: InboxLinkFeedbackKind): Promise<boolean> {
    const res = await new InboxSubmitLinkFeedbackOperation().Execute(
      { LinkID: linkID, Feedback: feedback },
      { provider: this.provider },
    );
    return Boolean(res.Success && res.Output?.Success);
  }

  /** Load Stage 1 + Stage 2 Decision Model Related Context for an Inbox thread (`Graph.GetRelatedContext`). */
  public async GetRelatedContextForThread(
    threadID: string,
    options?: { BypassCache?: boolean },
  ): Promise<InboxRelatedContextLoadResult> {
    const res = await new GraphGetRelatedContextOperation().Execute(
      {
        SourceEntityName: 'MJ: Inbox Threads',
        SourceRecordID: threadID,
        ContributorKey: 'Inbox',
        BypassCache: options?.BypassCache ?? false,
      },
      { provider: this.provider },
    );
    const out = res.Output;
    if (!res.Success || !out) {
      return {
        Success: false,
        Items: [],
        ErrorMessage: res.ErrorMessage || 'Failed to load related context.',
      };
    }
    // Map server DTO items explicitly field-by-field so contract drift is caught at compile time (zero unsafe casts).
    const mappedItems: RelatedContextPanelItem[] = (out.Items ?? []).map((item) => {
      const resolvedEntityID =
        item.TargetKind === 'ExternalStorageFile'
          ? item.EntityID
          : item.EntityID?.trim() || this.resolveEntityInfoById(item.EntityID, item.EntityName)?.ID;
      return {
        Key: item.Key,
        EntityName: item.EntityName,
        RecordID: item.RecordID,
        EntityID: resolvedEntityID,
        Title: item.Title,
        Snippet: item.Snippet ?? '',
        TargetKind: item.TargetKind,
        RelationType: item.RelationType,
        Section: item.Section,
        EpistemicTier: item.EpistemicTier,
        Confidence: item.Confidence,
        Rationale: item.Rationale ?? '',
        IsConfirmed: item.IsConfirmed,
        IsPrivate: item.IsPrivate,
        SourceLanes: Array.isArray(item.SourceLanes) ? [...item.SourceLanes] : [],
        EntityIcon: item.EntityIcon ?? null,
        EntityDisplayName: item.EntityDisplayName,
        GraphID: item.GraphID ?? null,
        GraphName: item.GraphName ?? null,
        StorageAccountID: item.StorageAccountID ?? null,
        StorageObjectID: item.StorageObjectID ?? null,
        StoragePath: item.StoragePath ?? null,
        StorageContentType: item.StorageContentType ?? null,
        EdgeID: item.EdgeID ?? null,
        EdgeTypeName: item.EdgeTypeName ?? null,
        Weight: item.Weight ?? null,
        ContributorKey: item.ContributorKey ?? null,
      };
    });
    return {
      Success: out.Success,
      Items: mappedItems,
      ClassifierModelUsed: out.ClassifierModelUsed,
      FilteredNoiseCount: out.FilteredNoiseCount,
      ErrorMessage: out.ErrorMessage,
    };
  }

  /** Promote a Related Context item to a locked directed Approved edge (`Graph.ConfirmRelatedContext`). */
  public async ConfirmRelatedContextForThread(
    threadID: string,
    request: RelatedContextConfirmRequest,
  ): Promise<RelatedContextConfirmResult> {
    const { Item, EdgeTypeName } = request;
    const res = await new GraphConfirmRelatedContextOperation().Execute(
      {
        SourceEntityName: 'MJ: Inbox Threads',
        SourceRecordID: threadID,
        TargetEntityName: Item.EntityName,
        TargetRecordID: Item.RecordID,
        TargetKind: Item.TargetKind,
        EdgeTypeName,
        Title: Item.Title,
        Rationale: Item.Rationale,
        Confidence: Item.Confidence,
        StorageAccountID: Item.StorageAccountID ?? undefined,
        StorageObjectID: Item.StorageObjectID ?? undefined,
        StoragePath: Item.StoragePath ?? undefined,
        StorageContentType: Item.StorageContentType ?? undefined,
        ContributorKey: Item.ContributorKey ?? 'Inbox',
        SourceLanes: [...Item.SourceLanes],
      },
      { provider: this.provider },
    );
    const out = res.Output;
    return {
      Success: Boolean(res.Success && out?.Success),
      EdgeID: out?.EdgeID ?? null,
      EdgeTypeName: out?.EdgeTypeName ?? EdgeTypeName,
      Weight: out?.Weight ?? 1.0,
      ErrorMessage: out?.ErrorMessage ?? res.ErrorMessage,
    };
  }

  /** Persist a Status = 'Rejected', Weight = 0.0 dismissal edge (`Graph.DismissRelatedContext`). */
  public async DismissRelatedContextForThread(
    threadID: string,
    request: RelatedContextDismissRequest,
  ): Promise<RelatedContextDismissResult> {
    const { Item, Reason } = request;
    const res = await new GraphDismissRelatedContextOperation().Execute(
      {
        SourceEntityName: 'MJ: Inbox Threads',
        SourceRecordID: threadID,
        TargetEntityName: Item.EntityName,
        TargetRecordID: Item.RecordID,
        TargetKind: Item.TargetKind,
        Title: Item.Title,
        Reason,
        StorageAccountID: Item.StorageAccountID ?? undefined,
        StorageObjectID: Item.StorageObjectID ?? undefined,
        StoragePath: Item.StoragePath ?? undefined,
        ContributorKey: Item.ContributorKey ?? 'Inbox',
      },
      { provider: this.provider },
    );
    const out = res.Output;
    return {
      Success: Boolean(res.Success && out?.Success),
      ErrorMessage: out?.ErrorMessage ?? res.ErrorMessage,
    };
  }

  /** Attach thread/message as Private Link or redacted Shared Snapshot. */
  public async AttachToRecord(
    submission: InboxAttachSubmission,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const res = await new InboxAttachToRecordOperation().Execute(
      {
        ThreadID: submission.ThreadID,
        MessageID: submission.MessageID ?? undefined,
        TargetEntityID: submission.TargetEntityID,
        TargetRecordID: submission.TargetRecordID,
        Mode: submission.Mode,
        SinkDriverClass: submission.SinkDriverClass,
        RedactionSpansJSON: JSON.stringify(submission.RedactionSpans),
        AcknowledgeWarnings: submission.AcknowledgeWarnings,
      },
      { provider: this.provider },
    );
    return {
      Success: Boolean(res.Success && res.Output?.Success),
      ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage,
    };
  }

  /**
   * Save a deterministic Inbox rule using the exact server `InboxRuleConditions` / `InboxRuleActions` JSON
   * and return the server-persisted `RuleID`.
   */
  public async SaveRule(rule: InboxRuleModel): Promise<InboxRuleSaveResult> {
    const { ConditionsJSON, ActionsJSON } = RuleModelToServerJson(rule);
    const res = await new InboxSaveRuleOperation().Execute(
      {
        RuleID: rule.ID.startsWith('rule-') ? undefined : rule.ID,
        Name: rule.Name,
        Scope: rule.Scope,
        Priority: rule.Priority,
        ConditionsJSON,
        ActionsJSON,
        IsActive: rule.IsActive,
      },
      { provider: this.provider },
    );
    const ok = Boolean(res.Success && res.Output?.Success);
    return {
      Success: ok,
      RuleID: ok ? (res.Output?.RuleID ?? (rule.ID.startsWith('rule-') ? null : rule.ID)) : null,
      ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage ?? null,
    };
  }

  /**
   * Update (or create once) the user's `ScopeLevel = 'User'` governance policy row,
   * returning the server-resolved effective policy + tier locks + persisted `UserPolicyID`.
   */
  public async SaveGovernance(
    patch: Partial<InboxGovernancePolicyModel>,
    existingUserPolicyID?: string | null,
    existingAppliedPolicyIDs: ReadonlyArray<string> = [],
  ): Promise<InboxGovernanceSaveResult> {
    const hasPolicyChanges =
      patch.AllowExternalAutoSend !== undefined ||
      patch.AllowInternalAutoSend !== undefined ||
      patch.AllowAgentDrafting !== undefined ||
      patch.RequireApprovalForExternal !== undefined ||
      patch.MaxAutoSendsPerHour !== undefined ||
      patch.UndoWindowSeconds !== undefined ||
      patch.ReadDwellMs !== undefined ||
      patch.BusyChatCollapseThreshold !== undefined ||
      patch.BodyRetentionDays !== undefined ||
      patch.EnableAITriage !== undefined ||
      patch.DefaultTriagePromptID !== undefined ||
      patch.DefaultDraftPromptID !== undefined ||
      patch.DefaultEntityLinkPromptID !== undefined;
    if (!hasPolicyChanges) {
      return {
        Success: true,
        Governance: null,
      };
    }

    const opInput: InboxSaveGovernancePolicyInput = {
      ...(existingUserPolicyID ? { PolicyID: existingUserPolicyID } : {}),
      Name: 'User Inbox Governance Settings',
      ScopeLevel: 'User',
      ...(patch.AllowExternalAutoSend !== undefined ? { AllowExternalAutoSend: patch.AllowExternalAutoSend } : {}),
      ...(patch.AllowInternalAutoSend !== undefined ? { AllowInternalAutoSend: patch.AllowInternalAutoSend } : {}),
      ...(patch.AllowAgentDrafting !== undefined ? { AllowAgentDrafting: patch.AllowAgentDrafting } : {}),
      ...(patch.RequireApprovalForExternal !== undefined ? { RequireApprovalForExternal: patch.RequireApprovalForExternal } : {}),
      ...(patch.MaxAutoSendsPerHour !== undefined ? { MaxAutoSendsPerHour: patch.MaxAutoSendsPerHour } : {}),
      ...(patch.UndoWindowSeconds !== undefined ? { UndoWindowSeconds: patch.UndoWindowSeconds } : {}),
      ...(patch.ReadDwellMs !== undefined ? { ReadDwellMs: patch.ReadDwellMs } : {}),
      ...(patch.BusyChatCollapseThreshold !== undefined ? { BusyChatCollapseThreshold: patch.BusyChatCollapseThreshold } : {}),
      ...(patch.BodyRetentionDays !== undefined ? { BodyRetentionDays: patch.BodyRetentionDays } : {}),
      ...(patch.EnableAITriage !== undefined ? { EnableAITriage: patch.EnableAITriage } : {}),
      ...(patch.DefaultTriagePromptID !== undefined ? { DefaultTriagePromptID: patch.DefaultTriagePromptID } : {}),
      ...(patch.DefaultDraftPromptID !== undefined ? { DefaultDraftPromptID: patch.DefaultDraftPromptID } : {}),
      ...(patch.DefaultEntityLinkPromptID !== undefined ? { DefaultEntityLinkPromptID: patch.DefaultEntityLinkPromptID } : {}),
    };
    const res = await new InboxSaveGovernancePolicyOperation().Execute(opInput, { provider: this.provider });
    if (!res.Success || !res.Output?.Success) {
      return {
        Success: false,
        ErrorMessage: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Failed to save governance settings.',
      };
    }

    const persistedPolicyID = res.Output.PolicyID ?? existingUserPolicyID ?? null;
    const appliedIds = persistedPolicyID && !existingAppliedPolicyIDs.some((id) => UUIDsEqual(id, persistedPolicyID))
      ? [...existingAppliedPolicyIDs, persistedPolicyID]
      : [...existingAppliedPolicyIDs];

    const resolvedGovernance = res.Output.EffectivePolicyJSON
      ? this.mapGovernance(
          res.Output.EffectivePolicyJSON,
          res.Output.LockedByTierJSON,
          JSON.stringify(appliedIds),
          persistedPolicyID,
        )
      : null;

    return {
      Success: true,
      Governance: resolvedGovernance,
    };
  }

  /**
   * Load redacted Shared Snapshots attached to an MJ business record for `<mj-inbox-record-timeline>`.
   * Maps strictly from server `SharedSnapshotSummary` fields without inventing fallback values.
   */
  public async ListSnapshotsForRecord(
    entityName: string,
    recordID: string,
  ): Promise<{ Allowed: boolean; Items: InboxRecordTimelineItem[]; Reason?: string }> {
    const entity = this.provider.EntityByName(entityName);
    if (!entity) {
      return { Allowed: false, Items: [], Reason: `Entity '${entityName}' not found in metadata.` };
    }
    const res = await new InboxListSnapshotsForRecordOperation().Execute(
      { TargetEntityID: entity.ID, TargetRecordID: recordID },
      { provider: this.provider },
    );
    if (!res.Success || !res.Output) {
      return {
        Allowed: false,
        Items: [],
        Reason: res.ErrorMessage ?? 'Failed to load record timeline.',
      };
    }
    const rawItems = safeParseArray<SharedSnapshotSummaryRow>(res.Output.SnapshotsJSON);
    const items: InboxRecordTimelineItem[] = rawItems
      .filter((row) => Boolean(row.LinkID))
      .map((row) => ({
        ID: row.LinkID,
        ThreadID: row.AccessibleThreadID ?? null,
        RedactedSnapshotText: row.RedactedSnapshotText ?? '',
        PromotedAt: row.PromotedAt ?? null,
        SinkDriverClass: row.SinkDriverClass ?? null,
        SinkDisplayName: row.SinkDisplayName ?? null,
        SinkRecordID: row.SinkRecordID ?? null,
        RedactionCount: typeof row.RedactionCount === 'number' ? row.RedactionCount : 0,
        PreflightWarnings: safeParseArray<string>(row.PreflightWarningsJSON),
      }));
    return { Allowed: res.Output.Allowed, Items: items, Reason: res.Output.Reason };
  }

  /**
   * Provider-scoped smart recipient autocomplete.
   * When `accountID` is provided, invokes `Inbox.SearchRecipients` (recent frequent correspondents +
   * provider directory + MJ Core Users/Contacts, strictly RLS+FLS scoped) with a short-lived client
   * cache keyed by `(user, accountID, query)`, and falls back gracefully to local `RunView` search.
   */
  public async SearchRecipientCandidates(
    query: string,
    internalDomains: ReadonlyArray<string>,
    accountID?: string | null,
  ): Promise<InboxRecipientCandidate[]> {
    const trimmed = query.trim();
    const cleanedAccountId = accountID?.trim() || null;

    if (cleanedAccountId) {
      const userId = this.provider.CurrentUser?.ID?.trim().toLowerCase() ?? 'anon';
      const cacheKey = `${userId}::${cleanedAccountId.toLowerCase()}::${trimmed.toLowerCase()}`;
      const cached = clientRecipientSearchCache.Get(cacheKey);
      if (cached) {
        return cached.map((c) => ({ ...c }));
      }
      try {
        const res = await new InboxSearchRecipientsClientOperation().Execute(
          {
            AccountID: cleanedAccountId,
            Query: trimmed,
            Limit: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          },
          { provider: this.provider },
        );
        if (res.Success && res.Output?.Success && res.Output.CandidatesJSON) {
          const parsed = safeParseArray<InboxRecipientCandidate>(res.Output.CandidatesJSON);
          clientRecipientSearchCache.Set(
            cacheKey,
            parsed.map((c) => ({ ...c })),
          );
          return parsed;
        }
      } catch {
        // Fall through cleanly to local RunView fallback when remote op is unavailable.
      }
    }

    if (!trimmed) return [];
    const escaped = escapeAdapterLikePattern(trimmed);
    const rv = RunView.FromMetadataProvider(this.provider);
    const out: InboxRecipientCandidate[] = [];
    const seen = new Set<string>();

    const pushCandidate = (cand: InboxRecipientCandidate): void => {
      const key = cand.Address.trim().toLowerCase();
      if (!key || !key.includes('@') || seen.has(key)) return;
      seen.add(key);
      out.push(cand);
    };

    // 1. MJ: Users
    if (this.provider.EntityByName('MJ: Users')) {
      const users = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>(
        {
          EntityName: 'MJ: Users',
          ExtraFilter: `IsActive = 1 AND (Name LIKE '%${escaped}%' ESCAPE '\\' OR Email LIKE '%${escaped}%' ESCAPE '\\')`,
          MaxRows: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          Fields: ['ID', 'Name', 'Email'],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (users.Success) {
        for (const u of users.Results) {
          if (!u.Email) continue;
          pushCandidate({
            ID: `user:${u.ID}`,
            Name: u.Name,
            Address: u.Email,
            Organization: 'MemberJunction Users',
            EntityName: 'MJ: Users',
            IsExternal: isExternalAddress(u.Email, internalDomains),
            Source: 'Directory',
          });
        }
      }
    }

    // 2. MJ: Employees
    if (this.provider.EntityByName('MJ: Employees')) {
      const emps = await rv.RunView<Pick<MJEmployeeEntity, 'ID' | 'FirstName' | 'LastName' | 'Email' | 'Title'>>(
        {
          EntityName: 'MJ: Employees',
          ExtraFilter: `Active = 1 AND (FirstName LIKE '%${escaped}%' ESCAPE '\\' OR LastName LIKE '%${escaped}%' ESCAPE '\\' OR Email LIKE '%${escaped}%' ESCAPE '\\')`,
          MaxRows: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          Fields: ['ID', 'FirstName', 'LastName', 'Email', 'Title'],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (emps.Success) {
        for (const e of emps.Results) {
          if (!e.Email) continue;
          const name = [e.FirstName, e.LastName].filter(Boolean).join(' ').trim() || e.Email;
          pushCandidate({
            ID: `emp:${e.ID}`,
            Name: name,
            Address: e.Email,
            Organization: e.Title || 'Employee Directory',
            EntityName: 'MJ: Employees',
            IsExternal: isExternalAddress(e.Email, internalDomains),
            Source: 'Directory',
          });
        }
      }
    }

    // 3. Installed People / Members / Contacts entities (e.g. BizApps Common)
    const peopleEntityNames = [
      'MJ_BizApps_Common: People',
      'People',
      'Members',
      'Contacts',
    ];
    for (const entityName of peopleEntityNames) {
      const entity = this.provider.EntityByName(entityName);
      if (!entity) continue;
      const emailField = entity.Fields.find((f) => f.Name.toLowerCase() === 'email')?.Name;
      if (!emailField) continue;
      const nameField =
        entity.Fields.find((f) => f.Name === 'FullName' || f.Name === 'Name')?.Name ??
        entity.Fields.find((f) => f.Name === 'FirstName')?.Name;
      const pkNames = entity.PrimaryKeys.map((pk) => pk.Name);
      if (pkNames.length === 0) continue;
      const filterParts = [`${emailField} LIKE '%${escaped}%' ESCAPE '\\'`];
      if (nameField) filterParts.push(`${nameField} LIKE '%${escaped}%' ESCAPE '\\'`);
      const rows = await rv.RunView<Record<string, string | null>>(
        {
          EntityName: entity.Name,
          ExtraFilter: `(${filterParts.join(' OR ')})`,
          MaxRows: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          Fields: [...pkNames, emailField, ...(nameField ? [nameField] : [])],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (rows.Success) {
        for (const row of rows.Results) {
          const email = row[emailField];
          const id = buildRowKeyString(pkNames, row);
          if (!email || !id) continue;
          pushCandidate({
            ID: `${entity.Name}:${id}`,
            Name: (nameField && row[nameField]) || email,
            Address: email,
            Organization: entity.DisplayNameOrName,
            EntityName: entity.Name,
            IsExternal: isExternalAddress(email, internalDomains),
          });
        }
      }
    }

    // 4. Installed Organizations / MJ: Companies matching domain/name
    const orgEntityNames = ['MJ_BizApps_Common: Organizations', 'Organizations', 'MJ: Companies'];
    for (const entityName of orgEntityNames) {
      const entity = this.provider.EntityByName(entityName);
      if (!entity) continue;
      const pkNames = entity.PrimaryKeys.map((pk) => pk.Name);
      if (pkNames.length === 0) continue;
      const emailField = entity.Fields.find((f) => f.Name.toLowerCase() === 'email')?.Name;
      const domainField = entity.Fields.find((f) => f.Name.toLowerCase() === 'domain')?.Name;
      if (!emailField && !domainField) continue;
      const filterParts = [`Name LIKE '%${escaped}%'`];
      if (emailField) filterParts.push(`${emailField} LIKE '%${escaped}%'`);
      if (domainField) filterParts.push(`${domainField} LIKE '%${escaped}%'`);
      const fields = [...pkNames, 'Name'];
      if (emailField) fields.push(emailField);
      if (domainField) fields.push(domainField);
      const rows = await rv.RunView<Record<string, string | null>>(
        {
          EntityName: entity.Name,
          ExtraFilter: `(${filterParts.join(' OR ')})`,
          MaxRows: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          Fields: fields,
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (rows.Success) {
        for (const row of rows.Results) {
          const id = buildRowKeyString(pkNames, row);
          const name = row['Name'];
          const addr = (emailField && row[emailField]) || (domainField && row[domainField] ? `info@${row[domainField]}` : '');
          if (!id || !name || !addr) continue;
          pushCandidate({
            ID: `${entity.Name}:${id}`,
            Name: name,
            Address: addr,
            Organization: entity.DisplayNameOrName,
            EntityName: entity.Name,
            IsExternal: isExternalAddress(addr, internalDomains),
          });
        }
      }
    }

    return out;
  }

  /** Search eligible MJ business records via `RunView.FromMetadataProvider` for Attach-to-Record modal. */
  public async SearchPromotionTargets(query: string): Promise<InboxPromotionTargetModel[]> {
    const trimmed = query.trim();
    const escaped = trimmed ? EscapeSQLString(trimmed) : '';
    const rv = RunView.FromMetadataProvider(this.provider);
    const candidateEntityNames = [
      'MJ: Projects',
      'MJ_BizApps_Common: Organizations',
      'MJ_BizApps_Common: People',
      'Organizations',
      'People',
      'Members',
      'Contacts',
      'Accounts',
      'MJ: Companies',
      'MJ: Employees',
      'MJ: Users',
    ];
    const results: InboxPromotionTargetModel[] = [];
    const seen = new Set<string>();
    const currentUser = this.provider.CurrentUser;

    for (const name of candidateEntityNames) {
      const entity = this.provider.EntityByName(name);
      if (!entity) continue;
      const pkNames = entity.PrimaryKeys.map((pk) => pk.Name);
      if (pkNames.length === 0) continue;
      const displayField =
        entity.ReadableNameField(currentUser)?.Name ??
        entity.Fields.find(
          (f) => PROMOTION_FALLBACK_NAME_FIELDS.has(f.Name) && entity.IsFieldReadableByUser(f.Name, currentUser),
        )?.Name;
      if (!displayField) continue;

      const res = await rv.RunView<Record<string, string | null>>(
        {
          EntityName: entity.Name,
          ExtraFilter: escaped ? `${displayField} LIKE '%${escaped}%'` : undefined,
          OrderBy: `${displayField} ASC`,
          MaxRows: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          Fields: [...pkNames, displayField],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (!res.Success) continue;
      for (const row of res.Results) {
        const recordID = buildRowKeyString(pkNames, row);
        const displayName = row[displayField];
        if (!recordID || !displayName) continue;
        const key = `${entity.ID.toLowerCase()}:${recordID.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          EntityID: entity.ID,
          EntityName: entity.Name,
          RecordID: recordID,
          DisplayName: displayName,
        });
      }
    }

    return results;
  }

  private buildListThreadsInput(
    view: InboxViewKey,
    channelTypeID: string | null,
    startRow = 0,
    limit = DEFAULT_INBOX_PAGE_SIZE,
    hasAttachmentsOnly = false,
    accountID: string | null = null,
  ) {
    return {
      ChannelTypeID: channelTypeID ?? undefined,
      AccountID: accountID ?? undefined,
      Status:
        view === 'archive'
          ? 'Archived'
          : view === 'trash'
            ? 'Trash'
            : view === 'snoozed'
              ? 'Snoozed'
              : view === 'inbox' ||
                  view === 'needsReply' ||
                  view === 'needsYou' ||
                  view === 'unread' ||
                  view === 'notifications'
                ? 'Open'
                : undefined,
      NeedsReplyOnly: view === 'needsReply' || view === 'needsYou' ? true : undefined,
      UnreadOnly: view === 'unread' ? true : undefined,
      StarredOnly: view === 'starred' ? true : undefined,
      HasSentOnly: view === 'sent' ? true : undefined,
      HasAttachmentsOnly: view === 'attachments' || hasAttachmentsOnly ? true : undefined,
      StartRow: startRow > 0 ? startRow : undefined,
      Limit: view === 'notifications' ? 1 : limit,
    };
  }

  private indexAccountsAndChannels(
    accounts: ReadonlyArray<InboxAccountModel>,
    channelTypes: ReadonlyArray<InboxChannelTypeModel>,
  ): {
    accountById: UUIDMap<InboxAccountModel>;
    channelById: UUIDMap<InboxChannelTypeModel>;
  } {
    const channelById = new UUIDMap<InboxChannelTypeModel>();
    for (const ch of channelTypes) {
      channelById.Set(ch.ID, ch);
    }
    const accountById = new UUIDMap<InboxAccountModel>();
    for (const acct of accounts) {
      accountById.Set(acct.ID, acct);
    }
    return { accountById, channelById };
  }

  private indexThreadSummaries(json: string | undefined): UUIDMap<InboxThreadSummaryRow> {
    const map = new UUIDMap<InboxThreadSummaryRow>();
    for (const summary of safeParseArray<InboxThreadSummaryRow>(json)) {
      if (summary.ThreadID) {
        map.Set(summary.ThreadID, summary);
      }
    }
    return map;
  }

  private applyGetThreadPayload(
    thread: InboxThreadModel,
    output: {
      ThreadJSON?: string;
      MessagesJSON?: string;
      LinksJSON?: string;
      ReanchoredLinksJSON?: string;
      TagsJSON?: string;
      AudienceHash?: string;
      ReactionCapabilitiesJSON?: string;
      AudienceRecipientsJSON?: string;
      ChannelIconUrl?: string | null;
      ThreadAvatarUrl?: string | null;
    },
    accounts: ReadonlyArray<InboxAccountModel>,
    internalDomains: ReadonlyArray<string>,
  ): InboxThreadModel {
    const rawThread = safeParseRecord<InboxThreadRow | null>(output.ThreadJSON, null);
    const rawMessages = safeParseArray<InboxMessageRow>(output.MessagesJSON);
    const rawLinks = safeParseArray<InboxEntityLinkRow>(output.LinksJSON);
    const reanchoredRows = safeParseArray<ReanchoredInboxLinkRow>(output.ReanchoredLinksJSON);
    const tags = safeParseArray<string>(output.TagsJSON);

    const reanchoredByLinkId = new UUIDMap<ReanchoredInboxLinkRow>();
    for (const item of reanchoredRows) {
      if (item.LinkID) {
        reanchoredByLinkId.Set(item.LinkID, item);
      }
    }

    const threadIsExternal = Boolean(rawThread?.IsExternalAudience ?? thread.IsExternalAudience);
    const messages = rawMessages
      .filter((m): m is InboxMessageRow => Boolean(m && typeof m === 'object' && !Array.isArray(m)))
      .map((m) => this.mapMessageRow(m, threadIsExternal));
    const persistedChatParticipants: InboxParticipantModel[] = [];
    for (let i = rawMessages.length - 1; i >= 0; i--) {
      const rawMsg = rawMessages[i];
      if (!rawMsg || typeof rawMsg !== 'object' || Array.isArray(rawMsg)) continue;
      // R4-M10: Only read chatParticipants from eligible non-draft/sent messages.
      if (rawMsg.IsDraft || rawMsg.MessageKind === 'Draft') continue;
      if (rawMsg.OutboxState && rawMsg.OutboxState !== 'None' && rawMsg.OutboxState !== 'Sent') continue;
      const meta = safeParseRecord<{
        chatParticipants?: Array<unknown>;
      }>(rawMsg.MetadataJSON, {});
      if (Array.isArray(meta.chatParticipants) && meta.chatParticipants.length > 0) {
        for (const item of meta.chatParticipants) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const cp = item as Record<string, unknown>;
          const roleRaw = cp['Role'];
          if (roleRaw === 'BCC') continue;
          const cpAddr = typeof cp['Address'] === 'string' ? cp['Address'].trim() : '';
          const cpName = typeof cp['Name'] === 'string' ? cp['Name'].trim() : '';
          const cpExtId = typeof cp['ExternalUserID'] === 'string' ? cp['ExternalUserID'].trim() : '';
          if (!cpAddr && !cpName && !cpExtId) continue;
          persistedChatParticipants.push({
            Name: cpName || cpAddr || cpExtId,
            Address: cpAddr,
            ExternalUserID: cpExtId || null,
            IsExternal: Boolean(cp['IsExternal']),
            IsSelf: Boolean(cp['IsSelf']),
            Role: roleRaw === 'CC' || roleRaw === 'To' ? roleRaw : 'To',
          });
        }
        if (persistedChatParticipants.length > 0) {
          break;
        }
      }
    }
    const hasRawAudienceRecipientsJson =
      output.AudienceRecipientsJSON !== undefined && output.AudienceRecipientsJSON !== null;
    const parsedAudienceRecipients =
      typeof output.AudienceRecipientsJSON === 'string' && output.AudienceRecipientsJSON.trim().length > 0
        ? safeParseParticipantArrayStrict(output.AudienceRecipientsJSON)
        : { Valid: false, Participants: [] };
    const audienceRecipientsValid =
      parsedAudienceRecipients.Valid && parsedAudienceRecipients.Participants.length > 0;
    const authoritativeAudienceRecipients = audienceRecipientsValid
      ? parsedAudienceRecipients.Participants
      : null;
    // R5-H12: Treat AudienceHash and AudienceRecipients as one paired state value — if the
    // server sent AudienceRecipientsJSON (including empty/malformed JSON) that failed validation,
    // clear BOTH AudienceHash and AudienceRecipients together!
    const authoritativeAudienceHash =
      hasRawAudienceRecipientsJson && !audienceRecipientsValid
        ? null
        : (output.AudienceHash ?? null);
    let latestProvenance: InboxTriageProvenanceModel | null = null;
    let hydratedContainerName: string | null = thread.ContainerName ?? null;
    let hydratedSubContainerName: string | null = thread.SubContainerName ?? null;
    let hydratedContainerDeepLinkUrl: string | null = thread.ContainerDeepLinkUrl ?? null;
    let hydratedWebUrl: string | null = thread.WebUrl ?? null;
    let hydratedExternalOpenMeta: InboxThreadExternalOpenMeta | null = thread.ExternalOpenMeta ?? null;
    let hydratedChannelIconUrl: string | null =
      output.ChannelIconUrl ?? output.ThreadAvatarUrl ?? thread.ChannelIconUrl ?? thread.ThreadAvatarUrl ?? null;
    let hydratedIsDmConversation = false;
    for (let i = rawMessages.length - 1; i >= 0; i--) {
      const rawMsg = rawMessages[i];
      const metaJson = rawMsg?.MetadataJSON;
      if (!metaJson) {
        if (rawMsg?.ProviderMessageID?.trim()) {
          hydratedExternalOpenMeta = MergeInboxExternalOpenMeta(hydratedExternalOpenMeta, {
            ExternalMessageID: rawMsg.ProviderMessageID.trim(),
          });
        }
        continue;
      }
      const metaObj = safeParseRecord<Record<string, unknown>>(metaJson, {});
      const openExtracted = ExtractInboxExternalOpenMetaFromMetadataObject(metaObj, rawMsg?.ProviderMessageID);
      if (!hydratedWebUrl && openExtracted.WebUrl) {
        hydratedWebUrl = openExtracted.WebUrl;
      }
      if (openExtracted.Meta) {
        hydratedExternalOpenMeta = MergeInboxExternalOpenMeta(hydratedExternalOpenMeta, openExtracted.Meta);
      }
      if (!hydratedChannelIconUrl) {
        const rawIcon =
          typeof metaObj['channelIconUrl'] === 'string'
            ? metaObj['channelIconUrl']
            : typeof metaObj['chatIconUrl'] === 'string'
              ? metaObj['chatIconUrl']
              : typeof metaObj['threadAvatarUrl'] === 'string'
                ? metaObj['threadAvatarUrl']
                : null;
        if (rawIcon && (/^https:\/\//i.test(rawIcon.trim()) || /^data:image\/(jpeg|jpg|png|gif|webp|avif);base64,/i.test(rawIcon.trim()))) {
          hydratedChannelIconUrl = rawIcon.trim();
        }
      }
      if (!latestProvenance) {
        const prov = metaObj['triageProvenance'];
        if (prov && typeof prov === 'object' && !Array.isArray(prov)) {
          latestProvenance = prov as InboxTriageProvenanceModel;
        }
      }
      const convKind = typeof metaObj['conversationKind'] === 'string'
        ? metaObj['conversationKind'].trim().toLowerCase()
        : '';
      const legacyDm = convKind === 'im' || convKind === 'mpim';
      const containerMeta = ExtractChannelContainerMetadataFromObject(metaObj);
      if (legacyDm || containerMeta.ConversationModelOverride === 'chat-stream') {
        hydratedIsDmConversation = true;
      } else {
        if (!hydratedContainerName) {
          const legacyContainer =
            (typeof metaObj['teamsTeamName'] === 'string' && metaObj['teamsTeamName'].trim()) ||
            (typeof metaObj['slackTeamName'] === 'string' && metaObj['slackTeamName'].trim()) ||
            null;
          hydratedContainerName = containerMeta.ContainerName ?? legacyContainer;
        }
        if (!hydratedSubContainerName) {
          const legacySub = NormalizeChannelSubContainerName(metaObj['teamsChannelName']);
          hydratedSubContainerName = containerMeta.SubContainerName ?? legacySub;
        }
        if (!hydratedContainerDeepLinkUrl && containerMeta.ContainerDeepLinkUrl) {
          hydratedContainerDeepLinkUrl = containerMeta.ContainerDeepLinkUrl;
        }
      }
    }
    if (!hydratedIsDmConversation && thread.SourceChannelKind === 'Slack') {
      const ptid = (rawThread?.ProviderThreadID ?? '').trim();
      const subj = (rawThread?.Subject ?? thread.Subject ?? '').trim();
      if (
        /^slack-D[A-Z0-9]/i.test(ptid) ||
        /^DM:\s/i.test(subj) ||
        /^Group DM:\s/i.test(subj)
      ) {
        hydratedIsDmConversation = true;
      }
    }

    const entityLinks = rawLinks.map((l) => this.mapEntityLinkRow(l, reanchoredByLinkId.Get(l.ID)));
    const account = accounts.find((a) => UUIDsEqual(a.ID, thread.AccountID));
    const isOrgShared = account?.AccountScope === 'OrgShared';
    const selfAddress = (
      isOrgShared
        ? (this.provider.CurrentUser?.Email ?? '')
        : (account?.AddressOrHandle ?? this.provider.CurrentUser?.Email ?? '')
    )
      .trim()
      .toLowerCase();
    const sendAuthorizedByMsgId = new UUIDMap<string>();
    for (const rawMsg of rawMessages) {
      const authId = (rawMsg as { SendAuthorizedByUserID?: string | null }).SendAuthorizedByUserID;
      if (rawMsg.ID && typeof authId === 'string' && authId.trim()) {
        sendAuthorizedByMsgId.Set(rawMsg.ID, authId.trim());
      }
    }

    const derived = this.deriveThreadMetadataFromMessages(
      messages,
      selfAddress,
      internalDomains,
      thread,
      {
        IsOrgShared: isOrgShared,
        CurrentUserID: this.provider.CurrentUser?.ID ?? null,
        SendAuthorizedByMsgId: sendAuthorizedByMsgId,
      },
    );
    const resolvedSourceKind = resolveThreadSourceChannelKind(
      thread.SourceChannelKind,
      messages,
      rawThread?.ProviderThreadID,
      thread.ChannelDriverClass,
    );
    const resolvedChannelDisplayName = resolveFriendlyThreadChannelDisplayName(
      thread.ChannelDisplayName,
      thread.ChannelDriverClass,
      resolvedSourceKind,
    );
    const hydratedReactionCaps =
      typeof output.ReactionCapabilitiesJSON === 'string' && output.ReactionCapabilitiesJSON.trim()
        ? NormalizeReactionCapabilities(
            safeParseRecord<Record<string, unknown> | null>(output.ReactionCapabilitiesJSON, null),
          )
        : null;
    const effectiveReactionCaps =
      hydratedReactionCaps ??
      (resolvedSourceKind ? account?.ReactionCapabilitiesByChannel?.[resolvedSourceKind] : undefined) ??
      thread.ReactionCapabilities ??
      account?.ReactionCapabilities;

    const latestMessageInvite = [...messages].reverse().find((m) => m.MeetingInvite)?.MeetingInvite ?? null;

    return {
      ...thread,
      ...(latestMessageInvite ? { MeetingInvite: latestMessageInvite } : {}),
      ChannelDisplayName: resolvedChannelDisplayName,
      SourceChannelKind: resolvedSourceKind,
      ...(effectiveReactionCaps
        ? {
            ReactionCapabilities: effectiveReactionCaps,
            SupportsReactions: effectiveReactionCaps.Supported,
          }
        : {}),
      Subject: rawThread && 'Subject' in rawThread ? (rawThread.Subject ?? '') : thread.Subject,
      Snippet: rawThread && 'Snippet' in rawThread ? (rawThread.Snippet ?? '') : thread.Snippet,
      LastActivityAt: rawThread?.LastMessageAt
        ? toIsoString(rawThread.LastMessageAt, thread.LastActivityAt)
        : thread.LastActivityAt,
      Status: rawThread?.Status ? MapThreadStatus(rawThread.Status) : thread.Status,
      IsRead: rawThread ? Boolean(rawThread.IsRead) : thread.IsRead,
      UnreadCount:
        rawThread && typeof rawThread.UnreadCount === 'number'
          ? rawThread.UnreadCount
          : rawThread?.IsRead
            ? 0
            : thread.UnreadCount,
      IsStarred: rawThread ? Boolean(rawThread.IsStarred) : thread.IsStarred,
      NeedsReply: rawThread ? Boolean(rawThread.NeedsReply) : thread.NeedsReply,
      IsExternalAudience: rawThread ? Boolean(rawThread.IsExternalAudience) : thread.IsExternalAudience,
      TriagePriority: rawThread && 'TriagePriority' in rawThread ? (rawThread.TriagePriority ?? null) : (thread.TriagePriority ?? null),
      TriageCategoryName: rawThread && 'TriageCategory' in rawThread ? (rawThread.TriageCategory ?? null) : (thread.TriageCategoryName ?? null),
      TriageSummary: rawThread && 'TriageSummary' in rawThread ? (rawThread.TriageSummary ?? null) : (thread.TriageSummary ?? null),
      TriagePromptRunID: rawThread && 'TriagePromptRunID' in rawThread ? (rawThread.TriagePromptRunID ?? null) : (thread.TriagePromptRunID ?? null),
      TriageProvenance: latestProvenance,
      PromotionState: rawThread?.PromotionState ?? thread.PromotionState,
      MessageCount: rawThread?.MessageCount ?? (messages.length || thread.MessageCount),
      SenderName: derived.SenderName,
      SenderAddress: derived.SenderAddress,
      SenderExternalUserID: derived.SenderExternalUserID,
      LastMessageDirection: derived.LastMessageDirection,
      LastMessageSenderName: derived.LastMessageSenderName,
      LastMessageSenderAddress: derived.LastMessageSenderAddress,
      LastMessageIsCurrentUser: derived.LastMessageIsCurrentUser,
      Participants: persistedChatParticipants.length > 0 ? persistedChatParticipants : derived.Participants,
      HasSentMessage: derived.HasSentMessage,
      AttachmentCount: derived.AttachmentCount,
      MessagesPerHour: derived.MessagesPerHour,
      MentionsCurrentUser: derived.MentionsCurrentUser,
      Messages: messages,
      EntityLinks: entityLinks,
      Tags: tags.length > 0 ? tags : thread.Tags,
      AudienceHash: authoritativeAudienceHash,
      AudienceRecipients: authoritativeAudienceRecipients,
      ...(hydratedChannelIconUrl
        ? { ChannelIconUrl: hydratedChannelIconUrl, ThreadAvatarUrl: hydratedChannelIconUrl }
        : {}),
      ...(!hydratedIsDmConversation && hydratedContainerName
        ? { ContainerName: hydratedContainerName }
        : {}),
      ...(!hydratedIsDmConversation && hydratedSubContainerName
        ? { SubContainerName: hydratedSubContainerName }
        : {}),
      ...(!hydratedIsDmConversation && hydratedContainerDeepLinkUrl
        ? { ContainerDeepLinkUrl: hydratedContainerDeepLinkUrl }
        : {}),
      ...(rawThread?.ProviderThreadID?.trim()
        ? { ProviderThreadID: rawThread.ProviderThreadID.trim() }
        : thread.ProviderThreadID
          ? { ProviderThreadID: thread.ProviderThreadID }
          : {}),
      ...(hydratedWebUrl || hydratedContainerDeepLinkUrl
        ? { WebUrl: hydratedWebUrl ?? hydratedContainerDeepLinkUrl }
        : {}),
      ...(hydratedExternalOpenMeta
        ? {
            ExternalOpenMeta: hydratedIsDmConversation
              ? { ...hydratedExternalOpenMeta, IsDirectMessage: true }
              : hydratedExternalOpenMeta,
          }
        : hydratedIsDmConversation
          ? { ExternalOpenMeta: { IsDirectMessage: true } }
          : {}),
      ...(hydratedIsDmConversation
        ? {
            Capabilities: {
              ...(thread.Capabilities ?? {
                Shape: thread.ChannelShape,
                SupportsRichHtml: false,
                SupportsThreads: true,
                SupportsAttachments: true,
                ReadStateMode: 'Bidirectional' as const,
                CachePolicy: 'EncryptedBodyCache' as const,
                ExternalAudienceAware: true,
              }),
              ConversationModel: 'chat-stream' as const,
            },
          }
        : {}),
      IsHydrated: true,
      HydrationError: null,
    };
  }

  private deriveThreadMetadataFromMessages(
    messages: ReadonlyArray<InboxMessageModel>,
    selfAddressLower: string,
    internalDomains: ReadonlyArray<string>,
    fallback: InboxThreadModel,
    ownership?: {
      IsOrgShared: boolean;
      CurrentUserID: string | null;
      SendAuthorizedByMsgId: UUIDMap<string>;
    },
  ): {
    SenderName: string;
    SenderAddress: string;
    SenderExternalUserID: string | null;
    LastMessageDirection: 'Inbound' | 'Outbound' | null;
    LastMessageSenderName: string | null;
    LastMessageSenderAddress: string | null;
    LastMessageIsCurrentUser: boolean | null;
    Participants: InboxParticipantModel[];
    HasSentMessage: boolean;
    AttachmentCount: number;
    MessagesPerHour: number;
    MentionsCurrentUser: boolean;
  } {
    if (messages.length === 0) {
      return {
        SenderName: ResolveThreadDisplaySenderName(
          fallback.SenderName,
          fallback.SenderAddress,
          fallback.Subject,
        ),
        SenderAddress: fallback.SenderAddress,
        SenderExternalUserID: fallback.SenderExternalUserID ?? null,
        LastMessageDirection: fallback.LastMessageDirection ?? null,
        LastMessageSenderName: fallback.LastMessageSenderName ?? null,
        LastMessageSenderAddress: fallback.LastMessageSenderAddress ?? null,
        LastMessageIsCurrentUser: fallback.LastMessageIsCurrentUser ?? null,
        // R4-M10: On a hydrated thread with 0 messages, never fall back to potentially stale or
        // BCC-contaminated summary participants.
        Participants: [],
        HasSentMessage: fallback.HasSentMessage,
        AttachmentCount: fallback.AttachmentCount ?? 0,
        MessagesPerHour: fallback.MessagesPerHour,
        MentionsCurrentUser: fallback.MentionsCurrentUser,
      };
    }

    const effectiveInternalDomains = BuildEffectiveInternalDomains(internalDomains, selfAddressLower);
    const nonDrafts = messages.filter(
      (m) => m.MessageKind !== 'Draft' && !m.IsDraft && m.OutboxState !== 'Cancelled',
    );
    const eligibleMessages = messages.filter(IsEligibleReplyAnchorMessage);
    const latestEligibleInbound = [...eligibleMessages].reverse().find((m) => m.Direction === 'Inbound');
    const latestAny = nonDrafts[nonDrafts.length - 1] ?? messages[messages.length - 1]!;
    // Match server-side Snippet semantics: queued/sending/failed/pending-approval replies have not updated
    // thread.Snippet yet, so attribution must reflect the latest committed ('None' | 'Sent') message.
    const committedMsgs = nonDrafts.filter(
      (m) => m.OutboxState === undefined || m.OutboxState === 'None' || m.OutboxState === 'Sent',
    );
    const latestCommitted =
      committedMsgs[committedMsgs.length - 1] ??
      latestEligibleInbound ??
      eligibleMessages[eligibleMessages.length - 1] ??
      latestAny;
    const primaryMsg =
      latestEligibleInbound ??
      eligibleMessages[eligibleMessages.length - 1] ??
      latestAny;
    const latestSenderAddr = (latestCommitted.SenderAddress ?? '').trim();
    const latestMatchesSelf =
      selfAddressLower.length > 0 && latestSenderAddr.toLowerCase() === selfAddressLower;
    const lastMessageDirection: 'Inbound' | 'Outbound' =
      latestCommitted.Direction === 'Outbound' || latestMatchesSelf ? 'Outbound' : 'Inbound';
    const isOrgShared = Boolean(ownership?.IsOrgShared);
    const authorizedBy = ownership?.SendAuthorizedByMsgId.Get(latestCommitted.ID) ?? null;
    const lastMessageIsCurrentUser = isOrgShared
      ? lastMessageDirection === 'Outbound' &&
        (Boolean(authorizedBy && ownership?.CurrentUserID && UUIDsEqual(authorizedBy, ownership.CurrentUserID)) ||
          latestMatchesSelf)
      : lastMessageDirection === 'Outbound';
    const lastMessageSenderName = latestCommitted.SenderName || latestSenderAddr || null;
    const lastMessageSenderAddress = latestSenderAddr || null;

    const participantMap = new Map<string, InboxParticipantModel>();
    const participantByExtId = new Map<string, InboxParticipantModel>();
    const participantByAddr = new Map<string, InboxParticipantModel>();
    const addParticipant = (p: InboxParticipantModel) => {
      const rawAddr = (p.Address ?? '').trim();
      const isUuidAddr = Boolean(rawAddr && IsUuidIdentifier(rawAddr));
      const cleanedAddr = isUuidAddr ? '' : rawAddr;
      const cleanedExtId = (p.ExternalUserID ?? '').trim() || (isUuidAddr ? rawAddr : '');
      const addrLower = cleanedAddr.toLowerCase();
      const extLower = cleanedExtId.toLowerCase();
      const key = addrLower || extLower;
      if (!key) return;
      let existing =
        participantMap.get(key) ??
        (extLower ? participantByExtId.get(extLower) : undefined) ??
        (addrLower ? participantByAddr.get(addrLower) : undefined);
      if (!existing && p.IsSelf && !cleanedAddr && cleanedExtId) {
        for (const candidate of participantMap.values()) {
          const candidateAddrLower = (candidate.Address ?? '').trim().toLowerCase();
          if (candidate.IsSelf || (selfAddressLower && candidateAddrLower === selfAddressLower)) {
            existing = candidate;
            break;
          }
        }
      }
      if (existing) {
        if (!existing.Address && cleanedAddr) {
          existing.Address = cleanedAddr;
          participantByAddr.set(addrLower, existing);
        }
        if (!existing.ExternalUserID && cleanedExtId) {
          existing.ExternalUserID = cleanedExtId;
          participantByExtId.set(extLower, existing);
        }
        if (!existing.Name && p.Name) existing.Name = p.Name;
        if (p.IsSelf) existing.IsSelf = true;
        return;
      }
      const normalizedExternal =
        effectiveInternalDomains.length > 0 && cleanedAddr.includes('@')
          ? isExternalAddress(cleanedAddr, effectiveInternalDomains)
          : p.IsExternal;
      const entry: InboxParticipantModel = {
        ...p,
        Address: cleanedAddr,
        ...(cleanedExtId ? { ExternalUserID: cleanedExtId } : {}),
        IsExternal: normalizedExternal,
      };
      participantMap.set(key, entry);
      if (addrLower) participantByAddr.set(addrLower, entry);
      if (extLower) participantByExtId.set(extLower, entry);
    };

    let hasSent = fallback.HasSentMessage;
    let attachmentCount = 0;
    let mentionsSelf = fallback.MentionsCurrentUser;
    const userMentionTokens = buildCurrentUserMentionTokens(
      this.provider.CurrentUser?.Email,
      this.provider.CurrentUser?.Name,
    );
    const nowMs = Date.now();
    let recentCount = 0;

    for (const msg of nonDrafts) {
      const isCommittedOrQueued =
        msg.OutboxState !== 'Failed' && msg.OutboxState !== 'Pending Approval';
      if (msg.Direction === 'Outbound' && isCommittedOrQueued) {
        hasSent = true;
      }
      if (isCommittedOrQueued) {
        for (const att of msg.Attachments ?? []) {
          if (att && att.IsInline !== true) {
            attachmentCount++;
          }
        }
      }
      const msgTs = Date.parse(msg.SentOrReceivedAt);
      if (!Number.isNaN(msgTs) && nowMs - msgTs <= ONE_HOUR_MS) {
        recentCount++;
      }
      if (IsEligibleReplyAnchorMessage(msg)) {
        const rawSenderAddr = (msg.SenderAddress ?? '').trim();
        const hasEmailSenderAddr = Boolean(rawSenderAddr && !IsUuidIdentifier(rawSenderAddr));
        const msgSenderExtId =
          (msg.SenderExternalUserID ?? '').trim() ||
          (rawSenderAddr && IsUuidIdentifier(rawSenderAddr) ? rawSenderAddr : '');
        const msgSenderIsSelf =
          !isOrgShared &&
          (msg.Direction === 'Outbound' ||
            (hasEmailSenderAddr && selfAddressLower.length > 0 && rawSenderAddr.toLowerCase() === selfAddressLower));
        if (hasEmailSenderAddr || (msgSenderExtId && (msg.Direction === 'Inbound' || msgSenderIsSelf))) {
          const senderExt =
            effectiveInternalDomains.length > 0 && hasEmailSenderAddr && rawSenderAddr.includes('@')
              ? isExternalAddress(rawSenderAddr, effectiveInternalDomains)
              : msg.IsExternalAudience;
          addParticipant({
            Name: msg.SenderName || (hasEmailSenderAddr ? rawSenderAddr : msgSenderExtId),
            Address: hasEmailSenderAddr ? rawSenderAddr : '',
            ...(msgSenderExtId ? { ExternalUserID: msgSenderExtId } : {}),
            ...(msgSenderIsSelf ? { IsSelf: true } : {}),
            Role: 'To',
            IsExternal: senderExt,
          });
        }
        for (const r of msg.Recipients) {
          // R4-H13 + R4-M10: Never surface historical BCC recipients in thread-level participants.
          if (r.Role === 'BCC') continue;
          addParticipant(r);
        }
      }
      if (
        !mentionsSelf &&
        msg.Direction === 'Inbound' &&
        typeof msg.BodyPlainText === 'string' &&
        msg.BodyPlainText.length > 0 &&
        userMentionTokens.length > 0
      ) {
        const lowerBody = msg.BodyPlainText.toLowerCase();
        if (userMentionTokens.some((tok) => lowerBody.includes(tok))) {
          mentionsSelf = true;
        }
      }
    }

    // Align sender resolution with server buildThreadSummaries and ALWAYS take SenderName + SenderAddress
    // as a matched pair from the same chosen message (falling back to the server summary only as a pair).
    const hasRealMsgSender = (m: InboxMessageModel | undefined): boolean => {
      if (!m) return false;
      const name = (m.SenderName ?? '').trim();
      const addr = (m.SenderAddress ?? '').trim();
      return Boolean(
        (name.length > 0 && !IsFallbackSenderName(name) && !IsUuidIdentifier(name)) ||
          (addr.length > 0 && !IsUuidIdentifier(addr)),
      );
    };
    const chosenSenderMsg = hasRealMsgSender(primaryMsg)
      ? primaryMsg
      : ([...eligibleMessages].reverse().find((m) => m.Direction === 'Inbound' && hasRealMsgSender(m)) ??
        [...eligibleMessages].reverse().find((m) => hasRealMsgSender(m)) ??
        [...nonDrafts].reverse().find((m) => hasRealMsgSender(m)) ??
        null);

    let resolvedSenderAddress: string;
    let resolvedSenderName: string;
    let resolvedSenderExternalUserID: string | null = null;
    if (chosenSenderMsg) {
      resolvedSenderAddress = chosenSenderMsg.SenderAddress?.trim() ?? '';
      resolvedSenderName = ResolveThreadDisplaySenderName(
        chosenSenderMsg.SenderName,
        resolvedSenderAddress,
        fallback.Subject,
      );
      const hasResolvedEmail = Boolean(
        resolvedSenderAddress && !IsUuidIdentifier(resolvedSenderAddress) && resolvedSenderAddress.includes('@'),
      );
      const sameAddressAsFallback = Boolean(
        hasResolvedEmail &&
          fallback.SenderAddress &&
          resolvedSenderAddress.toLowerCase() === fallback.SenderAddress.trim().toLowerCase(),
      );
      // Never inherit fallback.SenderExternalUserID by display name alone when an email address is
      // present or when multiple distinct participants share that display name.
      let unambiguousFallbackNameMatch = false;
      if (
        !hasResolvedEmail &&
        !fallback.SenderAddress?.trim() &&
        resolvedSenderName &&
        fallback.SenderName &&
        resolvedSenderName.trim().toLowerCase() === fallback.SenderName.trim().toLowerCase()
      ) {
        const nameLower = resolvedSenderName.trim().toLowerCase();
        const matchingNamesakes = [...participantMap.values()].filter(
          (pt) => (pt.Name ?? '').trim().toLowerCase() === nameLower,
        );
        unambiguousFallbackNameMatch = matchingNamesakes.length <= 1;
      }
      resolvedSenderExternalUserID =
        chosenSenderMsg.SenderExternalUserID?.trim() ||
        (resolvedSenderAddress && IsUuidIdentifier(resolvedSenderAddress) ? resolvedSenderAddress : null) ||
        (sameAddressAsFallback || unambiguousFallbackNameMatch
          ? fallback.SenderExternalUserID?.trim() || null
          : null);
    } else if (!IsFallbackSenderName(fallback.SenderName) || Boolean(fallback.SenderAddress?.trim())) {
      resolvedSenderAddress = fallback.SenderAddress?.trim() ?? '';
      resolvedSenderName = ResolveThreadDisplaySenderName(
        fallback.SenderName,
        resolvedSenderAddress,
        fallback.Subject,
      );
      resolvedSenderExternalUserID = fallback.SenderExternalUserID?.trim() || null;
    } else {
      resolvedSenderAddress = '';
      resolvedSenderName = ResolveThreadDisplaySenderName('', '', fallback.Subject);
    }

    return {
      SenderName: resolvedSenderName,
      SenderAddress: resolvedSenderAddress,
      SenderExternalUserID: resolvedSenderExternalUserID,
      LastMessageDirection: lastMessageDirection,
      LastMessageSenderName: lastMessageSenderName,
      LastMessageSenderAddress: lastMessageSenderAddress,
      LastMessageIsCurrentUser: lastMessageIsCurrentUser,
      Participants:
        eligibleMessages.length > 0
          ? Array.from(participantMap.values())
          : [],
      HasSentMessage: hasSent,
      AttachmentCount: attachmentCount,
      MessagesPerHour: Math.max(fallback.MessagesPerHour, recentCount || 1),
      MentionsCurrentUser: mentionsSelf,
    };
  }

  private serializeOutboundAttachments(
    attachments: ReadonlyArray<InboxAttachmentModel> | undefined,
  ): { Ok: true; Json: string | undefined } | { Ok: false; ErrorMessage: string } {
    if (!attachments || attachments.length === 0) return { Ok: true, Json: undefined };
    const missing = attachments.filter((a) => !a.ContentBase64 || !a.ContentBase64.trim());
    if (missing.length > 0) {
      const names = missing.map((a) => `"${a.FileName}"`).join(', ');
      return {
        Ok: false,
        ErrorMessage: `Attachment ${names} is missing file content and cannot be sent. Re-attach the file or resend the original draft.`,
      };
    }
    const payload = attachments.map((a) => ({
      FileName: a.FileName,
      ContentType: a.ContentType,
      ContentBase64: a.ContentBase64!,
    }));
    return { Ok: true, Json: JSON.stringify(payload) };
  }

  private serializeDraftAttachments(
    attachments: ReadonlyArray<InboxAttachmentModel> | undefined,
    draftMessageID: string,
  ): { Ok: true; Json: string } | { Ok: false; ErrorMessage: string } {
    if (!attachments || attachments.length === 0) {
      return { Ok: true, Json: '[]' };
    }
    const entries: Array<
      | { RetainedAttachmentID: string }
      | { ID: string; FileName: string; ContentType: string; ContentBase64: string }
    > = [];
    for (const att of attachments) {
      if (att.ContentBase64 && att.ContentBase64.trim()) {
        entries.push({
          ID: att.ID,
          FileName: att.FileName,
          ContentType: att.ContentType,
          ContentBase64: att.ContentBase64,
        });
      } else if (
        att.StoredOnDraftMessageID &&
        UUIDsEqual(att.StoredOnDraftMessageID, draftMessageID)
      ) {
        entries.push({ RetainedAttachmentID: att.ID });
      } else {
        return {
          Ok: false,
          ErrorMessage: `Attachment "${att.FileName}" has no file content loaded and cannot be carried over to this draft.`,
        };
      }
    }
    return { Ok: true, Json: JSON.stringify(entries) };
  }

  private async loadPromotionSinks(): Promise<InboxPromotionSinkModel[]> {
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<MJInboxPromotionSinkEntity>(
      {
        EntityName: 'MJ: Inbox Promotion Sinks',
        ExtraFilter: 'IsActive = 1',
        OrderBy: 'DisplayName ASC',
        ResultType: 'simple',
      },
      this.provider.CurrentUser,
    );
    if (!res.Success) return [];
    return res.Results.map((row) => ({
      ID: row.ID,
      Name: row.Name,
      DisplayName: row.DisplayName,
      DriverClass: row.DriverClass,
      SupportsRedaction: row.SupportsRedaction,
      SupportsWORM: row.SupportsWORM,
    }));
  }

  private async loadExistingUserGovernancePolicyID(): Promise<string | null> {
    const userId = this.provider.CurrentUser?.ID;
    if (!userId || !this.provider.EntityByName('MJ: Inbox Governance Policies')) {
      return null;
    }
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<Pick<MJInboxGovernancePolicyEntity, 'ID'>>(
      {
        EntityName: 'MJ: Inbox Governance Policies',
        ExtraFilter: `ScopeLevel = 'User' AND UserID = '${EscapeSQLString(userId)}' AND IsActive = 1`,
        OrderBy: 'Priority ASC',
        MaxRows: 1,
        Fields: ['ID'],
        ResultType: 'simple',
      },
      this.provider.CurrentUser,
    );
    if (!res.Success || res.Results.length === 0) return null;
    return res.Results[0]?.ID ?? null;
  }

  private async loadInboxPromptOptions(): Promise<{
    Triage: InboxPromptOptionModel[];
    Draft: InboxPromptOptionModel[];
  }> {
    if (!this.provider.EntityByName('MJ: AI Prompts')) {
      return { Triage: [], Draft: [] };
    }
    const rv = RunView.FromMetadataProvider(this.provider);
    const res = await rv.RunView<Pick<MJAIPromptEntity, 'ID' | 'Name' | 'Description'>>(
      {
        EntityName: 'MJ: AI Prompts',
        ExtraFilter: `Status = 'Active' AND (Category = 'Inbox' OR Name LIKE 'Inbox:%')`,
        OrderBy: 'Name ASC',
        Fields: ['ID', 'Name', 'Description'],
        ResultType: 'simple',
      },
      this.provider.CurrentUser,
    );
    if (!res.Success) return { Triage: [], Draft: [] };

    const all: InboxPromptOptionModel[] = res.Results.map((p) => ({
      ID: p.ID,
      Name: p.Name,
      Description: p.Description,
    }));
    const triage = all.filter((p) => /triage|categoriz|prioritiz/i.test(p.Name));
    const draft = all.filter((p) => /draft|reply|compose/i.test(p.Name));

    return {
      Triage: triage.length > 0 ? triage : all,
      Draft: draft.length > 0 ? draft : all,
    };
  }

  private async loadInitialPromotionTargets(): Promise<InboxPromotionTargetModel[]> {
    return this.SearchPromotionTargets('');
  }

  private async loadRecipientCandidates(
    internalDomains: ReadonlyArray<string>,
  ): Promise<InboxRecipientCandidate[]> {
    const rv = RunView.FromMetadataProvider(this.provider);
    const out: InboxRecipientCandidate[] = [];
    const seen = new Set<string>();
    const add = (c: InboxRecipientCandidate) => {
      const key = c.Address.trim().toLowerCase();
      if (!key || !key.includes('@') || seen.has(key)) return;
      seen.add(key);
      out.push(c);
    };

    if (this.provider.EntityByName('MJ: Users')) {
      const res = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>(
        {
          EntityName: 'MJ: Users',
          ExtraFilter: 'IsActive = 1',
          OrderBy: 'Name ASC',
          MaxRows: DEFAULT_RECIPIENT_DIRECTORY_LIMIT,
          Fields: ['ID', 'Name', 'Email'],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (res.Success) {
        for (const u of res.Results) {
          if (!u.Email) continue;
          add({
            ID: `user:${u.ID}`,
            Name: u.Name,
            Address: u.Email,
            Organization: 'MemberJunction Users',
            EntityName: 'MJ: Users',
            IsExternal: isExternalAddress(u.Email, internalDomains),
          });
        }
      }
    }

    if (this.provider.EntityByName('MJ: Employees')) {
      const empRes = await rv.RunView<Pick<MJEmployeeEntity, 'ID' | 'FirstName' | 'LastName' | 'Email' | 'Title'>>(
        {
          EntityName: 'MJ: Employees',
          ExtraFilter: 'Active = 1',
          OrderBy: 'LastName ASC',
          MaxRows: DEFAULT_RECIPIENT_DIRECTORY_LIMIT,
          Fields: ['ID', 'FirstName', 'LastName', 'Email', 'Title'],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (empRes.Success) {
        for (const e of empRes.Results) {
          if (!e.Email) continue;
          const fullName = [e.FirstName, e.LastName].filter(Boolean).join(' ').trim() || e.Email;
          add({
            ID: `emp:${e.ID}`,
            Name: fullName,
            Address: e.Email,
            Organization: e.Title || 'Employee Directory',
            EntityName: 'MJ: Employees',
            IsExternal: isExternalAddress(e.Email, internalDomains),
          });
        }
      }
    }

    if (this.provider.EntityByName('MJ: Companies')) {
      const compRes = await rv.RunView<Pick<MJCompanyEntity, 'ID' | 'Name' | 'Domain'>>(
        {
          EntityName: 'MJ: Companies',
          OrderBy: 'Name ASC',
          MaxRows: DEFAULT_TYPEAHEAD_ENTITY_LIMIT,
          Fields: ['ID', 'Name', 'Domain'],
          ResultType: 'simple',
        },
        this.provider.CurrentUser,
      );
      if (compRes.Success) {
        for (const c of compRes.Results) {
          if (!c.Domain) continue;
          const address = `info@${c.Domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}`;
          add({
            ID: `company:${c.ID}`,
            Name: c.Name,
            Address: address,
            Organization: c.Name,
            EntityName: 'MJ: Companies',
            IsExternal: isExternalAddress(address, internalDomains),
          });
        }
      }
    }

    return out;
  }

  private mapChannelType(row: InboxChannelTypeRow): InboxChannelTypeModel {
    const caps = safeParseRecord<ParsedCapabilities>(row.CapabilitiesJSON, {});
    const shape =
      caps.Shape === 'Conversation' || caps.Shape === 'Ticket' ? caps.Shape : 'Mail';
    const readStateMode =
      caps.ReadStateMode === 'SourceToMJ' || caps.ReadStateMode === 'LocalOnly'
        ? caps.ReadStateMode
        : 'Bidirectional';

    const defaultSourceSyncCapable =
      row.DriverClass === 'OutlookGraph' ||
      row.DriverClass === 'SharedMailbox' ||
      row.DriverClass === 'LocalJsonMultiSource';

    const parsedReactionCaps = NormalizeReactionCapabilities(caps.ReactionCapabilities);
    let parsedReactionCapsByChannel:
      | Partial<Record<InboxChannelType, InboxReactionCapabilities>>
      | undefined;
    if (
      caps.ReactionCapabilitiesByChannel &&
      typeof caps.ReactionCapabilitiesByChannel === 'object' &&
      !Array.isArray(caps.ReactionCapabilitiesByChannel)
    ) {
      const map: Partial<Record<InboxChannelType, InboxReactionCapabilities>> = {};
      for (const [key, value] of Object.entries(caps.ReactionCapabilitiesByChannel)) {
        const normalized = NormalizeReactionCapabilities(value);
        if (normalized) {
          map[key as InboxChannelType] = normalized;
        }
      }
      if (Object.keys(map).length > 0) {
        parsedReactionCapsByChannel = map;
      }
    }

    return {
      ID: row.ID,
      Name: row.Name,
      DisplayName: row.DisplayName || row.Name,
      DriverClass: row.DriverClass,
      Category: MapChannelCategory(row.Category),
      AuthMode: row.AuthMode,
      Icon: row.Icon || 'fa-solid fa-envelope',
      BrandToken: row.BrandToken ?? null,
      IsActive: Boolean(row.IsActive),
      Capabilities: {
        Shape: shape,
        ...(caps.ConversationModel ? { ConversationModel: caps.ConversationModel } : {}),
        ...(Array.isArray(caps.SupportedReplyModes) && caps.SupportedReplyModes.length > 0
          ? { SupportedReplyModes: caps.SupportedReplyModes }
          : {}),
        ...(typeof caps.SupportsRecipientEditing === 'boolean'
          ? { SupportsRecipientEditing: caps.SupportsRecipientEditing }
          : {}),
        ...(typeof caps.SupportsSubjectEditing === 'boolean'
          ? { SupportsSubjectEditing: caps.SupportsSubjectEditing }
          : {}),
        ...(Array.isArray(caps.ReactionPalette)
          ? { ReactionPalette: caps.ReactionPalette }
          : {}),
        ...(typeof caps.SupportsQuoteReply === 'boolean'
          ? { SupportsQuoteReply: caps.SupportsQuoteReply }
          : {}),
        ...(typeof caps.SupportsCalendar === 'boolean'
          ? { SupportsCalendar: caps.SupportsCalendar }
          : {}),
        SupportsRichHtml: caps.SupportsRichHtml ?? true,
        ...(typeof caps.SupportsRichFormatting === 'boolean'
          ? { SupportsRichFormatting: caps.SupportsRichFormatting }
          : {}),
        ...(typeof caps.SupportsArchive === 'boolean'
          ? { SupportsArchive: caps.SupportsArchive }
          : {}),
        ...(typeof caps.SupportsDelete === 'boolean'
          ? { SupportsDelete: caps.SupportsDelete }
          : {}),
        ...(typeof caps.SupportsTrash === 'boolean'
          ? { SupportsTrash: caps.SupportsTrash }
          : {}),
        ...(typeof caps.SupportsRestoreFromTrash === 'boolean'
          ? { SupportsRestoreFromTrash: caps.SupportsRestoreFromTrash }
          : {}),
        ...(typeof caps.SupportsEmptyTrash === 'boolean'
          ? { SupportsEmptyTrash: caps.SupportsEmptyTrash }
          : {}),
        ...(typeof caps.SupportsSnooze === 'boolean'
          ? { SupportsSnooze: caps.SupportsSnooze }
          : {}),
        ...(typeof caps.SupportsStar === 'boolean'
          ? { SupportsStar: caps.SupportsStar }
          : {}),
        ...(typeof caps.SupportsTags === 'boolean'
          ? { SupportsTags: caps.SupportsTags }
          : {}),
        SupportsThreads: caps.SupportsThreads ?? true,
        SupportsAttachments: caps.SupportsAttachments ?? true,
        ...(typeof caps.SupportsOutboundAttachments === 'boolean'
          ? { SupportsOutboundAttachments: caps.SupportsOutboundAttachments }
          : {}),
        ...(typeof caps.MaxAttachmentSizeBytes === 'number' && caps.MaxAttachmentSizeBytes > 0
          ? { MaxAttachmentSizeBytes: caps.MaxAttachmentSizeBytes }
          : {}),
        ...(typeof caps.MaxAttachmentCount === 'number' && caps.MaxAttachmentCount > 0
          ? { MaxAttachmentCount: caps.MaxAttachmentCount }
          : {}),
        ...(typeof caps.SupportsNewConversation === 'boolean'
          ? { SupportsNewConversation: caps.SupportsNewConversation }
          : {}),
        ReadStateMode: readStateMode,
        CachePolicy: caps.CachePolicy === 'NoCache' ? 'NoCache' : 'EncryptedBodyCache',
        ExternalAudienceAware: caps.ExternalAudienceAware ?? true,
        ...(parsedReactionCaps
          ? {
              SupportsReactions: parsedReactionCaps.Supported,
              ReactionCapabilities: parsedReactionCaps,
            }
          : typeof caps.SupportsReactions === 'boolean'
            ? { SupportsReactions: caps.SupportsReactions }
            : {}),
        ...(parsedReactionCapsByChannel
          ? { ReactionCapabilitiesByChannel: parsedReactionCapsByChannel }
          : {}),
        SupportsSourceTags:
          typeof caps.SupportsSourceTags === 'boolean' ? caps.SupportsSourceTags : defaultSourceSyncCapable,
        SupportsSourceCorrelationMetadata:
          typeof caps.SupportsSourceCorrelationMetadata === 'boolean'
            ? caps.SupportsSourceCorrelationMetadata
            : defaultSourceSyncCapable,
        SupportsSnoozeFolderMirror:
          typeof caps.SupportsSnoozeFolderMirror === 'boolean'
            ? caps.SupportsSnoozeFolderMirror
            : row.DriverClass === 'OutlookGraph' ||
              row.DriverClass === 'GmailOAuth' ||
              row.DriverClass === 'LocalJsonMultiSource',
      },
      ...(Array.isArray(caps.DeclaredActions) && caps.DeclaredActions.length > 0
        ? { DeclaredActions: caps.DeclaredActions }
        : {}),
      Configuration: ParseInboxChannelTypeConfiguration(row.Configuration),
    };
  }

  private mapAccount(
    row: InboxAccountRow,
    channelById: UUIDMap<InboxChannelTypeModel>,
  ): InboxAccountModel {
    const ch = channelById.Get(row.ChannelTypeID);
    const driverClass = ch?.DriverClass ?? 'Unknown';
    const policy = safeParseRecord<{
      includedFolders?: unknown;
      IncludedFolders?: unknown;
      groupLabel?: unknown;
      GroupLabel?: unknown;
      displayName?: unknown;
      DisplayName?: unknown;
      syncTagsToSource?: unknown;
      SyncTagsToSource?: unknown;
      writeCorrelationIdToSource?: unknown;
      WriteCorrelationIdToSource?: unknown;
      syncLookbackDays?: unknown;
      SyncLookbackDays?: unknown;
    }>(
      row.SyncPolicyJSON,
      {},
    );
    const rawLookback =
      typeof policy.syncLookbackDays === 'number' && Number.isFinite(policy.syncLookbackDays) && policy.syncLookbackDays > 0
        ? Math.floor(policy.syncLookbackDays)
        : typeof policy.SyncLookbackDays === 'number' && Number.isFinite(policy.SyncLookbackDays) && policy.SyncLookbackDays > 0
          ? Math.floor(policy.SyncLookbackDays)
          : undefined;
    const rawMaxLookback =
      typeof row.MaxSyncLookbackDays === 'number' && Number.isFinite(row.MaxSyncLookbackDays) && row.MaxSyncLookbackDays > 0
        ? Math.floor(row.MaxSyncLookbackDays)
        : undefined;
    const defaultSyncTags = ch?.Capabilities.SupportsSourceTags ?? false;
    const defaultWriteCorr = ch?.Capabilities.SupportsSourceCorrelationMetadata ?? false;
    const syncTagsToSource =
      typeof policy.syncTagsToSource === 'boolean'
        ? policy.syncTagsToSource
        : typeof policy.SyncTagsToSource === 'boolean'
          ? policy.SyncTagsToSource
          : defaultSyncTags;
    const writeCorrelationIdToSource =
      typeof policy.writeCorrelationIdToSource === 'boolean'
        ? policy.writeCorrelationIdToSource
        : typeof policy.WriteCorrelationIdToSource === 'boolean'
          ? policy.WriteCorrelationIdToSource
          : defaultWriteCorr;
    const rawGroupLabel =
      typeof policy.GroupLabel === 'string' && policy.GroupLabel.trim()
        ? policy.GroupLabel.trim()
        : typeof policy.groupLabel === 'string' && policy.groupLabel.trim()
          ? policy.groupLabel.trim()
          : typeof policy.DisplayName === 'string' && policy.DisplayName.trim()
            ? policy.DisplayName.trim()
            : typeof policy.displayName === 'string' && policy.displayName.trim()
              ? policy.displayName.trim()
              : null;
    const rawFolders = Array.isArray(policy.includedFolders)
      ? policy.includedFolders
      : Array.isArray(policy.IncludedFolders)
        ? policy.IncludedFolders
        : null;
    const includedFolders = rawFolders
      ? rawFolders.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : driverClass === 'OutlookGraph'
        ? ['Inbox']
        : undefined;
    return {
      ID: row.ID,
      ChannelTypeID: row.ChannelTypeID,
      ChannelTypeName: ch?.Name ?? row.ChannelType ?? 'Channel',
      DriverClass: driverClass,
      Category: ch?.Category ?? 'Custom',
      DisplayLabel: row.DisplayLabel || 'Connected Account',
      AddressOrHandle: row.AddressOrHandle ?? '',
      AccountScope: MapAccountScope(row.AccountScope),
      HealthStatus: MapAccountHealth(row.HealthStatus),
      LastSyncedAt: toIsoString(row.LastSyncedAt) || null,
      LastBackgroundSyncAt: toIsoString(row.LastBackgroundSyncAt) || null,
      NextBackgroundSyncAt: toIsoString(row.NextBackgroundSyncAt) || null,
      LastSyncError: typeof row.LastSyncError === 'string' && row.LastSyncError.trim() ? row.LastSyncError.trim() : null,
      ConsecutiveSyncErrors: typeof row.ConsecutiveSyncErrors === 'number' ? row.ConsecutiveSyncErrors : 0,
      ReauthNotifiedAt: toIsoString(row.ReauthNotifiedAt) || null,
      BackgroundSyncIntervalMinutes: typeof row.BackgroundSyncIntervalMinutes === 'number' ? row.BackgroundSyncIntervalMinutes : null,
      ...(typeof row.BackgroundSyncDefaultIntervalMinutes === 'number' ? { BackgroundSyncDefaultIntervalMinutes: row.BackgroundSyncDefaultIntervalMinutes } : {}),
      ...(typeof row.BackgroundSyncMinIntervalMinutes === 'number' ? { BackgroundSyncMinIntervalMinutes: row.BackgroundSyncMinIntervalMinutes } : {}),
      ...(typeof row.BackgroundSyncAllowUserOverride === 'boolean' ? { BackgroundSyncAllowUserOverride: row.BackgroundSyncAllowUserOverride } : {}),
      ...(typeof row.BackgroundSyncJobEnabled === 'boolean' ? { BackgroundSyncJobEnabled: row.BackgroundSyncJobEnabled } : {}),
      IsActive: Boolean(row.IsActive),
      SyncTagsToSource: syncTagsToSource,
      WriteCorrelationIdToSource: writeCorrelationIdToSource,
      ...(ch?.Capabilities.ReactionCapabilities
        ? { ReactionCapabilities: ch.Capabilities.ReactionCapabilities }
        : {}),
      ...(ch?.Capabilities.ReactionCapabilitiesByChannel
        ? { ReactionCapabilitiesByChannel: ch.Capabilities.ReactionCapabilitiesByChannel }
        : {}),
      ...(rawGroupLabel ? { GroupLabel: rawGroupLabel } : {}),
      ...(includedFolders && includedFolders.length > 0 ? { IncludedFolders: includedFolders } : {}),
      ...(IsChannelSubscriptionSupportedDriver(driverClass)
        ? { ChannelSubscription: ParseChannelSubscriptionFromSyncPolicy(row.SyncPolicyJSON) }
        : {}),
      ...(rawLookback !== undefined ? { SyncLookbackDays: rawLookback } : {}),
      ...(rawMaxLookback !== undefined ? { MaxSyncLookbackDays: rawMaxLookback } : {}),
      ...(row.AgentID ? { AgentID: row.AgentID } : {}),
      ...(row.Agent ? { AgentName: row.Agent } : {}),
    };
  }

  private mapThreadRow(
    row: InboxThreadRow,
    accountById: UUIDMap<InboxAccountModel>,
    channelById: UUIDMap<InboxChannelTypeModel>,
    summary: InboxThreadSummaryRow | undefined,
    fallbackNowIso?: string,
  ): InboxThreadModel {
    const acct = accountById.Get(row.AccountID);
    const channelTypeID = acct?.ChannelTypeID || summary?.ChannelTypeID || '';
    const ch = channelTypeID ? channelById.Get(channelTypeID) : undefined;
    const channelDriverClass =
      ch?.DriverClass || acct?.DriverClass || summary?.ChannelDriverClass || '';
    const sourceChannelKind = resolveThreadSourceChannelKind(
      summary?.SourceChannelKind,
      undefined,
      row.ProviderThreadID,
      channelDriverClass,
    );
    const rawChannelDisplayName =
      ch?.DisplayName || acct?.ChannelTypeName || summary?.ChannelDisplayName || 'Inbox';
    const channelDisplayName = resolveFriendlyThreadChannelDisplayName(
      rawChannelDisplayName,
      channelDriverClass,
      sourceChannelKind,
    );
    const participants: InboxParticipantModel[] = (summary?.Participants ?? []).map((p) => ({
      Name: p.Name || p.Address,
      Address: p.Address,
      ...(p.ExternalUserID ? { ExternalUserID: p.ExternalUserID } : {}),
      ...(p.IsSelf ? { IsSelf: true } : {}),
      Role: p.Role ?? 'To',
      IsExternal: Boolean(p.IsExternal),
    }));

    return {
      ID: row.ID,
      AccountID: row.AccountID,
      ChannelTypeID: channelTypeID,
      ChannelDisplayName: channelDisplayName,
      ChannelDriverClass: channelDriverClass,
      ChannelCategory:
        ch?.Category ??
        (summary?.ChannelCategory ? MapChannelCategory(summary.ChannelCategory) : 'Custom'),
      ChannelShape: ch?.Capabilities.Shape ?? summary?.ChannelShape ?? 'Mail',
      SourceChannelKind: sourceChannelKind,
      Subject: row.Subject || '(No subject)',
      Snippet: row.Snippet ?? '',
      SenderName: ResolveThreadDisplaySenderName(
        summary?.SenderName,
        summary?.SenderAddress,
        row.Subject,
      ),
      SenderAddress: summary?.SenderAddress?.trim() ?? '',
      ...(summary?.SenderExternalUserID?.trim()
        ? { SenderExternalUserID: summary.SenderExternalUserID.trim() }
        : {}),
      ...(summary?.LastInboundAt ? { LastInboundAt: summary.LastInboundAt } : {}),
      ...(summary?.Capabilities
        ? {
            Capabilities: {
              ...(ch?.Capabilities ?? {
                Shape: summary?.ChannelShape ?? 'Mail',
                SupportsRichHtml: true,
                SupportsThreads: true,
                SupportsAttachments: true,
                ReadStateMode: 'Bidirectional' as const,
                CachePolicy: 'EncryptedBodyCache' as const,
                ExternalAudienceAware: true,
              }),
              ...summary.Capabilities,
              Shape: summary.Capabilities.Shape ?? ch?.Capabilities.Shape ?? summary?.ChannelShape ?? 'Mail',
            },
          }
        : {}),
      ...(() => {
        const resolvedIconUrl = summary?.ChannelIconUrl ?? summary?.ThreadAvatarUrl ?? null;
        return resolvedIconUrl
          ? { ChannelIconUrl: resolvedIconUrl, ThreadAvatarUrl: resolvedIconUrl }
          : {};
      })(),
      ...(summary?.ContainerName ? { ContainerName: summary.ContainerName } : {}),
      ...(summary?.SubContainerName ? { SubContainerName: summary.SubContainerName } : {}),
      ...(summary?.ContainerDeepLinkUrl
        ? { ContainerDeepLinkUrl: summary.ContainerDeepLinkUrl }
        : {}),
      ...(row.ProviderThreadID?.trim() || summary?.ProviderThreadID?.trim()
        ? { ProviderThreadID: (row.ProviderThreadID ?? summary?.ProviderThreadID ?? '').trim() }
        : {}),
      ...(summary?.WebUrl || summary?.ContainerDeepLinkUrl
        ? { WebUrl: summary.WebUrl ?? summary.ContainerDeepLinkUrl }
        : {}),
      ...(summary?.ExternalOpenMeta ? { ExternalOpenMeta: summary.ExternalOpenMeta } : {}),
      LastMessageDirection: summary?.LastMessageDirection ?? null,
      LastMessageSenderName: summary?.LastMessageSenderName ?? null,
      LastMessageSenderAddress: summary?.LastMessageSenderAddress ?? null,
      LastMessageIsCurrentUser:
        typeof summary?.LastMessageIsCurrentUser === 'boolean' ? summary.LastMessageIsCurrentUser : null,
      Participants: participants,
      LastActivityAt: toIsoString(row.LastMessageAt ?? row.__mj_UpdatedAt, fallbackNowIso ?? new Date().toISOString()),
      Status: MapThreadStatus(row.Status),
      IsRead: Boolean(row.IsRead),
      UnreadCount: typeof row.UnreadCount === 'number' ? row.UnreadCount : (row.IsRead ? 0 : 1),
      IsStarred: Boolean(row.IsStarred),
      NeedsReply: Boolean(row.NeedsReply),
      IsExternalAudience: Boolean(row.IsExternalAudience),
      HasSentMessage: Boolean(summary?.HasSentMessage),
      AttachmentCount:
        typeof summary?.AttachmentCount === 'number' && Number.isFinite(summary.AttachmentCount)
          ? Math.max(0, Math.floor(summary.AttachmentCount))
          : 0,
      MessageCount: typeof row.MessageCount === 'number' ? row.MessageCount : 1,
      MessagesPerHour: typeof summary?.MessagesPerHour === 'number' ? summary.MessagesPerHour : 1,
      MentionsCurrentUser: Boolean(summary?.MentionsCurrentUser),
      SnoozedUntil: toIsoString(row.SnoozedUntil) || null,
      AudienceHash: null,
      Tags: summary?.Tags ? [...summary.Tags] : [],
      TriagePriority: row.TriagePriority ?? null,
      TriageCategoryName: row.TriageCategory ?? null,
      TriageSummary: row.TriageSummary ?? null,
      TriagePromptRunID: row.TriagePromptRunID ?? null,
      ...(() => {
        const resolvedReactionCaps =
          NormalizeReactionCapabilities(summary?.ReactionCapabilities) ??
          (sourceChannelKind ? ch?.Capabilities.ReactionCapabilitiesByChannel?.[sourceChannelKind] : undefined) ??
          ch?.Capabilities.ReactionCapabilities ??
          (ch?.Capabilities.SupportsReactions === true
            ? { Supported: true, AllowedEmojis: null, SupportsRemove: true }
            : { ...UNSUPPORTED_REACTION_CAPABILITIES });
        return {
          ReactionCapabilities: resolvedReactionCaps,
          SupportsReactions: resolvedReactionCaps.Supported,
        };
      })(),
      PromotionState: row.PromotionState ?? 'None',
      ...(summary?.MeetingInvite
        ? { MeetingInvite: NormalizeMeetingInvite(summary.MeetingInvite) }
        : {}),
      EntityLinks: [],
      Messages: [],
      IsHydrated: false,
      HydrationError: null,
    };
  }

  private mapMessageRow(row: InboxMessageRow, threadIsExternalAudience: boolean): InboxMessageModel {
    const rawAttachments = safeParseArray<{
      ID?: string;
      id?: string;
      FileName?: string;
      Name?: string;
      name?: string;
      ContentType?: string;
      contentType?: string;
      SizeBytes?: number;
      size?: number;
      IsInline?: boolean;
      isInline?: boolean;
      ContentID?: string | null;
      contentId?: string | null;
      ScanStatus?: 'Clean' | 'Pending' | 'Blocked' | 'Not Scanned';
      ExternalUrl?: string;
      contentUrl?: string;
      ThumbnailUrl?: string;
      thumbnailUrl?: string;
      AttachmentKind?: InboxAttachmentKind;
      SourceLabel?: string;
    }>(row.AttachmentsJSON);
    const recipients: InboxParticipantModel[] = safeParseArray<unknown>(
      row.RecipientsJSON,
    ).flatMap((entry): InboxParticipantModel[] => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const r = entry as Record<string, unknown>;
      const addr = typeof r['Address'] === 'string' ? r['Address'].trim() : '';
      const extId = typeof r['ExternalUserID'] === 'string' ? r['ExternalUserID'].trim() : '';
      const name = typeof r['Name'] === 'string' && r['Name'].trim() ? r['Name'].trim() : addr;
      if (!addr && !name && !extId) return [];
      const roleRaw = r['Role'];
      const role: InboxParticipantModel['Role'] =
        roleRaw === 'To' || roleRaw === 'CC' || roleRaw === 'BCC' || roleRaw === 'From'
          ? roleRaw
          : undefined;
      return [
        {
          Name: name || extId,
          Address: addr,
          ...(role ? { Role: role } : {}),
          ...(extId ? { ExternalUserID: extId } : {}),
          IsExternal: Boolean(r['IsExternal']),
          ...(r['IsSelf'] !== undefined ? { IsSelf: Boolean(r['IsSelf']) } : {}),
        },
      ];
    });
    const hasExternalRecipient = recipients.some((r) => Boolean(r.IsExternal));

    const parsedMeta = safeParseRecord<{
      reactions?: InboxMessageReactionModel[];
      teamsSenderUserId?: string;
      senderExternalUserId?: string;
      meetingInvite?: unknown;
      webUrl?: string;
      webLink?: string;
      containerDeepLinkUrl?: string;
    }>(row.MetadataJSON, {});
    const resolvedMsgWebUrl =
      ValidateSafeHttpsUrl(parsedMeta.webUrl) ??
      ValidateSafeHttpsUrl(parsedMeta.webLink) ??
      ValidateSafeHttpsUrl(parsedMeta.containerDeepLinkUrl) ??
      null;
    const resolvedMsgExternalUserId =
      (typeof parsedMeta.teamsSenderUserId === 'string' && parsedMeta.teamsSenderUserId.trim()) ||
      (typeof parsedMeta.senderExternalUserId === 'string' && parsedMeta.senderExternalUserId.trim()) ||
      null;
    const meetingInvite = NormalizeMeetingInvite(parsedMeta.meetingInvite);
    const reactions = NormalizeMessageReactions(parsedMeta.reactions);
    const mappedOutboxState = MapOutboxState(row.OutboxState);
    const hasServerStoredDraftAttachments =
      Boolean(row.IsDraft) || mappedOutboxState === 'Cancelled' || mappedOutboxState === 'Failed';

    const effectiveTimestamp =
      row.Direction === 'Outbound'
        ? (row.SentAt ?? row.ReceivedAt ?? row.__mj_CreatedAt)
        : (row.ReceivedAt ?? row.SentAt ?? row.__mj_CreatedAt);

    const safeSenderAddress = typeof row.SenderAddress === 'string' ? row.SenderAddress : '';
    const safeSenderName =
      (typeof row.SenderName === 'string' && row.SenderName.trim()) ||
      safeSenderAddress.trim() ||
      'Unknown';

    return {
      ID: row.ID,
      ThreadID: row.ThreadID,
      ...(row.ProviderMessageID?.trim() ? { ProviderMessageID: row.ProviderMessageID.trim() } : {}),
      ...(resolvedMsgWebUrl ? { WebUrl: resolvedMsgWebUrl } : {}),
      MessageKind: row.MessageKind,
      Direction: row.Direction,
      SourceChannelKind: row.SourceChannelKind ?? null,
      SenderName: safeSenderName,
      SenderAddress: safeSenderAddress,
      ...(resolvedMsgExternalUserId ? { SenderExternalUserID: resolvedMsgExternalUserId } : {}),
      Recipients: recipients,
      Subject: row.Subject ?? '',
      BodyPlainText: row.BodyPlainText ?? '',
      BodyHTML: row.BodyHTML ?? null,
      SentOrReceivedAt: toIsoString(effectiveTimestamp),
      IsExternalAudience: hasExternalRecipient || threadIsExternalAudience,
      OutboxState: mappedOutboxState,
      OutboxSendsAt: toIsoString(row.OutboxSendsAt) || null,
      OutboxError: row.OutboxError ?? null,
      IsDraft: Boolean(row.IsDraft),
      Attachments: rawAttachments
        .filter((a) => Boolean(a.FileName || a.Name || a.name || a.ContentID || a.contentId))
        .map((a, idx) => {
          const isInline = a.IsInline === true || a.isInline === true;
          const rawCid = typeof a.ContentID === 'string' ? a.ContentID : typeof a.contentId === 'string' ? a.contentId : null;
          const normalizedCid = normalizeAdapterContentId(rawCid);
          const fileName = a.FileName ?? a.Name ?? a.name ?? normalizedCid ?? 'inline-image';
          const safeExternalUrl = ValidateSafeHttpsUrl(a.ExternalUrl ?? a.contentUrl);
          const safeThumbnailUrl = ValidateSafeHttpsUrl(a.ThumbnailUrl ?? a.thumbnailUrl);
          const sourceLabel =
            (typeof a.SourceLabel === 'string' && a.SourceLabel.trim()) ||
            (safeExternalUrl ? InferAttachmentSourceLabel(safeExternalUrl) : undefined);
          return {
            ID: a.ID ?? a.id ?? `${row.ID}-att-${idx}`,
            FileName: fileName,
            ContentType: InferAttachmentMimeType(fileName, a.ContentType ?? a.contentType),
            SizeBytes:
              typeof a.SizeBytes === 'number'
                ? a.SizeBytes
                : typeof a.size === 'number'
                  ? a.size
                  : 0,
            IsInline: isInline,
            ...(normalizedCid ? { ContentID: normalizedCid } : {}),
            ...(hasServerStoredDraftAttachments && !isInline ? { StoredOnDraftMessageID: row.ID } : {}),
            ScanStatus: a.ScanStatus,
            ...(safeExternalUrl ? { ExternalUrl: safeExternalUrl } : {}),
            ...(safeThumbnailUrl ? { ThumbnailUrl: safeThumbnailUrl } : {}),
            ...(a.AttachmentKind ? { AttachmentKind: a.AttachmentKind } : {}),
            ...(sourceLabel ? { SourceLabel: sourceLabel } : {}),
          };
        }),
      ...(reactions.length > 0 ? { Reactions: reactions } : {}),
      ...(meetingInvite ? { MeetingInvite: meetingInvite } : {}),
      ...(row.TrustState ? { TrustState: row.TrustState } : {}),
      ...(row.SanitizerStatus ? { SanitizerStatus: row.SanitizerStatus } : {}),
      ...(row.SanitizerSummaryJSON ? { SanitizerSummaryJSON: row.SanitizerSummaryJSON } : {}),
      ...(row.AgentHandledAt ? { AgentHandledAt: toIsoString(row.AgentHandledAt) || null } : {}),
      ...(row.AgentHandledByRunID ? { AgentHandledByRunID: row.AgentHandledByRunID } : {}),
      ...(row.RuleEvaluationJSON ? { RuleEvaluationJSON: row.RuleEvaluationJSON } : {}),
    };
  }

  private mapEntityLinkRow(
    row: InboxEntityLinkRow,
    reanchored: ReanchoredInboxLinkRow | undefined,
  ): InboxEntityLinkModel {
    const parsedAnchor = safeParseRecord<ParsedTextQuoteAnchor>(row.TextQuoteAnchorJSON, {});
    const presentation = ParseInboxMention(reanchored ?? {});
    const semantic = presentation.SourceOrigin === 'SemanticSpan' || Boolean(parsedAnchor.SemanticSpan);
    if (semantic) presentation.SourceOrigin = 'SemanticSpan';
    // A semantic range is valid only in this server-authorized message projection.
    // Keep exact UTF-16 whitespace. An old persisted quote cannot rescue an unmatched anchor.
    const matchedText = semantic
      ? (typeof reanchored?.MatchedText === 'string' ? reanchored.MatchedText : '')
      : reanchored?.MatchedText?.trim() || parsedAnchor.Exact?.trim() || '';
    const anchor = reanchored?.Anchor?.Matched === true ? reanchored.Anchor : semantic ? null : parsedAnchor;
    const startOffset = typeof anchor?.StartOffset === 'number' ? anchor.StartOffset : null;
    const endOffset = typeof anchor?.EndOffset === 'number' ? anchor.EndOffset : null;

    const reanchoredName =
      reanchored && reanchored.TargetDisplayName !== undefined
        ? (reanchored.TargetDisplayName ?? '').trim()
        : undefined;
    const rowName = (row.TargetDisplayName ?? '').trim();
    const verifiedName = reanchoredName !== undefined ? reanchoredName : rowName;
    const displayName =
      verifiedName ||
      matchedText ||
      (row.TargetRecordID && row.TargetRecordID.trim()) ||
      'Linked Record';

    return {
      ...presentation,
      ID: row.ID,
      ThreadID: row.ThreadID,
      MessageID: reanchored?.MessageID ?? row.MessageID ?? null,
      EntityID: row.TargetEntityID,
      EntityName: row.TargetEntity ?? 'Record',
      RecordID: row.TargetRecordID,
      DisplayName: displayName,
      MatchedText: matchedText,
      StartOffset: startOffset,
      EndOffset: endOffset,
      State: MapEntityLinkState(reanchored?.State ?? row.State),
      Confidence: reanchored?.Confidence ?? (typeof row.Confidence === 'number' ? row.Confidence : null),
    };
  }

  private mapGovernance(
    effectiveJson: string | undefined,
    lockedJson: string | undefined,
    appliedJson: string | undefined,
    userPolicyID: string | null,
  ): InboxEffectiveGovernanceState {
    const baseline = CreateFailClosedGovernancePolicy();
    const parsedPolicy = safeParseRecord<Partial<InboxGovernancePolicyModel>>(effectiveJson, {});
    return {
      EffectivePolicy: { ...baseline, ...parsedPolicy },
      LockedByTier: safeParseRecord<InboxEffectiveGovernanceState['LockedByTier']>(lockedJson, {}),
      AppliedPolicyIDs: safeParseArray<string>(appliedJson),
      UserPolicyID: userPolicyID,
    };
  }
}

function buildCurrentUserMentionTokens(
  userEmail: string | null | undefined,
  userName: string | null | undefined,
): string[] {
  const tokens = new Set<string>();
  const email = (userEmail ?? '').trim().toLowerCase();
  if (email) {
    tokens.add(email);
    const local = email.split('@')[0];
    if (local && local.length >= 2) {
      tokens.add(`@${local}`);
    }
  }
  const name = (userName ?? '').trim().toLowerCase();
  if (name) {
    tokens.add(`@${name}`);
    const first = name.split(/\s+/)[0];
    if (first && first.length >= 2) {
      tokens.add(`@${first}`);
    }
  }
  return [...tokens];
}

function inferSourceKindFromProviderThreadId(
  providerThreadId: string | null | undefined,
): InboxThreadModel['SourceChannelKind'] {
  if (!providerThreadId) return null;
  if (providerThreadId.startsWith('slack-')) return 'Slack';
  if (providerThreadId.startsWith('teams-')) return 'Teams';
  if (providerThreadId.startsWith('cal-')) return 'Calendar';
  return null;
}

function resolveThreadSourceChannelKind(
  explicitKind: InboxThreadModel['SourceChannelKind'] | undefined,
  messages: ReadonlyArray<InboxMessageModel> | undefined,
  providerThreadId: string | null | undefined,
  driverClass: string,
): InboxThreadModel['SourceChannelKind'] {
  if (messages && messages.length > 0) {
    const nonDraft = [...messages]
      .reverse()
      .find((m) => m.MessageKind !== 'Draft' && m.SourceChannelKind);
    if (nonDraft?.SourceChannelKind) {
      return nonDraft.SourceChannelKind;
    }
    const anyMsg = [...messages].reverse().find((m) => m.SourceChannelKind);
    if (anyMsg?.SourceChannelKind) {
      return anyMsg.SourceChannelKind;
    }
  }
  if (explicitKind) {
    return explicitKind;
  }
  const fromPrefix = inferSourceKindFromProviderThreadId(providerThreadId);
  if (fromPrefix) {
    return fromPrefix;
  }
  if (driverClass === 'LocalJsonMultiSource') {
    return 'Email';
  }
  return null;
}

function resolveFriendlyThreadChannelDisplayName(
  rawDisplayName: string,
  driverClass: string,
  sourceChannelKind: InboxThreadModel['SourceChannelKind'],
): string {
  const isMultiSource =
    driverClass === 'LocalJsonMultiSource' ||
    /local\s+multi-source\s+fixture/i.test(rawDisplayName);
  if (isMultiSource) {
    if (
      sourceChannelKind === 'Email' ||
      sourceChannelKind === 'Calendar' ||
      sourceChannelKind === 'Slack' ||
      sourceChannelKind === 'Teams'
    ) {
      return sourceChannelKind;
    }
    return 'Email';
  }
  const lower = rawDisplayName.trim().toLowerCase();
  if (driverClass === 'OutlookGraph' || lower === 'microsoft outlook') return 'Outlook';
  if (driverClass === 'TeamsDelegatedChannels' || lower === 'teams channels' || lower === 'microsoft teams channels') return 'Teams Channels';
  if (driverClass === 'TeamsDelegatedChat' || lower === 'microsoft teams' || lower === 'microsoft teams chat') return 'Teams';
  if (driverClass === 'GoogleChat' || lower === 'google chat') return 'Google Chat';
  return rawDisplayName;
}

/**
 * Normalize a custom `SnoozedUntil` timestamp into a validated future ISO string,
 * falling back to `now + DEFAULT_QUICK_SNOOZE_HOURS` when omitted, unparseable, or in the past.
 */
export function ResolveEffectiveSnoozeUntilIso(rawCustomSnooze?: string | null): string {
  const nowMs = Date.now();
  const trimmed = rawCustomSnooze?.trim();
  if (trimmed) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > nowMs) {
      return parsed.toISOString();
    }
  }
  return new Date(nowMs + DEFAULT_QUICK_SNOOZE_HOURS * MS_PER_HOUR).toISOString();
}

function normalizeAdapterContentId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (/^cid:/i.test(cleaned)) {
    cleaned = cleaned.slice(4).trim();
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const normalized = cleaned.toLowerCase();
  return normalized || null;
}
