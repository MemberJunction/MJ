import { describe, it, expect } from 'vitest';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import type { MJAIPromptEntityExtended, MJAIPromptRunEntityExtended } from '@memberjunction/ai-core-plus';
import type { ChatResult } from '@memberjunction/ai';
import { AIPromptRunner } from '../AIPromptRunner';

describe('Finding 772: AIPromptRunner OmitResultAndMessagesInRunLog blind-sample redaction', () => {
    it('redacts Result, ErrorMessage, and ValidationAttempts when a prompt run is marked redacted', () => {
        const runner = new AIPromptRunner() as unknown as {
            applyChatResultFields: (
                promptRun: MJAIPromptRunEntityExtended,
                prompt: MJAIPromptEntityExtended,
                modelResult: ChatResult,
                parsedResult: { result: unknown; rawResult?: string; success: boolean },
                endTime: Date,
                executionTimeMS: number,
                validationAttempts?: Array<{ attemptNumber: number; success: boolean; errorMessage?: string; timestamp: Date; rawOutput?: string }>,
            ) => void;
        };
        const redactedSet = (AIPromptRunner as unknown as { _redactedRunLogs: WeakSet<MJAIPromptRunEntityExtended> })._redactedRunLogs;

        const mockPromptRun = {
            ID: 'run-blind-1',
            Messages: JSON.stringify([{ role: 'system', content: '[redacted: blind calibration sample]' }]),
            Result: null as string | null,
            ValidationAttempts: null as string | null,
            ErrorMessage: 'SECRET_ERROR_WITH_DECISION',
            Success: null as boolean | null,
            CompletedAt: null as Date | null,
            ExecutionTimeMS: null as number | null,
        } as unknown as MJAIPromptRunEntityExtended;

        redactedSet.add(mockPromptRun);

        const params = new AIPromptParams();
        params.OmitResultAndMessagesInRunLog = true;
        expect(params.OmitResultAndMessagesInRunLog).toBe(true);

        const modelResult = {
            success: true,
            data: {
                choices: [{ message: { role: 'assistant', content: '{"Decision":"Approve","Rationale":"SECRET_BLIND_RATIONALE"}' } }],
                usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            },
            timeElapsed: 120,
        } as unknown as ChatResult;

        runner.applyChatResultFields(
            mockPromptRun,
            { OutputType: 'object' } as unknown as MJAIPromptEntityExtended,
            modelResult,
            {
                success: true,
                result: { Decision: 'Approve', Rationale: 'SECRET_BLIND_RATIONALE', Confidence: 0.91 },
                rawResult: '{"Decision":"Approve","Rationale":"SECRET_BLIND_RATIONALE"}',
            },
            new Date('2026-12-03T12:00:00Z'),
            120,
            [{ attemptNumber: 1, success: false, errorMessage: 'SECRET_VAL_ERR', timestamp: new Date('2026-12-03T11:59:59Z'), rawOutput: 'SECRET_RAW' }],
        );

        expect(mockPromptRun.Result).toBe('[redacted: blind calibration sample]');
        expect(mockPromptRun.ErrorMessage).toBe('[redacted: blind calibration sample]');
        expect(mockPromptRun.ValidationAttempts).toContain('[redacted: blind calibration sample]');
        expect(String(mockPromptRun.Result)).not.toContain('SECRET_BLIND_RATIONALE');
        expect(String(mockPromptRun.ValidationAttempts)).not.toContain('SECRET_VAL_ERR');
        expect(mockPromptRun.TokensPrompt).toBe(100);
        expect(mockPromptRun.TokensCompletion).toBe(50);
    });
});
