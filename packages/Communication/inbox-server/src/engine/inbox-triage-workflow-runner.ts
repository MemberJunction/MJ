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
): Promise<{ Success: boolean; Message?: string; Params: ActionParam[] }> {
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
  };
  const result = await instance.Run(runParams);
  return {
    Success: Boolean(result.Success),
    Message: result.Message,
    Params: runParams.Params,
  };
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
        'executing registered 5-step triage actions directly in-process as fallback.',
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
        `Workflow '${agent.Name}' completed without producing an AppliedOutcome (ensure Step 4 'Inbox: Apply Triage Outcomes' runs and populates AppliedOutcome).`;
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

    // M4: Outcomes were durably applied in Step 4. Surface any non-fatal recovered Step 3 or
    // failing Step 5 escalation errors in `Errors` while preserving `Success: true`.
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
   * Executes the exact same 5 registered `@RegisterClass(BaseAction, ...)` step actions
   * with the exact same conditional paths (`$0` short-circuit, Step 3 recovery, and non-fatal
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
      () => this.runUnseededFiveStepGraph(input, payload, state),
    );
  }

  private async runUnseededFiveStepGraph(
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
      const step3Err = await this.runFallbackAIClassify(input, payload);
      if (step3Err) {
        // M3 parity: record Step 3 failure and still proceed to Step 4 so deterministic rules persist.
        state.Step3ErrorMessage = step3Err;
      }
    }

    const step4Err = await this.runFallbackApplyOutcomes(input, payload, state);
    if (step4Err || !state.AppliedOutcome) {
      const missingMsg =
        step4Err ??
        "Unseeded triage workflow completed without producing an AppliedOutcome in Step 4 ('Inbox: Apply Triage Outcomes').";
      return this.failFallback(missingMsg, payload, state);
    }

    if (payload.AlreadyEscalated !== true && (payload.Priority === 'Urgent' || payload.IsVIP === true)) {
      const step5Err = await this.runFallbackUrgentEscalation(input, payload);
      if (step5Err) {
        // M4 parity: record Step 5 failure as non-fatal while keeping triage Success: true.
        state.Step5ErrorMessage = step5Err;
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
    );
    if (!step2.Success) return step2.Message ?? 'Failed to evaluate deterministic rules.';
    payload.RulesEvaluated = findOutputValue<boolean>(step2.Params, 'RulesEvaluated') ?? true;
    payload.MatchedDeterministic = findOutputValue<boolean>(step2.Params, 'MatchedDeterministic');
    payload.RequiresLLM = findOutputValue<boolean>(step2.Params, 'RequiresLLM');
    payload.MatchedRuleIDs = findOutputValue<string[]>(step2.Params, 'MatchedRuleIDs');
    return null;
  }

  private async runFallbackAIClassify(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step3 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.AIClassify,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
    );
    if (!step3.Success) return step3.Message ?? 'AI classification step failed.';
    payload.AIClassified = findOutputValue<boolean>(step3.Params, 'AIClassified');
    payload.AISkipped = findOutputValue<boolean>(step3.Params, 'AISkipped');
    payload.PromptRunID = findOutputValue<string | null>(step3.Params, 'PromptRunID') ?? payload.PromptRunID;
    return null;
  }

  private async runFallbackApplyOutcomes(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
    state: InboxTriageWorkflowRuntimeState,
  ): Promise<string | null> {
    const step4 = await runRegisteredStepAction(
      INBOX_TRIAGE_ACTION_NAMES.ApplyOutcomes,
      input.Provider,
      input.User,
      {
        ThreadID: payload.ThreadID,
        MessageID: payload.MessageID,
        TriggerSource: payload.TriggerSource,
      },
    );
    payload.OutcomesApplied = findOutputValue<boolean>(step4.Params, 'OutcomesApplied');
    payload.Priority = findOutputValue<InboxTriageWorkflowPayload['Priority']>(step4.Params, 'Priority');
    payload.IsVIP = findOutputValue<boolean>(step4.Params, 'IsVIP');
    payload.AlreadyEscalated = findOutputValue<boolean>(step4.Params, 'AlreadyEscalated');
    payload.CategoryID = findOutputValue<string | null>(step4.Params, 'CategoryID');
    payload.NeedsReply = findOutputValue<boolean>(step4.Params, 'NeedsReply');
    payload.PromptRunID = findOutputValue<string | null>(step4.Params, 'PromptRunID') ?? payload.PromptRunID;
    const outcome = state.AppliedOutcome;
    if (!step4.Success || !outcome || !outcome.Success) {
      if (outcome?.ErrorMessage === GENERIC_AI_TRIAGE_COULD_NOT_RUN && state.Step3ErrorMessage) {
        return state.Step3ErrorMessage;
      }
      return outcome?.ErrorMessage ?? step4.Message ?? 'Failed to apply triage outcomes.';
    }
    return null;
  }

  private async runFallbackUrgentEscalation(
    input: InboxTriageWorkflowRunInput,
    payload: InboxTriageWorkflowPayload,
  ): Promise<string | null> {
    const step5 = await runRegisteredStepAction(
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
    );
    if (!step5.Success) {
      return step5.Message ?? 'Urgent escalation hook failed.';
    }
    payload.EscalationSummary = findOutputValue<InboxUrgentEscalationSummary>(
      step5.Params,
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
