import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import type {
  ConfiguredWorkflowResolutionErrorCode,
  ConfiguredWorkflowResolutionSource,
} from '@memberjunction/ai-agents';
import type {
  InboxDecisionEscalationReason,
  InboxFastDecisionResult,
} from '../ai/inbox-decision-service.js';
import type {
  InboxExecutedAutomationSummary,
  InboxSmartOverrideOptions,
  InboxTriageDisposition,
  InboxTriageProvenance,
  InboxTriageResult,
  InboxAIService,
} from '../ai/inbox-ai-service.js';
import type { ResolvedInboxPolicyResult } from '../governance/governance-policy-engine.js';
import type { InboxCachePolicy, ProviderActionDescriptor } from '../registries/base-channel-provider.js';
import type {
  InboxRuleEvaluationResult,
  InboxRuleRecord,
  MatchedRuleActionTrigger,
  MatchedRuleAgentTrigger,
  MatchedRuleProjectLink,
  MatchedRuleProviderAction,
} from '../rules/deterministic-rule-engine.js';
import type {
  AgentAccessibleInboxAccountsResult,
  InboxAgentBindingDenial,
} from './inbox-agent-binding-gate.js';
import type { AuthorizedSharedThreadScope } from '../entities/inbox-agent-binding-entity-guard.js';
import type { InboxUserSettings } from './inbox-triage-workflow-helpers.js';

/** Origin of a triage workflow execution. */
export type InboxTriageTriggerSource = 'Ingestion' | 'ManualReTriage';

/**
 * Full principal-scoped snapshot of a thread's triage inputs loaded by Step 1
 * (`Inbox: Load Triage Context`).
 *
 * Security (`#8324` / H1): held strictly in-memory inside the server-minted
 * `AsyncLocalStorage` workflow scope frame (`InboxTriageWorkflowScopeFrame.State`) so email
 * bodies, subjects, participants, user steering, and active rules are NEVER copied into
 * unguarded `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`, or `MJ: Action Execution Logs`.
 */
export interface InboxLoadedTriageContext {
  ThreadID: string;
  AccountID: string;
  MessageID: string | null;
  TriggerSource: InboxTriageTriggerSource;
  Subject: string | null;
  Snippet: string | null;
  SenderName: string | null;
  SenderAddress: string | null;
  RecipientAddresses: string[];
  BodyText: string;
  ChannelKind: MJInboxMessageEntity['SourceChannelKind'];
  IsExternalAudience: boolean;
  Direction: MJInboxMessageEntity['Direction'];
  HasAttachments: boolean;
  IsOrgShared: boolean;
  IsSharedGrant: boolean;
  IsSharedNonOwner: boolean;
  ExistingCollapsedCount: number;
  /** Existing persisted thread `TriageSummary` prior to this triage run (Opus R3-M12). */
  ExistingTriageSummary?: string | null;
  ActiveRules: InboxRuleRecord[];
  ResolvedPolicy: ResolvedInboxPolicyResult;
  UserSettings: InboxUserSettings | null;
  UserTriageSteering: string | null;
  ResolvedEntityContext: string[];
  /** Active accessible Cross-App Projects offered to AI triage for optional project assignment. */
  ActiveProjects?: ReadonlyArray<{ ID: string; Name: string; Description?: string | null }>;
  DeclaredProviderActions: ProviderActionDescriptor[];
  UserRoleNames: string[];
  ImportedSourceTags: string[];
  IsVIP: boolean;
  /**
   * Effective channel cache policy resolved fail-closed from the channel driver and
   * `MJ: Inbox Channel Types.CapabilitiesJSON`. When `'NoCache'`, AI triage tiers and
   * persisted prose summaries/provenance are strictly suppressed.
   */
  CachePolicy?: InboxCachePolicy;
  /**
   * True on an Ingestion retry when `MJ: Inbox Messages.MetadataJSON.triageCoreAppliedAt` is
   * already present — even on legacy messages written before `triageCommittedState` existed
   * (Astra R13-M12). Suppresses paid AI re-classification independently of snapshot presence.
   */
  CoreAlreadyApplied?: boolean;
  /**
   * Compact committed triage state previously persisted alongside `triageCoreAppliedAt` on this
   * message during an earlier Ingestion attempt (Astra R12-M13 / Opus R12-L9). When present on an
   * Ingestion retry, Steps 2–4 short-circuit paid classification and Step 5 resumes only unfinished
   * automations while preserving the original VIP flag and `PromptRunID` provenance.
   */
  CommittedTriageState?: InboxCommittedTriageState | null;
  /**
   * Non-overridable safety denial for Agent-owned accounts (quarantined/held message, paused/inactive
   * agent or owner, malformed policy config, or exhausted spend cap). Enforced BEFORE `ManualReTriage`.
   */
  AgentSafetyDenialReason?: string | null;
  /**
   * Durable spend-reservation metadata attached for Agent-owned accounts with configured daily caps
   * so Steps 3 & 4 reserve slots before LLM execution and reconcile actual spend afterward.
   */
  AgentTriageSpendGuard?: {
    readonly AgentID: string;
    readonly OwnerUserID: string;
    readonly ChannelKey: string;
    readonly ThreadKey: string;
    readonly MessageID: string | null;
    readonly SenderKey: string;
    readonly PerSenderDailySpendCapUSD?: number | null;
    readonly AgentDailySpendCapUSD?: number | null;
    readonly OrgDailySpendCapUSD?: number | null;
  } | null;
}

