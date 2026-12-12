/**
 * @fileoverview Summarizes one document section with the `Content Section Summary` managed prompt.
 *
 * The {@link SectionSummaryStage} calls an {@link ISectionSummarizer}; this is the default. Tests and
 * deployments that want a different model path implement the interface instead.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { TransientStageError } from '@memberjunction/content-pipeline-base';
import { ExtractPromptRunCostUSD } from './ManagedPromptConceptSynthesizer.js';

/** The managed prompt this summarizer runs. */
export const SECTION_SUMMARY_PROMPT_NAME = 'Content Section Summary';

/** What the model replies when a section has nothing worth summarizing. */
export const NO_SUMMARY_SENTINEL = 'NONE';

/** What to summarize. */
export interface SectionSummaryRequest {
    /** The document's name, for context. */
    DocumentName: string;
    /** Headings from the top of the document down to this section. */
    HeadingPath: string;
    /** The section's pages ("4" or "4-6"), when known. */
    PageRange: string | null;
    /** The section's own text. */
    SectionText: string;
    /** Word budget for the summary. */
    MaxWords: number;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    Signal: AbortSignal;
}

/** A summary, or null when the section had nothing to summarize. */
export interface SectionSummaryResult {
    Summary: string | null;
    /** The `MJ: AI Prompt Runs` row, for audit. */
    PromptRunID: string | null;
    /** What the call cost, when known. */
    CostUSD?: number;
}

/** Writes a summary of one section. */
export interface ISectionSummarizer {
    Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult>;
}

/** Runs the `Content Section Summary` prompt. */
export class ManagedPromptSectionSummarizer implements ISectionSummarizer {
    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        const engine = AIEngine.Instance;
        await engine.Config(false, request.ContextUser, request.Provider);
        const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === SECTION_SUMMARY_PROMPT_NAME.toLowerCase());
        if (!prompt || prompt.Status !== 'Active') {
            throw new Error(`The '${SECTION_SUMMARY_PROMPT_NAME}' prompt is missing or not Active. Push metadata/prompts to install it.`);
        }
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.contextUser = request.ContextUser;
        params.cancellationToken = request.Signal;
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
            throw new TransientStageError(`Section summary prompt threw: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        if (typeof runner.FlushPendingSaves === 'function') {
            await runner.FlushPendingSaves();
        }
        const promptRunID = result.promptRun?.ID ?? null;
        const cost = result.promptRun ? ExtractPromptRunCostUSD(result.promptRun) : undefined;
        if (!result.success) {
            throw new TransientStageError(`Section summary prompt failed: ${result.errorMessage ?? 'no error details'}`);
        }
        return { Summary: CleanSectionSummary(result.rawResult ?? String(result.result ?? '')), PromptRunID: promptRunID, ...(cost !== undefined ? { CostUSD: cost } : {}) };
    }
}

/**
 * Tidy a model's summary: strip quotes and Markdown emphasis, collapse whitespace, and turn the
 * {@link NO_SUMMARY_SENTINEL} reply (or an empty one) into null.
 */
export function CleanSectionSummary(raw: string): string | null {
    const text = raw
        .replace(/^\s*["'`]+|["'`]+\s*$/g, '')
        .replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length === 0 || text.toUpperCase() === NO_SUMMARY_SENTINEL) {
        return null;
    }
    return text;
}
