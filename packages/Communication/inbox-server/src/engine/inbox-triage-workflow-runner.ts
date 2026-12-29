/**
 * @fileoverview Workflow resolver and executor bridging `InboxService` to the configured
 * MJ Flow workflow (`Inbox.TriageWorkflow` -> `'Inbox: Message Triage Workflow'`).
 *
 * @module @memberjunction/inbox-server
 */

import { MJGlobal } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
  AgentExecutionContext,
  LogError,
  LogStatus,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  AgentRunner,
  ResolveConfiguredWorkflow,
  type FlowAgentExecuteParams,
  type ResolveConfiguredWorkflowResult,
} from '@memberjunction/ai-agents';
import type { ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
  ResolveAuthoritativeTriageSkipPolicy,
  INBOX_TRIAGE_ACTION_NAMES,
  UNSEEDED_INBOX_TRIAGE_SCOPE_ID,
} from '../actions/triage-workflow-actions.js';
import { RunInInboxTriageWorkflowScope } from '../entities/inbox-server-scope.js';
import type {
  InboxDecisionEscalationReason,
} from '../ai/inbox-decision-service.js';
import type {
  InboxTriageContextSummary,
  InboxTriageWorkflowPayload,
  InboxTriageWorkflowRunInput,
  InboxTriageWorkflowRunResult,
  InboxTriageWorkflowRunner,
  InboxTriageWorkflowRuntimeState,
  InboxUrgentEscalationSummary,
} from './inbox-triage-workflow-types.js';

/** Global `MJ: Application Settings.Name` pointing Inbox triage at a custom or shipped Flow workflow. */
export const INBOX_TRIAGE_WORKFLOW_SETTING_NAME = 'Inbox.TriageWorkflow';

/** Canonical shipped Flow workflow agent name used when `Inbox.TriageWorkflow` is unset or blank. */
export const DEFAULT_INBOX_TRIAGE_WORKFLOW_NAME = 'Inbox: Message Triage Workflow';

const INBOX_APPLICATION_NAME = 'Inbox';
const GENERIC_AI_TRIAGE_COULD_NOT_RUN = 'AI triage could not run.';
const FALLBACK_FAST_DECISION_TIMEOUT_MS = 45_000; // matches MaxExecutionTimeMS on Inbox: Fast Decision Triage metadata
const FALLBACK_AI_CLASSIFY_TIMEOUT_MS = 180_000; // matches MaxExecutionTimeMS on Inbox: AI Classify Thread metadata

function resolveInboxApplicationId(provider: IMetadataProvider): string | null {
  const apps = (provider as { Applications?: readonly { readonly ID?: string; readonly Name?: string }[] }).Applications;
  if (!Array.isArray(apps)) {
    return null;
  }
  const match = apps.find((a) => (a.Name ?? '').trim().toLowerCase() === INBOX_APPLICATION_NAME.toLowerCase());
  return match?.ID?.trim() || null;
}

/** Optional overrides accepted by {@link ResolveInboxTriageWorkflow}. */
export interface ResolveInboxTriageWorkflowOptions {
  ApplicationID?: string | null;
  ExplicitSettingValue?: string | null;
}

/**
 * Resolve the active Flow workflow agent used for Inbox message triage:
 * 1. Global/app-scoped `MJ: Application Settings` (`Inbox.TriageWorkflow` — UUID or Name)
 * 2. Canonical fallback `'Inbox: Message Triage Workflow'`
 * 3. Validates `Status === 'Active'` and surfaces misconfigured custom settings loudly.
 */
export async function ResolveInboxTriageWorkflow(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  options?: ResolveInboxTriageWorkflowOptions,
): Promise<ResolveConfiguredWorkflowResult> {
  // Opus R4-M10: Auto-resolve the Inbox ApplicationID when callers omit it so app-scoped
  // Inbox.TriageWorkflow overrides (including 'disabled') work in production.
  const resolvedApplicationId = options?.ApplicationID?.trim() || resolveInboxApplicationId(provider);
  return ResolveConfiguredWorkflow({
    Provider: provider,
    ContextUser: contextUser,
    SettingName: INBOX_TRIAGE_WORKFLOW_SETTING_NAME,
    ApplicationID: resolvedApplicationId,
    DefaultWorkflowName: DEFAULT_INBOX_TRIAGE_WORKFLOW_NAME,
    RequiredAgentTypeName: 'Flow',
    AllowExplicitDisable: true,
    ExplicitSettingValue: options?.ExplicitSettingValue,
  });
}