/**
 * Privacy-safe committed core triage state persisted alongside `triageCoreAppliedAt` inside
 * `MJ: Inbox Messages.MetadataJSON` (zero raw message body, subject, or sender text).
 */
export interface InboxCommittedTriageState {
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  CategoryID: string | null;
  CategoryName: string | null;
  NeedsReply?: boolean;
  IsVIP: boolean;
  /** True when the committed core mutation transitioned the thread from non-Urgent into Urgent (Opus R13-M5). */
  UrgentReEntered?: boolean;
  PromptRunID: string | null;
  TriageTier?: InboxTriageProvenance['TriageTier'];
  DecisionPromptRunID?: string | null;
  DecisionModelName?: string | null;
  Confidence?: number | null;
  Disposition?: InboxTriageDisposition | null;
  EscalationReasons?: InboxDecisionEscalationReason[];
  SuggestedTags: string[];
  RuleTagsApplied: string[];
  TriageCategoryForSource: string | null;
  ImportedSourceTags: string[];
  MatchedRuleIDs: string[];
  MatchedRuleNames: string[];
  RuleOutcome?: InboxRuleEvaluationSnapshot | null;
}

/**
 * Lean, privacy-safe summary emitted by Step 1 (`Inbox: Load Triage Context`) into the Flow
 * payload. Contains ONLY IDs and routing booleans — zero message body, subject, sender,
 * recipient, steering, or rule contents.
 */
export interface InboxTriageContextSummary {
  ThreadID: string;
  AccountID: string;
  MessageID: string | null;
  ChannelKind: MJInboxMessageEntity['SourceChannelKind'];
  IsOrgShared: boolean;
  IsVIP: boolean;
  ActiveRuleCount: number;
  AITriageEnabled: boolean;
}

/**
 * JSON-serializable projection of {@link InboxRuleEvaluationResult} held in-memory inside the
 * server workflow scope frame across downstream triage steps.
 */
export interface InboxRuleEvaluationSnapshot {
  MatchedRuleIDs: string[];
  MatchedRuleNames: string[];
  CategoryName: string | null;
  CategoryLocked: boolean;
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  PriorityLocked: boolean;
  TagsToAdd: string[];
  Archive: boolean;
  MarkRead: boolean;
  MarkNeedsReply: boolean | null;
  SnoozeUntilIso: string | null;
  Collapse: boolean;
  SkipAITriage: boolean;
  ProviderActions: MatchedRuleProviderAction[];
  TriggerActions: MatchedRuleActionTrigger[];
  TriggerAgents: MatchedRuleAgentTrigger[];
  LinkProjects?: MatchedRuleProjectLink[];
  SmartOverridePromptID: string | null;
  SmartOverrideInstructions: string | null;
}

