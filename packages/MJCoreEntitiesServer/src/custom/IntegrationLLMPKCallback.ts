/**
 * LLM PK inference callback used by SoftPKClassifier's LLM tier.
 *
 * The classifier cascade is:
 *   universal-convention  →  naming-heuristic  →  statistical  →  LLM  →  none
 *
 * When the deterministic tiers all yield no confident nominee, this callback
 * gets called with the object name + field list (plus sample rows when
 * available) and returns the LLM's best guess of a primary-key field.  If
 * the LLM also can't identify one, the verdict comes back `none` and the
 * pipeline drops the IO (only for `MetadataSource='Discovered'`).
 *
 * Prompt governance: executes `Integration Primary Key Inference`
 * (`metadata/prompts/.integration-pk-inference-prompt.json`) through
 * `AIPromptRunner`, keeping the table fields and optional sample rows in the
 * user message and the schema-expert instructions in the governed system template.
 *
 * Model selection: highest-`PowerRank` active LanguageModel from AIEngine
 * passed via `AIPromptParams.override`.
 * API key: resolved via the central AIAPIKeys registry (`GetAIAPIKeyGlobal`).
 *
 * If AIEngine has no active language model, the prompt is missing, or the
 * model's driver has no API key, the callback returns `null` (skip the LLM tier)
 * — never a fabricated PK.
 */
import { LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import { GetAIAPIKeyGlobal } from '@memberjunction/ai';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type {
    LLMOneShotCallback,
    LLMPrompt,
    LLMResponse,
} from '@memberjunction/integration-pk-classifier';

/** Name of the governed `MJ: AI Prompts` record used by {@link BuildIntegrationLLMPKCallback}. */
export const INTEGRATION_PK_INFERENCE_PROMPT_NAME = 'Integration Primary Key Inference';

/** Category of the governed `MJ: AI Prompts` record used by {@link BuildIntegrationLLMPKCallback}. */
export const INTEGRATION_PK_INFERENCE_PROMPT_CATEGORY = 'MJ: System';

/** Builds the user-role message listing the table, fields, sample rows, and JSON contract. */
function formatUserMessage(prompt: LLMPrompt): string {
    const fieldLines = prompt.fields
        .map(
            (f) =>
                `  - ${f.name}` +
                `${f.type ? ` (${f.type})` : ''}` +
                `${f.length != null ? ` length=${f.length}` : ''}` +
                `${f.isUnique ? ' UNIQUE' : ''}`,
        )
        .join('\n');

    return (
        `Table: ${prompt.objectName}\n` +
        `Fields (${prompt.fields.length}):\n` +
        fieldLines +
        (prompt.sampleSnippet
            ? `\n\nSample rows (JSON, may be truncated):\n${prompt.sampleSnippet}`
            : '') +
        `\n\nReturn STRICT JSON ONLY with this exact shape:\n` +
        `{"nominee": "<field-name-or-null>", "confidence": <0..1>, "reason": "<one-line>"}`
    );
}

/** Validates and clamps the parsed LLM response against the table's known fields. */
function normalizePkResponse(
    parsedResult: Partial<LLMResponse> | undefined,
    rawResult: string | undefined,
    prompt: LLMPrompt,
): LLMResponse {
    let parsed: Partial<LLMResponse>;
    if (parsedResult && typeof parsedResult === 'object' && !Array.isArray(parsedResult)) {
        parsed = parsedResult;
    } else {
        if (!rawResult) {
            return { nominee: null, confidence: 0, reason: 'LLM returned no content.' };
        }
        parsed = JSON.parse(rawResult) as Partial<LLMResponse>;
    }

    const nominee =
        parsed.nominee && prompt.fields.some((f) => f.name === parsed.nominee)
            ? parsed.nominee
            : null;
    const confidence =
        typeof parsed.confidence === 'number'
            ? Math.max(0, Math.min(1, parsed.confidence))
            : 0;
    const reason = typeof parsed.reason === 'string' ? parsed.reason : 'LLM verdict.';
    return { nominee, confidence, reason };
}

/**
 * Builds an `LLMOneShotCallback` that runs the governed `Integration Primary Key Inference`
 * prompt via `AIPromptRunner` to infer a PK.
 * Returns `null` if AIEngine isn't loadable, the prompt is missing, no language model is active,
 * or no API key is registered — pipeline silently skips the LLM tier in that case.
 */
export async function BuildIntegrationLLMPKCallback(
    contextUser: UserInfo,
): Promise<LLMOneShotCallback | null> {
    try {
        await AIEngine.Instance.Config(false, contextUser);
    } catch (err) {
        LogError(`[IntegrationLLMPKCallback] AIEngine.Config failed; LLM PK tier disabled: ${err instanceof Error ? err.message : err}`);
        return null;
    }

    const promptEntity = (AIEngine.Instance.Prompts ?? []).find(
        (p) =>
            p.Name === INTEGRATION_PK_INFERENCE_PROMPT_NAME &&
            p.Category === INTEGRATION_PK_INFERENCE_PROMPT_CATEGORY,
    );
    if (!promptEntity) {
        LogStatus(
            `[IntegrationLLMPKCallback] Governed prompt "${INTEGRATION_PK_INFERENCE_PROMPT_NAME}" (${INTEGRATION_PK_INFERENCE_PROMPT_CATEGORY}) not found; LLM PK tier disabled.`,
        );
        return null;
    }

    const models = AIEngine.Instance.LanguageModels.filter((m) => m.IsActive === true);
    if (models.length === 0) {
        LogStatus(`[IntegrationLLMPKCallback] No active language model registered; LLM PK tier disabled.`);
        return null;
    }

    // Highest PowerRank wins (or first if rank not set).  The classifier doesn't
    // need a frontier model — a cheap, fast chat model is perfectly capable of
    // "given these field names + types, which is the PK?"  Sort descending so
    // priority-marked models surface first.
    const sorted = [...models].sort((a, b) => (b.PowerRank ?? 0) - (a.PowerRank ?? 0));
    const model = sorted[0];
    const driverClass = model.DriverClass;
    const apiName = model.APINameOrName;
    if (!driverClass) {
        LogStatus(`[IntegrationLLMPKCallback] Selected model "${model.Name}" has no DriverClass; LLM PK tier disabled.`);
        return null;
    }

    const apiKey = GetAIAPIKeyGlobal(driverClass);
    if (!apiKey) {
        LogStatus(`[IntegrationLLMPKCallback] No API key registered for driver "${driverClass}"; LLM PK tier disabled.`);
        return null;
    }

    LogStatus(`[IntegrationLLMPKCallback] LLM PK tier active using ${driverClass} / ${apiName}.`);

    return async function llmPKInference(prompt: LLMPrompt): Promise<LLMResponse> {
        const params = new AIPromptParams();
        params.prompt = promptEntity;
        params.contextUser = contextUser;
        params.apiKeys = [{ driverClass, apiKey }];
        params.override = { modelId: model.ID };
        params.data = {
            fieldCount: prompt.fields.length,
            hasSampleRows: Boolean(prompt.sampleSnippet),
        };
        params.conversationMessages = [{ role: 'user', content: formatUserMessage(prompt) }];
        params.templateMessageRole = 'system';
        params.templateAutoescape = false;
        params.additionalParameters = { temperature: 0.1 };

        try {
            const result = await new AIPromptRunner().ExecutePrompt<Partial<LLMResponse>>(params);
            if (!result.success) {
                LogStatus(`[IntegrationLLMPKCallback] LLM call for "${prompt.objectName}" failed: ${result.errorMessage}`);
                return { nominee: null, confidence: 0, reason: `LLM call failed: ${result.errorMessage ?? 'unknown'}` };
            }
            return normalizePkResponse(result.result, result.rawResult, prompt);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogStatus(`[IntegrationLLMPKCallback] LLM call threw for "${prompt.objectName}": ${msg}`);
            return { nominee: null, confidence: 0, reason: `Exception during LLM inference: ${msg}` };
        }
    };
}

/** @deprecated Use {@link BuildIntegrationLLMPKCallback}. */
export async function buildIntegrationLLMPKCallback(
    contextUser: UserInfo,
): Promise<LLMOneShotCallback | null> {
    return BuildIntegrationLLMPKCallback(contextUser);
}
