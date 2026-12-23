import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJAIAgentRunEntity, MJAIPromptRunEntity, MJTestEntity } from '@memberjunction/core-entities';
import type { MJAIPromptEntityExtended, AIPromptRunResult, MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import { AIDecisionRunner, type AIDecisionRunResult } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import * as Rubrics from '@memberjunction/rubrics';
import { LLMJudgeOracle } from '../oracles/LLMJudgeOracle';
import { DecisionJudgeOracle } from '../oracles/DecisionJudgeOracle';
import { RubricOracle } from '../oracles/RubricOracle';
import { BuildPromptRunDiagnostics } from '../drivers/PromptEvalDriver';
import { BuildAgentRunDiagnostics, ExtractFailedAgentRunErrorMessage } from '../drivers/AgentEvalDriver';
import type { OracleInput } from '../types';

const USER = { ID: 'u-1' } as UserInfo;
const TEST = { ID: 't-1', InputDefinition: '{"q":"hi"}' } as MJTestEntity;

function makeInput(criteria: string[]): OracleInput {
    return {
        test: TEST,
        testRunId: 'tr-1',
        expectedOutput: { judgeValidationCriteria: criteria },
        actualOutput: { message: 'answer' },
        contextUser: USER,
        provider: {} as OracleInput['provider'],
    };
}

describe('F-6: typed diagnostics emitted by real drivers and judge oracles', () => {
    beforeEach(() => {
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('LLMJudgeOracle', () => {
        it('flags parseable JSON with no decisions/criteriaScores as malformed', async () => {
            vi.spyOn(Rubrics, 'ProviderPromptService').mockReturnValue({
                RenderCriteria: vi.fn().mockResolvedValue(['criterion text']),
                Preview: vi.fn().mockResolvedValue(''),
                Run: vi.fn().mockResolvedValue({
                    Text: JSON.stringify({ decisions: [] }),
                    PromptRunID: 'pr-1',
                }),
            });

            const result = await new LLMJudgeOracle().evaluate(makeInput(['Is accurate']), {});
            expect(result.passed).toBe(false);
            expect(result.diagnostics?.MalformedJudgeOutput).toBe(true);
            expect(result.diagnostics?.IsExecutionError).toBe(true);
            expect(result.diagnostics?.JudgeError).toMatch(/no decisions or criteriaScores/i);
        });

        it('emits structured HttpStatusCode, AIErrorType, and model substitution from RubricPromptExecutionError', async () => {
            vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
                { ID: 'm-expected', Name: 'Claude Sonnet 4', APIName: 'claude-sonnet-4' } as never,
            ]);
            vi.spyOn(Rubrics, 'ProviderPromptService').mockReturnValue({
                RenderCriteria: vi.fn().mockResolvedValue(['criterion text']),
                Preview: vi.fn().mockResolvedValue(''),
                Run: vi.fn().mockRejectedValue(
                    new Rubrics.RubricPromptExecutionError('Rate limit exceeded', {
                        ErrorInfo: {
                            httpStatusCode: 429,
                            errorType: 'RateLimit',
                            severity: 'Retriable',
                            canFailover: true,
                        },
                        ExpectedModel: 'm-expected',
                        ActualModel: 'Other Model',
                    }),
                ),
            });

            const result = await new LLMJudgeOracle().evaluate(makeInput(['Is accurate']), {
                model: 'claude-sonnet-4',
            });
            expect(result.passed).toBe(false);
            expect(result.diagnostics?.HttpStatusCode).toBe(429);
            expect(result.diagnostics?.AIErrorType).toBe('RateLimit');
            expect(result.diagnostics?.ExpectedModel).toBe('Claude Sonnet 4');
            expect(result.diagnostics?.ActualModel).toBe('Other Model');
            expect(result.diagnostics?.IsExecutionError).toBe(true);
        });

        it('detects model substitution on successful judge call and does not false-positive when ID matches', async () => {
            vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
                { ID: '11111111-1111-1111-1111-111111111111', Name: 'Claude Sonnet 4', APIName: 'claude-sonnet-4' } as never,
            ]);
            const runMock = vi.fn();
            vi.spyOn(Rubrics, 'ProviderPromptService').mockReturnValue({
                RenderCriteria: vi.fn().mockResolvedValue(['criterion text']),
                Preview: vi.fn().mockResolvedValue(''),
                Run: runMock,
            });

            // Matching ID (different SQL/PG UUID case) -> no substitution
            runMock.mockResolvedValueOnce({
                Text: JSON.stringify({ decisions: [{ key: 'c0', level: 'Met', rationale: 'good' }] }),
                ModelID: '11111111-1111-1111-1111-111111111111'.toUpperCase(),
                ModelName: 'Claude Sonnet 4',
            });
            const ok = await new LLMJudgeOracle().evaluate(makeInput(['Is accurate']), { model: 'claude-sonnet-4' });
            expect(ok.diagnostics).toBeUndefined();

            // Different model ID -> substitution emitted
            runMock.mockResolvedValueOnce({
                Text: JSON.stringify({ decisions: [{ key: 'c0', level: 'Met', rationale: 'good' }] }),
                ModelID: '22222222-2222-2222-2222-222222222222',
                ModelName: 'Fallback Model',
            });
            const substituted = await new LLMJudgeOracle().evaluate(makeInput(['Is accurate']), { model: 'claude-sonnet-4' });
            expect(substituted.diagnostics?.ExpectedModel).toBe('Claude Sonnet 4');
            expect(substituted.diagnostics?.ActualModel).toBe('Fallback Model');
        });
    });

    describe('DecisionJudgeOracle', () => {
        it('emits structured errorInfo on failed decision call and MalformedJudgeOutput on missing Likelihood answer', async () => {
            vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
                { ID: 'p-1', Name: 'Default Decision' } as MJAIPromptEntityExtended,
            ]);
            const execSpy = vi.spyOn(AIDecisionRunner.prototype, 'ExecuteDecision');

            execSpy.mockResolvedValueOnce({
                success: false,
                errorMessage: 'Provider unavailable',
                Answers: {},
                DecisionResult: {
                    success: false,
                    errorInfo: {
                        httpStatusCode: 503,
                        errorType: 'ServiceUnavailable',
                        severity: 'Retriable',
                        canFailover: true,
                    },
                },
            } as unknown as AIDecisionRunResult);

            const failed = await new DecisionJudgeOracle().evaluate(makeInput(['Is accurate']), {});
            expect(failed.diagnostics?.HttpStatusCode).toBe(503);
            expect(failed.diagnostics?.AIErrorType).toBe('ServiceUnavailable');
            expect(failed.diagnostics?.IsExecutionError).toBe(true);

            execSpy.mockResolvedValueOnce({
                success: true,
                Answers: {},
            } as unknown as AIDecisionRunResult);

            const malformed = await new DecisionJudgeOracle().evaluate(makeInput(['Is accurate']), {});
            expect(malformed.diagnostics?.MalformedJudgeOutput).toBe(true);
            expect(malformed.diagnostics?.IsExecutionError).toBe(true);
        });
    });

    describe('RubricOracle', () => {
        it('returns failed OracleResult with structured diagnostics when engine throws', async () => {
            const oracle = new RubricOracle({
                EvaluateRecord: vi.fn().mockRejectedValue(
                    new Rubrics.RubricPromptExecutionError('Upstream 503', {
                        ErrorInfo: {
                            httpStatusCode: 503,
                            errorType: 'ServiceUnavailable',
                            severity: 'Retriable',
                            canFailover: true,
                        },
                    }),
                ),
            });

            const result = await oracle.evaluate(makeInput(['Is accurate']), {});
            expect(result.passed).toBe(false);
            expect(result.diagnostics?.HttpStatusCode).toBe(503);
            expect(result.diagnostics?.AIErrorType).toBe('ServiceUnavailable');
            expect(result.diagnostics?.IsExecutionError).toBe(true);
        });
    });

    describe('PromptEvalDriver & AgentEvalDriver diagnostic builders', () => {
        it('extracts provider errorInfo and model substitution from AIPromptRunResult', () => {
            const failedResult = {
                success: false,
                chatResult: {
                    errorInfo: {
                        httpStatusCode: 401,
                        errorType: 'Authentication',
                        severity: 'Fatal',
                        canFailover: false,
                    },
                },
                modelInfo: {
                    modelId: '22222222-2222-2222-2222-222222222222',
                    modelName: 'Actual Model',
                },
            } as unknown as AIPromptRunResult;

            const diag = BuildPromptRunDiagnostics(
                failedResult,
                '11111111-1111-1111-1111-111111111111',
                'Expected Model',
            );
            expect(diag?.HttpStatusCode).toBe(401);
            expect(diag?.AIErrorType).toBe('Authentication');
            expect(diag?.ExpectedModel).toBe('Expected Model');
            expect(diag?.ActualModel).toBe('Actual Model');
            expect(diag?.IsExecutionError).toBe(true);

            const matchingUuid = BuildPromptRunDiagnostics(
                {
                    success: true,
                    modelInfo: {
                        modelId: '11111111-1111-1111-1111-111111111111'.toUpperCase(),
                        modelName: 'Expected Model',
                    },
                } as unknown as AIPromptRunResult,
                '11111111-1111-1111-1111-111111111111',
                'Expected Model',
            );
            expect(matchingUuid).toBeUndefined();
        });

        it('extracts model substitution from agent run prompt steps', () => {
            const agentRun = {
                Success: true,
                Status: 'Completed',
                OverrideModelID: '11111111-1111-1111-1111-111111111111',
                OverrideModel: 'Expected Model',
                Steps: [
                    {
                        PromptRun: {
                            ModelID: '22222222-2222-2222-2222-222222222222',
                            Model: 'Fallback Model',
                        } as MJAIPromptRunEntity,
                    },
                ],
            } as unknown as MJAIAgentRunEntityExtended;

            const diag = BuildAgentRunDiagnostics([agentRun as MJAIAgentRunEntity]);
            expect(diag?.ExpectedModel).toBe('Expected Model');
            expect(diag?.ActualModel).toBe('Fallback Model');
        });

        it('F-6: emits structured HttpStatusCode and AIErrorType from failed agent run prompt steps, OutputData, and sub-agent runs', () => {
            const promptStepRun = {
                Success: false,
                Status: 'Failed',
                ErrorMessage: 'Rate limit exceeded',
                Steps: [
                    {
                        Success: false,
                        Status: 'Failed',
                        PromptRun: {
                            Success: false,
                            chatResult: {
                                errorInfo: {
                                    httpStatusCode: 429,
                                    errorType: 'RateLimit',
                                },
                            },
                        },
                    },
                ],
            } as unknown as MJAIAgentRunEntityExtended;

            const promptDiag = BuildAgentRunDiagnostics([promptStepRun as MJAIAgentRunEntity]);
            expect(promptDiag?.HttpStatusCode).toBe(429);
            expect(promptDiag?.AIErrorType).toBe('RateLimit');
            expect(promptDiag?.IsExecutionError).toBe(true);

            const outputDataRun = {
                Success: false,
                Status: 'Failed',
                Steps: [
                    {
                        Success: false,
                        Status: 'Failed',
                        OutputData: JSON.stringify({
                            errorInfo: { httpStatusCode: 503, errorType: 'ServiceUnavailable' },
                        }),
                    },
                ],
            } as unknown as MJAIAgentRunEntityExtended;

            const outputDiag = BuildAgentRunDiagnostics([outputDataRun as MJAIAgentRunEntity]);
            expect(outputDiag?.HttpStatusCode).toBe(503);
            expect(outputDiag?.AIErrorType).toBe('ServiceUnavailable');
            expect(outputDiag?.IsExecutionError).toBe(true);

            const subAgentRun = {
                Success: false,
                Status: 'Failed',
                Steps: [
                    {
                        Success: false,
                        Status: 'Failed',
                        SubAgentRun: {
                            Success: false,
                            Status: 'Failed',
                            ErrorMessage: 'Upstream auth error',
                            errorInfo: { httpStatusCode: 401, errorType: 'Authentication' },
                            Steps: [],
                        },
                    },
                ],
            } as unknown as MJAIAgentRunEntityExtended;

            const subDiag = BuildAgentRunDiagnostics([subAgentRun as MJAIAgentRunEntity]);
            expect(subDiag?.HttpStatusCode).toBe(401);
            expect(subDiag?.AIErrorType).toBe('Authentication');
            expect(subDiag?.IsExecutionError).toBe(true);
            expect(ExtractFailedAgentRunErrorMessage([subAgentRun as MJAIAgentRunEntity])).toBe('Upstream auth error');
        });

        it('F-6: extracts errorMessage from failed agent runs and ignores successful runs', () => {
            const okRun = {
                Success: true,
                Status: 'Completed',
                ErrorMessage: 'non-fatal warning',
                Steps: [],
            } as unknown as MJAIAgentRunEntity;
            expect(ExtractFailedAgentRunErrorMessage([okRun])).toBeUndefined();

            const failedWithMsg = {
                Success: false,
                Status: 'Failed',
                ErrorMessage: 'Missing vendor API key AI_VENDOR_API_KEY__OPENAI',
                Steps: [],
            } as unknown as MJAIAgentRunEntity;
            expect(ExtractFailedAgentRunErrorMessage([failedWithMsg])).toBe(
                'Missing vendor API key AI_VENDOR_API_KEY__OPENAI',
            );

            const failedWithPromptErr = {
                Success: false,
                Status: 'Failed',
                ErrorMessage: null,
                Steps: [
                    {
                        Success: false,
                        Status: 'Failed',
                        PromptRun: {
                            Success: false,
                            ErrorMessage: 'fetch failed ETIMEDOUT',
                        },
                    },
                ],
            } as unknown as MJAIAgentRunEntity;
            expect(ExtractFailedAgentRunErrorMessage([failedWithPromptErr])).toBe('fetch failed ETIMEDOUT');
        });
    });
});