/** Convert a live {@link InboxRuleEvaluationResult} into a JSON-safe {@link InboxRuleEvaluationSnapshot}. */
export function ToRuleEvaluationSnapshot(result: InboxRuleEvaluationResult): InboxRuleEvaluationSnapshot {
  return {
    MatchedRuleIDs: [...result.MatchedRuleIDs],
    MatchedRuleNames: [...result.MatchedRuleNames],
    CategoryName: result.CategoryName,
    CategoryLocked: result.CategoryLocked,
    Priority: result.Priority,
    PriorityLocked: result.PriorityLocked,
    TagsToAdd: [...result.TagsToAdd],
    Archive: result.Archive,
    MarkRead: result.MarkRead,
    MarkNeedsReply: result.MarkNeedsReply,
    SnoozeUntilIso: result.SnoozeUntil ? result.SnoozeUntil.toISOString() : null,
    Collapse: result.Collapse,
    SkipAITriage: result.SkipAITriage,
    ProviderActions: result.ProviderActions.map((a) => ({
      ...a,
      ...(a.Params ? { Params: { ...a.Params } } : {}),
    })),
    TriggerActions: result.TriggerActions.map((a) => ({ ...a })),
    TriggerAgents: result.TriggerAgents.map((a) => ({ ...a })),
    LinkProjects: (result.LinkProjects ?? []).map((p) => ({ ...p })),
    SmartOverridePromptID: result.SmartOverridePromptID,
    SmartOverrideInstructions: result.SmartOverrideInstructions,
  };
}

/** Convert a serialized {@link InboxRuleEvaluationSnapshot} back into {@link InboxRuleEvaluationResult}. */
export function FromRuleEvaluationSnapshot(snapshot: InboxRuleEvaluationSnapshot): InboxRuleEvaluationResult {
  const snoozeDate =
    snapshot.SnoozeUntilIso && !Number.isNaN(Date.parse(snapshot.SnoozeUntilIso))
      ? new Date(snapshot.SnoozeUntilIso)
      : null;
  return {
    MatchedRuleIDs: [...(snapshot.MatchedRuleIDs ?? [])],
    MatchedRuleNames: [...(snapshot.MatchedRuleNames ?? [])],
    CategoryName: snapshot.CategoryName ?? null,
    CategoryLocked: Boolean(snapshot.CategoryLocked),
    Priority: snapshot.Priority ?? null,
    PriorityLocked: Boolean(snapshot.PriorityLocked),
    TagsToAdd: [...(snapshot.TagsToAdd ?? [])],
    Archive: Boolean(snapshot.Archive),
    MarkRead: Boolean(snapshot.MarkRead),
    MarkNeedsReply: snapshot.MarkNeedsReply ?? null,
    SnoozeUntil: snoozeDate,
    Collapse: Boolean(snapshot.Collapse),
    SkipAITriage: Boolean(snapshot.SkipAITriage),
    ProviderActions: (snapshot.ProviderActions ?? []).map((a) => ({
      ...a,
      ...(a.Params ? { Params: { ...a.Params } } : {}),
    })),
    TriggerActions: (snapshot.TriggerActions ?? []).map((a) => ({ ...a })),
    TriggerAgents: (snapshot.TriggerAgents ?? []).map((a) => ({ ...a })),
    LinkProjects: (snapshot.LinkProjects ?? []).map((p) => ({ ...p })),
    SmartOverridePromptID: snapshot.SmartOverridePromptID ?? null,
    SmartOverrideInstructions: snapshot.SmartOverrideInstructions ?? null,
  };
}

/** Escalation trigger reason durably recorded once Step 6 (`Inbox: Handle Urgent Escalation`) completes cleanly. */
export type InboxTriageEscalationReason = 'Urgent' | 'VIP';

/**
 * Durable retryable pending triage reason recorded on `MJ: Inbox Messages.MetadataJSON.triagePendingReason`
 * when transient failures prevent full ingestion triage/automation/escalation completion (Astra R7-M15, R10-M7 / Opus R10-M4).
 */
export type InboxTriagePendingReason =
  | 'INGESTION_PENDING'
  | 'RULE_LOAD_FAILED'
  | 'WORKFLOW_RESOLUTION_FAILED'
  | 'SUPERSESSION_CHECK_FAILED'
  | 'CORE_SAVE_FAILED'
  | 'RESERVATION_PERSIST_FAILED'
  | 'AUTOMATION_PRE_EFFECT_FAILED'
  | 'TAG_APPLY_INCOMPLETE'
  | 'ESCALATION_RETRYABLE_CONFLICT';

