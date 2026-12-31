/**
 * @fileoverview Scheduled job that evaluates a sample of completed agent runs and triages regressions.
 * Resolves the org-configured Flow workflow (`Testing.SampledEvalTriageWorkflow` ->
 * `'Testing: Sampled Agent Eval and Regression Triage Workflow'`) with safe backward-compatible
 * fallback to compiled {@link ProductionSamplingJob} when workflow metadata is unseeded.
 * @module @memberjunction/scheduling-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { DatabaseProviderBase, Metadata, ValidationResult } from '@memberjunction/core';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import '@memberjunction/ai-agents';
import { ProviderProductionCatalog, ProviderRubricEngine, ProductionSamplingJob } from '@memberjunction/rubrics';
import { ScheduledJobResult, NotificationContent } from '@memberjunction/scheduling-base-types';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '../BaseScheduledJob';
import {
    DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME,
    RunSampledAgentEvalTriageWorkflow,
} from '../actions/sampled-agent-eval-triage-workflow.actions';

/**
 * Drives sampled agent evaluation and regression drift triage off the agent response path via
 * `Testing.SampledEvalTriageWorkflow`, falling back cleanly to compiled {@link ProductionSamplingJob}
 * when workflow metadata has not yet been seeded.
 */
@RegisterClass(BaseScheduledJob, 'EvaluateSampledAgentRunsDriver')
export class EvaluateSampledAgentRunsDriver extends BaseScheduledJob {
    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const provider = Metadata.Provider; // global-provider-ok: scheduled maintenance sweep is a server-global task
        if (!(provider instanceof DatabaseProviderBase)) {
            return { Success: false, ErrorMessage: 'Evaluate Sampled Agent Runs: no database provider available' };
        }
        void context.heartbeat?.();

        // Keep the scheduler lease alive across long sequential LLM rubric evaluations (100 runs can exceed the 10-minute default lease).
        const LEASE_HEARTBEAT_INTERVAL_MS = 120_000; // 2-minute lease renewal interval well below 10-minute scheduler lease
        const heartbeatTimer = context.heartbeat
            ? setInterval(() => {
                  void context.heartbeat?.();
              }, LEASE_HEARTBEAT_INTERVAL_MS)
            : null;
        heartbeatTimer?.unref?.();

        let execResult: Awaited<ReturnType<typeof RunSampledAgentEvalTriageWorkflow>>;
        try {
            execResult = await RunSampledAgentEvalTriageWorkflow({
                Provider: provider,
                ContextUser: context.ContextUser,
                OnUnseededFallback: async () => {
                    const engine = ProviderRubricEngine(provider, context.ContextUser);
                    const job = ProductionSamplingJob(ProviderProductionCatalog(provider, context.ContextUser), {
                        EvaluateRecord: async (input) => {
                            void context.heartbeat?.();
                            await engine.EvaluateRecord(input);
                        },
                    });
                    const chosen = await job.Run();
                    return {
                        EvaluatedCount: chosen.length - job.Failures.length,
                        SamplingFailureCount: job.Failures.length,
                        AlertCount: 0,
                        CriticalGateFailureCount: 0,
                        RegressionDetected: job.Failures.length > 0,
                        EvalTriageFinalized: true,
                        OverallSuccess: job.Failures.length === 0,
                    };
                },
            });
        } finally {
            if (heartbeatTimer) {
                clearInterval(heartbeatTimer);
            }
        }

        const payload = execResult.Payload ?? execResult.FallbackResult;
        const evaluated = typeof payload?.EvaluatedCount === 'number' ? payload.EvaluatedCount : 0;
        const alertCount = typeof payload?.AlertCount === 'number' ? payload.AlertCount : 0;
        const criticalGates = typeof payload?.CriticalGateFailureCount === 'number' ? payload.CriticalGateFailureCount : 0;
        const regressionDetected = payload?.RegressionDetected === true;

        if (execResult.DisabledBySetting) {
            return {
                Success: true,
                Details: { Evaluated: 0, AlertCount: 0, RegressionDetected: false, DisabledBySetting: true },
            };
        }
        if (execResult.IsMisconfigured || !execResult.Success) {
            return {
                Success: false,
                ErrorMessage: execResult.ErrorMessage ?? 'Evaluate Sampled Agent Runs workflow failed',
                Details: { Evaluated: evaluated, AlertCount: alertCount, RegressionDetected: regressionDetected },
            };
        }

        const blocked =
            payload?.SamplingBlocked === true ||
            payload?.DriftCheckBlocked === true ||
            payload?.TriageBlocked === true;
        const isCanonical =
            (execResult.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_SAMPLED_EVAL_TRIAGE_WORKFLOW_NAME.toLowerCase();
        if (blocked || (isCanonical && payload?.EvalTriageFinalized !== true)) {
            return {
                Success: false,
                ErrorMessage: blocked
                    ? 'Evaluate Sampled Agent Runs workflow halted on a blocked stage'
                    : 'Evaluate Sampled Agent Runs workflow ended without finalizing',
                Details: { Evaluated: evaluated, AlertCount: alertCount, RegressionDetected: regressionDetected },
            };
        }

        return {
            Success: payload?.OverallSuccess !== false,
            Details: {
                Evaluated: evaluated,
                AlertCount: alertCount,
                CriticalGateFailureCount: criticalGates,
                RegressionDetected: regressionDetected,
            },
        };
    }

    public ValidateConfiguration(_schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    public FormatNotification(context: ScheduledJobExecutionContext, result: ScheduledJobResult): NotificationContent {
        const evaluated = (result.Details?.['Evaluated'] as number) ?? 0;
        const alertCount = (result.Details?.['AlertCount'] as number) ?? 0;
        const regressionDetected = Boolean(result.Details?.['RegressionDetected']);
        if (!result.Success) {
            return {
                Subject: `Evaluate Sampled Agent Runs failed: ${context.Schedule.Name}`,
                Body: `The job "${context.Schedule.Name}" failed.\n\nError: ${result.ErrorMessage ?? 'unknown'}`,
                Priority: 'High',
                Metadata: { Evaluated: evaluated, AlertCount: alertCount, RegressionDetected: regressionDetected },
            };
        }
        return {
            Subject: regressionDetected
                ? `Evaluate Sampled Agent Runs: ${evaluated} evaluated, ${alertCount} regression alert(s)`
                : `Evaluate Sampled Agent Runs: ${evaluated} run(s) evaluated`,
            Body: `The job "${context.Schedule.Name}" evaluated ${evaluated} sampled agent run(s) (driftAlerts=${alertCount}, regressionDetected=${regressionDetected}).`,
            Priority: regressionDetected ? 'High' : 'Normal',
            Metadata: { Evaluated: evaluated, AlertCount: alertCount, RegressionDetected: regressionDetected },
        };
    }
}
