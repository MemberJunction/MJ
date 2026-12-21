import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatMessageRole, ChatResult, ModelUsage } from '@memberjunction/ai';
import { ValidationResult } from '@memberjunction/global';
import type { MJAIPromptEntityExtended, MJAIPromptRunEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '../AIPromptRunner';
import type { ValidationAttempt } from '../AIPromptRunner';

interface CumulativeTokens {
  promptTokens: number;
  completionTokens: number;
  totalCost: number;
  thinkingTokens: number | null;
}

interface RetryResult {
  modelResult: ChatResult;
  parsedResult: { result: unknown; validationResult?: ValidationResult };
  validationAttempts: ValidationAttempt[];
  cumulativeTokens: CumulativeTokens;
}

interface RunnerInternals {
  executeWithValidationRetries: (
    selectedModel: { ID: string; Name: string },
    renderedPromptText: string,
    prompt: MJAIPromptEntityExtended,
    params: { validationBehavior?: 'Strict' | 'Warn' | 'None'; skipValidation?: boolean },
    promptRun: MJAIPromptRunEntityExtended,
    allCandidates: Array<unknown>,
  ) => Promise<RetryResult>;
  executeModelWithFailover: ReturnType<typeof vi.fn>;
  parseAndValidateResultEnhanced: ReturnType<typeof vi.fn>;
  ApplyRetryDelay: ReturnType<typeof vi.fn>;
  applyChatResultFields: (
    promptRun: MJAIPromptRunEntityExtended,
    prompt: MJAIPromptEntityExtended,
    modelResult: ChatResult,
    parsedResult: { result: unknown; validationResult?: ValidationResult },
    endTime: Date,
    executionTimeMS: number,
    validationAttempts?: ValidationAttempt[],
    cumulativeTokens?: CumulativeTokens,
  ) => void;
}

function makeChatResult(
  promptTokens: number,
  completionTokens: number,
  cost: number,
  thinkingTokens?: number,
): ChatResult {
  const now = new Date();
  const res = new ChatResult(true, now, now);
  const usage = new ModelUsage(promptTokens, completionTokens, cost, 'USD');
  if (thinkingTokens !== undefined) {
    usage.thinkingTokens = thinkingTokens;
  }
  res.data = {
    choices: [{ index: 0, finish_reason: 'stop', message: { role: ChatMessageRole.assistant, content: '{"ok":true}' } }],
    usage,
  };
  return res;
}

function makeValidationResult(success: boolean): ValidationResult {
  const vr = new ValidationResult();
  vr.Success = success;
  return vr;
}

function makePrompt(maxRetries: number): MJAIPromptEntityExtended {
  return {
    ID: 'prompt-1',
    Name: 'Retry Thinking Prompt',
    MaxRetries: maxRetries,
    ValidationBehavior: 'Strict',
  } as MJAIPromptEntityExtended;
}

function makePromptRun(): MJAIPromptRunEntityExtended {
  return {
    ID: 'run-1',
    VendorID: 'vendor-1',
    TokensPrompt: null,
    TokensCompletion: null,
    TokensUsed: null,
    TokensThinking: null,
    TokensCacheRead: null,
    TokensCacheWrite: null,
    Cost: null,
  } as unknown as MJAIPromptRunEntityExtended;
}

describe('AIPromptRunner validation retry thinkingTokens accumulation', () => {
  let runner: RunnerInternals;

  beforeEach(() => {
    const instance = new AIPromptRunner();
    runner = instance as unknown as RunnerInternals;
    runner.ApplyRetryDelay = vi.fn().mockResolvedValue(undefined);
    runner.executeModelWithFailover = vi.fn();
    runner.parseAndValidateResultEnhanced = vi.fn();
  });

  it('null-preservingly sums thinkingTokens across mixed undefined, 0, and positive retry attempts and keeps them when final attempt omits thinkingTokens', async () => {
    const attemptResults = [
      makeChatResult(100, 40, 0.01, undefined),
      makeChatResult(100, 50, 0.02, 0),
      makeChatResult(100, 60, 0.03, 18),
      makeChatResult(100, 70, 0.04, undefined),
    ];
    let callIdx = 0;
    runner.executeModelWithFailover.mockImplementation(async () => attemptResults[callIdx++]);
    runner.parseAndValidateResultEnhanced.mockImplementation(async () => ({
      result: { ok: callIdx === 4 },
      validationResult: makeValidationResult(callIdx === 4),
      validationErrors: callIdx === 4 ? [] : [{ Message: 'bad output' }],
    }));

    const prompt = makePrompt(3);
    const promptRun = makePromptRun();
    const outcome = await runner.executeWithValidationRetries(
      { ID: 'model-1', Name: 'test-model' },
      'hello',
      prompt,
      { validationBehavior: 'Strict' },
      promptRun,
      [],
    );

    expect(outcome.validationAttempts).toHaveLength(4);
    expect(outcome.cumulativeTokens.promptTokens).toBe(400);
    expect(outcome.cumulativeTokens.completionTokens).toBe(220);
    expect(outcome.cumulativeTokens.totalCost).toBeCloseTo(0.1, 10);
    expect(outcome.cumulativeTokens.thinkingTokens).toBe(18);

    runner.applyChatResultFields(
      promptRun,
      prompt,
      outcome.modelResult,
      outcome.parsedResult,
      new Date(),
      100,
      outcome.validationAttempts,
      outcome.cumulativeTokens,
    );

    expect(promptRun.TokensPrompt).toBe(400);
    expect(promptRun.TokensCompletion).toBe(220);
    expect(promptRun.TokensUsed).toBe(620);
    expect(promptRun.Cost).toBeCloseTo(0.1, 10);
    expect(promptRun.TokensThinking).toBe(18);
  });

  it('keeps cumulative thinkingTokens null when every retry attempt omits thinkingTokens', async () => {
    const attemptResults = [
      makeChatResult(50, 20, 0.01, undefined),
      makeChatResult(50, 25, 0.02, undefined),
    ];
    let callIdx = 0;
    runner.executeModelWithFailover.mockImplementation(async () => attemptResults[callIdx++]);
    runner.parseAndValidateResultEnhanced.mockImplementation(async () => ({
      result: { ok: callIdx === 2 },
      validationResult: makeValidationResult(callIdx === 2),
      validationErrors: callIdx === 2 ? [] : [{ Message: 'bad output' }],
    }));

    const prompt = makePrompt(1);
    const promptRun = makePromptRun();
    const outcome = await runner.executeWithValidationRetries(
      { ID: 'model-1', Name: 'test-model' },
      'hello',
      prompt,
      { validationBehavior: 'Strict' },
      promptRun,
      [],
    );

    expect(outcome.cumulativeTokens.thinkingTokens).toBeNull();

    runner.applyChatResultFields(
      promptRun,
      prompt,
      outcome.modelResult,
      outcome.parsedResult,
      new Date(),
      50,
      outcome.validationAttempts,
      outcome.cumulativeTokens,
    );

    expect(promptRun.TokensThinking).toBeNull();
  });
});