/**
 * Durable marker written onto `MJ: Inbox Messages.MetadataJSON.triageEscalation` ONLY after
 * Step 6 (`Inbox: Handle Urgent Escalation`) completes without error.
 */
export interface InboxTriageEscalationMarker {
  HandledAt: string;
  HandledBy: string;
  Reasons: InboxTriageEscalationReason[];
  /**
   * Authoritative thread `triageUrgentReEnteredAt` generation timestamp (ms since epoch) that
   * this marker's `'Urgent'` escalation covers (Astra R10-M5). Prevents late finalization of an
   * older claim from suppressing a newer urgent re-entry.
   */
  UrgentGenerationMs?: number | null;
}

/** Full persisted triage outcome returned in-memory by Step 5 (`Inbox: Apply Triage Outcomes`). */
export interface InboxAppliedTriageOutcome {
  Success: boolean;
  ThreadID: string;
  MessageID: string | null;
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  IsVIP: boolean;
  /** Durable escalation reasons already completed on this thread prior to this run. */
  PriorEscalatedReasons?: InboxTriageEscalationReason[];
  /** `true` on Ingestion when every active escalation reason (Urgent/VIP) was already durably handled. */
  AlreadyEscalated?: boolean;
  CategoryID: string | null;
  CategoryName: string | null;
  Summary: string | null;
  NeedsReply?: boolean;
  SuggestedTags: string[];
  RuleTagsApplied: string[];
  PromptRunID: string | null;
  Provenance: InboxTriageProvenance | null;
  ExecutedActions: InboxExecutedAutomationSummary[];
  PropagatedSourceTags: string[];
  Errors: string[];
  ErrorMessage?: string;
  /** Durable retryable pending reason surfaced to `runIngestionPipeline` for bounded recovery (Opus R10-M4 / Astra R10-M7). */
  RetryablePendingReason?: InboxTriagePendingReason;
  /**
   * Confirmed pre-effect automation idempotency keys whose immediate release save failed (Astra R12-M12 / Opus R12-L8).
   * Surfaced so `stampRetryableTriagePendingMarker` durably reconciles them for the next retry.
   */
  PendingReleaseAutomationKeys?: string[];
  /** Per-reservation fencing tokens matching `PendingReleaseAutomationKeys` so delayed retries cannot erase a newer worker's successful reservation (Astra R14-H9). */
  PendingReleaseAutomationTokens?: Record<string, string>;
  /** Confirmed completed automation idempotency keys surfaced so retry markers preserve completion even when the provenance save fails (Opus R16-M2). */
  CompletedAutomationKeys?: string[];
  BindingDenial?: InboxAgentBindingDenial;
  NotFound?: boolean;
}

