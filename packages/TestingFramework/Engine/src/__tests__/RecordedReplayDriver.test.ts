import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import { RecordedReplayDriver } from '../drivers/RecordedReplayDriver';
import { BuildAgentRunTape, BuildPromptRunTape, ComputeStepDigest, ComputeTapeDigest } from '../replay/run-tape-builder';
import { AgentDecisionOracle, ResponseWellFormedOracle } from '../oracles/AgentDecisionOracle';
import { ExactMatchOracle } from '../oracles/ExactMatchOracle';
import { SchemaValidatorOracle } from '../oracles/SchemaValidatorOracle';
import type { DriverExecutionContext } from '../types';
import type { IOracle } from '../oracles/IOracle';

const RUN_ID = '11111111-1111-4111-8111-111111111111';

function buildContext(
    config: Record<string, unknown>,
    oracleRegistry = new Map<string, IOracle>(),
    expectedOutcomes = '{"ok":true}',
): DriverExecutionContext {
    return {
        test: {
            ID: 'test-1',
            Name: 'Replay test',
            InputDefinition: '{}',
            ExpectedOutcomes: expectedOutcomes,
            Configuration: JSON.stringify(config),
            MaxExecutionTimeMS: 10000,
        } as MJTestEntity,
        testRun: { ID: 'run-1' } as MJTestRunEntity,
        contextUser: { ID: 'user-1', UserRoles: [] } as unknown as UserInfo,
        options: {},
        oracleRegistry,
    };
}

