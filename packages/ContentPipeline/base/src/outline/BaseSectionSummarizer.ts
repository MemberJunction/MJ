/**
 * @fileoverview Section summarization contract and layered configuration resolution.
 *
 * The Section Summary stage does not call a model directly. It delegates to a registered
 * {@link BaseSectionSummarizer}, resolved through the pipeline's configuration cascade, so a
 * deployment can swap the built-in `ManagedPrompt` driver for a custom prompt, local model, or
 * external summarizer without replacing the stage.
 *
 * Client- and server-safe: nothing here touches a database.
 *
 * @module @memberjunction/content-pipeline-base
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsPlainObject } from '@memberjunction/global';
import { ResolveRegistered } from '../ResolveRegistered.js';

/** The default registered summarizer key. */
export const DEFAULT_SECTION_SUMMARIZER_KEY = 'ManagedPrompt';

/** The default managed prompt name executed by the `ManagedPrompt` summarizer. */
export const DEFAULT_SECTION_SUMMARY_PROMPT_NAME = 'Content Section Summary';

/** Sections shorter than this are skipped without a model call. */
export const DEFAULT_MIN_SECTION_CHARACTERS = 400; // A paragraph or two; the outline preview already shows anything shorter whole

/** Maximum characters of a section's text handed to the summarizer. */
export const DEFAULT_MAX_SECTION_INPUT_CHARACTERS = 12000; // About 3k tokens: enough for a long section on a cheap model, with bounded cost per call

/** Target word budget for each generated section summary. */
export const DEFAULT_MAX_SECTION_SUMMARY_WORDS = 60; // One to three sentences; an outline of 100 sections stays readable

/** What a section summarizer is given for one document section. */
export interface SectionSummaryRequest {
    /** The document's name, for context. */
    DocumentName: string;
    /** Headings from the top of the document down to this section (e.g. `Policies > Retention`). */
    HeadingPath: string;
    /** The section's page span (`"4"` or `"4-6"`), when known. */
    PageRange: string | null;
    /** The section's own text, already capped to the configured input budget. */
    SectionText: string;
    /** Word budget for the summary. */
    MaxWords: number;
    /** Optional managed prompt name overriding {@link DEFAULT_SECTION_SUMMARY_PROMPT_NAME}. */
    PromptName?: string;
    /** Optional `MJ: AI Configurations` ID selecting the model tier for summarization. */
    AIConfigurationID?: string | null;
    /** The Content Source owning the document, when known. */
    ContentSourceID?: string | null;
    /** Optional stage/run configuration from `StageContext.Configuration`. */
    Configuration?: Readonly<Record<string, unknown>>;
    /** The acting user. */
    ContextUser: UserInfo;
    /** The provider to read through. */
    Provider: IMetadataProvider;
    /** Fires when the run is asked to stop. */
    Signal: AbortSignal;
}

/** A summary of one section, or `null` when the section had nothing worth summarizing. */
export interface SectionSummaryResult {
    /** The cleaned summary text, or `null` when nothing was worth summarizing. */
    Summary: string | null;
    /** The `MJ: AI Prompt Runs` ID that produced this summary, when backed by a prompt. */
    PromptRunID: string | null;
    /** What the call cost in USD, when known. */
    CostUSD?: number;
    /** Anything else the driver wants carried forward, under its own keys. */
    Extensions?: Record<string, unknown>;
}

/** Partial section-summary settings accepted at any configuration layer (`SectionSummaries` object). */
export interface SectionSummaryConfig {
    /** Opt-in switch: when `true`, `SegmentStage` marks headed chunks `SummaryStatus = 'Pending'`. Default `false`. */
    Enabled?: boolean;
    /** Registered {@link BaseSectionSummarizer} key. Default `'ManagedPrompt'`. */
    SummarizerKey?: string;
    /** Managed `MJ: AI Prompts` name for the default summarizer. Default `'Content Section Summary'`. */
    PromptName?: string;
    /** Optional `MJ: AI Configurations` ID selecting the model tier. */
    AIConfigurationID?: string | null;
    /** Sections shorter than this many characters are skipped. Default 400. */
    MinSectionCharacters?: number;
    /** Maximum section characters handed to the summarizer. Default 12000. */
    MaxInputCharacters?: number;
    /** Target word budget for each summary. Default 60. */
    MaxWords?: number;
}

/** Fully resolved section-summary settings with defaults applied. */
export interface ResolvedSectionSummaryConfig {
    readonly Enabled: boolean;
    readonly SummarizerKey: string;
    readonly PromptName: string;
    readonly AIConfigurationID: string | null;
    readonly MinSectionCharacters: number;
    readonly MaxInputCharacters: number;
    readonly MaxWords: number;
}

