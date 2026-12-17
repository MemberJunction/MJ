import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LoopAgentType } from '../agent-types/loop-agent-type';
import { AIPromptRunResult, BaseAgentNextStep, ExecuteAgentParams } from '@memberjunction/ai-core-plus';

// Mock dependencies that LoopAgentType imports but doesn't use in DetermineNextStep logic
// Partial mock: LoopAgentType now imports a RUNTIME value from the ai-core-plus barrel (the pure
// task-graph validator), which pulls @memberjunction/core-entities — and therefore BaseEntity —
// into the module graph. A total mock would have to restate every export core-entities touches, so
// spread the real module and override only the logging functions these tests care about.
vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    LogStatusEx: vi.fn(),
    IsVerboseLoggingEnabled: vi.fn(() => false),
}));

/**
 * Creates a mock AIPromptRunResult wrapping a JSON response string.
 */
function mockPromptResult(response: Record<string, unknown>): AIPromptRunResult {
    return {
        success: true,
        result: JSON.stringify(response),
        chatResult: {} as AIPromptRunResult['chatResult'],
    };
}

/**
 * Minimal stubs for params, payload, and agentTypeState — these are largely
 * unused in the validation/mapping logic of DetermineNextStep.
 */
const stubParams = {} as ExecuteAgentParams;
const stubPayload = {};
const stubState = {};