/** Full escalation result returned in-memory by Step 6 (`Inbox: Handle Urgent Escalation`). */
export interface InboxUrgentEscalationOutcome {
  Escalated: boolean;
  HandledBy: string;
  Reason: string;
  ThreadID: string;
  MessageID: string | null;
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  IsVIP: boolean;
  CategoryName: string | null;
  Summary: string | null;
  Metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Privacy-safe escalation summary persisted to the Flow payload by Step 6 (`Inbox: Handle Urgent Escalation`).
 * Contains NO email summary, subject, or message text.
 */
export interface InboxUrgentEscalationSummary {
  Escalated: boolean;
  HandledBy: string;
  ThreadID: string;
  MessageID: string | null;
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  IsVIP: boolean;
  /** False only when a real escalation fired (`Escalated: true`) but persisting its durable marker failed (Astra R5-M4). */
  MarkerSaved?: boolean;
  Metadata?: Record<string, string | number | boolean | null>;
}

/**
 * Batch-level ingestion prerequisites loaded once per `runIngestionPipeline` batch and reused
 * across every message in the batch via the server scope frame (avoiding N*4 redundant DB queries).
 */
export interface InboxTriageIngestionBatchCache {
  readonly Account: MJInboxAccountEntity;
  readonly ChannelType: MJInboxChannelTypeEntity;
  readonly ActiveRules: ReadonlyArray<InboxRuleRecord>;
  readonly ResolvedPolicy: ResolvedInboxPolicyResult;
  readonly UserSettings: InboxUserSettings | null;
}

/**
 * Mutable per-run server-side state held inside {@link InboxTriageWorkflowScopeFrame} (Node
 * `AsyncLocalStorage`, never serialized to DB). Keeps sensitive email bodies, subjects, rules,
 * steering, and triage summaries strictly out of unguarded `MJ: AI Agent Runs` / `Run Steps` /
 * `Action Execution Logs` tables while passing typed data seamlessly across all 6 steps.
 */
export interface InboxTriageWorkflowRuntimeState {
  LoadedContext?: InboxLoadedTriageContext;
  EvaluatedRuleOutcome?: InboxRuleEvaluationSnapshot;
  /** Tier 2 fast Decision model outcome held strictly in-memory inside the server scope frame. */
  FastDecision?: InboxFastDecisionResult;
  /** Persistable Tier 2 fast Decision baseline retained for routine threads or Tier 3 ingestion recovery. */
  FastDecisionBaseline?: InboxTriageResult;
  /** Set once Step 4 (`Inbox: AI Classify Thread`) begins so a late aborted Step 3 cannot overwrite Tier 3 state (Astra R3-H14 / Opus R3-M10). */
  Step4Started?: boolean;
  /** Set once Step 5 (`Inbox: Apply Triage Outcomes`) begins so a late aborted Tier 2/3 cannot mutate state after persistence begins. */
  Step5Started?: boolean;
  /** Set strictly AFTER Step 5 finishes all mandatory persistence/reservation/provenance work (Astra R5-H15). */
  Step5Completed?: boolean;
  /** Preserved non-generic Step 1/2 error code (e.g. `'RULE_LOAD_FAILED'`) for runner propagation (Astra R5-M7). */
  Step1ErrorCode?: string;
  /** Set when Step 6 escalation fired (`Escalated: true`) but saving its durable dedup marker failed (Astra R5-M4). */
  Step6MarkerSaveFailed?: boolean;
  /** Set when Step 6 hit a concurrent uncovered escalation claim conflict requiring bounded retry (Opus R10-M4). */
  EscalationRetryableConflict?: boolean;
  AIClassification?: InboxTriageResult;
  AppliedOutcome?: InboxAppliedTriageOutcome;
  EscalationOutcome?: InboxUrgentEscalationOutcome;
  FastDecisionErrorMessage?: string;
  Step3ErrorMessage?: string;
  Step5ErrorMessage?: string;
  readonly ImportedSourceTags?: ReadonlyArray<string>;
  readonly BatchCache?: InboxTriageIngestionBatchCache;
  /** Per-run memoized `#8324` guard access (scoped strictly to this single run). */
  MemoizedGuardAccess?: AgentAccessibleInboxAccountsResult;
  /** Per-run memoized narrow shared-thread allowance when triaging a shared thread (Opus R5-H3). */
  MemoizedGuardSharedThread?: AuthorizedSharedThreadScope | null;
}

/**
 * Lean, privacy-safe payload threaded through `'Inbox: Message Triage Workflow'`.
 * Holds ONLY IDs, routing booleans, and non-content metadata — zero message bodies, subjects,
 * sender/recipient addresses, user steering, or triage summaries.
 */
export interface InboxTriageWorkflowPayload {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  ImportedSourceTags?: string[];
  ContextLoaded?: boolean;
  ContextSummary?: InboxTriageContextSummary;
  RulesEvaluated?: boolean;
  MatchedDeterministic?: boolean;
  RequiresLLM?: boolean;
  MatchedRuleIDs?: string[];
  DecisionEvaluated?: boolean;
  DecisionSucceeded?: boolean;
  DecisionConfidence?: number | null;
  NeedsDeepLLM?: boolean;
  EscalationReasons?: InboxDecisionEscalationReason[];
  DecisionPromptRunID?: string | null;
  AIClassified?: boolean;
  AISkipped?: boolean;
  OutcomesApplied?: boolean;
  Priority?: MJInboxThreadEntity['TriagePriority'] | null;
  IsVIP?: boolean;
  AlreadyEscalated?: boolean;
  CategoryID?: string | null;
  NeedsReply?: boolean;
  PromptRunID?: string | null;
  EscalationSummary?: InboxUrgentEscalationSummary;
  /**
   * Optional output slot populated by custom org workflows that replace Step 5 with their own
   * action. The shipped Step 5 action stores the full outcome in-memory on `scope.State` instead.
   */
  AppliedOutcome?: InboxAppliedTriageOutcome;
}

/** Input passed to {@link InboxTriageWorkflowServiceRuntime.LoadTriageThreadContext}. */
export interface LoadTriageThreadContextInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  ImportedSourceTags?: ReadonlyArray<string>;
  TrustedAgentID?: string | null;
}

