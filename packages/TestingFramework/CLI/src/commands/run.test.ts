import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OracleResult, TestRunResult } from '@memberjunction/testing-engine';
import { INTEGRATION_TARGET_TYPE } from '@memberjunction/testing-integration';
import type { CLIConfig } from '../types';

const mockFlushAndExit = vi.fn(async (_code: number) => undefined);
const mockInitializeMJProvider = vi.fn(async () => undefined);
const mockCloseMJProvider = vi.fn(async () => undefined);
const mockGetContextUser = vi.fn(async () => ({ ID: 'u-1', Name: 'System', Email: 'sys@test.local' }));
const mockLoadMJConfig = vi.fn(async () => ({}));
const mockLoadCLIConfig = vi.fn<() => CLIConfig>(() => ({}));

const TEST_ID = '9B2D7F4C-1E8B-4C8A-AF32-4D6E8A0B2C3D';

const mockEngine = {
    Config: vi.fn(async () => undefined),
    Tests: [{ ID: TEST_ID, Name: 'IT99 - Run skip gate', Configuration: null }],
    GetTestByID: vi.fn((id: string) =>
        id === TEST_ID
            ? {
                  ID: TEST_ID,
                  Name: 'IT99 - Run skip gate',
                  TypeID: 'type-1',
                  Type: INTEGRATION_TARGET_TYPE,
                  Status: 'Active',
                  Configuration: null,
              }
            : undefined
    ),
    GetTestByName: vi.fn(() => undefined),
    GetTestTypeByID: vi.fn(() => ({ ID: 'type-1', VariablesSchema: null })),
    RunTest: vi.fn<() => Promise<TestRunResult | TestRunResult[]>>(),
};

vi.mock('../lib/mj-provider', () => ({
    InitializeMJProvider: () => mockInitializeMJProvider(),
    CloseMJProvider: () => mockCloseMJProvider(),
    GetContextUser: () => mockGetContextUser(),
}));

vi.mock('../utils/config-loader', () => ({
    LoadMJConfig: () => mockLoadMJConfig(),
    LoadCLIConfig: () => mockLoadCLIConfig(),
}));

vi.mock('../utils/flush-and-exit', () => ({
    FlushAndExit: (code: number) => mockFlushAndExit(code),
}));

vi.mock('@memberjunction/testing-engine', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/testing-engine')>();
    return {
        ...actual,
        TestEngine: {
            get Instance() {
                return mockEngine;
            },
        },
    };
});

import { RunCommand } from './run';

function makeTestResult(oracleResults: OracleResult[], overrides: Partial<TestRunResult> = {}): TestRunResult {
    return {
        testRunId: 'run-1',
        testId: TEST_ID,
        testName: 'IT99 - Run skip gate',
        status: 'Passed',
        score: 1,
        passedChecks: 1,
        failedChecks: 0,
        totalChecks: 1,
        oracleResults,
        targetType: INTEGRATION_TARGET_TYPE,
        targetLogId: 'run-1',
        durationMs: 10,
        totalCost: 0,
        startedAt: new Date(),
        completedAt: new Date(),
        ...overrides,
    };
}

describe('RunCommand skip gate', () => {
    let logSpy: ReturnType<typeof vi.spyOn>;
    let errorSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.MJ_INTEGRATION_TEST;
        logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        logSpy.mockRestore();
        errorSpy.mockRestore();
    });

    it('exits non-zero when a check returns Skipped: true with SkipAllowed: false', async () => {
        mockEngine.RunTest.mockResolvedValueOnce(
            makeTestResult([
                {
                    oracleType: 'x',
                    passed: false,
                    message: 'SKIPPED: MJAPI unreachable',
                    details: { Skipped: true, SkipAllowed: false },
                },
            ])
        );

        const command = new RunCommand();
        await command.Execute(TEST_ID, { format: 'json' });

        expect(mockCloseMJProvider).toHaveBeenCalledTimes(1);
        expect(mockFlushAndExit).toHaveBeenCalledWith(1);
        const logged = logSpy.mock.calls.map(call => String(call[0])).join('\n');
        expect(logged).toContain('Unexpected skips (1)');
        expect(logged).toContain('Skip gate: FAILED');
    });

    it('exits non-zero when a whole-test Skipped result has SkipAllowed: false', async () => {
        mockEngine.RunTest.mockResolvedValueOnce(
            makeTestResult(
                [
                    {
                        oracleType: 'x',
                        passed: false,
                        message: 'SKIPPED: MJAPI unreachable',
                        details: { Skipped: true, SkipAllowed: false },
                    },
                ],
                { status: 'Skipped', score: 0, passedChecks: 0, totalChecks: 0 }
            )
        );

        const command = new RunCommand();
        await command.Execute(TEST_ID, { format: 'json' });

        expect(mockCloseMJProvider).toHaveBeenCalledTimes(1);
        expect(mockFlushAndExit).toHaveBeenCalledWith(1);
        const logged = logSpy.mock.calls.map(call => String(call[0])).join('\n');
        expect(logged).toContain('Skip gate: FAILED');
    });

    it('exits 0 when a skipped check has SkipAllowed: true', async () => {
        mockEngine.RunTest.mockResolvedValueOnce(
            makeTestResult([
                {
                    oracleType: 'x',
                    passed: true,
                    score: 0,
                    message: 'SKIPPED: credentials missing',
                    details: {
                        Skipped: true,
                        SkipAllowed: true,
                        SkipGate: 'credentials',
                        SkipAllowReason: 'needs API key',
                    },
                },
            ])
        );

        const command = new RunCommand();
        await command.Execute(TEST_ID, { format: 'json' });

        expect(mockCloseMJProvider).toHaveBeenCalledTimes(1);
        expect(mockFlushAndExit).toHaveBeenCalledWith(0);
        const logged = logSpy.mock.calls.map(call => String(call[0])).join('\n');
        expect(logged).toContain('Allowed skips (1)');
        expect(logged).toContain('Skip gate: PASSED');
    });

    it('exits 0 when no checks are skipped', async () => {
        mockEngine.RunTest.mockResolvedValueOnce(
            makeTestResult([
                {
                    oracleType: 'x',
                    passed: true,
                    score: 1,
                    message: 'ok',
                    details: { DurationMs: 5 },
                },
            ])
        );

        const command = new RunCommand();
        await command.Execute(TEST_ID, { format: 'json' });

        expect(mockCloseMJProvider).toHaveBeenCalledTimes(1);
        expect(mockFlushAndExit).toHaveBeenCalledWith(0);
    });

    it('exits non-zero for multi-iteration runs when any iteration has a disallowed skip', async () => {
        mockEngine.RunTest.mockResolvedValueOnce([
            makeTestResult([{ oracleType: 'x', passed: true, score: 1, message: 'ok', details: { DurationMs: 5 } }]),
            makeTestResult([
                {
                    oracleType: 'x',
                    passed: false,
                    message: 'SKIPPED: MJAPI unreachable',
                    details: { Skipped: true, SkipAllowed: false },
                },
            ]),
        ]);

        const command = new RunCommand();
        await command.Execute(TEST_ID, { format: 'json' });

        expect(mockCloseMJProvider).toHaveBeenCalledTimes(1);
        expect(mockFlushAndExit).toHaveBeenCalledWith(1);
        const logged = logSpy.mock.calls.map(call => String(call[0])).join('\n');
        expect(logged).toContain('Unexpected skips (1)');
        expect(logged).toContain('Skip gate: FAILED');
    });
});
