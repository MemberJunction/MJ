/**
 * Finding 113: `GraphStage` with the production extractor (`ManagedPromptConceptSynthesizer`) and only
 * `AIEngine` and `AIPromptRunner` mocked, so the joins between them are exercised: an unknown cost
 * reaching the cost tracker, the cost a thrown extraction error carries, and the real failed-extraction
 * flag.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIPromptParams } from '@memberjunction/ai-core-plus';
import { GraphStage } from '../../stages/GraphStage.js';
import { CreateGraphExtractionCostTracker } from '../../stages/GraphExtractionCostTracker.js';
import { FindingsStore, GRAPH_ID, makeContext, makeRecord, summaryOf } from './graph-stage-test-helpers.js';

/** The fields of an `AIPromptRunResult` the extractor reads. */
interface FakeRunResult {
    success: boolean;
    result?: object | null;
    rawResult?: string;
    errorMessage?: string;
    promptRun?: { ID: string; TotalCost: number | null; Cost: number | null };
}

const PROMPT_NAME = 'Graph Concept Extraction (stage test)';

const mocks = vi.hoisted(() => ({
    engine: {
        Loaded: false,
        Config: async (): Promise<void> => {},
        Prompts: [{ ID: 'prompt-stage-test', Name: 'Graph Concept Extraction (stage test)', Status: 'Active' }],
        Configurations: [] as Array<{ ID: string; Status: string }>,
        PromptModelsByPromptID: new Map([['prompt-stage-test', [{ Status: 'Active' }]]]),
    },
    execute: vi.fn<(params: AIPromptParams) => Promise<FakeRunResult>>(),
}));

vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: mocks.engine } }));
vi.mock('@memberjunction/ai-prompts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-prompts')>();
    return {
        ...actual,
        AIPromptRunner: class {
            public ExecutePrompt(params: AIPromptParams): Promise<FakeRunResult> {
                return mocks.execute(params);
            }
        },
    };
});

import { ManagedPromptConceptSynthesizer } from '../../ManagedPromptConceptSynthesizer.js';

const SOURCE_KEY = 'source-findings';
const overlay = { ExtractionPromptName: PROMPT_NAME };

describe('finding 113: GraphStage with the production extractor', () => {
    beforeEach(() => mocks.execute.mockReset());

    it('carries an unknown prompt-run cost to the tracker and stops the run', async () => {
        mocks.execute.mockResolvedValue({
            success: true,
            result: { concepts: [{ name: 'Grace Period', conceptType: 'Policy', description: 'Sixty days.' }], edges: [] },
            promptRun: { ID: 'run-1', TotalCost: null, Cost: null },
        });
        const store = new FindingsStore();
        const tracker = CreateGraphExtractionCostTracker();
        const rec = makeRecord('item-113a', ['Grace Period one.', 'two', 'three']);
        const outcome = await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: new ManagedPromptConceptSynthesizer(), GraphCostTracker: tracker, GraphOverlay: overlay }));
        expect(mocks.execute).toHaveBeenCalledTimes(1);
        expect(tracker.IsCostUnknown?.(SOURCE_KEY)).toBe(true);
        expect(summaryOf(rec).CostUnknown).toBe(true);
        expect(summaryOf(rec).SynthesizedResults[0].PromptRunID).toBe('run-1');
        expect(outcome.Message ?? '').toContain('could not be enforced');
    });

    it('adds the cost a failed call carries on its error before the error goes on', async () => {
        mocks.execute.mockResolvedValue({ success: false, errorMessage: 'provider returned 500', promptRun: { ID: 'run-2', TotalCost: 0.2, Cost: 0.2 } });
        const tracker = CreateGraphExtractionCostTracker();
        const rec = makeRecord('item-113b', ['Grace Period.']);
        await expect(new GraphStage().Run(rec, makeContext(new FindingsStore(), { ModelExtractor: new ManagedPromptConceptSynthesizer(), GraphCostTracker: tracker, GraphOverlay: overlay }))).rejects.toThrow('provider returned 500');
        expect(tracker.GetSpend(SOURCE_KEY)).toBeCloseTo(0.2, 6);
        expect(summaryOf(rec).FailedSections.map((f) => f.SectionID)).toEqual(['item-113b-c0']);
    });

    it('treats an unparseable answer as a failed section: Retry, the reasons logged, no hash saved', async () => {
        mocks.execute.mockResolvedValue({ success: true, result: null, rawResult: 'Sorry, I cannot help with that {', promptRun: { ID: 'run-3', TotalCost: 0.01, Cost: 0.01 } });
        const store = new FindingsStore();
        const rec = makeRecord('item-113c', ['Grace Period.']);
        const outcome = await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: new ManagedPromptConceptSynthesizer(), GraphOverlay: overlay }));
        expect(outcome.Status).toBe('Retry');
        expect(summaryOf(rec).FailedSections).toHaveLength(1);
        expect(store.Hashes.get(`item-113c::${GRAPH_ID}`)).toBeUndefined();
        expect(store.SavedConcepts).toHaveLength(0);
    });
});
