import { describe, expect, it } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseSectionSummarizer,
    DEFAULT_MAX_SECTION_INPUT_CHARACTERS,
    DEFAULT_MAX_SECTION_SUMMARY_WORDS,
    DEFAULT_MIN_SECTION_CHARACTERS,
    DEFAULT_SECTION_SUMMARIZER_KEY,
    DEFAULT_SECTION_SUMMARY_PROMPT_NAME,
    ResolveSectionSummaryConfig,
    type SectionSummaryRequest,
    type SectionSummaryResult,
} from '../outline/BaseSectionSummarizer.js';

@RegisterClass(BaseSectionSummarizer, 'TestEchoSummarizer')
class TestEchoSummarizer extends BaseSectionSummarizer {
    public readonly Key = 'TestEchoSummarizer';
    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        return { Summary: `Echo: ${request.HeadingPath}`, PromptRunID: null };
    }
}
void TestEchoSummarizer;

describe('BaseSectionSummarizer.Resolve', () => {
    it('resolves a registered summarizer by key and returns null for an unknown key', () => {
        const resolved = BaseSectionSummarizer.Resolve('TestEchoSummarizer');
        expect(resolved).toBeInstanceOf(TestEchoSummarizer);
        expect(resolved?.Key).toBe('TestEchoSummarizer');
        expect(BaseSectionSummarizer.Resolve('NoSuchSummarizer')).toBeNull();
    });
});

describe('ResolveSectionSummaryConfig', () => {
    it('returns opt-out defaults when no layer configures SectionSummaries', () => {
        expect(ResolveSectionSummaryConfig(undefined, {})).toEqual({
            Enabled: false,
            SummarizerKey: DEFAULT_SECTION_SUMMARIZER_KEY,
            PromptName: DEFAULT_SECTION_SUMMARY_PROMPT_NAME,
            AIConfigurationID: null,
            MinSectionCharacters: DEFAULT_MIN_SECTION_CHARACTERS,
            MaxInputCharacters: DEFAULT_MAX_SECTION_INPUT_CHARACTERS,
            MaxWords: DEFAULT_MAX_SECTION_SUMMARY_WORDS,
        });
    });

    it('never enables section summaries from an unrelated top-level Enabled flag', () => {
        const resolved = ResolveSectionSummaryConfig({ Enabled: true });
        expect(resolved.Enabled).toBe(false);
    });

    it('layers lower-to-higher precedence across type, source, and run configurations', () => {
        const typeCfg = {
            SectionSummaries: {
                Enabled: true,
                SummarizerKey: 'TypeSummarizer',
                PromptName: 'Type Prompt',
                AIConfigurationID: '11111111-1111-1111-1111-111111111111',
                MinSectionCharacters: 300,
                MaxInputCharacters: 8000,
                MaxWords: 45,
            },
        };
        const sourceCfg = {
            SectionSummaries: {
                SummarizerKey: 'SourceSummarizer',
                MinSectionCharacters: 200,
            },
        };
        const runCfg = {
            MaxWords: 30,
            SectionSummaries: {
                PromptName: 'Run Prompt',
                AIConfigurationID: null,
            },
        };

        expect(ResolveSectionSummaryConfig(typeCfg, sourceCfg, runCfg)).toEqual({
            Enabled: true,
            SummarizerKey: 'SourceSummarizer',
            PromptName: 'Run Prompt',
            AIConfigurationID: null,
            MinSectionCharacters: 200,
            MaxInputCharacters: 8000,
            MaxWords: 30,
        });
    });

    it('allows a higher layer to explicitly disable SectionSummaries', () => {
        const resolved = ResolveSectionSummaryConfig(
            { SectionSummaries: { Enabled: true } },
            { SectionSummaries: { Enabled: false } },
        );
        expect(resolved.Enabled).toBe(false);
    });

    it('ignores invalid numeric bounds and blank strings while allowing MinSectionCharacters: 0', () => {
        const resolved = ResolveSectionSummaryConfig({
            SectionSummaries: {
                SummarizerKey: '   ',
                PromptName: '',
                MinSectionCharacters: 0,
                MaxInputCharacters: 0,
                MaxWords: -5,
            },
        });
        expect(resolved.SummarizerKey).toBe(DEFAULT_SECTION_SUMMARIZER_KEY);
        expect(resolved.PromptName).toBe(DEFAULT_SECTION_SUMMARY_PROMPT_NAME);
        expect(resolved.MinSectionCharacters).toBe(0);
        expect(resolved.MaxInputCharacters).toBe(DEFAULT_MAX_SECTION_INPUT_CHARACTERS);
        expect(resolved.MaxWords).toBe(DEFAULT_MAX_SECTION_SUMMARY_WORDS);
    });
});
