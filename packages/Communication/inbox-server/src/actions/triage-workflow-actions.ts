/**
 * @fileoverview Six overrideable `BaseAction` steps backing the shipped
 * `'Inbox: Message Triage Workflow'` 3-tier Flow agent.
 *
 * Every step exposes clean PascalCase `protected` extension methods so downstream
 * applications and organizations can subclass a single step and register it at higher
 * priority (`@RegisterClass(BaseAction, 'Inbox: ...', 2)`) without replacing the workflow.
 *
 * Security invariants (`#8324` / H1 / H2):
 * - Every action requires `params.ContextUser` and a `ThreadID`.
 * - Outside a server-minted {@link InboxTriageWorkflowScopeFrame} whose
 *   `(WorkflowAgentID, UserID, ThreadID)` matches the active execution, every action
 *   enforces `CheckThreadAgentBinding` and fails closed with `AGENT_NOT_BOUND`.
 * - Sensitive email content (message body, subject, sender/recipient addresses, user steering,
 *   active rules, triage summaries) is held strictly in-memory inside `ScopeState` and NEVER
 *   emitted into Flow payloads or Action parameters/results.
 * - Outside an authorized workflow scope, caller-supplied `TriageContext`, `RuleOutcome`,
 *   `AIClassification`, and `AppliedOutcome` are ignored unconditionally: context is reloaded
 *   and deterministic rules are re-evaluated server-side under `ContextUser`, and non-human
 *   agent callers cannot spoof `TriggerSource = 'ManualReTriage'` to bypass `EnableAITriage = false`.
 *
 * @module @memberjunction/inbox-server
 */

import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { AgentChannelSafetyGuard } from '@memberjunction/ai-agents';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
  AgentExecutionContext,
  LogStatus,
  LogWarning,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { MJInboxThreadEntity } from '@memberjunction/core-entities';
import {
  EvaluateInboxFastDecisionEscalation,
  FastDecisionToTriageResult,
  type InboxDecisionEscalationReason,
  type InboxFastDecisionInput,
  type InboxFastDecisionResult,
} from '../ai/inbox-decision-service.js';
import {
  IsCustomTriagePromptID,
  type InboxTriageResult,
} from '../ai/inbox-ai-service.js';
import type { InboxFastDecisionMode } from '../governance/governance-policy-engine.js';
import type { InboxAgentBindingDenial } from '../engine/inbox-agent-binding-gate.js';
import { EvaluateDeterministicRules } from '../rules/deterministic-rule-engine.js';
import {
  BuildTriageSmartOverrideOptions,
  FromRuleEvaluationSnapshot,
  ToRuleEvaluationSnapshot,
  type InboxAppliedTriageOutcome,
  type InboxLoadedTriageContext,
  type InboxRuleEvaluationSnapshot,
  type InboxTriageContextSummary,
  type InboxTriageTriggerSource,
  type InboxTriageWorkflowRuntimeState,
  type InboxTriageWorkflowServiceRuntime,
  type InboxUrgentEscalationOutcome,
  type InboxUrgentEscalationSummary,
} from '../engine/inbox-triage-workflow-types.js';
import { IntersectCommittedRuleAutomationsWithLiveRules } from '../engine/inbox-triage-workflow-helpers.js';
import {
  GetActiveInboxTriageWorkflowScope,
  MatchActiveInboxTriageWorkflowScope,
  type InboxTriageWorkflowScopeFrame,
} from '../entities/inbox-server-scope.js';

/** Canonical `@RegisterClass(BaseAction, ...)` driver names for the 6 Inbox Triage Workflow steps. */
export const INBOX_TRIAGE_ACTION_NAMES = Object.freeze({
  LoadContext: 'Inbox: Load Triage Context',
  EvaluateRules: 'Inbox: Evaluate Deterministic Triage Rules',
  FastDecision: 'Inbox: Fast Decision Triage',
  AIClassify: 'Inbox: AI Classify Thread',
  ApplyOutcomes: 'Inbox: Apply Triage Outcomes',
  HandleUrgentEscalation: 'Inbox: Handle Urgent Escalation',
} as const);

/** Sentinel `WorkflowAgentID` used strictly by the unseeded in-process fallback when no agent metadata exists. */
export const UNSEEDED_INBOX_TRIAGE_SCOPE_ID = '__INBOX_TRIAGE_UNSEEDED_FALLBACK__';

const VIP_WORD_REGEX = /\bvip\b/i;

type DefaultInboxServiceFactory = () => InboxTriageWorkflowServiceRuntime;

let registeredDefaultServiceFactory: DefaultInboxServiceFactory | null = null;

/**
 * Registers the lazy default {@link InboxTriageWorkflowServiceRuntime} factory used when a
 * triage action is invoked directly outside an {@link InboxService}-initiated workflow scope.
 */
export function RegisterDefaultInboxTriageServiceFactory(factory: DefaultInboxServiceFactory): void {
  registeredDefaultServiceFactory = factory;
}

/** Resolved execution context passed to every `protected` step hook on the 6 triage actions. */
export interface InboxTriageStepExecutionContext {
  readonly Provider: IMetadataProvider;
  readonly ContextUser: UserInfo;
  readonly Service: InboxTriageWorkflowServiceRuntime;
  /** Non-null when invoked by an agent outside a matching server-minted workflow scope (or initiating unseeded fallback). */
  readonly EffectiveAgentID: string | null;
  /** `true` when executing inside a verified server-minted `InboxTriageWorkflowScopeFrame`. */
  readonly InsideAuthorizedWorkflowScope: boolean;
  /** Per-run server-only in-memory state when `InsideAuthorizedWorkflowScope === true`, else `null`. */
  readonly ScopeState: InboxTriageWorkflowRuntimeState | null;
  /** Cooperative cancellation signal propagated from `ActionEngineServer` (`MaxExecutionTimeMS` / caller abort). */
  readonly AbortSignal?: AbortSignal;
  /** Server-verified thread row loaded by `CheckThreadAgentBinding` on standalone calls outside workflow scope. */
  readonly VerifiedThread?: MJInboxThreadEntity | null;
}

/** Input passed to {@link InboxLoadTriageContextAction.LoadContext}. */
export interface InboxLoadTriageContextInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  ImportedSourceTags?: string[];
}

/** Input passed to {@link InboxEvaluateDeterministicRulesAction.EvaluateRules}. */
export interface InboxEvaluateRulesInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  TriageContext: InboxLoadedTriageContext;
}

/** Result returned by {@link InboxEvaluateDeterministicRulesAction.EvaluateRules}. */
export interface InboxEvaluateRulesOutput {
  RuleOutcome: InboxRuleEvaluationSnapshot;
  MatchedDeterministic: boolean;
  RequiresLLM: boolean;
}

/** Input passed to {@link InboxFastDecisionTriageAction.EvaluateDecision}. */
export interface InboxFastDecisionStepInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  TriageContext: InboxLoadedTriageContext;
  RuleOutcome?: InboxRuleEvaluationSnapshot | null;
}

/** Input passed to {@link InboxAIClassifyThreadAction.ClassifyThread}. */
export interface InboxAIClassifyThreadInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  TriageContext: InboxLoadedTriageContext;
  RuleOutcome?: InboxRuleEvaluationSnapshot | null;
  FastDecision?: InboxFastDecisionResult | null;
}

/** Input passed to {@link InboxApplyTriageOutcomesAction.ApplyOutcomes}. */
export interface InboxApplyOutcomesInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  ImportedSourceTags?: string[];
  TriageContext: InboxLoadedTriageContext;
  RuleOutcome?: InboxRuleEvaluationSnapshot | null;
  AIClassification?: InboxTriageResult | null;
}

/** Input passed to {@link InboxHandleUrgentEscalationAction.HandleUrgentEscalation}. */
export interface InboxHandleUrgentEscalationInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  Priority: MJInboxThreadEntity['TriagePriority'] | null;
  IsVIP: boolean;
  CategoryName: string | null;
  Summary: string | null;
  NeedsReply?: boolean;
  TriageContext?: InboxLoadedTriageContext | null;
  AppliedOutcome?: InboxAppliedTriageOutcome | null;
}

function extractTrustedAgentId(params: RunActionParams): string | null {
  if (!params.Context || typeof params.Context !== 'object') {
    return null;
  }
  const ctx = params.Context as Record<string, unknown>;
  return typeof ctx.AgentID === 'string' && ctx.AgentID.trim().length > 0 ? ctx.AgentID.trim() : null;
}

function parseTriggerSource(raw: unknown): InboxTriageTriggerSource {
  return raw === 'ManualReTriage' ? 'ManualReTriage' : 'Ingestion';
}

function resolveEffectiveTriggerSource(
  raw: unknown,
  ctx: InboxTriageStepExecutionContext,
): InboxTriageTriggerSource {
  // Outside an authorized workflow scope, a non-human agent caller cannot spoof
  // TriggerSource='ManualReTriage' to force EnableAITriage=true against org/user policy.
  if (!ctx.InsideAuthorizedWorkflowScope && ctx.EffectiveAgentID !== null) {
    return 'Ingestion';
  }
  return parseTriggerSource(raw);
}

function parseStringArrayValue(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      return [];
    }
  }
  return [];
}

function parseBooleanValue(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw.trim().toLowerCase() === 'true';
  return false;
}

function parsePriorityValue(raw: unknown): MJInboxThreadEntity['TriagePriority'] | null {
  if (raw === 'Urgent' || raw === 'High' || raw === 'Normal' || raw === 'Low') {
    return raw;
  }
  return null;
}

function matchesVipIndicator(
  categoryName: string | null | undefined,
  tags: ReadonlyArray<string>,
): boolean {
  if (categoryName && VIP_WORD_REGEX.test(categoryName)) {
    return true;
  }
  return tags.some((tag) => VIP_WORD_REGEX.test(tag));
}

