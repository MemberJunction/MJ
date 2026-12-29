/**
 * @fileoverview Default {@link BaseSectionSummarizer} (`ManagedPrompt`): summarizes one document
 * section with MJ's `Content Section Summary` managed prompt (or a configured prompt name / AI
 * configuration tier).
 *
 * @module @memberjunction/content-pipeline
 */

import { RegisterClass } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    BaseSectionSummarizer,
    FatalStageError,
    SectionSummaryRequest,
    SectionSummaryResult,
    TransientStageError,
} from '@memberjunction/content-pipeline-base';
import { ExtractPromptRunCostUSD } from './ManagedPromptConceptSynthesizer.js';

/** The default section summarizer registration key. */
export const MANAGED_PROMPT_SECTION_SUMMARIZER = 'ManagedPrompt';

/** The managed prompt this summarizer runs by default. */
export const SECTION_SUMMARY_PROMPT_NAME = 'Content Section Summary';

/** What the model replies when a section has nothing worth summarizing. */
export const NO_SUMMARY_SENTINEL = 'NONE';

/**
 * The default {@link BaseSectionSummarizer}: runs MJ's managed `Content Section Summary` prompt
 * (or the prompt named by `request.PromptName`) via `AIPromptRunner`.
 */
@RegisterClass(BaseSectionSummarizer, MANAGED_PROMPT_SECTION_SUMMARIZER)
export class ManagedPromptSectionSummarizer extends BaseSectionSummarizer {
    public readonly Key = MANAGED_PROMPT_SECTION_SUMMARIZER;

    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        const promptName = request.PromptName?.trim() || SECTION_SUMMARY_PROMPT_NAME;
        const engine = AIEngine.Instance;
        await engine.Config(false, request.ContextUser, request.Provider);
        const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === promptName.toLowerCase());
        if (!prompt || prompt.Status !== 'Active') {
            throw new FatalStageError(
                `The '${promptName}' prompt is missing or not Active. Push metadata/prompts to install it.`,
            );
        }
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.contextUser = request.ContextUser;
        params.provider = request.Provider;
        params.cancellationToken = request.Signal;
        if (request.AIConfigurationID) {
            params.configurationId = request.AIConfigurationID;
        }
        params.data = {
            DocumentName: request.DocumentName,
            HeadingPath: request.HeadingPath,
            PageRange: request.PageRange ?? '',
            SectionText: request.SectionText,
            MaxWords: request.MaxWords,
        };
        const runner = new AIPromptRunner();
        let result;
        try {
            result = await runner.ExecutePrompt<string>(params);
        } catch (error) {
            throw new TransientStageError(
                `Section summary prompt '${promptName}' threw: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }
        if (typeof runner.FlushPendingSaves === 'function') {
            await runner.FlushPendingSaves();
        }
        const promptRunID = result.promptRun?.ID ?? null;
        const cost = result.promptRun ? ExtractPromptRunCostUSD(result.promptRun) : undefined;
        if (!result.success) {
            throw new TransientStageError(
                `Section summary prompt '${promptName}' failed: ${result.errorMessage ?? 'no error details'}`,
            );
        }
        return {
            Summary: CleanSectionSummary(result.rawResult ?? String(result.result ?? '')),
            PromptRunID: promptRunID,
            ...(cost !== undefined ? { CostUSD: cost } : {}),
        };
    }
}

/**
 * Tidy a model's summary: strip surrounding quotes and Markdown emphasis, collapse whitespace, and
 * turn the {@link NO_SUMMARY_SENTINEL} reply (or an empty one) into null.
 */
export function CleanSectionSummary(raw: string): string | null {
    const text = stripOuterQuotes(raw)
        .replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length === 0 || text.toUpperCase() === NO_SUMMARY_SENTINEL) {
        return null;
    }
    return text;
}

/** Linear-time trim of leading/trailing whitespace and quote characters (avoids regex backtracking). */
function stripOuterQuotes(value: string): string {
    const trimmed = value.trim();
    let start = 0;
    let end = trimmed.length;
    while (start < end && isQuoteChar(trimmed.charCodeAt(start))) {
        start++;
    }
    while (end > start && isQuoteChar(trimmed.charCodeAt(end - 1))) {
        end--;
    }
    return trimmed.slice(start, end);
}

function isQuoteChar(code: number): boolean {
    return code === 34 || code === 39 || code === 96; // " ' `
}