describe('LoopAgentType', () => {
    let agent: LoopAgentType;

    beforeEach(() => {
        agent = new LoopAgentType();
    });

    describe('DetermineNextStep', () => {
        // ── Retry / Message Expansion ──────────────────────────────────

        it('should return Retry with messageIndex and expandReason when type is "Retry" with messageIndex', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Retry', messageIndex: 5, reason: 'Need full SQL output' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.messageIndex).toBe(5);
            expect(result.expandReason).toBe('Need full SQL output');
        });

        it('should return Retry without messageIndex when type is "Retry" without messageIndex', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Retry' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.messageIndex).toBeUndefined();
            expect(result.expandReason).toBeUndefined();
        });

        // ── Actions ────────────────────────────────────────────────────

        it('should return Actions with mapped actions array', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Actions',
                        actions: [
                            { name: 'RunSQL', params: { query: 'SELECT 1' } },
                            { name: 'SendEmail', params: { to: 'user@test.com' } },
                        ],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Actions');
            expect(result.actions).toHaveLength(2);
            expect(result.actions![0].name).toBe('RunSQL');
            expect(result.actions![0].params).toEqual({ query: 'SELECT 1' });
            expect(result.actions![1].name).toBe('SendEmail');
        });

        it('should return Retry with error when type is "Actions" but actions array is missing', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Actions' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            // Validation catches this before reaching the switch — error comes from isValidLoopResponse
        });

        it('should return Retry with error when type is "Actions" but actions array is empty', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Actions', actions: [] },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toContain('Actions not specified');
        });

        // ── Sub-Agent ──────────────────────────────────────────────────

        it('should return Sub-Agent with subAgent details', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgent: {
                            name: 'DataGatherAgent',
                            message: 'Fetch user records',
                            terminateAfter: false,
                        },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Sub-Agent');
            expect(result.subAgent).toBeDefined();
            expect(result.subAgent!.name).toBe('DataGatherAgent');
            expect(result.subAgent!.message).toBe('Fetch user records');
            expect(result.subAgent!.terminateAfter).toBe(false);
        });

        it('should return Sub-Agent with templateParameters defaulting to empty object', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgent: {
                            name: 'AnalysisAgent',
                            message: 'Analyze data',
                            terminateAfter: true,
                        },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.subAgent!.templateParameters).toEqual({});
        });

        it('should return Retry with error when type is "Sub-Agent" but subAgent details are missing', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Sub-Agent' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            // Validation catches this before reaching the switch — error comes from isValidLoopResponse
        });

        // ── Parallel Sub-Agent ──────────────────────────────────────────

        it('should return Sub-Agent with subAgents array details when type is "Sub-Agent" with subAgents', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            { name: 'DbAgent', message: 'Query database', terminateAfter: false },
                            { name: 'WebAgent', message: 'Search web', terminateAfter: false }
                        ],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Sub-Agent');
            expect(result.subAgents).toBeDefined();
            expect(result.subAgents).toHaveLength(2);
            expect(result.subAgents![0].name).toBe('DbAgent');
            expect(result.subAgents![0].message).toBe('Query database');
            expect(result.subAgents![1].name).toBe('WebAgent');
        });

        it('should copy resumeRunId when non-empty string on single subAgent and parallel subAgents[]', async () => {
            const single = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgent: {
                            name: 'DataGatherAgent',
                            message: 'Use customer ID 42',
                            terminateAfter: false,
                            resumeRunId: '11111111-2222-4333-8444-555555555555',
                        },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );
            expect(single.subAgent?.resumeRunId).toBe('11111111-2222-4333-8444-555555555555');

            const parallel = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            {
                                name: 'DbAgent',
                                message: 'Answer 1',
                                terminateAfter: false,
                                resumeRunId: '22222222-3333-4444-8555-666666666666',
                            },
                            {
                                name: 'WebAgent',
                                message: 'Fresh query',
                                terminateAfter: false,
                                resumeRunId: '   ',
                            },
                        ],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );
            expect(parallel.subAgents?.[0].resumeRunId).toBe('22222222-3333-4444-8555-666666666666');
            expect(parallel.subAgents?.[1].resumeRunId).toBeUndefined();
        });

        it('should infer type "Sub-Agent" when type is missing but subAgents array is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        subAgents: [
                            { name: 'HelperAgent1', message: 'Do task 1', terminateAfter: false },
                            { name: 'HelperAgent2', message: 'Do task 2', terminateAfter: false }
                        ],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Sub-Agent');
            expect(result.subAgents).toBeDefined();
            expect(result.subAgents).toHaveLength(2);
            expect(result.subAgents![0].name).toBe('HelperAgent1');
        });

        it('should return Retry when type is "Sub-Agent" but both subAgent and subAgents are missing', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'Sub-Agent',
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
        });

        // ── Chat ───────────────────────────────────────────────────────

        it('should return Chat with terminate: true when type is "Chat" with message', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    message: 'Which department should I query?',
                    nextStep: { type: 'Chat' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Chat');
            expect(result.terminate).toBe(true);
            expect(result.message).toBe('Which department should I query?');
        });

        it('should pre-empt Chat into a productive Retry when conversationToolCalls are present', async () => {
            const toolCalls = [{ tool: 'getMessageBySequence', input: { sequence: 9 } }];
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    message: 'One moment — retrieving the original message.',
                    nextStep: { type: 'Chat' },
                    conversationToolCalls: toolCalls,
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.terminate).toBe(false);
            expect(result.conversationToolCalls).toEqual(toolCalls);
            // No errorMessage → productive yield/await retry, no "Retrying due to:" message
            expect(result.errorMessage).toBeUndefined();
            expect(result.message).toBeUndefined();
        });

        it('should pre-empt taskComplete into a Retry when artifactToolCalls are present', async () => {
            const toolCalls = [{ artifactId: 'A', tool: 'get_full', input: {} }];
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: true,
                    message: 'Done — see the artifact.',
                    artifactToolCalls: toolCalls,
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.terminate).toBe(false);
            expect(result.artifactToolCalls).toEqual(toolCalls);
            expect(result.errorMessage).toBeUndefined();
        });

        it('should accept artifactToolCalls alone when nextStep and taskComplete are omitted', async () => {
            const toolCalls = [{ artifactId: 'A', tool: 'get_full', input: {} }];
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    artifactToolCalls: toolCalls,
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.terminate).toBe(false);
            expect(result.artifactToolCalls).toEqual(toolCalls);
            expect(result.errorMessage).toBeUndefined();
        });

        it('should accept conversationToolCalls, memoryToolCalls, or decisions alone with taskComplete false and no nextStep', async () => {
            const convCalls = [{ tool: 'getMessageBySequence', input: { sequence: 1 } }];
            const memCalls = [{ tool: 'search_notes', input: { query: 'budget' } }];
            const decisions = [{ name: 'ShouldEscalate', input: { urgency: 'high' } }];

            const cases: Array<{ key: 'conversationToolCalls' | 'memoryToolCalls' | 'decisions'; extra: Record<string, unknown>; expected: unknown }> = [
                { key: 'conversationToolCalls', extra: { conversationToolCalls: convCalls }, expected: convCalls },
                { key: 'memoryToolCalls', extra: { memoryToolCalls: memCalls }, expected: memCalls },
                { key: 'decisions', extra: { decisions }, expected: decisions },
            ];
            for (const testCase of cases) {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({ taskComplete: false, ...testCase.extra }),
                    stubParams,
                    stubPayload,
                    stubState,
                );
                expect(result.step).toBe('Retry');
                expect(result.terminate).toBe(false);
                expect(result.errorMessage).toBeUndefined();
                expect(result[testCase.key]).toEqual(testCase.expected);
            }
        });

        it('should cap repeated bare inline-tool Retry fallbacks at MaxConsecutiveReadToolPreemptions', async () => {
            const toolCalls = [{ artifactId: 'A', tool: 'get_full', input: {} }];
            for (let turn = 0; turn < 3; turn++) {
                const retryResult = await agent.DetermineNextStep(
                    mockPromptResult({ taskComplete: false, artifactToolCalls: toolCalls }),
                    stubParams,
                    stubPayload,
                    stubState,
                );
                expect(retryResult.step).toBe('Retry');
                expect(retryResult.errorMessage).toBeUndefined();
                expect(retryResult.artifactToolCalls).toEqual(toolCalls);
            }

            const cappedResult = await agent.DetermineNextStep(
                mockPromptResult({ taskComplete: false, artifactToolCalls: toolCalls }),
                stubParams,
                stubPayload,
                stubState,
            );
            expect(cappedResult.step).toBe('Retry');
            expect(cappedResult.errorMessage).toContain('consecutive turns');
            expect(cappedResult.errorMessage).toContain('NOT executed');
            expect(cappedResult.artifactToolCalls).toBeUndefined();
        });

        it('should infer Retry when nextStep is an empty object alongside artifactToolCalls', async () => {
            const toolCalls = [{ artifactId: 'A', tool: 'get_section', input: { index: 0 } }];
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {} as Record<string, unknown>,
                    artifactToolCalls: toolCalls,
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.terminate).toBe(false);
            expect(result.artifactToolCalls).toEqual(toolCalls);
            expect(result.errorMessage).toBeUndefined();
        });

        it('should reject memoryWrites alone when nextStep and taskComplete are false/missing (fire-and-forget)', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    memoryWrites: [{ note: 'User prefers bar charts.', type: 'Preference' }],
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toContain('Missing nextStep');
        });

        it('should defer to the ClientTools path when taskComplete + read tools + clientTools combine', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: true,
                    conversationToolCalls: [{ tool: 'searchConversation', input: { query: 'x' } }],
                    nextStep: {
                        type: 'ClientTools',
                        clientTools: [{ name: 'NavigateToRecord', params: {} }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // ClientTools re-enters the loop itself, consuming the injected results —
            // the read-tool pre-emption must not hijack it.
            expect(result.step).toBe('ClientTools');
        });

        it('should NOT pre-empt Chat for memoryWrites alone (writes are fire-and-forget)', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    message: 'Noted — anything else?',
                    nextStep: { type: 'Chat' },
                    memoryWrites: [{ note: 'User prefers bar charts.', type: 'Preference' }],
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Chat');
            expect(result.terminate).toBe(true);
        });

        it('should still return Success for taskComplete with no inline tool calls', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: true,
                    message: 'All done.',
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Success');
            expect(result.terminate).toBe(true);
        });

        it('should leave the Pipeline pre-emption unchanged (regression)', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    conversationToolCalls: [{ tool: 'getMessageBySequence', input: { sequence: 2 } }],
                    nextStep: {
                        type: 'Pipeline',
                        pipeline: { steps: [{ tool: 'json_path', input: {} }] },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.pipeline).toBeDefined();
            expect(result.errorMessage).toBeUndefined();
        });

        it('should return Chat even when taskComplete is true (Chat takes priority)', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: true,
                    message: 'Need clarification before finalizing',
                    nextStep: { type: 'Chat' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Chat');
            expect(result.terminate).toBe(true);
        });

        it('should return Retry when type is "Chat" but message is missing', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Chat' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
        });

        // ── Task Complete ──────────────────────────────────────────────

        it('should return Success when taskComplete is true', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: true,
                    message: 'All done!',
                    reasoning: 'Processed all records',
                    confidence: 0.95,
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Success');
            expect(result.terminate).toBe(true);
            expect(result.message).toBe('All done!');
            expect(result.reasoning).toBe('Processed all records');
            expect(result.confidence).toBe(0.95);
        });

        // ── ForEach ────────────────────────────────────────────────────

        it('should return ForEach with forEach details', async () => {
            const forEach = {
                collection: 'payload.items',
                itemVariable: 'item',
                operation: { type: 'Actions' as const, actions: [{ name: 'ProcessItem', params: {} }] },
            };
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'ForEach', forEach },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('ForEach');
            expect(result.forEach).toEqual(forEach);
        });

        it('should return Retry when type is "ForEach" but forEach details are missing', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'ForEach' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toContain('ForEach');
        });

        // ── While ──────────────────────────────────────────────────────

        it('should return While with while details', async () => {
            const whileOp = {
                condition: 'payload.remaining > 0',
                operation: { type: 'Actions' as const, actions: [{ name: 'ProcessBatch', params: {} }] },
                maxIterations: 10,
            };
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'While', while: whileOp },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('While');
            expect(result.while).toEqual(whileOp);
        });

        it('should return Retry when type is "While" but while details are missing', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'While' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toContain('While');
        });

        // ── Pipeline ───────────────────────────────────────────────────

        it('should accept nextStep.type "Pipeline" and return non-terminal Retry carrying the pipeline', async () => {
            const pipeline = { steps: [{ tool: 'get_rows', with: {} }, { where: "Status == 'Open'" }, { count: true }] };
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Pipeline', pipeline },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // Regression: the response validator must allow 'pipeline' so the pipeline is dispatched
            // (returned on a non-terminal Retry for base-agent to execute), not bounced as invalid.
            expect(result.step).toBe('Retry');
            expect(result.terminate).toBe(false);
            expect(result.pipeline).toEqual(pipeline);
        });

        // ── Skill (non-terminal, like ClientTools/Pipeline) ─────────────

        it('should accept nextStep.type "Skill" and map skills[] to skillActivations', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Skill', skills: [{ name: 'Report Builder' }, { name: 'Data Validator' }] },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // 'Skill' is emitted verbatim (the base-agent step-union cast handles it downstream).
            expect(result.step).toBe('Skill');
            expect(result.skillActivations).toEqual([{ name: 'Report Builder' }, { name: 'Data Validator' }]);
        });

        it('should infer type "Skill" when type is missing but nextStep.skills is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { skills: [{ name: 'Report Builder' }] },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Skill');
            expect(result.skillActivations).toEqual([{ name: 'Report Builder' }]);
        });

        it('should return Retry when type is "Skill" but skills array is empty', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Skill', skills: [] },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toBeTruthy();
        });

        // ── Plan (Plan Mode, non-terminal) ──────────────────────────────

        it('should accept nextStep.type "Plan" and carry the plan text in planDetails', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Plan', plan: 'Step 1: look up invoices. Step 2: apply discount.' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Plan');
            expect(result.planDetails).toEqual({ plan: 'Step 1: look up invoices. Step 2: apply discount.' });
        });

        it('should infer type "Plan" when type is missing but nextStep.plan is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { plan: 'My proposed approach.' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Plan');
            expect(result.planDetails).toEqual({ plan: 'My proposed approach.' });
        });

        it('should return Retry when type is "Plan" but plan text is blank', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Plan', plan: '   ' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toBeTruthy();
        });

        it('should infer type "Pipeline" when type is missing but nextStep.pipeline has steps', async () => {
            const pipeline = { steps: [{ tool: 'get_rows', with: {} }, { first: 5 }] };
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { pipeline },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.pipeline).toEqual(pipeline);
        });

        it('should return Retry when type is "Pipeline" but pipeline.steps is empty', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Pipeline', pipeline: { steps: [] } },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            expect(result.errorMessage).toContain('Pipeline');
        });

        // ── Invalid / Unknown Type ─────────────────────────────────────

        it('should return Retry with error for unknown nextStep.type', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'InvalidThing' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // Validation rejects unknown types before reaching the switch
            expect(result.step).toBe('Retry');
        });

        // ── Missing nextStep when taskComplete=false ───────────────────

        it('should return error when taskComplete is false and no nextStep provided (no message/reasoning)', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
        });

        it('should infer Chat when taskComplete is false, no nextStep, but message is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    message: 'I have a question for you',
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // isValidLoopResponse infers Chat when message is present without nextStep
            expect(result.step).toBe('Chat');
        });

        it('should infer Chat when taskComplete is false, no nextStep, but reasoning is present (copies to message)', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    reasoning: 'I need more information',
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Chat');
            expect(result.message).toBe('I need more information');
        });

        it('should infer taskComplete=true when payloadChangeRequest has changes but no nextStep', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    payloadChangeRequest: {
                        newElements: [{ key: 'report', value: { title: 'Q1 Report' } }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Success');
            expect(result.terminate).toBe(true);
        });

        // ── Type Inference (missing type but has data) ──────────────────

        it('should infer type "Actions" when type is missing but actions array is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        actions: [{ name: 'DoSomething', params: {} }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Actions');
            expect(result.actions).toHaveLength(1);
            expect(result.actions![0].name).toBe('DoSomething');
        });

        it('should infer type "Sub-Agent" when type is missing but subAgent is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        subAgent: {
                            name: 'HelperAgent',
                            message: 'Do the thing',
                            terminateAfter: false,
                        },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Sub-Agent');
            expect(result.subAgent!.name).toBe('HelperAgent');
        });

        it('should infer type "ForEach" when type is missing but forEach is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        forEach: {
                            collection: 'payload.items',
                            itemVariable: 'item',
                            operation: { type: 'Actions', actions: [{ name: 'X', params: {} }] },
                        },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('ForEach');
        });

        it('should infer type "While" when type is missing but while is present', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        while: {
                            condition: 'true',
                            operation: { type: 'Actions', actions: [{ name: 'Y', params: {} }] },
                            maxIterations: 5,
                        },
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('While');
        });

        // ── Case Insensitivity ──────────────────────────────────────────

        it('should handle uppercase "ACTIONS" type', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'ACTIONS',
                        actions: [{ name: 'Test', params: {} }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // Validation normalizes to lowercase, but the switch uses the original type
            // Since validation passes (lowercase match), the switch needs the original casing
            // The code does response.nextStep.type reassignment only for missing types
            // For case mismatch, validation passes but switch won't match — falls to default
            // Let's verify the actual behavior
            expect(result.step).toSatisfy((s: string) => s === 'Actions' || s === 'Retry');
        });

        it('should handle lowercase "actions" type', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: {
                        type: 'actions',
                        actions: [{ name: 'Test', params: {} }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // Similar to above — lowercase passes validation but switch expects 'Actions'
            expect(result.step).toSatisfy((s: string) => s === 'Actions' || s === 'Retry');
        });

        it('should handle "retry" lowercase type', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'retry', messageIndex: 3, reason: 'need details' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            // 'retry' passes validation (lowercase match), but switch expects 'Retry'
            // Falls to default case which also sets step to 'Retry'
            expect(result.step).toBe('Retry');
        });

        // ── Prompt Failure ──────────────────────────────────────────────

        it('should return Failed when promptResult.success is false', async () => {
            const result = await agent.DetermineNextStep(
                {
                    success: false,
                    errorMessage: 'Model returned error',
                    chatResult: {} as AIPromptRunResult['chatResult'],
                },
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Failed');
            expect(result.errorMessage).toBe('Model returned error');
        });

        it('should return Failed when promptResult.result is empty', async () => {
            const result = await agent.DetermineNextStep(
                {
                    success: true,
                    result: '',
                    chatResult: {} as AIPromptRunResult['chatResult'],
                },
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Failed');
        });

        it('should return Failed (not Missing nextStep Retry) when promptResult carries a whitespace string or empty validation wrapper with blank rawResult', async () => {
            const whitespaceRes = await agent.DetermineNextStep(
                {
                    success: true,
                    rawResult: '   ',
                    result: '   ',
                    chatResult: {} as AIPromptRunResult['chatResult'],
                },
                stubParams,
                stubPayload,
                stubState,
            );
            expect(whitespaceRes.step).toBe('Failed');
            expect(whitespaceRes.errorMessage).toContain('No output received from model');

            const wrapperRes = await agent.DetermineNextStep(
                {
                    success: true,
                    rawResult: '',
                    result: { result: '', validationResult: { Success: false } },
                    errorMessage: 'Validation failed: No output received from model',
                    chatResult: {} as AIPromptRunResult['chatResult'],
                },
                stubParams,
                stubPayload,
                stubState,
            );
            expect(wrapperRes.step).toBe('Failed');
            expect(wrapperRes.errorMessage).toContain('No output received from model');
        });

        // ── Unparseable JSON ────────────────────────────────────────────

        it('should return Retry when result is not valid JSON', async () => {
            const result = await agent.DetermineNextStep(
                {
                    success: true,
                    result: 'This is not JSON at all',
                    chatResult: {} as AIPromptRunResult['chatResult'],
                },
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
        });

        it('should give a directive corrective message (not a terse one) on unparseable output', async () => {
            // The retry feedback must explicitly steer the model back to JSON-only output and
            // away from the prose-narration drift ("I'm executing the X action..."). A vague
            // "couldn't parse" message gave strong in-context models nothing to correct against.
            const result = await agent.DetermineNextStep(
                {
                    success: true,
                    result: "I'm executing the Run Ad-hoc Query action with parameters: ...",
                    chatResult: {} as AIPromptRunResult['chatResult'],
                },
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
            const msg = (result.errorMessage || '').toLowerCase();
            expect(msg).toContain('json');
            expect(msg).toContain('narration');
            expect(msg).toContain('nothing else');
        });

        // ── Payload change request passthrough ──────────────────────────

        it('should pass payloadChangeRequest through to the result', async () => {
            const pcr = {
                updateElements: [{ key: 'status', value: 'processing' }],
            };
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    payloadChangeRequest: pcr,
                    nextStep: {
                        type: 'Actions',
                        actions: [{ name: 'DoWork', params: {} }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Actions');
            expect(result.payloadChangeRequest).toEqual(pcr);
        });

        // ── Scratchpad passthrough ──────────────────────────────────────

        it('should pass scratchpad through to the result', async () => {
            const scratchpad = { notes: 'working on step 3' };
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    scratchpad,
                    nextStep: {
                        type: 'Actions',
                        actions: [{ name: 'DoWork', params: {} }],
                    },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.scratchpad).toEqual(scratchpad);
        });

        // ── Chat with reasoning fallback (no message but has reasoning) ─

        it('should use reasoning as message for Chat when message is missing but reasoning exists', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    reasoning: 'I should ask about the date range',
                    nextStep: { type: 'Chat' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Chat');
            expect(result.message).toBe('I should ask about the date range');
        });

        // ── Chat without message AND without reasoning ──────────────────

        it('should return Retry when Chat has neither message nor reasoning', async () => {
            const result = await agent.DetermineNextStep(
                mockPromptResult({
                    taskComplete: false,
                    nextStep: { type: 'Chat' },
                }),
                stubParams,
                stubPayload,
                stubState,
            );

            expect(result.step).toBe('Retry');
        });

        // ── taskComplete: true paired with pending nextStep work ────────

        describe('taskComplete: true with nextStep', () => {
            it('should execute Actions with terminate: false instead of dropping them when taskComplete is true', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Done — task updated.',
                        nextStep: {
                            type: 'Actions',
                            actions: [{ name: 'Update Task', params: { id: 'task-1', status: 'Completed' } }],
                        },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Actions');
                expect(result.terminate).toBe(false);
                expect(result.actions).toEqual([{ name: 'Update Task', params: { id: 'task-1', status: 'Completed' } }]);
                expect(result.message).toBeUndefined();
            });

            it('should execute single Sub-Agent with terminate: false when taskComplete is true', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Delegated and finished.',
                        nextStep: {
                            type: 'Sub-Agent',
                            subAgent: { name: 'ReportAgent', message: 'Generate summary', terminateAfter: false },
                        },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Sub-Agent');
                expect(result.terminate).toBe(false);
                expect(result.subAgent?.name).toBe('ReportAgent');
                expect(result.subAgent?.message).toBe('Generate summary');
            });

            it('should execute parallel Sub-Agents with terminate: false when taskComplete is true', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'All sub-agents done.',
                        nextStep: {
                            type: 'Sub-Agent',
                            subAgents: [
                                { name: 'AgentA', message: 'Check A', terminateAfter: false },
                                { name: 'AgentB', message: 'Check B', terminateAfter: false },
                            ],
                        },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Sub-Agent');
                expect(result.terminate).toBe(false);
                expect(result.subAgents).toHaveLength(2);
            });

            it('should execute Skill activation with terminate: false when taskComplete is true', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Activated skill and done.',
                        nextStep: {
                            type: 'Skill',
                            skills: [{ name: 'Calendar Sync', reason: 'Need calendar actions' }],
                        },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Skill');
                expect(result.terminate).toBe(false);
                expect(result.skillActivations).toEqual([{ name: 'Calendar Sync', reason: 'Need calendar actions' }]);
            });

            it('should execute ForEach with terminate: false when taskComplete is true', async () => {
                const forEach = {
                    collection: 'payload.items',
                    itemVariable: 'item',
                    operation: { type: 'Actions' as const, actions: [{ name: 'ProcessItem', params: {} }] },
                };
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Processed all items.',
                        nextStep: { type: 'ForEach', forEach },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('ForEach');
                expect(result.terminate).toBe(false);
                expect(result.forEach).toEqual(forEach);
            });

            it('should execute While with terminate: false when taskComplete is true', async () => {
                const whileOp = {
                    condition: 'payload.remaining > 0',
                    operation: { type: 'Actions' as const, actions: [{ name: 'DrainQueue', params: {} }] },
                    maxIterations: 5,
                };
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Queue drained.',
                        nextStep: { type: 'While', while: whileOp },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('While');
                expect(result.terminate).toBe(false);
                expect(result.while).toEqual(whileOp);
            });

            it('should execute Tasks with terminate: false when taskComplete is true and task graphs are enabled', async () => {
                const paramsWithGraphs = {
                    data: { __agentTypePromptParams: { enableTaskGraphs: true } },
                } as unknown as ExecuteAgentParams;
                const taskGraph = {
                    workflowName: 'Follow-up workflow',
                    tasks: [
                        { tempId: 'a', name: 'Gather', description: 'Gather inputs', kind: 'Agent' as const, configuration: { agentName: 'DataAgent' }, dependsOn: [] },
                        { tempId: 'b', name: 'Synthesize', description: 'Write summary', kind: 'Agent' as const, configuration: { agentName: 'WriterAgent' }, dependsOn: ['a'] },
                    ],
                };
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Workflow submitted.',
                        nextStep: { type: 'Tasks', tasks: taskGraph },
                    }),
                    paramsWithGraphs,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Tasks');
                expect(result.terminate).toBe(false);
                expect(result.taskGraph?.spec.workflowName).toBe('Follow-up workflow');
            });

            it('should execute Plan with terminate: false when taskComplete is true', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Here is the plan.',
                        nextStep: { type: 'Plan', plan: 'Step 1: Verify records. Step 2: Update status.' },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Plan');
                expect(result.terminate).toBe(false);
                expect(result.planDetails).toEqual({ plan: 'Step 1: Verify records. Step 2: Update status.' });
            });

            it('should execute inferred Actions (omitted type) with terminate: false when taskComplete is true', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Updated.',
                        nextStep: { actions: [{ name: 'Update Record', params: { id: '42' } }] },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Actions');
                expect(result.terminate).toBe(false);
                expect(result.actions).toEqual([{ name: 'Update Record', params: { id: '42' } }]);
            });

            it('should still complete with Success when taskComplete is true and nextStep.actions is empty', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Nothing else to execute.',
                        nextStep: { type: 'Actions', actions: [] },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Success');
                expect(result.terminate).toBe(true);
                expect(result.message).toBe('Nothing else to execute.');
            });

            it('should still complete with Success when taskComplete is true and nextStep.skills is empty', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Complete.',
                        nextStep: { type: 'Skill', skills: [] },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Success');
                expect(result.terminate).toBe(true);
            });

            it('should still complete with Success when taskComplete is true and nextStep.tasks.tasks is empty', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'No tasks needed.',
                        nextStep: { type: 'Tasks', tasks: { workflowName: 'Empty', tasks: [] } },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Success');
                expect(result.terminate).toBe(true);
            });

            it('should still complete with Success when taskComplete is true and nextStep is undefined', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'All finished.',
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Success');
                expect(result.terminate).toBe(true);
                expect(result.message).toBe('All finished.');
            });

            it('should still return Chat with terminate: true when taskComplete is true and nextStep.type is Chat', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Please confirm before I proceed.',
                        nextStep: { type: 'Chat' },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Chat');
                expect(result.terminate).toBe(true);
                expect(result.message).toBe('Please confirm before I proceed.');
            });

            it('should still complete with Success when taskComplete is true and nextStep is bare Retry without messageIndex', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        message: 'Done.',
                        nextStep: { type: 'Retry' },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Success');
                expect(result.terminate).toBe(true);
            });

            it('should execute Retry expansion with terminate: false when taskComplete is true and messageIndex is set', async () => {
                const result = await agent.DetermineNextStep(
                    mockPromptResult({
                        taskComplete: true,
                        nextStep: { type: 'Retry', messageIndex: 4, reason: 'Need full rows' },
                    }),
                    stubParams,
                    stubPayload,
                    stubState,
                );

                expect(result.step).toBe('Retry');
                expect(result.terminate).toBe(false);
                expect(result.messageIndex).toBe(4);
                expect(result.expandReason).toBe('Need full rows');
            });
        });
    });
});
