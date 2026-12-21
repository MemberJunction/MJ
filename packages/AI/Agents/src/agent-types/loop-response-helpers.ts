/**
 * @fileoverview Focused response-shape guards for {@link LoopAgentType}.
 *
 * @module @memberjunction/ai-agents
 */

import type { AIPromptRunResult } from '@memberjunction/ai-core-plus';

/**
 * True when a prompt result carries no usable loop output — missing `result`, empty/whitespace text,
 * or an empty/validation-wrapper object when raw model output was blank.
 */
export function IsEmptyLoopPromptResult(promptResult: AIPromptRunResult): boolean {
    const result = promptResult.result;
    if (result == null) {
        return true;
    }
    if (typeof result === 'string') {
        return result.trim().length === 0;
    }
    if (typeof result === 'object' && !Array.isArray(result)) {
        const rawText = typeof promptResult.rawResult === 'string' ? promptResult.rawResult.trim() : '';
        const obj = result as Record<string, unknown>;
        if (Object.keys(obj).length === 0 && rawText.length === 0) {
            return true;
        }
        const hasLoopField =
            'taskComplete' in obj ||
            'nextStep' in obj ||
            'message' in obj ||
            'reasoning' in obj ||
            'payloadChangeRequest' in obj;
        if (!hasLoopField && 'validationResult' in obj && rawText.length === 0) {
            return true;
        }
    }
    return false;
}
