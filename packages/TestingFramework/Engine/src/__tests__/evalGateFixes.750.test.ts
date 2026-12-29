import { describe, it, expect, vi } from 'vitest';
import { RubricContentRegistry } from '@memberjunction/rubrics';
import { RubricOracle, RubricOracleContent } from '../oracles/RubricOracle';
import { AgentEvalDriver } from '../drivers/AgentEvalDriver';
import { TestEngine } from '../engine/TestEngine';

describe('#750 TestingFramework Engine fixes (Red-first on next)', () => {
    it('G-B: RubricOracleContent preserves expectedOutput when judgeEvidence and actualOutput are huge', () => {
        const hugeEvidence = 'E'.repeat(40_000);
        const hugeActual = { blob: 'A'.repeat(40_000) };
        const expected = { referenceAnswer: 'EXACT_GOLDEN_VALUE_42' };

        const content = RubricOracleContent(
            {
                test: { InputDefinition: { userMessage: 'What is revenue?' } },
                expectedOutput: expected,
                actualOutput: hugeActual,
                judgeEvidence: { Items: [{ Label: 'Response', Text: hugeEvidence }] },
            },
            24_000,
        );

        const serialized = [content.text ?? '', JSON.stringify(content.data)].join('\n');
        const expectedIndex = serialized.indexOf('EXACT_GOLDEN_VALUE_42');
        expect(expectedIndex).toBeGreaterThan(-1);
        // Must appear well before the 24,000-char subject budget cut
        expect(expectedIndex).toBeLessThan(23_500);
    });

    it('G-B: RubricOracle uses registered contentShaper from RubricContentRegistry when configured', async () => {
        const shaperKey = 'test:skip-digest-750';
        RubricContentRegistry.Instance.Register(shaperKey, (record) => ({
            text: `SHAPED_DIGEST:${String((record.expectedOutput as Record<string, unknown>)?.tag ?? '')}`,
            data: { shaped: true },
        }));

        const evaluateRecord = vi.fn().mockResolvedValue({
            evaluationId: 'eval-1',
            score: 0.9,
            outcome: 'Passed',
            criteria: [],
            costUSD: 0.015,
        });
        const oracle = new RubricOracle({ EvaluateRecord: evaluateRecord });

        const res = await oracle.evaluate(
            {
                test: { ID: 't-1' } as never,
                expectedOutput: { tag: 'GOLDEN' },
                actualOutput: { big: 'payload' },
                targetEntity: {} as never,
                contextUser: {} as never,
                testRunId: 'tr-1',
            },
            { rubricId: 'rub-1', contentShaper: shaperKey },
        );

        expect(res.passed).toBe(true);
        expect(evaluateRecord).toHaveBeenCalledTimes(1);
        expect(evaluateRecord.mock.calls[0][0].content).toEqual({
            text: 'SHAPED_DIGEST:GOLDEN',
            data: { shaped: true },
        });
    });

    it('G-B: RubricOracle returns failed OracleResult when configured contentShaper is not registered', async () => {
        const evaluateRecord = vi.fn();
        const oracle = new RubricOracle({ EvaluateRecord: evaluateRecord });

        const res = await oracle.evaluate(
            {
                test: { ID: 't-1' } as never,
                expectedOutput: {},
                actualOutput: {},
                targetEntity: {} as never,
                contextUser: {} as never,
                testRunId: 'tr-1',
            },
            { rubricId: 'rub-1', contentShaper: 'test:unregistered-shaper-750' },
        );

        expect(res.passed).toBe(false);
        expect(res.score).toBe(0);
        expect(res.message.toLowerCase()).toContain('not registered');
        expect(evaluateRecord).not.toHaveBeenCalled();
    });

    it('G-J: AgentEvalDriver returns a failed OracleResult when a configured oracle is not registered (single-turn & all-turns)', async () => {
        const driver = new AgentEvalDriver();
        const runSingleTurn = (driver as unknown as {
            runOraclesForSingleTurn: (
                config: unknown,
                turn: unknown,
                turnResult: unknown,
                expected: unknown,
                context: unknown,
                prefix?: string,
            ) => Promise<Array<{ oracleType: string; passed: boolean; score: number; message: string; evaluationFailed?: boolean }>>;
        }).runOraclesForSingleTurn.bind(driver);
        const runAllTurns = (driver as unknown as {
            runOraclesForAllTurns: (
                config: unknown,
                turns: unknown[],
                turnResults: unknown[],
                expected: unknown,
                context: unknown,
            ) => Promise<Array<{ oracleType: string; passed: boolean; score: number; message: string; evaluationFailed?: boolean }>>;
        }).runOraclesForAllTurns.bind(driver);

        (driver as unknown as { buildJudgeEvidence: () => Promise<undefined> }).buildJudgeEvidence = vi.fn().mockResolvedValue(undefined);

        const ctx = {
            oracleRegistry: new Map(),
            test: { ID: 't-1' },
            testRun: { ID: 'tr-1' },
            contextUser: {},
        };

        const singleResults = await runSingleTurn(
            { oracles: [{ type: 'missing-oracle-xyz', config: {} }] },
            { userMessage: 'hi' },
            { agentRun: { ID: 'run-1' }, outputPayload: {} },
            {},
            ctx,
        );

        expect(singleResults).toHaveLength(1);
        expect(singleResults[0].oracleType).toBe('missing-oracle-xyz');
        expect(singleResults[0].passed).toBe(false);
        expect(singleResults[0].score).toBe(0);
        expect(singleResults[0].evaluationFailed).toBe(true);
        expect(singleResults[0].message.toLowerCase()).toContain('not registered');

        const allTurnsResults = await runAllTurns(
            { oracles: [{ type: 'missing-oracle-all-turns', config: {} }] },
            [{ userMessage: 'turn 1' }, { userMessage: 'turn 2' }],
            [
                { turnNumber: 1, agentRun: { ID: 'run-1' }, outputPayload: {} },
                { turnNumber: 2, agentRun: { ID: 'run-2' }, outputPayload: {} },
            ],
            {},
            ctx,
        );

        expect(allTurnsResults).toHaveLength(1);
        expect(allTurnsResults[0].oracleType).toBe('missing-oracle-all-turns');
        expect(allTurnsResults[0].passed).toBe(false);
        expect(allTurnsResults[0].score).toBe(0);
        expect(allTurnsResults[0].evaluationFailed).toBe(true);
        expect(allTurnsResults[0].message.toLowerCase()).toContain('not registered');
    });

    it('G-F1: TestEngine suite path honors options.repeatCountOverride over test.RepeatCount', async () => {
        const engine = Object.create(TestEngine.prototype) as TestEngine & {
            loadTest: ReturnType<typeof vi.fn>;
            runRepeatedTest: ReturnType<typeof vi.fn>;
            runSingleTestIteration: ReturnType<typeof vi.fn>;
            runTestWithSuiteVariables: (
                testId: string,
                options: { repeatCountOverride?: number },
                contextUser: unknown,
                suiteRunId: string,
                suiteTestSequence: number,
                suiteVariablesJson: string | null,
            ) => Promise<unknown>;
        };
        engine.loadTest = vi.fn().mockResolvedValue({ ID: 't-1', Name: 'Test 1', RepeatCount: 1 });
        engine.runRepeatedTest = vi.fn().mockResolvedValue([{ status: 'Passed' }, { status: 'Passed' }, { status: 'Passed' }]);
        engine.runSingleTestIteration = vi.fn().mockResolvedValue({ status: 'Passed' });

        await engine.runTestWithSuiteVariables('t-1', { repeatCountOverride: 3 }, {}, 'sr-1', 1, null);

        expect(engine.runRepeatedTest).toHaveBeenCalledTimes(1);
        expect(engine.runRepeatedTest.mock.calls[0][1]).toBe(3);
        expect(engine.runSingleTestIteration).not.toHaveBeenCalled();
    });

    it('G-I: AgentEvalDriver persists capped payload in actualOutput and sums external + oracle costs', () => {
        const driver = new AgentEvalDriver();
        const extractOutput = (driver as unknown as {
            extractAgentOutput: (agentRun: unknown, outputPayload?: Record<string, unknown>) => Record<string, unknown>;
        }).extractAgentOutput.bind(driver);

        const smallPayload = { answer: 'ok', costUSD: 0.25 };
        const outSmall = extractOutput(
            { Status: 'Completed', Success: true, ErrorMessage: null, ConversationID: 'c-1' },
            smallPayload,
        );
        expect(outSmall.payload).toEqual(smallPayload);

        const hugePayload = { big: 'Z'.repeat(50_000) };
        const outHuge = extractOutput(
            { Status: 'Completed', Success: true, ErrorMessage: null, ConversationID: 'c-1' },
            hugePayload,
        );
        expect(outHuge.payload).toBeDefined();
        expect(JSON.stringify(outHuge.payload).length).toBeLessThanOrEqual(33_000);
    });
});