function buildInitialWorkflowPayload(input: InboxTriageWorkflowRunInput): InboxTriageWorkflowPayload {
  return {
    ThreadID: input.ThreadID,
    MessageID: input.MessageID ?? null,
    TriggerSource: input.TriggerSource,
  };
}

function createRunRuntimeState(input: InboxTriageWorkflowRunInput): InboxTriageWorkflowRuntimeState {
  return {
    ImportedSourceTags: input.ImportedSourceTags ? [...input.ImportedSourceTags] : undefined,
    BatchCache: input.BatchCache,
  };
}

function findOutputValue<T>(params: ReadonlyArray<ActionParam>, name: string): T | undefined {
  const lower = name.toLowerCase();
  const hit = params.find((p) => (p.Type === 'Output' || p.Type === 'Both') && p.Name.toLowerCase() === lower);
  return hit?.Value as T | undefined;
}

function pushUniqueError(errors: string[], candidate: string | null | undefined): void {
  const trimmed = candidate?.trim();
  if (!trimmed) {
    return;
  }
  const alreadyCovered = errors.some((existing) => existing === trimmed || existing.includes(trimmed));
  if (!alreadyCovered) {
    errors.push(trimmed);
  }
}

async function runRegisteredStepAction(
  actionDriverClass: string,
  provider: IMetadataProvider,
  user: UserInfo,
  inputParams: Record<string, unknown>,
  options?: { readonly AbortSignal?: AbortSignal; readonly TimeoutMs?: number },
): Promise<{ Success: boolean; Message?: string; Params: ActionParam[] }> {
  if (options?.AbortSignal?.aborted) {
    return {
      Success: false,
      Message: `Action '${actionDriverClass}' cancelled by AbortSignal.`,
      Params: [],
    };
  }
  const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
    BaseAction,
    actionDriverClass,
  );
  if (!instance) {
    return {
      Success: false,
      Message: `Registered BaseAction '${actionDriverClass}' could not be instantiated.`,
      Params: [],
    };
  }
  const timeoutController = options?.TimeoutMs ? new AbortController() : null;
  const effectiveSignal =
    options?.AbortSignal && timeoutController
      ? AbortSignal.any([options.AbortSignal, timeoutController.signal])
      : (options?.AbortSignal ?? timeoutController?.signal);
  const actionParams: ActionParam[] = Object.entries(inputParams).map(([Name, Value]) => ({
    Name,
    Value,
    Type: 'Input',
  }));
  const runParams: RunActionParams = {
    Action: {
      ID: actionDriverClass,
      Name: actionDriverClass,
      DriverClass: actionDriverClass,
    } as RunActionParams['Action'],
    ContextUser: user,
    Filters: [],
    Params: actionParams,
    Provider: provider,
    ...(effectiveSignal ? { AbortSignal: effectiveSignal } : {}),
  };
  let timerHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const runPromise = instance.Run(runParams);
    if (!effectiveSignal) {
      const result = await runPromise;
      return {
        Success: Boolean(result.Success),
        Message: result.Message,
        Params: runParams.Params,
      };
    }
    const abortPromise = new Promise<{ Success: boolean; Message: string }>((resolve) => {
      if (effectiveSignal.aborted) {
        resolve({
          Success: false,
          Message: timeoutController?.signal.aborted
            ? `Action '${actionDriverClass}' exceeded ${options?.TimeoutMs}ms execution timeout.`
            : `Action '${actionDriverClass}' cancelled by AbortSignal.`,
        });
        return;
      }
      effectiveSignal.addEventListener(
        'abort',
        () => {
          resolve({
            Success: false,
            Message: timeoutController?.signal.aborted
              ? `Action '${actionDriverClass}' exceeded ${options?.TimeoutMs}ms execution timeout.`
              : `Action '${actionDriverClass}' cancelled by AbortSignal.`,
          });
        },
        { once: true },
      );
    });
    if (timeoutController && options?.TimeoutMs) {
      timerHandle = setTimeout(() => {
        timeoutController.abort();
      }, options.TimeoutMs);
    }
    runPromise.catch(() => undefined);
    const result = await Promise.race([runPromise, abortPromise]);
    return {
      Success: Boolean(result.Success),
      Message: result.Message,
      Params: runParams.Params,
    };
  } finally {
    if (timerHandle !== undefined) {
      clearTimeout(timerHandle);
    }
  }
}

/**
 * Default {@link InboxTriageWorkflowRunner} executing the resolved Flow workflow through
 * `AgentRunner` (`executionMode: 'inRun'`) inside a narrow server-minted `#8324` scope.
 */
