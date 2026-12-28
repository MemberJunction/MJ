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

const GENERIC_AI_TRIAGE_COULD_NOT_RUN = 'AI triage could not run.';
const FALLBACK_FAST_DECISION_TIMEOUT_MS = 45_000; // matches MaxExecutionTimeMS on Inbox: Fast Decision Triage metadata
const FALLBACK_AI_CLASSIFY_TIMEOUT_MS = 180_000; // matches MaxExecutionTimeMS on Inbox: AI Classify Thread metadata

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
  return ResolveConfiguredWorkflow({
    Provider: provider,
    ContextUser: contextUser,
    SettingName: INBOX_TRIAGE_WORKFLOW_SETTING_NAME,
    ApplicationID: options?.ApplicationID ?? null,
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

  private finalizeWorkflowResult(
    agent: MJAIAgentEntityExtended,
    source: ResolveConfiguredWorkflowResult['Source'],
    initialPayload: InboxTriageWorkflowPayload,
    state: InboxTriageWorkflowRuntimeState,
    agentResult: Awaited<ReturnType<AgentRunner['RunAgent']>>,
  ): InboxTriageWorkflowRunResult {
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

    // M2: A workflow that finishes without producing an AppliedOutcome MUST fail closed.
    if (!appliedOutcome) {
      const errMsg =
        failedActionSteps[0]?.ErrorMessage ||
        agentResult.errorMessage ||
        `Workflow '${agent.Name}' completed without producing an AppliedOutcome (ensure '${INBOX_TRIAGE_ACTION_NAMES.ApplyOutcomes}' runs and populates AppliedOutcome).`;
      pushUniqueError(errors, errMsg);
      return {
        Success: false,
        ExecutedViaWorkflow: true,
        WorkflowAgentID: agent.ID,
        WorkflowAgentName: agent.Name,
        ResolutionSource: source,
        ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
        ErrorMessage: errMsg,
        Payload: finalPayload,
        EscalationOutcome: escalationOutcome,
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
        Errors: errors,
      };
    }

    // M4: Outcomes were durably applied in 'Inbox: Apply Triage Outcomes' (Step 5). Surface any
    // non-fatal recovered Tier 3 ('Inbox: AI Classify Thread') or failing Step 6 escalation errors
    // in `Errors` while preserving `Success: true`.
    if (!agentResult.success) {
      pushUniqueError(errors, agentResult.errorMessage);
    }

    return {
      Success: true,
      ExecutedViaWorkflow: true,
      WorkflowAgentID: agent.ID,
      WorkflowAgentName: agent.Name,
      ResolutionSource: source,
      Payload: finalPayload,
      AppliedOutcome: appliedOutcome,
      EscalationOutcome: escalationOutcome,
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
    if (step5Err || !state.AppliedOutcome) {
      const missingMsg =
        step5Err ??
        "Unseeded triage workflow completed without producing an AppliedOutcome in Step 5 ('Inbox: Apply Triage Outcomes').";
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

    return {
      Success: true,
      ExecutedViaWorkflow: false,
      Payload: payload,
      AppliedOutcome: state.AppliedOutcome,
      EscalationOutcome: state.EscalationOutcome,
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
    return {
      Success: false,
      ExecutedViaWorkflow: false,
      ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
      ErrorMessage: errorMessage,
      Payload: payload,
      AppliedOutcome: state.AppliedOutcome,
      EscalationOutcome: state.EscalationOutcome,
      Errors: errors,
    };
  }
}
