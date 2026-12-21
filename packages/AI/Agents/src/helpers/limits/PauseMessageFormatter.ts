/**
 * @fileoverview User-facing plain-English formatting for paused agent runs.
 *
 * Keeps raw runaway-governance telemetry (e.g. `Progress Stalled (score=0.159, distinctRatio=0.50, ...)`)
 * in `AIAgentRun.Message`, checkpoint summaries, and server logs while giving chat UIs a warm,
 * actionable message for end users.
 *
 * @module @memberjunction/ai-agents
 */

import type { ExecuteAgentResult, RunawayPauseReason } from '@memberjunction/ai-core-plus';

/**
 * Formats a paused agent run into a plain-English chat message for end users.
 * Custom human-authored pause prompts (such as plan or workflow approval questions) are preserved.
 */
export function FormatUserFacingPauseMessage(agentResult: ExecuteAgentResult): string {
    const run = agentResult.agentRun;
    const pauseReason: RunawayPauseReason | undefined =
        agentResult.pausedReason ??
        agentResult.runawayCheckpoint?.PauseReason ??
        run?.RunawayCheckpoint?.PauseReason;

    if (pauseReason) {
        return messageForRunawayPauseReason(pauseReason);
    }

    const rawMessage = run?.Message?.trim() ?? '';
    if (rawMessage.length > 0) {
        if (isRunawayTelemetryMessage(rawMessage)) {
            return /\bbudget\b/i.test(rawMessage)
                ? messageForRunawayPauseReason('BudgetExceeded')
                : messageForRunawayPauseReason('ProgressStalled');
        }
        return rawMessage;
    }

    return 'Paused awaiting human approval';
}

function messageForRunawayPauseReason(reason: RunawayPauseReason): string {
    switch (reason) {
        case 'ProgressStalled':
        case 'FastJudgeStalled':
            return "I hit a snag making progress on this step and paused so I wouldn't keep spinning. Want me to try again or take a different approach?";
        case 'StuckToolCallLoop':
            return "I ran into a repeating tool error on this step and paused so I wouldn't keep looping. Want me to try again or take a different approach?";
        case 'ReadOnlySpiral':
            return 'I paused after spending several steps gathering information without moving forward. Want me to summarize what I found so far or take a different approach?';
        case 'BudgetExceeded':
            return "I paused because this run reached its configured resource limit. Let me know if you'd like to approve continuing from where I left off.";
        case 'LedgerUnavailable':
            return "I paused temporarily because I couldn't verify the usage limit right now. Please try resuming in a moment.";
        case 'ManualPause':
            return "I've paused this run as requested. Let me know whenever you're ready for me to pick back up.";
        default:
            return 'Paused awaiting human approval';
    }
}

function isRunawayTelemetryMessage(message: string): boolean {
    return (
        /^Progress Stalled\s*\(/i.test(message) ||
        /^Fast judge\b/i.test(message) ||
        /^Budget exceeded\b/i.test(message) ||
        /^Repeating identical error across \d+/i.test(message) ||
        /^Zero payload delta across \d+/i.test(message) ||
        /^High step duplication \(/i.test(message) ||
        /\b(?:score|distinctRatio|repeatSim|tokensPerUnit)=/i.test(message)
    );
}