export class DefaultInboxTriageWorkflowRunner implements InboxTriageWorkflowRunner {
  public async Execute(input: InboxTriageWorkflowRunInput): Promise<InboxTriageWorkflowRunResult> {
    const resolution = await ResolveInboxTriageWorkflow(input.Provider, input.User, {
      ApplicationID: input.ApplicationID,
    });

    if (resolution.IsMisconfigured) {
      const msg = resolution.ErrorMessage ?? 'Configured Inbox triage workflow is invalid.';
      LogError(`InboxTriageWorkflowRunner: ${msg}`);
      return {
        Success: false,
        ExecutedViaWorkflow: false,
        IsMisconfigured: true,
        ErrorCode: resolution.ErrorCode,
        ErrorMessage: msg,
        // Opus R15-M16: Stamp retryable workflow resolution outage so messages recover automatically once config is fixed.
        RetryablePendingReason: 'WORKFLOW_RESOLUTION_FAILED',
        Errors: [msg],
      };
    }

    if (resolution.DisabledBySetting) {
      return {
        Success: true,
        ExecutedViaWorkflow: false,
        DisabledBySetting: true,
        ErrorCode: resolution.ErrorCode,
        Errors: [],
      };
    }

    if (resolution.Found && resolution.Agent) {
      return this.executeViaAgentRunner(input, resolution.Agent, resolution.Source);
    }

    if (resolution.ErrorCode === 'CANONICAL_WORKFLOW_INACTIVE') {
      const msg = resolution.ErrorMessage ?? 'Default Inbox triage workflow is inactive.';
      LogStatus(`InboxTriageWorkflowRunner: ${msg}`);
      return {
        Success: false,
        ExecutedViaWorkflow: false,
        ErrorCode: resolution.ErrorCode,
        ErrorMessage: msg,
        RetryablePendingReason: 'WORKFLOW_RESOLUTION_FAILED',
        Errors: [msg],
      };
    }

    if (input.RequireConfiguredWorkflow) {
      const msg = resolution.ErrorMessage ?? 'Inbox triage workflow metadata is not seeded.';
      LogError(`InboxTriageWorkflowRunner: ${msg}`);
      return {
        Success: false,
        ExecutedViaWorkflow: false,
        ErrorCode: resolution.ErrorCode ?? 'CANONICAL_WORKFLOW_NOT_FOUND',
        ErrorMessage: msg,
        RetryablePendingReason: 'WORKFLOW_RESOLUTION_FAILED',
        Errors: [msg],
      };
    }

    LogStatus(
      `InboxTriageWorkflowRunner: '${DEFAULT_INBOX_TRIAGE_WORKFLOW_NAME}' not seeded in MJ: AI Agents; ` +
        'executing registered 6-step 3-tier triage actions directly in-process as fallback.',
    );
    return this.executeUnseededRegisteredSteps(input);
  }

  private async executeViaAgentRunner(
    input: InboxTriageWorkflowRunInput,
    agent: MJAIAgentEntityExtended,
    source: ResolveConfiguredWorkflowResult['Source'],
  ): Promise<InboxTriageWorkflowRunResult> {
    const initialPayload = buildInitialWorkflowPayload(input);
    const state = createRunRuntimeState(input);
    const initiatingAgentFrame = AgentExecutionContext.Instance.GetCurrent();
    const runner = new AgentRunner(input.Provider);

    const agentResult = await RunInInboxTriageWorkflowScope(
      {
        UserID: input.User.ID,
        WorkflowAgentID: agent.ID,
        ThreadID: input.ThreadID,
        AccountID: input.AccountID,
        MessageID: input.MessageID ?? null,
        TriggerSource: input.TriggerSource,
        Provider: input.Provider,
        Service: input.Service,
        InitiatingAgentFrame: initiatingAgentFrame,
        State: state,
      },
      async () => {
        const flowParams: FlowAgentExecuteParams = {
          executionMode: 'inRun',
        };
        const executeParams: ExecuteAgentParams<Record<string, unknown>> = {
          agent,
          contextUser: input.User,
          provider: input.Provider,
          conversationMessages: [
            {
              role: 'user',
              content: `Triage Unified Inbox thread '${input.ThreadID}' (${input.TriggerSource}).`,
            },
          ],
          payload: initialPayload,
          disableDataPreloading: true,
          agentTypeParams: flowParams,
          ...(input.AbortSignal ? { cancellationToken: input.AbortSignal } : {}),
          // Deterministic Flow graph — never invoke AgentDecisionService LLM convergence judge on $0 short-circuits.
          fastConvergenceJudgeEvaluator: async () => ({
            Converging: true,
            Reason: 'Deterministic Flow workflow (LLM convergence judge disabled).',
            LatencyMs: 0,
            TimedOut: false,
            UsedFallback: false,
            Source: 'Fallback',
            TokensUsed: 0,
            CostUsd: 0,
          }),
        };
        return runner.RunAgent<Record<string, unknown>, InboxTriageWorkflowPayload>(executeParams);
      },
    );

    return this.finalizeWorkflowResult(agent, source, initialPayload, state, agentResult);
  }