/** Result returned by {@link InboxTriageWorkflowServiceRuntime.LoadTriageThreadContext}. */
export type LoadTriageThreadContextResult =
  | { Status: 'not_found' }
  | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
  | { Status: 'error'; ErrorCode: 'RULE_LOAD_FAILED'; ErrorMessage: string }
  | { Status: 'ok'; Context: InboxLoadedTriageContext };

/** Input passed to {@link InboxTriageWorkflowServiceRuntime.ApplyTriageWorkflowOutcome}. */
export interface ApplyTriageWorkflowOutcomeInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  ImportedSourceTags?: ReadonlyArray<string>;
  Context?: InboxLoadedTriageContext | null;
  RuleOutcome?: InboxRuleEvaluationSnapshot | null;
  AIClassification?: InboxTriageResult | null;
  TrustedAgentID?: string | null;
  IsVIPOverride?: boolean;
  /** Optional cooperative cancellation signal propagated from `ActionEngineServer` / caller (Astra R12-M14). */
  AbortSignal?: AbortSignal;
}

/** Result returned by {@link InboxTriageWorkflowServiceRuntime.CheckThreadAgentBinding}. */
export type CheckThreadAgentBindingResult =
  | { Status: 'not_found' }
  | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
  | { Status: 'ok'; Thread: MJInboxThreadEntity; IsSharedGrant: boolean };

/**
 * Minimal runtime surface exposed by `InboxService` to the 6 triage workflow step actions
 * (avoids circular imports between `inbox-service.ts` and `actions/triage-workflow-actions.ts`).
 */
export interface InboxTriageWorkflowServiceRuntime {
  readonly AIService: InboxAIService;
  LoadTriageThreadContext(
    provider: IMetadataProvider,
    user: UserInfo,
    input: LoadTriageThreadContextInput,
  ): Promise<LoadTriageThreadContextResult>;
  ApplyTriageWorkflowOutcome(
    provider: IMetadataProvider,
    user: UserInfo,
    input: ApplyTriageWorkflowOutcomeInput,
  ): Promise<
    | { Status: 'not_found' }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'ok'; Outcome: InboxAppliedTriageOutcome }
  >;
  CheckThreadAgentBinding(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    trustedAgentId?: string | null,
  ): Promise<CheckThreadAgentBindingResult>;
  RecordUrgentEscalationHandled(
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
  ): Promise<boolean>;
  /**
   * Re-checks durable `triageEscalation` markers on `ThreadID` right before firing a custom
   * escalation hook inside the per-thread escalation mutex so concurrent ingestion runs cannot
   * fire duplicate Slack/Teams alerts (Astra R5-M4). Throws on read error rather than returning false.
   */
  IsUrgentEscalationAlreadyRecorded?(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      Priority: MJInboxThreadEntity['TriagePriority'] | null;
      IsVIP: boolean;
      TrustedAgentID?: string | null;
    },
  ): Promise<boolean>;
  /**
   * Atomically reserves a durable cross-worker / cross-request escalation claim on the target
   * message row (`FOR UPDATE` / `UPDLOCK, ROWLOCK` when SQL-backed) BEFORE firing Step 6 alerts
   * (Opus R6-M3 / Astra R6-M12).
   */
  ReserveUrgentEscalationClaim?(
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
  >;
  /** Atomically converts an active escalation claim into the durable `triageEscalation` marker. */
  FinalizeUrgentEscalationClaim?(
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
  ): Promise<boolean>;
  /** Atomically releases an active escalation claim (only if token matches) when the hook did not escalate. */
  ReleaseUrgentEscalationClaim?(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string | null;
      ClaimToken: string;
      TrustedAgentID?: string | null;
    },
  ): Promise<void>;
}