async function resolveActualTriageCostUsd(
  provider: IMetadataProvider,
  user: UserInfo,
  result: { PromptRunID?: string | null; TotalCost?: number | null; Cost?: number | null } | null | undefined,
  fallbackEstimateUsd: number,
): Promise<number> {
  const inlineCost = typeof result?.TotalCost === 'number' ? result.TotalCost : typeof result?.Cost === 'number' ? result.Cost : null;
  if (inlineCost !== null && Number.isFinite(inlineCost) && inlineCost >= 0) return inlineCost;
  const runId = result?.PromptRunID?.trim();
  if (runId) {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<{ TotalCost?: number | null }>({
        EntityName: 'MJ: AI Prompt Runs',
        Fields: ['TotalCost'],
        ExtraFilter: `ID = '${EscapeSQLString(runId)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      }, user);
      const dbCost = res.Success ? res.Results?.[0]?.TotalCost : null;
      if (typeof dbCost === 'number' && Number.isFinite(dbCost) && dbCost >= 0) return dbCost;
    } catch { /* fall back to conservative estimate */ }
  }
  return fallbackEstimateUsd;
}

const ESTIMATED_TIER2_TRIAGE_COST_USD = 0.002; // Conservative per-message reservation for fast Tier-2 decision model spend tracking
const ESTIMATED_TIER3_TRIAGE_COST_USD = 0.01; // Conservative per-message reservation for deep Tier-3 triage model spend tracking
const MAX_FAST_DECISION_LOG_ERROR_CHARS = 240; // bounds sanitized Tier 2 failure diagnostics in server warning logs

function sanitizeFastDecisionLogError(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_FAST_DECISION_LOG_ERROR_CHARS);
}

/**
 * Authoritative ingestion AI-skip policy shared across Step 2 (EvaluateRules), Step 3 (FastDecision),
 * and Step 4 (AIClassify) (Astra R3-H10):
 * - Explicit `SkipAITriage: true` on a matched deterministic rule ALWAYS suppresses AI triage on
 *   Ingestion, taking precedence over any `SmartOverrideInstructions` or `SmartOverridePromptID`.
 * - Disabled governance policy (`EnableAITriage: false`) ALWAYS suppresses AI triage on Ingestion.
 * - Authorized `ManualReTriage` always permits AI classification on demand.
 */
export function ResolveAuthoritativeTriageSkipPolicy(
  triggerSource: InboxTriageTriggerSource,
  triageContext: InboxLoadedTriageContext,
  ruleOutcome: InboxRuleEvaluationSnapshot | null | undefined,
): {
  readonly SkipAI: boolean;
  readonly SkipForRule: boolean;
  readonly SkipForPolicy: boolean;
  readonly SkipForCommittedCore: boolean;
  readonly SkipForNoCache: boolean;
} {
  // Non-overridable Agent Inbox safety denial (quarantine/held, pause, spend cap, malformed config):
  // enforced even on ManualReTriage so zero paid AI calls occur after a safety denial.
  if (triageContext.AgentSafetyDenialReason) {
    return {
      SkipAI: true,
      SkipForRule: false,
      SkipForPolicy: true,
      SkipForCommittedCore: false,
      SkipForNoCache: false,
    };
  }
  const skipForNoCache = triageContext.CachePolicy !== 'EncryptedBodyCache';
  if (triggerSource === 'ManualReTriage') {
    return {
      SkipAI: skipForNoCache,
      SkipForRule: false,
      SkipForPolicy: false,
      SkipForCommittedCore: false,
      SkipForNoCache: skipForNoCache,
    };
  }
  // Astra R12-M13 / R13-M12: Retries after `triageCoreAppliedAt` already committed MUST skip paid AI tiers
  // independently of whether `triageCommittedState` is present (preserving legacy marker-only retries)
  // and resume only remaining automations/escalation without overwriting original classification.
  const skipForCommittedCore = Boolean(triageContext.CoreAlreadyApplied || triageContext.CommittedTriageState);
  const matchedDeterministic = (ruleOutcome?.MatchedRuleIDs.length ?? 0) > 0;
  const skipForRule = matchedDeterministic && ruleOutcome?.SkipAITriage === true;
  const skipForPolicy = !triageContext.ResolvedPolicy.EffectivePolicy.EnableAITriage;
  return {
    SkipAI: skipForNoCache || skipForCommittedCore || skipForRule || skipForPolicy,
    SkipForRule: skipForRule,
    SkipForPolicy: skipForPolicy,
    SkipForCommittedCore: skipForCommittedCore,
    SkipForNoCache: skipForNoCache,
  };
}

function resolveEffectiveRoutingContextForTier2(
  triageContext: InboxLoadedTriageContext,
  ruleOutcome: InboxRuleEvaluationSnapshot | null | undefined,
): {
  readonly RulePriority: MJInboxThreadEntity['TriagePriority'] | null;
  readonly RuleCategoryName: string | null;
  readonly RuleTags: string[];
  readonly EffectiveIsVIP: boolean;
  readonly HasPersonalSteering: boolean;
  readonly HasRuleSmartOverride: boolean;
  readonly HasUserSmartOverride: boolean;
  readonly HasCustomTriagePrompt: boolean;
  readonly HasExistingThreadSummary: boolean;
} {
  const combinedTags = [...triageContext.ImportedSourceTags, ...(ruleOutcome?.TagsToAdd ?? [])];
  const ruleCategoryName = ruleOutcome?.CategoryName ?? null;
  const effectiveIsVip =
    triageContext.IsVIP || matchesVipIndicator(ruleCategoryName, combinedTags);
  const hasPersonalSteering =
    !triageContext.IsOrgShared && Boolean(triageContext.UserTriageSteering?.trim());
  const allowSmartOverride = triageContext.ResolvedPolicy.EffectivePolicy.AllowSmartModelOverride;
  const smartOverrideOptions = allowSmartOverride
    ? BuildTriageSmartOverrideOptions(ruleOutcome, triageContext.UserSettings)
    : null;
  const hasRuleSmartOverride =
    allowSmartOverride &&
    Boolean(ruleOutcome?.SmartOverridePromptID || ruleOutcome?.SmartOverrideInstructions);
  const hasUserSmartOverride =
    allowSmartOverride &&
    !triageContext.IsOrgShared &&
    !hasRuleSmartOverride &&
    Boolean(smartOverrideOptions && triageContext.UserSettings?.Triage.EnableSmartModelOverride);
  const hasCustomTriagePrompt = IsCustomTriagePromptID(
    triageContext.ResolvedPolicy.EffectivePolicy.DefaultTriagePromptID,
  );
  const hasExistingThreadSummary = Boolean(triageContext.ExistingTriageSummary?.trim());
  return {
    RulePriority: ruleOutcome?.Priority ?? null,
    RuleCategoryName: ruleCategoryName,
    RuleTags: combinedTags,
    EffectiveIsVIP: effectiveIsVip,
    HasPersonalSteering: hasPersonalSteering,
    HasRuleSmartOverride: hasRuleSmartOverride,
    HasUserSmartOverride: hasUserSmartOverride,
    HasCustomTriagePrompt: hasCustomTriagePrompt,
    HasExistingThreadSummary: hasExistingThreadSummary,
  };
}

export const ResolveEffectiveRoutingContextForTier2 = resolveEffectiveRoutingContextForTier2;

function isPrimaryTriageUnusableForIngestion(primary: InboxTriageResult | null): boolean {
  if (!primary) return true;
  if (primary.ErrorMessage) return true;
  if (primary.Skipped) {
    // Preserve intentional PolicyDisabled skips, but recover from PromptUnavailable / non-policy skips (Astra R3-H12 / Opus R3-M11).
    return primary.SkipCode !== 'PolicyDisabled';
  }
  return (
    !primary.CategoryID &&
    !primary.Priority &&
    !primary.Summary &&
    typeof primary.NeedsReply !== 'boolean'
  );
}

function stripDispositionFromTriageResult(result: InboxTriageResult): InboxTriageResult {
  const { Disposition: _dropped, ...rest } = result;
  return rest;
}

/**
 * Shared Tier 2/Tier 3 persistence selection rule used identically by BOTH production Step 5
 * (`InboxApplyTriageOutcomesAction`) and dry-run `InboxService.SimulateTriagePlan` (Astra R5-M6).
 *
 * On `Ingestion`, if Tier 3 General LLM failed, timed out, returned empty/unusable output, or
 * skipped for a non-policy reason after Tier 2 Fast Decision succeeded, falls back to the
 * succeeded `fastBaseline` WITH `Disposition` stripped (preserving category/priority/needsReply
 * without ever auto-archiving on fallback).
 */
export function SelectEffectiveTriageResultForPersistence(params: {
  Primary: InboxTriageResult | null;
  FastDecisionBaseline: InboxTriageResult | null;
  TriggerSource: InboxTriageTriggerSource;
}): InboxTriageResult | null {
  const primary = params.Primary;
  const decisionFallback = params.FastDecisionBaseline;
  const primaryWasDirectTier2 = primary !== null && primary === decisionFallback;
  if (
    params.TriggerSource === 'Ingestion' &&
    decisionFallback &&
    !primaryWasDirectTier2 &&
    isPrimaryTriageUnusableForIngestion(primary)
  ) {
    return stripDispositionFromTriageResult(decisionFallback);
  }
  // Opus R8-L1 / Astra R8-M9: If Tier 3 returned a valid partial reply (e.g. summary-only or unrecognized
  // priority string) without a valid priority after Tier 2 succeeded, inherit Tier 2's priority so an
  // Urgent decision is never silently dropped or downgraded.
  if (
    decisionFallback &&
    !primaryWasDirectTier2 &&
    primary &&
    !primary.Skipped &&
    !primary.ErrorMessage &&
    !primary.Priority &&
    decisionFallback.Priority
  ) {
    return { ...primary, Priority: decisionFallback.Priority };
  }
  return primary;
}

/**
 * Shared Tier 2 Fast Decision input builder used identically by BOTH production Step 3
 * (`InboxFastDecisionTriageAction`) and dry-run `InboxService.SimulateTriagePlan` (Astra R5-M6).
 */
export function BuildTier2FastDecisionInput(params: {
  TriageContext: InboxLoadedTriageContext;
  RuleOutcome: InboxRuleEvaluationSnapshot;
  TriggerSource: InboxTriageTriggerSource;
  ShadowMode: boolean;
  ConfidenceThreshold?: number;
  CancellationToken?: AbortSignal;
}): InboxFastDecisionInput {
  const routingCtx = resolveEffectiveRoutingContextForTier2(params.TriageContext, params.RuleOutcome);
  return {
    ChannelKind: params.TriageContext.ChannelKind,
    IsExternalAudience: params.TriageContext.IsExternalAudience,
    SenderName: params.TriageContext.SenderName,
    SenderAddress: params.TriageContext.SenderAddress,
    Subject: params.TriageContext.Subject,
    BodyText: params.TriageContext.BodyText,
    OrgOnly: params.TriageContext.IsOrgShared,
    IsVIP: routingCtx.EffectiveIsVIP,
    RulePriority: routingCtx.RulePriority,
    RuleCategoryName: routingCtx.RuleCategoryName,
    RuleTags: routingCtx.RuleTags,
    UserTriagePreferences: params.TriageContext.UserTriageSteering,
    HasRuleSmartOverride: routingCtx.HasRuleSmartOverride,
    HasUserSmartOverride: routingCtx.HasUserSmartOverride,
    HasCustomTriagePrompt: routingCtx.HasCustomTriagePrompt,
    HasExistingThreadSummary: routingCtx.HasExistingThreadSummary,
    ShadowMode: params.ShadowMode,
    IsManualReTriage: params.TriggerSource === 'ManualReTriage',
    ResolvedEntityContext: params.TriageContext.ResolvedEntityContext,
    ...(params.ConfidenceThreshold !== undefined ? { ConfidenceThreshold: params.ConfidenceThreshold } : {}),
    ...(params.CancellationToken ? { CancellationToken: params.CancellationToken } : {}),
  };
}

/**
 * Shared Tier 2 escalation evaluator used identically by BOTH production Step 3
 * (`InboxFastDecisionTriageAction.EvaluateEscalation`) and dry-run `InboxService.SimulateTriagePlan`
 * so locked-priority / locked-category suppression never drifts between live triage and simulation
 * (Opus R6-L1).
 */
export function EvaluateTier2FastDecisionEscalationForContext(params: {
  readonly TriageContext: InboxLoadedTriageContext;
  readonly RuleOutcome: InboxRuleEvaluationSnapshot | null;
  readonly Decision: InboxFastDecisionResult;
  readonly TriggerSource: InboxTriageTriggerSource;
  readonly FastDecisionMode: InboxFastDecisionMode;
  readonly ConfidenceThreshold?: number | null;
}): { readonly NeedsDeepLLM: boolean; readonly EscalationReasons: InboxDecisionEscalationReason[] } {
  const routingCtx = resolveEffectiveRoutingContextForTier2(params.TriageContext, params.RuleOutcome);
  const effectivePriority =
    params.RuleOutcome?.PriorityLocked && params.RuleOutcome.Priority
      ? params.RuleOutcome.Priority
      : (params.Decision.Priority ?? params.RuleOutcome?.Priority ?? null);
  const effectiveCategoryName =
    params.RuleOutcome?.CategoryLocked && params.RuleOutcome.CategoryName
      ? params.RuleOutcome.CategoryName
      : (params.Decision.CategoryName ?? params.RuleOutcome?.CategoryName ?? null);
  const exceededLimit = params.Decision.EscalationReasons.includes('TooManyCategories');
  return EvaluateInboxFastDecisionEscalation({
    Succeeded: params.Decision.Succeeded,
    Priority: effectivePriority,
    RulePriority: routingCtx.RulePriority,
    CategoryName: effectiveCategoryName,
    RuleCategoryName: routingCtx.RuleCategoryName,
    RuleTags: routingCtx.RuleTags,
    Disposition: params.Decision.Disposition ?? null,
    Confidence: params.Decision.Confidence,
    IsComplexOrAmbiguous: Boolean(params.Decision.IsComplexOrAmbiguous),
    ExceededCategoryLimit: exceededLimit,
    IsVIP: routingCtx.EffectiveIsVIP,
    HasPersonalSteering: routingCtx.HasPersonalSteering,
    HasRuleSmartOverride: routingCtx.HasRuleSmartOverride,
    HasUserSmartOverride: routingCtx.HasUserSmartOverride,
    HasCustomTriagePrompt: routingCtx.HasCustomTriagePrompt,
    HasExistingThreadSummary: routingCtx.HasExistingThreadSummary,
    ShadowMode: params.FastDecisionMode === 'Shadow',
    IsManualReTriage: params.TriggerSource === 'ManualReTriage',
    ConfidenceThreshold: params.ConfidenceThreshold ?? null,
  });
}

/**
 * Per-(database, threadId) mutex serializing Step 6 Urgent/VIP escalation checks across distinct
 * per-request providers sharing the same DB connection (Opus R6-M3 / Astra R6-M12).
 */
const urgentEscalationProviderIds = new WeakMap<IMetadataProvider, number>();
let nextUrgentEscalationProviderId = 1;
const urgentEscalationThreadLocks = new Map<string, Promise<unknown>>();

function resolveEscalationProviderLockKey(provider: IMetadataProvider): string {
  const conn = (provider as { InstanceConnectionString?: string | null }).InstanceConnectionString?.trim();
  if (conn && conn.length > 0) {
    return `conn:${conn}`;
  }
  let id = urgentEscalationProviderIds.get(provider);
  if (!id) {
    id = nextUrgentEscalationProviderId++;
    urgentEscalationProviderIds.set(provider, id);
  }
  return `prov:${id}`;
}

async function withUrgentEscalationThreadLock<T>(
  provider: IMetadataProvider,
  threadId: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = `${resolveEscalationProviderLockKey(provider)}::${threadId.trim().toLowerCase()}`;
  const prev = urgentEscalationThreadLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => work());
  urgentEscalationThreadLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (urgentEscalationThreadLocks.get(key) === next) {
      urgentEscalationThreadLocks.delete(key);
    }
  }
}

function evaluateRulesFromContext(context: InboxLoadedTriageContext): InboxRuleEvaluationSnapshot {
  const rawOutcome = EvaluateDeterministicRules(context.ActiveRules, {
    SenderAddress: context.SenderAddress,
    RecipientAddresses: context.RecipientAddresses,
    Subject: context.Subject,
    ChannelKind: context.ChannelKind,
    IsExternalAudience: context.IsExternalAudience,
    Direction: context.Direction,
    HasAttachments: context.HasAttachments,
    AccountID: context.AccountID,
    UserRoleNames: context.UserRoleNames,
  });
  return ToRuleEvaluationSnapshot(rawOutcome);
}

function buildContextSummary(context: InboxLoadedTriageContext): InboxTriageContextSummary {
  return {
    ThreadID: context.ThreadID,
    AccountID: context.AccountID,
    MessageID: context.MessageID,
    ChannelKind: context.ChannelKind,
    IsOrgShared: context.IsOrgShared,
    IsVIP: context.IsVIP,
    ActiveRuleCount: context.ActiveRules.length,
    AITriageEnabled: context.ResolvedPolicy.EffectivePolicy.EnableAITriage,
  };
}

function buildEscalationSummary(outcome: InboxUrgentEscalationOutcome): InboxUrgentEscalationSummary {
  return {
    Escalated: outcome.Escalated,
    HandledBy: outcome.HandledBy,
    ThreadID: outcome.ThreadID,
    MessageID: outcome.MessageID,
    Priority: outcome.Priority,
    IsVIP: outcome.IsVIP,
    ...(outcome.Metadata ? { Metadata: { ...outcome.Metadata } } : {}),
  };
}

/**
 * Shared abstract base class for all 6 Inbox Triage Workflow step actions.
 * Centralizes parameter access, `#8324` Agent Inbox Binding enforcement, server-side
 * scope-state hydration, and structured `AGENT_NOT_BOUND` responses.
 */
export abstract class InboxTriageWorkflowBaseAction extends BaseAction {
  protected GetParamValue<T>(params: RunActionParams, name: string): T | undefined {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    return found?.Value as T | undefined;
  }

  protected SetOutputParam(params: RunActionParams, name: string, value: unknown): void {
    const existing = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.Value = value;
      if (existing.Type === 'Input') {
        existing.Type = 'Both';
      }
    } else {
      params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
  }

  protected Fail(code: string, message: string): ActionResultSimple {
    return { Success: false, ResultCode: code, Message: message };
  }

  protected FailAgentNotBound(
    params: RunActionParams,
    denial: InboxAgentBindingDenial,
  ): ActionResultSimple {
    const bindingPayload = {
      ErrorCode: denial.ErrorCode,
      AgentID: denial.AgentID,
      Message: denial.ErrorMessage,
      AccountTypeCode: denial.PrimaryAccountTypeCode,
      ConnectedAccountID: denial.PrimaryConnectedAccountID,
      RequiredScopes: denial.RequiredScopes,
      UnboundAccounts: denial.UnboundAccounts,
    };
    this.SetOutputParam(params, 'BindingRequestJSON', bindingPayload);
    return this.Fail('AGENT_NOT_BOUND', denial.ErrorMessage);
  }

  /**
   * Resolves the executing principal, provider, and `InboxService` runtime while enforcing
   * `#8324` Agent Inbox Binding. Inside a verified server-minted workflow scope for the exact
   * `(WorkflowAgentID, UserID, ThreadID)`, reuses the initiating service, provider, and in-memory
   * `ScopeState`; outside a matching scope, verifies `CheckThreadAgentBinding` before any work.
   */
  protected async ResolveStepContext(
    params: RunActionParams,
    threadId: string,
    options?: { VerifyThreadBindingWhenOutsideScope?: boolean },
  ): Promise<
    | { Ok: true; Context: InboxTriageStepExecutionContext }
    | { Ok: false; Result: ActionResultSimple }
  > {
    if (!params.ContextUser) {
      return { Ok: false, Result: this.Fail('MISSING_USER', 'ContextUser is required.') };
    }
    const cleanThreadId = threadId.trim();
    if (!cleanThreadId) {
      return { Ok: false, Result: this.Fail('MISSING_PARAM', 'ThreadID is required.') };
    }

    const trustedAgentId = extractTrustedAgentId(params);
    const ambientAgentId = AgentExecutionContext.Instance.ActiveAgentID;
    const agentsDisagree =
      Boolean(trustedAgentId) && Boolean(ambientAgentId) && !UUIDsEqual(trustedAgentId, ambientAgentId);
    const activeAgentId = ambientAgentId ?? trustedAgentId;

    // Opus R6-C2 + Astra R5-H4: Treat ONLY params.Provider as an explicit caller-specified provider!
    // In MJAPI, ContextUser.OwningProvider is always the global provider (sessionUserClone.ts),
    // while AgentActionExecutionHelper forwards the per-request provider in params.Provider and
    // ambientScope holds that same per-request provider. Falling back to ambientScope.Provider
    // before ContextUser.OwningProvider guarantees MJAPI per-request triage runs work cleanly while
    // any explicit mismatched params.Provider is STILL rejected fail-closed!
    const explicitProvider = params.Provider ?? null;
    const ambientScope = GetActiveInboxTriageWorkflowScope();
    const providerForScopeMatch = explicitProvider ?? ambientScope?.Provider ?? params.ContextUser.OwningProvider ?? null;

    const matchedWorkflowScope = agentsDisagree
      ? null
      : activeAgentId
        ? (MatchActiveInboxTriageWorkflowScope({
            AgentID: activeAgentId,
            UserID: params.ContextUser.ID,
            ThreadID: cleanThreadId,
            Provider: providerForScopeMatch,
          }) ?? this.matchUnseededFallbackScope(params.ContextUser.ID, cleanThreadId, activeAgentId, providerForScopeMatch))
        : this.matchUnseededFallbackScope(params.ContextUser.ID, cleanThreadId, null, providerForScopeMatch);

    if (matchedWorkflowScope) {
      const isUnseededWithAgent =
        matchedWorkflowScope.WorkflowAgentID === UNSEEDED_INBOX_TRIAGE_SCOPE_ID && activeAgentId !== null;
      return {
        Ok: true,
        Context: {
          Provider: matchedWorkflowScope.Provider,
          ContextUser: params.ContextUser,
          Service: matchedWorkflowScope.Service,
          EffectiveAgentID: isUnseededWithAgent ? activeAgentId : null,
          InsideAuthorizedWorkflowScope: true,
          ScopeState: matchedWorkflowScope.State,
          AbortSignal: params.AbortSignal,
          VerifiedThread: null,
        },
      };
    }

    // Astra R3-M16: Never fall back to global Metadata.Provider; require params.Provider or ContextUser.OwningProvider.
    const provider = params.Provider ?? params.ContextUser.OwningProvider;
    if (!provider) {
      return {
        Ok: false,
        Result: this.Fail(
          'CONFIG_ERROR',
          'No metadata provider available for standalone triage action execution (params.Provider or ContextUser.OwningProvider required).',
        ),
      };
    }
    let service: InboxTriageWorkflowServiceRuntime | null = null;
    try {
      service = this.resolveDefaultService();
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        Ok: false,
        Result: this.Fail(
          'SERVICE_UNAVAILABLE',
          `InboxService runtime failed to initialize for standalone triage action execution: ${detail}`,
        ),
      };
    }
    if (!service) {
      return {
        Ok: false,
        Result: this.Fail(
          'SERVICE_UNAVAILABLE',
          'InboxService runtime is not registered for standalone triage action execution.',
        ),
      };
    }

    let verifiedThread: MJInboxThreadEntity | null = null;
    if (options?.VerifyThreadBindingWhenOutsideScope !== false) {
      const check = await service.CheckThreadAgentBinding(
        provider,
        params.ContextUser,
        cleanThreadId,
        activeAgentId,
      );
      if (check.Status === 'not_bound') {
        return { Ok: false, Result: this.FailAgentNotBound(params, check.Denial) };
      }
      if (check.Status === 'not_found') {
        return { Ok: false, Result: this.Fail('NOT_FOUND', 'Thread not found or access denied.') };
      }
      verifiedThread = check.Thread;
    }

    return {
      Ok: true,
      Context: {
        Provider: provider,
        ContextUser: params.ContextUser,
        Service: service,
        EffectiveAgentID: activeAgentId,
        InsideAuthorizedWorkflowScope: false,
        ScopeState: null,
        AbortSignal: params.AbortSignal,
        VerifiedThread: verifiedThread,
      },
    };
  }

  private matchUnseededFallbackScope(
    userId: string,
    threadId: string,
    activeAgentId: string | null,
    provider: IMetadataProvider | null,
  ): InboxTriageWorkflowScopeFrame | null {
    const scope = GetActiveInboxTriageWorkflowScope();
    if (!scope || scope.WorkflowAgentID !== UNSEEDED_INBOX_TRIAGE_SCOPE_ID) {
      return null;
    }
    if (!provider || scope.Provider !== provider) {
      return null;
    }
    if (!UUIDsEqual(scope.UserID, userId) || !UUIDsEqual(scope.ThreadID, threadId)) {
      return null;
    }
    if (activeAgentId !== null) {
      const initiatingAgentId = scope.InitiatingAgentFrame?.AgentID ?? null;
      if (!initiatingAgentId || !UUIDsEqual(initiatingAgentId, activeAgentId)) {
        return null;
      }
    }
    return scope;
  }

  /**
   * Resolves the {@link InboxLoadedTriageContext} for downstream steps (Steps 2–5).
   * Inside a verified server-minted workflow scope, reuses the Step 1 context held strictly in
   * `ScopeState` (never read from serialized action params); outside a workflow scope, always
   * reloads fresh under `ContextUser` so external callers cannot spoof policy, rules, or content.
   */
  protected async ResolveOrLoadTriageContext(
    params: RunActionParams,
    ctx: InboxTriageStepExecutionContext,
    threadId: string,
    messageId: string | null,
    triggerSource: InboxTriageTriggerSource,
    importedSourceTags?: ReadonlyArray<string>,
  ): Promise<
    | { Ok: true; TriageContext: InboxLoadedTriageContext }
    | { Ok: false; Result: ActionResultSimple }
  > {
    if (ctx.InsideAuthorizedWorkflowScope && ctx.ScopeState?.LoadedContext) {
      const cached = ctx.ScopeState.LoadedContext;
      if (UUIDsEqual(cached.ThreadID, threadId)) {
        return { Ok: true, TriageContext: cached };
      }
    }

    const loaded = await ctx.Service.LoadTriageThreadContext(ctx.Provider, ctx.ContextUser, {
      ThreadID: threadId,
      MessageID: messageId,
      TriggerSource: triggerSource,
      ImportedSourceTags: importedSourceTags,
      TrustedAgentID: ctx.EffectiveAgentID,
    });
    if (loaded.Status === 'not_bound') {
      return { Ok: false, Result: this.FailAgentNotBound(params, loaded.Denial) };
    }
    if (loaded.Status === 'not_found') {
      return { Ok: false, Result: this.Fail('NOT_FOUND', 'Thread not found or access denied.') };
    }
    if (loaded.Status === 'error') {
      if (ctx.ScopeState) {
        ctx.ScopeState.Step1ErrorCode = loaded.ErrorCode;
      }
      return { Ok: false, Result: this.Fail(loaded.ErrorCode, loaded.ErrorMessage) };
    }
    if (ctx.InsideAuthorizedWorkflowScope && ctx.ScopeState) {
      ctx.ScopeState.LoadedContext = loaded.Context;
    }
    return { Ok: true, TriageContext: loaded.Context };
  }

  /**
   * Resolves the server-trusted {@link InboxRuleEvaluationSnapshot} for downstream steps (Steps 3–5).
   * Inside an authorized workflow scope, reuses Step 2's in-memory snapshot from `ScopeState`;
   * outside a workflow scope, ALWAYS re-evaluates deterministic rules server-side from the
   * reloaded `triageContext` — never trusting caller-supplied rule triggers or prompt overrides.
   */
  protected ResolveTrustedRuleOutcome(
    ctx: InboxTriageStepExecutionContext,
    triageContext: InboxLoadedTriageContext,
  ): InboxRuleEvaluationSnapshot {
    if (ctx.InsideAuthorizedWorkflowScope && ctx.ScopeState?.EvaluatedRuleOutcome) {
      return ctx.ScopeState.EvaluatedRuleOutcome;
    }
    return evaluateRulesFromContext(triageContext);
  }

  private resolveDefaultService(): InboxTriageWorkflowServiceRuntime | null {
    return registeredDefaultServiceFactory ? registeredDefaultServiceFactory() : null;
  }
}

/**
 * Step 1 of `'Inbox: Message Triage Workflow'`: loads thread, messages, sender/audience info,
 * active deterministic rules, resolved 3-tier governance policy, user `Inbox/UserSettings`
 * steering, resolved T0 entity labels, and account capabilities under `ContextUser`.
 * Stores the full sensitive context strictly in-memory on `ScopeState` and emits only lean
 * IDs and routing flags to the Flow payload.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.LoadContext)
export class InboxLoadTriageContextAction extends InboxTriageWorkflowBaseAction {
  public static readonly AuthorizesCaller = true;
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const threadId = (this.GetParamValue<string>(params, 'ThreadID') ?? '').trim();
    if (!threadId) {
      return this.Fail('MISSING_PARAM', 'ThreadID is required.');
    }

    const resolved = await this.ResolveStepContext(params, threadId, {
      VerifyThreadBindingWhenOutsideScope: false,
    });
    if (resolved.Ok === false) {
      return resolved.Result;
    }

    const scopeImportedTags = resolved.Context.ScopeState?.ImportedSourceTags;
    const importedSourceTags =
      scopeImportedTags && scopeImportedTags.length > 0
        ? [...scopeImportedTags]
        : parseStringArrayValue(this.GetParamValue<unknown>(params, 'ImportedSourceTags'));

    const input: InboxLoadTriageContextInput = {
      ThreadID: threadId,
      MessageID: this.GetParamValue<string>(params, 'MessageID') ?? null,
      TriggerSource: resolveEffectiveTriggerSource(
        this.GetParamValue<string>(params, 'TriggerSource'),
        resolved.Context,
      ),
      ImportedSourceTags: importedSourceTags,
    };

    const loadOutcome = await this.LoadContext(resolved.Context, input);
    if (loadOutcome.Status === 'not_bound') {
      return this.FailAgentNotBound(params, loadOutcome.Denial);
    }
    if (loadOutcome.Status === 'not_found') {
      return this.Fail('NOT_FOUND', 'Thread not found or access denied.');
    }
    if (loadOutcome.Status === 'error') {
      if (resolved.Context.ScopeState) {
        resolved.Context.ScopeState.Step1ErrorCode = loadOutcome.ErrorCode;
      }
      return this.Fail(loadOutcome.ErrorCode, loadOutcome.ErrorMessage);
    }

    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.LoadedContext = loadOutcome.Context;
    }

    this.SetOutputParam(params, 'ContextLoaded', true);
    this.SetOutputParam(params, 'ContextSummary', buildContextSummary(loadOutcome.Context));
    this.SetOutputParam(params, 'ThreadID', loadOutcome.Context.ThreadID);
    this.SetOutputParam(params, 'MessageID', loadOutcome.Context.MessageID);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Loaded triage context for thread '${loadOutcome.Context.ThreadID}'.`,
    };
  }

  /**
   * Overridable extension point: loads the principal-scoped {@link InboxLoadedTriageContext}
   * for `input.ThreadID`. Downstream subclasses can enrich `ResolvedEntityContext`, adjust
   * `UserTriageSteering`, or mark custom VIP criteria via {@link DetermineIsVIP}.
   */
  protected async LoadContext(
    ctx: InboxTriageStepExecutionContext,
    input: InboxLoadTriageContextInput,
  ): Promise<
    | { Status: 'not_found' }
    | { Status: 'not_bound'; Denial: InboxAgentBindingDenial }
    | { Status: 'error'; ErrorCode: 'RULE_LOAD_FAILED'; ErrorMessage: string }
    | { Status: 'ok'; Context: InboxLoadedTriageContext }
  > {
    const res = await ctx.Service.LoadTriageThreadContext(ctx.Provider, ctx.ContextUser, {
      ThreadID: input.ThreadID,
      MessageID: input.MessageID ?? null,
      TriggerSource: input.TriggerSource,
      ImportedSourceTags: input.ImportedSourceTags,
      TrustedAgentID: ctx.EffectiveAgentID,
    });
    if (res.Status !== 'ok') {
      return res;
    }
    const isVip = res.Context.IsVIP || this.DetermineIsVIP(res.Context);
    return {
      Status: 'ok',
      Context: {
        ...res.Context,
        IsVIP: isVip,
      },
    };
  }

  /**
   * Overridable VIP detector evaluated during context load (for example, matching sender
   * against org board/sponsor records in a downstream subclass).
   */
  protected DetermineIsVIP(context: InboxLoadedTriageContext): boolean {
    return matchesVipIndicator(null, context.ImportedSourceTags);
  }
}

/**
 * Step 2 of `'Inbox: Message Triage Workflow'` (Tier 1 — Explicit Hard Policies): runs the
 * compiled deterministic rule engine in governance order (`Org Lock -> Org Default -> User`)
 * and decides whether downstream AI tiers (Step 3 Fast Decision & Step 4 Smart General LLM)
 * should run or be short-circuited by an explicit hard rule (`SkipAITriage: true`) or disabled
 * ingestion governance (`EnableAITriage: false`).
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.EvaluateRules)
export class InboxEvaluateDeterministicRulesAction extends InboxTriageWorkflowBaseAction {
  public static readonly AuthorizesCaller = true;
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const threadId = (this.GetParamValue<string>(params, 'ThreadID') ?? '').trim();
    if (!threadId) {
      return this.Fail('MISSING_PARAM', 'ThreadID is required.');
    }

    const resolved = await this.ResolveStepContext(params, threadId);
    if (resolved.Ok === false) {
      return resolved.Result;
    }

    const triggerSource = resolveEffectiveTriggerSource(
      this.GetParamValue<string>(params, 'TriggerSource'),
      resolved.Context,
    );
    const messageId = this.GetParamValue<string>(params, 'MessageID') ?? null;
    const contextRes = await this.ResolveOrLoadTriageContext(
      params,
      resolved.Context,
      threadId,
      messageId,
      triggerSource,
    );
    if (contextRes.Ok === false) {
      return contextRes.Result;
    }
    const triageContext = contextRes.TriageContext;

    const evaluation = await this.EvaluateRules(resolved.Context, {
      ThreadID: threadId,
      MessageID: messageId ?? triageContext.MessageID,
      TriggerSource: triggerSource,
      TriageContext: triageContext,
    });

    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.EvaluatedRuleOutcome = evaluation.RuleOutcome;
    }

    this.SetOutputParam(params, 'RulesEvaluated', true);
    this.SetOutputParam(params, 'MatchedDeterministic', evaluation.MatchedDeterministic);
    this.SetOutputParam(params, 'RequiresLLM', evaluation.RequiresLLM);
    this.SetOutputParam(params, 'MatchedRuleIDs', [...evaluation.RuleOutcome.MatchedRuleIDs]);
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Evaluated ${triageContext.ActiveRules.length} rule(s); matched ${evaluation.RuleOutcome.MatchedRuleIDs.length}; RequiresLLM=${evaluation.RequiresLLM}.`,
    };
  }

  /**
   * Overridable extension point: evaluates deterministic rules and applies the authoritative
   * ingestion skip policy (`SkipAITriage: true` takes precedence over smart overrides;
   * `EnableAITriage: false` skips ingestion AI; `ManualReTriage` always permits AI).
   */
  protected async EvaluateRules(
    _ctx: InboxTriageStepExecutionContext,
    input: InboxEvaluateRulesInput,
  ): Promise<InboxEvaluateRulesOutput> {
    // Astra R12-M13 / R13-H12: On an Ingestion retry whose core mutation already committed, preserve
    // the committed classification & historical rule provenance while intersecting executable automations
    // against live `ActiveRules` so withdrawn/disabled/edited rules never execute!
    const liveSnapshot = evaluateRulesFromContext(input.TriageContext);
    const committedRuleOutcome =
      input.TriggerSource === 'Ingestion' ? (input.TriageContext.CommittedTriageState?.RuleOutcome ?? null) : null;
    const snapshot = committedRuleOutcome
      ? ToRuleEvaluationSnapshot(
          IntersectCommittedRuleAutomationsWithLiveRules(
            FromRuleEvaluationSnapshot(committedRuleOutcome),
            FromRuleEvaluationSnapshot(liveSnapshot),
          ),
        )
      : liveSnapshot;
    const matchedDeterministic = snapshot.MatchedRuleIDs.length > 0;
    const skipPolicy = ResolveAuthoritativeTriageSkipPolicy(
      input.TriggerSource,
      input.TriageContext,
      snapshot,
    );

    return {
      RuleOutcome: snapshot,
      MatchedDeterministic: matchedDeterministic,
      RequiresLLM: !skipPolicy.SkipAI,
    };
  }
}

/**
 * Step 3 of `'Inbox: Message Triage Workflow'` (Tier 2 — Fast Smart Decision Model):
 * invokes MJ's native `AIDecisionRunner` (`Default Decision` prompt -> Gemini Decision 2 / Jev /
 * LLM Decision) to run fast, high-accuracy typed triage decisions (`priority`, `category`,
 * `needsReply`, `disposition`, `isComplexOrAmbiguous`) in one sub-second call, holding all email
 * text strictly inside server-only `ScopeState`.
 *
 * Implemented as an overrideable `BaseAction` (rather than a raw `StepType: 'Decision'` node) so:
 * 1. Email body/subject/sender NEVER enter persisted `MJ: AI Agent Runs` / `Run Steps` payloads (`#8324` / H1).
 * 2. Live org/user `MJ: Inbox Categories` are injected dynamically as typed `Choice` options.
 * 3. Orgs can subclass via `@RegisterClass(BaseAction, 'Inbox: Fast Decision Triage', 2)` to customize
 *    decision prompts or escalation thresholds without replacing the workflow.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.FastDecision)
export class InboxFastDecisionTriageAction extends InboxTriageWorkflowBaseAction {
  public static readonly AuthorizesCaller = true;
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const threadId = (this.GetParamValue<string>(params, 'ThreadID') ?? '').trim();
    if (!threadId) {
      return this.Fail('MISSING_PARAM', 'ThreadID is required.');
    }

    const resolved = await this.ResolveStepContext(params, threadId);
    if (resolved.Ok === false) {
      return resolved.Result;
    }

    const triggerSource = resolveEffectiveTriggerSource(
      this.GetParamValue<string>(params, 'TriggerSource'),
      resolved.Context,
    );
    const messageId = this.GetParamValue<string>(params, 'MessageID') ?? null;
    const contextRes = await this.ResolveOrLoadTriageContext(
      params,
      resolved.Context,
      threadId,
      messageId,
      triggerSource,
    );
    if (contextRes.Ok === false) {
      return contextRes.Result;
    }
    const triageContext = contextRes.TriageContext;
    const ruleOutcome = this.ResolveTrustedRuleOutcome(resolved.Context, triageContext);

    // Astra R3-H10: Re-enforce authoritative ingestion skip policy at the Tier 2 model boundary.
    const skipPolicy = ResolveAuthoritativeTriageSkipPolicy(triggerSource, triageContext, ruleOutcome);
    if (skipPolicy.SkipAI) {
      const skippedDecision: InboxFastDecisionResult = {
        Skipped: true,
        SkipReason: skipPolicy.SkipForNoCache
          ? 'AI triage is disabled for NoCache channels to prevent persisting derived content.'
          : skipPolicy.SkipForCommittedCore
            ? 'Core triage already committed on earlier attempt; skipping paid re-classification on retry.'
            : skipPolicy.SkipForRule
              ? 'Skipped by explicit hard policy rule (SkipAITriage = true).'
              : 'EnableAITriage is disabled by effective governance policy.',
        Succeeded: false,
        NeedsDeepLLM: false,
        EscalationReasons: [],
        Confidence: null,
      };
      if (
        resolved.Context.ScopeState &&
        !resolved.Context.AbortSignal?.aborted &&
        !resolved.Context.ScopeState.Step4Started &&
        !resolved.Context.ScopeState.Step5Started
      ) {
        resolved.Context.ScopeState.FastDecision = skippedDecision;
      }
      this.SetOutputParam(params, 'DecisionEvaluated', true);
      this.SetOutputParam(params, 'DecisionSucceeded', false);
      this.SetOutputParam(params, 'DecisionConfidence', null);
      this.SetOutputParam(params, 'NeedsDeepLLM', false);
      this.SetOutputParam(params, 'EscalationReasons', []);
      this.SetOutputParam(params, 'DecisionPromptRunID', null);
      return {
        Success: true,
        ResultCode: 'SKIPPED',
        Message: `Fast decision triage skipped for thread '${threadId}' by authoritative ingestion policy.`,
      };
    }

    const stepInput: InboxFastDecisionStepInput = {
      ThreadID: threadId,
      MessageID: messageId ?? triageContext.MessageID,
      TriggerSource: triggerSource,
      TriageContext: triageContext,
      RuleOutcome: ruleOutcome,
    };

    // Opus R3-L7: Skip Tier 2 on ManualReTriage and route straight to Tier 3 General LLM without billing Tier 2.
    if (triggerSource === 'ManualReTriage') {
      const manualBypass: InboxFastDecisionResult = {
        Skipped: false,
        Succeeded: false,
        NeedsDeepLLM: true,
        EscalationReasons: ['ManualReTriage'],
        Confidence: null,
      };
      if (
        resolved.Context.ScopeState &&
        !resolved.Context.AbortSignal?.aborted &&
        !resolved.Context.ScopeState.Step4Started &&
        !resolved.Context.ScopeState.Step5Started
      ) {
        resolved.Context.ScopeState.FastDecision = manualBypass;
      }
      this.SetOutputParam(params, 'DecisionEvaluated', true);
      this.SetOutputParam(params, 'DecisionSucceeded', false);
      this.SetOutputParam(params, 'DecisionConfidence', null);
      this.SetOutputParam(params, 'NeedsDeepLLM', true);
      this.SetOutputParam(params, 'EscalationReasons', ['ManualReTriage']);
      this.SetOutputParam(params, 'DecisionPromptRunID', null);
      return {
        Success: true,
        ResultCode: 'SKIPPED',
        Message: `Manual re-triage for thread '${threadId}' routed directly to Tier 3 Smart General LLM.`,
      };
    }

    // Opus R3-M9: Respect governed FastDecisionMode ('Active' default | 'Shadow' observe-only | 'Off' direct to Tier 3).
    const fastDecisionMode = this.GetFastDecisionMode(stepInput);
    if (fastDecisionMode === 'Off') {
      const offResult: InboxFastDecisionResult = {
        Skipped: false,
        Succeeded: false,
        NeedsDeepLLM: true,
        EscalationReasons: ['FastDecisionDisabled'],
        Confidence: null,
      };
      if (
        resolved.Context.ScopeState &&
        !resolved.Context.AbortSignal?.aborted &&
        !resolved.Context.ScopeState.Step4Started &&
        !resolved.Context.ScopeState.Step5Started
      ) {
        resolved.Context.ScopeState.FastDecision = offResult;
      }
      this.SetOutputParam(params, 'DecisionEvaluated', true);
      this.SetOutputParam(params, 'DecisionSucceeded', false);
      this.SetOutputParam(params, 'DecisionConfidence', null);
      this.SetOutputParam(params, 'NeedsDeepLLM', true);
      this.SetOutputParam(params, 'EscalationReasons', ['FastDecisionDisabled']);
      this.SetOutputParam(params, 'DecisionPromptRunID', null);
      return {
        Success: true,
        ResultCode: 'SKIPPED',
        Message: `Fast decision triage disabled by governance policy (FastDecisionMode=Off) for thread '${threadId}'; escalating to Tier 3.`,
      };
    }

    const rawDecision = await this.EvaluateDecision(resolved.Context, stepInput);

    // Astra R3-H14 / Opus R3-M10: Recheck cancellation and downstream step progression BEFORE mutating
    // ScopeState so a late-resolving aborted Tier 2 call can NEVER overwrite Tier 3 or Apply state!
    if (
      resolved.Context.AbortSignal?.aborted ||
      resolved.Context.ScopeState?.Step4Started ||
      resolved.Context.ScopeState?.Step5Started
    ) {
      LogWarning(
        `InboxFastDecisionTriageAction: discarded stale Tier 2 result for thread '${threadId}' after abort or downstream step start.`,
      );
      this.SetOutputParam(params, 'DecisionEvaluated', true);
      this.SetOutputParam(params, 'DecisionSucceeded', false);
      this.SetOutputParam(params, 'DecisionConfidence', null);
      this.SetOutputParam(params, 'NeedsDeepLLM', true);
      this.SetOutputParam(params, 'EscalationReasons', ['DecisionModelUnavailable']);
      this.SetOutputParam(params, 'DecisionPromptRunID', rawDecision.PromptRunID ?? null);
      return {
        Success: true,
        ResultCode: 'FAILOVER',
        Message: `Fast decision timed out or was superseded for thread '${threadId}'; failing over to general LLM.`,
      };
    }

    const escalation = rawDecision.Skipped
      ? { NeedsDeepLLM: false, EscalationReasons: [] as InboxDecisionEscalationReason[] }
      : this.EvaluateEscalation(resolved.Context, stepInput, rawDecision);
    const escalationReasons =
      fastDecisionMode === 'Shadow' && !escalation.EscalationReasons.includes('ShadowMode')
        ? [...escalation.EscalationReasons, 'ShadowMode' as const]
        : [...escalation.EscalationReasons];
    const needsDeepLLM = fastDecisionMode === 'Shadow' ? true : escalation.NeedsDeepLLM;
    const decision: InboxFastDecisionResult = {
      ...rawDecision,
      NeedsDeepLLM: needsDeepLLM,
      EscalationReasons: escalationReasons,
    };

    if (!decision.Skipped && !decision.Succeeded && decision.ErrorMessage) {
      // Opus R3-L8: Surface Tier 2 outages in server logs without leaking email content.
      LogWarning(
        `InboxFastDecisionTriageAction: Tier 2 fast decision unavailable for thread '${threadId}' (${sanitizeFastDecisionLogError(decision.ErrorMessage)}); failing over to Tier 3.`,
      );
    }

    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.FastDecision = decision;
      if (decision.Succeeded && fastDecisionMode === 'Active') {
        const baseline = FastDecisionToTriageResult(decision, {
          ConfidenceThreshold: this.GetDecisionConfidenceThreshold(stepInput),
        });
        resolved.Context.ScopeState.FastDecisionBaseline = baseline;
        if (!decision.NeedsDeepLLM) {
          resolved.Context.ScopeState.AIClassification = baseline;
        }
      } else if (decision.ErrorMessage) {
        resolved.Context.ScopeState.FastDecisionErrorMessage = decision.ErrorMessage;
      }
    }

    this.SetOutputParam(params, 'DecisionEvaluated', true);
    this.SetOutputParam(params, 'DecisionSucceeded', decision.Succeeded);
    this.SetOutputParam(params, 'DecisionConfidence', decision.Confidence);
    this.SetOutputParam(params, 'NeedsDeepLLM', decision.NeedsDeepLLM);
    this.SetOutputParam(params, 'EscalationReasons', [...decision.EscalationReasons]);
    this.SetOutputParam(params, 'DecisionPromptRunID', decision.PromptRunID ?? null);

    // Fail-soft on unavailability/error so Flow edge routes seamlessly to Tier 3 Smart General LLM.
    // Never leak raw provider error text or message content into ActionExecutionLogs.
    const promptRunSuffix = decision.PromptRunID ? ` (PromptRunID=${decision.PromptRunID})` : '';
    const resultCode = decision.Skipped ? 'SKIPPED' : decision.Succeeded ? 'SUCCESS' : 'FAILOVER';
    return {
      Success: true,
      ResultCode: resultCode,
      Message: decision.Skipped
        ? `Fast decision triage skipped for thread '${threadId}'.`
        : decision.Succeeded
          ? `Fast decision evaluated thread '${threadId}' (Priority=${decision.Priority ?? 'Normal'}, Confidence=${decision.Confidence ?? 'n/a'}, NeedsDeepLLM=${decision.NeedsDeepLLM})${promptRunSuffix}.`
          : `Fast decision unavailable for thread '${threadId}'; failing over to general LLM${promptRunSuffix}.`,
    };
  }

  /**
   * Overridable extension point: executes Tier 2 Fast Decision Triage via `InboxAIService.EvaluateFastDecision`.
   */
  protected async EvaluateDecision(
    ctx: InboxTriageStepExecutionContext,
    input: InboxFastDecisionStepInput,
  ): Promise<InboxFastDecisionResult> {
    if (input.TriageContext.AgentSafetyDenialReason) {
      return {
        Skipped: true,
        SkipReason: input.TriageContext.AgentSafetyDenialReason,
        Succeeded: false,
        NeedsDeepLLM: false,
        EscalationReasons: [],
        Confidence: null,
      };
    }
    const spendGuard = input.TriageContext.AgentTriageSpendGuard ?? null;
    const tier2TurnId = spendGuard
      ? `triage:${spendGuard.ThreadKey}:${spendGuard.MessageID ?? 'latest'}:tier2`
      : undefined;
    let tier2Reserved = false;
    if (spendGuard) {
      const safetyGuard = new AgentChannelSafetyGuard();
      const reservation = await safetyGuard.TryReserveTurnSlot({
        Provider: ctx.Provider,
        ContextUser: ctx.ContextUser,
        AgentID: spendGuard.AgentID,
        OwnerUserID: spendGuard.OwnerUserID,
        ChannelKey: spendGuard.ChannelKey,
        ThreadKey: spendGuard.ThreadKey,
        SenderKey: spendGuard.SenderKey,
        TurnID: tier2TurnId,
        EstimatedTurnCostUSD: ESTIMATED_TIER2_TRIAGE_COST_USD,
        Limits: {
          PerSenderDailySpendCapUSD: spendGuard.PerSenderDailySpendCapUSD,
          AgentDailySpendCapUSD: spendGuard.AgentDailySpendCapUSD,
          OrgDailySpendCapUSD: spendGuard.OrgDailySpendCapUSD,
        },
      });
      if (!reservation.Allowed) {
        return {
          Skipped: true,
          SkipReason: reservation.Reason || 'Daily spend cap reached for Agent inbox Tier-2 triage.',
          Succeeded: false,
          NeedsDeepLLM: false,
          EscalationReasons: [],
          Confidence: null,
        };
      }
      tier2Reserved = true;
    }
    const canForceEnableAI =
      input.TriggerSource === 'ManualReTriage' &&
      (ctx.InsideAuthorizedWorkflowScope || ctx.EffectiveAgentID === null);
    const effectivePolicy = canForceEnableAI
      ? {
          ...input.TriageContext.ResolvedPolicy,
          EffectivePolicy: {
            ...input.TriageContext.ResolvedPolicy.EffectivePolicy,
            EnableAITriage: true,
          },
        }
      : input.TriageContext.ResolvedPolicy;

    const routingCtx = resolveEffectiveRoutingContextForTier2(input.TriageContext, input.RuleOutcome);
    const configuredThreshold = this.GetDecisionConfidenceThreshold(input);
    const shadowMode = this.GetFastDecisionMode(input) === 'Shadow';

    try {
      const tier2Result = await ctx.Service.AIService.EvaluateFastDecision(
        ctx.Provider,
        ctx.ContextUser,
        effectivePolicy,
        BuildTier2FastDecisionInput({
          TriageContext: input.TriageContext,
          RuleOutcome: input.RuleOutcome,
          TriggerSource: input.TriggerSource,
          ShadowMode: shadowMode,
          ConfidenceThreshold: configuredThreshold,
          CancellationToken: ctx.AbortSignal,
        }),
      );
      if (spendGuard && tier2Reserved) {
        const safetyGuard = new AgentChannelSafetyGuard();
        await safetyGuard.RecordTurnUsage({
          Provider: ctx.Provider,
          ContextUser: ctx.ContextUser,
          AgentID: spendGuard.AgentID,
          OwnerUserID: spendGuard.OwnerUserID,
          ChannelKey: spendGuard.ChannelKey,
          ThreadKey: spendGuard.ThreadKey,
          SenderKey: spendGuard.SenderKey,
          TurnID: tier2TurnId,
          ActualSpendUSD: await resolveActualTriageCostUsd(ctx.Provider, ctx.ContextUser, tier2Result as { PromptRunID?: string | null; TotalCost?: number | null; Cost?: number | null }, ESTIMATED_TIER2_TRIAGE_COST_USD),
          ReservedSpendUSD: ESTIMATED_TIER2_TRIAGE_COST_USD,
        });
      }
      return tier2Result;
    } catch (err: unknown) {
      const escalation = EvaluateInboxFastDecisionEscalation({
        Succeeded: false,
        Priority: null,
        RulePriority: routingCtx.RulePriority,
        CategoryName: null,
        RuleCategoryName: routingCtx.RuleCategoryName,
        RuleTags: routingCtx.RuleTags,
        Confidence: null,
        IsComplexOrAmbiguous: false,
        ExceededCategoryLimit: false,
        IsVIP: routingCtx.EffectiveIsVIP,
        HasPersonalSteering: routingCtx.HasPersonalSteering,
        HasRuleSmartOverride: routingCtx.HasRuleSmartOverride,
        HasUserSmartOverride: routingCtx.HasUserSmartOverride,
        HasCustomTriagePrompt: routingCtx.HasCustomTriagePrompt,
        HasExistingThreadSummary: routingCtx.HasExistingThreadSummary,
        ShadowMode: shadowMode,
        IsManualReTriage: input.TriggerSource === 'ManualReTriage',
        ConfidenceThreshold: configuredThreshold,
      });
      return {
        Skipped: false,
        Succeeded: false,
        NeedsDeepLLM: escalation.NeedsDeepLLM,
        EscalationReasons: escalation.EscalationReasons,
        Confidence: null,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Overridable extension point: evaluates whether the fast Decision output should escalate to
   * Step 4 (`Inbox: AI Classify Thread` — Smart General LLM), incorporating effective VIP/Priority
   * from trusted deterministic rules, user/rule smart overrides, custom prompts, and existing summaries.
   */
  protected EvaluateEscalation(
    _ctx: InboxTriageStepExecutionContext,
    input: InboxFastDecisionStepInput,
    decision: InboxFastDecisionResult,
  ): { readonly NeedsDeepLLM: boolean; readonly EscalationReasons: InboxDecisionEscalationReason[] } {
    return EvaluateTier2FastDecisionEscalationForContext({
      TriageContext: input.TriageContext,
      RuleOutcome: input.RuleOutcome,
      Decision: decision,
      TriggerSource: input.TriggerSource,
      FastDecisionMode: this.GetFastDecisionMode(input),
      ConfidenceThreshold: this.GetDecisionConfidenceThreshold(input),
    });
  }

  /**
   * Overridable operating mode for Tier 2 Fast Decision (`'Active'` default, `'Shadow'` observe-only,
   * `'Off'` route straight to Tier 3). Defaults to `EffectivePolicy.FastDecisionMode ?? 'Active'` (Opus R3-M9).
   */
  protected GetFastDecisionMode(input: InboxFastDecisionStepInput): InboxFastDecisionMode {
    return input.TriageContext.ResolvedPolicy.EffectivePolicy.FastDecisionMode ?? 'Active';
  }

  /**
   * Overridable confidence threshold below which Tier 2 automatically escalates to Tier 3
   * Smart General LLM. Returns `null` to use {@link DEFAULT_DECISION_ESCALATION_CONFIDENCE_THRESHOLD} (`0.75`).
   */
  protected GetDecisionConfidenceThreshold(_input: InboxFastDecisionStepInput): number | null {
    return null;
  }
}

/**
 * Step 4 of `'Inbox: Message Triage Workflow'` (Tier 3 — Smart General LLM Reasoning):
 * invokes the prompt-injection-hardened `InboxAIService.TriageMessage` prompt whenever Tier 2
 * escalates (low confidence, Urgent/High, VIP, complex/ambiguous, personal steering, rule override,
 * manual re-triage, or Decision model failover).
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.AIClassify)
export class InboxAIClassifyThreadAction extends InboxTriageWorkflowBaseAction {
  public static readonly AuthorizesCaller = true;
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const threadId = (this.GetParamValue<string>(params, 'ThreadID') ?? '').trim();
    if (!threadId) {
      return this.Fail('MISSING_PARAM', 'ThreadID is required.');
    }

    const resolved = await this.ResolveStepContext(params, threadId);
    if (resolved.Ok === false) {
      return resolved.Result;
    }

    const triggerSource = resolveEffectiveTriggerSource(
      this.GetParamValue<string>(params, 'TriggerSource'),
      resolved.Context,
    );
    const messageId = this.GetParamValue<string>(params, 'MessageID') ?? null;
    const contextRes = await this.ResolveOrLoadTriageContext(
      params,
      resolved.Context,
      threadId,
      messageId,
      triggerSource,
    );
    if (contextRes.Ok === false) {
      return contextRes.Result;
    }
    const triageContext = contextRes.TriageContext;
    const ruleOutcome = this.ResolveTrustedRuleOutcome(resolved.Context, triageContext);

    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.Step4Started = true;
    }

    // Astra R3-H10: Re-enforce authoritative ingestion skip policy at the Tier 3 model boundary.
    const skipPolicy = ResolveAuthoritativeTriageSkipPolicy(triggerSource, triageContext, ruleOutcome);
    if (skipPolicy.SkipAI) {
      const skippedResult: InboxTriageResult = {
        Skipped: true,
        SkipCode: 'PolicyDisabled',
        SkipReason: skipPolicy.SkipForNoCache
          ? 'AI triage is disabled for NoCache channels to prevent persisting derived content.'
          : skipPolicy.SkipForCommittedCore
            ? 'Core triage already committed on earlier attempt; skipping paid re-classification on retry.'
            : skipPolicy.SkipForRule
              ? 'Skipped by explicit hard policy rule (SkipAITriage = true).'
              : 'EnableAITriage is disabled by effective governance policy.',
        SuggestedTags: [],
      };
      if (resolved.Context.ScopeState && !resolved.Context.ScopeState.Step5Started) {
        resolved.Context.ScopeState.AIClassification = skippedResult;
      }
      this.SetOutputParam(params, 'AIClassified', false);
      this.SetOutputParam(params, 'AISkipped', true);
      this.SetOutputParam(params, 'PromptRunID', null);
      return {
        Success: true,
        ResultCode: 'SKIPPED',
        Message: `AI triage skipped for thread '${threadId}' by authoritative ingestion policy.`,
      };
    }

    const fastDecision = resolved.Context.InsideAuthorizedWorkflowScope
      ? (resolved.Context.ScopeState?.FastDecision ?? null)
      : null;

    const classification = await this.ClassifyThread(resolved.Context, {
      ThreadID: threadId,
      MessageID: messageId ?? triageContext.MessageID,
      TriggerSource: triggerSource,
      TriageContext: triageContext,
      RuleOutcome: ruleOutcome,
      FastDecision: fastDecision,
    });

    this.tryPublishClassification(resolved.Context, classification, false);

    const aiClassified = !classification.Skipped && !classification.ErrorMessage;
    this.SetOutputParam(params, 'AIClassified', aiClassified);
    this.SetOutputParam(params, 'AISkipped', Boolean(classification.Skipped));
    this.SetOutputParam(params, 'PromptRunID', classification.PromptRunID ?? null);

    // On Ingestion, AI failures are fail-soft so Step 5 ('Inbox: Apply Triage Outcomes') still persists
    // deterministic rule / Tier 2 outcomes while surfacing the AI error in telemetry. On ManualReTriage,
    // Step 5 handles Skipped/ErrorMessage by returning Success: false cleanly.
    // L5: Keep raw provider error text strictly in-memory on ScopeState; emit only fixed non-content
    // text + PromptRunID to action execution logs and agent run steps.
    const resultCode = classification.Skipped ? 'SKIPPED' : 'SUCCESS';
    const promptRunSuffix = classification.PromptRunID ? ` (PromptRunID=${classification.PromptRunID})` : '';
    return {
      Success: true,
      ResultCode: resultCode,
      Message: classification.Skipped
        ? `AI triage skipped for thread '${threadId}'.`
        : classification.ErrorMessage
          ? `AI triage failed for thread '${threadId}'${promptRunSuffix}.`
          : `Classified thread '${threadId}' with priority '${classification.Priority ?? 'Normal'}'${promptRunSuffix}.`,
    };
  }

  /**
   * Single guarded publication point for BOTH Tier 3 `OnBaselineCompleted` and final classification
   * writes (Astra R4-M10 / Opus R4-L6): rejects writes after cancellation or once Step 5 starts, so a
   * late/timed-out Tier 3 runner can never replace a pre-timeout baseline or mutate Step 5's snapshot.
   */
  private tryPublishClassification(
    ctx: InboxTriageStepExecutionContext,
    classification: InboxTriageResult,
    isBaseline: boolean,
  ): void {
    const state = ctx.ScopeState;
    if (!state || state.Step5Started || ctx.AbortSignal?.aborted) {
      return;
    }
    const frozen: InboxTriageResult = Object.freeze({
      ...classification,
      SuggestedTags: [...(classification.SuggestedTags ?? [])],
    });
    state.AIClassification = frozen;
    if (!isBaseline && classification.ErrorMessage) {
      state.Step3ErrorMessage = classification.ErrorMessage;
    }
  }

  /**
   * Overridable extension point: runs `InboxAIService.TriageMessage` with user steering,
   * T0 resolved entity context, declared provider actions, and smart-model override.
   */
  protected async ClassifyThread(
    ctx: InboxTriageStepExecutionContext,
    input: InboxAIClassifyThreadInput,
  ): Promise<InboxTriageResult> {
    if (input.TriageContext.AgentSafetyDenialReason) {
      return {
        Skipped: true,
        SkipCode: 'PolicyDisabled',
        SkipReason: input.TriageContext.AgentSafetyDenialReason,
        SuggestedTags: [],
      };
    }
    const spendGuard = input.TriageContext.AgentTriageSpendGuard ?? null;
    const tier3TurnId = spendGuard
      ? `triage:${spendGuard.ThreadKey}:${spendGuard.MessageID ?? 'latest'}:tier3`
      : undefined;
    let tier3Reserved = false;
    if (spendGuard) {
      const safetyGuard = new AgentChannelSafetyGuard();
      const reservation = await safetyGuard.TryReserveTurnSlot({
        Provider: ctx.Provider,
        ContextUser: ctx.ContextUser,
        AgentID: spendGuard.AgentID,
        OwnerUserID: spendGuard.OwnerUserID,
        ChannelKey: spendGuard.ChannelKey,
        ThreadKey: spendGuard.ThreadKey,
        SenderKey: spendGuard.SenderKey,
        TurnID: tier3TurnId,
        EstimatedTurnCostUSD: ESTIMATED_TIER3_TRIAGE_COST_USD,
        Limits: {
          PerSenderDailySpendCapUSD: spendGuard.PerSenderDailySpendCapUSD,
          AgentDailySpendCapUSD: spendGuard.AgentDailySpendCapUSD,
          OrgDailySpendCapUSD: spendGuard.OrgDailySpendCapUSD,
        },
      });
      if (!reservation.Allowed) {
        return {
          Skipped: true,
          SkipCode: 'PolicyDisabled',
          SkipReason: reservation.Reason || 'Daily spend cap reached for Agent inbox Tier-3 triage.',
          SuggestedTags: [],
        };
      }
      tier3Reserved = true;
    }
    const canForceEnableAI =
      input.TriggerSource === 'ManualReTriage' &&
      (ctx.InsideAuthorizedWorkflowScope || ctx.EffectiveAgentID === null);
    const effectivePolicy = canForceEnableAI
      ? {
          ...input.TriageContext.ResolvedPolicy,
          EffectivePolicy: {
            ...input.TriageContext.ResolvedPolicy.EffectivePolicy,
            EnableAITriage: true,
          },
        }
      : input.TriageContext.ResolvedPolicy;

    const smartOverride = BuildTriageSmartOverrideOptions(
      input.RuleOutcome,
      input.TriageContext.UserSettings,
    );

    try {
      const tier3Result = await ctx.Service.AIService.TriageMessage(ctx.Provider, ctx.ContextUser, effectivePolicy, {
        ChannelKind: input.TriageContext.ChannelKind,
        IsExternalAudience: input.TriageContext.IsExternalAudience,
        SenderName: input.TriageContext.SenderName,
        SenderAddress: input.TriageContext.SenderAddress,
        Subject: input.TriageContext.Subject,
        BodyText: input.TriageContext.BodyText,
        OrgOnly: input.TriageContext.IsOrgShared,
        UserTriagePreferences: input.TriageContext.UserTriageSteering,
        ResolvedEntityContext: input.TriageContext.ResolvedEntityContext,
        ActiveProjects: input.TriageContext.ActiveProjects,
        DeclaredProviderActions: input.TriageContext.DeclaredProviderActions,
        SmartOverride: smartOverride,
        FastDecisionBaseline: input.FastDecision ?? null,
        CancellationToken: ctx.AbortSignal,
        OnBaselineCompleted: (baseline) => {
          this.tryPublishClassification(ctx, baseline, true);
        },
      });
      if (spendGuard && tier3Reserved) {
        const safetyGuard = new AgentChannelSafetyGuard();
        await safetyGuard.RecordTurnUsage({
          Provider: ctx.Provider,
          ContextUser: ctx.ContextUser,
          AgentID: spendGuard.AgentID,
          OwnerUserID: spendGuard.OwnerUserID,
          ChannelKey: spendGuard.ChannelKey,
          ThreadKey: spendGuard.ThreadKey,
          SenderKey: spendGuard.SenderKey,
          TurnID: tier3TurnId,
          ActualSpendUSD: await resolveActualTriageCostUsd(ctx.Provider, ctx.ContextUser, tier3Result as { PromptRunID?: string | null; TotalCost?: number | null; Cost?: number | null }, ESTIMATED_TIER3_TRIAGE_COST_USD),
          ReservedSpendUSD: ESTIMATED_TIER3_TRIAGE_COST_USD,
        });
      }
      return tier3Result;
    } catch (err) {
      return {
        Skipped: false,
        SuggestedTags: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/**
 * Step 5 of `'Inbox: Message Triage Workflow'`: persists priority, `NeedsReply`, summary,
 * category, native tags, provenance, and executes declarative provider/rule actions and
 * source label synchronization under `ContextUser`.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.ApplyOutcomes)
export class InboxApplyTriageOutcomesAction extends InboxTriageWorkflowBaseAction {
  public static readonly AuthorizesCaller = true;
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const threadId = (this.GetParamValue<string>(params, 'ThreadID') ?? '').trim();
    if (!threadId) {
      return this.Fail('MISSING_PARAM', 'ThreadID is required.');
    }

    const resolved = await this.ResolveStepContext(params, threadId);
    if (resolved.Ok === false) {
      return resolved.Result;
    }

    const triggerSource = resolveEffectiveTriggerSource(
      this.GetParamValue<string>(params, 'TriggerSource'),
      resolved.Context,
    );
    const messageId = this.GetParamValue<string>(params, 'MessageID') ?? null;
    const scopeImportedTags = resolved.Context.ScopeState?.ImportedSourceTags;
    const importedSourceTags =
      scopeImportedTags && scopeImportedTags.length > 0
        ? [...scopeImportedTags]
        : parseStringArrayValue(this.GetParamValue<unknown>(params, 'ImportedSourceTags'));

    const contextRes = await this.ResolveOrLoadTriageContext(
      params,
      resolved.Context,
      threadId,
      messageId,
      triggerSource,
      importedSourceTags,
    );
    if (contextRes.Ok === false) {
      return contextRes.Result;
    }
    const triageContext = contextRes.TriageContext;
    const ruleOutcome = this.ResolveTrustedRuleOutcome(resolved.Context, triageContext);
    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.Step5Started = true;
    }
    // H2 / Astra R3-H12 / Opus R3-H6 & M11: Outside an authorized server-minted workflow scope, NEVER
    // accept caller-supplied AIClassification. On Ingestion, if Tier 3 General LLM failed, timed out,
    // returned unusable output, or skipped for PromptUnavailable after Tier 2 Fast Decision succeeded,
    // fall back to the succeeded Tier 2 FastDecisionBaseline WITH Disposition stripped so fallback
    // preserves category/priority/needsReply without ever auto-archiving!
    let aiClassification: InboxTriageResult | null = null;
    if (resolved.Context.InsideAuthorizedWorkflowScope) {
      const chosen = SelectEffectiveTriageResultForPersistence({
        Primary: resolved.Context.ScopeState?.AIClassification ?? null,
        FastDecisionBaseline: resolved.Context.ScopeState?.FastDecisionBaseline ?? null,
        TriggerSource: triggerSource,
      });
      // Astra R4-M10: Freeze an immutable snapshot before persistence so no delayed async write can mutate it.
      aiClassification = chosen
        ? Object.freeze({ ...chosen, SuggestedTags: [...(chosen.SuggestedTags ?? [])] })
        : null;
    }

    const outcome = await this.ApplyOutcomes(resolved.Context, {
      ThreadID: threadId,
      MessageID: messageId ?? triageContext.MessageID,
      TriggerSource: triggerSource,
      ImportedSourceTags:
        importedSourceTags.length > 0 ? importedSourceTags : triageContext.ImportedSourceTags,
      TriageContext: triageContext,
      RuleOutcome: ruleOutcome,
      AIClassification: aiClassification,
    });

    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.AppliedOutcome = outcome;
      resolved.Context.ScopeState.Step5Completed = true;
    }

    this.SetOutputParam(params, 'OutcomesApplied', outcome.Success);
    this.SetOutputParam(params, 'Priority', outcome.Priority);
    this.SetOutputParam(params, 'IsVIP', outcome.IsVIP);
    this.SetOutputParam(params, 'AlreadyEscalated', Boolean(outcome.AlreadyEscalated));
    this.SetOutputParam(params, 'CategoryID', outcome.CategoryID);
    this.SetOutputParam(params, 'NeedsReply', outcome.NeedsReply);
    this.SetOutputParam(params, 'PromptRunID', outcome.PromptRunID);

    if (!outcome.Success) {
      if (outcome.BindingDenial) {
        return this.FailAgentNotBound(params, outcome.BindingDenial);
      }
      if (outcome.NotFound) {
        return this.Fail('NOT_FOUND', `Thread '${outcome.ThreadID}' not found or access denied.`);
      }
      const promptRunSuffix = outcome.PromptRunID ? ` (PromptRunID=${outcome.PromptRunID})` : '';
      return this.Fail(
        'SAVE_FAILED',
        `Failed to apply triage outcomes for thread '${outcome.ThreadID}'${promptRunSuffix}.`,
      );
    }

    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Applied triage outcomes for thread '${outcome.ThreadID}' (Priority=${outcome.Priority ?? 'None'}, IsVIP=${outcome.IsVIP}).`,
    };
  }

  /**
   * Overridable extension point: persists rule + AI outcomes, tags, provenance, compiled rule
   * automations, and source label sync, and computes `IsVIP` for Step 6 conditional routing.
   */
  protected async ApplyOutcomes(
    ctx: InboxTriageStepExecutionContext,
    input: InboxApplyOutcomesInput,
  ): Promise<InboxAppliedTriageOutcome> {
    const res = await ctx.Service.ApplyTriageWorkflowOutcome(ctx.Provider, ctx.ContextUser, {
      ThreadID: input.ThreadID,
      MessageID: input.MessageID ?? null,
      TriggerSource: input.TriggerSource,
      ImportedSourceTags: input.ImportedSourceTags,
      Context: input.TriageContext,
      RuleOutcome: input.RuleOutcome,
      AIClassification: input.AIClassification,
      TrustedAgentID: ctx.EffectiveAgentID,
      AbortSignal: ctx.AbortSignal,
    });

    if (res.Status === 'not_bound') {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        MessageID: input.MessageID ?? null,
        Priority: null,
        IsVIP: false,
        CategoryID: null,
        CategoryName: null,
        Summary: null,
        SuggestedTags: [],
        RuleTagsApplied: [],
        PromptRunID: null,
        Provenance: null,
        ExecutedActions: [],
        PropagatedSourceTags: [],
        Errors: [res.Denial.ErrorMessage],
        ErrorMessage: res.Denial.ErrorMessage,
        BindingDenial: res.Denial,
      };
    }
    if (res.Status === 'not_found') {
      return {
        Success: false,
        ThreadID: input.ThreadID,
        MessageID: input.MessageID ?? null,
        Priority: null,
        IsVIP: false,
        CategoryID: null,
        CategoryName: null,
        Summary: null,
        SuggestedTags: [],
        RuleTagsApplied: [],
        PromptRunID: null,
        Provenance: null,
        ExecutedActions: [],
        PropagatedSourceTags: [],
        Errors: ['Thread not found.'],
        ErrorMessage: 'Thread not found.',
        NotFound: true,
      };
    }

    const appliedTags = [...res.Outcome.RuleTagsApplied, ...res.Outcome.SuggestedTags];
    const isVip =
      res.Outcome.IsVIP ||
      this.DetermineIsVIP(input, res.Outcome.Priority, res.Outcome.CategoryName, appliedTags);
    const priorReasons = res.Outcome.PriorEscalatedReasons ?? [];
    let alreadyEscalated = false;
    if (input.TriggerSource === 'Ingestion') {
      const neededReasons: Array<'Urgent' | 'VIP'> = [];
      if (res.Outcome.Priority === 'Urgent') neededReasons.push('Urgent');
      if (isVip) neededReasons.push('VIP');
      alreadyEscalated =
        neededReasons.length > 0 && neededReasons.every((reason) => priorReasons.includes(reason));
    }

    return {
      ...res.Outcome,
      IsVIP: isVip,
      AlreadyEscalated: alreadyEscalated,
    };
  }

  /**
   * Overridable VIP classifier determining whether Step 6 (`Inbox: Handle Urgent Escalation`) should fire.
   */
  protected DetermineIsVIP(
    input: InboxApplyOutcomesInput,
    _effectivePriority: MJInboxThreadEntity['TriagePriority'] | null,
    effectiveCategoryName: string | null,
    appliedTags: ReadonlyArray<string>,
  ): boolean {
    if (input.TriageContext.IsVIP) {
      return true;
    }
    return matchesVipIndicator(effectiveCategoryName, appliedTags);
  }
}

/**
 * Step 6 of `'Inbox: Message Triage Workflow'` (conditional on `Priority === 'Urgent' || IsVIP === true`):
 * default no-op / telemetry hook that orgs can visually swap in Workflow Studio or override via
 * `@RegisterClass(BaseAction, 'Inbox: Handle Urgent Escalation', 2)` to notify Slack, Teams,
 * Tasks, or Chief of Staff.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.HandleUrgentEscalation)
export class InboxHandleUrgentEscalationAction extends InboxTriageWorkflowBaseAction {
  public static readonly AuthorizesCaller = true;
  protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const threadId = (this.GetParamValue<string>(params, 'ThreadID') ?? '').trim();
    if (!threadId) {
      return this.Fail('MISSING_PARAM', 'ThreadID is required.');
    }

    const resolved = await this.ResolveStepContext(params, threadId);
    if (resolved.Ok === false) {
      return resolved.Result;
    }

    const appliedOutcome = resolved.Context.InsideAuthorizedWorkflowScope
      ? (resolved.Context.ScopeState?.AppliedOutcome ?? null)
      : null;
    const triageContext = resolved.Context.InsideAuthorizedWorkflowScope
      ? (resolved.Context.ScopeState?.LoadedContext ?? null)
      : null;

    // L2: Outside an authorized server-minted workflow scope, NEVER trust caller-supplied
    // Priority / IsVIP / NeedsReply — derive eligibility strictly from the persisted thread.
    let priority: MJInboxThreadEntity['TriagePriority'] | null;
    let isVip: boolean;
    let needsReply: boolean | undefined;
    if (resolved.Context.InsideAuthorizedWorkflowScope) {
      priority =
        appliedOutcome?.Priority ??
        parsePriorityValue(this.GetParamValue<unknown>(params, 'Priority')) ??
        null;
      isVip =
        Boolean(appliedOutcome?.IsVIP) ||
        parseBooleanValue(this.GetParamValue<unknown>(params, 'IsVIP'));
      const rawNeedsReply = this.GetParamValue<unknown>(params, 'NeedsReply');
      needsReply =
        appliedOutcome?.NeedsReply !== undefined
          ? appliedOutcome.NeedsReply
          : rawNeedsReply !== undefined
            ? parseBooleanValue(rawNeedsReply)
            : undefined;
    } else {
      const verifiedThread = resolved.Context.VerifiedThread ?? null;
      priority = verifiedThread?.TriagePriority ?? null;
      isVip = false;
      needsReply = verifiedThread?.NeedsReply;
      if (priority !== 'Urgent') {
        const skippedSummary: InboxUrgentEscalationSummary = {
          Escalated: false,
          HandledBy: 'SkippedNotUrgent',
          ThreadID: threadId,
          MessageID: null,
          Priority: priority,
          IsVIP: false,
        };
        this.SetOutputParam(params, 'EscalationSummary', skippedSummary);
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Message: `Escalation skipped for thread '${threadId}': persisted thread priority is not Urgent.`,
        };
      }
    }

    const targetMessageId = resolved.Context.InsideAuthorizedWorkflowScope
      ? (this.GetParamValue<string>(params, 'MessageID') ?? appliedOutcome?.MessageID ?? null)
      : null;
    const triggerSource = resolveEffectiveTriggerSource(
      this.GetParamValue<string>(params, 'TriggerSource'),
      resolved.Context,
    );

    // Astra R12-M14: Abort before reserving escalation claims or invoking external alert hooks.
    if (resolved.Context.AbortSignal?.aborted) {
      return this.Fail('CANCELLED', `Urgent escalation cancelled by AbortSignal for thread '${threadId}'.`);
    }

    // Astra R5-M4, R6-M12 / Opus R6-M3: Serialize Step 6 per (database, threadId) AND reserve a
    // durable row-locked escalation claim BEFORE invoking custom escalation hooks so concurrent
    // MJAPI requests and multi-worker ingestion runs cannot emit duplicate Slack/Teams alerts,
    // and read/lock errors fail closed rather than looking like an absent marker.
    return withUrgentEscalationThreadLock(resolved.Context.Provider, threadId, async () => {
      // Astra R13-H11: Recheck AbortSignal after acquiring the escalation thread lock before reserving claims.
      if (resolved.Context.AbortSignal?.aborted) {
        return this.Fail('CANCELLED', `Urgent escalation cancelled by AbortSignal for thread '${threadId}'.`);
      }
      let activeClaim: { ClaimToken: string; TargetMessageID: string } | null = null;
      if (triggerSource === 'Ingestion') {
        if (typeof resolved.Context.Service.ReserveUrgentEscalationClaim === 'function') {
          const claimRes = await resolved.Context.Service.ReserveUrgentEscalationClaim(
            resolved.Context.Provider,
            resolved.Context.ContextUser,
            {
              ThreadID: threadId,
              MessageID: targetMessageId,
              Priority: priority,
              IsVIP: isVip,
              TrustedAgentID: resolved.Context.EffectiveAgentID,
            },
          );
          if (claimRes.Status === 'already_handled' || claimRes.Status === 'claimed_by_other') {
            const dedupOutcome: InboxUrgentEscalationOutcome = {
              Escalated: false,
              HandledBy: 'SkippedAlreadyEscalated',
              Reason:
                claimRes.Status === 'claimed_by_other'
                  ? `Urgent/VIP escalation is actively claimed by another concurrent worker on thread '${threadId}'.`
                  : `Urgent/VIP escalation already durably recorded for thread '${threadId}'.`,
              ThreadID: threadId,
              MessageID: targetMessageId,
              Priority: priority,
              IsVIP: isVip,
              CategoryName: appliedOutcome?.CategoryName ?? null,
              Summary: appliedOutcome?.Summary ?? null,
            };
            if (resolved.Context.ScopeState) {
              resolved.Context.ScopeState.EscalationOutcome = dedupOutcome;
            }
            this.SetOutputParam(params, 'EscalationSummary', buildEscalationSummary(dedupOutcome));
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Message: dedupOutcome.Reason,
            };
          }
          if (claimRes.Status === 'claim_conflict_uncovered') {
            if (resolved.Context.ScopeState) {
              resolved.Context.ScopeState.EscalationRetryableConflict = true;
            }
            return this.Fail(
              'RETRYABLE_CONFLICT',
              `Thread '${threadId}' currently holds a concurrent escalation claim that does not cover [${claimRes.UncoveredReasons.join(', ')}]; retry after the active claim finishes.`,
            );
          }
          if (claimRes.Status === 'error') {
            return this.Fail(
              'ERROR',
              `Could not verify or reserve durable escalation claim for thread '${threadId}': ${claimRes.ErrorMessage}`,
            );
          }
          if (claimRes.Status === 'reserved') {
            activeClaim = { ClaimToken: claimRes.ClaimToken, TargetMessageID: claimRes.TargetMessageID };
          }
        } else if (typeof resolved.Context.Service.IsUrgentEscalationAlreadyRecorded === 'function') {
          let alreadyRecorded: boolean;
          try {
            alreadyRecorded = await resolved.Context.Service.IsUrgentEscalationAlreadyRecorded(
              resolved.Context.Provider,
              resolved.Context.ContextUser,
              {
                ThreadID: threadId,
                Priority: priority,
                IsVIP: isVip,
                TrustedAgentID: resolved.Context.EffectiveAgentID,
              },
            );
          } catch (readErr: unknown) {
            return this.Fail(
              'ERROR',
              `Failed checking durable escalation markers for thread '${threadId}': ${readErr instanceof Error ? readErr.message : String(readErr)}`,
            );
          }
          if (alreadyRecorded) {
            const dedupOutcome: InboxUrgentEscalationOutcome = {
              Escalated: false,
              HandledBy: 'SkippedAlreadyEscalated',
              Reason: `Urgent/VIP escalation already durably recorded for thread '${threadId}'.`,
              ThreadID: threadId,
              MessageID: targetMessageId,
              Priority: priority,
              IsVIP: isVip,
              CategoryName: appliedOutcome?.CategoryName ?? null,
              Summary: appliedOutcome?.Summary ?? null,
            };
            if (resolved.Context.ScopeState) {
              resolved.Context.ScopeState.EscalationOutcome = dedupOutcome;
            }
            this.SetOutputParam(params, 'EscalationSummary', buildEscalationSummary(dedupOutcome));
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Message: `Escalation already recorded for thread '${threadId}'; skipped duplicate alert.`,
            };
          }
        }
      }

      // Astra R13-H11: Recheck AbortSignal after awaiting claim/dedup persistence and strictly BEFORE
      // dispatching the external escalation hook; release any unstarted durable claim on cancellation!
      if (resolved.Context.AbortSignal?.aborted) {
        if (activeClaim && typeof resolved.Context.Service.ReleaseUrgentEscalationClaim === 'function') {
          await resolved.Context.Service.ReleaseUrgentEscalationClaim(
            resolved.Context.Provider,
            resolved.Context.ContextUser,
            {
              ThreadID: threadId,
              MessageID: activeClaim.TargetMessageID,
              ClaimToken: activeClaim.ClaimToken,
              TrustedAgentID: resolved.Context.EffectiveAgentID,
            },
          );
        }
        return this.Fail('CANCELLED', `Urgent escalation cancelled before dispatch for thread '${threadId}'.`);
      }

      let outcome: InboxUrgentEscalationOutcome;
      try {
        outcome = await this.HandleUrgentEscalation(resolved.Context, {
          ThreadID: threadId,
          MessageID: targetMessageId,
          TriggerSource: triggerSource,
          Priority: priority,
          IsVIP: isVip,
          CategoryName: appliedOutcome?.CategoryName ?? null,
          Summary: appliedOutcome?.Summary ?? null,
          NeedsReply: needsReply,
          TriageContext: triageContext,
          AppliedOutcome: appliedOutcome,
        });
      } catch (hookErr: unknown) {
        if (activeClaim && typeof resolved.Context.Service.ReleaseUrgentEscalationClaim === 'function') {
          await resolved.Context.Service.ReleaseUrgentEscalationClaim(
            resolved.Context.Provider,
            resolved.Context.ContextUser,
            {
              ThreadID: threadId,
              MessageID: activeClaim.TargetMessageID,
              ClaimToken: activeClaim.ClaimToken,
              TrustedAgentID: resolved.Context.EffectiveAgentID,
            },
          );
        }
        throw hookErr;
      }

      // M1 + Low 1 + Opus R4-L7, R6-M3 + Astra R5-M4, R6-M12: Finalize durable triageEscalation
      // strictly AFTER an actual escalation hook succeeds (`outcome.Escalated === true`); release
      // the temporary claim when the hook returned `Escalated: false` (e.g. default no-op telemetry).
      let markerSaved = true;
      if (outcome.Escalated) {
        if (activeClaim && typeof resolved.Context.Service.FinalizeUrgentEscalationClaim === 'function') {
          markerSaved = await resolved.Context.Service.FinalizeUrgentEscalationClaim(
            resolved.Context.Provider,
            resolved.Context.ContextUser,
            {
              ThreadID: threadId,
              MessageID: activeClaim.TargetMessageID,
              ClaimToken: activeClaim.ClaimToken,
              HandledBy: outcome.HandledBy,
              Priority: priority,
              IsVIP: isVip,
              TrustedAgentID: resolved.Context.EffectiveAgentID,
            },
          );
        } else {
          markerSaved = await resolved.Context.Service.RecordUrgentEscalationHandled(
            resolved.Context.Provider,
            resolved.Context.ContextUser,
            {
              ThreadID: threadId,
              MessageID: targetMessageId,
              HandledBy: outcome.HandledBy,
              Priority: priority,
              IsVIP: isVip,
              TrustedAgentID: resolved.Context.EffectiveAgentID,
            },
          );
        }
      } else if (activeClaim && typeof resolved.Context.Service.ReleaseUrgentEscalationClaim === 'function') {
        await resolved.Context.Service.ReleaseUrgentEscalationClaim(
          resolved.Context.Provider,
          resolved.Context.ContextUser,
          {
            ThreadID: threadId,
            MessageID: activeClaim.TargetMessageID,
            ClaimToken: activeClaim.ClaimToken,
            TrustedAgentID: resolved.Context.EffectiveAgentID,
          },
        );
      }

      if (resolved.Context.ScopeState) {
        resolved.Context.ScopeState.EscalationOutcome = outcome;
        if (!markerSaved) {
          resolved.Context.ScopeState.Step6MarkerSaveFailed = true;
          resolved.Context.ScopeState.Step5ErrorMessage = `Escalation hook '${outcome.HandledBy}' ran on thread '${outcome.ThreadID}', but persisting the durable triageEscalation marker failed.`;
        }
      }

      const summary = buildEscalationSummary(outcome);
      this.SetOutputParam(
        params,
        'EscalationSummary',
        markerSaved ? summary : { ...summary, MarkerSaved: false },
      );
      if (!markerSaved) {
        return this.Fail(
          'MARKER_SAVE_FAILED',
          `Escalation hook '${outcome.HandledBy}' ran for thread '${outcome.ThreadID}', but persisting its durable deduplication marker failed.`,
        );
      }

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: `Escalation hook '${outcome.HandledBy}' completed for thread '${outcome.ThreadID}' (Escalated=${outcome.Escalated}).`,
      };
    });
  }

  /**
   * Overridable extension point: default no-op / telemetry hook for Urgent or VIP threads.
   * Override in a subclass registered at priority >= 2 (or swap the step in Workflow Studio)
   * to dispatch Slack/Teams alerts, create priority tasks, or wake Chief of Staff.
   */
  protected async HandleUrgentEscalation(
    _ctx: InboxTriageStepExecutionContext,
    input: InboxHandleUrgentEscalationInput,
  ): Promise<InboxUrgentEscalationOutcome> {
    const reason =
      `Default urgent/VIP escalation hook executed for thread '${input.ThreadID}' ` +
      `(Priority=${input.Priority ?? 'None'}, IsVIP=${input.IsVIP}). ` +
      'Customize this step in Workflow Studio or subclass InboxHandleUrgentEscalationAction to route notifications.';
    LogStatus(`InboxHandleUrgentEscalationAction: ${reason}`);
    return {
      Escalated: false,
      HandledBy: 'DefaultNoOp',
      Reason: reason,
      ThreadID: input.ThreadID,
      MessageID: input.MessageID ?? null,
      Priority: input.Priority,
      IsVIP: input.IsVIP,
      CategoryName: input.CategoryName,
      Summary: input.Summary,
    };
  }
}
