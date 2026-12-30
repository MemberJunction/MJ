import type { InboxSimpleActionOutput, InboxSubmitLinkFeedbackInput } from '@memberjunction/core-entities';
import { ParseSemanticSpanConfiguration, SEMANTIC_SPAN_RESOLVER_ID } from '../registries/semantic-span-types.js';
import { AuthorizeSemanticTarget, DocumentPreviewMetadata, IsSemanticPrincipal, IsSemanticTargetRejected } from '../registries/semantic-mention-recall.js';
import {
  ApplySemanticFeedback, IsSemanticLink, ParseInboxTextQuoteAnchor, PersistSemanticLinks, SemanticPresentation,
  type InboxMentionPresentation,
} from './inbox-semantic-link-service.js';
import { GraphEngine } from '@memberjunction/core-entities';
import { RetractUserGraphProvenance } from '@memberjunction/core-entities-server';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  EscapeSQLString,
  GetGlobalObjectStore,
  GroupByUUID,
  IsValidUUID,
  MJEventType,
  MJGlobal,
  UUIDMap,
  UUIDSet,
  UUIDsEqual,
  UserScopedCacheKey,
} from '@memberjunction/global';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  AgentExecutionContext,
  BaseEntity,
  CompositeKey,
  DatabaseProviderBase,
  EntityPermissionType,
  LogError,
  LogStatus,
  ProjectEntityValuesForUser,
  RunInEntityTransaction,
  RunView,
  ServerOperationScopeManager,
  StampRecordAsSystem,
  UserInfo,
  UserRoleInfo,
  WellKnownUserSource,
  type BaseEntityEvent,
  type IEntityDataProvider,
  type IMetadataProvider,
} from '@memberjunction/core';
import { CompareSlackTs } from '@memberjunction/communication-engine';
import {
  ApplyOptimisticMeetingRsvp,
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
  DeriveCanonicalReactionType,
  NormalizeMeetingInvite,
  NormalizeOutboundInboxHtml,
  NormalizeReactionEmoji,
  ReactionEmojisEqual,
  RenderInboxMarkdownToSafeHtml,
  ResolveEffectiveAttachmentLimits,
  SanitizeOutboundAttachmentFileName,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateOutboundAttachmentMimeType,
  ValidateReactionAgainstCapabilities,
  ValidateSafeHttpsUrl,
  type InboxChannelType,
  type InboxMeetingInviteModel,
  type InboxOutboundAttachmentLimits,
  type InboxReactionCapabilities,
  type InboxRecipientCandidate,
} from '@memberjunction/inbox-core';
import {
  ClearInboxRecipientSearchCache,
  SearchInboxRecipients,
} from './inbox-recipient-search.js';
import {
  AgentUserPolicyEngine,
  BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
  BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
} from '@memberjunction/ai-core-plus';
import type {
  MJAIAgentRequestEntity,
  MJAIAgentUserPolicyEntity,
  MJGraphConceptEntity,
  MJGraphEdgeEntity,
  MJGraphEntity,
  MJInboxAccountEntity,
  MJInboxAgentExtensionEntity,
  MJInboxCategoryEntity,
  MJInboxChannelTypeEntity,
  MJInboxEntityLinkEntity,
  MJInboxEntityResolverEntity,
  MJInboxGovernancePolicyEntity,
  MJInboxMessageEntity,
  MJInboxPromotionSinkEntity,
  MJInboxRuleEntity,
  MJInboxThreadEntity,
  MJTagEntity,
  MJTaggedItemEntity,
  MJUserConnectedAccountEntity,
  MJUserSettingEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  NormalizeCanonicalText,
  ReanchorTextQuote,
  ValidateAndNormalizeRecipients,
  VerifyAudienceHash,
  type InboxRecipient,
  type ReanchorResult,
  VerifyTextQuoteAnchor,
} from '../crypto/inbox-crypto.js';
import {
  CONSUMER_EMAIL_DOMAINS,
  DEFAULT_INBOX_BUSY_CHAT_THRESHOLD,
  DEFAULT_INBOX_READ_DWELL_MS,
  EvaluateProviderActionGovernance,
  EvaluateSendGovernance,
  ExtractExplicitUserGovernanceOverrides,
  HasExplicitUserGovernanceOverridesKey,
  IsWorkflowAgentAllowed,
  LoadAndResolveEffectiveInboxPolicy,
  LoadAndResolveOrgInboxPolicy,
  MICROSOFT_PERSONAL_ACCOUNT_TENANT_ID,
  MergeExplicitUserGovernanceOverrides,
  NormalizeAndValidateInternalDomains,
  type ExplicitUserGovernanceField,
  type ResolvedInboxPolicyResult,
} from '../governance/governance-policy-engine.js';
import {
  ApplyRedactions,
  RunPromotionPreflight,
  UnresolvedRedactionError,
  type RedactionSpan,
} from '../promotion/promotion-service.js';
import { BuildLocalJsonSourceCapabilities } from '../registries/local-json-multisource-helpers.js';
import {
  EvaluateDeterministicRules,
  ValidateInboxRuleJson,
  type InboxRuleEvaluationResult,
  type InboxRuleRecord,
} from '../rules/deterministic-rule-engine.js';
import {
  BaseInboxChannelProvider,
  BuildCanonicalReplyAudience,
  ClassifyProviderFailureKind,
  BeginLocalReadStatePush,
  ClassifyRecipientsServerSide,
  ComputeEmailThreadExternalStatusFromMessages,
  ComputeMergedSourceTags,
  DeriveSourceChannelKind,
  EndLocalReadStatePush,
  ExtractTeamsUnreadOverrideFromMetadata,
  InboxAudienceMismatchError,
  InboxChannelError,
  InboxChannelRegistry,
  IsConfirmedTeamsOutboundMessage,
  IsSafeAttachmentThumbnailMime,
  IsUuidIdentifier,
  MAX_ATTACHMENT_THUMBNAIL_BYTES,
  MapTeamsReactionTypeToEmoji,
  MergeInboxMetadataJson,
  NormalizeReactionTypeForTeams,
  ParseAccountIncludedFolders,
  ParseAccountSourceSyncOptions,
  ParseAccountSyncLookbackDays,
  ReclassifyRecipientsFromAddresses,
  ResolveOrgMaxSyncLookbackDays,
  ResolveOutboundSenderDisplayName,
  ResolveSourceChannelKind,
  TruncateToEntityFieldMaxLength,
  type InboxAccountFolderInfo,
  type TeamsUnreadOverrideMetadata,
  type InboxChannelCapabilities,
  type ProviderActionDescriptor,
  type ProviderActionSemanticAlias,
  type InboxAttachmentContentResult,
  type PersistedInboxAttachmentMetadata,
  type InboxCalendarRsvpResponse,
  type InboxChannelProviderContext,
  type InboxComposeTarget,
  type InboxConversationAudienceResult,
  type InboxDispatchFailureKind,
  type InboxMessageReaction,
  type InboxOutboundAttachment,
  type InboxOutboundValidationResult,
  type InboxThreadParticipantRecord,
} from '../registries/base-channel-provider.js';
import {
  BuildComposeTargetProviderThreadId,
  ParseCalendarThreadProviderId,
  ParseSlackThreadProviderId,
  ParseTeamsThreadProviderId,
} from '../registries/local-json-multisource-helpers.js';
import {
  CollectResolverParticipants,
  DeterministicT0Resolver,
  ToOpaqueSenderCandidates,
  InboxEntityResolverRegistry,
  ParseResolverTargets,
  type DeterministicT0BatchCache,
  type InboxResolverSender,
  type InlineEntityLinkDraft,
} from '../registries/base-entity-resolver.js';
import { InboxPromotionSinkRegistry } from '../registries/inbox-promotion-sink-registry.js';
import { InboxAgentExtensionRegistry } from '../registries/inbox-agent-extension-registry.js';
import {
  InboxMessageActionRegistry,
  type InboxCreateConfirmedLinkParams,
  type InboxCreatedLinkRef,
  type InboxMessageActionContext,
  type InboxMessageActionLinkedRecord,
  type InboxMessageActionOffer,
  type InboxMessageActionParticipant,
  type InboxMessageActionResult,
} from '../registries/base-message-action.js';
import {
  CreatePrincipalContext,
  type InboxPrincipalContext,
  type InboxUISlotName,
  type PrincipalScopedInboxTools,
} from '../registries/base-agent-extension.js';
import {
  FastDecisionToTriageResult,
  type InboxFastDecisionResult,
} from '../ai/inbox-decision-service.js';
import {
  BuildDeterministicFrontDoorContext,
  ExtractSenderCandidatesFromMetadata,
  BuildDraftGroundingFromFrontDoorContext,
  IsSenderConfirmationLink,
  LoadConfirmedSenderResolutions,
  SaveConfirmedSenderResolution,
  SENDER_CONFIRMATION_MARKER_JSON,
  type ConfirmedSenderResolutionEntry,
  type InboxDeterministicFrontDoorContext,
  type InboxFrontDoorVerifyCache,
} from '../front-door/front-door-context.js';
import {
  CanonicalInboxAttachmentId,
  ExtractIndexedContentItemIdsFromMetadata,
  FormatInboxAttachmentSegmentVectorID,
  FormatInboxAttachmentVectorID,
  SegmentInboxAttachmentText,
  ExtractIndexedVectorGenerationsFromMetadata,
  ExtractIndexedVectorIdsFromMetadata,
  ExtractPendingDeletionVectorIdsFromMetadata,
  ExtractVectorDatabaseByVectorIdFromMetadata,
  FormatInboxMessageVectorID,
  type InboxVectorDatabaseRef,
  ParseInboxAttachmentSegmentVectorID,
  ParseInboxMessageVectorID,
  ReplaceAttachmentVectorIds,
  ReplaceMessageVectorIds,
  GetInboxSemanticVectorService,
  type InboxSemanticSearchHit,
} from '../search/inbox-semantic-search.js';
import {
  BuildSafeInboxViewOrderBy,
  CompareThreadsBySafeOrderBy,
  DeleteInboxUserView,
  ExtractInboxUserViewWhereClause,
  ParseSafeInboxSortClauses,
  ListInboxUserViews,
  ResolveInboxUserViewEntity,
  SaveInboxUserView,
  type InboxUserViewSummary,
  type SaveInboxUserViewInput,
} from './inbox-user-views.js';
import {
  InboxAIService,
  IsCustomTriagePromptID,
  MAX_USER_TRIAGE_STEERING_CHARS,
  NormalizePlainTextField,
  SanitizeSuggestedTags,
  type InboxExecutedAutomationSummary,
  type InboxSmartOverrideOptions,
  type InboxTriageProvenance,
  type InboxTriageResult,
} from '../ai/inbox-ai-service.js';
import {
  BuildAgentBindingDenial,
  EvaluateSingleInboxAccountBinding,
  ResolveAgentAccessibleInboxAccountsFromList,
  type AgentAccessibleInboxAccountsResult,
  type InboxAgentBindingDenial,
  type UnboundInboxAccountHint,
} from './inbox-agent-binding-gate.js';
import {
  AUTOMATION_RESERVATION_STALE_MS,
  BuildAutomationIdempotencyKey,
  ClampSimulationSampleSize,
  CountNonEmptyAttachments,
  DefaultInboxWorkflowExecutor,
  ExtractCompletedAutomationKeys,
  ExtractExecutedAutomationKeys,
  ExtractExecutedAutomationReservedAt,
  ExtractExecutedAutomationTokens,
  ExtractPendingReleaseAutomationKeys,
  ExtractPendingReleaseAutomationTokens,
  ExtractRecipientAddressStrings,
  ExtractTriageProvenance,
  HasNonEmptyAttachments,
  INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY,
  INBOX_USER_SETTINGS_KEY,
  IntersectCommittedRuleAutomationsWithLiveRules,
  LEGACY_INBOX_LAYOUT_SETTING_KEY,
  MAX_TRIAGE_PLAN_SNAPSHOTS,
  MergeProposedRulesForSimulation,
  ParseInboxUserSettings,
  ParseTriagePlanSnapshots,
  RunWithBoundedConcurrency,
  SerializeInboxUserSettings,
  SIMULATION_AI_CONCURRENCY,
  type InboxApplyTriagePlanInput,
  type InboxApplyTriagePlanResult,
  type InboxAvailableProviderAction,
  type InboxExecuteProviderActionRequest,
  type InboxExecuteProviderActionServiceResult,
  type InboxExplainThreadTriageResult,
  type InboxPriorRuleSnapshot,
  type InboxRollbackTriagePlanResult,
  type InboxSimulateTriagePlanInput,
  type InboxSimulatedThreadDiff,
  type InboxSimulatedThreadState,
  type InboxTriagePlanSnapshot,
  type InboxTriageSimulationResult,
  type InboxUserSettings,
  type InboxWorkflowExecutor,
} from './inbox-triage-workflow-helpers.js';
import {
  BuildTier2FastDecisionInput,
  EvaluateTier2FastDecisionEscalationForContext,
  RegisterDefaultInboxTriageServiceFactory,
  ResolveAuthoritativeTriageSkipPolicy,
  SelectEffectiveTriageResultForPersistence,
} from '../actions/triage-workflow-actions.js';
import {
  DefaultInboxTriageWorkflowRunner,
  INBOX_TRIAGE_WORKFLOW_SETTING_NAME,
} from './inbox-triage-workflow-runner.js';
import {
  BuildTriageSmartOverrideOptions,
  FromRuleEvaluationSnapshot,
  ToRuleEvaluationSnapshot,
  type ApplyTriageWorkflowOutcomeInput,
  type InboxAppliedTriageOutcome,
  type InboxCommittedTriageState,
  type InboxLoadedTriageContext,
  type InboxTriageEscalationMarker,
  type InboxTriageEscalationReason,
  type InboxTriageIngestionBatchCache,
  type InboxTriagePendingReason,
  type InboxTriageWorkflowRunner,
  type InboxTriageWorkflowServiceRuntime,
  type LoadTriageThreadContextInput,
  type LoadTriageThreadContextResult,
} from './inbox-triage-workflow-types.js';
import {
  GetActiveInboxTriageWorkflowScope,
  IsPlaceholderProviderMessageId,
  LockFreshInboxMessageMetadataJson,
  LockInboxThreadRow,
  RunInInboxServerWriteScope,
  RunInOptionalInboxMessageMetadataTx,
  SupportsInboxEntityTransactions,
  WithInboxMessageMetadataLock,
} from '../entities/inbox-server-scope.js';
import { AgentInboxBindingError } from '../entities/inbox-agent-binding-entity-guard.js';

/** Environment variable supplying the required server HMAC secret for Inbox digests & AudienceHash. */
export const INBOX_HMAC_SECRET_ENV = 'INBOX_HMAC_SECRET';

/** Approval request expiration window in milliseconds (24 hours). */
const APPROVAL_REQUEST_TTL_MS = 24 * 60 * 60 * 1000; // gives human reviewers 1 day to approve/reject agent sends

/** Default thread query page size. */
const DEFAULT_THREAD_LIMIT = 50; // calm inbox stream page size

/** Hour window in milliseconds for autonomous send rate capping. */
const ONE_HOUR_MS = 60 * 60 * 1000; // sliding 60-minute cap for MaxAutoSendsPerHour

/** Default priority assigned when saving a rule without an explicit priority. */
const DEFAULT_RULE_PRIORITY = 100; // allows Org Lock/Default rules to precede user rules cleanly

/** Fallback MaxLength for InboxThread.TriageSummary (NVARCHAR(1000)). */
const DEFAULT_TRIAGE_SUMMARY_MAX_LENGTH = 1000; // Matches InboxThread.TriageSummary NVARCHAR(1000) schema column

/** Fallback MaxLength for MJ: Tags Name and DisplayName (NVARCHAR(255)). */
const DEFAULT_TAG_NAME_MAX_LENGTH = 255; // Matches Tag.Name / Tag.DisplayName NVARCHAR(255) schema columns

/** Fallback MaxLength for InboxMessage.Subject / InboxThread.Subject (NVARCHAR(500)). */
const DEFAULT_INBOX_SUBJECT_MAX_LENGTH = 500; // Matches InboxThread.Subject / InboxMessage.Subject NVARCHAR(500) schema column

/** Maximum preview length stored in InboxThread.Snippet (within NVARCHAR(1000) schema column). */
const DEFAULT_INBOX_SNIPPET_PREVIEW_LENGTH = 240; // Concise UI thread snippet preview length, matching base-channel-provider ingest

/** Fallback MaxLength for InboxEntityLink.TargetDisplayName (NVARCHAR(255)). */
const DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH = 255; // Matches InboxEntityLink.TargetDisplayName NVARCHAR(255) schema column

/** Maximum preview character length embedded in `MJ: AI Agent Requests.Request` for outgoing and forwarded/replied bodies. */
const APPROVAL_BODY_PREVIEW_MAX_LENGTH = 500; // Concise human-review preview in approval request JSON

/** Per-file byte ceiling for outbound attachments (matches Microsoft Graph 3 MiB inline fileAttachment limit). */
const MAX_OUTBOUND_ATTACHMENT_BYTES = 3 * 1024 * 1024; // Microsoft Graph inline fileAttachment ceiling

/** Total byte ceiling across all attachments on a single outbound message. */
const MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024; // prevents oversized GraphQL / DB outbox payloads

/** Signed 32-bit INT max used as the non-tightening MIN identity for untouched User policy ceilings. */
const UNBOUNDED_USER_POLICY_CEILING = 2_147_483_647; // SQL Server INT / PostgreSQL INTEGER max so untouched User rows inherit upper-tier ceilings

/**
 * In-process per-key mutex preventing cancel/flush races, concurrent dispatch races,
 * and per-user agent-send cap (`agent-send:<userId>`) check-then-act races.
 *
 * NOTE: This lock only serializes callers within a single Node/MJAPI process.
 * It does NOT coordinate across multiple MJAPI replicas sharing the same database;
 * multi-replica deployments require a distributed lock or an atomic DB reservation.
 */
const messageLocks = new Map<string, Promise<unknown>>();

async function withMessageLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const key = lockKey.toLowerCase();
  const prev = messageLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  messageLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (messageLocks.get(key) === chained) {
      messageLocks.delete(key);
    }
  }
}

/**
 * Parse and validate a `SnoozedUntil` timestamp.
 * Requires a present, parseable timestamp strictly in the future relative to `now`.
 */
export function ParseAndValidateSnoozeUntil(
  raw: string | Date | null | undefined,
  now: Date = new Date(),
): { Success: boolean; Date?: Date; ErrorMessage?: string } {
  if (raw === null || raw === undefined) {
    return { Success: false, ErrorMessage: 'SnoozedUntil is required when snoozing a thread.' };
  }
  if (typeof raw === 'string' && !raw.trim()) {
    return { Success: false, ErrorMessage: 'SnoozedUntil is required when snoozing a thread.' };
  }
  const parsed = raw instanceof Date ? new Date(raw.getTime()) : new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) {
    return { Success: false, ErrorMessage: 'SnoozedUntil must be a valid ISO-8601 timestamp.' };
  }
  if (parsed.getTime() <= now.getTime()) {
    return { Success: false, ErrorMessage: 'SnoozedUntil must be a timestamp in the future.' };
  }
  return { Success: true, Date: parsed };
}

/**
 * Shared disposition resolver used identically by BOTH production ingestion persistence
 * (`applyAITriageDisposition`) and dry-run `SimulateTriagePlan` (Astra R5-M6).
 * Validates `SnoozeUntilIso` via {@link ParseAndValidateSnoozeUntil} and respects explicit
 * rule-level Archive / Snooze / Collapse precedence.
 */
export function ResolveValidatedTriageDisposition(
  triageResult: Pick<InboxTriageResult, 'Disposition' | 'SnoozeUntilIso'>,
  ruleOutcome: Pick<InboxRuleEvaluationResult, 'Archive' | 'SnoozeUntil' | 'Collapse'> | null,
  now: Date = new Date(),
): { Kind: 'Archive' } | { Kind: 'Snooze'; SnoozedUntil: Date } | { Kind: 'Collapse' } | null {
  // Opus R6-L4: Any explicit rule disposition (Archive, Snooze, or Collapse) takes strict precedence
  // over AI disposition so an AI Snooze never undoes a rule Archive (and vice versa).
  if (ruleOutcome?.Archive || ruleOutcome?.SnoozeUntil || ruleOutcome?.Collapse) {
    return null;
  }
  if (triageResult.Disposition === 'Archive') {
    return { Kind: 'Archive' };
  }
  if (triageResult.Disposition === 'Snooze' && triageResult.SnoozeUntilIso) {
    const parsedSnooze = ParseAndValidateSnoozeUntil(triageResult.SnoozeUntilIso, now);
    if (parsedSnooze.Success && parsedSnooze.Date) {
      return { Kind: 'Snooze', SnoozedUntil: parsedSnooze.Date };
    }
    return null;
  }
  if (triageResult.Disposition === 'Collapse') {
    return { Kind: 'Collapse' };
  }
  return null;
}

const URGENT_ESCALATION_CLAIM_TTL_MS = 5 * 60 * 1000; // 5-minute lease preventing duplicate cross-worker alerts while recovering after crashes
const TRIAGE_CONTEXT_MAX_THREAD_MESSAGES = 50; // Bounds thread context window while fetching newest messages first (Opus R7-H3)
const ESCALATION_TARGET_FALLBACK_SCAN_ROWS = 5; // Small newest-first window to locate the latest non-draft message when explicit MessageID is absent
const PENDING_RULE_RETRY_MAX_ROWS = 100; // Bounds per-sync recovery batch for messages stamped with retryable triagePendingReason (Astra R7-M15 / Opus R7-M6, R10-M4)
const PENDING_RULE_RETRY_LOOKBACK_DAYS = 14; // Bounds triage retry recovery scan window so large mailboxes avoid full-history scans (Opus R8-L2)
const MAX_INGESTION_TRIAGE_RETRY_ATTEMPTS = 3; // Caps bounded next-sync triage retries so persistent failures cannot loop infinitely or repeat paid AI calls indefinitely (Opus R10-M4 / Astra R10-M7)
const RETRYABLE_TRIAGE_PENDING_REASONS: ReadonlySet<InboxTriagePendingReason> = new Set([
  'RULE_LOAD_FAILED',
  'WORKFLOW_RESOLUTION_FAILED',
  'SUPERSESSION_CHECK_FAILED',
  'CORE_SAVE_FAILED',
  'RESERVATION_PERSIST_FAILED',
  'AUTOMATION_PRE_EFFECT_FAILED',
  'TAG_APPLY_INCOMPLETE',
  'ESCALATION_RETRYABLE_CONFLICT',
]);

const INBOX_VIP_WORD_REGEX = /\bvip\b/i;

function matchesInboxVipIndicator(
  categoryName: string | null | undefined,
  tags: ReadonlyArray<string>,
): boolean {
  if (categoryName && INBOX_VIP_WORD_REGEX.test(categoryName)) {
    return true;
  }
  return tags.some((tag) => INBOX_VIP_WORD_REGEX.test(tag));
}

/**
 * Thrown strictly inside the core ingestion triage transaction so `RunInEntityTransaction` rolls
 * back every partial thread/metadata mutation when any save or supersession check fails (Astra R12-H13 / Opus R12-M5).
 */
class InboxCoreTransactionRollbackError extends Error {
  public readonly PendingReason: InboxTriagePendingReason;
  public readonly Aborted: boolean;
  constructor(message: string, pendingReason: InboxTriagePendingReason, aborted: boolean = false) {
    super(message);
    this.name = 'InboxCoreTransactionRollbackError';
    this.PendingReason = pendingReason;
    this.Aborted = aborted;
  }
}

function hasTriageCoreAppliedMarker(metadataJson: string | null | undefined): boolean {
  if (!metadataJson) {
    return false;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return typeof parsed['triageCoreAppliedAt'] === 'string' && parsed['triageCoreAppliedAt'].trim().length > 0;
  } catch {
    return false;
  }
}

function hasTriageUrgentReEnteredMarker(metadataJson: string | null | undefined): boolean {
  if (!metadataJson) {
    return false;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return (
      typeof parsed['triageUrgentReEnteredAt'] === 'string' &&
      parsed['triageUrgentReEnteredAt'].trim().length > 0
    );
  } catch {
    return false;
  }
}

function hasTriageProvenanceCompleteMarker(metadataJson: string | null | undefined): boolean {
  if (!metadataJson) {
    return false;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return (
      typeof parsed['triageProvenanceCompleteAt'] === 'string' &&
      parsed['triageProvenanceCompleteAt'].trim().length > 0
    );
  } catch {
    return false;
  }
}

function hasTriageProvenanceIncompleteMarker(metadataJson: string | null | undefined): boolean {
  if (!metadataJson) {
    return false;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return parsed['triageProvenanceIncomplete'] === true;
  } catch {
    return false;
  }
}

function hasTriageTagsCompleteMarker(metadataJson: string | null | undefined): boolean {
  if (!metadataJson) {
    return false;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return (
      typeof parsed['triageTagsCompleteAt'] === 'string' &&
      parsed['triageTagsCompleteAt'].trim().length > 0
    );
  } catch {
    return false;
  }
}

function hasTriageTagsIncompleteMarker(metadataJson: string | null | undefined): boolean {
  if (!metadataJson) {
    return false;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return parsed['triageTagsIncomplete'] === true;
  } catch {
    return false;
  }
}

function mergeUniqueExecutedActions(
  existing: ReadonlyArray<InboxExecutedAutomationSummary>,
  added: ReadonlyArray<InboxExecutedAutomationSummary>,
): InboxExecutedAutomationSummary[] {
  if (added.length === 0) return [...existing];
  const out = [...existing];
  const actionSignature = (a: InboxExecutedAutomationSummary): string =>
    `${a.RuleID.toLowerCase()}|${a.Kind}|${a.Key.toLowerCase()}|${a.Success ? '1' : '0'}|${a.ExecutedAt}|${a.ErrorMessage ?? ''}`;
  const seen = new Set<string>(existing.map(actionSignature));
  for (const item of added) {
    const sig = actionSignature(item);
    if (!seen.has(sig)) {
      seen.add(sig);
      out.push(item);
    }
  }
  return out;
}

function readTriageCommittedState(metadataJson: string | null | undefined): InboxCommittedTriageState | null {
  if (!metadataJson) {
    return null;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    const raw = parsed['triageCommittedState'];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const obj = raw as Record<string, unknown>;
    const strList = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
    const rawPriority = obj['Priority'];
    const priority =
      rawPriority === 'Urgent' || rawPriority === 'High' || rawPriority === 'Normal' || rawPriority === 'Low'
        ? rawPriority
        : null;
    return {
      Priority: priority,
      CategoryID: typeof obj['CategoryID'] === 'string' ? obj['CategoryID'] : null,
      CategoryName: typeof obj['CategoryName'] === 'string' ? obj['CategoryName'] : null,
      ...(typeof obj['NeedsReply'] === 'boolean' ? { NeedsReply: obj['NeedsReply'] } : {}),
      IsVIP: obj['IsVIP'] === true,
      ...(obj['UrgentReEntered'] === true ? { UrgentReEntered: true } : {}),
      PromptRunID: typeof obj['PromptRunID'] === 'string' ? obj['PromptRunID'] : null,
      ...(typeof obj['TriageTier'] === 'string'
        ? { TriageTier: obj['TriageTier'] as InboxCommittedTriageState['TriageTier'] }
        : {}),
      ...(obj['DecisionPromptRunID'] !== undefined
        ? { DecisionPromptRunID: typeof obj['DecisionPromptRunID'] === 'string' ? obj['DecisionPromptRunID'] : null }
        : {}),
      ...(obj['DecisionModelName'] !== undefined
        ? { DecisionModelName: typeof obj['DecisionModelName'] === 'string' ? obj['DecisionModelName'] : null }
        : {}),
      ...(obj['Confidence'] !== undefined
        ? { Confidence: typeof obj['Confidence'] === 'number' && Number.isFinite(obj['Confidence']) ? obj['Confidence'] : null }
        : {}),
      ...(obj['Disposition'] !== undefined
        ? { Disposition: (obj['Disposition'] ?? null) as InboxCommittedTriageState['Disposition'] }
        : {}),
      ...(Array.isArray(obj['EscalationReasons'])
        ? { EscalationReasons: strList(obj['EscalationReasons']) as InboxCommittedTriageState['EscalationReasons'] }
        : {}),
      SuggestedTags: strList(obj['SuggestedTags']),
      RuleTagsApplied: strList(obj['RuleTagsApplied']),
      TriageCategoryForSource:
        typeof obj['TriageCategoryForSource'] === 'string' ? obj['TriageCategoryForSource'] : null,
      ImportedSourceTags: strList(obj['ImportedSourceTags']),
      MatchedRuleIDs: strList(obj['MatchedRuleIDs']),
      MatchedRuleNames: strList(obj['MatchedRuleNames']),
      ...(obj['RuleOutcome'] && typeof obj['RuleOutcome'] === 'object' && !Array.isArray(obj['RuleOutcome'])
        ? { RuleOutcome: obj['RuleOutcome'] as InboxCommittedTriageState['RuleOutcome'] }
        : {}),
    };
  } catch {
    return null;
  }
}

function readPersistedImportedSourceTags(metadataJson: string | null | undefined): string[] {
  if (!metadataJson) {
    return [];
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    const committed = readTriageCommittedState(metadataJson);
    const rawTags = parsed['triageImportedSourceTags'];
    const pendingTags = Array.isArray(rawTags)
      ? rawTags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    return ComputeMergedSourceTags(committed?.ImportedSourceTags ?? [], pendingTags, 'add');
  } catch {
    return [];
  }
}

function snapshotThreadIngestionFields(thread: MJInboxThreadEntity): InboxThreadIngestionPatch {
  return {
    TriageCategoryID: thread.TriageCategoryID ?? null,
    TriagePriority: thread.TriagePriority ?? null,
    TriageSummary: thread.TriageSummary ?? null,
    Status: thread.Status,
    IsArchived: thread.IsArchived,
    IsRead: thread.IsRead,
    UnreadCount: thread.UnreadCount,
    NeedsReply: thread.NeedsReply,
    SnoozedUntil: thread.SnoozedUntil ?? null,
    CollapsedCount: thread.CollapsedCount ?? 0,
  };
}

function readTriageRetryAttempts(metadataJson: string | null | undefined): number {
  if (!metadataJson) {
    return 0;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    const raw = parsed['triageRetryAttempts'];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  } catch {
    return 0;
  }
}

function readTriagePendingReason(metadataJson: string | null | undefined): InboxTriagePendingReason | null {
  if (!metadataJson) {
    return null;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    const raw = parsed['triagePendingReason'];
    if (typeof raw === 'string' && RETRYABLE_TRIAGE_PENDING_REASONS.has(raw as InboxTriagePendingReason)) {
      return raw as InboxTriagePendingReason;
    }
    return null;
  } catch {
    return null;
  }
}

function readTriagePendingAtIso(metadataJson: string | null | undefined): string | null {
  if (!metadataJson) {
    return null;
  }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    const raw = parsed['triagePendingAt'];
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

const withMessageMetadataLock = WithInboxMessageMetadataLock;
const runInOptionalMessageMetadataTx = RunInOptionalInboxMessageMetadataTx;
const lockFreshMessageMetadataJson = LockFreshInboxMessageMetadataJson;

/**
 * Astra R6-H5: Matches the ambient Inbox triage workflow scope ONLY when provider, user, and
 * thread ALL strictly agree — preventing nested cross-provider/cross-thread standalone calls from
 * consuming another provider's BatchCache, InitiatingAgentFrame, or AppliedOutcome!
 */
function matchActiveTriageScopeForService(
  provider: IMetadataProvider,
  user: UserInfo,
  threadId: string,
) {
  const scope = GetActiveInboxTriageWorkflowScope();
  if (!scope) {
    return null;
  }
  if (scope.Provider !== provider) {
    return null;
  }
  if (!UUIDsEqual(scope.UserID, user.ID) || !UUIDsEqual(scope.ThreadID, threadId)) {
    return null;
  }
  return scope;
}

function mergeAutomationKeysUnion(
  baseMetadataJson: string | null | undefined,
  patch: Record<string, unknown>,
  replaceAutomationKeys = false,
): Record<string, unknown> {
  const mergeKeyList = (existing: string[], incomingRaw: unknown): string[] => {
    const incoming = Array.isArray(incomingRaw)
      ? incomingRaw.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
      : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const k of [...existing, ...incoming]) {
      const norm = k.trim().toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push(k);
      }
    }
    return out;
  };
  let nextPatch = patch;
  if (!replaceAutomationKeys && Array.isArray(patch['executedAutomationKeys'])) {
    const merged = mergeKeyList(ExtractExecutedAutomationKeys(baseMetadataJson), patch['executedAutomationKeys']);
    const existingTokens = ExtractExecutedAutomationTokens(baseMetadataJson);
    const incomingTokensRaw = patch['executedAutomationTokens'];
    const mergedTokens: Record<string, string> = { ...existingTokens };
    if (incomingTokensRaw && typeof incomingTokensRaw === 'object' && !Array.isArray(incomingTokensRaw)) {
      for (const [k, v] of Object.entries(incomingTokensRaw as Record<string, unknown>)) {
        const norm = k.trim().toLowerCase();
        if (norm && typeof v === 'string' && v.trim().length > 0 && !mergedTokens[norm]) {
          mergedTokens[norm] = v.trim();
        }
      }
    }
    const existingReservedAt = ExtractExecutedAutomationReservedAt(baseMetadataJson);
    const incomingReservedRaw = patch['executedAutomationReservedAt'];
    const mergedReservedAt: Record<string, string> = { ...existingReservedAt };
    if (incomingReservedRaw && typeof incomingReservedRaw === 'object' && !Array.isArray(incomingReservedRaw)) {
      for (const [k, v] of Object.entries(incomingReservedRaw as Record<string, unknown>)) {
        const norm = k.trim().toLowerCase();
        if (norm && typeof v === 'string' && v.trim().length > 0 && !mergedReservedAt[norm]) {
          mergedReservedAt[norm] = v.trim();
        }
      }
    }
    nextPatch = {
      ...nextPatch,
      executedAutomationKeys: merged,
      ...(Object.keys(mergedTokens).length > 0 ? { executedAutomationTokens: mergedTokens } : {}),
      ...(Object.keys(mergedReservedAt).length > 0 ? { executedAutomationReservedAt: mergedReservedAt } : {}),
    };
  }
  if (!replaceAutomationKeys && Array.isArray(patch['completedAutomationKeys'])) {
    const mergedCompleted = mergeKeyList(
      ExtractCompletedAutomationKeys(baseMetadataJson),
      patch['completedAutomationKeys'],
    );
    nextPatch = {
      ...nextPatch,
      completedAutomationKeys: mergedCompleted,
    };
  }
  return nextPatch;
}

function isExpiredSnoozedThread(thread: MJInboxThreadEntity, nowMs: number): boolean {
  if (thread.Status !== 'Snoozed' || thread.SnoozedUntil == null) {
    return false;
  }
  const ts = new Date(thread.SnoozedUntil).getTime();
  return !Number.isNaN(ts) && ts <= nowMs;
}

function buildThreadStatusFilterClause(status: string, nowIso: string): string {
  if (status === 'Open') {
    return `(Status = 'Open' OR (Status = 'Snoozed' AND SnoozedUntil IS NOT NULL AND SnoozedUntil <= '${nowIso}'))`;
  }
  if (status === 'Snoozed') {
    return `(Status = 'Snoozed' AND (SnoozedUntil IS NULL OR SnoozedUntil > '${nowIso}'))`;
  }
  return `Status = '${EscapeSQLString(status)}'`;
}

/**
 * Resolve the required server HMAC secret used for canonical body digests and AudienceHash verification.
 * Fails closed when unset — NEVER falls back to a public hard-coded secret.
 */
export function ResolveInboxHmacSecret(explicitSecret?: string): string {
  const secret = (explicitSecret ?? process.env[INBOX_HMAC_SECRET_ENV] ?? '').trim();
  if (!secret) {
    throw new Error(
      `Missing required ${INBOX_HMAC_SECRET_ENV} environment variable. Unified Inbox fails closed without a configured HMAC secret.`,
    );
  }
  return secret;
}

/**
 * Escape SQL `LIKE` wildcards (`\`, `%`, `_`, `[`) for safe literal substring search
 * paired with `ESCAPE '\'`.
 */
export function EscapeInboxLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[');
}

export { CreatePrincipalContext };

/**
 * Result returned by {@link InboxService.SendOrReply} and {@link InboxService.SendDraft}.
 */
export interface InboxSendOutcome {
  Success: boolean;
  ThreadID?: string;
  MessageID?: string;
  OutboxState: MJInboxMessageEntity['OutboxState'];
  OutboxSendsAt?: string;
  AudienceHash?: string;
  ApprovalRequestID?: string;
  ProviderMessageID?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
  BindingDenial?: InboxAgentBindingDenial;
}

/**
 * Live re-anchored offset metadata returned alongside persisted `MJ: Inbox Entity Links`
 * in {@link InboxService.GetThread} (F-12).
 */
export interface ReanchoredInboxLink extends InboxMentionPresentation {
  LinkID: string;
  MessageID: string | null;
  TargetEntityID: string;
  TargetRecordID: string;
  TargetDisplayName?: string | null;
  LinkKind: MJInboxEntityLinkEntity['LinkKind'];
  State: MJInboxEntityLinkEntity['State'];
  Confidence: number;
  MatchedText: string | null;
  Anchor: ReanchorResult | null;
}

/**
 * Server-derived thread list summary computed from readable messages, native tags,
 * and caller-accessible account/channel provenance (including inactive accounts).
 */
export interface InboxThreadSummaryParticipant extends InboxRecipient {
  ExternalUserID?: string | null;
  IsSelf?: boolean;
}

/** Authoritative independent per-view counts scoped to the caller's accessible accounts and active channel/account filter. */
export interface InboxViewCountsSummary {
  Inbox: number;
  NeedsReply: number;
  Starred: number;
  Snoozed: number;
  Archive: number;
  Sent: number;
  Attachments: number;
}

export interface InboxThreadSummary {
  ThreadID: string;
  SenderName: string;
  SenderAddress: string;
  /** Direction of the latest non-draft message driving `Snippet` (`'Inbound' | 'Outbound'`). */
  LastMessageDirection?: MJInboxMessageEntity['Direction'];
  /** ISO timestamp of the latest inbound non-draft message on this thread (for BumpOnOwnReply sorting). */
  LastInboundAt?: string | null;
  /** Sender display name of the latest non-draft message driving `Snippet`. */
  LastMessageSenderName?: string;
  /** Sender address/UPN of the latest non-draft message driving `Snippet`. */
  LastMessageSenderAddress?: string;
  /** Whether the latest committed message was sent by the signed-in user (aware of `Org Shared` accounts). */
  LastMessageIsCurrentUser?: boolean;
  Participants: InboxThreadSummaryParticipant[];
  HasSentMessage: boolean;
  /** Total count of non-inline attachments across committed messages in this thread. */
  AttachmentCount: number;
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
  /** Full provider-metadata-driven capabilities for this thread (zero hardcoded vendor UI branches). */
  Capabilities?: InboxChannelCapabilities;
  /** Optional channel/chat icon URL provided by Graph/provider metadata. */
  ChannelIconUrl?: string | null;
  /** Latest normalized meeting invite metadata on the thread for compact list previews. */
  MeetingInvite?: InboxMeetingInviteModel | null;
}

/**
 * Redacted projection of a team-visible `Shared Snapshot` returned by
 * {@link InboxService.ListSnapshotsForRecord} (F-8).
 */
export interface SharedSnapshotSummary {
  LinkID: string;
  TargetEntityID: string;
  TargetRecordID: string;
  RedactedSnapshotText: string | null;
  PreflightWarningsJSON: string | null;
  PromotedAt: string | null;
  SinkRecordID: string | null;
  RedactionCount: number;
  SinkDriverClass: string | null;
  SinkDisplayName: string | null;
  /** Populated ONLY when the calling viewer has live read access to the originating thread. */
  AccessibleThreadID: string | null;
}

const APPROVAL_BINDING_TAG_REGEX = /\[approval-binding:([0-9a-fA-F]{64})\]\s*$/;
const SHA256_HEX_DIGEST_REGEX = /^[0-9a-fA-F]{64}$/;

/**
 * Immutable snapshot of the source message bound when a `Reply`, `Reply All`, or `Forward`
 * is queued or submitted for approval. Prevents post-queue / post-approval message arrivals
 * or row tampering from silently substituting which message is forwarded or replied to.
 */
export interface BoundReplySource {
  MessageID: string;
  ProviderMessageID: string;
  CanonicalDigest: string;
}

/**
 * Human-readable metadata preview of the bound source message embedded in `MJ: AI Agent Requests.Request`
 * so human approvers can inspect the original sender, subject, and forwarded/replied content preview.
 */
export interface ApprovalReplySourcePreview {
  SenderName: string | null;
  SenderAddress: string | null;
  Subject: string | null;
  BodyPreview: string;
}

/** Canonical attachment descriptor bound into an `InboxSendApproval` HMAC digest and preview. */
export interface CanonicalApprovalAttachment {
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  Sha256: string;
}

/** Optional dispatch-control fields bound into an `InboxSendApproval` HMAC digest. */
export interface ApprovalBindingDispatchOptions {
  MessageKind?: MJInboxMessageEntity['MessageKind'] | null;
  ComposeTarget?: InboxComposeTarget | null;
  CalendarResponse?: InboxCalendarRsvpResponse | null;
  ThreadProviderID?: string | null;
  ReplySource?: BoundReplySource | null;
  Attachments?: ReadonlyArray<InboxOutboundAttachment | CanonicalApprovalAttachment> | null;
}

/**
 * Normalize outbound attachments into a deterministic, content-hashed list
 * `(FileName, ContentType, SizeBytes, Sha256)` for approval previews and HMAC binding.
 */
export function NormalizeApprovalAttachments(
  attachments: ReadonlyArray<InboxOutboundAttachment | CanonicalApprovalAttachment> | null | undefined,
): CanonicalApprovalAttachment[] {
  if (!attachments || attachments.length === 0) {
    return [];
  }
  const normalized: CanonicalApprovalAttachment[] = [];
  for (const att of attachments) {
    const fileName = typeof att.FileName === 'string' ? att.FileName.trim() : '';
    if (!fileName) continue;
    const contentType =
      (typeof att.ContentType === 'string' ? att.ContentType.trim() : '') ||
      'application/octet-stream';
    let sizeBytes: number;
    let sha256: string;
    if ('ContentBase64' in att && typeof att.ContentBase64 === 'string') {
      const buf = Buffer.from(att.ContentBase64.trim(), 'base64');
      sizeBytes = buf.byteLength;
      sha256 = createHash('sha256').update(buf).digest('hex');
    } else if ('Sha256' in att && typeof att.Sha256 === 'string') {
      sizeBytes =
        typeof att.SizeBytes === 'number' && Number.isFinite(att.SizeBytes) ? att.SizeBytes : 0;
      sha256 = att.Sha256.trim().toLowerCase();
    } else {
      continue;
    }
    normalized.push({
      FileName: fileName,
      ContentType: contentType.toLowerCase(),
      SizeBytes: sizeBytes,
      Sha256: sha256,
    });
  }
  normalized.sort((a, b) => {
    if (a.FileName !== b.FileName) return a.FileName.localeCompare(b.FileName);
    if (a.ContentType !== b.ContentType) return a.ContentType.localeCompare(b.ContentType);
    if (a.SizeBytes !== b.SizeBytes) return a.SizeBytes - b.SizeBytes;
    return a.Sha256.localeCompare(b.Sha256);
  });
  return normalized;
}

/**
 * Normalize a {@link BoundReplySource} for stable HMAC digest calculation.
 * Lowercases UUID `MessageID` and hex `CanonicalDigest` for cross-dialect (SQL Server / PostgreSQL)
 * parity while preserving exact case-sensitive `ProviderMessageID`.
 */
export function NormalizeBoundReplySource(
  source: BoundReplySource | null | undefined,
): BoundReplySource | null {
  if (!source) {
    return null;
  }
  const messageId = typeof source.MessageID === 'string' ? source.MessageID.trim().toLowerCase() : '';
  const providerMessageId = typeof source.ProviderMessageID === 'string' ? source.ProviderMessageID.trim() : '';
  const canonicalDigest = typeof source.CanonicalDigest === 'string' ? source.CanonicalDigest.trim().toLowerCase() : '';
  if (
    !messageId ||
    !providerMessageId ||
    IsPlaceholderProviderMessageId(providerMessageId) ||
    !SHA256_HEX_DIGEST_REGEX.test(canonicalDigest)
  ) {
    return null;
  }
  return {
    MessageID: messageId,
    ProviderMessageID: providerMessageId,
    CanonicalDigest: canonicalDigest,
  };
}

function normalizeApprovalMessageKind(
  kind: MJInboxMessageEntity['MessageKind'] | null | undefined,
): MJInboxMessageEntity['MessageKind'] | null {
  if (
    kind === 'Original' ||
    kind === 'Reply' ||
    kind === 'Reply All' ||
    kind === 'Forward' ||
    kind === 'Draft'
  ) {
    return kind;
  }
  return null;
}

function isReplyOrForwardMessageKind(kind: MJInboxMessageEntity['MessageKind'] | null | undefined): boolean {
  return kind === 'Reply' || kind === 'Reply All' || kind === 'Forward';
}

/**
 * Normalize a thread's `ProviderThreadID` into a stable target identifier for approval
 * binding and outbox dispatch verification. Unreconciled placeholder IDs (`local-thr-*`,
 * `graph-sent-*`) and empty/whitespace strings normalize to `null` so brand-new Email
 * composes bind identically across queue, approval, and dispatch while preserving exact
 * case-sensitive provider IDs (e.g. `cal-<event>`, `slack-<channel>`, `teams-<chat>`).
 */
export function NormalizeThreadProviderTarget(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('local-thr-') || trimmed.startsWith('graph-sent-')) {
    return null;
  }
  return trimmed;
}

function normalizeApprovalComposeTarget(
  target: InboxComposeTarget | null | undefined,
): InboxComposeTarget | null {
  if (!target) {
    return null;
  }
  if (target.Source === 'Email') {
    return { Source: 'Email' };
  }
  if (target.Source === 'Slack') {
    const channelId = target.ChannelID.trim();
    if (!channelId) {
      return null;
    }
    const threadTs = typeof target.ThreadTs === 'string' && target.ThreadTs.trim() ? target.ThreadTs.trim() : null;
    return { Source: 'Slack', ChannelID: channelId, ThreadTs: threadTs };
  }
  if (target.Source === 'Teams') {
    const chatId = target.ChatID.trim();
    if (!chatId) {
      return null;
    }
    return { Source: 'Teams', ChatID: chatId };
  }
  return null;
}

function normalizeApprovalCalendarResponse(
  response: InboxCalendarRsvpResponse | null | undefined,
): InboxCalendarRsvpResponse | null {
  if (response === 'Accept' || response === 'TentativelyAccept' || response === 'Decline') {
    return response;
  }
  return null;
}

/**
 * Compute a keyed HMAC-SHA-256 binding digest over the exact message content, dispatch
 * controls, bound reply/forward source, and canonical attachments being approved:
 * `(messageId, canonicalRecipients, subject, body, messageKind, composeTarget,
 * calendarResponse, threadProviderId, replySource, attachments)`. Used to bind
 * `MJ: AI Agent Requests` approvals to immutable message content, conversation target,
 * reply/forward source, and outbound attachment payloads.
 */
export function ComputeApprovalBindingDigest(
  messageId: string,
  recipients: ReadonlyArray<InboxRecipient>,
  subject: string,
  bodyPlainText: string,
  secret: string,
  options?: ApprovalBindingDispatchOptions,
): string {
  const canonicalRecipients = recipients
    .map((r) => `${(r.Role ?? 'To').toLowerCase()}:${r.Address.trim().toLowerCase()}:${r.IsExternal ? '1' : '0'}`)
    .sort()
    .join('|');
  const normalizedMessageKind = normalizeApprovalMessageKind(options?.MessageKind);
  const normalizedTarget = normalizeApprovalComposeTarget(options?.ComposeTarget);
  const normalizedRsvp = normalizeApprovalCalendarResponse(options?.CalendarResponse);
  const normalizedThreadProviderId = NormalizeThreadProviderTarget(options?.ThreadProviderID);
  const normalizedReplySource = NormalizeBoundReplySource(options?.ReplySource);
  const normalizedAttachments = NormalizeApprovalAttachments(options?.Attachments);
  const payload = JSON.stringify({
    v: 5,
    messageId: messageId.trim().toLowerCase(),
    recipients: canonicalRecipients,
    subject: NormalizeCanonicalText(subject),
    body: NormalizeCanonicalText(bodyPlainText),
    messageKind: normalizedMessageKind,
    composeTarget: normalizedTarget,
    calendarResponse: normalizedRsvp,
    threadProviderId: normalizedThreadProviderId,
    replySource: normalizedReplySource,
    attachments: normalizedAttachments,
  });
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function constantTimeDigestEquals(leftHex: string, rightHex: string): boolean {
  const a = Buffer.from(leftHex.toLowerCase(), 'utf8');
  const b = Buffer.from(rightHex.toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function buildDefaultOutboundSubject(
  explicitSubject: string | undefined,
  threadSubject: string | null | undefined,
  messageKind: MJInboxMessageEntity['MessageKind'],
): string {
  if (explicitSubject && explicitSubject.trim().length > 0) {
    return NormalizeCanonicalText(explicitSubject);
  }
  const base = threadSubject ? NormalizeCanonicalText(threadSubject).trim() : '';
  if (!base) {
    return '';
  }
  if (messageKind === 'Forward') {
    return /^(?:fw|fwd)\s*:/i.test(base) ? base : `Fwd: ${base}`;
  }
  if (messageKind === 'Reply' || messageKind === 'Reply All') {
    return /^re\s*:/i.test(base) ? base : `Re: ${base}`;
  }
  return base;
}

function isRealProviderReplyTarget(msg: MJInboxMessageEntity, currentMessageId: string): boolean {
  if (UUIDsEqual(msg.ID, currentMessageId)) return false;
  if (msg.IsDraft) return false;
  if (
    msg.OutboxState === 'Cancelled' ||
    msg.OutboxState === 'Failed' ||
    msg.OutboxState === 'Queued Undo' ||
    msg.OutboxState === 'Pending Approval' ||
    msg.OutboxState === 'Sending'
  ) {
    return false;
  }
  return !IsPlaceholderProviderMessageId(msg.ProviderMessageID);
}

/**
 * Layer 2 Per-User Connected Account Binding Gate for Unified Inbox.
 *
 * - When `agentId == null` (human UI user in Explorer/Mobile/Extension), returns all active
 *   user-accessible `MJ: Inbox Accounts` unchanged with zero binding queries.
 * - When `agentId != null` (AI agent invocation), queries `MJ: User Connected Account Bindings`
 *   for active, scope-valid bindings for `(user, agentId)` and restricts connected accounts
 *   (`UserConnectedAccountID != null`) strictly to the agent's active bound set.
 * - Native accounts without `UserConnectedAccountID` (such as `MJCollaboration`) remain accessible.
 * - Sets `FailClosedAllConnectedUnbound = true` and populates `BindingDenial` (`ErrorCode: 'AGENT_NOT_BOUND'`)
 *   when the user has >= 1 active connected account and the agent has 0 bound connected accounts.
 */
export async function ResolveAgentAccessibleInboxAccounts(
  provider: IMetadataProvider,
  user: UserInfo,
  agentId: string | null | undefined,
): Promise<AgentAccessibleInboxAccountsResult> {
  return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const [ownRes, sharedRes] = await Promise.all([
      rv.RunView<MJInboxAccountEntity>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND IsActive = 1`,
          ResultType: 'entity_object',
        },
        user,
      ),
      rv.RunView<MJInboxAccountEntity>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `AccountScope = 'Org Shared' AND IsActive = 1`,
          ResultType: 'entity_object',
        },
        systemUser,
      ),
    ]);

    const byId = new UUIDMap<MJInboxAccountEntity>();
    if (ownRes.Success) {
      for (const acct of ownRes.Results) {
        if (acct.ID && acct.IsActive !== false) {
          if (acct.AccountScope === 'Org Shared' && !canUserAccessInboxAccount(user, acct)) {
            continue;
          }
          byId.Set(acct.ID, acct);
        }
      }
    }
    if (sharedRes.Success) {
      for (const acct of sharedRes.Results) {
        if (acct.ID && acct.IsActive !== false && canUserAccessInboxAccount(user, acct) && !byId.Has(acct.ID)) {
          byId.Set(acct.ID, acct);
        }
      }
    }

    return ResolveAgentAccessibleInboxAccountsFromList(provider, user, agentId, [...byId.Values()]);
  });
}

function canUserAccessInboxAccount(user: UserInfo, account: MJInboxAccountEntity): boolean {
  if (account.OwnerUserID && UUIDsEqual(account.OwnerUserID, user.ID)) return true;
  if (account.AccountScope === 'Personal') return false;
  if (isInboxAdmin(user)) return true;
  const policy = parseJsonObject(account.SyncPolicyJSON);
  const allowedUsers = new UUIDSet(
    Array.isArray(policy.AuthorizedUserIDs)
      ? policy.AuthorizedUserIDs.filter((id): id is string => typeof id === 'string')
      : [],
  );
  if (allowedUsers.Has(user.ID)) {
    return true;
  }
  const allowedRoles = new UUIDSet(
    Array.isArray(policy.AuthorizedRoleIDs)
      ? policy.AuthorizedRoleIDs.filter((id): id is string => typeof id === 'string')
      : [],
  );
  const userRoles = user.UserRoles?.map((r) => r.RoleID) ?? [];
  return userRoles.some((rid) => allowedRoles.Has(rid));
}

/**
 * Core orchestration service for the MemberJunction Unified Inbox v3 Primitive.
 * All data operations run strictly under the calling `UserInfo` (principal-scoped RLS/FLS).
 */
/** Default maximum entries held in {@link InboxParticipantAvatarCache}. */
export const MAX_PARTICIPANT_AVATAR_CACHE_ENTRIES = 500; // bounds in-memory base64 avatar footprint

/** Default TTL (30 minutes) for cached external profile avatars and negative 404 misses. */
export const PARTICIPANT_AVATAR_CACHE_TTL_MS = 30 * 60 * 1000; // balances Graph rate limits with photo freshness

/** Graph v1.0 base URL for delegated user photo lookups. */
const GRAPH_AVATAR_BASE_URL = 'https://graph.microsoft.com/v1.0';

/** `MJ: User Settings` key storing optional personal-account plain-English AI Triage Steering. */
export const INBOX_TRIAGE_STEERING_SETTING_KEY = 'Inbox/TriageSteering';

interface AvatarCacheEntry {
  DataUrl: string | null;
  ExpiresAtMs: number;
}

/**
 * Bounded LRU + TTL cache for external participant profile photos.
 * Strictly partitioned by `(AccountID, UserIdentifier)` so cached photos are NEVER shared
 * across different connected accounts or tenants, and caches negative 404 misses (`null`).
 */
export class InboxParticipantAvatarCache {
  private readonly entries = new Map<string, AvatarCacheEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(
    maxEntries = MAX_PARTICIPANT_AVATAR_CACHE_ENTRIES,
    ttlMs = PARTICIPANT_AVATAR_CACHE_TTL_MS,
  ) {
    this.maxEntries = Math.max(1, maxEntries);
    this.ttlMs = Math.max(1000, ttlMs);
  }

  private buildKey(accountID: string, userIdentifier: string): string {
    return `${accountID.trim().toLowerCase()}::${userIdentifier.trim().toLowerCase()}`;
  }

  public Get(accountID: string, userIdentifier: string, nowMs = Date.now()): { Hit: true; DataUrl: string | null } | { Hit: false } {
    const key = this.buildKey(accountID, userIdentifier);
    const found = this.entries.get(key);
    if (!found) return { Hit: false };
    if (found.ExpiresAtMs <= nowMs) {
      this.entries.delete(key);
      return { Hit: false };
    }
    this.entries.delete(key);
    this.entries.set(key, found);
    return { Hit: true, DataUrl: found.DataUrl };
  }

  public Set(accountID: string, userIdentifier: string, dataUrl: string | null, nowMs = Date.now()): void {
    const key = this.buildKey(accountID, userIdentifier);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, { DataUrl: dataUrl, ExpiresAtMs: nowMs + this.ttlMs });
  }

  public get Size(): number {
    return this.entries.size;
  }

  public Clear(): void {
    this.entries.clear();
  }
}

const MAX_ATTACHMENT_THUMBNAIL_CACHE_ENTRIES = 250; // bounds server RAM (~250 * <=512 KiB worst case, typically ~20 KiB each)
const ATTACHMENT_THUMBNAIL_CACHE_TTL_MS = 10 * 60_000; // 10-minute positive thumbnail TTL avoids hammering Graph on thread re-renders
const ATTACHMENT_THUMBNAIL_NEGATIVE_CACHE_TTL_MS = 60_000; // 1-minute negative TTL avoids repeated 404s while allowing quick recovery

interface ThumbnailCacheEntry {
  Result: InboxAttachmentContentResult;
  ExpiresAtMs: number;
}

/**
 * Bounded per-user in-memory LRU cache for lightweight document/image attachment thumbnails.
 * Strictly keyed via `UserScopedCacheKey(userID, ...)` so one user's SharePoint/OneDrive or
 * mailbox thumbnail can NEVER be served to another user (FLS user-keyed cache invariant).
 */
export class InboxAttachmentThumbnailCache {
  private readonly entries = new Map<string, ThumbnailCacheEntry>();
  private readonly maxEntries: number;
  private readonly positiveTtlMs: number;
  private readonly negativeTtlMs: number;

  constructor(
    maxEntries = MAX_ATTACHMENT_THUMBNAIL_CACHE_ENTRIES,
    positiveTtlMs = ATTACHMENT_THUMBNAIL_CACHE_TTL_MS,
    negativeTtlMs = ATTACHMENT_THUMBNAIL_NEGATIVE_CACHE_TTL_MS,
  ) {
    this.maxEntries = Math.max(1, maxEntries);
    this.positiveTtlMs = Math.max(1000, positiveTtlMs);
    this.negativeTtlMs = Math.max(1000, negativeTtlMs);
  }

  private buildKey(userID: string | null | undefined, messageID: string, attachmentID: string): string | null {
    return UserScopedCacheKey(
      userID,
      'inbox-att-thumb',
      messageID.trim().toLowerCase(),
      attachmentID.trim().toLowerCase(),
    );
  }

  public Get(
    userID: string | null | undefined,
    messageID: string,
    attachmentID: string,
    nowMs = Date.now(),
  ): { Hit: true; Result: InboxAttachmentContentResult } | { Hit: false } {
    const key = this.buildKey(userID, messageID, attachmentID);
    if (!key) {
      return { Hit: false };
    }
    const found = this.entries.get(key);
    if (!found) {
      return { Hit: false };
    }
    if (found.ExpiresAtMs <= nowMs) {
      this.entries.delete(key);
      return { Hit: false };
    }
    this.entries.delete(key);
    this.entries.set(key, found);
    return { Hit: true, Result: { ...found.Result } };
  }

  public Set(
    userID: string | null | undefined,
    messageID: string,
    attachmentID: string,
    result: InboxAttachmentContentResult,
    nowMs = Date.now(),
  ): void {
    const key = this.buildKey(userID, messageID, attachmentID);
    if (!key) {
      // Never cache without a valid per-user scope key.
      return;
    }
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    const ttl = result.Success ? this.positiveTtlMs : this.negativeTtlMs;
    this.entries.set(key, { Result: { ...result }, ExpiresAtMs: nowMs + ttl });
  }

  public get Size(): number {
    return this.entries.size;
  }

  public Clear(): void {
    this.entries.clear();
  }
}
/**
 * Combine organization-configured `InternalDomains` with the connected account's own non-consumer
 * email domain (e.g. `cheese-federation.org` for `claire@cheese-federation.org`) so replying to yourself or a
 * colleague on the same work domain doesn't falsely trigger the External recipient warning.
 *
 * Security invariants:
 * - Never appends a consumer/ISP domain (`CONSUMER_EMAIL_DOMAINS`) or Microsoft personal-account tenant (`9188040d-...`).
 * - When `options.LockedByLowerTier === true` (a Department/Role/User policy explicitly narrowed `InternalDomains`,
 *   including to `[]`), strictly respects that narrowing and NEVER re-widens via account inference.
 */
export function ResolveEffectiveInternalDomains(
  orgInternalDomains: ReadonlyArray<string>,
  accountAddressOrHandle: string | null | undefined,
  options?: { LockedByLowerTier?: boolean; AccountTenantID?: string | null },
): string[] {
  const normalizedOrg = NormalizeAndValidateInternalDomains(orgInternalDomains).Valid;
  if (options?.LockedByLowerTier) {
    return normalizedOrg;
  }
  const tenantLower = (options?.AccountTenantID ?? '').trim().toLowerCase();
  if (tenantLower && tenantLower === MICROSOFT_PERSONAL_ACCOUNT_TENANT_ID) {
    return normalizedOrg;
  }
  const seen = new Set<string>(normalizedOrg);
  const out = [...normalizedOrg];
  const addr = (accountAddressOrHandle ?? '').trim().toLowerCase();
  const at = addr.lastIndexOf('@');
  if (at > 0) {
    const acctDomain = addr.slice(at + 1).trim();
    const validatedAcct = NormalizeAndValidateInternalDomains([acctDomain]).Valid;
    for (const d of validatedAcct) {
      if (!CONSUMER_EMAIL_DOMAINS.has(d) && !seen.has(d)) {
        seen.add(d);
        out.push(d);
      }
    }
  }
  return out;
}

/** Check whether a reaction user descriptor matches a given MJ viewer/actor. */
function reactionUserMatchesActor(
  userEntry: { ID?: string; Email?: string; Name: string; IsSelf?: boolean },
  actor: { UserID?: string | null; Email?: string | null; Name?: string | null },
  allowPersonalSelfMarker: boolean,
): boolean {
  const actorIdLower = (actor.UserID ?? '').trim().toLowerCase();
  const actorEmailLower = (actor.Email ?? '').trim().toLowerCase();
  const actorNameLower = (actor.Name ?? '').trim().toLowerCase();
  if (actorIdLower.length > 0 && (userEntry.ID ?? '').trim().toLowerCase() === actorIdLower) {
    return true;
  }
  if (actorEmailLower.length > 0 && (userEntry.Email ?? '').trim().toLowerCase() === actorEmailLower) {
    return true;
  }
  if (actorNameLower.length > 0 && userEntry.Name.trim().toLowerCase() === actorNameLower) {
    return true;
  }
  return allowPersonalSelfMarker && userEntry.IsSelf === true;
}

/**
 * Project persisted message reactions for a specific viewing principal so `ReactedByMe`
 * is always accurate per-caller on Org Shared mailboxes (H2) instead of leaking the last writer's state.
 */
export function ProjectReactionsForViewer(
  reactions: ReadonlyArray<InboxMessageReaction>,
  viewer: { UserID?: string | null; Email?: string | null; Name?: string | null },
  options?: { IsOrgShared?: boolean },
): InboxMessageReaction[] {
  const allowPersonalSelfMarker = !options?.IsOrgShared;
  return reactions.map((item) => {
    const matched = item.Users.some((u) => reactionUserMatchesActor(u, viewer, allowPersonalSelfMarker));
    return {
      ...item,
      Users: item.Users.map((u) => ({ ...u })),
      ReactedByMe: matched || (allowPersonalSelfMarker && Boolean(item.ReactedByMe)),
    };
  });
}

/** Apply an immutable add/remove reaction toggle on a message's persisted reactions array. */
export function ApplyMessageReactionToggle(
  existing: ReadonlyArray<InboxMessageReaction>,
  reactionTypeOrEmoji: string,
  action: 'add' | 'remove',
  actor: { UserID?: string | null; Email?: string | null; Name: string },
  options?: { MaxPerMessagePerUser?: number; IsOrgShared?: boolean },
): InboxMessageReaction[] {
  const emoji = NormalizeReactionEmoji(reactionTypeOrEmoji) || MapTeamsReactionTypeToEmoji(reactionTypeOrEmoji);
  const canonicalType = DeriveCanonicalReactionType(emoji) || NormalizeReactionTypeForTeams(reactionTypeOrEmoji);
  const typeLower = canonicalType.toLowerCase();
  const singlePerUser = options?.MaxPerMessagePerUser === 1;
  const allowPersonalSelfMarker = !options?.IsOrgShared;

  const matchesActor = (u: { ID?: string; Email?: string; Name: string; IsSelf?: boolean }): boolean =>
    reactionUserMatchesActor(u, actor, allowPersonalSelfMarker);

  const next: InboxMessageReaction[] = [];
  let foundBucket = false;

  for (const item of existing) {
    const isTarget =
      item.ReactionType.trim().toLowerCase() === typeLower || ReactionEmojisEqual(item.Emoji, emoji);
    if (!isTarget) {
      if (action === 'add' && singlePerUser) {
        // On Org Shared mailboxes with single-reaction-per-mailbox semantics (e.g. Outlook OwnerReactionType),
        // replacing the mailbox reaction clears any prior MJ-recorded mailbox reaction cleanly.
        const remainingUsers = options?.IsOrgShared
          ? []
          : item.Users.filter((u) => !matchesActor(u)).map((u) => ({ ...u }));
        if (remainingUsers.length > 0) {
          next.push({
            ...item,
            Count: remainingUsers.length,
            Users: remainingUsers,
            ReactedByMe: false,
          });
        }
      } else {
        next.push({ ...item, Users: item.Users.map((u) => ({ ...u })) });
      }
      continue;
    }
    foundBucket = true;
    const filteredUsers = item.Users.filter((u) => !matchesActor(u)).map((u) => ({ ...u }));
    if (action === 'add') {
      filteredUsers.push({
        ...(actor.UserID ? { ID: actor.UserID } : {}),
        ...(actor.Email?.trim() ? { Email: actor.Email.trim() } : {}),
        Name: actor.Name || 'You',
        ...(allowPersonalSelfMarker ? { IsSelf: true } : {}),
      });
      next.push({
        Emoji: item.Emoji || emoji,
        ReactionType: item.ReactionType || canonicalType,
        Count: filteredUsers.length,
        Users: filteredUsers,
        ReactedByMe: true,
      });
    } else if (filteredUsers.length > 0) {
      next.push({
        Emoji: item.Emoji || emoji,
        ReactionType: item.ReactionType || canonicalType,
        Count: filteredUsers.length,
        Users: filteredUsers,
        ReactedByMe: false,
      });
    }
  }

  if (!foundBucket && action === 'add') {
    next.push({
      Emoji: emoji,
      ReactionType: canonicalType,
      Count: 1,
      Users: [
        {
          ...(actor.UserID ? { ID: actor.UserID } : {}),
          ...(actor.Email?.trim() ? { Email: actor.Email.trim() } : {}),
          Name: actor.Name || 'You',
          ...(allowPersonalSelfMarker ? { IsSelf: true } : {}),
        },
      ],
      ReactedByMe: true,
    });
  }

  return next;
}

export class InboxService implements InboxTriageWorkflowServiceRuntime {
  private readonly avatarCache = new InboxParticipantAvatarCache();
  private readonly avatarInFlight = new Map<
    string,
    Promise<{ Success: boolean; DataUrl: string | null; Cached?: boolean; ErrorMessage?: string }>
  >();
  private readonly thumbnailCache = new InboxAttachmentThumbnailCache();
  public readonly ChannelRegistry = new InboxChannelRegistry();
  public readonly ResolverRegistry = new InboxEntityResolverRegistry();
  public readonly PromotionSinkRegistry = new InboxPromotionSinkRegistry();
  public readonly AgentExtensionRegistry = new InboxAgentExtensionRegistry();
  public readonly MessageActionRegistry = new InboxMessageActionRegistry();
  public readonly AIService: InboxAIService;
  private readonly workflowExecutor: InboxWorkflowExecutor;
  private readonly triageWorkflowRunner: InboxTriageWorkflowRunner;
  private readonly triageWorkflowApplicationId: string | null;
  private readonly requireConfiguredWorkflow: boolean;

  private readonly hmacSecret: string;
  /** Per-(principal, thread) serialization queue preventing concurrent ConfirmSenderDisambiguation races (R2-H2). */
  private static readonly senderConfirmLocks = new Map<string, Promise<unknown>>();
  /** Per-message serialization queue preventing overlapping reaction toggles from clobbering MetadataJSON (M2). */
  private static readonly reactionLocks = new Map<string, Promise<unknown>>();
  /** Per-message serialization queue preventing overlapping RSVP writes from clobbering MetadataJSON. */
  private static readonly rsvpLocks = new Map<string, Promise<unknown>>();

  constructor(options?: {
    HmacSecret?: string;
    AIService?: InboxAIService;
    WorkflowExecutor?: InboxWorkflowExecutor;
    TriageWorkflowRunner?: InboxTriageWorkflowRunner;
    TriageWorkflowApplicationID?: string | null;
    RequireConfiguredWorkflow?: boolean;
  }) {
    this.hmacSecret = ResolveInboxHmacSecret(options?.HmacSecret);
    this.AIService = options?.AIService ?? new InboxAIService();
    this.workflowExecutor = options?.WorkflowExecutor ?? new DefaultInboxWorkflowExecutor();
    this.triageWorkflowRunner = options?.TriageWorkflowRunner ?? new DefaultInboxTriageWorkflowRunner();
    this.triageWorkflowApplicationId = options?.TriageWorkflowApplicationID ?? null;
    this.requireConfiguredWorkflow = options?.RequireConfiguredWorkflow === true;
  }

  /** Exposed read-only secret accessor strictly for internal dispatcher / channel context wiring. */
  public get HmacSecret(): string {
    return this.hmacSecret;
  }

  /**
   * Discover `MJ: User Connected Accounts` owned by `user` whose `TypeID` matches an active
   * `MJ: Inbox Channel Types.UserConnectedAccountTypeID` and ensure matching `MJ: Inbox Accounts`
   * rows exist. Checks every `Save()` return value.
   */
  public async DiscoverConnectedAccounts(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ CreatedCount: number; Accounts: MJInboxAccountEntity[]; Errors: string[] }> {
    const rv = RunView.FromMetadataProvider(provider);
    const [chRes, accRes, ucaRes] = await Promise.all([
      rv.RunView<MJInboxChannelTypeEntity>(
        { EntityName: 'MJ: Inbox Channel Types', ExtraFilter: 'IsActive = 1', ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJInboxAccountEntity>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}'`,
          ResultType: 'entity_object',
        },
        user,
      ),
      rv.RunView<MJUserConnectedAccountEntity>(
        {
          EntityName: 'MJ: User Connected Accounts',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Status = 'Connected'`,
          ResultType: 'entity_object',
        },
        user,
      ),
    ]);

    const errors: string[] = [];
    if (!chRes.Success) errors.push(`Channel types load failed: ${chRes.ErrorMessage}`);
    if (!accRes.Success) errors.push(`Inbox accounts load failed: ${accRes.ErrorMessage}`);
    if (!ucaRes.Success) errors.push(`Connected accounts load failed: ${ucaRes.ErrorMessage}`);
    if (errors.length > 0) {
      return { CreatedCount: 0, Accounts: accRes.Success ? accRes.Results : [], Errors: errors };
    }

    const existingAccounts = [...accRes.Results];
    const existingPairs = new Set<string>(
      existingAccounts
        .filter((a) => a.UserConnectedAccountID)
        .map((a) => `${a.UserConnectedAccountID!.toLowerCase()}:${a.ChannelTypeID.toLowerCase()}`),
    );
    const channelTypesByUcaType = GroupByUUID(
      chRes.Results.filter((ct) => ct.UserConnectedAccountTypeID),
      (ct) => ct.UserConnectedAccountTypeID!,
    );
    const teamsChannelTypes = chRes.Results.filter((ct) => ct.DriverClass === 'TeamsDelegatedChat');
    const ucaTypeCodeById = await this.loadConnectedAccountTypeCodes(provider, user, ucaRes.Results);
    let createdCount = 0;

    for (const uca of ucaRes.Results) {
      const matchingTypes = [...(channelTypesByUcaType.Get(uca.TypeID) ?? [])];
      const matchingTypeIds = new UUIDSet(matchingTypes.map((m) => m.ID));
      const typeCode = (ucaTypeCodeById.Get(uca.TypeID) ?? '').toLowerCase();
      if (typeCode === 'microsoft365' || typeCode === 'microsoft-teams' || typeCode === 'teams') {
        for (const tct of teamsChannelTypes) {
          if (!matchingTypeIds.Has(tct.ID)) {
            matchingTypeIds.Add(tct.ID);
            matchingTypes.push(tct);
          }
        }
      }
      for (const ct of matchingTypes) {
        const pairKey = `${uca.ID.toLowerCase()}:${ct.ID.toLowerCase()}`;
        if (existingPairs.has(pairKey)) {
          continue;
        }
        const acct = await provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', user);
        acct.ChannelTypeID = ct.ID;
        acct.OwnerUserID = user.ID;
        acct.UserConnectedAccountID = uca.ID;
        acct.AccountScope = 'Personal';
        const baseLabel = uca.Label || uca.DisplayName || (uca.ExternalEmail ?? user.Email);
        acct.DisplayLabel =
          ct.DriverClass === 'TeamsDelegatedChat'
            ? `${baseLabel} — Teams`
            : uca.Label || uca.DisplayName || `${ct.DisplayName} (${uca.ExternalEmail ?? user.Email})`;
        acct.AddressOrHandle = uca.ExternalEmail ?? user.Email;
        if (ct.DriverClass === 'OutlookGraph') {
          acct.SyncPolicyJSON = JSON.stringify({ includedFolders: ['Inbox'] });
        } else if (ct.DriverClass === 'GmailOAuth') {
          acct.SyncPolicyJSON = JSON.stringify({ includedFolders: ['INBOX'] });
        }
        acct.HealthStatus = 'Healthy';
        acct.IsActive = true;
        if (!(await acct.Save())) {
          errors.push(
            `Failed to create Inbox account for connected account '${uca.ID}': ${acct.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
          continue;
        }
        existingPairs.add(pairKey);
        existingAccounts.push(acct);
        createdCount++;
      }
    }

    const collabCreated = await this.provisionNativeCollaborationAccounts(
      provider,
      user,
      chRes.Results,
      existingAccounts,
      errors,
    );
    createdCount += collabCreated;

    return { CreatedCount: createdCount, Accounts: existingAccounts, Errors: errors };
  }

  private async loadConnectedAccountTypeCodes(
    provider: IMetadataProvider,
    user: UserInfo,
    connectedAccounts: ReadonlyArray<MJUserConnectedAccountEntity>,
  ): Promise<UUIDMap<string>> {
    const out = new UUIDMap<string>();
    const typeIds = [...new UUIDSet(connectedAccounts.map((u) => u.TypeID).filter(Boolean))];
    if (typeIds.length === 0 || !provider.EntityByName('MJ: User Connected Account Types')) {
      return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const inList = typeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const res = await rv.RunView<{ ID: string; Code: string }>(
      {
        EntityName: 'MJ: User Connected Account Types',
        Fields: ['ID', 'Code'],
        ExtraFilter: `ID IN (${inList})`,
        ResultType: 'simple',
      },
      user,
    );
    if (res.Success) {
      for (const row of res.Results) {
        if (row.ID && row.Code) out.Set(row.ID, row.Code);
      }
    }
    return out;
  }

  /**
   * Download attachment bytes (or lightweight raster `'thumbnail'` preview) for a message after
   * verifying live principal-scoped RLS ownership of the message, its thread, and its account.
   */
  public async GetAttachmentContent(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    attachmentId: string,
    variant: 'full' | 'thumbnail' = 'full',
  ): Promise<InboxAttachmentContentResult> {
    if (!messageId?.trim() || !attachmentId?.trim()) {
      return { Success: false, ErrorMessage: 'MessageID and AttachmentID are required.' };
    }
    const msg = await this.loadAccessibleMessage(provider, user, messageId.trim());
    if (!msg) {
      return { Success: false, ErrorMessage: 'Message not found or access denied.' };
    }
    const threadAccess = await this.LoadAccessibleThread(provider, user, msg.ThreadID);
    if (!threadAccess) {
      return { Success: false, ErrorMessage: 'Thread not found or access denied.' };
    }
    const account = await this.loadAccount(provider, user, msg.AccountID);
    if (!account) {
      return { Success: false, ErrorMessage: 'Inbox account not found or access denied.' };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType || !channelType.IsActive) {
      return { Success: false, ErrorMessage: 'Channel type not found or inactive.' };
    }

    // Verify the requested attachment belongs to this persisted message (exact AttachmentID or inline cid:<contentId>).
    const storedAttachments = this.parsePersistedAttachments(msg.AttachmentsJSON);
    const requestedKey = attachmentId.trim();
    const isCidLookup = /^cid:/i.test(requestedKey);
    const normalizedRequestedCid = isCidLookup ? normalizeMessageContentId(requestedKey) : '';
    const matched =
      storedAttachments.find((att) => att.AttachmentKey === requestedKey) ??
      (normalizedRequestedCid
        ? storedAttachments.find((att) => att.ContentID && att.ContentID === normalizedRequestedCid)
        : undefined);

    if (!msg.ProviderMessageID?.trim()) {
      return { Success: false, ErrorMessage: 'Message does not have a provider message ID.' };
    }

    if (!matched) {
      // Lazy fallback for already-synced HTML emails whose AttachmentsJSON predates inline ContentID capture:
      // strictly verify msg.BodyHTML actually references this cid: before resolving from the provider.
      if (!isCidLookup || !normalizedRequestedCid) {
        return { Success: false, ErrorMessage: 'Attachment not found on this message.' };
      }
      if (!messageBodyReferencesCid(msg.BodyHTML, normalizedRequestedCid)) {
        return { Success: false, ErrorMessage: 'Inline attachment not referenced by this message.' };
      }
      try {
        const driver = this.ChannelRegistry.ResolveDriver(channelType);
        const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
        const inlineRes = await driver.ResolveInlineAttachmentByContentID(
          this.buildChannelContext(provider, user, channelType, account, resolvedPolicy.EffectivePolicy.InternalDomains),
          { ProviderMessageID: msg.ProviderMessageID, ContentID: normalizedRequestedCid },
        );
        if (inlineRes.Success && !isSafeInlineCidImageMime(inlineRes.ContentType)) {
          return { Success: false, ErrorMessage: 'Inline cid: attachment content type is not a safe raster image.' };
        }
        return inlineRes;
      } catch (err) {
        return {
          Success: false,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (isCidLookup && matched.ContentType && !isSafeInlineCidImageMime(matched.ContentType)) {
      return { Success: false, ErrorMessage: 'Inline cid: attachment content type is not a safe raster image.' };
    }

    if (variant === 'thumbnail') {
      const cached = this.thumbnailCache.Get(user.ID, msg.ID, matched.AttachmentKey);
      if (cached.Hit) {
        return cached.Result;
      }
      try {
        const driver = this.ChannelRegistry.ResolveDriver(channelType);
        const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
        const thumbRes = await driver.GetAttachmentThumbnail(
          this.buildChannelContext(provider, user, channelType, account, resolvedPolicy.EffectivePolicy.InternalDomains),
          {
            ProviderMessageID: msg.ProviderMessageID,
            AttachmentID: matched.AttachmentKey,
            Attachment: matched.Metadata,
            MetadataJSON: msg.MetadataJSON ?? null,
          },
        );
        let safeResult: InboxAttachmentContentResult = thumbRes;
        if (thumbRes.Success) {
          const byteLen = thumbRes.Base64Content
            ? Buffer.from(thumbRes.Base64Content, 'base64').byteLength
            : 0;
          if (!thumbRes.Base64Content || !IsSafeAttachmentThumbnailMime(thumbRes.ContentType) || byteLen > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
            safeResult = { Success: false, ErrorMessage: 'Thumbnail did not meet safe raster image or size limits.' };
          }
        }
        this.thumbnailCache.Set(user.ID, msg.ID, matched.AttachmentKey, safeResult);
        return safeResult;
      } catch (err) {
        const errResult: InboxAttachmentContentResult = {
          Success: false,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
        this.thumbnailCache.Set(user.ID, msg.ID, matched.AttachmentKey, errResult);
        return errResult;
      }
    }

    try {
      const driver = this.ChannelRegistry.ResolveDriver(channelType);
      const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const fetched = await driver.GetAttachmentContent(
        this.buildChannelContext(provider, user, channelType, account, resolvedPolicy.EffectivePolicy.InternalDomains),
        {
          ProviderMessageID: msg.ProviderMessageID,
          AttachmentID: matched.AttachmentKey,
          Attachment: matched.Metadata,
          MetadataJSON: msg.MetadataJSON ?? null,
        },
      );
      if (isCidLookup && fetched.Success && !isSafeInlineCidImageMime(fetched.ContentType || matched.ContentType)) {
        return { Success: false, ErrorMessage: 'Inline cid: attachment content type is not a safe raster image.' };
      }
      return fetched;
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private parsePersistedAttachments(
    rawJson: string | null | undefined,
  ): Array<{
    AttachmentKey: string;
    FileName: string;
    ContentType: string;
    SizeBytes: number;
    IsInline: boolean;
    ContentID: string | null;
    Metadata: PersistedInboxAttachmentMetadata;
  }> {
    if (!rawJson || !rawJson.trim()) return [];
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (!Array.isArray(parsed)) return [];
      const out: Array<{
        AttachmentKey: string;
        FileName: string;
        ContentType: string;
        SizeBytes: number;
        IsInline: boolean;
        ContentID: string | null;
        Metadata: PersistedInboxAttachmentMetadata;
      }> = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const key = typeof rec['ID'] === 'string' ? rec['ID'] : typeof rec['id'] === 'string' ? rec['id'] : '';
        const rawCid =
          typeof rec['ContentID'] === 'string'
            ? rec['ContentID']
            : typeof rec['contentId'] === 'string'
              ? rec['contentId']
              : '';
        const normalizedCid = normalizeMessageContentId(rawCid) || null;
        const name =
          typeof rec['FileName'] === 'string'
            ? rec['FileName']
            : typeof rec['Name'] === 'string'
              ? rec['Name']
              : typeof rec['name'] === 'string'
                ? rec['name']
                : normalizedCid ?? '';
        if (!key || !name) continue;
        const contentType =
          typeof rec['ContentType'] === 'string'
            ? rec['ContentType']
            : typeof rec['contentType'] === 'string'
              ? rec['contentType']
              : 'application/octet-stream';
        const sizeBytes =
          typeof rec['SizeBytes'] === 'number'
            ? rec['SizeBytes']
            : typeof rec['size'] === 'number'
              ? rec['size']
              : 0;
        const rawExternalUrl =
          typeof rec['ExternalUrl'] === 'string'
            ? rec['ExternalUrl']
            : typeof rec['contentUrl'] === 'string'
              ? rec['contentUrl']
              : undefined;
        const safeExternalUrl = ValidateSafeHttpsUrl(rawExternalUrl);
        const safeThumbnailUrl = ValidateSafeHttpsUrl(
          typeof rec['ThumbnailUrl'] === 'string' ? rec['ThumbnailUrl'] : rec['thumbnailUrl'],
        );
        const rawKind = rec['AttachmentKind'];
        const attachmentKind: PersistedInboxAttachmentMetadata['AttachmentKind'] =
          rawKind === 'File' || rawKind === 'Reference' || rawKind === 'HostedImage' || rawKind === 'Card'
            ? rawKind
            : undefined;
        const sourceLabel =
          typeof rec['SourceLabel'] === 'string' && rec['SourceLabel'].trim()
            ? rec['SourceLabel'].trim()
            : undefined;
        const metadata: PersistedInboxAttachmentMetadata = {
          ID: key,
          FileName: name,
          ContentType: contentType,
          SizeBytes: sizeBytes,
          ...(typeof rec['IsInline'] === 'boolean' ? { IsInline: rec['IsInline'] } : {}),
          ...(safeExternalUrl ? { ExternalUrl: safeExternalUrl } : {}),
          ...(safeThumbnailUrl ? { ThumbnailUrl: safeThumbnailUrl } : {}),
          ...(attachmentKind ? { AttachmentKind: attachmentKind } : {}),
          ...(sourceLabel ? { SourceLabel: sourceLabel } : {}),
        };
        out.push({
          AttachmentKey: key,
          FileName: name,
          ContentType: contentType,
          SizeBytes: sizeBytes,
          IsInline: rec['IsInline'] === true || rec['isInline'] === true,
          ContentID: normalizedCid,
          Metadata: metadata,
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * List selectable mail folders for an Inbox account via its registered channel provider
   * (e.g. Microsoft Graph `/me/mailFolders`), along with the account's currently configured
   * `includedFolders` allowlist (defaulting to `['Inbox']`).
   */
  /**
   * Fetch a cached, principal- and tenant-scoped profile avatar for an Outlook/Teams participant.
   * Uses a bounded LRU/TTL cache keyed strictly by `(AccountID, UserIdentifier)` so cached photos
   * are never shared across accounts/tenants and 404 misses are negatively cached.
   */
  public async GetParticipantAvatar(
    provider: IMetadataProvider,
    user: UserInfo,
    input: { AccountID: string; UserIdentifier: string },
  ): Promise<{ Success: boolean; DataUrl: string | null; Cached?: boolean; ErrorMessage?: string }> {
    const accountId = input.AccountID?.trim() ?? '';
    const identifier = input.UserIdentifier?.trim() ?? '';
    if (!accountId || !identifier) {
      return { Success: true, DataUrl: null };
    }
    const account = await this.loadAccount(provider, user, accountId);
    if (!account || !account.IsActive) {
      return { Success: false, DataUrl: null, ErrorMessage: 'Inbox account not found or inaccessible.' };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType || !channelType.IsActive) {
      return { Success: true, DataUrl: null };
    }
    if (channelType.DriverClass !== 'OutlookGraph' && channelType.DriverClass !== 'TeamsDelegatedChat') {
      return { Success: true, DataUrl: null };
    }

    const userScopedAccountKey = UserScopedCacheKey(user.ID, account.ID);
    const cached = this.avatarCache.Get(userScopedAccountKey, identifier);
    if (cached.Hit) {
      return { Success: true, DataUrl: cached.DataUrl, Cached: true };
    }

    if (!account.UserConnectedAccountID) {
      return { Success: true, DataUrl: null };
    }

    const inFlightKey = `${userScopedAccountKey}::${identifier.toLowerCase()}`;
    const existingInFlight = this.avatarInFlight.get(inFlightKey);
    if (existingInFlight) {
      return existingInFlight;
    }

    const fetchPromise = (async (): Promise<{
      Success: boolean;
      DataUrl: string | null;
      Cached?: boolean;
      ErrorMessage?: string;
    }> => {
      try {
        const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
        const token = await tokenResolver.ResolveTokenForCommunicationProvider(
          'Microsoft Graph',
          user,
          provider,
          {
            ConnectedAccountID: account.UserConnectedAccountID!,
            SkipMailboxScopeCheck: channelType.DriverClass === 'TeamsDelegatedChat',
          },
        );
        if (!token || !UUIDsEqual(token.ConnectedAccountID, account.UserConnectedAccountID!)) {
          return { Success: false, DataUrl: null, ErrorMessage: 'Delegated Microsoft Graph token unavailable.' };
        }
        const accessToken = token.AccessToken?.trim();
        if (!accessToken) {
          return { Success: false, DataUrl: null, ErrorMessage: 'Delegated access token is empty.' };
        }

        const encodedId = encodeURIComponent(identifier);
        // Request compact 48x48 JPEG thumbnail (~1-3 KB) first, falling back to full /photo/$value only on 404.
        let res = await fetch(`${GRAPH_AVATAR_BASE_URL}/users/${encodedId}/photos/48x48/$value`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (res.status === 404) {
          await res.body?.cancel().catch(() => undefined);
          res = await fetch(`${GRAPH_AVATAR_BASE_URL}/users/${encodedId}/photo/$value`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
          });
        }
        if (res.status === 404 || res.status === 400 || res.status === 403) {
          await res.body?.cancel().catch(() => undefined);
          this.avatarCache.Set(userScopedAccountKey, identifier, null);
          return { Success: true, DataUrl: null, Cached: false };
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          return {
            Success: false,
            DataUrl: null,
            ErrorMessage: `Graph profile photo request returned HTTP ${res.status}.`,
          };
        }
        const contentType = (res.headers.get('content-type') ?? 'image/jpeg').split(';')[0]?.trim() || 'image/jpeg';
        if (!/^image\/(jpeg|jpg|png|gif|webp|avif)$/i.test(contentType)) {
          await res.body?.cancel().catch(() => undefined);
          this.avatarCache.Set(userScopedAccountKey, identifier, null);
          return { Success: true, DataUrl: null, Cached: false };
        }
        const arrayBuf = await res.arrayBuffer();
        const base64 = Buffer.from(arrayBuf).toString('base64');
        const dataUrl = `data:${contentType};base64,${base64}`;
        this.avatarCache.Set(userScopedAccountKey, identifier, dataUrl);
        return { Success: true, DataUrl: dataUrl, Cached: false };
      } catch (err) {
        return {
          Success: false,
          DataUrl: null,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
      } finally {
        this.avatarInFlight.delete(inFlightKey);
      }
    })();

    this.avatarInFlight.set(inFlightKey, fetchPromise);
    return fetchPromise;
  }

  /**
   * Resolve live reaction capabilities for a channel driver and channel type from the registered
   * {@link BaseInboxChannelProvider}, failing closed if the driver is unregistered.
   */
  public ResolveReactionCapabilitiesForDriver(
    driverClass: string | null | undefined,
    channelType: InboxChannelType,
  ): InboxReactionCapabilities {
    if (!driverClass?.trim()) {
      return { ...UNSUPPORTED_REACTION_CAPABILITIES };
    }
    try {
      const driver = this.ChannelRegistry.ResolveDriver(driverClass);
      return driver.GetReactionCapabilities(channelType);
    } catch {
      return { ...UNSUPPORTED_REACTION_CAPABILITIES };
    }
  }

  /**
   * Resolve a per-channel reaction capabilities map for a channel type row so multi-source
   * drivers expose accurate capabilities for every virtual channel without UI guessing.
   */
  /**
   * Resolve the full live provider {@link InboxChannelCapabilities} for a channel type or specific
   * thread source kind (`Email`, `Teams`, `Slack`, `Calendar`, etc.) so client UIs stay 100%
   * provider-metadata-driven with zero hardcoded vendor branches.
   */
  public ResolveProviderCapabilitiesForDriver(
    driverClass: string | null | undefined,
    sourceChannelKind?: InboxChannelType | null,
  ): InboxChannelCapabilities | null {
    if (!driverClass?.trim()) {
      return null;
    }
    try {
      const driver = this.ChannelRegistry.ResolveDriver(driverClass);
      if (driverClass === 'LocalJsonMultiSource' && sourceChannelKind) {
        const mappedSource =
          sourceChannelKind === 'Teams' || sourceChannelKind === 'Slack' || sourceChannelKind === 'Calendar'
            ? sourceChannelKind
            : 'Email';
        const perSource = BuildLocalJsonSourceCapabilities(mappedSource);
        const reactionCaps = driver.GetReactionCapabilities(sourceChannelKind);
        return {
          ...perSource,
          SupportsReactions: reactionCaps.Supported,
          ReactionCapabilities: reactionCaps,
        };
      }
      return { ...driver.Capabilities };
    } catch {
      return null;
    }
  }

  public ResolveChannelTypeReactionCapabilities(
    channelType: Pick<MJInboxChannelTypeEntity, 'DriverClass' | 'Name'>,
  ): {
    Default: InboxReactionCapabilities;
    ByChannel: Partial<Record<InboxChannelType, InboxReactionCapabilities>>;
  } {
    const defaultChannel = DeriveSourceChannelKind(channelType);
    const defaultCaps = this.ResolveReactionCapabilitiesForDriver(channelType.DriverClass, defaultChannel);
    const probeChannels: ReadonlyArray<InboxChannelType> = [
      'Email',
      'Shared Mailbox',
      'Teams',
      'Slack',
      'Collaboration',
      'Calendar',
    ];
    const byChannel: Partial<Record<InboxChannelType, InboxReactionCapabilities>> = {};
    for (const kind of probeChannels) {
      byChannel[kind] = this.ResolveReactionCapabilitiesForDriver(channelType.DriverClass, kind);
    }
    return { Default: defaultCaps, ByChannel: byChannel };
  }

  /**
   * Add or remove an emoji reaction on a persisted Inbox message (principal-scoped).
   * Enforces account/thread ownership, validates the emoji server-side against the channel
   * provider's `GetReactionCapabilities(channelType)` (failing closed for unsupported providers
   * or disallowed emojis), propagates via the channel provider, and persists cleanly on
   * `MJ: Inbox Messages.MetadataJSON`.
   */
  public async ToggleMessageReaction(
    provider: IMetadataProvider,
    user: UserInfo,
    input: { MessageID: string; ReactionType: string; Action: 'add' | 'remove' },
  ): Promise<{
    Success: boolean;
    MessageID: string;
    Reactions: InboxMessageReaction[];
    ErrorMessage?: string;
  }> {
    const messageId = input.MessageID?.trim() ?? '';
    const reactionType = input.ReactionType?.trim() ?? '';
    const action: 'add' | 'remove' = input.Action === 'remove' ? 'remove' : 'add';
    if (!messageId || !reactionType) {
      return {
        Success: false,
        MessageID: messageId,
        Reactions: [],
        ErrorMessage: 'MessageID and ReactionType are required.',
      };
    }

    const lockKey = messageId.toLowerCase();
    const previous = InboxService.reactionLocks.get(lockKey) ?? Promise.resolve();
    const runTask = previous.then(() =>
      this.executeSerializedToggleMessageReaction(provider, user, messageId, reactionType, action),
    );
    const tracked = runTask.catch(() => undefined);
    InboxService.reactionLocks.set(lockKey, tracked);
    try {
      return await runTask;
    } finally {
      if (InboxService.reactionLocks.get(lockKey) === tracked) {
        InboxService.reactionLocks.delete(lockKey);
      }
    }
  }

  private async loadMessageForReactionMutation(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
  ): Promise<MJInboxMessageEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const ownRes = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (ownRes.Success && ownRes.Results[0]) {
      return ownRes.Results[0];
    }
    const sysUser = await this.resolveSystemUser(provider, user);
    const sysRes = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      sysUser,
    );
    return sysRes.Success && sysRes.Results[0] ? sysRes.Results[0] : null;
  }

  private async executeSerializedToggleMessageReaction(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    reactionType: string,
    action: 'add' | 'remove',
  ): Promise<{
    Success: boolean;
    MessageID: string;
    Reactions: InboxMessageReaction[];
    ErrorMessage?: string;
  }> {
    const msg = await this.loadMessageForReactionMutation(provider, user, messageId);
    if (!msg) {
      return { Success: false, MessageID: messageId, Reactions: [], ErrorMessage: 'Message not found.' };
    }

    const access = await this.LoadAccessibleThread(provider, user, msg.ThreadID, true);
    if (!access) {
      return {
        Success: false,
        MessageID: messageId,
        Reactions: [],
        ErrorMessage: 'Message thread is not accessible to caller.',
      };
    }
    if (!UUIDsEqual(msg.AccountID, access.Thread.AccountID)) {
      return {
        Success: false,
        MessageID: messageId,
        Reactions: [],
        ErrorMessage: 'Message account mismatch with accessible thread.',
      };
    }
    const account = await this.loadAccount(provider, user, msg.AccountID);
    if (!account || !account.IsActive) {
      return { Success: false, MessageID: messageId, Reactions: [], ErrorMessage: 'Inbox account not found or inactive.' };
    }
    const isOrgShared = account.AccountScope === 'Org Shared';
    const viewerIdentity = {
      UserID: user.ID,
      Email: user.Email,
      Name: (user.Name ?? user.Email ?? 'You').trim(),
    };
    const projectForCaller = (list: ReadonlyArray<InboxMessageReaction>): InboxMessageReaction[] =>
      ProjectReactionsForViewer(list, viewerIdentity, { IsOrgShared: isOrgShared });

    if (msg.IsDraft) {
      return {
        Success: false,
        MessageID: msg.ID,
        Reactions: projectForCaller(parseReactionsFromMetadataJson(msg.MetadataJSON)),
        ErrorMessage: 'Cannot react to an unsent draft message.',
      };
    }

    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType || !channelType.IsActive) {
      return { Success: false, MessageID: messageId, Reactions: [], ErrorMessage: 'Channel type not found or inactive.' };
    }

    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const resolvedChannelKind = ResolveSourceChannelKind({
      MessageSourceChannelKind: msg.SourceChannelKind,
      ThreadProviderID: access.Thread.ProviderThreadID,
      ChannelType: channelType,
    });

    // Server-side fail-closed capability validation: reject unsupported providers, disallowed
    // removals, and disallowed emojis BEFORE invoking the provider or mutating persisted metadata.
    const reactionCaps = driver.GetReactionCapabilities(resolvedChannelKind);
    const validation = ValidateReactionAgainstCapabilities(reactionCaps, reactionType, action);
    if (validation.Valid === false) {
      return {
        Success: false,
        MessageID: msg.ID,
        Reactions: projectForCaller(parseReactionsFromMetadataJson(msg.MetadataJSON)),
        ErrorMessage: validation.ErrorMessage,
      };
    }

    const channelCtx = this.buildChannelContext(
      provider,
      user,
      channelType,
      account,
      resolvedPolicy.EffectivePolicy.InternalDomains,
    );

    const providerRes = await driver.ToggleReaction(channelCtx, {
      ThreadProviderID: access.Thread.ProviderThreadID,
      ProviderMessageID: msg.ProviderMessageID,
      ReactionType: validation.CanonicalEmoji,
      Action: action,
      ChannelType: resolvedChannelKind,
      MetadataJSON: msg.MetadataJSON,
    });
    if (!providerRes.Success) {
      return {
        Success: false,
        MessageID: msg.ID,
        Reactions: projectForCaller(parseReactionsFromMetadataJson(msg.MetadataJSON)),
        ErrorMessage: providerRes.ErrorMessage || 'Failed to update message reaction.',
      };
    }

    // Reload the latest message row AFTER the provider call and merge reactions atomically under
    // the per-message lock + optional SQL row-lock so concurrent triage markers or syncs are never
    // overwritten by a stale snapshot taken before driver.ToggleReaction() (M2 / Astra R6-M11).
    const freshMsg = (await this.loadMessageForReactionMutation(provider, user, msg.ID)) ?? msg;
    const currentReactions = parseReactionsFromMetadataJson(freshMsg.MetadataJSON);
    let updatedReactions = currentReactions;
    const isSharedNonOwner = isSharedNonOwnerThread(access.Thread, user.ID, access.IsSharedGrant);
    const saved = await this.persistMessageMetadataJsonTransform(
      provider,
      user,
      freshMsg,
      (liveBase) => {
        const liveReactions = parseReactionsFromMetadataJson(liveBase);
        updatedReactions = ApplyMessageReactionToggle(
          liveReactions,
          validation.CanonicalEmoji,
          action,
          viewerIdentity,
          { MaxPerMessagePerUser: reactionCaps.MaxPerMessagePerUser, IsOrgShared: isOrgShared },
        );
        return { reactions: updatedReactions };
      },
      isSharedNonOwner,
    );
    if (!saved) {
      return {
        Success: false,
        MessageID: freshMsg.ID,
        Reactions: projectForCaller(currentReactions),
        ErrorMessage: freshMsg.LatestResult?.CompleteMessage || 'Failed to persist updated reactions.',
      };
    }

    return {
      Success: true,
      MessageID: freshMsg.ID,
      Reactions: projectForCaller(updatedReactions),
    };
  }

  /**
   * Submit an RSVP (`Accept`, `TentativelyAccept`, `Decline`) for a meeting invite stored in
   * `MJ: Inbox Messages.MetadataJSON.meetingInvite` (principal-scoped).
   * Enforces account/thread ownership, delegates to the channel provider's `RespondToCalendarEvent`,
   * and atomically updates `MetadataJSON.meetingInvite` with the new response status.
   */
  public async RespondToMeetingInvite(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      MessageID: string;
      Response: InboxCalendarRsvpResponse;
      Comment?: string;
    },
  ): Promise<{
    Success: boolean;
    MessageID: string;
    MeetingInvite?: InboxMeetingInviteModel | null;
    PropagatedToSource: boolean;
    Warning?: string;
    ErrorMessage?: string;
  }> {
    const messageId = input.MessageID?.trim() ?? '';
    const response = input.Response;
    if (
      !messageId ||
      (response !== 'Accept' && response !== 'TentativelyAccept' && response !== 'Decline')
    ) {
      return {
        Success: false,
        MessageID: messageId,
        PropagatedToSource: false,
        ErrorMessage: 'MessageID and a valid Response (Accept | TentativelyAccept | Decline) are required.',
      };
    }

    const lockKey = messageId.toLowerCase();
    const previous = InboxService.rsvpLocks.get(lockKey) ?? Promise.resolve();
    const runTask = previous.then(() =>
      this.executeSerializedRespondToMeetingInvite(
        provider,
        user,
        messageId,
        response,
        input.Comment?.trim() || undefined,
      ),
    );
    const tracked = runTask.catch(() => undefined);
    InboxService.rsvpLocks.set(lockKey, tracked);
    try {
      return await runTask;
    } finally {
      if (InboxService.rsvpLocks.get(lockKey) === tracked) {
        InboxService.rsvpLocks.delete(lockKey);
      }
    }
  }

  private async executeSerializedRespondToMeetingInvite(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    response: InboxCalendarRsvpResponse,
    comment: string | undefined,
  ): Promise<{
    Success: boolean;
    MessageID: string;
    MeetingInvite?: InboxMeetingInviteModel | null;
    PropagatedToSource: boolean;
    Warning?: string;
    ErrorMessage?: string;
  }> {
    const msg = await this.loadMessageForReactionMutation(provider, user, messageId);
    if (!msg) {
      return { Success: false, MessageID: messageId, PropagatedToSource: false, ErrorMessage: 'Message not found.' };
    }
    const access = await this.LoadAccessibleThread(provider, user, msg.ThreadID, true);
    if (!access) {
      return {
        Success: false,
        MessageID: messageId,
        PropagatedToSource: false,
        ErrorMessage: 'Message thread is not accessible to caller.',
      };
    }
    if (!UUIDsEqual(msg.AccountID, access.Thread.AccountID)) {
      return {
        Success: false,
        MessageID: messageId,
        PropagatedToSource: false,
        ErrorMessage: 'Message account mismatch with accessible thread.',
      };
    }
    if (msg.IsDraft) {
      return {
        Success: false,
        MessageID: msg.ID,
        PropagatedToSource: false,
        ErrorMessage: 'Cannot RSVP to an unsent draft message.',
      };
    }

    const currentInvite = parseMeetingInviteFromMetadataJson(msg.MetadataJSON);
    if (!currentInvite) {
      return {
        Success: false,
        MessageID: msg.ID,
        PropagatedToSource: false,
        ErrorMessage: 'Message does not contain a meeting invitation.',
      };
    }
    if (
      !currentInvite.CanRespond ||
      currentInvite.MeetingMessageType === 'Cancellation' ||
      currentInvite.MyResponseStatus === 'Organizer'
    ) {
      return {
        Success: false,
        MessageID: msg.ID,
        MeetingInvite: currentInvite,
        PropagatedToSource: false,
        ErrorMessage: 'This meeting invitation cannot be responded to directly from Inbox.',
      };
    }

    const account = await this.loadAccount(provider, user, msg.AccountID);
    if (!account || !account.IsActive) {
      return {
        Success: false,
        MessageID: msg.ID,
        MeetingInvite: currentInvite,
        PropagatedToSource: false,
        ErrorMessage: 'Inbox account not found or inactive.',
      };
    }
    const isSharedNonOwner = isSharedNonOwnerThread(access.Thread, user.ID, access.IsSharedGrant);
    if (isSharedNonOwner && account.AccountScope !== 'Org Shared') {
      return {
        Success: false,
        MessageID: msg.ID,
        MeetingInvite: { ...currentInvite, CanRespond: false },
        PropagatedToSource: false,
        ErrorMessage: 'Only the mailbox owner can respond to this meeting invitation.',
      };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType || !channelType.IsActive) {
      return {
        Success: false,
        MessageID: msg.ID,
        MeetingInvite: currentInvite,
        PropagatedToSource: false,
        ErrorMessage: 'Channel type not found or inactive.',
      };
    }

    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const channelCtx = this.buildChannelContext(
      provider,
      user,
      channelType,
      account,
      resolvedPolicy.EffectivePolicy.InternalDomains,
    );

    const providerRes = await driver.RespondToCalendarEvent(channelCtx, {
      ThreadProviderID: access.Thread.ProviderThreadID,
      EventID: currentInvite.EventID,
      ProviderMessageID: msg.ProviderMessageID,
      Response: response,
      Comment: comment,
    });
    if (!providerRes.Success) {
      return {
        Success: false,
        MessageID: msg.ID,
        MeetingInvite: currentInvite,
        PropagatedToSource: false,
        ErrorMessage: providerRes.ErrorMessage || 'Failed to send meeting response to calendar provider.',
      };
    }

    const selfEmail = account.AddressOrHandle?.trim() || user.Email?.trim() || null;
    const freshMsg = (await this.loadMessageForReactionMutation(provider, user, msg.ID)) ?? msg;
    let updatedInvite = ApplyOptimisticMeetingRsvp(currentInvite, response, selfEmail);
    const saved = await this.persistMessageMetadataJsonTransform(
      provider,
      user,
      freshMsg,
      (liveBase) => {
        const liveInvite = parseMeetingInviteFromMetadataJson(liveBase) ?? currentInvite;
        updatedInvite = ApplyOptimisticMeetingRsvp(
          providerRes.EventID && !liveInvite.EventID
            ? { ...liveInvite, EventID: providerRes.EventID }
            : liveInvite,
          response,
          selfEmail,
        );
        return { meetingInvite: updatedInvite };
      },
      isSharedNonOwner,
    );
    if (!saved) {
      LogError(
        `InboxService.RespondToMeetingInvite: calendar provider accepted RSVP for message '${freshMsg.ID}', ` +
          `but local MetadataJSON persistence failed: ${freshMsg.LatestResult?.CompleteMessage || 'unknown error'}`,
      );
      return {
        Success: true,
        MessageID: freshMsg.ID,
        MeetingInvite: updatedInvite,
        PropagatedToSource: true,
        Warning: 'Response sent to organizer, but local cache sync failed and will refresh shortly.',
      };
    }

    return {
      Success: true,
      MessageID: freshMsg.ID,
      MeetingInvite: updatedInvite,
      PropagatedToSource: true,
    };
  }

  /**
   * Load unified personal `Inbox/UserSettings` from `MJ: User Settings`, transparently falling back
   * to legacy `Inbox/LayoutState` and `Inbox/TriageSteering` rows when `Inbox/UserSettings` has not yet been written.
   */
  public async LoadUserInboxSettings(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxUserSettings> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ Setting?: string | null; Value?: string | null }>(
        {
          EntityName: 'MJ: User Settings',
          Fields: ['Setting', 'Value'],
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting IN ('${EscapeSQLString(INBOX_USER_SETTINGS_KEY)}', '${EscapeSQLString(LEGACY_INBOX_LAYOUT_SETTING_KEY)}', '${EscapeSQLString(INBOX_TRIAGE_STEERING_SETTING_KEY)}')`,
          ResultType: 'simple',
        },
        user,
      );
      if (!res.Success) {
        return ParseInboxUserSettings(null);
      }
      let unifiedRaw: string | null = null;
      let legacyLayoutRaw: string | null = null;
      let legacySteeringRaw: string | null = null;
      for (const row of res.Results) {
        const settingName = (row.Setting ?? '').trim();
        const val = typeof row.Value === 'string' ? row.Value : null;
        if (settingName === INBOX_USER_SETTINGS_KEY) {
          unifiedRaw = val;
        } else if (settingName === LEGACY_INBOX_LAYOUT_SETTING_KEY) {
          legacyLayoutRaw = val;
        } else if (settingName === INBOX_TRIAGE_STEERING_SETTING_KEY) {
          legacySteeringRaw = parseLegacySteeringValue(val);
        }
      }
      return ParseInboxUserSettings(unifiedRaw, legacyLayoutRaw, legacySteeringRaw);
    } catch {
      return ParseInboxUserSettings(null);
    }
  }

  private async loadUserTriageSteering(provider: IMetadataProvider, user: UserInfo): Promise<string | null> {
    const settings = await this.LoadUserInboxSettings(provider, user);
    return settings.Triage.SteeringInstructions.trim() || null;
  }

  private async saveUserTriageSteering(
    provider: IMetadataProvider,
    user: UserInfo,
    sanitizedSteering: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const current = await this.LoadUserInboxSettings(provider, user);
    const updated: InboxUserSettings = {
      ...current,
      Triage: {
        ...current.Triage,
        SteeringInstructions: sanitizedSteering,
      },
    };
    const unifiedRes = await this.saveUserSettingValue(
      provider,
      user,
      INBOX_USER_SETTINGS_KEY,
      SerializeInboxUserSettings(updated),
    );
    // Keep legacy key mirrored for older readers during transition.
    await this.saveUserSettingValue(
      provider,
      user,
      INBOX_TRIAGE_STEERING_SETTING_KEY,
      sanitizedSteering,
    );
    return unifiedRes;
  }

  public async ListAccountFolders(
    provider: IMetadataProvider,
    user: UserInfo,
    accountId: string,
  ): Promise<{
    Success: boolean;
    Folders: InboxAccountFolderInfo[];
    IncludedFolders: string[];
    ErrorMessage?: string;
  }> {
    const account = await this.loadAccount(provider, user, accountId);
    if (!account) {
      return { Success: false, Folders: [], IncludedFolders: [], ErrorMessage: 'Inbox account not found.' };
    }
    const includedFolders = ParseAccountIncludedFolders(account.SyncPolicyJSON);
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType) {
      return { Success: false, Folders: [], IncludedFolders: includedFolders, ErrorMessage: 'Channel type not found.' };
    }
    if (!channelType.IsActive) {
      return {
        Success: false,
        Folders: [],
        IncludedFolders: includedFolders,
        ErrorMessage: `Channel type '${channelType.Name}' is inactive.`,
      };
    }
    try {
      const driver = this.ChannelRegistry.ResolveDriver(channelType);
      const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const folders = await driver.ListAccountFolders(
        this.buildChannelContext(provider, user, channelType, account, resolvedPolicy.EffectivePolicy.InternalDomains),
      );
      return { Success: true, Folders: folders, IncludedFolders: includedFolders };
    } catch (err) {
      return {
        Success: false,
        Folders: [],
        IncludedFolders: includedFolders,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Resolve the org-wide sync lookback governance ceiling (`Inbox.MaxSyncLookbackDays`)
   * from `MJ: Application Settings`.
   */
  public async ResolveMaxSyncLookbackDays(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<number> {
    return ResolveOrgMaxSyncLookbackDays(provider, user);
  }

  /**
   * Update per-account sync preferences (`SyncPolicyJSON.includedFolders`, `syncLookbackDays`,
   * `syncTagsToSource`, `writeCorrelationIdToSource`, and/or `IsActive`).
   * Strictly clamps `SyncLookbackDays` against the server-authoritative org governance ceiling
   * (`Inbox.MaxSyncLookbackDays`), and clears `SyncCursorJSON` when `IncludedFolders` changes,
   * the lookback window widens, or `ResetCursor` is true so the next sync fetches the newly
   * exposed range cleanly.
   */
  public async UpdateAccountSyncPolicy(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID: string;
      IncludedFolders?: string[];
      IsActive?: boolean;
      ResetCursor?: boolean;
      SyncTagsToSource?: boolean;
      WriteCorrelationIdToSource?: boolean;
      SyncLookbackDays?: number;
    },
  ): Promise<{
    Success: boolean;
    AccountID: string;
    IsActive?: boolean;
    IncludedFolders?: string[];
    SyncTagsToSource?: boolean;
    WriteCorrelationIdToSource?: boolean;
    SyncLookbackDays?: number;
    MaxSyncLookbackDays?: number;
    ErrorMessage?: string;
  }> {
    const account = await this.loadAccount(provider, user, input.AccountID);
    if (!account) {
      return { Success: false, AccountID: input.AccountID, ErrorMessage: 'Inbox account not found.' };
    }
    const isOwner = Boolean(account.OwnerUserID && UUIDsEqual(account.OwnerUserID, user.ID));
    const canManageShared = account.AccountScope === 'Org Shared' && this.canSendFromAccount(user, account);
    if (!isOwner && !canManageShared) {
      return {
        Success: false,
        AccountID: input.AccountID,
        ErrorMessage: 'You are not authorized to update this Inbox account.',
      };
    }

    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    let driverCaps: Pick<
      BaseInboxChannelProvider['Capabilities'],
      'SupportsSourceTags' | 'SupportsSourceCorrelationMetadata'
    > | undefined;
    if (channelType) {
      try {
        driverCaps = this.ChannelRegistry.ResolveDriver(channelType).Capabilities;
      } catch {
        driverCaps = undefined;
      }
    }

    const maxSyncLookbackDays = await ResolveOrgMaxSyncLookbackDays(provider, user);
    const previousLookbackDays = ParseAccountSyncLookbackDays(account.SyncPolicyJSON, maxSyncLookbackDays);
    let effectiveLookbackDays = previousLookbackDays;
    let lookbackWidened = false;

    let nextPolicyJson = account.SyncPolicyJSON;
    let foldersChanged = false;
    let effectiveIncludedFolders = ParseAccountIncludedFolders(account.SyncPolicyJSON);
    const hasLookbackUpdate =
      typeof input.SyncLookbackDays === 'number' && Number.isFinite(input.SyncLookbackDays);
    const hasPolicyFieldUpdate =
      Array.isArray(input.IncludedFolders) ||
      typeof input.SyncTagsToSource === 'boolean' ||
      typeof input.WriteCorrelationIdToSource === 'boolean' ||
      hasLookbackUpdate;

    if (hasPolicyFieldUpdate) {
      let existingObj: Record<string, unknown> = {};
      if (account.SyncPolicyJSON && account.SyncPolicyJSON.trim()) {
        try {
          const parsed: unknown = JSON.parse(account.SyncPolicyJSON);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            existingObj = { ...(parsed as Record<string, unknown>) };
          }
        } catch {
          existingObj = {};
        }
      }

      if (Array.isArray(input.IncludedFolders)) {
        const cleaned = input.IncludedFolders
          .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          .map((f) => f.trim());
        const normalized = cleaned.length > 0 ? [...new Set(cleaned)] : ['Inbox'];
        const prevNorm = [...effectiveIncludedFolders].map((f) => f.toLowerCase()).sort().join('|');
        const nextNorm = [...normalized].map((f) => f.toLowerCase()).sort().join('|');
        foldersChanged = prevNorm !== nextNorm;
        effectiveIncludedFolders = normalized;
        delete existingObj['IncludedFolders'];
        existingObj['includedFolders'] = normalized;
      }

      if (typeof input.SyncTagsToSource === 'boolean') {
        delete existingObj['SyncTagsToSource'];
        existingObj['syncTagsToSource'] = input.SyncTagsToSource;
      }

      if (typeof input.WriteCorrelationIdToSource === 'boolean') {
        delete existingObj['WriteCorrelationIdToSource'];
        existingObj['writeCorrelationIdToSource'] = input.WriteCorrelationIdToSource;
      }

      if (hasLookbackUpdate) {
        const clampedDays = Math.max(1, Math.min(maxSyncLookbackDays, Math.floor(input.SyncLookbackDays!)));
        lookbackWidened = clampedDays > previousLookbackDays;
        effectiveLookbackDays = clampedDays;
        delete existingObj['SyncLookbackDays'];
        existingObj['syncLookbackDays'] = clampedDays;
      }

      nextPolicyJson = JSON.stringify(existingObj);
    }

    const effectiveSourceSync = ParseAccountSourceSyncOptions(nextPolicyJson, driverCaps);
    const nextIsActive = typeof input.IsActive === 'boolean' ? input.IsActive : account.IsActive;
    const shouldResetCursor = Boolean(input.ResetCursor || foldersChanged || lookbackWidened);

    account.SyncPolicyJSON = nextPolicyJson;
    account.IsActive = nextIsActive;
    if (shouldResetCursor) {
      account.SyncCursorJSON = null;
    }

    let saved = false;
    let errMsg: string | undefined;
    if (account.AccountScope === 'Personal' && isOwner) {
      saved = await account.Save();
      if (!saved) {
        errMsg = account.LatestResult?.CompleteMessage ?? 'Failed to save account settings.';
      }
    } else {
      const outcome = await StampRecordAsSystem<MJInboxAccountEntity>({
        EntityName: 'MJ: Inbox Accounts',
        Key: account.PrimaryKey,
        Provider: provider,
        Caller: user,
        Apply: (record) => {
          record.SyncPolicyJSON = nextPolicyJson;
          record.IsActive = nextIsActive;
          if (shouldResetCursor) {
            record.SyncCursorJSON = null;
          }
        },
      });
      saved = outcome === 'Stamped';
      if (!saved) {
        errMsg = `Failed to update account settings (${outcome}).`;
      }
    }

    if (!saved) {
      return { Success: false, AccountID: account.ID, ErrorMessage: errMsg };
    }
    return {
      Success: true,
      AccountID: account.ID,
      IsActive: nextIsActive,
      IncludedFolders: effectiveIncludedFolders,
      SyncTagsToSource: effectiveSourceSync.SyncTagsToSource,
      WriteCorrelationIdToSource: effectiveSourceSync.WriteCorrelationIdToSource,
      SyncLookbackDays: effectiveLookbackDays,
      MaxSyncLookbackDays: maxSyncLookbackDays,
    };
  }

  /**
   * Run user-initiated 1-click AI Triage on a single accessible thread by executing the
   * configured Inbox Message Triage Flow workflow (`Inbox.TriageWorkflow` -> `'Inbox: Message Triage Workflow'`),
   * persisting priority, category, summary, needs-reply flag, suggested tags, and `triageProvenance`.
   */
  public async TriageThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
  ): Promise<{
    Success: boolean;
    ThreadID: string;
    Priority?: MJInboxThreadEntity['TriagePriority'];
    CategoryID?: string | null;
    CategoryName?: string | null;
    Summary?: string | null;
    NeedsReply?: boolean;
    SuggestedTags?: string[];
    PromptRunID?: string;
    Provenance?: InboxTriageProvenance | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const effectiveAgentId = trustedAgentId ?? AgentExecutionContext.Instance.ActiveAgentID;
    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, effectiveAgentId);
    if (gated.Status === 'not_found') {
      return { Success: false, ThreadID: threadId, ErrorMessage: 'Thread not found.' };
    }
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        ThreadID: threadId,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }

    const workflowRun = await this.triageWorkflowRunner.Execute({
      Provider: provider,
      User: user,
      Service: this,
      ThreadID: gated.Thread.ID,
      AccountID: gated.Thread.AccountID,
      MessageID: null,
      TriggerSource: 'ManualReTriage',
      ApplicationID: this.triageWorkflowApplicationId,
      RequireConfiguredWorkflow: this.requireConfiguredWorkflow,
    });

    if (workflowRun.DisabledBySetting) {
      return {
        Success: false,
        ThreadID: gated.Thread.ID,
        ErrorCode: workflowRun.ErrorCode,
        ErrorMessage: 'Inbox triage workflow is disabled by organization configuration.',
      };
    }

    const outcome = workflowRun.AppliedOutcome;
    if (!workflowRun.Success || !outcome || !outcome.Success) {
      return {
        Success: false,
        ThreadID: gated.Thread.ID,
        ErrorCode: workflowRun.ErrorCode,
        ErrorMessage:
          workflowRun.ErrorMessage ?? outcome?.ErrorMessage ?? 'AI triage could not run.',
      };
    }

    return {
      Success: true,
      ThreadID: gated.Thread.ID,
      Priority: outcome.Priority ?? workflowRun.Payload?.Priority ?? null,
      CategoryID: outcome.CategoryID ?? workflowRun.Payload?.CategoryID ?? null,
      CategoryName: outcome.CategoryName ?? null,
      Summary: outcome.Summary ?? null,
      NeedsReply: outcome.NeedsReply ?? workflowRun.Payload?.NeedsReply,
      SuggestedTags: outcome.SuggestedTags ?? [],
      PromptRunID: outcome.PromptRunID ?? workflowRun.Payload?.PromptRunID ?? undefined,
      Provenance: outcome.Provenance ?? null,
    };
  }

  /**
   * Re-triage an accessible thread through the configured Inbox Message Triage Flow workflow.
   * Delegates to {@link TriageThread} with `TriggerSource: 'ManualReTriage'`.
   */
  public async ReTriageThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
  ): ReturnType<InboxService['TriageThread']> {
    return this.TriageThread(provider, user, threadId, trustedAgentId);
  }

  /**
   * Loads the principal-scoped {@link InboxLoadedTriageContext} for Step 1 of the
   * Inbox Message Triage Workflow (`Inbox: Load Triage Context`).
   */
  public async LoadTriageThreadContext(
    provider: IMetadataProvider,
    user: UserInfo,
    input: LoadTriageThreadContextInput,
  ): Promise<LoadTriageThreadContextResult> {
    const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
    if (gated.Status !== 'ok') {
      return gated;
    }
    const { Thread: thread, IsSharedGrant, Account: account } = gated;
    const isOrgShared = account?.AccountScope === 'Org Shared';
    const rv = RunView.FromMetadataProvider(provider);
    const activeBatchCache = matchActiveTriageScopeForService(provider, user, thread.ID)?.State.BatchCache;
    const usableBatchCache =
      activeBatchCache && UUIDsEqual(activeBatchCache.Account.ID, thread.AccountID)
        ? activeBatchCache
        : null;

    const [recentMessages, resolvedPolicy, rulesQueryResult, linksRes, userSettings] = await Promise.all([
      // Opus R7-H3: Fetch newest messages first with an explicit limit so >1,000-message Teams chats
      // never lose their newest message to the entity's 1,000-row default cap!
      this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant, false, {
        MaxRows: TRIAGE_CONTEXT_MAX_THREAD_MESSAGES,
        NewestFirst: true,
      }),
      usableBatchCache
        ? Promise.resolve(usableBatchCache.ResolvedPolicy)
        : isOrgShared
          ? LoadAndResolveOrgInboxPolicy(provider, user)
          : LoadAndResolveEffectiveInboxPolicy(provider, user),
      usableBatchCache
        ? Promise.resolve<{ Success: true; Results: InboxRuleRecord[] }>({
            Success: true,
            Results: [...usableBatchCache.ActiveRules],
          })
        : rv.RunView<InboxRuleRecord>(
            { EntityName: 'MJ: Inbox Rules', ExtraFilter: 'IsActive = 1', ResultType: 'simple' },
            user,
          ),
      // Astra R8-M8: Always include ThreadID in the projection so #8324 post-query agent-binding enforcement
      // can resolve the owning account without stripping prioritized entity links!
      rv.RunView<
        Pick<
          MJInboxEntityLinkEntity,
          'ThreadID' | 'MessageID' | 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID' | 'TargetDisplayName' | 'State'
        >
      >(
        {
          EntityName: 'MJ: Inbox Entity Links',
          Fields: ['ThreadID', 'MessageID', 'TargetEntityID', 'TargetEntity', 'TargetRecordID', 'TargetDisplayName', 'State'],
          ExtraFilter: `ThreadID = '${EscapeSQLString(thread.ID)}' AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
          ResultType: 'simple',
        },
        user,
      ),
      usableBatchCache
        ? Promise.resolve(usableBatchCache.UserSettings)
        : isOrgShared
          ? Promise.resolve(null)
          : this.LoadUserInboxSettings(provider, user),
    ]);

    // Astra R4-H7: Distinguish an unsuccessful rule query from an empty rule set — never bypass
    // deterministic SkipAITriage / hard policies by silently substituting [].
    if (!rulesQueryResult.Success) {
      return {
        Status: 'error',
        ErrorCode: 'RULE_LOAD_FAILED',
        ErrorMessage:
          `Failed to load active MJ: Inbox Rules for thread '${thread.ID}': ` +
          `${('ErrorMessage' in rulesQueryResult && rulesQueryResult.ErrorMessage) || 'unknown error'}`,
      };
    }
    const activeRules = (rulesQueryResult.Results ?? []).filter(
      (r) => !isOrgShared || r.Scope === 'Org Lock' || r.Scope === 'Org Default',
    );

    const explicitMessageId = input.MessageID?.trim() || null;
    let explicitMsg = explicitMessageId
      ? (recentMessages.find((m) => UUIDsEqual(m.ID, explicitMessageId)) ?? null)
      : null;
    // Opus R7-H3: If target message wasn't in the newest window (e.g. >1,000-message thread or manual
    // re-triage of an older message), load it directly by ID and verify it belongs to this thread.
    if (explicitMessageId && !explicitMsg) {
      explicitMsg = await this.loadThreadMessageById(provider, user, thread.ID, explicitMessageId, IsSharedGrant);
    }
    if (explicitMessageId && !explicitMsg) {
      return { Status: 'not_found' };
    }
    const messages =
      explicitMsg && !recentMessages.some((m) => UUIDsEqual(m.ID, explicitMsg!.ID))
        ? sortMessagesByEffectiveTime([...recentMessages, explicitMsg])
        : recentMessages;

    const channelType =
      usableBatchCache?.ChannelType ??
      (account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null);
    const channelDriver = channelType ? this.tryResolveChannelDriver(channelType) : null;
    const realMessages = messages.filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled');
    const targetMsg = explicitMsg ?? realMessages[realMessages.length - 1] ?? messages[messages.length - 1] ?? null;

    const bodyText = this.buildTriageBodyText(input.TriggerSource, targetMsg, realMessages, thread);
    const channelKind = ResolveSourceChannelKind({
      ThreadMessages: messages,
      ThreadProviderID: thread.ProviderThreadID,
      MessageSourceChannelKind: targetMsg?.SourceChannelKind ?? null,
      ChannelType: channelType,
    });
    const recipientAddresses =
      input.TriggerSource === 'Ingestion'
        ? ClassifyRecipientsServerSide(
            parseRecipientsStrict(targetMsg?.RecipientsJSON),
            resolvedPolicy.EffectivePolicy.InternalDomains,
          ).map((r) => r.Address)
        : ExtractRecipientAddressStrings(targetMsg?.RecipientsJSON);

    // Opus R7-L9: Prioritize entity links belonging to the current target message before older thread links
    // so the 12-item prompt cap never drops the newly ingested message's resolved entities.
    const rawLinks = linksRes.Success ? linksRes.Results : [];
    const prioritizedLinks =
      targetMsg?.ID && rawLinks.length > 1
        ? [
            ...rawLinks.filter((l) => Boolean(l.MessageID) && UUIDsEqual(l.MessageID!, targetMsg.ID)),
            ...rawLinks.filter((l) => !l.MessageID || !UUIDsEqual(l.MessageID, targetMsg.ID)),
          ]
        : rawLinks;
    const resolvedEntityContext = this.buildTriageEntityContextLabels(provider, prioritizedLinks);

    const coreAlreadyApplied =
      input.TriggerSource === 'Ingestion' &&
      Boolean(targetMsg && hasTriageCoreAppliedMarker(targetMsg.MetadataJSON));
    const committedState =
      coreAlreadyApplied && targetMsg ? readTriageCommittedState(targetMsg.MetadataJSON) : null;
    const persistedImportedSourceTags =
      input.TriggerSource === 'Ingestion' && targetMsg
        ? readPersistedImportedSourceTags(targetMsg.MetadataJSON)
        : [];
    const effectiveImportedSourceTags = ComputeMergedSourceTags(
      persistedImportedSourceTags,
      input.ImportedSourceTags ?? [],
      'add',
    );

    const context: InboxLoadedTriageContext = {
      ThreadID: thread.ID,
      AccountID: thread.AccountID,
      MessageID: targetMsg?.ID ?? explicitMessageId ?? null,
      TriggerSource: input.TriggerSource,
      Subject: targetMsg?.Subject ?? thread.Subject ?? null,
      Snippet: thread.Snippet ?? null,
      SenderName: targetMsg?.SenderName ?? null,
      SenderAddress: targetMsg?.SenderAddress ?? null,
      RecipientAddresses: recipientAddresses,
      BodyText: bodyText,
      ChannelKind: channelKind,
      IsExternalAudience: thread.IsExternalAudience,
      Direction: targetMsg?.Direction ?? 'Inbound',
      HasAttachments: HasNonEmptyAttachments(targetMsg?.AttachmentsJSON),
      IsOrgShared: isOrgShared,
      IsSharedGrant: IsSharedGrant,
      IsSharedNonOwner: isSharedNonOwnerThread(thread, user.ID, IsSharedGrant),
      ExistingCollapsedCount: thread.CollapsedCount ?? 0,
      ExistingTriageSummary: thread.TriageSummary ?? null,
      ActiveRules: activeRules,
      ResolvedPolicy: resolvedPolicy,
      UserSettings: userSettings,
      UserTriageSteering: userSettings?.Triage.SteeringInstructions.trim() || null,
      ResolvedEntityContext: resolvedEntityContext,
      DeclaredProviderActions: [...getDriverDeclaredActions(channelDriver)],
      UserRoleNames: user.UserRoles?.map((r) => r.Role) ?? [],
      ImportedSourceTags: effectiveImportedSourceTags,
      IsVIP: Boolean(committedState?.IsVIP),
      ...(coreAlreadyApplied ? { CoreAlreadyApplied: true } : {}),
      ...(committedState ? { CommittedTriageState: committedState } : {}),
    };

    return { Status: 'ok', Context: context };
  }

  /**
   * Persists rule + AI triage outcomes, native tags, compiled workflow automations,
   * `triageProvenance`, and source label sync for Step 5 (`Inbox: Apply Triage Outcomes`).
   */
  public async ApplyTriageWorkflowOutcome(
    provider: IMetadataProvider,
    user: UserInfo,
    input: ApplyTriageWorkflowOutcomeInput,
  ): Promise<
    | { Status: 'not_found' }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'ok'; Outcome: InboxAppliedTriageOutcome }
  > {
    if (input.AbortSignal?.aborted) {
      const cancelled = this.buildFailedAppliedTriageOutcome(
        input.ThreadID,
        input.MessageID ?? null,
        'Inbox triage outcome application cancelled by AbortSignal.',
      );
      return {
        Status: 'ok',
        Outcome:
          input.TriggerSource === 'Ingestion'
            ? { ...cancelled, RetryablePendingReason: 'CORE_SAVE_FAILED' }
            : cancelled,
      };
    }
    const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
    if (gated.Status !== 'ok') {
      return gated;
    }
    const { Thread: thread, IsSharedGrant, Account: account } = gated;
    const isOrgShared = input.Context?.IsOrgShared ?? account?.AccountScope === 'Org Shared';
    const threadIsSharedNonOwner = isSharedNonOwnerThread(thread, user.ID, IsSharedGrant);
    const recentMessages = await this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant, false, {
      MaxRows: TRIAGE_CONTEXT_MAX_THREAD_MESSAGES,
      NewestFirst: true,
    });
    const explicitMessageId = input.MessageID?.trim() || null;
    let explicitMsg = explicitMessageId
      ? (recentMessages.find((m) => UUIDsEqual(m.ID, explicitMessageId)) ?? null)
      : null;
    if (explicitMessageId && !explicitMsg) {
      explicitMsg = await this.loadThreadMessageById(provider, user, thread.ID, explicitMessageId, IsSharedGrant);
    }
    if (explicitMessageId && !explicitMsg) {
      return { Status: 'not_found' };
    }
    const messages =
      explicitMsg && !recentMessages.some((m) => UUIDsEqual(m.ID, explicitMsg!.ID))
        ? sortMessagesByEffectiveTime([...recentMessages, explicitMsg])
        : recentMessages;
    const realMessages = messages.filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled');
    const targetMsg = explicitMsg ?? realMessages[realMessages.length - 1] ?? messages[messages.length - 1] ?? null;

    const activeBatchCache = matchActiveTriageScopeForService(provider, user, thread.ID)?.State.BatchCache;
    const usableBatchCache =
      activeBatchCache && UUIDsEqual(activeBatchCache.Account.ID, thread.AccountID)
        ? activeBatchCache
        : null;
    const channelType =
      usableBatchCache?.ChannelType ??
      (account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null);
    const channelDriver = channelType ? this.tryResolveChannelDriver(channelType) : null;
    const resolvedPolicy =
      input.Context?.ResolvedPolicy ??
      usableBatchCache?.ResolvedPolicy ??
      (isOrgShared
        ? await LoadAndResolveOrgInboxPolicy(provider, user)
        : await LoadAndResolveEffectiveInboxPolicy(provider, user));

    const outcome =
      input.TriggerSource === 'ManualReTriage'
        ? await this.applyManualReTriageOutcome(
            provider,
            user,
            thread,
            account,
            channelType,
            realMessages,
            targetMsg,
            threadIsSharedNonOwner,
            resolvedPolicy,
            input,
          )
        : await this.applyIngestionTriageOutcome({
            Provider: provider,
            User: user,
            Thread: thread,
            Account: account,
            ChannelType: channelType,
            ChannelDriver: channelDriver,
            Message: targetMsg,
            ThreadMessages: messages,
            IsOrgShared: isOrgShared,
            IsSharedGrant: IsSharedGrant,
            ThreadIsSharedNonOwner: threadIsSharedNonOwner,
            ResolvedPolicy: resolvedPolicy,
            Input: input,
            AbortSignal: input.AbortSignal,
            Errors: [],
          });

    return { Status: 'ok', Outcome: outcome };
  }

  /**
   * Durably stamps `MetadataJSON.triageEscalation` onto the target thread message strictly AFTER
   * Step 6 (`Inbox: Handle Urgent Escalation`) succeeds so follow-up messages avoid duplicate alerts
   * while failed/timed-out escalations retry cleanly on subsequent messages (M1 / L1).
   */
  public async RecordUrgentEscalationHandled(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string | null;
      HandledBy: string;
      Priority: MJInboxThreadEntity['TriagePriority'] | null;
      IsVIP: boolean;
      TrustedAgentID?: string | null;
    },
  ): Promise<boolean> {
    try {
      const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
      if (gated.Status !== 'ok') {
        return false;
      }
      const { Thread: thread, IsSharedGrant } = gated;
      const threadIsSharedNonOwner = isSharedNonOwnerThread(thread, user.ID, IsSharedGrant);
      const messages = await this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant);
      const realMessages = messages.filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled');
      const explicitMessageId = input.MessageID?.trim() || null;
      const explicitMsg = explicitMessageId
        ? (messages.find((m) => UUIDsEqual(m.ID, explicitMessageId)) ?? null)
        : null;
      const targetMsg = explicitMsg ?? realMessages[realMessages.length - 1] ?? messages[messages.length - 1] ?? null;
      if (!targetMsg) {
        return false;
      }

      const reasons: InboxTriageEscalationReason[] = [];
      if (input.Priority === 'Urgent') {
        reasons.push('Urgent');
      }
      if (input.IsVIP) {
        reasons.push('VIP');
      }
      if (reasons.length === 0) {
        return false;
      }

      let latestUrgentReEntryMs = 0;
      if (reasons.includes('Urgent')) {
        try {
          const escalationRows = await this.loadThreadEscalationMetadataRows(provider, user, thread.ID, IsSharedGrant);
          latestUrgentReEntryMs = this.extractPriorEscalationState(
            escalationRows,
            input.Priority ?? thread.TriagePriority ?? null,
          ).LatestUrgentReEntryMs;
        } catch {
          latestUrgentReEntryMs = this.extractPriorEscalationState(
            messages,
            input.Priority ?? thread.TriagePriority ?? null,
          ).LatestUrgentReEntryMs;
        }
      }

      const marker: InboxTriageEscalationMarker = {
        HandledAt: new Date().toISOString(),
        HandledBy: input.HandledBy,
        Reasons: reasons,
        ...(reasons.includes('Urgent') ? { UrgentGenerationMs: latestUrgentReEntryMs } : {}),
      };
      const saved = await this.persistMessageMetadataJson(
        provider,
        user,
        targetMsg,
        { triageEscalation: marker },
        threadIsSharedNonOwner,
      );
      if (!saved) {
        LogError(
          `InboxService.RecordUrgentEscalationHandled could not save escalation marker on message '${targetMsg.ID}' thread '${thread.ID}'.`,
        );
        return false;
      }
      return true;
    } catch (err) {
      LogError(
        `InboxService.RecordUrgentEscalationHandled failed on thread '${input.ThreadID}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /**
   * Re-checks durable `triageEscalation` markers on `ThreadID` (Astra R5-M4 / R6-M12).
   * Propagates read errors rather than returning `false` so transient failures never double-alert.
   */
  public async IsUrgentEscalationAlreadyRecorded(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      Priority: MJInboxThreadEntity['TriagePriority'] | null;
      IsVIP: boolean;
      TrustedAgentID?: string | null;
    },
  ): Promise<boolean> {
    const neededReasons: InboxTriageEscalationReason[] = [];
    if (input.Priority === 'Urgent') {
      neededReasons.push('Urgent');
    }
    if (input.IsVIP) {
      neededReasons.push('VIP');
    }
    if (neededReasons.length === 0) {
      return false;
    }
    const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
    if (gated.Status !== 'ok') {
      throw new Error(`Could not load thread '${input.ThreadID}' to verify escalation markers (${gated.Status}).`);
    }
    const escalationRows = await this.loadThreadEscalationMetadataRows(
      provider,
      user,
      gated.Thread.ID,
      gated.IsSharedGrant,
    );
    const recordedReasons = this.extractPriorEscalationReasons(escalationRows, gated.Thread.TriagePriority ?? null);
    return neededReasons.every((r) => recordedReasons.includes(r));
  }

  /**
   * Atomically reserves a durable cross-worker / cross-request thread-scoped escalation claim
   * serialized on the thread row (`LockInboxThreadRow`) + per-(database, thread) mutex, inspecting
   * BOTH finalized `triageEscalation` markers AND live unexpired `triageEscalationClaim` leases
   * across ALL marker-bearing messages on the thread BEFORE invoking Step 6 alerts (Opus R6-M3, R7-L5 / Astra R6-M12, R7-M12, R8-M10, R8-M12).
   */
  public async ReserveUrgentEscalationClaim(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string | null;
      Priority: MJInboxThreadEntity['TriagePriority'] | null;
      IsVIP: boolean;
      TrustedAgentID?: string | null;
    },
  ): Promise<
    | { Status: 'reserved'; ClaimToken: string; TargetMessageID: string }
    | { Status: 'already_handled' | 'claimed_by_other' }
    | { Status: 'claim_conflict_uncovered'; UncoveredReasons: InboxTriageEscalationReason[] }
    | { Status: 'error'; ErrorMessage: string }
  > {
    try {
      const neededReasons: InboxTriageEscalationReason[] = [];
      if (input.Priority === 'Urgent') neededReasons.push('Urgent');
      if (input.IsVIP) neededReasons.push('VIP');
      if (neededReasons.length === 0) {
        return { Status: 'already_handled' };
      }
      const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
      if (gated.Status !== 'ok') {
        return { Status: 'error', ErrorMessage: `Unable to load thread '${input.ThreadID}' (${gated.Status}).` };
      }
      const { Thread: thread, IsSharedGrant } = gated;
      const threadIsSharedNonOwner = isSharedNonOwnerThread(thread, user.ID, IsSharedGrant);
      const claimToken = randomUUID();
      const effectivePriority = input.Priority ?? thread.TriagePriority ?? null;

      // Astra R7-M12, R8-M10, R8-M12, R9-M11 / Opus R7-L5: Serialize ALL escalation reservations on a single
      // thread-scoped mutex + SQL thread row lock and verify reason coverage & urgent re-entry generation!
      return await withMessageMetadataLock(provider, `thread-escalation::${thread.ID}`, () =>
        runInOptionalMessageMetadataTx(provider, async () => {
          await LockInboxThreadRow(provider, user, thread.ID);
          const nowMs = Date.now();
          const expiresAtIso = new Date(nowMs + URGENT_ESCALATION_CLAIM_TTL_MS).toISOString();

          const explicitMessageId = input.MessageID?.trim() || null;
          const [escalationRows, targetMsg] = await Promise.all([
            this.loadThreadEscalationMetadataRows(provider, user, thread.ID, IsSharedGrant),
            explicitMessageId
              ? this.loadThreadMessageById(provider, user, thread.ID, explicitMessageId, IsSharedGrant)
              : this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant, true, {
                  MaxRows: ESCALATION_TARGET_FALLBACK_SCAN_ROWS,
                  NewestFirst: true,
                  ThrowOnError: true,
                }).then((rows) => {
                  const realRows = rows.filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled');
                  return realRows[realRows.length - 1] ?? rows[rows.length - 1] ?? null;
                }),
          ]);
          if (!targetMsg) {
            return { Status: 'error', ErrorMessage: `No message found on thread '${thread.ID}' to lock escalation claim.` };
          }

          // Check finalized markers & authoritative thread-wide urgent reset timestamp across ALL messages.
          const escalationState = this.extractPriorEscalationState(escalationRows, effectivePriority);
          const alreadyHandledSet = new Set<InboxTriageEscalationReason>(escalationState.Reasons);
          if (neededReasons.every((r) => alreadyHandledSet.has(r))) {
            return { Status: 'already_handled' };
          }

          const collectCoveredClaimReasons = (
            claim: Record<string, unknown> | undefined,
            effectiveResetMs: number,
            into: Set<InboxTriageEscalationReason>,
          ): boolean => {
            if (!claim || typeof claim['Token'] !== 'string' || typeof claim['ExpiresAt'] !== 'string') {
              return false;
            }
            const expMs = Date.parse(claim['ExpiresAt']);
            if (!Number.isFinite(expMs) || expMs <= nowMs || claim['Token'] === claimToken) {
              return false;
            }
            const rawReasons = Array.isArray(claim['Reasons']) ? claim['Reasons'] : [];
            const rawUrgentGen = claim['UrgentReEntryMs'];
            const claimUrgentGen =
              typeof rawUrgentGen === 'number' && Number.isFinite(rawUrgentGen) ? rawUrgentGen : 0;
            for (const r of rawReasons) {
              if (r === 'VIP') {
                into.add('VIP');
              } else if (r === 'Urgent' && effectivePriority === 'Urgent' && claimUrgentGen >= effectiveResetMs) {
                into.add('Urgent');
              }
            }
            return true;
          };

          // Scan live unexpired foreign claims across ALL marker-bearing messages on the thread.
          const foreignClaimCovered = new Set<InboxTriageEscalationReason>();
          for (const m of escalationRows) {
            if (!m.MetadataJSON) continue;
            try {
              const parsed = JSON.parse(m.MetadataJSON) as Record<string, unknown>;
              collectCoveredClaimReasons(
                parsed['triageEscalationClaim'] as Record<string, unknown> | undefined,
                escalationState.LatestUrgentReEntryMs,
                foreignClaimCovered,
              );
            } catch {
              // Ignore malformed MetadataJSON
            }
          }
          const uncoveredAfterThreadClaims = neededReasons.filter(
            (r) => !alreadyHandledSet.has(r) && !foreignClaimCovered.has(r),
          );
          if (uncoveredAfterThreadClaims.length === 0) {
            return { Status: 'claimed_by_other' };
          }

          const claimPayload = {
            Token: claimToken,
            ExpiresAt: expiresAtIso,
            Reasons: neededReasons,
            UrgentReEntryMs: escalationState.LatestUrgentReEntryMs,
          };

          type LiveStateOutcome =
            | { Status: 'ok' }
            | { Status: 'already_handled' | 'claimed_by_other' }
            | { Status: 'claim_conflict_uncovered'; UncoveredReasons: InboxTriageEscalationReason[] };

          const evaluateLiveState = (liveJson: string | null | undefined): LiveStateOutcome => {
            if (!liveJson) return { Status: 'ok' };
            try {
              const parsed = JSON.parse(liveJson) as Record<string, unknown>;
              const marker = parsed['triageEscalation'] as Record<string, unknown> | undefined;
              const resetIso = parsed['triageUrgentReEnteredAt'];
              const localResetMs = typeof resetIso === 'string' ? Date.parse(resetIso) : 0;
              // Astra R8-M12: Combine target message's reset timestamp with the authoritative thread-wide reset timestamp!
              const effectiveResetMs = Math.max(
                escalationState.LatestUrgentReEntryMs,
                Number.isNaN(localResetMs) ? 0 : localResetMs,
              );
              const coveredHandled = new Set<InboxTriageEscalationReason>(alreadyHandledSet);
              if (marker && Array.isArray(marker['Reasons'])) {
                const handledMs = typeof marker['HandledAt'] === 'string' ? Date.parse(marker['HandledAt']) : 0;
                const safeHandledMs = Number.isNaN(handledMs) ? 0 : handledMs;
                const rawUrgentGen = marker['UrgentGenerationMs'];
                const urgentGenMs =
                  typeof rawUrgentGen === 'number' && Number.isFinite(rawUrgentGen)
                    ? rawUrgentGen
                    : safeHandledMs;
                for (const r of marker['Reasons']) {
                  if (r === 'Urgent' && effectivePriority === 'Urgent' && urgentGenMs >= effectiveResetMs) {
                    coveredHandled.add('Urgent');
                  } else if (r === 'VIP') {
                    coveredHandled.add('VIP');
                  }
                }
              }
              if (neededReasons.every((r) => coveredHandled.has(r))) {
                return { Status: 'already_handled' };
              }
              const liveClaimCovered = new Set<InboxTriageEscalationReason>(foreignClaimCovered);
              const hasActiveForeignClaimOnTarget = collectCoveredClaimReasons(
                parsed['triageEscalationClaim'] as Record<string, unknown> | undefined,
                effectiveResetMs,
                liveClaimCovered,
              );
              const uncovered = neededReasons.filter(
                (r) => !coveredHandled.has(r) && !liveClaimCovered.has(r),
              );
              if (uncovered.length === 0) {
                return { Status: 'claimed_by_other' };
              }
              if (hasActiveForeignClaimOnTarget) {
                // Astra R9-M11: Target message holds an active foreign claim that does NOT cover all
                // needed reasons (or predates an urgent re-entry); refuse overwrite without false dedupe!
                return { Status: 'claim_conflict_uncovered', UncoveredReasons: uncovered };
              }
            } catch {
              // Ignore malformed MetadataJSON
            }
            return { Status: 'ok' };
          };

          const freshBase = await lockFreshMessageMetadataJson(provider, user, targetMsg, threadIsSharedNonOwner);
          const preCheck = evaluateLiveState(freshBase);
          if (preCheck.Status !== 'ok') {
            return preCheck;
          }
          if (threadIsSharedNonOwner) {
            let liveCheck: LiveStateOutcome = { Status: 'ok' };
            let stampedJson = MergeInboxMetadataJson(freshBase, { triageEscalationClaim: claimPayload });
            const systemUser = await this.resolveSystemUser(provider, user);
            const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
              StampRecordAsSystem<MJInboxMessageEntity>({
                EntityName: 'MJ: Inbox Messages',
                Key: targetMsg.PrimaryKey,
                Provider: provider,
                Caller: user,
                Apply: (record) => {
                  const liveBase = record.MetadataJSON ?? freshBase;
                  liveCheck = evaluateLiveState(liveBase);
                  if (liveCheck.Status !== 'ok') {
                    stampedJson = liveBase ?? '';
                    return;
                  }
                  stampedJson = MergeInboxMetadataJson(liveBase, { triageEscalationClaim: claimPayload });
                  record.MetadataJSON = stampedJson;
                },
              }),
            );
            if (liveCheck.Status !== 'ok') {
              return liveCheck;
            }
            if (outcome !== 'Stamped') {
              return { Status: 'error', ErrorMessage: `StampRecordAsSystem returned '${outcome}'.` };
            }
            targetMsg.MetadataJSON = stampedJson;
            return { Status: 'reserved' as const, ClaimToken: claimToken, TargetMessageID: targetMsg.ID };
          }

          const priorJson = targetMsg.MetadataJSON;
          targetMsg.MetadataJSON = MergeInboxMetadataJson(freshBase, { triageEscalationClaim: claimPayload });
          const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => targetMsg.Save());
          if (!saved) {
            targetMsg.MetadataJSON = priorJson;
            return {
              Status: 'error',
              ErrorMessage: targetMsg.LatestResult?.CompleteMessage ?? 'Failed saving escalation claim.',
            };
          }
          return { Status: 'reserved' as const, ClaimToken: claimToken, TargetMessageID: targetMsg.ID };
        }),
      );
    } catch (err: unknown) {
      return { Status: 'error', ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Atomically converts an active escalation claim into the durable `triageEscalation` marker.
   * Astra R7-M13: Requires exact `MessageID` AND a matching, unexpired `ClaimToken` under the
   * thread-escalation lock before writing any marker — returning `false` without mutation on stale leases.
   */
  public async FinalizeUrgentEscalationClaim(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string | null;
      ClaimToken: string;
      HandledBy: string;
      Priority: MJInboxThreadEntity['TriagePriority'] | null;
      IsVIP: boolean;
      TrustedAgentID?: string | null;
    },
  ): Promise<boolean> {
    try {
      const explicitMessageId = input.MessageID?.trim() || null;
      if (!explicitMessageId || !input.ClaimToken?.trim()) {
        return false;
      }
      const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
      if (gated.Status !== 'ok') return false;
      const { Thread: thread, IsSharedGrant } = gated;
      const threadIsSharedNonOwner = isSharedNonOwnerThread(thread, user.ID, IsSharedGrant);
      const targetMsg = await this.loadThreadMessageById(provider, user, thread.ID, explicitMessageId, IsSharedGrant);
      if (!targetMsg) return false;
      const reasons: InboxTriageEscalationReason[] = [];
      if (input.Priority === 'Urgent') reasons.push('Urgent');
      if (input.IsVIP) reasons.push('VIP');
      if (reasons.length === 0) return false;
      const nowIso = new Date().toISOString();
      const effectivePriority = input.Priority ?? thread.TriagePriority ?? null;
      // Astra R10-M5: Compare the claimed UrgentReEntryMs generation against the authoritative
      // thread-wide triageUrgentReEnteredAt reset under the thread row lock + transaction so late
      // finalization of an older claim NEVER suppresses a newer urgent generation while preserving
      // unrelated VIP coverage independently.
      return await withMessageMetadataLock(provider, `thread-escalation::${thread.ID}`, () =>
        withMessageMetadataLock(provider, targetMsg.ID || 'unknown', () =>
          runInOptionalMessageMetadataTx(provider, async () => {
            await LockInboxThreadRow(provider, user, thread.ID);
            const escalationRows = await this.loadThreadEscalationMetadataRows(
              provider,
              user,
              thread.ID,
              IsSharedGrant,
            );
            const latestThreadUrgentReEntryMs = this.extractPriorEscalationState(
              escalationRows,
              effectivePriority,
            ).LatestUrgentReEntryMs;

            type FinalizePlan = {
              readonly Patch: Record<string, unknown>;
              readonly ReturnValue: boolean;
            };
            const buildFinalizePlan = (liveBase: string | null | undefined): FinalizePlan | null => {
              try {
                const parsed = liveBase ? (JSON.parse(liveBase) as Record<string, unknown>) : null;
                const claim = parsed?.['triageEscalationClaim'] as Record<string, unknown> | undefined;
                const expMs = typeof claim?.['ExpiresAt'] === 'string' ? Date.parse(claim['ExpiresAt']) : NaN;
                if (
                  !claim ||
                  claim['Token'] !== input.ClaimToken ||
                  !Number.isFinite(expMs) ||
                  expMs <= Date.now()
                ) {
                  return null;
                }
                const rawClaimUrgentGen = claim['UrgentReEntryMs'];
                const claimUrgentGen =
                  typeof rawClaimUrgentGen === 'number' && Number.isFinite(rawClaimUrgentGen)
                    ? rawClaimUrgentGen
                    : 0;
                const localResetMs =
                  typeof parsed?.['triageUrgentReEnteredAt'] === 'string'
                    ? Date.parse(parsed['triageUrgentReEnteredAt'])
                    : 0;
                const effectiveLatestResetMs = Math.max(
                  latestThreadUrgentReEntryMs,
                  Number.isNaN(localResetMs) ? 0 : localResetMs,
                );
                const urgentClaimIsStale = claimUrgentGen < effectiveLatestResetMs;

                const validNewReasons: InboxTriageEscalationReason[] = [];
                if (reasons.includes('Urgent') && !urgentClaimIsStale) {
                  validNewReasons.push('Urgent');
                }
                if (reasons.includes('VIP')) {
                  validNewReasons.push('VIP');
                }
                if (validNewReasons.length === 0) {
                  // Stale urgent-only claim: clear the obsolete lease without suppressing the newer urgent generation!
                  return {
                    Patch: { triageEscalationClaim: undefined },
                    ReturnValue: false,
                  };
                }

                const mergedReasons = new Set<InboxTriageEscalationReason>(validNewReasons);
                const existingMarker = parsed?.['triageEscalation'] as Record<string, unknown> | undefined;
                const existingHandledMs =
                  typeof existingMarker?.['HandledAt'] === 'string'
                    ? Date.parse(existingMarker['HandledAt'])
                    : 0;
                const safeExistingHandledMs = Number.isNaN(existingHandledMs) ? 0 : existingHandledMs;
                const rawExistingUrgentGen = existingMarker?.['UrgentGenerationMs'];
                const existingUrgentGen =
                  typeof rawExistingUrgentGen === 'number' && Number.isFinite(rawExistingUrgentGen)
                    ? rawExistingUrgentGen
                    : safeExistingHandledMs;
                let existingHasValidUrgent = false;
                if (existingMarker && Array.isArray(existingMarker['Reasons'])) {
                  for (const r of existingMarker['Reasons']) {
                    if (r === 'VIP') {
                      mergedReasons.add('VIP');
                    } else if (r === 'Urgent' && existingUrgentGen >= effectiveLatestResetMs) {
                      mergedReasons.add('Urgent');
                      existingHasValidUrgent = true;
                    }
                  }
                }

                let nextUrgentGenMs: number | undefined;
                if (validNewReasons.includes('Urgent')) {
                  nextUrgentGenMs = existingHasValidUrgent
                    ? Math.max(claimUrgentGen, existingUrgentGen)
                    : claimUrgentGen;
                } else if (existingHasValidUrgent) {
                  nextUrgentGenMs = existingUrgentGen;
                }

                const nextMarker: InboxTriageEscalationMarker = {
                  HandledAt: nowIso,
                  HandledBy: input.HandledBy,
                  Reasons: Array.from(mergedReasons),
                  ...(nextUrgentGenMs !== undefined ? { UrgentGenerationMs: nextUrgentGenMs } : {}),
                };
                return {
                  Patch: {
                    triageEscalation: nextMarker,
                    triageEscalationClaim: undefined,
                  },
                  ReturnValue: true,
                };
              } catch {
                return null;
              }
            };

            const freshBase = await lockFreshMessageMetadataJson(provider, user, targetMsg, threadIsSharedNonOwner);
            if (threadIsSharedNonOwner) {
              let finalJson = freshBase ?? '';
              let planResult: FinalizePlan | null = null;
              const systemUser = await this.resolveSystemUser(provider, user);
              const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
                StampRecordAsSystem<MJInboxMessageEntity>({
                  EntityName: 'MJ: Inbox Messages',
                  Key: targetMsg.PrimaryKey,
                  Provider: provider,
                  Caller: user,
                  Apply: (record) => {
                    const liveBase = record.MetadataJSON ?? freshBase;
                    planResult = buildFinalizePlan(liveBase);
                    if (!planResult) {
                      finalJson = liveBase ?? '';
                      return;
                    }
                    finalJson = MergeInboxMetadataJson(liveBase, planResult.Patch);
                    record.MetadataJSON = finalJson;
                  },
                }),
              );
              if (!planResult || outcome !== 'Stamped') {
                return false;
              }
              targetMsg.MetadataJSON = finalJson;
              return (planResult as FinalizePlan).ReturnValue;
            }

            const plan = buildFinalizePlan(freshBase);
            if (!plan) {
              return false;
            }
            const priorJson = targetMsg.MetadataJSON;
            targetMsg.MetadataJSON = MergeInboxMetadataJson(freshBase, plan.Patch);
            const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => targetMsg.Save());
            if (!saved) {
              targetMsg.MetadataJSON = priorJson;
              return false;
            }
            return plan.ReturnValue;
          }),
        ),
      );
    } catch (err: unknown) {
      LogError(
        `InboxService.FinalizeUrgentEscalationClaim failed on thread '${input.ThreadID}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /** Atomically releases an active escalation claim (only when exact MessageID + token match) if hook did not escalate. */
  public async ReleaseUrgentEscalationClaim(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string | null;
      ClaimToken: string;
      TrustedAgentID?: string | null;
    },
  ): Promise<void> {
    try {
      const explicitMessageId = input.MessageID?.trim() || null;
      if (!explicitMessageId || !input.ClaimToken?.trim()) return;
      const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
      if (gated.Status !== 'ok') return;
      const { Thread: thread, IsSharedGrant } = gated;
      const threadIsSharedNonOwner = isSharedNonOwnerThread(thread, user.ID, IsSharedGrant);
      const targetMsg = await this.loadThreadMessageById(provider, user, thread.ID, explicitMessageId, IsSharedGrant);
      if (!targetMsg) return;
      await withMessageMetadataLock(provider, `thread-escalation::${thread.ID}`, () =>
        this.persistMessageMetadataJsonTransform(
          provider,
          user,
          targetMsg,
          (liveBase) => {
            try {
              const parsed = liveBase ? (JSON.parse(liveBase) as Record<string, unknown>) : null;
              const claim = parsed?.['triageEscalationClaim'] as Record<string, unknown> | undefined;
              if (claim && claim['Token'] === input.ClaimToken) {
                return { triageEscalationClaim: undefined };
              }
            } catch {
              // Ignore malformed JSON
            }
            return {};
          },
          threadIsSharedNonOwner,
          { LockThreadID: thread.ID },
        ),
      );
    } catch {
      // Claim lease expires automatically after TTL.
    }
  }

  private buildTriageBodyText(
    triggerSource: LoadTriageThreadContextInput['TriggerSource'],
    targetMsg: MJInboxMessageEntity | null,
    realMessages: ReadonlyArray<MJInboxMessageEntity>,
    thread: MJInboxThreadEntity,
  ): string {
    if (triggerSource === 'Ingestion') {
      return targetMsg?.BodyPlainText ?? '';
    }
    return (
      realMessages
        .slice(-5)
        .map((m) => {
          const who = m.SenderName || m.SenderAddress || 'Participant';
          return `${who}: ${(m.BodyPlainText || '').trim()}`;
        })
        .join('\n\n')
        .trim() ||
      thread.Snippet ||
      thread.Subject ||
      ''
    );
  }

  private buildTriageEntityContextLabels(
    provider: IMetadataProvider,
    links: ReadonlyArray<Pick<MJInboxEntityLinkEntity, 'TargetEntityID' | 'TargetEntity' | 'TargetDisplayName' | 'State'>>,
  ): string[] {
    const entityNameById = new UUIDMap<string>();
    for (const ent of provider.Entities ?? []) {
      entityNameById.Set(ent.ID, ent.Name);
    }
    return links
      .filter((l) => l.State !== 'Dismissed' && l.State !== 'Retracted' && l.TargetDisplayName?.trim())
      .map((l) => {
        const entityName =
          l.TargetEntity?.trim() ||
          (l.TargetEntityID ? entityNameById.Get(l.TargetEntityID) : undefined) ||
          'Record';
        return `${entityName}: ${l.TargetDisplayName!.trim()}`;
      });
  }

  private buildFailedAppliedTriageOutcome(
    threadId: string,
    messageId: string | null,
    errorMessage: string,
    promptRunId: string | null = null,
  ): InboxAppliedTriageOutcome {
    return {
      Success: false,
      ThreadID: threadId,
      MessageID: messageId,
      Priority: null,
      IsVIP: false,
      CategoryID: null,
      CategoryName: null,
      Summary: null,
      SuggestedTags: [],
      RuleTagsApplied: [],
      PromptRunID: promptRunId,
      Provenance: null,
      ExecutedActions: [],
      PropagatedSourceTags: [],
      Errors: [errorMessage],
      ErrorMessage: errorMessage,
    };
  }

  private async applyManualReTriageOutcome(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    account: MJInboxAccountEntity | null,
    channelType: MJInboxChannelTypeEntity | null,
    realMessages: ReadonlyArray<MJInboxMessageEntity>,
    latestMsg: MJInboxMessageEntity | null,
    threadIsSharedNonOwner: boolean,
    resolvedPolicy: ResolvedInboxPolicyResult,
    input: ApplyTriageWorkflowOutcomeInput,
  ): Promise<InboxAppliedTriageOutcome> {
    const triage = input.AIClassification;
    const ruleOutcome = input.RuleOutcome ?? null;
    if (!triage || triage.Skipped || triage.ErrorMessage) {
      const errorMessage = triage?.ErrorMessage ?? triage?.SkipReason ?? 'AI triage could not run.';
      return this.buildFailedAppliedTriageOutcome(
        thread.ID,
        latestMsg?.ID ?? null,
        errorMessage,
        triage?.PromptRunID ?? null,
      );
    }

    const patch: InboxThreadIngestionPatch = {};
    let dirty = false;
    if (triage.CategoryID && !ruleOutcome?.CategoryLocked) {
      patch.TriageCategoryID = triage.CategoryID;
      dirty = true;
    }
    if (triage.Priority && !ruleOutcome?.PriorityLocked) {
      patch.TriagePriority = triage.Priority;
      dirty = true;
    }
    if (triage.Summary) {
      patch.TriageSummary = TruncateToEntityFieldMaxLength(
        provider,
        'MJ: Inbox Threads',
        'TriageSummary',
        triage.Summary,
        DEFAULT_TRIAGE_SUMMARY_MAX_LENGTH,
      );
      dirty = true;
    } else {
      // R3-H1: UNCONDITIONALLY clear TriageSummary when retriage supplies no replacement summary so an
      // overlapping retriage that loaded an empty snapshot can NEVER leave a concurrent run's summary detached!
      patch.TriageSummary = null;
      dirty = true;
    }
    if (triage.NeedsReply !== undefined) {
      patch.NeedsReply = triage.NeedsReply;
      dirty = true;
    }

    if (input.AbortSignal?.aborted) {
      return this.buildFailedAppliedTriageOutcome(
        thread.ID,
        latestMsg?.ID ?? null,
        'Manual re-triage cancelled by AbortSignal.',
        triage.PromptRunID ?? null,
      );
    }

    if (dirty) {
      const saved = await this.saveThreadForIngestion(provider, user, thread, threadIsSharedNonOwner, patch);
      if (!saved.Success) {
        return this.buildFailedAppliedTriageOutcome(
          thread.ID,
          latestMsg?.ID ?? null,
          saved.ErrorMessage ?? 'Failed to save AI triage result.',
          triage.PromptRunID ?? null,
        );
      }
    }

    let persistedProvenance: InboxTriageProvenance | null = this.buildTriageProvenanceRecord(ruleOutcome, triage, []);
    const errors: string[] = [];
    if (latestMsg) {
      // Astra R9-M10 + R15-M21: Manual re-triage executes no rule automations, so NEVER clear
      // triagePendingReason/triagePendingAt AND always preserve prior ingestion ExecutedActions under lock.
      let mergedManualProvenance: InboxTriageProvenance | null = persistedProvenance;
      const metaSaved = await this.persistMessageMetadataJsonTransform(
        provider,
        user,
        latestMsg,
        (liveBase) => {
          const priorProv = ExtractTriageProvenance(liveBase);
          mergedManualProvenance = this.buildTriageProvenanceRecord(
            ruleOutcome,
            triage,
            priorProv?.ExecutedActions ?? [],
          );
          return { triageProvenance: mergedManualProvenance };
        },
        threadIsSharedNonOwner,
      );
      if (!metaSaved) {
        persistedProvenance = null;
        errors.push(`Failed to persist triage provenance on message '${latestMsg.ID}' (Save returned false).`);
      } else {
        persistedProvenance = mergedManualProvenance;
      }
    }

    // Astra R5-H14 + R15-M22 / Opus R15-M18: Do NOT apply native tags or mirror tags to source if
    // mandatory provenance persistence failed OR AbortSignal fired before/during tag application!
    const sanitizedSuggestedTags = SanitizeSuggestedTags(triage.SuggestedTags);
    const effectiveCategoryId = patch.TriageCategoryID ?? thread.TriageCategoryID ?? null;
    const effectivePriority = patch.TriagePriority ?? thread.TriagePriority ?? null;
    const effectiveSummary = patch.TriageSummary ?? thread.TriageSummary ?? null;
    const effectiveCategoryName = patch.TriageCategoryID
      ? (triage.CategoryName ?? null)
      : effectiveCategoryId
        ? await this.resolveCategoryNameById(provider, user, effectiveCategoryId)
        : null;

    if (input.AbortSignal?.aborted && errors.length === 0) {
      errors.push('Manual re-triage cancelled by AbortSignal before tag writeback.');
    }

    let appliedSuggestedTags: string[] = [];
    let sourceTagsToPropagate: string[] = [];
    if (errors.length === 0) {
      if (sanitizedSuggestedTags.length > 0) {
        try {
          const confirmedNative = await this.ApplyNativeTags(
            provider,
            user,
            thread.ID,
            sanitizedSuggestedTags,
            input.AbortSignal,
          );
          appliedSuggestedTags =
            confirmedNative.length > 0 || input.AbortSignal?.aborted || Boolean(provider.EntityByName?.('MJ: Inbox Threads'))
              ? confirmedNative
              : [...sanitizedSuggestedTags];
        } catch {
          // Non-fatal: keep the saved priority/category/summary even if tagging fails.
        }
      }
      if (input.AbortSignal?.aborted) {
        errors.push('Manual re-triage cancelled by AbortSignal during tag application.');
      } else {
        sourceTagsToPropagate = computeTriageSourceTags(
          appliedSuggestedTags,
          patch.TriageCategoryID ? effectiveCategoryName : null,
        );
        if (sourceTagsToPropagate.length > 0 && account && channelType) {
          const propRes = await this.propagateTagsToSourceIfEnabled(
            provider,
            user,
            thread,
            account,
            channelType,
            realMessages,
            sourceTagsToPropagate,
            'add',
            resolvedPolicy.EffectivePolicy.InternalDomains,
            resolvedPolicy.EffectivePolicy.AllowProviderWriteback,
            input.AbortSignal,
          );
          if (propRes.Aborted || input.AbortSignal?.aborted) {
            sourceTagsToPropagate = [];
            errors.push('Manual re-triage cancelled by AbortSignal before source tag propagation.');
          } else if (!propRes.PropagatedToSource) {
            sourceTagsToPropagate = [];
          }
        } else {
          sourceTagsToPropagate = [];
        }
      }
    }

    // Astra R5-M5 / R15-M22: Return ONLY confirmed effective fields and applied tags.
    return {
      Success: errors.length === 0,
      ThreadID: thread.ID,
      MessageID: latestMsg?.ID ?? null,
      Priority: effectivePriority,
      IsVIP: Boolean(input.IsVIPOverride || input.Context?.IsVIP),
      AlreadyEscalated: false,
      CategoryID: effectiveCategoryId,
      CategoryName: effectiveCategoryName,
      Summary: effectiveSummary,
      NeedsReply: patch.NeedsReply ?? thread.NeedsReply,
      SuggestedTags: appliedSuggestedTags,
      RuleTagsApplied: [],
      PromptRunID: triage.PromptRunID ?? null,
      Provenance: persistedProvenance,
      ExecutedActions: [],
      PropagatedSourceTags: sourceTagsToPropagate,
      Errors: errors,
      ...(errors.length > 0 ? { ErrorMessage: errors[0] } : {}),
    };
  }

  private async resolveCategoryNameById(
    provider: IMetadataProvider,
    user: UserInfo,
    categoryId: string,
  ): Promise<string | null> {
    if (!IsUuidIdentifier(categoryId)) {
      return null;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<Pick<MJInboxCategoryEntity, 'ID' | 'Name'>>(
        {
          EntityName: 'MJ: Inbox Categories',
          Fields: ['ID', 'Name'],
          ExtraFilter: `ID = '${EscapeSQLString(categoryId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      return res.Success && res.Results.length > 0 ? (res.Results[0]?.Name ?? null) : null;
    } catch {
      return null;
    }
  }

  private buildTriageProvenanceRecord(
    ruleOutcome: Pick<InboxRuleEvaluationResult, 'MatchedRuleIDs' | 'MatchedRuleNames'> | null,
    triageResult: InboxTriageResult | null,
    executedActions: InboxExecutedAutomationSummary[],
  ): InboxTriageProvenance {
    const inferredTier =
      triageResult?.TriageTier ??
      (triageResult && !triageResult.Skipped && !triageResult.ErrorMessage
        ? 'GeneralLLM'
        : ruleOutcome && ruleOutcome.MatchedRuleIDs.length > 0
          ? 'HardPolicy'
          : undefined);
    return {
      MatchedRuleIDs: ruleOutcome?.MatchedRuleIDs ?? [],
      MatchedRuleNames: ruleOutcome?.MatchedRuleNames ?? [],
      Reasoning: triageResult?.Reasoning ?? null,
      Confidence: triageResult?.Confidence ?? null,
      Disposition: triageResult?.Disposition ?? null,
      FollowUp: triageResult?.FollowUp ?? null,
      DraftProposal: triageResult?.DraftProposal ?? null,
      RecommendedActions: triageResult?.RecommendedActions ?? [],
      SmartOverrideApplied: Boolean(triageResult?.SmartOverrideApplied),
      PromptRunID: triageResult?.PromptRunID ?? null,
      ...(inferredTier ? { TriageTier: inferredTier } : {}),
      ...(triageResult?.DecisionPromptRunID !== undefined
        ? { DecisionPromptRunID: triageResult.DecisionPromptRunID }
        : {}),
      ...(triageResult?.DecisionModelName !== undefined
        ? { DecisionModelName: triageResult.DecisionModelName }
        : {}),
      ...(triageResult?.EscalationReasons && triageResult.EscalationReasons.length > 0
        ? { EscalationReasons: [...triageResult.EscalationReasons] }
        : {}),
      AppliedAt: new Date().toISOString(),
      ExecutedActions: executedActions,
    };
  }

  private async applyRuleIngestionPatch(
    ctx: IngestionTriageApplyContext,
    ruleOutcome: InboxRuleEvaluationResult,
  ): Promise<{
    CategoryID?: string;
    CategoryName?: string;
    Priority?: MJInboxThreadEntity['TriagePriority'];
    NeedsReply?: boolean;
    RuleTagsApplied: string[];
    SaveFailed: boolean;
    DidSave: boolean;
  }> {
    const patch: InboxThreadIngestionPatch = {};
    let dirty = false;
    let categoryId: string | undefined;
    let categoryName: string | undefined;
    let saveFailed = false;
    let didSave = false;

    if (ruleOutcome.CategoryName) {
      const cat = await this.FindCategoryByName(ctx.Provider, ctx.User, ruleOutcome.CategoryName, ctx.IsOrgShared);
      if (cat) {
        patch.TriageCategoryID = cat.ID;
        categoryId = cat.ID;
        categoryName = cat.Name;
        dirty = true;
      }
    }
    dirty = this.applyRuleDispositionsToPatch(ctx.Thread, ruleOutcome, patch) || dirty;

    if (dirty) {
      const saved = await this.saveThreadForIngestion(
        ctx.Provider,
        ctx.User,
        ctx.Thread,
        ctx.ThreadIsSharedNonOwner,
        patch,
      );
      if (!saved.Success) {
        saveFailed = true;
        ctx.Errors.push(
          `failed to save rule updates on message '${ctx.Message?.ID ?? ''}' thread '${ctx.Thread.ID}': ${saved.ErrorMessage ?? 'unknown error'}`,
        );
      } else {
        didSave = true;
      }
    }

    // Astra R6-M14 / Opus R6-L2: Do NOT apply native rule tags here before provenance persistence!
    // Return PendingRuleTags so applyAndMirrorIngestionTags applies BOTH rule & AI native tags
    // strictly AFTER coreSaveFailed === false && metadataSaveFailed === false.
    return {
      CategoryID: saveFailed ? undefined : categoryId,
      CategoryName: saveFailed ? undefined : categoryName,
      Priority: saveFailed ? undefined : (ruleOutcome.Priority ?? undefined),
      NeedsReply: saveFailed ? undefined : (ruleOutcome.MarkNeedsReply !== null ? ruleOutcome.MarkNeedsReply : undefined),
      RuleTagsApplied: saveFailed ? [] : [...ruleOutcome.TagsToAdd],
      SaveFailed: saveFailed,
      DidSave: didSave,
    };
  }

  private applyRuleDispositionsToPatch(
    thread: MJInboxThreadEntity,
    ruleOutcome: InboxRuleEvaluationResult,
    patch: InboxThreadIngestionPatch,
  ): boolean {
    let dirty = false;
    if (ruleOutcome.Priority) {
      patch.TriagePriority = ruleOutcome.Priority;
      dirty = true;
    }
    if (ruleOutcome.Archive) {
      patch.Status = 'Archived';
      patch.IsArchived = true;
      patch.SnoozedUntil = null;
      dirty = true;
    }
    if (ruleOutcome.MarkRead) {
      patch.IsRead = true;
      patch.UnreadCount = 0;
      dirty = true;
    }
    if (ruleOutcome.MarkNeedsReply !== null) {
      patch.NeedsReply = ruleOutcome.MarkNeedsReply;
      dirty = true;
    }
    if (ruleOutcome.SnoozeUntil) {
      patch.Status = 'Snoozed';
      patch.IsArchived = false;
      patch.SnoozedUntil = ruleOutcome.SnoozeUntil;
      dirty = true;
    }
    if (ruleOutcome.Collapse) {
      patch.CollapsedCount = Math.max((thread.CollapsedCount ?? 0) + 1, 1);
      dirty = true;
    }
    return dirty;
  }

  private async applyAITriageIngestionPatch(
    ctx: IngestionTriageApplyContext,
    triageResult: InboxTriageResult,
    ruleOutcome: InboxRuleEvaluationResult | null,
  ): Promise<{
    CategoryID?: string;
    CategoryName?: string;
    Priority?: MJInboxThreadEntity['TriagePriority'];
    Summary?: string;
    NeedsReply?: boolean;
    SuggestedTags: string[];
    TriageCategoryForSource: string | null;
    SaveFailed: boolean;
    DidSave: boolean;
  }> {
    const patch: InboxThreadIngestionPatch = {};
    let dirty = false;
    let categoryId: string | undefined;
    let categoryName: string | undefined;
    let triageCategoryForSource: string | null = null;
    let summary: string | undefined;
    let saveFailed = false;
    let didSave = false;

    if (triageResult.CategoryID && !ruleOutcome?.CategoryLocked) {
      patch.TriageCategoryID = triageResult.CategoryID;
      categoryId = triageResult.CategoryID;
      categoryName = triageResult.CategoryName ?? undefined;
      triageCategoryForSource = triageResult.CategoryName ?? null;
      dirty = true;
    }
    if (triageResult.Priority && !ruleOutcome?.PriorityLocked) {
      patch.TriagePriority = triageResult.Priority;
      dirty = true;
    }
    if (triageResult.Summary) {
      summary = TruncateToEntityFieldMaxLength(
        ctx.Provider,
        'MJ: Inbox Threads',
        'TriageSummary',
        triageResult.Summary,
        DEFAULT_TRIAGE_SUMMARY_MAX_LENGTH,
      );
      patch.TriageSummary = summary;
      dirty = true;
    }
    if (typeof triageResult.NeedsReply === 'boolean') {
      patch.NeedsReply = triageResult.NeedsReply;
      dirty = true;
    }
    if (ctx.ResolvedPolicy.EffectivePolicy.AllowAutoDisposition && triageResult.Disposition) {
      dirty = this.applyAutoDispositionToPatch(ctx.Thread, triageResult, ruleOutcome, patch) || dirty;
    }

    if (dirty) {
      const saved = await this.saveThreadForIngestion(
        ctx.Provider,
        ctx.User,
        ctx.Thread,
        ctx.ThreadIsSharedNonOwner,
        patch,
      );
      if (!saved.Success) {
        saveFailed = true;
        ctx.Errors.push(
          `failed to save AI triage on message '${ctx.Message?.ID ?? ''}' thread '${ctx.Thread.ID}': ${saved.ErrorMessage ?? 'unknown error'}`,
        );
      } else {
        didSave = true;
      }
    }

    return {
      CategoryID: saveFailed ? undefined : categoryId,
      CategoryName: saveFailed ? undefined : categoryName,
      Priority: saveFailed ? undefined : (patch.TriagePriority ?? undefined),
      Summary: saveFailed ? undefined : summary,
      NeedsReply: saveFailed ? undefined : triageResult.NeedsReply,
      SuggestedTags: saveFailed ? [] : SanitizeSuggestedTags(triageResult.SuggestedTags),
      TriageCategoryForSource: saveFailed ? null : triageCategoryForSource,
      SaveFailed: saveFailed,
      DidSave: didSave,
    };
  }

  private applyAutoDispositionToPatch(
    thread: MJInboxThreadEntity,
    triageResult: InboxTriageResult,
    ruleOutcome: InboxRuleEvaluationResult | null,
    patch: InboxThreadIngestionPatch,
  ): boolean {
    const resolvedDisposition = ResolveValidatedTriageDisposition(triageResult, ruleOutcome);
    if (!resolvedDisposition) {
      return false;
    }
    if (resolvedDisposition.Kind === 'Archive') {
      patch.Status = 'Archived';
      patch.IsArchived = true;
      patch.SnoozedUntil = null;
      return true;
    }
    if (resolvedDisposition.Kind === 'Snooze') {
      patch.Status = 'Snoozed';
      patch.IsArchived = false;
      patch.SnoozedUntil = resolvedDisposition.SnoozedUntil;
      return true;
    }
    patch.CollapsedCount = Math.max((thread.CollapsedCount ?? 0) + 1, 1);
    return true;
  }

  private async reloadThreadUnderHeldLock(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    isSharedGrant: boolean,
  ): Promise<void> {
    if (!thread.ID) {
      return;
    }
    const readUser = isSharedGrant ? await this.resolveSystemUser(provider, user) : user;
    const rv = RunView.FromMetadataProvider(provider);
    type ReloadedThreadRow = Pick<
      MJInboxThreadEntity,
      | 'ID'
      | 'AccountID'
      | 'TriageCategoryID'
      | 'TriagePriority'
      | 'TriageSummary'
      | 'Status'
      | 'IsArchived'
      | 'IsRead'
      | 'UnreadCount'
      | 'NeedsReply'
      | 'SnoozedUntil'
      | 'CollapsedCount'
    >;
    let res: { Success: boolean; Results?: ReloadedThreadRow[]; ErrorMessage?: string };
    try {
      res = await rv.RunView<ReloadedThreadRow>(
        {
          EntityName: 'MJ: Inbox Threads',
          // Astra R13-M10: Always project AccountID so #8324 inbox-agent-binding-entity-guard
          // can verify account scope without stripping the authoritative fresh thread row!
          Fields: [
            'ID',
            'AccountID',
            'TriageCategoryID',
            'TriagePriority',
            'TriageSummary',
            'Status',
            'IsArchived',
            'IsRead',
            'UnreadCount',
            'NeedsReply',
            'SnoozedUntil',
            'CollapsedCount',
          ],
          ExtraFilter: `ID = '${EscapeSQLString(thread.ID)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        readUser,
      );
    } catch (err: unknown) {
      throw new InboxCoreTransactionRollbackError(
        `Failed authoritative locked reload of thread '${thread.ID}': ${err instanceof Error ? err.message : String(err)}`,
        'CORE_SAVE_FAILED',
      );
    }
    if (!res.Success) {
      throw new InboxCoreTransactionRollbackError(
        `Failed authoritative locked reload of thread '${thread.ID}': ${res.ErrorMessage ?? 'RunView returned Success=false'}`,
        'CORE_SAVE_FAILED',
      );
    }
    const freshRow = Array.isArray(res.Results) ? res.Results[0] : undefined;
    if (!freshRow) {
      throw new InboxCoreTransactionRollbackError(
        `Authoritative locked reload of thread '${thread.ID}' returned no row.`,
        'CORE_SAVE_FAILED',
      );
    }
    const freshPatch: InboxThreadIngestionPatch = {
      TriageCategoryID: freshRow.TriageCategoryID ?? null,
      TriagePriority: freshRow.TriagePriority ?? null,
      TriageSummary: freshRow.TriageSummary ?? null,
      ...(freshRow.Status !== undefined ? { Status: freshRow.Status } : {}),
      ...(typeof freshRow.IsArchived === 'boolean' ? { IsArchived: freshRow.IsArchived } : {}),
      ...(typeof freshRow.IsRead === 'boolean' ? { IsRead: freshRow.IsRead } : {}),
      ...(typeof freshRow.UnreadCount === 'number' ? { UnreadCount: freshRow.UnreadCount } : {}),
      ...(typeof freshRow.NeedsReply === 'boolean' ? { NeedsReply: freshRow.NeedsReply } : {}),
      ...(freshRow.SnoozedUntil !== undefined ? { SnoozedUntil: freshRow.SnoozedUntil } : {}),
      CollapsedCount: typeof freshRow.CollapsedCount === 'number' ? freshRow.CollapsedCount : 0,
    };
    applyThreadIngestionPatch(thread, freshPatch);
    // Astra R15-H5: Reset BaseEntity field OldValue baselines to match the authoritative locked
    // DB row so subsequent triage patches are compared against the fresh DB values rather than
    // stale pre-lock OldValue (preventing Save() from silently skipping a reverted field).
    if (typeof thread.GetFieldByName === 'function') {
      for (const fieldName of Object.keys(freshPatch)) {
        const field = thread.GetFieldByName(fieldName);
        if (field && typeof field.ResetOldValue === 'function') {
          field.ResetOldValue();
        }
      }
    }
  }

  private async persistIngestionTriageProvenance(
    ctx: IngestionTriageApplyContext,
    ruleOutcome: InboxRuleEvaluationResult | null,
    triageResult: InboxTriageResult | null,
    workflowExecution: {
      ExecutedActions: InboxExecutedAutomationSummary[];
      NextAutomationKeys: string[] | null;
      ExpectedAutomationKeys: string[];
      CompletedAutomationKeys: string[];
      PendingReleaseKeys: string[];
      PendingReleaseTokens: Record<string, string>;
    },
    urgentReEntered: boolean = false,
    preservePendingMarker: boolean = false,
    committedRetryState: InboxCommittedTriageState | null = null,
    alreadyCoreApplied: boolean = false,
  ): Promise<{
    readonly Provenance: InboxTriageProvenance | null;
    readonly Persisted: boolean;
    readonly HasInFlightUncompletedAutomation: boolean;
  }> {
    const hasProvenanceData =
      Boolean(ruleOutcome && ruleOutcome.MatchedRuleIDs.length > 0) ||
      Boolean(triageResult && !triageResult.Skipped && !triageResult.ErrorMessage) ||
      Boolean(committedRetryState && (committedRetryState.PromptRunID || committedRetryState.MatchedRuleIDs.length > 0)) ||
      workflowExecution.ExecutedActions.length > 0;
    const hasPendingMarker =
      !preservePendingMarker &&
      typeof ctx.Message?.MetadataJSON === 'string' &&
      ctx.Message.MetadataJSON.includes('triagePendingReason');
    const hasPendingRelease = workflowExecution.PendingReleaseKeys.length > 0;
    const hasCompletedKeys = workflowExecution.CompletedAutomationKeys.length > 0;
    const hasExpectedKeys = workflowExecution.ExpectedAutomationKeys.length > 0;
    if (
      !ctx.Message ||
      (!hasProvenanceData &&
        workflowExecution.NextAutomationKeys === null &&
        !hasCompletedKeys &&
        !hasExpectedKeys &&
        !urgentReEntered &&
        !hasPendingMarker &&
        !hasPendingRelease)
    ) {
      return { Provenance: null, Persisted: true, HasInFlightUncompletedAutomation: false };
    }

    let finalProvenance: InboxTriageProvenance | null = null;
    let hasInFlightUncompletedAutomation = false;
    try {
      // Astra R4-H8 + R12-M13 + R15-M21 / Opus R15-M17: Use atomic transform so BOTH retries AND
      // concurrent pass-1 workers ALWAYS union live ExecutedActions under lock AND track
      // completedAutomationKeys separately from reserved executedAutomationKeys (never clearing
      // triagePendingReason while another worker's reserved automation is still in-flight!).
      const persisted = await this.persistMessageMetadataJsonTransform(
        ctx.Provider,
        ctx.User,
        ctx.Message,
        (liveBase) => {
          const liveCompletedKeys = ExtractCompletedAutomationKeys(liveBase);
          const mergedCompletedSet = new Set<string>(liveCompletedKeys.map((k) => k.toLowerCase()));
          const mergedCompletedKeys = [...liveCompletedKeys];
          for (const k of workflowExecution.CompletedAutomationKeys) {
            const norm = k.toLowerCase();
            if (!mergedCompletedSet.has(norm)) {
              mergedCompletedSet.add(norm);
              mergedCompletedKeys.push(k);
            }
          }
          // Backwards compatibility: legacy rows stamped with triageProvenanceCompleteAt before
          // completedAutomationKeys existed count their executedAutomationKeys as completed.
          const legacyCompletedSet = hasTriageProvenanceCompleteMarker(liveBase)
            ? new Set<string>(ExtractExecutedAutomationKeys(liveBase).map((k) => k.toLowerCase()))
            : null;
          // Opus R16-M2: Check reservation timestamps so a genuinely live concurrent worker's
          // fresh reservation still blocks premature completion, while a stale reservation
          // (>= AUTOMATION_RESERVATION_STALE_MS after a crash or double persistence failure)
          // is treated as "outcome unknown, do NOT rerun" and no longer blocks tags/provenance forever.
          const liveReservedAt = ExtractExecutedAutomationReservedAt(liveBase);
          const nowMs = Date.now();
          const pendingAtMs = (() => {
            const rawAt = readTriagePendingAtIso(liveBase);
            const parsed = rawAt ? Date.parse(rawAt) : Number.NaN;
            return Number.isFinite(parsed) ? parsed : Number.NaN;
          })();
          hasInFlightUncompletedAutomation = workflowExecution.ExpectedAutomationKeys.some((k) => {
            const norm = k.toLowerCase();
            if (mergedCompletedSet.has(norm) || (legacyCompletedSet?.has(norm) ?? false)) {
              return false;
            }
            const reservedIso = liveReservedAt[norm];
            const reservedMs = reservedIso ? Date.parse(reservedIso) : pendingAtMs;
            if (Number.isFinite(reservedMs) && nowMs - reservedMs >= AUTOMATION_RESERVATION_STALE_MS) {
              return false;
            }
            return true;
          });
          const effectivePreservePending = preservePendingMarker || hasInFlightUncompletedAutomation;
          const metaPatch: Record<string, unknown> = effectivePreservePending
            ? {
                triageProvenanceIncomplete: true,
              }
            : {
                triagePendingReason: undefined,
                triagePendingAt: undefined,
                triageRetryAttempts: undefined,
                triageImportedSourceTags: undefined,
                triageProvenanceIncomplete: undefined,
                triageProvenanceCompleteAt: new Date().toISOString(),
              };
          if (workflowExecution.CompletedAutomationKeys.length > 0) {
            metaPatch['completedAutomationKeys'] = mergedCompletedKeys;
          }
          if (hasProvenanceData) {
            // Astra R15-M21: Always read live triageProvenance under lock (even on pass 1) so
            // concurrent workers' ExecutedActions are union-merged instead of clobbered!
            const existingProv = ExtractTriageProvenance(liveBase);
            if (alreadyCoreApplied && existingProv) {
              const mergedActions = mergeUniqueExecutedActions(
                existingProv.ExecutedActions ?? [],
                workflowExecution.ExecutedActions,
              );
              finalProvenance = {
                ...existingProv,
                ExecutedActions: mergedActions,
              };
            } else if (alreadyCoreApplied && committedRetryState) {
              finalProvenance = {
                MatchedRuleIDs: [...committedRetryState.MatchedRuleIDs],
                MatchedRuleNames: [...committedRetryState.MatchedRuleNames],
                Reasoning: null,
                Confidence: committedRetryState.Confidence ?? null,
                Disposition: committedRetryState.Disposition ?? null,
                FollowUp: null,
                DraftProposal: null,
                RecommendedActions: [],
                SmartOverrideApplied: false,
                PromptRunID: committedRetryState.PromptRunID,
                ...(committedRetryState.TriageTier ? { TriageTier: committedRetryState.TriageTier } : {}),
                ...(committedRetryState.DecisionPromptRunID !== undefined
                  ? { DecisionPromptRunID: committedRetryState.DecisionPromptRunID }
                  : {}),
                ...(committedRetryState.DecisionModelName !== undefined
                  ? { DecisionModelName: committedRetryState.DecisionModelName }
                  : {}),
                ...(committedRetryState.EscalationReasons && committedRetryState.EscalationReasons.length > 0
                  ? { EscalationReasons: [...committedRetryState.EscalationReasons] }
                  : {}),
                AppliedAt: new Date().toISOString(),
                ExecutedActions: mergeUniqueExecutedActions(
                  existingProv?.ExecutedActions ?? [],
                  workflowExecution.ExecutedActions,
                ),
              };
            } else {
              finalProvenance = this.buildTriageProvenanceRecord(
                ruleOutcome,
                triageResult,
                mergeUniqueExecutedActions(
                  existingProv?.ExecutedActions ?? [],
                  workflowExecution.ExecutedActions,
                ),
              );
            }
            metaPatch['triageProvenance'] = finalProvenance;
          }
          if (hasPendingRelease) {
            const existingPending = ExtractPendingReleaseAutomationKeys(liveBase);
            const existingPendingTokens = ExtractPendingReleaseAutomationTokens(liveBase);
            const liveExecTokens = ExtractExecutedAutomationTokens(liveBase);
            const seenPending = new Set<string>(existingPending.map((k) => k.toLowerCase()));
            const mergedPending = [...existingPending];
            const mergedPendingTokens: Record<string, string> = { ...existingPendingTokens };
            for (const k of workflowExecution.PendingReleaseKeys) {
              const norm = k.toLowerCase();
              const myToken = workflowExecution.PendingReleaseTokens[norm];
              const liveToken = liveExecTokens[norm];
              // Astra R14-H9: Only enqueue pending release if our reservation token still owns
              // the live reservation (never queue a release against a newer worker's token!).
              if (myToken && liveToken && liveToken !== myToken) {
                continue;
              }
              if (!seenPending.has(norm)) {
                seenPending.add(norm);
                mergedPending.push(k);
              }
              if (myToken) {
                mergedPendingTokens[norm] = myToken;
              }
            }
            if (mergedPending.length > 0) {
              metaPatch['pendingReleaseAutomationKeys'] = mergedPending;
            }
            if (Object.keys(mergedPendingTokens).length > 0) {
              metaPatch['pendingReleaseAutomationTokens'] = mergedPendingTokens;
            }
          }
          if (urgentReEntered && !hasTriageUrgentReEnteredMarker(liveBase)) {
            metaPatch['triageUrgentReEnteredAt'] = new Date().toISOString();
          }
          return metaPatch;
        },
        ctx.ThreadIsSharedNonOwner,
      );
      if (!persisted) {
        ctx.Errors.push(
          `failed to persist triage provenance/idempotency metadata on message '${ctx.Message.ID}': Save returned false`,
        );
        return { Provenance: null, Persisted: false, HasInFlightUncompletedAutomation: hasInFlightUncompletedAutomation };
      }
      return {
        Provenance: finalProvenance,
        Persisted: true,
        HasInFlightUncompletedAutomation: hasInFlightUncompletedAutomation,
      };
    } catch (err) {
      ctx.Errors.push(
        `failed to persist triage provenance on message '${ctx.Message.ID}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return { Provenance: null, Persisted: false, HasInFlightUncompletedAutomation: hasInFlightUncompletedAutomation };
    }
  }

  private async applyAndMirrorIngestionTags(
    ctx: IngestionTriageApplyContext,
    tagInput: {
      SuggestedTags: ReadonlyArray<string>;
      RuleTagsApplied: ReadonlyArray<string>;
      TriageCategoryForSource: string | null;
    },
  ): Promise<{
    PropagatedSourceTags: string[];
    AppliedRuleTags: string[];
    AppliedSuggestedTags: string[];
    TagsIncomplete: boolean;
  }> {
    const pipelineTagsForSource: string[] = [];
    const appliedRuleTags: string[] = [];
    const appliedSuggestedTags: string[] = [];
    let tagsIncomplete = false;
    const hasNativeTagEntity = Boolean(ctx.Provider.EntityByName?.('MJ: Inbox Threads'));
    // Astra R6-M14 / Opus R6-L2 / Astra R13-H11 / Astra R15-M23 / Opus R15-M18: Apply native rule &
    // suggested tags strictly AFTER provenance persistence succeeds, capture confirmed applied tags,
    // and report TagsIncomplete whenever AbortSignal cancels or ApplyNativeTags fails mid-work!
    if (tagInput.RuleTagsApplied.length > 0) {
      if (ctx.AbortSignal?.aborted) {
        tagsIncomplete = true;
      } else {
        try {
          const confirmed = await this.ApplyNativeTags(
            ctx.Provider,
            ctx.User,
            ctx.Thread.ID,
            [...tagInput.RuleTagsApplied],
            ctx.AbortSignal,
          );
          if (ctx.AbortSignal?.aborted) {
            appliedRuleTags.push(...confirmed);
            pipelineTagsForSource.push(...confirmed);
            tagsIncomplete = true;
          } else {
            const effective = confirmed.length > 0 || hasNativeTagEntity ? confirmed : [...tagInput.RuleTagsApplied];
            appliedRuleTags.push(...effective);
            pipelineTagsForSource.push(...effective);
          }
        } catch (err) {
          tagsIncomplete = true;
          ctx.Errors.push(
            `rule tag apply failed on message '${ctx.Message?.ID ?? ''}' thread '${ctx.Thread.ID}': ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
    if (tagInput.SuggestedTags.length > 0) {
      if (ctx.AbortSignal?.aborted) {
        tagsIncomplete = true;
      } else {
        try {
          const confirmed = await this.ApplyNativeTags(
            ctx.Provider,
            ctx.User,
            ctx.Thread.ID,
            [...tagInput.SuggestedTags],
            ctx.AbortSignal,
          );
          if (ctx.AbortSignal?.aborted) {
            appliedSuggestedTags.push(...confirmed);
            pipelineTagsForSource.push(...confirmed);
            tagsIncomplete = true;
          } else {
            const effective = confirmed.length > 0 || hasNativeTagEntity ? confirmed : [...tagInput.SuggestedTags];
            appliedSuggestedTags.push(...effective);
            pipelineTagsForSource.push(...effective);
          }
        } catch (err) {
          tagsIncomplete = true;
          ctx.Errors.push(
            `triage tag apply failed on message '${ctx.Message?.ID ?? ''}' thread '${ctx.Thread.ID}': ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
    if (tagInput.TriageCategoryForSource) {
      pipelineTagsForSource.push(tagInput.TriageCategoryForSource);
    }

    const importedLower = new Set(
      (ctx.Input.ImportedSourceTags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
    );
    const tagsToPropagateToSource = ComputeMergedSourceTags([], pipelineTagsForSource, 'replace').filter(
      (t) => !importedLower.has(t.toLowerCase()),
    );
    let confirmedPropagatedSourceTags: string[] = [];
    if (tagsToPropagateToSource.length > 0 && ctx.Account && ctx.ChannelType && ctx.Message) {
      if (ctx.AbortSignal?.aborted) {
        tagsIncomplete = true;
      } else {
        const propRes = await this.propagateTagsToSourceIfEnabled(
          ctx.Provider,
          ctx.User,
          ctx.Thread,
          ctx.Account,
          ctx.ChannelType,
          [ctx.Message],
          tagsToPropagateToSource,
          'add',
          ctx.ResolvedPolicy.EffectivePolicy.InternalDomains,
          ctx.ResolvedPolicy.EffectivePolicy.AllowProviderWriteback,
          ctx.AbortSignal,
        );
        if (propRes.Aborted || ctx.AbortSignal?.aborted) {
          tagsIncomplete = true;
        } else if (propRes.PropagatedToSource) {
          confirmedPropagatedSourceTags = tagsToPropagateToSource;
        }
      }
    }
    return {
      PropagatedSourceTags: confirmedPropagatedSourceTags,
      AppliedRuleTags: appliedRuleTags,
      AppliedSuggestedTags: appliedSuggestedTags,
      TagsIncomplete: tagsIncomplete,
    };
  }

  /**
   * Executes compiled rule automations (`ProviderActions`, `TriggerActions`, `TriggerAgents`)
   * under the initiating principal frame rather than the triage workflow agent's single-account
   * `#8324` scope (M5): background sync / human runs restore no agent frame, while bound-agent
   * initiated runs restore the initiating agent's own frame.
   */
  private async executeCompiledWorkflowActionsInInitiatingFrame(
    ctx: IngestionTriageApplyContext,
    ruleOutcome: InboxRuleEvaluationResult | null,
  ): Promise<{
    ExecutedActions: InboxExecutedAutomationSummary[];
    NextAutomationKeys: string[] | null;
    ExpectedAutomationKeys: string[];
    CompletedAutomationKeys: string[];
    PersistenceFailed: boolean;
    TransientPreEffectFailure: boolean;
    PendingReleaseKeys: string[];
    PendingReleaseTokens: Record<string, string>;
    Aborted: boolean;
  }> {
    if (!ruleOutcome || !ctx.Account || !ctx.ChannelType || !ctx.Message) {
      return {
        ExecutedActions: [],
        NextAutomationKeys: null,
        ExpectedAutomationKeys: [],
        CompletedAutomationKeys: [],
        PersistenceFailed: false,
        TransientPreEffectFailure: false,
        PendingReleaseKeys: [],
        PendingReleaseTokens: {},
        Aborted: false,
      };
    }
    const channelKind =
      ctx.Input.Context?.ChannelKind ??
      ResolveSourceChannelKind({
        MessageSourceChannelKind: ctx.Message.SourceChannelKind ?? null,
        ThreadProviderID: ctx.Thread.ProviderThreadID,
        ChannelType: ctx.ChannelType,
      });
    const runAutomations = () =>
      this.executeCompiledWorkflowActions(
        ctx.Provider,
        ctx.User,
        ctx.Account!,
        ctx.ChannelType!,
        ctx.ChannelDriver,
        ctx.Thread,
        ctx.Message!,
        channelKind,
        ruleOutcome,
        ctx.ResolvedPolicy,
        ctx.ThreadIsSharedNonOwner,
        ctx.AbortSignal,
      );

    const activeScope = matchActiveTriageScopeForService(ctx.Provider, ctx.User, ctx.Thread.ID);
    if (!activeScope) {
      return runAutomations();
    }
    if (activeScope.InitiatingAgentFrame === null) {
      return AgentExecutionContext.Instance.RunWithoutAgent(runAutomations);
    }
    return AgentExecutionContext.Instance.Run(activeScope.InitiatingAgentFrame, runAutomations);
  }

  private async applyIngestionTriageOutcome(
    ctx: IngestionTriageApplyContext,
  ): Promise<InboxAppliedTriageOutcome> {
    const initialRuleOutcome = ctx.Input.RuleOutcome ? FromRuleEvaluationSnapshot(ctx.Input.RuleOutcome) : null;
    let effectiveRuleOutcome: InboxRuleEvaluationResult | null = initialRuleOutcome;
    const triageResult = ctx.Input.AIClassification ?? null;

    let priorPriority: MJInboxThreadEntity['TriagePriority'] | null = ctx.Thread.TriagePriority ?? null;
    let resolvedCategoryId: string | null = ctx.Thread.TriageCategoryID ?? null;
    let resolvedCategoryName: string | null = null;
    let resolvedPriority: MJInboxThreadEntity['TriagePriority'] | null = priorPriority;
    let resolvedSummary: string | null = ctx.Thread.TriageSummary ?? null;
    let resolvedNeedsReply: boolean | undefined = ctx.Thread.NeedsReply;
    let ruleTagsApplied: string[] = [];
    let coreSaveFailed = false;
    let coreRollbackReason: InboxTriagePendingReason | null = null;
    let suggestedTags: string[] = [];
    let triageCategoryForSource: string | null = null;
    let alreadyCoreApplied = false;
    let alreadyHadCompletedProvenance = false;
    let alreadyHadCompletedTags = false;
    let committedState: InboxCommittedTriageState | null = null;
    let committedPromptRunId: string | null = triageResult?.PromptRunID ?? null;
    let committedIsVip = false;
    let committedUrgentReEntered = false;
    let preTxThreadSnapshot: InboxThreadIngestionPatch | null = null;
    let preTxMessageMetadataJson: string | null = ctx.Message?.MetadataJSON ?? null;
    let threadMutatedInCoreTx = false;
    let messageMutatedInCoreTx = false;
    let newerTriagedCheck: { readonly Superseded: boolean; readonly QueryFailed: boolean } = {
      Superseded: false,
      QueryFailed: false,
    };

    const revalidatePostCoreRuleAutomations = async (
      committedRule: InboxRuleEvaluationResult,
    ): Promise<InboxRuleEvaluationResult> => {
      const hasAutomations =
        committedRule.ProviderActions.length > 0 ||
        committedRule.TriggerActions.length > 0 ||
        committedRule.TriggerAgents.length > 0;
      if (!hasAutomations) {
        return committedRule;
      }
      // Astra R14-M7: ALWAYS query live active MJ: Inbox Rules (BypassCache: true) on post-core
      // retries instead of reusing batch-level cached ActiveRules, so a rule withdrawn mid-batch
      // can never execute on a later retry! Fail closed with RULE_LOAD_FAILED on query outage.
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      let rulesRes: { Success: boolean; Results?: InboxRuleRecord[]; ErrorMessage?: string };
      try {
        rulesRes = await rv.RunView<InboxRuleRecord>(
          { EntityName: 'MJ: Inbox Rules', ExtraFilter: 'IsActive = 1', BypassCache: true, ResultType: 'simple' },
          ctx.User,
        );
      } catch (err: unknown) {
        throw new InboxCoreTransactionRollbackError(
          `Failed loading live Inbox rules to revalidate post-core automations: ${err instanceof Error ? err.message : String(err)}`,
          'RULE_LOAD_FAILED',
        );
      }
      if (!rulesRes.Success) {
        throw new InboxCoreTransactionRollbackError(
          `Failed loading live Inbox rules to revalidate post-core automations: ${rulesRes.ErrorMessage ?? 'RunView failed'}`,
          'RULE_LOAD_FAILED',
        );
      }
      // Astra R15-M20: Preserve exact account-scope filtering (Org Shared accounts admit ONLY
      // 'Org Lock' / 'Org Default' rules) in BOTH live revalidation branches so a rule downgraded
      // to User scope can never execute on an Org Shared account!
      const isOrgSharedAccount = ctx.Input.Context?.IsOrgShared ?? ctx.Account?.AccountScope === 'Org Shared';
      const liveRules = (Array.isArray(rulesRes.Results) ? rulesRes.Results : []).filter(
        (r) => !isOrgSharedAccount || r.Scope === 'Org Lock' || r.Scope === 'Org Default',
      );
      if (ctx.Input.Context) {
        const liveEval = EvaluateDeterministicRules(liveRules, {
          SenderAddress: ctx.Input.Context.SenderAddress,
          RecipientAddresses: ctx.Input.Context.RecipientAddresses,
          Subject: ctx.Input.Context.Subject,
          ChannelKind: ctx.Input.Context.ChannelKind,
          IsExternalAudience: ctx.Input.Context.IsExternalAudience,
          Direction: ctx.Input.Context.Direction,
          HasAttachments: ctx.Input.Context.HasAttachments,
          AccountID: ctx.Input.Context.AccountID,
          UserRoleNames: ctx.Input.Context.UserRoleNames,
        });
        return IntersectCommittedRuleAutomationsWithLiveRules(committedRule, liveEval);
      }
      const liveChannelKind = ResolveSourceChannelKind({
        MessageSourceChannelKind: ctx.Message?.SourceChannelKind ?? null,
        ThreadProviderID: ctx.Thread.ProviderThreadID,
        ChannelType: ctx.ChannelType,
      });
      const liveRecipients = ClassifyRecipientsServerSide(
        parseRecipientsStrict(ctx.Message?.RecipientsJSON),
        ctx.ResolvedPolicy.EffectivePolicy.InternalDomains,
      ).map((r) => r.Address);
      const liveEval = EvaluateDeterministicRules(liveRules, {
        SenderAddress: ctx.Message?.SenderAddress ?? null,
        RecipientAddresses: liveRecipients,
        Subject: ctx.Message?.Subject ?? ctx.Thread.Subject ?? null,
        ChannelKind: liveChannelKind,
        IsExternalAudience: ctx.Thread.IsExternalAudience,
        Direction: ctx.Message?.Direction ?? 'Inbound',
        HasAttachments: HasNonEmptyAttachments(ctx.Message?.AttachmentsJSON),
        AccountID: ctx.Thread.AccountID,
        UserRoleNames: ctx.User.UserRoles?.map((r) => r.Role) ?? [],
      });
      return IntersectCommittedRuleAutomationsWithLiveRules(committedRule, liveEval);
    };

    // Astra R11-M11 + R11-M13 + R12-H13 + R12-M10 + R12-M13 + R12-M14 + R13-H10 + R13-H12 + R13-M10 / Opus R12-M5, R13-M5:
    // Serialize the thread row lock, authoritative thread reload, ordering/supersession check,
    // thread mutations, and durable per-message `triageCoreAppliedAt` + `triageCommittedState` +
    // `triageUrgentReEnteredAt` inside one rollback-atomic transaction BEFORE executing any external automations.
    const executeCoreMutationAtomically = async (): Promise<void> => {
      const lockUser = ctx.IsSharedGrant ? await this.resolveSystemUser(ctx.Provider, ctx.User) : ctx.User;
      await LockInboxThreadRow(ctx.Provider, lockUser, ctx.Thread.ID);
      if (ctx.AbortSignal?.aborted) {
        throw new InboxCoreTransactionRollbackError(
          `Inbox triage outcome application cancelled after acquiring thread lock for '${ctx.Thread.ID}'.`,
          'CORE_SAVE_FAILED',
          true,
        );
      }

      // Astra R12-M10 / R13-M10 / Opus R12-L7, R13-L4: Reload authoritative thread state UNDER the held
      // row lock (with AccountID projected) and fail closed if the reload fails or returns no row.
      await this.reloadThreadUnderHeldLock(ctx.Provider, ctx.User, ctx.Thread, ctx.IsSharedGrant);
      preTxThreadSnapshot = snapshotThreadIngestionFields(ctx.Thread);
      priorPriority = ctx.Thread.TriagePriority ?? null;
      resolvedCategoryId = ctx.Thread.TriageCategoryID ?? null;
      resolvedPriority = priorPriority;
      resolvedSummary = ctx.Thread.TriageSummary ?? null;
      resolvedNeedsReply = ctx.Thread.NeedsReply;

      const freshMeta = ctx.Message
        ? await lockFreshMessageMetadataJson(ctx.Provider, ctx.User, ctx.Message, ctx.ThreadIsSharedNonOwner)
        : null;
      preTxMessageMetadataJson = freshMeta ?? ctx.Message?.MetadataJSON ?? null;
      const effectiveFreshMeta = freshMeta ?? ctx.Message?.MetadataJSON;
      alreadyCoreApplied = hasTriageCoreAppliedMarker(effectiveFreshMeta);
      if (alreadyCoreApplied) {
        committedState = readTriageCommittedState(effectiveFreshMeta);
        alreadyHadCompletedProvenance =
          ExtractTriageProvenance(effectiveFreshMeta) !== null &&
          !hasTriageProvenanceIncompleteMarker(effectiveFreshMeta) &&
          (hasTriageProvenanceCompleteMarker(effectiveFreshMeta) || !readTriagePendingReason(effectiveFreshMeta));
        alreadyHadCompletedTags =
          hasTriageTagsCompleteMarker(effectiveFreshMeta) ||
          (!hasTriageTagsIncompleteMarker(effectiveFreshMeta) &&
            readTriagePendingReason(effectiveFreshMeta) !== 'TAG_APPLY_INCOMPLETE' &&
            alreadyHadCompletedProvenance);
        if (committedState) {
          resolvedPriority = committedState.Priority ?? resolvedPriority;
          resolvedCategoryId = committedState.CategoryID ?? resolvedCategoryId;
          resolvedCategoryName = committedState.CategoryName ?? resolvedCategoryName;
          if (committedState.NeedsReply !== undefined) {
            resolvedNeedsReply = committedState.NeedsReply;
          }
          committedIsVip = committedState.IsVIP;
          committedUrgentReEntered =
            committedState.UrgentReEntered === true || hasTriageUrgentReEnteredMarker(effectiveFreshMeta);
          committedPromptRunId = committedState.PromptRunID;
          ruleTagsApplied = [...committedState.RuleTagsApplied];
          suggestedTags = [...committedState.SuggestedTags];
          triageCategoryForSource = committedState.TriageCategoryForSource;
          if (committedState.RuleOutcome) {
            // Astra R13-H12: Preserve committed classification & provenance, but intersect executable
            // automations against LIVE active rules so withdrawn/disabled/edited rules never execute!
            effectiveRuleOutcome = await revalidatePostCoreRuleAutomations(
              FromRuleEvaluationSnapshot(committedState.RuleOutcome),
            );
          }
        } else {
          committedUrgentReEntered = hasTriageUrgentReEnteredMarker(effectiveFreshMeta);
          if (effectiveRuleOutcome && effectiveRuleOutcome.MatchedRuleIDs.length > 0) {
            effectiveRuleOutcome = await revalidatePostCoreRuleAutomations(effectiveRuleOutcome);
            ruleTagsApplied = [...effectiveRuleOutcome.TagsToAdd];
          }
          if (triageResult && !triageResult.Skipped && !triageResult.ErrorMessage) {
            suggestedTags = SanitizeSuggestedTags(triageResult.SuggestedTags);
            if (triageResult.CategoryID && !effectiveRuleOutcome?.CategoryLocked) {
              triageCategoryForSource = triageResult.CategoryName ?? null;
            }
          } else if (triageResult?.ErrorMessage) {
            ctx.Errors.push(
              `AI triage failed on message '${ctx.Message?.ID ?? ''}' thread '${ctx.Thread.ID}': ${triageResult.ErrorMessage}`,
            );
          }
        }
        return;
      }

      newerTriagedCheck = await this.checkNewerTriagedMessageOnThread(ctx);
      if (newerTriagedCheck.QueryFailed) {
        throw new InboxCoreTransactionRollbackError(
          ctx.Errors[ctx.Errors.length - 1] ?? `Failed verifying newer triaged messages on thread '${ctx.Thread.ID}'.`,
          'SUPERSESSION_CHECK_FAILED',
        );
      }
      const supersededByNewerTriagedMessage = newerTriagedCheck.Superseded;

      let ruleCollapsedApplied = false;
      if (!supersededByNewerTriagedMessage && effectiveRuleOutcome && effectiveRuleOutcome.MatchedRuleIDs.length > 0) {
        const ruleApplied = await this.applyRuleIngestionPatch(ctx, effectiveRuleOutcome);
        if (ruleApplied.DidSave) threadMutatedInCoreTx = true;
        if (ruleApplied.SaveFailed) {
          throw new InboxCoreTransactionRollbackError(
            ctx.Errors[ctx.Errors.length - 1] ?? `failed to save rule updates on thread '${ctx.Thread.ID}'`,
            'CORE_SAVE_FAILED',
          );
        }
        if (ruleApplied.CategoryID) resolvedCategoryId = ruleApplied.CategoryID;
        if (ruleApplied.CategoryName) resolvedCategoryName = ruleApplied.CategoryName;
        if (ruleApplied.Priority) resolvedPriority = ruleApplied.Priority;
        if (ruleApplied.NeedsReply !== undefined) resolvedNeedsReply = ruleApplied.NeedsReply;
        ruleTagsApplied = ruleApplied.RuleTagsApplied;
        ruleCollapsedApplied = effectiveRuleOutcome.Collapse;
      }

      if (!supersededByNewerTriagedMessage && triageResult && !triageResult.Skipped && !triageResult.ErrorMessage) {
        const effectiveTriageForPatch =
          ruleCollapsedApplied && triageResult.Disposition === 'Collapse'
            ? { ...triageResult, Disposition: undefined }
            : triageResult;
        const aiApplied = await this.applyAITriageIngestionPatch(ctx, effectiveTriageForPatch, effectiveRuleOutcome);
        if (aiApplied.DidSave) threadMutatedInCoreTx = true;
        if (aiApplied.SaveFailed) {
          throw new InboxCoreTransactionRollbackError(
            ctx.Errors[ctx.Errors.length - 1] ?? `failed to save AI triage on thread '${ctx.Thread.ID}'`,
            'CORE_SAVE_FAILED',
          );
        }
        if (aiApplied.CategoryID) resolvedCategoryId = aiApplied.CategoryID;
        if (aiApplied.CategoryName) resolvedCategoryName = aiApplied.CategoryName;
        if (aiApplied.Priority) resolvedPriority = aiApplied.Priority;
        if (aiApplied.Summary) resolvedSummary = aiApplied.Summary;
        if (aiApplied.NeedsReply !== undefined) resolvedNeedsReply = aiApplied.NeedsReply;
        suggestedTags = aiApplied.SuggestedTags;
        triageCategoryForSource = aiApplied.TriageCategoryForSource;
      } else if (triageResult?.ErrorMessage) {
        ctx.Errors.push(
          `AI triage failed on message '${ctx.Message?.ID ?? ''}' thread '${ctx.Thread.ID}': ${triageResult.ErrorMessage}`,
        );
      }

      if (ctx.AbortSignal?.aborted) {
        throw new InboxCoreTransactionRollbackError(
          `Inbox triage outcome application cancelled before committing core marker on thread '${ctx.Thread.ID}'.`,
          'CORE_SAVE_FAILED',
          true,
        );
      }

      const hasCommittedCoreWork =
        !supersededByNewerTriagedMessage &&
        Boolean(ctx.Message) &&
        (Boolean(effectiveRuleOutcome && effectiveRuleOutcome.MatchedRuleIDs.length > 0) ||
          Boolean(triageResult && !triageResult.Skipped && !triageResult.ErrorMessage));
      if (hasCommittedCoreWork && ctx.Message) {
        const importedTagsForCommit = ComputeMergedSourceTags(
          ctx.Input.Context?.ImportedSourceTags ?? [],
          ctx.Input.ImportedSourceTags ?? [],
          'add',
        );
        const committedVipFlag = Boolean(
          ctx.Input.IsVIPOverride ||
            ctx.Input.Context?.IsVIP ||
            matchesInboxVipIndicator(resolvedCategoryName, [
              ...importedTagsForCommit,
              ...ruleTagsApplied,
              ...suggestedTags,
            ]),
        );
        committedIsVip = committedVipFlag;
        // Opus R13-M5: Stamp `triageUrgentReEnteredAt` atomically inside corePatch whenever this
        // commit transitions the thread from non-Urgent into Urgent so post-core retries NEVER
        // treat the thread as already escalated and drop the Urgent alert!
        const urgentReEnteredInCore = priorPriority !== 'Urgent' && resolvedPriority === 'Urgent';
        committedUrgentReEntered = urgentReEnteredInCore;
        let urgentReEntryIso: string | undefined;
        if (urgentReEnteredInCore) {
          let maxPriorUrgentMs = 0;
          for (const m of ctx.ThreadMessages) {
            if (!m.MetadataJSON) continue;
            try {
              const p = JSON.parse(m.MetadataJSON) as Record<string, unknown>;
              if (typeof p['triageUrgentReEnteredAt'] === 'string') {
                const ms = Date.parse(p['triageUrgentReEnteredAt']);
                if (!Number.isNaN(ms) && ms > maxPriorUrgentMs) maxPriorUrgentMs = ms;
              }
              const esc = p['triageEscalation'] as Record<string, unknown> | undefined;
              if (esc && typeof esc === 'object') {
                if (typeof esc['HandledAt'] === 'string') {
                  const ms = Date.parse(esc['HandledAt']);
                  if (!Number.isNaN(ms) && ms > maxPriorUrgentMs) maxPriorUrgentMs = ms;
                }
                if (typeof esc['UrgentGenerationMs'] === 'number' && Number.isFinite(esc['UrgentGenerationMs'])) {
                  if (esc['UrgentGenerationMs'] > maxPriorUrgentMs) maxPriorUrgentMs = esc['UrgentGenerationMs'];
                }
              }
            } catch {
              // Ignore malformed JSON on sibling rows
            }
          }
          // Monotonic +1ms floor ensures even same-millisecond re-entries strictly exceed prior escalation timestamps.
          const monotonicReEntryMs = Math.max(Date.now(), maxPriorUrgentMs + 1);
          urgentReEntryIso = new Date(monotonicReEntryMs).toISOString();
        }
        const inferredTier =
          triageResult?.TriageTier ??
          (triageResult && !triageResult.Skipped && !triageResult.ErrorMessage
            ? 'GeneralLLM'
            : effectiveRuleOutcome && effectiveRuleOutcome.MatchedRuleIDs.length > 0
              ? 'HardPolicy'
              : undefined);
        const nextCommittedState: InboxCommittedTriageState = {
          Priority: resolvedPriority,
          CategoryID: resolvedCategoryId,
          CategoryName: resolvedCategoryName,
          ...(resolvedNeedsReply !== undefined ? { NeedsReply: resolvedNeedsReply } : {}),
          IsVIP: committedVipFlag,
          ...(urgentReEnteredInCore ? { UrgentReEntered: true } : {}),
          PromptRunID: triageResult?.PromptRunID ?? null,
          ...(inferredTier ? { TriageTier: inferredTier } : {}),
          ...(triageResult?.DecisionPromptRunID !== undefined
            ? { DecisionPromptRunID: triageResult.DecisionPromptRunID }
            : {}),
          ...(triageResult?.DecisionModelName !== undefined
            ? { DecisionModelName: triageResult.DecisionModelName }
            : {}),
          ...(triageResult?.Confidence !== undefined ? { Confidence: triageResult.Confidence } : {}),
          ...(triageResult?.Disposition !== undefined ? { Disposition: triageResult.Disposition } : {}),
          ...(triageResult?.EscalationReasons && triageResult.EscalationReasons.length > 0
            ? { EscalationReasons: [...triageResult.EscalationReasons] }
            : {}),
          SuggestedTags: [...suggestedTags],
          RuleTagsApplied: [...ruleTagsApplied],
          TriageCategoryForSource: triageCategoryForSource,
          ImportedSourceTags: importedTagsForCommit,
          MatchedRuleIDs: [...(effectiveRuleOutcome?.MatchedRuleIDs ?? [])],
          MatchedRuleNames: [...(effectiveRuleOutcome?.MatchedRuleNames ?? [])],
          ...(effectiveRuleOutcome ? { RuleOutcome: ToRuleEvaluationSnapshot(effectiveRuleOutcome) } : {}),
        };
        const corePatch: Record<string, unknown> = {
          triageCoreAppliedAt: new Date().toISOString(),
          triageCommittedState: nextCommittedState,
          ...(urgentReEntryIso ? { triageUrgentReEnteredAt: urgentReEntryIso } : {}),
        };
        const stamped = await this.persistMessageMetadataPatchInHeldTx(
          ctx.Provider,
          ctx.User,
          ctx.Message,
          freshMeta,
          corePatch,
          ctx.ThreadIsSharedNonOwner,
        );
        if (!stamped) {
          const markerErr = `failed to persist triageCoreAppliedAt marker on message '${ctx.Message.ID}' thread '${ctx.Thread.ID}'`;
          ctx.Errors.push(markerErr);
          throw new InboxCoreTransactionRollbackError(markerErr, 'CORE_SAVE_FAILED');
        }
        messageMutatedInCoreTx = true;
        // Astra R13-H10: Recheck cancellation strictly AFTER awaited marker persistence and BEFORE
        // returning from the transaction callback so a cancelled run rolls back instead of committing!
        if (ctx.AbortSignal?.aborted) {
          throw new InboxCoreTransactionRollbackError(
            `Inbox triage outcome application cancelled after persisting core marker on thread '${ctx.Thread.ID}'.`,
            'CORE_SAVE_FAILED',
            true,
          );
        }
        committedState = nextCommittedState;
        committedPromptRunId = nextCommittedState.PromptRunID;
      }
    };

    const restoreMessageMetadataForCompensation = async (): Promise<boolean> => {
      if (!ctx.Message) return true;
      const targetMeta = preTxMessageMetadataJson;
      try {
        if (ctx.ThreadIsSharedNonOwner) {
          const systemUser = await this.resolveSystemUser(ctx.Provider, ctx.User);
          const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
            StampRecordAsSystem<MJInboxMessageEntity>({
              EntityName: 'MJ: Inbox Messages',
              Key: ctx.Message!.PrimaryKey,
              Provider: ctx.Provider,
              Caller: ctx.User,
              Apply: (record) => {
                record.MetadataJSON = targetMeta;
              },
            }),
          );
          if (outcome === 'Stamped') {
            ctx.Message.MetadataJSON = targetMeta;
            return true;
          }
          return false;
        }
        ctx.Message.MetadataJSON = targetMeta;
        return await RunInInboxServerWriteScope(ctx.User.ID, ['MJ: Inbox Messages'], () => ctx.Message!.Save());
      } catch {
        return false;
      }
    };

    // Astra R13-H10: Keep non-transactional rollback compensation STRICTLY INSIDE BOTH held
    // serialization locks so no concurrent worker can interleave and get overwritten by a delayed restore!
    await withMessageMetadataLock(ctx.Provider, `thread-core::${ctx.Thread.ID}`, () =>
      withMessageMetadataLock(ctx.Provider, ctx.Message?.ID || 'unknown', async () => {
        try {
          await runInOptionalMessageMetadataTx(ctx.Provider, executeCoreMutationAtomically);
        } catch (err: unknown) {
          coreSaveFailed = true;
          if (err instanceof InboxCoreTransactionRollbackError) {
            coreRollbackReason = err.PendingReason;
            if (!ctx.Errors.includes(err.message)) {
              ctx.Errors.push(err.message);
            }
          } else {
            coreRollbackReason = 'CORE_SAVE_FAILED';
            ctx.Errors.push(err instanceof Error ? err.message : String(err));
          }
          committedState = null;
          committedIsVip = false;
          committedUrgentReEntered = false;
          if (ctx.Message && messageMutatedInCoreTx) {
            ctx.Message.MetadataJSON = preTxMessageMetadataJson;
            if (!SupportsInboxEntityTransactions(ctx.Provider)) {
              const msgRestored = await restoreMessageMetadataForCompensation();
              if (!msgRestored) {
                const msgRestoreErr = `Compensation restore failed for message '${ctx.Message.ID}' MetadataJSON after non-transactional core failure.`;
                LogError(`InboxService.applyIngestionTriageOutcome: ${msgRestoreErr}`);
                ctx.Errors.push(msgRestoreErr);
              }
            }
          }
          if (preTxThreadSnapshot) {
            applyThreadIngestionPatch(ctx.Thread, preTxThreadSnapshot);
            resolvedCategoryId = preTxThreadSnapshot.TriageCategoryID ?? null;
            resolvedCategoryName = null;
            resolvedPriority = preTxThreadSnapshot.TriagePriority ?? null;
            resolvedSummary = preTxThreadSnapshot.TriageSummary ?? null;
            resolvedNeedsReply = preTxThreadSnapshot.NeedsReply;
            ruleTagsApplied = [];
            suggestedTags = [];
            triageCategoryForSource = null;
            // Compensate on non-transactional providers INSIDE the held locks and verify restoration result.
            if (threadMutatedInCoreTx && !SupportsInboxEntityTransactions(ctx.Provider)) {
              try {
                const restored = await this.saveThreadForIngestion(
                  ctx.Provider,
                  ctx.User,
                  ctx.Thread,
                  ctx.ThreadIsSharedNonOwner,
                  preTxThreadSnapshot,
                );
                if (!restored.Success) {
                  const restoreErr = `Compensation restore failed for thread '${ctx.Thread.ID}': ${restored.ErrorMessage ?? 'Save returned false'}`;
                  LogError(`InboxService.applyIngestionTriageOutcome: ${restoreErr}`);
                  ctx.Errors.push(restoreErr);
                }
              } catch (restoreEx: unknown) {
                const restoreErr = `Compensation restore threw for thread '${ctx.Thread.ID}': ${restoreEx instanceof Error ? restoreEx.message : String(restoreEx)}`;
                LogError(`InboxService.applyIngestionTriageOutcome: ${restoreErr}`);
                ctx.Errors.push(restoreErr);
              }
            }
          }
        }
      }),
    );

    // M1 + Low 1 + Astra R8-M10 + Opus R12-L7, R13-M5: Derive already-handled escalation reasons across ALL
    // marker-bearing messages on the thread using `IsSharedGrant` (merging the freshly stamped `ctx.Message`
    // so `triageUrgentReEnteredAt` written in `corePatch` is always observed on retries and mock providers).
    const initialIsVip = Boolean(
      committedIsVip ||
        ctx.Input.IsVIPOverride ||
        ctx.Input.Context?.IsVIP ||
        matchesInboxVipIndicator(resolvedCategoryName, [
          ...(ctx.Input.ImportedSourceTags ?? []),
          ...ruleTagsApplied,
          ...suggestedTags,
        ]),
    );
    let escalationSourceRows: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON'>> = ctx.ThreadMessages;
    if (!coreSaveFailed && (resolvedPriority === 'Urgent' || initialIsVip)) {
      try {
        const dbEscalationRows = await this.loadThreadEscalationMetadataRows(
          ctx.Provider,
          ctx.User,
          ctx.Thread.ID,
          ctx.IsSharedGrant,
        );
        const mergedById = new UUIDMap<Pick<MJInboxMessageEntity, 'MetadataJSON'>>();
        for (const r of dbEscalationRows) {
          mergedById.Set(r.ID, r);
        }
        if (ctx.Message?.ID) {
          mergedById.Set(ctx.Message.ID, ctx.Message);
        }
        escalationSourceRows = Array.from(mergedById.Values());
      } catch {
        escalationSourceRows = ctx.ThreadMessages;
      }
    }
    const priorEscalatedReasons = this.extractPriorEscalationReasons(escalationSourceRows, priorPriority);
    const computeAlreadyEscalated = (isVip: boolean): boolean => {
      const neededReasons: InboxTriageEscalationReason[] = [];
      if (resolvedPriority === 'Urgent') neededReasons.push('Urgent');
      if (isVip) neededReasons.push('VIP');
      return neededReasons.length > 0 && neededReasons.every((r) => priorEscalatedReasons.includes(r));
    };

    const buildOutcome = (
      executedActions: InboxExecutedAutomationSummary[],
      provenance: InboxTriageProvenance | null,
      propagatedSourceTags: string[],
      metadataSaveFailed: boolean,
      retryablePendingReason?: InboxTriagePendingReason,
      pendingReleaseKeys: string[] = [],
      pendingReleaseTokens: Record<string, string> = {},
      completedAutomationKeys: string[] = [],
    ): InboxAppliedTriageOutcome => {
      const overallFailed = coreSaveFailed || metadataSaveFailed;
      return {
        Success: !overallFailed,
        ThreadID: ctx.Thread.ID,
        MessageID: ctx.Message?.ID ?? null,
        Priority: resolvedPriority,
        IsVIP: initialIsVip,
        PriorEscalatedReasons: priorEscalatedReasons,
        AlreadyEscalated: computeAlreadyEscalated(initialIsVip),
        CategoryID: resolvedCategoryId,
        CategoryName: resolvedCategoryName,
        Summary: resolvedSummary,
        NeedsReply: resolvedNeedsReply,
        SuggestedTags: suggestedTags,
        RuleTagsApplied: ruleTagsApplied,
        PromptRunID: committedPromptRunId ?? triageResult?.PromptRunID ?? null,
        Provenance: provenance,
        ExecutedActions: executedActions,
        PropagatedSourceTags: propagatedSourceTags,
        Errors: ctx.Errors,
        ...(retryablePendingReason ? { RetryablePendingReason: retryablePendingReason } : {}),
        ...(pendingReleaseKeys.length > 0
          ? {
              PendingReleaseAutomationKeys: [...pendingReleaseKeys],
              ...(Object.keys(pendingReleaseTokens).length > 0
                ? { PendingReleaseAutomationTokens: { ...pendingReleaseTokens } }
                : {}),
            }
          : {}),
        ...(completedAutomationKeys.length > 0
          ? { CompletedAutomationKeys: [...completedAutomationKeys] }
          : {}),
        ...(overallFailed
          ? {
              ErrorMessage:
                ctx.Errors[0] ?? 'Failed to persist triage updates or idempotency metadata onto thread.',
            }
          : {}),
      };
    };

    // Astra R5-H15: Do NOT pre-publish an optimistic `Success: true` AppliedOutcome before
    // mandatory idempotency reservations and provenance persistence finish — if Step 5 throws or
    // times out mid-execution, InboxTriageWorkflowRunner MUST observe incomplete Step 5 and fail closed!
    const activeScope = matchActiveTriageScopeForService(ctx.Provider, ctx.User, ctx.Thread.ID);
    const urgentReEntered =
      !coreSaveFailed &&
      (committedUrgentReEntered || (priorPriority !== 'Urgent' && resolvedPriority === 'Urgent'));
    const workflowExecution =
      coreSaveFailed || ctx.AbortSignal?.aborted
        ? {
            ExecutedActions: [] as InboxExecutedAutomationSummary[],
            NextAutomationKeys: null as string[] | null,
            ExpectedAutomationKeys: [] as string[],
            CompletedAutomationKeys: [] as string[],
            PersistenceFailed: false,
            TransientPreEffectFailure: false,
            PendingReleaseKeys: [] as string[],
            PendingReleaseTokens: {} as Record<string, string>,
            Aborted: Boolean(ctx.AbortSignal?.aborted),
          }
        : await this.executeCompiledWorkflowActionsInInitiatingFrame(ctx, effectiveRuleOutcome);
    if (workflowExecution.PersistenceFailed) {
      ctx.Errors.push(
        `failed to persist idempotency reservation before executing compiled rule automations on message '${ctx.Message?.ID ?? ''}'`,
      );
    }
    if (workflowExecution.Aborted && !coreSaveFailed) {
      ctx.Errors.push(
        `Inbox triage automation dispatch cancelled by AbortSignal on message '${ctx.Message?.ID ?? ''}'`,
      );
    }
    const skipRedundantTagsOnRetry = alreadyCoreApplied && alreadyHadCompletedProvenance && alreadyHadCompletedTags;
    const hasTagWork =
      ruleTagsApplied.length > 0 || suggestedTags.length > 0 || Boolean(triageCategoryForSource);
    const lateAbortBeforeTags = Boolean(ctx.AbortSignal?.aborted) && hasTagWork && !skipRedundantTagsOnRetry;
    const preservePending =
      workflowExecution.PersistenceFailed ||
      workflowExecution.TransientPreEffectFailure ||
      workflowExecution.PendingReleaseKeys.length > 0 ||
      workflowExecution.Aborted ||
      lateAbortBeforeTags;
    // Astra R13-M12 / Opus R13-L5: Even when a later automation fails reservation/release or aborts,
    // persist completed automation history and pending-release reconciliation keys BEFORE returning
    // (with preservePending=true so triagePendingReason remains armed and tags remain gated).
    const shouldPersistPartialOrFullProvenance =
      !coreSaveFailed &&
      (workflowExecution.ExecutedActions.length > 0 ||
        workflowExecution.CompletedAutomationKeys.length > 0 ||
        workflowExecution.ExpectedAutomationKeys.length > 0 ||
        workflowExecution.PendingReleaseKeys.length > 0 ||
        (!workflowExecution.PersistenceFailed && !workflowExecution.Aborted));
    const provenanceRes = !shouldPersistPartialOrFullProvenance
      ? { Provenance: null, Persisted: true, HasInFlightUncompletedAutomation: false }
      : await this.persistIngestionTriageProvenance(
          ctx,
          effectiveRuleOutcome,
          triageResult,
          workflowExecution,
          urgentReEntered,
          preservePending,
          committedState,
          alreadyCoreApplied,
        );
    const metadataSaveFailed =
      workflowExecution.PersistenceFailed || !provenanceRes.Persisted || workflowExecution.Aborted;
    // Astra R5-H14, R6-M14, R12-M13, R13-M12, R15-M23 / Opus R6-L2, R15-M17, R15-M18, R16-L4: Gate ALL
    // native rule & AI tag writes + source tag mirror on core save, metadata/provenance save, and
    // zero in-flight uncompleted automations. Retry unfinished tag work cleanly without repeating core triage!
    let tagMirrorRes: {
      PropagatedSourceTags: string[];
      AppliedRuleTags: string[];
      AppliedSuggestedTags: string[];
      TagsIncomplete: boolean;
    };
    if (
      coreSaveFailed ||
      metadataSaveFailed ||
      provenanceRes.HasInFlightUncompletedAutomation ||
      skipRedundantTagsOnRetry
    ) {
      tagMirrorRes = {
        PropagatedSourceTags: [] as string[],
        AppliedRuleTags: skipRedundantTagsOnRetry ? [...ruleTagsApplied] : ([] as string[]),
        AppliedSuggestedTags: skipRedundantTagsOnRetry ? [...suggestedTags] : ([] as string[]),
        TagsIncomplete: false,
      };
    } else if (ctx.AbortSignal?.aborted) {
      tagMirrorRes = {
        PropagatedSourceTags: [] as string[],
        AppliedRuleTags: [] as string[],
        AppliedSuggestedTags: [] as string[],
        TagsIncomplete: hasTagWork,
      };
    } else {
      tagMirrorRes = await this.applyAndMirrorIngestionTags(ctx, {
        SuggestedTags: suggestedTags,
        RuleTagsApplied: ruleTagsApplied,
        TriageCategoryForSource: triageCategoryForSource,
      });
    }
    ruleTagsApplied = tagMirrorRes.AppliedRuleTags;
    suggestedTags = tagMirrorRes.AppliedSuggestedTags;
    if (!coreSaveFailed && !metadataSaveFailed && !provenanceRes.HasInFlightUncompletedAutomation && ctx.Message) {
      if (tagMirrorRes.TagsIncomplete) {
        await this.persistMessageMetadataJson(
          ctx.Provider,
          ctx.User,
          ctx.Message,
          {
            triageTagsIncomplete: true,
            triagePendingReason: 'TAG_APPLY_INCOMPLETE',
            triagePendingAt: new Date().toISOString(),
          },
          ctx.ThreadIsSharedNonOwner,
        ).catch(() => false);
      } else if (!skipRedundantTagsOnRetry && hasTagWork) {
        await this.persistMessageMetadataJson(
          ctx.Provider,
          ctx.User,
          ctx.Message,
          {
            triageTagsCompleteAt: new Date().toISOString(),
            triageTagsIncomplete: undefined,
          },
          ctx.ThreadIsSharedNonOwner,
        ).catch(() => false);
      }
    }

    const retryablePendingReason: InboxTriagePendingReason | undefined =
      coreRollbackReason ??
      (coreSaveFailed
        ? 'CORE_SAVE_FAILED'
        : workflowExecution.PersistenceFailed
          ? 'RESERVATION_PERSIST_FAILED'
          : workflowExecution.TransientPreEffectFailure ||
              workflowExecution.Aborted ||
              provenanceRes.HasInFlightUncompletedAutomation
            ? 'AUTOMATION_PRE_EFFECT_FAILED'
            : !provenanceRes.Persisted
              ? 'RESERVATION_PERSIST_FAILED'
              : tagMirrorRes.TagsIncomplete
                ? 'TAG_APPLY_INCOMPLETE'
                : undefined);
    const finalOutcome = buildOutcome(
      workflowExecution.ExecutedActions,
      !metadataSaveFailed && provenanceRes.Persisted ? provenanceRes.Provenance : null,
      tagMirrorRes.PropagatedSourceTags,
      metadataSaveFailed,
      retryablePendingReason,
      workflowExecution.PendingReleaseKeys,
      workflowExecution.PendingReleaseTokens,
      workflowExecution.CompletedAutomationKeys,
    );
    if (activeScope) {
      activeScope.State.AppliedOutcome = finalOutcome;
    }
    return finalOutcome;
  }

  private async checkNewerTriagedMessageOnThread(
    ctx: IngestionTriageApplyContext,
  ): Promise<{ readonly Superseded: boolean; readonly QueryFailed: boolean }> {
    const targetMsg = ctx.Message;
    if (!targetMsg) {
      return { Superseded: false, QueryFailed: false };
    }
    // Opus R12-L7: Shared-account owners ALSO need system-user read visibility for org-shared messages.
    const readUser = ctx.IsSharedGrant
      ? await this.resolveSystemUser(ctx.Provider, ctx.User)
      : ctx.User;
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    type TriagedRow = Pick<
      MJInboxMessageEntity,
      'ID' | 'AccountID' | 'ThreadID' | 'SentAt' | 'ReceivedAt' | '__mj_CreatedAt' | 'IsDraft' | 'OutboxState' | 'MetadataJSON'
    >;
    let dbRows: TriagedRow[];
    try {
      const res = await rv.RunView<TriagedRow>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ID', 'AccountID', 'ThreadID', 'SentAt', 'ReceivedAt', '__mj_CreatedAt', 'IsDraft', 'OutboxState', 'MetadataJSON'],
          ExtraFilter: `ThreadID = '${EscapeSQLString(ctx.Thread.ID)}' AND (MetadataJSON LIKE '%triageProvenance%' OR MetadataJSON LIKE '%triageCoreAppliedAt%')`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        readUser,
      );
      if (!res.Success) {
        ctx.Errors.push(
          `Failed verifying newer triaged messages on thread '${ctx.Thread.ID}': ${res.ErrorMessage ?? 'unknown error'}`,
        );
        return { Superseded: false, QueryFailed: true };
      }
      dbRows = Array.isArray(res.Results) ? res.Results : [];
    } catch (err: unknown) {
      ctx.Errors.push(
        `Failed verifying newer triaged messages on thread '${ctx.Thread.ID}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return { Superseded: false, QueryFailed: true };
    }

    const combinedById = new UUIDMap<TriagedRow>();
    for (const m of ctx.ThreadMessages) {
      combinedById.Set(m.ID, m);
    }
    for (const m of dbRows) {
      combinedById.Set(m.ID, m);
    }
    if (!combinedById.Has(targetMsg.ID)) {
      combinedById.Set(targetMsg.ID, targetMsg);
    }

    const ordered = sortMessagesByEffectiveTime(
      Array.from(combinedById.Values()).filter(
        (m) => !m.IsDraft && m.OutboxState !== 'Cancelled',
      ) as MJInboxMessageEntity[],
    );
    const targetIdx = ordered.findIndex((m) => UUIDsEqual(m.ID, targetMsg.ID));
    if (targetIdx < 0 || targetIdx >= ordered.length - 1) {
      return { Superseded: false, QueryFailed: false };
    }
    for (let i = targetIdx + 1; i < ordered.length; i++) {
      const newer = ordered[i];
      if (!newer.MetadataJSON) continue;
      try {
        const parsed = JSON.parse(newer.MetadataJSON) as Record<string, unknown>;
        // Astra R12-M11: A committed `triageCoreAppliedAt` marker is UNCONDITIONAL supersession
        // evidence regardless of any lingering pending retry reason from earlier attempts.
        if (typeof parsed['triageCoreAppliedAt'] === 'string' && parsed['triageCoreAppliedAt'].trim().length > 0) {
          return { Superseded: true, QueryFailed: false };
        }
        // Apply pending-reason exceptions ONLY to legacy `triageProvenance` records lacking `triageCoreAppliedAt`.
        if (
          parsed['triageProvenance'] &&
          parsed['triagePendingReason'] !== 'RULE_LOAD_FAILED' &&
          parsed['triagePendingReason'] !== 'SUPERSESSION_CHECK_FAILED'
        ) {
          return { Superseded: true, QueryFailed: false };
        }
      } catch {
        // Ignore malformed MetadataJSON
      }
    }
    return { Superseded: false, QueryFailed: false };
  }

  /**
   * Loads ALL escalation-marker / lease / urgent-reset metadata rows on a thread without any
   * 200-message truncation (Astra R8-M10) while projecting `AccountID` so `#8324` multi-account
   * binding enforcement retains every accessible row (Opus R9-#1 / Astra R9-M8).
   */
  private async loadThreadEscalationMetadataRows(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    isSharedGrant: boolean,
  ): Promise<Array<Pick<MJInboxMessageEntity, 'ID' | 'ThreadID' | 'AccountID' | 'MetadataJSON'>>> {
    const readUser = isSharedGrant ? await this.resolveSystemUser(provider, user) : user;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJInboxMessageEntity, 'ID' | 'ThreadID' | 'AccountID' | 'MetadataJSON'>>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID', 'ThreadID', 'AccountID', 'MetadataJSON'],
        ExtraFilter:
          `ThreadID = '${EscapeSQLString(threadId)}' AND ` +
          `(MetadataJSON LIKE '%triageEscalation%' OR MetadataJSON LIKE '%triageUrgentReEnteredAt%')`,
        IgnoreMaxRows: true,
        BypassCache: true,
        ResultType: 'simple',
      },
      readUser,
    );
    if (!res.Success) {
      throw new Error(
        `InboxService.loadThreadEscalationMetadataRows failed for thread '${threadId}': ${res.ErrorMessage ?? 'unknown error'}`,
      );
    }
    return res.Results ?? [];
  }

  private extractPriorEscalationState(
    messages: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON'>>,
    priorPriority: MJInboxThreadEntity['TriagePriority'] | null,
  ): { Reasons: InboxTriageEscalationReason[]; LatestUrgentReEntryMs: number } {
    let latestUrgentReEntryMs = 0;
    const markers: Array<{ HandledAtMs: number; UrgentGenerationMs: number; Reasons: ReadonlyArray<unknown> }> = [];

    for (const msg of messages) {
      if (!msg.MetadataJSON) continue;
      try {
        const parsed: unknown = JSON.parse(msg.MetadataJSON);
        if (!parsed || typeof parsed !== 'object') continue;
        const record = parsed as Record<string, unknown>;
        const resetIso = record['triageUrgentReEnteredAt'];
        if (typeof resetIso === 'string') {
          const ms = Date.parse(resetIso);
          if (!Number.isNaN(ms) && ms > latestUrgentReEntryMs) {
            latestUrgentReEntryMs = ms;
          }
        }
        const marker = record['triageEscalation'];
        if (!marker || typeof marker !== 'object') continue;
        const markerRec = marker as Record<string, unknown>;
        const rawReasons = markerRec['Reasons'];
        if (!Array.isArray(rawReasons)) continue;
        const handledMs =
          typeof markerRec['HandledAt'] === 'string' ? Date.parse(markerRec['HandledAt']) : 0;
        const safeHandledMs = Number.isNaN(handledMs) ? 0 : handledMs;
        const rawUrgentGen = markerRec['UrgentGenerationMs'];
        const urgentGenMs =
          typeof rawUrgentGen === 'number' && Number.isFinite(rawUrgentGen)
            ? rawUrgentGen
            : safeHandledMs;
        markers.push({
          HandledAtMs: safeHandledMs,
          UrgentGenerationMs: urgentGenMs,
          Reasons: rawReasons,
        });
      } catch {
        // Ignore malformed MetadataJSON entries
      }
    }

    const found = new Set<InboxTriageEscalationReason>();
    for (const entry of markers) {
      for (const r of entry.Reasons) {
        if (r === 'Urgent' && priorPriority === 'Urgent' && entry.UrgentGenerationMs >= latestUrgentReEntryMs) {
          found.add('Urgent');
        } else if (r === 'VIP') {
          found.add('VIP');
        }
      }
    }
    return { Reasons: [...found], LatestUrgentReEntryMs: latestUrgentReEntryMs };
  }

  private extractPriorEscalationReasons(
    messages: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON'>>,
    priorPriority: MJInboxThreadEntity['TriagePriority'] | null,
  ): InboxTriageEscalationReason[] {
    return this.extractPriorEscalationState(messages, priorPriority).Reasons;
  }

  /**
   * 100% READ-ONLY dry-run replay of a proposed triage plan (`ProposedRules` and/or `ProposedSteeringText`)
   * over the calling principal's last `SampleSize` (1..50, default 20) accessible threads.
   * Performs ZERO database writes and ZERO channel-provider API calls.
   */
  public async SimulateTriagePlan(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxSimulateTriagePlanInput,
  ): Promise<InboxTriageSimulationResult> {
    const sampleSize = ClampSimulationSampleSize(input.SampleSize);
    const rv = RunView.FromMetadataProvider(provider);
    const listRes = await this.ListThreads(provider, user, {
      Limit: sampleSize,
      TrustedAgentID: input.TrustedAgentID,
    });
    if (listRes.ErrorCode === 'AGENT_NOT_BOUND' && listRes.BindingDenial) {
      return {
        Success: false,
        EvaluatedThreadCount: 0,
        ChangedThreadCount: 0,
        Threads: [],
        Warnings: [],
        ErrorCode: listRes.ErrorCode,
        ErrorMessage: listRes.ErrorMessage,
        BindingDenial: listRes.BindingDenial,
      };
    }
    const [rulesRes, personalPolicy, orgPolicy, userSettings] = await Promise.all([
      rv.RunView<InboxRuleRecord>(
        { EntityName: 'MJ: Inbox Rules', ExtraFilter: 'IsActive = 1', ResultType: 'simple' },
        user,
      ),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
      LoadAndResolveOrgInboxPolicy(provider, user),
      this.LoadUserInboxSettings(provider, user),
    ]);

    // Astra R4-H7: Never silently translate a failed rule query into an empty rule set!
    if (!rulesRes.Success) {
      return {
        Success: false,
        EvaluatedThreadCount: 0,
        ChangedThreadCount: 0,
        Threads: [],
        Warnings: [],
        ErrorCode: 'RULE_LOAD_FAILED',
        ErrorMessage: `Failed to load active MJ: Inbox Rules for simulation: ${rulesRes.ErrorMessage ?? 'unknown error'}`,
      };
    }

    const existingRules = rulesRes.Results ?? [];
    const currentSteering = userSettings?.Triage.SteeringInstructions.trim() || null;
    const merged = MergeProposedRulesForSimulation(
      existingRules,
      input.ProposedRules,
      Boolean(input.ReplaceUserRules),
    );
    const warnings: string[] = [...merged.Warnings];
    if (!personalPolicy.EffectivePolicy.AllowAutoDisposition) {
      warnings.push('Auto-disposition (Archive/Snooze/Collapse from AI) is disabled by Organization governance policy.');
    }
    if (!personalPolicy.EffectivePolicy.AllowAutoWorkflows) {
      warnings.push('Automated workflows are disabled by effective governance policy.');
    }

    const summaryByThread = new UUIDMap<InboxThreadSummary>();
    for (const s of listRes.ThreadSummaries) {
      summaryByThread.Set(s.ThreadID, s);
    }

    const userRoleNames = user.UserRoles?.map((r) => r.Role) ?? [];
    const proposedSteering =
      input.ProposedSteeringText !== undefined ? input.ProposedSteeringText : currentSteering;
    const includeAI = Boolean(input.IncludeAITriage);

    const threadIds = listRes.Threads.map((t) => t.ID);
    const [latestMsgByThread, entityLinksByThread] = await Promise.all([
      this.loadLatestMessagesForThreadsReadOnly(provider, user, threadIds),
      threadIds.length > 0
        ? rv
            .RunView<
              Pick<MJInboxEntityLinkEntity, 'ThreadID' | 'TargetEntityID' | 'TargetEntity' | 'TargetDisplayName' | 'State'>
            >(
              {
                EntityName: 'MJ: Inbox Entity Links',
                Fields: ['ThreadID', 'TargetEntityID', 'TargetEntity', 'TargetDisplayName', 'State'],
                ExtraFilter: `ThreadID IN (${threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
                ResultType: 'simple',
              },
              user,
            )
            .then((res) => {
              const map = new UUIDMap<
                Array<Pick<MJInboxEntityLinkEntity, 'TargetEntityID' | 'TargetEntity' | 'TargetDisplayName' | 'State'>>
              >();
              if (res.Success) {
                for (const link of res.Results ?? []) {
                  const list = map.Get(link.ThreadID) ?? [];
                  list.push(link);
                  map.Set(link.ThreadID, list);
                }
              }
              return map;
            })
        : Promise.resolve(
            new UUIDMap<
              Array<Pick<MJInboxEntityLinkEntity, 'TargetEntityID' | 'TargetEntity' | 'TargetDisplayName' | 'State'>>
            >(),
          ),
    ]);
    const accountCache = new UUIDMap<MJInboxAccountEntity | null>();

    const evaluateThread = async (thread: MJInboxThreadEntity): Promise<InboxSimulatedThreadDiff> => {
      const summary = summaryByThread.Get(thread.ID);
      const latestMsg = latestMsgByThread.Get(thread.ID) ?? null;
      let account = accountCache.Get(thread.AccountID);
      if (account === undefined) {
        account = await this.loadAccount(provider, user, thread.AccountID);
        accountCache.Set(thread.AccountID, account);
      }
      const isOrgShared = account?.AccountScope === 'Org Shared';
      // Astra R4-M9: Use the account-specific effective policy (Org policy for Org Shared accounts,
      // full user policy for personal accounts) and treat IncludeAITriage strictly as an opt-in
      // without overriding EnableAITriage: false!
      const accountPolicy = isOrgShared ? orgPolicy : personalPolicy;
      const channelKind = summary?.SourceChannelKind ?? latestMsg?.SourceChannelKind ?? 'Email';
      const sender = latestMsg?.SenderAddress ?? summary?.SenderAddress ?? '';
      const subject = latestMsg?.Subject ?? thread.Subject ?? '(No subject)';
      const evalInput = {
        SenderAddress: sender,
        RecipientAddresses: ExtractRecipientAddressStrings(latestMsg?.RecipientsJSON),
        Subject: subject,
        ChannelKind: channelKind,
        IsExternalAudience: thread.IsExternalAudience,
        Direction: latestMsg?.Direction ?? ('Inbound' as const),
        HasAttachments: HasNonEmptyAttachments(latestMsg?.AttachmentsJSON),
        AccountID: thread.AccountID,
        UserRoleNames: userRoleNames,
      };

      const applicableBefore = existingRules.filter(
        (r) => !isOrgShared || r.Scope === 'Org Lock' || r.Scope === 'Org Default',
      );
      const applicableAfter = merged.Rules.filter(
        (r) => !isOrgShared || r.Scope === 'Org Lock' || r.Scope === 'Org Default',
      );

      const beforeRules = EvaluateDeterministicRules(applicableBefore, evalInput);
      const afterRules = EvaluateDeterministicRules(applicableAfter, evalInput);

      const baseTags = summary?.Tags ?? [];
      const beforeState = buildSimulatedStateFromRuleOutcome(thread, baseTags, beforeRules);
      const afterState = buildSimulatedStateFromRuleOutcome(thread, baseTags, afterRules);

      const proposedActions: string[] = [];
      if (afterRules.Archive) proposedActions.push('Archive');
      if (afterRules.MarkRead) proposedActions.push('MarkRead');
      if (afterRules.Collapse) proposedActions.push('Collapse');
      if (afterRules.SnoozeUntil) proposedActions.push('Snooze');
      for (const pa of afterRules.ProviderActions) {
        proposedActions.push(`ProviderAction:${pa.ActionKey ?? pa.SemanticAlias ?? 'unknown'}`);
      }
      for (const ta of afterRules.TriggerActions) {
        proposedActions.push(`MJAction:${ta.ActionID}`);
      }
      for (const ag of afterRules.TriggerAgents) {
        proposedActions.push(`FlowAgent:${ag.AgentID}`);
      }

      // Astra R4-M9 / Opus R4-L8: Share the exact production skip policy, Tier 2 routing context
      // (VIP, user/rule SmartOverride, custom prompt, existing summary), and entity context!
      const resolvedEntityContext = this.buildTriageEntityContextLabels(
        provider,
        entityLinksByThread.Get(thread.ID) ?? [],
      );
      const afterSnapshot = ToRuleEvaluationSnapshot(afterRules);
      const simTriageContext: InboxLoadedTriageContext = {
        ThreadID: thread.ID,
        AccountID: thread.AccountID,
        MessageID: latestMsg?.ID ?? null,
        TriggerSource: 'Ingestion',
        Subject: subject,
        Snippet: thread.Snippet ?? null,
        SenderName: latestMsg?.SenderName ?? summary?.SenderName ?? null,
        SenderAddress: sender,
        RecipientAddresses: evalInput.RecipientAddresses,
        BodyText: latestMsg?.BodyPlainText ?? thread.Snippet ?? subject,
        ChannelKind: channelKind,
        IsExternalAudience: thread.IsExternalAudience,
        Direction: evalInput.Direction,
        HasAttachments: evalInput.HasAttachments,
        IsOrgShared: isOrgShared,
        IsSharedGrant: false,
        IsSharedNonOwner: false,
        ExistingCollapsedCount: thread.CollapsedCount ?? 0,
        ExistingTriageSummary: thread.TriageSummary ?? null,
        ActiveRules: applicableAfter,
        ResolvedPolicy: accountPolicy,
        UserSettings: isOrgShared ? null : userSettings,
        UserTriageSteering: isOrgShared ? null : (proposedSteering?.trim() || null),
        ResolvedEntityContext: resolvedEntityContext,
        DeclaredProviderActions: [],
        UserRoleNames: userRoleNames,
        ImportedSourceTags: [...baseTags],
        IsVIP: false,
      };
      const skipPolicy = ResolveAuthoritativeTriageSkipPolicy('Ingestion', simTriageContext, afterSnapshot);
      if (includeAI && !skipPolicy.SkipAI) {
        // Astra R5-M6: Reuse the exact shared Tier 2 input builder, Tier 2/3 selection rule, and
        // validated disposition resolver used by production ingestion so dry-run previews never drift!
        const fastDecisionMode = accountPolicy.EffectivePolicy.FastDecisionMode ?? 'Active';
        const smartOverride = accountPolicy.EffectivePolicy.AllowSmartModelOverride
          ? BuildTriageSmartOverrideOptions(afterSnapshot, simTriageContext.UserSettings)
          : null;
        let fastDecision: InboxFastDecisionResult | null = null;
        let fastBaseline: InboxTriageResult | null = null;
        let needsDeepLLM = fastDecisionMode !== 'Active';

        if (fastDecisionMode !== 'Off') {
          fastDecision = await this.AIService.EvaluateFastDecision(
            provider,
            user,
            accountPolicy,
            BuildTier2FastDecisionInput({
              TriageContext: simTriageContext,
              RuleOutcome: afterSnapshot,
              TriggerSource: 'Ingestion',
              ShadowMode: fastDecisionMode === 'Shadow',
            }),
          );
          if (fastDecision.Succeeded && fastDecisionMode === 'Active') {
            fastBaseline = FastDecisionToTriageResult(fastDecision);
          }
          // Opus R6-L1: Reuse the exact shared locked-priority / locked-category Tier 2 escalation evaluator!
          const simEscalation = fastDecision.Skipped
            ? { NeedsDeepLLM: false }
            : EvaluateTier2FastDecisionEscalationForContext({
                TriageContext: simTriageContext,
                RuleOutcome: afterSnapshot,
                Decision: fastDecision,
                TriggerSource: 'Ingestion',
                FastDecisionMode: fastDecisionMode,
              });
          needsDeepLLM = fastDecisionMode === 'Shadow' ? true : simEscalation.NeedsDeepLLM;
        }

        let primaryTriage: InboxTriageResult | null = fastBaseline;
        if (needsDeepLLM) {
          primaryTriage = await this.AIService.TriageMessage(provider, user, accountPolicy, {
            ChannelKind: channelKind,
            IsExternalAudience: thread.IsExternalAudience,
            SenderName: simTriageContext.SenderName,
            SenderAddress: sender,
            Subject: subject,
            BodyText: simTriageContext.BodyText,
            OrgOnly: isOrgShared,
            UserTriagePreferences: simTriageContext.UserTriageSteering,
            ResolvedEntityContext: resolvedEntityContext,
            SmartOverride: smartOverride,
            FastDecisionBaseline: fastDecision,
          });
        }
        const aiRes = SelectEffectiveTriageResultForPersistence({
          Primary: primaryTriage,
          FastDecisionBaseline: fastBaseline,
          TriggerSource: 'Ingestion',
        });
        if (aiRes && !aiRes.Skipped && !aiRes.ErrorMessage) {
          if (aiRes.CategoryName && !afterRules.CategoryLocked) {
            afterState.CategoryName = aiRes.CategoryName;
          }
          if (aiRes.Priority && !afterRules.PriorityLocked) {
            afterState.Priority = aiRes.Priority;
          }
          if (aiRes.NeedsReply !== undefined) {
            afterState.NeedsReply = aiRes.NeedsReply;
          }
          if (aiRes.SuggestedTags.length > 0) {
            afterState.Tags = ComputeMergedSourceTags(afterState.Tags, aiRes.SuggestedTags, 'add');
          }
          if (aiRes.Disposition && accountPolicy.EffectivePolicy.AllowAutoDisposition) {
            // Astra R7-L7: Only record effective disposition after rule precedence & policy checks
            // so suppressed AI suggestions do not inflate ChangedThreadCount!
            const resolvedDisp = ResolveValidatedTriageDisposition(aiRes, afterRules);
            if (resolvedDisp) {
              afterState.Disposition = resolvedDisp.Kind;
              if (resolvedDisp.Kind === 'Archive') afterState.Status = 'Archived';
              else if (resolvedDisp.Kind === 'Snooze') afterState.Status = 'Snoozed';
              else if (resolvedDisp.Kind === 'Collapse') afterState.Collapsed = true;
            }
          }
        }
      }

      const changed = !simulatedStatesEqual(beforeState, afterState);
      return {
        ThreadID: thread.ID,
        Subject: subject,
        Sender: sender || summary?.SenderName || 'Unknown',
        Changed: changed,
        Before: beforeState,
        After: afterState,
        MatchedRuleNames: afterRules.MatchedRuleNames,
        ProposedActions: proposedActions,
        WouldSkipAI: skipPolicy.SkipAI,
      };
    };

    const diffs = await RunWithBoundedConcurrency(
      listRes.Threads,
      includeAI ? SIMULATION_AI_CONCURRENCY : 8,
      (thread) => evaluateThread(thread),
    );
    const changedCount = diffs.filter((d) => d.Changed).length;

    return {
      Success: true,
      EvaluatedThreadCount: diffs.length,
      ChangedThreadCount: changedCount,
      Threads: diffs,
      Warnings: warnings,
    };
  }

  /**
   * Fail-closed binding check for user-wide Inbox mutations (e.g. `ApplyTriagePlan` and
   * `RollbackTriagePlan`) that write personal rules or AI steering affecting ALL of the user's
   * accounts. Unlike `evaluateAgentListScope` (which allows scoped reads when at least one OAuth
   * account is bound), user-wide rule/steering mutations require ZERO unbound OAuth accounts so
   * a partially bound agent cannot write archive/move rules that mutate unbound OAuth accounts.
   */
  public async CheckAgentFullInboxBinding(
    provider: IMetadataProvider,
    user: UserInfo,
    trustedAgentId?: string | null,
  ): Promise<{ Allowed: true } | { Allowed: false; Denial: InboxAgentBindingDenial }> {
    const normalizedAgent = trustedAgentId?.trim() || null;
    if (!normalizedAgent) {
      return { Allowed: true };
    }
    try {
      const resolved = await ResolveAgentAccessibleInboxAccounts(provider, user, normalizedAgent);
      if (resolved.UnboundConnectedAccounts.length > 0) {
        return {
          Allowed: false,
          Denial: BuildAgentBindingDenial(normalizedAgent, resolved.UnboundConnectedAccounts),
        };
      }
      return { Allowed: true };
    } catch (err) {
      if (err instanceof AgentInboxBindingError) {
        return { Allowed: false, Denial: err.Denial };
      }
      throw err;
    }
  }

  /**
   * Persist a rollback snapshot of the caller's current personal rules + steering under
   * `MJ: User Settings` (`Inbox/TriagePlanSnapshots`, keeping last 10 snapshots), then apply
   * the proposed user rules and/or personal AI steering in one coordinated operation.
   */
  public async ApplyTriagePlan(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxApplyTriagePlanInput,
  ): Promise<InboxApplyTriagePlanResult> {
    const fullBinding = await this.CheckAgentFullInboxBinding(provider, user, input.TrustedAgentID);
    if (fullBinding.Allowed === false) {
      return {
        Success: false,
        CreatedRuleIDs: [],
        UpdatedRuleIDs: [],
        UpdatedSteering: false,
        ErrorCode: fullBinding.Denial.ErrorCode,
        ErrorMessage: fullBinding.Denial.ErrorMessage,
        BindingDenial: fullBinding.Denial,
      };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const [existingUserRulesRes, priorSteering, existingSnapshotsRaw] = await Promise.all([
      rv.RunView<MJInboxRuleEntity>(
        {
          EntityName: 'MJ: Inbox Rules',
          ExtraFilter: `Scope = 'User' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
          OrderBy: 'Priority ASC, Name ASC',
          ResultType: 'entity_object',
        },
        user,
      ),
      this.loadUserTriageSteering(provider, user),
      this.loadUserSettingRawValue(provider, user, INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY),
    ]);

    const existingUserRules = existingUserRulesRes.Success ? existingUserRulesRes.Results : [];
    const priorRules: InboxPriorRuleSnapshot[] = existingUserRules.map((r) => ({
      ID: r.ID,
      Name: r.Name,
      Description: r.Description ?? null,
      Scope: r.Scope,
      Priority: r.Priority,
      ConditionsJSON: r.ConditionsJSON,
      ActionsJSON: r.ActionsJSON,
      IsActive: r.IsActive,
    }));

    const createdRuleIDs: string[] = [];
    const updatedRuleIDs: string[] = [];
    const updatedRuleIdSet = new UUIDSet();
    const existingUserRuleIdSet = new UUIDSet(existingUserRules.map((r) => r.ID));
    const proposedList = input.ProposedRules ?? [];

    if (input.ReplaceUserRules) {
      const keepIds = new UUIDSet(
        proposedList.map((p) => p.ID).filter((id): id is string => Boolean(id && id.trim())),
      );
      for (const existing of existingUserRules) {
        if (existing.IsActive && !keepIds.Has(existing.ID)) {
          const paused = await this.SaveRule(provider, user, {
            RuleID: existing.ID,
            Name: existing.Name,
            Description: existing.Description ?? undefined,
            Scope: 'User',
            Priority: existing.Priority,
            ConditionsJSON: existing.ConditionsJSON,
            ActionsJSON: existing.ActionsJSON,
            IsActive: false,
          });
          if (!paused.Success) {
            return {
              Success: false,
              CreatedRuleIDs: createdRuleIDs,
              UpdatedRuleIDs: updatedRuleIDs,
              UpdatedSteering: false,
              ErrorMessage: paused.ErrorMessage ?? `Failed to pause existing rule '${existing.Name}'.`,
            };
          }
          if (!updatedRuleIdSet.Has(existing.ID)) {
            updatedRuleIdSet.Add(existing.ID);
            updatedRuleIDs.push(existing.ID);
          }
        }
      }
    }

    for (const spec of proposedList) {
      const isUpdate = Boolean(spec.ID && existingUserRuleIdSet.Has(spec.ID));
      const saveRes = await this.SaveRule(provider, user, {
        ...(isUpdate ? { RuleID: spec.ID } : {}),
        Name: spec.Name,
        Description: spec.Description,
        Scope: 'User',
        Priority: spec.Priority,
        ConditionsJSON: spec.ConditionsJSON,
        ActionsJSON: spec.ActionsJSON,
        IsActive: spec.IsActive ?? true,
      });
      if (!saveRes.Success || !saveRes.RuleID) {
        return {
          Success: false,
          CreatedRuleIDs: createdRuleIDs,
          UpdatedRuleIDs: updatedRuleIDs,
          UpdatedSteering: false,
          ErrorMessage: saveRes.ErrorMessage ?? `Failed to apply rule '${spec.Name}'.`,
        };
      }
      if (isUpdate) {
        if (!updatedRuleIdSet.Has(saveRes.RuleID)) {
          updatedRuleIdSet.Add(saveRes.RuleID);
          updatedRuleIDs.push(saveRes.RuleID);
        }
      } else {
        createdRuleIDs.push(saveRes.RuleID);
      }
    }

    let updatedSteering = false;
    if (input.ProposedSteeringText !== undefined) {
      // Opus R5-M11: Normalize plain-text steering at rest (bounds length + strips control chars)
      // without HTML-entity-escaping `<`/`>`; XML fence escaping runs strictly at LLM prompt build time.
      const normalized = NormalizePlainTextField(input.ProposedSteeringText, MAX_USER_TRIAGE_STEERING_CHARS);
      const savedSteering = await this.saveUserTriageSteering(provider, user, normalized);
      if (!savedSteering.Success) {
        return {
          Success: false,
          CreatedRuleIDs: createdRuleIDs,
          UpdatedRuleIDs: updatedRuleIDs,
          UpdatedSteering: false,
          ErrorMessage: savedSteering.ErrorMessage ?? 'Failed to save personal AI triage steering.',
        };
      }
      updatedSteering = true;
    }

    const planRevisionID = randomUUID();
    const snapshot: InboxTriagePlanSnapshot = {
      PlanRevisionID: planRevisionID,
      CreatedAt: new Date().toISOString(),
      ...(input.Summary ? { Summary: input.Summary } : {}),
      PriorSteeringText: priorSteering,
      PriorRules: priorRules,
      CreatedRuleIDs: createdRuleIDs,
      UpdatedRuleIDs: updatedRuleIDs,
    };
    const priorSnapshots = ParseTriagePlanSnapshots(existingSnapshotsRaw);
    const nextSnapshots = [snapshot, ...priorSnapshots].slice(0, MAX_TRIAGE_PLAN_SNAPSHOTS);
    const savedSnap = await this.saveUserSettingValue(
      provider,
      user,
      INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY,
      JSON.stringify(nextSnapshots),
    );
    if (!savedSnap.Success) {
      return {
        Success: false,
        PlanRevisionID: planRevisionID,
        CreatedRuleIDs: createdRuleIDs,
        UpdatedRuleIDs: updatedRuleIDs,
        UpdatedSteering: updatedSteering,
        ErrorMessage: savedSnap.ErrorMessage ?? 'Failed to persist triage plan rollback snapshot.',
      };
    }

    return {
      Success: true,
      PlanRevisionID: planRevisionID,
      CreatedRuleIDs: createdRuleIDs,
      UpdatedRuleIDs: updatedRuleIDs,
      UpdatedSteering: updatedSteering,
    };
  }

  /**
   * 1-click rollback restoring the caller's exact prior personal rules and AI triage steering
   * from a saved `Inbox/TriagePlanSnapshots` revision (defaults to the most recent snapshot).
   */
  public async RollbackTriagePlan(
    provider: IMetadataProvider,
    user: UserInfo,
    revisionId?: string | null,
    trustedAgentId?: string | null,
  ): Promise<InboxRollbackTriagePlanResult> {
    const fullBinding = await this.CheckAgentFullInboxBinding(provider, user, trustedAgentId);
    if (fullBinding.Allowed === false) {
      return {
        Success: false,
        DeactivatedRuleIDs: [],
        RestoredRuleIDs: [],
        RestoredSteering: false,
        ErrorCode: fullBinding.Denial.ErrorCode,
        ErrorMessage: fullBinding.Denial.ErrorMessage,
        BindingDenial: fullBinding.Denial,
      };
    }

    const rawSnapshots = await this.loadUserSettingRawValue(
      provider,
      user,
      INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY,
    );
    const snapshots = ParseTriagePlanSnapshots(rawSnapshots);
    if (snapshots.length === 0) {
      return {
        Success: false,
        DeactivatedRuleIDs: [],
        RestoredRuleIDs: [],
        RestoredSteering: false,
        ErrorMessage: 'No triage plan snapshots are available to roll back.',
      };
    }
    const targetIdx = revisionId?.trim()
      ? snapshots.findIndex((s) => UUIDsEqual(s.PlanRevisionID, revisionId.trim()))
      : 0;
    if (targetIdx < 0) {
      return {
        Success: false,
        DeactivatedRuleIDs: [],
        RestoredRuleIDs: [],
        RestoredSteering: false,
        ErrorMessage: `Triage plan revision '${revisionId}' not found.`,
      };
    }
    const target = snapshots[targetIdx]!;
    const rv = RunView.FromMetadataProvider(provider);
    const currentUserRulesRes = await rv.RunView<MJInboxRuleEntity>(
      {
        EntityName: 'MJ: Inbox Rules',
        ExtraFilter: `Scope = 'User' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    const currentById = new UUIDMap<MJInboxRuleEntity>();
    for (const r of currentUserRulesRes.Success ? currentUserRulesRes.Results : []) {
      currentById.Set(r.ID, r);
    }

    const deactivatedRuleIDs: string[] = [];
    for (const createdId of target.CreatedRuleIDs) {
      const existing = currentById.Get(createdId);
      if (!existing) continue;
      const res = await this.SaveRule(provider, user, {
        RuleID: existing.ID,
        Name: existing.Name,
        Description: existing.Description ?? undefined,
        Scope: 'User',
        Priority: existing.Priority,
        ConditionsJSON: existing.ConditionsJSON,
        ActionsJSON: existing.ActionsJSON,
        IsActive: false,
      });
      if (res.Success) {
        deactivatedRuleIDs.push(existing.ID);
      }
    }

    const restoredRuleIDs: string[] = [];
    for (const prior of target.PriorRules) {
      if (prior.Scope !== 'User') continue;
      const res = await this.SaveRule(provider, user, {
        RuleID: prior.ID,
        Name: prior.Name,
        Description: prior.Description ?? undefined,
        Scope: 'User',
        Priority: prior.Priority,
        ConditionsJSON: prior.ConditionsJSON,
        ActionsJSON: prior.ActionsJSON,
        IsActive: prior.IsActive,
      });
      if (res.Success) {
        restoredRuleIDs.push(prior.ID);
      }
    }

    const steeringSaved = await this.saveUserTriageSteering(
      provider,
      user,
      target.PriorSteeringText ?? '',
    );
    const remainingSnapshots = snapshots.filter((_, idx) => idx !== targetIdx);
    await this.saveUserSettingValue(
      provider,
      user,
      INBOX_TRIAGE_PLAN_SNAPSHOTS_SETTING_KEY,
      JSON.stringify(remainingSnapshots),
    );

    return {
      Success: steeringSaved.Success,
      RolledBackRevisionID: target.PlanRevisionID,
      DeactivatedRuleIDs: deactivatedRuleIDs,
      RestoredRuleIDs: restoredRuleIDs,
      RestoredSteering: steeringSaved.Success,
      ...(steeringSaved.Success ? {} : { ErrorMessage: steeringSaved.ErrorMessage }),
    };
  }

  /**
   * `$0` instant provenance & governance lookup for a single accessible thread.
   * Returns stored `InboxTriageProvenance`, `LockedByTier`, and governance-evaluated
   * `AvailableProviderActions` for that thread's connected channel account.
   */
  public async ExplainThreadTriage(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
  ): Promise<InboxExplainThreadTriageResult> {
    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, trustedAgentId);
    if (gated.Status === 'not_found') {
      return {
        Success: false,
        Found: false,
        ThreadID: threadId,
        Provenance: null,
        LockedByTier: {},
        AvailableProviderActions: [],
        ErrorMessage: 'Thread not found.',
      };
    }
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        Found: false,
        ThreadID: threadId,
        Provenance: null,
        LockedByTier: {},
        AvailableProviderActions: [],
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    const { Thread: thread, IsSharedGrant, Account: account } = gated;
    const [messagesOutcome, resolvedPolicy] = await Promise.all([
      this.loadThreadMessagesWithStatus(provider, user, thread.ID, IsSharedGrant),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);
    if (!messagesOutcome.Success) {
      return {
        Success: false,
        Found: true,
        ThreadID: threadId,
        Provenance: null,
        LockedByTier: {},
        AvailableProviderActions: [],
        ErrorMessage: 'Failed to load message provenance for triage inspection (R3-H1 fail-closed).',
      };
    }
    const messages = messagesOutcome.Messages;
    const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
    const driver = channelType ? this.tryResolveChannelDriver(channelType) : null;

    let provenance: InboxTriageProvenance | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const extracted = ExtractTriageProvenance(messages[i]!.MetadataJSON);
      if (extracted) {
        provenance = extracted;
        break;
      }
    }
    if (provenance?.SourceManifest && provenance.SourceManifest.length > 0) {
      if (await this.isSourceManifestRevokedOrStale(provider, user, provenance.SourceManifest)) {
        provenance = {
          ...provenance,
          Reasoning: null,
          FollowUp: null,
          DraftProposal: null,
          SourceManifest: [],
          RevokedStale: true,
        };
      }
    }
    if (!provenance && (thread.TriagePriority || thread.TriageCategoryID || thread.TriageSummary)) {
      provenance = {
        MatchedRuleIDs: [],
        MatchedRuleNames: [],
        Reasoning: thread.TriageSummary ?? null,
        Confidence: null,
        Disposition: null,
        FollowUp: null,
        DraftProposal: null,
        RecommendedActions: [],
        SmartOverrideApplied: false,
        PromptRunID: null,
        AppliedAt: (thread.__mj_UpdatedAt ? new Date(thread.__mj_UpdatedAt) : new Date()).toISOString(),
        ExecutedActions: [],
      };
    }

    const availableProviderActions: InboxAvailableProviderAction[] =
      getDriverDeclaredActions(driver).map((descriptor) => {
      const gov = EvaluateProviderActionGovernance(resolvedPolicy, descriptor, {
        IsAutonomous: false,
        ConfirmedByHuman: descriptor.RiskLevel !== 'ExternalBroadcast',
      });
      return {
        Descriptor: descriptor,
        Allowed: descriptor.RiskLevel === 'ExternalBroadcast' ? gov.Reasons.every((r) => /confirmation/i.test(r)) : gov.Allowed,
        RequiresConfirmation: gov.RequiresConfirmation,
        ...(!gov.Allowed && descriptor.RiskLevel !== 'ExternalBroadcast'
          ? { DisabledReason: gov.Reasons.join(' ') }
          : {}),
      };
    });

    return {
      Success: true,
      Found: true,
      ThreadID: thread.ID,
      Provenance: provenance,
      LockedByTier: resolvedPolicy.LockedByTier,
      AvailableProviderActions: availableProviderActions,
    };
  }

  /**
   * Principal-scoped execution of any declared channel-provider action (resolved by `ActionKey`
   * or `SemanticAlias`), strictly enforcing monotonic `GovernancePolicy` ceilings
   * (`AllowProviderWriteback`, `AllowedProviderActionKeys`, and blocking unconfirmed `ExternalBroadcast`).
   */
  public async ExecuteProviderAction(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxExecuteProviderActionRequest,
  ): Promise<InboxExecuteProviderActionServiceResult> {
    const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
    if (gated.Status === 'not_found') {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        PropagatedToSource: false,
        ErrorMessage: 'Thread not found.',
      };
    }
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        PropagatedToSource: false,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    const { Thread: thread, IsSharedGrant, Account: account } = gated;
    const [messages, resolvedPolicy] = await Promise.all([
      this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);
    if (!account || !account.IsActive) {
      return {
        Success: false,
        ThreadID: thread.ID,
        PropagatedToSource: false,
        ErrorMessage: 'Inbox account not found or inactive.',
      };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType || !channelType.IsActive) {
      return {
        Success: false,
        ThreadID: thread.ID,
        PropagatedToSource: false,
        ErrorMessage: 'Channel type not found or inactive.',
      };
    }
    const driver = this.tryResolveChannelDriver(channelType);
    if (!driver) {
      return {
        Success: false,
        ThreadID: thread.ID,
        PropagatedToSource: false,
        ErrorMessage: `Channel driver '${channelType.DriverClass}' is not registered.`,
      };
    }

    const descriptor = resolveDriverActionDescriptor(driver, input.ActionKey, input.SemanticAlias);

    if (!descriptor) {
      return {
        Success: false,
        ThreadID: thread.ID,
        ActionKey: input.ActionKey ?? undefined,
        PropagatedToSource: false,
        ErrorMessage: `Provider action '${input.ActionKey ?? input.SemanticAlias ?? ''}' is not supported by channel driver '${driver.DriverClass}'.`,
      };
    }

    const gov = EvaluateProviderActionGovernance(resolvedPolicy, descriptor, {
      IsAutonomous: false,
      ConfirmedByHuman: Boolean(input.ConfirmedByHuman),
    });
    if (!gov.Allowed) {
      return {
        Success: false,
        ThreadID: thread.ID,
        ActionKey: descriptor.ActionKey,
        PropagatedToSource: false,
        RequiresConfirmation: gov.RequiresConfirmation,
        ErrorMessage: gov.Reasons.join(' '),
      };
    }

    const syncedMessages = messages.filter((m) => isRealSyncedThreadMessage(m));
    const targetedMessages = input.MessageID
      ? syncedMessages.filter((m) => UUIDsEqual(m.ID, input.MessageID!))
      : syncedMessages;
    const providerMsgIds = targetedMessages
      .map((m) => m.ProviderMessageID?.trim())
      .filter((id): id is string => Boolean(id));
    const latestMsg = targetedMessages[targetedMessages.length - 1] ?? syncedMessages[syncedMessages.length - 1] ?? null;
    const sourceKind = ResolveSourceChannelKind({
      ThreadMessages: messages,
      ThreadProviderID: thread.ProviderThreadID,
      MessageSourceChannelKind: latestMsg?.SourceChannelKind ?? null,
      ChannelType: channelType,
    });

    if (typeof driver.ExecuteProviderAction !== 'function') {
      return {
        Success: false,
        ThreadID: thread.ID,
        ActionKey: descriptor.ActionKey,
        PropagatedToSource: false,
        ErrorMessage: `Channel driver '${driver.DriverClass}' does not implement ExecuteProviderAction.`,
      };
    }

    const execRes = await driver.ExecuteProviderAction(
      this.buildChannelContext(provider, user, channelType, account, resolvedPolicy.EffectivePolicy.InternalDomains),
      {
        ActionKey: descriptor.ActionKey,
        ThreadProviderID: thread.ProviderThreadID,
        ProviderMessageIDs: providerMsgIds,
        SourceChannelKind: sourceKind,
        Params: input.Params,
        MetadataJSON: latestMsg?.MetadataJSON ?? null,
      },
    );

    return {
      Success: execRes.Success,
      ThreadID: thread.ID,
      ActionKey: descriptor.ActionKey,
      PropagatedToSource: execRes.PropagatedToSource,
      ...(execRes.UndoToken ? { UndoToken: execRes.UndoToken } : {}),
      ...(execRes.ErrorMessage ? { ErrorMessage: execRes.ErrorMessage } : {}),
    };
  }

  private tryResolveChannelDriver(channelType: MJInboxChannelTypeEntity): BaseInboxChannelProvider | null {
    try {
      return this.ChannelRegistry.ResolveDriver(channelType);
    } catch {
      return null;
    }
  }

  private async loadUserSettingRawValue(
    provider: IMetadataProvider,
    user: UserInfo,
    settingKey: string,
  ): Promise<string | null> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ Value?: string | null }>(
        {
          EntityName: 'MJ: User Settings',
          Fields: ['Value'],
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      return res.Success && typeof res.Results[0]?.Value === 'string' ? res.Results[0].Value : null;
    } catch {
      return null;
    }
  }

  private async saveUserSettingValue(
    provider: IMetadataProvider,
    user: UserInfo,
    settingKey: string,
    value: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<MJUserSettingEntity>(
      {
        EntityName: 'MJ: User Settings',
        ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    let record: MJUserSettingEntity;
    if (existing.Success && existing.Results.length > 0) {
      record = existing.Results[0]!;
    } else {
      record = await provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', user);
      record.UserID = user.ID;
      record.Setting = settingKey;
    }
    record.Value = value;
    const saved = await record.Save();
    return saved
      ? { Success: true }
      : { Success: false, ErrorMessage: record.LatestResult?.CompleteMessage ?? `Failed to save setting '${settingKey}'.` };
  }

  private async loadLatestMessagesForThreadsReadOnly(
    provider: IMetadataProvider,
    user: UserInfo,
    threadIds: ReadonlyArray<string>,
  ): Promise<UUIDMap<MJInboxMessageEntity>> {
    const out = new UUIDMap<MJInboxMessageEntity>();
    if (threadIds.length === 0) return out;
    const rv = RunView.FromMetadataProvider(provider);
    const idList = threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ThreadID IN (${idList}) AND IsDraft = 0`,
        OrderBy: 'ReceivedAt DESC, SentAt DESC, __mj_CreatedAt DESC',
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success) return out;
    for (const msg of res.Results) {
      if (!out.Has(msg.ThreadID)) {
        out.Set(msg.ThreadID, msg);
      }
    }
    return out;
  }

  private async persistMessageMetadataJson(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    patch: Record<string, unknown>,
    isSharedNonOwner: boolean,
    options?: { ReplaceAutomationKeys?: boolean },
  ): Promise<boolean> {
    return this.persistMessageMetadataJsonTransform(
      provider,
      user,
      msg,
      () => patch,
      isSharedNonOwner,
      options,
    );
  }

  private async restoreMessageMetadataJsonRaw(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    rawMetadataJson: string | null,
    isSharedNonOwner: boolean,
  ): Promise<boolean> {
    msg.MetadataJSON = rawMetadataJson;
    if (isSharedNonOwner) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
        StampRecordAsSystem<MJInboxMessageEntity>({
          EntityName: 'MJ: Inbox Messages',
          Key: msg.PrimaryKey,
          Provider: provider,
          Caller: user,
          Apply: (record) => {
            record.MetadataJSON = rawMetadataJson;
          },
        }),
      );
      return outcome === 'Stamped';
    }
    return RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
  }

  private async persistMessageMetadataPatchInHeldTx(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    lockedBase: string | null | undefined,
    patch: Record<string, unknown>,
    isSharedNonOwner: boolean,
  ): Promise<boolean> {
    if (Object.keys(patch).length === 0) {
      return true;
    }
    if (isSharedNonOwner) {
      let finalJson = lockedBase ?? '';
      const systemUser = await this.resolveSystemUser(provider, user);
      const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
        StampRecordAsSystem<MJInboxMessageEntity>({
          EntityName: 'MJ: Inbox Messages',
          Key: msg.PrimaryKey,
          Provider: provider,
          Caller: user,
          Apply: (record) => {
            const liveBase = record.MetadataJSON ?? lockedBase;
            finalJson = MergeInboxMetadataJson(liveBase, mergeAutomationKeysUnion(liveBase, patch, false));
            record.MetadataJSON = finalJson;
          },
        }),
      );
      if (outcome === 'Stamped') {
        msg.MetadataJSON = finalJson;
        return true;
      }
      return false;
    }
    const mergedJson = MergeInboxMetadataJson(lockedBase, mergeAutomationKeysUnion(lockedBase, patch, false));
    const priorJson = msg.MetadataJSON;
    msg.MetadataJSON = mergedJson;
    const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
    if (!saved) {
      msg.MetadataJSON = priorJson;
      return false;
    }
    return true;
  }

  private async persistMessageMetadataJsonTransform(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    buildPatch: (liveBase: string | null | undefined) => Record<string, unknown> | null,
    isSharedNonOwner: boolean,
    options?: { ReplaceAutomationKeys?: boolean; LockThreadID?: string },
  ): Promise<boolean> {
    return withMessageMetadataLock(provider, msg.ID || 'unknown', () =>
      runInOptionalMessageMetadataTx(provider, async () => {
        // Astra R8-M11: Acquire the thread row lock inside the transaction before checking/writing
        // escalation finalization or release so multi-worker PostgreSQL/SQL Server transactions serialize!
        if (options?.LockThreadID) {
          await LockInboxThreadRow(provider, user, options.LockThreadID);
        }
        const replaceKeys = options?.ReplaceAutomationKeys === true;
        if (isSharedNonOwner) {
          const lockedBase = await lockFreshMessageMetadataJson(provider, user, msg, true);
          let finalJson = lockedBase ?? '';
          let abortedByTransform = false;
          const systemUser = await this.resolveSystemUser(provider, user);
          const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
            StampRecordAsSystem<MJInboxMessageEntity>({
              EntityName: 'MJ: Inbox Messages',
              Key: msg.PrimaryKey,
              Provider: provider,
              Caller: user,
              Apply: (record) => {
                const liveBase = record.MetadataJSON ?? lockedBase;
                const patch = buildPatch(liveBase);
                if (patch === null) {
                  abortedByTransform = true;
                  finalJson = liveBase ?? '';
                  return;
                }
                if (Object.keys(patch).length === 0) {
                  finalJson = liveBase ?? '';
                  return;
                }
                finalJson = MergeInboxMetadataJson(
                  liveBase,
                  mergeAutomationKeysUnion(liveBase, patch, replaceKeys),
                );
                record.MetadataJSON = finalJson;
              },
            }),
          );
          if (abortedByTransform) {
            return false;
          }
          if (outcome === 'Stamped') {
            msg.MetadataJSON = finalJson;
            return true;
          }
          return false;
        }

        const freshBase = await lockFreshMessageMetadataJson(provider, user, msg, false);
        const patch = buildPatch(freshBase);
        if (patch === null) {
          return false;
        }
        if (Object.keys(patch).length === 0) {
          return true;
        }
        const mergedJson = MergeInboxMetadataJson(
          freshBase,
          mergeAutomationKeysUnion(freshBase, patch, replaceKeys),
        );
        const priorJson = msg.MetadataJSON;
        msg.MetadataJSON = mergedJson;
        const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
        if (!saved) {
          msg.MetadataJSON = priorJson;
          return false;
        }
        return true;
      }),
    );
  }

  /**
   * Atomically reserves `idemKey` inside `MJ: Inbox Messages.MetadataJSON.executedAutomationKeys`
   * under a per-(database, messageId) mutex and optional SQL row-lock transaction (`FOR UPDATE` /
   * `UPDLOCK, ROWLOCK`) BEFORE executing external side effects (Astra R5-H13 / R6-H8).
   * Returns `'already_reserved'` if a concurrent worker already reserved the key.
   */
  private async reserveAutomationIdempotencyKeyAtomically(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    idemKey: string,
    isSharedNonOwner: boolean,
  ): Promise<{ Status: 'reserved' | 'already_reserved' | 'failed'; Keys: string[]; ReservationToken?: string }> {
    const reservationToken = randomUUID();
    try {
      return await withMessageMetadataLock(provider, msg.ID || 'unknown', () =>
        runInOptionalMessageMetadataTx(provider, async () => {
          const freshBase = await lockFreshMessageMetadataJson(provider, user, msg, isSharedNonOwner);
          const freshKeys = ExtractExecutedAutomationKeys(freshBase);
          const norm = idemKey.toLowerCase();
          if (freshKeys.some((k) => k.toLowerCase() === norm)) {
            msg.MetadataJSON = freshBase;
            return { Status: 'already_reserved' as const, Keys: freshKeys };
          }
          const buildReserveJson = (base: string | null | undefined): string => {
            const keys = ExtractExecutedAutomationKeys(base);
            const tokens = ExtractExecutedAutomationTokens(base);
            const reservedAt = ExtractExecutedAutomationReservedAt(base);
            const pendingKeys = ExtractPendingReleaseAutomationKeys(base).filter((k) => k.toLowerCase() !== norm);
            const pendingTokens = ExtractPendingReleaseAutomationTokens(base);
            delete pendingTokens[norm];
            return MergeInboxMetadataJson(base, {
              executedAutomationKeys: [...keys, idemKey],
              executedAutomationTokens: { ...tokens, [norm]: reservationToken },
              executedAutomationReservedAt: { ...reservedAt, [norm]: new Date().toISOString() },
              pendingReleaseAutomationKeys: pendingKeys.length > 0 ? pendingKeys : undefined,
              pendingReleaseAutomationTokens: Object.keys(pendingTokens).length > 0 ? pendingTokens : undefined,
            });
          };
          const candidateKeys = [...freshKeys, idemKey];
          const mergedJson = buildReserveJson(freshBase);
          if (isSharedNonOwner) {
            let stampedJson = mergedJson;
            let alreadyReservedInLiveRecord = false;
            const systemUser = await this.resolveSystemUser(provider, user);
            const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
              StampRecordAsSystem<MJInboxMessageEntity>({
                EntityName: 'MJ: Inbox Messages',
                Key: msg.PrimaryKey,
                Provider: provider,
                Caller: user,
                Apply: (record) => {
                  const liveBase = record.MetadataJSON ?? freshBase;
                  const liveKeys = ExtractExecutedAutomationKeys(liveBase);
                  // Astra R6-H8: Detect when the live persisted row ALREADY contains idemKey so
                  // concurrent callers on stale shared-message snapshots never both return 'reserved'!
                  if (liveKeys.some((k) => k.toLowerCase() === norm)) {
                    alreadyReservedInLiveRecord = true;
                    stampedJson = liveBase ?? '';
                    return;
                  }
                  stampedJson = buildReserveJson(liveBase);
                  record.MetadataJSON = stampedJson;
                },
              }),
            );
            if (alreadyReservedInLiveRecord) {
              msg.MetadataJSON = stampedJson;
              return { Status: 'already_reserved' as const, Keys: ExtractExecutedAutomationKeys(stampedJson) };
            }
            if (outcome !== 'Stamped') {
              return { Status: 'failed' as const, Keys: freshKeys };
            }
            msg.MetadataJSON = stampedJson;
            return {
              Status: 'reserved' as const,
              Keys: ExtractExecutedAutomationKeys(stampedJson),
              ReservationToken: reservationToken,
            };
          }

          const priorJson = msg.MetadataJSON;
          msg.MetadataJSON = mergedJson;
          try {
            const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
            if (!saved) {
              msg.MetadataJSON = priorJson;
              return { Status: 'failed' as const, Keys: freshKeys };
            }
            return { Status: 'reserved' as const, Keys: candidateKeys, ReservationToken: reservationToken };
          } catch {
            msg.MetadataJSON = priorJson;
            return { Status: 'failed' as const, Keys: freshKeys };
          }
        }),
      );
    } catch {
      return { Status: 'failed', Keys: ExtractExecutedAutomationKeys(msg.MetadataJSON) };
    }
  }

  /**
   * Releases a previously reserved automation idempotency key ONLY after a definite pre-effect
   * failure (e.g. target action/agent not found before dispatch — Opus R5-L1), fenced by
   * `expectedToken` so a delayed release can NEVER erase a newer worker's reservation (Astra R14-H9).
   */
  private async releaseAutomationIdempotencyKeyAtomically(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    idemKey: string,
    isSharedNonOwner: boolean,
    expectedToken?: string,
  ): Promise<{ readonly Released: boolean; readonly Keys: string[] }> {
    const norm = idemKey.toLowerCase();
    const computeFencedRelease = (
      base: string | null | undefined,
    ): { Changed: boolean; NextJson: string; NextKeys: string[] } => {
      const liveKeys = ExtractExecutedAutomationKeys(base);
      const liveTokens = ExtractExecutedAutomationTokens(base);
      const liveReservedAt = ExtractExecutedAutomationReservedAt(base);
      const livePending = ExtractPendingReleaseAutomationKeys(base);
      const livePendingTokens = ExtractPendingReleaseAutomationTokens(base);
      const currentToken = liveTokens[norm];
      // Astra R14-H9: If a newer reservation owns a different fencing token, NEVER remove its key!
      const tokenMatches = !expectedToken || !currentToken || currentToken === expectedToken;
      const nextKeys = tokenMatches ? liveKeys.filter((k) => k.toLowerCase() !== norm) : liveKeys;
      const nextTokens: Record<string, string> = { ...liveTokens };
      const nextReservedAt: Record<string, string> = { ...liveReservedAt };
      if (tokenMatches) {
        delete nextTokens[norm];
        delete nextReservedAt[norm];
      }
      const pendingTokenMatches = !expectedToken || !livePendingTokens[norm] || livePendingTokens[norm] === expectedToken;
      const nextPending = pendingTokenMatches ? livePending.filter((k) => k.toLowerCase() !== norm) : livePending;
      const nextPendingTokens: Record<string, string> = { ...livePendingTokens };
      if (pendingTokenMatches) {
        delete nextPendingTokens[norm];
      }
      const changed =
        nextKeys.length !== liveKeys.length ||
        nextPending.length !== livePending.length ||
        Object.keys(nextTokens).length !== Object.keys(liveTokens).length ||
        Object.keys(nextReservedAt).length !== Object.keys(liveReservedAt).length ||
        Object.keys(nextPendingTokens).length !== Object.keys(livePendingTokens).length;
      const nextJson = MergeInboxMetadataJson(base, {
        executedAutomationKeys: nextKeys,
        executedAutomationTokens: Object.keys(nextTokens).length > 0 ? nextTokens : undefined,
        executedAutomationReservedAt: Object.keys(nextReservedAt).length > 0 ? nextReservedAt : undefined,
        pendingReleaseAutomationKeys: nextPending.length > 0 ? nextPending : undefined,
        pendingReleaseAutomationTokens: Object.keys(nextPendingTokens).length > 0 ? nextPendingTokens : undefined,
      });
      return { Changed: changed, NextJson: nextJson, NextKeys: nextKeys };
    };
    // Astra R13-M11: Wrap the ENTIRE lock + transaction + load + save + commit lifecycle so
    // tx-begin/lock/commit exceptions return `{ Released: false }` and durably enqueue reconciliation!
    try {
      return await withMessageMetadataLock(provider, msg.ID || 'unknown', () =>
        runInOptionalMessageMetadataTx(provider, async () => {
          const freshBase = await lockFreshMessageMetadataJson(provider, user, msg, isSharedNonOwner);
          const freshRel = computeFencedRelease(freshBase);
          if (!freshRel.Changed) {
            return { Released: true, Keys: freshRel.NextKeys };
          }
          if (isSharedNonOwner) {
            let finalJson = freshRel.NextJson;
            let finalKeys = freshRel.NextKeys;
            const systemUser = await this.resolveSystemUser(provider, user);
            const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
              StampRecordAsSystem<MJInboxMessageEntity>({
                EntityName: 'MJ: Inbox Messages',
                Key: msg.PrimaryKey,
                Provider: provider,
                Caller: user,
                Apply: (record) => {
                  const rel = computeFencedRelease(record.MetadataJSON ?? freshBase);
                  finalJson = rel.NextJson;
                  finalKeys = rel.NextKeys;
                  record.MetadataJSON = rel.NextJson;
                },
              }),
            );
            if (outcome === 'Stamped') {
              msg.MetadataJSON = finalJson;
              return { Released: true, Keys: finalKeys };
            }
            return { Released: false, Keys: ExtractExecutedAutomationKeys(freshBase) };
          }
          const priorJson = msg.MetadataJSON;
          msg.MetadataJSON = freshRel.NextJson;
          try {
            const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
            if (!saved) {
              msg.MetadataJSON = priorJson;
              return { Released: false, Keys: ExtractExecutedAutomationKeys(freshBase) };
            }
            return { Released: true, Keys: freshRel.NextKeys };
          } catch {
            msg.MetadataJSON = priorJson;
            return { Released: false, Keys: ExtractExecutedAutomationKeys(freshBase) };
          }
        }),
      );
    } catch {
      return { Released: false, Keys: ExtractExecutedAutomationKeys(msg.MetadataJSON) };
    }
  }

  /**
   * Reconciles any durably recorded `pendingReleaseAutomationKeys` (from earlier confirmed
   * pre-effect failures whose immediate release failed) BEFORE checking `seenKeys` on retry,
   * fenced by `pendingReleaseAutomationTokens` so newer reservations are never erased (Astra R12-M12 / R14-H9; Opus R12-L8).
   */
  private async reconcilePendingReleaseAutomationKeysAtomically(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    isSharedNonOwner: boolean,
  ): Promise<{ readonly Reconciled: boolean; readonly Keys: string[] }> {
    const computeFencedReconcile = (
      base: string | null | undefined,
    ): { HasPending: boolean; NextJson: string; NextKeys: string[] } => {
      const pendingKeys = ExtractPendingReleaseAutomationKeys(base);
      const pendingTokens = ExtractPendingReleaseAutomationTokens(base);
      const liveKeys = ExtractExecutedAutomationKeys(base);
      const liveTokens = ExtractExecutedAutomationTokens(base);
      if (pendingKeys.length === 0 && Object.keys(pendingTokens).length === 0) {
        return { HasPending: false, NextJson: base ?? '', NextKeys: liveKeys };
      }
      const removeSet = new Set<string>();
      for (const k of pendingKeys) {
        const norm = k.toLowerCase();
        const pendingTok = pendingTokens[norm];
        const liveTok = liveTokens[norm];
        // Astra R14-H9: Only release if token matches (or legacy tokenless); never erase a newer reservation!
        if (!pendingTok || !liveTok || liveTok === pendingTok) {
          removeSet.add(norm);
        }
      }
      const nextKeys = liveKeys.filter((k) => !removeSet.has(k.toLowerCase()));
      const nextTokens: Record<string, string> = { ...liveTokens };
      for (const norm of removeSet) {
        delete nextTokens[norm];
      }
      const nextJson = MergeInboxMetadataJson(base, {
        executedAutomationKeys: nextKeys,
        executedAutomationTokens: Object.keys(nextTokens).length > 0 ? nextTokens : undefined,
        pendingReleaseAutomationKeys: undefined,
        pendingReleaseAutomationTokens: undefined,
      });
      return { HasPending: true, NextJson: nextJson, NextKeys: nextKeys };
    };
    try {
      return await withMessageMetadataLock(provider, msg.ID || 'unknown', () =>
        runInOptionalMessageMetadataTx(provider, async () => {
          const freshBase = await lockFreshMessageMetadataJson(provider, user, msg, isSharedNonOwner);
          const freshRecon = computeFencedReconcile(freshBase);
          if (!freshRecon.HasPending) {
            return { Reconciled: true, Keys: freshRecon.NextKeys };
          }
          if (isSharedNonOwner) {
            let finalJson = freshRecon.NextJson;
            let finalKeys = freshRecon.NextKeys;
            const systemUser = await this.resolveSystemUser(provider, user);
            const outcome = await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Messages'], () =>
              StampRecordAsSystem<MJInboxMessageEntity>({
                EntityName: 'MJ: Inbox Messages',
                Key: msg.PrimaryKey,
                Provider: provider,
                Caller: user,
                Apply: (record) => {
                  const recon = computeFencedReconcile(record.MetadataJSON ?? freshBase);
                  finalJson = recon.NextJson;
                  finalKeys = recon.NextKeys;
                  record.MetadataJSON = recon.NextJson;
                },
              }),
            );
            if (outcome === 'Stamped') {
              msg.MetadataJSON = finalJson;
              return { Reconciled: true, Keys: finalKeys };
            }
            return { Reconciled: false, Keys: ExtractExecutedAutomationKeys(freshBase) };
          }
          const priorJson = msg.MetadataJSON;
          msg.MetadataJSON = freshRecon.NextJson;
          try {
            const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
            if (!saved) {
              msg.MetadataJSON = priorJson;
              return { Reconciled: false, Keys: ExtractExecutedAutomationKeys(freshBase) };
            }
            return { Reconciled: true, Keys: freshRecon.NextKeys };
          } catch {
            msg.MetadataJSON = priorJson;
            return { Reconciled: false, Keys: ExtractExecutedAutomationKeys(freshBase) };
          }
        }),
      );
    } catch {
      return { Reconciled: false, Keys: ExtractExecutedAutomationKeys(msg.MetadataJSON) };
    }
  }

  /**
   * Add, remove, or replace native MJ tags (`MJ: Tags` + `MJ: Tagged Items`) on an accessible
   * `MJ: Inbox Threads` record, and mirror the mutation back to the source channel (e.g. Outlook
   * categories) when enabled on the account and supported by the channel provider.
   */
  public async SetThreadTags(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    tags: ReadonlyArray<string>,
    mode: 'add' | 'remove' | 'replace' = 'add',
    trustedAgentId?: string | null,
  ): Promise<{
    Success: boolean;
    ThreadID: string;
    Tags: string[];
    PropagatedToSource: boolean;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, trustedAgentId);
    if (gated.Status === 'not_found') {
      return {
        Success: false,
        ThreadID: threadId,
        Tags: [],
        PropagatedToSource: false,
        ErrorMessage: 'Thread not found.',
      };
    }
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        ThreadID: threadId,
        Tags: [],
        PropagatedToSource: false,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    const { Thread: thread, IsSharedGrant } = gated;
    const cleanedTags = ComputeMergedSourceTags([], tags, 'replace');

    try {
      if (mode === 'add') {
        if (cleanedTags.length > 0) {
          await this.ApplyNativeTags(provider, user, thread.ID, cleanedTags);
        }
      } else if (mode === 'remove') {
        if (cleanedTags.length > 0) {
          await this.removeNativeTags(provider, user, thread.ID, cleanedTags);
        }
      } else {
        const existing = await this.loadTagsForThread(provider, user, thread.ID);
        const keepSet = new Set(cleanedTags.map((t) => t.toLowerCase()));
        const toRemove = existing.filter((t) => !keepSet.has(t.toLowerCase()));
        if (toRemove.length > 0) {
          await this.removeNativeTags(provider, user, thread.ID, toRemove);
        }
        if (cleanedTags.length > 0) {
          await this.ApplyNativeTags(provider, user, thread.ID, cleanedTags);
        }
      }
    } catch (err) {
      return {
        Success: false,
        ThreadID: thread.ID,
        Tags: await this.loadTagsForThread(provider, user, thread.ID),
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const currentTags = await this.loadTagsForThread(provider, user, thread.ID);
    let propagated = false;
    const [messages, account, resolvedPolicy] = await Promise.all([
      this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant),
      this.loadAccount(provider, user, thread.AccountID),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);
    const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
    if (account && channelType) {
      const realMessages = messages.filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled');
      const prop = await this.propagateTagsToSourceIfEnabled(
        provider,
        user,
        thread,
        account,
        channelType,
        realMessages,
        mode === 'replace' ? currentTags : cleanedTags,
        mode,
        resolvedPolicy.EffectivePolicy.InternalDomains,
        resolvedPolicy.EffectivePolicy.AllowProviderWriteback,
      );
      propagated = prop.PropagatedToSource;
    }

    return {
      Success: true,
      ThreadID: thread.ID,
      Tags: currentTags,
      PropagatedToSource: propagated,
    };
  }

  /**
   * Ensure the caller has a `Native Virtual` `MJ: Inbox Accounts` row for every active
   * `MJCollaboration` channel type. Created via the system user because UI Create RLS
   * restricts direct caller writes to `AccountScope = 'Personal'`.
   */
  private async provisionNativeCollaborationAccounts(
    provider: IMetadataProvider,
    user: UserInfo,
    channelTypes: ReadonlyArray<MJInboxChannelTypeEntity>,
    existingAccounts: MJInboxAccountEntity[],
    errors: string[],
  ): Promise<number> {
    const collabTypes = channelTypes.filter((ct) => ct.DriverClass === 'MJCollaboration');
    if (collabTypes.length === 0) {
      return 0;
    }

    const existingChannelIds = new UUIDSet(existingAccounts.map((a) => a.ChannelTypeID));
    let createdCount = 0;

    for (const ct of collabTypes) {
      if (existingChannelIds.Has(ct.ID)) {
        continue;
      }
      const systemUser = await this.resolveSystemUser(provider, user);
      const acct = await provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', systemUser);
      acct.ChannelTypeID = ct.ID;
      acct.OwnerUserID = user.ID;
      acct.UserConnectedAccountID = null;
      acct.AccountScope = 'Native Virtual';
      acct.DisplayLabel = ct.DisplayName || 'MJ Collaboration';
      acct.AddressOrHandle = user.Email;
      acct.HealthStatus = 'Healthy';
      acct.IsActive = true;
      if (!(await acct.Save())) {
        // Concurrent ListChannels / DiscoverConnectedAccounts calls can race into the
        // filtered unique index UQ_InboxAccount_NativeVirtual_Owner_ChannelType (F-3).
        // Reload before reporting an error so the losing caller adopts the winning row.
        const rv = RunView.FromMetadataProvider(provider);
        const reloadRes = await rv.RunView<MJInboxAccountEntity>(
          {
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter:
              `OwnerUserID = '${EscapeSQLString(user.ID)}' AND ` +
              `ChannelTypeID = '${EscapeSQLString(ct.ID)}' AND ` +
              `AccountScope = 'Native Virtual'`,
            MaxRows: 1,
            ResultType: 'entity_object',
          },
          systemUser,
        );
        if (reloadRes.Success && reloadRes.Results.length > 0) {
          existingChannelIds.Add(ct.ID);
          existingAccounts.push(reloadRes.Results[0]);
          continue;
        }
        errors.push(
          `Failed to provision native MJ Collaboration account for channel '${ct.ID}': ${acct.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
        continue;
      }
      existingChannelIds.Add(ct.ID);
      existingAccounts.push(acct);
      createdCount++;
    }

    return createdCount;
  }

  /**
   * List active channel types, the user's Inbox accounts (discovering any newly connected
   * `MJ: User Connected Accounts` first), and connected-account onboarding status.
   */
  public async ListChannels(
    provider: IMetadataProvider,
    user: UserInfo,
    includeInactive: boolean = false,
  ): Promise<{
    ChannelTypes: MJInboxChannelTypeEntity[];
    Accounts: MJInboxAccountEntity[];
    ConnectedAccounts: MJUserConnectedAccountEntity[];
  }> {
    await this.DiscoverConnectedAccounts(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const activeClause = includeInactive ? '' : 'IsActive = 1';
    const [chRes, accRes, ucaRes, sharedAccounts] = await Promise.all([
      rv.RunView<MJInboxChannelTypeEntity>(
        { EntityName: 'MJ: Inbox Channel Types', ExtraFilter: activeClause, ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJInboxAccountEntity>(
        { EntityName: 'MJ: Inbox Accounts', ExtraFilter: activeClause, ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJUserConnectedAccountEntity>(
        {
          EntityName: 'MJ: User Connected Accounts',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}'`,
          ResultType: 'entity_object',
        },
        user,
      ),
      this.loadAuthorizedSharedAccounts(provider, user, includeInactive),
    ]);

    const accounts: MJInboxAccountEntity[] = accRes.Success ? [...accRes.Results] : [];
    const seenAccountIds = new UUIDSet(accounts.map((a) => a.ID));
    for (const shared of sharedAccounts) {
      if (seenAccountIds.Has(shared.ID)) {
        continue;
      }
      seenAccountIds.Add(shared.ID);
      accounts.push(await this.sanitizeSharedAccountForGrantee(provider, user, shared));
    }

    return {
      ChannelTypes: chRes.Success ? chRes.Results : [],
      Accounts: accounts,
      ConnectedAccounts: ucaRes.Success ? ucaRes.Results : [],
    };
  }

  /**
   * Trigger incremental sync for an account via its registered `BaseInboxChannelProvider`,
   * then run the full ingestion pipeline on every newly synced message:
   * 1. Deterministic `MJ: Inbox Rules` (zero AI)
   * 2. Enabled `MJ: Inbox Entity Resolvers` (persisting `TextQuoteAnchorJSON`)
   * 3. Optional swappable AI triage (`$0` bypass when `EnableAITriage = false`) + native tags
   * 4. Enabled `MJ: Inbox Agent Extensions` lifecycle events (0 calls when 0 enabled)
   *
   * On driver error, records accurate `HealthStatus` and `LastSyncError` without updating `LastSyncedAt`.
   */
  public async SyncAccount(
    provider: IMetadataProvider,
    user: UserInfo,
    accountId: string,
    forceFullSync: boolean = false,
  ): Promise<{ Success: boolean; SyncedThreads: number; SyncedMessages: number; ErrorMessage?: string }> {
    const account = await this.loadAccount(provider, user, accountId);
    if (!account) {
      return { Success: false, SyncedThreads: 0, SyncedMessages: 0, ErrorMessage: 'Inbox account not found.' };
    }
    if (!account.IsActive) {
      return {
        Success: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ErrorMessage: `Inbox account '${account.DisplayLabel}' is inactive.`,
      };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType) {
      return { Success: false, SyncedThreads: 0, SyncedMessages: 0, ErrorMessage: 'Channel type not found.' };
    }
    if (!channelType.IsActive) {
      return {
        Success: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ErrorMessage: `Channel type '${channelType.Name}' is inactive.`,
      };
    }

    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const maxSyncLookbackDays = await ResolveOrgMaxSyncLookbackDays(provider, user);
    let syncResult;
    try {
      syncResult = await driver.SyncAccount(
        this.buildChannelContext(
          provider,
          user,
          channelType,
          account,
          resolvedPolicy.EffectivePolicy.InternalDomains,
          resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier,
          maxSyncLookbackDays,
        ),
        forceFullSync,
      );
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const healthStatus: MJInboxAccountEntity['HealthStatus'] =
        err instanceof InboxChannelError ? err.HealthStatus : 'Disconnected';
      const stamp = await this.persistAccountSyncBookkeeping(provider, user, account, {
        HealthStatus: healthStatus,
        LastSyncError: errorMessage,
      });
      if (!stamp.Success) {
        return {
          Success: false,
          SyncedThreads: 0,
          SyncedMessages: 0,
          ErrorMessage: `${errorMessage} (also failed to persist account health: ${stamp.ErrorMessage ?? 'unknown error'})`,
        };
      }
      return { Success: false, SyncedThreads: 0, SyncedMessages: 0, ErrorMessage: errorMessage };
    }

    const nextCursor =
      syncResult.NextCursorJSON !== undefined ? syncResult.NextCursorJSON : account.SyncCursorJSON;
    const hasPartialError = Boolean(syncResult.ErrorMessage);
    const syncedAt = new Date();
    const stamp = await this.persistAccountSyncBookkeeping(
      provider,
      user,
      account,
      hasPartialError
        ? {
            SyncCursorJSON: nextCursor,
            HealthStatus: syncResult.ErrorHealthStatus ?? 'Disconnected',
            LastSyncError: syncResult.ErrorMessage,
          }
        : {
            SyncCursorJSON: nextCursor,
            LastSyncedAt: syncedAt,
            HealthStatus: 'Healthy',
            LastSyncError: null,
          },
    );

    const pipelineErrors: string[] = [];
    // Astra R7-M15 / Opus R7-M6: Recover any messages previously stamped `RULE_LOAD_FAILED` during
    // a transient rules outage by including them in a triage-only retry pass on the next sync!
    const pendingRetryMessageIds = await this.loadPendingRuleRetryMessageIds(
      provider,
      user,
      account,
      syncResult.NewMessageIDs,
    );
    // Always run ingestion for messages already persisted by the driver (plus pending rule retries),
    // even if persistence stopped partway or account bookkeeping failed, so rules/T0/triage/extension events never get skipped.
    if (syncResult.NewMessageIDs.length > 0 || pendingRetryMessageIds.length > 0) {
      const pipelineOutcome = await this.runIngestionPipeline(
        provider,
        user,
        account,
        channelType,
        syncResult.NewMessageIDs,
        syncResult.SourceTagsByMessageID,
        pendingRetryMessageIds,
      );
      pipelineErrors.push(...pipelineOutcome.Errors);
    }

    // Import source tags observed on already-persisted messages without echoing back to source.
    const sourceTagsMap = syncResult.SourceTagsByMessageID;
    if (sourceTagsMap) {
      const newIdSet = new UUIDSet(syncResult.NewMessageIDs);
      for (const msgId of Object.keys(sourceTagsMap)) {
        const tags = sourceTagsMap[msgId];
        if (!Array.isArray(tags) || tags.length === 0 || newIdSet.Has(msgId)) continue;
        try {
          const existingMsg = await this.loadAccessibleMessage(provider, user, msgId);
          if (existingMsg?.ThreadID) {
            await this.ApplyNativeTags(provider, user, existingMsg.ThreadID, tags);
          }
        } catch (err) {
          LogError(
            `InboxService.SyncAccount failed to import source tags for existing message '${msgId}': ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    const errors: string[] = [];
    if (syncResult.ErrorMessage) {
      errors.push(syncResult.ErrorMessage);
    }
    if (!stamp.Success) {
      errors.push(`Sync persisted messages but failed to update account state: ${stamp.ErrorMessage ?? 'unknown error'}`);
    }
    if (pipelineErrors.length > 0) {
      errors.push(`Ingestion completed with ${pipelineErrors.length} error(s): ${pipelineErrors.join('; ')}`);
    }

    if (errors.length > 0) {
      return {
        Success: false,
        SyncedThreads: syncResult.SyncedThreads,
        SyncedMessages: syncResult.SyncedMessages,
        ErrorMessage: errors.join(' | '),
      };
    }

    return {
      Success: true,
      SyncedThreads: syncResult.SyncedThreads,
      SyncedMessages: syncResult.SyncedMessages,
    };
  }

  /**
   * Persist server-produced sync bookkeeping fields (`SyncCursorJSON`, `LastSyncedAt`,
   * `HealthStatus`, `LastSyncError`) through {@link StampRecordAsSystem} so UI Update RLS
   * on `AccountScope = 'Personal'` never blocks `Native Virtual` or granted `Org Shared` syncs.
   */
  private async persistAccountSyncBookkeeping(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    patch: {
      SyncCursorJSON?: string | null;
      LastSyncedAt?: Date | null;
      HealthStatus: MJInboxAccountEntity['HealthStatus'];
      LastSyncError: string | null;
    },
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (patch.SyncCursorJSON !== undefined) account.SyncCursorJSON = patch.SyncCursorJSON;
    if (patch.LastSyncedAt !== undefined) account.LastSyncedAt = patch.LastSyncedAt;
    account.HealthStatus = patch.HealthStatus;
    account.LastSyncError = patch.LastSyncError;

    const outcome = await StampRecordAsSystem<MJInboxAccountEntity>({
      EntityName: 'MJ: Inbox Accounts',
      Key: account.PrimaryKey,
      Provider: provider,
      Caller: user,
      Apply: (record) => {
        if (patch.SyncCursorJSON !== undefined) record.SyncCursorJSON = patch.SyncCursorJSON;
        if (patch.LastSyncedAt !== undefined) record.LastSyncedAt = patch.LastSyncedAt;
        record.HealthStatus = patch.HealthStatus;
        record.LastSyncError = patch.LastSyncError;
      },
    });
    if (outcome === 'Stamped') {
      return { Success: true };
    }
    return { Success: false, ErrorMessage: `StampRecordAsSystem returned '${outcome}'.` };
  }

  /**
   * List principal-scoped threads with optional filters.
   * - Enforces entity Read permission on `MJ: Inbox Threads`.
   * - Keeps the caller's own non-shared rows loaded as `user` (never `System`).
   * - Uses `System` only to authorize/select granted `Org Shared` rows, then projects
   *   every shared row through `ProjectEntityValuesForUser` into a caller-scoped object.
   * - Excludes ALL unauthorized/revoked `Org Shared` accounts, even for rows the caller owns.
   * - Omits FLS-denied fields from the `Query` `LIKE` predicate.
   */
  public async ListThreads(
    provider: IMetadataProvider,
    user: UserInfo,
    filters: {
      AccountID?: string;
      ChannelTypeID?: string;
      Status?: string;
      CategoryID?: string;
      Priority?: string;
      UnreadOnly?: boolean;
      StarredOnly?: boolean;
      NeedsReplyOnly?: boolean;
      HasSentOnly?: boolean;
      HasAttachmentsOnly?: boolean;
      TagName?: string;
      Query?: string;
      /** Optional `MJ: User Views` ID (`Entity = 'MJ: Inbox Threads'`) evaluated under caller RLS. */
      UserViewID?: string;
      /** Optional allowlisted SQL OrderBy override. */
      OrderBy?: string;
      StartRow?: number;
      Limit?: number;
      IncludeInactiveAccounts?: boolean;
      IncludeViewCounts?: boolean;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Threads: MJInboxThreadEntity[];
    ThreadSummaries: InboxThreadSummary[];
    TotalCount: number;
    ViewCounts?: InboxViewCountsSummary;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Threads')) {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }
    if (getFailedRevocationQueue().size > 0) {
      void DrainFailedInboxRevocationTasks().catch(() => undefined);
    }

    const agentScope = await this.evaluateAgentListScope(provider, user, filters.TrustedAgentID, filters.AccountID);
    if (agentScope.Status === 'not_bound') {
      return {
        Threads: [],
        ThreadSummaries: [],
        TotalCount: 0,
        ErrorCode: agentScope.Denial.ErrorCode,
        ErrorMessage: agentScope.Denial.ErrorMessage,
        BindingDenial: agentScope.Denial,
      };
    }
    if (agentScope.Status === 'empty') {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }
    const agentAllowedIds = agentScope.AllowedAccountIDs;

    const partition = await this.loadSharedAccountPartition(provider, user);
    const sharedSet = new UUIDSet(partition.AuthorizedIDs);
    const unauthorizedSet = new UUIDSet(partition.UnauthorizedIDs);
    if (filters.AccountID && unauthorizedSet.Has(filters.AccountID)) {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }

    const inactiveAccountIds =
      !filters.AccountID && !filters.IncludeInactiveAccounts
        ? await this.loadInactiveAccountIds(provider, user, partition.AuthorizedIDs)
        : new UUIDSet();

    let allowedAccountIds: string[] | null = agentAllowedIds ? [...agentAllowedIds] : null;
    if (filters.ChannelTypeID && filters.ChannelTypeID.trim()) {
      let channelAccountIds = await this.loadAccessibleAccountIdsForChannelType(
        provider,
        user,
        filters.ChannelTypeID.trim(),
        partition.AuthorizedIDs,
      );
      if (inactiveAccountIds.Size > 0) {
        channelAccountIds = channelAccountIds.filter((id) => !inactiveAccountIds.Has(id));
      }
      if (agentAllowedIds) {
        channelAccountIds = channelAccountIds.filter((id) => agentAllowedIds.Has(id));
      }
      allowedAccountIds = channelAccountIds;
      if (allowedAccountIds.length === 0) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
      if (filters.AccountID && !allowedAccountIds.some((id) => UUIDsEqual(id, filters.AccountID!))) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
    }

    const now = new Date();
    let effectiveOrderBy = 'LastMessageAt DESC';
    let effectiveHasSentOnly = Boolean(filters.HasSentOnly);
    let effectiveHasAttachmentsOnly = Boolean(filters.HasAttachmentsOnly);
    const commonClauses: string[] = [`DeletionState = 'Active'`];

    const threadsEntityMeta = provider.EntityByName('MJ: Inbox Threads');
    const threadDeniedReadFields = threadsEntityMeta?.FieldLevelSecurityApplies
      ? threadsEntityMeta.GetDeniedReadFields(user)
      : new Set<string>();

    if (filters.UserViewID && filters.UserViewID.trim()) {
      const resolvedView = await ResolveInboxUserViewEntity(provider, user, filters.UserViewID.trim());
      if (!resolvedView) {
        return {
          Threads: [],
          ThreadSummaries: [],
          TotalCount: 0,
          ErrorCode: 'VIEW_NOT_FOUND',
          ErrorMessage: 'Inbox user view not found or inaccessible.',
        };
      }
      const extractedWhere = ExtractInboxUserViewWhereClause(
        resolvedView.View,
        threadDeniedReadFields,
        resolvedView.Summary.StandardViewKey,
      );
      if (extractedWhere) {
        commonClauses.push(`(${extractedWhere})`);
      }
      if (resolvedView.Summary.HasSentOnly) {
        effectiveHasSentOnly = true;
      }
      if (resolvedView.Summary.HasAttachmentsOnly) {
        effectiveHasAttachmentsOnly = true;
      }
      effectiveOrderBy = BuildSafeInboxViewOrderBy(resolvedView.View.SortState, threadDeniedReadFields);
    }
    if (filters.OrderBy && filters.OrderBy.trim()) {
      effectiveOrderBy = BuildSafeInboxViewOrderBy(filters.OrderBy.trim(), threadDeniedReadFields);
    } else if (!filters.UserViewID) {
      effectiveOrderBy = BuildSafeInboxViewOrderBy(effectiveOrderBy, threadDeniedReadFields);
    }

    if (inactiveAccountIds.Size > 0) {
      commonClauses.push(
        `AccountID NOT IN (${[...inactiveAccountIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
      );
    }
    if (filters.Status) commonClauses.push(buildThreadStatusFilterClause(filters.Status, now.toISOString()));
    if (filters.CategoryID) commonClauses.push(`TriageCategoryID = '${EscapeSQLString(filters.CategoryID)}'`);
    if (filters.Priority) commonClauses.push(`TriagePriority = '${EscapeSQLString(filters.Priority)}'`);
    if (filters.UnreadOnly) commonClauses.push('IsRead = 0');
    if (filters.StarredOnly) commonClauses.push('IsStarred = 1');
    if (filters.NeedsReplyOnly) commonClauses.push('NeedsReply = 1');
    if (allowedAccountIds && !filters.AccountID) {
      if (allowedAccountIds.length === 0) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
      commonClauses.push(`AccountID IN (${allowedAccountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }

    const emptyResultWithOptionalCounts = async (): Promise<{
      Threads: MJInboxThreadEntity[];
      ThreadSummaries: InboxThreadSummary[];
      TotalCount: number;
      ViewCounts?: InboxViewCountsSummary;
    }> => {
      if (!filters.IncludeViewCounts) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
      const viewCounts = await this.GetViewCounts(provider, user, {
        AccountID: filters.AccountID,
        ChannelTypeID: filters.ChannelTypeID,
        IncludeInactiveAccounts: filters.IncludeInactiveAccounts,
        TrustedAgentID: filters.TrustedAgentID,
      });
      return { Threads: [], ThreadSummaries: [], TotalCount: 0, ViewCounts: viewCounts };
    };

    if (effectiveHasSentOnly) {
      const sentThreadIds = await this.findSentThreadIds(provider, user, partition, sharedSet, filters.AccountID);
      if (sentThreadIds.length === 0) {
        return emptyResultWithOptionalCounts();
      }
      commonClauses.push(`ID IN (${sentThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }

    if (effectiveHasAttachmentsOnly) {
      const attachmentThreadIds = await this.findAttachmentThreadIds(
        provider,
        user,
        partition,
        sharedSet,
        filters.AccountID,
        allowedAccountIds,
      );
      if (attachmentThreadIds.length === 0) {
        return emptyResultWithOptionalCounts();
      }
      if (!filters.Status) {
        commonClauses.push(`Status <> 'Trash'`);
      }
      commonClauses.push(`ID IN (${attachmentThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }

    if (filters.TagName && filters.TagName.trim()) {
      const taggedIds = await this.loadThreadIdsForTag(provider, user, filters.TagName.trim());
      if (taggedIds.length === 0) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
      const inList = taggedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      commonClauses.push(`ID IN (${inList})`);
    }

    if (filters.Query && filters.Query.trim()) {
      const deniedThreadFields = this.getDeniedReadFields(provider, user, 'MJ: Inbox Threads');
      const escaped = EscapeSQLString(EscapeInboxLikePattern(filters.Query.trim()));
      const likeParts = ['Subject', 'Snippet']
        .filter((f) => !deniedThreadFields.has(f.toLowerCase()))
        .map((f) => `${f} LIKE '%${escaped}%' ESCAPE '\\'`);
      if (likeParts.length === 0) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
      commonClauses.push(`(${likeParts.join(' OR ')})`);
    }

    const startRow = Math.max(0, Math.floor(filters.StartRow ?? 0));
    const page = await this.queryPartitionedThreads(
      provider,
      user,
      partition,
      sharedSet,
      commonClauses,
      filters.AccountID,
      filters.Limit ?? DEFAULT_THREAD_LIMIT,
      startRow,
      effectiveOrderBy,
      threadDeniedReadFields,
    );
    let visibleThreads =
      inactiveAccountIds.Size > 0
        ? page.Threads.filter((t) => !inactiveAccountIds.Has(t.AccountID))
        : page.Threads;
    if (agentAllowedIds) {
      visibleThreads = visibleThreads.filter((t) => agentAllowedIds.Has(t.AccountID));
    }
    const visibleTotal =
      visibleThreads.length < page.Threads.length
        ? Math.max(visibleThreads.length, page.TotalCount - (page.Threads.length - visibleThreads.length))
        : page.TotalCount;
    await this.scrubRevokedThreadTriageSummaries(provider, user, visibleThreads, sharedSet);
    const [summaries, viewCounts] = await Promise.all([
      this.buildThreadSummaries(provider, user, visibleThreads, sharedSet),
      filters.IncludeViewCounts
        ? this.GetViewCounts(provider, user, {
            AccountID: filters.AccountID,
            ChannelTypeID: filters.ChannelTypeID,
            IncludeInactiveAccounts: filters.IncludeInactiveAccounts,
            TrustedAgentID: filters.TrustedAgentID,
          })
        : Promise.resolve(undefined),
    ]);
    return {
      Threads: visibleThreads,
      ThreadSummaries: summaries,
      TotalCount: visibleTotal,
      ...(viewCounts ? { ViewCounts: viewCounts } : {}),
    };
  }

  /**
   * Compute authoritative, independent per-view counts (`Inbox`, `NeedsReply`, `Starred`,
   * `Snoozed`, `Archive`, `Sent`) scoped strictly to the caller's authorized active accounts and
   * optional `ChannelTypeID` / `AccountID` filter using batched `ResultType: 'count_only'` queries.
   * Prevents switching to `Needs Reply` (or any filtered view) from zeroing out `Inbox` counts.
   */
  public async GetViewCounts(
    provider: IMetadataProvider,
    user: UserInfo,
    filters: {
      AccountID?: string;
      ChannelTypeID?: string;
      IncludeInactiveAccounts?: boolean;
      TrustedAgentID?: string | null;
    } = {},
  ): Promise<InboxViewCountsSummary> {
    const empty: InboxViewCountsSummary = {
      Inbox: 0,
      NeedsReply: 0,
      Starred: 0,
      Snoozed: 0,
      Archive: 0,
      Sent: 0,
      Attachments: 0,
    };
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Threads')) {
      return empty;
    }

    const agentScope = await this.evaluateAgentListScope(provider, user, filters.TrustedAgentID, filters.AccountID);
    if (agentScope.Status !== 'ok') {
      return empty;
    }
    const agentAllowedIds = agentScope.AllowedAccountIDs;

    const partition = await this.loadSharedAccountPartition(provider, user);
    const sharedSet = new UUIDSet(partition.AuthorizedIDs);
    const unauthorizedSet = new UUIDSet(partition.UnauthorizedIDs);
    if (filters.AccountID && unauthorizedSet.Has(filters.AccountID)) {
      return empty;
    }

    const inactiveAccountIds =
      !filters.AccountID && !filters.IncludeInactiveAccounts
        ? await this.loadInactiveAccountIds(provider, user, partition.AuthorizedIDs)
        : new UUIDSet();

    let allowedAccountIds: string[] | null = agentAllowedIds ? [...agentAllowedIds] : null;
    if (filters.ChannelTypeID && filters.ChannelTypeID.trim()) {
      let channelAccountIds = await this.loadAccessibleAccountIdsForChannelType(
        provider,
        user,
        filters.ChannelTypeID.trim(),
        partition.AuthorizedIDs,
      );
      if (inactiveAccountIds.Size > 0) {
        channelAccountIds = channelAccountIds.filter((id) => !inactiveAccountIds.Has(id));
      }
      if (agentAllowedIds) {
        channelAccountIds = channelAccountIds.filter((id) => agentAllowedIds.Has(id));
      }
      allowedAccountIds = channelAccountIds;
      if (allowedAccountIds.length === 0) {
        return empty;
      }
      if (filters.AccountID && !allowedAccountIds.some((id) => UUIDsEqual(id, filters.AccountID!))) {
        return empty;
      }
    }

    const nowIso = new Date().toISOString();
    const baseClauses: string[] = [`DeletionState = 'Active'`];
    if (inactiveAccountIds.Size > 0) {
      baseClauses.push(
        `AccountID NOT IN (${[...inactiveAccountIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
      );
    }
    if (allowedAccountIds && !filters.AccountID) {
      baseClauses.push(`AccountID IN (${allowedAccountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (filters.AccountID) {
      baseClauses.push(`AccountID = '${EscapeSQLString(filters.AccountID)}'`);
    }

    const openClause = buildThreadStatusFilterClause('Open', nowIso);
    const snoozedClause = buildThreadStatusFilterClause('Snoozed', nowIso);
    const archivedClause = buildThreadStatusFilterClause('Archived', nowIso);

    const viewFilters: ReadonlyArray<{ Key: keyof InboxViewCountsSummary; Extra: string }> = [
      { Key: 'Inbox', Extra: openClause },
      { Key: 'NeedsReply', Extra: `${openClause} AND NeedsReply = 1` },
      { Key: 'Starred', Extra: `IsStarred = 1 AND Status <> 'Trash'` },
      { Key: 'Snoozed', Extra: snoozedClause },
      { Key: 'Archive', Extra: archivedClause },
    ];

    const [sentThreadIds, attachmentThreadIds] = await Promise.all([
      this.findSentThreadIds(provider, user, partition, sharedSet, filters.AccountID),
      this.findAttachmentThreadIds(
        provider,
        user,
        partition,
        sharedSet,
        filters.AccountID,
        allowedAccountIds,
      ),
    ]);
    const sentExtra =
      sentThreadIds.length > 0
        ? `Status <> 'Trash' AND ID IN (${sentThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`
        : null;
    const attachmentsExtra =
      attachmentThreadIds.length > 0
        ? `Status <> 'Trash' AND ID IN (${attachmentThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`
        : null;

    const rv = RunView.FromMetadataProvider(provider);
    const runOwn = !filters.AccountID || !sharedSet.Has(filters.AccountID);
    const runShared = filters.AccountID ? sharedSet.Has(filters.AccountID) : partition.AuthorizedIDs.length > 0;
    const totals: InboxViewCountsSummary = { ...empty };

    const countBatch = async (scopeClause: string, contextUser: UserInfo): Promise<void> => {
      const specs = viewFilters.map((vf) => ({
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: [scopeClause, ...baseClauses, vf.Extra].join(' AND '),
        ResultType: 'count_only' as const,
      }));
      let sentIdx = -1;
      if (sentExtra) {
        sentIdx = specs.length;
        specs.push({
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: [scopeClause, ...baseClauses, sentExtra].join(' AND '),
          ResultType: 'count_only' as const,
        });
      }
      let attachmentsIdx = -1;
      if (attachmentsExtra) {
        attachmentsIdx = specs.length;
        specs.push({
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: [scopeClause, ...baseClauses, attachmentsExtra].join(' AND '),
          ResultType: 'count_only' as const,
        });
      }
      const results = await rv.RunViews(specs, contextUser);
      for (let i = 0; i < viewFilters.length; i++) {
        const res = results[i];
        if (res?.Success) {
          totals[viewFilters[i]!.Key] += typeof res.TotalRowCount === 'number' ? res.TotalRowCount : 0;
        }
      }
      if (sentIdx >= 0) {
        const sentRes = results[sentIdx];
        if (sentRes?.Success) {
          totals.Sent += typeof sentRes.TotalRowCount === 'number' ? sentRes.TotalRowCount : 0;
        }
      }
      if (attachmentsIdx >= 0) {
        const attRes = results[attachmentsIdx];
        if (attRes?.Success) {
          totals.Attachments += typeof attRes.TotalRowCount === 'number' ? attRes.TotalRowCount : 0;
        }
      }
    };

    if (runOwn) {
      await countBatch(this.buildOwnNonSharedVisibilityClause(user.ID, partition.AllIDs), user);
    }
    if (runShared) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedScope = filters.AccountID
        ? `AccountID = '${EscapeSQLString(filters.AccountID)}'`
        : `AccountID IN (${partition.AuthorizedIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
      await countBatch(sharedScope, systemUser);
    }

    return totals;
  }

  /**
   * Batch-validates persisted `triageProvenance.SourceManifest` across list/search threads so
   * revoked or FLS-withdrawn triage summaries are scrubbed before returning rows (R3-H1).
   */
  private computeSourceManifestHash(
    entityId: string,
    recordId: string,
    fields: Record<string, unknown> | undefined,
    citedFields?: ReadonlyArray<string>,
  ): string {
    const sourceMap = fields ?? {};
    const keys =
      citedFields && citedFields.length > 0
        ? Array.from(new Set(citedFields.map((f) => f.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
        : Object.keys(sourceMap).sort((a, b) => a.localeCompare(b));
    const lowerMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(sourceMap)) {
      lowerMap.set(k.toLowerCase(), v);
    }
    const payload = {
      e: entityId.trim().toLowerCase(),
      r: recordId.trim().toLowerCase(),
      f: keys.map((k) => [k.toLowerCase(), lowerMap.get(k.toLowerCase()) ?? null]),
    };
    return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
  }

  private async buildVerifiedSourceManifestEntries(
    provider: IMetadataProvider,
    user: UserInfo,
    refs: ReadonlyArray<{ EntityID: string; RecordID: string; Fields?: ReadonlyArray<string>; FieldValues?: Record<string, unknown> }>,
  ): Promise<Array<{ EntityID: string; RecordID: string; Fields: string[]; SourceHash: string; EntityName?: string; LiveDisplayName?: string }>> {
    const out: Array<{ EntityID: string; RecordID: string; Fields: string[]; SourceHash: string; EntityName?: string; LiveDisplayName?: string }> = [];
    const seen = new Set<string>();
    const resolver = new DeterministicT0Resolver();
    const principal = CreatePrincipalContext(user);
    for (const ref of refs) {
      const entId = ref.EntityID?.trim();
      const recId = ref.RecordID?.trim();
      if (!entId || !recId) continue;
      const key = `${entId.toLowerCase()}|${recId.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let fieldMap = ref.FieldValues;
      let entityName: string | undefined;
      let liveDisplayName: string | undefined;
      if (!fieldMap) {
        try {
          const access = await resolver.VerifyLiveRecordAccess(provider, principal, entId, recId);
          if (access.Allowed && access.Fields) {
            fieldMap = access.Fields;
            entityName = access.EntityName;
            liveDisplayName = access.DisplayName ?? access.ResolvedName;
          }
        } catch {
          fieldMap = undefined;
        }
      }
      // R3-H1: NEVER emit an incomplete ID-only manifest entry when live field verification fails!
      if (!fieldMap) continue;
      const fieldNames =
        ref.Fields && ref.Fields.length > 0
          ? Array.from(new Set(ref.Fields.map((f) => f.trim()).filter(Boolean)))
          : Object.keys(fieldMap).filter((k) => k.trim().length > 0);
      const sourceHash = this.computeSourceManifestHash(
        entId,
        recId,
        fieldMap,
        fieldNames.length > 0 ? fieldNames : undefined,
      );
      out.push({
        EntityID: entId,
        RecordID: recId,
        Fields: fieldNames,
        SourceHash: sourceHash,
        ...(entityName ? { EntityName: entityName } : {}),
        ...(liveDisplayName ? { LiveDisplayName: liveDisplayName } : {}),
      });
    }
    return out;
  }

  /**
   * Single unified live provenance verifier shared across GetThread, GetTriageInspection,
   * ListThreads, and Search (R3-H1, SPEC.md:90):
   * - Verifies live caller RLS via DeterministicT0Resolver.VerifyLiveRecordAccess (fail closed on throw/deny).
   * - Verifies field-level FLS for every cited field AND fails closed for legacy ID-only manifests
   *   when the target entity has active FLS denying any read field to the caller.
   * - Verifies SourceHash when present so withdrawn/mutated source facts invalidate stale generated prose.
   */
  private async isSourceManifestRevokedOrStale(
    provider: IMetadataProvider,
    user: UserInfo,
    manifest: unknown,
    verifyCache?: Map<string, ReturnType<DeterministicT0Resolver['VerifyLiveRecordAccess']>>,
  ): Promise<boolean> {
    if (!Array.isArray(manifest) || manifest.length === 0) return false;
    const resolver = new DeterministicT0Resolver();
    const principal = CreatePrincipalContext(user);
    const cache = verifyCache ?? new Map<string, ReturnType<DeterministicT0Resolver['VerifyLiveRecordAccess']>>();
    for (const entry of manifest) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const entId = typeof obj['EntityID'] === 'string' ? obj['EntityID'].trim() : '';
      const recId = typeof obj['RecordID'] === 'string' ? obj['RecordID'].trim() : '';
      if (!entId || !recId) continue;
      const ck = `${entId.toLowerCase()}|${recId.toLowerCase()}`;
      let accessPromise = cache.get(ck);
      if (!accessPromise) {
        accessPromise = resolver.VerifyLiveRecordAccess(provider, principal, entId, recId);
        cache.set(ck, accessPromise);
      }
      let access: Awaited<ReturnType<DeterministicT0Resolver['VerifyLiveRecordAccess']>>;
      try {
        access = await accessPromise;
      } catch {
        // Fail closed on live verification failure (R3-H1).
        return true;
      }
      if (!access.Allowed) {
        return true;
      }
      const entInfo = typeof provider.EntityByID === 'function' ? provider.EntityByID(entId) : undefined;
      const deniedFields = entInfo?.FieldLevelSecurityApplies ? entInfo.GetDeniedReadFields(user) : new Set<string>();
      const reqFields = Array.isArray(obj['Fields'])
        ? (obj['Fields'] as unknown[]).filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        : [];
      if (reqFields.length > 0) {
        const liveFieldKeys = new Set(Object.keys(access.Fields ?? {}).map((k) => k.toLowerCase()));
        for (const rf of reqFields) {
          const rfLower = rf.trim().toLowerCase();
          if (deniedFields.has(rfLower) || (liveFieldKeys.size > 0 && !liveFieldKeys.has(rfLower))) {
            return true;
          }
        }
      } else if (deniedFields.size > 0) {
        // Legacy ID-only manifest cannot prove it avoided FLS-restricted fields -> fail closed (R3-H1)!
        return true;
      }
      const storedHash = typeof obj['SourceHash'] === 'string' ? obj['SourceHash'].trim() : '';
      if (storedHash) {
        if (!access.Fields) {
          return true;
        }
        const liveHash = this.computeSourceManifestHash(
          entId,
          recId,
          access.Fields,
          reqFields.length > 0 ? reqFields : undefined,
        );
        if (liveHash !== storedHash) {
          return true;
        }
      } else {
        // Incomplete manifest entry without SourceHash cannot prove cited source values have not changed -> fail closed (R3-H1)!
        return true;
      }
    }
    return false;
  }

  private async scrubRevokedThreadTriageSummaries(
    provider: IMetadataProvider,
    user: UserInfo,
    threads: ReadonlyArray<MJInboxThreadEntity>,
    sharedSet: UUIDSet,
  ): Promise<void> {
    const withSummaries = threads.filter((t) => Boolean(t.TriageSummary && t.TriageSummary.trim()));
    if (withSummaries.length === 0 || !provider.EntityByName('MJ: Inbox Messages')) return;
    const rv = RunView.FromMetadataProvider(provider);
    const ownThreads = withSummaries.filter((t) => !sharedSet.Has(t.AccountID));
    const sharedThreads = withSummaries.filter((t) => sharedSet.Has(t.AccountID));
    const ownIds = ownThreads.map((t) => t.ID);
    const sharedIds = sharedThreads.map((t) => t.ID);
    const rows: Array<{ ThreadID?: string; MetadataJSON?: string | null }> = [];
    const failedThreadIds = new Set<string>();

    if (ownIds.length > 0) {
      try {
        const res = await rv.RunView<{ ThreadID?: string; MetadataJSON?: string | null }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ThreadID IN (${ownIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')}) AND MetadataJSON IS NOT NULL`,
            Fields: ['ThreadID', 'MetadataJSON'],
            ResultType: 'simple',
          },
          user,
        );
        if (res.Success && Array.isArray(res.Results)) {
          rows.push(...res.Results);
        } else {
          // Fail closed: withhold unverified persisted triage summaries when provenance lookup fails (R3-H1).
          for (const id of ownIds) failedThreadIds.add(id.toLowerCase());
        }
      } catch {
        for (const id of ownIds) failedThreadIds.add(id.toLowerCase());
      }
    }
    if (sharedIds.length > 0) {
      try {
        const sysUser = await this.resolveSystemUser(provider, user);
        const res = await rv.RunView<{ ThreadID?: string; MetadataJSON?: string | null }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ThreadID IN (${sharedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')}) AND MetadataJSON IS NOT NULL`,
            Fields: ['ThreadID', 'MetadataJSON'],
            ResultType: 'simple',
          },
          sysUser,
        );
        if (res.Success && Array.isArray(res.Results)) {
          rows.push(...res.Results);
        } else {
          for (const id of sharedIds) failedThreadIds.add(id.toLowerCase());
        }
      } catch {
        for (const id of sharedIds) failedThreadIds.add(id.toLowerCase());
      }
    }

    for (const thread of withSummaries) {
      if (failedThreadIds.has(thread.ID.trim().toLowerCase())) {
        thread.TriageSummary = null;
      }
    }

    const manifestsByThread = new Map<string, Array<{ EntityID: string; RecordID: string; Fields?: ReadonlyArray<string>; SourceHash?: string }>>();
    for (const r of rows) {
      if (!r.ThreadID || !r.MetadataJSON) continue;
      const prov = ExtractTriageProvenance(r.MetadataJSON);
      if (!prov?.SourceManifest || prov.SourceManifest.length === 0) continue;
      const key = r.ThreadID.trim().toLowerCase();
      const list = manifestsByThread.get(key) ?? [];
      list.push(...prov.SourceManifest);
      manifestsByThread.set(key, list);
    }
    if (manifestsByThread.size === 0) return;

    const verifyCache = new Map<string, ReturnType<DeterministicT0Resolver['VerifyLiveRecordAccess']>>();
    for (const thread of withSummaries) {
      if (!thread.TriageSummary) continue;
      const manifest = manifestsByThread.get(thread.ID.trim().toLowerCase());
      if (!manifest || manifest.length === 0) continue;
      if (await this.isSourceManifestRevokedOrStale(provider, user, manifest, verifyCache)) {
        thread.TriageSummary = null;
      }
    }
  }

  private async loadInactiveAccountIds(
    provider: IMetadataProvider,
    user: UserInfo,
    authorizedSharedIds: ReadonlyArray<string>,
  ): Promise<UUIDSet> {
    const out = new UUIDSet();
    const rv = RunView.FromMetadataProvider(provider);
    const ownRes = await rv.RunView<{ ID: string; IsActive?: boolean }>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID', 'IsActive'],
        ExtraFilter: '',
        ResultType: 'simple',
      },
      user,
    );
    if (ownRes.Success) {
      for (const r of ownRes.Results) {
        if (r.ID && r.IsActive === false) out.Add(r.ID);
      }
    }
    if (authorizedSharedIds.length > 0) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedRes = await rv.RunView<{ ID: string; IsActive?: boolean }>(
        {
          EntityName: 'MJ: Inbox Accounts',
          Fields: ['ID', 'IsActive'],
          ExtraFilter:
            `ID IN (${authorizedSharedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (sharedRes.Success) {
        for (const r of sharedRes.Results) {
          if (r.ID && r.IsActive === false) out.Add(r.ID);
        }
      }
    }
    return out;
  }



  /**
   * Search principal-scoped threads across readable thread headers (`Subject`, `Snippet`)
   * AND readable message content (`BodyPlainText`, `Subject`, `SenderAddress`, `SenderName`).
   * Leaves every FLS-denied field out of the `LIKE` predicates, keeps the caller's own
   * non-shared rows loaded as `user`, projects shared-grant rows for the caller, and
   * excludes revoked `Org Shared` accounts.
   */
  public async Search(
    provider: IMetadataProvider,
    user: UserInfo,
    filters: {
      AccountID?: string;
      Status?: string;
      CategoryID?: string;
      Priority?: string;
      UnreadOnly?: boolean;
      TagName?: string;
      Query?: string;
      Limit?: number;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Threads: MJInboxThreadEntity[];
    ThreadSummaries: InboxThreadSummary[];
    TotalCount: number;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const query = filters.Query?.trim();
    if (!query) {
      return this.ListThreads(provider, user, filters);
    }
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Threads')) {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }
    if (getFailedRevocationQueue().size > 0) {
      void DrainFailedInboxRevocationTasks().catch(() => undefined);
    }

    const agentScope = await this.evaluateAgentListScope(provider, user, filters.TrustedAgentID, filters.AccountID);
    if (agentScope.Status === 'not_bound') {
      return {
        Threads: [],
        ThreadSummaries: [],
        TotalCount: 0,
        ErrorCode: agentScope.Denial.ErrorCode,
        ErrorMessage: agentScope.Denial.ErrorMessage,
        BindingDenial: agentScope.Denial,
      };
    }
    if (agentScope.Status === 'empty') {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }
    const agentAllowedIds = agentScope.AllowedAccountIDs;

    const partition = await this.loadSharedAccountPartition(provider, user);
    const sharedSet = new UUIDSet(partition.AuthorizedIDs);
    const unauthorizedSet = new UUIDSet(partition.UnauthorizedIDs);
    if (filters.AccountID && unauthorizedSet.Has(filters.AccountID)) {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }

    const escaped = EscapeSQLString(EscapeInboxLikePattern(query));
    const deniedThreadFields = this.getDeniedReadFields(provider, user, 'MJ: Inbox Threads');
    const threadLikeParts = ['Subject', 'Snippet']
      .filter((f) => !deniedThreadFields.has(f.toLowerCase()))
      .map((f) => `${f} LIKE '%${escaped}%' ESCAPE '\\'`);

    const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
    const deniedMessageFields = canReadMessages
      ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
      : new Set<string>();
    const msgLikeParts = canReadMessages
      ? ['BodyPlainText', 'Subject', 'SenderAddress', 'SenderName']
          .filter((f) => !deniedMessageFields.has(f.toLowerCase()))
          .map((f) => `${f} LIKE '%${escaped}%' ESCAPE '\\'`)
      : [];

    if (threadLikeParts.length === 0 && msgLikeParts.length === 0) {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }

    const matchedThreadIds = await this.findSearchMatchedThreadIds(
      provider,
      user,
      partition,
      sharedSet,
      msgLikeParts,
      filters.AccountID,
      agentAllowedIds,
    );

    const now = new Date();
    const inactiveAccountIds = !filters.AccountID
      ? await this.loadInactiveAccountIds(provider, user, partition.AuthorizedIDs)
      : new UUIDSet();
    const commonClauses: string[] = [`DeletionState = 'Active'`];
    if (inactiveAccountIds.Size > 0) {
      commonClauses.push(
        `AccountID NOT IN (${[...inactiveAccountIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
      );
    }
    if (agentAllowedIds && !filters.AccountID) {
      commonClauses.push(
        `AccountID IN (${[...agentAllowedIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
      );
    }
    if (filters.Status) commonClauses.push(buildThreadStatusFilterClause(filters.Status, now.toISOString()));
    if (filters.CategoryID) commonClauses.push(`TriageCategoryID = '${EscapeSQLString(filters.CategoryID)}'`);
    if (filters.Priority) commonClauses.push(`TriagePriority = '${EscapeSQLString(filters.Priority)}'`);
    if (filters.UnreadOnly) commonClauses.push('IsRead = 0');

    if (filters.TagName && filters.TagName.trim()) {
      const taggedIds = await this.loadThreadIdsForTag(provider, user, filters.TagName.trim());
      if (taggedIds.length === 0) {
        return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
      }
      commonClauses.push(`ID IN (${taggedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }

    // Optional pre-filtered semantic vector search (zero prose in metadata + mandatory OwnerUserID/AccountID pushdown
    // + live caller-authorized message hydration checking complete routing tuple + Subject/BodyPlainText/MetadataJSON FLS, R1-H16, R2-H6).
    const semanticService = GetInboxSemanticVectorService();
    await semanticService.EnsureAutoConfigured(provider, user);
    const canReadMessagesForSemantic = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
    const messagesEntityForFls = provider.EntityByName('MJ: Inbox Messages');
    const messageDeniedReadFields = messagesEntityForFls?.FieldLevelSecurityApplies
      ? messagesEntityForFls.GetDeniedReadFields(user)
      : new Set<string>();
    const callerCanReadMessageBody = canReadMessagesForSemantic && !messageDeniedReadFields.has('bodyplaintext');
    const callerCanReadMessageSubject = canReadMessagesForSemantic && !messageDeniedReadFields.has('subject');
    const callerCanReadMessageMetadata = canReadMessagesForSemantic && !messageDeniedReadFields.has('metadatajson');
    const canReadSemanticMessages = callerCanReadMessageBody && callerCanReadMessageSubject;
    const canReadSemanticAttachments = callerCanReadMessageBody && callerCanReadMessageMetadata;

    if (semanticService.IsConfigured && (canReadSemanticMessages || canReadSemanticAttachments)) {
      const personalAccountIds = await this.loadActivePersonalAccountIdsForSemanticSearch(
        provider,
        user,
        sharedSet,
        inactiveAccountIds,
        agentAllowedIds,
        filters.AccountID,
      );
      const authorizedSharedForSearch = partition.AuthorizedIDs.filter((id) => {
        if (inactiveAccountIds.Has(id)) return false;
        if (agentAllowedIds && !agentAllowedIds.Has(id)) return false;
        if (filters.AccountID && !UUIDsEqual(id, filters.AccountID)) return false;
        return true;
      });
      const semanticHits = await semanticService.SearchPreFiltered(user, query, {
            Provider: provider,
            PersonalAccountIDs: personalAccountIds,
        AuthorizedSharedAccountIDs: authorizedSharedForSearch,
        TopK: Math.max((filters.Limit ?? DEFAULT_THREAD_LIMIT) * 2, 20),
      });
      const allowedAccountIdSet = new UUIDSet([...personalAccountIds, ...authorizedSharedForSearch]);
      const hitMessageIds = Array.from(
        new Set(semanticHits.map((h) => h.RecordID?.trim()).filter((id): id is string => Boolean(id))),
      );
      if (hitMessageIds.length > 0) {
        const verifiedMsgThreadIds = await this.verifyLiveSemanticHitMessages(
          provider,
          user,
          hitMessageIds,
          semanticHits,
          allowedAccountIdSet,
          sharedSet,
          {
            CanReadMessageContent: canReadSemanticMessages,
            CanReadAttachmentContent: canReadSemanticAttachments,
          },
        );
        for (const tid of verifiedMsgThreadIds) {
          matchedThreadIds.add(tid);
        }
      }
    }

    const textClauses = [...threadLikeParts];
    if (matchedThreadIds.size > 0) {
      const inList = [...matchedThreadIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      textClauses.push(`ID IN (${inList})`);
    }
    if (textClauses.length === 0) {
      return { Threads: [], ThreadSummaries: [], TotalCount: 0 };
    }
    commonClauses.push(`(${textClauses.join(' OR ')})`);

    const page = await this.queryPartitionedThreads(
      provider,
      user,
      partition,
      sharedSet,
      commonClauses,
      filters.AccountID,
      filters.Limit ?? DEFAULT_THREAD_LIMIT,
      0,
    );
    let visibleThreads =
      inactiveAccountIds.Size > 0
        ? page.Threads.filter((t) => !inactiveAccountIds.Has(t.AccountID))
        : page.Threads;
    if (agentAllowedIds) {
      visibleThreads = visibleThreads.filter((t) => agentAllowedIds.Has(t.AccountID));
    }
    await this.scrubRevokedThreadTriageSummaries(provider, user, visibleThreads, sharedSet);
    const summaries = await this.buildThreadSummaries(provider, user, visibleThreads, sharedSet);
    return { Threads: visibleThreads, ThreadSummaries: summaries, TotalCount: visibleThreads.length };
  }

  /**
   * Load full thread details with ordered messages, principal-bound entity links
   * (with live RLS/FLS check applied to every `Shared Snapshot` link), native tags,
   * and the driver-computed reply `AudienceHash` matching `SendOrReply`.
   *
   * Enforces entity Read permission and projects shared-grant `Thread` and `Messages`
   * through `ProjectEntityValuesForUser` into caller-scoped entity objects before returning.
   */
  public async GetThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
    options?: { IncludeFrontDoorContext?: boolean },
  ): Promise<{
    Thread: MJInboxThreadEntity | null;
    Messages: MJInboxMessageEntity[];
    Links: MJInboxEntityLinkEntity[];
    ReanchoredLinks: ReanchoredInboxLink[];
    Tags: string[];
    AudienceHash: string | null;
    ReactionCapabilities?: InboxReactionCapabilities;
    AudienceRecipients?: InboxRecipient[] | null;
    FrontDoorContext?: InboxDeterministicFrontDoorContext | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    if (getFailedRevocationQueue().size > 0) {
      void DrainFailedInboxRevocationTasks().catch(() => undefined);
    }
    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, trustedAgentId);
    if (gated.Status === 'not_found') {
      return { Thread: null, Messages: [], Links: [], ReanchoredLinks: [], Tags: [], AudienceHash: null };
    }
    if (gated.Status === 'not_bound') {
      return {
        Thread: null,
        Messages: [],
        Links: [],
        ReanchoredLinks: [],
        Tags: [],
        AudienceHash: null,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    const { Thread: rawThread, IsSharedGrant, Account: account } = gated;
    const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
    const deniedMsgFields = canReadMessages
      ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
      : new Set<string>();
    const canReadBody = canReadMessages && !deniedMsgFields.has('bodyplaintext');

    const canReadLinks = this.canReadEntity(provider, user, 'MJ: Inbox Entity Links');
    const deniedLinkFields = canReadLinks
      ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Entity Links')
      : new Set<string>();
    const canReadLinkAnchor = canReadLinks && !deniedLinkFields.has('textquoteanchorjson');
    const canReadLinkDisplayName = canReadLinks && !deniedLinkFields.has('targetdisplayname');
    const canExposeAnchorQuote = canReadBody && canReadLinkAnchor;

    const rv = RunView.FromMetadataProvider(provider);
    const [rawMessagesOutcome, linkRes, tags, resolvedPolicy] = await Promise.all([
      canReadMessages
        ? this.loadThreadMessagesWithStatus(provider, user, rawThread.ID, IsSharedGrant)
        : Promise.resolve({ Success: true, Messages: [] as MJInboxMessageEntity[] }),
      canReadLinks
        ? rv.RunView<MJInboxEntityLinkEntity>(
            {
              EntityName: 'MJ: Inbox Entity Links',
              ExtraFilter: `ThreadID = '${EscapeSQLString(rawThread.ID)}'`,
              ResultType: 'entity_object',
            },
            user,
          )
        : Promise.resolve({ Success: true, Results: [] as MJInboxEntityLinkEntity[] }),
      this.loadTagsForThread(provider, user, rawThread.ID),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);

    const rawMessages = rawMessagesOutcome.Messages;
    if (!canReadMessages || !rawMessagesOutcome.Success) {
      // R3-H1: Fail closed when messages cannot be read or failed to load so stale TriageSummary is never served unverified!
      rawThread.TriageSummary = null;
    }
    const rawMessagesById = new Map<string, MJInboxMessageEntity>();
    for (const m of rawMessages) {
      if (typeof m.BodyPlainText === 'string') {
        m.BodyPlainText = NormalizeCanonicalText(m.BodyPlainText);
      }
      if (typeof m.Subject === 'string') {
        m.Subject = NormalizeCanonicalText(m.Subject);
      }
      rawMessagesById.set(m.ID.toLowerCase(), m);
    }

    const sharedVerifyResolver = new DeterministicT0Resolver();
    const sharedVerifyCache: InboxFrontDoorVerifyCache = new Map();
    const verifiedLinks = await this.verifyAndFilterLinksForCaller(
      provider,
      user,
      linkRes.Success ? linkRes.Results : [],
      canReadLinkDisplayName,
      sharedVerifyResolver,
      sharedVerifyCache,
      canExposeAnchorQuote && !['targetentityid', 'targetrecordid', 'resolverid', 'state', 'messageid', 'confidence']
        .some(field => deniedLinkFields.has(field)) ? rawMessagesById : undefined,
    );

    const reanchoredLinks = verifiedLinks.map(({ Link: link, VerifiedDisplayName, Mention }): ReanchoredInboxLink => {
      let anchorResult: ReanchorResult | null = null;
      const parsedAnchor =
        canExposeAnchorQuote && link.TextQuoteAnchorJSON
          ? ParseInboxTextQuoteAnchor(link.TextQuoteAnchorJSON)
          : null;
      if (canExposeAnchorQuote && parsedAnchor && link.MessageID) {
        const msg = rawMessagesById.get(link.MessageID.toLowerCase());
        if (msg?.BodyPlainText) {
          anchorResult = ReanchorTextQuote(parsedAnchor, msg.BodyPlainText, this.hmacSecret);
        }
      }
      return {
        ...(Mention ?? (link.LinkKind === 'Inline T0' ? { SourceOrigin: 'DeterministicT0', VisualCategory: 'EntityRecord',
          IsConfirmed: link.State === 'Confirmed', IsAIMatched: false } : {})),
        LinkID: link.ID,
        MessageID: link.MessageID ?? null,
        TargetEntityID: link.TargetEntityID,
        TargetRecordID: link.TargetRecordID,
        TargetDisplayName: VerifiedDisplayName,
        LinkKind: link.LinkKind,
        State: link.State,
        Confidence: link.Confidence,
        MatchedText: canExposeAnchorQuote ? (parsedAnchor?.Exact ?? null) : null,
        Anchor: anchorResult,
      };
    });

    // R7-H3: Preserve pre-projection body-anchor classification BEFORE FLS/body redaction strips TextQuoteAnchorJSON
    // so redacted body mentions can NEVER be misclassified as unanchored sender links!
    const preProjectionAnchoredLinkIds = new Set<string>();
    for (const { Link: rawLink } of verifiedLinks) {
      if (rawLink.ID && rawLink.TextQuoteAnchorJSON && rawLink.TextQuoteAnchorJSON.trim().length > 0) {
        preProjectionAnchoredLinkIds.add(rawLink.ID.trim().toLowerCase());
      }
    }
    const links = await Promise.all(
      verifiedLinks.map(({ Link: link, VerifiedDisplayName }) =>
        this.projectEntityLinkForCaller(provider, user, link, {
          CanExposeAnchorQuote: canExposeAnchorQuote,
          CanReadLinkAnchor: canReadLinkAnchor,
          CanReadLinkDisplayName: canReadLinkDisplayName,
          VerifiedDisplayName: VerifiedDisplayName,
        }),
      ),
    );

    const thread = IsSharedGrant
      ? await this.projectEntityForCaller(provider, user, 'MJ: Inbox Threads', rawThread)
      : rawThread;
    const messages = IsSharedGrant
      ? await Promise.all(
          rawMessages.map((m) => this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m)),
        )
      : rawMessages;

    // R4-H11: Compute GetThread AudienceHash + authoritative caller-visible AudienceRecipients
    // AFTER shared-user FLS projection and ONLY when the caller can read message audience fields.
    const canExposeThreadAudience =
      canReadMessages &&
      rawMessagesOutcome.Success &&
      !deniedMsgFields.has('recipientsjson') &&
      !deniedMsgFields.has('senderaddress');
    const effectiveInternalDomains = ResolveEffectiveInternalDomains(
      resolvedPolicy.EffectivePolicy.InternalDomains,
      account?.AddressOrHandle,
      { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
    );

    // Lazy self-heal for stale email IsExternalAudience flags (e.g. threads synced before
    // InternalDomains configuration or outside the active sync window). Strictly owner-only
    // (!IsSharedGrant) and email-only so a shared viewer's broader policy can NEVER de-escalate
    // an owner's narrowed InternalDomains governance, and Teams/Slack classifications stay untouched (M1).
    if (
      !IsSharedGrant &&
      canExposeThreadAudience &&
      effectiveInternalDomains.length > 0 &&
      rawMessages.length > 0 &&
      rawMessages.every((m) => !m.SourceChannelKind || m.SourceChannelKind === 'Email')
    ) {
      const recomputed = ComputeEmailThreadExternalStatusFromMessages(rawMessages, effectiveInternalDomains);
      const nextExtJson =
        recomputed.IsExternalAudience && recomputed.ExternalParticipants.length > 0
          ? JSON.stringify(recomputed.ExternalParticipants)
          : null;
      if (
        rawThread.IsExternalAudience !== recomputed.IsExternalAudience ||
        (rawThread.ExternalParticipantsJSON ?? null) !== nextExtJson
      ) {
        rawThread.IsExternalAudience = recomputed.IsExternalAudience;
        rawThread.ExternalParticipantsJSON = nextExtJson;
        thread.IsExternalAudience = recomputed.IsExternalAudience;
        thread.ExternalParticipantsJSON = nextExtJson;
        try {
          await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Threads'], () => rawThread.Save());
        } catch {
          // Best-effort lazy heal: never fail GetThread on read-only permissions
        }
      }
    }
    const canonicalReply = canExposeThreadAudience
      ? BuildCanonicalReplyAudience(
          messages,
          'Reply',
          account?.AddressOrHandle ?? user.Email,
          [],
          effectiveInternalDomains,
        )
      : [];
    const threadAudience = canExposeThreadAudience
      ? await this.resolveNonFatalThreadAudience(
          provider,
          user,
          account,
          NormalizeThreadProviderTarget(rawThread.ProviderThreadID),
          messages,
          canonicalReply,
          effectiveInternalDomains,
        )
      : { AudienceHash: null, AudienceRecipients: null };
    const audienceHash = threadAudience.AudienceHash;
    const audienceRecipients = threadAudience.AudienceRecipients;

    // Revalidate persisted draftSourceManifest AND triageProvenance.SourceManifest via unified verifier (R3-H1).
    const checkManifestRevoked = async (manifest: unknown): Promise<boolean> =>
      this.isSourceManifestRevokedOrStale(provider, user, manifest, sharedVerifyCache);
    for (const msg of messages) {
      if (!msg.MetadataJSON || !msg.MetadataJSON.trim()) continue;
      let parsedMeta: Record<string, unknown> | null = null;
      try {
        const raw = JSON.parse(msg.MetadataJSON) as unknown;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsedMeta = raw as Record<string, unknown>;
        }
      } catch {
        parsedMeta = null;
      }
      if (!parsedMeta) continue;
      let metaChanged = false;
      const nextMeta: Record<string, unknown> = { ...parsedMeta };
      if (msg.IsDraft && await checkManifestRevoked(parsedMeta['draftSourceManifest'])) {
        msg.Subject = null;
        msg.BodyPlainText = null;
        msg.BodyHTML = null;
        nextMeta['draftRevokedStale'] = true;
        delete nextMeta['draftSourceManifest'];
        metaChanged = true;
      }
      const rawProv = parsedMeta['triageProvenance'];
      if (rawProv && typeof rawProv === 'object' && !Array.isArray(rawProv)) {
        const provObj = rawProv as Record<string, unknown>;
        if (await checkManifestRevoked(provObj['SourceManifest'])) {
          thread.TriageSummary = null;
          nextMeta['triageProvenance'] = {
            ...provObj,
            Reasoning: null,
            FollowUp: null,
            DraftProposal: null,
            SourceManifest: [],
            RevokedStale: true,
          };
          metaChanged = true;
        }
      }
      if (metaChanged) {
        msg.MetadataJSON = JSON.stringify(nextMeta);
      }
      // Project reactions per-viewer on Org Shared mailboxes so ReactedByMe never leaks across callers (H2).
      if (account?.AccountScope === 'Org Shared' && Array.isArray(nextMeta['reactions'])) {
        const parsedReactions = parseReactionsFromMetadataJson(msg.MetadataJSON);
        const projected = ProjectReactionsForViewer(
          parsedReactions,
          { UserID: user.ID, Email: user.Email, Name: user.Name },
          { IsOrgShared: true },
        );
        nextMeta['reactions'] = projected;
        msg.MetadataJSON = JSON.stringify(nextMeta);
      }
      // Shared non-owners viewing a personal mailbox thread cannot RSVP on the owner's calendar.
      const isPersonalSharedNonOwner =
        account?.AccountScope !== 'Org Shared' &&
        isSharedNonOwnerThread(rawThread, user.ID, IsSharedGrant);
      if (isPersonalSharedNonOwner && nextMeta['meetingInvite']) {
        const parsedInvite = parseMeetingInviteFromMetadataJson(msg.MetadataJSON);
        if (parsedInvite && parsedInvite.CanRespond) {
          nextMeta['meetingInvite'] = { ...parsedInvite, CanRespond: false };
          msg.MetadataJSON = JSON.stringify(nextMeta);
        }
      }
    }

    const frontDoorContext = options?.IncludeFrontDoorContext === false ? null : await BuildDeterministicFrontDoorContext(
      provider,
      user,
      thread,
      messages,
      links,
      sharedVerifyResolver,
      sharedVerifyCache,
      preProjectionAnchoredLinkIds,
    );

    const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
    const resolvedChannelKind = ResolveSourceChannelKind({
      ThreadMessages: rawMessages,
      ThreadProviderID: rawThread.ProviderThreadID,
      ChannelType: channelType,
    });
    const reactionCapabilities = channelType
      ? this.ResolveReactionCapabilitiesForDriver(channelType.DriverClass, resolvedChannelKind)
      : { ...UNSUPPORTED_REACTION_CAPABILITIES };

    return {
      Thread: thread,
      Messages: messages,
      Links: links,
      ReanchoredLinks: reanchoredLinks,
      Tags: tags,
      AudienceHash: audienceHash,
      ReactionCapabilities: reactionCapabilities,
      AudienceRecipients: audienceRecipients,
      FrontDoorContext: frontDoorContext,
    };
  }

  /**
   * Returns only the deterministic `$0` Front Door context for a thread under live caller RLS/FLS.
   * Zero LLM calls; briefs belong strictly to external `BaseInboxAgentExtension` plugins.
   */
  public async GetFrontDoorContext(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
  ): Promise<{
    Found: boolean;
    FrontDoorContext: InboxDeterministicFrontDoorContext | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const res = await this.GetThread(provider, user, threadId, trustedAgentId);
    if (res.ErrorCode === 'AGENT_NOT_BOUND' && res.BindingDenial) {
      return {
        Found: false,
        FrontDoorContext: null,
        ErrorCode: res.ErrorCode,
        ErrorMessage: res.ErrorMessage,
        BindingDenial: res.BindingDenial,
      };
    }
    if (!res.Thread) {
      return { Found: false, FrontDoorContext: null };
    }
    return { Found: true, FrontDoorContext: res.FrontDoorContext ?? null };
  }

  /**
   * Resolves an inline sender disambiguation picker ("Which Maya Chen?"):
   * - Verifies live caller RLS/FLS access to the chosen `(EntityID, RecordID)` (fail-closed).
   * - Persists `State = 'Confirmed'` on `MJ: Inbox Entity Links` scoped to `ResolvedForUserID = user.ID`.
   * - Dismisses competing unresolved sender links for that message/user and clears `senderCandidates`
   *   on personal (non-shared) threads.
   * - Remembers the choice in `MJ: User Settings` for non-shared addresses so the user answers once.
   */
  public async ConfirmSenderDisambiguation(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string;
      EntityID: string;
      RecordID: string;
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Success: boolean;
    LinkID?: string;
    FrontDoorContext?: InboxDeterministicFrontDoorContext | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const lockKey = `${(user?.ID ?? '').trim().toLowerCase()}|${(input.ThreadID ?? '').trim().toLowerCase()}`;
    // R2-H2: Share serialization gate on BOTH globalThis AND provider via Symbol.for so independently
    // loaded service modules (or isolated VM realms sharing a persistence layer) strictly serialize!
    const lockSym = Symbol.for('mj.inbox.senderConfirmLocks');
    const getOrCreateLockMap = (host: unknown): Map<string, Promise<unknown>> | null => {
      if (!host || (typeof host !== 'object' && typeof host !== 'function')) return null;
      const rec = host as Record<symbol, unknown>;
      let m = rec[lockSym] as Map<string, Promise<unknown>> | undefined;
      if (!(m instanceof Map)) {
        m = new Map<string, Promise<unknown>>();
        try {
          rec[lockSym] = m;
        } catch {
          return null;
        }
      }
      return m;
    };
    const lockMaps: Map<string, Promise<unknown>>[] = [];
    const globalMap = getOrCreateLockMap(globalThis);
    if (globalMap) lockMaps.push(globalMap);
    const providerMap = getOrCreateLockMap(provider);
    if (providerMap && providerMap !== globalMap) lockMaps.push(providerMap);
    if (lockMaps.length === 0) lockMaps.push(InboxService.senderConfirmLocks);

    const acquireOnMap = async (map: Map<string, Promise<unknown>>): Promise<() => void> => {
      const prior = map.get(lockKey) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const chained = prior.then(() => gate, () => gate);
      map.set(lockKey, chained);
      await prior.catch(() => undefined);
      return () => {
        release();
        if (map.get(lockKey) === chained) {
          map.delete(lockKey);
        }
      };
    };

    const releases: Array<() => void> = [];
    try {
      for (const m of lockMaps) {
        releases.push(await acquireOnMap(m));
      }
      return await this.confirmSenderDisambiguationSerialized(provider, user, input);
    } finally {
      for (let i = releases.length - 1; i >= 0; i--) {
        releases[i]!();
      }
    }
  }

  private async confirmSenderDisambiguationSerialized(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string;
      EntityID: string;
      RecordID: string;
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Success: boolean;
    LinkID?: string;
    FrontDoorContext?: InboxDeterministicFrontDoorContext | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    if (gated.Status === 'not_found') {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Thread not found.' };
    }

    const principal = CreatePrincipalContext(user);
    const t0 = new DeterministicT0Resolver();
    const access = await t0.VerifyLiveRecordAccess(provider, principal, input.EntityID, input.RecordID);
    if (!access.Allowed) {
      return {
        Success: false,
        ErrorCode: 'RECORD_INACCESSIBLE',
        ErrorMessage: access.Reason ?? 'Target record is not accessible under caller permissions.',
      };
    }

    const messages = await this.loadThreadMessages(provider, user, gated.Thread.ID, gated.IsSharedGrant);
    if (input.MessageID && input.MessageID.trim()) {
      const explicitMsg = messages.find((m) => UUIDsEqual(m.ID, input.MessageID!.trim()));
      if (!explicitMsg) {
        return {
          Success: false,
          ErrorCode: 'MESSAGE_NOT_FOUND',
          ErrorMessage: `Message '${input.MessageID}' does not belong to thread '${gated.Thread.ID}'.`,
        };
      }
    }
    const targetMessage =
      input.MessageID && input.MessageID.trim()
        ? messages.find((m) => UUIDsEqual(m.ID, input.MessageID!.trim())) ?? null
        : messages.slice().reverse().find((m) => !m.IsDraft && m.Direction === 'Inbound') ??
          messages[messages.length - 1] ??
          null;
    if (!targetMessage) {
      return {
        Success: false,
        ErrorCode: 'MESSAGE_NOT_FOUND',
        ErrorMessage: 'Thread has no message available for sender confirmation.',
      };
    }

    const persistedCandidates = ExtractSenderCandidatesFromMetadata(targetMessage.MetadataJSON);
    const targetEntityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, input.EntityID));
    const senderAddrLower = targetMessage.SenderAddress?.trim().toLowerCase() ?? '';
    const liveFields = access.Fields ?? {};

    // Reject records whose populated email field(s) contradict the message's SenderAddress (R2-H1, R2-H2).
    if (senderAddrLower) {
      const populatedRecordEmails: string[] = [];
      const emailFieldNames = new Set(
        (targetEntityInfo?.Fields ?? [])
          .filter(
            (f) =>
              (typeof f.ExtendedType === 'string' && f.ExtendedType.trim().toLowerCase() === 'email') ||
              f.Name.toLowerCase().includes('email'),
          )
          .map((f) => f.Name.toLowerCase()),
      );
      for (const [k, v] of Object.entries(liveFields)) {
        if (typeof v !== 'string') continue;
        const trimmed = v.trim().toLowerCase();
        if (!trimmed || !trimmed.includes('@')) continue;
        if (emailFieldNames.size === 0 || emailFieldNames.has(k.toLowerCase())) {
          populatedRecordEmails.push(trimmed);
        }
      }
      if (populatedRecordEmails.length > 0 && !populatedRecordEmails.includes(senderAddrLower)) {
        return {
          Success: false,
          ErrorCode: 'INVALID_SENDER_CANDIDATE',
          ErrorMessage: 'Selected record email contradicts the message sender address.',
        };
      }
    }

    // Recompute current live sender candidates under caller RLS/FLS so stale persisted snapshots are rejected (R2-H2).
    const rv = RunView.FromMetadataProvider(provider);
    const configuredResolverTargets = await this.loadConfiguredT0ResolverTargets(provider, user);
    const recomputed = await t0.ResolveCandidatesWithDisambiguation(
      provider,
      principal,
      '',
      this.hmacSecret,
      [],
      configuredResolverTargets,
      undefined,
      { SenderAddress: targetMessage.SenderAddress ?? null, SenderName: targetMessage.SenderName ?? null },
    );
    const liveCandidateKeySet = new Set<string>();
    for (const cand of recomputed.SenderCandidates) {
      if (cand.MatchedBy === 'Domain') continue;
      liveCandidateKeySet.add(`${cand.EntityID.trim().toLowerCase()}|${cand.RecordID.trim().toLowerCase()}`);
    }
    for (const linkCand of recomputed.Links) {
      // Exclude domain-only organization links from selectable person sender candidates (R2-H2).
      if (!linkCand.MatchedSender || linkCand.SenderMatchKind === 'Domain') continue;
      liveCandidateKeySet.add(`${linkCand.TargetEntityID.trim().toLowerCase()}|${linkCand.TargetRecordID.trim().toLowerCase()}`);
    }

    const selectedKey = `${input.EntityID.trim().toLowerCase()}|${input.RecordID.trim().toLowerCase()}`;
    const matchesLiveSender = liveCandidateKeySet.has(selectedKey);
    if (!matchesLiveSender) {
      return {
        Success: false,
        ErrorCode: 'INVALID_SENDER_CANDIDATE',
        ErrorMessage: 'Selected record is not a valid live sender candidate for this message.',
      };
    }

    const displayName = (access.DisplayName ?? input.RecordID).trim();
    let confirmedLink: MJInboxEntityLinkEntity | undefined;

    const executeConfirmAndDismiss = async (isTransactionalExecution: boolean): Promise<{ Ok: boolean; ErrorMessage?: string }> => {
      // R2-H2: Inside an active DB transaction, REQUIRE a real database row lock on parent InboxMessage
      // so separate OS processes / isolated transactions strictly serialize at the persistence boundary.
      // Fail closed if ExecuteSQL is unavailable, throws, or fails to lock the parent message row!
      if (isTransactionalExecution) {
        const sqlExecProvider = provider as unknown as {
          ExecuteSQL?: (sql: string, params?: unknown, options?: unknown, ctxUser?: UserInfo) => Promise<unknown>;
          PlatformKey?: string;
        };
        if (typeof sqlExecProvider.ExecuteSQL !== 'function') {
          return {
            Ok: false,
            ErrorMessage:
              'Transactional sender confirmation requires persistence-level row locking (ExecuteSQL unavailable, R2-H2).',
          };
        }
        const msgEntity = provider.EntityByName('MJ: Inbox Messages');
        const schemaName = msgEntity?.SchemaName?.trim() || '__mj';
        const baseTable = msgEntity?.BaseTable?.trim() || 'InboxMessage';
        const safeId = EscapeSQLString(targetMessage.ID);
        const isPg = (sqlExecProvider.PlatformKey ?? '').toLowerCase() === 'postgresql';
        const lockSql = isPg
          ? `SELECT "ID" FROM "${schemaName}"."${baseTable}" WHERE "ID" = '${safeId}' FOR UPDATE`
          : `SELECT [ID] FROM [${schemaName}].[${baseTable}] WITH (UPDLOCK, HOLDLOCK) WHERE [ID] = '${safeId}'`;
        try {
          const lockResult = await sqlExecProvider.ExecuteSQL(lockSql, undefined, undefined, user);
          const lockedRows = Array.isArray(lockResult)
            ? lockResult
            : lockResult && typeof lockResult === 'object'
              ? Array.isArray((lockResult as Record<string, unknown>)['rows'])
                ? ((lockResult as Record<string, unknown>)['rows'] as unknown[])
                : Array.isArray((lockResult as Record<string, unknown>)['recordset'])
                  ? ((lockResult as Record<string, unknown>)['recordset'] as unknown[])
                  : null
              : null;
          if (!lockedRows || lockedRows.length === 0) {
            return {
              Ok: false,
              ErrorMessage: `Parent InboxMessage '${targetMessage.ID}' row lock returned no rows; failing closed (R2-H2).`,
            };
          }
        } catch (lockErr) {
          return {
            Ok: false,
            ErrorMessage: `Failed acquiring parent InboxMessage row lock: ${lockErr instanceof Error ? lockErr.message : String(lockErr)} (R2-H2).`,
          };
        }
      }
      const existingRes = await rv.RunView<MJInboxEntityLinkEntity>(
        {
          EntityName: 'MJ: Inbox Entity Links',
          ExtraFilter: `ThreadID = '${EscapeSQLString(gated.Thread.ID)}' AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
          ResultType: 'entity_object',
        },
        user,
      );
      if (!existingRes.Success) {
        return {
          Ok: false,
          ErrorMessage: existingRes.ErrorMessage || 'Failed to load existing entity links for sender confirmation.',
        };
      }
      const existingLinks = existingRes.Results;
      confirmedLink = existingLinks.find(
        (l) =>
          !l.TextQuoteAnchorJSON &&
          UUIDsEqual(l.TargetEntityID, input.EntityID) &&
          l.TargetRecordID.toLowerCase() === input.RecordID.trim().toLowerCase() &&
          Boolean(l.MessageID && UUIDsEqual(l.MessageID, targetMessage.ID)),
      );
      const wasExistingLink = Boolean(confirmedLink);
      const priorLinkSnapshot = confirmedLink
        ? {
            State: confirmedLink.State,
            Confidence: confirmedLink.Confidence,
            TargetDisplayName: confirmedLink.TargetDisplayName,
            PreflightWarningsJSON: confirmedLink.PreflightWarningsJSON,
          }
        : null;

      if (confirmedLink) {
        confirmedLink.State = 'Confirmed';
        confirmedLink.Confidence = 1.0;
        confirmedLink.TargetDisplayName = TruncateToEntityFieldMaxLength(
          provider,
          'MJ: Inbox Entity Links',
          'TargetDisplayName',
          displayName,
          DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
        );
        confirmedLink.PreflightWarningsJSON = SENDER_CONFIRMATION_MARKER_JSON;
      } else {
        confirmedLink = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
        confirmedLink.ThreadID = gated.Thread.ID;
        confirmedLink.MessageID = targetMessage.ID;
        confirmedLink.ResolvedForUserID = user.ID;
        confirmedLink.TargetEntityID = input.EntityID;
        confirmedLink.TargetRecordID = input.RecordID.trim();
        confirmedLink.TargetDisplayName = TruncateToEntityFieldMaxLength(
          provider,
          'MJ: Inbox Entity Links',
          'TargetDisplayName',
          displayName,
          DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
        );
        confirmedLink.LinkKind = 'Private Link';
        confirmedLink.Confidence = 1.0;
        confirmedLink.State = 'Confirmed';
        confirmedLink.PreflightWarningsJSON = SENDER_CONFIRMATION_MARKER_JSON;
      }

      const competingLinksToDismiss: Array<{ Link: MJInboxEntityLinkEntity; PriorState: MJInboxEntityLinkEntity['State'] }> = [];
      for (const other of existingLinks) {
        if (confirmedLink && other.ID && confirmedLink.ID && UUIDsEqual(other.ID, confirmedLink.ID)) continue;
        if (other.State !== 'Active' && other.State !== 'Confirmed') continue;
        if (other.TextQuoteAnchorJSON) continue;
        if (!other.MessageID || !UUIDsEqual(other.MessageID, targetMessage.ID)) continue;
        const otherKey = `${other.TargetEntityID.trim().toLowerCase()}|${other.TargetRecordID.trim().toLowerCase()}`;
        const isCompetingSenderLink = IsSenderConfirmationLink(other) || liveCandidateKeySet.has(otherKey);
        if (!isCompetingSenderLink) continue;
        competingLinksToDismiss.push({ Link: other, PriorState: other.State });
      }

      if (competingLinksToDismiss.length > 0 && !isTransactionalExecution) {
        return {
          Ok: false,
          ErrorMessage:
            'Atomic transaction support is required to replace competing confirmed sender links without risking duplicate confirmations (R2-H2).',
        };
      }
      // R2-H2: Dismiss competing sender links FIRST inside the atomic DB transaction so any failure rolls back
      // cleanly at the transaction boundary without issuing manual writes on an aborted transaction.
      for (const item of competingLinksToDismiss) {
        if (confirmedLink && item.Link.ID && confirmedLink.ID && UUIDsEqual(item.Link.ID, confirmedLink.ID)) continue;
        try {
          item.Link.State = 'Dismissed';
          const dismissedOk = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => item.Link.Save());
          if (!dismissedOk) {
            item.Link.State = item.PriorState;
            return {
              Ok: false,
              ErrorMessage:
                item.Link.LatestResult?.CompleteMessage ?? `Failed dismissing competing sender link '${item.Link.ID}'.`,
            };
          }
        } catch (err) {
          item.Link.State = item.PriorState;
          return {
            Ok: false,
            ErrorMessage: err instanceof Error ? err.message : String(err),
          };
        }
      }
      const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => confirmedLink!.Save());
      if (!saved) {
        if (wasExistingLink && priorLinkSnapshot) {
          confirmedLink!.State = priorLinkSnapshot.State;
          confirmedLink!.Confidence = priorLinkSnapshot.Confidence;
          confirmedLink!.TargetDisplayName = priorLinkSnapshot.TargetDisplayName;
          confirmedLink!.PreflightWarningsJSON = priorLinkSnapshot.PreflightWarningsJSON;
        }
        return {
          Ok: false,
          ErrorMessage: confirmedLink!.LatestResult?.CompleteMessage ?? 'Failed to save confirmed sender link.',
        };
      }
      const compensateNonTransactionalWrite = async (): Promise<{ Recovered: boolean; Detail?: string }> => {
        if (isTransactionalExecution || !confirmedLink) return { Recovered: true };
        try {
          if (wasExistingLink && priorLinkSnapshot) {
            confirmedLink.State = priorLinkSnapshot.State;
            confirmedLink.Confidence = priorLinkSnapshot.Confidence;
            confirmedLink.TargetDisplayName = priorLinkSnapshot.TargetDisplayName;
            confirmedLink.PreflightWarningsJSON = priorLinkSnapshot.PreflightWarningsJSON;
            let restored = false;
            try {
              restored = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => confirmedLink!.Save());
            } catch {
              restored = false;
            }
            if (restored) return { Recovered: true };
            if (confirmedLink.ID) {
              const fresh = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
              if (await fresh.Load(confirmedLink.ID)) {
                fresh.State = priorLinkSnapshot.State;
                fresh.Confidence = priorLinkSnapshot.Confidence;
                fresh.TargetDisplayName = priorLinkSnapshot.TargetDisplayName;
                fresh.PreflightWarningsJSON = priorLinkSnapshot.PreflightWarningsJSON;
                const retryRestored = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => fresh.Save());
                if (retryRestored) return { Recovered: true };
              }
            }
            const detail = confirmedLink.LatestResult?.CompleteMessage || 'restore Save() returned false';
            LogError(`ConfirmSenderDisambiguation: failed restoring prior link '${confirmedLink.ID}' during non-TX compensation: ${detail} (R2-H2)`);
            return { Recovered: false, Detail: detail };
          } else {
            let deletedOk = false;
            if (typeof confirmedLink.Delete === 'function') {
              try {
                deletedOk = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => confirmedLink!.Delete());
              } catch {
                deletedOk = false;
              }
            }
            if (deletedOk) return { Recovered: true };
            confirmedLink.State = 'Dismissed';
            let dismissedOk = false;
            try {
              dismissedOk = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => confirmedLink!.Save());
            } catch {
              dismissedOk = false;
            }
            if (dismissedOk) return { Recovered: true };
            if (confirmedLink.ID) {
              const fresh = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
              if (await fresh.Load(confirmedLink.ID)) {
                fresh.State = 'Dismissed';
                const retryDismissed = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => fresh.Save());
                if (retryDismissed) return { Recovered: true };
              }
            }
            const detail = confirmedLink.LatestResult?.CompleteMessage || 'fallback dismissal Save() returned false';
            LogError(`ConfirmSenderDisambiguation: failed deleting/dismissing unverified link '${confirmedLink.ID}' during non-TX compensation: ${detail} (R2-H2)`);
            return { Recovered: false, Detail: detail };
          }
        } catch (compErr) {
          const detail = compErr instanceof Error ? compErr.message : String(compErr);
          LogError(`ConfirmSenderDisambiguation: non-TX compensation threw for link '${confirmedLink.ID}': ${detail} (R2-H2)`);
          return { Recovered: false, Detail: detail };
        }
      };

      // R2-H2: Unconditionally verify the exact single confirmed sender invariant (count === 1) after save;
      // ALWAYS compensate nontransactional writes on verification error, throw, missing row, OR duplicate conflict!
      let verifyRes: { Success: boolean; Results: MJInboxEntityLinkEntity[]; ErrorMessage?: string };
      try {
        verifyRes = await rv.RunView<MJInboxEntityLinkEntity>(
          {
            EntityName: 'MJ: Inbox Entity Links',
            ExtraFilter: `ThreadID = '${EscapeSQLString(gated.Thread.ID)}' AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
            BypassCache: true,
            ResultType: 'entity_object',
          },
          user,
        );
      } catch (verifyErr) {
        const comp = await compensateNonTransactionalWrite();
        const baseErr = verifyErr instanceof Error ? verifyErr.message : String(verifyErr);
        return {
          Ok: false,
          ErrorMessage: comp.Recovered ? baseErr : `${baseErr} [CompensationFailed: ${comp.Detail}]`,
        };
      }
      if (!verifyRes.Success) {
        const comp = await compensateNonTransactionalWrite();
        const baseErr = verifyRes.ErrorMessage || 'Failed verifying single confirmed sender invariant (R2-H2).';
        return {
          Ok: false,
          ErrorMessage: comp.Recovered ? baseErr : `${baseErr} [CompensationFailed: ${comp.Detail}]`,
        };
      }
      const confirmedSendersForMsg = verifyRes.Results.filter(
        (l) =>
          l.State === 'Confirmed' &&
          !l.TextQuoteAnchorJSON &&
          Boolean(l.MessageID && UUIDsEqual(l.MessageID, targetMessage.ID)) &&
          IsSenderConfirmationLink(l),
      );
      const survivingConfirm = confirmedSendersForMsg.length === 1 ? confirmedSendersForMsg[0]! : null;
      const matchesSelectedTarget = Boolean(
        survivingConfirm &&
          UUIDsEqual(survivingConfirm.TargetEntityID, input.EntityID) &&
          survivingConfirm.TargetRecordID.trim().toLowerCase() === input.RecordID.trim().toLowerCase() &&
          (!confirmedLink?.ID || !survivingConfirm.ID || UUIDsEqual(survivingConfirm.ID, confirmedLink.ID)),
      );
      if (confirmedSendersForMsg.length !== 1 || !matchesSelectedTarget) {
        const comp = await compensateNonTransactionalWrite();
        const baseErr =
          confirmedSendersForMsg.length > 1
            ? 'Concurrent sender confirmation conflict detected; rolled back to preserve single confirmed sender (R2-H2).'
            : confirmedSendersForMsg.length === 0
              ? 'Post-save verification found 0 confirmed sender links for target message; rolled back (R2-H2).'
              : 'Post-save verification found a different confirmed sender target; rolled back (R2-H2).';
        return {
          Ok: false,
          ErrorMessage: comp.Recovered ? baseErr : `${baseErr} [CompensationFailed: ${comp.Detail}]`,
        };
      }
      return { Ok: true };
    };

    const txCapable = provider as unknown as { SupportsEntityTransactions?: boolean; BeginEntityTransaction?: unknown };
    let confirmOutcome: { Ok: boolean; ErrorMessage?: string };
    if (txCapable.SupportsEntityTransactions && typeof txCapable.BeginEntityTransaction === 'function') {
      try {
        confirmOutcome = await RunInEntityTransaction(provider as unknown as import('@memberjunction/core').IEntityDataProvider, async () => {
          const inner = await executeConfirmAndDismiss(true);
          if (!inner.Ok) {
            throw new Error(inner.ErrorMessage || 'Sender confirmation transaction failed.');
          }
          return inner;
        });
      } catch (txErr) {
        confirmOutcome = {
          Ok: false,
          ErrorMessage: txErr instanceof Error ? txErr.message : String(txErr),
        };
      }
    } else {
      try {
        confirmOutcome = await executeConfirmAndDismiss(false);
      } catch (err) {
        confirmOutcome = { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
      }
    }
    if (!confirmOutcome.Ok) {
      return {
        Success: false,
        ErrorCode: 'SAVE_FAILED',
        ErrorMessage: confirmOutcome.ErrorMessage ?? 'Failed to save confirmed sender link.',
      };
    }

    // Clear persisted senderCandidates & reason under the shared per-thread metadata lock with a fresh message
    // reload so concurrent triage provenance commits can NEVER be overwritten by a stale message snapshot (R3-H1)!
    const isOrgShared = gated.Account?.AccountScope === 'Org Shared';
    if (targetMessage && !isOrgShared) {
      await withSharedTriageThreadLock(provider, gated.Thread.ID, async () => {
        let freshMsgForClear: MJInboxMessageEntity | null = targetMessage;
        if (targetMessage.ID) {
          try {
            const freshRes = await rv.RunView<MJInboxMessageEntity>(
              {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `ID = '${EscapeSQLString(targetMessage.ID)}'`,
                MaxRows: 1,
                BypassCache: true,
                ResultType: 'entity_object',
              },
              user,
            );
            if (!freshRes.Success) {
              // R3-H1: Skip metadata clear when authoritative reload fails — never overwrite newer provenance with stale snapshot!
              LogError(
                `ConfirmSenderDisambiguation: skipping senderCandidates metadata clear on message '${targetMessage.ID}' because reload failed: ${freshRes.ErrorMessage ?? 'unknown error'} (R3-H1)`,
              );
              return;
            }
            if (freshRes.Results?.[0]) {
              freshMsgForClear = freshRes.Results[0]!;
            }
          } catch (reloadErr) {
            LogError(
              `ConfirmSenderDisambiguation: skipping senderCandidates metadata clear on message '${targetMessage.ID}' because reload threw: ${reloadErr instanceof Error ? reloadErr.message : String(reloadErr)} (R3-H1)`,
            );
            return;
          }
        }
        if (freshMsgForClear) {
          await this.persistMessageMetadataJson(
            provider,
            user,
            freshMsgForClear,
            { senderCandidates: null, senderDisambiguationReason: null },
            false,
          );
        }
      });
    }

    // Persist remembered sender resolution for non-shared addresses so the user answers once.
    if (targetMessage?.SenderAddress) {
      await SaveConfirmedSenderResolution(provider, user, targetMessage.SenderAddress, {
        EntityID: input.EntityID,
        EntityName: access.EntityName ?? 'Record',
        RecordID: input.RecordID.trim(),
        DisplayName: displayName,
        ConfirmedAt: new Date().toISOString(),
      });
    }

    const refreshed = await this.GetThread(provider, user, gated.Thread.ID, input.TrustedAgentID);
    return {
      Success: true,
      LinkID: confirmedLink.ID,
      FrontDoorContext: refreshed.FrontDoorContext ?? null,
    };
  }

  /** Lists all `MJ: User Views` (standard + custom) backing the Inbox view selector. */
  public async ListInboxUserViews(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<InboxUserViewSummary[]> {
    return ListInboxUserViews(provider, user);
  }

  /** Creates or updates a user-owned custom `MJ: User Views` view on `MJ: Inbox Threads`. */
  public async SaveInboxUserView(
    provider: IMetadataProvider,
    user: UserInfo,
    input: SaveInboxUserViewInput,
  ): Promise<{ Success: boolean; View?: InboxUserViewSummary; ErrorMessage?: string }> {
    return SaveInboxUserView(provider, user, input);
  }

  /** Deletes a user-owned custom `MJ: User Views` view (standard views are protected). */
  public async DeleteInboxUserView(
    provider: IMetadataProvider,
    user: UserInfo,
    userViewId: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    return DeleteInboxUserView(provider, user, userViewId);
  }

  public async SearchRecipients(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID: string;
      Query: string;
      Limit?: number;
    },
  ): Promise<{ Success: boolean; Candidates: InboxRecipientCandidate[]; ErrorMessage?: string }> {
    const accountId = typeof input.AccountID === 'string' ? input.AccountID.trim() : '';
    if (!accountId) {
      return {
        Success: false,
        Candidates: [],
        ErrorMessage: 'AccountID is required for recipient autocomplete.',
      };
    }
    const account = await this.loadAccount(provider, user, accountId);
    if (!account || !account.IsActive) {
      return {
        Success: false,
        Candidates: [],
        ErrorMessage: `Account '${accountId}' not found or not accessible to caller.`,
      };
    }
    const [channelType, resolvedPolicy] = await Promise.all([
      this.loadChannelType(provider, user, account.ChannelTypeID),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);
    const driver = channelType ? this.ChannelRegistry.ResolveDriver(channelType) : null;
    const effectiveInternalDomains = ResolveEffectiveInternalDomains(
      resolvedPolicy.EffectivePolicy.InternalDomains,
      account.AddressOrHandle,
      { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
    );
    const channelCtx =
      channelType && driver
        ? this.buildChannelContext(provider, user, channelType, account, effectiveInternalDomains)
        : null;
    return SearchInboxRecipients({
      Provider: provider,
      User: user,
      Account: account,
      Driver: driver,
      ChannelContext: channelCtx,
      InternalDomains: effectiveInternalDomains,
      Query: input.Query ?? '',
      Limit: input.Limit,
    });
  }

  /**
   * Handles a `SpaceGrantRevoked` / permission-revocation lifecycle signal:
   * 1. Immediately evicts user caches in `SearchEngine` and `GraphEngine`.
   * 2. Deletes affected Inbox message/thread vectors when a message/thread is withdrawn.
   * 3. Retracts `Inferred` Personal Graph edges referencing a revoked supporting source record.
   * 4. Dispatches `'SpaceGrantRevoked'` to every enabled subscribed `BaseInboxAgentExtension`.
   */
  public async HandleSpaceGrantRevoked(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID?: string;
      ThreadID?: string;
      MessageID?: string;
      SourceEntityID?: string;
      SourceRecordID?: string;
      RevokedGraphID?: string;
      RevokedRoleID?: string;
      ReconcileLiveAccess?: boolean;
      Reason?: string;
      AllowGlobalVectorDelete?: boolean;
    },
  ): Promise<{
    Success: boolean;
    CachesInvalidated: boolean;
    VectorsDeleted: boolean;
    RetractedPersonalGraphEdges: number;
    ExtensionsNotified: number;
    Errors?: string[];
  }> {
    ClearInboxRecipientSearchCache();
    const errors: string[] = [];
    const semanticService = GetInboxSemanticVectorService();
    semanticService.InvalidateUserRevocationCaches(user.ID);

    // Notify connected UI subscribers (preview cache, hydration fences, workspace component) immediately (R2-H8, R2-H10).
    try {
      MJGlobal.Instance.RaiseEvent({
        component: this,
        event: MJEventType.ComponentEvent,
        eventCode: INBOX_SPACE_GRANT_REVOKED_EVENT_CODE,
        args: {
          UserID: user.ID,
          AccountID: input.AccountID ?? null,
          ThreadID: input.ThreadID ?? null,
          MessageID: input.MessageID ?? null,
          SourceEntityID: input.SourceEntityID ?? null,
          SourceRecordID: input.SourceRecordID ?? null,
          RevokedGraphID: input.RevokedGraphID ?? null,
          Reason: input.Reason ?? null,
        },
      });
    } catch {
      // Never fail revocation on UI notification dispatch.
    }

    let vectorsDeleted = false;
    const allowGlobalDelete = input.AllowGlobalVectorDelete !== false;
    if (allowGlobalDelete && (input.MessageID || input.ThreadID)) {
      const canDeleteGlobal = await this.verifyExclusivePersonalOwnershipForVectorDelete(
        provider,
        user,
        input.MessageID,
        input.ThreadID,
      );
      if (canDeleteGlobal) {
        if (input.MessageID) {
          // R8-H3: Derive revocation inventory and pending-deletion transition from ONE authoritative snapshot,
          // propagate lookup failures for retry, and constrain deletion strictly to captured physical versions!
          const msgSnap = await this.captureAndMarkExplicitRevocationAssets(provider, user, [input.MessageID]);
          if (!msgSnap.Success) {
            errors.push(msgSnap.ErrorMessage ?? `Failed loading durable revocation inventory for message '${input.MessageID}' (R8-H3).`);
          } else {
            const res = await semanticService.DeleteMessageVector(
              input.MessageID,
              user.ID,
              msgSnap.VectorIDs,
              {
                Provider: provider,
                User: user,
                ContentItemIDs: msgSnap.ContentItemIDs,
                DeletionKind: 'ExplicitRevocation',
                VectorDatabaseByVectorId: msgSnap.VectorDatabaseByVectorId,
                StrictCapturedVectorIDsOnly: msgSnap.VectorIDs.length > 0,
                CapturedAtGeneration: msgSnap.CapturedAtGeneration,
              },
            );
            vectorsDeleted = res.Deleted;
            if (!res.Success) {
              errors.push(res.ErrorMessage ?? `Failed deleting message vector '${input.MessageID}'.`);
            }
          }
        } else if (input.ThreadID) {
          // R8-H3: Establish monotonic generation boundary BEFORE the initial thread inventory query so vectors
          // indexed concurrently during thread lookup are strictly excluded from tracked-vector sweeps!
          const threadPreCaptureGen = semanticService.GetCurrentGenerationClock();
          const threadAssets = await this.loadDurableThreadVectorAssetsForRevocation(provider, user, input.ThreadID);
          if (!threadAssets.Success) {
            errors.push(threadAssets.ErrorMessage ?? `Failed loading durable revocation inventory for thread '${input.ThreadID}' (R8-H3).`);
          } else {
            const snap = await this.captureAndMarkExplicitRevocationAssets(
              provider,
              user,
              threadAssets.MessageIDs,
              threadPreCaptureGen,
            );
            if (!snap.Success) {
              errors.push(snap.ErrorMessage ?? `Failed transitioning durable revocation inventory for thread '${input.ThreadID}' (R8-H3).`);
            } else {
              const mergedVids = Array.from(new Set([...threadAssets.VectorIDs, ...snap.VectorIDs]));
              const mergedCids = Array.from(new Set([...threadAssets.ContentItemIDs, ...snap.ContentItemIDs]));
              const mergedVdb = { ...threadAssets.VectorDatabaseByVectorId, ...snap.VectorDatabaseByVectorId };
              const captureGen = Math.max(threadPreCaptureGen, threadAssets.MaxGeneration, snap.CapturedAtGeneration);
              const res = await semanticService.DeleteThreadVectors(
                input.ThreadID,
                threadAssets.MessageIDs,
                user.ID,
                mergedVids,
                {
                  Provider: provider,
                  User: user,
                  ContentItemIDs: mergedCids,
                  DeletionKind: 'ExplicitRevocation',
                  VectorDatabaseByVectorId: mergedVdb,
                  StrictCapturedVectorIDsOnly: mergedVids.length > 0,
                  CapturedAtGeneration: captureGen,
                },
              );
              vectorsDeleted = res.DeletedCount > 0;
              if (!res.Success) {
                errors.push(res.ErrorMessage ?? `Failed deleting thread vectors '${input.ThreadID}'.`);
              }
            }
          }
        }
      }
    }

    let retractedEdges = 0;
    let effectiveRevokedGraphId: string | null = input.RevokedGraphID ?? null;
    let effectiveSourceEntityId: string | null = input.SourceEntityID ?? null;
    let effectiveSourceRecordId: string | null = input.SourceRecordID ?? null;
    // Recheck whether caller still holds an alternate active grant before retracting inferred graph edges (R2-H8).
    if (effectiveRevokedGraphId) {
      try {
        const stillHasGraphRead = await GraphEngine.Instance.CheckGraphPermission(
          user,
          effectiveRevokedGraphId,
          'Read',
          provider,
        );
        if (stillHasGraphRead) {
          effectiveRevokedGraphId = null;
          const graphsEnt = provider.EntityByName('MJ: Graphs');
          if (graphsEnt && effectiveSourceEntityId && UUIDsEqual(effectiveSourceEntityId, graphsEnt.ID)) {
            effectiveSourceEntityId = null;
            effectiveSourceRecordId = null;
          }
        }
      } catch (graphPermErr) {
        // R8-H2: Preserve valid graph evidence when authoritative permission check fails transiently!
        errors.push(graphPermErr instanceof Error ? graphPermErr.message : String(graphPermErr));
        effectiveRevokedGraphId = null;
      }
    }
    if (effectiveSourceEntityId && effectiveSourceRecordId && !effectiveRevokedGraphId) {
      try {
        const verifyRes = await new DeterministicT0Resolver().VerifyLiveRecordAccess(
          provider,
          CreatePrincipalContext(user),
          effectiveSourceEntityId,
          effectiveSourceRecordId,
        );
        if (verifyRes.Allowed) {
          effectiveSourceEntityId = null;
          effectiveSourceRecordId = null;
        } else if (verifyRes.Indeterminate) {
          // R8-H2: Never destructively delete valid Personal Graph evidence on indeterminate lookup failure!
          errors.push(
            verifyRes.Reason ||
              `Indeterminate live access check for source '${effectiveSourceEntityId}/${effectiveSourceRecordId}'; deferring retraction (R8-H2).`,
          );
          effectiveSourceEntityId = null;
          effectiveSourceRecordId = null;
        }
      } catch (verifyErr) {
        errors.push(verifyErr instanceof Error ? verifyErr.message : String(verifyErr));
        effectiveSourceEntityId = null;
        effectiveSourceRecordId = null;
      }
    }
    let effectiveRevokedAccountId: string | null = input.AccountID ?? null;
    if (effectiveRevokedAccountId && provider.EntityByName('MJ: Inbox Accounts')) {
      try {
        const sysUserAcct = await this.resolveSystemUser(provider, user);
        const acctRes = await RunView.FromMetadataProvider(provider).RunView<MJInboxAccountEntity>(
          {
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter: `ID = '${EscapeSQLString(effectiveRevokedAccountId)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
          },
          sysUserAcct,
        );
        if (!acctRes.Success || !Array.isArray(acctRes.Results)) {
          // R7-H1: Never destructively retract edges when authoritative account lookup fails!
          errors.push(
            acctRes.ErrorMessage ||
              `Failed querying MJ: Inbox Accounts for '${effectiveRevokedAccountId}'; deferring graph reconciliation (R7-H1).`,
          );
          effectiveRevokedAccountId = null;
        } else {
          const acct = acctRes.Results[0] ?? null;
          if (acct && acct.IsActive !== false && canUserAccessInboxAccount(user, acct)) {
            // R2-H8: Single authoritative account-access decision (matches InboxEntityLinkEdgeProvider & role-only reconciliation)!
            effectiveRevokedAccountId = null;
          }
        }
      } catch (acctErr) {
        errors.push(acctErr instanceof Error ? acctErr.message : String(acctErr));
        effectiveRevokedAccountId = null;
      }
    }
    const shouldReconcileLive = Boolean(input.ReconcileLiveAccess || (input.RevokedRoleID && !effectiveSourceRecordId && !effectiveRevokedGraphId && !effectiveRevokedAccountId));
    if ((effectiveSourceEntityId && effectiveSourceRecordId) || effectiveRevokedAccountId || effectiveRevokedGraphId || shouldReconcileLive) {
      const retractOutcome = await this.retractPersonalGraphInferredEdgesForSource(
        provider,
        user,
        effectiveSourceEntityId,
        effectiveSourceRecordId,
        effectiveRevokedAccountId,
        effectiveRevokedGraphId,
        shouldReconcileLive,
      );
      retractedEdges = retractOutcome.RetractedCount;
      if (!retractOutcome.Success) {
        errors.push(retractOutcome.ErrorMessage ?? 'Failed retracting Personal Graph inferred edges.');
      }
    }

    let extensionsNotified = 0;
    try {
      const extRes = await RunView.FromMetadataProvider(provider).RunView<MJInboxAgentExtensionEntity>(
        {
          EntityName: 'MJ: Inbox Agent Extensions',
          ExtraFilter: 'IsEnabled = 1',
          OrderBy: 'Priority ASC',
          ResultType: 'entity_object',
        },
        user,
      );
      const descriptors = extRes.Success
        ? extRes.Results.map((e) => ({ DriverClass: e.DriverClass, IsEnabled: e.IsEnabled, Priority: e.Priority }))
        : [];
      if (descriptors.length > 0) {
        const principal = CreatePrincipalContext(user);
        const tools = this.buildPrincipalScopedTools(provider, user);
        extensionsNotified = await this.AgentExtensionRegistry.DispatchEvent(
          principal,
          descriptors,
          {
            EventName: 'SpaceGrantRevoked',
            ThreadID: input.ThreadID ?? '',
            MessageID: input.MessageID ?? null,
            OccurredAt: new Date().toISOString(),
            Metadata: {
              AccountID: input.AccountID ?? null,
              SourceEntityID: input.SourceEntityID ?? null,
              SourceRecordID: input.SourceRecordID ?? null,
              Reason: input.Reason ?? null,
            },
          },
          tools,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Extension dispatch failed: ${msg}`);
      LogError(`InboxService.HandleSpaceGrantRevoked: extension dispatch failed: ${msg}`);
    }

    return {
      Success: errors.length === 0,
      CachesInvalidated: true,
      VectorsDeleted: vectorsDeleted,
      RetractedPersonalGraphEdges: retractedEdges,
      ExtensionsNotified: extensionsNotified,
      ...(errors.length > 0 ? { Errors: errors } : {}),
    };
  }

  /**
   * Generate a reply/forward draft via the swappable `Inbox: Draft Reply` prompt and optionally
   * persist it as an `MJ: Inbox Messages` draft row using the thread account's canonical
   * `AddressOrHandle` (falling back to `user.Email`) as the self address for audience computation.
   */
  public async DraftReply(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageKind?: string;
      Instructions?: string;
      /** Optional pre-composed plain-text reply body; persists a governed draft without a nested LLM call while enforcing AllowAgentDrafting and audience checks. */
      BodyPlainText?: string;
      /** Optional explicit reply subject when `BodyPlainText` is supplied directly. */
      Subject?: string;
      PersistDraft?: boolean;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Success: boolean;
    DraftMessageID?: string;
    Subject?: string;
    BodyPlainText?: string;
    Cautions?: string[];
    PromptRunID?: string;
    ErrorCode?: 'NOT_FOUND' | 'DRAFT_BLOCKED' | 'SAVE_FAILED' | 'AGENT_NOT_BOUND';
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const data = await this.GetThread(provider, user, input.ThreadID, input.TrustedAgentID);
    if (data.ErrorCode === 'AGENT_NOT_BOUND' && data.BindingDenial) {
      return {
        Success: false,
        ErrorCode: 'AGENT_NOT_BOUND',
        ErrorMessage: data.ErrorMessage ?? data.BindingDenial.ErrorMessage,
        BindingDenial: data.BindingDenial,
      };
    }
    if (!data.Thread) {
      return { Success: false, ErrorCode: 'NOT_FOUND', ErrorMessage: 'Thread not found.' };
    }

    const [account, policy] = await Promise.all([
      this.loadAccount(provider, user, data.Thread.AccountID),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);
    const verifiedHistoryMessages = data.Messages.filter(
      (m) =>
        m.Direction === 'Inbound' ||
        (!m.IsDraft &&
          m.AuthoredBy !== 'Agent Draft Unedited' &&
          (m.OutboxState === 'Sent' || m.OutboxState === 'None')),
    );
    const history = verifiedHistoryMessages
      .map((m) => `[${m.SenderName ?? m.SenderAddress ?? 'Sender'}]: ${m.BodyPlainText ?? ''}`)
      .join('\n---\n');
    const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
    const sourceChannelKind = ResolveSourceChannelKind({
      ThreadMessages: verifiedHistoryMessages.length > 0 ? verifiedHistoryMessages : data.Messages,
      ThreadProviderID: data.Thread.ProviderThreadID,
      ChannelType: channelType,
    });

    // Resolve actual recipients BEFORE grounding so external-audience disclosure checks match exact recipients (R2-H12).
    const rawKind = input.MessageKind ?? 'Reply';
    const finalKind: MJInboxMessageEntity['MessageKind'] =
      rawKind === 'Reply All' || rawKind === 'Forward' || rawKind === 'Original' ? rawKind : 'Reply';
    const effectiveInternalDomains = ResolveEffectiveInternalDomains(
      policy.EffectivePolicy.InternalDomains,
      account?.AddressOrHandle,
      { LockedByLowerTier: policy.EffectivePolicy.InternalDomainsLockedByLowerTier },
    );
    const fallbackRecipients = BuildCanonicalReplyAudience(
      data.Messages,
      finalKind,
      account?.AddressOrHandle ?? user.Email,
      [],
      effectiveInternalDomains,
    );
    const canonicalRecipients =
      finalKind === 'Reply' || finalKind === 'Reply All'
        ? await this.resolveNonFatalDraftAudience(
            provider,
            user,
            account,
            channelType,
            NormalizeThreadProviderTarget(data.Thread.ProviderThreadID),
            data.Messages,
            finalKind,
            fallbackRecipients,
            effectiveInternalDomains,
          )
        : fallbackRecipients;
    const recipientEmails = canonicalRecipients
      .map((r) => (typeof r?.Address === 'string' ? r.Address.trim().toLowerCase() : ''))
      .filter((a) => a.length > 0);
    const effectiveExternalAudience =
      Boolean(data.Thread.IsExternalAudience) ||
      canonicalRecipients.some((r) => Boolean(r?.IsExternal));

    const audienceResolved = recipientEmails.length > 0;
    const grounding = BuildDraftGroundingFromFrontDoorContext(
      data.FrontDoorContext,
      effectiveExternalAudience,
      recipientEmails,
      audienceResolved,
    );
    const directBody = typeof input.BodyPlainText === 'string' ? input.BodyPlainText.trim() : '';
    let draft: {
      Success: boolean;
      Subject?: string;
      BodyPlainText?: string;
      Cautions?: string[];
      PromptRunID?: string;
      ErrorMessage?: string;
    };
    if (directBody.length > 0) {
      if (!policy.EffectivePolicy.AllowAgentDrafting) {
        return {
          Success: false,
          ErrorCode: 'DRAFT_BLOCKED',
          ErrorMessage: 'Agent drafting is disabled by effective governance policy.',
        };
      }
      const existingSubject = (data.Thread.Subject ?? '').trim();
      const defaultReplySubject =
        finalKind === 'Forward'
          ? /^fwd:/i.test(existingSubject)
            ? existingSubject
            : `Fwd: ${existingSubject}`
          : /^re:/i.test(existingSubject)
            ? existingSubject
            : `Re: ${existingSubject}`;
      const directCautions: string[] = [];
      if (!audienceResolved) {
        directCautions.push(
          'Recipient audience could not be fully verified; review To/CC recipients carefully before sending.',
        );
      } else if (effectiveExternalAudience) {
        directCautions.push(
          'External recipient(s) detected; verify the draft does not disclose internal-only information before sending.',
        );
      }
      if (grounding.InternalOnlyDoNotDisclose.length > 0) {
        directCautions.push(
          'Linked records contain internal-only fields; confirm no restricted details were included in this draft.',
        );
      }
      for (const discrepancy of grounding.Discrepancies) {
        if (discrepancy && discrepancy.trim()) {
          directCautions.push(discrepancy.trim());
        }
      }
      draft = {
        Success: true,
        Subject: input.Subject?.trim() || defaultReplySubject,
        BodyPlainText: directBody,
        Cautions: directCautions,
      };
    } else {
      const userStylePrefs = await this.loadUserDraftStylePreferences(provider, user);
      draft = await this.AIService.GenerateDraftReply(provider, user, policy, {
        ChannelKind: sourceChannelKind,
        MessageKind: input.MessageKind ?? 'Reply',
        IsExternalAudience: effectiveExternalAudience || !audienceResolved,
        Subject: data.Thread.Subject ?? '',
        Instructions: input.Instructions,
        ThreadHistory: history,
        VerifiedFacts: grounding.VerifiedFacts,
        PermittedExternalWording: grounding.PermittedExternalWording.join('\n'),
        InternalOnlyDoNotDisclose: grounding.InternalOnlyDoNotDisclose,
        Discrepancies: grounding.Discrepancies,
        UserStylePreferences: userStylePrefs,
      });
    }
    if (!draft.Success) {
      return {
        Success: false,
        ErrorCode: 'DRAFT_BLOCKED',
        ErrorMessage: draft.ErrorMessage ?? 'Unable to generate draft.',
      };
    }

    let draftMessageId: string | undefined;
    if (input.PersistDraft) {
      const msg = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
      msg.ThreadID = data.Thread.ID;
      msg.AccountID = data.Thread.AccountID;
      msg.OwnerUserID = user.ID;
      msg.ProviderMessageID = `draft-${randomUUID()}`;
      msg.Direction = 'Outbound';
      // Preserve intended Reply / Reply All / Forward kind on drafts instead of collapsing to 'Draft' (N-7).
      msg.MessageKind = finalKind;
      msg.SourceChannelKind = sourceChannelKind;
      msg.SenderName = ResolveOutboundSenderDisplayName(account, user);
      msg.SenderAddress = account?.AddressOrHandle ?? user.Email;
      msg.AuthoredBy = 'Agent Draft Unedited';
      msg.RecipientsJSON = JSON.stringify(canonicalRecipients);
      msg.AudienceHash =
        canonicalRecipients.length > 0 ? ComputeAudienceHash(canonicalRecipients, this.hmacSecret) : null;
      if (msg.AudienceHash) {
        msg.MetadataJSON = MergeInboxMetadataJson(msg.MetadataJSON, {
          reviewedAudienceHash: msg.AudienceHash,
        });
      }
      msg.Subject = TruncateToEntityFieldMaxLength(
        provider,
        'MJ: Inbox Messages',
        'Subject',
        NormalizeCanonicalText(draft.Subject ?? `Re: ${data.Thread.Subject ?? ''}`),
        DEFAULT_INBOX_SUBJECT_MAX_LENGTH,
      );
      msg.BodyPlainText = NormalizeCanonicalText(draft.BodyPlainText ?? '');
      msg.SentAt = null;
      msg.ReceivedAt = new Date();
      msg.IsDraft = true;
      msg.IsRead = true;
      msg.OutboxState = 'None';
      // Stamp complete supporting-source + field-level + SourceHash provenance so GetThread revalidates RLS + FLS + hash (R3-H1).
      const draftRefs: Array<{ EntityID: string; RecordID: string; Fields?: string[]; FieldValues?: Record<string, unknown> }> = [];
      for (const rec of data.FrontDoorContext?.VerifiedRecords ?? []) {
        const fieldNames = Object.keys(rec.Fields ?? {}).filter((k) => k.trim().length > 0);
        draftRefs.push({
          EntityID: rec.EntityID,
          RecordID: rec.RecordID,
          Fields: fieldNames,
          FieldValues: rec.Fields,
        });
      }
      if (data.FrontDoorContext?.SenderFactStrip) {
        const s = data.FrontDoorContext.SenderFactStrip;
        draftRefs.push({ EntityID: s.EntityID, RecordID: s.RecordID });
      }
      const verifiedDraftManifest = await this.buildVerifiedSourceManifestEntries(provider, user, draftRefs);
      if (verifiedDraftManifest.length > 0) {
        msg.MetadataJSON = MergeInboxMetadataJson(msg.MetadataJSON, {
          draftSourceManifest: verifiedDraftManifest,
        });
      }
      const draftSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
      if (!draftSaved) {
        return {
          Success: false,
          ErrorCode: 'SAVE_FAILED',
          ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to persist generated draft.',
        };
      }
      draftMessageId = msg.ID;
    }

    return {
      Success: true,
      DraftMessageID: draftMessageId,
      Subject: draft.Subject,
      BodyPlainText: draft.BodyPlainText,
      Cautions: draft.Cautions,
      PromptRunID: draft.PromptRunID,
    };
  }

  /**
   * List redacted team-visible `Shared Snapshot` links attached to a target record
   * after verifying LIVE caller RLS/FLS access to that target record (F-8).
   * Returns ONLY redacted snapshot fields — never raw thread/message bodies or unredacted subjects.
   */
  public async ListSnapshotsForRecord(
    provider: IMetadataProvider,
    user: UserInfo,
    targetEntityId: string,
    targetRecordId: string,
  ): Promise<{ Allowed: boolean; Snapshots: SharedSnapshotSummary[]; Reason?: string }> {
    const access = await this.ResolveEntityHovercard(provider, user, targetEntityId, targetRecordId);
    if (!access.Allowed) {
      return { Allowed: false, Snapshots: [], Reason: access.Reason || 'Access denied to target record.' };
    }

    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxEntityLinkEntity>(
      {
        EntityName: 'MJ: Inbox Entity Links',
        ExtraFilter:
          `TargetEntityID = '${EscapeSQLString(targetEntityId)}' AND ` +
          `TargetRecordID = '${EscapeSQLString(targetRecordId)}' AND ` +
          `LinkKind = 'Shared Snapshot'`,
        OrderBy: 'PromotedAt DESC',
        ResultType: 'entity_object',
      },
      systemUser,
    );
    if (!res.Success) {
      return { Allowed: false, Snapshots: [], Reason: res.ErrorMessage || 'Failed to load snapshots.' };
    }

    const sinkIds = [...new Set(res.Results.map((l) => l.PromotionSinkID).filter((id): id is string => Boolean(id)))];
    const sinkById = new UUIDMap<Pick<MJInboxPromotionSinkEntity, 'ID' | 'DriverClass' | 'DisplayName'>>();
    if (sinkIds.length > 0) {
      const sinkRes = await rv.RunView<Pick<MJInboxPromotionSinkEntity, 'ID' | 'DriverClass' | 'DisplayName'>>(
        {
          EntityName: 'MJ: Inbox Promotion Sinks',
          Fields: ['ID', 'DriverClass', 'DisplayName'],
          ExtraFilter: `ID IN (${sinkIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (sinkRes.Success) {
        for (const sink of sinkRes.Results) {
          sinkById.Set(sink.ID, sink);
        }
      }
    }

    const threadAccessCache = new UUIDMap<boolean>();
    const snapshots: SharedSnapshotSummary[] = [];
    for (const link of res.Results) {
      let canAccessThread = threadAccessCache.Get(link.ThreadID);
      if (canAccessThread === undefined) {
        const accessCheck = await this.LoadAccessibleThread(provider, user, link.ThreadID);
        canAccessThread = Boolean(accessCheck);
        threadAccessCache.Set(link.ThreadID, canAccessThread);
      }
      const sink = link.PromotionSinkID ? sinkById.Get(link.PromotionSinkID) : undefined;
      snapshots.push({
        LinkID: link.ID,
        TargetEntityID: link.TargetEntityID,
        TargetRecordID: link.TargetRecordID,
        RedactedSnapshotText: link.RedactedSnapshotText ?? null,
        PreflightWarningsJSON: link.PreflightWarningsJSON ?? null,
        PromotedAt: link.PromotedAt ? new Date(link.PromotedAt).toISOString() : null,
        SinkRecordID: link.SinkRecordID ?? null,
        RedactionCount: countAppliedRedactions(link.RedactionsJSON),
        SinkDriverClass: sink?.DriverClass ?? null,
        SinkDisplayName: sink?.DisplayName ?? null,
        AccessibleThreadID: canAccessThread ? link.ThreadID : null,
      });
    }

    return {
      Allowed: true,
      Snapshots: snapshots,
    };
  }

  /**
   * Resolve server-authoritative recipient classification and keyed HMAC-SHA-256 `AudienceHash`
   * for Compose (`Original`), `Reply`, `Reply All`, or `Forward` without queueing a message.
   * Uses the exact same authorization, live conversation audience resolution, and HMAC calculation
   * as {@link SendOrReply}.
   */
  public async PreviewAudience(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID?: string;
      ThreadID?: string | null;
      /** Optional caller-owned draft ID so preview preserves draft-stored explicit additions (R4-H7). */
      DraftMessageID?: string | null;
      MessageKind: MJInboxMessageEntity['MessageKind'];
      Recipients?: unknown;
      ComposeTarget?: InboxComposeTarget | null;
    },
  ): Promise<{
    Success: boolean;
    Recipients: InboxRecipient[];
    HasExternalRecipient: boolean;
    AudienceHash?: string;
    ErrorMessage?: string;
  }> {
    const isReplyLike = input.MessageKind === 'Reply' || input.MessageKind === 'Reply All';
    const isConversationCompose = Boolean(
      input.ComposeTarget && (input.ComposeTarget.Source === 'Slack' || input.ComposeTarget.Source === 'Teams'),
    );
    const structuralErr = this.prevalidateCallerRecipientsStructure(
      input.Recipients,
      isReplyLike || isConversationCompose,
    );
    if (structuralErr) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: structuralErr,
      };
    }

    let draftMsg: MJInboxMessageEntity | null = null;
    if (input.DraftMessageID && input.DraftMessageID.trim()) {
      draftMsg = await this.loadAccessibleOwnedMessage(provider, user, input.DraftMessageID.trim(), true);
      if (!draftMsg) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: `Draft message '${input.DraftMessageID}' not found or not accessible to caller.`,
        };
      }
      if (input.ThreadID && draftMsg.ThreadID && !UUIDsEqual(draftMsg.ThreadID, input.ThreadID)) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: `Draft message '${input.DraftMessageID}' does not belong to thread '${input.ThreadID}'.`,
        };
      }
      if (input.AccountID && !UUIDsEqual(draftMsg.AccountID, input.AccountID)) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: `Draft message '${input.DraftMessageID}' does not belong to account '${input.AccountID}'.`,
        };
      }
    }

    const effectiveThreadId = input.ThreadID ?? draftMsg?.ThreadID ?? null;
    let existingThread: MJInboxThreadEntity | null = null;
    let existingThreadIsShared = false;
    let threadMessages: MJInboxMessageEntity[] = [];
    if (effectiveThreadId) {
      const access = await this.LoadAccessibleThread(provider, user, effectiveThreadId, true);
      if (!access) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: `Thread '${effectiveThreadId}' not found or not accessible to caller.`,
        };
      }
      existingThread = access.Thread;
      existingThreadIsShared = access.IsSharedGrant;
      if (input.AccountID && !UUIDsEqual(existingThread.AccountID, input.AccountID)) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: `AccountID '${input.AccountID}' does not match thread '${effectiveThreadId}' account.`,
        };
      }
      const rawThreadMessagesRes = await this.loadThreadMessagesWithStatus(
        provider,
        user,
        existingThread.ID,
        existingThreadIsShared,
        true,
      );
      if (!rawThreadMessagesRes.Success) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: 'Unable to load complete thread history for audience preview.',
        };
      }
      // R5-H4: Enforce the exact same caller-visible FLS projection as GetThread before deriving
      // any preview audience from shared-mailbox messages so denied SenderAddress/RecipientsJSON
      // can NEVER leak through PreviewAudience!
      const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
      const deniedMsgFields = canReadMessages
        ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
        : new Set<string>();
      const callerOmittedRecipients =
        input.Recipients === undefined ||
        (Array.isArray(input.Recipients) && input.Recipients.length === 0);
      if (
        callerOmittedRecipients &&
        (!canReadMessages ||
          deniedMsgFields.has('senderaddress') ||
          deniedMsgFields.has('recipientsjson'))
      ) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: 'Caller lacks read permission on message audience fields.',
        };
      }
      threadMessages = existingThreadIsShared
        ? await Promise.all(
            rawThreadMessagesRes.Messages.map((m) =>
              this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m),
            ),
          )
        : rawThreadMessagesRes.Messages;
    }

    const accountId = input.AccountID ?? draftMsg?.AccountID ?? existingThread?.AccountID;
    if (!accountId) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: 'AccountID or valid ThreadID is required.',
      };
    }
    const account = await this.loadAccount(provider, user, accountId);
    if (!account || !account.IsActive) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: account ? `Inbox account '${account.DisplayLabel}' is inactive.` : 'Inbox account not found.',
      };
    }
    if (!this.canSendFromAccount(user, account)) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: `Caller does not have an explicit grant to send from shared account '${account.DisplayLabel}'.`,
      };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType || !channelType.IsActive) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: channelType ? `Channel type '${channelType.Name}' is inactive.` : 'Channel type not found.',
      };
    }

    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const normalizedThreadTarget = NormalizeThreadProviderTarget(existingThread?.ProviderThreadID);
    const isConversationTarget = isConversationTargetForDriver(
      driver,
      normalizedThreadTarget,
      input.ComposeTarget,
    );
    if (existingThread && isConversationTarget) {
      const canReadConvMsgs = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
      const deniedConvFields = canReadConvMsgs
        ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
        : new Set<string>();
      if (
        !canReadConvMsgs ||
        deniedConvFields.has('senderaddress') ||
        deniedConvFields.has('recipientsjson')
      ) {
        return {
          Success: false,
          Recipients: [],
          HasExternalRecipient: false,
          ErrorMessage: 'Caller lacks read permission on message audience fields.',
        };
      }
    }
    const callerRecipRes = this.normalizeCallerRecipientsForDriver(
      input.Recipients,
      isReplyLike,
      isConversationCompose || isConversationTarget,
      driver,
    );
    if (callerRecipRes.Ok === false) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: callerRecipRes.ErrorMessage,
      };
    }

    const draftExplicitAdditions =
      draftMsg && callerRecipRes.Recipients.length === 0
        ? parseExplicitAddedRecipientsFromMetadata(draftMsg.MetadataJSON)
        : [];
    const requestedOverrideRecipients =
      callerRecipRes.Recipients.length > 0 ? callerRecipRes.Recipients : draftExplicitAdditions;

    const audienceRes = await this.resolveAuthoritativeAudience({
      provider,
      user,
      account,
      channelType,
      driver,
      orgInternalDomains: resolvedPolicy.EffectivePolicy.InternalDomains,
      threadProviderId: normalizedThreadTarget,
      messageKind: input.MessageKind,
      threadMessages,
      callerRecipients: callerRecipRes.Recipients,
      requestedOverrideRecipients,
      explicitAddedRecipients: draftExplicitAdditions.length > 0 ? draftExplicitAdditions : undefined,
      useCanonicalReplyFallback: isReplyLike && Boolean(existingThread),
      composeTarget: input.ComposeTarget,
      mode: 'preview',
    });
    if (audienceRes.Ok === false) {
      return {
        Success: false,
        Recipients: [],
        HasExternalRecipient: false,
        ErrorMessage: audienceRes.ErrorMessage,
      };
    }
    return {
      Success: true,
      Recipients: audienceRes.Recipients,
      HasExternalRecipient: audienceRes.HasExternalRecipient,
      AudienceHash: audienceRes.AudienceHash,
    };
  }

  /**
   * Record a Calendar RSVP response (`Accept`, `TentativelyAccept`, `Decline`) for a synced
   * Calendar thread. Routes through {@link SendOrReply} so Calendar RSVPs enforce authoritative
   * organizer/attendee audience resolution, `AudienceHash` TOCTOU verification, `ExternalAcknowledged`,
   * 3-tier monotonic governance, Server Undo Outbox, and audit trail persistence.
   */
  public async RespondToCalendarThread(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      Response: InboxCalendarRsvpResponse;
      Comment?: string;
      ExpectedAudienceHash?: string;
      ExternalAcknowledged?: boolean;
      TrustedAgentID?: string | null;
      TrustedAgentRunID?: string | null;
      ActionExecutionLogID?: string | null;
      ForceAgentGovernance?: boolean;
    },
  ): Promise<InboxSendOutcome> {
    return this.SendOrReply(provider, user, {
      ThreadID: input.ThreadID,
      MessageKind: 'Reply',
      Subject: '',
      BodyPlainText: input.Comment ?? '',
      ExpectedAudienceHash: input.ExpectedAudienceHash,
      ExternalAcknowledged: input.ExternalAcknowledged,
      CalendarResponse: input.Response,
      TrustedAgentID: input.TrustedAgentID,
      TrustedAgentRunID: input.TrustedAgentRunID,
      ActionExecutionLogID: input.ActionExecutionLogID,
      ForceAgentGovernance: input.ForceAgentGovernance,
    });
  }

  /**
   * Resolve a single unambiguous active send-capable Inbox account when an action caller
   * omits `AccountID` on a fresh compose (e.g. an agent sending an external email without
   * hardcoding an account UUID). Strictly enforces the per-user agent binding gate first
   * and refuses to guess if zero or multiple candidate accounts match.
   */
  public async ResolveDefaultSendAccount(
    provider: IMetadataProvider,
    user: UserInfo,
    trustedAgentId?: string | null,
    preferEmail: boolean = true,
  ): Promise<
    | { Status: 'resolved'; AccountID: string }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'none' }
    | { Status: 'ambiguous'; CandidateCount: number }
  > {
    const agentScope = await this.evaluateAgentListScope(provider, user, trustedAgentId, undefined);
    if (agentScope.Status === 'not_bound') {
      return { Status: 'not_bound', Denial: agentScope.Denial };
    }
    if (agentScope.Status === 'empty') {
      return { Status: 'none' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const accountsRes = await rv.RunView<MJInboxAccountEntity>(
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `IsActive = 1 AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    const ownActive = accountsRes.Success ? accountsRes.Results : [];
    const candidates = ownActive.filter((acc) => {
      if (!acc.IsActive) return false;
      if (!this.canSendFromAccount(user, acc)) return false;
      if (agentScope.AllowedAccountIDs && !agentScope.AllowedAccountIDs.Has(acc.ID)) return false;
      return true;
    });
    if (candidates.length === 0) {
      return { Status: 'none' };
    }
    if (!preferEmail) {
      return candidates.length === 1
        ? { Status: 'resolved', AccountID: candidates[0]!.ID }
        : { Status: 'ambiguous', CandidateCount: candidates.length };
    }

    const channelTypeIds = Array.from(new Set(candidates.map((c) => c.ChannelTypeID).filter(Boolean)));
    const channelTypesRes = channelTypeIds.length > 0
      ? await rv.RunView<MJInboxChannelTypeEntity>(
          {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: `ID IN (${channelTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
            ResultType: 'entity_object',
          },
          user,
        )
      : { Success: true, Results: [] as MJInboxChannelTypeEntity[] };
    const channelById = new UUIDMap<MJInboxChannelTypeEntity>();
    for (const ct of channelTypesRes.Success ? channelTypesRes.Results : []) {
      channelById.Set(ct.ID, ct);
    }
    const isMailShapedChannel = (ct: MJInboxChannelTypeEntity | undefined): { IsMail: boolean; IsLocalFixture: boolean } => {
      const driver = (ct?.DriverClass ?? '').trim().toLowerCase();
      const isLocalFixture = driver === 'localjsonmultisource' || ct?.AuthMode === 'Local Fixture';
      if (ct?.CapabilitiesJSON) {
        try {
          const parsed = JSON.parse(ct.CapabilitiesJSON) as { Shape?: unknown };
          if (typeof parsed?.Shape === 'string') {
            return { IsMail: parsed.Shape.trim().toLowerCase() === 'mail', IsLocalFixture: isLocalFixture };
          }
        } catch {
          // Fall through to driver-class heuristic when CapabilitiesJSON is malformed.
        }
      }
      const isFirstPartyMailDriver =
        driver === 'outlookgraph' || driver === 'gmailoauth' || driver === 'sharedmailbox';
      return { IsMail: isFirstPartyMailDriver || isLocalFixture, IsLocalFixture: isLocalFixture };
    };
    const firstPartyEmailCandidates = candidates.filter((acc) => {
      const info = isMailShapedChannel(channelById.Get(acc.ChannelTypeID));
      return info.IsMail && !info.IsLocalFixture;
    });
    if (firstPartyEmailCandidates.length === 1) {
      return { Status: 'resolved', AccountID: firstPartyEmailCandidates[0]!.ID };
    }
    if (firstPartyEmailCandidates.length > 1) {
      return { Status: 'ambiguous', CandidateCount: firstPartyEmailCandidates.length };
    }
    const localEmailCandidates = candidates.filter((acc) => {
      const info = isMailShapedChannel(channelById.Get(acc.ChannelTypeID));
      return info.IsMail && info.IsLocalFixture;
    });
    if (localEmailCandidates.length === 1) {
      return { Status: 'resolved', AccountID: localEmailCandidates[0]!.ID };
    }
    if (localEmailCandidates.length > 1) {
      return { Status: 'ambiguous', CandidateCount: localEmailCandidates.length };
    }

    return { Status: 'none' };
  }

  /**
   * Queue (or immediately dispatch when `UndoWindowSeconds === 0`) a composed message or
   * Reply / Reply All / Forward through:
   * - Recipient boundary validation + server-side external classification (Org-only domains)
   * - Live conversation audience enforcement for Slack / Teams conversations
   * - Pre-queue channel dispatch validation (Calendar RSVP, Slack/Teams Forward, ComposeTarget)
   * - Channel allowlist enforcement for BOTH human and agent senders
   * - Shared-account send grant check
   * - Required `ExpectedAudienceHash` TOCTOU guard for external sends
   * - 3-tier monotonic governance evaluation (server-resolved DepartmentKey)
   * - Server Undo Outbox atomic dispatch / approval draft creation
   */
  public async SendOrReply(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID?: string;
      ThreadID?: string | null;
      MessageKind: MJInboxMessageEntity['MessageKind'];
      Recipients?: unknown;
      Subject: string;
      BodyPlainText: string;
      BodyHTML?: string | null;
      Attachments?: unknown;
      ExpectedAudienceHash?: string;
      ExternalAcknowledged?: boolean;
      /** Explicit channel target for brand-new multi-source compose (Email, Slack channel/DM, Teams chat). */
      ComposeTarget?: InboxComposeTarget | null;
      /** Explicit Calendar RSVP decision when replying on a Calendar thread. */
      CalendarResponse?: InboxCalendarRsvpResponse | null;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
      /** Trusted server-side AgentRunID stamped by `BaseAgent.StampActionContext`. */
      TrustedAgentRunID?: string | null;
      ActionExecutionLogID?: string | null;
      ForceAgentGovernance?: boolean;
    },
  ): Promise<InboxSendOutcome> {
    const ackValidation = validateOptionalBooleanField(
      input.ExternalAcknowledged,
      'ExternalAcknowledged',
    );
    if (ackValidation.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: ackValidation.ErrorMessage,
      };
    }
    const hashValidation = validateOptionalStringField(
      input.ExpectedAudienceHash,
      'ExpectedAudienceHash',
    );
    if (hashValidation.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: hashValidation.ErrorMessage,
      };
    }
    const externalAcknowledged = ackValidation.Value;
    const isReplyLike = input.MessageKind === 'Reply' || input.MessageKind === 'Reply All';
    const isConversationCompose = Boolean(
      input.ComposeTarget && (input.ComposeTarget.Source === 'Slack' || input.ComposeTarget.Source === 'Teams'),
    );
    const structuralErr = this.prevalidateCallerRecipientsStructure(
      input.Recipients,
      isReplyLike || isConversationCompose,
    );
    if (structuralErr) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: structuralErr,
      };
    }

    let normalizedAttachments: InboxOutboundAttachment[] = [];
    if (input.Attachments !== undefined && input.Attachments !== null) {
      const attValidation = ValidateAndNormalizeAttachments(input.Attachments);
      if (attValidation.Ok === false) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: attValidation.ErrorMessage,
        };
      }
      normalizedAttachments = attValidation.Attachments;
    }

    // Fail closed if caller supplied a ThreadID that does not exist or is not accessible to user.
    let existingThread: MJInboxThreadEntity | null = null;
    let existingThreadIsShared = false;
    let threadMessages: MJInboxMessageEntity[] = [];
    if (input.ThreadID) {
      const access = await this.LoadAccessibleThread(provider, user, input.ThreadID, true);
      if (!access) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: `Thread '${input.ThreadID}' not found or not accessible to caller.`,
        };
      }
      existingThread = access.Thread;
      existingThreadIsShared = access.IsSharedGrant;
      if (input.AccountID && !UUIDsEqual(existingThread.AccountID, input.AccountID)) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: `AccountID '${input.AccountID}' does not match thread '${input.ThreadID}' account.`,
        };
      }
      const rawThreadMessagesRes = await this.loadThreadMessagesWithStatus(
        provider,
        user,
        existingThread.ID,
        existingThreadIsShared,
        true,
      );
      if (!rawThreadMessagesRes.Success) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: 'Unable to load complete thread history for audience verification.',
        };
      }
      const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
      const deniedMsgFields = canReadMessages
        ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
        : new Set<string>();
      const callerOmittedRecipients =
        input.Recipients === undefined ||
        (Array.isArray(input.Recipients) && input.Recipients.length === 0);
      if (
        callerOmittedRecipients &&
        (!canReadMessages ||
          deniedMsgFields.has('senderaddress') ||
          deniedMsgFields.has('recipientsjson'))
      ) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: 'Caller lacks read permission on message audience fields.',
        };
      }
      threadMessages = existingThreadIsShared
        ? await Promise.all(
            rawThreadMessagesRes.Messages.map((m) =>
              this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m),
            ),
          )
        : rawThreadMessagesRes.Messages;
    }

    const accountId = input.AccountID ?? existingThread?.AccountID;
    if (!accountId) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'AccountID or valid ThreadID is required.' };
    }
    const account = await this.loadAccount(provider, user, accountId);
    if (!account) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Inbox account not found.' };
    }
    if (!account.IsActive) {
      return { Success: false, OutboxState: 'None', ErrorMessage: `Inbox account '${account.DisplayLabel}' is inactive.` };
    }
    if (!this.canSendFromAccount(user, account)) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: `Caller does not have an explicit grant to send from shared account '${account.DisplayLabel}'.`,
      };
    }
    if (input.TrustedAgentID && input.TrustedAgentID.trim()) {
      const bindingGate = await EvaluateSingleInboxAccountBinding(
        provider,
        user,
        account,
        input.TrustedAgentID,
      );
      if (bindingGate.Allowed === false) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorCode: bindingGate.Denial.ErrorCode,
          ErrorMessage: bindingGate.Denial.ErrorMessage,
          BindingDenial: bindingGate.Denial,
        };
      }
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Channel type not found.' };
    }
    if (!channelType.IsActive) {
      return { Success: false, OutboxState: 'None', ErrorMessage: `Channel type '${channelType.Name}' is inactive.` };
    }

    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const effectiveInternalDomains = ResolveEffectiveInternalDomains(
      resolvedPolicy.EffectivePolicy.InternalDomains,
      account.AddressOrHandle,
      { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
    );
    const channelCtx = this.buildChannelContext(
      provider,
      user,
      channelType,
      account,
      effectiveInternalDomains,
    );

    const callerRecipRes = this.normalizeCallerRecipientsForDriver(
      input.Recipients,
      isReplyLike,
      isConversationCompose,
      driver,
    );
    if (callerRecipRes.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: callerRecipRes.ErrorMessage,
      };
    }
    const callerRecipients = callerRecipRes.Recipients;

    // Reject unsupported non-Email ComposeTarget BEFORE looking up or creating any thread
    // so drivers without ComposeTarget support fail closed with zero DB lookups or writes.
    if (input.ComposeTarget && input.ComposeTarget.Source !== 'Email') {
      let targetValidation: InboxOutboundValidationResult;
      try {
        targetValidation =
          typeof driver.ValidateOutboundDispatch === 'function'
            ? await driver.ValidateOutboundDispatch(channelCtx, {
                ThreadProviderID: NormalizeThreadProviderTarget(existingThread?.ProviderThreadID),
                MessageKind: input.MessageKind,
                Recipients: callerRecipients,
                ComposeTarget: input.ComposeTarget,
                CalendarResponse: input.CalendarResponse,
              })
            : {
                Valid: false,
                ErrorMessage: `Channel driver '${driver.DriverClass}' does not support ComposeTarget.Source '${input.ComposeTarget.Source}'.`,
              };
      } catch (err) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
      }
      if (!targetValidation.Valid) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage:
            targetValidation.ErrorMessage || 'Outbound compose target is not supported by this channel.',
        };
      }
    }

    const composeTargetProviderThreadId = BuildComposeTargetProviderThreadId(input.ComposeTarget);
    if (
      existingThread &&
      composeTargetProviderThreadId &&
      existingThread.ProviderThreadID !== composeTargetProviderThreadId
    ) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: 'ComposeTarget cannot be combined with a different existing ThreadID.',
      };
    }
    if (!existingThread && composeTargetProviderThreadId) {
      existingThread = await this.findThreadByProviderThreadId(provider, user, account, composeTargetProviderThreadId);
      if (existingThread) {
        existingThreadIsShared = account.AccountScope === 'Org Shared';
        const rawThreadMessagesRes = await this.loadThreadMessagesWithStatus(
          provider,
          user,
          existingThread.ID,
          existingThreadIsShared,
          true,
        );
        if (!rawThreadMessagesRes.Success) {
          return {
            Success: false,
            OutboxState: 'None',
            ErrorMessage: 'Unable to load complete thread history for audience verification.',
          };
        }
        const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
        const deniedMsgFields = canReadMessages
          ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
          : new Set<string>();
        const callerOmittedRecipients =
          input.Recipients === undefined ||
          (Array.isArray(input.Recipients) && input.Recipients.length === 0);
        if (
          callerOmittedRecipients &&
          (!canReadMessages ||
            deniedMsgFields.has('senderaddress') ||
            deniedMsgFields.has('recipientsjson'))
        ) {
          return {
            Success: false,
            OutboxState: 'None',
            ErrorMessage: 'Caller lacks read permission on message audience fields.',
          };
        }
        threadMessages = existingThreadIsShared
          ? await Promise.all(
              rawThreadMessagesRes.Messages.map((m) =>
                this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m),
              ),
            )
          : rawThreadMessagesRes.Messages;
      }
    }

    const normalizedExistingThreadTarget = NormalizeThreadProviderTarget(existingThread?.ProviderThreadID);
    const audienceRes = await this.resolveAuthoritativeAudience({
      provider,
      user,
      account,
      channelType,
      driver,
      orgInternalDomains: resolvedPolicy.EffectivePolicy.InternalDomains,
      threadProviderId: normalizedExistingThreadTarget,
      messageKind: input.MessageKind,
      threadMessages,
      callerRecipients,
      hasExpectedAudienceHash: Boolean(input.ExpectedAudienceHash),
      useCanonicalReplyFallback: isReplyLike && Boolean(existingThread),
      composeTarget: input.ComposeTarget,
      mode: 'queue',
    });
    if (audienceRes.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: audienceRes.ErrorMessage,
      };
    }
    const recipients = audienceRes.Recipients;
    const hasExternal = audienceRes.HasExternalRecipient;
    const audienceHash = audienceRes.AudienceHash;

    let dispatchValidation: InboxOutboundValidationResult = { Valid: true };
    try {
      if (typeof driver.ValidateOutboundDispatch === 'function') {
        dispatchValidation = await driver.ValidateOutboundDispatch(channelCtx, {
          ThreadProviderID: normalizedExistingThreadTarget,
          MessageKind: input.MessageKind,
          Recipients: recipients,
          ComposeTarget: input.ComposeTarget,
          CalendarResponse: input.CalendarResponse,
          Attachments: normalizedAttachments.length > 0 ? normalizedAttachments : undefined,
        });
      }
    } catch (err) {
      return {
        Success: false,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    if (!dispatchValidation.Valid) {
      return {
        Success: false,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: dispatchValidation.ErrorMessage || 'Outbound operation is not supported by this channel.',
      };
    }

    const normalizedSubject = buildDefaultOutboundSubject(input.Subject, existingThread?.Subject, input.MessageKind);
    const normalizedBody = NormalizeCanonicalText(input.BodyPlainText);

    const isAgentInitiated = Boolean(input.TrustedAgentRunID || input.TrustedAgentID || input.ForceAgentGovernance);
    const reserveOutbound = async (): Promise<{
      EarlyReturn?: InboxSendOutcome;
      ActiveThread?: MJInboxThreadEntity;
      MessageID?: string;
      UndoWindowSeconds?: number;
      SendsAt?: Date;
    }> => {
      let recentAgentSends = 0;
      if (isAgentInitiated) {
        const countRes = await this.countAgentSendsLastHour(provider, user, { IncludeInFlight: true });
        if (!countRes.Success) {
          return {
            EarlyReturn: {
              Success: false,
              OutboxState: 'None',
              AudienceHash: audienceHash,
              ErrorMessage: `Unable to verify hourly agent send cap: ${countRes.ErrorMessage ?? 'unknown error'}`,
            },
          };
        }
        recentAgentSends = countRes.Count ?? 0;
      }
      const decision = EvaluateSendGovernance(
        resolvedPolicy,
        account.ChannelTypeID,
        hasExternal,
        recentAgentSends,
        isAgentInitiated,
      );

      // Enforce per-agent user policy ceiling (MJ: AI Agent User Policies.EmailChannelMode &
      // RequireApprovalForExternalComms) monotonically server-side whenever a trusted agent invokes
      // SendOrReply. Prevents internal-recipient sends from bypassing DraftOnly/Disabled even when
      // Org Inbox policy enables AllowInternalAutoSend.
      if (isAgentInitiated && input.TrustedAgentID?.trim()) {
        const agentPolicyCheck = await this.resolveAgentUserSendPolicyCeiling(
          provider,
          user,
          input.TrustedAgentID.trim(),
        );
        if (agentPolicyCheck.Status === 'error') {
          decision.AllowedToSend = false;
          decision.RequiresApproval = true;
          decision.Reasons.push(
            `Unable to verify active AI Agent User Policy (${agentPolicyCheck.ErrorMessage}); failing closed to human approval.`,
          );
        } else if (agentPolicyCheck.Status === 'found' && agentPolicyCheck.Policy) {
          const ap = agentPolicyCheck.Policy;
          if (ap.EmailChannelMode === 'Disabled') {
            return {
              EarlyReturn: {
                Success: false,
                OutboxState: 'None',
                AudienceHash: audienceHash,
                ErrorCode: 'CHANNEL_POLICY_BLOCKED',
                ErrorMessage:
                  "Outbound sending is disabled by the user's active AI Agent User Policy (EmailChannelMode='Disabled').",
              },
            };
          }
          if (ap.EmailChannelMode === 'DraftOnly') {
            decision.AllowedToSend = false;
            decision.RequiresApproval = true;
            decision.Reasons.push(
              "User's active AI Agent User Policy enforces EmailChannelMode='DraftOnly'; autonomous sending is blocked and routed for human approval.",
            );
          }
          if (ap.RequireApprovalForExternalComms && hasExternal) {
            decision.AllowedToSend = false;
            decision.RequiresApproval = true;
            decision.Reasons.push(
              "User's active AI Agent User Policy requires explicit approval for external communications.",
            );
          }
        }
      }

      // Channel allowlist is strictly enforced for ALL senders (human AND agent).
      if (!decision.ChannelAllowed) {
        return {
          EarlyReturn: {
            Success: false,
            OutboxState: 'None',
            AudienceHash: audienceHash,
            ErrorMessage: decision.Reasons.join(' ') || 'Channel type is not permitted by active governance policy.',
          },
        };
      }

      // TOCTOU guardrail: external human sends MUST provide a matching ExpectedAudienceHash
      // AND ExternalAcknowledged = true. Any supplied hash must match server-computed live hash.
      if (input.ExpectedAudienceHash && !VerifyAudienceHash(recipients, input.ExpectedAudienceHash, this.hmacSecret)) {
        return {
          EarlyReturn: {
            Success: false,
            OutboxState: 'None',
            AudienceHash: audienceHash,
            ErrorMessage: 'Audience changed since preview (AudienceHash TOCTOU check failed). Please re-review recipients.',
          },
        };
      }
      if (!isAgentInitiated && hasExternal) {
        if (!input.ExpectedAudienceHash) {
          return {
            EarlyReturn: {
              Success: false,
              OutboxState: 'None',
              AudienceHash: audienceHash,
              ErrorMessage: 'External sends require ExpectedAudienceHash from thread/compose preview.',
            },
          };
        }
        if (resolvedPolicy.EffectivePolicy.RequireExternalSendConfirm && !externalAcknowledged) {
          return {
            EarlyReturn: {
              Success: false,
              OutboxState: 'None',
              AudienceHash: audienceHash,
              ErrorMessage: 'External recipients detected. Explicit ExternalAcknowledged confirmation is required.',
            },
          };
        }
      }
      // R5-H9 + R6-3: ANY human send targeting an existing live conversation thread (Reply, Reply All,
      // or Original) whose live membership drifted from persisted thread history MUST carry a reviewed
      // ExpectedAudienceHash instead of succeeding on a hashless retry!
      const isCalendarReply =
        Boolean(normalizedExistingThreadTarget && ParseCalendarThreadProviderId(normalizedExistingThreadTarget)) ||
        threadMessages.some((m) => !m.IsDraft && m.SourceChannelKind === 'Calendar');
      if (
        !isAgentInitiated &&
        !input.ExpectedAudienceHash &&
        audienceRes.LiveConversationAuthoritative &&
        Boolean(existingThread) &&
        !isCalendarReply &&
        !doesConversationMessageHistoryReflectAudience(
          threadMessages,
          recipients,
          account.AddressOrHandle ?? user.Email,
          audienceRes.EffectiveInternalDomains,
        )
      ) {
        return {
          EarlyReturn: {
            Success: false,
            OutboxState: 'None',
            AudienceHash: audienceHash,
            ErrorMessage:
              'Conversation audience changed since last sync; ExpectedAudienceHash from preview is required.',
          },
        };
      }

      const activeThread =
        existingThread ??
        (await this.createOutboundThread(
          provider,
          user,
          account,
          normalizedSubject,
          normalizedBody,
          hasExternal,
          composeTargetProviderThreadId,
        ));
      if (!activeThread) {
        return { EarlyReturn: { Success: false, OutboxState: 'None', ErrorMessage: 'Failed to create outbound thread.' } };
      }

      const sourceChannelKind = ResolveSourceChannelKind({
        ComposeTarget: input.ComposeTarget,
        ThreadMessages: threadMessages,
        ThreadProviderID: activeThread.ProviderThreadID,
        ChannelType: channelType,
      });

      const msg = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
      msg.ID = randomUUID();
      msg.ThreadID = activeThread.ID;
      msg.AccountID = account.ID;
      msg.OwnerUserID = user.ID;
      msg.ProviderMessageID = `pending-out-${randomUUID()}`;
      msg.Direction = 'Outbound';
      msg.MessageKind = input.MessageKind;
      msg.SourceChannelKind = sourceChannelKind;
      msg.SenderName = ResolveOutboundSenderDisplayName(account, user);
      msg.SenderAddress = account.AddressOrHandle ?? user.Email;
      msg.RecipientsJSON = JSON.stringify(recipients);
      msg.Subject = normalizedSubject;
      msg.BodyPlainText = normalizedBody;
      msg.BodyHTML = input.BodyHTML?.trim()
        ? NormalizeOutboundInboxHtml(input.BodyHTML)
        : RenderInboxMarkdownToSafeHtml(normalizedBody) || null;
      msg.CanonicalDigest = ComputeCanonicalDigest(normalizedBody, this.hmacSecret);
      if (normalizedAttachments.length > 0) {
        msg.AttachmentsJSON = JSON.stringify(
          normalizedAttachments.map((att) => ({
            ID: att.ID,
            FileName: att.FileName,
            ContentType: att.ContentType,
            SizeBytes: att.SizeBytes,
            ScanStatus: 'Not Scanned',
          })),
        );
      }
      msg.SentAt = null;
      msg.ReceivedAt = new Date();
      msg.IsRead = true;
      msg.AudienceHash = audienceHash;
      // R4-H9 + R5-H11: Persist strictly validated boolean caller acknowledgement ONLY.
      msg.ExternalAcknowledged = externalAcknowledged;
      msg.InitiatedByAgentRunID = input.TrustedAgentRunID ?? null;
      msg.SendAuthorizedByUserID = isAgentInitiated ? null : user.ID;
      msg.ActionExecutionLogID = input.ActionExecutionLogID ?? null;
      msg.GovernanceDecisionJSON = JSON.stringify(decision);
      const boundThreadProviderId = NormalizeThreadProviderTarget(activeThread.ProviderThreadID);
      const resolvedReplySource = resolveBoundReplySource(
        threadMessages,
        msg.ID,
        input.MessageKind,
        this.hmacSecret,
      );
      if (resolvedReplySource.Valid === false) {
        return {
          EarlyReturn: {
            Success: false,
            OutboxState: 'None',
            AudienceHash: audienceHash,
            ErrorMessage: resolvedReplySource.ErrorMessage,
          },
        };
      }
      const preservedExplicitAdditions = audienceRes.PreservedExplicitRecipients ?? [];
      msg.MetadataJSON = MergeInboxMetadataJson(msg.MetadataJSON, {
        boundThreadProviderId,
        boundReplySource: resolvedReplySource.BoundSource,
        ...(preservedExplicitAdditions.length > 0
          ? { explicitAddedRecipients: preservedExplicitAdditions }
          : {}),
        ...(input.ComposeTarget ? { composeTarget: input.ComposeTarget } : {}),
        ...(input.CalendarResponse ? { calendarResponse: input.CalendarResponse } : {}),
        ...(normalizedAttachments.length > 0 ? { outboundAttachments: normalizedAttachments } : {}),
      });

      if (isAgentInitiated && !decision.AllowedToSend) {
        const approvalOutcome = await this.saveAgentApprovalOrPlainDraft(
          provider,
          user,
          msg,
          activeThread,
          account.AccountScope === 'Org Shared',
          recipients,
          decision.Reasons,
          audienceHash,
          input.TrustedAgentID ?? null,
          input.TrustedAgentRunID ?? null,
          resolvedReplySource.BoundSource,
          resolvedReplySource.SourceMessage,
        );
        return { EarlyReturn: approvalOutcome };
      }

      const undoWindowSec = Math.max(0, decision.UndoWindowSeconds);
      const sendsAt = new Date(Date.now() + undoWindowSec * 1000);
      msg.AuthoredBy = isAgentInitiated ? 'Agent Auto Send' : 'Human';
      msg.IsDraft = false;
      msg.OutboxState = 'Queued Undo';
      msg.OutboxSendsAt = sendsAt;

      const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
      if (!saved) {
        return {
          EarlyReturn: {
            Success: false,
            OutboxState: 'None',
            ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save outbound message.',
          },
        };
      }

      return {
        ActiveThread: activeThread,
        MessageID: msg.ID,
        UndoWindowSeconds: undoWindowSec,
        SendsAt: sendsAt,
      };
    };

    // Serialize countAgentSendsLastHour -> governance evaluation -> msg.Save() per user for
    // agent-initiated sends so parallel Promise.all action calls cannot both pass MaxAutoSendsPerHour.
    // Immediate dispatch (UndoWindowSeconds === 0) stays outside this lock because the row is already persisted.
    // Single-process lock only — see note on messageLocks regarding multi-replica MJAPI deployments.
    const reservation = isAgentInitiated
      ? await withMessageLock(`agent-send:${user.ID}`, reserveOutbound)
      : await reserveOutbound();

    if (reservation.EarlyReturn) {
      return reservation.EarlyReturn;
    }

    if (!reservation.ActiveThread || !reservation.MessageID || !reservation.SendsAt) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Outbound reservation did not return message details.' };
    }
    const activeThread = reservation.ActiveThread;
    const messageId = reservation.MessageID;
    const undoWindowSec = reservation.UndoWindowSeconds ?? 0;
    const sendsAt = reservation.SendsAt;

    // When UndoWindowSeconds === 0, dispatch immediately through the real channel driver
    // instead of marking Sent without calling DispatchMessage. Thread activity fields
    // (MessageCount, LastMessageAt, IsExternalAudience) update only on actual dispatch.
    if (undoWindowSec === 0) {
      const dispatchOutcome = await this.claimAndDispatchMessage(provider, user, messageId, new Date(), false);
      if (!dispatchOutcome.Dispatched) {
        return {
          Success: false,
          ThreadID: activeThread.ID,
          MessageID: messageId,
          OutboxState: dispatchOutcome.OutboxState,
          AudienceHash: dispatchOutcome.AudienceHash ?? audienceHash,
          ErrorMessage: dispatchOutcome.ErrorMessage,
        };
      }
      return {
        Success: true,
        ThreadID: activeThread.ID,
        MessageID: messageId,
        OutboxState: 'Sent',
        ProviderMessageID: dispatchOutcome.ProviderMessageID,
        AudienceHash: audienceHash,
      };
    }

    return {
      Success: true,
      ThreadID: activeThread.ID,
      MessageID: messageId,
      OutboxState: 'Queued Undo',
      OutboxSendsAt: sendsAt.toISOString(),
      AudienceHash: audienceHash,
    };
  }

  /**
   * Turn a `Failed` outbound message back into an editable draft (`IsDraft = true`, `OutboxState = 'None'`)
   * ONLY after a definite, non-ambiguous dispatch failure (refuses `'Sending'` or ambiguous post-dispatch errors).
   * Enforces caller Update permission and field-level update denies before any write, including on `Org Shared` accounts.
   */
  public async RevertFailedMessageToDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (!this.canUpdateEntity(provider, user, 'MJ: Inbox Messages')) {
      return { Success: false, ErrorMessage: 'Caller lacks update permission on MJ: Inbox Messages.' };
    }
    const flsErr = this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', [
      'OutboxState',
      'IsDraft',
      'OutboxError',
      'OutboxSendsAt',
    ]);
    if (flsErr) {
      return { Success: false, ErrorMessage: flsErr };
    }

    return withMessageLock(messageId, async () => {
      const msg = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
      if (!msg) {
        return { Success: false, ErrorMessage: 'Message not found.' };
      }
      if (msg.OutboxState !== 'Failed') {
        return { Success: false, ErrorMessage: `Only Failed messages can be reverted to draft (current state '${msg.OutboxState}').` };
      }
      if (getStoredDispatchFailureKind(msg) !== 'Definite') {
        return {
          Success: false,
          ErrorMessage: 'Cannot revert a message with an unknown or ambiguous dispatch failure; verify delivery in the channel first.',
        };
      }
      const isShared = await this.isSharedAccountId(provider, user, msg.AccountID);
      return this.writeGrantAuthorizedOwnedMessageUpdate(provider, user, msg, isShared, (record) => {
        record.OutboxState = 'None';
        record.IsDraft = true;
        record.OutboxError = null;
        record.OutboxSendsAt = null;
      });
    });
  }

  /**
   * Edit an owner-only draft or cancelled message (including drafts on `Org Shared` accounts
   * after live grant verification). Enforces entity Update permission and field-level update denies.
   */
  public async UpdateDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    patch: {
      Subject?: string;
      BodyPlainText?: string;
      BodyHTML?: string | null;
      Recipients?: unknown;
    },
  ): Promise<{ Success: boolean; MessageID?: string; AudienceHash?: string; ErrorMessage?: string }> {
    if (!this.canUpdateEntity(provider, user, 'MJ: Inbox Messages')) {
      return { Success: false, ErrorMessage: 'Caller lacks update permission on MJ: Inbox Messages.' };
    }
    const fieldsToCheck: string[] = [];
    if (patch.Subject !== undefined) fieldsToCheck.push('Subject');
    if (patch.BodyPlainText !== undefined) fieldsToCheck.push('BodyPlainText', 'CanonicalDigest');
    if (patch.BodyHTML !== undefined) fieldsToCheck.push('BodyHTML');
    if (patch.Recipients !== undefined) fieldsToCheck.push('RecipientsJSON', 'AudienceHash');
    const flsErr = this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', fieldsToCheck);
    if (flsErr) {
      return { Success: false, ErrorMessage: flsErr };
    }

    return withMessageLock(messageId, async () => {
      const msg = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
      if (!msg) {
        return { Success: false, ErrorMessage: 'Draft message not found.' };
      }
      const isEditable = (msg.OutboxState === 'None' && Boolean(msg.IsDraft)) || msg.OutboxState === 'Cancelled';
      if (!isEditable) {
        return {
          Success: false,
          ErrorMessage: `Message cannot be edited in state '${msg.OutboxState}'.`,
        };
      }

      let normalizedRecipientsJson: string | undefined;
      let nextAudienceHash: string | undefined = msg.AudienceHash ?? undefined;
      let nextExplicitAddedRecipients: InboxRecipient[] | null | undefined;
      let nextAudienceRequiresReview: boolean | undefined;
      let preservedReviewedAudienceHash: string | null | undefined;
      if (patch.Recipients !== undefined) {
        const isReplyLike = msg.MessageKind === 'Reply' || msg.MessageKind === 'Reply All';
        const draftComposeTarget = parseComposeTargetFromMetadata(msg.MetadataJSON);
        const isConversationCompose = Boolean(
          draftComposeTarget && (draftComposeTarget.Source === 'Slack' || draftComposeTarget.Source === 'Teams'),
        );
        const structuralErr = this.prevalidateCallerRecipientsStructure(
          patch.Recipients,
          isReplyLike || isConversationCompose,
        );
        if (structuralErr) {
          return { Success: false, ErrorMessage: structuralErr };
        }
        const [account, resolvedPolicy, threadAccess] = await Promise.all([
          this.loadAccount(provider, user, msg.AccountID),
          LoadAndResolveEffectiveInboxPolicy(provider, user),
          msg.ThreadID ? this.LoadAccessibleThread(provider, user, msg.ThreadID, true) : Promise.resolve(null),
        ]);
        const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
        const driver = channelType ? this.ChannelRegistry.ResolveDriver(channelType) : null;
        if (account && channelType && driver) {
          const draftThread = threadAccess?.Thread ?? null;
          const draftThreadTarget = NormalizeThreadProviderTarget(draftThread?.ProviderThreadID);
          const isConversationTarget = isConversationTargetForDriver(
            driver,
            draftThreadTarget,
            draftComposeTarget,
          );
          if (
            Array.isArray(patch.Recipients) &&
            patch.Recipients.length === 0 &&
            !isConversationTarget
          ) {
            return {
              Success: false,
              ErrorMessage: 'Recipients must be a non-empty array of recipient objects.',
            };
          }
          const callerRecipRes = this.normalizeCallerRecipientsForDriver(
            patch.Recipients,
            isReplyLike,
            isConversationCompose || isConversationTarget,
            driver,
          );
          if (callerRecipRes.Ok === false) {
            return { Success: false, ErrorMessage: callerRecipRes.ErrorMessage };
          }
          let draftThreadMessages: MJInboxMessageEntity[] = [];
          if (draftThread) {
            const draftMsgLoad = await this.loadThreadMessagesWithStatus(
              provider,
              user,
              draftThread.ID,
              Boolean(threadAccess?.IsSharedGrant),
              true,
            );
            if (!draftMsgLoad.Success) {
              return {
                Success: false,
                ErrorMessage: 'Unable to load complete thread history for draft audience update.',
              };
            }
            draftThreadMessages = Boolean(threadAccess?.IsSharedGrant)
              ? await Promise.all(
                  draftMsgLoad.Messages.map((m) =>
                    this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m),
                  ),
                )
              : draftMsgLoad.Messages;
          }
          const audienceRes = await this.resolveAuthoritativeAudience({
            provider,
            user,
            account,
            channelType,
            driver,
            orgInternalDomains: resolvedPolicy.EffectivePolicy.InternalDomains,
            threadProviderId: draftThreadTarget,
            messageKind: msg.MessageKind,
            threadMessages: draftThreadMessages,
            callerRecipients: callerRecipRes.Recipients,
            useCanonicalReplyFallback: isReplyLike && Boolean(draftThread) && callerRecipRes.Recipients.length === 0,
            composeTarget: draftComposeTarget,
            mode: 'queue',
          });
          if (audienceRes.Ok === false) {
            return { Success: false, ErrorMessage: audienceRes.ErrorMessage };
          }
          normalizedRecipientsJson = JSON.stringify(audienceRes.Recipients);
          nextAudienceHash = audienceRes.AudienceHash;
          if (isConversationTarget) {
            nextExplicitAddedRecipients =
              audienceRes.PreservedExplicitRecipients && audienceRes.PreservedExplicitRecipients.length > 0
                ? audienceRes.PreservedExplicitRecipients
                : null;
            // R5-H8: Never allow UpdateDraft to silently establish an unreviewed expanded
            // conversation audience as the SendDraft baseline — preserve the prior reviewed
            // baseline hash and flag `audienceRequiresReview: true` whenever live membership expanded!
            const existingMeta = parseJsonObject(msg.MetadataJSON);
            const priorReviewedHash =
              typeof existingMeta['reviewedAudienceHash'] === 'string' &&
              existingMeta['reviewedAudienceHash'].trim()
                ? existingMeta['reviewedAudienceHash'].trim()
                : msg.AudienceHash ?? null;
            if (!priorReviewedHash || priorReviewedHash !== audienceRes.AudienceHash) {
              preservedReviewedAudienceHash = priorReviewedHash;
              nextAudienceRequiresReview = true;
            }
          }
        } else {
          let validated: InboxRecipient[];
          try {
            validated = ValidateAndNormalizeRecipients(patch.Recipients);
          } catch (err) {
            return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
          }
          const effectiveInternalDomains = ResolveEffectiveInternalDomains(
            resolvedPolicy.EffectivePolicy.InternalDomains,
            account?.AddressOrHandle,
            { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
          );
          const classified = ClassifyRecipientsServerSide(validated, effectiveInternalDomains);
          normalizedRecipientsJson = JSON.stringify(classified);
          nextAudienceHash = ComputeAudienceHash(classified, this.hmacSecret);
        }
      }

      const normalizedBody =
        patch.BodyPlainText !== undefined ? NormalizeCanonicalText(patch.BodyPlainText) : undefined;
      const bodyPlainTextChanged =
        normalizedBody !== undefined && normalizedBody !== (msg.BodyPlainText ?? '');
      const shouldClearBodyHtml = bodyPlainTextChanged && patch.BodyHTML === undefined;

      const contentChanged =
        patch.Subject !== undefined ||
        patch.BodyPlainText !== undefined ||
        patch.BodyHTML !== undefined ||
        patch.Recipients !== undefined;
      const postFieldsToCheck: string[] = [];
      if (shouldClearBodyHtml) {
        postFieldsToCheck.push('BodyHTML');
      }
      if (nextExplicitAddedRecipients !== undefined || nextAudienceRequiresReview !== undefined) {
        postFieldsToCheck.push('MetadataJSON');
      }
      if (contentChanged && msg.AuthoredBy === 'Agent Draft Unedited') {
        postFieldsToCheck.push('AuthoredBy');
      }
      if (postFieldsToCheck.length > 0) {
        const postFlsErr = this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', postFieldsToCheck);
        if (postFlsErr) {
          return { Success: false, ErrorMessage: postFlsErr };
        }
      }

      const isShared = await this.isSharedAccountId(provider, user, msg.AccountID);
      const writeRes = await this.writeGrantAuthorizedOwnedMessageUpdate(provider, user, msg, isShared, (record) => {
        if (patch.Subject !== undefined) {
          record.Subject = NormalizeCanonicalText(patch.Subject);
        }
        if (normalizedBody !== undefined) {
          record.BodyPlainText = normalizedBody;
          record.CanonicalDigest = ComputeCanonicalDigest(normalizedBody, this.hmacSecret);
        }
        if (patch.BodyHTML !== undefined) {
          record.BodyHTML = patch.BodyHTML ? NormalizeOutboundInboxHtml(patch.BodyHTML) : patch.BodyHTML;
        } else if (shouldClearBodyHtml) {
          record.BodyHTML = null;
        }
        if (normalizedRecipientsJson !== undefined) {
          record.RecipientsJSON = normalizedRecipientsJson;
          record.AudienceHash = nextAudienceHash ?? null;
        }
        if (nextExplicitAddedRecipients !== undefined || nextAudienceRequiresReview !== undefined) {
          record.MetadataJSON = MergeInboxMetadataJson(record.MetadataJSON, {
            ...(nextExplicitAddedRecipients !== undefined
              ? { explicitAddedRecipients: nextExplicitAddedRecipients }
              : {}),
            ...(nextAudienceRequiresReview !== undefined
              ? {
                  audienceRequiresReview: nextAudienceRequiresReview,
                  reviewedAudienceHash: preservedReviewedAudienceHash ?? null,
                }
              : {}),
          });
        }
        if (contentChanged && record.AuthoredBy === 'Agent Draft Unedited') {
          record.AuthoredBy = 'Agent Draft Edited';
        }
      });

      if (!writeRes.Success) {
        return { Success: false, ErrorMessage: writeRes.ErrorMessage };
      }
      return { Success: true, MessageID: msg.ID, AudienceHash: nextAudienceHash };
    });
  }

  /**
   * Delete an owner-only draft or cancelled message (including drafts on `Org Shared` accounts
   * after live grant verification). Refuses queued, pending-approval, sending, sent, or failed messages.
   */
  public async DiscardDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (!this.canDeleteEntity(provider, user, 'MJ: Inbox Messages')) {
      return { Success: false, ErrorMessage: 'Caller lacks delete permission on MJ: Inbox Messages.' };
    }
    return withMessageLock(messageId, async () => {
      const msg = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
      if (!msg) {
        return { Success: false, ErrorMessage: 'Draft message not found.' };
      }
      const isDiscardable = (msg.OutboxState === 'None' && Boolean(msg.IsDraft)) || msg.OutboxState === 'Cancelled';
      if (!isDiscardable) {
        return {
          Success: false,
          ErrorMessage: `Message cannot be discarded in state '${msg.OutboxState}'.`,
        };
      }
      const account = await this.loadAccount(provider, user, msg.AccountID);
      if (!account) {
        return { Success: false, ErrorMessage: 'Inbox account not found.' };
      }
      const isShared = account.AccountScope === 'Org Shared';
      return withMessageLock(`thread:${msg.ThreadID}`, () =>
        this.deleteDraftAndPruneEmptyThread(provider, user, msg, isShared),
      );
    });
  }

  /**
   * Send a previously persisted draft message (`IsDraft = true`), cancelled message, or
   * definitely-failed outbound message through the full governance, AudienceHash TOCTOU,
   * and Undo/Dispatch pipeline. Supports optional inline `Subject`, `BodyPlainText`, and
   * `BodyHTML` edits before queuing/sending.
   */
  public async SendDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    options?: {
      Subject?: string;
      BodyPlainText?: string;
      BodyHTML?: string | null;
      ExpectedAudienceHash?: string;
      ExternalAcknowledged?: boolean;
      Recipients?: unknown;
      Attachments?: unknown;
      MessageKind?: MJInboxMessageEntity['MessageKind'];
      CalendarResponse?: InboxCalendarRsvpResponse | null;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
    },
  ): Promise<InboxSendOutcome> {
    if (!this.canUpdateEntity(provider, user, 'MJ: Inbox Messages')) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: 'Caller lacks update permission on MJ: Inbox Messages.',
      };
    }
    const draftAckValidation = validateOptionalBooleanField(
      options?.ExternalAcknowledged,
      'ExternalAcknowledged',
    );
    if (draftAckValidation.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: draftAckValidation.ErrorMessage,
      };
    }
    const draftHashValidation = validateOptionalStringField(
      options?.ExpectedAudienceHash,
      'ExpectedAudienceHash',
    );
    if (draftHashValidation.Ok === false) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: draftHashValidation.ErrorMessage,
      };
    }
    const externalAcknowledged = draftAckValidation.Value;
    if (
      options?.MessageKind !== undefined &&
      options.MessageKind !== 'Original' &&
      options.MessageKind !== 'Reply' &&
      options.MessageKind !== 'Reply All' &&
      options.MessageKind !== 'Forward'
    ) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: `Unsupported MessageKind '${options.MessageKind}' for SendDraft.`,
      };
    }
    const baseWriteFields = [
      'RecipientsJSON',
      'AudienceHash',
      'ExternalAcknowledged',
      'SourceChannelKind',
      'AuthoredBy',
      'SendAuthorizedByUserID',
      'SentAt',
      'ReceivedAt',
      'IsDraft',
      'OutboxState',
      'OutboxSendsAt',
      'OutboxError',
      'GovernanceDecisionJSON',
      'CanonicalDigest',
      'MetadataJSON',
    ];
    if (options?.Subject !== undefined) baseWriteFields.push('Subject');
    if (options?.BodyPlainText !== undefined) baseWriteFields.push('BodyPlainText');
    if (options?.BodyHTML !== undefined) baseWriteFields.push('BodyHTML');
    if (options?.Attachments !== undefined) baseWriteFields.push('AttachmentsJSON');
    if (options?.MessageKind !== undefined) baseWriteFields.push('MessageKind');
    const initialFlsErr = this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', baseWriteFields);
    if (initialFlsErr) {
      return { Success: false, OutboxState: 'None', ErrorMessage: initialFlsErr };
    }

    return withMessageLock(messageId, async () => {
      const msg = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
      if (!msg) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Draft message not found.' };
      }
      const state = msg.OutboxState;
      const isDraftInNone = state === 'None' && msg.IsDraft;
      const isCancelled = state === 'Cancelled';
      const isRetryableFailure =
        state === 'Failed' && getStoredDispatchFailureKind(msg) === 'Definite';
      if (!isDraftInNone && !isCancelled && !isRetryableFailure) {
        return {
          Success: false,
          OutboxState: state,
          ErrorMessage:
            state === 'Failed'
              ? 'Cannot re-send a message with an unknown or ambiguous dispatch failure; verify delivery in the channel first.'
              : `Message is not a sendable draft (state '${state}').`,
        };
      }

      const account = await this.loadAccount(provider, user, msg.AccountID);
      if (!account) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Inbox account not found.' };
      }
      if (!account.IsActive) {
        return { Success: false, OutboxState: 'None', ErrorMessage: `Inbox account '${account.DisplayLabel}' is inactive.` };
      }
      if (!this.canSendFromAccount(user, account)) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Caller is not authorized to send from this account.' };
      }
      if (options?.TrustedAgentID && options.TrustedAgentID.trim()) {
        const bindingGate = await EvaluateSingleInboxAccountBinding(
          provider,
          user,
          account,
          options.TrustedAgentID,
        );
        if (bindingGate.Allowed === false) {
          return {
            Success: false,
            OutboxState: 'None',
            ErrorCode: bindingGate.Denial.ErrorCode,
            ErrorMessage: bindingGate.Denial.ErrorMessage,
            BindingDenial: bindingGate.Denial,
          };
        }
      }
      const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
      if (!channelType) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Channel type not found.' };
      }
      if (!channelType.IsActive) {
        return { Success: false, OutboxState: 'None', ErrorMessage: `Channel type '${channelType.Name}' is inactive.` };
      }

      const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const draftThreadAccess = await this.LoadAccessibleThread(provider, user, msg.ThreadID, true);
      const draftThread = draftThreadAccess?.Thread ?? null;
      if (!draftThread) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Draft thread not found or not accessible.' };
      }
      const normalizedDraftThreadTarget = NormalizeThreadProviderTarget(draftThread.ProviderThreadID);
      const draftThreadMessagesRes = await this.loadThreadMessagesWithStatus(
        provider,
        user,
        draftThread.ID,
        Boolean(draftThreadAccess?.IsSharedGrant),
        true,
      );
      if (!draftThreadMessagesRes.Success) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: 'Unable to load complete thread history for draft send verification.',
        };
      }
      const draftThreadMessages = Boolean(draftThreadAccess?.IsSharedGrant)
        ? await Promise.all(
            draftThreadMessagesRes.Messages.map((m) =>
              this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m),
            ),
          )
        : draftThreadMessagesRes.Messages;
      const draftComposeTarget = parseComposeTargetFromMetadata(msg.MetadataJSON);
      const draftCalendarResponse = parseCalendarResponseFromMetadata(msg.MetadataJSON);
      const effectiveCalendarResponse = options?.CalendarResponse ?? draftCalendarResponse;
      const driver = this.ChannelRegistry.ResolveDriver(channelType);
      const effectiveInternalDomains = ResolveEffectiveInternalDomains(
        resolvedPolicy.EffectivePolicy.InternalDomains,
        account.AddressOrHandle,
        { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
      );
      const channelCtx = this.buildChannelContext(
        provider,
        user,
        channelType,
        account,
        effectiveInternalDomains,
      );

      const effectiveMessageKind: MJInboxMessageEntity['MessageKind'] =
        options?.MessageKind ?? msg.MessageKind;
      const isReplyLike = effectiveMessageKind === 'Reply' || effectiveMessageKind === 'Reply All';
      const isConversationCompose = Boolean(
        draftComposeTarget && (draftComposeTarget.Source === 'Slack' || draftComposeTarget.Source === 'Teams'),
      );
      const resolvedDraftAttachments = resolveDraftOutboundAttachments(
        msg.MetadataJSON,
        options?.Attachments,
      );
      if (resolvedDraftAttachments.Ok === false) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: resolvedDraftAttachments.ErrorMessage,
        };
      }
      const effectiveAttachments = resolvedDraftAttachments.Attachments;

      const isConversationTarget = isConversationTargetForDriver(
        driver,
        normalizedDraftThreadTarget,
        draftComposeTarget,
      );
      // R4-H15: Reject explicit null or non-array Recipients on SendDraft before any fallback.
      if (options?.Recipients !== undefined) {
        const sendDraftStructErr = this.prevalidateCallerRecipientsStructure(
          options.Recipients,
          isConversationTarget,
        );
        if (sendDraftStructErr) {
          return {
            Success: false,
            OutboxState: 'None',
            ErrorMessage: sendDraftStructErr,
          };
        }
      }
      // R5-H10: Strictly distinguish missing, intentionally empty, valid, and corrupted stored
      // RecipientsJSON so malformed persisted email drafts fail closed instead of redirecting to
      // the canonical thread sender!
      const persistedStored = parsePersistedRecipientsValidated(msg.RecipientsJSON);
      const hasExplicitOptionsRecipients =
        options?.Recipients !== undefined &&
        options?.Recipients !== null &&
        !(Array.isArray(options.Recipients) && options.Recipients.length === 0);
      const callerPassedEmptyArray = Array.isArray(options?.Recipients) && options.Recipients.length === 0;

      if (callerPassedEmptyArray && !isConversationTarget) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: 'Recipients must be a non-empty array of recipient objects.',
        };
      }
      if (!hasExplicitOptionsRecipients && !isConversationTarget && persistedStored.State === 'corrupt') {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: persistedStored.ErrorMessage ?? 'Stored draft RecipientsJSON is corrupted.',
        };
      }
      const rawStoredRecipients = persistedStored.Recipients;
      // Normalize stale legacy same-domain email flags (previously persisted with IsExternal: true
      // when org InternalDomains was empty) consistently across Preview, UpdateDraft, and SendDraft.
      const storedRecipients = isConversationTarget
        ? rawStoredRecipients
        : normalizeStoredEmailDraftRecipients(rawStoredRecipients, effectiveInternalDomains);
      const storedExplicitAdditions = parseExplicitAddedRecipientsFromMetadata(msg.MetadataJSON);

      let callerRecipients: InboxRecipient[] = [];
      if (hasExplicitOptionsRecipients) {
        const normalizedExplicit = this.normalizeCallerRecipientsForDriver(
          options?.Recipients,
          isReplyLike,
          isConversationCompose || isConversationTarget,
          driver,
        );
        if (normalizedExplicit.Ok === false) {
          return { Success: false, OutboxState: 'None', ErrorMessage: normalizedExplicit.ErrorMessage };
        }
        callerRecipients = normalizedExplicit.Recipients;
      } else if (!callerPassedEmptyArray && storedRecipients.length > 0) {
        callerRecipients = storedRecipients;
      }

      const canReadDraftMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
      const deniedDraftMsgFields = canReadDraftMessages
        ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
        : new Set<string>();
      if (
        !hasExplicitOptionsRecipients &&
        (isConversationTarget || (isReplyLike && callerRecipients.length === 0)) &&
        (!canReadDraftMessages ||
          deniedDraftMsgFields.has('senderaddress') ||
          deniedDraftMsgFields.has('recipientsjson'))
      ) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: 'Caller lacks read permission on message audience fields.',
        };
      }

      // R5-M3 + R5-H5: For implicit-audience conversation targets, both omitted `Recipients` AND
      // `Recipients: []` recover deliberately persisted `storedExplicitAdditions` (aligning with
      // draft-aware `PreviewAudience`) while keeping them distinct from echoed preview rosters!
      const requestedOverrideRecipients = hasExplicitOptionsRecipients
        ? callerRecipients
        : isConversationTarget
          ? storedExplicitAdditions
          : [];
      const explicitAdditionsForDraft =
        !hasExplicitOptionsRecipients && isConversationTarget && storedExplicitAdditions.length > 0
          ? storedExplicitAdditions
          : undefined;

      const audienceRes = await this.resolveAuthoritativeAudience({
        provider,
        user,
        account,
        channelType,
        driver,
        orgInternalDomains: resolvedPolicy.EffectivePolicy.InternalDomains,
        threadProviderId: normalizedDraftThreadTarget,
        messageKind: effectiveMessageKind,
        threadMessages: draftThreadMessages,
        callerRecipients,
        requestedOverrideRecipients,
        explicitAddedRecipients: explicitAdditionsForDraft,
        hasExpectedAudienceHash: Boolean(options?.ExpectedAudienceHash),
        useCanonicalReplyFallback:
          isReplyLike &&
          !callerPassedEmptyArray &&
          callerRecipients.length === 0 &&
          persistedStored.State !== 'corrupt',
        composeTarget: draftComposeTarget,
        mode: 'queue',
      });
      if (audienceRes.Ok === false) {
        return { Success: false, OutboxState: 'None', ErrorMessage: audienceRes.ErrorMessage };
      }
      const classified = audienceRes.Recipients;
      const hasExternal = audienceRes.HasExternalRecipient;
      const audienceHash = audienceRes.AudienceHash;

      let draftValidation: InboxOutboundValidationResult = { Valid: true };
      try {
        if (typeof driver.ValidateOutboundDispatch === 'function') {
          draftValidation = await driver.ValidateOutboundDispatch(channelCtx, {
            ThreadProviderID: normalizedDraftThreadTarget,
            MessageKind: effectiveMessageKind,
            Recipients: classified,
            ComposeTarget: draftComposeTarget,
            CalendarResponse: effectiveCalendarResponse,
            Attachments: effectiveAttachments.length > 0 ? effectiveAttachments : undefined,
          });
        }
      } catch (err) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        };
      }
      if (!draftValidation.Valid) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: draftValidation.ErrorMessage || 'Outbound operation is not supported by this channel.',
        };
      }

      const decision = EvaluateSendGovernance(resolvedPolicy, account.ChannelTypeID, hasExternal, 0, false);

      if (!decision.ChannelAllowed) {
        return { Success: false, OutboxState: 'None', AudienceHash: audienceHash, ErrorMessage: decision.Reasons.join(' ') };
      }
      if (options?.ExpectedAudienceHash && !VerifyAudienceHash(classified, options.ExpectedAudienceHash, this.hmacSecret)) {
        return { Success: false, OutboxState: 'None', AudienceHash: audienceHash, ErrorMessage: 'AudienceHash TOCTOU check failed.' };
      }
      // R4-H8 + R5-H8: Require a reviewed ExpectedAudienceHash whenever an existing implicit-audience
      // conversation draft's live membership differs from the last explicitly reviewed baseline
      // (including wholly internal membership expansion or an unreviewed UpdateDraft rewrite).
      const draftMeta = parseJsonObject(msg.MetadataJSON);
      const draftAudienceRequiresReview = draftMeta['audienceRequiresReview'] === true;
      const baselineReviewedHash =
        typeof draftMeta['reviewedAudienceHash'] === 'string' &&
        draftMeta['reviewedAudienceHash'].trim()
          ? draftMeta['reviewedAudienceHash'].trim()
          : msg.AudienceHash ?? null;
      const persistedDraftMatchesLive =
        !draftAudienceRequiresReview &&
        (baselineReviewedHash
          ? VerifyAudienceHash(classified, baselineReviewedHash, this.hmacSecret)
          : storedRecipients.length > 0 &&
            VerifyAudienceHash(
              classified,
              ComputeAudienceHash(storedRecipients, this.hmacSecret),
              this.hmacSecret,
            ));
      if (
        !options?.ExpectedAudienceHash &&
        audienceRes.LiveConversationAuthoritative &&
        !persistedDraftMatchesLive
      ) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage:
            'Conversation audience changed since draft was saved; ExpectedAudienceHash is required.',
        };
      }
      if (hasExternal && !options?.ExpectedAudienceHash) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: 'External draft send requires ExpectedAudienceHash.',
        };
      }
      if (hasExternal && resolvedPolicy.EffectivePolicy.RequireExternalSendConfirm && !externalAcknowledged) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: 'External draft send requires ExpectedAudienceHash and ExternalAcknowledged = true.',
        };
      }

      const rawSubject = options?.Subject !== undefined ? options.Subject : (msg.Subject ?? '');
      const rawBody = options?.BodyPlainText !== undefined ? options.BodyPlainText : (msg.BodyPlainText ?? '');
      const normalizedSubject = NormalizeCanonicalText(rawSubject);
      const normalizedBody = NormalizeCanonicalText(rawBody);
      const bodyPlainTextChanged = normalizedBody !== (msg.BodyPlainText ?? '');
      const shouldClearBodyHtml = bodyPlainTextChanged && options?.BodyHTML === undefined;
      const postFieldsToCheck: string[] = [];
      if (normalizedSubject !== (msg.Subject ?? '')) postFieldsToCheck.push('Subject');
      if (bodyPlainTextChanged) postFieldsToCheck.push('BodyPlainText');
      if (shouldClearBodyHtml) postFieldsToCheck.push('BodyHTML');
      if (postFieldsToCheck.length > 0) {
        const contentFlsErr = this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', postFieldsToCheck);
        if (contentFlsErr) {
          return { Success: false, OutboxState: 'None', ErrorMessage: contentFlsErr };
        }
      }

      const resolvedDraftChannelKind = ResolveSourceChannelKind({
        ComposeTarget: draftComposeTarget,
        ThreadMessages: draftThreadMessages,
        ThreadProviderID: draftThread?.ProviderThreadID,
        MessageSourceChannelKind: msg.SourceChannelKind,
        ChannelType: channelType,
      });

      const resolvedDraftReplySource = resolveBoundReplySource(
        draftThreadMessages,
        msg.ID,
        effectiveMessageKind,
        this.hmacSecret,
      );
      if (resolvedDraftReplySource.Valid === false) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: resolvedDraftReplySource.ErrorMessage,
        };
      }

      const canBackfillBodyHtml =
        options?.BodyHTML === undefined &&
        !shouldClearBodyHtml &&
        !(msg.BodyHTML && msg.BodyHTML.trim()) &&
        normalizedBody.trim().length > 0 &&
        !this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', ['BodyHTML']);
      const undoWindowSec = Math.max(0, decision.UndoWindowSeconds);
      const sendsAt = new Date(Date.now() + undoWindowSec * 1000);
      const isSharedAccount = account.AccountScope === 'Org Shared';
      const writeRes = await this.writeGrantAuthorizedOwnedMessageUpdate(
        provider,
        user,
        msg,
        isSharedAccount,
        (record) => {
          if (effectiveMessageKind !== record.MessageKind) {
            record.MessageKind = effectiveMessageKind;
          }
          if (options?.Subject !== undefined || normalizedSubject !== (record.Subject ?? '')) {
            record.Subject = normalizedSubject;
          }
          if (options?.BodyPlainText !== undefined || normalizedBody !== (record.BodyPlainText ?? '')) {
            record.BodyPlainText = normalizedBody;
          }
          if (options?.BodyHTML !== undefined) {
            record.BodyHTML = options.BodyHTML ? NormalizeOutboundInboxHtml(options.BodyHTML) : options.BodyHTML;
          } else if (shouldClearBodyHtml || canBackfillBodyHtml) {
            record.BodyHTML = RenderInboxMarkdownToSafeHtml(normalizedBody) || null;
          }
          if (resolvedDraftAttachments.Modified) {
            record.AttachmentsJSON =
              effectiveAttachments.length > 0
                ? JSON.stringify(
                    effectiveAttachments.map((att) => ({
                      ID: att.ID,
                      FileName: att.FileName,
                      ContentType: att.ContentType,
                      SizeBytes: att.SizeBytes,
                      ScanStatus: 'Not Scanned',
                    })),
                  )
                : null;
          }
          record.CanonicalDigest = ComputeCanonicalDigest(normalizedBody, this.hmacSecret);
          record.RecipientsJSON = JSON.stringify(classified);
          record.AudienceHash = audienceHash;
          // R4-H9 + R5-H11: Persist strictly validated boolean caller acknowledgement ONLY.
          record.ExternalAcknowledged = externalAcknowledged;
          record.SourceChannelKind = resolvedDraftChannelKind;
          record.AuthoredBy = record.AuthoredBy === 'Agent Draft Unedited' ? 'Agent Draft Edited' : 'Human';
          // Record human authorization separately while preserving InitiatedByAgentRunID for authoring audit (N-7).
          record.SendAuthorizedByUserID = user.ID;
          record.SentAt = null;
          record.ReceivedAt = new Date();
          record.IsDraft = false;
          record.OutboxState = 'Queued Undo';
          record.OutboxSendsAt = sendsAt;
          record.OutboxError = null;
          record.GovernanceDecisionJSON = JSON.stringify(decision);
          const baseMetadata = resolvedDraftAttachments.Modified
            ? stripOutboundAttachmentsFromMetadata(record.MetadataJSON)
            : record.MetadataJSON;
          const persistExplicitAdditions =
            driver.Capabilities?.Shape === 'Conversation'
              ? audienceRes.PreservedExplicitRecipients && audienceRes.PreservedExplicitRecipients.length > 0
                ? audienceRes.PreservedExplicitRecipients
                : null
              : undefined;
          record.MetadataJSON = MergeInboxMetadataJson(baseMetadata, {
            boundThreadProviderId: normalizedDraftThreadTarget,
            boundReplySource: resolvedDraftReplySource.BoundSource,
            reviewedAudienceHash: audienceHash,
            audienceRequiresReview: null,
            ...(persistExplicitAdditions !== undefined
              ? { explicitAddedRecipients: persistExplicitAdditions }
              : {}),
            ...(resolvedDraftAttachments.Modified && effectiveAttachments.length > 0
              ? { outboundAttachments: effectiveAttachments }
              : {}),
            ...(options?.CalendarResponse !== undefined && effectiveCalendarResponse
              ? { calendarResponse: effectiveCalendarResponse }
              : {}),
          });
        },
      );
      if (!writeRes.Success) {
        return { Success: false, OutboxState: 'None', ErrorMessage: writeRes.ErrorMessage ?? 'Failed to queue draft.' };
      }

      if (undoWindowSec === 0) {
        const res = await this.claimAndDispatchMessageInner(provider, user, msg.ID, new Date(), false);
        return {
          Success: res.Dispatched,
          ThreadID: msg.ThreadID,
          MessageID: msg.ID,
          OutboxState: res.OutboxState,
          ProviderMessageID: res.ProviderMessageID,
          AudienceHash: res.AudienceHash ?? audienceHash,
          ErrorMessage: res.ErrorMessage,
        };
      }

      return {
        Success: true,
        ThreadID: msg.ThreadID,
        MessageID: msg.ID,
        OutboxState: 'Queued Undo',
        OutboxSendsAt: sendsAt.toISOString(),
        AudienceHash: audienceHash,
      };
    });
  }

  /**
   * Cancel a message queued inside the Server Undo Outbox before its grace window elapses.
   * Enforces caller Update permission and field-level update denies before cancelling, and
   * uses a conditional atomic DB UPDATE (`WHERE OutboxState = 'Queued Undo'`) on SQL providers
   * so two MJAPI replicas can never cancel a message that has already been claimed as `'Sending'`.
   */
  public async CancelUndoOutbox(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (!this.canUpdateEntity(provider, user, 'MJ: Inbox Messages')) {
      return { Success: false, ErrorMessage: 'Caller lacks update permission on MJ: Inbox Messages.' };
    }
    const flsErr = this.checkDeniedUpdateFields(provider, user, 'MJ: Inbox Messages', [
      'OutboxState',
      'IsDraft',
    ]);
    if (flsErr) {
      return { Success: false, ErrorMessage: flsErr };
    }

    return withMessageLock(messageId, async () => {
      const msg = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
      if (!msg) {
        return { Success: false, ErrorMessage: 'Message not found.' };
      }
      if (msg.OutboxState !== 'Queued Undo') {
        return { Success: false, ErrorMessage: `Message cannot be undone in state '${msg.OutboxState}'.` };
      }
      const cancelled = await this.atomicallyCancelQueuedMessage(provider, user, msg);
      if (!cancelled) {
        return {
          Success: false,
          ErrorMessage: 'Message could not be cancelled (already claimed for sending or cancelled).',
        };
      }
      return { Success: true };
    });
  }

  /**
   * Flush elapsed `Queued Undo` messages through their registered channel provider.
   * Discovery runs as the system user so `Org Shared` rows hidden by UI Read RLS are included;
   * each row is then loaded through {@link loadAccessibleOwnedMessage} and re-checked against
   * live account grants, monotonic governance policy, and `AudienceHash` before dispatch.
   */
  public async FlushDueOutboxMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    now: Date = new Date(),
    onError?: (errorMessage: string) => void,
  ): Promise<number> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; AccountID: string; OutboxSendsAt: Date | null }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID', 'AccountID', 'OutboxSendsAt'],
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND OutboxState = 'Queued Undo'`,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!res.Success) {
      return 0;
    }

    let flushed = 0;
    const accountGrantCache = new UUIDMap<boolean>();
    for (const row of res.Results) {
      try {
        if (row.OutboxSendsAt && new Date(row.OutboxSendsAt).getTime() > now.getTime()) {
          // Cancel immediately even inside the undo window if the caller lost their send grant,
          // so a later re-grant cannot dispatch a stale queued send.
          if (row.AccountID) {
            let hasGrant = accountGrantCache.Get(row.AccountID);
            if (hasGrant === undefined) {
              const acctRes = await rv.RunView<MJInboxAccountEntity>(
                {
                  EntityName: 'MJ: Inbox Accounts',
                  ExtraFilter: `ID = '${EscapeSQLString(row.AccountID)}'`,
                  MaxRows: 1,
                  BypassCache: true,
                  ResultType: 'entity_object',
                },
                systemUser,
              );
              hasGrant =
                acctRes.Success && acctRes.Results.length > 0
                  ? this.canSendFromAccount(user, acctRes.Results[0])
                  : true;
              accountGrantCache.Set(row.AccountID, hasGrant);
            }
            if (!hasGrant) {
              await withMessageLock(row.ID, () =>
                this.cancelOwnedMessageIfGrantRevoked(provider, user, row.ID, 'Queued Undo'),
              );
            }
          }
          continue;
        }
        const outcome = await this.claimAndDispatchMessage(provider, user, row.ID, now, false);
        if (outcome.Dispatched) {
          flushed++;
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const msg = `Inbox outbox flush failed for owner '${user.ID}' message '${row.ID}': ${detail}`;
        LogError(msg);
        onError?.(msg);
      }
    }
    return flushed;
  }

  /**
   * Process resolved `MJ: AI Agent Requests` approvals for `user`'s `Pending Approval` messages:
   * - Discovery runs as the system user so `Org Shared` rows hidden by UI Read RLS are included.
   * - Each discovered message is loaded via {@link loadAccessibleOwnedMessage} so active grants are verified.
   * - `Approved` -> re-check channel allowlist & AudienceHash, dispatch via real driver, mark `Sent`.
   * - `Rejected` / `Expired` / `Canceled` -> move back to cancelled draft (`IsDraft = true`).
   */
  public async ProcessApprovedSendRequests(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ SentCount: number; CancelledCount: number; Errors: string[] }> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const pendingRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID'],
        ExtraFilter:
          `OwnerUserID = '${EscapeSQLString(user.ID)}' AND ` +
          `OutboxState = 'Pending Approval' AND ApprovalRequestID IS NOT NULL`,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!pendingRes.Success) {
      return { SentCount: 0, CancelledCount: 0, Errors: [pendingRes.ErrorMessage || 'Failed to load pending approvals.'] };
    }

    let sentCount = 0;
    let cancelledCount = 0;
    const errors: string[] = [];

    for (const row of pendingRes.Results) {
      try {
        const msg = await this.loadAccessibleOwnedMessage(provider, user, row.ID, true);
        if (!msg) {
          const cancelledForRevoke = await withMessageLock(row.ID, () =>
            this.cancelOwnedMessageIfGrantRevoked(provider, user, row.ID, 'Pending Approval'),
          );
          if (cancelledForRevoke) {
            cancelledCount++;
          }
          continue;
        }
        if (!msg.ApprovalRequestID) continue;
        const reqRes = await rv.RunView<MJAIAgentRequestEntity>(
          {
            EntityName: 'MJ: AI Agent Requests',
            ExtraFilter: `ID = '${EscapeSQLString(msg.ApprovalRequestID)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
          },
          user,
        );
        if (!reqRes.Success || reqRes.Results.length === 0) {
          continue;
        }
        const req = reqRes.Results[0];
        if (req.Status === 'Approved') {
          const liveThreadAccess = await this.LoadAccessibleThread(provider, user, msg.ThreadID, true);
          const liveThreadMessages = liveThreadAccess
            ? await this.loadThreadMessages(
                provider,
                user,
                liveThreadAccess.Thread.ID,
                liveThreadAccess.IsSharedGrant,
                true,
              )
            : [];
          const verification = this.verifyBoundApprovalRequest(
            req,
            msg,
            liveThreadAccess?.Thread ?? null,
            liveThreadMessages,
            user,
          );
          if (!verification.Valid) {
            // If another replica already consumed this approval for the exact same message,
            // skip cleanly instead of cancelling or overwriting an in-flight/sent message (F-4).
            if (verification.AlreadyConsumed && verification.SameMessage) {
              continue;
            }
            const cancelled = await this.cancelMessageWithReason(
              provider,
              user,
              msg.ID,
              verification.Reason ?? 'Approval binding validation failed.',
            );
            if (cancelled.Success) {
              cancelledCount++;
            }
            errors.push(`Message '${msg.ID}': ${verification.Reason ?? 'Approval binding validation failed.'}`);
            continue;
          }
          // Claim the message atomically ('Pending Approval' -> 'Sending') BEFORE consuming
          // the approval so another replica never observes consumedAt in a pre-claim gap (F-4).
          // Re-verify the content/dispatch/thread/reply-source binding against the freshly claimed
          // row, live thread, and live thread messages before consuming.
          const outcome = await this.claimAndDispatchMessage(
            provider,
            user,
            msg.ID,
            new Date(),
            true,
            async (claimedMsg, liveThread, isSharedGrant) => {
              const freshMessages = await this.loadThreadMessages(
                provider,
                user,
                liveThread.ID,
                isSharedGrant,
                true,
              );
              const recheck = this.verifyBoundApprovalRequest(
                req,
                claimedMsg,
                liveThread,
                freshMessages,
                user,
              );
              if (!recheck.Valid) {
                return { Ok: false, ErrorMessage: recheck.Reason ?? 'Approval binding validation failed.' };
              }
              const consumed = await this.consumeApprovalRequest(req, claimedMsg.ID, user);
              if (!consumed.Success) {
                return { Ok: false, ErrorMessage: consumed.ErrorMessage ?? 'Failed to consume single-use approval.' };
              }
              return { Ok: true };
            },
          );
          if (outcome.Dispatched) {
            sentCount++;
          } else if (outcome.ErrorMessage) {
            errors.push(`Message '${msg.ID}': ${outcome.ErrorMessage}`);
          }
        } else if (
          req.Status === 'Rejected' ||
          req.Status === 'Expired' ||
          req.Status === 'Canceled' ||
          req.Status === 'Responded'
        ) {
          const cancelled = await this.cancelMessageWithReason(
            provider,
            user,
            msg.ID,
            `Approval request ended with status '${req.Status}'.`,
          );
          if (cancelled.Success) {
            cancelledCount++;
          } else if (cancelled.ErrorMessage) {
            errors.push(`Failed to cancel message '${msg.ID}': ${cancelled.ErrorMessage}`);
          }
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        const errMsg = `Inbox approval processing failed for owner '${user.ID}' message '${row.ID}': ${detail}`;
        LogError(errMsg);
        errors.push(errMsg);
      }
    }

    return { SentCount: sentCount, CancelledCount: cancelledCount, Errors: errors };
  }

  /**
   * Cancel all queued/pending outbound messages belonging to a deactivated user (N-8).
   */
  public async CancelPendingForInactiveUser(
    provider: IMetadataProvider,
    discoveryUser: UserInfo,
    ownerUserId: string,
  ): Promise<number> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter:
          `OwnerUserID = '${EscapeSQLString(ownerUserId)}' AND ` +
          `OutboxState IN ('Queued Undo', 'Pending Approval')`,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      discoveryUser,
    );
    if (!res.Success) {
      LogError(`CancelPendingForInactiveUser query failed for '${ownerUserId}': ${res.ErrorMessage ?? 'unknown error'}`);
      return 0;
    }
    let cancelled = 0;
    for (const msg of res.Results) {
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      msg.OutboxError = 'Owner user account is deactivated; outbound dispatch cancelled.';
      const saved = await RunInInboxServerWriteScope(discoveryUser.ID, ['MJ: Inbox Messages'], () => msg.Save());
      if (saved) {
        cancelled++;
      } else {
        LogError(`CancelPendingForInactiveUser failed to save '${msg.ID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
    }
    return cancelled;
  }

  /**
   * Attach tags to an `MJ: Inbox Threads` record using MJ's native `MJ: Tags` & `MJ: Tagged Items`.
   * Checks every `Save()` return value.
   */
  public async ApplyNativeTags(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    tagNames: ReadonlyArray<string>,
    abortSignal?: AbortSignal,
  ): Promise<string[]> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity || tagNames.length === 0 || abortSignal?.aborted) {
      return [];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const applied: string[] = [];
    const seenNormalized = new Set<string>();
    for (const rawName of tagNames) {
      if (abortSignal?.aborted) break;
      const trimmed = rawName.trim();
      if (!trimmed) continue;
      const name = TruncateToEntityFieldMaxLength(
        provider,
        'MJ: Tags',
        'Name',
        trimmed,
        DEFAULT_TAG_NAME_MAX_LENGTH,
      );
      const displayName = TruncateToEntityFieldMaxLength(
        provider,
        'MJ: Tags',
        'DisplayName',
        trimmed,
        DEFAULT_TAG_NAME_MAX_LENGTH,
      );
      const dedupeKey = name.toLowerCase();
      if (seenNormalized.has(dedupeKey)) continue;
      seenNormalized.add(dedupeKey);
      const tag = await this.resolveOrCreateNativeTagIdempotent(provider, rv, user, name, displayName, abortSignal);
      if (!tag || abortSignal?.aborted) break;

      const existingLink = await rv.RunView<MJTaggedItemEntity>(
        {
          EntityName: 'MJ: Tagged Items',
          ExtraFilter: `TagID = '${EscapeSQLString(tag.ID)}' AND EntityID = '${EscapeSQLString(threadEntity.ID)}' AND RecordID = '${EscapeSQLString(threadId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (abortSignal?.aborted) break;
      if (!existingLink.Success || existingLink.Results.length === 0) {
        const item = await provider.GetEntityObject<MJTaggedItemEntity>('MJ: Tagged Items', user);
        if (abortSignal?.aborted) break;
        item.TagID = tag.ID;
        item.EntityID = threadEntity.ID;
        item.RecordID = threadId;
        item.Weight = 1;
        if (!(await item.Save())) {
          throw new Error(
            `Failed to attach native tag '${name}' to thread '${threadId}': ${item.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
      }
      applied.push(name);
    }
    return applied;
  }

  /**
   * M8 / R2-H1: Serialize per-(database, tagName) creation via the provider-scoped lock and fall back
   * to a fresh `BypassCache` lookup on uniqueness conflicts so concurrent bulk tag operations never
   * create duplicates, never leak provider-bound entities across databases, and never share abort state.
   */
  private async resolveOrCreateNativeTagIdempotent(
    provider: IMetadataProvider,
    rv: RunView,
    user: UserInfo,
    name: string,
    displayName: string,
    abortSignal?: AbortSignal,
  ): Promise<MJTagEntity | null> {
    if (abortSignal?.aborted) return null;
    return withMessageMetadataLock(provider, `native-tag::${name.toLowerCase()}`, async () => {
      if (abortSignal?.aborted) return null;
      const existingTag = await rv.RunView<MJTagEntity>(
        {
          EntityName: 'MJ: Tags',
          ExtraFilter: `Name = '${EscapeSQLString(name)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        user,
      );
      if (abortSignal?.aborted) return null;
      if (existingTag.Success && existingTag.Results.length > 0) {
        return existingTag.Results[0] ?? null;
      }
      const created = await provider.GetEntityObject<MJTagEntity>('MJ: Tags', user);
      if (abortSignal?.aborted) return null;
      created.Name = name;
      created.DisplayName = displayName;
      if (await created.Save()) {
        return created;
      }
      // Uniqueness-conflict recovery across workers/instances: re-query fresh before throwing.
      const retryLookup = await rv.RunView<MJTagEntity>(
        {
          EntityName: 'MJ: Tags',
          ExtraFilter: `Name = '${EscapeSQLString(name)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        user,
      );
      if (retryLookup.Success && retryLookup.Results.length > 0) {
        return retryLookup.Results[0] ?? null;
      }
      throw new Error(
        `Failed to create native tag '${name}': ${created.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    });
  }

  private async removeNativeTags(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    tagNames: ReadonlyArray<string>,
  ): Promise<number> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity || tagNames.length === 0) {
      return 0;
    }
    const removeSet = new Set(tagNames.map((t) => t.trim().toLowerCase()).filter(Boolean));
    if (removeSet.size === 0) {
      return 0;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const itemsRes = await rv.RunView<MJTaggedItemEntity>(
      {
        EntityName: 'MJ: Tagged Items',
        ExtraFilter: `EntityID = '${EscapeSQLString(threadEntity.ID)}' AND RecordID = '${EscapeSQLString(threadId)}'`,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!itemsRes.Success || itemsRes.Results.length === 0) {
      return 0;
    }
    const tagNameById = await this.resolveTagNamesById(
      provider,
      user,
      itemsRes.Results.filter((i) => !i.Tag).map((i) => i.TagID),
    );
    let removed = 0;
    for (const item of itemsRes.Results) {
      const resolvedName = (item.Tag || tagNameById.Get(item.TagID) || '').trim().toLowerCase();
      if (!resolvedName || !removeSet.has(resolvedName)) continue;
      if (!(await item.Delete())) {
        throw new Error(
          `Failed to remove native tag '${resolvedName}' from thread '${threadId}': ${item.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
      removed++;
    }
    return removed;
  }

  private async resolveTagNamesById(
    provider: IMetadataProvider,
    user: UserInfo,
    tagIds: ReadonlyArray<string>,
  ): Promise<UUIDMap<string>> {
    const out = new UUIDMap<string>();
    const uniqueIds = [...new Set(tagIds.filter(Boolean))];
    if (uniqueIds.length === 0) return out;
    const rv = RunView.FromMetadataProvider(provider);
    const inList = uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await rv.RunView<{ ID: string; Name: string }>(
      {
        EntityName: 'MJ: Tags',
        Fields: ['ID', 'Name'],
        ExtraFilter: `ID IN (${inList})`,
        ResultType: 'simple',
      },
      user,
    );
    if (res.Success) {
      for (const row of res.Results) {
        if (row.ID && row.Name) {
          out.Set(row.ID, row.Name);
        }
      }
    }
    return out;
  }

  private async propagateTagsToSourceIfEnabled(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    account: MJInboxAccountEntity,
    channelType: MJInboxChannelTypeEntity,
    messages: ReadonlyArray<MJInboxMessageEntity>,
    tags: ReadonlyArray<string>,
    mode: 'add' | 'remove' | 'replace',
    internalDomains: ReadonlyArray<string>,
    allowProviderWriteback: boolean,
    abortSignal?: AbortSignal,
  ): Promise<{ PropagatedToSource: boolean; Aborted?: boolean; ErrorMessage?: string }> {
    // Astra R11-H8 / R14-M8 / R15-M22: Respect AllowProviderWriteback = false AND distinguish
    // AbortSignal cancellation from disabled sync settings!
    if (abortSignal?.aborted) {
      return { PropagatedToSource: false, Aborted: true };
    }
    if (!allowProviderWriteback) {
      return { PropagatedToSource: false };
    }
    if (mode !== 'replace' && tags.length === 0) {
      return { PropagatedToSource: false };
    }
    let driver: BaseInboxChannelProvider;
    try {
      driver = this.ChannelRegistry.ResolveDriver(channelType);
    } catch {
      return { PropagatedToSource: false };
    }
    if (!driver.Capabilities.SupportsSourceTags) {
      return { PropagatedToSource: false };
    }
    const syncOpts = ParseAccountSourceSyncOptions(account.SyncPolicyJSON, driver.Capabilities);
    const explicitTagOverride = hasExplicitSyncPolicyFlag(account.SyncPolicyJSON, 'syncTagsToSource', 'SyncTagsToSource');
    const userSettings = explicitTagOverride ? null : await this.LoadUserInboxSettings(provider, user);
    if (abortSignal?.aborted) {
      return { PropagatedToSource: false, Aborted: true };
    }
    const syncTagsEnabled = explicitTagOverride
      ? syncOpts.SyncTagsToSource
      : (userSettings?.Sync.SyncTagsToSource ?? syncOpts.SyncTagsToSource);
    if (!syncTagsEnabled) {
      return { PropagatedToSource: false };
    }
    const providerMessageIds = messages
      .filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled')
      .map((m) => (m.ProviderMessageID ?? '').trim())
      .filter((id) => id.length > 0 && !IsPlaceholderProviderMessageId(id));
    if (abortSignal?.aborted) {
      return { PropagatedToSource: false, Aborted: true };
    }
    if (providerMessageIds.length === 0) {
      return { PropagatedToSource: false };
    }
    try {
      const res = await driver.SetSourceTags(
        this.buildChannelContext(provider, user, channelType, account, internalDomains),
        {
          ThreadProviderID: thread.ProviderThreadID,
          ProviderMessageIDs: [...new Set(providerMessageIds)],
          Tags: tags,
          Mode: mode,
        },
      );
      if (!res.Success && res.ErrorMessage) {
        LogError(
          `InboxService.propagateTagsToSourceIfEnabled failed on thread '${thread.ID}': ${res.ErrorMessage}`,
        );
      }
      return { PropagatedToSource: res.PropagatedToSource, ErrorMessage: res.ErrorMessage };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`InboxService.propagateTagsToSourceIfEnabled error on thread '${thread.ID}': ${msg}`);
      return { PropagatedToSource: false, ErrorMessage: msg };
    }
  }

  private async stampMessageCorrelationIfEnabled(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    msg: MJInboxMessageEntity,
    account: MJInboxAccountEntity,
    channelType: MJInboxChannelTypeEntity,
    driver: BaseInboxChannelProvider,
    internalDomains: ReadonlyArray<string>,
    isSharedNonOwner: boolean,
    allowProviderWriteback: boolean,
  ): Promise<boolean> {
    // Opus R12-M6: Respect governance policy AllowProviderWriteback = false before stamping external mailbox headers/extensions.
    if (!allowProviderWriteback) {
      return false;
    }
    if (!driver.Capabilities.SupportsSourceCorrelationMetadata) {
      return false;
    }
    const syncOpts = ParseAccountSourceSyncOptions(account.SyncPolicyJSON, driver.Capabilities);
    const explicitCorrOverride = hasExplicitSyncPolicyFlag(
      account.SyncPolicyJSON,
      'writeCorrelationIdToSource',
      'WriteCorrelationIdToSource',
    );
    const userSettings = explicitCorrOverride ? null : await this.LoadUserInboxSettings(provider, user);
    const writeCorrEnabled = explicitCorrOverride
      ? syncOpts.WriteCorrelationIdToSource
      : (userSettings?.Sync.WriteCorrelationIdToSource ?? syncOpts.WriteCorrelationIdToSource);
    if (!writeCorrEnabled) {
      return false;
    }
    const providerMsgId = (msg.ProviderMessageID ?? '').trim();
    if (!providerMsgId || IsPlaceholderProviderMessageId(providerMsgId)) {
      return false;
    }
    if (isMessageCorrelationStamped(msg.MetadataJSON)) {
      return false;
    }
    try {
      const res = await driver.WriteSourceCorrelationMetadata(
        this.buildChannelContext(provider, user, channelType, account, internalDomains),
        {
          ThreadProviderID: thread.ProviderThreadID,
          ProviderMessageIDs: [providerMsgId],
          MJThreadID: thread.ID,
          MJMessageIDs: { [providerMsgId]: msg.ID },
        },
      );
      if (!res.Success || !res.PropagatedToSource) {
        if (res.ErrorMessage) {
          LogError(
            `InboxService.stampMessageCorrelationIfEnabled failed on message '${msg.ID}': ${res.ErrorMessage}`,
          );
        }
        return false;
      }
      // Astra R6-M11: Route correlation metadata write through atomic lock + fresh merge so
      // concurrent automation reservations or triage markers are never overwritten by a stale snapshot!
      await this.persistMessageMetadataJson(
        provider,
        user,
        msg,
        {
          mjCorrelationStamped: true,
          mjCorrelationStampedAt: new Date().toISOString(),
        },
        isSharedNonOwner,
      );
      return true;
    } catch (err) {
      LogError(
        `InboxService.stampMessageCorrelationIfEnabled error on message '${msg.ID}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /**
   * Preview promotion pre-flight findings & click-to-redact output across BOTH subject and body.
   * Fails closed on any unresolved anchor/offset or foreign `MessageID`.
   */
  public async PreviewPromotion(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    messageId: string | undefined,
    redactionSpans: ReadonlyArray<RedactionSpan>,
    subjectRedactionSpans: ReadonlyArray<RedactionSpan> = [],
  ): Promise<{
    Success: boolean;
    RedactedSubject: string;
    RedactedText: string;
    Warnings: ReturnType<typeof RunPromotionPreflight>;
    HasBlockingWarnings: boolean;
    ErrorMessage?: string;
  }> {
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Messages')) {
      return {
        Success: false,
        RedactedSubject: '',
        RedactedText: '',
        Warnings: [],
        HasBlockingWarnings: false,
        ErrorMessage: 'Caller lacks read permission on Inbox Messages.',
      };
    }
    const access = await this.LoadAccessibleThread(provider, user, threadId);
    if (!access) {
      return {
        Success: false,
        RedactedSubject: '',
        RedactedText: '',
        Warnings: [],
        HasBlockingWarnings: false,
        ErrorMessage: 'Thread not found.',
      };
    }
    const { Thread: rawThread, IsSharedGrant } = access;
    const rawMessages = await this.loadThreadMessages(provider, user, rawThread.ID, IsSharedGrant);
    const source = await this.resolvePromotionSourceContent(
      provider,
      user,
      rawThread,
      rawMessages,
      messageId,
      threadId,
      IsSharedGrant,
    );
    if (source.Ok === false) {
      return {
        Success: false,
        RedactedSubject: '',
        RedactedText: '',
        Warnings: [],
        HasBlockingWarnings: false,
        ErrorMessage: source.ErrorMessage,
      };
    }

    try {
      // Raw DB text passed with OffsetsAreNormalized: false so CRLF offsets ALWAYS map accurately (F-4).
      const redactedSubject = ApplyRedactions(source.SourceSubject, subjectRedactionSpans, this.hmacSecret, { OffsetsAreNormalized: false });
      const redactedBody = ApplyRedactions(source.SourceText, redactionSpans, this.hmacSecret, { OffsetsAreNormalized: false });
      const subjectWarnings = RunPromotionPreflight(redactedSubject.RedactedText, rawThread.IsExternalAudience);
      const bodyWarnings = RunPromotionPreflight(redactedBody.RedactedText, rawThread.IsExternalAudience);
      const warnings = mergePreflightWarnings(subjectWarnings, bodyWarnings);
      return {
        Success: true,
        RedactedSubject: redactedSubject.RedactedText,
        RedactedText: redactedBody.RedactedText,
        Warnings: warnings,
        HasBlockingWarnings: warnings.some((w) => w.Severity === 'Blocking'),
      };
    } catch (err) {
      if (err instanceof UnresolvedRedactionError) {
        return {
          Success: false,
          RedactedSubject: '',
          RedactedText: '',
          Warnings: [],
          HasBlockingWarnings: true,
          ErrorMessage: err.message,
        };
      }
      throw err;
    }
  }

  /**
   * Project thread & target message for the caller before deriving `sourceSubject` / `sourceText`
   * for promotion preview or snapshot creation. Fails closed when any source field is FLS-denied
   * instead of falling back to `Snippet` or an empty string.
   */
  private async resolvePromotionSourceContent(
    provider: IMetadataProvider,
    user: UserInfo,
    rawThread: MJInboxThreadEntity,
    rawMessages: ReadonlyArray<MJInboxMessageEntity>,
    messageId: string | undefined,
    threadId: string,
    isSharedGrant: boolean,
  ): Promise<
    | { Ok: true; TargetMessage: MJInboxMessageEntity; SourceSubject: string; SourceText: string }
    | { Ok: false; ErrorMessage: string }
  > {
    const resolved = resolveAttachableThreadMessage(rawMessages, messageId, threadId);
    if (resolved.Ok === false) {
      return resolved;
    }
    const rawTargetMsg = resolved.Message;

    const deniedThreadFields = this.getDeniedReadFields(provider, user, 'MJ: Inbox Threads');
    const deniedMsgFields = this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages');
    if (deniedThreadFields.has('subject')) {
      return { Ok: false, ErrorMessage: 'Caller lacks read permission on Inbox Thread Subject.' };
    }
    if (deniedMsgFields.has('bodyplaintext')) {
      return { Ok: false, ErrorMessage: 'Caller lacks read permission on Inbox Message BodyPlainText.' };
    }

    const projectedThread = isSharedGrant
      ? await this.projectEntityForCaller(provider, user, 'MJ: Inbox Threads', rawThread)
      : rawThread;
    const projectedTargetMsg = isSharedGrant
      ? await this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', rawTargetMsg)
      : rawTargetMsg;

    return {
      Ok: true,
      TargetMessage: rawTargetMsg,
      SourceSubject: projectedThread.Subject ?? '',
      SourceText: projectedTargetMsg.BodyPlainText ?? '',
    };
  }

  /**
   * Attach a thread/message to an MJ record as either `Private Link` or redacted `Shared Snapshot`.
   * - Requires entity Read permission on `MJ: Inbox Messages` for both modes.
   * - Projects thread/message for the caller and fails closed if any snapshot source field is FLS-denied.
   * - Verifies LIVE caller RLS/FLS access to the target record BEFORE creating the link.
   * - Validates `MessageID` belongs to the thread and points to a real (sent or received) message;
   *   when omitted, selects the latest real message and fails if none exists.
   * - Redacts & preflights BOTH subject and body; `Blocking` warnings are non-bypassable!
   */
  public async AttachToRecord(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string;
      TargetEntityID: string;
      TargetRecordID: string;
      Mode: 'Private Link' | 'Shared Snapshot';
      SinkDriverClass?: string;
      RedactionSpans?: ReadonlyArray<RedactionSpan>;
      SubjectRedactionSpans?: ReadonlyArray<RedactionSpan>;
      AcknowledgeWarnings?: boolean;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Success: boolean;
    LinkID?: string;
    LinkKind?: string;
    SinkRecordID?: string;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Messages')) {
      return { Success: false, ErrorMessage: 'Caller lacks read permission on Inbox Messages.' };
    }
    const gated = await this.loadThreadWithAgentBinding(provider, user, input.ThreadID, input.TrustedAgentID);
    if (gated.Status === 'not_found') {
      return { Success: false, ErrorMessage: 'Thread not found.' };
    }
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    const { Thread: thread, IsSharedGrant } = gated;
    const messages = await this.loadThreadMessages(provider, user, thread.ID, IsSharedGrant);

    // Reject foreign or unsent MessageIDs, and when omitted pick the latest real message (never an unsent draft/cancelled/queued row).
    const resolvedTarget = resolveAttachableThreadMessage(messages, input.MessageID, input.ThreadID);
    if (resolvedTarget.Ok === false) {
      return { Success: false, ErrorMessage: resolvedTarget.ErrorMessage };
    }
    const targetMsg = resolvedTarget.Message;

    // Resolve and FLS-project source content BEFORE creating any link row for Shared Snapshot mode.
    let sourceContent: { SourceSubject: string; SourceText: string } | null = null;
    if (input.Mode === 'Shared Snapshot') {
      const resolvedSource = await this.resolvePromotionSourceContent(
        provider,
        user,
        thread,
        messages,
        targetMsg.ID,
        input.ThreadID,
        IsSharedGrant,
      );
      if (resolvedSource.Ok === false) {
        return { Success: false, ErrorMessage: resolvedSource.ErrorMessage };
      }
      sourceContent = {
        SourceSubject: resolvedSource.SourceSubject,
        SourceText: resolvedSource.SourceText,
      };
    }

    // Enforce LIVE principal RLS/FLS check on the target record before linking.
    const access = await this.ResolveEntityHovercard(provider, user, input.TargetEntityID, input.TargetRecordID);
    if (!access.Allowed) {
      return {
        Success: false,
        ErrorMessage: access.Reason || 'Caller lacks live read access to the target record.',
      };
    }

    const resolver = await this.loadDefaultResolver(provider, user);
    if (!resolver) {
      return { Success: false, ErrorMessage: 'No enabled Inbox Entity Resolver found.' };
    }

    const link = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
    link.ThreadID = thread.ID;
    link.MessageID = targetMsg.ID;
    link.ResolvedForUserID = user.ID;
    link.TargetEntityID = input.TargetEntityID;
    link.TargetRecordID = input.TargetRecordID;
    link.TargetDisplayName = access.ResolvedName
      ? TruncateToEntityFieldMaxLength(
          provider,
          'MJ: Inbox Entity Links',
          'TargetDisplayName',
          access.ResolvedName,
          DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
        )
      : null;
    link.ResolverID = resolver.ID;
    link.LinkKind = input.Mode;
    link.Confidence = 1;
    link.State = 'Confirmed';

    if (input.Mode === 'Shared Snapshot') {
      const sourceSubject = sourceContent?.SourceSubject ?? '';
      const sourceText = sourceContent?.SourceText ?? '';
      let redactedSubject;
      let redactedBody;
      try {
        redactedSubject = ApplyRedactions(sourceSubject, input.SubjectRedactionSpans ?? [], this.hmacSecret, { OffsetsAreNormalized: false });
        redactedBody = ApplyRedactions(sourceText, input.RedactionSpans ?? [], this.hmacSecret, { OffsetsAreNormalized: false });
      } catch (err) {
        return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
      }

      const subjectWarnings = RunPromotionPreflight(redactedSubject.RedactedText, thread.IsExternalAudience);
      const bodyWarnings = RunPromotionPreflight(redactedBody.RedactedText, thread.IsExternalAudience);
      const warnings = mergePreflightWarnings(subjectWarnings, bodyWarnings);

      // Blocking preflight findings (SSN, secrets, payment cards) are strictly NON-bypassable.
      if (warnings.some((w) => w.Severity === 'Blocking')) {
        return {
          Success: false,
          ErrorMessage: 'Blocking pre-flight warnings detected in subject or body. Redact sensitive content before sharing.',
        };
      }
      // Non-blocking warnings require explicit AcknowledgeWarnings = true before publishing a Shared Snapshot (M-3).
      if (warnings.some((w) => w.Severity === 'Warning') && !input.AcknowledgeWarnings) {
        return {
          Success: false,
          ErrorMessage: 'Non-blocking pre-flight warnings detected. Review warnings and set AcknowledgeWarnings = true to proceed.',
        };
      }

      const sinkRow = await this.loadPromotionSink(provider, user, input.SinkDriverClass ?? 'CoreInboxSnapshot');
      if (!sinkRow) {
        return {
          Success: false,
          ErrorMessage: `Active promotion sink '${input.SinkDriverClass ?? 'CoreInboxSnapshot'}' not found.`,
        };
      }
      const sinkDriver = this.PromotionSinkRegistry.ResolveDriver(sinkRow.DriverClass);
      const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, input.TargetEntityID));
      const promotedAt = new Date();

      link.PromotionSinkID = sinkRow.ID;
      link.RedactedSnapshotText = redactedBody.RedactedText;
      link.RedactionsJSON = JSON.stringify({
        Subject: redactedSubject.AppliedRedactions,
        Body: redactedBody.AppliedRedactions,
      });
      link.PreflightWarningsJSON = JSON.stringify(warnings);
      link.PromotedAt = promotedAt;

      const linkSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => link.Save());
      if (!linkSaved) {
        return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to persist entity link.' };
      }

      const sinkRes = await sinkDriver.WriteSnapshot(
        CreatePrincipalContext(user),
        {
          LinkID: link.ID,
          ThreadID: thread.ID,
          MessageID: targetMsg.ID,
          Subject: redactedSubject.RedactedText,
          RedactedText: redactedBody.RedactedText,
          Redactions: redactedBody.AppliedRedactions,
          PreflightWarnings: warnings,
          PromotedAt: promotedAt.toISOString(),
        },
        {
          EntityID: input.TargetEntityID,
          EntityName: entityInfo?.Name ?? input.TargetEntityID,
          RecordID: input.TargetRecordID,
        },
      );

      link.SinkRecordID = sinkRes.SinkRecordID;
      const sinkUpdated = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => link.Save());
      if (!sinkUpdated) {
        return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to update link SinkRecordID.' };
      }
      thread.PromotionState = 'Shared Snapshot';
    } else {
      const privSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => link.Save());
      if (!privSaved) {
        return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to save entity link.' };
      }
      if (thread.PromotionState === 'None') {
        thread.PromotionState = 'Private Link';
      }
    }

    if (thread.OwnerUserID && !UUIDsEqual(thread.OwnerUserID, user.ID)) {
      // Only propagate team-visible Shared Snapshot promotion state onto another user's shared thread.
      if (input.Mode === 'Shared Snapshot') {
        const outcome = await RunInInboxServerWriteScope(undefined, ['MJ: Inbox Threads'], () =>
          StampRecordAsSystem<MJInboxThreadEntity>({
            EntityName: 'MJ: Inbox Threads',
            Key: thread.PrimaryKey,
            Provider: provider,
            Caller: user,
            Apply: (record) => {
              record.PromotionState = 'Shared Snapshot';
            },
          }),
        );
        if (outcome !== 'Stamped') {
          return {
            Success: false,
            LinkID: link.ID,
            ErrorMessage: `Entity link saved, but failed to update shared thread PromotionState ('${outcome}').`,
          };
        }
      }
      return { Success: true, LinkID: link.ID, LinkKind: link.LinkKind, SinkRecordID: link.SinkRecordID ?? undefined };
    }

    if (!(await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Threads'], () => thread.Save()))) {
      return {
        Success: false,
        LinkID: link.ID,
        ErrorMessage: thread.LatestResult?.CompleteMessage ?? 'Entity link saved, but failed to update thread PromotionState.',
      };
    }
    return { Success: true, LinkID: link.ID, LinkKind: link.LinkKind, SinkRecordID: link.SinkRecordID ?? undefined };
  }

  /**
   * Discover and evaluate all registered Axis 5 {@link BaseInboxMessageAction} plugins
   * for the specified thread/message strictly under `user`'s RLS/FLS and `#8324` agent
   * connected-account binding rules.
   */
  public async ListMessageActions(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string | null;
      TrustedAgentID?: string | null;
    },
  ): Promise<{
    Success: boolean;
    ThreadID: string;
    Offers: InboxMessageActionOffer[];
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    const built = await this.buildMessageActionContext(
      provider,
      user,
      input.ThreadID,
      input.MessageID,
      input.TrustedAgentID,
    );
    if (built.Status === 'not_found') {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        Offers: [],
        ErrorMessage: built.ErrorMessage,
      };
    }
    if (built.Status === 'not_bound') {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        Offers: [],
        ErrorCode: built.Denial.ErrorCode,
        ErrorMessage: built.Denial.ErrorMessage,
        BindingDenial: built.Denial,
      };
    }

    const evaluation = await this.MessageActionRegistry.EvaluateAll(built.Context);
    return {
      Success: true,
      ThreadID: built.Context.Thread.ID,
      Offers: evaluation.Offers,
    };
  }

  /**
   * Execute an eligible Axis 5 {@link BaseInboxMessageAction} offer strictly under `user`'s
   * RLS/FLS and `#8324` agent connected-account binding rules, re-evaluating eligibility
   * server-side before invoking `Execute()`.
   */
  public async ExecuteMessageAction(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ActionKey: string;
      OfferID: string;
      ThreadID: string;
      MessageID?: string | null;
      Inputs?: Record<string, unknown>;
      TrustedAgentID?: string | null;
    },
  ): Promise<
    InboxMessageActionResult & {
      ActionKey: string;
      OfferID: string;
      ErrorCode?: string;
      BindingDenial?: InboxAgentBindingDenial;
    }
  > {
    const built = await this.buildMessageActionContext(
      provider,
      user,
      input.ThreadID,
      input.MessageID,
      input.TrustedAgentID,
    );
    if (built.Status === 'not_found') {
      return {
        Success: false,
        ActionKey: input.ActionKey,
        OfferID: input.OfferID,
        ErrorMessage: built.ErrorMessage,
        RefreshConnectedRecords: false,
        CreatedLinks: [],
      };
    }
    if (built.Status === 'not_bound') {
      return {
        Success: false,
        ActionKey: input.ActionKey,
        OfferID: input.OfferID,
        ErrorCode: built.Denial.ErrorCode,
        ErrorMessage: built.Denial.ErrorMessage,
        BindingDenial: built.Denial,
        RefreshConnectedRecords: false,
        CreatedLinks: [],
      };
    }

    const outcome = await this.MessageActionRegistry.ExecuteAction(built.Context, {
      ActionKey: input.ActionKey,
      OfferID: input.OfferID,
      Inputs: input.Inputs,
    });
    return {
      ...outcome,
      ActionKey: input.ActionKey,
      OfferID: input.OfferID,
      RefreshConnectedRecords: Boolean(outcome.RefreshConnectedRecords),
      CreatedLinks: outcome.CreatedLinks ?? [],
    };
  }

  private async buildMessageActionContext(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    messageId?: string | null,
    trustedAgentId?: string | null,
  ): Promise<
    | { Status: 'not_found'; ErrorMessage: string }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'ok'; Context: InboxMessageActionContext }
  > {
    const effectiveAgentId =
      (trustedAgentId?.trim() || null) ??
      AgentExecutionContext.Instance.GetCurrent()?.AgentID ??
      null;
    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, effectiveAgentId);
    if (gated.Status === 'not_found') {
      return { Status: 'not_found', ErrorMessage: 'Thread not found.' };
    }
    if (gated.Status === 'not_bound') {
      return { Status: 'not_bound', Denial: gated.Denial };
    }

    const { Thread: rawThread, IsSharedGrant } = gated;
    const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
    const canReadLinks = this.canReadEntity(provider, user, 'MJ: Inbox Entity Links');
    const rv = RunView.FromMetadataProvider(provider);

    const [rawMessages, linkRes] = await Promise.all([
      canReadMessages
        ? this.loadThreadMessages(provider, user, rawThread.ID, IsSharedGrant)
        : Promise.resolve([] as MJInboxMessageEntity[]),
      canReadLinks
        ? rv.RunView<MJInboxEntityLinkEntity>(
            {
              EntityName: 'MJ: Inbox Entity Links',
              ExtraFilter: `ThreadID = '${EscapeSQLString(rawThread.ID)}'`,
              ResultType: 'entity_object',
            },
            user,
          )
        : Promise.resolve({ Success: true, Results: [] as MJInboxEntityLinkEntity[] }),
    ]);

    const targetMsg = this.selectMessageForAction(rawMessages, messageId);
    if (messageId && messageId.trim() && !targetMsg) {
      return { Status: 'not_found', ErrorMessage: 'Message not found on this thread.' };
    }

    const canReadLinkDisplayName =
      canReadLinks &&
      !this.getDeniedReadFields(provider, user, 'MJ: Inbox Entity Links').has('targetdisplayname');
    const verifiedLinks = await this.verifyAndFilterLinksForCaller(
      provider,
      user,
      linkRes.Success ? linkRes.Results : [],
      canReadLinkDisplayName,
    );

    const safeMessages = IsSharedGrant
      ? await Promise.all(
          rawMessages.map((m) =>
            this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', m),
          ),
        )
      : rawMessages;
    const safeMessage = targetMsg
      ? safeMessages.find((m) => UUIDsEqual(m.ID, targetMsg.ID)) ?? null
      : null;

    const linkedRecords = this.buildActionLinkedRecords(provider, verifiedLinks);
    const { Sender, Participants } = this.extractActionParticipants(safeMessages, safeMessage);

    const safeThread = IsSharedGrant
      ? await this.projectEntityForCaller(provider, user, 'MJ: Inbox Threads', rawThread)
      : rawThread;

    return {
      Status: 'ok',
      Context: {
        Provider: provider,
        ContextUser: user,
        Thread: safeThread,
        Message: safeMessage,
        Sender,
        Participants,
        LinkedRecords: linkedRecords,
        CreateConfirmedLink: (params: InboxCreateConfirmedLinkParams) =>
          this.createConfirmedMessageActionLink(
            provider,
            user,
            rawThread,
            rawMessages,
            targetMsg,
            params,
          ),
      },
    };
  }

  private selectMessageForAction(
    messages: ReadonlyArray<MJInboxMessageEntity>,
    requestedMessageId?: string | null,
  ): MJInboxMessageEntity | null {
    const trimmed = requestedMessageId?.trim() ?? '';
    if (trimmed) {
      return messages.find((m) => UUIDsEqual(m.ID, trimmed)) ?? null;
    }
    const realMessages = messages.filter(
      (m) => !m.IsDraft && m.OutboxState !== 'Cancelled' && m.OutboxState !== 'Failed',
    );
    const latestInbound = [...realMessages].reverse().find((m) => m.Direction === 'Inbound');
    return latestInbound ?? realMessages[realMessages.length - 1] ?? messages[messages.length - 1] ?? null;
  }

  private buildActionLinkedRecords(
    provider: IMetadataProvider,
    verifiedLinks: ReadonlyArray<{
      Link: MJInboxEntityLinkEntity;
      VerifiedDisplayName: string | null;
      Allowed: boolean;
    }>,
  ): InboxMessageActionLinkedRecord[] {
    const entityNameById = new UUIDMap<string>();
    for (const ent of provider.Entities ?? []) {
      entityNameById.Set(ent.ID, ent.Name);
    }
    const out: InboxMessageActionLinkedRecord[] = [];
    for (const { Link: link, VerifiedDisplayName, Allowed } of verifiedLinks) {
      if (!Allowed || link.State === 'Dismissed' || link.State === 'Retracted') {
        continue;
      }
      const entityName = entityNameById.Get(link.TargetEntityID) ?? link.TargetEntity ?? '';
      if (!entityName || !link.TargetRecordID) {
        continue;
      }
      out.push({
        LinkID: link.ID,
        EntityID: link.TargetEntityID,
        EntityName: entityName,
        RecordID: link.TargetRecordID,
        DisplayName: VerifiedDisplayName,
        LinkType: link.LinkKind,
        State: link.State,
      });
    }
    return out;
  }

  private extractActionParticipants(
    messages: ReadonlyArray<MJInboxMessageEntity>,
    targetMsg: MJInboxMessageEntity | null,
  ): {
    Sender: InboxMessageActionParticipant;
    Participants: InboxMessageActionParticipant[];
  } {
    const sender: InboxMessageActionParticipant = {
      Name: targetMsg?.SenderName ?? null,
      Address: targetMsg?.SenderAddress ?? null,
      Role: 'From',
    };
    const participants: InboxMessageActionParticipant[] = [];
    const seen = new Set<string>();
    const addParticipant = (p: InboxMessageActionParticipant): void => {
      const addr = (p.Address ?? '').trim().toLowerCase();
      const name = (p.Name ?? '').trim();
      const key = addr || name.toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      participants.push({
        Name: name || null,
        Address: p.Address?.trim() || null,
        Role: p.Role ?? null,
      });
    };

    if (sender.Address || sender.Name) {
      addParticipant(sender);
    }
    for (const msg of messages) {
      if (msg.SenderAddress || msg.SenderName) {
        addParticipant({ Name: msg.SenderName, Address: msg.SenderAddress, Role: 'From' });
      }
      if (msg.RecipientsJSON && msg.RecipientsJSON.trim()) {
        try {
          const parsed: unknown = JSON.parse(msg.RecipientsJSON);
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (!entry || typeof entry !== 'object') continue;
              const rec = entry as { Name?: unknown; Address?: unknown; Role?: unknown };
              addParticipant({
                Name: typeof rec.Name === 'string' ? rec.Name : null,
                Address: typeof rec.Address === 'string' ? rec.Address : null,
                Role: typeof rec.Role === 'string' ? rec.Role : null,
              });
            }
          }
        } catch {
          // Ignore malformed recipient JSON on individual rows.
        }
      }
    }
    return { Sender: sender, Participants: participants };
  }

  private async createConfirmedMessageActionLink(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    messages: ReadonlyArray<MJInboxMessageEntity>,
    defaultMessage: MJInboxMessageEntity | null,
    params: InboxCreateConfirmedLinkParams,
  ): Promise<InboxCreatedLinkRef> {
    const entityInfo = provider.EntityByName(params.EntityName);
    if (!entityInfo) {
      throw new Error(`Target entity '${params.EntityName}' is not registered in metadata.`);
    }
    const cleanRecordId = params.RecordID.trim();
    if (!cleanRecordId) {
      throw new Error('Target RecordID is required.');
    }

    // Enforce live principal RLS/FLS read check on target record before creating any link.
    const access = await this.ResolveEntityHovercard(provider, user, entityInfo.ID, cleanRecordId);
    if (!access.Allowed) {
      throw new Error(access.Reason || `Caller lacks read access to ${entityInfo.Name} (${cleanRecordId}).`);
    }

    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<MJInboxEntityLinkEntity>(
      {
        EntityName: 'MJ: Inbox Entity Links',
        ExtraFilter:
          `ThreadID = '${EscapeSQLString(thread.ID)}' ` +
          `AND ResolvedForUserID = '${EscapeSQLString(user.ID)}' ` +
          `AND TargetEntityID = '${EscapeSQLString(entityInfo.ID)}' ` +
          `AND TargetRecordID = '${EscapeSQLString(cleanRecordId)}'`,
        ResultType: 'entity_object',
      },
      user,
    );

    if (!existingRes.Success) {
      throw new Error(
        existingRes.ErrorMessage || 'Failed to check existing Inbox Entity Links before creating link.',
      );
    }
    const activeExisting = existingRes.Results.find(
      (l) => l.State !== 'Dismissed' && l.State !== 'Retracted',
    );
    // Use ONLY the live caller-verified name from ResolveEntityHovercard (never fall back to
    // caller-unverified params.DisplayName or stored TargetDisplayName, which may reflect another
    // principal's FLS or stale data).
    const canReadLinkDisplayName =
      !this.getDeniedReadFields(provider, user, 'MJ: Inbox Entity Links').has('targetdisplayname');
    const verifiedName =
      canReadLinkDisplayName && access.ResolvedName && access.ResolvedName.trim()
        ? TruncateToEntityFieldMaxLength(
            provider,
            'MJ: Inbox Entity Links',
            'TargetDisplayName',
            access.ResolvedName.trim(),
            DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
          )
        : null;

    if (activeExisting) {
      if (activeExisting.State !== 'Confirmed') {
        activeExisting.State = 'Confirmed';
        const updated = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () =>
          activeExisting.Save(),
        );
        if (!updated) {
          throw new Error(
            activeExisting.LatestResult?.CompleteMessage ?? 'Failed to confirm existing entity link.',
          );
        }
      }
      return {
        LinkID: activeExisting.ID,
        EntityID: entityInfo.ID,
        EntityName: entityInfo.Name,
        RecordID: cleanRecordId,
        DisplayName: verifiedName,
      };
    }

    const resolver = await this.loadDefaultResolver(provider, user);
    if (!resolver) {
      throw new Error('No enabled Inbox Entity Resolver found.');
    }

    const requestedMsg = params.MessageID
      ? messages.find((m) => UUIDsEqual(m.ID, params.MessageID!)) ?? defaultMessage
      : defaultMessage;

    const link = await provider.GetEntityObject<MJInboxEntityLinkEntity>(
      'MJ: Inbox Entity Links',
      user,
    );
    link.ThreadID = thread.ID;
    link.MessageID = requestedMsg?.ID ?? null;
    link.ResolvedForUserID = user.ID;
    link.TargetEntityID = entityInfo.ID;
    link.TargetRecordID = cleanRecordId;
    link.TargetDisplayName = verifiedName;
    link.ResolverID = resolver.ID;
    link.LinkKind = 'Private Link';
    link.Confidence = 1;
    link.State = 'Confirmed';

    const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () =>
      link.Save(),
    );
    if (!saved) {
      throw new Error(link.LatestResult?.CompleteMessage ?? 'Failed to save confirmed entity link.');
    }

    return {
      LinkID: link.ID,
      EntityID: entityInfo.ID,
      EntityName: entityInfo.Name,
      RecordID: cleanRecordId,
      DisplayName: verifiedName,
    };
  }

  public async SubmitEntityLinkFeedback(
    provider: IMetadataProvider, user: UserInfo, input: InboxSubmitLinkFeedbackInput,
  ): Promise<InboxSimpleActionOutput> {
    if (!['Confirm', 'Dismiss', 'Correct'].includes(input.Feedback)) {
      return { Success: false, ErrorMessage: 'Unsupported feedback.' };
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxEntityLinkEntity>(
      {
        EntityName: 'MJ: Inbox Entity Links',
        ExtraFilter: `ID = '${EscapeSQLString(input.LinkID)}' AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!res.Success || res.Results.length === 0) return { Success: false, ErrorMessage: 'Link not found.' };
    const link = res.Results[0];
    if (!UUIDsEqual(link.ResolvedForUserID, user.ID) || !UUIDsEqual(link.ID, input.LinkID)) {
      return { Success: false, ErrorMessage: 'Link not found.' };
    }
    if (IsSemanticLink(link)) {
      if ((input.Feedback !== 'Confirm' && input.Feedback !== 'Dismiss') ||
          !this.canReadEntity(provider, user, 'MJ: Inbox Messages') ||
          this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages').has('bodyplaintext') ||
          this.getDeniedReadFields(provider, user, 'MJ: Inbox Entity Links').has('textquoteanchorjson') ||
          !(await this.LoadAccessibleThread(provider, user, link.ThreadID))?.Thread) {
        return { Success: false, ErrorMessage: 'Semantic feedback unavailable.' };
      }
      return ApplySemanticFeedback(provider, user, link, input.Feedback, this.hmacSecret);
    }
    if (input.Feedback === 'Confirm') {
      link.State = 'Confirmed';
    } else if (input.Feedback === 'Dismiss') {
      link.State = 'Dismissed';
    } else {
      const targetEntityId = input.CorrectedEntityID ?? link.TargetEntityID;
      const targetRecordId = input.CorrectedRecordID ?? link.TargetRecordID;
      // Enforce live RLS/FLS check before retargeting any link.
      const access = await this.ResolveEntityHovercard(
        provider,
        user,
        targetEntityId,
        targetRecordId,
      );
      if (!access.Allowed) {
        return {
          Success: false,
          ErrorMessage: access.Reason || 'Caller lacks live read access to corrected target record.',
        };
      }
      link.State = 'Corrected';
      link.TargetEntityID = targetEntityId;
      link.TargetRecordID = targetRecordId;
      link.TargetDisplayName = access.ResolvedName
        ? TruncateToEntityFieldMaxLength(
            provider,
            'MJ: Inbox Entity Links',
            'TargetDisplayName',
            access.ResolvedName,
            DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
          )
        : null;
    }
    const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => link.Save());
    return saved ? { Success: true } : { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage };
  }

  /**
   * Resolve a live RLS/FLS-checked hovercard for a target MJ record.
   */
  public async ResolveEntityHovercard(
    provider: IMetadataProvider,
    user: UserInfo,
    targetEntityId: string,
    targetRecordId: string,
    linkId?: string,
  ): Promise<{
    Allowed: boolean;
    EntityName?: string;
    RecordID?: string;
    DisplayName?: string;
    ResolvedName?: string | null;
    Fields?: Record<string, unknown>;
    Reason?: string;
  }> {
    const principal = CreatePrincipalContext(user);
    const name = (provider.EntityByID?.(targetEntityId) ?? provider.Entities?.find(e => UUIDsEqual(e.ID, targetEntityId)))?.Name;
    const specialized = name === 'MJ: Files' || name === 'MJ: Graph Concepts' || name === 'MJ: Artifacts';
    const denied = { Allowed: false, Reason: 'Target unavailable.' };
    try {
      if (linkId !== undefined || specialized) {
        const occurrence = linkId !== undefined
          ? await this.resolveSemanticOccurrence(provider, user, targetEntityId, targetRecordId, linkId)
          : null;
        if (linkId !== undefined && !occurrence) return denied;
        const live = occurrence?.Target ?? await AuthorizeSemanticTarget(provider, principal, targetEntityId, targetRecordId);
        if (!live) return denied;
        const fields: Record<string, unknown> = specialized ? { ...await DocumentPreviewMetadata(provider, user, live) } : {};
        if (occurrence) {
          const mention = occurrence.Mention;
          if (live.TargetKind === 'ExternalStorageFile' && typeof fields.Provider === 'string') {
            mention.TargetTypeLabel = fields.Provider;
          }
          fields.Mention = { ...mention, LinkID: linkId };
        }
        return { Allowed: true, RecordID: targetRecordId, EntityName: live.EntityName,
          DisplayName: live.Title, ResolvedName: live.Title, Fields: fields };
      }
      const res = await new DeterministicT0Resolver().VerifyLiveRecordAccess(provider, principal, targetEntityId, targetRecordId);
      return { ...res, RecordID: targetRecordId };
    } catch {
      return denied;
    }
  }

  private async resolveSemanticOccurrence(
    provider: IMetadataProvider, user: UserInfo, entityId: string, recordId: string, linkId: string,
  ) {
    if (!linkId.trim() || !IsSemanticPrincipal(CreatePrincipalContext(user)) ||
        !this.canReadEntity(provider, user, 'MJ: Inbox Entity Links') ||
        !this.canReadEntity(provider, user, 'MJ: Inbox Messages') ||
        this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages').has('bodyplaintext')) return null;
    const denied = this.getDeniedReadFields(provider, user, 'MJ: Inbox Entity Links');
    if (['targetentityid', 'targetrecordid', 'resolverid', 'state', 'messageid', 'confidence', 'textquoteanchorjson']
      .some(field => denied.has(field))) return null;
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<MJInboxEntityLinkEntity>({
      EntityName: 'MJ: Inbox Entity Links', ResultType: 'entity_object', MaxRows: 1, BypassCache: true,
      ExtraFilter: `ID = '${EscapeSQLString(linkId)}' AND ResolvedForUserID = '${EscapeSQLString(user.ID)}'`,
    }, user);
    const row = result.Success && result.Results[0];
    if (!row || !UUIDsEqual(row.ID, linkId) || !row.MessageID || !IsSemanticLink(row) ||
        !UUIDsEqual(row.ResolvedForUserID, user.ID) || !UUIDsEqual(row.TargetEntityID, entityId) ||
        !(IsValidUUID(recordId) ? UUIDsEqual(row.TargetRecordID, recordId) : row.TargetRecordID === recordId) ||
        !(await this.LoadAccessibleThread(provider, user, row.ThreadID, true))?.Thread) return null;
    const message = await rv.RunView<Pick<MJInboxMessageEntity, 'BodyPlainText'>>({
      EntityName: 'MJ: Inbox Messages', ResultType: 'simple', Fields: ['BodyPlainText'], MaxRows: 1, BypassCache: true,
      ExtraFilter: `ID = '${EscapeSQLString(row.MessageID)}' AND ThreadID = '${EscapeSQLString(row.ThreadID)}' AND IsDraft = 0`,
    }, user);
    const body = message.Success && message.Results[0]?.BodyPlainText;
    return body ? this.verifySingleSemanticOccurrence(provider, user, row, NormalizeCanonicalText(body)) : null;
  }

  private async verifySingleSemanticOccurrence(
    provider: IMetadataProvider, user: UserInfo, link: MJInboxEntityLinkEntity, body?: string | null,
  ) {
    const anchor = ParseInboxTextQuoteAnchor(link.TextQuoteAnchorJSON);
    if (!body || link.LinkKind !== 'Inline T0' || (link.State !== 'Active' && link.State !== 'Confirmed') ||
        !anchor?.SemanticSpan || !VerifyTextQuoteAnchor(anchor, body, this.hmacSecret)) return null;
    try {
      const principal = CreatePrincipalContext(user);
      const target = await AuthorizeSemanticTarget(provider, principal, link.TargetEntityID, link.TargetRecordID, anchor.SemanticSpan.TargetKind);
      if (!target || await IsSemanticTargetRejected(provider, principal, link.TargetEntityID, link.TargetRecordID, link.ThreadID)) return null;
      return { Allowed: true, ResolvedName: target.Title, Target: target,
        Mention: SemanticPresentation(anchor.SemanticSpan, target, link.State) };
    } catch {
      return null;
    }
  }

  /**
   * Return UI slot contributions from enabled `MJ: Inbox Agent Extensions`.
   * Returns `{}` immediately with 0 calls when 0 extensions are enabled.
   */
  public async GetAgentSlotContributions(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId?: string,
    slotName?: InboxUISlotName,
  ): Promise<{ Contributions: Partial<Record<InboxUISlotName, unknown[]>>; EnabledExtensionCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const extRes = await rv.RunView<MJInboxAgentExtensionEntity>(
      { EntityName: 'MJ: Inbox Agent Extensions', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
      user,
    );
    if (!extRes.Success || extRes.Results.length === 0) {
      return { Contributions: {}, EnabledExtensionCount: 0 };
    }
    const threadAccess = threadId ? await this.LoadAccessibleThread(provider, user, threadId) : null;
    const thread = threadAccess?.Thread ?? null;
    const contributions = await this.AgentExtensionRegistry.CollectSlotContributions(
      CreatePrincipalContext(user),
      extRes.Results.map((e) => ({ DriverClass: e.DriverClass, IsEnabled: e.IsEnabled, Priority: e.Priority })),
      { ThreadID: thread?.ID ?? null, Subject: thread?.Subject ?? null, IsExternalAudience: thread?.IsExternalAudience ?? false },
      slotName,
    );
    return { Contributions: contributions, EnabledExtensionCount: extRes.Results.length };
  }

  /**
   * Save a rule, authorizing edits against the LOADED row's scope & owner (never trusting
   * the caller's requested scope when updating an existing row).
   */
  public async SaveRule(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      RuleID?: string;
      Name: string;
      Description?: string;
      Scope?: MJInboxRuleEntity['Scope'];
      Priority?: number;
      ConditionsJSON: string;
      ActionsJSON: string;
      IsActive?: boolean;
    },
  ): Promise<{ Success: boolean; RuleID?: string; ErrorMessage?: string }> {
    // Opus R15-M15 + R16-L2: Validate rule JSON schema & value types on creates and active updates;
    // allow pausing (`IsActive === false`) an existing malformed rule when its JSON is unchanged.
    const isDeactivatingExisting = Boolean(input.RuleID && input.IsActive === false);
    if (!isDeactivatingExisting) {
      const jsonValidation = ValidateInboxRuleJson(input.ConditionsJSON, input.ActionsJSON);
      if (!jsonValidation.Valid) {
        return { Success: false, ErrorMessage: jsonValidation.ErrorMessage ?? 'Invalid rule JSON.' };
      }
    }
    const admin = isInboxAdmin(user);
    const rv = RunView.FromMetadataProvider(provider);
    let rule: MJInboxRuleEntity;
    let targetScope: MJInboxRuleEntity['Scope'];

    if (input.RuleID) {
      let existing = await rv.RunView<MJInboxRuleEntity>(
        { EntityName: 'MJ: Inbox Rules', ExtraFilter: `ID = '${EscapeSQLString(input.RuleID)}'`, MaxRows: 1, ResultType: 'entity_object' },
        user,
      );
      let loadedAsSystem = false;
      if ((!existing.Success || existing.Results.length === 0) && admin) {
        const systemUser = await this.resolveSystemUser(provider, user);
        existing = await rv.RunView<MJInboxRuleEntity>(
          { EntityName: 'MJ: Inbox Rules', ExtraFilter: `ID = '${EscapeSQLString(input.RuleID)}'`, MaxRows: 1, ResultType: 'entity_object' },
          systemUser,
        );
        loadedAsSystem = true;
      }
      if (!existing.Success || existing.Results.length === 0) {
        return { Success: false, ErrorMessage: 'Rule not found.' };
      }
      rule = existing.Results[0];
      const isOrgRow = rule.Scope !== 'User';
      targetScope = input.Scope ?? rule.Scope;
      if ((isOrgRow || targetScope !== 'User') && !admin) {
        return { Success: false, ErrorMessage: 'Only organization administrators may manage org-scoped rules.' };
      }
      if (!isOrgRow && rule.OwnerUserID && !UUIDsEqual(rule.OwnerUserID, user.ID) && !admin) {
        return { Success: false, ErrorMessage: 'Cannot edit another user’s personal rule.' };
      }
      if (
        isDeactivatingExisting &&
        (input.ConditionsJSON !== rule.ConditionsJSON || input.ActionsJSON !== rule.ActionsJSON)
      ) {
        const jsonValidation = ValidateInboxRuleJson(input.ConditionsJSON, input.ActionsJSON);
        if (!jsonValidation.Valid) {
          return { Success: false, ErrorMessage: jsonValidation.ErrorMessage ?? 'Invalid rule JSON.' };
        }
      }
      // Upper-tier rule writes are blocked by UI RLS for Owners holding UI + Developer;
      // reload under the system user strictly after passing the admin authorization check above.
      if ((isOrgRow || targetScope !== 'User') && !loadedAsSystem) {
        const systemUser = await this.resolveSystemUser(provider, user);
        const sysRes = await rv.RunView<MJInboxRuleEntity>(
          { EntityName: 'MJ: Inbox Rules', ExtraFilter: `ID = '${EscapeSQLString(input.RuleID)}'`, MaxRows: 1, ResultType: 'entity_object' },
          systemUser,
        );
        if (!sysRes.Success || sysRes.Results.length === 0) {
          return { Success: false, ErrorMessage: 'Rule not found.' };
        }
        rule = sysRes.Results[0];
      }
      rule.OwnerUserID = targetScope === 'User' ? (rule.OwnerUserID ?? user.ID) : null;
    } else {
      targetScope = input.Scope ?? 'User';
      if (targetScope !== 'User' && !admin) {
        return { Success: false, ErrorMessage: 'Only organization administrators may manage org-scoped rules.' };
      }
      const saveActor = targetScope !== 'User' ? await this.resolveSystemUser(provider, user) : user;
      rule = await provider.GetEntityObject<MJInboxRuleEntity>('MJ: Inbox Rules', saveActor);
      rule.OwnerUserID = targetScope === 'User' ? user.ID : null;
    }

    rule.Name = input.Name;
    rule.Description = input.Description ?? null;
    rule.Scope = targetScope;
    rule.Priority = input.Priority ?? DEFAULT_RULE_PRIORITY;
    rule.ConditionsJSON = input.ConditionsJSON;
    rule.ActionsJSON = input.ActionsJSON;
    rule.IsActive = input.IsActive ?? true;
    const saved = await rule.Save();
    return saved
      ? { Success: true, RuleID: rule.ID }
      : { Success: false, ErrorMessage: rule.LatestResult?.CompleteMessage ?? 'Failed to save rule.' };
  }

  /**
   * Save a governance policy row, authorizing updates against the LOADED row's `ScopeLevel`
   * and `UserID` so non-admins can never modify Organization / Department / Role policies
   * or escalate scope.
   */
  public async SaveGovernancePolicy(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      PolicyID?: string;
      Name: string;
      Description?: string;
      ScopeLevel?: MJInboxGovernancePolicyEntity['ScopeLevel'];
      RoleID?: string;
      DepartmentKey?: string;
      Priority?: number;
      AllowExternalAutoSend?: boolean;
      AllowInternalAutoSend?: boolean;
      AllowAgentDrafting?: boolean;
      RequireApprovalForExternal?: boolean;
      MaxAutoSendsPerHour?: number;
      UndoWindowSeconds?: number;
      ReadDwellMs?: number;
      BusyChatCollapseThreshold?: number;
      BodyRetentionDays?: number;
      AllowedChannelTypeIDsJSON?: string;
      EnableAITriage?: boolean;
      DefaultTriagePromptID?: string | null;
      DefaultDraftPromptID?: string | null;
      DefaultEntityLinkPromptID?: string | null;
      ConfigJSON?: string;
      IsActive?: boolean;
    },
  ): Promise<{ Success: boolean; PolicyID?: string; Resolved?: ResolvedInboxPolicyResult; ErrorMessage?: string }> {
    const admin = isInboxAdmin(user);
    let policy: MJInboxGovernancePolicyEntity;

    if (input.PolicyID) {
      const rv = RunView.FromMetadataProvider(provider);
      let res = await rv.RunView<MJInboxGovernancePolicyEntity>(
        { EntityName: 'MJ: Inbox Governance Policies', ExtraFilter: `ID = '${EscapeSQLString(input.PolicyID)}'`, MaxRows: 1, ResultType: 'entity_object' },
        user,
      );
      let loadedAsSystem = false;
      // Allow an Owner to load Role policies for roles they do not personally hold.
      if ((!res.Success || res.Results.length === 0) && admin) {
        const systemUser = await this.resolveSystemUser(provider, user);
        res = await rv.RunView<MJInboxGovernancePolicyEntity>(
          { EntityName: 'MJ: Inbox Governance Policies', ExtraFilter: `ID = '${EscapeSQLString(input.PolicyID)}'`, MaxRows: 1, ResultType: 'entity_object' },
          systemUser,
        );
        loadedAsSystem = true;
      }
      if (!res.Success || res.Results.length === 0) {
        return { Success: false, ErrorMessage: 'Governance policy not found.' };
      }
      policy = res.Results[0];
      const isUpperTierRow = policy.ScopeLevel !== 'User';
      const requestedScope = input.ScopeLevel ?? policy.ScopeLevel;
      if ((isUpperTierRow || requestedScope !== 'User') && !admin) {
        return {
          Success: false,
          ErrorMessage: 'Only organization administrators may edit Organization, Department, or Role policies.',
        };
      }
      if (!isUpperTierRow && policy.UserID && !UUIDsEqual(policy.UserID, user.ID) && !admin) {
        return { Success: false, ErrorMessage: 'Cannot edit another user’s personal governance policy.' };
      }
      // Upper-tier policy writes are blocked by UI RLS for Owners holding UI + Developer;
      // reload under the system user strictly after passing the admin authorization check above.
      if ((isUpperTierRow || requestedScope !== 'User') && !loadedAsSystem) {
        const systemUser = await this.resolveSystemUser(provider, user);
        const sysRes = await rv.RunView<MJInboxGovernancePolicyEntity>(
          { EntityName: 'MJ: Inbox Governance Policies', ExtraFilter: `ID = '${EscapeSQLString(input.PolicyID)}'`, MaxRows: 1, ResultType: 'entity_object' },
          systemUser,
        );
        if (!sysRes.Success || sysRes.Results.length === 0) {
          return { Success: false, ErrorMessage: 'Governance policy not found.' };
        }
        policy = sysRes.Results[0];
      }
    } else {
      const requestedScope = input.ScopeLevel ?? 'User';
      if (requestedScope !== 'User' && !admin) {
        return {
          Success: false,
          ErrorMessage: 'Only organization administrators may create Organization, Department, or Role policies.',
        };
      }
      if (requestedScope === 'User' && !hasGovernancePolicyChanges(input)) {
        const existingUserPolicy = await this.findExistingActiveUserGovernancePolicy(provider, user);
        const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user);
        return {
          Success: true,
          PolicyID: existingUserPolicy?.ID,
          Resolved: resolved,
        };
      }
      const saveActor = requestedScope !== 'User' ? await this.resolveSystemUser(provider, user) : user;
      policy = await this.loadOrCreateNewGovernancePolicy(
        provider,
        user,
        saveActor,
        requestedScope,
        input.RoleID,
        input.DepartmentKey,
      );
    }

    const existingExplicitOverrides =
      policy.ScopeLevel === 'User'
        ? ExtractExplicitUserGovernanceOverrides(policy.ConfigJSON)
        : new Set<ExplicitUserGovernanceField>();

    policy.Name = input.Name;
    if (input.Description !== undefined) policy.Description = input.Description;
    if (input.Priority !== undefined) policy.Priority = input.Priority;
    if (input.AllowExternalAutoSend !== undefined) policy.AllowExternalAutoSend = input.AllowExternalAutoSend;
    if (input.AllowInternalAutoSend !== undefined) policy.AllowInternalAutoSend = input.AllowInternalAutoSend;
    if (input.AllowAgentDrafting !== undefined) policy.AllowAgentDrafting = input.AllowAgentDrafting;
    if (input.RequireApprovalForExternal !== undefined) policy.RequireApprovalForExternal = input.RequireApprovalForExternal;
    if (input.MaxAutoSendsPerHour !== undefined) policy.MaxAutoSendsPerHour = input.MaxAutoSendsPerHour;
    if (input.UndoWindowSeconds !== undefined) policy.UndoWindowSeconds = input.UndoWindowSeconds;
    if (input.ReadDwellMs !== undefined) policy.ReadDwellMs = input.ReadDwellMs;
    if (input.BusyChatCollapseThreshold !== undefined) policy.BusyChatCollapseThreshold = input.BusyChatCollapseThreshold;
    if (input.BodyRetentionDays !== undefined) policy.BodyRetentionDays = input.BodyRetentionDays;
    if (input.AllowedChannelTypeIDsJSON !== undefined) policy.AllowedChannelTypeIDsJSON = input.AllowedChannelTypeIDsJSON;
    if (input.EnableAITriage !== undefined) policy.EnableAITriage = input.EnableAITriage;
    if (input.DefaultTriagePromptID !== undefined) policy.DefaultTriagePromptID = input.DefaultTriagePromptID || null;
    if (input.DefaultDraftPromptID !== undefined) policy.DefaultDraftPromptID = input.DefaultDraftPromptID || null;
    if (input.DefaultEntityLinkPromptID !== undefined) policy.DefaultEntityLinkPromptID = input.DefaultEntityLinkPromptID || null;
    if (input.ConfigJSON !== undefined) {
      if (input.ConfigJSON && input.ConfigJSON.trim()) {
        let parsedCfg: unknown;
        try {
          parsedCfg = JSON.parse(input.ConfigJSON);
        } catch {
          return { Success: false, ErrorMessage: 'ConfigJSON must be a valid JSON object.' };
        }
        if (!parsedCfg || typeof parsedCfg !== 'object' || Array.isArray(parsedCfg)) {
          return { Success: false, ErrorMessage: 'ConfigJSON must be a JSON object.' };
        }
        const cfgObj = parsedCfg as Record<string, unknown>;
        if ('InternalDomains' in cfgObj && cfgObj['InternalDomains'] !== undefined) {
          if (!Array.isArray(cfgObj['InternalDomains'])) {
            return { Success: false, ErrorMessage: 'ConfigJSON.InternalDomains must be an array of domain strings.' };
          }
          const rawDomains = cfgObj['InternalDomains'];
          if (rawDomains.some((d) => typeof d !== 'string')) {
            return { Success: false, ErrorMessage: 'ConfigJSON.InternalDomains must contain only strings.' };
          }
          const validated = NormalizeAndValidateInternalDomains(rawDomains as string[]);
          if (validated.Rejected.length > 0) {
            const detail = validated.Rejected.map((r) => `'${r.Raw}': ${r.Reason}`).join('; ');
            return {
              Success: false,
              ErrorMessage: `Invalid ConfigJSON.InternalDomains entry: ${detail}`,
            };
          }
          policy.ConfigJSON = JSON.stringify({ ...cfgObj, InternalDomains: validated.Valid });
        } else {
          policy.ConfigJSON = input.ConfigJSON;
        }
      } else {
        policy.ConfigJSON = input.ConfigJSON;
      }
    }
    if (input.IsActive !== undefined) policy.IsActive = input.IsActive;

    if (policy.ScopeLevel === 'User') {
      const submittedExplicitFields: ExplicitUserGovernanceField[] = [];
      if (input.ReadDwellMs !== undefined) submittedExplicitFields.push('ReadDwellMs');
      if (input.BusyChatCollapseThreshold !== undefined) submittedExplicitFields.push('BusyChatCollapseThreshold');

      const configDefinesExplicitOverrides =
        input.ConfigJSON !== undefined && HasExplicitUserGovernanceOverridesKey(input.ConfigJSON);

      if (
        submittedExplicitFields.length > 0 ||
        (input.ConfigJSON !== undefined && !configDefinesExplicitOverrides && existingExplicitOverrides.size > 0)
      ) {
        const fieldsToMerge: ExplicitUserGovernanceField[] = configDefinesExplicitOverrides
          ? submittedExplicitFields
          : [...existingExplicitOverrides, ...submittedExplicitFields];
        policy.ConfigJSON = MergeExplicitUserGovernanceOverrides(policy.ConfigJSON, fieldsToMerge);
      }
    }

    if (!(await policy.Save())) {
      return { Success: false, ErrorMessage: policy.LatestResult?.CompleteMessage ?? 'Failed to save governance policy.' };
    }
    // Always resolve using server-derived department (never client-supplied DepartmentKey).
    const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    return { Success: true, PolicyID: policy.ID, Resolved: resolved };
  }

  /**
   * Look up the calling user's existing active `ScopeLevel = 'User'` governance policy row, if any.
   */
  private async findExistingActiveUserGovernancePolicy(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<MJInboxGovernancePolicyEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<MJInboxGovernancePolicyEntity>(
      {
        EntityName: 'MJ: Inbox Governance Policies',
        ExtraFilter: `ScopeLevel = 'User' AND UserID = '${EscapeSQLString(user.ID)}' AND IsActive = 1`,
        OrderBy: 'Priority ASC',
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (existing.Success && existing.Results.length > 0) {
      const matchedUserPolicy = existing.Results.find(
        (row) => row.ScopeLevel === 'User' && UUIDsEqual(row.UserID, user.ID),
      );
      if (matchedUserPolicy) {
        return matchedUserPolicy;
      }
    }
    return null;
  }

  /**
   * Load an existing active User policy row (preventing duplicate active rows per user) or
   * initialize a new policy row. New `ScopeLevel = 'User'` rows are seeded with monotonic-identity
   * defaults and unmarked UX preference defaults (never snapshotting `currentEffective`) so saving
   * a single-field user edit never tightens or freezes upper-tier settings.
   */
  private async loadOrCreateNewGovernancePolicy(
    provider: IMetadataProvider,
    user: UserInfo,
    saveActor: UserInfo,
    scopeLevel: MJInboxGovernancePolicyEntity['ScopeLevel'],
    roleID?: string,
    departmentKey?: string,
  ): Promise<MJInboxGovernancePolicyEntity> {
    if (scopeLevel === 'User') {
      const existingUserPolicy = await this.findExistingActiveUserGovernancePolicy(provider, user);
      if (existingUserPolicy) {
        return existingUserPolicy;
      }
    }

    const policy = await provider.GetEntityObject<MJInboxGovernancePolicyEntity>('MJ: Inbox Governance Policies', saveActor);
    policy.ScopeLevel = scopeLevel;
    policy.UserID = scopeLevel === 'User' ? user.ID : null;
    policy.RoleID = scopeLevel === 'Role' ? (roleID ?? null) : null;
    policy.DepartmentKey = scopeLevel === 'Department' ? (departmentKey ?? null) : null;

    if (scopeLevel === 'User') {
      policy.AllowExternalAutoSend = true;
      policy.AllowInternalAutoSend = true;
      policy.AllowAgentDrafting = true;
      policy.RequireApprovalForExternal = false;
      policy.MaxAutoSendsPerHour = UNBOUNDED_USER_POLICY_CEILING;
      policy.UndoWindowSeconds = 0;
      policy.ReadDwellMs = DEFAULT_INBOX_READ_DWELL_MS;
      policy.BusyChatCollapseThreshold = DEFAULT_INBOX_BUSY_CHAT_THRESHOLD;
      policy.BodyRetentionDays = UNBOUNDED_USER_POLICY_CEILING;
      policy.EnableAITriage = true;
      policy.DefaultTriagePromptID = null;
      policy.DefaultDraftPromptID = null;
      policy.DefaultEntityLinkPromptID = null;
      policy.IsActive = true;
    }

    return policy;
  }

  /**
   * Look up a category by name (org-only when `orgOnly` is true, else org or user-owned).
   */
  public async FindCategoryByName(
    provider: IMetadataProvider,
    user: UserInfo,
    name: string,
    orgOnly: boolean = false,
  ): Promise<MJInboxCategoryEntity | null> {
    const ownerClause = orgOnly
      ? 'OwnerUserID IS NULL'
      : `(OwnerUserID IS NULL OR OwnerUserID = '${EscapeSQLString(user.ID)}')`;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxCategoryEntity>(
      {
        EntityName: 'MJ: Inbox Categories',
        ExtraFilter: `Name = '${EscapeSQLString(name)}' AND ${ownerClause}`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  /**
   * Wake all `Snoozed` threads whose `SnoozedUntil` timestamp has elapsed (`<= now`)
   * back to `Status = 'Open'` and `SnoozedUntil = null`.
   *
   * Called unconditionally by {@link InboxOutboxDispatcher.RunOnce} using its own
   * discovery query so snooze expiry does not depend on pending outbox or approval rows.
   */
  public async WakeExpiredSnoozedThreads(
    provider: IMetadataProvider,
    discoveryUser: UserInfo,
    now: Date = new Date(),
  ): Promise<{ WokeCount: number; Errors: string[] }> {
    const cutoffIso = now.toISOString();
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `DeletionState = 'Active' AND Status = 'Snoozed' AND SnoozedUntil IS NOT NULL AND SnoozedUntil <= '${cutoffIso}'`,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      discoveryUser,
    );
    if (!res.Success) {
      const errorMessage = res.ErrorMessage?.trim() || 'Failed to discover expired snoozed Inbox threads.';
      LogError(`InboxService.WakeExpiredSnoozedThreads failed: ${errorMessage}`);
      return { WokeCount: 0, Errors: [errorMessage] };
    }

    let wokeCount = 0;
    const errors: string[] = [];
    const nowMs = now.getTime();
    for (const thread of res.Results) {
      if (!isExpiredSnoozedThread(thread, nowMs)) {
        continue;
      }
      thread.Status = 'Open';
      thread.SnoozedUntil = null;
      if (await RunInInboxServerWriteScope(discoveryUser.ID, ['MJ: Inbox Threads'], () => thread.Save())) {
        wokeCount++;
      } else {
        const msg = thread.LatestResult?.CompleteMessage ?? 'unknown error';
        LogError(`InboxService.WakeExpiredSnoozedThreads failed on thread '${thread.ID}': ${msg}`);
        errors.push(`Failed to wake snoozed thread '${thread.ID}': ${msg}`);
      }
    }
    return { WokeCount: wokeCount, Errors: errors };
  }

  /**
   * Apply state or triage updates to an accessible thread (owned OR granted `Org Shared`).
   * Validates entity Update permission, field-level update permissions
   * (`EntityInfo.GetDeniedUpdateFields` when `FieldLevelSecurityApplies`), and grant membership
   * via {@link LoadAccessibleThread}. Shared non-owner edits run through the dedicated
   * {@link writeGrantAuthorizedSharedThreadUpdate} path — never {@link StampRecordAsSystem},
   * which is reserved strictly for server-produced bookkeeping.
   */
  public async UpdateAccessibleThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    patch: {
      IsRead?: boolean;
      UnreadCount?: number;
      Status?: MJInboxThreadEntity['Status'];
      IsArchived?: boolean;
      IsStarred?: boolean;
      SnoozedUntil?: Date | null;
      TriageCategoryID?: string | null;
      TriagePriority?: MJInboxThreadEntity['TriagePriority'];
      TriageSummary?: string | null;
    },
    trustedAgentId?: string | null,
  ): Promise<{
    Success: boolean;
    ErrorCode?: string;
    ErrorMessage?: string;
    BindingDenial?: InboxAgentBindingDenial;
  }> {
    if (!this.canUpdateEntity(provider, user, 'MJ: Inbox Threads')) {
      return { Success: false, ErrorMessage: 'Caller lacks update permission on Inbox Threads.' };
    }
    const deniedUpdateFields = this.getDeniedUpdateFields(provider, user, 'MJ: Inbox Threads');
    const patchedFields: string[] = [];
    if (patch.IsRead !== undefined) patchedFields.push('IsRead');
    if (patch.UnreadCount !== undefined || patch.IsRead !== undefined) patchedFields.push('UnreadCount');
    if (patch.Status !== undefined) patchedFields.push('Status');
    if (patch.IsArchived !== undefined) patchedFields.push('IsArchived');
    if (patch.IsStarred !== undefined) patchedFields.push('IsStarred');
    if (patch.SnoozedUntil !== undefined) patchedFields.push('SnoozedUntil');
    if (patch.TriageCategoryID !== undefined) patchedFields.push('TriageCategoryID');
    if (patch.TriagePriority !== undefined) patchedFields.push('TriagePriority');
    if (patch.TriageSummary !== undefined) patchedFields.push('TriageSummary');
    for (const fieldName of patchedFields) {
      if (deniedUpdateFields.has(fieldName.toLowerCase())) {
        return {
          Success: false,
          ErrorMessage: `Caller lacks update permission on field '${fieldName}' of MJ: Inbox Threads.`,
        };
      }
    }

    let normalizedSnoozedUntil = patch.SnoozedUntil;
    if (patch.Status === 'Snoozed') {
      const snoozeValidation = ParseAndValidateSnoozeUntil(patch.SnoozedUntil);
      if (!snoozeValidation.Success || !snoozeValidation.Date) {
        return { Success: false, ErrorMessage: snoozeValidation.ErrorMessage ?? 'Invalid SnoozedUntil timestamp.' };
      }
      normalizedSnoozedUntil = snoozeValidation.Date;
    }

    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, trustedAgentId);
    if (gated.Status === 'not_found') {
      return { Success: false, ErrorMessage: 'Thread not found.' };
    }
    if (gated.Status === 'not_bound') {
      return {
        Success: false,
        ErrorCode: gated.Denial.ErrorCode,
        ErrorMessage: gated.Denial.ErrorMessage,
        BindingDenial: gated.Denial,
      };
    }
    const { Thread: thread, IsSharedGrant } = gated;
    const applyPatch = (record: MJInboxThreadEntity): void => {
      if (patch.IsRead !== undefined) record.IsRead = patch.IsRead;
      if (patch.UnreadCount !== undefined) {
        record.UnreadCount = patch.UnreadCount;
      } else if (patch.IsRead === true) {
        record.UnreadCount = 0;
      } else if (patch.IsRead === false) {
        record.UnreadCount = Math.max(1, record.UnreadCount);
      }
      if (patch.Status !== undefined) record.Status = patch.Status;
      if (patch.IsArchived !== undefined) record.IsArchived = patch.IsArchived;
      if (patch.IsStarred !== undefined) record.IsStarred = patch.IsStarred;
      if (normalizedSnoozedUntil !== undefined) record.SnoozedUntil = normalizedSnoozedUntil;
      if (patch.TriageCategoryID !== undefined) record.TriageCategoryID = patch.TriageCategoryID;
      if (patch.TriagePriority !== undefined) record.TriagePriority = patch.TriagePriority;
      if (patch.TriageSummary !== undefined) record.TriageSummary = patch.TriageSummary;
    };

    const isNonOwner = isSharedNonOwnerThread(thread, user.ID, IsSharedGrant);
    const localReadPushToken = patch.IsRead !== undefined ? BeginLocalReadStatePush(thread.ID) : null;
    try {
      let writeOutcome: { Success: boolean; ErrorMessage?: string };
      if (isNonOwner || IsSharedGrant) {
        writeOutcome = await this.writeGrantAuthorizedSharedThreadUpdate(provider, user, thread, IsSharedGrant, applyPatch);
      } else {
        applyPatch(thread);
        writeOutcome = (await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Threads'], () => thread.Save()))
          ? { Success: true }
          : { Success: false, ErrorMessage: thread.LatestResult?.CompleteMessage ?? 'Failed to update thread.' };
      }

      if (writeOutcome.Success) {
        if (patch.IsRead !== undefined) {
          await this.syncThreadMessagesReadState(
            provider,
            user,
            thread.ID,
            IsSharedGrant,
            patch.IsRead,
            thread.ProviderThreadID,
          );
        }
        await this.propagateThreadActionToChannel(provider, user, thread, IsSharedGrant, {
          IsRead: patch.IsRead,
          Status: patch.Status,
          IsArchived: patch.IsArchived,
          IsStarred: patch.IsStarred,
          SnoozedUntil: normalizedSnoozedUntil,
        });
      }
      return writeOutcome;
    } finally {
      if (localReadPushToken !== null) {
        EndLocalReadStatePush(thread.ID, localReadPushToken);
      }
    }
  }

  /**
   * Keep `MJ: Inbox Messages.IsRead` aligned with local thread-level `MarkRead` / `MarkUnread`
   * actions so subsequent sync read-state recalculations never resurrect stale unread counts.
   */
  private async syncThreadMessagesReadState(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    isSharedGrant: boolean,
    isRead: boolean,
    providerThreadId?: string | null,
  ): Promise<void> {
    try {
      const writeUser = isSharedGrant
        ? await WellKnownUserSource.Instance.GetSystemUserOr(provider, user)
        : user;
      const rv = RunView.FromMetadataProvider(provider);
      const msgsRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        writeUser,
      );
      if (!msgsRes.Success || msgsRes.Results.length === 0) {
        return;
      }
      const eligible = msgsRes.Results.filter(
        (m) => !m.IsDraft && m.OutboxState !== 'Cancelled' && m.OutboxState !== 'Failed',
      );
      if (eligible.length === 0) {
        return;
      }
      const isTeamsThread =
        (providerThreadId ?? '').trim().startsWith('teams-') ||
        eligible.some(
          (m) =>
            m.SourceChannelKind === 'Teams' ||
            (m.ProviderMessageID ?? '').trim().startsWith('teams-'),
        );

      if (isRead) {
        for (const msg of eligible) {
          const hadOverride = Boolean(ExtractTeamsUnreadOverrideFromMetadata(msg.MetadataJSON));
          if (msg.IsRead && !hadOverride) continue;
          if (!hadOverride) {
            msg.IsRead = true;
            const saved = await RunInInboxServerWriteScope(
              writeUser.ID,
              ['MJ: Inbox Messages'],
              () => msg.Save(),
            );
            if (!saved) {
              LogError(
                `InboxService.syncThreadMessagesReadState failed to mark message '${msg.ID}' read: ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
              );
            }
            continue;
          }
          await withMessageMetadataLock(provider, msg.ID, () =>
            runInOptionalMessageMetadataTx(provider, async () => {
              const freshRes = await rv.RunView<MJInboxMessageEntity>(
                {
                  EntityName: 'MJ: Inbox Messages',
                  ExtraFilter: `ID = '${EscapeSQLString(msg.ID)}'`,
                  MaxRows: 1,
                  BypassCache: true,
                  ResultType: 'entity_object',
                },
                writeUser,
              );
              const freshMsg = freshRes.Success ? freshRes.Results[0] : undefined;
              if (!freshMsg) return;
              freshMsg.IsRead = true;
              const freshMeta = await lockFreshMessageMetadataJson(provider, writeUser, freshMsg, false);
              freshMsg.MetadataJSON = MergeInboxMetadataJson(freshMeta, { teamsUnreadOverride: null });
              const saved = await RunInInboxServerWriteScope(
                writeUser.ID,
                ['MJ: Inbox Messages'],
                () => freshMsg.Save(),
              );
              if (!saved) {
                LogError(
                  `InboxService.syncThreadMessagesReadState failed to mark message '${msg.ID}' read: ${freshMsg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
              }
            }),
          );
        }
        return;
      }

      // MarkUnread: ensure at least the latest inbound (or latest non-draft) message is marked unread.
      const sortNewestFirst = (a: MJInboxMessageEntity, b: MJInboxMessageEntity): number => {
        const ta = a.ReceivedAt ? new Date(a.ReceivedAt).getTime() : a.SentAt ? new Date(a.SentAt).getTime() : 0;
        const tb = b.ReceivedAt ? new Date(b.ReceivedAt).getTime() : b.SentAt ? new Date(b.SentAt).getTime() : 0;
        return tb - ta;
      };
      const inbound = eligible.filter((m) => m.Direction !== 'Outbound').sort(sortNewestFirst);
      const target = inbound.find((m) => !m.IsRead) ?? inbound[0] ?? [...eligible].sort(sortNewestFirst)[0];
      if (!target) {
        return;
      }

      // R2-L2: Scope teamsUnreadOverride metadata strictly to Teams threads.
      if (!isTeamsThread) {
        if (!target.IsRead) return;
        target.IsRead = false;
        const saved = await RunInInboxServerWriteScope(
          writeUser.ID,
          ['MJ: Inbox Messages'],
          () => target.Save(),
        );
        if (!saved) {
          LogError(
            `InboxService.syncThreadMessagesReadState failed to mark message '${target.ID}' unread: ${target.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
        return;
      }

      // H3 / R2-M3: Capture observed raw watermark, synthetic outbound preview watermark, and latest confirmed outbound message
      // so Teams sync never silently undoes a durable manual Mark-as-Unread override.
      let observedWatermarkMs: number | null = null;
      let observedOutboundId: string | null = null;
      let observedOutboundMs: number | null = null;
      for (const msg of eligible) {
        if (msg.MetadataJSON) {
          try {
            const parsed = JSON.parse(msg.MetadataJSON) as {
              teamsReadWatermark?: unknown;
              teamsOutboundReadWatermark?: unknown;
            };
            if (typeof parsed.teamsReadWatermark === 'string') {
              const ms = Date.parse(parsed.teamsReadWatermark);
              if (Number.isFinite(ms) && (observedWatermarkMs === null || ms > observedWatermarkMs)) {
                observedWatermarkMs = ms;
              }
            }
            if (typeof parsed.teamsOutboundReadWatermark === 'string') {
              const outMs = Date.parse(parsed.teamsOutboundReadWatermark);
              if (Number.isFinite(outMs) && (observedOutboundMs === null || outMs > observedOutboundMs)) {
                observedOutboundMs = outMs;
              }
            }
          } catch {
            // ignore malformed JSON
          }
        }
        if (IsConfirmedTeamsOutboundMessage(msg)) {
          const ts = msg.SentAt ? new Date(msg.SentAt).getTime() : msg.ReceivedAt ? new Date(msg.ReceivedAt).getTime() : Number.NaN;
          if (Number.isFinite(ts) && (observedOutboundMs === null || ts > observedOutboundMs)) {
            observedOutboundMs = ts;
            observedOutboundId = msg.ProviderMessageID?.trim() || msg.ID || null;
          }
        }
      }
      const manualOverride: TeamsUnreadOverrideMetadata = {
        ObservedWatermarkMs: observedWatermarkMs,
        ObservedOutboundId: observedOutboundId,
        ObservedOutboundMs: observedOutboundMs,
        Reason: 'manual',
        MarkedAtIso: new Date().toISOString(),
      };

      await withMessageMetadataLock(provider, target.ID, () =>
        runInOptionalMessageMetadataTx(provider, async () => {
          const freshRes = await rv.RunView<MJInboxMessageEntity>(
            {
              EntityName: 'MJ: Inbox Messages',
              ExtraFilter: `ID = '${EscapeSQLString(target.ID)}'`,
              MaxRows: 1,
              BypassCache: true,
              ResultType: 'entity_object',
            },
            writeUser,
          );
          const freshTarget = freshRes.Success ? freshRes.Results[0] : undefined;
          if (!freshTarget) return;
          freshTarget.IsRead = false;
          const freshMeta = await lockFreshMessageMetadataJson(provider, writeUser, freshTarget, false);
          freshTarget.MetadataJSON = MergeInboxMetadataJson(freshMeta, {
            teamsUnreadOverride: manualOverride,
          });
          const saved = await RunInInboxServerWriteScope(
            writeUser.ID,
            ['MJ: Inbox Messages'],
            () => freshTarget.Save(),
          );
          if (!saved) {
            LogError(
              `InboxService.syncThreadMessagesReadState failed to mark message '${target.ID}' unread: ${freshTarget.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
          }
        }),
      );
    } catch (err) {
      LogError(
        `InboxService.syncThreadMessagesReadState warning for thread '${threadId}' (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Best-effort bidirectional propagation of read / archive / reopen / snooze / star state changes
   * back to the owning thread's registered channel provider (`BaseInboxChannelProvider.ApplyAction`).
   */
  private async propagateThreadActionToChannel(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    isSharedGrant: boolean,
    patch: {
      IsRead?: boolean;
      Status?: MJInboxThreadEntity['Status'];
      IsArchived?: boolean;
      IsStarred?: boolean;
      SnoozedUntil?: Date | null;
    },
  ): Promise<void> {
    const actions: Array<{
      Action: 'MarkRead' | 'MarkUnread' | 'Archive' | 'Reopen' | 'Snooze' | 'Star' | 'Unstar';
      SnoozedUntil?: Date | null;
    }> = [];
    if (patch.IsRead !== undefined) {
      actions.push({ Action: patch.IsRead ? 'MarkRead' : 'MarkUnread' });
    }
    if (patch.IsStarred !== undefined) {
      actions.push({ Action: patch.IsStarred ? 'Star' : 'Unstar' });
    }
    if (patch.Status === 'Archived' || patch.IsArchived === true) {
      actions.push({ Action: 'Archive' });
    } else if (patch.Status === 'Snoozed') {
      actions.push({ Action: 'Snooze', SnoozedUntil: patch.SnoozedUntil ?? null });
    } else if (patch.Status === 'Open') {
      actions.push({ Action: 'Reopen' });
    }
    if (actions.length === 0) {
      return;
    }

    try {
      const account = await this.loadAccount(provider, user, thread.AccountID);
      if (!account || !account.IsActive) return;
      // Opus R12-M6: Enforce effective governance policy AllowProviderWriteback before propagating archive/star/read/snooze to external mailbox.
      const resolvedPolicy =
        account.AccountScope === 'Org Shared'
          ? await LoadAndResolveOrgInboxPolicy(provider, user)
          : await LoadAndResolveEffectiveInboxPolicy(provider, user);
      if (!resolvedPolicy.EffectivePolicy.AllowProviderWriteback) {
        return;
      }
      const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
      if (!channelType || !channelType.IsActive) return;
      const driver = this.ChannelRegistry.ResolveDriver(channelType);
      const messages = await this.loadThreadMessages(provider, user, thread.ID, isSharedGrant);
      const syncedMessages = messages.filter((m) => isRealSyncedThreadMessage(m));
      const providerMsgIds = syncedMessages
        .map((m) => m.ProviderMessageID?.trim())
        .filter((id): id is string => Boolean(id));
      const sourceKind = ResolveSourceChannelKind({
        ThreadMessages: messages,
        ThreadProviderID: thread.ProviderThreadID,
        ChannelType: channelType,
      });
      const readCursorTimestamp = computeSyncedThreadCursorTimestamp(syncedMessages, sourceKind);
      const unreadCursorTimestamp =
        sourceKind === 'Teams' ? computeTeamsUnreadCursorTimestamp(syncedMessages) : null;
      const channelCtx = this.buildChannelContext(provider, user, channelType, account);

      for (const act of actions) {
        await driver.ApplyAction(channelCtx, {
          Action: act.Action,
          ThreadProviderID: thread.ProviderThreadID,
          ProviderMessageIDs: providerMsgIds,
          SourceChannelKind: sourceKind,
          SnoozedUntil: act.SnoozedUntil,
          CursorTimestamp:
            act.Action === 'MarkRead'
              ? readCursorTimestamp
              : act.Action === 'MarkUnread'
                ? unreadCursorTimestamp
                : undefined,
        });
      }
    } catch (err) {
      LogError(
        `InboxService.propagateThreadActionToChannel skipped write-back for thread '${thread.ID}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Dedicated server write path for grant-authorized updates to `Org Shared` `MJ: Inbox Threads`
   * rows. Deliberately separated from {@link StampRecordAsSystem} (which is strictly for
   * server-generated bookkeeping): callers reach this method ONLY after `UpdateAccessibleThread`
   * has verified entity Update permission, field-level update access (`GetDeniedUpdateFields`),
   * and live account grant membership (`LoadAccessibleThread` with `IsSharedGrant = true`).
   */
  private async writeGrantAuthorizedSharedThreadUpdate(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    isSharedGrant: boolean,
    applyPatch: (record: MJInboxThreadEntity) => void,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (!isSharedGrant) {
      return { Success: false, ErrorMessage: 'Shared thread update requires an active Org Shared account grant.' };
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
      LogError('InboxService.writeGrantAuthorizedSharedThreadUpdate: MJ system user unavailable.');
      return { Success: false, ErrorMessage: 'System authorization context unavailable for shared thread update.' };
    }
    const record = await provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', systemUser);
    if (
      !record.CheckPermissions(EntityPermissionType.Read, false) ||
      !record.CheckPermissions(EntityPermissionType.Update, false)
    ) {
      LogError('InboxService.writeGrantAuthorizedSharedThreadUpdate: system user lacks read/update permission on MJ: Inbox Threads.');
      return { Success: false, ErrorMessage: 'Server lacks permission to update shared thread.' };
    }
    if (!(await record.InnerLoad(thread.PrimaryKey))) {
      return { Success: false, ErrorMessage: 'Shared thread no longer exists.' };
    }
    applyPatch(record);
    if (!(await RunInInboxServerWriteScope(systemUser.ID, ['MJ: Inbox Threads'], () => record.Save()))) {
      const msg = record.LatestResult?.CompleteMessage ?? 'Failed to save shared thread update.';
      LogError(`InboxService.writeGrantAuthorizedSharedThreadUpdate failed on thread '${thread.ID}': ${msg}`);
      return { Success: false, ErrorMessage: msg };
    }
    return { Success: true };
  }

  /**
   * Atomically stamps (or increments and exhausts) a bounded durable `triagePendingReason` marker
   * on `msg.MetadataJSON` so transient failures (`RULE_LOAD_FAILED`, `SUPERSESSION_CHECK_FAILED`,
   * `RESERVATION_PERSIST_FAILED`, `ESCALATION_RETRYABLE_CONFLICT`) recover on subsequent syncs up to
   * {@link MAX_INGESTION_TRIAGE_RETRY_ATTEMPTS} retries without starving newer rows or repeating paid
   * AI calls indefinitely (Opus R10-M4 / Astra R10-M7).
   */
  private async stampRetryableTriagePendingMarker(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    reason: InboxTriagePendingReason,
    threadIsSharedNonOwner: boolean,
    isTriageOnlyRetry: boolean,
    minPriorRetryAttempts: number = 0,
    extraOptions?: {
      readonly ImportedSourceTags?: ReadonlyArray<string>;
      readonly PendingReleaseAutomationKeys?: ReadonlyArray<string>;
      readonly PendingReleaseAutomationTokens?: Readonly<Record<string, string>>;
      readonly CompletedAutomationKeys?: ReadonlyArray<string>;
      readonly ExecutedActions?: ReadonlyArray<InboxExecutedAutomationSummary>;
    },
  ): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const pendingReleaseToReconcile = extraOptions?.PendingReleaseAutomationKeys ?? [];
    const pendingReleaseTokensToReconcile = extraOptions?.PendingReleaseAutomationTokens ?? {};
    const completedKeysToPersist = extraOptions?.CompletedAutomationKeys ?? [];
    const executedActionsToPersist = extraOptions?.ExecutedActions ?? [];
    return this.persistMessageMetadataJsonTransform(
      provider,
      user,
      msg,
      (liveBase) => {
        // Opus R16-M1: Decide retry-cap exemption strictly from the failure that JUST happened
        // (`reason`), NEVER substituting a stale stored `RULE_LOAD_FAILED` so subsequent unrelated
        // failures still consume the bounded 3-attempt limit.
        const effectiveReason: InboxTriagePendingReason = reason;
        const liveAttempts = readTriageRetryAttempts(liveBase);
        const priorAttempts = Math.max(liveAttempts, minPriorRetryAttempts);
        // Opus R15-M16 / Low #4 / R16-M1: Temporary workflow config / rule-catalog outages must NOT
        // burn the per-message permanent 3-attempt retry cap!
        const isInfraOrConfigOutage =
          effectiveReason === 'WORKFLOW_RESOLUTION_FAILED' || effectiveReason === 'RULE_LOAD_FAILED';
        const nextAttempts = isTriageOnlyRetry && !isInfraOrConfigOutage ? priorAttempts + 1 : priorAttempts;
        const mergedImportedTags = ComputeMergedSourceTags(
          readPersistedImportedSourceTags(liveBase),
          extraOptions?.ImportedSourceTags ?? [],
          'add',
        );
        const baseFields: Record<string, unknown> =
          mergedImportedTags.length > 0 ? { triageImportedSourceTags: mergedImportedTags } : {};
        // Opus R16-M2: Preserve confirmed completed automation keys and ExecutedActions on retry
        // markers when the provenance save failed so the next retry applies tags cleanly without
        // mistaking already-completed automations for permanently in-flight reservations.
        if (completedKeysToPersist.length > 0) {
          const liveCompleted = ExtractCompletedAutomationKeys(liveBase);
          const mergedCompleted = [...liveCompleted];
          const seenCompleted = new Set(liveCompleted.map((k) => k.toLowerCase()));
          for (const k of completedKeysToPersist) {
            const norm = k.toLowerCase();
            if (!seenCompleted.has(norm)) {
              seenCompleted.add(norm);
              mergedCompleted.push(k);
            }
          }
          baseFields['completedAutomationKeys'] = mergedCompleted;
        }
        if (executedActionsToPersist.length > 0) {
          const existingProv = ExtractTriageProvenance(liveBase);
          if (existingProv) {
            baseFields['triageProvenance'] = {
              ...existingProv,
              ExecutedActions: mergeUniqueExecutedActions(existingProv.ExecutedActions ?? [], executedActionsToPersist),
            };
          }
        }
        if (pendingReleaseToReconcile.length > 0) {
          // Astra R12-M12 / R14-H9 / Opus R12-L8: Atomically release ONLY keys whose live
          // fencing token matches THIS failed reservation (or legacy tokenless keys still listed in
          // pendingReleaseAutomationKeys). If another worker already reconciled and re-reserved the
          // key with a newer fencing token, preserve the newer worker's reservation untouched!
          const liveExecKeys = ExtractExecutedAutomationKeys(liveBase);
          const liveExecTokens = ExtractExecutedAutomationTokens(liveBase);
          const liveReservedAt = ExtractExecutedAutomationReservedAt(liveBase);
          const livePendingKeys = ExtractPendingReleaseAutomationKeys(liveBase);
          const livePendingTokens = ExtractPendingReleaseAutomationTokens(liveBase);
          const livePendingSet = new Set(livePendingKeys.map((k) => k.toLowerCase()));
          const fencedRemoveSet = new Set<string>();
          const fencedPendingClearSet = new Set<string>();
          for (const k of pendingReleaseToReconcile) {
            const norm = k.toLowerCase();
            const expectedTok = pendingReleaseTokensToReconcile[norm];
            const liveTok = liveExecTokens[norm];
            const livePendingTok = livePendingTokens[norm];
            if (expectedTok) {
              if (liveTok && liveTok === expectedTok) {
                fencedRemoveSet.add(norm);
              }
              if (!livePendingTok || livePendingTok === expectedTok) {
                fencedPendingClearSet.add(norm);
              }
            } else if (!liveTok && livePendingSet.has(norm)) {
              fencedRemoveSet.add(norm);
              fencedPendingClearSet.add(norm);
            }
          }
          const nextExecKeys = liveExecKeys.filter((k) => !fencedRemoveSet.has(k.toLowerCase()));
          const nextExecTokens: Record<string, string> = { ...liveExecTokens };
          const nextReservedAt: Record<string, string> = { ...liveReservedAt };
          for (const norm of fencedRemoveSet) {
            delete nextExecTokens[norm];
            delete nextReservedAt[norm];
          }
          const remainingPending = livePendingKeys.filter((k) => !fencedPendingClearSet.has(k.toLowerCase()));
          const remainingPendingTokens: Record<string, string> = { ...livePendingTokens };
          for (const norm of fencedPendingClearSet) {
            delete remainingPendingTokens[norm];
          }
          baseFields['executedAutomationKeys'] = nextExecKeys;
          baseFields['executedAutomationTokens'] =
            Object.keys(nextExecTokens).length > 0 ? nextExecTokens : undefined;
          baseFields['executedAutomationReservedAt'] =
            Object.keys(nextReservedAt).length > 0 ? nextReservedAt : undefined;
          baseFields['pendingReleaseAutomationKeys'] = remainingPending.length > 0 ? remainingPending : undefined;
          baseFields['pendingReleaseAutomationTokens'] =
            Object.keys(remainingPendingTokens).length > 0 ? remainingPendingTokens : undefined;
        }
        if (nextAttempts >= MAX_INGESTION_TRIAGE_RETRY_ATTEMPTS) {
          return {
            ...baseFields,
            triagePendingReason: undefined,
            triagePendingAt: undefined,
            triageRetryAttempts: nextAttempts,
            triageRetryExhaustedReason: effectiveReason,
            triageRetryExhaustedAt: nowIso,
          };
        }
        return {
          ...baseFields,
          triagePendingReason: effectiveReason,
          triagePendingAt: nowIso,
          triageRetryAttempts: nextAttempts,
        };
      },
      threadIsSharedNonOwner,
      pendingReleaseToReconcile.length > 0 ? { ReplaceAutomationKeys: true } : undefined,
    );
  }

  /**
   * Discovers recent messages on `account` previously stamped with a retryable `triagePendingReason`
   * (`RULE_LOAD_FAILED`, `SUPERSESSION_CHECK_FAILED`, `RESERVATION_PERSIST_FAILED`,
   * `ESCALATION_RETRYABLE_CONFLICT`) whose `triageRetryAttempts < MAX_INGESTION_TRIAGE_RETRY_ATTEMPTS`
   * in chronological (`__mj_CreatedAt ASC, ID ASC`) order within {@link PENDING_RULE_RETRY_LOOKBACK_DAYS}
   * so recovery runs oldest-first without scanning full-history mailbox metadata (Astra R8-M13, R10-M7 / Opus R8-M4, L2, R10-M4).
   */
  private async loadPendingRuleRetryMessageIds(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    alreadyInBatchIds: ReadonlyArray<string>,
  ): Promise<string[]> {
    try {
      const isOrgShared = account.AccountScope === 'Org Shared';
      const readUser = isOrgShared ? await this.resolveSystemUser(provider, user) : user;
      const rv = RunView.FromMetadataProvider(provider);
      const lookbackCutoffIso = new Date(
        Date.now() - PENDING_RULE_RETRY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString();
      const res = await rv.RunView<{ ID: string; AccountID?: string | null; MetadataJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ID', 'AccountID', 'MetadataJSON'],
          ExtraFilter:
            `AccountID = '${EscapeSQLString(account.ID)}' AND ` +
            `__mj_CreatedAt >= '${EscapeSQLString(lookbackCutoffIso)}' AND ` +
            `MetadataJSON LIKE '%triagePendingReason%'`,
          OrderBy: '__mj_CreatedAt ASC, ID ASC',
          MaxRows: PENDING_RULE_RETRY_MAX_ROWS,
          BypassCache: true,
          ResultType: 'simple',
        },
        readUser,
      );
      if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return [];
      }
      const existingSet = new UUIDSet(alreadyInBatchIds);
      const out: string[] = [];
      for (const row of res.Results) {
        if (!row.ID || existingSet.Has(row.ID)) continue;
        if (typeof row.MetadataJSON !== 'string' || !row.MetadataJSON.includes('triagePendingReason')) continue;
        const reason = readTriagePendingReason(row.MetadataJSON);
        if (!reason) continue;
        const attempts = readTriageRetryAttempts(row.MetadataJSON);
        if (attempts >= MAX_INGESTION_TRIAGE_RETRY_ATTEMPTS) continue;
        existingSet.Add(row.ID);
        out.push(row.ID);
      }
      return out;
    } catch {
      return [];
    }
  }

  private async resolveSemanticMentions(
    provider: IMetadataProvider, user: UserInfo, resolvers: readonly MJInboxEntityResolverEntity[],
    thread: MJInboxThreadEntity, message: MJInboxMessageEntity, existing: readonly InlineEntityLinkDraft[], shared: boolean,
  ): Promise<void> {
    const resolver = resolvers.find(row => row.DriverClass === 'SemanticSpan' && row.IsEnabled &&
      UUIDsEqual(row.ID, SEMANTIC_SPAN_RESOLVER_ID));
    const configuration = ParseSemanticSpanConfiguration(resolver?.ConfigurationJSON);
    if (!resolver || !configuration || !message.BodyPlainText?.trim() ||
        !this.canReadEntity(provider, user, 'MJ: Inbox Messages') ||
        !this.canReadEntity(provider, user, 'MJ: Inbox Entity Links') ||
        this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages').has('bodyplaintext') ||
        this.getDeniedReadFields(provider, user, 'MJ: Inbox Entity Links').has('textquoteanchorjson')) return;
    if (shared && !(await LoadAndResolveEffectiveInboxPolicy(provider, user)).EffectivePolicy.EnableAITriage) return;
    const history = await this.loadThreadMessagesWithStatus(provider, user, thread.ID, false, true);
    if (!history.Success || !history.Messages.some(row => UUIDsEqual(row.ID, message.ID))) return;
    const context = {
      ThreadID: thread.ID, MessageID: message.ID, ResolverID: resolver.ID,
      ExistingLinks: existing, SemanticAIAllowed: true, Configuration: configuration,
      ThreadHistory: history.Messages.filter(row => !row.IsDraft && !UUIDsEqual(row.ID, message.ID))
        .map(row => row.BodyPlainText ?? '').filter(Boolean),
    };
    const body = NormalizeCanonicalText(message.BodyPlainText);
    const drafts = await this.ResolverRegistry.ResolveDriver(resolver.DriverClass).ResolveCandidates(
      provider, CreatePrincipalContext(user), body, this.hmacSecret, [], [], undefined, undefined, context,
    );
    await PersistSemanticLinks(provider, user, context, body, this.hmacSecret, drafts);
  }

  /**
   * Ingestion pipeline executed for newly synced messages (and chronological triage-only retries):
   * Rules -> T0 Entity Linking (persisting `TextQuoteAnchorJSON`) -> Optional AI Triage -> Extension Events.
   * For `Org Shared` accounts, applies ONLY `Org Lock` / `Org Default` rules and `Organization`-tier
   * governance policy — never a syncing grantee's personal `User`-scope rules or policy overrides.
   */
  private async runIngestionPipeline(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    channelType: MJInboxChannelTypeEntity,
    newMessageIds: ReadonlyArray<string>,
    sourceTagsByMessageId?: Readonly<Record<string, ReadonlyArray<string>>>,
    retryOnlyMessageIds?: ReadonlyArray<string>,
  ): Promise<{ Errors: string[] }> {
    const errors: string[] = [];
    const recordFailure = (context: string, err: unknown): void => {
      const detail = err instanceof Error ? err.message : String(err);
      const formatted = `InboxService.runIngestionPipeline ${context}: ${detail}`;
      LogError(formatted);
      errors.push(formatted);
    };

    const isOrgShared = account.AccountScope === 'Org Shared';
    const rv = RunView.FromMetadataProvider(provider);
    let resolversRes;
    let extRes;
    let resolvedPolicy;
    let rulesRes;
    let userSettings: InboxUserSettings | null;
    try {
      [resolversRes, extRes, resolvedPolicy, rulesRes, userSettings] = await Promise.all([
        rv.RunView<MJInboxEntityResolverEntity>(
          { EntityName: 'MJ: Inbox Entity Resolvers', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
          user,
        ),
        rv.RunView<MJInboxAgentExtensionEntity>(
          { EntityName: 'MJ: Inbox Agent Extensions', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
          user,
        ),
        isOrgShared
          ? LoadAndResolveOrgInboxPolicy(provider, user)
          : LoadAndResolveEffectiveInboxPolicy(provider, user),
        rv
          .RunView<InboxRuleRecord>(
            { EntityName: 'MJ: Inbox Rules', ExtraFilter: 'IsActive = 1', ResultType: 'simple' },
            user,
          )
          .catch((err: unknown) => ({
            Success: false as const,
            Results: [] as InboxRuleRecord[],
            ErrorMessage: err instanceof Error ? err.message : String(err),
          })),
        isOrgShared ? Promise.resolve(null) : this.LoadUserInboxSettings(provider, user),
      ]);
    } catch (err) {
      recordFailure(`failed to load pipeline prerequisites for account '${account.ID}'`, err);
      return { Errors: errors };
    }

    let channelDriver: BaseInboxChannelProvider | null = null;
    try {
      channelDriver = this.ChannelRegistry.ResolveDriver(channelType);
    } catch {
      channelDriver = null;
    }

    // Astra R4-H7 + Opus R5-M7: Never substitute [] and bypass SkipAITriage or hard org policies
    // when active rules cannot be loaded — record the failure and skip triage (stamping a retryable
    // `triagePendingReason: 'RULE_LOAD_FAILED'` marker on each message) while STILL completing
    // non-triage ingestion stages (source tag imports, correlation stamping, T0 entity links, and
    // Axis 4 extension events) so the sync batch is not silently degraded.
    const rulesLoadFailed = !rulesRes.Success;
    if (rulesLoadFailed) {
      recordFailure(
        `failed to load active MJ: Inbox Rules for account '${account.ID}'`,
        new Error(rulesRes.ErrorMessage ?? 'MJ: Inbox Rules query returned Success=false'),
      );
    }

    const confirmedSenderResolutions: Map<string, ConfirmedSenderResolutionEntry> = isOrgShared
      ? new Map<string, ConfirmedSenderResolutionEntry>()
      : await LoadConfirmedSenderResolutions(provider, user).catch(
          () => new Map<string, ConfirmedSenderResolutionEntry>(),
        );
    const entityNameById = new UUIDMap<string>();
    for (const ent of provider.Entities ?? []) {
      entityNameById.Set(ent.ID, ent.Name);
    }

    const resolvers = resolversRes.Success ? resolversRes.Results : [];
    const extensions = extRes.Success ? extRes.Results : [];
    const activeRules = rulesLoadFailed
      ? []
      : (rulesRes.Results ?? []).filter(
          (r) => !isOrgShared || r.Scope === 'Org Lock' || r.Scope === 'Org Default',
        );
    const batchCache: InboxTriageIngestionBatchCache = {
      Account: account,
      ChannelType: channelType,
      ActiveRules: activeRules,
      ResolvedPolicy: resolvedPolicy,
      UserSettings: userSettings,
    };
    let loggedDisabledBySetting = false;
    const principal = CreatePrincipalContext(user);
    const t0BatchCache: DeterministicT0BatchCache = new Map();

    const newIdSet = new UUIDSet(newMessageIds);
    const retryOnlyList = (retryOnlyMessageIds ?? []).filter((id) => !newIdSet.Has(id));
    const retryOnlySet = new UUIDSet(retryOnlyList);
    // Astra R8-M13 / Opus R8-M4: Process chronological retries BEFORE newly synced messages
    // so older historical retries never overwrite newer thread triage state.
    const allMessageIds = [...retryOnlyList, ...newMessageIds];

    for (const msgId of allMessageIds) {
      const isTriageOnlyRetry = retryOnlySet.Has(msgId);
      let msg: MJInboxMessageEntity | null;
      let threadAccess: Awaited<ReturnType<InboxService['LoadAccessibleThread']>>;
      try {
        msg = await this.loadAccessibleMessage(provider, user, msgId);
        if (!msg) continue;
        threadAccess = await this.LoadAccessibleThread(provider, user, msg.ThreadID);
        if (!threadAccess) continue;
      } catch (err) {
        recordFailure(`failed to load message '${msgId}'`, err);
        continue;
      }
      const thread = threadAccess.Thread;
      const threadIsSharedNonOwner = isSharedNonOwnerThread(thread, user.ID, threadAccess.IsSharedGrant);

      const recipients = ClassifyRecipientsServerSide(
        parseRecipientsStrict(msg.RecipientsJSON),
        resolvedPolicy.EffectivePolicy.InternalDomains,
      );

      // 0a. Import source tags/categories from synced provider payload into native MJ: Tags (skip on triage-only retry).
      const importedSourceTags = isTriageOnlyRetry ? [] : (sourceTagsByMessageId?.[msg.ID] ?? []);
      // Opus R12-L9: Preserve original source tags on retries so VIP status is never dropped after a transient failure.
      const effectiveWorkflowImportedSourceTags = isTriageOnlyRetry
        ? readPersistedImportedSourceTags(msg.MetadataJSON)
        : importedSourceTags;
      if (importedSourceTags.length > 0) {
        try {
          await this.ApplyNativeTags(provider, user, thread.ID, importedSourceTags);
        } catch (err) {
          recordFailure(`source tag import failed on message '${msg.ID}' thread '${thread.ID}'`, err);
        }
      }

      // 0b. Stamp MJ correlation metadata onto newly synced source messages once (skip on triage-only retry).
      if (!isTriageOnlyRetry && channelDriver) {
        await this.stampMessageCorrelationIfEnabled(
          provider,
          user,
          thread,
          msg,
          account,
          channelType,
          channelDriver,
          resolvedPolicy.EffectivePolicy.InternalDomains,
          threadIsSharedNonOwner,
          resolvedPolicy.EffectivePolicy.AllowProviderWriteback,
        );
      }

      const deterministicLinks: InlineEntityLinkDraft[] = [];
      // 1. Enabled Entity Resolvers (T0 with persisted TextQuoteAnchorJSON + sender disambiguation) — skipped on triage-only retry.
      if (!isTriageOnlyRetry) {
      const bodyText = msg.BodyPlainText ?? '';
      const resolverSender: InboxResolverSender = {
        SenderAddress: msg.SenderAddress,
        SenderName: msg.SenderName,
      };
      const resolverParticipants = CollectResolverParticipants(recipients, resolverSender);
      const senderAddrLower = (msg.SenderAddress ?? '').trim().toLowerCase();
      const rememberedSender = senderAddrLower ? confirmedSenderResolutions.get(senderAddrLower) ?? null : null;

      const hasDeterministicT0Row = resolvers.some((r) => r.DriverClass === 'DeterministicT0');
      const resolverEntries: Array<{ ID: string | null; DriverClass: string; ConfigurationJSON: string | null }> =
        hasDeterministicT0Row
          ? resolvers.map((r) => ({ ID: r.ID, DriverClass: r.DriverClass, ConfigurationJSON: r.ConfigurationJSON }))
          : [
              { ID: null, DriverClass: 'DeterministicT0', ConfigurationJSON: null },
              ...resolvers.map((r) => ({ ID: r.ID, DriverClass: r.DriverClass, ConfigurationJSON: r.ConfigurationJSON })),
            ];

      for (const resolverMeta of resolverEntries) {
        try {
          const targets = ParseResolverTargets(resolverMeta.ConfigurationJSON);
          const resolverDriver = this.ResolverRegistry.ResolveDriver(resolverMeta.DriverClass);
          // AI drivers must wait for the authoritative deterministic rule outcome.
          if (resolverDriver.RequiresAI) continue;
          let candidatesToPersist;
          if (resolverDriver instanceof DeterministicT0Resolver) {
            const outcome = await resolverDriver.ResolveCandidatesWithDisambiguation(
              provider,
              principal,
              bodyText,
              this.hmacSecret,
              resolverParticipants,
              targets,
              t0BatchCache,
              resolverSender,
              { RememberedSenderConfirmation: rememberedSender },
            );
            candidatesToPersist = outcome.Links;
            if (outcome.SenderAmbiguous && outcome.SenderCandidates.length > 0) {
              try {
                await this.persistMessageMetadataJson(
                  provider,
                  user,
                  msg,
                  {
                    senderCandidates: ToOpaqueSenderCandidates(outcome.SenderCandidates),
                    senderDisambiguationReason: outcome.SenderDisambiguationReason ?? 'ambiguous',
                  },
                  threadIsSharedNonOwner,
                );
              } catch (err) {
                recordFailure(
                  `failed to persist senderCandidates on message '${msg.ID}' thread '${thread.ID}'`,
                  err,
                );
              }
            }
          } else {
            candidatesToPersist = await resolverDriver.ResolveCandidates(
              provider,
              principal,
              bodyText,
              this.hmacSecret,
              resolverParticipants,
              targets,
              t0BatchCache,
              resolverSender,
            );
          }
          deterministicLinks.push(...candidatesToPersist);
          for (const candidate of candidatesToPersist) {
            const link = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
            link.ThreadID = thread.ID;
            link.MessageID = msg.ID;
            link.ResolvedForUserID = user.ID;
            link.TargetEntityID = candidate.TargetEntityID;
            link.TargetRecordID = candidate.TargetRecordID;
            link.TargetDisplayName = candidate.TargetDisplayName.trim()
              ? TruncateToEntityFieldMaxLength(
                  provider,
                  'MJ: Inbox Entity Links',
                  'TargetDisplayName',
                  candidate.TargetDisplayName.trim(),
                  DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
                )
              : null;
            link.ResolverID = resolverMeta.ID;
            link.LinkKind = 'Inline T0';
            link.TextQuoteAnchorJSON = candidate.Anchor ? JSON.stringify(candidate.Anchor) : null;
            link.Confidence = candidate.Confidence;
            link.State = candidate.PreferredState ?? 'Active';
            const savedLink = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () => link.Save());
            if (!savedLink) {
              recordFailure(
                `failed to save entity link on message '${msg.ID}' thread '${thread.ID}'`,
                link.LatestResult?.CompleteMessage ?? 'unknown error',
              );
            }
          }
        } catch (err) {
          recordFailure(
            `entity resolver '${resolverMeta.DriverClass}' failed on message '${msg.ID}' thread '${thread.ID}'`,
            err,
          );
        }
      }

      // 1b. Pre-filtered semantic vector indexing + attachment ContentPipeline (R1-H14, R2-H5, R2-H7)
      const semanticService = GetInboxSemanticVectorService();
      await semanticService.EnsureAutoConfigured(provider, user);
      if (semanticService.IsConfigured && !msg.IsDraft) {
        let durableVectorIds = new Set<string>(ExtractIndexedVectorIdsFromMetadata(msg.MetadataJSON));
        const durableContentItemIds = new Set<string>(ExtractIndexedContentItemIdsFromMetadata(msg.MetadataJSON));
        const indexGenByVid: Record<string, number> = ExtractIndexedVectorGenerationsFromMetadata(msg.MetadataJSON);
        const priorVectorDbByVid = ExtractVectorDatabaseByVectorIdFromMetadata(msg.MetadataJSON);
        const vectorDbByVid: Record<string, InboxVectorDatabaseRef> = { ...priorVectorDbByVid };
        const newlyCreatedVectorIds: string[] = [];
        const supersededVectorIds = new Set<string>();
        let inventoryDirty = false;
        try {
          const msgIndexRes = await semanticService.IndexMessage(provider, user, {
            ID: msg.ID,
            ThreadID: thread.ID,
            AccountID: msg.AccountID,
            OwnerUserID: isOrgShared ? '' : msg.OwnerUserID,
            Subject: msg.Subject,
            BodyPlainText: msg.BodyPlainText,
            ReceivedAt: msg.ReceivedAt,
            SentAt: msg.SentAt,
          });
          const nextMsgVids = msgIndexRes.VectorIDs ?? (msgIndexRes.VectorID ? [msgIndexRes.VectorID] : []);
          if (nextMsgVids.length > 0) {
            const replacedMsg = ReplaceMessageVectorIds(durableVectorIds, msg.ID, nextMsgVids);
            durableVectorIds = replacedMsg.Next;
            for (const oldVid of replacedMsg.Superseded) {
              supersededVectorIds.add(oldVid);
              delete indexGenByVid[oldVid];
              delete vectorDbByVid[oldVid];
            }
            for (const vid of nextMsgVids) {
              const vLower = vid.trim().toLowerCase();
              newlyCreatedVectorIds.push(vLower);
              if (msgIndexRes.Generation) indexGenByVid[vLower] = msgIndexRes.Generation;
              if (msgIndexRes.VectorDatabaseID || msgIndexRes.VectorDatabaseClassKey || msgIndexRes.IndexName) {
                vectorDbByVid[vLower] = {
                  VectorDatabaseID: msgIndexRes.VectorDatabaseID ?? null,
                  ClassKey: msgIndexRes.VectorDatabaseClassKey ?? null,
                  ...(msgIndexRes.IndexName ? { IndexName: msgIndexRes.IndexName } : {}),
                };
              }
            }
            inventoryDirty = true;
          }
          const knownAttachmentIds = new Set<string>();
          if (msg.MetadataJSON && msg.MetadataJSON.trim()) {
            try {
              const pMeta = JSON.parse(msg.MetadataJSON) as Record<string, unknown>;
              const rawAtts = pMeta['attachments'];
              if (Array.isArray(rawAtts)) {
                for (let i = 0; i < rawAtts.length; i++) {
                  const rawItem = rawAtts[i];
                  if (rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)) {
                    knownAttachmentIds.add(CanonicalInboxAttachmentId(rawItem as Record<string, unknown>, i));
                  }
                }
              }
            } catch {
              // ignore malformed metadata
            }
          }
          const attachments = extractIndexableAttachmentsFromMessageMetadata(msg.MetadataJSON);
          for (const att of attachments) {
            knownAttachmentIds.add(att.AttachmentID.trim().toLowerCase());
          }
          for (const att of attachments) {
            try {
              const attIndexRes = await semanticService.IndexAttachment(provider, user, {
                AttachmentID: att.AttachmentID,
                MessageID: msg.ID,
                ThreadID: thread.ID,
                AccountID: msg.AccountID,
                OwnerUserID: isOrgShared ? '' : msg.OwnerUserID,
                FileName: att.FileName,
                MimeType: att.MimeType,
                ExtractedText: att.ExtractedText,
                OnContentItemCreated: (cid) => {
                  durableContentItemIds.add(cid);
                  inventoryDirty = true;
                },
              });
              const replaced = ReplaceAttachmentVectorIds(
                durableVectorIds,
                msg.ID,
                att.AttachmentID,
                attIndexRes.VectorIDs,
                knownAttachmentIds,
              );
              durableVectorIds = replaced.Next;
              for (const oldVid of replaced.Superseded) {
                supersededVectorIds.add(oldVid);
                delete indexGenByVid[oldVid];
                delete vectorDbByVid[oldVid];
              }
              for (const vid of attIndexRes.VectorIDs) {
                const vLower = vid.trim().toLowerCase();
                newlyCreatedVectorIds.push(vLower);
                if (attIndexRes.Generation) indexGenByVid[vLower] = attIndexRes.Generation;
                if (attIndexRes.VectorDatabaseID || attIndexRes.VectorDatabaseClassKey || attIndexRes.IndexName) {
                  vectorDbByVid[vLower] = {
                    VectorDatabaseID: attIndexRes.VectorDatabaseID ?? null,
                    ClassKey: attIndexRes.VectorDatabaseClassKey ?? null,
                    ...(attIndexRes.IndexName ? { IndexName: attIndexRes.IndexName } : {}),
                  };
                }
              }
              if (attIndexRes.ContentItemID) {
                durableContentItemIds.add(attIndexRes.ContentItemID);
              }
              inventoryDirty = true;
            } catch (attErr) {
              recordFailure(
                `attachment indexing failed for '${att.AttachmentID}' on message '${msg.ID}' thread '${thread.ID}'`,
                attErr,
              );
            }
          }
        } catch (err) {
          recordFailure(`semantic indexing failed on message '${msg.ID}' thread '${thread.ID}'`, err);
        } finally {
          // Persist any already-written vectors/content/backing-store refs FIRST (R2-H7, R7-H2, R8-H1).
          let inventoryPersisted = !inventoryDirty;
          if (inventoryDirty) {
            try {
              const persistedInventory = await this.persistMessageMetadataJson(
                provider,
                user,
                msg,
                {
                  indexedVectorIds: Array.from(durableVectorIds),
                  ...(Object.keys(indexGenByVid).length > 0 ? { indexGenerationByVectorId: indexGenByVid } : {}),
                  ...(Object.keys(vectorDbByVid).length > 0 ? { vectorDatabaseByVectorId: vectorDbByVid } : {}),
                  ...(durableContentItemIds.size > 0
                    ? { indexedContentItemIds: Array.from(durableContentItemIds) }
                    : {}),
                },
                threadIsSharedNonOwner,
              );
              inventoryPersisted = persistedInventory;
              if (!persistedInventory) {
                recordFailure(
                  `failed to persist semantic cleanup inventory on message '${msg.ID}' thread '${thread.ID}'`,
                  'persistMessageMetadataJson returned false',
                );
              }
            } catch (persistErr) {
              inventoryPersisted = false;
              recordFailure(
                `failed to persist semantic cleanup inventory on message '${msg.ID}' thread '${thread.ID}'`,
                persistErr,
              );
            }
          }
          // R8-H1: Only delete superseded assets AFTER replacement inventory commits; if inventory failed,
          // immediately compensate newly created unpublished versioned vectors so they are NEVER orphaned!
          if (inventoryPersisted) {
            if (supersededVectorIds.size > 0) {
              try {
                await semanticService.DeleteSupersededVectorIds(
                  provider,
                  user,
                  msg.ID,
                  msg.AccountID,
                  Array.from(supersededVectorIds),
                  { DeletionKind: 'Superseded', VectorDatabaseByVectorId: priorVectorDbByVid },
                );
              } catch (supErr) {
                recordFailure(
                  `failed deleting superseded vector(s) on message '${msg.ID}' thread '${thread.ID}'`,
                  supErr,
                );
              }
            }
          } else if (newlyCreatedVectorIds.length > 0) {
            try {
              const compRes = await semanticService.DeleteSupersededVectorIds(
                provider,
                user,
                msg.ID,
                msg.AccountID,
                newlyCreatedVectorIds,
                { DeletionKind: 'OrphanCompensation', VectorDatabaseByVectorId: vectorDbByVid },
              );
              if (!compRes.Success) {
                recordFailure(
                  `failed compensating unpublished vector(s) on message '${msg.ID}' thread '${thread.ID}'`,
                  compRes.ErrorMessage ?? 'compensation failed',
                );
              }
            } catch (compErr) {
              recordFailure(
                `failed compensating unpublished vector(s) on message '${msg.ID}' thread '${thread.ID}'`,
                compErr,
              );
            }
          }
        }
      }

      }

      // 2. Execute the configured Inbox Message Triage Flow workflow (Rules -> Optional AI -> Apply Outcomes & Sync -> Urgent/VIP Hook)
      const priorRetryAttempts = readTriageRetryAttempts(msg.MetadataJSON);
      const priorPendingReason = readTriagePendingReason(msg.MetadataJSON);
      // Opus R16-M1: Never inherit an outage-exempt prior reason (`RULE_LOAD_FAILED` / `WORKFLOW_RESOLUTION_FAILED`)
      // as the fallback reason for a subsequent unrelated failure; default those to `CORE_SAVE_FAILED`.
      const nonOutagePriorReason: InboxTriagePendingReason | null =
        priorPendingReason &&
        priorPendingReason !== 'RULE_LOAD_FAILED' &&
        priorPendingReason !== 'WORKFLOW_RESOLUTION_FAILED'
          ? priorPendingReason
          : null;
      const stampPendingBestEffort = async (
        reason: InboxTriagePendingReason,
        pendingReleaseAutomationKeys?: ReadonlyArray<string>,
        pendingReleaseAutomationTokens?: Readonly<Record<string, string>>,
        completedAutomationKeys?: ReadonlyArray<string>,
        executedActions?: ReadonlyArray<InboxExecutedAutomationSummary>,
      ): Promise<void> => {
        try {
          const markerSaved = await this.stampRetryableTriagePendingMarker(
            provider,
            user,
            msg,
            reason,
            threadIsSharedNonOwner,
            isTriageOnlyRetry,
            priorRetryAttempts,
            {
              ImportedSourceTags: effectiveWorkflowImportedSourceTags,
              PendingReleaseAutomationKeys: pendingReleaseAutomationKeys,
              PendingReleaseAutomationTokens: pendingReleaseAutomationTokens,
              CompletedAutomationKeys: completedAutomationKeys,
              ExecutedActions: executedActions,
            },
          );
          if (!markerSaved) {
            recordFailure(
              `failed to stamp retryable triagePendingReason ('${reason}') marker on message '${msg.ID}' thread '${thread.ID}'`,
              new Error('stampRetryableTriagePendingMarker returned false'),
            );
          }
        } catch (err) {
          recordFailure(
            `failed to stamp retryable triagePendingReason ('${reason}') marker on message '${msg.ID}' thread '${thread.ID}'`,
            err,
          );
        }
      };

      if (rulesLoadFailed) {
        await stampPendingBestEffort('RULE_LOAD_FAILED');
      } else {
        try {
          const workflowRes = await this.triageWorkflowRunner.Execute({
            Provider: provider,
            User: user,
            Service: this,
            ThreadID: thread.ID,
            AccountID: account.ID,
            MessageID: msg.ID,
            TriggerSource: 'Ingestion',
            ImportedSourceTags: effectiveWorkflowImportedSourceTags,
            ApplicationID: this.triageWorkflowApplicationId,
            BatchCache: batchCache,
            RequireConfiguredWorkflow: this.requireConfiguredWorkflow,
          });
          if (workflowRes.DisabledBySetting && !loggedDisabledBySetting) {
            loggedDisabledBySetting = true;
            LogStatus(
              `InboxService.runIngestionPipeline: '${INBOX_TRIAGE_WORKFLOW_SETTING_NAME}' is explicitly disabled; ` +
                `skipping both deterministic/Org Lock rules and AI triage for account '${account.ID}'. ` +
                'To keep $0 deterministic rules active without LLM calls, leave Inbox.TriageWorkflow enabled and set EnableAITriage = false in MJ: Inbox Governance Policies.',
            );
          } else if (!workflowRes.Success) {
            recordFailure(
              `triage workflow failed on message '${msg.ID}' thread '${thread.ID}'`,
              workflowRes.ErrorMessage ?? workflowRes.Errors.join('; ') ?? 'unknown workflow error',
            );
            // Astra R13-M13 + Opus R16-M1: Default incomplete workflow execution failures without a
            // terminal error code to nonOutagePriorReason or CORE_SAVE_FAILED (never re-stamping
            // an outage-exempt prior reason on a new failure).
            const reasonToStamp =
              workflowRes.RetryablePendingReason ??
              (isTriageOnlyRetry ? nonOutagePriorReason ?? 'CORE_SAVE_FAILED' : null) ??
              (workflowRes.ErrorCode === 'WORKFLOW_EXECUTION_FAILED' ? 'CORE_SAVE_FAILED' : null);
            if (reasonToStamp) {
              await stampPendingBestEffort(
                reasonToStamp,
                workflowRes.PendingReleaseAutomationKeys,
                workflowRes.PendingReleaseAutomationTokens,
                workflowRes.CompletedAutomationKeys,
                workflowRes.AppliedOutcome?.ExecutedActions,
              );
            }
          } else {
            if (workflowRes.SemanticAIAllowed && !workflowRes.DisabledBySetting && !workflowRes.RetryablePendingReason &&
                !isTriageOnlyRetry && resolvedPolicy.EffectivePolicy.EnableAITriage && !msg.IsDraft &&
                thread.DeletionState === 'Active' && thread.Status !== 'Trash' && IsSemanticPrincipal(principal)) {
              try {
                await this.resolveSemanticMentions(provider, user, resolvers, thread, msg, deterministicLinks, isOrgShared);
              } catch {
                // The triage transaction has committed. Never retry triage or log message prose for an optional overlay.
                recordFailure('semantic mention resolution failed', 'Unable to resolve authorized spans.');
              }
            }
            if (workflowRes.Errors.length > 0) {
              for (const workflowErr of workflowRes.Errors) {
                recordFailure(`message '${msg.ID}' thread '${thread.ID}'`, workflowErr);
              }
            }
            if (workflowRes.RetryablePendingReason) {
              await stampPendingBestEffort(
                workflowRes.RetryablePendingReason,
                workflowRes.PendingReleaseAutomationKeys,
                workflowRes.PendingReleaseAutomationTokens,
                workflowRes.CompletedAutomationKeys,
                workflowRes.AppliedOutcome?.ExecutedActions,
              );
            }
          }
        } catch (err) {
          recordFailure(`triage workflow threw on message '${msg.ID}' thread '${thread.ID}'`, err);
          // Opus R12-M5 + R16-M1: Always queue thrown workflow/persistence exceptions for bounded retry,
          // never reusing an outage-exempt prior reason (`RULE_LOAD_FAILED` / `WORKFLOW_RESOLUTION_FAILED`).
          await stampPendingBestEffort(nonOutagePriorReason ?? 'CORE_SAVE_FAILED');
        }
      }

      // 3. Optional Axis 4 Agent Extensions (strictly zero calls when 0 enabled; skip on triage-only retry)
      if (!isTriageOnlyRetry && extensions.length > 0) {
        const descriptors = extensions.map((e) => ({
          DriverClass: e.DriverClass,
          IsEnabled: e.IsEnabled,
          Priority: e.Priority,
        }));
        const tools = this.buildPrincipalScopedTools(provider, user);
        try {
          await this.AgentExtensionRegistry.DispatchEvent(
            principal,
            descriptors,
            {
              EventName: 'MessageArrived',
              ThreadID: thread.ID,
              MessageID: msg.ID,
              OccurredAt: new Date().toISOString(),
            },
            tools,
          );
        } catch (err) {
          recordFailure(`extension event 'MessageArrived' failed on message '${msg.ID}' thread '${thread.ID}'`, err);
        }
        if (thread.IsExternalAudience) {
          try {
            await this.AgentExtensionRegistry.DispatchEvent(
              principal,
              descriptors,
              {
                EventName: 'ExternalAudienceDetected',
                ThreadID: thread.ID,
                MessageID: msg.ID,
                OccurredAt: new Date().toISOString(),
              },
              tools,
            );
          } catch (err) {
            recordFailure(
              `extension event 'ExternalAudienceDetected' failed on message '${msg.ID}' thread '${thread.ID}'`,
              err,
            );
          }
        }
      }
    }

    return { Errors: errors };
  }

  /**
   * Execute compiled workflow steps (`ProviderActions`, `TriggerActions`, `TriggerAgents`) emitted
   * by matched deterministic rules under strict loop-prevention, governance ceiling, and idempotency guards.
   */
  private async executeCompiledWorkflowActions(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    channelType: MJInboxChannelTypeEntity,
    channelDriver: BaseInboxChannelProvider | null,
    thread: MJInboxThreadEntity,
    msg: MJInboxMessageEntity,
    channelKind: MJInboxMessageEntity['SourceChannelKind'],
    ruleOutcome: InboxRuleEvaluationResult,
    resolvedPolicy: ResolvedInboxPolicyResult,
    threadIsSharedNonOwner: boolean = false,
    abortSignal?: AbortSignal,
  ): Promise<{
    ExecutedActions: InboxExecutedAutomationSummary[];
    NextAutomationKeys: string[] | null;
    ExpectedAutomationKeys: string[];
    CompletedAutomationKeys: string[];
    PersistenceFailed: boolean;
    TransientPreEffectFailure: boolean;
    PendingReleaseKeys: string[];
    PendingReleaseTokens: Record<string, string>;
    Aborted: boolean;
  }> {
    const hasSteps =
      ruleOutcome.ProviderActions.length > 0 ||
      ruleOutcome.TriggerActions.length > 0 ||
      ruleOutcome.TriggerAgents.length > 0;
    if (!hasSteps) {
      return {
        ExecutedActions: [],
        NextAutomationKeys: null,
        ExpectedAutomationKeys: [],
        CompletedAutomationKeys: [],
        PersistenceFailed: false,
        TransientPreEffectFailure: false,
        PendingReleaseKeys: [],
        PendingReleaseTokens: {},
        Aborted: false,
      };
    }
    // Loop-prevention: NEVER re-trigger automations on messages authored by Agent Auto Send!
    if (msg.AuthoredBy === 'Agent Auto Send') {
      return {
        ExecutedActions: [],
        NextAutomationKeys: null,
        ExpectedAutomationKeys: [],
        CompletedAutomationKeys: [],
        PersistenceFailed: false,
        TransientPreEffectFailure: false,
        PendingReleaseKeys: [],
        PendingReleaseTokens: {},
        Aborted: false,
      };
    }
    if (!resolvedPolicy.EffectivePolicy.AllowAutoWorkflows) {
      return {
        ExecutedActions: [],
        NextAutomationKeys: null,
        ExpectedAutomationKeys: [],
        CompletedAutomationKeys: [],
        PersistenceFailed: false,
        TransientPreEffectFailure: false,
        PendingReleaseKeys: [],
        PendingReleaseTokens: {},
        Aborted: false,
      };
    }
    if (abortSignal?.aborted) {
      return {
        ExecutedActions: [],
        NextAutomationKeys: null,
        ExpectedAutomationKeys: [],
        CompletedAutomationKeys: [],
        PersistenceFailed: false,
        TransientPreEffectFailure: false,
        PendingReleaseKeys: [],
        PendingReleaseTokens: {},
        Aborted: true,
      };
    }

    let persistenceFailed = false;
    let existingKeys = ExtractExecutedAutomationKeys(msg.MetadataJSON);
    // Astra R12-M12 / Opus R12-L8: Reconcile any durably pending release keys BEFORE checking seenKeys.
    if (ExtractPendingReleaseAutomationKeys(msg.MetadataJSON).length > 0) {
      const recon = await this.reconcilePendingReleaseAutomationKeysAtomically(
        provider,
        user,
        msg,
        threadIsSharedNonOwner,
      );
      existingKeys = recon.Keys;
      if (!recon.Reconciled) {
        persistenceFailed = true;
      }
    }
    const seenKeys = new Set<string>(existingKeys.map((k) => k.toLowerCase()));
    let latestKeys = [...existingKeys];
    const executed: InboxExecutedAutomationSummary[] = [];
    const expectedAutomationKeys: string[] = [];
    const completedAutomationKeys: string[] = [];
    const pendingReleaseKeys: string[] = [];
    const pendingReleaseTokens: Record<string, string> = {};
    let keysMutated = false;
    let hadTransientPreEffectFailure = false;
    let aborted = false;
    const recordExpectedKey = (key: string): void => {
      const norm = key.toLowerCase();
      if (!expectedAutomationKeys.some((k) => k.toLowerCase() === norm)) {
        expectedAutomationKeys.push(key);
      }
    };
    const recordCompletedKey = (key: string): void => {
      const norm = key.toLowerCase();
      if (!completedAutomationKeys.some((k) => k.toLowerCase() === norm)) {
        completedAutomationKeys.push(key);
      }
    };

    // Astra R4-H8 + R5-H13 + R14-H9 + Opus R5-L1: Atomically lock + reload + reserve each automation
    // idempotency key with a unique fencing token on msg.MetadataJSON BEFORE executing external
    // side effects so concurrent workers and delayed retries never collide or duplicate side effects.
    const reserveIdempotencyKey = async (
      idemKey: string,
    ): Promise<{ Status: 'reserved' | 'already_reserved' | 'failed'; Token?: string }> => {
      const outcome = await this.reserveAutomationIdempotencyKeyAtomically(
        provider,
        user,
        msg,
        idemKey,
        threadIsSharedNonOwner,
      );
      latestKeys = outcome.Keys;
      for (const k of outcome.Keys) {
        seenKeys.add(k.toLowerCase());
      }
      if (outcome.Status === 'reserved') {
        keysMutated = true;
      } else if (outcome.Status === 'failed') {
        persistenceFailed = true;
      }
      return { Status: outcome.Status, Token: outcome.ReservationToken };
    };

    const releaseIdempotencyKeyOnPreEffectFailure = async (
      idemKey: string,
      reservationToken?: string,
    ): Promise<boolean> => {
      const releaseRes = await this.releaseAutomationIdempotencyKeyAtomically(
        provider,
        user,
        msg,
        idemKey,
        threadIsSharedNonOwner,
        reservationToken,
      );
      latestKeys = releaseRes.Keys;
      if (releaseRes.Released) {
        seenKeys.delete(idemKey.toLowerCase());
        return true;
      }
      // Astra R12-M12 / R14-H9 / Opus R12-L8: Do NOT clear seenKeys on failed release; record the
      // confirmed pre-effect failure key AND its fencing token for durable reconciliation on retry!
      const normKey = idemKey.toLowerCase();
      if (!pendingReleaseKeys.some((k) => k.toLowerCase() === normKey)) {
        pendingReleaseKeys.push(idemKey);
      }
      if (reservationToken) {
        pendingReleaseTokens[normKey] = reservationToken;
      }
      persistenceFailed = true;
      hadTransientPreEffectFailure = true;
      return false;
    };

    const providerMsgId = (msg.ProviderMessageID ?? '').trim();
    const channelCtx = this.buildChannelContext(
      provider,
      user,
      channelType,
      account,
      resolvedPolicy.EffectivePolicy.InternalDomains,
    );

    for (const spec of ruleOutcome.ProviderActions) {
      if (abortSignal?.aborted) {
        aborted = true;
        break;
      }
      if (!channelDriver || typeof channelDriver.ExecuteProviderAction !== 'function') continue;
      const descriptor = resolveDriverActionDescriptor(channelDriver, spec.ActionKey, spec.SemanticAlias);
      if (!descriptor) continue;

      const idemKey = BuildAutomationIdempotencyKey(account.ID, msg.ID, spec.RuleID, `provider:${descriptor.ActionKey}`);
      if (seenKeys.has(idemKey)) {
        recordExpectedKey(idemKey);
        continue;
      }

      const gov = EvaluateProviderActionGovernance(resolvedPolicy, descriptor, {
        IsAutonomous: true,
        ConfirmedByHuman: false,
      });
      if (!gov.Allowed) {
        executed.push({
          RuleID: spec.RuleID,
          RuleName: spec.RuleName,
          Kind: 'ProviderAction',
          Key: descriptor.ActionKey,
          Success: false,
          PropagatedToSource: false,
          ExecutedAt: new Date().toISOString(),
          ErrorMessage: gov.Reasons.join(' '),
        });
        continue;
      }

      const reserveRes = await reserveIdempotencyKey(idemKey);
      if (reserveRes.Status === 'already_reserved') {
        recordExpectedKey(idemKey);
        continue;
      }
      if (reserveRes.Status === 'failed') {
        executed.push({
          RuleID: spec.RuleID,
          RuleName: spec.RuleName,
          Kind: 'ProviderAction',
          Key: descriptor.ActionKey,
          Success: false,
          PropagatedToSource: false,
          ExecutedAt: new Date().toISOString(),
          ErrorMessage: 'Failed to persist durable idempotency reservation before executing provider action.',
        });
        continue;
      }
      // Astra R12-M14: If cancelled strictly BEFORE dispatch starts, release the unstarted reservation and stop.
      if (abortSignal?.aborted) {
        await releaseIdempotencyKeyOnPreEffectFailure(idemKey, reserveRes.Token);
        aborted = true;
        break;
      }

      recordExpectedKey(idemKey);
      try {
        const res = await channelDriver.ExecuteProviderAction(channelCtx, {
          ActionKey: descriptor.ActionKey,
          ThreadProviderID: thread.ProviderThreadID,
          ProviderMessageIDs: providerMsgId ? [providerMsgId] : [],
          SourceChannelKind: channelKind,
          Params: spec.Params,
          MetadataJSON: msg.MetadataJSON,
        });
        recordCompletedKey(idemKey);
        executed.push({
          RuleID: spec.RuleID,
          RuleName: spec.RuleName,
          Kind: 'ProviderAction',
          Key: descriptor.ActionKey,
          Success: res.Success,
          PropagatedToSource: res.PropagatedToSource,
          ExecutedAt: new Date().toISOString(),
          ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
        });
      } catch (err) {
        recordCompletedKey(idemKey);
        executed.push({
          RuleID: spec.RuleID,
          RuleName: spec.RuleName,
          Kind: 'ProviderAction',
          Key: descriptor.ActionKey,
          Success: false,
          PropagatedToSource: false,
          ExecutedAt: new Date().toISOString(),
          ErrorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    }

    for (const trig of ruleOutcome.TriggerActions) {
      if (aborted || abortSignal?.aborted) {
        aborted = true;
        break;
      }
      const idemKey = BuildAutomationIdempotencyKey(account.ID, msg.ID, trig.RuleID, `action:${trig.ActionID}`);
      if (seenKeys.has(idemKey)) {
        recordExpectedKey(idemKey);
        continue;
      }
      const reserveRes = await reserveIdempotencyKey(idemKey);
      if (reserveRes.Status === 'already_reserved') {
        recordExpectedKey(idemKey);
        continue;
      }
      if (reserveRes.Status === 'failed') {
        executed.push({
          RuleID: trig.RuleID,
          RuleName: trig.RuleName,
          Kind: 'MJAction',
          Key: trig.ActionID,
          Success: false,
          ExecutedAt: new Date().toISOString(),
          ErrorMessage: 'Failed to persist durable idempotency reservation before executing MJ Action.',
        });
        continue;
      }
      if (abortSignal?.aborted) {
        await releaseIdempotencyKeyOnPreEffectFailure(idemKey, reserveRes.Token);
        aborted = true;
        break;
      }
      const res = await this.workflowExecutor.RunAction({
        Provider: provider,
        User: user,
        ActionID: trig.ActionID,
        ThreadID: thread.ID,
        MessageID: msg.ID,
        AccountID: account.ID,
        AbortSignal: abortSignal,
      });
      if (!res.Success && res.PreEffectFailure) {
        const released = await releaseIdempotencyKeyOnPreEffectFailure(idemKey, reserveRes.Token);
        if (res.TransientPreEffectFailure && released && !seenKeys.has(idemKey.toLowerCase())) {
          hadTransientPreEffectFailure = true;
        }
      } else {
        recordExpectedKey(idemKey);
        recordCompletedKey(idemKey);
      }
      executed.push({
        RuleID: trig.RuleID,
        RuleName: trig.RuleName,
        Kind: 'MJAction',
        Key: trig.ActionID,
        Success: res.Success,
        ExecutedAt: new Date().toISOString(),
        ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
      });
      if (!res.Success && abortSignal?.aborted) {
        aborted = true;
        break;
      }
    }

    for (const trig of ruleOutcome.TriggerAgents) {
      if (aborted || abortSignal?.aborted) {
        aborted = true;
        break;
      }
      const idemKey = BuildAutomationIdempotencyKey(account.ID, msg.ID, trig.RuleID, `agent:${trig.AgentID}`);
      if (seenKeys.has(idemKey)) {
        recordExpectedKey(idemKey);
        continue;
      }
      const agentCheck = IsWorkflowAgentAllowed(resolvedPolicy, trig.AgentID);
      if (!agentCheck.Allowed) {
        executed.push({
          RuleID: trig.RuleID,
          RuleName: trig.RuleName,
          Kind: 'FlowAgent',
          Key: trig.AgentID,
          Success: false,
          ExecutedAt: new Date().toISOString(),
          ErrorMessage: agentCheck.Reason,
        });
        continue;
      }
      const reserveRes = await reserveIdempotencyKey(idemKey);
      if (reserveRes.Status === 'already_reserved') {
        recordExpectedKey(idemKey);
        continue;
      }
      if (reserveRes.Status === 'failed') {
        executed.push({
          RuleID: trig.RuleID,
          RuleName: trig.RuleName,
          Kind: 'FlowAgent',
          Key: trig.AgentID,
          Success: false,
          ExecutedAt: new Date().toISOString(),
          ErrorMessage: 'Failed to persist durable idempotency reservation before executing Flow Agent.',
        });
        continue;
      }
      if (abortSignal?.aborted) {
        await releaseIdempotencyKeyOnPreEffectFailure(idemKey, reserveRes.Token);
        aborted = true;
        break;
      }
      const res = await this.workflowExecutor.RunAgent({
        Provider: provider,
        User: user,
        AgentID: trig.AgentID,
        ThreadID: thread.ID,
        MessageID: msg.ID,
        AccountID: account.ID,
        AbortSignal: abortSignal,
      });
      if (!res.Success && res.PreEffectFailure) {
        const released = await releaseIdempotencyKeyOnPreEffectFailure(idemKey, reserveRes.Token);
        if (res.TransientPreEffectFailure && released && !seenKeys.has(idemKey.toLowerCase())) {
          hadTransientPreEffectFailure = true;
        }
      } else {
        recordExpectedKey(idemKey);
        recordCompletedKey(idemKey);
      }
      executed.push({
        RuleID: trig.RuleID,
        RuleName: trig.RuleName,
        Kind: 'FlowAgent',
        Key: trig.AgentID,
        Success: res.Success,
        ExecutedAt: new Date().toISOString(),
        ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
      });
      if (!res.Success && abortSignal?.aborted) {
        aborted = true;
        break;
      }
    }

    return {
      ExecutedActions: executed,
      NextAutomationKeys: keysMutated ? latestKeys : null,
      ExpectedAutomationKeys: expectedAutomationKeys,
      CompletedAutomationKeys: completedAutomationKeys,
      PersistenceFailed: persistenceFailed,
      TransientPreEffectFailure: hadTransientPreEffectFailure,
      PendingReleaseKeys: pendingReleaseKeys,
      PendingReleaseTokens: pendingReleaseTokens,
      Aborted: aborted,
    };
  }

  private buildPrincipalScopedTools(provider: IMetadataProvider, user: UserInfo): PrincipalScopedInboxTools {
    return {
      ProposeDraft: async (threadId: string, bodyPlainText: string) => {
        const access = await this.LoadAccessibleThread(provider, user, threadId);
        if (!access) throw new Error('Thread not found.');
        const thread = access.Thread;
        const [threadMessages, account, resolvedPolicy] = await Promise.all([
          this.loadThreadMessages(provider, user, thread.ID, access.IsSharedGrant),
          this.loadAccount(provider, user, thread.AccountID),
          LoadAndResolveEffectiveInboxPolicy(provider, user),
        ]);
        const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
        const effectiveInternalDomains = ResolveEffectiveInternalDomains(
          resolvedPolicy.EffectivePolicy.InternalDomains,
          account?.AddressOrHandle,
          { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
        );
        const fallbackAudience = BuildCanonicalReplyAudience(
          threadMessages,
          'Reply',
          account?.AddressOrHandle ?? user.Email,
          [],
          effectiveInternalDomains,
        );
        const canonicalAudience = await this.resolveNonFatalDraftAudience(
          provider,
          user,
          account,
          channelType,
          NormalizeThreadProviderTarget(thread.ProviderThreadID),
          threadMessages,
          'Reply',
          fallbackAudience,
          effectiveInternalDomains,
        );
        const draft = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
        draft.ThreadID = thread.ID;
        draft.AccountID = thread.AccountID;
        draft.OwnerUserID = user.ID;
        draft.ProviderMessageID = `ext-draft-${randomUUID()}`;
        draft.Direction = 'Outbound';
        // Preserve intended reply kind on drafts instead of collapsing to 'Draft' (N-7).
        draft.MessageKind = 'Reply';
        draft.SourceChannelKind = ResolveSourceChannelKind({
          ThreadMessages: threadMessages,
          ThreadProviderID: thread.ProviderThreadID,
          ChannelType: channelType,
        });
        draft.SenderName = ResolveOutboundSenderDisplayName(account, user);
        draft.SenderAddress = account?.AddressOrHandle ?? user.Email;
        draft.AuthoredBy = 'Agent Draft Unedited';
        draft.RecipientsJSON = JSON.stringify(canonicalAudience);
        draft.Subject = TruncateToEntityFieldMaxLength(
          provider,
          'MJ: Inbox Messages',
          'Subject',
          NormalizeCanonicalText(`Re: ${thread.Subject ?? ''}`),
          DEFAULT_INBOX_SUBJECT_MAX_LENGTH,
        );
        draft.BodyPlainText = NormalizeCanonicalText(bodyPlainText);
        draft.SentAt = null;
        draft.ReceivedAt = new Date();
        draft.IsDraft = true;
        draft.IsRead = true;
        draft.OutboxState = 'None';
        const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => draft.Save());
        if (!saved) {
          throw new Error(draft.LatestResult?.CompleteMessage ?? 'Failed to save extension draft.');
        }
        return { DraftMessageID: draft.ID };
      },
      ApplyTag: async (threadId: string, tagName: string) => {
        await this.ApplyNativeTags(provider, user, threadId, [tagName]);
      },
      SnoozeThread: async (threadId: string, untilIso: string) => {
        const snoozeValidation = ParseAndValidateSnoozeUntil(untilIso);
        if (!snoozeValidation.Success || !snoozeValidation.Date) {
          throw new Error(snoozeValidation.ErrorMessage ?? 'Invalid SnoozedUntil timestamp.');
        }
        const access = await this.LoadAccessibleThread(provider, user, threadId);
        if (!access) throw new Error('Thread not found.');
        const thread = access.Thread;
        const saved = await this.saveThreadForIngestion(
          provider,
          user,
          thread,
          isSharedNonOwnerThread(thread, user.ID, access.IsSharedGrant),
          {
            Status: 'Snoozed',
            IsArchived: false,
            SnoozedUntil: snoozeValidation.Date,
          },
        );
        if (!saved.Success) {
          throw new Error(saved.ErrorMessage ?? 'Failed to snooze thread.');
        }
      },
    };
  }

  private async claimAndDispatchMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    now: Date,
    approvedByHuman: boolean,
    beforeDispatch?: (
      claimedMsg: MJInboxMessageEntity,
      liveThread: MJInboxThreadEntity,
      isSharedGrant: boolean,
    ) => Promise<{ Ok: boolean; ErrorMessage?: string }>,
  ): Promise<{ Dispatched: boolean; OutboxState: MJInboxMessageEntity['OutboxState']; ProviderMessageID?: string; AudienceHash?: string; ErrorMessage?: string }> {
    return withMessageLock(messageId, () =>
      this.claimAndDispatchMessageInner(provider, user, messageId, now, approvedByHuman, beforeDispatch),
    );
  }

  private async claimAndDispatchMessageInner(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    now: Date,
    approvedByHuman: boolean,
    beforeDispatch?: (
      claimedMsg: MJInboxMessageEntity,
      liveThread: MJInboxThreadEntity,
      isSharedGrant: boolean,
    ) => Promise<{ Ok: boolean; ErrorMessage?: string }>,
  ): Promise<{ Dispatched: boolean; OutboxState: MJInboxMessageEntity['OutboxState']; ProviderMessageID?: string; AudienceHash?: string; ErrorMessage?: string }> {
    const expectedState: MJInboxMessageEntity['OutboxState'] = approvedByHuman ? 'Pending Approval' : 'Queued Undo';
    const msg = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
    if (!msg) {
      const cancelledForRevoke = await this.cancelOwnedMessageIfGrantRevoked(provider, user, messageId, expectedState);
      if (cancelledForRevoke) {
        return {
          Dispatched: false,
          OutboxState: 'Cancelled',
          ErrorMessage: 'Caller lost send grant on account before dispatch.',
        };
      }
      return { Dispatched: false, OutboxState: 'None', ErrorMessage: 'Message not found.' };
    }
    if (msg.OutboxState !== expectedState) {
      return { Dispatched: false, OutboxState: msg.OutboxState };
    }
    if (!approvedByHuman && msg.OutboxSendsAt && new Date(msg.OutboxSendsAt).getTime() > now.getTime()) {
      return { Dispatched: false, OutboxState: msg.OutboxState };
    }

    const account = await this.loadAccount(provider, user, msg.AccountID);
    const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
    if (!account || !channelType) {
      return { Dispatched: false, OutboxState: msg.OutboxState, ErrorMessage: 'Account or channel type unavailable at dispatch.' };
    }
    if (!account.IsActive || !channelType.IsActive) {
      await this.cancelLoadedMessage(msg, 'Account or channel type is inactive at dispatch.');
      return { Dispatched: false, OutboxState: 'Cancelled', ErrorMessage: 'Account or channel type is inactive at dispatch.' };
    }
    if (!this.canSendFromAccount(user, account)) {
      await this.cancelLoadedMessage(msg, 'Caller lost send grant on account before dispatch.');
      return { Dispatched: false, OutboxState: 'Cancelled', ErrorMessage: 'Caller lost send grant on account before dispatch.' };
    }

    // Re-evaluate monotonic governance + live thread target + live conversation audience + AudienceHash
    // right before dispatch to defeat direct CRUD tampering, policy tightening, thread redirection,
    // or participant additions during the grace or approval window.
    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const threadAccess = await this.LoadAccessibleThread(provider, user, msg.ThreadID, true);
    const thread = threadAccess?.Thread ?? null;
    if (!thread) {
      await this.cancelLoadedMessage(msg, 'Dispatch blocked: target Inbox thread is missing or inaccessible at dispatch.');
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: 'Dispatch blocked: target Inbox thread is missing or inaccessible at dispatch.',
      };
    }
    if (!UUIDsEqual(thread.AccountID, msg.AccountID)) {
      await this.cancelLoadedMessage(msg, 'Dispatch blocked: target Inbox thread account does not match message account.');
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: 'Dispatch blocked: target Inbox thread account does not match message account.',
      };
    }
    const isSharedGrant = Boolean(threadAccess?.IsSharedGrant);
    const threadMessagesRes = await this.loadThreadMessagesWithStatus(
      provider,
      user,
      thread.ID,
      isSharedGrant,
      true,
    );
    if (!threadMessagesRes.Success) {
      const reason = 'Dispatch blocked: unable to load complete thread history for audience verification.';
      await this.cancelLoadedMessage(msg, reason);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: reason,
      };
    }
    const threadMessages = threadMessagesRes.Messages;
    const threadProviderId = NormalizeThreadProviderTarget(thread.ProviderThreadID);
    const boundTarget = parseBoundThreadProviderIdFromMetadata(msg.MetadataJSON);
    if (!boundTarget.Valid) {
      await this.cancelLoadedMessage(msg, 'Dispatch blocked: stored boundThreadProviderId metadata is malformed.');
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: 'Dispatch blocked: stored boundThreadProviderId metadata is malformed.',
      };
    }
    if (!approvedByHuman && !boundTarget.Present) {
      await this.cancelLoadedMessage(msg, 'Dispatch blocked: queued message is missing boundThreadProviderId metadata.');
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: 'Dispatch blocked: queued message is missing boundThreadProviderId metadata.',
      };
    }
    if (boundTarget.Present && boundTarget.Value !== threadProviderId) {
      const reason =
        `Dispatch blocked: thread provider target changed after queuing ` +
        `(expected '${boundTarget.Value ?? 'new-thread'}', live '${threadProviderId ?? 'new-thread'}').`;
      await this.cancelLoadedMessage(msg, reason);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: reason,
      };
    }
    const boundSourceCheck = verifyBoundReplySourceAgainstThread(msg, thread, threadMessages, this.hmacSecret);
    if (boundSourceCheck.Valid === false) {
      await this.cancelLoadedMessage(msg, boundSourceCheck.Reason);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: boundSourceCheck.Reason,
      };
    }
    const composeTarget = parseComposeTargetFromMetadata(msg.MetadataJSON);
    const calendarResponse = parseCalendarResponseFromMetadata(msg.MetadataJSON);
    const parsedAttachments = parseOutboundAttachmentsStrict(msg.MetadataJSON);
    if (parsedAttachments.Valid === false) {
      const reason = `Dispatch blocked: stored outboundAttachments metadata is malformed (${parsedAttachments.ErrorMessage}).`;
      await this.cancelLoadedMessage(msg, reason);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: reason,
      };
    }
    const pendingAttachments = parsedAttachments.Attachments;
    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const effectiveInternalDomains = ResolveEffectiveInternalDomains(
      resolvedPolicy.EffectivePolicy.InternalDomains,
      account.AddressOrHandle,
      { LockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier },
    );
    const channelCtx = this.buildChannelContext(
      provider,
      user,
      channelType,
      account,
      effectiveInternalDomains,
      resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier,
    );

    const rawRecipients = parseRecipientsStrict(msg.RecipientsJSON);
    const storedExplicitAdditions = parseExplicitAddedRecipientsFromMetadata(msg.MetadataJSON);
    const audienceRes = await this.resolveAuthoritativeAudience({
      provider,
      user,
      account,
      channelType,
      driver,
      orgInternalDomains: resolvedPolicy.EffectivePolicy.InternalDomains,
      internalDomainsLockedByLowerTier: resolvedPolicy.EffectivePolicy.InternalDomainsLockedByLowerTier,
      threadProviderId,
      messageKind: msg.MessageKind,
      threadMessages,
      callerRecipients: rawRecipients,
      requestedOverrideRecipients: storedExplicitAdditions,
      explicitAddedRecipients: storedExplicitAdditions.length > 0 ? storedExplicitAdditions : undefined,
      hasExpectedAudienceHash: true,
      useCanonicalReplyFallback: false,
      composeTarget,
      mode: 'dispatch',
    });
    if (audienceRes.Ok === false) {
      await this.cancelLoadedMessage(msg, `Dispatch blocked: ${audienceRes.ErrorMessage}`);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: `Dispatch blocked: ${audienceRes.ErrorMessage}`,
      };
    }
    const classified = audienceRes.Recipients;
    const hasExternal = audienceRes.HasExternalRecipient;
    const liveAudienceHash = audienceRes.AudienceHash;

    let dispatchValidation: InboxOutboundValidationResult = { Valid: true };
    try {
      if (typeof driver.ValidateOutboundDispatch === 'function') {
        dispatchValidation = await driver.ValidateOutboundDispatch(channelCtx, {
          ThreadProviderID: threadProviderId,
          MessageKind: msg.MessageKind,
          Recipients: classified,
          ComposeTarget: composeTarget,
          CalendarResponse: calendarResponse,
          Attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.cancelLoadedMessage(msg, `Dispatch blocked: ${reason}`);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        AudienceHash: liveAudienceHash,
        ErrorMessage: `Dispatch blocked: ${reason}`,
      };
    }
    if (!dispatchValidation.Valid) {
      const reason = dispatchValidation.ErrorMessage || 'Outbound operation is not supported by this channel.';
      await this.cancelLoadedMessage(msg, `Dispatch blocked: ${reason}`);
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        AudienceHash: liveAudienceHash,
        ErrorMessage: `Dispatch blocked: ${reason}`,
      };
    }

    // Backward-compatible de-escalation shim: if a queued/approved message was hashed before
    // InternalDomains was configured (acknowledging the exact same recipient roster as all-external,
    // the strictest state), allow strict de-escalation without cancelling legitimate queued/approved sends.
    // Escalation (internal -> external) or any address/role change STILL fails closed immediately.
    const audienceHashValid = Boolean(
      msg.AudienceHash &&
        (VerifyAudienceHash(classified, msg.AudienceHash, this.hmacSecret) ||
          VerifyAudienceHash(
            classified.map((r) => ({ ...r, IsExternal: true })),
            msg.AudienceHash,
            this.hmacSecret,
          )),
    );
    if (!audienceHashValid) {
      await this.cancelLoadedMessage(msg, 'Dispatch blocked: AudienceHash missing or does not match current recipients.');
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        AudienceHash: liveAudienceHash,
        ErrorMessage: 'Dispatch blocked: AudienceHash missing or does not match current recipients.',
      };
    }

    // If a human explicitly authorized sending an agent-created draft (SendAuthorizedByUserID),
    // treat dispatch as human-authorized while preserving InitiatedByAgentRunID for audit (N-7).
    const isAgentSend =
      !msg.SendAuthorizedByUserID &&
      (msg.AuthoredBy === 'Agent Auto Send' || Boolean(msg.InitiatedByAgentRunID));
    if (
      !isAgentSend &&
      !approvedByHuman &&
      hasExternal &&
      resolvedPolicy.EffectivePolicy.RequireExternalSendConfirm &&
      !msg.ExternalAcknowledged
    ) {
      await this.cancelLoadedMessage(
        msg,
        'Dispatch blocked: external recipient(s) detected at dispatch without ExternalAcknowledged.',
      );
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: 'Dispatch blocked: external recipient(s) detected at dispatch without ExternalAcknowledged.',
      };
    }
    const checkAndClaim = async (): Promise<{
      Claimed: boolean;
      Decision?: ReturnType<typeof EvaluateSendGovernance>;
      OutboxState?: MJInboxMessageEntity['OutboxState'];
      ErrorMessage?: string;
    }> => {
      let recentAgentSends = 0;
      if (isAgentSend && !approvedByHuman) {
        const countRes = await this.countAgentSendsLastHour(provider, user, {
          IncludeInFlight: false,
          ExcludeMessageID: msg.ID,
        });
        if (!countRes.Success) {
          return {
            Claimed: false,
            OutboxState: msg.OutboxState,
            ErrorMessage: `Dispatch deferred: unable to verify hourly agent send cap (${countRes.ErrorMessage ?? 'unknown error'}).`,
          };
        }
        recentAgentSends = countRes.Count ?? 0;
      }
      const decision = EvaluateSendGovernance(
        resolvedPolicy,
        account.ChannelTypeID,
        hasExternal,
        recentAgentSends,
        isAgentSend && !approvedByHuman,
      );

      if (!decision.ChannelAllowed || (!approvedByHuman && isAgentSend && !decision.AllowedToSend)) {
        msg.GovernanceDecisionJSON = JSON.stringify(decision);
        await this.cancelLoadedMessage(msg, `Dispatch blocked by re-evaluated governance policy: ${decision.Reasons.join(' ')}`);
        return {
          Claimed: false,
          OutboxState: 'Cancelled',
          ErrorMessage: `Dispatch blocked by re-evaluated governance policy: ${decision.Reasons.join(' ')}`,
        };
      }

      // Atomic conditional DB claim -> 'Sending' BEFORE consuming approval or invoking driver (F-1, F-4).
      const claimed = await this.atomicallyClaimMessageForSend(provider, user, msg, expectedState);
      if (!claimed) {
        return { Claimed: false, OutboxState: msg.OutboxState };
      }
      return { Claimed: true, Decision: decision };
    };

    // Lock order invariant: per-message lock (held by caller) -> per-user agent-send lock.
    // SendOrReply acquires only agent-send:<userId>, so this cannot deadlock.
    // Single-process lock only — see note on messageLocks regarding multi-replica MJAPI deployments.
    const claimResult =
      isAgentSend && !approvedByHuman
        ? await withMessageLock(`agent-send:${user.ID}`, checkAndClaim)
        : await checkAndClaim();

    if (!claimResult.Claimed || !claimResult.Decision) {
      return {
        Dispatched: false,
        OutboxState: claimResult.OutboxState ?? msg.OutboxState,
        ErrorMessage: claimResult.ErrorMessage,
      };
    }
    const decision = claimResult.Decision;

    if (beforeDispatch) {
      const gate = await beforeDispatch(msg, thread, isSharedGrant);
      if (!gate.Ok) {
        const reason = gate.ErrorMessage ?? 'Pre-dispatch approval gate rejected send.';
        await this.cancelLoadedMessage(msg, reason);
        return { Dispatched: false, OutboxState: 'Cancelled', ErrorMessage: reason };
      }
    }

    let receipt;
    try {
      receipt = await driver.DispatchMessage(channelCtx, {
        ThreadProviderID: threadProviderId,
        ReplyToProviderMessageID: boundSourceCheck.BoundSource?.ProviderMessageID ?? null,
        MessageKind: msg.MessageKind,
        Recipients: classified,
        Subject: msg.Subject ?? '',
        BodyPlainText: msg.BodyPlainText ?? '',
        BodyHTML: msg.BodyHTML,
        Attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        ComposeTarget: composeTarget,
        CalendarResponse: calendarResponse,
        CorrelationThreadID: msg.ThreadID,
        CorrelationMessageID: msg.ID,
        ExpectedAudienceHash: msg.AudienceHash,
        ExplicitAddedRecipients: storedExplicitAdditions,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      // R5-M11: A last-moment provider write-boundary audience mismatch cancels cleanly and
      // returns the fresh AudienceHash so the client enters immediate refusal-recovery instead of
      // stranding the message as an unrecoverable Failed row.
      if (err instanceof InboxAudienceMismatchError) {
        await this.cancelLoadedMessage(msg, errorMessage);
        return {
          Dispatched: false,
          OutboxState: 'Cancelled',
          AudienceHash: err.CurrentAudienceHash ?? liveAudienceHash,
          ErrorMessage: errorMessage,
        };
      }
      const failureKind: InboxDispatchFailureKind =
        err instanceof InboxChannelError
          ? err.FailureKind
          : ClassifyProviderFailureKind(errorMessage);
      const existingDecision = parseJsonObject(msg.GovernanceDecisionJSON);
      msg.OutboxState = 'Failed';
      msg.IsDraft = false;
      msg.OutboxError = `[${failureKind.toUpperCase()}] ${errorMessage}`;
      msg.GovernanceDecisionJSON = JSON.stringify({
        ...existingDecision,
        DispatchFailureKind: failureKind,
        DispatchFailedAt: new Date().toISOString(),
      });
      const failSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
      if (!failSaved) {
        LogError(
          `InboxService failed to persist OutboxState='Failed' on message '${msg.ID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
      return { Dispatched: false, OutboxState: 'Failed', ErrorMessage: errorMessage };
    }

    msg.ProviderMessageID = receipt.ProviderMessageID;
    if (receipt.InternetMessageID || pendingAttachments.length > 0) {
      msg.MetadataJSON = stripOutboundAttachmentsFromMetadata(
        receipt.InternetMessageID
          ? MergeInboxMetadataJson(msg.MetadataJSON, { internetMessageId: receipt.InternetMessageID })
          : msg.MetadataJSON,
      );
    }
    const parsedSentAt = receipt.SentAt ? new Date(receipt.SentAt) : new Date();
    const sentAt = Number.isNaN(parsedSentAt.getTime()) ? new Date() : parsedSentAt;
    msg.OutboxState = 'Sent';
    msg.IsDraft = false;
    msg.SentAt = sentAt;
    msg.ReceivedAt = sentAt;
    msg.OutboxError = null;
    msg.ExternalAcknowledged = msg.ExternalAcknowledged || approvedByHuman;
    msg.GovernanceDecisionJSON = JSON.stringify(decision);

    const sentSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
    if (!sentSaved) {
      // Ambiguous post-dispatch persistence failure: keep row in 'Sending' (NEVER revert to
      // 'Queued Undo') so it is never automatically re-dispatched (F-1).
      const saveErr = msg.LatestResult?.CompleteMessage ?? 'unknown error';
      msg.OutboxState = 'Sending';
      msg.OutboxError = `Ambiguous post-dispatch persistence failure (${receipt.ProviderMessageID}): ${saveErr}`;
      LogError(
        `InboxService ambiguous dispatch: driver sent '${receipt.ProviderMessageID}' for message '${msg.ID}', leaving row in Sending: ${saveErr}`,
      );
      return {
        Dispatched: false,
        OutboxState: 'Sending',
        ErrorMessage: `Driver dispatched message (${receipt.ProviderMessageID}), but failed to update OutboxState: ${saveErr}`,
      };
    }
    if (thread) {
      await this.reconcileThreadAfterDispatch(
        provider,
        user,
        thread,
        receipt.ProviderThreadID,
        hasExternal,
        sentAt,
        isSharedGrant || account.AccountScope === 'Org Shared',
        msg.Subject,
        msg.BodyPlainText,
      );
    }
    return { Dispatched: true, OutboxState: 'Sent', ProviderMessageID: receipt.ProviderMessageID };
  }

  private async saveAgentApprovalOrPlainDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    activeThread: MJInboxThreadEntity,
    isSharedAccount: boolean,
    recipients: ReadonlyArray<InboxRecipient>,
    reasons: ReadonlyArray<string>,
    audienceHash: string,
    trustedAgentId: string | null,
    trustedAgentRunId: string | null,
    boundReplySource: BoundReplySource | null,
    replySourceMessage: MJInboxMessageEntity | null,
  ): Promise<InboxSendOutcome> {
    const projectedSource =
      replySourceMessage && isSharedAccount
        ? await this.projectEntityForCaller(provider, user, 'MJ: Inbox Messages', replySourceMessage)
        : replySourceMessage;
    const replySourcePreview: ApprovalReplySourcePreview | null = projectedSource
      ? {
          SenderName: projectedSource.SenderName ?? null,
          SenderAddress: projectedSource.SenderAddress ?? null,
          Subject: projectedSource.Subject ?? null,
          BodyPreview: NormalizeCanonicalText(projectedSource.BodyPlainText ?? '').slice(
            0,
            APPROVAL_BODY_PREVIEW_MAX_LENGTH,
          ),
        }
      : null;

    const parsedAttachments = parseOutboundAttachmentsStrict(msg.MetadataJSON);
    if (parsedAttachments.Valid === false) {
      return {
        Success: false,
        ThreadID: activeThread.ID,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: `Stored outboundAttachments metadata is malformed (${parsedAttachments.ErrorMessage}).`,
      };
    }

    const approvalResult = await this.createApprovalRequest(
      provider,
      user,
      msg.ID,
      msg.Subject ?? '',
      msg.BodyPlainText ?? '',
      recipients,
      reasons,
      trustedAgentId,
      trustedAgentRunId,
      {
        MessageKind: msg.MessageKind,
        ComposeTarget: parseComposeTargetFromMetadata(msg.MetadataJSON),
        CalendarResponse: parseCalendarResponseFromMetadata(msg.MetadataJSON),
        ThreadProviderID: activeThread.ProviderThreadID,
        ReplySource: boundReplySource,
        Attachments: parsedAttachments.Attachments,
      },
      replySourcePreview,
    );

    msg.AuthoredBy = 'Agent Draft Unedited';
    msg.IsDraft = true;

    // Never mark Pending Approval without a real persisted MJ: AI Agent Requests record!
    if (!approvalResult.ApprovalRequestID) {
      msg.OutboxState = 'None';
      msg.ApprovalRequestID = null;
      const draftSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
      if (!draftSaved) {
        const saveErr = msg.LatestResult?.CompleteMessage ?? 'unknown error';
        LogError(`InboxService failed to save plain-draft fallback: ${saveErr}`);
        return {
          Success: false,
          ThreadID: activeThread.ID,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: `Could not create approval request (${approvalResult.ErrorMessage ?? 'missing trusted AgentID'}) AND failed to save plain draft: ${saveErr}`,
        };
      }
      return {
        Success: false,
        ThreadID: activeThread.ID,
        MessageID: msg.ID,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: `Could not create approval request (${approvalResult.ErrorMessage ?? 'missing trusted AgentID'}). Saved as plain draft instead.`,
      };
    }

    msg.OutboxState = 'Pending Approval';
    msg.ApprovalRequestID = approvalResult.ApprovalRequestID;
    const pendingSaved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
    if (!pendingSaved) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save pending-approval draft.',
      };
    }
    return {
      Success: true,
      ThreadID: activeThread.ID,
      MessageID: msg.ID,
      OutboxState: 'Pending Approval',
      AudienceHash: audienceHash,
      ApprovalRequestID: approvalResult.ApprovalRequestID,
    };
  }

  private async reconcileThreadAfterDispatch(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    receiptProviderThreadId: string | null | undefined,
    hasExternal: boolean,
    sentAt: Date,
    isSharedAccount: boolean,
    dispatchedSubject: string | null | undefined,
    dispatchedBodyPlainText: string | null | undefined,
  ): Promise<void> {
    const dispatchFields: InboxThreadDispatchFields = {
      ReceiptProviderThreadId: receiptProviderThreadId,
      HasExternal: hasExternal,
      SentAt: sentAt,
      Subject: formatThreadSubject(provider, dispatchedSubject),
      Snippet: formatThreadSnippet(provider, dispatchedBodyPlainText),
    };

    if (isSharedAccount || (thread.OwnerUserID && !UUIDsEqual(thread.OwnerUserID, user.ID))) {
      const outcome = await RunInInboxServerWriteScope(undefined, ['MJ: Inbox Threads'], () =>
        StampRecordAsSystem<MJInboxThreadEntity>({
          EntityName: 'MJ: Inbox Threads',
          Key: thread.PrimaryKey,
          Provider: provider,
          Caller: user,
          Apply: (record) => {
            applyDispatchFieldsToThread(record, dispatchFields);
          },
        }),
      );
      if (outcome !== 'Stamped') {
        LogError(`InboxService failed to reconcile shared thread '${thread.ID}' after dispatch: ${outcome}`);
      }
      return;
    }

    applyDispatchFieldsToThread(thread, dispatchFields);
    const saved = await RunInInboxServerWriteScope(
      thread.ContextCurrentUser?.ID ?? user.ID,
      ['MJ: Inbox Threads'],
      () => thread.Save(),
    );
    if (!saved) {
      LogError(
        `InboxService failed to reconcile thread '${thread.ID}' after dispatch: ${thread.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }

  private async saveThreadForIngestion(
    provider: IMetadataProvider,
    user: UserInfo,
    thread: MJInboxThreadEntity,
    isSharedNonOwner: boolean,
    patch: InboxThreadIngestionPatch,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (isSharedNonOwner) {
      const outcome = await RunInInboxServerWriteScope(undefined, ['MJ: Inbox Threads'], () =>
        StampRecordAsSystem<MJInboxThreadEntity>({
          EntityName: 'MJ: Inbox Threads',
          Key: thread.PrimaryKey,
          Provider: provider,
          Caller: user,
          Apply: (record) => {
            applyThreadIngestionPatch(record, patch);
          },
        }),
      );
      if (outcome !== 'Stamped') {
        return { Success: false, ErrorMessage: `StampRecordAsSystem returned '${outcome}'.` };
      }
      applyThreadIngestionPatch(thread, patch);
      return { Success: true };
    }
    applyThreadIngestionPatch(thread, patch);
    const saved = await RunInInboxServerWriteScope(
      thread.ContextCurrentUser?.ID ?? user.ID,
      ['MJ: Inbox Threads'],
      () => thread.Save(),
    );
    return saved
      ? { Success: true }
      : { Success: false, ErrorMessage: thread.LatestResult?.CompleteMessage ?? 'unknown error' };
  }

  private buildChannelContext(
    provider: IMetadataProvider,
    user: UserInfo,
    channelType: MJInboxChannelTypeEntity,
    account: MJInboxAccountEntity,
    internalDomains?: ReadonlyArray<string>,
    internalDomainsLockedByLowerTier?: boolean,
    maxSyncLookbackDays?: number,
  ): InboxChannelProviderContext {
    return {
      Provider: provider,
      Principal: CreatePrincipalContext(user),
      ChannelType: channelType,
      Account: account,
      HmacSecret: this.hmacSecret,
      InternalDomains: ResolveEffectiveInternalDomains(internalDomains ?? [], account.AddressOrHandle, {
        LockedByLowerTier: internalDomainsLockedByLowerTier,
      }),
      ...(typeof maxSyncLookbackDays === 'number' ? { MaxSyncLookbackDays: maxSyncLookbackDays } : {}),
    };
  }

  private canSendFromAccount(user: UserInfo, account: MJInboxAccountEntity): boolean {
    return canUserAccessInboxAccount(user, account);
  }

  /**
   * Resolves the strictest active `MJ: AI Agent User Policies` ceiling across the agent's
   * `BaseAgentID` inheritance chain for `(trustedAgentId, user.ID)` so `EmailChannelMode`
   * (`DraftOnly` / `Disabled`) and `RequireApprovalForExternalComms` are enforced server-side
   * inside `SendOrReply` — not merely by prompt instruction.
   */
  private async resolveAgentUserSendPolicyCeiling(
    provider: IMetadataProvider,
    user: UserInfo,
    trustedAgentId: string,
  ): Promise<
    | { Status: 'found'; Policy: MJAIAgentUserPolicyEntity }
    | { Status: 'none'; Policy: null }
    | { Status: 'error'; ErrorMessage: string }
  > {
    if (!provider.EntityByName?.('MJ: AI Agent User Policies')) {
      return { Status: 'none', Policy: null };
    }
    const maxInheritanceHops = 5; // matches MJ BaseAgentID prototype inheritance MaxDepth = 5
    const chainIds: string[] = [trustedAgentId];
    const visited = new UUIDSet(chainIds);
    if (provider.EntityByName?.('MJ: AI Agents')) {
      const rv = RunView.FromMetadataProvider(provider);
      let cursorId: string | null = trustedAgentId;
      for (let hop = 0; hop < maxInheritanceHops && cursorId; hop++) {
        const res = await rv.RunView<{ ID: string; BaseAgentID?: string | null }>(
          {
            EntityName: 'MJ: AI Agents',
            Fields: ['ID', 'BaseAgentID'],
            ExtraFilter: `ID = '${EscapeSQLString(cursorId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
          },
          user,
        );
        if (!res.Success) {
          return { Status: 'error', ErrorMessage: res.ErrorMessage ?? 'Failed loading agent inheritance chain.' };
        }
        const parentId = res.Results[0]?.BaseAgentID?.trim() || null;
        if (!parentId || visited.Has(parentId)) break;
        visited.Add(parentId);
        chainIds.unshift(parentId);
        cursorId = parentId;
      }
    }

    try {
      const lookups = await Promise.all(
        chainIds.map((id) =>
          AgentUserPolicyEngine.Instance.ResolvePolicyForAgentAndUser(id, user.ID, user, {
            provider,
            forceRefresh: true,
          }),
        ),
      );
      const policies: MJAIAgentUserPolicyEntity[] = [];
      for (const lookup of lookups) {
        if (lookup.status === 'error') {
          return { Status: 'error', ErrorMessage: lookup.errorMessage ?? 'Policy lookup failed.' };
        }
        if (lookup.status === 'found' && lookup.policy) {
          policies.push(lookup.policy);
        }
      }
      if (policies.length === 0) {
        return { Status: 'none', Policy: null };
      }
      const intersected = AgentUserPolicyEngine.Instance.IntersectPolicies(policies);
      return intersected ? { Status: 'found', Policy: intersected } : { Status: 'none', Policy: null };
    } catch (err) {
      return { Status: 'error', ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Public thread-level Layer 2 binding gate check for action handlers that inspect a thread
   * before mutating or categorizing it.
   */
  public async CheckThreadAgentBinding(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
  ): Promise<
    | { Status: 'not_found' }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'ok'; Thread: MJInboxThreadEntity; IsSharedGrant: boolean }
  > {
    const gated = await this.loadThreadWithAgentBinding(provider, user, threadId, trustedAgentId);
    if (gated.Status !== 'ok') {
      return gated;
    }
    return { Status: 'ok', Thread: gated.Thread, IsSharedGrant: gated.IsSharedGrant };
  }

  private async loadThreadWithAgentBinding(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
    bypassCache: boolean = false,
  ): Promise<
    | { Status: 'not_found' }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'ok'; Thread: MJInboxThreadEntity; IsSharedGrant: boolean; Account: MJInboxAccountEntity | null }
  > {
    try {
      const access = await this.LoadAccessibleThread(provider, user, threadId, bypassCache);
      if (!access) {
        return { Status: 'not_found' };
      }
      const account = await this.loadAccount(provider, user, access.Thread.AccountID);
      if (trustedAgentId && trustedAgentId.trim()) {
        if (!account) {
          return { Status: 'not_found' };
        }
        const gate = await EvaluateSingleInboxAccountBinding(provider, user, account, trustedAgentId);
        if (gate.Allowed === false) {
          return { Status: 'not_bound', Denial: gate.Denial };
        }
      }
      return { Status: 'ok', Thread: access.Thread, IsSharedGrant: access.IsSharedGrant, Account: account };
    } catch (err) {
      if (err instanceof AgentInboxBindingError) {
        return { Status: 'not_bound', Denial: err.Denial };
      }
      throw err;
    }
  }

  private async evaluateAgentListScope(
    provider: IMetadataProvider,
    user: UserInfo,
    trustedAgentId: string | null | undefined,
    requestedAccountId: string | undefined,
  ): Promise<
    | { Status: 'ok'; AllowedAccountIDs: UUIDSet | null }
    | { Status: 'empty' }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
  > {
    const normalizedAgent = trustedAgentId?.trim() || null;
    if (!normalizedAgent) {
      return { Status: 'ok', AllowedAccountIDs: null };
    }
    try {
      const resolved = await ResolveAgentAccessibleInboxAccounts(provider, user, normalizedAgent);
      if (requestedAccountId) {
        const unboundMatch: UnboundInboxAccountHint | undefined = resolved.UnboundConnectedAccounts.find((h) =>
          UUIDsEqual(h.AccountID, requestedAccountId),
        );
        if (unboundMatch) {
          return { Status: 'not_bound', Denial: BuildAgentBindingDenial(normalizedAgent, [unboundMatch]) };
        }
        if (!resolved.AccessibleAccountIDs.Has(requestedAccountId)) {
          const directAccount = await this.loadAccount(provider, user, requestedAccountId);
          if (directAccount && directAccount.UserConnectedAccountID) {
            const gate = await EvaluateSingleInboxAccountBinding(provider, user, directAccount, normalizedAgent);
            if (gate.Allowed === false) {
              return { Status: 'not_bound', Denial: gate.Denial };
            }
          }
          return { Status: 'empty' };
        }
        return { Status: 'ok', AllowedAccountIDs: new UUIDSet([requestedAccountId]) };
      }
      if (resolved.FailClosedAllConnectedUnbound && resolved.BindingDenial) {
        return { Status: 'not_bound', Denial: resolved.BindingDenial };
      }
      if (resolved.AccessibleAccountIDs.Size === 0) {
        return { Status: 'empty' };
      }
      return { Status: 'ok', AllowedAccountIDs: resolved.AccessibleAccountIDs };
    } catch (err) {
      if (err instanceof AgentInboxBindingError) {
        return { Status: 'not_bound', Denial: err.Denial };
      }
      throw err;
    }
  }

  private async verifyAndFilterLinksForCaller(
    provider: IMetadataProvider,
    user: UserInfo,
    links: ReadonlyArray<MJInboxEntityLinkEntity>,
    canReadLinkDisplayName: boolean,
    resolver?: DeterministicT0Resolver,
    sharedVerifyCache: InboxFrontDoorVerifyCache = new Map(),
    messages?: ReadonlyMap<string, MJInboxMessageEntity>,
  ): Promise<
    Array<{ Link: MJInboxEntityLinkEntity; VerifiedDisplayName: string | null; Allowed: boolean; Mention?: InboxMentionPresentation }>
  > {
    const principal = CreatePrincipalContext(user);
    const eligibleLinks = links.filter((link) => {
      if (IsSemanticLink(link)) return !!messages && !!link.MessageID && UUIDsEqual(link.ResolvedForUserID, user.ID) &&
        link.LinkKind === 'Inline T0' && (link.State === 'Active' || link.State === 'Confirmed');
      const isSnapshot = link.LinkKind === 'Shared Snapshot';
      return isSnapshot || UUIDsEqual(link.ResolvedForUserID, user.ID);
    });
    const getVerified = (entityId: string, recordId: string) => {
      const key = `${entityId.trim().toLowerCase()}|${recordId.trim().toLowerCase()}`;
      let pending = sharedVerifyCache.get(key);
      if (!pending) {
        pending = resolver
          ? resolver.VerifyLiveRecordAccess(provider, principal, entityId, recordId)
          : this.ResolveEntityHovercard(provider, user, entityId, recordId);
        sharedVerifyCache.set(key, pending);
      }
      return pending;
    };
    const resolvedAccess = await Promise.all(
      eligibleLinks.map(async link => {
        if (!IsSemanticLink(link)) return getVerified(link.TargetEntityID, link.TargetRecordID);
        return this.verifySingleSemanticOccurrence(provider, user, link, messages?.get(link.MessageID!.toLowerCase())?.BodyPlainText);
      }),
    );
    const out: Array<{
      Link: MJInboxEntityLinkEntity;
      VerifiedDisplayName: string | null;
      Allowed: boolean;
      Mention?: InboxMentionPresentation;
    }> = [];
    for (let i = 0; i < eligibleLinks.length; i++) {
      const link = eligibleLinks[i]!;
      const access = resolvedAccess[i];
      if (!access) continue;
      const isSnapshot = link.LinkKind === 'Shared Snapshot';
      if (isSnapshot && !access.Allowed) {
        continue;
      }
      const resolvedLabel = access.ResolvedName ?? null;
      const verifiedDisplayName =
        canReadLinkDisplayName && access.Allowed && resolvedLabel
          ? TruncateToEntityFieldMaxLength(
              provider,
              'MJ: Inbox Entity Links',
              'TargetDisplayName',
              resolvedLabel,
              DEFAULT_LINK_DISPLAY_NAME_MAX_LENGTH,
            )
          : null;
      out.push({ Link: link, VerifiedDisplayName: verifiedDisplayName, Allowed: access.Allowed,
        Mention: 'Mention' in access ? access.Mention : undefined });
    }
    return out;
  }

  private async loadConfiguredT0ResolverTargets(
    provider: IMetadataProvider,
    user: UserInfo,
  ) {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<MJInboxEntityResolverEntity>(
        {
          EntityName: 'MJ: Inbox Entity Resolvers',
          ExtraFilter: 'IsEnabled = 1',
          OrderBy: 'Priority ASC',
          ResultType: 'entity_object',
        },
        user,
      );
      if (!res.Success) return [];
      const targets = [];
      for (const r of res.Results) {
        if (r.DriverClass === 'DeterministicT0' || !r.DriverClass) {
          targets.push(...ParseResolverTargets(r.ConfigurationJSON));
        }
      }
      return targets;
    } catch {
      return [];
    }
  }

  private async loadAccount(provider: IMetadataProvider, user: UserInfo, accountId: string): Promise<MJInboxAccountEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxAccountEntity>(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${EscapeSQLString(accountId)}'`, MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    if (res.Success && res.Results.length > 0) {
      return res.Results[0];
    }
    // Grant-checked server path for Org Shared / Native Virtual accounts hidden by owner-only UI RLS (F-8).
    const systemUser = await this.resolveSystemUser(provider, user);
    const sysRes = await rv.RunView<MJInboxAccountEntity>(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${EscapeSQLString(accountId)}'`, MaxRows: 1, ResultType: 'entity_object' },
      systemUser,
    );
    if (!sysRes.Success || sysRes.Results.length === 0) {
      return null;
    }
    const candidate = sysRes.Results[0];
    if (candidate.AccountScope !== 'Org Shared' || !this.canSendFromAccount(user, candidate)) {
      return null;
    }
    return candidate;
  }

  private async loadAuthorizedSharedAccounts(
    provider: IMetadataProvider,
    user: UserInfo,
    includeInactive: boolean = false,
  ): Promise<MJInboxAccountEntity[]> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const filter = includeInactive
      ? `AccountScope = 'Org Shared'`
      : `AccountScope = 'Org Shared' AND IsActive = 1`;
    const res = await rv.RunView<MJInboxAccountEntity>(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: filter, ResultType: 'entity_object' },
      systemUser,
    );
    if (!res.Success) {
      return [];
    }
    return res.Results.filter((acct) => this.canSendFromAccount(user, acct));
  }

  private async loadSharedAccountPartition(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ AuthorizedIDs: string[]; UnauthorizedIDs: string[]; AllIDs: string[] }> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxAccountEntity>(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `AccountScope = 'Org Shared'`, ResultType: 'entity_object' },
      systemUser,
    );
    if (!res.Success) {
      return { AuthorizedIDs: [], UnauthorizedIDs: [], AllIDs: [] };
    }
    const authorized: string[] = [];
    const unauthorized: string[] = [];
    const all: string[] = [];
    for (const acct of res.Results) {
      all.push(acct.ID);
      if (this.canSendFromAccount(user, acct)) {
        authorized.push(acct.ID);
      } else {
        unauthorized.push(acct.ID);
      }
    }
    return { AuthorizedIDs: authorized, UnauthorizedIDs: unauthorized, AllIDs: all };
  }

  private buildOwnNonSharedVisibilityClause(
    userId: string,
    excludeSharedAccountIds: ReadonlyArray<string>,
  ): string {
    const base = `OwnerUserID = '${EscapeSQLString(userId)}'`;
    if (excludeSharedAccountIds.length === 0) {
      return base;
    }
    const inList = excludeSharedAccountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    return `(${base} AND AccountID NOT IN (${inList}))`;
  }

  private async findSearchMatchedThreadIds(
    provider: IMetadataProvider,
    user: UserInfo,
    partition: { AuthorizedIDs: string[]; UnauthorizedIDs: string[]; AllIDs: string[] },
    sharedSet: UUIDSet,
    msgLikeParts: ReadonlyArray<string>,
    filterAccountId?: string,
    agentAllowedIds?: UUIDSet | null,
  ): Promise<Set<string>> {
    const matched = new Set<string>();
    if (msgLikeParts.length === 0) {
      return matched;
    }
    const msgPredicate = `(${msgLikeParts.join(' OR ')})`;
    const rv = RunView.FromMetadataProvider(provider);
    const runOwn = !filterAccountId || !sharedSet.Has(filterAccountId);
    const allowedSharedIds = agentAllowedIds
      ? partition.AuthorizedIDs.filter((id) => agentAllowedIds.Has(id))
      : partition.AuthorizedIDs;
    const runShared = filterAccountId ? sharedSet.Has(filterAccountId) : allowedSharedIds.length > 0;

    if (runOwn) {
      const ownParts = [this.buildOwnNonSharedVisibilityClause(user.ID, partition.AllIDs), msgPredicate];
      if (filterAccountId) {
        ownParts.push(`AccountID = '${EscapeSQLString(filterAccountId)}'`);
      } else if (agentAllowedIds && agentAllowedIds.Size > 0) {
        ownParts.push(`AccountID IN (${[...agentAllowedIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
      }
      const res = await rv.RunView<{ ThreadID: string }>(
        { EntityName: 'MJ: Inbox Messages', Fields: ['ThreadID'], ExtraFilter: ownParts.join(' AND '), ResultType: 'simple' },
        user,
      );
      if (res.Success) {
        for (const m of res.Results) {
          if (m.ThreadID) matched.add(m.ThreadID);
        }
      }
    }

    if (runShared) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedScope = filterAccountId
        ? `AccountID = '${EscapeSQLString(filterAccountId)}'`
        : `AccountID IN (${allowedSharedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
      const res = await rv.RunView<{ ThreadID: string; IsDraft?: boolean; OwnerUserID?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ThreadID', 'IsDraft', 'OwnerUserID'],
          ExtraFilter: `${sharedScope} AND (IsDraft = 0 OR OwnerUserID = '${EscapeSQLString(user.ID)}') AND ${msgPredicate}`,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (res.Success) {
        for (const m of res.Results) {
          if (m.IsDraft && (!m.OwnerUserID || !UUIDsEqual(m.OwnerUserID, user.ID))) continue;
          if (m.ThreadID) matched.add(m.ThreadID);
        }
      }
    }

    return matched;
  }

  private async queryPartitionedThreads(
    provider: IMetadataProvider,
    user: UserInfo,
    partition: { AuthorizedIDs: string[]; UnauthorizedIDs: string[]; AllIDs: string[] },
    sharedSet: UUIDSet,
    commonClauses: ReadonlyArray<string>,
    filterAccountId: string | undefined,
    limit: number,
    startRow: number = 0,
    orderBy: string = 'LastMessageAt DESC',
    deniedReadFields: ReadonlySet<string> = new Set(),
  ): Promise<{ Threads: MJInboxThreadEntity[]; TotalCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const runOwn = !filterAccountId || !sharedSet.Has(filterAccountId);
    const runShared = filterAccountId ? sharedSet.Has(filterAccountId) : partition.AuthorizedIDs.length > 0;
    const fetchLimit = Math.max(1, startRow + limit);

    let ownRows: MJInboxThreadEntity[] = [];
    let ownTotal = 0;
    if (runOwn) {
      const clauses = [this.buildOwnNonSharedVisibilityClause(user.ID, partition.AllIDs), ...commonClauses];
      if (filterAccountId) clauses.push(`AccountID = '${EscapeSQLString(filterAccountId)}'`);
      const res = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: clauses.join(' AND '),
          OrderBy: orderBy,
          MaxRows: fetchLimit,
          ResultType: 'entity_object',
        },
        user,
      );
      if (res.Success) {
        ownRows = res.Results;
        ownTotal = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= res.Results.length
          ? res.TotalRowCount
          : res.Results.length;
      }
    }

    let sharedRows: MJInboxThreadEntity[] = [];
    let sharedTotal = 0;
    if (runShared) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedScope = filterAccountId
        ? `AccountID = '${EscapeSQLString(filterAccountId)}'`
        : `AccountID IN (${partition.AuthorizedIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
      const res = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: [sharedScope, ...commonClauses].join(' AND '),
          OrderBy: orderBy,
          MaxRows: fetchLimit,
          ResultType: 'entity_object',
        },
        systemUser,
      );
      if (res.Success) {
        sharedRows = await Promise.all(
          res.Results.map((row) => this.projectEntityForCaller(provider, user, 'MJ: Inbox Threads', row)),
        );
        sharedTotal = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= res.Results.length
          ? res.TotalRowCount
          : res.Results.length;
      }
    }

    const nowMs = Date.now();
    const merged = [...ownRows, ...sharedRows].map((row) => {
      if (isExpiredSnoozedThread(row, nowMs)) {
        row.Status = 'Open';
        row.SnoozedUntil = null;
      }
      return row;
    });
    sortMergedThreadsByOrderBy(merged, orderBy, deniedReadFields);
    return { Threads: merged.slice(startRow, startRow + limit), TotalCount: ownTotal + sharedTotal };
  }

  private async loadActivePersonalAccountIdsForSemanticSearch(
    provider: IMetadataProvider,
    user: UserInfo,
    sharedSet: UUIDSet,
    inactiveAccountIds: UUIDSet,
    agentAllowedIds: UUIDSet | null,
    filterAccountId?: string,
  ): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; AccountScope?: string }>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID', 'AccountScope'],
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success) return [];
    const out: string[] = [];
    for (const row of res.Results) {
      if (!row.ID || sharedSet.Has(row.ID)) continue;
      if (row.AccountScope === 'Org Shared') continue;
      if (inactiveAccountIds.Has(row.ID)) continue;
      if (agentAllowedIds && !agentAllowedIds.Has(row.ID)) continue;
      if (filterAccountId && !UUIDsEqual(row.ID, filterAccountId)) continue;
      out.push(row.ID);
    }
    return out;
  }

  private async verifyLiveSemanticHitMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    hitMessageIds: ReadonlyArray<string>,
    semanticHits: ReadonlyArray<InboxSemanticSearchHit>,
    allowedAccountIdSet: UUIDSet,
    sharedSet: UUIDSet,
    eligibility: { CanReadMessageContent: boolean; CanReadAttachmentContent: boolean } = {
      CanReadMessageContent: true,
      CanReadAttachmentContent: true,
    },
  ): Promise<string[]> {
    if (hitMessageIds.length === 0 || allowedAccountIdSet.Size === 0) return [];
    const rv = RunView.FromMetadataProvider(provider);
    const inList = hitMessageIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const verifiedThreadIds: string[] = [];
    const verifiedSeen = new Set<string>();
    // Pre-index eligible message hits and attachment hits separately into O(1) lookup structures (no nested UUIDsEqual scan).
    const verifiedMessageHitsByTuple = new Map<string, Set<string>>();
    const verifiedAttachmentHitsByTuple = new Map<
      string,
      Array<{ AttachmentID: string; SegmentIndex: number; VectorID: string }>
    >();
    const callerIdLower = user.ID.trim().toLowerCase();
    for (const hit of semanticHits) {
      if (!hit.RecordID || !hit.ThreadID || !hit.AccountID) continue;
      if (!allowedAccountIdSet.Has(hit.AccountID)) continue;
      const isAttachmentHit = hit.EntityName === 'MJ: Inbox Message Attachments';
      if (isAttachmentHit ? !eligibility.CanReadAttachmentContent : !eligibility.CanReadMessageContent) {
        continue;
      }
      const isSharedHit = sharedSet.Has(hit.AccountID);
      if (!isSharedHit && hit.OwnerUserID && hit.OwnerUserID.trim().toLowerCase() !== callerIdLower) {
        continue;
      }
      const tupleKey = `${hit.RecordID.trim().toLowerCase()}|${hit.ThreadID.trim().toLowerCase()}|${hit.AccountID.trim().toLowerCase()}`;
      const hitVidLower = hit.VectorID?.trim().toLowerCase() ?? '';
      if (isAttachmentHit) {
        // Require explicit AttachmentID and valid non-negative integer SegmentIndex (no wildcard acceptance, R2-H6).
        const attIdLower = hit.AttachmentID?.trim().toLowerCase() ?? '';
        const segIdx =
          typeof hit.SegmentIndex === 'number' && Number.isInteger(hit.SegmentIndex) && hit.SegmentIndex >= 0
            ? hit.SegmentIndex
            : -1;
        if (!attIdLower || segIdx < 0) continue;
        const expectedAtts = verifiedAttachmentHitsByTuple.get(tupleKey) ?? [];
        expectedAtts.push({ AttachmentID: attIdLower, SegmentIndex: segIdx, VectorID: hitVidLower });
        verifiedAttachmentHitsByTuple.set(tupleKey, expectedAtts);
      } else {
        const msgVids = verifiedMessageHitsByTuple.get(tupleKey) ?? new Set<string>();
        msgVids.add(hitVidLower);
        verifiedMessageHitsByTuple.set(tupleKey, msgVids);
      }
    }

    const extractLiveInventory = (
      metadataJson: string | null | undefined,
    ): {
      Attachments: Map<string, string>;
      IndexedVectorIds: Set<string>;
      PendingDeletionVectorIds: Set<string>;
      HasAuthoritativeInventory: boolean;
    } => {
      const attMap = new Map<string, string>();
      const indexedSet = new Set<string>(ExtractIndexedVectorIdsFromMetadata(metadataJson).map((v) => v.toLowerCase()));
      const pendingSet = new Set<string>(ExtractPendingDeletionVectorIdsFromMetadata(metadataJson));
      let hasAuthoritativeInventory = false;
      if (!metadataJson || !metadataJson.trim()) {
        return {
          Attachments: attMap,
          IndexedVectorIds: indexedSet,
          PendingDeletionVectorIds: pendingSet,
          HasAuthoritativeInventory: false,
        };
      }
      try {
        const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          hasAuthoritativeInventory =
            Object.prototype.hasOwnProperty.call(parsed, 'indexedVectorIds') &&
            Array.isArray(parsed['indexedVectorIds']);
          const rawAttachments = parsed['attachments'];
          if (Array.isArray(rawAttachments)) {
            for (let i = 0; i < rawAttachments.length; i++) {
              const item = rawAttachments[i];
              if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
              const a = item as Record<string, unknown>;
              const canonId = CanonicalInboxAttachmentId(a, i);
              const extractedText =
                typeof a['ExtractedText'] === 'string'
                  ? a['ExtractedText'].trim()
                  : typeof a['extractedText'] === 'string'
                    ? a['extractedText'].trim()
                    : typeof a['text'] === 'string'
                      ? a['text'].trim()
                      : '';
              attMap.set(canonId, extractedText);
            }
          }
        }
      } catch {
        return {
          Attachments: attMap,
          IndexedVectorIds: indexedSet,
          PendingDeletionVectorIds: pendingSet,
          HasAuthoritativeInventory: false,
        };
      }
      return {
        Attachments: attMap,
        IndexedVectorIds: indexedSet,
        PendingDeletionVectorIds: pendingSet,
        HasAuthoritativeInventory: hasAuthoritativeInventory,
      };
    };

    const verifyRows = async (
      rows: ReadonlyArray<{
        ID?: string;
        ThreadID?: string;
        AccountID?: string;
        OwnerUserID?: string;
        IsDraft?: boolean;
        MetadataJSON?: string | null;
      }>,
    ): Promise<void> => {
      for (const row of rows) {
        if (!row.ID || !row.ThreadID || !row.AccountID) continue;
        if (!allowedAccountIdSet.Has(row.AccountID)) continue;
        const isSharedAccount = sharedSet.Has(row.AccountID);
        // Never allow another user's unsent draft to surface via semantic search on shared accounts (R3-H1).
        if (row.IsDraft && (!row.OwnerUserID || !UUIDsEqual(row.OwnerUserID, user.ID))) {
          continue;
        }
        if (!isSharedAccount && (!row.OwnerUserID || !UUIDsEqual(row.OwnerUserID, user.ID))) {
          continue;
        }
        const rowIdLower = row.ID.trim().toLowerCase();
        const tupleKey = `${rowIdLower}|${row.ThreadID.trim().toLowerCase()}|${row.AccountID.trim().toLowerCase()}`;
        const {
          Attachments: liveAtts,
          IndexedVectorIds: liveIndexedVids,
          PendingDeletionVectorIds: pendingDeletionVids,
          HasAuthoritativeInventory: hasAuthoritativeInventory,
        } = extractLiveInventory(row.MetadataJSON);

        let matchesMessage = false;
        const msgHitVids = verifiedMessageHitsByTuple.get(tupleKey);
        if (msgHitVids && msgHitVids.size > 0) {
          for (const hitVid of msgHitVids) {
            if (hitVid && pendingDeletionVids.has(hitVid)) continue;
            if (hasAuthoritativeInventory) {
              // R2-H6 & R3-C1: Authoritative empty indexedVectorIds: [] rejects ALL hits; non-empty requires exact match!
              if (hitVid) {
                if (liveIndexedVids.has(hitVid)) {
                  matchesMessage = true;
                  break;
                }
              } else {
                const anyActiveMsgVid = Array.from(liveIndexedVids).some((v) => {
                  const p = ParseInboxMessageVectorID(v);
                  return Boolean(p && p.MessageID === rowIdLower);
                });
                if (anyActiveMsgVid) {
                  matchesMessage = true;
                  break;
                }
              }
            } else {
              // Legacy row without authoritative indexedVectorIds property: accept unless explicitly pending deletion.
              if (!pendingDeletionVids.has(FormatInboxMessageVectorID(row.ID).toLowerCase())) {
                matchesMessage = true;
                break;
              }
            }
          }
        }

        let matchesAttachment = false;
        const expectedAtts = verifiedAttachmentHitsByTuple.get(tupleKey);
        if (expectedAtts && expectedAtts.length > 0 && liveAtts.size > 0) {
          for (const exp of expectedAtts) {
            const expAttId = exp.AttachmentID;
            const expSeg = exp.SegmentIndex;
            const hitVid = exp.VectorID;
            if (!liveAtts.has(expAttId) || !Number.isInteger(expSeg) || expSeg < 0) continue;
            if (hitVid && pendingDeletionVids.has(hitVid)) continue;
            const expectedSegVid = FormatInboxAttachmentSegmentVectorID(row.ID, expAttId, expSeg).toLowerCase();
            const expectedBaseVid = FormatInboxAttachmentVectorID(row.ID, expAttId).toLowerCase();
            if (pendingDeletionVids.has(expectedSegVid) || (expSeg === 0 && pendingDeletionVids.has(expectedBaseVid))) {
              if (!hitVid || hitVid === expectedSegVid || hitVid === expectedBaseVid) {
                continue;
              }
            }
            if (hasAuthoritativeInventory) {
              // R2-H6: Explicit empty indexedVectorIds: [] MUST NEVER fall back to legacy text heuristic!
              if (liveIndexedVids.size === 0) continue;
              if (hitVid) {
                if (!liveIndexedVids.has(hitVid)) continue;
                const parsedHit = ParseInboxAttachmentSegmentVectorID(hitVid);
                if (
                  hitVid === expectedSegVid ||
                  (expSeg === 0 && hitVid === expectedBaseVid) ||
                  (parsedHit &&
                    parsedHit.MessageID === rowIdLower &&
                    parsedHit.AttachmentID === expAttId &&
                    parsedHit.SegmentIndex === expSeg)
                ) {
                  matchesAttachment = true;
                  break;
                }
              } else {
                const matchingLive = Array.from(liveIndexedVids).some((v) => {
                  if (v === expectedSegVid || (expSeg === 0 && v === expectedBaseVid)) return true;
                  const p = ParseInboxAttachmentSegmentVectorID(v);
                  return Boolean(p && p.MessageID === rowIdLower && p.AttachmentID === expAttId && p.SegmentIndex === expSeg);
                });
                if (matchingLive) {
                  matchesAttachment = true;
                  break;
                }
              }
            } else {
              // True legacy row without indexedVectorIds key
              const liveText = liveAtts.get(expAttId) ?? '';
              const liveSegCount = liveText ? (await SegmentInboxAttachmentText(liveText, expAttId)).length : 0;
              if (liveSegCount > 0 && expSeg < liveSegCount) {
                matchesAttachment = true;
                break;
              }
            }
          }
        }
        if (!matchesMessage && !matchesAttachment) continue;
        const tidLower = row.ThreadID.trim().toLowerCase();
        if (!verifiedSeen.has(tidLower)) {
          verifiedSeen.add(tidLower);
          verifiedThreadIds.push(row.ThreadID);
        }
      }
    };

    // Live caller-scoped existence, ownership, attachment-asset & routing-tuple verification on MJ: Inbox Messages (R2-H6).
    const ownRes = await rv.RunView<{
      ID: string;
      ThreadID: string;
      AccountID: string;
      OwnerUserID?: string;
      IsDraft?: boolean;
      MetadataJSON?: string | null;
    }>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID IN (${inList})`,
        Fields: ['ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'IsDraft', 'MetadataJSON'],
        ResultType: 'simple',
      },
      user,
    );
    if (ownRes.Success && Array.isArray(ownRes.Results)) {
      await verifyRows(ownRes.Results);
    }

    const sharedAccountIds = Array.from(allowedAccountIdSet).filter((id) => sharedSet.Has(id));
    if (sharedAccountIds.length > 0) {
      const sysUser = await this.resolveSystemUser(provider, user);
      const sharedIn = sharedAccountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const sharedRes = await rv.RunView<{
        ID: string;
        ThreadID: string;
        AccountID: string;
        OwnerUserID?: string;
        IsDraft?: boolean;
        MetadataJSON?: string | null;
      }>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ID IN (${inList}) AND AccountID IN (${sharedIn})`,
          Fields: ['ID', 'ThreadID', 'AccountID', 'OwnerUserID', 'IsDraft', 'MetadataJSON'],
          ResultType: 'simple',
        },
        sysUser,
      );
      if (sharedRes.Success && Array.isArray(sharedRes.Results)) {
        await verifyRows(sharedRes.Results);
      }
    }
    return verifiedThreadIds;
  }

  private async verifyExclusivePersonalOwnershipForVectorDelete(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId?: string,
    threadId?: string,
  ): Promise<boolean> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      let accountId: string | null = null;
      let ownerUserId: string | null = null;
      if (messageId) {
        const res = await rv.RunView<{ OwnerUserID?: string; AccountID?: string }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
            Fields: ['OwnerUserID', 'AccountID'],
            MaxRows: 1,
            ResultType: 'simple',
          },
          user,
        );
        if (!res.Success || !res.Results?.[0]) return false;
        ownerUserId = res.Results[0].OwnerUserID ?? null;
        accountId = res.Results[0].AccountID ?? null;
      } else if (threadId) {
        const res = await rv.RunView<{ OwnerUserID?: string; AccountID?: string }>(
          {
            EntityName: 'MJ: Inbox Threads',
            ExtraFilter: `ID = '${EscapeSQLString(threadId)}'`,
            Fields: ['OwnerUserID', 'AccountID'],
            MaxRows: 1,
            ResultType: 'simple',
          },
          user,
        );
        if (!res.Success || !res.Results?.[0]) return false;
        ownerUserId = res.Results[0].OwnerUserID ?? null;
        accountId = res.Results[0].AccountID ?? null;
      }
      // Require positively resolved personal account owned exclusively by user (R2-M11).
      if (!ownerUserId || !UUIDsEqual(ownerUserId, user.ID) || !accountId) {
        return false;
      }
      const acct = await this.loadAccount(provider, user, accountId);
      if (!acct) {
        return false;
      }
      // Positively establish exclusive Personal account scope — unclassified/shared scopes fail closed (R2-M11).
      if (acct.AccountScope !== 'Personal') {
        return false;
      }
      if (!acct.OwnerUserID || !UUIDsEqual(acct.OwnerUserID, user.ID)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Captures durable vector/content/backing-store inventory AND transitions active vectors into
   * pendingDeletionVectorIds from ONE authoritative per-message snapshot, failing closed on lookup
   * errors and returning CapturedAtGeneration to exclude concurrent restored versions (R8-H3).
   */
  private async captureAndMarkExplicitRevocationAssets(
    provider: IMetadataProvider,
    user: UserInfo,
    messageIds: ReadonlyArray<string>,
    preCaptureGenOverride?: number,
  ): Promise<{
    Success: boolean;
    VectorIDs: string[];
    ContentItemIDs: string[];
    VectorDatabaseByVectorId: Record<string, InboxVectorDatabaseRef>;
    CapturedAtGeneration: number;
    ErrorMessage?: string;
  }> {
    const semSvc = GetInboxSemanticVectorService();
    // R8-H3: Establish monotonic generation boundary BEFORE async capture (honoring caller's earlier pre-query boundary!)
    const preCaptureGen = preCaptureGenOverride !== undefined ? preCaptureGenOverride : semSvc.GetCurrentGenerationClock();
    if (messageIds.length === 0 || !provider.EntityByName('MJ: Inbox Messages')) {
      return {
        Success: true,
        VectorIDs: [],
        ContentItemIDs: [],
        VectorDatabaseByVectorId: {},
        CapturedAtGeneration: preCaptureGen,
      };
    }
    const vectorIds = new Set<string>();
    const contentItemIds = new Set<string>();
    const vectorDbByVid: Record<string, InboxVectorDatabaseRef> = {};
    let maxDurableGen = 0;
    const errors: string[] = [];

    for (const mid of messageIds) {
      let meta: string | null = null;
      let msgEnt: MJInboxMessageEntity | null = null;
      try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID?: string; MetadataJSON?: string | null }>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ID = '${EscapeSQLString(mid)}'`,
            Fields: ['ID', 'MetadataJSON'],
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'simple',
          },
          user,
        );
        if (!res.Success) {
          errors.push(res.ErrorMessage || `Failed querying durable vector inventory for message '${mid}' (R8-H3).`);
          continue;
        }
        if (res.Results?.[0]) {
          meta = res.Results[0].MetadataJSON ?? null;
        }
        if (typeof provider.GetEntityObject === 'function') {
          try {
            const loadedEnt = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
            if (await loadedEnt.Load(mid)) {
              msgEnt = loadedEnt;
              if (loadedEnt.MetadataJSON !== undefined) {
                meta = loadedEnt.MetadataJSON ?? meta;
              }
            }
          } catch {
            // Authoritative RunView snapshot already succeeded; GetEntityObject is best-effort for pending transition.
          }
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        continue;
      }

      const activeVids = ExtractIndexedVectorIdsFromMetadata(meta);
      const pendingVids = ExtractPendingDeletionVectorIdsFromMetadata(meta);
      const genMap = ExtractIndexedVectorGenerationsFromMetadata(meta);
      for (const g of Object.values(genMap)) {
        if (typeof g === 'number' && Number.isFinite(g) && g > maxDurableGen) {
          maxDurableGen = g;
        }
      }
      for (const v of activeVids) vectorIds.add(v);
      for (const v of pendingVids) vectorIds.add(v);
      for (const cid of ExtractIndexedContentItemIdsFromMetadata(meta)) contentItemIds.add(cid);
      for (const [vid, ref] of Object.entries(ExtractVectorDatabaseByVectorIdFromMetadata(meta))) {
        vectorDbByVid[vid] = ref;
      }

      if (msgEnt && activeVids.length > 0) {
        try {
          const movedOk = await this.persistMessageMetadataJson(
            provider,
            user,
            msgEnt,
            {
              pendingDeletionVectorIds: Array.from(new Set([...pendingVids, ...activeVids])),
              indexedVectorIds: [],
            },
            false,
          );
          if (!movedOk) {
            errors.push(`Failed transitioning active vectors to pendingDeletionVectorIds on message '${mid}' (Save returned false, R8-H3).`);
          }
        } catch (transErr) {
          errors.push(
            `Failed transitioning active vectors to pendingDeletionVectorIds on message '${mid}': ${transErr instanceof Error ? transErr.message : String(transErr)} (R8-H3).`,
          );
        }
      }
    }

    semSvc.ObserveDurableGeneration(maxDurableGen);
    const captureGen = Math.max(preCaptureGen, maxDurableGen);
    if (errors.length > 0) {
      return {
        Success: false,
        VectorIDs: Array.from(vectorIds),
        ContentItemIDs: Array.from(contentItemIds),
        VectorDatabaseByVectorId: vectorDbByVid,
        CapturedAtGeneration: captureGen,
        ErrorMessage: errors.join('; '),
      };
    }
    return {
      Success: true,
      VectorIDs: Array.from(vectorIds),
      ContentItemIDs: Array.from(contentItemIds),
      VectorDatabaseByVectorId: vectorDbByVid,
      CapturedAtGeneration: captureGen,
    };
  }

  private async loadDurableThreadVectorAssetsForRevocation(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
  ): Promise<{
    Success: boolean;
    MessageIDs: string[];
    VectorIDs: string[];
    ContentItemIDs: string[];
    VectorDatabaseByVectorId: Record<string, InboxVectorDatabaseRef>;
    MaxGeneration: number;
    ErrorMessage?: string;
  }> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ ID: string; MetadataJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
          Fields: ['ID', 'MetadataJSON'],
          BypassCache: true,
          ResultType: 'simple',
        },
        user,
      );
      if (!res.Success) {
        return {
          Success: false,
          MessageIDs: [],
          VectorIDs: [],
          ContentItemIDs: [],
          VectorDatabaseByVectorId: {},
          MaxGeneration: 0,
          ErrorMessage: res.ErrorMessage || `Failed querying thread messages for revocation on thread '${threadId}' (R8-H3).`,
        };
      }
      const messageIds: string[] = [];
      const vectorIds = new Set<string>();
      const contentItemIds = new Set<string>();
      const vectorDbByVid: Record<string, InboxVectorDatabaseRef> = {};
      let maxGen = 0;
      for (const r of res.Results ?? []) {
        if (r.ID) messageIds.push(r.ID);
        for (const vid of ExtractIndexedVectorIdsFromMetadata(r.MetadataJSON)) vectorIds.add(vid);
        for (const vid of ExtractPendingDeletionVectorIdsFromMetadata(r.MetadataJSON)) vectorIds.add(vid);
        for (const cid of ExtractIndexedContentItemIdsFromMetadata(r.MetadataJSON)) contentItemIds.add(cid);
        for (const g of Object.values(ExtractIndexedVectorGenerationsFromMetadata(r.MetadataJSON))) {
          if (typeof g === 'number' && Number.isFinite(g) && g > maxGen) maxGen = g;
        }
        for (const [vid, ref] of Object.entries(ExtractVectorDatabaseByVectorIdFromMetadata(r.MetadataJSON))) {
          vectorDbByVid[vid] = ref;
        }
      }
      return {
        Success: true,
        MessageIDs: messageIds,
        VectorIDs: Array.from(vectorIds),
        ContentItemIDs: Array.from(contentItemIds),
        VectorDatabaseByVectorId: vectorDbByVid,
        MaxGeneration: maxGen,
      };
    } catch (err) {
      return {
        Success: false,
        MessageIDs: [],
        VectorIDs: [],
        ContentItemIDs: [],
        VectorDatabaseByVectorId: {},
        MaxGeneration: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async loadUserDraftStylePreferences(provider: IMetadataProvider, user: UserInfo): Promise<string> {
    if (!provider.EntityByName('MJ: User Settings')) {
      return '';
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ Value?: string | null }>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = 'inbox.draft.stylePreferences'`,
          Fields: ['Value'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (res.Success && res.Results?.[0]?.Value) {
        return res.Results[0].Value.trim();
      }
    } catch {
      // optional preference
    }
    return '';
  }

  private async retractPersonalGraphInferredEdgesForSource(
    provider: IMetadataProvider,
    user: UserInfo,
    sourceEntityId: string | null,
    sourceRecordId: string | null,
    revokedAccountId?: string | null,
    revokedGraphId?: string | null,
    reconcileLiveAccess: boolean = false,
  ): Promise<{ RetractedCount: number; Success: boolean; ErrorMessage?: string }> {
    const rv = RunView.FromMetadataProvider(provider);
    const hasAccountsEntity = Boolean(provider.EntityByName('MJ: Inbox Accounts'));
    return RetractUserGraphProvenance(provider, user, {
      SourceEntityID: sourceEntityId,
      SourceRecordID: sourceRecordId,
      RevokedAccountID: revokedAccountId ?? null,
      RevokedGraphID: revokedGraphId ?? null,
      ReconcileLiveAccess: reconcileLiveAccess,
      VerifyAccountAccessBatch: hasAccountsEntity
        ? async (accountIds) => {
            const sysUserAcct = await this.resolveSystemUser(provider, user);
            const inAccts = accountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const acctRes = await rv.RunView<MJInboxAccountEntity>(
              {
                EntityName: 'MJ: Inbox Accounts',
                ExtraFilter: `ID IN (${inAccts})`,
                ResultType: 'entity_object',
                BypassCache: true,
              },
              sysUserAcct,
            );
            if (!acctRes.Success || !Array.isArray(acctRes.Results)) {
              return {
                Success: false,
                AllowedAccountIDs: new UUIDSet(),
                ErrorMessage:
                  acctRes.ErrorMessage ||
                  'Failed querying MJ: Inbox Accounts during live graph reconciliation; deferring.',
              };
            }
            const allowed = new UUIDSet();
            for (const acctObj of acctRes.Results) {
              if (acctObj.ID && acctObj.IsActive !== false && canUserAccessInboxAccount(user, acctObj)) {
                allowed.Add(acctObj.ID);
              }
            }
            return { Success: true, AllowedAccountIDs: allowed };
          }
        : undefined,
      VerifyLiveTargetAccess: async (targetEntityId, targetRecordId) => {
        const liveAccess = await new DeterministicT0Resolver().VerifyLiveRecordAccess(
          provider,
          CreatePrincipalContext(user),
          targetEntityId,
          targetRecordId,
        );
        return {
          Allowed: liveAccess.Allowed,
          Indeterminate: liveAccess.Indeterminate,
          Reason: liveAccess.Reason,
        };
      },
    });
  }

  private async loadAccessibleAccountIdsForChannelType(
    provider: IMetadataProvider,
    user: UserInfo,
    channelTypeId: string,
    authorizedSharedIds: ReadonlyArray<string>,
  ): Promise<string[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const out = new UUIDSet();
    const ownRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID'],
        ExtraFilter: `ChannelTypeID = '${EscapeSQLString(channelTypeId)}'`,
        ResultType: 'simple',
      },
      user,
    );
    if (ownRes.Success) {
      for (const r of ownRes.Results) {
        if (r.ID) out.Add(r.ID);
      }
    }
    if (authorizedSharedIds.length > 0) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Inbox Accounts',
          Fields: ['ID'],
          ExtraFilter:
            `ChannelTypeID = '${EscapeSQLString(channelTypeId)}' AND ` +
            `ID IN (${authorizedSharedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (sharedRes.Success) {
        for (const r of sharedRes.Results) {
          if (r.ID) out.Add(r.ID);
        }
      }
    }
    return [...out];
  }

  private async findSentThreadIds(
    provider: IMetadataProvider,
    user: UserInfo,
    partition: { AuthorizedIDs: string[]; UnauthorizedIDs: string[]; AllIDs: string[] },
    sharedSet: UUIDSet,
    filterAccountId?: string,
  ): Promise<string[]> {
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Messages')) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const out = new UUIDSet();
    const sentClause = `Direction = 'Outbound' AND IsDraft = 0 AND OutboxState IN ('None', 'Sent', 'Queued Undo', 'Sending')`;
    const runOwn = !filterAccountId || !sharedSet.Has(filterAccountId);
    const runShared = filterAccountId ? sharedSet.Has(filterAccountId) : partition.AuthorizedIDs.length > 0;

    if (runOwn) {
      const parts = [this.buildOwnNonSharedVisibilityClause(user.ID, partition.AllIDs), sentClause];
      if (filterAccountId) parts.push(`AccountID = '${EscapeSQLString(filterAccountId)}'`);
      const res = await rv.RunView<{ ThreadID: string }>(
        { EntityName: 'MJ: Inbox Messages', Fields: ['ThreadID'], ExtraFilter: parts.join(' AND '), ResultType: 'simple' },
        user,
      );
      if (res.Success) {
        for (const r of res.Results) {
          if (r.ThreadID) out.Add(r.ThreadID);
        }
      }
    }

    if (runShared) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedScope = filterAccountId
        ? `AccountID = '${EscapeSQLString(filterAccountId)}'`
        : `AccountID IN (${partition.AuthorizedIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
      const res = await rv.RunView<{ ThreadID: string }>(
        { EntityName: 'MJ: Inbox Messages', Fields: ['ThreadID'], ExtraFilter: `${sharedScope} AND ${sentClause}`, ResultType: 'simple' },
        systemUser,
      );
      if (res.Success) {
        for (const r of res.Results) {
          if (r.ThreadID) out.Add(r.ThreadID);
        }
      }
    }

    return [...out];
  }

  /**
   * Batch-discover thread IDs containing >= 1 non-inline attachment across committed messages,
   * strictly enforcing entity Read permission, FLS on `AttachmentsJSON`, and own/shared account RLS.
   */
  private async findAttachmentThreadIds(
    provider: IMetadataProvider,
    user: UserInfo,
    partition: { AuthorizedIDs: string[]; UnauthorizedIDs: string[]; AllIDs: string[] },
    sharedSet: UUIDSet,
    filterAccountId?: string,
    allowedAccountIds?: ReadonlyArray<string> | null,
  ): Promise<string[]> {
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Messages')) {
      return [];
    }
    const deniedMsgFields = this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages');
    if (deniedMsgFields.has('attachmentsjson') || deniedMsgFields.has('threadid')) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const out = new UUIDSet();
    const attClause =
      `IsDraft = 0 AND (OutboxState IN ('None', 'Sent', 'Queued Undo', 'Sending') OR OutboxState IS NULL)` +
      ` AND AttachmentsJSON IS NOT NULL AND AttachmentsJSON <> '' AND AttachmentsJSON <> '[]'`;
    const runOwn = !filterAccountId || !sharedSet.Has(filterAccountId);
    const runShared = filterAccountId ? sharedSet.Has(filterAccountId) : partition.AuthorizedIDs.length > 0;

    const allowedClause =
      allowedAccountIds && allowedAccountIds.length > 0 && !filterAccountId
        ? `AccountID IN (${allowedAccountIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`
        : null;

    const collectRows = (rows: ReadonlyArray<{ ThreadID?: string | null; AttachmentsJSON?: string | null }>) => {
      for (const r of rows) {
        if (!r.ThreadID) continue;
        if (CountNonEmptyAttachments(r.AttachmentsJSON) > 0) {
          out.Add(r.ThreadID);
        }
      }
    };

    if (runOwn) {
      const parts = [this.buildOwnNonSharedVisibilityClause(user.ID, partition.AllIDs), attClause];
      if (filterAccountId) parts.push(`AccountID = '${EscapeSQLString(filterAccountId)}'`);
      if (allowedClause) parts.push(allowedClause);
      const res = await rv.RunView<{ ThreadID: string; AttachmentsJSON: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ThreadID', 'AttachmentsJSON'],
          ExtraFilter: parts.join(' AND '),
          ResultType: 'simple',
        },
        user,
      );
      if (res.Success) {
        collectRows(res.Results);
      }
    }

    if (runShared) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedParts: string[] = [
        filterAccountId
          ? `AccountID = '${EscapeSQLString(filterAccountId)}'`
          : `AccountID IN (${partition.AuthorizedIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
        attClause,
      ];
      if (allowedClause) sharedParts.push(allowedClause);
      const res = await rv.RunView<{ ThreadID: string; AttachmentsJSON: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ThreadID', 'AttachmentsJSON'],
          ExtraFilter: sharedParts.join(' AND '),
          ResultType: 'simple',
        },
        systemUser,
      );
      if (res.Success) {
        collectRows(res.Results);
      }
    }

    return [...out];
  }

  private async buildThreadSummaries(
    provider: IMetadataProvider,
    user: UserInfo,
    threads: ReadonlyArray<MJInboxThreadEntity>,
    sharedSet: UUIDSet,
  ): Promise<InboxThreadSummary[]> {
    if (threads.length === 0) {
      return [];
    }
    const canReadMessages = this.canReadEntity(provider, user, 'MJ: Inbox Messages');
    const deniedMsgFields = canReadMessages
      ? this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages')
      : new Set<string>();
    const canReadBody = canReadMessages && !deniedMsgFields.has('bodyplaintext');

    const ownThreadIds: string[] = [];
    const sharedThreadIds: string[] = [];
    for (const t of threads) {
      if (sharedSet.Has(t.AccountID)) {
        sharedThreadIds.push(t.ID);
      } else {
        ownThreadIds.push(t.ID);
      }
    }

    type SummaryMessageRow = Pick<
      MJInboxMessageEntity,
      | 'ThreadID'
      | 'Direction'
      | 'SourceChannelKind'
      | 'SenderName'
      | 'SenderAddress'
      | 'SendAuthorizedByUserID'
      | 'RecipientsJSON'
      | 'MetadataJSON'
      | 'AttachmentsJSON'
      | 'BodyPlainText'
      | 'ReceivedAt'
      | 'SentAt'
      | '__mj_CreatedAt'
      | 'IsDraft'
      | 'OutboxState'
    >;

    const rv = RunView.FromMetadataProvider(provider);
    const allSummaryFields: Array<keyof SummaryMessageRow> = [
      'ThreadID',
      'Direction',
      'SourceChannelKind',
      'SenderName',
      'SenderAddress',
      'SendAuthorizedByUserID',
      'RecipientsJSON',
      'MetadataJSON',
      'AttachmentsJSON',
      ...(canReadBody ? (['BodyPlainText'] as const) : []),
      'ReceivedAt',
      'SentAt',
      '__mj_CreatedAt',
      'IsDraft',
      'OutboxState',
    ].filter((f) => !deniedMsgFields.has(f.toLowerCase())) as Array<keyof SummaryMessageRow>;

    const summaryOrderByOwn = buildMessageEffectiveTimeOrderBy(deniedMsgFields);
    const summaryOrderByShared = buildMessageEffectiveTimeOrderBy(new Set<string>());
    const messagesByThread = new UUIDMap<SummaryMessageRow[]>();
    if (canReadMessages && allSummaryFields.includes('ThreadID')) {
      const addRows = (rows: ReadonlyArray<SummaryMessageRow>) => {
        for (const r of rows) {
          if (!r.ThreadID) continue;
          const list = messagesByThread.Get(r.ThreadID) ?? [];
          list.push(r);
          messagesByThread.Set(r.ThreadID, list);
        }
      };
      if (ownThreadIds.length > 0) {
        const res = await rv.RunView<SummaryMessageRow>(
          {
            EntityName: 'MJ: Inbox Messages',
            Fields: allSummaryFields,
            ExtraFilter: `ThreadID IN (${ownThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
            OrderBy: summaryOrderByOwn,
            ResultType: 'simple',
          },
          user,
        );
        if (res.Success) addRows(res.Results);
      }
      if (sharedThreadIds.length > 0) {
        const systemUser = await this.resolveSystemUser(provider, user);
        const res = await rv.RunView<SummaryMessageRow>(
          {
            EntityName: 'MJ: Inbox Messages',
            Fields: allSummaryFields,
            ExtraFilter: `ThreadID IN (${sharedThreadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
            OrderBy: summaryOrderByShared,
            ResultType: 'simple',
          },
          systemUser,
        );
        if (res.Success) {
          const msgEntity = provider.EntityByName('MJ: Inbox Messages');
          const projected = res.Results.map(
            (r) =>
              (ProjectEntityValuesForUser(provider, msgEntity, r as Record<string, unknown>, user) ??
                r) as SummaryMessageRow,
          );
          addRows(projected);
        }
      }
    }

    const [tagsByThread, provenanceByAccount] = await Promise.all([
      this.loadTagsForThreads(
        provider,
        user,
        threads.map((t) => t.ID),
      ),
      this.loadAccountChannelProvenanceMap(
        provider,
        user,
        threads.map((t) => t.AccountID),
        sharedSet,
      ),
    ]);

    const nowMs = Date.now();
    const userTokens = buildUserMentionTokens(user);
    return threads.map((thread): InboxThreadSummary => {
      const msgs = sortMessagesByEffectiveTime(messagesByThread.Get(thread.ID) ?? []);
      const nonDrafts = msgs.filter((m) => !m.IsDraft && m.OutboxState !== 'Cancelled');
      const eligibleMsgs = nonDrafts.filter(
        (m) => m.OutboxState === 'None' || m.OutboxState === 'Sent',
      );
      const latestInbound = [...eligibleMsgs].reverse().find((m) => m.Direction === 'Inbound');
      const latestAny = eligibleMsgs[eligibleMsgs.length - 1] ?? nonDrafts[nonDrafts.length - 1] ?? msgs[msgs.length - 1];
      const latestCommitted = eligibleMsgs[eligibleMsgs.length - 1] ?? latestInbound ?? latestAny;
      const primary = latestInbound ?? latestAny;

      const participantsMap = new Map<string, InboxThreadSummaryParticipant>();
      const addParticipant = (
        addr: string | null | undefined,
        name: string | null | undefined,
        role: InboxRecipient['Role'],
        isExternal: boolean,
        externalUserId?: string | null,
        isSelf?: boolean,
      ) => {
        const cleanedAddr = (addr ?? '').trim();
        const cleanedExtId = (externalUserId ?? '').trim() || null;
        const cleanedName = (name ?? '').trim();
        const key = (cleanedAddr || cleanedExtId || cleanedName).toLowerCase();
        if (!key) return;
        const existing = participantsMap.get(key);
        if (existing) {
          if (!existing.ExternalUserID && cleanedExtId) existing.ExternalUserID = cleanedExtId;
          if (!existing.Name && cleanedName) existing.Name = cleanedName;
          if (isSelf) existing.IsSelf = true;
          return;
        }
        participantsMap.set(key, {
          Address: cleanedAddr,
          Name: cleanedName || undefined,
          Role: role,
          IsExternal: isExternal,
          ...(cleanedExtId ? { ExternalUserID: cleanedExtId } : {}),
          ...(isSelf ? { IsSelf: true } : {}),
        });
      };

      let hasSent = false;
      let attachmentCount = 0;
      let recentCount = 0;
      let mentionsUser = false;
      let channelIconUrl: string | null = null;
      for (const m of nonDrafts) {
        const isCommittedOrQueued =
          m.OutboxState === 'None' ||
          m.OutboxState === 'Sent' ||
          m.OutboxState === 'Queued Undo' ||
          m.OutboxState === 'Sending' ||
          !m.OutboxState;
        if (m.Direction === 'Outbound' && isCommittedOrQueued) {
          hasSent = true;
        }
        if (isCommittedOrQueued && m.AttachmentsJSON) {
          attachmentCount += CountNonEmptyAttachments(m.AttachmentsJSON);
        }
        if (!channelIconUrl && m.MetadataJSON) {
          try {
            const metaObj = JSON.parse(m.MetadataJSON) as { channelIconUrl?: unknown; chatIconUrl?: unknown };
            const rawIcon = typeof metaObj.channelIconUrl === 'string'
              ? metaObj.channelIconUrl
              : typeof metaObj.chatIconUrl === 'string'
                ? metaObj.chatIconUrl
                : null;
            const safeIcon = ValidateSafeHttpsUrl(rawIcon);
            if (safeIcon) channelIconUrl = safeIcon;
          } catch {
            // ignore malformed metadata JSON
          }
        }
        const isEligibleCorrespondent =
          m.OutboxState === 'None' || m.OutboxState === 'Sent';
        if (isEligibleCorrespondent) {
          const chatParts = parseChatParticipantsFromMetadataJson(m.MetadataJSON);
          for (const cp of chatParts) {
            addParticipant(
              cp.Address,
              cp.Name,
              cp.Role ?? 'To',
              Boolean(cp.IsExternal),
              cp.ExternalUserID,
              cp.IsSelf,
            );
          }
          if (m.SenderAddress && !IsUuidIdentifier(m.SenderAddress)) {
            addParticipant(m.SenderAddress, m.SenderName, 'To', thread.IsExternalAudience);
          }
          for (const rec of parseRecipientsStrict(m.RecipientsJSON)) {
            if (rec.Role === 'BCC') continue;
            if (!IsUuidIdentifier(rec.Address)) {
              addParticipant(rec.Address, rec.Name, rec.Role ?? 'To', rec.IsExternal);
            }
          }
        }
        const ts = m.ReceivedAt ?? m.SentAt;
        if (ts) {
          const ms = new Date(ts).getTime();
          if (Number.isFinite(ms) && nowMs - ms <= ONE_HOUR_MS && ms <= nowMs + ONE_HOUR_MS) {
            recentCount++;
          }
        }
        if (canReadBody && !mentionsUser && m.Direction === 'Inbound' && typeof m.BodyPlainText === 'string') {
          const lowerBody = m.BodyPlainText.toLowerCase();
          if (userTokens.some((tok) => lowerBody.includes(tok))) {
            mentionsUser = true;
          }
        }
      }

      const provenance = provenanceByAccount.Get(thread.AccountID);
      const sourceChannelKind = ResolveSourceChannelKind({
        ThreadMessages: msgs,
        ThreadProviderID: thread.ProviderThreadID,
        ChannelType: provenance
          ? {
              DriverClass: provenance.ChannelDriverClass,
              Name: provenance.ChannelDisplayName,
            }
          : null,
      });
      const isOrgShared = sharedSet.Has(thread.AccountID) || provenance?.AccountScope === 'Org Shared';
      const selfAddressesLower = new Set<string>();
      if (!isOrgShared && provenance?.AccountAddress) {
        selfAddressesLower.add(provenance.AccountAddress.toLowerCase());
      }
      if (user.Email?.trim()) selfAddressesLower.add(user.Email.trim().toLowerCase());
      const latestSenderAddr = (latestCommitted?.SenderAddress ?? '').trim();
      const latestSenderMatchesSelf =
        latestSenderAddr.length > 0 && selfAddressesLower.has(latestSenderAddr.toLowerCase());
      const latestDirection: MJInboxMessageEntity['Direction'] | undefined = latestCommitted
        ? latestCommitted.Direction === 'Outbound' || latestSenderMatchesSelf
          ? 'Outbound'
          : latestCommitted.Direction
        : undefined;
      const latestIsCurrentUser: boolean | undefined = latestCommitted
        ? isOrgShared
          ? latestDirection === 'Outbound' &&
            (Boolean(latestCommitted.SendAuthorizedByUserID && UUIDsEqual(latestCommitted.SendAuthorizedByUserID, user.ID)) ||
              (Boolean(user.Email?.trim()) && latestSenderAddr.toLowerCase() === user.Email.trim().toLowerCase()))
          : latestDirection === 'Outbound'
        : undefined;
      const latestSenderName =
        (latestCommitted?.SenderName ?? '').trim() || latestSenderAddr || undefined;
      const reactionCapabilities = provenance
        ? this.ResolveReactionCapabilitiesForDriver(provenance.ChannelDriverClass, sourceChannelKind)
        : { ...UNSUPPORTED_REACTION_CAPABILITIES };
      const providerCapabilities = provenance
        ? this.ResolveProviderCapabilitiesForDriver(provenance.ChannelDriverClass, sourceChannelKind)
        : null;
      let latestMeetingInvite: InboxMeetingInviteModel | null = null;
      const isPersonalSharedSummaryViewer =
        provenance?.AccountScope !== 'Org Shared' &&
        isSharedNonOwnerThread(thread, user.ID, sharedSet.Has(thread.AccountID));
      for (let i = nonDrafts.length - 1; i >= 0; i--) {
        const parsedInvite = parseMeetingInviteFromMetadataJson(nonDrafts[i]?.MetadataJSON);
        if (parsedInvite) {
          latestMeetingInvite =
            isPersonalSharedSummaryViewer && parsedInvite.CanRespond
              ? { ...parsedInvite, CanRespond: false }
              : parsedInvite;
          break;
        }
      }
      const latestInboundTs = latestInbound?.ReceivedAt ?? latestInbound?.SentAt ?? latestInbound?.__mj_CreatedAt ?? null;
      const lastInboundIso = latestInboundTs ? new Date(latestInboundTs).toISOString() : null;
      return {
        ThreadID: thread.ID,
        SenderName: (primary?.SenderName ?? '').trim() || (primary?.SenderAddress ?? '').trim(),
        SenderAddress: (primary?.SenderAddress ?? '').trim(),
        ...(lastInboundIso ? { LastInboundAt: lastInboundIso } : {}),
        ...(latestDirection ? { LastMessageDirection: latestDirection } : {}),
        ...(latestSenderName ? { LastMessageSenderName: latestSenderName } : {}),
        ...(latestSenderAddr ? { LastMessageSenderAddress: latestSenderAddr } : {}),
        ...(latestIsCurrentUser !== undefined ? { LastMessageIsCurrentUser: latestIsCurrentUser } : {}),
        Participants: [...participantsMap.values()],
        HasSentMessage: hasSent,
        AttachmentCount: attachmentCount,
        MessagesPerHour: recentCount,
        MentionsCurrentUser: mentionsUser,
        Tags: tagsByThread.Get(thread.ID) ?? [],
        SourceChannelKind: sourceChannelKind,
        ReactionCapabilities: reactionCapabilities,
        ...(providerCapabilities ? { Capabilities: providerCapabilities } : {}),
        ...(channelIconUrl ? { ChannelIconUrl: channelIconUrl } : {}),
        ...(latestMeetingInvite ? { MeetingInvite: latestMeetingInvite } : {}),
        ...(provenance
          ? {
              ChannelTypeID: provenance.ChannelTypeID,
              ChannelDisplayName: provenance.ChannelDisplayName,
              ChannelDriverClass: provenance.ChannelDriverClass,
              ChannelCategory: provenance.ChannelCategory,
              ChannelShape: provenance.ChannelShape,
            }
          : {}),
      };
    });
  }

  private async loadAccountChannelProvenanceMap(
    provider: IMetadataProvider,
    user: UserInfo,
    accountIds: ReadonlyArray<string>,
    sharedSet: UUIDSet,
  ): Promise<
    UUIDMap<{
      ChannelTypeID: string;
      ChannelDisplayName: string;
      ChannelDriverClass: string;
      ChannelCategory: MJInboxChannelTypeEntity['Category'];
      ChannelShape: 'Mail' | 'Conversation' | 'Ticket';
      AccountAddress: string;
      AccountScope: MJInboxAccountEntity['AccountScope'];
    }>
  > {
    const out = new UUIDMap<{
      ChannelTypeID: string;
      ChannelDisplayName: string;
      ChannelDriverClass: string;
      ChannelCategory: MJInboxChannelTypeEntity['Category'];
      ChannelShape: 'Mail' | 'Conversation' | 'Ticket';
      AccountAddress: string;
      AccountScope: MJInboxAccountEntity['AccountScope'];
    }>();
    const ownAccountIds = new UUIDSet();
    const sharedAccountIds = new UUIDSet();
    for (const id of accountIds) {
      if (!id) continue;
      if (sharedSet.Has(id)) {
        sharedAccountIds.Add(id);
      } else {
        ownAccountIds.Add(id);
      }
    }

    type AccountProvenanceRow = Pick<
      MJInboxAccountEntity,
      'ID' | 'ChannelTypeID' | 'ChannelType' | 'AddressOrHandle' | 'AccountScope'
    >;
    type ChannelProvenanceRow = Pick<
      MJInboxChannelTypeEntity,
      'ID' | 'Name' | 'DisplayName' | 'DriverClass' | 'Category' | 'CapabilitiesJSON'
    >;

    const rv = RunView.FromMetadataProvider(provider);
    const loadedAccounts: AccountProvenanceRow[] = [];
    if (ownAccountIds.Size > 0) {
      const ownIds = [...ownAccountIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const res = await rv.RunView<AccountProvenanceRow>(
        {
          EntityName: 'MJ: Inbox Accounts',
          Fields: ['ID', 'ChannelTypeID', 'ChannelType', 'AddressOrHandle', 'AccountScope'],
          ExtraFilter: `ID IN (${ownIds})`,
          ResultType: 'simple',
        },
        user,
      );
      if (res.Success) loadedAccounts.push(...res.Results);
    }
    if (sharedAccountIds.Size > 0) {
      const systemUser = await this.resolveSystemUser(provider, user);
      const sharedIds = [...sharedAccountIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const res = await rv.RunView<AccountProvenanceRow>(
        {
          EntityName: 'MJ: Inbox Accounts',
          Fields: ['ID', 'ChannelTypeID', 'ChannelType', 'AddressOrHandle', 'AccountScope'],
          ExtraFilter: `ID IN (${sharedIds})`,
          ResultType: 'simple',
        },
        systemUser,
      );
      if (res.Success) loadedAccounts.push(...res.Results);
    }
    if (loadedAccounts.length === 0) {
      return out;
    }

    const channelTypeIds = new UUIDSet();
    for (const acct of loadedAccounts) {
      if (acct.ChannelTypeID) channelTypeIds.Add(acct.ChannelTypeID);
    }
    const channelById = new UUIDMap<ChannelProvenanceRow>();
    if (channelTypeIds.Size > 0) {
      const chIds = [...channelTypeIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const chRes = await rv.RunView<ChannelProvenanceRow>(
        {
          EntityName: 'MJ: Inbox Channel Types',
          Fields: ['ID', 'Name', 'DisplayName', 'DriverClass', 'Category', 'CapabilitiesJSON'],
          ExtraFilter: `ID IN (${chIds})`,
          ResultType: 'simple',
        },
        user,
      );
      if (chRes.Success) {
        for (const ch of chRes.Results) {
          if (ch.ID) channelById.Set(ch.ID, ch);
        }
      }
    }

    for (const acct of loadedAccounts) {
      if (!acct.ID || !acct.ChannelTypeID) continue;
      const ch = channelById.Get(acct.ChannelTypeID);
      const shape = parseChannelShapeFromCapabilities(ch?.CapabilitiesJSON);
      out.Set(acct.ID, {
        ChannelTypeID: acct.ChannelTypeID,
        ChannelDisplayName: (ch?.DisplayName || ch?.Name || acct.ChannelType || '').trim(),
        ChannelDriverClass: (ch?.DriverClass || '').trim(),
        ChannelCategory: ch?.Category ?? 'Custom',
        ChannelShape: shape,
        AccountAddress: (acct.AddressOrHandle ?? '').trim(),
        AccountScope: acct.AccountScope ?? 'Personal',
      });
    }
    return out;
  }

  private async loadTagsForThreads(
    provider: IMetadataProvider,
    user: UserInfo,
    threadIds: ReadonlyArray<string>,
  ): Promise<UUIDMap<string[]>> {
    const out = new UUIDMap<string[]>();
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity || threadIds.length === 0) return out;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ RecordID: string; Tag: string }>(
      {
        EntityName: 'MJ: Tagged Items',
        Fields: ['RecordID', 'Tag'],
        ExtraFilter:
          `EntityID = '${EscapeSQLString(threadEntity.ID)}' AND ` +
          `RecordID IN (${threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
        ResultType: 'simple',
      },
      user,
    );
    if (res.Success) {
      for (const row of res.Results) {
        if (!row.RecordID || !row.Tag) continue;
        const existing = out.Get(row.RecordID) ?? [];
        if (!existing.includes(row.Tag)) {
          existing.push(row.Tag);
          out.Set(row.RecordID, existing);
        }
      }
    }
    return out;
  }

  private canReadEntity(provider: IMetadataProvider, user: UserInfo, entityName: string): boolean {
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo) {
      return true;
    }
    return entityInfo.CheckPermissions(user, EntityPermissionType.Read, false);
  }

  private canUpdateEntity(provider: IMetadataProvider, user: UserInfo, entityName: string): boolean {
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo) {
      return true;
    }
    return entityInfo.CheckPermissions(user, EntityPermissionType.Update, false);
  }

  private canDeleteEntity(provider: IMetadataProvider, user: UserInfo, entityName: string): boolean {
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo) {
      return true;
    }
    return entityInfo.CheckPermissions(user, EntityPermissionType.Delete, false);
  }

  private checkDeniedUpdateFields(
    provider: IMetadataProvider,
    user: UserInfo,
    entityName: string,
    fieldNames: ReadonlyArray<string>,
  ): string | null {
    const denied = this.getDeniedUpdateFields(provider, user, entityName);
    for (const fieldName of fieldNames) {
      if (denied.has(fieldName.toLowerCase())) {
        return `Caller lacks update permission on field '${fieldName}' of ${entityName}.`;
      }
    }
    return null;
  }

  private async isSharedAccountId(provider: IMetadataProvider, user: UserInfo, accountId: string): Promise<boolean> {
    const account = await this.loadAccount(provider, user, accountId);
    return account?.AccountScope === 'Org Shared';
  }

  /**
   * Dedicated server write path for grant-authorized, owner-only updates to `Org Shared`
   * `MJ: Inbox Messages` rows (excluded from UI Update RLS). Callers reach this method ONLY
   * after verifying entity Update permission, field-level update access (`GetDeniedUpdateFields`),
   * message ownership, and live account grant membership via {@link loadAccessibleOwnedMessage}.
   */
  private async writeGrantAuthorizedOwnedMessageUpdate(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    isSharedAccount: boolean,
    applyPatch: (record: MJInboxMessageEntity) => void,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (!isSharedAccount) {
      applyPatch(msg);
      const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
      return saved
        ? { Success: true }
        : { Success: false, ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save message update.' };
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
      LogError('InboxService.writeGrantAuthorizedOwnedMessageUpdate: MJ system user unavailable.');
      return { Success: false, ErrorMessage: 'System authorization context unavailable for shared message update.' };
    }
    const record = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', systemUser);
    if (
      !record.CheckPermissions(EntityPermissionType.Read, false) ||
      !record.CheckPermissions(EntityPermissionType.Update, false)
    ) {
      LogError('InboxService.writeGrantAuthorizedOwnedMessageUpdate: system user lacks read/update permission on MJ: Inbox Messages.');
      return { Success: false, ErrorMessage: 'Server lacks permission to update shared message.' };
    }
    if (!(await record.InnerLoad(msg.PrimaryKey))) {
      return { Success: false, ErrorMessage: 'Shared message no longer exists.' };
    }
    if (!record.OwnerUserID || !UUIDsEqual(record.OwnerUserID, user.ID)) {
      return { Success: false, ErrorMessage: 'Caller does not own this message.' };
    }
    applyPatch(record);
    const saved = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => record.Save());
    if (!saved) {
      const errMsg = record.LatestResult?.CompleteMessage ?? 'Failed to save shared message update.';
      LogError(`InboxService.writeGrantAuthorizedOwnedMessageUpdate failed on message '${msg.ID}': ${errMsg}`);
      return { Success: false, ErrorMessage: errMsg };
    }
    return { Success: true };
  }

  /**
   * Atomically delete an owner-only draft/cancelled message and prune its parent thread when
   * no message rows remain on the thread and `MessageCount === 0`. Runs inside
   * {@link RunInEntityTransaction} when supported so a failed thread prune rolls back cleanly.
   */
  private async deleteDraftAndPruneEmptyThread(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    isSharedAccount: boolean,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    // Capture IDs before deleting: BaseEntity.Delete() calls NewRecord() on success, which
    // clears msg.ID, msg.ThreadID, and msg.AccountID on the non-shared path.
    const messageId = msg.ID;
    const threadId = msg.ThreadID;
    const accountId = msg.AccountID;

    let deleteActor: UserInfo = user;
    let linkInspectActor: UserInfo = user;
    if (isSharedAccount) {
      const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
      if (!systemUser) {
        LogError('InboxService.deleteDraftAndPruneEmptyThread: MJ system user unavailable.');
        return { Success: false, ErrorMessage: 'System authorization context unavailable for shared draft deletion.' };
      }
      deleteActor = systemUser;
      linkInspectActor = systemUser;
    } else {
      linkInspectActor = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    }

    const txProvider = isTransactionalProvider(provider) ? provider : null;
    try {
      await RunInEntityTransaction(txProvider, async () => {
        await this.cleanupEntityLinksForDiscard(provider, user, linkInspectActor, {
          Kind: 'message',
          MessageID: messageId,
        });

        const msgDeleteRes = await this.writeGrantAuthorizedOwnedMessageDelete(
          provider,
          user,
          msg,
          isSharedAccount,
        );
        if (!msgDeleteRes.Success) {
          throw new InboxDiscardTransactionAbortError(
            msgDeleteRes.ErrorMessage ?? 'Failed to delete draft.',
          );
        }

        await this.pruneEmptyThreadAfterDraftDelete(
          provider,
          user,
          deleteActor,
          linkInspectActor,
          threadId,
          accountId,
          isSharedAccount,
        );
      });
      return { Success: true };
    } catch (err) {
      if (err instanceof InboxDiscardTransactionAbortError) {
        return { Success: false, ErrorMessage: err.message };
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      LogError(`InboxService.DiscardDraft transaction failed for message '${messageId}': ${errMsg}`);
      return { Success: false, ErrorMessage: errMsg };
    }
  }

  /**
   * Remove caller-owned Private Links (and owner-overlay Inline T0 links) referencing a discarded
   * unsent message or an emptied compose thread inside the active discard transaction.
   * Refuses cleanly (aborting and rolling back the transaction) if any `Shared Snapshot` or
   * another user's entity link references the target.
   */
  private async cleanupEntityLinksForDiscard(
    provider: IMetadataProvider,
    user: UserInfo,
    inspectActor: UserInfo,
    scope: { Kind: 'message'; MessageID: string } | { Kind: 'thread'; ThreadID: string },
  ): Promise<void> {
    const targetId = scope.Kind === 'message' ? scope.MessageID.trim() : scope.ThreadID.trim();
    if (!targetId) {
      return;
    }
    const filter =
      scope.Kind === 'message'
        ? `MessageID = '${EscapeSQLString(targetId)}'`
        : `ThreadID = '${EscapeSQLString(targetId)}'`;

    const rv = RunView.FromMetadataProvider(provider);
    const linksRes = await rv.RunView<
      Pick<MJInboxEntityLinkEntity, 'ID' | 'LinkKind' | 'ResolvedForUserID'>
    >(
      {
        EntityName: 'MJ: Inbox Entity Links',
        Fields: ['ID', 'LinkKind', 'ResolvedForUserID'],
        ExtraFilter: filter,
        BypassCache: true,
        ResultType: 'simple',
      },
      inspectActor,
    );
    if (!linksRes.Success) {
      const errMsg =
        linksRes.ErrorMessage?.trim() || `Failed to inspect entity links referencing ${scope.Kind}.`;
      LogError(`InboxService.cleanupEntityLinksForDiscard (${scope.Kind}) failed: ${errMsg}`);
      throw new InboxDiscardTransactionAbortError(errMsg);
    }

    const links = linksRes.Results;
    if (links.length === 0) {
      return;
    }
    validateDiscardableEntityLinks(links, user.ID, scope.Kind);

    if (!this.canDeleteEntity(provider, user, 'MJ: Inbox Entity Links')) {
      throw new InboxDiscardTransactionAbortError(
        'Caller lacks delete permission on MJ: Inbox Entity Links.',
      );
    }

    for (const row of links) {
      const linkEntity = await provider.GetEntityObject<MJInboxEntityLinkEntity>(
        'MJ: Inbox Entity Links',
        user,
      );
      const linkKey = CompositeKey.FromID(row.ID);
      if (!(await linkEntity.InnerLoad(linkKey))) {
        throw new InboxDiscardTransactionAbortError(
          scope.Kind === 'message'
            ? 'Cannot discard this message because an entity link referencing it could not be loaded for deletion.'
            : 'Cannot remove this empty thread because an entity link referencing it could not be loaded for deletion.',
        );
      }
      const deleted = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Entity Links'], () =>
        linkEntity.Delete(),
      );
      if (!deleted) {
        const errMsg =
          linkEntity.LatestResult?.CompleteMessage ??
          'Failed to delete entity link referencing discarded draft.';
        LogError(`InboxService.cleanupEntityLinksForDiscard failed on link '${row.ID}': ${errMsg}`);
        throw new InboxDiscardTransactionAbortError(errMsg);
      }
    }
  }

  /**
   * Authoritatively check whether any message rows remain on `threadId` (uncached, under
   * `systemUser` for `Org Shared` accounts so another user's draft is always seen). When
   * zero message rows remain and `MessageCount === 0`, clean up caller-owned Private Links
   * on the thread and delete the thread through `BaseEntity.Delete()` inside
   * {@link RunInInboxServerWriteScope}.
   */
  private async pruneEmptyThreadAfterDraftDelete(
    provider: IMetadataProvider,
    user: UserInfo,
    actor: UserInfo,
    linkInspectActor: UserInfo,
    threadId: string,
    accountId: string,
    isSharedAccount: boolean,
  ): Promise<void> {
    const normalizedThreadId = typeof threadId === 'string' ? threadId.trim() : '';
    const normalizedAccountId = typeof accountId === 'string' ? accountId.trim() : '';
    if (!normalizedThreadId || !normalizedAccountId) {
      const errMsg = !normalizedThreadId
        ? 'Cannot check remaining thread messages: missing ThreadID.'
        : 'Cannot prune empty thread: missing AccountID.';
      LogError(`InboxService.pruneEmptyThreadAfterDraftDelete: ${errMsg}`);
      throw new InboxDiscardTransactionAbortError(errMsg);
    }

    const rv = RunView.FromMetadataProvider(provider);
    const remainingRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID'],
        ExtraFilter: `ThreadID = '${EscapeSQLString(normalizedThreadId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      actor,
    );
    if (!remainingRes.Success) {
      const errMsg = remainingRes.ErrorMessage?.trim() || 'Failed to verify remaining thread messages.';
      LogError(
        `InboxService.pruneEmptyThreadAfterDraftDelete failed to check remaining messages on thread '${normalizedThreadId}': ${errMsg}`,
      );
      throw new InboxDiscardTransactionAbortError(errMsg);
    }
    if (remainingRes.Results.length > 0) {
      return;
    }

    const threadRecord = await provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', actor);
    const threadKey = CompositeKey.FromID(normalizedThreadId);
    if (
      !threadRecord.CheckPermissions(EntityPermissionType.Read, false) ||
      !threadRecord.CheckPermissions(EntityPermissionType.Delete, false)
    ) {
      const errMsg = isSharedAccount
        ? 'Server lacks permission to delete empty shared thread.'
        : 'Caller lacks delete permission on MJ: Inbox Threads.';
      LogError(`InboxService.pruneEmptyThreadAfterDraftDelete: ${errMsg} (thread '${normalizedThreadId}').`);
      throw new InboxDiscardTransactionAbortError(errMsg);
    }
    if (!(await threadRecord.InnerLoad(threadKey))) {
      return;
    }
    if (!UUIDsEqual(threadRecord.AccountID, normalizedAccountId)) {
      LogError(
        `InboxService.pruneEmptyThreadAfterDraftDelete: thread '${normalizedThreadId}' account mismatch; skipping thread delete.`,
      );
      return;
    }
    if ((threadRecord.MessageCount ?? 0) !== 0) {
      return;
    }

    await this.cleanupEntityLinksForDiscard(provider, user, linkInspectActor, {
      Kind: 'thread',
      ThreadID: normalizedThreadId,
    });

    const deleted = await RunInInboxServerWriteScope(
      actor.ID,
      ['MJ: Inbox Threads'],
      () => threadRecord.Delete(),
    );
    if (!deleted) {
      const errMsg = threadRecord.LatestResult?.CompleteMessage ?? 'Failed to delete empty draft thread.';
      LogError(`InboxService.pruneEmptyThreadAfterDraftDelete failed on thread '${normalizedThreadId}': ${errMsg}`);
      throw new InboxDiscardTransactionAbortError(errMsg);
    }
  }

  /**
   * Dedicated server delete path for grant-authorized, owner-only deletion of draft/cancelled
   * `Org Shared` `MJ: Inbox Messages` rows (excluded from UI Delete RLS). Callers reach this
   * method ONLY after verifying entity Delete permission, draft/cancelled state, message
   * ownership, and live account grant membership via {@link loadAccessibleOwnedMessage}.
   */
  private async writeGrantAuthorizedOwnedMessageDelete(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    isSharedAccount: boolean,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const messageId = msg.ID;
    if (!isSharedAccount) {
      const deleted = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Delete());
      return deleted
        ? { Success: true }
        : { Success: false, ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to delete draft.' };
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
      LogError('InboxService.writeGrantAuthorizedOwnedMessageDelete: MJ system user unavailable.');
      return { Success: false, ErrorMessage: 'System authorization context unavailable for shared draft deletion.' };
    }
    const record = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', systemUser);
    if (
      !record.CheckPermissions(EntityPermissionType.Read, false) ||
      !record.CheckPermissions(EntityPermissionType.Delete, false)
    ) {
      LogError('InboxService.writeGrantAuthorizedOwnedMessageDelete: system user lacks read/delete permission on MJ: Inbox Messages.');
      return { Success: false, ErrorMessage: 'Server lacks permission to delete shared draft.' };
    }
    if (!(await record.InnerLoad(msg.PrimaryKey))) {
      return { Success: false, ErrorMessage: 'Shared draft no longer exists.' };
    }
    if (!record.OwnerUserID || !UUIDsEqual(record.OwnerUserID, user.ID)) {
      return { Success: false, ErrorMessage: 'Caller does not own this draft.' };
    }
    const deleted = await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => record.Delete());
    if (!deleted) {
      const errMsg = record.LatestResult?.CompleteMessage ?? 'Failed to delete shared draft.';
      LogError(`InboxService.writeGrantAuthorizedOwnedMessageDelete failed on message '${messageId}': ${errMsg}`);
      return { Success: false, ErrorMessage: errMsg };
    }
    return { Success: true };
  }

  private getDeniedReadFields(provider: IMetadataProvider, user: UserInfo, entityName: string): Set<string> {
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo || !entityInfo.FieldLevelSecurityApplies) {
      return new Set<string>();
    }
    return entityInfo.GetDeniedReadFields(user);
  }

  private getDeniedUpdateFields(provider: IMetadataProvider, user: UserInfo, entityName: string): Set<string> {
    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo || !entityInfo.FieldLevelSecurityApplies) {
      return new Set<string>();
    }
    return entityInfo.GetDeniedUpdateFields(user);
  }

  private async projectEntityForCaller<T extends BaseEntity>(
    provider: IMetadataProvider,
    user: UserInfo,
    entityName: string,
    entity: T,
  ): Promise<T> {
    const entityInfo = provider.EntityByName(entityName);
    // fls-guard: immediately projected for the caller via ProjectEntityValuesForUser below
    const raw = entity.GetAll();
    const projected = entityInfo
      ? ProjectEntityValuesForUser(provider, entityInfo, raw, user)
      : raw;
    const scoped = await provider.GetEntityObject<T>(entityName, user);
    await scoped.LoadFromData(projected ?? {});
    return scoped;
  }

  private async projectEntityLinkForCaller(
    provider: IMetadataProvider,
    user: UserInfo,
    link: MJInboxEntityLinkEntity,
    options: {
      CanExposeAnchorQuote: boolean;
      CanReadLinkAnchor: boolean;
      CanReadLinkDisplayName: boolean;
      VerifiedDisplayName: string | null;
    },
  ): Promise<MJInboxEntityLinkEntity> {
    const entityInfo = provider.EntityByName('MJ: Inbox Entity Links');
    // fls-guard: immediately projected for the caller via ProjectEntityValuesForUser below and anchor/display-name re-verified
    const raw = link.GetAll();
    const projected = entityInfo
      ? (ProjectEntityValuesForUser(provider, entityInfo, raw, user) ?? { ...raw })
      : { ...raw };
    const sanitized: Record<string, unknown> = { ...projected };
    if (!options.CanExposeAnchorQuote) {
      if (options.CanReadLinkAnchor) {
        sanitized['TextQuoteAnchorJSON'] = null;
      } else {
        delete sanitized['TextQuoteAnchorJSON'];
      }
    }
    if (options.CanReadLinkDisplayName) {
      sanitized['TargetDisplayName'] = options.VerifiedDisplayName;
    } else {
      delete sanitized['TargetDisplayName'];
    }
    const scoped = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
    await scoped.LoadFromData(sanitized);
    return scoped;
  }

  /**
   * Return a sanitized copy of a non-owner `Org Shared` account for `ListChannels`
   * so grantees never see credential pointers, sync cursors, policy JSON, or raw errors (F-2).
   */
  private async sanitizeSharedAccountForGrantee(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
  ): Promise<MJInboxAccountEntity> {
    if (account.OwnerUserID && UUIDsEqual(account.OwnerUserID, user.ID)) {
      return account;
    }
    const safe = await provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', user);
    await safe.LoadFromData({
      ID: account.ID,
      ChannelTypeID: account.ChannelTypeID,
      OwnerUserID: account.OwnerUserID,
      UserConnectedAccountID: null,
      CredentialID: null,
      AccountScope: account.AccountScope,
      DisplayLabel: account.DisplayLabel,
      AddressOrHandle: account.AddressOrHandle,
      SyncCursorJSON: null,
      SyncPolicyJSON: null,
      HealthStatus: account.HealthStatus,
      LastSyncError: null,
      LastSyncedAt: account.LastSyncedAt,
      IsActive: account.IsActive,
      __mj_CreatedAt: account.__mj_CreatedAt,
      __mj_UpdatedAt: account.__mj_UpdatedAt,
    });
    return safe;
  }

  private async resolveSystemUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    return WellKnownUserSource.Instance.GetSystemUserOr(provider, fallback);
  }

  private async executeGuardedOutboxProc(
    provider: DatabaseProviderBase,
    executionUser: UserInfo,
    procName: 'spInboxClaimMessageForSend' | 'spInboxCancelMessageByState',
    params: ReadonlyArray<{ Name: string; Value: string | null }>,
  ): Promise<boolean> {
    const schema = provider.MJCoreSchemaName ?? '__mj';
    const isPostgres = provider.PlatformKey === 'postgresql';
    const placeholders = params.map((param, index) =>
      isPostgres ? `$${index + 1}` : `@${param.Name}=@p${index}`,
    );
    const callSql = provider.Dialect.ProcedureCallSyntax(schema, procName, placeholders);
    const result = await provider.ExecuteSQL<{ AffectedRows?: number | string }>(
      callSql,
      params.map((param) => param.Value),
      { isMutation: true, description: `Inbox ${procName}` },
      executionUser,
    );
    const rows = Array.isArray(result) ? result : [];
    return rows.length > 0 && Number(rows[0]?.AffectedRows ?? 0) === 1;
  }

  private async atomicallyClaimMessageForSend(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    expectedState: MJInboxMessageEntity['OutboxState'],
  ): Promise<boolean> {
    if (provider instanceof DatabaseProviderBase) {
      const claimed = await this.executeGuardedOutboxProc(provider, user, 'spInboxClaimMessageForSend', [
        { Name: 'ID', Value: msg.ID },
        { Name: 'OwnerUserID', Value: user.ID },
        { Name: 'ExpectedState', Value: expectedState },
      ]);
      if (!claimed) {
        return false;
      }
      msg.OutboxState = 'Sending';
      msg.IsDraft = false;
      msg.OutboxClaimedAt = new Date();
      msg.OutboxError = null;
      return true;
    }

    // Non-SQL provider (unit tests / in-memory): transition under per-message lock before driver call.
    if (msg.OutboxState !== expectedState) {
      return false;
    }
    msg.OutboxState = 'Sending';
    msg.IsDraft = false;
    msg.OutboxClaimedAt = new Date();
    msg.OutboxError = null;
    return await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
  }

  private async atomicallyCancelQueuedMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
  ): Promise<boolean> {
    if (provider instanceof DatabaseProviderBase) {
      const cancelled = await this.executeGuardedOutboxProc(provider, user, 'spInboxCancelMessageByState', [
        { Name: 'ID', Value: msg.ID },
        { Name: 'OwnerUserID', Value: user.ID },
        { Name: 'ExpectedState', Value: 'Queued Undo' },
        { Name: 'Reason', Value: null },
      ]);
      if (!cancelled) {
        return false;
      }
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      return true;
    }

    if (msg.OutboxState !== 'Queued Undo') {
      return false;
    }
    msg.OutboxState = 'Cancelled';
    msg.IsDraft = true;
    return await RunInInboxServerWriteScope(user.ID, ['MJ: Inbox Messages'], () => msg.Save());
  }

  private async cancelLoadedMessage(msg: MJInboxMessageEntity, reason: string): Promise<void> {
    msg.OutboxState = 'Cancelled';
    msg.IsDraft = true;
    msg.OutboxError = reason;
    const saved = await RunInInboxServerWriteScope(msg.OwnerUserID, ['MJ: Inbox Messages'], () => msg.Save());
    if (!saved) {
      LogError(
        `InboxService.cancelLoadedMessage failed for '${msg.ID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }

  private async cancelMessageWithReason(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    reason: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    return withMessageLock(messageId, async () => {
      const fresh = await this.loadAccessibleOwnedMessage(provider, user, messageId, true);
      if (!fresh || fresh.OutboxState !== 'Pending Approval') {
        return { Success: false };
      }
      const cancelled = await this.atomicallyCancelPendingApprovalMessage(provider, user, fresh, reason);
      if (!cancelled) {
        return { Success: false };
      }
      return { Success: true };
    });
  }

  /**
   * When a dispatcher/approval sweep discovers a row owned by `user` that {@link loadAccessibleOwnedMessage}
   * refused (for example because the user's grant on an `Org Shared` account was revoked), inspect the row
   * via the system user and atomically cancel it if the live send grant genuinely failed.
   * User-facing read helpers remain refused.
   */
  private async cancelOwnedMessageIfGrantRevoked(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    expectedState: MJInboxMessageEntity['OutboxState'],
  ): Promise<boolean> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const msgRes = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      systemUser,
    );
    if (!msgRes.Success || msgRes.Results.length === 0) {
      return false;
    }
    const sysMsg = msgRes.Results[0];
    if (!sysMsg.OwnerUserID || !UUIDsEqual(sysMsg.OwnerUserID, user.ID)) {
      return false;
    }
    if (sysMsg.OutboxState !== expectedState) {
      return false;
    }
    const acctRes = await rv.RunView<MJInboxAccountEntity>(
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `ID = '${EscapeSQLString(sysMsg.AccountID)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      systemUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return false;
    }
    const account = acctRes.Results[0];
    if (this.canSendFromAccount(user, account)) {
      return false;
    }
    return this.atomicallyCancelMessageByState(
      provider,
      systemUser,
      user.ID,
      sysMsg,
      expectedState,
      'Caller lost send grant on account before dispatch.',
    );
  }

  private async atomicallyCancelPendingApprovalMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    reason: string,
  ): Promise<boolean> {
    return this.atomicallyCancelMessageByState(provider, user, user.ID, msg, 'Pending Approval', reason);
  }

  private async atomicallyCancelMessageByState(
    provider: IMetadataProvider,
    executionUser: UserInfo,
    ownerUserId: string,
    msg: MJInboxMessageEntity,
    expectedState: MJInboxMessageEntity['OutboxState'],
    reason: string,
  ): Promise<boolean> {
    if (expectedState !== 'Queued Undo' && expectedState !== 'Pending Approval') {
      return false;
    }
    if (provider instanceof DatabaseProviderBase) {
      const cancelled = await this.executeGuardedOutboxProc(
        provider,
        executionUser,
        'spInboxCancelMessageByState',
        [
          { Name: 'ID', Value: msg.ID },
          { Name: 'OwnerUserID', Value: ownerUserId },
          { Name: 'ExpectedState', Value: expectedState },
          { Name: 'Reason', Value: reason },
        ],
      );
      if (!cancelled) {
        return false;
      }
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      msg.OutboxError = reason;
      return true;
    }

    if (msg.OutboxState !== expectedState) {
      return false;
    }
    msg.OutboxState = 'Cancelled';
    msg.IsDraft = true;
    msg.OutboxError = reason;
    const saved = await RunInInboxServerWriteScope(ownerUserId, ['MJ: Inbox Messages'], () => msg.Save());
    if (!saved) {
      LogError(
        `InboxService.atomicallyCancelMessageByState failed for '${msg.ID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
      return false;
    }
    return true;
  }

  private verifyBoundApprovalRequest(
    req: MJAIAgentRequestEntity,
    msg: MJInboxMessageEntity,
    thread: MJInboxThreadEntity | null,
    threadMessages: ReadonlyArray<MJInboxMessageEntity>,
    user: UserInfo,
  ): { Valid: boolean; Reason?: string; AlreadyConsumed?: boolean; SameMessage?: boolean } {
    if (req.Status !== 'Approved') {
      return { Valid: false, Reason: `Approval request is not approved (status '${req.Status}').` };
    }
    if (req.RequestForUserID && !UUIDsEqual(req.RequestForUserID, user.ID)) {
      return { Valid: false, Reason: 'Approval request belongs to a different user.' };
    }
    if (!req.ResponseByUserID || !UUIDsEqual(req.ResponseByUserID, user.ID)) {
      return {
        Valid: false,
        Reason: 'Approval request lacks a verified human responder matching the owning user.',
      };
    }
    const rawRequest = req.Request ?? '';
    const tagMatch = APPROVAL_BINDING_TAG_REGEX.exec(rawRequest);
    if (!tagMatch) {
      return { Valid: false, Reason: 'Approval request is missing its content-binding digest.' };
    }
    const jsonPart = rawRequest.slice(0, tagMatch.index).trim();
    const parsed = parseJsonObject(jsonPart);
    if (parsed.Type !== 'InboxSendApproval') {
      return { Valid: false, Reason: 'Approval request is not an InboxSendApproval request.' };
    }
    if (typeof parsed.MessageID !== 'string' || !UUIDsEqual(parsed.MessageID, msg.ID)) {
      return { Valid: false, Reason: 'Approval request is bound to a different message.' };
    }
    const existingResponse = parseJsonObject(req.ResponseData);
    if (typeof existingResponse.consumedAt === 'string' && existingResponse.consumedAt.length > 0) {
      const consumedFor =
        typeof existingResponse.consumedForMessageID === 'string'
          ? existingResponse.consumedForMessageID
          : null;
      return {
        Valid: false,
        AlreadyConsumed: true,
        SameMessage: Boolean(consumedFor && UUIDsEqual(consumedFor, msg.ID)),
        Reason: 'Approval request has already been consumed (single-use violation).',
      };
    }
    if (!thread) {
      return { Valid: false, Reason: 'Target Inbox thread is missing or inaccessible at approval verification.' };
    }
    if (!UUIDsEqual(thread.AccountID, msg.AccountID)) {
      return { Valid: false, Reason: 'Target Inbox thread account does not match message account.' };
    }
    const liveThreadProviderId = NormalizeThreadProviderTarget(thread.ProviderThreadID);
    const boundTarget = parseBoundThreadProviderIdFromMetadata(msg.MetadataJSON);
    if (boundTarget.Present && (!boundTarget.Valid || boundTarget.Value !== liveThreadProviderId)) {
      return {
        Valid: false,
        Reason: 'Target thread changed after approval (boundThreadProviderId mismatch).',
      };
    }
    const boundSourceCheck = verifyBoundReplySourceAgainstThread(msg, thread, threadMessages, this.hmacSecret);
    if (boundSourceCheck.Valid === false) {
      return { Valid: false, Reason: boundSourceCheck.Reason };
    }
    const boundAttachments = parseOutboundAttachmentsStrict(msg.MetadataJSON);
    if (boundAttachments.Valid === false) {
      return {
        Valid: false,
        Reason: `Stored outboundAttachments metadata is malformed (${boundAttachments.ErrorMessage}).`,
      };
    }
    const expectedDigest = ComputeApprovalBindingDigest(
      msg.ID,
      parseRecipientsStrict(msg.RecipientsJSON),
      msg.Subject ?? '',
      msg.BodyPlainText ?? '',
      this.hmacSecret,
      {
        MessageKind: msg.MessageKind,
        ComposeTarget: parseComposeTargetFromMetadata(msg.MetadataJSON),
        CalendarResponse: parseCalendarResponseFromMetadata(msg.MetadataJSON),
        ThreadProviderID: liveThreadProviderId,
        ReplySource: boundSourceCheck.BoundSource,
        Attachments: boundAttachments.Attachments,
      },
    );
    if (!constantTimeDigestEquals(tagMatch[1], expectedDigest)) {
      return { Valid: false, Reason: 'Message content or target changed after approval (content-binding HMAC mismatch).' };
    }
    return { Valid: true };
  }

  private async consumeApprovalRequest(
    req: MJAIAgentRequestEntity,
    messageId: string,
    user: UserInfo,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const existing = parseJsonObject(req.ResponseData);
    req.ResponseData = JSON.stringify({
      ...existing,
      consumedAt: new Date().toISOString(),
      consumedForMessageID: messageId,
    });
    const saved = await this.runInBoundApprovalScope(
      BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
      user.ID,
      req.ID,
      () => req.Save(),
    );
    if (!saved) {
      return {
        Success: false,
        ErrorMessage: req.LatestResult?.CompleteMessage ?? 'Failed to mark approval request consumed.',
      };
    }
    return { Success: true };
  }

  private async runInBoundApprovalScope<T>(
    operationKey: string,
    userId: string,
    targetRecordId: string | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    const scopeManager = ServerOperationScopeManager?.Instance;
    if (scopeManager && typeof scopeManager.RunWithAuthority === 'function') {
      return scopeManager.RunWithAuthority(
        {
          operationKey,
          source: 'ServerEngine',
          allowedEntities: ['MJ: AI Agent Requests'],
          targetRecordId,
          userId,
        },
        work,
      );
    }
    return work();
  }

  private async loadChannelType(provider: IMetadataProvider, user: UserInfo, channelTypeId: string): Promise<MJInboxChannelTypeEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxChannelTypeEntity>(
      { EntityName: 'MJ: Inbox Channel Types', ExtraFilter: `ID = '${EscapeSQLString(channelTypeId)}'`, MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  /**
   * Load a thread accessible to `user`, deciding shared access from the thread's ACCOUNT
   * rather than from thread ownership:
   * - If the account is `Org Shared`, returns `IsSharedGrant: true` whenever `user` passes
   *   `canSendFromAccount` (even if `user` owns the thread), and returns `null` when revoked.
   * - For non-shared accounts, requires `user` to own the thread and returns `IsSharedGrant: false`.
   */
  public async LoadAccessibleThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    bypassCache: boolean = false,
  ): Promise<{ Thread: MJInboxThreadEntity; IsSharedGrant: boolean } | null> {
    if (!this.canReadEntity(provider, user, 'MJ: Inbox Threads')) {
      return null;
    }
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const owned = await this.loadOwnedThread(provider, user, threadId, bypassCache);
    let thread = owned;
    if (!thread) {
      const sysRes = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `ID = '${EscapeSQLString(threadId)}'`,
          MaxRows: 1,
          BypassCache: bypassCache,
          ResultType: 'entity_object',
        },
        systemUser,
      );
      if (!sysRes.Success || sysRes.Results.length === 0) {
        return null;
      }
      thread = sysRes.Results[0];
    }

    const acctRes = await rv.RunView<MJInboxAccountEntity>(
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `ID = '${EscapeSQLString(thread.AccountID)}'`,
        MaxRows: 1,
        BypassCache: bypassCache,
        ResultType: 'entity_object',
      },
      systemUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return null;
    }
    const account = acctRes.Results[0];
    if (account.AccountScope === 'Org Shared') {
      if (!this.canSendFromAccount(user, account)) {
        return null;
      }
      return { Thread: thread, IsSharedGrant: true };
    }
    if (!owned) {
      return null;
    }
    return { Thread: owned, IsSharedGrant: false };
  }

  private async loadAccessibleMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    bypassCache: boolean = false,
  ): Promise<MJInboxMessageEntity | null> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const owned = await this.loadOwnedMessage(provider, user, messageId, bypassCache);
    let msg = owned;
    if (!msg) {
      const sysRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
          MaxRows: 1,
          BypassCache: bypassCache,
          ResultType: 'entity_object',
        },
        systemUser,
      );
      if (!sysRes.Success || sysRes.Results.length === 0) {
        return null;
      }
      msg = sysRes.Results[0];
    }
    const acctRes = await rv.RunView<MJInboxAccountEntity>(
      {
        EntityName: 'MJ: Inbox Accounts',
        ExtraFilter: `ID = '${EscapeSQLString(msg.AccountID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      systemUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return null;
    }
    const account = acctRes.Results[0];
    if (account.AccountScope === 'Org Shared') {
      return this.canSendFromAccount(user, account) ? msg : null;
    }
    return owned ?? null;
  }

  private async loadOwnedThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    bypassCache: boolean = false,
  ): Promise<MJInboxThreadEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        BypassCache: bypassCache,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadOwnedMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    bypassCache: boolean = false,
  ): Promise<MJInboxMessageEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        BypassCache: bypassCache,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  /**
   * Load a message owned by `user` across both personal accounts (under UI RLS) and
   * `Org Shared` accounts (excluded from UI RLS and served only after active grant verification).
   */
  private async loadAccessibleOwnedMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    bypassCache: boolean = false,
  ): Promise<MJInboxMessageEntity | null> {
    const msg = await this.loadAccessibleMessage(provider, user, messageId, bypassCache);
    if (!msg || !msg.OwnerUserID || !UUIDsEqual(msg.OwnerUserID, user.ID)) {
      return null;
    }
    return msg;
  }

  private async loadThreadMessageById(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    messageId: string,
    isSharedGrant: boolean = false,
  ): Promise<MJInboxMessageEntity | null> {
    const readUser = isSharedGrant ? await this.resolveSystemUser(provider, user) : user;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      readUser,
    );
    const msg = res.Success && res.Results.length > 0 ? res.Results[0] : null;
    if (!msg || !UUIDsEqual(msg.ThreadID, threadId)) {
      return null;
    }
    return msg;
  }

  private async loadThreadMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    isSharedGrant: boolean = false,
    bypassCache: boolean = false,
    options?: { MaxRows?: number; NewestFirst?: boolean; ThrowOnError?: boolean },
  ): Promise<MJInboxMessageEntity[]> {
    if (!options) {
      const res = await this.loadThreadMessagesWithStatus(
        provider,
        user,
        threadId,
        isSharedGrant,
        bypassCache,
      );
      return res.Success ? res.Messages : [];
    }
    const readUser = isSharedGrant ? await this.resolveSystemUser(provider, user) : user;
    const deniedMsgFields = isSharedGrant
      ? new Set<string>()
      : this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages');
    const orderBy = buildMessageEffectiveTimeOrderBy(deniedMsgFields, options.NewestFirst === true);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
        OrderBy: orderBy,
        ...(typeof options.MaxRows === 'number' && options.MaxRows > 0 ? { MaxRows: options.MaxRows } : {}),
        BypassCache: bypassCache,
        ResultType: 'entity_object',
      },
      readUser,
    );
    if (!res.Success) {
      if (options.ThrowOnError) {
        throw new Error(
          `InboxService.loadThreadMessages failed for thread '${threadId}': ${res.ErrorMessage ?? 'unknown error'}`,
        );
      }
      return [];
    }
    const filtered = isSharedGrant
      ? res.Results.filter((m) => !(m.IsDraft && (!m.OwnerUserID || !UUIDsEqual(m.OwnerUserID, user.ID))))
      : res.Results;
    return sortMessagesByEffectiveTime(filtered);
  }

  private async loadThreadMessagesWithStatus(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    isSharedGrant: boolean = false,
    bypassCache: boolean = false,
  ): Promise<{ Success: boolean; Messages: MJInboxMessageEntity[] }> {
    const THREAD_MESSAGES_PAGE_SIZE = 200; // explicit positive MaxRows for complete paginated thread history (R4-M11)
    const readUser = isSharedGrant ? await this.resolveSystemUser(provider, user) : user;
    const deniedMsgFields = isSharedGrant
      ? new Set<string>()
      : this.getDeniedReadFields(provider, user, 'MJ: Inbox Messages');
    const orderBy = buildMessageEffectiveTimeOrderBy(deniedMsgFields);
    const rv = RunView.FromMetadataProvider(provider);
    try {
      const allRows: MJInboxMessageEntity[] = [];
      const seenIds = new UUIDSet();
      let offset = 0;
      let expectedTotal: number | null = null;

      while (true) {
        const res = await rv.RunView<MJInboxMessageEntity>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
            OrderBy: orderBy,
            MaxRows: THREAD_MESSAGES_PAGE_SIZE,
            StartRow: offset,
            BypassCache: bypassCache,
            ResultType: 'entity_object',
          },
          readUser,
        );
        if (!res.Success) {
          return { Success: false, Messages: [] };
        }
        // R5-M9: Enforce strict completion & consistency invariants across pages (reject negative,
        // non-integer, or shifting TotalRowCount, missing IDs, overlapping rows, and short pages
        // when TotalRowCount is omitted).
        const pageTotal =
          typeof res.TotalRowCount === 'number' && Number.isFinite(res.TotalRowCount)
            ? res.TotalRowCount
            : res.TotalRowCount !== undefined && res.TotalRowCount !== null
              ? Number.NaN
              : null;
        if (pageTotal !== null) {
          if (!Number.isInteger(pageTotal) || pageTotal < 0) {
            return { Success: false, Messages: [] };
          }
          if (expectedTotal === null) {
            expectedTotal = pageTotal;
          } else if (pageTotal !== expectedTotal) {
            return { Success: false, Messages: [] };
          }
        }
        if (res.Results.length === 0) {
          if (expectedTotal !== null && allRows.length !== expectedTotal) {
            return { Success: false, Messages: [] };
          }
          break;
        }
        let added = 0;
        let duplicates = 0;
        for (const row of res.Results) {
          const rowId = typeof row.ID === 'string' ? row.ID.trim() : '';
          if (!rowId) {
            return { Success: false, Messages: [] };
          }
          if (seenIds.Has(rowId)) {
            duplicates++;
            continue;
          }
          seenIds.Add(rowId);
          allRows.push(row);
          added++;
        }
        if (duplicates > 0 || added === 0) {
          return { Success: false, Messages: [] };
        }
        offset += res.Results.length;
        if (expectedTotal !== null) {
          if (allRows.length > expectedTotal) {
            return { Success: false, Messages: [] };
          }
          if (allRows.length === expectedTotal) break;
          if (offset >= expectedTotal) {
            return { Success: false, Messages: [] };
          }
          continue;
        }
        // When TotalRowCount is omitted, keep paging until an empty page proves exhaustion.
      }
      if (expectedTotal !== null && allRows.length !== expectedTotal) {
        return { Success: false, Messages: [] };
      }

      const filtered = isSharedGrant
        ? allRows.filter((m) => !(m.IsDraft && (!m.OwnerUserID || !UUIDsEqual(m.OwnerUserID, user.ID))))
        : allRows;
      return { Success: true, Messages: sortMessagesByEffectiveTime(filtered) };
    } catch {
      return { Success: false, Messages: [] };
    }
  }

  private async findThreadByProviderThreadId(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    providerThreadId: string,
  ): Promise<MJInboxThreadEntity | null> {
    const isOrgShared = account.AccountScope === 'Org Shared';
    const lookupUser = isOrgShared ? await this.resolveSystemUser(provider, user) : user;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter:
          `AccountID = '${EscapeSQLString(account.ID)}' AND ` +
          `ProviderThreadID = '${EscapeSQLString(providerThreadId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      lookupUser,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async createOutboundThread(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    subject: string,
    bodyText: string,
    isExternal: boolean,
    explicitProviderThreadId?: string | null,
  ): Promise<MJInboxThreadEntity | null> {
    const isOrgShared = account.AccountScope === 'Org Shared';
    const saveUser = isOrgShared ? await this.resolveSystemUser(provider, user) : user;
    const ownerUserId = isOrgShared ? (account.OwnerUserID ?? saveUser.ID) : user.ID;
    const thread = await provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', saveUser);
    thread.AccountID = account.ID;
    thread.OwnerUserID = ownerUserId;
    thread.ProviderThreadID = explicitProviderThreadId?.trim() || `local-thr-${randomUUID()}`;
    thread.Subject = formatThreadSubject(provider, subject);
    thread.Snippet = formatThreadSnippet(provider, bodyText);
    thread.LastMessageAt = new Date();
    thread.UnreadCount = 0;
    thread.MessageCount = 0;
    thread.IsRead = true;
    thread.IsExternalAudience = isExternal;
    thread.Status = 'Open';
    const saved = await RunInInboxServerWriteScope(saveUser.ID, ['MJ: Inbox Threads'], () => thread.Save());
    return saved ? thread : null;
  }

  /**
   * Count `Agent Auto Send` messages authored by `user` over the last hour,
   * including messages on `Org Shared` accounts hidden by UI Read RLS, so
   * `MaxAutoSendsPerHour` can never be bypassed via shared mailboxes.
   *
   * - At queue time (`IncludeInFlight: true`), also counts rows still in `'Queued Undo'`
   *   or `'Sending'` so consecutive sends inside the undo window hit the cap and route
   *   to approval immediately instead of falsely reporting `'Queued Undo'`.
   * - At dispatch time (`IncludeInFlight: false`, `ExcludeMessageID: msg.ID`), counts
   *   recently sent rows and other concurrent `'Sending'` rows, while never counting
   *   the message being dispatched or later `'Queued Undo'` rows.
   */
  private async countAgentSendsLastHour(
    provider: IMetadataProvider,
    user: UserInfo,
    options?: { IncludeInFlight?: boolean; ExcludeMessageID?: string },
  ): Promise<{ Success: boolean; Count?: number; ErrorMessage?: string }> {
    const systemUser = await this.resolveSystemUser(provider, user);
    const cutoffIso = new Date(Date.now() - ONE_HOUR_MS).toISOString();
    const excludeClause = options?.ExcludeMessageID
      ? ` AND ID <> '${EscapeSQLString(options.ExcludeMessageID)}'`
      : '';
    const windowClause = options?.IncludeInFlight
      ? `(SentAt >= '${cutoffIso}' OR OutboxState IN ('Queued Undo', 'Sending'))`
      : `(SentAt >= '${cutoffIso}' OR OutboxState = 'Sending')`;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID'],
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND AuthoredBy = 'Agent Auto Send' AND ${windowClause}${excludeClause}`,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!res.Success) {
      const errorMessage = res.ErrorMessage?.trim() || 'Failed to count recent agent auto-sends.';
      LogError(`InboxService.countAgentSendsLastHour failed for user '${user.ID}': ${errorMessage}`);
      return { Success: false, ErrorMessage: errorMessage };
    }
    return { Success: true, Count: res.Results.length };
  }

  private async createApprovalRequest(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    subject: string,
    bodyText: string,
    recipients: ReadonlyArray<InboxRecipient>,
    reasons: ReadonlyArray<string>,
    trustedAgentId: string | null,
    trustedAgentRunId: string | null,
    dispatchOptions?: ApprovalBindingDispatchOptions,
    replySourcePreview?: ApprovalReplySourcePreview | null,
  ): Promise<{ ApprovalRequestID: string | null; ErrorMessage?: string }> {
    const agentId = trustedAgentId || (await this.resolveApprovalAgentId(provider, user, trustedAgentRunId));
    if (!agentId) {
      return {
        ApprovalRequestID: null,
        ErrorMessage: 'Trusted AgentID could not be resolved from execution context.',
      };
    }

    const normalizedMessageKind = normalizeApprovalMessageKind(dispatchOptions?.MessageKind);
    const normalizedComposeTarget = normalizeApprovalComposeTarget(dispatchOptions?.ComposeTarget);
    const normalizedCalendarResponse = normalizeApprovalCalendarResponse(dispatchOptions?.CalendarResponse);
    const normalizedThreadProviderId = NormalizeThreadProviderTarget(dispatchOptions?.ThreadProviderID);
    const normalizedReplySource = NormalizeBoundReplySource(dispatchOptions?.ReplySource);
    const normalizedAttachments = NormalizeApprovalAttachments(dispatchOptions?.Attachments);
    const bindingDigest = ComputeApprovalBindingDigest(
      messageId,
      recipients,
      subject,
      bodyText,
      this.hmacSecret,
      {
        MessageKind: normalizedMessageKind,
        ComposeTarget: normalizedComposeTarget,
        CalendarResponse: normalizedCalendarResponse,
        ThreadProviderID: normalizedThreadProviderId,
        ReplySource: normalizedReplySource,
        Attachments: normalizedAttachments,
      },
    );
    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', user);
    req.AgentID = agentId;
    req.RequestedAt = new Date();
    req.RequestForUserID = user.ID;
    req.Status = 'Requested';
    req.Request =
      JSON.stringify({
        Type: 'InboxSendApproval',
        MessageID: messageId,
        MessageKind: normalizedMessageKind,
        Subject: subject,
        Recipients: recipients,
        BodyPreview: bodyText.slice(0, APPROVAL_BODY_PREVIEW_MAX_LENGTH),
        ThreadProviderID: normalizedThreadProviderId,
        ComposeTarget: normalizedComposeTarget,
        CalendarResponse: normalizedCalendarResponse,
        Attachments: normalizedAttachments,
        ReplySource: normalizedReplySource
          ? {
              MessageID: normalizedReplySource.MessageID,
              ProviderMessageID: normalizedReplySource.ProviderMessageID,
              CanonicalDigest: normalizedReplySource.CanonicalDigest,
              SenderName: replySourcePreview?.SenderName ?? null,
              SenderAddress: replySourcePreview?.SenderAddress ?? null,
              Subject: replySourcePreview?.Subject ?? null,
              BodyPreview: replySourcePreview?.BodyPreview ?? '',
            }
          : null,
        Reasons: reasons,
      }) + ` [approval-binding:${bindingDigest}]`;
    req.ExpiresAt = new Date(Date.now() + APPROVAL_REQUEST_TTL_MS);

    const saved = await this.runInBoundApprovalScope(
      BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
      user.ID,
      undefined,
      () => req.Save(),
    );
    if (!saved) {
      return {
        ApprovalRequestID: null,
        ErrorMessage: req.LatestResult?.CompleteMessage ?? 'Failed to save MJ: AI Agent Requests row.',
      };
    }
    return { ApprovalRequestID: req.ID };
  }

  private async resolveApprovalAgentId(
    provider: IMetadataProvider,
    user: UserInfo,
    trustedAgentRunId: string | null,
  ): Promise<string | null> {
    if (!trustedAgentRunId) {
      return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const runRes = await rv.RunView<{ AgentID: string }>(
      {
        EntityName: 'MJ: AI Agent Runs',
        Fields: ['AgentID'],
        ExtraFilter: `ID = '${EscapeSQLString(trustedAgentRunId)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    if (runRes.Success && runRes.Results.length > 0 && runRes.Results[0].AgentID) {
      return runRes.Results[0].AgentID;
    }
    return null;
  }

  /**
   * Fail-fast structural check on untrusted `Recipients` before loading account/driver metadata.
   * Full address-format checks run after driver resolution so conversation channels (Teams, Slack,
   * MJ Collaboration) can accept non-email identifiers while mail channels still enforce valid emails.
   */
  private prevalidateCallerRecipientsStructure(
    raw: unknown,
    allowEmptyOrOmitted: boolean,
  ): string | null {
    if (raw === undefined) {
      return allowEmptyOrOmitted ? null : 'Recipients must be a non-empty array of recipient objects.';
    }
    // R4-H15: Distinguish explicit null (always invalid) from omitted undefined.
    if (raw === null) {
      return 'Recipients must be an array of recipient objects (null is not allowed).';
    }
    if (!Array.isArray(raw)) {
      return 'Recipients must be a non-empty array of recipient objects.';
    }
    if (raw.length === 0) {
      return allowEmptyOrOmitted ? null : 'Recipients must be a non-empty array of recipient objects.';
    }
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return `Recipient at index ${i} must be an object.`;
      }
    }
    return null;
  }

  /**
   * Normalize caller-supplied recipients using the resolved channel driver's shape contract.
   * For conversation-shaped replies, strips blank-address UI placeholders (e.g. Entra GUIDs
   * cleared in UI state) so live conversation audience resolution runs cleanly.
   */
  private normalizeCallerRecipientsForDriver(
    raw: unknown,
    isReplyLike: boolean,
    isConversationCompose: boolean,
    driver: BaseInboxChannelProvider,
  ): { Ok: true; Recipients: InboxRecipient[] } | { Ok: false; ErrorMessage: string } {
    if (raw === null) {
      return {
        Ok: false,
        ErrorMessage: 'Recipients must be an array of recipient objects (null is not allowed).',
      };
    }
    const hasCallerRecipients =
      raw !== undefined &&
      !(Array.isArray(raw) && raw.length === 0);

    if (!hasCallerRecipients) {
      if (isReplyLike || isConversationCompose) {
        return { Ok: true, Recipients: [] };
      }
      try {
        return { Ok: true, Recipients: ValidateAndNormalizeRecipients(raw) };
      } catch (err) {
        return { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
      }
    }

    const isConversationDriver = driver.Capabilities?.Shape === 'Conversation';
    let candidateList: unknown = raw;
    if (isConversationDriver && isReplyLike && Array.isArray(raw)) {
      const filtered: unknown[] = [];
      for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          filtered.push(entry);
          continue;
        }
        const rec = entry as Record<string, unknown>;
        const rawAddress = rec['Address'];
        // R4-H15 + R5-M4: Any explicit non-string Address (including `null`, numbers, objects) is
        // malformed input and MUST fail validation, NEVER silently stripped as a UI chat placeholder!
        if ('Address' in rec && rawAddress !== undefined && typeof rawAddress !== 'string') {
          filtered.push(entry);
          continue;
        }
        const addr = typeof rawAddress === 'string' ? rawAddress.trim() : '';
        if (addr.length > 0) {
          filtered.push(entry);
          continue;
        }
        // Only strip explicit UI chat placeholders carrying a verified Name or ExternalUserID
        // (e.g. Entra GUIDs masked in UI state); malformed empty objects `{}` MUST fail validation.
        const hasPlaceholderIdentity =
          (typeof rec['ExternalUserID'] === 'string' && rec['ExternalUserID'].trim().length > 0) ||
          (typeof rec['Name'] === 'string' && rec['Name'].trim().length > 0);
        if (!hasPlaceholderIdentity) {
          filtered.push(entry);
        }
      }
      if (filtered.length === 0) {
        return { Ok: true, Recipients: [] };
      }
      candidateList = filtered;
    }

    try {
      const normalized = ValidateAndNormalizeRecipients(candidateList, {
        RequireEmailAddress: !isConversationDriver,
      });
      return { Ok: true, Recipients: normalized };
    } catch (err) {
      return { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Canonical server-authoritative audience resolution and HMAC `AudienceHash` calculation.
   * Shared identically across `GetThread`, `PreviewAudience`, `SendOrReply`, `SendDraft`, and
   * `claimAndDispatchMessageInner` so preview, queue, and dispatch can never disagree on
   * effective internal domains, driver-specific classification, or `AudienceHash`.
   */
  private async resolveAuthoritativeAudience(params: {
    provider: IMetadataProvider;
    user: UserInfo;
    account: MJInboxAccountEntity;
    channelType: MJInboxChannelTypeEntity;
    driver: BaseInboxChannelProvider;
    orgInternalDomains: ReadonlyArray<string>;
    internalDomainsLockedByLowerTier?: boolean;
    threadProviderId: string | null | undefined;
    messageKind: MJInboxMessageEntity['MessageKind'];
    threadMessages: ReadonlyArray<MJInboxMessageEntity>;
    callerRecipients: ReadonlyArray<InboxRecipient>;
    /** Explicit caller-supplied recipient override passed to conversation resolvers (defaults to `callerRecipients`). */
    requestedOverrideRecipients?: ReadonlyArray<InboxRecipient>;
    /** Deliberately approved member additions (e.g. from saved draft metadata) kept distinct from echoed rosters (R5-H5). */
    explicitAddedRecipients?: ReadonlyArray<InboxRecipient>;
    /** True when the caller supplied an ExpectedAudienceHash confirming a reviewed roster (R5-H5). */
    hasExpectedAudienceHash?: boolean;
    useCanonicalReplyFallback: boolean;
    composeTarget?: InboxComposeTarget | null;
    mode: 'preview' | 'queue' | 'dispatch';
  }): Promise<
    | {
        Ok: true;
        Recipients: InboxRecipient[];
        HasExternalRecipient: boolean;
        AudienceHash: string;
        EffectiveInternalDomains: string[];
        LiveConversationAuthoritative: boolean;
        PreservedExplicitRecipients?: InboxRecipient[];
      }
    | { Ok: false; ErrorMessage: string }
  > {
    const effectiveInternalDomains = ResolveEffectiveInternalDomains(
      params.orgInternalDomains,
      params.account.AddressOrHandle,
      { LockedByLowerTier: params.internalDomainsLockedByLowerTier },
    );
    const channelCtx = this.buildChannelContext(
      params.provider,
      params.user,
      params.channelType,
      params.account,
      effectiveInternalDomains,
      params.internalDomainsLockedByLowerTier,
    );

    const requestedForConversation =
      params.requestedOverrideRecipients !== undefined
        ? params.requestedOverrideRecipients
        : params.callerRecipients;

    let liveConversationAudience: InboxConversationAudienceResult | null = null;
    try {
      liveConversationAudience =
        typeof params.driver.ResolveConversationReplyAudience === 'function'
          ? await params.driver.ResolveConversationReplyAudience(channelCtx, {
              ThreadProviderID: params.threadProviderId,
              MessageKind: params.messageKind,
              RequestedRecipients: requestedForConversation,
              ExplicitAddedRecipients: params.explicitAddedRecipients,
              HasExpectedAudienceHash: params.hasExpectedAudienceHash,
              ComposeTarget: params.composeTarget,
              ThreadMessages: params.threadMessages,
              Mode: params.mode,
            })
          : null;
    } catch (err) {
      return { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (liveConversationAudience?.ErrorMessage) {
      return { Ok: false, ErrorMessage: liveConversationAudience.ErrorMessage };
    }

    const liveAuthoritative = Boolean(liveConversationAudience?.Authoritative);
    const rawAudience = liveAuthoritative
      ? liveConversationAudience!.Recipients
      : params.useCanonicalReplyFallback
        ? BuildCanonicalReplyAudience(
            params.threadMessages,
            params.messageKind,
            params.account.AddressOrHandle ?? params.user.Email,
            params.callerRecipients,
            effectiveInternalDomains,
          )
        : params.callerRecipients;

    const requireEmailAddr = params.driver.Capabilities?.Shape !== 'Conversation' && !liveAuthoritative;
    let finalValidated: InboxRecipient[];
    try {
      finalValidated = ValidateAndNormalizeRecipients(rawAudience, {
        RequireEmailAddress: requireEmailAddr,
      });
    } catch (err) {
      return { Ok: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }

    // R4-M3: On non-conversation Email drivers, normalize same-domain email IsExternal flags
    // consistently BEFORE every AudienceHash calculation (Preview, UpdateDraft, SendOrReply,
    // SendDraft, Dispatch) while preserving confirmed cross-tenant guest flags on Teams.
    const isConversationTarget = isConversationTargetForDriver(
      params.driver,
      params.threadProviderId,
      params.composeTarget,
    );
    const audienceForClassification =
      !isConversationTarget && params.driver.DriverClass !== 'TeamsDelegatedChat'
        ? normalizeStoredEmailDraftRecipients(finalValidated, effectiveInternalDomains)
        : finalValidated;

    const resolvedAudience =
      typeof params.driver.ResolveReplyAudience === 'function'
        ? params.driver.ResolveReplyAudience(
            audienceForClassification,
            this.hmacSecret,
            effectiveInternalDomains,
          )
        : this.resolveDefaultReplyAudience(audienceForClassification, effectiveInternalDomains);
    return {
      Ok: true,
      Recipients: resolvedAudience.Recipients,
      HasExternalRecipient: resolvedAudience.HasExternalRecipient,
      AudienceHash: resolvedAudience.AudienceHash,
      EffectiveInternalDomains: effectiveInternalDomains,
      LiveConversationAuthoritative: liveAuthoritative,
      ...(liveConversationAudience?.PreservedExplicitRecipients
        ? { PreservedExplicitRecipients: liveConversationAudience.PreservedExplicitRecipients }
        : {}),
    };
  }

  private resolveDefaultReplyAudience(
    recipients: ReadonlyArray<InboxRecipient>,
    effectiveInternalDomains: ReadonlyArray<string>,
  ): { Recipients: InboxRecipient[]; HasExternalRecipient: boolean; AudienceHash: string } {
    const classified = ClassifyRecipientsServerSide(recipients, effectiveInternalDomains);
    return {
      Recipients: classified,
      HasExternalRecipient: classified.some((r) => r.IsExternal),
      AudienceHash: ComputeAudienceHash(classified, this.hmacSecret),
    };
  }

  /**
   * Resolve a thread's preview `AudienceHash` and caller-visible authoritative recipient roster
   * for `GetThread` without ever throwing when the backing source is unavailable.
   * Returns `{ AudienceHash: null, AudienceRecipients: null }` when a live-audience lookup fails
   * so stale stored recipients are never hashed as current; outbound sends remain fail-closed.
   */
  private async resolveNonFatalThreadAudience(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity | null,
    threadProviderId: string | null | undefined,
    threadMessages: ReadonlyArray<MJInboxMessageEntity>,
    fallbackRecipients: InboxRecipient[],
    internalDomains: ReadonlyArray<string>,
  ): Promise<{ AudienceHash: string | null; AudienceRecipients: InboxRecipient[] | null }> {
    if (account) {
      const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
      if (channelType) {
        try {
          const driver = this.ChannelRegistry.ResolveDriver(channelType);
          const resolved = await this.resolveAuthoritativeAudience({
            provider,
            user,
            account,
            channelType,
            driver,
            orgInternalDomains: internalDomains,
            threadProviderId,
            messageKind: 'Reply',
            threadMessages,
            callerRecipients: [],
            useCanonicalReplyFallback: true,
            mode: 'preview',
          });
          if (!resolved.Ok) {
            return { AudienceHash: null, AudienceRecipients: null };
          }
          // R4-M12: Calendar RSVPs target the organizer (or attendees when owner is organizer),
          // not the full invitee correspondent union — return the verified RSVP audience directly.
          const isCalendarThread =
            Boolean(threadProviderId && ParseCalendarThreadProviderId(threadProviderId)) ||
            threadMessages.some((m) => !m.IsDraft && m.SourceChannelKind === 'Calendar');
          // R3-H4 + R4-H11: Return the authoritative recipient roster alongside the hash so the
          // client renders the exact same set bound to AudienceHash. Keep history parity check as
          // an additional safeguard for legacy callers that only read thread.Messages/AudienceHash.
          if (
            resolved.LiveConversationAuthoritative &&
            !isCalendarThread &&
            !doesConversationMessageHistoryReflectAudience(
              threadMessages,
              resolved.Recipients,
              account.AddressOrHandle ?? user.Email,
              resolved.EffectiveInternalDomains,
            )
          ) {
            return { AudienceHash: null, AudienceRecipients: null };
          }
          return {
            AudienceHash: resolved.AudienceHash,
            AudienceRecipients: resolved.Recipients,
          };
        } catch {
          return { AudienceHash: null, AudienceRecipients: null };
        }
      }
    }

    if (fallbackRecipients.length === 0) {
      return { AudienceHash: null, AudienceRecipients: null };
    }
    return {
      AudienceHash: ComputeAudienceHash(fallbackRecipients, this.hmacSecret),
      AudienceRecipients: fallbackRecipients,
    };
  }

  /**
   * Resolve draft reply recipients non-fatally for `DraftReply` and extension `ProposeDraft`.
   * When a live conversation/calendar audience lookup fails because the source is unavailable,
   * returns `[]` instead of throwing or stamping stale stored recipients — `SendDraft` remains
   * strictly fail-closed and re-resolves the live audience before sending.
   */
  private async resolveNonFatalDraftAudience(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity | null,
    channelType: MJInboxChannelTypeEntity | null,
    threadProviderId: string | null | undefined,
    threadMessages: ReadonlyArray<MJInboxMessageEntity>,
    messageKind: MJInboxMessageEntity['MessageKind'],
    fallbackRecipients: InboxRecipient[],
    internalDomains: ReadonlyArray<string>,
  ): Promise<InboxRecipient[]> {
    if (!account || !channelType) {
      return fallbackRecipients;
    }
    try {
      const driver = this.ChannelRegistry.ResolveDriver(channelType);
      const resolved = await this.resolveAuthoritativeAudience({
        provider,
        user,
        account,
        channelType,
        driver,
        orgInternalDomains: internalDomains,
        threadProviderId,
        messageKind,
        threadMessages,
        callerRecipients: [],
        useCanonicalReplyFallback: true,
        mode: 'preview',
      });
      if (resolved.Ok) {
        return resolved.Recipients;
      }
      return [];
    } catch {
      return [];
    }
  }

  private async loadDefaultResolver(provider: IMetadataProvider, user: UserInfo): Promise<MJInboxEntityResolverEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxEntityResolverEntity>(
      { EntityName: 'MJ: Inbox Entity Resolvers', ExtraFilter: "IsEnabled = 1 AND DriverClass <> 'SemanticSpan'", OrderBy: 'Priority ASC', MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadPromotionSink(provider: IMetadataProvider, user: UserInfo, driverClass: string): Promise<MJInboxPromotionSinkEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxPromotionSinkEntity>(
      { EntityName: 'MJ: Inbox Promotion Sinks', ExtraFilter: `DriverClass = '${EscapeSQLString(driverClass)}' AND IsActive = 1`, MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadTagsForThread(provider: IMetadataProvider, user: UserInfo, threadId: string): Promise<string[]> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity) return [];
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ Tag?: string | null; TagID?: string | null }>(
      {
        EntityName: 'MJ: Tagged Items',
        Fields: ['Tag', 'TagID'],
        ExtraFilter: `EntityID = '${EscapeSQLString(threadEntity.ID)}' AND RecordID = '${EscapeSQLString(threadId)}'`,
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || res.Results.length === 0) return [];
    const missingIds = res.Results
      .filter((r) => !r.Tag && typeof r.TagID === 'string' && r.TagID.length > 0)
      .map((r) => r.TagID as string);
    const resolvedById =
      missingIds.length > 0 ? await this.resolveTagNamesById(provider, user, missingIds) : new UUIDMap<string>();
    const names = res.Results
      .map((r) => (r.Tag && r.Tag.trim() ? r.Tag.trim() : r.TagID ? (resolvedById.Get(r.TagID) ?? '') : ''))
      .filter(Boolean);
    return ComputeMergedSourceTags([], names, 'replace');
  }

  private async loadThreadIdsForTag(provider: IMetadataProvider, user: UserInfo, tagName: string): Promise<string[]> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity) return [];
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ RecordID: string }>(
      {
        EntityName: 'MJ: Tagged Items',
        Fields: ['RecordID'],
        ExtraFilter: `EntityID = '${EscapeSQLString(threadEntity.ID)}' AND Tag = '${EscapeSQLString(tagName)}'`,
        ResultType: 'simple',
      },
      user,
    );
    return res.Success ? res.Results.map((r) => r.RecordID).filter(Boolean) : [];
  }
}

function isInboxAdmin(user: UserInfo): boolean {
  return user.IsOwner;
}

function getStoredDispatchFailureKind(msg: Pick<MJInboxMessageEntity, 'GovernanceDecisionJSON' | 'OutboxError'>): InboxDispatchFailureKind {
  const decision = parseJsonObject(msg.GovernanceDecisionJSON);
  if (decision.DispatchFailureKind === 'Definite') {
    return 'Definite';
  }
  if (decision.DispatchFailureKind === 'Unknown') {
    return 'Unknown';
  }
  // Fail-closed fallback: only explicit [DEFINITE] prefix permits retry when JSON marker is absent.
  if (typeof msg.OutboxError === 'string' && msg.OutboxError.startsWith('[DEFINITE]')) {
    return 'Definite';
  }
  return 'Unknown';
}

function isRealSyncedThreadMessage(
  msg: Pick<MJInboxMessageEntity, 'IsDraft' | 'OutboxState' | 'ProviderMessageID'>,
): boolean {
  if (msg.IsDraft) return false;
  if (msg.OutboxState === 'Cancelled' || msg.OutboxState === 'Failed') return false;
  return !IsPlaceholderProviderMessageId(msg.ProviderMessageID);
}

function computeSyncedThreadCursorTimestamp(
  syncedMessages: ReadonlyArray<Pick<MJInboxMessageEntity, 'MetadataJSON' | 'ReceivedAt' | 'SentAt'>>,
  sourceKind: MJInboxMessageEntity['SourceChannelKind'],
): string | null {
  if (syncedMessages.length === 0) {
    return null;
  }
  if (sourceKind === 'Slack') {
    let highestTs: string | null = null;
    for (const msg of syncedMessages) {
      const rawTs = parseJsonObject(msg.MetadataJSON).ts;
      if (typeof rawTs !== 'string' || !rawTs.trim()) {
        // An immediately-sent outbound Slack message may omit MetadataJSON.ts; defer cursor
        // computation to the driver's MessageIDs-scoped lookup so its real Ts is included.
        return null;
      }
      const cleaned = rawTs.trim();
      if (!highestTs || CompareSlackTs(cleaned, highestTs) > 0) {
        highestTs = cleaned;
      }
    }
    return highestTs;
  }
  if (sourceKind === 'Teams') {
    let latestMs: number | null = null;
    for (const msg of syncedMessages) {
      const rawTime = msg.ReceivedAt ?? msg.SentAt;
      if (!rawTime) continue;
      const ms = new Date(rawTime).getTime();
      if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) {
        latestMs = ms;
      }
    }
    return latestMs !== null ? new Date(latestMs).toISOString() : null;
  }
  return null;
}

const TEAMS_UNREAD_CURSOR_STEP_MS = 1000; // 1 second before latest message so Graph markChatUnreadForUser leaves it strictly unread

function computeTeamsUnreadCursorTimestamp(
  syncedMessages: ReadonlyArray<Pick<MJInboxMessageEntity, 'Direction' | 'ReceivedAt' | 'SentAt'>>,
): string | null {
  if (syncedMessages.length === 0) {
    return null;
  }
  const inbound = syncedMessages.filter((m) => m.Direction !== 'Outbound');
  const pool = inbound.length > 0 ? inbound : syncedMessages;
  let latestMs: number | null = null;
  for (const msg of pool) {
    const rawTime = msg.ReceivedAt ?? msg.SentAt;
    if (!rawTime) continue;
    const ms = new Date(rawTime).getTime();
    if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) {
      latestMs = ms;
    }
  }
  if (latestMs === null) {
    return null;
  }
  return new Date(Math.max(0, latestMs - TEAMS_UNREAD_CURSOR_STEP_MS)).toISOString();
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function validateOptionalBooleanField(
  value: unknown,
  fieldName: string,
): { Ok: true; Value: boolean } | { Ok: false; ErrorMessage: string } {
  if (value === undefined) {
    return { Ok: true, Value: false };
  }
  if (typeof value === 'boolean') {
    return { Ok: true, Value: value };
  }
  return { Ok: false, ErrorMessage: `${fieldName} must be a boolean value.` };
}

function validateOptionalStringField(
  value: unknown,
  fieldName: string,
): { Ok: true; Value: string | undefined } | { Ok: false; ErrorMessage: string } {
  if (value === undefined || value === null) {
    return { Ok: true, Value: undefined };
  }
  if (typeof value === 'string') {
    return { Ok: true, Value: value };
  }
  return { Ok: false, ErrorMessage: `${fieldName} must be a string value.` };
}

function parsePersistedRecipientsValidated(
  raw: string | null | undefined,
): {
  State: 'missing' | 'empty' | 'valid' | 'corrupt';
  Recipients: InboxRecipient[];
  ErrorMessage?: string;
} {
  if (raw === undefined || raw === null) {
    return { State: 'missing', Recipients: [] };
  }
  // R6-9: A persisted whitespace-only/empty string is malformed JSON, NOT absent metadata!
  if (!raw.trim()) {
    return {
      State: 'corrupt',
      Recipients: [],
      ErrorMessage: 'Stored draft RecipientsJSON is empty or whitespace.',
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      State: 'corrupt',
      Recipients: [],
      ErrorMessage: 'Stored draft RecipientsJSON is corrupted or invalid JSON.',
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      State: 'corrupt',
      Recipients: [],
      ErrorMessage: 'Stored draft RecipientsJSON must be a JSON array.',
    };
  }
  if (parsed.length === 0) {
    return { State: 'empty', Recipients: [] };
  }
  const out: InboxRecipient[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        State: 'corrupt',
        Recipients: [],
        ErrorMessage: `Stored draft recipient at index ${i} is malformed.`,
      };
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec['Address'] !== 'string' || !rec['Address'].trim()) {
      return {
        State: 'corrupt',
        Recipients: [],
        ErrorMessage: `Stored draft recipient at index ${i} is missing a valid Address.`,
      };
    }
    const roleRaw = rec['Role'];
    let role: InboxRecipient['Role'] = 'To';
    if (roleRaw !== undefined) {
      if (roleRaw !== 'To' && roleRaw !== 'CC' && roleRaw !== 'BCC') {
        return {
          State: 'corrupt',
          Recipients: [],
          ErrorMessage: `Stored draft recipient at index ${i} has an invalid Role.`,
        };
      }
      role = roleRaw;
    }
    out.push({
      Address: rec['Address'].trim(),
      Name: typeof rec['Name'] === 'string' && rec['Name'].trim() ? rec['Name'].trim() : undefined,
      ...(typeof rec['ExternalUserID'] === 'string' && rec['ExternalUserID'].trim()
        ? { ExternalUserID: rec['ExternalUserID'].trim() }
        : {}),
      Role: role,
      IsExternal: rec['IsExternal'] === true,
    });
  }
  return { State: 'valid', Recipients: out };
}

function isConversationTargetForDriver(
  driver: BaseInboxChannelProvider,
  threadProviderId: string | null | undefined,
  composeTarget: InboxComposeTarget | null | undefined,
): boolean {
  if (driver.Capabilities?.Shape === 'Conversation') {
    return true;
  }
  if (composeTarget && (composeTarget.Source === 'Slack' || composeTarget.Source === 'Teams')) {
    return true;
  }
  if (driver.DriverClass === 'LocalJsonMultiSource' && threadProviderId) {
    return Boolean(
      ParseSlackThreadProviderId(threadProviderId) ||
        ParseTeamsThreadProviderId(threadProviderId) ||
        ParseCalendarThreadProviderId(threadProviderId),
    );
  }
  return false;
}

function normalizeStoredEmailDraftRecipients(
  recipients: ReadonlyArray<InboxRecipient>,
  effectiveInternalDomains: ReadonlyArray<string>,
): InboxRecipient[] {
  const domainSet = new Set(
    effectiveInternalDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
  );
  if (domainSet.size === 0) {
    return [...recipients];
  }
  return recipients.map((r) => {
    const addr = r.Address.trim();
    const at = addr.lastIndexOf('@');
    const domain = at >= 0 ? addr.slice(at + 1).trim().toLowerCase() : '';
    if (domain.length > 0 && domainSet.has(domain)) {
      return { ...r, IsExternal: false };
    }
    return { ...r };
  });
}

function doesConversationMessageHistoryReflectAudience(
  messages: ReadonlyArray<MJInboxMessageEntity>,
  resolvedRecipients: ReadonlyArray<InboxRecipient>,
  selfAddress: string | null | undefined,
  effectiveInternalDomains: ReadonlyArray<string>,
): boolean {
  const selfLower = (selfAddress ?? '').trim().toLowerCase();
  const domainSet = new Set(
    effectiveInternalDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
  );
  const extractDomain = (addr: string): string => {
    const at = addr.lastIndexOf('@');
    return at >= 0 ? addr.slice(at + 1).trim().toLowerCase() : '';
  };

  // Prefer the newest persisted chatParticipants snapshot from an eligible message (R4-M10).
  let displayed: Array<{ Key: string; IsExternal: boolean }> = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const msgRow = messages[i];
    if (!msgRow) continue;
    if (msgRow.IsDraft || msgRow.MessageKind === 'Draft') continue;
    if (msgRow.OutboxState && msgRow.OutboxState !== 'None' && msgRow.OutboxState !== 'Sent') continue;
    const chatParts = parseChatParticipantsFromMetadataJson(msgRow.MetadataJSON);
    if (chatParts.length > 0) {
      const others = chatParts.filter((p) => {
        if (p.IsSelf) return false;
        const addrLower = (p.Address ?? '').trim().toLowerCase();
        return !(selfLower && addrLower && addrLower === selfLower);
      });
      const chosen = others.length > 0 ? others : chatParts;
      const seen = new Set<string>();
      for (const p of chosen) {
        const addr = (p.Address || p.ExternalUserID || p.Name || '').trim();
        if (!addr) continue;
        const key = addr.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const isEmail = addr.includes('@') && !addr.toLowerCase().startsWith('teams-chat:') && !IsUuidIdentifier(addr);
        const isExt = isEmail && domainSet.size > 0
          ? Boolean(p.IsExternal) || !domainSet.has(extractDomain(addr))
          : Boolean(p.IsExternal);
        displayed.push({ Key: key, IsExternal: isExt });
      }
      break;
    }
  }

  // Fallback for Slack / MJ Collaboration threads without chatParticipants metadata: compare
  // against eligible message correspondents (matching inbox-remote-adapter.ts).
  if (displayed.length === 0) {
    const seen = new Set<string>();
    for (const m of messages) {
      if (m.IsDraft || m.MessageKind === 'Draft') continue;
      if (m.OutboxState && m.OutboxState !== 'None' && m.OutboxState !== 'Sent') continue;
      const candidates: Array<{ Addr: string; IsExternal: boolean }> = [];
      if (m.SenderAddress?.trim()) {
        candidates.push({ Addr: m.SenderAddress.trim(), IsExternal: false });
      }
      for (const r of parseRecipientsStrict(m.RecipientsJSON)) {
        if (r.Role === 'BCC') continue;
        if (r.Address.trim()) {
          candidates.push({ Addr: r.Address.trim(), IsExternal: Boolean(r.IsExternal) });
        }
      }
      for (const c of candidates) {
        const key = c.Addr.toLowerCase();
        if ((selfLower && key === selfLower) || seen.has(key)) continue;
        seen.add(key);
        const domain = extractDomain(c.Addr);
        const isExt = c.Addr.includes('@') && domainSet.size > 0
          ? c.IsExternal || !domainSet.has(domain)
          : c.IsExternal;
        displayed.push({ Key: key, IsExternal: isExt });
      }
    }
  }

  if (displayed.length !== resolvedRecipients.length) {
    return false;
  }
  const displayedSig = displayed
    .map((d) => `${d.Key}:${d.IsExternal ? '1' : '0'}`)
    .sort()
    .join('|');
  const resolvedSig = resolvedRecipients
    .map((r) => `${r.Address.trim().toLowerCase()}:${r.IsExternal ? '1' : '0'}`)
    .sort()
    .join('|');
  return displayedSig === resolvedSig;
}

function parseExplicitAddedRecipientsFromMetadata(metadataJson: string | null | undefined): InboxRecipient[] {
  const obj = parseJsonObject(metadataJson);
  const raw = obj['explicitAddedRecipients'];
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }
  const out: InboxRecipient[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const addr = typeof rec['Address'] === 'string' ? rec['Address'].trim() : '';
    if (!addr) continue;
    const roleRaw = rec['Role'];
    const role: InboxRecipient['Role'] =
      roleRaw === 'CC' || roleRaw === 'BCC' || roleRaw === 'To' ? roleRaw : 'To';
    out.push({
      Address: addr,
      Name: typeof rec['Name'] === 'string' && rec['Name'].trim() ? rec['Name'].trim() : undefined,
      ...(typeof rec['ExternalUserID'] === 'string' && rec['ExternalUserID'].trim()
        ? { ExternalUserID: rec['ExternalUserID'].trim() }
        : {}),
      Role: role,
      IsExternal: Boolean(rec['IsExternal']),
    });
  }
  return out;
}

function parseComposeTargetFromMetadata(metadataJson: string | null | undefined): InboxComposeTarget | null {
  const obj = parseJsonObject(metadataJson);
  const raw = obj.composeTarget;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate.Source === 'Email') {
    return { Source: 'Email' };
  }
  if (candidate.Source === 'Slack' && typeof candidate.ChannelID === 'string' && candidate.ChannelID.trim()) {
    return {
      Source: 'Slack',
      ChannelID: candidate.ChannelID.trim(),
      ThreadTs: typeof candidate.ThreadTs === 'string' && candidate.ThreadTs.trim() ? candidate.ThreadTs.trim() : null,
    };
  }
  if (candidate.Source === 'Teams' && typeof candidate.ChatID === 'string' && candidate.ChatID.trim()) {
    return { Source: 'Teams', ChatID: candidate.ChatID.trim() };
  }
  return null;
}

function parseCalendarResponseFromMetadata(
  metadataJson: string | null | undefined,
): InboxCalendarRsvpResponse | null {
  const obj = parseJsonObject(metadataJson);
  const raw = obj.calendarResponse;
  if (raw === 'Accept' || raw === 'TentativelyAccept' || raw === 'Decline') {
    return raw;
  }
  return null;
}

type ParsedBoundThreadProviderId =
  | { Present: false; Valid: true; Value: null }
  | { Present: true; Valid: true; Value: string | null }
  | { Present: true; Valid: false; Value: null };

function parseBoundThreadProviderIdFromMetadata(
  metadataJson: string | null | undefined,
): ParsedBoundThreadProviderId {
  const obj = parseJsonObject(metadataJson);
  if (!Object.prototype.hasOwnProperty.call(obj, 'boundThreadProviderId')) {
    return { Present: false, Valid: true, Value: null };
  }
  const raw = obj.boundThreadProviderId;
  if (raw === null) {
    return { Present: true, Valid: true, Value: null };
  }
  if (typeof raw !== 'string') {
    return { Present: true, Valid: false, Value: null };
  }
  const trimmed = raw.trim();
  const normalized = NormalizeThreadProviderTarget(trimmed);
  if (!normalized || normalized !== trimmed) {
    return { Present: true, Valid: false, Value: null };
  }
  return { Present: true, Valid: true, Value: normalized };
}

type ParsedBoundReplySource =
  | { Present: false; Valid: true; Value: null }
  | { Present: true; Valid: true; Value: BoundReplySource | null }
  | { Present: true; Valid: false; Value: null };

function parseBoundReplySourceFromMetadata(
  metadataJson: string | null | undefined,
): ParsedBoundReplySource {
  const obj = parseJsonObject(metadataJson);
  if (!Object.prototype.hasOwnProperty.call(obj, 'boundReplySource')) {
    return { Present: false, Valid: true, Value: null };
  }
  const raw = obj.boundReplySource;
  if (raw === null) {
    return { Present: true, Valid: true, Value: null };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { Present: true, Valid: false, Value: null };
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.MessageID !== 'string' ||
    typeof candidate.ProviderMessageID !== 'string' ||
    typeof candidate.CanonicalDigest !== 'string'
  ) {
    return { Present: true, Valid: false, Value: null };
  }
  const rawMsgId = candidate.MessageID;
  const rawProvId = candidate.ProviderMessageID;
  const rawDigest = candidate.CanonicalDigest;
  if (rawMsgId !== rawMsgId.trim() || rawProvId !== rawProvId.trim() || rawDigest !== rawDigest.trim()) {
    return { Present: true, Valid: false, Value: null };
  }
  const normalized = NormalizeBoundReplySource({
    MessageID: rawMsgId,
    ProviderMessageID: rawProvId,
    CanonicalDigest: rawDigest,
  });
  if (!normalized) {
    return { Present: true, Valid: false, Value: null };
  }
  return {
    Present: true,
    Valid: true,
    Value: {
      MessageID: rawMsgId,
      ProviderMessageID: rawProvId,
      CanonicalDigest: rawDigest.toLowerCase(),
    },
  };
}

type ResolvedReplySourceAtQueue =
  | { Valid: true; BoundSource: BoundReplySource | null; SourceMessage: MJInboxMessageEntity | null }
  | { Valid: false; ErrorMessage: string };

function resolveBoundReplySource(
  threadMessages: ReadonlyArray<MJInboxMessageEntity>,
  currentMessageId: string,
  messageKind: MJInboxMessageEntity['MessageKind'],
  hmacSecret: string,
): ResolvedReplySourceAtQueue {
  if (!isReplyOrForwardMessageKind(messageKind)) {
    return { Valid: true, BoundSource: null, SourceMessage: null };
  }
  const sourceMsg = [...threadMessages]
    .reverse()
    .find((m) => isRealProviderReplyTarget(m, currentMessageId));
  if (!sourceMsg) {
    return { Valid: true, BoundSource: null, SourceMessage: null };
  }
  const providerMessageId = sourceMsg.ProviderMessageID.trim();
  const liveDigest = ComputeCanonicalDigest(sourceMsg.BodyPlainText ?? '', hmacSecret);
  if (sourceMsg.CanonicalDigest && !constantTimeDigestEquals(sourceMsg.CanonicalDigest, liveDigest)) {
    return {
      Valid: false,
      ErrorMessage: `Cannot bind reply/forward source message '${sourceMsg.ID}': stored CanonicalDigest does not match live body.`,
    };
  }
  return {
    Valid: true,
    BoundSource: {
      MessageID: sourceMsg.ID,
      ProviderMessageID: providerMessageId,
      CanonicalDigest: liveDigest,
    },
    SourceMessage: sourceMsg,
  };
}

type VerifiedBoundReplySource =
  | { Valid: true; BoundSource: BoundReplySource | null }
  | { Valid: false; Reason: string };

function verifyBoundReplySourceAgainstThread(
  msg: MJInboxMessageEntity,
  thread: MJInboxThreadEntity,
  threadMessages: ReadonlyArray<MJInboxMessageEntity>,
  hmacSecret: string,
): VerifiedBoundReplySource {
  const parsed = parseBoundReplySourceFromMetadata(msg.MetadataJSON);
  if (!parsed.Valid) {
    return { Valid: false, Reason: 'Dispatch blocked: stored boundReplySource metadata is malformed.' };
  }
  const requiresBoundKey = isReplyOrForwardMessageKind(msg.MessageKind);
  if (requiresBoundKey && !parsed.Present) {
    return {
      Valid: false,
      Reason: 'Dispatch blocked: queued reply/forward message is missing boundReplySource metadata.',
    };
  }
  if (!requiresBoundKey) {
    if (parsed.Present && parsed.Value !== null) {
      return {
        Valid: false,
        Reason: `Dispatch blocked: message of kind '${msg.MessageKind}' cannot carry a boundReplySource.`,
      };
    }
    return { Valid: true, BoundSource: null };
  }
  if (parsed.Value === null) {
    return { Valid: true, BoundSource: null };
  }
  const bound = parsed.Value;
  const liveSource = threadMessages.find((m) => UUIDsEqual(m.ID, bound.MessageID));
  if (!liveSource) {
    return {
      Valid: false,
      Reason: `Dispatch blocked: bound reply/forward source message '${bound.MessageID}' is missing or moved to another thread.`,
    };
  }
  if (!UUIDsEqual(liveSource.ThreadID, thread.ID) || !UUIDsEqual(liveSource.AccountID, msg.AccountID)) {
    return {
      Valid: false,
      Reason: `Dispatch blocked: bound reply/forward source message '${bound.MessageID}' moved to another thread or account.`,
    };
  }
  if (!isRealProviderReplyTarget(liveSource, msg.ID)) {
    return {
      Valid: false,
      Reason: `Dispatch blocked: bound reply/forward source message '${bound.MessageID}' is no longer a valid provider message.`,
    };
  }
  if ((liveSource.ProviderMessageID?.trim() ?? '') !== bound.ProviderMessageID) {
    return {
      Valid: false,
      Reason: `Dispatch blocked: bound reply/forward source ProviderMessageID changed for message '${bound.MessageID}'.`,
    };
  }
  const liveBodyDigest = ComputeCanonicalDigest(liveSource.BodyPlainText ?? '', hmacSecret);
  if (!constantTimeDigestEquals(liveBodyDigest, bound.CanonicalDigest)) {
    return {
      Valid: false,
      Reason: `Dispatch blocked: bound reply/forward source body digest changed for message '${bound.MessageID}'.`,
    };
  }
  if (
    liveSource.CanonicalDigest &&
    !constantTimeDigestEquals(liveSource.CanonicalDigest, bound.CanonicalDigest)
  ) {
    return {
      Valid: false,
      Reason: `Dispatch blocked: bound reply/forward source CanonicalDigest mismatch for message '${bound.MessageID}'.`,
    };
  }
  return { Valid: true, BoundSource: bound };
}

function parseRecipientsStrict(raw: string | null | undefined): InboxRecipient[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is InboxRecipient =>
        Boolean(item && typeof item === 'object' && typeof (item as { Address?: unknown }).Address === 'string'),
    );
  } catch {
    return [];
  }
}

function isSharedNonOwnerThread(
  thread: Pick<MJInboxThreadEntity, 'OwnerUserID'>,
  userId: string,
  isSharedGrant: boolean,
): boolean {
  if (!isSharedGrant) {
    return Boolean(thread.OwnerUserID && !UUIDsEqual(thread.OwnerUserID, userId));
  }
  return !thread.OwnerUserID || !UUIDsEqual(thread.OwnerUserID, userId);
}

function isRealAttachableMessage(msg: MJInboxMessageEntity): boolean {
  if (msg.IsDraft || msg.MessageKind === 'Draft') {
    return false;
  }
  const state = msg.OutboxState;
  if (state && state !== 'None' && state !== 'Sent') {
    return false;
  }
  return true;
}

function resolveAttachableThreadMessage(
  messages: ReadonlyArray<MJInboxMessageEntity>,
  messageId: string | undefined,
  threadId: string,
): { Ok: true; Message: MJInboxMessageEntity } | { Ok: false; ErrorMessage: string } {
  const normalizedMessageId = typeof messageId === 'string' ? messageId.trim() : '';
  if (normalizedMessageId) {
    const explicit = messages.find((m) => UUIDsEqual(m.ID, normalizedMessageId));
    if (!explicit) {
      return {
        Ok: false,
        ErrorMessage: `Message '${normalizedMessageId}' does not belong to thread '${threadId}'.`,
      };
    }
    if (!isRealAttachableMessage(explicit)) {
      return {
        Ok: false,
        ErrorMessage: `Message '${normalizedMessageId}' has not been sent and cannot be attached to a record.`,
      };
    }
    return { Ok: true, Message: explicit };
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i];
    if (candidate && isRealAttachableMessage(candidate)) {
      return { Ok: true, Message: candidate };
    }
  }

  return {
    Ok: false,
    ErrorMessage: `Thread '${threadId}' has no sent or received messages to attach to a record.`,
  };
}

function validateDiscardableEntityLinks(
  links: ReadonlyArray<Pick<MJInboxEntityLinkEntity, 'ID' | 'LinkKind' | 'ResolvedForUserID'>>,
  callerUserId: string,
  scopeKind: 'message' | 'thread',
): void {
  if (links.some((l) => l.LinkKind === 'Shared Snapshot')) {
    throw new InboxDiscardTransactionAbortError(
      scopeKind === 'message'
        ? 'Cannot discard this message because it is referenced by a Shared Snapshot.'
        : 'Cannot discard this draft and remove its empty thread because a Shared Snapshot references the thread.',
    );
  }
  if (links.some((l) => !l.ResolvedForUserID || !UUIDsEqual(l.ResolvedForUserID, callerUserId))) {
    throw new InboxDiscardTransactionAbortError(
      scopeKind === 'message'
        ? 'Cannot discard this message because another user has an entity link referencing it.'
        : 'Cannot remove this empty thread because another user has an entity link referencing it.',
    );
  }
  if (links.some((l) => l.LinkKind !== 'Private Link' && l.LinkKind !== 'Inline T0')) {
    throw new InboxDiscardTransactionAbortError(
      scopeKind === 'message'
        ? 'Cannot discard this message because a protected entity link references it.'
        : 'Cannot remove this empty thread because a protected entity link referencing it.',
    );
  }
}

function mergePreflightWarnings(
  subjectWarnings: ReturnType<typeof RunPromotionPreflight>,
  bodyWarnings: ReturnType<typeof RunPromotionPreflight>,
): ReturnType<typeof RunPromotionPreflight> {
  const seen = new Set<string>();
  const merged: ReturnType<typeof RunPromotionPreflight> = [];
  for (const w of subjectWarnings) {
    const key = `subject:${w.Code}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push({ ...w, Message: `[Subject] ${w.Message}` });
    }
  }
  for (const w of bodyWarnings) {
    const key = `body:${w.Code}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(w);
    }
  }
  return merged;
}

/** Validate and normalize outbound file attachments at the service boundary. */
export function ValidateAndNormalizeAttachments(
  raw: unknown,
  limits?: InboxOutboundAttachmentLimits,
): { Ok: true; Attachments: InboxOutboundAttachment[] } | { Ok: false; ErrorMessage: string } {
  if (!Array.isArray(raw)) {
    return { Ok: false, ErrorMessage: 'Attachments must be a JSON array of attachment objects.' };
  }
  const effectiveLimits = ResolveEffectiveAttachmentLimits({
    MaxAttachmentSizeBytes: limits?.MaxAttachmentSizeBytes ?? MAX_OUTBOUND_ATTACHMENT_BYTES,
    MaxAttachmentCount: limits?.MaxAttachmentCount ?? DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
    MaxTotalAttachmentBytes: limits?.MaxTotalAttachmentBytes ?? MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES,
  });
  if (raw.length > effectiveLimits.MaxAttachmentCount) {
    return {
      Ok: false,
      ErrorMessage: `Too many attachments (${raw.length}): maximum of ${effectiveLimits.MaxAttachmentCount} attachments per message.`,
    };
  }
  const normalized: InboxOutboundAttachment[] = [];
  let totalBytes = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { Ok: false, ErrorMessage: `Attachment[${i}] must be an object.` };
    }
    const rec = item as Record<string, unknown>;
    const rawFileName = typeof rec.FileName === 'string' ? rec.FileName : '';
    const nameRes = SanitizeOutboundAttachmentFileName(rawFileName);
    if (nameRes.Ok === false) {
      return { Ok: false, ErrorMessage: nameRes.ErrorMessage };
    }
    const fileName = nameRes.FileName;
    const rawContentType = typeof rec.ContentType === 'string' ? rec.ContentType : undefined;
    const mimeRes = ValidateOutboundAttachmentMimeType(rawContentType);
    if (mimeRes.Ok === false) {
      return { Ok: false, ErrorMessage: mimeRes.ErrorMessage };
    }
    const contentBase64 = typeof rec.ContentBase64 === 'string' ? rec.ContentBase64.trim() : '';
    if (!contentBase64) {
      return { Ok: false, ErrorMessage: `Attachment '${fileName}' is missing ContentBase64 data.` };
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(contentBase64)) {
      return { Ok: false, ErrorMessage: `Attachment '${fileName}' contains invalid base64 content.` };
    }
    const decodedBytes = Buffer.from(contentBase64, 'base64').byteLength;
    if (decodedBytes <= 0) {
      return { Ok: false, ErrorMessage: `Attachment '${fileName}' cannot be empty.` };
    }
    if (decodedBytes > effectiveLimits.MaxAttachmentSizeBytes) {
      return {
        Ok: false,
        ErrorMessage: `Attachment '${fileName}' (${decodedBytes} bytes) exceeds the ${effectiveLimits.MaxAttachmentSizeBytes} byte limit.`,
      };
    }
    totalBytes += decodedBytes;
    if (totalBytes > effectiveLimits.MaxTotalAttachmentBytes) {
      return {
        Ok: false,
        ErrorMessage: `Total attachment size (${totalBytes} bytes) exceeds the ${effectiveLimits.MaxTotalAttachmentBytes} byte limit.`,
      };
    }
    normalized.push({
      ID: typeof rec.ID === 'string' && rec.ID.trim() ? rec.ID.trim() : `att-${randomUUID()}`,
      FileName: fileName,
      ContentType: mimeRes.ContentType,
      SizeBytes: decodedBytes,
      ContentBase64: contentBase64,
    });
  }
  return { Ok: true, Attachments: normalized };
}

function parseOutboundAttachmentsStrict(
  metadataJson: string | null | undefined,
): { Valid: true; Attachments: InboxOutboundAttachment[] } | { Valid: false; ErrorMessage: string } {
  const obj = parseJsonObject(metadataJson);
  if (
    !Object.prototype.hasOwnProperty.call(obj, 'outboundAttachments') ||
    obj.outboundAttachments === undefined ||
    obj.outboundAttachments === null
  ) {
    return { Valid: true, Attachments: [] };
  }
  const validated = ValidateAndNormalizeAttachments(obj.outboundAttachments);
  if (validated.Ok === false) {
    return { Valid: false, ErrorMessage: validated.ErrorMessage };
  }
  return { Valid: true, Attachments: validated.Attachments };
}

function stripOutboundAttachmentsFromMetadata(metadataJson: string | null | undefined): string {
  const obj = parseJsonObject(metadataJson);
  delete obj.outboundAttachments;
  return JSON.stringify(obj);
}

/**
 * Resolve the final outbound attachment list for {@link InboxService.SendDraft}:
 * - When `rawAttachmentsOption === undefined`: preserves all existing stored `outboundAttachments` intact.
 * - When provided (array): supports retaining existing stored attachments via `{ RetainedAttachmentID }`
 *   and adding new validated inline attachments `{ FileName, ContentType, ContentBase64 }`.
 *   Passing `[]` clears all attachments. Fails closed on unknown retained IDs or missing content.
 */
function resolveDraftOutboundAttachments(
  storedMetadataJson: string | null | undefined,
  rawAttachmentsOption: unknown,
):
  | { Ok: true; Attachments: InboxOutboundAttachment[]; Modified: boolean }
  | { Ok: false; ErrorMessage: string } {
  const existingParsed = parseOutboundAttachmentsStrict(storedMetadataJson);
  if (existingParsed.Valid === false) {
    return {
      Ok: false,
      ErrorMessage: `Stored outboundAttachments metadata is malformed (${existingParsed.ErrorMessage}).`,
    };
  }
  if (rawAttachmentsOption === undefined) {
    return { Ok: true, Attachments: existingParsed.Attachments, Modified: false };
  }
  if (!Array.isArray(rawAttachmentsOption)) {
    return { Ok: false, ErrorMessage: 'Attachments must be a JSON array when provided.' };
  }
  if (rawAttachmentsOption.length > DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT) {
    return {
      Ok: false,
      ErrorMessage: `Too many attachments (${rawAttachmentsOption.length}): maximum of ${DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT} attachments per message.`,
    };
  }

  const storedById = new Map<string, InboxOutboundAttachment>();
  for (const att of existingParsed.Attachments) {
    storedById.set(att.ID.trim().toLowerCase(), att);
  }

  const resolved: InboxOutboundAttachment[] = [];
  const retainedSeen = new Set<string>();
  let totalBytes = 0;

  for (let i = 0; i < rawAttachmentsOption.length; i++) {
    const item = rawAttachmentsOption[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { Ok: false, ErrorMessage: `Attachment[${i}] must be an object.` };
    }
    const rec = item as Record<string, unknown>;
    const retainedId =
      typeof rec.RetainedAttachmentID === 'string' ? rec.RetainedAttachmentID.trim() : '';
    if (retainedId) {
      const key = retainedId.toLowerCase();
      const stored = storedById.get(key);
      if (!stored) {
        return {
          Ok: false,
          ErrorMessage: `Stored attachment '${retainedId}' was not found on this draft message.`,
        };
      }
      if (retainedSeen.has(key)) {
        continue;
      }
      retainedSeen.add(key);
      totalBytes += stored.SizeBytes;
      if (totalBytes > MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES) {
        return {
          Ok: false,
          ErrorMessage: `Total attachment size (${totalBytes} bytes) exceeds the ${MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES} byte limit.`,
        };
      }
      resolved.push(stored);
      continue;
    }

    const validatedSingle = ValidateAndNormalizeAttachments([rec]);
    if (validatedSingle.Ok === false) {
      return { Ok: false, ErrorMessage: validatedSingle.ErrorMessage };
    }
    const added = validatedSingle.Attachments[0]!;
    totalBytes += added.SizeBytes;
    if (totalBytes > MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES) {
      return {
        Ok: false,
        ErrorMessage: `Total attachment size (${totalBytes} bytes) exceeds the ${MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES} byte limit.`,
      };
    }
    resolved.push(added);
  }

  return { Ok: true, Attachments: resolved, Modified: true };
}

function countAppliedRedactions(redactionsJson: string | null | undefined): number {
  if (!redactionsJson || !redactionsJson.trim()) return 0;
  try {
    const parsed: unknown = JSON.parse(redactionsJson);
    if (Array.isArray(parsed)) return parsed.length;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { Subject?: unknown; Body?: unknown };
      const subj = Array.isArray(obj.Subject) ? obj.Subject.length : 0;
      const body = Array.isArray(obj.Body) ? obj.Body.length : 0;
      return subj + body;
    }
    return 0;
  } catch {
    return 0;
  }
}

function hasGovernancePolicyChanges(input: {
  Description?: string;
  Priority?: number;
  AllowExternalAutoSend?: boolean;
  AllowInternalAutoSend?: boolean;
  AllowAgentDrafting?: boolean;
  RequireApprovalForExternal?: boolean;
  MaxAutoSendsPerHour?: number;
  UndoWindowSeconds?: number;
  ReadDwellMs?: number;
  BusyChatCollapseThreshold?: number;
  BodyRetentionDays?: number;
  AllowedChannelTypeIDsJSON?: string;
  EnableAITriage?: boolean;
  DefaultTriagePromptID?: string | null;
  DefaultDraftPromptID?: string | null;
  DefaultEntityLinkPromptID?: string | null;
  ConfigJSON?: string;
  IsActive?: boolean;
}): boolean {
  return (
    input.Description !== undefined ||
    input.Priority !== undefined ||
    input.AllowExternalAutoSend !== undefined ||
    input.AllowInternalAutoSend !== undefined ||
    input.AllowAgentDrafting !== undefined ||
    input.RequireApprovalForExternal !== undefined ||
    input.MaxAutoSendsPerHour !== undefined ||
    input.UndoWindowSeconds !== undefined ||
    input.ReadDwellMs !== undefined ||
    input.BusyChatCollapseThreshold !== undefined ||
    input.BodyRetentionDays !== undefined ||
    input.AllowedChannelTypeIDsJSON !== undefined ||
    input.EnableAITriage !== undefined ||
    input.DefaultTriagePromptID !== undefined ||
    input.DefaultDraftPromptID !== undefined ||
    input.DefaultEntityLinkPromptID !== undefined ||
    input.ConfigJSON !== undefined ||
    input.IsActive !== undefined
  );
}

function buildUserMentionTokens(user: UserInfo): string[] {
  const tokens = new Set<string>();
  const email = (user.Email ?? '').trim().toLowerCase();
  if (email) {
    tokens.add(email);
    const local = email.split('@')[0];
    if (local && local.length >= 2) {
      tokens.add(`@${local}`);
    }
  }
  const name = (user.Name ?? '').trim().toLowerCase();
  if (name) {
    tokens.add(`@${name}`);
    const first = name.split(/\s+/)[0];
    if (first && first.length >= 2) {
      tokens.add(`@${first}`);
    }
  }
  return [...tokens];
}

function parseChannelShapeFromCapabilities(
  capabilitiesJson: string | null | undefined,
): 'Mail' | 'Conversation' | 'Ticket' {
  if (!capabilitiesJson || !capabilitiesJson.trim()) {
    return 'Mail';
  }
  try {
    const parsed: unknown = JSON.parse(capabilitiesJson);
    if (parsed && typeof parsed === 'object' && 'Shape' in parsed) {
      const shape = (parsed as { Shape?: unknown }).Shape;
      if (shape === 'Conversation' || shape === 'Ticket') {
        return shape;
      }
    }
  } catch {
    // Malformed capabilities JSON falls back safely to 'Mail'.
  }
  return 'Mail';
}

function buildMessageEffectiveTimeOrderBy(
  deniedFields: ReadonlySet<string>,
  descending: boolean = false,
): string {
  const dir = descending ? 'DESC' : 'ASC';
  const canUseReceivedAt = !deniedFields.has('receivedat');
  const canUseSentAt = !deniedFields.has('sentat');
  if (canUseReceivedAt && canUseSentAt) {
    return `COALESCE(ReceivedAt, SentAt, __mj_CreatedAt) ${dir}, __mj_CreatedAt ${dir}, ID ${dir}`;
  }
  if (canUseReceivedAt) {
    return `COALESCE(ReceivedAt, __mj_CreatedAt) ${dir}, __mj_CreatedAt ${dir}, ID ${dir}`;
  }
  if (canUseSentAt) {
    return `COALESCE(SentAt, __mj_CreatedAt) ${dir}, __mj_CreatedAt ${dir}, ID ${dir}`;
  }
  return `__mj_CreatedAt ${dir}, ID ${dir}`;
}

function parseTimestampMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function shouldReconcileProviderThreadId(
  currentProviderThreadId: string | null | undefined,
  receiptProviderThreadId: string | null | undefined,
): receiptProviderThreadId is string {
  return Boolean(
    receiptProviderThreadId &&
      (!currentProviderThreadId ||
        currentProviderThreadId.startsWith('local-thr-') ||
        currentProviderThreadId.startsWith('graph-sent-')),
  );
}

class InboxDiscardTransactionAbortError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'InboxDiscardTransactionAbortError';
  }
}

function isTransactionalProvider(
  provider:
    | IMetadataProvider
    | (IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>),
): provider is IMetadataProvider &
  Required<Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>> {
  return (
    'SupportsEntityTransactions' in provider &&
    provider.SupportsEntityTransactions === true &&
    'BeginEntityTransaction' in provider &&
    typeof provider.BeginEntityTransaction === 'function'
  );
}

function formatThreadSubject(
  provider: IMetadataProvider,
  subject: string | null | undefined,
): string {
  return TruncateToEntityFieldMaxLength(
    provider,
    'MJ: Inbox Threads',
    'Subject',
    NormalizeCanonicalText(subject ?? ''),
    DEFAULT_INBOX_SUBJECT_MAX_LENGTH,
  );
}

function formatThreadSnippet(
  provider: IMetadataProvider,
  bodyPlainText: string | null | undefined,
): string {
  const normalizedBody = NormalizeCanonicalText(bodyPlainText ?? '');
  return TruncateToEntityFieldMaxLength(
    provider,
    'MJ: Inbox Threads',
    'Snippet',
    normalizedBody.slice(0, DEFAULT_INBOX_SNIPPET_PREVIEW_LENGTH),
    DEFAULT_INBOX_SNIPPET_PREVIEW_LENGTH,
  );
}

function shouldAdvanceLastMessageAt(
  currentLastMessageAt: Date | string | null | undefined,
  sentAt: Date,
): boolean {
  const existingMs = parseTimestampMs(currentLastMessageAt);
  return existingMs === null || existingMs <= sentAt.getTime();
}

interface InboxThreadDispatchFields {
  ReceiptProviderThreadId: string | null | undefined;
  HasExternal: boolean;
  SentAt: Date;
  Subject: string;
  Snippet: string;
}

function applyDispatchFieldsToThread(
  target: MJInboxThreadEntity,
  fields: InboxThreadDispatchFields,
): void {
  const isFirstCountedMessage = (target.MessageCount ?? 0) === 0;
  target.MessageCount = (target.MessageCount ?? 0) + 1;
  if (shouldReconcileProviderThreadId(target.ProviderThreadID, fields.ReceiptProviderThreadId)) {
    target.ProviderThreadID = fields.ReceiptProviderThreadId;
  }
  if (isFirstCountedMessage) {
    target.Subject = fields.Subject;
    target.Snippet = fields.Snippet;
    target.IsExternalAudience = fields.HasExternal;
    target.LastMessageAt = fields.SentAt;
    target.IsRead = true;
    target.UnreadCount = 0;
    return;
  }
  if (fields.HasExternal && !target.IsExternalAudience) {
    target.IsExternalAudience = true;
  }
  if (shouldAdvanceLastMessageAt(target.LastMessageAt, fields.SentAt)) {
    target.LastMessageAt = fields.SentAt;
    target.Snippet = fields.Snippet;
    target.IsRead = true;
    target.UnreadCount = 0;
  }
}

interface IngestionTriageApplyContext {
  readonly Provider: IMetadataProvider;
  readonly User: UserInfo;
  readonly Thread: MJInboxThreadEntity;
  readonly Account: MJInboxAccountEntity | null;
  readonly ChannelType: MJInboxChannelTypeEntity | null;
  readonly ChannelDriver: BaseInboxChannelProvider | null;
  readonly Message: MJInboxMessageEntity | null;
  readonly ThreadMessages: ReadonlyArray<MJInboxMessageEntity>;
  readonly IsOrgShared: boolean;
  readonly IsSharedGrant: boolean;
  readonly ThreadIsSharedNonOwner: boolean;
  readonly ResolvedPolicy: ResolvedInboxPolicyResult;
  readonly Input: ApplyTriageWorkflowOutcomeInput;
  readonly AbortSignal?: AbortSignal;
  readonly Errors: string[];
}

interface InboxThreadIngestionPatch {
  TriageCategoryID?: MJInboxThreadEntity['TriageCategoryID'];
  TriagePriority?: MJInboxThreadEntity['TriagePriority'];
  TriageSummary?: MJInboxThreadEntity['TriageSummary'];
  Status?: MJInboxThreadEntity['Status'];
  IsArchived?: MJInboxThreadEntity['IsArchived'];
  IsRead?: MJInboxThreadEntity['IsRead'];
  UnreadCount?: MJInboxThreadEntity['UnreadCount'];
  NeedsReply?: MJInboxThreadEntity['NeedsReply'];
  SnoozedUntil?: MJInboxThreadEntity['SnoozedUntil'];
  CollapsedCount?: MJInboxThreadEntity['CollapsedCount'];
}

function applyThreadIngestionPatch(
  target: MJInboxThreadEntity,
  patch: InboxThreadIngestionPatch,
): void {
  if (patch.TriageCategoryID !== undefined) target.TriageCategoryID = patch.TriageCategoryID;
  if (patch.TriagePriority !== undefined) target.TriagePriority = patch.TriagePriority;
  if (patch.TriageSummary !== undefined) target.TriageSummary = patch.TriageSummary;
  if (patch.Status !== undefined) target.Status = patch.Status;
  if (patch.IsArchived !== undefined) target.IsArchived = patch.IsArchived;
  if (patch.IsRead !== undefined) target.IsRead = patch.IsRead;
  if (patch.UnreadCount !== undefined) target.UnreadCount = patch.UnreadCount;
  if (typeof patch.NeedsReply === 'boolean') target.NeedsReply = patch.NeedsReply;
  if (patch.SnoozedUntil !== undefined) target.SnoozedUntil = patch.SnoozedUntil;
  if (patch.CollapsedCount !== undefined) target.CollapsedCount = patch.CollapsedCount;
}

function buildSimulatedStateFromRuleOutcome(
  thread: MJInboxThreadEntity,
  baseTags: ReadonlyArray<string>,
  outcome: InboxRuleEvaluationResult,
): InboxSimulatedThreadState {
  let status: MJInboxThreadEntity['Status'] = thread.Status;
  if (outcome.Archive) {
    status = 'Archived';
  } else if (outcome.SnoozeUntil) {
    status = 'Snoozed';
  }
  return {
    CategoryName: outcome.CategoryName ?? thread.TriageCategory ?? null,
    Priority: outcome.Priority ?? thread.TriagePriority ?? null,
    Tags: ComputeMergedSourceTags(baseTags, outcome.TagsToAdd, 'add'),
    Status: status,
    NeedsReply: outcome.MarkNeedsReply !== null ? outcome.MarkNeedsReply : Boolean(thread.NeedsReply),
    Collapsed: outcome.Collapse || (thread.CollapsedCount ?? 0) > 0,
  };
}

function simulatedStatesEqual(a: InboxSimulatedThreadState, b: InboxSimulatedThreadState): boolean {
  if ((a.CategoryName ?? '').toLowerCase() !== (b.CategoryName ?? '').toLowerCase()) return false;
  if (a.Priority !== b.Priority) return false;
  if (a.Status !== b.Status) return false;
  if (a.NeedsReply !== b.NeedsReply) return false;
  if (a.Collapsed !== b.Collapsed) return false;
  if ((a.Disposition ?? null) !== (b.Disposition ?? null)) return false;
  const tagsA = [...a.Tags].map((t) => t.toLowerCase()).sort().join('|');
  const tagsB = [...b.Tags].map((t) => t.toLowerCase()).sort().join('|');
  return tagsA === tagsB;
}

function getEffectiveMessageTimestampMs(msg: {
  ReceivedAt?: Date | string | null;
  SentAt?: Date | string | null;
  __mj_CreatedAt?: Date | string | null;
}): number | null {
  return (
    parseTimestampMs(msg.ReceivedAt) ??
    parseTimestampMs(msg.SentAt) ??
    parseTimestampMs(msg.__mj_CreatedAt)
  );
}

function sortMessagesByEffectiveTime<
  T extends {
    ReceivedAt?: Date | string | null;
    SentAt?: Date | string | null;
    __mj_CreatedAt?: Date | string | null;
  },
>(messages: ReadonlyArray<T>): T[] {
  if (messages.length <= 1) {
    return [...messages];
  }
  return [...messages].sort((a, b) => {
    const effA = getEffectiveMessageTimestampMs(a);
    const effB = getEffectiveMessageTimestampMs(b);
    if (effA !== null && effB !== null && effA !== effB) {
      return effA - effB;
    }
    if (effA === null && effB !== null) {
      return 1;
    }
    if (effA !== null && effB === null) {
      return -1;
    }
    const createdA = parseTimestampMs(a.__mj_CreatedAt);
    const createdB = parseTimestampMs(b.__mj_CreatedAt);
    if (createdA !== null && createdB !== null && createdA !== createdB) {
      return createdA - createdB;
    }
    return 0;
  });
}

function parseMeetingInviteFromMetadataJson(
  raw: string | null | undefined,
): InboxMeetingInviteModel | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return NormalizeMeetingInvite((parsed as { meetingInvite?: unknown }).meetingInvite);
  } catch {
    return null;
  }
}

function parseReactionsFromMetadataJson(raw: string | null | undefined): InboxMessageReaction[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as { reactions?: unknown };
    if (!Array.isArray(parsed.reactions)) return [];
    const out: InboxMessageReaction[] = [];
    for (const item of parsed.reactions) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const reactionType = typeof rec.ReactionType === 'string' ? rec.ReactionType.trim() : '';
      const emoji =
        typeof rec.Emoji === 'string' && rec.Emoji.trim()
          ? rec.Emoji.trim()
          : reactionType
            ? MapTeamsReactionTypeToEmoji(reactionType)
            : '';
      if (!emoji) continue;
      const users = Array.isArray(rec.Users)
        ? rec.Users.filter((u): u is Record<string, unknown> => Boolean(u && typeof u === 'object')).map((u) => ({
            ...(typeof u.ID === 'string' && u.ID.trim() ? { ID: u.ID.trim() } : {}),
            ...(typeof u.Email === 'string' && u.Email.trim() ? { Email: u.Email.trim() } : {}),
            Name: typeof u.Name === 'string' && u.Name.trim() ? u.Name.trim() : 'Someone',
            ...(u.IsSelf === true ? { IsSelf: true } : {}),
          }))
        : [];
      const count = typeof rec.Count === 'number' && rec.Count >= 0 ? rec.Count : users.length;
      if (count <= 0) continue;
      out.push({
        Emoji: emoji,
        ReactionType: reactionType || NormalizeReactionTypeForTeams(emoji),
        Count: count,
        Users: users,
        ReactedByMe: rec.ReactedByMe === true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseChatParticipantsFromMetadataJson(raw: string | null | undefined): InboxThreadParticipantRecord[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as { chatParticipants?: unknown };
    if (!Array.isArray(parsed.chatParticipants)) return [];
    return parsed.chatParticipants
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p): InboxThreadParticipantRecord => ({
        Name: typeof p.Name === 'string' ? p.Name.trim() : '',
        Address: typeof p.Address === 'string' ? p.Address.trim() : '',
        ExternalUserID: typeof p.ExternalUserID === 'string' ? p.ExternalUserID.trim() : null,
        TenantID: typeof p.TenantID === 'string' ? p.TenantID.trim() : null,
        IsExternal: p.IsExternal === true,
        IsSelf: p.IsSelf === true,
        Role: p.Role === 'CC' || p.Role === 'BCC' ? p.Role : 'To',
      }))
      .filter((p) => Boolean(p.Name || p.Address));
  } catch {
    return [];
  }
}

function computeTriageSourceTags(
  suggestedTags: ReadonlyArray<string>,
  categoryName: string | null | undefined,
): string[] {
  const combined: string[] = [...suggestedTags];
  if (typeof categoryName === 'string' && categoryName.trim().length > 0) {
    combined.push(categoryName.trim());
  }
  return ComputeMergedSourceTags([], combined, 'replace');
}

function getDriverDeclaredActions(
  driver: BaseInboxChannelProvider | null | undefined,
): ReadonlyArray<ProviderActionDescriptor> {
  if (!driver || typeof driver.GetDeclaredActions !== 'function') {
    return [];
  }
  return driver.GetDeclaredActions();
}

function resolveDriverActionDescriptor(
  driver: BaseInboxChannelProvider | null | undefined,
  actionKey?: string | null,
  semanticAlias?: ProviderActionSemanticAlias | null,
): ProviderActionDescriptor | null {
  if (!driver) return null;
  const trimmedKey = actionKey?.trim().toLowerCase();
  if (trimmedKey) {
    return (
      getDriverDeclaredActions(driver).find(
        (a) => a.ActionKey.trim().toLowerCase() === trimmedKey,
      ) ?? null
    );
  }
  if (semanticAlias) {
    if (typeof driver.ResolveActionKeyBySemanticAlias === 'function') {
      return driver.ResolveActionKeyBySemanticAlias(semanticAlias);
    }
    return (
      getDriverDeclaredActions(driver).find((a) => a.SemanticAlias === semanticAlias) ?? null
    );
  }
  return null;
}

function parseLegacySteeringValue(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { steering?: string; text?: string };
      return (parsed.steering ?? parsed.text ?? '').trim() || null;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function hasExplicitSyncPolicyFlag(
  syncPolicyJson: string | null | undefined,
  camelKey: string,
  pascalKey: string,
): boolean {
  if (!syncPolicyJson || !syncPolicyJson.trim()) return false;
  try {
    const parsed = JSON.parse(syncPolicyJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    return typeof parsed[camelKey] === 'boolean' || typeof parsed[pascalKey] === 'boolean';
  } catch {
    return false;
  }
}

function isMessageCorrelationStamped(metadataJson: string | null | undefined): boolean {
  if (!metadataJson || !metadataJson.trim()) return false;
  try {
    const parsed = JSON.parse(metadataJson) as { mjCorrelationStamped?: unknown };
    return parsed?.mjCorrelationStamped === true;
  } catch {
    return false;
  }
}

let cachedStandaloneTriageInboxService: InboxService | null = null;
RegisterDefaultInboxTriageServiceFactory(() => {
  if (!cachedStandaloneTriageInboxService) {
    cachedStandaloneTriageInboxService = new InboxService();
  }
  return cachedStandaloneTriageInboxService;
});

function extractIndexableAttachmentsFromMessageMetadata(
  metadataJson: string | null | undefined,
): Array<{ AttachmentID: string; FileName: string; MimeType: string | null; ExtractedText: string }> {
  if (!metadataJson || !metadataJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const raw = (parsed as Record<string, unknown>)['attachments'];
    if (!Array.isArray(raw)) return [];
    const out: Array<{ AttachmentID: string; FileName: string; MimeType: string | null; ExtractedText: string }> = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const text = typeof obj['ExtractedText'] === 'string' ? obj['ExtractedText'].trim() : '';
      if (!text) continue;
      const id = CanonicalInboxAttachmentId(obj, i);
      const fileName =
        typeof obj['FileName'] === 'string' && obj['FileName'].trim()
          ? obj['FileName'].trim()
          : `attachment-${i}`;
      const mimeType = typeof obj['MimeType'] === 'string' ? obj['MimeType'].trim() : null;
      out.push({ AttachmentID: id, FileName: fileName, MimeType: mimeType, ExtractedText: text });
    }
    return out;
  } catch {
    return [];
  }
}

function sortMergedThreadsByOrderBy(
  threads: MJInboxThreadEntity[],
  orderBy: string,
  deniedReadFields: ReadonlySet<string> = new Set(),
): void {
  const clauses = ParseSafeInboxSortClauses(orderBy, deniedReadFields);
  threads.sort((a, b) => CompareThreadsBySafeOrderBy(a, b, clauses));
}

function readJsonStringField(obj: Record<string, unknown>, keys: ReadonlyArray<string>): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

export const INBOX_SPACE_GRANT_REVOKED_EVENT_CODE = 'MJ:Inbox:SpaceGrantRevoked';

const INBOX_REVOCATION_LISTENER_KEY = '__MJ_INBOX_REVOCATION_EVENT_LISTENER_REGISTERED__';
const PENDING_INBOX_REVOCATION_TASKS_KEY = '__MJ_INBOX_PENDING_REVOCATION_TASKS__';
const PRE_SAVE_ACCOUNT_GRANTS_KEY = '__MJ_INBOX_PRE_SAVE_ACCOUNT_GRANTS__';
const PRE_SAVE_GRAPH_PERMS_KEY = '__MJ_INBOX_PRE_SAVE_GRAPH_PERMS__';

interface AccountGrantSnapshot {
  AuthorizedUserIDs: string[];
  AuthorizedRoleIDs: string[];
  IsActive: boolean;
  OwnerUserID: string | null;
  CapturedAtMs: number;
}

interface GraphPermSnapshot {
  GraphID: string | null;
  UserID: string | null;
  RoleID: string | null;
  PermissionLevel: string | null;
  CapturedAtMs: number;
}

function getPendingRevocationTasks(): Set<Promise<void>> {
  const store = GetGlobalObjectStore();
  if (store) {
    let tasks = store[PENDING_INBOX_REVOCATION_TASKS_KEY] as Set<Promise<void>> | undefined;
    if (!tasks) {
      tasks = new Set<Promise<void>>();
      store[PENDING_INBOX_REVOCATION_TASKS_KEY] = tasks;
    }
    return tasks;
  }
  return new Set<Promise<void>>();
}

function getPreSaveAccountGrantMap(): Map<string, AccountGrantSnapshot> {
  const store = GetGlobalObjectStore();
  if (store) {
    let map = store[PRE_SAVE_ACCOUNT_GRANTS_KEY] as Map<string, AccountGrantSnapshot> | undefined;
    if (!map) {
      map = new Map<string, AccountGrantSnapshot>();
      store[PRE_SAVE_ACCOUNT_GRANTS_KEY] = map;
    }
    return map;
  }
  return new Map<string, AccountGrantSnapshot>();
}

function getPreSaveGraphPermMap(): Map<string, GraphPermSnapshot> {
  const store = GetGlobalObjectStore();
  if (store) {
    let map = store[PRE_SAVE_GRAPH_PERMS_KEY] as Map<string, GraphPermSnapshot> | undefined;
    if (!map) {
      map = new Map<string, GraphPermSnapshot>();
      store[PRE_SAVE_GRAPH_PERMS_KEY] = map;
    }
    return map;
  }
  return new Map<string, GraphPermSnapshot>();
}

const FAILED_INBOX_REVOCATION_QUEUE_KEY = 'MJ_INBOX_FAILED_REVOCATION_QUEUE';
const MAX_FAILED_INBOX_REVOCATION_QUEUE_SIZE = 5000; // Caps process-local failed revocation retry buffer while avoiding truncation on large role updates (R7-H1)
let failedRevocationSeqClock = 0;

type TriageSourceManifestEntry = { EntityID: string; RecordID: string; Fields: string[]; SourceHash: string };

function extractTriageSourceManifestFromMetadata(rawJson: string | null | undefined): TriageSourceManifestEntry[] {
  if (!rawJson || !rawJson.trim()) return [];
  try {
    const obj = JSON.parse(rawJson) as Record<string, unknown>;
    const prov = obj?.['triageProvenance'] as Record<string, unknown> | undefined;
    const raw = prov?.['SourceManifest'];
    if (!Array.isArray(raw)) return [];
    const out: TriageSourceManifestEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const eid = typeof rec['EntityID'] === 'string' ? rec['EntityID'].trim() : '';
      const rid = typeof rec['RecordID'] === 'string' ? rec['RecordID'].trim() : '';
      const hash = typeof rec['SourceHash'] === 'string' ? rec['SourceHash'].trim() : '';
      const fields = Array.isArray(rec['Fields'])
        ? (rec['Fields'] as unknown[]).filter((f): f is string => typeof f === 'string')
        : [];
      if (eid && rid) out.push({ EntityID: eid, RecordID: rid, Fields: fields, SourceHash: hash });
    }
    return out;
  } catch {
    return [];
  }
}

function mergeTriageSourceManifests(
  prior: ReadonlyArray<TriageSourceManifestEntry>,
  next: ReadonlyArray<TriageSourceManifestEntry>,
): TriageSourceManifestEntry[] {
  const seen = new Set<string>();
  const merged: TriageSourceManifestEntry[] = [];
  for (const item of [...prior, ...next]) {
    const key = `${item.EntityID.trim().toLowerCase()}|${item.RecordID.trim().toLowerCase()}|${item.SourceHash.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function setBoundedFailedRevocationEntry(
  queue: Map<string, PendingFailedRevocationEntry>,
  key: string,
  entry: PendingFailedRevocationEntry,
): void {
  if (!queue.has(key) && queue.size >= MAX_FAILED_INBOX_REVOCATION_QUEUE_SIZE) {
    LogError(`Inbox failed revocation queue reached capacity (${MAX_FAILED_INBOX_REVOCATION_QUEUE_SIZE}); evicting oldest entry to retain newest failure (R7-H1).`);
    const oldestKey = queue.keys().next().value;
    if (oldestKey !== undefined) queue.delete(oldestKey);
  }
  queue.set(key, entry);
}

interface PendingFailedRevocationEntry {
  Provider: IMetadataProvider;
  UserID: string | null;
  RoleIDs?: string[];
  FallbackUser?: UserInfo;
  RevocationInput: {
    AccountID?: string;
    RevokedGraphID?: string;
    SourceEntityID?: string;
    SourceRecordID?: string;
    RevokedRoleID?: string;
    ReconcileLiveAccess?: boolean;
    Reason: string;
  };
  QueuedAtMs: number;
  QueuedSeq: number;
}

function getFailedRevocationQueue(): Map<string, PendingFailedRevocationEntry> {
  const store = GetGlobalObjectStore();
  if (store) {
    let map = store[FAILED_INBOX_REVOCATION_QUEUE_KEY] as Map<string, PendingFailedRevocationEntry> | undefined;
    if (!map) {
      map = new Map<string, PendingFailedRevocationEntry>();
      store[FAILED_INBOX_REVOCATION_QUEUE_KEY] = map;
    }
    return map;
  }
  return new Map<string, PendingFailedRevocationEntry>();
}

function makeFailedRevocationKey(
  userIdOrRoleTag: string,
  input: PendingFailedRevocationEntry['RevocationInput'],
): string {
  return [
    userIdOrRoleTag.trim().toLowerCase(),
    (input.AccountID ?? '').trim().toLowerCase(),
    (input.RevokedGraphID ?? '').trim().toLowerCase(),
    (input.SourceEntityID ?? '').trim().toLowerCase(),
    (input.SourceRecordID ?? '').trim().toLowerCase(),
    (input.RevokedRoleID ?? '').trim().toLowerCase(),
    input.ReconcileLiveAccess ? '1' : '0',
  ].join('|');
}

function enqueueFailedRoleExpansionRevocation(
  provider: IMetadataProvider,
  roleIds: ReadonlyArray<string>,
  fallbackUser: UserInfo | undefined,
  revocationInput: PendingFailedRevocationEntry['RevocationInput'],
): void {
  const cleanRoles = Array.from(new Set(roleIds.map((r) => r.trim()).filter(Boolean)));
  if (cleanRoles.length === 0) return;
  const queue = getFailedRevocationQueue();
  const key = makeFailedRevocationKey(`roles:${cleanRoles.map((r) => r.toLowerCase()).sort().join(',')}`, revocationInput);
  setBoundedFailedRevocationEntry(queue, key, {
    Provider: provider,
    UserID: null,
    RoleIDs: cleanRoles,
    FallbackUser: fallbackUser,
    RevocationInput: { ...revocationInput },
    QueuedAtMs: Date.now(),
    QueuedSeq: ++failedRevocationSeqClock,
  });
}

async function withSharedTriageThreadLock<T>(
  provider: IMetadataProvider,
  threadId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lockKey = (threadId ?? '').trim().toLowerCase();
  const lockSym = Symbol.for('mj.inbox.triageThreadLocks');
  const getOrCreateLockMap = (host: unknown): Map<string, Promise<unknown>> | null => {
    if (!host || (typeof host !== 'object' && typeof host !== 'function')) return null;
    const rec = host as Record<symbol, unknown>;
    let m = rec[lockSym] as Map<string, Promise<unknown>> | undefined;
    if (!(m instanceof Map)) {
      m = new Map<string, Promise<unknown>>();
      try {
        rec[lockSym] = m;
      } catch {
        return null;
      }
    }
    return m;
  };
  const lockMaps: Map<string, Promise<unknown>>[] = [];
  const globalMap = getOrCreateLockMap(globalThis);
  if (globalMap) lockMaps.push(globalMap);
  const providerMap = getOrCreateLockMap(provider);
  if (providerMap && providerMap !== globalMap) lockMaps.push(providerMap);

  const acquireOnMap = async (map: Map<string, Promise<unknown>>): Promise<() => void> => {
    const prior = map.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prior.then(() => gate, () => gate);
    map.set(lockKey, chained);
    await prior.catch(() => undefined);
    return () => {
      release();
      if (map.get(lockKey) === chained) {
        map.delete(lockKey);
      }
    };
  };

  const releases: Array<() => void> = [];
  try {
    for (const m of lockMaps) {
      releases.push(await acquireOnMap(m));
    }
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) {
      releases[i]!();
    }
  }
}

function trackInboxRevocationTask(task: Promise<void>): void {
  const tasks = getPendingRevocationTasks();
  tasks.add(task);
  void task.finally(() => {
    tasks.delete(task);
  });
}

const EPHEMERAL_REVOCATION_HMAC_BYTES = 32; // 256-bit CSPRNG fallback for internal revocation callbacks when INBOX_HMAC_SECRET is unset
let ephemeralRevocationListenerSecret: string | null = null;

function resolveRevocationListenerHmacSecret(): string {
  const configured = process.env[INBOX_HMAC_SECRET_ENV]?.trim();
  if (configured) {
    return configured;
  }
  if (!ephemeralRevocationListenerSecret) {
    ephemeralRevocationListenerSecret = randomBytes(EPHEMERAL_REVOCATION_HMAC_BYTES).toString('hex');
  }
  return ephemeralRevocationListenerSecret;
}

/**
 * Retries any failed automatic revocation reconciliation tasks preserved from earlier
 * transient database or permission lookup outages (R7-H1, R8-H2).
 */
export async function DrainFailedInboxRevocationTasks(
  onlyKeys?: ReadonlySet<string>,
): Promise<{ Succeeded: number; Remaining: number }> {
  const queue = getFailedRevocationQueue();
  if (queue.size === 0) return { Succeeded: 0, Remaining: 0 };
  const hmacFallback = resolveRevocationListenerHmacSecret();
  const service = new InboxService({ HmacSecret: hmacFallback });
  const entries = Array.from(queue.entries()).filter(([k]) => !onlyKeys || onlyKeys.has(k));
  let succeeded = 0;
  for (const [key, item] of entries) {
    try {
      if (item.RoleIDs && item.RoleIDs.length > 0 && !item.UserID) {
        const remainingFailedRoles: string[] = [];
        const expandedUsers: string[] = [];
        for (const rid of item.RoleIDs) {
          const roleLookup = await resolveUserIdsForRole(item.Provider, rid, item.FallbackUser);
          if (!roleLookup.Success) {
            remainingFailedRoles.push(rid);
          } else {
            expandedUsers.push(...roleLookup.UserIDs);
          }
        }
        if (expandedUsers.length > 0) {
          await executeAutomaticSpaceGrantRevocation(item.Provider, expandedUsers, item.FallbackUser, item.RevocationInput);
        }
        if (remainingFailedRoles.length === 0) {
          if (queue.get(key)?.QueuedSeq === item.QueuedSeq) {
            queue.delete(key);
          }
          succeeded++;
        } else if (queue.get(key)?.QueuedSeq === item.QueuedSeq) {
          item.RoleIDs = remainingFailedRoles;
        }
        continue;
      }
      if (!item.UserID) {
        queue.delete(key);
        continue;
      }
      GetInboxSemanticVectorService().InvalidateUserRevocationCaches(item.UserID);
      const affectedUser = await resolveFullUserInfoById(item.Provider, item.UserID, item.FallbackUser);
      if (!affectedUser) continue;
      const res = await service.HandleSpaceGrantRevoked(item.Provider, affectedUser, {
        AccountID: item.RevocationInput.AccountID,
        RevokedGraphID: item.RevocationInput.RevokedGraphID,
        SourceEntityID: item.RevocationInput.SourceEntityID,
        SourceRecordID: item.RevocationInput.SourceRecordID,
        RevokedRoleID: item.RevocationInput.RevokedRoleID,
        ReconcileLiveAccess: item.RevocationInput.ReconcileLiveAccess,
        Reason: item.RevocationInput.Reason,
        AllowGlobalVectorDelete: false,
      });
      if (res.Success) {
        if (queue.get(key)?.QueuedSeq === item.QueuedSeq) {
          queue.delete(key);
        }
        succeeded++;
      }
    } catch {
      // Keep queued for subsequent retry once outage recovers
    }
  }
  return { Succeeded: succeeded, Remaining: queue.size };
}

/**
 * Awaits all in-flight async revocation cleanup tasks triggered by committed `BaseEntity`
 * grant/permission mutations AND retries any previously failed automatic reconciliation tasks (R2-H8, R7-H1, R8-H2).
 */
export async function WaitForPendingInboxRevocationTasks(): Promise<void> {
  const tasks = getPendingRevocationTasks();
  const failedQueue = getFailedRevocationQueue();
  const hadInFlightTasks = tasks.size > 0;
  const retryableBeforeWait = new Set<string>(failedQueue.keys());
  while (tasks.size > 0) {
    const snapshot = Array.from(tasks);
    await Promise.allSettled(snapshot);
  }
  // Retry entries queued prior to this wait (or all queued entries when no in-flight tasks ran),
  // avoiding redundant double-lookups during the same outage while guaranteeing recovery on the next drain (R7-H1)!
  if (!hadInFlightTasks) {
    await DrainFailedInboxRevocationTasks();
  } else if (retryableBeforeWait.size > 0) {
    await DrainFailedInboxRevocationTasks(retryableBeforeWait);
  }
}

function parseAuthorizedPolicyLists(syncPolicyJson: unknown): { UserIDs: string[]; RoleIDs: string[] } {
  if (typeof syncPolicyJson !== 'string' || !syncPolicyJson.trim()) {
    return { UserIDs: [], RoleIDs: [] };
  }
  const obj = parseJsonObject(syncPolicyJson);
  const userIds = Array.isArray(obj['AuthorizedUserIDs'])
    ? obj['AuthorizedUserIDs'].filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map((id) => id.trim())
    : [];
  const roleIds = Array.isArray(obj['AuthorizedRoleIDs'])
    ? obj['AuthorizedRoleIDs'].filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map((id) => id.trim())
    : [];
  return { UserIDs: userIds, RoleIDs: roleIds };
}

function readEntityOrOldValue(entity: BaseEntity, fieldName: string, oldValues?: Record<string, unknown> | null): unknown {
  if (oldValues && fieldName in oldValues) {
    return oldValues[fieldName];
  }
  const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
  return field ? field.Value : undefined;
}

function readEntityFieldOldValue(entity: BaseEntity, fieldName: string): unknown {
  const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
  return field ? (field.OldValue !== undefined ? field.OldValue : field.Value) : undefined;
}

function extractDeleteOldValues(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const oldVals = (payload as Record<string, unknown>)['OldValues'];
  if (!oldVals || typeof oldVals !== 'object' || Array.isArray(oldVals)) return null;
  return oldVals as Record<string, unknown>;
}

async function resolveUserIdsForRole(
  provider: IMetadataProvider,
  roleId: string,
  fallbackUser?: UserInfo | null,
): Promise<{ Success: boolean; UserIDs: string[] }> {
  try {
    const sysUser =
      (fallbackUser
        ? await WellKnownUserSource.Instance.GetSystemUserOr(provider, fallbackUser)
        : (provider.CurrentUser ?? (await WellKnownUserSource.Instance.GetSystemUser(provider)))) ?? null;
    if (!sysUser) return { Success: false, UserIDs: [] };
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ UserID?: string }>(
      {
        EntityName: 'MJ: User Roles',
        ExtraFilter: `RoleID = '${EscapeSQLString(roleId)}'`,
        Fields: ['UserID'],
        BypassCache: true,
        ResultType: 'simple',
      },
      sysUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) return { Success: false, UserIDs: [] };
    return {
      Success: true,
      UserIDs: res.Results.map((r) => r.UserID?.trim()).filter((id): id is string => Boolean(id)),
    };
  } catch {
    return { Success: false, UserIDs: [] };
  }
}

async function resolveFullUserInfoById(
  provider: IMetadataProvider,
  userId: string,
  fallbackUser?: UserInfo | null,
): Promise<UserInfo | null> {
  const matchedFallback =
    fallbackUser && UUIDsEqual(fallbackUser.ID, userId)
      ? fallbackUser
      : provider.CurrentUser && UUIDsEqual(provider.CurrentUser.ID, userId)
        ? provider.CurrentUser
        : null;
  const hasUsersEntity = Boolean(provider.EntityByName('MJ: Users'));
  const hasUserRolesEntity = Boolean(provider.EntityByName('MJ: User Roles'));
  if (!hasUsersEntity && !hasUserRolesEntity) {
    return matchedFallback;
  }
  try {
    const sysUser =
      (fallbackUser
        ? await WellKnownUserSource.Instance.GetSystemUserOr(provider, fallbackUser)
        : (provider.CurrentUser ?? (await WellKnownUserSource.Instance.GetSystemUser(provider)))) ?? null;
    if (!sysUser) return matchedFallback;
    const rv = RunView.FromMetadataProvider(provider);
    const [userRes, rolesRes] = await Promise.all([
      hasUsersEntity
        ? rv.RunView<{ ID: string; Name?: string; Email?: string; Type?: string; IsActive?: boolean }>(
            {
              EntityName: 'MJ: Users',
              ExtraFilter: `ID = '${EscapeSQLString(userId)}'`,
              Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
              MaxRows: 1,
              BypassCache: true,
              ResultType: 'simple',
            },
            sysUser,
          )
        : Promise.resolve({
            Success: true,
            Results: [] as Array<{ ID: string; Name?: string; Email?: string; Type?: string; IsActive?: boolean }>,
          }),
      hasUserRolesEntity
        ? rv.RunView<{ UserID: string; RoleID: string; Role?: string }>(
            {
              EntityName: 'MJ: User Roles',
              ExtraFilter: `UserID = '${EscapeSQLString(userId)}'`,
              Fields: ['UserID', 'RoleID', 'Role'],
              BypassCache: true,
              ResultType: 'simple',
            },
            sysUser,
          )
        : Promise.resolve({
            Success: true,
            Results: [] as Array<{ UserID: string; RoleID: string; Role?: string }>,
          }),
    ]);
    // R2-H8: Never silently trust stale pre-revocation roles when authoritative MJ: User Roles query fails!
    if (hasUserRolesEntity && (!rolesRes.Success || !Array.isArray(rolesRes.Results))) {
      return null;
    }
    const userRow = userRes.Success ? userRes.Results?.[0] : null;
    if (!userRow?.ID && !matchedFallback) return null;
    const freshUserRoles = hasUserRolesEntity
      ? rolesRes.Results.map((r) => new UserRoleInfo({ UserID: r.UserID, RoleID: r.RoleID, Role: r.Role }))
      : matchedFallback?.UserRoles ?? [];
    return new UserInfo(provider, {
      ID: userRow?.ID ?? matchedFallback!.ID,
      Name: userRow?.Name ?? matchedFallback?.Name ?? userRow?.Email ?? userId,
      Email: userRow?.Email ?? matchedFallback?.Email ?? '',
      Type: userRow?.Type ?? matchedFallback?.Type ?? 'User',
      IsActive: userRow?.IsActive ?? matchedFallback?.IsActive ?? true,
      UserRoles: freshUserRoles,
    });
  } catch {
    return null;
  }
}

async function executeAutomaticSpaceGrantRevocation(
  provider: IMetadataProvider,
  affectedUserIds: ReadonlyArray<string>,
  fallbackUser: UserInfo | undefined,
  revocationInput: {
    AccountID?: string;
    RevokedGraphID?: string;
    SourceEntityID?: string;
    SourceRecordID?: string;
    RevokedRoleID?: string;
    ReconcileLiveAccess?: boolean;
    Reason: string;
  },
): Promise<void> {
  try {
    const uniqueIds = new UUIDSet(affectedUserIds);
    if (uniqueIds.Size === 0) {
      GetInboxSemanticVectorService().InvalidateUserRevocationCaches(null);
      return;
    }
    // HandleSpaceGrantRevoked does not sign or verify HMAC tokens; use a per-process CSPRNG fallback
    // rather than a hardcoded public string when a background listener runs without INBOX_HMAC_SECRET.
    const hmacFallback = resolveRevocationListenerHmacSecret();
    const service = new InboxService({ HmacSecret: hmacFallback });
    const failedQueue = getFailedRevocationQueue();
    for (const uid of uniqueIds) {
      const retryKey = makeFailedRevocationKey(uid, revocationInput);
      const existingSeqBeforeExec = failedQueue.get(retryKey)?.QueuedSeq ?? null;
      const enqueueForRetry = (): void => {
        setBoundedFailedRevocationEntry(failedQueue, retryKey, {
          Provider: provider,
          UserID: uid,
          FallbackUser: fallbackUser,
          RevocationInput: { ...revocationInput },
          QueuedAtMs: Date.now(),
          QueuedSeq: ++failedRevocationSeqClock,
        });
      };
      GetInboxSemanticVectorService().InvalidateUserRevocationCaches(uid);
      const affectedUser = await resolveFullUserInfoById(provider, uid, fallbackUser);
      if (!affectedUser) {
        // R7-H1: Preserve failed automatic reconciliation when authoritative principal/role lookup fails!
        enqueueForRetry();
        continue;
      }
      try {
        const res = await service.HandleSpaceGrantRevoked(provider, affectedUser, {
          AccountID: revocationInput.AccountID,
          RevokedGraphID: revocationInput.RevokedGraphID,
          SourceEntityID: revocationInput.SourceEntityID,
          SourceRecordID: revocationInput.SourceRecordID,
          RevokedRoleID: revocationInput.RevokedRoleID,
          ReconcileLiveAccess: revocationInput.ReconcileLiveAccess,
          Reason: revocationInput.Reason,
          AllowGlobalVectorDelete: false,
        });
        if (res.Success) {
          if (existingSeqBeforeExec !== null && failedQueue.get(retryKey)?.QueuedSeq === existingSeqBeforeExec) {
            failedQueue.delete(retryKey);
          }
        } else {
          // R7-H1 / R8-H2: Preserve failed automatic reconciliation for deterministic retry once lookup recovers!
          enqueueForRetry();
        }
      } catch {
        enqueueForRetry();
      }
    }
  } catch (err) {
    LogError(`Inbox automatic revocation listener failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Automatically subscribes to committed MJ `BaseEntity` grant/permission/binding mutations AND
 * revocation component events so revocations on `MJ: Inbox Accounts`, `MJ: Graph Permissions`,
 * `MJ: Resource Permissions`, `MJ: User Connected Account Bindings`, `MJ: Entity Permissions`,
 * and `MJ: User Roles` automatically execute the full `HandleSpaceGrantRevoked` workflow
 * (evicting SearchEngine + GraphEngine caches, retracting Personal Graph inferred edges,
 * notifying extensions, and broadcasting `INBOX_SPACE_GRANT_REVOKED_EVENT_CODE`) (R1-H19, R2-H8).
 */
export function EnsureInboxRevocationListenersRegistered(): void {
  const store = GetGlobalObjectStore();
  if (store?.[INBOX_REVOCATION_LISTENER_KEY]) {
    return;
  }
  if (store) {
    store[INBOX_REVOCATION_LISTENER_KEY] = true;
  }
  const syntheticGrantEntities = new Set([
    'mj: resource permissions',
    'mj: user connected account bindings',
    'mj: entity permissions',
    'mj: inbox accounts',
    'mj: graph permissions',
    'mj: user roles',
  ]);

  MJGlobal.Instance.GetEventListener().subscribe((event) => {
    try {
      if (!event || event.event !== MJEventType.ComponentEvent) return;

      // 1. Committed BaseEntity lifecycle events (real production save/delete path, R2-H8).
      if (event.eventCode === BaseEntity.BaseEventCode && event.args && typeof event.args === 'object') {
        const beEvent = event.args as BaseEntityEvent;
        const entity = beEvent.baseEntity;
        const entityName = (entity?.EntityInfo?.Name ?? beEvent.entityName ?? '').trim().toLowerCase();
        const provider = beEvent.provider ?? (entity?.ProviderToUse as unknown as IMetadataProvider | undefined);
        const fallbackUser = entity?.ContextCurrentUser ?? provider?.CurrentUser;

        if (!entity || !entityName) return;

        if (entityName === 'mj: inbox accounts') {
          const preMap = getPreSaveAccountGrantMap();
          const acctIdRaw = readEntityOrOldValue(entity, 'ID');
          const acctId = typeof acctIdRaw === 'string' ? acctIdRaw.trim() : '';
          if (!acctId) return;
          const acctKey = acctId.toLowerCase();

          if (beEvent.type === 'save_started') {
            const oldPolicy = parseAuthorizedPolicyLists(readEntityFieldOldValue(entity, 'SyncPolicyJSON'));
            const oldActive = readEntityFieldOldValue(entity, 'IsActive');
            const oldOwner = readEntityFieldOldValue(entity, 'OwnerUserID');
            preMap.set(acctKey, {
              AuthorizedUserIDs: oldPolicy.UserIDs,
              AuthorizedRoleIDs: oldPolicy.RoleIDs,
              IsActive: oldActive !== false,
              OwnerUserID: typeof oldOwner === 'string' && oldOwner.trim() ? oldOwner.trim() : null,
              CapturedAtMs: Date.now(),
            });
            return;
          }

          if (beEvent.type === 'save') {
            const prev = preMap.get(acctKey);
            preMap.delete(acctKey);
            if (!prev) return;
            const currPolicy = parseAuthorizedPolicyLists(readEntityOrOldValue(entity, 'SyncPolicyJSON'));
            const currActive = readEntityOrOldValue(entity, 'IsActive') !== false;
            const currUserSet = new UUIDSet(currPolicy.UserIDs);
            const currRoleSet = new UUIDSet(currPolicy.RoleIDs);

            const removedUserIds: string[] = [];
            const removedRoleIds: string[] = [];
            if (prev.IsActive && !currActive) {
              if (prev.OwnerUserID) removedUserIds.push(prev.OwnerUserID);
              removedUserIds.push(...prev.AuthorizedUserIDs);
              removedRoleIds.push(...prev.AuthorizedRoleIDs);
            } else {
              for (const uid of prev.AuthorizedUserIDs) {
                if (!currUserSet.Has(uid)) removedUserIds.push(uid);
              }
              for (const rid of prev.AuthorizedRoleIDs) {
                if (!currRoleSet.Has(rid)) removedRoleIds.push(rid);
              }
            }
            if (removedUserIds.length === 0 && removedRoleIds.length === 0) return;

            for (const uid of removedUserIds) {
              GetInboxSemanticVectorService().InvalidateUserRevocationCaches(uid);
            }
            if (provider) {
              trackInboxRevocationTask(
                (async () => {
                  const revInput = {
                    AccountID: acctId,
                    Reason: prev.IsActive && !currActive ? 'Inbox account deactivated' : 'Inbox shared account grant revoked',
                  };
                  const allAffected = [...removedUserIds];
                  const failedRoleIds: string[] = [];
                  for (const rid of removedRoleIds) {
                    const roleRes = await resolveUserIdsForRole(provider, rid, fallbackUser);
                    if (roleRes.Success) allAffected.push(...roleRes.UserIDs);
                    else failedRoleIds.push(rid);
                  }
                  if (failedRoleIds.length > 0) {
                    enqueueFailedRoleExpansionRevocation(provider, failedRoleIds, fallbackUser, revInput);
                  }
                  if (allAffected.length > 0 || failedRoleIds.length === 0) {
                    await executeAutomaticSpaceGrantRevocation(provider, allAffected, fallbackUser, revInput);
                  }
                })(),
              );
            }
            return;
          }

          if (beEvent.type === 'delete') {
            preMap.delete(acctKey);
            const oldVals = extractDeleteOldValues(beEvent.payload);
            const oldPolicy = parseAuthorizedPolicyLists(readEntityOrOldValue(entity, 'SyncPolicyJSON', oldVals));
            const oldOwner = readEntityOrOldValue(entity, 'OwnerUserID', oldVals);
            const affectedUsers = [...oldPolicy.UserIDs];
            if (typeof oldOwner === 'string' && oldOwner.trim()) affectedUsers.push(oldOwner.trim());
            for (const uid of affectedUsers) {
              GetInboxSemanticVectorService().InvalidateUserRevocationCaches(uid);
            }
            if (provider) {
              trackInboxRevocationTask(
                (async () => {
                  const revInput = { AccountID: acctId, Reason: 'Inbox account deleted' };
                  const failedRoleIds: string[] = [];
                  for (const rid of oldPolicy.RoleIDs) {
                    const roleRes = await resolveUserIdsForRole(provider, rid, fallbackUser);
                    if (roleRes.Success) affectedUsers.push(...roleRes.UserIDs);
                    else failedRoleIds.push(rid);
                  }
                  if (failedRoleIds.length > 0) {
                    enqueueFailedRoleExpansionRevocation(provider, failedRoleIds, fallbackUser, revInput);
                  }
                  if (affectedUsers.length > 0 || failedRoleIds.length === 0) {
                    await executeAutomaticSpaceGrantRevocation(provider, affectedUsers, fallbackUser, revInput);
                  }
                })(),
              );
            }
            return;
          }
          return;
        }

        if (entityName === 'mj: graph permissions') {
          const preMap = getPreSaveGraphPermMap();
          const permIdRaw = readEntityOrOldValue(entity, 'ID');
          const permId = typeof permIdRaw === 'string' ? permIdRaw.trim() : '';
          const permKey = permId.toLowerCase();

          if (beEvent.type === 'save_started' && permKey) {
            const gId = readEntityFieldOldValue(entity, 'GraphID');
            const uId = readEntityFieldOldValue(entity, 'UserID');
            const rId = readEntityFieldOldValue(entity, 'RoleID');
            const lvl = readEntityFieldOldValue(entity, 'PermissionLevel');
            preMap.set(permKey, {
              GraphID: typeof gId === 'string' && gId.trim() ? gId.trim() : null,
              UserID: typeof uId === 'string' && uId.trim() ? uId.trim() : null,
              RoleID: typeof rId === 'string' && rId.trim() ? rId.trim() : null,
              PermissionLevel: typeof lvl === 'string' && lvl.trim() ? lvl.trim() : null,
              CapturedAtMs: Date.now(),
            });
            return;
          }

          if (beEvent.type === 'delete' || beEvent.type === 'save') {
            const prev = permKey ? preMap.get(permKey) : undefined;
            if (permKey) preMap.delete(permKey);

            let revokedGraphId: string | null = null;
            let revokedUserId: string | null = null;
            let revokedRoleId: string | null = null;

            if (beEvent.type === 'delete') {
              const oldVals = extractDeleteOldValues(beEvent.payload);
              const rawLvl = readEntityOrOldValue(entity, 'PermissionLevel', oldVals);
              if (typeof rawLvl === 'string' && rawLvl.trim().toLowerCase() === 'none') return;
              const rawGraph = readEntityOrOldValue(entity, 'GraphID', oldVals);
              const rawUser = readEntityOrOldValue(entity, 'UserID', oldVals);
              const rawRole = readEntityOrOldValue(entity, 'RoleID', oldVals);
              revokedGraphId = typeof rawGraph === 'string' && rawGraph.trim() ? rawGraph.trim() : null;
              revokedUserId = typeof rawUser === 'string' && rawUser.trim() ? rawUser.trim() : null;
              revokedRoleId = typeof rawRole === 'string' && rawRole.trim() ? rawRole.trim() : null;
            } else if (prev && prev.PermissionLevel && prev.PermissionLevel.toLowerCase() !== 'none') {
              const currLvl = readEntityOrOldValue(entity, 'PermissionLevel');
              const currUser = readEntityOrOldValue(entity, 'UserID');
              const currRole = readEntityOrOldValue(entity, 'RoleID');
              const currGraph = readEntityOrOldValue(entity, 'GraphID');
              const currLvlStr = typeof currLvl === 'string' ? currLvl.trim().toLowerCase() : '';
              const currUserStr = typeof currUser === 'string' ? currUser.trim() : null;
              const currRoleStr = typeof currRole === 'string' ? currRole.trim() : null;
              const currGraphStr = typeof currGraph === 'string' ? currGraph.trim() : null;
              const lostGrant =
                currLvlStr === 'none' ||
                (prev.UserID !== null && (!currUserStr || !UUIDsEqual(prev.UserID, currUserStr))) ||
                (prev.RoleID !== null && (!currRoleStr || !UUIDsEqual(prev.RoleID, currRoleStr))) ||
                (prev.GraphID !== null && (!currGraphStr || !UUIDsEqual(prev.GraphID, currGraphStr)));
              if (!lostGrant) return;
              revokedGraphId = prev.GraphID;
              revokedUserId = prev.UserID;
              revokedRoleId = prev.RoleID;
            } else {
              return;
            }

            if (revokedUserId) {
              GetInboxSemanticVectorService().InvalidateUserRevocationCaches(revokedUserId);
            } else {
              GetInboxSemanticVectorService().InvalidateUserRevocationCaches(null);
            }
            if (provider && revokedGraphId) {
              const graphsEntityId = provider.EntityByName('MJ: Graphs')?.ID;
              trackInboxRevocationTask(
                (async () => {
                  const revInput = {
                    RevokedGraphID: revokedGraphId,
                    SourceEntityID: graphsEntityId,
                    SourceRecordID: revokedGraphId,
                    Reason: 'Graph permission revoked',
                  };
                  const affectedUsers: string[] = [];
                  if (revokedUserId) affectedUsers.push(revokedUserId);
                  const failedRoleIds: string[] = [];
                  if (revokedRoleId) {
                    const roleRes = await resolveUserIdsForRole(provider, revokedRoleId, fallbackUser);
                    if (roleRes.Success) affectedUsers.push(...roleRes.UserIDs);
                    else failedRoleIds.push(revokedRoleId);
                  }
                  if (failedRoleIds.length > 0) {
                    enqueueFailedRoleExpansionRevocation(provider, failedRoleIds, fallbackUser, revInput);
                  }
                  if (affectedUsers.length > 0 || failedRoleIds.length === 0) {
                    await executeAutomaticSpaceGrantRevocation(provider, affectedUsers, fallbackUser, revInput);
                  }
                })(),
              );
            }
            return;
          }
          return;
        }

        if (
          (beEvent.type === 'delete' || beEvent.type === 'save') &&
          (entityName === 'mj: resource permissions' ||
            entityName === 'mj: user connected account bindings' ||
            entityName === 'mj: entity permissions' ||
            entityName === 'mj: user roles')
        ) {
          const oldVals = beEvent.type === 'delete' ? extractDeleteOldValues(beEvent.payload) : null;
          const rawUser = readEntityOrOldValue(entity, 'UserID', oldVals);
          const rawRole = readEntityOrOldValue(entity, 'RoleID', oldVals);
          const rawEntityId = readEntityOrOldValue(entity, 'EntityID', oldVals);
          const rawResourceRecordId = readEntityOrOldValue(entity, 'ResourceRecordID', oldVals);
          const rawAccountId = readEntityOrOldValue(entity, 'AccountID', oldVals);
          const affectedUserId = typeof rawUser === 'string' && rawUser.trim() ? rawUser.trim() : null;
          const affectedRoleId = typeof rawRole === 'string' && rawRole.trim() ? rawRole.trim() : null;
          const sourceEntityId = typeof rawEntityId === 'string' && rawEntityId.trim() ? rawEntityId.trim() : undefined;
          const sourceRecordId =
            typeof rawResourceRecordId === 'string' && rawResourceRecordId.trim()
              ? rawResourceRecordId.trim()
              : undefined;
          const accountId = typeof rawAccountId === 'string' && rawAccountId.trim() ? rawAccountId.trim() : undefined;

          GetInboxSemanticVectorService().InvalidateUserRevocationCaches(affectedUserId);
          MJGlobal.Instance.RaiseEvent({
            component: entity,
            event: MJEventType.ComponentEvent,
            eventCode: INBOX_SPACE_GRANT_REVOKED_EVENT_CODE,
            args: {
              UserID: affectedUserId,
              AccountID: accountId ?? null,
              SourceEntityID: sourceEntityId ?? null,
              SourceRecordID: sourceRecordId ?? null,
              Reason: `${entityName} ${beEvent.type}`,
            },
          });

          if (provider) {
            trackInboxRevocationTask(
              (async () => {
                const affectedUsers: string[] = [];
                if (affectedUserId) affectedUsers.push(affectedUserId);
                if (affectedRoleId) {
                  const roleRes = await resolveUserIdsForRole(provider, affectedRoleId, fallbackUser);
                  if (roleRes.Success) {
                    affectedUsers.push(...roleRes.UserIDs);
                  } else {
                    enqueueFailedRoleExpansionRevocation(provider, [affectedRoleId], fallbackUser, {
                      AccountID: accountId,
                      SourceEntityID: sourceEntityId,
                      SourceRecordID: sourceRecordId,
                      RevokedRoleID: affectedRoleId,
                      ReconcileLiveAccess: !sourceRecordId && !accountId,
                      Reason: `${entityName} ${beEvent.type}`,
                    });
                  }
                }
                if (affectedUsers.length > 0) {
                  await executeAutomaticSpaceGrantRevocation(provider, affectedUsers, fallbackUser, {
                    AccountID: accountId,
                    SourceEntityID: sourceEntityId,
                    SourceRecordID: sourceRecordId,
                    RevokedRoleID: affectedRoleId ?? undefined,
                    ReconcileLiveAccess: !sourceRecordId && !accountId,
                    Reason: `${entityName} ${beEvent.type}`,
                  });
                }
              })(),
            );
          }
          return;
        }
        return;
      }

      // 2. Legacy / synthetic component revocation events.
      const args = event.args as Record<string, unknown> | undefined;
      const entityName = typeof args?.['entityName'] === 'string' ? args['entityName'].trim().toLowerCase() : '';
      const action = typeof args?.['action'] === 'string' ? args['action'].trim().toLowerCase() : '';
      if (!syntheticGrantEntities.has(entityName)) return;
      if (action !== 'delete' && action !== 'revoke' && action !== 'disable' && action !== 'update') return;
      const affectedUserId = typeof args?.['userId'] === 'string' ? args['userId'].trim() : null;
      GetInboxSemanticVectorService().InvalidateUserRevocationCaches(affectedUserId);
    } catch {
      // Never throw inside global event subscriber.
    }
  });
}

const SAFE_INLINE_CID_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

const CID_HTML_SCAN_WINDOW_BYTES = 2 * 1024 * 1024; // 2 MB bounded scan window for untrusted email HTML
const CID_TOKEN_CHAR_BOUND = 998; // RFC 5322 max line/Content-ID length bound
const CID_TAG_LOOKBACK_CHARS = 4096; // bounded backward tag scan window so malformed HTML never causes O(n^2) scans

function isSafeInlineCidImageMime(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return SAFE_INLINE_CID_IMAGE_MIMES.has(mime);
}

function normalizeMessageContentId(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  if (/^cid:/i.test(cleaned)) {
    cleaned = cleaned.slice(4).trim();
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned.toLowerCase();
}

/**
 * Strictly O(n) linear-time (ReDoS-free) verifier confirming `normalizedCid` is referenced inside `bodyHtml`
 * via an `<img ... src="cid:...">` attribute or CSS `url(cid:...)` token.
 * Explicitly excludes `<iframe src>`, `<script src>`, `<embed src>`, and `<object data>`.
 */
function messageBodyReferencesCid(bodyHtml: string | null | undefined, normalizedCid: string): boolean {
  if (!bodyHtml || !normalizedCid) {
    return false;
  }
  const bounded = bodyHtml.length > CID_HTML_SCAN_WINDOW_BYTES
    ? bodyHtml.slice(0, CID_HTML_SCAN_WINDOW_BYTES)
    : bodyHtml;
  const lower = bounded.toLowerCase();
  let searchPos = 0;

  while (searchPos < lower.length) {
    const idx = lower.indexOf('cid:', searchPos);
    if (idx === -1) return false;
    const tokenStart = idx + 4;

    // Read the bounded CID token following `cid:` until a quote, HTML entity, delimiter, or whitespace.
    let end = tokenStart;
    while (end < lower.length) {
      const ch = lower.charCodeAt(end);
      if (
        ch <= 32 || // whitespace / control
        ch === 34 || // "
        ch === 39 || // '
        ch === 41 || // )
        ch === 62 || // >
        ch === 59 // ; (also terminates &quot;)
      ) {
        break;
      }
      // Stop before `&quot;` or `&#39;` entity delimiters in serialized attributes.
      if (ch === 38 && (lower.startsWith('&quot;', end) || lower.startsWith('&#39;', end) || lower.startsWith('&apos;', end))) {
        break;
      }
      end++;
    }
    // Always advance past the entire scanned token so `cid:cid:cid:...` runs in strict O(n) time.
    searchPos = Math.max(end, tokenStart);
    if (end - tokenStart === 0 || end - tokenStart > CID_TOKEN_CHAR_BOUND) {
      continue;
    }

    const foundCid = normalizeMessageContentId(lower.slice(tokenStart, end));
    if (foundCid !== normalizedCid) {
      continue;
    }

    // Verify immediate syntactic context is either CSS `url(...)` or an `<img ... src=...>` attribute.
    const prefixStart = Math.max(0, idx - 32);
    const immediatePrefix = lower.slice(prefixStart, idx).replace(/&(?:quot|apos|#39|#34);/g, '"');
    if (/url\(\s*["']?$/.test(immediatePrefix)) {
      return true;
    }
    if (/(?:^|[\s<"'/])src\s*=\s*["']?$/.test(immediatePrefix)) {
      const lookbackStart = Math.max(0, idx - CID_TAG_LOOKBACK_CHARS);
      const tagWindow = lower.slice(lookbackStart, idx);
      const openRel = tagWindow.lastIndexOf('<');
      const closeRel = tagWindow.lastIndexOf('>');
      if (openRel > closeRel && /^<\s*img(?:[\s/]|$)/.test(tagWindow.slice(openRel, openRel + 12))) {
        return true;
      }
    }
  }

  return false;
}

EnsureInboxRevocationListenersRegistered();