/** Input passed to {@link InboxTriageWorkflowRunner.Execute}. */
export interface InboxTriageWorkflowRunInput {
  Provider: IMetadataProvider;
  User: UserInfo;
  Service: InboxTriageWorkflowServiceRuntime;
  ThreadID: string;
  AccountID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  ImportedSourceTags?: ReadonlyArray<string>;
  ApplicationID?: string | null;
  /** Optional batch-level prerequisites preloaded once per ingestion sync batch. */
  BatchCache?: InboxTriageIngestionBatchCache;
  /**
   * When `true`, refuses to fall back to direct in-process action execution if the default
   * workflow metadata is not seeded (useful in tests and strict deployments).
   */
  RequireConfiguredWorkflow?: boolean;
  /** Optional cooperative cancellation signal propagated into Flow execution and unseeded fallback steps (Astra R3-H14). */
  AbortSignal?: AbortSignal;
}

/** Structured outcome returned by {@link InboxTriageWorkflowRunner.Execute}. */
export interface InboxTriageWorkflowRunResult {
  /** Computed only from trusted workflow scope, never from model payloads. */
  SemanticAIAllowed?: boolean;
  Success: boolean;
  ExecutedViaWorkflow: boolean;
  WorkflowAgentID?: string;
  WorkflowAgentName?: string;
  ResolutionSource?: ConfiguredWorkflowResolutionSource;
  DisabledBySetting?: boolean;
  IsMisconfigured?: boolean;
  ErrorCode?: ConfiguredWorkflowResolutionErrorCode | 'WORKFLOW_EXECUTION_FAILED';
  ErrorMessage?: string;
  Payload?: InboxTriageWorkflowPayload;
  AppliedOutcome?: InboxAppliedTriageOutcome;
  EscalationOutcome?: InboxUrgentEscalationOutcome;
  /** Durable retryable pending reason surfaced to `runIngestionPipeline` for bounded next-sync recovery (Opus R10-M4 / Astra R10-M7). */
  RetryablePendingReason?: InboxTriagePendingReason;
  /** Confirmed pre-effect automation keys awaiting durable release reconciliation (Astra R12-M12 / Opus R12-L8). */
  PendingReleaseAutomationKeys?: string[];
  /** Per-reservation fencing tokens matching `PendingReleaseAutomationKeys` (Astra R14-H9). */
  PendingReleaseAutomationTokens?: Record<string, string>;
  /** Confirmed completed automation keys surfaced so retry markers preserve completion on provenance save failures (Opus R16-M2). */
  CompletedAutomationKeys?: string[];
  Errors: string[];
}

/** Injectable seam executing the configured Inbox Message Triage Flow workflow. */
export interface InboxTriageWorkflowRunner {
  Execute(input: InboxTriageWorkflowRunInput): Promise<InboxTriageWorkflowRunResult>;
}

/** Build {@link InboxSmartOverrideOptions} from a rule evaluation snapshot and user settings. */
export function BuildTriageSmartOverrideOptions(
  ruleOutcome: InboxRuleEvaluationSnapshot | null | undefined,
  userSettings: InboxUserSettings | null | undefined,
): InboxSmartOverrideOptions | null {
  if (ruleOutcome?.SmartOverridePromptID || ruleOutcome?.SmartOverrideInstructions) {
    return {
      PromptID: ruleOutcome.SmartOverridePromptID,
      Instructions: ruleOutcome.SmartOverrideInstructions,
      Force: true,
    };
  }
  if (userSettings?.Triage.EnableSmartModelOverride) {
    return {
      PromptID: userSettings.Triage.PreferredSmartPromptID ?? null,
      Instructions: userSettings.Triage.SmartOverrideInstructions ?? null,
      Force: Boolean(userSettings.Triage.SmartOverrideInstructions?.trim()),
    };
  }
  return null;
}