  private async markFailedAgentRunIfCompleted(
    agentRun: Awaited<ReturnType<AgentRunner['RunAgent']>>['agentRun'],
    errorMessage: string,
  ): Promise<void> {
    // Opus R4-L12: Reconcile failed/blocked Inbox workflow runs so Explorer does not display them as Completed.
    if (!agentRun) {
      return;
    }
    if (agentRun.Status === 'Completed' || agentRun.Success === true) {
      agentRun.Status = 'Failed';
      agentRun.Success = false;
      agentRun.ErrorMessage = errorMessage;
      try {
        const saved = await agentRun.Save();
        if (!saved) {
          const detail = agentRun.LatestResult?.CompleteMessage ?? 'unknown error';
          LogError(`InboxTriageWorkflowRunner: Save() returned false updating failed AgentRun '${agentRun.ID}': ${detail}`);
        }
      } catch (saveErr: unknown) {
        const detail = saveErr instanceof Error ? saveErr.message : String(saveErr);
        LogError(`InboxTriageWorkflowRunner: failed updating failed AgentRun status: ${detail}`);
      }
    }
  }

  private async finalizeWorkflowResult(
    agent: MJAIAgentEntityExtended,
    source: ResolveConfiguredWorkflowResult['Source'],
    initialPayload: InboxTriageWorkflowPayload,
    state: InboxTriageWorkflowRuntimeState,
    agentResult: Awaited<ReturnType<AgentRunner['RunAgent']>>,
  ): Promise<InboxTriageWorkflowRunResult> {
    const finalPayload = (agentResult.payload ?? initialPayload) as InboxTriageWorkflowPayload;
    const appliedOutcome = state.AppliedOutcome ?? finalPayload.AppliedOutcome;
    const escalationOutcome = state.EscalationOutcome;
    const errors: string[] = [...(appliedOutcome?.Errors ?? [])];

    const failedActionSteps = (agentResult.agentRun?.Steps ?? []).filter(
      (s) => s.StepType === 'Actions' && s.Success === false,
    );
    for (const failedStep of failedActionSteps) {
      pushUniqueError(errors, failedStep.ErrorMessage);
    }
    pushUniqueError(errors, state.Step3ErrorMessage);
    pushUniqueError(errors, state.Step5ErrorMessage);

    // M2 + Astra R5-H15: A workflow that finishes without completing Step 5 ('Inbox: Apply Triage
    // Outcomes') — including when Step 5 threw or timed out mid-execution — MUST fail closed and
    // reconcile AgentRun to Failed. Non-fatal recovery applies ONLY after Step 5 completed cleanly.
    const step5Incomplete = state.Step5Started === true && state.Step5Completed !== true;
    if (!appliedOutcome || step5Incomplete) {
      const errMsg =
        failedActionSteps[0]?.ErrorMessage ||
        agentResult.errorMessage ||
        `Workflow '${agent.Name}' did not complete '${INBOX_TRIAGE_ACTION_NAMES.ApplyOutcomes}' cleanly (ensure Step 5 completes and populates AppliedOutcome).`;
      pushUniqueError(errors, errMsg);
      // H1 privacy invariant + Opus R4-L12: Persist only a fixed non-content failure message on AgentRun.
      await this.markFailedAgentRunIfCompleted(
        agentResult.agentRun,
        `Workflow '${agent.Name}' did not complete applying triage outcomes (check server logs for details).`,
      );
      // Astra R13-M13: Incomplete application-stage failures (e.g. first-attempt Step 5 timeout
      // returning without AppliedOutcome) MUST default to CORE_SAVE_FAILED so retries queue cleanly.
      const retryablePendingReason =
        appliedOutcome?.RetryablePendingReason ??
        (step5Incomplete || !state.Step1ErrorCode ? 'CORE_SAVE_FAILED' : undefined);
      return {
        Success: false,
        ExecutedViaWorkflow: true,
        WorkflowAgentID: agent.ID,
        WorkflowAgentName: agent.Name,
        ResolutionSource: source,
        ErrorCode: (state.Step1ErrorCode as InboxTriageWorkflowRunResult['ErrorCode']) ?? 'WORKFLOW_EXECUTION_FAILED',
        ErrorMessage: errMsg,
        Payload: finalPayload,
        ...(appliedOutcome ? { AppliedOutcome: appliedOutcome } : {}),
        EscalationOutcome: escalationOutcome,
        ...(retryablePendingReason ? { RetryablePendingReason: retryablePendingReason } : {}),
        ...(appliedOutcome?.PendingReleaseAutomationKeys && appliedOutcome.PendingReleaseAutomationKeys.length > 0
          ? {
              PendingReleaseAutomationKeys: [...appliedOutcome.PendingReleaseAutomationKeys],
              ...(appliedOutcome.PendingReleaseAutomationTokens
                ? { PendingReleaseAutomationTokens: { ...appliedOutcome.PendingReleaseAutomationTokens } }
                : {}),
            }
          : {}),
        ...(appliedOutcome?.CompletedAutomationKeys && appliedOutcome.CompletedAutomationKeys.length > 0
          ? { CompletedAutomationKeys: [...appliedOutcome.CompletedAutomationKeys] }
          : {}),
        Errors: errors,
      };
    }

    if (!appliedOutcome.Success) {
      const preferStepError =
        appliedOutcome.ErrorMessage === GENERIC_AI_TRIAGE_COULD_NOT_RUN &&
        Boolean(failedActionSteps[0]?.ErrorMessage || state.Step3ErrorMessage);
      const errMsg =
        (preferStepError ? failedActionSteps[0]?.ErrorMessage || state.Step3ErrorMessage : null) ||
        appliedOutcome.ErrorMessage ||
        failedActionSteps[0]?.ErrorMessage ||
        agentResult.errorMessage ||
        `Workflow '${agent.Name}' failed to apply triage outcomes.`;
      pushUniqueError(errors, errMsg);
      // H1 privacy invariant + Opus R4-L12: Persist only a fixed non-content failure message on AgentRun.
      await this.markFailedAgentRunIfCompleted(
        agentResult.agentRun,
        `Workflow '${agent.Name}' failed to apply triage outcomes (check server logs for details).`,
      );
      return {
        Success: false,
        ExecutedViaWorkflow: true,
        WorkflowAgentID: agent.ID,
        WorkflowAgentName: agent.Name,
        ResolutionSource: source,
        ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
        ErrorMessage: errMsg,
        Payload: finalPayload,
        AppliedOutcome: appliedOutcome,
        EscalationOutcome: escalationOutcome,
        ...(appliedOutcome.RetryablePendingReason
          ? { RetryablePendingReason: appliedOutcome.RetryablePendingReason }
          : {}),
        ...(appliedOutcome.PendingReleaseAutomationKeys && appliedOutcome.PendingReleaseAutomationKeys.length > 0
          ? {
              PendingReleaseAutomationKeys: [...appliedOutcome.PendingReleaseAutomationKeys],
              ...(appliedOutcome.PendingReleaseAutomationTokens
                ? { PendingReleaseAutomationTokens: { ...appliedOutcome.PendingReleaseAutomationTokens } }
                : {}),
            }
          : {}),
        ...(appliedOutcome.CompletedAutomationKeys && appliedOutcome.CompletedAutomationKeys.length > 0
          ? { CompletedAutomationKeys: [...appliedOutcome.CompletedAutomationKeys] }
          : {}),
        Errors: errors,
      };
    }

    // M4: Outcomes were durably applied in 'Inbox: Apply Triage Outcomes' (Step 5). Surface any
    // non-fatal recovered Tier 3 ('Inbox: AI Classify Thread') or failing Step 6 escalation errors
    // in `Errors` while preserving `Success: true`.
    if (!agentResult.success) {
      pushUniqueError(errors, agentResult.errorMessage);
    }

    const retryablePendingReason = state.EscalationRetryableConflict
      ? 'ESCALATION_RETRYABLE_CONFLICT'
      : appliedOutcome.RetryablePendingReason;

    return {
      Success: true,
      ExecutedViaWorkflow: true,
      WorkflowAgentID: agent.ID,
      WorkflowAgentName: agent.Name,
      ResolutionSource: source,
      Payload: finalPayload,
      AppliedOutcome: appliedOutcome,
      SemanticAIAllowed: IsSemanticWorkflowAllowed(state),
      EscalationOutcome: escalationOutcome,
      ...(retryablePendingReason ? { RetryablePendingReason: retryablePendingReason } : {}),
      ...(appliedOutcome.PendingReleaseAutomationKeys && appliedOutcome.PendingReleaseAutomationKeys.length > 0
        ? {
            PendingReleaseAutomationKeys: [...appliedOutcome.PendingReleaseAutomationKeys],
            ...(appliedOutcome.PendingReleaseAutomationTokens
              ? { PendingReleaseAutomationTokens: { ...appliedOutcome.PendingReleaseAutomationTokens } }
              : {}),
          }
        : {}),
      ...(appliedOutcome.CompletedAutomationKeys && appliedOutcome.CompletedAutomationKeys.length > 0
        ? { CompletedAutomationKeys: [...appliedOutcome.CompletedAutomationKeys] }
        : {}),
      Errors: errors,
    };
  }

