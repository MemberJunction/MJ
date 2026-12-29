import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { HarnessAgentBase } from '../HarnessAgentBase';
import { HarnessTurnResult } from '../types';

interface FakePromptRunRecord {
    NewRecord(): void;
    Save(): Promise<boolean>;
    PromptID?: string;
    ModelID?: string;
    VendorID?: string;
    TokensPrompt?: number | null;
    TokensCompletion?: number | null;
    TokensUsed?: number | null;
    TokensThinking?: number | null;
    TokensPromptRollup?: number | null;
    TokensCompletionRollup?: number | null;
    TokensUsedRollup?: number | null;
    TokensThinkingRollup?: number | null;
    TotalCost?: number | null;
    LatestResult?: { CompleteMessage: string };
}

const createdRuns: FakePromptRunRecord[] = [];

vi.mock('@memberjunction/ai-core-plus', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-core-plus')>();
    return {
        ...actual,
        GetPromptRunLogEntityObject: vi.fn(async () => {
            const record: FakePromptRunRecord = {
                NewRecord: () => undefined,
                Save: async () => true,
            };
            createdRuns.push(record);
            return record;
        }),
        ResolvePromptRunUserID: vi.fn(() => 'user-1'),
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

interface HarnessRecordInternals {
    recordPromptRun(
        promptParams: AIPromptParams,
        turn: HarnessTurnResult,
        startTime: Date,
        input: string,
    ): Promise<FakePromptRunRecord | undefined>;
    buildPromptResult(
        turn: HarnessTurnResult,
        promptRun: FakePromptRunRecord | undefined,
        startTime: Date,
    ): AIPromptRunResult;
    resolveAccountingIds: ReturnType<typeof vi.fn>;
    resolveReportedModelId: ReturnType<typeof vi.fn>;
    _agentRunAgentId: ReturnType<typeof vi.fn>;
}

function makeHarness(): HarnessRecordInternals {
    const instance = new HarnessAgentBase();
    const internals = instance as unknown as HarnessRecordInternals;
    internals.resolveAccountingIds = vi.fn().mockResolvedValue({
        PromptID: 'prompt-1',
        ModelID: 'model-1',
        VendorID: 'vendor-1',
    });
    internals.resolveReportedModelId = vi.fn().mockResolvedValue('model-1');
    internals._agentRunAgentId = vi.fn().mockReturnValue('agent-1');
    return internals;
}

describe('HarnessAgentBase.recordPromptRun thinking token persistence', () => {
    beforeEach(() => {
        createdRuns.length = 0;
        vi.clearAllMocks();
    });

    it('persists TokensThinking and TokensThinkingRollup for positive, zero, and undefined without altering TokensCompletion, TokensUsed, or TotalCost', async () => {
        const harness = makeHarness();
        const promptParams = new AIPromptParams();

        const withThinking = await harness.recordPromptRun(
            promptParams,
            { RawText: 'ok', InputTokens: 500, OutputTokens: 200, ThinkingTokens: 90, CostUsd: 0.12 },
            new Date(),
            'do work',
        );
        expect(withThinking?.TokensCompletion).toBe(200);
        expect(withThinking?.TokensUsed).toBe(700);
        expect(withThinking?.TotalCost).toBe(0.12);
        expect(withThinking?.TokensThinking).toBe(90);
        expect(withThinking?.TokensThinkingRollup).toBe(90);

        const withZero = await harness.recordPromptRun(
            promptParams,
            { RawText: 'ok', InputTokens: 100, OutputTokens: 40, ThinkingTokens: 0, CostUsd: 0.02 },
            new Date(),
            'quick task',
        );
        expect(withZero?.TokensCompletion).toBe(40);
        expect(withZero?.TokensUsed).toBe(140);
        expect(withZero?.TotalCost).toBe(0.02);
        expect(withZero?.TokensThinking).toBe(0);
        expect(withZero?.TokensThinkingRollup).toBe(0);

        const omitted = await harness.recordPromptRun(
            promptParams,
            { RawText: 'ok', InputTokens: 80, OutputTokens: 30, CostUsd: 0.01 },
            new Date(),
            'no thinking reported',
        );
        expect(omitted?.TokensCompletion).toBe(30);
        expect(omitted?.TokensUsed).toBe(110);
        expect(omitted?.TotalCost).toBe(0.01);
        expect(omitted?.TokensThinking).toBeNull();
        expect(omitted?.TokensThinkingRollup).toBeNull();
    });

    it('propagates finite numeric ThinkingTokens onto ChatResult ModelUsage in buildPromptResult', () => {
        const harness = makeHarness();
        const start = new Date();

        const withPositive = harness.buildPromptResult(
            { RawText: 'ok', InputTokens: 500, OutputTokens: 200, ThinkingTokens: 90 },
            undefined,
            start,
        );
        expect(withPositive.chatResult?.data?.usage?.thinkingTokens).toBe(90);

        const withZero = harness.buildPromptResult(
            { RawText: 'ok', InputTokens: 100, OutputTokens: 40, ThinkingTokens: 0 },
            undefined,
            start,
        );
        expect(withZero.chatResult?.data?.usage?.thinkingTokens).toBe(0);

        const withUndefined = harness.buildPromptResult(
            { RawText: 'ok', InputTokens: 80, OutputTokens: 30 },
            undefined,
            start,
        );
        expect(withUndefined.chatResult?.data?.usage?.thinkingTokens).toBeUndefined();

        const withNaN = harness.buildPromptResult(
            { RawText: 'ok', InputTokens: 80, OutputTokens: 30, ThinkingTokens: Number.NaN },
            undefined,
            start,
        );
        expect(withNaN.chatResult?.data?.usage?.thinkingTokens).toBeUndefined();
    });
});
