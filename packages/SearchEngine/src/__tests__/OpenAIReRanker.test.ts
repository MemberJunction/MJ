/**
 * Tests for OpenAIReRanker (P2D.4). Mocks AIEngine and AIPromptRunner so the test runs without a key.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import nunjucks from 'nunjucks';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
    mockGetAIAPIKey,
    mockConfig,
    mockExecutePrompt,
    mockPrompts,
    mockModels,
} = vi.hoisted(() => ({
    mockGetAIAPIKey: vi.fn(),
    mockConfig: vi.fn(async () => undefined),
    mockExecutePrompt: vi.fn(),
    mockPrompts: [] as Array<{ ID: string; Name: string; Category: string; TemplateText?: string }>,
    mockModels: [] as Array<{ ID: string; Name: string; APIName: string; AIModelType: string; IsActive: boolean }>,
}));

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/global');
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/ai', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/ai');
    return { ...actual, GetAIAPIKey: (...args: unknown[]) => mockGetAIAPIKey(...args) };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: mockConfig,
            get Prompts() { return mockPrompts; },
            get Models() { return mockModels; },
        },
    },
}));

vi.mock('@memberjunction/ai-prompts', () => ({
    AIPromptRunner: class {
        public ExecutePrompt = mockExecutePrompt;
    },
}));

import {
    OPENAI_RERANK_PROMPT_CATEGORY,
    OPENAI_RERANK_PROMPT_NAME,
    OpenAIReRanker,
} from '../rerankers/OpenAIReRanker';
import type { SearchResultItem } from '../generic/search.types';
import type { UserInfo } from '@memberjunction/core';
import type { AIPromptParams } from '@memberjunction/ai-core-plus';

function makeItem(id: string, snippet: string, score: number): SearchResultItem {
    return {
        ID: id,
        EntityName: 'E',
        RecordID: id,
        SourceType: 'vector',
        ResultType: 'entity-record',
        Title: id,
        Snippet: snippet,
        Score: score,
        ScoreBreakdown: { Vector: score },
        Tags: [],
        MatchedAt: new Date(),
    };
}

function promptResponse(
    scores: number[],
    options?: {
        promptTokens?: number;
        completionTokens?: number;
        cost?: number;
        costCurrency?: string;
        asRawOnly?: boolean;
    },
): Record<string, unknown> {
    const raw = JSON.stringify({ scores });
    return {
        success: true,
        result: options?.asRawOnly ? undefined : { scores },
        rawResult: raw,
        promptTokens: options?.promptTokens ?? 100,
        completionTokens: options?.completionTokens ?? 20,
        cost: options?.cost,
        costCurrency: options?.costCurrency,
    };
}

describe('OpenAIReRanker', () => {
    const fakeUser = { ID: 'u1' } as unknown as UserInfo;
    const defaultPrompt = {
        ID: '624EE91A-0D07-44B9-846C-255B47BFD19D',
        Name: OPENAI_RERANK_PROMPT_NAME,
        Category: OPENAI_RERANK_PROMPT_CATEGORY,
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockGetAIAPIKey.mockReturnValue('fake-openai-key');
        mockPrompts.splice(0, mockPrompts.length, defaultPrompt);
        mockModels.splice(
            0,
            mockModels.length,
            { ID: 'm-mini', Name: 'GPT 4o-mini', APIName: 'gpt-4o-mini', AIModelType: 'LLM', IsActive: true },
            { ID: 'm-4o', Name: 'GPT 4o', APIName: 'gpt-4o', AIModelType: 'LLM', IsActive: true },
        );
    });

    describe('contract surface', () => {
        it('exposes DriverClass="OpenAIReRanker", Name="OpenAI", Version="1"', () => {
            const rr = new OpenAIReRanker();
            expect(rr.DriverClass).toBe('OpenAIReRanker');
            expect(rr.Name).toBe('OpenAI');
            expect(rr.Version).toBe('1');
        });

        it('GetMaxResultCount = 1000', () => {
            expect(new OpenAIReRanker().GetMaxResultCount()).toBe(1000);
        });

        it('estimates cost using gpt-4o-mini pricing', () => {
            const rr = new OpenAIReRanker();
            // 100 docs → input 100*80+50=8050, output 100*8=800
            // gpt-4o-mini: input 0.000015 cents/token, output 0.00006 cents/token
            // 8050 * 0.000015 + 800 * 0.00006 = 0.120750 + 0.048 = 0.16875
            expect(rr.EstimateCostCents(100)).toBeCloseTo(0.16875, 5);
        });
    });

    describe('metadata and Nunjucks template', () => {
        it('ships valid metadata JSON with no sync blocks and matching name/category', () => {
            const metaPath = resolve(__dirname, '../../../../metadata/prompts/.search-openai-rerank-judge-prompt.json');
            const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Array<{
                fields: Record<string, unknown>;
                primaryKey: { ID: string };
                sync?: unknown;
                relatedEntities: Record<string, Array<{ primaryKey: { ID: string }; sync?: unknown }>>;
            }>;
            expect(parsed).toHaveLength(1);
            expect(parsed[0].fields['Name']).toBe(OPENAI_RERANK_PROMPT_NAME);
            expect(parsed[0].fields['CategoryID']).toBe(`@lookup:MJ: AI Prompt Categories.Name=${OPENAI_RERANK_PROMPT_CATEGORY}`);
            expect(parsed[0].primaryKey.ID).toBeTruthy();
            if (parsed[0].sync !== undefined) {
                const sync = parsed[0].sync as Record<string, unknown>;
                expect(typeof sync['lastModified']).toBe('string');
                expect(typeof sync['checksum']).toBe('string');
            }
            for (const pm of parsed[0].relatedEntities['MJ: AI Prompt Models']) {
                expect(pm.primaryKey.ID).toBeTruthy();
                if (pm.sync !== undefined) {
                    const sync = pm.sync as Record<string, unknown>;
                    expect(typeof sync['lastModified']).toBe('string');
                    expect(typeof sync['checksum']).toBe('string');
                }
            }
        });

        it('renders the Nunjucks template cleanly for single, multiple, and unspecified document counts', () => {
            const tplPath = resolve(__dirname, '../../../../metadata/prompts/templates/system/search-openai-rerank-judge.template.md');
            const tpl = readFileSync(tplPath, 'utf8');
            const env = new nunjucks.Environment(null, { autoescape: false });

            const single = env.renderString(tpl, { documentCount: 1 });
            expect(single).toContain('exactly 1 entry (one per input document)');
            expect(single).toContain('"scores"');

            const multiple = env.renderString(tpl, { documentCount: 5 });
            expect(multiple).toContain('exactly 5 entries (one per input document)');

            const unspecified = env.renderString(tpl, {});
            expect(unspecified).toContain('exactly one entry per input document');
        });
    });

    describe('ReRank via governed AIPromptRunner', () => {
        it('reorders candidates by judge scores and rewrites Score / ScoreBreakdown.ReRank', async () => {
            const a = makeItem('a', 'text a', 0.5);
            const b = makeItem('b', 'text b', 0.5);
            mockExecutePrompt.mockResolvedValue(promptResponse([0.2, 0.9]));

            const rr = new OpenAIReRanker();
            const result = await rr.ReRank('q', [a, b], 5, fakeUser);

            expect(result.map(r => r.RecordID)).toEqual(['b', 'a']);
            expect(result[0].Score).toBeCloseTo(0.9);
            expect(result[0].ScoreBreakdown.ReRank).toBeCloseTo(0.9);
        });

        it('respects topN by slicing after reordering and parses rawResult when result is unset', async () => {
            const items = [makeItem('a', '', 0), makeItem('b', '', 0), makeItem('c', '', 0)];
            mockExecutePrompt.mockResolvedValue(promptResponse([0.3, 0.7, 0.5], { asRawOnly: true }));

            const rr = new OpenAIReRanker();
            const result = await rr.ReRank('q', items, 2, fakeUser);

            expect(result.map(r => r.RecordID)).toEqual(['b', 'c']);
        });

        it('passes governed prompt, contextUser, apiKeys, user message, and temperature=0 to AIPromptRunner', async () => {
            mockExecutePrompt.mockResolvedValue(promptResponse([0.9]));
            const rr = new OpenAIReRanker();
            await rr.ReRank('plain user query', [makeItem('a', 'a-text', 0.5)], 5, fakeUser);

            expect(mockConfig).toHaveBeenCalledWith(false, fakeUser);
            expect(mockExecutePrompt).toHaveBeenCalledTimes(1);
            const params = mockExecutePrompt.mock.calls[0][0] as AIPromptParams;
            expect(params.prompt).toBe(defaultPrompt);
            expect(params.contextUser).toBe(fakeUser);
            expect(params.apiKeys).toEqual([{ driverClass: 'OpenAILLM', apiKey: 'fake-openai-key' }]);
            expect(params.templateMessageRole).toBe('system');
            expect(params.templateAutoescape).toBe(false);
            expect(params.data).toEqual({ documentCount: 1 });
            expect(params.additionalParameters).toEqual({ temperature: 0 });
            expect(params.conversationMessages?.[0]?.role).toBe('user');
            expect(params.conversationMessages?.[0]?.content).toContain('plain user query');
            expect(params.conversationMessages?.[0]?.content).toContain('[0]');
            expect(params.override).toBeUndefined();
        });

        it('prefers provider-reported USD cost converted to cents', async () => {
            mockExecutePrompt.mockResolvedValue(promptResponse([0.9], { cost: 0.0025, costCurrency: 'USD', promptTokens: 1000, completionTokens: 500 }));
            const rr = new OpenAIReRanker();
            const charges: number[] = [];
            rr.CostReporter = (c) => charges.push(c);

            await rr.ReRank('q', [makeItem('a', 'a', 0.5)], 5, fakeUser);

            expect(charges).toHaveLength(1);
            expect(charges[0]).toBeCloseTo(0.25, 6);
        });

        it('reports fallback cost using promptTokens + completionTokens when cost is absent', async () => {
            mockExecutePrompt.mockResolvedValue(promptResponse([0.9], { promptTokens: 1000, completionTokens: 500 }));
            const rr = new OpenAIReRanker();
            const charges: number[] = [];
            rr.CostReporter = (c) => charges.push(c);

            await rr.ReRank('q', [makeItem('a', 'a', 0.5)], 5, fakeUser);

            // gpt-4o-mini: 1000 input * 0.000015 + 500 output * 0.00006 = 0.015 + 0.030 = 0.045
            expect(charges[0]).toBeCloseTo(0.045, 5);
        });

        it('sets override.modelId and uses gpt-4o pricing when config.model overrides', async () => {
            mockExecutePrompt.mockResolvedValue(promptResponse([0.9], { promptTokens: 1000, completionTokens: 500 }));
            const rr = new OpenAIReRanker();
            const charges: number[] = [];
            rr.CostReporter = (c) => charges.push(c);

            await rr.ReRank('q', [makeItem('a', 'a', 0.5)], 5, fakeUser, { model: 'gpt-4o' });

            const params = mockExecutePrompt.mock.calls[0][0] as AIPromptParams;
            expect(params.override).toEqual({ modelId: 'm-4o' });
            // gpt-4o: 1000 * 0.00025 + 500 * 0.001 = 0.25 + 0.50 = 0.75
            expect(charges[0]).toBeCloseTo(0.75, 5);
        });

        it('does NOT call AIPromptRunner and does NOT charge cost when no API key is available', async () => {
            mockGetAIAPIKey.mockReturnValue('');
            const rr = new OpenAIReRanker();
            const charges: number[] = [];
            rr.CostReporter = (c) => charges.push(c);

            const items = [makeItem('a', 'a', 0.5), makeItem('b', 'b', 0.4)];
            const result = await rr.ReRank('q', items, 5, fakeUser);

            expect(mockExecutePrompt).not.toHaveBeenCalled();
            expect(charges).toHaveLength(0);
            expect(result.map(r => r.RecordID)).toEqual(['a', 'b']);
        });

        it('falls back gracefully without throwing when the governed prompt is missing', async () => {
            mockPrompts.splice(0, mockPrompts.length);
            const rr = new OpenAIReRanker();
            const items = [makeItem('a', 'a', 0.5), makeItem('b', 'b', 0.4)];

            const result = await rr.ReRank('q', items, 5, fakeUser);

            expect(mockExecutePrompt).not.toHaveBeenCalled();
            expect(result.map(r => r.RecordID)).toEqual(['a', 'b']);
        });

        it('falls back to a top-N slice when the judge returns malformed JSON, but still reports incurred cost', async () => {
            mockExecutePrompt.mockResolvedValue({
                success: true,
                result: { not_scores: [] },
                rawResult: '{"not_scores":[]}',
                promptTokens: 10,
                completionTokens: 5,
            });

            const rr = new OpenAIReRanker();
            const charges: number[] = [];
            rr.CostReporter = (c) => charges.push(c);

            const items = [makeItem('a', 'a', 0.5), makeItem('b', 'b', 0.4)];
            const result = await rr.ReRank('q', items, 5, fakeUser);
            expect(result.map(r => r.RecordID)).toEqual(['a', 'b']);
            // 10 input × 0.000015 + 5 output × 0.00006 = 0.00045 cents
            expect(charges).toHaveLength(1);
            expect(charges[0]).toBeCloseTo(0.00045, 6);
        });

        it('falls back to a top-N slice when AIPromptRunner reports failure and still reports incurred cost', async () => {
            mockExecutePrompt.mockResolvedValue({
                success: false,
                errorMessage: 'rate limit',
                promptTokens: 20,
                completionTokens: 0,
            });

            const rr = new OpenAIReRanker();
            const charges: number[] = [];
            rr.CostReporter = (c) => charges.push(c);

            const items = [makeItem('a', 'a', 0.5), makeItem('b', 'b', 0.4)];
            const result = await rr.ReRank('q', items, 5, fakeUser);

            expect(result.map(r => r.RecordID)).toEqual(['a', 'b']);
            expect(charges).toHaveLength(1);
            expect(charges[0]).toBeCloseTo(20 * 0.000015, 6);
        });

        it('falls back to a top-N slice when scores array length mismatches document count', async () => {
            mockExecutePrompt.mockResolvedValue(promptResponse([0.9])); // 1 score for 2 docs
            const rr = new OpenAIReRanker();
            const items = [makeItem('a', 'a', 0.5), makeItem('b', 'b', 0.4)];
            const result = await rr.ReRank('q', items, 5, fakeUser);
            expect(result.map(r => r.RecordID)).toEqual(['a', 'b']);
        });
    });
});