  /**
   * Executes the exact same 6 registered `@RegisterClass(BaseAction, ...)` step actions
   * with the exact same 3-tier conditional paths (Tier 1 Hard Policies -> Tier 2 Fast Decision
   * Model -> Tier 3 Smart General LLM escalation/failover -> Apply Outcomes -> non-fatal
   * Urgent/VIP hook) when `MJ: AI Agents` workflow metadata is not seeded yet.
   */
  private async executeUnseededRegisteredSteps(
    input: InboxTriageWorkflowRunInput,
  ): Promise<InboxTriageWorkflowRunResult> {
    const payload = buildInitialWorkflowPayload(input);
    const state = createRunRuntimeState(input);
    const initiatingAgentFrame = AgentExecutionContext.Instance.GetCurrent();
    return RunInInboxTriageWorkflowScope(
      {
        UserID: input.User.ID,
        WorkflowAgentID: UNSEEDED_INBOX_TRIAGE_SCOPE_ID,
        ThreadID: input.ThreadID,
        AccountID: input.AccountID,
        MessageID: input.MessageID ?? null,
        TriggerSource: input.TriggerSource,
        Provider: input.Provider,
        Service: input.Service,
        InitiatingAgentFrame: initiatingAgentFrame,
        State: state,
      },
      () => this.runUnseededSixStepGraph(input, payload, state),
    );
  }