/**
 * Resolves section-summary settings across configuration layers ordered **lowest to highest**
 * precedence (for example: `ContentSourceType.Configuration` → `ContentType.Configuration` →
 * `ContentSource.Settings` → `ContentSource.Configuration` → Run `Configuration`).
 *
 * Each layer may place settings under a nested `SectionSummaries` object; flat top-level keys
 * (`SummarizerKey`, `PromptName`, `AIConfigurationID`, `MinSectionCharacters`, `MaxInputCharacters`,
 * `MaxWords`) are also read as a fallback within the same layer so Record Process `Options` stay
 * ergonomic. `Enabled` is read strictly from `SectionSummaries.Enabled` so an unrelated top-level
 * `Enabled` flag can never accidentally opt a source into summarization.
 */
export function ResolveSectionSummaryConfig(
    ...configurations: Array<Readonly<Record<string, unknown>> | undefined>
): ResolvedSectionSummaryConfig {
    let enabled = false;
    let summarizerKey = DEFAULT_SECTION_SUMMARIZER_KEY;
    let promptName = DEFAULT_SECTION_SUMMARY_PROMPT_NAME;
    let aiConfigurationID: string | null = null;
    let minSectionCharacters = DEFAULT_MIN_SECTION_CHARACTERS;
    let maxInputCharacters = DEFAULT_MAX_SECTION_INPUT_CHARACTERS;
    let maxWords = DEFAULT_MAX_SECTION_SUMMARY_WORDS;

    for (const layer of configurations) {
        if (!IsPlainObject(layer)) {
            continue;
        }
        const nested = IsPlainObject(layer.SectionSummaries)
            ? (layer.SectionSummaries as Record<string, unknown>)
            : undefined;

        if (nested && typeof nested.Enabled === 'boolean') {
            enabled = nested.Enabled;
        }

        const rawKey = nonEmptyString(nested?.SummarizerKey) ?? nonEmptyString(layer.SummarizerKey);
        if (rawKey) {
            summarizerKey = rawKey;
        }

        const rawPrompt = nonEmptyString(nested?.PromptName) ?? nonEmptyString(layer.PromptName);
        if (rawPrompt) {
            promptName = rawPrompt;
        }

        const nestedAIConfig = readNullableString(nested, 'AIConfigurationID');
        const rawAIConfig = nestedAIConfig !== undefined ? nestedAIConfig : readNullableString(layer, 'AIConfigurationID');
        if (rawAIConfig !== undefined) {
            aiConfigurationID = rawAIConfig;
        }

        const rawMin = nonNegativeNumber(nested?.MinSectionCharacters) ?? nonNegativeNumber(layer.MinSectionCharacters);
        if (rawMin !== undefined) {
            minSectionCharacters = rawMin;
        }

        const rawMaxInput = positiveNumber(nested?.MaxInputCharacters) ?? positiveNumber(layer.MaxInputCharacters);
        if (rawMaxInput !== undefined) {
            maxInputCharacters = rawMaxInput;
        }

        const rawMaxWords = positiveNumber(nested?.MaxWords) ?? positiveNumber(layer.MaxWords);
        if (rawMaxWords !== undefined) {
            maxWords = rawMaxWords;
        }
    }

    return {
        Enabled: enabled,
        SummarizerKey: summarizerKey,
        PromptName: promptName,
        AIConfigurationID: aiConfigurationID,
        MinSectionCharacters: minSectionCharacters,
        MaxInputCharacters: maxInputCharacters,
        MaxWords: maxWords,
    };
}

/**
 * A registered driver that writes a short summary of one document section.
 *
 * @example
 * ```ts
 * @RegisterClass(BaseSectionSummarizer, 'ManagedPrompt')
 * export class ManagedPromptSectionSummarizer extends BaseSectionSummarizer {
 *     public readonly Key = 'ManagedPrompt';
 *     public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> { ... }
 * }
 * ```
 */
export abstract class BaseSectionSummarizer {
    /** The registration key. Must match the key passed to `@RegisterClass`. */
    public abstract readonly Key: string;

    /** Summarize one document section. */
    public abstract Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult>;

    /** Resolve a registered summarizer by key, returning null rather than a hollow base instance. */
    public static Resolve(key: string): BaseSectionSummarizer | null {
        return ResolveRegistered<BaseSectionSummarizer>(BaseSectionSummarizer, key);
    }
}

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Reads an explicit string or `null` when present on an object; returns `undefined` if absent or blank. */
function readNullableString(obj: Readonly<Record<string, unknown>> | undefined, key: string): string | null | undefined {
    if (!obj || !Object.hasOwn(obj, key)) {
        return undefined;
    }
    const value = obj[key];
    if (value === null) {
        return null;
    }
    return nonEmptyString(value);
}

function nonNegativeNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function positiveNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
