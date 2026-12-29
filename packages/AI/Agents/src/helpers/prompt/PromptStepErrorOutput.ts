/**
 * @fileoverview Serializes structured provider error info from a failed prompt result
 * into the `step.OutputData` payload so downstream diagnostics (e.g., `AgentEvalDriver`)
 * can classify infrastructure failures without scraping prose.
 *
 * @module @memberjunction/ai-agents
 */

import type { AIErrorInfo } from '@memberjunction/ai';
import type { AIPromptRunResult } from '@memberjunction/ai-core-plus';

/** Structured error metadata written to `step.OutputData.errorInfo` on prompt failure. */
export interface StepErrorInfoOutput {
    // case-violation-ok-legacy-back-compat: mirrors chatResult.errorInfo wire key persisted in step.OutputData JSON
    errorInfo: {
        // case-violation-ok-legacy-back-compat: mirrors AIErrorInfo.httpStatusCode field name
        httpStatusCode?: AIErrorInfo['httpStatusCode'];
        // case-violation-ok-legacy-back-compat: mirrors AIErrorInfo.errorType field name
        errorType?: AIErrorInfo['errorType'];
    };
}

/**
 * Extracts serializable structured error info from a failed prompt result, or `undefined`
 * when neither a finite `httpStatusCode` nor a non-empty `errorType` is present.
 */
export function BuildFailedPromptErrorOutput(promptResult: AIPromptRunResult): StepErrorInfoOutput | undefined {
    const rawErrorInfo = promptResult.chatResult?.errorInfo;
    if (!rawErrorInfo) {
        return undefined;
    }
    const httpStatusCode =
        typeof rawErrorInfo.httpStatusCode === 'number' && Number.isFinite(rawErrorInfo.httpStatusCode)
            ? rawErrorInfo.httpStatusCode
            : undefined;
    const errorType =
        typeof rawErrorInfo.errorType === 'string' && rawErrorInfo.errorType.trim().length > 0
            ? rawErrorInfo.errorType
            : undefined;
    if (httpStatusCode === undefined && errorType === undefined) {
        return undefined;
    }
    return {
        errorInfo: {
            ...(httpStatusCode !== undefined ? { httpStatusCode } : {}),
            ...(errorType !== undefined ? { errorType } : {}),
        },
    };
}