  private async runUnseededSixStepGraph(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
    state: InboxTriageWorkflowRuntimeState,
  ): Promise<InboxTriageWorkflowRunResult> {
    const step1Err = await this.runFallbackLoadContext(input, payload);
    if (step1Err) return this.failFallback(step1Err, payload, state);

    const step2Err = await this.runFallbackEvaluateRules(input, payload);
    if (step2Err) return this.failFallback(step2Err, payload, state);

    const skipAI =
      payload.RequiresLLM === false ||
      (payload.MatchedDeterministic === true && !payload.RequiresLLM);
    if (!skipAI) {
      const fastDecisionErr = await this.runFallbackFastDecision(input, payload);
      if (fastDecisionErr) {
        state.FastDecisionErrorMessage = fastDecisionErr;
      }

      const resolvedByFastDecision =
        !fastDecisionErr &&
        payload.DecisionEvaluated === true &&
        payload.DecisionSucceeded === true &&
        payload.NeedsDeepLLM === false;
      if (!resolvedByFastDecision) {
        const step4Err = await this.runFallbackAIClassify(input, payload);
        if (step4Err) {
          // M3 parity: record Step 4 failure and still proceed to Step 5 so hard policies / Tier 2 outcomes persist.
          state.Step3ErrorMessage = step4Err;
        }
      }
    }

    const step5Err = await this.runFallbackApplyOutcomes(input, payload, state);
    if (step5Err || !state.AppliedOutcome || state.Step5Completed !== true) {
      const missingMsg =
        step5Err ??
        "Unseeded triage workflow did not complete Step 5 ('Inbox: Apply Triage Outcomes') cleanly.";
      return this.failFallback(missingMsg, payload, state);
    }

    if (payload.AlreadyEscalated !== true && (payload.Priority === 'Urgent' || payload.IsVIP === true)) {
      const step6Err = await this.runFallbackUrgentEscalation(input, payload);
      if (step6Err) {
        // M4 parity: record Step 6 failure as non-fatal while keeping triage Success: true.
        state.Step5ErrorMessage = step6Err;
      }
    }

    const errors = [...(state.AppliedOutcome.Errors ?? [])];
    pushUniqueError(errors, state.Step3ErrorMessage);
    pushUniqueError(errors, state.Step5ErrorMessage);

    const retryablePendingReason = state.EscalationRetryableConflict
      ? 'ESCALATION_RETRYABLE_CONFLICT'
      : state.AppliedOutcome.RetryablePendingReason;

    return {
      Success: true,
      ExecutedViaWorkflow: false,
      Payload: payload,
      AppliedOutcome: state.AppliedOutcome,
      SemanticAIAllowed: IsSemanticWorkflowAllowed(state),
      EscalationOutcome: state.EscalationOutcome,
      ...(retryablePendingReason ? { RetryablePendingReason: retryablePendingReason } : {}),
      ...(state.AppliedOutcome.PendingReleaseAutomationKeys && state.AppliedOutcome.PendingReleaseAutomationKeys.length > 0
        ? {
            PendingReleaseAutomationKeys: [...state.AppliedOutcome.PendingReleaseAutomationKeys],
            ...(state.AppliedOutcome.PendingReleaseAutomationTokens
              ? { PendingReleaseAutomationTokens: { ...state.AppliedOutcome.PendingReleaseAutomationTokens } }
              : {}),
          }
        : {}),
      ...(state.AppliedOutcome.CompletedAutomationKeys && state.AppliedOutcome.CompletedAutomationKeys.length > 0
        ? { CompletedAutomationKeys: [...state.AppliedOutcome.CompletedAutomationKeys] }
        : {}),
      Errors: errors,
    };
  }

