/**
 * @fileoverview Five overrideable `BaseAction` steps backing the shipped
 * `'Inbox: Message Triage Workflow'` Flow agent.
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

import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
  AgentExecutionContext,
  LogStatus,
  Metadata,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { MJInboxThreadEntity } from '@memberjunction/core-entities';
import type { InboxTriageResult } from '../ai/inbox-ai-service.js';
import type { InboxAgentBindingDenial } from '../engine/inbox-agent-binding-gate.js';
import { EvaluateDeterministicRules } from '../rules/deterministic-rule-engine.js';
import {
  BuildTriageSmartOverrideOptions,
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
import {
  GetActiveInboxTriageWorkflowScope,
  MatchActiveInboxTriageWorkflowScope,
  type InboxTriageWorkflowScopeFrame,
} from '../entities/inbox-server-scope.js';

/** Canonical `@RegisterClass(BaseAction, ...)` driver names for the 5 Inbox Triage Workflow steps. */
export const INBOX_TRIAGE_ACTION_NAMES = Object.freeze({
  LoadContext: 'Inbox: Load Triage Context',
  EvaluateRules: 'Inbox: Evaluate Deterministic Triage Rules',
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

/** Resolved execution context passed to every `protected` step hook on the 5 triage actions. */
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

/** Input passed to {@link InboxAIClassifyThreadAction.ClassifyThread}. */
export interface InboxAIClassifyThreadInput {
  ThreadID: string;
  MessageID?: string | null;
  TriggerSource: InboxTriageTriggerSource;
  TriageContext: InboxLoadedTriageContext;
  RuleOutcome?: InboxRuleEvaluationSnapshot | null;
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
 * Shared abstract base class for all 5 Inbox Triage Workflow step actions.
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

    const matchedWorkflowScope = agentsDisagree
      ? null
      : activeAgentId
        ? (MatchActiveInboxTriageWorkflowScope({
            AgentID: activeAgentId,
            UserID: params.ContextUser.ID,
            ThreadID: cleanThreadId,
          }) ?? this.matchUnseededFallbackScope(params.ContextUser.ID, cleanThreadId, activeAgentId))
        : this.matchUnseededFallbackScope(params.ContextUser.ID, cleanThreadId, null);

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

    const provider = params.Provider ?? Metadata.Provider;
    const service = this.resolveDefaultService();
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
  ): InboxTriageWorkflowScopeFrame | null {
    const scope = GetActiveInboxTriageWorkflowScope();
    if (!scope || scope.WorkflowAgentID !== UNSEEDED_INBOX_TRIAGE_SCOPE_ID) {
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
   * Resolves the {@link InboxLoadedTriageContext} for downstream steps (Steps 2–4).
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
    if (ctx.InsideAuthorizedWorkflowScope && ctx.ScopeState) {
      ctx.ScopeState.LoadedContext = loaded.Context;
    }
    return { Ok: true, TriageContext: loaded.Context };
  }

  /**
   * Resolves the server-trusted {@link InboxRuleEvaluationSnapshot} for Steps 3 and 4.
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
 * Step 2 of `'Inbox: Message Triage Workflow'`: runs the `$0` compiled deterministic rule engine
 * in governance order (`Org Lock -> Org Default -> User`) and decides whether Step 3 (AI Classify)
 * is required or short-circuited at `$0` cost.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.EvaluateRules)
export class InboxEvaluateDeterministicRulesAction extends InboxTriageWorkflowBaseAction {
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
   * Overridable extension point: evaluates deterministic rules and computes whether
   * Step 3 (`AI Classify and Triage`) can be skipped at `$0` cost.
   */
  protected async EvaluateRules(
    _ctx: InboxTriageStepExecutionContext,
    input: InboxEvaluateRulesInput,
  ): Promise<InboxEvaluateRulesOutput> {
    const snapshot = evaluateRulesFromContext(input.TriageContext);
    const matchedDeterministic = snapshot.MatchedRuleIDs.length > 0;
    const hasSmartOverride = Boolean(
      snapshot.SmartOverridePromptID || snapshot.SmartOverrideInstructions,
    );
    const skipForRule = matchedDeterministic && snapshot.SkipAITriage && !hasSmartOverride;
    const skipForPolicy =
      input.TriggerSource === 'Ingestion' &&
      !input.TriageContext.ResolvedPolicy.EffectivePolicy.EnableAITriage;

    // Explicit manual re-triage always permits AI classification on demand even when
    // background auto-triage is $0 off, matching existing TriageThread UX.
    const requiresLLM =
      input.TriggerSource === 'ManualReTriage' ? true : !(skipForRule || skipForPolicy);

    return {
      RuleOutcome: snapshot,
      MatchedDeterministic: matchedDeterministic,
      RequiresLLM: requiresLLM,
    };
  }
}

/**
 * Step 3 of `'Inbox: Message Triage Workflow'`: invokes the prompt-injection-hardened
 * `InboxAIService.TriageMessage` prompt (honoring user steering, T0 resolved entity context,
 * org governance policy, and optional smart-model override).
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.AIClassify)
export class InboxAIClassifyThreadAction extends InboxTriageWorkflowBaseAction {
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

    const classification = await this.ClassifyThread(resolved.Context, {
      ThreadID: threadId,
      MessageID: messageId ?? triageContext.MessageID,
      TriggerSource: triggerSource,
      TriageContext: triageContext,
      RuleOutcome: ruleOutcome,
    });

    if (resolved.Context.ScopeState) {
      // Preserve a finished baseline already stored by OnBaselineCompleted if the action timed out during Smart Override.
      if (!resolved.Context.AbortSignal?.aborted || !resolved.Context.ScopeState.AIClassification) {
        resolved.Context.ScopeState.AIClassification = classification;
      }
      if (classification.ErrorMessage) {
        resolved.Context.ScopeState.Step3ErrorMessage = classification.ErrorMessage;
      }
    }

    const aiClassified = !classification.Skipped && !classification.ErrorMessage;
    this.SetOutputParam(params, 'AIClassified', aiClassified);
    this.SetOutputParam(params, 'AISkipped', Boolean(classification.Skipped));
    this.SetOutputParam(params, 'PromptRunID', classification.PromptRunID ?? null);

    // On Ingestion, AI failures are fail-soft so Step 4 still persists deterministic rule outcomes
    // and provenance while surfacing the AI error in telemetry. On ManualReTriage, Step 4 handles
    // Skipped/ErrorMessage by returning Success: false cleanly.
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
   * Overridable extension point: runs `InboxAIService.TriageMessage` with user steering,
   * T0 resolved entity context, declared provider actions, and smart-model override.
   */
  protected async ClassifyThread(
    ctx: InboxTriageStepExecutionContext,
    input: InboxAIClassifyThreadInput,
  ): Promise<InboxTriageResult> {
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
      return await ctx.Service.AIService.TriageMessage(ctx.Provider, ctx.ContextUser, effectivePolicy, {
        ChannelKind: input.TriageContext.ChannelKind,
        IsExternalAudience: input.TriageContext.IsExternalAudience,
        SenderName: input.TriageContext.SenderName,
        SenderAddress: input.TriageContext.SenderAddress,
        Subject: input.TriageContext.Subject,
        BodyText: input.TriageContext.BodyText,
        OrgOnly: input.TriageContext.IsOrgShared,
        UserTriagePreferences: input.TriageContext.UserTriageSteering,
        ResolvedEntityContext: input.TriageContext.ResolvedEntityContext,
        DeclaredProviderActions: input.TriageContext.DeclaredProviderActions,
        SmartOverride: smartOverride,
        CancellationToken: ctx.AbortSignal,
        OnBaselineCompleted: (baseline) => {
          if (ctx.ScopeState) {
            ctx.ScopeState.AIClassification = baseline;
          }
        },
      });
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
 * Step 4 of `'Inbox: Message Triage Workflow'`: persists priority, `NeedsReply`, summary,
 * category, native tags, provenance, and executes declarative provider/rule actions and
 * source label synchronization under `ContextUser`.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.ApplyOutcomes)
export class InboxApplyTriageOutcomesAction extends InboxTriageWorkflowBaseAction {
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
    // H2: Outside an authorized server-minted workflow scope, NEVER accept caller-supplied AIClassification.
    const aiClassification = resolved.Context.InsideAuthorizedWorkflowScope
      ? (resolved.Context.ScopeState?.AIClassification ?? null)
      : null;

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
   * automations, and source label sync, and computes `IsVIP` for Step 5 conditional routing.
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
   * Overridable VIP classifier determining whether Step 5 (`Urgent / VIP Hook`) should fire.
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
 * Step 5 of `'Inbox: Message Triage Workflow'` (conditional on `Priority === 'Urgent' || IsVIP === true`):
 * default no-op / telemetry hook that orgs can visually swap in Workflow Studio or override via
 * `@RegisterClass(BaseAction, 'Inbox: Handle Urgent Escalation', 2)` to notify Slack, Teams,
 * Tasks, or Chief of Staff.
 */
@RegisterClass(BaseAction, INBOX_TRIAGE_ACTION_NAMES.HandleUrgentEscalation)
export class InboxHandleUrgentEscalationAction extends InboxTriageWorkflowBaseAction {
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

    const outcome = await this.HandleUrgentEscalation(resolved.Context, {
      ThreadID: threadId,
      MessageID: targetMessageId,
      TriggerSource: resolveEffectiveTriggerSource(
        this.GetParamValue<string>(params, 'TriggerSource'),
        resolved.Context,
      ),
      Priority: priority,
      IsVIP: isVip,
      CategoryName: appliedOutcome?.CategoryName ?? null,
      Summary: appliedOutcome?.Summary ?? null,
      NeedsReply: needsReply,
      TriageContext: triageContext,
      AppliedOutcome: appliedOutcome,
    });

    // M1 + Low 1: Persist durable triageEscalation marker strictly AFTER escalation succeeds.
    await resolved.Context.Service.RecordUrgentEscalationHandled(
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

    if (resolved.Context.ScopeState) {
      resolved.Context.ScopeState.EscalationOutcome = outcome;
    }

    this.SetOutputParam(params, 'EscalationSummary', buildEscalationSummary(outcome));
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: `Escalation hook '${outcome.HandledBy}' completed for thread '${outcome.ThreadID}' (Escalated=${outcome.Escalated}).`,
    };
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
