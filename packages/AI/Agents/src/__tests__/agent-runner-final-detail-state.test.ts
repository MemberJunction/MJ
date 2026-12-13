/**
 * The status and message an agent's reply detail ends with, from the run result.
 *
 * A run the user stopped used to land as `Status='Error'` with the cancellation text, so a
 * deliberate stop rendered as a red failure. It now ends Complete with a "stopped" message;
 * every other outcome keeps its long-standing mapping. Pure function, no DB.
 */
import { describe, it, expect, vi } from 'vitest';
import type { ExecuteAgentResult, RunawayPauseReason } from '@memberjunction/ai-core-plus';

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { get Instance() { return { Config: async () => undefined, AgentTypes: [] }; } },
}));

import { AgentRunner } from '../AgentRunner';

type RunShape = {
    Status?: string;
    CancellationReason?: string | null;
    ErrorMessage?: string | null;
    Message?: string | null;
    RunawayCheckpoint?: { PauseReason?: RunawayPauseReason };
};

function result(
    success: boolean,
    run: RunShape | undefined,
    extra: Partial<Pick<ExecuteAgentResult, 'paused' | 'pausedReason' | 'runawayCheckpoint'>> = {}
): ExecuteAgentResult {
    return { success, agentRun: run, ...extra } as unknown as ExecuteAgentResult;
}

describe('AgentRunner.ResolveFinalDetailState', () => {
    it('a user-stopped run ends Complete with a stopped message, not Error', () => {
        const state = AgentRunner.ResolveFinalDetailState(result(false, {
            Status: 'Cancelled', CancellationReason: 'User Request', ErrorMessage: 'Cancelled by user request',
        }));
        expect(state).toEqual({ Status: 'Complete', Message: 'Stopped by user' });
    });

    it('a run cancelled for another reason ends Complete and names the reason', () => {
        const state = AgentRunner.ResolveFinalDetailState(result(false, {
            Status: 'Cancelled', CancellationReason: 'Timeout', ErrorMessage: "Agent 'X' exceeded maxExecutionTimeMs (10ms)",
        }));
        expect(state.Status).toBe('Complete');
        expect(state.Message).toBe("Stopped: Agent 'X' exceeded maxExecutionTimeMs (10ms)");
    });

    it('a successful run keeps its own message, or Completed when it wrote none', () => {
        expect(AgentRunner.ResolveFinalDetailState(result(true, { Status: 'Completed', Message: 'Here you go' })))
            .toEqual({ Status: 'Complete', Message: 'Here you go' });
        expect(AgentRunner.ResolveFinalDetailState(result(true, { Status: 'Completed', Message: null })))
            .toEqual({ Status: 'Complete', Message: '✅ Completed' });
    });

    it('a failed run ends Error with its error message, or Failed when it has none', () => {
        expect(AgentRunner.ResolveFinalDetailState(result(false, { Status: 'Failed', ErrorMessage: 'boom' })))
            .toEqual({ Status: 'Error', Message: 'boom' });
        expect(AgentRunner.ResolveFinalDetailState(result(false, undefined)))
            .toEqual({ Status: 'Error', Message: '❌ Failed' });
    });

    it('renders a friendly plain-English chat message for ProgressStalled and FastJudgeStalled without leaking raw telemetry', () => {
        const rawTelemetry = 'Progress Stalled (score=0.159, records=0, tasksClosed=0, distinctRatio=0.50, repeatSim=0.16, tokensPerUnit=119716)';
        const run: RunShape = { Status: 'Paused', Message: rawTelemetry };

        const stalledState = AgentRunner.ResolveFinalDetailState(
            result(false, run, { paused: true, pausedReason: 'ProgressStalled' })
        );
        expect(stalledState.Status).toBe('Complete');
        expect(stalledState.Message).not.toContain('score=');
        expect(stalledState.Message).not.toContain('distinctRatio=');
        expect(stalledState.Message).not.toContain('tokensPerUnit=');
        expect(stalledState.Message).not.toContain('Progress Stalled');
        expect(stalledState.Message.toLowerCase()).toContain('paused');
        // Raw diagnostic string stays untouched on AIAgentRun.Message
        expect(run.Message).toBe(rawTelemetry);

        const judgeState = AgentRunner.ResolveFinalDetailState(
            result(false, { Status: 'Paused', Message: 'Fast judge detected stall' }, { paused: true, pausedReason: 'FastJudgeStalled' })
        );
        expect(judgeState.Status).toBe('Complete');
        expect(judgeState.Message).toBe(stalledState.Message);
    });

    it('renders friendly plain-English chat messages for BudgetExceeded and other runaway pause reasons', () => {
        const budgetState = AgentRunner.ResolveFinalDetailState(
            result(false, { Status: 'Paused', Message: 'Budget exceeded: RunCostUsd 5.01 > 5.00' }, { paused: true, pausedReason: 'BudgetExceeded' })
        );
        expect(budgetState.Status).toBe('Complete');
        expect(budgetState.Message).not.toContain('RunCostUsd');
        expect(budgetState.Message.toLowerCase()).toContain('limit');

        const stuckState = AgentRunner.ResolveFinalDetailState(
            result(false, { Status: 'Paused', Message: 'Stuck tool call loop' }, { paused: true, pausedReason: 'StuckToolCallLoop' })
        );
        expect(stuckState.Status).toBe('Complete');
        expect(stuckState.Message.toLowerCase()).toContain('paused');

        const manualState = AgentRunner.ResolveFinalDetailState(
            result(false, { Status: 'Paused', Message: 'Manual pause requested' }, { paused: true, pausedReason: 'ManualPause' })
        );
        expect(manualState.Status).toBe('Complete');
        expect(manualState.Message.toLowerCase()).toContain('paused');
    });

    it('still scrubs raw telemetry strings when pausedReason is absent, while preserving human-authored pause prompts', () => {
        const telemetryOnly = AgentRunner.ResolveFinalDetailState(
            result(false, {
                Status: 'Paused',
                Message: 'Progress Stalled (score=0.118, records=0, tasksClosed=0, distinctRatio=0.33, repeatSim=0.50, tokensPerUnit=Inf)',
            })
        );
        expect(telemetryOnly.Status).toBe('Complete');
        expect(telemetryOnly.Message).not.toContain('score=');
        expect(telemetryOnly.Message).not.toContain('Progress Stalled');

        const humanPrompt = AgentRunner.ResolveFinalDetailState(
            result(false, { Status: 'Paused', Message: 'Approve the deployment plan?' })
        );
        expect(humanPrompt).toEqual({ Status: 'Complete', Message: 'Approve the deployment plan?' });
    });
});