  private async runFallbackLoadContext(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step1 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.LoadContext,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
      { AbortSignal: input.AbortSignal },
    );
    if (!step1.Success) return step1.Message ?? 'Failed to load triage context.';
    payload.ContextLoaded = findOutputValue<boolean>(step1.Params, 'ContextLoaded') ?? true;
    payload.ContextSummary = findOutputValue<InboxTriageContextSummary>(step1.Params, 'ContextSummary');
    payload.MessageID = findOutputValue<string | null>(step1.Params, 'MessageID') ?? payload.MessageID;
    return null;
  }

  private async runFallbackEvaluateRules(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step2 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.EvaluateRules,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
      { AbortSignal: input.AbortSignal },
    );
    if (!step2.Success) return step2.Message ?? 'Failed to evaluate deterministic rules.';
    payload.RulesEvaluated = findOutputValue<boolean>(step2.Params, 'RulesEvaluated') ?? true;
    payload.MatchedDeterministic = findOutputValue<boolean>(step2.Params, 'MatchedDeterministic');
    payload.RequiresLLM = findOutputValue<boolean>(step2.Params, 'RequiresLLM');
    payload.MatchedRuleIDs = findOutputValue<string[]>(step2.Params, 'MatchedRuleIDs');
    return null;
  }

  private async runFallbackFastDecision(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step3 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.FastDecision,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
      { AbortSignal: input.AbortSignal, TimeoutMs: FALLBACK_FAST_DECISION_TIMEOUT_MS },
    );
    if (!step3.Success) {
      payload.DecisionEvaluated = true;
      payload.DecisionSucceeded = false;
      payload.NeedsDeepLLM = true;
      return step3.Message ?? 'Fast decision triage step failed.';
    }
    payload.DecisionEvaluated = findOutputValue<boolean>(step3.Params, 'DecisionEvaluated') ?? true;
    payload.DecisionSucceeded = findOutputValue<boolean>(step3.Params, 'DecisionSucceeded') ?? false;
    payload.DecisionConfidence = findOutputValue<number | null>(step3.Params, 'DecisionConfidence') ?? null;
    payload.NeedsDeepLLM = findOutputValue<boolean>(step3.Params, 'NeedsDeepLLM') ?? true;
    payload.EscalationReasons = findOutputValue<InboxDecisionEscalationReason[]>(step3.Params, 'EscalationReasons');
    payload.DecisionPromptRunID =
      findOutputValue<string | null>(step3.Params, 'DecisionPromptRunID') ?? payload.DecisionPromptRunID;
    return null;
  }

  private async runFallbackAIClassify(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step4 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.AIClassify,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
      { AbortSignal: input.AbortSignal, TimeoutMs: FALLBACK_AI_CLASSIFY_TIMEOUT_MS },
    );
    if (!step4.Success) return step4.Message ?? 'AI classification step failed.';
    payload.AIClassified = findOutputValue<boolean>(step4.Params, 'AIClassified');
    payload.AISkipped = findOutputValue<boolean>(step4.Params, 'AISkipped');
    payload.PromptRunID = findOutputValue<string | null>(step4.Params, 'PromptRunID') ?? payload.PromptRunID;
    return null;
  }

  private async runFallbackApplyOutcomes(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
    state: InboxTriageWorkflowRuntimeState,
  ): Promise<string | null> {
    const step5 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.ApplyOutcomes,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
      { AbortSignal: input.AbortSignal },
    );
    payload.OutcomesApplied = findOutputValue<boolean>(step5.Params, 'OutcomesApplied');
    payload.Priority = findOutputValue<InboxTriageWorkflowPayload['Priority']>(step5.Params, 'Priority');
    payload.IsVIP = findOutputValue<boolean>(step5.Params, 'IsVIP');
    payload.AlreadyEscalated = findOutputValue<boolean>(step5.Params, 'AlreadyEscalated');
    payload.CategoryID = findOutputValue<string | null>(step5.Params, 'CategoryID');
    payload.NeedsReply = findOutputValue<boolean>(step5.Params, 'NeedsReply');
    payload.PromptRunID = findOutputValue<string | null>(step5.Params, 'PromptRunID') ?? payload.PromptRunID;
    const outcome = state.AppliedOutcome;
    if (!step5.Success || !outcome || !outcome.Success) {
      if (outcome?.ErrorMessage === GENERIC_AI_TRIAGE_COULD_NOT_RUN && state.Step3ErrorMessage) {
        return state.Step3ErrorMessage;
      }
      return outcome?.ErrorMessage ?? step5.Message ?? 'Failed to apply triage outcomes.';
    }
    return null;
  }

  private async runFallbackUrgentEscalation(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step6 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.HandleUrgentEscalation,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
        Priority: payload.Priority,
        IsVIP: payload.IsVIP,
        NeedsReply: payload.NeedsReply,
      },
      { AbortSignal: input.AbortSignal },
    );
    if (!step6.Success) {
      return step6.Message ?? 'Urgent escalation hook failed.';
    }
    payload.EscalationSummary = findOutputValue<InboxUrgentEscalationSummary>(
      step6.Params,
      'EscalationSummary',
    );
    return null;
  }

  private failFallback(
    errorMessage: string,
    payload: InboxTriageWorkflowPayload,
    state: InboxTriageWorkflowRuntimeState,
  ): InboxTriageWorkflowRunResult {
    const errors = [...(state.AppliedOutcome?.Errors ?? [])];
    pushUniqueError(errors, state.Step3ErrorMessage);
    pushUniqueError(errors, state.Step5ErrorMessage);
    pushUniqueError(errors, errorMessage);
    const step5Incomplete = state.Step5Started === true && state.Step5Completed !== true;
    // Astra R13-M13: Default incomplete Step 5 / unapplied fallback failures without a Step 1
    // terminal error to CORE_SAVE_FAILED so first-attempt timeouts queue cleanly for retry.
    const retryablePendingReason =
      state.AppliedOutcome?.RetryablePendingReason ??
      (step5Incomplete || !state.Step1ErrorCode ? 'CORE_SAVE_FAILED' : undefined);
    return {
      Success: false,
      ExecutedViaWorkflow: false,
      ErrorCode: (state.Step1ErrorCode as InboxTriageWorkflowRunResult['ErrorCode']) ?? 'WORKFLOW_EXECUTION_FAILED',
      ErrorMessage: errorMessage,
      Payload: payload,
      AppliedOutcome: state.AppliedOutcome,
      EscalationOutcome: state.EscalationOutcome,
      ...(retryablePendingReason ? { RetryablePendingReason: retryablePendingReason } : {}),
      ...(state.AppliedOutcome?.PendingReleaseAutomationKeys && state.AppliedOutcome.PendingReleaseAutomationKeys.length > 0
        ? {
            PendingReleaseAutomationKeys: [...state.AppliedOutcome.PendingReleaseAutomationKeys],
            ...(state.AppliedOutcome.PendingReleaseAutomationTokens
              ? { PendingReleaseAutomationTokens: { ...state.AppliedOutcome.PendingReleaseAutomationTokens } }
              : {}),
          }
        : {}),
      ...(state.AppliedOutcome?.CompletedAutomationKeys && state.AppliedOutcome.CompletedAutomationKeys.length > 0
        ? { CompletedAutomationKeys: [...state.AppliedOutcome.CompletedAutomationKeys] }
        : {}),
      Errors: errors,
    };
  }
}

export function IsSemanticWorkflowAllowed(state: InboxTriageWorkflowRuntimeState): boolean {
  const { LoadedContext, EvaluatedRuleOutcome } = state;
  return !!LoadedContext && !!EvaluatedRuleOutcome &&
    !ResolveAuthoritativeTriageSkipPolicy('Ingestion', LoadedContext, EvaluatedRuleOutcome).SkipAI;
}