describe('RecordedReplayDriver', () => {
    it('replays an inline agent tape with real ExactMatchOracle and SchemaValidatorOracle, zero cost, and emits a Data output tagged artifactKind=Tape', async () => {
        const expectedPayload = { status: 'ok', count: 3, name: 'alpha' };
        const expectedOutcomes = {
            ...expectedPayload,
        };
        const tape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{}',
                FinalPayload: JSON.stringify(expectedPayload),
            },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'Echo',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    OutputData: JSON.stringify(expectedPayload),
                },
            ],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = {
            EntityByName: (name: string) => (name === 'MJ: AI Agent Runs' ? { ID: 'entity-agent-runs' } : undefined),
        } as unknown as IMetadataProvider;

        const registry = new Map<string, IOracle>([
            ['exact-match', new ExactMatchOracle()],
            ['schema-validate', new SchemaValidatorOracle()],
        ]);

        const exactResult = await driver.Execute(
            buildContext(
                {
                    tape,
                    replay: { mode: 'RecordedReplay', sourceDigestSha256: tape.SourceDigestSha256 },
                    oracles: [{ type: 'exact-match' }],
                },
                registry,
                JSON.stringify(expectedOutcomes),
            ),
        );

        expect(exactResult.status).toBe('Passed');
        expect(exactResult.oracleResults.find((r) => r.oracleType === 'exact-match')?.passed).toBe(true);
        expect(exactResult.totalCost).toBe(0);
        expect(exactResult.tier).toBe('replay');
        expect(exactResult.replay?.fellBackToLlm).toBe(false);
        expect(exactResult.targetLogEntityId).toBe('entity-agent-runs');
        expect(exactResult.outputs).toHaveLength(1);
        expect(exactResult.outputs?.[0].outputTypeName).toBe('Data');
        expect(exactResult.outputs?.[0].metadata?.artifactKind).toBe('Tape');

        const schemaResult = await driver.Execute(
            buildContext(
                {
                    tape,
                    replay: { mode: 'RecordedReplay', sourceDigestSha256: tape.SourceDigestSha256 },
                    oracles: [{ type: 'schema-validate', config: { strict: true } }],
                },
                registry,
                JSON.stringify({
                    responseSchema: {
                        type: 'object',
                        required: ['status', 'count', 'name'],
                        properties: {
                            status: { type: 'string' },
                            count: { type: 'integer' },
                            name: { type: 'string' },
                        },
                    },
                }),
            ),
        );

        expect(schemaResult.status).toBe('Passed');
        expect(schemaResult.oracleResults.find((r) => r.oracleType === 'schema-validate')?.passed).toBe(true);
    });

    it('refuses to invoke side-effecting or non-allowlisted oracles in Execute() and Validate()', async () => {
        const tape = BuildAgentRunTape({
            Run: { ID: RUN_ID, Status: 'Completed', Success: true, StartingPayload: '{}' },
            Steps: [],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;

        const forbiddenTypes = [
            'llm-judge',
            'decision-judge',
            'rubric',
            'sql-validate',
            'trace-no-errors',
            'trace-validate-sub-agents',
            'custom-side-effect-oracle',
        ];
        const spyMap = new Map<string, ReturnType<typeof vi.fn>>();
        const registry = new Map<string, IOracle>();
        for (const oracleType of forbiddenTypes) {
            const spy = vi.fn();
            spyMap.set(oracleType, spy);
            registry.set(oracleType, { type: oracleType, evaluate: spy } as IOracle);
        }

        const oracleConfigs = forbiddenTypes.map((type) => ({ type, advisory: true }));
        const result = await driver.Execute(
            buildContext({ tape, oracles: oracleConfigs }, registry),
        );

        expect(result.status).toBe('Failed');
        for (const [oracleType, spy] of spyMap.entries()) {
            expect(spy, `${oracleType} must never run during RecordedReplay`).not.toHaveBeenCalled();
            const entry = result.oracleResults.find((r) => r.oracleType === oracleType);
            expect(entry?.passed).toBe(false);
            expect(entry?.advisory).toBe(false);
            expect(entry?.message).toMatch(/forbidden during zero-side-effect RecordedReplay/i);
        }

        const validation = await driver.Validate({
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            Configuration: JSON.stringify({ tape, oracles: oracleConfigs }),
        } as MJTestEntity);
        expect(validation.valid).toBe(false);
        expect(validation.errors.filter((e) => e.field === 'Configuration.oracles')).toHaveLength(forbiddenTypes.length);
    });

    it('fails deterministically when pinned sourceDigestSha256 does not match', async () => {
        const tape = BuildAgentRunTape({
            Run: { ID: RUN_ID, Status: 'Completed', Success: true },
            Steps: [],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;

        const result = await driver.Execute(
            buildContext({
                tape,
                replay: { mode: 'RecordedReplay', sourceDigestSha256: 'sha256:0000' },
            }),
        );

        expect(result.status).toBe('Failed');
        expect(result.errorMessage).toMatch(/digest mismatch/i);
    });

    it('rejects SubstrateSandbox mode in Validate()', async () => {
        const driver = new RecordedReplayDriver();
        const validation = await driver.Validate({
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            Configuration: JSON.stringify({
                replay: {
                    mode: 'SubstrateSandbox',
                    sourceEntity: 'MJ: AI Agent Runs',
                    sourceRunId: RUN_ID,
                },
            }),
        } as MJTestEntity);

        expect(validation.valid).toBe(false);
        expect(validation.errors.some((e) => e.message.includes('SubstrateSandbox'))).toBe(true);
    });

    it('rejects DecisionFork mode in both Validate() and Execute() including with inline tape', async () => {
        const tape = BuildAgentRunTape({
            Run: { ID: RUN_ID, Status: 'Completed', Success: true, StartingPayload: '{}' },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'Step 1',
                    StepType: 'Prompt',
                    Status: 'Completed',
                    Success: true,
                },
            ],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;

        const refValidation = await driver.Validate({
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            Configuration: JSON.stringify({
                replay: {
                    mode: 'DecisionFork',
                    sourceEntity: 'MJ: AI Agent Runs',
                    sourceRunId: RUN_ID,
                    forkAtStep: 1,
                },
            }),
        } as MJTestEntity);
        expect(refValidation.valid).toBe(false);
        expect(refValidation.errors.some((e) => e.field === 'Configuration.replay.mode' && e.message.includes('DecisionFork'))).toBe(true);

        const inlineValidation = await driver.Validate({
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            Configuration: JSON.stringify({
                tape,
                replay: {
                    mode: 'DecisionFork',
                    forkAtStep: 1,
                },
            }),
        } as MJTestEntity);
        expect(inlineValidation.valid).toBe(false);
        expect(inlineValidation.errors.some((e) => e.field === 'Configuration.replay.mode' && e.message.includes('DecisionFork'))).toBe(true);

        await expect(
            driver.Execute(
                buildContext({
                    tape,
                    replay: { mode: 'DecisionFork', forkAtStep: 1 },
                }),
            ),
        ).rejects.toThrow(/DecisionFork/i);
    });

    it('adapts replay output for real agent-decision-match and response-well-formed oracles (F2)', async () => {
        const envelope = {
            taskComplete: false,
            nextStep: {
                type: 'Actions',
                actions: [{ name: 'Get Account', params: { id: '42' } }],
            },
        };
        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const registry = new Map<string, IOracle>([
            ['agent-decision-match', new AgentDecisionOracle()],
            ['response-well-formed', new ResponseWellFormedOracle()],
        ]);

        const promptTape = BuildPromptRunTape({
            ID: RUN_ID,
            Status: 'Completed',
            Success: true,
            Messages: '[]',
            Result: JSON.stringify(envelope),
        });
        const promptResult = await driver.Execute(
            buildContext(
                {
                    tape: promptTape,
                    oracles: [
                        { type: 'response-well-formed', config: { requireEnvelope: true } },
                        { type: 'agent-decision-match', config: { kind: 'action', actions: [{ name: 'Get Account' }] } },
                    ],
                },
                registry,
            ),
        );
        expect(promptResult.status).toBe('Passed');
        expect(promptResult.oracleResults.find((r) => r.oracleType === 'response-well-formed')?.passed).toBe(true);
        expect(promptResult.oracleResults.find((r) => r.oracleType === 'agent-decision-match')?.passed).toBe(true);

        const agentTape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{}',
                FinalPayload: JSON.stringify(envelope),
            },
            Steps: [],
        });
        const agentResult = await driver.Execute(
            buildContext(
                {
                    tape: agentTape,
                    oracles: [
                        { type: 'response-well-formed', config: { requireEnvelope: true } },
                        { type: 'agent-decision-match', config: { kind: 'action', actions: [{ name: 'Get Account' }] } },
                    ],
                },
                registry,
            ),
        );
        expect(agentResult.status).toBe('Passed');
        expect(agentResult.oracleResults.find((r) => r.oracleType === 'response-well-formed')?.passed).toBe(true);
        expect(agentResult.oracleResults.find((r) => r.oracleType === 'agent-decision-match')?.passed).toBe(true);

        // Malformed output fails with the real malformed diagnostic instead of 'empty'
        const malformedTape = BuildPromptRunTape({
            ID: RUN_ID,
            Status: 'Completed',
            Success: true,
            Messages: '[]',
            Result: JSON.stringify({ weather: 'unavailable' }),
        });
        const malformedResult = await driver.Execute(
            buildContext(
                {
                    tape: malformedTape,
                    oracles: [{ type: 'response-well-formed' }],
                },
                registry,
            ),
        );
        expect(malformedResult.status).toBe('Failed');
        const wf = malformedResult.oracleResults.find((r) => r.oracleType === 'response-well-formed');
        expect(wf?.passed).toBe(false);
        expect(wf?.message).not.toMatch(/no output received/i);
        expect(wf?.message).toMatch(/not a LoopAgentResponse/i);
    });

    it('unwraps agent-run wrapper cleanly for generic oracles on full replay and does not unwrap step outputs on stopAtStep (F1)', async () => {
        const stepOutputWithWrapperShape = {
            finalPayload: { inner: true },
            message: 'step-note',
            errorMessage: null,
        };
        const agentTape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{}',
                FinalPayload: JSON.stringify({ z: 1, a: 2 }),
                Message: 'completed run',
            },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'First',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    OutputData: JSON.stringify(stepOutputWithWrapperShape),
                },
                {
                    ID: '22222222-2222-4222-8222-222222222222',
                    StepNumber: 2,
                    StepName: 'Second',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    OutputData: JSON.stringify({ done: true }),
                },
            ],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
        const registry = new Map<string, IOracle>([
            ['exact-match', new ExactMatchOracle()],
            ['schema-validate', new SchemaValidatorOracle()],
        ]);

        // Full replay: unwraps finalPayload with original key order { z: 1, a: 2 }
        const fullResult = await driver.Execute(
            buildContext(
                { tape: agentTape, oracles: [{ type: 'exact-match' }] },
                registry,
                JSON.stringify({ z: 1, a: 2 }),
            ),
        );
        expect(fullResult.status).toBe('Passed');
        expect(fullResult.oracleResults.find((r) => r.oracleType === 'exact-match')?.passed).toBe(true);

        // Partial replay (stopAtStep: 1): preserves step output verbatim even if it shares wrapper keys
        const partialResult = await driver.Execute(
            buildContext(
                { tape: agentTape, stopAtStep: 1, oracles: [{ type: 'exact-match' }] },
                registry,
                JSON.stringify(stepOutputWithWrapperShape),
            ),
        );
        expect(partialResult.status).toBe('Passed');
        expect(partialResult.oracleResults.find((r) => r.oracleType === 'exact-match')?.passed).toBe(true);

        // Message-only agent run falls back to message for generic oracles
        const messageOnlyTape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{}',
                FinalPayload: null,
                Message: 'All done',
            },
            Steps: [],
        });
        const messageOnlyResult = await driver.Execute(
            buildContext(
                { tape: messageOnlyTape, oracles: [{ type: 'exact-match' }] },
                registry,
                JSON.stringify('All done'),
            ),
        );
        expect(messageOnlyResult.status).toBe('Passed');
        expect(messageOnlyResult.oracleResults.find((r) => r.oracleType === 'exact-match')?.passed).toBe(true);
    });

    it('rejects inline tapes that claim VerifiedClean=true but still contain unredacted PII (MR-3)', async () => {
        const baseTape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: JSON.stringify({ note: 'clean' }),
                FinalPayload: JSON.stringify({ status: 'ok' }),
            },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'Step 1',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    OutputData: JSON.stringify({ ok: true }),
                },
            ],
        });

        // Forge a dirty inline tape with matching SHA-256 digests and VerifiedClean: true
        const leakedEmail = 'victim@example.com';
        const dirtyStep = {
            ...baseTape.Steps[0],
            Output: { note: `contact ${leakedEmail}` },
        };
        dirtyStep.StepDigestSha256 = ComputeStepDigest(dirtyStep);
        const forgedInput = { password: 'leaked-inline-password' };
        const forgedTape = {
            ...baseTape,
            InputSummary: forgedInput,
            Steps: [dirtyStep],
            Redaction: { ...baseTape.Redaction, VerifiedClean: true },
        };
        forgedTape.SourceDigestSha256 = ComputeTapeDigest(
            forgedTape.SourceEntity,
            forgedTape.SourceRunId,
            forgedTape.RedactionProfileId,
            forgedTape.InputSummary,
            forgedTape.OutputSummary,
            forgedTape.Steps,
        );

        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;

        const validation = await driver.Validate({
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            Configuration: JSON.stringify({ tape: forgedTape }),
        } as MJTestEntity);
        expect(validation.valid).toBe(false);
        expect(validation.errors.some((e) => e.field === 'Configuration.tape.Redaction.VerifiedClean')).toBe(true);

        const oracleSpy = vi.fn();
        const registry = new Map<string, IOracle>([
            ['exact-match', { type: 'exact-match', evaluate: oracleSpy } as IOracle],
        ]);
        const result = await driver.Execute(
            buildContext({ tape: forgedTape, oracles: [{ type: 'exact-match' }] }, registry),
        );

        expect(result.status).toBe('Failed');
        expect(result.errorMessage).toMatch(/VerifiedClean=true/i);
        expect(result.actualOutput).toMatchObject({ redactionVerifiedClean: false });
        expect(result.outputs).toEqual([]);
        expect(result.inputData).toBeUndefined();
        expect(oracleSpy).not.toHaveBeenCalled();
        const serializedResult = JSON.stringify(result);
        expect(serializedResult).not.toContain(leakedEmail);
        expect(serializedResult).not.toContain('leaked-inline-password');
    });

    it('threads context.provider instead of driver.Provider to entity lookup and oracles', async () => {
        const tape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{}',
                FinalPayload: JSON.stringify({ ok: true }),
            },
            Steps: [],
        });
        const driverProvider = {
            EntityByName: vi.fn(() => ({ ID: 'wrong-entity-id' })),
        } as unknown as IMetadataProvider;
        const contextProvider = {
            EntityByName: vi.fn((name: string) => (name === 'MJ: AI Agent Runs' ? { ID: 'context-entity-id' } : undefined)),
        } as unknown as IMetadataProvider;

        const driver = new RecordedReplayDriver();
        driver.Provider = driverProvider;

        let seenOracleProvider: IMetadataProvider | undefined;
        const registry = new Map<string, IOracle>([
            [
                'exact-match',
                {
                    type: 'exact-match',
                    evaluate: vi.fn(async (input) => {
                        seenOracleProvider = input.provider;
                        return { oracleType: 'exact-match', passed: true, score: 1, message: 'ok' };
                    }),
                } as IOracle,
            ],
        ]);

        const ctx = buildContext({ tape, oracles: [{ type: 'exact-match' }] }, registry);
        ctx.provider = contextProvider;
        const result = await driver.Execute(ctx);

        expect(result.status).toBe('Passed');
        expect(result.targetLogEntityId).toBe('context-entity-id');
        expect(seenOracleProvider).toBe(contextProvider);
        expect(seenOracleProvider).not.toBe(driverProvider);
        expect(driverProvider.EntityByName).not.toHaveBeenCalled();
    });
});
